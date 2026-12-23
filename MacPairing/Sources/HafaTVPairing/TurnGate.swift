import Foundation

/// Timing and retry bounds for `TurnGate`.
package enum TurnLimits {
    package static let preSendTimeout: Duration = .seconds(8)
    package static let tvAnswerTimeout: Duration = .seconds(8)
    package static let confirmationWindow: Duration = .seconds(10)
    package static let readingFreshness: Duration = .seconds(1)
    package static let saveRetryInterval: Duration = .seconds(5)
    package static let restartHold: Duration = .seconds(10)
    package static let automaticRefusalCooldown: Duration = .seconds(5)
    package static let maxAutomaticTries = 3
    package static let externalTileHold: Duration = .seconds(13)
}

/// Cancellable handle returned by an injected timer scheduler.
package protocol TurnTimerHandle: Sendable {
    func cancel()
}

/// Schedules a single-shot async callback after `Duration`.
package typealias TurnTimerScheduler = @Sendable (Duration, @escaping @Sendable () async -> Void) -> any TurnTimerHandle

/// One serialized write request for `Turn.json`, naming the turn it belongs to.
package struct TurnSaveRequest: Equatable, Sendable {
    package let sequence: UInt64
    package let turnNumber: UInt64
    package let turnID: String?
    package let payload: Data
}

/// Persists one `Turn.json` snapshot. Invoked by `TurnGate`'s single writer, in order.
package typealias TurnSaveFunction = @Sendable (TurnSaveRequest) async throws -> Void

/// Caller-supplied intent when taking a turn. Automatic try counts are assigned by the gate.
package enum TurnRequest: Equatable, Sendable {
    case automaticReturn
    case powerOnReopen
    case tile
    case phone(action: String)
    case gameStart
    case gameEnd
}

/// Persisted sender kind of a turn.
package enum TurnKind: Codable, Equatable, Sendable {
    case automaticReturn(attempt: Int)
    case powerOnReopen
    case tile
    case phone(action: String)
    case gameStart
    case gameEnd
}

/// In-memory step of an active turn.
package enum TurnStep: Equatable, Sendable {
    case taken
    case sending(saved: Bool)
    case sent(answered: Bool)
}

/// Closed outcome recorded on disk for a completed turn.
package enum TurnOutcome: String, Codable, Equatable, Sendable {
    case opened
    case unconfirmed
    case notSent
}

/// Why a turn closed without sending or failed to enter `sending`.
package enum TurnRefusalReason: String, Error, Codable, Equatable, Sendable {
    case refused
    case changed
    case alreadyOpen
    case timedOut
    case cancelled
    case storageUnavailable
    case failed
}

/// Why `TurnGate.take` declined to open a new turn.
package enum TurnGateRefusal: Equatable, Sendable {
    case busy
    case storageUnavailable
    case restartHold
    case automaticCooldown
    case automaticTriesExhausted
}

/// Identifies one granted turn.
package struct TurnHandle: Equatable, Sendable {
    package let id: String
    package let turnNumber: UInt64
    package let kind: TurnKind
}

/// Result of attempting to save `sending` before the last look.
package enum TurnBeginResult: Equatable, Sendable {
    case ready
    case refused(TurnRefusalReason)
}

/// Result of attempting to take a turn.
package enum TurnTakeResult: Equatable, Sendable {
    case taken(TurnHandle)
    case refused(TurnGateRefusal)
}

/// Persisted step of a turn in `Turn.json`. `sent` is memory-only.
package enum PersistedTurnStep: String, Codable, Equatable, Sendable {
    case sending
    case closed
}

/// On-disk record of the current or last turn.
package struct TurnRecord: Codable, Equatable, Sendable {
    package let id: String
    package let turnNumber: UInt64
    package let kind: TurnKind
    package let step: PersistedTurnStep
    package let outcome: TurnOutcome?
    package let reason: TurnRefusalReason?
    package let pauseEnded: Bool
    package let updatedAt: Date
}

/// On-disk record of the current or last phone action and its result.
package struct PhoneActionRecord: Codable, Equatable, Sendable {
    package let id: String
    package let action: String
    package let outcome: TurnOutcome?
    package let reason: TurnRefusalReason?
    package let pauseEnded: Bool
    package let updatedAt: Date
}

/// Complete schema of `Turn.json`.
package struct TurnFile: Codable, Equatable, Sendable {
    package static let currentVersion = 1
    package let version: Int
    package let turn: TurnRecord?
    package let lastPhoneAction: PhoneActionRecord?

    package init(version: Int = Self.currentVersion, turn: TurnRecord?, lastPhoneAction: PhoneActionRecord?) {
        self.version = version
        self.turn = turn
        self.lastPhoneAction = lastPhoneAction
    }

    package func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self)
    }

    package static func decoded(from bytes: Data) -> TurnFile? {
        guard let file = try? JSONDecoder().decode(TurnFile.self, from: bytes),
              file.version == currentVersion else { return nil }
        if let turn = file.turn {
            guard !turn.id.isEmpty, turn.turnNumber > 0 else { return nil }
            switch turn.kind {
            case .automaticReturn(let attempt):
                guard attempt >= 1 else { return nil }
            case .phone(let action):
                guard !action.isEmpty else { return nil }
            default:
                break
            }
            switch turn.step {
            case .sending:
                guard turn.outcome == nil else { return nil }
            case .closed:
                guard turn.outcome != nil else { return nil }
            }
        }
        if let phone = file.lastPhoneAction {
            guard !phone.id.isEmpty, !phone.action.isEmpty else { return nil }
            if phone.outcome == nil {
                guard let turn = file.turn, turn.step == .sending,
                      case .phone(let action) = turn.kind,
                      turn.id == phone.id, action == phone.action else { return nil }
            }
        }
        return file
    }
}

/// Startup state derived purely from the bytes of `Turn.json` on disk.
package struct TurnRecovery: Equatable, Sendable {
    package enum Kind: Equatable, Sendable {
        case missing
        case closed
        case open(TurnRecord)
        case unreadable
    }

    package let kind: Kind
    package let restartHoldUntil: ContinuousClock.Instant?
    package let lastTurn: TurnRecord?
    package let lastPhoneAction: PhoneActionRecord?
    package let spentAutomaticTries: Int
    package let lastTurnNumber: UInt64

    package var needsSave: Bool {
        switch kind {
        case .open, .unreadable: true
        case .missing, .closed: false
        }
    }
}

/// Read-only view of an active turn.
package struct ActiveTurnInfo: Equatable, Sendable {
    package let handle: TurnHandle
    package let step: TurnStep
    package let pauseEnded: Bool
}

/// Read-only view of `TurnGate` state.
package struct TurnGateSnapshot: Equatable, Sendable {
    package let turnCount: UInt64
    package let activeTurn: ActiveTurnInfo?
    package let lastTurn: TurnRecord?
    package let lastPhoneAction: PhoneActionRecord?
    package let storageBlocked: Bool
    package let restartHoldActive: Bool
    package let spentAutomaticTries: Int
    package let recoveryKind: TurnRecovery.Kind
}

private final class TaskTimerHandle: TurnTimerHandle, @unchecked Sendable {
    private let task: Task<Void, Never>

    init(delay: Duration, action: @escaping @Sendable () async -> Void) {
        task = Task {
            do { try await Task.sleep(for: delay) } catch { return }
            guard !Task.isCancelled else { return }
            await action()
        }
    }

    func cancel() { task.cancel() }
}

/// Coordinates at most one TV send turn at a time above any TV connection.
/// Nothing queues; only the gate issues passes and closes turns on its own timers.
package actor TurnGate {
    package nonisolated let gateID = UUID()

    private struct ActiveTurn {
        let handle: TurnHandle
        let takenAt: ContinuousClock.Instant
        let preSendDeadline: ContinuousClock.Instant
        var step: TurnStep
        var pauseEnded: Bool
        var pass: LaunchWindow?
    }

    private struct SendingWaiter {
        let sequence: UInt64
        let turnNumber: UInt64
        let continuation: CheckedContinuation<TurnBeginResult, Never>
    }

    private let now: @Sendable () -> ContinuousClock.Instant
    private let wallNow: @Sendable () -> Date
    private let nextID: @Sendable () -> String
    private let schedule: TurnTimerScheduler
    private let save: TurnSaveFunction

    private var turnNumber: UInt64
    private var active: ActiveTurn?
    private var lastTurn: TurnRecord?
    private var lastPhoneAction: PhoneActionRecord?
    private var spentAutomaticTries: Int
    private var automaticRefusalCooldownUntil: ContinuousClock.Instant?
    private var restartHoldUntil: ContinuousClock.Instant?
    private let recoveryKind: TurnRecovery.Kind
    private var pendingRecoverySave: Bool

    private var storageBlocked = false
    private var nextSaveSequence: UInt64 = 0
    private var activeSave: TurnSaveRequest?
    private var pendingSave: TurnSaveRequest?
    private var saveTask: Task<Void, Never>?
    private var sendingWaiter: SendingWaiter?
    private var flushWaiters: [CheckedContinuation<Void, Never>] = []

    private var timerToken: UInt64 = 0
    private var turnTimer: (any TurnTimerHandle)?
    private var saveRetryToken: UInt64 = 0
    private var saveRetryTimer: (any TurnTimerHandle)?

    package static let defaultScheduler: TurnTimerScheduler = { delay, action in
        TaskTimerHandle(delay: delay, action: action)
    }

    /// Pure startup recovery from the saved `Turn.json` bytes.
    /// Missing, open, closed and unreadable are distinct cases. Nothing is ever sent because of the file.
    package static func recover(
        from bytes: Data?,
        now: ContinuousClock.Instant,
        wallNow: Date = Date()
    ) -> TurnRecovery {
        guard let bytes else {
            return TurnRecovery(
                kind: .missing,
                restartHoldUntil: nil,
                lastTurn: nil,
                lastPhoneAction: nil,
                spentAutomaticTries: 0,
                lastTurnNumber: 0
            )
        }
        guard let file = TurnFile.decoded(from: bytes) else {
            return TurnRecovery(
                kind: .unreadable,
                restartHoldUntil: now + TurnLimits.restartHold,
                lastTurn: nil,
                lastPhoneAction: nil,
                spentAutomaticTries: 0,
                lastTurnNumber: 0
            )
        }
        guard let turn = file.turn, turn.step == .sending else {
            return TurnRecovery(
                kind: .closed,
                restartHoldUntil: nil,
                lastTurn: file.turn,
                lastPhoneAction: file.lastPhoneAction,
                spentAutomaticTries: 0,
                lastTurnNumber: file.turn?.turnNumber ?? 0
            )
        }

        let closedTurn = TurnRecord(
            id: turn.id,
            turnNumber: turn.turnNumber,
            kind: turn.kind,
            step: .closed,
            outcome: .unconfirmed,
            reason: nil,
            pauseEnded: turn.pauseEnded,
            updatedAt: wallNow
        )
        let recoveredPhone: PhoneActionRecord?
        if case .phone(let action) = turn.kind {
            recoveredPhone = PhoneActionRecord(
                id: turn.id,
                action: action,
                outcome: .unconfirmed,
                reason: nil,
                pauseEnded: turn.pauseEnded,
                updatedAt: wallNow
            )
        } else {
            recoveredPhone = file.lastPhoneAction
        }
        let spentTries: Int
        if case .automaticReturn(let attempt) = turn.kind {
            spentTries = attempt
        } else {
            spentTries = 0
        }
        return TurnRecovery(
            kind: .open(turn),
            restartHoldUntil: now + TurnLimits.restartHold,
            lastTurn: closedTurn,
            lastPhoneAction: recoveredPhone,
            spentAutomaticTries: spentTries,
            lastTurnNumber: turn.turnNumber
        )
    }

    package init(
        savedBytes: Data? = nil,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        wallNow: @escaping @Sendable () -> Date = { Date() },
        nextID: @escaping @Sendable () -> String = { UUID().uuidString.lowercased() },
        schedule: @escaping TurnTimerScheduler = TurnGate.defaultScheduler,
        save: @escaping TurnSaveFunction
    ) {
        let recovery = Self.recover(from: savedBytes, now: now(), wallNow: wallNow())
        self.now = now
        self.wallNow = wallNow
        self.nextID = nextID
        self.schedule = schedule
        self.save = save
        self.recoveryKind = recovery.kind
        self.restartHoldUntil = recovery.restartHoldUntil
        self.lastTurn = recovery.lastTurn
        self.lastPhoneAction = recovery.lastPhoneAction
        self.spentAutomaticTries = recovery.spentAutomaticTries
        self.turnNumber = recovery.lastTurnNumber
        self.pendingRecoverySave = recovery.needsSave
    }

    /// Persists recovered `unconfirmed` state when startup found an open or unreadable file.
    package func start() async {
        guard pendingRecoverySave else { return }
        pendingRecoverySave = false
        _ = enqueueCurrentFile(turnNumber: lastTurn?.turnNumber ?? 0, turnID: lastTurn?.id)
        await flushWrites()
    }

    /// Attempts to take the single open turn. Refuses immediately without queueing.
    package func take(_ request: TurnRequest, id: String? = nil) -> TurnTakeResult {
        reconcileClaimIfNeeded()
        if storageBlocked { return .refused(.storageUnavailable) }
        let current = now()
        if let holdUntil = restartHoldUntil, current < holdUntil {
            return .refused(.restartHold)
        }
        if active != nil { return .refused(.busy) }

        let kind: TurnKind
        switch request {
        case .automaticReturn:
            if spentAutomaticTries >= TurnLimits.maxAutomaticTries {
                return .refused(.automaticTriesExhausted)
            }
            if let cooldownUntil = automaticRefusalCooldownUntil, current < cooldownUntil {
                return .refused(.automaticCooldown)
            }
            kind = .automaticReturn(attempt: spentAutomaticTries + 1)
        case .powerOnReopen:
            kind = .powerOnReopen
        case .tile:
            kind = .tile
        case .phone(let action):
            guard !action.isEmpty else { return .refused(.busy) }
            kind = .phone(action: action)
        case .gameStart:
            kind = .gameStart
        case .gameEnd:
            kind = .gameEnd
        }

        let turnID = id ?? nextID()
        guard !turnID.isEmpty else { return .refused(.busy) }
        turnNumber += 1
        let handle = TurnHandle(id: turnID, turnNumber: turnNumber, kind: kind)
        let deadline = current + TurnLimits.preSendTimeout
        active = ActiveTurn(
            handle: handle,
            takenAt: current,
            preSendDeadline: deadline,
            step: .taken,
            pauseEnded: false,
            pass: nil
        )
        if case .phone(let action) = kind {
            lastPhoneAction = PhoneActionRecord(
                id: turnID,
                action: action,
                outcome: nil,
                reason: nil,
                pauseEnded: false,
                updatedAt: wallNow()
            )
        }
        armTurnTimer(delay: TurnLimits.preSendTimeout) { [weak self] token in
            await self?.handlePreSendTimeout(token: token)
        }
        return .taken(handle)
    }

    /// Marks that a pause was ended under this turn before the last look.
    @discardableResult
    package func markPauseEnded(for handle: TurnHandle) -> Bool {
        reconcileClaimIfNeeded()
        guard var current = active, current.handle == handle else { return false }
        switch current.step {
        case .taken, .sending:
            current.pauseEnded = true
            active = current
            if case .phone(let action) = handle.kind {
                lastPhoneAction = PhoneActionRecord(
                    id: handle.id,
                    action: action,
                    outcome: nil,
                    reason: nil,
                    pauseEnded: true,
                    updatedAt: wallNow()
                )
            }
            return true
        case .sent:
            return false
        }
    }

    /// Transitions `taken` -> `sending` and waits for `Turn.json` to be saved before the last look.
    /// If saving fails or the 8 s pre-send timer expires first, the turn closes `notSent`.
    package func beginSending(for handle: TurnHandle) async -> TurnBeginResult {
        reconcileClaimIfNeeded()
        guard var current = active, current.handle == handle, current.step == .taken else {
            return .refused(.refused)
        }
        if storageBlocked {
            closeActive(outcome: .notSent, reason: .storageUnavailable, persist: false)
            return .refused(.storageUnavailable)
        }
        if now() >= current.preSendDeadline {
            closeActive(outcome: .notSent, reason: .timedOut)
            return .refused(.timedOut)
        }

        current.step = .sending(saved: false)
        active = current

        let saveOutcome: TurnBeginResult = await withCheckedContinuation { continuation in
            let seq = enqueueCurrentFile(turnNumber: handle.turnNumber, turnID: handle.id)
            sendingWaiter = SendingWaiter(sequence: seq, turnNumber: handle.turnNumber, continuation: continuation)
        }

        reconcileClaimIfNeeded()
        switch saveOutcome {
        case .refused(let reason):
            return .refused(reason)
        case .ready:
            guard var updated = active, updated.handle == handle, updated.step == .sending(saved: false) else {
                return .refused(.timedOut)
            }
            if storageBlocked {
                closeActive(outcome: .notSent, reason: .storageUnavailable, persist: false)
                return .refused(.storageUnavailable)
            }
            if now() >= updated.preSendDeadline {
                closeActive(outcome: .notSent, reason: .timedOut)
                return .refused(.timedOut)
            }
            updated.step = .sending(saved: true)
            active = updated
            return .ready
        }
    }

    /// Issues the single one-use `LaunchWindow` after `sending` is saved and the last look completed.
    /// Not claimable later than 1 s after `readingArrivedAt`, nor past the turn's 8 s pre-send limit.
    package func issuePass(for handle: TurnHandle, readingArrivedAt: ContinuousClock.Instant) -> LaunchWindow? {
        reconcileClaimIfNeeded()
        guard var current = active, current.handle == handle,
              current.step == .sending(saved: true),
              current.pass == nil,
              !storageBlocked else {
            return nil
        }
        let currentTime = now()
        guard readingArrivedAt <= currentTime else { return nil }
        let readingDeadline = readingArrivedAt + TurnLimits.readingFreshness
        let effectiveDeadline = min(readingDeadline, current.preSendDeadline)
        guard currentTime < effectiveDeadline else { return nil }

        let binding = TurnPassBinding(gateID: gateID, turnNumber: handle.turnNumber, turnID: handle.id)
        let pass = LaunchWindow(
            binding: binding,
            readingArrivedAt: readingArrivedAt,
            turnDeadline: current.preSendDeadline,
            now: now
        ) { [weak self] claimedAt in
            Task { await self?.notePassClaimed(turnNumber: handle.turnNumber, claimedAt: claimedAt) }
        }
        current.pass = pass
        active = current
        return pass
    }

    /// Records an external page move (such as a tile that navigates in the TV browser without a Swift PUT).
    /// Requires `sending` to be saved and no pass to have been issued.
    @discardableResult
    package func markExternalSend(
        for handle: TurnHandle,
        confirmationWindow: Duration = TurnLimits.externalTileHold
    ) -> Bool {
        reconcileClaimIfNeeded()
        guard var current = active, current.handle == handle,
              current.step == .sending(saved: true),
              current.pass == nil,
              !storageBlocked,
              now() < current.preSendDeadline else {
            return false
        }
        countAutomaticTryIfNeeded(current.handle.kind)
        current.step = .sent(answered: true)
        active = current
        armTurnTimer(delay: confirmationWindow) { [weak self] token in
            await self?.handleConfirmationTimeout(token: token)
        }
        return true
    }

    /// Marks that the TV answered (or the transport finished after claiming the pass),
    /// starting the 10 s confirmation window.
    @discardableResult
    package func tvAnswered(for handle: TurnHandle) -> Bool {
        reconcileClaimIfNeeded()
        guard var current = active, current.handle == handle else { return false }
        switch current.step {
        case .sent(answered: true):
            return true
        case .sent(answered: false):
            current.step = .sent(answered: true)
            active = current
            armTurnTimer(delay: TurnLimits.confirmationWindow) { [weak self] token in
                await self?.handleConfirmationTimeout(token: token)
            }
            return true
        case .taken, .sending:
            return false
        }
    }

    /// Closes a `sent` turn as `opened` once fresh proof appears.
    @discardableResult
    package func confirmOpened(for handle: TurnHandle) -> Bool {
        reconcileClaimIfNeeded()
        guard let current = active, current.handle == handle, case .sent = current.step else {
            return false
        }
        closeActive(outcome: .opened, reason: nil)
        return true
    }

    /// Refuses or cancels a turn before send. If a pass was already claimed, cancelling came too late:
    /// the turn becomes `sent` and this method returns `false`.
    @discardableResult
    package func refuse(for handle: TurnHandle, reason: TurnRefusalReason = .refused) -> Bool {
        reconcileClaimIfNeeded()
        guard let current = active, current.handle == handle else { return false }
        switch current.step {
        case .sent:
            return false
        case .taken, .sending:
            if let pass = current.pass {
                if !pass.cancelBeforeSend() {
                    transitionToSent(claimedAt: pass.claimTimestamp ?? now())
                    return false
                }
            }
            closeActive(outcome: .notSent, reason: reason)
            return true
        }
    }

    /// Restores the automatic return's three-try budget (when screen/power changes or a person asks).
    package func resetAutomaticTries() {
        spentAutomaticTries = 0
        automaticRefusalCooldownUntil = nil
    }

    /// Returns the recorded current or last phone action if its ID matches.
    package func phoneAction(for id: String) -> PhoneActionRecord? {
        reconcileClaimIfNeeded()
        guard let action = lastPhoneAction, action.id == id else { return nil }
        return action
    }

    /// Current read-only snapshot of gate state.
    package func snapshot() -> TurnGateSnapshot {
        reconcileClaimIfNeeded()
        let current = now()
        let holdActive = restartHoldUntil.map { current < $0 } ?? false
        let activeInfo = active.map { ActiveTurnInfo(handle: $0.handle, step: $0.step, pauseEnded: $0.pauseEnded) }
        return TurnGateSnapshot(
            turnCount: turnNumber,
            activeTurn: activeInfo,
            lastTurn: lastTurn,
            lastPhoneAction: lastPhoneAction,
            storageBlocked: storageBlocked,
            restartHoldActive: holdActive,
            spentAutomaticTries: spentAutomaticTries,
            recoveryKind: recoveryKind
        )
    }

    /// Validates that a `LaunchWindow` was issued by this gate for its active saved `sending` turn.
    func accepts(_ window: LaunchWindow) -> Bool {
        reconcileClaimIfNeeded()
        guard let binding = window.binding, binding.gateID == gateID else { return false }
        guard let current = active,
              current.handle.turnNumber == binding.turnNumber,
              current.handle.id == binding.turnID,
              current.step == .sending(saved: true),
              current.pass === window,
              window.isUsableForBinding,
              !storageBlocked,
              now() < current.preSendDeadline else {
            return false
        }
        return true
    }

    /// Waits until all queued writes on the single writer have completed (or failed).
    package func flushWrites() async {
        guard activeSave != nil || pendingSave != nil else { return }
        await withCheckedContinuation { flushWaiters.append($0) }
    }

    /// Cancels active timers and unblocks any pending `beginSending` waiter.
    package func shutdown() {
        cancelTurnTimer()
        cancelSaveRetryTimer()
        saveTask?.cancel()
        saveTask = nil
        if let waiter = sendingWaiter {
            sendingWaiter = nil
            waiter.continuation.resume(returning: .refused(.cancelled))
        }
        releaseFlushWaiters()
    }

    // MARK: - Claim & Timer Transitions

    private func notePassClaimed(turnNumber number: UInt64, claimedAt: ContinuousClock.Instant) {
        guard let current = active, current.handle.turnNumber == number else { return }
        guard case .sending = current.step else { return }
        transitionToSent(claimedAt: claimedAt)
    }

    private func reconcileClaimIfNeeded() {
        guard let current = active, case .sending = current.step,
              let pass = current.pass, pass.wasClaimed else { return }
        transitionToSent(claimedAt: pass.claimTimestamp ?? now())
    }

    private func transitionToSent(claimedAt: ContinuousClock.Instant) {
        guard var current = active, case .sending = current.step else { return }
        countAutomaticTryIfNeeded(current.handle.kind)
        let answerDeadline = claimedAt + TurnLimits.tvAnswerTimeout
        let currentTime = now()
        if currentTime >= answerDeadline {
            current.step = .sent(answered: true)
            active = current
            let confirmDeadline = answerDeadline + TurnLimits.confirmationWindow
            let remaining = currentTime.duration(to: confirmDeadline)
            if remaining <= .zero {
                closeActive(outcome: .unconfirmed, reason: nil)
            } else {
                armTurnTimer(delay: remaining) { [weak self] token in
                    await self?.handleConfirmationTimeout(token: token)
                }
            }
        } else {
            current.step = .sent(answered: false)
            active = current
            let remaining = currentTime.duration(to: answerDeadline)
            armTurnTimer(delay: remaining) { [weak self] token in
                await self?.handleTVAnswerTimeout(token: token)
            }
        }
    }

    private func countAutomaticTryIfNeeded(_ kind: TurnKind) {
        if case .automaticReturn(let attempt) = kind {
            spentAutomaticTries = max(spentAutomaticTries, attempt)
        }
    }

    private func handlePreSendTimeout(token: UInt64) {
        guard token == timerToken else { return }
        reconcileClaimIfNeeded()
        guard let current = active else { return }
        switch current.step {
        case .sent:
            return
        case .taken, .sending:
            if let pass = current.pass, !pass.cancelBeforeSend() {
                transitionToSent(claimedAt: pass.claimTimestamp ?? now())
                return
            }
            closeActive(outcome: .notSent, reason: .timedOut)
        }
    }

    private func handleTVAnswerTimeout(token: UInt64) {
        guard token == timerToken else { return }
        guard var current = active, current.step == .sent(answered: false) else { return }
        current.step = .sent(answered: true)
        active = current
        armTurnTimer(delay: TurnLimits.confirmationWindow) { [weak self] nextToken in
            await self?.handleConfirmationTimeout(token: nextToken)
        }
    }

    private func handleConfirmationTimeout(token: UInt64) {
        guard token == timerToken else { return }
        guard let current = active, case .sent = current.step else { return }
        closeActive(outcome: .unconfirmed, reason: nil)
    }

    private func closeActive(outcome: TurnOutcome, reason: TurnRefusalReason?, persist: Bool = true) {
        guard let current = active else { return }
        cancelTurnTimer()
        active = nil

        if let waiter = sendingWaiter, waiter.turnNumber == current.handle.turnNumber {
            sendingWaiter = nil
            waiter.continuation.resume(returning: .refused(reason ?? .refused))
        }

        if outcome == .notSent, case .automaticReturn = current.handle.kind {
            automaticRefusalCooldownUntil = now() + TurnLimits.automaticRefusalCooldown
        }

        let timestamp = wallNow()
        let savedReason = outcome == .notSent ? reason : nil
        let record = TurnRecord(
            id: current.handle.id,
            turnNumber: current.handle.turnNumber,
            kind: current.handle.kind,
            step: .closed,
            outcome: outcome,
            reason: savedReason,
            pauseEnded: current.pauseEnded,
            updatedAt: timestamp
        )
        lastTurn = record

        if case .phone(let action) = current.handle.kind {
            lastPhoneAction = PhoneActionRecord(
                id: current.handle.id,
                action: action,
                outcome: outcome,
                reason: savedReason,
                pauseEnded: current.pauseEnded,
                updatedAt: timestamp
            )
        }

        if persist {
            _ = enqueueCurrentFile(turnNumber: current.handle.turnNumber, turnID: current.handle.id)
        }
    }

    // MARK: - Timers

    private func armTurnTimer(delay: Duration, action: @escaping @Sendable (UInt64) async -> Void) {
        cancelTurnTimer()
        timerToken += 1
        let token = timerToken
        turnTimer = schedule(delay) { await action(token) }
    }

    private func cancelTurnTimer() {
        timerToken += 1
        turnTimer?.cancel()
        turnTimer = nil
    }

    private func armSaveRetryTimer() {
        guard saveRetryTimer == nil else { return }
        saveRetryToken += 1
        let token = saveRetryToken
        saveRetryTimer = schedule(TurnLimits.saveRetryInterval) { [weak self] in
            await self?.handleSaveRetry(token: token)
        }
    }

    private func cancelSaveRetryTimer() {
        saveRetryToken += 1
        saveRetryTimer?.cancel()
        saveRetryTimer = nil
    }

    private func handleSaveRetry(token: UInt64) {
        guard token == saveRetryToken else { return }
        saveRetryTimer = nil
        guard storageBlocked else { return }
        if activeSave != nil {
            armSaveRetryTimer()
            return
        }
        let targetTurn = active?.handle.turnNumber ?? lastTurn?.turnNumber ?? 0
        let targetID = active?.handle.id ?? lastTurn?.id
        _ = enqueueCurrentFile(turnNumber: targetTurn, turnID: targetID)
    }

    // MARK: - Single Serialized Writer

    private func currentTurnFile() -> TurnFile {
        let persistedTurn: TurnRecord?
        if let current = active, case .sending = current.step {
            persistedTurn = TurnRecord(
                id: current.handle.id,
                turnNumber: current.handle.turnNumber,
                kind: current.handle.kind,
                step: .sending,
                outcome: nil,
                reason: nil,
                pauseEnded: current.pauseEnded,
                updatedAt: wallNow()
            )
        } else {
            persistedTurn = lastTurn
        }
        return TurnFile(turn: persistedTurn, lastPhoneAction: lastPhoneAction)
    }

    private func enqueueCurrentFile(turnNumber number: UInt64, turnID: String?) -> UInt64 {
        let payload = (try? currentTurnFile().encoded()) ?? Data()
        nextSaveSequence += 1
        let request = TurnSaveRequest(
            sequence: nextSaveSequence,
            turnNumber: number,
            turnID: turnID,
            payload: payload
        )
        // Only the latest snapshot can still be relevant; an older queued turn never overwrites a newer one.
        pendingSave = request
        if activeSave == nil {
            startNextSave()
        }
        return request.sequence
    }

    private func startNextSave() {
        guard activeSave == nil, let next = pendingSave else {
            if activeSave == nil && pendingSave == nil {
                releaseFlushWaiters()
            }
            return
        }
        pendingSave = nil
        activeSave = next
        let writer = save
        saveTask = Task { [weak self] in
            let outcome: Result<Void, Error>
            do {
                try await writer(next)
                outcome = .success(())
            } catch {
                outcome = .failure(error)
            }
            await self?.finishSave(next, outcome: outcome)
        }
    }

    private func finishSave(_ request: TurnSaveRequest, outcome: Result<Void, Error>) {
        guard activeSave?.sequence == request.sequence else { return }
        activeSave = nil
        saveTask = nil

        switch outcome {
        case .success:
            if let waiter = sendingWaiter,
               waiter.sequence == request.sequence,
               waiter.turnNumber == request.turnNumber {
                sendingWaiter = nil
                waiter.continuation.resume(returning: .ready)
            }
            if pendingSave != nil {
                startNextSave()
            } else {
                if storageBlocked {
                    storageBlocked = false
                    cancelSaveRetryTimer()
                }
                releaseFlushWaiters()
            }

        case .failure:
            storageBlocked = true
            pendingSave = nil
            if let current = active {
                switch current.step {
                case .taken, .sending(saved: false):
                    closeActive(outcome: .notSent, reason: .storageUnavailable, persist: false)
                case .sending(saved: true), .sent:
                    break
                }
            }
            if let waiter = sendingWaiter {
                sendingWaiter = nil
                waiter.continuation.resume(returning: .refused(.storageUnavailable))
            }
            armSaveRetryTimer()
            releaseFlushWaiters()
        }
    }

    private func releaseFlushWaiters() {
        guard !flushWaiters.isEmpty else { return }
        let waiters = flushWaiters
        flushWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }
}
