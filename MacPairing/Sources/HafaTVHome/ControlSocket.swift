import Darwin
import Dispatch
import Foundation
import HafaTVPairing
import os

struct ControlSocketConfig: Equatable, Sendable {
    let statusDir: String
    let allowedUID: uid_t
    let sharedGID: gid_t
    let ownerUID: uid_t

    init(statusDir: String, allowedUID: uid_t, sharedGID: gid_t, ownerUID: uid_t = geteuid()) {
        self.statusDir = statusDir
        self.allowedUID = allowedUID
        self.sharedGID = sharedGID
        self.ownerUID = ownerUID
    }
}

enum ControlSocketLimits {
    static let socketName = "tv.sock"
    static let maxRequestBytes = 1024
    static let maxResponseBytes = 4096
    static let readTimeout: Duration = .seconds(2)
    static let writeTimeout: Duration = .seconds(2)
    static let maxConnections = 4
    static let listenBacklog: Int32 = 16
}

enum ControlSocketError: Error, Equatable, Sendable {
    case pathTooLong
    case invalidDirectory
    case leftoverNotSocket
    case bindFailed
    case permissionsFailed
    case listenFailed
    case alreadyStarted
}

/// Rate-limits repeated fixed event words to at most once per window, reporting
/// the number skipped on the next emitted line. Real send lines (`phoneGo…`) always emit.
final class EventLogLimiter: @unchecked Sendable {
    private struct Bucket {
        var lastEmittedAt: ContinuousClock.Instant
        var skipped: Int
    }

    private let now: @Sendable () -> ContinuousClock.Instant
    private let interval: Duration
    private let emit: @Sendable (String) -> Void
    private let buckets = OSAllocatedUnfairLock<[String: Bucket]>(initialState: [:])

    init(
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        interval: Duration = .seconds(10),
        emit: @escaping @Sendable (String) -> Void
    ) {
        self.now = now
        self.interval = interval
        self.emit = emit
    }

    func log(_ word: String) {
        if word.hasPrefix("phoneGo") {
            emit(word)
            return
        }
        let current = now()
        let lineToEmit: String? = buckets.withLock { map in
            if var bucket = map[word] {
                if current < bucket.lastEmittedAt + interval {
                    bucket.skipped += 1
                    map[word] = bucket
                    return nil
                }
                let skipped = bucket.skipped
                map[word] = Bucket(lastEmittedAt: current, skipped: 0)
                return skipped > 0 ? "\(word) skipped=\(skipped)" : word
            }
            map[word] = Bucket(lastEmittedAt: current, skipped: 0)
            return word
        }
        if let lineToEmit {
            emit(lineToEmit)
        }
    }
}

/// Private local Unix socket serving strict single-line JSON commands from the control account.
final class ControlSocket: @unchecked Sendable {
    private static let umaskLock = NSLock()

    typealias PeerUIDResolver = @Sendable (Int32) -> uid_t?
    typealias CommandHandler = @Sendable (SocketCommand) async -> SocketResponse

    static let defaultPeerUID: PeerUIDResolver = { fd in
        var uid: uid_t = 0
        var gid: gid_t = 0
        guard getpeereid(fd, &uid, &gid) == 0 else { return nil }
        return uid
    }

    let socketPath: String
    private let config: ControlSocketConfig
    private let schedule: TurnTimerScheduler
    private let peerUID: PeerUIDResolver
    private let logLimiter: EventLogLimiter
    private let handler: CommandHandler

    private let queue = DispatchQueue(label: "hafa.tv.control-socket", qos: .utility)
    private let stoppingFlag = OSAllocatedUnfairLock<Bool>(initialState: false)
    private var started = false
    private var stopped = false
    private var listenFD: Int32 = -1
    private var acceptSource: DispatchSourceRead?
    private var nextConnectionID: UInt64 = 0
    private var connections: [UInt64: ClientConnection] = [:]

    init(
        config: ControlSocketConfig,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        schedule: @escaping TurnTimerScheduler = TurnGate.defaultScheduler,
        peerUID: @escaping PeerUIDResolver = ControlSocket.defaultPeerUID,
        log: @escaping @Sendable (String) -> Void = log,
        handler: @escaping CommandHandler
    ) {
        self.config = config
        self.socketPath = config.statusDir + "/" + ControlSocketLimits.socketName
        self.schedule = schedule
        self.peerUID = peerUID
        self.logLimiter = EventLogLimiter(now: now, emit: log)
        self.handler = handler
    }

    private func emitLog(_ word: String) {
        logLimiter.log(word)
    }

    deinit {
        stop()
    }

    var activeConnectionCount: Int {
        queue.sync { connections.count }
    }

    func start() throws {
        try queue.sync {
            guard !started, !stopped else { throw ControlSocketError.alreadyStarted }
            let fd = try bindSocket()
            listenFD = fd

            let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
            source.setEventHandler { [weak self] in
                self?.acceptPending()
            }
            source.setCancelHandler {
                Darwin.close(fd)
            }
            acceptSource = source
            started = true
            source.resume()
            emitLog("controlSocketStarted")
        }
    }

    func stop() {
        stoppingFlag.withLock { $0 = true }
        queue.sync {
            guard !stopped else { return }
            stopped = true
            let wasStarted = started
            started = false

            if let source = acceptSource {
                acceptSource = nil
                listenFD = -1
                source.cancel()
            } else if listenFD >= 0 {
                Darwin.close(listenFD)
                listenFD = -1
            }

            let active = Array(connections.values)
            connections.removeAll()
            for conn in active {
                conn.close()
            }

            if wasStarted {
                unlinkOwnedSocket()
                emitLog("controlSocketStopped")
            }
        }
        // Drain any pending cancel handlers scheduled on the serial socket queue.
        queue.sync {}
    }

    // MARK: - Strict Command Parsing

    static func parseCommand(_ line: Data) -> SocketCommand? {
        guard !line.isEmpty, line.count <= ControlSocketLimits.maxRequestBytes else { return nil }
        // Printable ASCII only, and refuse any backslash so JSON escapes cannot sneak past strict matching.
        guard line.allSatisfy({ (0x20...0x7e).contains($0) && $0 != 0x5c }) else { return nil }
        guard let object = try? JSONSerialization.jsonObject(with: line),
              let fields = object as? [String: Any],
              !fields.isEmpty else {
            return nil
        }
        // Reject duplicate keys, trailing commas, and nested structures in flat command objects.
        guard validateFlatObjectStructure(in: line, expectedKeys: fields.count) else { return nil }
        guard let command = fields["command"] as? String else { return nil }

        switch command {
        case "state":
            guard Set(fields.keys) == ["command"] else { return nil }
            return .state

        case "ask":
            guard Set(fields.keys) == ["command", "what"],
                  let rawWhat = fields["what"] as? String,
                  let action = PhoneAction(rawValue: rawWhat) else {
                return nil
            }
            return .ask(what: action)

        case "go":
            guard Set(fields.keys) == ["command", "ticket"],
                  let ticket = fields["ticket"] as? String,
                  PhoneActions.isValidTicketID(ticket) else {
                return nil
            }
            return .go(ticket: ticket)

        case "pause":
            guard Set(fields.keys) == ["command", "minutes"],
                  let number = fields["minutes"] as? NSNumber,
                  CFGetTypeID(number) != CFBooleanGetTypeID(),
                  !CFNumberIsFloatType(number),
                  let minutes = PhonePauseMinutes(rawValue: Int(number.int64Value)),
                  Int64(minutes.rawValue) == number.int64Value else {
                return nil
            }
            return .pause(minutes: minutes)

        case "resume":
            guard Set(fields.keys) == ["command"] else { return nil }
            return .resume

        case "key":
            guard Set(fields.keys) == ["command", "key"],
                  let rawKey = fields["key"] as? String,
                  let key = RemoteKey(rawValue: rawKey) else {
                return nil
            }
            return .key(key)

        default:
            return nil
        }
    }

    private static func validateFlatObjectStructure(in data: Data, expectedKeys: Int) -> Bool {
        var inString = false
        var depth = 0
        var sawOpen = false
        var closedTop = false
        var colons = 0
        var commas = 0
        var lastNonSpace: UInt8?
        for byte in data {
            if inString {
                if byte == 0x22 { // quote (backslashes already rejected)
                    inString = false
                    lastNonSpace = byte
                }
                continue
            }
            if byte == 0x20 { continue } // space
            if closedTop { return false }
            switch byte {
            case 0x22: // "
                guard depth == 1 else { return false }
                inString = true
            case 0x7b: // {
                guard !sawOpen, depth == 0 else { return false }
                sawOpen = true
                depth = 1
            case 0x7d: // }
                guard depth == 1, lastNonSpace != 0x2c else { return false }
                depth = 0
                closedTop = true
            case 0x5b, 0x5d: // [ ]
                return false
            case 0x3a: // :
                guard depth == 1 else { return false }
                colons += 1
            case 0x2c: // ,
                guard depth == 1, lastNonSpace != 0x7b, lastNonSpace != 0x2c else { return false }
                commas += 1
            default:
                guard depth == 1 else { return false }
            }
            lastNonSpace = byte
        }
        return !inString && sawOpen && closedTop && depth == 0 &&
            colons == expectedKeys && commas == expectedKeys - 1
    }

    // MARK: - Socket Directory Checks & Bind

    private func openVerifiedStatusDirectory() throws -> Int32 {
        guard let resolved = realpath(config.statusDir, nil) else {
            throw ControlSocketError.invalidDirectory
        }
        defer { free(resolved) }
        guard String(cString: resolved) == config.statusDir else {
            throw ControlSocketError.invalidDirectory
        }
        let dfd = open(config.statusDir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard dfd >= 0 else { throw ControlSocketError.invalidDirectory }

        var info = stat()
        guard fstat(dfd, &info) == 0,
              (info.st_mode & S_IFMT) == S_IFDIR,
              info.st_uid == config.ownerUID,
              info.st_gid == config.sharedGID,
              (info.st_mode & 0o7777) == 0o750,
              Self.noExtendedACL(fd: dfd) else {
            Darwin.close(dfd)
            throw ControlSocketError.invalidDirectory
        }
        return dfd
    }

    private static func noExtendedACL(fd: Int32) -> Bool {
        guard let acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED) else {
            return errno == ENOENT
        }
        defer { acl_free(UnsafeMutableRawPointer(acl)) }
        var entry: acl_entry_t?
        return acl_get_entry(acl, ACL_FIRST_ENTRY.rawValue, &entry) != 0 && errno == EINVAL
    }

    private func bindSocket() throws -> Int32 {
        var addr = sockaddr_un()
        let maxPathBytes = MemoryLayout.size(ofValue: addr.sun_path) - 1
        let pathUTF8 = Array(socketPath.utf8)
        guard !pathUTF8.isEmpty, pathUTF8.count <= maxPathBytes, !pathUTF8.contains(0) else {
            throw ControlSocketError.pathTooLong
        }

        let dfd = try openVerifiedStatusDirectory()
        defer { Darwin.close(dfd) }

        var existing = stat()
        if fstatat(dfd, ControlSocketLimits.socketName, &existing, AT_SYMLINK_NOFOLLOW) == 0 {
            guard (existing.st_mode & S_IFMT) == S_IFSOCK,
                  existing.st_uid == config.ownerUID else {
                throw ControlSocketError.leftoverNotSocket
            }
            guard unlinkat(dfd, ControlSocketLimits.socketName, 0) == 0 else {
                throw ControlSocketError.bindFailed
            }
        } else if errno != ENOENT {
            throw ControlSocketError.invalidDirectory
        }

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw ControlSocketError.bindFailed }

        var keepFD = false
        defer {
            if !keepFD {
                Darwin.close(fd)
            }
        }

        guard Self.configureSocketOptions(fd) else {
            throw ControlSocketError.bindFailed
        }

        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            for i in 0..<pathUTF8.count {
                raw[i] = pathUTF8[i]
            }
            raw[pathUTF8.count] = 0
        }

        let bound: Int32 = Self.umaskLock.withLock {
            let previous = umask(0o077)
            defer { umask(previous) }
            return withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
                }
            }
        }
        guard bound == 0 else { throw ControlSocketError.bindFailed }

        var created = stat()
        guard fstatat(dfd, ControlSocketLimits.socketName, &created, AT_SYMLINK_NOFOLLOW) == 0,
              (created.st_mode & S_IFMT) == S_IFSOCK,
              created.st_uid == config.ownerUID else {
            throw ControlSocketError.permissionsFailed
        }

        guard fchownat(dfd, ControlSocketLimits.socketName, uid_t(bitPattern: -1), config.sharedGID, AT_SYMLINK_NOFOLLOW) == 0,
              fchmodat(dfd, ControlSocketLimits.socketName, 0o660, AT_SYMLINK_NOFOLLOW) == 0 else {
            _ = unlinkat(dfd, ControlSocketLimits.socketName, 0)
            throw ControlSocketError.permissionsFailed
        }

        var verified = stat()
        guard fstatat(dfd, ControlSocketLimits.socketName, &verified, AT_SYMLINK_NOFOLLOW) == 0,
              (verified.st_mode & S_IFMT) == S_IFSOCK,
              verified.st_uid == config.ownerUID,
              verified.st_gid == config.sharedGID,
              (verified.st_mode & 0o7777) == 0o660 else {
            _ = unlinkat(dfd, ControlSocketLimits.socketName, 0)
            throw ControlSocketError.permissionsFailed
        }

        guard Darwin.listen(fd, ControlSocketLimits.listenBacklog) == 0 else {
            _ = unlinkat(dfd, ControlSocketLimits.socketName, 0)
            throw ControlSocketError.listenFailed
        }

        keepFD = true
        return fd
    }

    private func unlinkOwnedSocket() {
        guard let dfd = try? openVerifiedStatusDirectory() else { return }
        defer { Darwin.close(dfd) }
        var info = stat()
        guard fstatat(dfd, ControlSocketLimits.socketName, &info, AT_SYMLINK_NOFOLLOW) == 0,
              (info.st_mode & S_IFMT) == S_IFSOCK,
              info.st_uid == config.ownerUID else {
            return
        }
        _ = unlinkat(dfd, ControlSocketLimits.socketName, 0)
    }

    private static func configureSocketOptions(_ fd: Int32) -> Bool {
        var yes: Int32 = 1
        guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size)) == 0 else {
            return false
        }
        let fdFlags = fcntl(fd, F_GETFD)
        guard fdFlags >= 0, fcntl(fd, F_SETFD, fdFlags | FD_CLOEXEC) == 0 else {
            return false
        }
        let flFlags = fcntl(fd, F_GETFL)
        guard flFlags >= 0, fcntl(fd, F_SETFL, flFlags | O_NONBLOCK) == 0 else {
            return false
        }
        return true
    }

    // MARK: - Accept & Connection Management (serial socket queue)

    private func acceptPending() {
        guard started, !stopped, listenFD >= 0 else { return }
        var accepted = 0
        while accepted < 16 && !stoppingFlag.withLock({ $0 }) {
            let clientFD = Darwin.accept(listenFD, nil, nil)
            if clientFD < 0 {
                if errno == EINTR { continue }
                return
            }
            accepted += 1

            guard Self.configureSocketOptions(clientFD) else {
                Darwin.close(clientFD)
                continue
            }

            guard let callerUID = peerUID(clientFD), callerUID == config.allowedUID else {
                emitLog("controlSocketRejectedPeer")
                Darwin.close(clientFD)
                continue
            }

            guard connections.count < ControlSocketLimits.maxConnections else {
                emitLog("controlSocketLimitReached")
                Darwin.close(clientFD)
                continue
            }

            nextConnectionID += 1
            let connID = nextConnectionID
            let conn = ClientConnection(
                id: connID,
                fd: clientFD,
                queue: queue,
                schedule: schedule,
                handler: handler,
                onClosed: { [weak self] id in
                    self?.connections.removeValue(forKey: id)
                }
            )
            connections[connID] = conn
            conn.start()
        }
    }

    // MARK: - Per-Connection State Machine (all fd operations on `queue`)

    private final class ClientConnection: @unchecked Sendable {
        let id: UInt64
        private let fd: Int32
        private let queue: DispatchQueue
        private let schedule: TurnTimerScheduler
        private let handler: CommandHandler
        private let onClosed: (UInt64) -> Void

        private var closed = false
        private var fdClosed = false
        private var activeSources = 0
        private var readSource: DispatchSourceRead?
        private var writeSource: DispatchSourceWrite?
        private var timeoutHandle: (any TurnTimerHandle)?
        private var handlerTask: Task<Void, Never>?
        private var readBuffer = Data()
        private var writeBuffer = Data()
        private var writeOffset = 0

        init(
            id: UInt64,
            fd: Int32,
            queue: DispatchQueue,
            schedule: @escaping TurnTimerScheduler,
            handler: @escaping CommandHandler,
            onClosed: @escaping (UInt64) -> Void
        ) {
            self.id = id
            self.fd = fd
            self.queue = queue
            self.schedule = schedule
            self.handler = handler
            self.onClosed = onClosed
        }

        func start() {
            armTimeout(ControlSocketLimits.readTimeout)
            let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
            activeSources += 1
            source.setEventHandler { [weak self] in
                self?.handleReadable()
            }
            source.setCancelHandler {
                self.sourceDidCancel()
            }
            readSource = source
            source.resume()
        }

        func close() {
            guard !closed else { return }
            closed = true
            timeoutHandle?.cancel()
            timeoutHandle = nil
            handlerTask?.cancel()
            handlerTask = nil

            if let rs = readSource {
                readSource = nil
                rs.cancel()
            }
            if let ws = writeSource {
                writeSource = nil
                ws.cancel()
            }

            if activeSources == 0, !fdClosed {
                fdClosed = true
                Darwin.close(fd)
            }
            onClosed(id)
        }

        private func sourceDidCancel() {
            activeSources -= 1
            if closed, activeSources == 0, !fdClosed {
                fdClosed = true
                Darwin.close(fd)
            }
        }

        private func armTimeout(_ duration: Duration) {
            timeoutHandle?.cancel()
            timeoutHandle = schedule(duration) { [weak self] in
                guard let self else { return }
                self.queue.async { [weak self] in
                    self?.close()
                }
            }
        }

        private func handleReadable() {
            guard !closed else { return }
            var chunk = [UInt8](repeating: 0, count: 1024)
            while true {
                let n = Darwin.read(fd, &chunk, chunk.count)
                if n > 0 {
                    readBuffer.append(contentsOf: chunk[0..<n])
                    if let newline = readBuffer.firstIndex(of: 0x0a) {
                        guard newline < ControlSocketLimits.maxRequestBytes,
                              newline + 1 == readBuffer.count else {
                            close()
                            return
                        }
                        let line = Data(readBuffer[0..<newline])
                        finishReading(line: line)
                        return
                    }
                    if readBuffer.count >= ControlSocketLimits.maxRequestBytes {
                        close()
                        return
                    }
                } else if n == 0 {
                    close()
                    return
                } else {
                    if errno == EINTR { continue }
                    if errno == EAGAIN || errno == EWOULDBLOCK { return }
                    close()
                    return
                }
            }
        }

        private func finishReading(line: Data) {
            timeoutHandle?.cancel()
            timeoutHandle = nil
            if let rs = readSource {
                readSource = nil
                rs.cancel()
            }

            guard let command = ControlSocket.parseCommand(line) else {
                close()
                return
            }

            let commandHandler = handler
            handlerTask = Task(priority: .utility) { [weak self] in
                let response = await commandHandler(command)
                let encoded = try? response.encodedLine()
                guard let self else { return }
                self.queue.async { [weak self] in
                    self?.beginWrite(encoded)
                }
            }
        }

        private func beginWrite(_ data: Data?) {
            guard !closed else { return }
            guard let data, !data.isEmpty, data.count <= ControlSocketLimits.maxResponseBytes else {
                close()
                return
            }
            writeBuffer = data
            writeOffset = 0
            armTimeout(ControlSocketLimits.writeTimeout)
            if tryFlushWrite() {
                close()
                return
            }
            guard !closed else { return }
            let source = DispatchSource.makeWriteSource(fileDescriptor: fd, queue: queue)
            activeSources += 1
            source.setEventHandler { [weak self] in
                guard let self, !self.closed else { return }
                if self.tryFlushWrite() {
                    self.close()
                }
            }
            source.setCancelHandler {
                self.sourceDidCancel()
            }
            writeSource = source
            source.resume()
        }

        private func tryFlushWrite() -> Bool {
            while writeOffset < writeBuffer.count {
                let written: Int = writeBuffer.withUnsafeBytes { raw in
                    let base = raw.baseAddress!.advanced(by: writeOffset)
                    return Darwin.write(fd, base, writeBuffer.count - writeOffset)
                }
                if written > 0 {
                    writeOffset += written
                } else if written < 0 {
                    if errno == EINTR { continue }
                    if errno == EAGAIN || errno == EWOULDBLOCK { return false }
                    close()
                    return false
                } else {
                    close()
                    return false
                }
            }
            return true
        }
    }
}
