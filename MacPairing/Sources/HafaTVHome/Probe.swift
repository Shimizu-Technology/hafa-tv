import Darwin
import Foundation
import HafaTVOperator
import HafaTVOperatorPairing
import HafaTVPairing

// MARK: - Recording & Summary Data Types

struct ProbeReadingRecord: Codable, Equatable, Sendable {
    let elapsedMs: Int
    let readingClass: String
    let recordedApp: String?
    let exactMatch: Bool
    let slotMatch: Bool
    let shortFingerprint: String
    let slotShortFingerprint: String
    let messageKind: String
    var personSees: String?
}

struct ProbeScreenObservation: Codable, Equatable, Sendable {
    let phase: String
    let personSees: String
    let reading: ProbeReadingRecord?
}

struct ProbeCapabilities: Codable, Equatable, Sendable {
    var eventSource = false
    var sseConnected = false
    var canvas = false
    var svg = false
    var fetch = false
    var requestAnimationFrame = false
}

struct ProbeDrawModeMetrics: Codable, Equatable, Sendable {
    var batchesSent = 0
    var batchesDrawn = 0
    var missingPieces = 0
    var sequenceGapsReported = 0
    var medianDelayMs: Double?
    var p95DelayMs: Double?
    var maxDelayMs: Double?
    var medianRawAckMs: Double?
    var frames = 0
    var slowFramesOver34ms = 0
    var medianFrameMs: Double?
    var p95FrameMs: Double?
    var maxFrameMs: Double?
}

struct ProbeServerMetrics: Codable, Equatable, Sendable {
    var tvLoaded = false
    var userAgent: String?
    var rttMs: Double?
    var capabilities = ProbeCapabilities()
    var remoteKeys: [String] = []
    var sse = ProbeDrawModeMetrics()
    var fetchLoop = ProbeDrawModeMetrics()
}

struct ProbeAttemptRecord: Codable, Equatable, Sendable {
    let attempt: Int
    let subLabel: String?
    let startedAt: String
    var finishedAt: String
    var actionSent: String?
    var dispatchResult: String
    var replyMs: Int?
    var matchMs: Int?
    var homeSeenMs: Int?
    var liveMs: Int?
    var exactMatch: Bool?
    var pausedWaitClean: Bool?
    var readings: [ProbeReadingRecord]
    var screenObservations: [ProbeScreenObservation]?
    var personSees: String?
    var personAnswer: String?
    var chamorroTextAnswer: String?
    var homeBroughtHafaTVBack: Bool?
    var readingOnTestPage: ProbeReadingRecord?
    var serverMetrics: ProbeServerMetrics?
    var note: String?
}

struct ProbeStepRecord: Codable, Equatable, Sendable {
    let stepCode: String // "1", "2", "3", "4", "5", "6", "G1", "G2", "8", "9", "7"
    let id: String
    let title: String
    var status: String // "completed", "skipped", "notProven", "aborted", "connectionLost"
    var attempts: [ProbeAttemptRecord]
}

struct ProbeDecisionItem: Codable, Equatable, Sendable {
    let question: String
    let answer: String
    let decision: String
}

struct ProbeAppResult: Codable, Equatable, Sendable {
    let app: String
    let status: String // "pass", "fail", "notProven", "notRecorded", "excluded"
    let seconds: Double?
    let exactMatch: Bool?
}

struct ProbeSummary: Codable, Equatable, Sendable {
    let phoneApps: [String]
    let excludedApps: [String]
    let confirmationWindowSeconds: Int
    let returnFromAppsOffered: Bool
    let returnFromJellyfinOffered: Bool
    let stopReason: String?
    let appResults: [ProbeAppResult]
    let decisions: [ProbeDecisionItem]
}

struct ProbeRecord: Codable, Equatable, Sendable {
    let v: Int
    let startedAt: String
    var finishedAt: String?
    let rehearsal: Bool
    let recordedApps: [String]
    let excludedApps: [String]
    var outcome: String
    var stopReason: String?
    var steps: [ProbeStepRecord]
    var summary: ProbeSummary?
}

// MARK: - Atomic 0600 Private Recorder

final class ProbeRecorder {
    let fileURL: URL
    private let directory: PrivateDirectory

    init(outDir: String, fileName: String? = nil) throws {
        guard outDir.hasPrefix("/"), !outDir.utf8.contains(0) else { throw HomeError.usage }
        let fm = FileManager.default
        var isDir: ObjCBool = false
        if !fm.fileExists(atPath: outDir, isDirectory: &isDir) {
            try fm.createDirectory(atPath: outDir, withIntermediateDirectories: true,
                                   attributes: [.posixPermissions: 0o700])
        }
        directory = try PrivateDirectory(outDir)
        let name = fileName ?? Self.makeFileName()
        fileURL = directory.url.appendingPathComponent(name)
    }

    private static func makeFileName() -> String {
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = TimeZone(secondsFromGMT: 0)
        fmt.dateFormat = "yyyyMMdd-HHmmss"
        let suffix = String(UUID().uuidString.prefix(8)).lowercased()
        return "probe-\(fmt.string(from: Date()))-\(suffix).json"
    }

    func save(_ record: ProbeRecord) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let bytes = try encoder.encode(record)
        let dirFD = open(directory.url.path, O_DIRECTORY | O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard dirFD >= 0 else { throw PairingFailure.storageUnavailable }
        defer { close(dirFD) }
        var dstat = stat()
        guard fstat(dirFD, &dstat) == 0,
              dstat.st_uid == geteuid(),
              (dstat.st_mode & S_IFMT) == S_IFDIR,
              (dstat.st_mode & 0o7777) == 0o700 else {
            throw PairingFailure.storageUnavailable
        }
        let tmp = "." + UUID().uuidString
        let fd = openat(dirFD, tmp, O_EXCL | O_CREAT | O_WRONLY | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw PairingFailure.storageUnavailable }
        defer { close(fd); unlinkat(dirFD, tmp, 0) }
        var fstatInfo = stat()
        guard fstat(fd, &fstatInfo) == 0,
              fstatInfo.st_uid == geteuid(),
              (fstatInfo.st_mode & S_IFMT) == S_IFREG,
              (fstatInfo.st_mode & 0o7777) == 0o600 else {
            throw PairingFailure.storageUnavailable
        }
        try FileHandle(fileDescriptor: fd, closeOnDealloc: false).write(contentsOf: bytes)
        guard fcntl(fd, F_FULLFSYNC) == 0,
              renameatx_np(dirFD, tmp, dirFD, fileURL.lastPathComponent, 0) == 0,
              fsync(dirFD) == 0 else {
            throw PairingFailure.storageUnavailable
        }
    }
}

// MARK: - Detailed Reading Classification

func classifyDetailed(
    _ reading: DetailedPanelReading,
    elapsedMs: Int,
    registry: VerifiedNativeAppRegistry,
    home: VizioAppIdentifier?,
    launcherURL: String,
    jellyfinURL: String,
    probePageURL: String
) -> ProbeReadingRecord {
    func make(_ cls: String, app: String? = nil, exact: Bool = false,
              slot: Bool = false, msgKind: String = "none") -> ProbeReadingRecord {
        ProbeReadingRecord(
            elapsedMs: elapsedMs,
            readingClass: cls,
            recordedApp: app,
            exactMatch: exact,
            slotMatch: slot,
            shortFingerprint: reading.shortFingerprint,
            slotShortFingerprint: reading.slotShortFingerprint,
            messageKind: msgKind,
            personSees: nil
        )
    }

    switch reading.panel {
    case .off:
        return make("off")
    case .otherInput:
        return make("otherInput")
    case .unknown:
        return make("other", msgKind: reading.rawMessage == nil ? "none" : "other")
    case .smartCast(.none):
        return make("none")
    case .smartCast(.unknown):
        return make("other", msgKind: reading.rawMessage == nil ? "none" : "other")
    case .smartCast(.app(let id)):
        if registry.runtime.contains(where: { $0.slot == id.slot }) {
            if id.message == launcherURL { return make("launcher", exact: true, slot: true, msgKind: "launcher") }
            if id.message == jellyfinURL { return make("jellyfin", exact: true, slot: true, msgKind: "jellyfin") }
            if id.message == probePageURL { return make("testPage", exact: true, slot: true, msgKind: "testPage") }
            return make("web", exact: false, slot: true, msgKind: id.message == nil ? "none" : "other")
        }
        for app in NativeApp.allCases {
            guard let mapping = registry.mapping(for: app) else { continue }
            if mapping.readback.contains(where: { $0.slot == id.slot }) {
                let exact = mapping.readback.contains(id)
                let msgKind = reading.rawMessage == nil ? "none" : (exact ? "recorded" : "other")
                return make("recordedApp", app: app.rawValue, exact: exact, slot: true, msgKind: msgKind)
            }
        }
        if let home, id.slot == home.slot {
            let exact = id.message == home.message
            let msgKind = reading.rawMessage == nil ? "none" : (exact ? "recorded" : "other")
            return make(exact ? "home" : "bootHome", exact: exact, slot: true, msgKind: msgKind)
        }
        return make("other", msgKind: reading.rawMessage == nil ? "none" : "other")
    case .smartCastSlot(let slot):
        if registry.runtime.contains(where: { $0.slot == slot }) {
            return make("web", exact: false, slot: true, msgKind: "other")
        }
        for app in NativeApp.allCases {
            guard let mapping = registry.mapping(for: app) else { continue }
            if mapping.readback.contains(where: { $0.slot == slot }) {
                return make("recordedApp", app: app.rawValue, exact: false, slot: true, msgKind: "other")
            }
        }
        if let home, slot == home.slot {
            return make("bootHome", exact: false, slot: true, msgKind: "other")
        }
        return make("other", msgKind: "other")
    }
}

// MARK: - Protocols & Timing

enum ProbeDispatchOutcome: Equatable, Sendable {
    case acceptedByTV(replyMs: Int)
    case notSent(String)
    case uncertain(replyMs: Int)
    case pairingRejected

    var label: String {
        switch self {
        case .acceptedByTV: "acceptedByTV"
        case .notSent(let reason): "notSent(\(reason))"
        case .uncertain: "uncertain"
        case .pairingRejected: "pairingRejected"
        }
    }

    var replyMs: Int? {
        switch self {
        case .acceptedByTV(let ms), .uncertain(let ms): ms
        default: nil
        }
    }
}

enum ProbeServerMode: String, Sendable {
    case handoff
    case launch
}

struct ProbeServerStartInfo: Equatable, Sendable {
    let port: Int
    let tvUrl: String
    let phoneUrl: String?
}

@MainActor
protocol ProbeTerminal: AnyObject {
    func write(_ text: String)
    func readLine(prompt: String) async -> String?
}

@MainActor
protocol ProbeTestServer: AnyObject {
    func start(mode: ProbeServerMode) async throws -> ProbeServerStartInfo
    func switchToPoll() async throws
    func snapshot() async -> ProbeServerMetrics
    func stop() async -> ProbeServerMetrics
    var isRunning: Bool { get }
}

@MainActor
protocol ProbeTV: AnyObject {
    var recordedApps: Set<NativeApp> { get }
    var hasRecordedHome: Bool { get }
    var launcherURL: String { get }
    var jellyfinURL: String { get }
    var probePageURL: String { get }
    var isAutoReturnPaused: Bool { get }
    func setAutoReturnPaused(_ paused: Bool)
    func isConnected() async -> Bool
    func launcherLive() async -> Bool
    func readDetailed(elapsedMs: Int) async throws -> ProbeReadingRecord
    func launchNative(_ app: NativeApp) async throws -> ProbeDispatchOutcome
    func launchLauncher() async throws -> ProbeDispatchOutcome
    func launchJellyfinDirect() async throws -> ProbeDispatchOutcome
    func launchProbePageDirect() async throws -> ProbeDispatchOutcome
    func launchRecordedHome() async throws -> ProbeDispatchOutcome
    func triggerProbeHandoff() async throws -> Bool
    func pumpHost() async throws
    func close() async
}

struct ProbeTiming: Sendable {
    var step1ObserveSeconds: Double = 20
    var step2ObserveSeconds: Double = 30
    var step4ObserveSeconds: Double = 60
    var step8bHoldSeconds: Double = 15
    var step9PowerOffWaitSeconds: Double = 10
    var step9PowerOffTimeoutSeconds: Double = 60
    var step9PowerOnTimeoutSeconds: Double = 60
    var launchWatchSeconds: Double = 10
    var homeReturnWaitSeconds: Double = 20
    var pollIntervalMs: Int = 250
    var observePollMs: Int = 500
    var handoffWaitSeconds: Double = 8
    var clockWarnSeconds: Double = 22 * 60

    static let live = ProbeTiming()
    static let rehearsal = ProbeTiming(
        step1ObserveSeconds: 1.0,
        step2ObserveSeconds: 1.0,
        step4ObserveSeconds: 1.0,
        step8bHoldSeconds: 1.0,
        step9PowerOffWaitSeconds: 0.4,
        step9PowerOffTimeoutSeconds: 5.0,
        step9PowerOnTimeoutSeconds: 5.0,
        launchWatchSeconds: 3.0,
        homeReturnWaitSeconds: 5.0,
        pollIntervalMs: 80,
        observePollMs: 150,
        handoffWaitSeconds: 3.0,
        clockWarnSeconds: 22 * 60
    )
    static let fastTest = ProbeTiming(
        step1ObserveSeconds: 0.04,
        step2ObserveSeconds: 0.04,
        step4ObserveSeconds: 0.04,
        step8bHoldSeconds: 0.04,
        step9PowerOffWaitSeconds: 0.02,
        step9PowerOffTimeoutSeconds: 1.0,
        step9PowerOnTimeoutSeconds: 1.0,
        launchWatchSeconds: 0.25,
        homeReturnWaitSeconds: 0.5,
        pollIntervalMs: 10,
        observePollMs: 15,
        handoffWaitSeconds: 0.25,
        clockWarnSeconds: 22 * 60
    )
}

// MARK: - Preflight Safety Checks

enum ProbePreflight {
    /// Runs a child process synchronously up to `timeoutSeconds`, terminating it if it exceeds the limit.
    static func runBounded(_ process: Process, timeoutSeconds: Double) -> Int32? {
        do {
            try process.run()
        } catch {
            return nil
        }
        let deadline = ProcessInfo.processInfo.systemUptime + timeoutSeconds
        while process.isRunning && ProcessInfo.processInfo.systemUptime < deadline {
            usleep(20_000)
        }
        if process.isRunning {
            process.terminate()
            let grace = ProcessInfo.processInfo.systemUptime + 1.0
            while process.isRunning && ProcessInfo.processInfo.systemUptime < grace {
                usleep(20_000)
            }
            if process.isRunning {
                kill(process.processIdentifier, SIGKILL)
            }
            return nil
        }
        return process.terminationStatus
    }

    /// Checks `launchctl print system/com.shimizu.hafa-tv-home`.
    /// Exit 113 means the job is not loaded (safe). Exit 0 or any error/timeout fails closed.
    static func isNormalServiceStopped() -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        process.arguments = ["print", "system/com.shimizu.hafa-tv-home"]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        return runBounded(process, timeoutSeconds: 5.0) == 113
    }

    static func validateProbePort(_ port: Int?) throws -> Int {
        guard let port, (1024...65535).contains(port), !(8753...8756).contains(port) else {
            throw HomeError.config
        }
        return port
    }
}

// MARK: - Interactive Terminal (Ctrl-C Safe)

private final class StdinCancelFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false

    func cancel() {
        lock.lock()
        cancelled = true
        lock.unlock()
    }

    var isCancelled: Bool {
        lock.lock()
        let v = cancelled
        lock.unlock()
        return v
    }
}

@MainActor
final class InteractiveTerminal: ProbeTerminal {
    func write(_ text: String) {
        FileHandle.standardOutput.write(Data(text.utf8))
    }

    func readLine(prompt: String) async -> String? {
        if Task.isCancelled { return nil }
        write(prompt)
        let cancelFlag = StdinCancelFlag()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                let queue = DispatchQueue(label: "hafa-tv.probe.stdin")
                queue.async {
                    var bytes: [UInt8] = []
                    while true {
                        if cancelFlag.isCancelled {
                            continuation.resume(returning: nil)
                            return
                        }
                        var pfd = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
                        let ready = Darwin.poll(&pfd, 1, 50)
                        if ready < 0 {
                            if errno == EINTR { continue }
                            continuation.resume(returning: nil)
                            return
                        }
                        if ready == 0 { continue }
                        if (pfd.revents & Int16(POLLIN | POLLHUP)) != 0 {
                            var byte: UInt8 = 0
                            let n = Darwin.read(STDIN_FILENO, &byte, 1)
                            if n <= 0 {
                                if bytes.isEmpty {
                                    continuation.resume(returning: nil)
                                } else {
                                    continuation.resume(returning: String(decoding: bytes, as: UTF8.self))
                                }
                                return
                            }
                            if byte == 0x0a {
                                let text = String(decoding: bytes, as: UTF8.self)
                                    .trimmingCharacters(in: .whitespacesAndNewlines)
                                continuation.resume(returning: text)
                                return
                            }
                            if byte != 0x0d, bytes.count < 256 {
                                bytes.append(byte)
                            }
                        }
                    }
                }
            }
        } onCancel: {
            cancelFlag.cancel()
        }
    }
}

// MARK: - Live TV Adapter (Reuses Daemon Paths, Pauseable Automatic Return, Isolated Scratch Journal)

@MainActor
final class LiveProbeTV: ProbeTV {
    private let config: Configuration
    private let tv: Connection
    private let probePort: Int
    private let scratchHome: URL
    private let jellyfinTarget: ProbeWebTarget
    private let testPageTarget: ProbeWebTarget
    private let child: FavoritesHost
    private let feed = HostFeed()
    private var watcher = Watcher()
    private var listener: Task<Void, Never>?
    private var handledRevision = 0
    private var startedLauncher = false
    private var openingAutoReturn = false
    private var closed = false
    private(set) var isAutoReturnPaused = true

    var recordedApps: Set<NativeApp> { tv.context.recorded }
    var hasRecordedHome: Bool { tv.home != nil }
    var launcherURL: String { "https://\(config.settings.hostname):8754/" }
    var jellyfinURL: String { jellyfinTarget.message }
    var probePageURL: String { testPageTarget.message }

    init(config: Configuration, tv: Connection, probePort: Int,
         jellyfinTarget: ProbeWebTarget, testPageTarget: ProbeWebTarget) throws {
        self.config = config
        self.tv = tv
        self.probePort = probePort
        self.jellyfinTarget = jellyfinTarget
        self.testPageTarget = testPageTarget

        // Isolated 0700 temp HOME for the probe child so a crash, SIGKILL, or Ctrl-C
        // can NEVER write a journal entry into the normal service's stateDir.
        let tmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("hafa-tv-probe-home-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        self.scratchHome = tmp
        let hostConfig = try config.probeHost(for: tv.location.address, target: tv.target,
                                              homeOverride: tmp.path, probeURL: testPageTarget.message)
        self.child = FavoritesHost(configuration: hostConfig, coordinator: tv.coordinator,
                                   context: tv.context, generation: 1)
    }

    func setAutoReturnPaused(_ paused: Bool) {
        isAutoReturnPaused = paused
        if paused {
            openingAutoReturn = false
        } else {
            watcher.activated()
        }
    }

    func startChild() async throws {
        let stream = try child.launch()
        let feed = self.feed
        listener = Task {
            for await output in stream { feed.consume(output) }
            feed.consume(.closed)
        }
        let deadline = ProcessInfo.processInfo.systemUptime + 15
        while feed.event == nil && feed.escape == nil && !feed.failed && ProcessInfo.processInfo.systemUptime < deadline {
            try Task.checkCancellation()
            await feed.wait(after: 0, for: 0.1)
        }
        guard !feed.failed, let event = feed.event else { throw HomeError.child }
        if event.state == .warning { throw HomeError.unfinishedAction }
        handledRevision = event.revision
    }

    func isConnected() async -> Bool {
        guard !closed, !feed.failed else { return false }
        return await tv.coordinator.isConnected
    }

    func launcherLive() async -> Bool {
        guard await isConnected(), feed.event?.state == .active else { return false }
        guard let reading = try? await readDetailed(elapsedMs: 0) else { return false }
        return reading.readingClass == "launcher" && reading.exactMatch
    }

    func readDetailed(elapsedMs: Int) async throws -> ProbeReadingRecord {
        let detailed = try await tv.reader.readDetailed()
        guard await tv.coordinator.isConnected else { throw HomeError.offline }
        return classifyDetailed(detailed, elapsedMs: elapsedMs, registry: tv.context.registry,
                                home: tv.home, launcherURL: launcherURL,
                                jellyfinURL: jellyfinURL, probePageURL: probePageURL)
    }

    private func toScreen(_ reading: ProbeReadingRecord) -> Screen {
        switch reading.readingClass {
        case "off": .off
        case "otherInput": .otherInput
        case "home": .home
        case "bootHome": .bootHome
        case "launcher": .launcher
        case "jellyfin": .jellyfin
        case "web", "testPage": .web
        case "recordedApp": .native
        default: .unknown
        }
    }

    func pumpHost() async throws {
        guard !feed.failed, await tv.coordinator.isConnected else { throw HomeError.offline }
        if let event = feed.event, event.revision != handledRevision {
            handledRevision = event.revision
            switch event.state {
            case .failed:
                throw HomeError.child
            case .launchPending:
                guard openingAutoReturn else { break }
                openingAutoReturn = false
                let screen = toScreen(try await readDetailed(elapsedMs: 0))
                let result: LauncherDispatch
                if screen == .home && !isAutoReturnPaused {
                    result = await tv.coordinator.openLauncher(on: tv.target,
                        window: LaunchWindow(deadline: .now + .seconds(2)))
                } else {
                    result = .notSent(.cancelled)
                }
                let action = result == .acceptedByTV ? "launchAccepted" : "launchNotSent"
                _ = child.send(Data("{\"action\":\"\(action)\",\"revision\":\(handledRevision)}\n".utf8))
                if result == .pairingRejected { throw PairingFailure.pairingRejected }
            case .comparing:
                let reading = try await readDetailed(elapsedMs: 0)
                if reading.readingClass == "launcher" && reading.exactMatch {
                    _ = child.send(OperatorAction.match.line(revision: handledRevision))
                }
            case .active:
                watcher.activated()
            case .confirmingJellyfin:
                let reading = try await readDetailed(elapsedMs: 0)
                if ["jellyfin", "launcher", "web"].contains(reading.readingClass) {
                    _ = child.send(OperatorAction.confirmJellyfin.line(revision: handledRevision))
                }
            default:
                break
            }
        } else if let event = feed.event, event.state == .comparing {
            let reading = try await readDetailed(elapsedMs: 0)
            if reading.readingClass == "launcher" && reading.exactMatch {
                _ = child.send(OperatorAction.match.line(revision: event.revision))
            }
        } else if let event = feed.event, event.state == .confirmingJellyfin {
            let reading = try await readDetailed(elapsedMs: 0)
            if ["jellyfin", "launcher", "web"].contains(reading.readingClass) {
                _ = child.send(OperatorAction.confirmJellyfin.line(revision: event.revision))
            }
        }

        // Only when the probe explicitly ends its pause does the normal Watcher automatic return run.
        if !isAutoReturnPaused, !openingAutoReturn,
           let revision = feed.event?.revision ?? feed.escape {
            let ready = feed.escape != nil || [.idle, .active, .pageEnded, .ended, .acknowledged,
                .nativeVerified, .nativeNotSent, .nativeAlreadyOpen, .confirmedJellyfin].contains(feed.event?.state)
            let reading = try await readDetailed(elapsedMs: 0)
            let screen = toScreen(reading)
            let t = ProcessInfo.processInfo.systemUptime
            let blocked = !ready
            if watcher.shouldNormalize(screen, at: t, paused: blocked) {
                _ = await tv.coordinator.openRecordedHome(on: tv.target,
                    window: LaunchWindow(deadline: .now + .seconds(4)))
            } else if watcher.shouldLaunch(screen, at: t, paused: blocked) {
                openingAutoReturn = true
                let action: OperatorAction = startedLauncher ? .relaunch : .start
                startedLauncher = true
                _ = child.send(action.line(revision: revision))
            }
        }
    }

    private func convertDispatch(_ result: LauncherDispatch, replyMs: Int) -> ProbeDispatchOutcome {
        switch result {
        case .acceptedByTV: .acceptedByTV(replyMs: replyMs)
        case .notSent(let reason): .notSent(String(describing: reason))
        case .uncertain: .uncertain(replyMs: replyMs)
        case .pairingRejected: .pairingRejected
        }
    }

    func launchNative(_ app: NativeApp) async throws -> ProbeDispatchOutcome {
        guard await isConnected() else { throw HomeError.offline }
        let start = ProcessInfo.processInfo.systemUptime
        let result = await tv.coordinator.launchNativeApp(
            app, on: tv.target, firmware: tv.context.registry.firmware,
            window: LaunchWindow(deadline: .now + .seconds(4))
        )
        let ms = Int(((ProcessInfo.processInfo.systemUptime - start) * 1000).rounded())
        return convertDispatch(result, replyMs: ms)
    }

    func launchLauncher() async throws -> ProbeDispatchOutcome {
        guard await isConnected() else { throw HomeError.offline }
        let currentRev = feed.event?.revision ?? feed.escape ?? handledRevision
        let action: OperatorAction = startedLauncher ? .relaunch : .start
        guard child.send(action.line(revision: currentRev)) else { throw HomeError.child }
        startedLauncher = true

        let waitEnd = ProcessInfo.processInfo.systemUptime + 6
        while ProcessInfo.processInfo.systemUptime < waitEnd {
            try Task.checkCancellation()
            if feed.failed { throw HomeError.child }
            if let event = feed.event, event.revision != handledRevision {
                handledRevision = event.revision
                if event.state == .launchPending {
                    let start = ProcessInfo.processInfo.systemUptime
                    let result = await tv.coordinator.openLauncher(
                        on: tv.target, window: LaunchWindow(deadline: .now + .seconds(3))
                    )
                    let ms = Int(((ProcessInfo.processInfo.systemUptime - start) * 1000).rounded())
                    let replyAction = result == .acceptedByTV ? "launchAccepted" : "launchNotSent"
                    _ = child.send(Data("{\"action\":\"\(replyAction)\",\"revision\":\(handledRevision)}\n".utf8))
                    return convertDispatch(result, replyMs: ms)
                }
                if event.state == .failed { throw HomeError.child }
            }
            await feed.wait(after: handledRevision, for: 0.05)
        }
        return .notSent("childTimeout")
    }

    func launchJellyfinDirect() async throws -> ProbeDispatchOutcome {
        guard await isConnected() else { throw HomeError.offline }
        let start = ProcessInfo.processInfo.systemUptime
        let result = await tv.coordinator.openProbeWebTarget(
            jellyfinTarget, on: tv.target, window: LaunchWindow(deadline: .now + .seconds(4))
        )
        let ms = Int(((ProcessInfo.processInfo.systemUptime - start) * 1000).rounded())
        return convertDispatch(result, replyMs: ms)
    }

    func launchProbePageDirect() async throws -> ProbeDispatchOutcome {
        guard await isConnected() else { throw HomeError.offline }
        let start = ProcessInfo.processInfo.systemUptime
        let result = await tv.coordinator.openProbeWebTarget(
            testPageTarget, on: tv.target, window: LaunchWindow(deadline: .now + .seconds(4))
        )
        let ms = Int(((ProcessInfo.processInfo.systemUptime - start) * 1000).rounded())
        return convertDispatch(result, replyMs: ms)
    }

    func launchRecordedHome() async throws -> ProbeDispatchOutcome {
        guard await isConnected() else { throw HomeError.offline }
        let start = ProcessInfo.processInfo.systemUptime
        let result = await tv.coordinator.openRecordedHome(
            on: tv.target, window: LaunchWindow(deadline: .now + .seconds(4))
        )
        let ms = Int(((ProcessInfo.processInfo.systemUptime - start) * 1000).rounded())
        return convertDispatch(result, replyMs: ms)
    }

    func triggerProbeHandoff() async throws -> Bool {
        guard await isConnected() else { throw HomeError.offline }
        feed.resetProbeHandoffNotice()
        guard child.send(Data("{\"probe\":\"handoff\"}\n".utf8)) else { return false }
        let deadline = ProcessInfo.processInfo.systemUptime + 5.0
        while ProcessInfo.processInfo.systemUptime < deadline {
            try Task.checkCancellation()
            if feed.probeHandoffSent { return true }
            if feed.failed { return false }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return feed.probeHandoffSent
    }

    func close() async {
        guard !closed else { return }
        closed = true
        _ = child.send(OperatorAction.stop.line(revision: 0))
        await child.close()
        listener?.cancel()
        await listener?.value
        await tv.close()
        try? FileManager.default.removeItem(at: scratchHome)
    }
}

// MARK: - Throwaway HTTPS Test Server Child (`probe-server.mjs`)

@MainActor
final class NodeProbeTestServer: ProbeTestServer {
    private let nodePath: String
    private let scriptPath: String
    private let envBase: [String: String]
    private var process: Process?
    private var stdinPipe: Pipe?
    private var stdoutPipe: Pipe?
    private var metrics = ProbeServerMetrics()
    private var readyInfo: ProbeServerStartInfo?
    private var onKey: ((String) -> Void)?
    private var onProgress: ((String, Int, Int) -> Void)?
    private var lineBuffer = Data()

    var isRunning: Bool { process?.isRunning == true }

    init(nodePath: String = "/opt/homebrew/bin/node",
         scriptPath: String,
         name: String, cert: String, key: String,
         localAddress: String, tvAddress: String, port: Int,
         onKey: ((String) -> Void)? = nil,
         onProgress: ((String, Int, Int) -> Void)? = nil) {
        self.nodePath = nodePath
        self.scriptPath = scriptPath
        self.envBase = [
            "NAME": name,
            "CERT": cert,
            "KEY": key,
            "LOCAL": localAddress,
            "TV": tvAddress,
            "PROBE_PORT": String(port)
        ]
        self.onKey = onKey
        self.onProgress = onProgress
    }

    func start(mode: ProbeServerMode) async throws -> ProbeServerStartInfo {
        if isRunning { _ = await stop() }
        metrics = ProbeServerMetrics()
        readyInfo = nil
        lineBuffer = Data()

        var env = envBase
        env["PROBE_MODE"] = mode.rawValue
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        proc.arguments = [scriptPath]
        proc.environment = env
        proc.currentDirectoryURL = URL(fileURLWithPath: scriptPath).deletingLastPathComponent()
        let stdin = Pipe()
        let stdout = Pipe()
        proc.standardInput = stdin
        proc.standardOutput = stdout
        proc.standardError = FileHandle.nullDevice

        stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            Task { @MainActor [weak self] in
                self?.consume(chunk)
            }
        }

        try proc.run()
        self.process = proc
        self.stdinPipe = stdin
        self.stdoutPipe = stdout

        let deadline = ProcessInfo.processInfo.systemUptime + 5.0
        while readyInfo == nil && proc.isRunning && ProcessInfo.processInfo.systemUptime < deadline {
            try Task.checkCancellation()
            try? await Task.sleep(for: .milliseconds(25))
        }
        guard let info = readyInfo else {
            _ = await stop()
            throw HomeError.child
        }
        return info
    }

    private func consume(_ chunk: Data) {
        lineBuffer.append(chunk)
        while let nl = lineBuffer.firstIndex(of: 0x0a) {
            let line = Data(lineBuffer[lineBuffer.startIndex..<nl])
            lineBuffer = Data(lineBuffer[lineBuffer.index(after: nl)...])
            handleLine(line)
        }
    }

    private func handleLine(_ line: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let event = obj["event"] as? String else { return }
        switch event {
        case "ready":
            if let port = obj["port"] as? Int, let tvUrl = obj["tvUrl"] as? String {
                readyInfo = ProbeServerStartInfo(port: port, tvUrl: tvUrl, phoneUrl: obj["phoneUrl"] as? String)
            }
        case "tvLoaded":
            metrics.tvLoaded = true
            metrics.userAgent = obj["userAgent"] as? String
            metrics.rttMs = obj["rttMs"] as? Double
            if let caps = obj["capabilities"] as? [String: Any] {
                metrics.capabilities.eventSource = caps["eventSource"] as? Bool ?? false
                metrics.capabilities.canvas = caps["canvas"] as? Bool ?? false
                metrics.capabilities.svg = caps["svg"] as? Bool ?? false
                metrics.capabilities.fetch = caps["fetch"] as? Bool ?? false
                metrics.capabilities.requestAnimationFrame = caps["requestAnimationFrame"] as? Bool ?? false
            }
        case "sse":
            metrics.capabilities.sseConnected = obj["connected"] as? Bool ?? false
        case "key":
            if let name = obj["name"] as? String {
                if !metrics.remoteKeys.contains(name) { metrics.remoteKeys.append(name) }
                onKey?(name)
            }
        case "progress":
            if let mode = obj["mode"] as? String,
               let sent = obj["sent"] as? Int,
               let drawn = obj["drawn"] as? Int {
                onProgress?(mode, sent, drawn)
            }
        case "summary", "stopped":
            if let raw = obj["summary"],
               let data = try? JSONSerialization.data(withJSONObject: raw),
               let decoded = try? JSONDecoder().decode(ProbeServerMetrics.self, from: data) {
                metrics = decoded
            }
        default:
            break
        }
    }

    private func send(_ json: String) {
        guard let handle = stdinPipe?.fileHandleForWriting, process?.isRunning == true else { return }
        try? handle.write(contentsOf: Data((json + "\n").utf8))
    }

    func switchToPoll() async throws {
        send(#"{"action":"mode","mode":"poll"}"#)
        try? await Task.sleep(for: .milliseconds(50))
    }

    func snapshot() async -> ProbeServerMetrics {
        if isRunning {
            send(#"{"action":"stats"}"#)
            try? await Task.sleep(for: .milliseconds(40))
        }
        return metrics
    }

    func stop() async -> ProbeServerMetrics {
        guard let proc = process else { return metrics }
        send(#"{"action":"stop"}"#)
        try? stdinPipe?.fileHandleForWriting.close()
        let end = ProcessInfo.processInfo.systemUptime + 2.0
        while proc.isRunning && ProcessInfo.processInfo.systemUptime < end {
            try? await Task.sleep(for: .milliseconds(25))
        }
        if proc.isRunning {
            proc.terminate()
            let termEnd = ProcessInfo.processInfo.systemUptime + 1.0
            while proc.isRunning && ProcessInfo.processInfo.systemUptime < termEnd {
                try? await Task.sleep(for: .milliseconds(25))
            }
        }
        if proc.isRunning { kill(proc.processIdentifier, SIGKILL) }
        stdoutPipe?.fileHandleForReading.readabilityHandler = nil
        process = nil
        stdinPipe = nil
        stdoutPipe = nil
        return metrics
    }
}

// MARK: - Probe Runner (design-4c-session.md: 1, 2, 3, 4, 5, 6, G1, G2, 8, 9, optional 7)

@MainActor
final class ProbeRunner {
    // Design 4c-session Step 5 order: Disney+, Hulu, Peacock, Netflix (Spotify excluded).
    static let step5Apps: [NativeApp] = [.disneyPlus, .hulu, .peacock, .netflix]

    static let orderedStepDefs: [(code: String, id: String, title: String)] = [
        ("1", "step1", "Hafa TV steady reading"),
        ("2", "step2", "Open Jellyfin with OK (load, menu, 30 s play)"),
        ("3", "step3", "Launch YouTube while Jellyfin plays (J5)"),
        ("4", "step4", "YouTube 60 s play, then Return via Vizio Home"),
        ("5", "step5", "Launch Disney+, Hulu, Peacock, Netflix in turn"),
        ("6", "step6", "Return from the last app that opened + arrow on Hafa TV"),
        ("G1", "stepG1", "Test page via Hafa TV handoff (keys, text, SSE & 100 ms fetch, Home return)"),
        ("G2", "stepG2", "Test page via direct launch from Vizio Home + Home return"),
        ("8", "step8", "Open Jellyfin with OK, play, then Return via Vizio Home"),
        ("8b", "step8b", "From Hafa TV, open Jellyfin with OK, send YouTube at once, watch 15 s"),
        ("9", "step9", "Turn TV off, wait 10 s, turn on; YouTube at first power-on reading"),
        ("7", "step7", "Optional: direct Jellyfin launch (from Hafa TV and from YouTube)")
    ]

    private let tv: any ProbeTV
    private let server: any ProbeTestServer
    private let terminal: any ProbeTerminal
    private let recorder: ProbeRecorder
    private let timing: ProbeTiming
    private let rehearsal: Bool
    private let checkNormalServiceStopped: () -> Bool
    private let checkUnfinishedAction: () -> Bool
    private let sessionClock: () -> TimeInterval
    private let onRehearsalServerReady: ((ProbeServerMode, ProbeServerStartInfo) async -> Void)?
    private let onRehearsalPollReady: ((ProbeServerStartInfo) async -> Void)?

    private var record: ProbeRecord
    private var sessionStart: TimeInterval = 0
    private var connectionLost = false
    private var stopRequested = false
    private var stopReason: String?
    private var homeReturnFailures = 0
    private var lastOpenedStep5App: NativeApp?

    init(
        tv: any ProbeTV,
        server: any ProbeTestServer,
        terminal: any ProbeTerminal,
        recorder: ProbeRecorder,
        timing: ProbeTiming = .live,
        rehearsal: Bool = false,
        checkNormalServiceStopped: @escaping () -> Bool = ProbePreflight.isNormalServiceStopped,
        checkUnfinishedAction: @escaping () -> Bool = { false },
        sessionClock: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        onRehearsalServerReady: ((ProbeServerMode, ProbeServerStartInfo) async -> Void)? = nil,
        onRehearsalPollReady: ((ProbeServerStartInfo) async -> Void)? = nil
    ) {
        self.tv = tv
        self.server = server
        self.terminal = terminal
        self.recorder = recorder
        self.timing = timing
        self.rehearsal = rehearsal
        self.checkNormalServiceStopped = checkNormalServiceStopped
        self.checkUnfinishedAction = checkUnfinishedAction
        self.sessionClock = sessionClock
        self.onRehearsalServerReady = onRehearsalServerReady
        self.onRehearsalPollReady = onRehearsalPollReady
        self.record = ProbeRecord(
            v: 1,
            startedAt: Self.isoNow(),
            finishedAt: nil,
            rehearsal: rehearsal,
            recordedApps: NativeApp.allCases.filter { tv.recordedApps.contains($0) }.map(\.rawValue),
            excludedApps: ["Spotify"],
            outcome: "inProgress",
            stopReason: nil,
            steps: [],
            summary: nil
        )
    }

    private static func isoNow() -> String {
        ISO8601DateFormatter().string(from: Date())
    }

    /// Monotonic real wall uptime used for every bounded wait/timeout so no wait can ever stall.
    private func monoNow() -> TimeInterval {
        ProcessInfo.processInfo.systemUptime
    }

    private func elapsedSessionSeconds() -> Double {
        max(0, sessionClock() - sessionStart)
    }

    private func formattedClock() -> String {
        let total = Int(elapsedSessionSeconds())
        return String(format: "%02d:%02d / 25:00", total / 60, total % 60)
    }

    private func uptimeMs(since start: TimeInterval) -> Int {
        max(0, Int(((monoNow() - start) * 1000).rounded()))
    }

    private func saveNow() {
        try? recorder.save(record)
    }

    private func triggerImmediateStop(reason: String, message: String) {
        if stopReason == nil { stopReason = reason }
        stopRequested = true
        terminal.write("\n[STOP] \(message)\n")
    }

    private func appendReading(_ reading: ProbeReadingRecord, to list: inout [ProbeReadingRecord]) {
        if let last = list.last,
           last.readingClass == reading.readingClass,
           last.recordedApp == reading.recordedApp,
           last.exactMatch == reading.exactMatch,
           last.shortFingerprint == reading.shortFingerprint,
           last.personSees == reading.personSees {
            return
        }
        list.append(reading)
    }

    private func attachPersonSees(_ sees: String, to list: inout [ProbeReadingRecord]) {
        if !list.isEmpty {
            list[list.count - 1].personSees = sees
        }
    }

    private func safeRead(elapsedMs: Int) async -> ProbeReadingRecord? {
        do {
            try await tv.pumpHost()
            return try await tv.readDetailed(elapsedMs: elapsedMs)
        } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
            connectionLost = true
            triggerImmediateStop(reason: "pairingRejected",
                                 message: "TV refused the pairing. Stopping immediately.")
            return nil
        } catch {
            if !Task.isCancelled {
                connectionLost = true
                if stopReason == nil { stopReason = "connectionLost" }
                terminal.write("\n[!] TV connection lost while reading. Stopping safely.\n")
            }
            return nil
        }
    }

    private func safeSleep(ms: Int) async -> Bool {
        if Task.isCancelled { return false }
        do {
            try await Task.sleep(for: .milliseconds(ms))
            return !Task.isCancelled
        } catch {
            return false
        }
    }

    /// Runs preflight and the timed session, always cleaning up the server and saving the record.
    func run() async throws -> ProbeRecord {
        // Preflight safety checks (not timed)
        guard checkNormalServiceStopped() else {
            terminal.write("REFUSED: The normal TV service is still running. Unload it before starting the probe.\n")
            throw HomeError.serviceRunning
        }
        guard !checkUnfinishedAction() else {
            terminal.write("REFUSED: Another action is unfinished in the recovery journal. Resolve it first.\n")
            throw HomeError.unfinishedAction
        }
        let initial: ProbeReadingRecord
        do {
            initial = try await tv.readDetailed(elapsedMs: 0)
        } catch {
            terminal.write("REFUSED: Cannot reach the TV for the initial check.\n")
            throw HomeError.offline
        }
        guard initial.readingClass != "off", initial.readingClass != "otherInput" else {
            terminal.write("REFUSED: TV is \(initial.readingClass). Turn it on and switch to SmartCast with the TV remote first.\n")
            throw HomeError.tvOff
        }

        tv.setAutoReturnPaused(true)

        terminal.write("""
        ========================================================================
        Hafa TV · Real TV Probe Session\(rehearsal ? " (REHEARSAL — FAKE TV)" : "")
        ========================================================================
        Automatic return is PAUSED except during explicit Return checks.
        Limit: 10 s for exact recorded readback. Clock warns at 22:00 (no new steps).
        Recording file (mode 0600): \(recorder.fileURL.path)
        Initial TV reading: \(initial.readingClass)\(initial.recordedApp.map { " (\($0))" } ?? "") [fp:\(initial.shortFingerprint)]
        Recorded apps: \(record.recordedApps.isEmpty ? "(none)" : record.recordedApps.joined(separator: ", ")) (Spotify excluded)
        At any prompt: Enter = run, y/n = answer, r = repeat, s = skip, q = stop.
        Screen list: 1=Hafa TV, 2=Vizio Home, 3=the app, 4=Jellyfin, 5=something else.

        """)
        saveNow()

        // Start the 25-minute session clock right before Step 1
        sessionStart = sessionClock()

        defer {
            tv.setAutoReturnPaused(true)
            fillMissingStepsAsNotProven()
            record.finishedAt = Self.isoNow()
            record.stopReason = stopReason
            record.summary = buildSummary()
            if record.outcome == "inProgress" {
                record.outcome = resolveOutcome()
            }
            saveNow()
        }

        let stepEntries: [(id: String, run: () async -> Void)] = [
            ("step1", { await self.runStep1() }),
            ("step2", { await self.runStep2() }),
            ("step3", { await self.runStep3() }),
            ("step4", { await self.runStep4() }),
            ("step5", { await self.runStep5() }),
            ("step6", { await self.runStep6() }),
            ("stepG1", { await self.runStepG1() }),
            ("stepG2", { await self.runStepG2() }),
            ("step8", { await self.runStep8() }),
            ("step8b", { await self.runStep8b() }),
            ("step9", { await self.runStep9() }),
            ("step7", { await self.runStep7() })
        ]

        for entry in stepEntries {
            if Task.isCancelled || connectionLost || stopRequested { break }
            if elapsedSessionSeconds() >= timing.clockWarnSeconds {
                triggerImmediateStop(
                    reason: "clock22Min",
                    message: "22 minutes reached (\(formattedClock())). Starting no new steps; remaining steps count as not proven."
                )
                break
            }
            await entry.run()
            tv.setAutoReturnPaused(true)
            if server.isRunning { _ = await server.stop() }
            saveNow()
        }

        if server.isRunning { _ = await server.stop() }
        tv.setAutoReturnPaused(true)
        fillMissingStepsAsNotProven()
        record.finishedAt = Self.isoNow()
        record.stopReason = stopReason
        record.outcome = resolveOutcome()
        let summary = buildSummary()
        record.summary = summary
        saveNow()
        printSummary(summary)
        return record
    }

    private func resolveOutcome() -> String {
        if Task.isCancelled { return "cancelled" }
        if stopReason == "pairingRejected" { return "pairingRejected" }
        if stopReason == "homeReturnFailedTwice" { return "stoppedHomeReturnFailed" }
        if stopReason == "clock22Min" { return "stoppedAt22Min" }
        if connectionLost { return "connectionLost" }
        if stopRequested { return "stopped" }
        return "completed"
    }

    private func fillMissingStepsAsNotProven() {
        for def in Self.orderedStepDefs {
            if !record.steps.contains(where: { $0.id == def.id }) {
                record.steps.append(ProbeStepRecord(
                    stepCode: def.code, id: def.id, title: def.title,
                    status: "notProven", attempts: []
                ))
            }
        }
    }

    // MARK: - Prompt & Screen-Pairing Helpers

    private enum PreAction { case run, skip, stop }
    private enum PostAction { case answer(String), repeatStep, skip, stop }

    private func printStepHeader(code: String, title: String, minutes: String,
                                 personDoes: String, shouldSee: String, willSend: String) {
        terminal.write("""

        ------------------------------------------------------------------------
        Step \(code) [\(formattedClock())]: \(title) (\(minutes))
        ------------------------------------------------------------------------
        Ask the person at the TV:
          \(personDoes)
        What they should see:
          \(shouldSee)
        What this tool will send:
          \(willSend)

        """)
    }

    private func askBeforeStep() async -> PreAction {
        while !Task.isCancelled && !connectionLost && !stopRequested {
            guard let raw = await terminal.readLine(prompt: "Ready? [Enter = run, s = skip, q = stop]: ") else {
                stopRequested = true
                if stopReason == nil { stopReason = Task.isCancelled ? "cancelled" : "userStopped" }
                return .stop
            }
            switch raw.lowercased() {
            case "", "y", "yes", "r": return .run
            case "s", "skip": return .skip
            case "q", "quit", "stop":
                stopRequested = true
                stopReason = "userStopped"
                return .stop
            default:
                terminal.write("  Please press Enter to run, s to skip, or q to stop.\n")
            }
        }
        return .stop
    }

    private func askPersonSees(context: String = "What does the person see on the TV?") async -> String? {
        let prompt = "  \(context) [1=Hafa TV, 2=Vizio Home, 3=the app, 4=Jellyfin, 5=something else, q=stop]: "
        while !Task.isCancelled && !connectionLost && !stopRequested {
            guard let raw = await terminal.readLine(prompt: prompt) else {
                stopRequested = true
                if stopReason == nil { stopReason = Task.isCancelled ? "cancelled" : "userStopped" }
                return nil
            }
            switch raw.lowercased() {
            case "1", "hafa", "hafa tv", "launcher": return "Hafa TV"
            case "2", "home", "vizio", "vizio home": return "Vizio Home"
            case "3", "app", "the app": return "the app"
            case "4", "jellyfin": return "Jellyfin"
            case "5", "other", "something else": return "something else"
            case "q", "quit", "stop":
                stopRequested = true
                stopReason = "userStopped"
                return nil
            default:
                terminal.write("  Pick 1 (Hafa TV), 2 (Vizio Home), 3 (the app), 4 (Jellyfin), or 5 (something else).\n")
            }
        }
        return nil
    }

    private func askAfterStep(question: String, allowRepeat: Bool = true) async -> PostAction {
        let hint = allowRepeat ? "[y/n, r = repeat, s = skip, q = stop]" : "[y/n, s = skip, q = stop]"
        while !Task.isCancelled && !connectionLost && !stopRequested {
            guard let raw = await terminal.readLine(prompt: "\(question) \(hint): ") else {
                stopRequested = true
                if stopReason == nil { stopReason = Task.isCancelled ? "cancelled" : "userStopped" }
                return .stop
            }
            switch raw.lowercased() {
            case "y", "yes": return .answer("y")
            case "n", "no": return .answer("n")
            case "r" where allowRepeat, "repeat" where allowRepeat: return .repeatStep
            case "s", "skip": return .skip
            case "q", "quit", "stop":
                stopRequested = true
                stopReason = "userStopped"
                return .stop
            default:
                terminal.write("  Please enter y, n\(allowRepeat ? ", r" : ""), s, or q.\n")
            }
        }
        return .stop
    }

    private func upsertStep(_ step: ProbeStepRecord) {
        if let idx = record.steps.firstIndex(where: { $0.id == step.id }) {
            record.steps[idx] = step
        } else {
            record.steps.append(step)
        }
        saveNow()
    }

    private func observeWindow(seconds: Double) async -> (readings: [ProbeReadingRecord], interruptedReason: String?) {
        let start = monoNow()
        var readings: [ProbeReadingRecord] = []
        while monoNow() - start < seconds {
            if Task.isCancelled { return (readings, "cancelled") }
            let elapsed = uptimeMs(since: start)
            guard let reading = await safeRead(elapsedMs: elapsed) else {
                return (readings, "connectionLost")
            }
            appendReading(reading, to: &readings)
            if reading.readingClass == "off" {
                terminal.write("  [!] TV went off at \(elapsed) ms.\n")
                return (readings, "tvOff")
            }
            if reading.readingClass == "otherInput" {
                terminal.write("  [!] TV switched to another input at \(elapsed) ms.\n")
                return (readings, "otherInput")
            }
            if !(await safeSleep(ms: timing.observePollMs)) {
                return (readings, "cancelled")
            }
        }
        return (readings, nil)
    }

    private func watchAfterSend(
        start: TimeInterval,
        limitSeconds: Double? = nil,
        matchPredicate: (ProbeReadingRecord) -> Bool,
        liveRequired: Bool = false
    ) async -> (readings: [ProbeReadingRecord], matchMs: Int?, liveMs: Int?, interrupted: String?) {
        let limit = limitSeconds ?? timing.launchWatchSeconds
        var readings: [ProbeReadingRecord] = []
        var matchMs: Int?
        var liveMs: Int?
        while monoNow() - start < limit {
            if Task.isCancelled { return (readings, matchMs, liveMs, "cancelled") }
            let elapsed = uptimeMs(since: start)
            guard let reading = await safeRead(elapsedMs: elapsed) else {
                return (readings, matchMs, liveMs, "connectionLost")
            }
            appendReading(reading, to: &readings)
            if reading.readingClass == "off" {
                terminal.write("  [!] TV went off at \(elapsed) ms.\n")
                return (readings, matchMs, liveMs, "tvOff")
            }
            if reading.readingClass == "otherInput" {
                terminal.write("  [!] TV switched to another input at \(elapsed) ms.\n")
                return (readings, matchMs, liveMs, "otherInput")
            }
            if matchMs == nil && matchPredicate(reading) {
                matchMs = elapsed
                terminal.write("  Observed exact match at \(elapsed) ms [fp:\(reading.shortFingerprint)].\n")
            }
            if liveRequired, liveMs == nil, await tv.launcherLive() {
                liveMs = elapsed
                terminal.write("  Hafa TV signed session live at \(elapsed) ms.\n")
            }
            if matchMs != nil && (!liveRequired || liveMs != nil) {
                return (readings, matchMs, liveMs, nil)
            }
            if !(await safeSleep(ms: timing.pollIntervalMs)) {
                return (readings, matchMs, liveMs, "cancelled")
            }
        }
        return (readings, matchMs, liveMs, nil)
    }

    private func preSendCheck() async -> ProbeReadingRecord? {
        guard let reading = await safeRead(elapsedMs: 0) else { return nil }
        if reading.readingClass == "off" {
            terminal.write("  [!] TV is off. Nothing was sent.\n")
            return reading
        }
        if reading.readingClass == "otherInput" {
            terminal.write("  [!] TV is on another input. Nothing was sent.\n")
            return reading
        }
        return reading
    }

    /// Return flow per design-4c-session.md section 1 #1:
    /// 1) Send recorded Vizio Home (`openRecordedHome`) ONCE.
    /// 2) Wait up to 10 s for Vizio Home reading.
    /// 3) Optionally wait `pausedWaitSeconds` STILL PAUSED and verify nothing else happens.
    /// 4) End pause (`setAutoReturnPaused(false)`) so normal automatic return opens Hafa TV.
    /// 5) Re-pause once Hafa TV is live (or on timeout/failure). Enforces 2-failure stop rule.
    private func runReturnViaRecordedHome(
        pausedWaitSeconds: Double,
        readings: inout [ProbeReadingRecord]
    ) async -> (dispatch: ProbeDispatchOutcome, homeSeenMs: Int?, pausedClean: Bool?, liveMs: Int?, note: String?) {
        tv.setAutoReturnPaused(true)
        let sendStart = monoNow()
        let outcome: ProbeDispatchOutcome
        do {
            outcome = try await tv.launchRecordedHome()
        } catch {
            connectionLost = true
            if stopReason == nil { stopReason = "connectionLost" }
            return (.notSent("connectionLost"), nil, nil, nil, "connectionLost")
        }
        terminal.write("  Sent recorded Vizio Home: \(outcome.label)\(outcome.replyMs.map { " (\($0) ms)" } ?? "").\n")
        if case .pairingRejected = outcome {
            connectionLost = true
            triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing during Return.")
            return (outcome, nil, nil, nil, "pairingRejected")
        }
        guard case .acceptedByTV = outcome else {
            return (outcome, nil, nil, nil, outcome.label)
        }

        // Wait for Vizio Home within 10 s
        let homeWatch = await watchAfterSend(start: sendStart, limitSeconds: timing.launchWatchSeconds, matchPredicate: {
            $0.readingClass == "home" || $0.readingClass == "bootHome"
        })
        for r in homeWatch.readings { appendReading(r, to: &readings) }
        guard let homeSeenMs = homeWatch.matchMs else {
            recordHomeReturnResult(succeeded: false)
            return (outcome, nil, nil, nil, homeWatch.interrupted ?? "homeNotSeen")
        }

        // Optional 5 s wait while still paused (Step 4 checks that nothing else happens while paused)
        var pausedClean: Bool?
        if pausedWaitSeconds > 0 {
            terminal.write("  Vizio Home seen at \(homeSeenMs) ms. Waiting \(Int(pausedWaitSeconds.rounded())) s still paused to confirm nothing else happens…\n")
            let wait = await observeWindow(seconds: pausedWaitSeconds)
            for r in wait.readings { appendReading(r, to: &readings) }
            if let inter = wait.interruptedReason {
                return (outcome, homeSeenMs, false, nil, inter)
            }
            pausedClean = wait.readings.allSatisfy { $0.readingClass == "home" || $0.readingClass == "bootHome" }
            terminal.write("  Still on Vizio Home after paused wait: \(pausedClean == true ? "yes" : "NO").\n")
        }

        // End pause so normal automatic return opens Hafa TV
        terminal.write("  Ending pause so automatic return brings Hafa TV back…\n")
        let unpauseStart = monoNow()
        tv.setAutoReturnPaused(false)
        let returnWatch = await watchAfterSend(start: unpauseStart, limitSeconds: timing.launchWatchSeconds,
                                               matchPredicate: { $0.readingClass == "launcher" && $0.exactMatch },
                                               liveRequired: true)
        tv.setAutoReturnPaused(true)
        for r in returnWatch.readings { appendReading(r, to: &readings) }
        let succeeded = returnWatch.matchMs != nil && returnWatch.liveMs != nil
        recordHomeReturnResult(succeeded: succeeded)
        return (outcome, homeSeenMs, pausedClean, returnWatch.liveMs, returnWatch.interrupted)
    }

    /// Wait for the person to press Home on the TV remote, then end pause so normal automatic return opens Hafa TV.
    private func waitForPersonHomeAndAutoReturn(readings: inout [ProbeReadingRecord]) async -> Bool {
        terminal.write("  Ask the person to press Home on the TV remote now.\n")
        let start = monoNow()
        var sawHome = false
        while monoNow() - start < timing.homeReturnWaitSeconds {
            if Task.isCancelled || connectionLost || stopRequested { return false }
            guard let r = await safeRead(elapsedMs: uptimeMs(since: start)) else { return false }
            appendReading(r, to: &readings)
            if r.readingClass == "home" || r.readingClass == "bootHome" {
                sawHome = true
                terminal.write("  Vizio Home observed (\(r.readingClass)). Ending pause for automatic return…\n")
                break
            }
            if r.readingClass == "off" || r.readingClass == "otherInput" {
                terminal.write("  [!] TV changed to \(r.readingClass) while waiting for Home.\n")
                return false
            }
            if !(await safeSleep(ms: timing.pollIntervalMs)) { return false }
        }
        guard sawHome else {
            terminal.write("  [!] Did not observe Vizio Home within \(Int(timing.homeReturnWaitSeconds)) s.\n")
            recordHomeReturnResult(succeeded: false)
            return false
        }
        let unpauseStart = monoNow()
        tv.setAutoReturnPaused(false)
        let w = await watchAfterSend(start: unpauseStart, limitSeconds: timing.launchWatchSeconds,
                                     matchPredicate: { $0.readingClass == "launcher" && $0.exactMatch },
                                     liveRequired: true)
        tv.setAutoReturnPaused(true)
        for r in w.readings { appendReading(r, to: &readings) }
        let ok = w.matchMs != nil && w.liveMs != nil
        recordHomeReturnResult(succeeded: ok)
        return ok
    }

    private func recordHomeReturnResult(succeeded: Bool) {
        if succeeded {
            homeReturnFailures = 0
        } else {
            homeReturnFailures += 1
            if homeReturnFailures >= 2 {
                triggerImmediateStop(
                    reason: "homeReturnFailedTwice",
                    message: "Home failed to bring back Hafa TV in 2 tries. Stopping immediately per stop rule."
                )
            }
        }
    }

    /// Guide person back to Hafa TV after a failed step so the next step starts from a known-good screen.
    private func recoverToHafaTVAfterFailure(note: String) async {
        guard !Task.isCancelled && !connectionLost && !stopRequested else { return }
        terminal.write("  [Known-good start] \(note) Have the person press Home so the next step starts from Hafa TV.\n")
        var scratch: [ProbeReadingRecord] = []
        _ = await waitForPersonHomeAndAutoReturn(readings: &scratch)
    }

    // MARK: - Steps 1, 2, 3, 4, 5, 6, G1, G2, 8, 9, optional 7

    private func runStep1() async {
        var step = ProbeStepRecord(stepCode: "1", id: "step1", title: "Hafa TV steady reading", status: "inProgress", attempts: [])
        printStepHeader(
            code: "1", title: step.title, minutes: "1 min",
            personDoes: "Make sure Hafa TV is on screen (press Home if needed), then watch it for 20 seconds without touching the remote.",
            shouldSee: "Hafa TV stays on screen cleanly.",
            willSend: "Nothing if Hafa TV is already live (or automatic return once from Vizio Home)."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var actionSent: String?
            var dispatchLabel = "none"
            var replyMs: Int?
            var liveMs: Int?
            var readings: [ProbeReadingRecord] = []
            var note: String?

            if !(await tv.launcherLive()) {
                guard let pre = await preSendCheck() else {
                    step.status = "connectionLost"; upsertStep(step); return
                }
                appendReading(pre, to: &readings)
                if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                    note = pre.readingClass
                } else {
                    actionSent = "launcher"
                    let sendStart = monoNow()
                    do {
                        let outcome = try await tv.launchLauncher()
                        dispatchLabel = outcome.label
                        replyMs = outcome.replyMs
                        if case .acceptedByTV = outcome {
                            let w = await watchAfterSend(start: sendStart,
                                                         matchPredicate: { $0.readingClass == "launcher" && $0.exactMatch },
                                                         liveRequired: true)
                            for r in w.readings { appendReading(r, to: &readings) }
                            liveMs = w.liveMs
                            if let inter = w.interrupted { note = inter }
                        } else if case .pairingRejected = outcome {
                            connectionLost = true
                            triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing.")
                            note = "pairingRejected"
                        }
                    } catch {
                        connectionLost = true; note = "connectionLost"
                    }
                }
            }

            if !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                terminal.write("  Observing Hafa TV for \(Int(timing.step1ObserveSeconds.rounded())) s…\n")
                let obs = await observeWindow(seconds: timing.step1ObserveSeconds)
                for r in obs.readings { appendReading(r, to: &readings) }
                if let inter = obs.interruptedReason { note = inter }
            }

            let steady = !readings.isEmpty && readings.allSatisfy { $0.readingClass == "launcher" && $0.exactMatch } &&
                Set(readings.map(\.shortFingerprint)).count == 1
            terminal.write("  Observed \(readings.count) distinct reading(s); exact & steady: \(steady ? "yes" : "NO").\n")

            var attempt = ProbeAttemptRecord(
                attempt: attemptNo, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: actionSent, dispatchResult: dispatchLabel, replyMs: replyMs,
                matchMs: nil, homeSeenMs: nil, liveMs: liveMs, exactMatch: steady,
                pausedWaitClean: nil, readings: readings, screenObservations: nil,
                personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let sees = await askPersonSees() else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did Hafa TV stay on screen cleanly for the full 20 seconds?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step); return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    private func runStep2() async {
        var step = ProbeStepRecord(stepCode: "2", id: "step2",
                                   title: "Open Jellyfin with OK (load, menu, 30 s play)",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "2", title: step.title, minutes: "2 min",
            personDoes: "On Hafa TV, press OK on Jellyfin. We will note the reading while it loads, in its menu, and during 30 s of play.",
            shouldSee: "Jellyfin loads, shows its menu, and plays a video for 30 seconds.",
            willSend: "Nothing (person uses the TV remote; tool observes readings per screen)."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var screenObs: [ProbeScreenObservation] = []
            var note: String?

            // 2a: Loading screen
            terminal.write("  Have the person press OK on Jellyfin.\n")
            guard await terminal.readLine(prompt: "  Press Enter while Jellyfin is loading (or when it starts opening): ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
            if let rLoad = await safeRead(elapsedMs: 0) {
                var r = rLoad
                if let sees = await askPersonSees(context: "While loading, what does the person see?") {
                    r.personSees = sees
                    appendReading(r, to: &readings)
                    screenObs.append(ProbeScreenObservation(phase: "loading", personSees: sees, reading: r))
                } else {
                    step.status = "aborted"; upsertStep(step); return
                }
            }
            if connectionLost || Task.isCancelled || stopRequested {
                step.status = connectionLost ? "connectionLost" : "aborted"; upsertStep(step); return
            }

            // 2b: Menu screen
            guard await terminal.readLine(prompt: "  Press Enter once Jellyfin's menu is on screen: ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
            if let rMenu = await safeRead(elapsedMs: 0) {
                var r = rMenu
                if let sees = await askPersonSees(context: "In Jellyfin's menu, what does the person see?") {
                    r.personSees = sees
                    appendReading(r, to: &readings)
                    screenObs.append(ProbeScreenObservation(phase: "menu", personSees: sees, reading: r))
                } else {
                    step.status = "aborted"; upsertStep(step); return
                }
            }
            if connectionLost || Task.isCancelled || stopRequested {
                step.status = connectionLost ? "connectionLost" : "aborted"; upsertStep(step); return
            }

            // 2c: 30 s of playback
            guard await terminal.readLine(prompt: "  Have the person play a video in Jellyfin, then press Enter: ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
            terminal.write("  Observing TV readings during \(Int(timing.step2ObserveSeconds.rounded())) s of playback…\n")
            let obs = await observeWindow(seconds: timing.step2ObserveSeconds)
            for r in obs.readings { appendReading(r, to: &readings) }
            if let inter = obs.interruptedReason { note = inter }

            var attempt = ProbeAttemptRecord(
                attempt: attemptNo, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                liveMs: nil, exactMatch: readings.last?.readingClass == "jellyfin",
                pausedWaitClean: nil, readings: readings, screenObservations: screenObs,
                personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let playSees = await askPersonSees(context: "During playback, what did the person see?") else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = playSees
            attachPersonSees(playSees, to: &attempt.readings)
            attempt.screenObservations?.append(ProbeScreenObservation(phase: "playing", personSees: playSees, reading: attempt.readings.last))
            switch await askAfterStep(question: "Did Jellyfin open from Hafa TV and play video for 30 s?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step); return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    private func runStep3() async {
        var step = ProbeStepRecord(stepCode: "3", id: "step3", title: "Launch YouTube while Jellyfin plays (J5)", status: "inProgress", attempts: [])
        printStepHeader(
            code: "3", title: step.title, minutes: "1 min",
            personDoes: "Keep Jellyfin playing and watch the TV without touching the remote.",
            shouldSee: "YouTube opens over Jellyfin within 10 seconds.",
            willSend: "Recorded YouTube launch command, ONCE (10 s limit)."
        )
        guard tv.recordedApps.contains(.youtube) else {
            terminal.write("  YouTube is not recorded in Apps.json. Counting Step 3 as not proven.\n")
            step.status = "notProven"; upsertStep(step); return
        }
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            var attempt = await runSingleNativeLaunch(app: .youtube, attemptNo: attemptNo, subLabel: nil)
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let sees = await askPersonSees() else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            let canRepeat = attemptNo < 2
            switch await askAfterStep(question: "Did YouTube open over Jellyfin within 10 s?", allowRepeat: canRepeat) {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step)
                if yn != "y" || attempt.exactMatch != true {
                    terminal.write("  [Known-good start] Step 3 failed. Have the person open YouTube with the TV remote so Step 4 has a good start.\n")
                }
                return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    private func runStep4() async {
        var step = ProbeStepRecord(stepCode: "4", id: "step4",
                                   title: "YouTube 60 s play, then Return via Vizio Home",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "4", title: step.title, minutes: "2.5 min",
            personDoes: "Play any YouTube video for 60 seconds, then watch Return go to Vizio Home and bring Hafa TV back.",
            shouldSee: "Video plays 60 s; Vizio Home appears, then Hafa TV opens automatically.",
            willSend: "Recorded Vizio Home ONCE, then when it shows end pause so automatic return opens Hafa TV."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            guard await terminal.readLine(prompt: "  Press Enter once a YouTube video is playing: ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
            terminal.write("  Observing YouTube reading for \(Int(timing.step4ObserveSeconds.rounded())) s…\n")
            let obs = await observeWindow(seconds: timing.step4ObserveSeconds)
            var readings = obs.readings
            var screenObs: [ProbeScreenObservation] = []
            let fpCount = Set(obs.readings.map(\.shortFingerprint)).count
            let slotCount = Set(obs.readings.map(\.slotShortFingerprint)).count
            terminal.write("  YouTube playback distinct full fingerprints: \(fpCount), slot fingerprints: \(slotCount) (recorded only; loosens nothing).\n")

            if connectionLost || Task.isCancelled || stopRequested {
                let attempt = ProbeAttemptRecord(
                    attempt: attemptNo, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: obs.interruptedReason
                )
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let playSees = await askPersonSees(context: "After 60 s of playback, what does the person see?") else {
                step.status = "aborted"; upsertStep(step); return
            }
            attachPersonSees(playSees, to: &readings)
            screenObs.append(ProbeScreenObservation(phase: "youtube60s", personSees: playSees, reading: readings.last))

            var dispatchLabel = "none"
            var replyMs: Int?
            var homeSeenMs: Int?
            var pausedClean: Bool?
            var liveMs: Int?
            var note = obs.interruptedReason
            var sentHome = false

            if note == nil {
                guard let pre = await preSendCheck() else {
                    step.status = "connectionLost"; upsertStep(step); return
                }
                if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                    dispatchLabel = "notSent(\(pre.readingClass))"
                    note = pre.readingClass
                } else {
                    sentHome = true
                    let ret = await runReturnViaRecordedHome(pausedWaitSeconds: 0, readings: &readings)
                    dispatchLabel = ret.dispatch.label
                    replyMs = ret.dispatch.replyMs
                    homeSeenMs = ret.homeSeenMs
                    pausedClean = ret.pausedClean
                    liveMs = ret.liveMs
                    if let n = ret.note { note = n }
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: attemptNo, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentHome ? "home" : nil, dispatchResult: dispatchLabel, replyMs: replyMs,
                matchMs: liveMs, homeSeenMs: homeSeenMs, liveMs: liveMs,
                exactMatch: homeSeenMs != nil && liveMs != nil,
                pausedWaitClean: pausedClean, readings: readings, screenObservations: screenObs,
                personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: liveMs != nil, readingOnTestPage: nil, serverMetrics: nil, note: note
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let endSees = await askPersonSees(context: "After Return finished, what does the person see?") else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = endSees
            attachPersonSees(endSees, to: &attempt.readings)
            attempt.screenObservations?.append(ProbeScreenObservation(phase: "afterReturn", personSees: endSees, reading: attempt.readings.last))

            switch await askAfterStep(question: "Did Return go to Vizio Home and bring Hafa TV back cleanly?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step)
                if yn != "y" || attempt.exactMatch != true {
                    await recoverToHafaTVAfterFailure(note: "Step 4 Return did not pass.")
                }
                return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    private func runStep5() async {
        var step = ProbeStepRecord(stepCode: "5", id: "step5",
                                   title: "Launch Disney+, Hulu, Peacock, Netflix in turn",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "5", title: step.title, minutes: "4 min",
            personDoes: "Watch Disney+, Hulu, Peacock, and Netflix open one at a time. (Spotify is never launched.) If an app fails, press Home so the next test starts from Hafa TV.",
            shouldSee: "Each app opens within 10 seconds with its exact recorded reading.",
            willSend: "Each recorded app's launch command ONCE per app (10 s limit, 1 repeat allowed)."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        for app in Self.step5Apps {
            if Task.isCancelled || connectionLost || stopRequested { break }
            guard tv.recordedApps.contains(app) else {
                terminal.write("  [\(app.rawValue)] Not recorded in Apps.json — stays off phones.\n")
                step.attempts.append(ProbeAttemptRecord(
                    attempt: 1, subLabel: app.rawValue, startedAt: Self.isoNow(), finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: [],
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "notRecorded"
                ))
                upsertStep(step)
                continue
            }

            terminal.write("\n  --- Step 5 · \(app.rawValue) ---\n")
            switch await askBeforeStep() {
            case .skip:
                step.attempts.append(ProbeAttemptRecord(
                    attempt: 1, subLabel: app.rawValue, startedAt: Self.isoNow(), finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: nil, pausedWaitClean: nil, readings: [],
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "notProven"
                ))
                upsertStep(step)
                continue
            case .stop:
                step.status = "aborted"; upsertStep(step); return
            case .run: break
            }

            var subAttempt = 0
            while !Task.isCancelled && !connectionLost && !stopRequested {
                subAttempt += 1
                var attempt = await runSingleNativeLaunch(app: app, attemptNo: subAttempt, subLabel: app.rawValue)
                if connectionLost || Task.isCancelled || stopRequested {
                    step.attempts.append(attempt)
                    step.status = connectionLost ? "connectionLost" : "aborted"
                    upsertStep(step); return
                }
                guard let sees = await askPersonSees() else {
                    step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
                }
                attempt.personSees = sees
                attachPersonSees(sees, to: &attempt.readings)
                let canRepeat = subAttempt < 2
                switch await askAfterStep(question: "Did \(app.rawValue) open cleanly within 10 s?", allowRepeat: canRepeat) {
                case .answer(let yn):
                    attempt.personAnswer = yn
                    step.attempts.append(attempt)
                    upsertStep(step)
                    let passed = yn == "y" && attempt.exactMatch == true && (attempt.matchMs ?? 999_999) <= 10_000
                    if passed {
                        lastOpenedStep5App = app
                    } else {
                        await recoverToHafaTVAfterFailure(note: "\(app.rawValue) did not pass.")
                    }
                case .repeatStep:
                    step.attempts.append(attempt); upsertStep(step)
                    await recoverToHafaTVAfterFailure(note: "Preparing repeat for \(app.rawValue).")
                    continue
                case .skip:
                    attempt.note = "notProven"; step.attempts.append(attempt); upsertStep(step)
                case .stop:
                    step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
                }
                break
            }
        }

        step.status = Task.isCancelled ? "aborted" : connectionLost ? "connectionLost" : stopRequested ? "aborted" : "completed"
        upsertStep(step)
    }

    private func runSingleNativeLaunch(app: NativeApp, attemptNo: Int, subLabel: String?) async -> ProbeAttemptRecord {
        let started = Self.isoNow()
        var readings: [ProbeReadingRecord] = []
        guard let pre = await preSendCheck() else {
            return ProbeAttemptRecord(
                attempt: attemptNo, subLabel: subLabel, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: [],
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
            )
        }
        appendReading(pre, to: &readings)
        if pre.readingClass == "off" || pre.readingClass == "otherInput" {
            return ProbeAttemptRecord(
                attempt: attemptNo, subLabel: subLabel, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: nil, dispatchResult: "notSent(\(pre.readingClass))", replyMs: nil, matchMs: nil,
                homeSeenMs: nil, liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: pre.readingClass
            )
        }

        // Exactly ONE send per attempt
        let sendStart = monoNow()
        let outcome: ProbeDispatchOutcome
        do {
            outcome = try await tv.launchNative(app)
        } catch {
            connectionLost = true
            if stopReason == nil { stopReason = "connectionLost" }
            terminal.write("  [!] TV connection lost while sending \(app.rawValue). Never retried.\n")
            return ProbeAttemptRecord(
                attempt: attemptNo, subLabel: subLabel, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: app.rawValue, dispatchResult: "connectionLost", replyMs: nil, matchMs: nil,
                homeSeenMs: nil, liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
            )
        }
        terminal.write("  Sent \(app.rawValue): \(outcome.label)\(outcome.replyMs.map { " (\($0) ms)" } ?? "").\n")
        if case .pairingRejected = outcome {
            connectionLost = true
            triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing.")
            return ProbeAttemptRecord(
                attempt: attemptNo, subLabel: subLabel, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: app.rawValue, dispatchResult: outcome.label, replyMs: nil, matchMs: nil,
                homeSeenMs: nil, liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "pairingRejected"
            )
        }
        guard case .acceptedByTV = outcome else {
            return ProbeAttemptRecord(
                attempt: attemptNo, subLabel: subLabel, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: app.rawValue, dispatchResult: outcome.label, replyMs: outcome.replyMs, matchMs: nil,
                homeSeenMs: nil, liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: outcome.label
            )
        }

        let watch = await watchAfterSend(start: sendStart, limitSeconds: timing.launchWatchSeconds, matchPredicate: {
            $0.readingClass == "recordedApp" && $0.recordedApp == app.rawValue && $0.exactMatch
        })
        for r in watch.readings { appendReading(r, to: &readings) }
        if watch.matchMs == nil {
            terminal.write("  No exact readback for \(app.rawValue) within 10 s.\n")
        }
        return ProbeAttemptRecord(
            attempt: attemptNo, subLabel: subLabel, startedAt: started, finishedAt: Self.isoNow(),
            actionSent: app.rawValue, dispatchResult: outcome.label, replyMs: outcome.replyMs,
            matchMs: watch.matchMs, homeSeenMs: nil, liveMs: nil, exactMatch: watch.matchMs != nil,
            pausedWaitClean: nil, readings: readings, screenObservations: nil, personSees: nil,
            personAnswer: nil, chamorroTextAnswer: nil, homeBroughtHafaTVBack: nil,
            readingOnTestPage: nil, serverMetrics: nil, note: watch.interrupted
        )
    }

    private func runStep6() async {
        let needsRemoteYouTube = lastOpenedStep5App == nil
        let appLabel = lastOpenedStep5App?.rawValue ?? "YouTube (opened with the TV remote)"
        var step = ProbeStepRecord(stepCode: "6", id: "step6",
                                   title: "Return from \(appLabel) + arrow on Hafa TV",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "6", title: step.title, minutes: "1.5 min",
            personDoes: needsRemoteYouTube
                ? "No app opened in Step 5. First open YouTube with the TV remote, then watch Return bring Hafa TV back and press the Right arrow."
                : "Leave \(appLabel) on screen. When Hafa TV comes back, press the Right arrow on the TV remote.",
            shouldSee: "Vizio Home opens, then Hafa TV returns automatically, and pressing Right moves the highlight.",
            willSend: "Recorded Vizio Home ONCE, then end pause so automatic return opens Hafa TV."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        if needsRemoteYouTube {
            guard await terminal.readLine(prompt: "  No app in Step 5 opened. Have the person open YouTube with the TV remote first, then press Enter: ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            guard let pre = await preSendCheck() else {
                step.status = "connectionLost"; upsertStep(step); return
            }
            appendReading(pre, to: &readings)
            var dispatchLabel = "none"
            var replyMs: Int?
            var homeSeenMs: Int?
            var liveMs: Int?
            var note: String?
            var sentHome = false

            if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                dispatchLabel = "notSent(\(pre.readingClass))"
                note = pre.readingClass
            } else {
                sentHome = true
                let ret = await runReturnViaRecordedHome(pausedWaitSeconds: 0, readings: &readings)
                dispatchLabel = ret.dispatch.label
                replyMs = ret.dispatch.replyMs
                homeSeenMs = ret.homeSeenMs
                liveMs = ret.liveMs
                note = ret.note
            }

            var attempt = ProbeAttemptRecord(
                attempt: attemptNo, subLabel: lastOpenedStep5App?.rawValue ?? "YouTube(remote)", startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentHome ? "home" : nil, dispatchResult: dispatchLabel, replyMs: replyMs,
                matchMs: liveMs, homeSeenMs: homeSeenMs, liveMs: liveMs,
                exactMatch: homeSeenMs != nil && liveMs != nil, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: liveMs != nil, readingOnTestPage: nil, serverMetrics: nil, note: note
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let sees = await askPersonSees() else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did Hafa TV return cleanly and did pressing an arrow move the highlight?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step)
                if yn != "y" || attempt.exactMatch != true {
                    await recoverToHafaTVAfterFailure(note: "Step 6 Return did not pass.")
                }
                return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    private func runStepG1() async {
        var step = ProbeStepRecord(stepCode: "G1", id: "stepG1",
                                   title: "Test page via Hafa TV handoff (keys, text, SSE & 100 ms fetch, Home return)",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "G1", title: step.title, minutes: "3.5 min",
            personDoes: "1) Watch Hafa TV move to the test page.\n  2) Check `å ñ ǻ '` and press Left, Right, Up, Down, OK, Back.\n  3) Open the one-time phone link and scribble (SSE, then 100 ms fetch).\n  4) Press Home on the TV remote when asked.",
            shouldSee: "Test page loads with `å ñ ǻ '` and SVG, keys appear, phone lines draw live in both modes, and Home brings Hafa TV back.",
            willSend: "One signed heartbeat handoff (`location.replace`) to the throwaway test page; after Home, ends pause for automatic return."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var note: String?
            var handoffSent = false
            var readingOnTestPage: ProbeReadingRecord?
            var metrics = ProbeServerMetrics()
            var chamorroAnswer: String?
            var homeBack: Bool?

            guard let pre = await preSendCheck() else {
                step.status = "connectionLost"; upsertStep(step); return
            }
            appendReading(pre, to: &readings)
            if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                note = pre.readingClass
            } else {
                let startInfo: ProbeServerStartInfo
                do {
                    startInfo = try await server.start(mode: .handoff)
                } catch {
                    terminal.write("  [!] Failed to start throwaway HTTPS probe server.\n")
                    note = "serverStartFailed"
                    step.attempts.append(ProbeAttemptRecord(
                        attempt: attemptNo, subLabel: "handoff", startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note
                    ))
                    step.status = "completed"; upsertStep(step); return
                }

                do {
                    handoffSent = try await tv.triggerProbeHandoff()
                } catch {
                    connectionLost = true; note = "connectionLost"
                }

                if handoffSent && !connectionLost && !Task.isCancelled {
                    terminal.write("  Hafa TV handoff sent (location.replace -> \(startInfo.tvUrl)).\n")
                    if let phoneUrl = startInfo.phoneUrl {
                        terminal.write("  ONE-TIME PHONE LINK (open on one phone): \(phoneUrl)\n")
                    }
                    if let onReady = onRehearsalServerReady {
                        await onReady(.handoff, startInfo)
                    }
                    let waitStart = monoNow()
                    while monoNow() - waitStart < timing.handoffWaitSeconds {
                        if Task.isCancelled || connectionLost || stopRequested { break }
                        if let r = await safeRead(elapsedMs: uptimeMs(since: waitStart)) {
                            appendReading(r, to: &readings)
                            readingOnTestPage = r
                            if r.readingClass == "off" || r.readingClass == "otherInput" {
                                note = r.readingClass; break
                            }
                        } else { break }
                        metrics = await server.snapshot()
                        if metrics.tvLoaded { break }
                        if !(await safeSleep(ms: timing.pollIntervalMs)) { break }
                    }

                    if !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                        metrics = await server.snapshot()
                        terminal.write("  TV page loaded: \(metrics.tvLoaded ? "yes" : "no"), UA: \(metrics.userAgent ?? "(none)")\n")
                        terminal.write("  Capabilities: ES=\(metrics.capabilities.eventSource) SSE=\(metrics.capabilities.sseConnected) Canvas=\(metrics.capabilities.canvas) SVG=\(metrics.capabilities.svg) fetch=\(metrics.capabilities.fetch) rAF=\(metrics.capabilities.requestAnimationFrame)\n")
                        if let r = readingOnTestPage {
                            terminal.write("  TV reading on test page (after location.replace): class=\(r.readingClass) exact=\(r.exactMatch) [fp:\(r.shortFingerprint)]\n")
                        }
                        guard let glyphAns = await terminal.readLine(prompt: "  Do `å ñ ǻ '` draw properly on the TV? [y/n]: ") else {
                            stopRequested = true; _ = await server.stop()
                            step.status = "aborted"; upsertStep(step); return
                        }
                        chamorroAnswer = glyphAns.lowercased().hasPrefix("y") ? "y" : "n"
                        guard await terminal.readLine(prompt: "  Press Enter when done scribbling in Phase 1 (SSE) to switch to 100 ms fetch: ") != nil else {
                            stopRequested = true; _ = await server.stop()
                            step.status = "aborted"; upsertStep(step); return
                        }
                        try? await server.switchToPoll()
                        terminal.write("  Switched to Phase 2 (100 ms fetch). Have the person scribble again on the phone.\n")
                        if let onPoll = onRehearsalPollReady {
                            await onPoll(startInfo)
                        }
                        guard await terminal.readLine(prompt: "  Press Enter when done scribbling in Phase 2 (100 ms fetch): ") != nil else {
                            stopRequested = true; _ = await server.stop()
                            step.status = "aborted"; upsertStep(step); return
                        }
                    }
                } else if !connectionLost && !Task.isCancelled {
                    terminal.write("  [!] Hafa TV did not pick up the handoff.\n")
                    note = "handoffNotTaken"
                }

                metrics = await server.stop()
                terminal.write("  Throwaway HTTPS server stopped.\n")
                terminal.write("  Keys received: \(metrics.remoteKeys.isEmpty ? "(none)" : metrics.remoteKeys.joined(separator: ", "))\n")
                terminal.write("  SSE: sent=\(metrics.sse.batchesSent) drawn=\(metrics.sse.batchesDrawn) missing=\(metrics.sse.missingPieces) medianDelay=\(Self.fmtMs(metrics.sse.medianDelayMs)) slowFrames(>34ms)=\(metrics.sse.slowFramesOver34ms)/\(metrics.sse.frames)\n")
                terminal.write("  100ms fetch: sent=\(metrics.fetchLoop.batchesSent) drawn=\(metrics.fetchLoop.batchesDrawn) missing=\(metrics.fetchLoop.missingPieces) medianDelay=\(Self.fmtMs(metrics.fetchLoop.medianDelayMs)) slowFrames(>34ms)=\(metrics.fetchLoop.slowFramesOver34ms)/\(metrics.fetchLoop.frames)\n")

                if handoffSent && !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                    homeBack = await waitForPersonHomeAndAutoReturn(readings: &readings)
                    terminal.write("  Home brought Hafa TV back: \(homeBack == true ? "yes" : "NO").\n")
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: attemptNo, subLabel: "handoff", startedAt: started, finishedAt: Self.isoNow(),
                actionSent: handoffSent ? "probeHandoff" : nil,
                dispatchResult: handoffSent ? "acceptedByTV" : "notSent",
                replyMs: nil, matchMs: nil, homeSeenMs: nil, liveMs: nil,
                exactMatch: metrics.tvLoaded && homeBack == true, pausedWaitClean: nil,
                readings: readings, screenObservations: nil, personSees: nil, personAnswer: nil,
                chamorroTextAnswer: chamorroAnswer, homeBroughtHafaTVBack: homeBack,
                readingOnTestPage: readingOnTestPage, serverMetrics: metrics, note: note
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let sees = await askPersonSees(context: "After Home return, what does the person see?") else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did lines appear live on the TV in both modes and did Home bring Hafa TV back?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step); return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    private func runStepG2() async {
        var step = ProbeStepRecord(stepCode: "G2", id: "stepG2",
                                   title: "Test page via direct launch from Vizio Home + Home return",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "G2", title: step.title, minutes: "1 min",
            personDoes: "Press Home on the TV remote so Vizio Home is showing, watch the test page open directly, then press Home again.",
            shouldSee: "The test page opens directly from Vizio Home, and Home brings Hafa TV back.",
            willSend: "Direct test page launch URL from Vizio Home ONCE (10 s limit), then after Home ends pause for automatic return."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var note: String?
            var dispatchLabel = "none"
            var replyMs: Int?
            var matchMs: Int?
            var readingOnTestPage: ProbeReadingRecord?
            var metrics = ProbeServerMetrics()
            var homeBack: Bool?

            guard await terminal.readLine(prompt: "  Have the person press Home so Vizio Home is showing, then press Enter: ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
            guard let pre = await preSendCheck() else {
                step.status = "connectionLost"; upsertStep(step); return
            }
            appendReading(pre, to: &readings)
            if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                dispatchLabel = "notSent(\(pre.readingClass))"
                note = pre.readingClass
            } else {
                let startInfo: ProbeServerStartInfo
                do {
                    startInfo = try await server.start(mode: .launch)
                } catch {
                    terminal.write("  [!] Failed to start throwaway HTTPS probe server.\n")
                    note = "serverStartFailed"
                    step.attempts.append(ProbeAttemptRecord(
                        attempt: attemptNo, subLabel: "launch", startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note
                    ))
                    step.status = "completed"; upsertStep(step); return
                }

                let sendStart = monoNow()
                do {
                    let outcome = try await tv.launchProbePageDirect()
                    dispatchLabel = outcome.label
                    replyMs = outcome.replyMs
                    terminal.write("  Sent test page launch (\(startInfo.tvUrl)): \(outcome.label)\(replyMs.map { " (\($0) ms)" } ?? "").\n")
                    if case .acceptedByTV = outcome {
                        if let onReady = onRehearsalServerReady {
                            await onReady(.launch, startInfo)
                        }
                        let watch = await watchAfterSend(start: sendStart, limitSeconds: timing.launchWatchSeconds, matchPredicate: {
                            $0.readingClass == "testPage" && $0.exactMatch
                        })
                        for r in watch.readings { appendReading(r, to: &readings) }
                        matchMs = watch.matchMs
                        readingOnTestPage = watch.readings.last
                        note = watch.interrupted
                        metrics = await server.snapshot()
                        terminal.write("  Test page loaded: \(metrics.tvLoaded ? "yes" : "no"); TV reading: \(readingOnTestPage?.readingClass ?? "none") exact=\(readingOnTestPage?.exactMatch ?? false).\n")
                    } else if case .pairingRejected = outcome {
                        connectionLost = true
                        triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing.")
                        note = "pairingRejected"
                    }
                } catch {
                    connectionLost = true; note = "connectionLost"
                }

                metrics = await server.stop()
                terminal.write("  Throwaway HTTPS server stopped.\n")

                if !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                    homeBack = await waitForPersonHomeAndAutoReturn(readings: &readings)
                    terminal.write("  Home brought Hafa TV back: \(homeBack == true ? "yes" : "NO").\n")
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: attemptNo, subLabel: "launch", startedAt: started, finishedAt: Self.isoNow(),
                actionSent: pre.readingClass == "off" || pre.readingClass == "otherInput" ? nil : "testPage",
                dispatchResult: dispatchLabel, replyMs: replyMs, matchMs: matchMs, homeSeenMs: nil,
                liveMs: nil, exactMatch: matchMs != nil && metrics.tvLoaded, pausedWaitClean: nil,
                readings: readings, screenObservations: nil, personSees: nil, personAnswer: nil,
                chamorroTextAnswer: nil, homeBroughtHafaTVBack: homeBack,
                readingOnTestPage: readingOnTestPage, serverMetrics: metrics, note: note
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let sees = await askPersonSees(context: "After Home return, what does the person see?") else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did the test page open from Vizio Home and did Home bring Hafa TV back?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step); return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    /// Design 4c-session Step 8: Open Jellyfin with OK, play, then Return via Vizio Home as in Step 4.
    private func runStep8() async {
        var step = ProbeStepRecord(stepCode: "8", id: "step8",
                                   title: "Open Jellyfin with OK, play, then Return via Vizio Home",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "8", title: step.title, minutes: "2 min",
            personDoes: "On Hafa TV, open Jellyfin with OK and start playing something, then watch Return bring Hafa TV back.",
            shouldSee: "Jellyfin plays, then Vizio Home opens and automatic return brings Hafa TV back.",
            willSend: "Recorded Vizio Home ONCE, then end pause so automatic return opens Hafa TV."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []

            guard await terminal.readLine(prompt: "  Have the person press OK on Jellyfin and start playing, then press Enter: ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
            guard let pre = await preSendCheck() else {
                step.status = "connectionLost"; upsertStep(step); return
            }
            appendReading(pre, to: &readings)
            var dispatchLabel = "none"
            var replyMs: Int?
            var homeSeenMs: Int?
            var liveMs: Int?
            var note: String?
            var sentHome = false

            if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                dispatchLabel = "notSent(\(pre.readingClass))"
                note = pre.readingClass
            } else {
                sentHome = true
                let ret = await runReturnViaRecordedHome(pausedWaitSeconds: 0, readings: &readings)
                dispatchLabel = ret.dispatch.label
                replyMs = ret.dispatch.replyMs
                homeSeenMs = ret.homeSeenMs
                liveMs = ret.liveMs
                note = ret.note
            }

            var attempt = ProbeAttemptRecord(
                attempt: attemptNo, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentHome ? "home" : nil, dispatchResult: dispatchLabel, replyMs: replyMs,
                matchMs: liveMs, homeSeenMs: homeSeenMs, liveMs: liveMs,
                exactMatch: homeSeenMs != nil && liveMs != nil, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: liveMs != nil, readingOnTestPage: nil, serverMetrics: nil, note: note
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let sees = await askPersonSees() else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did Return bring Hafa TV back from Jellyfin cleanly?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step)
                if yn != "y" || attempt.exactMatch != true {
                    await recoverToHafaTVAfterFailure(note: "Step 8 Return from Jellyfin did not pass.")
                }
                return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    /// Step 8b (design-4c-session.md): from Hafa TV, open Jellyfin with OK and send YouTube at once.
    /// Watch for 15 s: YouTube must stay; if Jellyfin comes back over it, record after how long.
    private func runStep8b() async {
        var step = ProbeStepRecord(stepCode: "8b", id: "step8b",
                                   title: "From Hafa TV, open Jellyfin with OK, send YouTube at once, watch 15 s",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "8b", title: step.title, minutes: "1 min",
            personDoes: "From Hafa TV, press OK on Jellyfin and immediately tell the operator; watch YouTube for 15 seconds without touching the remote.",
            shouldSee: "YouTube opens and stays on screen for the full 15 seconds without Jellyfin coming back over it.",
            willSend: "Recorded YouTube launch command ONCE immediately after OK, then observe for 15 s."
        )
        guard tv.recordedApps.contains(.youtube) else {
            terminal.write("  YouTube is not recorded in Apps.json. Counting Step 8b as not proven.\n")
            step.status = "notProven"; upsertStep(step); return
        }
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            guard await terminal.readLine(prompt: "  Have the person press OK on Jellyfin, then press Enter AT ONCE to send YouTube: ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
            var attempt = await runSingleNativeLaunch(app: .youtube, attemptNo: attemptNo, subLabel: "raceYouTube")
            if !connectionLost && !Task.isCancelled && !stopRequested && attempt.exactMatch == true {
                terminal.write("  YouTube opened. Observing for \(Int(timing.step8bHoldSeconds.rounded())) s to confirm Jellyfin does not come back over it…\n")
                let hold = await observeWindow(seconds: timing.step8bHoldSeconds)
                for r in hold.readings { appendReading(r, to: &attempt.readings) }
                if let inter = hold.interruptedReason { attempt.note = inter }
                let lostAt = hold.readings.first(where: {
                    $0.readingClass != "recordedApp" || $0.recordedApp != NativeApp.youtube.rawValue
                })
                let held = !hold.readings.isEmpty && lostAt == nil
                attempt.exactMatch = held
                if let lostAt {
                    attempt.note = "lostYouTubeAt_\(lostAt.elapsedMs)ms_\(lostAt.readingClass)"
                    terminal.write("  [!] YouTube left screen at \(lostAt.elapsedMs) ms (now \(lostAt.readingClass)). Note: the 13 s hold must be longer.\n")
                } else {
                    terminal.write("  YouTube held for \(Int(timing.step8bHoldSeconds.rounded())) s without Jellyfin coming back: \(held ? "yes" : "NO").\n")
                }
            }
            attempt.finishedAt = Self.isoNow()
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let sees = await askPersonSees(context: "After 15 s, what does the person see?") else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did YouTube open and stay on screen for the full 15 seconds?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step); return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
                await recoverToHafaTVAfterFailure(note: "Preparing repeat for Step 8b.")
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    /// Design 4c-session Step 9: Power TV off, wait 10 s, turn TV on; YouTube sent ONCE at first power-on reading.
    private func runStep9() async {
        var step = ProbeStepRecord(stepCode: "9", id: "step9",
                                   title: "Turn TV off, wait 10 s, turn on; YouTube at first power-on reading",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "9", title: step.title, minutes: "1.5 min",
            personDoes: "Turn the TV OFF with the TV remote, wait 10 seconds, then turn the TV ON and do not press anything else.",
            shouldSee: "Either YouTube opens straight from the power-on screen, or the TV stays on Vizio Home.",
            willSend: "Recorded YouTube launch command ONCE at the first power-on reading (10 s limit; never powers TV on)."
        )
        guard tv.recordedApps.contains(.youtube) else {
            terminal.write("  YouTube is not recorded in Apps.json. Counting Step 9 as not proven.\n")
            step.status = "notProven"; upsertStep(step); return
        }
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var dispatchLabel = "none"
            var replyMs: Int?
            var matchMs: Int?
            var note: String?
            var sentYouTube = false

            terminal.write("  Ask the person to turn the TV OFF with the TV remote now…\n")
            let offStart = monoNow()
            var sawOff = false
            while monoNow() - offStart < timing.step9PowerOffTimeoutSeconds {
                if Task.isCancelled || stopRequested { break }
                guard let r = await safeRead(elapsedMs: uptimeMs(since: offStart)) else { break }
                appendReading(r, to: &readings)
                if r.readingClass == "off" { sawOff = true; break }
                if !(await safeSleep(ms: timing.observePollMs)) { break }
            }

            if !sawOff && !connectionLost && !Task.isCancelled && !stopRequested {
                terminal.write("  [!] TV did not report power off within \(Int(timing.step9PowerOffTimeoutSeconds)) s.\n")
                note = "didNotPowerOff"
            } else if sawOff && !connectionLost && !Task.isCancelled && !stopRequested {
                terminal.write("  TV is off. Waiting \(Int(timing.step9PowerOffWaitSeconds.rounded())) s…\n")
                _ = await safeSleep(ms: Int((timing.step9PowerOffWaitSeconds * 1000).rounded()))
                if !Task.isCancelled {
                    terminal.write("  Ask the person to turn the TV ON with the TV remote now…\n")
                    let onStart = monoNow()
                    var firstOn: ProbeReadingRecord?
                    while monoNow() - onStart < timing.step9PowerOnTimeoutSeconds {
                        if Task.isCancelled || stopRequested { break }
                        guard let r = await safeRead(elapsedMs: uptimeMs(since: onStart)) else { break }
                        appendReading(r, to: &readings)
                        if r.readingClass != "off" {
                            firstOn = r
                            break
                        }
                        if !(await safeSleep(ms: timing.pollIntervalMs)) { break }
                    }

                    if let firstOn, !connectionLost && !Task.isCancelled && !stopRequested {
                        terminal.write("  First power-on reading: \(firstOn.readingClass) [fp:\(firstOn.shortFingerprint)].\n")
                        if firstOn.readingClass == "otherInput" {
                            terminal.write("  [!] TV powered on to another input. Nothing was sent.\n")
                            dispatchLabel = "notSent(otherInput)"
                            note = "otherInput"
                        } else {
                            sentYouTube = true
                            let sendStart = monoNow()
                            do {
                                let outcome = try await tv.launchNative(.youtube)
                                dispatchLabel = outcome.label
                                replyMs = outcome.replyMs
                                terminal.write("  Sent YouTube at first power-on reading: \(outcome.label)\(replyMs.map { " (\($0) ms)" } ?? "").\n")
                                if case .acceptedByTV = outcome {
                                    let w = await watchAfterSend(start: sendStart, limitSeconds: timing.launchWatchSeconds, matchPredicate: {
                                        $0.readingClass == "recordedApp" && $0.recordedApp == NativeApp.youtube.rawValue && $0.exactMatch
                                    })
                                    for r in w.readings { appendReading(r, to: &readings) }
                                    matchMs = w.matchMs
                                    note = w.interrupted
                                } else if case .pairingRejected = outcome {
                                    connectionLost = true
                                    triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing.")
                                    note = "pairingRejected"
                                }
                            } catch {
                                connectionLost = true; note = "connectionLost"
                            }
                        }
                    } else if !connectionLost && !Task.isCancelled && !stopRequested {
                        note = "didNotPowerOn"
                    }
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: attemptNo, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentYouTube ? NativeApp.youtube.rawValue : nil,
                dispatchResult: dispatchLabel, replyMs: replyMs, matchMs: matchMs, homeSeenMs: nil,
                liveMs: nil, exactMatch: matchMs != nil, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = connectionLost ? "connectionLost" : "aborted"
                upsertStep(step); return
            }
            guard let sees = await askPersonSees() else {
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did YouTube open straight from the power-on screen within 10 s?") {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step); return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
            }
        }
    }

    /// Design 4c-session Step 7 (LAST and OPTIONAL — only if time is left).
    private func runStep7() async {
        var step = ProbeStepRecord(stepCode: "7", id: "step7",
                                   title: "Optional: direct Jellyfin launch (from Hafa TV and from YouTube)",
                                   status: "inProgress", attempts: [])
        printStepHeader(
            code: "7", title: step.title, minutes: "1.5 min, optional",
            personDoes: "Only if time is left: watch Jellyfin sent directly from Hafa TV, then switch to YouTube with the TV remote and watch Jellyfin sent directly from YouTube.",
            shouldSee: "Jellyfin opens both times; we check whether the TV reports the Jellyfin address itself.",
            willSend: "Fixed Jellyfin address launch ONCE from Hafa TV and ONCE from YouTube (10 s limit)."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = "aborted"; upsertStep(step); return
        case .run: break
        }

        for (subCase, prepPrompt) in [
            ("fromHafaTV", "Have the person press Home so Hafa TV is on screen, then press Enter to send Jellyfin directly:"),
            ("fromYouTube", "Have the person open YouTube with the TV remote, then press Enter to send Jellyfin directly:")
        ] {
            if Task.isCancelled || connectionLost || stopRequested { break }
            terminal.write("\n  --- Step 7 (optional) · \(subCase) ---\n")
            guard await terminal.readLine(prompt: "  \(prepPrompt) ") != nil else {
                stopRequested = true; step.status = "aborted"; upsertStep(step); return
            }
            var subAttempt = 0
            while !Task.isCancelled && !connectionLost && !stopRequested {
                subAttempt += 1
                let started = Self.isoNow()
                var readings: [ProbeReadingRecord] = []
                guard let pre = await preSendCheck() else {
                    step.status = "connectionLost"; upsertStep(step); return
                }
                appendReading(pre, to: &readings)
                var dispatchLabel = "none"
                var replyMs: Int?
                var matchMs: Int?
                var note: String?
                if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                    dispatchLabel = "notSent(\(pre.readingClass))"
                    note = pre.readingClass
                } else {
                    let sendStart = monoNow()
                    do {
                        let outcome = try await tv.launchJellyfinDirect()
                        dispatchLabel = outcome.label
                        replyMs = outcome.replyMs
                        terminal.write("  Sent Jellyfin direct (\(subCase)): \(outcome.label)\(replyMs.map { " (\($0) ms)" } ?? "").\n")
                        if case .acceptedByTV = outcome {
                            let w = await watchAfterSend(start: sendStart, limitSeconds: timing.launchWatchSeconds, matchPredicate: {
                                $0.readingClass == "jellyfin" && $0.exactMatch
                            })
                            for r in w.readings { appendReading(r, to: &readings) }
                            matchMs = w.matchMs
                            note = w.interrupted
                            terminal.write("  TV reported Jellyfin address itself: \(matchMs != nil ? "YES (\(matchMs!) ms)" : "NO (last class: \(readings.last?.readingClass ?? "none"))").\n")
                        } else if case .pairingRejected = outcome {
                            connectionLost = true
                            triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing.")
                            note = "pairingRejected"
                        }
                    } catch {
                        connectionLost = true; note = "connectionLost"
                    }
                }
                var attempt = ProbeAttemptRecord(
                    attempt: subAttempt, subLabel: subCase, startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: pre.readingClass == "off" || pre.readingClass == "otherInput" ? nil : "jellyfin",
                    dispatchResult: dispatchLabel, replyMs: replyMs, matchMs: matchMs, homeSeenMs: nil,
                    liveMs: nil, exactMatch: matchMs != nil, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note
                )
                if connectionLost || Task.isCancelled || stopRequested {
                    step.attempts.append(attempt)
                    step.status = connectionLost ? "connectionLost" : "aborted"
                    upsertStep(step); return
                }
                guard let sees = await askPersonSees() else {
                    step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
                }
                attempt.personSees = sees
                attachPersonSees(sees, to: &attempt.readings)
                switch await askAfterStep(question: "Did Jellyfin open (\(subCase)) and respond to OK within 10 s?") {
                case .answer(let yn):
                    attempt.personAnswer = yn
                    step.attempts.append(attempt)
                    upsertStep(step)
                case .repeatStep:
                    step.attempts.append(attempt); upsertStep(step)
                    continue
                case .skip:
                    attempt.note = "notProven"; step.attempts.append(attempt); upsertStep(step)
                case .stop:
                    step.attempts.append(attempt); step.status = "aborted"; upsertStep(step); return
                }
                break
            }
        }
        step.status = Task.isCancelled ? "aborted" : connectionLost ? "connectionLost" : stopRequested ? "aborted" : "completed"
        upsertStep(step)
    }

    // MARK: - Summary & Decision Computation

    private static func fmtMs(_ ms: Double?) -> String {
        guard let ms else { return "n/a" }
        return String(format: "%.1f ms", ms)
    }

    private static func fmtSec(_ ms: Int?) -> Double? {
        guard let ms else { return nil }
        return (Double(ms) / 100.0).rounded() / 10.0
    }

    private func stepById(_ id: String) -> ProbeStepRecord? {
        record.steps.first(where: { $0.id == id })
    }

    func buildSummary() -> ProbeSummary {
        var decisions: [ProbeDecisionItem] = []
        var phoneApps: [String] = []
        var appResults: [ProbeAppResult] = []

        // Single 10 s limit: right app showed (y) AND exact recorded reading within 10 s.
        func evaluateApp(_ app: NativeApp, attempts: [ProbeAttemptRecord]) -> ProbeAppResult {
            if attempts.isEmpty {
                return ProbeAppResult(app: app.rawValue, status: "notProven", seconds: nil, exactMatch: nil)
            }
            if attempts.last?.note == "notRecorded" {
                return ProbeAppResult(app: app.rawValue, status: "notRecorded", seconds: nil, exactMatch: false)
            }
            if attempts.last?.note == "notProven" || attempts.last?.note == "skipped" {
                return ProbeAppResult(app: app.rawValue, status: "notProven", seconds: nil, exactMatch: nil)
            }
            let last = attempts.last!
            let sec = Self.fmtSec(last.matchMs)
            let passed = last.personAnswer == "y" && last.exactMatch == true && (last.matchMs ?? 999_999) <= 10_000
            if passed {
                phoneApps.append(app.rawValue)
                return ProbeAppResult(app: app.rawValue, status: "pass", seconds: sec, exactMatch: true)
            }
            return ProbeAppResult(app: app.rawValue, status: "fail", seconds: sec, exactMatch: last.exactMatch)
        }

        // Step 1
        if let s1 = stepById("step1"), let a = s1.attempts.last, s1.status == "completed" {
            let ok = a.personAnswer == "y" && a.exactMatch == true
            decisions.append(ProbeDecisionItem(
                question: "Step 1: Is the Hafa TV launcher reading exact and steady for 20 s?",
                answer: ok ? "Pass (exact steady launcher; person saw \(a.personSees ?? "n/a"))"
                           : "Fail (person=\(a.personAnswer ?? "n/a"), saw=\(a.personSees ?? "n/a"), exact=\(a.exactMatch == true))",
                decision: ok ? "Phone page may skip the confirmation question when Hafa TV is confirmed live."
                             : "Phone page must always ask before switching."
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 1: Is the Hafa TV launcher reading exact and steady for 20 s?",
                answer: "Not proven", decision: "Phone page must always ask before switching."
            ))
        }

        // Step 2
        if let s2 = stepById("step2"), let a = s2.attempts.last, s2.status == "completed" {
            let phaseText = (a.screenObservations ?? []).map {
                "\($0.phase): saw=\($0.personSees), read=\($0.reading?.readingClass ?? "none")"
            }.joined(separator: "; ")
            let classes = Array(Set(a.readings.map(\.readingClass))).sorted()
            let onNow = classes == ["jellyfin"] ? "TV reports Jellyfin directly -> \"Jellyfin is on.\""
                : classes.contains("launcher") ? "TV reports launcher address -> \"Hafa TV or Jellyfin is on. The TV can't say which.\""
                : "TV reports \(classes.joined(separator: "/")) -> \"The TV is on. We can't tell what's showing.\""
            decisions.append(ProbeDecisionItem(
                question: "Step 2: What does the TV report for Jellyfin (loading, menu, 30 s play)?",
                answer: phaseText.isEmpty ? "classes=\(classes.joined(separator: ", "))" : phaseText,
                decision: onNow
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 2: What does the TV report for Jellyfin (loading, menu, 30 s play)?",
                answer: "Not proven", decision: "Keep generic unknown-screen wording."
            ))
        }

        // Step 3 (J5)
        let ytResult: ProbeAppResult
        if let s3 = stepById("step3"), s3.status == "completed" {
            ytResult = evaluateApp(.youtube, attempts: s3.attempts)
            decisions.append(ProbeDecisionItem(
                question: "Step 3 (J5): Does YouTube open within 10 s while Jellyfin plays?",
                answer: "\(ytResult.status)\(ytResult.seconds.map { " (\($0) s)" } ?? "")",
                decision: ytResult.status == "pass" ? "J5 passes: phone actions may switch from Jellyfin (after asking)."
                                                    : "J5 failed: refuse phone actions from Jellyfin and explain why."
            ))
        } else {
            ytResult = ProbeAppResult(app: NativeApp.youtube.rawValue, status: "notProven", seconds: nil, exactMatch: nil)
            decisions.append(ProbeDecisionItem(
                question: "Step 3 (J5): Does YouTube open within 10 s while Jellyfin plays?",
                answer: "Not proven", decision: "Refuse phone actions from Jellyfin until proven."
            ))
        }
        appResults.append(ytResult)

        // Step 4: YouTube 60 s stability (recorded only; loosens nothing) + Return via Vizio Home
        let step4ReturnPass: Bool
        if let s4 = stepById("step4"), let a = s4.attempts.last, s4.status == "completed" {
            let fullFP = Set(a.readings.filter { $0.recordedApp == NativeApp.youtube.rawValue }.map(\.shortFingerprint)).count
            step4ReturnPass = a.personAnswer == "y" && a.exactMatch == true
            decisions.append(ProbeDecisionItem(
                question: "Step 4: YouTube 60 s stability + Return via Vizio Home",
                answer: "YouTube fingerprints=\(max(1, fullFP)); Return=\(step4ReturnPass ? "pass" : "fail"), live=\(Self.fmtSec(a.liveMs).map { "\($0) s" } ?? "n/a")",
                decision: "Changing YouTube readings are recorded only (loosens nothing). Step 4 Return \(step4ReturnPass ? "passed" : "failed")."
            ))
        } else {
            step4ReturnPass = false
            decisions.append(ProbeDecisionItem(
                question: "Step 4: YouTube 60 s stability + Return via Vizio Home",
                answer: "Not proven", decision: "Step 4 Return not proven."
            ))
        }

        // Step 5: Disney+, Hulu, Peacock, Netflix + Spotify always excluded
        let s5Attempts = stepById("step5")?.attempts ?? []
        for app in Self.step5Apps {
            let matching = s5Attempts.filter { $0.subLabel == app.rawValue }
            appResults.append(evaluateApp(app, attempts: matching))
        }
        appResults.append(ProbeAppResult(app: NativeApp.spotify.rawValue, status: "excluded", seconds: nil, exactMatch: nil))
        decisions.append(ProbeDecisionItem(
            question: "Step 5: Which apps pass within 10 s for phoneActions?",
            answer: "Passing: \(phoneApps.isEmpty ? "(none)" : phoneApps.joined(separator: ", "))",
            decision: "Allow \(phoneApps) (10 s limit); keep Spotify and any failed/unproven apps off phones."
        ))

        // Step 6: Second Return from last opened app
        let step6ReturnPass: Bool
        if let s6 = stepById("step6"), let a = s6.attempts.last, s6.status == "completed" {
            step6ReturnPass = a.personAnswer == "y" && a.exactMatch == true
            decisions.append(ProbeDecisionItem(
                question: "Step 6: Second Return from \(a.subLabel ?? "last opened app") + arrow on Hafa TV",
                answer: step6ReturnPass ? "Pass (live in \(Self.fmtSec(a.liveMs).map { "\($0) s" } ?? "n/a"))" : "Fail",
                decision: (step4ReturnPass && step6ReturnPass)
                    ? "Steps 4 and 6 passed: offer Return to Hafa TV from apps."
                    : "Return from apps not proven (need both 4 and 6): page says \"Press Home on the TV remote.\""
            ))
        } else {
            step6ReturnPass = false
            decisions.append(ProbeDecisionItem(
                question: "Step 6: Second Return from last opened app + arrow on Hafa TV",
                answer: "Not proven",
                decision: "Return from apps not proven (need both 4 and 6): page says \"Press Home on the TV remote.\""
            ))
        }

        // Step G1
        if let g1 = stepById("stepG1"), let a = g1.attempts.last, g1.status == "completed", let m = a.serverMetrics {
            let sseOk = m.capabilities.sseConnected && m.sse.batchesDrawn > 0 && m.sse.missingPieces == 0 && (m.sse.medianDelayMs ?? 9999) <= 250
            let fetchOk = m.fetchLoop.batchesDrawn > 0 && m.fetchLoop.missingPieces == 0 && (m.fetchLoop.medianDelayMs ?? 9999) <= 250
            let decision: String
            if !m.tvLoaded {
                decision = "G1 did not move the page — starting a game goes back to Leon."
            } else if sseOk {
                decision = "G1 early look passed with SSE."
            } else if fetchOk {
                decision = "SSE failed/slow; 100 ms fetch loop works as fallback."
            } else {
                decision = "Drawing speed/loss exceeded target; review before Phase 5."
            }
            decisions.append(ProbeDecisionItem(
                question: "Step G1: Test page via Hafa TV handoff (browser, keys, `å ñ ǻ '`, SSE vs 100 ms fetch, Home)",
                answer: "UA=\(m.userAgent ?? "none"); ES=\(m.capabilities.eventSource)/SSE=\(m.capabilities.sseConnected) Canvas=\(m.capabilities.canvas) SVG=\(m.capabilities.svg) fetch=\(m.capabilities.fetch) rAF=\(m.capabilities.requestAnimationFrame); keys=[\(m.remoteKeys.joined(separator: ","))]; text=\(a.chamorroTextAnswer ?? "n/a"); reading=\(a.readingOnTestPage?.readingClass ?? "none"); HomeBack=\(a.homeBroughtHafaTVBack == true); SSE median=\(Self.fmtMs(m.sse.medianDelayMs)) missing=\(m.sse.missingPieces) slow=\(m.sse.slowFramesOver34ms)/\(m.sse.frames); Fetch median=\(Self.fmtMs(m.fetchLoop.medianDelayMs)) missing=\(m.fetchLoop.missingPieces) slow=\(m.fetchLoop.slowFramesOver34ms)/\(m.fetchLoop.frames)",
                decision: decision
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step G1: Test page via Hafa TV handoff (browser, keys, `å ñ ǻ '`, SSE vs 100 ms fetch, Home)",
                answer: "Not proven", decision: "Games early look not proven."
            ))
        }

        // Step G2
        if let g2 = stepById("stepG2"), let a = g2.attempts.last, g2.status == "completed" {
            let ok = a.personAnswer == "y" && a.exactMatch == true && a.homeBroughtHafaTVBack == true
            decisions.append(ProbeDecisionItem(
                question: "Step G2: Test page launched directly from Vizio Home + Home return",
                answer: "person=\(a.personAnswer ?? "n/a"), reading=\(a.readingOnTestPage?.readingClass ?? "none"), exact=\(a.exactMatch == true), HomeBack=\(a.homeBroughtHafaTVBack == true)",
                decision: ok ? "Direct launch from Vizio Home works as fallback for games."
                             : "Direct launch from Vizio Home failed."
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step G2: Test page launched directly from Vizio Home + Home return",
                answer: "Not proven", decision: "Direct launch fallback not proven."
            ))
        }

        // Step 8: Return from Jellyfin
        let step8ReturnPass: Bool
        if let s8 = stepById("step8"), let a = s8.attempts.last, s8.status == "completed" {
            step8ReturnPass = a.personAnswer == "y" && a.exactMatch == true
            decisions.append(ProbeDecisionItem(
                question: "Step 8: Return to Hafa TV from Jellyfin via Vizio Home",
                answer: step8ReturnPass ? "Pass (live in \(Self.fmtSec(a.liveMs).map { "\($0) s" } ?? "n/a"))" : "Fail",
                decision: step8ReturnPass ? "Offer Return to Hafa TV from Jellyfin."
                                          : "Return from Jellyfin failed: page says \"Press Home on the TV remote.\""
            ))
        } else {
            step8ReturnPass = false
            decisions.append(ProbeDecisionItem(
                question: "Step 8: Return to Hafa TV from Jellyfin via Vizio Home",
                answer: "Not proven", decision: "Return from Jellyfin not proven: page says \"Press Home on the TV remote.\""
            ))
        }

        // Step 8b: Jellyfin OK immediately followed by YouTube, watch 15 s
        if let s8b = stepById("step8b"), let a = s8b.attempts.last, s8b.status == "completed" {
            let ok = a.personAnswer == "y" && a.exactMatch == true
            decisions.append(ProbeDecisionItem(
                question: "Step 8b: Does YouTube stay on screen for 15 s when sent right after OK on Jellyfin?",
                answer: ok ? "Pass (YouTube held 15 s; person saw \(a.personSees ?? "n/a"))"
                           : "Fail (person=\(a.personAnswer ?? "n/a"), saw=\(a.personSees ?? "n/a"), note=\(a.note ?? "none"))",
                decision: ok ? "YouTube stayed; 13 s hold is enough."
                             : "Jellyfin came back over YouTube — note after how long; the 13 s hold must be longer."
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 8b: Does YouTube stay on screen for 15 s when sent right after OK on Jellyfin?",
                answer: "Not proven", decision: "Slow page-move check not proven."
            ))
        }

        // Step 9: Power-on launch
        if let s9 = stepById("step9"), let a = s9.attempts.last, s9.status == "completed" {
            let ok = a.personAnswer == "y" && a.exactMatch == true && (a.matchMs ?? 999_999) <= 10_000
            decisions.append(ProbeDecisionItem(
                question: "Step 9: Launch YouTube at the first power-on reading (10 s limit)",
                answer: ok ? "Pass (\(Self.fmtSec(a.matchMs).map { "\($0) s" } ?? "n/a"))" : "Fail (person=\(a.personAnswer ?? "n/a"), exact=\(a.exactMatch == true))",
                decision: ok ? "Phone app launches work on the power-on screen."
                             : "Power-on state sends nothing and says \"The TV just turned on. Try again in a moment, or tap Return to Hafa TV.\""
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 9: Launch YouTube at the first power-on reading (10 s limit)",
                answer: "Not proven",
                decision: "Power-on state sends nothing and says \"The TV just turned on. Try again in a moment, or tap Return to Hafa TV.\""
            ))
        }

        // Step 7 (optional, last)
        if let s7 = stepById("step7"), s7.status == "completed" {
            let fromHafa = s7.attempts.last(where: { $0.subLabel == "fromHafaTV" })
            let fromYT = s7.attempts.last(where: { $0.subLabel == "fromYouTube" })
            let bothOk = fromHafa?.personAnswer == "y" && fromHafa?.exactMatch == true &&
                         fromYT?.personAnswer == "y" && fromYT?.exactMatch == true
            decisions.append(ProbeDecisionItem(
                question: "Step 7 (optional): Direct Jellyfin launch (from Hafa TV and from YouTube)",
                answer: "fromHafaTV=(y:\(fromHafa?.personAnswer ?? "n/a"), exact:\(fromHafa?.exactMatch == true)), fromYouTube=(y:\(fromYT?.personAnswer ?? "n/a"), exact:\(fromYT?.exactMatch == true))",
                decision: bothOk ? "Phones may offer direct Jellyfin launch."
                                 : "Keep Jellyfin off phones; page says \"Open Jellyfin with the TV remote.\""
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 7 (optional): Direct Jellyfin launch (from Hafa TV and from YouTube)",
                answer: "Not proven (skipped or out of time)",
                decision: "Keep Jellyfin off phones; page says \"Open Jellyfin with the TV remote.\""
            ))
        }

        return ProbeSummary(
            phoneApps: phoneApps,
            excludedApps: ["Spotify"],
            confirmationWindowSeconds: 10,
            returnFromAppsOffered: step4ReturnPass && step6ReturnPass,
            returnFromJellyfinOffered: step8ReturnPass,
            stopReason: stopReason,
            appResults: appResults,
            decisions: decisions
        )
    }

    private func printSummary(_ summary: ProbeSummary) {
        terminal.write("""

        ========================================================================
        PROBE SUMMARY (\(record.outcome)\(summary.stopReason.map { ", stopReason=\($0)" } ?? ""))
        ========================================================================
        Private recording saved (mode 0600): \(recorder.fileURL.path)
        Elapsed session time: \(formattedClock())

        """)
        for item in summary.decisions {
            terminal.write("Q: \(item.question)\n")
            terminal.write("   Answer:   \(item.answer)\n")
            terminal.write("   Decides:  \(item.decision)\n\n")
        }
        terminal.write("Public-safe summary for issue #55 (pass/fail and seconds per app only):\n")
        for row in summary.appResults {
            let secText = row.seconds.map { String(format: " (%.1f s)", $0) } ?? ""
            terminal.write("  - \(row.app): \(row.status)\(secText)\n")
        }
        terminal.write("  - Return from apps: \(summary.returnFromAppsOffered ? "pass" : "not proven/fail")\n")
        terminal.write("  - Return from Jellyfin: \(summary.returnFromJellyfinOffered ? "pass" : "not proven/fail")\n")
        terminal.write("  - Confirmation window: 10 s\n")
        if !rehearsal {
            terminal.write("\nReminder: reload the normal TV service now, check that Hafa TV returns by itself, and verify no test server or unfinished action remains.\n")
        }
    }
}

// MARK: - Fake TV & Rehearsal Mode (`probe --rehearse`)

@MainActor
final class FakeProbeTV: ProbeTV {
    struct Behavior: Sendable {
        var initialClass: String = "launcher"
        var initialExact: Bool = true
        var jellyfinPlaybackClass: String = "launcher"
        var youtubePlaybackChangesMessage: Bool = false
        var directJellyfinReportsSelf: Bool = false
        var powerOnLaunchWorks: Bool = false
        var homeReturnWorks: Bool = true
        var appDelayMs: [NativeApp: Int] = [:]
        var failApps: Set<NativeApp> = []
        var onRead: (@MainActor (Int) -> ProbeReadingRecord?)? = nil
    }

    let recordedApps: Set<NativeApp>
    let hasRecordedHome: Bool
    let launcherURL: String
    let jellyfinURL: String
    let probePageURL: String

    var behavior: Behavior
    private(set) var isAutoReturnPaused = true
    private(set) var sentActions: [String] = []
    private(set) var currentClass: String
    private(set) var currentApp: String?
    private(set) var currentExact: Bool
    private(set) var liveSession: Bool
    private(set) var connected = true
    private var readCount = 0
    private var autoReturnDispatchedForCurrentHome = false
    private var waitingForHome = false
    private var forcedReadings: [ProbeReadingRecord] = []
    private var dropOnNextRead = false
    private var dropOnNextSend = false

    init(
        recordedApps: Set<NativeApp> = [.youtube, .disneyPlus, .netflix, .hulu, .peacock],
        hasRecordedHome: Bool = true,
        launcherURL: String = "https://placeholder.shimizu-technology.com:8754/",
        jellyfinURL: String = "http://192.0.2.10:8753/web/index.html",
        probePageURL: String = "https://placeholder.shimizu-technology.com:8758/",
        behavior: Behavior = Behavior()
    ) {
        self.recordedApps = recordedApps
        self.hasRecordedHome = hasRecordedHome
        self.launcherURL = launcherURL
        self.jellyfinURL = jellyfinURL
        self.probePageURL = probePageURL
        self.behavior = behavior
        self.currentClass = behavior.initialClass
        self.currentExact = behavior.initialExact
        self.liveSession = behavior.initialClass == "launcher" && behavior.initialExact
    }

    func setAutoReturnPaused(_ paused: Bool) {
        isAutoReturnPaused = paused
        if !paused { autoReturnDispatchedForCurrentHome = false }
    }

    func enqueueReadings(_ list: [ProbeReadingRecord]) {
        forcedReadings.append(contentsOf: list)
    }

    func failNextReadWithDrop() { dropOnNextRead = true }
    func failNextSendWithDrop() { dropOnNextSend = true }
    func setState(readingClass: String, app: String? = nil, exact: Bool = true, live: Bool = false) {
        currentClass = readingClass
        currentApp = app
        currentExact = exact
        liveSession = live
    }

    private func makeReading(elapsedMs: Int, cls: String, app: String? = nil, exact: Bool = true, variant: String = "v1") -> ProbeReadingRecord {
        let baseKey = "\(cls):\(app ?? "")"
        let fullKey = "\(baseKey):\(variant)"
        let fp = DetailedPanelReading.fingerprintHash(power: cls == "off" ? "off" : "on",
                                                      inputName: cls == "otherInput" ? "HDMI-1" : "SMARTCAST",
                                                      value: ["k": fullKey], includeMessage: true)
        let sfp = DetailedPanelReading.fingerprintHash(power: cls == "off" ? "off" : "on",
                                                       inputName: cls == "otherInput" ? "HDMI-1" : "SMARTCAST",
                                                       value: ["k": baseKey], includeMessage: false)
        return ProbeReadingRecord(
            elapsedMs: elapsedMs,
            readingClass: cls,
            recordedApp: app,
            exactMatch: exact,
            slotMatch: app != nil || ["launcher", "jellyfin", "testPage", "home", "bootHome"].contains(cls),
            shortFingerprint: String(fp.prefix(12)),
            slotShortFingerprint: String(sfp.prefix(12)),
            messageKind: exact ? "recorded" : "other",
            personSees: nil
        )
    }

    func isConnected() async -> Bool { connected }
    func launcherLive() async -> Bool { connected && liveSession && currentClass == "launcher" && currentExact }

    func pumpHost() async throws {
        guard connected else { throw HomeError.offline }
        // Simulate normal automatic return only when pause is ended and TV is on Vizio Home
        if !isAutoReturnPaused, !autoReturnDispatchedForCurrentHome,
           (currentClass == "home" || currentClass == "bootHome") {
            autoReturnDispatchedForCurrentHome = true
            sentActions.append("autoReturn:launcher")
            if behavior.homeReturnWorks {
                currentClass = "launcher"
                currentApp = nil
                currentExact = true
                liveSession = true
            }
        }
    }

    func readDetailed(elapsedMs: Int) async throws -> ProbeReadingRecord {
        if dropOnNextRead || !connected {
            connected = false
            throw PairingFailure.unavailable
        }
        readCount += 1
        if let hook = behavior.onRead, let custom = hook(readCount) {
            return custom
        }
        if !forcedReadings.isEmpty {
            return forcedReadings.removeFirst()
        }
        if waitingForHome {
            waitingForHome = false
            currentClass = "home"
            currentApp = nil
            currentExact = true
            liveSession = false
        }
        let variant = (behavior.youtubePlaybackChangesMessage && currentApp == NativeApp.youtube.rawValue)
            ? "msg-\(readCount)" : "v1"
        return makeReading(elapsedMs: elapsedMs, cls: currentClass, app: currentApp, exact: currentExact, variant: variant)
    }

    func launchNative(_ app: NativeApp) async throws -> ProbeDispatchOutcome {
        if dropOnNextSend || !connected {
            connected = false
            throw PairingFailure.unavailable
        }
        sentActions.append("native:\(app.rawValue)")
        if let delay = behavior.appDelayMs[app], delay > 0 {
            try? await Task.sleep(for: .milliseconds(delay))
        }
        if behavior.failApps.contains(app) {
            return .acceptedByTV(replyMs: 45)
        }
        if currentClass == "bootHome" && !behavior.powerOnLaunchWorks {
            return .acceptedByTV(replyMs: 60)
        }
        currentClass = "recordedApp"
        currentApp = app.rawValue
        currentExact = true
        liveSession = false
        return .acceptedByTV(replyMs: 35)
    }

    func launchLauncher() async throws -> ProbeDispatchOutcome {
        if dropOnNextSend || !connected {
            connected = false
            throw PairingFailure.unavailable
        }
        sentActions.append("launcher")
        currentClass = "launcher"
        currentApp = nil
        currentExact = true
        liveSession = true
        return .acceptedByTV(replyMs: 30)
    }

    func launchJellyfinDirect() async throws -> ProbeDispatchOutcome {
        if dropOnNextSend || !connected {
            connected = false
            throw PairingFailure.unavailable
        }
        sentActions.append("jellyfinDirect")
        currentApp = nil
        liveSession = false
        if behavior.directJellyfinReportsSelf {
            currentClass = "jellyfin"
            currentExact = true
        } else {
            currentClass = "launcher"
            currentExact = true
        }
        return .acceptedByTV(replyMs: 42)
    }

    func launchProbePageDirect() async throws -> ProbeDispatchOutcome {
        if dropOnNextSend || !connected {
            connected = false
            throw PairingFailure.unavailable
        }
        sentActions.append("testPageDirect")
        currentClass = "testPage"
        currentApp = nil
        currentExact = true
        liveSession = false
        waitingForHome = false
        return .acceptedByTV(replyMs: 38)
    }

    func launchRecordedHome() async throws -> ProbeDispatchOutcome {
        if dropOnNextSend || !connected {
            connected = false
            throw PairingFailure.unavailable
        }
        sentActions.append("home")
        currentClass = "home"
        currentApp = nil
        currentExact = true
        liveSession = false
        return .acceptedByTV(replyMs: 25)
    }

    func triggerProbeHandoff() async throws -> Bool {
        if dropOnNextSend || !connected {
            connected = false
            throw PairingFailure.unavailable
        }
        sentActions.append("probeHandoff")
        currentClass = "launcher"
        currentApp = nil
        currentExact = true
        liveSession = false
        return true
    }

    func simulateHomePress() { waitingForHome = true }
    func close() async { connected = false }
}

// MARK: - Rehearsal Loopback Client & CLI Entrypoints

enum ProbeCLI {
    static func resolveProbeServerScript(executableDir: URL) -> String? {
        let candidates = [
            executableDir.appendingPathComponent("assets/probe-server.mjs").path,
            FileManager.default.currentDirectoryPath + "/probe-server.mjs",
            executableDir.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
                .appendingPathComponent("probe-server.mjs").path
        ]
        return candidates.first { FileManager.default.fileExists(atPath: $0) }
    }

    static func generateSyntheticCert(in dir: URL, host: String) throws -> (cert: String, key: String) {
        let cfg = dir.appendingPathComponent("openssl.cnf")
        let cert = dir.appendingPathComponent("probe.crt")
        let key = dir.appendingPathComponent("probe.key")
        let cnfText = "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:\(host)\n"
        try Data(cnfText.utf8).write(to: cfg)
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
        proc.arguments = ["req", "-config", cfg.path, "-new", "-newkey", "rsa:2048", "-nodes",
                          "-x509", "-days", "1", "-subj", "/CN=\(host)",
                          "-out", cert.path, "-keyout", key.path]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        guard ProbePreflight.runBounded(proc, timeoutSeconds: 15.0) == 0 else { throw HomeError.config }
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: cert.path)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: key.path)
        return (cert.path, key.path)
    }

    static func driveRehearsalClients(nodePath: String, certPath: String, host: String,
                                      info: ProbeServerStartInfo, phase: String) async {
        let script = """
        import https from 'node:https'
        import fs from 'node:fs'
        setTimeout(() => process.exit(2), 8000).unref()
        const ca = fs.readFileSync(process.env.CA_FILE)
        const host = process.env.PROBE_HOST
        const port = Number(process.env.PROBE_PORT)
        const origin = 'https://' + host + ':' + port
        const phonePath = process.env.PHONE_PATH || ''
        const phase = process.env.PHASE
        function req(method, path, body, extra = {}) {
          return new Promise((resolve, reject) => {
            const payload = body == null ? null : JSON.stringify(body)
            const headers = { Host: host + ':' + port, ...extra }
            if (payload != null) {
              headers['Content-Type'] = 'application/json'
              headers['Content-Length'] = Buffer.byteLength(payload)
              headers['Origin'] = origin
            }
            const r = https.request({ host: '127.0.0.1', port, method, path, ca, servername: host, headers }, res => {
              let data = ''
              res.on('data', c => { data += c })
              res.on('end', () => resolve({ status: res.statusCode, body: data }))
            })
            r.on('error', reject)
            if (payload != null) r.write(payload)
            r.end()
          })
        }
        await req('GET', '/')
        await req('POST', '/tv/ping', {})
        if (phase === 'handoff') {
          await req('POST', '/tv/report', {
            type: 'caps',
            userAgent: 'SyntheticTVBrowser/1.0 (FakeTV)',
            capabilities: { eventSource: true, canvas: true, svg: true, fetch: true, requestAnimationFrame: true },
            rttMs: 2.0
          })
          await req('POST', '/tv/report', { type: 'sse', connected: true })
          for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Back']) {
            await req('POST', '/tv/report', { type: 'key', name: k })
          }
          const page = await req('GET', phonePath)
          const m = /data-session="([^"]+)"/.exec(page.body)
          const session = m ? m[1] : ''
          const sseReq = https.request({ host: '127.0.0.1', port, method: 'GET', path: '/tv/events',
            ca, servername: host, headers: { Host: host + ':' + port } })
          await new Promise(resolve => {
            sseReq.on('response', res => {
              let buf = ''
              let acked = 0
              res.on('data', chunk => {
                buf += chunk.toString('utf8')
                const parts = buf.split('\\n\\n')
                buf = parts.pop()
                for (const part of parts) {
                  const dm = /event: batch\\ndata: (.+)/.exec(part)
                  if (dm) {
                    const batch = JSON.parse(dm[1])
                    req('POST', '/tv/ack', { mode: 'sse', seq: batch.seq, frameMs: 16.5, missing: 0 }).then(() => {
                      acked++
                      if (acked >= 5) { sseReq.destroy(); resolve() }
                    })
                  }
                }
              })
              ;(async () => {
                for (let i = 0; i < 5; i++) {
                  await req('POST', phonePath + '/draw', { points: [[100 + i * 20, 100], [110 + i * 20, 120]], newStroke: i === 0 }, { 'X-Probe-Session': session })
                  await new Promise(r => setTimeout(r, 20))
                }
              })()
            })
            sseReq.end()
          })
        } else if (phase === 'poll') {
          const page = await req('GET', phonePath)
          const m = /data-session="([^"]+)"/.exec(page.body)
          const session = m ? m[1] : ''
          for (let i = 0; i < 5; i++) {
            await req('POST', phonePath + '/draw', { points: [[200 + i * 20, 200], [210 + i * 20, 220]], newStroke: i === 0 }, { 'X-Probe-Session': session })
          }
          const polled = await req('GET', '/tv/poll?since=0')
          const parsed = JSON.parse(polled.body)
          for (const batch of parsed.batches || []) {
            await req('POST', '/tv/ack', { mode: 'poll', seq: batch.seq, frameMs: 16.8, missing: 0 })
          }
        } else {
          await req('POST', '/tv/report', {
            type: 'caps',
            userAgent: 'SyntheticTVBrowser/1.0 (FakeTV)',
            capabilities: { eventSource: true, canvas: true, svg: true, fetch: true, requestAnimationFrame: true },
            rttMs: 2.0
          })
        }
        """
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        proc.arguments = ["--input-type=module", "-e", script]
        var phonePath = ""
        if let p = info.phoneUrl, let u = URL(string: p) { phonePath = u.path }
        proc.environment = [
            "CA_FILE": certPath,
            "PROBE_HOST": host,
            "PROBE_PORT": String(info.port),
            "PHONE_PATH": phonePath,
            "PHASE": phase
        ]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        guard (try? proc.run()) != nil else { return }
        let deadline = ProcessInfo.processInfo.systemUptime + 10.0
        while proc.isRunning && ProcessInfo.processInfo.systemUptime < deadline {
            if Task.isCancelled { break }
            try? await Task.sleep(for: .milliseconds(25))
        }
        if proc.isRunning {
            proc.terminate()
            let grace = ProcessInfo.processInfo.systemUptime + 1.0
            while proc.isRunning && ProcessInfo.processInfo.systemUptime < grace {
                try? await Task.sleep(for: .milliseconds(25))
            }
            if proc.isRunning { kill(proc.processIdentifier, SIGKILL) }
        }
    }

    @MainActor
    static func runRehearsal(outDir: String?, executableDir: URL) async throws {
        let fm = FileManager.default
        let scratch = fm.temporaryDirectory.appendingPathComponent("hafa-tv-rehearse-" + UUID().uuidString)
        try fm.createDirectory(at: scratch, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: scratch) }

        let targetOut: String
        if let outDir {
            targetOut = outDir
        } else {
            let autoOut = fm.temporaryDirectory.appendingPathComponent("hafa-tv-rehearse-out-" + UUID().uuidString)
            try fm.createDirectory(at: autoOut, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            targetOut = autoOut.path
        }

        guard let scriptPath = resolveProbeServerScript(executableDir: executableDir) else {
            throw HomeError.child
        }
        let host = "placeholder.shimizu-technology.com"
        let (cert, key) = try generateSyntheticCert(in: scratch, host: host)
        let nodePath = [
            ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"],
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node"
        ].compactMap { $0 }.first { fm.isExecutableFile(atPath: $0) } ?? "/opt/homebrew/bin/node"

        let terminal = InteractiveTerminal()
        let fakeTV = FakeProbeTV()
        let server = NodeProbeTestServer(
            nodePath: nodePath, scriptPath: scriptPath,
            name: host, cert: cert, key: key,
            localAddress: "127.0.0.1", tvAddress: "127.0.0.1", port: 0
        )
        let recorder = try ProbeRecorder(outDir: targetOut)
        let rehearsingTerminal = RehearsalHelperTerminal(inner: terminal, fakeTV: fakeTV)
        let runner = ProbeRunner(
            tv: fakeTV,
            server: server,
            terminal: rehearsingTerminal,
            recorder: recorder,
            timing: .rehearsal,
            rehearsal: true,
            checkNormalServiceStopped: { true },
            checkUnfinishedAction: { false },
            onRehearsalServerReady: { mode, info in
                await driveRehearsalClients(nodePath: nodePath, certPath: cert, host: host,
                                            info: info, phase: mode == .handoff ? "handoff" : "launch")
            },
            onRehearsalPollReady: { info in
                await driveRehearsalClients(nodePath: nodePath, certPath: cert, host: host,
                                            info: info, phase: "poll")
            }
        )
        defer { Task { await fakeTV.close() } }
        _ = try await runner.run()
    }

    @MainActor
    static func runLive(config: Configuration, outDir: String) async throws {
        let probePort = try ProbePreflight.validateProbePort(config.settings.probePort)
        guard ProbePreflight.isNormalServiceStopped() else { throw HomeError.serviceRunning }
        guard !Configuration.hasUnfinishedJournal(in: config.settings.stateDir) else { throw HomeError.unfinishedAction }

        let jellyfinTarget = try ProbeWebTarget.jellyfin(localAddress: config.settings.localAddress)
        let testPageTarget = try ProbeWebTarget.testPage(host: config.settings.hostname, port: probePort)
        let scriptPath = config.assets.appendingPathComponent("probe-server.mjs").path
        guard FileManager.default.fileExists(atPath: scriptPath) else { throw HomeError.child }

        let connection = try await config.connect(daemon: true, probeTargets: [jellyfinTarget, testPageTarget])
        let liveTV = try LiveProbeTV(config: config, tv: connection, probePort: probePort,
                                     jellyfinTarget: jellyfinTarget, testPageTarget: testPageTarget)
        do {
            try await liveTV.startChild()
            let terminal = InteractiveTerminal()
            let server = NodeProbeTestServer(
                nodePath: config.node, scriptPath: scriptPath,
                name: config.settings.hostname, cert: config.settings.certificate, key: config.settings.key,
                localAddress: config.settings.localAddress, tvAddress: connection.location.address,
                port: probePort,
                onKey: { key in terminal.write("  [TV key] \(key)\n") }
            )
            let recorder = try ProbeRecorder(outDir: outDir)
            let runner = ProbeRunner(
                tv: liveTV,
                server: server,
                terminal: terminal,
                recorder: recorder,
                timing: .live,
                rehearsal: false,
                checkNormalServiceStopped: ProbePreflight.isNormalServiceStopped,
                checkUnfinishedAction: { Configuration.hasUnfinishedJournal(in: config.settings.stateDir) }
            )
            _ = try await runner.run()
        } catch {
            await liveTV.close()
            throw error
        }
        await liveTV.close()
    }
}

/// Transparently advances FakeProbeTV when the human operator rehearses physical TV actions.
@MainActor
private final class RehearsalHelperTerminal: ProbeTerminal {
    let inner: ProbeTerminal
    let fakeTV: FakeProbeTV
    private var inStep9 = false

    init(inner: ProbeTerminal, fakeTV: FakeProbeTV) {
        self.inner = inner
        self.fakeTV = fakeTV
    }

    func write(_ text: String) {
        if text.contains("Step 9 [") { inStep9 = true }
        if text.contains("Ask the person to press Home on the TV remote now.") {
            fakeTV.simulateHomePress()
        }
        inner.write(text)
    }

    func readLine(prompt: String) async -> String? {
        if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") {
            fakeTV.setState(readingClass: fakeTV.behavior.jellyfinPlaybackClass, app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            fakeTV.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("Hafa TV is on screen") {
            fakeTV.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if prompt.contains("open YouTube with the TV remote") {
            fakeTV.setState(readingClass: "recordedApp", app: NativeApp.youtube.rawValue, exact: true, live: false)
        } else if prompt.contains("press Enter AT ONCE to send YouTube") {
            fakeTV.setState(readingClass: fakeTV.behavior.jellyfinPlaybackClass, app: nil, exact: true, live: false)
        }
        let ans = await inner.readLine(prompt: prompt)
        if inStep9 && prompt.contains("Ready?") && (ans == "" || ans?.lowercased() == "y") {
            inStep9 = false
            let off = ProbeReadingRecord(elapsedMs: 10, readingClass: "off", recordedApp: nil,
                                         exactMatch: false, slotMatch: false,
                                         shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                         messageKind: "none", personSees: nil)
            let boot = ProbeReadingRecord(elapsedMs: 50, readingClass: "bootHome", recordedApp: nil,
                                          exactMatch: false, slotMatch: true,
                                          shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                          messageKind: "other", personSees: nil)
            fakeTV.enqueueReadings([off, boot])
            fakeTV.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
        }
        return ans
    }
}
