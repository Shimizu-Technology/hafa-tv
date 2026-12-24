import Foundation
import HafaTVOperator
import HafaTVOperatorPairing
import HafaTVPairing
import os

struct Report: Codable, Equatable {
    enum Mode: String, Codable { case watching, paused, reconnecting, repair, journalBlocked, storageBlocked, stopped }
    let screen: Screen
    let mode: Mode
    let listening: Bool
    var updated = Date()

    func takeover(live: Bool, paused: Bool) -> String {
        switch mode {
        case .repair: "re-pair needed"
        case .reconnecting, .journalBlocked, .stopped: mode.rawValue
        case .storageBlocked: live ? mode.rawValue : "stopped"
        case .watching, .paused: !live ? "stopped" : paused ? "paused" : "watching"
        }
    }

    func statusLine(paired: Bool, paused: Bool, phoneActionsIgnored: Bool = false,
                    remoteKeysIgnored: Bool = false, gamesIgnored: Bool = false) -> String {
        let live = abs(updated.timeIntervalSinceNow) < 35
        let value = live ? screen : .unreachable
        let takeover = takeover(live: live, paused: paused)
        let suffix = (phoneActionsIgnored ? " phoneActions=ignored" : "") + (remoteKeysIgnored ? " remoteKeys=ignored" : "") +
            (gamesIgnored ? " games=ignored" : "")
        return "paired=\(paired ? "yes" : "no") reachable=\(value == .unreachable ? "no" : "yes") " +
               "power=\(value.power) app=\(value.rawValue) takeover=\(takeover) host=\(live && listening ? "listening" : "down")\(suffix)"
    }

    func printStatus(paired: Bool, paused: Bool, phoneActionsIgnored: Bool = false,
                     remoteKeysIgnored: Bool = false, gamesIgnored: Bool = false) {
        print(statusLine(paired: paired, paused: paused, phoneActionsIgnored: phoneActionsIgnored,
                         remoteKeysIgnored: remoteKeysIgnored, gamesIgnored: gamesIgnored))
    }
}

/// Fixed game notices sent by the Node child when the four game settings are present.
enum GameChildNotice: Equatable, Sendable {
    case asked
    case reading
    case notTaken
}

/// Process only fresh revisions from our own child. The two TLS notices
/// carry no authority and do not consume an operator revision.
/// Game notices are accepted only when games are configured.
@MainActor
final class HostFeed {
    private(set) var event: HostEvent?
    private(set) var failed = false
    private var revision = 0
    private var sleeper: Task<Void, Never>?
    private var woken = false
    /// Something changed that the next poll should see now instead of at its usual time.
    private(set) var pollRequested = false
    private let gamesEnabled: Bool
    private let onGameNotice: ((GameChildNotice) -> Void)?

    init(gamesEnabled: Bool = false, onGameNotice: ((GameChildNotice) -> Void)? = nil) {
        self.gamesEnabled = gamesEnabled
        self.onGameNotice = onGameNotice
    }

    func requestPoll() {
        pollRequested = true
        woken = true
        sleeper?.cancel()
    }

    func pollStarted() {
        pollRequested = false
    }

    // A fresh pipe revision interrupts the poll timer, including launchPending.
    // Never sleep past an unhandled revision.
    func wait(
        after handled: Int,
        for delay: TimeInterval,
        sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
    ) async {
        defer { woken = false }
        guard !failed, !woken, revision == handled, delay > 0 else { return }
        let task = Task<Void, Never> { await sleep(.seconds(delay)) }
        sleeper = task
        await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        sleeper = nil
    }

    func consume(_ output: HostOutput) {
        let previous = revision
        defer { if failed || revision != previous { sleeper?.cancel() } }
        guard !failed, case .line(let data) = output else { failed = true; return }
        if data == Data(#"{"notice":"tlsReloaded"}"#.utf8) { log("Launcher certificate reloaded."); return }
        if data == Data(#"{"notice":"tlsRetained"}"#.utf8) { log("Certificate reload failed. Previous context retained."); return }
        if gamesEnabled {
            if data == Data(#"{"notice":"gameAsked"}"#.utf8) { onGameNotice?(.asked); return }
            if data == Data(#"{"notice":"gameReading"}"#.utf8) { onGameNotice?(.reading); return }
            if data == Data(#"{"notice":"gameNotTaken"}"#.utf8) { onGameNotice?(.notTaken); return }
        }
        if let next = try? HostEvent(line: data) {
            if next == event { return }
            guard next.revision == revision + 1 else { failed = true; return }
            event = next
            revision = next.revision
        } else { failed = true }
    }
}

// MARK: - Game Move Seam & Coordinator

enum GameMoveOutcome: Equatable, Sendable {
    case notSent(TurnRefusalReason)
    case sent(at: ContinuousClock.Instant)
}

/// Small seam separating how the TV moves to the game page from starting, confirming
/// and ending games. Today's implementation offers the game URL to the live Hafa TV page;
/// if the real TV cannot move from Hafa TV to another origin, a second implementation can
/// open the game page directly from Vizio Home without changing the rest of the daemon.
protocol GameMove: Sendable {
    func startMove(
        handle: TurnHandle,
        attempt: GameAttemptID,
        deadline: ContinuousClock.Instant?,
        onSent: @escaping @Sendable (ContinuousClock.Instant) async -> Void,
        onNotTaken: @escaping @Sendable () async -> Void
    ) async -> GameMoveOutcome
    func cancelOffer() async
    func clearReleaseTracking(for attempt: GameAttemptID) async
}

enum GameTimingLimits {
    static let armedTimeout: Duration = .seconds(2)
    static let readingWindow: Duration = .seconds(3)
    static let matchedSilenceTimeout: Duration = .seconds(9)
    static let finishPostShownDelay: Duration = .milliseconds(300)
    static let finishShownFreshness: Duration = .seconds(2)
    static let finishRetryWindow: Duration = .seconds(9)
    static let finishRetryInterval: Duration = .milliseconds(250)
    static let linkRetryInterval: Duration = .seconds(30)
}

enum GamePipeLines {
    static let ready = Data(#"{"games":"ready"}"#.utf8 + [0x0a])
    static let down = Data(#"{"games":"down"}"#.utf8 + [0x0a])
    static let offer = Data(#"{"games":"offer"}"#.utf8 + [0x0a])
    static let readingOk = Data(#"{"games":"readingOk"}"#.utf8 + [0x0a])
    static let readingNo = Data(#"{"games":"readingNo"}"#.utf8 + [0x0a])
}

/// Page-offer implementation of `GameMove`: sends `offer` to the live Hafa TV child,
/// handles `gameReading` by atomically marking the turn `sent` (13 s hold) and running
/// the last look, then replies `readingOk` or `readingNo` and relays `gameNotTaken`.
actor PageOfferGameMove: GameMove {
    private struct PendingOffer {
        let handle: TurnHandle
        let attempt: GameAttemptID
        let deadline: ContinuousClock.Instant?
        let onSent: @Sendable (ContinuousClock.Instant) async -> Void
        let onNotTaken: @Sendable () async -> Void
        var readingReceived = false
        var cancelled = false
        var waiter: CheckedContinuation<GameMoveOutcome, Never>?
        var timer: (any TurnTimerHandle)?
    }

    private struct AwaitingRelease {
        let attempt: GameAttemptID
        let handle: TurnHandle
        let onNotTaken: @Sendable () async -> Void
    }

    private let gate: TurnGate
    private let launcherURL: String
    private let jellyfinURL: @Sendable (String) -> String
    private let gamesURL: String
    private let now: @Sendable () -> ContinuousClock.Instant
    private let schedule: TurnTimerScheduler
    private let onPairingRejected: @Sendable () async -> Void

    private var connection: Connection?
    private var childSend: (@Sendable (Data) -> Bool)?
    private var childActive = false
    private var pending: PendingOffer?
    private var awaitingRelease: AwaitingRelease?
    private var offerToken: UInt64 = 0

    init(
        gate: TurnGate,
        launcherURL: String,
        jellyfinURL: @escaping @Sendable (String) -> String,
        gamesURL: String,
        now: @escaping @Sendable () -> ContinuousClock.Instant,
        schedule: @escaping TurnTimerScheduler,
        onPairingRejected: @escaping @Sendable () async -> Void
    ) {
        self.gate = gate
        self.launcherURL = launcherURL
        self.jellyfinURL = jellyfinURL
        self.gamesURL = gamesURL
        self.now = now
        self.schedule = schedule
        self.onPairingRejected = onPairingRejected
    }

    func noteConnected(_ tv: Connection, childSend: @escaping @Sendable (Data) -> Bool) {
        connection = tv
        self.childSend = childSend
        childActive = false
    }

    func noteDisconnected() {
        connection = nil
        childSend = nil
        childActive = false
        awaitingRelease = nil
        abortPending(reason: .failed)
    }

    func noteChildActive(_ active: Bool) {
        childActive = active
    }

    func startMove(
        handle: TurnHandle,
        attempt: GameAttemptID,
        deadline: ContinuousClock.Instant?,
        onSent: @escaping @Sendable (ContinuousClock.Instant) async -> Void,
        onNotTaken: @escaping @Sendable () async -> Void
    ) async -> GameMoveOutcome {
        guard let send = childSend, connection != nil, childActive else {
            return .notSent(.failed)
        }
        let current = now()
        if let deadline, current >= deadline {
            return .notSent(.timedOut)
        }
        guard pending == nil else {
            return .notSent(.refused)
        }
        offerToken &+= 1
        let token = offerToken
        pending = PendingOffer(
            handle: handle,
            attempt: attempt,
            deadline: deadline,
            onSent: onSent,
            onNotTaken: onNotTaken
        )
        guard send(GamePipeLines.offer) else {
            pending = nil
            return .notSent(.failed)
        }

        let waitLimit: Duration
        if let deadline {
            let untilDeadline = max(.zero, current.duration(to: deadline))
            waitLimit = min(TurnLimits.preSendTimeout, untilDeadline)
        } else {
            waitLimit = TurnLimits.preSendTimeout
        }

        return await withCheckedContinuation { cont in
            guard var currentOffer = pending, offerToken == token else {
                cont.resume(returning: .notSent(.cancelled))
                return
            }
            if currentOffer.cancelled {
                pending = nil
                cont.resume(returning: .notSent(.cancelled))
                return
            }
            currentOffer.waiter = cont
            currentOffer.timer = schedule(waitLimit) { [weak self] in
                await self?.handleOfferTimeout(token: token)
            }
            pending = currentOffer
        }
    }

    func cancelOffer() async {
        abortPending(reason: .cancelled)
    }

    func clearReleaseTracking(for attempt: GameAttemptID) async {
        if awaitingRelease?.attempt == attempt {
            awaitingRelease = nil
        }
    }

    func handleReadingNotice() async {
        guard var offer = pending, !offer.readingReceived, !offer.cancelled else {
            _ = childSend?(GamePipeLines.readingNo)
            return
        }
        let token = offerToken
        offer.readingReceived = true
        offer.timer?.cancel()
        offer.timer = nil
        pending = offer

        let requestedAt = now()
        if let deadline = offer.deadline, requestedAt >= deadline {
            _ = childSend?(GamePipeLines.readingNo)
            finishPending(token: token, outcome: .notSent(.timedOut))
            return
        }
        guard let conn = connection, childActive, await conn.coordinator.isConnected else {
            _ = childSend?(GamePipeLines.readingNo)
            finishPending(token: token, outcome: .notSent(.changed))
            return
        }

        // Accept `gameReading` only while this turn is still `sending`, and in the same
        // step move it to `sent` with a 13 s hold so nothing else can take the gate.
        guard await gate.markExternalSend(for: offer.handle, confirmationWindow: TurnLimits.externalTileHold) else {
            _ = childSend?(GamePipeLines.readingNo)
            finishPending(token: token, outcome: .notSent(.timedOut))
            return
        }
        guard isPending(token) else {
            _ = await gate.externalNotReleased(for: offer.handle, reason: .refused)
            return
        }
        let sentAt = now()

        // The last look: power on, SmartCast, exact Hafa TV address, and live.
        let reader = conn.gameReader ?? conn.phoneReader ?? conn.reader
        let observation: PanelObservation
        do {
            observation = try await reader.readObserved()
        } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
            await onPairingRejected()
            await decline(token: token, handle: offer.handle, reason: .failed)
            return
        } catch {
            await decline(token: token, handle: offer.handle, reason: .failed)
            return
        }

        // Tell the game coordinator about `sentAt` before `readingOk` can leave, so an immediate
        // `shown` can't race it. The checks come last: from there to `readingOk` nothing waits.
        await offer.onSent(sentAt)
        let coordConnected = await conn.coordinator.isConnected
        let afterLook = now()
        let cancelledNow = !isPending(token) || pending?.cancelled == true
        let deadlinePassed = offer.deadline.map { afterLook >= $0 } ?? false
        let readingWindowPassed = afterLook >= requestedAt + GameTimingLimits.readingWindow
        let stillConnected = (connection?.target == conn.target) && coordConnected
        let screen = classify(
            observation.reading,
            registry: conn.context.registry,
            home: conn.home,
            launcher: launcherURL,
            jellyfin: jellyfinURL(conn.local ?? ""),
            games: gamesURL
        )

        guard !cancelledNow,
              !deadlinePassed,
              !readingWindowPassed,
              stillConnected,
              childActive,
              screen == .launcher,
              observation.identity.isPresent else {
            let reason: TurnRefusalReason = (deadlinePassed || readingWindowPassed) ? .timedOut :
                (cancelledNow ? .cancelled : (screen != .launcher || !childActive ? .changed : .failed))
            await decline(token: token, handle: offer.handle, reason: reason)
            return
        }

        awaitingRelease = AwaitingRelease(
            attempt: offer.attempt,
            handle: offer.handle,
            onNotTaken: offer.onNotTaken
        )
        guard let send = childSend, send(GamePipeLines.readingOk) else {
            if awaitingRelease?.attempt == offer.attempt { awaitingRelease = nil }
            _ = await gate.externalNotReleased(for: offer.handle, reason: .failed)
            finishPending(token: token, outcome: .notSent(.failed))
            return
        }
        finishPending(token: token, outcome: .sent(at: sentAt))
    }

    func handleNotTakenNotice() async {
        if let offer = pending {
            // Also while the TV is being read: nothing moves any more, so the turn is free at once.
            // That read ends by itself and finds that its offer is gone.
            finishPending(token: offerToken, outcome: .notSent(.refused))
            if offer.readingReceived { _ = await gate.externalNotReleased(for: offer.handle, reason: .refused) }
            return
        }
        if let awaiting = awaitingRelease {
            awaitingRelease = nil
            await awaiting.onNotTaken()
        }
    }

    private func isPending(_ token: UInt64) -> Bool { offerToken == token && pending != nil }

    /// Ends a move after its reading was asked for. The turn closes first: a tile that took this offer
    /// goes on with its own choice as soon as the child hears `readingNo`, and needs the turn then.
    private func decline(token: UInt64, handle: TurnHandle, reason: TurnRefusalReason) async {
        _ = await gate.externalNotReleased(for: handle, reason: reason)
        // Given up meanwhile. A `readingNo` now could hit the child's next offer.
        guard isPending(token) else { return }
        _ = childSend?(GamePipeLines.readingNo)
        finishPending(token: token, outcome: .notSent(reason))
    }

    private func handleOfferTimeout(token: UInt64) {
        guard offerToken == token, let offer = pending, !offer.readingReceived else { return }
        finishPending(token: token, outcome: .notSent(.timedOut))
    }

    private func abortPending(reason: TurnRefusalReason) {
        guard var offer = pending else { return }
        offer.cancelled = true
        offer.timer?.cancel()
        offer.timer = nil
        if !offer.readingReceived {
            let waiter = offer.waiter
            pending = nil
            waiter?.resume(returning: .notSent(reason))
        } else {
            pending = offer
        }
    }

    private func finishPending(token: UInt64, outcome: GameMoveOutcome) {
        guard offerToken == token, let offer = pending else { return }
        offer.timer?.cancel()
        let waiter = offer.waiter
        pending = nil
        waiter?.resume(returning: outcome)
    }
}

/// Coordinates the game socket, game starts (from the TV button or a phone),
/// matched-game tracking, and game endings (section 6). Lives above any TV connection.
actor GameCoordinator {
    private struct StartingState {
        let handle: TurnHandle
        var attempt: GameAttemptID?
        var armed = false
        var sentAt: ContinuousClock.Instant?
        var shownAt: ContinuousClock.Instant?
        /// Somebody already pressed End game, while the turn was still being confirmed.
        var finishAsked = false
        var endedByLink = false
        var armedWaiter: CheckedContinuation<Bool, Never>?
        var armedTimer: (any TurnTimerHandle)?
    }

    private struct MatchedState {
        let attempt: GameAttemptID
        let matchedAt: ContinuousClock.Instant
        var lastShownAt: ContinuousClock.Instant
        var otherReadingsInRow = 0
        var silenceToken: UInt64 = 0
        var silenceTimer: (any TurnTimerHandle)?
    }

    private struct FinishingState {
        let attempt: GameAttemptID
        let finishAt: ContinuousClock.Instant
        let deadline: ContinuousClock.Instant
        let freshShownRequiredAt: ContinuousClock.Instant
        var postFinishShownAt: ContinuousClock.Instant?
        var activeEndHandle: TurnHandle?
        var homeSent = false
        var cancelledByOtherTurn = false
        var silenceToken: UInt64 = 0
        var silenceTimer: (any TurnTimerHandle)?
        var deadlineToken: UInt64 = 0
        var deadlineTimer: (any TurnTimerHandle)?
        var wakeWaiter: CheckedContinuation<Void, Never>?
        var retryTask: Task<Void, Never>?
    }

    private enum Phase {
        case idle
        case starting(StartingState)
        case matched(MatchedState)
        case finishing(FinishingState)
    }

    private let gate: TurnGate
    private let gameLink: any GameLinkClient
    let pageOfferMove: PageOfferGameMove
    private let gameMove: any GameMove
    private let launcherURL: String
    private let jellyfinURL: @Sendable (String) -> String
    private let gamesURL: String
    private let now: @Sendable () -> ContinuousClock.Instant
    private let wallNow: @Sendable () -> Date
    private let schedule: TurnTimerScheduler
    private let sleep: @Sendable (Duration) async -> Void
    private let readPause: @Sendable () throws -> Date?
    private let clearPause: @Sendable () throws -> Void
    private let onPauseCleared: @Sendable () async -> Void
    private let onWakePoll: @Sendable () -> Void
    private let gameLog: @Sendable (String) -> Void

    private var linkReady = false
    private var phase: Phase = .idle
    private var tvConnection: Connection?
    private var childSend: (@Sendable (Data) -> Bool)?
    private var childUp = false
    private var childActive = false
    private var confirmingEndHandle: TurnHandle?
    /// Vizio Home went out at the end of a game and the daemon hasn't been told yet.
    private var endHomeSent = false
    private var pairingRejected = false
    private var isShutDown = false
    private var eventTask: Task<Void, Never>?
    private var linkRetryTimer: (any TurnTimerHandle)?
    private var linkFailureLogged = false
    private var tvButtonStartTask: Task<Void, Never>?
    private let sentOtherTurnFlag = OSAllocatedUnfairLock<UInt64>(initialState: 0)
    private let ownTurnNumbers = OSAllocatedUnfairLock<Set<UInt64>>(initialState: [])

    init(
        gate: TurnGate,
        gameLink: any GameLinkClient,
        makeGameMove: (@Sendable (TurnGate, PageOfferGameMove) -> any GameMove)?,
        launcherURL: String,
        jellyfinURL: @escaping @Sendable (String) -> String,
        gamesURL: String,
        now: @escaping @Sendable () -> ContinuousClock.Instant,
        wallNow: @escaping @Sendable () -> Date,
        schedule: @escaping TurnTimerScheduler,
        sleep: @escaping @Sendable (Duration) async -> Void,
        readPause: @escaping @Sendable () throws -> Date?,
        clearPause: @escaping @Sendable () throws -> Void,
        onPauseCleared: @escaping @Sendable () async -> Void,
        onWakePoll: @escaping @Sendable () -> Void,
        log: @escaping @Sendable (String) -> Void
    ) {
        self.gate = gate
        self.gameLink = gameLink
        self.launcherURL = launcherURL
        self.jellyfinURL = jellyfinURL
        self.gamesURL = gamesURL
        self.now = now
        self.wallNow = wallNow
        self.schedule = schedule
        self.sleep = sleep
        self.readPause = readPause
        self.clearPause = clearPause
        self.onPauseCleared = onPauseCleared
        self.onWakePoll = onWakePoll
        self.gameLog = log
        let pairingBox = OSAllocatedUnfairLock<(@Sendable () async -> Void)?>(initialState: nil)
        let offerMove = PageOfferGameMove(
            gate: gate,
            launcherURL: launcherURL,
            jellyfinURL: jellyfinURL,
            gamesURL: gamesURL,
            now: now,
            schedule: schedule,
            onPairingRejected: {
                if let fn = pairingBox.withLock({ $0 }) { await fn() }
            }
        )
        self.pageOfferMove = offerMove
        self.gameMove = makeGameMove?(gate, offerMove) ?? offerMove
        pairingBox.withLock { $0 = { [weak self] in await self?.notePairingRejected() } }
    }

    func start() async {
        guard !isShutDown else { return }
        let sentFlag = sentOtherTurnFlag
        let ownNumbers = ownTurnNumbers
        await gate.setOnTurnSent { [weak self] handle in
            let isOwn = ownNumbers.withLock { $0.contains(handle.turnNumber) }
            if !isOwn {
                sentFlag.withLock { $0 = handle.turnNumber }
            }
            Task { await self?.handleTurnSent(handle) }
        }
        await gate.setOnTurnClosed { [weak self] record in
            Task { await self?.handleTurnClosed(record) }
        }
        startLink()
    }

    /// Opens the game socket, trying again every 30 s until it can.
    private func startLink() {
        guard !isShutDown, eventTask == nil else { return }
        let stream: AsyncStream<GameLinkEvent>
        do {
            stream = try gameLink.start()
        } catch {
            if !linkFailureLogged {
                linkFailureLogged = true
                gameLog("gameLinkFailed")
            }
            linkRetryTimer = schedule(GameTimingLimits.linkRetryInterval) { [weak self] in
                await self?.startLink()
            }
            return
        }
        linkReady = gameLink.isReady
        // One single task reads the game link's events for the entire lifetime of the daemon.
        eventTask = Task(priority: .utility) { [weak self] in
            for await event in stream {
                guard let self else { return }
                await self.handleLinkEvent(event)
            }
            await self?.handleLinkStreamEnded()
        }
    }

    func shutdown() async {
        isShutDown = true
        await gate.setOnTurnSent(nil)
        await gate.setOnTurnClosed(nil)
        await pageOfferMove.noteDisconnected()
        await gameMove.cancelOffer()
        cancelAllPhaseWork(sendGone: false)
        tvButtonStartTask?.cancel()
        tvButtonStartTask = nil
        linkRetryTimer?.cancel()
        linkRetryTimer = nil
        gameLink.stop()
        let task = eventTask
        eventTask = nil
        await task?.value
    }

    private func notePairingRejected() {
        pairingRejected = true
    }

    var needsPairingDetected: Bool {
        pairingRejected
    }

    var wireGameState: WireGameState {
        switch phase {
        case .matched, .finishing:
            return .on
        case .idle, .starting:
            return linkReady ? .ready : .down
        }
    }

    var isConfirmingStart: Bool {
        if case .starting(let st) = phase, st.sentAt != nil, !st.endedByLink {
            return true
        }
        return false
    }

    var isConfirmingEnd: Bool {
        confirmingEndHandle != nil
    }

    var isConfirming: Bool {
        isConfirmingStart || isConfirmingEnd
    }

    var hasMatchedOrFinishingGame: Bool {
        switch phase {
        case .matched, .finishing: true
        case .idle, .starting: false
        }
    }

    /// The newest `shown` that counts for what the game is doing now.
    var lastShownAt: ContinuousClock.Instant? {
        switch phase {
        case .idle: nil
        case .starting(let st): st.shownAt
        case .matched(let st): st.lastShownAt
        case .finishing(let st): st.postFinishShownAt
        }
    }

    var isChildActive: Bool { childActive }

    /// The attempt of the game that is on.
    var currentAttempt: GameAttemptID? {
        if case .matched(let st) = phase { return st.attempt }
        return nil
    }

    /// `true` once after each Vizio Home sent at the end of a game: Hafa TV comes next.
    func takeEndHomeSent() -> Bool {
        defer { endHomeSent = false }
        return endHomeSent
    }

    var isFinishing: Bool {
        if case .finishing = phase { return true }
        return false
    }

    func noteTVConnected(_ tv: Connection, childSend: @escaping @Sendable (Data) -> Bool) async {
        tvConnection = tv
        self.childSend = childSend
        childUp = false
        childActive = false
        await pageOfferMove.noteConnected(tv, childSend: childSend)
    }

    func noteTVDisconnected() async {
        tvConnection = nil
        childSend = nil
        childUp = false
        childActive = false
        // The matched game attempt lives above the TV connection and carries on.
        await pageOfferMove.noteDisconnected()
    }

    func noteChildUp() {
        guard !childUp else { return }
        childUp = true
        sendChildStatus()
    }

    func noteChildActive(_ active: Bool) async {
        childActive = active
        await pageOfferMove.noteChildActive(active)
    }

    func handleChildNotice(_ notice: GameChildNotice) {
        switch notice {
        case .asked:
            handleTVButtonAsked()
        case .reading:
            Task { await self.pageOfferMove.handleReadingNotice() }
        case .notTaken:
            Task { await self.pageOfferMove.handleNotTakenNotice() }
        }
    }

    private func sendChildStatus() {
        guard childUp, let send = childSend else { return }
        // `ready` or `down` would clear the offer of the start under way. Its end sends one.
        if case .starting = phase { return }
        _ = send(linkReady ? GamePipeLines.ready : GamePipeLines.down)
    }

    // MARK: - Starting a Game (TV button or phone)

    private func handleTVButtonAsked() {
        guard !isShutDown, linkReady, case .idle = phase, childActive, tvConnection != nil else {
            sendChildStatus()
            return
        }
        tvButtonStartTask = Task(priority: .utility) { [weak self] in
            await self?.runTVButtonStart()
        }
    }

    private func runTVButtonStart() async {
        guard !isShutDown, linkReady, case .idle = phase, childActive, tvConnection != nil else {
            sendChildStatus()
            return
        }
        switch await gate.take(.gameStart) {
        case .refused:
            sendChildStatus()
            return
        case .taken(let handle):
            // 1. End any pause, exactly as Resume does.
            let hadActivePause: Bool
            do {
                let currentPause = try readPause()
                hadActivePause = (currentPause ?? .distantPast) > wallNow()
                try clearPause()
            } catch {
                _ = await gate.refuse(for: handle, reason: .failed)
                sendChildStatus()
                return
            }
            if hadActivePause {
                _ = await gate.markPauseEnded(for: handle)
                await onPauseCleared()
            }
            await executeStartTurn(handle: handle, deadline: nil)
        }
    }

    /// `chosenOn` is the TV connection the choice was made on. Without one it was the page's own.
    func executeStartTurn(
        handle: TurnHandle, deadline: ContinuousClock.Instant?, chosenOn: PairingCoordinator? = nil
    ) async {
        _ = ownTurnNumbers.withLock { $0.insert(handle.turnNumber) }
        guard !isShutDown, linkReady, case .idle = phase, let conn = tvConnection else {
            _ = await gate.refuse(for: handle, reason: .failed)
            sendChildStatus()
            return
        }
        if let chosenOn, chosenOn !== conn.coordinator {
            _ = await gate.refuse(for: handle, reason: .changed)
            sendChildStatus()
            return
        }
        if let deadline, now() >= deadline {
            _ = await gate.refuse(for: handle, reason: .timedOut)
            sendChildStatus()
            return
        }

        // 2. Send `open` and wait up to 2 s for `armed`.
        guard let attempt = gameLink.open(tv: conn.location.address) else {
            _ = await gate.refuse(for: handle, reason: .failed)
            sendChildStatus()
            return
        }
        phase = .starting(StartingState(handle: handle, attempt: attempt))

        let armed = await waitForArmed(attempt: attempt, deadline: deadline)
        guard armed, !isShutDown, !Task.isCancelled else {
            abortStartBeforeSend(handle: handle, attempt: attempt, reason: .failed)
            return
        }
        if let deadline, now() >= deadline {
            abortStartBeforeSend(handle: handle, attempt: attempt, reason: .timedOut)
            return
        }

        // Save `sending` to disk before telling the child `offer`.
        let begin = await gate.beginSending(for: handle)
        guard begin == .ready else {
            abortStartBeforeSend(handle: handle, attempt: attempt, reason: .failed)
            return
        }
        guard case .starting(let st) = phase, st.attempt == attempt, !st.endedByLink, linkReady else {
            abortStartBeforeSend(handle: handle, attempt: attempt, reason: .failed)
            return
        }
        guard tvConnection?.coordinator === conn.coordinator else {
            abortStartBeforeSend(handle: handle, attempt: attempt, reason: .changed)
            return
        }

        // 3. Hand off the TV move to the `GameMove` seam.
        let outcome = await gameMove.startMove(
            handle: handle,
            attempt: attempt,
            deadline: deadline,
            onSent: { [weak self] sentAt in
                await self?.recordStartSent(handle: handle, attempt: attempt, at: sentAt)
            },
            onNotTaken: { [weak self] in
                await self?.handleStartNotTaken(handle: handle, attempt: attempt)
            }
        )

        switch outcome {
        case .notSent(let reason):
            abortStartBeforeSend(handle: handle, attempt: attempt, reason: reason)
        case .sent(let sentAt):
            recordStartSent(handle: handle, attempt: attempt, at: sentAt)
            onWakePoll()
        }
    }

    private func waitForArmed(attempt: GameAttemptID, deadline: ContinuousClock.Instant?) async -> Bool {
        if case .starting(let st) = phase, st.attempt == attempt {
            if st.armed { return true }
            if st.endedByLink || !linkReady { return false }
        } else {
            return false
        }
        let current = now()
        let timeout: Duration
        if let deadline {
            let left = max(.zero, current.duration(to: deadline))
            timeout = min(GameTimingLimits.armedTimeout, left)
        } else {
            timeout = GameTimingLimits.armedTimeout
        }
        guard timeout > .zero else { return false }
        return await withCheckedContinuation { cont in
            guard case .starting(var st) = phase, st.attempt == attempt else {
                cont.resume(returning: false)
                return
            }
            if st.armed {
                cont.resume(returning: true)
                return
            }
            if st.endedByLink || !linkReady {
                cont.resume(returning: false)
                return
            }
            st.armedWaiter = cont
            st.armedTimer = schedule(timeout) { [weak self] in
                await self?.handleArmedTimeout(attempt: attempt)
            }
            phase = .starting(st)
        }
    }

    private func handleArmedTimeout(attempt: GameAttemptID) {
        guard case .starting(var st) = phase, st.attempt == attempt, !st.armed else { return }
        let waiter = st.armedWaiter
        st.armedWaiter = nil
        st.armedTimer = nil
        phase = .starting(st)
        waiter?.resume(returning: false)
    }

    private func abortStartBeforeSend(handle: TurnHandle, attempt: GameAttemptID, reason: TurnRefusalReason) {
        if case .starting(var st) = phase, st.handle == handle {
            st.armedTimer?.cancel()
            let waiter = st.armedWaiter
            st.armedWaiter = nil
            phase = .idle
            waiter?.resume(returning: false)
        }
        _ = gameLink.gone(attempt)
        Task {
            await self.gameMove.clearReleaseTracking(for: attempt)
            _ = await self.gate.refuse(for: handle, reason: reason)
        }
        sendChildStatus()
    }

    private func recordStartSent(handle: TurnHandle, attempt: GameAttemptID, at sentAt: ContinuousClock.Instant) {
        guard case .starting(var st) = phase, st.handle == handle, st.attempt == attempt else { return }
        if st.sentAt == nil {
            st.sentAt = sentAt
            phase = .starting(st)
        }
    }

    private func handleStartNotTaken(handle: TurnHandle, attempt: GameAttemptID) async {
        guard case .starting(let st) = phase, st.handle == handle, st.attempt == attempt else { return }
        // Once `shown` arrived for this attempt, the game page is already open on the TV.
        guard st.shownAt == nil else { return }
        let closed = await gate.externalNotReleased(for: handle, reason: .refused)
        guard closed else { return }
        if case .starting(let current) = phase, current.handle == handle {
            phase = .idle
        }
        _ = gameLink.gone(attempt)
        await gameMove.clearReleaseTracking(for: attempt)
        sendChildStatus()
    }

    // MARK: - Poll Observation & Turn Events

    static func isDefinitelySomethingElse(_ screen: Screen) -> Bool {
        switch screen {
        case .home, .bootHome, .native, .jellyfin, .otherInput, .off: true
        case .game, .launcher, .web, .unknown, .unreachable: false
        }
    }

    func observePoll(screen: Screen, observation: PanelObservation) async {
        // Confirm an active game-end Vizio Home turn when recorded Home is observed.
        if let endHandle = confirmingEndHandle {
            var done = false
            if screen == .home && observation.identity.isPresent {
                done = await gate.confirmOpened(for: endHandle, proofArrivedAt: observation.arrivedAt)
                // We opened Vizio Home, so Hafa TV gets its full set of tries from there.
                if done { await gate.resetAutomaticTries() }
            }
            if !done { done = await gate.snapshot().activeTurn?.handle != endHandle }
            if done, confirmingEndHandle == endHandle { confirmingEndHandle = nil }
        }

        switch phase {
        case .idle:
            break

        case .starting(let st):
            guard let attempt = st.attempt,
                  let sentAt = st.sentAt,
                  let shownAt = st.shownAt,
                  !st.endedByLink,
                  linkReady,
                  observation.identity.isPresent,
                  (screen == .game || screen == .launcher),
                  observation.arrivedAt > sentAt,
                  observation.arrivedAt >= shownAt else {
                return
            }
            let snap = await gate.snapshot()
            guard snap.activeTurn?.handle == st.handle, isStillStarting(attempt) else { return }
            guard gameLink.matched(attempt) else { return }
            let opened = await gate.confirmOpened(for: st.handle, proofArrivedAt: observation.arrivedAt)
            // The game server or the turn may have ended while the gate answered.
            if opened, case .starting(let current) = phase, isStillStarting(attempt) {
                var matched = MatchedState(
                    attempt: attempt,
                    matchedAt: now(),
                    lastShownAt: shownAt
                )
                armMatchedSilenceTimer(for: &matched)
                phase = .matched(matched)
                if current.finishAsked { handleFinish(attempt: attempt, at: now()) }
            } else {
                if case .starting(let current) = phase, current.attempt == attempt { phase = .idle }
                _ = gameLink.gone(attempt)
                sendChildStatus()
            }
            await gameMove.clearReleaseTracking(for: attempt)

        case .matched(var st):
            if Self.isDefinitelySomethingElse(screen) {
                st.otherReadingsInRow += 1
                if st.otherReadingsInRow >= 2 {
                    endMatchedGame(st, sendGone: true)
                } else {
                    phase = .matched(st)
                }
            } else {
                if st.otherReadingsInRow != 0 {
                    st.otherReadingsInRow = 0
                    phase = .matched(st)
                }
            }

        case .finishing(let st):
            if !st.homeSent, observation.identity.isPresent, Self.isDefinitelySomethingElse(screen) {
                abandonFinishingGame(attempt: st.attempt, sendGone: true)
            }
        }
    }

    private func isStillStarting(_ attempt: GameAttemptID) -> Bool {
        guard case .starting(let st) = phase else { return false }
        return st.attempt == attempt && !st.endedByLink && linkReady
    }

    private func handleTurnSent(_ handle: TurnHandle) {
        let isOwn = ownTurnNumbers.withLock { $0.contains(handle.turnNumber) }
        guard !isOwn else { return }
        switch phase {
        case .matched(let st):
            endMatchedGame(st, sendGone: true)
        case .finishing(var st):
            guard handle != st.activeEndHandle, !st.homeSent else { return }
            st.cancelledByOtherTurn = true
            phase = .finishing(st)
            abandonFinishingGame(attempt: st.attempt, sendGone: true)
        case .idle, .starting:
            break
        }
    }

    private func handleTurnClosed(_ record: TurnRecord) async {
        ownTurnNumbers.withLock { _ = $0.remove(record.turnNumber) }
        if confirmingEndHandle?.turnNumber == record.turnNumber {
            confirmingEndHandle = nil
        }
        guard case .starting(let st) = phase, st.handle.turnNumber == record.turnNumber else { return }
        guard record.outcome != .opened else { return }
        st.armedTimer?.cancel()
        let waiter = st.armedWaiter
        let attempt = st.attempt
        phase = .idle
        waiter?.resume(returning: false)
        await gameMove.cancelOffer()
        if let attempt {
            _ = gameLink.gone(attempt)
            await gameMove.clearReleaseTracking(for: attempt)
        }
        sendChildStatus()
    }

    // MARK: - GameLink Event Handling (single reader task)

    private func handleLinkEvent(_ event: GameLinkEvent) async {
        switch event {
        case .ready:
            linkReady = true
            if case .idle = phase { sendChildStatus() }

        case .down:
            linkReady = false
            await handleLinkDown()

        case .ended(let attempt):
            await handleAttemptEnded(attempt)

        case .armed(let attempt):
            guard case .starting(var st) = phase, st.attempt == attempt, !st.armed else { return }
            st.armed = true
            st.armedTimer?.cancel()
            st.armedTimer = nil
            let waiter = st.armedWaiter
            st.armedWaiter = nil
            phase = .starting(st)
            waiter?.resume(returning: true)

        case .shown(let attempt, let arrival):
            await handleShown(attempt: attempt, at: arrival)

        case .finish(let attempt, let arrival):
            handleFinish(attempt: attempt, at: arrival)
        }
    }

    private func handleLinkStreamEnded() async {
        linkReady = false
        await handleLinkDown()
    }

    private func handleLinkDown() async {
        switch phase {
        case .idle:
            break
        case .starting(var st):
            st.endedByLink = true
            st.armedTimer?.cancel()
            st.armedTimer = nil
            let waiter = st.armedWaiter
            st.armedWaiter = nil
            phase = .starting(st)
            waiter?.resume(returning: false)
            // Does nothing once `readingOk` is out.
            await gameMove.cancelOffer()
        case .matched(let st):
            endMatchedGame(st, sendGone: false)
        case .finishing(let st):
            abandonFinishingGame(attempt: st.attempt, sendGone: false)
        }
        sendChildStatus()
    }

    private func handleAttemptEnded(_ attempt: GameAttemptID) async {
        switch phase {
        case .starting(var st) where st.attempt == attempt:
            st.endedByLink = true
            st.armedTimer?.cancel()
            st.armedTimer = nil
            let waiter = st.armedWaiter
            st.armedWaiter = nil
            phase = .starting(st)
            waiter?.resume(returning: false)
            // Does nothing once `readingOk` is out.
            await gameMove.cancelOffer()
        case .matched(let st) where st.attempt == attempt:
            endMatchedGame(st, sendGone: false)
        case .finishing(let st) where st.attempt == attempt:
            abandonFinishingGame(attempt: attempt, sendGone: false)
        default:
            break
        }
    }

    private func handleShown(attempt: GameAttemptID, at arrival: ContinuousClock.Instant) async {
        switch phase {
        case .starting(var st) where st.attempt == attempt && !st.endedByLink:
            guard st.sentAt != nil else { return }
            if st.shownAt == nil {
                st.shownAt = arrival
                phase = .starting(st)
                await gameMove.clearReleaseTracking(for: attempt)
                onWakePoll()
            }

        case .matched(var st) where st.attempt == attempt:
            st.lastShownAt = arrival
            armMatchedSilenceTimer(for: &st)
            phase = .matched(st)

        case .finishing(var st) where st.attempt == attempt && !st.homeSent:
            // A `shown` read before or within 300 ms of `finish` never counts.
            guard arrival >= st.freshShownRequiredAt else { return }
            st.postFinishShownAt = arrival
            armFinishSilenceTimer(for: &st)
            let waiter = st.wakeWaiter
            st.wakeWaiter = nil
            phase = .finishing(st)
            waiter?.resume()

        default:
            break
        }
    }

    private func handleFinish(attempt: GameAttemptID, at arrival: ContinuousClock.Instant) {
        if case .starting(var st) = phase, st.attempt == attempt, st.shownAt != nil, !st.endedByLink {
            st.finishAsked = true
            phase = .starting(st)
            return
        }
        guard case .matched(let matched) = phase, matched.attempt == attempt else { return }
        matched.silenceTimer?.cancel()

        var finishing = FinishingState(
            attempt: attempt,
            finishAt: arrival,
            deadline: arrival + GameTimingLimits.finishRetryWindow,
            freshShownRequiredAt: arrival + GameTimingLimits.finishPostShownDelay
        )
        armFinishSilenceTimer(for: &finishing)
        armFinishDeadlineTimer(for: &finishing)
        finishing.retryTask = Task(priority: .utility) { [weak self] in
            await self?.runFinishLoop(attempt: attempt)
        }
        phase = .finishing(finishing)
    }

    // MARK: - Matched & Finishing Timers

    private func armMatchedSilenceTimer(for state: inout MatchedState) {
        state.silenceTimer?.cancel()
        state.silenceToken &+= 1
        let token = state.silenceToken
        let attempt = state.attempt
        state.silenceTimer = schedule(GameTimingLimits.matchedSilenceTimeout) { [weak self] in
            await self?.handleMatchedSilenceTimeout(attempt: attempt, token: token)
        }
    }

    private func handleMatchedSilenceTimeout(attempt: GameAttemptID, token: UInt64) {
        guard case .matched(let st) = phase, st.attempt == attempt, st.silenceToken == token else { return }
        endMatchedGame(st, sendGone: true)
    }

    private func endMatchedGame(_ state: MatchedState, sendGone: Bool) {
        state.silenceTimer?.cancel()
        phase = .idle
        if sendGone {
            _ = gameLink.gone(state.attempt)
        }
        sendChildStatus()
    }

    private func armFinishSilenceTimer(for state: inout FinishingState) {
        state.silenceTimer?.cancel()
        state.silenceToken &+= 1
        let token = state.silenceToken
        let attempt = state.attempt
        state.silenceTimer = schedule(GameTimingLimits.finishShownFreshness) { [weak self] in
            await self?.handleFinishSilenceTimeout(attempt: attempt, token: token)
        }
    }

    private func armFinishDeadlineTimer(for state: inout FinishingState) {
        state.deadlineTimer?.cancel()
        state.deadlineToken &+= 1
        let token = state.deadlineToken
        let attempt = state.attempt
        let delay = max(.zero, now().duration(to: state.deadline))
        state.deadlineTimer = schedule(delay) { [weak self] in
            await self?.handleFinishDeadlineTimeout(attempt: attempt, token: token)
        }
    }

    private func handleFinishSilenceTimeout(attempt: GameAttemptID, token: UInt64) {
        guard case .finishing(let st) = phase, st.attempt == attempt, st.silenceToken == token, !st.homeSent else { return }
        abandonFinishingGame(attempt: attempt, sendGone: true)
    }

    private func handleFinishDeadlineTimeout(attempt: GameAttemptID, token: UInt64) {
        guard case .finishing(let st) = phase, st.attempt == attempt, st.deadlineToken == token, !st.homeSent else { return }
        abandonFinishingGame(attempt: attempt, sendGone: true)
    }

    private func abandonFinishingGame(attempt: GameAttemptID, sendGone: Bool) {
        guard case .finishing(var st) = phase, st.attempt == attempt else { return }
        st.silenceTimer?.cancel()
        st.deadlineTimer?.cancel()
        let waiter = st.wakeWaiter
        st.wakeWaiter = nil
        let task = st.retryTask
        st.retryTask = nil
        phase = .idle
        waiter?.resume()
        task?.cancel()
        if sendGone {
            _ = gameLink.gone(attempt)
        }
        sendChildStatus()
    }

    private func waitForFinishWake(attempt: GameAttemptID) async {
        await withCheckedContinuation { cont in
            guard case .finishing(var st) = phase, st.attempt == attempt, !st.homeSent, st.postFinishShownAt == nil else {
                cont.resume()
                return
            }
            st.wakeWaiter = cont
            phase = .finishing(st)
        }
    }

    private func runFinishLoop(attempt: GameAttemptID) async {
        let baselineSentOther = sentOtherTurnFlag.withLock { $0 }
        while !Task.isCancelled && !isShutDown {
            guard case .finishing(let st) = phase, st.attempt == attempt, !st.homeSent, !st.cancelledByOtherTurn else {
                return
            }
            if sentOtherTurnFlag.withLock({ $0 }) != baselineSentOther {
                abandonFinishingGame(attempt: attempt, sendGone: true)
                return
            }
            let current = now()
            if current >= st.deadline {
                abandonFinishingGame(attempt: attempt, sendGone: true)
                return
            }
            guard let freshShown = st.postFinishShownAt else {
                await waitForFinishWake(attempt: attempt)
                continue
            }
            if current >= freshShown + GameTimingLimits.finishShownFreshness {
                abandonFinishingGame(attempt: attempt, sendGone: true)
                return
            }
            if childActive {
                abandonFinishingGame(attempt: attempt, sendGone: true)
                return
            }
            guard let conn = tvConnection, await conn.coordinator.isConnected else {
                await sleep(GameTimingLimits.finishRetryInterval)
                continue
            }

            switch await gate.take(.gameEnd) {
            case .refused:
                await sleep(GameTimingLimits.finishRetryInterval)
                continue
            case .taken(let handle):
                _ = ownTurnNumbers.withLock { $0.insert(handle.turnNumber) }
                guard case .finishing(var takenState) = phase, takenState.attempt == attempt,
                      !takenState.homeSent, !takenState.cancelledByOtherTurn,
                      sentOtherTurnFlag.withLock({ $0 }) == baselineSentOther else {
                    _ = await gate.refuse(for: handle, reason: .cancelled)
                    return
                }
                takenState.activeEndHandle = handle
                phase = .finishing(takenState)

                let begin = await gate.beginSending(for: handle)
                guard begin == .ready else {
                    clearActiveEndHandle(attempt: attempt, handle: handle)
                    await sleep(GameTimingLimits.finishRetryInterval)
                    continue
                }

                // Last look: power on, SmartCast, complete app reply showing game or Hafa TV address,
                // Hafa TV not live, and fresh post-finish `shown` under 2 s old.
                let reader = conn.gameReader ?? conn.phoneReader ?? conn.reader
                let observation: PanelObservation
                do {
                    observation = try await reader.readObserved()
                } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
                    notePairingRejected()
                    _ = await gate.refuse(for: handle, reason: .failed)
                    clearActiveEndHandle(attempt: attempt, handle: handle)
                    abandonFinishingGame(attempt: attempt, sendGone: true)
                    return
                } catch {
                    _ = await gate.refuse(for: handle, reason: .failed)
                    clearActiveEndHandle(attempt: attempt, handle: handle)
                    await sleep(GameTimingLimits.finishRetryInterval)
                    continue
                }

                guard case .finishing(let afterReadState) = phase, afterReadState.attempt == attempt,
                      !afterReadState.homeSent, !afterReadState.cancelledByOtherTurn,
                      sentOtherTurnFlag.withLock({ $0 }) == baselineSentOther else {
                    _ = await gate.refuse(for: handle, reason: .cancelled)
                    return
                }
                let screen = classify(
                    observation.reading,
                    registry: conn.context.registry,
                    home: conn.home,
                    launcher: launcherURL,
                    jellyfin: jellyfinURL(conn.local ?? ""),
                    games: gamesURL
                )
                guard observation.identity.isPresent else {
                    _ = await gate.refuse(for: handle, reason: .failed)
                    clearActiveEndHandle(attempt: attempt, handle: handle)
                    await sleep(GameTimingLimits.finishRetryInterval)
                    continue
                }
                guard (screen == .game || screen == .launcher), !childActive else {
                    _ = await gate.refuse(for: handle, reason: .changed)
                    clearActiveEndHandle(attempt: attempt, handle: handle)
                    abandonFinishingGame(attempt: attempt, sendGone: true)
                    return
                }
                let checkTime = now()
                guard let latestShown = afterReadState.postFinishShownAt,
                      checkTime < latestShown + GameTimingLimits.finishShownFreshness,
                      checkTime < afterReadState.deadline else {
                    _ = await gate.refuse(for: handle, reason: .timedOut)
                    clearActiveEndHandle(attempt: attempt, handle: handle)
                    abandonFinishingGame(attempt: attempt, sendGone: true)
                    return
                }

                let passDeadline = min(afterReadState.deadline, latestShown + GameTimingLimits.finishShownFreshness)
                guard let pass = await gate.issuePass(
                    for: handle,
                    readingArrivedAt: observation.arrivedAt,
                    deadline: passDeadline
                ) else {
                    _ = await gate.refuse(for: handle, reason: .timedOut)
                    clearActiveEndHandle(attempt: attempt, handle: handle)
                    await sleep(GameTimingLimits.finishRetryInterval)
                    continue
                }

                guard case .finishing(let preSendState) = phase, preSendState.attempt == attempt,
                      !preSendState.homeSent, !preSendState.cancelledByOtherTurn,
                      sentOtherTurnFlag.withLock({ $0 }) == baselineSentOther,
                      tvConnection?.target == conn.target else {
                    _ = await gate.refuse(for: handle, reason: .cancelled)
                    return
                }

                // Our page came alive while the pass was being issued. It stays.
                guard !childActive else {
                    _ = await gate.refuse(for: handle, reason: .changed)
                    clearActiveEndHandle(attempt: attempt, handle: handle)
                    abandonFinishingGame(attempt: attempt, sendGone: true)
                    return
                }

                let result = await conn.coordinator.openRecordedHome(on: conn.target, window: pass)
                if result == .pairingRejected || result == .notSent(.forgetRequired) {
                    notePairingRejected()
                }
                if pass.wasClaimed {
                    // One send per game, ever.
                    _ = await gate.tvAnswered(for: handle)
                    confirmingEndHandle = handle
                    endHomeSent = true // Together with `phase` below, so no poll sees one without the other.
                    if case .finishing(var doneState) = phase, doneState.attempt == attempt {
                        doneState.homeSent = true
                        doneState.silenceTimer?.cancel()
                        doneState.deadlineTimer?.cancel()
                        let waiter = doneState.wakeWaiter
                        doneState.wakeWaiter = nil
                        phase = .idle
                        waiter?.resume()
                    }
                    _ = gameLink.gone(attempt)
                    sendChildStatus()
                    onWakePoll()
                    return
                }

                let reason: TurnRefusalReason = result == .notSent(.cancelled) ? .cancelled : .failed
                _ = await gate.refuse(for: handle, reason: reason)
                clearActiveEndHandle(attempt: attempt, handle: handle)
                if result.endsSession {
                    abandonFinishingGame(attempt: attempt, sendGone: true)
                    return
                }
                await sleep(GameTimingLimits.finishRetryInterval)
            }
        }
    }

    private func clearActiveEndHandle(attempt: GameAttemptID, handle: TurnHandle) {
        guard case .finishing(var st) = phase, st.attempt == attempt, st.activeEndHandle == handle else { return }
        st.activeEndHandle = nil
        phase = .finishing(st)
    }

    private func cancelAllPhaseWork(sendGone: Bool) {
        switch phase {
        case .idle:
            break
        case .starting(var st):
            st.armedTimer?.cancel()
            let waiter = st.armedWaiter
            st.armedWaiter = nil
            let attempt = st.attempt
            phase = .idle
            waiter?.resume(returning: false)
            if sendGone, let attempt { _ = gameLink.gone(attempt) }
        case .matched(let st):
            st.silenceTimer?.cancel()
            phase = .idle
            if sendGone { _ = gameLink.gone(st.attempt) }
        case .finishing(var st):
            st.silenceTimer?.cancel()
            st.deadlineTimer?.cancel()
            let waiter = st.wakeWaiter
            st.wakeWaiter = nil
            let task = st.retryTask
            st.retryTask = nil
            phase = .idle
            waiter?.resume()
            task?.cancel()
            if sendGone { _ = gameLink.gone(st.attempt) }
        }
    }
}

protocol DaemonHostChannel: HostChannel {
    func observeTileProof(_ observation: PanelObservation, jellyfin: String) async
}

extension FavoritesHost: DaemonHostChannel {}

struct DaemonRuntime: Sendable {
    let now: @Sendable () -> ContinuousClock.Instant
    let wallNow: @Sendable () -> Date
    let schedule: TurnTimerScheduler
    let sleep: @Sendable (Duration) async -> Void
    let connect: @Sendable (TurnGate) async throws -> Connection
    let makeHost: @Sendable (Connection, TurnGate) throws -> any DaemonHostChannel
    let isPaused: @Sendable (Date) throws -> Bool
    let readPause: @Sendable () throws -> Date?
    let setPause: @Sendable (Date) throws -> Void
    let clearPause: @Sendable () throws -> Void
    let publishStatus: @Sendable (Report) throws -> Void
    let clearNowStatus: @Sendable () -> Void
    let launcherURL: String
    /// Jellyfin's address in a session, which follows this Mac's own address.
    let jellyfinURL: @Sendable (_ local: String) -> String
    let moved: @Sendable (_ local: String) -> Bool
    let reconfirmDevice: @Sendable () async throws -> Void
    let phoneActions: [PhoneAction]
    let phoneActionsIgnored: Bool
    let remoteKeys: [RemoteKey]
    let remoteKeysIgnored: Bool
    let socketConfig: ControlSocketConfig?
    let nextTicketID: @Sendable () -> String
    let phoneLog: @Sendable (String) -> Void
    let phoneHooks: PhoneActionHooks
    let gamesURL: String?
    let gamesIgnored: Bool
    let makeGameLink: (@Sendable () -> any GameLinkClient)?
    let makeGameMove: (@Sendable (TurnGate, PageOfferGameMove) -> any GameMove)?

    init(
        now: @escaping @Sendable () -> ContinuousClock.Instant,
        wallNow: @escaping @Sendable () -> Date,
        schedule: @escaping TurnTimerScheduler,
        sleep: @escaping @Sendable (Duration) async -> Void,
        connect: @escaping @Sendable (TurnGate) async throws -> Connection,
        makeHost: @escaping @Sendable (Connection, TurnGate) throws -> any DaemonHostChannel,
        isPaused: @escaping @Sendable (Date) throws -> Bool,
        publishStatus: @escaping @Sendable (Report) throws -> Void,
        clearNowStatus: @escaping @Sendable () -> Void,
        launcherURL: String,
        jellyfinURL: @escaping @Sendable (String) -> String,
        moved: @escaping @Sendable (String) -> Bool = { _ in false },
        reconfirmDevice: @escaping @Sendable () async throws -> Void,
        readPause: @escaping @Sendable () throws -> Date? = { nil },
        setPause: @escaping @Sendable (Date) throws -> Void = { _ in },
        clearPause: @escaping @Sendable () throws -> Void = {},
        phoneActions: [PhoneAction] = [],
        phoneActionsIgnored: Bool = false,
        remoteKeys: [RemoteKey] = [],
        remoteKeysIgnored: Bool = false,
        socketConfig: ControlSocketConfig? = nil,
        nextTicketID: @escaping @Sendable () -> String = PhoneActions.randomTicketID,
        phoneLog: @escaping @Sendable (String) -> Void = log,
        phoneHooks: PhoneActionHooks = .none,
        gamesURL: String? = nil,
        gamesIgnored: Bool = false,
        makeGameLink: (@Sendable () -> any GameLinkClient)? = nil,
        makeGameMove: (@Sendable (TurnGate, PageOfferGameMove) -> any GameMove)? = nil
    ) {
        self.now = now
        self.wallNow = wallNow
        self.schedule = schedule
        self.sleep = sleep
        self.connect = connect
        self.makeHost = makeHost
        self.isPaused = isPaused
        self.readPause = readPause
        self.setPause = setPause
        self.clearPause = clearPause
        self.publishStatus = publishStatus
        self.clearNowStatus = clearNowStatus
        self.launcherURL = launcherURL
        self.jellyfinURL = jellyfinURL
        self.moved = moved
        self.reconfirmDevice = reconfirmDevice
        self.phoneActions = phoneActions
        self.phoneActionsIgnored = phoneActionsIgnored
        self.remoteKeys = remoteKeys
        self.remoteKeysIgnored = remoteKeysIgnored
        self.socketConfig = socketConfig
        self.nextTicketID = nextTicketID
        self.phoneLog = phoneLog
        self.phoneHooks = phoneHooks
        self.gamesURL = gamesURL
        self.gamesIgnored = gamesIgnored
        self.makeGameLink = makeGameLink
        self.makeGameMove = makeGameMove
    }

    static func live(_ config: Configuration) -> DaemonRuntime {
        let launcherURL = "https://\(config.settings.hostname):8754/"
        let makeGameLink: (@Sendable () -> any GameLinkClient)?
        if let games = config.games {
            makeGameLink = { GameLink(games.link) }
        } else {
            makeGameLink = nil
        }
        return DaemonRuntime(
            now: { ContinuousClock.now },
            wallNow: { Date() },
            schedule: TurnGate.defaultScheduler,
            sleep: { try? await Task.sleep(for: $0) },
            connect: { gate in try await config.connect(daemon: true, gate: gate) },
            makeHost: { tv, gate in
                guard let tilePanel = tv.tileReader else { throw HomeError.child }
                let tileReader: @Sendable () async -> TileAppRead = {
                    do {
                        return .observation(try await tilePanel.readCurrentAppObserved())
                    } catch PairingFailure.pairingRejected {
                        return .pairingRejected
                    } catch let failure as PairingFailure {
                        return .failed(failure)
                    } catch {
                        return .failed(.unavailable)
                    }
                }
                return FavoritesHost(
                    configuration: try config.host(for: tv.location.address, target: tv.target, local: tv.local ?? ""),
                    coordinator: tv.coordinator,
                    context: tv.context,
                    generation: 1,
                    turnGate: gate,
                    expectedLauncher: launcherURL,
                    tileAppReader: tileReader
                )
            },
            isPaused: { now in try config.paused(at: now) },
            publishStatus: { value in try config.state.save(value, to: "Status.json") },
            clearNowStatus: { config.clearNowStatus() },
            launcherURL: launcherURL,
            jellyfinURL: { Configuration.jellyfinURL(at: $0) },
            moved: { config.moved(from: $0) },
            reconfirmDevice: { _ = try await config.find() },
            readPause: { try config.pauseUntil() },
            setPause: { try config.setPause($0) },
            clearPause: { try config.clearPause() },
            phoneActions: config.phoneActions,
            phoneActionsIgnored: config.phoneActionsIgnored,
            remoteKeys: config.remoteKeys,
            remoteKeysIgnored: config.remoteKeysIgnored,
            socketConfig: config.controlSocketConfig,
            gamesURL: config.games?.destinationURL,
            gamesIgnored: config.gamesIgnored,
            makeGameLink: makeGameLink
        )
    }
}

/// Best-effort background runner for status/now.json cleanup with at most one write
/// in progress and one pending, so status I/O never holds up shutdown or reconnect.
private final class NowStatusCleaner: @unchecked Sendable {
    private let lock = NSLock()
    private var active = false
    private var pending = false

    func trigger(_ work: @escaping @Sendable () -> Void) {
        let shouldStart: Bool = lock.withLock {
            if active {
                pending = true
                return false
            }
            active = true
            return true
        }
        guard shouldStart else { return }
        Task.detached(priority: .utility) { [weak self] in
            while true {
                work()
                guard let self else { return }
                let again: Bool = self.lock.withLock {
                    if self.pending {
                        self.pending = false
                        return true
                    }
                    self.active = false
                    return false
                }
                if !again { return }
            }
        }
    }
}

@MainActor
final class Daemon {
    let gate: TurnGate
    let phoneActions: PhoneActions
    let gameCoordinator: GameCoordinator?
    private(set) var controlSocket: ControlSocket?
    private let runtime: DaemonRuntime
    private let origin: ContinuousClock.Instant
    var watcher = Watcher()
    private(set) var recovery = PageRecovery()
    private let statusCleaner = NowStatusCleaner()
    private var report: Report?
    private var lastMessage = ""
    private var storageBlockedLogged = false
    private var seenAutomaticResets: UInt64 = 0
    private var currentFeed: HostFeed?

    convenience init(_ config: Configuration) {
        let gate = config.makeTurnGate()
        self.init(gate: gate, runtime: .live(config))
    }

    init(gate: TurnGate, runtime: DaemonRuntime) {
        self.gate = gate
        self.runtime = runtime
        self.origin = runtime.now()
        let phone = PhoneActions(
            gate: gate,
            configuredActions: runtime.phoneActions,
            configuredKeys: runtime.remoteKeys,
            launcherURL: runtime.launcherURL,
            jellyfinURL: runtime.jellyfinURL,
            now: runtime.now,
            wallNow: runtime.wallNow,
            schedule: runtime.schedule,
            sleep: runtime.sleep,
            readPause: runtime.readPause,
            setPause: runtime.setPause,
            clearPause: runtime.clearPause,
            nextTicketID: runtime.nextTicketID,
            log: runtime.phoneLog,
            hooks: runtime.phoneHooks
        )
        self.phoneActions = phone
        if let gamesURL = runtime.gamesURL, let makeLink = runtime.makeGameLink {
            let wakeBox = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
            let coordinator = GameCoordinator(
                gate: gate,
                gameLink: makeLink(),
                makeGameMove: runtime.makeGameMove,
                launcherURL: runtime.launcherURL,
                jellyfinURL: runtime.jellyfinURL,
                gamesURL: gamesURL,
                now: runtime.now,
                wallNow: runtime.wallNow,
                schedule: runtime.schedule,
                sleep: runtime.sleep,
                readPause: runtime.readPause,
                clearPause: runtime.clearPause,
                onPauseCleared: { await phone.syncPause(nil) },
                onWakePoll: { wakeBox.withLock { $0 }?() },
                log: runtime.phoneLog
            )
            self.gameCoordinator = coordinator
            wakeBox.withLock { $0 = { [weak self] in Task { @MainActor in self?.currentFeed?.requestPoll() } } }
        } else {
            self.gameCoordinator = nil
        }
    }

    private func elapsed() -> TimeInterval {
        let delta = origin.duration(to: runtime.now())
        return Double(delta.components.seconds) + Double(delta.components.attoseconds) / 1e18
    }

    private func publish(_ screen: Screen, _ mode: Report.Mode, listening: Bool) throws {
        let nowWall = runtime.wallNow()
        let value = Report(screen: screen, mode: mode, listening: listening, updated: nowWall)
        if let report, report.mode == mode, report.screen == screen, report.listening == listening,
           abs(nowWall.timeIntervalSince(report.updated)) < 15 { return }
        if report?.screen != screen || report?.mode != mode {
            log("TV \(screen.rawValue), takeover \(mode.rawValue).")
        }
        try runtime.publishStatus(value)
        report = value
    }

    private func session() async throws {
        do {
            let connection = try await runtime.connect(gate)
            do { try await serve(connection) }
            catch {
                await connection.close()
                throw error
            }
            await connection.close()
        } catch PairingFailure.reconfirmDevice {
            // A recycled lease during either connection or polling is not a
            // certificate change. Re-inspect without sending a credential.
            // A different pin on the same stable ID throws forgetRequired.
            try await runtime.reconfirmDevice()
            throw HomeError.offline
        }
    }

    private func latch(_ mode: Report.Mode, message: String) async {
        log(message)
        try? publish(.unreachable, mode, listening: false)
        // Stay up for launchd without restarting the host or retrying the TV.
        while !Task.isCancelled { await runtime.sleep(.seconds(3600)) }
    }

    func run() async {
        if runtime.phoneActionsIgnored {
            runtime.phoneLog("phoneActionsIgnored")
        }
        if runtime.remoteKeysIgnored {
            runtime.phoneLog("remoteKeysIgnored")
        }
        if runtime.gamesIgnored {
            runtime.phoneLog("gamesIgnored")
        }
        if let gameCoordinator, let gamesURL = runtime.gamesURL {
            await phoneActions.setGameBridge(PhoneGameBridge(
                destinationURL: gamesURL,
                currentState: { await gameCoordinator.wireGameState },
                executePhoneStart: { handle, deadline, chosenOn in
                    await gameCoordinator.executeStartTurn(handle: handle, deadline: deadline, chosenOn: chosenOn)
                }
            ))
            await gameCoordinator.start()
        }
        await phoneActions.start()
        if let socketConfig = runtime.socketConfig {
            let socket = ControlSocket(
                config: socketConfig,
                now: runtime.now,
                schedule: runtime.schedule,
                log: runtime.phoneLog
            ) { [phoneActions] command in
                await phoneActions.handle(command)
            }
            do {
                try socket.start()
                controlSocket = socket
            } catch {
                runtime.phoneLog("controlSocketFailed")
            }
        }
        let startupSnap = await gate.snapshot()
        seenAutomaticResets = startupSnap.automaticResetCount
        recovery = PageRecovery(leftOnHome: startupSnap.leftOnHome)
        watcher.applyRestoredAutomaticTries(startupSnap.spentAutomaticTries, at: elapsed())
        while !Task.isCancelled {
            do { try await session() }
            catch {
                if Task.isCancelled { break }
                if case HomeError.journalBlocked = error {
                    await phoneActions.noteDisconnected()
                    await latch(.journalBlocked, message: diagnostic(error))
                    break
                }
                if let e = error as? PairingFailure, [.forgetRequired, .pairingRejected].contains(e) {
                    await phoneActions.noteNeedsPairing()
                    watcher.stopForRepair()
                    await latch(.repair, message: "re-pair needed")
                    break
                }
                await phoneActions.noteDisconnected()
                do {
                    let saved = try runtime.readPause()
                    await phoneActions.syncPause(saved)
                } catch {
                    // Keep cached pause when Pause.json cannot be read.
                }
                let message = diagnostic(error)
                if message != lastMessage { log(message); lastMessage = message }
                _ = watcher.shouldLaunch(.unreachable, at: elapsed(), paused: false)
                try? publish(.unreachable, .reconnecting, listening: false)
                await runtime.sleep(.seconds(watcher.interval))
            }
        }
        controlSocket?.stop()
        controlSocket = nil
        await gameCoordinator?.shutdown()
        await phoneActions.shutdown()
        try? publish(.unreachable, .stopped, listening: false)
        await gate.shutdown()
    }

    private func reportStorageBlocked(_ blocked: Bool) {
        if blocked && !storageBlockedLogged {
            storageBlockedLogged = true
            log("Turn storage blocked. Retrying save every 5 s.")
        } else if !blocked && storageBlockedLogged {
            storageBlockedLogged = false
            log("Turn storage recovered.")
        }
    }

    private func serve(_ tv: Connection) async throws {
        await phoneActions.noteConnected(tv)
        let child = try runtime.makeHost(tv, gate)
        let stream = try child.launch()
        await gameCoordinator?.noteTVConnected(tv, childSend: { child.send($0) })
        let feed = HostFeed(gamesEnabled: gameCoordinator != nil) { [gameCoordinator] notice in
            Task { await gameCoordinator?.handleChildNotice(notice) }
        }
        currentFeed = feed
        let listener = Task {
            for await output in stream { feed.consume(output) }
            feed.consume(.closed)
        }
        let result: Result<Void, Error>
        do { try await control(tv, child: child, feed: feed); result = .success(()) }
        catch { result = .failure(error) }
        currentFeed = nil
        await gameCoordinator?.noteTVDisconnected()
        await phoneActions.noteDisconnected()
        _ = child.send(OperatorAction.stop.line(revision: 0))
        await child.close()
        let clear = runtime.clearNowStatus
        statusCleaner.trigger { clear() }
        listener.cancel()
        await listener.value
        try result.get()
    }

    private func readObserved(_ tv: Connection) async throws -> (Screen, PanelObservation) {
        let observation = try await tv.reader.pollObserved()
        guard await tv.coordinator.isConnected else { throw HomeError.child }
        let screen = classify(observation.reading, registry: tv.context.registry, home: tv.home,
                              launcher: runtime.launcherURL, jellyfin: runtime.jellyfinURL(tv.local ?? ""),
                              games: runtime.gamesURL)
        return (screen, observation)
    }

    private func control(_ tv: Connection, child: any DaemonHostChannel, feed: HostFeed) async throws {
        var handled = 0, started = false, nextPoll = elapsed()
        var opening: TimeInterval?
        var firstHomePoll: TimeInterval?
        var accepted: TimeInterval?
        var pendingAutoTurn: TurnHandle?
        var confirmingAutoTurn: TurnHandle?
        var confirmingHomeTurn: TurnHandle?

        func ms(_ start: TimeInterval, _ end: TimeInterval) -> Int {
            let scaled = ((end - start) * 1000).rounded()
            guard scaled.isFinite else { return scaled.sign == .minus ? Int.min : Int.max }
            let maxSafe = Double(Int.max).nextDown
            let minSafe = Double(Int.min)
            if scaled >= maxSafe { return Int.max }
            if scaled <= minSafe { return Int.min }
            return Int(scaled)
        }
        let startup = elapsed()
        func send(_ action: OperatorAction, _ revision: Int) throws {
            guard child.send(action.line(revision: revision)) else { throw HomeError.child }
        }
        /// Opens Vizio Home under a turn of its own. `true` when it was sent.
        /// The last look must still show `expected`, with nobody's choice, pause or page in between.
        func reopenHome(_ request: TurnRequest, from expected: Screen, seen: Screen, message: String,
                        stillWanted: () async -> Bool = { true }) async throws -> Bool {
            let handle: TurnHandle
            // A recovery waits for a question on a phone. Reopening after power-on doesn't.
            let yields = if case .pageRecovery = request { true } else { false }
            switch yields ? await phoneActions.takeUnlessDeciding(request) : await gate.take(request) {
            case .refused(.storageUnavailable):
                reportStorageBlocked(true)
                try? publish(seen, .storageBlocked, listening: true)
                return false
            case .refused, nil:
                return false
            case .taken(let taken):
                handle = taken
            }
            let begin = await gate.beginSending(for: handle)
            guard begin == .ready else {
                if begin == .refused(.storageUnavailable) {
                    reportStorageBlocked(true)
                    try? publish(seen, .storageBlocked, listening: true)
                }
                return false
            }
            let screen: Screen
            let observation: PanelObservation
            let allowed: Bool
            do {
                (screen, observation) = try await readObserved(tv)
                allowed = try !runtime.isPaused(runtime.wallNow())
            } catch {
                _ = await gate.refuse(for: handle, reason: .failed)
                throw error
            }
            let wanted = await stillWanted()
            guard screen == expected, observation.identity.isPresent, allowed, wanted,
                  !feed.failed, await tv.coordinator.isConnected,
                  let pass = await gate.issuePass(for: handle, readingArrivedAt: observation.arrivedAt) else {
                let reason: TurnRefusalReason = !allowed ? .refused :
                    (screen != expected || !observation.identity.isPresent || !wanted ? .changed : .timedOut)
                _ = await gate.refuse(for: handle, reason: reason)
                return false
            }
            log(message)
            let result = await tv.coordinator.openRecordedHome(on: tv.target, window: pass)
            let sent = pass.wasClaimed
            if sent {
                switch request {
                case .pageRecovery:
                    recovery.recordSent(at: elapsed())
                    watcher.noteRecoveryHomeSent()
                default:
                    watcher.recordNormalizationSent(at: elapsed())
                }
                _ = await gate.tvAnswered(for: handle)
                if result == .acceptedByTV { confirmingHomeTurn = handle }
            } else {
                let reason: TurnRefusalReason = result == .notSent(.cancelled) ? .cancelled : .failed
                _ = await gate.refuse(for: handle, reason: reason)
            }
            try checkDispatch(result)
            nextPoll = elapsed()
            return sent
        }
        func refusePendingAuto(reason: TurnRefusalReason) async {
            guard let handle = pendingAutoTurn else { return }
            pendingAutoTurn = nil
            _ = await gate.refuse(for: handle, reason: reason)
        }

        do {
            while !Task.isCancelled {
                if await phoneActions.needsPairingDetected { throw PairingFailure.pairingRejected }
                if let gameCoordinator, await gameCoordinator.needsPairingDetected {
                    throw PairingFailure.pairingRejected
                }
                guard !feed.failed, await tv.coordinator.isConnected else { throw HomeError.child }
                if let event = feed.event, event.revision != handled {
                    let firstChildEvent = (handled == 0)
                    handled = event.revision
                    await phoneActions.noteChildActive(event.state == .active)
                    await gameCoordinator?.noteChildActive(event.state == .active)
                    if firstChildEvent {
                        await gameCoordinator?.noteChildUp()
                    }
                    switch event.state {
                    case .failed:
                        await refusePendingAuto(reason: .cancelled)
                        throw HomeError.child
                    case .warning:
                        guard event.set == .selected else { throw HomeError.journalBlocked }
                        log("Previous dispatch unconfirmed. No choice will be replayed.")
                        await refusePendingAuto(reason: .cancelled)
                        opening = nil
                        try send(.acknowledge, handled)
                    case .launchPending:
                        guard let requested = opening, let handle = pendingAutoTurn else { throw HomeError.child }
                        pendingAutoTurn = nil
                        let pending = elapsed()
                        let screen: Screen
                        let observation: PanelObservation
                        do {
                            (screen, observation) = try await readObserved(tv)
                        } catch {
                            _ = await gate.refuse(for: handle, reason: .failed)
                            throw error
                        }
                        if screen == .unknown { nextPoll = elapsed() + 2 }
                        let allowed: Bool
                        do {
                            allowed = try !runtime.isPaused(runtime.wallNow())
                        } catch {
                            _ = await gate.refuse(for: handle, reason: .failed)
                            throw error
                        }
                        let checked = elapsed()
                        let result: LauncherDispatch
                        var claimed = false
                        if screen == .home, observation.identity.isPresent, allowed, !feed.failed,
                           feed.event == event, await tv.coordinator.isConnected,
                           let pass = await gate.issuePass(for: handle, readingArrivedAt: observation.arrivedAt) {
                            result = await tv.coordinator.openLauncher(on: tv.target, window: pass)
                            claimed = pass.wasClaimed
                            if claimed {
                                _ = await gate.tvAnswered(for: handle)
                                let spent = await gate.snapshot().spentAutomaticTries
                                watcher.recordAutomaticSent(spent: spent, at: elapsed())
                            } else {
                                let reason: TurnRefusalReason = result == .notSent(.cancelled) ? .cancelled : .failed
                                _ = await gate.refuse(for: handle, reason: reason)
                            }
                        } else {
                            let reason: TurnRefusalReason = !allowed ? .refused :
                                (screen != .home || !observation.identity.isPresent ? .changed : .timedOut)
                            _ = await gate.refuse(for: handle, reason: reason)
                            result = .notSent(.cancelled)
                        }
                        let replied = elapsed()
                        if result == .acceptedByTV {
                            confirmingAutoTurn = handle
                            accepted = replied
                            log("Takeover ms: child=\(ms(requested, pending)) recheck=\(ms(pending, checked)) TV=\(ms(checked, replied)).")
                        }
                        try checkDispatch(result)
                        let action = result == .acceptedByTV ? "launchAccepted" : "launchNotSent"
                        guard child.send(Data("{\"action\":\"\(action)\",\"revision\":\(handled)}\n".utf8)) else {
                            throw HomeError.child
                        }
                        opening = nil
                    case .comparing:
                        if let accepted { log("TV acceptance to signed focus: \(ms(accepted, elapsed())) ms.") }
                        nextPoll = elapsed()
                    case .confirmingJellyfin: nextPoll = elapsed()
                    case .active:
                        if let handle = confirmingAutoTurn {
                            if await gate.confirmOpened(for: handle, proofArrivedAt: runtime.now()) {
                                confirmingAutoTurn = nil
                            }
                        }
                        await gate.resetAutomaticTries()
                        seenAutomaticResets = await gate.snapshot().automaticResetCount
                        watcher.activated()
                        if let accepted { log("Signed launcher active \(ms(accepted, elapsed())) ms after acceptance.") }
                        accepted = nil
                    case .confirmedJellyfin: log("Jellyfin index served to TV. Web runtime observed. Playback unknown.")
                    case .nativeVerified: log("Recorded app observed after dispatch.")
                    case .nativeNotSent: log("Native command not sent.")
                    case .nativeAlreadyOpen: log("Recorded app already open.")
                    default: break
                    }
                }
                if let requested = opening, elapsed() - requested > 10 {
                    await refusePendingAuto(reason: .timedOut)
                    throw HomeError.child
                }
                if feed.event == nil && elapsed() - startup > 15 { throw HomeError.child }
                if opening == nil, feed.pollRequested || elapsed() >= nextPoll, let revision = feed.event?.revision {
                    feed.pollStarted()
                    let event = feed.event
                    let pollStart = elapsed()
                    if let local = tv.local, runtime.moved(local) { throw HomeError.addressChanged }
                    let (screen, observation) = try await readObserved(tv)
                    let pauseUntil = try runtime.readPause()
                    let paused: Bool
                    if let pauseUntil {
                        paused = pauseUntil > runtime.wallNow()
                    } else {
                        paused = try runtime.isPaused(runtime.wallNow())
                    }
                    await phoneActions.observeDaemonPoll(
                        screen: screen,
                        observation: observation,
                        pauseUntil: pauseUntil
                    )
                    let justWoken = await phoneActions.justWoke(observation.reading)
                    let storageBlocked = await gate.snapshot().storageBlocked
                    reportStorageBlocked(storageBlocked)
                    let mode: Report.Mode = storageBlocked ? .storageBlocked : (paused ? .paused : .watching)
                    try publish(screen, mode, listening: true)
                    lastMessage = ""

                    // Feed fresh readings to confirm active turns before deciding on new work.
                    if let handle = confirmingHomeTurn {
                        if screen == .home && observation.identity.isPresent,
                           await gate.confirmOpened(for: handle, proofArrivedAt: observation.arrivedAt) {
                            confirmingHomeTurn = nil
                            // We opened Vizio Home, so Hafa TV gets its full set of tries from there.
                            if handle.kind == .pageRecovery { await gate.resetAutomaticTries() }
                        } else if await gate.snapshot().activeTurn?.handle != handle {
                            confirmingHomeTurn = nil
                        }
                    }
                    if let handle = confirmingAutoTurn, await gate.snapshot().activeTurn?.handle != handle {
                        confirmingAutoTurn = nil
                    }
                    await child.observeTileProof(observation, jellyfin: runtime.jellyfinURL(tv.local ?? ""))
                    await gameCoordinator?.observePoll(screen: screen, observation: observation)

                    if Watcher.resetsAutomaticTries(for: screen) {
                        await gate.resetAutomaticTries()
                    }

                    let gateSnap = await gate.snapshot()
                    if gateSnap.automaticResetCount != seenAutomaticResets {
                        seenAutomaticResets = gateSnap.automaticResetCount
                        watcher.resetAutomaticWait()
                    }

                    // Never let a read started in a previous revision verify a
                    // newer handoff or dispatch a stale launcher request.
                    guard revision == feed.event?.revision, !feed.failed else { continue }
                    if let event, event.state == .comparing || event.state == .confirmingJellyfin {
                        if event.state == .comparing, screen.canMatchLauncher {
                            try send(.match, revision)
                        } else if event.state == .confirmingJellyfin, screen == .web || screen == .jellyfin {
                            try send(.confirmJellyfin, revision)
                        }
                        nextPoll = pollStart + (screen == .unknown ? 0.5 : 0.25)
                    } else {
                        let ready = [.idle, .active, .pageEnded, .ended, .acknowledged,
                            .nativeVerified, .nativeNotSent, .nativeAlreadyOpen, .confirmedJellyfin].contains(event?.state)
                        if let gameCoordinator, await gameCoordinator.takeEndHomeSent() {
                            recovery.recordGameEnded(at: elapsed())
                            watcher.noteRecoveryHomeSent()
                        }
                        let gameActive: Bool = if let gameCoordinator {
                            await gameCoordinator.hasMatchedOrFinishingGame
                        } else {
                            false
                        }
                        // Poll start times keep the confirming read one dwell apart
                        // even when individual SmartCast requests take variable time.
                        let blocked = paused || !ready || gameActive
                        let onHome = screen == .home || screen == .bootHome
                        if !onHome || blocked { firstHomePoll = nil }
                        else if firstHomePoll == nil { firstHomePoll = pollStart }
                        let launch = watcher.shouldLaunch(
                            screen, at: pollStart, paused: blocked,
                            spentTries: gateSnap.spentAutomaticTries
                        )
                        let confirmingPhone = await phoneActions.isConfirmingTurn
                        let look = PageRecovery.Look(
                            screen: screen,
                            ours: gateSnap.launcherPage,
                            // A game that is on is our page being well, and its page never signs in here.
                            pageActive: event?.state == .active || gameActive,
                            childBusy: !ready || event?.state == .confirmedJellyfin,
                            turnOpen: gateSnap.activeTurn != nil || gateSnap.restartHoldActive,
                            deciding: await phoneActions.isDeciding,
                            paused: paused,
                            justWoken: justWoken
                        )
                        let recoveryDue = recovery.isDue(look, at: elapsed())
                        await gate.noteLeftOnHome(recovery.leftOnHome)
                        if recovery.shouldRetryFromHome(
                            look, triesSpent: gateSnap.spentAutomaticTries >= TurnLimits.maxAutomaticTries, at: elapsed()
                        ) {
                            await gate.resetAutomaticTries()
                        }
                        let confirmingGame: Bool = if let gameCoordinator {
                            await gameCoordinator.isConfirming
                        } else {
                            false
                        }
                        nextPoll = pollStart + ((confirmingHomeTurn != nil || confirmingPhone || confirmingGame) ? 0.25 : watcher.interval)

                        if watcher.shouldNormalize(screen, at: elapsed(), paused: blocked) {
                            _ = try await reopenHome(
                                .powerOnReopen, from: .bootHome, seen: screen,
                                message: "Vizio Home in power-on state. Reopening it before Hafa TV."
                            )
                        } else if recoveryDue {
                            // Only this child's page counts: any newer revision is a page or a choice.
                            let sent = try await reopenHome(
                                .pageRecovery, from: screen, seen: screen,
                                message: "Hafa TV's page is gone. Opening it again.",
                                stillWanted: { [phoneActions] in
                                    let deciding = await phoneActions.isDeciding
                                    return !deciding && feed.event?.revision == revision
                                }
                            )
                            if !sent { recovery.recordRefused(at: elapsed()) }
                        } else if launch, !recovery.holdsLaunch(deciding: look.deciding) {
                            switch recovery.leftOnHome
                                ? await phoneActions.takeUnlessDeciding(.automaticReturn) : await gate.take(.automaticReturn) {
                            case .refused(.storageUnavailable):
                                reportStorageBlocked(true)
                                try? publish(screen, .storageBlocked, listening: true)
                            case .refused, nil:
                                break
                            case .taken(let handle):
                                let begin = await gate.beginSending(for: handle)
                                if begin == .ready {
                                    let stillAllowed: Bool
                                    do {
                                        stillAllowed = try !runtime.isPaused(runtime.wallNow())
                                    } catch {
                                        _ = await gate.refuse(for: handle, reason: .failed)
                                        throw error
                                    }
                                    if stillAllowed, !feed.failed, revision == feed.event?.revision,
                                       await tv.coordinator.isConnected {
                                        watcher.noteAutomaticLaunchStarted()
                                        if let firstHomePoll { log("First Home poll to launcher request: \(ms(firstHomePoll, elapsed())) ms.") }
                                        firstHomePoll = nil
                                        accepted = nil
                                        opening = elapsed()
                                        pendingAutoTurn = handle
                                        do {
                                            try send(started ? .relaunch : .start, revision)
                                            started = true
                                        } catch {
                                            pendingAutoTurn = nil
                                            opening = nil
                                            _ = await gate.refuse(for: handle, reason: .cancelled)
                                            throw error
                                        }
                                    } else {
                                        _ = await gate.refuse(for: handle, reason: !stillAllowed ? .refused : .cancelled)
                                    }
                                } else if begin == .refused(.storageUnavailable) {
                                    reportStorageBlocked(true)
                                    try? publish(screen, .storageBlocked, listening: true)
                                }
                            }
                        }
                    }
                    // Keep the three-failure grace period for transient read errors.
                    if screen == .unknown, await tv.reader.recovering { nextPoll = pollStart + 2 }
                }
                // Still check coordinator health at least every 100 ms while idle.
                let waiting = opening != nil || feed.event == nil
                await feed.wait(after: handled, for: waiting ? 0.1 : min(0.1, nextPoll - elapsed()), sleep: runtime.sleep)
            }
            await refusePendingAuto(reason: .cancelled)
        } catch {
            await refusePendingAuto(reason: .cancelled)
            throw error
        }
    }

    private func checkDispatch(_ result: LauncherDispatch) throws {
        switch result {
        case .acceptedByTV: log("TV accepted request. Awaiting evidence.")
        case .uncertain: log("Dispatch unconfirmed."); throw HomeError.offline
        case .pairingRejected: throw PairingFailure.pairingRejected
        case .notSent(let reason):
            log("Request not sent.")
            if result.endsSession { throw reason }
        }
    }
}
