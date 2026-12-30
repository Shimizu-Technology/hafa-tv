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

/// Records raw frames. The unread-grant test withholds the grant from the operator.
private final class DuplexPipeRecorder: HostChannel, @unchecked Sendable {
    private let process: HostProcess
    private let lock = NSLock()
    private var toChild: [Data] = []
    private var fromChild: [HostOutput] = []

    var exitedCleanly: Bool { process.exitedCleanly }
    var sentFrames: [Data] { lock.withLock { toChild } }
    var receivedOutputs: [HostOutput] { lock.withLock { fromChild } }

    private let withheldState: HostState?

    init(_ configuration: HostConfiguration, withholding withheldState: HostState? = nil) {
        self.withheldState = withheldState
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
                if let withheldState, case .line(let frame) = output,
                   frame.first == SevenDuplexChannel.operatorPrefix,
                   (try? HostEvent(line: Data(frame.dropFirst())))?.state == withheldState {
                    continue
                }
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

@MainActor
private final class DuplexSessionClock {
    private(set) var now = ContinuousClock.now
    func advance(_ duration: Duration) { now += duration }
}

@MainActor
private final class DuplexLaunchCounter {
    private(set) var calls = 0
    func record() { calls += 1 }
}

@MainActor
private func waitUntil(_ limit: Duration = .seconds(5), _ condition: () -> Bool) async -> Bool {
    let end = ContinuousClock.now + limit
    while !condition() {
        guard !Task.isCancelled, ContinuousClock.now < end else { return false }
        try? await Task.sleep(for: .milliseconds(10))
    }
    return true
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

@Suite(.timeLimit(.minutes(2)))
struct SevenDuplexAdapterUnitTests {
    @Test(arguments: HostEntry.allCases.filter { $0 != .favorites }) @MainActor
    func favoritesRejectsPackagedHosts(_ entry: HostEntry) {
        let config = HostConfiguration(node: URL(fileURLWithPath: "/synthetic/node"),
                                       script: URL(fileURLWithPath: "/synthetic/" + entry.rawValue),
                                       environment: [:])
        let session = OperatorSession(favoritesConfiguration: config, open: { _ in
            Issue.record("Unexpected host start")
            return FakeRawTransport()
        }, launch: { .accepted })
        session.perform(.start)
        #expect(!session.allows(.start))
        #expect(session.notice == .notConfigured)
        #expect(session.phase == .stopped)
    }

    @Test @MainActor func operatorSessionFavoritesRequiresExplicitPackageOptIn() async throws {
        let jellyfinConfig = HostConfiguration(
            node: URL(fileURLWithPath: "/synthetic/node"),
            script: URL(fileURLWithPath: "/synthetic/jellyfin-operator.mjs"),
            environment: [:]
        )

        // Default public init stays Stage B (favorites: false) and rejects native states.
        let defaultTransport = FakeRawTransport()
        let defaultClock = DuplexSessionClock()
        let defaultSession = OperatorSession(
            configuration: jellyfinConfig,
            open: { _ in defaultTransport },
            now: { defaultClock.now },
            launch: { .accepted }
        )
        defaultSession.perform(.start)
        defaultTransport.yieldLine(#"{"revision":0,"state":"idle"}"#)
        try #require(await waitUntil { defaultTransport.sent.count == 1 })
        defaultTransport.yieldLine(#"{"revision":1,"state":"launchPending"}"#)
        try #require(await waitUntil { defaultTransport.sent.count == 2 })
        defaultTransport.yieldLine(#"{"revision":2,"state":"waiting"}"#)
        defaultTransport.yieldLine(#"{"revision":3,"state":"comparing","comparison":"a1b2c3d4e5f6"}"#)
        try #require(await waitUntil { defaultSession.machine.state == .comparing })
        defaultClock.advance(.seconds(1))
        defaultSession.perform(.match)
        try #require(await waitUntil { defaultTransport.sent.count == 3 })
        defaultTransport.yieldLine(#"{"revision":4,"state":"matchSaved"}"#)
        defaultTransport.yieldLine(#"{"revision":5,"state":"active"}"#)
        try #require(await waitUntil { defaultSession.machine.state == .active })
        defaultTransport.yieldLine(#"{"revision":6,"state":"nativePending","tile":"YouTube"}"#)
        try #require(await waitUntil { defaultSession.phase == .stopped })
        #expect(defaultSession.notice == .violation)

        // Explicit package opt-in runs supervised awaitsActivation + favorites: true.
        let favoritesConfig = HostConfiguration(
            node: URL(fileURLWithPath: "/synthetic/node"),
            script: URL(fileURLWithPath: "/synthetic/seven-duplex.mjs"),
            environment: [:]
        )
        let favoritesTransport = FakeRawTransport()
        let favoritesClock = DuplexSessionClock()
        let favoritesSession = OperatorSession(
            favoritesConfiguration: favoritesConfig,
            open: { _ in favoritesTransport },
            now: { favoritesClock.now },
            launch: { .accepted }
        )
        favoritesSession.perform(.start)
        favoritesTransport.yieldLine(#"{"revision":0,"state":"idle"}"#)
        try #require(await waitUntil { favoritesTransport.sent.count == 1 })
        favoritesTransport.yieldLine(#"{"revision":1,"state":"launchPending"}"#)
        try #require(await waitUntil { favoritesTransport.sent.count == 2 })
        favoritesTransport.yieldLine(#"{"revision":2,"state":"waiting"}"#)
        favoritesTransport.yieldLine(#"{"revision":3,"state":"comparing","comparison":"a1b2c3d4e5f6"}"#)
        try #require(await waitUntil { favoritesSession.machine.state == .comparing })
        favoritesClock.advance(.seconds(1))
        favoritesSession.perform(.match)
        try #require(await waitUntil { favoritesTransport.sent.count == 3 })
        favoritesTransport.yieldLine(#"{"revision":4,"state":"matchSaved"}"#)
        favoritesTransport.yieldLine(#"{"revision":5,"state":"active"}"#)
        try #require(await waitUntil { favoritesSession.machine.state == .active })
        favoritesTransport.yieldLine(#"{"revision":6,"state":"nativePending","tile":"YouTube"}"#)
        try #require(await waitUntil { favoritesSession.machine.state == .nativePending })
        #expect(!favoritesSession.allows(.relaunch))
        #expect(favoritesSession.allows(.stop))
        favoritesTransport.yieldLine(#"{"revision":7,"state":"nativeVerified","tile":"YouTube"}"#)
        try #require(await waitUntil { favoritesSession.machine.state == .nativeVerified })
        #expect(favoritesSession.allows(.relaunch))
        await favoritesSession.stop()
        #expect(favoritesSession.phase == .stopped)
        #expect(favoritesSession.notice == .stopped)
        #expect(!favoritesSession.cleanupFailed)
    }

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

    @Test(.timeLimit(.minutes(1))) @MainActor
    func nativeCanSendStoppedDuringOperatorShutdownAndCloseIsBounded() async throws {
        // 1. Operator closes first; native still sends N stopped before closing cleanly.
        do {
            let raw = FakeRawTransport()
            let duplex = SevenDuplexChannel(transport: raw, handoffGrace: .seconds(15))
            _ = try duplex.nativeChannel.launch()
            #expect(duplex.nativeChannel.send(Data("{\"op\":\"ready\"}\n".utf8)))
            _ = try duplex.operatorChannel.launch()

            let opClosing = Task { await duplex.operatorChannel.close() }
            let joined = await waitUntil { duplex.isWaitingForNativeClose }
            // Underlying stdin is still open while nativeChannel finishes N stopped.
            #expect(joined)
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
            // The 100 ms handoff is real. Give the scheduler room, but require
            // close to finish unaided while the native side remains open.
            #expect(ContinuousClock.now - started < .seconds(3))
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

private struct SevenFavoritesRun {
    let configuration: HostConfiguration
    let duplex: SevenDuplexChannel
    let nativeHost: NativeBridgeHost
    private let store: DuplexStore
    private let peer: DuplexPeer
    private let coordinator: PairingCoordinator
    private let recorder: DuplexPipeRecorder

    var startupReplies: [HostOutput] { recorder.receivedOutputs }

    init(stopOnBoot: String? = nil) async throws {
        let node = try #require(duplexNode)
        let script = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Fixtures/seven-duplex.mjs")
            .standardizedFileURL
        self.configuration = HostConfiguration(
            node: URL(fileURLWithPath: node),
            script: script,
            environment: stopOnBoot.map { ["STOP_ON_BOOT": $0] } ?? [:]
        )

        let (registry, reads) = try buildFullSyntheticRegistry()
        self.store = DuplexStore()
        self.peer = DuplexPeer(registry: registry, reads: reads)
        // launcher: nil guarantees no fixed Launcher PUT can occur.
        self.coordinator = PairingCoordinator(store: store, launcher: nil, nativeApps: registry)
        try await coordinator.pair(selected: duplexAlpha, confirmed: true, peer: peer) { duplexPIN }
        #expect(await coordinator.isConnected)

        let withheldState: HostState? = switch stopOnBoot {
        case "immediate": .idle
        case "unread": .launchPending
        default: nil
        }
        self.recorder = DuplexPipeRecorder(configuration, withholding: withheldState)
        self.duplex = SevenDuplexChannel(transport: recorder)
        self.nativeHost = NativeBridgeHost(
            coordinator: coordinator,
            target: duplexAlpha,
            registry: registry,
            generation: 1,
            channel: duplex.nativeChannel
        )

        // Start NativeBridgeHost first so N ready precedes operator use.
        try await nativeHost.start()
    }

    func checkCompletion(expectedApps: [NativeApp] = NativeApp.allCases, requested: Bool = false) async throws {
        if expectedApps.isEmpty {
            let actions = recorder.sentFrames.filter { $0.first == SevenDuplexChannel.operatorPrefix }
            let expected = requested ? [("start", 1), ("stopBeforeLaunch", 1), ("stop", 0)] : [("stop", 0)]
            #expect(actions == expected.map { Data("O{\"action\":\"\($0.0)\",\"revision\":\($0.1)}\n".utf8) })
        }
        #expect(await peer.dispatchedLaunches.map(\.0) == expectedApps)
        #expect(await peer.reads.count == expectedApps.count * 2)
        #expect(await nativeHost.launchRequests == expectedApps.count)
        #expect(await nativeHost.readRequests == expectedApps.count * 2)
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

// MARK: - Opt-In Real Swift + Node Duplex Integration Suite

@Suite(.enabled(if: duplexNode != nil, "Set HAFATV_E2E_NODE to an absolute Node 22.13+ path"),
       .timeLimit(.minutes(2)))
struct SevenDuplexEndToEndTests {
    @Test(.timeLimit(.minutes(1)), arguments: ["immediate", "refused", "unread"]) @MainActor
    func stopDuringStartup(scenario: String) async throws {
        let run = try await SevenFavoritesRun(stopOnBoot: scenario)
        let session = OperatorSession(favoritesConfiguration: run.configuration,
                                      open: { _ in run.duplex.operatorChannel },
                                      launch: { Issue.record("Unexpected launcher call"); return .notSent })
        do {
            if scenario == "immediate" {
                // Wait for the child to boot, holding its idle frame back. Stop
                // still goes over the real pipe before Swift has read any status.
                let idle = Data(#"O{"revision":1,"state":"idle"}"#.utf8)
                try #require(await waitUntil { run.startupReplies.contains(.line(idle)) })
            }
            session.perform(.start)
            try #require(session.phase == .launching)
            if scenario != "immediate" {
                try #require(await waitUntil { run.startupReplies.count == 2 })
                if scenario == "refused" {
                    #expect(run.startupReplies.first == run.startupReplies.last)
                } else {
                    guard case .line(let frame) = run.startupReplies[1] else {
                        throw ProtocolViolation.unsolicited
                    }
                    let grant = try HostEvent(line: Data(frame.dropFirst()))
                    #expect(grant.state == .launchPending)
                }
                #expect(session.machine.awaitingGrant)
            } else {
                // The recorder has seen idle, but deliberately never gave it to Swift.
                #expect(session.machine.state == nil)
            }
            #expect(session.allows(.stop))
            session.perform(.stop)
            await session.stop()
        } catch {
            await session.stop()
            await run.nativeHost.stop()
            await run.duplex.operatorChannel.close()
            throw error
        }
        await run.nativeHost.waitUntilStopped()
        #expect(session.phase == .stopped)
        #expect(session.notice == .stopped)
        #expect(!session.cleanupFailed)
        try await run.checkCompletion(expectedApps: [], requested: scenario != "immediate")
    }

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
        let run = try await SevenFavoritesRun()
        let duplex = run.duplex
        let nativeHost = run.nativeHost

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
        try await run.checkCompletion()
    }

    @Test(.timeLimit(.minutes(1))) @MainActor
    func oneNodeChildDrivesOperatorSessionThroughAllSevenFavoritesAndCleanStop() async throws {
        let run = try await SevenFavoritesRun()
        let duplex = run.duplex
        let nativeHost = run.nativeHost

        let clock = DuplexSessionClock()
        let launchCounter = DuplexLaunchCounter()
        var openedCount = 0
        let session = OperatorSession(
            favoritesConfiguration: run.configuration,
            open: { _ in
                openedCount += 1
                return duplex.operatorChannel
            },
            now: { clock.now },
            launch: {
                launchCounter.record()
                // Synthetic launch acceptance only; no actual Launcher PUT.
                return .accepted
            }
        )

        var verified: [Tile] = []
        do {
            #expect(session.phase == .stopped)
            try #require(session.allows(.start))
            session.perform(.start)
            #expect(session.phase == .launching)
            #expect(openedCount == 1)

            for (index, expectedTile) in Tile.allCases.enumerated() {
                let previousRevision = session.machine.event?.revision ?? -1
                if index > 0 {
                    try #require(await waitUntil { session.allows(.relaunch) })
                    session.perform(.relaunch)
                    session.perform(.relaunch)
                }

                let expectedLaunch = index + 1
                try #require(await waitUntil {
                    launchCounter.calls == expectedLaunch
                        && session.machine.state == .comparing
                        && (session.machine.event?.revision ?? -1) > previousRevision
                })
                #expect(!session.allows(.match))
                clock.advance(.seconds(1))
                try #require(session.allows(.match))
                session.perform(.match)
                session.perform(.match)

                if expectedTile == .jellyfin {
                    try #require(await waitUntil { session.machine.state == .confirmingJellyfin })
                    #expect(!session.allows(.confirmJellyfin))
                    #expect(!session.allows(.relaunch))
                    clock.advance(.seconds(1))
                    try #require(session.allows(.confirmJellyfin))
                    session.perform(.confirmJellyfin)
                    session.perform(.confirmJellyfin)

                    try #require(await waitUntil { session.machine.state == .confirmedJellyfin })
                    #expect(session.allows(.relaunch))
                    #expect(session.allows(.stop))
                    verified.append(.jellyfin)
                } else {
                    try #require(await waitUntil {
                        session.machine.state == .nativeVerified && session.machine.event?.tile == expectedTile
                    })
                    #expect(session.allows(.relaunch))
                    #expect(session.allows(.stop))
                    verified.append(expectedTile)
                }
            }

            await session.stop()
        } catch {
            await session.stop()
            await nativeHost.stop()
            await nativeHost.waitUntilStopped()
            throw error
        }

        await nativeHost.waitUntilStopped()

        #expect(openedCount == 1)
        #expect(launchCounter.calls == Tile.allCases.count)
        #expect(session.phase == .stopped)
        #expect(session.notice == .stopped)
        #expect(!session.cleanupFailed)
        #expect(session.machine.state == nil)
        #expect(verified == Tile.allCases)
        try await run.checkCompletion()
    }

    /// The packaged path: FavoritesHost starts the bridge before the operator channel, and the
    /// operator session drives all seven signed choices through one child, then stops cleanly.
    @Test(.timeLimit(.minutes(1))) @MainActor
    func packagedFavoritesHostDrivesAllSevenAndStopsCleanly() async throws {
        let node = try #require(duplexNode)
        let script = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Fixtures/seven-duplex.mjs").standardizedFileURL
        let configuration = HostConfiguration(node: URL(fileURLWithPath: node), script: script, environment: [:])
        let (registry, reads) = try buildFullSyntheticRegistry()
        let store = DuplexStore()
        let peer = DuplexPeer(registry: registry, reads: reads)
        let coordinator = PairingCoordinator(store: store, launcher: nil, nativeApps: registry)
        try await coordinator.pair(selected: duplexAlpha, confirmed: true, peer: peer) { duplexPIN }
        let context = FavoriteAppsContext(registry: registry, status: .recorded)
        let clock = DuplexSessionClock()
        let launchCounter = DuplexLaunchCounter()
        var hosts: [FavoritesHost] = []
        let session = OperatorSession(favoritesConfiguration: configuration, open: { configuration in
            let host = FavoritesHost(configuration: configuration, coordinator: coordinator, context: context,
                                     generation: hosts.count + 1)
            hosts.append(host)
            return host
        }, now: { clock.now }, launch: {
            launchCounter.record()
            return .accepted
        })

        var verified: [Tile] = []
        do {
            session.perform(.start)
            for (index, expectedTile) in Tile.allCases.enumerated() {
                let previousRevision = session.machine.event?.revision ?? -1
                if index > 0 {
                    try #require(await waitUntil { session.allows(.relaunch) })
                    session.perform(.relaunch)
                }
                try #require(await waitUntil {
                    launchCounter.calls == index + 1 && session.machine.state == .comparing
                        && (session.machine.event?.revision ?? -1) > previousRevision
                })
                clock.advance(.seconds(1))
                session.perform(.match)
                if expectedTile == .jellyfin {
                    try #require(await waitUntil { session.machine.state == .confirmingJellyfin })
                    clock.advance(.seconds(1))
                    session.perform(.confirmJellyfin)
                    try #require(await waitUntil { session.machine.state == .confirmedJellyfin })
                } else {
                    try #require(await waitUntil {
                        session.machine.state == .nativeVerified && session.machine.event?.tile == expectedTile
                    })
                }
                verified.append(expectedTile)
            }
            await session.stop()
        } catch {
            await session.stop()
            throw error
        }
        #expect(hosts.count == 1)
        #expect(verified == Tile.allCases)
        #expect(session.notice == .stopped)
        #expect(!session.cleanupFailed)
        #expect(hosts.first?.exitedCleanly == true)
        #expect(await peer.dispatchedLaunches.map(\.0) == NativeApp.allCases)
        #expect(await !coordinator.isConnected)
        #expect(store.hasCredential(duplexAlpha))
    }

    /// Without a live native connection the host never opens the operator channel or sends anything.
    @Test(.timeLimit(.minutes(1))) @MainActor
    func packagedFavoritesHostFailsClosedWithoutTheVerifiedConnection() async throws {
        let node = try #require(duplexNode)
        let script = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Fixtures/seven-duplex.mjs").standardizedFileURL
        let configuration = HostConfiguration(node: URL(fileURLWithPath: node), script: script, environment: [:])
        let (registry, _) = try buildFullSyntheticRegistry()
        // Never paired: no connection for the registry.
        let coordinator = PairingCoordinator(store: DuplexStore(), launcher: nil, nativeApps: registry)
        let ends = EndRecorder()
        let host = FavoritesHost(configuration: configuration, coordinator: coordinator,
                                 context: FavoriteAppsContext(registry: registry, status: .recorded), generation: 1,
                                 ended: ends.record)
        var outputs: [HostOutput] = []
        for await output in try host.launch() { outputs.append(output) }
        #expect(outputs == [.closed])
        #expect(ends.values == [.failed])
        #expect(!host.send(Data("{\"action\":\"start\",\"revision\":0}\n".utf8)))
        await host.close()
        #expect(!host.exitedCleanly)
    }

    /// A Stop accepted while the bridge is still starting reaches the child and ends it cleanly.
    @Test(.timeLimit(.minutes(1))) @MainActor
    func packagedFavoritesHostDeliversAStopQueuedDuringStartup() async throws {
        let node = try #require(duplexNode)
        let script = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Fixtures/seven-duplex.mjs").standardizedFileURL
        let configuration = HostConfiguration(node: URL(fileURLWithPath: node), script: script,
                                              environment: ["STOP_ON_BOOT": "immediate"])
        let (registry, reads) = try buildFullSyntheticRegistry()
        let store = DuplexStore()
        let peer = DuplexPeer(registry: registry, reads: reads)
        let coordinator = PairingCoordinator(store: store, launcher: nil, nativeApps: registry)
        try await coordinator.pair(selected: duplexAlpha, confirmed: true, peer: peer) { duplexPIN }
        let ends = EndRecorder()
        let host = FavoritesHost(configuration: configuration, coordinator: coordinator,
                                 context: FavoriteAppsContext(registry: registry, status: .recorded), generation: 1,
                                 ended: ends.record)
        let stream = try host.launch()
        // Before the operator channel exists: queued, not refused.
        #expect(host.send(Data("{\"action\":\"stop\",\"revision\":0}\n".utf8)))
        await host.close()
        var outputs: [HostOutput] = []
        for await output in stream { outputs.append(output) }
        #expect(outputs.last == .closed)
        #expect(host.exitedCleanly)
        #expect(await peer.dispatchedLaunches.isEmpty)
        #expect(await waitUntil { ends.values == [.stopped] })
    }
}

/// close() waits for the child after a Stop for whichever comes first: its exit or the limit.
@Test(.timeLimit(.minutes(1)))
func favoritesStopWaitIsBoundedEitherWay() async {
    let quick = Task<Void, Never> {}
    var started = ContinuousClock.now
    await firstOf(quick, orAfter: .seconds(30))
    #expect(ContinuousClock.now - started < .seconds(5))

    let stalled = Task<Void, Never> { try? await Task.sleep(for: .seconds(30)) }
    defer { stalled.cancel() }
    started = ContinuousClock.now
    await firstOf(stalled, orAfter: .milliseconds(100))
    #expect(ContinuousClock.now - started < .seconds(5))
}

/// Collects a favorites host's bridge ends.
private final class EndRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var ends: [NativeBridgeEnd] = []
    var values: [NativeBridgeEnd] { lock.withLock { ends } }
    func record(_ end: NativeBridgeEnd) { lock.withLock { ends.append(end) } }
}
