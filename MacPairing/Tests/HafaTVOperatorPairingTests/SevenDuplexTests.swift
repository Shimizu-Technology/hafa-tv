import Foundation
import Testing
@testable import HafaTVOperator
@testable import HafaTVPairing
@testable import HafaTVOperatorPairing

// Synthetic identities, firmware, and app IDs only. Never touches Keychain, sockets, or real TVs.
private let duplexNode = ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"]
private let duplexFirmware = "synthetic-fw-1"
private let duplexAlpha = try! Target(
    stableID: "synthetic-duplex-A",
    model: "V655-G9",
    leafSHA256: Data(repeating: 7, count: 32)
)
private let duplexToken = try! PairingToken(bytes: Data("synthetic-duplex-token".utf8))
private let duplexPIN = try! PIN("0000")
private let duplexRuntime = try! VizioAppIdentifier(appID: "synthetic-runtime", namespace: 4)
private let duplexStartApp = try! VizioAppIdentifier(appID: "synthetic-start", namespace: 2)

// MARK: - Test Doubles

private final class FakeRawTransport: HostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var sentFrames: [Data] = []
    private var closedCount = 0
    private var cleanExit: Bool
    private var isClosed = false

    init(cleanExit: Bool = true) {
        self.cleanExit = cleanExit
    }

    var sent: [Data] { lock.withLock { sentFrames } }
    var closeCount: Int { lock.withLock { closedCount } }
    var exitedCleanly: Bool { lock.withLock { isClosed && cleanExit } }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: HostOutput.self)
        lock.withLock { continuation = cont }
        return stream
    }

    func send(_ line: Data) -> Bool {
        lock.withLock {
            guard !isClosed else { return false }
            sentFrames.append(line)
            return true
        }
    }

    func yield(_ output: HostOutput) {
        let cont = lock.withLock { continuation }
        cont?.yield(output)
        if output == .closed || output == .overflow {
            cont?.finish()
        }
    }

    func yieldLine(_ text: String) {
        yield(.line(Data(text.utf8)))
    }

    func close() async {
        let cont: AsyncStream<HostOutput>.Continuation? = lock.withLock {
            closedCount += 1
            isClosed = true
            defer { continuation = nil }
            return continuation
        }
        cont?.yield(.closed)
        cont?.finish()
    }
}

private final class DuplexStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: Entry] = [:]

    func read(_ account: String) throws -> Entry? { lock.withLock { entries[account] } }

    func insert(_ record: Record) throws {
        try lock.withLock {
            guard entries[record.account] == nil else { throw PairingFailure.storageUnavailable }
            entries[record.account] = .credential(record)
        }
    }

    func replace(_ account: String, with entry: Entry) throws {
        try lock.withLock {
            guard entries[account] != nil else { throw PairingFailure.storageUnavailable }
            entries[account] = entry
        }
    }

    func delete(_ account: String) throws { lock.withLock { entries[account] = nil } }

    func hasCredential(_ target: Target) -> Bool {
        lock.withLock {
            if case .credential = entries[target.account] { return true }
            return false
        }
    }
}

/// Synthetic authorized peer with native readback/launch only (never conforms to LauncherChannel).
private actor DuplexPeer: NativeAppChannel {
    var verifiedFirmware: String? = duplexFirmware
    nonisolated let nativeApps: VerifiedNativeAppRegistry?
    private var readQueue: [CurrentAppRead]
    private(set) var closed = false
    private(set) var reads: [(Target, String)] = []
    private(set) var dispatchedLaunches: [(NativeApp, Target, String)] = []

    init(registry: VerifiedNativeAppRegistry, reads: [CurrentAppRead]) {
        self.nativeApps = registry
        self.readQueue = reads
    }

    func identity() -> Target { duplexAlpha }
    func requestPIN(clientID: UUID, name: String, boundTo: Target) {}
    func pair(pin: PIN, boundTo: Target) -> PairingToken { duplexToken }
    func validate(token: PairingToken, boundTo: Target) -> Validation { .accepted }
    func close() async { closed = true }

    func readCurrentApp(boundTo target: Target, firmware: String) async -> CurrentAppRead {
        reads.append((target, firmware))
        if readQueue.count > 1 { return readQueue.removeFirst() }
        return readQueue.first ?? .reading(.app(duplexStartApp))
    }

    func launchNativeApp(
        _ app: NativeApp,
        boundTo target: Target,
        firmware: String,
        window: LaunchWindow
    ) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        dispatchedLaunches.append((app, target, firmware))
        return .acceptedByTV
    }
}

/// Records every raw framed line crossing the real HostProcess without altering framing or limits.
private final class DuplexPipeRecorder: HostChannel, @unchecked Sendable {
    private let process: HostProcess
    private let lock = NSLock()
    private var toChild: [Data] = []
    private var fromChild: [HostOutput] = []

    var exitedCleanly: Bool { process.exitedCleanly }
    var sentFrames: [Data] { lock.withLock { toChild } }
    var receivedOutputs: [HostOutput] { lock.withLock { fromChild } }

    init(_ configuration: HostConfiguration) {
        self.process = HostProcess(
            configuration,
            lineLimit: SevenDuplexChannel.childLineLimit,
            rejectTruncated: true
        )
    }

    func launch() throws -> AsyncStream<HostOutput> {
        let inner = try process.launch()
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        Task {
            for await output in inner {
                lock.withLock { fromChild.append(output) }
                continuation.yield(output)
            }
            continuation.finish()
        }
        return stream
    }

    func send(_ line: Data) -> Bool {
        guard process.send(line) else { return false }
        lock.withLock { toChild.append(line) }
        return true
    }

    func close() async { await process.close() }

    func expectFramedContractAndNoPrivateLeak() throws {
        let outgoing = sentFrames
        let incoming = receivedOutputs
        let forbidden = [
            duplexAlpha.stableID,
            "\"\(duplexPIN.digits)\"",
            duplexAlpha.leafSHA256.base64EncodedString(),
            duplexAlpha.leafSHA256.map { String(format: "%02x", $0) }.joined(),
            "synthetic-private-",
            "synthetic-duplex-token"
        ]
        try #require(!outgoing.isEmpty)

        var sawNativeStopped = false
        for (index, raw) in outgoing.enumerated() {
            #expect(raw.last == 0x0a)
            let frame = Data(raw.dropLast())
            try #require(frame.count >= 2)
            let prefix = frame[frame.startIndex]
            let payload = Data(frame.dropFirst())
            #expect(payload.allSatisfy { (0x20...0x7e).contains($0) })
            if index == 0 {
                #expect(prefix == SevenDuplexChannel.nativePrefix)
                #expect(payload.count <= SevenDuplexChannel.nativeHandshakeLimit)
                let obj = try #require(JSONSerialization.jsonObject(with: payload) as? [String: Any])
                #expect(obj["op"] as? String == "ready")
            } else if prefix == SevenDuplexChannel.nativePrefix {
                #expect(payload.count <= SevenDuplexChannel.nativeControlLimit)
                if let obj = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
                   obj["op"] as? String == "stopped" {
                    sawNativeStopped = true
                }
            } else {
                #expect(prefix == SevenDuplexChannel.operatorPrefix)
                #expect(payload.count <= SevenDuplexChannel.operatorParentLimit)
            }
            let text = try #require(String(data: payload, encoding: .utf8))
            for secret in forbidden { #expect(!text.contains(secret)) }
        }
        #expect(sawNativeStopped)

        var sawNativeStop = false
        for output in incoming {
            switch output {
            case .closed:
                break
            case .overflow:
                Issue.record("Unexpected overflow on real duplex pipe")
            case .line(let frame):
                try #require(frame.count >= 2)
                let prefix = frame[frame.startIndex]
                let payload = Data(frame.dropFirst())
                #expect(payload.allSatisfy { (0x20...0x7e).contains($0) })
                if prefix == SevenDuplexChannel.nativePrefix {
                    #expect(payload.count <= SevenDuplexChannel.nativeControlLimit)
                    if let obj = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
                       obj["op"] as? String == "stop" {
                        sawNativeStop = true
                    }
                } else {
                    #expect(prefix == SevenDuplexChannel.operatorPrefix)
                    #expect(payload.count <= SevenDuplexChannel.operatorChildLimit)
                }
                let text = try #require(String(data: payload, encoding: .utf8))
                for secret in forbidden { #expect(!text.contains(secret)) }
            }
        }
        #expect(sawNativeStop)
    }
}

private func collectHost(_ stream: AsyncStream<HostOutput>) async -> [HostOutput] {
    var items: [HostOutput] = []
    for await item in stream { items.append(item) }
    return items
}

private func collectNative(_ stream: AsyncStream<NativeBridgeOutput>) async -> [NativeBridgeOutput] {
    var items: [NativeBridgeOutput] = []
    for await item in stream { items.append(item) }
    return items
}

private func buildFullSyntheticRegistry() throws -> (VerifiedNativeAppRegistry, [CurrentAppRead]) {
    var mappings: [NativeApp: VerifiedNativeAppMapping] = [:]
    var reads: [CurrentAppRead] = []
    for (index, app) in NativeApp.allCases.enumerated() {
        let observed = try VizioAppIdentifier(appID: "synthetic-read-\(index)", namespace: 2)
        mappings[app] = try VerifiedNativeAppMapping(
            firmware: duplexFirmware,
            launch: VizioAppIdentifier(appID: "synthetic-private-\(index)", namespace: 2),
            readback: [observed]
        )
        reads += [.reading(.app(duplexStartApp)), .reading(.app(observed))]
    }
    let registry = try VerifiedNativeAppRegistry(
        target: duplexAlpha,
        firmware: duplexFirmware,
        runtime: [duplexRuntime],
        mappings: mappings
    )
    return (registry, reads)
}

// MARK: - Always-On Adapter & LineReader Unit Tests (No Node Required)

struct SevenDuplexAdapterUnitTests {
    @Test func nativeReadyPrecedesOperatorAndEarlyIdleIsBuffered() async throws {
        let raw = FakeRawTransport()
        let duplex = SevenDuplexChannel(transport: raw)

        // Operator cannot launch before NativeBridgeHost starts and sends N ready.
        #expect(throws: SevenDuplexError.nativeNotStarted) {
            _ = try duplex.operatorChannel.launch()
        }
        let nativeStream = try duplex.nativeChannel.launch()
        #expect(throws: SevenDuplexError.nativeNotStarted) {
            _ = try duplex.operatorChannel.launch()
        }

        // First native send must be `ready`; other ops are rejected.
        #expect(!duplex.nativeChannel.send(Data("{\"op\":\"stopped\",\"seq\":1,\"generation\":1}\n".utf8)))
        let readyLine = Data("{\"op\":\"ready\",\"generation\":1}\n".utf8)
        #expect(duplex.nativeChannel.send(readyLine))
        #expect(raw.sent == [Data("N{\"op\":\"ready\",\"generation\":1}\n".utf8)])

        // Early O idle arrives before operatorChannel.launch() and must be buffered.
        let idlePayload = #"{"revision":0,"state":"idle"}"#
        raw.yieldLine("O" + idlePayload)
        let opStream = try duplex.operatorChannel.launch()
        var opIterator = opStream.makeAsyncIterator()
        #expect(await opIterator.next() == .line(Data(idlePayload.utf8)))

        // Demux routes N and O frames to their own streams with prefixes stripped.
        let nativeReq = #"{"op":"stop","seq":1,"generation":1}"#
        raw.yieldLine("N" + nativeReq)
        var nativeIterator = nativeStream.makeAsyncIterator()
        #expect(await nativeIterator.next() == .line(Data(nativeReq.utf8)))

        // Operator send prepends O; native send prepends N.
        #expect(duplex.operatorChannel.send(OperatorAction.start.line(revision: 0)))
        #expect(duplex.nativeChannel.send(Data("{\"op\":\"stopped\",\"seq\":1,\"generation\":1}\n".utf8)))
        #expect(raw.sent.count == 3)
        #expect(raw.sent[1] == Data("O{\"action\":\"start\",\"revision\":0}\n".utf8))
        #expect(raw.sent[2] == Data("N{\"op\":\"stopped\",\"seq\":1,\"generation\":1}\n".utf8))

        await duplex.nativeChannel.close()
        await duplex.operatorChannel.close()
        #expect(duplex.exitedCleanly)
        #expect(raw.closeCount == 1)
    }

    @Test func parentSendBoundsRejectOversizedAndMalformedLines() async throws {
        let raw = FakeRawTransport()
        let duplex = SevenDuplexChannel(transport: raw)
        _ = try duplex.nativeChannel.launch()

        #expect(!duplex.nativeChannel.send(Data(" {\"op\":\"ready\"}\n".utf8)))
        // Oversized ready (> 4096 bytes) rejected.
        let overReady = "{\"op\":\"ready\",\"p\":\"" + String(repeating: "a", count: SevenDuplexChannel.nativeHandshakeLimit - 20) + "\"}\n"
        #expect(overReady.utf8.count == SevenDuplexChannel.nativeHandshakeLimit + 2)
        #expect(!duplex.nativeChannel.send(Data(overReady.utf8)))
        // Valid ready (exactly 4096 bytes payload) accepted.
        let pad = String(repeating: "a", count: SevenDuplexChannel.nativeHandshakeLimit - 21)
        let maxReady = Data("{\"op\":\"ready\",\"p\":\"\(pad)\"}\n".utf8)
        #expect(maxReady.count == SevenDuplexChannel.nativeHandshakeLimit + 1)
        #expect(duplex.nativeChannel.send(maxReady))

        _ = try duplex.operatorChannel.launch()

        #expect(!duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
        #expect(!duplex.operatorChannel.send(Data(" {}\n".utf8)))
        // Later native > 256 bytes rejected; 256 bytes accepted.
        let native257 = Data((#"{"op":"currentResult""# + String(repeating: " ", count: 235) + "}\n").utf8)
        let native256 = Data((#"{"op":"currentResult""# + String(repeating: " ", count: 234) + "}\n").utf8)
        #expect(!duplex.nativeChannel.send(native257))
        #expect(duplex.nativeChannel.send(native256))

        // Operator > 128 bytes rejected; 128 bytes accepted.
        let op129 = Data((#"{"action":"stop""# + String(repeating: " ", count: 112) + "}\n").utf8)
        let op128 = Data((#"{"action":"stop""# + String(repeating: " ", count: 111) + "}\n").utf8)
        #expect(!duplex.operatorChannel.send(op129))
        #expect(duplex.operatorChannel.send(op128))

        // Missing LF, embedded LF, and non-ASCII rejected.
        #expect(!duplex.operatorChannel.send(Data("{\"action\":\"stop\",\"revision\":0}".utf8)))
        #expect(!duplex.operatorChannel.send(Data("{\"a\":1}\n{\"b\":2}\n".utf8)))
        #expect(!duplex.nativeChannel.send(Data([0x7b, 0x01, 0x7d, 0x0a])))

        await duplex.nativeChannel.close()
        await duplex.operatorChannel.close()
    }

    @Test func childMalformedAndOversizedFramesFailClosedOnBothChannels() async throws {
        // 1. Oversized O frame (161 bytes > 160) -> .overflow on both channels.
        do {
            let raw = FakeRawTransport()
            let duplex = SevenDuplexChannel(transport: raw)
            let nativeStream = try duplex.nativeChannel.launch()
            #expect(duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
            let opStream = try duplex.operatorChannel.launch()
            raw.yieldLine("O" + String(repeating: "x", count: 161))
            #expect(await collectNative(nativeStream) == [.overflow])
            #expect(await collectHost(opStream) == [.overflow])
            #expect(!duplex.exitedCleanly)
            await duplex.nativeChannel.close()
            await duplex.operatorChannel.close()
        }

        // 2. Oversized N frame (257 bytes > 256) -> .overflow on both channels.
        do {
            let raw = FakeRawTransport()
            let duplex = SevenDuplexChannel(transport: raw)
            let nativeStream = try duplex.nativeChannel.launch()
            #expect(duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
            let opStream = try duplex.operatorChannel.launch()
            raw.yieldLine("N" + String(repeating: "y", count: 257))
            #expect(await collectNative(nativeStream) == [.overflow])
            #expect(await collectHost(opStream) == [.overflow])
            #expect(!duplex.exitedCleanly)
            await duplex.nativeChannel.close()
            await duplex.operatorChannel.close()
        }

        // 3. Invalid prefix or empty frame -> malformed (empty line) on both channels.
        for bad in ["", "N", "O", "N {}", "O {}", "n{\"op\":\"stop\"}", "o{\"revision\":0}", "X{\"op\":\"stop\"}"] {
            let raw = FakeRawTransport()
            let duplex = SevenDuplexChannel(transport: raw)
            let nativeStream = try duplex.nativeChannel.launch()
            #expect(duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
            let opStream = try duplex.operatorChannel.launch()
            raw.yieldLine(bad)
            #expect(await collectNative(nativeStream) == [.line(Data())])
            #expect(await collectHost(opStream) == [.line(Data())])
            #expect(!duplex.exitedCleanly)
            await duplex.nativeChannel.close()
            await duplex.operatorChannel.close()
        }
    }

    @Test func nativeCanSendStoppedDuringOperatorShutdownAndCloseIsBounded() async throws {
        // 1. Operator closes first; native still sends N stopped before closing cleanly.
        do {
            let raw = FakeRawTransport()
            let duplex = SevenDuplexChannel(transport: raw, handoffGrace: .seconds(2))
            _ = try duplex.nativeChannel.launch()
            #expect(duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
            _ = try duplex.operatorChannel.launch()

            let opClosing = Task { await duplex.operatorChannel.close() }
            try await Task.sleep(for: .milliseconds(30))
            // Underlying stdin is still open while nativeChannel finishes N stopped.
            #expect(raw.closeCount == 0)
            let stopped = Data("{\"generation\":1,\"op\":\"stopped\",\"seq\":1}\n".utf8)
            #expect(duplex.nativeChannel.send(stopped))
            await duplex.nativeChannel.close()
            await opClosing.value
            #expect(raw.closeCount == 1)
            #expect(duplex.exitedCleanly)
            #expect(raw.sent.last == Data("N{\"generation\":1,\"op\":\"stopped\",\"seq\":1}\n".utf8))
        }

        // 2. If native never closes, operator close completes within handoffGrace without deadlock.
        do {
            let raw = FakeRawTransport()
            let duplex = SevenDuplexChannel(transport: raw, handoffGrace: .milliseconds(100))
            _ = try duplex.nativeChannel.launch()
            #expect(duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
            _ = try duplex.operatorChannel.launch()
            let started = ContinuousClock.now
            await duplex.operatorChannel.close()
            #expect(ContinuousClock.now - started < .seconds(1))
            #expect(raw.exitedCleanly)
            #expect(!duplex.exitedCleanly)
            #expect(raw.closeCount == 1)
        }
    }

    @Test func operatorCloseBeforeLaunchIsFinal() async {
        let duplex = SevenDuplexChannel(transport: FakeRawTransport())
        await duplex.operatorChannel.close()
        #expect(throws: SevenDuplexError.closed) { _ = try duplex.nativeChannel.launch() }
    }

    @Test(arguments: [
        #"{"op":"sessionEnded","generation":1}"#,
        #"{"op":"launchResult","generation":1,"seq":1,"status":"uncertain","ended":true}"#,
        #"{"op":"currentResult","generation":1,"seq":1,"status":"pairingRejected","ended":true}"#
    ])
    func nativeTerminalPreservesOperatorRecovery(_ terminal: String) async throws {
        let raw = FakeRawTransport()
        let duplex = SevenDuplexChannel(transport: raw)
        _ = try duplex.nativeChannel.launch()
        #expect(duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
        let stream = try duplex.operatorChannel.launch()
        #expect(duplex.nativeChannel.send(Data((terminal + "\n").utf8)))
        await duplex.nativeChannel.close()
        #expect(raw.closeCount == 0)
        #expect(duplex.nativeChannel.exitedCleanly)
        #expect(!duplex.exitedCleanly)
        #expect(!duplex.operatorChannel.send(OperatorAction.start.line(revision: 1)))
        #expect(duplex.operatorChannel.send(Data("{\"action\":\"stopBeforeLaunch\",\"revision\":1}\n".utf8)))
        let warning = #"{"revision":2,"state":"warning","set":"this"}"#
        raw.yieldLine("O" + warning)
        await duplex.operatorChannel.close()
        #expect(await collectHost(stream) == [.line(Data(warning.utf8)), .closed])
        #expect(duplex.exitedCleanly)
        #expect(raw.closeCount == 1)
    }

    @Test func optInLineReaderRejectsTruncatedTrailingLineAtEOF() async {
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        let reader = LineReader(continuation, limit: SevenDuplexChannel.childLineLimit, rejectTruncated: true)
        #expect(reader.consume(Data("O{\"revision\":0,\"state\":\"idle\"}\nO{\"truncated\"".utf8)))
        #expect(!reader.consume(Data()))
        #expect(await collectHost(stream) == [
            .line(Data("O{\"revision\":0,\"state\":\"idle\"}".utf8)),
            .overflow
        ])
    }
}

// MARK: - Opt-In Real Swift + Node Duplex Integration Suite

@Suite(.enabled(if: duplexNode != nil, "Set HAFATV_E2E_NODE to an absolute Node 22.13+ path"))
struct SevenDuplexEndToEndTests {
    @Test(arguments: [false, true])
    func drainFinalOperatorFrameAfterClosingInput(truncated: Bool) async throws {
        let node = try #require(duplexNode)
        let script = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Fixtures/duplex-final.mjs")
        let duplex = SevenDuplexChannel(configuration: HostConfiguration(
            node: URL(fileURLWithPath: node), script: script,
            environment: ["TRUNCATE": truncated ? "1" : "0"]
        ))
        _ = try duplex.nativeChannel.launch()
        #expect(duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
        let stream = try duplex.operatorChannel.launch()
        #expect(duplex.nativeChannel.send(Data("{\"op\":\"sessionEnded\",\"generation\":1}\n".utf8)))
        await duplex.nativeChannel.close()
        #expect(duplex.operatorChannel.send(Data("{\"action\":\"stopBeforeLaunch\",\"revision\":1}\n".utf8)))
        await duplex.operatorChannel.close()
        let ended = Data(#"{"revision":2,"state":"ended"}"#.utf8)
        #expect(await collectHost(stream) == [.line(ended), truncated ? .overflow : .closed])
        #expect(duplex.exitedCleanly == !truncated)
    }

    @Test(.timeLimit(.minutes(1)))
    func oneNodeChildDrivesAllSevenFavoritesOverJointDuplexPipe() async throws {
        let node = try #require(duplexNode)
        let script = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Fixtures/seven-duplex.mjs")
            .standardizedFileURL
        let configuration = HostConfiguration(
            node: URL(fileURLWithPath: node),
            script: script,
            environment: [:]
        )

        let (registry, reads) = try buildFullSyntheticRegistry()
        let store = DuplexStore()
        let peer = DuplexPeer(registry: registry, reads: reads)
        // launcher: nil guarantees no fixed Launcher PUT can occur.
        let coordinator = PairingCoordinator(store: store, launcher: nil, nativeApps: registry)
        try await coordinator.pair(selected: duplexAlpha, confirmed: true, peer: peer) { duplexPIN }
        #expect(await coordinator.isConnected)

        let recorder = DuplexPipeRecorder(configuration)
        let duplex = SevenDuplexChannel(transport: recorder)
        let nativeHost = NativeBridgeHost(
            coordinator: coordinator,
            target: duplexAlpha,
            registry: registry,
            generation: 1,
            channel: duplex.nativeChannel
        )

        // Start NativeBridgeHost first so N ready precedes operator use.
        try await nativeHost.start()

        var machine = OperatorMachine(supervised: true, awaitsActivation: true, favorites: true)
        var time = ContinuousClock.now
        var verified: [Tile] = []

        do {
            for await output in try duplex.operatorChannel.launch() {
                guard case .line(let data) = output else {
                    #expect(output == .closed)
                    break
                }
                let previousRevision = machine.event?.revision
                try machine.receive(data, at: time)
                if machine.event?.revision == previousRevision { continue }
                let command: Data?
                switch machine.state {
                case .idle:
                    command = machine.command(.start, at: time)
                case .launchPending:
                    // Synthetic launch acceptance only; no actual Launcher PUT.
                    command = machine.report(.launchAccepted, at: time)
                case .comparing:
                    time += .seconds(1)
                    command = machine.command(.match, at: time)
                case .confirmingJellyfin:
                    time += .seconds(1)
                    command = machine.command(.confirmJellyfin, at: time)
                case .confirmedJellyfin:
                    verified.append(.jellyfin)
                    command = machine.command(.relaunch, at: time)
                case .nativeVerified:
                    let tile = try #require(machine.event?.tile)
                    verified.append(tile)
                    command = machine.command(verified.count == Tile.allCases.count ? .stop : .relaunch, at: time)
                case .waiting, .matchSaved, .active, .nativePending, .ended:
                    continue
                default:
                    throw ProtocolViolation.unsolicited
                }
                let line = try #require(command)
                try #require(duplex.operatorChannel.send(line))
            }
        } catch {
            await duplex.operatorChannel.close()
            await nativeHost.stop()
            await nativeHost.waitUntilStopped()
            throw error
        }

        await duplex.operatorChannel.close()
        await nativeHost.waitUntilStopped()

        #expect(machine.state == .ended)
        #expect(verified == Tile.allCases)
        #expect(await peer.dispatchedLaunches.map(\.0) == NativeApp.allCases)
        #expect(await peer.reads.count == 12)
        #expect(await nativeHost.launchRequests == 6)
        #expect(await nativeHost.readRequests == 12)
        #expect(await nativeHost.violation == nil)
        #expect(await nativeHost.refusals.isEmpty)
        #expect(await nativeHost.completedCleanly)
        #expect(duplex.exitedCleanly)
        #expect(await !coordinator.isConnected)
        #expect(await peer.closed)
        #expect(store.hasCredential(duplexAlpha))
        try recorder.expectFramedContractAndNoPrivateLeak()
    }
}
