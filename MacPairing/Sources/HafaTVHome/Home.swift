import Darwin
import Foundation
import HafaTVPairing

func log(_ message: String) {
    FileHandle.standardError.write(Data((message + "\n").utf8))
}

private func redirectLog(_ state: String) throws {
    let file = try PrivateDirectory(state).openLog()
    defer { try? file.close() }
    guard dup2(file.fileDescriptor, STDERR_FILENO) >= 0 else { throw PairingFailure.storageUnavailable }
}

func diagnostic(_ error: Error) -> String {
    switch error {
    case HomeError.usage:
        "Usage: hafa-tv-home [--config /path] pair [address] | record <app> | record-home | run | status | pause [1-1440] | resume | validate | probe [--rehearse] [--out /path | --resume /path/file.json] [--from <step>]"
    case HomeError.apps: "Check Apps.json, TV binding and firmware."
    case HomeError.recordHome: "Need a distinct recorded Vizio Home app on SmartCast."
    case HomeError.journalBlocked: "Journal belongs to another TV or is unreadable. Stop the daemon and review the private recovery journal."
    case HomeError.child: "Host unavailable. Check TLS, Jellyfin review, connectivity and journal."
    case HomeError.offline, PairingFailure.unavailable: "TV unavailable."
    case HomeError.serviceRunning: "Normal TV service is still running. Unload it before running the probe."
    case HomeError.tvOff: "TV is off or on another input. Turn it on and switch to SmartCast before starting the probe."
    case HomeError.unfinishedAction: "Another action is unfinished in the recovery journal. Resolve it before running the probe."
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
            if case .probe(let outDir, true, let resumeFile, let fromStep) = command {
                let task = Task {
                    try await ProbeCLI.runRehearsal(outDir: outDir, resumeFile: resumeFile,
                                                    fromStep: fromStep, executableDir: root)
                }
                let sources = [SIGTERM, SIGINT, SIGHUP].map { number in
                    signal(number, SIG_IGN)
                    let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
                    source.setEventHandler { task.cancel() }
                    source.resume()
                    return source
                }
                defer { for source in sources { source.cancel() } }
                try await task.value
                return
            }
            let settings: Settings
            do { settings = try Settings.load(file: path) }
            catch {
                // If even the config is unreadable, try the installed default
                // as agent. Never bypass ownership checks to log a failure.
                if command == .run { try? redirectLog("/Users/agent/.local/share/hafa-tv-home") }
                throw error
            }
            if command == .run { try redirectLog(settings.stateDir) }
            let config = try Configuration(settings, assets: root.appendingPathComponent("assets"))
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
                    do { try await tv.record(command, state: config.state, apps: config.apps) }
                    catch { await tv.close(); throw error }
                    await tv.close()
                case .probe(let outDir, false, let resumeFile, let fromStep):
                    guard outDir != nil || resumeFile != nil else { throw HomeError.usage }
                    let task = Task {
                        try await ProbeCLI.runLive(config: config, outDir: outDir,
                                                   resumeFile: resumeFile, fromStep: fromStep)
                    }
                    let sources = [SIGTERM, SIGINT, SIGHUP].map { number in
                        signal(number, SIG_IGN)
                        let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
                        source.setEventHandler { task.cancel() }
                        source.resume()
                        return source
                    }
                    defer { for source in sources { source.cancel() } }
                    try await task.value
                default: throw HomeError.usage
                }
            }
        } catch {
            log("Fatal: " + diagnostic(error))
            exit(1)
        }
    }
}
