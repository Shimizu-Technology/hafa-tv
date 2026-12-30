import Foundation
import Testing
@testable import HafaTVPairing

// Synthetic identities, firmware, and app IDs only. Never touches Keychain, sockets, or real TVs.
private let bridgeNode = ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"]
private let bridgeFirmware = "synthetic-fw-1"
private let bridgeAlpha = try! Target(
    stableID: "synthetic-bridge-A",
    model: "V655-G9",
    leafSHA256: Data(repeating: 9, count: 32)
)
private let bridgeToken = try! PairingToken(bytes: Data("synthetic-bridge-token".utf8))
private let bridgePIN = try! PIN("0000")

private let bridgeRuntime = try! VizioAppIdentifier(appID: "synthetic-runtime", namespace: 4)
private let bridgeStartApp = try! VizioAppIdentifier(appID: "synthetic-start", namespace: 2)
private let bridgeYTLaunch = try! VizioAppIdentifier(appID: "synthetic-yt-launch", namespace: 2)
private let bridgeYTReadback = try! VizioAppIdentifier(appID: "synthetic-yt-read", namespace: 2)
private let bridgeDisneyLaunch = try! VizioAppIdentifier(appID: "synthetic-disney-launch", namespace: 2)
private let bridgeDisneyReadback = try! VizioAppIdentifier(appID: "synthetic-disney-read", namespace: 2)
private let bridgeNetflixLaunch = try! VizioAppIdentifier(appID: "synthetic-netflix-launch", namespace: 3)
private let bridgeNetflixReadback = try! VizioAppIdentifier(appID: "synthetic-netflix-read", namespace: 3)

private let bridgeRegistry = try! VerifiedNativeAppRegistry(
    target: bridgeAlpha,
    firmware: bridgeFirmware,
    runtime: [bridgeRuntime],
    mappings: [
        .youtube: try! VerifiedNativeAppMapping(
            firmware: bridgeFirmware, launch: bridgeYTLaunch, readback: [bridgeYTReadback]
        ),
        .disneyPlus: try! VerifiedNativeAppMapping(
            firmware: bridgeFirmware, launch: bridgeDisneyLaunch, readback: [bridgeDisneyReadback]
        ),
        .netflix: try! VerifiedNativeAppMapping(
            firmware: bridgeFirmware, launch: bridgeNetflixLaunch, readback: [bridgeNetflixReadback]
        )
    ]
)

// MARK: - Test Doubles (In-Memory Store, Fake Peer, Fake Channel, Clock)

private final class BridgeStore: PairingStore, @unchecked Sendable {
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

    func isBlocked(_ target: Target) -> Bool {
        lock.withLock {
            if case .blocked = entries[target.account] { return true }
            return false
        }
    }

    func hasCredential(_ target: Target) -> Bool {
        lock.withLock {
            if case .credential = entries[target.account] { return true }
            return false
        }
    }
}

private final class BridgeClock: @unchecked Sendable {
    private let lock = NSLock()
    private var instant = ContinuousClock.now

    var now: ContinuousClock.Instant { lock.withLock { instant } }
    func advance(_ delta: Duration) { lock.withLock { instant += delta } }
}

private actor BridgePeer: NativeAppChannel {
    var verifiedFirmware: String? = bridgeFirmware
    func clearFirmware() { verifiedFirmware = nil }
    nonisolated let nativeApps: VerifiedNativeAppRegistry?
    private var readQueue: [CurrentAppRead]
    private var launchQueue: [LauncherDispatch]
    private var holdRead: Bool
    private let stubbornRead: Bool
    private var holdLaunchBeforeClaim: Bool
    private var holdLaunchAfterClaim: Bool
    private let delayBeforeClaim: Duration?
    private let onCloseRead: CurrentAppRead
    private let onCloseLaunch: LauncherDispatch

    private(set) var holdingRead = false
    private(set) var holdingLaunch = false
    private(set) var closed = false
    private(set) var reads: [(Target, String)] = []
    private(set) var dispatchedLaunches: [(NativeApp, Target, String)] = []
    private(set) var claimFailures = 0

    init(
        registry: VerifiedNativeAppRegistry = bridgeRegistry,
        reads: [CurrentAppRead] = [.reading(.app(bridgeStartApp))],
        launches: [LauncherDispatch] = [.acceptedByTV],
        holdRead: Bool = false,
        stubbornRead: Bool = false,
        holdLaunchBeforeClaim: Bool = false,
        holdLaunchAfterClaim: Bool = false,
        delayBeforeClaim: Duration? = nil,
        onCloseRead: CurrentAppRead = .failed(.cancelled),
        onCloseLaunch: LauncherDispatch = .uncertain
    ) {
        self.nativeApps = registry
        self.readQueue = reads
        self.launchQueue = launches
        self.holdRead = holdRead
        self.stubbornRead = stubbornRead
        self.holdLaunchBeforeClaim = holdLaunchBeforeClaim
        self.holdLaunchAfterClaim = holdLaunchAfterClaim
        self.delayBeforeClaim = delayBeforeClaim
        self.onCloseRead = onCloseRead
        self.onCloseLaunch = onCloseLaunch
    }

    func identity() -> Target { bridgeAlpha }
    func requestPIN(clientID: UUID, name: String, boundTo: Target) {}
    func pair(pin: PIN, boundTo: Target) -> PairingToken { bridgeToken }
    func validate(token: PairingToken, boundTo: Target) -> Validation { .accepted }
    private var pauseClose = false
    private(set) var closing = false
    func setClosePaused(_ paused: Bool) { pauseClose = paused }
    func close() async {
        closing = true
        while pauseClose { try? await Task.sleep(for: .milliseconds(5)) }
        closed = true
    }
    func release() { holdRead = false; holdLaunchBeforeClaim = false; holdLaunchAfterClaim = false }

    func readCurrentApp(boundTo target: Target, firmware: String) async -> CurrentAppRead {
        reads.append((target, firmware))
        if holdRead {
            holdingRead = true
            let end = ContinuousClock.now + .seconds(4)
            // A stubborn read ignores close and cancellation until released or its own limit.
            while holdRead, stubbornRead || (!closed && !Task.isCancelled), ContinuousClock.now < end {
                // A cancelled sleep returns at once, so a stubborn hold would spin and starve
                // the shared pool. Sleep outside this task's cancellation instead.
                if stubbornRead {
                    await Task.detached { try? await Task.sleep(for: .milliseconds(5)) }.value
                } else {
                    try? await Task.sleep(for: .milliseconds(5))
                }
            }
            holdingRead = false
            if closed || Task.isCancelled { return onCloseRead }
        }
        if readQueue.count > 1 { return readQueue.removeFirst() }
        return readQueue.first ?? .reading(.app(bridgeStartApp))
    }

    func launchNativeApp(
        _ app: NativeApp,
        boundTo target: Target,
        firmware: String,
        window: LaunchWindow
    ) async -> LauncherDispatch {
        if let delayBeforeClaim {
            try? await Task.sleep(for: delayBeforeClaim)
        }
        if holdLaunchBeforeClaim {
            holdingLaunch = true
            let end = ContinuousClock.now + .seconds(4)
            while holdLaunchBeforeClaim, !closed, !Task.isCancelled, ContinuousClock.now < end {
                try? await Task.sleep(for: .milliseconds(5))
            }
            holdingLaunch = false
        }
        guard window.claim() else {
            claimFailures += 1
            return .notSent(.unavailable)
        }
        dispatchedLaunches.append((app, target, firmware))
        if holdLaunchAfterClaim {
            holdingLaunch = true
            let end = ContinuousClock.now + .seconds(4)
            while holdLaunchAfterClaim, !closed, ContinuousClock.now < end {
                try? await Task.sleep(for: .milliseconds(5))
            }
            holdingLaunch = false
            if closed { return onCloseLaunch }
        }
        return launchQueue.isEmpty ? .acceptedByTV : launchQueue.removeFirst()
    }
}

private final class FakeBridgeChannel: NativeBridgeChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<NativeBridgeOutput>.Continuation?
    private var sentLines: [Data] = []
    private var isClosed = false
    private let refuseReady: Bool
    init(refuseReady: Bool = false) { self.refuseReady = refuseReady }

    var exitedCleanly: Bool { lock.withLock { isClosed } }
    var sent: [Data] { lock.withLock { sentLines } }

    func launch() throws -> AsyncStream<NativeBridgeOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: NativeBridgeOutput.self)
        lock.withLock { continuation = cont }
        return stream
    }

    func send(_ line: Data) -> Bool {
        lock.withLock {
            guard !isClosed, !refuseReady else { return false }
            sentLines.append(line)
            return true
        }
    }

    func yield(_ output: NativeBridgeOutput) {
        let cont = lock.withLock { continuation }
        cont?.yield(output)
        if output == .closed || output == .overflow {
            cont?.finish()
        }
    }

    func sendChildJSON(_ text: String) {
        yield(.line(Data(text.utf8)))
    }

    func close() async {
        let cont: AsyncStream<NativeBridgeOutput>.Continuation? = lock.withLock {
            isClosed = true
            defer { continuation = nil }
            return continuation
        }
        cont?.finish()
    }

    func decodedSent() throws -> [[String: Any]] {
        try sent.map { data in
            let trimmed = data.last == 0x0a ? Data(data.dropLast()) : data
            return try #require(JSONSerialization.jsonObject(with: trimmed) as? [String: Any])
        }
    }
}

private func eventually(
    _ limit: Duration = .seconds(15),
    _ condition: @Sendable () async -> Bool
) async -> Bool {
    let end = ContinuousClock.now + limit
    while !(await condition()) {
        guard !Task.isCancelled, ContinuousClock.now < end else { return false }
        try? await Task.sleep(for: .milliseconds(10))
    }
    return true
}

private func connectedCoordinator(
    peer: BridgePeer,
    store: BridgeStore = BridgeStore(),
    registry: VerifiedNativeAppRegistry = bridgeRegistry,
    stopGrace: Duration = .seconds(1)
) async throws -> PairingCoordinator {
    let coordinator = PairingCoordinator(store: store, launcher: nil, nativeApps: registry, stopGrace: stopGrace)
    try await coordinator.pair(selected: bridgeAlpha, confirmed: true, peer: peer) { bridgePIN }
    #expect(await coordinator.isConnected)
    return coordinator
}

// MARK: - Always-On Swift Protocol & Coordinator Unit Tests (No Node Required)

@Suite(.timeLimit(.minutes(2)))
struct NativeBridgeProtocolTests {
    @Test func requestParserEnforcesBoundsAndStrictAllowlists() throws {
        // Valid messages for each allowlisted op.
        #expect(try NativeBridgeRequest(line: Data(
            #"{"op":"current","seq":1,"generation":1,"attempt":"att-1","ttlMs":10000}"#.utf8
        )) == .current(seq: 1, generation: 1, attempt: "att-1", ttlMs: 10_000))
        #expect(try NativeBridgeRequest(line: Data(
            #"{"op":"launch","seq":2,"generation":1,"attempt":"att-1","app":"YouTube","ttlMs":5000}"#.utf8
        )) == .launch(seq: 2, generation: 1, attempt: "att-1", app: .youtube, ttlMs: 5000))
        #expect(try NativeBridgeRequest(line: Data(
            #"{"op":"cancel","seq":3,"generation":1,"targetSeq":2}"#.utf8
        )) == .cancel(seq: 3, generation: 1, targetSeq: 2))
        #expect(try NativeBridgeRequest(line: Data(
            #"{"op":"stop","seq":4,"generation":1}"#.utf8
        )) == .stop(seq: 4, generation: 1))

        // Jellyfin, unknown apps, arbitrary commands/URLs, extra keys, booleans/floats, bad TTL, overflow fail closed.
        #expect(throws: NativeBridgeViolation.invalidApp) {
            _ = try NativeBridgeRequest(line: Data(
                #"{"op":"launch","seq":2,"generation":1,"attempt":"att-1","app":"Jellyfin","ttlMs":1000}"#.utf8
            ))
        }
        #expect(throws: NativeBridgeViolation.unexpectedField) {
            _ = try NativeBridgeRequest(line: Data(
                #"{"op":"launch","seq":2,"generation":1,"attempt":"att-1","app":"YouTube","ttlMs":1000,"url":"https://evil.invalid"}"#.utf8
            ))
        }
        #expect(throws: NativeBridgeViolation.invalidOp) {
            _ = try NativeBridgeRequest(line: Data(#"{"op":"forget","seq":2,"generation":1}"#.utf8))
        }
        #expect(throws: NativeBridgeViolation.invalidTTL) {
            _ = try NativeBridgeRequest(line: Data(
                #"{"op":"current","seq":1,"generation":1,"attempt":"att-1","ttlMs":10001}"#.utf8
            ))
        }
        #expect(throws: NativeBridgeViolation.invalidTTL) {
            _ = try NativeBridgeRequest(line: Data(
                #"{"op":"current","seq":1,"generation":1,"attempt":"att-1","ttlMs":0}"#.utf8
            ))
        }
        #expect(throws: NativeBridgeViolation.malformed) {
            _ = try NativeBridgeRequest(line: Data(
                #"{"op":"stop","seq":true,"generation":1}"#.utf8
            ))
        }
        #expect(throws: NativeBridgeViolation.malformed) {
            _ = try NativeBridgeRequest(line: Data(
                #"{"op":"stop","seq":1.5,"generation":1}"#.utf8
            ))
        }
        #expect(throws: NativeBridgeViolation.staleSequence) {
            _ = try NativeBridgeRequest(line: Data(
                #"{"op":"cancel","seq":2,"generation":1,"targetSeq":2}"#.utf8
            ))
        }
        #expect(throws: NativeBridgeViolation.overflow) {
            let overlong = #"{"op":"current","seq":1,"generation":1,"attempt":""# +
                String(repeating: "a", count: NativeBridgeLimits.controlLineLimit) + #"","ttlMs":1000}"#
            _ = try NativeBridgeRequest(line: Data(overlong.utf8))
        }
    }

    @Test func readyHandshakeOmitsLaunchIdentifiersAndRedactsPrivateValues() throws {
        let ready = NativeBridgeMessage.ready(
            generation: 1,
            binding: bridgeAlpha.recoveryBinding,
            registry: bridgeRegistry
        )
        #expect(String(describing: ready) == "[private]")
        let encoded = try ready.encodedLine()
        let text = try #require(String(data: encoded, encoding: .utf8))
        #expect(text.hasSuffix("\n"))
        #expect(!text.contains(bridgeYTLaunch.appID))
        #expect(!text.contains(bridgeDisneyLaunch.appID))
        #expect(!text.contains(bridgeNetflixLaunch.appID))
        #expect(!text.contains(bridgeAlpha.stableID))
        #expect(!text.contains("Jellyfin"))
        #expect(text.contains(bridgeYTReadback.appID))
        #expect(text.contains(bridgeAlpha.recoveryBinding))
    }

    @Test func lineReaderStopsOnOverflow() async {
        let (stream, continuation) = AsyncStream.makeStream(of: NativeBridgeOutput.self)
        let reader = NativeBridgeLineReader(limit: 16, continuation: continuation)
        #expect(reader.consume(Data("{\"op\":\"stop\"}\n".utf8)))
        #expect(!reader.consume(Data(repeating: 0x61, count: 17)))
        var items: [NativeBridgeOutput] = []
        for await item in stream { items.append(item) }
        #expect(items == [.line(Data("{\"op\":\"stop\"}".utf8)), .overflow])
    }
}

@Suite(.timeLimit(.minutes(1)))
struct NativeBridgeHostUnitTests {
    @Test func interruptedAcceptanceAfterCoordinatorReturnEndsTheSession() {
        #expect(LauncherDispatch.acceptedByTV.interruptedResult == .uncertain)
        #expect(LauncherDispatch.acceptedByTV.interruptedResult.endsSession)
        #expect(LauncherDispatch.pairingRejected.interruptedResult == .pairingRejected)
        #expect(LauncherDispatch.notSent(.cancelled).interruptedResult == .notSent(.cancelled))
    }

    @Test(arguments: [true, false])
    func bridgeJoinsExistingCloseBeforeReportingStopped(childStop: Bool) async throws {
        let peer = BridgePeer()
        // This case tests which event ends shutdown. Separate tests cover the real grace.
        let coordinator = try await connectedCoordinator(peer: peer, stopGrace: .seconds(30))
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(coordinator: coordinator, target: bridgeAlpha,
            registry: bridgeRegistry, generation: 1, channel: channel)
        try await host.start()
        await peer.setClosePaused(true)
        let first = Task { await coordinator.stop() }
        do {
            try #require(await eventually { await peer.closing })
            if childStop {
                channel.sendChildJSON(#"{"op":"stop","seq":1,"generation":1}"#)
            } else {
                Task { await host.stop() }
            }
            try #require(await eventually { await coordinator.waitingForStopCount == 2 })
            #expect(await host.state == .stopped)
            #expect(!channel.exitedCleanly)
            #expect(try !channel.decodedSent().contains { $0["op"] as? String == "stopped" })
        } catch {
            await peer.setClosePaused(false)
            await first.value
            await host.stop()
            throw error
        }
        await peer.setClosePaused(false)
        await first.value
        await host.waitUntilStopped()
        #expect(await peer.closed)
        #expect(channel.exitedCleanly)
        if childStop { #expect(try channel.decodedSent().last?["op"] as? String == "stopped") }
    }

    @Test(arguments: [true, false])
    func failedStartupFinishesWithoutAdvertisingTiles(missingFirmware: Bool) async throws {
        let peer = BridgePeer()
        let coordinator = try await connectedCoordinator(peer: peer)
        if missingFirmware { await peer.clearFirmware() }
        let channel = FakeBridgeChannel(refuseReady: !missingFirmware)
        let host = NativeBridgeHost(coordinator: coordinator, target: bridgeAlpha,
            registry: bridgeRegistry, generation: 1, channel: channel)
        await #expect(throws: PairingFailure.self) { try await host.start() }
        #expect(await host.state == .stopped)
        await host.waitUntilStopped()
        #expect(channel.sent.isEmpty)
        #expect(await coordinator.isConnected == missingFirmware)
        await coordinator.stop()
    }

    @Test(arguments: [true, false])
    func oldBridgeCannotReadLaunchOrStopReplacement(launch: Bool) async throws {
        let coordinator = try await connectedCoordinator(peer: BridgePeer())
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(coordinator: coordinator, target: bridgeAlpha,
            registry: bridgeRegistry, generation: 1, channel: channel)
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"a","ttlMs":10000}"#)
        try #require(await eventually { channel.sent.count == 2 })
        await coordinator.stop()
        let replacement = BridgePeer()
        try await coordinator.resume(selected: bridgeAlpha, peer: replacement)
        channel.sendChildJSON(launch
            ? #"{"op":"launch","seq":2,"generation":1,"attempt":"a","app":"YouTube","ttlMs":10000}"#
            : #"{"op":"current","seq":2,"generation":1,"attempt":"b","ttlMs":10000}"#)
        #expect(await eventually { channel.exitedCleanly })
        await host.stop()
        #expect(await replacement.reads.isEmpty)
        #expect(await replacement.dispatchedLaunches.isEmpty)
        #expect(await coordinator.isConnected)
        await coordinator.stop()
    }

    @Test(arguments: [CurrentAppRead.pairingRejected, .failed(.reconfirmDevice)])
    func cancelledReadStillEndsBridgeOnTerminalFailure(_ result: CurrentAppRead) async throws {
        let peer = BridgePeer(holdRead: true, onCloseRead: result)
        let coordinator = try await connectedCoordinator(peer: peer)
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(coordinator: coordinator, target: bridgeAlpha,
            registry: bridgeRegistry, generation: 1, channel: channel)
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"a","ttlMs":10000}"#)
        try #require(await eventually { await peer.holdingRead })
        channel.sendChildJSON(#"{"op":"cancel","seq":2,"generation":1,"targetSeq":1}"#)
        #expect(await eventually { channel.exitedCleanly })
        #expect(try channel.decodedSent().last?["op"] as? String == "sessionEnded")
        #expect(await !coordinator.isConnected)
        // A refusal survives the cancel, so the owner offers Forget.
        #expect(await host.ending == (result == .pairingRejected ? .pairingRejected : .stopped))
        await host.stop()
    }

    /// Shutdown waits only briefly for a pending operation that ignores cancellation.
    @Test(.timeLimit(.minutes(1)))
    func shutdownIsBoundedWhenAnOperationIgnoresCancellation() async throws {
        let peer = BridgePeer(holdRead: true, stubbornRead: true)
        let coordinator = try await connectedCoordinator(peer: peer)
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(coordinator: coordinator, target: bridgeAlpha,
            registry: bridgeRegistry, generation: 1, channel: channel)
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"a","ttlMs":10000}"#)
        try #require(await eventually { await peer.holdingRead })
        let started = ContinuousClock.now
        await host.stop()
        await host.waitUntilStopped()
        // The peer holds for four seconds. The coordinator and the bridge each wait about one.
        #expect(ContinuousClock.now - started < .milliseconds(3500))
        #expect(await host.ending == .stopped)
        await peer.release()
    }

    /// A refusal that lands after the bounded shutdown corrects the end the owner already heard.
    @Test(.timeLimit(.minutes(1)))
    func lateRefusalAfterShutdownCorrectsTheReportedEnd() async throws {
        let peer = BridgePeer(holdRead: true, stubbornRead: true, onCloseRead: .pairingRejected)
        let coordinator = try await connectedCoordinator(peer: peer)
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(coordinator: coordinator, target: bridgeAlpha,
            registry: bridgeRegistry, generation: 1, channel: channel)
        let ends = BridgeEnds()
        await host.observeEnd(ends.record)
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"a","ttlMs":10000}"#)
        try #require(await eventually { await peer.holdingRead })
        await host.stop()
        await host.waitUntilStopped()
        #expect(ends.values == [.stopped])
        await peer.release()
        #expect(await eventually { ends.values == [.stopped, .pairingRejected] })
        #expect(await host.ending == .pairingRejected)
    }

    @Test(arguments: ["expired", "cancelled", "rejected"])
    func latePostClaimResultEndsBridge(_ mode: String) async throws {
        let store = BridgeStore()
        let clock = BridgeClock()
        let peer = BridgePeer(launches: [mode == "rejected" ? .pairingRejected : .acceptedByTV],
                              holdLaunchAfterClaim: true)
        let coordinator = try await connectedCoordinator(peer: peer, store: store)
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(coordinator: coordinator, target: bridgeAlpha,
            registry: bridgeRegistry, generation: 1, channel: channel, now: { clock.now })
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"a","ttlMs":10000}"#)
        try #require(await eventually { channel.sent.count == 2 })
        channel.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"a","app":"YouTube","ttlMs":10000}"#)
        try #require(await eventually { await peer.holdingLaunch })
        if mode == "expired" {
            clock.advance(.seconds(10))
        } else {
            channel.sendChildJSON(#"{"op":"cancel","seq":3,"generation":1,"targetSeq":2}"#)
            channel.sendChildJSON(#"{"op":"current","seq":4,"generation":1,"attempt":"b","ttlMs":10000}"#)
            try #require(await eventually { await host.refusals == [.busy] })
        }
        await peer.release()
        #expect(await eventually { channel.exitedCleanly })
        let last = try channel.decodedSent().last
        if mode == "expired" {
            #expect(last?["status"] as? String == "uncertain")
            #expect(last?["ended"] as? Bool == true)
        } else {
            #expect(last?["op"] as? String == "sessionEnded")
        }
        #expect(store.isBlocked(bridgeAlpha) == (mode == "rejected"))
        #expect(await !coordinator.isConnected)
        #expect(await peer.reads.count == 1)
        let expected: NativeBridgeEnd = switch mode {
        case "rejected": .pairingRejected
        case "cancelled": .stopped
        default: .failed
        }
        #expect(await host.ending == expected)
        await host.stop()
    }

    @Test func parentRefusesAlreadyOpenTargetEvenIfChildRequestsLaunch() async throws {
        let peer = BridgePeer(reads: [.reading(.app(bridgeYTReadback))], launches: [.acceptedByTV])
        let coordinator = try await connectedCoordinator(peer: peer, store: BridgeStore())
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(
            coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: channel
        )
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"att-a","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 2 })
        channel.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"att-a","app":"YouTube","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 3 })
        #expect(await host.refusals == [.alreadyOpen])
        #expect(await peer.dispatchedLaunches.isEmpty)
        await host.stop()
    }

    /// A recorded slot at another address is forwarded as a reading but never becomes a baseline.
    @Test func otherAddressReadingIsNeverABaseline() async throws {
        let peer = BridgePeer(reads: [.reading(.app(VizioAppIdentifier.otherAddress))], launches: [.acceptedByTV])
        let coordinator = try await connectedCoordinator(peer: peer, store: BridgeStore())
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(
            coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: channel
        )
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"att-a","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 2 })
        #expect(String(decoding: channel.sent[1], as: UTF8.self).contains("hafa-tv-other-address"))
        channel.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"att-a","app":"YouTube","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 3 })
        #expect(await host.refusals == [.missingBaseline])
        #expect(await peer.dispatchedLaunches.isEmpty)
        await host.stop()
    }

    @Test func oneUseDispatchWindowFreshBaselineAndDuplicateRefusal() async throws {
        let store = BridgeStore()
        let peer = BridgePeer(
            reads: [.reading(.app(bridgeStartApp))],
            launches: [.acceptedByTV]
        )
        let coordinator = try await connectedCoordinator(peer: peer, store: store)
        let channel = FakeBridgeChannel()
        let clock = BridgeClock()
        let host = NativeBridgeHost(
            coordinator: coordinator,
            target: bridgeAlpha,
            registry: bridgeRegistry,
            generation: 1,
            channel: channel,
            now: { clock.now }
        )
        try await host.start()
        #expect(channel.sent.count == 1)

        // 1. Launch without prior baseline is refused with zero coordinator dispatches.
        channel.sendChildJSON(#"{"op":"launch","seq":1,"generation":1,"attempt":"att-1","app":"YouTube","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 2 })
        #expect(await host.refusals == [.missingBaseline])
        #expect(await peer.dispatchedLaunches.isEmpty)

        // 2. Fresh baseline followed by stale clock expiration (>10s) refuses launch.
        channel.sendChildJSON(#"{"op":"current","seq":2,"generation":1,"attempt":"att-1","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 3 })
        clock.advance(.seconds(10))
        channel.sendChildJSON(#"{"op":"launch","seq":3,"generation":1,"attempt":"att-1","app":"YouTube","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 4 })
        #expect(await host.refusals == [.missingBaseline, .staleBaseline])
        #expect(await peer.dispatchedLaunches.isEmpty)

        // 3. Fresh baseline + valid launch dispatches ONCE; duplicate launch for same attempt is refused.
        channel.sendChildJSON(#"{"op":"current","seq":4,"generation":1,"attempt":"att-2","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 5 })
        channel.sendChildJSON(#"{"op":"launch","seq":5,"generation":1,"attempt":"att-2","app":"YouTube","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 6 })
        channel.sendChildJSON(#"{"op":"launch","seq":6,"generation":1,"attempt":"att-2","app":"YouTube","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 7 })
        #expect(await peer.dispatchedLaunches.count == 1)
        #expect(await peer.dispatchedLaunches.first?.0 == .youtube)
        #expect(await host.refusals.last == .duplicateLaunch)

        // 4. Unmapped app (Hulu) is refused without dispatching.
        channel.sendChildJSON(#"{"op":"launch","seq":7,"generation":1,"attempt":"att-3","app":"Hulu","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 8 })
        #expect(await host.refusals.last == .unmappedApp)
        #expect(await peer.dispatchedLaunches.count == 1)

        // 5. Clean stop ends bridge and coordinator.
        channel.sendChildJSON(#"{"op":"stop","seq":8,"generation":1}"#)
        await host.waitUntilStopped()
        #expect(await host.completedCleanly)
        #expect(await !coordinator.isConnected)
        #expect(store.hasCredential(bridgeAlpha))
    }

    @Test func expiredLaunchWindowRefusesBeforeTransportClaim() async throws {
        let store = BridgeStore()
        // Peer waits 40ms before claiming a 15ms LaunchWindow -> LaunchWindow.claim() returns false.
        let peer = BridgePeer(
            reads: [.reading(.app(bridgeStartApp))],
            launches: [.acceptedByTV],
            delayBeforeClaim: .milliseconds(40)
        )
        let coordinator = try await connectedCoordinator(peer: peer, store: store)
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(
            coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: channel
        )
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"att-ttl","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 2 })
        channel.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"att-ttl","app":"YouTube","ttlMs":15}"#)
        #expect(await eventually { channel.sent.count == 3 })
        let replies = try channel.decodedSent()
        #expect(replies.last?["op"] as? String == "launchResult")
        #expect(replies.last?["status"] as? String == "notSent")
        #expect(await peer.dispatchedLaunches.isEmpty)
        #expect(await peer.claimFailures == 1)
        await host.stop()
        await host.waitUntilStopped()
    }

    @Test func cancelAndEOFRevokePendingWorkBeforeSend() async throws {
        // 1. Cancel revokes a held launch BEFORE window.claim() -> zero dispatches.
        do {
            let store = BridgeStore()
            let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], holdLaunchBeforeClaim: true)
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let channel = FakeBridgeChannel()
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: channel
            )
            try await host.start()
            channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"att-c","ttlMs":10000}"#)
            #expect(await eventually { channel.sent.count == 2 })
            channel.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"att-c","app":"YouTube","ttlMs":10000}"#)
            #expect(await eventually { await peer.holdingLaunch })
            channel.sendChildJSON(#"{"op":"cancel","seq":3,"generation":1,"targetSeq":2}"#)
            #expect(await eventually { await host.cancelledBeforeSend == 1 })
            await peer.release()
            #expect(await eventually { await peer.claimFailures == 1 })
            #expect(await peer.dispatchedLaunches.isEmpty)
            await host.stop()
            await host.waitUntilStopped()
        }

        // 2. Abrupt EOF revokes a held baseline read and stops the coordinator.
        do {
            let store = BridgeStore()
            let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], holdRead: true)
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let channel = FakeBridgeChannel()
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: channel
            )
            try await host.start()
            channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"att-eof","ttlMs":10000}"#)
            #expect(await eventually { await peer.holdingRead })
            channel.yield(.closed)
            await host.waitUntilStopped()
            #expect(await !coordinator.isConnected)
            #expect(await peer.closed)
            #expect(await peer.dispatchedLaunches.isEmpty)
            #expect(store.hasCredential(bridgeAlpha))
        }
    }

    @Test func pairingRejectionBlocksCredentialAndEndsSession() async throws {
        let store = BridgeStore()
        let peer = BridgePeer(
            reads: [.reading(.app(bridgeStartApp))],
            launches: [.pairingRejected]
        )
        let coordinator = try await connectedCoordinator(peer: peer, store: store)
        let channel = FakeBridgeChannel()
        let host = NativeBridgeHost(
            coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: channel
        )
        try await host.start()
        channel.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"att-rej","ttlMs":10000}"#)
        #expect(await eventually { channel.sent.count == 2 })
        channel.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"att-rej","app":"YouTube","ttlMs":10000}"#)
        await host.waitUntilStopped()
        let replies = try channel.decodedSent()
        #expect(replies.last?["op"] as? String == "launchResult")
        #expect(replies.last?["status"] as? String == "pairingRejected")
        #expect(replies.last?["ended"] as? Bool == true)
        #expect(store.isBlocked(bridgeAlpha))
        #expect(await !coordinator.isConnected)
    }
}

// MARK: - Opt-In End-to-End Real Swift + Node OS Pipe Suite

/// Records every wire line across the real NativeBridgeProcess without altering framing or child.
private final class BridgePipeRecorder: NativeBridgeChannel, @unchecked Sendable {
    private let process: NativeBridgeProcess
    private let lock = NSLock()
    private var toChild: [Data] = []
    private var fromChild: [NativeBridgeOutput] = []

    var exitedCleanly: Bool { process.exitedCleanly }

    init(_ configuration: NativeBridgeProcessConfiguration) {
        self.process = NativeBridgeProcess(configuration)
    }

    func launch() throws -> AsyncStream<NativeBridgeOutput> {
        let inner = try process.launch()
        let (stream, continuation) = AsyncStream.makeStream(of: NativeBridgeOutput.self)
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

    func expectNoPrivateLeakAndValidParentWire() throws {
        let outgoing = lock.withLock { toChild }
        let incoming = lock.withLock { fromChild }
        let forbidden = [
            bridgeAlpha.stableID,
            "synthetic-private-",
            bridgeYTLaunch.appID,
            bridgeDisneyLaunch.appID,
            bridgeNetflixLaunch.appID,
            "synthetic-bridge-token"
        ]
        for (index, line) in outgoing.enumerated() {
            #expect(line.last == 0x0a)
            let body = Data(line.dropLast())
            let limit = index == 0 ? NativeBridgeLimits.handshakeLineLimit : NativeBridgeLimits.controlLineLimit
            #expect(body.count <= limit)
            #expect(body.allSatisfy { (0x20...0x7e).contains($0) })
            let text = try #require(String(data: body, encoding: .utf8))
            for secret in forbidden { #expect(!text.contains(secret)) }
        }
        for output in incoming {
            if case .line(let body) = output, let text = String(data: body, encoding: .utf8) {
                for secret in forbidden { #expect(!text.contains(secret)) }
            }
        }
    }
}

private func withBridgeHome(_ mode: String, _ body: (URL) async throws -> Void) async throws {
    let home = FileManager.default.temporaryDirectory
        .appendingPathComponent("hafatv-native-bridge-\(mode)-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: home) }
    try await body(home)
}

private func supervisedRecoveryPath(in home: URL) -> URL {
    home.appendingPathComponent("Library/Application Support/Hafa TV/Supervised/recovery.json")
}

private func readUnresolvedWarning(in home: URL) throws -> [String: Any]? {
    let data = try Data(contentsOf: supervisedRecoveryPath(in: home))
    let fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    if fields["unresolved"] is NSNull { return nil }
    return fields["unresolved"] as? [String: Any]
}

private func readFixtureSummary(in home: URL) throws -> [String: Any] {
    let data = try Data(contentsOf: home.appendingPathComponent("summary.json"))
    return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
}

private func makeFixtureConfiguration(home: URL, binding: String) throws -> NativeBridgeProcessConfiguration {
    let script = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Fixtures/native-bridge-e2e/trial.mjs")
        .standardizedFileURL.path
    return try NativeBridgeProcessConfiguration(
        node: try #require(bridgeNode),
        script: script,
        environment: [
            "HOME": home.path,
            "NAME": "launcher.example.invalid",
            "TV_BINDING": binding,
            "HAFATV_NATIVE_FIRMWARE": bridgeFirmware,
            "HAFATV_NATIVE_BRIDGE_FIXTURE": "1"
        ]
    )
}

private struct HappyBridgeCase: Sendable, CustomTestStringConvertible {
    let mode: String
    let app: NativeApp
    let readback: VizioAppIdentifier
    var testDescription: String { mode }
}

private struct RefusalBridgeCase: Sendable, CustomTestStringConvertible {
    let mode: String
    let outcome: LauncherDispatch
    var testDescription: String { mode }
}

private struct AdversarialBridgeCase: Sendable, CustomTestStringConvertible {
    let mode: String
    let violation: NativeBridgeViolation
    var testDescription: String { mode }
}

@Suite(.enabled(if: bridgeNode != nil, "Set HAFATV_E2E_NODE to an absolute Node 22.13+ path"))
private struct NativeBridgeEndToEndTests {
    @Test(.timeLimit(.minutes(1)))
    func oneServedGridExercisesEveryFavorite() async throws {
        try await withBridgeHome("seven") { home in
            var mappings: [NativeApp: VerifiedNativeAppMapping] = [:]
            var reads: [CurrentAppRead] = []
            for (index, app) in NativeApp.allCases.enumerated() {
                let observed = try VizioAppIdentifier(appID: "synthetic-read-\(index)", namespace: 2)
                mappings[app] = try VerifiedNativeAppMapping(firmware: bridgeFirmware,
                    launch: VizioAppIdentifier(appID: "synthetic-private-\(index)", namespace: 2),
                    readback: [observed])
                reads += [.reading(.app(bridgeStartApp)), .reading(.app(observed))]
            }
            let registry = try VerifiedNativeAppRegistry(target: bridgeAlpha, firmware: bridgeFirmware,
                runtime: [bridgeRuntime], mappings: mappings)
            let peer = BridgePeer(registry: registry, reads: reads)
            let coordinator = try await connectedCoordinator(peer: peer, registry: registry)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(coordinator: coordinator, target: bridgeAlpha, registry: registry,
                generation: 1, channel: recorder)
            try await host.start()
            await host.waitUntilStopped()
            #expect(await host.completedCleanly)
            #expect(await peer.dispatchedLaunches.map { $0.0 } == NativeApp.allCases)
            #expect(await peer.reads.count == reads.count)
            #expect(try readFixtureSummary(in: home)["count"] as? Int == NativeApp.allCases.count + 1)
            #expect(try readUnresolvedWarning(in: home) == nil)
            try recorder.expectNoPrivateLeakAndValidParentWire()
        }
    }

    @Test(.timeLimit(.minutes(1)), arguments: [
        HappyBridgeCase(mode: "happy-youtube", app: .youtube, readback: bridgeYTReadback),
        HappyBridgeCase(mode: "happy-disney", app: .disneyPlus, readback: bridgeDisneyReadback),
        HappyBridgeCase(mode: "happy-netflix", app: .netflix, readback: bridgeNetflixReadback)
    ])
    func signedChoiceDispatchesOnceAndRequiresIndependentChangedReadback(
        _ scenario: HappyBridgeCase
    ) async throws {
        try await withBridgeHome(scenario.mode) { home in
            let store = BridgeStore()
            // Neither a transient outage nor unchanged readback can verify the opening.
            let peer = BridgePeer(
                reads: [
                    .reading(.app(bridgeStartApp)),
                    .reading(.app(bridgeStartApp)),
                    .failed(.unavailable),
                    .reading(.app(scenario.readback))
                ],
                launches: [.acceptedByTV]
            )
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator,
                target: bridgeAlpha,
                registry: bridgeRegistry,
                generation: 1,
                channel: recorder
            )
            try await host.start()
            await host.waitUntilStopped()

            #expect(await host.completedCleanly)
            #expect(await host.violation == nil)
            #expect(await host.refusals.isEmpty)
            #expect(await peer.dispatchedLaunches.count == 1)
            #expect(await peer.dispatchedLaunches.first?.0 == scenario.app)
            #expect(await peer.reads.count >= 4)
            #expect(await !coordinator.isConnected)
            #expect(store.hasCredential(bridgeAlpha))
            try recorder.expectNoPrivateLeakAndValidParentWire()

            let summary = try readFixtureSummary(in: home)
            #expect(summary["outcome"] as? String == "verified")
            #expect(summary["warning"] as? Bool == false)
            #expect(summary["cleanStop"] as? Bool == true)
            #expect(try readUnresolvedWarning(in: home) == nil)
        }
    }

    @Test(.timeLimit(.minutes(1)))
    func alreadyOpenAndUnreadableBaselinesDispatchNothing() async throws {
        for (mode, baselineRead, expectedOutcome) in [
            ("already-open", CurrentAppRead.reading(.app(bridgeYTReadback)), "already-open"),
            ("unreadable-baseline", CurrentAppRead.reading(.none), "not-sent")
        ] {
            try await withBridgeHome(mode) { home in
                let store = BridgeStore()
                let peer = BridgePeer(reads: [baselineRead], launches: [.acceptedByTV])
                let coordinator = try await connectedCoordinator(peer: peer, store: store)
                let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
                let host = NativeBridgeHost(
                    coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
                )
                try await host.start()
                await host.waitUntilStopped()

                #expect(await host.completedCleanly)
                #expect(await peer.dispatchedLaunches.isEmpty)
                #expect(await peer.reads.count == 1)
                try recorder.expectNoPrivateLeakAndValidParentWire()

                let summary = try readFixtureSummary(in: home)
                #expect(summary["outcome"] as? String == expectedOutcome)
                #expect(summary["warning"] as? Bool == false)
                #expect(try readUnresolvedWarning(in: home) == nil)
            }
        }
    }

    @Test(.timeLimit(.minutes(1)), arguments: [
        RefusalBridgeCase(mode: "definite-refusal", outcome: .notSent(.unavailable)),
        RefusalBridgeCase(mode: "terminal-refusal", outcome: .notSent(.forgetRequired))
    ])
    func definiteRefusalLeavesNoWarning(_ scenario: RefusalBridgeCase) async throws {
        try await withBridgeHome(scenario.mode) { home in
            let store = BridgeStore()
            let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], launches: [scenario.outcome])
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            await host.waitUntilStopped()

            #expect(await host.completedCleanly)
            #expect(await peer.reads.count == 1)
            try recorder.expectNoPrivateLeakAndValidParentWire()

            let summary = try readFixtureSummary(in: home)
            #expect(summary["outcome"] as? String == "not-sent")
            #expect(summary["warning"] as? Bool == false)
            #expect(try readUnresolvedWarning(in: home) == nil)
        }
    }

    @Test(.timeLimit(.minutes(1)))
    func timeoutPersistsWarningAndRequiresAcknowledgmentAcrossRestart() async throws {
        try await withBridgeHome("timeout-unchanged") { home in
            // First session: unchanged readback until 10s deadline persists bound warning.
            do {
                let store = BridgeStore()
                let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], launches: [.acceptedByTV])
                let coordinator = try await connectedCoordinator(peer: peer, store: store)
                let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
                let host = NativeBridgeHost(
                    coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
                )
                try await host.start()
                await host.waitUntilStopped()

                #expect(await host.completedCleanly)
                #expect(await peer.dispatchedLaunches.count == 1)
                #expect(await peer.reads.count >= 2)
                try recorder.expectNoPrivateLeakAndValidParentWire()

                let warning = try #require(try readUnresolvedWarning(in: home))
                #expect(warning["reason"] as? String == "deadline")
                #expect(warning["target"] as? String == "YouTube")
                #expect(warning["tv"] as? String == bridgeAlpha.recoveryBinding)
            }

            // Second session in a separate directory sharing the same Supervised journal home:
            // reuse the exact recovery file under a recover-warning fixture directory.
            try await withBridgeHome("recover-warning") { recoveryHome in
                let sourceDir = supervisedRecoveryPath(in: home).deletingLastPathComponent()
                let destDir = supervisedRecoveryPath(in: recoveryHome).deletingLastPathComponent()
                try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
                try FileManager.default.copyItem(
                    at: sourceDir.appendingPathComponent("recovery.json"),
                    to: destDir.appendingPathComponent("recovery.json")
                )

                let store = BridgeStore()
                let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], launches: [.acceptedByTV])
                let coordinator = try await connectedCoordinator(peer: peer, store: store)
                let recorder = BridgePipeRecorder(
                    try makeFixtureConfiguration(home: recoveryHome, binding: bridgeAlpha.recoveryBinding)
                )
                let host = NativeBridgeHost(
                    coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 2, channel: recorder
                )
                try await host.start()
                await host.waitUntilStopped()

                #expect(await host.completedCleanly)
                #expect(await peer.dispatchedLaunches.isEmpty)
                let summary = try readFixtureSummary(in: recoveryHome)
                #expect(summary["acknowledged"] as? Bool == true)
                #expect(summary["warning"] as? Bool == false)
                #expect(try readUnresolvedWarning(in: recoveryHome) == nil)
            }
        }
    }

    @Test(.timeLimit(.minutes(1)))
    func interveningAppSettlesUnconfirmedAndIgnoresLateTargetReadback() async throws {
        try await withBridgeHome("intervening-app") { home in
            let store = BridgeStore()
            let peer = BridgePeer(
                reads: [
                    .reading(.app(bridgeStartApp)),
                    .reading(.app(bridgeNetflixReadback)),
                    .reading(.app(bridgeYTReadback))
                ],
                launches: [.acceptedByTV]
            )
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            await host.waitUntilStopped()

            #expect(await host.completedCleanly)
            #expect(await peer.dispatchedLaunches.count == 1)
            let summary = try readFixtureSummary(in: home)
            #expect(summary["outcome"] as? String == "unconfirmed")
            #expect(summary["detail"] as? String == "changed")
            let warning = try #require(try readUnresolvedWarning(in: home))
            #expect(warning["reason"] as? String == "changed")
        }
    }

    @Test(.timeLimit(.minutes(1)))
    func stopAndEOFRevokePendingWorkCleanly() async throws {
        // 1. Parent stop during held baseline -> zero launches, no warning.
        try await withBridgeHome("hold-baseline-stop") { home in
            let store = BridgeStore()
            let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], holdRead: true)
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            try #require(await eventually { await peer.holdingRead })
            await host.stop()
            await host.waitUntilStopped()
            #expect(await host.completedCleanly)
            #expect(try readFixtureSummary(in: home)["warning"] as? Bool == false)
            #expect(await !coordinator.isConnected)
            #expect(await peer.closed)
            #expect(await peer.dispatchedLaunches.isEmpty)
            #expect(try readUnresolvedWarning(in: home) == nil)
        }

        // 2. Parent stop during held launch BEFORE window.claim() -> cancelBeforeSend wins, zero dispatches.
        try await withBridgeHome("hold-launch-stop") { home in
            let store = BridgeStore()
            let peer = BridgePeer(
                reads: [.reading(.app(bridgeStartApp))],
                launches: [.acceptedByTV],
                holdLaunchBeforeClaim: true
            )
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            try #require(await eventually { await peer.holdingLaunch })
            await host.stop()
            await host.waitUntilStopped()
            #expect(await host.completedCleanly)
            #expect(try readFixtureSummary(in: home)["warning"] as? Bool == false)
            #expect(await host.cancelledBeforeSend == 1)
            #expect(try readUnresolvedWarning(in: home) == nil)
            #expect(await peer.dispatchedLaunches.isEmpty)
            #expect(await !coordinator.isConnected)
        }

        // 2b. A Stop accepted by the operator revokes dispatch at once, before any bridge stop:
        // a launch still waiting for its window never leaves the Mac even when the wait ends.
        try await withBridgeHome("hold-launch-stop") { home in
            let store = BridgeStore()
            let peer = BridgePeer(
                reads: [.reading(.app(bridgeStartApp))],
                launches: [.acceptedByTV],
                holdLaunchBeforeClaim: true
            )
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            try #require(await eventually { await peer.holdingLaunch })
            host.gate.revoke()
            await peer.release()
            try #require(await eventually { await !peer.holdingLaunch })
            #expect(await peer.dispatchedLaunches.isEmpty)
            await host.stop()
            await host.waitUntilStopped()
            #expect(await peer.dispatchedLaunches.isEmpty)
            #expect(try readUnresolvedWarning(in: home) == nil)
        }

        // 3. Parent stop during held launch AFTER window.claim() -> uncertain dispatch, warning persisted.
        try await withBridgeHome("hold-launch-stop") { home in
            let store = BridgeStore()
            let peer = BridgePeer(
                reads: [.reading(.app(bridgeStartApp))],
                launches: [.acceptedByTV],
                holdLaunchAfterClaim: true,
                onCloseLaunch: .uncertain
            )
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            try #require(await eventually { await peer.holdingLaunch })
            await host.stop()
            await host.waitUntilStopped()
            #expect(await host.completedCleanly)
            #expect(try readFixtureSummary(in: home)["warning"] as? Bool == true)
            #expect(await host.cancelledBeforeSend == 0)
            #expect(await peer.dispatchedLaunches.count == 1)
            #expect(await !coordinator.isConnected)
            let warning = try #require(try readUnresolvedWarning(in: home))
            #expect(warning["reason"] as? String == "interrupted")
        }

        // 4. Abrupt child EOF during held baseline -> Swift revokes pending work and stops coordinator.
        try await withBridgeHome("eof-mid-baseline") { home in
            let store = BridgeStore()
            let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], holdRead: true)
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            await host.waitUntilStopped()

            #expect(await !coordinator.isConnected)
            #expect(await peer.closed)
            #expect(await peer.dispatchedLaunches.isEmpty)
        }
    }

    @Test(.timeLimit(.minutes(1)), arguments: [true, false])
    func pairingRejectionOverRealPipeBlocksCredentialAndEndsTrial(duringReadback: Bool) async throws {
        try await withBridgeHome("pairing-rejected") { home in
            let store = BridgeStore()
            let peer = duringReadback
                ? BridgePeer(reads: [.reading(.app(bridgeStartApp)), .pairingRejected])
                : BridgePeer(launches: [.pairingRejected])
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            await host.waitUntilStopped()

            #expect(await host.completedCleanly)
            #expect(try readFixtureSummary(in: home)["warning"] as? Bool == true)
            #expect(await peer.reads.count == (duringReadback ? 2 : 1))
            #expect(store.isBlocked(bridgeAlpha))
            #expect(await !coordinator.isConnected)
            let warning = try #require(try readUnresolvedWarning(in: home))
            #expect(warning["reason"] as? String == "interrupted")
        }
    }

    @Test(.timeLimit(.minutes(1)), arguments: [
        AdversarialBridgeCase(mode: "adv-jellyfin", violation: .invalidApp),
        AdversarialBridgeCase(mode: "adv-payload", violation: .unexpectedField),
        AdversarialBridgeCase(mode: "adv-stale-gen", violation: .staleGeneration),
        AdversarialBridgeCase(mode: "adv-ttl", violation: .invalidTTL),
        AdversarialBridgeCase(mode: "adv-overflow", violation: .overflow),
        AdversarialBridgeCase(mode: "adv-stale-seq", violation: .staleSequence)
    ])
    func adversarialPipeViolationsFailClosedWithZeroDispatches(
        _ scenario: AdversarialBridgeCase
    ) async throws {
        try await withBridgeHome(scenario.mode) { home in
            let store = BridgeStore()
            let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], launches: [.acceptedByTV])
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            await host.waitUntilStopped()

            #expect(await host.violation == scenario.violation)
            #expect(await !host.completedCleanly)
            #expect(await !coordinator.isConnected)
            #expect(await peer.dispatchedLaunches.isEmpty)
        }
    }

    @Test(.timeLimit(.minutes(1)))
    func missingBaselineAndDuplicateLaunchRefusalsOverRealPipe() async throws {
        try await withBridgeHome("adv-no-baseline") { home in
            let store = BridgeStore()
            let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], launches: [.acceptedByTV])
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            await host.waitUntilStopped()

            #expect(await host.completedCleanly)
            #expect(await host.refusals == [.missingBaseline])
            #expect(await peer.dispatchedLaunches.isEmpty)
        }

        try await withBridgeHome("adv-dup-launch") { home in
            let store = BridgeStore()
            let peer = BridgePeer(reads: [.reading(.app(bridgeStartApp))], launches: [.acceptedByTV, .acceptedByTV])
            let coordinator = try await connectedCoordinator(peer: peer, store: store)
            let recorder = BridgePipeRecorder(try makeFixtureConfiguration(home: home, binding: bridgeAlpha.recoveryBinding))
            let host = NativeBridgeHost(
                coordinator: coordinator, target: bridgeAlpha, registry: bridgeRegistry, generation: 1, channel: recorder
            )
            try await host.start()
            await host.waitUntilStopped()

            #expect(await host.completedCleanly)
            #expect(await host.refusals == [.duplicateLaunch])
            #expect(await peer.dispatchedLaunches.count == 1)
        }
    }
}
/// Opt-in child process configuration for isolated offline fixtures only.
struct NativeBridgeProcessConfiguration: Equatable, Sendable, PrivateValue {
    let node: URL
    let script: URL
    let environment: [String: String]

    init(node: String, script: String, environment: [String: String]) throws {
        let nodeURL = try Self.regularFile(node)
        let scriptURL = try Self.regularFile(script)
        guard FileManager.default.isExecutableFile(atPath: nodeURL.path),
              scriptURL.pathExtension == "mjs" else {
            throw PairingFailure.unavailable
        }
        var sanitized: [String: String] = [:]
        for (key, value) in environment {
            guard !key.isEmpty, key.utf8.count <= 128, !key.utf8.contains(0),
                  !value.isEmpty, value.utf8.count <= 4096, !value.utf8.contains(0) else {
                throw PairingFailure.unavailable
            }
            sanitized[key] = value
        }
        self.node = nodeURL
        self.script = scriptURL
        self.environment = sanitized
    }

    private static func regularFile(_ path: String) throws -> URL {
        guard path.hasPrefix("/"), !path.hasSuffix("/"),
              URL(fileURLWithPath: path).standardizedFileURL.path == path else {
            throw PairingFailure.unavailable
        }
        let resolved = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: resolved.path, isDirectory: &isDirectory),
              !isDirectory.boolValue else {
            throw PairingFailure.unavailable
        }
        return resolved
    }
}

/// Dedicated private-pipe child process wrapper. Never inherits ambient environment variables.
final class NativeBridgeProcess: NativeBridgeChannel, @unchecked Sendable {
    static let grace = Duration.seconds(2)

    private let configuration: NativeBridgeProcessConfiguration
    private let lock = NSLock()
    private var process: Process?
    private var input: FileHandle?
    private var launched = false
    private var cleanExit = false
    var exitedCleanly: Bool { lock.withLock { cleanExit } }

    init(_ configuration: NativeBridgeProcessConfiguration) {
        self.configuration = configuration
    }

    func launch() throws -> AsyncStream<NativeBridgeOutput> {
        try lock.withLock {
            guard !launched else { throw PairingFailure.busy }
            launched = true
            signal(SIGPIPE, SIG_IGN)
            let child = Process()
            child.executableURL = configuration.node
            child.arguments = [configuration.script.path]
            child.environment = configuration.environment
            child.currentDirectoryURL = configuration.script.deletingLastPathComponent()
            let stdinPipe = Pipe()
            let stdoutPipe = Pipe()
            child.standardInput = stdinPipe
            child.standardOutput = stdoutPipe
            child.standardError = FileHandle.nullDevice
            let (stream, continuation) = AsyncStream.makeStream(of: NativeBridgeOutput.self)
            let reader = NativeBridgeLineReader(continuation: continuation)
            stdoutPipe.fileHandleForReading.readabilityHandler = { handle in
                let chunk = handle.availableData
                if !reader.consume(chunk) { handle.readabilityHandler = nil }
            }
            do {
                try child.run()
            } catch {
                stdoutPipe.fileHandleForReading.readabilityHandler = nil
                continuation.finish()
                throw error
            }
            process = child
            input = stdinPipe.fileHandleForWriting
            return stream
        }
    }

    func send(_ line: Data) -> Bool {
        lock.withLock {
            guard let input, process?.isRunning == true else { return false }
            do { try input.write(contentsOf: line); return true }
            catch { return false }
        }
    }

    func close() async {
        let child: Process? = lock.withLock {
            try? input?.close()
            input = nil
            defer { process = nil }
            return process
        }
        guard let child else { return }
        if await exited(child, within: Self.grace) {
            let ok = child.terminationReason == .exit && child.terminationStatus == 0
            lock.withLock { cleanExit = ok }
            return
        }
        child.terminate()
        if await exited(child, within: Self.grace) { return }
        kill(child.processIdentifier, SIGKILL)
        _ = await exited(child, within: Self.grace)
    }

    private func exited(_ child: Process, within limit: Duration) async -> Bool {
        let end = ContinuousClock.now + limit
        while child.isRunning {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return true
    }
}

private final class BridgeEnds: @unchecked Sendable {
    private let lock = NSLock()
    private var ends: [NativeBridgeEnd] = []
    var values: [NativeBridgeEnd] { lock.withLock { ends } }
    func record(_ end: NativeBridgeEnd) { lock.withLock { ends.append(end) } }
}
