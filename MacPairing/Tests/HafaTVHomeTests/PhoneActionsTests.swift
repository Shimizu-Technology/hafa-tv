import Darwin
import Foundation
import os
import Testing
@testable import HafaTVHome
import HafaTVOperator
import HafaTVOperatorPairing
@testable import HafaTVPairing

// Synthetic fixtures and injected clocks only. No real waiting, no live TV.
private let phoneTarget = try! Target(
    stableID: "synthetic-phone-tv",
    model: "V655-G9",
    leafSHA256: Data(repeating: 11, count: 32)
)
private let phoneLauncher = try! FixedLauncher(host: "launcher.example.test")
private let phoneLauncherURL = "https://launcher.example.test:8754/"
private let phoneJellyfinURL = "http://10.0.0.10:8753/web/index.html"
private let phoneToken = try! PairingToken(bytes: Data("synthetic-phone-token".utf8))
private let phoneFirmware = "synthetic-fw-s3"
private let phoneRuntime = try! VizioAppIdentifier(appID: "17", namespace: 4)
private let phoneHome = try! VizioAppIdentifier(appID: "synthetic-home", namespace: 4, message: "https://home.example.test/")
private let phoneYouTube = try! VizioAppIdentifier(appID: "synthetic-yt", namespace: 2)
private let phoneNetflix = try! VizioAppIdentifier(appID: "synthetic-nf", namespace: 3)
private let phoneSpotify = try! VizioAppIdentifier(appID: "synthetic-sp", namespace: 5)
private let phoneParamount = try! VizioAppIdentifier(appID: "synthetic-pp", namespace: 6)

private let phoneRegistry = try! VerifiedNativeAppRegistry(
    target: phoneTarget,
    firmware: phoneFirmware,
    runtime: [phoneRuntime],
    mappings: [
        .youtube: try! VerifiedNativeAppMapping(firmware: phoneFirmware, launch: phoneYouTube, readback: [phoneYouTube]),
        .netflix: try! VerifiedNativeAppMapping(firmware: phoneFirmware, launch: phoneNetflix, readback: [phoneNetflix]),
        .spotify: try! VerifiedNativeAppMapping(firmware: phoneFirmware, launch: phoneSpotify, readback: [phoneSpotify]),
        .paramountPlus: try! VerifiedNativeAppMapping(firmware: phoneFirmware, launch: phoneParamount, readback: [phoneParamount])
    ],
    recordedHome: phoneHome
)
// Notice Hulu, Disney+, Peacock and Starz are intentionally NOT recorded in phoneRegistry.
private let phoneContext = FavoriteAppsContext(registry: phoneRegistry, status: .recorded)
private let phoneLocation = Location(address: "192.0.2.60", port: 7345)

private enum PhoneTestError: Error { case diskFull }

// MARK: - Deterministic Injected Clock (keeps wall & monotonic perfectly aligned)

private final class PhoneTestClock: @unchecked Sendable {
    private struct Entry {
        let id: UInt64
        let fireAt: ContinuousClock.Instant
        var cancelled: Bool
        let action: @Sendable () async -> Void
    }

    private final class Handle: TurnTimerHandle, @unchecked Sendable {
        private let id: UInt64
        private weak var clock: PhoneTestClock?
        init(id: UInt64, clock: PhoneTestClock) { self.id = id; self.clock = clock }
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
    /// Waits for work that needs no clock, such as the last look and the send of a phone's turn.
    private var beforeStep: (@Sendable () async -> Void)?

    init(
        start: ContinuousClock.Instant = ContinuousClock.now,
        wallStart: Date = Date(timeIntervalSince1970: 1_760_000_000)
    ) {
        self.current = start
        self.wall = wallStart
    }

    var now: ContinuousClock.Instant { lock.withLock { current } }
    var wallNow: Date { lock.withLock { wall } }
    /// Time passes without anybody waking up for it.
    func shiftNow(by duration: Duration) { lock.withLock { current += duration } }
    func shiftWall(by seconds: TimeInterval) { lock.withLock { wall = wall.addingTimeInterval(seconds) } }
    func nowClosure() -> @Sendable () -> ContinuousClock.Instant { { [self] in self.now } }
    func wallClosure() -> @Sendable () -> Date { { [self] in self.wallNow } }
    func scheduler() -> TurnTimerScheduler { { [self] delay, action in self.schedule(after: delay, action: action) } }

    func cancellableSleep(_ duration: Duration) async {
        guard duration > .zero else { await Task.yield(); return }
        if Task.isCancelled { return }
        let state = OSAllocatedUnfairLock<(
            handle: (any TurnTimerHandle)?,
            cont: CheckedContinuation<Void, Never>?,
            done: Bool
        )>(initialState: (nil, nil, false))

        await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                let resumeNow: Bool = state.withLock { s in
                    if s.done || Task.isCancelled {
                        s.done = true
                        return true
                    }
                    s.cont = cont
                    self.lock.withLock {
                        self.activeSleeps += 1
                        self.awake = max(0, self.awake - 1)
                    }
                    s.handle = self.schedule(after: duration) {
                        let c: CheckedContinuation<Void, Never>? = state.withLock { s in
                            guard !s.done else { return nil }
                            s.done = true
                            s.handle = nil
                            defer { s.cont = nil }
                            return s.cont
                        }
                        if c != nil { self.woke() }
                        c?.resume()
                    }
                    return false
                }
                if resumeNow { cont.resume() }
            }
        } onCancel: {
            let (h, c): ((any TurnTimerHandle)?, CheckedContinuation<Void, Never>?) = state.withLock { s in
                guard !s.done else { return (nil, nil) }
                s.done = true
                let h = s.handle
                let c = s.cont
                s.handle = nil
                s.cont = nil
                return (h, c)
            }
            if c != nil { self.woke() }
            h?.cancel()
            c?.resume()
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

    func setBeforeStep(_ wait: @escaping @Sendable () async -> Void) { lock.withLock { beforeStep = wait } }

    func advance(by duration: Duration) async {
        if let wait = lock.withLock({ beforeStep }) { await wait() }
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
                // After `shiftNow` a timer can be overdue. It fires late; the clock never runs back to it.
                let delta = current.duration(to: due.fireAt)
                if delta > .zero {
                    current = due.fireAt
                    wall = wall.addingTimeInterval(Self.seconds(delta))
                }
                return due
            }
            guard let due = next else { break }
            await due.action()
            await MainActor.run {}
            await waitUntilSleeping()
        }
        lock.withLock {
            let remaining = current.duration(to: target)
            if remaining > .zero {
                current = target
                wall = wall.addingTimeInterval(Self.seconds(remaining))
            }
        }
        await MainActor.run {}
        await waitUntilSleeping()
    }

    private static func seconds(_ d: Duration) -> TimeInterval {
        Double(d.components.seconds) + Double(d.components.attoseconds) / 1e18
    }
}

private final class StepGate: @unchecked Sendable {
    private let state = OSAllocatedUnfairLock<(
        entered: Bool,
        released: Bool,
        waiters: [CheckedContinuation<Void, Never>],
        releaseCont: CheckedContinuation<Void, Never>?
    )>(initialState: (false, false, [], nil))

    func enterAndWait() async {
        await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                let (done, waiters): (Bool, [CheckedContinuation<Void, Never>]) = state.withLock { s in
                    s.entered = true
                    let w = s.waiters
                    s.waiters.removeAll()
                    if s.released || Task.isCancelled { return (true, w) }
                    s.releaseCont = cont
                    return (false, w)
                }
                for w in waiters { w.resume() }
                if done { cont.resume() }
            }
        } onCancel: {
            self.release()
        }
    }

    func enterAndWaitIgnoringCancel() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let (done, waiters): (Bool, [CheckedContinuation<Void, Never>]) = state.withLock { s in
                s.entered = true
                let w = s.waiters
                s.waiters.removeAll()
                if s.released { return (true, w) }
                s.releaseCont = cont
                return (false, w)
            }
            for w in waiters { w.resume() }
            if done { cont.resume() }
        }
    }

    func waitEntered() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let already: Bool = state.withLock { s in
                if s.entered { return true }
                s.waiters.append(cont)
                return false
            }
            if already { cont.resume() }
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

private func waitFor(timeout: Duration = .seconds(3), _ condition: @Sendable () async -> Bool) async -> Bool {
    if await condition() { return true }
    let deadline = ContinuousClock.now + timeout
    while ContinuousClock.now < deadline {
        await Task.yield()
        if await condition() { return true }
        try? await Task.sleep(for: .milliseconds(1))
    }
    return await condition()
}

private func stepClock(
    _ clock: PhoneTestClock,
    step: Duration = .milliseconds(50),
    maxSteps: Int = 300,
    until condition: @Sendable () async -> Bool
) async -> Bool {
    if await condition() { return true }
    for _ in 0..<maxSteps {
        await clock.advance(by: step)
        if await condition() { return true }
    }
    // Saving and reading take real time, and a busy Mac may still be at it when the steps are used up.
    return await waitFor(condition)
}

// MARK: - Fake Storage, Pause Store, Fake TV & Fake Daemon Host

private actor FakeTurnStore {
    enum Mode: Sendable { case succeed, fail, hold }
    private(set) var savedBytes: Data?
    private(set) var requests: [TurnSaveRequest] = []
    private var defaultMode: Mode = .succeed
    private var scripted: [Mode] = []
    private var held: [(TurnSaveRequest, CheckedContinuation<Result<Void, Error>, Never>)] = []
    private var holdWaiters: [CheckedContinuation<TurnSaveRequest, Never>] = []

    init(initialBytes: Data? = nil) { self.savedBytes = initialBytes }
    func setDefault(_ mode: Mode) { defaultMode = mode }
    func script(_ list: [Mode]) { scripted = list }

    func waitForHeld() async -> TurnSaveRequest {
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
            cont.resume(returning: .failure(PhoneTestError.diskFull))
        }
    }

    func record(_ request: TurnSaveRequest) async throws {
        requests.append(request)
        let mode = scripted.isEmpty ? defaultMode : scripted.removeFirst()
        switch mode {
        case .succeed:
            savedBytes = request.payload
        case .fail:
            throw PhoneTestError.diskFull
        case .hold:
            let outcome: Result<Void, Error> = await withCheckedContinuation { cont in
                held.append((request, cont))
                let w = holdWaiters
                holdWaiters.removeAll()
                for waiter in w { waiter.resume(returning: request) }
            }
            try outcome.get()
        }
    }

    nonisolated func saveFunction() -> TurnSaveFunction {
        { [self] req in try await self.record(req) }
    }
}

private final class FakePauseStore: @unchecked Sendable {
    private let lock = NSLock()
    private var until: Date?
    private var readCalls = 0
    private var writeCalls = 0
    private var clearCalls = 0
    private var failSet = false
    private var failClear = false
    private var failRead = false
    private var setHoldGate: StepGate?

    init(until: Date? = nil) { self.until = until }

    var currentUntil: Date? { lock.withLock { until } }
    var reads: Int { lock.withLock { readCalls } }
    var writes: Int { lock.withLock { writeCalls } }
    var clears: Int { lock.withLock { clearCalls } }
    func setFail(set: Bool = false, clear: Bool = false, read: Bool = false) {
        lock.withLock { failSet = set; failClear = clear; failRead = read }
    }
    func setBlockOnWrite(_ gate: StepGate?) { lock.withLock { setHoldGate = gate } }
    func resetReadCount() { lock.withLock { readCalls = 0 } }
    func resetWriteCounts() { lock.withLock { writeCalls = 0; clearCalls = 0 } }
    func setDirect(_ date: Date?) { lock.withLock { until = date } }

    func read() throws -> Date? {
        try lock.withLock {
            readCalls += 1
            if failRead { throw PhoneTestError.diskFull }
            return until
        }
    }

    func set(_ date: Date) throws {
        let gate: StepGate? = lock.withLock {
            writeCalls += 1
            defer { setHoldGate = nil }
            return setHoldGate
        }
        if let gate {
            // Blocking wait on a background thread (mimics F_FULLFSYNC blocking disk I/O).
            let sem = DispatchSemaphore(value: 0)
            Task.detached {
                await gate.enterAndWait()
                sem.signal()
            }
            sem.wait()
        }
        try lock.withLock {
            if failSet { throw PhoneTestError.diskFull }
            until = date
        }
    }

    func clear() throws {
        try lock.withLock {
            clearCalls += 1
            if failClear { throw PhoneTestError.diskFull }
            until = nil
        }
    }

    func isPaused(at now: Date) throws -> Bool {
        try (read() ?? .distantPast) > now
    }
}

private enum FakeScreen: Sendable, Equatable {
    case off
    case otherInput
    case home
    case bootHome
    case launcher
    case jellyfin
    case web
    case native(NativeApp)
    case unknownApp(String)
    case incompleteAppReply
    case unavailable
    case pairingDenied
}

private enum FakeDispatchMode: Sendable {
    case accept(switchTo: FakeScreen?)
    case dropAfterPUT(switchTo: FakeScreen?)
    case failBeforeClaim
    case advanceBeforeClaim(Duration)
    case refuse
    /// Takes the request, and answers only when the gate opens.
    case answerAfter(StepGate)
}

private actor FakePhoneTV: LaunchTransport {
    nonisolated let leafSHA256 = phoneTarget.leafSHA256

    private let clock: PhoneTestClock
    private var busy = false
    private(set) var screen: FakeScreen
    private(set) var dispatchMode: FakeDispatchMode = .accept(switchTo: nil)
    private var scriptedDispatches: [FakeDispatchMode] = []
    private(set) var sendCount = 0
    private(set) var sentBodies: [Data] = []
    private(set) var keys: [RemoteKey] = []
    private(set) var appReadCount = 0
    private var readHoldGate: StepGate?
    private var beforeAppRead: (@Sendable (Int) async -> FakeScreen?)?

    init(clock: PhoneTestClock, screen: FakeScreen) {
        self.clock = clock
        self.screen = screen
    }

    func setScreen(_ next: FakeScreen) { screen = next }
    func setDispatchMode(_ mode: FakeDispatchMode) { dispatchMode = mode }
    func scriptDispatches(_ modes: [FakeDispatchMode]) { scriptedDispatches = modes }
    func setReadHold(_ gate: StepGate?) { readHoldGate = gate }
    func setBeforeAppRead(_ hook: (@Sendable (Int) async -> FakeScreen?)?) { beforeAppRead = hook }
    func resetReadCount() { appReadCount = 0 }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        return try await performExchange(request)
    }

    func performExchange(_ request: VizioRequest) async throws -> Data {
        if request.path == "/state/device/deviceinfo" {
            let body = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-s3","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-phone-tv"}}}}"#
            return Data(body.utf8)
        }
        if request.path == PanelReader.powerPath {
            if let hold = readHoldGate {
                readHoldGate = nil
                await hold.enterAndWait()
                try Task.checkCancellation()
            }
            if screen == .pairingDenied { return Data(#"{"STATUS":{"RESULT":"PAIRING_DENIED"}}"#.utf8) }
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
            if let hook = beforeAppRead, let override = await hook(appReadCount) {
                screen = override
            }
            return try currentAppResponse()
        }
        throw PairingFailure.unavailable
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        return try await performDispatch(request, window: window)
    }

    func performDispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        let mode = scriptedDispatches.isEmpty ? dispatchMode : scriptedDispatches.removeFirst()
        defer {
            if window.wasClaimed, let key = RemoteKey.allCases.first(where: { (try? $0.body()) == request.body }) {
                keys.append(key)
            }
        }
        switch mode {
        case .refuse:
            guard window.claim() else { throw PairingFailure.unavailable }
            sendCount += 1
            return Data(#"{"STATUS":{"RESULT":"INVALID_PARAMETER"}}"#.utf8)
        case .answerAfter(let gate):
            guard window.claim() else { throw PairingFailure.unavailable }
            sendCount += 1
            await gate.enterAndWait()
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
        case .failBeforeClaim:
            throw PairingFailure.unavailable
        case .advanceBeforeClaim(let delay):
            await clock.advance(by: delay)
            guard window.claim() else { throw PairingFailure.unavailable }
            sendCount += 1
            if let body = request.body { sentBodies.append(body) }
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
        case .dropAfterPUT(let next):
            guard window.claim() else { throw PairingFailure.unavailable }
            sendCount += 1
            if let body = request.body { sentBodies.append(body) }
            if let next { screen = next }
            throw DispatchUncertain()
        case .accept(let next):
            guard window.claim() else { throw PairingFailure.unavailable }
            sendCount += 1
            if let body = request.body { sentBodies.append(body) }
            if let next { screen = next }
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
        }
    }

    func close() {}

    private func currentAppResponse() throws -> Data {
        switch screen {
        case .unavailable:
            throw PairingFailure.unavailable
        case .pairingDenied:
            return Data(#"{"STATUS":{"RESULT":"PAIRING_DENIED"}}"#.utf8)
        case .off, .otherInput:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{}}}"#.utf8)
        case .home:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"https://home.example.test/"}}}"#.utf8)
        case .bootHome:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"{\"app\":\"home\"}"}}}"#.utf8)
        case .launcher:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"https://launcher.example.test:8754/"}}}"#.utf8)
        case .jellyfin:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"http://10.0.0.10:8753/web/index.html"}}}"#.utf8)
        case .web:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":""}}}"#.utf8)
        case .native(let app):
            let id: VizioAppIdentifier
            switch app {
            case .youtube: id = phoneYouTube
            case .netflix: id = phoneNetflix
            case .spotify: id = phoneSpotify
            case .paramountPlus: id = phoneParamount
            default: id = phoneYouTube
            }
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"\#(id.appID)","NAME_SPACE":\#(id.namespace),"MESSAGE":""}}}"#.utf8)
        case .unknownApp(let name):
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"\#(name)","NAME_SPACE":9,"MESSAGE":""}}}"#.utf8)
        case .incompleteAppReply:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-yt","NAME_SPACE":2}},"ITEMS":[{"VALUE":{"APP_ID":"synthetic-yt","NAME_SPACE":2}}]}"#.utf8)
        }
    }
}

private actor PhoneReaderTransport: VizioTransport {
    nonisolated let leafSHA256 = phoneTarget.leafSHA256
    private let tv: FakePhoneTV
    private var busy = false
    private(set) var busyErrors = 0
    private var holdGate: StepGate?
    private var ignoreCancelOnHold = false

    init(_ tv: FakePhoneTV) { self.tv = tv }
    func setHold(_ gate: StepGate?, ignoreCancel: Bool = false) {
        holdGate = gate
        ignoreCancelOnHold = ignoreCancel
    }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !busy else {
            busyErrors += 1
            throw PairingFailure.busy
        }
        busy = true
        defer { busy = false }
        if request.path == PanelReader.powerPath, let hold = holdGate {
            let keepIgnoringCancel = ignoreCancelOnHold
            holdGate = nil
            ignoreCancelOnHold = false
            if keepIgnoringCancel {
                await hold.enterAndWaitIgnoringCancel()
            } else {
                await hold.enterAndWait()
            }
            try Task.checkCancellation()
        }
        return try await tv.performExchange(request)
    }

    func close() {}
}

private actor SinglePhoneLaunchTransport: LaunchTransport {
    nonisolated let leafSHA256 = phoneTarget.leafSHA256
    private let tv: FakePhoneTV
    private var busy = false
    private(set) var busyErrors = 0

    init(_ tv: FakePhoneTV) { self.tv = tv }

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
private final class FakePairingStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: Entry] = [:]

    init() {
        entries[phoneTarget.account] = .credential(Record(
            account: phoneTarget.account,
            model: phoneTarget.model,
            leafSHA256: phoneTarget.leafSHA256,
            clientID: UUID(),
            token: phoneToken.bytes
        ))
    }

    func read(_ account: String) throws -> Entry? { lock.withLock { entries[account] } }
    func insert(_ record: Record) throws { lock.withLock { entries[record.account] = .credential(record) } }
    func replace(_ account: String, with entry: Entry) throws { lock.withLock { entries[account] = entry } }
    func delete(_ account: String) throws { lock.withLock { entries[account] = nil } }
}

private final class FakeTileChannel: NativeBridgeChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<NativeBridgeOutput>.Continuation?
    private var sentLines: [Data] = []
    private var waiters: [Int: [CheckedContinuation<Data, Never>]] = [:]
    private var isClosed = false

    var exitedCleanly: Bool { lock.withLock { isClosed } }

    func launch() throws -> AsyncStream<NativeBridgeOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: NativeBridgeOutput.self)
        lock.withLock { continuation = cont }
        return stream
    }

    private static func decode(_ data: Data) -> [String: Any]? {
        let trimmed = data.last == 0x0a ? Data(data.dropLast()) : data
        return try? JSONSerialization.jsonObject(with: trimmed) as? [String: Any]
    }

    func send(_ line: Data) -> Bool {
        let seq = Self.decode(line)?["seq"] as? Int
        let (ok, pending): (Bool, [CheckedContinuation<Data, Never>]) = lock.withLock {
            guard !isClosed else { return (false, []) }
            sentLines.append(line)
            return (true, seq.flatMap { waiters.removeValue(forKey: $0) } ?? [])
        }
        for w in pending { w.resume(returning: line) }
        return ok
    }

    func waitForReply(seq: Int) async -> [String: Any] {
        let data: Data = await withCheckedContinuation { cont in
            let existing: Data? = lock.withLock {
                if let match = sentLines.first(where: { (Self.decode($0)?["seq"] as? Int) == seq }) {
                    return match
                }
                waiters[seq, default: []].append(cont)
                return nil
            }
            if let existing { cont.resume(returning: existing) }
        }
        return Self.decode(data) ?? [:]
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
}

private final class FakePhoneDaemonHost: DaemonHostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var revision = 0
    private var autoActivateOnLaunchAccepted: Bool
    private let clock: PhoneTestClock
    let nativeChannel = FakeTileChannel()
    let nativeBridge: NativeBridgeHost
    private var nextSeq = 0

    init(
        coordinator: PairingCoordinator,
        tileReader: PanelReader,
        gate: TurnGate,
        clock: PhoneTestClock,
        autoActivateOnLaunchAccepted: Bool = true
    ) {
        self.clock = clock
        self.autoActivateOnLaunchAccepted = autoActivateOnLaunchAccepted
        let readTile: @Sendable () async -> TileAppRead = {
            do { return .observation(try await tileReader.readCurrentAppObserved()) }
            catch PairingFailure.pairingRejected { return .pairingRejected }
            catch let e as PairingFailure { return .failed(e) }
            catch { return .failed(.unavailable) }
        }
        self.nativeBridge = NativeBridgeHost(
            coordinator: coordinator,
            target: phoneTarget,
            registry: phoneRegistry,
            generation: 1,
            channel: nativeChannel,
            turnGate: gate,
            expectedLauncher: phoneLauncherURL,
            tileAppReader: readTile,
            now: clock.nowClosure(),
            schedule: clock.scheduler()
        )
    }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: HostOutput.self)
        lock.withLock { continuation = cont }
        Task { [nativeBridge] in
            try? await nativeBridge.start()
            self.emitState("idle")
        }
        return stream
    }

    func emitState(_ state: String, extra: String = "") {
        let rev: Int = lock.withLock {
            revision += 1
            return revision
        }
        let cont = lock.withLock { continuation }
        cont?.yield(.line(Data("{\"revision\":\(rev),\"state\":\"\(state)\"\(extra)}".utf8)))
    }

    func send(_ line: Data) -> Bool {
        guard let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let action = obj["action"] as? String else { return true }
        switch action {
        case "start", "relaunch":
            emitState("launchPending")
        case "launchAccepted":
            emitState("waiting")
            if autoActivateOnLaunchAccepted {
                _ = clock.scheduler()(.milliseconds(10)) { [weak self] in
                    self?.emitState("comparing", extra: ",\"comparison\":\"abcdef012345\"")
                }
            }
        case "match":
            emitState("active")
        case "launchNotSent":
            emitState("ended")
        case "stop":
            break
        default:
            break
        }
        return true
    }

    func requestTileCurrent(attempt: String, ttlMs: Int = 5000) async -> String? {
        let seq: Int = lock.withLock { nextSeq += 1; return nextSeq }
        nativeChannel.sendChildJSON("{\"op\":\"current\",\"seq\":\(seq),\"generation\":1,\"attempt\":\"\(attempt)\",\"ttlMs\":\(ttlMs)}")
        return await nativeChannel.waitForReply(seq: seq)["status"] as? String
    }

    func requestTileLaunch(attempt: String, app: NativeApp, ttlMs: Int = 5000) async -> String? {
        let seq: Int = lock.withLock { nextSeq += 1; return nextSeq }
        nativeChannel.sendChildJSON("{\"op\":\"launch\",\"seq\":\(seq),\"generation\":1,\"attempt\":\"\(attempt)\",\"app\":\"\(app.rawValue)\",\"ttlMs\":\(ttlMs)}")
        return await nativeChannel.waitForReply(seq: seq)["status"] as? String
    }

    func observeTileProof(_ observation: PanelObservation, jellyfin: String) async {
        await nativeBridge.observeTileProof(observation, jellyfin: jellyfin)
    }

    func close() async {
        let cont: AsyncStream<HostOutput>.Continuation? = lock.withLock {
            defer { continuation = nil }
            return continuation
        }
        cont?.finish()
        await nativeBridge.stop()
        await nativeBridge.waitUntilStopped()
    }

    var exitedCleanly: Bool { true }
}

private func makeTicketIDs() -> @Sendable () -> String {
    let counter = OSAllocatedUnfairLock<Int>(initialState: 0)
    return {
        let n = counter.withLock { c -> Int in c += 1; return c }
        return String(format: "%032x", n)
    }
}

private func makeConnection(
    tv: FakePhoneTV,
    phoneTransport: PhoneReaderTransport,
    store: FakePairingStore,
    gate: TurnGate,
    clock: PhoneTestClock
) async throws -> Connection {
    let coordinator = PairingCoordinator(
        store: store,
        launcher: phoneLauncher,
        nativeApps: phoneRegistry,
        gate: gate
    )
    let launchTransport = SinglePhoneLaunchTransport(tv)
    let pollTransport = PhoneReaderTransport(tv)
    let tileTransport = PhoneReaderTransport(tv)
    let channel = VizioChannel(transport: launchTransport, nativeApps: phoneRegistry)
    try await coordinator.resume(selected: phoneTarget, peer: channel)
    let pollReader = PanelReader(token: phoneToken, now: clock.nowClosure()) { pollTransport }
    let tileReader = PanelReader(token: phoneToken, now: clock.nowClosure()) { tileTransport }
    let phoneReader = PanelReader(token: phoneToken, now: clock.nowClosure()) { phoneTransport }
    return Connection(
        location: phoneLocation,
        context: phoneContext,
        home: phoneHome,
        coordinator: coordinator,
        reader: pollReader,
        tileReader: tileReader,
        phoneReader: phoneReader
    )
}

private struct Harness {
    let clock: PhoneTestClock
    let tv: FakePhoneTV
    let phoneTransport: PhoneReaderTransport
    let turnStore: FakeTurnStore
    let pauseStore: FakePauseStore
    let pairingStore: FakePairingStore
    let gate: TurnGate
    let daemon: Daemon
    let daemonTask: Task<Void, Never>
    let latestHost: OSAllocatedUnfairLock<FakePhoneDaemonHost?>
    let connectCount: OSAllocatedUnfairLock<Int>

    @MainActor
    static func start(
        screen: FakeScreen = .launcher,
        phoneActions: [PhoneAction] = [.return, .youtube, .netflix, .hulu],
        phoneActionsIgnored: Bool = false,
        remoteKeys: [RemoteKey] = [],
        clock: PhoneTestClock = PhoneTestClock(),
        turnStore: FakeTurnStore = FakeTurnStore(),
        pauseStore: FakePauseStore = FakePauseStore(),
        initialTurnBytes: Data? = nil,
        socketConfig: ControlSocketConfig? = nil,
        connectBehavior: (@Sendable (Int, TurnGate) async throws -> Connection?)? = nil,
        autoActivate: Bool = true,
        phoneLog: @escaping @Sendable (String) -> Void = { _ in },
        hooks: PhoneActionHooks = .none
    ) async -> Harness {
        let tv = FakePhoneTV(clock: clock, screen: screen)
        let phoneTransport = PhoneReaderTransport(tv)
        let pairingStore = FakePairingStore()
        let latestHost = OSAllocatedUnfairLock<FakePhoneDaemonHost?>(initialState: nil)
        let connectCount = OSAllocatedUnfairLock<Int>(initialState: 0)
        let gate = TurnGate(
            load: { initialTurnBytes },
            now: clock.nowClosure(),
            wallNow: clock.wallClosure(),
            schedule: clock.scheduler(),
            save: turnStore.saveFunction()
        )
        // A phone's turn has 1 s from its last look to its send. On a busy Mac the clock must not use
        // that up. A turn that the test holds is waited for once.
        let held = OSAllocatedUnfairLock<TurnHandle?>(initialState: nil)
        clock.setBeforeStep {
            @Sendable func preparing() async -> TurnHandle? {
                guard let turn = await gate.snapshot().activeTurn, case .phone = turn.handle.kind,
                      turn.step == .taken || turn.step == .sending(saved: false) || turn.step == .sending(saved: true),
                      held.withLock({ $0 }) != turn.handle else { return nil }
                return turn.handle
            }
            guard let turn = await preparing() else { return }
            if await !waitFor(timeout: .seconds(1), { await preparing() != turn }) { held.withLock { $0 = turn } }
        }
        let runtime = DaemonRuntime(
            now: clock.nowClosure(),
            wallNow: clock.wallClosure(),
            schedule: clock.scheduler(),
            sleep: { d in await clock.cancellableSleep(d) },
            connect: { g in
                let n = connectCount.withLock { c -> Int in c += 1; return c }
                if let custom = connectBehavior, let conn = try await custom(n, g) {
                    return conn
                }
                return try await makeConnection(tv: tv, phoneTransport: phoneTransport, store: pairingStore, gate: g, clock: clock)
            },
            makeHost: { conn, g in
                let host = FakePhoneDaemonHost(
                    coordinator: conn.coordinator,
                    tileReader: conn.tileReader ?? conn.reader,
                    gate: g,
                    clock: clock,
                    autoActivateOnLaunchAccepted: autoActivate
                )
                latestHost.withLock { $0 = host }
                return host
            },
            isPaused: { now in try pauseStore.isPaused(at: now) },
            publishStatus: { _ in },
            clearNowStatus: {},
            launcherURL: phoneLauncherURL,
            jellyfinURL: { _ in phoneJellyfinURL },
            reconfirmDevice: {},
            readPause: { try pauseStore.read() },
            setPause: { try pauseStore.set($0) },
            clearPause: { try pauseStore.clear() },
            phoneActions: phoneActions,
            phoneActionsIgnored: phoneActionsIgnored,
            remoteKeys: remoteKeys,
            socketConfig: socketConfig,
            nextTicketID: makeTicketIDs(),
            phoneLog: phoneLog,
            phoneHooks: hooks
        )
        let daemon = Daemon(gate: gate, runtime: runtime)
        let task = Task { @MainActor in await daemon.run() }
        return Harness(
            clock: clock,
            tv: tv,
            phoneTransport: phoneTransport,
            turnStore: turnStore,
            pauseStore: pauseStore,
            pairingStore: pairingStore,
            gate: gate,
            daemon: daemon,
            daemonTask: task,
            latestHost: latestHost,
            connectCount: connectCount
        )
    }

    func waitConnectedAndPolled() async {
        let hostReady = await waitFor {
            guard let host = self.host() else { return false }
            return await host.nativeBridge.state == .running
        }
        #expect(hostReady)
        let ready = await waitFor {
            if case .state(let s) = await daemon.phoneActions.handle(.state) {
                return s.reading.age != nil
            }
            return false
        }
        #expect(ready)
    }

    func host() -> FakePhoneDaemonHost? {
        latestHost.withLock { $0 }
    }

    func state() async -> WireState {
        guard case .state(let s) = await daemon.phoneActions.handle(.state) else {
            fatalError("expected state response")
        }
        return s
    }

    func stop() async {
        daemonTask.cancel()
        await daemonTask.value
    }
}

// MARK: - Tests

@Suite(.serialized,
       .timeLimit(.minutes(2)))
struct PhoneActionsTests {

    @MainActor
    @Test func stateAnswersFromMemoryOnlyAndCoversAllOnValuesPauseAndOneHourExpiry() async throws {
        let clock = PhoneTestClock()
        let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(15 * 60))
        let h = await Harness.start(
            screen: .launcher,
            phoneActions: [.return, .youtube, .netflix, .hulu],
            clock: clock,
            pauseStore: pauseStore
        )
        await h.waitConnectedAndPolled()

        // Hulu is configured in phoneActions, but NOT recorded in phoneRegistry -> never listed!
        var st = await h.state()
        #expect(st.actions == ["return", "YouTube", "Netflix"])
        #expect(!st.actions.contains("Hulu"))
        #expect(st.reading.on == .web) // launcher address, child still idle -> web, not live
        #expect(st.live == false)
        #expect(st.pause?.left == 900_000)

        // state() must answer strictly from memory: zero TV reads and zero Pause.json reads.
        let readsBefore = await h.tv.appReadCount
        pauseStore.resetReadCount()
        _ = await h.state()
        _ = await h.state()
        #expect(await h.tv.appReadCount == readsBefore)
        #expect(pauseStore.reads == 0)

        // Child active on exact launcher -> live Hafa TV ("hafaTV").
        h.host()?.emitState("active")
        #expect(await stepClock(clock, step: .milliseconds(50)) { (await h.state()).live == true })
        st = await h.state()
        #expect(st.reading.on == .hafaTV)
        #expect(st.reading.app == nil)
        #expect(st.live == true)

        // Verify remaining ON values via daemon poll.
        let checks: [(FakeScreen, WireOn, String?)] = [
            (.native(.netflix), .app, "Netflix"),
            (.native(.spotify), .unknown, nil), // Recorded, but not in phoneActions: an older control page doesn't know it.
            (.jellyfin, .web, nil),
            (.web, .web, nil),
            (.home, .vizioHome, nil),
            (.bootHome, .vizioHome, nil),
            (.unknownApp("other-app"), .unknown, nil),
            (.otherInput, .otherInput, nil),
            (.off, .off, nil)
        ]
        for (fakeScreen, expectedOn, expectedApp) in checks {
            await h.tv.setScreen(fakeScreen)
            let ok = await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
                (await h.state()).reading.on == expectedOn
            }
            #expect(ok, "expected reading.on == \(expectedOn) for \(fakeScreen)")
            let current = await h.state()
            #expect(current.reading.app == expectedApp)
        }

        // Complete one phone action, then verify `last` stays for 59m59s and clears at 1h0m0s.
        await h.tv.setScreen(.native(.netflix))
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) { (await h.state()).reading.on == .app })
        await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))
        guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket"); await h.stop(); return
        }
        guard case .result(let goRes) = await h.daemon.phoneActions.handle(.go(ticket: ticket.id)) else {
            Issue.record("expected go result"); await h.stop(); return
        }
        #expect(goRes.outcome == .working)
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
            (await h.state()).last?.outcome == .opened
        })
        await clock.advance(by: .seconds(3598))
        #expect((await h.state()).last?.id == ticket.id)
        await clock.advance(by: .seconds(3))
        #expect((await h.state()).last == nil)
        // Even after disappearing from state.last, repeating go(id) still hits Row 1 (never sends again).
        guard case .result(let lateGo) = await h.daemon.phoneActions.handle(.go(ticket: ticket.id)) else {
            Issue.record("expected result"); await h.stop(); return
        }
        #expect(lateGo.outcome == .opened)
        #expect(await h.tv.sendCount == 1)

        await h.stop()
    }

    @MainActor
    @Test func laterAppsAreNamedAndOpenedOnceListed() async throws {
        let clock = PhoneTestClock()
        let h = await Harness.start(
            screen: .launcher,
            phoneActions: [.return, .spotify, .paramountPlus, .starz],
            clock: clock
        )
        await h.waitConnectedAndPolled()
        // Starz is listed but was never recorded, so no phone offers it.
        #expect(await h.state().actions == ["return", "Spotify", "Paramount+"])
        #expect(await h.daemon.phoneActions.handle(.ask(what: .starz)) == .refused(.notListed))
        h.host()?.emitState("active")
        #expect(await stepClock(clock, step: .milliseconds(50)) { (await h.state()).live == true })

        await h.tv.setDispatchMode(.accept(switchTo: .native(.paramountPlus)))
        guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .paramountPlus)) else {
            Issue.record("expected ticket"); await h.stop(); return
        }
        _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
            (await h.state()).last?.outcome == .opened
        })
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
            (await h.state()).reading.app == "Paramount+"
        })
        #expect(await h.state().last?.what == "Paramount+")
        #expect(await h.tv.sendCount == 1)
        await h.stop()
    }

    /// Music plays for hours and nobody presses a key. The TV shows an app all that time, recorded or
    /// not, so nothing is ever sent to it. Only the TV's own Home brings Hafa TV back.
    @MainActor
    @Test(arguments: [FakeScreen.native(.spotify), .native(.paramountPlus), .unknownApp("synthetic-starz")])
    fileprivate func anOpenAppIsLeftAloneForHours(_ app: FakeScreen) async throws {
        let clock = PhoneTestClock()
        let h = await Harness.start(screen: .launcher, phoneActions: [.return, .spotify, .paramountPlus], clock: clock)
        await h.waitConnectedAndPolled()
        h.host()?.emitState("active")
        #expect(await stepClock(clock, step: .milliseconds(50)) { (await h.state()).live == true })

        // Hafa TV was on the screen, then somebody opened the app and its page is gone.
        await h.tv.setScreen(app)
        h.host()?.emitState("pageEnded")
        for _ in 0..<8 {
            for _ in 0..<5 { await clock.advance(by: .seconds(1)) }
            clock.shiftNow(by: .seconds(3600))
            clock.shiftWall(by: 3600)
        }
        for _ in 0..<30 { await clock.advance(by: .seconds(1)) }
        #expect(await h.state().live == false)
        #expect(await h.tv.sendCount == 0)

        await h.tv.setDispatchMode(.accept(switchTo: .launcher))
        await h.tv.setScreen(.home)
        #expect(await stepClock(clock, step: .milliseconds(250), maxSteps: 80) { await h.tv.sendCount == 1 })
        await h.stop()
    }

    @MainActor
    @Test func askRateLimitTicketCapTimeoutIncompleteAndTurnDuringAsk() async throws {
        let clock = PhoneTestClock()
        let h = await Harness.start(
            screen: .native(.netflix),
            phoneActions: [.return, .youtube, .netflix, .hulu],
            clock: clock
        )
        await h.waitConnectedAndPolled()

        // Unrecorded app (Hulu) and unlisted app (Disney+) both refuse notListed.
        #expect(await h.daemon.phoneActions.handle(.ask(what: .hulu)) == .refused(.notListed))
        #expect(await h.daemon.phoneActions.handle(.ask(what: .disneyPlus)) == .refused(.notListed))

        // Already open app refuses alreadyOpen.
        #expect(await h.daemon.phoneActions.handle(.ask(what: .netflix)) == .refused(.alreadyOpen))

        // Rate limit: second ask within 1 s refuses tooSoon.
        #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.tooSoon))

        // Off, otherInput, incomplete reading all refuse with exact codes.
        await clock.advance(by: .seconds(1))
        await h.tv.setScreen(.off)
        #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.off))

        await clock.advance(by: .seconds(1))
        await h.tv.setScreen(.otherInput)
        #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.otherInput))

        await clock.advance(by: .seconds(1))
        await h.tv.setScreen(.incompleteAppReply)
        #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.failed))

        // 8 active tickets cap (1 s apart); 9th refuses tooSoon.
        await h.tv.setScreen(.native(.netflix))
        var issuedIDs: [String] = []
        for _ in 0..<8 {
            await clock.advance(by: .seconds(1))
            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            #expect(t.question == true)
            #expect(t.on == .app && t.app == "Netflix")
            #expect(t.left == 15_000)
            issuedIDs.append(t.id)
        }
        await clock.advance(by: .seconds(1))
        #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.tooSoon))

        // Advance past expiry of the oldest ticket -> ask succeeds again.
        await clock.advance(by: .seconds(15))

        // Ask 6 s timeout when TV hangs on read.
        let hangGate = StepGate()
        await h.phoneTransport.setHold(hangGate)
        let hangingAsk = Task { await h.daemon.phoneActions.handle(.ask(what: .youtube)) }
        await hangGate.waitEntered()
        await clock.advance(by: .seconds(6))
        #expect(await hangingAsk.value == .refused(.unreachable))
        hangGate.release()

        await h.stop()

        // Turn during `ask`: another turn starts AND finishes while ask is reading -> refuses busy, no ticket!
        let clock2 = PhoneTestClock()
        let askHold = StepGate()
        let h2 = await Harness.start(
            screen: .native(.netflix),
            phoneActions: [.return, .youtube],
            clock: clock2,
            hooks: PhoneActionHooks(onAskBeforeRead: { await askHold.enterAndWait() })
        )
        await h2.waitConnectedAndPolled()
        let racingAsk = Task { await h2.daemon.phoneActions.handle(.ask(what: .youtube)) }
        await askHold.waitEntered()

        // A turn takes and closes completely before ask's TV read runs.
        guard case .taken(let otherTurn) = await h2.gate.take(.tile) else {
            Issue.record("expected tile turn"); await h2.stop(); return
        }
        #expect(await h2.gate.refuse(for: otherTurn, reason: .cancelled))
        askHold.release()

        #expect(await racingAsk.value == .refused(.busy))
        #expect(await h2.tv.sendCount == 0)
        await h2.stop()
    }

    @MainActor
    @Test func everyRowOfSection4GoTableAndNeverTwoSendsForOneTicket() async throws {
        let clock = PhoneTestClock()
        let h = await Harness.start(
            screen: .launcher,
            phoneActions: [.return, .youtube, .netflix],
            clock: clock
        )
        await h.waitConnectedAndPolled()
        h.host()?.emitState("active")
        #expect(await stepClock(clock, step: .milliseconds(50)) { (await h.state()).live == true })

        // Row 5: unknown 32-hex ID -> mayHaveSent, what: null, 0 sends.
        let foreignID = "abcdef0123456789abcdef0123456789"
        guard case .result(let row5) = await h.daemon.phoneActions.handle(.go(ticket: foreignID)) else {
            Issue.record("expected row 5"); await h.stop(); return
        }
        #expect(row5.outcome == .mayHaveSent && row5.what == nil && row5.pauseEnded == false)
        #expect(await h.tv.sendCount == 0)

        // Row 4a: expired ticket (past 15 s, within 1 min retention) -> expired, 0 sends; past 1 min -> Row 5 mayHaveSent.
        guard case .ticket(let expTicket) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket"); await h.stop(); return
        }
        #expect(expTicket.question == false && expTicket.on == .hafaTV && expTicket.app == nil)
        await clock.advance(by: .seconds(16))
        guard case .result(let row4Exp) = await h.daemon.phoneActions.handle(.go(ticket: expTicket.id)) else {
            Issue.record("expected row 4 expired"); await h.stop(); return
        }
        #expect(row4Exp.outcome == .expired && row4Exp.what == "YouTube" && row4Exp.age == 1000)
        await clock.advance(by: .seconds(60))
        guard case .result(let afterRetention) = await h.daemon.phoneActions.handle(.go(ticket: expTicket.id)) else {
            Issue.record("expected row 5 after retention"); await h.stop(); return
        }
        #expect(afterRetention.outcome == .mayHaveSent && afterRetention.what == nil)
        #expect(await h.tv.sendCount == 0)

        // Row 3 -> Row 1 (working) -> Row 2 (other ID while open) -> Row 1 (opened) -> Row 4b (cancelled ticket).
        guard case .ticket(let ticketA) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket A"); await h.stop(); return
        }
        await clock.advance(by: .seconds(1))
        guard case .ticket(let ticketB) = await h.daemon.phoneActions.handle(.ask(what: .netflix)) else {
            Issue.record("expected ticket B"); await h.stop(); return
        }

        // Hold TV off YouTube initially so turn A stays open while we check Row 1 & Row 2.
        await h.tv.setDispatchMode(.accept(switchTo: nil))
        guard case .result(let row3) = await h.daemon.phoneActions.handle(.go(ticket: ticketA.id)) else {
            Issue.record("expected row 3"); await h.stop(); return
        }
        #expect(row3.outcome == .working && row3.what == "YouTube")

        // Row 1 while working: repeat go(A) returns working, never sends twice.
        guard case .result(let row1Working) = await h.daemon.phoneActions.handle(.go(ticket: ticketA.id)) else {
            Issue.record("expected row 1 working"); await h.stop(); return
        }
        #expect(row1Working.outcome == .working && row1Working.id == ticketA.id)

        // Row 2 while turn A is open: go(B) and go(foreign) both return busy!
        guard case .result(let row2B) = await h.daemon.phoneActions.handle(.go(ticket: ticketB.id)) else {
            Issue.record("expected row 2 B"); await h.stop(); return
        }
        #expect(row2B.outcome == .busy && row2B.what == "Netflix")
        guard case .result(let row2Foreign) = await h.daemon.phoneActions.handle(.go(ticket: foreignID)) else {
            Issue.record("expected row 2 foreign"); await h.stop(); return
        }
        #expect(row2Foreign.outcome == .busy && row2Foreign.what == nil)

        // Switch TV to YouTube so turn A confirms opened.
        #expect(await waitFor { await h.tv.sendCount == 1 })
        await h.tv.setScreen(.native(.youtube))
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
            (await h.state()).last?.outcome == .opened
        })

        // Row 1 after close: repeat go(A) returns opened, still only 1 send!
        guard case .result(let row1Closed) = await h.daemon.phoneActions.handle(.go(ticket: ticketA.id)) else {
            Issue.record("expected row 1 closed"); await h.stop(); return
        }
        #expect(row1Closed.outcome == .opened && row1Closed.what == "YouTube")

        // Row 4b after A closed: B was cancelled by A's turn -> changed ("The TV changed first. Nothing was sent.").
        guard case .result(let row4Cancelled) = await h.daemon.phoneActions.handle(.go(ticket: ticketB.id)) else {
            Issue.record("expected row 4 cancelled"); await h.stop(); return
        }
        #expect(row4Cancelled.outcome == .changed && row4Cancelled.what == "Netflix")
        #expect(await h.tv.sendCount == 1)

        await h.stop()
    }

    @MainActor
    @Test func walkThrough1TwoPhonesAtOnceAndWalkThrough2HomePressed() async throws {
        // Walk-through 1: Two phones at once -> one send, B gets busy then changed.
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(screen: .native(.netflix), phoneActions: [.return, .youtube, .netflix], clock: clock)
            await h.waitConnectedAndPolled()
            await h.tv.setDispatchMode(.accept(switchTo: nil))

            guard case .ticket(let a) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected A"); await h.stop(); return
            }
            await clock.advance(by: .seconds(1))
            guard case .ticket(let b) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
                Issue.record("expected B"); await h.stop(); return
            }

            guard case .result(let goA) = await h.daemon.phoneActions.handle(.go(ticket: a.id)) else {
                Issue.record("expected goA"); await h.stop(); return
            }
            #expect(goA.outcome == .working)

            guard case .result(let goBWhileBusy) = await h.daemon.phoneActions.handle(.go(ticket: b.id)) else {
                Issue.record("expected goB busy"); await h.stop(); return
            }
            #expect(goBWhileBusy.outcome == .busy)

            #expect(await waitFor { await h.tv.sendCount == 1 })
            await h.tv.setScreen(.native(.youtube))
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 30) {
                (await h.state()).last?.outcome == .opened
            })

            guard case .result(let goBAfter) = await h.daemon.phoneActions.handle(.go(ticket: b.id)) else {
                Issue.record("expected goB changed"); await h.stop(); return
            }
            #expect(goBAfter.outcome == .changed)
            #expect(await h.tv.sendCount == 1)
            await h.stop()
        }

        // Walk-through 2a: Home pressed before the last look -> reading differs, nothing sent.
        do {
            let clock = PhoneTestClock()
            let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(3600))
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock,
                pauseStore: pauseStore
            )
            await h.waitConnectedAndPolled()

            guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            await h.tv.setScreen(.home)
            _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 30) {
                (await h.state()).last?.outcome == .changed
            })
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }

        // Walk-through 2b: Home pressed right after send -> unconfirmed after 10 s, then automatic return opens Hafa TV.
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock
            )
            await h.waitConnectedAndPolled()
            // PUT is sent, TV switches to Vizio Home (never YouTube).
            await h.tv.setDispatchMode(.accept(switchTo: .home))

            guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
            #expect(await waitFor { await h.tv.sendCount == 1 })

            // The automatic return may already follow within these 10 s.
            await h.tv.setDispatchMode(.accept(switchTo: .launcher))
            // Advance 10 s -> phone turn closes unconfirmed.
            await clock.advance(by: .seconds(10))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 20) {
                (await h.state()).last?.outcome == .unconfirmed
            })

            // Automatic return now takes its own turn on Vizio Home and opens Hafa TV.
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 60) {
                (await h.state()).live == true
            })
            #expect(await h.tv.sendCount == 2) // 1 YouTube + 1 automatic return
            await h.stop()
        }
    }

    @MainActor
    @Test func walkThrough3ReturnFromNetflixWhilePausedRefusedAfterPauseAndNoSendCases() async throws {
        // 3a: Return from Netflix while paused AND automatic return had 3 spent tries.
        do {
            let clock = PhoneTestClock()
            let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(3600))
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.return, .youtube],
                clock: clock,
                pauseStore: pauseStore
            )
            await h.waitConnectedAndPolled()
            // Script: Return sends Vizio Home -> TV goes to .home -> automatic return sends launcher -> TV goes to .launcher.
            await h.tv.scriptDispatches([.accept(switchTo: .home), .accept(switchTo: .launcher)])

            guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
                Issue.record("expected return ticket"); await h.stop(); return
            }
            #expect(ticket.question == true && ticket.on == .app && ticket.app == "Netflix")

            _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
                (await h.state()).last?.outcome == .throughHome
            })
            let afterReturn = await h.state()
            #expect(afterReturn.last?.pauseEnded == true)
            #expect(afterReturn.pause == nil)
            #expect(pauseStore.currentUntil == nil)

            // Automatic return now takes its own turn and brings Hafa TV live.
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 60) {
                (await h.state()).live == true
            })
            #expect(await h.tv.sendCount == 2)
            await h.stop()
        }

        // 3b: Return refused after pause ended (TV changed before last look) -> 0 sends, pauseEnded: true, pause gone!
        do {
            let clock = PhoneTestClock()
            let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(3600))
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.return],
                clock: clock,
                pauseStore: pauseStore
            )
            await h.waitConnectedAndPolled()

            guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
                Issue.record("expected return ticket"); await h.stop(); return
            }
            await h.tv.setScreen(.native(.youtube))
            _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 40) {
                (await h.state()).last?.outcome == .changed
            })
            let st = await h.state()
            #expect(st.last?.pauseEnded == true)
            #expect(st.pause == nil)
            #expect(pauseStore.currentUntil == nil)
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }

        // 3c: Deleting Pause.json fails -> nothing sent, pause stays in force, pauseEnded: false.
        do {
            let clock = PhoneTestClock()
            let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(3600))
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.return],
                clock: clock,
                pauseStore: pauseStore
            )
            await h.waitConnectedAndPolled()

            guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
                Issue.record("expected return ticket"); await h.stop(); return
            }
            pauseStore.setFail(clear: true)
            _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 40) {
                (await h.state()).last?.outcome == .notSent
            })
            let st = await h.state()
            #expect(st.last?.pauseEnded == false)
            #expect(pauseStore.currentUntil != nil)
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }

        // 3d: Return on live Hafa TV while paused -> question: false, ends pause, 0 sends, alreadyLive!
        do {
            let clock = PhoneTestClock()
            let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(3600))
            let h = await Harness.start(
                screen: .launcher,
                phoneActions: [.return],
                clock: clock,
                pauseStore: pauseStore
            )
            await h.waitConnectedAndPolled()
            h.host()?.emitState("active")
            #expect(await stepClock(clock, step: .milliseconds(50)) { (await h.state()).live == true })

            guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
                Issue.record("expected live return ticket"); await h.stop(); return
            }
            #expect(ticket.question == false && ticket.on == .hafaTV)
            _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 40) {
                (await h.state()).last?.outcome == .alreadyLive
            })
            let st = await h.state()
            #expect(st.last?.pauseEnded == true)
            #expect(pauseStore.currentUntil == nil)
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }

        // 3e: Return on Vizio Home while paused & 3 automatic tries spent -> 0 Return sends, throughHome, auto return recovers!
        do {
            let clock = PhoneTestClock()
            // Restore a Turn.json where automatic return already spent 3 tries.
            let exhaustedFile = TurnFile(
                turn: TurnRecord(
                    id: "auto-3", turnNumber: 3, kind: .automaticReturn(attempt: 3),
                    step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
                ),
                lastPhoneAction: nil
            )
            let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(3600))
            let h = await Harness.start(
                screen: .home,
                phoneActions: [.return],
                clock: clock,
                pauseStore: pauseStore,
                initialTurnBytes: try exhaustedFile.encoded()
            )
            await h.waitConnectedAndPolled()
            // Wait out the 10 s restart hold from the recovered open auto turn.
            await clock.advance(by: .seconds(11))
            #expect((await h.gate.snapshot()).spentAutomaticTries == 3)

            guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
                Issue.record("expected home return ticket"); await h.stop(); return
            }
            #expect(ticket.question == true && ticket.on == .vizioHome)
            await h.tv.setDispatchMode(.accept(switchTo: .launcher))
            _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 40) {
                (await h.state()).last?.outcome == .throughHome
            })
            #expect((await h.state()).last?.pauseEnded == true)
            // Return sent 0 PUTs; automatic return got its 3 tries back and now opens Hafa TV (1 PUT total).
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 60) {
                (await h.state()).live == true
            })
            #expect(await h.tv.sendCount == 1)
            await h.stop()
        }
    }

    @MainActor
    @Test func walkThrough4ReturnAfterJellyfinAsksThenReturnsThroughHome() async throws {
        let clock = PhoneTestClock()
        // TV reads exact launcher URL, but child is NOT active (Jellyfin is showing).
        let h = await Harness.start(
            screen: .launcher,
            phoneActions: [.return],
            clock: clock
        )
        await h.waitConnectedAndPolled()
        h.host()?.emitState("confirmedJellyfin")
        #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 20) {
            let st = await h.state()
            return st.reading.on == .web && st.live == false
        })

        guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
            Issue.record("expected return ticket after Jellyfin"); await h.stop(); return
        }
        #expect(ticket.question == true && ticket.on == .web && ticket.app == nil)

        await h.tv.scriptDispatches([.accept(switchTo: .home), .accept(switchTo: .launcher)])
        _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
            (await h.state()).last?.outcome == .throughHome
        })
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 60) {
            (await h.state()).live == true
        })
        #expect(await h.tv.sendCount == 2)
        await h.stop()
    }

    @MainActor
    @Test func walkThrough5DaemonKilledAtEveryStepIncludingPauseEndedAfterSendingSaved() async throws {
        // Kill 1: Before `sending` is saved -> 0 sends, restart -> repeated go gets mayHaveSent.
        do {
            let clock = PhoneTestClock()
            let turnStore = FakeTurnStore()
            let beforeSaveGate = StepGate()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock,
                turnStore: turnStore,
                hooks: PhoneActionHooks(beforeBeginSending: { _ in await beforeSaveGate.enterAndWait() })
            )
            await h.waitConnectedAndPolled()

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            await beforeSaveGate.waitEntered()
            // Simulate kill before beginSending wrote Turn.json (cancellation wakes the gate).
            await h.stop()
            #expect(await h.tv.sendCount == 0)
            #expect(await turnStore.savedBytes == nil)

            // Restart fresh daemon from saved bytes (nil): repeated go gets mayHaveSent, gate not held shut.
            let h2 = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock,
                initialTurnBytes: await turnStore.savedBytes
            )
            await h2.waitConnectedAndPolled()
            guard case .result(let res) = await h2.daemon.phoneActions.handle(.go(ticket: t.id)) else {
                Issue.record("expected mayHaveSent"); await h2.stop(); return
            }
            #expect(res.outcome == .mayHaveSent && res.what == nil)
            #expect((await h2.state()).busy == false)
            #expect(await h2.tv.sendCount == 0)
            await h2.stop()
        }

        // Kill 2 (User Note #2): Return while paused killed RIGHT AFTER `sending` is saved, BEFORE send!
        // Restart must hold gate for 10 s, report `unconfirmed` AND `pauseEnded: true`, and never send!
        do {
            let clock = PhoneTestClock()
            let turnStore = FakeTurnStore()
            let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(3600))
            let afterSaveGate = StepGate()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.return],
                clock: clock,
                turnStore: turnStore,
                pauseStore: pauseStore,
                hooks: PhoneActionHooks(afterSendingSaved: { _ in await afterSaveGate.enterAndWait() })
            )
            await h.waitConnectedAndPolled()

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
                Issue.record("expected return ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            await afterSaveGate.waitEntered()

            // Verify Turn.json on disk ALREADY holds step == .sending and pauseEnded == true before any send.
            let bytes = try #require(await turnStore.savedBytes)
            let decoded = try #require(TurnFile.decoded(from: bytes))
            #expect(decoded.turn?.step == .sending)
            #expect(decoded.turn?.pauseEnded == true)
            #expect(decoded.lastPhoneAction?.pauseEnded == true)
            #expect(pauseStore.currentUntil == nil)

            // Kill daemon right here (cancellation wakes the gate after stop begins).
            await h.stop()
            #expect(await h.tv.sendCount == 0)

            // Restart fresh daemon from the exact saved bytes.
            let h2 = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.return],
                clock: clock,
                pauseStore: pauseStore,
                initialTurnBytes: bytes
            )
            await h2.waitConnectedAndPolled()
            let st = await h2.state()
            #expect(st.busy == true) // 10 s restart hold active
            #expect(st.pause == nil)
            #expect(st.last?.id == t.id)
            #expect(st.last?.outcome == .unconfirmed)
            #expect(st.last?.pauseEnded == true)

            guard case .result(let repeatGo) = await h2.daemon.phoneActions.handle(.go(ticket: t.id)) else {
                Issue.record("expected unconfirmed repeat"); await h2.stop(); return
            }
            #expect(repeatGo.outcome == .unconfirmed && repeatGo.pauseEnded == true && repeatGo.what == "return")
            #expect(await h2.tv.sendCount == 0)

            // After 10 s restart hold ends, gate opens and never replays the old turn.
            await clock.advance(by: .seconds(10))
            #expect((await h2.state()).busy == false)
            #expect(await h2.tv.sendCount == 0)
            await h2.stop()
        }

        // Kill 3: After send claimed, before close saved -> 1 send, restart -> unconfirmed + 10 s hold, never 2nd send.
        do {
            let clock = PhoneTestClock()
            let turnStore = FakeTurnStore()
            let afterSendGate = StepGate()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock,
                turnStore: turnStore,
                hooks: PhoneActionHooks(afterSend: { _, _ in await afterSendGate.enterAndWait() })
            )
            await h.waitConnectedAndPolled()
            await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            await afterSendGate.waitEntered()
            #expect(await h.tv.sendCount == 1)

            let bytes = try #require(await turnStore.savedBytes)
            await h.stop()

            let h2 = await Harness.start(
                screen: .native(.youtube),
                phoneActions: [.youtube],
                clock: clock,
                initialTurnBytes: bytes
            )
            await h2.waitConnectedAndPolled()
            #expect((await h2.state()).busy == true)
            guard case .result(let repeatGo) = await h2.daemon.phoneActions.handle(.go(ticket: t.id)) else {
                Issue.record("expected unconfirmed"); await h2.stop(); return
            }
            #expect(repeatGo.outcome == .unconfirmed && repeatGo.what == "YouTube")
            #expect(await h2.tv.sendCount == 0) // fresh TV instance: 0 additional sends (total 1 across crash)
            await h2.stop()
        }

        // Kill 4: After close saved (`opened`) -> restart preserves saved result, gate open immediately.
        do {
            let clock = PhoneTestClock()
            let turnStore = FakeTurnStore()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock,
                turnStore: turnStore
            )
            await h.waitConnectedAndPolled()
            await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
                (await h.state()).last?.outcome == .opened
            })
            await h.gate.flushWrites()
            let bytes = try #require(await turnStore.savedBytes)
            await h.stop()

            let h2 = await Harness.start(
                screen: .native(.youtube),
                phoneActions: [.youtube],
                clock: clock,
                initialTurnBytes: bytes
            )
            await h2.waitConnectedAndPolled()
            #expect((await h2.state()).busy == false)
            #expect((await h2.state()).last?.outcome == .opened)
            guard case .result(let repeatGo) = await h2.daemon.phoneActions.handle(.go(ticket: t.id)) else {
                Issue.record("expected opened"); await h2.stop(); return
            }
            #expect(repeatGo.outcome == .opened)
            #expect(await h2.tv.sendCount == 0)
            await h2.stop()
        }
    }

    @MainActor
    @Test func walkThrough6ReplyLostAndPhoneAsksAgain() async throws {
        let clock = PhoneTestClock()
        let h = await Harness.start(
            screen: .native(.netflix),
            phoneActions: [.youtube],
            clock: clock
        )
        await h.waitConnectedAndPolled()
        await h.tv.setDispatchMode(.accept(switchTo: nil))

        guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket"); await h.stop(); return
        }
        // First go succeeds (suppose reply was lost on the phone).
        _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
        // Phone checks state -> sees its ID working; repeats go(ticket) -> working, never a second send.
        #expect((await h.state()).last?.id == ticket.id)
        #expect((await h.state()).last?.outcome == .working)
        guard case .result(let retryWorking) = await h.daemon.phoneActions.handle(.go(ticket: ticket.id)) else {
            Issue.record("expected working"); await h.stop(); return
        }
        #expect(retryWorking.outcome == .working)

        #expect(await waitFor { await h.tv.sendCount == 1 })
        await h.tv.setScreen(.native(.youtube))
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 30) {
            (await h.state()).last?.outcome == .opened
        })
        guard case .result(let retryOpened) = await h.daemon.phoneActions.handle(.go(ticket: ticket.id)) else {
            Issue.record("expected opened"); await h.stop(); return
        }
        #expect(retryOpened.outcome == .opened)
        #expect(await h.tv.sendCount == 1)
        await h.stop()
    }

    @MainActor
    @Test func negativeClaimAt1Point1sAndTicketDeadlineDuringSend() async throws {
        // 1.1 s delay between last look and claim -> LaunchWindow refuses, 0 sends.
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock
            )
            await h.waitConnectedAndPolled()
            await h.tv.setDispatchMode(.advanceBeforeClaim(.milliseconds(1100)))

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 30) {
                (await h.state()).last?.outcome == .notSent
            })
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }

        // Ticket at 14.8 s when last look completes; transport advances 0.3 s past 15.0 s -> refused, 0 sends, expired!
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock
            )
            await h.waitConnectedAndPolled()
            await h.tv.setDispatchMode(.advanceBeforeClaim(.milliseconds(300)))

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            await clock.advance(by: .milliseconds(14_800))
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 30) {
                (await h.state()).last?.outcome == .expired
            })
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }
    }

    @MainActor
    @Test func negativeTVDropsConnectionAfterPUTConfirmsAcrossReconnectOrUnconfirmed() async throws {
        // Case A: TV drops connection right after PUT, switches to YouTube, daemon reconnects within 10 s -> confirmed opened!
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock
            )
            await h.waitConnectedAndPolled()
            await h.tv.setDispatchMode(.dropAfterPUT(switchTo: .native(.youtube)))

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 80) {
                (await h.state()).last?.outcome == .opened
            })
            #expect(await h.tv.sendCount == 1)
            #expect(h.connectCount.withLock { $0 } >= 2) // reconnected!
            await h.stop()
        }

        // Case B: TV drops connection after PUT and never switches to YouTube -> closes unconfirmed at 10 s, never retries!
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock
            )
            await h.waitConnectedAndPolled()
            await h.tv.setDispatchMode(.dropAfterPUT(switchTo: .native(.netflix)))

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            // The ten seconds for the proof start when the TV's side is done, not with the send.
            #expect(await waitFor { await h.gate.snapshot().activeTurn?.step == .sent(answered: true) })
            await clock.advance(by: .seconds(11))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 20) {
                (await h.state()).last?.outcome == .unconfirmed
            })
            #expect(await h.tv.sendCount == 1)
            await h.stop()
        }
    }

    @MainActor
    @Test func negativeSaveFailureHangRecoveryIncompleteAndSendWithoutPass() async throws {
        // Save fails -> 0 sends, storageBlocked, ask refuses failed, 5 s retry recovers and next action works!
        do {
            let clock = PhoneTestClock()
            let turnStore = FakeTurnStore()
            await turnStore.script([.fail, .succeed])
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock,
                turnStore: turnStore
            )
            await h.waitConnectedAndPolled()
            await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))

            guard case .ticket(let t1) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket 1"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t1.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 30) {
                (await h.state()).last?.outcome == .notSent
            })
            #expect(await h.tv.sendCount == 0)
            #expect((await h.gate.snapshot()).storageBlocked == true)
            #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.failed))

            // 5 s retry clears storageBlocked; next ask & go succeed.
            await clock.advance(by: .seconds(6))
            #expect((await h.gate.snapshot()).storageBlocked == false)
            guard case .ticket(let t2) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket 2"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t2.id))
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 40) {
                (await h.state()).last?.outcome == .opened
            })
            #expect(await h.tv.sendCount == 1)
            await h.stop()
        }

        // Save hangs past 8 s pre-send timeout -> 0 sends, closes, storageBlocked.
        do {
            let clock = PhoneTestClock()
            let turnStore = FakeTurnStore()
            await turnStore.setDefault(.hold)
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock,
                turnStore: turnStore
            )
            await h.waitConnectedAndPolled()
            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected ticket"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
            _ = await turnStore.waitForHeld()
            await clock.advance(by: .seconds(8))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 20) {
                (await h.gate.snapshot()).storageBlocked == true
            })
            #expect(await h.tv.sendCount == 0)
            await turnStore.releaseHeld(succeeding: false)
            await h.stop()
        }

        // Incomplete reading at last look refuses (0 sends); incomplete reading during confirm does NOT confirm!
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(
                screen: .native(.netflix),
                phoneActions: [.youtube],
                clock: clock
            )
            await h.waitConnectedAndPolled()

            guard case .ticket(let t1) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected t1"); await h.stop(); return
            }
            await h.tv.setScreen(.incompleteAppReply)
            _ = await h.daemon.phoneActions.handle(.go(ticket: t1.id))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 30) {
                (await h.state()).last?.outcome == .notSent
            })
            #expect(await h.tv.sendCount == 0)

            // Now send YouTube, but TV returns incompleteAppReply during confirmation -> never confirms opened!
            await h.tv.setScreen(.native(.netflix))
            await clock.advance(by: .seconds(1))
            await h.tv.setDispatchMode(.accept(switchTo: .incompleteAppReply))
            guard case .ticket(let t2) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected t2"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: t2.id))
            #expect(await waitFor { await h.gate.snapshot().activeTurn?.step == .sent(answered: true) })
            await clock.advance(by: .seconds(10))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 20) {
                (await h.state()).last?.outcome == .unconfirmed
            })
            await h.stop()
        }
    }

    @MainActor
    @Test func negativeEachPairOfSendersAtOnceAndSocketWhileUnreachableOrRepair() async throws {
        // Pair 1: Phone vs Tile (tile holds turn -> phone busy; tile takes turn while phone holds ticket -> phone changed).
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(
                screen: .launcher,
                phoneActions: [.return, .youtube],
                clock: clock
            )
            await h.waitConnectedAndPolled()
            h.host()?.emitState("active")
            #expect(await stepClock(clock, step: .milliseconds(50)) { (await h.state()).live == true })

            // Phone gets a ticket on live Hafa TV, then a tile takes the turn before phone calls go.
            guard case .ticket(let phoneTicket) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected phone ticket"); await h.stop(); return
            }
            let host = try #require(h.host())
            #expect(await waitFor { await host.nativeBridge.state == .running })
            let tileCurrent = await host.requestTileCurrent(attempt: "tile-1")
            #expect(tileCurrent == "app")

            // While tile holds turn: phone ask -> busy, phone go -> busy.
            await clock.advance(by: .milliseconds(500))
            #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.busy))
            guard case .result(let busyGo) = await h.daemon.phoneActions.handle(.go(ticket: phoneTicket.id)) else {
                Issue.record("expected busy go"); await h.stop(); return
            }
            #expect(busyGo.outcome == .busy)

            // Wait for tile turn to close (external 13 s hold), then phone go -> changed (0 phone sends).
            await clock.advance(by: .seconds(14))
            #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 20) { (await h.state()).busy == false })
            guard case .result(let changedGo) = await h.daemon.phoneActions.handle(.go(ticket: phoneTicket.id)) else {
                Issue.record("expected changed go"); await h.stop(); return
            }
            #expect(changedGo.outcome == .changed)
            #expect(await h.tv.sendCount == 0)

            // Reverse: phone holds turn -> tile current refused!
            await h.tv.setDispatchMode(.accept(switchTo: nil))
            guard case .ticket(let phoneTicket2) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
                Issue.record("expected phone ticket 2"); await h.stop(); return
            }
            _ = await h.daemon.phoneActions.handle(.go(ticket: phoneTicket2.id))
            let refusedTile = await host.requestTileCurrent(attempt: "tile-2")
            #expect(refusedTile == "failed")
            await h.stop()
        }

        // Pair 2: Phone vs Automatic Return (phone holds turn on Vizio Home -> auto return waits; auto holds turn -> phone busy).
        do {
            let clock = PhoneTestClock()
            let h = await Harness.start(
                screen: .home,
                phoneActions: [.youtube],
                clock: clock,
                autoActivate: false
            )
            await h.waitConnectedAndPolled()
            // Hold TV on .home so automatic return takes its turn and stays in confirmation for 10 s.
            await h.tv.setDispatchMode(.accept(switchTo: .home))
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 30) {
                (await h.gate.snapshot()).activeTurn != nil
            })
            #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.busy))
            await h.stop()
        }

        // Socket stays open while TV is unreachable and when pairing is rejected (repair latch).
        do {
            let tag = String(UUID().uuidString.prefix(8)).lowercased()
            let root = URL(fileURLWithPath: "/private/tmp/htv-u-\(tag)", isDirectory: true)
            let status = root.appendingPathComponent("st", isDirectory: true)
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o755])
            try FileManager.default.createDirectory(at: status, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o750])
            _ = chown(status.path, uid_t(bitPattern: -1), getegid())
            try FileManager.default.setAttributes([.posixPermissions: 0o750], ofItemAtPath: status.path)
            defer { try? FileManager.default.removeItem(at: root) }

            let clock = PhoneTestClock()
            let pauseStore = FakePauseStore()
            let rejectNow = OSAllocatedUnfairLock<Bool>(initialState: false)
            let h = await Harness.start(
                screen: .unavailable,
                phoneActions: [.return, .youtube],
                clock: clock,
                pauseStore: pauseStore,
                socketConfig: ControlSocketConfig(statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid()),
                connectBehavior: { _, _ in
                    if rejectNow.withLock({ $0 }) { throw PairingFailure.pairingRejected }
                    throw HomeError.offline
                }
            )
            #expect(await waitFor { await MainActor.run { h.daemon.controlSocket != nil } })
            let sockPath = try #require(h.daemon.controlSocket?.socketPath)

            // Helper to send one line over the real socket.
            func query(_ json: String) async throws -> [String: Any] {
                let raw = await Task.detached { () -> Data in
                    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
                    defer { Darwin.close(fd) }
                    var addr = sockaddr_un()
                    addr.sun_family = sa_family_t(AF_UNIX)
                    addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
                    let bytes = Array(sockPath.utf8)
                    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
                        for i in 0..<bytes.count { raw[i] = bytes[i] }
                        raw[bytes.count] = 0
                    }
                    _ = withUnsafePointer(to: &addr) { p in
                        p.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                            Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
                        }
                    }
                    let line = Data((json + "\n").utf8)
                    _ = line.withUnsafeBytes { Darwin.write(fd, $0.baseAddress!, line.count) }
                    var out = Data()
                    var buf = [UInt8](repeating: 0, count: 4096)
                    while true {
                        let n = Darwin.read(fd, &buf, buf.count)
                        if n <= 0 { break }
                        out.append(contentsOf: buf[0..<n])
                    }
                    return out
                }.value
                return (try? JSONSerialization.jsonObject(with: raw) as? [String: Any]) ?? [:]
            }

            // While unreachable: state, pause, resume, ask all work on the real socket!
            let unreachableState = try await query(#"{"command":"state"}"#)
            let stDict = try #require(unreachableState["state"] as? [String: Any])
            let readingDict = try #require(stDict["reading"] as? [String: Any])
            #expect(readingDict["on"] as? String == "unreachable")
            #expect(readingDict["age"] is NSNull)
            #expect(stDict["live"] as? Bool == false)

            let askUnreachable = try await query(#"{"command":"ask","what":"return"}"#)
            #expect(askUnreachable["refused"] as? String == "unreachable")

            let pauseReply = try await query(#"{"command":"pause","minutes":60}"#)
            let pauseObj = try #require(pauseReply["pause"] as? [String: Any])
            #expect((pauseObj["left"] as? NSNumber)?.int64Value == 3_600_000)

            await clock.advance(by: .seconds(1))
            let resumeReply = try await query(#"{"command":"resume"}"#)
            #expect(resumeReply["pause"] is NSNull)

            // Trigger pairingRejected -> repair latch; socket stays open and reports needsPairing!
            rejectNow.withLock { $0 = true }
            #expect(await stepClock(clock, step: .seconds(1), maxSteps: 20) {
                (await h.state()).reading.on == .needsPairing
            })
            let askNeedsPairing = try await query(#"{"command":"ask","what":"return"}"#)
            #expect(askNeedsPairing["refused"] as? String == "needsPairing")

            await h.stop()
        }
    }

    @MainActor
    @Test func pauseAndResumeFailureHandlingAndTwoUnknownScreensDistinctIdentities() async throws {
        let clock = PhoneTestClock()
        let pauseStore = FakePauseStore()
        let h = await Harness.start(
            screen: .unknownApp("mystery-A"),
            phoneActions: [.youtube],
            clock: clock,
            pauseStore: pauseStore
        )
        await h.waitConnectedAndPolled()

        // Pause / resume failure returns refused: failed without corrupting memory.
        pauseStore.setFail(set: true)
        #expect(await h.daemon.phoneActions.handle(.pause(minutes: .m15)) == .refused(.failed))
        #expect((await h.state()).pause == nil)
        pauseStore.setFail(set: false)
        await clock.advance(by: .seconds(1))
        #expect(await h.daemon.phoneActions.handle(.pause(minutes: .m240)) == .pause(WirePause(left: 14_400_000)))
        pauseStore.setFail(clear: true)
        await clock.advance(by: .seconds(1))
        #expect(await h.daemon.phoneActions.handle(.resume) == .refused(.failed))
        #expect((await h.state()).pause != nil)
        pauseStore.setFail(clear: false)
        await clock.advance(by: .seconds(1))
        #expect(await h.daemon.phoneActions.handle(.resume) == .pause(nil))
        #expect((await h.state()).pause == nil)

        // Two distinct unknown apps: question issued on mystery-A, TV changes to mystery-B -> identity differs -> changed, 0 sends!
        guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket on mystery-A"); await h.stop(); return
        }
        #expect(t.question == true && t.on == .unknown && t.app == nil)
        await h.tv.setScreen(.unknownApp("mystery-B"))
        _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
        #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 30) {
            (await h.state()).last?.outcome == .changed
        })
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @MainActor
    @Test func emptyPhoneActionsLeavesTVUnchangedLiveLostRefusesAndDirectSendWithoutPassRefused() async throws {
        // 1. With default empty phoneActions, state.actions is empty, every ask is notListed,
        //    and automatic return on Vizio Home works normally while a stuck socket caller sits mid-line.
        let tag = String(UUID().uuidString.prefix(8)).lowercased()
        let root = URL(fileURLWithPath: "/private/tmp/htv-e-\(tag)", isDirectory: true)
        let status = root.appendingPathComponent("st", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o755])
        try FileManager.default.createDirectory(at: status, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o750])
        _ = chown(status.path, uid_t(bitPattern: -1), getegid())
        try FileManager.default.setAttributes([.posixPermissions: 0o750], ofItemAtPath: status.path)
        defer { try? FileManager.default.removeItem(at: root) }

        let clock = PhoneTestClock()
        let h = await Harness.start(
            screen: .home,
            phoneActions: [],
            clock: clock,
            socketConfig: ControlSocketConfig(statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid())
        )
        #expect(await waitFor { await MainActor.run { h.daemon.controlSocket != nil } })
        let sockPath = try #require(h.daemon.controlSocket?.socketPath)

        // Open a stuck socket caller sending half a line while Daemon runs automatic return.
        let stuckFD = socket(AF_UNIX, SOCK_STREAM, 0)
        #expect(stuckFD >= 0)
        defer { Darwin.close(stuckFD) }
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        let pathBytes = Array(sockPath.utf8)
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            for i in 0..<pathBytes.count { raw[i] = pathBytes[i] }
            raw[pathBytes.count] = 0
        }
        let connected = withUnsafePointer(to: &addr) { p in
            p.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(stuckFD, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        #expect(connected == 0)
        let partial = Data("{\"command\":\"st".utf8)
        _ = partial.withUnsafeBytes { Darwin.write(stuckFD, $0.baseAddress!, partial.count) }

        await h.tv.setDispatchMode(.accept(switchTo: .launcher))
        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 60) {
            (await h.state()).live == true
        })
        let st = await h.state()
        #expect(st.actions.isEmpty)
        for action in PhoneAction.allCases {
            #expect(await h.daemon.phoneActions.handle(.ask(what: action)) == .refused(.notListed))
        }
        #expect(await h.tv.sendCount == 1) // automatic return only
        await h.stop()

        // 2. Live Hafa TV lost between `ask` (question: false) and `go` -> refused `changed`, 0 sends!
        //    Also direct coordinator send without the gate's pass is refused (0 sends).
        let clock2 = PhoneTestClock()
        let h2 = await Harness.start(
            screen: .launcher,
            phoneActions: [.return, .youtube],
            clock: clock2
        )
        await h2.waitConnectedAndPolled()
        h2.host()?.emitState("active")
        #expect(await stepClock(clock2, step: .milliseconds(50)) { (await h2.state()).live == true })

        guard case .ticket(let liveTicket) = await h2.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected live ticket"); await h2.stop(); return
        }
        #expect(liveTicket.question == false)
        // Child drops out of active while TV still reads launcher URL -> Hafa TV no longer live.
        h2.host()?.emitState("pageEnded")
        #expect(await stepClock(clock2, step: .milliseconds(50)) { (await h2.state()).live == false })

        _ = await h2.daemon.phoneActions.handle(.go(ticket: liveTicket.id))
        #expect(await stepClock(clock2, step: .milliseconds(50), maxSteps: 30) {
            (await h2.state()).last?.outcome == .changed
        })
        #expect(await h2.tv.sendCount == 0)

        // Direct send on a gated coordinator without the gate's pass -> refused, 0 sends.
        let directConn = try await makeConnection(
            tv: h2.tv, phoneTransport: h2.phoneTransport, store: h2.pairingStore, gate: h2.gate, clock: clock2
        )
        let foreignWindow = LaunchWindow(deadline: ContinuousClock.now + .seconds(5))
        #expect(await directConn.coordinator.launchNativeApp(.youtube, on: phoneTarget, firmware: phoneFirmware, window: foreignWindow) == .notSent(.unavailable))
        #expect(await directConn.coordinator.openRecordedHome(on: phoneTarget, window: foreignWindow) == .notSent(.unavailable))
        #expect(await h2.tv.sendCount == 0)
        await directConn.close()
        await h2.stop()
    }

    // Item 1 (unit): pause and resume share a 1/s rate limit touching no disk when refused,
    // and blocking disk sync inside setPause never blocks PhoneActions actor calls (state / daemon poll).
    @MainActor
    @Test func pauseAndResumeShareOnePerSecondLimitAndNeverBlockActorOrTouchDiskWhenRefused() async throws {
        let clock = PhoneTestClock()
        let pauseStore = FakePauseStore()
        let h = await Harness.start(screen: .native(.netflix), clock: clock, pauseStore: pauseStore)
        await h.waitConnectedAndPolled()

        // Block setPause on disk to prove the PhoneActions actor remains responsive while disk sync runs.
        let diskHold = StepGate()
        pauseStore.setBlockOnWrite(diskHold)
        pauseStore.resetWriteCounts()

        let slowPause = Task { await h.daemon.phoneActions.handle(.pause(minutes: .m15)) }
        await diskHold.waitEntered()

        // While setPause is blocked on disk I/O, state() and observeDaemonPoll must answer immediately,
        // and another pause/resume is refused without touching disk!
        let stDuringIO = await h.state()
        #expect(stDuringIO.reading.on == .app)
        #expect(await h.daemon.phoneActions.handle(.pause(minutes: .m60)) == .refused(.failed))
        #expect(await h.daemon.phoneActions.handle(.resume) == .refused(.failed))
        #expect(pauseStore.writes == 1)
        #expect(pauseStore.clears == 0)

        diskHold.release()
        let firstPause = await slowPause.value
        #expect(firstPause == .pause(WirePause(left: 900_000)))

        // Faster than 1 s after pause: both pause and resume refused with zero disk touches.
        await clock.advance(by: .milliseconds(999))
        #expect(await h.daemon.phoneActions.handle(.pause(minutes: .m60)) == .refused(.failed))
        #expect(await h.daemon.phoneActions.handle(.resume) == .refused(.failed))
        #expect(pauseStore.writes == 1)
        #expect(pauseStore.clears == 0)

        // At 1.000 s: resume succeeds.
        await clock.advance(by: .milliseconds(1))
        #expect(await h.daemon.phoneActions.handle(.resume) == .pause(nil))
        #expect(pauseStore.clears == 1)

        // Faster than 1 s after resume: pause refused without touching disk.
        await clock.advance(by: .milliseconds(500))
        #expect(await h.daemon.phoneActions.handle(.pause(minutes: .m15)) == .refused(.failed))
        #expect(pauseStore.writes == 1)

        // At 1.000 s after resume: pause succeeds.
        await clock.advance(by: .milliseconds(500))
        #expect(await h.daemon.phoneActions.handle(.pause(minutes: .m15)) == .pause(WirePause(left: 900_000)))
        #expect(pauseStore.writes == 2)

        await h.stop()
    }

    // Item 3: overlapping ask gets tooSoon; go stops and waits for an in-flight ask before touching pause or reading;
    // a wedged ask past the wait limit refuses go without deleting Return's pause; zero transport busy errors.
    @MainActor
    @Test func askStoppedAndAwaitedBeforeGoAndPauseAndConcurrentAskGetsTooSoon() async throws {
        let clock = PhoneTestClock()
        let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(30 * 60))
        let h = await Harness.start(
            screen: .native(.netflix),
            phoneActions: [.return, .youtube],
            clock: clock,
            pauseStore: pauseStore
        )
        await h.waitConnectedAndPolled()
        await h.tv.setDispatchMode(.accept(switchTo: .home))

        // Phone B gets a Return ticket while paused.
        guard case .ticket(let returnTicket) = await h.daemon.phoneActions.handle(.ask(what: .return)) else {
            Issue.record("expected return ticket"); await h.stop(); return
        }

        // Advance past the 1 s ask interval so Phone A can start an ask that stalls on phoneReader.
        await clock.advance(by: .seconds(1))
        let askHold = StepGate()
        await h.phoneTransport.setHold(askHold)
        let askA = Task { await h.daemon.phoneActions.handle(.ask(what: .youtube)) }
        await askHold.waitEntered()

        // While Phone A is reading, another ask (even >1 s later) immediately gets tooSoon with 0 busy errors.
        await clock.advance(by: .seconds(2))
        #expect(await h.daemon.phoneActions.handle(.ask(what: .youtube)) == .refused(.tooSoon))
        #expect(await h.phoneTransport.busyErrors == 0)

        // Phone B sends go(returnTicket) while Phone A's ask is in flight:
        // go cancels Phone A's read, waits for it to exit phoneReader cleanly, then ends pause and sends Return!
        guard case .result(let goRes) = await h.daemon.phoneActions.handle(.go(ticket: returnTicket.id)) else {
            Issue.record("expected go result"); await h.stop(); return
        }
        #expect(goRes.outcome == .working)

        let askARes = await askA.value
        #expect(askARes == .refused(.busy))

        #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 60) {
            (await h.state()).last?.outcome == .throughHome
        })
        let finalState = await h.state()
        #expect(finalState.last?.pauseEnded == true)
        #expect(pauseStore.currentUntil == nil)
        #expect(await h.tv.sendCount == 1)
        #expect(await h.phoneTransport.busyErrors == 0)
        await h.stop()

        // Part 2: If an in-flight ask read ignores cancellation past the wait limit,
        // Return refuses without deleting Pause.json and sends nothing!
        let clock2 = PhoneTestClock()
        let pauseStore2 = FakePauseStore(until: clock2.wallNow.addingTimeInterval(30 * 60))
        let h2 = await Harness.start(
            screen: .native(.netflix),
            phoneActions: [.return, .youtube],
            clock: clock2,
            pauseStore: pauseStore2
        )
        await h2.waitConnectedAndPolled()

        guard case .ticket(let retTicket2) = await h2.daemon.phoneActions.handle(.ask(what: .return)) else {
            Issue.record("expected return ticket 2"); await h2.stop(); return
        }
        await clock2.advance(by: .seconds(1))
        let wedgedHold = StepGate()
        await h2.phoneTransport.setHold(wedgedHold, ignoreCancel: true)
        let wedgedAsk = Task { await h2.daemon.phoneActions.handle(.ask(what: .youtube)) }
        await wedgedHold.waitEntered()

        _ = await h2.daemon.phoneActions.handle(.go(ticket: retTicket2.id))
        // Advance past stopAskWaitTimeout (2 s).
        #expect(await stepClock(clock2, step: .milliseconds(250), maxSteps: 20) {
            (await h2.state()).last?.outcome == .notSent
        })
        let st2 = await h2.state()
        #expect(st2.last?.pauseEnded == false)
        #expect(pauseStore2.currentUntil != nil) // Pause was NOT deleted!
        #expect(await h2.tv.sendCount == 0)
        #expect(await h2.phoneTransport.busyErrors == 0)

        wedgedHold.release()
        _ = await wedgedAsk.value
        await h2.stop()
    }

    // Item 4: a phone action cut off by a crash preserves its saved updatedAt across restarts so its age and hour run on.
    @MainActor
    @Test func crashRecoveredPhoneActionPreservesSavedUpdatedAtAndExpiresAfterOneHour() async throws {
        let clock = PhoneTestClock()
        let originalDate = clock.wallNow.addingTimeInterval(-45 * 60) // 45 minutes ago
        let id = "a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0"
        let openTurn = TurnRecord(
            id: id, turnNumber: 4, kind: .phone(action: "YouTube"),
            step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: originalDate
        )
        let openPhone = PhoneActionRecord(
            id: id, action: "YouTube", outcome: nil, reason: nil, pauseEnded: false, updatedAt: originalDate
        )
        let bytes = try TurnFile(turn: openTurn, lastPhoneAction: openPhone).encoded()

        // First restart at +45 min: age must be 45 min (2,700,000 ms), NOT 0!
        let h1 = await Harness.start(screen: .native(.netflix), clock: clock, initialTurnBytes: bytes)
        await h1.waitConnectedAndPolled()
        let st1 = await h1.state()
        let last1 = try #require(st1.last)
        #expect(last1.id == id)
        #expect(last1.outcome == .unconfirmed)
        #expect(last1.age == Int64(45 * 60 * 1000))
        await h1.stop()

        // Second restart at +61 min (with the same untouched open file): age is 61 min -> expired in state!
        let clock2 = PhoneTestClock(start: clock.now, wallStart: originalDate.addingTimeInterval(61 * 60))
        let h2 = await Harness.start(screen: .native(.netflix), clock: clock2, initialTurnBytes: bytes)
        await h2.waitConnectedAndPolled()
        #expect((await h2.state()).last == nil)
        guard case .result(let row1) = await h2.daemon.phoneActions.handle(.go(ticket: id)) else {
            Issue.record("expected row 1 result"); await h2.stop(); return
        }
        #expect(row1.outcome == .unconfirmed)
        #expect(row1.age == 61 * 60 * 1000)
        await h2.stop()
    }

    // Item 5: a pause cleared on the CLI clears cached state while TV is unreachable; read errors skip instead of clearing.
    @MainActor
    @Test func cliResumeWhileUnreachableClearsCachedPauseAndReadErrorSkips() async throws {
        let clock = PhoneTestClock()
        let pauseStore = FakePauseStore(until: clock.wallNow.addingTimeInterval(30 * 60))
        let h = await Harness.start(
            clock: clock,
            pauseStore: pauseStore,
            connectBehavior: { _, _ in throw HomeError.offline }
        )

        #expect(await waitFor { (await h.state()).reading.on == .unreachable })
        #expect((await h.state()).pause != nil)

        // While readPause throws an error, cached pause is skipped (kept, not wiped).
        pauseStore.setFail(read: true)
        await clock.advance(by: .seconds(2))
        #expect((await h.state()).pause != nil)

        // CLI clears Pause.json (readPause returns nil without error) -> state.pause clears to nil!
        pauseStore.setFail(read: false)
        pauseStore.setDirect(nil)
        #expect(await stepClock(clock, step: .seconds(1), maxSteps: 10) {
            (await h.state()).pause == nil
        })
        await h.stop()
    }

    // Item 6: a question ticket must not send on a connection the service dropped right before issuePass.
    @MainActor
    @Test func questionTicketRefusesToSendWhenConnectionDropsRightBeforeIssuePass() async throws {
        let clock = PhoneTestClock()
        let dropHookCalled = OSAllocatedUnfairLock<Bool>(initialState: false)
        let daemonBox = OSAllocatedUnfairLock<Daemon?>(initialState: nil)
        let h = await Harness.start(
            screen: .native(.netflix),
            phoneActions: [.youtube],
            clock: clock,
            hooks: PhoneActionHooks(beforeIssuePass: { _ in
                dropHookCalled.withLock { $0 = true }
                if let d = daemonBox.withLock({ $0 }) {
                    await d.phoneActions.noteDisconnected()
                }
            })
        )
        daemonBox.withLock { $0 = h.daemon }
        await h.waitConnectedAndPolled()

        guard case .ticket(let ticket) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected question ticket"); await h.stop(); return
        }
        #expect(ticket.question == true)

        _ = await h.daemon.phoneActions.handle(.go(ticket: ticket.id))
        #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 30) {
            (await h.state()).last?.outcome == .notSent
        })
        #expect(dropHookCalled.withLock { $0 } == true)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    // Item 7: ages use monotonic clock while the process lives, saved date only after restart,
    // never below 0, and a saved date from the future counts as an hour old.
    @MainActor
    @Test func actionAgesUseMonotonicClockWhileAliveAndSavedDateAfterRestartWithFutureAsOneHour() async throws {
        let clock = PhoneTestClock()
        let h = await Harness.start(screen: .native(.netflix), phoneActions: [.youtube], clock: clock)
        await h.waitConnectedAndPolled()
        await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))

        guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket"); await h.stop(); return
        }
        _ = await h.daemon.phoneActions.handle(.go(ticket: t.id))
        #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 40) {
            (await h.state()).last?.outcome == .opened
        })
        let age = try #require(await h.state().last?.age) // 0, or one step of the clock.

        // Jump wall clock forward +2 hours while monotonic advances only +5 s -> 5,000 ms older (NOT expired)!
        clock.shiftWall(by: 7200)
        await clock.advance(by: .seconds(5))
        let afterForwardJump = await h.state()
        #expect(afterForwardJump.last?.id == t.id)
        #expect(afterForwardJump.last?.age == age + 5_000)

        // Jump wall clock backward -4 hours while monotonic advances another +5 s -> 10,000 ms older (never 0/negative)!
        clock.shiftWall(by: -14400)
        await clock.advance(by: .seconds(5))
        let afterBackwardJump = await h.state()
        #expect(afterBackwardJump.last?.id == t.id)
        #expect(afterBackwardJump.last?.age == age + 10_000)
        await h.stop()

        // After restart with a saved date in the future -> counts as 1 hour old (3,600,000 ms, expired in state).
        let clock2 = PhoneTestClock()
        let futureDate = clock2.wallNow.addingTimeInterval(300) // +5 minutes in the future
        let futureID = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"
        let savedTurn = TurnRecord(
            id: futureID, turnNumber: 2, kind: .phone(action: "YouTube"),
            step: .closed, outcome: .opened, reason: nil, pauseEnded: false, updatedAt: futureDate
        )
        let savedPhone = PhoneActionRecord(
            id: futureID, action: "YouTube", outcome: .opened, reason: nil, pauseEnded: false, updatedAt: futureDate
        )
        let bytes = try TurnFile(turn: savedTurn, lastPhoneAction: savedPhone).encoded()
        let h2 = await Harness.start(screen: .native(.netflix), clock: clock2, initialTurnBytes: bytes)
        await h2.waitConnectedAndPolled()
        #expect((await h2.state()).last == nil)
        guard case .result(let row1) = await h2.daemon.phoneActions.handle(.go(ticket: futureID)) else {
            Issue.record("expected row 1 for future date"); await h2.stop(); return
        }
        #expect(row1.outcome == .opened)
        #expect(row1.age == PhoneActionLimits.lastActionRetentionMs)
        await h2.stop()
    }

    // Item 8: a second `go` with the same ID racing right before the turn is taken returns Row 1, not `mayHaveSent`.
    @MainActor
    @Test func concurrentSecondGoForSameTicketBeforeTakeReturnsRow1NotMayHaveSent() async throws {
        let clock = PhoneTestClock()
        let firstSnapshotHold = StepGate()
        let callCount = OSAllocatedUnfairLock<Int>(initialState: 0)
        let h = await Harness.start(
            screen: .native(.netflix),
            phoneActions: [.youtube],
            clock: clock,
            hooks: PhoneActionHooks(afterGoSnapshot: { _ in
                let idx = callCount.withLock { c -> Int in c += 1; return c }
                if idx == 1 {
                    // Hold the first racing caller right after its stale gate.snapshot() while the second takes the turn.
                    await firstSnapshotHold.enterAndWait()
                }
            })
        )
        await h.waitConnectedAndPolled()
        await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))

        guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket"); await h.stop(); return
        }

        // Caller 1 gets a stale snapshot (turn not taken yet) and pauses.
        let caller1 = Task { await h.daemon.phoneActions.handle(.go(ticket: t.id)) }
        await firstSnapshotHold.waitEntered()

        // Caller 2 takes the turn with the same ticket ID.
        guard case .result(let res2) = await h.daemon.phoneActions.handle(.go(ticket: t.id)) else {
            Issue.record("expected caller 2 result"); await h.stop(); return
        }
        #expect(res2.outcome == .working)

        // Release Caller 1: it finds ticket removed from activeTickets and must recheck gate before Row 5!
        firstSnapshotHold.release()
        guard case .result(let res1) = await caller1.value else {
            Issue.record("expected caller 1 result"); await h.stop(); return
        }
        #expect(res1.id == t.id)
        #expect(res1.what == "YouTube")
        #expect(res1.outcome != .mayHaveSent)
        #expect(res1.outcome == .working || res1.outcome == .opened)

        #expect(await stepClock(clock, step: .milliseconds(50), maxSteps: 40) {
            (await h.state()).last?.outcome == .opened
        })
        #expect(await h.tv.sendCount == 1)
        await h.stop()
    }

    // Item 9: `go` refuses as `changed` when another turn opens AND closes between the ticket check and `gate.take`.
    @MainActor
    @Test func goRefusesAsChangedWhenAnotherTurnOpensAndClosesBetweenCheckAndTake() async throws {
        let clock = PhoneTestClock()
        let beforeTakeHold = StepGate()
        let h = await Harness.start(
            screen: .native(.netflix),
            phoneActions: [.youtube],
            clock: clock,
            hooks: PhoneActionHooks(beforeGoTake: { _ in
                await beforeTakeHold.enterAndWait()
            })
        )
        await h.waitConnectedAndPolled()
        await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))

        guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket"); await h.stop(); return
        }

        let goTask = Task { await h.daemon.phoneActions.handle(.go(ticket: t.id)) }
        await beforeTakeHold.waitEntered()

        // Another turn opens AND closes completely before `go` calls `gate.take`.
        guard case .taken(let otherTurn) = await h.gate.take(.tile) else {
            Issue.record("expected tile turn"); beforeTakeHold.release(); await h.stop(); return
        }
        #expect(await h.gate.refuse(for: otherTurn, reason: .cancelled))
        await h.gate.flushWrites()

        beforeTakeHold.release()
        guard case .result(let goRes) = await goTask.value else {
            Issue.record("expected go result"); await h.stop(); return
        }
        #expect(goRes.id == t.id)
        #expect(goRes.what == "YouTube")
        #expect(goRes.outcome == .changed)
        #expect(goRes.pauseEnded == false)
        #expect(await h.tv.sendCount == 0)
        #expect((await h.state()).last?.outcome == .changed)
        await h.stop()
    }

    /// The service looks for an open question and takes its turn in one step. A turn would close the question.
    @MainActor
    @Test func theServiceTakesNoTurnWhileSomebodyDecides() async throws {
        let beforeTakeHold = StepGate()
        let h = await Harness.start(
            screen: .native(.netflix), phoneActions: [.youtube],
            hooks: PhoneActionHooks(beforeGoTake: { _ in await beforeTakeHold.enterAndWait() })
        )
        await h.waitConnectedAndPolled()
        await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))
        let phone = h.daemon.phoneActions

        guard case .ticket(let t) = await phone.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket"); beforeTakeHold.release(); await h.stop(); return
        }
        guard await phone.takeUnlessDeciding(.pageRecovery) == nil else {
            Issue.record("the question is open"); beforeTakeHold.release(); await h.stop(); return
        }
        let goTask = Task { await phone.handle(.go(ticket: t.id)) }
        await beforeTakeHold.waitEntered()
        #expect(await phone.takeUnlessDeciding(.pageRecovery) == nil, "the answer is on its way")
        beforeTakeHold.release()
        guard case .result(let result) = await goTask.value else {
            Issue.record("expected go result"); await h.stop(); return
        }
        #expect(result.outcome == .working)
        await h.stop()
    }

    // Item 11: damaged saved dates (extreme finite or non-finite TimeIntervals) clamp without crashing.
    @MainActor
    @Test func damagedSavedDatesClampWithoutCrashing() async throws {
        // Direct clamping checks across extreme values.
        #expect(PhoneActions.wholeMilliseconds(Double.nan) == 0)
        #expect(PhoneActions.wholeMilliseconds(-Double.infinity) == 0)
        #expect(PhoneActions.wholeMilliseconds(-1e100) == 0)
        #expect(PhoneActions.wholeMilliseconds(0) == 0)
        #expect(PhoneActions.wholeMilliseconds(Double.infinity) == PhoneActions.mostMilliseconds)
        #expect(PhoneActions.wholeMilliseconds(1e100) == PhoneActions.mostMilliseconds)
        #expect(PhoneActions.wholeMilliseconds(1e308) == PhoneActions.mostMilliseconds)
        #expect(PhoneActions.wholeMilliseconds(Double(Int64.max)) == PhoneActions.mostMilliseconds)

        // Damaged far-past Turn.json date and far-future Pause.json date never trap in state or go.
        let clock = PhoneTestClock()
        let farPastID = "c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2"
        let farPastDate = Date(timeIntervalSinceReferenceDate: -1e100)
        let savedTurn = TurnRecord(
            id: farPastID, turnNumber: 1, kind: .phone(action: "YouTube"),
            step: .closed, outcome: .opened, reason: nil, pauseEnded: false, updatedAt: farPastDate
        )
        let savedPhone = PhoneActionRecord(
            id: farPastID, action: "YouTube", outcome: .opened, reason: nil, pauseEnded: false, updatedAt: farPastDate
        )
        let bytes = try TurnFile(turn: savedTurn, lastPhoneAction: savedPhone).encoded()
        let pauseStore = FakePauseStore(until: Date(timeIntervalSinceReferenceDate: 1e100))

        let h = await Harness.start(
            screen: .native(.netflix),
            clock: clock,
            pauseStore: pauseStore,
            initialTurnBytes: bytes
        )
        await h.waitConnectedAndPolled()

        let st = await h.state()
        #expect(st.pause?.left == PhoneActions.mostMilliseconds)
        #expect(st.last == nil) // far-past action is >1 hour old
        guard case .result(let row1) = await h.daemon.phoneActions.handle(.go(ticket: farPastID)) else {
            Issue.record("expected clamped row 1 result"); await h.stop(); return
        }
        #expect(row1.age == PhoneActions.mostMilliseconds)
        await h.stop()
    }

    // Item 12 (daemon): invalid phoneActions logs one line at startup, treats list as empty, and keeps automatic return working.
    @MainActor
    @Test func daemonWithIgnoredPhoneActionsLogsOnceAndKeepsAutomaticReturnWorking() async throws {
        let clock = PhoneTestClock()
        let logs = OSAllocatedUnfairLock<[String]>(initialState: [])
        let h = await Harness.start(
            screen: .home,
            phoneActions: [],
            phoneActionsIgnored: true,
            clock: clock,
            phoneLog: { word in logs.withLock { $0.append(word) } }
        )
        await h.waitConnectedAndPolled()
        await h.tv.setDispatchMode(.accept(switchTo: .launcher))

        #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 60) {
            (await h.state()).live == true
        })
        #expect((await h.state()).actions.isEmpty)
        #expect(logs.withLock { $0.filter { $0 == "phoneActionsIgnored" }.count } == 1)
        #expect(await h.tv.sendCount == 1)
        await h.stop()
    }
}

// MARK: - The remote

@Suite(.serialized,
       .timeLimit(.minutes(2)))
struct RemoteKeyActionTests {
    @MainActor
    private func waitForScreen(_ h: Harness, _ on: WireOn) async -> Bool {
        await stepClock(h.clock, step: .milliseconds(100), maxSteps: 60) { (await h.state()).reading.on == on }
    }

    @MainActor
    @Test func offersAndPressesOnlyTheListedKeysThatMakeSenseNow() async throws {
        let h = await Harness.start(screen: .native(.netflix),
                                    remoteKeys: [.powerOn, .powerOff, .volumeUp, .volumeDown, .ok])
        await h.waitConnectedAndPolled()
        #expect((await h.state()).keys == ["powerOff", "volumeUp", "volumeDown", "ok"])
        let actions = h.daemon.phoneActions
        #expect(await actions.handle(.key(.volumeUp)) == .key(.sent))
        #expect(await actions.handle(.key(.home)) == .refused(.notListed))
        #expect(await actions.handle(.key(.powerOn)) == .refused(.alreadyOpen))
        #expect(await h.tv.keys == [.volumeUp])

        await h.tv.setScreen(.otherInput)
        #expect(await waitForScreen(h, .otherInput))
        #expect(await actions.handle(.key(.volumeDown)) == .key(.sent))

        await h.tv.setScreen(.off)
        #expect(await waitForScreen(h, .off))
        #expect((await h.state()).keys == ["powerOn"])
        #expect(await actions.handle(.key(.volumeUp)) == .refused(.off))
        #expect(await actions.handle(.key(.powerOff)) == .refused(.off))
        #expect(await h.tv.keys == [.volumeUp, .volumeDown])
        await h.stop()

        // Without the setting an older control page keeps getting the fields it knows.
        let plain = await Harness.start(screen: .native(.netflix))
        await plain.waitConnectedAndPolled()
        #expect((await plain.state()).keys == nil)
        let line = String(decoding: try SocketResponse.state(await plain.state()).encodedLine(), as: UTF8.self)
        #expect(!line.contains("keys"))
        #expect(await plain.daemon.phoneActions.handle(.key(.volumeUp)) == .refused(.notListed))
        #expect(await plain.tv.sendCount == 0)
        await plain.stop()
    }

    @MainActor
    @Test func saysWhatTheTVDidWithItAndNeverPressesTwice() async throws {
        let h = await Harness.start(screen: .native(.netflix), remoteKeys: [.volumeUp, .input])
        await h.waitConnectedAndPolled()
        let actions = h.daemon.phoneActions
        await h.tv.scriptDispatches([.refuse, .dropAfterPUT(switchTo: nil), .failBeforeClaim])
        #expect(await actions.handle(.key(.input)) == .key(.notTaken))
        #expect(await actions.handle(.key(.volumeUp)) == .key(.mayHaveSent))
        #expect(await actions.handle(.key(.volumeUp)) == .refused(.unreachable))
        #expect(await h.tv.keys == [.input, .volumeUp])
        // The lost answer cost nobody the session, so Hafa TV's page stays up.
        await h.clock.advance(by: .seconds(5))
        #expect(await actions.handle(.key(.volumeUp)) == .key(.sent))
        #expect(await h.tv.keys == [.input, .volumeUp, .volumeUp])
        #expect(h.connectCount.withLock { $0 } == 1)
        await h.stop()
    }

    @MainActor
    @Test func looksForItselfWhenTheLastReadingIsOld() async throws {
        let h = await Harness.start(screen: .native(.netflix), remoteKeys: [.volumeUp])
        await h.waitConnectedAndPolled()
        await h.tv.setScreen(.off) // Nobody has seen this yet.
        h.clock.shiftNow(by: .seconds(4))
        #expect(await h.daemon.phoneActions.handle(.key(.volumeUp)) == .refused(.off))
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @MainActor
    @Test func waitsForNobodyWhileSomethingOpensExceptVolume() async throws {
        let h = await Harness.start(screen: .native(.netflix), remoteKeys: [.volumeUp, .ok])
        await h.waitConnectedAndPolled()
        let actions = h.daemon.phoneActions
        await h.tv.setDispatchMode(.accept(switchTo: nil)) // Sent, but never seen to open.
        guard case .ticket(let ticket) = await actions.handle(.ask(what: .youtube)) else {
            Issue.record("expected ticket"); await h.stop(); return
        }
        _ = await actions.handle(.go(ticket: ticket.id))
        #expect(await stepClock(h.clock, step: .milliseconds(20), maxSteps: 60) {
            await h.gate.snapshot().activeTurn?.step == .sent(answered: true)
        })
        #expect(await actions.handle(.key(.ok)) == .refused(.busy))
        #expect(await actions.handle(.key(.volumeUp)) == .key(.sent))
        #expect(await h.tv.keys == [.volumeUp])
        await h.stop()
    }

    /// `Turn.json` as it is with our own page, or Jellyfin, behind the launcher's address.
    private func saved(ourPage: Bool) throws -> Data {
        let turn = TurnRecord(id: "before", turnNumber: 7, kind: ourPage ? .automaticReturn(attempt: 1) : .tile, step: .closed,
                              outcome: ourPage ? .opened : .unconfirmed, reason: nil, pauseEnded: false,
                              updatedAt: Date(timeIntervalSince1970: 1_759_000_000))
        return try TurnFile(turn: turn, lastPhoneAction: nil, launcherPage: ourPage).encoded()
    }

    /// Faded logos: the first OK only brings them back, so our page asks for nothing. The next OK opens the tile.
    @MainActor
    @Test func okThatOnlyWakesTheLogosOpensNothingAndLeavesTheTVFree() async throws {
        let h = await Harness.start(screen: .launcher, remoteKeys: [.ok, .left], initialTurnBytes: try saved(ourPage: true))
        await h.waitConnectedAndPolled()
        let actions = h.daemon.phoneActions
        let host = try #require(h.host())
        #expect(await actions.handle(.key(.ok)) == .key(.sent))
        #expect(await h.gate.snapshot().activeTurn == nil)
        #expect(await h.gate.snapshot().launcherPage == true, "still our page")
        await h.clock.advance(by: .milliseconds(150))
        #expect(await actions.handle(.key(.ok)) == .key(.sent), "the next key may follow at once")
        #expect(await host.requestTileCurrent(attempt: "choice") == "app")
        await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))
        #expect(await host.requestTileLaunch(attempt: "choice", app: .youtube) == "accepted")
        #expect(await h.tv.keys == [.ok, .ok])
        await h.stop()
    }

    /// OK on a tile makes our page ask for its turn while the TV may still owe the answer to that OK.
    /// A page that got "busy" then would be lost.
    @MainActor
    @Test func okOnATileOpensItEvenWhenTheTVAnswersTheKeyLate() async throws {
        for app in [nil, NativeApp.youtube] {
            let h = await Harness.start(screen: .launcher, remoteKeys: [.ok, .left, .volumeUp],
                                        initialTurnBytes: try saved(ourPage: true))
            await h.waitConnectedAndPolled()
            let actions = h.daemon.phoneActions
            let host = try #require(h.host())
            let answer = StepGate()
            await h.tv.scriptDispatches([.answerAfter(answer)])
            let press = Task { await actions.handle(.key(.ok)) }
            await answer.waitEntered()

            let look = Task { await host.requestTileCurrent(attempt: "choice") }
            #expect(await waitFor { await h.gate.snapshot().activeTurn?.handle.kind == .tile })
            // Still one thing at a time, whoever asks.
            #expect(await actions.handle(.key(.left)) == .refused(.busy))
            #expect(await actions.handle(.key(.volumeUp)) == .refused(.busy))
            #expect(await h.gate.take(.automaticReturn) == .refused(.busy))
            await h.clock.advance(by: .milliseconds(2900))
            #expect(await h.gate.snapshot().activeTurn?.step == .taken, "the look waits for the key")
            #expect(await h.tv.sendCount == 1)

            await h.tv.setDispatchMode(.accept(switchTo: .native(.youtube)))
            answer.release()
            #expect(await press.value == .key(.sent))
            #expect(await look.value == "app")
            if let app {
                #expect(await host.requestTileLaunch(attempt: "choice", app: app) == "accepted")
                #expect(await h.tv.sendCount == 2)
            } else {
                await h.clock.advance(by: .milliseconds(1200))
                #expect(await h.gate.snapshot().activeTurn?.step == .sent(answered: true))
                #expect(await h.gate.snapshot().launcherPage == false)
            }
            #expect(await h.tv.keys == [.ok])
            await h.stop()
        }
    }

    @MainActor
    @Test func turningTheTVOnBringsHafaTVUp() async throws {
        // It comes on with Vizio Home, or with our page as it fell asleep. The pause from yesterday is still running.
        for (first, sends) in [(FakeScreen.home, 2), (.launcher, 3)] {
            let clock = PhoneTestClock()
            let pause = FakePauseStore(until: clock.wallNow.addingTimeInterval(60 * 60))
            let h = await Harness.start(screen: .off, remoteKeys: [.powerOn], clock: clock, pauseStore: pause,
                                        initialTurnBytes: try saved(ourPage: true))
            await h.waitConnectedAndPolled()
            await h.tv.scriptDispatches([.accept(switchTo: first)] +
                (first == .home ? [] : [.accept(switchTo: .home)]) + [.accept(switchTo: .launcher)])
            #expect(await h.daemon.phoneActions.handle(.key(.powerOn)) == .key(.sent))
            #expect(try pause.read() == nil)
            // Well before the 15 s that a page lost for another reason gets.
            #expect(await stepClock(clock, step: .milliseconds(100), maxSteps: 80) { (await h.state()).live }, "\(first)")
            #expect(await h.tv.keys == [.powerOn])
            #expect(await h.tv.sendCount == sends)
            await h.stop()
        }
    }

    /// Another input or an app may be somebody's choice, also right after the TV came on.
    @MainActor
    @Test func turningTheTVOnTakesNothingAway() async throws {
        for (first, ourPage) in [(FakeScreen.otherInput, true), (.native(.netflix), true), (.jellyfin, true), (.web, true),
                                 (.unknownApp("synthetic-other"), true), (.launcher, false)] {
            let h = await Harness.start(screen: .off, remoteKeys: [.powerOn], initialTurnBytes: try saved(ourPage: ourPage))
            await h.waitConnectedAndPolled()
            await h.tv.scriptDispatches([.accept(switchTo: first)])
            #expect(await h.daemon.phoneActions.handle(.key(.powerOn)) == .key(.sent))
            for _ in 0..<90 { await h.clock.advance(by: .seconds(1)) }
            #expect(await h.tv.sendCount == 1, "\(first)")
            await h.stop()
        }
    }

    /// Only the first look after the press may bring Hafa TV up at once, and only soon after it.
    @MainActor
    @Test func theFirstLookAfterTurningOnDecidesOnce() async throws {
        for (first, wait, atOnce) in [(PanelReading.off, 19, true), (.unknown, 19, true), (.off, 21, false),
                                      (.otherInput, 1, false), (.smartCast(.none), 1, false)] {
            let h = await Harness.start(screen: .off, remoteKeys: [.powerOn])
            await h.waitConnectedAndPolled()
            await h.tv.scriptDispatches([.accept(switchTo: nil)])
            let actions = h.daemon.phoneActions
            #expect(await !actions.justWoke(.otherInput), "nobody pressed yet")
            #expect(await actions.handle(.key(.powerOn)) == .key(.sent))
            if first == .off || first == .unknown {
                #expect(await !actions.justWoke(first))
            } else {
                #expect(await actions.justWoke(first))
            }
            h.clock.shiftNow(by: .seconds(wait))
            #expect(await actions.justWoke(.otherInput) == atOnce, "\(first)")
            #expect(await !actions.justWoke(.otherInput))
            await h.stop()
        }
    }

    @MainActor
    @Test func anotherKeyAfterTurningOnIsAChoice() async throws {
        let h = await Harness.start(screen: .off, remoteKeys: [.powerOn, .input])
        await h.waitConnectedAndPolled()
        await h.tv.scriptDispatches([.accept(switchTo: .launcher)])
        #expect(await h.daemon.phoneActions.handle(.key(.powerOn)) == .key(.sent))
        h.clock.shiftNow(by: .seconds(4)) // The key looks for itself, before the daemon does.
        #expect(await h.daemon.phoneActions.handle(.key(.input)) == .key(.sent))
        #expect(await !h.daemon.phoneActions.justWoke(.otherInput))
        await h.stop()
    }
}
