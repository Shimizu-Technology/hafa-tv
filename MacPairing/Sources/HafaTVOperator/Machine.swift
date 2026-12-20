import Foundation

public typealias Instant = ContinuousClock.Instant

/// Pure operator state. The caller supplies monotonic instants. Node enforces expiry.
/// The local Jellyfin countdown starts on receipt and may lag simulated dispatch.
public struct OperatorMachine: Sendable {
    public static let window = Duration.seconds(10)
    static let matchWindow = Duration.seconds(30)
    /// Match and Jellyfin confirmation stay disabled briefly after appearing so a stray click cannot confirm them.
    public static let arming = Duration.milliseconds(750)
    /// Only non-opening actions use this shorter response timeout.
    public static let acceptance = Duration.seconds(3)

    private enum WindowKind: Sendable {
        case opening, confirmingJellyfin
    }

    /// Supervised launch progress for the current opening. Always nil in the original rehearsal.
    public enum Launch: Equatable, Sendable {
        /// Node made the opening durable. The launch may be in flight or already sent.
        case pending
        /// The launcher accepted the launch. Readiness still needs an explicit Match.
        case accepted
        /// The launch definitely never left this Mac and Node retired the page.
        case notSent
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
    private var reported: LaunchReport?

    private var started = false

    /// True only when OperatorSession has an injected launcher. Otherwise launchPending is a violation.
    public let supervised: Bool
    public private(set) var launch: Launch?

    private let separateMatch: Bool
    /// Stage B: a saved Match reports ready only after fresh signed contact from the current page.
    private let awaitsActivation: Bool
    /// Opt-in supervised seven-favorites mode only (requires supervised && awaitsActivation && !separateMatch).
    private let favorites: Bool

    public init(supervised: Bool = false, separateMatch: Bool = false, awaitsActivation: Bool = false,
                favorites: Bool = false) {
        self.separateMatch = supervised && separateMatch
        let activation = supervised && awaitsActivation && !separateMatch
        self.awaitsActivation = activation
        self.favorites = activation && favorites
        self.supervised = supervised
    }

    public var state: HostState? { event?.state }
    public var awaitingHost: Bool { sent != nil }
    /// A launch that may have reached the TV without a Match or a proven non-dispatch.
    public var unresolvedLaunch: Bool { launch == .pending || launch == .accepted }

    var awaitingGrant: Bool {
        supervised && (sent?.action == .start || sent?.action == .relaunch)
    }

    var savingMatch: Bool { launch == .accepted && sent?.action == .match }

    var clearingNonDispatch: Bool { reported == .launchNotSent }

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
        case .launchPending:
            // Once, as the direct reply to this Mac's Start or Relaunch, and only with an injected launcher.
            guard awaitingGrant, event != nil, windowKind == .opening,
                  let deadline else { throw .unsolicited }
            guard now < deadline else { throw .expiredGrant }
        case .waiting, .comparing:
            // No automatic start. A screen session needs a Start or Relaunch from this Mac.
            guard event != nil, windowKind == .opening, deadline != nil else { throw .unsolicited }
            // The fixed page gets exactly one comparison per opening. Only
            // the identical echo handled above may repeat that comparison.
            if separateMatch {
                guard event?.state != .comparing, let deadline, now < deadline else { throw .unsolicited }
            }
            // A supervised page appears only after this Mac reported the launch as accepted.
            if supervised {
                guard launch == .accepted || (launch == .pending && reported == .launchAccepted) else {
                    throw .unsolicited
                }
            }
        case .matchSaved:
            // Only the durable reply to this Mac's own Match.
            guard awaitsActivation, state == .comparing, savingMatch,
                  matchedRevision == event?.revision else { throw .unsolicited }
        case .active:
            if awaitsActivation {
                // Ready needs the page's answer after the save. A Match alone never suffices.
                guard state == .matchSaved else { throw .unsolicited }
            } else {
                guard event?.state == .comparing, matchedRevision == event?.revision else { throw .unsolicited }
            }
        case .selected:
            // Opt-in seven-favorites mode never uses simulated tile selection.
            guard !favorites, event?.state == .active else { throw .unsolicited }
        case .confirmingJellyfin:
            // Node accepts the choice only after the page answered. Its ready line can be unread.
            guard state == .active || (awaitsActivation && state == .matchSaved) else { throw .unsolicited }
        case .confirmedJellyfin:
            // Confirmed follows explicit local confirmation for this exact confirming revision only.
            guard event?.state == .confirmingJellyfin, confirmedRevision == event?.revision else {
                throw .unsolicited
            }
        case .nativePending:
            // Opt-in supervised seven-favorites mode only. Node accepts the choice only after the page answered.
            guard favorites, state == .active || state == .matchSaved else { throw .unsolicited }
        case .nativeVerified, .nativeAlreadyOpen, .nativeNotSent:
            guard favorites else { throw .unsolicited }
            switch state {
            case .active?, .matchSaved?:
                break
            case .nativePending?:
                guard event?.tile == next.tile else { throw .unsolicited }
            default:
                throw .unsolicited
            }
        case .warning:
            // Recovery may surface a saved warning before anything else.
            if let current = event?.state {
                guard windowKind == .opening || current == .active || current == .confirmingJellyfin
                    || (favorites && current == .matchSaved) || current == .nativePending || current == .failed else {
                    throw .unsolicited
                }
            }
        case .acknowledged:
            guard event?.state == .warning, acknowledgedRevision == event?.revision else {
                throw .unsolicited
            }
        case .pageEnded:
            // A durable Match can outlive the page without granting tile access.
            guard supervised, state == .active || state == .matchSaved || (state == .comparing && savingMatch &&
                matchedRevision == event?.revision) else { throw .unsolicited }
            // Passive Home detection can arrive while our Relaunch is in flight.
            // Keep its original deadline and wait for the actual opening reply.
            if awaitingGrant {
                event = next
                return
            }
        case .ended:
            guard event != nil, state != .nativePending else { throw .unsolicited }
            // Only a reported non-dispatch may end a launch quietly. A possibly sent one must warn.
            if launch == .accepted || (launch == .pending && reported != .launchNotSent) {
                throw .unsolicited
            }
            // Even an unsent first opening leaves the host running for Relaunch.
            if windowKind == .opening { started = true }
        case .failed:
            // A blocked preflight can be the first response. Only Stop is offered.
            break
        }

        switch next.state {
        case .launchPending: launch = .pending
        case .waiting, .comparing: if launch == .pending { launch = .accepted }
        case .ended: launch = awaitingGrant || launch == .pending ? .notSent : nil
        // Stop still reports the unresolved launch. Node keeps its journal entry.
        case .failed: break
        default: launch = nil
        }
        let opening = next.state == .launchPending || next.state == .waiting || next.state == .comparing
        if opening {
            started = true
            if next.state == .comparing && (event?.state != .comparing || event?.comparison != next.comparison) {
                comparisonSince = now
                if separateMatch { deadline = now + Self.matchWindow }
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
        reported = nil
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
            return started && [.active, .selected, .confirmedJellyfin,
                               .nativeVerified, .nativeAlreadyOpen, .nativeNotSent,
                               .pageEnded, .ended, .acknowledged].contains(state)
        // Another TV's warning stays until a session for that TV acknowledges it.
        case .acknowledge: return state == .warning && event?.set != .other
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
            launch = nil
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

    /// The single private reply to the current launchPending. Nil when already reported, late or off-contract.
    mutating func report(_ reply: LaunchReport, at now: Instant) -> Data? {
        guard state == .launchPending, launch == .pending, reported == nil,
              let revision = event?.revision, let deadline, now < deadline else { return nil }
        reported = reply
        return reply.line(revision: revision)
    }

    // Cleanup gets a fixed grace period from the original cutoff. It never
    // authorizes a grant or Match, and echoes cannot restart the clock.
    static let cleanupGrace = Duration.seconds(3)

    func cleanupTimedOut(at now: Instant) -> Bool {
        guard awaitingGrant || clearingNonDispatch || savingMatch, let deadline else { return false }
        return now >= deadline + Self.cleanupGrace
    }

    // An opening journal write can still commit until the original deadline.
    // Keep the action locked until a reply or a complete host shutdown.
    // A timely non-dispatch report leaves only journal cleanup. No launch
    // or Match can occur while we wait for ended, warning or failed.
    func openingTimedOut(at now: Instant) -> Bool {
        // Before a supervised grant, the host may still be clearing an unsent
        // attempt. Keep the pipe open for that outcome. receive rejects late grants.
        guard !savingMatch, !awaitingGrant, windowKind == .opening, !clearingNonDispatch, let deadline,
              sent?.action == .start || sent?.action == .relaunch || unresolvedLaunch else { return false }
        return now >= deadline
    }

    public mutating func expire(at now: Instant) -> Bool {
        guard !savingMatch, let sent, sent.action != .start, sent.action != .relaunch,
              now >= sent.at + Self.acceptance else { return false }
        self.sent = nil
        return true
    }

    public func remaining(at now: Instant) -> Duration? {
        guard !savingMatch, !clearingNonDispatch, let deadline,
              state == .launchPending || state == .waiting || state == .comparing || state == .confirmingJellyfin
                || sent != nil else {
            return nil
        }
        return max(.zero, deadline - now)
    }
}
