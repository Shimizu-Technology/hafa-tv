import Darwin
import Foundation
import os
import Testing
@testable import HafaTVPairing

// Synthetic fixtures and injected clocks only. No real waiting, no sockets.
private let gateTarget = try! Target(stableID: "synthetic-gate-tv", model: "V655-G9", leafSHA256: Data(repeating: 9, count: 32))
private let gateLauncher = try! FixedLauncher(host: "gate.example.invalid")
private let gateToken = try! PairingToken(bytes: Data("synthetic-gate-token".utf8))
private let gateFirmware = "synthetic-fw-gate"
private let gateRuntime = try! VizioAppIdentifier(appID: "synthetic-rt", namespace: 4)
private let gateApp = try! VizioAppIdentifier(appID: "synthetic-yt", namespace: 2)
private let gateHome = try! VizioAppIdentifier(appID: "synthetic-home", namespace: 4)
private let gateRegistry = try! VerifiedNativeAppRegistry(
    target: gateTarget,
    firmware: gateFirmware,
    runtime: [gateRuntime],
    mappings: [.youtube: try! VerifiedNativeAppMapping(firmware: gateFirmware, launch: gateApp, readback: [gateApp])],
    recordedHome: gateHome
)

private enum TestSaveError: Error { case diskFull }

/// Deterministic injected monotonic clock and timer scheduler. Zero real waiting.
private final class ManualClock: @unchecked Sendable {
    private struct Entry {
        let id: UInt64
        let fireAt: ContinuousClock.Instant
        var cancelled: Bool
        let action: @Sendable () async -> Void
    }

    private final class Handle: TurnTimerHandle, @unchecked Sendable {
        private let id: UInt64
        private weak var clock: ManualClock?
        init(id: UInt64, clock: ManualClock) { self.id = id; self.clock = clock }
        func cancel() { clock?.cancel(id: id) }
    }

    private let lock = NSLock()
    private var current: ContinuousClock.Instant
    private var wall: Date
    private var nextTimerID: UInt64 = 0
    private var entries: [Entry] = []
    private var recordedActions: [UInt64: @Sendable () async -> Void] = [:]

    init(start: ContinuousClock.Instant = ContinuousClock.now, wallStart: Date = Date(timeIntervalSince1970: 1_700_000_000)) {
        self.current = start
        self.wall = wallStart
    }

    var now: ContinuousClock.Instant { lock.withLock { current } }
    var wallNow: Date { lock.withLock { wall } }
    var lastScheduledTimerID: UInt64 { lock.withLock { nextTimerID } }

    func nowClosure() -> @Sendable () -> ContinuousClock.Instant {
        { [self] in self.now }
    }

    func wallClosure() -> @Sendable () -> Date {
        { [self] in self.wallNow }
    }

    func scheduler() -> TurnTimerScheduler {
        { [self] delay, action in
            self.schedule(after: delay, action: action)
        }
    }

    private func schedule(after delay: Duration, action: @escaping @Sendable () async -> Void) -> any TurnTimerHandle {
        let id: UInt64 = lock.withLock {
            nextTimerID += 1
            let id = nextTimerID
            entries.append(Entry(id: id, fireAt: current + delay, cancelled: false, action: action))
            recordedActions[id] = action
            return id
        }
        return Handle(id: id, clock: self)
    }

    /// Invokes a previously scheduled timer callback even if it was already cancelled, simulating a late timer.
    func fireRecordedTimer(id: UInt64) async {
        let action = lock.withLock { recordedActions[id] }
        await action?()
    }

    /// Advances the clock without running due timer callbacks (to test deadline checks before timers run).
    func advanceWithoutFiringTimers(by duration: Duration) {
        lock.withLock {
            current = current + duration
            let seconds = Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
            wall = wall.addingTimeInterval(seconds)
        }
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
        }
        lock.withLock {
            current = target
            let seconds = Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
            wall = wall.addingTimeInterval(seconds)
        }
    }
}

/// Captures every serialized write, checks concurrency == 1, and supports scripted failures and holds.
private actor SaveProbe {
    enum Mode: Sendable {
        case succeed
        case fail
        case hold
    }

    private(set) var requests: [TurnSaveRequest] = []
    private(set) var lastSavedPayload: Data?
    private(set) var maxConcurrent = 0
    private var inFlight = 0
    private var defaultMode: Mode = .succeed
    private var scriptedModes: [Mode] = []
    private var held: [(request: TurnSaveRequest, continuation: CheckedContinuation<Result<Void, Error>, Never>)] = []
    private var holdWaiters: [CheckedContinuation<TurnSaveRequest, Never>] = []

    func setDefault(_ mode: Mode) { defaultMode = mode }
    func script(_ modes: [Mode]) { scriptedModes = modes }

    func waitForHeldSave() async -> TurnSaveRequest {
        if let first = held.first { return first.request }
        return await withCheckedContinuation { holdWaiters.append($0) }
    }

    func releaseNextHeld(succeeding: Bool) {
        guard !held.isEmpty else { return }
        let entry = held.removeFirst()
        if succeeding {
            lastSavedPayload = entry.request.payload
            entry.continuation.resume(returning: .success(()))
        } else {
            entry.continuation.resume(returning: .failure(TestSaveError.diskFull))
        }
    }

    func record(_ request: TurnSaveRequest) async throws {
        inFlight += 1
        maxConcurrent = max(maxConcurrent, inFlight)
        requests.append(request)
        defer { inFlight -= 1 }

        let mode = scriptedModes.isEmpty ? defaultMode : scriptedModes.removeFirst()
        switch mode {
        case .succeed:
            lastSavedPayload = request.payload
        case .fail:
            throw TestSaveError.diskFull
        case .hold:
            let outcome: Result<Void, Error> = await withCheckedContinuation { continuation in
                held.append((request, continuation))
                let waiters = holdWaiters
                holdWaiters.removeAll()
                for waiter in waiters { waiter.resume(returning: request) }
            }
            try outcome.get()
        }
    }

    nonisolated func function() -> TurnSaveFunction {
        { [self] request in try await self.record(request) }
    }
}

private func makeIDs() -> @Sendable () -> String {
    let counter = OSAllocatedUnfairLock(initialState: 0)
    return {
        let next = counter.withLock { value -> Int in
            value += 1
            return value
        }
        return "turn-\(next)"
    }
}

private func decodeLastSaved(from probe: SaveProbe) async throws -> TurnFile {
    let payload = try #require(await probe.lastSavedPayload)
    return try #require(TurnFile.decoded(from: payload))
}

private func makeGate(
    load: TurnLoadFunction = { nil },
    clock: ManualClock = ManualClock(),
    probe: SaveProbe = SaveProbe()
) -> (TurnGate, ManualClock, SaveProbe) {
    let gate = TurnGate(
        load: load,
        now: clock.nowClosure(),
        wallNow: clock.wallClosure(),
        nextID: makeIDs(),
        schedule: clock.scheduler(),
        save: probe.function()
    )
    return (gate, clock, probe)
}

private func waitUntilSending(_ gate: TurnGate, for handle: TurnHandle) async {
    while true {
        if let active = await gate.snapshot().activeTurn,
           active.handle == handle,
           active.step == .sending(saved: false) {
            return
        }
        await Task.yield()
    }
}

private actor GatePeer: LauncherChannel, NativeAppChannel {
    var verifiedFirmware: String? { gateFirmware }
    nonisolated let nativeApps: VerifiedNativeAppRegistry? = gateRegistry
    private(set) var fixedLaunches = 0
    private(set) var nativeLaunches = 0

    func identity() -> Target { gateTarget }
    func requestPIN(clientID: UUID, name: String, boundTo: Target) {}
    func pair(pin: PIN, boundTo: Target) -> PairingToken { gateToken }
    func validate(token: PairingToken, boundTo: Target) -> Validation { .accepted }
    func close() {}

    func openLauncher(_ launcher: FixedLauncher, boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        fixedLaunches += 1
        return .acceptedByTV
    }

    func readCurrentApp(boundTo target: Target, firmware: String) async -> CurrentAppRead {
        .reading(.app(gateHome))
    }

    func launchNativeApp(_ app: NativeApp, boundTo target: Target, firmware: String, window: LaunchWindow) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        nativeLaunches += 1
        return .acceptedByTV
    }
}

private actor GateTransport: LaunchTransport {
    nonisolated let leafSHA256 = gateTarget.leafSHA256
    private let info = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-gate","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-gate-tv"}}}}"#
    private let ok = #"{"STATUS":{"RESULT":"SUCCESS"}}"#
    private var busy = false
    private(set) var dispatched: [VizioRequest] = []

    func exchange(_ request: VizioRequest) throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        return Data(info.utf8)
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        guard window.claim() else { throw PairingFailure.unavailable }
        dispatched.append(request)
        return Data(ok.utf8)
    }

    func close() {}
}

private actor TimedPanelTransport: VizioTransport {
    nonisolated let leafSHA256 = gateTarget.leafSHA256
    private let clock: ManualClock
    private var busy = false
    private var replies: [(delay: Duration, body: String)]

    init(clock: ManualClock, replies: [(Duration, String)]) {
        self.clock = clock
        self.replies = replies
    }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        guard !replies.isEmpty else { throw PairingFailure.unavailable }
        let next = replies.removeFirst()
        await clock.advance(by: next.delay)
        return Data(next.body.utf8)
    }

    func close() {}
}

// MARK: - Section 2 Table & Lifecycle Tests

@Suite(.timeLimit(.minutes(2)))
struct TurnGateLifecycleTests {
    @Test func everyRowOfSection2TableTransitionsAndPersistsCorrectly() async throws {
        let (gate, clock, probe) = makeGate()

        // 1. taken -> sending (saved before last look) -> pass claimed -> sent (memory only) -> opened (saved)
        guard case .taken(let t1) = await gate.take(.phone(action: "youtube"), id: "ticket-1") else {
            Issue.record("expected turn to be taken"); return
        }
        #expect(await gate.snapshot().activeTurn?.step == .taken)
        // Nothing saved during `taken`; cannot issue a pass before `sending` is saved.
        #expect(await probe.requests.isEmpty)
        #expect(await gate.issuePass(for: t1, readingArrivedAt: clock.now) == nil)
        #expect(await gate.phoneAction(for: "ticket-1")?.outcome == nil)

        #expect(await gate.beginSending(for: t1) == .ready)
        #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))
        let sendingRequests = await probe.requests
        try #require(sendingRequests.count == 1)
        #expect(sendingRequests[0].turnNumber == 1)
        #expect(sendingRequests[0].turnID == "ticket-1")
        let savedSending = try #require(TurnFile.decoded(from: sendingRequests[0].payload))
        #expect(savedSending.turn?.step == .sending)
        #expect(savedSending.turn?.outcome == nil)

        // Issue pass after last look and claim it -> `sent` is memory only (no extra write).
        let pass = try #require(await gate.issuePass(for: t1, readingArrivedAt: clock.now))
        #expect(await gate.issuePass(for: t1, readingArrivedAt: clock.now) == nil) // at most one pass per turn
        #expect(pass.claim())
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))
        #expect(await probe.requests.count == 1) // `sent` is memory only!

        // TV answers -> confirmation phase, then fresh proof arrives after claim -> closed as `opened`, saved to disk.
        #expect(await gate.tvAnswered(for: t1))
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: t1, proofArrivedAt: clock.now))
        await gate.flushWrites()

        let afterOpen = await gate.snapshot()
        #expect(afterOpen.activeTurn == nil)
        #expect(afterOpen.lastTurn?.outcome == .opened)
        #expect(afterOpen.lastPhoneAction?.id == "ticket-1")
        #expect(afterOpen.lastPhoneAction?.outcome == .opened)
        let savedClosed = try await decodeLastSaved(from: probe)
        #expect(savedClosed.turn?.step == .closed)
        #expect(savedClosed.turn?.outcome == .opened)

        // 2. taken -> sending -> refused -> notSent (saved), preserving pauseEnded
        guard case .taken(let t2) = await gate.take(.phone(action: "return"), id: "ticket-2") else {
            Issue.record("expected second turn"); return
        }
        #expect(await gate.markPauseEnded(for: t2))
        #expect(await gate.beginSending(for: t2) == .ready)
        let p2 = try #require(await gate.issuePass(for: t2, readingArrivedAt: clock.now))
        #expect(await gate.refuse(for: t2, reason: .changed))
        await gate.flushWrites()
        #expect(!p2.claim()) // cancelled before send
        let phone2 = try #require(await gate.phoneAction(for: "ticket-2"))
        #expect(phone2.outcome == .notSent)
        #expect(phone2.reason == .changed)
        #expect(phone2.pauseEnded == true)

        // 3. sent -> proof never arrives -> closed as unconfirmed (saved)
        guard case .taken(let t3) = await gate.take(.tile) else {
            Issue.record("expected third turn"); return
        }
        #expect(await gate.beginSending(for: t3) == .ready)
        let p3 = try #require(await gate.issuePass(for: t3, readingArrivedAt: clock.now))
        #expect(p3.claim())
        #expect(await gate.tvAnswered(for: t3))
        await clock.advance(by: .seconds(10))
        await gate.flushWrites()
        let afterTimeout = await gate.snapshot()
        #expect(afterTimeout.activeTurn == nil)
        #expect(afterTimeout.lastTurn?.outcome == .unconfirmed)
        // Non-phone turn leaves lastPhoneAction intact.
        #expect(afterTimeout.lastPhoneAction?.id == "ticket-2")

        // 4. Proof arriving before tvAnswered still closes immediately as opened,
        //    and a stale handle from an older turn cannot affect a newer turn.
        guard case .taken(let t4) = await gate.take(.tile) else { Issue.record("expected fourth turn"); return }
        #expect(await gate.beginSending(for: t4) == .ready)
        // Older handle t3 cannot issue a pass, refuse, answer, or confirm t4.
        #expect(await gate.issuePass(for: t3, readingArrivedAt: clock.now) == nil)
        #expect(await !gate.refuse(for: t3, reason: .cancelled))
        #expect(await !gate.tvAnswered(for: t3))
        #expect(await !gate.confirmOpened(for: t3, proofArrivedAt: clock.now))
        let p4 = try #require(await gate.issuePass(for: t4, readingArrivedAt: clock.now))
        #expect(p4.claim())
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: t4, proofArrivedAt: clock.now))
        await gate.flushWrites()
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().lastTurn?.outcome == .opened)

        await gate.shutdown()
    }

    @Test func twoTakersAtTheSameMomentAlwaysGrantExactlyOne() async {
        let (gate, _, _) = makeGate()
        for round in 1...100 {
            let results: [TurnTakeResult] = await withTaskGroup(of: TurnTakeResult.self) { group in
                group.addTask { await gate.take(.phone(action: "youtube"), id: "a-\(round)") }
                group.addTask { await gate.take(.tile, id: "b-\(round)") }
                var collected: [TurnTakeResult] = []
                for await result in group { collected.append(result) }
                return collected
            }
            var taken: [TurnHandle] = []
            var refused: [TurnGateRefusal] = []
            for result in results {
                switch result {
                case .taken(let handle): taken.append(handle)
                case .refused(let reason): refused.append(reason)
                }
            }
            #expect(taken.count == 1)
            #expect(refused == [.busy])
            #expect(await gate.refuse(for: taken[0], reason: .cancelled))
            await gate.flushWrites()
        }
        await gate.shutdown()
    }

    @Test func everyTimerLimitJustUnderAndJustOver() async throws {
        // 1. Pre-send 8 s limit (taken)
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            await clock.advance(by: .milliseconds(7_999))
            #expect(await gate.snapshot().activeTurn?.handle == turn)
            await clock.advance(by: .milliseconds(2))
            await gate.flushWrites()
            #expect(await gate.snapshot().activeTurn == nil)
            #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
            #expect(await gate.snapshot().lastTurn?.reason == .timedOut)
            await gate.shutdown()
        }

        // 2. Pre-send 8 s limit (sending with un-claimed pass) cancels the pass so it can never be claimed later
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            await clock.advance(by: .milliseconds(7_500))
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
            await clock.advance(by: .milliseconds(499)) // t = 7.999 s
            #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))
            await clock.advance(by: .milliseconds(2)) // t = 8.001 s -> pass clipped by turn's 8 s deadline too
            await gate.flushWrites()
            #expect(!pass.claim())
            #expect(await gate.snapshot().activeTurn == nil)
            #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
            await gate.shutdown()
        }

        // 2b. Claim right before 8 s pre-send timeout: cancelling comes too late, turn counts as sent.
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            await clock.advance(by: .milliseconds(7_500))
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
            await clock.advance(by: .milliseconds(499)) // t = 7.999 s
            #expect(pass.claim())
            await clock.advance(by: .milliseconds(2)) // t = 8.001 s -> pre-send timer fires
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))
            #expect(await gate.snapshot().lastTurn == nil)
            await gate.shutdown()
        }

        // 3. Sent without TV answer: 8 s answer limit + 10 s confirmation window = 18 s total
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.phone(action: "netflix"), id: "p-no-answer") else {
                Issue.record("expected turn"); return
            }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
            #expect(pass.claim())
            await clock.advance(by: .milliseconds(7_999))
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))
            await clock.advance(by: .milliseconds(2)) // 8.001 s -> TV answer window ran out
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
            await clock.advance(by: .milliseconds(9_997)) // 17.998 s -> just under 10 s confirm
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
            await clock.advance(by: .milliseconds(3)) // 18.001 s -> unconfirmed
            await gate.flushWrites()
            #expect(await gate.snapshot().activeTurn == nil)
            #expect(await gate.snapshot().lastTurn?.outcome == .unconfirmed)
            #expect(await gate.phoneAction(for: "p-no-answer")?.outcome == .unconfirmed)
            await gate.shutdown()
        }

        // 4. Sent with TV answer at 2 s -> confirmation expires 10 s after answer (at 12 s)
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.phone(action: "hulu"), id: "p-answered") else {
                Issue.record("expected turn"); return
            }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
            #expect(pass.claim())
            await clock.advance(by: .seconds(2))
            #expect(await gate.tvAnswered(for: turn))
            await clock.advance(by: .milliseconds(9_999))
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
            await clock.advance(by: .milliseconds(2))
            await gate.flushWrites()
            #expect(await gate.snapshot().activeTurn == nil)
            #expect(await gate.snapshot().lastTurn?.outcome == .unconfirmed)
            await gate.shutdown()
        }

        // 5. External tile hold: 13 s (3 s release + 10 s confirm)
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            #expect(await gate.markExternalSend(for: turn))
            await clock.advance(by: .milliseconds(12_999))
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
            await clock.advance(by: .milliseconds(2))
            await gate.flushWrites()
            #expect(await gate.snapshot().activeTurn == nil)
            #expect(await gate.snapshot().lastTurn?.outcome == .unconfirmed)
            await gate.shutdown()
        }

        // 6. Automatic refusal cooldown (5 s) and 3-try budget
        do {
            let (gate, clock, _) = makeGate()
            // Refused automatic turn does NOT spend a try, sets 5 s cooldown for automatic only.
            guard case .taken(let auto1) = await gate.take(.automaticReturn) else {
                Issue.record("expected automatic turn"); return
            }
            #expect(auto1.kind == .automaticReturn(attempt: 1))
            #expect(await gate.refuse(for: auto1, reason: .refused))
            #expect(await gate.snapshot().spentAutomaticTries == 0)

            await clock.advance(by: .milliseconds(4_999))
            #expect(await gate.take(.automaticReturn) == .refused(.automaticCooldown))
            // A person's phone turn is not blocked by automatic cooldown.
            guard case .taken(let phone) = await gate.take(.phone(action: "youtube")) else {
                Issue.record("phone turn should not wait on automatic cooldown"); return
            }
            // Busy gate does not spend an automatic try.
            #expect(await gate.take(.automaticReturn) == .refused(.busy))
            #expect(await gate.refuse(for: phone, reason: .cancelled))

            await clock.advance(by: .milliseconds(2))
            // Spend all 3 automatic tries by actually sending them.
            for expectedAttempt in 1...3 {
                guard case .taken(let turn) = await gate.take(.automaticReturn) else {
                    Issue.record("expected automatic attempt \(expectedAttempt)"); return
                }
                #expect(turn.kind == .automaticReturn(attempt: expectedAttempt))
                #expect(await gate.beginSending(for: turn) == .ready)
                let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
                #expect(pass.claim())
                #expect(await gate.snapshot().spentAutomaticTries == expectedAttempt)
                #expect(await gate.tvAnswered(for: turn))
                await clock.advance(by: .seconds(10))
            }
            #expect(await gate.take(.automaticReturn) == .refused(.automaticTriesExhausted))
            await gate.resetAutomaticTries()
            guard case .taken(let resetTurn) = await gate.take(.automaticReturn) else {
                Issue.record("expected reset automatic turn"); return
            }
            #expect(resetTurn.kind == .automaticReturn(attempt: 1))
            await gate.shutdown()
        }
    }
}

// MARK: - Writer Failure, Hang, Late Return, Older Turn & Recovery Tests

@Suite(.timeLimit(.minutes(2)))
struct TurnGateWriterTests {
    @Test func saveFailureShutsGateRetriesEvery5sAndRecoversAutomatically() async throws {
        let (gate, clock, probe) = makeGate()
        await probe.setDefault(.fail)

        guard case .taken(let t1) = await gate.take(.phone(action: "youtube"), id: "p-fail") else {
            Issue.record("expected turn"); return
        }
        #expect(await gate.beginSending(for: t1) == .refused(.storageUnavailable))
        let snap1 = await gate.snapshot()
        #expect(snap1.storageBlocked == true)
        #expect(snap1.activeTurn == nil)
        #expect(snap1.lastTurn?.outcome == .notSent)
        #expect(snap1.lastTurn?.reason == .storageUnavailable)
        #expect(await gate.issuePass(for: t1, readingArrivedAt: clock.now) == nil)
        #expect(await gate.take(.tile) == .refused(.storageUnavailable))

        // Just under 5 s: still shut, no retry yet.
        await clock.advance(by: .milliseconds(4_999))
        #expect(await probe.requests.count == 1)
        #expect(await gate.snapshot().storageBlocked == true)

        // Just over 5 s: first retry fails -> stays shut, schedules another 5 s retry.
        await clock.advance(by: .milliseconds(2))
        await gate.flushWrites()
        #expect(await probe.requests.count == 2)
        #expect(await gate.snapshot().storageBlocked == true)
        #expect(await gate.take(.tile) == .refused(.storageUnavailable))

        // Storage works again; just under 10 s still shut, at 10 s retry succeeds and opens gate.
        await probe.setDefault(.succeed)
        await clock.advance(by: .milliseconds(4_998))
        #expect(await gate.snapshot().storageBlocked == true)
        await clock.advance(by: .milliseconds(3))
        await gate.flushWrites()

        #expect(await gate.snapshot().storageBlocked == false)
        let saved = try await decodeLastSaved(from: probe)
        #expect(saved.turn?.id == "p-fail")
        #expect(saved.turn?.step == .closed)
        #expect(saved.turn?.outcome == .notSent)

        // Gate is open again and a new turn succeeds normally.
        guard case .taken(let t2) = await gate.take(.tile) else {
            Issue.record("expected gate to open after save recovery"); return
        }
        #expect(await gate.beginSending(for: t2) == .ready)
        #expect(await probe.maxConcurrent == 1)
        await gate.shutdown()
    }

    @Test func hungSaveTimesOutAt8sAndLateCompletionIsFollowedByClosedState() async throws {
        let (gate, clock, probe) = makeGate()
        await probe.script([.hold, .succeed])

        guard case .taken(let t1) = await gate.take(.phone(action: "disneyPlus"), id: "p-hang") else {
            Issue.record("expected turn"); return
        }
        let beginTask = Task { await gate.beginSending(for: t1) }
        let heldReq = await probe.waitForHeldSave()
        #expect(heldReq.turnNumber == 1)
        #expect(heldReq.turnID == "p-hang")

        // At 7.999 s the turn is still waiting.
        await clock.advance(by: .milliseconds(7_999))
        #expect(await gate.snapshot().activeTurn?.step == .sending(saved: false))

        // At 8.001 s the gate's own timer closes the turn as notSent AND sets storageBlocked (item 6).
        await clock.advance(by: .milliseconds(2))
        #expect(await beginTask.value == .refused(.timedOut))
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
        #expect(await gate.snapshot().storageBlocked == true)
        #expect(await gate.take(.tile) == .refused(.storageUnavailable))
        #expect(await gate.issuePass(for: t1, readingArrivedAt: clock.now) == nil)

        // While the hung save has not returned, a 5 s retry tick keeps storageBlocked set.
        await clock.advance(by: .milliseconds(5_001))
        #expect(await gate.snapshot().storageBlocked == true)
        #expect(await probe.requests.count == 1)

        // Release the hung save late: writer must stay strictly serialized and immediately overwrite with closed,
        // then clear storageBlocked once the closed write succeeds.
        await probe.releaseNextHeld(succeeding: true)
        await gate.flushWrites()

        let requests = await probe.requests
        #expect(requests.count == 2)
        #expect(requests[0].sequence < requests[1].sequence)
        #expect(await probe.maxConcurrent == 1)
        let finalFile = try await decodeLastSaved(from: probe)
        #expect(finalFile.turn?.id == "p-hang")
        #expect(finalFile.turn?.step == .closed)
        #expect(finalFile.turn?.outcome == .notSent)
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().storageBlocked == false)
        if case .taken = await gate.take(.tile) {} else { Issue.record("gate should reopen once closed save finishes") }
        await gate.shutdown()
    }

    @Test func hungSaveTimingOutThenFailingLateRecoversOn5sRetry() async throws {
        let (gate, clock, probe) = makeGate()
        await probe.script([.hold, .succeed])

        guard case .taken(let t1) = await gate.take(.tile, id: "hang-then-fail") else { Issue.record("expected t1"); return }
        let b1 = Task { await gate.beginSending(for: t1) }
        _ = await probe.waitForHeldSave()
        await clock.advance(by: .milliseconds(8_001))
        #expect(await b1.value == .refused(.timedOut))
        #expect(await gate.snapshot().storageBlocked == true)
        #expect(await gate.take(.tile) == .refused(.storageUnavailable))

        // Late failure keeps storageBlocked true until the 5 s retry writes the closed state.
        await probe.releaseNextHeld(succeeding: false)
        await gate.flushWrites()
        #expect(await gate.snapshot().storageBlocked == true)

        await clock.advance(by: .milliseconds(5_001))
        await gate.flushWrites()
        #expect(await gate.snapshot().storageBlocked == false)
        let saved = try await decodeLastSaved(from: probe)
        #expect(saved.turn?.id == "hang-then-fail")
        #expect(saved.turn?.outcome == .notSent)
        await gate.shutdown()
    }

    @Test func olderTurnSaveCannotSatisfyOrOverwriteNewerTurn() async throws {
        let (gate, clock, probe) = makeGate()
        // Save 1 (t1 sending) succeeds; Save 2 (t1 closed) holds; Save 3 (t2 sending) succeeds.
        await probe.script([.succeed, .hold, .succeed])

        guard case .taken(let t1) = await gate.take(.tile, id: "old-turn") else {
            Issue.record("expected t1"); return
        }
        #expect(await gate.beginSending(for: t1) == .ready)
        let p1 = try #require(await gate.issuePass(for: t1, readingArrivedAt: clock.now))
        #expect(p1.claim())
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: t1, proofArrivedAt: clock.now))

        // Wait until t1's closed save is in flight and held.
        let heldOld = await probe.waitForHeldSave()
        #expect(heldOld.turnNumber == 1)
        #expect(heldOld.turnID == "old-turn")

        // Memory already decided t1 is closed, so t2 can start. Its sending save must wait behind t1's in-flight write.
        guard case .taken(let t2) = await gate.take(.phone(action: "peacock"), id: "new-turn") else {
            Issue.record("expected t2"); return
        }
        let t2Begin = Task { await gate.beginSending(for: t2) }
        await waitUntilSending(gate, for: t2)
        #expect(await gate.snapshot().activeTurn?.step == .sending(saved: false))
        #expect(await gate.issuePass(for: t2, readingArrivedAt: clock.now) == nil)

        // When old-turn's save returns, it must NOT satisfy t2; t2's own save runs next and lands last.
        await probe.releaseNextHeld(succeeding: true)
        #expect(await t2Begin.value == .ready)
        await gate.flushWrites()

        let requests = await probe.requests
        #expect(requests.map(\.turnNumber) == [1, 1, 2])
        #expect(requests.map(\.turnID) == ["old-turn", "old-turn", "new-turn"])
        #expect(await probe.maxConcurrent == 1)

        let disk = try await decodeLastSaved(from: probe)
        #expect(disk.turn?.id == "new-turn")
        #expect(disk.turn?.turnNumber == 2)
        #expect(disk.turn?.step == .sending)
        await gate.shutdown()
    }

    @Test func closeSaveFailureShutsGateUntilRetrySucceeds() async throws {
        let (gate, clock, probe) = makeGate()
        await probe.script([.succeed, .fail, .succeed])

        guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
        #expect(await gate.beginSending(for: turn) == .ready)
        let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
        #expect(pass.claim())
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: turn, proofArrivedAt: clock.now))
        await gate.flushWrites()

        // Memory closed as opened, but failed close save shuts the gate.
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().lastTurn?.outcome == .opened)
        #expect(await gate.snapshot().storageBlocked == true)
        #expect(await gate.take(.tile) == .refused(.storageUnavailable))

        await clock.advance(by: .milliseconds(5_001))
        await gate.flushWrites()
        #expect(await gate.snapshot().storageBlocked == false)
        let saved = try await decodeLastSaved(from: probe)
        #expect(saved.turn?.outcome == .opened)
        await gate.shutdown()
    }

    @Test func lateFailureOfOlderCloseSaveShutsGateAndPreventsNewerTurnFromSending() async throws {
        let (gate, clock, probe) = makeGate()
        // Save 1 (t1 sending) succeeds; Save 2 (t1 closed) holds; Save 3 (retry) succeeds.
        await probe.script([.succeed, .hold, .succeed])

        guard case .taken(let t1) = await gate.take(.tile, id: "hung-1") else { Issue.record("expected t1"); return }
        #expect(await gate.beginSending(for: t1) == .ready)
        let p1 = try #require(await gate.issuePass(for: t1, readingArrivedAt: clock.now))
        #expect(p1.claim())
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: t1, proofArrivedAt: clock.now))
        let heldClose = await probe.waitForHeldSave()
        #expect(heldClose.turnNumber == 1)

        guard case .taken(let t2) = await gate.take(.tile, id: "after-1") else { Issue.record("expected t2"); return }
        let b2 = Task { await gate.beginSending(for: t2) }
        await waitUntilSending(gate, for: t2)

        // Held close save from t1 fails late -> gate shuts and t2 must NOT send.
        await probe.releaseNextHeld(succeeding: false)
        #expect(await b2.value == .refused(.storageUnavailable))
        #expect(await gate.snapshot().storageBlocked == true)
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.issuePass(for: t2, readingArrivedAt: clock.now) == nil)

        // Recovery succeeds after 5 s retry.
        await clock.advance(by: .milliseconds(5_001))
        await gate.flushWrites()
        #expect(await gate.snapshot().storageBlocked == false)
        await gate.shutdown()
    }
}

// MARK: - Restart Recovery Tests (All Four Cases)

@Suite(.timeLimit(.minutes(2)))
struct TurnGateRestartTests {
    @Test func missingFileStartsOpenWithCleanState() async {
        let clock = ManualClock()
        let recovery = TurnGate.recover(from: { nil }, now: clock.now, wallNow: clock.wallNow)
        #expect(recovery.kind == .missing)
        #expect(recovery.restartHoldUntil == nil)
        #expect(recovery.lastTurn == nil)
        #expect(recovery.lastPhoneAction == nil)
        #expect(recovery.spentAutomaticTries == 0)
        #expect(recovery.powerOnReopenBlocked == false)

        let (gate, _, probe) = makeGate(load: { nil }, clock: clock)
        #expect(await probe.requests.isEmpty)
        #expect(await gate.snapshot().restartHoldActive == false)
        if case .taken = await gate.take(.tile) {} else { Issue.record("gate should be open on missing file") }
        await gate.shutdown()
    }

    @Test func closedFileStartsOpenAndPreservesLastPhoneAction() async throws {
        let clock = ManualClock()
        let phone = PhoneActionRecord(
            id: "ticket-closed", action: "youtube", outcome: .opened,
            reason: nil, pauseEnded: false, updatedAt: clock.wallNow
        )
        let turn = TurnRecord(
            id: "ticket-closed", turnNumber: 4, kind: .phone(action: "youtube"),
            step: .closed, outcome: .opened, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
        )
        let bytes = try TurnFile(turn: turn, lastPhoneAction: phone).encoded()

        let recovery = TurnGate.recover(from: { bytes }, now: clock.now, wallNow: clock.wallNow)
        #expect(recovery.kind == .closed)
        #expect(recovery.restartHoldUntil == nil)
        #expect(recovery.lastPhoneAction == phone)
        #expect(recovery.spentAutomaticTries == 0)
        #expect(recovery.powerOnReopenBlocked == false)

        let (gate, _, probe) = makeGate(load: { bytes }, clock: clock)
        #expect(await probe.requests.isEmpty)
        #expect(await gate.phoneAction(for: "ticket-closed") == phone)
        // Last phone action's ID cannot be taken again (item 9).
        #expect(await gate.take(.phone(action: "youtube"), id: "ticket-closed") == .refused(.duplicateID))
        #expect(await gate.take(.tile, id: "ticket-closed") == .refused(.duplicateID))
        #expect(await gate.snapshot().turnCount == 4)

        guard case .taken(let next) = await gate.take(.tile) else {
            Issue.record("gate should be open after closed turn"); return
        }
        #expect(next.turnNumber == 5)
        await gate.shutdown()
    }

    @Test func openPhoneTurnStaysOpenUntilNextSendingSaveSoSecondRestartKeepsHold() async throws {
        let clock = ManualClock()
        let openTurn = TurnRecord(
            id: "ticket-open", turnNumber: 2, kind: .phone(action: "return"),
            step: .sending, outcome: nil, reason: nil, pauseEnded: true, updatedAt: clock.wallNow
        )
        let openPhone = PhoneActionRecord(
            id: "ticket-open", action: "return", outcome: nil,
            reason: nil, pauseEnded: true, updatedAt: clock.wallNow
        )
        let bytes = try TurnFile(turn: openTurn, lastPhoneAction: openPhone).encoded()

        let recovery = TurnGate.recover(from: { bytes }, now: clock.now, wallNow: clock.wallNow)
        #expect(recovery.kind == .open(openTurn))
        #expect(recovery.restartHoldUntil == clock.now + .seconds(10))
        #expect(recovery.lastTurn?.step == .closed)
        #expect(recovery.lastTurn?.outcome == .unconfirmed)
        #expect(recovery.lastPhoneAction?.id == "ticket-open")
        #expect(recovery.lastPhoneAction?.outcome == .unconfirmed)
        #expect(recovery.lastPhoneAction?.pauseEnded == true)
        #expect(recovery.lastTurn?.updatedAt == openTurn.updatedAt)
        #expect(recovery.lastPhoneAction?.updatedAt == openTurn.updatedAt)

        // Restarting 45 minutes later preserves the saved updatedAt instead of resetting it to wallNow.
        let laterWall = clock.wallNow.addingTimeInterval(45 * 60)
        let laterRecovery = TurnGate.recover(from: { bytes }, now: clock.now, wallNow: laterWall)
        #expect(laterRecovery.lastTurn?.updatedAt == openTurn.updatedAt)
        #expect(laterRecovery.lastPhoneAction?.updatedAt == openTurn.updatedAt)
        let laterClock = ManualClock(start: clock.now, wallStart: laterWall)
        let (laterGate, _, _) = makeGate(load: { bytes }, clock: laterClock)
        let laterSnap = await laterGate.snapshot()
        #expect(laterSnap.lastPhoneAction?.updatedAt == openTurn.updatedAt)
        #expect(laterSnap.lastPhoneActionMonotonic == nil)
        await laterGate.shutdown()

        let (gate1, _, probe1) = makeGate(load: { bytes }, clock: clock)
        // Startup writes nothing: open file remains on disk until the next turn saves `sending`.
        #expect(await probe1.requests.isEmpty)

        // Gate is shut just under 10 s, opens just over 10 s.
        await clock.advance(by: .milliseconds(9_999))
        #expect(await gate1.snapshot().restartHoldActive == true)
        #expect(await gate1.take(.tile) == .refused(.restartHold))

        // A second restart before any new turn saves `sending` reads the same open file
        // and enforces `unconfirmed` and the full 10 s hold again (item 3).
        let clock2 = ManualClock()
        let (gate2, _, probe2) = makeGate(load: { bytes }, clock: clock2)
        #expect(await probe2.requests.isEmpty)
        #expect(await gate2.snapshot().recoveryKind == .open(openTurn))
        #expect(await gate2.snapshot().lastTurn?.outcome == .unconfirmed)
        #expect(await gate2.phoneAction(for: "ticket-open")?.outcome == .unconfirmed)
        #expect(await gate2.snapshot().restartHoldActive == true)
        await clock2.advance(by: .milliseconds(9_999))
        #expect(await gate2.take(.tile) == .refused(.restartHold))
        await clock2.advance(by: .milliseconds(2))
        #expect(await gate2.snapshot().restartHoldActive == false)
        // Recovered phone action ID still cannot be taken again.
        #expect(await gate2.take(.phone(action: "return"), id: "ticket-open") == .refused(.duplicateID))

        // Only when the next turn saves `sending` does Turn.json get replaced on disk.
        guard case .taken(let afterHold) = await gate2.take(.tile) else {
            Issue.record("gate should open after 10 s hold"); return
        }
        #expect(afterHold.turnNumber == 3)
        #expect(await probe2.requests.isEmpty)
        #expect(await gate2.beginSending(for: afterHold) == .ready)
        #expect(await probe2.requests.count == 1)
        let replaced = try await decodeLastSaved(from: probe2)
        #expect(replaced.turn?.turnNumber == 3)
        #expect(replaced.turn?.step == .sending)

        await gate1.shutdown()
        await gate2.shutdown()
    }

    @Test func openAutomaticTurnSpendsItsTriesAcrossRepeatedRestarts() async throws {
        let clock = ManualClock()
        let priorPhone = PhoneActionRecord(
            id: "old-phone", action: "netflix", outcome: .opened,
            reason: nil, pauseEnded: false, updatedAt: clock.wallNow
        )
        let openAuto = TurnRecord(
            id: "auto-2", turnNumber: 7, kind: .automaticReturn(attempt: 2),
            step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
        )
        let bytes = try TurnFile(turn: openAuto, lastPhoneAction: priorPhone).encoded()

        let (gate1, _, probe1) = makeGate(load: { bytes }, clock: clock)
        #expect(await probe1.requests.isEmpty)
        #expect(await gate1.snapshot().spentAutomaticTries == 2)
        #expect(await gate1.phoneAction(for: "old-phone") == priorPhone)

        // A second restart before a new sending save keeps the 2 spent tries AND the 10 s hold.
        let clockSecond = ManualClock()
        let (gateSecond, _, _) = makeGate(load: { bytes }, clock: clockSecond)
        #expect(await gateSecond.snapshot().spentAutomaticTries == 2)
        #expect(await gateSecond.snapshot().restartHoldActive == true)
        #expect(await gateSecond.take(.automaticReturn) == .refused(.restartHold))

        await clockSecond.advance(by: .seconds(10))
        // Only try #3 remains.
        guard case .taken(let third) = await gateSecond.take(.automaticReturn) else {
            Issue.record("expected 3rd automatic attempt"); return
        }
        #expect(third.kind == .automaticReturn(attempt: 3))
        #expect(await gateSecond.beginSending(for: third) == .ready)

        // Crash on try #3 -> restart sees 3 spent tries and stops automatic returns until reset.
        let crashBytes = try TurnFile(
            turn: TurnRecord(
                id: third.id, turnNumber: third.turnNumber, kind: third.kind,
                step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
            ),
            lastPhoneAction: priorPhone
        ).encoded()
        let (gateAfterThirdCrash, clock3, _) = makeGate(load: { crashBytes }, clock: ManualClock())
        await clock3.advance(by: .seconds(10))
        #expect(await gateAfterThirdCrash.snapshot().spentAutomaticTries == 3)
        #expect(await gateAfterThirdCrash.take(.automaticReturn) == .refused(.automaticTriesExhausted))
        await gate1.shutdown()
        await gateSecond.shutdown()
        await gateAfterThirdCrash.shutdown()
    }

    @Test func openPowerOnReopenBlocksRepeatUntilResetWithoutSpendingAutomaticTries() async throws {
        let clock = ManualClock()
        let openReopen = TurnRecord(
            id: "reopen-1", turnNumber: 5, kind: .powerOnReopen,
            step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
        )
        let bytes = try TurnFile(turn: openReopen, lastPhoneAction: nil).encoded()

        let recovery = TurnGate.recover(from: { bytes }, now: clock.now, wallNow: clock.wallNow)
        #expect(recovery.kind == .open(openReopen))
        #expect(recovery.spentAutomaticTries == 0)
        #expect(recovery.powerOnReopenBlocked == true)
        #expect(recovery.restartHoldUntil == clock.now + .seconds(10))

        // First restart and second restart both keep the 10 s hold, unconfirmed, blocked powerOnReopen, and 0 automatic tries.
        let (gate1, _, probe1) = makeGate(load: { bytes }, clock: clock)
        #expect(await probe1.requests.isEmpty)
        let clock2 = ManualClock()
        let (gate2, _, _) = makeGate(load: { bytes }, clock: clock2)
        #expect(await gate2.snapshot().lastTurn?.outcome == .unconfirmed)
        #expect(await gate2.snapshot().spentAutomaticTries == 0)
        #expect(await gate2.snapshot().powerOnReopenBlocked == true)
        #expect(await gate2.take(.powerOnReopen) == .refused(.restartHold))

        await clock2.advance(by: .seconds(10))
        // Still blocked until power or screen changes.
        #expect(await gate2.take(.powerOnReopen) == .refused(.powerOnReopenBlocked))

        // Must NOT use up any of the three automatic returns.
        for expectedAttempt in 1...3 {
            guard case .taken(let autoTurn) = await gate2.take(.automaticReturn) else {
                Issue.record("expected automatic return attempt \(expectedAttempt)"); return
            }
            #expect(autoTurn.kind == .automaticReturn(attempt: expectedAttempt))
            #expect(await gate2.beginSending(for: autoTurn) == .ready)
            let pass = try #require(await gate2.issuePass(for: autoTurn, readingArrivedAt: clock2.now))
            #expect(pass.claim())
            await clock2.advance(by: .milliseconds(1))
            #expect(await gate2.confirmOpened(for: autoTurn, proofArrivedAt: clock2.now))
        }
        #expect(await gate2.take(.automaticReturn) == .refused(.automaticTriesExhausted))
        #expect(await gate2.take(.powerOnReopen) == .refused(.powerOnReopenBlocked))

        // Power or screen change resets both automatic tries and the recovered power-on reopen hold.
        await gate2.resetAutomaticTries()
        #expect(await gate2.snapshot().powerOnReopenBlocked == false)
        guard case .taken(let reopenAfterReset) = await gate2.take(.powerOnReopen) else {
            Issue.record("expected powerOnReopen after reset"); return
        }
        #expect(reopenAfterReset.kind == .powerOnReopen)

        await gate1.shutdown()
        await gate2.shutdown()
    }

    @Test func unreadableFileAndUnincrementableTurnNumberHoldGateFor10s() async throws {
        let clock = ManualClock()
        let corruptPayloads: [Data] = [
            Data(),
            Data("not json".utf8),
            Data(#"{"version":99,"turn":null,"lastPhoneAction":null}"#.utf8),
            // turnNumber == UInt64.max cannot be increased safely (item 10), closed or open.
            try TurnFile(
                turn: TurnRecord(
                    id: "max-closed", turnNumber: UInt64.max, kind: .tile,
                    step: .closed, outcome: .opened, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
                ),
                lastPhoneAction: nil
            ).encoded(),
            try TurnFile(
                turn: TurnRecord(
                    id: "max-open", turnNumber: UInt64.max, kind: .tile,
                    step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
                ),
                lastPhoneAction: nil
            ).encoded(),
            try TurnFile(
                turn: TurnRecord(
                    id: "bad-1", turnNumber: 1, kind: .tile,
                    step: .sending, outcome: .opened, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
                ),
                lastPhoneAction: nil
            ).encoded(),
            try TurnFile(
                turn: TurnRecord(
                    id: "bad-2", turnNumber: 1, kind: .tile,
                    step: .closed, outcome: nil, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
                ),
                lastPhoneAction: nil
            ).encoded(),
            try TurnFile(
                turn: TurnRecord(
                    id: "bad-3", turnNumber: 1, kind: .automaticReturn(attempt: 0),
                    step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
                ),
                lastPhoneAction: nil
            ).encoded(),
            try TurnFile(
                turn: nil,
                lastPhoneAction: PhoneActionRecord(
                    id: "dangling", action: "youtube", outcome: nil,
                    reason: nil, pauseEnded: false, updatedAt: clock.wallNow
                )
            ).encoded()
        ]

        for payload in corruptPayloads {
            let recovery = TurnGate.recover(from: { payload }, now: clock.now, wallNow: clock.wallNow)
            #expect(recovery.kind == .unreadable)
            #expect(recovery.restartHoldUntil == clock.now + .seconds(10))
            #expect(recovery.lastTurn == nil)
            #expect(recovery.lastPhoneAction == nil)
            #expect(recovery.lastTurnNumber == 0)
        }

        // UInt64.max - 1 CAN be increased safely once.
        let maxMinusOne = try TurnFile(
            turn: TurnRecord(
                id: "ok-max-1", turnNumber: UInt64.max - 1, kind: .tile,
                step: .closed, outcome: .opened, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
            ),
            lastPhoneAction: nil
        ).encoded()
        let okRecovery = TurnGate.recover(from: { maxMinusOne }, now: clock.now, wallNow: clock.wallNow)
        #expect(okRecovery.kind == .closed)
        #expect(okRecovery.lastTurnNumber == UInt64.max - 1)

        // Throwing loader is unreadable (10 s hold), never missing.
        let thrownRecovery = TurnGate.recover(from: { throw TestSaveError.diskFull }, now: clock.now, wallNow: clock.wallNow)
        #expect(thrownRecovery.kind == .unreadable)
        #expect(thrownRecovery.restartHoldUntil == clock.now + .seconds(10))

        // Unreadable file stays untouched until next sending save; a second restart gets 10 s hold too.
        let (gate, _, probe) = makeGate(load: { Data("{broken".utf8) }, clock: clock)
        #expect(await probe.requests.isEmpty)
        await clock.advance(by: .milliseconds(9_999))
        #expect(await gate.take(.tile) == .refused(.restartHold))
        await clock.advance(by: .milliseconds(2))
        if case .taken = await gate.take(.tile) {} else { Issue.record("gate should open after 10 s hold") }
        await gate.shutdown()
    }

    @Test func realPrivateDirectoryHugeFileLinksAndWrongModeAreUnreadableNotMissing() async throws {
        let baseURL = FileManager.default.temporaryDirectory.appendingPathComponent("turn-gate-private-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: baseURL, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: baseURL) }
        let dir = try PrivateDirectory(baseURL.path)
        let turnPath = baseURL.appendingPathComponent("Turn.json").path

        // 1. Missing file -> .missing, open immediately.
        do {
            let clock = ManualClock()
            let (gate, _, _) = makeGate(load: { try dir.data("Turn.json") }, clock: clock)
            #expect(await gate.snapshot().recoveryKind == .missing)
            #expect(await gate.snapshot().restartHoldActive == false)
            if case .taken = await gate.take(.tile) {} else { Issue.record("missing file should start open") }
            await gate.shutdown()
        }

        // 2. Huge file (> 16 KiB limit in PrivateDirectory.data) -> .unreadable with 10 s hold.
        do {
            let huge = Data(repeating: 0x20, count: 20_000)
            try dir.save(data: huge, to: "Turn.json")
            let clock = ManualClock()
            let (gate, _, _) = makeGate(load: { try dir.data("Turn.json") }, clock: clock)
            #expect(await gate.snapshot().recoveryKind == .unreadable)
            #expect(await gate.snapshot().restartHoldActive == true)
            await clock.advance(by: .milliseconds(9_999))
            #expect(await gate.take(.tile) == .refused(.restartHold))
            await clock.advance(by: .milliseconds(2))
            if case .taken = await gate.take(.tile) {} else { Issue.record("should open after 10 s hold") }
            await gate.shutdown()
            try dir.remove("Turn.json")
        }

        // 3. Symlink -> .unreadable with 10 s hold.
        do {
            let valid = try TurnFile(turn: nil, lastPhoneAction: nil).encoded()
            try dir.save(data: valid, to: "RealTurn.json")
            let targetPath = baseURL.appendingPathComponent("RealTurn.json").path
            try FileManager.default.createSymbolicLink(atPath: turnPath, withDestinationPath: targetPath)
            let clock = ManualClock()
            let (gate, _, _) = makeGate(load: { try dir.data("Turn.json") }, clock: clock)
            #expect(await gate.snapshot().recoveryKind == .unreadable)
            #expect(await gate.snapshot().restartHoldActive == true)
            #expect(await gate.take(.tile) == .refused(.restartHold))
            await clock.advance(by: .seconds(10))
            if case .taken = await gate.take(.tile) {} else { Issue.record("should open after 10 s hold") }
            await gate.shutdown()
            try FileManager.default.removeItem(atPath: turnPath)
            try dir.remove("RealTurn.json")
        }

        // 4. Hard link -> .unreadable with 10 s hold.
        do {
            let valid = try TurnFile(turn: nil, lastPhoneAction: nil).encoded()
            try dir.save(data: valid, to: "Turn.json")
            let aliasPath = baseURL.appendingPathComponent("TurnAlias.json").path
            try FileManager.default.linkItem(atPath: turnPath, toPath: aliasPath)
            let clock = ManualClock()
            let (gate, _, _) = makeGate(load: { try dir.data("Turn.json") }, clock: clock)
            #expect(await gate.snapshot().recoveryKind == .unreadable)
            #expect(await gate.snapshot().restartHoldActive == true)
            #expect(await gate.take(.tile) == .refused(.restartHold))
            await gate.shutdown()
            try FileManager.default.removeItem(atPath: aliasPath)
            try dir.remove("Turn.json")
        }

        // 5. Wrong file mode (0644 instead of 0600) -> .unreadable with 10 s hold.
        do {
            let valid = try TurnFile(turn: nil, lastPhoneAction: nil).encoded()
            try dir.save(data: valid, to: "Turn.json")
            #expect(chmod(turnPath, 0o644) == 0)
            let clock = ManualClock()
            let (gate, _, _) = makeGate(load: { try dir.data("Turn.json") }, clock: clock)
            #expect(await gate.snapshot().recoveryKind == .unreadable)
            #expect(await gate.snapshot().restartHoldActive == true)
            await clock.advance(by: .milliseconds(9_999))
            #expect(await gate.take(.tile) == .refused(.restartHold))
            await clock.advance(by: .milliseconds(2))
            if case .taken = await gate.take(.tile) {} else { Issue.record("should open after 10 s hold") }
            await gate.shutdown()
            #expect(chmod(turnPath, 0o600) == 0)
            try dir.remove("Turn.json")
        }
    }
}

// MARK: - Pass (`LaunchWindow`) & Gated Coordinator Tests

@Suite(.timeLimit(.minutes(2)))
struct TurnPassAndCoordinatorTests {
    @Test func passClaimSucceedsAt0Point9sAndFailsAt1Point1sAndRejectsSecondUse() async throws {
        // 0.9 s -> succeeds once, second use fails
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let readingTime = clock.now
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: readingTime))
            await clock.advance(by: .milliseconds(900))
            #expect(pass.claim())
            #expect(!pass.claim()) // second use rejected
            #expect(!pass.cancelBeforeSend()) // cancelling came after claim
            await gate.shutdown()
        }

        // 1.1 s -> fails, cancelBeforeSend proves nothing left
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let readingTime = clock.now
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: readingTime))
            await clock.advance(by: .milliseconds(1_100))
            #expect(!pass.claim())
            #expect(pass.cancelBeforeSend())
            await gate.shutdown()
        }

        // Future readingArrivedAt is refused.
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            #expect(await gate.issuePass(for: turn, readingArrivedAt: clock.now + .milliseconds(100)) == nil)
            await gate.shutdown()
        }
    }

    @Test func cancelAndClaimRacingManyTimesOverAlwaysAgreeOnWinner() async throws {
        let (gate, clock, _) = makeGate()
        var claimWins = 0
        var cancelWins = 0

        for _ in 1...200 {
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))

            async let claimResult: Bool = Task.detached { pass.claim() }.value
            async let cancelResult: Bool = Task.detached { pass.cancelBeforeSend() }.value
            let (claimed, cancelCameFirst) = await (claimResult, cancelResult)

            // Exactly one must win — never both, never neither.
            #expect(claimed != cancelCameFirst)
            if claimed {
                claimWins += 1
                // Gate must treat the turn as sent and refuse cannot downgrade it to notSent.
                #expect(await !gate.refuse(for: turn, reason: .cancelled))
                #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))
                await clock.advance(by: .milliseconds(1))
                #expect(await gate.confirmOpened(for: turn, proofArrivedAt: clock.now))
            } else {
                cancelWins += 1
                #expect(await gate.refuse(for: turn, reason: .cancelled))
                #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
            }
            await gate.flushWrites()
        }

        #expect(claimWins + cancelWins == 200)
        await gate.shutdown()
    }

    @Test func gatedCoordinatorRefusesForeignStandaloneStaleAndReusedPassesAcrossAllDispatchPaths() async throws {
        let (gate, clock, _) = makeGate()
        let (otherGate, otherClock, _) = makeGate()
        let store = Memory()
        let peer = GatePeer()
        let coordinator = PairingCoordinator(store: store, launcher: gateLauncher, nativeApps: gateRegistry, gate: gate)
        try await coordinator.pair(selected: gateTarget, confirmed: true, peer: peer) { try PIN("0000") }

        // 1. Standalone pass not made by any gate -> refused on openLauncher and launchNativeApp.
        let standalone = LaunchWindow(readingArrivedAt: clock.now, turnDeadline: clock.now + .seconds(10), now: clock.nowClosure())
        #expect(await coordinator.openLauncher(on: gateTarget, window: standalone) == .notSent(.unavailable))
        #expect(await coordinator.launchNativeApp(.youtube, on: gateTarget, firmware: gateFirmware, window: standalone) == .notSent(.unavailable))
        #expect(await peer.fixedLaunches == 0)
        #expect(await peer.nativeLaunches == 0)
        #expect(await coordinator.isConnected)

        // 2. Pass from a different gate -> refused.
        guard case .taken(let otherTurn) = await otherGate.take(.tile) else { Issue.record("expected other turn"); return }
        #expect(await otherGate.beginSending(for: otherTurn) == .ready)
        let foreignPass = try #require(await otherGate.issuePass(for: otherTurn, readingArrivedAt: otherClock.now))
        #expect(await coordinator.openLauncher(on: gateTarget, window: foreignPass) == .notSent(.unavailable))
        #expect(!foreignPass.wasClaimed)

        // 3. Valid pass from this gate -> accepted once; second use refused.
        guard case .taken(let turn1) = await gate.take(.tile) else { Issue.record("expected turn 1"); return }
        #expect(await gate.beginSending(for: turn1) == .ready)
        let pass1 = try #require(await gate.issuePass(for: turn1, readingArrivedAt: clock.now))
        #expect(await coordinator.openLauncher(on: gateTarget, window: pass1) == .acceptedByTV)
        #expect(await peer.fixedLaunches == 1)
        #expect(await coordinator.openLauncher(on: gateTarget, window: pass1) == .notSent(.unavailable))
        #expect(await peer.fixedLaunches == 1)
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: turn1, proofArrivedAt: clock.now))

        // 4. Pass from an earlier turn (turn 1) refused even while turn 2 is open and saved.
        guard case .taken(let turn2) = await gate.take(.tile) else { Issue.record("expected turn 2"); return }
        #expect(await gate.beginSending(for: turn2) == .ready)
        let pass2 = try #require(await gate.issuePass(for: turn2, readingArrivedAt: clock.now))
        // Unclaimed pass from an earlier turn (simulate turn 2 refused, turn 3 active).
        #expect(await gate.refuse(for: turn2, reason: .cancelled))
        guard case .taken(let turn3) = await gate.take(.tile) else { Issue.record("expected turn 3"); return }
        #expect(await gate.beginSending(for: turn3) == .ready)
        _ = try #require(await gate.issuePass(for: turn3, readingArrivedAt: clock.now))
        #expect(await coordinator.launchNativeApp(.youtube, on: gateTarget, firmware: gateFirmware, window: pass1) == .notSent(.unavailable))
        #expect(await coordinator.launchNativeApp(.youtube, on: gateTarget, firmware: gateFirmware, window: pass2) == .notSent(.unavailable))
        #expect(await peer.nativeLaunches == 0)
        #expect(await gate.refuse(for: turn3, reason: .cancelled))

        // 5. Same enforcement applies to openRecordedHome via FilePairingStore.coordinator(gate:).
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("turn-gate-store-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: url) }
        let dir = try PrivateDirectory(url.path)
        let fileStore = FilePairingStore(dir)
        let transport = GateTransport()
        let channel = VizioChannel(transport: transport, nativeApps: gateRegistry)
        let fileCoordinator = fileStore.coordinator(launcher: gateLauncher, registry: gateRegistry, gate: gate)
        try fileStore.insert(Record(
            account: gateTarget.account, model: gateTarget.model, leafSHA256: gateTarget.leafSHA256,
            clientID: UUID(), token: gateToken.bytes
        ))
        try await fileCoordinator.resume(selected: gateTarget, peer: channel)
        let unverifiedHome = LaunchWindow(readingArrivedAt: clock.now, turnDeadline: clock.now + .seconds(10), now: clock.nowClosure())
        #expect(await fileCoordinator.openRecordedHome(on: gateTarget, window: unverifiedHome) == .notSent(.unavailable))
        #expect(await transport.dispatched.isEmpty)

        guard case .taken(let homeTurn) = await gate.take(.powerOnReopen) else { Issue.record("expected home turn"); return }
        #expect(await gate.beginSending(for: homeTurn) == .ready)
        let homePass = try #require(await gate.issuePass(for: homeTurn, readingArrivedAt: clock.now))
        #expect(await fileCoordinator.openRecordedHome(on: gateTarget, window: homePass) == .acceptedByTV)
        #expect(await transport.dispatched.count == 1)

        // PrivateDirectory.save(data:to:) round-trips raw Turn.json bytes without double encoding.
        let sampleTurn = try TurnFile(turn: nil, lastPhoneAction: nil).encoded()
        try dir.save(data: sampleTurn, to: "Turn.json")
        #expect(try dir.data("Turn.json") == sampleTurn)

        await fileCoordinator.stop()
        await coordinator.stop()
        await gate.shutdown()
        await otherGate.shutdown()
    }

    @Test func ungatedCoordinatorStillAcceptsStandalonePassAsToday() async throws {
        let store = Memory()
        let peer = GatePeer()
        let coordinator = PairingCoordinator(store: store, launcher: gateLauncher, nativeApps: gateRegistry)
        try await coordinator.pair(selected: gateTarget, confirmed: true, peer: peer) { try PIN("0000") }
        let clock = ManualClock()
        let standalone = LaunchWindow(readingArrivedAt: clock.now, turnDeadline: clock.now + .seconds(10), now: clock.nowClosure())
        #expect(await coordinator.openLauncher(on: gateTarget, window: standalone) == .acceptedByTV)
        #expect(await peer.fixedLaunches == 1)
        await coordinator.stop()
    }
}

// MARK: - PanelReader Identity & Arrival Time Tests

@Suite(.timeLimit(.minutes(2)))
struct PanelReaderIdentityTests {
    @Test func sameScreenWithKeysInAnotherOrderHasEqualIdentity() {
        let first = Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-x","NAME_SPACE":4,"MESSAGE":"opaque","META":{"b":2,"a":1}}}}"#.utf8)
        let reordered = Data(#"{"ITEM":{"VALUE":{"META":{"a":1,"b":2},"MESSAGE":"opaque","NAME_SPACE":4,"APP_ID":"synthetic-x"}},"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
        let asArray = Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEMS":[{"VALUE":{"NAME_SPACE":4,"APP_ID":"synthetic-x","META":{"a":1,"b":2},"MESSAGE":"opaque"}}]}"#.utf8)

        let id1 = PanelReader.identity(of: first)
        let id2 = PanelReader.identity(of: reordered)
        let id3 = PanelReader.identity(of: asArray)

        #expect(id1.isPresent)
        #expect(id1.sha256?.count == 64)
        #expect(id1 == id2)
        #expect(id1 == id3)
        #expect(String(reflecting: id1) == "[private]")
        #expect(Mirror(reflecting: id1).children.isEmpty)
    }

    @Test func twoUnknownScreensDifferingInOneValueHaveDistinctIdentities() {
        let unknownA = Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"unknown-slot","NAME_SPACE":4,"MESSAGE":"{\"bundle\":\"a\"}"}}}"#.utf8)
        let unknownB = Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"unknown-slot","NAME_SPACE":4,"MESSAGE":"{\"bundle\":\"b\"}"}}}"#.utf8)
        let flagTrue = Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"unknown-slot","NAME_SPACE":4,"FLAG":true}}}"#.utf8)
        let flagOne = Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"unknown-slot","NAME_SPACE":4,"FLAG":1}}}"#.utf8)

        // Both decode as unknown display reading, yet their raw identities are distinct.
        #expect(NativeAppLaunch.decodeCurrentApp(unknownA) == .unknown)
        #expect(NativeAppLaunch.decodeCurrentApp(unknownB) == .unknown)

        let idA = PanelReader.identity(of: unknownA)
        let idB = PanelReader.identity(of: unknownB)
        #expect(idA.isPresent && idB.isPresent)
        #expect(idA != idB)

        let idTrue = PanelReader.identity(of: flagTrue)
        let idOne = PanelReader.identity(of: flagOne)
        #expect(idTrue.isPresent && idOne.isPresent)
        #expect(idTrue != idOne)
    }

    @Test func incompleteOrOddRepliesHaveNoIdentityAndEqualNothingIncludingThemselves() {
        let incompleteReplies: [String] = [
            "",
            "{not json",
            "[]",
            #"{"STATUS":{"RESULT":"FAILED"},"ITEM":{"VALUE":{"APP_ID":"x","NAME_SPACE":4}}}"#,
            #"{"STATUS":{"RESULT":"PAIRING_DENIED"},"ITEM":{"VALUE":{"APP_ID":"x","NAME_SPACE":4}}}"#,
            #"{"ITEM":{"VALUE":{"APP_ID":"x","NAME_SPACE":4}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":null}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEMS":[]}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEMS":[{"VALUE":{"APP_ID":"a","NAME_SPACE":4}},{"VALUE":{"APP_ID":"b","NAME_SPACE":4}}]}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"a","NAME_SPACE":4}},"ITEMS":[{"VALUE":{"APP_ID":"a","NAME_SPACE":4}}]}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":null}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":"string"}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"x"}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"","NAME_SPACE":4}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"NAME_SPACE":4}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"x","NAME_SPACE":true}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"x","NAME_SPACE":4.5}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"x","NAME_SPACE":"4"}}}"#
        ]

        let valid = PanelReader.identity(of: Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"x","NAME_SPACE":4}}}"#.utf8))
        #expect(valid.isPresent)

        for raw in incompleteReplies {
            let id = PanelReader.identity(of: Data(raw.utf8))
            #expect(!id.isPresent)
            #expect(id.sha256 == nil)
            // Equals nothing, itself included.
            #expect(id != id)
            #expect(id != .none)
            #expect(id != valid)
        }
    }

    @Test func panelReaderRecordsArrivalMomentSeparatelyFromDisplayReading() async throws {
        let clock = ManualClock()
        let start = clock.now
        let powerOn = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":1}}"#
        let smartCast = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEMS":[{"VALUE":"CAST"}]}"#
        let appReply = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"unknown-screen","NAME_SPACE":4,"MESSAGE":"raw-state-1"}}}"#
        let incompleteReply = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{}}}"#

        let transport = TimedPanelTransport(clock: clock, replies: [
            (.milliseconds(100), powerOn),
            (.milliseconds(200), smartCast),
            (.milliseconds(350), appReply),
            (.milliseconds(50), incompleteReply),
            (.milliseconds(40), #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":0}}"#),
            (.milliseconds(30), powerOn),
            (.milliseconds(30), #"{"STATUS":{"RESULT":"SUCCESS"},"ITEMS":[{"VALUE":"HDMI-1"}]}"#)
        ])
        let reader = PanelReader(token: gateToken, now: clock.nowClosure()) { transport }

        let obs = try await reader.readObserved()
        // Power (100 ms) + input (200 ms) + current app (350 ms) = 650 ms.
        #expect(obs.arrivedAt == start + .milliseconds(650))
        #expect(obs.reading == .smartCastSlot(try VizioAppIdentifier(appID: "unknown-screen", namespace: 4).slot))
        #expect(obs.identity.isPresent)
        #expect(obs.identity == PanelReader.identity(of: Data(appReply.utf8)))
        #expect(String(reflecting: obs) == "[private]")

        // Single-call current-app read records its own arrival time and gives no identity for empty VALUE.
        let obs2 = try await reader.readCurrentAppObserved()
        #expect(obs2.arrivedAt == start + .milliseconds(700))
        #expect(obs2.reading == .smartCast(.none))
        #expect(!obs2.identity.isPresent)
        #expect(obs2.identity != obs2.identity)

        // Power off and other input have no app identity and record arrival time.
        let offObs = try await reader.readObserved()
        #expect(offObs.reading == .off)
        #expect(!offObs.identity.isPresent)
        #expect(offObs.identity != offObs.identity)
        #expect(offObs.arrivedAt == start + .milliseconds(740))

        let inputObs = try await reader.readObserved()
        #expect(inputObs.reading == .otherInput)
        #expect(!inputObs.identity.isPresent)
        #expect(inputObs.identity != inputObs.identity)
        #expect(inputObs.arrivedAt == start + .milliseconds(800))
        await reader.close()
    }
}

// MARK: - Rework Protection & Edge-Case Tests (Items 1, 2, 5, 7, 8, 9, 12)

private actor BlockingReadPeer: LauncherChannel, NativeAppChannel {
    var verifiedFirmware: String? { gateFirmware }
    nonisolated let nativeApps: VerifiedNativeAppRegistry? = gateRegistry
    private(set) var fixedLaunches = 0
    private var readStarted = false
    private var readStartWaiters: [CheckedContinuation<Void, Never>] = []
    private var readReleaseWaiter: CheckedContinuation<Void, Never>?

    func identity() -> Target { gateTarget }
    func requestPIN(clientID: UUID, name: String, boundTo: Target) {}
    func pair(pin: PIN, boundTo: Target) -> PairingToken { gateToken }
    func validate(token: PairingToken, boundTo: Target) -> Validation { .accepted }
    func close() {}

    func openLauncher(_ launcher: FixedLauncher, boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        fixedLaunches += 1
        return .acceptedByTV
    }

    func readCurrentApp(boundTo target: Target, firmware: String) async -> CurrentAppRead {
        readStarted = true
        let waiters = readStartWaiters
        readStartWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
        await withCheckedContinuation { readReleaseWaiter = $0 }
        return .reading(.app(gateHome))
    }

    func waitUntilReadStarted() async {
        if readStarted { return }
        await withCheckedContinuation { readStartWaiters.append($0) }
    }

    func releaseRead() {
        readReleaseWaiter?.resume()
        readReleaseWaiter = nil
    }

    func launchNativeApp(_ app: NativeApp, boundTo target: Target, firmware: String, window: LaunchWindow) async -> LauncherDispatch {
        .notSent(.unavailable)
    }
}

private final class AcceptsPauseHook: @unchecked Sendable {
    private let lock = NSLock()
    private var armed = false
    private var hasEntered = false
    private var enteredWaiter: CheckedContinuation<Void, Never>?
    private let releaseGate = DispatchSemaphore(value: 0)
    private let baseNow: @Sendable () -> ContinuousClock.Instant

    init(baseNow: @escaping @Sendable () -> ContinuousClock.Instant) {
        self.baseNow = baseNow
    }

    func armOnce() {
        lock.withLock {
            armed = true
            hasEntered = false
            enteredWaiter = nil
        }
    }

    func now() -> ContinuousClock.Instant {
        let (shouldPause, waiter): (Bool, CheckedContinuation<Void, Never>?) = lock.withLock {
            guard armed else { return (false, nil) }
            armed = false
            hasEntered = true
            let w = enteredWaiter
            enteredWaiter = nil
            return (true, w)
        }
        waiter?.resume()
        if shouldPause {
            _ = releaseGate.wait(timeout: .now() + .seconds(5))
        }
        return baseNow()
    }

    func waitUntilEntered() async {
        await withCheckedContinuation { continuation in
            let resumeNow: Bool = lock.withLock {
                if hasEntered { return true }
                enteredWaiter = continuation
                return false
            }
            if resumeNow { continuation.resume() }
        }
    }

    func release() {
        releaseGate.signal()
    }
}

@Suite(.timeLimit(.minutes(2)))
struct TurnGateProtectionTests {
    @Test func externalNotReleasedClosesOnlyExternalSendImmediatelyWhileRefuseStaysFalse() async throws {
        let (gate, clock, probe) = makeGate()

        // No active turn -> false.
        let bogus = TurnHandle(id: "missing", turnNumber: 99, kind: .tile)
        #expect(await !gate.externalNotReleased(for: bogus))

        // Taken and sending (not yet externally sent) -> false.
        guard case .taken(let extTurn) = await gate.take(.tile, id: "tile-ext") else { Issue.record("expected turn"); return }
        #expect(await !gate.externalNotReleased(for: extTurn))
        #expect(await gate.beginSending(for: extTurn) == .ready)
        #expect(await !gate.externalNotReleased(for: extTurn))

        // Mark external send -> refuse MUST stay false, externalNotReleased closes immediately as notSent.
        #expect(await gate.markExternalSend(for: extTurn))
        #expect(await !gate.refuse(for: extTurn, reason: .cancelled))
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
        #expect(await !gate.externalNotReleased(for: bogus))

        #expect(await gate.externalNotReleased(for: extTurn, reason: .changed))
        await gate.flushWrites()
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
        #expect(await gate.snapshot().lastTurn?.reason == .changed)
        let saved = try await decodeLastSaved(from: probe)
        #expect(saved.turn?.id == "tile-ext")
        #expect(saved.turn?.outcome == .notSent)

        // Advancing past the 13 s external hold does not disturb anything; gate is immediately usable.
        await clock.advance(by: .seconds(15))
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)

        // A normal pass-claimed send CANNOT be closed by externalNotReleased or refuse.
        guard case .taken(let passTurn) = await gate.take(.phone(action: "youtube"), id: "phone-pass") else {
            Issue.record("expected pass turn"); return
        }
        #expect(await gate.beginSending(for: passTurn) == .ready)
        let pass = try #require(await gate.issuePass(for: passTurn, readingArrivedAt: clock.now))
        #expect(await !gate.externalNotReleased(for: passTurn))
        #expect(pass.claim())
        #expect(await !gate.externalNotReleased(for: passTurn))
        #expect(await !gate.refuse(for: passTurn, reason: .cancelled))
        #expect(await gate.tvAnswered(for: passTurn))
        #expect(await !gate.externalNotReleased(for: passTurn))
        #expect(await !gate.refuse(for: passTurn, reason: .cancelled))
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))

        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: passTurn, proofArrivedAt: clock.now))
        await gate.shutdown()
    }

    @Test func readingOlderThanSendingSavedCannotIssuePass() async throws {
        let (gate, clock, probe) = makeGate()
        await probe.script([.hold])

        let beforeTake = clock.now
        await clock.advance(by: .milliseconds(100))

        guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
        let duringTaken = clock.now
        await clock.advance(by: .milliseconds(100))

        let beginTask = Task { await gate.beginSending(for: turn) }
        _ = await probe.waitForHeldSave()
        await clock.advance(by: .milliseconds(100))
        let duringSave = clock.now
        await clock.advance(by: .milliseconds(50))

        // Release save now; sendingSavedAt is recorded on the gate's clock at this instant.
        let savedMoment = clock.now
        await probe.releaseNextHeld(succeeding: true)
        #expect(await beginTask.value == .ready)

        await clock.advance(by: .milliseconds(200))
        let afterSave = clock.now

        // Readings before sending was saved MUST be rejected even though they are within 1 s of now.
        #expect(await gate.issuePass(for: turn, readingArrivedAt: beforeTake) == nil)
        #expect(await gate.issuePass(for: turn, readingArrivedAt: duringTaken) == nil)
        #expect(await gate.issuePass(for: turn, readingArrivedAt: duringSave) == nil)
        #expect(await gate.issuePass(for: turn, readingArrivedAt: savedMoment - .milliseconds(1)) == nil)
        // Future reading rejected.
        #expect(await gate.issuePass(for: turn, readingArrivedAt: clock.now + .milliseconds(1)) == nil)

        // Reading strictly after sendingSavedAt succeeds.
        let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: afterSave))
        #expect(pass.claim())
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: turn, proofArrivedAt: clock.now))

        // Reading at the exact instant sendingSavedAt (==) also succeeds.
        guard case .taken(let turn2) = await gate.take(.tile) else { Issue.record("expected turn 2"); return }
        #expect(await gate.beginSending(for: turn2) == .ready)
        let exactSavedAt = clock.now
        let pass2 = try #require(await gate.issuePass(for: turn2, readingArrivedAt: exactSavedAt))
        #expect(pass2.claim())
        await gate.shutdown()
    }

    @Test func resettingAutomaticTriesDuringSaveOrSendLeavesOnlyThatOneCounted() async throws {
        // Case 1: Reset while try #3 is being saved (held in beginSending) -> claiming leaves 1 counted, not 3.
        do {
            let (gate, clock, probe) = makeGate()
            for expected in 1...2 {
                guard case .taken(let t) = await gate.take(.automaticReturn) else { Issue.record("expected \(expected)"); return }
                #expect(await gate.beginSending(for: t) == .ready)
                let p = try #require(await gate.issuePass(for: t, readingArrivedAt: clock.now))
                #expect(p.claim())
                await clock.advance(by: .milliseconds(1))
                #expect(await gate.confirmOpened(for: t, proofArrivedAt: clock.now))
            }
            #expect(await gate.snapshot().spentAutomaticTries == 2)

            await gate.flushWrites() // The save of the second try's end must not be the one that is held.
            await probe.script([.hold, .succeed])
            guard case .taken(let t3) = await gate.take(.automaticReturn) else { Issue.record("expected 3rd"); return }
            #expect(t3.kind == .automaticReturn(attempt: 3))
            let b3 = Task { await gate.beginSending(for: t3) }
            _ = await probe.waitForHeldSave()

            // Reset while saving try #3.
            await gate.resetAutomaticTries()
            #expect(await gate.snapshot().spentAutomaticTries == 0)

            await probe.releaseNextHeld(succeeding: true)
            #expect(await b3.value == .ready)
            let p3 = try #require(await gate.issuePass(for: t3, readingArrivedAt: clock.now))
            #expect(p3.claim())
            // Only that one try is counted (`+= 1` -> 1), never all 3!
            #expect(await gate.snapshot().spentAutomaticTries == 1)

            await clock.advance(by: .milliseconds(1))
            #expect(await gate.confirmOpened(for: t3, proofArrivedAt: clock.now))
            guard case .taken(let next) = await gate.take(.automaticReturn) else { Issue.record("expected next"); return }
            #expect(next.kind == .automaticReturn(attempt: 2))
            await gate.shutdown()
        }

        // Case 2: Reset while try #3 is already sent (both immediately after claim before reconcile, and after tvAnswered).
        do {
            let (gate, clock, _) = makeGate()
            for _ in 1...2 {
                guard case .taken(let t) = await gate.take(.automaticReturn) else { Issue.record("expected auto"); return }
                #expect(await gate.beginSending(for: t) == .ready)
                let p = try #require(await gate.issuePass(for: t, readingArrivedAt: clock.now))
                #expect(p.claim())
                await clock.advance(by: .milliseconds(1))
                #expect(await gate.confirmOpened(for: t, proofArrivedAt: clock.now))
            }
            guard case .taken(let t3) = await gate.take(.automaticReturn) else { Issue.record("expected 3rd"); return }
            #expect(await gate.beginSending(for: t3) == .ready)
            let p3 = try #require(await gate.issuePass(for: t3, readingArrivedAt: clock.now))
            #expect(p3.claim())

            // Reset immediately after pass.claim() (before reconcile): leaves 1 counted, not 0 and not 3.
            await gate.resetAutomaticTries()
            #expect(await gate.snapshot().spentAutomaticTries == 1)

            // Reset again while still in .sent(answered: true): still leaves 1 counted.
            #expect(await gate.tvAnswered(for: t3))
            await gate.resetAutomaticTries()
            #expect(await gate.snapshot().spentAutomaticTries == 1)

            // Closing and then resetting clears to 0.
            await clock.advance(by: .milliseconds(1))
            #expect(await gate.confirmOpened(for: t3, proofArrivedAt: clock.now))
            await gate.resetAutomaticTries()
            #expect(await gate.snapshot().spentAutomaticTries == 0)
            await gate.shutdown()
        }
    }

    @Test func shutdownCancelsPassClosesPreSendTurnAndIgnoresLateSaves() async throws {
        // 1. Idle shutdown does nothing harmful and starts no writes.
        do {
            let (gate, _, probe) = makeGate()
            await gate.shutdown()
            #expect(await probe.requests.isEmpty)
            #expect(await gate.take(.tile) == .refused(.busy))
        }

        // 2. Unclaimed pass is cancelled and active turn closes as notSent (.cancelled) without writing.
        do {
            let (gate, clock, probe) = makeGate()
            guard case .taken(let turn) = await gate.take(.phone(action: "youtube"), id: "sd-pass") else {
                Issue.record("expected turn"); return
            }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
            let writesBefore = await probe.requests.count
            await gate.shutdown()
            #expect(!pass.claim())
            #expect(await gate.snapshot().activeTurn == nil)
            #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
            #expect(await gate.snapshot().lastTurn?.reason == .cancelled)
            #expect(await gate.phoneAction(for: "sd-pass")?.outcome == .notSent)
            #expect(await probe.requests.count == writesBefore)
        }

        // 3. Held save during beginSending: shutdown unblocks waiter, closes turn, and late save completion is ignored.
        do {
            let (gate, clock, probe) = makeGate()
            await probe.script([.hold, .succeed])
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            let beginTask = Task { await gate.beginSending(for: turn) }
            _ = await probe.waitForHeldSave()

            await gate.shutdown()
            #expect(await beginTask.value == .refused(.cancelled))
            #expect(await gate.snapshot().activeTurn == nil)
            #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
            #expect(await gate.snapshot().lastTurn?.reason == .cancelled)

            // Late failure of the cancelled save must NOT set storageBlocked or arm a retry timer.
            await probe.releaseNextHeld(succeeding: false)
            await clock.advance(by: .seconds(10))
            #expect(await gate.snapshot().storageBlocked == false)
            #expect(await probe.requests.count == 1)
        }

        // 4. Already-claimed pass (even before reconcile): shutdown cannot close it as notSent.
        do {
            let (gate, clock, probe) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
            #expect(pass.claim())
            await gate.shutdown()
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))
            #expect(await gate.snapshot().lastTurn == nil)
            #expect(await probe.requests.count == 1)
        }
    }

    @Test func confirmOpenedRequiresSentAndProofStrictlyAfterSend() async throws {
        // 1. Pre-send states all reject confirmOpened without closing the turn (item 12).
        let (gate, clock, probe) = makeGate()
        let fake = TurnHandle(id: "none", turnNumber: 1, kind: .tile)
        #expect(await !gate.confirmOpened(for: fake, proofArrivedAt: clock.now))

        await probe.script([.hold, .succeed])
        guard case .taken(let t1) = await gate.take(.tile) else { Issue.record("expected t1"); return }
        await clock.advance(by: .milliseconds(10))
        #expect(await !gate.confirmOpened(for: t1, proofArrivedAt: clock.now))
        #expect(await gate.snapshot().activeTurn?.step == .taken)

        let b1 = Task { await gate.beginSending(for: t1) }
        _ = await probe.waitForHeldSave()
        await clock.advance(by: .milliseconds(10))
        #expect(await !gate.confirmOpened(for: t1, proofArrivedAt: clock.now))
        #expect(await gate.snapshot().activeTurn?.step == .sending(saved: false))

        await probe.releaseNextHeld(succeeding: true)
        #expect(await b1.value == .ready)
        await clock.advance(by: .milliseconds(10))
        #expect(await !gate.confirmOpened(for: t1, proofArrivedAt: clock.now))

        let pass = try #require(await gate.issuePass(for: t1, readingArrivedAt: clock.now))
        await clock.advance(by: .milliseconds(10))
        #expect(await !gate.confirmOpened(for: t1, proofArrivedAt: clock.now))
        #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))

        // 2. Claimed pass: proof <= claimedAt or > now rejected; proof > claimedAt accepted (item 8).
        let beforeClaim = clock.now
        await clock.advance(by: .milliseconds(5))
        let claimedAt = clock.now
        #expect(pass.claim())
        #expect(await !gate.confirmOpened(for: t1, proofArrivedAt: beforeClaim))
        #expect(await !gate.confirmOpened(for: t1, proofArrivedAt: claimedAt))
        await clock.advance(by: .milliseconds(10))
        #expect(await !gate.confirmOpened(for: t1, proofArrivedAt: claimedAt))
        #expect(await !gate.confirmOpened(for: t1, proofArrivedAt: clock.now + .milliseconds(1)))
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))
        #expect(await gate.confirmOpened(for: t1, proofArrivedAt: clock.now))
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().lastTurn?.outcome == .opened)

        // 3. External send: proof <= markExternalSend time or > now rejected; proof > markExternalSend accepted (item 8).
        guard case .taken(let t2) = await gate.take(.tile) else { Issue.record("expected t2"); return }
        #expect(await gate.beginSending(for: t2) == .ready)
        let beforeMark = clock.now
        await clock.advance(by: .milliseconds(5))
        let markTime = clock.now
        #expect(await gate.markExternalSend(for: t2))
        #expect(await !gate.confirmOpened(for: t2, proofArrivedAt: beforeMark))
        #expect(await !gate.confirmOpened(for: t2, proofArrivedAt: markTime))
        await clock.advance(by: .milliseconds(10))
        #expect(await !gate.confirmOpened(for: t2, proofArrivedAt: markTime))
        #expect(await !gate.confirmOpened(for: t2, proofArrivedAt: clock.now + .milliseconds(1)))
        #expect(await gate.confirmOpened(for: t2, proofArrivedAt: clock.now))
        #expect(await gate.snapshot().lastTurn?.outcome == .opened)
        await gate.shutdown()
    }

    @Test func lastPhoneActionIDCannotBeTakenAgainAcrossOutcomes() async throws {
        let (gate, clock, _) = makeGate()

        // Outcome: notSent
        guard case .taken(let p1) = await gate.take(.phone(action: "youtube"), id: "phone-1") else {
            Issue.record("expected p1"); return
        }
        #expect(await gate.refuse(for: p1, reason: .cancelled))
        #expect(await gate.take(.phone(action: "youtube"), id: "phone-1") == .refused(.duplicateID))
        #expect(await gate.take(.tile, id: "phone-1") == .refused(.duplicateID))
        #expect(await gate.snapshot().turnCount == 1)

        // Outcome: opened
        guard case .taken(let p2) = await gate.take(.phone(action: "netflix"), id: "phone-2") else {
            Issue.record("expected p2"); return
        }
        #expect(await gate.beginSending(for: p2) == .ready)
        let pass2 = try #require(await gate.issuePass(for: p2, readingArrivedAt: clock.now))
        #expect(pass2.claim())
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: p2, proofArrivedAt: clock.now))
        #expect(await gate.take(.phone(action: "netflix"), id: "phone-2") == .refused(.duplicateID))
        #expect(await gate.take(.tile, id: "phone-2") == .refused(.duplicateID))

        // A non-phone turn does not clear lastPhoneAction, so phone-2 stays protected.
        guard case .taken(let tile) = await gate.take(.tile, id: "tile-1") else { Issue.record("expected tile"); return }
        #expect(await gate.refuse(for: tile, reason: .cancelled))
        #expect(await gate.take(.phone(action: "hulu"), id: "phone-2") == .refused(.duplicateID))
        await gate.shutdown()
    }

    @Test func everyConditionOfMarkExternalSendIsEnforced() async throws {
        let (gate, clock, probe) = makeGate()
        let stale = TurnHandle(id: "stale", turnNumber: 99, kind: .tile)

        // 1. No active turn.
        #expect(await !gate.markExternalSend(for: stale))

        // 2. Step is .taken (not saved yet).
        guard case .taken(let t1) = await gate.take(.tile) else { Issue.record("expected t1"); return }
        #expect(await !gate.markExternalSend(for: t1))

        // 3. Step is .sending(saved: false) (save held).
        await probe.script([.hold, .succeed])
        let b1 = Task { await gate.beginSending(for: t1) }
        _ = await probe.waitForHeldSave()
        #expect(await !gate.markExternalSend(for: t1))
        await probe.releaseNextHeld(succeeding: true)
        #expect(await b1.value == .ready)

        // 4. Wrong handle while t1 is saved.
        #expect(await !gate.markExternalSend(for: stale))

        // 5. Non-positive confirmationWindow.
        #expect(await !gate.markExternalSend(for: t1, confirmationWindow: .zero))
        #expect(await !gate.markExternalSend(for: t1, confirmationWindow: .seconds(-1)))

        // 6. Pass already issued (even unclaimed) -> markExternalSend refused.
        let p1 = try #require(await gate.issuePass(for: t1, readingArrivedAt: clock.now))
        #expect(await !gate.markExternalSend(for: t1))
        // Claim pass -> step is .sent -> still refused.
        #expect(p1.claim())
        #expect(await !gate.markExternalSend(for: t1))
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: t1, proofArrivedAt: clock.now))

        // 7. Past 8 s pre-send deadline (before timer callback fires) -> refused.
        guard case .taken(let t2) = await gate.take(.tile) else { Issue.record("expected t2"); return }
        #expect(await gate.beginSending(for: t2) == .ready)
        clock.advanceWithoutFiringTimers(by: .seconds(8))
        #expect(await !gate.markExternalSend(for: t2))
        #expect(await gate.refuse(for: t2, reason: .timedOut))

        // 8. Already marked external -> second call refused.
        guard case .taken(let t3) = await gate.take(.tile) else { Issue.record("expected t3"); return }
        #expect(await gate.beginSending(for: t3) == .ready)
        #expect(await gate.markExternalSend(for: t3))
        #expect(await !gate.markExternalSend(for: t3))
        #expect(await gate.externalNotReleased(for: t3))

        // 9. Storage blocked -> refused.
        await gate.flushWrites() // The save of t3's end must not use up the scripted failure.
        await probe.script([.fail])
        guard case .taken(let t4) = await gate.take(.tile) else { Issue.record("expected t4"); return }
        #expect(await gate.beginSending(for: t4) == .refused(.storageUnavailable))
        #expect(await gate.snapshot().storageBlocked == true)
        #expect(await !gate.markExternalSend(for: t4))

        await gate.shutdown()
    }

    @Test func lateTimersFromEarlierTurnCannotAffectNextTurn() async throws {
        let (gate, clock, probe) = makeGate()

        // Turn 1: capture its pre-send, TV-answer, and confirmation timer IDs.
        guard case .taken(let t1) = await gate.take(.tile) else { Issue.record("expected t1"); return }
        let t1PreSendTimer = clock.lastScheduledTimerID
        #expect(await gate.beginSending(for: t1) == .ready)
        let p1 = try #require(await gate.issuePass(for: t1, readingArrivedAt: clock.now))
        #expect(p1.claim())
        _ = await gate.snapshot() // reconciles claim and arms TV-answer timer
        let t1AnswerTimer = clock.lastScheduledTimerID
        #expect(await gate.tvAnswered(for: t1))
        let t1ConfirmTimer = clock.lastScheduledTimerID
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: t1, proofArrivedAt: clock.now))

        // Turn 2: fire all three stale timers from Turn 1 at each corresponding step of Turn 2.
        guard case .taken(let t2) = await gate.take(.tile) else { Issue.record("expected t2"); return }
        await clock.fireRecordedTimer(id: t1PreSendTimer)
        #expect(await gate.snapshot().activeTurn?.handle == t2)
        #expect(await gate.snapshot().activeTurn?.step == .taken)

        #expect(await gate.beginSending(for: t2) == .ready)
        let p2 = try #require(await gate.issuePass(for: t2, readingArrivedAt: clock.now))
        await clock.fireRecordedTimer(id: t1PreSendTimer)
        #expect(await gate.snapshot().activeTurn?.step == .sending(saved: true))
        #expect(p2.claim())

        _ = await gate.snapshot()
        await clock.fireRecordedTimer(id: t1AnswerTimer)
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))

        #expect(await gate.tvAnswered(for: t2))
        await clock.fireRecordedTimer(id: t1ConfirmTimer)
        #expect(await gate.snapshot().activeTurn?.handle == t2)
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))

        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: t2, proofArrivedAt: clock.now))

        // Also check a stale save-retry timer after storage recovered.
        await gate.flushWrites() // The save of the confirmation must not use up the scripted failure.
        await probe.script([.fail, .succeed])
        guard case .taken(let t3) = await gate.take(.tile) else { Issue.record("expected t3"); return }
        #expect(await gate.beginSending(for: t3) == .refused(.storageUnavailable))
        let staleRetryTimer = clock.lastScheduledTimerID
        await clock.advance(by: .milliseconds(5_001))
        await gate.flushWrites()
        #expect(await gate.snapshot().storageBlocked == false)
        let countAfterRecover = await probe.requests.count
        await clock.fireRecordedTimer(id: staleRetryTimer)
        await gate.flushWrites()
        #expect(await probe.requests.count == countAfterRecover)

        await gate.shutdown()
    }

    @Test func claimRacingRefuseAndPreSendTimeoutAlwaysAgreesOnOutcome() async throws {
        // 1. Claim immediately before refuse (without intermediate reconcile) -> refuse returns false, turn is sent.
        do {
            let (gate, clock, _) = makeGate()
            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
            #expect(pass.claim())
            #expect(await !gate.refuse(for: turn, reason: .cancelled))
            #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))
            #expect(await gate.snapshot().lastTurn == nil)
            await gate.shutdown()
        }

        // 2. Concurrent race between pass.claim() and gate.refuse(...) directly.
        do {
            let (gate, clock, _) = makeGate()
            for _ in 1...100 {
                guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
                #expect(await gate.beginSending(for: turn) == .ready)
                let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
                async let claimed: Bool = Task.detached { pass.claim() }.value
                async let refused: Bool = gate.refuse(for: turn, reason: .cancelled)
                let (didClaim, didRefuse) = await (claimed, refused)
                #expect(didClaim != didRefuse)
                if didClaim {
                    #expect(await gate.snapshot().activeTurn?.step == .sent(answered: false))
                    await clock.advance(by: .milliseconds(1))
                    #expect(await gate.confirmOpened(for: turn, proofArrivedAt: clock.now))
                } else {
                    #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
                }
                await gate.flushWrites()
            }
            await gate.shutdown()
        }

        // 3. Concurrent race between pass.claim() and the 8 s pre-send timeout firing.
        do {
            let (gate, clock, _) = makeGate()
            for _ in 1...50 {
                guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
                #expect(await gate.beginSending(for: turn) == .ready)
                await clock.advance(by: .milliseconds(7_500))
                let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
                await clock.advance(by: .milliseconds(499)) // 7.999 s
                async let claimed: Bool = Task.detached { pass.claim() }.value
                async let timeoutAdvance: Void = clock.advance(by: .milliseconds(2))
                let (didClaim, _) = await (claimed, timeoutAdvance)
                if didClaim {
                    #expect(await gate.snapshot().activeTurn != nil)
                    if case .sent = await gate.snapshot().activeTurn?.step {} else {
                        Issue.record("claimed pass during 8 s timeout must stay in sent")
                    }
                    await clock.advance(by: .milliseconds(1))
                    #expect(await gate.confirmOpened(for: turn, proofArrivedAt: clock.now))
                } else {
                    #expect(await gate.snapshot().activeTurn == nil)
                    #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
                    #expect(await gate.snapshot().lastTurn?.reason == .timedOut)
                }
                await gate.flushWrites()
            }
            await gate.shutdown()
        }
    }

    @Test func dispatchRechecksBusyConnectedAndCancelledAfterAskingGate() async throws {
        // 1. Busy after await gate.accepts(window) -> .notSent(.busy), pass never claimed.
        do {
            let clock = ManualClock()
            let hook = AcceptsPauseHook(baseNow: clock.nowClosure())
            let probe = SaveProbe()
            let gate = TurnGate(
                load: { nil }, now: { hook.now() }, wallNow: clock.wallClosure(),
                nextID: makeIDs(), schedule: clock.scheduler(), save: probe.function()
            )
            let store = Memory()
            let peer = BlockingReadPeer()
            let coordinator = PairingCoordinator(store: store, launcher: gateLauncher, nativeApps: gateRegistry, gate: gate)
            try await coordinator.pair(selected: gateTarget, confirmed: true, peer: peer) { try PIN("0000") }

            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))

            hook.armOnce()
            let launchTask = Task { await coordinator.openLauncher(on: gateTarget, window: pass) }
            await hook.waitUntilEntered()

            // While dispatch is suspended in gate.accepts(window), another operation marks coordinator working.
            let readTask = Task { await coordinator.readCurrentApp(on: gateTarget, firmware: gateFirmware) }
            await peer.waitUntilReadStarted()

            hook.release()
            #expect(await launchTask.value == .notSent(.busy))
            #expect(!pass.wasClaimed)
            #expect(await peer.fixedLaunches == 0)

            await peer.releaseRead()
            _ = await readTask.value
            await coordinator.stop()
            await gate.shutdown()
        }

        // 2. Disconnected after await gate.accepts(window) -> .notSent(.unconfirmed), pass never claimed.
        do {
            let clock = ManualClock()
            let hook = AcceptsPauseHook(baseNow: clock.nowClosure())
            let probe = SaveProbe()
            let gate = TurnGate(
                load: { nil }, now: { hook.now() }, wallNow: clock.wallClosure(),
                nextID: makeIDs(), schedule: clock.scheduler(), save: probe.function()
            )
            let store = Memory()
            let peer = GatePeer()
            let coordinator = PairingCoordinator(store: store, launcher: gateLauncher, nativeApps: gateRegistry, gate: gate)
            try await coordinator.pair(selected: gateTarget, confirmed: true, peer: peer) { try PIN("0000") }

            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))

            hook.armOnce()
            let launchTask = Task { await coordinator.openLauncher(on: gateTarget, window: pass) }
            await hook.waitUntilEntered()

            await coordinator.stop()
            hook.release()
            #expect(await launchTask.value == .notSent(.unconfirmed))
            #expect(!pass.wasClaimed)
            #expect(await peer.fixedLaunches == 0)
            await gate.shutdown()
        }

        // 3. Reconnected to a different peer while dispatch awaited gate.accepts -> .notSent(.unconfirmed).
        do {
            let clock = ManualClock()
            let hook = AcceptsPauseHook(baseNow: clock.nowClosure())
            let probe = SaveProbe()
            let gate = TurnGate(
                load: { nil }, now: { hook.now() }, wallNow: clock.wallClosure(),
                nextID: makeIDs(), schedule: clock.scheduler(), save: probe.function()
            )
            let store = Memory()
            let peer1 = GatePeer()
            let peer2 = GatePeer()
            let coordinator = PairingCoordinator(store: store, launcher: gateLauncher, nativeApps: gateRegistry, gate: gate)
            try await coordinator.pair(selected: gateTarget, confirmed: true, peer: peer1) { try PIN("0000") }

            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))

            hook.armOnce()
            let launchTask = Task { await coordinator.openLauncher(on: gateTarget, window: pass) }
            await hook.waitUntilEntered()

            await coordinator.stop()
            try await coordinator.resume(selected: gateTarget, peer: peer2)
            hook.release()
            #expect(await launchTask.value == .notSent(.unconfirmed))
            #expect(!pass.wasClaimed)
            #expect(await peer1.fixedLaunches == 0)
            #expect(await peer2.fixedLaunches == 0)
            await coordinator.stop()
            await gate.shutdown()
        }

        // 4. Cancelled after await gate.accepts(window) -> .notSent(.cancelled), pass never claimed.
        do {
            let clock = ManualClock()
            let hook = AcceptsPauseHook(baseNow: clock.nowClosure())
            let probe = SaveProbe()
            let gate = TurnGate(
                load: { nil }, now: { hook.now() }, wallNow: clock.wallClosure(),
                nextID: makeIDs(), schedule: clock.scheduler(), save: probe.function()
            )
            let store = Memory()
            let peer = GatePeer()
            let coordinator = PairingCoordinator(store: store, launcher: gateLauncher, nativeApps: gateRegistry, gate: gate)
            try await coordinator.pair(selected: gateTarget, confirmed: true, peer: peer) { try PIN("0000") }

            guard case .taken(let turn) = await gate.take(.tile) else { Issue.record("expected turn"); return }
            #expect(await gate.beginSending(for: turn) == .ready)
            let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))

            hook.armOnce()
            let launchTask = Task { await coordinator.openLauncher(on: gateTarget, window: pass) }
            await hook.waitUntilEntered()

            launchTask.cancel()
            hook.release()
            #expect(await launchTask.value == .notSent(.cancelled))
            #expect(!pass.wasClaimed)
            #expect(await peer.fixedLaunches == 0)
            await coordinator.stop()
            await gate.shutdown()
        }
    }

    @Test func phoneActionPassDeadlineAlreadyHomeAndTurnObserver() async throws {
        let clock = ManualClock()
        let probe = SaveProbe()
        let gate = TurnGate(
            load: { nil }, now: clock.nowClosure(), wallNow: clock.wallClosure(),
            nextID: makeIDs(), schedule: clock.scheduler(), save: probe.function()
        )
        let observed = OSAllocatedUnfairLock<[(UInt64, ContinuousClock.Instant)]>(initialState: [])
        await gate.setOnTurnTaken { number, instant in
            observed.withLock { $0.append((number, instant)) }
        }

        // 1. alreadyHome persists in Turn.json and survives recovery.
        guard case .taken(let homeTurn) = await gate.take(.phone(action: "return"), id: "00000000000000000000000000000001") else {
            Issue.record("expected return turn"); return
        }
        #expect(await gate.markPauseEnded(for: homeTurn))
        #expect(await gate.beginSending(for: homeTurn) == .ready)
        #expect(await gate.refuse(for: homeTurn, reason: .alreadyHome))
        await gate.flushWrites()

        let savedBytes = try #require(await probe.lastSavedPayload)
        let recovered = TurnGate.recover(from: { savedBytes }, now: clock.now, wallNow: clock.wallNow)
        #expect(recovered.kind == .closed)
        #expect(recovered.lastPhoneAction?.id == "00000000000000000000000000000001")
        #expect(recovered.lastPhoneAction?.outcome == .notSent)
        #expect(recovered.lastPhoneAction?.reason == .alreadyHome)
        #expect(recovered.lastPhoneAction?.pauseEnded == true)

        // 2. Caller-supplied pass deadline caps LaunchWindow claimability below the 1 s freshness window.
        guard case .taken(let deadlineTurn) = await gate.take(.phone(action: "YouTube"), id: "00000000000000000000000000000002") else {
            Issue.record("expected app turn"); return
        }
        #expect(await gate.beginSending(for: deadlineTurn) == .ready)
        let readAt = clock.now
        let ticketDeadline = readAt + .milliseconds(300)
        let pass = try #require(await gate.issuePass(for: deadlineTurn, readingArrivedAt: readAt, deadline: ticketDeadline))
        await clock.advance(by: .milliseconds(350))
        #expect(!pass.claim())
        #expect(await gate.refuse(for: deadlineTurn, reason: .timedOut))

        // 3. Past-deadline issuePass returns nil immediately.
        guard case .taken(let expiredTurn) = await gate.take(.phone(action: "YouTube"), id: "00000000000000000000000000000003") else {
            Issue.record("expected second app turn"); return
        }
        #expect(await gate.beginSending(for: expiredTurn) == .ready)
        let expiredReadAt = clock.now
        #expect(await gate.issuePass(for: expiredTurn, readingArrivedAt: expiredReadAt, deadline: expiredReadAt) == nil)
        #expect(await gate.refuse(for: expiredTurn, reason: .timedOut))

        // 4. Observer saw every taken turn number in order.
        let events = observed.withLock { $0 }
        #expect(events.map(\.0) == [1, 2, 3])
        await gate.shutdown()
    }

    /// Jellyfin opens from our page and may keep its address, so the gate remembers whose page it is.
    /// A tile that has its reading may open Jellyfin by itself. A turn that then closes as not sent,
    /// because its mark was late or failed, must not call that film our page.
    @Test func tileThatMayHaveOpenedJellyfinNeverGivesOurPageBack() async throws {
        func opened() async throws -> (TurnGate, ManualClock, SaveProbe) {
            let (gate, clock, probe) = makeGate()
            guard case .taken(let handle) = await gate.take(.automaticReturn) else { throw TestSaveError.diskFull }
            #expect(await gate.beginSending(for: handle) == .ready)
            #expect(try #require(await gate.issuePass(for: handle, readingArrivedAt: clock.now)).claim())
            #expect(await gate.tvAnswered(for: handle))
            await clock.advance(by: .milliseconds(1))
            #expect(await gate.confirmOpened(for: handle, proofArrivedAt: clock.now))
            #expect(await gate.snapshot().launcherPage)
            return (gate, clock, probe)
        }
        for way in ["never marked", "refused", "marked and taken back"] {
            let (gate, clock, probe) = try await opened()
            guard case .taken(let film) = await gate.take(.tile) else { Issue.record("no turn"); return }
            #expect(await gate.beginSending(for: film) == .ready)
            switch way {
            case "refused": #expect(await gate.refuse(for: film, reason: .timedOut))
            case "marked and taken back":
                #expect(await gate.markExternalSend(for: film))
                #expect(await gate.externalNotReleased(for: film))
            default: await clock.advance(by: .seconds(9))
            }
            let snap = await gate.snapshot()
            #expect(snap.activeTurn == nil && snap.lastTurn?.outcome == .notSent, "\(way)")
            #expect(!snap.launcherPage, "\(way)")
            await gate.flushWrites()
            let last = try #require(await probe.requests.last)
            #expect(TurnFile.decoded(from: last.payload)?.recoveredLauncherPage == false, "\(way)")
            await gate.shutdown()
        }

        // With a pass it is one of our own sends, and an unsaved turn never got as far as a reading.
        let (gate, clock, _) = try await opened()
        guard case .taken(let app) = await gate.take(.tile) else { Issue.record("no turn"); return }
        #expect(await gate.beginSending(for: app) == .ready)
        #expect(await gate.issuePass(for: app, readingArrivedAt: clock.now) != nil)
        await clock.advance(by: .seconds(9))
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
        #expect(await gate.snapshot().launcherPage)
        // A game ends with its attempt, so whatever page is left under our address is ours to bring back.
        guard case .taken(let game) = await gate.take(.gameStart) else { Issue.record("no turn"); return }
        #expect(await gate.beginSending(for: game) == .ready)
        #expect(await gate.snapshot().launcherPage)
        #expect(await gate.markExternalSend(for: game))
        await clock.advance(by: .seconds(14))
        #expect(await gate.snapshot().lastTurn?.outcome == .unconfirmed)
        #expect(await gate.snapshot().launcherPage)
        await gate.shutdown()

        let (blocked, _, failing) = try await opened()
        await blocked.flushWrites()
        await failing.script([.fail])
        guard case .taken(let unsaved) = await blocked.take(.tile) else { Issue.record("no turn"); return }
        #expect(await blocked.beginSending(for: unsaved) == .refused(.storageUnavailable))
        #expect(await blocked.snapshot().launcherPage)
        await blocked.shutdown()
    }

    /// A service that is killed during the recovery must leave word that Vizio Home is its own doing.
    @Test(arguments: [TurnRequest.pageRecovery, .gameEnd])
    func ourOwnVizioHomeIsOnDiskAsOursBeforeItCanOpen(request: TurnRequest) async throws {
        func saved(_ probe: SaveProbe) async throws -> TurnFile {
            let last = try #require(await probe.requests.last)
            return try #require(TurnFile.decoded(from: last.payload))
        }
        for before in [false, true] {
            let (gate, clock, probe) = makeGate()
            await gate.noteLeftOnHome(before)
            // Closed without sending: as it was.
            guard case .taken(let refused) = await gate.take(request) else { Issue.record("no turn"); return }
            #expect(await gate.snapshot().leftOnHome == before)
            #expect(await gate.beginSending(for: refused) == .ready)
            #expect(try await saved(probe).leftOnHome == true)
            // The daemon's polls go on meanwhile, and one that doesn't know yet changes nothing.
            await gate.noteLeftOnHome(false)
            #expect(await gate.snapshot().leftOnHome)
            #expect(await gate.refuse(for: refused, reason: .changed))
            #expect(await gate.snapshot().leftOnHome == before)
            await gate.flushWrites()
            #expect(try await saved(probe).leftOnHome == before)

            guard case .taken(let sent) = await gate.take(request) else { Issue.record("no turn"); return }
            #expect(await gate.beginSending(for: sent) == .ready)
            let pass = try #require(await gate.issuePass(for: sent, readingArrivedAt: clock.now))
            #expect(pass.claim())
            #expect(await gate.tvAnswered(for: sent))
            await clock.advance(by: .seconds(11))
            #expect(await gate.snapshot().lastTurn?.outcome == .unconfirmed)
            await gate.flushWrites()
            #expect(try await saved(probe).leftOnHome == true)
        }
        // An open recovery is saved as ours before it can open anything. Any other open turn changes nothing.
        for (kind, said, ours) in [(TurnKind.pageRecovery, true, true), (.pageRecovery, nil, true),
                                   (.pageRecovery, false, false), (.gameEnd, nil, true), (.gameStart, false, false),
                                   (.powerOnReopen, false, false), (.powerOnReopen, true, true)] as [(TurnKind, Bool?, Bool)] {
            let turn = TurnRecord(id: "open", turnNumber: 4, kind: kind, step: .sending, outcome: nil, reason: nil,
                                  pauseEnded: false, updatedAt: Date(timeIntervalSince1970: 1_760_000_000))
            let bytes = try TurnFile(turn: turn, lastPhoneAction: nil, launcherPage: true, leftOnHome: said).encoded()
            #expect(TurnGate.recover(from: { bytes }, now: .now).leftOnHome == ours, "\(kind) \(String(describing: said))")
        }
    }

    /// Somebody opens an app before the recovery's Vizio Home was seen, goes back to Vizio Home, and the
    /// service is killed. That Vizio Home is theirs, and the next service must not take it for its own.
    @Test func usingTheTVDuringARecoveryIsRememberedThroughAKill() async throws {
        let (gate, clock, probe) = makeGate()
        guard case .taken(let turn) = await gate.take(.pageRecovery) else { Issue.record("no turn"); return }
        #expect(await gate.beginSending(for: turn) == .ready)
        let pass = try #require(await gate.issuePass(for: turn, readingArrivedAt: clock.now))
        #expect(pass.claim())
        await gate.noteLeftOnHome(true)
        #expect(await probe.requests.count == 1)

        await gate.noteLeftOnHome(false)
        await gate.flushWrites()
        #expect(await gate.snapshot().activeTurn?.handle == turn)
        #expect(await probe.requests.count == 2)
        let bytes = try #require(await probe.lastSavedPayload)
        #expect(TurnFile.decoded(from: bytes)?.turn?.step == .sending)
        #expect(!TurnGate.recover(from: { bytes }, now: clock.now).leftOnHome)

        // Its own end doesn't bring the claim back either.
        #expect(await gate.tvAnswered(for: turn))
        await clock.advance(by: .seconds(11))
        await gate.flushWrites()
        let closed = try #require(await probe.lastSavedPayload)
        #expect(!TurnGate.recover(from: { closed }, now: clock.now).leftOnHome)
        await gate.shutdown()
    }

    @Test func remembersWhosePageTheLauncherAddressIs() async throws {
        func sent(_ request: TurnRequest, on gate: TurnGate, _ clock: ManualClock) async throws -> TurnHandle {
            guard case .taken(let handle) = await gate.take(request) else { throw TestSaveError.diskFull }
            #expect(await gate.beginSending(for: handle) == .ready)
            let pass = try #require(await gate.issuePass(for: handle, readingArrivedAt: clock.now))
            #expect(pass.claim())
            #expect(await gate.tvAnswered(for: handle))
            return handle
        }
        func saved(_ probe: SaveProbe) async throws -> TurnFile {
            let last = try #require(await probe.requests.last)
            return try #require(TurnFile.decoded(from: last.payload))
        }
        let (gate, clock, probe) = makeGate()
        #expect(await gate.snapshot().launcherPage == false)
        let opened = try await sent(.automaticReturn, on: gate, clock)
        #expect(await gate.snapshot().launcherPage)
        await clock.advance(by: .milliseconds(1))
        #expect(await gate.confirmOpened(for: opened, proofArrivedAt: clock.now))
        await gate.flushWrites()
        #expect(try await saved(probe).launcherPage == true)

        // A tile refused before the page had its reading released nothing.
        guard case .taken(let refused) = await gate.take(.tile) else { Issue.record("no turn"); return }
        #expect(await gate.beginSending(for: refused) == .ready)
        // On disk before the tile may go on: a crash now must not call Jellyfin our page.
        #expect(try await saved(probe).launcherPage == false)
        #expect(try await saved(probe).recoveredLauncherPage == false)
        #expect(await gate.refuse(for: refused, beforeHanding: true))
        #expect(await gate.snapshot().launcherPage)

        // An app tile is sent with a pass, so our page is still behind the app.
        let app = try await sent(.tile, on: gate, clock)
        #expect(await gate.snapshot().launcherPage)
        await clock.advance(by: .seconds(11))
        #expect(await gate.snapshot().lastTurn?.id == app.id)
        #expect(await gate.snapshot().launcherPage)

        // The phone, power-on and recovery open Vizio Home or an app, and change nothing.
        for request in [TurnRequest.phone(action: "return"), .powerOnReopen, .pageRecovery] {
            _ = try await sent(request, on: gate, clock)
            await clock.advance(by: .seconds(11))
            #expect(await gate.snapshot().launcherPage)
        }

        // Jellyfin: the page moved by itself. It stays Jellyfin until we open Hafa TV again.
        guard case .taken(let film) = await gate.take(.tile) else { Issue.record("no turn"); return }
        #expect(await gate.beginSending(for: film) == .ready)
        #expect(await gate.markExternalSend(for: film))
        await clock.advance(by: .seconds(14))
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().launcherPage == false)
        await gate.flushWrites()
        #expect(try await saved(probe).recoveredLauncherPage == false)
        _ = try await sent(.automaticReturn, on: gate, clock)
        #expect(await gate.snapshot().launcherPage)
        await gate.shutdown()
    }
}
