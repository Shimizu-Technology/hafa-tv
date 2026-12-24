import Foundation
import HafaTVOperator
import HafaTVOperatorPairing
import HafaTVPairing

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
                    remoteKeysIgnored: Bool = false) -> String {
        let live = abs(updated.timeIntervalSinceNow) < 35
        let value = live ? screen : .unreachable
        let takeover = takeover(live: live, paused: paused)
        let suffix = (phoneActionsIgnored ? " phoneActions=ignored" : "") + (remoteKeysIgnored ? " remoteKeys=ignored" : "")
        return "paired=\(paired ? "yes" : "no") reachable=\(value == .unreachable ? "no" : "yes") " +
               "power=\(value.power) app=\(value.rawValue) takeover=\(takeover) host=\(live && listening ? "listening" : "down")\(suffix)"
    }

    func printStatus(paired: Bool, paused: Bool, phoneActionsIgnored: Bool = false, remoteKeysIgnored: Bool = false) {
        print(statusLine(paired: paired, paused: paused, phoneActionsIgnored: phoneActionsIgnored,
                         remoteKeysIgnored: remoteKeysIgnored))
    }
}

/// Process only fresh revisions from our own child. The two TLS notices
/// carry no authority and do not consume an operator revision.
@MainActor
final class HostFeed {
    private(set) var event: HostEvent?
    private(set) var failed = false
    private var revision = 0
    private var sleeper: Task<Void, Never>?

    // A fresh pipe revision interrupts the poll timer, including launchPending.
    // Never sleep past an unhandled revision.
    func wait(
        after handled: Int,
        for delay: TimeInterval,
        sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
    ) async {
        guard !failed, revision == handled, delay > 0 else { return }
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
        if let next = try? HostEvent(line: data) {
            if next == event { return }
            guard next.revision == revision + 1 else { failed = true; return }
            event = next
            revision = next.revision
        } else { failed = true }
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
        phoneHooks: PhoneActionHooks = .none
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
    }

    static func live(_ config: Configuration) -> DaemonRuntime {
        let launcherURL = "https://\(config.settings.hostname):8754/"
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
            socketConfig: config.controlSocketConfig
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

    convenience init(_ config: Configuration) {
        let gate = config.makeTurnGate()
        self.init(gate: gate, runtime: .live(config))
    }

    init(gate: TurnGate, runtime: DaemonRuntime) {
        self.gate = gate
        self.runtime = runtime
        self.origin = runtime.now()
        self.phoneActions = PhoneActions(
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
        let feed = HostFeed()
        let listener = Task {
            for await output in stream { feed.consume(output) }
            feed.consume(.closed)
        }
        let result: Result<Void, Error>
        do { try await control(tv, child: child, feed: feed); result = .success(()) }
        catch { result = .failure(error) }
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
                              launcher: runtime.launcherURL, jellyfin: runtime.jellyfinURL(tv.local ?? ""))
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
            switch await gate.take(request) {
            case .refused(.storageUnavailable):
                reportStorageBlocked(true)
                try? publish(seen, .storageBlocked, listening: true)
                return false
            case .refused:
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
            // Another input has no app to identify.
            let known = expected == .otherInput || observation.identity.isPresent
            guard screen == expected, known, allowed, wanted,
                  !feed.failed, await tv.coordinator.isConnected,
                  let pass = await gate.issuePass(for: handle, readingArrivedAt: observation.arrivedAt) else {
                let reason: TurnRefusalReason = !allowed ? .refused :
                    (screen != expected || !known || !wanted ? .changed : .timedOut)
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
                guard !feed.failed, await tv.coordinator.isConnected else { throw HomeError.child }
                if let event = feed.event, event.revision != handled {
                    handled = event.revision
                    await phoneActions.noteChildActive(event.state == .active)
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
                if opening == nil, elapsed() >= nextPoll, let revision = feed.event?.revision {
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
                        // Poll start times keep the confirming read one dwell apart
                        // even when individual SmartCast requests take variable time.
                        let blocked = paused || !ready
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
                            pageActive: event?.state == .active,
                            childBusy: !ready || event?.state == .confirmedJellyfin,
                            turnOpen: gateSnap.activeTurn != nil || gateSnap.restartHoldActive,
                            deciding: await phoneActions.isDeciding,
                            paused: paused
                        )
                        let recoveryDue = recovery.isDue(look, at: elapsed())
                        await gate.noteLeftOnHome(recovery.leftOnHome)
                        if recovery.shouldRetryFromHome(
                            look, triesSpent: gateSnap.spentAutomaticTries >= TurnLimits.maxAutomaticTries, at: elapsed()
                        ) {
                            await gate.resetAutomaticTries()
                        }
                        nextPoll = pollStart + ((confirmingHomeTurn != nil || confirmingPhone) ? 0.25 : watcher.interval)

                        if watcher.shouldNormalize(screen, at: elapsed(), paused: blocked) {
                            _ = try await reopenHome(
                                .powerOnReopen, from: .bootHome, seen: screen,
                                message: "Vizio Home in power-on state. Reopening it before Hafa TV."
                            )
                        } else if !blocked, await phoneActions.wakeNeedsHome(screen) {
                            let sent = try await reopenHome(
                                .powerOnReopen, from: screen, seen: screen,
                                message: "Turned on from the control page. Opening Vizio Home before Hafa TV."
                            )
                            if sent { await phoneActions.noteWakeHomeSent() }
                        } else if recoveryDue {
                            // Only this child's page counts: any newer revision is a page or a choice.
                            let sent = try await reopenHome(
                                .pageRecovery, from: .launcher, seen: screen,
                                message: "Hafa TV's page is gone. Opening it again.",
                                stillWanted: { [phoneActions] in
                                    let deciding = await phoneActions.isDeciding
                                    return !deciding && feed.event?.revision == revision
                                }
                            )
                            if !sent { recovery.recordRefused(at: elapsed()) }
                        } else if launch, !recovery.holdsLaunch(deciding: look.deciding) {
                            switch await gate.take(.automaticReturn) {
                            case .refused(.storageUnavailable):
                                reportStorageBlocked(true)
                                try? publish(screen, .storageBlocked, listening: true)
                            case .refused:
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
