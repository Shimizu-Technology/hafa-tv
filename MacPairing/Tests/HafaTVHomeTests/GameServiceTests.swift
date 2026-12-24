import Darwin
import Foundation
import os
import Testing
@testable import HafaTVHome
import HafaTVOperator
import HafaTVOperatorPairing
@testable import HafaTVPairing

// Synthetic fixtures and injected clocks only. No real TV, no real waits over a second.
private let gTarget = try! Target(
    stableID: "synthetic-game-tv",
    model: "V655-G9",
    leafSHA256: Data(repeating: 9, count: 32)
)
private let gLauncher = try! FixedLauncher(host: "launcher.example.test")
private let gLauncherURL = "https://launcher.example.test:8754/"
private let gJellyfinURL = "http://10.0.0.10:8753/web/index.html"
private let gGamesHost = "games.example.test"
private let gGamesURL = "https://games.example.test:8757/"
private let gToken = try! PairingToken(bytes: Data("synthetic-game-token".utf8))
private let gFirmware = "synthetic-fw-g1"
private let gRuntime = try! VizioAppIdentifier(appID: "17", namespace: 4)
private let gHome = try! VizioAppIdentifier(appID: "synthetic-home", namespace: 4, message: "https://home.example.test/")
private let gYouTube = try! VizioAppIdentifier(appID: "synthetic-yt", namespace: 2)
private let gNetflix = try! VizioAppIdentifier(appID: "synthetic-nf", namespace: 3)

private let gRegistry = try! VerifiedNativeAppRegistry(
    target: gTarget,
    firmware: gFirmware,
    runtime: [gRuntime],
    mappings: [
        .youtube: try! VerifiedNativeAppMapping(firmware: gFirmware, launch: gYouTube, readback: [gYouTube]),
        .netflix: try! VerifiedNativeAppMapping(firmware: gFirmware, launch: gNetflix, readback: [gNetflix])
    ],
    recordedHome: gHome
)
private let gContext = FavoriteAppsContext(registry: gRegistry, status: .recorded)
private let gLocation = Location(address: "192.0.2.70", port: 7345)

private enum GameTestError: Error { case diskFull }

// MARK: - Injected Clock

private final class GameTestClock: @unchecked Sendable {
    private struct Entry {
        let id: UInt64
        let fireAt: ContinuousClock.Instant
        var cancelled: Bool
        let action: @Sendable () async -> Void
    }

    private final class Handle: TurnTimerHandle, @unchecked Sendable {
        private let id: UInt64
        private weak var clock: GameTestClock?
        init(id: UInt64, clock: GameTestClock) { self.id = id; self.clock = clock }
        func cancel() { clock?.cancel(id: id) }
    }

    private let lock = NSLock()
    private var current: ContinuousClock.Instant
    private var wall: Date
    private var nextID: UInt64 = 0
    private var entries: [Entry] = []

    init(
        start: ContinuousClock.Instant = ContinuousClock.now,
        wallStart: Date = Date(timeIntervalSince1970: 1_760_000_000)
    ) {
        self.current = start
        self.wall = wallStart
    }

    var now: ContinuousClock.Instant { lock.withLock { current } }
    var wallNow: Date { lock.withLock { wall } }
    func nowClosure() -> @Sendable () -> ContinuousClock.Instant { { [self] in self.now } }
    func wallClosure() -> @Sendable () -> Date { { [self] in self.wallNow } }
    func scheduler() -> TurnTimerScheduler { { [self] delay, action in self.schedule(after: delay, action: action) } }

    func cancellableSleep(_ duration: Duration) async {
        guard duration > .zero else { await Task.yield(); return }
        if Task.isCancelled { return }
        let state = OSAllocatedUnfairLock<(
            handle: (any TurnTimerHandle)?,
            cont: CheckedContinuation<Void, Never>?,
            done: Bool
        )>(initialState: (nil, nil, false))

        await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                let resumeNow: Bool = state.withLock { s in
                    if s.done || Task.isCancelled {
                        s.done = true
                        return true
                    }
                    s.cont = cont
                    s.handle = self.schedule(after: duration) {
                        let c: CheckedContinuation<Void, Never>? = state.withLock { s in
                            guard !s.done else { return nil }
                            s.done = true
                            s.handle = nil
                            defer { s.cont = nil }
                            return s.cont
                        }
                        c?.resume()
                    }
                    return false
                }
                if resumeNow { cont.resume() }
            }
        } onCancel: {
            let (h, c): ((any TurnTimerHandle)?, CheckedContinuation<Void, Never>?) = state.withLock { s in
                guard !s.done else { return (nil, nil) }
                s.done = true
                let h = s.handle
                let c = s.cont
                s.handle = nil
                s.cont = nil
                return (h, c)
            }
            h?.cancel()
            c?.resume()
        }
    }

    private func schedule(after delay: Duration, action: @escaping @Sendable () async -> Void) -> any TurnTimerHandle {
        let id: UInt64 = lock.withLock {
            nextID += 1
            let id = nextID
            entries.append(Entry(id: id, fireAt: current + delay, cancelled: false, action: action))
            return id
        }
        return Handle(id: id, clock: self)
    }

    private func cancel(id: UInt64) {
        lock.withLock {
            if let index = entries.firstIndex(where: { $0.id == id }) {
                entries[index].cancelled = true
            }
        }
    }

    func advance(by duration: Duration) async {
        let target = lock.withLock { current + duration }
        while true {
            let next: Entry? = lock.withLock {
                entries.removeAll(where: \.cancelled)
                guard let index = entries.indices.min(by: {
                    if entries[$0].fireAt == entries[$1].fireAt { return entries[$0].id < entries[$1].id }
                    return entries[$0].fireAt < entries[$1].fireAt
                }) else { return nil }
                guard entries[index].fireAt <= target else { return nil }
                let due = entries.remove(at: index)
                let delta = current.duration(to: due.fireAt)
                current = due.fireAt
                wall = wall.addingTimeInterval(Self.seconds(delta))
                return due
            }
            guard let due = next else { break }
            await due.action()
            await MainActor.run {}
        }
        lock.withLock {
            let remaining = current.duration(to: target)
            if remaining > .zero {
                current = target
                wall = wall.addingTimeInterval(Self.seconds(remaining))
            }
        }
        await MainActor.run {}
    }

    private static func seconds(_ d: Duration) -> TimeInterval {
        Double(d.components.seconds) + Double(d.components.attoseconds) / 1e18
    }
}

private func waitFor(
    timeout: Duration = .seconds(3),
    condition: @Sendable () async -> Bool
) async -> Bool {
    if await condition() { return true }
    let deadline = ContinuousClock.now + timeout
    while ContinuousClock.now < deadline {
        await Task.yield()
        if await condition() { return true }
        try? await Task.sleep(for: .milliseconds(2))
        if await condition() { return true }
    }
    return await condition()
}

private func stepClock(
    _ clock: GameTestClock,
    step: Duration = .milliseconds(50),
    maxSteps: Int = 200,
    until condition: @Sendable () async -> Bool
) async -> Bool {
    if await condition() { return true }
    for _ in 0..<maxSteps {
        await Task.yield()
        try? await Task.sleep(for: .milliseconds(1))
        if await condition() { return true }
        await clock.advance(by: step)
        if await condition() { return true }
    }
    return false
}

// MARK: - Fake Game Server (Unix Socket Client from #83)

private final class FakeGamePeer: @unchecked Sendable {
    private var fd: Int32
    private var buffer = Data()

    init(socketPath: String) throws {
        let sock = socket(AF_UNIX, SOCK_STREAM, 0)
        guard sock >= 0 else { throw GameLinkError.systemFailure }
        var one: Int32 = 1
        _ = setsockopt(sock, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        let flags = fcntl(sock, F_GETFD)
        if flags >= 0 { _ = fcntl(sock, F_SETFD, flags | FD_CLOEXEC) }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        let bytes = Array(socketPath.utf8)
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            raw.initializeMemory(as: UInt8.self, repeating: 0)
            for (i, b) in bytes.enumerated() { raw[i] = b }
        }
        let connected = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                Darwin.connect(sock, sa, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard connected == 0 else {
            Darwin.close(sock)
            throw GameLinkError.systemFailure
        }
        self.fd = sock
    }

    deinit { close() }

    func close() {
        guard fd >= 0 else { return }
        Darwin.close(fd)
        fd = -1
    }

    @discardableResult
    func sendLine(_ text: String) -> Bool {
        guard fd >= 0 else { return false }
        var remaining = Data((text + "\n").utf8)
        let deadline = ContinuousClock.now + .milliseconds(500)
        while !remaining.isEmpty {
            let left = deadline - ContinuousClock.now
            if left <= .zero { return false }
            var pfd = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
            let ready = poll(&pfd, 1, 200)
            if ready <= 0 { if errno == EINTR { continue }; return false }
            let n = remaining.withUnsafeBytes { raw in Darwin.write(fd, raw.baseAddress!, raw.count) }
            if n > 0 { remaining.removeFirst(n) }
            else if errno == EINTR { continue }
            else { return false }
        }
        return true
    }

    @discardableResult
    func send(_ type: String, attempt: GameAttemptID) -> Bool {
        sendLine("{\"type\":\"\(type)\",\"attempt\":\"\(attempt.rawValue)\"}")
    }

    func readLine(timeoutMs: Int32 = 800) -> [String: String]? {
        guard fd >= 0 else { return nil }
        let deadline = ContinuousClock.now + .milliseconds(Int(timeoutMs))
        while true {
            if let nl = buffer.firstIndex(of: 0x0a) {
                let line = Data(buffer[buffer.startIndex..<nl])
                buffer.removeSubrange(buffer.startIndex...nl)
                return (try? JSONSerialization.jsonObject(with: line)) as? [String: String]
            }
            let remaining = deadline - ContinuousClock.now
            if remaining <= .zero { return nil }
            let ms = Int32(max(1, remaining.components.seconds * 1000 + remaining.components.attoseconds / 1_000_000_000_000_000))
            var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let ready = poll(&pfd, 1, ms)
            if ready < 0 { if errno == EINTR { continue }; return nil }
            if ready == 0 { return nil }
            var chunk = [UInt8](repeating: 0, count: 512)
            let n = Darwin.read(fd, &chunk, chunk.count)
            if n > 0 { buffer.append(contentsOf: chunk.prefix(n)) }
            else { return nil }
        }
    }

    func readLineAsync(timeoutMs: Int32 = 800) async -> [String: String]? {
        await Task.detached(priority: .utility) { [self] in
            self.readLine(timeoutMs: timeoutMs)
        }.value
    }
}

private struct GameSocketDir {
    let root: URL
    let dir: URL
    let socketPath: String
    let gid: gid_t

    init() throws {
        let fm = FileManager.default
        let shortID = String(UUID().uuidString.prefix(8)).lowercased()
        let rootURL = URL(fileURLWithPath: "/private/tmp/gs-\(shortID)", isDirectory: true)
        let dirURL = rootURL.appendingPathComponent("tv", isDirectory: true)
        try fm.createDirectory(at: dirURL, withIntermediateDirectories: true)
        let gid = getegid()
        _ = chown(dirURL.path, geteuid(), gid)
        try fm.setAttributes([.posixPermissions: 0o750], ofItemAtPath: dirURL.path)
        var st = stat()
        guard lstat(dirURL.path, &st) == 0 else { throw GameLinkError.systemFailure }
        self.root = rootURL
        self.dir = dirURL
        self.socketPath = dirURL.appendingPathComponent("games.sock").path
        self.gid = st.st_gid
    }

    func cleanup() {
        try? FileManager.default.removeItem(at: root)
    }
}

// MARK: - Fake TV (Counts Every PUT) & Fake Host Child

private enum FakeScreen: Sendable, Equatable {
    case off, otherInput, home, bootHome, launcher, jellyfin, game, web, native(NativeApp), incomplete, unavailable
}

private actor FakeGameTV: LaunchTransport {
    nonisolated let leafSHA256 = gTarget.leafSHA256

    private(set) var screen: FakeScreen
    private(set) var sendCount = 0
    private(set) var sentBodies: [Data] = []
    private var nextSwitchOnHome: FakeScreen? = .home
    private var failNextRead = false
    private var readHook: (@Sendable () async -> Void)?

    init(screen: FakeScreen = .launcher) { self.screen = screen }

    func setScreen(_ next: FakeScreen) { screen = next }
    func setNextSwitchOnHome(_ next: FakeScreen?) { nextSwitchOnHome = next }
    func setFailNextRead(_ fail: Bool) { failNextRead = fail }
    func setReadHook(_ hook: (@Sendable () async -> Void)?) { readHook = hook }

    func exchange(_ request: VizioRequest) async throws -> Data {
        if request.path == "/state/device/deviceinfo" {
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-g1","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-game-tv"}}}}"#.utf8)
        }
        if request.path == PanelReader.powerPath {
            if let hook = readHook { readHook = nil; await hook() }
            if failNextRead { failNextRead = false; throw PairingFailure.unavailable }
            if screen == .unavailable { throw PairingFailure.unavailable }
            let val = screen == .off ? 0 : 1
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":\#(val)}}"#.utf8)
        }
        if request.path == PanelReader.inputPath {
            if screen == .unavailable { throw PairingFailure.unavailable }
            let val = screen == .otherInput ? "HDMI-1" : "SMARTCAST"
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":"\#(val)"}}"#.utf8)
        }
        if request.path == NativeAppLaunch.currentAppPath {
            switch screen {
            case .unavailable:
                throw PairingFailure.unavailable
            case .off, .otherInput:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{}}}"#.utf8)
            case .home:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"https://home.example.test/"}}}"#.utf8)
            case .bootHome:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-home","NAME_SPACE":4,"MESSAGE":"{\"app\":\"home\",\"bundle\":\"bundles/home\"}"}}}"#.utf8)
            case .launcher:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"https://launcher.example.test:8754/"}}}"#.utf8)
            case .jellyfin:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"http://10.0.0.10:8753/web/index.html"}}}"#.utf8)
            case .game:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"https://games.example.test:8757/"}}}"#.utf8)
            case .web:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":""}}}"#.utf8)
            case .native(let app):
                let id = app == .youtube ? gYouTube : gNetflix
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"\#(id.appID)","NAME_SPACE":\#(id.namespace),"MESSAGE":""}}}"#.utf8)
            case .incomplete:
                return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":"https://games.example.test:8757/"}},"ITEMS":[{"VALUE":{"APP_ID":"17","NAME_SPACE":4}}]}"#.utf8)
            }
        }
        throw PairingFailure.unavailable
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard window.claim() else { throw PairingFailure.unavailable }
        sendCount += 1
        if let body = request.body {
            sentBodies.append(body)
            let text = String(decoding: body, as: UTF8.self)
            if text.contains("synthetic-home"), let next = nextSwitchOnHome {
                screen = next
            } else if text.contains("synthetic-yt") {
                screen = .native(.youtube)
            } else if text.contains("synthetic-nf") {
                screen = .native(.netflix)
            }
        }
        return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
    }

    func close() {}
}

private final class GameTestPairingStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: Entry] = [:]

    init() {
        let record = Record(
            account: gTarget.account,
            model: gTarget.model,
            leafSHA256: gTarget.leafSHA256,
            clientID: UUID(),
            token: gToken.bytes
        )
        entries[gTarget.account] = .credential(record)
    }

    func read(_ account: String) throws -> Entry? { lock.withLock { entries[account] } }
    func insert(_ record: Record) throws { lock.withLock { entries[record.account] = .credential(record) } }
    func replace(_ account: String, with entry: Entry) throws { lock.withLock { entries[account] = entry } }
    func delete(_ account: String) throws { lock.withLock { entries[account] = nil } }
}

private final class FakeChildHost: DaemonHostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var received: [String] = []
    private var rev = 0
    private var closed = false
    var onDaemonLine: (@Sendable (String, FakeChildHost) -> Void)?

    var linesFromDaemon: [String] { lock.withLock { received } }
    var exitedCleanly: Bool { lock.withLock { closed } }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, cont) = AsyncStream.makeStream(of: HostOutput.self)
        lock.withLock { continuation = cont }
        return stream
    }

    func emitEvent(state: String) {
        let line: Data = lock.withLock {
            rev += 1
            return Data("{\"revision\":\(rev),\"state\":\"\(state)\"}".utf8)
        }
        lock.withLock { continuation }?.yield(.line(line))
    }

    func emitNotice(_ notice: String) {
        lock.withLock { continuation }?.yield(.line(Data("{\"notice\":\"\(notice)\"}".utf8)))
    }

    func killChild() {
        let cont: AsyncStream<HostOutput>.Continuation? = lock.withLock {
            let c = continuation
            continuation = nil
            return c
        }
        cont?.yield(.closed)
        cont?.finish()
    }

    func send(_ line: Data) -> Bool {
        let text = String(decoding: line, as: UTF8.self).trimmingCharacters(in: .newlines)
        let hook: (@Sendable (String, FakeChildHost) -> Void)? = lock.withLock {
            guard !closed else { return nil }
            received.append(text)
            return onDaemonLine
        }
        hook?(text, self)
        return true
    }

    func close() async {
        let cont: AsyncStream<HostOutput>.Continuation? = lock.withLock {
            closed = true
            let c = continuation
            continuation = nil
            return c
        }
        cont?.finish()
    }

    func observeTileProof(_ observation: PanelObservation, jellyfin: String) async {}
}

private final class PauseBox: @unchecked Sendable {
    private let lock = NSLock()
    private var until: Date?
    private var failClear = false

    init(_ until: Date? = nil) { self.until = until }
    var current: Date? { lock.withLock { until } }
    func set(_ date: Date?) { lock.withLock { until = date } }
    func setFailClear(_ fail: Bool) { lock.withLock { failClear = fail } }
    func read() throws -> Date? { lock.withLock { until } }
    func clear() throws {
        try lock.withLock {
            if failClear { throw GameTestError.diskFull }
            until = nil
        }
    }
}

private final class DaemonHarness: @unchecked Sendable {
    let clock: GameTestClock
    let tv: FakeGameTV
    let store: GameTestPairingStore
    let gate: TurnGate
    let pause: PauseBox
    let socketDir: GameSocketDir?
    let daemon: Daemon
    let runTask: Task<Void, Never>
    private let _hostsBox: OSAllocatedUnfairLock<[FakeChildHost]>
    private let _connsBox: OSAllocatedUnfairLock<[Connection]>
    private let _savedTurnBox: OSAllocatedUnfairLock<Data?>

    @MainActor
    init(
        screen: FakeScreen = .launcher,
        enableGames: Bool = true,
        phoneActions: [PhoneAction] = [.return, .youtube, .netflix, .game],
        initialPause: Date? = nil,
        initialTurnBytes: Data? = nil,
        makeGameMove: (@Sendable (TurnGate, PageOfferGameMove) -> any GameMove)? = nil,
        onHostCreated: (@Sendable (FakeChildHost) -> Void)? = nil
    ) throws {
        let clock = GameTestClock()
        let tv = FakeGameTV(screen: screen)
        let store = GameTestPairingStore()
        let pause = PauseBox(initialPause)
        let savedTurnBox = OSAllocatedUnfairLock<Data?>(initialState: initialTurnBytes)
        let gate = TurnGate(
            load: { savedTurnBox.withLock { $0 } },
            now: clock.nowClosure(),
            wallNow: clock.wallClosure(),
            schedule: clock.scheduler(),
            save: { req in savedTurnBox.withLock { $0 = req.payload } }
        )
        let socketDir = enableGames ? try GameSocketDir() : nil
        let hostsBox = OSAllocatedUnfairLock<[FakeChildHost]>(initialState: [])
        let connsBox = OSAllocatedUnfairLock<[Connection]>(initialState: [])

        let makeLink: (@Sendable () -> any GameLinkClient)?
        if let dir = socketDir {
            let linkConfig = GameLinkConfiguration(directory: dir.dir.path, group: dir.gid, peerUID: geteuid())
            makeLink = { GameLink(linkConfig, now: clock.nowClosure()) }
        } else {
            makeLink = nil
        }

        let runtime = DaemonRuntime(
            now: clock.nowClosure(),
            wallNow: clock.wallClosure(),
            schedule: clock.scheduler(),
            sleep: { await clock.cancellableSleep($0) },
            connect: { gate in
                let coordinator = PairingCoordinator(store: store, launcher: gLauncher, nativeApps: gRegistry, gate: gate)
                let channel = VizioChannel(transport: tv, nativeApps: gRegistry)
                try await coordinator.resume(selected: gTarget, peer: channel)
                let reader = PanelReader(token: gToken, now: clock.nowClosure()) { tv }
                let phoneReader = PanelReader(token: gToken, now: clock.nowClosure()) { tv }
                let gameReader = PanelReader(token: gToken, now: clock.nowClosure()) { tv }
                let conn = Connection(
                    location: gLocation, context: gContext, home: gHome,
                    coordinator: coordinator, reader: reader,
                    tileReader: nil, phoneReader: phoneReader, gameReader: gameReader
                )
                connsBox.withLock { $0.append(conn) }
                return conn
            },
            makeHost: { _, _ in
                let host = FakeChildHost()
                hostsBox.withLock { $0.append(host) }
                onHostCreated?(host)
                return host
            },
            isPaused: { now in (try pause.read() ?? .distantPast) > now },
            publishStatus: { _ in },
            clearNowStatus: {},
            launcherURL: gLauncherURL,
            jellyfinURL: gJellyfinURL,
            reconfirmDevice: {},
            readPause: { try pause.read() },
            setPause: { pause.set($0) },
            clearPause: { try pause.clear() },
            phoneActions: phoneActions,
            gamesURL: enableGames ? gGamesURL : nil,
            makeGameLink: makeLink,
            makeGameMove: makeGameMove
        )

        self.clock = clock
        self.tv = tv
        self.store = store
        self.gate = gate
        self.pause = pause
        self.socketDir = socketDir
        self.daemon = Daemon(gate: gate, runtime: runtime)
        self._hostsBox = hostsBox
        self._connsBox = connsBox
        self._savedTurnBox = savedTurnBox

        let d = self.daemon
        self.runTask = Task { @MainActor in
            await d.run()
        }
    }

    var host: FakeChildHost? { _hostsBox.withLock { $0.last } }
    var allHosts: [FakeChildHost] { _hostsBox.withLock { $0 } }
    var latestTurnBytes: Data? { _savedTurnBox.withLock { $0 } }

    func waitForActiveChild(expectLive: Bool = true) async throws -> FakeChildHost {
        let gotHost = await waitFor { self.host != nil }
        try #require(gotHost)
        let h = try #require(self.host)
        h.emitEvent(state: "active")
        let polled = await stepClock(clock, step: .milliseconds(50), maxSteps: 40) {
            if case .state(let st) = await self.daemon.phoneActions.handle(.state) {
                return expectLive ? st.live : (st.reading.age != nil)
            }
            return false
        }
        try #require(polled)
        return h
    }

    func connectFakeGameServer() async throws -> FakeGamePeer {
        let dir = try #require(socketDir)
        let sockReady = await waitFor { FileManager.default.fileExists(atPath: dir.socketPath) }
        try #require(sockReady)
        let peer = try FakeGamePeer(socketPath: dir.socketPath)
        let coord = await MainActor.run { self.daemon.gameCoordinator }
        let isReady = await waitFor {
            if let coord {
                return await coord.wireGameState == .ready
            }
            return false
        }
        try #require(isReady)
        return peer
    }

    /// Drives the happy-path start from the TV Games button to a matched game.
    func startMatchedGameViaButton(peer: FakeGamePeer, host: FakeChildHost, tvReportsAfterMove: FakeScreen = .game) async throws -> GameAttemptID {
        host.onDaemonLine = { line, child in
            if line == #"{"games":"offer"}"# {
                child.emitNotice("gameReading")
            } else if line == #"{"games":"readingOk"}"# {
                child.emitEvent(state: "pageEnded")
            }
        }
        let prevOk = host.linesFromDaemon.filter { $0 == #"{"games":"readingOk"}"# }.count
        host.emitNotice("gameAsked")
        let openMsg = try #require(await peer.readLineAsync())
        #expect(openMsg["type"] == "open")
        #expect(openMsg["tv"] == gLocation.address)
        let attempt = try #require(openMsg["attempt"].flatMap(GameAttemptID.init))
        #expect(peer.send("armed", attempt: attempt))

        let gotReadingOk = await waitFor {
            host.linesFromDaemon.filter { $0 == #"{"games":"readingOk"}"# }.count > prevOk
        }
        try #require(gotReadingOk)

        // Page moved to game screen; advance clock slightly and send `shown`.
        await clock.advance(by: .milliseconds(50))
        await tv.setScreen(tvReportsAfterMove)
        #expect(peer.send("shown", attempt: attempt))

        let coord = await MainActor.run { self.daemon.gameCoordinator }
        let isOn = await stepClock(clock, step: .milliseconds(100), maxSteps: 30) {
            if let coord { return await coord.wireGameState == .on }
            return false
        }
        try #require(isOn)

        let matchedMsg = try #require(await peer.readLineAsync())
        #expect(matchedMsg["type"] == "matched")
        #expect(matchedMsg["attempt"] == attempt.rawValue)
        host.onDaemonLine = nil
        return attempt
    }

    func stop() async {
        runTask.cancel()
        await runTask.value
        socketDir?.cleanup()
    }
}

// MARK: - Tests

@Suite(.serialized)
struct GameServiceTests {

    // 1. Without the four game settings, nothing changes at all.
    @Test @MainActor
    func withoutFourGameSettingsNothingChanges() async throws {
        let harness = try DaemonHarness(enableGames: false, phoneActions: [.return, .youtube, .game])
        defer { Task { await harness.stop() } }

        let host = try await harness.waitForActiveChild()
        #expect(harness.daemon.gameCoordinator == nil)

        // Control socket `state` omits `game` and omits `game` from `actions`.
        let stateResp = await harness.daemon.phoneActions.handle(.state)
        guard case .state(let st) = stateResp else { Issue.record("expected state"); return }
        #expect(st.game == nil)
        #expect(!st.actions.contains("game"))
        let encoded = try stateResp.encodedLine()
        let obj = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        let inner = try #require(obj["state"] as? [String: Any])
        #expect(inner["game"] == nil)
        #expect(Set(inner.keys) == ["actions", "busy", "last", "live", "pause", "reading"])

        // `ask(what: .game)` is refused as notListed.
        let askResp = await harness.daemon.phoneActions.handle(.ask(what: .game))
        #expect(askResp == .refused(.notListed))

        // Zero `games` lines ever sent to child.
        #expect(host.linesFromDaemon.allSatisfy { !$0.contains("games") })

        // HostFeed without gamesEnabled rejects `{"notice":"gameAsked"}` (fails closed).
        let feed = HostFeed(gamesEnabled: false)
        feed.consume(.line(Data(#"{"revision":1,"state":"active"}"#.utf8)))
        #expect(!feed.failed)
        feed.consume(.line(Data(#"{"notice":"gameAsked"}"#.utf8)))
        #expect(feed.failed)

        // Screen classification without gamesURL never produces `.game`.
        let gameApp = try VizioAppIdentifier(appID: "17", namespace: 4, message: gGamesURL)
        #expect(classify(.smartCast(.app(gameApp)), registry: gRegistry, home: gHome,
                         launcher: gLauncherURL, jellyfin: gJellyfinURL) == .unknown)
        #expect(classify(.smartCast(.app(gameApp)), registry: gRegistry, home: gHome,
                         launcher: gLauncherURL, jellyfin: gJellyfinURL, games: gGamesURL) == .game)

        // Zero TV PUTs sent.
        #expect(await harness.tv.sendCount == 0)
        await harness.stop()
    }

    // 2. Configuration all-or-none validation and supervised Mac app isolation.
    @Test func configurationValidatesFourGameSettingsAndSupervisedAppNeverOffersGames() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent("gcfg-\(UUID().uuidString.prefix(8))", isDirectory: true)
        try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: root) }

        let state = root.appendingPathComponent("state", isDirectory: true)
        let photos = root.appendingPathComponent("photos", isDirectory: true)
        let assets = root.appendingPathComponent("assets", isDirectory: true)
        let gamesDir = root.appendingPathComponent("games-tv", isDirectory: true)
        for d in [state, photos, assets, gamesDir] {
            try fm.createDirectory(at: d, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        }
        let reviewFile = state.appendingPathComponent("review.json")
        let reviewText = """
        {"launcherHost":"launcher.example.test","frontendAddress":"10.0.0.10","serverAddress":"10.0.0.30",
        "operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,
        "licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}
        """
        try Data(reviewText.utf8).write(to: reviewFile)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: reviewFile.path)
        let scriptFile = assets.appendingPathComponent("favorites-operator.mjs")
        try Data("// stub\n".utf8).write(to: scriptFile)

        func makeSettings(games: [String: String]) throws -> Settings {
            var dict: [String: Any] = [
                "hostname": "launcher.example.test",
                "localAddress": "10.0.0.10",
                "certificate": "/tmp/cert.pem",
                "key": "/tmp/key.pem",
                "jellyfinServer": "10.0.0.30",
                "reviewFile": reviewFile.path,
                "stateDir": state.path,
                "photosDir": photos.path
            ]
            for (k, v) in games { dict[k] = v }
            return try JSONDecoder().decode(Settings.self, from: JSONSerialization.data(withJSONObject: dict))
        }

        // Absent: valid, games == nil, GAMES_HOST absent from child env.
        let baseCfg = try Configuration(makeSettings(games: [:]), assets: assets)
        #expect(baseCfg.games == nil)

        // Partial (1, 2, or 3 of the 4): refused.
        for partial in [
            ["gamesHost": gGamesHost],
            ["gamesHost": gGamesHost, "gamesDir": gamesDir.path],
            ["gamesHost": gGamesHost, "gamesDir": gamesDir.path, "gamesOwner": "_hafagames"],
            ["gamesDir": gamesDir.path, "gamesOwner": "_hafagames", "gamesGroup": "_hafagameshare"]
        ] {
            #expect(throws: HomeError.self) {
                try Configuration(makeSettings(games: partial), assets: assets,
                                  resolveUser: { _ in 501 }, resolveGroup: { _ in 20 })
            }
        }

        // Same host as launcher or invalid DNS name: refused.
        for badHost in ["launcher.example.test", "10.0.0.10", "bad.localhost", "UPPER.example.test"] {
            #expect(throws: HomeError.self) {
                try Configuration(makeSettings(games: [
                    "gamesHost": badHost, "gamesDir": gamesDir.path,
                    "gamesOwner": "_hafagames", "gamesGroup": "_hafagameshare"
                ]), assets: assets, resolveUser: { _ in 501 }, resolveGroup: { _ in 20 })
            }
        }

        // All four valid: accepted, passes GAMES_HOST in unattended env.
        let fullCfg = try Configuration(makeSettings(games: [
            "gamesHost": gGamesHost, "gamesDir": gamesDir.path,
            "gamesOwner": "_hafagames", "gamesGroup": "_hafagameshare"
        ]), assets: assets, resolveUser: { _ in 501 }, resolveGroup: { _ in 20 })
        #expect(fullCfg.games?.host == gGamesHost)
        #expect(fullCfg.games?.destinationURL == gGamesURL)

        // Supervised Mac app HostConfiguration(entry: .favorites) NEVER inherits GAMES_HOST.
        var supEnv = fullCfg.environment
        supEnv["TV"] = gLocation.address
        supEnv["GAMES_HOST"] = gGamesHost
        let supHost = try HostConfiguration(node: "/bin/sh", script: scriptFile.path, from: supEnv, entry: .favorites)
        #expect(supHost.environment["GAMES_HOST"] == nil)

        // Unattended with gamesHost sets GAMES_HOST; without gamesHost omits it.
        let bound = try #require(supHost.bound(to: gTarget.recoveryBinding))
        let unattendedNoGames = try bound.unattended(photos: photos.path, icons: state.path)
        #expect(unattendedNoGames.environment["GAMES_HOST"] == nil)
        let unattendedWithGames = try bound.unattended(photos: photos.path, icons: state.path, gamesHost: gGamesHost)
        #expect(unattendedWithGames.environment["GAMES_HOST"] == gGamesHost)
    }

    // 3. Watcher treats `.game` like `.web` and never resets automatic tries.
    @Test func watcherTreatsGameLikeWebAndNeverResetsThreeTries() {
        #expect(Watcher.resetsAutomaticTries(for: .game) == false)
        var watcher = Watcher()
        #expect(watcher.shouldLaunch(.off, at: 0, paused: false) == false)
        #expect(watcher.shouldLaunch(.game, at: 5, paused: false) == false)
        // Wake edge cleared by `.game`, so `.home` needs normal dwell again.
        #expect(watcher.shouldLaunch(.home, at: 6, paused: false) == false)
        #expect(watcher.shouldLaunch(.home, at: 6.6, paused: false) == true)
    }

    // 4. Starting from TV button AND from phone, pause clearing, and confirming on `.game` or `.launcher`.
    @Test @MainActor
    func startViaButtonAndPhoneClearsPauseAndConfirmsOnEitherAddress() async throws {
        // A: TV button start while paused, TV reports `.launcher` after move -> still matches!
        let harness = try DaemonHarness(
            screen: .launcher,
            enableGames: true,
            initialPause: Date(timeIntervalSince1970: 1_760_003_600)
        )
        let host = try await harness.waitForActiveChild()
        let peer = try await harness.connectFakeGameServer()
        defer { peer.close() }

        #expect(harness.pause.current != nil)
        _ = try await harness.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .launcher)
        // Pause was cleared when game started.
        #expect(harness.pause.current == nil)
        // Zero TV PUTs for starting a game (moved via page offer!).
        #expect(await harness.tv.sendCount == 0)

        // While game is on: `state.game == .on`, `live == false`, other actions ask a question, `ask(game)` -> alreadyOpen.
        if case .state(let st) = await harness.daemon.phoneActions.handle(.state) {
            #expect(st.game == .on)
            #expect(st.live == false)
        } else { Issue.record("expected state") }
        #expect(await harness.daemon.phoneActions.handle(.ask(what: .game)) == .refused(.alreadyOpen))
        if case .ticket(let ytTicket) = await harness.daemon.phoneActions.handle(.ask(what: .youtube)) {
            #expect(ytTicket.question == true)
        } else { Issue.record("expected question ticket while game is on") }
        await harness.stop()

        // B: Phone `ask(game)` + `go(game)` while paused -> opens game and reports `.opened` with `pauseEnded: true`.
        let h2 = try DaemonHarness(
            screen: .launcher,
            enableGames: true,
            initialPause: Date(timeIntervalSince1970: 1_760_003_600)
        )
        let host2 = try await h2.waitForActiveChild()
        let peer2 = try await h2.connectFakeGameServer()
        defer { peer2.close() }

        host2.onDaemonLine = { line, child in
            if line == #"{"games":"offer"}"# { child.emitNotice("gameReading") }
            else if line == #"{"games":"readingOk"}"# { child.emitEvent(state: "pageEnded") }
        }

        guard case .ticket(let ticket) = await h2.daemon.phoneActions.handle(.ask(what: .game)) else {
            Issue.record("expected game ticket on live Hafa TV"); await h2.stop(); return
        }
        #expect(ticket.what == "game")
        #expect(ticket.question == false)

        guard case .result(let goRes) = await h2.daemon.phoneActions.handle(.go(ticket: ticket.id)) else {
            Issue.record("expected working result"); await h2.stop(); return
        }
        #expect(goRes.outcome == .working)

        let openMsg = try #require(await peer2.readLineAsync())
        let attempt = try #require(openMsg["attempt"].flatMap(GameAttemptID.init))
        #expect(peer2.send("armed", attempt: attempt))

        let gotOk = await waitFor { host2.linesFromDaemon.contains(#"{"games":"readingOk"}"#) }
        try #require(gotOk)
        await h2.clock.advance(by: .milliseconds(50))
        await h2.tv.setScreen(.game)
        #expect(peer2.send("shown", attempt: attempt))

        let confirmed = await stepClock(h2.clock, step: .milliseconds(100), maxSteps: 30) {
            if case .result(let res) = await h2.daemon.phoneActions.handle(.go(ticket: ticket.id)) {
                return res.outcome == .opened && res.pauseEnded
            }
            return false
        }
        #expect(confirmed)
        let matchedMsg = try #require(await peer2.readLineAsync())
        #expect(matchedMsg["type"] == "matched")
        #expect(h2.pause.current == nil)
        #expect(await h2.tv.sendCount == 0)
        await h2.stop()
    }

    // 5. `ask(game)` refused when Hafa TV isn't live or game server is down; failed clearPause sends nothing.
    @Test @MainActor
    func askGameRefusedWhenNotLiveOrDownAndPauseClearFailureBlocksStart() async throws {
        let harness = try DaemonHarness(
            screen: .native(.youtube),
            enableGames: true,
            initialPause: Date(timeIntervalSince1970: 1_760_003_600)
        )
        let host = try await harness.waitForActiveChild(expectLive: false)
        _ = host
        let peer = try await harness.connectFakeGameServer()
        defer { peer.close() }

        // Hafa TV isn't live (YouTube is on) -> no ticket!
        #expect(await harness.daemon.phoneActions.handle(.ask(what: .game)) == .refused(.failed))

        // Switch to live Hafa TV, close game server -> down -> no ticket!
        await harness.tv.setScreen(.launcher)
        _ = await stepClock(harness.clock, step: .milliseconds(100), maxSteps: 20) {
            if case .state(let st) = await harness.daemon.phoneActions.handle(.state) { return st.live }
            return false
        }
        peer.close()
        let isDown = await waitFor { await harness.daemon.gameCoordinator?.wireGameState == .down }
        #expect(isDown)
        #expect(await harness.daemon.phoneActions.handle(.ask(what: .game)) == .refused(.failed))

        // Reconnect game server, fail clearPause -> phone `go(game)` sends nothing (`notSent`) and never opens game!
        let peer2 = try await harness.connectFakeGameServer()
        defer { peer2.close() }
        harness.pause.setFailClear(true)
        await harness.clock.advance(by: .seconds(2))
        guard case .ticket(let t) = await harness.daemon.phoneActions.handle(.ask(what: .game)) else {
            Issue.record("expected ticket"); await harness.stop(); return
        }
        _ = await harness.daemon.phoneActions.handle(.go(ticket: t.id))
        let notSent = await waitFor {
            if case .result(let r) = await harness.daemon.phoneActions.handle(.go(ticket: t.id)) {
                return r.outcome == .notSent && !r.pauseEnded
            }
            return false
        }
        #expect(notSent)
        #expect(await harness.tv.sendCount == 0)
        await harness.stop()
    }

    // 6. 5.02 starting negative tests: Home between steps, two phones at once, button + phone at once,
    //    page gone / gameNotTaken, silent child (8 s pre-send & 13 s post-reading), restart recovery.
    @Test @MainActor
    func startingNegativeTestsNeverRepeatAndHandleEveryFailureBoundary() async throws {
        // (a) Two phones at once: only one wins `go`, second gets busy/changed.
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }
            host.onDaemonLine = { line, child in
                if line == #"{"games":"offer"}"# { child.emitNotice("gameReading") }
            }
            guard case .ticket(let t1) = await h.daemon.phoneActions.handle(.ask(what: .game)) else {
                Issue.record("t1"); await h.stop(); return
            }
            await h.clock.advance(by: .seconds(1))
            guard case .ticket(let t2) = await h.daemon.phoneActions.handle(.ask(what: .game)) else {
                Issue.record("t2"); await h.stop(); return
            }
            guard case .result(let r1) = await h.daemon.phoneActions.handle(.go(ticket: t1.id)),
                  case .result(let r2) = await h.daemon.phoneActions.handle(.go(ticket: t2.id)) else {
                Issue.record("go results"); await h.stop(); return
            }
            #expect(r1.outcome == .working)
            #expect(r2.outcome == .busy)
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }

        // (b) Home pressed right before `gameReading` last look -> daemon replies `readingNo`, closes `notSent`, sends `gone`.
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            host.onDaemonLine = { line, child in
                if line == #"{"games":"offer"}"# {
                    Task {
                        await h.tv.setScreen(.home) // Home pressed before last look!
                        child.emitNotice("gameReading")
                    }
                }
            }
            host.emitNotice("gameAsked")
            let openMsg = try #require(await peer.readLineAsync())
            let attempt = try #require(openMsg["attempt"].flatMap(GameAttemptID.init))
            #expect(peer.send("armed", attempt: attempt))

            let gotNo = await waitFor { host.linesFromDaemon.contains(#"{"games":"readingNo"}"#) }
            #expect(gotNo)
            let goneMsg = try #require(await peer.readLineAsync())
            #expect(goneMsg["type"] == "gone")
            #expect(goneMsg["attempt"] == attempt.rawValue)
            let snap = await h.gate.snapshot()
            #expect(snap.activeTurn == nil)
            #expect(snap.lastTurn?.outcome == .notSent)
            await h.stop()
        }

        // (c) `gameNotTaken` after `readingOk` -> closes `notSent` immediately, sends `gone` + `ready`, launcher carries on.
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            host.onDaemonLine = { line, child in
                if line == #"{"games":"offer"}"# { child.emitNotice("gameReading") }
                else if line == #"{"games":"readingOk"}"# { child.emitNotice("gameNotTaken") }
            }
            host.emitNotice("gameAsked")
            let openMsg = try #require(await peer.readLineAsync())
            let attempt = try #require(openMsg["attempt"].flatMap(GameAttemptID.init))
            #expect(peer.send("armed", attempt: attempt))

            let goneMsg = try #require(await peer.readLineAsync())
            #expect(goneMsg["type"] == "gone")
            let closed = await waitFor { await h.gate.snapshot().activeTurn == nil }
            #expect(closed)
            #expect(await h.gate.snapshot().lastTurn?.outcome == .notSent)
            #expect(host.linesFromDaemon.last == #"{"games":"ready"}"#)
            await h.stop()
        }

        // (d) Silent child after `offer` (no `gameReading`) -> closes `notSent` at 8 s, sends `gone` + `ready`.
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            host.emitNotice("gameAsked")
            let openMsg = try #require(await peer.readLineAsync())
            let attempt = try #require(openMsg["attempt"].flatMap(GameAttemptID.init))
            #expect(peer.send("armed", attempt: attempt))

            let offered = await waitFor { host.linesFromDaemon.contains(#"{"games":"offer"}"#) }
            #expect(offered)
            await h.clock.advance(by: .seconds(8))
            let goneMsg = try #require(await peer.readLineAsync())
            #expect(goneMsg["type"] == "gone")
            let snap = await h.gate.snapshot()
            #expect(snap.activeTurn == nil)
            #expect(snap.lastTurn?.outcome == .notSent)
            await h.stop()
        }

        // (e) Silent child after `readingOk` -> holds the FULL 13 s, then closes `unconfirmed`, sends `gone` + `ready`.
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            host.onDaemonLine = { line, child in
                if line == #"{"games":"offer"}"# { child.emitNotice("gameReading") }
            }
            host.emitNotice("gameAsked")
            let openMsg = try #require(await peer.readLineAsync())
            let attempt = try #require(openMsg["attempt"].flatMap(GameAttemptID.init))
            #expect(peer.send("armed", attempt: attempt))

            let gotOk = await waitFor { host.linesFromDaemon.contains(#"{"games":"readingOk"}"#) }
            #expect(gotOk)

            await h.clock.advance(by: .seconds(12))
            #expect(await h.gate.snapshot().activeTurn != nil)

            await h.clock.advance(by: .seconds(2))
            let goneMsg = try #require(await peer.readLineAsync())
            #expect(goneMsg["type"] == "gone")
            let snap = await h.gate.snapshot()
            #expect(snap.activeTurn == nil)
            #expect(snap.lastTurn?.outcome == .unconfirmed)
            await h.stop()
        }

        // (f) Games button and phone at once -> only one start takes the gate!
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            guard case .ticket(let t) = await h.daemon.phoneActions.handle(.ask(what: .game)) else {
                Issue.record("ticket"); await h.stop(); return
            }
            // Phone wins `go`, then TV button `gameAsked` arrives while phone start holds the turn.
            guard case .result(let r) = await h.daemon.phoneActions.handle(.go(ticket: t.id)) else {
                Issue.record("go"); await h.stop(); return
            }
            #expect(r.outcome == .working)
            let openMsg = try #require(await peer.readLineAsync())
            #expect(openMsg["type"] == "open")
            host.emitNotice("gameAsked")
            await h.clock.advance(by: .milliseconds(50))
            // Second `open` was NEVER sent!
            #expect(await peer.readLineAsync(timeoutMs: 80) == nil)
            await h.stop()
        }

        // (g) Daemon restart after `sending` saved -> `unconfirmed`, 10 s hold, nothing repeated.
        do {
            let h1 = try DaemonHarness(screen: .launcher, enableGames: true)
            let host1 = try await h1.waitForActiveChild()
            let peer1 = try await h1.connectFakeGameServer()
            host1.emitNotice("gameAsked")
            let openMsg = try #require(await peer1.readLineAsync())
            let attempt = try #require(openMsg["attempt"].flatMap(GameAttemptID.init))
            #expect(peer1.send("armed", attempt: attempt))
            let offered = await waitFor { host1.linesFromDaemon.contains(#"{"games":"offer"}"#) }
            #expect(offered)
            // Capture Turn.json bytes while `sending` is on disk!
            let saved = try #require(h1.latestTurnBytes)
            peer1.close()
            await h1.stop()

            let h2 = try DaemonHarness(screen: .launcher, enableGames: true, initialTurnBytes: saved)
            let snap = await h2.gate.snapshot()
            #expect(snap.restartHoldActive == true)
            #expect(snap.lastTurn?.outcome == .unconfirmed)
            #expect(await h2.tv.sendCount == 0)
            await h2.stop()
        }
    }

    // 7. 5.02 ending: Row 1 (two readings in a row), TV reconnect carries on, Row 2 (other turn sent vs notSent).
    @Test @MainActor
    func endingByTwoOtherReadingsReconnectPersistenceAndOtherTurnSent() async throws {
        // (a) Row 1: single other reading interrupted by unknown/web does NOT end; two in a row DOES end with `gone`.
        let h = try DaemonHarness(screen: .launcher, enableGames: true)
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }

        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .game)

        // 1 reading of `.native`, then `.web`, then `.unavailable` -> resets consecutive count, game stays on!
        await h.tv.setScreen(.native(.youtube))
        await h.clock.advance(by: .milliseconds(800))
        #expect(await h.daemon.gameCoordinator?.wireGameState == .on)

        await h.tv.setScreen(.web)
        await h.clock.advance(by: .milliseconds(800))
        #expect(await h.daemon.gameCoordinator?.wireGameState == .on)

        // Child killed / TV reconnect simulation: `noteTVDisconnected` does NOT end the matched game!
        await h.daemon.gameCoordinator?.noteTVDisconnected()
        #expect(await h.daemon.gameCoordinator?.wireGameState == .on)

        // Now two readings in a row of definitely something else (`.native` then `.off`) -> `gone`!
        let obs1 = PanelObservation(reading: .smartCast(.app(gYouTube)), identity: ReadingIdentity(sha256: "id1"), arrivedAt: h.clock.now)
        let obs2 = PanelObservation(reading: .off, identity: .none, arrivedAt: h.clock.now)
        await h.daemon.gameCoordinator?.observePoll(screen: .native, observation: obs1)
        #expect(await h.daemon.gameCoordinator?.wireGameState == .on)
        await h.daemon.gameCoordinator?.observePoll(screen: .off, observation: obs2)

        let goneMsg = try #require(await peer.readLineAsync())
        #expect(goneMsg["type"] == "gone")
        #expect(goneMsg["attempt"] == attempt.rawValue)
        #expect(await h.daemon.gameCoordinator?.wireGameState == .ready)
        #expect(await h.tv.sendCount == 0)
        await h.stop()

        // (b) Row 2: a turn that closes `notSent` leaves the game alone; a turn that enters `sent` sends `gone`.
        let h2 = try DaemonHarness(screen: .launcher, enableGames: true)
        let host2 = try await h2.waitForActiveChild()
        let peer2 = try await h2.connectFakeGameServer()
        defer { peer2.close() }

        let attempt2 = try await h2.startMatchedGameViaButton(peer: peer2, host: host2, tvReportsAfterMove: .game)

        // Turn that closes `notSent` leaves game alone!
        guard case .taken(let unsent) = await h2.gate.take(.phone(action: "YouTube")) else {
            Issue.record("take"); await h2.stop(); return
        }
        _ = await h2.gate.refuse(for: unsent, reason: .changed)
        await h2.clock.advance(by: .milliseconds(50))
        #expect(await h2.daemon.gameCoordinator?.wireGameState == .on)

        // Phone opens YouTube (`sent`) -> immediately sends `gone`!
        guard case .ticket(let yt) = await h2.daemon.phoneActions.handle(.ask(what: .youtube)) else {
            Issue.record("yt ticket"); await h2.stop(); return
        }
        #expect(yt.question == true)
        _ = await h2.daemon.phoneActions.handle(.go(ticket: yt.id))
        let gone2 = try #require(await peer2.readLineAsync())
        #expect(gone2["type"] == "gone")
        #expect(gone2["attempt"] == attempt2.rawValue)
        #expect(await h2.daemon.gameCoordinator?.wireGameState == .ready)
        #expect(await h2.tv.sendCount == 1)
        await h2.stop()
    }

    // 8. 5.02 ending: Row 5 (`shown` at 8.9 s vs 9.1 s) and Row 6 (socket closed -> 0 TV sends).
    @Test @MainActor
    func endingByNineSecondSilenceAt89And91SecondsAndSocketClose() async throws {
        let h = try DaemonHarness(screen: .launcher, enableGames: true)
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }

        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .game)

        // Advance 8.9 s and send `shown` -> game MUST stay alive!
        let prevShown = await h.daemon.gameCoordinator?.matchedLastShown
        await h.clock.advance(by: .milliseconds(8900))
        #expect(await h.daemon.gameCoordinator?.wireGameState == .on)
        #expect(peer.send("shown", attempt: attempt))
        let coord = h.daemon.gameCoordinator
        let shownDelivered = await waitFor {
            if let coord { return await coord.matchedLastShown != prevShown }
            return false
        }
        #expect(shownDelivered)

        // Advance another 8.9 s (total 17.8 s since match, 8.9 s since last `shown`) -> STILL alive!
        await h.clock.advance(by: .milliseconds(8900))
        #expect(await h.daemon.gameCoordinator?.wireGameState == .on)

        // Now advance past 9.0 s without `shown` (to 9.1 s) -> closes (`gone`), 0 TV sends!
        await h.clock.advance(by: .milliseconds(200))
        let goneMsg = try #require(await peer.readLineAsync())
        #expect(goneMsg["type"] == "gone")
        #expect(goneMsg["attempt"] == attempt.rawValue)
        // Late `shown` at 9.1 s is ignored.
        #expect(peer.send("shown", attempt: attempt))
        await h.clock.advance(by: .milliseconds(50))
        #expect(await h.daemon.gameCoordinator?.wireGameState == .ready)
        #expect(await h.tv.sendCount == 0)

        // Row 6: start another game, close game server socket -> ends cleanly, 0 TV sends, child gets `down`.
        await h.tv.setScreen(.launcher)
        host.emitEvent(state: "active")
        let liveAgain = await stepClock(h.clock, step: .milliseconds(100), maxSteps: 20) {
            if case .state(let st) = await h.daemon.phoneActions.handle(.state) { return st.live }
            return false
        }
        try #require(liveAgain)
        _ = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .game)

        peer.close()
        let wentDown = await waitFor {
            await h.daemon.gameCoordinator?.wireGameState == .down &&
            host.linesFromDaemon.last == #"{"games":"down"}"#
        }
        #expect(wentDown)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    // 9. 5.02 ending: `finish` 300 ms post-finish `shown` rule, busy gate, bad reading,
    //    pause preservation, two causes at once, late messages, and one send per game ever!
    @Test @MainActor
    func endingByFinishEnforces300msPostFinishShownBusyGateBadReadingAndOneSend() async throws {
        // (a) Piled-up `shown` at +0 ms and +299 ms after `finish` MUST NOT send Home; `shown` at +300 ms DOES send ONE Home.
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .game)
            // Set a pause during the game: after Vizio Home, TV must stay on Vizio Home!
            h.pause.set(h.clock.wallNow.addingTimeInterval(3600))

            // Send `finish`, wait for GameCoordinator to enter finishing, then test piled-up `shown` at +0 ms and +299 ms.
            #expect(peer.send("finish", attempt: attempt))
            let coord = h.daemon.gameCoordinator
            let enteredFinishing = await waitFor { await coord?.isFinishing == true }
            try #require(enteredFinishing)
            #expect(peer.send("shown", attempt: attempt))
            await h.clock.advance(by: .milliseconds(299))
            #expect(peer.send("shown", attempt: attempt))
            try? await Task.sleep(for: .milliseconds(15))
            await h.clock.advance(by: .milliseconds(1))
            // Still ZERO Home sends because no `shown` arrived >= 300 ms after `finish`!
            #expect(await h.tv.sendCount == 0)

            // Now at +300 ms after `finish`, send a fresh `shown` -> sends EXACTLY ONE Vizio Home!
            #expect(peer.send("shown", attempt: attempt))
            let sentHome = await waitFor { await h.tv.sendCount == 1 }
            #expect(sentHome)
            let goneMsg = try #require(await peer.readLineAsync())
            #expect(goneMsg["type"] == "gone")
            #expect(goneMsg["attempt"] == attempt.rawValue)

            // Confirm Home and verify pause keeps TV on Vizio Home (no second send for automatic return).
            await h.clock.advance(by: .seconds(2))
            #expect(await h.tv.sendCount == 1)
            #expect(await h.tv.screen == .home)

            // Late `finish` / `shown` for already-closed attempt are ignored (still 1 send total).
            #expect(peer.send("finish", attempt: attempt))
            #expect(peer.send("shown", attempt: attempt))
            await h.clock.advance(by: .seconds(1))
            #expect(await h.tv.sendCount == 1)
            await h.stop()
        }

        // (b) `finish` with ONLY piled-up `shown` (< 300 ms) and then silence -> 0 TV sends, ends after 2 s!
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .game)
            #expect(peer.send("finish", attempt: attempt))
            let coord = h.daemon.gameCoordinator
            try #require(await waitFor { await coord?.isFinishing == true })
            await h.clock.advance(by: .milliseconds(200))
            #expect(peer.send("shown", attempt: attempt))
            try? await Task.sleep(for: .milliseconds(15))
            await h.clock.advance(by: .seconds(3))
            let goneMsg = try #require(await peer.readLineAsync())
            #expect(goneMsg["type"] == "gone")
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }

        // (c) Busy gate + transient failed reading during `finish` -> retries while `shown` stays fresh, succeeds inside 9 s!
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .game)
            // Hold gate busy with another turn that won't send.
            guard case .taken(let blocker) = await h.gate.take(.tile) else {
                Issue.record("blocker"); await h.stop(); return
            }
            #expect(peer.send("finish", attempt: attempt))
            let coord = h.daemon.gameCoordinator
            try #require(await waitFor { await coord?.isFinishing == true })
            await h.clock.advance(by: .milliseconds(500))
            #expect(peer.send("shown", attempt: attempt))
            try? await Task.sleep(for: .milliseconds(15))
            await h.clock.advance(by: .milliseconds(500))
            #expect(peer.send("shown", attempt: attempt))
            try? await Task.sleep(for: .milliseconds(15))
            #expect(await h.tv.sendCount == 0)

            // Release gate AND fail the first read transiently -> must retry and succeed on the next read!
            await h.tv.setFailNextRead(true)
            _ = await h.gate.refuse(for: blocker, reason: .cancelled)
            let sent = await stepClock(h.clock, step: .milliseconds(250), maxSteps: 20) {
                _ = peer.send("shown", attempt: attempt)
                return await h.tv.sendCount == 1
            }
            #expect(sent)
            await h.stop()
        }

        // (d) Busy gate for > 9 s -> gives up at 9 s with 0 TV sends even when `shown` keeps beating!
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .game)
            #expect(peer.send("finish", attempt: attempt))
            let coord = h.daemon.gameCoordinator
            try #require(await waitFor { await coord?.isFinishing == true })
            // Keep reading failing for > 9 s while sending fresh `shown` every 500 ms.
            await h.tv.setScreen(.incomplete)
            for _ in 0..<20 {
                await h.clock.advance(by: .milliseconds(500))
                _ = peer.send("shown", attempt: attempt)
                try? await Task.sleep(for: .milliseconds(5))
            }
            let goneMsg = try #require(await peer.readLineAsync())
            #expect(goneMsg["type"] == "gone")
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }

        // (e) Two causes at once: `finish` + TV already on `.native` (different reading) -> 0 TV sends, ends immediately!
        do {
            let h = try DaemonHarness(screen: .launcher, enableGames: true)
            let host = try await h.waitForActiveChild()
            let peer = try await h.connectFakeGameServer()
            defer { peer.close() }

            let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .game)
            await h.tv.setScreen(.native(.netflix))
            #expect(peer.send("finish", attempt: attempt))
            let coord = h.daemon.gameCoordinator
            try #require(await waitFor { await coord?.isFinishing == true })
            await h.clock.advance(by: .milliseconds(500))
            #expect(peer.send("shown", attempt: attempt))
            let goneMsg = try #require(await peer.readLineAsync())
            #expect(goneMsg["type"] == "gone")
            #expect(await h.tv.sendCount == 0)
            await h.stop()
        }
    }

    // 10. `GameMove` seam can be swapped without changing start/confirm/end logic.
    @Test @MainActor
    func gameMoveSeamIsIndependentlySwappable() async throws {
        final class CustomMove: GameMove, @unchecked Sendable {
            let calls = OSAllocatedUnfairLock<Int>(initialState: 0)
            let gate: TurnGate
            let now: @Sendable () -> ContinuousClock.Instant
            init(gate: TurnGate, now: @escaping @Sendable () -> ContinuousClock.Instant) {
                self.gate = gate; self.now = now
            }
            func startMove(
                handle: TurnHandle,
                attempt: GameAttemptID,
                deadline: ContinuousClock.Instant?,
                onSent: @escaping @Sendable (ContinuousClock.Instant) async -> Void,
                onNotTaken: @escaping @Sendable () async -> Void
            ) async -> GameMoveOutcome {
                calls.withLock { $0 += 1 }
                guard await gate.markExternalSend(for: handle, confirmationWindow: TurnLimits.externalTileHold) else {
                    return .notSent(.timedOut)
                }
                let t = now()
                await onSent(t)
                return .sent(at: t)
            }
            func cancelOffer() async {}
            func clearReleaseTracking(for attempt: GameAttemptID) async {}
        }

        let moveBox = OSAllocatedUnfairLock<CustomMove?>(initialState: nil)
        let h = try DaemonHarness(
            screen: .launcher,
            enableGames: true,
            makeGameMove: { gate, _ in
                let custom = CustomMove(gate: gate, now: { ContinuousClock.now })
                moveBox.withLock { $0 = custom }
                return custom
            }
        )
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }

        // Even without sending `offer` to the child, the custom seam moves to the game and confirms normally!
        host.emitNotice("gameAsked")
        let openMsg = try #require(await peer.readLineAsync())
        let attempt = try #require(openMsg["attempt"].flatMap(GameAttemptID.init))
        #expect(peer.send("armed", attempt: attempt))

        let moveRan = await waitFor { (moveBox.withLock { $0?.calls.withLock { $0 } } ?? 0) == 1 }
        #expect(moveRan)
        #expect(!host.linesFromDaemon.contains(#"{"games":"offer"}"#))
        await h.stop()
    }
}
