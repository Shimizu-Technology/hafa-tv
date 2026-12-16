import Foundation

public typealias Instant = ContinuousClock.Instant

/// Pure operator state. The caller supplies monotonic instants. Node enforces expiry.
/// The local Jellyfin countdown starts on receipt and may lag simulated dispatch.
public struct OperatorMachine: Sendable {
    public static let window = Duration.seconds(10)
    /// Match and Jellyfin confirmation stay disabled briefly after appearing so a stray click cannot confirm them.
    public static let arming = Duration.milliseconds(750)
    /// Only non-opening actions use this shorter response timeout.
    public static let acceptance = Duration.seconds(3)

    private enum WindowKind: Sendable {
        case opening, confirmingJellyfin
    }

    public private(set) var event: HostEvent?
    public private(set) var deadline: Instant?
    public private(set) var comparisonSince: Instant?
    public private(set) var confirmingSince: Instant?
    private var windowKind: WindowKind?
    private var sent: (action: OperatorAction, at: Instant)?
    private var matchedRevision: Int?
    private var confirmedRevision: Int?
    private var acknowledgedRevision: Int?

    private var started = false

    public init() {}

    public var state: HostState? { event?.state }
    public var awaitingHost: Bool { sent != nil }

    /// A violation leaves the machine unchanged. The caller must stop the host.
    public mutating func receive(_ line: Data, at now: Instant) throws(ProtocolViolation) {
        let next = try HostEvent(line: line)
        if let event {
            // A refused or overlapping action echoes the current snapshot.
            // Ignore an exact echo without resetting the timer or arming Match / Confirm.
            if next == event { return }
            guard next.revision > event.revision else { throw .revision }
        }
        switch next.state {
        case .idle:
            guard event == nil else { throw .unsolicited }
        case .waiting, .comparing:
            // No automatic start. A screen session needs a Start or Relaunch from this Mac.
            guard event != nil, windowKind == .opening, deadline != nil else { throw .unsolicited }
        case .active:
            guard event?.state == .comparing, matchedRevision == event?.revision else { throw .unsolicited }
        case .selected, .confirmingJellyfin:
            guard event?.state == .active else { throw .unsolicited }
        case .confirmedJellyfin:
            // Confirmed follows explicit local confirmation for this exact confirming revision only.
            guard event?.state == .confirmingJellyfin, confirmedRevision == event?.revision else {
                throw .unsolicited
            }
        case .warning:
            // Recovery may surface a saved warning before anything else.
            if let current = event?.state {
                guard windowKind == .opening || current == .active || current == .confirmingJellyfin || current == .failed else {
                    throw .unsolicited
                }
            }
        case .acknowledged:
            guard event?.state == .warning, acknowledgedRevision == event?.revision else {
                throw .unsolicited
            }
        case .ended:
            guard event != nil else { throw .unsolicited }
            // Even an unsent first opening leaves the host running for Relaunch.
            if windowKind == .opening { started = true }
        case .failed:
            // A blocked preflight can be the first response. Only Stop is offered.
            break
        }

        let opening = next.state == .waiting || next.state == .comparing
        if opening {
            started = true
            if next.state == .comparing && (event?.state != .comparing || event?.comparison != next.comparison) {
                comparisonSince = now
            }
            if next.state != .comparing { comparisonSince = nil }
            confirmingSince = nil
        } else if next.state == .confirmingJellyfin {
            deadline = now + Self.window
            windowKind = .confirmingJellyfin
            confirmingSince = now
            comparisonSince = nil
        } else {
            deadline = nil
            windowKind = nil
            comparisonSince = nil
            confirmingSince = nil
        }
        matchedRevision = nil
        confirmedRevision = nil
        acknowledgedRevision = nil
        event = next
        sent = nil
    }

    public func allows(_ action: OperatorAction, at now: Instant) -> Bool {
        guard let state else { return false }
        if action == .stop { return true }
        guard sent == nil else { return false }
        switch action {
        case .start: return state == .idle || (state == .acknowledged && !started)
        case .relaunch:
            return started && [.active, .selected, .confirmedJellyfin, .ended, .acknowledged].contains(state)
        case .acknowledge: return state == .warning
        case .match:
            guard state == .comparing, matchedRevision != event?.revision, let deadline, let comparisonSince else { return false }
            return now < deadline && now >= comparisonSince + Self.arming
        case .confirmJellyfin:
            guard state == .confirmingJellyfin, confirmedRevision != event?.revision, let deadline, let confirmingSince else { return false }
            return now < deadline && now >= confirmingSince + Self.arming
        case .stop: return true
        }
    }

    /// Returns the line to write, or nil when refused. `pressed` is when the operator acted,
    /// which can precede the write while a fresh host process starts.
    public mutating func command(_ action: OperatorAction, at now: Instant, pressed: Instant? = nil) -> Data? {
        guard allows(action, at: now), let revision = event?.revision else { return nil }
        switch action {
        case .start, .relaunch:
            deadline = (pressed ?? now) + Self.window
            windowKind = .opening
        case .match:
            matchedRevision = revision
        case .confirmJellyfin:
            confirmedRevision = revision
        case .acknowledge:
            acknowledgedRevision = revision
        case .stop:
            break
        }
        if action != .stop { sent = (action, now) }
        return action.line(revision: revision)
    }

    // An opening journal write can still commit until the original deadline.
    // Keep the action locked until a reply or a complete host shutdown.
    func openingTimedOut(at now: Instant) -> Bool {
        guard windowKind == .opening, let deadline,
              sent?.action == .start || sent?.action == .relaunch else { return false }
        return now >= deadline
    }

    public mutating func expire(at now: Instant) -> Bool {
        guard let sent, sent.action != .start, sent.action != .relaunch,
              now >= sent.at + Self.acceptance else { return false }
        self.sent = nil
        return true
    }

    public func remaining(at now: Instant) -> Duration? {
        guard let deadline,
              state == .waiting || state == .comparing || state == .confirmingJellyfin || sent != nil else {
            return nil
        }
        return max(.zero, deadline - now)
    }
}
