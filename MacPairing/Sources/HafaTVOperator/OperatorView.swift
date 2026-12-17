import AppKit
import SwiftUI

public struct OperatorView: View {
    private let stop: () -> Void
    /// Copy only. True when Start and Relaunch open the fixed launcher page on the TV.
    private let fixedPage: Bool
    public init(session: OperatorSession, fixedPage: Bool = false, onStop: (() -> Void)? = nil) {
        self.session = session
        self.fixedPage = fixedPage
        self.stop = onStop ?? { session.perform(.stop) }
    }
    @ObservedObject var session: OperatorSession
    @State private var confirmingAcknowledge = false

    public var body: some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { _ in
            let now = ContinuousClock.now
            VStack(alignment: .leading, spacing: 20) {
                RehearsalBanner(fixedPage: fixedPage)
                StatusCard(copy: Copy(session: session, fixedPage: fixedPage))
                if session.machine.state == .comparing, let comparison = session.machine.event?.comparison {
                    ComparisonPanel(comparison: comparison,
                                    canMatch: session.allows(.match),
                                    match: { session.perform(.match) },
                                    mismatch: { stop() })
                }
                if session.machine.state == .confirmingJellyfin {
                    JellyfinConfirmationPanel(canConfirm: session.allows(.confirmJellyfin),
                                              canStop: session.allows(.stop),
                                              confirm: { session.perform(.confirmJellyfin) },
                                              stop: { stop() })
                }
                if let remaining = session.machine.remaining(at: now) {
                    let kind = Countdown.kind(session.machine.state, fixedPage: fixedPage)
                    Countdown(remaining: remaining, kind: kind, fixedPage: fixedPage)
                }
                if let notice = session.notice {
                    NoticeRow(notice: notice)
                }
                if session.cleanupFailed && session.notice != .cleanupFailed {
                    NoticeRow(notice: .cleanupFailed)
                }
                Spacer(minLength: 0)
                actions
                Text("Stop closes the rehearsal on this Mac. Press Home on the remote to return to Vizio Home.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(24)
        }
        .onChange(of: session.machine.state) { _ in
            announce(Copy(session: session, fixedPage: fixedPage).headline)
        }
        .onChange(of: session.notice) { notice in
            if let notice { announce(NoticeRow.text(notice)) }
        }
        .confirmationDialog("Acknowledge the unconfirmed result?", isPresented: $confirmingAcknowledge) {
            Button("I checked the TV · Acknowledge") { session.perform(.acknowledge) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(Copy.acknowledgment)
        }
    }

    private var actions: some View {
        HStack(spacing: 12) {
            Button("Start") { session.perform(.start) }
                .disabled(!session.allows(.start))
                .help(fixedPage
                    ? "Starts a fresh host and asks the selected TV to open the fixed launcher page once."
                    : "Starts a fresh host and one launcher session. Wait for “Waiting for the TV screen” before opening the launcher.")
            Button("Relaunch") { session.perform(.relaunch) }
                .disabled(!session.allows(.relaunch))
                .help(fixedPage
                    ? "Ends the old screen's authority and asks the TV to open the fixed launcher page once more."
                    : "Ends the old screen's authority and opens a fresh session.")
            if session.machine.state == .warning {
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

    private func announce(_ text: String) {
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: text,
                                        .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }
}

private struct RehearsalBanner: View {
    let fixedPage: Bool

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.shield.fill")
                .font(.title2)
            VStack(alignment: .leading, spacing: 2) {
                Text(fixedPage ? "Fixed launcher rehearsal · Tiles simulated" : "Rehearsal only · No TV control")
                    .font(.headline)
                Text(fixedPage
                    ? "Start and Relaunch open only the fixed launcher page on the selected TV. Choosing a tile launches nothing and is not playback evidence."
                    : "Signed grid rehearsal. Choosing a tile launches nothing and is not playback evidence.")
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .foregroundStyle(.primary)
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.yellow.opacity(0.22), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.yellow.opacity(0.8)))
        .accessibilityElement(children: .combine)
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

/// Explicit local confirmation for a simulated Jellyfin attempt. Never has a default action shortcut.
private struct JellyfinConfirmationPanel: View {
    let canConfirm: Bool
    let canStop: Bool
    let confirm: () -> Void
    let stop: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("Simulation only · Confirm Jellyfin locally", systemImage: "tv")
                .font(.headline)
            Text("No command was sent to the TV and this is not playback evidence. Confirm only this simulated Jellyfin attempt within 10 seconds, or let it expire to an unconfirmed warning.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 12) {
                Button(action: confirm) {
                    Label("Confirm Jellyfin", systemImage: "checkmark.circle.fill")
                        .font(.title3.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.borderedProminent)
                .tint(.green)
                .disabled(!canConfirm)
                .accessibilityLabel("Confirm Jellyfin in simulation")
                .accessibilityHint("Explicitly confirms this simulated Jellyfin attempt on this Mac. Sends no TV command and is not playback evidence.")
                Button(action: stop) {
                    Label("Don't confirm · Stop", systemImage: "xmark.octagon.fill")
                        .font(.title3)
                        .frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.bordered)
                .tint(.red)
                .disabled(!canStop)
                .accessibilityHint("Stops the host without confirming. Press Home on the remote.")
            }
            .controlSize(.large)
        }
        .padding(16)
        .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
    }
}

struct Countdown: View {
    enum Kind: Equatable, Sendable {
        case launch, match, confirmJellyfin
    }

    static func kind(_ state: HostState?, fixedPage: Bool = false) -> Kind {
        if fixedPage && state != .comparing { return .launch }
        return switch state {
        case .launchPending?: .launch
        case .confirmingJellyfin?: .confirmJellyfin
        default: .match
        }
    }

    let remaining: Duration
    let kind: Kind
    var fixedPage = false

    var fractionRemaining: Double {
        let window = fixedPage && kind == .match ? OperatorMachine.matchWindow : OperatorMachine.window
        return min(max(remaining / window, 0), 1)
    }

    static func text(remaining: Duration, kind: Kind, fixedPage: Bool = false) -> String {
        let seconds = Double(remaining.components.seconds) + Double(remaining.components.attoseconds) / 1e18
        let whole = Int(seconds.rounded(.up))
        switch kind {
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
            Text(Self.text(remaining: remaining, kind: kind, fixedPage: fixedPage))
                .font(.callout.monospacedDigit())
        }
        .accessibilityElement(children: .combine)
    }
}

private struct NoticeRow: View {
    let notice: Notice

    static func text(_ notice: Notice) -> String {
        switch notice {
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

    var body: some View {
        Label(Self.text(notice), systemImage: "info.circle")
            .font(.callout)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Fixed wording for every state. Only the canonical tile name is ever interpolated.
struct Copy {
    static let acknowledgment = "Check the TV first. The earlier request may still arrive. Acknowledging clears the warning and sends no new request."
    static let acknowledged = "The earlier request may still arrive. Acknowledging sent no new request. Press Start or Relaunch separately when the TV is ready."

    let symbol: String
    let tint: Color
    let headline: String
    let detail: String

    @MainActor
    init(session: OperatorSession, fixedPage: Bool = false) {
        if fixedPage, let copy = Self.fixedPage(session) {
            (symbol, tint, headline, detail) = copy
            return
        }
        switch (session.phase, session.machine.state) {
        case (.launching, _):
            (symbol, tint, headline, detail) = ("hourglass", .secondary, "Starting the host…",
                "The launcher session begins as soon as the host is ready.")
        case (.stopping, _):
            (symbol, tint, headline, detail) = ("stop.circle", .secondary, "Stopping…",
                "Closing the host and every trial listener.")
        case (.stopped, _) where session.notice == .launcherUnavailable:
            (symbol, tint, headline, detail) = ("xmark.circle", .orange, "Launcher unavailable",
                "The launch window expired before the request could be sent.")
        case (.stopped, _) where session.notice == .launcherStuck:
            (symbol, tint, headline, detail) = ("stop.circle", .secondary, "Host stopped",
                "Start is locked while the previous launcher is still running.")
        case (_, nil):
            (symbol, tint, headline, detail) = ("power", .secondary, "Host stopped",
                "Press Home on the remote and confirm Vizio Home is showing. Press Start and wait for this window to say “Waiting for the TV screen”.")
        case (.running, _) where session.machine.awaitingGrant:
            (symbol, tint, headline, detail) = ("clock", .secondary, "Waiting for the host",
                "The host is preparing the simulated launch or saving its result. Stop is available.")
        case (_, .idle?):
            (symbol, tint, headline, detail) = ("circle", .secondary, "Ready",
                "Wait for the Mac to finish preparing the rehearsal before opening the TV screen.")
        case (_, .launchPending?) where session.machine.clearingNonDispatch:
            (symbol, tint, headline, detail) = ("clock", .secondary, "Saving the launch result",
                "The simulated request was never sent. Wait for the host to finish saving before relaunching.")
        case (_, .launchPending?):
            (symbol, tint, headline, detail) = ("paperplane", .accentColor, "Simulating a launcher request",
                "Waiting for the simulated reply. Match and Relaunch stay off until it answers. Stop is always available.")
        case (_, .waiting?) where session.machine.supervised:
            (symbol, tint, headline, detail) = ("tv", .accentColor, "Waiting for the simulated screen",
                "The launcher accepted the request. Wait for the comparison before pressing Match.")
        case (_, .waiting?):
            (symbol, tint, headline, detail) = ("tv", .accentColor, "Waiting for the TV screen",
                "Open the launcher on the TV now. The comparison appears here once the page is ready.")
        case (_, .comparing?) where session.machine.savingMatch:
            (symbol, tint, headline, detail) = ("clock", .secondary, "Saving the match",
                "Wait for the host to confirm the match. Stop is available.")
        case (_, .comparing?):
            (symbol, tint, headline, detail) = ("eye", .accentColor, "Compare with the TV",
                "Press Match only if Jellyfin is highlighted and every group is identical. Otherwise press Doesn't match.")
        case (_, .active?):
            (symbol, tint, headline, detail) = ("checkmark.seal", .green, "Screen accepted",
                "The viewer can choose one tile with the remote. Nothing will launch.")
        case (_, .selected?):
            let name = session.machine.event?.tile?.rawValue ?? "A tile"
            (symbol, tint, headline, detail) = ("hand.tap", .green, "\(name) selected in simulation",
                "Nothing was launched. Press Home on the remote, then Relaunch for another round.")
        case (_, .confirmingJellyfin?):
            (symbol, tint, headline, detail) = ("clock", .accentColor, "Confirm Jellyfin in simulation",
                "Jellyfin was chosen in simulation. Nothing was sent to the TV. Press Confirm Jellyfin on this Mac within 10 seconds, or wait for the unconfirmed warning.")
        case (_, .confirmedJellyfin?):
            (symbol, tint, headline, detail) = ("checkmark.seal.fill", .green, "Jellyfin confirmed in simulation",
                "Confirmed locally for this simulated attempt only. Nothing was launched and this is not playback evidence. Press Home on the remote, then Relaunch for another round.")
        case (_, .warning?):
            (symbol, tint, headline, detail) = ("exclamationmark.triangle.fill", .orange, "Unconfirmed result",
                "The previous rehearsal could not be confirmed. Check the TV before clearing this warning.")
        case (_, .acknowledged?):
            (symbol, tint, headline, detail) = ("checkmark.circle", .secondary, "Acknowledged",
                "Nothing was sent. Start or Relaunch separately when the TV is ready.")
        case (_, .ended?) where session.machine.launch == .notSent:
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
    private static func fixedPage(_ session: OperatorSession) -> (String, Color, String, String)? {
        switch (session.phase, session.machine.state) {
        case (.launching, _), (.stopping, _):
            return nil
        case (.stopped, _) where session.notice == .launcherUnavailable:
            return ("xmark.circle", .orange, "Launcher not opened",
                    "The opening window expired before the request was sent. Nothing changed on the TV.")
        case (.stopped, _) where session.notice == .launcherStuck:
            return nil
        case (_, nil):
            return ("power", .secondary, "Host stopped",
                    "Press Home on the remote and confirm Vizio Home is showing. Press Start. This Mac then asks the selected TV to open the launcher page once.")
        case (.running, _) where session.machine.awaitingGrant:
            return ("clock", .secondary, "Waiting for the host",
                    "The host is preparing the request to open the launcher or saving its result. Stop is available.")
        case (_, .idle?):
            return ("circle", .secondary, "Ready",
                    "Wait for this Mac to finish preparing. It opens the launcher on the TV itself.")
        case (_, .launchPending?) where session.machine.clearingNonDispatch:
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
        case (_, .ended?) where session.machine.launch == .notSent:
            return ("xmark.circle", .orange, "Launcher not opened",
                    "The request to open the launcher was never sent, so nothing changed on the TV. Check the setup, then press Relaunch.")
        default:
            return nil
        }
    }
}
