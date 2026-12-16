import AppKit
import HafaTVOperator
import SwiftUI

@main
struct OperatorApp: App {
    @NSApplicationDelegateAdaptor(Lifecycle.self) private var lifecycle

    var body: some Scene {
        Window("Hafa TV Operator", id: "operator") {
            OperatorView(session: lifecycle.session)
                .frame(minWidth: 560, idealWidth: 620, minHeight: 600)
        }
        .windowResizability(.contentMinSize)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}

/// Quitting the app or closing its window always closes the host first.
@MainActor
final class Lifecycle: NSObject, NSApplicationDelegate {
    let session = OperatorSession(configuration: try? HostConfiguration.packaged())

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard session.phase != .stopped else { return .terminateNow }
        Task {
            await session.stop()
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}
