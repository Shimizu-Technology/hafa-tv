import Foundation
import HafaTVOperator
import HafaTVPairing

/// Errors from misordered or repeated launches of the package-private duplex pipe adapter.
package enum SevenDuplexError: Error, Equatable, Sendable {
    case nativeNotStarted
    case alreadyLaunched
    case closed
}

/// Package-private joint stdin/stdout private-pipe adapter exposing both `NativeBridgeChannel`
/// and `HostChannel` over a single Node child process.
///
/// Wire contract (no separator between prefix and JSON payload):
/// - Frame = single uppercase ASCII `N` (native bridge) or `O` (operator) + JSON line + LF.
/// - First line from Swift MUST be `N` `ready` (payload <= 4096 bytes, excluding prefix/LF).
/// - Later native lines <= 256 bytes both ways (excluding prefix/LF).
/// - Operator lines <= 128 bytes parent -> child and <= 160 bytes child -> parent (excluding prefix/LF).
/// - Malformed, oversized, or truncated lines fail closed on both channels.
///
/// Offline synthetic integration only: no production app wiring, Keychain access, or TV commands.
package final class SevenDuplexChannel: @unchecked Sendable {
    package static let nativePrefix: UInt8 = 0x4e // 'N'
    package static let operatorPrefix: UInt8 = 0x4f // 'O'
    package static let nativeHandshakeLimit = NativeBridgeLimits.handshakeLineLimit // 4096
    package static let nativeControlLimit = NativeBridgeLimits.controlLineLimit // 256
    package static let operatorParentLimit = 128
    package static let operatorChildLimit = HostEvent.lineLimit // 160
    /// Bounded child -> parent raw line limit including the 1-byte `N`/`O` frame prefix (excluding LF).
    package static let childLineLimit = 1 + max(nativeControlLimit, operatorChildLimit) // 257
    /// Maximum time `operatorChannel.close()` waits for `NativeBridgeHost` to send `N stopped`
    /// and close `nativeChannel` before forcing the shared child pipe closed.
    package static let defaultHandoffGrace = Duration.seconds(2)
    package static let earlyOperatorBufferLimit = 32

    private let transport: any HostChannel
    private let handoffGrace: Duration
    private let lock = NSLock()

    private var nativeLaunched = false
    private var readySent = false
    private var nativeTerminalSent = false
    private var operatorLaunched = false
    private var nativeClosed = false
    private var operatorClosed = false
    private var transportFailed = false
    private var underlyingEnded = false

    private var nativeContinuation: AsyncStream<NativeBridgeOutput>.Continuation?
    private var operatorContinuation: AsyncStream<HostOutput>.Continuation?
    private var earlyOperatorOutputs: [HostOutput] = []
    private var pendingOperatorTerminal: HostOutput?
    private var readerTask: Task<Void, Never>?
    private var closeTask: Task<Void, Never>?
    private var nativeCloseWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]
    var isWaitingForNativeClose: Bool { lock.withLock { !nativeCloseWaiters.isEmpty } }

    /// Uses the existing `HostProcess` with the opt-in duplex child line limit and strict
    /// rejection of truncated trailing lines at EOF.
    package convenience init(configuration: HostConfiguration,
                             handoffGrace: Duration = defaultHandoffGrace) {
        self.init(
            transport: HostProcess(configuration, lineLimit: Self.childLineLimit, rejectTruncated: true),
            handoffGrace: handoffGrace
        )
    }

    package init(transport: any HostChannel, handoffGrace: Duration = defaultHandoffGrace) {
        self.transport = transport
        self.handoffGrace = handoffGrace
    }

    /// Channel view for `NativeBridgeHost`. Must be started first so `N ready` precedes operator use.
    package var nativeChannel: any NativeBridgeChannel { NativeView(self) }

    /// Channel view for `OperatorMachine` / `OperatorSession`. Launch after `NativeBridgeHost.start()`.
    package var operatorChannel: any HostChannel { OperatorView(self) }

    /// True only when no framing violation occurred and the underlying child exited cleanly with status 0.
    package var exitedCleanly: Bool {
        lock.withLock { underlyingEnded && !transportFailed } && transport.exitedCleanly
    }

    // MARK: - NativeBridgeChannel

    fileprivate func launchNative() throws -> AsyncStream<NativeBridgeOutput> {
        try lock.withLock {
            guard !nativeLaunched else { throw SevenDuplexError.alreadyLaunched }
            guard !nativeClosed, !operatorClosed, !underlyingEnded, !transportFailed else { throw SevenDuplexError.closed }
            let rawStream = try transport.launch()
            nativeLaunched = true
            let (stream, continuation) = AsyncStream.makeStream(of: NativeBridgeOutput.self)
            nativeContinuation = continuation
            readerTask = Task { [weak self] in
                await self?.readLoop(rawStream)
            }
            return stream
        }
    }

    fileprivate func sendNative(_ line: Data) -> Bool {
        lock.withLock {
            // Native channel may still send (e.g. `N stopped`) even while operatorClosed is true.
            guard nativeLaunched, !nativeClosed, !transportFailed, !underlyingEnded else { return false }
            guard !nativeTerminalSent, let body = Self.validatedPayload(line),
                  body.count <= (readySent ? Self.nativeControlLimit : Self.nativeHandshakeLimit),
                  let fields = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                  let op = fields["op"] as? String, (op == "ready") == !readySent,
                  transport.send(Self.frame(prefix: Self.nativePrefix, line: line)) else { return false }
            readySent = true
            nativeTerminalSent = op == "stopped" || op == "sessionEnded" || fields["ended"] as? Bool == true
            return true
        }
    }

    fileprivate func closeNative() async {
        let (nativeCont, waiters): (
            AsyncStream<NativeBridgeOutput>.Continuation?,
            [CheckedContinuation<Void, Never>]
        ) = lock.withLock {
            nativeClosed = true
            let cont = nativeContinuation
            nativeContinuation = nil
            let allWaiters = Array(nativeCloseWaiters.values)
            nativeCloseWaiters.removeAll()
            return (cont, allWaiters)
        }
        nativeCont?.finish()
        for waiter in waiters { waiter.resume() }
        // After a terminal reply the operator still owns stdin for Stop or grant revocation.
        // A failed startup or a native protocol error has no such handoff.
        if lock.withLock({ nativeTerminalSent && operatorLaunched && !operatorClosed && !underlyingEnded }) {
            return
        }
        await joinUnderlyingClose()
    }

    // MARK: - HostChannel (Operator)

    fileprivate func launchOperator() throws -> AsyncStream<HostOutput> {
        try lock.withLock {
            guard nativeLaunched, readySent else { throw SevenDuplexError.nativeNotStarted }
            guard !operatorLaunched else { throw SevenDuplexError.alreadyLaunched }
            guard !operatorClosed, !nativeClosed else { throw SevenDuplexError.closed }
            operatorLaunched = true
            let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
            for buffered in earlyOperatorOutputs {
                continuation.yield(buffered)
            }
            earlyOperatorOutputs.removeAll()
            if let terminal = pendingOperatorTerminal {
                pendingOperatorTerminal = nil
                continuation.yield(terminal)
                continuation.finish()
            } else if underlyingEnded {
                continuation.yield(.closed)
                continuation.finish()
            } else {
                operatorContinuation = continuation
            }
            return stream
        }
    }

    fileprivate func sendOperator(_ line: Data) -> Bool {
        lock.withLock {
            guard nativeLaunched, readySent, operatorLaunched,
                  !operatorClosed, !transportFailed, !underlyingEnded else {
                return false
            }
            guard let body = Self.validatedPayload(line),
                  body.count <= Self.operatorParentLimit else { return false }
            if nativeClosed {
                guard nativeTerminalSent,
                      let fields = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                      let action = fields["action"] as? String,
                      ["stop", "stopBeforeLaunch", "launchNotSent", "acknowledge"].contains(action) else { return false }
            }
            return transport.send(Self.frame(prefix: Self.operatorPrefix, line: line))
        }
    }

    fileprivate func closeOperator() async {
        let shouldWaitForNative = lock.withLock {
            operatorClosed = true
            return nativeLaunched && !nativeClosed && !underlyingEnded && !transportFailed
        }
        if shouldWaitForNative {
            await waitForNativeClose(within: handoffGrace)
        }
        await joinUnderlyingClose()
    }

    // MARK: - Shared Demux & Bounded Shutdown

    private func readLoop(_ rawStream: AsyncStream<HostOutput>) async {
        for await output in rawStream {
            switch output {
            case .overflow:
                finishBoth(native: .overflow, operatorOutput: .overflow)
                return
            case .closed:
                finishBothClosed()
                return
            case .line(let raw):
                guard raw.count >= 2, let prefix = raw.first else {
                    finishBoth(native: .line(Data()), operatorOutput: .line(Data()))
                    return
                }
                let payload = Data(raw.dropFirst())
                guard payload.allSatisfy({ (0x20...0x7e).contains($0) }) else {
                    finishBoth(native: .line(Data()), operatorOutput: .line(Data()))
                    return
                }
                let limit = prefix == Self.operatorPrefix ? Self.operatorChildLimit : Self.nativeControlLimit
                guard payload.count <= limit else {
                    finishBoth(native: .overflow, operatorOutput: .overflow)
                    return
                }
                guard payload.first == 0x7b else {
                    finishBoth(native: .line(Data()), operatorOutput: .line(Data()))
                    return
                }
                switch prefix {
                case Self.nativePrefix:
                    deliverNative(.line(payload))
                case Self.operatorPrefix:
                    if !deliverOperator(.line(payload)) {
                        finishBoth(native: .overflow, operatorOutput: .overflow)
                        return
                    }
                default:
                    finishBoth(native: .line(Data()), operatorOutput: .line(Data()))
                    return
                }
            }
        }
        // The stream ended without the explicit EOF from LineReader.
        finishBoth(native: .overflow, operatorOutput: .overflow)
    }

    private func deliverNative(_ output: NativeBridgeOutput) {
        let cont: AsyncStream<NativeBridgeOutput>.Continuation? = lock.withLock {
            guard !nativeClosed, !transportFailed, !underlyingEnded else { return nil }
            return nativeContinuation
        }
        cont?.yield(output)
    }

    /// Returns false if the early pre-launch operator buffer overflows.
    private func deliverOperator(_ output: HostOutput) -> Bool {
        enum Delivery {
            case yield(AsyncStream<HostOutput>.Continuation)
            case buffered
            case drop
            case overflow
        }
        let action: Delivery = lock.withLock {
            guard !transportFailed, !underlyingEnded else { return .drop }
            if let cont = operatorContinuation { return .yield(cont) }
            guard !operatorLaunched else { return .drop }
            guard earlyOperatorOutputs.count < Self.earlyOperatorBufferLimit else { return .overflow }
            earlyOperatorOutputs.append(output)
            return .buffered
        }
        switch action {
        case .yield(let cont):
            cont.yield(output)
            return true
        case .buffered, .drop:
            return true
        case .overflow:
            return false
        }
    }

    private func finishBoth(native: NativeBridgeOutput, operatorOutput: HostOutput) {
        let (nativeCont, opCont, waiters): (
            AsyncStream<NativeBridgeOutput>.Continuation?,
            AsyncStream<HostOutput>.Continuation?,
            [CheckedContinuation<Void, Never>]
        ) = lock.withLock {
            guard !underlyingEnded else { return (nil, nil, []) }
            transportFailed = transportFailed || operatorOutput != .closed
            underlyingEnded = true
            let nCont = nativeContinuation
            let oCont = operatorContinuation
            nativeContinuation = nil
            operatorContinuation = nil
            if !operatorLaunched {
                pendingOperatorTerminal = operatorOutput
            }
            let allWaiters = Array(nativeCloseWaiters.values)
            nativeCloseWaiters.removeAll()
            return (nCont, oCont, allWaiters)
        }
        nativeCont?.yield(native)
        nativeCont?.finish()
        opCont?.yield(operatorOutput)
        opCont?.finish()
        for waiter in waiters { waiter.resume() }
    }

    private func finishBothClosed() {
        finishBoth(native: .closed, operatorOutput: .closed)
    }

    private func waitForNativeClose(within limit: Duration) async {
        let waiterID = UUID()
        var timeout: Task<Void, Never>?
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let resumeImmediately: Bool = lock.withLock {
                if nativeClosed || underlyingEnded || transportFailed { return true }
                nativeCloseWaiters[waiterID] = continuation
                // Register before arming even a zero-length grace period.
                timeout = Task { [weak self] in
                    do { try await Task.sleep(for: limit) } catch { return }
                    self?.expireNativeCloseWaiter(waiterID)
                }
                return false
            }
            if resumeImmediately { continuation.resume() }
        }
        timeout?.cancel()
    }

    private func expireNativeCloseWaiter(_ id: UUID) {
        let waiters: [CheckedContinuation<Void, Never>] = lock.withLock {
            guard nativeCloseWaiters[id] != nil else { return [] }
            // A forced close is still a failure if the child later exits with status zero.
            transportFailed = true
            defer { nativeCloseWaiters.removeAll() }
            return Array(nativeCloseWaiters.values)
        }
        for waiter in waiters { waiter.resume() }
    }

    private func joinUnderlyingClose() async {
        let task: Task<Void, Never>? = lock.withLock {
            if let existing = closeTask { return existing }
            guard nativeLaunched else {
                underlyingEnded = true
                return nil
            }
            let reader = readerTask
            let created = Task { [transport] in
                await transport.close()
                // Process exit may precede stdout EOF. Let the reader report the last
                // frame or truncation. A stalled stream fails closed on cancellation.
                let cutoff = Task {
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                    reader?.cancel()
                }
                await reader?.value
                cutoff.cancel()
            }
            closeTask = created
            return created
        }
        await task?.value
        lock.withLock { readerTask = nil }
    }

    // MARK: - Framing Helpers

    private static func validatedPayload(_ line: Data) -> Data? {
        guard line.last == 0x0a else { return nil }
        let body = Data(line.dropLast())
        guard body.first == 0x7b, body.allSatisfy({ (0x20...0x7e).contains($0) }) else { return nil }
        return body
    }

    private static func frame(prefix: UInt8, line: Data) -> Data {
        var framed = Data(capacity: 1 + line.count)
        framed.append(prefix)
        framed.append(line)
        return framed
    }

    // MARK: - Channel Views

    private final class NativeView: NativeBridgeChannel, @unchecked Sendable {
        private let parent: SevenDuplexChannel
        init(_ parent: SevenDuplexChannel) { self.parent = parent }
        func launch() throws -> AsyncStream<NativeBridgeOutput> { try parent.launchNative() }
        func send(_ line: Data) -> Bool { parent.sendNative(line) }
        func close() async { await parent.closeNative() }
        // Native completion covers delivery of its terminal frame. The operator
        // independently checks the final process exit and stdout framing.
        var exitedCleanly: Bool {
            parent.lock.withLock {
                parent.nativeClosed && parent.nativeTerminalSent && !parent.transportFailed
            }
        }
    }

    private final class OperatorView: HostChannel, @unchecked Sendable {
        private let parent: SevenDuplexChannel
        init(_ parent: SevenDuplexChannel) { self.parent = parent }
        func launch() throws -> AsyncStream<HostOutput> { try parent.launchOperator() }
        func send(_ line: Data) -> Bool { parent.sendOperator(line) }
        func close() async { await parent.closeOperator() }
        var exitedCleanly: Bool { parent.exitedCleanly }
    }
}
