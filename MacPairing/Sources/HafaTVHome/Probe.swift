import Darwin
import Foundation
import HafaTVOperator
import HafaTVOperatorPairing
import HafaTVPairing

// MARK: - Recording & Summary Data Types

struct ProbeReadingRecord: Codable, Equatable, Sendable {
    var elapsedMs: Int
    let readingClass: String
    let recordedApp: String?
    let exactMatch: Bool
    let slotMatch: Bool
    let shortFingerprint: String
    let slotShortFingerprint: String
    let messageKind: String
    var personSees: String?
    var phase: String? = nil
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
    var extraSends: [String]? = nil
    var jellyfinOpenBegan: Bool? = nil
    var okToSendMs: Int? = nil
    var firstPowerOnClass: String? = nil
    var homeButtonNotTested: Bool? = nil
    var jellyfinStartedBeforeYouTube: String? = nil
    var sseDrawAnswer: String? = nil
    var fetchDrawAnswer: String? = nil
    var homeReturnAnswer: String? = nil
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
    var elapsedSeconds: Double? = nil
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

    static func loadForResume(filePath: String) throws -> (recorder: ProbeRecorder, record: ProbeRecord) {
        guard filePath.hasPrefix("/"), !filePath.hasSuffix("/"), !filePath.utf8.contains(0) else {
            throw HomeError.usage
        }
        let url = URL(fileURLWithPath: filePath)
        let dirPath = url.deletingLastPathComponent().path
        let fileName = url.lastPathComponent
        guard !fileName.isEmpty, fileName != ".", fileName != ".." else { throw HomeError.usage }
        let directory = try PrivateDirectory(dirPath)
        let dirFD = open(directory.url.path, O_DIRECTORY | O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard dirFD >= 0 else { throw PairingFailure.storageUnavailable }
        defer { close(dirFD) }
        let fd = openat(dirFD, fileName, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw PairingFailure.storageUnavailable }
        defer { close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0,
              st.st_uid == geteuid(),
              (st.st_mode & S_IFMT) == S_IFREG,
              (st.st_mode & 0o7777) == 0o600 else {
            throw PairingFailure.storageUnavailable
        }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
        let data = try handle.readToEnd() ?? Data()
        let decoded = try JSONDecoder().decode(ProbeRecord.self, from: data)
        let recorder = try ProbeRecorder(outDir: dirPath, fileName: fileName)
        return (recorder, decoded)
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
    func waitForHostEvent(timeout: TimeInterval) async
    func markJellyfinRaceStart()
    func jellyfinOpenBegan() async -> Bool
    func jellyfinOKTimestamp() -> TimeInterval?
    func jellyfinReleaseTimestamp() -> TimeInterval?
    func drainAutoSends() -> [String]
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
    var jellyfinRaceBeginWaitSeconds: Double = 3.5
    var step8bMaxOkToSendMs: Int = 2000
    var step8bHoldLimitMs: Int = 13_000
    var pollIntervalMs: Int = 250
    var observePollMs: Int = 500
    var handoffWaitSeconds: Double = 8
    var clockWarnSeconds: Double = 30 * 60
    var moreTimeSeconds: Double = 15 * 60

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
        jellyfinRaceBeginWaitSeconds: 1.0,
        step8bMaxOkToSendMs: 2000,
        step8bHoldLimitMs: 13_000,
        pollIntervalMs: 80,
        observePollMs: 150,
        handoffWaitSeconds: 3.0,
        clockWarnSeconds: 30 * 60,
        moreTimeSeconds: 15 * 60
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
        jellyfinRaceBeginWaitSeconds: 0.15,
        step8bMaxOkToSendMs: 2000,
        step8bHoldLimitMs: 13_000,
        pollIntervalMs: 10,
        observePollMs: 15,
        handoffWaitSeconds: 0.25,
        clockWarnSeconds: 30 * 60,
        moreTimeSeconds: 15 * 60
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
            throw HomeError.invalidProbePort
        }
        return port
    }

    /// Removes leftover probe scratch folders from a prior hard kill, matching ONLY the tool's
    /// exact `<prefix><UUID>` directory name pattern and owned by the current user (never symlinks).
    @discardableResult
    static func cleanupStaleScratchFolders(
        in directory: URL = FileManager.default.temporaryDirectory,
        prefixes: [String] = ["hafa-tv-probe-home-", "hafa-tv-rehearse-"]
    ) -> Int {
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(atPath: directory.path) else { return 0 }
        let owner = geteuid()
        var removed = 0
        for name in entries {
            guard let prefix = prefixes.first(where: { name.hasPrefix($0) }) else { continue }
            let suffix = String(name.dropFirst(prefix.count))
            guard suffix.count == 36, UUID(uuidString: suffix) != nil else { continue }
            let candidate = directory.appendingPathComponent(name)
            var st = stat()
            guard lstat(candidate.path, &st) == 0,
                  (st.st_mode & S_IFMT) == S_IFDIR,
                  st.st_uid == owner else { continue }
            if (try? fm.removeItem(at: candidate)) != nil {
                removed += 1
            }
        }
        return removed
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
    private let inputFD: Int32
    private let outputFD: Int32

    init(inputFD: Int32 = STDIN_FILENO, outputFD: Int32 = STDOUT_FILENO) {
        self.inputFD = inputFD
        self.outputFD = outputFD
        signal(SIGPIPE, SIG_IGN)
    }

    func write(_ text: String) {
        writeFD(outputFD, text)
    }

    func readLine(prompt: String) async -> String? {
        if Task.isCancelled { return nil }
        // Clear any typed-ahead input (extra Enters) on a real terminal before showing the prompt.
        if isatty(inputFD) != 0 {
            _ = tcflush(inputFD, TCIFLUSH)
        }
        write(prompt)
        let cancelFlag = StdinCancelFlag()
        let fd = inputFD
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
                        var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
                        let ready = Darwin.poll(&pfd, 1, 50)
                        if ready < 0 {
                            if errno == EINTR { continue }
                            continuation.resume(returning: nil)
                            return
                        }
                        if ready == 0 { continue }
                        if (pfd.revents & Int16(POLLERR | POLLNVAL)) != 0 {
                            continuation.resume(returning: nil)
                            return
                        }
                        if (pfd.revents & Int16(POLLIN | POLLHUP)) != 0 {
                            var byte: UInt8 = 0
                            let n = Darwin.read(fd, &byte, 1)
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
    private var openingAutoReturnAt: TimeInterval?
    private var lastEventPollAt: TimeInterval = -.infinity
    private var sawJellyfinEvent = false
    private var raceStartRevision = 0
    private var jellyfinOKAt: TimeInterval?
    private var jellyfinReleasedAt: TimeInterval?
    private var recordedAutoSends: [String] = []
    private var closed = false
    private let recoveryBackoffSeconds: Double
    private let eventPollSpacingSeconds: Double
    private(set) var acknowledgedWarnings = 0
    private(set) var answeredUnexpectedLaunchPending = 0
    private(set) var isAutoReturnPaused = true
    var currentHostState: HostState? { feed.event?.state }

    var recordedApps: Set<NativeApp> { tv.context.registry.mappings.keys.reduce(into: Set<NativeApp>()) { $0.insert($1) } }
    var hasRecordedHome: Bool { tv.home != nil }
    let launcherURL: String
    var jellyfinURL: String { jellyfinTarget.message }
    var probePageURL: String { testPageTarget.message }

    init(launcherURL: String, tv: Connection, probePort: Int,
         jellyfinTarget: ProbeWebTarget, testPageTarget: ProbeWebTarget,
         child: FavoritesHost, scratchHome: URL,
         recoveryBackoffSeconds: Double = 1.0,
         eventPollSpacingSeconds: Double = 0.2) {
        self.launcherURL = launcherURL
        self.tv = tv
        self.probePort = probePort
        self.jellyfinTarget = jellyfinTarget
        self.testPageTarget = testPageTarget
        self.child = child
        self.scratchHome = scratchHome
        self.recoveryBackoffSeconds = recoveryBackoffSeconds
        self.eventPollSpacingSeconds = eventPollSpacingSeconds
    }

    convenience init(config: Configuration, tv: Connection, probePort: Int,
                     jellyfinTarget: ProbeWebTarget, testPageTarget: ProbeWebTarget) throws {
        // Isolated 0700 temp HOME for the probe child so a crash, SIGKILL, or Ctrl-C
        // can NEVER write a journal entry into the normal service's stateDir.
        let tmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("hafa-tv-probe-home-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        let hostConfig = try config.probeHost(for: tv.location.address, target: tv.target,
                                              homeOverride: tmp.path, probeURL: testPageTarget.message)
        let child = FavoritesHost(configuration: hostConfig, coordinator: tv.coordinator,
                                  context: tv.context, generation: 1)
        self.init(launcherURL: "https://\(config.settings.hostname):8754/",
                  tv: tv, probePort: probePort,
                  jellyfinTarget: jellyfinTarget, testPageTarget: testPageTarget,
                  child: child, scratchHome: tmp)
    }

    func setAutoReturnPaused(_ paused: Bool) {
        isAutoReturnPaused = paused
        if paused {
            openingAutoReturn = false
            openingAutoReturnAt = nil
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
        while feed.event == nil && !feed.failed && ProcessInfo.processInfo.systemUptime < deadline {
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

    /// Uses PanelReader's three-strike rule and transport reconnect (matching Daemon.swift / PanelReader.poll()).
    func readDetailed(elapsedMs: Int) async throws -> ProbeReadingRecord {
        while true {
            try Task.checkCancellation()
            let detailed = try await tv.reader.pollDetailed()
            guard await tv.coordinator.isConnected else { throw HomeError.offline }
            if !(await tv.reader.recovering) {
                return classifyDetailed(detailed, elapsedMs: elapsedMs, registry: tv.context.registry,
                                        home: tv.home, launcherURL: launcherURL,
                                        jellyfinURL: jellyfinURL, probePageURL: probePageURL)
            }
            if recoveryBackoffSeconds > 0 {
                try await Task.sleep(for: .seconds(recoveryBackoffSeconds))
            }
        }
    }

    func waitForHostEvent(timeout: TimeInterval) async {
        await feed.wait(after: handledRevision, for: timeout)
    }

    func markJellyfinRaceStart() {
        sawJellyfinEvent = false
        jellyfinOKAt = nil
        jellyfinReleasedAt = nil
        raceStartRevision = feed.event?.revision ?? handledRevision
    }

    func jellyfinOKTimestamp() -> TimeInterval? {
        sawJellyfinEvent ? jellyfinOKAt : nil
    }

    func jellyfinReleaseTimestamp() -> TimeInterval? {
        sawJellyfinEvent ? jellyfinReleasedAt : nil
    }

    func jellyfinOpenBegan() async -> Bool {
        try? await pumpHost()
        return sawJellyfinEvent && jellyfinReleasedAt != nil
    }

    func drainAutoSends() -> [String] {
        let out = recordedAutoSends
        recordedAutoSends.removeAll()
        return out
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
            if event.revision > raceStartRevision {
                switch event.state {
                case .waiting:
                    // Record when the TV check started, without treating waiting as proof of release.
                    if jellyfinOKAt == nil {
                        jellyfinOKAt = ProcessInfo.processInfo.systemUptime
                    }
                case .confirmingJellyfin, .confirmedJellyfin:
                    let now = ProcessInfo.processInfo.systemUptime
                    sawJellyfinEvent = true
                    if jellyfinOKAt == nil { jellyfinOKAt = now }
                    if jellyfinReleasedAt == nil { jellyfinReleasedAt = now }
                default:
                    break
                }
            }
            switch event.state {
            case .failed:
                throw HomeError.child
            case .warning:
                // Match Daemon.swift: acknowledge unconfirmed-dispatch warnings so Return never stalls.
                guard event.set == .selected else { throw HomeError.journalBlocked }
                openingAutoReturn = false
                openingAutoReturnAt = nil
                acknowledgedWarnings += 1
                guard child.send(OperatorAction.acknowledge.line(revision: handledRevision)) else {
                    throw HomeError.child
                }
            case .launchPending:
                // Always answer launchPending so the child can never stall waiting for a reply.
                let canSend = openingAutoReturn && !isAutoReturnPaused
                if !canSend { answeredUnexpectedLaunchPending += 1 }
                openingAutoReturn = false
                openingAutoReturnAt = nil
                let result: LauncherDispatch
                if canSend {
                    let screen = toScreen(try await readDetailed(elapsedMs: 0))
                    if screen == .home && !isAutoReturnPaused && !feed.failed && feed.event == event {
                        result = await tv.coordinator.openLauncher(on: tv.target,
                            window: LaunchWindow(deadline: .now + .seconds(2)))
                    } else {
                        result = .notSent(.cancelled)
                    }
                } else {
                    result = .notSent(.cancelled)
                }
                let action = result == .acceptedByTV ? "launchAccepted" : "launchNotSent"
                guard child.send(Data("{\"action\":\"\(action)\",\"revision\":\(handledRevision)}\n".utf8)) else {
                    throw HomeError.child
                }
                if result == .pairingRejected { throw PairingFailure.pairingRejected }
                if case .uncertain = result { throw HomeError.offline }
                if result.endsSession, case .notSent(let reason) = result { throw reason }
            case .comparing:
                lastEventPollAt = ProcessInfo.processInfo.systemUptime
                let reading = try await readDetailed(elapsedMs: 0)
                if reading.readingClass == "launcher" && reading.exactMatch {
                    guard child.send(OperatorAction.match.line(revision: handledRevision)) else {
                        throw HomeError.child
                    }
                }
            case .active:
                watcher.activated()
            case .confirmingJellyfin:
                lastEventPollAt = ProcessInfo.processInfo.systemUptime
                let reading = try await readDetailed(elapsedMs: 0)
                if reading.readingClass == "jellyfin" || (reading.readingClass == "web" && reading.messageKind == "none") {
                    guard child.send(OperatorAction.confirmJellyfin.line(revision: handledRevision)) else {
                        throw HomeError.child
                    }
                }
            case .confirmedJellyfin:
                break
            default:
                break
            }
        } else if let event = feed.event, event.state == .comparing {
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastEventPollAt >= eventPollSpacingSeconds {
                lastEventPollAt = now
                let reading = try await readDetailed(elapsedMs: 0)
                if reading.readingClass == "launcher" && reading.exactMatch {
                    guard child.send(OperatorAction.match.line(revision: event.revision)) else {
                        throw HomeError.child
                    }
                }
            }
        } else if let event = feed.event, event.state == .confirmingJellyfin {
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastEventPollAt >= eventPollSpacingSeconds {
                lastEventPollAt = now
                let reading = try await readDetailed(elapsedMs: 0)
                if reading.readingClass == "jellyfin" || (reading.readingClass == "web" && reading.messageKind == "none") {
                    guard child.send(OperatorAction.confirmJellyfin.line(revision: event.revision)) else {
                        throw HomeError.child
                    }
                }
            }
        }

        if let startedAt = openingAutoReturnAt, ProcessInfo.processInfo.systemUptime - startedAt > 10 {
            throw HomeError.child
        }

        // Only when the probe explicitly ends its pause does the normal Watcher automatic return run.
        if !isAutoReturnPaused, !openingAutoReturn,
           let revision = feed.event?.revision {
            let ready = [.idle, .active, .pageEnded, .ended, .acknowledged,
                .nativeVerified, .nativeNotSent, .nativeAlreadyOpen, .confirmedJellyfin].contains(feed.event?.state)
            let reading = try await readDetailed(elapsedMs: 0)
            let screen = toScreen(reading)
            let t = ProcessInfo.processInfo.systemUptime
            let blocked = !ready
            if watcher.shouldNormalize(screen, at: t, paused: blocked) {
                let sendStart = ProcessInfo.processInfo.systemUptime
                let result = await tv.coordinator.openRecordedHome(on: tv.target,
                    window: LaunchWindow(deadline: .now + .seconds(4)))
                let ms = Int(((ProcessInfo.processInfo.systemUptime - sendStart) * 1000).rounded())
                let outcome = convertDispatch(result, replyMs: ms)
                recordedAutoSends.append("normalizeHome:\(outcome.label)\(outcome.replyMs.map { "(\($0)ms)" } ?? "")")
                watcher.recordNormalizationSent(at: ProcessInfo.processInfo.systemUptime)
                switch result {
                case .acceptedByTV:
                    break
                case .pairingRejected:
                    throw PairingFailure.pairingRejected
                case .uncertain:
                    throw HomeError.offline
                case .notSent(let reason):
                    if result.endsSession { throw reason }
                }
            } else if watcher.shouldLaunch(screen, at: t, paused: blocked) {
                openingAutoReturn = true
                openingAutoReturnAt = t
                let action: OperatorAction = startedLauncher ? .relaunch : .start
                startedLauncher = true
                guard child.send(action.line(revision: revision)) else { throw HomeError.child }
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
        let currentRev = feed.event?.revision ?? handledRevision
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
         phoneToken: String? = nil,
         onKey: ((String) -> Void)? = nil,
         onProgress: ((String, Int, Int) -> Void)? = nil) {
        self.nodePath = nodePath
        self.scriptPath = scriptPath
        var base: [String: String] = [
            "NAME": name,
            "CERT": cert,
            "KEY": key,
            "LOCAL": localAddress,
            "TV": tvAddress,
            "PROBE_PORT": String(port)
        ]
        if let phoneToken {
            base["PROBE_PHONE_TOKEN"] = phoneToken
        }
        self.envBase = base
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

// MARK: - Probe Runner (ordered steps: 1, 2, 3, 4, 5, 6, G1, G2, 8, 8b, 9, optional 7)

@MainActor
final class ProbeRunner {
    // Step 5 order: Disney+, Hulu, Peacock, Netflix (Spotify excluded).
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
    private let startFromStepCode: String?
    private let resumedFromExisting: Bool
    private let moreTime: Bool
    private let preSessionPhoneURL: String?
    private let renderQR: ((String) -> String?)?
    private let resumeCommandPrefix: String

    private var record: ProbeRecord
    private var sessionStart: TimeInterval = 0
    private var priorElapsedSeconds: Double = 0
    private var clockStarted = false
    private var connectionLost = false
    private var saveFailed = false
    private var stopRequested = false
    private var stopReason: String?
    private var homeReturnFailures = 0
    private var lastOpenedStep5App: NativeApp?
    private var currentStepCode: String?
    private var lastInterruptedStepCode: String?
    private var completedStep2InThisRun = false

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
        onRehearsalPollReady: ((ProbeServerStartInfo) async -> Void)? = nil,
        initialRecord: ProbeRecord? = nil,
        startFromStepCode: String? = nil,
        moreTime: Bool = false,
        preSessionPhoneURL: String? = nil,
        renderQR: ((String) -> String?)? = nil,
        resumeCommandPrefix: String? = nil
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
        self.startFromStepCode = startFromStepCode
        self.resumedFromExisting = initialRecord != nil
        self.moreTime = moreTime
        self.preSessionPhoneURL = preSessionPhoneURL
        self.renderQR = renderQR
        self.resumeCommandPrefix = resumeCommandPrefix ?? (rehearsal ? "hafa-tv-home probe --rehearse" : "hafa-tv-home probe")
        if var existing = initialRecord {
            existing.outcome = "inProgress"
            existing.finishedAt = nil
            existing.stopReason = nil
            self.priorElapsedSeconds = max(0, existing.elapsedSeconds ?? 0)
            self.record = existing
            // Restore last opened Step 5 app if resuming at or after Step 6
            if let s5 = existing.steps.first(where: { $0.id == "step5" }) {
                for app in Self.step5Apps {
                    if let last = s5.attempts.last(where: { $0.subLabel == app.rawValue }),
                       last.personAnswer == "y", last.personSees == "the app",
                       last.exactMatch == true, (last.matchMs ?? 999_999) <= 10_000 {
                        self.lastOpenedStep5App = app
                    }
                }
            }
        } else {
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
    }

    private static func isoNow() -> String {
        ISO8601DateFormatter().string(from: Date())
    }

    /// Monotonic real wall uptime used for every bounded wait/timeout so no wait can ever stall.
    private func monoNow() -> TimeInterval {
        ProcessInfo.processInfo.systemUptime
    }

    private func startSessionClockIfNeeded() {
        guard !clockStarted else { return }
        clockStarted = true
        sessionStart = sessionClock()
    }

    private func elapsedSessionSeconds() -> Double {
        guard clockStarted else { return priorElapsedSeconds }
        return priorElapsedSeconds + max(0, sessionClock() - sessionStart)
    }

    private var effectiveClockLimitSeconds: Double {
        if moreTime {
            return max(timing.clockWarnSeconds, priorElapsedSeconds) + timing.moreTimeSeconds
        }
        return timing.clockWarnSeconds
    }

    private func formattedClock() -> String {
        let total = Int(elapsedSessionSeconds())
        let limit = Int(effectiveClockLimitSeconds.rounded())
        return String(format: "%02d:%02d / %02d:%02d", total / 60, total % 60, limit / 60, limit % 60)
    }

    private func uptimeMs(since start: TimeInterval) -> Int {
        max(0, Int(((monoNow() - start) * 1000).rounded()))
    }

    @discardableResult
    private func saveNow() -> Bool {
        record.elapsedSeconds = (elapsedSessionSeconds() * 100).rounded() / 100
        do {
            try recorder.save(record)
            return true
        } catch {
            if !saveFailed {
                saveFailed = true
                if stopReason == nil { stopReason = "saveFailed" }
                stopRequested = true
                terminal.write("\n[ERROR] Failed to save recording to \(recorder.fileURL.path): \(diagnostic(error))\n")
                terminal.write("Stopping before the next step so no further test results are lost.\n")
            }
            return false
        }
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
           last.personSees == reading.personSees,
           last.phase == reading.phase {
            return
        }
        list.append(reading)
    }

    private func attachPersonSees(_ sees: String, to list: inout [ProbeReadingRecord]) {
        if !list.isEmpty {
            list[list.count - 1].personSees = sees
        }
    }

    /// Serves the child host while waiting at any human prompt so `.warning` and `.launchPending`
    /// are always answered promptly even when a person takes 60 s or longer at a prompt.
    private func promptServingHost(_ prompt: String) async -> String? {
        if Task.isCancelled || connectionLost || stopRequested { return nil }
        let readTask = Task { @MainActor in
            await self.terminal.readLine(prompt: prompt)
        }
        let pumpTask = Task { @MainActor in
            while !Task.isCancelled {
                do {
                    try await self.tv.pumpHost()
                } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
                    self.connectionLost = true
                    self.triggerImmediateStop(reason: "pairingRejected",
                                              message: "TV refused the pairing. Stopping immediately.")
                    readTask.cancel()
                    return
                } catch HomeError.journalBlocked {
                    self.connectionLost = true
                    self.triggerImmediateStop(reason: "journalBlocked",
                                              message: "Recovery journal blocked. Stopping immediately.")
                    readTask.cancel()
                    return
                } catch {
                    if !Task.isCancelled {
                        self.connectionLost = true
                        if self.stopReason == nil { self.stopReason = "connectionLost" }
                        self.terminal.write("\n[!] TV connection lost while waiting at prompt. Stopping safely.\n")
                        readTask.cancel()
                    }
                    return
                }
                await self.tv.waitForHostEvent(timeout: 0.1)
            }
        }
        let line = await withTaskCancellationHandler {
            await readTask.value
        } onCancel: {
            readTask.cancel()
            pumpTask.cancel()
        }
        pumpTask.cancel()
        await pumpTask.value
        if connectionLost || stopRequested || Task.isCancelled { return nil }
        return line
    }

    private func safeRead(since start: TimeInterval? = nil, phase: String? = nil) async -> ProbeReadingRecord? {
        do {
            try await tv.pumpHost()
            var r = try await tv.readDetailed(elapsedMs: 0)
            r.elapsedMs = start.map { uptimeMs(since: $0) } ?? 0
            r.phase = phase
            return r
        } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
            connectionLost = true
            triggerImmediateStop(reason: "pairingRejected",
                                 message: "TV refused the pairing. Stopping immediately.")
            return nil
        } catch HomeError.journalBlocked {
            connectionLost = true
            triggerImmediateStop(reason: "journalBlocked",
                                 message: "Recovery journal blocked. Stopping immediately.")
            return nil
        } catch {
            if !Task.isCancelled {
                connectionLost = true
                if stopReason == nil { stopReason = "connectionLost" }
                terminal.write("\n[!] TV connection lost while reading (after retries). Marking current step not proven and stopping safely.\n")
                if let code = currentStepCode {
                    terminal.write("    To resume from Step \(code) keeping this recording, paste:\n")
                    terminal.write("    \(resumeCommandPrefix) --resume \(ProbeCLI.shellQuoted(recorder.fileURL.path)) --from \(code)\n")
                }
            }
            return nil
        }
    }

    private func safeSleep(ms: Int) async -> Bool {
        if Task.isCancelled || connectionLost || stopRequested { return false }
        let total = max(0, ms)
        if total <= 150 {
            do {
                try await Task.sleep(for: .milliseconds(total))
                return !Task.isCancelled && !connectionLost && !stopRequested
            } catch {
                return false
            }
        }
        let end = monoNow() + Double(total) / 1000.0
        while monoNow() < end {
            if Task.isCancelled || connectionLost || stopRequested { return false }
            do {
                try await tv.pumpHost()
            } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
                connectionLost = true
                triggerImmediateStop(reason: "pairingRejected",
                                     message: "TV refused the pairing. Stopping immediately.")
                return false
            } catch {
                if !Task.isCancelled {
                    connectionLost = true
                    if stopReason == nil { stopReason = "connectionLost" }
                }
                return false
            }
            let remaining = end - monoNow()
            if remaining <= 0 { break }
            await tv.waitForHostEvent(timeout: min(0.1, remaining))
        }
        return !Task.isCancelled && !connectionLost && !stopRequested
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
        PRIVATE: This terminal shows your host name and one-time phone link.
        Do NOT screenshot, copy, or share this terminal output.
        Automatic return is PAUSED except during explicit Return checks.
        Limit: 10 s for exact recorded readback. Clock stops new steps at \(Int((effectiveClockLimitSeconds / 60).rounded())):00 (use --more-time on --resume for 15 more min).
        Recording file (mode 0600): \(recorder.fileURL.path)
        Initial TV reading: \(initial.readingClass)\(initial.recordedApp.map { " (\($0))" } ?? "") [fp:\(initial.shortFingerprint)]
        Recorded apps: \(record.recordedApps.isEmpty ? "(none)" : record.recordedApps.joined(separator: ", ")) (Spotify excluded)
        At any prompt: Enter = run, y/n = answer, r = repeat (once per step), s = skip, q = stop.
        Screen list: 1=Hafa TV, 2=Vizio Home, 3=the app, 4=Jellyfin, 5=something else.

        """)

        // Show the one-time phone link and QR code BEFORE the 25-minute clock starts.
        if let phoneURL = preSessionPhoneURL {
            terminal.write("  ONE-TIME PHONE LINK FOR STEP G1 (scan on one phone on home Wi-Fi now, before the clock starts):\n")
            if let qr = renderQR?(phoneURL), !qr.isEmpty {
                terminal.write(qr)
                if !qr.hasSuffix("\n") { terminal.write("\n") }
            }
            terminal.write("  \(phoneURL)\n")
            terminal.write("  (The throwaway test page server only runs during Step G1; refresh the phone tab once Step G1 starts.)\n\n")
        }

        guard saveNow() else {
            throw PairingFailure.storageUnavailable
        }

        // The 25-minute session clock starts on Step 1's Enter (or the first step's Enter on resume).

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

        let stepEntries: [(code: String, id: String, run: () async -> Void)] = [
            ("1", "step1", { await self.runStep1() }),
            ("2", "step2", { await self.runStep2() }),
            ("3", "step3", { await self.runStep3() }),
            ("4", "step4", { await self.runStep4() }),
            ("5", "step5", { await self.runStep5() }),
            ("6", "step6", { await self.runStep6() }),
            ("G1", "stepG1", { await self.runStepG1() }),
            ("G2", "stepG2", { await self.runStepG2() }),
            ("8", "step8", { await self.runStep8() }),
            ("8b", "step8b", { await self.runStep8b() }),
            ("9", "step9", { await self.runStep9() }),
            ("7", "step7", { await self.runStep7() })
        ]

        let startIndex: Int
        if let requested = startFromStepCode,
           let idx = stepEntries.firstIndex(where: { $0.code.lowercased() == requested.lowercased() }) {
            startIndex = idx
        } else if resumedFromExisting {
            startIndex = stepEntries.firstIndex(where: { entry in
                record.steps.first(where: { $0.id == entry.id })?.status != "completed"
            }) ?? stepEntries.count
        } else {
            startIndex = 0
        }

        if startIndex > 0 && startIndex < stepEntries.count {
            terminal.write("Resuming session at Step \(stepEntries[startIndex].code) (keeping prior steps in \(recorder.fileURL.lastPathComponent)).\n\n")
        }

        for entry in stepEntries.dropFirst(startIndex) {
            if Task.isCancelled || connectionLost || stopRequested || saveFailed { break }
            if elapsedSessionSeconds() >= effectiveClockLimitSeconds {
                let limitMin = Int((effectiveClockLimitSeconds / 60).rounded())
                triggerImmediateStop(
                    reason: "clockLimit",
                    message: "\(limitMin) minutes reached (\(formattedClock())). Starting no new steps; remaining steps count as not proven."
                )
                break
            }
            currentStepCode = entry.code
            await entry.run()
            if Task.isCancelled || connectionLost || stopRequested || saveFailed {
                lastInterruptedStepCode = entry.code
            }
            currentStepCode = nil
            tv.setAutoReturnPaused(true)
            if server.isRunning { _ = await server.stop() }
            if !saveNow() { break }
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
        if stopReason == "saveFailed" { return "saveFailed" }
        if stopReason == "pairingRejected" { return "pairingRejected" }
        if stopReason == "journalBlocked" { return "journalBlocked" }
        if stopReason == "homeReturnFailedTwice" { return "stoppedHomeReturnFailed" }
        if stopReason == "clockLimit" { return "stoppedAtClockLimit" }
        if connectionLost { return "connectionLost" }
        if stopRequested { return "stopped" }
        return "completed"
    }

    private func fillMissingStepsAsNotProven() {
        var ordered: [ProbeStepRecord] = []
        for def in Self.orderedStepDefs {
            if let existing = record.steps.first(where: { $0.id == def.id }) {
                ordered.append(existing)
            } else {
                ordered.append(ProbeStepRecord(
                    stepCode: def.code, id: def.id, title: def.title,
                    status: "notProven", attempts: []
                ))
            }
        }
        record.steps = ordered
    }

    private func initialStepRecord(code: String, id: String, title: String) -> ProbeStepRecord {
        if let existing = record.steps.first(where: { $0.id == id }) {
            var copy = existing
            copy.status = "inProgress"
            return copy
        }
        return ProbeStepRecord(stepCode: code, id: id, title: title, status: "inProgress", attempts: [])
    }

    // MARK: - Prompt & Screen-Pairing Helpers

    private enum PreAction { case run, skip, stop }
    private enum PostAction { case answer(String), repeatStep, skip, stop }
    private enum ScreenAction { case screen(String), skip, stop }
    private enum ContinueAction { case proceed, skip, stop }
    private enum PromptKind {
        case confirmContinue
        case yesNo(allowRepeat: Bool)
        case screenChoice
    }
    private enum PromptResult: Equatable {
        case proceed
        case yes
        case no
        case repeatStep
        case screen(String)
        case skip
        case stop
    }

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

    /// Single unified prompt helper used by EVERY prompt in the probe tool.
    /// Enter continues (at continue prompts), `s` skips, `q` stops, anything else asks again.
    private func ask(_ message: String, kind: PromptKind,
                     allowAfterConnectionLoss: Bool = false,
                     skipHostPump: Bool = false) async -> PromptResult {
        let suffix: String
        switch kind {
        case .confirmContinue:
            suffix = "[Enter = continue, s = skip, q = stop]"
        case .yesNo(let allowRepeat):
            suffix = allowRepeat ? "[y/n, r = repeat, s = skip, q = stop]" : "[y/n, s = skip, q = stop]"
        case .screenChoice:
            suffix = "[1=Hafa TV, 2=Vizio Home, 3=the app, 4=Jellyfin, 5=something else, s=skip, q=stop]"
        }
        let fullPrompt = "\(message) \(suffix): "
        while !Task.isCancelled && !stopRequested && (allowAfterConnectionLoss || !connectionLost) {
            let raw: String?
            if skipHostPump || (allowAfterConnectionLoss && connectionLost) {
                raw = await terminal.readLine(prompt: fullPrompt)
            } else {
                raw = await promptServingHost(fullPrompt)
            }
            guard let raw else {
                if !connectionLost && !stopRequested {
                    stopRequested = true
                    if stopReason == nil { stopReason = Task.isCancelled ? "cancelled" : "userStopped" }
                }
                return .stop
            }
            let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if lower == "q" || lower == "quit" || lower == "stop" {
                stopRequested = true
                if stopReason == nil { stopReason = "userStopped" }
                return .stop
            }
            if lower == "s" || lower == "skip" {
                return .skip
            }
            switch kind {
            case .confirmContinue:
                if lower.isEmpty { return .proceed }
                terminal.write("  Please press Enter to continue, s to skip, or q to stop.\n")
            case .yesNo(let allowRepeat):
                switch lower {
                case "y", "yes": return .yes
                case "n", "no": return .no
                case "r" where allowRepeat, "repeat" where allowRepeat: return .repeatStep
                default:
                    terminal.write("  Please enter y, n\(allowRepeat ? ", r" : ""), s, or q.\n")
                }
            case .screenChoice:
                switch lower {
                case "1", "hafa", "hafa tv", "launcher": return .screen("Hafa TV")
                case "2", "home", "vizio", "vizio home": return .screen("Vizio Home")
                case "3", "app", "the app": return .screen("the app")
                case "4", "jellyfin": return .screen("Jellyfin")
                case "5", "other", "something else": return .screen("something else")
                default:
                    terminal.write("  Pick 1 (Hafa TV), 2 (Vizio Home), 3 (the app), 4 (Jellyfin), 5 (something else), s (skip), or q (stop).\n")
                }
            }
        }
        return .stop
    }

    private func existingStep(id: String) -> ProbeStepRecord? {
        record.steps.first(where: { $0.id == id })
    }

    private func askBeforeStep() async -> PreAction {
        switch await ask("Ready?", kind: .confirmContinue) {
        case .proceed:
            startSessionClockIfNeeded()
            return .run
        case .skip: return .skip
        default: return .stop
        }
    }

    private func askContinue(_ message: String, skipHostPump: Bool = false) async -> ContinueAction {
        switch await ask(message, kind: .confirmContinue, skipHostPump: skipHostPump) {
        case .proceed: return .proceed
        case .skip: return .skip
        default: return .stop
        }
    }

    private func askPersonSees(context: String = "What does the person see on the TV?",
                               allowAfterConnectionLoss: Bool = false) async -> ScreenAction {
        switch await ask("  \(context)", kind: .screenChoice, allowAfterConnectionLoss: allowAfterConnectionLoss) {
        case .screen(let s): return .screen(s)
        case .skip: return .skip
        default: return .stop
        }
    }

    private func askAfterStep(question: String, allowRepeat: Bool) async -> PostAction {
        switch await ask(question, kind: .yesNo(allowRepeat: allowRepeat)) {
        case .yes: return .answer("y")
        case .no: return .answer("n")
        case .repeatStep: return .repeatStep
        case .skip: return .skip
        default: return .stop
        }
    }

    private func upsertStep(_ step: ProbeStepRecord) {
        if let idx = record.steps.firstIndex(where: { $0.id == step.id }) {
            let existing = record.steps[idx]
            if existing.status == "completed" && step.status != "completed" {
                // Skipping, stopping, or interrupting on resume leaves a finished result alone.
                return
            }
            record.steps[idx] = step
        } else {
            record.steps.append(step)
        }
        saveNow()
    }

    private func nextResumeStepCode() -> String? {
        if let code = lastInterruptedStepCode ?? currentStepCode {
            if let existing = record.steps.first(where: { $0.stepCode == code }), existing.status == "completed" {
                return Self.orderedStepDefs.first(where: { def in
                    record.steps.first(where: { $0.id == def.id })?.status != "completed"
                })?.code ?? code
            }
            return code
        }
        return Self.orderedStepDefs.first(where: { def in
            record.steps.first(where: { $0.id == def.id })?.status != "completed"
        })?.code
    }

    private func askPersonSeesIfReplyLost(_ attempt: inout ProbeAttemptRecord) async {
        guard !Task.isCancelled,
              attempt.actionSent != nil,
              attempt.personSees == nil,
              (attempt.dispatchResult == "connectionLost" ||
               attempt.dispatchResult == "uncertain" ||
               attempt.note == "connectionLost") else { return }
        terminal.write("  [!] The TV reply was lost after sending \(attempt.actionSent!) (the command may have reached the TV).\n")
        if case .screen(let sees) = await askPersonSees(
            context: "What does the person see on the TV now (after the lost reply)?",
            allowAfterConnectionLoss: true
        ) {
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
        }
    }

    private func interruptedStatus() -> String {
        connectionLost ? "notProven" : "aborted"
    }

    private func observeWindow(
        seconds: Double,
        phase: String? = nil,
        startOrigin: TimeInterval? = nil,
        requireLiveLauncher: Bool = false
    ) async -> (readings: [ProbeReadingRecord], interruptedReason: String?, stayedLive: Bool) {
        let start = startOrigin ?? monoNow()
        let windowEnd = monoNow() + seconds
        var readings: [ProbeReadingRecord] = []
        var stayedLive = true
        repeat {
            if Task.isCancelled { return (readings, "cancelled", false) }
            guard let reading = await safeRead(since: start, phase: phase) else {
                return (readings, "connectionLost", false)
            }
            let elapsed = reading.elapsedMs
            appendReading(reading, to: &readings)
            if reading.readingClass == "off" {
                terminal.write("  [!] TV went off at \(elapsed) ms.\n")
                return (readings, "tvOff", false)
            }
            if reading.readingClass == "otherInput" {
                terminal.write("  [!] TV switched to another input at \(elapsed) ms.\n")
                return (readings, "otherInput", false)
            }
            if requireLiveLauncher, !(await tv.launcherLive()) {
                stayedLive = false
            }
            if monoNow() >= windowEnd { break }
            let remainingMs = max(1, Int(((windowEnd - monoNow()) * 1000).rounded()))
            if !(await safeSleep(ms: min(timing.observePollMs, remainingMs))) {
                return (readings, connectionLost ? "connectionLost" : "cancelled", false)
            }
        } while monoNow() < windowEnd
        if requireLiveLauncher, !(await tv.launcherLive()) {
            stayedLive = false
        }
        return (readings, nil, stayedLive)
    }

    private func watchAfterSend(
        start: TimeInterval,
        limitSeconds: Double? = nil,
        phase: String? = nil,
        matchPredicate: (ProbeReadingRecord) -> Bool,
        liveRequired: Bool = false
    ) async -> (readings: [ProbeReadingRecord], matchMs: Int?, liveMs: Int?, interrupted: String?) {
        let limit = limitSeconds ?? timing.launchWatchSeconds
        var readings: [ProbeReadingRecord] = []
        var matchMs: Int?
        var liveMs: Int?
        while monoNow() - start < limit {
            if Task.isCancelled { return (readings, matchMs, liveMs, "cancelled") }
            guard let reading = await safeRead(since: start, phase: phase) else {
                return (readings, matchMs, liveMs, "connectionLost")
            }
            let elapsed = reading.elapsedMs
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
                let liveElapsed = uptimeMs(since: start)
                liveMs = liveElapsed
                terminal.write("  Hafa TV signed session live at \(liveElapsed) ms.\n")
            }
            if matchMs != nil && (!liveRequired || liveMs != nil) {
                return (readings, matchMs, liveMs, nil)
            }
            if !(await safeSleep(ms: timing.pollIntervalMs)) {
                return (readings, matchMs, liveMs, connectionLost ? "connectionLost" : "cancelled")
            }
        }
        return (readings, matchMs, liveMs, nil)
    }

    private func preSendCheck(phase: String? = nil) async -> ProbeReadingRecord? {
        guard let reading = await safeRead(phase: phase) else { return nil }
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

    private enum StartCheckOutcome {
        case ok(ProbeReadingRecord)
        case connectionLost
        case refused(reading: ProbeReadingRecord, dispatchLabel: String, note: String)
    }

    /// Checks the TV's starting screen before every send (first tries and repeats alike).
    /// Refuses if the TV is off/otherInput, if the target is already showing, or if the
    /// starting screen doesn't match, printing how to reach the right screen.
    private func checkStartingScreen(
        expected: String,
        howToFix: String,
        phase: String? = nil,
        isTargetAlreadyShowing: (ProbeReadingRecord, Bool) -> Bool,
        isValidStart: (ProbeReadingRecord, Bool) -> Bool
    ) async -> StartCheckOutcome {
        guard let pre = await preSendCheck(phase: phase) else { return .connectionLost }
        if pre.readingClass == "off" || pre.readingClass == "otherInput" {
            return .refused(reading: pre, dispatchLabel: "notSent(\(pre.readingClass))", note: pre.readingClass)
        }
        let live = await tv.launcherLive()
        if isTargetAlreadyShowing(pre, live) {
            let desc = pre.recordedApp.map { "\(pre.readingClass)(\($0))" } ?? pre.readingClass
            terminal.write("  [!] Refused: target is already showing (\(desc)). Nothing was sent.\n")
            terminal.write("      How to fix: \(howToFix)\n")
            return .refused(reading: pre, dispatchLabel: "notSent(targetAlreadyShowing)", note: "targetAlreadyShowing")
        }
        if !isValidStart(pre, live) {
            let desc = pre.recordedApp.map { "\(pre.readingClass)(\($0))" } ?? pre.readingClass
            terminal.write("  [!] Refused: wrong starting screen (\(desc); expected \(expected)). Nothing was sent.\n")
            terminal.write("      How to fix: \(howToFix)\n")
            return .refused(reading: pre, dispatchLabel: "notSent(wrongStart:\(pre.readingClass))", note: "wrongStart:\(pre.readingClass)")
        }
        return .ok(pre)
    }

    /// Ends pause so the normal automatic return opens Hafa TV from Vizio Home, then re-pauses.
    private func runAutoReturnFromHome(
        readings: inout [ProbeReadingRecord],
        extraSends: inout [String]
    ) async -> (liveMs: Int?, interrupted: String?, ok: Bool) {
        _ = tv.drainAutoSends()
        let unpauseStart = monoNow()
        tv.setAutoReturnPaused(false)
        let w = await watchAfterSend(start: unpauseStart, limitSeconds: timing.launchWatchSeconds,
                                     phase: "autoReturn",
                                     matchPredicate: { $0.readingClass == "launcher" && $0.exactMatch },
                                     liveRequired: true)
        tv.setAutoReturnPaused(true)
        let extra = tv.drainAutoSends()
        for s in extra {
            extraSends.append(s)
            terminal.write("  Recorded automatic normalization send: \(s).\n")
        }
        for r in w.readings { appendReading(r, to: &readings) }
        let ok = w.matchMs != nil && w.liveMs != nil
        if w.interrupted == nil {
            await recordHomeReturnResult(succeeded: ok)
        }
        return (w.liveMs, w.interrupted, ok)
    }

    /// Before any step that needs Hafa TV, checks that it is live and runs the automatic return if not.
    private func ensureHafaTVLive(
        reason: String,
        readings: inout [ProbeReadingRecord],
        extraSends: inout [String]
    ) async -> (ok: Bool, note: String?, attemptedAutoReturn: Bool) {
        guard let pre = await preSendCheck(phase: "ensureHafaTV") else {
            return (false, "connectionLost", false)
        }
        appendReading(pre, to: &readings)
        if pre.readingClass == "off" || pre.readingClass == "otherInput" {
            return (false, pre.readingClass, false)
        }
        if pre.readingClass == "launcher", pre.exactMatch, await tv.launcherLive() {
            return (true, nil, false)
        }
        if pre.readingClass == "home" || pre.readingClass == "bootHome" {
            terminal.write("  Hafa TV is not live (TV is on \(pre.readingClass)). Ending pause so automatic return opens Hafa TV…\n")
            let ret = await runAutoReturnFromHome(readings: &readings, extraSends: &extraSends)
            return (ret.ok, ret.ok ? nil : (ret.interrupted ?? "hafaTVNotLive"), true)
        }
        terminal.write("  Hafa TV is not live (TV reports \(pre.readingClass)). \(reason)\n")
        let ret = await waitForPersonHomeAndAutoReturn(readings: &readings, extraSends: &extraSends)
        return (ret.ok, ret.ok ? nil : (ret.interrupted ?? "hafaTVNotLive"), ret.attemptedAutoReturn)
    }

    /// Return flow:
    /// 1) Send recorded Vizio Home (`openRecordedHome`) ONCE.
    /// 2) Wait up to 10 s for Vizio Home reading.
    /// 3) Optionally wait `pausedWaitSeconds` STILL PAUSED and verify nothing else happens.
    /// 4) End pause (`setAutoReturnPaused(false)`) so normal automatic return opens Hafa TV.
    /// 5) Re-pause once Hafa TV is live (or on timeout/failure). Enforces 2-failure stop rule.
    private func runReturnViaRecordedHome(
        pausedWaitSeconds: Double,
        readings: inout [ProbeReadingRecord],
        extraSends: inout [String]
    ) async -> (dispatch: ProbeDispatchOutcome, homeSeenMs: Int?, pausedClean: Bool?, liveMs: Int?, note: String?) {
        tv.setAutoReturnPaused(true)
        let sendStart = monoNow()
        let outcome: ProbeDispatchOutcome
        do {
            outcome = try await tv.launchRecordedHome()
        } catch {
            connectionLost = true
            if stopReason == nil { stopReason = "connectionLost" }
            terminal.write("  [!] TV connection lost while sending recorded Vizio Home. Never retried.\n")
            return (.notSent("connectionLost"), nil, nil, nil, "connectionLost")
        }
        terminal.write("  Sent recorded Vizio Home: \(outcome.label)\(outcome.replyMs.map { " (\($0) ms)" } ?? "").\n")
        if case .pairingRejected = outcome {
            connectionLost = true
            triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing during Return.")
            return (outcome, nil, nil, nil, "pairingRejected")
        }
        if case .uncertain = outcome {
            connectionLost = true
            if stopReason == nil { stopReason = "connectionLost" }
            return (outcome, nil, nil, nil, outcome.label)
        }
        if case .uncertain = outcome {
            connectionLost = true
            if stopReason == nil { stopReason = "connectionLost" }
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
            if homeWatch.interrupted == nil {
                await recordHomeReturnResult(succeeded: false)
            }
            return (outcome, nil, nil, nil, homeWatch.interrupted ?? "homeNotSeen")
        }

        // Optional wait while still paused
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
        let ret = await runAutoReturnFromHome(readings: &readings, extraSends: &extraSends)
        return (outcome, homeSeenMs, pausedClean, ret.liveMs, ret.interrupted)
    }

    /// Wait for the person to press Home on the TV remote, then end pause so normal automatic return opens Hafa TV.
    /// Never counts a slow Home press as a Home-return failure; asks again until Vizio Home is observed.
    private func waitForPersonHomeAndAutoReturn(
        readings: inout [ProbeReadingRecord],
        extraSends: inout [String]
    ) async -> (ok: Bool, liveMs: Int?, interrupted: String?, attemptedAutoReturn: Bool) {
        while !Task.isCancelled && !connectionLost && !stopRequested {
            terminal.write("  Ask the person to press Home on the TV remote now.\n")
            let start = monoNow()
            var sawHome = false
            while monoNow() - start < timing.homeReturnWaitSeconds {
                if Task.isCancelled || connectionLost || stopRequested {
                    return (false, nil, connectionLost ? "connectionLost" : "cancelled", false)
                }
                guard let r = await safeRead(since: start, phase: "waitHome") else { return (false, nil, "connectionLost", false) }
                appendReading(r, to: &readings)
                if r.readingClass == "home" || r.readingClass == "bootHome" {
                    sawHome = true
                    terminal.write("  Vizio Home observed (\(r.readingClass)). Ending pause for automatic return…\n")
                    break
                }
                if r.readingClass == "off" || r.readingClass == "otherInput" {
                    terminal.write("  [!] TV changed to \(r.readingClass) while waiting for Home.\n")
                    return (false, nil, r.readingClass, false)
                }
                if !(await safeSleep(ms: timing.pollIntervalMs)) {
                    return (false, nil, connectionLost ? "connectionLost" : "cancelled", false)
                }
            }
            if sawHome {
                let ret = await runAutoReturnFromHome(readings: &readings, extraSends: &extraSends)
                return (ret.ok, ret.liveMs, ret.interrupted, true)
            }
            terminal.write("  [!] Did not observe Vizio Home within \(Int(timing.homeReturnWaitSeconds)) s (not counted as a Home failure).\n")
            switch await askContinue("  Have the person press Home on the TV remote, then press Enter to wait again") {
            case .proceed: continue
            case .skip: return (false, nil, "homeNotSeen", false)
            case .stop: return (false, nil, "stopped", false)
            }
        }
        return (false, nil, connectionLost ? "connectionLost" : "cancelled", false)
    }

    private func recordHomeReturnResult(succeeded: Bool) async {
        if succeeded {
            homeReturnFailures = 0
            return
        }
        guard !Task.isCancelled && !connectionLost && !stopRequested else { return }
        homeReturnFailures += 1
        if homeReturnFailures >= 2 {
            terminal.write("  [!] Automatic return did not bring back live Hafa TV within \(Int(timing.launchWatchSeconds.rounded())) s on \(homeReturnFailures) tries in a row.\n")
            switch await askContinue("  Press Enter to keep going, s to continue, or q to stop the session") {
            case .proceed, .skip:
                homeReturnFailures = 0
            case .stop:
                if stopReason == nil || stopReason == "userStopped" {
                    stopReason = "homeReturnFailedTwice"
                }
                triggerImmediateStop(
                    reason: "homeReturnFailedTwice",
                    message: "Home failed to bring back Hafa TV in 2 tries. Stopping session."
                )
            }
        }
    }

    /// Guide person back to Hafa TV after a failed step so the next step starts from a known-good screen.
    private func recoverToHafaTVAfterFailure(note: String) async {
        guard !Task.isCancelled && !connectionLost && !stopRequested else { return }
        terminal.write("  [Known-good start] \(note) Returning to live Hafa TV before the next step.\n")
        var scratch: [ProbeReadingRecord] = []
        var extra: [String] = []
        _ = await ensureHafaTVLive(reason: "Have the person press Home so Hafa TV returns.", readings: &scratch, extraSends: &extra)
    }

    // MARK: - Steps 1, 2, 3, 4, 5, 6, G1, G2, 8, 8b, 9, optional 7

    private func runStep1() async {
        var step = initialStepRecord(code: "1", id: "step1", title: "Hafa TV steady reading")
        printStepHeader(
            code: "1", title: step.title, minutes: "1.5 min",
            personDoes: "Press Home on the TV remote if Hafa TV is not yet live with this session, let automatic return open Hafa TV, then watch for 20 seconds without touching the remote.",
            shouldSee: "Hafa TV opens with a live session and stays on screen cleanly for 20 seconds.",
            willSend: "Automatic return once from Vizio Home if Hafa TV is not yet live (nothing while observing for 20 s)."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var actionSent: String?
            var dispatchLabel = "none"
            var liveMs: Int?
            var setupReadings: [ProbeReadingRecord] = []
            var windowReadings: [ProbeReadingRecord] = []
            var extraSends: [String] = []
            var note: String?
            var stayedLive = false

            guard let pre = await preSendCheck(phase: "setup") else {
                let attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: [],
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                )
                step.attempts.append(attempt)
                step.status = "notProven"; upsertStep(step); return
            }
            appendReading(pre, to: &setupReadings)
            if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                dispatchLabel = "notSent(\(pre.readingClass))"
                note = pre.readingClass
            } else {
                // Step 1 requires a live signed session with this probe child.
                // Starting from Vizio Home or from a stale Hafa TV screen both go through Home + automatic return.
                if !(await tv.launcherLive()) {
                    actionSent = "autoReturn"
                    if pre.readingClass == "home" || pre.readingClass == "bootHome" {
                        terminal.write("  Vizio Home is showing (\(pre.readingClass)). Ending pause so automatic return opens Hafa TV…\n")
                        let ret = await runAutoReturnFromHome(readings: &setupReadings, extraSends: &extraSends)
                        liveMs = ret.liveMs
                        dispatchLabel = ret.ok ? "acceptedByTV" : (ret.interrupted ?? "notLive")
                        if !ret.ok { note = ret.interrupted ?? "notLive" }
                    } else {
                        terminal.write("  Hafa TV does not have a live signed session yet (TV reports \(pre.readingClass)).\n")
                        let ret = await waitForPersonHomeAndAutoReturn(readings: &setupReadings, extraSends: &extraSends)
                        liveMs = ret.liveMs
                        dispatchLabel = ret.ok ? "acceptedByTV" : (ret.interrupted ?? "notLive")
                        if !ret.ok { note = ret.interrupted ?? "notLive" }
                    }
                }

                if !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                    if await tv.launcherLive() {
                        terminal.write("  Hafa TV is live. Observing for \(Int(timing.step1ObserveSeconds.rounded())) s…\n")
                        let obs = await observeWindow(seconds: timing.step1ObserveSeconds, phase: "observe20s", requireLiveLauncher: true)
                        windowReadings = obs.readings
                        stayedLive = obs.stayedLive
                        if let inter = obs.interruptedReason { note = inter }
                        else if !stayedLive { note = "sessionDropped" }
                    } else {
                        note = "notLive"
                        terminal.write("  [!] Hafa TV does not have a live signed session. Cannot prove Step 1.\n")
                    }
                }
            }

            // Judge steadiness ONLY over the 20 s observation window, requiring a live signed session.
            let steady = note == nil && stayedLive && !windowReadings.isEmpty &&
                windowReadings.allSatisfy { $0.readingClass == "launcher" && $0.exactMatch } &&
                Set(windowReadings.map(\.shortFingerprint)).count == 1
            terminal.write("  Observed \(windowReadings.count) distinct reading(s) during 20 s; live & exact steady: \(steady ? "yes" : "NO").\n")

            var allReadings = setupReadings
            for r in windowReadings { appendReading(r, to: &allReadings) }

            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: actionSent, dispatchResult: dispatchLabel, replyMs: nil,
                matchMs: nil, homeSeenMs: nil, liveMs: liveMs, exactMatch: steady,
                pausedWaitClean: nil, readings: allReadings, screenObservations: nil,
                personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: liveMs != nil ? (note == nil) : nil,
                readingOnTestPage: nil, serverMetrics: nil, note: note,
                extraSends: extraSends.isEmpty ? nil : extraSends
            )
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            switch await askPersonSees() {
            case .screen(let sees):
                attempt.personSees = sees
                attachPersonSees(sees, to: &attempt.readings)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            switch await askAfterStep(question: "Did Hafa TV stay on screen cleanly for the full 20 seconds?",
                                      allowRepeat: attemptNo < 2) {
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
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    private func runStep2() async {
        var step = initialStepRecord(code: "2", id: "step2",
                                     title: "Open Jellyfin with OK (load, menu, 30 s play)")
        printStepHeader(
            code: "2", title: step.title, minutes: "2.5 min",
            personDoes: "On Hafa TV, press OK on Jellyfin. We will note the reading while it loads, in its menu, and during 30 s of play.",
            shouldSee: "Jellyfin loads, shows its menu, and plays a video for 30 seconds.",
            willSend: "Nothing (person uses the TV remote; tool ensures Hafa TV is live first and observes readings per screen)."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var screenObs: [ProbeScreenObservation] = []
            var extraSends: [String] = []
            var note: String?

            // Step 2 needs Hafa TV live before the person presses OK on Jellyfin.
            let liveCheck = await ensureHafaTVLive(reason: "Step 2 starts from Hafa TV.",
                                                   readings: &readings, extraSends: &extraSends)
            if connectionLost || Task.isCancelled || stopRequested {
                var attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: liveCheck.attemptedAutoReturn ? "autoReturn" : nil,
                    dispatchResult: liveCheck.attemptedAutoReturn && connectionLost ? "connectionLost" : "none",
                    replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                    note: liveCheck.note ?? "connectionLost",
                    extraSends: extraSends.isEmpty ? nil : extraSends
                )
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus(); upsertStep(step); return
            }
            if !liveCheck.ok {
                note = liveCheck.note ?? "hafaTVNotLive"
                terminal.write("  [!] Hafa TV is not live (\(note!)). Cannot start Step 2 cleanly.\n")
            }

            if note == nil {
                // 2a: Loading screen
                terminal.write("  Have the person press OK on Jellyfin.\n")
                switch await askContinue("  Press Enter while Jellyfin is loading (or when it starts opening)") {
                case .proceed: break
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
                if let rLoad = await safeRead(phase: "loading") {
                    var r = rLoad
                    switch await askPersonSees(context: "While loading, what does the person see?") {
                    case .screen(let sees):
                        r.personSees = sees
                        appendReading(r, to: &readings)
                        screenObs.append(ProbeScreenObservation(phase: "loading", personSees: sees, reading: r))
                    case .skip:
                        step.status = "notProven"; upsertStep(step); return
                    case .stop:
                        step.status = interruptedStatus(); upsertStep(step); return
                    }
                }
                if connectionLost || Task.isCancelled || stopRequested {
                    let attempt = ProbeAttemptRecord(
                        attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: screenObs, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                    )
                    step.attempts.append(attempt)
                    step.status = interruptedStatus(); upsertStep(step); return
                }

                // 2b: Menu screen
                switch await askContinue("  Press Enter once Jellyfin's menu is on screen") {
                case .proceed: break
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
                if let rMenu = await safeRead(phase: "menu") {
                    var r = rMenu
                    switch await askPersonSees(context: "In Jellyfin's menu, what does the person see?") {
                    case .screen(let sees):
                        r.personSees = sees
                        appendReading(r, to: &readings)
                        screenObs.append(ProbeScreenObservation(phase: "menu", personSees: sees, reading: r))
                    case .skip:
                        step.status = "notProven"; upsertStep(step); return
                    case .stop:
                        step.status = interruptedStatus(); upsertStep(step); return
                    }
                }
                if connectionLost || Task.isCancelled || stopRequested {
                    let attempt = ProbeAttemptRecord(
                        attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: screenObs, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                    )
                    step.attempts.append(attempt)
                    step.status = interruptedStatus(); upsertStep(step); return
                }

                // 2c: 30 s of playback
                switch await askContinue("  Have the person play a video in Jellyfin, then press Enter") {
                case .proceed: break
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
                terminal.write("  Observing TV readings during \(Int(timing.step2ObserveSeconds.rounded())) s of playback…\n")
                let obs = await observeWindow(seconds: timing.step2ObserveSeconds, phase: "playing")
                for r in obs.readings { appendReading(r, to: &readings) }
                if let inter = obs.interruptedReason { note = inter }
            }

            let menuAndPlay = readings.filter { $0.phase == "menu" || $0.phase == "playing" }
            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                liveMs: nil, exactMatch: note == nil && !menuAndPlay.isEmpty && menuAndPlay.allSatisfy { $0.readingClass == "jellyfin" },
                pausedWaitClean: nil, readings: readings, screenObservations: screenObs,
                personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note,
                extraSends: extraSends.isEmpty ? nil : extraSends
            )
            if connectionLost || Task.isCancelled || stopRequested {
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let playSees: String
            switch await askPersonSees(context: "During playback, what did the person see?") {
            case .screen(let s): playSees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = playSees
            attachPersonSees(playSees, to: &attempt.readings)
            attempt.screenObservations?.append(ProbeScreenObservation(phase: "playing", personSees: playSees, reading: attempt.readings.last(where: { $0.phase == "playing" }) ?? attempt.readings.last))
            switch await askAfterStep(question: "Did Jellyfin open from Hafa TV and play video for 30 s?",
                                      allowRepeat: attemptNo < 2) {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                if yn == "y" && playSees == "Jellyfin" {
                    completedStep2InThisRun = true
                }
                upsertStep(step); return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    private func runStep3() async {
        var step = initialStepRecord(code: "3", id: "step3", title: "Launch YouTube while Jellyfin plays (J5)")
        printStepHeader(
            code: "3", title: step.title, minutes: "1.5 min",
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
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            var prepReadings: [ProbeReadingRecord] = []
            var prepExtra: [String] = []
            // On a resume (--from 3), open Jellyfin from live Hafa TV first.
            let needsResumeJellyfinOpen = attemptNo == 1 && (resumedFromExisting || startFromStepCode?.lowercased() == "3") && !completedStep2InThisRun
            if needsResumeJellyfinOpen {
                let liveCheck = await ensureHafaTVLive(reason: "Resuming at Step 3: open Jellyfin from live Hafa TV first.",
                                                       readings: &prepReadings, extraSends: &prepExtra)
                if connectionLost || Task.isCancelled || stopRequested {
                    if liveCheck.attemptedAutoReturn {
                        var attempt = ProbeAttemptRecord(
                            attempt: step.attempts.count + 1, subLabel: nil, startedAt: Self.isoNow(), finishedAt: Self.isoNow(),
                            actionSent: "autoReturn", dispatchResult: connectionLost ? "connectionLost" : "none",
                            replyMs: nil, matchMs: nil, homeSeenMs: nil, liveMs: nil, exactMatch: false,
                            pausedWaitClean: nil, readings: prepReadings, screenObservations: nil,
                            personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                            homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                            note: liveCheck.note ?? "connectionLost",
                            extraSends: prepExtra.isEmpty ? nil : prepExtra
                        )
                        await askPersonSeesIfReplyLost(&attempt)
                        step.attempts.append(attempt)
                    }
                    step.status = interruptedStatus(); upsertStep(step); return
                }
                if liveCheck.ok {
                    switch await askContinue("  Have the person press OK on Jellyfin from Hafa TV and start playing a video, then press Enter") {
                    case .proceed: break
                    case .skip: step.status = "notProven"; upsertStep(step); return
                    case .stop: step.status = interruptedStatus(); upsertStep(step); return
                    }
                }
            } else if attemptNo > 1 {
                switch await askContinue("  Make sure Jellyfin is playing on the TV before repeating Step 3, then press Enter") {
                case .proceed: break
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
            }

            // Require the person to confirm Jellyfin (4) is on the TV right now BEFORE sending YouTube.
            let preSees: String
            switch await askPersonSees(context: "What's on the TV now (just before sending YouTube)?") {
            case .screen(let s): preSees = s
            case .skip: step.status = "notProven"; upsertStep(step); return
            case .stop: step.status = interruptedStatus(); upsertStep(step); return
            }

            var attempt: ProbeAttemptRecord
            if preSees != "Jellyfin" {
                let started = Self.isoNow()
                terminal.write("  [!] Refused: person sees \(preSees), not Jellyfin (4). Nothing was sent.\n")
                terminal.write("      How to fix: Have the person press Home so Hafa TV opens, press OK on Jellyfin, and start playing a video first.\n")
                var refusedReadings = prepReadings
                let preRead = await preSendCheck(phase: "beforeSend")
                if let preRead { appendReading(preRead, to: &refusedReadings) }
                attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "notSent(personSees:\(preSees))", replyMs: nil, matchMs: nil,
                    homeSeenMs: nil, liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: refusedReadings,
                    screenObservations: [ProbeScreenObservation(phase: "beforeSend", personSees: preSees, reading: preRead)],
                    personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                    note: "personSeesNotJellyfin",
                    extraSends: prepExtra.isEmpty ? nil : prepExtra
                )
            } else {
                attempt = await runSingleNativeLaunch(
                    app: .youtube,
                    attemptNo: step.attempts.count + 1,
                    subLabel: nil,
                    expectedStart: "Jellyfin playing",
                    howToFixStart: "Have the person press Home so Hafa TV opens, press OK on Jellyfin, and start playing a video first.",
                    isValidStart: { pre, live in
                        pre.readingClass == "jellyfin" || pre.readingClass == "web" ||
                            (pre.readingClass == "launcher" && !live)
                    }
                )
                if !prepReadings.isEmpty {
                    attempt.readings = prepReadings + attempt.readings
                }
                if !prepExtra.isEmpty {
                    attempt.extraSends = prepExtra + (attempt.extraSends ?? [])
                }
                let beforeRead = attempt.readings.first(where: { $0.phase == "beforeSend" }) ?? attempt.readings.first
                var obs = attempt.screenObservations ?? []
                obs.append(ProbeScreenObservation(phase: "beforeSend", personSees: preSees, reading: beforeRead))
                attempt.screenObservations = obs
            }
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let sees: String
            switch await askPersonSees() {
            case .screen(let s): sees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did YouTube open over Jellyfin within 10 s?",
                                      allowRepeat: attemptNo < 2) {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step)
                if yn != "y" || sees != "the app" || attempt.exactMatch != true || preSees != "Jellyfin" {
                    terminal.write("  [Known-good start] Step 3 did not pass. Have the person open YouTube with the TV remote so Step 4 has a good start.\n")
                }
                return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    private func runStep4() async {
        var step = initialStepRecord(code: "4", id: "step4",
                                     title: "YouTube 60 s play, then Return via Vizio Home")
        printStepHeader(
            code: "4", title: step.title, minutes: "2.5 min",
            personDoes: "Play any YouTube video for 60 seconds, then watch Return go to Vizio Home and bring Hafa TV back.",
            shouldSee: "Video plays 60 s; Vizio Home appears, then Hafa TV opens automatically.",
            willSend: "Recorded Vizio Home ONCE, then when it shows end pause so automatic return opens Hafa TV."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            switch await askContinue("  Press Enter once a YouTube video is playing") {
            case .proceed: break
            case .skip: step.status = "notProven"; upsertStep(step); return
            case .stop: step.status = interruptedStatus(); upsertStep(step); return
            }

            var readings: [ProbeReadingRecord] = []
            var screenObs: [ProbeScreenObservation] = []
            var extraSends: [String] = []
            var dispatchLabel = "none"
            var replyMs: Int?
            var homeSeenMs: Int?
            var pausedClean: Bool?
            var liveMs: Int?
            var note: String?
            var sentHome = false

            // Check starting screen before observing / sending (first try and repeat alike).
            let preStart = await checkStartingScreen(
                expected: "YouTube playing",
                howToFix: "Have the person open YouTube with the TV remote and start playing a video first.",
                phase: "beforeStart",
                isTargetAlreadyShowing: { pre, live in
                    pre.readingClass == "home" || pre.readingClass == "bootHome" ||
                        (pre.readingClass == "launcher" && live)
                },
                isValidStart: { pre, _ in
                    pre.readingClass == "recordedApp" && pre.recordedApp == NativeApp.youtube.rawValue
                }
            )

            switch preStart {
            case .connectionLost:
                let attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                )
                step.attempts.append(attempt)
                step.status = interruptedStatus(); upsertStep(step); return
            case .refused(let pre, let label, let reason):
                appendReading(pre, to: &readings)
                dispatchLabel = label
                note = reason
            case .ok(let pre):
                appendReading(pre, to: &readings)
                terminal.write("  Observing YouTube reading for \(Int(timing.step4ObserveSeconds.rounded())) s…\n")
                let obs = await observeWindow(seconds: timing.step4ObserveSeconds, phase: "youtube60s")
                for r in obs.readings { appendReading(r, to: &readings) }
                let ytObs = obs.readings.filter { $0.recordedApp == NativeApp.youtube.rawValue }
                let fpCount = Set(ytObs.map(\.shortFingerprint)).count
                let slotCount = Set(ytObs.map(\.slotShortFingerprint)).count
                terminal.write("  YouTube playback distinct full fingerprints: \(fpCount), slot fingerprints: \(slotCount) (recorded only; loosens nothing).\n")
                if let inter = obs.interruptedReason { note = inter }

                if connectionLost || Task.isCancelled || stopRequested {
                    let attempt = ProbeAttemptRecord(
                        attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note ?? "connectionLost"
                    )
                    step.attempts.append(attempt)
                    step.status = interruptedStatus()
                    upsertStep(step); return
                }
                let playSees: String
                switch await askPersonSees(context: "After 60 s of playback, what does the person see?") {
                case .screen(let s): playSees = s
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
                attachPersonSees(playSees, to: &readings)
                screenObs.append(ProbeScreenObservation(phase: "youtube60s", personSees: playSees,
                                                        reading: readings.last(where: { $0.phase == "youtube60s" }) ?? readings.last))

                if note == nil {
                    let preReturn = await checkStartingScreen(
                        expected: "YouTube playing",
                        howToFix: "Have the person open YouTube with the TV remote and play a video before testing Return.",
                        phase: "beforeReturn",
                        isTargetAlreadyShowing: { r, live in
                            r.readingClass == "home" || r.readingClass == "bootHome" ||
                                (r.readingClass == "launcher" && live)
                        },
                        isValidStart: { r, _ in
                            r.readingClass == "recordedApp" && r.recordedApp == NativeApp.youtube.rawValue
                        }
                    )
                    switch preReturn {
                    case .connectionLost:
                        let attempt = ProbeAttemptRecord(
                            attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                            actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                            liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                            screenObservations: screenObs, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                            homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                        )
                        step.attempts.append(attempt)
                        step.status = interruptedStatus(); upsertStep(step); return
                    case .refused(let r, let label, let reason):
                        appendReading(r, to: &readings)
                        dispatchLabel = label
                        note = reason
                    case .ok:
                        sentHome = true
                        let ret = await runReturnViaRecordedHome(pausedWaitSeconds: 0, readings: &readings, extraSends: &extraSends)
                        dispatchLabel = ret.note == "connectionLost" ? "connectionLost" : ret.dispatch.label
                        replyMs = ret.dispatch.replyMs
                        homeSeenMs = ret.homeSeenMs
                        pausedClean = ret.pausedClean
                        liveMs = ret.liveMs
                        if let n = ret.note { note = n }
                    }
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentHome ? "home" : nil, dispatchResult: dispatchLabel, replyMs: replyMs,
                matchMs: liveMs, homeSeenMs: homeSeenMs, liveMs: liveMs,
                exactMatch: sentHome && homeSeenMs != nil && liveMs != nil,
                pausedWaitClean: pausedClean, readings: readings, screenObservations: screenObs.isEmpty ? nil : screenObs,
                personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: sentHome ? (liveMs != nil) : nil,
                readingOnTestPage: nil, serverMetrics: nil, note: note,
                extraSends: extraSends.isEmpty ? nil : extraSends
            )
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let endSees: String
            switch await askPersonSees(context: "After Return finished, what does the person see?") {
            case .screen(let s): endSees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = endSees
            attachPersonSees(endSees, to: &attempt.readings)
            if attempt.screenObservations == nil { attempt.screenObservations = [] }
            attempt.screenObservations?.append(ProbeScreenObservation(phase: "afterReturn", personSees: endSees, reading: attempt.readings.last))

            switch await askAfterStep(question: "Did Return go to Vizio Home and bring Hafa TV back cleanly?",
                                      allowRepeat: attemptNo < 2) {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step)
                if yn != "y" || endSees != "Hafa TV" || attempt.exactMatch != true {
                    await recoverToHafaTVAfterFailure(note: "Step 4 Return did not pass.")
                }
                return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    private func runStep5() async {
        var step = initialStepRecord(code: "5", id: "step5",
                                     title: "Launch Disney+, Hulu, Peacock, Netflix in turn")
        printStepHeader(
            code: "5", title: step.title, minutes: "4.5 min",
            personDoes: "Watch Disney+, Hulu, Peacock, and Netflix open one at a time. (Spotify is never launched.) If an app fails, press Home so the next test starts from Hafa TV.",
            shouldSee: "Each app opens within 10 seconds with its exact recorded reading.",
            willSend: "Each recorded app's launch command ONCE per app (10 s limit, 1 repeat allowed)."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        for (appIndex, app) in Self.step5Apps.enumerated() {
            if Task.isCancelled || connectionLost || stopRequested || saveFailed { break }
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
            let priorAppDone = existingStep(id: "step5")?.attempts.contains(where: {
                $0.subLabel == app.rawValue && $0.personAnswer != nil
            }) == true
            switch await askBeforeStep() {
            case .skip:
                if !priorAppDone {
                    step.attempts.append(ProbeAttemptRecord(
                        attempt: 1, subLabel: app.rawValue, startedAt: Self.isoNow(), finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: nil, pausedWaitClean: nil, readings: [],
                        screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "notProven"
                    ))
                    upsertStep(step)
                }
                continue
            case .stop:
                step.status = interruptedStatus(); upsertStep(step); return
            case .run: break
            }

            // Before the first app (Disney+), ensure Hafa TV is live if TV is on Vizio Home or a non-live Hafa TV page.
            if appIndex == 0 {
                var prepReadings: [ProbeReadingRecord] = []
                var prepExtra: [String] = []
                var prepAutoReturn = false
                if let peek = await safeRead() {
                    let isDeadLauncher: Bool
                    if peek.readingClass == "launcher" {
                        isDeadLauncher = !(await tv.launcherLive())
                    } else {
                        isDeadLauncher = false
                    }
                    let needsPrep = peek.readingClass == "home" ||
                        peek.readingClass == "bootHome" ||
                        isDeadLauncher
                    if needsPrep {
                        let liveCheck = await ensureHafaTVLive(reason: "Step 5 starts from Hafa TV.",
                                                               readings: &prepReadings, extraSends: &prepExtra)
                        prepAutoReturn = liveCheck.attemptedAutoReturn
                    }
                }
                if connectionLost || Task.isCancelled || stopRequested {
                    if prepAutoReturn {
                        var attempt = ProbeAttemptRecord(
                            attempt: 1, subLabel: app.rawValue, startedAt: Self.isoNow(), finishedAt: Self.isoNow(),
                            actionSent: "autoReturn", dispatchResult: connectionLost ? "connectionLost" : "none",
                            replyMs: nil, matchMs: nil, homeSeenMs: nil, liveMs: nil, exactMatch: false,
                            pausedWaitClean: nil, readings: prepReadings, screenObservations: nil,
                            personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                            homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                            note: "connectionLost", extraSends: prepExtra.isEmpty ? nil : prepExtra
                        )
                        await askPersonSeesIfReplyLost(&attempt)
                        step.attempts.append(attempt)
                    }
                    step.status = interruptedStatus(); upsertStep(step); return
                }
            }

            var subAttempt = 0
            appLoop: while !Task.isCancelled && !connectionLost && !stopRequested {
                subAttempt += 1
                var attempt = await runSingleNativeLaunch(
                    app: app,
                    attemptNo: subAttempt,
                    subLabel: app.rawValue,
                    expectedStart: "Hafa TV or another known-good app (not \(app.rawValue))",
                    howToFixStart: "Have the person press Home so Hafa TV returns before trying \(app.rawValue) again.",
                    isValidStart: { pre, live in
                        if pre.readingClass == "launcher" && pre.exactMatch && live { return true }
                        if pre.readingClass == "recordedApp" && pre.recordedApp != app.rawValue { return true }
                        return false
                    }
                )
                if connectionLost || Task.isCancelled || stopRequested {
                    await askPersonSeesIfReplyLost(&attempt)
                    step.attempts.append(attempt)
                    step.status = interruptedStatus()
                    upsertStep(step); return
                }
                let sees: String
                switch await askPersonSees() {
                case .screen(let s): sees = s
                case .skip:
                    if !priorAppDone {
                        attempt.note = "notProven"; step.attempts.append(attempt); upsertStep(step)
                    }
                    break appLoop
                case .stop:
                    step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
                }
                attempt.personSees = sees
                attachPersonSees(sees, to: &attempt.readings)
                let canRepeat = subAttempt < 2
                switch await askAfterStep(question: "Did \(app.rawValue) open cleanly within 10 s?", allowRepeat: canRepeat) {
                case .answer(let yn):
                    attempt.personAnswer = yn
                    step.attempts.append(attempt)
                    upsertStep(step)
                    let passed = yn == "y" && sees == "the app" && attempt.exactMatch == true && (attempt.matchMs ?? 999_999) <= 10_000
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
                    if !priorAppDone {
                        attempt.note = "notProven"; step.attempts.append(attempt); upsertStep(step)
                    }
                case .stop:
                    step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
                }
                break
            }
        }

        step.status = Task.isCancelled ? "aborted" : connectionLost ? "notProven" : stopRequested ? "aborted" : "completed"
        upsertStep(step)
    }

    private func runSingleNativeLaunch(
        app: NativeApp,
        attemptNo: Int,
        subLabel: String?,
        expectedStart: String,
        howToFixStart: String,
        isValidStart: (ProbeReadingRecord, Bool) -> Bool
    ) async -> ProbeAttemptRecord {
        let started = Self.isoNow()
        var readings: [ProbeReadingRecord] = []
        let check = await checkStartingScreen(
            expected: expectedStart,
            howToFix: howToFixStart,
            phase: "beforeSend",
            isTargetAlreadyShowing: { pre, _ in
                pre.readingClass == "recordedApp" && pre.recordedApp == app.rawValue
            },
            isValidStart: isValidStart
        )
        switch check {
        case .connectionLost:
            return ProbeAttemptRecord(
                attempt: attemptNo, subLabel: subLabel, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: [],
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
            )
        case .refused(let pre, let label, let reason):
            appendReading(pre, to: &readings)
            return ProbeAttemptRecord(
                attempt: attemptNo, subLabel: subLabel, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: nil, dispatchResult: label, replyMs: nil, matchMs: nil,
                homeSeenMs: nil, liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: reason
            )
        case .ok(let pre):
            appendReading(pre, to: &readings)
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
        if case .uncertain = outcome {
            connectionLost = true
            if stopReason == nil { stopReason = "connectionLost" }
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
        var step = initialStepRecord(code: "6", id: "step6",
                                     title: "Return from \(appLabel) + arrow on Hafa TV")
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
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            if needsRemoteYouTube && attemptNo == 1 {
                switch await askContinue("  No app in Step 5 opened. Have the person open YouTube with the TV remote first, then press Enter") {
                case .proceed: break
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
            } else if attemptNo > 1 {
                switch await askContinue("  Before repeating Step 6, have the person open \(appLabel) with the TV remote, then press Enter") {
                case .proceed: break
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
            }
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var extraSends: [String] = []
            var dispatchLabel = "none"
            var replyMs: Int?
            var homeSeenMs: Int?
            var liveMs: Int?
            var note: String?
            var sentHome = false

            let check = await checkStartingScreen(
                expected: "a recorded app (\(appLabel))",
                howToFix: "Have the person open \(appLabel) with the TV remote first.",
                phase: "beforeReturn",
                isTargetAlreadyShowing: { pre, _ in
                    pre.readingClass == "home" || pre.readingClass == "bootHome" || pre.readingClass == "launcher"
                },
                isValidStart: { pre, _ in
                    pre.readingClass == "recordedApp"
                }
            )
            switch check {
            case .connectionLost:
                let attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: lastOpenedStep5App?.rawValue ?? "YouTube(remote)",
                    startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                )
                step.attempts.append(attempt)
                step.status = interruptedStatus(); upsertStep(step); return
            case .refused(let pre, let label, let reason):
                appendReading(pre, to: &readings)
                dispatchLabel = label
                note = reason
            case .ok(let pre):
                appendReading(pre, to: &readings)
                sentHome = true
                let ret = await runReturnViaRecordedHome(pausedWaitSeconds: 0, readings: &readings, extraSends: &extraSends)
                dispatchLabel = ret.note == "connectionLost" ? "connectionLost" : ret.dispatch.label
                replyMs = ret.dispatch.replyMs
                homeSeenMs = ret.homeSeenMs
                liveMs = ret.liveMs
                note = ret.note
            }

            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: lastOpenedStep5App?.rawValue ?? "YouTube(remote)",
                startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentHome ? "home" : nil, dispatchResult: dispatchLabel, replyMs: replyMs,
                matchMs: liveMs, homeSeenMs: homeSeenMs, liveMs: liveMs,
                exactMatch: sentHome && homeSeenMs != nil && liveMs != nil, pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: sentHome ? (liveMs != nil) : nil, readingOnTestPage: nil, serverMetrics: nil,
                note: note, extraSends: extraSends.isEmpty ? nil : extraSends
            )
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let sees: String
            switch await askPersonSees() {
            case .screen(let s): sees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did Hafa TV return cleanly and did pressing an arrow move the highlight?",
                                      allowRepeat: attemptNo < 2) {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step)
                if yn != "y" || sees != "Hafa TV" || attempt.exactMatch != true {
                    await recoverToHafaTVAfterFailure(note: "Step 6 Return did not pass.")
                }
                return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    private func runStepG1() async {
        var step = initialStepRecord(code: "G1", id: "stepG1",
                                     title: "Test page via Hafa TV handoff (keys, text, SSE & 100 ms fetch, Home return)")
        printStepHeader(
            code: "G1", title: step.title, minutes: "3.5 min",
            personDoes: "1) Watch Hafa TV move to the test page.\n  2) Check `å ñ ǻ '` and press Left, Right, Up, Down, OK (save Back for last).\n  3) Refresh/open the phone link and scribble in Phase 1 (SSE), then Phase 2 (100 ms fetch).\n  4) Press Back LAST, then press Home when asked.",
            shouldSee: "Test page loads with `å ñ ǻ '` and SVG, keys appear, phone lines draw live in both modes, and Home brings Hafa TV back.",
            willSend: "One signed heartbeat handoff (`location.replace`) to the throwaway test page; after Home, ends pause for automatic return."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var screenObs: [ProbeScreenObservation] = []
            var extraSends: [String] = []
            var note: String?
            var dispatchLabel = "notSent"
            var handoffSent = false
            var handoffAttempted = false
            var readingOnTestPage: ProbeReadingRecord?
            var metrics = ProbeServerMetrics()
            var chamorroAnswer: String?
            var sseDrawAnswer: String?
            var fetchDrawAnswer: String?
            var homeBack: Bool?
            var homeButtonNotTested = false

            // Check starting screen first: refuse if off/otherInput or if testPage is already showing.
            guard let initialPre = await preSendCheck(phase: "beforeHandoff") else {
                let attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: "handoff", startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: [],
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                )
                step.attempts.append(attempt)
                step.status = interruptedStatus(); upsertStep(step); return
            }
            if initialPre.readingClass == "off" || initialPre.readingClass == "otherInput" {
                appendReading(initialPre, to: &readings)
                dispatchLabel = "notSent(\(initialPre.readingClass))"
                note = initialPre.readingClass
            } else if initialPre.readingClass == "testPage" {
                appendReading(initialPre, to: &readings)
                dispatchLabel = "notSent(targetAlreadyShowing)"
                note = "targetAlreadyShowing"
                terminal.write("  [!] Refused: test page is already showing. Nothing was sent.\n")
                terminal.write("      How to fix: Have the person press Home so Hafa TV returns first.\n")
            } else {
                // Step G1 needs Hafa TV live before triggering handoff.
                let liveCheck = await ensureHafaTVLive(reason: "Step G1 starts from live Hafa TV.",
                                                       readings: &readings, extraSends: &extraSends)
                if connectionLost || Task.isCancelled || stopRequested {
                    var attempt = ProbeAttemptRecord(
                        attempt: step.attempts.count + 1, subLabel: "handoff", startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: liveCheck.attemptedAutoReturn ? "autoReturn" : nil,
                        dispatchResult: liveCheck.attemptedAutoReturn && connectionLost ? "connectionLost" : "none",
                        replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                        note: liveCheck.note ?? "connectionLost",
                        extraSends: extraSends.isEmpty ? nil : extraSends
                    )
                    await askPersonSeesIfReplyLost(&attempt)
                    step.attempts.append(attempt)
                    step.status = interruptedStatus(); upsertStep(step); return
                }
                if !liveCheck.ok {
                    dispatchLabel = "notSent(hafaTVNotLive)"
                    note = liveCheck.note ?? "hafaTVNotLive"
                }
            }

            if note == nil {
                // Reading 1 of 3: before handoff
                guard let preBefore = await safeRead(phase: "beforeHandoff") else {
                    let attempt = ProbeAttemptRecord(
                        attempt: step.attempts.count + 1, subLabel: "handoff", startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                    )
                    step.attempts.append(attempt)
                    step.status = interruptedStatus(); upsertStep(step); return
                }
                appendReading(preBefore, to: &readings)
                screenObs.append(ProbeScreenObservation(phase: "beforeHandoff", personSees: "Hafa TV", reading: preBefore))

                let startInfo: ProbeServerStartInfo
                do {
                    startInfo = try await server.start(mode: .handoff)
                } catch {
                    terminal.write("  [!] Failed to start throwaway HTTPS probe server.\n")
                    note = "serverStartFailed"
                    step.attempts.append(ProbeAttemptRecord(
                        attempt: step.attempts.count + 1, subLabel: "handoff", startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: screenObs, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note
                    ))
                    step.status = "completed"; upsertStep(step); return
                }

                handoffAttempted = true
                do {
                    handoffSent = try await tv.triggerProbeHandoff()
                } catch {
                    connectionLost = true
                    if stopReason == nil { stopReason = "connectionLost" }
                    dispatchLabel = "connectionLost"
                    note = "connectionLost"
                    terminal.write("  [!] TV connection lost during Hafa TV handoff. Never retried.\n")
                }

                if handoffSent && !connectionLost && !Task.isCancelled {
                    dispatchLabel = "acceptedByTV"
                    terminal.write("  Hafa TV handoff sent (location.replace -> \(startInfo.tvUrl)).\n")
                    if let phoneUrl = startInfo.phoneUrl {
                        terminal.write("  ONE-TIME PHONE LINK (open/refresh on one phone): \(phoneUrl)\n")
                    }
                    if let onReady = onRehearsalServerReady {
                        await onReady(.handoff, startInfo)
                    }
                    let waitStart = monoNow()
                    while monoNow() - waitStart < timing.handoffWaitSeconds {
                        if Task.isCancelled || connectionLost || stopRequested { break }
                        metrics = await server.snapshot()
                        if metrics.tvLoaded { break }
                        if let r = await safeRead(since: waitStart, phase: "handoffWait") {
                            appendReading(r, to: &readings)
                            if r.readingClass == "off" || r.readingClass == "otherInput" {
                                note = r.readingClass; break
                            }
                        } else { break }
                        if !(await safeSleep(ms: timing.pollIntervalMs)) { break }
                    }

                    // Reading 2 of 3: ALWAYS read again AFTER the page has loaded.
                    if !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                        metrics = await server.snapshot()
                        if let rAfterLoad = await safeRead(since: waitStart, phase: "afterLoad") {
                            appendReading(rAfterLoad, to: &readings)
                            readingOnTestPage = rAfterLoad
                            screenObs.append(ProbeScreenObservation(phase: "afterLoad", personSees: "testPage", reading: rAfterLoad))
                            if rAfterLoad.readingClass == "off" || rAfterLoad.readingClass == "otherInput" {
                                note = rAfterLoad.readingClass
                            }
                        }
                    }

                    if !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                        terminal.write("  TV page loaded: \(metrics.tvLoaded ? "yes" : "no"), UA: \(metrics.userAgent ?? "(none)")\n")
                        terminal.write("  Capabilities: ES=\(metrics.capabilities.eventSource) SSE=\(metrics.capabilities.sseConnected) Canvas=\(metrics.capabilities.canvas) SVG=\(metrics.capabilities.svg) fetch=\(metrics.capabilities.fetch) rAF=\(metrics.capabilities.requestAnimationFrame)\n")
                        if let r = readingOnTestPage {
                            terminal.write("  TV reading after page load: class=\(r.readingClass) exact=\(r.exactMatch) [fp:\(r.shortFingerprint)]\n")
                        }
                        switch await ask("  Do `å ñ ǻ '` draw properly on the TV?", kind: .yesNo(allowRepeat: false)) {
                        case .yes: chamorroAnswer = "y"
                        case .no: chamorroAnswer = "n"
                        case .skip:
                            _ = await server.stop()
                            step.status = "notProven"; upsertStep(step); return
                        default:
                            _ = await server.stop()
                            step.status = interruptedStatus(); upsertStep(step); return
                        }
                        switch await askContinue("  Have the person press Left, Right, Up, Down, OK (save Back for last) and scribble in Phase 1 (SSE), then press Enter to switch to 100 ms fetch") {
                        case .proceed: break
                        case .skip:
                            _ = await server.stop()
                            step.status = "notProven"; upsertStep(step); return
                        case .stop:
                            _ = await server.stop()
                            step.status = interruptedStatus(); upsertStep(step); return
                        }
                        switch await ask("  Did lines appear live on the TV during Phase 1 (SSE)?", kind: .yesNo(allowRepeat: false)) {
                        case .yes: sseDrawAnswer = "y"
                        case .no: sseDrawAnswer = "n"
                        case .skip:
                            _ = await server.stop()
                            step.status = "notProven"; upsertStep(step); return
                        default:
                            _ = await server.stop()
                            step.status = interruptedStatus(); upsertStep(step); return
                        }
                        try? await server.switchToPoll()
                        terminal.write("  Switched to Phase 2 (100 ms fetch). Have the person scribble again on the phone.\n")
                        if let onPoll = onRehearsalPollReady {
                            await onPoll(startInfo)
                        }
                        switch await askContinue("  Press Enter when done scribbling in Phase 2 (100 ms fetch)") {
                        case .proceed: break
                        case .skip:
                            _ = await server.stop()
                            step.status = "notProven"; upsertStep(step); return
                        case .stop:
                            _ = await server.stop()
                            step.status = interruptedStatus(); upsertStep(step); return
                        }
                        switch await ask("  Did lines appear live on the TV during Phase 2 (100 ms fetch)?", kind: .yesNo(allowRepeat: false)) {
                        case .yes: fetchDrawAnswer = "y"
                        case .no: fetchDrawAnswer = "n"
                        case .skip:
                            _ = await server.stop()
                            step.status = "notProven"; upsertStep(step); return
                        default:
                            _ = await server.stop()
                            step.status = interruptedStatus(); upsertStep(step); return
                        }

                        // Reading 3 of 3: read again at the end of G1 (before Back / stopping server).
                        if let rAtEnd = await safeRead(since: waitStart, phase: "atEnd") {
                            appendReading(rAtEnd, to: &readings)
                            screenObs.append(ProbeScreenObservation(phase: "atEnd", personSees: "testPage", reading: rAtEnd))
                            terminal.write("  TV reading at end of G1: class=\(rAtEnd.readingClass) exact=\(rAtEnd.exactMatch) [fp:\(rAtEnd.shortFingerprint)]\n")
                        }
                        if !connectionLost && !Task.isCancelled && !stopRequested {
                            // Ask for Back LAST so if Back exits the browser on Vizio, all scribbling & readings are already saved.
                            switch await askContinue("  Now have the person press Back on the TV remote (saved for last), then press Enter") {
                            case .proceed: break
                            case .skip:
                                _ = await server.stop()
                                step.status = "notProven"; upsertStep(step); return
                            case .stop:
                                _ = await server.stop()
                                step.status = interruptedStatus(); upsertStep(step); return
                            }
                            // Read after Back: if Back already exited to Vizio Home, do NOT credit Home button.
                            if let rAfterBack = await safeRead(since: waitStart, phase: "afterBack") {
                                appendReading(rAfterBack, to: &readings)
                                screenObs.append(ProbeScreenObservation(phase: "afterBack", personSees: "afterBack", reading: rAfterBack))
                                if rAfterBack.readingClass == "home" || rAfterBack.readingClass == "bootHome" {
                                    homeButtonNotTested = true
                                    terminal.write("  [!] Back already exited to Vizio Home (\(rAfterBack.readingClass)). Recording Home button as not tested.\n")
                                }
                            }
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
                    if homeButtonNotTested {
                        terminal.write("  Home button not tested (Back already landed on Vizio Home). Bringing Hafa TV back via automatic return…\n")
                        let ret = await runAutoReturnFromHome(readings: &readings, extraSends: &extraSends)
                        if ret.interrupted == "connectionLost" {
                            dispatchLabel = "connectionLost"
                            note = "connectionLost"
                        }
                        homeBack = nil
                    } else {
                        let ret = await waitForPersonHomeAndAutoReturn(readings: &readings, extraSends: &extraSends)
                        if ret.interrupted == "connectionLost" && ret.attemptedAutoReturn {
                            dispatchLabel = "connectionLost"
                            note = "connectionLost"
                        }
                        homeBack = ret.ok
                        terminal.write("  Home brought Hafa TV back: \(homeBack == true ? "yes" : "NO").\n")
                    }
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: "handoff", startedAt: started, finishedAt: Self.isoNow(),
                actionSent: (handoffSent || handoffAttempted) ? "probeHandoff" : nil,
                dispatchResult: dispatchLabel,
                replyMs: nil, matchMs: nil, homeSeenMs: nil, liveMs: nil,
                exactMatch: handoffSent && metrics.tvLoaded && homeBack == true && !homeButtonNotTested, pausedWaitClean: nil,
                readings: readings, screenObservations: screenObs.isEmpty ? nil : screenObs, personSees: nil, personAnswer: nil,
                chamorroTextAnswer: chamorroAnswer, homeBroughtHafaTVBack: homeBack,
                readingOnTestPage: readingOnTestPage, serverMetrics: metrics, note: note,
                extraSends: extraSends.isEmpty ? nil : extraSends,
                homeButtonNotTested: homeButtonNotTested ? true : nil,
                sseDrawAnswer: sseDrawAnswer,
                fetchDrawAnswer: fetchDrawAnswer
            )
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let sees: String
            switch await askPersonSees(context: "After Home return, what does the person see?") {
            case .screen(let s): sees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            if attempt.screenObservations == nil { attempt.screenObservations = [] }
            attempt.screenObservations?.append(ProbeScreenObservation(phase: "afterHome", personSees: sees, reading: attempt.readings.last))
            let homeQuestion = homeButtonNotTested
                ? "Back already exited to Vizio Home (Home button not tested). Did automatic return bring Hafa TV back cleanly?"
                : "Did pressing Home bring Hafa TV back cleanly?"
            switch await askAfterStep(question: homeQuestion,
                                      allowRepeat: attemptNo < 2) {
            case .answer(let yn):
                attempt.personAnswer = yn
                attempt.homeReturnAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step); return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    private func runStepG2() async {
        var step = initialStepRecord(code: "G2", id: "stepG2",
                                     title: "Test page via direct launch from Vizio Home + Home return")
        printStepHeader(
            code: "G2", title: step.title, minutes: "1.5 min",
            personDoes: "Press Home on the TV remote so Vizio Home is showing, watch the test page open directly, then press Home again.",
            shouldSee: "The test page opens directly from Vizio Home, and Home brings Hafa TV back.",
            willSend: "Direct test page launch URL from Vizio Home ONCE (10 s limit), then after Home ends pause for automatic return."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var extraSends: [String] = []
            var note: String?
            var dispatchLabel = "none"
            var replyMs: Int?
            var matchMs: Int?
            var readingOnTestPage: ProbeReadingRecord?
            var metrics = ProbeServerMetrics()
            var homeBack: Bool?
            var sentTestPage = false

            switch await askContinue("  Have the person press Home so Vizio Home is showing, then press Enter") {
            case .proceed: break
            case .skip: step.status = "notProven"; upsertStep(step); return
            case .stop: step.status = interruptedStatus(); upsertStep(step); return
            }

            let check = await checkStartingScreen(
                expected: "Vizio Home",
                howToFix: "Have the person press Home on the TV remote so Vizio Home is showing first.",
                phase: "beforeSend",
                isTargetAlreadyShowing: { pre, _ in pre.readingClass == "testPage" },
                isValidStart: { pre, _ in pre.readingClass == "home" || pre.readingClass == "bootHome" }
            )
            switch check {
            case .connectionLost:
                let attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: "launch", startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                )
                step.attempts.append(attempt)
                step.status = interruptedStatus(); upsertStep(step); return
            case .refused(let pre, let label, let reason):
                appendReading(pre, to: &readings)
                dispatchLabel = label
                note = reason
            case .ok(let pre):
                appendReading(pre, to: &readings)
                let startInfo: ProbeServerStartInfo
                do {
                    startInfo = try await server.start(mode: .launch)
                } catch {
                    terminal.write("  [!] Failed to start throwaway HTTPS probe server.\n")
                    note = "serverStartFailed"
                    step.attempts.append(ProbeAttemptRecord(
                        attempt: step.attempts.count + 1, subLabel: "launch", startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note
                    ))
                    step.status = "completed"; upsertStep(step); return
                }

                sentTestPage = true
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
                        // Wait up to handoffWaitSeconds (8 s live) for the TV browser to finish loading the page, as G1 does.
                        if !metrics.tvLoaded && !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                            let loadWaitStart = monoNow()
                            while monoNow() - loadWaitStart < timing.handoffWaitSeconds {
                                if Task.isCancelled || connectionLost || stopRequested { break }
                                metrics = await server.snapshot()
                                if metrics.tvLoaded { break }
                                if let r = await safeRead(since: sendStart, phase: "afterDirectLaunch") {
                                    appendReading(r, to: &readings)
                                    readingOnTestPage = r
                                    if r.readingClass == "off" || r.readingClass == "otherInput" {
                                        note = r.readingClass; break
                                    }
                                } else { break }
                                if !(await safeSleep(ms: timing.pollIntervalMs)) { break }
                            }
                            metrics = await server.snapshot()
                        }
                        terminal.write("  Test page loaded: \(metrics.tvLoaded ? "yes" : "no"); TV reading: \(readingOnTestPage?.readingClass ?? "none") exact=\(readingOnTestPage?.exactMatch ?? false).\n")
                    } else if case .pairingRejected = outcome {
                        connectionLost = true
                        triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing.")
                        note = "pairingRejected"
                    } else if case .uncertain = outcome {
                        connectionLost = true
                        if stopReason == nil { stopReason = "connectionLost" }
                        note = "uncertain"
                    }
                } catch {
                    connectionLost = true
                    if stopReason == nil { stopReason = "connectionLost" }
                    dispatchLabel = "connectionLost"
                    note = "connectionLost"
                    terminal.write("  [!] TV connection lost while sending test page launch. Never retried.\n")
                }

                metrics = await server.stop()
                terminal.write("  Throwaway HTTPS server stopped.\n")

                if !connectionLost && !Task.isCancelled && !stopRequested && note == nil {
                    let ret = await waitForPersonHomeAndAutoReturn(readings: &readings, extraSends: &extraSends)
                    if ret.interrupted == "connectionLost" && ret.attemptedAutoReturn {
                        dispatchLabel = "connectionLost"
                        note = "connectionLost"
                    }
                    homeBack = ret.ok
                    terminal.write("  Home brought Hafa TV back: \(homeBack == true ? "yes" : "NO").\n")
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: "launch", startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentTestPage ? "testPage" : nil,
                dispatchResult: dispatchLabel, replyMs: replyMs, matchMs: matchMs, homeSeenMs: nil,
                liveMs: nil, exactMatch: sentTestPage && matchMs != nil && metrics.tvLoaded, pausedWaitClean: nil,
                readings: readings, screenObservations: nil, personSees: nil, personAnswer: nil,
                chamorroTextAnswer: nil, homeBroughtHafaTVBack: homeBack,
                readingOnTestPage: readingOnTestPage, serverMetrics: metrics, note: note,
                extraSends: extraSends.isEmpty ? nil : extraSends
            )
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let sees: String
            switch await askPersonSees(context: "After Home return, what does the person see?") {
            case .screen(let s): sees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did the test page open from Vizio Home and did Home bring Hafa TV back?",
                                      allowRepeat: attemptNo < 2) {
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
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    /// Step 8: Open Jellyfin with OK, play, then Return via Vizio Home as in Step 4.
    private func runStep8() async {
        var step = initialStepRecord(code: "8", id: "step8",
                                     title: "Open Jellyfin with OK, play, then Return via Vizio Home")
        printStepHeader(
            code: "8", title: step.title, minutes: "2 min",
            personDoes: "On Hafa TV, open Jellyfin with OK and start playing something, then watch Return bring Hafa TV back.",
            shouldSee: "Jellyfin plays, then Vizio Home opens and automatic return brings Hafa TV back.",
            willSend: "Recorded Vizio Home ONCE, then end pause so automatic return opens Hafa TV."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var screenObs: [ProbeScreenObservation] = []
            var extraSends: [String] = []
            var dispatchLabel = "none"
            var replyMs: Int?
            var homeSeenMs: Int?
            var liveMs: Int?
            var note: String?
            var sentHome = false

            // Step 8 needs Hafa TV live before opening Jellyfin with OK.
            let liveCheck = await ensureHafaTVLive(reason: "Step 8 starts from Hafa TV.",
                                                   readings: &readings, extraSends: &extraSends)
            if connectionLost || Task.isCancelled || stopRequested {
                var attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: liveCheck.attemptedAutoReturn ? "autoReturn" : nil,
                    dispatchResult: liveCheck.attemptedAutoReturn && connectionLost ? "connectionLost" : "none",
                    replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                    note: liveCheck.note ?? "connectionLost",
                    extraSends: extraSends.isEmpty ? nil : extraSends
                )
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus(); upsertStep(step); return
            }
            if !liveCheck.ok {
                dispatchLabel = "notSent(\(liveCheck.note ?? "hafaTVNotLive"))"
                note = liveCheck.note ?? "hafaTVNotLive"
            }

            if note == nil {
                switch await askContinue("  Have the person press OK on Jellyfin and start playing, then press Enter") {
                case .proceed: break
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
                // Require the person to confirm Jellyfin (4) is on the TV right now BEFORE sending Vizio Home.
                let preSees: String
                switch await askPersonSees(context: "What's on the TV now (just before sending Vizio Home)?") {
                case .screen(let s): preSees = s
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }
                if preSees != "Jellyfin" {
                    terminal.write("  [!] Refused: person sees \(preSees), not Jellyfin (4). Nothing was sent.\n")
                    terminal.write("      How to fix: Have the person press Home so Hafa TV opens, press OK on Jellyfin, and start playing a video first.\n")
                    let preRead = await preSendCheck(phase: "beforeSend")
                    if let preRead { appendReading(preRead, to: &readings) }
                    screenObs.append(ProbeScreenObservation(phase: "beforeSend", personSees: preSees, reading: preRead))
                    dispatchLabel = "notSent(personSees:\(preSees))"
                    note = "personSeesNotJellyfin"
                } else {
                    let check = await checkStartingScreen(
                        expected: "Jellyfin playing",
                        howToFix: "Have the person press OK on Jellyfin from Hafa TV and start playing a video first.",
                        phase: "beforeSend",
                        isTargetAlreadyShowing: { pre, live in
                            pre.readingClass == "home" || pre.readingClass == "bootHome" ||
                                (pre.readingClass == "launcher" && live)
                        },
                        isValidStart: { pre, live in
                            pre.readingClass == "jellyfin" || pre.readingClass == "web" ||
                                (pre.readingClass == "launcher" && !live)
                        }
                    )
                    switch check {
                    case .connectionLost:
                        let attempt = ProbeAttemptRecord(
                            attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                            actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                            liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                            screenObservations: screenObs.isEmpty ? nil : screenObs, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                            homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                        )
                        step.attempts.append(attempt)
                        step.status = interruptedStatus(); upsertStep(step); return
                    case .refused(let pre, let label, let reason):
                        appendReading(pre, to: &readings)
                        screenObs.append(ProbeScreenObservation(phase: "beforeSend", personSees: preSees, reading: pre))
                        dispatchLabel = label
                        note = reason
                    case .ok(let pre):
                        appendReading(pre, to: &readings)
                        screenObs.append(ProbeScreenObservation(phase: "beforeSend", personSees: preSees, reading: pre))
                        sentHome = true
                        let ret = await runReturnViaRecordedHome(pausedWaitSeconds: 0, readings: &readings, extraSends: &extraSends)
                        dispatchLabel = ret.note == "connectionLost" ? "connectionLost" : ret.dispatch.label
                        replyMs = ret.dispatch.replyMs
                        homeSeenMs = ret.homeSeenMs
                        liveMs = ret.liveMs
                        note = ret.note
                    }
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentHome ? "home" : nil, dispatchResult: dispatchLabel, replyMs: replyMs,
                matchMs: liveMs, homeSeenMs: homeSeenMs, liveMs: liveMs,
                exactMatch: sentHome && homeSeenMs != nil && liveMs != nil, pausedWaitClean: nil, readings: readings,
                screenObservations: screenObs.isEmpty ? nil : screenObs, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: sentHome ? (liveMs != nil) : nil, readingOnTestPage: nil, serverMetrics: nil,
                note: note, extraSends: extraSends.isEmpty ? nil : extraSends
            )
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let sees: String
            switch await askPersonSees() {
            case .screen(let s): sees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did Return bring Hafa TV back from Jellyfin cleanly?",
                                      allowRepeat: attemptNo < 2) {
            case .answer(let yn):
                attempt.personAnswer = yn
                step.attempts.append(attempt)
                step.status = "completed"
                upsertStep(step)
                if yn != "y" || sees != "Hafa TV" || attempt.exactMatch != true {
                    await recoverToHafaTVAfterFailure(note: "Step 8 Return from Jellyfin did not pass.")
                }
                return
            case .repeatStep:
                step.attempts.append(attempt); upsertStep(step)
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    /// Step 8b: from Hafa TV, open Jellyfin with OK and send YouTube at once.
    /// Watch for 15 s from the send: YouTube must stay; if Jellyfin comes back over it, record after how long.
    private func runStep8b() async {
        var step = initialStepRecord(code: "8b", id: "step8b",
                                     title: "From Hafa TV, open Jellyfin with OK, send YouTube at once, watch 15 s")
        printStepHeader(
            code: "8b", title: step.title, minutes: "1.5 min",
            personDoes: "From Hafa TV, press OK on Jellyfin and immediately tell the operator; watch YouTube for 15 seconds without touching the remote.",
            shouldSee: "YouTube opens and stays on screen for the full 15 seconds without Jellyfin coming back over it.",
            willSend: "Recorded YouTube launch command ONCE immediately after Jellyfin begins opening, then observe for 15 s from send."
        )
        guard tv.recordedApps.contains(.youtube) else {
            terminal.write("  YouTube is not recorded in Apps.json. Counting Step 8b as not proven.\n")
            step.status = "notProven"; upsertStep(step); return
        }
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        var attemptNo = 0
        while !Task.isCancelled && !connectionLost && !stopRequested {
            attemptNo += 1
            let started = Self.isoNow()
            var readings: [ProbeReadingRecord] = []
            var extraSends: [String] = []
            var actionSent: String?
            var dispatchLabel = "none"
            var replyMs: Int?
            var matchMs: Int?
            var exactMatch = false
            var jellyfinBegan = false
            var okToSendMs: Int?
            var note: String?

            // Step 8b needs Hafa TV live before the person presses OK on Jellyfin.
            let liveCheck = await ensureHafaTVLive(reason: "Step 8b starts from live Hafa TV.",
                                                   readings: &readings, extraSends: &extraSends)
            if connectionLost || Task.isCancelled || stopRequested {
                var attempt = ProbeAttemptRecord(
                    attempt: step.attempts.count + 1, subLabel: "raceYouTube", startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: liveCheck.attemptedAutoReturn ? "autoReturn" : nil,
                    dispatchResult: liveCheck.attemptedAutoReturn && connectionLost ? "connectionLost" : "none",
                    replyMs: nil, matchMs: nil, homeSeenMs: nil,
                    liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                    note: liveCheck.note ?? "connectionLost",
                    extraSends: extraSends.isEmpty ? nil : extraSends,
                    jellyfinOpenBegan: false
                )
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus(); upsertStep(step); return
            }
            if !liveCheck.ok {
                dispatchLabel = "notSent(\(liveCheck.note ?? "hafaTVNotLive"))"
                note = liveCheck.note ?? "hafaTVNotLive"
            }

            if note == nil {
                tv.markJellyfinRaceStart()
                switch await askContinue("  Have the person press OK on Jellyfin, then press Enter AT ONCE to send YouTube") {
                case .proceed: break
                case .skip: step.status = "notProven"; upsertStep(step); return
                case .stop: step.status = interruptedStatus(); upsertStep(step); return
                }

                // Prove that opening Jellyfin actually began before sending YouTube.
                // Main checks the TV first and can take up to 3 s to release the page.
                let beginDeadline = monoNow() + timing.jellyfinRaceBeginWaitSeconds
                while monoNow() < beginDeadline {
                    if Task.isCancelled || connectionLost || stopRequested { break }
                    if await tv.jellyfinOpenBegan() {
                        jellyfinBegan = true
                        break
                    }
                    if !(await safeSleep(ms: min(50, timing.pollIntervalMs))) { break }
                }
                if !jellyfinBegan && !connectionLost && !Task.isCancelled && !stopRequested {
                    jellyfinBegan = await tv.jellyfinOpenBegan()
                }

                if !connectionLost && !Task.isCancelled && !stopRequested {
                    guard let pre = await preSendCheck(phase: "beforeRaceSend") else {
                        let attempt = ProbeAttemptRecord(
                            attempt: step.attempts.count + 1, subLabel: "raceYouTube", startedAt: started, finishedAt: Self.isoNow(),
                            actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                            liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                            screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                            homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                            note: "connectionLost", extraSends: extraSends.isEmpty ? nil : extraSends,
                            jellyfinOpenBegan: jellyfinBegan
                        )
                        step.attempts.append(attempt)
                        step.status = interruptedStatus(); upsertStep(step); return
                    }
                    appendReading(pre, to: &readings)
                    if pre.readingClass == "off" || pre.readingClass == "otherInput" {
                        dispatchLabel = "notSent(\(pre.readingClass))"
                        note = pre.readingClass
                    } else if pre.readingClass == "recordedApp" && pre.recordedApp == NativeApp.youtube.rawValue {
                        dispatchLabel = "notSent(targetAlreadyShowing)"
                        note = "targetAlreadyShowing"
                        terminal.write("  [!] Refused: YouTube is already showing. Nothing was sent.\n")
                        terminal.write("      How to fix: Have the person press Home so Hafa TV returns, then press OK on Jellyfin.\n")
                    } else if pre.readingClass == "home" || pre.readingClass == "bootHome" {
                        dispatchLabel = "notSent(wrongStart:\(pre.readingClass))"
                        note = "wrongStart:\(pre.readingClass)"
                        terminal.write("  [!] Refused: TV is on Vizio Home (\(pre.readingClass)), not opening Jellyfin. Nothing was sent.\n")
                        terminal.write("      How to fix: Let Hafa TV return, then press OK on Jellyfin before pressing Enter.\n")
                    } else if pre.readingClass == "recordedApp" {
                        let appName = pre.recordedApp ?? "anotherApp"
                        dispatchLabel = "notSent(wrongStart:\(appName))"
                        note = "wrongStart:\(appName)"
                        terminal.write("  [!] Refused: TV is on \(appName), not opening Jellyfin. Nothing was sent.\n")
                        terminal.write("      How to fix: Have the person press Home so Hafa TV returns, then press OK on Jellyfin.\n")
                    } else if pre.readingClass == "other" || pre.readingClass == "none" || pre.readingClass == "testPage" {
                        dispatchLabel = "notSent(wrongStart:\(pre.readingClass))"
                        note = "wrongStart:\(pre.readingClass)"
                        terminal.write("  [!] Refused: TV is on an unexpected screen (\(pre.readingClass)), not opening Jellyfin. Nothing was sent.\n")
                        terminal.write("      How to fix: Have the person press Home so Hafa TV returns, then press OK on Jellyfin.\n")
                    } else if !jellyfinBegan || tv.jellyfinOKTimestamp() == nil || tv.jellyfinReleaseTimestamp() == nil {
                        jellyfinBegan = false
                        dispatchLabel = "notSent(jellyfinNeverBegan)"
                        note = "jellyfinNeverBegan"
                        terminal.write("  [!] Refused: opening Jellyfin did not begin (no Jellyfin event from the child). Nothing was sent.\n")
                        terminal.write("      How to fix: Have the person press OK on the Jellyfin tile before pressing Enter.\n")
                    } else if let okStart = tv.jellyfinOKTimestamp(), let releasedAt = tv.jellyfinReleaseTimestamp() {
                        let releaseDelayMs = min(3000, max(0, Int(((releasedAt - okStart) * 1000).rounded())))
                        let maxAllowedOkToSendMs = releaseDelayMs + timing.step8bMaxOkToSendMs
                        let preSendElapsedFromOK = uptimeMs(since: okStart)
                        okToSendMs = preSendElapsedFromOK
                        if preSendElapsedFromOK > maxAllowedOkToSendMs {
                            dispatchLabel = "notSent(sentTooLate)"
                            note = "sentTooLate"
                            terminal.write("  [!] Not proven: sent too late (\(preSendElapsedFromOK) ms from OK; limit is \(maxAllowedOkToSendMs) ms). Nothing was sent.\n")
                            terminal.write("      You can press r to try Step 8b again right after OK.\n")
                        } else {
                            // Send YouTube ONCE and time the hold FROM OK (matching main's 13 s hold from OK).
                            actionSent = NativeApp.youtube.rawValue
                            let sendStart = monoNow()
                            let measuredOkToSend = uptimeMs(since: okStart)
                            okToSendMs = measuredOkToSend
                            do {
                                let outcome = try await tv.launchNative(.youtube)
                                dispatchLabel = outcome.label
                                replyMs = outcome.replyMs
                                terminal.write("  Sent YouTube (\(measuredOkToSend) ms after OK): \(outcome.label)\(replyMs.map { " (\($0) ms)" } ?? "").\n")
                                if case .pairingRejected = outcome {
                                    connectionLost = true
                                    triggerImmediateStop(reason: "pairingRejected", message: "TV refused the pairing.")
                                    note = "pairingRejected"
                                } else if case .acceptedByTV = outcome {
                                    let watch = await watchAfterSend(start: sendStart, limitSeconds: timing.launchWatchSeconds,
                                                                     phase: "waitYouTube", matchPredicate: {
                                        $0.readingClass == "recordedApp" && $0.recordedApp == NativeApp.youtube.rawValue && $0.exactMatch
                                    })
                                    for r in watch.readings { appendReading(r, to: &readings) }
                                    matchMs = watch.matchMs
                                    if let inter = watch.interrupted {
                                        note = inter
                                    } else if matchMs == nil {
                                        note = "youtubeNeverOpened"
                                        terminal.write("  [!] YouTube never opened within 10 s.\n")
                                    } else if measuredOkToSend > maxAllowedOkToSendMs {
                                        note = "sentTooLate"
                                        terminal.write("  [!] Not proven: sent too late (\(measuredOkToSend) ms from OK).\n")
                                    } else {
                                        let remainingHold = max(0.0, timing.step8bHoldSeconds - (monoNow() - okStart))
                                        terminal.write("  YouTube opened at \(matchMs!) ms from send (\(uptimeMs(since: okStart)) ms from OK). Watching until \(Int(timing.step8bHoldSeconds.rounded())) s from OK…\n")
                                        let hold = await observeWindow(seconds: remainingHold, phase: "holdFromOK", startOrigin: okStart)
                                        for r in hold.readings { appendReading(r, to: &readings) }
                                        if let inter = hold.interruptedReason {
                                            note = inter
                                        } else {
                                            let lostAt = hold.readings.first(where: {
                                                $0.readingClass != "recordedApp" || $0.recordedApp != NativeApp.youtube.rawValue
                                            })
                                            let held = !hold.readings.isEmpty && lostAt == nil
                                            exactMatch = held
                                            if let lostAt {
                                                let screenName = lostAt.recordedApp ?? lostAt.readingClass
                                                note = "lostYouTubeAt_\(lostAt.elapsedMs)ms_\(screenName)"
                                                if lostAt.elapsedMs > timing.step8bHoldLimitMs {
                                                    terminal.write("  [!] YouTube left screen at \(lostAt.elapsedMs) ms from OK (now \(screenName)) — past 13 s from OK.\n")
                                                } else {
                                                    terminal.write("  [!] YouTube left screen at \(lostAt.elapsedMs) ms from OK (now \(screenName)) — within 13 s from OK.\n")
                                                }
                                            } else {
                                                terminal.write("  YouTube held for \(Int(timing.step8bHoldSeconds.rounded())) s from OK without Jellyfin coming back: \(held ? "yes" : "NO").\n")
                                            }
                                        }
                                    }
                                } else if case .uncertain = outcome {
                                    connectionLost = true
                                    if stopReason == nil { stopReason = "connectionLost" }
                                    note = "uncertain"
                                } else {
                                    note = "youtubeNeverOpened"
                                }
                            } catch {
                                connectionLost = true
                                if stopReason == nil { stopReason = "connectionLost" }
                                dispatchLabel = "connectionLost"
                                note = "connectionLost"
                                terminal.write("  [!] TV connection lost while sending YouTube. Never retried.\n")
                            }
                        }
                    }
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: "raceYouTube", startedAt: started, finishedAt: Self.isoNow(),
                actionSent: actionSent, dispatchResult: dispatchLabel, replyMs: replyMs,
                matchMs: matchMs, homeSeenMs: nil, liveMs: nil, exactMatch: exactMatch,
                pausedWaitClean: nil, readings: readings, screenObservations: nil,
                personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                note: note, extraSends: extraSends.isEmpty ? nil : extraSends,
                jellyfinOpenBegan: jellyfinBegan,
                okToSendMs: okToSendMs
            )
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let sees: String
            switch await askPersonSees(context: "After 15 s from OK, what does the person see?") {
            case .screen(let s): sees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            if actionSent != nil {
                switch await ask("  Did Jellyfin start to open before YouTube?", kind: .yesNo(allowRepeat: false)) {
                case .yes: attempt.jellyfinStartedBeforeYouTube = "y"
                case .no: attempt.jellyfinStartedBeforeYouTube = "n"
                case .skip:
                    step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
                default:
                    step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
                }
            }
            let postQ = note == "sentTooLate"
                ? "Not proven (sent too late: \(okToSendMs ?? 0) ms from OK). Press r to do Step 8b again, or y/n to finish:"
                : "Did YouTube open and stay on screen for the full 15 seconds from OK?"
            switch await askAfterStep(question: postQ,
                                      allowRepeat: attemptNo < 2) {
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
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    private enum Step9ReadResult {
        case reading(ProbeReadingRecord)
        case networkDrop
        case fatalStop
    }

    /// Reads the TV during Step 9 without ending the session on transient network drops while the TV restarts.
    private func step9Read(since start: TimeInterval) async -> Step9ReadResult {
        if Task.isCancelled || stopRequested { return .fatalStop }
        do {
            var r = try await tv.readDetailed(elapsedMs: 0)
            r.elapsedMs = uptimeMs(since: start)
            return .reading(r)
        } catch PairingFailure.pairingRejected, PairingFailure.forgetRequired {
            connectionLost = true
            triggerImmediateStop(reason: "pairingRejected",
                                 message: "TV refused the pairing. Stopping immediately.")
            return .fatalStop
        } catch HomeError.journalBlocked {
            connectionLost = true
            triggerImmediateStop(reason: "journalBlocked",
                                 message: "Recovery journal blocked. Stopping immediately.")
            return .fatalStop
        } catch is CancellationError {
            return .fatalStop
        } catch {
            if Task.isCancelled { return .fatalStop }
            return .networkDrop
        }
    }

    private func step9Sleep(ms: Int) async -> Bool {
        let end = monoNow() + Double(max(0, ms)) / 1000.0
        while monoNow() < end {
            if Task.isCancelled || stopRequested { return false }
            let remainingMs = max(1, Int(((end - monoNow()) * 1000).rounded()))
            do {
                try await Task.sleep(for: .milliseconds(min(100, remainingMs)))
            } catch {
                return false
            }
        }
        return !Task.isCancelled && !stopRequested
    }

    /// Step 9: Power TV off, wait 10 s, turn TV on; YouTube sent ONCE at first power-on reading.
    private func runStep9() async {
        let offLimitSec = Int(timing.step9PowerOffTimeoutSeconds.rounded())
        let offWaitSec = Int(timing.step9PowerOffWaitSeconds.rounded())
        let onLimitSec = Int(timing.step9PowerOnTimeoutSeconds.rounded())
        var step = initialStepRecord(code: "9", id: "step9",
                                     title: "Turn TV off, wait 10 s, turn on; YouTube at first power-on reading")
        printStepHeader(
            code: "9", title: step.title, minutes: "2 min",
            personDoes: "First press Home on the TV remote (so the TV is not on YouTube), then turn the TV OFF (within \(offLimitSec) s), wait \(offWaitSec) seconds, then turn the TV ON (within \(onLimitSec) s) and do not press anything else.",
            shouldSee: "Either YouTube opens straight from the power-on screen, or the TV stays on Vizio Home.",
            willSend: "Recorded YouTube launch command ONCE at the first power-on reading (10 s limit; never powers TV on)."
        )
        guard tv.recordedApps.contains(.youtube) else {
            terminal.write("  YouTube is not recorded in Apps.json. Counting Step 9 as not proven.\n")
            step.status = "notProven"; upsertStep(step); return
        }
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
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
            var firstPowerOnClass: String?

            terminal.write("  First have the person press Home on the TV remote, then turn the TV OFF with the TV remote (limit: \(offLimitSec) s)…\n")
            var offStart = monoNow()
            var sawOff = false
            offWaitLoop: while !Task.isCancelled && !connectionLost && !stopRequested {
                while monoNow() - offStart < timing.step9PowerOffTimeoutSeconds {
                    if Task.isCancelled || stopRequested { break offWaitLoop }
                    switch await step9Read(since: offStart) {
                    case .reading(let r):
                        appendReading(r, to: &readings)
                        if r.readingClass == "off" {
                            sawOff = true
                            break offWaitLoop
                        }
                    case .networkDrop:
                        terminal.write("  [!] Network dropped while waiting for the TV to turn off (not ending the session).\n")
                        switch await askContinue("  Press Enter to check the TV again, s to skip Step 9, or q to stop", skipHostPump: true) {
                        case .proceed:
                            offStart = monoNow()
                            continue offWaitLoop
                        case .skip:
                            step.status = "notProven"; upsertStep(step); return
                        case .stop:
                            step.status = interruptedStatus(); upsertStep(step); return
                        }
                    case .fatalStop:
                        break offWaitLoop
                    }
                    if !(await step9Sleep(ms: timing.observePollMs)) { break offWaitLoop }
                }
                break
            }

            if !sawOff && !connectionLost && !Task.isCancelled && !stopRequested {
                terminal.write("  [!] TV did not report power off within \(offLimitSec) s.\n")
                note = "didNotPowerOff"
            } else if sawOff && !connectionLost && !Task.isCancelled && !stopRequested {
                terminal.write("  TV is off. Waiting \(offWaitSec) s…\n")
                _ = await step9Sleep(ms: Int((timing.step9PowerOffWaitSeconds * 1000).rounded()))
                if !Task.isCancelled && !connectionLost && !stopRequested {
                    terminal.write("  Ask the person to turn the TV ON with the TV remote (limit: \(onLimitSec) s) and do not press anything else…\n")
                    var onStart = monoNow()
                    var firstOn: ProbeReadingRecord?
                    onWaitLoop: while !Task.isCancelled && !connectionLost && !stopRequested {
                        while monoNow() - onStart < timing.step9PowerOnTimeoutSeconds {
                            if Task.isCancelled || stopRequested { break onWaitLoop }
                            switch await step9Read(since: onStart) {
                            case .reading(let r):
                                appendReading(r, to: &readings)
                                if r.readingClass != "off" {
                                    firstOn = r
                                    break onWaitLoop
                                }
                            case .networkDrop:
                                terminal.write("  [!] Network dropped while the TV restarted (not ending the session).\n")
                                switch await askContinue("  Once the TV is back on the network, press Enter to read again, s to skip Step 9, or q to stop", skipHostPump: true) {
                                case .proceed:
                                    onStart = monoNow()
                                    continue onWaitLoop
                                case .skip:
                                    step.status = "notProven"; upsertStep(step); return
                                case .stop:
                                    step.status = interruptedStatus(); upsertStep(step); return
                                }
                            case .fatalStop:
                                break onWaitLoop
                            }
                            if !(await step9Sleep(ms: timing.pollIntervalMs)) { break onWaitLoop }
                        }
                        break
                    }

                    if let firstOn, !connectionLost && !Task.isCancelled && !stopRequested {
                        firstPowerOnClass = firstOn.readingClass
                        terminal.write("  First power-on reading: \(firstOn.readingClass) [fp:\(firstOn.shortFingerprint)].\n")
                        if firstOn.readingClass == "otherInput" {
                            terminal.write("  [!] TV powered on to another input. Nothing was sent.\n")
                            dispatchLabel = "notSent(otherInput)"
                            note = "otherInput"
                        } else if firstOn.readingClass == "recordedApp" && firstOn.recordedApp == NativeApp.youtube.rawValue {
                            terminal.write("  [!] Refused: YouTube is already showing at power-on. Nothing was sent.\n")
                            terminal.write("      How to fix: Press Home first so the TV turns off from Hafa TV or Vizio Home.\n")
                            dispatchLabel = "notSent(targetAlreadyShowing)"
                            note = "targetAlreadyShowing"
                        } else if firstOn.readingClass != "bootHome" {
                            terminal.write("  [!] Refused: first power-on reading was \(firstOn.readingClass), not bootHome. Nothing was sent.\n")
                            terminal.write("      How to fix: Turn the TV off from Hafa TV or Vizio Home and wait the full 10 s so power-on begins on bootHome.\n")
                            dispatchLabel = "notSent(notBootHome:\(firstOn.readingClass))"
                            note = "notBootHome:\(firstOn.readingClass)"
                        } else {
                            sentYouTube = true
                            let sendStart = monoNow()
                            do {
                                let outcome = try await tv.launchNative(.youtube)
                                dispatchLabel = outcome.label
                                replyMs = outcome.replyMs
                                terminal.write("  Sent YouTube at first power-on reading (bootHome): \(outcome.label)\(replyMs.map { " (\($0) ms)" } ?? "").\n")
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
                                } else if case .uncertain = outcome {
                                    connectionLost = true
                                    if stopReason == nil { stopReason = "connectionLost" }
                                    note = "uncertain"
                                }
                            } catch {
                                connectionLost = true
                                if stopReason == nil { stopReason = "connectionLost" }
                                dispatchLabel = "connectionLost"
                                note = "connectionLost"
                                terminal.write("  [!] TV connection lost while sending YouTube. Never retried.\n")
                            }
                        }
                    } else if !connectionLost && !Task.isCancelled && !stopRequested {
                        note = "didNotPowerOn"
                    }
                }
            }

            var attempt = ProbeAttemptRecord(
                attempt: step.attempts.count + 1, subLabel: nil, startedAt: started, finishedAt: Self.isoNow(),
                actionSent: sentYouTube ? NativeApp.youtube.rawValue : nil,
                dispatchResult: dispatchLabel, replyMs: replyMs, matchMs: matchMs, homeSeenMs: nil,
                liveMs: nil, exactMatch: sentYouTube && matchMs != nil && firstPowerOnClass == "bootHome",
                pausedWaitClean: nil, readings: readings,
                screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: note,
                firstPowerOnClass: firstPowerOnClass
            )
            if connectionLost || Task.isCancelled || stopRequested {
                await askPersonSeesIfReplyLost(&attempt)
                step.attempts.append(attempt)
                step.status = interruptedStatus()
                upsertStep(step); return
            }
            let sees: String
            switch await askPersonSees() {
            case .screen(let s): sees = s
            case .skip:
                step.attempts.append(attempt); step.status = "notProven"; upsertStep(step); return
            case .stop:
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
            attempt.personSees = sees
            attachPersonSees(sees, to: &attempt.readings)
            switch await askAfterStep(question: "Did YouTube open straight from the power-on screen within 10 s?",
                                      allowRepeat: attemptNo < 2) {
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
                step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
            }
        }
    }

    /// Step 7 (LAST and OPTIONAL — only if time is left).
    private func runStep7() async {
        var step = initialStepRecord(code: "7", id: "step7",
                                     title: "Optional: direct Jellyfin launch (from Hafa TV and from YouTube)")
        printStepHeader(
            code: "7", title: step.title, minutes: "2 min, optional",
            personDoes: "Only if time is left: watch Jellyfin sent directly from Hafa TV, then switch to YouTube with the TV remote and watch Jellyfin sent directly from YouTube.",
            shouldSee: "Jellyfin opens both times; we check whether the TV reports the Jellyfin address itself.",
            willSend: "Fixed Jellyfin address launch ONCE from Hafa TV and ONCE from YouTube (10 s limit)."
        )
        switch await askBeforeStep() {
        case .skip: step.status = "notProven"; upsertStep(step); return
        case .stop: step.status = interruptedStatus(); upsertStep(step); return
        case .run: break
        }

        for (subCase, prepPrompt) in [
            ("fromHafaTV", "Have the person press Home (TV stays on Vizio Home while paused), then press Enter to bring Hafa TV back and send Jellyfin directly:"),
            ("fromYouTube", "Have the person open YouTube with the TV remote, then press Enter to send Jellyfin directly:")
        ] {
            if Task.isCancelled || connectionLost || stopRequested || saveFailed { break }
            terminal.write("\n  --- Step 7 (optional) · \(subCase) ---\n")
            let priorSubDone = existingStep(id: "step7")?.attempts.contains(where: {
                $0.subLabel == subCase && $0.personAnswer != nil
            }) == true
            var subAttempt = 0
            subLoop: while !Task.isCancelled && !connectionLost && !stopRequested {
                subAttempt += 1
                switch await askContinue("  \(prepPrompt)") {
                case .proceed: break
                case .skip:
                    if !priorSubDone {
                        step.attempts.append(ProbeAttemptRecord(
                            attempt: subAttempt, subLabel: subCase, startedAt: Self.isoNow(), finishedAt: Self.isoNow(),
                            actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                            liveMs: nil, exactMatch: nil, pausedWaitClean: nil, readings: [],
                            screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                            homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "notProven"
                        ))
                        upsertStep(step)
                    }
                    break subLoop
                case .stop:
                    step.status = interruptedStatus(); upsertStep(step); return
                }
                let started = Self.isoNow()
                var readings: [ProbeReadingRecord] = []
                var extraSends: [String] = []
                var dispatchLabel = "none"
                var replyMs: Int?
                var matchMs: Int?
                var note: String?
                var sentJellyfin = false

                // For fromHafaTV, if the person pressed Home while auto-return was paused, run the return so Hafa TV is live!
                if subCase == "fromHafaTV" {
                    var prepAutoReturn = false
                    if let peek = await safeRead(),
                       peek.readingClass != "off", peek.readingClass != "otherInput",
                       peek.readingClass != "jellyfin" {
                        if !(await tv.launcherLive()) {
                            let liveCheck = await ensureHafaTVLive(reason: "Step 7 (fromHafaTV) starts from live Hafa TV.",
                                                                   readings: &readings, extraSends: &extraSends)
                            prepAutoReturn = liveCheck.attemptedAutoReturn
                        }
                    }
                    if connectionLost || Task.isCancelled || stopRequested {
                        var attempt = ProbeAttemptRecord(
                            attempt: subAttempt, subLabel: subCase, startedAt: started, finishedAt: Self.isoNow(),
                            actionSent: prepAutoReturn ? "autoReturn" : nil,
                            dispatchResult: prepAutoReturn && connectionLost ? "connectionLost" : "none",
                            replyMs: nil, matchMs: nil, homeSeenMs: nil,
                            liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                            screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                            homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                            note: "connectionLost", extraSends: extraSends.isEmpty ? nil : extraSends
                        )
                        await askPersonSeesIfReplyLost(&attempt)
                        step.attempts.append(attempt)
                        step.status = interruptedStatus(); upsertStep(step); return
                    }
                }

                let check = await checkStartingScreen(
                    expected: subCase == "fromHafaTV" ? "live Hafa TV" : "YouTube",
                    howToFix: subCase == "fromHafaTV"
                        ? "Have the person press Home so Hafa TV returns first."
                        : "Have the person open YouTube with the TV remote first.",
                    phase: "beforeSend",
                    isTargetAlreadyShowing: { pre, _ in pre.readingClass == "jellyfin" },
                    isValidStart: { pre, live in
                        if subCase == "fromHafaTV" {
                            return pre.readingClass == "launcher" && pre.exactMatch && live
                        }
                        return pre.readingClass == "recordedApp" && pre.recordedApp == NativeApp.youtube.rawValue
                    }
                )
                switch check {
                case .connectionLost:
                    let attempt = ProbeAttemptRecord(
                        attempt: subAttempt, subLabel: subCase, startedAt: started, finishedAt: Self.isoNow(),
                        actionSent: nil, dispatchResult: "none", replyMs: nil, matchMs: nil, homeSeenMs: nil,
                        liveMs: nil, exactMatch: false, pausedWaitClean: nil, readings: readings,
                        screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                        homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil, note: "connectionLost"
                    )
                    step.attempts.append(attempt)
                    step.status = interruptedStatus(); upsertStep(step); return
                case .refused(let pre, let label, let reason):
                    appendReading(pre, to: &readings)
                    dispatchLabel = label
                    note = reason
                case .ok(let pre):
                    appendReading(pre, to: &readings)
                    sentJellyfin = true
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
                        } else if case .uncertain = outcome {
                            connectionLost = true
                            if stopReason == nil { stopReason = "connectionLost" }
                            note = "uncertain"
                        }
                    } catch {
                        connectionLost = true
                        if stopReason == nil { stopReason = "connectionLost" }
                        dispatchLabel = "connectionLost"
                        note = "connectionLost"
                        terminal.write("  [!] TV connection lost while sending Jellyfin direct. Never retried.\n")
                    }
                }
                var attempt = ProbeAttemptRecord(
                    attempt: subAttempt, subLabel: subCase, startedAt: started, finishedAt: Self.isoNow(),
                    actionSent: sentJellyfin ? "jellyfin" : nil,
                    dispatchResult: dispatchLabel, replyMs: replyMs, matchMs: matchMs, homeSeenMs: nil,
                    liveMs: nil, exactMatch: sentJellyfin && matchMs != nil, pausedWaitClean: nil, readings: readings,
                    screenObservations: nil, personSees: nil, personAnswer: nil, chamorroTextAnswer: nil,
                    homeBroughtHafaTVBack: nil, readingOnTestPage: nil, serverMetrics: nil,
                    note: note, extraSends: extraSends.isEmpty ? nil : extraSends
                )
                if connectionLost || Task.isCancelled || stopRequested {
                    await askPersonSeesIfReplyLost(&attempt)
                    step.attempts.append(attempt)
                    step.status = interruptedStatus()
                    upsertStep(step); return
                }
                let sees: String
                switch await askPersonSees() {
                case .screen(let s): sees = s
                case .skip:
                    if !priorSubDone {
                        attempt.note = "notProven"; step.attempts.append(attempt); upsertStep(step)
                    }
                    break subLoop
                case .stop:
                    step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
                }
                attempt.personSees = sees
                attachPersonSees(sees, to: &attempt.readings)
                switch await askAfterStep(question: "Did Jellyfin open (\(subCase)) and respond to OK within 10 s?",
                                          allowRepeat: subAttempt < 2) {
                case .answer(let yn):
                    attempt.personAnswer = yn
                    step.attempts.append(attempt)
                    upsertStep(step)
                case .repeatStep:
                    step.attempts.append(attempt); upsertStep(step)
                    continue
                case .skip:
                    if !priorSubDone {
                        attempt.note = "notProven"; step.attempts.append(attempt); upsertStep(step)
                    }
                case .stop:
                    step.attempts.append(attempt); step.status = interruptedStatus(); upsertStep(step); return
                }
                break
            }
        }
        step.status = Task.isCancelled ? "aborted" : connectionLost ? "notProven" : stopRequested ? "aborted" : "completed"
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

    private func lastCompletedAttempt(_ step: ProbeStepRecord?) -> ProbeAttemptRecord? {
        guard let step else { return nil }
        return step.attempts.last(where: { $0.personAnswer != nil }) ?? step.attempts.last
    }

    func buildSummary() -> ProbeSummary {
        var decisions: [ProbeDecisionItem] = []
        var phoneApps: [String] = []
        var appResults: [ProbeAppResult] = []

        // Single 10 s limit: checked starting screen + sent once + exact recorded reading within 10 s +
        // person saw "the app" + person answered yes.
        func evaluateApp(_ app: NativeApp, attempts: [ProbeAttemptRecord]) -> ProbeAppResult {
            if attempts.isEmpty {
                return ProbeAppResult(app: app.rawValue, status: "notProven", seconds: nil, exactMatch: nil)
            }
            let last = attempts.last(where: { $0.personAnswer != nil }) ?? attempts.last!
            if last.note == "notRecorded" {
                return ProbeAppResult(app: app.rawValue, status: "notRecorded", seconds: nil, exactMatch: false)
            }
            if last.note == "notProven" || last.note == "skipped" || last.actionSent == nil {
                return ProbeAppResult(app: app.rawValue, status: "notProven", seconds: nil, exactMatch: nil)
            }
            let sec = Self.fmtSec(last.matchMs)
            let passed = last.personAnswer == "y" &&
                last.personSees == "the app" &&
                last.exactMatch == true &&
                (last.matchMs ?? 999_999) <= 10_000
            if passed {
                phoneApps.append(app.rawValue)
                return ProbeAppResult(app: app.rawValue, status: "pass", seconds: sec, exactMatch: true)
            }
            return ProbeAppResult(app: app.rawValue, status: "fail", seconds: sec, exactMatch: last.exactMatch)
        }

        // Step 1
        if let s1 = stepById("step1"), let a = lastCompletedAttempt(s1), s1.status == "completed" {
            let ok = a.personAnswer == "y" && a.personSees == "Hafa TV" && a.exactMatch == true
            var missing: [String] = []
            if a.exactMatch != true { missing.append(a.note ?? "reading not live/steady over 20 s") }
            if a.personSees != "Hafa TV" { missing.append("person saw \(a.personSees ?? "n/a")") }
            if a.personAnswer != "y" { missing.append("person answered \(a.personAnswer ?? "n/a")") }
            decisions.append(ProbeDecisionItem(
                question: "Step 1: Is the Hafa TV launcher reading exact and steady for 20 s?",
                answer: ok ? "Pass (exact steady live launcher; person saw Hafa TV)"
                           : "Not proven (\(missing.joined(separator: "; ")))",
                decision: ok ? "Phone page may skip the confirmation question when Hafa TV is confirmed live."
                             : "Phone page must always ask before switching."
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 1: Is the Hafa TV launcher reading exact and steady for 20 s?",
                answer: "Not proven", decision: "Phone page must always ask before switching."
            ))
        }

        // Step 2: decide strictly from menu + playback readings, and require person saw Jellyfin and answered yes.
        if let s2 = stepById("step2"), let a = lastCompletedAttempt(s2), s2.status == "completed" {
            let obs = a.screenObservations ?? []
            let phaseText = obs.map {
                "\($0.phase): saw=\($0.personSees), read=\($0.reading?.readingClass ?? "none")"
            }.joined(separator: "; ")
            let menuObs = obs.last(where: { $0.phase == "menu" })
            let playObs = obs.last(where: { $0.phase == "playing" })
            var menuAndPlayReadings = a.readings.filter { $0.phase == "menu" || $0.phase == "playing" }
            if menuAndPlayReadings.isEmpty {
                menuAndPlayReadings = [menuObs?.reading, playObs?.reading].compactMap { $0 }
            }
            var missing: [String] = []
            if a.note != nil { missing.append("interrupted: \(a.note!)") }
            if menuAndPlayReadings.isEmpty { missing.append("no menu/playback readings") }
            if menuObs?.personSees != "Jellyfin" { missing.append("menu saw \(menuObs?.personSees ?? "n/a")") }
            if (playObs?.personSees ?? a.personSees) != "Jellyfin" { missing.append("playback saw \(playObs?.personSees ?? a.personSees ?? "n/a")") }
            if a.personAnswer != "y" { missing.append("person answered \(a.personAnswer ?? "n/a")") }

            if missing.isEmpty {
                let classes = Array(Set(menuAndPlayReadings.map(\.readingClass))).sorted()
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
                    answer: "Not proven (\(missing.joined(separator: "; ")))\(phaseText.isEmpty ? "" : " [\(phaseText)]")",
                    decision: "Keep generic unknown-screen wording."
                ))
            }
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 2: What does the TV report for Jellyfin (loading, menu, 30 s play)?",
                answer: "Not proven", decision: "Keep generic unknown-screen wording."
            ))
        }

        // Step 3 (J5)
        let ytResult: ProbeAppResult
        if let s3 = stepById("step3"), s3.status == "completed" {
            let last3 = lastCompletedAttempt(s3)
            let preConfirmedJellyfin = last3?.screenObservations?.last(where: { $0.phase == "beforeSend" })?.personSees == "Jellyfin"
            if preConfirmedJellyfin {
                ytResult = evaluateApp(.youtube, attempts: s3.attempts)
            } else {
                ytResult = ProbeAppResult(app: NativeApp.youtube.rawValue, status: "notProven", seconds: nil, exactMatch: nil)
            }
            decisions.append(ProbeDecisionItem(
                question: "Step 3 (J5): Does YouTube open within 10 s while Jellyfin plays?",
                answer: preConfirmedJellyfin
                    ? "\(ytResult.status)\(ytResult.seconds.map { " (\($0) s)" } ?? "")"
                    : "Not proven (Jellyfin was not confirmed on TV before send)",
                decision: ytResult.status == "pass" ? "J5 passes: phone actions may switch from Jellyfin (after asking)."
                                                    : "J5 not proven/failed: refuse phone actions from Jellyfin and explain why."
            ))
        } else {
            ytResult = ProbeAppResult(app: NativeApp.youtube.rawValue, status: "notProven", seconds: nil, exactMatch: nil)
            decisions.append(ProbeDecisionItem(
                question: "Step 3 (J5): Does YouTube open within 10 s while Jellyfin plays?",
                answer: "Not proven", decision: "Refuse phone actions from Jellyfin until proven."
            ))
        }
        appResults.append(ytResult)

        // Step 4: YouTube 60 s stability (recorded only; loosens nothing; count only real readings) + Return via Vizio Home
        let step4ReturnPass: Bool
        if let s4 = stepById("step4"), let a = lastCompletedAttempt(s4), s4.status == "completed" {
            let ytReadings = a.readings.filter { $0.recordedApp == NativeApp.youtube.rawValue }
            let fullFP = Set(ytReadings.map(\.shortFingerprint)).count
            let ytObs = a.screenObservations?.last(where: { $0.phase == "youtube60s" })
            var missing: [String] = []
            if a.actionSent == nil { missing.append(a.note ?? "return not sent") }
            if fullFP == 0 { missing.append("no real YouTube readings") }
            if ytObs?.personSees != "the app" { missing.append("60 s saw \(ytObs?.personSees ?? "n/a")") }
            if a.exactMatch != true { missing.append(a.note ?? "return did not reach live Hafa TV") }
            if a.personSees != "Hafa TV" { missing.append("after Return saw \(a.personSees ?? "n/a")") }
            if a.personAnswer != "y" { missing.append("person answered \(a.personAnswer ?? "n/a")") }
            step4ReturnPass = missing.isEmpty
            decisions.append(ProbeDecisionItem(
                question: "Step 4: YouTube 60 s stability + Return via Vizio Home",
                answer: "YouTube fingerprints=\(fullFP); Return=\(step4ReturnPass ? "pass" : "not proven (\(missing.joined(separator: "; ")))"), live=\(Self.fmtSec(a.liveMs).map { "\($0) s" } ?? "n/a")",
                decision: "Changing YouTube readings are recorded only (loosens nothing). Step 4 Return \(step4ReturnPass ? "passed" : "not proven/failed")."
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
        if let s6 = stepById("step6"), let a = lastCompletedAttempt(s6), s6.status == "completed" {
            var missing: [String] = []
            if a.actionSent == nil { missing.append(a.note ?? "return not sent") }
            if a.exactMatch != true { missing.append(a.note ?? "return did not reach live Hafa TV") }
            if a.personSees != "Hafa TV" { missing.append("person saw \(a.personSees ?? "n/a")") }
            if a.personAnswer != "y" { missing.append("person answered \(a.personAnswer ?? "n/a")") }
            step6ReturnPass = missing.isEmpty
            decisions.append(ProbeDecisionItem(
                question: "Step 6: Second Return from \(a.subLabel ?? "last opened app") + arrow on Hafa TV",
                answer: step6ReturnPass ? "Pass (live in \(Self.fmtSec(a.liveMs).map { "\($0) s" } ?? "n/a"))"
                                        : "Not proven (\(missing.joined(separator: "; ")))",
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

        // Step G1: requires page loaded + letters right + working Home + person saw Hafa TV + separate drawing & Home answers
        if let g1 = stepById("stepG1"), let a = lastCompletedAttempt(g1), g1.status == "completed", let m = a.serverMetrics {
            let sseTested = m.sse.batchesSent > 0
            let fetchTested = m.fetchLoop.batchesSent > 0
            let sseVisualOk = (a.sseDrawAnswer ?? a.personAnswer) == "y"
            let fetchVisualOk = (a.fetchDrawAnswer ?? a.personAnswer) == "y"
            let homeAnswer = a.homeReturnAnswer ?? a.personAnswer
            let sseOk = sseTested && sseVisualOk && m.capabilities.sseConnected && m.sse.batchesDrawn > 0 && m.sse.missingPieces == 0 && (m.sse.medianDelayMs ?? 9999) <= 250
            let fetchOk = fetchTested && fetchVisualOk && m.fetchLoop.batchesDrawn > 0 && m.fetchLoop.missingPieces == 0 && (m.fetchLoop.medianDelayMs ?? 9999) <= 250
            var missing: [String] = []
            if a.actionSent == nil { missing.append(a.note ?? "handoff not sent") }
            if !m.tvLoaded { missing.append("test page did not load") }
            if a.chamorroTextAnswer != "y" { missing.append("letters `å ñ ǻ '` did not draw properly") }
            if a.homeButtonNotTested == true {
                missing.append("Home button not tested (Back already exited to Vizio Home)")
            } else if a.homeBroughtHafaTVBack != true {
                missing.append("Home did not bring Hafa TV back")
            }
            if a.personSees != "Hafa TV" { missing.append("after Home person saw \(a.personSees ?? "n/a")") }
            if homeAnswer != "y" { missing.append("Home return answer was \(homeAnswer ?? "n/a")") }
            if !sseTested && !fetchTested {
                missing.append("drawing not tested (0 batches sent)")
            } else if !sseOk && !fetchOk {
                if !sseTested {
                    missing.append("SSE not tested (0 batches sent); 100 ms fetch \(fetchVisualOk ? "speed/loss exceeded target" : "lines did not appear")")
                } else if !fetchTested {
                    missing.append("SSE \(sseVisualOk ? "speed/loss exceeded target" : "lines did not appear"); 100 ms fetch not tested (0 batches sent)")
                } else if !sseVisualOk && !fetchVisualOk {
                    missing.append("lines did not appear in SSE or 100 ms fetch")
                } else {
                    missing.append("drawing speed/loss exceeded target")
                }
            }

            let decision: String
            if !m.tvLoaded {
                decision = "G1 did not move the page — starting a game needs redesign."
            } else if !missing.isEmpty {
                decision = "G1 not proven (\(missing.joined(separator: "; ")))."
            } else if sseOk {
                decision = "G1 early look passed with SSE."
            } else if !sseTested {
                decision = "SSE not tested (0 batches sent); 100 ms fetch loop works as fallback."
            } else {
                decision = "SSE failed/slow; 100 ms fetch loop works as fallback."
            }
            let obsSummary = (a.screenObservations ?? []).filter { ["beforeHandoff", "afterLoad", "atEnd", "afterBack"].contains($0.phase) }
                .map { "\($0.phase)=\($0.reading?.readingClass ?? "none")" }
                .joined(separator: ",")
            let homeBackText = a.homeButtonNotTested == true ? "not tested" : "\(a.homeBroughtHafaTVBack == true)"
            let sseText = sseTested
                ? "visual=\(a.sseDrawAnswer ?? a.personAnswer ?? "n/a") median=\(Self.fmtMs(m.sse.medianDelayMs)) missing=\(m.sse.missingPieces) slow=\(m.sse.slowFramesOver34ms)/\(m.sse.frames)"
                : "not tested (0 batches sent)"
            let fetchText = fetchTested
                ? "visual=\(a.fetchDrawAnswer ?? a.personAnswer ?? "n/a") median=\(Self.fmtMs(m.fetchLoop.medianDelayMs)) missing=\(m.fetchLoop.missingPieces) slow=\(m.fetchLoop.slowFramesOver34ms)/\(m.fetchLoop.frames)"
                : "not tested (0 batches sent)"
            decisions.append(ProbeDecisionItem(
                question: "Step G1: Test page via Hafa TV handoff (browser, keys, `å ñ ǻ '`, SSE vs 100 ms fetch, Home)",
                answer: "UA=\(m.userAgent ?? "none"); ES=\(m.capabilities.eventSource)/SSE=\(m.capabilities.sseConnected) Canvas=\(m.capabilities.canvas) SVG=\(m.capabilities.svg) fetch=\(m.capabilities.fetch) rAF=\(m.capabilities.requestAnimationFrame); keys=[\(m.remoteKeys.joined(separator: ","))]; text=\(a.chamorroTextAnswer ?? "n/a"); readings=[\(obsSummary)]; HomeBack=\(homeBackText); saw=\(a.personSees ?? "n/a"); homeAnswer=\(homeAnswer ?? "n/a"); SSE \(sseText); Fetch \(fetchText)",
                decision: decision
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step G1: Test page via Hafa TV handoff (browser, keys, `å ñ ǻ '`, SSE vs 100 ms fetch, Home)",
                answer: "Not proven", decision: "Games early look not proven."
            ))
        }

        // Step G2
        if let g2 = stepById("stepG2"), let a = lastCompletedAttempt(g2), g2.status == "completed" {
            var missing: [String] = []
            if a.actionSent == nil { missing.append(a.note ?? "launch not sent") }
            if a.exactMatch != true { missing.append(a.note ?? "test page did not match/load") }
            if a.homeBroughtHafaTVBack != true { missing.append("Home did not bring Hafa TV back") }
            if a.personSees != "Hafa TV" { missing.append("person saw \(a.personSees ?? "n/a")") }
            if a.personAnswer != "y" { missing.append("person answered \(a.personAnswer ?? "n/a")") }
            let ok = missing.isEmpty
            decisions.append(ProbeDecisionItem(
                question: "Step G2: Test page launched directly from Vizio Home + Home return",
                answer: ok
                    ? "Pass (reading=\(a.readingOnTestPage?.readingClass ?? "none"), HomeBack=true, saw=Hafa TV)"
                    : "Not proven (\(missing.joined(separator: "; ")))",
                decision: ok ? "Direct launch from Vizio Home works as fallback for games."
                             : "Direct launch from Vizio Home not proven/failed."
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step G2: Test page launched directly from Vizio Home + Home return",
                answer: "Not proven", decision: "Direct launch fallback not proven."
            ))
        }

        // Step 8: Return from Jellyfin
        let step8ReturnPass: Bool
        if let s8 = stepById("step8"), let a = lastCompletedAttempt(s8), s8.status == "completed" {
            let preConfirmedJellyfin = a.screenObservations?.last(where: { $0.phase == "beforeSend" })?.personSees == "Jellyfin"
            var missing: [String] = []
            if !preConfirmedJellyfin { missing.append("Jellyfin was not confirmed on TV before send") }
            if a.actionSent == nil { missing.append(a.note ?? "return not sent") }
            if a.exactMatch != true { missing.append(a.note ?? "return did not reach live Hafa TV") }
            if a.personSees != "Hafa TV" { missing.append("person saw \(a.personSees ?? "n/a")") }
            if a.personAnswer != "y" { missing.append("person answered \(a.personAnswer ?? "n/a")") }
            step8ReturnPass = missing.isEmpty
            decisions.append(ProbeDecisionItem(
                question: "Step 8: Return to Hafa TV from Jellyfin via Vizio Home",
                answer: step8ReturnPass ? "Pass (live in \(Self.fmtSec(a.liveMs).map { "\($0) s" } ?? "n/a"))"
                                        : "Not proven (\(missing.joined(separator: "; ")))",
                decision: step8ReturnPass ? "Offer Return to Hafa TV from Jellyfin."
                                          : "Return from Jellyfin not proven/failed: page says \"Press Home on the TV remote.\""
            ))
        } else {
            step8ReturnPass = false
            decisions.append(ProbeDecisionItem(
                question: "Step 8: Return to Hafa TV from Jellyfin via Vizio Home",
                answer: "Not proven", decision: "Return from Jellyfin not proven: page says \"Press Home on the TV remote.\""
            ))
        }

        // Step 8b: Jellyfin OK immediately followed by YouTube, watch 15 s from OK (main holds 13 s from OK)
        if let s8b = stepById("step8b"), let a = lastCompletedAttempt(s8b), s8b.status == "completed" {
            if a.jellyfinOpenBegan != true || a.note == "jellyfinNeverBegan" {
                decisions.append(ProbeDecisionItem(
                    question: "Step 8b: Does YouTube stay on screen for 15 s from OK when sent right after OK on Jellyfin?",
                    answer: "Not proven (opening Jellyfin never began; note=\(a.note ?? "none"))",
                    decision: "Slow page-move check not proven (opening Jellyfin did not begin)."
                ))
            } else if a.note == "sentTooLate" {
                decisions.append(ProbeDecisionItem(
                    question: "Step 8b: Does YouTube stay on screen for 15 s from OK when sent right after OK on Jellyfin?",
                    answer: "Not proven: sent too late (\(a.okToSendMs.map { "\($0) ms" } ?? "n/a") from OK)",
                    decision: "Slow page-move check not proven: sent too late (repeat pressing Enter right after OK)."
                ))
            } else if a.note == "youtubeNeverOpened" || (a.actionSent != nil && a.matchMs == nil) {
                decisions.append(ProbeDecisionItem(
                    question: "Step 8b: Does YouTube stay on screen for 15 s from OK when sent right after OK on Jellyfin?",
                    answer: "YouTube never opened (okToSend=\(a.okToSendMs.map { "\($0) ms" } ?? "n/a"), person=\(a.personAnswer ?? "n/a"), saw=\(a.personSees ?? "n/a"), dispatch=\(a.dispatchResult))",
                    decision: "YouTube never opened; cannot judge whether Jellyfin came back over it (not proven)."
                ))
            } else if let note = a.note, note.hasPrefix("lostYouTubeAt_") {
                let rest = note.dropFirst("lostYouTubeAt_".count)
                let digits = rest.prefix(while: { $0.isNumber })
                let lostMs = Int(digits) ?? 0
                let pastHold = lostMs > timing.step8bHoldLimitMs
                let afterMs = rest.dropFirst(digits.count)
                let readingScreen = afterMs.hasPrefix("ms_") ? String(afterMs.dropFirst(3)) : "unknown"
                let personSaw = a.personSees
                let isJellyfin = personSaw == "Jellyfin" ||
                    (personSaw == nil && (readingScreen == "jellyfin" || readingScreen == "launcher" || readingScreen == "web"))
                let screenDesc = personSaw.map { "\($0) (reading: \(readingScreen))" } ?? readingScreen
                let answerText: String
                let decisionText: String
                if isJellyfin {
                    answerText = "\(pastHold ? "Fail" : "Returned within 13 s") (\(note), saw \(screenDesc), measured from OK; okToSend=\(a.okToSendMs.map { "\($0) ms" } ?? "n/a"); person=\(a.personAnswer ?? "n/a"))"
                    decisionText = pastHold
                        ? "Jellyfin came back over YouTube past 13 s from OK (saw \(screenDesc)) — the 13 s hold must be longer."
                        : "Jellyfin came back over YouTube within 13 s from OK (saw \(screenDesc)); the 13 s hold covers it."
                } else {
                    answerText = "Left YouTube for \(screenDesc) at \(lostMs) ms from OK (\(note); okToSend=\(a.okToSendMs.map { "\($0) ms" } ?? "n/a"); person=\(a.personAnswer ?? "n/a"))"
                    decisionText = "YouTube left screen for \(screenDesc) at \(lostMs) ms from OK (not Jellyfin); slow page-move check not proven."
                }
                decisions.append(ProbeDecisionItem(
                    question: "Step 8b: Does YouTube stay on screen for 15 s from OK when sent right after OK on Jellyfin?",
                    answer: answerText,
                    decision: decisionText
                ))
            } else {
                var missing: [String] = []
                if a.actionSent == nil { missing.append(a.note ?? "YouTube not sent") }
                if a.exactMatch != true { missing.append(a.note ?? "hold incomplete") }
                if a.personSees != "the app" { missing.append("person saw \(a.personSees ?? "n/a")") }
                if a.jellyfinStartedBeforeYouTube != "y" {
                    missing.append("Jellyfin started before YouTube: \(a.jellyfinStartedBeforeYouTube ?? "n/a")")
                }
                if a.personAnswer != "y" { missing.append("person answered \(a.personAnswer ?? "n/a")") }
                let ok = missing.isEmpty
                decisions.append(ProbeDecisionItem(
                    question: "Step 8b: Does YouTube stay on screen for 15 s from OK when sent right after OK on Jellyfin?",
                    answer: ok ? "Pass (okToSend=\(a.okToSendMs.map { "\($0) ms" } ?? "n/a"), YouTube opened at \(a.matchMs ?? 0) ms from send and held \(Int(timing.step8bHoldSeconds.rounded())) s from OK; person saw the app)"
                               : "Not proven (\(missing.joined(separator: "; ")))",
                    decision: ok ? "YouTube stayed past 13 s from OK; 13 s hold is enough."
                                 : "Slow page-move check not proven (\(missing.joined(separator: "; ")))."
                ))
            }
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 8b: Does YouTube stay on screen for 15 s from OK when sent right after OK on Jellyfin?",
                answer: "Not proven", decision: "Slow page-move check not proven."
            ))
        }

        // Step 9: Power-on launch (requires bootHome as the first power-on reading)
        if let s9 = stepById("step9"), let a = lastCompletedAttempt(s9), s9.status == "completed" {
            var missing: [String] = []
            if a.firstPowerOnClass != "bootHome" {
                missing.append("first power-on reading was \(a.firstPowerOnClass ?? "none"), not bootHome")
            }
            if a.actionSent == nil { missing.append(a.note ?? "YouTube not sent") }
            if a.exactMatch != true || (a.matchMs ?? 999_999) > 10_000 { missing.append(a.note ?? "no exact YouTube match within 10 s") }
            if a.personSees != "the app" { missing.append("person saw \(a.personSees ?? "n/a")") }
            if a.personAnswer != "y" { missing.append("person answered \(a.personAnswer ?? "n/a")") }
            let ok = missing.isEmpty
            decisions.append(ProbeDecisionItem(
                question: "Step 9: Launch YouTube at the first power-on reading (bootHome, 10 s limit)",
                answer: ok ? "Pass from bootHome (\(Self.fmtSec(a.matchMs).map { "\($0) s" } ?? "n/a"))"
                           : "Fail/Not proven (\(missing.joined(separator: "; ")))",
                decision: ok ? "Direct YouTube launch from bootHome works (proves the TV accepts a native launch during bootHome; does not prove live-service behavior, because main reopens Vizio Home at the first bootHome reading)."
                             : "Power-on state sends nothing and says \"The TV just turned on. Try again in a moment, or tap Return to Hafa TV.\""
            ))
        } else {
            decisions.append(ProbeDecisionItem(
                question: "Step 9: Launch YouTube at the first power-on reading (bootHome, 10 s limit)",
                answer: "Not proven",
                decision: "Power-on state sends nothing and says \"The TV just turned on. Try again in a moment, or tap Return to Hafa TV.\""
            ))
        }

        // Step 7 (optional, last)
        if let s7 = stepById("step7"), s7.status == "completed" {
            let fromHafa = s7.attempts.last(where: { $0.subLabel == "fromHafaTV" && $0.personAnswer != nil })
                ?? s7.attempts.last(where: { $0.subLabel == "fromHafaTV" })
            let fromYT = s7.attempts.last(where: { $0.subLabel == "fromYouTube" && $0.personAnswer != nil })
                ?? s7.attempts.last(where: { $0.subLabel == "fromYouTube" })
            let hafaOk = fromHafa?.actionSent != nil && fromHafa?.personAnswer == "y" &&
                fromHafa?.personSees == "Jellyfin" && fromHafa?.exactMatch == true &&
                (fromHafa?.matchMs ?? 999_999) <= 10_000
            let ytOk = fromYT?.actionSent != nil && fromYT?.personAnswer == "y" &&
                fromYT?.personSees == "Jellyfin" && fromYT?.exactMatch == true &&
                (fromYT?.matchMs ?? 999_999) <= 10_000
            let bothOk = hafaOk && ytOk
            decisions.append(ProbeDecisionItem(
                question: "Step 7 (optional): Direct Jellyfin launch (from Hafa TV and from YouTube)",
                answer: "fromHafaTV=(y:\(fromHafa?.personAnswer ?? "n/a"), saw:\(fromHafa?.personSees ?? "n/a"), exact:\(fromHafa?.exactMatch == true)), fromYouTube=(y:\(fromYT?.personAnswer ?? "n/a"), saw:\(fromYT?.personSees ?? "n/a"), exact:\(fromYT?.exactMatch == true))",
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
        PRIVATE: Do NOT share this terminal output. Copy only the public-safe
        summary block below into issue #55.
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
        if record.outcome != "completed", let nextCode = nextResumeStepCode() {
            let needsMoreTime = stopReason == "clockLimit" || elapsedSessionSeconds() >= effectiveClockLimitSeconds
            let moreFlag = needsMoreTime ? " --more-time" : ""
            terminal.write("\nTo resume from Step \(nextCode) keeping this recording\(needsMoreTime ? " (with 15 more minutes)" : ""), paste:\n")
            terminal.write("  \(resumeCommandPrefix) --resume \(ProbeCLI.shellQuoted(recorder.fileURL.path)) --from \(nextCode)\(moreFlag)\n")
        }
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
        var initialLive: Bool = true
        var jellyfinPlaybackClass: String = "launcher"
        var youtubePlaybackChangesMessage: Bool = false
        var directJellyfinReportsSelf: Bool = false
        var powerOnLaunchWorks: Bool = false
        var homeReturnWorks: Bool = true
        var appDelayMs: [NativeApp: Int] = [:]
        var failApps: Set<NativeApp> = []
        var returnLandsOnBootHome: Bool = false
        var normalizeHomeOutcome: ProbeDispatchOutcome = .acceptedByTV(replyMs: 20)
        var jellyfinReleaseDelayMs: Int = 0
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
    private var transientReadDropsRemaining = 0
    private var recordedAutoSends: [String] = []
    private var jellyfinRaceStarted = false
    private var jellyfinEventReceived = false
    private var jellyfinOKAt: TimeInterval?
    private var jellyfinReleasedAt: TimeInterval?
    private(set) var pumpHostCalls = 0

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
        self.liveSession = behavior.initialLive && behavior.initialClass == "launcher" && behavior.initialExact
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
    func failNextReadsTransiently(_ count: Int) { transientReadDropsRemaining = max(0, count) }
    func setState(readingClass: String, app: String? = nil, exact: Bool = true, live: Bool = false) {
        currentClass = readingClass
        currentApp = app
        currentExact = exact
        liveSession = live
    }

    func emitJellyfinChildEvent(okAt: TimeInterval? = nil, releasedAt: TimeInterval? = nil) {
        let now = ProcessInfo.processInfo.systemUptime
        jellyfinEventReceived = true
        let resolvedOK = okAt ?? jellyfinOKAt ?? now
        jellyfinOKAt = resolvedOK
        jellyfinReleasedAt = releasedAt ?? (resolvedOK + Double(behavior.jellyfinReleaseDelayMs) / 1000.0)
    }

    func setJellyfinOKAt(_ timestamp: TimeInterval?) {
        if let ts = timestamp {
            emitJellyfinChildEvent(okAt: ts)
        } else {
            jellyfinEventReceived = false
            jellyfinOKAt = nil
            jellyfinReleasedAt = nil
        }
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

    func waitForHostEvent(timeout: TimeInterval) async {
        try? await Task.sleep(for: .milliseconds(max(1, Int((timeout * 1000).rounded()))))
    }

    func markJellyfinRaceStart() {
        jellyfinRaceStarted = true
        jellyfinEventReceived = false
        jellyfinOKAt = nil
        jellyfinReleasedAt = nil
    }

    func jellyfinOKTimestamp() -> TimeInterval? {
        jellyfinEventReceived ? jellyfinOKAt : nil
    }

    func jellyfinReleaseTimestamp() -> TimeInterval? {
        jellyfinEventReceived ? jellyfinReleasedAt : nil
    }

    func jellyfinOpenBegan() async -> Bool {
        jellyfinRaceStarted && jellyfinEventReceived && jellyfinReleasedAt != nil
    }

    func drainAutoSends() -> [String] {
        let out = recordedAutoSends
        recordedAutoSends.removeAll()
        return out
    }

    func pumpHost() async throws {
        pumpHostCalls += 1
        guard connected else { throw HomeError.offline }
        // Simulate normal automatic return only when pause is ended and TV is on Vizio Home
        if !isAutoReturnPaused, !autoReturnDispatchedForCurrentHome {
            if currentClass == "bootHome" {
                sentActions.append("normalizeHome")
                let outcome = behavior.normalizeHomeOutcome
                recordedAutoSends.append("normalizeHome:\(outcome.label)\(outcome.replyMs.map { "(\($0)ms)" } ?? "")")
                switch outcome {
                case .acceptedByTV:
                    currentClass = "home"
                    currentExact = true
                case .pairingRejected:
                    connected = false
                    throw PairingFailure.pairingRejected
                case .uncertain:
                    connected = false
                    throw HomeError.offline
                case .notSent:
                    return
                }
            }
            if currentClass == "home" {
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
    }

    func readDetailed(elapsedMs: Int) async throws -> ProbeReadingRecord {
        if transientReadDropsRemaining > 0 {
            transientReadDropsRemaining -= 1
            throw PairingFailure.unavailable
        }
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
        currentClass = behavior.returnLandsOnBootHome ? "bootHome" : "home"
        currentApp = nil
        currentExact = !behavior.returnLandsOnBootHome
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
    static func randomPhoneToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    static func resolveAssetScript(_ fileName: String, executableDir: URL) -> String? {
        let candidates = [
            executableDir.appendingPathComponent("assets/\(fileName)").path,
            FileManager.default.currentDirectoryPath + "/\(fileName)",
            executableDir.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
                .appendingPathComponent(fileName).path
        ]
        return candidates.first { FileManager.default.fileExists(atPath: $0) }
    }

    static func resolveProbeServerScript(executableDir: URL) -> String? {
        resolveAssetScript("probe-server.mjs", executableDir: executableDir)
    }

    static func renderTerminalQR(nodePath: String, qrScriptPath: String?, url: String) -> String? {
        guard let qrScriptPath, FileManager.default.fileExists(atPath: qrScriptPath) else { return nil }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        proc.arguments = [qrScriptPath, url]
        let outPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = FileHandle.nullDevice
        guard ProbePreflight.runBounded(proc, timeoutSeconds: 5.0) == 0 else { return nil }
        let data = outPipe.fileHandleForReading.readDataToEndOfFile()
        guard let text = String(data: data, encoding: .utf8), !text.isEmpty else { return nil }
        return text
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

    static func shellQuoted(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    private static func shellArg(_ value: String) -> String {
        if value.rangeOfCharacter(from: CharacterSet(charactersIn: " \t\"'\\$`!#&*()[]{}|;<>?")) == nil {
            return value
        }
        return shellQuoted(value)
    }

    @MainActor
    static func runRehearsal(outDir: String?, resumeFile: String? = nil,
                             fromStep: String? = nil, moreTime: Bool = false,
                             executableDir: URL,
                             executablePath: String? = nil) async throws {
        let fm = FileManager.default
        ProbePreflight.cleanupStaleScratchFolders(prefixes: ["hafa-tv-rehearse-"])
        let scratch = fm.temporaryDirectory.appendingPathComponent("hafa-tv-rehearse-" + UUID().uuidString)
        try fm.createDirectory(at: scratch, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: scratch) }

        let recorder: ProbeRecorder
        let initialRecord: ProbeRecord?
        if let resumeFile {
            let loaded = try ProbeRecorder.loadForResume(filePath: resumeFile)
            guard loaded.record.rehearsal else { throw HomeError.usage }
            recorder = loaded.recorder
            initialRecord = loaded.record
        } else {
            let targetOut: String
            if let outDir {
                targetOut = outDir
            } else {
                let autoOut = fm.temporaryDirectory.appendingPathComponent("hafa-tv-rehearse-out-" + UUID().uuidString)
                try fm.createDirectory(at: autoOut, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                targetOut = autoOut.path
            }
            recorder = try ProbeRecorder(outDir: targetOut)
            initialRecord = nil
        }

        guard let scriptPath = resolveProbeServerScript(executableDir: executableDir) else {
            throw HomeError.child
        }
        let qrScriptPath = resolveAssetScript("probe-qr.mjs", executableDir: executableDir)
        let host = "placeholder.shimizu-technology.com"
        let (cert, key) = try generateSyntheticCert(in: scratch, host: host)
        let nodePath = [
            ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"],
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node"
        ].compactMap { $0 }.first { fm.isExecutableFile(atPath: $0) } ?? "/opt/homebrew/bin/node"

        let phoneToken = randomPhoneToken()
        let previewPhoneURL = "https://\(host):8758/phone/\(phoneToken)"

        let terminal = InteractiveTerminal()
        // Rehearsal starts non-live just like a real session after unloading the installed daemon.
        var behavior = FakeProbeTV.Behavior()
        behavior.initialClass = "launcher"
        behavior.initialExact = true
        behavior.initialLive = false
        let fakeTV = FakeProbeTV(behavior: behavior)
        let server = NodeProbeTestServer(
            nodePath: nodePath, scriptPath: scriptPath,
            name: host, cert: cert, key: key,
            localAddress: "127.0.0.1", tvAddress: "127.0.0.1", port: 0,
            phoneToken: phoneToken
        )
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
            },
            initialRecord: initialRecord,
            startFromStepCode: fromStep,
            moreTime: moreTime,
            preSessionPhoneURL: previewPhoneURL,
            renderQR: { url in renderTerminalQR(nodePath: nodePath, qrScriptPath: qrScriptPath, url: url) },
            resumeCommandPrefix: "\(shellArg(executablePath ?? executableDir.appendingPathComponent("hafa-tv-home").path)) probe --rehearse"
        )
        defer { Task { await fakeTV.close() } }
        _ = try await runner.run()
    }

    @MainActor
    static func runLive(config: Configuration, outDir: String?,
                        resumeFile: String? = nil, fromStep: String? = nil,
                        moreTime: Bool = false,
                        executablePath: String? = nil, configPath: String? = nil) async throws {
        let probePort = try ProbePreflight.validateProbePort(config.settings.probePort)
        guard ProbePreflight.isNormalServiceStopped() else { throw HomeError.serviceRunning }
        guard !Configuration.hasUnfinishedJournal(in: config.settings.stateDir) else { throw HomeError.unfinishedAction }
        ProbePreflight.cleanupStaleScratchFolders(prefixes: ["hafa-tv-probe-home-"])

        let recorder: ProbeRecorder
        let initialRecord: ProbeRecord?
        if let resumeFile {
            let loaded = try ProbeRecorder.loadForResume(filePath: resumeFile)
            guard !loaded.record.rehearsal else { throw HomeError.usage }
            recorder = loaded.recorder
            initialRecord = loaded.record
        } else {
            guard let outDir else { throw HomeError.usage }
            recorder = try ProbeRecorder(outDir: outDir)
            initialRecord = nil
        }

        let jellyfinTarget = try ProbeWebTarget.jellyfin(localAddress: config.settings.localAddress)
        let testPageTarget = try ProbeWebTarget.testPage(host: config.settings.hostname, port: probePort)
        let scriptPath = config.assets.appendingPathComponent("probe-server.mjs").path
        guard FileManager.default.fileExists(atPath: scriptPath) else { throw HomeError.child }
        let qrScriptPath = config.assets.appendingPathComponent("probe-qr.mjs").path

        let phoneToken = randomPhoneToken()
        let phoneURL = "https://\(config.settings.hostname):\(probePort)/phone/\(phoneToken)"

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
                phoneToken: phoneToken,
                onKey: { key in terminal.write("  [TV key] \(key)\n") }
            )
            let runner = ProbeRunner(
                tv: liveTV,
                server: server,
                terminal: terminal,
                recorder: recorder,
                timing: .live,
                rehearsal: false,
                checkNormalServiceStopped: ProbePreflight.isNormalServiceStopped,
                checkUnfinishedAction: { Configuration.hasUnfinishedJournal(in: config.settings.stateDir) },
                initialRecord: initialRecord,
                startFromStepCode: fromStep,
                moreTime: moreTime,
                preSessionPhoneURL: phoneURL,
                renderQR: { url in renderTerminalQR(nodePath: config.node, qrScriptPath: qrScriptPath, url: url) },
                resumeCommandPrefix: {
                    let bin = shellArg(executablePath ?? "hafa-tv-home")
                    if let configPath {
                        return "\(bin) --config \(shellArg(configPath)) probe"
                    }
                    return "\(bin) probe"
                }()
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
/// Never cheats automatic return: pressing Home goes to Vizio Home (paused), and Hafa TV
/// returns ONLY when the probe explicitly unpauses automatic return.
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
        if prompt.contains("press Enter AT ONCE to send YouTube") {
            fakeTV.setState(readingClass: fakeTV.behavior.jellyfinPlaybackClass, app: nil, exact: true, live: false)
            fakeTV.emitJellyfinChildEvent()
        } else if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") {
            fakeTV.setState(readingClass: fakeTV.behavior.jellyfinPlaybackClass, app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            // Pressing Home while automatic return is paused lands on Vizio Home, NOT Hafa TV.
            fakeTV.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen") {
            // Pressing Home while paused lands on Vizio Home; ensureHafaTVLive must unpause return.
            fakeTV.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("open YouTube with the TV remote") {
            fakeTV.setState(readingClass: "recordedApp", app: NativeApp.youtube.rawValue, exact: true, live: false)
        }
        let ans = await inner.readLine(prompt: prompt)
        if inStep9 && prompt.contains("Ready?") && ans == "" {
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
