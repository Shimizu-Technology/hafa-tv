import Darwin
import Foundation

enum GameLinkError: Error, Equatable, Sendable {
    case invalidPath
    case unsafeDirectory
    case unsafeSocket
    case systemFailure
    case alreadyStarted
}

/// Thirty-two lowercase hexadecimal characters identifying one game attempt.
struct GameAttemptID: Hashable, Equatable, Sendable {
    let rawValue: String

    init?(_ rawValue: String) {
        guard rawValue.utf8.count == 32,
              rawValue.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            return nil
        }
        self.rawValue = rawValue
    }

    static func random() -> GameAttemptID {
        var bytes = [UInt8](repeating: 0, count: 16)
        arc4random_buf(&bytes, bytes.count)
        let hexTable: [UInt8] = Array("0123456789abcdef".utf8)
        var out = [UInt8]()
        out.reserveCapacity(32)
        for byte in bytes {
            out.append(hexTable[Int(byte >> 4)])
            out.append(hexTable[Int(byte & 0x0f)])
        }
        return GameAttemptID(String(decoding: out, as: UTF8.self))!
    }
}

struct GameLinkConfiguration: Equatable, Sendable {
    let directory: String
    let socketName: String
    let group: gid_t
    let peerUID: uid_t
    let ownerUID: uid_t

    init(directory: String,
         socketName: String = "games.sock",
         group: gid_t,
         peerUID: uid_t,
         ownerUID: uid_t = geteuid()) {
        self.directory = directory
        self.socketName = socketName
        self.group = group
        self.peerUID = peerUID
        self.ownerUID = ownerUID
    }
}

enum GameLinkEvent: Equatable, Sendable {
    case ready
    case down
    case armed(GameAttemptID)
    case shown(GameAttemptID, at: ContinuousClock.Instant)
    case finish(GameAttemptID, at: ContinuousClock.Instant)
    case ended(GameAttemptID)
}

/// Small interface the daemon uses inside a turn to coordinate with the game server.
/// Callers must call `stop()` after a successful `start()`, and one task must read the
/// events for as long as the link runs: unread events fill up and close the connection,
/// and cancelling that task (a timeout around one read does too) ends the events for good.
protocol GameLinkClient: AnyObject, Sendable {
    func start() throws -> AsyncStream<GameLinkEvent>
    var isReady: Bool { get }
    var activeAttempt: GameAttemptID? { get }
    func lastShown(for attempt: GameAttemptID) -> ContinuousClock.Instant?
    @discardableResult func open(tv address: String) -> GameAttemptID?
    @discardableResult func matched(_ attempt: GameAttemptID) -> Bool
    @discardableResult func gone(_ attempt: GameAttemptID) -> Bool
    func stop()
}

enum GameOutboundMessage: Equatable, Sendable {
    case open(attempt: GameAttemptID, tv: String)
    case matched(attempt: GameAttemptID)
    case gone(attempt: GameAttemptID)

    func encodedLine() -> Data? {
        switch self {
        case .open(let attempt, let tv):
            guard GameLink.isValidIPv4(tv) else { return nil }
            return Data("{\"type\":\"open\",\"attempt\":\"\(attempt.rawValue)\",\"tv\":\"\(tv)\"}\n".utf8)
        case .matched(let attempt):
            return Data("{\"type\":\"matched\",\"attempt\":\"\(attempt.rawValue)\"}\n".utf8)
        case .gone(let attempt):
            return Data("{\"type\":\"gone\",\"attempt\":\"\(attempt.rawValue)\"}\n".utf8)
        }
    }
}

enum GameInboundMessage: Equatable, Sendable {
    case armed(GameAttemptID)
    case shown(GameAttemptID)
    case finish(GameAttemptID)

    /// Strict parser for one `\n`-stripped JSON line from the game server.
    /// Rejects non-printable bytes, escapes, duplicate or extra keys, non-string
    /// values, unknown types, and malformed attempt identifiers.
    static func parse(line: Data) -> GameInboundMessage? {
        guard !line.isEmpty, line.count < GameLink.lineLimit else { return nil }
        for byte in line {
            guard (0x20...0x7e).contains(byte), byte != 0x5c else { return nil }
        }
        guard let fields = parseFlatStringObject(line),
              fields.count == 2,
              let type = fields["type"],
              let rawAttempt = fields["attempt"],
              let attempt = GameAttemptID(rawAttempt) else {
            return nil
        }
        switch type {
        case "armed": return .armed(attempt)
        case "shown": return .shown(attempt)
        case "finish": return .finish(attempt)
        default: return nil
        }
    }

    private static func parseFlatStringObject(_ data: Data) -> [String: String]? {
        let bytes = Array(data)
        var i = 0
        func skipSpaces() {
            while i < bytes.count && bytes[i] == 0x20 { i += 1 }
        }
        func readString() -> String? {
            guard i < bytes.count, bytes[i] == 0x22 else { return nil }
            i += 1
            let start = i
            while i < bytes.count && bytes[i] != 0x22 {
                if bytes[i] == 0x5c { return nil }
                i += 1
            }
            guard i < bytes.count, bytes[i] == 0x22 else { return nil }
            let value = String(decoding: bytes[start..<i], as: UTF8.self)
            i += 1
            return value
        }

        skipSpaces()
        guard i < bytes.count, bytes[i] == 0x7b else { return nil } // '{'
        i += 1
        skipSpaces()
        guard i < bytes.count, bytes[i] != 0x7d else { return nil } // empty object

        var result: [String: String] = [:]
        while true {
            skipSpaces()
            guard let key = readString() else { return nil }
            guard result[key] == nil else { return nil } // duplicate key
            skipSpaces()
            guard i < bytes.count, bytes[i] == 0x3a else { return nil } // ':'
            i += 1
            skipSpaces()
            guard let value = readString() else { return nil }
            result[key] = value
            skipSpaces()
            guard i < bytes.count else { return nil }
            if bytes[i] == 0x2c { // ','
                i += 1
                continue
            }
            if bytes[i] == 0x7d { // '}'
                i += 1
                break
            }
            return nil
        }
        skipSpaces()
        guard i == bytes.count else { return nil }
        return result
    }
}

/// Readers to wake once every lock is released.
private struct PendingResume {
    let readers: [(continuation: CheckedContinuation<GameLinkEvent?, Never>, value: GameLinkEvent?)]

    func run() {
        for reader in readers { reader.continuation.resume(returning: reader.value) }
    }
}

private final class BoundedEventQueue: @unchecked Sendable {
    let capacity: Int
    private let lock = NSLock()
    private var buffer: [GameLinkEvent] = []
    private var head = 0
    private var waiters: [CheckedContinuation<GameLinkEvent?, Never>] = []
    private var finished = false
    private var cancelled = false

    init(capacity: Int) {
        self.capacity = max(1, capacity)
        self.buffer.reserveCapacity(min(self.capacity + 2, 256))
    }

    func tryEnqueue(_ event: GameLinkEvent) -> (accepted: Bool, resume: PendingResume?) {
        lock.withLock {
            guard !finished, !cancelled, (buffer.count - head) < capacity else {
                return (false, nil)
            }
            buffer.append(event)
            return (true, wakeLocked())
        }
    }

    func enqueueDisconnect(ended: GameAttemptID?) -> PendingResume? {
        lock.withLock {
            guard !finished, !cancelled else { return nil }
            if let ended {
                buffer.append(.ended(ended))
            }
            buffer.append(.down)
            return wakeLocked()
        }
    }

    func finish() -> PendingResume? {
        lock.withLock {
            finished = true
            return wakeLocked()
        }
    }

    func cancel() {
        let pending: PendingResume? = lock.withLock {
            cancelled = true
            buffer.removeAll(keepingCapacity: false)
            head = 0
            return wakeLocked()
        }
        pending?.run()
    }

    func next() async -> GameLinkEvent? {
        await withCheckedContinuation { cont in
            let pending: PendingResume? = lock.withLock {
                waiters.append(cont)
                return wakeLocked()
            }
            pending?.run()
        }
    }

    /// Gives waiting readers the oldest events, and ends them all when no more can come.
    private func wakeLocked() -> PendingResume? {
        let ending = finished || cancelled
        let count = ending ? waiters.count : min(waiters.count, buffer.count - head)
        guard count > 0 else { return nil }
        let readers = waiters.prefix(count).map { (continuation: $0, value: takeLocked()) }
        waiters.removeFirst(count)
        return PendingResume(readers: readers)
    }

    private func takeLocked() -> GameLinkEvent? {
        guard head < buffer.count else { return nil }
        let event = buffer[head]
        head += 1
        if head == buffer.count {
            buffer.removeAll(keepingCapacity: true)
            head = 0
        } else if head >= 32 && head * 2 >= buffer.count {
            buffer.removeFirst(head)
            head = 0
        }
        return event
    }
}

private struct InboundRateLimiter {
    let maxLines: Int
    let window: Duration
    private var timestamps: [ContinuousClock.Instant] = []
    private var head = 0

    init(maxLines: Int, window: Duration) {
        self.maxLines = max(1, maxLines)
        self.window = window
    }

    mutating func reset() {
        timestamps.removeAll(keepingCapacity: true)
        head = 0
    }

    mutating func record(at now: ContinuousClock.Instant) -> Bool {
        while head < timestamps.count && (now - timestamps[head]) >= window {
            head += 1
        }
        if head == timestamps.count {
            timestamps.removeAll(keepingCapacity: true)
            head = 0
        } else if head >= 64 && head * 2 >= timestamps.count {
            timestamps.removeFirst(head)
            head = 0
        }
        guard (timestamps.count - head) < maxLines else {
            return false
        }
        timestamps.append(now)
        return true
    }
}

/// Daemon side of the local Unix domain socket connecting `hafa-tv-home` and `hafa-games`.
///
/// The owner must call `stop()` after a successful `start()`. While running, the
/// background event-loop thread retains the link until `stop()` completes.
final class GameLink: GameLinkClient, @unchecked Sendable {
    static let lineLimit = 256
    static let maxWriteBuffer = 4096
    static let maxReadsPerWakeup = 8
    static let maxAcceptsPerWakeup = 16
    static let maxInboundLinesPerSecond = 100
    static let inboundRateWindow: Duration = .seconds(1)
    static let maxEventBuffer = 64
    private static let wakeupIdent: UInt = 1
    private static let umaskLock = NSLock()

    private enum AttemptPhase {
        case opening
        case armed
        case shown
        case matched
        case finishing
    }

    private struct ActiveAttempt {
        let id: GameAttemptID
        var phase: AttemptPhase
        var lastShown: ContinuousClock.Instant?
    }

    let configuration: GameLinkConfiguration
    private let now: @Sendable () -> ContinuousClock.Instant
    private let makeAttemptID: @Sendable () -> GameAttemptID
    private let readsPerWakeupLimit: Int
    private let inboundLinesPerSecondLimit: Int
    private let eventBufferLimit: Int

    private let lock = NSLock()
    private let loopGroup = DispatchGroup()
    private var started = false
    private var stopping = false
    private var stopped = false
    private var kq: Int32 = -1
    private var clientFD: Int32 = -1
    private var dropClient = false
    private var writeQueue = Data()
    private var attempt: ActiveAttempt?
    private var eventQueue: BoundedEventQueue?
    private var boundSocketMode: mode_t?

    var boundMode: mode_t? { lock.withLock { boundSocketMode } }

    var kqueueDescriptor: Int32? { lock.withLock { kq >= 0 ? kq : nil } }

    var clientNoSigPipe: Bool? {
        lock.withLock {
            guard clientFD >= 0 else { return nil }
            var value: Int32 = 0
            var len = socklen_t(MemoryLayout<Int32>.size)
            guard getsockopt(clientFD, SOL_SOCKET, SO_NOSIGPIPE, &value, &len) == 0 else { return nil }
            return value != 0
        }
    }

    var isReady: Bool {
        lock.withLock { started && !stopping && !stopped && !dropClient && clientFD >= 0 }
    }

    var activeAttempt: GameAttemptID? {
        lock.withLock { attempt?.id }
    }

    init(_ configuration: GameLinkConfiguration,
         now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
         makeAttemptID: @escaping @Sendable () -> GameAttemptID = GameAttemptID.random,
         maxReadsPerWakeup: Int = GameLink.maxReadsPerWakeup,
         maxInboundLinesPerSecond: Int = GameLink.maxInboundLinesPerSecond,
         maxEventBuffer: Int = GameLink.maxEventBuffer) {
        self.configuration = configuration
        self.now = now
        self.makeAttemptID = makeAttemptID
        self.readsPerWakeupLimit = max(1, maxReadsPerWakeup)
        self.inboundLinesPerSecondLimit = max(1, maxInboundLinesPerSecond)
        self.eventBufferLimit = max(1, maxEventBuffer)
    }

    static func isValidIPv4(_ value: String) -> Bool {
        guard value.utf8.count <= 15 else { return false }
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        var octets: [Int] = []
        octets.reserveCapacity(4)
        for part in parts {
            guard (1...3).contains(part.utf8.count),
                  part.utf8.allSatisfy({ (48...57).contains($0) }),
                  part.utf8.count == 1 || part.utf8.first != 48,
                  let octet = Int(part), octet <= 255 else {
                return false
            }
            octets.append(octet)
        }
        if octets == [0, 0, 0, 0] || octets == [255, 255, 255, 255] { return false }
        return true
    }

    static func canRemoveLeftover(_ info: stat, owner: uid_t) -> Bool {
        (info.st_mode & S_IFMT) == S_IFSOCK && info.st_uid == owner
    }

    func lastShown(for attemptID: GameAttemptID) -> ContinuousClock.Instant? {
        lock.withLock {
            guard let current = attempt, current.id == attemptID else { return nil }
            return current.lastShown
        }
    }

    func start() throws -> AsyncStream<GameLinkEvent> {
        let unavailable: Bool = lock.withLock { started || stopped }
        guard !unavailable else { throw GameLinkError.alreadyStarted }

        let (dirFD, listenFD, socketDev, socketIno, initialMode) = try prepareSocket()
        let kqFD = kqueue()
        guard kqFD >= 0 else {
            cleanupBoundSocket(dirFD: dirFD, listenFD: listenFD, dev: socketDev, ino: socketIno)
            throw GameLinkError.systemFailure
        }
        guard Self.setCloseOnExec(kqFD) else {
            close(kqFD)
            cleanupBoundSocket(dirFD: dirFD, listenFD: listenFD, dev: socketDev, ino: socketIno)
            throw GameLinkError.systemFailure
        }

        var changes = [
            kevent(ident: Self.wakeupIdent, filter: Int16(EVFILT_USER),
                   flags: UInt16(EV_ADD | EV_CLEAR), fflags: 0, data: 0, udata: nil),
            kevent(ident: UInt(listenFD), filter: Int16(EVFILT_READ),
                   flags: UInt16(EV_ADD), fflags: 0, data: 0, udata: nil)
        ]
        let regResult = kevent(kqFD, &changes, Int32(changes.count), nil, 0, nil)
        guard regResult >= 0 else {
            close(kqFD)
            cleanupBoundSocket(dirFD: dirFD, listenFD: listenFD, dev: socketDev, ino: socketIno)
            throw GameLinkError.systemFailure
        }

        let queue = BoundedEventQueue(capacity: eventBufferLimit)
        let stream = AsyncStream<GameLinkEvent>(
            unfolding: { [queue] in
                await queue.next()
            },
            onCancel: { [queue] in
                queue.cancel()
            }
        )
        let claimed: Bool = lock.withLock {
            guard !started, !stopped else { return false }
            started = true
            loopGroup.enter()
            kq = kqFD
            eventQueue = queue
            boundSocketMode = initialMode
            return true
        }
        guard claimed else {
            queue.finish()?.run()
            close(kqFD)
            cleanupBoundSocket(dirFD: dirFD, listenFD: listenFD, dev: socketDev, ino: socketIno)
            throw GameLinkError.alreadyStarted
        }

        let thread = Thread { [self] in
            defer { self.loopGroup.leave() }
            self.runLoop(kqFD: kqFD, dirFD: dirFD, listenFD: listenFD,
                         socketDev: socketDev, socketIno: socketIno)
        }
        thread.name = "HafaTVHome.GameLink"
        thread.start()
        return stream
    }

    @discardableResult
    func open(tv address: String) -> GameAttemptID? {
        guard Self.isValidIPv4(address) else { return nil }
        let id = makeAttemptID()
        guard let line = GameOutboundMessage.open(attempt: id, tv: address).encodedLine() else { return nil }
        return lock.withLock {
            guard started, !stopping, !stopped, !dropClient, clientFD >= 0 else { return nil }
            guard writeQueue.count + line.count <= Self.maxWriteBuffer else {
                dropClient = true
                triggerWakeupLocked()
                return nil
            }
            attempt = ActiveAttempt(id: id, phase: .opening, lastShown: nil)
            writeQueue.append(line)
            triggerWakeupLocked()
            return id
        }
    }

    @discardableResult
    func matched(_ attemptID: GameAttemptID) -> Bool {
        guard let line = GameOutboundMessage.matched(attempt: attemptID).encodedLine() else { return false }
        return lock.withLock {
            guard started, !stopping, !stopped, !dropClient, clientFD >= 0,
                  var current = attempt, current.id == attemptID, current.phase == .shown else {
                return false
            }
            guard writeQueue.count + line.count <= Self.maxWriteBuffer else {
                dropClient = true
                triggerWakeupLocked()
                return false
            }
            current.phase = .matched
            attempt = current
            writeQueue.append(line)
            triggerWakeupLocked()
            return true
        }
    }

    @discardableResult
    func gone(_ attemptID: GameAttemptID) -> Bool {
        guard let line = GameOutboundMessage.gone(attempt: attemptID).encodedLine() else { return false }
        return lock.withLock {
            guard started, !stopping, !stopped,
                  let current = attempt, current.id == attemptID else {
                return false
            }
            attempt = nil
            if clientFD >= 0 {
                if writeQueue.count + line.count <= Self.maxWriteBuffer {
                    writeQueue.append(line)
                } else {
                    dropClient = true
                }
                triggerWakeupLocked()
            }
            return true
        }
    }

    func stop() {
        let shouldWait: Bool = lock.withLock {
            guard started else {
                stopped = true
                return false
            }
            stopping = true
            triggerWakeupLocked()
            return true
        }
        if shouldWait {
            loopGroup.wait()
        }
    }

    // MARK: - Socket setup

    private static func validDirectoryPath(_ path: String) -> Bool {
        guard path.hasPrefix("/"), !path.hasSuffix("/"), !path.utf8.contains(0),
              path.utf8.count <= 4096, !path.contains("//") else { return false }
        return !path.split(separator: "/").contains { $0 == "." || $0 == ".." }
    }

    private static func validSocketName(_ name: String) -> Bool {
        !name.isEmpty && !name.contains("/") && !name.utf8.contains(0) && name != "." && name != ".."
    }

    private static func setCloseOnExec(_ fd: Int32) -> Bool {
        let flags = fcntl(fd, F_GETFD)
        guard flags >= 0 else { return false }
        return fcntl(fd, F_SETFD, flags | FD_CLOEXEC) == 0
    }

    private static func setNonBlocking(_ fd: Int32) -> Bool {
        let flags = fcntl(fd, F_GETFL)
        guard flags >= 0 else { return false }
        return fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0
    }

    private static func disableSigPipe(_ fd: Int32) -> Bool {
        var one: Int32 = 1
        return setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size)) == 0
    }

    private static func hasNoExtendedACL(_ fd: Int32) -> Bool {
        guard let acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED) else {
            return errno == ENOENT
        }
        defer { acl_free(UnsafeMutableRawPointer(acl)) }
        var entry: acl_entry_t?
        return acl_get_entry(acl, ACL_FIRST_ENTRY.rawValue, &entry) != 0 && errno == EINVAL
    }

    private func prepareSocket() throws -> (dirFD: Int32, listenFD: Int32, dev: dev_t, ino: ino_t, boundMode: mode_t) {
        let dir = configuration.directory
        let name = configuration.socketName
        guard Self.validDirectoryPath(dir), Self.validSocketName(name) else {
            throw GameLinkError.invalidPath
        }
        let socketPath = dir + "/" + name
        var addr = sockaddr_un()
        let maxSunPath = MemoryLayout.size(ofValue: addr.sun_path)
        let pathBytes = Array(socketPath.utf8)
        guard pathBytes.count < maxSunPath else {
            throw GameLinkError.invalidPath
        }

        guard let resolved = realpath(dir, nil) else {
            throw GameLinkError.unsafeDirectory
        }
        defer { free(resolved) }
        guard String(cString: resolved) == dir else {
            throw GameLinkError.unsafeDirectory
        }

        let dirFD = Darwin.open(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard dirFD >= 0 else {
            throw GameLinkError.unsafeDirectory
        }
        var closeDirOnError = true
        defer { if closeDirOnError { close(dirFD) } }

        var dirStat = stat()
        guard fstat(dirFD, &dirStat) == 0,
              (dirStat.st_mode & S_IFMT) == S_IFDIR,
              dirStat.st_uid == configuration.ownerUID,
              dirStat.st_gid == configuration.group,
              (dirStat.st_mode & 0o7777) == 0o750,
              Self.hasNoExtendedACL(dirFD) else {
            throw GameLinkError.unsafeDirectory
        }

        var pathStat = stat()
        guard lstat(dir, &pathStat) == 0,
              pathStat.st_dev == dirStat.st_dev,
              pathStat.st_ino == dirStat.st_ino else {
            throw GameLinkError.unsafeDirectory
        }

        var existing = stat()
        if fstatat(dirFD, name, &existing, AT_SYMLINK_NOFOLLOW) == 0 {
            guard Self.canRemoveLeftover(existing, owner: configuration.ownerUID) else {
                throw GameLinkError.unsafeSocket
            }
            guard unlinkat(dirFD, name, 0) == 0 || errno == ENOENT else {
                throw GameLinkError.systemFailure
            }
        } else if errno != ENOENT {
            throw GameLinkError.unsafeSocket
        }

        let listenFD = socket(AF_UNIX, SOCK_STREAM, 0)
        guard listenFD >= 0 else {
            throw GameLinkError.systemFailure
        }
        var closeListenOnError = true
        defer { if closeListenOnError { close(listenFD) } }

        guard Self.setCloseOnExec(listenFD),
              Self.setNonBlocking(listenFD) else {
            throw GameLinkError.systemFailure
        }

        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            raw.initializeMemory(as: UInt8.self, repeating: 0)
            for (index, byte) in pathBytes.enumerated() {
                raw[index] = byte
            }
        }

        let bindResult: Int32 = Self.umaskLock.withLock {
            let previous = umask(0o077)
            defer { umask(previous) }
            return withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                    Darwin.bind(listenFD, sa, socklen_t(MemoryLayout<sockaddr_un>.size))
                }
            }
        }
        guard bindResult == 0 else {
            throw GameLinkError.systemFailure
        }

        var created = stat()
        guard fstatat(dirFD, name, &created, AT_SYMLINK_NOFOLLOW) == 0,
              (created.st_mode & S_IFMT) == S_IFSOCK,
              created.st_uid == configuration.ownerUID else {
            throw GameLinkError.unsafeSocket
        }
        let initialMode = created.st_mode & 0o7777
        let removeCreated: () -> Void = {
            var current = stat()
            if fstatat(dirFD, name, &current, AT_SYMLINK_NOFOLLOW) == 0,
               current.st_dev == created.st_dev,
               current.st_ino == created.st_ino,
               Self.canRemoveLeftover(current, owner: self.configuration.ownerUID) {
                _ = unlinkat(dirFD, name, 0)
            }
        }
        guard (initialMode & 0o077) == 0 else {
            removeCreated()
            throw GameLinkError.unsafeSocket
        }
        guard fchownat(dirFD, name, configuration.ownerUID, configuration.group, AT_SYMLINK_NOFOLLOW) == 0,
              fchmodat(dirFD, name, 0o660, AT_SYMLINK_NOFOLLOW) == 0 else {
            removeCreated()
            throw GameLinkError.systemFailure
        }
        var finalStat = stat()
        guard fstatat(dirFD, name, &finalStat, AT_SYMLINK_NOFOLLOW) == 0,
              finalStat.st_dev == created.st_dev,
              finalStat.st_ino == created.st_ino,
              (finalStat.st_mode & S_IFMT) == S_IFSOCK,
              finalStat.st_uid == configuration.ownerUID,
              finalStat.st_gid == configuration.group,
              (finalStat.st_mode & 0o7777) == 0o660 else {
            removeCreated()
            throw GameLinkError.unsafeSocket
        }
        guard Darwin.listen(listenFD, 4) == 0 else {
            removeCreated()
            throw GameLinkError.systemFailure
        }

        closeDirOnError = false
        closeListenOnError = false
        return (dirFD, listenFD, finalStat.st_dev, finalStat.st_ino, initialMode)
    }

    private func cleanupBoundSocket(dirFD: Int32, listenFD: Int32, dev: dev_t, ino: ino_t) {
        close(listenFD)
        var current = stat()
        if fstatat(dirFD, configuration.socketName, &current, AT_SYMLINK_NOFOLLOW) == 0,
           current.st_dev == dev,
           current.st_ino == ino,
           Self.canRemoveLeftover(current, owner: configuration.ownerUID) {
            _ = unlinkat(dirFD, configuration.socketName, 0)
        }
        close(dirFD)
    }

    // MARK: - Event loop

    private func triggerWakeupLocked() {
        guard kq >= 0 else { return }
        var ev = kevent(ident: Self.wakeupIdent, filter: Int16(EVFILT_USER),
                        flags: 0, fflags: UInt32(NOTE_TRIGGER), data: 0, udata: nil)
        _ = kevent(kq, &ev, 1, nil, 0, nil)
    }

    private func setWriteFilter(kqFD: Int32, fd: Int32, enabled: Bool) {
        var ev = kevent(ident: UInt(fd), filter: Int16(EVFILT_WRITE),
                        flags: UInt16(enabled ? EV_ADD : EV_DELETE), fflags: 0, data: 0, udata: nil)
        _ = kevent(kqFD, &ev, 1, nil, 0, nil)
    }

    private func closeClientLocked() -> PendingResume? {
        guard clientFD >= 0 else { return nil }
        let fd = clientFD
        clientFD = -1
        dropClient = false
        writeQueue.removeAll(keepingCapacity: false)
        let endedAttempt = attempt?.id
        attempt = nil
        close(fd)
        return eventQueue?.enqueueDisconnect(ended: endedAttempt)
    }

    private func closeClientAndReset(fd: Int32, readBuffer: inout Data,
                                     writeFilterActive: inout Bool,
                                     rateLimiter: inout InboundRateLimiter) {
        let pending: PendingResume? = lock.withLock {
            guard clientFD == fd else { return nil }
            return closeClientLocked()
        }
        pending?.run()
        readBuffer.removeAll(keepingCapacity: false)
        writeFilterActive = false
        rateLimiter.reset()
    }

    private func runLoop(kqFD: Int32, dirFD: Int32, listenFD: Int32, socketDev: dev_t, socketIno: ino_t) {
        var readBuffer = Data()
        var writeFilterActive = false
        var rateLimiter = InboundRateLimiter(maxLines: inboundLinesPerSecondLimit,
                                             window: Self.inboundRateWindow)
        var events = Array<Darwin.kevent>(repeating: Darwin.kevent(), count: 8)

        while true {
            var shouldStop = false
            var activeFD: Int32 = -1
            var pendingWrite = Data()
            var pendingResume: PendingResume?

            lock.withLock {
                if stopping {
                    shouldStop = true
                    return
                }
                if dropClient {
                    pendingResume = closeClientLocked()
                    readBuffer.removeAll(keepingCapacity: false)
                    writeFilterActive = false
                    rateLimiter.reset()
                }
                activeFD = clientFD
                if activeFD >= 0 && !writeQueue.isEmpty {
                    pendingWrite = writeQueue
                }
            }
            pendingResume?.run()
            if shouldStop { break }

            if activeFD >= 0 && !pendingWrite.isEmpty {
                let wrote = flushWrites(fd: activeFD, kqFD: kqFD, writeFilterActive: &writeFilterActive)
                if !wrote {
                    readBuffer.removeAll(keepingCapacity: false)
                    rateLimiter.reset()
                }
            } else if activeFD >= 0 && writeFilterActive {
                setWriteFilter(kqFD: kqFD, fd: activeFD, enabled: false)
                writeFilterActive = false
            }

            let count = kevent(kqFD, nil, 0, &events, Int32(events.count), nil)
            if count < 0 {
                if errno == EINTR { continue }
                break
            }
            for index in 0..<Int(count) {
                let ev = events[index]
                if ev.filter == Int16(EVFILT_USER) { continue }
                if ev.ident == UInt(listenFD) && ev.filter == Int16(EVFILT_READ) {
                    handleAccept(kqFD: kqFD, listenFD: listenFD,
                                 readBuffer: &readBuffer, writeFilterActive: &writeFilterActive,
                                 rateLimiter: &rateLimiter)
                    continue
                }
                let currentFD = lock.withLock { clientFD }
                guard currentFD >= 0, ev.ident == UInt(currentFD) else { continue }
                if ev.filter == Int16(EVFILT_READ) {
                    handleRead(fd: currentFD, readBuffer: &readBuffer,
                               writeFilterActive: &writeFilterActive,
                               rateLimiter: &rateLimiter)
                } else if ev.filter == Int16(EVFILT_WRITE) {
                    let ok = flushWrites(fd: currentFD, kqFD: kqFD, writeFilterActive: &writeFilterActive)
                    if !ok {
                        readBuffer.removeAll(keepingCapacity: false)
                        rateLimiter.reset()
                    }
                }
            }
        }

        let shutdown: (kq: Int32, disconnectResume: PendingResume?, finishResume: PendingResume?) = lock.withLock {
            let disc = closeClientLocked()
            let savedKQ = kq
            kq = -1
            stopped = true
            let fin = eventQueue?.finish()
            eventQueue = nil
            return (savedKQ, disc, fin)
        }
        shutdown.disconnectResume?.run()
        shutdown.finishResume?.run()
        cleanupBoundSocket(dirFD: dirFD, listenFD: listenFD, dev: socketDev, ino: socketIno)
        if shutdown.kq >= 0 {
            close(shutdown.kq)
        }
    }

    private func flushWrites(fd: Int32, kqFD: Int32, writeFilterActive: inout Bool) -> Bool {
        while true {
            let chunk: Data = lock.withLock {
                guard clientFD == fd else { return Data() }
                return writeQueue
            }
            if chunk.isEmpty {
                if writeFilterActive {
                    setWriteFilter(kqFD: kqFD, fd: fd, enabled: false)
                    writeFilterActive = false
                }
                return true
            }
            let written: Int = chunk.withUnsafeBytes { raw in
                guard let base = raw.baseAddress else { return 0 }
                return Darwin.write(fd, base, raw.count)
            }
            if written > 0 {
                let remainingEmpty: Bool = lock.withLock {
                    guard clientFD == fd else { return true }
                    writeQueue.removeFirst(min(written, writeQueue.count))
                    return writeQueue.isEmpty
                }
                if remainingEmpty {
                    if writeFilterActive {
                        setWriteFilter(kqFD: kqFD, fd: fd, enabled: false)
                        writeFilterActive = false
                    }
                    return true
                }
                continue
            }
            if written < 0 {
                if errno == EINTR { continue }
                if errno == EAGAIN || errno == EWOULDBLOCK {
                    if !writeFilterActive {
                        setWriteFilter(kqFD: kqFD, fd: fd, enabled: true)
                        writeFilterActive = true
                    }
                    return true
                }
            }
            let pending: PendingResume? = lock.withLock {
                guard clientFD == fd else { return nil }
                return closeClientLocked()
            }
            pending?.run()
            writeFilterActive = false
            return false
        }
    }

    private func handleAccept(kqFD: Int32, listenFD: Int32,
                              readBuffer: inout Data, writeFilterActive: inout Bool,
                              rateLimiter: inout InboundRateLimiter) {
        // Bounded, so somebody connecting without end can hold up neither the game's own lines nor stop().
        // The event stays set while more wait, and the loop comes back for them.
        for _ in 0..<Self.maxAcceptsPerWakeup {
            guard lock.withLock({ !stopping && !stopped }) else { return }
            let accepted = Darwin.accept(listenFD, nil, nil)
            if accepted < 0 {
                if errno == EINTR { continue }
                break
            }
            guard Self.setCloseOnExec(accepted),
                  Self.setNonBlocking(accepted),
                  Self.disableSigPipe(accepted) else {
                close(accepted)
                continue
            }
            var peerUID: uid_t = 0
            var peerGID: gid_t = 0
            guard getpeereid(accepted, &peerUID, &peerGID) == 0,
                  peerUID == configuration.peerUID else {
                close(accepted)
                continue
            }

            let existingFD = lock.withLock { clientFD }
            if existingFD >= 0 {
                var probe: UInt8 = 0
                let peeked = Darwin.recv(existingFD, &probe, 1, MSG_PEEK)
                let existingAlive = peeked > 0 || (peeked < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR))
                if existingAlive {
                    close(accepted)
                    continue
                }
                let disc: PendingResume? = lock.withLock {
                    guard clientFD == existingFD else { return nil }
                    return closeClientLocked()
                }
                disc?.run()
                readBuffer.removeAll(keepingCapacity: false)
                writeFilterActive = false
                rateLimiter.reset()
            }

            var ev = kevent(ident: UInt(accepted), filter: Int16(EVFILT_READ),
                            flags: UInt16(EV_ADD), fflags: 0, data: 0, udata: nil)
            guard kevent(kqFD, &ev, 1, nil, 0, nil) >= 0 else {
                close(accepted)
                continue
            }

            let (installed, readyResume): (Bool, PendingResume?) = lock.withLock {
                guard !stopping, !stopped, clientFD < 0,
                      let queue = eventQueue else {
                    close(accepted)
                    return (false, nil)
                }
                let (ok, pending) = queue.tryEnqueue(.ready)
                guard ok else {
                    close(accepted)
                    return (false, nil)
                }
                clientFD = accepted
                dropClient = false
                writeQueue.removeAll(keepingCapacity: false)
                return (true, pending)
            }
            if installed {
                readBuffer.removeAll(keepingCapacity: false)
                writeFilterActive = false
                rateLimiter.reset()
                readyResume?.run()
            }
        }
    }

    private func handleRead(fd: Int32, readBuffer: inout Data, writeFilterActive: inout Bool,
                            rateLimiter: inout InboundRateLimiter) {
        var scratch = [UInt8](repeating: 0, count: 512)
        var reads = 0
        while reads < readsPerWakeupLimit {
            let n = Darwin.read(fd, &scratch, scratch.count)
            if n > 0 {
                reads += 1
                readBuffer.append(contentsOf: scratch.prefix(n))
                while let newline = readBuffer.firstIndex(of: 0x0a) {
                    let line = Data(readBuffer[readBuffer.startIndex..<newline])
                    readBuffer.removeSubrange(readBuffer.startIndex...newline)
                    guard line.count < Self.lineLimit,
                          let message = GameInboundMessage.parse(line: line) else {
                        closeClientAndReset(fd: fd, readBuffer: &readBuffer,
                                            writeFilterActive: &writeFilterActive,
                                            rateLimiter: &rateLimiter)
                        return
                    }
                    let arrival = now()
                    guard rateLimiter.record(at: arrival) else {
                        closeClientAndReset(fd: fd, readBuffer: &readBuffer,
                                            writeFilterActive: &writeFilterActive,
                                            rateLimiter: &rateLimiter)
                        return
                    }
                    if !handleInboundMessage(message, fd: fd, at: arrival) {
                        readBuffer.removeAll(keepingCapacity: false)
                        writeFilterActive = false
                        rateLimiter.reset()
                        return
                    }
                }
                if readBuffer.count >= Self.lineLimit {
                    closeClientAndReset(fd: fd, readBuffer: &readBuffer,
                                        writeFilterActive: &writeFilterActive,
                                        rateLimiter: &rateLimiter)
                    return
                }
                continue
            }
            if n == 0 {
                closeClientAndReset(fd: fd, readBuffer: &readBuffer,
                                    writeFilterActive: &writeFilterActive,
                                    rateLimiter: &rateLimiter)
                return
            }
            if errno == EINTR {
                reads += 1
                continue
            }
            if errno == EAGAIN || errno == EWOULDBLOCK { return }
            closeClientAndReset(fd: fd, readBuffer: &readBuffer,
                                writeFilterActive: &writeFilterActive,
                                rateLimiter: &rateLimiter)
            return
        }
    }

    private func handleInboundMessage(_ message: GameInboundMessage, fd: Int32,
                                      at arrival: ContinuousClock.Instant) -> Bool {
        let (keepOpen, pending): (Bool, PendingResume?) = lock.withLock {
            guard clientFD == fd, !stopping, !dropClient else { return (false, nil) }
            guard var current = attempt else { return (true, nil) }
            switch message {
            case .armed(let id):
                guard id == current.id, current.phase == .opening else { return (true, nil) }
                let (ok, resume) = eventQueue?.tryEnqueue(.armed(id)) ?? (false, nil)
                guard ok else {
                    return (false, closeClientLocked())
                }
                current.phase = .armed
                attempt = current
                return (true, resume)
            case .shown(let id):
                guard id == current.id else { return (true, nil) }
                switch current.phase {
                case .opening:
                    return (true, nil)
                case .armed:
                    let (ok, resume) = eventQueue?.tryEnqueue(.shown(id, at: arrival)) ?? (false, nil)
                    guard ok else {
                        return (false, closeClientLocked())
                    }
                    current.phase = .shown
                    current.lastShown = arrival
                    attempt = current
                    return (true, resume)
                case .shown, .matched, .finishing:
                    let (ok, resume) = eventQueue?.tryEnqueue(.shown(id, at: arrival)) ?? (false, nil)
                    guard ok else {
                        return (false, closeClientLocked())
                    }
                    current.lastShown = arrival
                    attempt = current
                    return (true, resume)
                }
            case .finish(let id):
                guard id == current.id, current.phase == .matched else { return (true, nil) }
                let (ok, resume) = eventQueue?.tryEnqueue(.finish(id, at: arrival)) ?? (false, nil)
                guard ok else {
                    return (false, closeClientLocked())
                }
                current.phase = .finishing
                attempt = current
                return (true, resume)
            }
        }
        pending?.run()
        return keepOpen
    }
}
