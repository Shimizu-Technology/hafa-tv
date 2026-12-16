import Foundation

public typealias Instant = ContinuousClock.Instant

/// Pure operator state. The caller supplies monotonic instants. Node owns the real expiry;
/// this local window only closes Match early and never extends anything.
public struct OperatorMachine: Sendable {
    public static let window = Duration.seconds(10)
    /// Match stays disabled briefly after a comparison appears so a stray click cannot confirm it.
    public static let arming = Duration.milliseconds(750)
    /// Only non-opening actions use this shorter response timeout.
    public static let acceptance = Duration.seconds(3)

    public private(set) var event: HostEvent?
    public private(set) var deadline: Instant?
    public private(set) var comparisonSince: Instant?
    private var sent: (action: OperatorAction, at: Instant)?

    private var started = false

    public init() {}

    public var state: HostState? { event?.state }
    public var awaitingHost: Bool { sent != nil }

    /// A violation leaves the machine unchanged. The caller must stop the host.
    public mutating func receive(_ line: Data, at now: Instant) throws(ProtocolViolation) {
        let next = try HostEvent(line: line)
        if let event {
            // A refused or overlapping action echoes the current snapshot.
            // Ignore an exact echo without resetting the timer or arming Match.
            if next == event { return }
            guard next.revision > event.revision else { throw .revision }
        } else {
            // Recovery may surface a saved warning before anything else.
            guard next.state == .idle || next.state == .warning else { throw .unsolicited }
        }
        let opening = next.state == .waiting || next.state == .comparing
        // No automatic start. A screen session needs a Start or Relaunch from this Mac.
        if opening && deadline == nil { throw .unsolicited }
        if opening { started = true }
        if next.state == .comparing && (event?.state != .comparing || event?.comparison != next.comparison) {
            comparisonSince = now
        }
        if !opening {
            deadline = nil
            comparisonSince = nil
        }
        if next.state != .comparing { comparisonSince = nil }
        event = next
        sent = nil
    }

    public func allows(_ action: OperatorAction, at now: Instant) -> Bool {
        guard let state else { return false }
        if action == .stop { return true }
        guard sent == nil else { return false }
        switch action {
        case .start: return state == .idle || (state == .acknowledged && !started)
        case .relaunch: return started && [.active, .selected, .ended, .acknowledged].contains(state)
        case .acknowledge: return state == .warning
        case .match:
            guard state == .comparing, let deadline, let comparisonSince else { return false }
            return now < deadline && now >= comparisonSince + Self.arming
        case .stop: return true
        }
    }

    /// Returns the line to write, or nil when refused. `pressed` is when the operator acted,
    /// which can precede the write while a fresh host process starts.
    public mutating func command(_ action: OperatorAction, at now: Instant, pressed: Instant? = nil) -> Data? {
        guard allows(action, at: now), let revision = event?.revision else { return nil }
        if action == .start || action == .relaunch {
            deadline = (pressed ?? now) + Self.window
        }
        if action != .stop { sent = (action, now) }
        return action.line(revision: revision)
    }

    // An opening journal write can still commit until the original deadline.
    // Keep the action locked until a reply or a complete host shutdown.
    func openingTimedOut(at now: Instant) -> Bool {
        guard let deadline, sent?.action == .start || sent?.action == .relaunch else { return false }
        return now >= deadline
    }

    public mutating func expire(at now: Instant) -> Bool {
        guard let sent, sent.action != .start, sent.action != .relaunch,
              now >= sent.at + Self.acceptance else { return false }
        self.sent = nil
        return true
    }

    public func remaining(at now: Instant) -> Duration? {
        guard let deadline, state == .waiting || state == .comparing || sent != nil else { return nil }
        return max(.zero, deadline - now)
    }
}
