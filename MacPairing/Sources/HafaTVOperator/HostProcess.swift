import Darwin
import Foundation

public enum ConfigurationError: Error, Equatable, Sendable {
    case missing, invalidPath, missingEnvironment
}

/// The packaged child's entry file. Each build names exactly one. Only the Stage A
/// fixed rehearsal selects fixed-rehearsal.mjs and only the Stage B Jellyfin operator
/// selects jellyfin-operator.mjs. Every other host runs operator.mjs.
public enum HostEntry: String, Sendable, CaseIterable {
    case rehearsal = "operator.mjs"
    case fixedRehearsal = "fixed-rehearsal.mjs"
    case jellyfin = "jellyfin-operator.mjs"
    /// The seven-favorite operator. Its child shares one pipe with the native bridge.
    case favorites = "favorites-operator.mjs"

    /// The complete child environment for this entry. Only Stage B adds the approved
    /// Jellyfin server and review. Every other entry keeps the original six keys.
    public var inherited: [String] {
        switch self {
        case .rehearsal, .fixedRehearsal: HostConfiguration.inherited
        case .jellyfin, .favorites: HostConfiguration.inherited + JellyfinSettings.keys
        }
    }
}

/// Trusted paths come from packaging, never from the operator or the page.
public struct HostConfiguration: Equatable, Sendable {
    public static let inherited = ["LOCAL", "TV", "NAME", "CERT", "KEY", "HOME"]
    public static let nodeKey = "HafaTVNodePath"
    /// The verified TV's opaque recovery binding. Supervised entries only, set per session by
    /// bound(to:). Never inherited, so a value in the app's own environment cannot replace it.
    public static let bindingKey = "TV_BINDING"

    public let node: URL
    public let script: URL
    public let environment: [String: String]

    public init(node: String, script: String, from environment: [String: String],
                entry: HostEntry = .rehearsal) throws(ConfigurationError) {
        let node = try Self.file(node)
        let script = try Self.file(script)
        guard script.lastPathComponent == entry.rawValue,
              FileManager.default.isExecutableFile(atPath: node.path) else { throw .invalidPath }
        var selected: [String: String] = [:]
        for key in entry.inherited {
            guard let value = environment[key], !value.isEmpty, value.utf8.count <= 4096,
                  !value.utf8.contains(0) else { throw .missingEnvironment }
            selected[key] = value
        }
        // Checked again here so no caller can hand the Stage B child an unapproved review.
        if entry == .jellyfin, !JellyfinSettings.valid(selected) { throw .missingEnvironment }
        // The favorites host needs the full review. The signed-out check stays in the Jellyfin build.
        if entry == .favorites, !JellyfinSettings.valid(selected) || JellyfinSettings.signedOutCheck(selected) {
            throw .missingEnvironment
        }
        self.node = node
        self.script = script
        self.environment = selected
    }

    /// Only an already validated, TV-bound favorites host can opt in.
    package func unattended(photos: String? = nil, icons: String,
                            published: String? = nil, status: String? = nil,
                            publishedUID: uid_t? = nil, sharedGID: gid_t? = nil,
                            gamesHost: String? = nil) throws -> HostConfiguration {
        func validSharedPath(_ path: String) -> Bool {
            guard path.hasPrefix("/"), !path.hasSuffix("/"), !path.utf8.contains(0),
                  path.utf8.count <= 4096, !path.contains("//") else { return false }
            return !path.split(separator: "/").contains { $0 == "." || $0 == ".." }
        }
        func validDNSName(_ host: String) -> Bool {
            let labels = host.split(separator: ".", omittingEmptySubsequences: false)
            guard (1...253).contains(host.utf8.count), labels.count >= 2,
                  let first = host.utf8.first, (97...122).contains(first),
                  labels.allSatisfy({ label in
                      (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-" &&
                          label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
                  }),
                  let last = labels.last, last != "localhost",
                  last.utf8.allSatisfy({ (97...122).contains($0) }) else {
                return false
            }
            return true
        }
        guard script.lastPathComponent == HostEntry.favorites.rawValue,
              environment[Self.bindingKey] != nil,
              icons.hasPrefix("/"), !icons.utf8.contains(0) else { throw ConfigurationError.invalidPath }
        var env = environment
        env["HAFA_HOME"] = "1"
        env["ICONS"] = icons
        if let published {
            guard validSharedPath(published), let publishedUID, let sharedGID else { throw ConfigurationError.invalidPath }
            env["PUBLISHED_PHOTOS"] = published
            env["PUBLISHED_UID"] = String(publishedUID)
            env["SHARED_GID"] = String(sharedGID)
            if let status {
                guard validSharedPath(status) else { throw ConfigurationError.invalidPath }
                env["STATUS_DIR"] = status
            }
        } else {
            guard status == nil,
                  let photos, photos.hasPrefix("/"), !photos.utf8.contains(0) else {
                throw ConfigurationError.invalidPath
            }
            env["PHOTOS"] = photos
        }
        if let gamesHost {
            guard validDNSName(gamesHost), gamesHost != environment["NAME"] else {
                throw ConfigurationError.invalidPath
            }
            env["GAMES_HOST"] = gamesHost
        }
        return HostConfiguration(node: node, script: script, environment: env)
    }

    init(node: URL, script: URL, environment: [String: String]) {
        self.node = node
        self.script = script
        self.environment = environment
    }

    /// A copy for one verified TV. Only the two supervised entries accept a binding, and only
    /// as 64 lowercase hex characters. Anything else returns nil and no child starts.
    public func bound(to binding: String) -> HostConfiguration? {
        guard [HostEntry.fixedRehearsal.rawValue, HostEntry.jellyfin.rawValue, HostEntry.favorites.rawValue]
                .contains(script.lastPathComponent),
              binding.utf8.count == 64,
              binding.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        var environment = self.environment
        environment[Self.bindingKey] = binding
        return HostConfiguration(node: node, script: script, environment: environment)
    }

    public static func packaged(bundle: Bundle = .main,
                                environment: [String: String] = ProcessInfo.processInfo.environment)
        throws(ConfigurationError) -> HostConfiguration {
        guard let node = bundle.object(forInfoDictionaryKey: nodeKey) as? String,
              let script = bundle.url(forResource: "operator", withExtension: "mjs")?.path else { throw .missing }
        return try HostConfiguration(node: node, script: script, from: environment)
    }

    /// Absolute, already normalized and a regular file after resolving symlinks.
    private static func file(_ path: String) throws(ConfigurationError) -> URL {
        guard path.hasPrefix("/"), !path.hasSuffix("/"),
              URL(fileURLWithPath: path).standardizedFileURL.path == path else { throw .invalidPath }
        let resolved = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        var directory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: resolved.path, isDirectory: &directory),
              !directory.boolValue else { throw .invalidPath }
        return resolved
    }
}

public enum HostOutput: Equatable, Sendable {
    case line(Data)
    case overflow
    case closed
}

/// The session talks to operator.mjs only through this seam.
public protocol HostChannel: AnyObject, Sendable {
    func launch() throws -> AsyncStream<HostOutput>
    /// False when the host can no longer receive. Never retried.
    func send(_ line: Data) -> Bool
    /// Idempotent. Closes stdin, then terminates the child if it outlives the grace period.
    func close() async
    /// True only after a normal zero-status exit.
    var exitedCleanly: Bool { get }
}

public extension HostChannel {
    var exitedCleanly: Bool { false }
}

public final class HostProcess: HostChannel, @unchecked Sendable {
    public static let grace = Duration.seconds(2)

    private let configuration: HostConfiguration
    private let lineLimit: Int
    private let rejectTruncated: Bool
    private let lock = NSLock()
    private var process: Process?
    private var input: FileHandle?
    private var launched = false
    private var cleanExit = false
    public var exitedCleanly: Bool { lock.withLock { cleanExit } }

    public init(_ configuration: HostConfiguration) {
        self.configuration = configuration
        self.lineLimit = HostEvent.lineLimit
        self.rejectTruncated = false
    }

    /// Package-internal opt-in for bounded multi-channel transports that need a different
    /// per-line ceiling or strict rejection of trailing bytes without a terminating LF.
    /// Public callers keep the default HostEvent.lineLimit (160) unchanged.
    package init(_ configuration: HostConfiguration, lineLimit: Int, rejectTruncated: Bool = false) {
        self.configuration = configuration
        self.lineLimit = max(1, lineLimit)
        self.rejectTruncated = rejectTruncated
    }

    public func launch() throws -> AsyncStream<HostOutput> {
        try lock.withLock {
            guard !launched else { throw ConfigurationError.invalidPath }
            launched = true
            // A write after the child exits must fail, not end this app.
            signal(SIGPIPE, SIG_IGN)
            let child = Process()
            child.executableURL = configuration.node
            child.arguments = [configuration.script.path]
            child.environment = configuration.environment
            child.currentDirectoryURL = configuration.script.deletingLastPathComponent()
            let stdin = Pipe(), stdout = Pipe()
            child.standardInput = stdin
            child.standardOutput = stdout
            // Diagnostics never reach the operator window or a log.
            child.standardError = FileHandle.nullDevice
            let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
            let reader = LineReader(continuation, limit: lineLimit, rejectTruncated: rejectTruncated)
            stdout.fileHandleForReading.readabilityHandler = { handle in
                let chunk = handle.availableData
                if !reader.consume(chunk) { handle.readabilityHandler = nil }
            }
            do { try child.run() }
            catch {
                stdout.fileHandleForReading.readabilityHandler = nil
                continuation.finish()
                throw error
            }
            process = child
            input = stdin.fileHandleForWriting
            return stream
        }
    }

    public func send(_ line: Data) -> Bool {
        lock.withLock {
            guard let input, process?.isRunning == true else { return false }
            do { try input.write(contentsOf: line); return true }
            catch { return false }
        }
    }

    public func close() async {
        let child: Process? = lock.withLock {
            try? input?.close()
            input = nil
            defer { process = nil }
            return process
        }
        guard let child else { return }
        if await exited(child, within: Self.grace) {
            let success = child.terminationReason == .exit && child.terminationStatus == 0
            lock.withLock { cleanExit = success }
            return
        }
        child.terminate()
        if await exited(child, within: Self.grace) { return }
        kill(child.processIdentifier, SIGKILL)
        _ = await exited(child, within: Self.grace)
    }

    private func exited(_ child: Process, within limit: Duration) async -> Bool {
        let end = ContinuousClock.now + limit
        while child.isRunning {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return true
    }
}

/// Splits stdout into bounded lines. An overlong line ends the stream.
final class LineReader: @unchecked Sendable {
    private let lock = NSLock()
    private let limit: Int
    private let rejectTruncated: Bool
    private var buffer = Data()
    private var done = false
    private let continuation: AsyncStream<HostOutput>.Continuation

    init(_ continuation: AsyncStream<HostOutput>.Continuation,
         limit: Int = HostEvent.lineLimit,
         rejectTruncated: Bool = false) {
        self.limit = max(1, limit)
        self.rejectTruncated = rejectTruncated
        self.continuation = continuation
    }

    /// Returns false once the stream has finished.
    func consume(_ chunk: Data) -> Bool {
        lock.withLock {
            guard !done else { return false }
            guard !chunk.isEmpty else {
                return finish(rejectTruncated && !buffer.isEmpty ? .overflow : .closed)
            }
            buffer.append(chunk)
            while let end = buffer.firstIndex(of: 0x0a) {
                let line = Data(buffer[buffer.startIndex..<end])
                buffer = Data(buffer[buffer.index(after: end)...])
                guard line.count <= limit else { return finish(.overflow) }
                continuation.yield(.line(line))
            }
            guard buffer.count <= limit else { return finish(.overflow) }
            return true
        }
    }

    private func finish(_ last: HostOutput) -> Bool {
        done = true
        buffer = Data()
        continuation.yield(last)
        continuation.finish()
        return false
    }
}
