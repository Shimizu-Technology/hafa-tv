import Darwin
import Foundation
import os
import Testing
@testable import HafaTVHome
import HafaTVOperator
import HafaTVOperatorPairing
@testable import HafaTVPairing

// Synthetic fixtures and injected clocks only. Short temp directory paths keep sun_path well under 104 bytes.

private final class SocketTestClock: @unchecked Sendable {
    private struct Entry {
        let id: UInt64
        let fireAt: ContinuousClock.Instant
        var cancelled: Bool
        let action: @Sendable () async -> Void
    }

    private final class Handle: TurnTimerHandle, @unchecked Sendable {
        private let id: UInt64
        private weak var clock: SocketTestClock?
        init(id: UInt64, clock: SocketTestClock) { self.id = id; self.clock = clock }
        func cancel() { clock?.cancel(id: id) }
    }

    private let lock = NSLock()
    private var current: ContinuousClock.Instant
    private var wall: Date
    private var nextID: UInt64 = 0
    private var entries: [Entry] = []

    init(
        start: ContinuousClock.Instant = ContinuousClock.now,
        wallStart: Date = Date(timeIntervalSince1970: 1_750_000_000)
    ) {
        self.current = start
        self.wall = wallStart
    }

    var now: ContinuousClock.Instant { lock.withLock { current } }
    var wallNow: Date { lock.withLock { wall } }
    func nowClosure() -> @Sendable () -> ContinuousClock.Instant { { [self] in self.now } }
    func wallClosure() -> @Sendable () -> Date { { [self] in self.wallNow } }
    func scheduler() -> TurnTimerScheduler { { [self] delay, action in self.schedule(after: delay, action: action) } }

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
        }
        lock.withLock {
            let remaining = current.duration(to: target)
            if remaining > .zero {
                current = target
                wall = wall.addingTimeInterval(Self.seconds(remaining))
            }
        }
    }

    private static func seconds(_ d: Duration) -> TimeInterval {
        Double(d.components.seconds) + Double(d.components.attoseconds) / 1e18
    }
}

/// Creates a short real temporary directory under `/private/tmp` so `tv.sock` stays well within `sun_path`.
private func makeShortTempDir() throws -> URL {
    let tag = String(UUID().uuidString.prefix(8)).lowercased()
    let base = URL(fileURLWithPath: "/private/tmp/htv-\(tag)", isDirectory: true)
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o755])
    let resolved = try #require(realpath(base.path, nil))
    defer { free(resolved) }
    return URL(fileURLWithPath: String(cString: resolved), isDirectory: true)
}

private func makeStatusDir(in root: URL) throws -> URL {
    let dir = root.appendingPathComponent("st", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o750])
    _ = chown(dir.path, uid_t(bitPattern: -1), getegid())
    try FileManager.default.setAttributes([.posixPermissions: 0o750], ofItemAtPath: dir.path)
    return dir
}

private func connectUnix(_ path: String) throws -> Int32 {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw POSIXError(.EMFILE) }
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
        let code = POSIXErrorCode(rawValue: errno) ?? .ECONNREFUSED
        Darwin.close(fd)
        throw POSIXError(code)
    }
    return fd
}

private func writeAll(_ fd: Int32, _ data: Data) -> Bool {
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

private func readAllWithTimeout(_ fd: Int32, timeoutMs: Int32 = 2000) -> Data {
    var result = Data()
    var buf = [UInt8](repeating: 0, count: 4096)
    while true {
        var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        let pr = Darwin.poll(&pfd, 1, timeoutMs)
        if pr <= 0 { break }
        let n = Darwin.read(fd, &buf, buf.count)
        if n > 0 {
            result.append(contentsOf: buf[0..<n])
        } else if n == 0 {
            break
        } else if errno == EINTR {
            continue
        } else {
            break
        }
    }
    return result
}

private func roundTrip(_ path: String, line: Data, halfClose: Bool = false, timeoutMs: Int32 = 2000) async throws -> Data {
    try await Task.detached {
        let fd = try connectUnix(path)
        defer { Darwin.close(fd) }
        _ = writeAll(fd, line)
        if halfClose { _ = Darwin.shutdown(fd, SHUT_WR) }
        return readAllWithTimeout(fd, timeoutMs: timeoutMs)
    }.value
}

private func waitUntil(timeout: Duration = .seconds(3), _ condition: @Sendable () async -> Bool) async -> Bool {
    if await condition() { return true }
    let deadline = ContinuousClock.now + timeout
    while ContinuousClock.now < deadline {
        if await condition() { return true }
        try? await Task.sleep(for: .milliseconds(2))
    }
    return await condition()
}

@Suite(.serialized,
       .timeLimit(.minutes(2)))
struct ControlSocketTests {

    @Test func phoneActionsConfigurationDefaultsValidatesAndExcludesUnsupported() throws {
        let privRoot = FileManager.default.temporaryDirectory.appendingPathComponent("hafatv-pa-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: privRoot, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: privRoot) }
        let root = try makeShortTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let state = privRoot.appendingPathComponent("state")
        let photos = privRoot.appendingPathComponent("photos")
        let assets = privRoot.appendingPathComponent("assets")
        let published = root.appendingPathComponent("pub")
        let status = try makeStatusDir(in: root)
        for dir in [state, photos, assets] {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        }
        try FileManager.default.createDirectory(at: published, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o750])
        _ = chown(published.path, uid_t(bitPattern: -1), getegid())
        try FileManager.default.setAttributes([.posixPermissions: 0o750], ofItemAtPath: published.path)
        let reviewFile = state.appendingPathComponent("review.json")
        let review = #"{"launcherHost":"launcher.example.test","frontendAddress":"10.0.0.10","serverAddress":"10.0.0.30","operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,"licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}"#
        try Data(review.utf8).write(to: reviewFile)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: reviewFile.path)

        func makeSettings(phoneActions: Any? = nil, remoteKeys: Any? = nil, shared: Bool = false) throws -> Settings {
            var dict: [String: Any] = [
                "hostname": "launcher.example.test",
                "localAddress": "10.0.0.10",
                "certificate": state.appendingPathComponent("cert.pem").path,
                "key": state.appendingPathComponent("key.pem").path,
                "jellyfinServer": "10.0.0.30",
                "reviewFile": reviewFile.path,
                "stateDir": state.path,
                "photosDir": photos.path
            ]
            if shared {
                dict["publishedDir"] = published.path
                dict["publishedOwner"] = "synthetic-owner"
                dict["sharedGroup"] = "synthetic-group"
                dict["statusDir"] = status.path
            }
            if let phoneActions { dict["phoneActions"] = phoneActions }
            if let remoteKeys { dict["remoteKeys"] = remoteKeys }
            let data = try JSONSerialization.data(withJSONObject: dict)
            return try JSONDecoder().decode(Settings.self, from: data)
        }

        // Default is empty and socket is off without shared folder settings.
        let legacy = try Configuration(try makeSettings(), assets: assets, resolveUser: { _ in nil }, resolveGroup: { _ in nil })
        #expect(legacy.phoneActions.isEmpty)
        #expect(legacy.phoneActionsIgnored == false)
        #expect(legacy.controlSocketConfig == nil)

        // Every allowed phone action parses cleanly, and socket config appears with shared settings.
        let everyAction = ["return", "YouTube", "Disney+", "Netflix", "Hulu", "Peacock", "game", "Spotify", "Paramount+", "Starz"]
        let shared = try Configuration(
            try makeSettings(phoneActions: everyAction, shared: true),
            assets: assets,
            resolveUser: { _ in geteuid() },
            resolveGroup: { _ in getegid() }
        )
        #expect(shared.phoneActions.map(\.rawValue) == everyAction)
        #expect(shared.phoneActionsIgnored == false)
        #expect(shared.controlSocketConfig == ControlSocketConfig(
            statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid()
        ))

        // Item 12: Wrong words, duplicates, and non-list values must NOT stop the service.
        // The whole list counts as empty and phoneActionsIgnored is flagged for log + status.
        let badLists: [Any] = [
            ["Paramount"],
            ["paramount+"],
            ["STARZ"],
            ["Game"],
            ["Jellyfin"],
            ["youtube"],
            ["Return"],
            ["YouTube", "YouTube"],
            ["YouTube", "unknown"],
            [""],
            "YouTube",
            42,
            true,
            ["return": true],
            ["YouTube", 123],
            ["YouTube", NSNull()]
        ]
        for bad in badLists {
            let cfg = try Configuration(
                try makeSettings(phoneActions: bad),
                assets: assets,
                resolveUser: { _ in nil },
                resolveGroup: { _ in nil }
            )
            #expect(cfg.phoneActions.isEmpty)
            #expect(cfg.phoneActionsIgnored == true)
        }

        // Explicit JSON null counts as absent (empty, not ignored).
        let nullCfg = try Configuration(
            try makeSettings(phoneActions: NSNull()),
            assets: assets,
            resolveUser: { _ in nil },
            resolveGroup: { _ in nil }
        )
        #expect(nullCfg.phoneActions.isEmpty)
        #expect(nullCfg.phoneActionsIgnored == false)

        // The remote's keys follow the same rules, on their own.
        func keys(_ value: Any?) throws -> Configuration {
            try Configuration(try makeSettings(phoneActions: ["return"], remoteKeys: value), assets: assets,
                              resolveUser: { _ in nil }, resolveGroup: { _ in nil })
        }
        let all = RemoteKey.allCases.map(\.rawValue)
        #expect(try keys(all).remoteKeys.map(\.rawValue) == all && !keys(all).remoteKeysIgnored)
        #expect(try keys(nil).remoteKeys.isEmpty && !keys(nil).remoteKeysIgnored)
        for bad: Any in [["volumeup"], ["ok", "ok"], ["ok", 1], "ok", ["powerToggle"]] {
            let config = try keys(bad)
            #expect(config.remoteKeys.isEmpty && config.remoteKeysIgnored)
            #expect(config.phoneActions == [.return] && !config.phoneActionsIgnored)
        }

        // status shows phoneActions=ignored only when invalid phoneActions were ignored.
        let report = Report(screen: .launcher, mode: .watching, listening: true)
        #expect(!report.statusLine(paired: true, paused: false, phoneActionsIgnored: false).contains("phoneActions="))
        #expect(report.statusLine(paired: true, paused: false, phoneActionsIgnored: true).contains("phoneActions=ignored"))
        #expect(report.statusLine(paired: true, paused: false, remoteKeysIgnored: true).hasSuffix(" remoteKeys=ignored"))
    }

    @Test func socketSetupModeLeftoverSocketAndLeftoverNonSocket() throws {
        let root = try makeShortTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let status = try makeStatusDir(in: root)
        let cfg = ControlSocketConfig(statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid())

        // 1. Clean bind sets 0660 and expected group, and stop() removes tv.sock.
        let sock1 = ControlSocket(config: cfg) { _ in .refused(.failed) }
        try sock1.start()
        var st = stat()
        #expect(lstat(sock1.socketPath, &st) == 0)
        #expect((st.st_mode & S_IFMT) == S_IFSOCK)
        #expect((st.st_mode & 0o7777) == 0o660)
        #expect(st.st_uid == geteuid())
        #expect(st.st_gid == getegid())
        sock1.stop()
        #expect(lstat(sock1.socketPath, &st) != 0 && errno == ENOENT)

        // 2. Leftover owned Unix socket file at tv.sock is removed and replaced cleanly.
        let leftoverFD = socket(AF_UNIX, SOCK_STREAM, 0)
        #expect(leftoverFD >= 0)
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        let bytes = Array(sock1.socketPath.utf8)
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            for i in 0..<bytes.count { raw[i] = bytes[i] }
            raw[bytes.count] = 0
        }
        let bound = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(leftoverFD, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        #expect(bound == 0)
        Darwin.close(leftoverFD)
        #expect(lstat(sock1.socketPath, &st) == 0 && (st.st_mode & S_IFMT) == S_IFSOCK)

        let sock2 = ControlSocket(config: cfg) { _ in .refused(.failed) }
        try sock2.start()
        #expect(lstat(sock2.socketPath, &st) == 0 && (st.st_mode & 0o7777) == 0o660)
        sock2.stop()

        // 3. Leftover regular file at tv.sock is refused and left untouched.
        let regularPath = status.appendingPathComponent("tv.sock")
        try Data("keep-me".utf8).write(to: regularPath)
        let sock3 = ControlSocket(config: cfg) { _ in .refused(.failed) }
        #expect(throws: ControlSocketError.leftoverNotSocket) { try sock3.start() }
        #expect(try Data(contentsOf: regularPath) == Data("keep-me".utf8))
        try FileManager.default.removeItem(at: regularPath)

        // 4. Leftover symlink at tv.sock is refused and neither symlink nor target is touched.
        let targetFile = root.appendingPathComponent("target.txt")
        try Data("target".utf8).write(to: targetFile)
        try FileManager.default.createSymbolicLink(atPath: regularPath.path, withDestinationPath: targetFile.path)
        let sock4 = ControlSocket(config: cfg) { _ in .refused(.failed) }
        #expect(throws: ControlSocketError.leftoverNotSocket) { try sock4.start() }
        #expect(try Data(contentsOf: targetFile) == Data("target".utf8))
        try FileManager.default.removeItem(at: regularPath)

        // 5. Leftover directory at tv.sock is refused and untouched.
        try FileManager.default.createDirectory(at: regularPath, withIntermediateDirectories: false)
        let sock5 = ControlSocket(config: cfg) { _ in .refused(.failed) }
        #expect(throws: ControlSocketError.leftoverNotSocket) { try sock5.start() }
        var isDir: ObjCBool = false
        #expect(FileManager.default.fileExists(atPath: regularPath.path, isDirectory: &isDir) && isDir.boolValue)
        try FileManager.default.removeItem(at: regularPath)

        // 6. Wrong directory mode (0755 instead of 0750) fails closed.
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: status.path)
        let sock6 = ControlSocket(config: cfg) { _ in .refused(.failed) }
        #expect(throws: ControlSocketError.invalidDirectory) { try sock6.start() }
    }

    @Test func socketChecksRealPeerUIDAndClosesAnotherUserUnread() async throws {
        let root = try makeShortTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let status = try makeStatusDir(in: root)
        let logs = OSAllocatedUnfairLock<[String]>(initialState: [])
        let handled = OSAllocatedUnfairLock<Int>(initialState: 0)

        // Configure socket to allow a different UID than our own process; real getpeereid rejects us unread.
        let wrongUID = geteuid() == 0 ? uid_t(1) : geteuid() + 1
        let rejectedSocket = ControlSocket(
            config: ControlSocketConfig(statusDir: status.path, allowedUID: wrongUID, sharedGID: getegid()),
            log: { word in logs.withLock { $0.append(word) } }
        ) { _ in
            handled.withLock { $0 += 1 }
            return .pause(nil)
        }
        try rejectedSocket.start()
        defer { rejectedSocket.stop() }

        let reply = try await roundTrip(rejectedSocket.socketPath, line: Data("{\"command\":\"state\"}\n".utf8))
        #expect(reply.isEmpty)
        #expect(handled.withLock { $0 } == 0)
        #expect(logs.withLock { $0.contains("controlSocketRejectedPeer") })
        rejectedSocket.stop()

        // Configure socket with our own UID; real getpeereid accepts and answers.
        let acceptedSocket = ControlSocket(
            config: ControlSocketConfig(statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid())
        ) { _ in
            handled.withLock { $0 += 1 }
            return .pause(nil)
        }
        try acceptedSocket.start()
        defer { acceptedSocket.stop() }

        let okReply = try await roundTrip(acceptedSocket.socketPath, line: Data("{\"command\":\"resume\"}\n".utf8))
        #expect(okReply == Data("{\"pause\":null}\n".utf8))
        #expect(handled.withLock { $0 } == 1)
    }

    @Test func socketRejectsBadCommandsStrictKeysAndOversizedLines() async throws {
        let root = try makeShortTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let status = try makeStatusDir(in: root)
        let handled = OSAllocatedUnfairLock<Int>(initialState: 0)

        let sock = ControlSocket(
            config: ControlSocketConfig(statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid())
        ) { _ in
            handled.withLock { $0 += 1 }
            return .pause(nil)
        }
        try sock.start()
        defer { sock.stop() }

        let badInputs: [Data] = [
            Data("\n".utf8),
            Data("not-json\n".utf8),
            Data("[]\n".utf8),
            Data("{\"command\":\"unknown\"}\n".utf8),
            Data("{\"command\":\"state\",\"extra\":1}\n".utf8),
            Data("{\"command\":\"state\",\"command\":\"resume\"}\n".utf8),
            Data("{\"command\":\"ask\"}\n".utf8),
            Data("{\"command\":\"ask\",\"what\":\"Paramount\"}\n".utf8),
            Data("{\"command\":\"ask\",\"what\":\"Game\"}\n".utf8),
            Data("{\"command\":\"ask\",\"what\":\"Jellyfin\"}\n".utf8),
            Data("{\"command\":\"ask\",\"what\":\"youtube\"}\n".utf8),
            Data("{\"command\":\"ask\",\"what\":\"YouTube\",\"extra\":true}\n".utf8),
            Data("{\"command\":\"go\",\"ticket\":\"0123456789abcdef\"}\n".utf8),
            Data("{\"command\":\"go\",\"ticket\":\"0123456789ABCDEF0123456789ABCDEF\"}\n".utf8),
            Data("{\"command\":\"go\",\"ticket\":\"0123456789abcdef0123456789abcdeg\"}\n".utf8),
            Data("{\"command\":\"pause\",\"minutes\":0}\n".utf8),
            Data("{\"command\":\"key\"}\n".utf8),
            Data("{\"command\":\"key\",\"key\":\"powerToggle\"}\n".utf8),
            Data("{\"command\":\"key\",\"key\":[\"ok\"]}\n".utf8),
            Data("{\"command\":\"key\",\"key\":\"ok\",\"times\":2}\n".utf8),
            Data("{\"command\":\"pause\",\"minutes\":30}\n".utf8),
            Data("{\"command\":\"pause\",\"minutes\":15.5}\n".utf8),
            Data("{\"command\":\"pause\",\"minutes\":\"15\"}\n".utf8),
            Data("{\"command\":\"pause\",\"minutes\":true}\n".utf8),
            Data("{\"command\":\"resume\",\"minutes\":15}\n".utf8),
            // Item 10: strict JSON refuses any backslash and any trailing comma.
            Data("{\"command\":\"\\u0073tate\"}\n".utf8),
            Data("{\"command\":\"ask\",\"what\":\"YouTube\\/\"}\n".utf8),
            Data("{\"command\":\"state\",}\n".utf8),
            Data("{\"command\":\"state\" , }\n".utf8),
            Data("{\"command\":\"ask\",\"what\":\"YouTube\",}\n".utf8),
            Data("{\"command\":\"pause\",\"minutes\":15,}\n".utf8),
            Data("{\"command\":\"resume\",}\n".utf8),
            Data("{\"command\":\"state\"}\n{\"command\":\"state\"}\n".utf8),
            Data((String(repeating: " ", count: 1020) + "{\"command\":\"state\"}\n").utf8),
            Data("{\"command\":\"state\"}".utf8) // EOF without newline
        ]

        for input in badInputs {
            let reply = try await roundTrip(sock.socketPath, line: input, halfClose: true)
            #expect(reply.isEmpty, "expected empty close for invalid input: \(String(decoding: input.prefix(64), as: UTF8.self))")
        }
        #expect(handled.withLock { $0 } == 0)

        // Exact explicit-null wire encoding check for every response shape.
        let sampleState = SocketResponse.state(WireState(
            reading: WireReading(on: .unreachable, app: nil, age: nil),
            live: false,
            busy: false,
            actions: [],
            pause: nil,
            last: nil
        ))
        let stateLine = try sampleState.encodedLine()
        let stateObj = try #require(JSONSerialization.jsonObject(with: stateLine) as? [String: Any])
        #expect(Set(stateObj.keys) == ["state"])
        let inner = try #require(stateObj["state"] as? [String: Any])
        #expect(Set(inner.keys) == ["actions", "busy", "last", "live", "pause", "reading"])
        #expect(inner["pause"] is NSNull)
        #expect(inner["last"] is NSNull)
        let reading = try #require(inner["reading"] as? [String: Any])
        #expect(Set(reading.keys) == ["age", "app", "on"])
        #expect(reading["app"] is NSNull)
        #expect(reading["age"] is NSNull)

        let sampleResult = SocketResponse.result(WireResult(
            id: "0123456789abcdef0123456789abcdef",
            what: nil,
            outcome: .mayHaveSent,
            pauseEnded: false,
            age: 0
        ))
        let resObj = try #require(JSONSerialization.jsonObject(with: try sampleResult.encodedLine()) as? [String: Any])
        let resInner = try #require(resObj["result"] as? [String: Any])
        #expect(Set(resInner.keys) == ["age", "id", "outcome", "pauseEnded", "what"])
        #expect(resInner["what"] is NSNull)
    }

    @Test func halfSentLineTimesOutAndNeverDelaysOtherCallers() async throws {
        let root = try makeShortTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let status = try makeStatusDir(in: root)
        let clock = SocketTestClock()

        let sock = ControlSocket(
            config: ControlSocketConfig(statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid()),
            schedule: clock.scheduler()
        ) { _ in
            .pause(nil)
        }
        try sock.start()
        defer { sock.stop() }

        // Caller A opens socket and sends half a line (no trailing newline).
        let halfFD = try connectUnix(sock.socketPath)
        defer { Darwin.close(halfFD) }
        #expect(writeAll(halfFD, Data("{\"command\":\"sta".utf8)))
        #expect(await waitUntil { sock.activeConnectionCount == 1 })

        // Caller B succeeds immediately without waiting for Caller A.
        let replyB = try await roundTrip(sock.socketPath, line: Data("{\"command\":\"resume\"}\n".utf8))
        #expect(replyB == Data("{\"pause\":null}\n".utf8))

        // Advancing injected clock to 2 s closes Caller A with no response bytes.
        await clock.advance(by: .seconds(2))
        #expect(await waitUntil { sock.activeConnectionCount == 0 })
        let replyA = await Task.detached { readAllWithTimeout(halfFD, timeoutMs: 500) }.value
        #expect(replyA.isEmpty)
    }

    @Test func socketEnforcesFourConnectionLimitAndHandlesTwentyCallers() async throws {
        let root = try makeShortTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let status = try makeStatusDir(in: root)
        let clock = SocketTestClock()
        let logs = OSAllocatedUnfairLock<[String]>(initialState: [])

        let sock = ControlSocket(
            config: ControlSocketConfig(statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid()),
            schedule: clock.scheduler(),
            log: { word in logs.withLock { $0.append(word) } }
        ) { _ in
            .pause(WirePause(left: 900_000))
        }
        try sock.start()
        defer { sock.stop() }

        // Hold 4 connections open with half-sent lines.
        var heldFDs: [Int32] = []
        defer { for fd in heldFDs { Darwin.close(fd) } }
        for _ in 0..<4 {
            let fd = try connectUnix(sock.socketPath)
            #expect(writeAll(fd, Data("{\"command\":\"sta".utf8)))
            heldFDs.append(fd)
        }
        #expect(await waitUntil { sock.activeConnectionCount == 4 })

        // 5th connection is immediately closed unread while 4 are active.
        let fifthReply = try await roundTrip(sock.socketPath, line: Data("{\"command\":\"state\"}\n".utf8))
        #expect(fifthReply.isEmpty)
        #expect(logs.withLock { $0.contains("controlSocketLimitReached") })

        // Advance injected clock 2 s so the 4 stuck callers are dropped cleanly.
        await clock.advance(by: .seconds(2))
        #expect(await waitUntil { sock.activeConnectionCount == 0 })

        // 20 concurrent callers hit the socket at once: no crash, no hang, no leaked connections.
        let path = sock.socketPath
        let concurrentReplies = await withTaskGroup(of: Data.self) { group in
            for _ in 0..<20 {
                group.addTask {
                    (try? await roundTrip(path, line: Data("{\"command\":\"pause\",\"minutes\":15}\n".utf8))) ?? Data()
                }
            }
            var out: [Data] = []
            for await data in group { out.append(data) }
            return out
        }
        let expected = Data("{\"pause\":{\"left\":900000}}\n".utf8)
        let succeeded = concurrentReplies.filter { $0 == expected }.count
        #expect(succeeded >= 4)
        #expect(concurrentReplies.allSatisfy { $0 == expected || $0.isEmpty })
        #expect(await waitUntil { sock.activeConnectionCount == 0 })

        // 20 sequential callers all succeed cleanly after the burst.
        for _ in 0..<20 {
            let data = try await roundTrip(path, line: Data("{\"command\":\"pause\",\"minutes\":15}\n".utf8))
            #expect(data == expected)
        }
        #expect(await waitUntil { sock.activeConnectionCount == 0 })

        // Client disconnects immediately after sending (no SIGPIPE crash); next caller succeeds.
        let earlyCloseFD = try connectUnix(path)
        _ = writeAll(earlyCloseFD, Data("{\"command\":\"pause\",\"minutes\":15}\n".utf8))
        Darwin.close(earlyCloseFD)
        let afterEarlyClose = try await roundTrip(path, line: Data("{\"command\":\"pause\",\"minutes\":15}\n".utf8))
        #expect(afterEarlyClose == expected)
    }

    @Test func logsEmitFixedEventWordsOnly() async throws {
        let allowedWords: Set<String> = [
            "controlSocketStarted",
            "controlSocketStopped",
            "controlSocketFailed",
            "controlSocketRejectedPeer",
            "controlSocketLimitReached",
            "phoneActionsIgnored",
            "phoneAskIssued",
            "phoneAskRefused",
            "phoneGoStarted",
            "phoneGoSent",
            "phoneGoConfirmed",
            "phoneGoUnconfirmed",
            "phoneGoNotSent",
            "phonePauseSet",
            "phonePauseCleared",
            "phonePauseFailed"
        ]
        let root = try makeShortTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let status = try makeStatusDir(in: root)
        let clock = SocketTestClock()
        let logs = OSAllocatedUnfairLock<[String]>(initialState: [])

        let gate = TurnGate(
            load: { nil }, now: clock.nowClosure(), wallNow: clock.wallClosure(),
            schedule: clock.scheduler(), save: { _ in }
        )
        let phone = PhoneActions(
            gate: gate,
            configuredActions: [.return, .youtube],
            launcherURL: "https://launcher.example.test:8754/",
            jellyfinURL: { _ in "http://10.0.0.10:8753/web/index.html" },
            now: clock.nowClosure(),
            wallNow: clock.wallClosure(),
            schedule: clock.scheduler(),
            sleep: { _ in },
            log: { word in logs.withLock { $0.append(word) } }
        )
        await phone.start()

        let sock = ControlSocket(
            config: ControlSocketConfig(statusDir: status.path, allowedUID: geteuid(), sharedGID: getegid()),
            schedule: clock.scheduler(),
            log: { word in logs.withLock { $0.append(word) } }
        ) { command in
            await phone.handle(command)
        }
        try sock.start()

        _ = try await roundTrip(sock.socketPath, line: Data("{\"command\":\"state\"}\n".utf8))
        _ = try await roundTrip(sock.socketPath, line: Data("{\"command\":\"ask\",\"what\":\"YouTube\"}\n".utf8))
        _ = try await roundTrip(sock.socketPath, line: Data("{\"command\":\"pause\",\"minutes\":15}\n".utf8))
        _ = try await roundTrip(sock.socketPath, line: Data("{\"command\":\"resume\"}\n".utf8))
        sock.stop()
        await phone.shutdown()
        await gate.shutdown()

        let emitted = logs.withLock { $0 }
        #expect(!emitted.isEmpty)
        for entry in emitted {
            #expect(allowedWords.contains(entry), "unexpected non-fixed log entry: \(entry)")
        }
    }

    // Item 2: repeated event words emit at most once per 10 s with skipped count, while phoneGo* always emit.
    @Test func logRateLimiterCapsEachWordAtOncePer10sWithSkippedCountAndAlwaysWritesPhoneGo() async throws {
        let clock = SocketTestClock()
        let lines = OSAllocatedUnfairLock<[String]>(initialState: [])
        let limiter = EventLogLimiter(now: clock.nowClosure(), emit: { line in
            lines.withLock { $0.append(line) }
        })

        // 200 rapid phoneAskRefused within 10 s -> only 1 line written.
        for _ in 0..<200 {
            limiter.log("phoneAskRefused")
        }
        #expect(lines.withLock { $0 } == ["phoneAskRefused"])

        // Other event words have independent buckets.
        for _ in 0..<50 {
            limiter.log("controlSocketRejectedPeer")
        }
        #expect(lines.withLock { $0 } == ["phoneAskRefused", "controlSocketRejectedPeer"])

        // Real send lines (phoneGo*) are ALWAYS written, never suppressed.
        for word in ["phoneGoStarted", "phoneGoSent", "phoneGoConfirmed", "phoneGoNotSent", "phoneGoUnconfirmed", "phoneGoStarted"] {
            limiter.log(word)
        }
        #expect(lines.withLock { $0.filter { $0.hasPrefix("phoneGo") }.count } == 6)

        // At 9.999 s still suppressed; at 10.000 s next line reports exact skipped count.
        await clock.advance(by: .milliseconds(9_999))
        limiter.log("phoneAskRefused")
        #expect(lines.withLock { $0.filter { $0.hasPrefix("phoneAskRefused") }.count } == 1)

        await clock.advance(by: .milliseconds(1))
        limiter.log("phoneAskRefused")
        limiter.log("controlSocketRejectedPeer")
        let emitted = lines.withLock { $0 }
        #expect(emitted.contains("phoneAskRefused skipped=200"))
        #expect(emitted.contains("controlSocketRejectedPeer skipped=49"))

        // After another 10 s with no suppressed calls in between, no skipped suffix.
        await clock.advance(by: .seconds(10))
        limiter.log("phoneAskRefused")
        #expect(lines.withLock { $0.last } == "phoneAskRefused")

        // Real ControlSocket also enforces the 10 s limiter on peer rejections.
        let root = try makeShortTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let status = try makeStatusDir(in: root)
        let sockLogs = OSAllocatedUnfairLock<[String]>(initialState: [])
        let wrongUID = geteuid() == 0 ? uid_t(1) : geteuid() + 1
        let sock = ControlSocket(
            config: ControlSocketConfig(statusDir: status.path, allowedUID: wrongUID, sharedGID: getegid()),
            now: clock.nowClosure(),
            schedule: clock.scheduler(),
            log: { line in sockLogs.withLock { $0.append(line) } }
        ) { _ in .pause(nil) }
        try sock.start()
        defer { sock.stop() }

        for _ in 0..<15 {
            _ = try await roundTrip(sock.socketPath, line: Data("{\"command\":\"state\"}\n".utf8))
        }
        #expect(sockLogs.withLock { $0.filter { $0.hasPrefix("controlSocketRejectedPeer") } } == ["controlSocketRejectedPeer"])
        await clock.advance(by: .seconds(10))
        _ = try await roundTrip(sock.socketPath, line: Data("{\"command\":\"state\"}\n".utf8))
        #expect(sockLogs.withLock { $0.filter { $0.hasPrefix("controlSocketRejectedPeer") } } == [
            "controlSocketRejectedPeer",
            "controlSocketRejectedPeer skipped=14"
        ])
    }
}
