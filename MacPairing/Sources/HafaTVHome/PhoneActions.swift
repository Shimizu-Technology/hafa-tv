import Darwin
import Foundation
import HafaTVOperatorPairing
import HafaTVPairing
import os

/// Allowed actions that may be enabled in settings and requested over the control socket.
enum PhoneAction: String, CaseIterable, Hashable, Codable, Sendable {
    case `return` = "return"
    case youtube = "YouTube"
    case disneyPlus = "Disney+"
    case netflix = "Netflix"
    case hulu = "Hulu"
    case peacock = "Peacock"

    var nativeApp: NativeApp? {
        switch self {
        case .return: nil
        case .youtube: .youtube
        case .disneyPlus: .disneyPlus
        case .netflix: .netflix
        case .hulu: .hulu
        case .peacock: .peacock
        }
    }

    init?(nativeApp: NativeApp) {
        switch nativeApp {
        case .youtube: self = .youtube
        case .disneyPlus: self = .disneyPlus
        case .netflix: self = .netflix
        case .hulu: self = .hulu
        case .peacock: self = .peacock
        case .spotify: return nil
        }
    }
}

/// Allowed pause durations in minutes on the control socket.
enum PhonePauseMinutes: Int, CaseIterable, Sendable {
    case m15 = 15
    case m60 = 60
    case m120 = 120
    case m240 = 240
}

/// Timing and ticket bounds for phone actions.
enum PhoneActionLimits {
    static let ticketTTL: Duration = .seconds(15)
    static let retiredTicketRetention: Duration = .seconds(60)
    static let askTimeout: Duration = .seconds(6)
    static let askMinInterval: Duration = .seconds(1)
    static let maxActiveTickets = 8
    static let lastActionRetentionMs: Int64 = 3_600_000
    static let confirmPollInterval: Duration = .milliseconds(250)
}

/// Parsed command received over the control socket.
enum SocketCommand: Equatable, Sendable {
    case state
    case ask(what: PhoneAction)
    case go(ticket: String)
    case pause(minutes: PhonePauseMinutes)
    case resume
}

// MARK: - Wire Vocabulary

enum WireOn: String, Equatable, Sendable {
    case hafaTV
    case web
    case app
    case vizioHome
    case unknown
    case off
    case otherInput
    case unreachable
    case needsPairing
}

enum WireRefusal: String, Equatable, Sendable {
    case busy
    case off
    case otherInput
    case unreachable
    case needsPairing
    case alreadyOpen
    case notListed
    case tooSoon
    case failed
}

enum WireOutcome: String, Equatable, Sendable {
    case working
    case opened
    case alreadyLive
    case throughHome
    case unconfirmed
    case changed
    case expired
    case notSent
    case busy
    case mayHaveSent
}

struct WirePause: Equatable, Sendable, Encodable {
    let left: Int64
}

struct WireReading: Equatable, Sendable, Encodable {
    let on: WireOn
    let app: String?
    let age: Int64?

    private enum CodingKeys: String, CodingKey { case on, app, age }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(on.rawValue, forKey: .on)
        try c.encode(app, forKey: .app)
        try c.encode(age, forKey: .age)
    }
}

struct WireResult: Equatable, Sendable, Encodable {
    let id: String
    let what: String?
    let outcome: WireOutcome
    let pauseEnded: Bool
    let age: Int64

    private enum CodingKeys: String, CodingKey { case id, what, outcome, pauseEnded, age }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(what, forKey: .what)
        try c.encode(outcome.rawValue, forKey: .outcome)
        try c.encode(pauseEnded, forKey: .pauseEnded)
        try c.encode(age, forKey: .age)
    }
}

struct WireState: Equatable, Sendable, Encodable {
    let reading: WireReading
    let live: Bool
    let busy: Bool
    let actions: [String]
    let pause: WirePause?
    let last: WireResult?

    private enum CodingKeys: String, CodingKey { case reading, live, busy, actions, pause, last }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(reading, forKey: .reading)
        try c.encode(live, forKey: .live)
        try c.encode(busy, forKey: .busy)
        try c.encode(actions, forKey: .actions)
        try c.encode(pause, forKey: .pause)
        try c.encode(last, forKey: .last)
    }
}

struct WireTicket: Equatable, Sendable, Encodable {
    let id: String
    let what: String
    let question: Bool
    let on: WireOn
    let app: String?
    let left: Int64

    private enum CodingKeys: String, CodingKey { case id, what, question, on, app, left }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(what, forKey: .what)
        try c.encode(question, forKey: .question)
        try c.encode(on.rawValue, forKey: .on)
        try c.encode(app, forKey: .app)
        try c.encode(left, forKey: .left)
    }
}

enum SocketResponse: Equatable, Sendable, Encodable {
    case state(WireState)
    case ticket(WireTicket)
    case result(WireResult)
    case pause(WirePause?)
    case refused(WireRefusal)

    private enum CodingKeys: String, CodingKey { case state, ticket, result, pause, refused }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .state(let value): try c.encode(value, forKey: .state)
        case .ticket(let value): try c.encode(value, forKey: .ticket)
        case .result(let value): try c.encode(value, forKey: .result)
        case .pause(let value): try c.encode(value, forKey: .pause)
        case .refused(let value): try c.encode(value.rawValue, forKey: .refused)
        }
    }

    func encodedLine() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var bytes = try encoder.encode(self)
        bytes.append(0x0a)
        return bytes
    }
}

// MARK: - Optional Test Checkpoints

struct PhoneActionHooks: Sendable {
    var onAskBeforeRead: (@Sendable () async -> Void)?
    var beforeBeginSending: (@Sendable (TurnHandle) async -> Void)?
    var afterSendingSaved: (@Sendable (TurnHandle) async -> Void)?
    var afterLastLook: (@Sendable (TurnHandle) async -> Void)?
    var afterSend: (@Sendable (TurnHandle, Bool) async -> Void)?

    static let none = PhoneActionHooks()
}

// MARK: - Phone Actions Coordinator

actor PhoneActions {
    private enum TVStatus: Equatable {
        case unreachable
        case needsPairing
        case connected
    }

    private struct ActiveConnection: Sendable {
        let id: UUID
        let coordinator: PairingCoordinator
        let target: Target
        let firmware: String
        let registry: VerifiedNativeAppRegistry
        let home: VizioAppIdentifier?
        let reader: PanelReader
    }

    private struct CachedReading {
        let screen: Screen
        let appName: String?
        let hasIdentity: Bool
        let arrivedAt: ContinuousClock.Instant
    }

    private struct Ticket {
        let id: String
        let what: PhoneAction
        let question: Bool
        let identity: ReadingIdentity
        let turnCount: UInt64
        let connectionID: UUID
        let readingArrivedAt: ContinuousClock.Instant
        let expiresAt: ContinuousClock.Instant
    }

    private struct RetiredTicket {
        let id: String
        let what: PhoneAction
        let outcome: WireOutcome
        let retiredAt: ContinuousClock.Instant
    }

    private struct ConfirmingTurn {
        let handle: TurnHandle
        let what: PhoneAction
    }

    private let gate: TurnGate
    private let configuredActions: [PhoneAction]
    private let launcherURL: String
    private let jellyfinURL: String
    private let now: @Sendable () -> ContinuousClock.Instant
    private let wallNow: @Sendable () -> Date
    private let schedule: TurnTimerScheduler
    private let sleep: @Sendable (Duration) async -> Void
    private let readPause: @Sendable () throws -> Date?
    private let setPause: @Sendable (Date) throws -> Void
    private let clearPause: @Sendable () throws -> Void
    private let nextTicketID: @Sendable () -> String
    private let emitLog: @Sendable (String) -> Void
    private let hooks: PhoneActionHooks

    private let turnTimes = OSAllocatedUnfairLock<[UInt64: ContinuousClock.Instant]>(initialState: [:])

    private var tvStatus: TVStatus = .unreachable
    private var connection: ActiveConnection?
    private var childActive = false
    private var lastReading: CachedReading?
    private var pauseUntil: Date?

    private var activeTickets: [String: Ticket] = [:]
    private var retiredTickets: [String: RetiredTicket] = [:]
    private var lastAskAt: ContinuousClock.Instant?
    private var inFlightAsks = 0

    private var confirmingTurn: ConfirmingTurn?
    private var executionTask: Task<Void, Never>?
    private var confirmationTask: Task<Void, Never>?
    private let askTasks = OSAllocatedUnfairLock<[UUID: Task<Void, Never>]>(initialState: [:])
    private var isShutDown = false

    init(
        gate: TurnGate,
        configuredActions: [PhoneAction],
        launcherURL: String,
        jellyfinURL: String,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        wallNow: @escaping @Sendable () -> Date = { Date() },
        schedule: @escaping TurnTimerScheduler = TurnGate.defaultScheduler,
        sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) },
        readPause: @escaping @Sendable () throws -> Date? = { nil },
        setPause: @escaping @Sendable (Date) throws -> Void = { _ in },
        clearPause: @escaping @Sendable () throws -> Void = {},
        nextTicketID: @escaping @Sendable () -> String = PhoneActions.randomTicketID,
        log: @escaping @Sendable (String) -> Void = log,
        hooks: PhoneActionHooks = .none
    ) {
        self.gate = gate
        self.configuredActions = configuredActions
        self.launcherURL = launcherURL
        self.jellyfinURL = jellyfinURL
        self.now = now
        self.wallNow = wallNow
        self.schedule = schedule
        self.sleep = sleep
        self.readPause = readPause
        self.setPause = setPause
        self.clearPause = clearPause
        self.nextTicketID = nextTicketID
        self.emitLog = log
        self.hooks = hooks
    }

    static func randomTicketID() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        arc4random_buf(&bytes, bytes.count)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    static func isValidTicketID(_ value: String) -> Bool {
        value.utf8.count == 32 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    // MARK: - Daemon Integration

    func start() async {
        let store = turnTimes
        await gate.setOnTurnTaken { turnNumber, instant in
            store.withLock { map in
                map[turnNumber] = instant
                if map.count > 64, let oldest = map.keys.min() {
                    map.removeValue(forKey: oldest)
                }
            }
        }
        if let saved = try? readPause() {
            pauseUntil = saved > wallNow() ? saved : nil
        }
    }

    func noteConnected(_ tv: Connection) {
        cancelAllActiveTickets(reason: .changed, at: now())
        connection = ActiveConnection(
            id: UUID(),
            coordinator: tv.coordinator,
            target: tv.target,
            firmware: tv.context.registry.firmware,
            registry: tv.context.registry,
            home: tv.home,
            reader: tv.phoneReader ?? tv.reader
        )
        tvStatus = .connected
        childActive = false
        lastReading = nil
    }

    func noteDisconnected() {
        cancelAllActiveTickets(reason: .changed, at: now())
        connection = nil
        childActive = false
        lastReading = nil
        if tvStatus != .needsPairing {
            tvStatus = .unreachable
        }
    }

    func noteNeedsPairing() {
        cancelAllActiveTickets(reason: .changed, at: now())
        connection = nil
        childActive = false
        lastReading = nil
        tvStatus = .needsPairing
    }

    func noteChildActive(_ active: Bool) {
        childActive = active
    }

    func syncPause(_ until: Date?) {
        if let until, until > wallNow() {
            pauseUntil = until
        } else {
            pauseUntil = nil
        }
    }

    func observeDaemonPoll(screen: Screen, observation: PanelObservation, pauseUntil: Date?) async {
        syncPause(pauseUntil)
        guard let conn = connection else { return }
        await recordObservation(screen: screen, observation: observation, registry: conn.registry)
    }

    var isConfirmingTurn: Bool {
        confirmingTurn != nil
    }

    var needsPairingDetected: Bool {
        tvStatus == .needsPairing
    }

    func shutdown() async {
        isShutDown = true
        activeTickets.removeAll()
        retiredTickets.removeAll()
        confirmingTurn = nil
        let pendingAsks = askTasks.withLock { map -> [Task<Void, Never>] in
            let list = Array(map.values)
            map.removeAll()
            return list
        }
        for task in pendingAsks { task.cancel() }
        let exec = executionTask
        executionTask = nil
        exec?.cancel()
        let confirm = confirmationTask
        confirmationTask = nil
        confirm?.cancel()
        await gate.setOnTurnTaken(nil)
        await exec?.value
        await confirm?.value
    }

    // MARK: - Socket Dispatch

    func handle(_ command: SocketCommand) async -> SocketResponse {
        switch command {
        case .state:
            return await handleState()
        case .ask(let what):
            return await handleAsk(what: what)
        case .go(let ticket):
            return await handleGo(ticketID: ticket)
        case .pause(let minutes):
            return handlePause(minutes: minutes)
        case .resume:
            return handleResume()
        }
    }

    // MARK: - state (memory only)

    private func handleState() async -> SocketResponse {
        let snap = await gate.snapshot()
        let current = now()
        reconcileTickets(turnCount: snap.turnCount, current: current)
        if let confirming = confirmingTurn, snap.activeTurn?.handle != confirming.handle {
            confirmingTurn = nil
        }

        let busy = snap.activeTurn != nil || snap.restartHoldActive
        let isLive = currentIsLive(activeTurn: snap.activeTurn)
        let reading = currentWireReading(isLive: isLive, current: current)
        let actions = effectiveActions().map(\.rawValue)
        let pause = currentWirePause()
        let last = formatLastAction(snap.lastPhoneAction, includeExpired: false)

        return .state(WireState(
            reading: reading,
            live: isLive,
            busy: busy,
            actions: actions,
            pause: pause,
            last: last
        ))
    }

    // MARK: - pause / resume

    private func handlePause(minutes: PhonePauseMinutes) -> SocketResponse {
        let until = wallNow().addingTimeInterval(Double(minutes.rawValue) * 60)
        do {
            try setPause(until)
            pauseUntil = until
            emitLog("phonePauseSet")
            let leftMs = Self.wholeMilliseconds(until.timeIntervalSince(wallNow()))
            return .pause(WirePause(left: max(1, leftMs)))
        } catch {
            emitLog("phonePauseFailed")
            return .refused(.failed)
        }
    }

    private func handleResume() -> SocketResponse {
        do {
            try clearPause()
            pauseUntil = nil
            emitLog("phonePauseCleared")
            return .pause(nil)
        } catch {
            emitLog("phonePauseFailed")
            return .refused(.failed)
        }
    }

    // MARK: - ask

    private func handleAsk(what: PhoneAction) async -> SocketResponse {
        guard !isShutDown else { return .refused(.failed) }
        guard configuredActions.contains(what) else {
            emitLog("phoneAskRefused")
            return .refused(.notListed)
        }
        switch tvStatus {
        case .needsPairing:
            emitLog("phoneAskRefused")
            return .refused(.needsPairing)
        case .unreachable:
            emitLog("phoneAskRefused")
            return .refused(.unreachable)
        case .connected:
            break
        }
        guard let conn = connection else {
            emitLog("phoneAskRefused")
            return .refused(.unreachable)
        }
        if let app = what.nativeApp, conn.registry.mapping(for: app) == nil {
            emitLog("phoneAskRefused")
            return .refused(.notListed)
        }

        let initialSnap = await gate.snapshot()
        let startTime = now()
        reconcileTickets(turnCount: initialSnap.turnCount, current: startTime)

        if initialSnap.storageBlocked {
            emitLog("phoneAskRefused")
            return .refused(.failed)
        }
        if initialSnap.activeTurn != nil || initialSnap.restartHoldActive {
            emitLog("phoneAskRefused")
            return .refused(.busy)
        }
        if let lastAskAt, startTime < lastAskAt + PhoneActionLimits.askMinInterval {
            emitLog("phoneAskRefused")
            return .refused(.tooSoon)
        }
        if activeTickets.count + inFlightAsks >= PhoneActionLimits.maxActiveTickets {
            emitLog("phoneAskRefused")
            return .refused(.tooSoon)
        }

        lastAskAt = startTime
        inFlightAsks += 1
        defer { inFlightAsks -= 1 }

        let startTurnCount = initialSnap.turnCount
        let startConnectionID = conn.id

        if let hook = hooks.onAskBeforeRead {
            await hook()
        }

        let readResult = await readWithTimeout(reader: conn.reader, timeout: PhoneActionLimits.askTimeout)
        let observation: PanelObservation
        switch readResult {
        case .success(let obs):
            observation = obs
        case .failure(let error):
            if let pairingError = error as? PairingFailure,
               pairingError == .pairingRejected || pairingError == .forgetRequired {
                noteNeedsPairing()
                emitLog("phoneAskRefused")
                return .refused(.needsPairing)
            }
            emitLog("phoneAskRefused")
            return .refused(.unreachable)
        }

        guard !isShutDown else { return .refused(.failed) }
        if tvStatus == .needsPairing {
            emitLog("phoneAskRefused")
            return .refused(.needsPairing)
        }
        guard let currentConn = connection,
              currentConn.id == startConnectionID,
              await currentConn.coordinator.isConnected else {
            emitLog("phoneAskRefused")
            return .refused(.unreachable)
        }

        let afterSnap = await gate.snapshot()
        let afterTime = now()
        reconcileTickets(turnCount: afterSnap.turnCount, current: afterTime)

        if afterSnap.storageBlocked {
            emitLog("phoneAskRefused")
            return .refused(.failed)
        }
        if afterSnap.activeTurn != nil || afterSnap.restartHoldActive || afterSnap.turnCount != startTurnCount {
            emitLog("phoneAskRefused")
            return .refused(.busy)
        }

        let screen = classify(
            observation.reading,
            registry: currentConn.registry,
            home: currentConn.home,
            launcher: launcherURL,
            jellyfin: jellyfinURL
        )
        await recordObservation(screen: screen, observation: observation, registry: currentConn.registry)

        switch screen {
        case .off:
            emitLog("phoneAskRefused")
            return .refused(.off)
        case .otherInput:
            emitLog("phoneAskRefused")
            return .refused(.otherInput)
        case .unreachable:
            emitLog("phoneAskRefused")
            return .refused(.unreachable)
        default:
            break
        }

        guard observation.identity.isPresent else {
            emitLog("phoneAskRefused")
            return .refused(.failed)
        }

        if let targetApp = what.nativeApp,
           case .smartCast(.app(let observed)) = observation.reading,
           let mapping = currentConn.registry.mapping(for: targetApp),
           mapping.readback.contains(observed) {
            emitLog("phoneAskRefused")
            return .refused(.alreadyOpen)
        }

        let isLive = (screen == .launcher) && observation.identity.isPresent && childActive && afterSnap.activeTurn == nil
        let (wireOn, wireApp) = wireScreen(
            screen: screen,
            appName: recordedPhoneAppName(observation.reading, registry: currentConn.registry),
            isLive: isLive
        )
        let expiresAt = observation.arrivedAt + PhoneActionLimits.ticketTTL
        let leftMs = Self.wholeMilliseconds(afterTime.duration(to: expiresAt))
        guard leftMs > 0 else {
            emitLog("phoneAskRefused")
            return .refused(.failed)
        }
        guard activeTickets.count < PhoneActionLimits.maxActiveTickets else {
            emitLog("phoneAskRefused")
            return .refused(.tooSoon)
        }

        let ticketID = generateUniqueTicketID(lastPhoneID: afterSnap.lastPhoneAction?.id)
        let ticket = Ticket(
            id: ticketID,
            what: what,
            question: !isLive,
            identity: observation.identity,
            turnCount: startTurnCount,
            connectionID: startConnectionID,
            readingArrivedAt: observation.arrivedAt,
            expiresAt: expiresAt
        )
        activeTickets[ticketID] = ticket
        emitLog("phoneAskIssued")
        return .ticket(WireTicket(
            id: ticket.id,
            what: ticket.what.rawValue,
            question: ticket.question,
            on: wireOn,
            app: wireApp,
            left: leftMs
        ))
    }

    // MARK: - go

    private func handleGo(ticketID: String) async -> SocketResponse {
        let snap = await gate.snapshot()
        let current = now()
        reconcileTickets(turnCount: snap.turnCount, current: current)

        // Row 1: ID of the current or last phone action.
        if let last = snap.lastPhoneAction, last.id == ticketID,
           let result = formatLastAction(last, includeExpired: true) {
            return .result(result)
        }

        // Row 2: anything while a turn is open (or restart hold is active).
        if snap.activeTurn != nil || snap.restartHoldActive {
            let knownWhat = activeTickets[ticketID]?.what.rawValue ?? retiredTickets[ticketID]?.what.rawValue
            return .result(WireResult(
                id: ticketID,
                what: knownWhat,
                outcome: .busy,
                pauseEnded: false,
                age: 0
            ))
        }

        // Row 3: a good ticket.
        if let ticket = activeTickets.removeValue(forKey: ticketID) {
            guard !isShutDown,
                  let conn = connection,
                  conn.id == ticket.connectionID,
                  tvStatus == .connected else {
                retiredTickets[ticketID] = RetiredTicket(
                    id: ticketID, what: ticket.what, outcome: .changed, retiredAt: current
                )
                return .result(WireResult(
                    id: ticketID, what: ticket.what.rawValue, outcome: .changed, pauseEnded: false, age: 0
                ))
            }

            switch await gate.take(.phone(action: ticket.what.rawValue), id: ticket.id) {
            case .taken(let handle):
                cancelAllActiveTickets(reason: .changed, at: current)
                emitLog("phoneGoStarted")
                executionTask = Task { [weak self] in
                    await self?.executePhoneTurn(handle: handle, ticket: ticket, connection: conn)
                }
                return .result(WireResult(
                    id: ticket.id,
                    what: ticket.what.rawValue,
                    outcome: .working,
                    pauseEnded: false,
                    age: 0
                ))

            case .refused(.busy), .refused(.restartHold):
                retiredTickets[ticketID] = RetiredTicket(
                    id: ticketID, what: ticket.what, outcome: .changed, retiredAt: current
                )
                return .result(WireResult(
                    id: ticketID, what: ticket.what.rawValue, outcome: .busy, pauseEnded: false, age: 0
                ))

            case .refused(.duplicateID):
                if let existing = await gate.phoneAction(for: ticketID),
                   let result = formatLastAction(existing, includeExpired: true) {
                    return .result(result)
                }
                return .result(WireResult(
                    id: ticketID, what: nil, outcome: .mayHaveSent, pauseEnded: false, age: 0
                ))

            case .refused:
                retiredTickets[ticketID] = RetiredTicket(
                    id: ticketID, what: ticket.what, outcome: .notSent, retiredAt: current
                )
                return .result(WireResult(
                    id: ticketID, what: ticket.what.rawValue, outcome: .notSent, pauseEnded: false, age: 0
                ))
            }
        }

        // Row 4: a ticket that ran out or was cancelled (kept 1 minute).
        if let retired = retiredTickets[ticketID] {
            let ageMs = Self.wholeMilliseconds(retired.retiredAt.duration(to: current))
            return .result(WireResult(
                id: ticketID,
                what: retired.what.rawValue,
                outcome: retired.outcome,
                pauseEnded: false,
                age: ageMs
            ))
        }

        // Row 5: an ID the daemon doesn't know.
        return .result(WireResult(
            id: ticketID,
            what: nil,
            outcome: .mayHaveSent,
            pauseEnded: false,
            age: 0
        ))
    }

    // MARK: - Phone Turn Execution

    private func executePhoneTurn(handle: TurnHandle, ticket: Ticket, connection conn: ActiveConnection) async {
        // 1. Return ends the pause and restores automatic tries once it has the turn, before beginSending.
        if ticket.what == .return {
            let hadActivePause: Bool
            do {
                let currentPause = try readPause()
                hadActivePause = (currentPause ?? .distantPast) > wallNow()
                try clearPause()
            } catch {
                emitLog("phonePauseFailed")
                _ = await gate.refuse(for: handle, reason: .failed)
                emitLog("phoneGoNotSent")
                return
            }
            pauseUntil = nil
            if hadActivePause {
                _ = await gate.markPauseEnded(for: handle)
                emitLog("phonePauseCleared")
            }
            await gate.resetAutomaticTries()
        }

        if now() >= ticket.expiresAt {
            _ = await gate.refuse(for: handle, reason: .timedOut)
            emitLog("phoneGoNotSent")
            return
        }

        if let hook = hooks.beforeBeginSending {
            await hook(handle)
        }
        guard !Task.isCancelled, !isShutDown else { return }

        // 2. Save `sending` to disk before the last look.
        let begin = await gate.beginSending(for: handle)
        guard begin == .ready else {
            emitLog("phoneGoNotSent")
            return
        }

        if let hook = hooks.afterSendingSaved {
            await hook(handle)
        }
        guard !Task.isCancelled, !isShutDown else { return }

        // 3. Pre-look checks.
        if now() >= ticket.expiresAt {
            _ = await gate.refuse(for: handle, reason: .timedOut)
            emitLog("phoneGoNotSent")
            return
        }
        guard self.connection?.id == conn.id,
              tvStatus == .connected,
              await conn.coordinator.isConnected else {
            _ = await gate.refuse(for: handle, reason: .failed)
            emitLog("phoneGoNotSent")
            return
        }
        guard configuredActions.contains(ticket.what) else {
            _ = await gate.refuse(for: handle, reason: .refused)
            emitLog("phoneGoNotSent")
            return
        }
        if let app = ticket.what.nativeApp, conn.registry.mapping(for: app) == nil {
            _ = await gate.refuse(for: handle, reason: .refused)
            emitLog("phoneGoNotSent")
            return
        }

        // 4. The last look: power, input, then current app.
        let observation: PanelObservation
        do {
            observation = try await conn.reader.readObserved()
        } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
            noteNeedsPairing()
            _ = await gate.refuse(for: handle, reason: .failed)
            emitLog("phoneGoNotSent")
            return
        } catch {
            _ = await gate.refuse(for: handle, reason: .failed)
            emitLog("phoneGoNotSent")
            return
        }

        guard !Task.isCancelled, !isShutDown else { return }
        if now() >= ticket.expiresAt || observation.arrivedAt >= ticket.expiresAt {
            _ = await gate.refuse(for: handle, reason: .timedOut)
            emitLog("phoneGoNotSent")
            return
        }

        let screen = classify(
            observation.reading,
            registry: conn.registry,
            home: conn.home,
            launcher: launcherURL,
            jellyfin: jellyfinURL
        )
        await recordObservation(screen: screen, observation: observation, registry: conn.registry)

        if screen == .off || screen == .otherInput || screen == .unreachable {
            _ = await gate.refuse(for: handle, reason: .changed)
            emitLog("phoneGoNotSent")
            return
        }
        guard observation.identity.isPresent else {
            _ = await gate.refuse(for: handle, reason: .failed)
            emitLog("phoneGoNotSent")
            return
        }

        let isLive = (screen == .launcher) && observation.identity.isPresent && childActive && (self.connection?.id == conn.id)
        if !ticket.question {
            guard isLive else {
                _ = await gate.refuse(for: handle, reason: .changed)
                emitLog("phoneGoNotSent")
                return
            }
        } else {
            guard observation.identity == ticket.identity else {
                _ = await gate.refuse(for: handle, reason: .changed)
                emitLog("phoneGoNotSent")
                return
            }
        }

        // Return short-circuits when Hafa TV is already live or TV is already on recorded Vizio Home.
        if ticket.what == .return {
            if isLive {
                _ = await gate.refuse(for: handle, reason: .alreadyOpen)
                emitLog("phoneGoConfirmed")
                return
            }
            if screen == .home {
                _ = await gate.refuse(for: handle, reason: .alreadyHome)
                emitLog("phoneGoConfirmed")
                return
            }
        } else if let targetApp = ticket.what.nativeApp,
                  case .smartCast(.app(let observed)) = observation.reading,
                  let mapping = conn.registry.mapping(for: targetApp),
                  mapping.readback.contains(observed) {
            _ = await gate.refuse(for: handle, reason: .changed)
            emitLog("phoneGoNotSent")
            return
        }

        // 5. Issue the gate's one-use pass bounded by 1 s freshness, 8 s pre-send, and ticket 15 s.
        guard let pass = await gate.issuePass(
            for: handle,
            readingArrivedAt: observation.arrivedAt,
            deadline: ticket.expiresAt
        ) else {
            let reason: TurnRefusalReason = now() >= ticket.expiresAt ? .timedOut : .failed
            _ = await gate.refuse(for: handle, reason: reason)
            emitLog("phoneGoNotSent")
            return
        }

        if let hook = hooks.afterLastLook {
            await hook(handle)
        }
        guard !Task.isCancelled, !isShutDown else { return }

        // 6. Send once through PairingCoordinator.
        let dispatchResult: LauncherDispatch
        if ticket.what == .return {
            dispatchResult = await conn.coordinator.openRecordedHome(on: conn.target, window: pass)
        } else if let app = ticket.what.nativeApp {
            dispatchResult = await conn.coordinator.launchNativeApp(
                app,
                on: conn.target,
                firmware: conn.firmware,
                window: pass
            )
        } else {
            _ = await gate.refuse(for: handle, reason: .refused)
            emitLog("phoneGoNotSent")
            return
        }

        if let hook = hooks.afterSend {
            await hook(handle, pass.wasClaimed)
        }

        if dispatchResult == .pairingRejected || dispatchResult == .notSent(.forgetRequired) {
            noteNeedsPairing()
        }

        guard !Task.isCancelled, !isShutDown else { return }

        if pass.wasClaimed {
            emitLog("phoneGoSent")
            _ = await gate.tvAnswered(for: handle)
            startConfirmationLoop(handle: handle, what: ticket.what)
        } else {
            let reason: TurnRefusalReason
            if now() >= ticket.expiresAt {
                reason = .timedOut
            } else if dispatchResult == .notSent(.cancelled) {
                reason = .cancelled
            } else {
                reason = .failed
            }
            _ = await gate.refuse(for: handle, reason: reason)
            emitLog("phoneGoNotSent")
        }
    }

    // MARK: - Confirmation Polling

    private func startConfirmationLoop(handle: TurnHandle, what: PhoneAction) {
        confirmationTask?.cancel()
        confirmingTurn = ConfirmingTurn(handle: handle, what: what)
        confirmationTask = Task { [weak self] in
            await self?.runConfirmationLoop(handle: handle)
        }
    }

    private func runConfirmationLoop(handle: TurnHandle) async {
        while !Task.isCancelled && !isShutDown {
            let snap = await gate.snapshot()
            guard snap.activeTurn?.handle == handle, confirmingTurn?.handle == handle else {
                if confirmingTurn?.handle == handle {
                    confirmingTurn = nil
                    if snap.lastPhoneAction?.id == handle.id, snap.lastPhoneAction?.outcome == .unconfirmed {
                        emitLog("phoneGoUnconfirmed")
                    }
                }
                return
            }

            await sleep(PhoneActionLimits.confirmPollInterval)
            guard !Task.isCancelled && !isShutDown else { return }

            let afterSleep = await gate.snapshot()
            guard afterSleep.activeTurn?.handle == handle, confirmingTurn?.handle == handle else {
                if confirmingTurn?.handle == handle {
                    confirmingTurn = nil
                    if afterSleep.lastPhoneAction?.id == handle.id,
                       afterSleep.lastPhoneAction?.outcome == .unconfirmed {
                        emitLog("phoneGoUnconfirmed")
                    }
                }
                return
            }

            guard let conn = connection, tvStatus == .connected else { continue }
            do {
                let obs = try await conn.reader.readObserved()
                let screen = classify(
                    obs.reading,
                    registry: conn.registry,
                    home: conn.home,
                    launcher: launcherURL,
                    jellyfin: jellyfinURL
                )
                await recordObservation(screen: screen, observation: obs, registry: conn.registry)
            } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
                noteNeedsPairing()
            } catch {
                // Keep waiting inside the gate's 10 s confirmation window; a reconnect may follow.
            }
        }
    }

    private func recordObservation(
        screen: Screen,
        observation: PanelObservation,
        registry: VerifiedNativeAppRegistry
    ) async {
        let appName = recordedPhoneAppName(observation.reading, registry: registry)
        if lastReading == nil || observation.arrivedAt >= lastReading!.arrivedAt {
            lastReading = CachedReading(
                screen: screen,
                appName: appName,
                hasIdentity: observation.identity.isPresent,
                arrivedAt: observation.arrivedAt
            )
        }

        guard let confirming = confirmingTurn, observation.identity.isPresent else { return }
        let matched: Bool
        if confirming.what == .return {
            matched = (screen == .home)
        } else if let targetApp = confirming.what.nativeApp,
                  case .smartCast(.app(let observed)) = observation.reading,
                  let mapping = registry.mapping(for: targetApp) {
            matched = mapping.readback.contains(observed)
        } else {
            matched = false
        }
        guard matched else { return }
        if await gate.confirmOpened(for: confirming.handle, proofArrivedAt: observation.arrivedAt) {
            confirmingTurn = nil
            emitLog("phoneGoConfirmed")
        }
    }

    // MARK: - Ticket Lifecycle & Helpers

    private func reconcileTickets(turnCount: UInt64, current: ContinuousClock.Instant) {
        let currentConnID = connection?.id
        var toRetire: [(String, RetiredTicket)] = []
        for (id, ticket) in activeTickets {
            if ticket.turnCount != turnCount || ticket.connectionID != currentConnID {
                let cancelledAt: ContinuousClock.Instant
                if ticket.turnCount != turnCount {
                    cancelledAt = turnTimes.withLock { $0[ticket.turnCount + 1] } ?? current
                } else {
                    cancelledAt = current
                }
                toRetire.append((id, RetiredTicket(
                    id: id, what: ticket.what, outcome: .changed, retiredAt: min(cancelledAt, current)
                )))
            } else if current >= ticket.expiresAt {
                toRetire.append((id, RetiredTicket(
                    id: id, what: ticket.what, outcome: .expired, retiredAt: ticket.expiresAt
                )))
            }
        }
        for (id, retired) in toRetire {
            activeTickets.removeValue(forKey: id)
            retiredTickets[id] = retired
        }
        retiredTickets = retiredTickets.filter { _, entry in
            current < entry.retiredAt + PhoneActionLimits.retiredTicketRetention
        }
    }

    private func cancelAllActiveTickets(reason: WireOutcome, at instant: ContinuousClock.Instant) {
        guard !activeTickets.isEmpty else { return }
        for (id, ticket) in activeTickets {
            retiredTickets[id] = RetiredTicket(
                id: id, what: ticket.what, outcome: reason, retiredAt: instant
            )
        }
        activeTickets.removeAll()
    }

    private func effectiveActions() -> [PhoneAction] {
        configuredActions.filter { action in
            if action == .return { return true }
            guard let app = action.nativeApp, let conn = connection else { return false }
            return conn.registry.mapping(for: app) != nil
        }
    }

    private func currentIsLive(activeTurn: ActiveTurnInfo?) -> Bool {
        guard tvStatus == .connected,
              let reading = lastReading,
              reading.screen == .launcher,
              reading.hasIdentity,
              childActive,
              activeTurn == nil else {
            return false
        }
        return true
    }

    private func currentWireReading(isLive: Bool, current: ContinuousClock.Instant) -> WireReading {
        switch tvStatus {
        case .needsPairing:
            return WireReading(on: .needsPairing, app: nil, age: nil)
        case .unreachable:
            return WireReading(on: .unreachable, app: nil, age: nil)
        case .connected:
            guard let reading = lastReading else {
                return WireReading(on: .unknown, app: nil, age: nil)
            }
            let (on, app) = wireScreen(screen: reading.screen, appName: reading.appName, isLive: isLive)
            let ageMs = Self.wholeMilliseconds(reading.arrivedAt.duration(to: current))
            return WireReading(on: on, app: app, age: ageMs)
        }
    }

    private func wireScreen(screen: Screen, appName: String?, isLive: Bool) -> (WireOn, String?) {
        switch screen {
        case .off: return (.off, nil)
        case .otherInput: return (.otherInput, nil)
        case .unreachable: return (.unreachable, nil)
        case .home, .bootHome: return (.vizioHome, nil)
        case .launcher: return isLive ? (.hafaTV, nil) : (.web, nil)
        case .jellyfin, .web: return (.web, nil)
        case .native:
            if let appName { return (.app, appName) }
            return (.unknown, nil)
        case .unknown:
            return (.unknown, nil)
        }
    }

    private func recordedPhoneAppName(
        _ reading: PanelReading,
        registry: VerifiedNativeAppRegistry
    ) -> String? {
        guard case .smartCast(.app(let observed)) = reading else { return nil }
        for action in PhoneAction.allCases {
            guard let native = action.nativeApp,
                  let mapping = registry.mapping(for: native),
                  mapping.readback.contains(observed) else { continue }
            return action.rawValue
        }
        return nil
    }

    private func currentWirePause() -> WirePause? {
        guard let until = pauseUntil else { return nil }
        let remaining = until.timeIntervalSince(wallNow())
        guard remaining > 0 else {
            pauseUntil = nil
            return nil
        }
        let ms = Self.wholeMilliseconds(remaining)
        guard ms > 0 else {
            pauseUntil = nil
            return nil
        }
        return WirePause(left: ms)
    }

    private func formatLastAction(_ record: PhoneActionRecord?, includeExpired: Bool) -> WireResult? {
        guard let record else { return nil }
        let ageMs = Self.wholeMilliseconds(wallNow().timeIntervalSince(record.updatedAt))
        if !includeExpired, record.outcome != nil, ageMs >= PhoneActionLimits.lastActionRetentionMs {
            return nil
        }
        let outcome = Self.wireOutcome(for: record)
        return WireResult(
            id: record.id,
            what: record.action,
            outcome: outcome,
            pauseEnded: record.pauseEnded,
            age: ageMs
        )
    }

    private static func wireOutcome(for record: PhoneActionRecord) -> WireOutcome {
        guard let outcome = record.outcome else { return .working }
        switch outcome {
        case .opened:
            return record.action == PhoneAction.return.rawValue ? .throughHome : .opened
        case .unconfirmed:
            return .unconfirmed
        case .notSent:
            switch record.reason {
            case .alreadyOpen where record.action == PhoneAction.return.rawValue:
                return .alreadyLive
            case .alreadyHome where record.action == PhoneAction.return.rawValue:
                return .throughHome
            case .changed:
                return .changed
            case .timedOut:
                return .expired
            default:
                return .notSent
            }
        }
    }

    private func generateUniqueTicketID(lastPhoneID: String?) -> String {
        for _ in 0..<16 {
            let candidate = nextTicketID()
            if Self.isValidTicketID(candidate),
               activeTickets[candidate] == nil,
               retiredTickets[candidate] == nil,
               candidate != lastPhoneID {
                return candidate
            }
        }
        return Self.randomTicketID()
    }

    private func readWithTimeout(
        reader: PanelReader,
        timeout: Duration
    ) async -> Result<PanelObservation, Error> {
        let taskID = UUID()
        let state = OSAllocatedUnfairLock<(
            done: Bool,
            result: Result<PanelObservation, Error>?,
            cont: CheckedContinuation<Result<PanelObservation, Error>, Never>?,
            timer: (any TurnTimerHandle)?,
            task: Task<Void, Never>?
        )>(initialState: (false, nil, nil, nil, nil))

        let resolve: @Sendable (Result<PanelObservation, Error>) -> Void = { result in
            let (cont, timer, task): (
                CheckedContinuation<Result<PanelObservation, Error>, Never>?,
                (any TurnTimerHandle)?,
                Task<Void, Never>?
            ) = state.withLock { s in
                guard !s.done else { return (nil, nil, nil) }
                s.done = true
                s.result = result
                let c = s.cont
                let t = s.timer
                let r = s.task
                s.cont = nil
                s.timer = nil
                s.task = nil
                return (c, t, r)
            }
            timer?.cancel()
            task?.cancel()
            cont?.resume(returning: result)
        }

        let askTaskStore = askTasks
        let result: Result<PanelObservation, Error> = await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                let timer = schedule(timeout) {
                    resolve(.failure(PairingFailure.unavailable))
                }
                let task = Task {
                    do {
                        let obs = try await reader.readObserved()
                        resolve(.success(obs))
                    } catch {
                        resolve(.failure(error))
                    }
                }
                let immediate: Result<PanelObservation, Error>? = state.withLock { s in
                    if s.done {
                        return s.result ?? .failure(PairingFailure.unavailable)
                    }
                    if Task.isCancelled {
                        s.done = true
                        return .failure(PairingFailure.cancelled)
                    }
                    s.cont = cont
                    s.timer = timer
                    s.task = task
                    return nil
                }
                if let immediate {
                    timer.cancel()
                    task.cancel()
                    cont.resume(returning: immediate)
                } else {
                    askTaskStore.withLock { $0[taskID] = task }
                }
            }
        } onCancel: {
            resolve(.failure(PairingFailure.cancelled))
        }
        _ = askTaskStore.withLock { $0.removeValue(forKey: taskID) }
        return result
    }

    private static func wholeMilliseconds(_ duration: Duration) -> Int64 {
        guard duration > .zero else { return 0 }
        let secs = duration.components.seconds
        let msFromAtto = duration.components.attoseconds / 1_000_000_000_000_000
        return max(0, secs * 1000 + msFromAtto)
    }

    private static func wholeMilliseconds(_ interval: TimeInterval) -> Int64 {
        guard interval.isFinite, interval > 0 else { return 0 }
        return Int64((interval * 1000).rounded(.down))
    }
}
