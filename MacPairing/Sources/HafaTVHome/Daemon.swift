import Foundation
import HafaTVOperator
import HafaTVOperatorPairing
import HafaTVPairing

private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

struct Report: Codable, Equatable {
    enum Mode: String, Codable { case watching, paused, reconnecting, repair, stopped }
    let screen: Screen
    let mode: Mode
    let listening: Bool
    var updated = Date()

    func printStatus(paired: Bool, paused: Bool) {
        let live = abs(updated.timeIntervalSinceNow) < 35
        let value = live ? screen : .unreachable
        let takeover = mode == .repair ? "re-pair needed" : !live ? "stopped" : paused ? "paused" : mode.rawValue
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
    private(set) var failed = false
    private var revision = 0

    func consume(_ output: HostOutput) {
        guard !failed, case .line(let data) = output else { failed = true; return }
        if data == Data(#"{"notice":"tlsReloaded"}"#.utf8) { log("Launcher certificate reloaded."); return }
        if data == Data(#"{"notice":"tlsRetained"}"#.utf8) { log("Certificate reload failed. Previous context retained."); return }
        if let next = try? HostEvent(line: data) {
            if next == event { return }
            guard next.revision == revision + 1 else { failed = true; return }
            event = next
            escape = nil
            revision = next.revision
        } else if data == Data("{\"revision\":\(revision + 1),\"state\":\"vizioHome\"}".utf8) {
            revision += 1
            escape = revision
            event = nil
        } else { failed = true }
    }
}

@MainActor
final class Daemon {
    let config: Configuration
    var watcher = Watcher()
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

    func run() async {
        while !Task.isCancelled {
            do {
                let connection = try await config.connect(daemon: true)
                do { try await serve(connection) }
                catch {
                    await connection.close()
                    if error as? PairingFailure == .pairingRejected {
                        try? config.store.block(connection.target)
                    }
                    // A different peer on a recycled lease is not a new pin
                    // for this TV. Re-inspect without credentials before latching.
                    if error as? PairingFailure == .reconfirmDevice {
                        _ = try await config.find()
                        throw HomeError.offline
                    }
                    throw error
                }
                await connection.close()
            } catch {
                if Task.isCancelled { break }
                if let e = error as? PairingFailure, [.forgetRequired, .pairingRejected, .reconfirmDevice].contains(e) {
                    watcher.stopForRepair()
                    log("re-pair needed")
                    try? publish(.unreachable, .repair, listening: false)
                    // Keep launchd from restarting a rejected pairing. Only a
                    // deliberate stop and a new pairing can resume control.
                    while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
                    return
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
        listener.cancel()
        await listener.value
        try result.get()
    }

    private func read(_ tv: Connection) async throws -> Screen {
        let settings = config.settings
        return classify(try await tv.reader.read(), registry: tv.context.registry, home: tv.home,
                        launcher: "https://\(settings.hostname):8754/",
                        jellyfin: "http://\(settings.localAddress):8753/web/index.html")
    }

    private func control(_ tv: Connection, child: FavoritesHost, feed: HostFeed) async throws {
        var handled = 0, started = false, nextPoll = now
        var opening: TimeInterval?
        let startup = now
        var checkEscape: TimeInterval?
        func send(_ action: OperatorAction, _ revision: Int) throws {
            guard child.send(action.line(revision: revision)) else { throw HomeError.child }
        }

        while !Task.isCancelled {
            guard !feed.failed, await tv.coordinator.isConnected else { throw HomeError.child }
            if let revision = feed.escape, handled != revision {
                handled = revision
                try config.pause(15)
                log("Vizio Home requested. Takeover paused for 15 minutes.")
                let screen = try await read(tv)
                if screen == .launcher || screen == .web {
                    let result = await tv.coordinator.openRecordedHome(on: tv.target, window: .init(deadline: .now + .seconds(4)))
                    try checkDispatch(result)
                    if result.mayHaveReachedTV { checkEscape = now + 10 }
                }
                nextPoll = now
            }
            if let event = feed.event, event.revision != handled {
                handled = event.revision
                switch event.state {
                case .failed: throw HomeError.child
                case .warning:
                    guard event.set == .selected else { throw HomeError.child }
                    log("Previous dispatch unconfirmed. No choice will be replayed.")
                    opening = nil
                    try send(.acknowledge, handled)
                case .launchPending:
                    guard let requested = opening else { throw HomeError.child }
                    let screen = try await read(tv)
                    let allowed = try !config.paused()
                    let result: LauncherDispatch
                    if screen == .home, allowed, now - requested < 6, feed.event == event {
                        result = await tv.coordinator.openLauncher(on: tv.target,
                            window: LaunchWindow(deadline: .now + .seconds(2)))
                    } else { result = .notSent(.cancelled) }
                    try checkDispatch(result)
                    let action = result == .acceptedByTV ? "launchAccepted" : "launchNotSent"
                    guard child.send(Data("{\"action\":\"\(action)\",\"revision\":\(handled)}\n".utf8)) else {
                        throw HomeError.child
                    }
                    opening = nil
                case .comparing, .confirmingJellyfin: nextPoll = now
                case .active:
                    watcher.activated()
                    log("Signed launcher active.")
                case .confirmedJellyfin: log("Jellyfin index served to TV. Web runtime observed. Playback unknown.")
                case .nativeVerified: log("Recorded app observed after dispatch.")
                case .nativeNotSent: log("Native command not sent.")
                case .nativeAlreadyOpen: log("Recorded app already open.")
                default: break
                }
            }
            if opening.map({ now - $0 > 10 }) == true { throw HomeError.child }
            if feed.event == nil && feed.escape == nil && now - startup > 15 { throw HomeError.child }
            if now >= nextPoll, let revision = feed.event?.revision ?? feed.escape {
                let event = feed.event
                let screen = try await read(tv)
                let paused = try config.paused()
                try publish(screen, paused ? .paused : .watching, listening: true)
                lastMessage = ""
                if let until = checkEscape, screen == .home || now >= until {
                    log(screen == .home ? "Vizio Home observed." : "Vizio Home unconfirmed.")
                    checkEscape = nil
                }
                // Never let a read started in a previous revision verify a
                // newer handoff or dispatch a stale launcher request.
                guard revision == (feed.event?.revision ?? feed.escape), !feed.failed else { continue }
                if let event, event.state == .comparing || event.state == .confirmingJellyfin {
                    if event.state == .comparing, screen == .web || screen == .launcher {
                        try send(.match, revision)
                    } else if event.state == .confirmingJellyfin, screen == .web || screen == .jellyfin {
                        try send(.confirmJellyfin, revision)
                    }
                    nextPoll = now + 0.5
                } else {
                    let ready = feed.escape != nil || [.idle, .active, .pageEnded, .ended, .acknowledged,
                        .nativeVerified, .nativeNotSent, .nativeAlreadyOpen, .confirmedJellyfin].contains(event?.state)
                    if watcher.shouldLaunch(screen, at: now, paused: paused || !ready || opening != nil) {
                        opening = now
                        try send(started ? .relaunch : .start, revision)
                        started = true
                    }
                    nextPoll = now + watcher.interval
                }
            }
            try await Task.sleep(for: .milliseconds(100))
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
