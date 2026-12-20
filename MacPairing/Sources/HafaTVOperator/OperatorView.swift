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
    /// Phase 2 (seven favorites): the fixed launcher page, approved Jellyfin confirmed on this Mac,
    /// and verified native TV app openings for the other six favorites.
    case favorites

    /// True when Jellyfin openings are real TV handoffs confirmed locally on this Mac.
    var usesLiveJellyfin: Bool {
        switch self {
        case .jellyfin, .favorites: true
        case .simulated, .fixedPage: false
        }
    }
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

    static func showsJellyfinGuidance(page: OperatorPage, signedOutCheck: Bool) -> Bool {
        page.usesLiveJellyfin && !signedOutCheck
    }

    static func footerText(page: OperatorPage) -> String {
        switch page {
        case .simulated, .fixedPage:
            "Stop closes the rehearsal on this Mac. Press Home on the remote to return to Vizio Home."
        case .jellyfin:
            "Stop closes every trial listener on this Mac and may interrupt playback. It does not sign anyone out of Jellyfin. Press Home on the remote to return to Vizio Home."
        case .favorites:
            "Stop closes every trial listener on this Mac and may interrupt Jellyfin playback. It does not sign anyone out of Jellyfin or cancel an app already opening on the TV. Press Home on the remote to return to Vizio Home."
        }
    }

    static func startHelp(page: OperatorPage) -> String {
        switch page {
        case .jellyfin, .favorites:
            "Starts a fresh host. It checks the Jellyfin server, then this Mac asks the selected TV to open the fixed launcher page once."
        case .fixedPage:
            "Starts a fresh host and asks the selected TV to open the fixed launcher page once."
        case .simulated:
            "Starts a fresh host and one launcher session. Wait for “Waiting for the TV screen” before opening the launcher."
        }
    }

    static func relaunchHelp(page: OperatorPage) -> String {
        switch page {
        case .simulated:
            "Ends the old screen's authority and opens a fresh session."
        case .fixedPage, .jellyfin, .favorites:
            "Ends the old screen's authority and asks the TV to open the fixed launcher page once more."
        }
    }

    static func stopHelp(page: OperatorPage) -> String {
        switch page {
        case .favorites:
            "Always available. Closes the host and all trial listeners without cancelling work already accepted by the TV."
        case .simulated, .fixedPage, .jellyfin:
            "Always available. Closes the host and all trial listeners."
        }
    }

    public var body: some View {
        let copy = Copy(session: session, page: page)
        TimelineView(.periodic(from: .now, by: 0.25)) { _ in
            let now = ContinuousClock.now
            VStack(alignment: .leading, spacing: 20) {
                if session.signedOutCheck {
                    Label("Signed-out check only · Do not sign in or start Quick Connect", systemImage: "shield")
                        .font(.headline)
                } else {
                    RehearsalBanner(page: page)
                }
                StatusCard(copy: copy)
                if session.machine.state == .comparing, let comparison = session.machine.event?.comparison {
                    ComparisonPanel(comparison: comparison,
                                    canMatch: session.allows(.match),
                                    match: { session.perform(.match) },
                                    mismatch: { stop() })
                }
                if session.machine.state == .confirmingJellyfin {
                    JellyfinConfirmationPanel(live: page.usesLiveJellyfin, check: session.signedOutCheck,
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
                if Self.showsJellyfinGuidance(page: page, signedOutCheck: session.signedOutCheck) {
                    JellyfinGuidance()
                }
                Text(Self.footerText(page: page))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(24)
        }
        // Startup can publish a warning and a recovery notice in one update.
        // Speak them together so one high-priority announcement cannot replace the other.
        .onChange(of: copy.announcement) { announce($0) }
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
                .help(Self.startHelp(page: page))
            Button("Relaunch") { session.perform(.relaunch) }
                .disabled(!session.allows(.relaunch))
                .help(Self.relaunchHelp(page: page))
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
            .help(Self.stopHelp(page: page))
        }
        .controlSize(.large)
    }

    private func announce(_ text: String) {
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: text,
                                        .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }
}

struct RehearsalBanner: View {
    struct Wording: Equatable, Sendable {
        let symbol: String
        let title: String
        let detail: String
    }

    let page: OperatorPage

    static func text(page: OperatorPage) -> Wording {
        switch page {
        case .favorites:
            Wording(symbol: "tv",
                    title: "Seven favorites · Supervised TV launcher",
                    detail: "Start and Relaunch open only the fixed launcher page on the selected TV. Jellyfin openings require confirmation on this Mac within 10 seconds. Available native apps are checked on the TV before and after dispatch. This Mac never sees Jellyfin passwords, sign-in or the library.")
        case .jellyfin:
            Wording(symbol: "tv",
                    title: "Jellyfin trial · Confirm each opening on this Mac",
                    detail: "Start and Relaunch open only the fixed launcher page on the selected TV. Choosing Jellyfin there opens the approved Jellyfin page on the TV. This Mac never sees Jellyfin passwords, sign-in or the library.")
        case .fixedPage:
            Wording(symbol: "exclamationmark.shield.fill",
                    title: "Fixed launcher rehearsal · Tiles simulated",
                    detail: "Start and Relaunch open only the fixed launcher page on the selected TV. Choosing a tile launches nothing and is not playback evidence.")
        case .simulated:
            Wording(symbol: "exclamationmark.shield.fill",
                    title: "Rehearsal only · No TV control",
                    detail: "Signed grid rehearsal. Choosing a tile launches nothing and is not playback evidence.")
        }
    }

    var body: some View {
        let wording = Self.text(page: page)
        let tint = page.usesLiveJellyfin ? Color.accentColor : .yellow
        HStack(spacing: 10) {
            Image(systemName: wording.symbol)
                .font(.title2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(wording.title)
                    .font(.headline)
                Text(wording.detail)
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

/// Stage B and seven-favorites privacy, Quick Connect and shared-TV exit guidance. Fixed text.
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
    /// Stage B and seven-favorites: Jellyfin really opens on the TV. Otherwise the attempt is simulated.
    let live: Bool
    var check = false
    let canConfirm: Bool
    let canStop: Bool
    let confirm: () -> Void
    let stop: () -> Void

    struct Wording: Equatable, Sendable {
        let title, detail, label, hint, stop: String
    }

    static func text(page: OperatorPage) -> Wording {
        text(live: page.usesLiveJellyfin)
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
        // Stage B and seven-favorites keep one ten-second window from Start through Match.
        if page.usesLiveJellyfin && state != .comparing && state != .confirmingJellyfin { return .launch }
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
        case .launch where page.usesLiveJellyfin:
            return whole > 0
                ? "\(whole) s left to open the launcher and match"
                : "Time is up. The host stops and warns if the request may have been sent."
        case .confirmJellyfin where page.usesLiveJellyfin:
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
        switch page {
        case .jellyfin:
            if let text = jellyfin(notice) { return text }
        case .favorites:
            if let text = favorites(notice) { return text }
        case .simulated, .fixedPage:
            break
        }
        return switch notice {
        case .notConfigured: "This build has no host configured, so Start is unavailable."
        case .unavailable: "The host did not become ready. Nothing was started on the TV."
        case .refused: "No reply yet. Check the TV before taking another action."
        case .violation: "The host sent an unexpected message and was stopped. Press Home on the remote."
        case .hostExited: "The host closed. Press Home on the remote. Any saved warning appears on the next Start."
        case .recoveredWarning: "This warning was saved during a previous session."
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

    /// Phase 2 (seven favorites) wording where it differs. Shared Stage B notices delegate to `jellyfin`.
    private static func favorites(_ notice: Notice) -> String? {
        switch notice {
        case .notConfigured:
            "This Mac could not prepare the seven-favorites host for this TV, so Start is unavailable. Choose Stop and disconnect, check the approved settings and verify this TV again."
        case .unavailable:
            "The host could not start. Nothing was sent to the TV. Check the TV connection and Jellyfin server before trying again."
        case .stopped:
            "Stopped. Every trial listener on this Mac is closed. Jellyfin was not signed out, and apps already opening on the TV are not cancelled."
        case .hostExited:
            "The host closed, so the trial listeners on this Mac stopped. Press Home on the remote. Saved warnings appear after the server checks pass."
        default:
            jellyfin(notice)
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
    /// VoiceOver announcement when this state becomes current.
    let announcement: String

    @MainActor
    init(session: OperatorSession, fixedPage: Bool = false) {
        self.init(session: session, page: fixedPage ? .fixedPage : .simulated)
    }

    @MainActor
    init(session: OperatorSession, page: OperatorPage) {
        self.init(machine: session.machine, phase: session.phase, notice: session.notice,
                  signedOutCheck: session.signedOutCheck, page: page, cleanupFailed: session.cleanupFailed)
    }

    @MainActor
    init(machine: OperatorMachine, phase: Phase = .running, notice: Notice? = nil,
         signedOutCheck: Bool = false, page: OperatorPage = .simulated, cleanupFailed: Bool = false) {
        let content = Self.content(machine: machine, phase: phase, notice: notice,
                                   signedOutCheck: signedOutCheck, page: page)
        (symbol, tint, headline, detail) = content
        let spoken: String
        if notice == .recoveredWarning && machine.state == .warning {
            spoken = NoticeRow.text(.recoveredWarning, page: page) + " " + Self.warningAnnouncement(machine.event?.set)
        } else if let notice {
            spoken = NoticeRow.text(notice, page: page)
        } else if page == .favorites && !signedOutCheck && phase == .running && !machine.awaitingGrant {
            spoken = Self.favoritesAnnouncement(machine: machine, headline: content.2)
        } else {
            spoken = content.2
        }
        announcement = cleanupFailed && notice != .cleanupFailed
            ? spoken + " " + NoticeRow.text(.cleanupFailed, page: page)
            : spoken
    }

    private static func warningAnnouncement(_ set: WarningSet?) -> String {
        switch set {
        case .other?:
            "Unconfirmed result on another TV. Checking this TV cannot clear it. Stop and select the original TV."
        case .unknown?:
            "Unconfirmed result, TV unknown. Check the original TV before acknowledging. If you cannot identify it, leave the warning in place."
        case .selected?, nil:
            "Unconfirmed result. Check the TV before acknowledging."
        }
    }

    private static func favoritesAnnouncement(machine: OperatorMachine, headline: String) -> String {
        switch machine.state {
        case .confirmingJellyfin?:
            return "Check the selected TV to confirm Jellyfin"
        case .nativeAlreadyOpen?, .nativeNotSent?:
            return "\(headline). No launch request sent."
        case .warning?:
            return warningAnnouncement(machine.event?.set)
        default:
            return headline
        }
    }

    @MainActor
    private static func content(machine: OperatorMachine, phase: Phase, notice: Notice?,
                                signedOutCheck: Bool, page: OperatorPage) -> (String, Color, String, String) {
        if phase == .stopped && notice == .notConfigured {
            return ("exclamationmark.triangle", .orange, "Host unavailable",
                    "This Mac could not prepare the host. No request was sent.")
        }
        if signedOutCheck && phase == .running {
            switch machine.state {
            case .confirmingJellyfin:
                return ("eye", .accentColor, "Check the selected TV", "Do not enter any account information.")
            case .confirmedJellyfin:
                return ("checkmark.circle", .green, "Signed-out view confirmed",
                        "Press Home, then stop the check. Sign-in requires separate approval and a fresh app launch.")
            default: break
            }
        }
        let specific: (String, Color, String, String)? = switch page {
        case .simulated: nil
        case .fixedPage: Self.fixedPage(machine: machine, phase: phase, notice: notice)
        case .jellyfin, .favorites: Self.live(machine: machine, phase: phase, notice: notice, favorites: page == .favorites)
        }
        if let copy = specific {
            return copy
        }
        switch (phase, machine.state) {
        case (.launching, _):
            return ("hourglass", .secondary, "Starting the host…",
                    "The launcher session begins as soon as the host is ready.")
        case (.stopping, _):
            return ("stop.circle", .secondary, "Stopping…",
                    "Closing the host and every trial listener.")
        case (.stopped, _) where notice == .launcherUnavailable:
            return ("xmark.circle", .orange, "Launcher unavailable",
                    "The launch window expired before the request could be sent.")
        case (.stopped, _) where notice == .launcherStuck:
            return ("stop.circle", .secondary, "Host stopped",
                    "Start is locked while the previous launcher is still running.")
        case (_, nil):
            return ("power", .secondary, "Host stopped",
                    "Press Home on the remote and confirm Vizio Home is showing. Press Start and wait for this window to say “Waiting for the TV screen”.")
        case (.running, _) where machine.awaitingGrant:
            return ("clock", .secondary, "Waiting for the host",
                    "The host is preparing the simulated launch or saving its result. Stop is available.")
        case (_, .idle?):
            return ("circle", .secondary, "Ready",
                    "Wait for the Mac to finish preparing the rehearsal before opening the TV screen.")
        case (_, .launchPending?) where machine.clearingNonDispatch:
            return ("clock", .secondary, "Saving the launch result",
                    "The simulated request was never sent. Wait for the host to finish saving before relaunching.")
        case (_, .launchPending?):
            return ("paperplane", .accentColor, "Simulating a launcher request",
                    "Waiting for the simulated reply. Match and Relaunch stay off until it answers. Stop is always available.")
        case (_, .waiting?) where machine.supervised:
            return ("tv", .accentColor, "Waiting for the simulated screen",
                    "The launcher accepted the request. Wait for the comparison before pressing Match.")
        case (_, .waiting?):
            return ("tv", .accentColor, "Waiting for the TV screen",
                    "Open the launcher on the TV now. The comparison appears here once the page is ready.")
        case (_, .comparing?) where machine.savingMatch:
            return ("clock", .secondary, "Saving the match",
                    "Wait for the host to confirm the match. Stop is available.")
        case (_, .comparing?):
            return ("eye", .accentColor, "Compare with the TV",
                    "Press Match only if Jellyfin is highlighted and every group is identical. Otherwise press Doesn't match.")
        case (_, .matchSaved?):
            return ("clock", .secondary, "Match saved · Waiting for the TV",
                    "The screen must answer before it accepts a choice. Stop is available.")
        case (_, .active?):
            return ("checkmark.seal", .green, "Screen accepted",
                    "The viewer can choose one tile with the remote. Nothing will launch.")
        case (_, .selected?):
            let name = machine.event?.tile?.rawValue ?? "A tile"
            return ("hand.tap", .green, "\(name) selected in simulation",
                    "Nothing was launched. Press Home on the remote, then Relaunch for another round.")
        case (_, .confirmingJellyfin?):
            return ("clock", .accentColor, "Confirm Jellyfin in simulation",
                    "Jellyfin was chosen in simulation. Nothing was sent to the TV. Press Confirm Jellyfin on this Mac within 10 seconds, or wait for the unconfirmed warning.")
        case (_, .confirmedJellyfin?):
            return ("checkmark.seal.fill", .green, "Jellyfin confirmed in simulation",
                    "Confirmed locally for this simulated attempt only. Nothing was launched and this is not playback evidence. Press Home on the remote, then Relaunch for another round.")
        case (_, .nativePending?):
            let name = machine.event?.tile?.rawValue ?? "App"
            return ("clock", .accentColor, "Checking \(name) on the TV",
                    "Checking the current TV app and verifying \(name). Relaunch stays off until this finishes. Stop is always available.")
        case (_, .nativeVerified?):
            let name = machine.event?.tile?.rawValue ?? "App"
            return ("checkmark.seal.fill", .green, "\(name) opened on the TV",
                    "Verified that the TV switched to \(name). Press Home on the remote, then Relaunch for a fresh launcher.")
        case (_, .nativeAlreadyOpen?):
            let name = machine.event?.tile?.rawValue ?? "App"
            return ("info.circle", .secondary, "\(name) already open",
                    "\(name) was already open on the TV. This Mac sent no launch request. Press Home on the remote, then Relaunch for a fresh launcher.")
        case (_, .nativeNotSent?):
            let name = machine.event?.tile?.rawValue ?? "App"
            return ("xmark.circle", .orange, "\(name) not sent",
                    "This Mac sent no request to open \(name). Check the TV and press Home on the remote. Choose Relaunch when ready.")
        case (_, .warning?):
            return ("exclamationmark.triangle.fill", .orange, "Unconfirmed result",
                    "The previous rehearsal could not be confirmed. Check the TV before clearing this warning.")
        case (_, .acknowledged?):
            return ("checkmark.circle", .secondary, "Acknowledged",
                    "Nothing was sent. Start or Relaunch separately when the TV is ready.")
        case (_, .ended?) where machine.launch == .notSent:
            return ("xmark.circle", .orange, "Launcher unavailable",
                    "The simulated request was never sent, so nothing opened. Check the setup, then press Relaunch.")
        case (_, .pageEnded?):
            return ("checkmark.circle", .secondary, "Screen matched, session ended",
                    "The old screen can no longer submit choices. Press Home, then Relaunch for a fresh screen.")
        case (_, .ended?):
            return ("moon", .secondary, "Session ended",
                    "The old screen can no longer submit choices. Press Home on the remote, then Relaunch for a fresh screen.")
        case (_, .failed?):
            return ("xmark.octagon", .red, "The host reported a failure",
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
    private static func live(machine: OperatorMachine, phase: Phase, notice: Notice?, favorites: Bool) -> (String, Color, String, String)? {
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
        case (_, .matchSaved?) where favorites:
            return ("clock", .secondary, "Match saved · Waiting for the TV",
                    "The launcher on the TV must answer before OK opens a favorite. If the TV says the launcher ended, wait here. Relaunch becomes available once this Mac sees it closed. Stop is available.")
        case (_, .matchSaved?):
            return ("clock", .secondary, "Match saved · Waiting for the TV",
                    "The launcher on the TV must answer before OK opens Jellyfin. If the TV says the launcher ended, wait here. Relaunch becomes available once this Mac sees it closed. Stop is available.")
        case (_, .active?) where favorites:
            return ("checkmark.seal", .green, "Screen accepted",
                    "The viewer can choose an available favorite with the remote. Confirm Jellyfin openings on this Mac within 10 seconds. For other apps, the Mac checks whether the TV switched to the selected app.")
        case (_, .active?):
            return ("checkmark.seal", .green, "Screen accepted",
                    "The viewer can press OK on Jellyfin with the remote. Watch the TV. You confirm the opening on this Mac.")
        case (_, .selected?) where favorites:
            let name = machine.event?.tile?.rawValue ?? "A tile"
            return ("hand.tap", .orange, "\(name) chosen without verification",
                    "No opening was verified for \(name). Check the TV, press Home on the remote, then Relaunch.")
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
        case (_, .warning?) where favorites:
            return ("exclamationmark.triangle.fill", .orange, "Unconfirmed result",
                    "The Mac could not verify a launcher, Jellyfin or TV app opening. It may still appear on the TV. Check the TV before clearing this warning. Acknowledging never turns it into a pass.")
        case (_, .warning?):
            return ("exclamationmark.triangle.fill", .orange, "Unconfirmed result",
                    "A request to open the launcher or a Jellyfin opening was not confirmed in time. It may still appear on the TV. Check the TV before clearing this warning. Acknowledging never turns it into a pass.")
        case (_, .pageEnded?):
            return ("checkmark.circle", .secondary, "Launcher closed",
                    "The old launcher can no longer submit choices. Jellyfin from this Mac keeps working while the host runs. Press Home, then Relaunch for a fresh launcher.")
        case (_, .ended?) where machine.launch != .notSent:
            return ("moon", .secondary, "Session ended",
                    "The old launcher can no longer submit choices. Jellyfin from this Mac keeps working while the host runs. Press Home on the remote, then Relaunch for a fresh launcher.")
        case (_, .failed?) where favorites:
            return ("xmark.octagon", .red, "The seven-favorites host reported a problem",
                    "Press Home, then Stop. Check that Jellyfin is on, reports the approved version and has Quick Connect enabled, and check the TV connection. Never change server settings to continue. A saved warning may still be pending. To review it without Jellyfin, use the updated fixed rehearsal on the original TV during an approved session.")
        case (_, .failed?):
            return ("xmark.octagon", .red, "The Jellyfin host reported a problem",
                    "Press Home, then Stop. Check that Jellyfin is on, reports the approved version and has Quick Connect enabled. Never change server settings to continue. A saved warning may still be pending. To review it without Jellyfin, use the updated fixed rehearsal on the original TV during an approved session.")
        default:
            return fixedPage(machine: machine, phase: phase, notice: notice)
        }
    }
}
