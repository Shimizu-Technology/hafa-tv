import AppKit
import SwiftUI

/// Native pairing section for the operator window. Nothing starts until the operator presses Search.
/// Leaving the window or the foreground ends unverified work; closing the panel stops everything.
public struct PairingPanel: View {
    @ObservedObject var model: PairingModel

    public init(model: PairingModel) { self.model = model }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("TV pairing", systemImage: "link")
                .font(.headline)
            PairingStatus(copy: PairingCopy(model: model))
            switch model.step {
            case .choosing:
                CandidateList(model: model)
            case .confirming, .checkingSaved, .notPaired, .verified, .needsForget:
                if let tv = model.inspected { InspectedRow(tv: tv) }
            case .enteringPIN, .verifying:
                PINEntry(model: model)
            default:
                EmptyView()
            }
            if let notice = model.notice {
                Label(PairingCopy.text(notice), systemImage: "info.circle")
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if model.presentation == .favorites, model.step == .verified, model.rehearsal == nil,
               !model.confirmingForget {
                FavoriteAppsRecorder(model: model)
            }
            if model.presentation.needsApproval, model.step == .verified, model.rehearsal == nil,
               !model.confirmingForget, let inspection = model.inspected?.id {
                Button(model.presentation == .favorites ? "Approve this TV for Hafa TV"
                       : model.signedOutCheck ? "Check this TV while signed out" : "Approve Jellyfin for this TV") {
                    model.approveJellyfin(for: inspection)
                }
                .controlSize(.large)
                .disabled(model.recording)
            }
            if model.confirmingForget {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Forget this TV on this Mac?").font(.headline)
                    Text("This removes the saved pairing from this Mac. The TV may still list Hafa TV. Pairing again needs a new PIN.")
                        .fixedSize(horizontal: false, vertical: true)
                    if model.presentation.needsApproval {
                        Text(PairingCopy.jellyfinExit)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    HStack {
                        Button("Forget on this Mac", role: .destructive) { model.forget(confirmed: true) }
                        Button("Keep pairing") { model.dismissForget() }
                    }
                }
                .controlSize(.large)
            }
            actions
        }
        .padding(16)
        .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
        .background(PairingWindowObserver(model: model))
        .onDisappear { model.beginStop() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
            model.deactivate()
        }
        .onChange(of: model.step) { _ in announce(PairingCopy(model: model).headline) }
        .onChange(of: model.notice) { notice in
            if let notice { announce(PairingCopy.text(notice)) }
        }
    }

    @ViewBuilder private var actions: some View {
        HStack(spacing: 12) {
            switch model.step {
            case .idle, .choosing:
                Button("Search for TVs") { model.search() }
                    .disabled(!model.canSearch)
                    .help("Looks for TVs on this network for a few seconds. Nothing is sent to a TV.")
                if model.step == .choosing {
                    Button("Check this TV") { model.inspect() }
                        .disabled(!model.canInspect)
                }
            case .confirming:
                Button("This is the TV") { model.confirm() }
                    .buttonStyle(.borderedProminent)
                    .help("Uses a saved pairing if this Mac has one. Otherwise asks before pairing.")
            case .notPaired:
                Button("Pair with PIN") { model.pair() }
                    .disabled(model.confirmingForget)
                    .buttonStyle(.borderedProminent)
                    .help("The TV shows a 4-digit PIN. Type it here.")
            default:
                EmptyView()
            }
            Spacer()
            if model.canForget && !model.confirmingForget {
                Button("Forget…", role: .destructive) { model.requestForget() }
            }
            if model.canCancel {
                Button("Cancel") { model.cancel() }
            }
            if model.step == .verified {
                Button(role: .destructive) { model.beginStop() } label: {
                    Label("Stop and disconnect", systemImage: "stop.fill")
                }
                .help(model.presentation.needsApproval
                    ? "Closes the connection to the TV and every trial listener. The saved pairing stays on this Mac. " + PairingCopy.jellyfinExit
                    : "Closes the connection to the TV. The saved pairing stays on this Mac.")
            }
        }
        .controlSize(.large)
    }

    private func announce(_ text: String) {
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: text,
                                        .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }
}

// Observe only the window that actually contains this panel, including when the app stays active.
private struct PairingWindowObserver: NSViewRepresentable {
    let model: PairingModel
    func makeNSView(context: Context) -> Probe {
        let view = Probe()
        view.focus.model = model
        return view
    }
    func updateNSView(_ view: Probe, context: Context) { view.focus.model = model }

    final class Probe: NSView {
        let focus = PairingFocus()

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            focus.observe(window)
        }
    }
}

@MainActor
final class PairingFocus: NSObject {
    weak var model: PairingModel?

    func observe(_ window: NSObject?) {
        let center = NotificationCenter.default
        center.removeObserver(self, name: NSWindow.didResignKeyNotification, object: nil)
        center.removeObserver(self, name: NSWindow.willMiniaturizeNotification, object: nil)
        center.removeObserver(self, name: NSWindow.willCloseNotification, object: nil)
        guard let window else { return }
        for name in [NSWindow.didResignKeyNotification, NSWindow.willMiniaturizeNotification, NSWindow.willCloseNotification] {
            center.addObserver(self, selector: #selector(lostFocus(_:)), name: name, object: window)
        }
    }
    @objc private func lostFocus(_ event: Notification) {
        if event.name == NSWindow.willCloseNotification {
            model?.beginStop()
        } else {
            model?.deactivate()
        }
    }
}

private struct PairingStatus: View {
    let copy: PairingCopy

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if copy.busy {
                ProgressView().controlSize(.small).frame(width: 28)
            } else {
                Image(systemName: copy.symbol)
                    .font(.title2)
                    .foregroundStyle(copy.tint)
                    .frame(width: 28)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(copy.headline).font(.title3.weight(.semibold))
                Text(copy.detail)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct CandidateList: View {
    @ObservedObject var model: PairingModel

    var body: some View {
        List(selection: Binding(get: { model.selection }, set: { model.select($0) })) {
            ForEach(Array(model.candidates.enumerated()), id: \.element.id) { index, tv in
                Text("TV \(index + 1) · \(tv.address)")
                    .privacySensitive()
                    .tag(tv.id)
            }
        }
        .frame(minHeight: 72, maxHeight: 160)
        .accessibilityLabel("TVs found")
    }
}

private struct InspectedRow: View {
    let tv: InspectedTV

    var body: some View {
        Label("Vizio \(tv.model) at \(tv.tv.address)", systemImage: "tv")
            .privacySensitive()
            .textSelection(.disabled)
    }
}

/// The digits live only in this view's state and leave it once, on Pair.
private struct PINEntry: View {
    @ObservedObject var model: PairingModel
    @State private var digits = ""
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 12) {
            SecureField("4-digit PIN", text: $digits)
                .textContentType(.oneTimeCode)
                .privacySensitive()
                .frame(width: 140)
                .focused($focused)
                .disabled(model.step != .enteringPIN)
                .onChange(of: digits) { value in
                    let clean = String(value.filter(\.isASCII).filter(\.isNumber).prefix(4))
                    if clean != value { digits = clean }
                }
                .onSubmit(submit)
            Button("Pair", action: submit)
                .buttonStyle(.borderedProminent)
                .disabled(model.step != .enteringPIN || digits.count != 4)
        }
        .onAppear { focused = true }
        .onDisappear { digits = "" }
    }

    private func submit() {
        let entered = digits
        digits = ""
        model.submitPIN(entered)
    }
}

/// Fixed wording for every step. Nothing from the TV or the operator is interpolated here.
struct PairingCopy {
    /// Stage B only. Leaving the trial never signs anyone out of Jellyfin.
    static let jellyfinExit = "This may interrupt Jellyfin playback from this Mac. It does not sign the viewer out of Jellyfin or stop the household server. Sign out in Jellyfin with the remote first."

    let symbol: String
    let tint: Color
    let headline: String
    let detail: String
    let busy: Bool

    @MainActor
    init(model: PairingModel) {
        var busy = false
        switch model.step {
        case .off where model.presentation == .jellyfinUnavailable:
            (symbol, tint, headline, detail) = ("lock", .orange, "Jellyfin operator unavailable",
                "This build could not confirm its signature, launcher name, host files, Jellyfin server address or the approved Jellyfin review. Pairing stays off and nothing is sent to a TV. Quit, check the approved local settings and the installation, then open the app again.")
        case .off where model.presentation == .favoritesUnavailable:
            (symbol, tint, headline, detail) = ("lock", .orange, "Hafa TV favorites unavailable",
                "This build could not confirm its signature, launcher name, host files, Jellyfin server address or the approved Jellyfin review. Pairing stays off and nothing is sent to a TV. Quit, check the approved local settings and the installation, then open the app again.")
        case .off where model.presentation == .fixedRehearsalUnavailable:
            (symbol, tint, headline, detail) = ("lock", .orange, "Fixed rehearsal unavailable",
                "This build could not confirm its signature, launcher name or host files. Pairing stays off and nothing is sent to a TV. Quit, then check the installation.")
        case .off:
            (symbol, tint, headline, detail) = ("lock", .secondary, "Pairing is off",
                "Open the separate Hafa TV Operator app to rehearse without pairing.")
        case .idle:
            (symbol, tint, headline, detail) = ("tv", .secondary, "No TV selected",
                "Turn on the TV, then press Search for TVs.")
        case .searching:
            busy = true
            (symbol, tint, headline, detail) = ("magnifyingglass", .secondary, "Searching…",
                "Looking for TVs on this network.")
        case .choosing:
            (symbol, tint, headline, detail) = ("list.bullet", .accentColor, "Choose your TV",
                "Select the TV in front of you, then press Check this TV.")
        case .inspecting:
            busy = true
            (symbol, tint, headline, detail) = ("checkmark.shield", .secondary, "Checking the TV…",
                "Checking the TV model and certificate without a saved credential.")
        case .confirming:
            (symbol, tint, headline, detail) = ("questionmark.circle", .accentColor, "Is this your TV?",
                "Press This is the TV only if this is the set in front of you.")
        case .checkingSaved:
            busy = true
            (symbol, tint, headline, detail) = ("key", .secondary, "Checking for a saved pairing…",
                "Checking identity and the saved pairing on this Mac.")
        case .notPaired:
            (symbol, tint, headline, detail) = ("link.badge.plus", .accentColor, "Not paired yet",
                "Press Pair with PIN. The TV will show a 4-digit PIN.")
        case .requestingPIN:
            busy = true
            (symbol, tint, headline, detail) = ("tv", .secondary, "Asking the TV for a PIN…",
                "A PIN should appear on the TV in a moment.")
        case .enteringPIN:
            (symbol, tint, headline, detail) = ("number", .accentColor, "Type the PIN from the TV",
                "Enter the 4 digits shown on the TV and press Pair. Cancel stops pairing.")
        case .verifying:
            busy = true
            (symbol, tint, headline, detail) = ("hourglass", .secondary, "Pairing…",
                "Waiting for the TV to accept the PIN.")
        case .verified where model.signedOutCheck:
            (symbol, tint, headline, detail) = ("checklist", .primary, "Signed-out compatibility check",
                "Continue only with permission to test this TV and network while signed out. Do not sign in. Stop if a library, retained account or browser warning appears.")
        case .verified where model.presentation == .favorites && model.rehearsal == nil:
            (symbol, tint, headline, detail) = ("checklist", .primary, "Record apps, then approve this TV",
                "Record each app below from Vizio Home. Then approve only if the signed-out Jellyfin check passed on this TV with this browser, Jellyfin 10.11.6, server and network, and shared storage and sign-out were reviewed.")
        case .verified where model.presentation == .favorites:
            (symbol, tint, headline, detail) = ("checkmark.seal.fill", .green, "TV identity checked",
                "Start and Relaunch open only the fixed launcher page on this TV. Jellyfin opens the approved Jellyfin page, which you confirm on this Mac. Each other tile opens only its recorded app, and this Mac checks the TV really switched. Stop ends the session and closes the TV connection.")
        case .verified where model.presentation == .jellyfin && model.rehearsal == nil:
            (symbol, tint, headline, detail) = ("checklist", .primary, "Review this TV before Start",
                "Approve only if the signed-out check passed on this TV with this browser, Jellyfin 10.11.6, server and network. Confirm shared storage and sign-out were reviewed. If anything changed, stop and repeat the review.")
        case .verified where model.presentation == .jellyfin:
            (symbol, tint, headline, detail) = ("checkmark.seal.fill", .green, "TV identity checked",
                "Start and Relaunch open only the fixed launcher page on this TV. Choosing Jellyfin there opens the approved Jellyfin page, which you confirm on this Mac. Stop ends the session and closes the TV connection.")
        case .verified where model.presentation == .fixedRehearsal:
            (symbol, tint, headline, detail) = ("checkmark.seal.fill", .green, "TV identity checked",
                "Start and Relaunch open only the fixed launcher page on this TV. Tile choices are simulated and never open apps. Stop ends the rehearsal and closes the TV connection.")
        case .verified:
            (symbol, tint, headline, detail) = ("checkmark.seal.fill", .green, "TV identity checked",
                "This rehearsal cannot launch apps. Stop ends the rehearsal and closes the TV connection.")
        case .needsForget:
            (symbol, tint, headline, detail) = ("exclamationmark.triangle.fill", .orange, "Pairing blocked",
                "Use Forget, then pair again with a new PIN.")
        case .forgetting:
            busy = true
            (symbol, tint, headline, detail) = ("trash", .secondary, "Forgetting…",
                "Removing the saved pairing from this Mac.")
        case .stopping:
            busy = true
            (symbol, tint, headline, detail) = ("stop.circle", .secondary, "Stopping…",
                "Closing the connection to the TV.")
        }
        self.busy = busy
    }

    static func text(_ notice: PairingNotice) -> String {
        switch notice {
        case .ownerBusy: "Another copy of Hafa TV owns pairing. Quit that copy before searching again."
        case .ownerUnavailable: "This Mac could not reserve pairing. Check access to Application Support before searching again."
        case .noneFound: "No TVs found. Check the TV is on and on this network, then search again."
        case .searchFailed: "Search failed. Check that this Mac may use the local network, then search again."
        case .unreachable: "Couldn't reach the TV. Nothing was saved. Search again when it's on."
        case .busy: "Another pairing step was still running. Try again."
        case .unverified: "Couldn't verify this TV's identity or model. No pairing was attempted."
        case .changedIdentity: "This TV's identity or certificate changed. Check the selected TV. Forget any previous pairing before pairing again."
        case .pinRejected: "The TV didn't accept that PIN. Nothing was saved. Press Pair with PIN for a new one."
        case .wrongPIN: "Enter exactly 4 digits."
        case .noLongerAccepted: "The saved pairing was rejected or its check was interrupted. Forget it, then pair again."
        case .storageUnavailable: "This Mac couldn't read or save the pairing. Check the saved pairing before continuing."
        case .cancelled: "Pairing cancelled. No session is active."
        case .interruptedVerification: "Verification interrupted. No session is active. This Mac may have saved the pairing. Select the TV again to check or forget it."
        case .launchUnconfirmed: "The TV may have received the request to open the launcher. Check the TV, then select and verify it again. Review the saved warning on the next Start."
        case .stopped: "Pairing stopped. The connection to the TV is closed."
        case .deactivated: "Pairing stopped because this window left the foreground. Search again to continue."
        case .cleanupFailed: "Pairing stopped. Host cleanup failed. Check for a saved warning on the next Start."
        case .forgottenCleanupFailed: "Forgotten on this Mac. Host cleanup failed. Check for a saved warning on the next Start."
        case .forgotten: "Forgotten on this Mac. The TV may still list Hafa TV."
        case .deletionAndCleanupFailed:
            "Pairing removal and host cleanup failed. Try Forget again. Check for a saved warning on the next Start."
        case .deletionFailed: "Couldn't remove the saved pairing from this Mac. Removal could not be confirmed. Try Forget again."
        }
    }
}
