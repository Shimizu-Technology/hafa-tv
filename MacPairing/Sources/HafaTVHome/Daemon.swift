import Foundation
import HafaTVOperator
import HafaTVOperatorPairing
import HafaTVPairing

private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

struct Report: Codable, Equatable {
    enum Mode: String, Codable { case watching, paused, reconnecting, repair, journalBlocked, stopped }
    let screen: Screen
    let mode: Mode
    let listening: Bool
    var updated = Date()

    func takeover(live: Bool, paused: Bool) -> String {
        switch mode {
        case .repair: "re-pair needed"
        case .reconnecting, .journalBlocked, .stopped: mode.rawValue
        case .watching, .paused: !live ? "stopped" : paused ? "paused" : "watching"
        }
    }

    func printStatus(paired: Bool, paused: Bool) {
        let live = abs(updated.timeIntervalSinceNow) < 35
        let value = live ? screen : .unreachable
        let takeover = takeover(live: live, paused: paused)
        print("paired=\(paired ? "yes" : "no") reachable=\(value == .unreachable ? "no" : "yes") " +
              "power=\(value.power) app=\(value.rawValue) takeover=\(takeover) host=\(live && listening ? "listening" : "down")")
    }
}

/// Process only fresh revisions from our own child. The two TLS notices
/// carry no authority and do not consume an operator revision.
@MainActor
final class HostFeed {
    private(set) var event: HostEvent?
    private(set) var escape: Int?
    private(set) var probeHandoffSent = false
    private(set) var failed = false
    private var revision = 0
    private var sleeper: Task<Void, Never>?

    // A fresh pipe revision interrupts the poll timer, including launchPending
    // after a durable journal write. Never sleep past an unhandled revision.
    func wait(after handled: Int, for delay: TimeInterval) async {
        guard !failed, revision == handled, delay > 0 else { return }
        let task = Task<Void, Never> { try? await Task.sleep(for: .seconds(delay)) }
        sleeper = task
        await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        sleeper = nil
    }

    private static func escapeLine(_ revision: Int) -> Data {
        Data("{\"revision\":\(revision),\"state\":\"vizioHome\"}".utf8)
    }

    func resetProbeHandoffNotice() { probeHandoffSent = false }

    func consume(_ output: HostOutput) {
        let previous = revision
        defer { if failed || revision != previous { sleeper?.cancel() } }
        guard !failed, case .line(let data) = output else { failed = true; return }
        if data == Data(#"{"notice":"tlsReloaded"}"#.utf8) { log("Launcher certificate reloaded."); return }
        if data == Data(#"{"notice":"tlsRetained"}"#.utf8) { log("Certificate reload failed. Previous context retained."); return }
        if data == Data(#"{"notice":"probeHandoffSent"}"#.utf8) { probeHandoffSent = true; sleeper?.cancel(); return }
        if let escape, data == Self.escapeLine(escape) { return }
        if let next = try? HostEvent(line: data) {
            if next == event { return }
            guard next.revision == revision + 1 else { failed = true; return }
            event = next
            escape = nil
            revision = next.revision
        } else if data == Self.escapeLine(revision + 1) {
            revision += 1
            escape = revision
            event = nil
        } else { failed = true }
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
    let config: Configuration
    var watcher = Watcher()
    private let statusCleaner = NowStatusCleaner()
    private var report: Report?
    private var lastMessage = ""

    init(_ config: Configuration) { self.config = config }

    private func publish(_ screen: Screen, _ mode: Report.Mode, listening: Bool) throws {
        let value = Report(screen: screen, mode: mode, listening: listening)
        if let report, report.mode == mode, report.screen == screen, report.listening == listening,
           abs(report.updated.timeIntervalSinceNow) < 15 { return }
        if report?.screen != screen || report?.mode != mode {
            log("TV \(screen.rawValue), takeover \(mode.rawValue).")
        }
        try config.state.save(value, to: "Status.json")
        report = value
    }

    private func session() async throws {
        do {
            let connection = try await config.connect(daemon: true)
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
            _ = try await config.find()
            throw HomeError.offline
        }
    }

    private func latch(_ mode: Report.Mode, message: String) async {
        log(message)
        try? publish(.unreachable, mode, listening: false)
        // Stay up for launchd without restarting the host or retrying the TV.
        while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
    }

    func run() async {
        while !Task.isCancelled {
            do { try await session() }
            catch {
                if Task.isCancelled { break }
                if case HomeError.journalBlocked = error {
                    await latch(.journalBlocked, message: diagnostic(error))
                    break
                }
                if let e = error as? PairingFailure, [.forgetRequired, .pairingRejected].contains(e) {
                    watcher.stopForRepair()
                    await latch(.repair, message: "re-pair needed")
                    break
                }
                let message = diagnostic(error)
                if message != lastMessage { log(message); lastMessage = message }
                _ = watcher.shouldLaunch(.unreachable, at: now, paused: false)
                try? publish(.unreachable, .reconnecting, listening: false)
                try? await Task.sleep(for: .seconds(watcher.interval))
            }
        }
        try? publish(.unreachable, .stopped, listening: false)
    }

    private func serve(_ tv: Connection) async throws {
        let child = FavoritesHost(configuration: try config.host(for: tv.location.address, target: tv.target),
                                  coordinator: tv.coordinator, context: tv.context, generation: 1)
        let stream = try child.launch()
        let feed = HostFeed()
        let listener = Task {
            for await output in stream { feed.consume(output) }
            feed.consume(.closed)
        }
        let result: Result<Void, Error>
        do { try await control(tv, child: child, feed: feed); result = .success(()) }
        catch { result = .failure(error) }
        _ = child.send(OperatorAction.stop.line(revision: 0))
        await child.close()
        let currentConfig = config
        statusCleaner.trigger { currentConfig.clearNowStatus() }
        listener.cancel()
        await listener.value
        try result.get()
    }

    private func read(_ tv: Connection) async throws -> Screen {
        let settings = config.settings
        let reading = try await tv.reader.poll()
        guard await tv.coordinator.isConnected else { throw HomeError.child }
        return classify(reading, registry: tv.context.registry, home: tv.home,
                        launcher: "https://\(settings.hostname):8754/",
                        jellyfin: "http://\(settings.localAddress):8753/web/index.html")
    }

    private func control(_ tv: Connection, child: FavoritesHost, feed: HostFeed) async throws {
        var handled = 0, started = false, nextPoll = now
        var opening: TimeInterval?
        var firstHomePoll: TimeInterval?
        var accepted: TimeInterval?
        func ms(_ start: TimeInterval, _ end: TimeInterval) -> Int {
            Int(((end - start) * 1000).rounded())
        }
        let startup = now
        var checkEscape: TimeInterval?
        var escape = EscapePause()
        func send(_ action: OperatorAction, _ revision: Int) throws {
            guard child.send(action.line(revision: revision)) else { throw HomeError.child }
        }

        while !Task.isCancelled {
            guard !feed.failed, await tv.coordinator.isConnected else { throw HomeError.child }
            if let revision = feed.escape, handled != revision {
                handled = revision
                try config.pause(EscapePause.minutes)
                escape.requested()
                log("Vizio Home requested. Takeover paused until the TV leaves Vizio Home (at most \(EscapePause.minutes) minutes).")
                let screen = try await read(tv)
                if screen == .launcher || screen == .web {
                    let result = await tv.coordinator.openRecordedHome(on: tv.target, window: .init(deadline: .now + .seconds(4)))
                    try checkDispatch(result)
                    if result.mayHaveReachedTV { checkEscape = now + 10 }
                }
                nextPoll = screen == .unknown ? now + 2 : now
            }
            if let event = feed.event, event.revision != handled {
                handled = event.revision
                switch event.state {
                case .failed: throw HomeError.child
                case .warning:
                    guard event.set == .selected else { throw HomeError.journalBlocked }
                    log("Previous dispatch unconfirmed. No choice will be replayed.")
                    opening = nil
                    try send(.acknowledge, handled)
                case .launchPending:
                    guard let requested = opening else { throw HomeError.child }
                    let pending = now
                    let screen = try await read(tv)
                    if screen == .unknown { nextPoll = now + 2 }
                    let allowed = try !config.paused()
                    let result: LauncherDispatch
                    let checked = now
                    if screen == .home, allowed, !feed.failed, now - requested < 6, feed.event == event {
                        result = await tv.coordinator.openLauncher(on: tv.target,
                            window: LaunchWindow(deadline: .now + .seconds(2)))
                    } else { result = .notSent(.cancelled) }
                    let replied = now
                    try checkDispatch(result)
                    if result == .acceptedByTV {
                        accepted = replied
                        log("Takeover ms: child=\(ms(requested, pending)) recheck=\(ms(pending, checked)) TV=\(ms(checked, replied)).")
                    }
                    let action = result == .acceptedByTV ? "launchAccepted" : "launchNotSent"
                    guard child.send(Data("{\"action\":\"\(action)\",\"revision\":\(handled)}\n".utf8)) else {
                        throw HomeError.child
                    }
                    opening = nil
                case .comparing:
                    if let accepted { log("TV acceptance to signed focus: \(ms(accepted, now)) ms.") }
                    nextPoll = now
                case .confirmingJellyfin: nextPoll = now
                case .active:
                    watcher.activated()
                    if let accepted { log("Signed launcher active \(ms(accepted, now)) ms after acceptance.") }
                    accepted = nil
                case .confirmedJellyfin: log("Jellyfin index served to TV. Web runtime observed. Playback unknown.")
                case .nativeVerified: log("Recorded app observed after dispatch.")
                case .nativeNotSent: log("Native command not sent.")
                case .nativeAlreadyOpen: log("Recorded app already open.")
                default: break
                }
            }
            if opening.map({ now - $0 > 10 }) == true { throw HomeError.child }
            if feed.event == nil && feed.escape == nil && now - startup > 15 { throw HomeError.child }
            if opening == nil, now >= nextPoll, let revision = feed.event?.revision ?? feed.escape {
                let event = feed.event
                let pollStart = now
                let screen = try await read(tv)
                var paused = try config.paused()
                if !paused { escape.clear() }
                if paused, escape.shouldResume(after: screen) {
                    try config.state.remove("Pause.json")
                    paused = false
                    log("Left Vizio Home. Takeover resumed.")
                }
                try publish(screen, paused ? .paused : .watching, listening: true)
                lastMessage = ""
                let onHome = screen == .home || screen == .bootHome
                if let until = checkEscape, onHome || now >= until {
                    log(onHome ? "Vizio Home observed." : "Vizio Home unconfirmed.")
                    checkEscape = nil
                }
                // Never let a read started in a previous revision verify a
                // newer handoff or dispatch a stale launcher request.
                guard revision == (feed.event?.revision ?? feed.escape), !feed.failed else { continue }
                if let event, event.state == .comparing || event.state == .confirmingJellyfin {
                    if event.state == .comparing, screen.canMatchLauncher {
                        try send(.match, revision)
                    } else if event.state == .confirmingJellyfin, screen == .web || screen == .jellyfin {
                        try send(.confirmJellyfin, revision)
                    }
                    nextPoll = pollStart + (screen == .unknown ? 0.5 : 0.25)
                } else {
                    let ready = feed.escape != nil || [.idle, .active, .pageEnded, .ended, .acknowledged,
                        .nativeVerified, .nativeNotSent, .nativeAlreadyOpen, .confirmedJellyfin].contains(event?.state)
                    // Poll start times keep the confirming read one dwell apart
                    // even when individual SmartCast requests take variable time.
                    let blocked = paused || !ready
                    if !onHome || blocked { firstHomePoll = nil }
                    else if firstHomePoll == nil { firstHomePoll = pollStart }
                    let launch = watcher.shouldLaunch(screen, at: pollStart, paused: blocked)
                    nextPoll = pollStart + watcher.interval
                    if watcher.shouldNormalize(screen, at: now, paused: blocked) {
                        log("Vizio Home in power-on state. Reopening it before Hafa TV.")
                        try checkDispatch(await tv.coordinator.openRecordedHome(on: tv.target,
                            window: .init(deadline: .now + .seconds(4))))
                        nextPoll = now
                    } else if launch {
                        if let firstHomePoll { log("First Home poll to launcher request: \(ms(firstHomePoll, now)) ms.") }
                        firstHomePoll = nil
                        accepted = nil
                        opening = now
                        try send(started ? .relaunch : .start, revision)
                        started = true
                    }
                }
                // Keep the three-failure grace period for transient read errors.
                if screen == .unknown, await tv.reader.recovering { nextPoll = pollStart + 2 }
            }
            // Still check coordinator health at least every 100 ms while idle.
            let waiting = opening != nil || (feed.event == nil && feed.escape == nil)
            await feed.wait(after: handled, for: waiting ? 0.1 : min(0.1, nextPoll - now))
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
