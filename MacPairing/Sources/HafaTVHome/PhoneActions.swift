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
    case spotify = "Spotify"
    case peacock = "Peacock"
    case paramountPlus = "Paramount+"
    case starz = "Starz"
    case game = "game"

    /// The same word names the app on the TV and on a phone.
    var nativeApp: NativeApp? { NativeApp(rawValue: rawValue) }

    init?(nativeApp: NativeApp) { self.init(rawValue: nativeApp.rawValue) }

    /// A control page from before these apps refuses every answer that names one, so they are
    /// named only once `phoneActions` lists them. That comes after the control page's update.
    var namedOnlyWhenListed: Bool { [.spotify, .paramountPlus, .starz].contains(self) }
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
    static let pauseMinInterval: Duration = .seconds(1)
    static let stopAskWaitTimeout: Duration = .seconds(2)
    static let maxActiveTickets = 8
    static let lastActionRetentionMs: Int64 = 3_600_000
    static let confirmPollInterval: Duration = .milliseconds(250)
    /// A key press relies on what the daemon saw this recently, and looks for itself otherwise.
    static let keyReadingFreshness: Duration = .seconds(3)
    static let keyReadTimeout: Duration = .seconds(2)
    /// How long the TV may take to come on after somebody turned it on from the page.
    static let wakeWindow: Duration = .seconds(20)
}

/// Parsed command received over the control socket.
enum SocketCommand: Equatable, Sendable {
    case state
    case ask(what: PhoneAction)
    case go(ticket: String)
    case pause(minutes: PhonePauseMinutes)
    case resume
    case key(RemoteKey)
}

// MARK: - Wire Vocabulary

enum WireOn: String, Equatable, Sendable {
    case hafaTV
    case game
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
    /// Games start from Hafa TV's own page only.
    case notLive
    case gamesDown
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

enum WireKeyOutcome: String, Equatable, Sendable {
    case sent
    case notTaken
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

enum WireGameState: String, Equatable, Sendable {
    case down
    case ready
    case on
}

struct WireState: Equatable, Sendable, Encodable {
    let reading: WireReading
    let live: Bool
    let busy: Bool
    let actions: [String]
    let pause: WirePause?
    let last: WireResult?
    /// Left out without the game settings, because a control page from before the games refuses it.
    var game: WireGameState?
    /// The keys that make sense right now. Left out without `remoteKeys` in the settings,
    /// because a control page from before the remote refuses fields it doesn't know.
    var keys: [String]?

    private enum CodingKeys: String, CodingKey { case reading, live, busy, actions, pause, last, game, keys }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(reading, forKey: .reading)
        try c.encode(live, forKey: .live)
        try c.encode(busy, forKey: .busy)
        try c.encode(actions, forKey: .actions)
        try c.encode(pause, forKey: .pause)
        try c.encode(last, forKey: .last)
        try c.encodeIfPresent(game?.rawValue, forKey: .game)
        try c.encodeIfPresent(keys, forKey: .keys)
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
    case key(WireKeyOutcome)
    case refused(WireRefusal)

    private enum CodingKeys: String, CodingKey { case state, ticket, result, pause, key, refused }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .state(let value): try c.encode(value, forKey: .state)
        case .ticket(let value): try c.encode(value, forKey: .ticket)
        case .result(let value): try c.encode(value, forKey: .result)
        case .pause(let value): try c.encode(value, forKey: .pause)
        case .key(let value): try c.encode(value.rawValue, forKey: .key)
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

struct PhoneGameBridge: Sendable {
    let destinationURL: String
    let currentState: @Sendable () async -> WireGameState
    /// The connection is the one the phone's question was about. Another one refuses the start.
    let executePhoneStart: @Sendable (TurnHandle, ContinuousClock.Instant, PairingCoordinator) async -> Void
}

// MARK: - Optional Test Checkpoints

struct PhoneActionHooks: Sendable {
    var onAskBeforeRead: (@Sendable () async -> Void)?
    var afterGoSnapshot: (@Sendable (String) async -> Void)?
    var beforeGoTake: (@Sendable (String) async -> Void)?
    var beforeServiceTake: (@Sendable (TurnRequest) async -> Void)?
    var beforeBeginSending: (@Sendable (TurnHandle) async -> Void)?
    var afterSendingSaved: (@Sendable (TurnHandle) async -> Void)?
    var beforeIssuePass: (@Sendable (TurnHandle) async -> Void)?
    var afterLastLook: (@Sendable (TurnHandle) async -> Void)?
    var afterSend: (@Sendable (TurnHandle, Bool) async -> Void)?

    static let none = PhoneActionHooks()
}

/// Tracks at most one active read on `phoneReader` so reads never overlap on the
/// single-exchange transport, and `go` can stop and wait for any in-flight read with a limit.
private final class PhoneReadSlot: @unchecked Sendable {
    private struct Entry {
        let id: UUID
        let cancel: @Sendable () -> Void
        var waiters: [@Sendable () -> Void]
    }

    private let state = OSAllocatedUnfairLock<Entry?>(initialState: nil)

    var isBusy: Bool {
        state.withLock { $0 != nil }
    }

    func tryBegin(id: UUID, cancel: @escaping @Sendable () -> Void) -> Bool {
        state.withLock { current in
            guard current == nil else { return false }
            current = Entry(id: id, cancel: cancel, waiters: [])
            return true
        }
    }

    func finish(id: UUID) {
        let waiters: [@Sendable () -> Void] = state.withLock { current in
            guard let entry = current, entry.id == id else { return [] }
            current = nil
            return entry.waiters
        }
        for wake in waiters { wake() }
    }

    func cancelCurrent() {
        let cancelFn: (@Sendable () -> Void)? = state.withLock { $0?.cancel }
        cancelFn?()
    }

    func stopAndWait(timeout: Duration, schedule: @escaping TurnTimerScheduler) async -> Bool {
        let initialCancel: (@Sendable () -> Void)? = state.withLock { $0?.cancel }
        guard let initialCancel else { return true }
        initialCancel()
        if !isBusy { return true }

        let waitState = OSAllocatedUnfairLock<(
            done: Bool,
            cont: CheckedContinuation<Bool, Never>?,
            timer: (any TurnTimerHandle)?
        )>(initialState: (false, nil, nil))

        let resolve: @Sendable (Bool) -> Void = { idle in
            let (cont, timer): (CheckedContinuation<Bool, Never>?, (any TurnTimerHandle)?) = waitState.withLock { s in
                guard !s.done else { return (nil, nil) }
                s.done = true
                let c = s.cont
                let t = s.timer
                s.cont = nil
                s.timer = nil
                return (c, t)
            }
            timer?.cancel()
            cont?.resume(returning: idle)
        }

        return await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
                let immediate: Bool? = state.withLock { current in
                    guard var entry = current else { return true }
                    if Task.isCancelled { return false }
                    let registered: Bool = waitState.withLock { s in
                        guard !s.done else { return false }
                        s.cont = cont
                        return true
                    }
                    guard registered else { return false }
                    entry.waiters.append { resolve(true) }
                    current = entry
                    return nil
                }
                if let immediate {
                    cont.resume(returning: immediate)
                    return
                }
                let timer = schedule(timeout) {
                    resolve(false)
                }
                let shouldCancelTimer: Bool = waitState.withLock { s in
                    if s.done { return true }
                    s.timer = timer
                    return false
                }
                if shouldCancelTimer { timer.cancel() }
            }
        } onCancel: {
            resolve(false)
        }
    }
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
        let jellyfinURL: String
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
    private let configuredKeys: [RemoteKey]
    private let launcherURL: String
    private let jellyfinURL: @Sendable (String) -> String
    private let now: @Sendable () -> ContinuousClock.Instant
    private let wallNow: @Sendable () -> Date
    private let schedule: TurnTimerScheduler
    private let sleep: @Sendable (Duration) async -> Void
    private let readPause: @Sendable () throws -> Date?
    private let setPause: @Sendable (Date) throws -> Void
    private let clearPause: @Sendable () throws -> Void
    private let nextTicketID: @Sendable () -> String
    private let logLimiter: EventLogLimiter
    private let hooks: PhoneActionHooks
    private var gameBridge: PhoneGameBridge?

    private let turnTimes = OSAllocatedUnfairLock<[UInt64: ContinuousClock.Instant]>(initialState: [:])
    private let pauseIOQueue = DispatchQueue(label: "hafa.tv.pause-io", qos: .utility)
    private let pauseIOSequence = OSAllocatedUnfairLock<UInt64>(initialState: 0)
    private let phoneReadSlot = PhoneReadSlot()

    private var tvStatus: TVStatus = .unreachable
    private var connection: ActiveConnection?
    private var childActive = false
    private var lastReading: CachedReading?
    private var pauseUntil: Date?
    private var appliedPauseSeq: UInt64 = 0
    private var lastPauseChangeAt: ContinuousClock.Instant?
    private var pauseIOInFlight = false

    private var activeTickets: [String: Ticket] = [:]
    private var retiredTickets: [String: RetiredTicket] = [:]
    private var lastAskAt: ContinuousClock.Instant?
    private var inFlightAsks = 0
    /// Answers on their way from the closed question to a turn, and the service's own turn on its way.
    private var answersTaking = 0
    private var serviceTaking = false

    private var confirmingTurn: ConfirmingTurn?
    private var executionTask: Task<Void, Never>?
    private var confirmationTask: Task<Void, Never>?
    private var isShutDown = false
    /// Somebody turned the TV on from the page. Until then it may still have to be brought to Hafa TV.
    private var wakeUntil: ContinuousClock.Instant?

    init(
        gate: TurnGate,
        configuredActions: [PhoneAction],
        configuredKeys: [RemoteKey] = [],
        launcherURL: String,
        jellyfinURL: @escaping @Sendable (String) -> String,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        wallNow: @escaping @Sendable () -> Date = { Date() },
        schedule: @escaping TurnTimerScheduler = TurnGate.defaultScheduler,
        sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) },
        readPause: @escaping @Sendable () throws -> Date? = { nil },
        setPause: @escaping @Sendable (Date) throws -> Void = { _ in },
        clearPause: @escaping @Sendable () throws -> Void = {},
        nextTicketID: @escaping @Sendable () -> String = PhoneActions.randomTicketID,
        log: @escaping @Sendable (String) -> Void = log,
        hooks: PhoneActionHooks = .none,
        gameBridge: PhoneGameBridge? = nil
    ) {
        self.gate = gate
        self.configuredActions = configuredActions
        self.configuredKeys = configuredKeys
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
        self.logLimiter = EventLogLimiter(now: now, emit: log)
        self.hooks = hooks
        self.gameBridge = gameBridge
    }

    func setGameBridge(_ bridge: PhoneGameBridge?) {
        gameBridge = bridge
    }

    private func emitLog(_ word: String) {
        logLimiter.log(word)
    }

    private func runPauseIO<T: Sendable>(
        _ work: @escaping @Sendable () throws -> T
    ) async throws -> (value: T, seq: UInt64) {
        let queue = pauseIOQueue
        let seqLock = pauseIOSequence
        return try await withCheckedThrowingContinuation { cont in
            queue.async {
                do {
                    let value = try work()
                    let seq = seqLock.withLock { s -> UInt64 in
                        s &+= 1
                        return s
                    }
                    cont.resume(returning: (value, seq))
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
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
        do {
            syncPause(try readPause())
        } catch {
            // Leave cached pause unset if Pause.json cannot be read at startup.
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
            reader: tv.phoneReader ?? tv.reader,
            jellyfinURL: jellyfinURL(tv.local ?? "")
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

    /// Someone has the "are you sure" question open on a phone, or just asked. Tickets last 15 s.
    var isDeciding: Bool {
        let current = now()
        return inFlightAsks > 0 || answersTaking > 0 || activeTickets.values.contains { $0.expiresAt > current }
    }

    /// The service's own turn, unless somebody is deciding. Taking a turn closes every open question,
    /// so no new one may start between the look and the turn. That phone hears "busy" at once.
    func takeUnlessDeciding(_ request: TurnRequest) async -> TurnTakeResult? {
        guard !isDeciding else { return nil }
        serviceTaking = true
        defer { serviceTaking = false }
        if let hook = hooks.beforeServiceTake { await hook(request) }
        return await gate.take(request)
    }

    var needsPairingDetected: Bool {
        tvStatus == .needsPairing
    }

    func shutdown() async {
        isShutDown = true
        activeTickets.removeAll()
        retiredTickets.removeAll()
        confirmingTurn = nil
        phoneReadSlot.cancelCurrent()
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
            return await handlePause(minutes: minutes)
        case .resume:
            return await handleResume()
        case .key(let key):
            return await handleKey(key)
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
        let gameState: WireGameState? = if let bridge = gameBridge {
            await bridge.currentState()
        } else {
            nil
        }
        let isLive = currentIsLive(activeTurn: snap.activeTurn, gameOn: gameState == .on)
        let reading = currentWireReading(isLive: isLive, current: current)
        let actions = effectiveActions().map(\.rawValue)
        let pause = currentWirePause()
        let last = formatLastAction(
            snap.lastPhoneAction,
            monotonicUpdatedAt: snap.lastPhoneActionMonotonic,
            current: current,
            includeExpired: false
        )

        return .state(WireState(
            reading: reading,
            live: isLive,
            busy: busy,
            actions: actions,
            pause: pause,
            last: last,
            game: gameState,
            keys: configuredKeys.isEmpty ? nil : effectiveKeys().map(\.rawValue)
        ))
    }

    // MARK: - key

    /// One press of the TV's own remote, sent at most once. Everybody's key goes through here one at a time,
    /// and a press that can't go out now is refused, never kept for later.
    private func handleKey(_ key: RemoteKey) async -> SocketResponse {
        func refuse(_ why: WireRefusal) -> SocketResponse {
            emitLog("phoneKeyRefused")
            return .refused(why)
        }
        guard !isShutDown else { return refuse(.failed) }
        guard configuredKeys.contains(key) else { return refuse(.notListed) }
        if tvStatus == .needsPairing { return refuse(.needsPairing) }
        guard tvStatus == .connected, let conn = connection else { return refuse(.unreachable) }

        if lastReading.map({ now() >= $0.arrivedAt + PhoneActionLimits.keyReadingFreshness }) ?? true {
            switch await readWithTimeout(reader: conn.reader, timeout: PhoneActionLimits.keyReadTimeout) {
            case .success(let observation):
                let screen = classify(observation.reading, registry: conn.registry, home: conn.home,
                                      launcher: launcherURL, jellyfin: conn.jellyfinURL,
                                      games: gameBridge?.destinationURL)
                await recordObservation(screen: screen, observation: observation, registry: conn.registry)
            case .failure(let error):
                if let failure = error as? PairingFailure, [.pairingRejected, .forgetRequired].contains(failure) {
                    noteNeedsPairing()
                    return refuse(.needsPairing)
                }
                return refuse((error as? PairingFailure) == .busy ? .busy : .unreachable)
            }
        }
        guard let reading = lastReading else { return refuse(.unreachable) }
        switch reading.screen {
        case .unreachable: return refuse(.unreachable)
        case .off: guard key == .powerOn else { return refuse(.off) }
        default: guard key != .powerOn else { return refuse(.alreadyOpen) }
        }

        guard let pass = await gate.takeKey(alongsideSent: key.isVolume) else { return refuse(.busy) }
        guard !isShutDown, !Task.isCancelled, tvStatus == .connected, connection?.id == conn.id else {
            await gate.finishKey(pass)
            return refuse(.unreachable)
        }
        let result = await conn.coordinator.press(key, on: conn.target, window: pass)
        await gate.finishKey(pass)
        if result == .pairingRejected || result == .notSent(.forgetRequired) { noteNeedsPairing() }

        switch result {
        case .sent, .uncertain:
            // Whoever presses something else after turning the TV on is choosing for themselves.
            if !key.isVolume { wakeUntil = nil }
            if key == .powerOn { await prepareWake() }
            emitLog(result == .sent ? "phoneKeySent" : "phoneKeyUncertain")
            return .key(result == .sent ? .sent : .mayHaveSent)
        case .notTaken:
            emitLog("phoneKeyNotTaken")
            return .key(.notTaken)
        case .pairingRejected:
            return refuse(.needsPairing)
        case .notSent(let reason):
            switch reason {
            case .busy: return refuse(.busy)
            case .forgetRequired: return refuse(.needsPairing)
            case .storageUnavailable: return refuse(.failed)
            default: return refuse(.unreachable)
            }
        }
    }

    /// Turning the TV on brings Hafa TV up, so like Return it ends a pause and gives back every try.
    private func prepareWake() async {
        wakeUntil = now() + PhoneActionLimits.wakeWindow
        let clearer = clearPause
        do {
            let (_, seq) = try await runPauseIO { try clearer() }
            if seq > appliedPauseSeq {
                appliedPauseSeq = seq
                pauseUntil = nil
            }
        } catch {
            emitLog("phonePauseFailed")
        }
        await gate.resetAutomaticTries()
    }

    /// `true` once, for the first reading of a TV that is on again after somebody turned it on from the page.
    /// Whatever that reading shows ends it. Anything seen later may be somebody's choice.
    func justWoke(_ reading: PanelReading) -> Bool {
        guard let until = wakeUntil else { return false }
        let inTime = now() < until
        if inTime, reading == .off || reading == .unknown { return false }
        wakeUntil = nil
        return inTime
    }

    private func effectiveKeys() -> [RemoteKey] {
        guard tvStatus == .connected, let screen = lastReading?.screen, screen != .unreachable else { return [] }
        return configuredKeys.filter { ($0 == .powerOn) == (screen == .off) }
    }

    // MARK: - pause / resume

    private func handlePause(minutes: PhonePauseMinutes) async -> SocketResponse {
        guard !isShutDown else { return .refused(.failed) }
        let current = now()
        if pauseIOInFlight || (lastPauseChangeAt.map { current < $0 + PhoneActionLimits.pauseMinInterval } ?? false) {
            emitLog("phonePauseFailed")
            return .refused(.failed)
        }
        lastPauseChangeAt = current
        pauseIOInFlight = true
        defer { pauseIOInFlight = false }

        let until = wallNow().addingTimeInterval(Double(minutes.rawValue) * 60)
        let writer = setPause
        do {
            let (_, seq) = try await runPauseIO {
                try writer(until)
            }
            if seq > appliedPauseSeq {
                appliedPauseSeq = seq
                pauseUntil = until
            }
            emitLog("phonePauseSet")
            let leftMs = Self.wholeMilliseconds(until.timeIntervalSince(wallNow()))
            return .pause(WirePause(left: max(1, leftMs)))
        } catch {
            emitLog("phonePauseFailed")
            return .refused(.failed)
        }
    }

    private func handleResume() async -> SocketResponse {
        guard !isShutDown else { return .refused(.failed) }
        let current = now()
        if pauseIOInFlight || (lastPauseChangeAt.map { current < $0 + PhoneActionLimits.pauseMinInterval } ?? false) {
            emitLog("phonePauseFailed")
            return .refused(.failed)
        }
        lastPauseChangeAt = current
        pauseIOInFlight = true
        defer { pauseIOInFlight = false }

        let clearer = clearPause
        do {
            let (_, seq) = try await runPauseIO {
                try clearer()
            }
            if seq > appliedPauseSeq {
                appliedPauseSeq = seq
                pauseUntil = nil
            }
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
        guard configuredActions.contains(what), what != .game || gameBridge != nil else {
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
        if what == .game, let bridge = gameBridge {
            let currentGame = await bridge.currentState()
            if currentGame == .on {
                emitLog("phoneAskRefused")
                return .refused(.alreadyOpen)
            }
            if currentGame != .ready {
                emitLog("phoneAskRefused")
                return .refused(.gamesDown)
            }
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
        if initialSnap.activeTurn != nil || initialSnap.restartHoldActive || serviceTaking {
            emitLog("phoneAskRefused")
            return .refused(.busy)
        }
        if inFlightAsks > 0 || phoneReadSlot.isBusy {
            emitLog("phoneAskRefused")
            return .refused(.tooSoon)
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
        wakeUntil = nil // Somebody is choosing what to open.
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
            if let pairingError = error as? PairingFailure {
                if pairingError == .pairingRejected || pairingError == .forgetRequired {
                    noteNeedsPairing()
                    emitLog("phoneAskRefused")
                    return .refused(.needsPairing)
                }
                if pairingError == .busy {
                    emitLog("phoneAskRefused")
                    return .refused(.tooSoon)
                }
            }
            emitLog("phoneAskRefused")
            // A turn that opened during the read stopped it. The TV is fine.
            let snap = await gate.snapshot()
            let interrupted = snap.activeTurn != nil || snap.restartHoldActive || snap.turnCount != startTurnCount
            return .refused(interrupted ? .busy : .unreachable)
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
            jellyfin: currentConn.jellyfinURL,
            games: gameBridge?.destinationURL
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

        let afterGame: WireGameState? = if let bridge = gameBridge {
            await bridge.currentState()
        } else {
            nil
        }
        if what == .game {
            if afterGame == .on {
                emitLog("phoneAskRefused")
                return .refused(.alreadyOpen)
            }
            if afterGame != .ready {
                emitLog("phoneAskRefused")
                return .refused(.gamesDown)
            }
        }

        if let targetApp = what.nativeApp,
           case .smartCast(.app(let observed)) = observation.reading,
           let mapping = currentConn.registry.mapping(for: targetApp),
           mapping.readback.contains(observed) {
            emitLog("phoneAskRefused")
            return .refused(.alreadyOpen)
        }

        let isLive = (screen == .launcher) && observation.identity.isPresent && childActive &&
            afterSnap.activeTurn == nil && afterGame != .on
        if what == .game && !isLive {
            emitLog("phoneAskRefused")
            return .refused(.notLive)
        }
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
        if let hook = hooks.afterGoSnapshot {
            await hook(ticketID)
        }
        let current = now()
        reconcileTickets(turnCount: snap.turnCount, current: current)

        // Row 1: ID of the current or last phone action.
        if let last = snap.lastPhoneAction, last.id == ticketID,
           let result = formatLastAction(
               last,
               monotonicUpdatedAt: snap.lastPhoneActionMonotonic,
               current: current,
               includeExpired: true
           ) {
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
            answersTaking += 1
            defer { answersTaking -= 1 }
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

            if let hook = hooks.beforeGoTake {
                await hook(ticketID)
            }

            switch await gate.take(.phone(action: ticket.what.rawValue), id: ticket.id) {
            case .taken(let handle):
                guard handle.turnNumber == ticket.turnCount + 1 else {
                    _ = await gate.refuse(for: handle, reason: .changed)
                    cancelAllActiveTickets(reason: .changed, at: now())
                    emitLog("phoneGoNotSent")
                    return .result(WireResult(
                        id: ticket.id,
                        what: ticket.what.rawValue,
                        outcome: .changed,
                        pauseEnded: false,
                        age: 0
                    ))
                }
                cancelAllActiveTickets(reason: .changed, at: now())
                emitLog("phoneGoStarted")
                executionTask = Task(priority: .utility) { [weak self] in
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
                    id: ticketID, what: ticket.what, outcome: .changed, retiredAt: now()
                )
                return .result(WireResult(
                    id: ticketID, what: ticket.what.rawValue, outcome: .busy, pauseEnded: false, age: 0
                ))

            case .refused(.duplicateID):
                if let existing = await gate.phoneActionEntry(for: ticketID),
                   let result = formatLastAction(
                       existing.record,
                       monotonicUpdatedAt: existing.monotonicUpdatedAt,
                       current: now(),
                       includeExpired: true
                   ) {
                    return .result(result)
                }
                return .result(WireResult(
                    id: ticketID, what: nil, outcome: .mayHaveSent, pauseEnded: false, age: 0
                ))

            case .refused:
                retiredTickets[ticketID] = RetiredTicket(
                    id: ticketID, what: ticket.what, outcome: .notSent, retiredAt: now()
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

        // Recheck gate before Row 5 so a concurrent `go` with the same ID that just took the turn
        // reports Row 1 instead of `mayHaveSent`.
        if let existing = await gate.phoneActionEntry(for: ticketID),
           let result = formatLastAction(
               existing.record,
               monotonicUpdatedAt: existing.monotonicUpdatedAt,
               current: now(),
               includeExpired: true
           ) {
            return .result(result)
        }
        if let retired = retiredTickets[ticketID] {
            let ageMs = Self.wholeMilliseconds(retired.retiredAt.duration(to: now()))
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
        // 0. Stop any in-flight `ask` (or leftover confirm) read on `phoneReader` and wait for it
        // with a limit before anything else, including ending Return's pause.
        let readerIdle = await phoneReadSlot.stopAndWait(
            timeout: PhoneActionLimits.stopAskWaitTimeout,
            schedule: schedule
        )
        guard !Task.isCancelled, !isShutDown else { return }
        guard readerIdle else {
            _ = await gate.refuse(for: handle, reason: .failed)
            emitLog("phoneGoNotSent")
            return
        }

        // 1. Return and starting a game end any pause once they have the turn, before beginSending.
        if ticket.what == .return || ticket.what == .game {
            let reader = readPause
            let clearer = clearPause
            let wallClock = wallNow
            let hadActivePause: Bool
            let completedSeq: UInt64
            do {
                let result = try await runPauseIO {
                    let currentPause = try reader()
                    let active = (currentPause ?? .distantPast) > wallClock()
                    try clearer()
                    return active
                }
                hadActivePause = result.value
                completedSeq = result.seq
            } catch {
                emitLog("phonePauseFailed")
                _ = await gate.refuse(for: handle, reason: .failed)
                emitLog("phoneGoNotSent")
                return
            }
            if completedSeq > appliedPauseSeq {
                appliedPauseSeq = completedSeq
                pauseUntil = nil
            }
            if hadActivePause {
                _ = await gate.markPauseEnded(for: handle)
                emitLog("phonePauseCleared")
            }
            if ticket.what == .return {
                await gate.resetAutomaticTries()
            }
        }

        if now() >= ticket.expiresAt {
            _ = await gate.refuse(for: handle, reason: .timedOut)
            emitLog("phoneGoNotSent")
            return
        }

        if ticket.what == .game {
            guard configuredActions.contains(.game), let bridge = gameBridge else {
                _ = await gate.refuse(for: handle, reason: .refused)
                emitLog("phoneGoNotSent")
                return
            }
            if let hook = hooks.beforeBeginSending {
                await hook(handle)
            }
            guard !Task.isCancelled, !isShutDown else { return }
            await bridge.executePhoneStart(handle, ticket.expiresAt, conn.coordinator)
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

        // 4. The last look: power, input, then current app (exclusively on `phoneReader`).
        let observation: PanelObservation
        do {
            observation = try await readObservedExclusive(reader: conn.reader)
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
            jellyfin: conn.jellyfinURL,
            games: gameBridge?.destinationURL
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

        if let hook = hooks.beforeIssuePass {
            await hook(handle)
        }

        // Recheck connection right before issuing the pass, with nothing awaited in between.
        guard !Task.isCancelled, !isShutDown,
              tvStatus == .connected,
              self.connection?.id == conn.id else {
            _ = await gate.refuse(for: handle, reason: .failed)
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
        guard tvStatus == .connected, self.connection?.id == conn.id else {
            _ = await gate.refuse(for: handle, reason: .failed)
            emitLog("phoneGoNotSent")
            return
        }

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
        confirmationTask = Task(priority: .utility) { [weak self] in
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
                let obs = try await readObservedExclusive(reader: conn.reader)
                let screen = classify(
                    obs.reading,
                    registry: conn.registry,
                    home: conn.home,
                    launcher: launcherURL,
                    jellyfin: conn.jellyfinURL,
                    games: gameBridge?.destinationURL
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
            confirmationTask?.cancel()
            confirmationTask = nil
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
            if action == .game { return gameBridge != nil }
            guard let app = action.nativeApp, let conn = connection else { return false }
            return conn.registry.mapping(for: app) != nil
        }
    }

    private func currentIsLive(activeTurn: ActiveTurnInfo?, gameOn: Bool = false) -> Bool {
        guard tvStatus == .connected,
              !gameOn,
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
        case .game: return (.game, nil)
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
            guard !action.namedOnlyWhenListed || configuredActions.contains(action),
                  let native = action.nativeApp,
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

    private func formatLastAction(
        _ record: PhoneActionRecord?,
        monotonicUpdatedAt: ContinuousClock.Instant?,
        current: ContinuousClock.Instant,
        includeExpired: Bool
    ) -> WireResult? {
        guard let record else { return nil }
        let ageMs: Int64
        if let mono = monotonicUpdatedAt {
            ageMs = Self.wholeMilliseconds(mono.duration(to: current))
        } else {
            let interval = wallNow().timeIntervalSince(record.updatedAt)
            if interval.isNaN || interval < 0 {
                // Saved date from the future (or NaN) counts as an hour old.
                ageMs = PhoneActionLimits.lastActionRetentionMs
            } else {
                ageMs = Self.wholeMilliseconds(interval)
            }
        }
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

    private func readObservedExclusive(reader: PanelReader) async throws -> PanelObservation {
        let slotID = UUID()
        let taskHolder = OSAllocatedUnfairLock<Task<PanelObservation, Error>?>(initialState: nil)
        let cancel: @Sendable () -> Void = {
            taskHolder.withLock { $0 }?.cancel()
        }
        guard phoneReadSlot.tryBegin(id: slotID, cancel: cancel) else {
            throw PairingFailure.busy
        }
        let slot = phoneReadSlot
        let task = Task<PanelObservation, Error>(priority: .utility) {
            defer { slot.finish(id: slotID) }
            return try await reader.readObserved()
        }
        taskHolder.withLock { $0 = task }
        if Task.isCancelled {
            task.cancel()
        }
        return try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
    }

    private func readWithTimeout(
        reader: PanelReader,
        timeout: Duration
    ) async -> Result<PanelObservation, Error> {
        let slotID = UUID()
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

        let cancelAll: @Sendable () -> Void = {
            resolve(.failure(PairingFailure.cancelled))
        }
        guard phoneReadSlot.tryBegin(id: slotID, cancel: cancelAll) else {
            return .failure(PairingFailure.busy)
        }

        let slot = phoneReadSlot
        return await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                let timer = schedule(timeout) {
                    resolve(.failure(PairingFailure.unavailable))
                }
                let task = Task(priority: .utility) {
                    defer { slot.finish(id: slotID) }
                    do {
                        let obs = try await reader.readObserved()
                        slot.finish(id: slotID) // Before the answer, or the next question may still find it taken.
                        resolve(.success(obs))
                    } catch {
                        slot.finish(id: slotID)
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
                }
            }
        } onCancel: {
            resolve(.failure(PairingFailure.cancelled))
        }
    }

    /// The largest whole number JavaScript keeps exactly. The control server refuses more.
    static let mostMilliseconds: Int64 = 9_007_199_254_740_991

    static func wholeMilliseconds(_ duration: Duration) -> Int64 {
        guard duration > .zero else { return 0 }
        let secs = duration.components.seconds
        let msFromAtto = duration.components.attoseconds / 1_000_000_000_000_000
        let (secMs, mulOverflow) = secs.multipliedReportingOverflow(by: 1000)
        if mulOverflow { return mostMilliseconds }
        let (total, addOverflow) = secMs.addingReportingOverflow(msFromAtto)
        if addOverflow { return mostMilliseconds }
        return min(max(0, total), mostMilliseconds)
    }

    static func wholeMilliseconds(_ interval: TimeInterval) -> Int64 {
        guard !interval.isNaN, interval > 0 else { return 0 }
        let scaled = (interval * 1000).rounded(.down)
        guard scaled < Double(mostMilliseconds) else { return mostMilliseconds }
        return Int64(scaled)
    }
}
