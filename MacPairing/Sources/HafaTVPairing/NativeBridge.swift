import Foundation

/// Offline private-pipe protocol bounds between HafaTVPairing and native-bridge.mjs.
/// Package-internal only: no production app entry, Keychain wiring, or Stage A/B bundle uses this.
package enum NativeBridgeLimits {
    /// Maximum bytes per ongoing control line (excluding trailing LF).
    package static let controlLineLimit = 256
    /// Maximum bytes for the single initial `ready` handshake line (parent -> child, excluding LF).
    package static let handshakeLineLimit = 4096
    /// Maximum safe integer matching JavaScript Number.MAX_SAFE_INTEGER.
    package static let maxSequence = 9_007_199_254_740_991
    /// Maximum per-request deadline window in milliseconds (10 seconds per spec.md).
    package static let maxTTLMs = 10_000
    /// How long shutdown waits for a pending operation's result after the coordinator stopped.
    package static let pendingResultGrace = Duration.seconds(1)
    /// Maximum distinct native launch attempts permitted in one bridge session.
    package static let maxAttemptsPerSession = 256
}

/// Hard wire or freshness violations. Any violation fails closed and stops the coordinator.
package enum NativeBridgeViolation: Error, Equatable, Sendable {
    case malformed
    case unexpectedField
    case overflow
    case invalidOp
    case invalidApp
    case invalidIdentifier
    case invalidTTL
    case staleSequence
    case staleGeneration
}

/// Semantic refusals for well-formed control requests that must not dispatch.
package enum NativeBridgeRefusal: Equatable, Sendable {
    case busy
    case unmappedApp
    case duplicateLaunch
    case alreadyOpen
    case missingBaseline
    case staleBaseline
    case attemptLimit
    case revoked
}

/// How a native bridge session ended, for the pairing owner. Every end disconnects the coordinator.
package enum NativeBridgeEnd: Equatable, Sendable {
    /// The operator or the child stopped it.
    case stopped
    /// The TV refused the saved pairing. Forget is required.
    case pairingRejected
    /// Startup, the connection, a timeout, the child or the protocol failed.
    case failed
}

/// Dispatch authority the operator can withdraw synchronously, from any thread, the moment a
/// Stop is accepted. A launch still waiting to claim its window then never leaves the Mac.
package final class NativeDispatchGate: @unchecked Sendable {
    private let lock = NSLock()
    private var revoked = false
    private var window: LaunchWindow?

    package init() {}

    package var isRevoked: Bool { lock.withLock { revoked } }

    package func revoke() {
        let pending: LaunchWindow? = lock.withLock {
            revoked = true
            defer { window = nil }
            return window
        }
        _ = pending?.cancelBeforeSend()
    }

    /// Holds the window for revocation. False once revoked: the launch must not start.
    func admit(_ launch: LaunchWindow) -> Bool {
        lock.withLock {
            guard !revoked else { return false }
            window = launch
            return true
        }
    }
}

/// Strictly allowlisted requests sent from the Node child to Swift over stdout.
/// Contains no destination URLs, launch APP_ID/NAME_SPACE values, MESSAGE payloads, or pairing commands.
package enum NativeBridgeRequest: Equatable, Sendable, PrivateValue {
    case current(seq: Int, generation: Int, attempt: String, ttlMs: Int)
    case launch(seq: Int, generation: Int, attempt: String, app: NativeApp, ttlMs: Int)
    case cancel(seq: Int, generation: Int, targetSeq: Int)
    case stop(seq: Int, generation: Int)

    package init(line: Data) throws(NativeBridgeViolation) {
        guard !line.isEmpty else { throw .malformed }
        guard line.count <= NativeBridgeLimits.controlLineLimit else { throw .overflow }
        guard line.allSatisfy({ (0x20...0x7e).contains($0) }) else { throw .malformed }
        let object: Any
        do { object = try JSONSerialization.jsonObject(with: line) }
        catch { throw .malformed }
        guard let fields = object as? [String: Any], let op = fields["op"] as? String else {
            throw .malformed
        }

        switch op {
        case "current":
            guard Set(fields.keys) == ["op", "seq", "generation", "attempt", "ttlMs"] else {
                throw .unexpectedField
            }
            let seq = try Self.strictInt(fields["seq"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            let generation = try Self.strictInt(fields["generation"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            let attempt = try Self.strictIdentifier(fields["attempt"])
            let ttlMs = try Self.strictInt(fields["ttlMs"], min: 1, max: NativeBridgeLimits.maxTTLMs, error: .invalidTTL)
            self = .current(seq: seq, generation: generation, attempt: attempt, ttlMs: ttlMs)

        case "launch":
            guard Set(fields.keys) == ["op", "seq", "generation", "attempt", "app", "ttlMs"] else {
                throw .unexpectedField
            }
            let seq = try Self.strictInt(fields["seq"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            let generation = try Self.strictInt(fields["generation"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            let attempt = try Self.strictIdentifier(fields["attempt"])
            guard let appName = fields["app"] as? String, let app = NativeApp(rawValue: appName) else {
                throw .invalidApp
            }
            let ttlMs = try Self.strictInt(fields["ttlMs"], min: 1, max: NativeBridgeLimits.maxTTLMs, error: .invalidTTL)
            self = .launch(seq: seq, generation: generation, attempt: attempt, app: app, ttlMs: ttlMs)

        case "cancel":
            guard Set(fields.keys) == ["op", "seq", "generation", "targetSeq"] else {
                throw .unexpectedField
            }
            let seq = try Self.strictInt(fields["seq"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            let generation = try Self.strictInt(fields["generation"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            let targetSeq = try Self.strictInt(fields["targetSeq"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            guard targetSeq < seq else { throw .staleSequence }
            self = .cancel(seq: seq, generation: generation, targetSeq: targetSeq)

        case "stop":
            guard Set(fields.keys) == ["op", "seq", "generation"] else {
                throw .unexpectedField
            }
            let seq = try Self.strictInt(fields["seq"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            let generation = try Self.strictInt(fields["generation"], min: 1, max: NativeBridgeLimits.maxSequence, error: .malformed)
            self = .stop(seq: seq, generation: generation)

        default:
            throw .invalidOp
        }
    }

    private static func strictInt(
        _ raw: Any?,
        min: Int,
        max: Int,
        error: NativeBridgeViolation
    ) throws(NativeBridgeViolation) -> Int {
        guard let number = raw as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              !CFNumberIsFloatType(number) else {
            throw error
        }
        let value = number.int64Value
        guard value >= Int64(min), value <= Int64(max) else { throw error }
        return Int(value)
    }

    private static func strictIdentifier(_ raw: Any?) throws(NativeBridgeViolation) -> String {
        guard let text = raw as? String, VizioAppIdentifier.isValidIdentifier(text) else {
            throw .invalidIdentifier
        }
        return text
    }
}

package enum NativeBridgeCurrentStatus: Equatable, Sendable, PrivateValue {
    case app(VizioAppIdentifier)
    case none
    case unknown
    case failed
    case pairingRejected
}

package enum NativeBridgeLaunchStatus: String, Equatable, Sendable {
    case accepted
    case notSent
    case uncertain
    case pairingRejected
}

/// Strictly typed messages sent from Swift to the Node child over stdin.
/// `ready` publishes readback identifiers only; launch bodies never leave Swift.
package enum NativeBridgeMessage: Equatable, Sendable, PrivateValue {
    case ready(generation: Int, binding: String, registry: VerifiedNativeAppRegistry)
    case currentResult(seq: Int, generation: Int, status: NativeBridgeCurrentStatus, ended: Bool)
    case launchResult(seq: Int, generation: Int, status: NativeBridgeLaunchStatus, ended: Bool)
    case stopped(seq: Int, generation: Int)
    case sessionEnded(generation: Int)

    private struct WireApp: Encodable {
        let appId: String
        let namespace: Int
    }

    private struct ReadyWire: Encodable {
        let binding: String
        let firmware: String
        let generation: Int
        let op: String
        let runtime: [WireApp]
        let services: [String: [WireApp]]
    }

    private struct CurrentAppWire: Encodable {
        let appId: String
        let ended: Bool
        let generation: Int
        let namespace: Int
        let op: String
        let seq: Int
        let status: String
    }

    private struct CurrentStatusWire: Encodable {
        let ended: Bool
        let generation: Int
        let op: String
        let seq: Int
        let status: String
    }

    private struct LaunchResultWire: Encodable {
        let ended: Bool
        let generation: Int
        let op: String
        let seq: Int
        let status: String
    }

    private struct StoppedWire: Encodable {
        let generation: Int
        let op: String
        let seq: Int
    }

    private struct SessionEndedWire: Encodable {
        let generation: Int
        let op: String
    }

    package func encodedLine() throws(NativeBridgeViolation) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let payload: Data
        let limit: Int

        switch self {
        case .ready(let generation, let binding, let registry):
            guard (1...NativeBridgeLimits.maxSequence).contains(generation),
                  Self.isValidBinding(binding) else { throw .malformed }
            let runtime = registry.runtime.map { WireApp(appId: $0.appID, namespace: $0.namespace) }
            var services: [String: [WireApp]] = [:]
            for app in NativeApp.allCases {
                guard let mapping = registry.mapping(for: app) else { continue }
                services[app.rawValue] = mapping.readback.map { WireApp(appId: $0.appID, namespace: $0.namespace) }
            }
            guard let encoded = try? encoder.encode(
                ReadyWire(binding: binding, firmware: registry.firmware, generation: generation,
                          op: "ready", runtime: runtime, services: services)
            ) else { throw .malformed }
            payload = encoded
            limit = NativeBridgeLimits.handshakeLineLimit

        case .currentResult(let seq, let generation, let status, let ended):
            guard (1...NativeBridgeLimits.maxSequence).contains(seq),
                  (1...NativeBridgeLimits.maxSequence).contains(generation) else { throw .malformed }
            limit = NativeBridgeLimits.controlLineLimit
            switch status {
            case .app(let id):
                guard !ended,
                      let encoded = try? encoder.encode(
                        CurrentAppWire(appId: id.appID, ended: false, generation: generation,
                                       namespace: id.namespace, op: "currentResult", seq: seq, status: "app")
                      ) else { throw .malformed }
                payload = encoded
            case .none:
                guard let encoded = try? encoder.encode(
                    CurrentStatusWire(ended: ended, generation: generation, op: "currentResult", seq: seq, status: "none")
                ) else { throw .malformed }
                payload = encoded
            case .unknown:
                guard let encoded = try? encoder.encode(
                    CurrentStatusWire(ended: ended, generation: generation, op: "currentResult", seq: seq, status: "unknown")
                ) else { throw .malformed }
                payload = encoded
            case .failed:
                guard let encoded = try? encoder.encode(
                    CurrentStatusWire(ended: ended, generation: generation, op: "currentResult", seq: seq, status: "failed")
                ) else { throw .malformed }
                payload = encoded
            case .pairingRejected:
                guard ended,
                      let encoded = try? encoder.encode(
                        CurrentStatusWire(ended: true, generation: generation, op: "currentResult", seq: seq, status: "pairingRejected")
                      ) else { throw .malformed }
                payload = encoded
            }

        case .launchResult(let seq, let generation, let status, let ended):
            guard (1...NativeBridgeLimits.maxSequence).contains(seq),
                  (1...NativeBridgeLimits.maxSequence).contains(generation) else { throw .malformed }
            switch status {
            case .accepted:
                guard !ended else { throw .malformed }
            case .notSent:
                break
            case .uncertain, .pairingRejected:
                guard ended else { throw .malformed }
            }
            guard let encoded = try? encoder.encode(
                LaunchResultWire(ended: ended, generation: generation, op: "launchResult", seq: seq, status: status.rawValue)
            ) else { throw .malformed }
            payload = encoded
            limit = NativeBridgeLimits.controlLineLimit

        case .stopped(let seq, let generation):
            guard (1...NativeBridgeLimits.maxSequence).contains(seq),
                  (1...NativeBridgeLimits.maxSequence).contains(generation),
                  let encoded = try? encoder.encode(StoppedWire(generation: generation, op: "stopped", seq: seq)) else {
                throw .malformed
            }
            payload = encoded
            limit = NativeBridgeLimits.controlLineLimit

        case .sessionEnded(let generation):
            guard (1...NativeBridgeLimits.maxSequence).contains(generation),
                  let encoded = try? encoder.encode(SessionEndedWire(generation: generation, op: "sessionEnded")) else {
                throw .malformed
            }
            payload = encoded
            limit = NativeBridgeLimits.controlLineLimit
        }

        guard payload.count <= limit else { throw .overflow }
        guard payload.allSatisfy({ (0x20...0x7e).contains($0) }) else { throw .malformed }
        var framed = payload
        framed.append(0x0a)
        return framed
    }

    private static func isValidBinding(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
}

package enum NativeBridgeOutput: Equatable, Sendable {
    case line(Data)
    case overflow
    case closed
}

package protocol NativeBridgeChannel: AnyObject, Sendable {
    func launch() throws -> AsyncStream<NativeBridgeOutput>
    func send(_ line: Data) -> Bool
    func close() async
    var exitedCleanly: Bool { get }
}

/// Splits child stdout into bounded lines. Any overlong line finishes the stream with `.overflow`.
package final class NativeBridgeLineReader: @unchecked Sendable {
    private let lock = NSLock()
    private let limit: Int
    private var buffer = Data()
    private var done = false
    private let continuation: AsyncStream<NativeBridgeOutput>.Continuation

    package init(limit: Int = NativeBridgeLimits.controlLineLimit,
                 continuation: AsyncStream<NativeBridgeOutput>.Continuation) {
        self.limit = limit
        self.continuation = continuation
    }

    package func consume(_ chunk: Data) -> Bool {
        lock.withLock {
            guard !done else { return false }
            guard !chunk.isEmpty else { return finish(.closed) }
            buffer.append(chunk)
            while let end = buffer.firstIndex(of: 0x0a) {
                let line = Data(buffer[buffer.startIndex..<end])
                buffer = Data(buffer[buffer.index(after: end)...])
                guard line.count <= limit else { return finish(.overflow) }
                continuation.yield(.line(line))
            }
            guard buffer.count <= limit else { return finish(.overflow) }
            return true
        }
    }

    private func finish(_ last: NativeBridgeOutput) -> Bool {
        done = true
        buffer = Data()
        continuation.yield(last)
        continuation.finish()
        return false
    }
}

/// Result of a tile's read-only `/app/current` observation under `TurnGate`.
package enum TileAppRead: Sendable {
    case observation(PanelObservation)
    case failed(PairingFailure)
    case pairingRejected

    var endsSession: Bool {
        switch self {
        case .observation: false
        case .failed(let failure): CurrentAppRead.failed(failure).endsSession
        case .pairingRejected: true
        }
    }
}

/// Parent-side bridge connecting one connected PairingCoordinator session to one private Node child.
/// Enforces monotonic sequence freshness, single in-flight serialization, fresh baseline prerequisite,
/// one-use LaunchWindow per attempt, and immediate revocation on Cancel, Stop, EOF, or protocol violation.
package actor NativeBridgeHost {
    package enum State: Equatable, Sendable {
        case idle, starting, running, stopped
    }

    package enum GatedCurrentCheckpoint: Sendable {
        case afterTake
        case afterBeginSending
    }

    private struct Baseline {
        let attempt: String
        let observed: VizioAppIdentifier
        let expiresAt: ContinuousClock.Instant
    }

    private struct TileTurn {
        let handle: TurnHandle
        let attempt: String
        let requestArrivedAt: ContinuousClock.Instant
        let readingArrivedAt: ContinuousClock.Instant
        let proofAfter: ContinuousClock.Instant
        var launchedApp: NativeApp?
        var externalSent: Bool
    }

    private enum OperationKind {
        case current
        case launch(LaunchWindow)
    }

    private struct ActiveOperation {
        let seq: Int
        let attempt: String
        let kind: OperationKind
        let task: Task<Void, Never>
    }

    private enum ShutdownReason {
        case startupFailed
        case parentStop
        case childStop(seq: Int)
        case eof
        case violation(NativeBridgeViolation)
        case sessionEnded
    }

    private let coordinator: PairingCoordinator
    private let target: Target
    private let registry: VerifiedNativeAppRegistry
    private let generation: Int
    private let channel: any NativeBridgeChannel
    private let turnGate: TurnGate?
    private let expectedLauncher: String?
    private let tileAppReader: (@Sendable () async -> TileAppRead)?
    private let gatedCurrentCheckpoint: (@Sendable (GatedCurrentCheckpoint) async -> Void)?
    private let beforeCancelRefuse: (@Sendable () async -> Void)?
    private let now: @Sendable () -> ContinuousClock.Instant
    private let schedule: TurnTimerScheduler
    /// Revoke this when Stop is accepted, before the child's own Stop reaches the bridge.
    package nonisolated let gate = NativeDispatchGate()

    package private(set) var state: State = .idle
    package private(set) var violation: NativeBridgeViolation?
    package private(set) var refusals: [NativeBridgeRefusal] = []
    package private(set) var readRequests = 0
    package private(set) var launchRequests = 0
    package private(set) var cancelledBeforeSend = 0
    package private(set) var completedCleanly = false
    /// Set when shutdown begins. Nil while the bridge has not ended.
    package private(set) var ending: NativeBridgeEnd?
    private var rejected = false
    private var endObserver: (@Sendable (NativeBridgeEnd) -> Void)?

    private var lastSeq = 0
    private var baseline: Baseline?
    private var launchedAttempts: Set<String> = []
    private var seenTileAttempts: Set<String> = []
    private var inFlightTileHandle: TurnHandle?
    private var tileTurn: TileTurn?
    private var externalTimerToken: UInt64 = 0
    private var externalTimer: (any TurnTimerHandle)?
    private var connection: UUID?
    private var active: ActiveOperation? {
        didSet {
            if active == nil { releaseIdleWaiters() }
        }
    }
    private var readerTask: Task<Void, Never>?
    private var shutdownTask: Task<Void, Never>?
    private var shutdownComplete = false
    private var stopWaiters: [CheckedContinuation<Void, Never>] = []
    private var idleWaiters: [CheckedContinuation<Void, Never>] = []

    package init(
        coordinator: PairingCoordinator,
        target: Target,
        registry: VerifiedNativeAppRegistry,
        generation: Int = 1,
        channel: any NativeBridgeChannel,
        turnGate: TurnGate? = nil,
        expectedLauncher: String? = nil,
        tileAppReader: (@Sendable () async -> TileAppRead)? = nil,
        gatedCurrentCheckpoint: (@Sendable (GatedCurrentCheckpoint) async -> Void)? = nil,
        beforeCancelRefuse: (@Sendable () async -> Void)? = nil,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        schedule: @escaping TurnTimerScheduler = TurnGate.defaultScheduler
    ) {
        self.coordinator = coordinator
        self.target = target
        self.registry = registry
        self.generation = generation
        self.channel = channel
        self.turnGate = turnGate
        self.expectedLauncher = expectedLauncher
        self.tileAppReader = tileAppReader
        self.gatedCurrentCheckpoint = gatedCurrentCheckpoint
        self.beforeCancelRefuse = beforeCancelRefuse
        self.now = now
        self.schedule = schedule
    }

    package func start() async throws {
        guard state == .idle else { throw PairingFailure.busy }
        state = .starting
        let stream: AsyncStream<NativeBridgeOutput>
        do {
            guard (1...NativeBridgeLimits.maxSequence).contains(generation),
                  registry.target == target else { throw PairingFailure.unavailable }
            guard let id = await coordinator.nativeConnection(for: registry), state == .starting else {
                throw PairingFailure.unconfirmed
            }
            connection = id
            let ready = try NativeBridgeMessage.ready(
                generation: generation, binding: target.recoveryBinding, registry: registry
            ).encodedLine()
            stream = try channel.launch()
            guard channel.send(ready) else { throw PairingFailure.unavailable }
        } catch {
            await beginShutdown(reason: .startupFailed)
            throw error as? PairingFailure ?? .unavailable
        }
        state = .running
        readerTask = Task { [weak self] in
            for await output in stream {
                guard let self else { return }
                await self.handle(output)
            }
            guard let self else { return }
            await self.handle(.closed)
        }
    }

    package func stop() async {
        await beginShutdown(reason: .parentStop)
    }

    package func waitUntilStopped() async {
        if shutdownComplete { return }
        await withCheckedContinuation { stopWaiters.append($0) }
    }

    package func waitUntilIdle() async {
        if active == nil { return }
        await withCheckedContinuation { idleWaiters.append($0) }
    }

    private func releaseIdleWaiters() {
        let waiters = idleWaiters
        idleWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }

    private func handle(_ output: NativeBridgeOutput) async {
        guard state == .running else { return }
        switch output {
        case .overflow:
            await beginShutdown(reason: .violation(.overflow))
        case .closed:
            await beginShutdown(reason: .eof)
        case .line(let data):
            let request: NativeBridgeRequest
            do {
                request = try NativeBridgeRequest(line: data)
            } catch {
                await beginShutdown(reason: .violation(error))
                return
            }
            await dispatch(request)
        }
    }

    private func dispatch(_ request: NativeBridgeRequest) async {
        guard state == .running, let connection else { return }
        switch request {
        case .current(let seq, let gen, let attempt, let ttlMs):
            guard await validateFreshness(seq: seq, generation: gen) else { return }
            if active != nil {
                refusals.append(.busy)
                sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: false))
                return
            }
            if let turnGate {
                await dispatchGatedCurrent(seq: seq, attempt: attempt, ttlMs: ttlMs, turnGate: turnGate)
                return
            }
            baseline = nil
            readRequests += 1
            let startedAt = now()
            let opDeadline = startedAt + .milliseconds(ttlMs)
            let coordinator = coordinator
            let target = target
            let firmware = registry.firmware
            let task = Task { [weak self] in
                let read = await coordinator.readCurrentApp(on: target, firmware: firmware, connection: connection)
                await self?.finishCurrent(seq: seq, attempt: attempt, deadline: opDeadline, read: read)
            }
            active = ActiveOperation(seq: seq, attempt: attempt, kind: .current, task: task)

        case .launch(let seq, let gen, let attempt, let app, let ttlMs):
            guard await validateFreshness(seq: seq, generation: gen) else { return }
            if active != nil {
                refusals.append(.busy)
                sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
                return
            }
            if let turnGate {
                await dispatchGatedLaunch(seq: seq, attempt: attempt, app: app, ttlMs: ttlMs,
                                          connection: connection, turnGate: turnGate)
                return
            }
            guard let mapping = registry.mapping(for: app) else {
                refusals.append(.unmappedApp)
                sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
                return
            }
            guard !launchedAttempts.contains(attempt) else {
                refusals.append(.duplicateLaunch)
                sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
                return
            }
            guard launchedAttempts.count < NativeBridgeLimits.maxAttemptsPerSession else {
                refusals.append(.attemptLimit)
                sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
                return
            }
            guard let currentBaseline = baseline, currentBaseline.attempt == attempt else {
                refusals.append(.missingBaseline)
                sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
                return
            }
            guard !mapping.readback.contains(currentBaseline.observed) else {
                baseline = nil
                refusals.append(.alreadyOpen)
                sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
                return
            }
            let currentTime = now()
            let remainingBaseline = currentTime.duration(to: currentBaseline.expiresAt)
            guard remainingBaseline > .zero else {
                baseline = nil
                refusals.append(.staleBaseline)
                sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
                return
            }
            let requested = Duration.milliseconds(ttlMs)
            let effectiveTTL = min(requested, remainingBaseline)
            let opDeadline = currentTime + effectiveTTL
            let window = LaunchWindow(deadline: ContinuousClock.now + effectiveTTL)
            // One-use dispatch window: consume the baseline and record the attempt before any await.
            baseline = nil
            guard gate.admit(window) else {
                refusals.append(.revoked)
                sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
                return
            }
            launchedAttempts.insert(attempt)
            launchRequests += 1
            let coordinator = coordinator
            let target = target
            let firmware = registry.firmware
            let task = Task { [weak self] in
                let result = await coordinator.launchNativeApp(app, on: target, firmware: firmware, window: window, connection: connection)
                await self?.finishLaunch(seq: seq, deadline: opDeadline, result: result)
            }
            active = ActiveOperation(seq: seq, attempt: attempt, kind: .launch(window), task: task)

        case .cancel(let seq, let gen, let targetSeq):
            guard await validateFreshness(seq: seq, generation: gen) else { return }
            guard let op = active, op.seq == targetSeq, !op.task.isCancelled else { return }
            // Keep the slot until the coordinator reports any terminal outcome, but mark
            // cancelled and send any pre-send reply before awaiting TurnGate so finishLaunch
            // cannot interleave a duplicate reply.
            op.task.cancel()
            if case .launch(let window) = op.kind, window.cancelBeforeSend() {
                cancelledBeforeSend += 1
                sendControl(.launchResult(seq: targetSeq, generation: generation, status: .notSent, ended: false))
                if let turnGate, let tile = tileTurn, tile.attempt == op.attempt {
                    tileTurn = nil
                    if let beforeCancelRefuse { await beforeCancelRefuse() }
                    _ = await turnGate.refuse(for: tile.handle, reason: .cancelled)
                }
            } else if case .current = op.kind {
                if baseline?.attempt == op.attempt { baseline = nil }
                if let turnGate, let handle = inFlightTileHandle {
                    inFlightTileHandle = nil
                    _ = await turnGate.refuse(for: handle, reason: .cancelled, beforeHanding: true)
                }
            }

        case .stop(let seq, let gen):
            guard await validateFreshness(seq: seq, generation: gen) else { return }
            await beginShutdown(reason: .childStop(seq: seq))
        }
    }

    private func validateFreshness(seq: Int, generation gen: Int) async -> Bool {
        guard gen == generation else {
            await beginShutdown(reason: .violation(.staleGeneration))
            return false
        }
        guard seq > lastSeq else {
            await beginShutdown(reason: .violation(.staleSequence))
            return false
        }
        lastSeq = seq
        return true
    }

    private func finishCurrent(
        seq: Int,
        attempt: String,
        deadline: ContinuousClock.Instant,
        read: CurrentAppRead
    ) async {
        // A refusal is kept even when Stop or a cancel already ended this operation: the
        // coordinator has blocked the credential, so the owner must offer Forget.
        if read == .pairingRejected || read == .failed(.forgetRequired) { noteRejection() }
        guard state == .running, active?.seq == seq else { return }
        let cancelled = active?.task.isCancelled == true
        active = nil
        if cancelled {
            if read.endsSession { await beginShutdown(reason: .parentStop) }
            return
        }
        let expired = now() >= deadline
        let ended = read.endsSession

        if expired {
            if baseline?.attempt == attempt { baseline = nil }
            let status: NativeBridgeCurrentStatus = read == .pairingRejected ? .pairingRejected : .failed
            sendControl(.currentResult(seq: seq, generation: generation, status: status, ended: ended))
            if ended { await beginShutdown(reason: .sessionEnded) }
            return
        }

        switch read {
        case .reading(.app(let id)):
            // Every recorded slot at another address reads alike, so it is never a baseline.
            if !launchedAttempts.contains(attempt), id != VizioAppIdentifier.otherAddress {
                baseline = Baseline(attempt: attempt, observed: id, expiresAt: deadline)
            } else if baseline?.attempt == attempt {
                baseline = nil
            }
            sendControl(.currentResult(seq: seq, generation: generation, status: .app(id), ended: false))
        case .reading(.none):
            if baseline?.attempt == attempt { baseline = nil }
            sendControl(.currentResult(seq: seq, generation: generation, status: .none, ended: false))
        case .reading(.unknown):
            if baseline?.attempt == attempt { baseline = nil }
            sendControl(.currentResult(seq: seq, generation: generation, status: .unknown, ended: false))
        case .failed:
            if baseline?.attempt == attempt { baseline = nil }
            sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: ended))
            if ended { await beginShutdown(reason: .sessionEnded) }
        case .pairingRejected:
            baseline = nil
            sendControl(.currentResult(seq: seq, generation: generation, status: .pairingRejected, ended: true))
            await beginShutdown(reason: .sessionEnded)
        }
    }

    private func finishLaunch(
        seq: Int,
        deadline: ContinuousClock.Instant,
        result: LauncherDispatch,
        gateHandle: TurnHandle? = nil,
        window: LaunchWindow? = nil
    ) async {
        if result == .pairingRejected || result == .notSent(.forgetRequired) { noteRejection() }
        if let turnGate, let gateHandle {
            if window?.wasClaimed == true {
                _ = await turnGate.tvAnswered(for: gateHandle)
            } else {
                let reason: TurnRefusalReason = result == .notSent(.cancelled) ? .cancelled : .failed
                _ = await turnGate.refuse(for: gateHandle, reason: reason)
                if tileTurn?.handle == gateHandle { tileTurn = nil }
            }
        }
        guard state == .running, active?.seq == seq else { return }
        let cancelled = active?.task.isCancelled == true
        active = nil
        if cancelled {
            if result.interruptedResult.endsSession { await beginShutdown(reason: .parentStop) }
            return
        }
        let effective = now() >= deadline ? result.interruptedResult : result

        let status: NativeBridgeLaunchStatus
        let ended: Bool
        switch effective {
        case .acceptedByTV:
            status = .accepted
            ended = false
        case .notSent:
            status = .notSent
            ended = effective.endsSession
        case .uncertain:
            status = .uncertain
            ended = true
        case .pairingRejected:
            status = .pairingRejected
            ended = true
        }

        sendControl(.launchResult(seq: seq, generation: generation, status: status, ended: ended))
        if ended { await beginShutdown(reason: .sessionEnded) }
    }

    // MARK: - Gated Tile Turns

    /// Feeds a fresh panel observation from the daemon poll loop so an active Jellyfin or
    /// native tile turn can confirm `opened` as soon as the TV reports its destination.
    package func observeTileProof(_ observation: PanelObservation, jellyfin: String) async {
        guard let turnGate, let tile = tileTurn,
              observation.identity.isPresent,
              observation.arrivedAt >= tile.proofAfter,
              case .smartCast(.app(let observed)) = observation.reading else { return }
        if let launchedApp = tile.launchedApp {
            guard let mapping = registry.mapping(for: launchedApp),
                  mapping.readback.contains(observed) else { return }
            if await turnGate.confirmOpened(for: tile.handle, proofArrivedAt: observation.arrivedAt) {
                tileTurn = nil
            }
        } else {
            guard registry.runtime.contains(where: { $0.slot == observed.slot }),
                  observed.message == jellyfin else { return }
            cancelExternalTileTimer()
            if !tile.externalSent {
                tileTurn?.externalSent = true
                let remaining = max(.zero, now().duration(to: tile.requestArrivedAt + TurnLimits.externalTileHold))
                _ = await turnGate.markExternalSend(for: tile.handle, confirmationWindow: remaining)
            }
            if await turnGate.confirmOpened(for: tile.handle, proofArrivedAt: observation.arrivedAt) {
                tileTurn = nil
            }
        }
    }

    private func dispatchGatedCurrent(seq: Int, attempt: String, ttlMs: Int, turnGate: TurnGate) async {
        // Post-launch readback polls for an already-launched attempt never take a new turn.
        if launchedAttempts.contains(attempt) {
            guard let tileAppReader else {
                sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: false))
                return
            }
            readRequests += 1
            let opDeadline = now() + .milliseconds(ttlMs)
            let task = Task { [weak self] in
                let read = await tileAppReader()
                await self?.finishGatedReadback(seq: seq, attempt: attempt, deadline: opDeadline, read: read)
            }
            active = ActiveOperation(seq: seq, attempt: attempt, kind: .current, task: task)
            return
        }

        // Only the first `current` for a new choice takes a turn. A repeated unlaunched `current`
        // for the same attempt cannot refresh a stale baseline.
        guard !seenTileAttempts.contains(attempt), let expectedLauncher, let tileAppReader else {
            refusals.append(.busy)
            sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: false))
            return
        }
        seenTileAttempts.insert(attempt)
        readRequests += 1
        let requestArrivedAt = now()
        let opDeadline = requestArrivedAt + .milliseconds(ttlMs)
        let task = Task { [weak self] in
            let takeResult = await turnGate.take(.tile)
            guard case .taken(let handle) = takeResult else {
                await self?.finishGatedFirstCurrent(
                    seq: seq, attempt: attempt, deadline: opDeadline,
                    requestArrivedAt: requestArrivedAt,
                    expectedLauncher: expectedLauncher,
                    handle: nil, read: nil
                )
                return
            }
            guard let self else {
                _ = await turnGate.refuse(for: handle, reason: .cancelled, beforeHanding: true)
                return
            }
            if let checkpoint = self.gatedCurrentCheckpoint { await checkpoint(.afterTake) }
            let attached = await self.attachInFlightTileHandle(handle, seq: seq)
            guard attached, !Task.isCancelled else {
                await self.finishGatedFirstCurrent(
                    seq: seq, attempt: attempt, deadline: opDeadline,
                    requestArrivedAt: requestArrivedAt,
                    expectedLauncher: expectedLauncher,
                    handle: handle, read: nil
                )
                return
            }
            let beginResult = await turnGate.beginSending(for: handle)
            guard beginResult == .ready else {
                await self.finishGatedFirstCurrent(
                    seq: seq, attempt: attempt, deadline: opDeadline,
                    requestArrivedAt: requestArrivedAt,
                    expectedLauncher: expectedLauncher,
                    handle: nil, read: nil
                )
                return
            }
            if let checkpoint = self.gatedCurrentCheckpoint { await checkpoint(.afterBeginSending) }
            guard !Task.isCancelled else {
                await self.finishGatedFirstCurrent(
                    seq: seq, attempt: attempt, deadline: opDeadline,
                    requestArrivedAt: requestArrivedAt,
                    expectedLauncher: expectedLauncher,
                    handle: handle, read: nil
                )
                return
            }
            let read = await tileAppReader()
            await self.finishGatedFirstCurrent(
                seq: seq, attempt: attempt, deadline: opDeadline,
                requestArrivedAt: requestArrivedAt,
                expectedLauncher: expectedLauncher,
                handle: handle, read: read
            )
        }
        active = ActiveOperation(seq: seq, attempt: attempt, kind: .current, task: task)
    }

    private func attachInFlightTileHandle(_ handle: TurnHandle, seq: Int) -> Bool {
        guard state == .running, active?.seq == seq, active?.task.isCancelled == false else { return false }
        baseline = nil
        inFlightTileHandle = handle
        return true
    }

    private func finishGatedFirstCurrent(
        seq: Int,
        attempt: String,
        deadline: ContinuousClock.Instant,
        requestArrivedAt: ContinuousClock.Instant,
        expectedLauncher: String,
        handle: TurnHandle?,
        read: TileAppRead?
    ) async {
        if let handle, inFlightTileHandle == handle { inFlightTileHandle = nil }
        else if active?.seq == seq { inFlightTileHandle = nil }
        if case .pairingRejected = read { noteRejection() }
        if case .failed(.forgetRequired) = read { noteRejection() }

        guard state == .running, active?.seq == seq else {
            if let turnGate, let handle { _ = await turnGate.refuse(for: handle, reason: .cancelled, beforeHanding: true) }
            return
        }
        let cancelled = active?.task.isCancelled == true
        active = nil
        if cancelled {
            if let turnGate, let handle { _ = await turnGate.refuse(for: handle, reason: .cancelled, beforeHanding: true) }
            if read?.endsSession == true { await beginShutdown(reason: .parentStop) }
            return
        }
        guard let turnGate, let handle, let read else {
            if let turnGate, let handle { _ = await turnGate.refuse(for: handle, reason: .cancelled, beforeHanding: true) }
            refusals.append(.busy)
            sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: false))
            return
        }

        switch read {
        case .observation(let obs):
            let currentTime = now()
            let notExpired = currentTime < deadline
            let fresh = obs.arrivedAt <= currentTime && currentTime < obs.arrivedAt + TurnLimits.readingFreshness
            let exactRuntime: VizioAppIdentifier?
            if obs.identity.isPresent,
               case .smartCast(.app(let observed)) = obs.reading,
               observed.message == expectedLauncher,
               let runtime = registry.runtime.first(where: { $0.slot == observed.slot }) {
                exactRuntime = runtime
            } else {
                exactRuntime = nil
            }
            guard notExpired, fresh, let runtime = exactRuntime else {
                let reason: TurnRefusalReason = (!notExpired || !fresh) ? .timedOut : .changed
                _ = await turnGate.refuse(for: handle, reason: reason, beforeHanding: true)
                sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: false))
                return
            }
            let snap = await turnGate.snapshot()
            let connected = await coordinator.isConnected
            guard state == .running, connected,
                  snap.activeTurn?.handle == handle,
                  snap.activeTurn?.step == .sending(saved: true) else {
                _ = await turnGate.refuse(for: handle, reason: .timedOut, beforeHanding: true)
                sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: false))
                return
            }
            baseline = Baseline(
                attempt: attempt,
                observed: runtime,
                expiresAt: min(deadline, obs.arrivedAt + TurnLimits.readingFreshness)
            )
            tileTurn = TileTurn(
                handle: handle,
                attempt: attempt,
                requestArrivedAt: requestArrivedAt,
                readingArrivedAt: obs.arrivedAt,
                proofAfter: obs.arrivedAt,
                launchedApp: nil,
                externalSent: false
            )
            sendControl(.currentResult(seq: seq, generation: generation, status: .app(runtime), ended: false))
            // Call markExternalSend only once the 1 s freshness window has passed with no
            // send request, with what is left of the 13 s from the reading request.
            let preSendGuard = requestArrivedAt + TurnLimits.preSendTimeout - .milliseconds(50)
            let fallbackAt = min(obs.arrivedAt + TurnLimits.readingFreshness, preSendGuard)
            let delay = max(.zero, now().duration(to: fallbackAt))
            armExternalTileTimer(for: handle, delay: delay)

        case .failed(let reason):
            _ = await turnGate.refuse(for: handle, reason: .failed, beforeHanding: true)
            let ended = CurrentAppRead.failed(reason).endsSession
            sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: ended))
            if ended { await beginShutdown(reason: .sessionEnded) }

        case .pairingRejected:
            _ = await turnGate.refuse(for: handle, reason: .failed, beforeHanding: true)
            sendControl(.currentResult(seq: seq, generation: generation, status: .pairingRejected, ended: true))
            await beginShutdown(reason: .sessionEnded)
        }
    }

    private func finishGatedReadback(
        seq: Int,
        attempt: String,
        deadline: ContinuousClock.Instant,
        read: TileAppRead
    ) async {
        if case .pairingRejected = read { noteRejection() }
        if case .failed(.forgetRequired) = read { noteRejection() }
        guard state == .running, active?.seq == seq else { return }
        let cancelled = active?.task.isCancelled == true
        active = nil
        if cancelled {
            if read.endsSession { await beginShutdown(reason: .parentStop) }
            return
        }
        let expired = now() >= deadline
        let ended = read.endsSession
        if expired {
            let status: NativeBridgeCurrentStatus = (read.endsSession && rejected) ? .pairingRejected : .failed
            sendControl(.currentResult(seq: seq, generation: generation, status: status, ended: ended))
            if ended { await beginShutdown(reason: .sessionEnded) }
            return
        }
        switch read {
        case .observation(let obs):
            if let turnGate, let tile = tileTurn, tile.attempt == attempt,
               let launchedApp = tile.launchedApp,
               obs.identity.isPresent,
               case .smartCast(.app(let observed)) = obs.reading,
               let mapping = registry.mapping(for: launchedApp),
               mapping.readback.contains(observed) {
                if await turnGate.confirmOpened(for: tile.handle, proofArrivedAt: obs.arrivedAt) {
                    tileTurn = nil
                }
            }
            let canonical: CurrentAppReading
            if case .smartCast(let raw) = obs.reading {
                canonical = registry.canonical(raw)
            } else {
                canonical = .unknown
            }
            switch canonical {
            case .app(let id):
                sendControl(.currentResult(seq: seq, generation: generation, status: .app(id), ended: false))
            case .none:
                sendControl(.currentResult(seq: seq, generation: generation, status: .none, ended: false))
            case .unknown:
                sendControl(.currentResult(seq: seq, generation: generation, status: .unknown, ended: false))
            }
        case .failed:
            sendControl(.currentResult(seq: seq, generation: generation, status: .failed, ended: ended))
            if ended { await beginShutdown(reason: .sessionEnded) }
        case .pairingRejected:
            sendControl(.currentResult(seq: seq, generation: generation, status: .pairingRejected, ended: true))
            await beginShutdown(reason: .sessionEnded)
        }
    }

    private func closeUnlaunchedTile(_ tile: TileTurn, reason: TurnRefusalReason, on turnGate: TurnGate) async {
        cancelExternalTileTimer()
        if tile.externalSent {
            _ = await turnGate.externalNotReleased(for: tile.handle, reason: reason)
        } else {
            _ = await turnGate.refuse(for: tile.handle, reason: reason)
        }
        if tileTurn?.handle == tile.handle { tileTurn = nil }
    }

    private func dispatchGatedLaunch(
        seq: Int,
        attempt: String,
        app: NativeApp,
        ttlMs: Int,
        connection: UUID,
        turnGate: TurnGate
    ) async {
        guard let mapping = registry.mapping(for: app) else {
            if let tile = tileTurn, tile.attempt == attempt, tile.launchedApp == nil {
                await closeUnlaunchedTile(tile, reason: .refused, on: turnGate)
            }
            refusals.append(.unmappedApp)
            sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
            return
        }
        guard !launchedAttempts.contains(attempt) else {
            refusals.append(.duplicateLaunch)
            sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
            return
        }
        guard launchedAttempts.count < NativeBridgeLimits.maxAttemptsPerSession else {
            if let tile = tileTurn, tile.attempt == attempt, tile.launchedApp == nil {
                await closeUnlaunchedTile(tile, reason: .refused, on: turnGate)
            }
            refusals.append(.attemptLimit)
            sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
            return
        }
        guard let currentBaseline = baseline, currentBaseline.attempt == attempt,
              let tile = tileTurn, tile.attempt == attempt, tile.launchedApp == nil else {
            refusals.append(.missingBaseline)
            sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
            return
        }
        cancelExternalTileTimer()
        guard !mapping.readback.contains(currentBaseline.observed) else {
            baseline = nil
            await closeUnlaunchedTile(tile, reason: .alreadyOpen, on: turnGate)
            refusals.append(.alreadyOpen)
            sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
            return
        }
        let currentTime = now()
        let remainingBaseline = currentTime.duration(to: currentBaseline.expiresAt)
        guard !tile.externalSent, remainingBaseline > .zero else {
            baseline = nil
            await closeUnlaunchedTile(tile, reason: .timedOut, on: turnGate)
            refusals.append(.staleBaseline)
            sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
            return
        }
        guard let window = await turnGate.issuePass(for: tile.handle, readingArrivedAt: tile.readingArrivedAt) else {
            baseline = nil
            await closeUnlaunchedTile(tile, reason: .timedOut, on: turnGate)
            refusals.append(.staleBaseline)
            sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
            return
        }
        guard state == .running else {
            await closeUnlaunchedTile(tile, reason: .cancelled, on: turnGate)
            return
        }
        baseline = nil
        guard gate.admit(window) else {
            await closeUnlaunchedTile(tile, reason: .cancelled, on: turnGate)
            refusals.append(.revoked)
            sendControl(.launchResult(seq: seq, generation: generation, status: .notSent, ended: false))
            return
        }
        tileTurn?.launchedApp = app
        launchedAttempts.insert(attempt)
        launchRequests += 1
        let requested = Duration.milliseconds(ttlMs)
        let opDeadline = currentTime + min(requested, TurnLimits.tvAnswerTimeout)
        let coordinator = coordinator
        let target = target
        let firmware = registry.firmware
        let handle = tile.handle
        let task = Task { [weak self] in
            let result = await coordinator.launchNativeApp(app, on: target, firmware: firmware, window: window, connection: connection)
            await self?.finishLaunch(seq: seq, deadline: opDeadline, result: result, gateHandle: handle, window: window)
        }
        active = ActiveOperation(seq: seq, attempt: attempt, kind: .launch(window), task: task)
    }

    private func armExternalTileTimer(for handle: TurnHandle, delay: Duration) {
        cancelExternalTileTimer()
        externalTimerToken += 1
        let token = externalTimerToken
        externalTimer = schedule(delay) { [weak self] in
            await self?.handleExternalTileTimer(token: token, handle: handle)
        }
    }

    private func cancelExternalTileTimer() {
        externalTimerToken += 1
        externalTimer?.cancel()
        externalTimer = nil
    }

    private func handleExternalTileTimer(token: UInt64, handle: TurnHandle) async {
        guard token == externalTimerToken else { return }
        externalTimer = nil
        guard let turnGate, let tile = tileTurn, tile.handle == handle,
              tile.launchedApp == nil, !tile.externalSent else { return }
        tileTurn?.externalSent = true
        let remaining = max(.zero, now().duration(to: tile.requestArrivedAt + TurnLimits.externalTileHold))
        _ = await turnGate.markExternalSend(for: handle, confirmationWindow: remaining)
    }

    private func sendControl(_ message: NativeBridgeMessage) {
        guard let line = try? message.encodedLine() else { return }
        _ = channel.send(line)
    }

    private func beginShutdown(reason: ShutdownReason) async {
        if let existing = shutdownTask {
            await existing.value
            return
        }
        state = .stopped
        baseline = nil
        cancelExternalTileTimer()

        let inFlightToRefuse = inFlightTileHandle
        inFlightTileHandle = nil

        let externalTileToMark: (handle: TurnHandle, remaining: Duration)?
        if let tile = tileTurn, tile.launchedApp == nil, !tile.externalSent {
            // `currentResult(.app)` was already sent to the child, so it may have released Jellyfin.
            tileTurn?.externalSent = true
            let remaining = max(.zero, now().duration(to: tile.requestArrivedAt + TurnLimits.externalTileHold))
            externalTileToMark = (tile.handle, remaining)
        } else {
            externalTileToMark = nil
        }

        if case .violation(let v) = reason { violation = v }
        ending = switch reason {
        case _ where rejected: .pairingRejected
        case .parentStop, .childStop: .stopped
        default: .failed
        }

        var sentTerminalResult = false
        let pending = active
        active = nil
        var cancelledLaunchHandle: TurnHandle?
        if case .launch(let window) = pending?.kind, pending?.task.isCancelled == false, window.cancelBeforeSend() {
            cancelledBeforeSend += 1
            if let tile = tileTurn, tile.attempt == pending?.attempt {
                cancelledLaunchHandle = tile.handle
                tileTurn = nil
            }
            if let pending, case .parentStop = reason {
                sentTerminalResult = true
                // Return the exact revocation proof before closing the session.
                sendControl(.launchResult(seq: pending.seq, generation: generation, status: .notSent, ended: true))
            }
        }
        pending?.task.cancel()

        if case .parentStop = reason, !sentTerminalResult {
            sendControl(.sessionEnded(generation: generation))
        }

        let coordinator = coordinator
        let channel = channel
        let generation = generation
        let connection = connection
        let turnGate = turnGate
        // Assign shutdownTask before any await so a concurrent shutdown joins instead of running twice.
        let task = Task { [weak self] in
            if let turnGate {
                if let handle = inFlightToRefuse {
                    _ = await turnGate.refuse(for: handle, reason: .cancelled, beforeHanding: true)
                }
                if let external = externalTileToMark {
                    _ = await turnGate.markExternalSend(for: external.handle, confirmationWindow: external.remaining)
                }
                if let handle = cancelledLaunchHandle {
                    _ = await turnGate.refuse(for: handle, reason: .cancelled)
                }
            }
            if let connection { await coordinator.stop(connection: connection) }
            // Let a pending operation's result land, so a refusal it reported is part of how
            // this bridge ended. Bounded: an operation that ignores cancellation is left behind.
            if let pending { await firstOf(pending.task, orAfter: NativeBridgeLimits.pendingResultGrace) }
            // The coordinator bounds cancellation. A late callback has no active sequence.
            if case .childStop(let seq) = reason {
                await self?.sendControl(.stopped(seq: seq, generation: generation))
            }
            await channel.close()
            await self?.finishShutdown()
        }
        shutdownTask = task
        await task.value
    }

    private func noteRejection() {
        rejected = true
        guard let current = ending, current != .pairingRejected else { return }
        ending = .pairingRejected
        // A refusal that lands after the owner heard the end corrects it.
        if shutdownComplete { endObserver?(.pairingRejected) }
    }

    /// Called once when the bridge ends, and again if a late refusal changes how it ended.
    /// Set before start().
    package func observeEnd(_ observer: @escaping @Sendable (NativeBridgeEnd) -> Void) {
        endObserver = observer
    }

    private func finishShutdown() {
        completedCleanly = violation == nil && channel.exitedCleanly
        readerTask?.cancel()
        readerTask = nil
        shutdownComplete = true
        endObserver?(ending ?? .failed)
        let waiters = stopWaiters
        stopWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }
}
