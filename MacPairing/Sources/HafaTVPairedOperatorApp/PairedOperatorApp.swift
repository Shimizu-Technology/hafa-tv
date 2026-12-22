import AppKit
import HafaTVOperator
import HafaTVOperatorPairing
import HafaTVPairing
import SwiftUI

@main
struct PairedOperatorApp: App {
    @NSApplicationDelegateAdaptor(PairedLifecycle.self) private var lifecycle

    var body: some Scene {
        Window(PairedLifecycle.title, id: "paired-operator") {
            PairedWindow(model: lifecycle.model)
        }
        .windowResizability(.contentMinSize)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}

private struct PairedWindow: View {
    @ObservedObject var model: PairingModel
    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                PairingPanel(model: model)
                if let session = model.rehearsal {
                    OperatorView(session: session, page: model.presentation.operatorPage) { model.beginStop() }
                }
            }
            .padding(20)
        }
        .frame(minWidth: 640, idealWidth: 680, minHeight: 520, idealHeight: 780)
    }
}

@MainActor
private final class PairedLifecycle: NSObject, NSApplicationDelegate {
#if (HAFATV_JELLYFIN && HAFATV_FIXED_REHEARSAL) || (HAFATV_FAVORITES && (HAFATV_JELLYFIN || HAFATV_FIXED_REHEARSAL))
#error("Build one signed operator at a time: HAFATV_FAVORITES, HAFATV_JELLYFIN or HAFATV_FIXED_REHEARSAL.")
#elseif HAFATV_FAVORITES
    // Seven favorites only. Also needs the signed bundle's HafaTVFavorites boolean and the approved
    // JELLYFIN and JELLYFIN_REVIEW settings. Apps open only as recorded from the verified TV.
    static let title = "Hafa TV"
    let model = FavoritesOperator.model()
#elseif HAFATV_JELLYFIN
    // Stage B only. Also needs the signed bundle's HafaTVJellyfin boolean and the operator's
    // approved JELLYFIN and JELLYFIN_REVIEW settings at launch. No page, IPC or child output can enable it.
    static let title = "Hafa TV · Jellyfin"
    let model = JellyfinOperator.model()
#elseif HAFATV_FIXED_REHEARSAL
    // Stage A only. Also needs the signed bundle's HafaTVFixedRehearsal boolean.
    // No page, IPC or environment value can enable it.
    static let title = "Hafa TV · Fixed launcher rehearsal"
    let model = FixedRehearsal.model()
#else
    static let title = "Hafa TV · Pairing rehearsal"
    // Keep the hardware gate closed in this build. No page, IPC or environment override.
    let model = PairingModel(adapter: VizioPairingAdapter(coordinator: PairingCoordinator()),
                             locallyAuthorized: false) { endpoint in
        var settings = ProcessInfo.processInfo.environment
        settings["TV"] = endpoint.address
        return OperatorSession(configuration: try? .packaged(environment: settings))
    }
#endif

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let stopping = model.beginStop()
        Task {
            await stopping?.value
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}
