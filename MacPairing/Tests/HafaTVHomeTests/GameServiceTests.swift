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

private enum GameTestError: Error { case diskFull, unexpected }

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
    private var loopSleeps = 0
    private var retrySleeps = 0

    /// The daemon's own loop is waiting for this clock, so its work at the current time is
    /// finished. The 250 ms sleeps of the finish and phone retries are counted apart.
    var daemonAsleep: Bool { lock.withLock { loopSleeps > 0 } }
    var retryAsleep: Bool { lock.withLock { retrySleeps > 0 } }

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
        let isRetry = duration == .milliseconds(250)
        let count: @Sendable (Int) -> Void = { [self] change in
            lock.withLock { if isRetry { retrySleeps += change } else { loopSleeps += change } }
        }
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
                    count(1)
                    s.handle = self.schedule(after: duration) {
                        let c: CheckedContinuation<Void, Never>? = state.withLock { s in
                            guard !s.done else { return nil }
                            s.done = true
                            s.handle = nil
                            defer { s.cont = nil }
                            return s.cont
                        }
                        guard let c else { return }
                        count(-1)
                        c.resume()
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
            guard let c else { return }
            count(-1)
            c.resume()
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

/// Waits for something the daemon does by itself. Returns as soon as it's true, so the long
/// limit costs nothing and a slow machine doesn't fail a test.
private func waitFor(
    timeout: Duration = .seconds(30),
    condition: @Sendable () async -> Bool
) async -> Bool {
    let deadline = ContinuousClock.now + timeout
    while true {
        if await condition() { return true }
        guard ContinuousClock.now < deadline else { return false }
        try? await Task.sleep(for: .milliseconds(1))
    }
}

// MARK: - The real link, counting what the daemon has handled

/// Passes everything on to the real link. It also counts each `shown` once the daemon has
/// finished with it, so a test never checks a rule before the daemon has applied it.
private final class CountingLink: GameLinkClient, @unchecked Sendable {
    private let link: GameLink
    private let handled = OSAllocatedUnfairLock(initialState: 0)
    // Used only by the one task that reads the events.
    private var events: AsyncStream<GameLinkEvent>.Iterator?
    private var handling: GameLinkEvent?

    init(_ link: GameLink) { self.link = link }

    var shownHandled: Int { handled.withLock { $0 } }

    func start() throws -> AsyncStream<GameLinkEvent> {
        events = try link.start().makeAsyncIterator()
        return AsyncStream { await self.next() }
    }

    /// The daemon asks for the next event only when it's done with the last one.
    private func next() async -> GameLinkEvent? {
        if case .shown = handling { handled.withLock { $0 += 1 } }
        var iterator = events
        handling = await iterator?.next()
        return handling
    }

    var isReady: Bool { link.isReady }
    var activeAttempt: GameAttemptID? { link.activeAttempt }
    func lastShown(for attempt: GameAttemptID) -> ContinuousClock.Instant? { link.lastShown(for: attempt) }
    func open(tv address: String) -> GameAttemptID? { link.open(tv: address) }
    func matched(_ attempt: GameAttemptID) -> Bool { link.matched(attempt) }
    func gone(_ attempt: GameAttemptID) -> Bool { link.gone(attempt) }
    func stop() { link.stop() }
}

/// A link whose socket never opens. It counts the tries.
private final class ClosedLink: GameLinkClient {
    private let count = OSAllocatedUnfairLock(initialState: 0)
    var tries: Int { count.withLock { $0 } }

    func start() throws -> AsyncStream<GameLinkEvent> {
        count.withLock { $0 += 1 }
        throw GameLinkError.systemFailure
    }

    var isReady: Bool { false }
    var activeAttempt: GameAttemptID? { nil }
    func lastShown(for attempt: GameAttemptID) -> ContinuousClock.Instant? { nil }
    func open(tv address: String) -> GameAttemptID? { nil }
    func matched(_ attempt: GameAttemptID) -> Bool { false }
    func gone(_ attempt: GameAttemptID) -> Bool { false }
    func stop() {}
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

    func readLine(timeoutMs: Int32 = 30_000) -> [String: String]? {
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

    func readLineAsync(timeoutMs: Int32 = 30_000) async -> [String: String]? {
        // It blocks, so it gets a thread of its own. Tasks share only as many as the Mac has processors.
        await withCheckedContinuation { done in
            Thread.detachNewThread { done.resume(returning: self.readLine(timeoutMs: timeoutMs)) }
        }
    }
}

private struct GameSocketDir {
    let root: URL
    let dir: URL
    let socketPath: String
    let gid: gid_t

    init(mode: Int = 0o750) throws {
        let fm = FileManager.default
        let shortID = String(UUID().uuidString.prefix(8)).lowercased()
        let rootURL = URL(fileURLWithPath: "/private/tmp/gs-\(shortID)", isDirectory: true)
        let dirURL = rootURL.appendingPathComponent("tv", isDirectory: true)
        try fm.createDirectory(at: dirURL, withIntermediateDirectories: true)
        let gid = getegid()
        _ = chown(dirURL.path, geteuid(), gid)
        try fm.setAttributes([.posixPermissions: mode], ofItemAtPath: dirURL.path)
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
    private(set) var powerReads = 0
    private var lastLooks = 0
    /// Readings by the daemon's own loop, without the game service's last looks.
    var polls: Int { powerReads - lastLooks }
    private(set) var sentAt: [ContinuousClock.Instant] = []
    private let now: @Sendable () -> ContinuousClock.Instant
    private var lookHook: (@Sendable () async throws -> Void)?

    init(screen: FakeScreen = .launcher, now: @escaping @Sendable () -> ContinuousClock.Instant) {
        self.screen = screen
        self.now = now
    }

    func setScreen(_ next: FakeScreen) { screen = next }
    func setNextSwitchOnHome(_ next: FakeScreen?) { nextSwitchOnHome = next }
    func setFailNextRead() { failNextRead = true }
    /// Runs once, at the start of the game service's next last look and never in a normal poll.
    func setLookHook(_ hook: (@Sendable () async throws -> Void)?) { lookHook = hook }
    func runLookHook() async throws {
        if let hook = lookHook {
            lookHook = nil
            try await hook()
        }
        // Counted only now, when its power read follows, so `polls` is right while a look is held.
        lastLooks += 1
    }

    func exchange(_ request: VizioRequest) async throws -> Data {
        if request.path == "/state/device/deviceinfo" {
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-g1","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-game-tv"}}}}"#.utf8)
        }
        if request.path == PanelReader.powerPath {
            powerReads += 1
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
        sentAt.append(now())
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

/// The connection only the game service's last look uses.
private struct LastLookTransport: VizioTransport {
    let tv: FakeGameTV
    var leafSHA256: Data { tv.leafSHA256 }
    func exchange(_ request: VizioRequest) async throws -> Data {
        if request.path == PanelReader.powerPath { try await tv.runLookHook() }
        return try await tv.exchange(request)
    }
    func close() async {}
}

/// Holds something in the middle until the test lets it go on.
private actor Latch {
    private(set) var reached = false
    private var open = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    func pass() async {
        reached = true
        if open { return }
        await withCheckedContinuation { waiting.append($0) }
    }
    func release() {
        open = true
        let all = waiting
        waiting = []
        for cont in all { cont.resume() }
    }
}

private func makeConnection(
    tv: FakeGameTV, store: GameTestPairingStore, clock: GameTestClock, gate: TurnGate
) async throws -> Connection {
    let coordinator = PairingCoordinator(store: store, launcher: gLauncher, nativeApps: gRegistry, gate: gate)
    try await coordinator.resume(selected: gTarget, peer: VizioChannel(transport: tv, nativeApps: gRegistry))
    return Connection(
        location: gLocation, context: gContext, home: gHome, coordinator: coordinator,
        reader: PanelReader(token: gToken, now: clock.nowClosure()) { tv },
        phoneReader: PanelReader(token: gToken, now: clock.nowClosure()) { tv },
        gameReader: PanelReader(token: gToken, now: clock.nowClosure()) { LastLookTransport(tv: tv) }
    )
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
        lock.withLock { if !closed { received.append(text) } }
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
    let gate: TurnGate
    let pause: PauseBox
    let socketDir: GameSocketDir?
    let daemon: Daemon
    let runTask: Task<Void, Never>
    private let hosts = OSAllocatedUnfairLock<[FakeChildHost]>(initialState: [])
    private let link = OSAllocatedUnfairLock<CountingLink?>(initialState: nil)
    private let savedTurn: OSAllocatedUnfairLock<Data?>
    private let logs = OSAllocatedUnfairLock<[String]>(initialState: [])
    private let finishedAt = OSAllocatedUnfairLock<ContinuousClock.Instant?>(initialState: nil)
    private let gateHook = OSAllocatedUnfairLock<(skip: Int, run: @Sendable () -> Void)?>(initialState: nil)

    @MainActor
    init(
        screen: FakeScreen = .launcher,
        enableGames: Bool = true,
        gamesIgnored: Bool = false,
        socketDirMode: Int = 0o750,
        phoneActions: [PhoneAction] = [.return, .youtube, .netflix, .game],
        remoteKeys: [RemoteKey] = [],
        initialPause: Date? = nil,
        initialTurnBytes: Data? = nil,
        clock: GameTestClock = GameTestClock(),
        closedLink: ClosedLink? = nil,
        makeGameMove: (@Sendable (TurnGate, PageOfferGameMove) -> any GameMove)? = nil
    ) throws {
        let tv = FakeGameTV(screen: screen, now: clock.nowClosure())
        let store = GameTestPairingStore()
        let pause = PauseBox(initialPause)
        let savedTurn = OSAllocatedUnfairLock<Data?>(initialState: initialTurnBytes)
        let gateHook = gateHook, hosts = hosts, link = link, logs = logs
        let gate = TurnGate(
            load: { savedTurn.withLock { $0 } },
            now: {
                let due: (@Sendable () -> Void)? = gateHook.withLock { hook in
                    guard let current = hook else { return nil }
                    if current.skip > 0 { hook = (current.skip - 1, current.run); return nil }
                    hook = nil
                    return current.run
                }
                due?()
                return clock.now
            },
            wallNow: clock.wallClosure(),
            schedule: clock.scheduler(),
            save: { req in savedTurn.withLock { $0 = req.payload } }
        )
        let socketDir = enableGames ? try GameSocketDir(mode: socketDirMode) : nil
        let makeLink: (@Sendable () -> any GameLinkClient)?
        if let closedLink {
            makeLink = { closedLink }
        } else if let dir = socketDir {
            let config = GameLinkConfiguration(directory: dir.dir.path, group: dir.gid, peerUID: geteuid())
            makeLink = {
                let made = CountingLink(GameLink(config, now: clock.nowClosure()))
                link.withLock { $0 = made }
                return made
            }
        } else {
            makeLink = nil
        }

        let runtime = DaemonRuntime(
            now: clock.nowClosure(),
            wallNow: clock.wallClosure(),
            schedule: clock.scheduler(),
            sleep: { await clock.cancellableSleep($0) },
            connect: { gate in try await makeConnection(tv: tv, store: store, clock: clock, gate: gate) },
            makeHost: { _, _ in
                let host = FakeChildHost()
                hosts.withLock { $0.append(host) }
                return host
            },
            isPaused: { now in (try pause.read() ?? .distantPast) > now },
            publishStatus: { _ in },
            clearNowStatus: {},
            launcherURL: gLauncherURL,
            jellyfinURL: { _ in gJellyfinURL },
            reconfirmDevice: {},
            readPause: { try pause.read() },
            setPause: { pause.set($0) },
            clearPause: { try pause.clear() },
            phoneActions: phoneActions,
            remoteKeys: remoteKeys,
            phoneLog: { word in logs.withLock { $0.append(word) } },
            gamesURL: enableGames ? gGamesURL : nil,
            gamesIgnored: gamesIgnored,
            makeGameLink: makeLink,
            makeGameMove: makeGameMove
        )

        self.clock = clock
        self.tv = tv
        self.gate = gate
        self.pause = pause
        self.socketDir = socketDir
        self.savedTurn = savedTurn
        let daemon = Daemon(gate: gate, runtime: runtime)
        self.daemon = daemon
        self.runTask = Task { @MainActor in await daemon.run() }
    }

    var host: FakeChildHost? { hosts.withLock { $0.last } }
    var allHosts: [FakeChildHost] { hosts.withLock { $0 } }
    var latestTurnBytes: Data? { savedTurn.withLock { $0 } }
    func logCount(_ word: String) -> Int { logs.withLock { $0.filter { $0 == word }.count } }
    var games: GameCoordinator { get async throws { try #require(await MainActor.run { daemon.gameCoordinator }) } }

    /// Runs `body` inside the gate the next time it reads the clock, after `skip` readings.
    func interruptGate(afterClockReadings skip: Int, _ body: @escaping @Sendable () -> Void) {
        gateHook.withLock { $0 = (skip, body) }
    }

    /// Waits until the daemon has nothing left to do at the current time.
    func settle() async throws {
        try #require(await waitFor { self.clock.daemonAsleep }, "The daemon never went back to waiting")
    }

    /// Moves time in small steps, letting the daemon finish its work in between, so time
    /// never runs ahead of a slow machine.
    func advance(by total: Duration, step: Duration = .milliseconds(50)) async throws {
        var left = total
        while left > .zero {
            try await settle()
            await clock.advance(by: min(step, left))
            left -= step
        }
        try await settle()
    }

    func advance(atMost total: Duration, until condition: @Sendable () async -> Bool) async throws -> Bool {
        var left = total
        while true {
            try await settle()
            if await condition() { return true }
            guard left > .zero else { return false }
            await clock.advance(by: .milliseconds(50))
            left -= .milliseconds(50)
        }
    }

    /// Moves time until the daemon has polled the TV once more.
    func nextPoll() async throws {
        let before = await tv.powerReads
        try #require(try await advance(atMost: .seconds(7)) { await self.tv.powerReads > before })
    }

    /// While a game is ending: 250 ms pass, the page says it's still there, and the ending
    /// has its next try. False once the ending is over.
    func beat(_ peer: FakeGamePeer, _ attempt: GameAttemptID) async throws -> Bool {
        let games = try await games
        try await advance(by: .milliseconds(250))
        guard await games.isFinishing else { return false }
        try await deliverShown(peer, attempt)
        let time = clock.now
        // Earlier than 300 ms after `finish` it doesn't count, and nothing is tried yet.
        if let finished = finishedAt.withLock({ $0 }), time >= finished + .milliseconds(300) {
            try #require(await waitFor {
                guard await games.isFinishing else { return true }
                return await games.lastShownAt == time && self.clock.retryAsleep
            })
        }
        return await games.isFinishing
    }

    func state() async throws -> WireState {
        guard case .state(let state) = await daemon.phoneActions.handle(.state) else {
            throw GameTestError.unexpected
        }
        return state
    }

    func ticket(_ action: PhoneAction) async throws -> WireTicket {
        guard case .ticket(let ticket) = await daemon.phoneActions.handle(.ask(what: action)) else {
            throw GameTestError.unexpected
        }
        return ticket
    }

    func press(_ key: RemoteKey) async -> SocketResponse { await daemon.phoneActions.handle(.key(key)) }

    /// Follows the automatic return: the child is asked to open, the TV gets the launcher and its page signs in.
    func followReturn(_ host: FakeChildHost) async throws {
        let sent = await tv.sendCount
        try #require(try await advance(atMost: .seconds(5)) { host.linesFromDaemon.last?.contains(#""action""#) == true })
        #expect(await gate.snapshot().activeTurn?.handle.kind == .automaticReturn(attempt: 1))
        host.emitEvent(state: "launchPending")
        try #require(await waitFor { await self.tv.sendCount == sent + 1 })
        try #require(await waitFor { host.linesFromDaemon.last?.contains("launchAccepted") == true })
        await tv.setScreen(.launcher)
        try await advance(by: .milliseconds(50)) // The page signs in after the TV took the launch.
        host.emitEvent(state: "active")
        #expect(try await advance(atMost: .seconds(3)) { (try? await self.state().live) == true })
    }

    func go(_ id: String) async throws -> WireResult {
        guard case .result(let result) = await daemon.phoneActions.handle(.go(ticket: id)) else {
            throw GameTestError.unexpected
        }
        return result
    }

    func waitForActiveChild(expectLive: Bool = true) async throws -> FakeChildHost {
        try #require(await waitFor { self.host != nil })
        let host = try #require(host)
        host.emitEvent(state: "active")
        if let games = await MainActor.run(body: { daemon.gameCoordinator }) {
            try #require(await waitFor { await games.isChildActive })
        }
        try #require(try await advance(atMost: .seconds(3)) {
            guard let state = try? await self.state() else { return false }
            return expectLive ? state.live : state.reading.age != nil
        })
        return host
    }

    func connectFakeGameServer() async throws -> FakeGamePeer {
        let dir = try #require(socketDir)
        try #require(await waitFor { FileManager.default.fileExists(atPath: dir.socketPath) })
        let peer = try FakeGamePeer(socketPath: dir.socketPath)
        let games = try await games
        try #require(await waitFor { await games.wireGameState == .ready })
        return peer
    }

    /// Waits for the next `open` and gives its attempt.
    func nextOpen(_ peer: FakeGamePeer) async throws -> GameAttemptID {
        let line = try #require(await peer.readLineAsync())
        try #require(line["type"] == "open")
        #expect(line["tv"] == gLocation.address)
        return try #require(line["attempt"].flatMap(GameAttemptID.init))
    }

    func expectNext(_ type: String, _ attempt: GameAttemptID, from peer: FakeGamePeer) async throws {
        let line = try #require(await peer.readLineAsync())
        #expect(line["type"] == type)
        #expect(line["attempt"] == attempt.rawValue)
    }

    func waitForLine(_ line: String, to host: FakeChildHost) async throws {
        try #require(await waitFor { host.linesFromDaemon.contains(line) }, "The child never got \(line)")
    }

    /// Sends `shown` and waits until it was read at the current time.
    func deliverShown(_ peer: FakeGamePeer, _ attempt: GameAttemptID) async throws {
        let link = try #require(link.withLock { $0 })
        let before = link.shownHandled
        try #require(peer.send("shown", attempt: attempt))
        try #require(await waitFor { link.shownHandled > before || link.activeAttempt != attempt })
    }

    /// A `shown` that comes too soon after `finish`: the daemon has seen it and it doesn't count.
    func deliverEarlyShown(_ peer: FakeGamePeer, _ attempt: GameAttemptID) async throws {
        try await deliverShown(peer, attempt)
        let games = try await games
        #expect(await games.isFinishing)
        #expect(await games.lastShownAt == nil)
    }

    /// Starts a game from the TV's Games button and follows it until it's on.
    func startMatchedGameViaButton(
        peer: FakeGamePeer, host: FakeChildHost, tvReportsAfterMove: FakeScreen = .game
    ) async throws -> GameAttemptID {
        let before = host.linesFromDaemon.count
        host.emitNotice("gameAsked")
        let attempt = try await nextOpen(peer)
        try #require(peer.send("armed", attempt: attempt))
        try #require(await waitFor { host.linesFromDaemon.dropFirst(before).contains(PipeLine.offer) })
        host.emitNotice("gameReading")
        try #require(await waitFor { host.linesFromDaemon.dropFirst(before).contains(PipeLine.readingOk) })
        try await followToOn(attempt, peer: peer, host: host, tvReports: tvReportsAfterMove)
        return attempt
    }

    /// Follows a start from `readingOk` until the game is on.
    func followToOn(
        _ attempt: GameAttemptID, peer: FakeGamePeer, host: FakeChildHost, tvReports: FakeScreen
    ) async throws {
        host.emitEvent(state: "pageEnded")
        let games = try await games
        try #require(await waitFor { await !games.isChildActive })

        try await advance(by: .milliseconds(50))
        await tv.setScreen(tvReports)
        try await deliverShown(peer, attempt)
        // `shown` brings the next poll forward, so no time has to pass.
        try #require(await waitFor { await games.wireGameState == .on })
        try await expectNext("matched", attempt, from: peer)
    }

    /// Sends `finish` and waits until the daemon is ending the game.
    func finish(_ peer: FakeGamePeer, _ attempt: GameAttemptID) async throws {
        finishedAt.withLock { [now = clock.now] in $0 = now }
        try #require(peer.send("finish", attempt: attempt))
        let games = try await games
        try #require(await waitFor { await games.isFinishing })
    }

    func stop() async {
        runTask.cancel()
        await runTask.value
        socketDir?.cleanup()
    }
}

private enum PipeLine {
    static let offer = #"{"games":"offer"}"#
    static let ready = #"{"games":"ready"}"#
    static let down = #"{"games":"down"}"#
    static let readingOk = #"{"games":"readingOk"}"#
    static let readingNo = #"{"games":"readingNo"}"#
}

// MARK: - Tests

/// Where a start has got to. Each case is the moment just after that step.
private enum StartStep: String, CaseIterable, Sendable {
    case opened, offered, looking, readingOk, shown
}

/// Takes a start as far as `step`. At `.looking` the last look is held open until the
/// latch is released. At `.shown` the TV gives no address yet, so nothing confirms the start.
private func drive(
    _ h: DaemonHarness, _ host: FakeChildHost, _ peer: FakeGamePeer, to step: StartStep,
    begin: (@Sendable () async throws -> Void)? = nil
) async throws -> (attempt: GameAttemptID, look: Latch) {
    let look = Latch()
    if let begin { try await begin() } else { host.emitNotice("gameAsked") }
    let attempt = try await h.nextOpen(peer)
    if step == .opened { return (attempt, look) }

    try #require(peer.send("armed", attempt: attempt))
    try await h.waitForLine(PipeLine.offer, to: host)
    if step == .offered { return (attempt, look) }

    await h.tv.setLookHook { await look.pass() }
    host.emitNotice("gameReading")
    try #require(await waitFor { await look.reached })
    if step == .looking { return (attempt, look) }

    await look.release()
    try await h.waitForLine(PipeLine.readingOk, to: host)
    if step == .readingOk { return (attempt, look) }

    await h.tv.setScreen(.web)
    try await h.advance(by: .milliseconds(50))
    try await h.deliverShown(peer, attempt)
    let games = try await h.games
    try #require(await waitFor { await games.lastShownAt != nil })
    try await h.settle()
    return (attempt, look)
}

private func reading(at time: ContinuousClock.Instant) -> PanelObservation {
    PanelObservation(reading: .unknown, identity: ReadingIdentity(sha256: "synthetic"), arrivedAt: time)
}

@Suite(.serialized,
       .timeLimit(.minutes(2)))
struct GameServiceTests {

    // MARK: Games off

    @Test @MainActor
    func withoutGameSettingsTheSocketThePipeAndTheScreenNamesHaveNoGames() async throws {
        let h = try DaemonHarness(enableGames: false, phoneActions: [.return, .youtube, .game])
        let host = try await h.waitForActiveChild()
        #expect(h.daemon.gameCoordinator == nil)

        // `state` has today's fields and nothing else.
        let answer = await h.daemon.phoneActions.handle(.state)
        let line = try #require(JSONSerialization.jsonObject(with: answer.encodedLine()) as? [String: Any])
        let state = try #require(line["state"] as? [String: Any])
        #expect(Set(state.keys) == ["actions", "busy", "last", "live", "pause", "reading"])
        #expect(state["actions"] as? [String] == ["return", "YouTube"])
        #expect(await h.daemon.phoneActions.handle(.ask(what: .game)) == .refused(.notListed))

        #expect(host.linesFromDaemon.allSatisfy { !$0.contains("games") })
        #expect(await h.tv.sendCount == 0)

        // A game line from the child ends the session, as any unknown line does.
        let feed = HostFeed(gamesEnabled: false)
        feed.consume(.line(Data(#"{"revision":1,"state":"active"}"#.utf8)))
        #expect(!feed.failed)
        feed.consume(.line(Data(#"{"notice":"gameAsked"}"#.utf8)))
        #expect(feed.failed)

        let app = try VizioAppIdentifier(appID: "17", namespace: 4, message: gGamesURL)
        #expect(classify(.smartCast(.app(app)), registry: gRegistry, home: gHome,
                         launcher: gLauncherURL, jellyfin: gJellyfinURL) == .unknown)
        #expect(classify(.smartCast(.app(app)), registry: gRegistry, home: gHome,
                         launcher: gLauncherURL, jellyfin: gJellyfinURL, games: gGamesURL) == .game)
        await h.stop()
    }

    @Test func aWrongGamesSettingTurnsGamesOffAndLeavesTheServiceRunning() throws {
        try withGameConfiguration { make in
            let all: [String: Any] = [
                "gamesHost": gGamesHost, "gamesDir": "/synthetic/games", "gamesOwner": "_games", "gamesGroup": "_share"
            ]
            func changed(_ key: String, _ value: Any?) -> [String: Any] {
                var copy = all
                copy[key] = value
                return copy
            }

            let off = try make([:])
            #expect(off.games == nil)
            #expect(!off.gamesIgnored)
            let null = try make(["gamesHost": NSNull(), "gamesDir": NSNull()])
            #expect(null.games == nil)
            #expect(!null.gamesIgnored)

            let good = try make(all)
            #expect(good.games?.destinationURL == gGamesURL)
            #expect(good.games?.link.peerUID == 501)
            #expect(good.games?.link.group == 20)
            #expect(!good.gamesIgnored)

            var wrong: [[String: Any]] = all.keys.map { changed($0, nil) }      // one missing
            wrong += all.keys.map { [$0: all[$0]!] }                             // three missing
            wrong += all.keys.map { changed($0, 42) }                            // not text
            wrong += all.keys.map { changed($0, "") }
            for host in ["launcher.example.test", "192.0.2.4", "bad.localhost", "Games.example.test"] {
                wrong.append(changed("gamesHost", host))
            }
            for dir in ["games", "/games/", "/games/../tv", "/games//tv"] { wrong.append(changed("gamesDir", dir)) }
            wrong.append(changed("gamesOwner", "nobody-here"))
            wrong.append(changed("gamesGroup", "nobody-here"))
            for settings in wrong {
                let config = try make(settings)
                #expect(config.games == nil, "\(settings)")
                #expect(config.gamesIgnored, "\(settings)")
            }
        }

        let report = Report(screen: .launcher, mode: .watching, listening: true)
        let usual = report.statusLine(paired: true, paused: false)
        #expect(!usual.contains("games="))
        #expect(report.statusLine(paired: true, paused: false, gamesIgnored: true) == usual + " games=ignored")
    }

    @Test @MainActor
    func ignoredGamesSettingsAreLoggedOnceAndTheHomeScreenStillWorks() async throws {
        let h = try DaemonHarness(enableGames: false, gamesIgnored: true)
        _ = try await h.waitForActiveChild()
        try await h.advance(by: .seconds(3))
        #expect(h.logCount("gamesIgnored") == 1)
        #expect(try await h.state().live)
        await h.stop()
    }

    @Test func onlyTheUnattendedChildGetsTheGamesHost() throws {
        try withGameConfiguration { make in
            let config = try make([:])
            var environment = try config.environment(local: try #require(config.settings.localAddress))
            environment["TV"] = gLocation.address
            environment["GAMES_HOST"] = gGamesHost
            let script = config.assets.appendingPathComponent("favorites-operator.mjs").path
            let supervised = try HostConfiguration(node: "/bin/sh", script: script, from: environment, entry: .favorites)
            #expect(supervised.environment["GAMES_HOST"] == nil)

            let bound = try #require(supervised.bound(to: gTarget.recoveryBinding))
            let state = config.settings.stateDir
            let photos = try #require(config.settings.photosDir)
            #expect(try bound.unattended(photos: photos, icons: state).environment["GAMES_HOST"] == nil)
            #expect(try bound.unattended(photos: photos, icons: state, gamesHost: gGamesHost)
                .environment["GAMES_HOST"] == gGamesHost)
        }
    }

    @Test func aGameScreenNeitherResetsTheThreeTriesNorSkipsTheWaitOnVizioHome() {
        #expect(!Watcher.resetsAutomaticTries(for: .game))
        var watcher = Watcher()
        let launches = [(Screen.off, 0), (.game, 5), (.home, 6), (.home, 6.6)].map {
            watcher.shouldLaunch($0, at: $1, paused: false)
        }
        #expect(launches == [false, false, false, true])
    }

    // MARK: The game server's socket

    @Test @MainActor
    func aSocketThatCannotOpenIsTriedAgainEvery30SecondsAndLoggedOnce() async throws {
        let h = try DaemonHarness(socketDirMode: 0o777)
        let host = try await h.waitForActiveChild()
        #expect(h.logCount("gameLinkFailed") == 1)
        #expect(try await h.state().game == .down)

        try await h.advance(by: .seconds(70), step: .milliseconds(500))
        #expect(h.logCount("gameLinkFailed") == 1)
        let dir = try #require(h.socketDir)
        #expect(!FileManager.default.fileExists(atPath: dir.socketPath))

        try FileManager.default.setAttributes([.posixPermissions: 0o750], ofItemAtPath: dir.dir.path)
        try await h.advance(by: .seconds(30), step: .milliseconds(500))
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        try await h.waitForLine(PipeLine.ready, to: host)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func aSocketThatNeverOpensIsTriedOnceEvery30SecondsUntilTheServiceStops() async throws {
        let link = ClosedLink()
        let h = try DaemonHarness(closedLink: link)
        _ = try await h.waitForActiveChild()
        #expect(link.tries == 1)
        for tries in 2...4 {
            try await h.advance(by: .seconds(30), step: .milliseconds(500))
            #expect(link.tries == tries)
        }

        // Kept until the end: a coordinator that is gone couldn't try again anyway.
        let games = try await h.games
        await games.shutdown()
        try await h.advance(by: .seconds(65), step: .milliseconds(500))
        #expect(link.tries == 4)
        withExtendedLifetime(games) {}
        await h.stop()
    }

    // MARK: Starting

    @Test(arguments: [FakeScreen.game, .launcher]) @MainActor
    fileprivate func theGamesButtonEndsAPauseAndStartsAGameWithoutASend(tvReports: FakeScreen) async throws {
        let h = try DaemonHarness(initialPause: Date(timeIntervalSince1970: 1_760_003_600))
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }

        let start = try await drive(h, host, peer, to: .looking)
        try await h.settle()
        let polls = await h.tv.polls
        await start.look.release()
        try await h.waitForLine(PipeLine.readingOk, to: host)
        #expect(await waitFor { await h.tv.polls > polls }, "The move brings the next poll forward")
        try await h.followToOn(start.attempt, peer: peer, host: host, tvReports: tvReports)
        #expect(h.pause.current == nil)
        #expect(await h.gate.snapshot().lastTurn?.outcome == .opened)

        let state = try await h.state()
        #expect(state.game == .on)
        #expect(!state.live)
        #expect(await h.daemon.phoneActions.handle(.ask(what: .game)) == .refused(.alreadyOpen))
        #expect(try await h.ticket(.youtube).question)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func aPhoneStartsAGameWithoutAQuestionAndIsToldThePauseEnded() async throws {
        let h = try DaemonHarness(initialPause: Date(timeIntervalSince1970: 1_760_003_600))
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }

        let ticket = try await h.ticket(.game)
        #expect(ticket.what == "game")
        #expect(!ticket.question)
        let start = try await drive(h, host, peer, to: .shown) {
            try #require(await h.go(ticket.id).outcome == .working)
        }
        await h.tv.setScreen(.game)
        let games = try await h.games
        #expect(try await h.advance(atMost: .seconds(2)) { await games.wireGameState == .on })
        try await h.expectNext("matched", start.attempt, from: peer)
        let result = try await h.go(ticket.id)
        #expect(result.outcome == .opened)
        #expect(result.pauseEnded)
        #expect(h.pause.current == nil)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func noTicketForAGameWhenHafaTVIsNotLiveOrTheGameServerIsDown() async throws {
        let h = try DaemonHarness(screen: .native(.youtube))
        _ = try await h.waitForActiveChild(expectLive: false)
        let peer = try await h.connectFakeGameServer()
        #expect(await h.daemon.phoneActions.handle(.ask(what: .game)) == .refused(.notLive))

        await h.tv.setScreen(.launcher)
        #expect(try await h.advance(atMost: .seconds(3)) { (try? await h.state().live) == true })
        peer.close()
        let games = try await h.games
        #expect(await waitFor { await games.wireGameState == .down })
        #expect(await h.daemon.phoneActions.handle(.ask(what: .game)) == .refused(.gamesDown))
        await h.stop()
    }

    @Test @MainActor
    func nothingStartsWhenThePauseCannotBeEnded() async throws {
        let h = try DaemonHarness(initialPause: Date(timeIntervalSince1970: 1_760_003_600))
        _ = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        h.pause.setFailClear(true)
        let ticket = try await h.ticket(.game)
        _ = try await h.go(ticket.id)
        #expect(await waitFor { (try? await h.go(ticket.id))?.outcome == .notSent })
        #expect(try await !h.go(ticket.id).pauseEnded)
        #expect(h.pause.current != nil)
        #expect(await peer.readLineAsync(timeoutMs: 50) == nil)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func theSecondOfTwoPhonesIsToldTheTVIsBusy() async throws {
        let h = try DaemonHarness()
        _ = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let first = try await h.ticket(.game)
        try await h.advance(by: .seconds(1))
        let second = try await h.ticket(.game)
        #expect(try await h.go(first.id).outcome == .working)
        #expect(try await h.go(second.id).outcome == .busy)
        _ = try await h.nextOpen(peer)
        #expect(await peer.readLineAsync(timeoutMs: 50) == nil)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    // S2. `ready` would make the child throw the phone's offer away.
    @Test(arguments: [StartStep.opened, .offered, .looking, .readingOk]) @MainActor
    fileprivate func theGamesButtonDuringAPhonesStartTellsTheChildNothing(step: StartStep) async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let ticket = try await h.ticket(.game)
        let start = try await drive(h, host, peer, to: step) { _ = try await h.go(ticket.id) }

        let before = host.linesFromDaemon
        let games = try await h.games
        await games.handleChildNotice(.asked)
        #expect(host.linesFromDaemon == before)

        #expect(try await h.go(ticket.id).outcome == .working)
        await start.look.release()
        #expect(await peer.readLineAsync(timeoutMs: 50) == nil)
        await h.stop()
    }

    // S1. The page can go away while the TV is being read.
    @Test @MainActor
    func theChildGivingUpDuringTheLastLookIsNotSentAtOnce() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: .looking)
        let time = h.clock.now

        let games = try await h.games
        await games.pageOfferMove.handleNotTakenNotice()
        // The TV still hasn't answered, and the turn is free already.
        #expect(await h.gate.snapshot().activeTurn == nil)
        try await h.expectNext("gone", start.attempt, from: peer)

        // Somebody starts again before the old answer comes. It must not refuse the new offer.
        #expect(await waitFor { host.linesFromDaemon.last == PipeLine.ready })
        host.emitNotice("gameAsked")
        let second = try await h.nextOpen(peer)
        #expect(peer.send("armed", attempt: second))
        #expect(await waitFor { host.linesFromDaemon.last == PipeLine.offer })
        await start.look.release()
        try await h.advance(by: .milliseconds(200))
        #expect(!host.linesFromDaemon.contains(PipeLine.readingNo))
        #expect(!host.linesFromDaemon.contains(PipeLine.readingOk))
        let turn = await h.gate.snapshot()
        #expect(turn.activeTurn?.step == .sending(saved: true))
        #expect(turn.lastTurn?.outcome == .notSent)
        #expect(h.clock.now == time + .milliseconds(200))
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    // S1. The same, in the short wait between the look and `readingOk`.
    @Test func theChildGivingUpJustBeforeReadingOkIsNotSent() async throws {
        let clock = GameTestClock()
        let tv = FakeGameTV(now: clock.nowClosure())
        let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: { _ in })
        let connection = try await makeConnection(tv: tv, store: GameTestPairingStore(), clock: clock, gate: gate)
        let host = FakeChildHost()
        let move = PageOfferGameMove(
            gate: gate, launcherURL: gLauncherURL, jellyfinURL: { _ in gJellyfinURL }, gamesURL: gGamesURL,
            now: clock.nowClosure(), schedule: clock.scheduler(), onPairingRejected: {}
        )
        await move.noteConnected(connection, childSend: { host.send($0) })
        await move.noteChildActive(true)
        guard case .taken(let handle) = await gate.take(.gameStart) else { throw GameTestError.unexpected }
        #expect(await gate.beginSending(for: handle) == .ready)

        async let outcome = move.startMove(
            handle: handle, attempt: .random(), deadline: nil,
            onSent: { _ in await move.handleNotTakenNotice() }, onNotTaken: {}
        )
        try #require(await waitFor { host.linesFromDaemon == [PipeLine.offer] })
        await move.handleReadingNotice()
        #expect(await outcome == .notSent(.refused))
        #expect(host.linesFromDaemon == [PipeLine.offer], "the child has given it up and waits for nothing")
        #expect(await gate.snapshot().lastTurn?.outcome == .notSent)
        await connection.close()
    }

    @Test @MainActor
    func theChildGivingUpAfterReadingOkIsNotSentAndTheButtonWorksAgain() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: .readingOk)
        host.emitNotice("gameNotTaken")
        try await h.expectNext("gone", start.attempt, from: peer)
        #expect(await waitFor { host.linesFromDaemon.last == PipeLine.ready })
        #expect(await h.gate.snapshot().lastTurn?.outcome == .notSent)

        host.emitNotice("gameAsked")
        #expect(try await h.nextOpen(peer) != start.attempt)
        await h.stop()
    }

    @Test @MainActor
    func anOfferNobodyTakesEndsAfter8SecondsAsNotSent() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: .offered)
        try await h.advance(by: .milliseconds(7950))
        #expect(await h.gate.snapshot().activeTurn != nil)
        try await h.advance(by: .milliseconds(50))
        try await h.expectNext("gone", start.attempt, from: peer)
        #expect(await h.gate.snapshot().lastTurn?.outcome == .notSent)
        #expect(await waitFor { host.linesFromDaemon.last == PipeLine.ready })
        await h.stop()
    }

    @Test @MainActor
    func aMoveNothingConfirmsHoldsTheTurn13SecondsAndIsNotRepeated() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: .readingOk)
        try await h.advance(by: .milliseconds(12_950))
        #expect(await h.gate.snapshot().activeTurn != nil)
        try await h.advance(by: .milliseconds(50))
        try await h.expectNext("gone", start.attempt, from: peer)
        #expect(await h.gate.snapshot().lastTurn?.outcome == .unconfirmed)
        try await h.advance(by: .seconds(2))
        #expect(host.linesFromDaemon.filter { $0 == PipeLine.offer }.count == 1)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test(arguments: [(2_999, true), (3_000, false)]) @MainActor
    func theLastLookCountsOnlyWithin3Seconds(milliseconds: Int, allowed: Bool) async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        _ = try await drive(h, host, peer, to: .offered)
        let clock = h.clock
        await h.tv.setLookHook { await clock.advance(by: .milliseconds(milliseconds)) }
        host.emitNotice("gameReading")
        try await h.waitForLine(allowed ? PipeLine.readingOk : PipeLine.readingNo, to: host)
        #expect(!host.linesFromDaemon.contains(allowed ? PipeLine.readingNo : PipeLine.readingOk))
        if !allowed {
            #expect(await waitFor { await h.gate.snapshot().lastTurn?.outcome == .notSent })
            #expect(await h.gate.snapshot().lastTurn?.reason == .timedOut)
        }
        await h.stop()
    }

    @Test @MainActor
    func aStartIsConfirmedOnlyByAReadingNewerThanTheMoveAndShown() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: .readingOk)
        await h.tv.setScreen(.web)
        let games = try await h.games
        func confirms(_ time: ContinuousClock.Instant) async -> Bool {
            await games.observePoll(screen: .game, observation: reading(at: time))
            let on = await games.wireGameState == .on
            let waiting = await games.isConfirmingStart
            #expect(on != waiting)
            return on
        }
        let moved = h.clock.now

        // Newer than the move, but the game page hasn't said it's there.
        try await h.advance(by: .milliseconds(100))
        #expect(await !confirms(h.clock.now))
        // `shown` came, but the reading is older than it.
        try await h.advance(by: .milliseconds(100))
        try await h.deliverShown(peer, start.attempt)
        try #require(await waitFor { await games.lastShownAt != nil })
        #expect(await !confirms(moved + .milliseconds(150)))
        #expect(await confirms(moved + .milliseconds(200)))
        try await h.expectNext("matched", start.attempt, from: peer)
        await h.stop()
    }

    @Test @MainActor
    func aReadingFromTheMomentOfTheMoveConfirmsNothing() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: .readingOk)
        await h.tv.setScreen(.web)
        let games = try await h.games
        try await h.deliverShown(peer, start.attempt)
        try #require(await waitFor { await games.lastShownAt != nil })
        await games.observePoll(screen: .launcher, observation: reading(at: h.clock.now))
        #expect(await games.isConfirmingStart)
        try await h.advance(by: .milliseconds(50))
        await games.observePoll(screen: .launcher, observation: reading(at: h.clock.now))
        #expect(await games.wireGameState == .on)
        await h.stop()
    }

    // S6. The game server goes away inside each wait on the gate while a start is confirmed.
    @Test(arguments: [0, 1]) @MainActor
    func aGameServerLostWhileAStartIsConfirmedLeavesNoGameOn(wait: Int) async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        _ = try await drive(h, host, peer, to: .shown)
        let games = try await h.games
        h.interruptGate(afterClockReadings: wait) {
            peer.close()
            let seen = DispatchSemaphore(value: 0)
            Task.detached {
                _ = await waitFor { await games.wireGameState == .down }
                seen.signal()
            }
            #expect(seen.wait(timeout: .now() + 30) == .success)
        }
        await games.observePoll(screen: .game, observation: reading(at: h.clock.now))
        #expect(await games.wireGameState == .down)
        #expect(await !games.hasMatchedOrFinishingGame)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test(arguments: StartStep.allCases) @MainActor
    fileprivate func theChildDyingAtEachStartStepNeverRepeatsTheStart(step: StartStep) async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: step)
        host.killChild()
        try #require(await waitFor { host.exitedCleanly })
        let games = try await h.games

        if step == .shown {
            // The game page is up already and doesn't need the child: the game goes on.
            await h.tv.setScreen(.game)
            try #require(await waitFor { h.clock.daemonAsleep })
            let next = try #require(try await h.advance(atMost: .seconds(3)) { h.allHosts.count == 2 } ? h.host : nil)
            next.emitEvent(state: "idle")
            #expect(try await h.advance(atMost: .seconds(3)) { await games.wireGameState == .on })
            try await h.expectNext("matched", start.attempt, from: peer)
        } else {
            if step == .opened { try #require(peer.send("armed", attempt: start.attempt)) }
            if step == .looking { await start.look.release() }
            if step == .readingOk { try await h.advance(by: .seconds(13)) }
            try await h.expectNext("gone", start.attempt, from: peer)
            #expect(await waitFor { await h.gate.snapshot().lastTurn != nil })
            #expect(await h.gate.snapshot().lastTurn?.outcome == (step == .readingOk ? .unconfirmed : .notSent))
            #expect(await !games.hasMatchedOrFinishingGame)
        }
        try await h.advance(by: .seconds(2))
        let offers = h.allHosts.flatMap(\.linesFromDaemon).filter { $0 == PipeLine.offer }.count
        #expect(offers == (step == .opened ? 0 : 1))
        #expect(await peer.readLineAsync(timeoutMs: 50) == nil)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test(arguments: StartStep.allCases) @MainActor
    fileprivate func homePressedAfterEachStartStepOpensNoGame(step: StartStep) async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: step)
        await h.tv.setScreen(.home)
        if step == .opened {
            try #require(peer.send("armed", attempt: start.attempt))
            try await h.waitForLine(PipeLine.offer, to: host)
        }
        if step == .looking {
            await start.look.release()
            try await h.waitForLine(PipeLine.readingNo, to: host)
        }
        let games = try await h.games
        let closed = try await h.advance(atMost: .seconds(14)) {
            await h.gate.snapshot().lastTurn?.kind == .gameStart
        }
        #expect(closed)
        #expect(await !games.hasMatchedOrFinishingGame)
        let sent = step == .readingOk || step == .shown
        #expect(await h.gate.snapshot().lastTurn?.outcome == (sent ? .unconfirmed : .notSent))
        #expect(host.linesFromDaemon.contains(PipeLine.readingOk) == sent)
        // `matched` was never sent: the next thing the game server hears is `gone`.
        try await h.expectNext("gone", start.attempt, from: peer)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test(arguments: [StartStep.offered, .readingOk]) @MainActor
    fileprivate func aServiceRestartInTheMiddleOfAStartRepeatsNothing(step: StartStep) async throws {
        let first = try DaemonHarness()
        let host = try await first.waitForActiveChild()
        let peer = try await first.connectFakeGameServer()
        _ = try await drive(first, host, peer, to: step)
        let saved = try #require(first.latestTurnBytes)
        peer.close()
        await first.stop()

        let second = try DaemonHarness(initialTurnBytes: saved)
        let turn = await second.gate.snapshot()
        #expect(turn.restartHoldActive)
        #expect(turn.lastTurn?.outcome == .unconfirmed)
        let next = try await second.waitForActiveChild()
        try await second.advance(by: .seconds(2))
        #expect(!next.linesFromDaemon.contains(PipeLine.offer))
        #expect(await second.tv.sendCount == 0)
        await second.stop()
    }

    // MARK: Ending

    @Test @MainActor
    func twoOtherReadingsInARowEndTheGameAndOneDoesNot() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        let games = try await h.games
        func see(_ screen: FakeScreen) async throws -> WireGameState {
            await h.tv.setScreen(screen)
            try await h.nextPoll()
            return await games.wireGameState
        }
        #expect(try await see(.native(.youtube)) == .on)
        #expect(try await see(.web) == .on)
        #expect(try await see(.native(.youtube)) == .on)
        #expect(try await see(.off) == .ready)
        try await h.expectNext("gone", attempt, from: peer)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func aGameGoesOnWhileTheServiceReconnectsToTheTV() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        host.killChild()
        try #require(await waitFor { host.exitedCleanly })
        #expect(try await h.advance(atMost: .seconds(3)) { h.allHosts.count == 2 })
        let games = try await h.games
        #expect(await games.wireGameState == .on)

        // The new child hears nothing until the game ends.
        let next = try #require(h.host)
        next.emitEvent(state: "idle")
        try await h.advance(by: .seconds(1))
        await h.tv.setScreen(.native(.youtube))
        #expect(try await h.advance(atMost: .seconds(3)) { await games.wireGameState == .ready })
        try await h.expectNext("gone", attempt, from: peer)
        #expect(next.linesFromDaemon.last == PipeLine.ready)
        await h.stop()
    }

    @Test @MainActor
    func anotherTurnEndsTheGameOnlyIfItMayHaveBeenSent() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        let games = try await h.games
        guard case .taken(let unsent) = await h.gate.take(.phone(action: "YouTube")) else { throw GameTestError.unexpected }
        _ = await h.gate.refuse(for: unsent, reason: .changed)
        try await h.advance(by: .milliseconds(100))
        #expect(await games.wireGameState == .on)

        let ticket = try await h.ticket(.youtube)
        _ = try await h.go(ticket.id)
        try await h.expectNext("gone", attempt, from: peer)
        #expect(await games.wireGameState == .ready)
        #expect(await waitFor { await h.tv.sendCount == 1 })
        await h.stop()
    }

    // One Off reading, one that can't tell and one of Vizio Home don't end a game. Without the
    // block, waking up on Vizio Home would open Hafa TV at once.
    @Test @MainActor
    func theAutomaticReturnWaitsWhileAGameIsOn() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        _ = try await h.startMatchedGameViaButton(peer: peer, host: host)
        let games = try await h.games
        let turns = await h.gate.snapshot().turnCount

        await h.tv.setScreen(.off)
        try await h.nextPoll()
        await h.tv.setFailNextRead()
        try await h.nextPoll()
        await h.tv.setScreen(.home)
        try await h.nextPoll()
        #expect(await games.wireGameState == .on)
        #expect(await h.gate.snapshot().turnCount == turns)

        // Once the game is over, the return comes as usual.
        #expect(try await h.advance(atMost: .seconds(5)) { await h.gate.snapshot().turnCount == turns + 1 })
        #expect(await games.wireGameState == .ready)
        #expect(await h.gate.snapshot().activeTurn?.handle.kind == .automaticReturn(attempt: 1))
        await h.stop()
    }

    @Test @MainActor
    func nineSecondsWithoutShownEndTheGameAndEightPointNineDoNot() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        let games = try await h.games
        try await h.advance(by: .milliseconds(8900))
        try await h.deliverShown(peer, attempt)
        let time = h.clock.now
        try #require(await waitFor { await games.lastShownAt == time })
        try await h.advance(by: .milliseconds(8900))
        #expect(await games.wireGameState == .on)
        try await h.advance(by: .milliseconds(200))
        #expect(await games.wireGameState == .ready)
        try await h.expectNext("gone", attempt, from: peer)

        #expect(peer.send("shown", attempt: attempt))
        try await h.advance(by: .seconds(1))
        #expect(await games.wireGameState == .ready)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func theGameServerClosingEndsTheGameWithoutASend() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        _ = try await h.startMatchedGameViaButton(peer: peer, host: host)
        peer.close()
        let games = try await h.games
        #expect(await waitFor { await games.wireGameState == .down })
        #expect(await waitFor { host.linesFromDaemon.last == PipeLine.down })
        try await h.advance(by: .seconds(2))
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func finishSendsOneHomeOnlyForAShownReadAtLeast300MillisecondsLater() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        h.pause.set(h.clock.wallNow.addingTimeInterval(3600))
        let finished = h.clock.now
        try await h.finish(peer, attempt)
        // The game still has the TV while it ends.
        #expect(try await h.state().game == .on)
        #expect(await h.daemon.phoneActions.handle(.ask(what: .game)) == .refused(.alreadyOpen))

        try await h.deliverEarlyShown(peer, attempt)
        try await h.advance(by: .milliseconds(299))
        try await h.deliverEarlyShown(peer, attempt)
        try await h.advance(by: .milliseconds(1))
        #expect(await h.tv.sendCount == 0)
        let polls = await h.tv.polls
        try await h.deliverShown(peer, attempt)
        #expect(await waitFor { await h.tv.sendCount == 1 })
        #expect(await h.tv.sentAt == [finished + .milliseconds(300)])
        #expect(await waitFor { await h.tv.polls > polls }, "Our Home brings the next poll forward")
        try await h.expectNext("gone", attempt, from: peer)

        // Late messages and the pause: still one send, and the TV stays on Vizio Home.
        #expect(peer.send("finish", attempt: attempt))
        #expect(peer.send("shown", attempt: attempt))
        try await h.advance(by: .seconds(3))
        #expect(await h.tv.sendCount == 1)
        #expect(await h.tv.screen == .home)
        #expect(await h.gate.snapshot().lastTurn?.outcome == .opened)
        await h.stop()
    }

    @Test @MainActor
    func finishWithoutAFreshShownSendsNothing() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        try await h.finish(peer, attempt)
        try await h.advance(by: .milliseconds(200))
        try await h.deliverEarlyShown(peer, attempt)
        try await h.advance(by: .seconds(2))
        try await h.expectNext("gone", attempt, from: peer)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func finishTriesAgainAfterABusyGateAndAFailedReading() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        guard case .taken(let blocker) = await h.gate.take(.tile) else { throw GameTestError.unexpected }
        try await h.finish(peer, attempt)
        for _ in 0..<4 { #expect(try await h.beat(peer, attempt)) }
        #expect(await h.tv.sendCount == 0)

        let failed = OSAllocatedUnfairLock(initialState: false)
        await h.tv.setLookHook {
            failed.withLock { $0 = true }
            throw PairingFailure.unavailable
        }
        #expect(await h.gate.refuse(for: blocker, reason: .cancelled))
        var beats = 0
        while beats < 10, try await h.beat(peer, attempt) { beats += 1 }
        #expect(failed.withLock { $0 })
        #expect(await h.tv.sendCount == 1)
        await h.stop()
    }

    @Test @MainActor
    func finishGivesUpAfter9SecondsWhenTheTVCannotBeRead() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        await h.tv.setScreen(.incomplete)
        let started = h.clock.now
        try await h.finish(peer, attempt)
        while try await h.beat(peer, attempt), h.clock.now < started + .seconds(12) {}
        #expect(h.clock.now == started + .seconds(9))
        try await h.expectNext("gone", attempt, from: peer)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    @Test @MainActor
    func finishSendsNothingWhenAnAppIsOnAlready() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        let tv = h.tv
        try await h.finish(peer, attempt)
        await tv.setLookHook { await tv.setScreen(.native(.netflix)) }
        while try await h.beat(peer, attempt) {}
        try await h.expectNext("gone", attempt, from: peer)
        #expect(await tv.sendCount == 0)
        await h.stop()
    }

    @Test(arguments: [false, true]) @MainActor
    func finishSendsNoHomeWhenHafaTVIsLive(duringTheLook: Bool) async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        // The two pages can have the same address, so the address alone would allow the Home.
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .launcher)
        let games = try await h.games
        let turns = await h.gate.snapshot().turnCount
        try await h.finish(peer, attempt)
        if duringTheLook {
            await h.tv.setLookHook { await games.noteChildActive(true) }
        } else {
            await games.noteChildActive(true)
        }
        while try await h.beat(peer, attempt) {}
        try await h.expectNext("gone", attempt, from: peer)
        #expect(await h.tv.sendCount == 0)
        // Live beforehand: the turn isn't even taken.
        #expect(await h.gate.snapshot().turnCount == turns + (duringTheLook ? 1 : 0))
        await h.stop()
    }

    @Test @MainActor
    func anotherTurnSentWhileFinishingCancelsOurHome() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        try await h.finish(peer, attempt)
        // Sent and closed again before our Home is due, so the gate itself is free.
        guard case .taken(let other) = await h.gate.take(.tile) else { throw GameTestError.unexpected }
        #expect(await h.gate.beginSending(for: other) == .ready)
        #expect(await h.gate.markExternalSend(for: other))
        #expect(await h.gate.externalNotReleased(for: other))
        while try await h.beat(peer, attempt) {}
        try await h.expectNext("gone", attempt, from: peer)
        #expect(await h.tv.sendCount == 0)
        await h.stop()
    }

    // MARK: With the recovery, the pause and the remote

    /// How a game page can be left on the TV with no game behind it.
    enum DeadPage: CaseIterable, Sendable { case serverGone, silent, neverShown, endingGivenUp, serviceRestarted }

    // The TV may keep saying the launcher's address, so both readings must come back.
    @Test(arguments: DeadPage.allCases, [FakeScreen.game, .launcher]) @MainActor
    fileprivate func hafaTVComesBackFromAGamePageWithoutAGame(_ dead: DeadPage, reads: FakeScreen) async throws {
        // The address alone never says whose page it is, so the service must remember that it opened ours.
        let opened = TurnRecord(id: "opened", turnNumber: 1, kind: .automaticReturn(attempt: 1), step: .closed,
                                outcome: .opened, reason: nil, pauseEnded: false, updatedAt: Date(timeIntervalSince1970: 1_760_000_000))
        let h = try DaemonHarness(initialTurnBytes: TurnFile(turn: opened, lastPhoneAction: nil, launcherPage: true).encoded())
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        switch dead {
        case .neverShown:
            let start = try await drive(h, host, peer, to: .readingOk)
            host.emitEvent(state: "pageEnded")
            await h.tv.setScreen(reads)
            try await h.advance(by: .seconds(13))
            try await h.expectNext("gone", start.attempt, from: peer)
        default:
            // The page opens for real first, so the address is known to be ours.
            _ = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: reads)
        }
        let games = try await h.games
        switch dead {
        case .serverGone:
            peer.close()
        case .silent:
            try await h.advance(by: .seconds(9))
        case .endingGivenUp:
            let attempt = try #require(await games.currentAttempt)
            try await h.finish(peer, attempt)
            try await h.advance(by: .milliseconds(2100)) // No `shown` any more.
        case .serviceRestarted:
            await h.stop()
            let next = try DaemonHarness(screen: reads, initialTurnBytes: h.latestTurnBytes)
            try #require(await waitFor { next.host != nil })
            let nextHost = try #require(next.host)
            nextHost.emitEvent(state: "idle")
            return try await expectReturn(next, nextHost, dead)
        case .neverShown:
            break
        }
        #expect(await waitFor { await !games.hasMatchedOrFinishingGame })
        try await expectReturn(h, host, dead)
    }

    @MainActor
    private func expectReturn(_ h: DaemonHarness, _ host: FakeChildHost, _ dead: DeadPage) async throws {

        // Long enough for a start from somewhere else, then once.
        try await h.advance(by: .seconds(13))
        #expect(await h.tv.sendCount == 0, "\(dead)")
        try #require(try await h.advance(atMost: .seconds(5)) { await h.tv.sendCount == 1 }, "\(dead)")
        #expect(await h.tv.screen == .home)
        try await h.followReturn(host)
        #expect(await h.tv.sendCount == 2)
        await h.stop()
    }

    @Test(arguments: [FakeScreen.game, .launcher]) @MainActor
    fileprivate func nothingIsRecoveredWhileAGameIsOnOrOpensOrEnds(reads: FakeScreen) async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        // The page closes on its way to the game, and the game takes nearly all of its time to open.
        let start = try await drive(h, host, peer, to: .readingOk)
        host.emitEvent(state: "pageEnded")
        await h.tv.setScreen(reads)
        try await h.advance(by: .milliseconds(12_500))
        #expect(await h.gate.snapshot().turnCount == 1)
        try await h.followToOn(start.attempt, peer: peer, host: host, tvReports: reads)
        let games = try await h.games
        for _ in 0..<20 {
            try await h.advance(by: .seconds(3))
            try await h.deliverShown(peer, start.attempt)
        }
        #expect(await games.wireGameState == .on)
        #expect(await h.gate.snapshot().turnCount == 1)

        // Something holds the turn for most of the ending.
        guard case .taken(let blocker) = await h.gate.take(.tile) else { throw GameTestError.unexpected }
        try await h.finish(peer, start.attempt)
        for _ in 0..<28 { #expect(try await h.beat(peer, start.attempt)) }
        #expect(await h.tv.sendCount == 0)
        #expect(await h.gate.refuse(for: blocker, reason: .cancelled))
        while try await h.beat(peer, start.attempt) {}
        #expect(await h.tv.sendCount == 1)
        #expect(await h.gate.snapshot().turnCount == 3, "the start, the blocker and the ending")
        await h.stop()
    }

    @Test @MainActor
    func ourHomeAfterAGameBringsHafaTVBackAtOnce() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        #expect(await !h.gate.snapshot().leftOnHome)
        try await h.finish(peer, attempt)
        while try await h.beat(peer, attempt) {}
        // A person may press Home and mean it. This one was ours, and a restart now must know that.
        #expect(await h.gate.snapshot().leftOnHome)
        let saved = try #require(h.latestTurnBytes)
        let turn = try #require(TurnFile.decoded(from: saved))
        #expect(turn.recoveredLeftOnHome)
        let sent = h.clock.now
        try await h.followReturn(host)
        #expect(h.clock.now < sent + .seconds(2))
        #expect(try await h.advance(atMost: .seconds(3)) { await !h.gate.snapshot().leftOnHome })
        await h.stop()
    }

    @Test @MainActor
    func hafaTVWaitsForAQuestionOnAPhoneAfterAGame() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        // The TV stays away from its Home for a moment, so a question fits in before the return.
        await h.tv.setNextSwitchOnHome(nil)
        try await h.finish(peer, attempt)
        while try await h.beat(peer, attempt) {}
        try await h.advance(by: .seconds(11)) // our Home stays unconfirmed
        let turns = await h.gate.snapshot().turnCount
        #expect(await h.gate.snapshot().activeTurn == nil)
        _ = try await h.ticket(.youtube)
        await h.tv.setScreen(.home)
        try await h.advance(by: .seconds(10))
        #expect(await h.gate.snapshot().turnCount == turns, "somebody is still answering")
        #expect(try await h.advance(atMost: .seconds(10)) { await h.gate.snapshot().turnCount == turns + 1 })
        await h.stop()
    }

    @Test(arguments: [false, true]) @MainActor
    func aPauseMadeDuringAGameHoldsTheReturnButNotTheEnding(serverGone: Bool) async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host)
        h.pause.set(h.clock.wallNow.addingTimeInterval(60))
        if serverGone {
            peer.close()
        } else {
            try await h.finish(peer, attempt)
            while try await h.beat(peer, attempt) {}
        }
        try await h.advance(by: .seconds(40))
        let turns = await h.gate.snapshot().turnCount
        #expect(await h.tv.sendCount == (serverGone ? 0 : 1))
        #expect(turns == (serverGone ? 1 : 2))
        // The pause runs out and everything goes on as if it had just happened.
        #expect(try await h.advance(atMost: .seconds(45)) { await h.gate.snapshot().turnCount == turns + 1 })
        let kind = await h.gate.snapshot().activeTurn?.handle.kind
        #expect(kind == (serverGone ? .pageRecovery : .automaticReturn(attempt: 1)))
        await h.stop()
    }

    @Test @MainActor
    func theRemoteWorksInAGameAndHomeEndsIt() async throws {
        let h = try DaemonHarness(remoteKeys: [.left, .volumeUp, .home])
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        // While it opens, only volume: the move has the turn.
        let start = try await drive(h, host, peer, to: .readingOk)
        #expect(await h.press(.left) == .refused(.busy))
        #expect(await h.press(.volumeUp) == .key(.sent))
        try await h.followToOn(start.attempt, peer: peer, host: host, tvReports: .game)

        let games = try await h.games
        #expect(await h.press(.left) == .key(.sent))
        #expect(try await h.state().reading.on == .game)
        try await h.advance(by: .seconds(5))
        #expect(await games.wireGameState == .on)
        #expect(await h.gate.snapshot().turnCount == 1, "a key is no turn")

        #expect(await h.press(.home) == .key(.sent))
        await h.tv.setScreen(.home)
        #expect(try await h.advance(atMost: .seconds(5)) { await games.wireGameState == .ready })
        try await h.expectNext("gone", start.attempt, from: peer)
        // Vizio Home is the person's this time, and Hafa TV follows as it always does.
        #expect(await !h.gate.snapshot().leftOnHome)
        #expect(try await h.advance(atMost: .seconds(5)) { await h.gate.snapshot().turnCount == 2 })
        #expect(await h.gate.snapshot().activeTurn?.handle.kind == .automaticReturn(attempt: 1))
        await h.stop()
    }

    @Test @MainActor
    func endGameWhileTheStartIsBeingConfirmedStillEndsIt() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let start = try await drive(h, host, peer, to: .shown)
        let games = try await h.games
        await games.noteChildActive(false)
        // Inside `confirmOpened`: `matched` is out, and the game isn't on yet.
        h.interruptGate(afterClockReadings: 1) {
            let seen = DispatchSemaphore(value: 0)
            Task.detached {
                peer.send("finish", attempt: start.attempt)
                try? await h.deliverShown(peer, start.attempt)
                seen.signal()
            }
            #expect(seen.wait(timeout: .now() + 30) == .success)
        }
        await games.observePoll(screen: .game, observation: reading(at: h.clock.now))
        #expect(await games.isFinishing)
        await h.tv.setScreen(.game)
        try await h.expectNext("matched", start.attempt, from: peer)
        while try await h.beat(peer, start.attempt) {}
        #expect(await h.tv.sendCount == 1)
        #expect(await h.tv.screen == .home)
        await h.stop()
    }

    @Test @MainActor
    func ourPageComingAliveJustBeforeTheHomeStopsIt() async throws {
        let h = try DaemonHarness()
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let attempt = try await h.startMatchedGameViaButton(peer: peer, host: host, tvReportsAfterMove: .launcher)
        let games = try await h.games
        try await h.finish(peer, attempt)
        await h.tv.setLookHook {
            // The next thing the gate does is issue the pass.
            h.interruptGate(afterClockReadings: 0) {
                let seen = DispatchSemaphore(value: 0)
                Task.detached {
                    await games.noteChildActive(true)
                    seen.signal()
                }
                #expect(seen.wait(timeout: .now() + 30) == .success)
            }
        }
        while try await h.beat(peer, attempt) {}
        #expect(await h.tv.sendCount == 0)
        #expect(await h.gate.snapshot().lastTurn?.outcome == .notSent)
        #expect(await !games.isFinishing)
        await h.stop()
    }

    @Test @MainActor
    func aPhonesStartEndsWithTheConnectionItWasMadeOn() async throws {
        let h = try DaemonHarness()
        _ = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        let games = try await h.games
        guard case .taken(let handle) = await h.gate.take(.phone(action: "game"), id: "old") else { throw GameTestError.unexpected }
        let other = PairingCoordinator(store: GameTestPairingStore(), launcher: gLauncher, nativeApps: gRegistry, gate: h.gate)
        await games.executeStartTurn(handle: handle, deadline: h.clock.now + .seconds(10), chosenOn: other)
        #expect(await h.gate.snapshot().lastTurn?.reason == .changed)
        #expect(await peer.readLineAsync(timeoutMs: 50) == nil, "the game server never heard of it")
        await h.stop()
    }

    @Test @MainActor
    func withoutTheGameSettingsAPhoneIsAlwaysToldThatGamesAreNotListed() async throws {
        let h = try DaemonHarness(enableGames: false)
        _ = try await h.waitForActiveChild()
        let phone = h.daemon.phoneActions
        #expect(await phone.handle(.ask(what: .game)) == .refused(.notListed))
        await phone.noteDisconnected()
        #expect(await phone.handle(.ask(what: .game)) == .refused(.notListed))
        await phone.noteNeedsPairing()
        #expect(await phone.handle(.ask(what: .game)) == .refused(.notListed))
        await h.stop()
    }

    // MARK: The move

    // A tile that took the offer goes on with its own choice as soon as it hears `readingNo`.
    @Test func theTurnIsFreeBeforeTheChildHearsThatNothingMoves() async throws {
        let clock = GameTestClock()
        let tv = FakeGameTV(screen: .native(.youtube), now: clock.nowClosure())
        let gate = TurnGate(now: clock.nowClosure(), wallNow: clock.wallClosure(), schedule: clock.scheduler(), save: { _ in })
        let connection = try await makeConnection(tv: tv, store: GameTestPairingStore(), clock: clock, gate: gate)
        let order = OSAllocatedUnfairLock<[String]>(initialState: [])
        await gate.setOnTurnClosed { _ in order.withLock { $0.append("closed") } }
        let move = PageOfferGameMove(
            gate: gate, launcherURL: gLauncherURL, jellyfinURL: { _ in gJellyfinURL }, gamesURL: gGamesURL,
            now: clock.nowClosure(), schedule: clock.scheduler(), onPairingRejected: {}
        )
        await move.noteConnected(connection, childSend: { line in
            order.withLock { $0.append(String(decoding: line.dropLast(), as: UTF8.self)) }
            return true
        })
        await move.noteChildActive(true)
        guard case .taken(let handle) = await gate.take(.gameStart) else { throw GameTestError.unexpected }
        #expect(await gate.beginSending(for: handle) == .ready)
        async let outcome = move.startMove(handle: handle, attempt: .random(), deadline: nil, onSent: { _ in }, onNotTaken: {})
        try #require(await waitFor { order.withLock { $0 } == [PipeLine.offer] })
        await move.handleReadingNotice()
        #expect(await outcome == .notSent(.changed))
        #expect(order.withLock { $0 } == [PipeLine.offer, "closed", PipeLine.readingNo])
        await connection.close()
    }

    // A different way to the game page: no offer and nothing asked of the child.
    @Test @MainActor
    func anotherWayToMoveStartsConfirmsAndEndsAGame() async throws {
        final class DirectMove: GameMove, Sendable {
            let gate: TurnGate
            let clock: GameTestClock
            init(gate: TurnGate, clock: GameTestClock) { self.gate = gate; self.clock = clock }
            func startMove(
                handle: TurnHandle, attempt: GameAttemptID, deadline: ContinuousClock.Instant?,
                onSent: @escaping @Sendable (ContinuousClock.Instant) async -> Void,
                onNotTaken: @escaping @Sendable () async -> Void
            ) async -> GameMoveOutcome {
                guard await gate.markExternalSend(for: handle) else { return .notSent(.timedOut) }
                await onSent(clock.now)
                return .sent(at: clock.now)
            }
            func cancelOffer() async {}
            func clearReleaseTracking(for attempt: GameAttemptID) async {}
        }

        let clock = GameTestClock()
        let h = try DaemonHarness(clock: clock, makeGameMove: { gate, _ in DirectMove(gate: gate, clock: clock) })
        let host = try await h.waitForActiveChild()
        let peer = try await h.connectFakeGameServer()
        defer { peer.close() }
        host.emitNotice("gameAsked")
        let attempt = try await h.nextOpen(peer)
        #expect(peer.send("armed", attempt: attempt))
        let games = try await h.games
        try #require(await waitFor { await games.isConfirmingStart })
        #expect(!host.linesFromDaemon.contains(PipeLine.offer))

        host.emitEvent(state: "pageEnded")
        try #require(await waitFor { await !games.isChildActive })
        await h.tv.setScreen(.game)
        try await h.advance(by: .milliseconds(50))
        #expect(await games.wireGameState == .ready)
        try await h.deliverShown(peer, attempt)
        #expect(await waitFor { await games.wireGameState == .on })
        try await h.expectNext("matched", attempt, from: peer)
        #expect(await h.gate.snapshot().lastTurn?.outcome == .opened)

        try await h.finish(peer, attempt)
        while try await h.beat(peer, attempt) {}
        try await h.expectNext("gone", attempt, from: peer)
        #expect(await h.tv.sendCount == 1)
        await h.stop()
    }
}

/// Real settings files with made-up names. `make` takes only the game settings.
private func withGameConfiguration(_ body: (_ make: ([String: Any]) throws -> Configuration) throws -> Void) throws {
    let files = FileManager.default
    let root = files.temporaryDirectory.appendingPathComponent("gcfg-\(UUID().uuidString.prefix(8))", isDirectory: true)
    defer { try? files.removeItem(at: root) }
    let state = root.appendingPathComponent("state", isDirectory: true)
    let photos = root.appendingPathComponent("photos", isDirectory: true)
    let assets = root.appendingPathComponent("assets", isDirectory: true)
    for folder in [root, state, photos, assets] {
        try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    }
    let review = state.appendingPathComponent("review.json")
    try Data("""
    {"launcherHost":"launcher.example.test","frontendAddress":"10.0.0.10","serverAddress":"10.0.0.30",
    "operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,
    "licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}
    """.utf8).write(to: review)
    try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: review.path)
    try Data("// stub\n".utf8).write(to: assets.appendingPathComponent("favorites-operator.mjs"))

    try body { games in
        var settings: [String: Any] = [
            "hostname": "launcher.example.test", "localAddress": "10.0.0.10",
            "certificate": "/tmp/cert.pem", "key": "/tmp/key.pem", "jellyfinServer": "10.0.0.30",
            "reviewFile": review.path, "stateDir": state.path, "photosDir": photos.path
        ]
        settings.merge(games) { $1 }
        let decoded = try JSONDecoder().decode(Settings.self, from: JSONSerialization.data(withJSONObject: settings))
        return try Configuration(decoded, assets: assets,
                                 resolveUser: { $0 == "_games" ? 501 : nil },
                                 resolveGroup: { $0 == "_share" ? 20 : nil })
    }
}
