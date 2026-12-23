import Foundation
import os
import Testing
@testable import HafaTVHome
import HafaTVOperator
import HafaTVOperatorPairing
@testable import HafaTVPairing

// Synthetic fixtures and injected clocks only. No real waiting, no network sockets, no live TV.
private let testTarget = try! Target(
    stableID: "synthetic-senders-tv",
    model: "V655-G9",
    leafSHA256: Data(repeating: 7, count: 32)
)
private let testLauncher = try! FixedLauncher(host: "launcher.example.test")
private let testLauncherURL = "https://launcher.example.test:8754/"
private let testJellyfinURL = "http://10.0.0.10:8753/web/index.html"
private let testToken = try! PairingToken(bytes: Data("synthetic-senders-token".utf8))
private let testFirmware = "synthetic-fw-s2"
private let testRuntime = try! VizioAppIdentifier(appID: "17", namespace: 4)
private let testHome = try! VizioAppIdentifier(appID: "synthetic-home", namespace: 4, message: "https://home.example.test/")
private let testYouTube = try! VizioAppIdentifier(appID: "synthetic-yt", namespace: 2)
private let testNetflix = try! VizioAppIdentifier(appID: "synthetic-nf", namespace: 3)

private let testRegistry = try! VerifiedNativeAppRegistry(
    target: testTarget,
    firmware: testFirmware,
    runtime: [testRuntime],
    mappings: [
        .youtube: try! VerifiedNativeAppMapping(firmware: testFirmware, launch: testYouTube, readback: [testYouTube]),
        .netflix: try! VerifiedNativeAppMapping(firmware: testFirmware, launch: testNetflix, readback: [testNetflix])
    ],
    recordedHome: testHome
)

private let testContext = FavoriteAppsContext(registry: testRegistry, status: .recorded)
private let testLocation = Location(address: "192.0.2.50", port: 7345)

private enum TestStorageError: Error { case diskFull }

// MARK: - Deterministic Injected Clock

private final class TestClock: @unchecked Sendable {
    private struct Entry {
        let id: UInt64
        let fireAt: ContinuousClock.Instant
        var cancelled: Bool
        let action: @Sendable () async -> Void
    }

    private final class Handle: TurnTimerHandle, @unchecked Sendable {
        private let id: UInt64
        private weak var clock: TestClock?
        init(id: UInt64, clock: TestClock) { self.id = id; self.clock = clock }
        func cancel() { clock?.cancel(id: id) }
    }

    private let lock = NSLock()
    private var current: ContinuousClock.Instant
    private var wall: Date
    private var nextID: UInt64 = 0
    private var entries: [Entry] = []

    init(
        start: ContinuousClock.Instant = ContinuousClock.now,
        wallStart: Date = Date(timeIntervalSince1970: 1_750_000_000)
    ) {
        self.current = start
        self.wall = wallStart
    }

    var now: ContinuousClock.Instant { lock.withLock { current } }
    var wallNow: Date { lock.withLock { wall } }

    func nowClosure() -> @Sendable () -> ContinuousClock.Instant { { [self] in self.now } }
    func wallClosure() -> @Sendable () -> Date { { [self] in self.wallNow } }
    func scheduler() -> TurnTimerScheduler { { [self] delay, action in self.schedule(after: delay, action: action) } }

    /// Sleep that resolves when the manual clock advances past `duration`, or immediately on task cancellation.
    func cancellableSleep(_ duration: Duration) async {
        guard duration > .zero else { await Task.yield(); return }
        if Task.isCancelled { return }
        let state = OSAllocatedUnfairLock<(
            handle: (any TurnTimerHandle)?,
            continuation: CheckedContinuation<Void, Never>?,
            done: Bool
        )>(initialState: (nil, nil, false))

        await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                let alreadyDone: Bool = state.withLock { s in
                    if s.done || Task.isCancelled {
                        s.done = true
                        return true
                    }
                    s.continuation = cont
                    s.handle = self.schedule(after: duration) {
                        let c: CheckedContinuation<Void, Never>? = state.withLock { s in
                            guard !s.done else { return nil }
                            s.done = true
                            s.handle = nil
                            defer { s.continuation = nil }
                            return s.continuation
                        }
                        c?.resume()
                    }
                    return false
                }
                if alreadyDone { cont.resume() }
            }
        } onCancel: {
            let (handle, cont): ((any TurnTimerHandle)?, CheckedContinuation<Void, Never>?) = state.withLock { s in
                guard !s.done else { return (nil, nil) }
                s.done = true
                let h = s.handle
                let c = s.continuation
                s.handle = nil
                s.continuation = nil
                return (h, c)
            }
            handle?.cancel()
            cont?.resume()
        }
    }

    private func schedule(after delay: Duration, action: @escaping @Sendable () async -> Void) -> any TurnTimerHandle {
        let id: UInt64 = lock.withLock {
            nextID += 1
            let id = nextID
            entries.append(Entry(id: id, fireAt: current + delay, cancelled: false, action: action))
            return id
        }
        return Handle(id: id, clock: self)
    }

    private func cancel(id: UInt64) {
        lock.withLock {
            if let index = entries.firstIndex(where: { $0.id == id }) {
                entries[index].cancelled = true
            }
        }
    }

    func advance(by duration: Duration) async {
        let target = lock.withLock { current + duration }
        while true {
            let next: Entry? = lock.withLock {
                entries.removeAll(where: \.cancelled)
                guard let index = entries.indices.min(by: {
                    if entries[$0].fireAt == entries[$1].fireAt { return entries[$0].id < entries[$1].id }
                    return entries[$0].fireAt < entries[$1].fireAt
                }) else { return nil }
                guard entries[index].fireAt <= target else { return nil }
                let due = entries.remove(at: index)
                current = due.fireAt
                return due
            }
            guard let due = next else { break }
            await due.action()
            await drainActors()
        }
        lock.withLock {
            let remaining = current.duration(to: target)
            if remaining > .zero { current = target }
            let seconds = Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
            wall = wall.addingTimeInterval(seconds)
        }
        await drainActors()
    }
}

private func drainActors(_ rounds: Int = 25) async {
    for _ in 0..<rounds { await Task.yield() }
}

private func waitActors(
    maxRounds: Int = 500,
    condition: @Sendable () async -> Bool
) async -> Bool {
    for _ in 0..<maxRounds {
        if await condition() { return true }
        await Task.yield()
    }
    return await condition()
}

private func stepUntil(
    clock: TestClock,
    step: Duration = .milliseconds(50),
    maxSteps: Int = 300,
    condition: @Sendable () async -> Bool
) async -> Bool {
    if await waitActors(maxRounds: 40, condition: condition) { return true }
    for _ in 0..<maxSteps {
        await clock.advance(by: step)
        if await waitActors(maxRounds: 40, condition: condition) { return true }
    }
    return false
}

// MARK: - Fake Storage & Save Probe

private actor TurnSaveProbe {
    enum Mode: Sendable {
        case succeed
        case fail
        case hold
    }

    private(set) var requests: [TurnSaveRequest] = []
    private(set) var savedBytes: Data?
    private var defaultMode: Mode = .succeed
    private var scripted: [Mode] = []
    private var frozen = false
    private var held: [(TurnSaveRequest, CheckedContinuation<Result<Void, Error>, Never>)] = []
    private var holdWaiters: [CheckedContinuation<TurnSaveRequest, Never>] = []
    private var onSaveCompleted: (@Sendable (TurnSaveRequest) async -> Void)?

    init(initialBytes: Data? = nil) { self.savedBytes = initialBytes }

    func setDefault(_ mode: Mode) { defaultMode = mode }
    func script(_ modes: [Mode]) { scripted = modes }
    func freeze() { frozen = true }
    func setOnSaveCompleted(_ hook: (@Sendable (TurnSaveRequest) async -> Void)?) { onSaveCompleted = hook }

    func waitForHeldSave() async -> TurnSaveRequest {
        if let first = held.first { return first.0 }
        return await withCheckedContinuation { holdWaiters.append($0) }
    }

    func releaseHeld(succeeding: Bool) {
        guard !held.isEmpty else { return }
        let (req, cont) = held.removeFirst()
        if succeeding {
            savedBytes = req.payload
            cont.resume(returning: .success(()))
        } else {
            cont.resume(returning: .failure(TestStorageError.diskFull))
        }
    }

    func record(_ request: TurnSaveRequest) async throws {
        if frozen { throw TestStorageError.diskFull }
        requests.append(request)
        let mode = scripted.isEmpty ? defaultMode : scripted.removeFirst()
        switch mode {
        case .succeed:
            savedBytes = request.payload
            if let hook = onSaveCompleted { await hook(request) }
        case .fail:
            throw TestStorageError.diskFull
        case .hold:
            let outcome: Result<Void, Error> = await withCheckedContinuation { cont in
                held.append((request, cont))
                let waiters = holdWaiters
                holdWaiters.removeAll()
                for w in waiters { w.resume(returning: request) }
            }
            try outcome.get()
            if let hook = onSaveCompleted { await hook(request) }
        }
    }

    nonisolated func function() -> TurnSaveFunction {
        { [self] req in try await self.record(req) }
    }
}

// MARK: - Fake TV (Counts Every PUT Sent & Optionally Enforces Strict Single-Exchange Busy)

private enum FakeTVScreen: Sendable, Equatable {
    case off
    case otherInput
    case home
    case bootHome
    case launcher
    case jellyfin
    case web
    case native(NativeApp)
    case incompleteAppReply
    case unavailable
}

private enum FakeTVDispatchBehavior: Sendable {
    case accept(switchTo: FakeTVScreen?)
    case dropAfterPUT
    case failBeforeClaim
    case advanceBeforeClaim(Duration)
}

private actor FakeTV: LaunchTransport {
    nonisolated let leafSHA256 = testTarget.leafSHA256

    private let clock: TestClock
    private let enforceSingleExchange: Bool
    private var exchanging = false
    private(set) var busyErrors = 0
    private(set) var screen: FakeTVScreen
    private(set) var dispatchBehavior: FakeTVDispatchBehavior = .accept(switchTo: nil)
    private(set) var sendCount = 0
    private(set) var sentBodies: [Data] = []
    private(set) var readPaths: [String] = []
    private var appReadCount = 0
    private var beforeReadApp: (@Sendable (Int) async -> FakeTVScreen?)?
    private var beforeDispatch: (@Sendable () async -> Void)?
    private var afterDispatch: (@Sendable () async -> Void)?
    private var scriptedDispatches: [FakeTVDispatchBehavior] = []
    private var holdNextPowerRead = false
    private var powerHoldCont: CheckedContinuation<Void, Never>?
    private var powerHoldWaiter: CheckedContinuation<Void, Never>?

    init(clock: TestClock, screen: FakeTVScreen, enforceSingleExchange: Bool = false) {
        self.clock = clock
        self.screen = screen
        self.enforceSingleExchange = enforceSingleExchange
    }

    func setScreen(_ next: FakeTVScreen) { screen = next }
    func setDispatchBehavior(_ next: FakeTVDispatchBehavior) { dispatchBehavior = next }
    func scriptDispatches(_ list: [FakeTVDispatchBehavior]) { scriptedDispatches = list }
    func setBeforeReadApp(_ hook: (@Sendable (Int) async -> FakeTVScreen?)?) { beforeReadApp = hook }
    func setBeforeDispatch(_ hook: (@Sendable () async -> Void)?) { beforeDispatch = hook }
    func setAfterDispatch(_ hook: (@Sendable () async -> Void)?) { afterDispatch = hook }

    func armPowerReadHold() { holdNextPowerRead = true }
    var isHoldingPowerRead: Bool { powerHoldCont != nil }

    func waitForPowerReadHeld() async {
        if powerHoldCont != nil { return }
        await withCheckedContinuation { powerHoldWaiter = $0 }
    }

    func releasePowerReadHold() {
        let cont = powerHoldCont
        powerHoldCont = nil
        cont?.resume()
    }

    func exchange(_ request: VizioRequest) async throws -> Data {
        if enforceSingleExchange {
            guard !exchanging else {
                busyErrors += 1
                throw PairingFailure.busy
            }
            exchanging = true
        }
        defer { if enforceSingleExchange { exchanging = false } }

        readPaths.append(request.path)
        if request.path == "/state/device/deviceinfo" {
            let body = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-s2","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-senders-tv"}}}}"#
            return Data(body.utf8)
        }
        if request.path == PanelReader.powerPath {
            if holdNextPowerRead {
                holdNextPowerRead = false
                await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                    powerHoldCont = cont
                    let w = powerHoldWaiter
                    powerHoldWaiter = nil
                    w?.resume()
                }
            }
            if screen == .unavailable { throw PairingFailure.unavailable }
            let val = screen == .off ? 0 : 1
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":\#(val)}}"#.utf8)
        }
        if request.path == PanelReader.inputPath {
            if screen == .unavailable { throw PairingFailure.unavailable }
            let val = screen == .otherInput ? "HDMI-1" : "SMARTCAST"
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":"\#(val)"}}"#.utf8)
        }
        if request.path == NativeAppLaunch.currentAppPath {
            appReadCount += 1
            if let hook = beforeReadApp, let override = await hook(appReadCount) {
                screen = override
            }
            return try currentAppResponse()
        }
        throw PairingFailure.unavailable
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        if let hook = beforeDispatch { await hook() }
        let behavior = scriptedDispatches.isEmpty ? dispatchBehavior : scriptedDispatches.removeFirst()
        switch behavior {
        case .failBeforeClaim:
            throw PairingFailure.unavailable
        case .advanceBeforeClaim(let delay):
            await clock.advance(by: delay)
            guard window.claim() else { throw PairingFailure.unavailable }
            sendCount += 1
            if let body = request.body { sentBodies.append(body) }
            if let hook = afterDispatch { await hook() }
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
        case .dropAfterPUT:
            guard window.claim() else { throw PairingFailure.unavailable }
            sendCount += 1
            if let body = request.body { sentBodies.append(body) }
            if let hook = afterDispatch { await hook() }
            throw DispatchUncertain()
        case .accept(let nextScreen):
            guard window.claim() else { throw PairingFailure.unavailable }
            sendCount += 1
            if let body = request.body { sentBodies.append(body) }
            if let nextScreen { screen = nextScreen }
            if let hook = afterDispatch { await hook() }
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
        }
    }

    func close() {}

    private func currentAppResponse() throws -> Data {
        switch screen {
        case .unavailable:
            throw PairingFailure.unavailable
        case .off, .otherInput:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{}}}"#.utf8)
        case .home:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"https://home.example.test/"}}}"#.utf8)
        case .bootHome:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"{\"app\":\"home\",\"bundle\":\"bundles/home\"}"}}}"#.utf8)
        case .launcher:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"https://launcher.example.test:8754/"}}}"#.utf8)
        case .jellyfin:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"http://10.0.0.10:8753/web/index.html"}}}"#.utf8)
        case .web:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":""}}}"#.utf8)
        case .native(let app):
            let id = app == .youtube ? testYouTube : testNetflix
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"\#(id.appID)","NAME_SPACE":\#(id.namespace),"MESSAGE":""}}}"#.utf8)
        case .incompleteAppReply:
            // Both ITEM and ITEMS present -> odd/incomplete reply with identity == .none.
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"https://home.example.test/"}},"ITEMS":[{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4}}]}"#.utf8)
        }
    }
}

// MARK: - In-Memory Pairing Store & Fake Child Host

private final class TestPairingStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: Entry] = [:]

    init() {
        let record = Record(
            account: testTarget.account,
            model: testTarget.model,
            leafSHA256: testTarget.leafSHA256,
            clientID: UUID(),
            token: testToken.bytes
        )
        entries[testTarget.account] = .credential(record)
    }

    func read(_ account: String) throws -> Entry? { lock.withLock { entries[account] } }
    func insert(_ record: Record) throws { lock.withLock { entries[record.account] = .credential(record) } }
    func replace(_ account: String, with entry: Entry) throws { lock.withLock { entries[account] = entry } }
    func delete(_ account: String) throws { lock.withLock { entries[account] = nil } }
}

private final class FakeNativeChannel: NativeBridgeChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<NativeBridgeOutput>.Continuation?
    private var sentLines: [Data] = []
    private var isClosed = false

    var exitedCleanly: Bool { lock.withLock { isClosed } }

    func launch() throws -> AsyncStream<NativeBridgeOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: NativeBridgeOutput.self)
        lock.withLock { continuation = cont }
        return stream
    }

    func send(_ line: Data) -> Bool {
        lock.withLock {
            guard !isClosed else { return false }
            sentLines.append(line)
            return true
        }
    }

    func sendChildJSON(_ text: String) {
        let cont = lock.withLock { continuation }
        cont?.yield(.line(Data(text.utf8)))
    }

    func close() async {
        let cont: AsyncStream<NativeBridgeOutput>.Continuation? = lock.withLock {
            isClosed = true
            defer { continuation = nil }
            return continuation
        }
        cont?.finish()
    }

    func decodedSent() -> [[String: Any]] {
        lock.withLock { sentLines }.compactMap { data in
            let trimmed = data.last == 0x0a ? Data(data.dropLast()) : data
            return try? JSONSerialization.jsonObject(with: trimmed) as? [String: Any]
        }
    }
}

/// Fake operator child paired with a REAL `NativeBridgeHost` so both Daemon automatic sends
/// and tile bridge sends share the exact same `TurnGate`, `PairingCoordinator`, and `FakeTV`.
private final class FakeDaemonHost: DaemonHostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var opCont: AsyncStream<HostOutput>.Continuation?
    private var revision = 0
    private var receivedActions: [String] = []
    private let clock: TestClock
    private var autoActivateOnLaunchAccepted: Bool
    private var onStartOrRelaunch: (@Sendable () -> Void)?
    let nativeChannel = FakeNativeChannel()
    let nativeBridge: NativeBridgeHost
    private var nextSeq = 0

    init(
        coordinator: PairingCoordinator,
        tileReader: SerialPanelReader,
        gate: TurnGate,
        clock: TestClock,
        autoActivateOnLaunchAccepted: Bool = true,
        onStartOrRelaunch: (@Sendable () -> Void)? = nil
    ) {
        self.clock = clock
        self.autoActivateOnLaunchAccepted = autoActivateOnLaunchAccepted
        self.onStartOrRelaunch = onStartOrRelaunch
        let readTile: @Sendable () async -> TileAppRead = {
            do {
                return .observation(try await tileReader.readCurrentAppObserved())
            } catch PairingFailure.pairingRejected {
                return .pairingRejected
            } catch let failure as PairingFailure {
                return .failed(failure)
            } catch {
                return .failed(.unavailable)
            }
        }
        self.nativeBridge = NativeBridgeHost(
            coordinator: coordinator,
            target: testTarget,
            registry: testRegistry,
            generation: 1,
            channel: nativeChannel,
            turnGate: gate,
            expectedLauncher: testLauncherURL,
            tileAppReader: readTile,
            now: clock.nowClosure(),
            schedule: clock.scheduler()
        )
    }

    var actions: [String] { lock.withLock { receivedActions } }

    func isReady() async -> Bool {
        await nativeBridge.state == .running
    }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: HostOutput.self)
        lock.withLock { opCont = cont }
        Task { [nativeBridge] in
            try? await nativeBridge.start()
            self.emit(#"{"revision":1,"state":"idle"}"#)
        }
        return stream
    }

    func emitState(_ state: String, extra: String = "") {
        let rev: Int = lock.withLock {
            revision += 1
            return revision
        }
        emit("{\"revision\":\(rev),\"state\":\"\(state)\"\(extra)}")
    }

    private func emit(_ json: String) {
        let cont = lock.withLock { () -> AsyncStream<HostOutput>.Continuation? in
            if revision == 0 { revision = 1 }
            return opCont
        }
        cont?.yield(.line(Data(json.utf8)))
    }

    func send(_ line: Data) -> Bool {
        guard let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let action = obj["action"] as? String else { return false }
        lock.withLock { receivedActions.append(action) }
        switch action {
        case "start", "relaunch":
            onStartOrRelaunch?()
            emitState("launchPending")
        case "launchAccepted":
            emitState("waiting")
            if autoActivateOnLaunchAccepted {
                _ = clock.scheduler()(.milliseconds(10)) { [weak self] in
                    self?.emitState("comparing", extra: ",\"comparison\":\"abcdef012345\"")
                }
            } else {
                // Mirror the real Node child's 10 s in-memory recovery warning when TV never loads.
                _ = clock.scheduler()(.seconds(10)) { [weak self] in
                    self?.emitState("warning", extra: ",\"set\":\"this\"")
                }
            }
        case "match":
            emitState("active")
        case "launchNotSent":
            emitState("ended")
        case "acknowledge":
            emitState("acknowledged")
        case "stop":
            emitState("ended")
        default:
            break
        }
        return true
    }

    func close() async {
        await nativeBridge.stop()
        await nativeBridge.waitUntilStopped()
        let cont: AsyncStream<HostOutput>.Continuation? = lock.withLock {
            defer { opCont = nil }
            return opCont
        }
        cont?.finish()
    }

    func observeTileProof(_ observation: PanelObservation, jellyfin: String) async {
        await nativeBridge.observeTileProof(observation, jellyfin: jellyfin)
    }

    func sendTileCurrent(attempt: String, ttlMs: Int = 10_000) -> Int {
        let seq: Int = lock.withLock { nextSeq += 1; return nextSeq }
        nativeChannel.sendChildJSON(
            #"{"op":"current","seq":\#(seq),"generation":1,"attempt":"\#(attempt)","ttlMs":\#(ttlMs)}"#
        )
        return seq
    }

    func sendTileLaunch(attempt: String, app: NativeApp, ttlMs: Int = 10_000) -> Int {
        let seq: Int = lock.withLock { nextSeq += 1; return nextSeq }
        nativeChannel.sendChildJSON(
            #"{"op":"launch","seq":\#(seq),"generation":1,"attempt":"\#(attempt)","app":"\#(app.rawValue)","ttlMs":\#(ttlMs)}"#
        )
        return seq
    }

    func tileReply(seq: Int) -> [String: Any]? {
        nativeChannel.decodedSent().first { ($0["seq"] as? Int) == seq }
    }
}

// MARK: - Test Harness Builder

private final class HarnessState: @unchecked Sendable {
    private let lock = NSLock()
    var paused = false
    var hosts: [FakeDaemonHost] = []
    var connections = 0
    var autoActivateOnLaunchAccepted = true
    var sharePanelReader = false
    var onStartOrRelaunch: (@Sendable () -> Void)?

    var latestHost: FakeDaemonHost? { lock.withLock { hosts.last } }
    var connectionCount: Int { lock.withLock { connections } }
    var isPaused: Bool {
        get { lock.withLock { paused } }
        set { lock.withLock { paused = newValue } }
    }

    func addHost(_ host: FakeDaemonHost) { lock.withLock { hosts.append(host) } }
    func bumpConnections() { lock.withLock { connections += 1 } }
}

private func makeDaemon(
    tv: FakeTV,
    clock: TestClock,
    probe: TurnSaveProbe,
    state: HarnessState = HarnessState(),
    load: @escaping TurnLoadFunction = { nil }
) async -> (Daemon, TurnGate, HarnessState) {
    let gate = TurnGate(
        load: load,
        now: clock.nowClosure(),
        wallNow: clock.wallClosure(),
        schedule: clock.scheduler(),
        save: probe.function()
    )
    let runtime = DaemonRuntime(
        now: clock.nowClosure(),
        wallNow: clock.wallClosure(),
        schedule: clock.scheduler(),
        sleep: { [clock] d in await clock.cancellableSleep(d) },
        connect: { gate in
            state.bumpConnections()
            let store = TestPairingStore()
            let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
            let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
            try await coordinator.resume(selected: testTarget, peer: channel)
            let reader = PanelReader(token: testToken, now: clock.nowClosure()) { tv }
            let tileReader = state.sharePanelReader ? nil : PanelReader(token: testToken, now: clock.nowClosure()) { tv }
            return Connection(
                location: testLocation,
                context: testContext,
                home: testHome,
                coordinator: coordinator,
                reader: reader,
                tileReader: tileReader
            )
        },
        makeHost: { connection, pollReader, gate in
            let tileReader = connection.tileReader.map(SerialPanelReader.init) ?? pollReader
            let host = FakeDaemonHost(
                coordinator: connection.coordinator,
                tileReader: tileReader,
                gate: gate,
                clock: clock,
                autoActivateOnLaunchAccepted: state.autoActivateOnLaunchAccepted,
                onStartOrRelaunch: state.onStartOrRelaunch
            )
            state.addHost(host)
            return host
        },
        isPaused: { _ in state.isPaused },
        publishStatus: { _ in },
        clearNowStatus: {},
        launcherURL: testLauncherURL,
        jellyfinURL: testJellyfinURL,
        reconfirmDevice: {}
    )
    let daemon = await MainActor.run { Daemon(gate: gate, runtime: runtime) }
    return (daemon, gate, state)
}

private func waitForReadyHost(clock: TestClock, state: HarnessState) async throws -> FakeDaemonHost {
    let ready = await stepUntil(clock: clock, step: .milliseconds(25), maxSteps: 100) {
        guard let host = state.latestHost else { return false }
        return await host.isReady()
    }
    #expect(ready)
    return try #require(state.latestHost)
}

// MARK: - Slice 2 Negative & Integration Tests

@Suite(.timeLimit(.minutes(1)))
struct SendersTurnGateTests {

    // 1. Standalone pass without TurnGate is refused by daemon's gated coordinator.
    @Test
    func daemonGatedCoordinatorRefusesEverySendWithoutGatePass() async throws {
        let clock = TestClock()
        let tv = FakeTV(clock: clock, screen: .home)
        let probe = TurnSaveProbe()
        let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
        let store = TestPairingStore()
        let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
        let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
        try await coordinator.resume(selected: testTarget, peer: channel)

        let unverifiedPass = LaunchWindow(deadline: ContinuousClock.now + .seconds(10))
        #expect(await coordinator.openLauncher(on: testTarget, window: unverifiedPass) == .notSent(.unavailable))
        #expect(await coordinator.openRecordedHome(on: testTarget, window: unverifiedPass) == .notSent(.unavailable))
        #expect(await coordinator.launchNativeApp(.youtube, on: testTarget, firmware: testFirmware, window: unverifiedPass) == .notSent(.unavailable))
        #expect(await tv.sendCount == 0)

        await coordinator.stop()
        await gate.shutdown()
    }

    // 2. Automatic return: full last look, sends once with pass, confirms on active,
    //    refusal waits 5 s without spending a try, and tries count only when sent.
    @Test
    func automaticReturnRefusalWaits5sWithoutSpendingTryAndCountsWhenSent() async throws {
        // Case A: Screen leaves Home (Netflix) right before last look -> refused, 0 sends, 0 tries spent.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            // Poll 1 (0 s) and Poll 2 (0.5 s dwell) see Home; Read 3 is the last look -> switches to Netflix!
            await tv.setBeforeReadApp { count in count == 3 ? .native(.netflix) : nil }
            let probe = TurnSaveProbe()
            let state = HarnessState()

            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                let outcome = await gate.snapshot().lastTurn?.outcome
                return outcome == .notSent && state.latestHost?.actions.contains("launchNotSent") == true
            })
            #expect(await tv.sendCount == 0)
            #expect(await gate.snapshot().spentAutomaticTries == 0)
            #expect(state.latestHost?.actions.contains("launchNotSent") == true)
            runTask.cancel()
            await runTask.value
        }

        // Case B: Incomplete reply at last look refuses without resetting cooldown -> must wait 5 s!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            // Read 3 (last look) returns incomplete reply, Read 4+ restores Home!
            await tv.setBeforeReadApp { count in
                if count == 3 { return .incompleteAppReply }
                if count == 4 { return .home }
                return nil
            }
            let probe = TurnSaveProbe()
            let state = HarnessState()

            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                await gate.snapshot().lastTurn?.outcome == .notSent
            })
            #expect(await tv.sendCount == 0)
            #expect(await gate.snapshot().spentAutomaticTries == 0)

            // For the next 4.5 s the 5 s cooldown blocks any send even while TV is on Home.
            for _ in 0..<8 {
                await clock.advance(by: .milliseconds(500))
            }
            #expect(await tv.sendCount == 0)

            // Past 5 s cooldown: automatic return succeeds on attempt 1 and confirms opened on active!
            #expect(await stepUntil(clock: clock) {
                let snap = await gate.snapshot()
                return snap.lastTurn?.outcome == .opened && snap.spentAutomaticTries == 0
            })
            #expect(await tv.sendCount == 1)
            #expect(await gate.snapshot().spentAutomaticTries == 0)
            runTask.cancel()
            await runTask.value
        }
    }

    // 3. Power-on reopening uses TurnGate, confirms on .home, hands off to automatic return,
    //    and never uses up one of the three automatic returns.
    @Test
    func powerOnReopenUsesGateConfirmsOnHomeAndNeverSpendsAutomaticTries() async throws {
        // Part A: Normal power-on reopen -> confirms on .home -> automatic return opens Hafa TV.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .bootHome)
            await tv.scriptDispatches([
                .accept(switchTo: .home),      // powerOnReopen transitions bootHome -> home
                .accept(switchTo: .launcher)   // automaticReturn transitions home -> launcher
            ])
            let probe = TurnSaveProbe()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                let sends = await tv.sendCount
                let snap = await gate.snapshot()
                return sends == 2 && snap.activeTurn == nil &&
                    snap.lastTurn?.kind == .automaticReturn(attempt: 1) &&
                    snap.lastTurn?.outcome == .opened
            })
            await gate.flushWrites()
            let requests = await probe.requests
            let decoded = requests.compactMap { TurnFile.decoded(from: $0.payload)?.turn }
            #expect(decoded.contains { $0.kind == .powerOnReopen && $0.step == .closed && $0.outcome == .opened })
            #expect(decoded.contains { $0.kind == .automaticReturn(attempt: 1) && $0.step == .closed && $0.outcome == .opened })
            runTask.cancel()
            await runTask.value
        }

        // Part B: Three unconfirmed power-on reopenings spend ZERO automatic return tries,
        //         so when Home appears all 3 automatic return tries still execute!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .bootHome)
            // Stay on bootHome for 3 unconfirmed power-on reopenings, then stay on Home for 3 unconfirmed auto returns.
            await tv.setDispatchBehavior(.accept(switchTo: nil))
            let probe = TurnSaveProbe()
            let state = HarnessState()
            state.autoActivateOnLaunchAccepted = false
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            // Let all 3 power-on reopenings run and time out unconfirmed (each takes 10 s).
            #expect(await stepUntil(clock: clock, step: .milliseconds(250), maxSteps: 200) {
                let sends = await tv.sendCount
                let active = await gate.snapshot().activeTurn
                return sends == 3 && active == nil
            })
            #expect(await gate.snapshot().spentAutomaticTries == 0)

            // Now TV enters .home: all 3 automatic returns (attempts 1, 2, 3) must still run, then stop at 3!
            await tv.setScreen(.home)
            #expect(await stepUntil(clock: clock, step: .milliseconds(250), maxSteps: 250) {
                let sends = await tv.sendCount
                let spent = await gate.snapshot().spentAutomaticTries
                let active = await gate.snapshot().activeTurn
                return sends == 6 && spent == 3 && active == nil
            })
            await clock.advance(by: .seconds(15))
            #expect(await tv.sendCount == 6) // 4th automatic return refused
            runTask.cancel()
            await runTask.value
        }
    }

    // 4. Paused TV with an automatic turn about to start (both automatic return and power-on reopen) sends nothing.
    @Test
    func pausedTVWithAutomaticTurnAboutToStartSendsNothing() async throws {
        // Case A: Pause written after automaticReturn took turn & saved sending, before last look.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            let probe = TurnSaveProbe()
            let state = HarnessState()
            state.onStartOrRelaunch = { state.isPaused = true }

            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                let outcome = await gate.snapshot().lastTurn?.outcome
                return outcome == .notSent && state.latestHost?.actions.contains("launchNotSent") == true
            })
            #expect(await tv.sendCount == 0)
            #expect(await gate.snapshot().spentAutomaticTries == 0)
            #expect(state.latestHost?.actions.contains("launchNotSent") == true)
            runTask.cancel()
            await runTask.value
        }

        // Case B: Pause written while powerOnReopen is saving Turn.json (before last look).
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .bootHome)
            let probe = TurnSaveProbe()
            let state = HarnessState()
            await probe.setOnSaveCompleted { req in
                if let file = TurnFile.decoded(from: req.payload),
                   file.turn?.kind == .powerOnReopen, file.turn?.step == .sending {
                    state.isPaused = true
                }
            }

            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                await gate.snapshot().lastTurn?.outcome == .notSent
            })
            #expect(await tv.sendCount == 0)
            runTask.cancel()
            await runTask.value
        }
    }

    // 5. TV dropping connection after PUT: holds TurnGate across reconnects for full 10 s, never retries!
    @Test
    func tvDroppingConnectionAfterPUTHoldsGateAcrossReconnectForAutoAndTile() async throws {
        // Case A: Automatic return PUT accepted on wire then TV drops connection (.uncertain).
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.scriptDispatches([.dropAfterPUT, .accept(switchTo: .launcher)])
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                let sends = await tv.sendCount
                return sends == 1 && state.connectionCount >= 2
            })
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
            #expect(await gate.snapshot().spentAutomaticTries == 1)

            // Even after reconnecting with TV still on Home, gate stays shut for the 10 s confirmation window!
            for _ in 0..<15 {
                await clock.advance(by: .milliseconds(500))
            }
            #expect(await tv.sendCount == 1)

            // Once 10 s confirmation expires, attempt 2 runs and succeeds!
            #expect(await stepUntil(clock: clock) {
                let sends = await tv.sendCount
                let snap = await gate.snapshot()
                return sends == 2 && snap.activeTurn == nil &&
                    snap.lastTurn?.kind == .automaticReturn(attempt: 2) &&
                    snap.lastTurn?.outcome == .opened
            })
            runTask.cancel()
            await runTask.value
        }

        // Case B: Native app tile PUT drops connection -> bridge ends, daemon reconnects,
        //         TurnGate STILL holds for 10 s so automatic return on Home cannot race!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            await tv.scriptDispatches([.dropAfterPUT, .accept(switchTo: .launcher)])
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            let host = try await waitForReadyHost(clock: clock, state: state)
            let seq1 = host.sendTileCurrent(attempt: "tile-drop-1")
            #expect(await waitActors { host.tileReply(seq: seq1)?["status"] as? String == "app" })

            let seq2 = host.sendTileLaunch(attempt: "tile-drop-1", app: .youtube)
            #expect(await waitActors {
                let sends = await tv.sendCount
                return sends == 1 && host.tileReply(seq: seq2)?["status"] as? String == "uncertain"
            })
            // User presses Home immediately while TV dropped connection; Daemon reconnects.
            await tv.setScreen(.home)
            #expect(await stepUntil(clock: clock) { state.connectionCount >= 2 })
            // Still within 10 s confirmation window: automatic return MUST NOT send!
            for _ in 0..<12 {
                await clock.advance(by: .milliseconds(500))
            }
            #expect(await tv.sendCount == 1)
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))

            // After 10 s expires, tile closes unconfirmed and automatic return sends once!
            #expect(await stepUntil(clock: clock) {
                let sends = await tv.sendCount
                let snap = await gate.snapshot()
                return sends == 2 && snap.activeTurn == nil &&
                    snap.lastTurn?.kind == .automaticReturn(attempt: 1) &&
                    snap.lastTurn?.outcome == .opened
            })
            runTask.cancel()
            await runTask.value
        }
    }

    // 6. Tiles do not call markExternalSend at reading request (so app tile pass works);
    //    markExternalSend runs only after 1 s with no send request for the remainder of 13 s,
    //    and a child lost before 1 s must not refuse (still holds remainder of 13 s).
    //    Exact Jellyfin URL confirms early; generic .web does not.
    @Test
    func jellyfinTileHolds13sEvenIfChildDiesBefore1sAndDoesNotBlockAppTilePass() async throws {
        // Case A: At t < 1 s after currentResult(.app), step is STILL .sending(saved: true) (not externalSent),
        //         so an app tile pass succeeds.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            let host = try await waitForReadyHost(clock: clock, state: state)
            let s1 = host.sendTileCurrent(attempt: "app-within-1s")
            #expect(await waitActors { host.tileReply(seq: s1)?["status"] as? String == "app" })
            // Gate must NOT have called markExternalSend yet!
            #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))

            await clock.advance(by: .milliseconds(500))
            #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))

            let s2 = host.sendTileLaunch(attempt: "app-within-1s", app: .youtube)
            #expect(await waitActors { host.tileReply(seq: s2)?["status"] as? String == "accepted" })
            #expect(await tv.sendCount == 1)
            runTask.cancel()
            await runTask.value
        }

        // Case B: Child asks for current, never sends launch (Jellyfin path) -> markExternalSend fires
        //         at 1 s with 12 s left (total 13 s from request), blocking automatic return until 13 s.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            let host = try await waitForReadyHost(clock: clock, state: state)
            let seq = host.sendTileCurrent(attempt: "jf-silent-1")
            #expect(await waitActors { host.tileReply(seq: seq)?["status"] as? String == "app" })
            #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))

            // Generic .web must NOT close the turn early.
            await tv.setScreen(.web)
            await clock.advance(by: .milliseconds(1_100))
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))

            // Even if TV goes to Home, gate stays held until 13 s from request!
            await tv.setScreen(.home)
            await clock.advance(by: .milliseconds(11_500)) // total ~12.6 s < 13 s
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
            #expect(await tv.sendCount == 0)

            // Past 13 s: turn closes as unconfirmed and automatic return can proceed.
            await clock.advance(by: .milliseconds(600)) // total ~13.2 s > 13 s
            let snap = await gate.snapshot()
            let sends = await tv.sendCount
            #expect(snap.lastTurn?.outcome == .unconfirmed || sends == 1)
            runTask.cancel()
            await runTask.value
        }

        // Case B2: Late app-tile launch past 1 s (after markExternalSend fired) proves no page move
        //          happened -> calls externalNotReleased and frees the gate immediately as notSent!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            let host = try await waitForReadyHost(clock: clock, state: state)
            let seq = host.sendTileCurrent(attempt: "late-app-tile")
            #expect(await waitActors { host.tileReply(seq: seq)?["status"] as? String == "app" })
            await clock.advance(by: .milliseconds(1_100))
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))

            // Late launch proves it was an app tile (never navigated) -> closes notSent immediately.
            let lateSeq = host.sendTileLaunch(attempt: "late-app-tile", app: .youtube)
            #expect(await waitActors { host.tileReply(seq: lateSeq)?["status"] as? String == "notSent" })
            #expect(await tv.sendCount == 0)
            let snap = await gate.snapshot()
            #expect(snap.activeTurn == nil)
            #expect(snap.lastTurn?.outcome == .notSent)
            #expect(snap.lastTurn?.reason == .timedOut)

            // Gate is free right away without waiting 12 more seconds: a fresh tile succeeds!
            let nextCur = host.sendTileCurrent(attempt: "fresh-app-tile")
            #expect(await waitActors { host.tileReply(seq: nextCur)?["status"] as? String == "app" })
            let nextLaunch = host.sendTileLaunch(attempt: "fresh-app-tile", app: .youtube)
            #expect(await waitActors { host.tileReply(seq: nextLaunch)?["status"] as? String == "accepted" })
            #expect(await tv.sendCount == 1)
            runTask.cancel()
            await runTask.value
        }

        // Case C: Child dies at t = 0.2 s (BEFORE 1 s!) after receiving currentResult(.app)
        //         -> MUST NOT refuse; holds remainder of 13 s!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            let host = try await waitForReadyHost(clock: clock, state: state)
            let seq = host.sendTileCurrent(attempt: "jf-dead-before-1s")
            #expect(await waitActors { host.tileReply(seq: seq)?["status"] as? String == "app" })
            await clock.advance(by: .milliseconds(200))
            #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))

            // Kill child while still inside the 1 s window!
            await host.close()
            let snapAfterDeath = await gate.snapshot()
            #expect(snapAfterDeath.activeTurn?.step == .sent(answered: true))
            #expect(snapAfterDeath.lastTurn == nil) // NOT refused!

            await tv.setScreen(.home)
            await clock.advance(by: .seconds(12)) // total 12.2 s < 13 s
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
            #expect(await tv.sendCount == 0)

            // Past 13 s: gate opens and automatic return sends once!
            #expect(await stepUntil(clock: clock) { await tv.sendCount == 1 })
            runTask.cancel()
            await runTask.value
        }

        // Case D: Exact Jellyfin URL observed -> confirms opened immediately without waiting 13 s!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            let host = try await waitForReadyHost(clock: clock, state: state)
            let seq = host.sendTileCurrent(attempt: "jf-proof")
            #expect(await waitActors { host.tileReply(seq: seq)?["status"] as? String == "app" })

            await tv.setScreen(.jellyfin)
            #expect(await stepUntil(clock: clock, maxSteps: 60) {
                let snap = await gate.snapshot()
                return snap.activeTurn == nil && snap.lastTurn?.outcome == .opened
            })
            #expect(await tv.sendCount == 0)
            runTask.cancel()
            await runTask.value
        }
    }

    // 7. NativeBridge stamps reading arrival time before the read starts, not after.
    @Test
    func nativeBridgeStampsReadingArrivalTimeBeforeReadStarts() async throws {
        let clock = TestClock()
        let tv = FakeTV(clock: clock, screen: .launcher)
        await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
        let probe = TurnSaveProbe()
        let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
        let store = TestPairingStore()
        let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
        let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
        try await coordinator.resume(selected: testTarget, peer: channel)

        let nativeCh = FakeNativeChannel()
        let readDelay = OSAllocatedUnfairLock<Duration>(initialState: .milliseconds(600))
        let bridge = NativeBridgeHost(
            coordinator: coordinator,
            target: testTarget,
            registry: testRegistry,
            generation: 1,
            channel: nativeCh,
            turnGate: gate,
            expectedLauncher: testLauncherURL,
            tileAppReader: {
                // Simulate a 600 ms slow TV read; obs.arrivedAt is stamped AFTER the read,
                // whereas NativeBridge must stamp readingArrivedAt BEFORE this closure starts!
                let d = readDelay.withLock { $0 }
                await clock.advance(by: d)
                let id = try! VizioAppIdentifier(appID: "17", namespace: 4, message: testLauncherURL)
                let obs = PanelObservation(reading: .smartCast(.app(id)),
                                           identity: ReadingIdentity(sha256: "synthetic-hafa-id"),
                                           arrivedAt: clock.now)
                return .observation(obs)
            },
            now: clock.nowClosure(),
            schedule: clock.scheduler()
        )
        try await bridge.start()

        // Attempt 1: read starts at t=0, takes 600 ms (ends at t=0.6 s).
        // Wait 500 ms (t=1.1 s: only 0.5 s after read finished, but 1.1 s after read STARTED!) -> MUST refuse!
        nativeCh.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"slow-1","ttlMs":10000}"#)
        #expect(await waitActors { nativeCh.decodedSent().contains { ($0["seq"] as? Int) == 1 && ($0["status"] as? String) == "app" } })
        await clock.advance(by: .milliseconds(500)) // t = 1.1 s (> 1.0 s from t = 0.0 s)
        nativeCh.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"slow-1","app":"YouTube","ttlMs":10000}"#)
        #expect(await waitActors { nativeCh.decodedSent().contains { ($0["seq"] as? Int) == 2 && ($0["status"] as? String) == "notSent" } })
        #expect(await tv.sendCount == 0)

        // Late app-tile launch calls externalNotReleased, so the gate closes notSent immediately.
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)

        // Attempt 2: read starts now, takes 600 ms.
        // Launch arrives 300 ms later (0.9 s after read STARTED!) -> MUST succeed!
        nativeCh.sendChildJSON(#"{"op":"current","seq":3,"generation":1,"attempt":"slow-2","ttlMs":10000}"#)
        #expect(await waitActors { nativeCh.decodedSent().contains { ($0["seq"] as? Int) == 3 && ($0["status"] as? String) == "app" } })
        await clock.advance(by: .milliseconds(300)) // 0.9 s since read started
        nativeCh.sendChildJSON(#"{"op":"launch","seq":4,"generation":1,"attempt":"slow-2","app":"YouTube","ttlMs":10000}"#)
        #expect(await waitActors { nativeCh.decodedSent().contains { ($0["seq"] as? Int) == 4 && ($0["status"] as? String) == "accepted" } })
        #expect(await tv.sendCount == 1)

        await bridge.stop()
        await coordinator.stop()
        await gate.shutdown()
    }

    // 8. Tile during an active daemon poll cannot throw .busy or restart the TV session,
    //    even when sharing one PanelReader backed by a strict single-exchange transport.
    @Test
    func tileDuringDaemonPollNeverThrowsBusyOrRestartsSession() async throws {
        let clock = TestClock()
        let tv = FakeTV(clock: clock, screen: .launcher, enforceSingleExchange: true)
        await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
        let probe = TurnSaveProbe()
        let state = HarnessState()
        state.sharePanelReader = true // Force poll and tile to share ONE PanelReader!

        let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
        let runTask = Task { await daemon.run() }
        defer { runTask.cancel() }

        let host = try await waitForReadyHost(clock: clock, state: state)
        #expect(state.connectionCount == 1)

        // Hold the next daemon poll inside /state/device/power_mode.
        await tv.armPowerReadHold()
        let entered = await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 60) {
            await tv.isHoldingPowerRead
        }
        #expect(entered)

        // While daemon poll is STILL suspended inside power_mode, trigger a tile current!
        let tileSeq = host.sendTileCurrent(attempt: "tile-during-poll")
        await drainActors(30)

        // Release the held poll -> both poll and tile complete cleanly with ZERO busy errors and ZERO reconnects!
        await tv.releasePowerReadHold()
        #expect(await waitActors { host.tileReply(seq: tileSeq)?["status"] as? String == "app" })
        #expect(await tv.busyErrors == 0)
        #expect(state.connectionCount == 1)

        let launchSeq = host.sendTileLaunch(attempt: "tile-during-poll", app: .youtube)
        #expect(await waitActors { host.tileReply(seq: launchSeq)?["status"] as? String == "accepted" })
        #expect(await tv.sendCount == 1)
        #expect(await tv.busyErrors == 0)
        #expect(state.connectionCount == 1)
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))

        runTask.cancel()
        await runTask.value
    }

    // 9. Home pressed at each step for tiles (before last look, before claim, after send).
    @Test
    func homePressedAtEachTileStepPreventsWrongSendAndRecoversCleanly() async throws {
        let clock = TestClock()
        let tv = FakeTV(clock: clock, screen: .home)
        let probe = TurnSaveProbe()
        let state = HarnessState()
        state.isPaused = true // hold automatic return during sub-checks A & B
        let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
        let runTask = Task { await daemon.run() }
        defer { runTask.cancel() }

        let host = try await waitForReadyHost(clock: clock, state: state)

        // Step A: Home pressed BEFORE tile's last look -> current fails, turn refused, 0 sends.
        let s1 = host.sendTileCurrent(attempt: "home-before-look")
        #expect(await waitActors { host.tileReply(seq: s1)?["status"] as? String == "failed" })
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
        #expect(await tv.sendCount == 0)

        // Also Jellyfin URL (not Hafa TV URL) in runtime slot must fail tile's last look!
        await tv.setScreen(.jellyfin)
        let s1b = host.sendTileCurrent(attempt: "jellyfin-not-hafa")
        #expect(await waitActors { host.tileReply(seq: s1b)?["status"] as? String == "failed" })
        #expect(await tv.sendCount == 0)

        // Step B: Claim delayed past 1 s (1.1 s) -> LaunchWindow rejects, 0 sends, turn closes notSent.
        await tv.setScreen(.launcher)
        await tv.setDispatchBehavior(.advanceBeforeClaim(.milliseconds(1100)))
        let s2 = host.sendTileCurrent(attempt: "late-claim")
        #expect(await waitActors { host.tileReply(seq: s2)?["status"] as? String == "app" })
        let s2Launch = host.sendTileLaunch(attempt: "late-claim", app: .youtube)
        #expect(await waitActors { host.tileReply(seq: s2Launch)?["status"] as? String == "notSent" })
        #expect(await tv.sendCount == 0)
        #expect(await gate.snapshot().activeTurn == nil)

        // Step C: Home pressed AFTER send -> never confirms YouTube, closes unconfirmed at 10 s,
        //         then automatic return brings Hafa TV back!
        await tv.setDispatchBehavior(.accept(switchTo: .home))
        let s3 = host.sendTileCurrent(attempt: "home-after-send")
        #expect(await waitActors { host.tileReply(seq: s3)?["status"] as? String == "app" })
        let s3Launch = host.sendTileLaunch(attempt: "home-after-send", app: .youtube)
        #expect(await waitActors { host.tileReply(seq: s3Launch)?["status"] as? String == "accepted" })
        #expect(await tv.sendCount == 1)

        // Unpause automatic return while TV is on Home; during the 10 s tile window, auto return MUST wait!
        state.isPaused = false
        await tv.setDispatchBehavior(.accept(switchTo: .launcher))
        await clock.advance(by: .seconds(9))
        #expect(await tv.sendCount == 1)
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))

        // Past 10 s: tile closes unconfirmed, automatic return takes its turn and opens Hafa TV!
        #expect(await stepUntil(clock: clock) {
            let sends = await tv.sendCount
            let outcome = await gate.snapshot().lastTurn?.outcome
            return sends == 2 && outcome == .opened
        })
        runTask.cancel()
        await runTask.value
    }

    // 10. Every pair of senders at the same moment grants at most one turn.
    @Test
    func everyPairOfSendersAtTheSameMomentGrantsExactlyOne() async throws {
        let clock = TestClock()
        let probe = TurnSaveProbe()
        let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
        let senders: [TurnRequest] = [.automaticReturn, .powerOnReopen, .tile]

        for i in 0..<senders.count {
            for j in i..<senders.count {
                let first = senders[i]
                let second = senders[j]
                let results: [TurnTakeResult] = await withTaskGroup(of: TurnTakeResult.self) { group in
                    group.addTask { await gate.take(first) }
                    group.addTask { await gate.take(second) }
                    var collected: [TurnTakeResult] = []
                    for await r in group { collected.append(r) }
                    return collected
                }
                let winners = results.compactMap { if case .taken(let h) = $0 { return h } else { return nil } }
                let losers = results.compactMap { if case .refused(let r) = $0 { return r } else { return nil } }
                #expect(winners.count == 1)
                #expect(losers == [.busy])
                _ = await gate.refuse(for: winners[0], reason: .cancelled)
                await gate.resetAutomaticTries()
                await gate.flushWrites()
            }
        }
        await gate.shutdown()

        // Also test live Daemon automatic return vs tile vs second tile at the same moment through FakeTV.
        let tv = FakeTV(clock: clock, screen: .launcher)
        await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
        let probe2 = TurnSaveProbe()
        let state = HarnessState()
        let (daemon, liveGate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe2, state: state)
        let runTask = Task { await daemon.run() }
        defer { runTask.cancel() }

        let host = try await waitForReadyHost(clock: clock, state: state)

        // Hold Turn.json save so tile turn stays active while TV flips to Home and auto return tries!
        await probe2.script([.hold, .succeed, .succeed])
        let tileSeq = host.sendTileCurrent(attempt: "race-tile")
        _ = await probe2.waitForHeldSave()
        await tv.setScreen(.home)
        await clock.advance(by: .seconds(2))
        // Automatic return could NOT take the gate while tile holds it -> 0 sends!
        #expect(await tv.sendCount == 0)
        // A second tile at the same moment is also refused!
        let secondTileSeq = host.sendTileCurrent(attempt: "race-tile-2")
        #expect(await waitActors { host.tileReply(seq: secondTileSeq)?["status"] as? String == "failed" })

        // Release held save -> tile reads Home (wrong screen!) -> refused -> 0 tile sends!
        await probe2.releaseHeld(succeeding: true)
        #expect(await waitActors { host.tileReply(seq: tileSeq)?["status"] as? String == "failed" })
        #expect(await liveGate.snapshot().lastTurn?.outcome == .notSent)

        runTask.cancel()
        await runTask.value
    }

    // 11. Kill before and after every save and every send.
    @Test
    func killBeforeAndAfterEverySaveAndSendRecoversSafelyWithoutReplay() async throws {
        // Point 1: Kill BEFORE sending save completes -> Turn.json still nil -> restart starts open, 0 sends.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            let probe = TurnSaveProbe()
            await probe.script([.hold])
            let (daemon, _, _) = await makeDaemon(tv: tv, clock: clock, probe: probe)
            let runTask = Task { await daemon.run() }
            let heldTask = Task { await probe.waitForHeldSave() }
            #expect(await stepUntil(clock: clock) { await probe.requests.count == 1 })
            _ = await heldTask.value
            runTask.cancel()
            await probe.releaseHeld(succeeding: false)
            await runTask.value
            #expect(await tv.sendCount == 0)
            let persisted = await probe.savedBytes
            #expect(persisted == nil)

            let restarted = TurnGate(load: { persisted }, now: clock.nowClosure(),
                                     wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
            #expect(await restarted.snapshot().recoveryKind == .missing)
            #expect(await restarted.snapshot().restartHoldActive == false)
            await restarted.shutdown()
        }

        // Point 2: Kill AFTER sending save lands, BEFORE send -> restart sees unconfirmed + 10 s hold, 0 sends,
        //          leaves Turn.json untouched on disk so a second restart also holds 10 s.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, _, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let taskBox = OSAllocatedUnfairLock<Task<Void, Never>?>(initialState: nil)
            await probe.setOnSaveCompleted { req in
                if let f = TurnFile.decoded(from: req.payload), f.turn?.step == .sending {
                    // Simulate SIGKILL right after Turn.json is saved: no further writes from dead process.
                    await probe.freeze()
                    taskBox.withLock { $0?.cancel() }
                }
            }
            let runTask = Task { await daemon.run() }
            taskBox.withLock { $0 = runTask }
            #expect(await stepUntil(clock: clock) { await probe.savedBytes != nil })
            await runTask.value
            #expect(await tv.sendCount == 0)

            let bytes = try #require(await probe.savedBytes)
            let probe2 = TurnSaveProbe(initialBytes: bytes)
            let restarted = TurnGate(load: { bytes }, now: clock.nowClosure(),
                                     wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe2.function())
            #expect(await restarted.snapshot().lastTurn?.outcome == .unconfirmed)
            #expect(await restarted.snapshot().restartHoldActive == true)
            #expect(await restarted.snapshot().spentAutomaticTries == 1)
            #expect(await restarted.take(.automaticReturn) == .refused(.restartHold))
            #expect(await probe2.requests.isEmpty) // Startup recovery leaves Turn.json untouched.
            await restarted.shutdown()

            // Second restart from the same untouched bytes still holds 10 s and preserves spentAutomaticTries.
            let restartedAgain = TurnGate(load: { bytes }, now: clock.nowClosure(),
                                          wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe2.function())
            #expect(await restartedAgain.snapshot().restartHoldActive == true)
            #expect(await restartedAgain.snapshot().spentAutomaticTries == 1)
            await restartedAgain.shutdown()
        }

        // Point 3: Kill AFTER send (PUT left Mac, Turn.json still sending) -> restart sees unconfirmed + 10 s hold, total sends == 1.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            let probe = TurnSaveProbe()
            let state = HarnessState()
            state.autoActivateOnLaunchAccepted = false
            let (daemon, _, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let taskBox = OSAllocatedUnfairLock<Task<Void, Never>?>(initialState: nil)
            await tv.setAfterDispatch { taskBox.withLock { $0?.cancel() } }
            let runTask = Task { await daemon.run() }
            taskBox.withLock { $0 = runTask }
            #expect(await stepUntil(clock: clock) { await tv.sendCount == 1 })
            await runTask.value

            let bytes = try #require(await probe.savedBytes)
            let file = try #require(TurnFile.decoded(from: bytes))
            #expect(file.turn?.step == .sending)
            let probe2 = TurnSaveProbe(initialBytes: bytes)
            let restarted = TurnGate(load: { bytes }, now: clock.nowClosure(),
                                     wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe2.function())
            #expect(await restarted.snapshot().lastTurn?.outcome == .unconfirmed)
            #expect(await restarted.snapshot().restartHoldActive == true)
            #expect(await restarted.snapshot().spentAutomaticTries == 1)
            #expect(await probe2.requests.isEmpty)
            #expect(await tv.sendCount == 1)
            await restarted.shutdown()
        }

        // Point 4: Kill AFTER closed save -> restart sees closed, gate starts open, no replay.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            let probe = TurnSaveProbe()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe)
            let runTask = Task { await daemon.run() }
            #expect(await stepUntil(clock: clock) {
                await gate.snapshot().lastTurn?.outcome == .opened
            })
            await gate.flushWrites()
            runTask.cancel()
            await runTask.value
            #expect(await tv.sendCount == 1)

            let bytes = try #require(await probe.savedBytes)
            let probe2 = TurnSaveProbe(initialBytes: bytes)
            let restarted = TurnGate(load: { bytes }, now: clock.nowClosure(),
                                     wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe2.function())
            #expect(await restarted.snapshot().recoveryKind == .closed)
            #expect(await restarted.snapshot().restartHoldActive == false)
            #expect(await restarted.snapshot().spentAutomaticTries == 0)
            await restarted.shutdown()
        }
    }

    // 12. Three crashes in a row during an automatic turn stop after three; screen/power change resets.
    @Test
    func threeCrashesInARowDuringAutomaticTurnStopAfterThreeUntilScreenChanges() async throws {
        let clock = TestClock()
        let tv = FakeTV(clock: clock, screen: .home)
        var persistedBytes: Data? = nil

        for expectedAttempt in 1...3 {
            let probe = TurnSaveProbe(initialBytes: persistedBytes)
            let state = HarnessState()
            let loadBytes = persistedBytes
            let (daemon, _, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state, load: { loadBytes })
            let taskBox = OSAllocatedUnfairLock<Task<Void, Never>?>(initialState: nil)
            await probe.setOnSaveCompleted { req in
                if let file = TurnFile.decoded(from: req.payload),
                   file.turn?.kind == .automaticReturn(attempt: expectedAttempt),
                   file.turn?.step == .sending {
                    // Simulate SIGKILL right after Turn.json is saved: freeze disk and stop task.
                    await probe.freeze()
                    taskBox.withLock { $0?.cancel() }
                }
            }
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }
            taskBox.withLock { $0 = runTask }
            if expectedAttempt > 1 {
                await clock.advance(by: .seconds(9))
                #expect(await tv.sendCount == 0)
            }
            #expect(await stepUntil(clock: clock, maxSteps: 300) {
                if let bytes = await probe.savedBytes,
                   let file = TurnFile.decoded(from: bytes),
                   file.turn?.kind == .automaticReturn(attempt: expectedAttempt),
                   file.turn?.step == .sending {
                    return true
                }
                return false
            })
            runTask.cancel()
            await runTask.value
            persistedBytes = await probe.savedBytes
            let rawBytes = try #require(persistedBytes)
            let saved = try #require(TurnFile.decoded(from: rawBytes))
            #expect(saved.turn?.kind == .automaticReturn(attempt: expectedAttempt))
            #expect(saved.turn?.step == .sending)
        }

        // Run 4: recovers with 3 tries already spent -> even well past 10 s hold, ZERO sends on Home!
        let probe4 = TurnSaveProbe(initialBytes: persistedBytes)
        await tv.setDispatchBehavior(.accept(switchTo: .launcher))
        let finalBytes = persistedBytes
        let (daemon4, gate4, _) = await makeDaemon(tv: tv, clock: clock, probe: probe4, load: { finalBytes })
        let run4 = Task { await daemon4.run() }
        defer { run4.cancel() }

        await clock.advance(by: .seconds(20))
        #expect(await gate4.snapshot().spentAutomaticTries == 3)
        #expect(await tv.sendCount == 0)

        // Screen changes to Netflix -> resets automatic tries -> back on Home -> sends once and opens!
        await tv.setScreen(.native(.netflix))
        #expect(await stepUntil(clock: clock) { await gate4.snapshot().spentAutomaticTries == 0 })
        await tv.setScreen(.home)
        #expect(await stepUntil(clock: clock) {
            let sends = await tv.sendCount
            let outcome = await gate4.snapshot().lastTurn?.outcome
            return sends == 1 && outcome == .opened
        })
        run4.cancel()
        await run4.value
    }

    // 13. Save failure at each point (startup recovery, beginSending, close) shuts gate, sends nothing,
    //     retries every 5 s, and recovers automatically once storage works again.
    @Test
    func saveFailureAtEachPointShutsGateSendsNothingAndRecoversWhenSaveWorks() async throws {
        // Point A: Failure at beginSending for automatic return -> 0 sends, retries at 5 s -> recovers and opens!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            let probe = TurnSaveProbe()
            await probe.script([.fail, .fail, .succeed, .succeed, .succeed])
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) { await gate.snapshot().storageBlocked == true })
            #expect(await tv.sendCount == 0)

            await clock.advance(by: .seconds(5))
            #expect(await gate.snapshot().storageBlocked == true)
            #expect(await tv.sendCount == 0)

            #expect(await stepUntil(clock: clock, maxSteps: 300) {
                let snap = await gate.snapshot()
                let sends = await tv.sendCount
                return !snap.storageBlocked && sends == 1 && snap.lastTurn?.outcome == .opened
            })
            runTask.cancel()
            await runTask.value
        }

        // Point B: Failure at close save -> blocks next sender (tile) until 5 s retry succeeds!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            let probe = TurnSaveProbe()
            await probe.script([.succeed, .fail, .succeed, .succeed, .succeed])
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                let snap = await gate.snapshot()
                return snap.lastTurn?.outcome == .opened && snap.storageBlocked == true
            })
            #expect(await tv.sendCount == 1)

            // Tile while storageBlocked -> fails cleanly, 0 extra sends!
            let host = try await waitForReadyHost(clock: clock, state: state)
            let blockedSeq = host.sendTileCurrent(attempt: "blocked-tile")
            #expect(await waitActors { host.tileReply(seq: blockedSeq)?["status"] as? String == "failed" })
            #expect(await tv.sendCount == 1)

            // After 5 s retry succeeds, gate opens and next tile launches and confirms on YouTube readback!
            await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
            #expect(await stepUntil(clock: clock, maxSteps: 200) {
                await gate.snapshot().storageBlocked == false
            })
            let okSeq = host.sendTileCurrent(attempt: "ok-tile")
            #expect(await waitActors { host.tileReply(seq: okSeq)?["status"] as? String == "app" })
            let launchSeq = host.sendTileLaunch(attempt: "ok-tile", app: .youtube)
            #expect(await waitActors { host.tileReply(seq: launchSeq)?["status"] as? String == "accepted" })
            // A readback at the same instant as the send (arrivedAt == sentAt) must NOT confirm opened.
            let staleReadbackSeq = host.sendTileCurrent(attempt: "ok-tile")
            #expect(await waitActors { host.tileReply(seq: staleReadbackSeq)?["status"] as? String == "app" })
            #expect(await gate.snapshot().activeTurn != nil)
            // A fresh readback strictly after sentAt confirms opened!
            await clock.advance(by: .milliseconds(50))
            let readbackSeq = host.sendTileCurrent(attempt: "ok-tile")
            #expect(await waitActors {
                let status = host.tileReply(seq: readbackSeq)?["status"] as? String
                let snap = await gate.snapshot()
                return status == "app" && snap.activeTurn == nil && snap.lastTurn?.outcome == .opened
            })
            #expect(await tv.sendCount == 2)
            runTask.cancel()
            await runTask.value
        }

        // Point C: Throwing loader (and unreadable Turn.json) starts in 10 s hold with 0 startup writes,
        //          then a save failure on the first post-hold turn shuts the gate until 5 s retry succeeds.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            let probe = TurnSaveProbe()
            await probe.script([.fail, .succeed, .succeed, .succeed])
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, load: {
                throw TestStorageError.diskFull
            })
            let initialSnap = await gate.snapshot()
            #expect(initialSnap.recoveryKind == .unreadable)
            #expect(initialSnap.restartHoldActive == true)
            #expect(await probe.requests.isEmpty)

            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            // During the 10 s hold, no saves or sends happen.
            await clock.advance(by: .seconds(9))
            #expect(await gate.snapshot().restartHoldActive == true)
            #expect(await probe.requests.isEmpty)
            #expect(await tv.sendCount == 0)

            // Past the 10 s hold, the first turn tries to save sending -> fails -> storageBlocked == true.
            #expect(await stepUntil(clock: clock, maxSteps: 100) { await gate.snapshot().storageBlocked == true })
            #expect(await tv.sendCount == 0)

            // After 5 s retry succeeds, automatic return sends once and confirms opened!
            #expect(await stepUntil(clock: clock, maxSteps: 200) {
                let sends = await tv.sendCount
                let snap = await gate.snapshot()
                return !snap.storageBlocked && sends == 1 && snap.lastTurn?.outcome == .opened
            })
            runTask.cancel()
            await runTask.value
        }

        // Point D: Real PrivateDirectory throwing loader (oversized Turn.json > 64 KiB) recovers as unreadable.
        do {
            let tempRoot = FileManager.default.temporaryDirectory
                .appendingPathComponent("hafa-tv-turngate-loader-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true,
                                                    attributes: [.posixPermissions: 0o700])
            defer { try? FileManager.default.removeItem(at: tempRoot) }
            let dir = try PrivateDirectory(tempRoot.path)
            let oversized = Data(repeating: 0x78, count: 70_000)
            try dir.save(data: oversized, to: "Turn.json")
            let clock = TestClock()
            let gate = TurnGate(
                load: { try dir.data("Turn.json", limit: 65536) },
                now: clock.nowClosure(),
                wallNow: clock.wallClosure(),
                schedule: clock.scheduler(),
                save: { _ in }
            )
            let snap = await gate.snapshot()
            #expect(snap.recoveryKind == .unreadable)
            #expect(snap.restartHoldActive == true)
            await gate.shutdown()
        }
    }

    // 14. Crash during powerOnReopen sets powerOnReopenBlocked across restarts without spending
    //     any automatic tries, allows automaticReturn on .home, and clears on power/screen change.
    @Test
    func powerOnReopenCrashBlocksReopenAcrossRestartsWithoutSpendingAutomaticTries() async throws {
        let clock = TestClock()
        let tv = FakeTV(clock: clock, screen: .bootHome)

        // Run 1: Crash right after powerOnReopen saves sending.
        let probe1 = TurnSaveProbe()
        let (daemon1, _, _) = await makeDaemon(tv: tv, clock: clock, probe: probe1)
        let taskBox = OSAllocatedUnfairLock<Task<Void, Never>?>(initialState: nil)
        await probe1.setOnSaveCompleted { req in
            if let file = TurnFile.decoded(from: req.payload),
               file.turn?.kind == .powerOnReopen, file.turn?.step == .sending {
                await probe1.freeze()
                taskBox.withLock { $0?.cancel() }
            }
        }
        let run1 = Task { await daemon1.run() }
        taskBox.withLock { $0 = run1 }
        #expect(await stepUntil(clock: clock) { await probe1.savedBytes != nil })
        await run1.value
        #expect(await tv.sendCount == 0)

        let crashedBytes = try #require(await probe1.savedBytes)
        let crashedFile = try #require(TurnFile.decoded(from: crashedBytes))
        #expect(crashedFile.turn?.kind == .powerOnReopen)
        #expect(crashedFile.turn?.step == .sending)

        // Run 2: Restart on .bootHome -> powerOnReopenBlocked == true, spentAutomaticTries == 0,
        //        0 startup writes, and 0 sends even well past the 10 s hold!
        let probe2 = TurnSaveProbe(initialBytes: crashedBytes)
        let (daemon2, gate2, _) = await makeDaemon(tv: tv, clock: clock, probe: probe2, load: { crashedBytes })
        let snap2 = await gate2.snapshot()
        if case .open(let recovered) = snap2.recoveryKind {
            #expect(recovered.kind == .powerOnReopen)
            #expect(recovered.step == .sending)
        } else {
            Issue.record("Expected .open recoveryKind for crashed powerOnReopen")
        }
        #expect(snap2.lastTurn?.outcome == .unconfirmed)
        #expect(snap2.powerOnReopenBlocked == true)
        #expect(snap2.spentAutomaticTries == 0)
        #expect(snap2.restartHoldActive == true)
        let run2 = Task { await daemon2.run() }
        defer { run2.cancel() }
        await clock.advance(by: .seconds(15))
        #expect(await tv.sendCount == 0)
        #expect(await probe2.requests.isEmpty)
        #expect(await gate2.snapshot().powerOnReopenBlocked == true)
        #expect(await gate2.snapshot().spentAutomaticTries == 0)
        run2.cancel()
        await run2.value

        // Run 3: Second restart from the exact same untouched Turn.json -> still blocked on .bootHome,
        //        but once .home appears, automaticReturn runs at attempt 1 (all 3 tries intact!) and clears the block.
        let probe3 = TurnSaveProbe(initialBytes: crashedBytes)
        await tv.setDispatchBehavior(.accept(switchTo: .launcher))
        let (daemon3, gate3, _) = await makeDaemon(tv: tv, clock: clock, probe: probe3, load: { crashedBytes })
        #expect(await gate3.snapshot().powerOnReopenBlocked == true)
        #expect(await gate3.snapshot().spentAutomaticTries == 0)
        let run3 = Task { await daemon3.run() }
        defer { run3.cancel() }
        await clock.advance(by: .seconds(12))
        #expect(await tv.sendCount == 0)

        await tv.setScreen(.home)
        #expect(await stepUntil(clock: clock) {
            let sends = await tv.sendCount
            let snap = await gate3.snapshot()
            return sends == 1 && snap.activeTurn == nil &&
                snap.lastTurn?.kind == .automaticReturn(attempt: 1) &&
                snap.lastTurn?.outcome == .opened &&
                snap.powerOnReopenBlocked == false
        })
        run3.cancel()
        await run3.value

        // Run 4: Screen/power change (.off) clears powerOnReopenBlocked so .bootHome can reopen again.
        let tv4 = FakeTV(clock: clock, screen: .bootHome)
        await tv4.scriptDispatches([
            .accept(switchTo: .home),
            .accept(switchTo: .launcher)
        ])
        let probe4 = TurnSaveProbe(initialBytes: crashedBytes)
        let (daemon4, gate4, _) = await makeDaemon(tv: tv4, clock: clock, probe: probe4, load: { crashedBytes })
        let run4 = Task { await daemon4.run() }
        defer { run4.cancel() }
        await clock.advance(by: .seconds(12))
        #expect(await tv4.sendCount == 0)
        #expect(await gate4.snapshot().powerOnReopenBlocked == true)

        await tv4.setScreen(.off)
        #expect(await stepUntil(clock: clock) { await gate4.snapshot().powerOnReopenBlocked == false })

        await tv4.setScreen(.bootHome)
        #expect(await stepUntil(clock: clock) {
            let sends = await tv4.sendCount
            let snap = await gate4.snapshot()
            return sends == 2 && snap.activeTurn == nil &&
                snap.lastTurn?.kind == .automaticReturn(attempt: 1) &&
                snap.lastTurn?.outcome == .opened
        })
        run4.cancel()
        await run4.value
    }
}
