import Foundation

/// Decides when Hafa TV reopens itself because its page on the TV went silent.
///
/// The page can't sign in twice: once the child has missed it for 9 s, only a new launch from
/// Vizio Home gets it back. So after a further quiet time the daemon opens Vizio Home itself and
/// the usual automatic return opens Hafa TV again. All state here is about time; whose page the
/// TV shows is kept by `TurnGate`, and the last look before sending happens in the daemon.
struct PageRecovery {
    /// Quiet time after the child gave the page up (9 s), so about 24 s in all. A short Wi-Fi
    /// gap has healed by then, and few people have reached for the remote.
    static let quiet: TimeInterval = 15
    /// Waits between recoveries. The last one repeats: only an unreachable TV stops them.
    static let waits: [TimeInterval] = [30, 60, 120, 300]
    /// A page that stayed this long is well again, so the next loss starts with the first wait.
    static let steady: TimeInterval = 300
    /// A check that refused sends nothing and doesn't lengthen the waits.
    static let refusalWait: TimeInterval = 5

    /// One poll of the TV and the child, taken together.
    struct Look {
        let screen: Screen
        /// A launcher address on the TV is our page, not Jellyfin opened from it.
        let ours: Bool
        /// The child has a signed page or a game is on, or a page is being opened or chosen from.
        let pageActive, childBusy: Bool
        /// Another turn is open, or the gate is holding after a restart.
        let turnOpen: Bool
        /// Someone is answering the question on a phone.
        let deciding: Bool
        let paused: Bool
        /// The TV was just turned on from the control page, and this is the first look at it.
        var justWoken = false
    }

    private var quietSince: TimeInterval?
    private var activeSince: TimeInterval?
    private var sent = 0
    private var notBefore: TimeInterval = -.infinity
    /// We put Vizio Home on the TV and Hafa TV hasn't come up since.
    private(set) var leftOnHome: Bool

    init(leftOnHome: Bool = false) { self.leftOnHome = leftOnHome }

    /// Whether to open Vizio Home now.
    mutating func isDue(_ look: Look, at now: TimeInterval) -> Bool {
        if look.pageActive {
            quietSince = nil
            leftOnHome = false
            let since = activeSince ?? now
            activeSince = since
            if now - since >= Self.steady { forgetWaits() }
            return false
        }
        activeSince = nil
        switch look.screen {
        case .off:
            quietSince = nil
            leftOnHome = false
            forgetWaits()
            return false
        case .unreachable, .unknown:
            // Nothing is sent blind. The clock keeps running for when the TV answers again.
            return false
        case .home, .bootHome, .web:
            quietSince = nil
            return false
        case .otherInput, .native, .jellyfin:
            quietSince = nil
            leftOnHome = false
            return false
        case .launcher, .game:
            break
        }
        // Games have an address of their own, so there the question of whose page it is doesn't come up.
        guard look.ours || look.screen == .game, !look.childBusy, !look.turnOpen, !look.paused else {
            quietSince = nil
            return false
        }
        let since = quietSince ?? now
        quietSince = since
        // Our page slept with the TV and nobody has seen it since, so there is no blink to wait out.
        return (look.justWoken || now >= since + Self.quiet) && now >= notBefore && !look.deciding
    }

    /// Vizio Home was sent. The waits grow until the page has been well for a while.
    mutating func recordSent(at now: TimeInterval) {
        notBefore = now + Self.waits[min(sent, Self.waits.count - 1)]
        sent += 1
        quietSince = nil
        leftOnHome = true
    }

    /// A game ended and Vizio Home was sent so that Hafa TV comes next. That is no fault, so the waits
    /// don't grow, but until Hafa TV is up this Vizio Home is our doing.
    mutating func recordGameEnded(at now: TimeInterval) {
        notBefore = max(notBefore, now + Self.waits[0])
        quietSince = nil
        leftOnHome = true
    }

    mutating func recordRefused(at now: TimeInterval) {
        notBefore = max(notBefore, now + Self.refusalWait)
    }

    /// The automatic return gives up after three tries on Vizio Home. That is right when a person
    /// pressed Home, but not when we did: then it gets new tries at the growing waits.
    mutating func shouldRetryFromHome(_ look: Look, triesSpent: Bool, at now: TimeInterval) -> Bool {
        guard leftOnHome, look.screen == .home, triesSpent, !look.childBusy, !look.turnOpen, !look.paused,
              !look.deciding, now >= notBefore else { return false }
        notBefore = now + Self.waits[min(sent, Self.waits.count - 1)]
        sent += 1
        return true
    }

    /// Opening Hafa TV would end the question on somebody's phone. When we put Vizio Home there,
    /// the launch that follows is still ours, so it waits for the answer.
    func holdsLaunch(deciding: Bool) -> Bool { leftOnHome && deciding }

    private mutating func forgetWaits() {
        sent = 0
        notBefore = -.infinity
    }
}
