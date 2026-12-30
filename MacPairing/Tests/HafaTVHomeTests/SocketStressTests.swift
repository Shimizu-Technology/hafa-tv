import Darwin
import Foundation
import os
import Testing
@testable import HafaTVHome
import HafaTVOperator
import HafaTVOperatorPairing
@testable import HafaTVPairing

// Synthetic fixtures only. Real Unix socket, real clock, real PrivateDirectory disk sync.
private let stressTarget = try! Target(
    stableID: "synthetic-stress-tv",
    model: "V655-G9",
    leafSHA256: Data(repeating: 19, count: 32)
)
private let stressLauncher = try! FixedLauncher(host: "launcher.example.test")
private let stressLauncherURL = "https://launcher.example.test:8754/"
private let stressJellyfinURL = "http://10.0.0.10:8753/web/index.html"
private let stressToken = try! PairingToken(bytes: Data("synthetic-stress-token".utf8))
private let stressFirmware = "synthetic-fw-stress"
private let stressRuntime = try! VizioAppIdentifier(appID: "17", namespace: 4)
private let stressHome = try! VizioAppIdentifier(appID: "synthetic-home", namespace: 4, message: "https://home.example.test/")
private let stressYouTube = try! VizioAppIdentifier(appID: "synthetic-yt", namespace: 2)
private let stressRegistry = try! VerifiedNativeAppRegistry(
    target: stressTarget,
    firmware: stressFirmware,
    runtime: [stressRuntime],
    mappings: [
        .youtube: try! VerifiedNativeAppMapping(firmware: stressFirmware, launch: stressYouTube, readback: [stressYouTube])
    ],
    recordedHome: stressHome
)
private let stressContext = FavoriteAppsContext(registry: stressRegistry, status: .recorded)
private let stressLocation = Location(address: "192.0.2.77", port: 7345)

private enum StressScreen: Sendable {
    case launcher
    case home
}

private actor StressFakeTV: LaunchTransport {
    nonisolated let leafSHA256 = stressTarget.leafSHA256
    private var screen: StressScreen = .launcher
    private(set) var sendCount = 0
    private(set) var firstSendAt: ContinuousClock.Instant?

    func setScreen(_ next: StressScreen) { screen = next }

    func exchange(_ request: VizioRequest) async throws -> Data {
        switch request.path {
        case "/state/device/deviceinfo":
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-stress","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-stress-tv"}}}}"#.utf8)
        case PanelReader.powerPath:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":1}}"#.utf8)
        case PanelReader.inputPath:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":"SMARTCAST"}}"#.utf8)
        case NativeAppLaunch.currentAppPath:
            switch screen {
            case .launcher:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"https://launcher.example.test:8754/"}}}"#.utf8)
            case .home:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"https://home.example.test/"}}}"#.utf8)
            }
        default:
            throw PairingFailure.unavailable
        }
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard window.claim() else { throw PairingFailure.unavailable }
        sendCount += 1
        if firstSendAt == nil { firstSendAt = ContinuousClock.now }
        screen = .launcher
        return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
    }

    func close() {}
}

private actor StressSingleLaunchTransport: LaunchTransport {
    nonisolated let leafSHA256 = stressTarget.leafSHA256
    private let tv: StressFakeTV
    private var busy = false

    init(_ tv: StressFakeTV) { self.tv = tv }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        return try await tv.exchange(request)
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        return try await tv.dispatch(request, window: window)
    }

    func close() {}
}

private actor StressSingleTransport: VizioTransport {
    nonisolated let leafSHA256 = stressTarget.leafSHA256
    private let tv: StressFakeTV
    private var busy = false

    init(_ tv: StressFakeTV) { self.tv = tv }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        return try await tv.exchange(request)
    }

    func close() {}
}

private final class StressPairingStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: Entry] = [
        stressTarget.account: .credential(Record(
            account: stressTarget.account,
            model: stressTarget.model,
            leafSHA256: stressTarget.leafSHA256,
            clientID: UUID(),
            token: stressToken.bytes
        ))
    ]
    func read(_ account: String) throws -> Entry? { lock.withLock { entries[account] } }
    func insert(_ record: Record) throws { lock.withLock { entries[record.account] = .credential(record) } }
    func replace(_ account: String, with entry: Entry) throws { lock.withLock { entries[account] = entry } }
    func delete(_ account: String) throws { lock.withLock { entries[account] = nil } }
}

private final class StressDaemonHost: DaemonHostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var revision = 0

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: HostOutput.self)
        lock.withLock { continuation = cont }
        emitState("idle")
        return stream
    }

    func emitState(_ state: String, extra: String = "") {
        let rev: Int = lock.withLock {
            revision += 1
            return revision
        }
        let cont = lock.withLock { continuation }
        cont?.yield(.line(Data("{\"revision\":\(rev),\"state\":\"\(state)\"\(extra)}".utf8)))
    }

    func send(_ line: Data) -> Bool {
        guard let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let action = obj["action"] as? String else { return true }
        switch action {
        case "start", "relaunch":
            emitState("launchPending")
        case "launchAccepted":
            emitState("waiting")
            Task {
                try? await Task.sleep(for: .milliseconds(20))
                self.emitState("comparing", extra: ",\"comparison\":\"abcdef012345\"")
            }
        case "match":
            emitState("active")
        case "launchNotSent":
            emitState("ended")
        default:
            break
        }
        return true
    }

    func observeTileProof(_ observation: PanelObservation, jellyfin: String) async {}

    func close() async {
        let cont: AsyncStream<HostOutput>.Continuation? = lock.withLock {
            defer { continuation = nil }
            return continuation
        }
        cont?.finish()
    }

    var exitedCleanly: Bool { true }
}

private func makeShortStressDir() throws -> URL {
    let tag = String(UUID().uuidString.prefix(8)).lowercased()
    let base = URL(fileURLWithPath: "/private/tmp/hs-\(tag)", isDirectory: true)
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o755])
    let resolved = try #require(realpath(base.path, nil))
    defer { free(resolved) }
    return URL(fileURLWithPath: String(cString: resolved), isDirectory: true)
}

private func stressConnect(_ path: String) -> Int32 {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return -1 }
    var yes: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    let bytes = Array(path.utf8)
    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
        for i in 0..<bytes.count { raw[i] = bytes[i] }
        raw[bytes.count] = 0
    }
    let rc = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
            Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    if rc != 0 {
        Darwin.close(fd)
        return -1
    }
    return fd
}

private func stressWriteAll(_ fd: Int32, _ data: Data) -> Bool {
    var offset = 0
    while offset < data.count {
        let n = data.withUnsafeBytes { raw in
            Darwin.write(fd, raw.baseAddress!.advanced(by: offset), data.count - offset)
        }
        if n > 0 { offset += n }
        else if n < 0 && errno == EINTR { continue }
        else { return false }
    }
    return true
}

private func stressReadUntilEOF(_ fd: Int32, timeoutMs: Int32 = 3000) -> Int {
    var total = 0
    var buf = [UInt8](repeating: 0, count: 1024)
    while true {
        var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        let pr = Darwin.poll(&pfd, 1, timeoutMs)
        if pr <= 0 { break }
        let n = Darwin.read(fd, &buf, buf.count)
        if n > 0 { total += n }
        else if n == 0 { break }
        else if errno == EINTR { continue }
        else { break }
    }
    return total
}

private struct StressResult: Sendable {
    let name: String
    let requests: Int
    let logLines: Int
    let homeToSendMs: Int?
    let stopMs: Int
}

private enum StressCommand: String, CaseIterable, Sendable {
    case state
    case ask
    case go
    case pause
    case resume
    case garbage
    case halfLines = "half lines"

    var payload: Data {
        switch self {
        case .state: Data("{\"command\":\"state\"}\n".utf8)
        case .ask: Data("{\"command\":\"ask\",\"what\":\"YouTube\"}\n".utf8)
        case .go: Data("{\"command\":\"go\",\"ticket\":\"0123456789abcdef0123456789abcdef\"}\n".utf8)
        case .pause: Data("{\"command\":\"pause\",\"minutes\":15}\n".utf8)
        case .resume: Data("{\"command\":\"resume\"}\n".utf8)
        case .garbage: Data("not-valid-json-at-all\n".utf8)
        case .halfLines: Data("{\"command\":\"sta".utf8)
        }
    }

    var isHalfLine: Bool { self == .halfLines }
}

private func runOneStressCase(_ cmd: StressCommand, loopDuration: Duration = .seconds(10)) async throws -> StressResult {
    let privRoot = FileManager.default.temporaryDirectory.appendingPathComponent("hs-priv-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: privRoot, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: privRoot) }
    let stateURL = privRoot.appendingPathComponent("state", isDirectory: true)
    try FileManager.default.createDirectory(at: stateURL, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: stateURL.path)

    let root = try makeShortStressDir()
    defer { try? FileManager.default.removeItem(at: root) }
    let statusURL = root.appendingPathComponent("st", isDirectory: true)
    try FileManager.default.createDirectory(at: statusURL, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o750])
    _ = chown(statusURL.path, uid_t(bitPattern: -1), getegid())
    try FileManager.default.setAttributes([.posixPermissions: 0o750], ofItemAtPath: statusURL.path)

    let privDir = try PrivateDirectory(stateURL.path)
    let tv = StressFakeTV()
    let store = StressPairingStore()
    let logCount = OSAllocatedUnfairLock<Int>(initialState: 0)
    let hostBox = OSAllocatedUnfairLock<StressDaemonHost?>(initialState: nil)

    let gate = TurnGate(
        load: { try privDir.data("Turn.json", limit: 65536) },
        save: { req in try privDir.save(data: req.payload, to: "Turn.json", replaceUnsafe: true) }
    )

    // In the pause case, setPause still performs real PrivateDirectory F_FULLFSYNC to Pause.json,
    // while readPause/isPaused stay unpaused so we measure whether looping pause starves automatic return.
    let readPauseClosure: @Sendable () throws -> Date? = {
        cmd == .pause ? nil : try privDir.load("Pause.json", as: Date.self)
    }
    let isPausedClosure: @Sendable (Date) throws -> Bool = { now in
        cmd == .pause ? false : try (privDir.load("Pause.json", as: Date.self) ?? .distantPast) > now
    }

    let socketConfig = ControlSocketConfig(statusDir: statusURL.path, allowedUID: geteuid(), sharedGID: getegid())
    let runtime = DaemonRuntime(
        now: { ContinuousClock.now },
        wallNow: { Date() },
        schedule: TurnGate.defaultScheduler,
        sleep: { try? await Task.sleep(for: $0) },
        connect: { g in
            let coordinator = PairingCoordinator(store: store, launcher: stressLauncher, nativeApps: stressRegistry, gate: g)
            let channel = VizioChannel(transport: StressSingleLaunchTransport(tv), nativeApps: stressRegistry)
            try await coordinator.resume(selected: stressTarget, peer: channel)
            let pollReader = PanelReader(token: stressToken) { StressSingleTransport(tv) }
            let tileReader = PanelReader(token: stressToken) { StressSingleTransport(tv) }
            let phoneReader = PanelReader(token: stressToken) { StressSingleTransport(tv) }
            return Connection(
                location: stressLocation,
                context: stressContext,
                home: stressHome,
                coordinator: coordinator,
                reader: pollReader,
                tileReader: tileReader,
                phoneReader: phoneReader
            )
        },
        makeHost: { _, _ in
            let host = StressDaemonHost()
            hostBox.withLock { $0 = host }
            return host
        },
        isPaused: isPausedClosure,
        publishStatus: { _ in },
        clearNowStatus: {},
        launcherURL: stressLauncherURL,
        jellyfinURL: { _ in stressJellyfinURL },
        reconfirmDevice: {},
        readPause: readPauseClosure,
        setPause: { try privDir.save($0, to: "Pause.json") },
        clearPause: { try privDir.remove("Pause.json") },
        phoneActions: [.return, .youtube],
        socketConfig: socketConfig,
        phoneLog: { _ in logCount.withLock { $0 += 1 } }
    )

    let daemon = await MainActor.run { Daemon(gate: gate, runtime: runtime) }
    let daemonTask = Task { @MainActor in await daemon.run() }

    // Wait until connected, polled once, and socket open.
    let sockPath = statusURL.appendingPathComponent("tv.sock").path
    let readyDeadline = ContinuousClock.now + .seconds(5)
    while ContinuousClock.now < readyDeadline {
        if case .state(let st) = await daemon.phoneActions.handle(.state), st.reading.age != nil {
            break
        }
        try? await Task.sleep(for: .milliseconds(20))
    }
    hostBox.withLock { $0 }?.emitState("active")
    try? await Task.sleep(for: .milliseconds(100))

    let stopCallers = OSAllocatedUnfairLock<Bool>(initialState: false)
    let requestCounter = OSAllocatedUnfairLock<Int>(initialState: 0)
    let safetyEnd = ContinuousClock.now + loopDuration + .seconds(15)
    let payload = cmd.payload
    let isHalf = cmd.isHalfLine

    // Spawn 4 concurrent real-socket callers looping the command.
    var callerTasks: [Task<Void, Never>] = []
    for _ in 0..<4 {
        callerTasks.append(Task.detached(priority: .userInitiated) {
            while !stopCallers.withLock({ $0 }) && ContinuousClock.now < safetyEnd {
                let fd = stressConnect(sockPath)
                if fd < 0 {
                    try? await Task.sleep(for: .milliseconds(2))
                    continue
                }
                _ = stressWriteAll(fd, payload)
                if isHalf {
                    _ = stressReadUntilEOF(fd, timeoutMs: 2500)
                } else {
                    _ = stressReadUntilEOF(fd, timeoutMs: 1000)
                }
                Darwin.close(fd)
                requestCounter.withLock { $0 += 1 }
            }
        })
    }

    let loopStart = ContinuousClock.now
    try? await Task.sleep(for: .milliseconds(300))

    // Switch TV to Vizio Home while all 4 callers are hammering the socket.
    let homeAt = ContinuousClock.now
    await tv.setScreen(.home)

    // Let callers loop for the full 10 s window while watching for the automatic return send.
    let loopEnd = loopStart + loopDuration
    while ContinuousClock.now < loopEnd {
        try? await Task.sleep(for: .milliseconds(25))
    }

    let firstSend = await tv.firstSendAt
    let homeToSendMs: Int? = firstSend.map { sent in
        let d = homeAt.duration(to: sent)
        return Int(d.components.seconds * 1000 + d.components.attoseconds / 1_000_000_000_000_000)
    }

    // Measure stop time while the 4 callers are still active (matches real shutdown under load).
    let stopStart = ContinuousClock.now
    daemonTask.cancel()
    await daemonTask.value
    let stopDur = stopStart.duration(to: ContinuousClock.now)
    let stopMs = Int(stopDur.components.seconds * 1000 + stopDur.components.attoseconds / 1_000_000_000_000_000)

    stopCallers.withLock { $0 = true }
    for t in callerTasks { await t.value }

    return StressResult(
        name: cmd.rawValue,
        requests: requestCounter.withLock { $0 },
        logLines: logCount.withLock { $0 },
        homeToSendMs: homeToSendMs,
        stopMs: stopMs
    )
}

@Suite(.serialized,
       .timeLimit(.minutes(2)))
struct SocketStressTests {
    @Test func realSocketFourCallersLoopAllCommandsWithoutSlowingReturnOrStop() async throws {
        var results: [StressResult] = []
        for cmd in StressCommand.allCases {
            let res = try await runOneStressCase(cmd, loopDuration: .seconds(10))
            results.append(res)
            let sendText = res.homeToSendMs.map { "\($0) ms" } ?? "NO SEND (>9700 ms)"
            print("STRESS_ROW | \(res.name) | reqs=\(res.requests) | logs=\(res.logLines) | homeToSend=\(sendText) | stop=\(res.stopMs) ms")
        }
        for res in results {
            let sendMs = try #require(res.homeToSendMs, "automatic return did not send during \(res.name)")
            #expect(sendMs < 4000, "Vizio Home to send took \(sendMs) ms during \(res.name)")
            #expect(res.stopMs < 1500, "daemon stop took \(res.stopMs) ms during \(res.name)")
            #expect(res.logLines <= 20, "log volume was not bounded during \(res.name): \(res.logLines) lines")
        }
    }
}
