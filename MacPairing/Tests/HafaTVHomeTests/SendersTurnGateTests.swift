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
    private var activeSleeps = 0
    /// Woken sleepers that are still at work and have not gone back to sleep.
    private var awake = 0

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
                    self.lock.withLock {
                        self.activeSleeps += 1
                        self.awake = max(0, self.awake - 1)
                    }
                    s.handle = self.schedule(after: duration) {
                        let c: CheckedContinuation<Void, Never>? = state.withLock { s in
                            guard !s.done else { return nil }
                            s.done = true
                            s.handle = nil
                            defer { s.continuation = nil }
                            return s.continuation
                        }
                        if c != nil { self.woke() }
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
            if cont != nil { self.woke() }
            handle?.cancel()
            cont?.resume()
        }
    }

    private func woke() {
        lock.withLock {
            activeSleeps -= 1
            awake += 1
        }
    }

    /// Waits until everything that woke up sleeps again, so the clock can't run ahead of the daemon
    /// on a busy Mac. A sleeper that ended, or that the test holds, is waited for once.
    func waitUntilSleeping() async {
        let started = ContinuousClock.now
        while true {
            let (sleeping, working) = lock.withLock { (activeSleeps > 0, awake > 0) }
            if sleeping, !working { return }
            let waited = started.duration(to: .now)
            if working ? waited > .seconds(1) : waited > .milliseconds(5) { break }
            for _ in 0..<20 { await Task.yield() }
            try? await Task.sleep(for: .microseconds(100))
        }
        lock.withLock { awake = 0 }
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
        await waitUntilSleeping()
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
            await MainActor.run {}
            await waitUntilSleeping()
        }
        lock.withLock {
            let remaining = current.duration(to: target)
            if remaining > .zero { current = target }
            let seconds = Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
            wall = wall.addingTimeInterval(seconds)
        }
        await MainActor.run {}
        await waitUntilSleeping()
    }
}

/// Continuation-backed pause/release gate so tests wait for the exact event instead of fixed yield loops.
private final class HoldGate: @unchecked Sendable {
    private let state = OSAllocatedUnfairLock<(
        entered: Bool,
        released: Bool,
        enteredWaiters: [CheckedContinuation<Void, Never>],
        releaseCont: CheckedContinuation<Void, Never>?
    )>(initialState: (false, false, [], nil))

    func enterAndWait() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let (resumeSelf, waiters): (Bool, [CheckedContinuation<Void, Never>]) = state.withLock { s in
                s.entered = true
                let w = s.enteredWaiters
                s.enteredWaiters.removeAll()
                if s.released { return (true, w) }
                s.releaseCont = cont
                return (false, w)
            }
            for w in waiters { w.resume() }
            if resumeSelf { cont.resume() }
        }
    }

    func enterAndWaitUntilCancelled() async {
        await withTaskCancellationHandler {
            await enterAndWait()
        } onCancel: {
            self.release()
        }
    }

    func waitEntered() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let alreadyEntered: Bool = state.withLock { s in
                if s.entered { return true }
                s.enteredWaiters.append(cont)
                return false
            }
            if alreadyEntered { cont.resume() }
        }
    }

    func release() {
        let cont: CheckedContinuation<Void, Never>? = state.withLock { s in
            s.released = true
            defer { s.releaseCont = nil }
            return s.releaseCont
        }
        cont?.resume()
    }
}

private func waitCondition(
    timeout: Duration = .seconds(5),
    condition: @Sendable () async -> Bool
) async -> Bool {
    if await condition() { return true }
    let deadline = ContinuousClock.now + timeout
    while ContinuousClock.now < deadline {
        await Task.yield()
        if await condition() { return true }
        try? await Task.sleep(for: .milliseconds(1))
        if await condition() { return true }
    }
    return await condition()
}

private func stepUntil(
    clock: TestClock,
    step: Duration = .milliseconds(50),
    maxSteps: Int = 300,
    condition: @Sendable () async -> Bool
) async -> Bool {
    if await condition() { return true }
    await clock.waitUntilSleeping()
    if await condition() { return true }
    for _ in 0..<maxSteps {
        await clock.advance(by: step)
        if await condition() { return true }
    }
    // Saving and reading take real time, and a busy Mac may still be at it when the steps are used up.
    return await waitCondition(condition: condition)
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
    case incompleteBootHomeReply
    case incompleteLauncherReply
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
    private let powerHoldFlag = OSAllocatedUnfairLock<Bool>(initialState: false)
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

    /// Synchronously arms the next power-read hold so callers inside sync callbacks
    /// (such as `onStartOrRelaunch`) guarantee the hold is in place before Daemon reads.
    nonisolated func armPowerReadHoldNow() { powerHoldFlag.withLock { $0 = true } }
    func armPowerReadHold() { powerHoldFlag.withLock { $0 = true } }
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
        guard !exchanging else {
            busyErrors += 1
            throw PairingFailure.busy
        }
        exchanging = true
        defer { exchanging = false }
        return try await performExchange(request)
    }

    func performExchange(_ request: VizioRequest) async throws -> Data {

        readPaths.append(request.path)
        if request.path == "/state/device/deviceinfo" {
            let body = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-s2","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-senders-tv"}}}}"#
            return Data(body.utf8)
        }
        if request.path == PanelReader.powerPath {
            let shouldHold = powerHoldFlag.withLock { flag -> Bool in
                guard flag else { return false }
                flag = false
                return true
            }
            if shouldHold {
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
        guard !exchanging else {
            busyErrors += 1
            throw PairingFailure.busy
        }
        exchanging = true
        defer { exchanging = false }
        return try await performDispatch(request, window: window)
    }

    func performDispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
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
        case .incompleteBootHomeReply:
            // ITEM decodes as bootHome, while extra ITEMS forces PanelReader.identity == .none.
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"{\"app\":\"home\",\"bundle\":\"bundles/home\"}"}},"ITEMS":[{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4}}]}"#.utf8)
        case .incompleteLauncherReply:
            // ITEM decodes as exact launcher URL, while extra ITEMS forces PanelReader.identity == .none.
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"https://launcher.example.test:8754/"}},"ITEMS":[{"VALUE":{"APP_ID":"17","NAME_SPACE":4}}]}"#.utf8)
        }
    }
}

private actor SingleLaunchTransport: LaunchTransport {
    nonisolated let leafSHA256 = testTarget.leafSHA256
    private let tv: FakeTV
    private var busy = false
    private(set) var busyErrors = 0

    init(_ tv: FakeTV) { self.tv = tv }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !busy else {
            busyErrors += 1
            throw PairingFailure.busy
        }
        busy = true
        defer { busy = false }
        return try await tv.performExchange(request)
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard !busy else {
            busyErrors += 1
            throw PairingFailure.busy
        }
        busy = true
        defer { busy = false }
        return try await tv.performDispatch(request, window: window)
    }

    func close() {}
}

/// Separate pinned-connection wrapper mimicking `Configuration.connect(daemon: true)`,
/// where poll and tile `PanelReader`s each have their own single-exchange transport.
private actor SingleExchangeTransport: VizioTransport {
    nonisolated let leafSHA256 = testTarget.leafSHA256
    private let tv: FakeTV
    private var exchanging = false
    private(set) var busyErrors = 0

    init(_ tv: FakeTV) { self.tv = tv }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !exchanging else {
            busyErrors += 1
            throw PairingFailure.busy
        }
        exchanging = true
        defer { exchanging = false }
        return try await tv.performExchange(request)
    }

    func close() {}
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
    private var replyWaiters: [Int: [CheckedContinuation<Data, Never>]] = [:]
    private var isClosed = false
    private var closeCalls = 0

    var exitedCleanly: Bool { lock.withLock { isClosed } }
    var closeCount: Int { lock.withLock { closeCalls } }

    func launch() throws -> AsyncStream<NativeBridgeOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: NativeBridgeOutput.self)
        lock.withLock { continuation = cont }
        return stream
    }

    private static func decodeLine(_ data: Data) -> [String: Any]? {
        let trimmed = data.last == 0x0a ? Data(data.dropLast()) : data
        return try? JSONSerialization.jsonObject(with: trimmed) as? [String: Any]
    }

    func send(_ line: Data) -> Bool {
        let seq = Self.decodeLine(line)?["seq"] as? Int
        let (accepted, waiters): (Bool, [CheckedContinuation<Data, Never>]) = lock.withLock {
            guard !isClosed else { return (false, []) }
            sentLines.append(line)
            if let seq, let pending = replyWaiters.removeValue(forKey: seq) {
                return (true, pending)
            }
            return (true, [])
        }
        for w in waiters { w.resume(returning: line) }
        return accepted
    }

    func waitForReply(seq: Int) async -> [String: Any] {
        let data: Data = await withCheckedContinuation { cont in
            let existing: Data? = lock.withLock {
                if let match = sentLines.first(where: { (Self.decodeLine($0)?["seq"] as? Int) == seq }) {
                    return match
                }
                replyWaiters[seq, default: []].append(cont)
                return nil
            }
            if let existing { cont.resume(returning: existing) }
        }
        return Self.decodeLine(data) ?? [:]
    }

    func sendChildJSON(_ text: String) {
        let cont = lock.withLock { continuation }
        cont?.yield(.line(Data(text.utf8)))
    }

    func sendChildEOF() {
        let cont: AsyncStream<NativeBridgeOutput>.Continuation? = lock.withLock {
            defer { continuation = nil }
            return continuation
        }
        cont?.finish()
    }

    func close() async {
        let cont: AsyncStream<NativeBridgeOutput>.Continuation? = lock.withLock {
            closeCalls += 1
            isClosed = true
            defer { continuation = nil }
            return continuation
        }
        cont?.finish()
    }

    func decodedSent() -> [[String: Any]] {
        lock.withLock { sentLines }.compactMap(Self.decodeLine)
    }
}

/// Fake operator child paired with a REAL `NativeBridgeHost` so both Daemon automatic sends
/// and tile bridge sends share the exact same `TurnGate`, `PairingCoordinator`, and `FakeTV`.
private final class FakeDaemonHost: DaemonHostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var streamItems: [(HostOutput, CheckedContinuation<Void, Never>?)] = []
    private var streamPullWaiter: CheckedContinuation<HostOutput?, Never>?
    private var pendingConsumed: CheckedContinuation<Void, Never>?
    private var streamClosed = false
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
        tileReader: PanelReader,
        gate: TurnGate,
        clock: TestClock,
        autoActivateOnLaunchAccepted: Bool = true,
        onStartOrRelaunch: (@Sendable () -> Void)? = nil,
        marksTiles: Bool = true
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
        let timers = clock.scheduler()
        let never: TurnTimerScheduler = { _, action in timers(.seconds(1_000_000), action) }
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
            schedule: marksTiles ? timers : never
        )
    }

    var actions: [String] { lock.withLock { receivedActions } }

    func isReady() async -> Bool {
        await nativeBridge.state == .running
    }

    func launch() throws -> AsyncStream<HostOutput> {
        let stream = AsyncStream<HostOutput> { [weak self] in
            guard let self else { return nil }
            return await self.nextOutput()
        }
        Task { [nativeBridge] in
            try? await nativeBridge.start()
            self.emit(#"{"revision":1,"state":"idle"}"#)
        }
        return stream
    }

    private func nextOutput() async -> HostOutput? {
        // Reaching nextOutput() again proves the consumer (`Daemon.serve`'s `HostFeed.consume`)
        // finished processing the previously yielded line on `@MainActor`.
        let consumed: CheckedContinuation<Void, Never>? = lock.withLock {
            defer { pendingConsumed = nil }
            return pendingConsumed
        }
        consumed?.resume()

        return await withCheckedContinuation { cont in
            let immediate: (ready: Bool, output: HostOutput?) = lock.withLock {
                if !streamItems.isEmpty {
                    let (out, c) = streamItems.removeFirst()
                    pendingConsumed = c
                    return (true, out)
                }
                if streamClosed { return (true, nil) }
                streamPullWaiter = cont
                return (false, nil)
            }
            if immediate.ready { cont.resume(returning: immediate.output) }
        }
    }

    func emitState(_ state: String, extra: String = "") {
        let rev: Int = lock.withLock {
            revision += 1
            return revision
        }
        emit("{\"revision\":\(rev),\"state\":\"\(state)\"\(extra)}")
    }

    /// Emits a host state line and suspends until Daemon's HostFeed has finished consuming it.
    func emitStateAndWaitConsumed(_ state: String, extra: String = "") async {
        let rev: Int = lock.withLock {
            revision += 1
            return revision
        }
        let json = "{\"revision\":\(rev),\"state\":\"\(state)\"\(extra)}"
        await withCheckedContinuation { cont in
            enqueueOutput(.line(Data(json.utf8)), onConsumed: cont)
        }
    }

    private func emit(_ json: String) {
        lock.withLock { if revision == 0 { revision = 1 } }
        enqueueOutput(.line(Data(json.utf8)), onConsumed: nil)
    }

    private func enqueueOutput(_ output: HostOutput, onConsumed: CheckedContinuation<Void, Never>?) {
        let waiter: CheckedContinuation<HostOutput?, Never>? = lock.withLock {
            if streamClosed { return nil }
            if let pull = streamPullWaiter {
                streamPullWaiter = nil
                pendingConsumed = onConsumed
                return pull
            }
            streamItems.append((output, onConsumed))
            return nil
        }
        if let waiter {
            waiter.resume(returning: output)
        } else if lock.withLock({ streamClosed }) {
            onConsumed?.resume()
        }
    }

    func setAutoActivate(_ enabled: Bool) {
        lock.withLock { autoActivateOnLaunchAccepted = enabled }
    }

    func send(_ line: Data) -> Bool {
        guard let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let action = obj["action"] as? String else { return false }
        let autoActivate = lock.withLock {
            receivedActions.append(action)
            return autoActivateOnLaunchAccepted
        }
        switch action {
        case "start", "relaunch":
            onStartOrRelaunch?()
            emitState("launchPending")
        case "launchAccepted":
            emitState("waiting")
            if autoActivate {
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
        let (pull, consumed, queued): (
            CheckedContinuation<HostOutput?, Never>?,
            CheckedContinuation<Void, Never>?,
            [CheckedContinuation<Void, Never>]
        ) = lock.withLock {
            streamClosed = true
            let p = streamPullWaiter
            streamPullWaiter = nil
            let c = pendingConsumed
            pendingConsumed = nil
            let q = streamItems.compactMap { $0.1 }
            streamItems.removeAll()
            return (p, c, q)
        }
        pull?.resume(returning: nil)
        consumed?.resume()
        for c in queued { c.resume() }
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

    func waitTileReply(seq: Int) async -> [String: Any] {
        await nativeChannel.waitForReply(seq: seq)
    }
}

// MARK: - Test Harness Builder

private final class HarnessState: @unchecked Sendable {
    private let lock = NSLock()
    var paused = false
    /// This Mac's address on its interface.
    var local: String?
    var hosts: [FakeDaemonHost] = []
    var connections = 0
    var autoActivateOnLaunchAccepted = true
    /// `false`: the timer that marks a tile as possibly opened never comes.
    var marksTiles = true
    var publishedReports: [Report] = []
    var pollTransports: [SingleExchangeTransport] = []
    var tileTransports: [SingleExchangeTransport] = []
    var onStartOrRelaunch: (@Sendable () -> Void)?

    var latestHost: FakeDaemonHost? { lock.withLock { hosts.last } }
    var connectionCount: Int { lock.withLock { connections } }
    var reports: [Report] { lock.withLock { publishedReports } }
    var allTransports: [SingleExchangeTransport] { lock.withLock { pollTransports + tileTransports } }
    var isPaused: Bool {
        get { lock.withLock { paused } }
        set { lock.withLock { paused = newValue } }
    }

    func addHost(_ host: FakeDaemonHost) { lock.withLock { hosts.append(host) } }
    func bumpConnections() { lock.withLock { connections += 1 } }
    func recordReport(_ report: Report) { lock.withLock { publishedReports.append(report) } }
    func recordTransports(poll: SingleExchangeTransport, tile: SingleExchangeTransport) {
        lock.withLock {
            pollTransports.append(poll)
            tileTransports.append(tile)
        }
    }
}

private func makeDaemon(
    tv: FakeTV,
    clock: TestClock,
    probe: TurnSaveProbe,
    state: HarnessState = HarnessState(),
    load: @escaping TurnLoadFunction = { nil },
    phoneActions: [PhoneAction] = [],
    phoneHooks: PhoneActionHooks = .none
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
            let channel = VizioChannel(transport: SingleLaunchTransport(tv), nativeApps: testRegistry)
            try await coordinator.resume(selected: testTarget, peer: channel)
            let pollTransport = SingleExchangeTransport(tv)
            let tileTransport = SingleExchangeTransport(tv)
            let phoneTransport = SingleExchangeTransport(tv)
            state.recordTransports(poll: pollTransport, tile: tileTransport)
            let reader = PanelReader(token: testToken, now: clock.nowClosure()) { pollTransport }
            let tileReader = PanelReader(token: testToken, now: clock.nowClosure()) { tileTransport }
            let phoneReader = PanelReader(token: testToken, now: clock.nowClosure()) { phoneTransport }
            return Connection(
                location: testLocation,
                context: testContext,
                home: testHome,
                coordinator: coordinator,
                reader: reader,
                tileReader: tileReader,
                phoneReader: phoneReader,
                local: state.local
            )
        },
        makeHost: { connection, gate in
            guard let tileReader = connection.tileReader else { throw HomeError.child }
            let host = FakeDaemonHost(
                coordinator: connection.coordinator,
                tileReader: tileReader,
                gate: gate,
                clock: clock,
                autoActivateOnLaunchAccepted: state.autoActivateOnLaunchAccepted,
                onStartOrRelaunch: state.onStartOrRelaunch,
                marksTiles: state.marksTiles
            )
            state.addHost(host)
            return host
        },
        isPaused: { _ in state.isPaused },
        publishStatus: { report in state.recordReport(report) },
        clearNowStatus: {},
        launcherURL: testLauncherURL,
        jellyfinURL: { $0.isEmpty ? testJellyfinURL : Configuration.jellyfinURL(at: $0) },
        moved: { $0 != state.local },
        reconfirmDevice: {},
        phoneActions: phoneActions,
        phoneHooks: phoneHooks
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

        let unverifiedPass = LaunchWindow(
            readingArrivedAt: clock.now,
            turnDeadline: clock.now + .seconds(10),
            now: clock.nowClosure()
        )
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

            // Now TV enters .home: all 3 automatic returns (attempts 1, 2, 3) must still run,
            // spaced by 15 s after try 1 and 60 s after try 2, then stop at 3!
            await tv.setScreen(.home)
            // Try 1 goes out promptly on .home (send #4).
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 100) {
                let sends = await tv.sendCount
                let accepted = state.latestHost?.actions.filter { $0 == "launchAccepted" }.count ?? 0
                return sends == 4 && accepted == 1
            })
            // 13 s after try 1 (stepped so Daemon acknowledges the 10 s warning):
            // still waiting for the 15 s spacing -> no 2nd automatic return yet!
            for _ in 0..<26 { await clock.advance(by: .milliseconds(500)) }
            #expect(await tv.sendCount == 4)
            // Past 15 s: try 2 goes out (send #5).
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 120) {
                let sends = await tv.sendCount
                let accepted = state.latestHost?.actions.filter { $0 == "launchAccepted" }.count ?? 0
                return sends == 5 && accepted == 2
            })
            // 55 s after try 2: still waiting for the 60 s spacing -> no 3rd automatic return yet!
            for _ in 0..<110 { await clock.advance(by: .milliseconds(500)) }
            #expect(await tv.sendCount == 5)
            // Past 60 s: try 3 goes out (send #6), finishes unconfirmed, and stops at 3!
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 400) {
                let sends = await tv.sendCount
                let spent = await gate.snapshot().spentAutomaticTries
                let active = await gate.snapshot().activeTurn
                return sends == 6 && spent == 3 && active == nil
            })
            for _ in 0..<20 { await clock.advance(by: .seconds(5)) }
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
            #expect(await host.waitTileReply(seq: seq1)["status"] as? String == "app")

            let seq2 = host.sendTileLaunch(attempt: "tile-drop-1", app: .youtube)
            #expect(await host.waitTileReply(seq: seq2)["status"] as? String == "uncertain")
            #expect(await tv.sendCount == 1)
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
            #expect(await host.waitTileReply(seq: s1)["status"] as? String == "app")
            // Gate must NOT have called markExternalSend yet!
            #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))

            await clock.advance(by: .milliseconds(500))
            #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))

            let s2 = host.sendTileLaunch(attempt: "app-within-1s", app: .youtube)
            #expect(await host.waitTileReply(seq: s2)["status"] as? String == "accepted")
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
            #expect(await host.waitTileReply(seq: seq)["status"] as? String == "app")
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
            #expect(await host.waitTileReply(seq: seq)["status"] as? String == "app")
            await clock.advance(by: .milliseconds(1_100))
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))

            // Late launch proves it was an app tile (never navigated) -> closes notSent immediately.
            let lateSeq = host.sendTileLaunch(attempt: "late-app-tile", app: .youtube)
            #expect(await host.waitTileReply(seq: lateSeq)["status"] as? String == "notSent")
            #expect(await tv.sendCount == 0)
            let snap = await gate.snapshot()
            #expect(snap.activeTurn == nil)
            #expect(snap.lastTurn?.outcome == .notSent)
            #expect(snap.lastTurn?.reason == .timedOut)

            // Gate is free right away without waiting 12 more seconds: a fresh tile succeeds!
            let nextCur = host.sendTileCurrent(attempt: "fresh-app-tile")
            #expect(await host.waitTileReply(seq: nextCur)["status"] as? String == "app")
            let nextLaunch = host.sendTileLaunch(attempt: "fresh-app-tile", app: .youtube)
            #expect(await host.waitTileReply(seq: nextLaunch)["status"] as? String == "accepted")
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
            #expect(await host.waitTileReply(seq: seq)["status"] as? String == "app")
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
            #expect(await host.waitTileReply(seq: seq)["status"] as? String == "app")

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

    // 7. NativeBridge measures the 1 s tile window from when the TV reply arrives (obs.arrivedAt),
    //    not from before the read starts, so slow TV replies do not fail tiles.
    @Test
    func nativeBridgeMeasuresOneSecondWindowFromReadingArrival() async throws {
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
        let readDelay = OSAllocatedUnfairLock<Duration>(initialState: .milliseconds(1500))
        let bridge = NativeBridgeHost(
            coordinator: coordinator,
            target: testTarget,
            registry: testRegistry,
            generation: 1,
            channel: nativeCh,
            turnGate: gate,
            expectedLauncher: testLauncherURL,
            tileAppReader: {
                // Slow TV read: obs.arrivedAt is stamped when the reply arrives.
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

        // Attempt 1: slow 1.5 s TV read arrives at t=1.5 s.
        // Launch arrives 500 ms after reply arrived (t=2.0 s: 0.5 s after obs.arrivedAt) -> MUST SUCCEED!
        nativeCh.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"slow-ok-1","ttlMs":10000}"#)
        #expect(await nativeCh.waitForReply(seq: 1)["status"] as? String == "app")
        await clock.advance(by: .milliseconds(500))
        nativeCh.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"slow-ok-1","app":"YouTube","ttlMs":10000}"#)
        #expect(await nativeCh.waitForReply(seq: 2)["status"] as? String == "accepted")
        #expect(await tv.sendCount == 1)

        // Confirm attempt 1 opened so attempt 2 can take a fresh turn.
        await clock.advance(by: .milliseconds(50))
        let ytObs = PanelObservation(reading: .smartCast(.app(testYouTube)),
                                     identity: ReadingIdentity(sha256: "synthetic-yt-id"),
                                     arrivedAt: clock.now)
        await bridge.observeTileProof(ytObs, jellyfin: testJellyfinURL)
        #expect(await gate.snapshot().activeTurn == nil)

        // Attempt 2: 600 ms TV read arrives at t+0.6 s.
        // Launch arrives 1.1 s AFTER reply arrived -> MUST REFUSE and close immediately via externalNotReleased!
        readDelay.withLock { $0 = .milliseconds(600) }
        nativeCh.sendChildJSON(#"{"op":"current","seq":3,"generation":1,"attempt":"slow-late-2","ttlMs":10000}"#)
        #expect(await nativeCh.waitForReply(seq: 3)["status"] as? String == "app")
        await clock.advance(by: .milliseconds(1100))
        nativeCh.sendChildJSON(#"{"op":"launch","seq":4,"generation":1,"attempt":"slow-late-2","app":"YouTube","ttlMs":10000}"#)
        #expect(await nativeCh.waitForReply(seq: 4)["status"] as? String == "notSent")
        #expect(await tv.sendCount == 1)
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)

        await bridge.stop()
        await coordinator.stop()
        await gate.shutdown()
    }

    // 8. Tile during an active daemon poll uses its own PanelReader/transport,
    //    never throws .busy, and never restarts the TV session.
    @Test
    func tileDuringDaemonPollNeverThrowsBusyOrRestartsSession() async throws {
        let clock = TestClock()
        let tv = FakeTV(clock: clock, screen: .launcher)
        await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
        let probe = TurnSaveProbe()
        let state = HarnessState()

        let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
        let runTask = Task { await daemon.run() }
        defer { runTask.cancel() }

        let host = try await waitForReadyHost(clock: clock, state: state)
        #expect(state.connectionCount == 1)

        // Hold the next daemon poll inside /state/device/power_mode on the poll transport.
        await tv.armPowerReadHold()
        let entered = await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 60) {
            await tv.isHoldingPowerRead
        }
        #expect(entered)

        // While daemon poll is STILL suspended inside power_mode, tile completes on its own reader!
        let tileSeq = host.sendTileCurrent(attempt: "tile-during-poll")
        #expect(await host.waitTileReply(seq: tileSeq)["status"] as? String == "app")
        #expect(await tv.isHoldingPowerRead) // Poll is still held; tile did not contend with it!

        await tv.releasePowerReadHold()
        let launchSeq = host.sendTileLaunch(attempt: "tile-during-poll", app: .youtube)
        #expect(await host.waitTileReply(seq: launchSeq)["status"] as? String == "accepted")
        #expect(await tv.sendCount == 1)
        for transport in state.allTransports {
            #expect(await transport.busyErrors == 0)
        }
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
        #expect(await host.waitTileReply(seq: s1)["status"] as? String == "failed")
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
        #expect(await tv.sendCount == 0)

        // Also Jellyfin URL (not Hafa TV URL) in runtime slot must fail tile's last look!
        await tv.setScreen(.jellyfin)
        let s1b = host.sendTileCurrent(attempt: "jellyfin-not-hafa")
        #expect(await host.waitTileReply(seq: s1b)["status"] as? String == "failed")
        #expect(await tv.sendCount == 0)

        // Step B: Claim delayed past 1 s (1.1 s) -> LaunchWindow rejects, 0 sends, turn closes notSent.
        await tv.setScreen(.launcher)
        await tv.setDispatchBehavior(.advanceBeforeClaim(.milliseconds(1100)))
        let s2 = host.sendTileCurrent(attempt: "late-claim")
        #expect(await host.waitTileReply(seq: s2)["status"] as? String == "app")
        let s2Launch = host.sendTileLaunch(attempt: "late-claim", app: .youtube)
        #expect(await host.waitTileReply(seq: s2Launch)["status"] as? String == "notSent")
        #expect(await tv.sendCount == 0)
        #expect(await gate.snapshot().activeTurn == nil)

        // Step C: Home pressed AFTER send -> never confirms YouTube, closes unconfirmed at 10 s,
        //         then automatic return brings Hafa TV back!
        await tv.setDispatchBehavior(.accept(switchTo: .home))
        let s3 = host.sendTileCurrent(attempt: "home-after-send")
        #expect(await host.waitTileReply(seq: s3)["status"] as? String == "app")
        let s3Launch = host.sendTileLaunch(attempt: "home-after-send", app: .youtube)
        #expect(await host.waitTileReply(seq: s3Launch)["status"] as? String == "accepted")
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
        #expect(await host.waitTileReply(seq: secondTileSeq)["status"] as? String == "failed")

        // Release held save -> tile reads Home (wrong screen!) -> refused -> 0 tile sends!
        await probe2.releaseHeld(succeeding: true)
        #expect(await host.waitTileReply(seq: tileSeq)["status"] as? String == "failed")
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
            if expectedAttempt == 2 {
                // Restored 1 try -> must wait 15 s at start-up before attempt 2!
                for _ in 0..<28 { await clock.advance(by: .milliseconds(500)) }
                #expect(await probe.requests.isEmpty)
                #expect(await tv.sendCount == 0)
            } else if expectedAttempt == 3 {
                // Restored 2 tries -> must wait 60 s at start-up before attempt 3!
                for _ in 0..<118 { await clock.advance(by: .milliseconds(500)) }
                #expect(await probe.requests.isEmpty)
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
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                let blocked = await gate.snapshot().storageBlocked
                return blocked && state.reports.contains { $0.mode == .storageBlocked }
            })
            #expect(await tv.sendCount == 0)

            await clock.advance(by: .seconds(5))
            #expect(await gate.snapshot().storageBlocked == true)
            #expect(await tv.sendCount == 0)

            #expect(await stepUntil(clock: clock, maxSteps: 300) {
                let snap = await gate.snapshot()
                let sends = await tv.sendCount
                return !snap.storageBlocked && sends == 1 && snap.lastTurn?.outcome == .opened
            })
            #expect(state.reports.last?.mode == .watching)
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
            #expect(await host.waitTileReply(seq: blockedSeq)["status"] as? String == "failed")
            #expect(await tv.sendCount == 1)

            // After 5 s retry succeeds, gate opens and next tile launches and confirms on YouTube readback!
            await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
            #expect(await stepUntil(clock: clock, maxSteps: 200) {
                await gate.snapshot().storageBlocked == false
            })
            let okSeq = host.sendTileCurrent(attempt: "ok-tile")
            #expect(await host.waitTileReply(seq: okSeq)["status"] as? String == "app")
            let launchSeq = host.sendTileLaunch(attempt: "ok-tile", app: .youtube)
            #expect(await host.waitTileReply(seq: launchSeq)["status"] as? String == "accepted")
            // A readback at the same instant as the send (arrivedAt == sentAt) must NOT confirm opened.
            let staleReadbackSeq = host.sendTileCurrent(attempt: "ok-tile")
            #expect(await host.waitTileReply(seq: staleReadbackSeq)["status"] as? String == "app")
            #expect(await gate.snapshot().activeTurn != nil)
            // A fresh readback strictly after sentAt confirms opened!
            await clock.advance(by: .milliseconds(50))
            let readbackSeq = host.sendTileCurrent(attempt: "ok-tile")
            #expect(await host.waitTileReply(seq: readbackSeq)["status"] as? String == "app")
            let confirmedSnap = await gate.snapshot()
            #expect(confirmedSnap.activeTurn == nil)
            #expect(confirmedSnap.lastTurn?.outcome == .opened)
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

        // Point D: Real PrivateDirectory throwing loader (oversized or symlinked Turn.json)
        //          recovers as unreadable (10 s hold) and then atomically replaces the bad entry on save!
        do {
            let tempRoot = FileManager.default.temporaryDirectory
                .appendingPathComponent("hafa-tv-turngate-loader-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true,
                                                    attributes: [.posixPermissions: 0o700])
            defer { try? FileManager.default.removeItem(at: tempRoot) }
            let dir = try PrivateDirectory(tempRoot.path)
            let targetFile = FileManager.default.temporaryDirectory
                .appendingPathComponent("hafa-tv-symlink-target-\(UUID().uuidString)")
            try Data("keep-me".utf8).write(to: targetFile)
            defer { try? FileManager.default.removeItem(at: targetFile) }
            try FileManager.default.createSymbolicLink(
                atPath: tempRoot.appendingPathComponent("Turn.json").path,
                withDestinationPath: targetFile.path
            )
            let clock = TestClock()
            let gate = TurnGate(
                load: { try dir.data("Turn.json", limit: 65536) },
                now: clock.nowClosure(),
                wallNow: clock.wallClosure(),
                schedule: clock.scheduler(),
                save: { req in try dir.save(data: req.payload, to: "Turn.json", replaceUnsafe: true) }
            )
            let snap = await gate.snapshot()
            #expect(snap.recoveryKind == .unreadable)
            #expect(snap.restartHoldActive == true)
            // After the 10 s hold, a real Turn.json save atomically replaces the symlink without touching its target.
            await clock.advance(by: .seconds(10))
            guard case .taken(let handle) = await gate.take(.tile) else {
                Issue.record("expected tile turn after 10 s hold"); return
            }
            #expect(await gate.beginSending(for: handle) == .ready)
            #expect(try Data(contentsOf: targetFile) == Data("keep-me".utf8))
            let saved = try #require(try dir.data("Turn.json", limit: 65536))
            #expect(TurnFile.decoded(from: saved)?.turn?.step == .sending)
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

    // 15. Power-on last look rejects both a changed screen and an incomplete reply (missing identity).
    @Test
    func powerOnLastLookRejectsChangedScreenAndIncompleteReply() async throws {
        // Part A: Screen changes to Netflix right at power-on's last look -> 0 sends, refused as .changed.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .bootHome)
            await tv.setDispatchBehavior(.accept(switchTo: .home))
            // Read 1 sees .bootHome; Read 2 is power-on's last look -> switches to Netflix.
            await tv.setBeforeReadApp { count in count == 2 ? .native(.netflix) : nil }
            let probe = TurnSaveProbe()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                let last = await gate.snapshot().lastTurn
                return last?.kind == .powerOnReopen && last?.outcome == .notSent && last?.reason == .changed
            })
            #expect(await tv.sendCount == 0)
            runTask.cancel()
            await runTask.value
        }

        // Part B: Incomplete reply whose ITEM still decodes as .bootHome but identity == .none -> 0 sends!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .bootHome)
            await tv.setDispatchBehavior(.accept(switchTo: .home))
            await tv.setBeforeReadApp { count in
                if count == 2 { return .incompleteBootHomeReply }
                if count == 3 { return .native(.netflix) }
                return nil
            }
            let probe = TurnSaveProbe()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            #expect(await stepUntil(clock: clock) {
                let last = await gate.snapshot().lastTurn
                return last?.kind == .powerOnReopen && last?.outcome == .notSent && last?.reason == .changed
            })
            #expect(await tv.sendCount == 0)
            runTask.cancel()
            await runTask.value
        }
    }

    // 16. Tile protections: complete reply, one reading per choice, connected check,
    //     immediate gate refusal & active cleanup on cancel, single reply on cancelled launch,
    //     and single execution of concurrent beginShutdown.
    @Test
    func tileProtectionsCompleteReplyOneReadConnectedCancelSingleReplyAndSingleShutdown() async throws {
        // Part A: Tile complete-reply check (ITEM matches launcher URL, but extra ITEMS -> identity == .none).
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .incompleteLauncherReply)
            let probe = TurnSaveProbe()
            let state = HarnessState()
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            let host = try await waitForReadyHost(clock: clock, state: state)
            let seq = host.sendTileCurrent(attempt: "incomplete-tile-1")
            #expect(await host.waitTileReply(seq: seq)["status"] as? String == "failed")
            let snap = await gate.snapshot()
            #expect(snap.activeTurn == nil)
            #expect(snap.lastTurn?.outcome == .notSent)
            #expect(snap.lastTurn?.reason == .changed)
            #expect(await tv.sendCount == 0)
            runTask.cancel()
            await runTask.value
        }

        // Part B: One reading per choice (repeated unlaunched current for the same attempt is refused).
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            let probe = TurnSaveProbe()
            let state = HarnessState()
            state.isPaused = true
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            let host = try await waitForReadyHost(clock: clock, state: state)
            let seq1 = host.sendTileCurrent(attempt: "one-read-only")
            #expect(await host.waitTileReply(seq: seq1)["status"] as? String == "failed")
            let turnsAfterFirst = await gate.snapshot().turnCount
            let readsAfterFirst = await host.nativeBridge.readRequests

            // Screen is now launcher, but repeating the SAME unlaunched attempt must not take another turn!
            await tv.setScreen(.launcher)
            let seq2 = host.sendTileCurrent(attempt: "one-read-only")
            #expect(await host.waitTileReply(seq: seq2)["status"] as? String == "failed")
            #expect(await gate.snapshot().turnCount == turnsAfterFirst)
            #expect(await host.nativeBridge.readRequests == readsAfterFirst)
            runTask.cancel()
            await runTask.value
        }

        // Part C: Coordinator disconnected mid-read -> finishGatedFirstCurrent refuses and sends failed!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            let probe = TurnSaveProbe()
            let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
            let store = TestPairingStore()
            let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
            let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
            try await coordinator.resume(selected: testTarget, peer: channel)

            let readHold = HoldGate()
            let nativeCh = FakeNativeChannel()
            let bridge = NativeBridgeHost(
                coordinator: coordinator,
                target: testTarget,
                registry: testRegistry,
                generation: 1,
                channel: nativeCh,
                turnGate: gate,
                expectedLauncher: testLauncherURL,
                tileAppReader: {
                    await readHold.enterAndWait()
                    let id = try! VizioAppIdentifier(appID: "17", namespace: 4, message: testLauncherURL)
                    return .observation(PanelObservation(reading: .smartCast(.app(id)),
                                                         identity: ReadingIdentity(sha256: "synthetic-hafa-id"),
                                                         arrivedAt: clock.now))
                },
                now: clock.nowClosure(),
                schedule: clock.scheduler()
            )
            try await bridge.start()
            nativeCh.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"disconnect-mid-read","ttlMs":10000}"#)
            await readHold.waitEntered()

            // Disconnect coordinator while bridge is still running and tileAppReader is suspended!
            await coordinator.stop()
            #expect(await coordinator.isConnected == false)
            readHold.release()

            #expect(await nativeCh.waitForReply(seq: 1)["status"] as? String == "failed")
            #expect(await gate.snapshot().activeTurn == nil)
            #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
            await bridge.stop()
            await gate.shutdown()
        }

        // Part D1: Gate refusal on cancel during held tileAppReader happens IMMEDIATELY before read finishes,
        //          and active is cleared once read finishes so the next tile works.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            let probe = TurnSaveProbe()
            let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
            let store = TestPairingStore()
            let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
            let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
            try await coordinator.resume(selected: testTarget, peer: channel)

            let holdFirst = OSAllocatedUnfairLock<Bool>(initialState: true)
            let readHold = HoldGate()
            let nativeCh = FakeNativeChannel()
            let bridge = NativeBridgeHost(
                coordinator: coordinator,
                target: testTarget,
                registry: testRegistry,
                generation: 1,
                channel: nativeCh,
                turnGate: gate,
                expectedLauncher: testLauncherURL,
                tileAppReader: {
                    let shouldHold = holdFirst.withLock { flag -> Bool in
                        guard flag else { return false }
                        flag = false
                        return true
                    }
                    if shouldHold { await readHold.enterAndWait() }
                    let id = try! VizioAppIdentifier(appID: "17", namespace: 4, message: testLauncherURL)
                    return .observation(PanelObservation(reading: .smartCast(.app(id)),
                                                         identity: ReadingIdentity(sha256: "synthetic-hafa-id"),
                                                         arrivedAt: clock.now))
                },
                now: clock.nowClosure(),
                schedule: clock.scheduler()
            )
            try await bridge.start()
            nativeCh.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"cancel-mid-read","ttlMs":10000}"#)
            await readHold.waitEntered()
            #expect(await gate.snapshot().activeTurn != nil)

            // Cancel while tileAppReader is STILL suspended -> TurnGate MUST be refused immediately!
            nativeCh.sendChildJSON(#"{"op":"cancel","seq":2,"generation":1,"targetSeq":1}"#)
            #expect(await waitCondition {
                let snap = await gate.snapshot()
                return snap.activeTurn == nil && snap.lastTurn?.outcome == .notSent && snap.lastTurn?.reason == .cancelled
            })

            // Release the held read and wait for active to clear -> no reply for seq 1, and next tile succeeds!
            readHold.release()
            await bridge.waitUntilIdle()
            #expect(!nativeCh.decodedSent().contains { ($0["seq"] as? Int) == 1 })

            nativeCh.sendChildJSON(#"{"op":"current","seq":3,"generation":1,"attempt":"after-read-cancel","ttlMs":10000}"#)
            #expect(await nativeCh.waitForReply(seq: 3)["status"] as? String == "app")
            await bridge.stop()
            await coordinator.stop()
            await gate.shutdown()
        }

        // Part D2a: Cancel BEFORE the turn is attached (at .afterTake) -> exits via `guard attached, !Task.isCancelled`
        //           through finishGatedFirstCurrent so active is cleared and the next tile works!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            let probe = TurnSaveProbe()
            let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
            let store = TestPairingStore()
            let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
            let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
            try await coordinator.resume(selected: testTarget, peer: channel)

            let holdFirst = OSAllocatedUnfairLock<Bool>(initialState: true)
            let beforeAttachHold = HoldGate()
            let nativeCh = FakeNativeChannel()
            let bridge = NativeBridgeHost(
                coordinator: coordinator,
                target: testTarget,
                registry: testRegistry,
                generation: 1,
                channel: nativeCh,
                turnGate: gate,
                expectedLauncher: testLauncherURL,
                tileAppReader: {
                    let id = try! VizioAppIdentifier(appID: "17", namespace: 4, message: testLauncherURL)
                    return .observation(PanelObservation(reading: .smartCast(.app(id)),
                                                         identity: ReadingIdentity(sha256: "synthetic-hafa-id"),
                                                         arrivedAt: clock.now))
                },
                gatedCurrentCheckpoint: { point in
                    guard point == .afterTake else { return }
                    let shouldHold = holdFirst.withLock { flag -> Bool in
                        guard flag else { return false }
                        flag = false
                        return true
                    }
                    if shouldHold { await beforeAttachHold.enterAndWaitUntilCancelled() }
                },
                now: clock.nowClosure(),
                schedule: clock.scheduler()
            )
            try await bridge.start()
            nativeCh.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"cancel-before-attach","ttlMs":10000}"#)
            await beforeAttachHold.waitEntered()

            // Cancel before attachInFlightTileHandle runs -> cancels task, which wakes beforeAttachHold
            // and hits the `guard attached, !Task.isCancelled` exit before any save runs!
            nativeCh.sendChildJSON(#"{"op":"cancel","seq":2,"generation":1,"targetSeq":1}"#)
            #expect(await waitCondition {
                let snap = await gate.snapshot()
                return snap.activeTurn == nil && snap.lastTurn?.outcome == .notSent && snap.lastTurn?.reason == .cancelled
            })
            // Proves exit happened before beginSending (no .sending record was ever written).
            #expect(await probe.requests.allSatisfy { TurnFile.decoded(from: $0.payload)?.turn?.step != .sending })

            // Next tile MUST succeed (if active were never cleared, this fails immediately with .busy / "failed").
            nativeCh.sendChildJSON(#"{"op":"current","seq":3,"generation":1,"attempt":"after-before-attach-cancel","ttlMs":10000}"#)
            #expect(await nativeCh.waitForReply(seq: 3)["status"] as? String == "app")
            await bridge.stop()
            await coordinator.stop()
            await gate.shutdown()
        }

        // Part D2b: Cancel JUST AFTER beginSending returns .ready (at .afterBeginSending) -> exits via
        //           `guard !Task.isCancelled` through finishGatedFirstCurrent so active is cleared and the next tile works!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            let probe = TurnSaveProbe()
            let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
            let store = TestPairingStore()
            let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
            let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
            try await coordinator.resume(selected: testTarget, peer: channel)

            let holdFirst = OSAllocatedUnfairLock<Bool>(initialState: true)
            let afterSaveHold = HoldGate()
            let nativeCh = FakeNativeChannel()
            let bridge = NativeBridgeHost(
                coordinator: coordinator,
                target: testTarget,
                registry: testRegistry,
                generation: 1,
                channel: nativeCh,
                turnGate: gate,
                expectedLauncher: testLauncherURL,
                tileAppReader: {
                    let id = try! VizioAppIdentifier(appID: "17", namespace: 4, message: testLauncherURL)
                    return .observation(PanelObservation(reading: .smartCast(.app(id)),
                                                         identity: ReadingIdentity(sha256: "synthetic-hafa-id"),
                                                         arrivedAt: clock.now))
                },
                gatedCurrentCheckpoint: { point in
                    guard point == .afterBeginSending else { return }
                    let shouldHold = holdFirst.withLock { flag -> Bool in
                        guard flag else { return false }
                        flag = false
                        return true
                    }
                    if shouldHold { await afterSaveHold.enterAndWaitUntilCancelled() }
                },
                now: clock.nowClosure(),
                schedule: clock.scheduler()
            )
            try await bridge.start()
            nativeCh.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"cancel-after-save","ttlMs":10000}"#)
            await afterSaveHold.waitEntered()
            #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))

            // Cancel after beginSending returned .ready -> wakes afterSaveHold and hits `guard !Task.isCancelled`!
            nativeCh.sendChildJSON(#"{"op":"cancel","seq":2,"generation":1,"targetSeq":1}"#)
            #expect(await waitCondition {
                let snap = await gate.snapshot()
                return snap.activeTurn == nil && snap.lastTurn?.outcome == .notSent && snap.lastTurn?.reason == .cancelled
            })

            // Next tile MUST succeed (if active were never cleared, this fails immediately with .busy / "failed").
            nativeCh.sendChildJSON(#"{"op":"current","seq":3,"generation":1,"attempt":"after-save-ready-cancel","ttlMs":10000}"#)
            #expect(await nativeCh.waitForReply(seq: 3)["status"] as? String == "app")
            await bridge.stop()
            await coordinator.stop()
            await gate.shutdown()
        }

        // Part E: Cancelling a launch lets the launch finish while the gate's refusal is still pending,
        //         and MUST emit EXACTLY ONE launchResult (never two)!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            await tv.setDispatchBehavior(.accept(switchTo: .native(.youtube)))
            let dispatchHold = HoldGate()
            await tv.setBeforeDispatch {
                await dispatchHold.enterAndWait()
            }
            let probe = TurnSaveProbe()
            let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
            let store = TestPairingStore()
            let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
            let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
            try await coordinator.resume(selected: testTarget, peer: channel)

            let refuseHold = HoldGate()
            let nativeCh = FakeNativeChannel()
            let bridge = NativeBridgeHost(
                coordinator: coordinator,
                target: testTarget,
                registry: testRegistry,
                generation: 1,
                channel: nativeCh,
                turnGate: gate,
                expectedLauncher: testLauncherURL,
                tileAppReader: {
                    let id = try! VizioAppIdentifier(appID: "17", namespace: 4, message: testLauncherURL)
                    return .observation(PanelObservation(reading: .smartCast(.app(id)),
                                                         identity: ReadingIdentity(sha256: "synthetic-hafa-id"),
                                                         arrivedAt: clock.now))
                },
                beforeCancelRefuse: {
                    // Hold case .cancel right before turnGate.refuse so finishLaunch runs to completion in between!
                    await refuseHold.enterAndWait()
                },
                now: clock.nowClosure(),
                schedule: clock.scheduler()
            )
            try await bridge.start()
            nativeCh.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"cancel-launch","ttlMs":10000}"#)
            #expect(await nativeCh.waitForReply(seq: 1)["status"] as? String == "app")
            nativeCh.sendChildJSON(#"{"op":"launch","seq":2,"generation":1,"attempt":"cancel-launch","app":"YouTube","ttlMs":10000}"#)
            await dispatchHold.waitEntered()

            // Send cancel and wait until case .cancel is paused with its gate refusal still pending.
            nativeCh.sendChildJSON(#"{"op":"cancel","seq":3,"generation":1,"targetSeq":2}"#)
            await refuseHold.waitEntered()

            // While case .cancel's gate refusal is STILL pending, let FakeTV.dispatch and finishLaunch finish!
            dispatchHold.release()
            await bridge.waitUntilIdle()

            // Now let case .cancel finish its gate refusal, then synchronize past seq 3 via a sequential
            // stop (seq 4) so any late duplicate reply from case .cancel has definitely been written.
            refuseHold.release()
            nativeCh.sendChildJSON(#"{"op":"stop","seq":4,"generation":1}"#)
            #expect(await nativeCh.waitForReply(seq: 4)["op"] as? String == "stopped")
            await bridge.waitUntilStopped()

            let snap = await gate.snapshot()
            #expect(snap.activeTurn == nil)
            #expect(snap.lastTurn?.outcome == .notSent)
            let repliesForLaunch = nativeCh.decodedSent().filter { ($0["seq"] as? Int) == 2 }
            #expect(repliesForLaunch.count == 1)
            #expect(repliesForLaunch.first?["status"] as? String == "notSent")
            #expect(await tv.sendCount == 0)

            await coordinator.stop()
            await gate.shutdown()
        }

        // Part F: Concurrent beginShutdown (stop() + EOF + second stop()) runs shutdown exactly once!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .launcher)
            let probe = TurnSaveProbe()
            let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: probe.function())
            let store = TestPairingStore()
            let coordinator = PairingCoordinator(store: store, launcher: testLauncher, nativeApps: testRegistry, gate: gate)
            let channel = VizioChannel(transport: tv, nativeApps: testRegistry)
            try await coordinator.resume(selected: testTarget, peer: channel)

            let nativeCh = FakeNativeChannel()
            let endCount = OSAllocatedUnfairLock<Int>(initialState: 0)
            let bridge = NativeBridgeHost(
                coordinator: coordinator,
                target: testTarget,
                registry: testRegistry,
                generation: 1,
                channel: nativeCh,
                turnGate: gate,
                expectedLauncher: testLauncherURL,
                tileAppReader: {
                    let id = try! VizioAppIdentifier(appID: "17", namespace: 4, message: testLauncherURL)
                    return .observation(PanelObservation(reading: .smartCast(.app(id)),
                                                         identity: ReadingIdentity(sha256: "synthetic-hafa-id"),
                                                         arrivedAt: clock.now))
                },
                now: clock.nowClosure(),
                schedule: clock.scheduler()
            )
            await bridge.observeEnd { _ in endCount.withLock { $0 += 1 } }
            try await bridge.start()
            nativeCh.sendChildJSON(#"{"op":"current","seq":1,"generation":1,"attempt":"shutdown-once","ttlMs":10000}"#)
            #expect(await nativeCh.waitForReply(seq: 1)["status"] as? String == "app")

            // Race parent stop, second parent stop, and child EOF concurrently while tileTurn needs markExternalSend!
            await withTaskGroup(of: Void.self) { group in
                group.addTask { await bridge.stop() }
                group.addTask { await bridge.stop() }
                group.addTask { nativeCh.sendChildEOF() }
            }
            #expect(nativeCh.closeCount == 1)
            #expect(endCount.withLock { $0 } == 1)
            let sessionEndedReplies = nativeCh.decodedSent().filter { ($0["op"] as? String) == "sessionEnded" }
            #expect(sessionEndedReplies.count <= 1)
            await coordinator.stop()
            await gate.shutdown()
        }
    }

    // 17. Daemon checks feed.event == event before automatic return send, and calls gate.shutdown() on exit.
    @Test
    func daemonChecksLaunchPendingEventFreshnessAndShutsDownGateOnExit() async throws {
        // Part A: Child advances feed.event while Daemon is suspended inside launchPending's last look -> 0 sends!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            let probe = TurnSaveProbe()
            let state = HarnessState()
            // Synchronously arm the power-read hold BEFORE emitState("launchPending") so Daemon cannot read past it.
            state.onStartOrRelaunch = {
                tv.armPowerReadHoldNow()
            }
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            // Advance the injected clock until launchPending's last look suspends inside power_mode.
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 80) {
                await tv.isHoldingPowerRead && state.latestHost?.actions.contains("start") == true
            })
            // While suspended, emit "ended" and wait until Daemon's HostFeed has finished consuming it.
            let host = try #require(state.latestHost)
            await host.emitStateAndWaitConsumed("ended")

            // Release the held last look (screen is still .home!) -> Daemon MUST refuse and send 0 PUTs!
            await tv.releasePowerReadHold()
            #expect(await waitCondition {
                let last = await gate.snapshot().lastTurn
                return last?.kind == .automaticReturn(attempt: 1) && last?.outcome == .notSent
            })
            #expect(await tv.sendCount == 0)
            runTask.cancel()
            await runTask.value
        }

        // Part B: Cancelling Daemon.run() calls gate.shutdown(), blocking further turns and stopping save retries.
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            let probe = TurnSaveProbe()
            await probe.script([.fail, .fail, .fail])
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe)
            let runTask = Task { await daemon.run() }

            #expect(await stepUntil(clock: clock) { await gate.snapshot().storageBlocked == true })
            let savesBeforeCancel = await probe.requests.count
            runTask.cancel()
            await runTask.value

            // Gate must now be shut down (refuses new turns as .busy, and 5 s retry timer is cancelled).
            #expect(await gate.take(.tile) == .refused(.busy))
            await clock.advance(by: .seconds(20))
            #expect(await probe.requests.count == savesBeforeCancel)
        }
    }

    // 18. Restored spent tries enforce the 60 s wait at start-up without new Turn.json fields,
    //     and calling gate.resetAutomaticTries() after three failed returns allows a new return.
    @Test
    func restoredAutomaticTriesEnforceWaitAndGateResetAllowsNewReturn() async throws {
        // Part A: Two tries restored from Turn.json -> nothing goes out before 60 s, then attempt 3 opens!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            let savedTurn = TurnRecord(
                id: "crashed-auto-2",
                turnNumber: 4,
                kind: .automaticReturn(attempt: 2),
                step: .sending,
                outcome: nil,
                reason: nil,
                pauseEnded: false,
                updatedAt: clock.wallNow
            )
            let bytes = try TurnFile(turn: savedTurn, lastPhoneAction: nil).encoded()
            let probe = TurnSaveProbe(initialBytes: bytes)
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, load: { bytes })
            #expect(await gate.snapshot().spentAutomaticTries == 2)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            // Even well past the 10 s restart hold (up to 59 s), nothing goes out before 60 s!
            for _ in 0..<118 { await clock.advance(by: .milliseconds(500)) } // 59.0 s
            #expect(await tv.sendCount == 0)

            // Past 60 s: attempt 3 sends once and confirms opened!
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 120) {
                let sends = await tv.sendCount
                let snap = await gate.snapshot()
                return sends == 1 && snap.activeTurn == nil &&
                    snap.lastTurn?.kind == .automaticReturn(attempt: 3) &&
                    snap.lastTurn?.outcome == .opened
            })
            runTask.cancel()
            await runTask.value
        }

        // Part B: Three failed automatic returns stop at 3; calling gate.resetAutomaticTries()
        //         directly (without leaving .home) immediately allows a fresh automatic return!
        do {
            let clock = TestClock()
            let tv = FakeTV(clock: clock, screen: .home)
            await tv.setDispatchBehavior(.accept(switchTo: nil))
            let probe = TurnSaveProbe()
            let state = HarnessState()
            state.autoActivateOnLaunchAccepted = false
            let (daemon, gate, _) = await makeDaemon(tv: tv, clock: clock, probe: probe, state: state)
            let runTask = Task { await daemon.run() }
            defer { runTask.cancel() }

            // Run through all 3 unconfirmed automatic returns (0 s, +15 s, +60 s).
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 100) {
                let sends = await tv.sendCount
                let accepted = state.latestHost?.actions.filter { $0 == "launchAccepted" }.count ?? 0
                return sends == 1 && accepted == 1
            })
            for _ in 0..<26 { await clock.advance(by: .milliseconds(500)) }
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 120) {
                let sends = await tv.sendCount
                let accepted = state.latestHost?.actions.filter { $0 == "launchAccepted" }.count ?? 0
                return sends == 2 && accepted == 2
            })
            for _ in 0..<110 { await clock.advance(by: .milliseconds(500)) }
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 400) {
                let sends = await tv.sendCount
                let snap = await gate.snapshot()
                return sends == 3 && snap.spentAutomaticTries == 3 && snap.activeTurn == nil
            })
            // 4th attempt is blocked while all 3 tries are spent.
            for _ in 0..<20 { await clock.advance(by: .milliseconds(500)) }
            #expect(await tv.sendCount == 3)

            // Reset tries on TurnGate directly while still on .home -> next return is allowed right away!
            await tv.setDispatchBehavior(.accept(switchTo: .launcher))
            state.latestHost?.setAutoActivate(true)
            await gate.resetAutomaticTries()
            #expect(await stepUntil(clock: clock, step: .milliseconds(50), maxSteps: 100) {
                let sends = await tv.sendCount
                let snap = await gate.snapshot()
                return sends == 4 && snap.activeTurn == nil &&
                    snap.lastTurn?.kind == .automaticReturn(attempt: 1) &&
                    snap.lastTurn?.outcome == .opened
            })
            runTask.cancel()
            await runTask.value
        }
    }
}

// MARK: - Hafa TV comes back by itself after its page went silent

/// `Turn.json` as it is after our page came up, or after a tile opened Jellyfin.
private func savedTurn(
    _ kind: TurnKind, outcome: TurnOutcome = .opened, launcherPage: Bool?, leftOnHome: Bool? = nil
) throws -> Data {
    let turn = TurnRecord(id: "before-restart", turnNumber: 7, kind: kind, step: .closed, outcome: outcome,
                          reason: nil, pauseEnded: false, updatedAt: Date(timeIntervalSince1970: 1_749_999_000))
    return try TurnFile(turn: turn, lastPhoneAction: nil, launcherPage: launcherPage, leftOnHome: leftOnHome).encoded()
}

private func opensHome(_ body: Data) -> Bool {
    String(decoding: body, as: UTF8.self).contains("synthetic-home")
}

@Suite(.timeLimit(.minutes(2)))
struct PageRecoveryDaemonTests {
    private let ourPage = try! savedTurn(.automaticReturn(attempt: 1), launcherPage: true)

    private struct Running {
        let clock: TestClock
        let tv: FakeTV
        let daemon: Daemon
        let gate: TurnGate
        let state: HarnessState
        let probe: TurnSaveProbe
        let host: FakeDaemonHost
        let task: Task<Void, Never>

        func pass(_ seconds: Int) async {
            for _ in 0..<(seconds * 2) { await clock.advance(by: .milliseconds(500)) }
        }
        func stop() async {
            task.cancel()
            await task.value
        }
    }

    /// A service that just started and finds the TV as it is, with `Turn.json` from before.
    private func start(
        _ screen: FakeTVScreen = .launcher, saved: Data?, phoneActions: [PhoneAction] = [],
        phoneHooks: PhoneActionHooks = .none, state: HarnessState = HarnessState()
    ) async throws -> Running {
        let clock = TestClock()
        let tv = FakeTV(clock: clock, screen: screen)
        let probe = TurnSaveProbe(initialBytes: saved)
        let (daemon, gate, _) = await makeDaemon(
            tv: tv, clock: clock, probe: probe, state: state, load: { saved },
            phoneActions: phoneActions, phoneHooks: phoneHooks
        )
        let task = Task { await daemon.run() }
        let host = try await waitForReadyHost(clock: clock, state: state)
        return Running(clock: clock, tv: tv, daemon: daemon, gate: gate, state: state, probe: probe, host: host, task: task)
    }

    @Test func silentPageIsOpenedAgainWithoutTheRemote() async throws {
        let run = try await start(.home, saved: nil)
        await run.tv.scriptDispatches([
            .accept(switchTo: .launcher), // Hafa TV, the first time
            .accept(switchTo: .home), .accept(switchTo: .launcher) // recovery
        ])
        #expect(await stepUntil(clock: run.clock) { run.host.actions.contains("match") })
        await run.pass(60)
        #expect(await run.tv.sendCount == 1, "a page that is alive is left alone")

        await run.host.emitStateAndWaitConsumed("pageEnded")
        await run.pass(14)
        #expect(await run.tv.sendCount == 1, "a short gap heals by itself")
        try #require(await stepUntil(clock: run.clock, step: .milliseconds(250), maxSteps: 40) {
            await run.tv.sendCount == 3
        })
        let bodies = await run.tv.sentBodies
        #expect(opensHome(bodies[1]))
        #expect(!opensHome(bodies[2]))
        #expect(await stepUntil(clock: run.clock) { run.host.actions.filter { $0 == "match" }.count == 2 })
        await run.gate.flushWrites()
        let turns = await run.probe.requests.compactMap { TurnFile.decoded(from: $0.payload)?.turn }
        #expect(turns.contains { $0.kind == .pageRecovery && $0.outcome == .opened })
        await run.pass(120)
        #expect(await run.tv.sendCount == 3, "one recovery is enough")
        await run.stop()
    }

    @Test func pageFromBeforeARestartIsOpenedAgain() async throws {
        // `nil`: the update from a version that didn't save whose page it is.
        for known in [true, nil] as [Bool?] {
            let run = try await start(saved: try savedTurn(.automaticReturn(attempt: 1), launcherPage: known))
            await run.tv.scriptDispatches([.accept(switchTo: .home), .accept(switchTo: .launcher)])
            await run.pass(13)
            #expect(await run.tv.sendCount == 0)
            #expect(await stepUntil(clock: run.clock) { run.host.actions.contains("match") })
            #expect(await run.tv.sendCount == 2)
            await run.stop()
        }
    }

    /// Jellyfin opened from our page can still read as the launcher address.
    @Test func jellyfinBehindOurAddressIsNeverClosed() async throws {
        // The turn also ends as `notSent` when its mark never came.
        for (marks, outcome) in [(true, TurnOutcome.unconfirmed), (false, .notSent)] {
            let state = HarnessState()
            state.marksTiles = marks
            let run = try await start(saved: ourPage, state: state)
            // A tile that releases Jellyfin in the TV's browser: no send of ours.
            let seq = run.host.sendTileCurrent(attempt: "film")
            #expect(await run.host.waitTileReply(seq: seq)["status"] as? String == "app")
            await run.pass(20)
            #expect(await run.gate.snapshot().lastTurn?.outcome == outcome)
            await run.host.emitStateAndWaitConsumed("pageEnded")
            await run.pass(300)
            #expect(await run.tv.sendCount == 0)
            await run.gate.flushWrites()
            let saved = try #require(await run.probe.savedBytes)
            await run.stop()

            // Nor after an update or restart in the middle of the film.
            let later = try await start(saved: saved)
            await later.pass(300)
            #expect(await later.tv.sendCount == 0)
            await later.stop()
        }
        let old = try await start(saved: try savedTurn(.tile, outcome: .unconfirmed, launcherPage: nil))
        await old.pass(120)
        #expect(await old.tv.sendCount == 0)
        await old.stop()
    }

    /// A tile that got no reading can't have opened anything, so the page behind it is still ours.
    @Test func pageWhoseTileGotNoReadingComesBack() async throws {
        let run = try await start(saved: ourPage)
        await run.tv.setScreen(.incompleteLauncherReply)
        let look = run.host.sendTileCurrent(attempt: "film")
        #expect(await run.host.waitTileReply(seq: look)["status"] as? String == "failed")
        await run.tv.setScreen(.launcher)
        await run.tv.scriptDispatches([.accept(switchTo: .home), .accept(switchTo: .launcher)])
        #expect(await stepUntil(clock: run.clock, step: .milliseconds(500)) { run.host.actions.contains("match") })
        #expect(await run.tv.sendCount == 2)
        await run.stop()
    }

    /// An app tile is a send of ours, so what's behind it is still our own page.
    @Test func pageLeftBehindByAnAppThatDidNotOpenComesBack() async throws {
        let run = try await start(saved: ourPage)
        await run.tv.scriptDispatches([
            .accept(switchTo: nil), .accept(switchTo: .home), .accept(switchTo: .launcher)
        ])
        let look = run.host.sendTileCurrent(attempt: "app")
        #expect(await run.host.waitTileReply(seq: look)["status"] as? String == "app")
        let launch = run.host.sendTileLaunch(attempt: "app", app: .youtube)
        #expect(await run.host.waitTileReply(seq: launch)["status"] as? String == "accepted")
        #expect(await stepUntil(clock: run.clock, step: .milliseconds(500)) { run.host.actions.contains("match") })
        #expect(await run.tv.sendCount == 3)
        await run.stop()
    }

    @Test func nothingElseOnTheTVIsEverClosed() async throws {
        let others: [FakeTVScreen] = [.off, .otherInput, .jellyfin, .web, .native(.netflix),
                                      .incompleteAppReply, .incompleteLauncherReply]
        for screen in others {
            let run = try await start(screen, saved: ourPage)
            await run.pass(90)
            #expect(await run.tv.sendCount == 0, "\(screen)")
            await run.stop()
        }
    }

    @Test func pauseHoldsItAndTheEndOfThePauseFreesIt() async throws {
        let state = HarnessState()
        state.isPaused = true
        let run = try await start(saved: ourPage, state: state)
        await run.pass(120)
        #expect(await run.tv.sendCount == 0)
        await run.tv.scriptDispatches([.accept(switchTo: .home), .accept(switchTo: .launcher)])
        state.isPaused = false
        await run.pass(13)
        #expect(await run.tv.sendCount == 0, "the quiet time starts again")
        #expect(await stepUntil(clock: run.clock) { await run.tv.sendCount == 2 })
        await run.stop()
    }

    @Test func someoneDecidingOnAPhoneIsNotOvertaken() async throws {
        let run = try await start(saved: ourPage, phoneActions: [.youtube])
        await run.tv.setDispatchBehavior(.accept(switchTo: nil))
        await run.pass(14)
        guard case .ticket = await run.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("no question on the phone"); return
        }
        await run.pass(13)
        #expect(await run.tv.sendCount == 0)
        #expect(await stepUntil(clock: run.clock) { await run.tv.sendCount == 1 }, "the question is over after 15 s")
        await run.stop()
    }

    @Test func theLastLookStopsItWhenAnythingChanged() async throws {
        // Another screen, a pause, or a fresh page, each only after the turn was saved.
        for change in ["app", "pause", "page"] {
            let run = try await start(saved: ourPage)
            await run.probe.setOnSaveCompleted { request in
                guard let turn = TurnFile.decoded(from: request.payload)?.turn,
                      turn.kind == .pageRecovery, turn.step == .sending else { return }
                switch change {
                case "app": await run.tv.setScreen(.native(.netflix))
                case "pause": run.state.isPaused = true
                default: await run.host.emitStateAndWaitConsumed("active")
                }
            }
            #expect(await stepUntil(clock: run.clock, step: .milliseconds(250)) {
                await run.gate.snapshot().lastTurn?.kind == .pageRecovery
            })
            await run.pass(30)
            #expect(await run.gate.snapshot().lastTurn?.outcome == .notSent, "\(change)")
            #expect(await run.tv.sendCount == 0, "\(change)")
            await run.stop()
        }
    }

    @Test func waitsGrowWhenTheTVDoesNotFollow() async throws {
        let run = try await start(saved: ourPage)
        await run.tv.setDispatchBehavior(.accept(switchTo: nil)) // accepted, and nothing happens
        let started = run.clock.now
        let sentAt = OSAllocatedUnfairLock<[Double]>(initialState: [])
        await run.tv.setAfterDispatch {
            let passed = started.duration(to: run.clock.now)
            sentAt.withLock { $0.append(Double(passed.components.seconds)) }
        }
        try #require(await stepUntil(clock: run.clock, step: .milliseconds(500), maxSteps: 3000) {
            sentAt.withLock { $0.count } == 6
        })
        let times = sentAt.withLock { $0 }
        let gaps = zip(times.dropFirst(), times).map { $0 - $1 }
        for (gap, wait) in zip(gaps, [30.0, 60, 120, 300, 300]) {
            // A busy Mac lets the test's clock run ahead of the daemon, so only the step has to be right.
            #expect(gap >= wait && gap < wait * 1.5, "\(gaps)")
        }
        await run.stop()
    }

    @Test func anUnreachableTVIsLeftAloneAndPickedUpWhenItIsBack() async throws {
        let run = try await start(saved: ourPage)
        await run.pass(5)
        await run.tv.setScreen(.unavailable)
        await run.pass(300)
        #expect(await run.tv.sendCount == 0)
        await run.tv.scriptDispatches([.accept(switchTo: .home), .accept(switchTo: .launcher)])
        await run.tv.setScreen(.launcher)
        #expect(await stepUntil(clock: run.clock, step: .milliseconds(500)) {
            run.state.latestHost?.actions.contains("match") == true
        })
        #expect(await run.tv.sendCount == 2)
        await run.stop()
    }

    /// Three tries from Vizio Home are enough when a person went there, but we did.
    @Test func hafaTVIsNotLeftOnVizioHome() async throws {
        let state = HarnessState()
        state.autoActivateOnLaunchAccepted = false
        let run = try await start(saved: ourPage, state: state)
        await run.tv.scriptDispatches([.accept(switchTo: .home)])
        await run.pass(480)
        #expect(await run.tv.sendCount > 4)
        await run.stop()
    }

    /// The network may still be out when the Mac comes back, so the tries go on after a restart too.
    @Test func vizioHomeThatWeOpenedIsRememberedOverARestart() async throws {
        let state = HarnessState()
        state.autoActivateOnLaunchAccepted = false
        let run = try await start(saved: ourPage, state: state)
        await run.tv.scriptDispatches([.accept(switchTo: .home)])
        await run.tv.setDispatchBehavior(.accept(switchTo: nil))
        #expect(await stepUntil(clock: run.clock, step: .milliseconds(500)) { await run.tv.sendCount == 4 })
        await run.pass(15)
        await run.gate.flushWrites()
        let ours = try #require(await run.probe.savedBytes)
        // Somebody opened an app: from then on Vizio Home is theirs, also for the next service.
        await run.tv.setScreen(.native(.netflix))
        await run.pass(10)
        await run.gate.flushWrites()
        let theirs = try #require(await run.probe.savedBytes)
        await run.stop()

        for (saved, goesOn) in [(ours, true), (theirs, false)] {
            let state = HarnessState()
            state.autoActivateOnLaunchAccepted = false
            let later = try await start(.home, saved: saved, state: state)
            await later.tv.setDispatchBehavior(.accept(switchTo: nil))
            await later.pass(300)
            let sends = await later.tv.sendCount
            #expect(goesOn ? sends > 3 : sends == 3, "\(sends)")
            await later.stop()
        }
    }

    /// Killed after Vizio Home was sent and before the TV showed it: the next service reads only the file.
    @Test func aServiceKilledDuringTheRecoveryStillWaitsForAQuestion() async throws {
        let state = HarnessState()
        state.autoActivateOnLaunchAccepted = false
        let run = try await start(saved: ourPage, state: state)
        await run.tv.setDispatchBehavior(.accept(switchTo: nil))
        try #require(await stepUntil(clock: run.clock, step: .milliseconds(250)) { await run.tv.sendCount == 1 })
        await run.pass(2)
        #expect(await run.gate.snapshot().activeTurn?.handle.kind == .pageRecovery, "still open")
        await run.gate.flushWrites()
        let left = try #require(await run.probe.savedBytes)
        await run.stop()

        let next = HarnessState()
        next.autoActivateOnLaunchAccepted = false
        let later = try await start(.home, saved: left, phoneActions: [.youtube], state: next)
        await later.tv.setDispatchBehavior(.accept(switchTo: nil))
        var asked = 0
        for _ in 0..<12 {
            let before = await later.tv.sendCount
            let question = Task { await later.daemon.phoneActions.handle(.ask(what: .youtube)) }
            await later.pass(5) // The next question comes while this one is still open.
            guard case .ticket = await question.value else { continue }
            asked += 1
            #expect(await later.tv.sendCount == before)
        }
        #expect(asked > 3)
        await later.stop()
    }

    /// Opening Hafa TV would throw the question away while somebody reads it.
    @Test func aQuestionOnAPhoneHoldsTheTriesFromVizioHomeToo() async throws {
        // After the first of the three tries, and after all of them.
        for sends in [2, 4] {
            let state = HarnessState()
            state.autoActivateOnLaunchAccepted = false
            let run = try await start(saved: ourPage, phoneActions: [.youtube], state: state)
            await run.tv.scriptDispatches([.accept(switchTo: .home)])
            #expect(await stepUntil(clock: run.clock, step: .milliseconds(500)) { await run.tv.sendCount == sends })
            var asked = 0
            for _ in 0..<60 {
                let before = await run.tv.sendCount
                // The clock has to go on for a question that finds the TV busy.
                let question = Task { await run.daemon.phoneActions.handle(.ask(what: .youtube)) }
                await run.pass(5) // The next question comes while this one is still open.
                guard case .ticket = await question.value else { continue }
                asked += 1
                #expect(await run.tv.sendCount == before)
            }
            #expect(asked > 20)
            let sent = await run.tv.sendCount
            await run.pass(360)
            #expect(await run.tv.sendCount > sent)
            await run.stop()
        }
    }

    /// A question between the last look and the turn would be closed while somebody reads it.
    @Test func aQuestionAskedWhileARecoveryStartsIsToldBusyAtOnce() async throws {
        let daemon = OSAllocatedUnfairLock<Daemon?>(initialState: nil)
        let answers = OSAllocatedUnfairLock<[(TurnRequest, SocketResponse)]>(initialState: [])
        let state = HarnessState()
        state.autoActivateOnLaunchAccepted = false
        let run = try await start(saved: ourPage, phoneActions: [.youtube], phoneHooks: PhoneActionHooks(beforeServiceTake: { request in
            guard let phone = await daemon.withLock({ $0 })?.phoneActions else { return }
            let answer = await phone.handle(.ask(what: .youtube))
            answers.withLock { $0.append((request, answer)) }
        }), state: state)
        daemon.withLock { $0 = run.daemon }
        await run.tv.scriptDispatches([.accept(switchTo: .home)])
        await run.tv.setDispatchBehavior(.accept(switchTo: nil))
        // The page's recovery, then the tries from the Vizio Home that it opened.
        #expect(await stepUntil(clock: run.clock, step: .milliseconds(500)) { await run.tv.sendCount == 3 })
        let heard = answers.withLock { $0 }
        #expect(heard.contains { $0.0 == .pageRecovery } && heard.contains { $0.0 == .automaticReturn })
        for (_, answer) in heard {
            guard case .refused(.busy) = answer else { Issue.record("\(answer)"); continue }
        }
        await run.stop()
    }

    @Test func aNewAddressOfThisMacStartsTheServiceAgainOnIt() async throws {
        let state = HarnessState()
        state.local = "10.0.0.10"
        let run = try await start(.jellyfin, saved: ourPage, state: state)
        await run.pass(20)
        #expect(state.connectionCount == 1)
        #expect(state.reports.last?.screen == .jellyfin)
        state.local = "10.0.0.77"
        #expect(await stepUntil(clock: run.clock, step: .milliseconds(250)) { state.connectionCount == 2 })
        await run.pass(10)
        #expect(state.connectionCount == 2)
        // The old address is no longer Jellyfin's. The screen is only unknown, never ours.
        #expect(state.reports.last?.screen == .unknown)
        #expect(await run.tv.sendCount == 0)
        await run.stop()
    }
}
