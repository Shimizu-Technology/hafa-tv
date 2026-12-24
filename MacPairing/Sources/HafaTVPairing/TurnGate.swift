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

/// Loads saved `Turn.json` bytes at startup. Returning `nil` means missing; throwing means unreadable.
package typealias TurnLoadFunction = @Sendable () throws -> Data?

/// Caller-supplied intent when taking a turn. Automatic try counts are assigned by the gate.
package enum TurnRequest: Equatable, Sendable {
    case automaticReturn, powerOnReopen, pageRecovery, tile, phone(action: String), gameStart, gameEnd
}

/// Persisted sender kind of a turn.
package enum TurnKind: Codable, Equatable, Sendable {
    case automaticReturn(attempt: Int), powerOnReopen, pageRecovery, tile, phone(action: String), gameStart, gameEnd
}

/// In-memory step of an active turn.
package enum TurnStep: Equatable, Sendable {
    case taken, sending(saved: Bool), sent(answered: Bool)
}

/// Closed outcome recorded on disk for a completed turn.
package enum TurnOutcome: String, Codable, Equatable, Sendable {
    case opened, unconfirmed, notSent
}

/// Why a turn closed without sending or failed to enter `sending`.
package enum TurnRefusalReason: String, Error, Codable, Equatable, Sendable {
    case refused, changed, alreadyOpen, alreadyHome, timedOut, cancelled, storageUnavailable, failed
}

/// Why `TurnGate.take` declined to open a new turn.
package enum TurnGateRefusal: Equatable, Sendable {
    case busy, storageUnavailable, restartHold, automaticCooldown, automaticTriesExhausted, powerOnReopenBlocked, duplicateID
}

/// Identifies one granted turn.
package struct TurnHandle: Equatable, Sendable {
    package let id: String
    package let turnNumber: UInt64
    package let kind: TurnKind
}

/// Result of attempting to save `sending` before the last look.
package enum TurnBeginResult: Equatable, Sendable {
    case ready, refused(TurnRefusalReason)
}

/// Result of attempting to take a turn.
package enum TurnTakeResult: Equatable, Sendable {
    case taken(TurnHandle), refused(TurnGateRefusal)
}

/// Persisted step of a turn in `Turn.json`. `sent` is memory-only.
package enum PersistedTurnStep: String, Codable, Equatable, Sendable {
    case sending, closed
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
    /// Whether a launcher address on the TV is our own page. Jellyfin is opened from our page and can
    /// still read as the launcher address, so the address alone never proves whose page it is.
    /// Files from before this field have none.
    package let launcherPage: Bool?
    /// Whether the TV is on Vizio Home because we opened it, for a lost page or after a game, and nobody used it since.
    package let leftOnHome: Bool?

    package init(
        version: Int = Self.currentVersion,
        turn: TurnRecord?,
        lastPhoneAction: PhoneActionRecord?,
        launcherPage: Bool? = nil,
        leftOnHome: Bool? = nil
    ) {
        self.version = version
        self.turn = turn
        self.lastPhoneAction = lastPhoneAction
        self.launcherPage = launcherPage
        self.leftOnHome = leftOnHome
    }

    /// Whose page a launcher address is after a restart. An open tile turn may have released Jellyfin;
    /// an open automatic return may have loaded our page, and it starts only from the TV's Home.
    package var recoveredLauncherPage: Bool {
        if let turn, turn.step == .sending {
            switch turn.kind {
            case .automaticReturn: return true
            case .tile: return false
            default: break
            }
        }
        if let launcherPage { return launcherPage }
        if let turn, case .automaticReturn = turn.kind { return turn.outcome != .notSent }
        return false
    }

    /// Whose Vizio Home is on the TV after a restart. An open recovery, or the end of a game, was saved as
    /// ours before it could open one. If it now says otherwise, somebody has used the TV since.
    package var recoveredLeftOnHome: Bool {
        if let leftOnHome { return leftOnHome }
        if let turn, turn.step == .sending { return TurnGate.opensOurHome(turn.kind) }
        return false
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
            guard !turn.id.isEmpty, turn.turnNumber > 0, turn.turnNumber < UInt64.max else { return nil }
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
    package let powerOnReopenBlocked: Bool
    package let lastTurnNumber: UInt64
    package let launcherPage: Bool
    package let leftOnHome: Bool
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
    package let lastPhoneActionMonotonic: ContinuousClock.Instant?
    package let storageBlocked: Bool
    package let restartHoldActive: Bool
    package let spentAutomaticTries: Int
    package let automaticResetCount: UInt64
    package let powerOnReopenBlocked: Bool
    package let recoveryKind: TurnRecovery.Kind
    package let launcherPage: Bool
    package let leftOnHome: Bool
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
    private struct ActiveTurn {
        let handle: TurnHandle
        let preSendDeadline: ContinuousClock.Instant
        var step: TurnStep
        var sendingSavedAt: ContinuousClock.Instant?
        var sentAt: ContinuousClock.Instant?
        var isExternalSend: Bool
        var pauseEnded: Bool
        var pass: LaunchWindow?
        /// Whose page the launcher address was before this turn could open another one.
        var launcherPageBefore: Bool
        var leftOnHomeBefore: Bool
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
    /// One press of the remote on its way. No turn starts meanwhile.
    private var keyPass: LaunchWindow?
    /// The tile's or game's turn that waits in `beginSending` until the key before it is done.
    private var keyWaiter: CheckedContinuation<Void, Never>?
    private var lastTurn: TurnRecord?
    private var lastPhoneAction: PhoneActionRecord?
    private var lastPhoneActionMonotonic: ContinuousClock.Instant?
    private var spentAutomaticTries: Int
    private var automaticResetCount: UInt64 = 0
    private var powerOnReopenBlocked: Bool
    private var launcherPage: Bool
    private var leftOnHome: Bool
    private var automaticRefusalCooldownUntil: ContinuousClock.Instant?
    private var restartHoldUntil: ContinuousClock.Instant?
    private let recoveryKind: TurnRecovery.Kind
    private var shutDown = false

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
    private var onTurnTaken: (@Sendable (UInt64, ContinuousClock.Instant) -> Void)?
    private var onTurnSent: (@Sendable (TurnHandle) -> Void)?
    private var onTurnClosed: (@Sendable (TurnRecord) -> Void)?

    package static let defaultScheduler: TurnTimerScheduler = { delay, action in
        TaskTimerHandle(delay: delay, action: action)
    }

    private static func unreadableRecovery(now: ContinuousClock.Instant) -> TurnRecovery {
        TurnRecovery(
            kind: .unreadable, restartHoldUntil: now + TurnLimits.restartHold,
            lastTurn: nil, lastPhoneAction: nil,
            spentAutomaticTries: 0, powerOnReopenBlocked: false, lastTurnNumber: 0, launcherPage: false, leftOnHome: false
        )
    }

    /// Pure startup recovery from a throwing `Turn.json` loader.
    /// `nil` means missing; throwing or invalid content means unreadable (10 s hold).
    /// Nothing is ever sent because of the file, and an open file stays untouched until the next turn saves `sending`.
    package static func recover(
        from load: () throws -> Data?,
        now: ContinuousClock.Instant,
        wallNow: Date = Date()
    ) -> TurnRecovery {
        let bytes: Data?
        do { bytes = try load() } catch { return unreadableRecovery(now: now) }
        guard let bytes else {
            return TurnRecovery(
                kind: .missing, restartHoldUntil: nil, lastTurn: nil, lastPhoneAction: nil,
                spentAutomaticTries: 0, powerOnReopenBlocked: false, lastTurnNumber: 0, launcherPage: false, leftOnHome: false
            )
        }
        guard let file = TurnFile.decoded(from: bytes) else { return unreadableRecovery(now: now) }
        guard let turn = file.turn, turn.step == .sending else {
            return TurnRecovery(
                kind: .closed, restartHoldUntil: nil, lastTurn: file.turn, lastPhoneAction: file.lastPhoneAction,
                spentAutomaticTries: 0, powerOnReopenBlocked: false, lastTurnNumber: file.turn?.turnNumber ?? 0,
                launcherPage: file.recoveredLauncherPage, leftOnHome: file.recoveredLeftOnHome
            )
        }

        let closedTurn = TurnRecord(
            id: turn.id, turnNumber: turn.turnNumber, kind: turn.kind, step: .closed,
            outcome: .unconfirmed, reason: nil, pauseEnded: turn.pauseEnded, updatedAt: turn.updatedAt
        )
        let recoveredPhone: PhoneActionRecord?
        if case .phone(let action) = turn.kind {
            recoveredPhone = PhoneActionRecord(
                id: turn.id, action: action, outcome: .unconfirmed,
                reason: nil, pauseEnded: turn.pauseEnded, updatedAt: turn.updatedAt
            )
        } else {
            recoveredPhone = file.lastPhoneAction
        }
        let spentTries: Int
        if case .automaticReturn(let attempt) = turn.kind { spentTries = attempt } else { spentTries = 0 }
        return TurnRecovery(
            kind: .open(turn), restartHoldUntil: now + TurnLimits.restartHold,
            lastTurn: closedTurn, lastPhoneAction: recoveredPhone,
            spentAutomaticTries: spentTries, powerOnReopenBlocked: turn.kind == .powerOnReopen,
            lastTurnNumber: turn.turnNumber, launcherPage: file.recoveredLauncherPage,
            leftOnHome: file.recoveredLeftOnHome
        )
    }

    package init(
        load: TurnLoadFunction = { nil },
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        wallNow: @escaping @Sendable () -> Date = { Date() },
        nextID: @escaping @Sendable () -> String = { UUID().uuidString.lowercased() },
        schedule: @escaping TurnTimerScheduler = TurnGate.defaultScheduler,
        save: @escaping TurnSaveFunction
    ) {
        let recovery = Self.recover(from: load, now: now(), wallNow: wallNow())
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
        self.powerOnReopenBlocked = recovery.powerOnReopenBlocked
        self.turnNumber = recovery.lastTurnNumber
        self.launcherPage = recovery.launcherPage
        self.leftOnHome = recovery.leftOnHome
    }

    /// Attempts to take the single open turn. Refuses immediately without queueing.
    package func take(_ request: TurnRequest, id: String? = nil) -> TurnTakeResult {
        reconcileClaimIfNeeded()
        if shutDown { return .refused(.busy) }
        if storageBlocked { return .refused(.storageUnavailable) }
        let current = now()
        if let holdUntil = restartHoldUntil, current < holdUntil {
            return .refused(.restartHold)
        }
        // OK on a phone opens a tile, and our page asks for its turn while the TV still owes the answer
        // to that OK. A page that is refused is lost, so its turn starts and `beginSending` waits.
        // OK on the Games button is the same: refused, that press would do nothing.
        if active != nil || (keyPass != nil && request != .tile && request != .gameStart) { return .refused(.busy) }
        guard turnNumber < UInt64.max else { return .refused(.storageUnavailable) }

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
            if powerOnReopenBlocked {
                return .refused(.powerOnReopenBlocked)
            }
            kind = .powerOnReopen
        case .pageRecovery:
            kind = .pageRecovery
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
        if let lastPhoneID = lastPhoneAction?.id, turnID == lastPhoneID {
            return .refused(.duplicateID)
        }
        turnNumber += 1
        let handle = TurnHandle(id: turnID, turnNumber: turnNumber, kind: kind)
        let deadline = current + TurnLimits.preSendTimeout
        active = ActiveTurn(
            handle: handle,
            preSendDeadline: deadline,
            step: .taken,
            sendingSavedAt: nil,
            sentAt: nil,
            isExternalSend: false,
            pauseEnded: false,
            pass: nil,
            launcherPageBefore: launcherPage,
            leftOnHomeBefore: leftOnHome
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
            lastPhoneActionMonotonic = current
        }
        armTurnTimer(delay: TurnLimits.preSendTimeout) { [weak self] token in
            await self?.handlePreSendTimeout(token: token)
        }
        onTurnTaken?(turnNumber, current)
        return .taken(handle)
    }

    /// Lets one key press of the remote go out within a second, or `nil` when something else is being sent.
    /// A key opens no turn, so there is nothing to confirm afterwards. `alongsideSent` also allows it while
    /// a turn is only waiting to see its result on the screen. Always pair it with `finishKey`.
    package func takeKey(alongsideSent: Bool) -> LaunchWindow? {
        reconcileClaimIfNeeded()
        let current = now()
        if let holdUntil = restartHoldUntil, current < holdUntil { return nil }
        guard !shutDown, keyPass == nil,
              active == nil || (alongsideSent && active?.step == .sent(answered: true)) else { return nil }
        let pass = LaunchWindow(readingArrivedAt: current, turnDeadline: current + TurnLimits.readingFreshness, now: now)
        keyPass = pass
        return pass
    }

    package func finishKey(_ pass: LaunchWindow) {
        guard keyPass === pass else { return }
        keyPass = nil
        releaseKeyWaiter()
    }

    private func releaseKeyWaiter() {
        keyWaiter?.resume()
        keyWaiter = nil
    }

    /// Registers an observer invoked synchronously whenever any turn is taken.
    package func setOnTurnTaken(_ observer: (@Sendable (UInt64, ContinuousClock.Instant) -> Void)?) {
        onTurnTaken = observer
    }

    /// Registers an observer invoked synchronously whenever any turn enters `sent`.
    package func setOnTurnSent(_ observer: (@Sendable (TurnHandle) -> Void)?) {
        onTurnSent = observer
    }

    /// Registers an observer invoked synchronously whenever any turn closes.
    package func setOnTurnClosed(_ observer: (@Sendable (TurnRecord) -> Void)?) {
        onTurnClosed = observer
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
                lastPhoneActionMonotonic = now()
            }
            return true
        case .sent:
            return false
        }
    }

    /// Transitions `taken` -> `sending` and waits for `Turn.json` to be saved before the last look.
    /// If saving fails or the 8 s pre-send timer expires first, the turn closes `notSent`.
    /// A key that is still out goes first, so the look and the send that follow are alone.
    package func beginSending(for handle: TurnHandle) async -> TurnBeginResult {
        reconcileClaimIfNeeded()
        if keyPass != nil, active?.handle == handle, active?.step == .taken, keyWaiter == nil {
            await withCheckedContinuation { keyWaiter = $0 }
            reconcileClaimIfNeeded()
        }
        guard var current = active, current.handle == handle, current.step == .taken else {
            return .refused(.refused)
        }
        if now() >= current.preSendDeadline {
            closeActive(outcome: .notSent, reason: .timedOut)
            return .refused(.timedOut)
        }

        current.step = .sending(saved: false)
        current.launcherPageBefore = launcherPage
        current.leftOnHomeBefore = leftOnHome
        active = current
        // Saved with `sending`, so before a tile can release Jellyfin.
        if Self.leavesLauncherPage(handle.kind) { launcherPage = false }
        // Also before Vizio Home can open, so a service that ends right after it still leaves word whose it is.
        if Self.opensOurHome(handle.kind) { leftOnHome = true }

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
            let currentTime = now()
            if currentTime >= updated.preSendDeadline {
                closeActive(outcome: .notSent, reason: .timedOut)
                return .refused(.timedOut)
            }
            updated.step = .sending(saved: true)
            updated.sendingSavedAt = currentTime
            active = updated
            return .ready
        }
    }

    /// Issues the single one-use `LaunchWindow` after `sending` is saved and the last look completed.
    /// Requires the reading to have arrived at or after `sending` was saved, and not in the future.
    /// Not claimable later than 1 s after `readingArrivedAt`, nor past the turn's 8 s pre-send limit
    /// or an optional caller-supplied deadline (such as a phone ticket's 15 s window).
    package func issuePass(
        for handle: TurnHandle,
        readingArrivedAt: ContinuousClock.Instant,
        deadline: ContinuousClock.Instant? = nil
    ) -> LaunchWindow? {
        reconcileClaimIfNeeded()
        guard var current = active, current.handle == handle,
              current.step == .sending(saved: true),
              let savedAt = current.sendingSavedAt,
              current.pass == nil,
              !storageBlocked else {
            return nil
        }
        let currentTime = now()
        guard readingArrivedAt >= savedAt, readingArrivedAt <= currentTime else { return nil }
        let turnCap = deadline.map { min(current.preSendDeadline, $0) } ?? current.preSendDeadline
        let readingDeadline = readingArrivedAt + TurnLimits.readingFreshness
        let effectiveDeadline = min(readingDeadline, turnCap)
        guard currentTime < effectiveDeadline else { return nil }

        let pass = LaunchWindow(
            readingArrivedAt: readingArrivedAt,
            turnDeadline: turnCap,
            now: now
        )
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
        let currentTime = now()
        guard confirmationWindow > .zero,
              var current = active, current.handle == handle,
              current.step == .sending(saved: true),
              current.pass == nil,
              !storageBlocked,
              currentTime < current.preSendDeadline else {
            return false
        }
        countAutomaticTryIfNeeded(current.handle.kind)
        current.step = .sent(answered: true)
        current.sentAt = currentTime
        current.isExternalSend = true
        active = current
        onTurnSent?(current.handle)
        armTurnTimer(delay: confirmationWindow) { [weak self] token in
            await self?.handleConfirmationTimeout(token: token)
        }
        return true
    }

    /// Closes an external send turn as `notSent` immediately when the page move never happened.
    /// Returns `false` for any non-external or non-`sent` turn.
    @discardableResult
    package func externalNotReleased(for handle: TurnHandle, reason: TurnRefusalReason = .refused) -> Bool {
        reconcileClaimIfNeeded()
        guard let current = active, current.handle == handle,
              case .sent = current.step,
              current.isExternalSend else {
            return false
        }
        closeActive(outcome: .notSent, reason: reason)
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

    /// Closes a `sent` turn as `opened` once fresh proof arrives strictly after the send.
    @discardableResult
    package func confirmOpened(for handle: TurnHandle, proofArrivedAt: ContinuousClock.Instant) -> Bool {
        reconcileClaimIfNeeded()
        guard let current = active, current.handle == handle,
              case .sent = current.step,
              let sentAt = current.sentAt,
              proofArrivedAt > sentAt,
              proofArrivedAt <= now() else {
            return false
        }
        closeActive(outcome: .opened, reason: nil)
        return true
    }

    /// Refuses or cancels a turn before send. If a pass was already claimed, cancelling came too late:
    /// the turn becomes `sent` and this method returns `false`.
    /// `beforeHanding` says that a tile's reading never reached the page, so the page can't have
    /// opened Jellyfin with it. Without it, a tile that began sending counts as left.
    @discardableResult
    package func refuse(
        for handle: TurnHandle, reason: TurnRefusalReason = .refused, beforeHanding: Bool = false
    ) -> Bool {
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
            closeActive(outcome: .notSent, reason: reason, beforeHanding: beforeHanding)
            return true
        }
    }

    /// Restores the automatic return's three-try budget and clears any recovered power-on reopen hold
    /// (when screen/power changes or a person asks). An already-sent automatic try stays counted (`1`).
    package func resetAutomaticTries() {
        reconcileClaimIfNeeded()
        if let current = active, case .automaticReturn = current.handle.kind, case .sent = current.step {
            spentAutomaticTries = 1
        } else {
            spentAutomaticTries = 0
        }
        automaticRefusalCooldownUntil = nil
        powerOnReopenBlocked = false
        automaticResetCount &+= 1
    }

    /// Keeps for the next start whose Vizio Home is on the TV. An open turn takes it along when it closes,
    /// because a save of its own could replace the one that turn waits for.
    package func noteLeftOnHome(_ value: Bool) {
        reconcileClaimIfNeeded()
        guard value != leftOnHome, !shutDown else { return }
        // A turn that is opening our own Vizio Home has the last word until it closes. Only once a recovery
        // has sent it does the daemon know better: then somebody used the TV, and that is saved at once.
        // While a game ends the daemon can't tell yet, since it still counts the game as on.
        if let active, active.step != .taken, Self.opensOurHome(active.handle.kind) {
            guard active.handle.kind == .pageRecovery, case .sent = active.step else { return }
            leftOnHome = value
            if !storageBlocked { _ = enqueueCurrentFile(turnNumber: active.handle.turnNumber, turnID: active.handle.id) }
            return
        }
        leftOnHome = value
        guard active == nil, !storageBlocked else { return }
        _ = enqueueCurrentFile(turnNumber: lastTurn?.turnNumber ?? 0, turnID: lastTurn?.id)
    }

    /// Jellyfin opens from our page and can keep its address. A game can too, but it never outlives its
    /// attempt: once that is over, the page on the TV is ours to bring back.
    private static func leavesLauncherPage(_ kind: TurnKind) -> Bool { kind == .tile }

    /// The turns that put Vizio Home on the TV without anybody asking for Vizio Home.
    fileprivate static func opensOurHome(_ kind: TurnKind) -> Bool { kind == .pageRecovery || kind == .gameEnd }

    /// Returns the recorded current or last phone action if its ID matches.
    package func phoneAction(for id: String) -> PhoneActionRecord? {
        reconcileClaimIfNeeded()
        guard let action = lastPhoneAction, action.id == id else { return nil }
        return action
    }

    /// Returns the recorded current or last phone action and its in-process monotonic timestamp
    /// (`nil` when restored from disk across a restart) if its ID matches.
    package func phoneActionEntry(for id: String) -> (record: PhoneActionRecord, monotonicUpdatedAt: ContinuousClock.Instant?)? {
        reconcileClaimIfNeeded()
        guard let action = lastPhoneAction, action.id == id else { return nil }
        return (action, lastPhoneActionMonotonic)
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
            lastPhoneActionMonotonic: lastPhoneActionMonotonic,
            storageBlocked: storageBlocked,
            restartHoldActive: holdActive,
            spentAutomaticTries: spentAutomaticTries,
            automaticResetCount: automaticResetCount,
            powerOnReopenBlocked: powerOnReopenBlocked,
            recoveryKind: recoveryKind,
            launcherPage: launcherPage,
            leftOnHome: leftOnHome
        )
    }

    /// Validates that a `LaunchWindow` was issued by this gate for its active saved `sending` turn.
    func accepts(_ window: LaunchWindow) -> Bool {
        reconcileClaimIfNeeded()
        if keyPass === window { return !shutDown }
        guard let current = active,
              current.step == .sending(saved: true),
              current.pass === window,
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

    /// Cancels active timers, revokes any unclaimed pass, closes a pre-send turn in memory,
    /// and unblocks any pending waiters without starting new writes or downgrading a `sent` turn.
    package func shutdown() {
        shutDown = true
        cancelTurnTimer()
        cancelSaveRetryTimer()
        _ = keyPass?.cancelBeforeSend()
        saveTask?.cancel()
        saveTask = nil
        activeSave = nil
        pendingSave = nil

        if var current = active {
            switch current.step {
            case .sent:
                break
            case .taken, .sending:
                if let pass = current.pass, !pass.cancelBeforeSend() {
                    countAutomaticTryIfNeeded(current.handle.kind)
                    current.sentAt = pass.claimTimestamp ?? now()
                    current.step = .sent(answered: false)
                    active = current
                    onTurnSent?(current.handle)
                } else {
                    closeActive(outcome: .notSent, reason: .cancelled, persist: false)
                }
            }
        }

        if let waiter = sendingWaiter {
            sendingWaiter = nil
            waiter.continuation.resume(returning: .refused(.cancelled))
        }
        releaseFlushWaiters()
    }

    // MARK: - Claim & Timer Transitions

    private func reconcileClaimIfNeeded() {
        guard let current = active, case .sending = current.step,
              let pass = current.pass, pass.wasClaimed else { return }
        transitionToSent(claimedAt: pass.claimTimestamp ?? now())
    }

    private func transitionToSent(claimedAt: ContinuousClock.Instant) {
        guard var current = active, case .sending = current.step else { return }
        countAutomaticTryIfNeeded(current.handle.kind)
        // A tile with a pass is a recorded app, sent by us. Our own page is still behind it.
        if current.handle.kind == .tile { launcherPage = current.launcherPageBefore }
        current.sentAt = claimedAt
        let answerDeadline = claimedAt + TurnLimits.tvAnswerTimeout
        let currentTime = now()
        if currentTime >= answerDeadline {
            current.step = .sent(answered: true)
            active = current
            onTurnSent?(current.handle)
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
            onTurnSent?(current.handle)
            let remaining = currentTime.duration(to: answerDeadline)
            armTurnTimer(delay: remaining) { [weak self] token in
                await self?.handleTVAnswerTimeout(token: token)
            }
        }
    }

    private func countAutomaticTryIfNeeded(_ kind: TurnKind) {
        if case .automaticReturn = kind {
            spentAutomaticTries += 1
            launcherPage = true
        }
    }

    private func handlePreSendTimeout(token: UInt64) {
        guard !shutDown, token == timerToken else { return }
        reconcileClaimIfNeeded()
        guard let current = active else { return }
        switch current.step {
        case .sent:
            return
        case .taken:
            closeActive(outcome: .notSent, reason: .timedOut)
        case .sending(let saved):
            if let pass = current.pass, !pass.cancelBeforeSend() {
                transitionToSent(claimedAt: pass.claimTimestamp ?? now())
                return
            }
            if !saved {
                storageBlocked = true
                closeActive(outcome: .notSent, reason: .timedOut)
                armSaveRetryTimer()
            } else {
                closeActive(outcome: .notSent, reason: .timedOut)
            }
        }
    }

    private func handleTVAnswerTimeout(token: UInt64) {
        guard !shutDown, token == timerToken else { return }
        guard var current = active, current.step == .sent(answered: false) else { return }
        current.step = .sent(answered: true)
        active = current
        armTurnTimer(delay: TurnLimits.confirmationWindow) { [weak self] nextToken in
            await self?.handleConfirmationTimeout(token: nextToken)
        }
    }

    private func handleConfirmationTimeout(token: UInt64) {
        guard !shutDown, token == timerToken else { return }
        guard let current = active, case .sent = current.step else { return }
        closeActive(outcome: .unconfirmed, reason: nil)
    }

    private func closeActive(
        outcome: TurnOutcome, reason: TurnRefusalReason?, persist: Bool = true, beforeHanding: Bool = false
    ) {
        guard let current = active else { return }
        cancelTurnTimer()
        active = nil
        releaseKeyWaiter()

        // `notSent` alone doesn't mean that a tile released nothing: once the page has its reading it
        // may open Jellyfin by itself, and a late or failed mark still closes the turn as `notSent`.
        // A wrong "left" leaves our page waiting for Home. A wrong "ours" would close a film.
        if outcome == .notSent, current.step != .taken, Self.leavesLauncherPage(current.handle.kind),
           beforeHanding || current.pass != nil || current.step == .sending(saved: false) {
            launcherPage = current.launcherPageBefore
        }
        if outcome == .notSent, current.step != .taken, Self.opensOurHome(current.handle.kind) {
            leftOnHome = current.leftOnHomeBefore
        }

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
            lastPhoneActionMonotonic = now()
        }

        if persist {
            _ = enqueueCurrentFile(turnNumber: current.handle.turnNumber, turnID: current.handle.id)
        }
        onTurnClosed?(record)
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
        guard !shutDown, token == saveRetryToken else { return }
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
        // On disk a sent turn stays `sending`: until it closes, the next service has to hold back for it.
        if let current = active, current.step != .taken {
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
        return TurnFile(turn: persistedTurn, lastPhoneAction: lastPhoneAction, launcherPage: launcherPage,
                        leftOnHome: leftOnHome)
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
        guard !shutDown, activeSave?.sequence == request.sequence else { return }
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
