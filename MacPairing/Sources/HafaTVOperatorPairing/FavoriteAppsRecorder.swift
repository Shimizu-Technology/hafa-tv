import HafaTVPairing
import SwiftUI

/// Records the other favorites from the TV's own answer. The operator opens each app from
/// Vizio Home with the remote, then presses Record here. This Mac reads which app is open and
/// saves it privately. Nothing is sent to the TV but that read, and no identifier is shown.
struct FavoriteAppsRecorder: View {
    @ObservedObject var model: PairingModel
    @State private var choice = "YouTube"
    nonisolated static let apps = NativeApp.allCases.map(\.rawValue)

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Favorite apps", systemImage: "square.grid.2x2").font(.headline)
            if let summary = model.favoriteApps {
                if !summary.available {
                    Text("This TV didn’t report its software version, so Hafa TV can’t record or open apps on it. Press Stop and disconnect, then check the TV again.")
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(Self.statusText(summary.status))
                        .font(.callout).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if let trouble = Self.moreStatusText(summary.moreStatus) {
                        Text(trouble)
                            .font(.callout).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    ForEach(Self.apps, id: \.self) { app in
                        HStack {
                            Image(systemName: summary.active.contains(app) ? "checkmark.circle.fill"
                                  : summary.saved.contains(app) ? "clock.arrow.circlepath" : "circle")
                                .foregroundStyle(summary.active.contains(app) ? Color.green : Color.secondary)
                                .accessibilityHidden(true)
                            Text(app)
                            Spacer()
                            Text(summary.active.contains(app) ? "Ready"
                                 : summary.saved.contains(app) ? "Saved · check TV again" : "Not recorded")
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    Text("On the TV, press Home and open the app with the remote. Wait until it has fully opened. Then choose it here and press Record. Nothing is sent to the TV.")
                        .fixedSize(horizontal: false, vertical: true)
                    HStack {
                        Picker("App on the TV", selection: $choice) {
                            ForEach(Self.apps, id: \.self) { Text($0) }
                        }
                        .frame(maxWidth: 240)
                        Button(model.recording ? "Reading the TV…" : "Record \(choice)") { model.record(choice) }
                            .disabled(model.recording)
                            .frame(minHeight: 44)
                    }
                    if let outcome = model.recordOutcome {
                        Label(Self.outcomeText(outcome), systemImage: Self.outcomeSymbol(outcome))
                            .font(.callout)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if !summary.saved.isEmpty {
                        Text("Saved apps open after you press Stop and disconnect, then Search and Check this TV again.")
                            .font(.callout)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .padding(12)
        .background(Color.secondary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10))
    }

    nonisolated static func statusText(_ status: String) -> String {
        switch status {
        case "recorded": "Apps marked Ready open from the Hafa TV home screen. Record any app again if it stops opening."
        case "otherTV": "The saved apps belong to a different TV or certificate. Record each app for this TV."
        case "otherFirmware": "This TV's software changed since the apps were recorded. Record each app again."
        case "invalid": "The saved apps file couldn't be used. If recording fails, other accounts can reach Apps.json in Application Support › Hafa TV, or it can't be read: fix its access or move it aside, then record each app again."
        default: "No apps recorded for this TV yet. Unrecorded apps stay greyed out on the TV."
        }
    }

    /// Trouble with the later apps' own file. Nil when there is none.
    nonisolated static func moreStatusText(_ status: String) -> String? {
        let apps = FavoriteAppsSource.moreNames
        return switch status {
        case "otherTV": "\(apps): saved for a different TV or certificate. Record each for this TV."
        case "otherFirmware": "\(apps): this TV's software changed since they were recorded. Record each again."
        case "invalid": "\(apps): their saved file couldn't be used. If recording fails, other accounts can reach MoreApps.json in Application Support › Hafa TV, or it can't be read: fix its access or move it aside, then record each again."
        default: nil
        }
    }

    nonisolated static func outcomeText(_ outcome: FavoriteRecordOutcome) -> String {
        switch outcome {
        case .recorded(let app, let address):
            address ? "Saved \(app). It opens through the fixed address the TV reported." : "Saved \(app)."
        case .noApp: "The TV says no app is open. Open the app with the remote first."
        case .launcher: "The TV is showing the Hafa TV page or Jellyfin. Press Home, open the app, then record."
        case .unreadable: "The TV's answer couldn't be used for an app. Nothing was saved. Try once more after the app has fully opened."
        case .sameAs(let other): "That app is already saved as \(other). Check which app is open on the TV."
        case .readFailed: "Couldn't read the TV. Press Stop and disconnect, then check this TV again."
        case .pairingEnded: "The TV refused the saved pairing. Forget it, then pair again."
        case .saveFailed: "This Mac couldn't save the apps file. Check access to Application Support."
        }
    }

    nonisolated static func outcomeSymbol(_ outcome: FavoriteRecordOutcome) -> String {
        if case .recorded = outcome { return "checkmark.circle" }
        return "exclamationmark.triangle"
    }
}
