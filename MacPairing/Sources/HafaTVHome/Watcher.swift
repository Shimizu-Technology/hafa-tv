import Foundation
import HafaTVOperatorPairing
import HafaTVPairing

enum Screen: String, Codable {
    case off, otherInput, home, native, launcher, jellyfin, game, web, unknown, unreachable
    /// Vizio Home in its power-on state: the recorded Home slot with a different
    /// MESSAGE. The TV accepts launches here without switching, so the daemon
    /// reopens the recorded Home first and never counts this as a launch attempt.
    case bootHome
    // A generic Conjure reading could also be Jellyfin or another page.
    var canMatchLauncher: Bool { self == .launcher }

    var power: String {
        switch self {
        case .off: "off"
        case .unreachable, .unknown: "unknown"
        default: "on"
        }
    }
}

struct Watcher {
    static let awake: TimeInterval = 0.75
    static let dwell: TimeInterval = 0.5
    private static let retryDelays: [TimeInterval] = [15.0, 60.0, 300.0]
    private var since: TimeInterval?
    private var lastNormalize: TimeInterval = -.infinity
    private var normalizations = 0
    private var waking = false
    private var nextAttempt: TimeInterval = 0
    private(set) var repair = false
    private(set) var interval: TimeInterval = awake

    static func resetsAutomaticTries(for screen: Screen) -> Bool {
        switch screen {
        case .off, .otherInput, .native, .jellyfin: true
        default: false
        }
    }

    static func retryDelay(afterSentTries spent: Int) -> TimeInterval {
        guard spent > 0 else { return 0 }
        return retryDelays[min(spent - 1, retryDelays.count - 1)]
    }

    mutating func stopForRepair() { repair = true }
    mutating func activated() {
        nextAttempt = 0
        normalizations = 0
        since = nil
    }

    // Keep the budget across child restarts. A stuck power-on screen must
    // not cause an endless series of Home requests. Tries count when sent.
    func shouldNormalize(_ screen: Screen, at now: TimeInterval, paused: Bool) -> Bool {
        !repair && !paused && screen == .bootHome && normalizations < 3 && now >= lastNormalize + 10
    }

    mutating func recordNormalizationSent(at now: TimeInterval) {
        normalizations += 1
        lastNormalize = now
        waking = true
    }

    /// The service itself reopened Vizio Home because our page was gone.
    /// Hafa TV follows at once, like after power-on.
    mutating func noteRecoveryHomeSent() { waking = true }

    mutating func noteAutomaticLaunchStarted() {
        waking = false
        since = nil
    }

    /// Starts the retry wait at start-up when TurnGate restores one or more spent automatic tries.
    mutating func applyRestoredAutomaticTries(_ spent: Int, at now: TimeInterval) {
        guard spent > 0 else { return }
        nextAttempt = max(nextAttempt, now + Self.retryDelay(afterSentTries: spent))
    }

    /// Clears the automatic retry wait and normalization budget after TurnGate resets automatic tries.
    mutating func resetAutomaticWait() {
        nextAttempt = 0
        normalizations = 0
    }

    /// Records a sent automatic return so subsequent tries wait 15 s, then 60 s.
    /// TurnGate owns the spent try count; refused checks never call this.
    mutating func recordAutomaticSent(spent: Int, at now: TimeInterval) {
        nextAttempt = now + Self.retryDelay(afterSentTries: spent)
        waking = false
        since = nil
    }

    /// Monotonic time. One power edge can skip dwell, never the input or
    /// recorded Home checks. Sent tries are counted in TurnGate and wait 15 s then 60 s.
    mutating func shouldLaunch(_ screen: Screen, at now: TimeInterval, paused: Bool, spentTries: Int = 0) -> Bool {
        switch screen {
        case .off: interval = 1.5 // Just the power read in standby.
        case .unreachable: interval = min(6, max(1.5, interval * 2))
        case .bootHome where now < lastNormalize + 2: interval = 0.25
        default: interval = Self.awake
        }
        if screen == .off {
            since = nil
            normalizations = 0
            nextAttempt = 0
            waking = !repair && !paused
            return false
        }
        if Self.resetsAutomaticTries(for: screen) {
            since = nil
            waking = false
            normalizations = 0
            nextAttempt = 0
            return false
        }
        guard !repair, !paused else { since = nil; waking = false; return false }
        guard screen == .home else {
            since = nil
            if screen == .web || screen == .launcher || screen == .game { waking = false }
            return false
        }
        since = since ?? now
        guard spentTries < TurnLimits.maxAutomaticTries, now >= nextAttempt else { return false }
        if !waking, let since, now < since + Self.dwell {
            interval = Self.dwell
            return false
        }
        return true
    }
}

struct RecordedHome: Codable, PrivateValue {
    let binding: String
    let firmware: String
    let appID: String
    let namespace: Int
    let message: String?

    init(_ app: VizioAppIdentifier, registry: VerifiedNativeAppRegistry) throws {
        binding = registry.target.appsBinding
        firmware = registry.firmware
        appID = app.appID
        namespace = app.namespace
        message = app.message
        _ = try validated(for: registry)
    }

    /// The saved apps without a later app that claims this Home's slot. That clash turns off only the
    /// later app. One with an app in `Apps.json` stays, and `validated` refuses it.
    func clearing(_ context: FavoriteAppsContext) throws -> (context: FavoriteAppsContext, off: [NativeApp]) {
        guard binding == context.registry.target.appsBinding, firmware == context.registry.firmware,
              let id = try? VizioAppIdentifier(appID: appID, namespace: namespace, message: message)
        else { return (context, []) }
        return try context.freeing(id.slot)
    }

    func validated(for registry: VerifiedNativeAppRegistry) throws -> VizioAppIdentifier {
        guard binding == registry.target.appsBinding, firmware == registry.firmware else {
            throw HomeError.recordHome
        }
        let id = try VizioAppIdentifier(appID: appID, namespace: namespace, message: message)
        guard !registry.runtime.contains(where: { $0.slot == id.slot }),
              !registry.mappings.values.contains(where: { $0.launch.slot == id.slot }),
              id.slot != VizioAppIdentifier.otherAddress.slot else { throw HomeError.recordHome }
        return id
    }
}

func classify(_ panel: PanelReading, registry: VerifiedNativeAppRegistry, home: VizioAppIdentifier?,
              launcher: String, jellyfin: String, games: String? = nil) -> Screen {
    switch panel {
    case .off: return .off
    case .otherInput: return .otherInput
    case .smartCast(.app(let id)):
        if registry.runtime.contains(where: { $0.slot == id.slot }) {
            if id.message == launcher { return .launcher }
            if id.message == jellyfin { return .jellyfin }
            if let games, id.message == games { return .game }
            return id.message == nil ? .web : .unknown
        }
        if registry.mappings.values.contains(where: { $0.readback.contains(id) }) { return .native }
        guard isHome(id.slot, home) else { return .unknown }
        return id.message == home?.message ? .home : .bootHome
    case .smartCastSlot(let slot):
        return isHome(slot, home) ? .bootHome : .unknown
    default: return .unknown
    }
}

/// Vizio Home reports one slot with different MESSAGE values: a local page
/// address after the Home key and a bundle descriptor after power-on (seen on
/// a V655-G9). Recording validates that the Home slot is used by no launcher
/// runtime or favorite, so the slot alone identifies Home; the MESSAGE only
/// tells the power-on state apart.
private func isHome(_ slot: VizioAppIdentifier.Slot, _ home: VizioAppIdentifier?) -> Bool {
    guard let home else { return false }
    return slot == home.slot
}
