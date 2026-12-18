import AppKit
import SwiftUI

/// Which build the operator panel describes. Copy only: it grants nothing and never reaches the host.
public enum OperatorPage: Equatable, Sendable {
    /// The original rehearsal. Every launch and choice is simulated.
    case simulated
    /// Stage A: Start and Relaunch open the fixed launcher page. Tile choices stay simulated.
    case fixedPage
    /// Stage B: the fixed launcher page, then the approved Jellyfin page confirmed on this Mac.
    case jellyfin
}

public struct OperatorView: View {
    private let stop: () -> Void
    /// Copy only. Says what Start, Relaunch and a tile choice actually do in this build.
    private let page: OperatorPage
    public init(session: OperatorSession, fixedPage: Bool = false, onStop: (() -> Void)? = nil) {
        self.init(session: session, page: fixedPage ? .fixedPage : .simulated, onStop: onStop)
    }
    public init(session: OperatorSession, page: OperatorPage, onStop: (() -> Void)? = nil) {
        self.session = session
        self.page = page
        self.stop = onStop ?? { session.perform(.stop) }
    }
    @ObservedObject var session: OperatorSession
    @State private var confirmingAcknowledge = false

    public var body: some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { _ in
            let now = ContinuousClock.now
            VStack(alignment: .leading, spacing: 20) {
                if session.signedOutCheck {
                    Label("Signed-out check only · Do not sign in or start Quick Connect", systemImage: "shield")
                        .font(.headline)
                } else {
                    RehearsalBanner(page: page)
                }
                StatusCard(copy: Copy(session: session, page: page))
                if session.machine.state == .comparing, let comparison = session.machine.event?.comparison {
                    ComparisonPanel(comparison: comparison,
                                    canMatch: session.allows(.match),
                                    match: { session.perform(.match) },
                                    mismatch: { stop() })
                }
                if session.machine.state == .confirmingJellyfin {
                    JellyfinConfirmationPanel(live: page == .jellyfin, check: session.signedOutCheck,
                                              canConfirm: session.allows(.confirmJellyfin),
                                              canStop: session.allows(.stop),
                                              confirm: { session.perform(.confirmJellyfin) },
                                              stop: { stop() })
                }
                if let remaining = session.machine.remaining(at: now) {
                    let kind = Countdown.kind(session.machine.state, page: page)
                    Countdown(remaining: remaining, kind: kind, page: page)
                }
                if let notice = session.notice {
                    NoticeRow(notice: notice, page: page)
                }
                if session.cleanupFailed && session.notice != .cleanupFailed {
                    NoticeRow(notice: .cleanupFailed, page: page)
                }
                Spacer(minLength: 0)
                actions
                if page == .jellyfin && !session.signedOutCheck {
                    JellyfinGuidance()
                }
                Text(page == .jellyfin
                    ? "Stop closes every trial listener on this Mac and may interrupt playback. It does not sign anyone out of Jellyfin. Press Home on the remote to return to Vizio Home."
                    : "Stop closes the rehearsal on this Mac. Press Home on the remote to return to Vizio Home.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(24)
        }
        .onChange(of: session.machine.state) { _ in
            announce(Copy(session: session, page: page).headline)
        }
        .onChange(of: session.notice) { notice in
            if let notice { announce(NoticeRow.text(notice, page: page)) }
        }
        .confirmationDialog("Acknowledge the unconfirmed result?", isPresented: $confirmingAcknowledge) {
            Button(Copy.acknowledgeLabel(session.machine.event?.set)) { session.perform(.acknowledge) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(Copy.acknowledgmentDetail(session.machine.event?.set))
        }
    }

    private var actions: some View {
        HStack(spacing: 12) {
            Button("Start") { session.perform(.start) }
                .disabled(!session.allows(.start))
                .help(startHelp)
            Button("Relaunch") { session.perform(.relaunch) }
                .disabled(!session.allows(.relaunch))
                .help(page == .simulated
                    ? "Ends the old screen's authority and opens a fresh session."
                    : "Ends the old screen's authority and asks the TV to open the fixed launcher page once more.")
            if session.machine.state == .warning, session.machine.event?.set != .other {
                Button("Acknowledge…") { confirmingAcknowledge = true }
                    .disabled(!session.allows(.acknowledge))
            }
            Spacer()
            Button(role: .destructive) { stop() } label: {
                Label("Stop", systemImage: "stop.fill")
            }
            .keyboardShortcut(.cancelAction)
            .disabled(!session.allows(.stop))
            .help("Always available. Closes the host and all trial listeners.")
        }
        .controlSize(.large)
    }

    private var startHelp: String {
        switch page {
        case .jellyfin: "Starts a fresh host. It checks the Jellyfin server, then this Mac asks the selected TV to open the fixed launcher page once."
        case .fixedPage: "Starts a fresh host and asks the selected TV to open the fixed launcher page once."
        case .simulated: "Starts a fresh host and one launcher session. Wait for “Waiting for the TV screen” before opening the launcher."
        }
    }

    private func announce(_ text: String) {
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: text,
                                        .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }
}

private struct RehearsalBanner: View {
    let page: OperatorPage

    private var title: String {
        switch page {
        case .jellyfin: "Jellyfin trial · Confirm each opening on this Mac"
        case .fixedPage: "Fixed launcher rehearsal · Tiles simulated"
        case .simulated: "Rehearsal only · No TV control"
        }
    }

    private var detail: String {
        switch page {
        case .jellyfin:
            "Start and Relaunch open only the fixed launcher page on the selected TV. Choosing Jellyfin there opens the approved Jellyfin page on the TV. This Mac never sees Jellyfin passwords, sign-in or the library."
        case .fixedPage:
            "Start and Relaunch open only the fixed launcher page on the selected TV. Choosing a tile launches nothing and is not playback evidence."
        case .simulated:
            "Signed grid rehearsal. Choosing a tile launches nothing and is not playback evidence."
        }
    }

    var body: some View {
        let tint = page == .jellyfin ? Color.accentColor : .yellow
        HStack(spacing: 10) {
            Image(systemName: page == .jellyfin ? "tv" : "exclamationmark.shield.fill")
                .font(.title2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.headline)
                Text(detail)
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .foregroundStyle(.primary)
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.22), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(tint.opacity(0.8)))
        .accessibilityElement(children: .combine)
    }
}

/// Stage B only. Privacy, Quick Connect and how to leave a shared TV. Fixed text.
struct JellyfinGuidance: View {
    struct Item: Hashable, Sendable {
        let symbol: String
        let text: String
        init(_ symbol: String, _ text: String) { self.symbol = symbol; self.text = text }
    }

    static let items: [Item] = [
        Item("lock", "Sign in on the TV with Quick Connect and approve it from your own signed-in phone or computer. Keep the code private. Never type a Jellyfin password on this Mac."),
        Item("wifi.exclamationmark", "Jellyfin traffic on this network is not encrypted. Use the trial only on the trusted home network."),
        Item("rectangle.portrait.and.arrow.right", "Before leaving a shared TV, sign out in Jellyfin with the remote. Reopen Jellyfin and check that it asks for a new sign-in."),
        Item("stop.circle", "Stop, Forget and quitting close every trial listener and may interrupt playback. None of them signs anyone out of Jellyfin or stops the household server."),
        Item("house", "Press Home on the remote at any time to return to Vizio Home.")
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Privacy and leaving the TV")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            ForEach(Self.items, id: \.self) { item in
                Label {
                    Text(item.text).fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: item.symbol).accessibilityHidden(true)
                }
                .font(.callout)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .contain)
    }
}

private struct StatusCard: View {
    let copy: Copy

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: copy.symbol)
                .font(.system(size: 28))
                .foregroundStyle(copy.tint)
                .frame(width: 36)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(copy.headline)
                    .font(.title2.weight(.semibold))
                Text(copy.detail)
                    .font(.body)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct ComparisonPanel: View {
    let comparison: Comparison
    let canMatch: Bool
    let match: () -> Void
    let mismatch: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("On the TV: Jellyfin highlighted and the same three groups", systemImage: "tv")
                .font(.headline)
            HStack(spacing: 14) {
                ForEach(Array(comparison.groups.enumerated()), id: \.offset) { index, group in
                    Text(group)
                        .font(.system(size: 40, weight: .semibold, design: .monospaced))
                        .padding(.vertical, 10)
                        .padding(.horizontal, 16)
                        .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                        .accessibilityLabel("Group \(index + 1): " + group.map(String.init).joined(separator: " "))
                }
            }
            .textSelection(.disabled)
            HStack(spacing: 12) {
                Button(action: match) {
                    Label("Match", systemImage: "checkmark.circle.fill")
                        .font(.title3.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.borderedProminent)
                .tint(.green)
                .disabled(!canMatch)
                .accessibilityHint("Only if Jellyfin is highlighted and all three groups match the TV exactly.")
                Button(action: mismatch) {
                    Label("Doesn't match · Stop", systemImage: "xmark.octagon.fill")
                        .font(.title3)
                        .frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.bordered)
                .tint(.red)
                .accessibilityHint("Stops the host. Press Home on the remote.")
            }
            .controlSize(.large)
        }
        .padding(16)
        .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
    }
}

/// Explicit local confirmation for the current Jellyfin attempt. Never has a default action shortcut.
/// The session accepts one confirmation per revision, only after arming and before the deadline.
struct JellyfinConfirmationPanel: View {
    /// Stage B: Jellyfin really opens on the TV. Otherwise the attempt is simulated.
    let live: Bool
    var check = false
    let canConfirm: Bool
    let canStop: Bool
    let confirm: () -> Void
    let stop: () -> Void

    struct Wording: Equatable {
        let title, detail, label, hint, stop: String
    }

    static func text(live: Bool) -> Wording {
        live
            ? Wording(title: "Is Jellyfin showing on the TV?",
                    detail: "Confirm on this Mac only if the selected TV shows the Jellyfin sign-in screen or library. Sign-in and playback are checked separately.",
                    label: "Confirm Jellyfin is showing on the TV",
                    hint: "Confirms only this opening, on this Mac. Sends nothing to the TV.",
                    stop: "Not showing · Stop")
            : Wording(title: "Simulation only · Confirm Jellyfin locally",
                    detail: "No command was sent to the TV and this is not playback evidence. Confirm only this simulated Jellyfin attempt within 10 seconds, or let it expire to an unconfirmed warning.",
                    label: "Confirm Jellyfin in simulation",
                    hint: "Explicitly confirms this simulated Jellyfin attempt on this Mac. Sends no TV command and is not playback evidence.",
                    stop: "Don't confirm · Stop")
    }

    var body: some View {
        let copy = check ? Wording(title: "Signed-out TV layout visible?",
            detail: "Require the public server check to pass and the signed-out TV layout to appear. Stop on any warning or retained account.",
            label: "Confirm signed-out layout", hint: "Confirms this view only. No sign-in or approval is granted.",
            stop: "Not showing · Stop") : Self.text(live: live)
        VStack(alignment: .leading, spacing: 16) {
            Label(copy.title, systemImage: "tv")
                .font(.headline)
            Text(copy.detail)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { buttons(copy) }.fixedSize(horizontal: true, vertical: false)
                VStack(spacing: 12) { buttons(copy) }
            }
            .controlSize(.large)
        }
        .padding(16)
        .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
    }

    @ViewBuilder
    private func buttons(_ copy: Wording) -> some View {
        Button(action: confirm) {
            Label("Confirm Jellyfin", systemImage: "checkmark.circle.fill")
                .font(.title3.weight(.semibold))
                .frame(maxWidth: .infinity, minHeight: 36)
        }
        .buttonStyle(.borderedProminent)
        .tint(.green)
        .disabled(!canConfirm)
        .accessibilityLabel(copy.label)
        .accessibilityHint(copy.hint)
        Button(action: stop) {
            Label(copy.stop, systemImage: "xmark.octagon.fill")
                .font(.title3)
                .frame(maxWidth: .infinity, minHeight: 36)
        }
        .buttonStyle(.bordered)
        .tint(.red)
        .disabled(!canStop)
        .accessibilityHint("Stops the host without confirming. Press Home on the remote.")
    }
}

struct Countdown: View {
    enum Kind: Equatable, Sendable {
        case launch, match, confirmJellyfin
    }

    static func kind(_ state: HostState?, fixedPage: Bool = false) -> Kind {
        kind(state, page: fixedPage ? .fixedPage : .simulated)
    }

    static func kind(_ state: HostState?, page: OperatorPage) -> Kind {
        if page == .fixedPage && state != .comparing { return .launch }
        // Stage B keeps one ten-second window from Start through Match.
        if page == .jellyfin && state != .comparing && state != .confirmingJellyfin { return .launch }
        return switch state {
        case .launchPending?: .launch
        case .confirmingJellyfin?: .confirmJellyfin
        default: .match
        }
    }

    let remaining: Duration
    let kind: Kind
    let page: OperatorPage
    var fixedPage: Bool { page == .fixedPage }

    init(remaining: Duration, kind: Kind, fixedPage: Bool = false) {
        self.init(remaining: remaining, kind: kind, page: fixedPage ? .fixedPage : .simulated)
    }

    init(remaining: Duration, kind: Kind, page: OperatorPage) {
        self.remaining = remaining
        self.kind = kind
        self.page = page
    }

    var fractionRemaining: Double {
        let window = fixedPage && kind == .match ? OperatorMachine.matchWindow : OperatorMachine.window
        return min(max(remaining / window, 0), 1)
    }

    static func text(remaining: Duration, kind: Kind, fixedPage: Bool = false) -> String {
        text(remaining: remaining, kind: kind, page: fixedPage ? .fixedPage : .simulated)
    }

    static func text(remaining: Duration, kind: Kind, page: OperatorPage) -> String {
        let seconds = Double(remaining.components.seconds) + Double(remaining.components.attoseconds) / 1e18
        let whole = Int(seconds.rounded(.up))
        let fixedPage = page == .fixedPage
        switch kind {
        case .launch where page == .jellyfin:
            return whole > 0
                ? "\(whole) s left to open the launcher and match"
                : "Time is up. The host stops and warns if the request may have been sent."
        case .confirmJellyfin where page == .jellyfin:
            return whole > 0
                ? "About \(whole) s left to confirm Jellyfin on this Mac"
                : "Time is up. This opening is unconfirmed; waiting for the host."
        case .launch where fixedPage:
            return whole > 0
                ? "\(whole) s left to open the launcher"
                : "Time is up. The host stops and warns if the request may have been sent."
        case .launch:
            return whole > 0
                ? "\(whole) s left to finish the simulated launch and match"
                : "Time is up. The host stops and keeps the warning."
        case .match:
            return whole > 0 ? "\(whole) s left to match" : "Time is up. Match is closed; waiting for the host."
        case .confirmJellyfin:
            return whole > 0
                ? "\(whole) s left to confirm Jellyfin (simulation)"
                : "Time is up. Confirmation is closed; waiting for the host."
        }
    }

    var body: some View {
        let seconds = Double(remaining.components.seconds) + Double(remaining.components.attoseconds) / 1e18
        let whole = Int(seconds.rounded(.up))
        VStack(alignment: .leading, spacing: 6) {
            ProgressView(value: fractionRemaining)
                .tint(whole <= 3 ? .red : .accentColor)
                .accessibilityHidden(true)
            Text(Self.text(remaining: remaining, kind: kind, page: page))
                .font(.callout.monospacedDigit())
        }
        .accessibilityElement(children: .combine)
    }
}

struct NoticeRow: View {
    let notice: Notice
    var page: OperatorPage = .simulated

    static func text(_ notice: Notice, page: OperatorPage = .simulated) -> String {
        if page == .jellyfin, let text = jellyfin(notice) { return text }
        return switch notice {
        case .notConfigured: "This build has no host configured, so Start is unavailable."
        case .unavailable: "The host did not become ready. Nothing was started on the TV."
        case .refused: "No reply yet. Check the TV before taking another action."
        case .violation: "The host sent an unexpected message and was stopped. Press Home on the remote."
        case .hostExited: "The host closed. Press Home on the remote. Any saved warning appears on the next Start."
        case .recoveredWarning: "A previous run left an unconfirmed result. Check the TV before acknowledging."
        case .stopped: "Rehearsal stopped."
        case .launcherUnavailable: "Launcher unavailable. No launch was sent. Press Start to try again."
        case .launcherStuck:
            "The launcher has not stopped. Quit and reopen the app to check for a saved warning."
        case .cleanupFailed:
            "The host could not confirm cleanup. Check for a saved warning on the next Start."
        case .cleanupTimeout:
            "The host took too long to confirm the journal update. The rehearsal stopped. Check for a saved warning on the next Start."
        case .launchUnresolved:
            "Launch unconfirmed. The rehearsal stopped. Press Start to check for a saved warning. If one appears, acknowledge it before starting again."
        }
    }

    /// Stage B wording where it differs. Nil keeps the shared text.
    private static func jellyfin(_ notice: Notice) -> String? {
        switch notice {
        case .notConfigured:
            "This Mac could not prepare the Jellyfin host for this TV, so Start is unavailable. Choose Stop and disconnect, check the approved settings and verify this TV again."
        case .unavailable:
            "The host did not become ready. Nothing was sent to the TV. Check that the Jellyfin server is on, then press Start."
        case .stopped:
            "Stopped. Every trial listener on this Mac is closed. Jellyfin was not signed out."
        case .hostExited:
            "The host closed, so Jellyfin from this Mac stopped. Press Home on the remote. Saved warnings appear after the server checks pass."
        case .cleanupTimeout:
            "The host took too long to confirm the journal update. The trial stopped. Check for a saved warning after the server checks pass."
        case .launchUnresolved:
            "Opening unconfirmed. The trial stopped. Start checks the server before showing any saved warning. Check the original TV before acknowledging."
        default:
            nil
        }
    }

    var body: some View {
        Label(Self.text(notice, page: page), systemImage: "info.circle")
            .font(.callout)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Fixed wording for every state. Only the canonical tile name is ever interpolated.
struct Copy {
    static let acknowledgment = "Check the TV first. The earlier request may still arrive. Acknowledging clears the warning and sends no new request."
    static let acknowledged = "The earlier request may still arrive. Acknowledging sent no new request. Press Start or Relaunch separately when the TV is ready."

    /// Supervised warnings name the original TV explicitly. The original rehearsal keeps its wording.
    static func acknowledgeLabel(_ set: WarningSet?) -> String {
        switch set {
        case nil, .other?: "I checked the TV · Acknowledge"
        case .selected?: "I checked this TV, which had the opening · Acknowledge"
        case .unknown?: "I checked the TV that had the earlier opening · Acknowledge"
        }
    }

    static func acknowledgmentDetail(_ set: WarningSet?) -> String {
        switch set {
        case nil, .other?: acknowledgment
        case .selected?:
            "Check this TV first. It had the unconfirmed opening, and that request may still arrive later. Acknowledging clears the warning and sends no new request."
        case .unknown?:
            "This saved warning does not say which TV it belongs to. Check the TV that had the earlier opening, even if another TV is selected now. That request may still arrive later. Acknowledging clears the warning and sends no new request."
        }
    }

    /// A supervised warning the selected TV cannot settle by itself. Nil for every other case.
    @MainActor
    static func unsettledWarning(_ machine: OperatorMachine) -> (String, Color, String, String)? {
        guard machine.state == .warning else { return nil }
        switch machine.event?.set {
        case .other?:
            return ("exclamationmark.triangle.fill", .orange, "Unconfirmed result on another TV",
                    "A different TV had an opening that was never confirmed, and its request may still arrive. Checking this TV cannot clear it. Press Stop, select the TV that had the opening and check it. Pair it again if it was forgotten, then acknowledge there.")
        case .unknown?:
            return ("exclamationmark.triangle.fill", .orange, "Unconfirmed result, TV unknown",
                    "A saved warning does not say which TV it belongs to, and its request may still arrive. Check the TV that had the earlier opening, even if it is not the one selected now. If you cannot identify it, leave this warning in place. Acknowledge only after checking that TV.")
        default:
            return nil
        }
    }

    @MainActor
    static func unsettledWarning(_ session: OperatorSession) -> (String, Color, String, String)? {
        unsettledWarning(session.machine)
    }

    let symbol: String
    let tint: Color
    let headline: String
    let detail: String

    @MainActor
    init(session: OperatorSession, fixedPage: Bool = false) {
        self.init(session: session, page: fixedPage ? .fixedPage : .simulated)
    }

    @MainActor
    init(session: OperatorSession, page: OperatorPage) {
        self.init(machine: session.machine, phase: session.phase, notice: session.notice,
                  signedOutCheck: session.signedOutCheck, page: page)
    }

    @MainActor
    init(machine: OperatorMachine, phase: Phase = .running, notice: Notice? = nil,
         signedOutCheck: Bool = false, page: OperatorPage = .simulated) {
        if phase == .stopped && notice == .notConfigured {
            (symbol, tint, headline, detail) = ("exclamationmark.triangle", .orange, "Host unavailable",
                "This Mac could not prepare the host. No request was sent.")
            return
        }
        if signedOutCheck && phase == .running {
            switch machine.state {
            case .confirmingJellyfin:
                (symbol, tint, headline, detail) = ("eye", .accentColor, "Check the selected TV", "Do not enter any account information.")
                return
            case .confirmedJellyfin:
                (symbol, tint, headline, detail) = ("checkmark.circle", .green, "Signed-out view confirmed",
                    "Press Home, then stop the check. Sign-in requires separate approval and a fresh app launch.")
                return
            default: break
            }
        }
        let specific: (String, Color, String, String)? = switch page {
        case .simulated: nil
        case .fixedPage: Self.fixedPage(machine: machine, phase: phase, notice: notice)
        case .jellyfin: Self.jellyfin(machine: machine, phase: phase, notice: notice)
        }
        if let copy = specific {
            (symbol, tint, headline, detail) = copy
            return
        }
        switch (phase, machine.state) {
        case (.launching, _):
            (symbol, tint, headline, detail) = ("hourglass", .secondary, "Starting the host…",
                "The launcher session begins as soon as the host is ready.")
        case (.stopping, _):
            (symbol, tint, headline, detail) = ("stop.circle", .secondary, "Stopping…",
                "Closing the host and every trial listener.")
        case (.stopped, _) where notice == .launcherUnavailable:
            (symbol, tint, headline, detail) = ("xmark.circle", .orange, "Launcher unavailable",
                "The launch window expired before the request could be sent.")
        case (.stopped, _) where notice == .launcherStuck:
            (symbol, tint, headline, detail) = ("stop.circle", .secondary, "Host stopped",
                "Start is locked while the previous launcher is still running.")
        case (_, nil):
            (symbol, tint, headline, detail) = ("power", .secondary, "Host stopped",
                "Press Home on the remote and confirm Vizio Home is showing. Press Start and wait for this window to say “Waiting for the TV screen”.")
        case (.running, _) where machine.awaitingGrant:
            (symbol, tint, headline, detail) = ("clock", .secondary, "Waiting for the host",
                "The host is preparing the simulated launch or saving its result. Stop is available.")
        case (_, .idle?):
            (symbol, tint, headline, detail) = ("circle", .secondary, "Ready",
                "Wait for the Mac to finish preparing the rehearsal before opening the TV screen.")
        case (_, .launchPending?) where machine.clearingNonDispatch:
            (symbol, tint, headline, detail) = ("clock", .secondary, "Saving the launch result",
                "The simulated request was never sent. Wait for the host to finish saving before relaunching.")
        case (_, .launchPending?):
            (symbol, tint, headline, detail) = ("paperplane", .accentColor, "Simulating a launcher request",
                "Waiting for the simulated reply. Match and Relaunch stay off until it answers. Stop is always available.")
        case (_, .waiting?) where machine.supervised:
            (symbol, tint, headline, detail) = ("tv", .accentColor, "Waiting for the simulated screen",
                "The launcher accepted the request. Wait for the comparison before pressing Match.")
        case (_, .waiting?):
            (symbol, tint, headline, detail) = ("tv", .accentColor, "Waiting for the TV screen",
                "Open the launcher on the TV now. The comparison appears here once the page is ready.")
        case (_, .comparing?) where machine.savingMatch:
            (symbol, tint, headline, detail) = ("clock", .secondary, "Saving the match",
                "Wait for the host to confirm the match. Stop is available.")
        case (_, .comparing?):
            (symbol, tint, headline, detail) = ("eye", .accentColor, "Compare with the TV",
                "Press Match only if Jellyfin is highlighted and every group is identical. Otherwise press Doesn't match.")
        case (_, .matchSaved?):
            (symbol, tint, headline, detail) = ("clock", .secondary, "Match saved · Waiting for the TV",
                "The screen must answer before it accepts a choice. Stop is available.")
        case (_, .active?):
            (symbol, tint, headline, detail) = ("checkmark.seal", .green, "Screen accepted",
                "The viewer can choose one tile with the remote. Nothing will launch.")
        case (_, .selected?):
            let name = machine.event?.tile?.rawValue ?? "A tile"
            (symbol, tint, headline, detail) = ("hand.tap", .green, "\(name) selected in simulation",
                "Nothing was launched. Press Home on the remote, then Relaunch for another round.")
        case (_, .confirmingJellyfin?):
            (symbol, tint, headline, detail) = ("clock", .accentColor, "Confirm Jellyfin in simulation",
                "Jellyfin was chosen in simulation. Nothing was sent to the TV. Press Confirm Jellyfin on this Mac within 10 seconds, or wait for the unconfirmed warning.")
        case (_, .confirmedJellyfin?):
            (symbol, tint, headline, detail) = ("checkmark.seal.fill", .green, "Jellyfin confirmed in simulation",
                "Confirmed locally for this simulated attempt only. Nothing was launched and this is not playback evidence. Press Home on the remote, then Relaunch for another round.")
        case (_, .nativePending?):
            let name = machine.event?.tile?.rawValue ?? "App"
            (symbol, tint, headline, detail) = ("clock", .accentColor, "Checking \(name) on the TV",
                "Checking the current TV app and verifying \(name). Relaunch stays off until this finishes. Stop is always available.")
        case (_, .nativeVerified?):
            let name = machine.event?.tile?.rawValue ?? "App"
            (symbol, tint, headline, detail) = ("checkmark.seal.fill", .green, "\(name) opened on the TV",
                "Verified that the TV switched to \(name). Press Home on the remote, then Relaunch for a fresh launcher.")
        case (_, .nativeAlreadyOpen?):
            let name = machine.event?.tile?.rawValue ?? "App"
            (symbol, tint, headline, detail) = ("info.circle", .secondary, "\(name) already open",
                "\(name) was already open on the TV, so nothing was sent and no launch was credited. Press Home on the remote, then Relaunch for a fresh launcher.")
        case (_, .nativeNotSent?):
            let name = machine.event?.tile?.rawValue ?? "App"
            (symbol, tint, headline, detail) = ("xmark.circle", .orange, "\(name) not sent",
                "Nothing was sent to the TV for \(name) because the pre-launch check failed. Check the TV, press Home on the remote, then Relaunch.")
        case (_, .warning?):
            (symbol, tint, headline, detail) = ("exclamationmark.triangle.fill", .orange, "Unconfirmed result",
                "The previous rehearsal could not be confirmed. Check the TV before clearing this warning.")
        case (_, .acknowledged?):
            (symbol, tint, headline, detail) = ("checkmark.circle", .secondary, "Acknowledged",
                "Nothing was sent. Start or Relaunch separately when the TV is ready.")
        case (_, .ended?) where machine.launch == .notSent:
            (symbol, tint, headline, detail) = ("xmark.circle", .orange, "Launcher unavailable",
                "The simulated request was never sent, so nothing opened. Check the setup, then press Relaunch.")
        case (_, .pageEnded?):
            (symbol, tint, headline, detail) = ("checkmark.circle", .secondary, "Screen matched, session ended",
                "The old screen can no longer submit choices. Press Home, then Relaunch for a fresh screen.")
        case (_, .ended?):
            (symbol, tint, headline, detail) = ("moon", .secondary, "Session ended",
                "The old screen can no longer submit choices. Press Home on the remote, then Relaunch for a fresh screen.")
        case (_, .failed?):
            (symbol, tint, headline, detail) = ("xmark.octagon", .red, "The host reported a failure",
                "Press Home on the remote and press Stop. Start again with a fresh host.")
        }
    }

    /// Stage A wording where it differs: the launch is a real request to open the fixed
    /// launcher page, and every tile choice is still simulated. Nil keeps the shared copy.
    @MainActor
    private static func fixedPage(machine: OperatorMachine, phase: Phase, notice: Notice?) -> (String, Color, String, String)? {
        if let unsettled = unsettledWarning(machine) { return unsettled }
        switch (phase, machine.state) {
        case (.launching, _), (.stopping, _):
            return nil
        case (.stopped, _) where notice == .launcherUnavailable:
            return ("xmark.circle", .orange, "Launcher not opened",
                    "The opening window expired before the request was sent. Nothing changed on the TV.")
        case (.stopped, _) where notice == .launcherStuck:
            return nil
        case (_, nil):
            return ("power", .secondary, "Host stopped",
                    "Press Home on the remote and confirm Vizio Home is showing. Press Start. This Mac then asks the selected TV to open the launcher page once.")
        case (.running, _) where machine.awaitingGrant:
            return ("clock", .secondary, "Waiting for the host",
                    "The host is preparing the request to open the launcher or saving its result. Stop is available.")
        case (_, .idle?):
            return ("circle", .secondary, "Ready",
                    "Wait for this Mac to finish preparing. It opens the launcher on the TV itself.")
        case (_, .launchPending?) where machine.clearingNonDispatch:
            return ("clock", .secondary, "Saving the launch result",
                    "The request to open the launcher was never sent. Wait for the host to finish saving before relaunching.")
        case (_, .launchPending?):
            return ("paperplane", .accentColor, "Opening the launcher on the TV",
                    "This Mac is sending one request to open the launcher page. Match and Relaunch stay off until the TV answers. Stop is always available.")
        case (_, .waiting?):
            return ("tv", .accentColor, "Waiting for the TV screen",
                    "The TV accepted the request. That does not prove the page opened. Once the comparison appears, you have 30 seconds to press Match.")
        case (_, .active?):
            return ("checkmark.seal", .green, "Screen accepted",
                    "The viewer can choose one tile with the remote. Choices are simulated. Nothing will launch.")
        case (_, .warning?):
            return ("exclamationmark.triangle.fill", .orange, "Unconfirmed result",
                    "The request to open the launcher may have reached the TV without a timely match. Check the TV before clearing this warning.")
        case (_, .acknowledged?):
            return ("checkmark.circle", .secondary, "Acknowledged",
                    Self.acknowledged)
        case (_, .ended?) where machine.launch == .notSent:
            return ("xmark.circle", .orange, "Launcher not opened",
                    "The request to open the launcher was never sent, so nothing changed on the TV. Check the setup, then press Relaunch.")
        default:
            return nil
        }
    }

    /// Stage B wording. The launcher request is real and choosing Jellyfin opens the approved
    /// Jellyfin page on the TV. Launcher states the two stages share fall back to Stage A.
    @MainActor
    private static func jellyfin(machine: OperatorMachine, phase: Phase, notice: Notice?) -> (String, Color, String, String)? {
        if let unsettled = unsettledWarning(machine) { return unsettled }
        switch (phase, machine.state) {
        case (.launching, _), (.stopping, _):
            return nil
        case (.stopped, _) where notice == .launchUnresolved:
            return ("exclamationmark.triangle", .orange, "Launch unconfirmed",
                    "Check the original TV. The earlier request may still arrive.")
        case (.stopped, _) where notice == .launcherUnavailable || notice == .launcherStuck:
            return fixedPage(machine: machine, phase: phase, notice: notice)
        case (_, nil):
            return ("power", .secondary, "Host stopped",
                    "Press Home on the remote and confirm Vizio Home is showing. Press Start. The host checks the Jellyfin server first. Then this Mac asks the selected TV to open the launcher page once.")
        case (.running, _) where machine.awaitingGrant:
            return fixedPage(machine: machine, phase: phase, notice: notice)
        case (_, .waiting?):
            return ("tv", .accentColor, "Waiting for the TV screen",
                    "The TV accepted the request. That does not prove the page opened. Press Match within the same 10 seconds that began at Start or Relaunch.")
        case (_, .matchSaved?):
            return ("clock", .secondary, "Match saved · Waiting for the TV",
                    "The launcher on the TV must answer before OK opens Jellyfin. If the TV says the launcher ended, wait here. Relaunch becomes available once this Mac sees it closed. Stop is available.")
        case (_, .active?):
            return ("checkmark.seal", .green, "Screen accepted",
                    "The viewer can press OK on Jellyfin with the remote. Watch the TV. You confirm the opening on this Mac.")
        case (_, .selected?) where machine.event?.tile == .jellyfin:
            return ("hand.tap", .orange, "Jellyfin chosen",
                    "No Jellyfin opening is waiting for confirmation. Check the TV, press Home on the remote, then Relaunch.")
        case (_, .selected?):
            let name = machine.event?.tile?.rawValue ?? "A tile"
            return ("hand.tap", .secondary, "\(name) chosen",
                    "Only Jellyfin opens in this trial, so nothing was opened for this choice. Press Home on the remote, then Relaunch.")
        case (_, .confirmingJellyfin?):
            return ("eye", .accentColor, "Check the selected TV",
                    "Press Confirm Jellyfin only if the selected TV shows the Jellyfin sign-in screen or library now. Otherwise choose Not showing · Stop. A message from the page never counts.")
        case (_, .confirmedJellyfin?):
            return ("checkmark.seal.fill", .green, "Jellyfin opening confirmed",
                    "This opening is confirmed. Sign-in and playback are separate checks. On the TV, use Quick Connect and approve it privately from a signed-in device. Never type a Jellyfin password on this Mac.")
        case (_, .warning?):
            return ("exclamationmark.triangle.fill", .orange, "Unconfirmed result",
                    "A request to open the launcher or a Jellyfin opening was not confirmed in time. It may still appear on the TV. Check the TV before clearing this warning. Acknowledging never turns it into a pass.")
        case (_, .pageEnded?):
            return ("checkmark.circle", .secondary, "Launcher closed",
                    "The old launcher can no longer submit choices. Jellyfin from this Mac keeps working while the host runs. Press Home, then Relaunch for a fresh launcher.")
        case (_, .ended?) where machine.launch != .notSent:
            return ("moon", .secondary, "Session ended",
                    "The old launcher can no longer submit choices. Jellyfin from this Mac keeps working while the host runs. Press Home on the remote, then Relaunch for a fresh launcher.")
        case (_, .failed?):
            return ("xmark.octagon", .red, "The Jellyfin host reported a problem",
                    "Press Home, then Stop. Check that Jellyfin is on, reports the approved version and has Quick Connect enabled. Never change server settings to continue. A saved warning may still be pending. To review it without Jellyfin, use the updated fixed rehearsal on the original TV during an approved session.")
        default:
            return fixedPage(machine: machine, phase: phase, notice: notice)
        }
    }
}
