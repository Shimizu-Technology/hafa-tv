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

    init(start: ContinuousClock.Instant = ContinuousClock.now, wallStart: Date = Date(timeIntervalSince1970: 1_700_000_000)) {
        self.current = start
        self.wall = wallStart
    }

    var now: ContinuousClock.Instant { lock.withLock { current } }
    var wallNow: Date { lock.withLock { wall } }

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
    savedBytes: Data? = nil,
    clock: ManualClock = ManualClock(),
    probe: SaveProbe = SaveProbe()
) -> (TurnGate, ManualClock, SaveProbe) {
    let gate = TurnGate(
        savedBytes: savedBytes,
        now: clock.nowClosure(),
        wallNow: clock.wallClosure(),
        nextID: makeIDs(),
        schedule: clock.scheduler(),
        save: probe.function()
    )
    return (gate, clock, probe)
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
    private(set) var dispatched: [VizioRequest] = []

    func exchange(_ request: VizioRequest) throws -> Data {
        Data(info.utf8)
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) throws -> Data {
        guard window.claim() else { throw PairingFailure.unavailable }
        dispatched.append(request)
        return Data(ok.utf8)
    }

    func close() {}
}

private actor TimedPanelTransport: VizioTransport {
    nonisolated let leafSHA256 = gateTarget.leafSHA256
    private let clock: ManualClock
    private var replies: [(delay: Duration, body: String)]

    init(clock: ManualClock, replies: [(Duration, String)]) {
        self.clock = clock
        self.replies = replies
    }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !replies.isEmpty else { throw PairingFailure.unavailable }
        let next = replies.removeFirst()
        await clock.advance(by: next.delay)
        return Data(next.body.utf8)
    }

    func close() {}
}

// MARK: - Section 2 Table & Lifecycle Tests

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

        // TV answers -> confirmation phase, then proof arrives -> closed as `opened`, saved to disk.
        #expect(await gate.tvAnswered(for: t1))
        #expect(await gate.snapshot().activeTurn?.step == .sent(answered: true))
        #expect(await gate.confirmOpened(for: t1))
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
        #expect(await !gate.confirmOpened(for: t3))
        let p4 = try #require(await gate.issuePass(for: t4, readingArrivedAt: clock.now))
        #expect(p4.claim())
        #expect(await gate.confirmOpened(for: t4))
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

        // At 8.001 s the gate's own timer closes the turn as notSent without waiting on the hung writer.
        await clock.advance(by: .milliseconds(2))
        #expect(await beginTask.value == .refused(.timedOut))
        #expect(await gate.snapshot().activeTurn == nil)
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
        #expect(await gate.issuePass(for: t1, readingArrivedAt: clock.now) == nil)

        // Release the hung save late: writer must stay strictly serialized and immediately overwrite with closed.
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
        #expect(await gate.confirmOpened(for: t1))

        // Wait until t1's closed save is in flight and held.
        let heldOld = await probe.waitForHeldSave()
        #expect(heldOld.turnNumber == 1)
        #expect(heldOld.turnID == "old-turn")

        // Memory already decided t1 is closed, so t2 can start. Its sending save must wait behind t1's in-flight write.
        guard case .taken(let t2) = await gate.take(.phone(action: "peacock"), id: "new-turn") else {
            Issue.record("expected t2"); return
        }
        let t2Begin = Task { await gate.beginSending(for: t2) }
        // Give t2Begin a turn to enqueue its save while old-turn's save is still held.
        for _ in 0..<10 { await Task.yield() }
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
        #expect(await gate.confirmOpened(for: turn))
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

    @Test func lateFailureOfHungOlderSaveShutsGateAndPreventsNewerTurnFromSending() async throws {
        let (gate, clock, probe) = makeGate()
        await probe.script([.hold, .succeed])

        guard case .taken(let t1) = await gate.take(.tile, id: "hung-1") else { Issue.record("expected t1"); return }
        let b1 = Task { await gate.beginSending(for: t1) }
        _ = await probe.waitForHeldSave()
        await clock.advance(by: .milliseconds(8_001))
        #expect(await b1.value == .refused(.timedOut))

        guard case .taken(let t2) = await gate.take(.tile, id: "after-1") else { Issue.record("expected t2"); return }
        let b2 = Task { await gate.beginSending(for: t2) }
        for _ in 0..<10 { await Task.yield() }

        // Hung save from t1 fails late -> gate shuts and t2 must NOT send.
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

struct TurnGateRestartTests {
    @Test func missingFileStartsOpenWithCleanState() async {
        let clock = ManualClock()
        let recovery = TurnGate.recover(from: nil, now: clock.now, wallNow: clock.wallNow)
        #expect(recovery.kind == .missing)
        #expect(recovery.restartHoldUntil == nil)
        #expect(recovery.lastTurn == nil)
        #expect(recovery.lastPhoneAction == nil)
        #expect(recovery.spentAutomaticTries == 0)
        #expect(!recovery.needsSave)

        let (gate, _, probe) = makeGate(savedBytes: nil, clock: clock)
        await gate.start()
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

        let recovery = TurnGate.recover(from: bytes, now: clock.now, wallNow: clock.wallNow)
        #expect(recovery.kind == .closed)
        #expect(recovery.restartHoldUntil == nil)
        #expect(recovery.lastPhoneAction == phone)
        #expect(recovery.spentAutomaticTries == 0)
        #expect(!recovery.needsSave)

        let (gate, _, probe) = makeGate(savedBytes: bytes, clock: clock)
        await gate.start()
        #expect(await probe.requests.isEmpty)
        #expect(await gate.phoneAction(for: "ticket-closed") == phone)
        guard case .taken(let next) = await gate.take(.tile) else {
            Issue.record("gate should be open after closed turn"); return
        }
        #expect(next.turnNumber == 5)
        await gate.shutdown()
    }

    @Test func openPhoneTurnBecomesUnconfirmedAndHoldsGateFor10s() async throws {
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

        let recovery = TurnGate.recover(from: bytes, now: clock.now, wallNow: clock.wallNow)
        #expect(recovery.kind == .open(openTurn))
        #expect(recovery.restartHoldUntil == clock.now + .seconds(10))
        #expect(recovery.lastTurn?.step == .closed)
        #expect(recovery.lastTurn?.outcome == .unconfirmed)
        #expect(recovery.lastPhoneAction?.id == "ticket-open")
        #expect(recovery.lastPhoneAction?.outcome == .unconfirmed)
        #expect(recovery.lastPhoneAction?.pauseEnded == true)
        #expect(recovery.needsSave)

        let (gate, _, probe) = makeGate(savedBytes: bytes, clock: clock)
        await gate.start()
        #expect(await probe.requests.count == 1)

        // Gate is shut just under 10 s, opens just over 10 s.
        await clock.advance(by: .milliseconds(9_999))
        #expect(await gate.snapshot().restartHoldActive == true)
        #expect(await gate.take(.tile) == .refused(.restartHold))

        await clock.advance(by: .milliseconds(2))
        #expect(await gate.snapshot().restartHoldActive == false)
        guard case .taken(let afterHold) = await gate.take(.tile) else {
            Issue.record("gate should open after 10 s hold"); return
        }
        #expect(afterHold.turnNumber == 3)

        // A second restart reading the persisted recovered file sees `.closed` (no second hold).
        let persisted = try #require(await probe.lastSavedPayload)
        let secondRecovery = TurnGate.recover(from: persisted, now: clock.now, wallNow: clock.wallNow)
        #expect(secondRecovery.kind == .closed)
        #expect(secondRecovery.lastPhoneAction?.outcome == .unconfirmed)
        await gate.shutdown()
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

        let (gate, _, _) = makeGate(savedBytes: bytes, clock: clock)
        await gate.start()
        #expect(await gate.snapshot().spentAutomaticTries == 2)
        #expect(await gate.phoneAction(for: "old-phone") == priorPhone)

        await clock.advance(by: .seconds(10))
        // Only try #3 remains.
        guard case .taken(let third) = await gate.take(.automaticReturn) else {
            Issue.record("expected 3rd automatic attempt"); return
        }
        #expect(third.kind == .automaticReturn(attempt: 3))
        #expect(await gate.beginSending(for: third) == .ready)

        // Crash on try #3 -> restart sees 3 spent tries and stops automatic returns until reset.
        let crashBytes = try TurnFile(
            turn: TurnRecord(
                id: third.id, turnNumber: third.turnNumber, kind: third.kind,
                step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: clock.wallNow
            ),
            lastPhoneAction: priorPhone
        ).encoded()
        let (gateAfterThirdCrash, clock2, _) = makeGate(savedBytes: crashBytes, clock: ManualClock())
        await clock2.advance(by: .seconds(10))
        #expect(await gateAfterThirdCrash.snapshot().spentAutomaticTries == 3)
        #expect(await gateAfterThirdCrash.take(.automaticReturn) == .refused(.automaticTriesExhausted))
        await gate.shutdown()
        await gateAfterThirdCrash.shutdown()
    }

    @Test func unreadableFileBecomesUnconfirmedAndHoldsGateFor10s() async throws {
        let clock = ManualClock()
        let corruptPayloads: [Data] = [
            Data(),
            Data("not json".utf8),
            Data(#"{"version":99,"turn":null,"lastPhoneAction":null}"#.utf8),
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
            let recovery = TurnGate.recover(from: payload, now: clock.now, wallNow: clock.wallNow)
            #expect(recovery.kind == .unreadable)
            #expect(recovery.restartHoldUntil == clock.now + .seconds(10))
            #expect(recovery.lastTurn == nil)
            #expect(recovery.lastPhoneAction == nil)
            #expect(recovery.needsSave)
        }

        let (gate, _, probe) = makeGate(savedBytes: Data("{broken".utf8), clock: clock)
        await gate.start()
        #expect(await probe.requests.count == 1)
        await clock.advance(by: .milliseconds(9_999))
        #expect(await gate.take(.tile) == .refused(.restartHold))
        await clock.advance(by: .milliseconds(2))
        if case .taken = await gate.take(.tile) {} else { Issue.record("gate should open after 10 s hold") }
        await gate.shutdown()
    }

    @Test func failedRecoverySaveKeepsGateShutUntilRetrySucceeds() async throws {
        let clock = ManualClock()
        let (gate, _, probe) = makeGate(savedBytes: Data("{corrupt".utf8), clock: clock)
        await probe.script([.fail, .fail, .succeed])
        await gate.start()
        #expect(await gate.snapshot().storageBlocked == true)
        #expect(await gate.snapshot().restartHoldActive == true)

        // At 5 s: retry 1 fails, still blocked.
        await clock.advance(by: .milliseconds(5_001))
        await gate.flushWrites()
        #expect(await gate.snapshot().storageBlocked == true)

        // At 10.002 s: both 10 s restart hold elapsed AND retry 2 succeeds -> gate opens.
        await clock.advance(by: .milliseconds(5_001))
        await gate.flushWrites()
        #expect(await gate.snapshot().storageBlocked == false)
        #expect(await gate.snapshot().restartHoldActive == false)
        if case .taken = await gate.take(.tile) {} else { Issue.record("gate should open once hold and save recovery complete") }
        await gate.shutdown()
    }
}

// MARK: - Pass (`LaunchWindow`) & Gated Coordinator Tests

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
                #expect(await gate.confirmOpened(for: turn))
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
        let standalone = LaunchWindow(deadline: .now + .seconds(10))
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
        #expect(await gate.confirmOpened(for: turn1))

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
        #expect(await fileCoordinator.openRecordedHome(on: gateTarget, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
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
        #expect(await coordinator.openLauncher(on: gateTarget, window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        #expect(await peer.fixedLaunches == 1)
        await coordinator.stop()
    }
}

// MARK: - PanelReader Identity & Arrival Time Tests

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
