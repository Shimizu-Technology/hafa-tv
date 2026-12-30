import Darwin
import Foundation
import os
import Testing
@testable import HafaTVHome

private final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current: ContinuousClock.Instant

    init(_ start: ContinuousClock.Instant = ContinuousClock.now) {
        self.current = start
    }

    var now: ContinuousClock.Instant {
        lock.withLock { current }
    }

    @discardableResult
    func advance(by duration: Duration) -> ContinuousClock.Instant {
        lock.withLock {
            current = current + duration
            return current
        }
    }
}

private final class EventCollector: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [GameLinkEvent] = []
    private var finished = false
    private var task: Task<Void, Never>?

    init(_ stream: AsyncStream<GameLinkEvent>) {
        task = Task { [weak self] in
            for await event in stream {
                self?.lock.withLock { self?.items.append(event) }
            }
            self?.lock.withLock { self?.finished = true }
        }
    }

    deinit {
        task?.cancel()
    }

    var snapshot: [GameLinkEvent] {
        lock.withLock { items }
    }

    func event(at index: Int, timeout: Duration = .seconds(1)) async -> GameLinkEvent? {
        let deadline = ContinuousClock.now + timeout
        while true {
            let result: (done: Bool, value: GameLinkEvent?) = lock.withLock {
                if index < items.count { return (true, items[index]) }
                if finished { return (true, nil) }
                return (false, nil)
            }
            if result.done { return result.value }
            if ContinuousClock.now >= deadline { return nil }
            try? await Task.sleep(for: .milliseconds(2))
        }
    }

    func waitForEnd(timeout: Duration = .seconds(1)) async -> Bool {
        let deadline = ContinuousClock.now + timeout
        while ContinuousClock.now < deadline {
            if lock.withLock({ finished }) { return true }
            try? await Task.sleep(for: .milliseconds(5))
        }
        return lock.withLock { finished }
    }
}

/// Minimal Unix-socket client standing in for the game server in tests.
private final class FakeGameServer: @unchecked Sendable {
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
        guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else {
            Darwin.close(sock)
            throw GameLinkError.invalidPath
        }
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

    deinit {
        close()
    }

    func close() {
        guard fd >= 0 else { return }
        Darwin.close(fd)
        fd = -1
    }

    var rawFD: Int32 { fd }

    @discardableResult
    func sendRaw(_ data: Data, timeoutMs: Int32 = 500) -> Bool {
        guard fd >= 0 else { return false }
        let deadline = ContinuousClock.now + .milliseconds(Int(timeoutMs))
        var remaining = data
        while !remaining.isEmpty {
            let left = deadline - ContinuousClock.now
            if left <= .zero { return false }
            let ms = Int32(max(1, left.components.seconds * 1000 + left.components.attoseconds / 1_000_000_000_000_000))
            var pfd = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
            let ready = poll(&pfd, 1, ms)
            if ready < 0 {
                if errno == EINTR { continue }
                return false
            }
            if ready == 0 { return false }
            let n = remaining.withUnsafeBytes { raw in
                Darwin.write(fd, raw.baseAddress!, raw.count)
            }
            if n > 0 {
                remaining.removeFirst(n)
            } else if errno == EINTR {
                continue
            } else {
                return false
            }
        }
        return true
    }

    @discardableResult
    func sendLine(_ text: String) -> Bool {
        sendRaw(Data((text + "\n").utf8))
    }

    @discardableResult
    func send(_ type: String, attempt: GameAttemptID) -> Bool {
        sendLine("{\"type\":\"\(type)\",\"attempt\":\"\(attempt.rawValue)\"}")
    }

    /// Reads one raw `\n`-terminated line (including the `\n`) within `timeoutMs`.
    func readRawLine(timeoutMs: Int32 = 500) -> Data? {
        guard fd >= 0 else { return nil }
        let deadline = ContinuousClock.now + .milliseconds(Int(timeoutMs))
        while true {
            if let nl = buffer.firstIndex(of: 0x0a) {
                let line = Data(buffer[buffer.startIndex...nl])
                buffer.removeSubrange(buffer.startIndex...nl)
                return line
            }
            let remaining = deadline - ContinuousClock.now
            if remaining <= .zero { return nil }
            let ms = Int32(max(1, remaining.components.seconds * 1000 + remaining.components.attoseconds / 1_000_000_000_000_000))
            var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let ready = poll(&pfd, 1, ms)
            if ready < 0 {
                if errno == EINTR { continue }
                return nil
            }
            if ready == 0 { return nil }
            var chunk = [UInt8](repeating: 0, count: 512)
            let n = Darwin.read(fd, &chunk, chunk.count)
            if n > 0 {
                buffer.append(contentsOf: chunk.prefix(n))
                continue
            }
            return nil
        }
    }

    /// Returns true once the peer closes the connection (EOF or error) within `timeoutMs`.
    func waitForEOF(timeoutMs: Int32 = 500) -> Bool {
        guard fd >= 0 else { return true }
        let deadline = ContinuousClock.now + .milliseconds(Int(timeoutMs))
        while ContinuousClock.now < deadline {
            var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let ready = poll(&pfd, 1, 50)
            if ready < 0 {
                if errno == EINTR { continue }
                return true
            }
            if ready == 0 { continue }
            var byte: UInt8 = 0
            let n = Darwin.read(fd, &byte, 1)
            if n == 0 { return true }
            if n < 0 {
                if errno == EINTR { continue }
                return true
            }
        }
        return false
    }
}

private struct SocketSandbox {
    let root: URL
    let dir: URL
    let socketPath: String
    let gid: gid_t
    let dirDev: dev_t
    let dirIno: ino_t

    init() throws {
        let fm = FileManager.default
        let baseRaw = fm.temporaryDirectory.path
        let baseReal: String
        if let resolved = realpath(baseRaw, nil) {
            baseReal = String(cString: resolved)
            free(resolved)
        } else {
            baseReal = "/private/tmp"
        }
        let parent = baseReal.utf8.count + 24 < 103 ? baseReal : "/private/tmp"
        let shortID = String(UUID().uuidString.prefix(8)).lowercased()
        let rootURL = URL(fileURLWithPath: parent, isDirectory: true).appendingPathComponent("gl-\(shortID)")
        let dirURL = rootURL.appendingPathComponent("tv")
        try fm.createDirectory(at: dirURL, withIntermediateDirectories: true)
        let currentGID = getegid()
        _ = chown(dirURL.path, geteuid(), currentGID)
        try fm.setAttributes([.posixPermissions: 0o750], ofItemAtPath: dirURL.path)

        var st = stat()
        guard lstat(dirURL.path, &st) == 0 else { throw GameLinkError.systemFailure }
        self.root = rootURL
        self.dir = dirURL
        self.socketPath = dirURL.appendingPathComponent("games.sock").path
        self.gid = st.st_gid
        self.dirDev = st.st_dev
        self.dirIno = st.st_ino
    }

    func config(peerUID: uid_t = geteuid(), ownerUID: uid_t = geteuid(),
                group: gid_t? = nil, directory: String? = nil,
                socketName: String = "games.sock") -> GameLinkConfiguration {
        GameLinkConfiguration(directory: directory ?? dir.path,
                              socketName: socketName,
                              group: group ?? gid,
                              peerUID: peerUID,
                              ownerUID: ownerUID)
    }

    func cleanup() {
        try? FileManager.default.removeItem(at: root)
    }
}

private func unixSocketPath(_ fd: Int32, peer: Bool) -> String? {
    var addr = sockaddr_un()
    var len = socklen_t(MemoryLayout<sockaddr_un>.size)
    let rc = withUnsafeMutablePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
            peer ? Darwin.getpeername(fd, sa, &len) : Darwin.getsockname(fd, sa, &len)
        }
    }
    guard rc == 0, addr.sun_family == sa_family_t(AF_UNIX) else { return nil }
    return withUnsafeBytes(of: &addr.sun_path) { raw in
        guard let base = raw.baseAddress?.assumingMemoryBound(to: CChar.self) else { return nil }
        let maxLen = raw.count
        var count = 0
        while count < maxLen && base[count] != 0 { count += 1 }
        guard count > 0 else { return nil }
        return String(decoding: raw.prefix(count), as: UTF8.self)
    }
}

private func countSandboxFDs(for sandbox: SocketSandbox) -> Int {
    var limit = rlimit()
    let upper: Int32
    if getrlimit(RLIMIT_NOFILE, &limit) == 0 {
        upper = Int32(min(limit.rlim_cur, 4096))
    } else {
        upper = 2048
    }
    var count = 0
    for fd: Int32 in 0..<upper {
        var st = stat()
        guard fstat(fd, &st) == 0 else { continue }
        if st.st_dev == sandbox.dirDev && st.st_ino == sandbox.dirIno {
            count += 1
            continue
        }
        if (st.st_mode & S_IFMT) == S_IFSOCK {
            if unixSocketPath(fd, peer: false) == sandbox.socketPath ||
               unixSocketPath(fd, peer: true) == sandbox.socketPath {
                count += 1
            }
        }
    }
    return count
}

private func fixedAttempt(_ byte: UInt8) -> GameAttemptID {
    let hex = String(format: "%02x", byte)
    return GameAttemptID(String(repeating: hex, count: 16))!
}

// MARK: - Tests

@Test(.timeLimit(.minutes(1))) func messagesByteForByteAndInjectedClock() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let clock = TestClock()
    let expectedID = GameAttemptID("0123456789abcdef0123456789abcdef")!
    let link = GameLink(sandbox.config(), now: { clock.now }, makeAttemptID: { expectedID })
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    #expect(!link.isReady)
    #expect(link.open(tv: "192.0.2.10") == nil)

    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    #expect(await collector.event(at: 0) == .ready)
    #expect(link.isReady)

    // Invalid TV addresses never open an attempt or write to the socket.
    for badTV in ["", "0.0.0.0", "255.255.255.255", "192.0.02.10", "192.0.2.256",
                  "192.0.2.10:8757", "tv.local", "::1", "192.0.2.10\"}\n"] {
        #expect(link.open(tv: badTV) == nil)
    }
    #expect(link.activeAttempt == nil)

    // 1. open
    let attempt = try #require(link.open(tv: "192.0.2.10"))
    #expect(attempt == expectedID)
    #expect(link.activeAttempt == expectedID)
    let openLine = try #require(server.readRawLine())
    #expect(openLine == Data("{\"type\":\"open\",\"attempt\":\"0123456789abcdef0123456789abcdef\",\"tv\":\"192.0.2.10\"}\n".utf8))

    // 2. armed
    #expect(server.sendLine("{\"type\":\"armed\",\"attempt\":\"0123456789abcdef0123456789abcdef\"}"))
    #expect(await collector.event(at: 1) == .armed(expectedID))

    // 3. shown (first, before matched)
    let t1 = clock.advance(by: .seconds(2))
    #expect(server.sendLine("{\"type\":\"shown\",\"attempt\":\"0123456789abcdef0123456789abcdef\"}"))
    #expect(await collector.event(at: 2) == .shown(expectedID, at: t1))
    #expect(link.lastShown(for: expectedID) == t1)

    // 4. matched
    #expect(link.matched(expectedID))
    let matchedLine = try #require(server.readRawLine())
    #expect(matchedLine == Data("{\"type\":\"matched\",\"attempt\":\"0123456789abcdef0123456789abcdef\"}\n".utf8))

    // Subsequent shown heartbeat updates injected clock timestamp.
    let t2 = clock.advance(by: .seconds(5))
    #expect(server.sendLine("{\"attempt\":\"0123456789abcdef0123456789abcdef\",\"type\":\"shown\"}"))
    #expect(await collector.event(at: 3) == .shown(expectedID, at: t2))
    #expect(link.lastShown(for: expectedID) == t2)

    // 5. finish
    let tFinish = clock.advance(by: .seconds(3))
    #expect(server.sendLine("{\"type\":\"finish\",\"attempt\":\"0123456789abcdef0123456789abcdef\"}"))
    #expect(await collector.event(at: 4) == .finish(expectedID, at: tFinish))

    // Shown continues arriving after finish so daemon can verify freshness before leaving the game screen.
    let t3 = clock.advance(by: .milliseconds(500))
    #expect(server.sendLine("{\"type\":\"shown\",\"attempt\":\"0123456789abcdef0123456789abcdef\"}"))
    #expect(await collector.event(at: 5) == .shown(expectedID, at: t3))
    #expect(t3 - tFinish >= .milliseconds(300))
    #expect(link.lastShown(for: expectedID) == t3)

    // 6. gone
    #expect(link.gone(expectedID))
    let goneLine = try #require(server.readRawLine())
    #expect(goneLine == Data("{\"type\":\"gone\",\"attempt\":\"0123456789abcdef0123456789abcdef\"}\n".utf8))
    #expect(link.activeAttempt == nil)
    #expect(link.lastShown(for: expectedID) == nil)
}

@Test(.timeLimit(.minutes(2))) func directoryChecksLeftoverCleanupUmaskAndPermissions() throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let fm = FileManager.default

    // Rejects wrong folder mode.
    for badMode in [0o755, 0o770, 0o700, 0o777] {
        try fm.setAttributes([.posixPermissions: badMode], ofItemAtPath: sandbox.dir.path)
        let link = GameLink(sandbox.config())
        #expect(throws: GameLinkError.unsafeDirectory) { _ = try link.start() }
    }
    try fm.setAttributes([.posixPermissions: 0o750], ofItemAtPath: sandbox.dir.path)

    // Rejects wrong owner or group.
    #expect(throws: GameLinkError.unsafeDirectory) {
        _ = try GameLink(sandbox.config(ownerUID: geteuid() &+ 1)).start()
    }
    #expect(throws: GameLinkError.unsafeDirectory) {
        _ = try GameLink(sandbox.config(group: sandbox.gid &+ 1)).start()
    }

    // Rejects symlinked folder and bad paths.
    let symlinkDir = sandbox.root.appendingPathComponent("link-tv")
    try fm.createSymbolicLink(atPath: symlinkDir.path, withDestinationPath: sandbox.dir.path)
    #expect(throws: GameLinkError.unsafeDirectory) {
        _ = try GameLink(sandbox.config(directory: symlinkDir.path)).start()
    }
    for badPath in ["relative/path", sandbox.dir.path + "/", sandbox.dir.path + "/../tv", "/nonexistent/gl-dir"] {
        #expect(throws: (any Error).self) {
            _ = try GameLink(sandbox.config(directory: badPath)).start()
        }
    }
    // Rejects socket path exceeding sockaddr_un sun_path capacity.
    let tooLongName = String(repeating: "a", count: 104)
    #expect(throws: GameLinkError.invalidPath) {
        _ = try GameLink(sandbox.config(socketName: tooLongName)).start()
    }

    // Rejects leftover regular file without removing it.
    try Data("keep".utf8).write(to: URL(fileURLWithPath: sandbox.socketPath))
    #expect(throws: GameLinkError.unsafeSocket) {
        _ = try GameLink(sandbox.config()).start()
    }
    #expect(fm.fileExists(atPath: sandbox.socketPath))
    try fm.removeItem(atPath: sandbox.socketPath)

    // Rejects leftover symlink without removing symlink or target.
    let targetFile = sandbox.root.appendingPathComponent("target.txt")
    try Data("keep".utf8).write(to: targetFile)
    try fm.createSymbolicLink(atPath: sandbox.socketPath, withDestinationPath: targetFile.path)
    #expect(throws: GameLinkError.unsafeSocket) {
        _ = try GameLink(sandbox.config()).start()
    }
    #expect(fm.fileExists(atPath: targetFile.path))
    var symInfo = stat()
    #expect(lstat(sandbox.socketPath, &symInfo) == 0 && (symInfo.st_mode & S_IFMT) == S_IFLNK)
    try fm.removeItem(atPath: sandbox.socketPath)

    // Rejects leftover FIFO without removing it.
    #expect(mkfifo(sandbox.socketPath, 0o600) == 0)
    #expect(throws: GameLinkError.unsafeSocket) {
        _ = try GameLink(sandbox.config()).start()
    }
    var fifoInfo = stat()
    #expect(lstat(sandbox.socketPath, &fifoInfo) == 0 && (fifoInfo.st_mode & S_IFMT) == S_IFIFO)
    try fm.removeItem(atPath: sandbox.socketPath)

    // Rejects leftover directory without removing it.
    try fm.createDirectory(atPath: sandbox.socketPath, withIntermediateDirectories: false)
    #expect(throws: GameLinkError.unsafeSocket) {
        _ = try GameLink(sandbox.config()).start()
    }
    var dirInfo = stat()
    #expect(lstat(sandbox.socketPath, &dirInfo) == 0 && (dirInfo.st_mode & S_IFMT) == S_IFDIR)
    try fm.removeItem(atPath: sandbox.socketPath)

    // Foreign-owned socket check refuses removing another user's socket.
    var foreignSock = stat()
    foreignSock.st_mode = mode_t(S_IFSOCK | 0o660)
    foreignSock.st_uid = geteuid() &+ 1
    #expect(!GameLink.canRemoveLeftover(foreignSock, owner: geteuid()))

    // Removes a leftover socket owned by the same user, binds under umask 077, sets group and 0660.
    let staleFD = socket(AF_UNIX, SOCK_STREAM, 0)
    #expect(staleFD >= 0)
    var staleAddr = sockaddr_un()
    staleAddr.sun_family = sa_family_t(AF_UNIX)
    staleAddr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    withUnsafeMutableBytes(of: &staleAddr.sun_path) { raw in
        raw.initializeMemory(as: UInt8.self, repeating: 0)
        for (i, b) in sandbox.socketPath.utf8.enumerated() { raw[i] = b }
    }
    let staleBound = withUnsafePointer(to: &staleAddr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
            Darwin.bind(staleFD, sa, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    #expect(staleBound == 0)
    Darwin.close(staleFD)

    let previousUmask = umask(0o000)
    defer { _ = umask(previousUmask) }

    let link = GameLink(sandbox.config())
    _ = try link.start()
    defer { link.stop() }
    let boundMode = try #require(link.boundMode)
    #expect((boundMode & 0o077) == 0)

    var sockStat = stat()
    #expect(lstat(sandbox.socketPath, &sockStat) == 0)
    #expect((sockStat.st_mode & S_IFMT) == S_IFSOCK)
    #expect(sockStat.st_uid == geteuid())
    #expect(sockStat.st_gid == sandbox.gid)
    #expect((sockStat.st_mode & 0o7777) == 0o660)

    // Starting a second time fails cleanly.
    #expect(throws: GameLinkError.alreadyStarted) { _ = try link.start() }

    link.stop()
    #expect(lstat(sandbox.socketPath, &sockStat) != 0 && errno == ENOENT)
}

private final class AttemptSequence: @unchecked Sendable {
    private let lock = NSLock()
    private var nextValue: UInt8 = 1

    func next() -> GameAttemptID {
        let value: UInt8 = lock.withLock {
            let current = nextValue
            nextValue = nextValue == 255 ? 1 : nextValue + 1
            return current
        }
        return fixedAttempt(value)
    }
}

@Test(.timeLimit(.minutes(1))) func everyBadFrameClosesTheSocketAndEndsActiveAttempt() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let sequence = AttemptSequence()
    let link = GameLink(sandbox.config(), makeAttemptID: { sequence.next() })
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    // Boundary check: a 256-byte line including '\n' (255 payload + '\n') is accepted,
    // while a 257-byte line including '\n' (256 payload + '\n') is rejected.
    do {
        let server = try FakeGameServer(socketPath: sandbox.socketPath)
        #expect(await collector.event(at: 0) == .ready)
        let attempt = try #require(link.open(tv: "192.0.2.10"))
        _ = server.readRawLine()
        let base = "{\"type\":\"armed\",\"attempt\":\"\(attempt.rawValue)\""
        let exact255 = base + String(repeating: " ", count: 255 - base.utf8.count - 1) + "}"
        #expect(exact255.utf8.count == 255)
        #expect(server.sendLine(exact255))
        #expect(await collector.event(at: 1) == .armed(attempt))
        server.close()
        #expect(await collector.event(at: 2) == .ended(attempt))
        #expect(await collector.event(at: 3) == .down)
    }

    let makeBadFrames: (String) -> [Data] = { hex in
        let base = "{\"type\":\"armed\",\"attempt\":\"\(hex)\""
        let exact256Payload = base + String(repeating: " ", count: 256 - base.utf8.count - 1) + "}"
        let prefix31 = String(hex.prefix(31))
        return [
            Data("\n".utf8),
            Data("not-json\n".utf8),
            Data("{\"type\":\"armed\"\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(hex)\"}{}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(hex)\",}\n".utf8),
            Data("[]\n".utf8),
            Data("{}\n".utf8),
            Data("\"armed\"\n".utf8),
            Data("42\n".utf8),
            Data("null\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(hex)\",\"extra\":\"1\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(hex)\",\"tv\":\"192.0.2.10\"}\n".utf8),
            Data("{\"type\":\"armed\"}\n".utf8),
            Data("{\"attempt\":\"\(hex)\"}\n".utf8),
            Data("{\"type\":\"armed\",\"type\":\"shown\",\"attempt\":\"\(hex)\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(hex)\",\"attempt\":\"\(hex)\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":123}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":null}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":true}\n".utf8),
            Data("{\"type\":\"ping\",\"attempt\":\"\(hex)\"}\n".utf8),
            Data("{\"type\":\"open\",\"attempt\":\"\(hex)\"}\n".utf8),
            Data("{\"type\":\"matched\",\"attempt\":\"\(hex)\"}\n".utf8),
            Data("{\"type\":\"gone\",\"attempt\":\"\(hex)\"}\n".utf8),
            Data("{\"type\":\"ARMED\",\"attempt\":\"\(hex)\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(prefix31)\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(hex)0\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(prefix31)A\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(prefix31)g\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(prefix31)\\u0031\"}\n".utf8),
            Data("{\"type\":\"armed\",\"attempt\":\"\(hex)\"}\r\n".utf8),
            Data("{\t\"type\":\"armed\",\"attempt\":\"\(hex)\"}\n".utf8),
            Data([0x7b, 0x00, 0x7d, 0x0a]),
            Data("{\"type\":\"armed\",\"attempt\":\"\(hex)\"}é\n".utf8),
            Data((exact256Payload + "\n").utf8),
            // Unterminated oversized buffer (256 bytes with no newline) closes immediately.
            Data(repeating: 0x20, count: GameLink.lineLimit)
        ]
    }

    var eventIndex = 4
    let caseCount = makeBadFrames(fixedAttempt(1).rawValue).count
    for caseIndex in 0..<caseCount {
        let server = try FakeGameServer(socketPath: sandbox.socketPath)
        #expect(await collector.event(at: eventIndex) == .ready)
        eventIndex += 1

        let attempt = try #require(link.open(tv: "192.0.2.10"))
        _ = server.readRawLine()

        let frame = makeBadFrames(attempt.rawValue)[caseIndex]
        _ = server.sendRaw(frame)
        try #require(server.waitForEOF(timeoutMs: 500), "Bad frame #\(caseIndex) did not close the socket")
        try #require(await collector.event(at: eventIndex, timeout: .milliseconds(500)) == .ended(attempt))
        eventIndex += 1
        try #require(await collector.event(at: eventIndex, timeout: .milliseconds(500)) == .down)
        eventIndex += 1
        #expect(link.activeAttempt == nil)
        #expect(!link.isReady)
        server.close()
    }
}

@Test(.timeLimit(.minutes(1))) func rejectsAnotherUserID() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let wrongPeerUID = geteuid() &+ 1
    let link = GameLink(sandbox.config(peerUID: wrongPeerUID))
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let intruder = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { intruder.close() }
    _ = intruder.sendLine("{\"type\":\"armed\",\"attempt\":\"0123456789abcdef0123456789abcdef\"}")

    #expect(intruder.waitForEOF())
    #expect(!link.isReady)
    try await Task.sleep(for: .milliseconds(30))
    #expect(collector.snapshot.isEmpty)
}

@Test(.timeLimit(.minutes(1))) func rejectsSecondConnectionWithoutDisturbingFirst() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let clock = TestClock()
    let link = GameLink(sandbox.config(), now: { clock.now })
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let first = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { first.close() }
    #expect(await collector.event(at: 0) == .ready)

    let attempt = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(first.readRawLine())
    #expect(first.send("armed", attempt: attempt))
    #expect(await collector.event(at: 1) == .armed(attempt))

    // Second connection arrives while first is live and must be closed unread.
    let second = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { second.close() }
    _ = second.sendLine("not-even-json")
    #expect(second.waitForEOF())

    // First connection and its active attempt stay completely intact.
    #expect(link.isReady)
    #expect(link.activeAttempt == attempt)
    let shownAt = clock.advance(by: .seconds(1))
    #expect(first.send("shown", attempt: attempt))
    #expect(await collector.event(at: 2) == .shown(attempt, at: shownAt))
    #expect(link.matched(attempt))
    _ = try #require(first.readRawLine())
    #expect(link.gone(attempt))
    _ = try #require(first.readRawLine())
}

@Test(.timeLimit(.minutes(1))) func handlesHalfSentLineReassemblyAndTruncationAtEOF() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let link = GameLink(sandbox.config())
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    #expect(await collector.event(at: 0) == .ready)

    let attempt = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(server.readRawLine())

    // Send armed in two halves with a pause between them.
    let fullArmed = "{\"type\":\"armed\",\"attempt\":\"\(attempt.rawValue)\"}\n"
    let splitIndex = fullArmed.index(fullArmed.startIndex, offsetBy: 20)
    #expect(server.sendRaw(Data(fullArmed[..<splitIndex].utf8)))
    try await Task.sleep(for: .milliseconds(30))
    #expect(collector.snapshot.count == 1) // still waiting for '\n'

    #expect(server.sendRaw(Data(fullArmed[splitIndex...].utf8)))
    #expect(await collector.event(at: 1) == .armed(attempt))

    // Send half of a shown line and close the socket without '\n': must never deliver shown.
    let partialShown = "{\"type\":\"shown\",\"attempt\":\"\(attempt.rawValue)\""
    #expect(server.sendRaw(Data(partialShown.utf8)))
    server.close()

    #expect(await collector.event(at: 2) == .ended(attempt))
    #expect(await collector.event(at: 3) == .down)
    #expect(link.activeAttempt == nil)
    #expect(link.lastShown(for: attempt) == nil)
}

@Test(.timeLimit(.minutes(1))) func reconnectInMiddleOfAttemptEndsOldAttemptAndStartsClean() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let clock = TestClock()
    let link = GameLink(sandbox.config(), now: { clock.now })
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let first = try FakeGameServer(socketPath: sandbox.socketPath)
    #expect(await collector.event(at: 0) == .ready)

    let attempt1 = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(first.readRawLine())
    #expect(first.send("armed", attempt: attempt1))
    #expect(await collector.event(at: 1) == .armed(attempt1))
    let t1 = clock.advance(by: .seconds(1))
    #expect(first.send("shown", attempt: attempt1))
    #expect(await collector.event(at: 2) == .shown(attempt1, at: t1))
    #expect(link.matched(attempt1))
    _ = try #require(first.readRawLine())

    // Drop the connection mid-game and immediately reconnect.
    first.close()
    let second = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { second.close() }

    #expect(await collector.event(at: 3) == .ended(attempt1))
    #expect(await collector.event(at: 4) == .down)
    #expect(await collector.event(at: 5) == .ready)
    #expect(link.activeAttempt == nil)
    #expect(!link.matched(attempt1))
    #expect(!link.gone(attempt1))

    // Messages for the old attempt on the reconnected socket are ignored and do not close it.
    #expect(second.send("shown", attempt: attempt1))
    #expect(second.send("finish", attempt: attempt1))

    let attempt2 = try #require(link.open(tv: "192.0.2.11"))
    #expect(attempt2 != attempt1)
    let open2 = try #require(second.readRawLine())
    #expect(open2 == Data("{\"type\":\"open\",\"attempt\":\"\(attempt2.rawValue)\",\"tv\":\"192.0.2.11\"}\n".utf8))
    #expect(second.send("armed", attempt: attempt2))
    #expect(await collector.event(at: 6) == .armed(attempt2))
}

@Test(.timeLimit(.minutes(1))) func openReplacesOlderAttemptAndIgnoresLateUnknownAndRepeatedMessages() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let clock = TestClock()
    let link = GameLink(sandbox.config(), now: { clock.now })
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    #expect(await collector.event(at: 0) == .ready)

    let unknown = fixedAttempt(0xff)
    // Messages when no attempt is open are ignored without closing the socket.
    #expect(server.send("armed", attempt: unknown))
    #expect(server.send("shown", attempt: unknown))
    #expect(server.send("finish", attempt: unknown))

    // Open attempt 1, move to armed, then replace with attempt 2.
    let attempt1 = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(server.readRawLine())
    #expect(server.send("armed", attempt: attempt1))
    #expect(await collector.event(at: 1) == .armed(attempt1))

    let attempt2 = try #require(link.open(tv: "192.0.2.10"))
    #expect(attempt2 != attempt1)
    let open2Line = try #require(server.readRawLine())
    #expect(open2Line == Data("{\"type\":\"open\",\"attempt\":\"\(attempt2.rawValue)\",\"tv\":\"192.0.2.10\"}\n".utf8))
    #expect(link.activeAttempt == attempt2)
    #expect(!link.matched(attempt1))
    #expect(!link.gone(attempt1))

    // Late messages for replaced attempt 1 and unknown attempt are ignored; socket stays open.
    #expect(server.send("shown", attempt: attempt1))
    #expect(server.send("finish", attempt: attempt1))
    #expect(server.send("armed", attempt: unknown))

    // Out-of-phase messages before armed/matched are ignored.
    #expect(server.send("shown", attempt: attempt2))
    #expect(server.send("finish", attempt: attempt2))
    #expect(!link.matched(attempt2))

    // Armed once; duplicate armed is ignored.
    #expect(server.send("armed", attempt: attempt2))
    #expect(await collector.event(at: 2) == .armed(attempt2))
    #expect(server.send("armed", attempt: attempt2))
    #expect(server.send("finish", attempt: attempt2))
    #expect(!link.matched(attempt2)) // still waiting for first shown

    // Shown -> matched once; duplicate matched returns false and sends nothing.
    let t1 = clock.advance(by: .seconds(1))
    #expect(server.send("shown", attempt: attempt2))
    #expect(await collector.event(at: 3) == .shown(attempt2, at: t1))
    #expect(link.matched(attempt2))
    _ = try #require(server.readRawLine())
    #expect(!link.matched(attempt2))

    // Repeated armed after matched is ignored; finish delivered once with arrival time; repeated finish is ignored.
    let finishAt = clock.advance(by: .seconds(2))
    #expect(server.send("armed", attempt: attempt2))
    #expect(server.send("finish", attempt: attempt2))
    #expect(await collector.event(at: 4) == .finish(attempt2, at: finishAt))
    #expect(server.send("finish", attempt: attempt2))

    // Gone closes attempt 2; repeated gone returns false; late messages after gone are ignored.
    #expect(link.gone(attempt2))
    let goneLine = try #require(server.readRawLine())
    #expect(goneLine == Data("{\"type\":\"gone\",\"attempt\":\"\(attempt2.rawValue)\"}\n".utf8))
    #expect(!link.gone(attempt2))
    #expect(server.send("armed", attempt: attempt2))
    #expect(server.send("shown", attempt: attempt2))
    #expect(server.send("finish", attempt: attempt2))

    // Socket is still open and healthy for a third attempt.
    let attempt3 = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(server.readRawLine())
    #expect(server.send("armed", attempt: attempt3))
    #expect(await collector.event(at: 5) == .armed(attempt3))
}

@Test(.timeLimit(.minutes(1))) func ownerStoppingAtEachStep() async throws {
    enum Step: CaseIterable { case opening, armed, shown, matched, finishing }

    // 1. Owner calls gone(attempt) at each step on a live link.
    do {
        let sandbox = try SocketSandbox()
        defer { sandbox.cleanup() }
        let clock = TestClock()
        let link = GameLink(sandbox.config(), now: { clock.now })
        let collector = EventCollector(try link.start())
        defer { link.stop() }

        let server = try FakeGameServer(socketPath: sandbox.socketPath)
        defer { server.close() }
        var eventIndex = 0
        #expect(await collector.event(at: eventIndex) == .ready)
        eventIndex += 1

        for step in Step.allCases {
            let attempt = try #require(link.open(tv: "192.0.2.10"))
            _ = try #require(server.readRawLine())

            if step != .opening {
                #expect(server.send("armed", attempt: attempt))
                #expect(await collector.event(at: eventIndex) == .armed(attempt))
                eventIndex += 1
            }
            if step == .shown || step == .matched || step == .finishing {
                let ts = clock.advance(by: .seconds(1))
                #expect(server.send("shown", attempt: attempt))
                #expect(await collector.event(at: eventIndex) == .shown(attempt, at: ts))
                eventIndex += 1
            }
            if step == .matched || step == .finishing {
                #expect(link.matched(attempt))
                _ = try #require(server.readRawLine())
            }
            if step == .finishing {
                let finishAt = clock.advance(by: .seconds(1))
                #expect(server.send("finish", attempt: attempt))
                #expect(await collector.event(at: eventIndex) == .finish(attempt, at: finishAt))
                eventIndex += 1
            }

            #expect(link.gone(attempt))
            let goneLine = try #require(server.readRawLine())
            #expect(goneLine == Data("{\"type\":\"gone\",\"attempt\":\"\(attempt.rawValue)\"}\n".utf8))
            #expect(link.activeAttempt == nil)
            // Late messages after gone at any step are ignored.
            #expect(server.send("armed", attempt: attempt))
            #expect(server.send("shown", attempt: attempt))
            #expect(server.send("finish", attempt: attempt))
        }
    }

    // 2. Owner calls stop() at each step, shutting down cleanly and removing the socket.
    for step in Step.allCases {
        let sandbox = try SocketSandbox()
        defer { sandbox.cleanup() }
        let clock = TestClock()
        let link = GameLink(sandbox.config(), now: { clock.now })
        let collector = EventCollector(try link.start())
        defer { link.stop() }

        let server = try FakeGameServer(socketPath: sandbox.socketPath)
        defer { server.close() }
        var eventIndex = 0
        #expect(await collector.event(at: eventIndex) == .ready)
        eventIndex += 1

        let attempt = try #require(link.open(tv: "192.0.2.10"))
        _ = try #require(server.readRawLine())

        if step != .opening {
            #expect(server.send("armed", attempt: attempt))
            #expect(await collector.event(at: eventIndex) == .armed(attempt))
            eventIndex += 1
        }
        if step == .shown || step == .matched || step == .finishing {
            let ts = clock.advance(by: .seconds(1))
            #expect(server.send("shown", attempt: attempt))
            #expect(await collector.event(at: eventIndex) == .shown(attempt, at: ts))
            eventIndex += 1
        }
        if step == .matched || step == .finishing {
            #expect(link.matched(attempt))
            _ = try #require(server.readRawLine())
        }
        if step == .finishing {
            let finishAt = clock.advance(by: .seconds(1))
            #expect(server.send("finish", attempt: attempt))
            #expect(await collector.event(at: eventIndex) == .finish(attempt, at: finishAt))
            eventIndex += 1
        }

        link.stop()
        link.stop() // idempotent
        #expect(server.waitForEOF())
        #expect(await collector.event(at: eventIndex) == .ended(attempt))
        #expect(await collector.event(at: eventIndex + 1) == .down)
        #expect(await collector.waitForEnd())
        #expect(!link.isReady)
        #expect(link.open(tv: "192.0.2.10") == nil)
        var st = stat()
        #expect(lstat(sandbox.socketPath, &st) != 0 && errno == ENOENT)
    }
}

@Test(.timeLimit(.minutes(1))) func stuckGameServerNeverBlocksCaller() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let link = GameLink(sandbox.config())
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let stuck = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { stuck.close() }
    #expect(await collector.event(at: 0) == .ready)

    // Send a half-line and never read from the socket.
    #expect(stuck.sendRaw(Data("{\"type\":\"ar".utf8)))

    let start = ContinuousClock.now
    var dropped = false
    for _ in 0..<400 {
        let callStart = ContinuousClock.now
        let id = link.open(tv: "192.0.2.10")
        #expect(ContinuousClock.now - callStart < .milliseconds(500))
        if id == nil {
            dropped = true
            break
        }
    }
    #expect(ContinuousClock.now - start < .seconds(2))
    try #require(dropped, "Stuck game server was not dropped when write buffer filled")

    // Stuck connection is dropped cleanly and a healthy server can reconnect right away.
    try #require(stuck.waitForEOF(timeoutMs: 500))
    #expect(await collector.event(at: 2, timeout: .milliseconds(500)) == .down)
    let healthy = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { healthy.close() }
    #expect(await collector.event(at: 3) == .ready)
    // Coalesced lines in one write are both delivered in order.
    let nextAttempt = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(healthy.readRawLine())
    let combined = "{\"type\":\"armed\",\"attempt\":\"\(nextAttempt.rawValue)\"}\n" +
                   "{\"type\":\"shown\",\"attempt\":\"\(nextAttempt.rawValue)\"}\n"
    #expect(healthy.sendRaw(Data(combined.utf8)))
    #expect(await collector.event(at: 4) == .armed(nextAttempt))
    if case .shown(let shownID, at: _) = await collector.event(at: 5) {
        #expect(shownID == nextAttempt)
    } else {
        Issue.record("Expected coalesced shown event")
    }

    // Stopping while a peer holds an unfinished half-line returns promptly without blocking.
    #expect(healthy.sendRaw(Data("{\"type\":\"fi".utf8)))
    let stopStart = ContinuousClock.now
    link.stop()
    #expect(ContinuousClock.now - stopStart < .seconds(1))
}

@Test(.timeLimit(.minutes(1))) func hundredAttemptsInARowLeakNoDescriptors() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    #expect(countSandboxFDs(for: sandbox) == 0)

    let clock = TestClock()
    let link = GameLink(sandbox.config(), now: { clock.now })
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    var server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    var eventIndex = 0
    #expect(await collector.event(at: eventIndex) == .ready)
    eventIndex += 1

    let midRunStartFDs = countSandboxFDs(for: sandbox)
    #expect(midRunStartFDs == 4) // dirFD, listenFD, accepted clientFD, FakeGameServer fd
    for i in 0..<100 {
        // Reconnect every 25 attempts to exercise accept/close descriptor turnover too.
        if i > 0 && i % 25 == 0 {
            server.close()
            #expect(await collector.event(at: eventIndex) == .down)
            eventIndex += 1
            server = try FakeGameServer(socketPath: sandbox.socketPath)
            #expect(await collector.event(at: eventIndex) == .ready)
            eventIndex += 1
        }

        let attempt = try #require(link.open(tv: "192.0.2.10"))
        let openLine = try #require(server.readRawLine())
        #expect(openLine == Data("{\"type\":\"open\",\"attempt\":\"\(attempt.rawValue)\",\"tv\":\"192.0.2.10\"}\n".utf8))

        #expect(server.send("armed", attempt: attempt))
        #expect(await collector.event(at: eventIndex) == .armed(attempt))
        eventIndex += 1

        let shownAt = clock.advance(by: .milliseconds(500))
        #expect(server.send("shown", attempt: attempt))
        #expect(await collector.event(at: eventIndex) == .shown(attempt, at: shownAt))
        eventIndex += 1

        #expect(link.matched(attempt))
        let matchedLine = try #require(server.readRawLine())
        #expect(matchedLine == Data("{\"type\":\"matched\",\"attempt\":\"\(attempt.rawValue)\"}\n".utf8))

        let finishAt = clock.advance(by: .milliseconds(500))
        #expect(server.send("finish", attempt: attempt))
        #expect(await collector.event(at: eventIndex) == .finish(attempt, at: finishAt))
        eventIndex += 1

        #expect(link.gone(attempt))
        let goneLine = try #require(server.readRawLine())
        #expect(goneLine == Data("{\"type\":\"gone\",\"attempt\":\"\(attempt.rawValue)\"}\n".utf8))
    }

    let midRunEndFDs = countSandboxFDs(for: sandbox)
    #expect(midRunEndFDs == midRunStartFDs)

    server.close()
    #expect(await collector.event(at: eventIndex) == .down)
    link.stop()
    #expect(await collector.waitForEnd())

    #expect(countSandboxFDs(for: sandbox) == 0)
}

@Test(.timeLimit(.minutes(1))) func stoppingClosesTheEventLoopDescriptor() throws {
    // A closed number is used again, so 200 leaked ones would all be different.
    var numbers = Set<Int32>()
    for _ in 0..<200 {
        let sandbox = try SocketSandbox()
        defer { sandbox.cleanup() }
        let link = GameLink(sandbox.config())
        _ = try link.start()
        numbers.insert(try #require(link.kqueueDescriptor))
        link.stop()
    }
    #expect(numbers.count < 150)
}

@Test(.timeLimit(.minutes(1))) func everyWaitingReaderEndsOnStop() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let link = GameLink(sandbox.config())
    let events = try link.start()
    defer { link.stop() }
    let readers = (0..<3).map { _ in
        Task {
            var seen: [GameLinkEvent] = []
            for await event in events { seen.append(event) }
            return seen
        }
    }
    try await Task.sleep(for: .milliseconds(100))
    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    try await Task.sleep(for: .milliseconds(100))
    link.stop()
    var seen: [GameLinkEvent] = []
    for reader in readers { seen += await reader.value }
    #expect(seen.count == 2)
    #expect(seen.contains(.ready) && seen.contains(.down))
}

@Test(.timeLimit(.minutes(1))) func lateShownOfOlderAttemptIgnoredAfterNewAttemptArmed() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let clock = TestClock()
    let link = GameLink(sandbox.config(), now: { clock.now })
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    #expect(await collector.event(at: 0) == .ready)

    let attempt1 = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(server.readRawLine())
    #expect(server.send("armed", attempt: attempt1))
    #expect(await collector.event(at: 1) == .armed(attempt1))

    // Replace attempt1 with attempt2 and arm attempt2.
    let attempt2 = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(server.readRawLine())
    #expect(server.send("armed", attempt: attempt2))
    #expect(await collector.event(at: 2) == .armed(attempt2))

    // Late shown for the older attempt1 (while attempt2 is armed) must be ignored.
    _ = clock.advance(by: .seconds(1))
    #expect(server.send("shown", attempt: attempt1))
    #expect(server.send("shown", attempt: fixedAttempt(0xee)))
    try await Task.sleep(for: .milliseconds(30))
    #expect(link.lastShown(for: attempt1) == nil)
    #expect(link.lastShown(for: attempt2) == nil)
    #expect(!link.matched(attempt2))
    #expect(collector.snapshot.count == 3)

    // Genuine shown for attempt2 arrives next and transitions it to shown.
    let t2 = clock.advance(by: .seconds(1))
    #expect(server.send("shown", attempt: attempt2))
    #expect(await collector.event(at: 3) == .shown(attempt2, at: t2))
    #expect(link.lastShown(for: attempt2) == t2)
    #expect(link.matched(attempt2))
    _ = try #require(server.readRawLine())

    // Late shown for attempt1 after attempt2 is matched is also ignored.
    _ = clock.advance(by: .seconds(1))
    #expect(server.send("shown", attempt: attempt1))
    let finishAt = clock.advance(by: .seconds(1))
    #expect(server.send("finish", attempt: attempt2))
    #expect(await collector.event(at: 4) == .finish(attempt2, at: finishAt))
    #expect(link.lastShown(for: attempt2) == t2)
}

@Test(.timeLimit(.minutes(2))) func rejectsDirectoryWithExtendedACL() throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }

    let addACL = Process()
    addACL.executableURL = URL(fileURLWithPath: "/bin/chmod")
    addACL.arguments = ["+a", "everyone allow list", sandbox.dir.path]
    try addACL.run()
    addACL.waitUntilExit()
    try #require(addACL.terminationStatus == 0)

    // Mode bits stay 0o750 so only the extended ACL differentiates the folder.
    var st = stat()
    #expect(lstat(sandbox.dir.path, &st) == 0)
    #expect((st.st_mode & 0o7777) == 0o750)

    #expect(throws: GameLinkError.unsafeDirectory) {
        _ = try GameLink(sandbox.config()).start()
    }

    let removeACL = Process()
    removeACL.executableURL = URL(fileURLWithPath: "/bin/chmod")
    removeACL.arguments = ["-N", sandbox.dir.path]
    try removeACL.run()
    removeACL.waitUntilExit()
    try #require(removeACL.terminationStatus == 0)

    let link = GameLink(sandbox.config())
    _ = try link.start()
    link.stop()
}

@Test(.timeLimit(.minutes(1))) func acceptedSocketDisablesSigPipeAndHandlesClosedPeerWrite() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let link = GameLink(sandbox.config())
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    #expect(await collector.event(at: 0) == .ready)
    #expect(link.clientNoSigPipe == true)

    // Close the peer and write immediately so write() may hit EPIPE without raising SIGPIPE.
    server.close()
    if let attempt = link.open(tv: "192.0.2.10") {
        #expect(await collector.event(at: 1) == .ended(attempt))
        #expect(await collector.event(at: 2) == .down)
    } else {
        #expect(await collector.event(at: 1) == .down)
    }
    #expect(!link.isReady)
}

@Test(.timeLimit(.minutes(1))) func stoppingReleasesLinkWithoutRetainCycle() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    weak var weakLink: GameLink?
    do {
        let link = GameLink(sandbox.config())
        weakLink = link
        let collector = EventCollector(try link.start())
        defer { link.stop() }
        let server = try FakeGameServer(socketPath: sandbox.socketPath)
        defer { server.close() }
        #expect(await collector.event(at: 0) == .ready)
        server.close()
        #expect(await collector.event(at: 1) == .down)
        link.stop()
        #expect(await collector.waitForEnd())
    }
    let releaseDeadline = ContinuousClock.now + .milliseconds(500)
    while weakLink != nil && ContinuousClock.now < releaseDeadline {
        try await Task.sleep(for: .milliseconds(2))
    }
    #expect(weakLink == nil)
}

private final class FloodHandle: @unchecked Sendable {
    private let lock = NSLock()
    private var stopped = false
    private var joined = false
    private let done = DispatchSemaphore(value: 0)

    init(fd: Int32, attempt: GameAttemptID, duration: Duration) {
        let line = Data("{\"type\":\"shown\",\"attempt\":\"\(attempt.rawValue)\"}\n".utf8)
        var buf = Data()
        for _ in 0..<8 { buf.append(line) }
        let batch = buf
        let thread = Thread { [self] in
            defer { self.done.signal() }
            var tv = timeval(tv_sec: 0, tv_usec: 100_000)
            _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
            let deadline = ContinuousClock.now + duration
            while !self.isStopped && ContinuousClock.now < deadline {
                let ok = batch.withUnsafeBytes { raw -> Bool in
                    guard let base = raw.baseAddress else { return false }
                    var off = 0
                    while off < batch.count && !self.isStopped && ContinuousClock.now < deadline {
                        let n = Darwin.write(fd, base.advanced(by: off), batch.count - off)
                        if n > 0 {
                            off += n
                        } else if errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK {
                            continue
                        } else {
                            return false
                        }
                    }
                    return true
                }
                if !ok { break }
            }
        }
        thread.start()
    }

    private var isStopped: Bool {
        lock.withLock { stopped }
    }

    func stopAndJoin() {
        let shouldWait: Bool = lock.withLock {
            stopped = true
            guard !joined else { return false }
            joined = true
            return true
        }
        if shouldWait {
            done.wait()
        }
    }
}

@Test(.timeLimit(.minutes(1))) func rollingOneSecondInboundRateLimitClosesFloodingPeer() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let clock = TestClock()
    let link = GameLink(sandbox.config(), now: { clock.now })
    let collector = EventCollector(try link.start())
    defer { link.stop() }

    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    #expect(await collector.event(at: 0) == .ready)

    let attempt = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(server.readRawLine())
    // Line 1 at t = 0.0
    #expect(server.send("armed", attempt: attempt))
    #expect(await collector.event(at: 1) == .armed(attempt))

    // Lines 2..60 at t = 0.0 (59 shown lines)
    for idx in 0..<59 {
        #expect(server.send("shown", attempt: attempt))
        #expect(await collector.event(at: 2 + idx) == .shown(attempt, at: clock.now))
    }

    // Lines 61..100 at t = 0.6s (40 shown lines; total 100 within rolling 1s)
    let t06 = clock.advance(by: .milliseconds(600))
    for idx in 0..<40 {
        #expect(server.send("shown", attempt: attempt))
        #expect(await collector.event(at: 61 + idx) == .shown(attempt, at: t06))
    }
    #expect(link.isReady)

    // Advance to t = 1.1s: the 60 lines from t = 0.0 fall out of the rolling 1s window,
    // leaving 40 lines from t = 0.6s. Sending 60 more reaches 100 and stays open.
    let t11 = clock.advance(by: .milliseconds(500))
    for idx in 0..<60 {
        #expect(server.send("shown", attempt: attempt))
        #expect(await collector.event(at: 101 + idx) == .shown(attempt, at: t11))
    }
    #expect(link.isReady)

    // Advance to t = 1.2s: still 40 (at 0.6s) + 60 (at 1.1s) = 100 lines inside (0.2s, 1.2s].
    // The 101st line within the rolling second closes the socket.
    _ = clock.advance(by: .milliseconds(100))
    #expect(server.send("shown", attempt: attempt))
    try #require(server.waitForEOF(timeoutMs: 500))
    #expect(await collector.event(at: 161) == .ended(attempt))
    #expect(await collector.event(at: 162) == .down)
    #expect(!link.isReady)
}

@Test(.timeLimit(.minutes(1))) func boundedReadsPerWakeupKeepWritesAndStopResponsive() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    // Disable only the line rate limit and flood valid shown lines for an unknown attempt
    // so neither the rate limiter nor the event buffer disconnects before exercising the
    // 8-read-per-wakeup cap against a continuously full socket buffer.
    let link = GameLink(sandbox.config(), maxInboundLinesPerSecond: Int.max)
    let stream = try link.start()
    let drainTask = Task {
        for await _ in stream {}
    }
    defer {
        drainTask.cancel()
        link.stop()
    }

    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    let readyDeadline = ContinuousClock.now + .seconds(1)
    while !link.isReady && ContinuousClock.now < readyDeadline {
        try await Task.sleep(for: .milliseconds(2))
    }
    try #require(link.isReady)

    let attempt = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(server.readRawLine())
    #expect(server.send("armed", attempt: attempt))
    #expect(server.send("shown", attempt: attempt))
    let shownDeadline = ContinuousClock.now + .seconds(1)
    while link.lastShown(for: attempt) == nil && ContinuousClock.now < shownDeadline {
        try await Task.sleep(for: .milliseconds(2))
    }
    try #require(link.lastShown(for: attempt) != nil)

    let flood = FloodHandle(fd: server.rawFD, attempt: fixedAttempt(0xee), duration: .seconds(2))
    defer { flood.stopAndJoin() }
    try await Task.sleep(for: .milliseconds(50))

    let matchedStart = ContinuousClock.now
    #expect(link.matched(attempt))
    let matchedLine = try #require(server.readRawLine(timeoutMs: 500))
    #expect(matchedLine == Data("{\"type\":\"matched\",\"attempt\":\"\(attempt.rawValue)\"}\n".utf8))
    #expect(ContinuousClock.now - matchedStart < .milliseconds(500))

    let goneStart = ContinuousClock.now
    #expect(link.gone(attempt))
    let goneLine = try #require(server.readRawLine(timeoutMs: 500))
    #expect(goneLine == Data("{\"type\":\"gone\",\"attempt\":\"\(attempt.rawValue)\"}\n".utf8))
    #expect(ContinuousClock.now - goneStart < .milliseconds(500))

    let stopStart = ContinuousClock.now
    link.stop()
    #expect(ContinuousClock.now - stopStart < .milliseconds(500))
}

@Test(.timeLimit(.minutes(1))) func nonstopShownFloodClosesQuicklyAndAllowsReconnect() async throws {
    final class DrainCounts: @unchecked Sendable {
        private let lock = NSLock()
        private var down = 0
        private var ready = 0
        func record(_ event: GameLinkEvent) {
            lock.withLock {
                if event == .down { down += 1 }
                if event == .ready { ready += 1 }
            }
        }
        var downCount: Int { lock.withLock { down } }
        var readyCount: Int { lock.withLock { ready } }
    }

    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let link = GameLink(sandbox.config())
    let stream = try link.start()
    let counts = DrainCounts()
    let drainTask = Task {
        for await event in stream {
            counts.record(event)
        }
    }
    defer {
        drainTask.cancel()
        link.stop()
    }

    let flooder = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { flooder.close() }
    let readyDeadline = ContinuousClock.now + .seconds(1)
    while !link.isReady && ContinuousClock.now < readyDeadline {
        try await Task.sleep(for: .milliseconds(2))
    }
    try #require(link.isReady)

    let attempt = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(flooder.readRawLine())
    #expect(flooder.send("armed", attempt: attempt))
    #expect(flooder.send("shown", attempt: attempt))
    let shownDeadline = ContinuousClock.now + .seconds(1)
    while link.lastShown(for: attempt) == nil && ContinuousClock.now < shownDeadline {
        try await Task.sleep(for: .milliseconds(2))
    }
    try #require(link.lastShown(for: attempt) != nil)

    let floodStart = ContinuousClock.now
    let flood = FloodHandle(fd: flooder.rawFD, attempt: attempt, duration: .seconds(3))
    defer { flood.stopAndJoin() }

    try #require(flooder.waitForEOF(timeoutMs: 500))
    #expect(ContinuousClock.now - floodStart < .milliseconds(500))
    flood.stopAndJoin()
    flooder.close()

    // Wait until the consumer has drained the disconnect event before reconnecting.
    let drainDeadline = ContinuousClock.now + .seconds(2)
    while counts.downCount < 1 && ContinuousClock.now < drainDeadline {
        try await Task.sleep(for: .milliseconds(2))
    }
    try #require(counts.downCount >= 1)

    // Link stays responsive and accepts a healthy peer immediately after dropping the flooder.
    let healthy = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { healthy.close() }
    let reconnectDeadline = ContinuousClock.now + .seconds(2)
    while counts.readyCount < 2 && ContinuousClock.now < reconnectDeadline {
        try await Task.sleep(for: .milliseconds(2))
    }
    try #require(link.isReady)
    let stopStart = ContinuousClock.now
    link.stop()
    #expect(ContinuousClock.now - stopStart < .milliseconds(500))
}

@Test(.timeLimit(.minutes(1))) func boundedEventStreamClosesAndReportsDownWithoutDroppingEvents() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let clock = TestClock()
    let link = GameLink(sandbox.config(), now: { clock.now })
    // Hold the stream without reading yet to simulate a stalled consumer.
    let stream = try link.start()
    defer { link.stop() }

    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    let readyDeadline = ContinuousClock.now + .seconds(1)
    while !link.isReady && ContinuousClock.now < readyDeadline {
        try await Task.sleep(for: .milliseconds(2))
    }
    try #require(link.isReady) // buffered: [.ready] (1)

    let attempt = try #require(link.open(tv: "192.0.2.10"))
    _ = try #require(server.readRawLine())
    #expect(server.send("armed", attempt: attempt)) // buffered: [.ready, .armed] (2)

    // Send shown lines at 40/s (below the 100/s line limit) so only the event stream cap triggers.
    var expectedShownTimes: [ContinuousClock.Instant] = []
    let fillShownCount = GameLink.maxEventBuffer - 2
    for _ in 0..<fillShownCount {
        let ts = clock.advance(by: .milliseconds(25))
        expectedShownTimes.append(ts)
        #expect(server.send("shown", attempt: attempt))
        let waitShown = ContinuousClock.now + .seconds(1)
        while link.lastShown(for: attempt) != ts && ContinuousClock.now < waitShown {
            try await Task.sleep(for: .milliseconds(1))
        }
        try #require(link.lastShown(for: attempt) == ts)
    }
    #expect(link.isReady)

    // One more shown overflows the bounded stream: link closes the socket and queues ended + down.
    _ = clock.advance(by: .milliseconds(25))
    #expect(server.send("shown", attempt: attempt))
    try #require(server.waitForEOF(timeoutMs: 500))
    #expect(!link.isReady)
    #expect(link.activeAttempt == nil)
    server.close()

    // While the buffer is still full, a reconnecting peer is closed without growing the buffer.
    let earlyReconnect = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { earlyReconnect.close() }
    try #require(earlyReconnect.waitForEOF(timeoutMs: 500))
    #expect(!link.isReady)
    earlyReconnect.close()

    // Drain the stream: every buffered event arrives in exact order, followed by ended + down.
    let collector = EventCollector(stream)
    #expect(await collector.event(at: 0) == .ready)
    #expect(await collector.event(at: 1) == .armed(attempt))
    for (idx, ts) in expectedShownTimes.enumerated() {
        #expect(await collector.event(at: 2 + idx) == .shown(attempt, at: ts))
    }
    #expect(await collector.event(at: GameLink.maxEventBuffer) == .ended(attempt))
    #expect(await collector.event(at: GameLink.maxEventBuffer + 1) == .down)

    // Once drained, a healthy peer can connect again cleanly.
    let healthy = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { healthy.close() }
    #expect(await collector.event(at: GameLink.maxEventBuffer + 2) == .ready)
    #expect(link.isReady)
}

@Test(.timeLimit(.minutes(1))) func connectingWithoutEndHoldsUpNeitherTheGameNorStopping() async throws {
    let sandbox = try SocketSandbox()
    defer { sandbox.cleanup() }
    let link = GameLink(sandbox.config())
    let stream = try link.start()
    let drainTask = Task { for await _ in stream {} }
    defer { drainTask.cancel(); link.stop() }
    let server = try FakeGameServer(socketPath: sandbox.socketPath)
    defer { server.close() }
    let deadline = ContinuousClock.now + .seconds(1)
    while !link.isReady && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(2)) }
    try #require(link.isReady)

    // Always more waiting than one round takes. On threads of their own: as tasks they never let go, and on
    // a Mac with three processors they took every one that tasks may use, so this test never went on.
    let going = OSAllocatedUnfairLock(initialState: true)
    let floods = DispatchGroup()
    for _ in 0..<4 {
        floods.enter()
        Thread.detachNewThread {
            while going.withLock({ $0 }) { _ = try? FakeGameServer(socketPath: sandbox.socketPath) }
            floods.leave()
        }
    }
    defer { going.withLock { $0 = false } }
    try await Task.sleep(for: .milliseconds(100))

    for _ in 0..<20 {
        let attempt = try #require(link.open(tv: "192.0.2.10"))
        let line = try #require(server.readRawLine(timeoutMs: 1000))
        #expect(String(decoding: line, as: UTF8.self).contains(attempt.rawValue))
        #expect(link.gone(attempt))
        _ = try #require(server.readRawLine(timeoutMs: 1000))
    }
    let started = ContinuousClock.now
    link.stop()
    #expect(ContinuousClock.now - started < .milliseconds(500))
    going.withLock { $0 = false }
    await withCheckedContinuation { done in floods.notify(queue: .global()) { done.resume() } }
}
