import Darwin
import Foundation
import HafaTVPairing

func log(_ message: String) {
    FileHandle.standardError.write(Data((message + "\n").utf8))
}

func diagnostic(_ error: Error) -> String {
    switch error {
    case HomeError.usage:
        "Usage: hafa-tv-home [--config /path] pair [address] | record <app> | record-home | run | status | pause [1-1440] | resume | validate"
    case HomeError.apps: "Check Apps.json, TV binding and firmware."
    case HomeError.recordHome: "Need a distinct recorded Vizio Home app on SmartCast."
    case HomeError.child: "Host unavailable. Check TLS, Jellyfin review, connectivity and journal."
    case HomeError.offline, PairingFailure.unavailable: "TV unavailable."
    case PairingFailure.busy: "Another operation owns this state."
    case PairingFailure.forgetRequired, PairingFailure.pairingRejected: "re-pair needed"
    default: "Check configuration, file permissions and pairing."
    }
}

@main
struct Home {
    @MainActor
    static func main() async {
        umask(0o077)
        do {
            var args = Array(CommandLine.arguments.dropFirst())
            let root = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent()
            var path = root.appendingPathComponent("config.json")
            if args.first == "--config" {
                guard args.count >= 3, args[1].hasPrefix("/") else { throw HomeError.usage }
                path = URL(fileURLWithPath: args[1])
                args.removeFirst(2)
            }
            let command = try Command(args)
            let config = try Configuration(file: path, assets: root.appendingPathComponent("assets"))
            switch command {
            case .validate: try config.validate(); print("Configuration valid.")
            case .pause(let minutes): try config.pause(minutes); print("Takeover paused for \(minutes) minutes.")
            case .resume: try config.state.remove("Pause.json"); print("Pause cleared.")
            case .status:
                let status = try config.state.load("Status.json", as: Report.self) ??
                    Report(screen: .unreachable, mode: .stopped, listening: false)
                try status.printStatus(paired: config.store.paired, paused: config.paused())
            default:
                let owner = try config.state.lock()
                defer { try? owner.close() }
                switch command {
                case .pair(let address): try await config.pair(address: address)
                case .run:
                    let task = Task { await Daemon(config).run() }
                    let sources = [SIGTERM, SIGINT].map { number in
                        signal(number, SIG_IGN)
                        let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
                        source.setEventHandler { task.cancel() }
                        source.resume()
                        return source
                    }
                    await task.value
                    for source in sources { source.cancel() }
                case .record, .recordHome:
                    let tv = try await config.connect(daemon: false)
                    let app: NativeApp? = if case .record(let value) = command { value } else { nil }
                    do { try await tv.record(app, config: config) }
                    catch { await tv.close(); throw error }
                    await tv.close()
                default: throw HomeError.usage
                }
            }
        } catch {
            log(diagnostic(error))
            exit(1)
        }
    }
}
