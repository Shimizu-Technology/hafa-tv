import AppKit
import HafaTVOperator
import HafaTVOperatorPairing
import HafaTVPairing
import SwiftUI

@main
struct PairedOperatorApp: App {
    @NSApplicationDelegateAdaptor(PairedLifecycle.self) private var lifecycle

    var body: some Scene {
        Window("Hafa TV · Pairing rehearsal", id: "paired-operator") {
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
                    OperatorView(session: session) { model.beginStop() }
                }
            }
            .padding(20)
        }
        .frame(minWidth: 640, idealWidth: 680, minHeight: 520, idealHeight: 780)
    }
}

@MainActor
private final class PairedLifecycle: NSObject, NSApplicationDelegate {
    // Keep the hardware gate closed in this build. No page, IPC or environment override.
    let model = PairingModel(adapter: VizioPairingAdapter(coordinator: PairingCoordinator()),
                             locallyAuthorized: false) { endpoint in
        var settings = ProcessInfo.processInfo.environment
        settings["TV"] = endpoint.address
        return OperatorSession(configuration: try? .packaged(environment: settings))
    }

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
