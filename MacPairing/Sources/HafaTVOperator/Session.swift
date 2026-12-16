import Foundation

/// Fixed operator messages. Nothing here repeats text from the child process.
public enum Notice: Equatable, Sendable {
    case notConfigured, unavailable, refused, violation, hostExited, recoveredWarning, stopped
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

    private let configuration: HostConfiguration?
    private let open: (HostConfiguration) -> any HostChannel
    private let now: () -> Instant
    private var channel: (any HostChannel)?
    private var reader: Task<Void, Never>?
    private var ticker: Task<Void, Never>?
    private var pressed: Instant?
    private var generation = 0
    private var shutdown: Task<Void, Never>?

    public init(configuration: HostConfiguration?,
                open: @escaping (HostConfiguration) -> any HostChannel = { HostProcess($0) },
                now: @escaping () -> Instant = { ContinuousClock.now }) {
        self.configuration = configuration
        self.open = open
        self.now = now
        if configuration == nil { notice = .notConfigured }
    }

    public var isConfigured: Bool { configuration != nil }

    public func allows(_ action: OperatorAction) -> Bool {
        let at = now()
        switch action {
        case .start:
            guard isConfigured else { return false }
            return phase == .stopped || (phase == .running && machine.allows(.start, at: at))
        case .stop:
            return phase == .launching || phase == .running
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
        channel = host
        machine = OperatorMachine()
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
        if !channel.send(line) {
            beginStop(notice: .hostExited)
        }
    }

    func handle(_ output: HostOutput) {
        switch output {
        case .line(let line):
            let receivedAt = now()
            if machine.openingTimedOut(at: receivedAt) { beginStop(notice: .refused); return }
            do { try machine.receive(line, at: receivedAt) }
            catch { beginStop(notice: .violation); return }
            if machine.state != .warning { notice = nil }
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

    func tick() {
        let at = now()
        if phase == .launching, let pressed, at >= pressed + Self.bootLimit {
            beginStop(notice: .unavailable)
            return
        }
        if machine.openingTimedOut(at: at) { beginStop(notice: .refused); return }
        if machine.expire(at: at) { notice = .refused }
        objectWillChange.send()
    }

    /// Stop always works. It writes stop when the host can hear it, then closes the child.
    public func stop(notice: Notice = .stopped) async {
        beginStop(notice: notice)
        await shutdown?.value
    }

    private func beginStop(notice: Notice) {
        guard phase != .stopped, phase != .stopping, let host = channel else { return }
        phase = .stopping
        if let line = machine.command(.stop, at: now()) { _ = host.send(line) }
        generation += 1
        reader?.cancel()
        ticker?.cancel()
        reader = nil
        ticker = nil
        shutdown = Task {
            await host.close()
            channel = nil
            pressed = nil
            machine = OperatorMachine()
            phase = .stopped
            self.notice = notice
            shutdown = nil
        }
    }
}
