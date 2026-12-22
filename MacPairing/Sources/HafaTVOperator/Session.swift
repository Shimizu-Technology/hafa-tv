import Foundation

/// Fixed operator messages. Nothing here repeats text from the child process.
public enum Notice: Equatable, Sendable {
    case notConfigured, unavailable, refused, violation, hostExited, recoveredWarning, stopped
    case launcherUnavailable, cleanupTimeout, cleanupFailed, launcherStuck
    /// The host stopped while a launch may have reached the TV.
    case launchUnresolved
}

/// The injected launcher's single answer. Never retried.
public enum LauncherReply: Sendable {
    case accepted, notSent, uncertain
}

public enum Phase: Equatable, Sendable {
    case stopped, launching, running, stopping
}

/// Owns one operator.mjs child at a time. Start launches a fresh child; Stop closes it.
@MainActor
public final class OperatorSession: ObservableObject {
    public static let bootLimit = Duration.seconds(5)

    @Published public private(set) var machine = OperatorMachine()
    @Published public private(set) var phase = Phase.stopped
    @Published public private(set) var notice: Notice?
    // A failed shutdown can coexist with an unresolved or stuck launch.
    @Published package private(set) var cleanupFailed = false

    private let configuration: HostConfiguration?
    private let favorites: Bool
    let signedOutCheck: Bool
    private let open: (HostConfiguration) -> any HostChannel
    private let now: () -> Instant
    private var channel: (any HostChannel)?
    private var reader: Task<Void, Never>?
    private var ticker: Task<Void, Never>?
    private var pressed: Instant?
    private var generation = 0
    private var shutdown: Task<Void, Never>?
    private let launcher: (@MainActor @Sendable () async -> LauncherReply)?
    private var launching: Task<Void, Never>?
    // A still-running callback temporarily masks the settled shutdown result.
    private var noticeAfterDrain: Notice?
    private var cancellationGrace: Task<Void, Never>?
    private var retired = false
    private var uninvokedRequest: Int?
    private var invokingRequest: Int?
    private var cancelPreflight: (() -> Bool)?

    /// Registered synchronously by the fixed launcher before its first actor hop.
    package func trackPreflight(_ cancel: @escaping () -> Bool) {
        cancelPreflight = cancel
    }

    private func closePreflight() {
        if cancelPreflight?() == true { uninvokedRequest = invokingRequest }
        cancelPreflight = nil
        invokingRequest = nil
    }

    private var awaitingClear = false

    /// Without `launch` this is the original rehearsal and launchPending is a violation.
    public convenience init(configuration: HostConfiguration?,
                            open: @escaping (HostConfiguration) -> any HostChannel = { HostProcess($0) },
                            now: @escaping () -> Instant = { ContinuousClock.now },
                            launch: (@MainActor @Sendable () async -> LauncherReply)? = nil) {
        self.init(configuration: configuration, open: open, now: now, launch: launch, favorites: false)
    }

    /// The combined host requires its own channel and a supervised launch callback.
    /// Never reinterpret a packaged rehearsal or Jellyfin entry as a favorites host.
    /// Only the packaged favorites entry, or an unpackaged test fixture, qualifies.
    package convenience init(favoritesConfiguration configuration: HostConfiguration,
                             open: @escaping (HostConfiguration) -> any HostChannel,
                             now: @escaping () -> Instant = { ContinuousClock.now },
                             launch: @escaping @MainActor @Sendable () async -> LauncherReply) {
        let entry = HostEntry(rawValue: configuration.script.lastPathComponent)
        let packaged = entry != nil && entry != .favorites
        self.init(configuration: packaged ? nil : configuration, open: open, now: now,
                  launch: launch, favorites: !packaged)
    }

    private init(configuration: HostConfiguration?,
                 open: @escaping (HostConfiguration) -> any HostChannel,
                 now: @escaping () -> Instant,
                 launch: (@MainActor @Sendable () async -> LauncherReply)?,
                 favorites: Bool) {
        self.configuration = configuration
        self.favorites = favorites
        signedOutCheck = configuration.map {
            $0.script.lastPathComponent == HostEntry.jellyfin.rawValue && JellyfinSettings.signedOutCheck($0.environment)
        } ?? false
        self.open = open
        self.now = now
        self.launcher = launch
        machine = freshMachine()
        if configuration == nil { notice = .notConfigured }
    }

    private func freshMachine() -> OperatorMachine {
        let entry = configuration?.script.lastPathComponent
        return OperatorMachine(supervised: launcher != nil,
                               separateMatch: entry == HostEntry.fixedRehearsal.rawValue,
                               awaitsActivation: favorites || entry == HostEntry.jellyfin.rawValue,
                               favorites: favorites)
    }

    public var isConfigured: Bool { configuration != nil }

    public func allows(_ action: OperatorAction) -> Bool {
        let at = now()
        switch action {
        case .start:
            guard isConfigured, !retired, launching == nil else { return false }
            return phase == .stopped || (phase == .running && machine.allows(.start, at: at))
        case .stop:
            return phase == .launching || phase == .running
        // One launcher call at a time, even after Node gave up on it.
        case .relaunch:
            return phase == .running && launching == nil && machine.allows(.relaunch, at: at)
        default:
            return phase == .running && machine.allows(action, at: at)
        }
    }

    public func perform(_ action: OperatorAction) {
        guard allows(action) else { return }
        switch action {
        case .stop:
            beginStop(notice: .stopped)
        case .start where phase == .stopped:
            launch()
        default:
            write(action)
        }
    }

    private func launch() {
        guard let configuration else { return }
        let startedAt = now()
        generation += 1
        let mine = generation
        let host = open(configuration)
        let stream: AsyncStream<HostOutput>
        do { stream = try host.launch() }
        catch { notice = .unavailable; return }
        cleanupFailed = false
        channel = host
        machine = freshMachine()
        notice = nil
        pressed = startedAt
        phase = .launching
        reader = Task { [weak self] in
            for await output in stream {
                guard let self, self.generation == mine else { return }
                self.handle(output)
            }
        }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard let self, self.generation == mine else { return }
                self.tick()
            }
        }
    }

    private func write(_ action: OperatorAction, pressedAt: Instant? = nil) {
        guard let channel, let line = machine.command(action, at: now(), pressed: pressedAt) else { return }
        if machine.awaitingGrant { uninvokedRequest = machine.event?.revision }
        if !channel.send(line) {
            beginStop(notice: .hostExited)
        }
    }

    func handle(_ output: HostOutput) {
        switch output {
        case .line(let line):
            let receivedAt = now()
            if stopIfExpired(at: receivedAt) { return }
            let previousRevision = machine.event?.revision
            do { try machine.receive(line, at: receivedAt) }
            catch ProtocolViolation.expiredGrant { beginStop(notice: .launcherUnavailable); return }
            catch { beginStop(notice: .violation); return }
            // An exact echo is never a second grant, even after we reported the result.
            guard machine.event?.revision != previousRevision else { return }
            // Revoking a grant also cancels work that has not reached the driver.
            // Keep the task until it returns so a new launch cannot overlap it.
            if machine.state != .launchPending {
                closePreflight()
                launching?.cancel()
                // A failure or warning can cross Stop. Only a settled result
                // or explicit acknowledgment discharges the cleanup check.
                if !machine.awaitingGrant && machine.state != .warning && machine.state != .failed {
                    uninvokedRequest = nil
                    awaitingClear = false
                }
            }
            notice = nil
            if machine.state == .launchPending, machine.launch == .pending, let revision = machine.event?.revision {
                beginLaunch(revision: revision)
            }
            guard phase == .launching else { return }
            guard let pressedAt = pressed, now() < pressedAt + Self.bootLimit else {
                beginStop(notice: .unavailable)
                return
            }
            phase = .running
            let start = pressed
            pressed = nil
            if machine.state == .warning {
                // The journal kept an unresolved dispatch. Never start past it.
                notice = .recoveredWarning
            } else if machine.state == .idle {
                write(.start, pressedAt: start)
            }
        case .overflow:
            beginStop(notice: .violation)
        case .closed:
            guard phase != .stopping else { return }
            beginStop(notice: .hostExited)
        }
    }

    /// Calls the injected launcher once for this launchPending revision.
    private func beginLaunch(revision: Int) {
        guard let launcher, launching == nil, phase == .running else { return }
        let mine = generation
        launching = Task { [weak self] in
            // Start and Relaunch stay locked until this exact task exits, even
            // when shutdown has already stopped waiting for it.
            defer {
                self?.launching = nil
                self?.cancellationGrace?.cancel()
                if let outcome = self?.noticeAfterDrain {
                    self?.noticeAfterDrain = nil
                    self?.notice = outcome
                }
                self?.objectWillChange.send()
            }
            guard self?.canInvoke(generation: mine, revision: revision) == true else { return }
            self?.invokingRequest = self?.uninvokedRequest
            self?.uninvokedRequest = nil
            let reply = await launcher()
            self?.finishLaunch(reply, generation: mine, revision: revision)
        }
    }

    private func canInvoke(generation mine: Int, revision: Int) -> Bool {
        guard mine == generation, !Task.isCancelled, phase == .running,
              machine.state == .launchPending, machine.event?.revision == revision else { return false }
        if machine.openingTimedOut(at: now()) {
            beginStop(notice: .launcherUnavailable)
            return false
        }
        return true
    }

    /// A reply counts only for the same child, the same pending revision and before the cutoff.
    private func finishLaunch(_ reply: LauncherReply, generation mine: Int, revision: Int) {
        guard mine == generation else { return }
        guard phase == .running, machine.state == .launchPending, machine.launch == .pending,
              machine.event?.revision == revision, let channel else { return }
        let at = now()
        if machine.openingTimedOut(at: at) {
            closePreflight()
            beginStop(notice: uninvokedRequest == nil ? .launchUnresolved : .launcherUnavailable)
            return
        }
        let report: LaunchReport
        switch reply {
        case .accepted: report = .launchAccepted
        case .notSent: report = .launchNotSent
        case .uncertain:
            // Node already holds the opening durably. Closing the child leaves its warning.
            beginStop(notice: .launchUnresolved)
            return
        }
        guard let line = machine.report(report, at: at) else { return }
        // The ordinary result now owns settlement. Never also send a cancellation.
        cancelPreflight = nil
        invokingRequest = nil
        awaitingClear = report == .launchNotSent
        if !channel.send(line) { beginStop(notice: .hostExited) }
    }

    private func stopIfExpired(at now: Instant) -> Bool {
        if machine.cleanupTimedOut(at: now) {
            beginStop(notice: machine.savingMatch ? .launchUnresolved : .cleanupTimeout)
        } else if machine.openingTimedOut(at: now) {
            closePreflight()
            beginStop(notice: uninvokedRequest == nil ? .refused : .launcherUnavailable)
        } else {
            return false
        }
        return true
    }

    func tick() {
        let at = now()
        if phase == .launching, let pressed, at >= pressed + Self.bootLimit {
            beginStop(notice: .unavailable)
            return
        }
        if stopIfExpired(at: at) { return }
        if machine.expire(at: at) { notice = .refused }
        objectWillChange.send()
    }

    /// The owner ended this session for good, in its own synchronous UI event. Invalidates now,
    /// before queued launches or replies run. Await stop() to join the child's closure.
    package func retire() {
        retired = true
        beginStop(notice: .stopped)
    }

    /// The pairing owner already knows the terminal result. Report it before
    /// Stop invalidates the callback, whose eventual return is then ignored.
    package func retireAfterLaunch(mayHaveReachedTV: Bool) {
        if launching != nil, uninvokedRequest == nil, let revision = machine.event?.revision {
            finishLaunch(mayHaveReachedTV ? .uncertain : .notSent, generation: generation, revision: revision)
        }
        retire()
    }

    /// Stop always works. It writes stop when the host can hear it, then closes the child.
    public func stop(notice: Notice = .stopped) async {
        beginStop(notice: notice)
        await shutdown?.value
    }

    private func beginStop(notice: Notice) {
        guard phase != .stopped, phase != .stopping, let host = channel else { return }
        phase = .stopping
        closePreflight()
        // An unread grant has no local grant revision. Use the initiating
        // request until the transport claims dispatch, even at the cutoff.
        let cleanup = uninvokedRequest != nil || awaitingClear
        awaitingClear = false
        let sent: Bool
        if let request = uninvokedRequest {
            sent = host.send(Data("{\"action\":\"stopBeforeLaunch\",\"revision\":\(request)}\n".utf8))
            // A refused opening has no reservation, so the host ignores revocation.
            // The duplex pipe stays open for the native shutdown reply. Send Stop
            // after the proof, which takes precedence if it matched.
            if favorites { _ = host.send(OperatorAction.stop.line(revision: 0)) }
            uninvokedRequest = nil
        } else if favorites && machine.event == nil {
            // Stop is revision-independent. The duplex child needs it to start
            // native shutdown while stdin is still open, even before idle.
            sent = host.send(OperatorAction.stop.line(revision: 0))
        } else {
            sent = machine.command(.stop, at: now()).map(host.send) ?? false
        }
        let notice = machine.unresolvedLaunch && (!cleanup || notice == .violation) ? Notice.launchUnresolved : notice
        // Invalidate synchronously. A late launcher reply sees a newer generation and is dropped.
        generation += 1
        launching?.cancel()
        reader?.cancel()
        ticker?.cancel()
        reader = nil
        ticker = nil
        shutdown = Task {
            await host.close()
            // A callback that ignores cancellation cannot hold Quit indefinitely.
            if launching != nil {
                cancellationGrace = Task { try? await Task.sleep(for: .seconds(1)) }
                await cancellationGrace?.value
                cancellationGrace = nil
            }
            channel = nil
            pressed = nil
            machine = freshMachine()
            phase = .stopped
            cleanupFailed = !host.exitedCleanly || (cleanup && !sent)
            if cleanup && cleanupFailed {
                self.notice = .cleanupFailed
            } else {
                noticeAfterDrain = launching == nil ? nil : notice
                self.notice = launching == nil ? notice : .launcherStuck
            }
            shutdown = nil
        }
    }
}
