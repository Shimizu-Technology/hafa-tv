import Darwin
import Foundation
import HafaTVPairing

func writeFD(_ fd: Int32, _ text: String) {
    let bytes = Array(text.utf8)
    var offset = 0
    while offset < bytes.count {
        let n = bytes.withUnsafeBytes { ptr in
            Darwin.write(fd, ptr.baseAddress!.advanced(by: offset), bytes.count - offset)
        }
        if n > 0 {
            offset += n
        } else if n < 0 && errno == EINTR {
            continue
        } else {
            return
        }
    }
}

func log(_ message: String) {
    writeFD(STDERR_FILENO, message + "\n")
}

private func redirectLog(_ state: String) throws {
    let file = try PrivateDirectory(state).openLog()
    defer { try? file.close() }
    guard dup2(file.fileDescriptor, STDERR_FILENO) >= 0 else { throw PairingFailure.storageUnavailable }
}

func diagnostic(_ error: Error) -> String {
    switch error {
    case HomeError.usage:
        "Usage: hafa-tv-home [--config /path] pair [address] | record <app> | record-home | run | status | pause [1-1440] | resume | validate | probe [--rehearse] [--out /path | --resume /path/file.json] [--from <step>] [--more-time]"
    case HomeError.invalidProbePort:
        "REFUSED: probePort is missing or forbidden (choose a port in 1024-65535 outside 8753-8756)."
    case HomeError.apps: "Check Apps.json, TV binding and firmware."
    case HomeError.recordHome: "Need a distinct recorded Vizio Home app on SmartCast."
    case HomeError.journalBlocked: "Journal belongs to another TV or is unreadable. Stop the daemon and review the private recovery journal."
    case HomeError.child: "Host unavailable. Check TLS, Jellyfin review, connectivity and journal."
    case HomeError.offline, PairingFailure.unavailable: "TV unavailable."
    case HomeError.serviceRunning: "REFUSED: The normal TV service is still running. Unload it before starting the probe."
    case HomeError.tvOff: "REFUSED: TV is off or on another input. Turn it on and switch to SmartCast with the TV remote first."
    case HomeError.unfinishedAction: "REFUSED: Another action is unfinished in Turn.json or the recovery journal. Resolve it first."
    case PairingFailure.busy: "Another operation owns this state."
    case PairingFailure.forgetRequired, PairingFailure.pairingRejected: "re-pair needed"
    default: "Check configuration, file permissions and pairing."
    }
}

@main
struct Home {
    static func liveProbePreflight(
        probePort: Int?,
        checkNormalServiceStopped: () -> Bool = ProbePreflight.isNormalServiceStopped,
        checkUnfinishedAction: () -> Bool
    ) throws {
        _ = try ProbePreflight.validateProbePort(probePort)
        guard checkNormalServiceStopped() else { throw HomeError.serviceRunning }
        guard !checkUnfinishedAction() else { throw HomeError.unfinishedAction }
    }

    @MainActor
    static func main() async {
        umask(0o077)
        signal(SIGPIPE, SIG_IGN)
        do {
            let executablePath = CommandLine.arguments[0]
            var args = Array(CommandLine.arguments.dropFirst())
            let root = URL(fileURLWithPath: executablePath).resolvingSymlinksInPath().deletingLastPathComponent()
            var path = root.appendingPathComponent("config.json")
            var explicitConfigPath: String?
            if args.first == "--config" {
                guard args.count >= 3, args[1].hasPrefix("/") else { throw HomeError.usage }
                path = URL(fileURLWithPath: args[1])
                explicitConfigPath = args[1]
                args.removeFirst(2)
            }
            let command = try Command(args)
            if case .probe(let outDir, true, let resumeFile, let fromStep, let moreTime) = command {
                let task = Task {
                    try await ProbeCLI.runRehearsal(outDir: outDir, resumeFile: resumeFile,
                                                    fromStep: fromStep, moreTime: moreTime,
                                                    executableDir: root,
                                                    executablePath: executablePath)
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
                try status.printStatus(
                    paired: config.store.paired,
                    paused: config.paused(),
                    phoneActionsIgnored: config.phoneActionsIgnored
                )
            default:
                if case .probe(let outDir, false, let resumeFile, _, _) = command {
                    guard outDir != nil || resumeFile != nil else { throw HomeError.usage }
                    // Check normal service & unfinished action BEFORE state.lock() so a loaded
                    // daemon prints the REFUSED: line instead of "Another operation owns this state."
                    try liveProbePreflight(
                        probePort: config.settings.probePort,
                        checkUnfinishedAction: { Configuration.hasUnfinishedJournal(in: config.settings.stateDir) }
                    )
                }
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
                case .probe(let outDir, false, let resumeFile, let fromStep, let moreTime):
                    guard outDir != nil || resumeFile != nil else { throw HomeError.usage }
                    let task = Task {
                        try await ProbeCLI.runLive(config: config, outDir: outDir,
                                                   resumeFile: resumeFile, fromStep: fromStep,
                                                   moreTime: moreTime,
                                                   executablePath: executablePath,
                                                   configPath: explicitConfigPath)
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
            let msg = diagnostic(error)
            log(msg.hasPrefix("REFUSED:") ? msg : "Fatal: " + msg)
            exit(1)
        }
    }
}
