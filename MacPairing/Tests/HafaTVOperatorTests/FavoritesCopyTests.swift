import Foundation
import Testing
@testable import HafaTVOperator

private let origin = ContinuousClock.now
private func at(_ ms: Int) -> Instant { origin + .milliseconds(ms) }
private func line(_ revision: Int, _ state: HostState, _ extra: String = "") -> Data {
    Data(#"{"revision":\#(revision),"state":"\#(state.rawValue)"\#(extra)}"#.utf8)
}
private func tileLine(_ revision: Int, _ state: HostState, _ tile: Tile) -> Data {
    line(revision, state, #","tile":"\#(tile.rawValue)""#)
}
private let compare = #","comparison":"a1b2c3d4e5f6""#
private let nonJellyfinTiles = Tile.allCases.filter { $0 != .jellyfin }
private let allNotices: [Notice] = [
    .notConfigured, .unavailable, .refused, .violation, .hostExited, .recoveredWarning,
    .stopped, .launcherUnavailable, .cleanupTimeout, .cleanupFailed, .launcherStuck,
    .launchUnresolved
]

private func matchSavedFavoritesMachine() throws -> OperatorMachine {
    var m = OperatorMachine(supervised: true, awaitsActivation: true, favorites: true)
    try m.receive(line(0, .idle), at: at(0))
    #expect(m.command(.start, at: at(0)) != nil)
    try m.receive(line(1, .launchPending), at: at(100))
    #expect(m.report(.launchAccepted, at: at(200)) != nil)
    try m.receive(line(2, .waiting), at: at(300))
    try m.receive(line(3, .comparing, compare), at: at(400))
    #expect(m.command(.match, at: at(1200)) != nil)
    try m.receive(line(4, .matchSaved), at: at(1300))
    return m
}

private func activeFavoritesMachine() throws -> OperatorMachine {
    var m = try matchSavedFavoritesMachine()
    try m.receive(line(5, .active), at: at(1400))
    return m
}

@Test(.timeLimit(.minutes(2))) @MainActor func favoritesBannerGuidanceAndActionHelpAreTruthful() {
    let banner = RehearsalBanner.text(page: .favorites)
    #expect(banner.symbol == "tv")
    #expect(banner.title == "Seven favorites · Supervised TV launcher")
    #expect(banner.detail.contains("fixed launcher page"))
    #expect(banner.detail.contains("Jellyfin openings require confirmation on this Mac within 10 seconds"))
    #expect(banner.detail.contains("Available native apps are checked on the TV before and after dispatch"))
    #expect(banner.detail.contains("never sees Jellyfin passwords, sign-in or the library"))
    for text in [banner.title, banner.detail] {
        #expect(!text.localizedCaseInsensitiveContains("simulat"))
        #expect(!text.localizedCaseInsensitiveContains("rehearsal"))
    }

    #expect(OperatorView.showsJellyfinGuidance(page: .favorites, signedOutCheck: false))
    #expect(!OperatorView.showsJellyfinGuidance(page: .favorites, signedOutCheck: true))
    #expect(OperatorView.showsJellyfinGuidance(page: .jellyfin, signedOutCheck: false))
    #expect(!OperatorView.showsJellyfinGuidance(page: .fixedPage, signedOutCheck: false))
    #expect(!OperatorView.showsJellyfinGuidance(page: .simulated, signedOutCheck: false))

    #expect(OperatorView.startHelp(page: .favorites).contains("checks the Jellyfin server"))
    #expect(OperatorView.startHelp(page: .favorites).contains("fixed launcher page"))
    #expect(OperatorView.relaunchHelp(page: .favorites).contains("fixed launcher page"))
    #expect(OperatorView.stopHelp(page: .favorites).contains("without cancelling work already accepted by the TV"))

    let footer = OperatorView.footerText(page: .favorites)
    #expect(footer.contains("every trial listener"))
    #expect(footer.contains("may interrupt Jellyfin playback"))
    #expect(footer.contains("does not sign anyone out of Jellyfin"))
    #expect(footer.contains("cancel an app already opening on the TV"))
    #expect(footer.contains("Press Home on the remote"))
    #expect(!footer.localizedCaseInsensitiveContains("rehearsal"))
    #expect(!footer.localizedCaseInsensitiveContains("simulat"))

    // Earlier modes preserve their exact banner and footer copy.
    #expect(RehearsalBanner.text(page: .simulated).title == "Rehearsal only · No TV control")
    #expect(RehearsalBanner.text(page: .fixedPage).title == "Fixed launcher rehearsal · Tiles simulated")
    #expect(RehearsalBanner.text(page: .jellyfin).title == "Jellyfin trial · Confirm each opening on this Mac")
    #expect(OperatorView.footerText(page: .simulated).contains("Stop closes the rehearsal on this Mac."))
    #expect(OperatorView.footerText(page: .fixedPage).contains("Stop closes the rehearsal on this Mac."))
    #expect(OperatorView.footerText(page: .jellyfin).contains("may interrupt playback. It does not sign anyone out of Jellyfin."))
}

@Test(.timeLimit(.minutes(2))) @MainActor func favoritesOpeningAndActivationCopyUsesSingleTenSecondWindow() throws {
    var m = OperatorMachine(supervised: true, awaitsActivation: true, favorites: true)

    let stopped = Copy(machine: m, phase: .stopped, page: .favorites)
    #expect(stopped.headline == "Host stopped")
    #expect(stopped.detail.contains("checks the Jellyfin server") && stopped.detail.contains("launcher page once"))

    let unconfigured = Copy(machine: m, phase: .stopped, notice: .notConfigured, page: .favorites)
    #expect(unconfigured.headline == "Host unavailable" && !unconfigured.detail.contains("Press Start"))

    let unresolved = Copy(machine: m, phase: .stopped, notice: .launchUnresolved, page: .favorites)
    #expect(unresolved.headline == "Launch unconfirmed" && unresolved.detail.contains("Check the original TV"))

    let launcherUnavailable = Copy(machine: m, phase: .stopped, notice: .launcherUnavailable, page: .favorites)
    #expect(launcherUnavailable.headline == "Launcher not opened" && launcherUnavailable.detail.contains("Nothing changed on the TV"))

    let launching = Copy(machine: m, phase: .launching, page: .favorites)
    #expect(launching.headline == "Starting the host…")

    let stopping = Copy(machine: m, phase: .stopping, page: .favorites)
    #expect(stopping.headline == "Stopping…")

    try m.receive(line(0, .idle), at: at(0))
    let idle = Copy(machine: m, page: .favorites)
    #expect(idle.headline == "Ready" && !idle.detail.localizedCaseInsensitiveContains("rehearsal"))

    #expect(m.command(.start, at: at(0)) != nil)
    let awaiting = Copy(machine: m, page: .favorites)
    #expect(awaiting.headline == "Waiting for the host" && !awaiting.detail.localizedCaseInsensitiveContains("simulat"))

    try m.receive(line(1, .launchPending), at: at(100))
    let launchPending = Copy(machine: m, page: .favorites)
    #expect(launchPending.headline == "Opening the launcher on the TV")
    #expect(launchPending.announcement == "Opening the launcher on the TV")

    #expect(m.report(.launchAccepted, at: at(200)) != nil)
    try m.receive(line(2, .waiting), at: at(300))
    let waiting = Copy(machine: m, page: .favorites)
    #expect(waiting.headline == "Waiting for the TV screen")
    #expect(waiting.detail.contains("does not prove the page opened"))
    #expect(waiting.detail.contains("same 10 seconds"))

    try m.receive(line(3, .comparing, compare), at: at(400))
    let comparing = Copy(machine: m, page: .favorites)
    #expect(comparing.headline == "Compare with the TV")

    #expect(m.command(.match, at: at(1200)) != nil)
    let saving = Copy(machine: m, page: .favorites)
    #expect(saving.headline == "Saving the match")

    try m.receive(line(4, .matchSaved), at: at(1300))
    let matchSaved = Copy(machine: m, page: .favorites)
    #expect(matchSaved.headline == "Match saved · Waiting for the TV")
    #expect(matchSaved.detail.contains("before OK opens a favorite"))
    #expect(!matchSaved.detail.contains("before OK opens Jellyfin"))

    try m.receive(line(5, .active), at: at(1400))
    let active = Copy(machine: m, page: .favorites)
    #expect(active.headline == "Screen accepted")
    #expect(active.detail.contains("available favorite"))
    #expect(active.detail.contains("Confirm Jellyfin openings on this Mac within 10 seconds"))
    #expect(active.detail.contains("For other apps, the Mac checks whether the TV switched to the selected app"))
    #expect(!active.detail.localizedCaseInsensitiveContains("simulat"))

    var pageEnded = m
    try pageEnded.receive(line(6, .pageEnded), at: at(1500))
    let pageEndedCopy = Copy(machine: pageEnded, page: .favorites)
    #expect(pageEndedCopy.headline == "Launcher closed" && pageEndedCopy.detail.contains("Relaunch"))

    var ended = m
    try ended.receive(line(6, .ended), at: at(1500))
    let endedCopy = Copy(machine: ended, page: .favorites)
    #expect(endedCopy.headline == "Session ended" && endedCopy.detail.contains("Relaunch"))

    var notSentLaunch = OperatorMachine(supervised: true, awaitsActivation: true, favorites: true)
    try notSentLaunch.receive(line(0, .idle), at: at(0))
    #expect(notSentLaunch.command(.start, at: at(0)) != nil)
    try notSentLaunch.receive(line(1, .launchPending), at: at(100))
    #expect(notSentLaunch.report(.launchNotSent, at: at(200)) != nil)
    let clearingCopy = Copy(machine: notSentLaunch, page: .favorites)
    #expect(clearingCopy.headline == "Saving the launch result" && clearingCopy.detail.contains("never sent"))
    try notSentLaunch.receive(line(2, .ended), at: at(300))
    let notSentCopy = Copy(machine: notSentLaunch, page: .favorites)
    #expect(notSentCopy.headline == "Launcher not opened" && notSentCopy.detail.contains("never sent"))

    var failed = m
    try failed.receive(line(6, .failed), at: at(1500))
    let failedCopy = Copy(machine: failed, page: .favorites)
    #expect(failedCopy.headline == "The seven-favorites host reported a problem")
    #expect(failedCopy.detail.contains("Quick Connect enabled") && failedCopy.detail.contains("TV connection"))
}

@Test(.timeLimit(.minutes(2))) @MainActor func favoritesCountdownMatchesSingleTenSecondWindow() throws {
    for state in [HostState.idle, .launchPending, .waiting, .matchSaved, .active, .nativePending, .acknowledged] {
        #expect(Countdown.kind(state, page: .favorites) == .launch, "\(state)")
    }
    #expect(Countdown.kind(.comparing, page: .favorites) == .match)
    #expect(Countdown.kind(.confirmingJellyfin, page: .favorites) == .confirmJellyfin)

    #expect(Countdown(remaining: .seconds(5), kind: .launch, page: .favorites).fractionRemaining == 0.5)
    #expect(Countdown(remaining: .seconds(5), kind: .match, page: .favorites).fractionRemaining == 0.5)
    #expect(Countdown(remaining: .seconds(5), kind: .confirmJellyfin, page: .favorites).fractionRemaining == 0.5)

    #expect(Countdown.text(remaining: .seconds(4), kind: .launch, page: .favorites)
            == "4 s left to open the launcher and match")
    #expect(Countdown.text(remaining: .zero, kind: .launch, page: .favorites).contains("may have been sent"))
    #expect(Countdown.text(remaining: .seconds(3), kind: .match, page: .favorites) == "3 s left to match")
    #expect(Countdown.text(remaining: .zero, kind: .match, page: .favorites).contains("Match is closed"))
    #expect(Countdown.text(remaining: .seconds(7), kind: .confirmJellyfin, page: .favorites)
            == "About 7 s left to confirm Jellyfin on this Mac")
    #expect(Countdown.text(remaining: .zero, kind: .confirmJellyfin, page: .favorites).contains("unconfirmed"))

    // Native verification runs under Node's 10s deadline with no local Mac countdown.
    var pending = try activeFavoritesMachine()
    try pending.receive(tileLine(6, .nativePending, .youTube), at: at(2000))
    #expect(pending.deadline == nil && pending.remaining(at: at(2000)) == nil)

    // Earlier modes preserve their countdown wording and windows.
    #expect(Countdown.text(remaining: .seconds(7), kind: .confirmJellyfin, page: .simulated)
            == "7 s left to confirm Jellyfin (simulation)")
    #expect(Countdown.text(remaining: .seconds(4), kind: .launch, page: .fixedPage)
            == "4 s left to open the launcher")
    #expect(Countdown(remaining: .seconds(24), kind: .match, page: .fixedPage).fractionRemaining == 0.8)
    #expect(Countdown.text(remaining: .seconds(7), kind: .confirmJellyfin, page: .jellyfin)
            == "About 7 s left to confirm Jellyfin on this Mac")
}

@Test(.timeLimit(.minutes(2))) @MainActor func favoritesNativeCopyAndVoiceOverNeverClaimUnverifiedLaunchCredit() throws {
    for tile in nonJellyfinTiles {
        var pending = try activeFavoritesMachine()
        try pending.receive(tileLine(6, .nativePending, tile), at: at(2000))
        let pendingCopy = Copy(machine: pending, page: .favorites)
        #expect(pendingCopy.headline == "Checking \(tile.rawValue) on the TV")
        #expect(pendingCopy.announcement == "Checking \(tile.rawValue) on the TV")
        #expect(pendingCopy.detail.contains("Checking the current TV app and verifying \(tile.rawValue)"))
        #expect(pendingCopy.detail.contains("Relaunch stays off") && pendingCopy.detail.contains("Stop is always available"))
        #expect(!pendingCopy.headline.localizedCaseInsensitiveContains("opened"))

        var verified = pending
        try verified.receive(tileLine(7, .nativeVerified, tile), at: at(2500))
        let verifiedCopy = Copy(machine: verified, page: .favorites)
        #expect(verifiedCopy.headline == "\(tile.rawValue) opened on the TV")
        #expect(verifiedCopy.announcement == "\(tile.rawValue) opened on the TV")
        #expect(verifiedCopy.symbol == "checkmark.seal.fill")
        #expect(verifiedCopy.detail.contains("Verified that the TV switched to \(tile.rawValue)"))
        #expect(verifiedCopy.detail.contains("Relaunch"))

        var already = try activeFavoritesMachine()
        try already.receive(tileLine(6, .nativeAlreadyOpen, tile), at: at(2000))
        let alreadyCopy = Copy(machine: already, page: .favorites)
        #expect(alreadyCopy.headline == "\(tile.rawValue) already open")
        #expect(alreadyCopy.announcement == "\(tile.rawValue) already open. No launch request sent.")
        #expect(alreadyCopy.symbol != verifiedCopy.symbol)
        #expect(alreadyCopy.detail.contains("This Mac sent no launch request."))
        #expect(!alreadyCopy.headline.localizedCaseInsensitiveContains("opened"))

        try #require(already.command(.relaunch, at: at(2200)) != nil)
        let reopening = Copy(machine: already, page: .favorites)
        #expect(reopening.announcement == reopening.headline)
        #expect(!reopening.announcement.contains("No launch request"))

        var notSent = try activeFavoritesMachine()
        try notSent.receive(tileLine(6, .nativeNotSent, tile), at: at(2000))
        let notSentCopy = Copy(machine: notSent, page: .favorites)
        #expect(notSentCopy.headline == "\(tile.rawValue) not sent")
        #expect(notSentCopy.announcement == "\(tile.rawValue) not sent. No launch request sent.")
        #expect(notSentCopy.symbol != verifiedCopy.symbol)
        #expect(notSentCopy.detail.contains("This Mac sent no request to open \(tile.rawValue)."))
        #expect(!notSentCopy.headline.localizedCaseInsensitiveContains("opened"))
    }

    // Defensive fallback: even if a synthetic non-favorites machine reaches `selected`,
    // `.favorites` never claims launch credit or Stage B's "Only Jellyfin opens" copy.
    var simulated = OperatorMachine()
    try simulated.receive(line(0, .idle), at: at(0))
    #expect(simulated.command(.start, at: at(0)) != nil)
    try simulated.receive(line(1, .waiting), at: at(100))
    try simulated.receive(line(2, .comparing, compare), at: at(200))
    #expect(simulated.command(.match, at: at(1000)) != nil)
    try simulated.receive(line(3, .active), at: at(1100))
    try simulated.receive(tileLine(4, .selected, .hulu), at: at(1200))
    let fallback = Copy(machine: simulated, page: .favorites)
    #expect(fallback.headline == "Hulu chosen without verification")
    #expect(fallback.detail.contains("No opening was verified"))
    #expect(!fallback.detail.contains("Only Jellyfin opens"))
    #expect(!fallback.detail.localizedCaseInsensitiveContains("simulat"))
}

@Test(.timeLimit(.minutes(2))) @MainActor func favoritesJellyfinConfirmationIsLiveAndTruthful() throws {
    let livePanel = JellyfinConfirmationPanel.text(page: .favorites)
    #expect(livePanel == JellyfinConfirmationPanel.text(live: true))
    #expect(livePanel == JellyfinConfirmationPanel.text(page: .jellyfin))
    for text in [livePanel.title, livePanel.detail, livePanel.label, livePanel.hint, livePanel.stop] {
        #expect(!text.localizedCaseInsensitiveContains("simulat"))
    }
    #expect(livePanel.detail.contains("sign-in screen or library"))
    #expect(livePanel.hint.contains("Sends nothing to the TV"))
    #expect(JellyfinConfirmationPanel.text(page: .simulated) == JellyfinConfirmationPanel.text(live: false))
    #expect(JellyfinConfirmationPanel.text(page: .fixedPage) == JellyfinConfirmationPanel.text(live: false))

    var m = try activeFavoritesMachine()
    try m.receive(line(6, .confirmingJellyfin), at: at(2000))
    let confirming = Copy(machine: m, page: .favorites)
    #expect(confirming.headline == "Check the selected TV")
    #expect(confirming.announcement == "Check the selected TV to confirm Jellyfin")
    #expect(confirming.detail.contains("sign-in screen or library"))
    #expect(confirming.detail.contains("message from the page never counts"))
    #expect(!confirming.detail.localizedCaseInsensitiveContains("simulat"))

    let signedOutConfirming = Copy(machine: m, signedOutCheck: true, page: .favorites)
    #expect(signedOutConfirming.headline == "Check the selected TV")
    #expect(signedOutConfirming.announcement == "Check the selected TV")
    #expect(signedOutConfirming.detail == "Do not enter any account information.")

    #expect(m.command(.confirmJellyfin, at: at(2800)) != nil)
    try m.receive(line(7, .confirmedJellyfin), at: at(2900))
    let confirmed = Copy(machine: m, page: .favorites)
    #expect(confirmed.headline == "Jellyfin opening confirmed")
    #expect(confirmed.announcement == "Jellyfin opening confirmed")
    #expect(confirmed.detail.contains("Sign-in and playback are separate checks"))
    #expect(confirmed.detail.contains("Quick Connect"))
    #expect(confirmed.detail.contains("Never type a Jellyfin password on this Mac"))

    let signedOutConfirmed = Copy(machine: m, signedOutCheck: true, page: .favorites)
    #expect(signedOutConfirmed.headline == "Signed-out view confirmed")
}

@Test(.timeLimit(.minutes(2))) @MainActor func favoritesWarningsRecoveryAndNoticesPreserveSafetyCopy() throws {
    // 1. Warning on this TV (explicit `this` or legacy nil).
    for extra in ["", #","set":"this""#] {
        var m = try activeFavoritesMachine()
        try m.receive(tileLine(6, .nativePending, .netflix), at: at(2000))
        try m.receive(line(7, .warning, extra), at: at(12_000))
        let warning = Copy(machine: m, page: .favorites)
        #expect(warning.headline == "Unconfirmed result")
        #expect(warning.announcement == "Unconfirmed result. Check the TV before acknowledging.")
        #expect(warning.detail.contains("could not verify a launcher, Jellyfin or TV app opening"))
        #expect(warning.detail.contains("Acknowledging never turns it into a pass."))
        #expect(!warning.detail.localizedCaseInsensitiveContains("simulat"))

        #expect(m.command(.acknowledge, at: at(12_200)) != nil)
        try m.receive(line(8, .acknowledged), at: at(12_300))
        let ack = Copy(machine: m, page: .favorites)
        #expect(ack.headline == "Acknowledged")
        #expect(ack.detail == Copy.acknowledged)
    }

    // 2. Warning belonging to another TV cannot be cleared on this TV.
    var otherTV = try activeFavoritesMachine()
    try otherTV.receive(tileLine(6, .nativePending, .spotify), at: at(2000))
    try otherTV.receive(line(7, .warning, #","set":"other""#), at: at(12_000))
    let otherCopy = Copy(machine: otherTV, page: .favorites)
    #expect(otherCopy.headline == "Unconfirmed result on another TV")
    #expect(otherCopy.announcement == "Unconfirmed result on another TV. Checking this TV cannot clear it. Stop and select the original TV.")
    #expect(otherCopy.detail.contains("Checking this TV cannot clear it"))

    // 3. Warning with unknown TV requires checking the original TV.
    var unknownTV = try activeFavoritesMachine()
    try unknownTV.receive(tileLine(6, .nativePending, .peacock), at: at(2000))
    try unknownTV.receive(line(7, .warning, #","set":"unknown""#), at: at(12_000))
    let unknownCopy = Copy(machine: unknownTV, page: .favorites)
    #expect(unknownCopy.headline == "Unconfirmed result, TV unknown")
    #expect(unknownCopy.announcement == "Unconfirmed result, TV unknown. Check the original TV before acknowledging. If you cannot identify it, leave the warning in place.")
    #expect(unknownCopy.detail.contains("Check the TV that had the earlier opening"))

    // 4. Every NoticeRow string in `.favorites` avoids rehearsal/simulation wording.
    for notice in allNotices {
        let text = NoticeRow.text(notice, page: .favorites)
        #expect(!text.localizedCaseInsensitiveContains("simulat"), "\(notice)")
        #expect(!text.localizedCaseInsensitiveContains("rehearsal"), "\(notice)")
    }
    #expect(NoticeRow.text(.notConfigured, page: .favorites).contains("seven-favorites host"))
    #expect(NoticeRow.text(.notConfigured, page: .favorites).contains("Stop and disconnect"))
    #expect(NoticeRow.text(.stopped, page: .favorites).contains("not signed out"))
    #expect(NoticeRow.text(.stopped, page: .favorites).contains("not cancelled"))
    #expect(NoticeRow.text(.hostExited, page: .favorites).contains("trial listeners on this Mac stopped"))
    #expect(NoticeRow.text(.launchUnresolved, page: .favorites).contains("Check the original TV"))

    // 5. Earlier modes preserve their exact NoticeRow and Copy wording.
    #expect(NoticeRow.text(.stopped, page: .simulated) == "Rehearsal stopped.")
    #expect(NoticeRow.text(.stopped, page: .fixedPage) == "Rehearsal stopped.")
    #expect(NoticeRow.text(.stopped, page: .jellyfin)
            == "Stopped. Every trial listener on this Mac is closed. Jellyfin was not signed out.")
    #expect(NoticeRow.text(.notConfigured, page: .jellyfin).contains("Jellyfin host"))

    var jellyWarning = try activeFavoritesMachine()
    try jellyWarning.receive(line(6, .warning), at: at(12_000))
    let jellyCopy = Copy(machine: jellyWarning, page: .jellyfin)
    #expect(jellyCopy.headline == "Unconfirmed result")
    #expect(jellyCopy.announcement == "Unconfirmed result")
    #expect(jellyCopy.detail.contains("launcher or a Jellyfin opening"))
}

@Test(.timeLimit(.minutes(2))) @MainActor func cleanupFailureIsAnnouncedOnceAlongsideStop() {
    let machine = OperatorMachine()
    let failure = NoticeRow.text(.cleanupFailed, page: .favorites)
    let stopped = Copy(machine: machine, phase: .stopped, notice: .stopped, page: .favorites, cleanupFailed: true)
    #expect(stopped.announcement == NoticeRow.text(.stopped, page: .favorites) + " " + failure)
    let onlyFailure = Copy(machine: machine, phase: .stopped, notice: .cleanupFailed, page: .favorites, cleanupFailed: true)
    #expect(onlyFailure.announcement == failure)
}
