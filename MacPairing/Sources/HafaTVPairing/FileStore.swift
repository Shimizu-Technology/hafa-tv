import Darwin
import Foundation

/// Private local state for the single launchd account. All opens are relative to
/// a checked directory descriptor. Never follow links or repair unsafe modes.
package struct PrivateDirectory: Sendable, PrivateValue {
    package let url: URL
    private let owner: uid_t
    private let failure = PairingFailure.storageUnavailable

    package init(_ path: String, owner: uid_t = geteuid()) throws {
        url = URL(fileURLWithPath: path, isDirectory: true)
        self.owner = owner
        guard path.hasPrefix("/"), url.standardizedFileURL.path == path else { throw failure }
        try withFolder { _ in }
    }

    enum Handle { case folder, file, snapshot }

    func check(_ fd: Int32, as handle: Handle) throws {
        let folder = handle == .folder
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == owner,
              (info.st_mode & S_IFMT) == (folder ? S_IFDIR : S_IFREG),
              (info.st_mode & 0o7777) == (folder ? 0o700 : 0o600),
              // A concurrent rename or unlink can detach an open read-only
              // snapshot. Locks, writes and mutation checks need a live name.
              folder || info.st_nlink == 1 || (handle == .snapshot && info.st_nlink == 0) else { throw failure }
        guard let acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED) else {
            if errno == ENOENT { return }
            throw failure
        }
        defer { acl_free(UnsafeMutableRawPointer(acl)) }
        var entry: acl_entry_t?
        guard acl_get_entry(acl, ACL_FIRST_ENTRY.rawValue, &entry) != 0, errno == EINVAL else { throw failure }
    }

    private func withFolder<T>(_ operation: (Int32) throws -> T) throws -> T {
        let fd = open(url.path, O_DIRECTORY | O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw failure }
        defer { close(fd) }
        try check(fd, as: .folder)
        return try operation(fd)
    }

    private func existing(_ dir: Int32, _ name: String, as handle: Handle = .file) throws -> Int32? {
        guard !name.isEmpty, !name.contains("/"), !name.utf8.contains(0), name != ".", name != ".." else { throw failure }
        let fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        if fd < 0 && errno == ENOENT { return nil }
        guard fd >= 0 else { throw failure }
        do { try check(fd, as: handle) } catch { close(fd); throw error }
        return fd
    }

    package func data(_ name: String, limit: Int = 16384) throws -> Data? {
        try withFolder { dir in
            guard let fd = try existing(dir, name, as: .snapshot) else { return nil }
            defer { close(fd) }
            var bytes = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while true {
                let n = Darwin.read(fd, &buffer, buffer.count)
                if n == 0 { return bytes }
                guard n > 0, bytes.count + n <= limit else { throw failure }
                bytes.append(contentsOf: buffer.prefix(n))
            }
        }
    }

    package func load<T: Decodable>(_ name: String, as type: T.Type) throws -> T? {
        try data(name).map { try JSONDecoder().decode(type, from: $0) }
    }

    package func save<T: Encodable>(_ value: T, to name: String, insert: Bool = false) throws {
        try save(data: try JSONEncoder().encode(value), to: name, insert: insert)
    }

    package func save(data bytes: Data, to name: String, insert: Bool = false, replaceUnsafe: Bool = false) throws {
        try withFolder { dir in
            guard !name.isEmpty, !name.contains("/"), !name.utf8.contains(0), name != ".", name != ".." else {
                throw failure
            }
            if replaceUnsafe {
                guard !insert else { throw failure }
            } else if let old = try existing(dir, name) {
                close(old)
                if insert { throw failure }
            }
            let tmp = "." + UUID().uuidString
            let fd = openat(dir, tmp, O_EXCL | O_CREAT | O_WRONLY | O_CLOEXEC | O_NOFOLLOW, 0o600)
            guard fd >= 0 else { throw failure }
            defer { close(fd); unlinkat(dir, tmp, 0) }
            try check(fd, as: .file)
            try FileHandle(fileDescriptor: fd, closeOnDealloc: false).write(contentsOf: bytes)
            // Flush the contents before publishing, then persist the name change.
            guard fcntl(fd, F_FULLFSYNC) == 0,
                  renameatx_np(dir, tmp, dir, name, insert ? UInt32(RENAME_EXCL) : 0) == 0,
                  fsync(dir) == 0 else {
                throw failure
            }
        }
    }

    package func remove(_ name: String) throws {
        try withFolder { dir in
            guard let fd = try existing(dir, name) else { return }
            close(fd)
            guard unlinkat(dir, name, 0) == 0, fsync(dir) == 0 else { throw failure }
        }
    }

    /// Open the log after launchd drops privileges. Validate the opened
    /// descriptor before redirecting stderr or writing even one byte.
    package func openLog() throws -> FileHandle {
        try withFolder { parent in
            if mkdirat(parent, "logs", 0o700) != 0 && errno != EEXIST { throw failure }
            let logs = openat(parent, "logs", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard logs >= 0 else { throw failure }
            defer { close(logs) }
            try check(logs, as: .folder)
            let fd = openat(logs, "service.log", O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0o600)
            guard fd >= 0 else { throw failure }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            try check(fd, as: .file)
            return handle
        }
    }

    /// Keep the handle alive across the whole pairing, recording or daemon run.
    package func lock() throws -> FileHandle {
        try withFolder { dir in
            let fd = openat(dir, "owner.lock", O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0o600)
            guard fd >= 0 else { throw failure }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            try check(fd, as: .file)
            guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw PairingFailure.busy }
            return handle
        }
    }
}

package struct FilePairingStore: PairingStore {
    private struct Saved: Codable, PrivateValue {
        let account: String
        let entry: Entry
    }
    private let directory: PrivateDirectory
    private let file = "Pairing.json"

    package init(_ directory: PrivateDirectory) { self.directory = directory }
    private func saved() throws -> Saved? { try directory.load(file, as: Saved.self) }

    package func matches(_ target: Target) throws -> Bool {
        guard let value = try saved(), value.account == target.account else { return false }
        guard case .credential(let record) = value.entry, record.account == target.account,
              record.leafSHA256 == target.leafSHA256, record.model == target.model else {
            throw PairingFailure.forgetRequired
        }
        return true
    }

    // The coordinator serializes commands under the CLI's lifetime flock.
    // Process death releases the reservation. No temporary rejection marker
    // ever replaces a valid credential, and success never undoes a denial.
    func reserve(_ account: String) throws {
        guard case .credential = try read(account) else { throw PairingFailure.storageUnavailable }
    }
    func settle(_ account: String, saved: Entry, denied: Bool) throws {
        if denied { try replace(account, with: .blocked) }
    }

    package func block(_ target: Target) throws { try replace(target.account, with: .blocked) }

    package var paired: Bool {
        get throws {
            guard case .credential = try saved()?.entry else { return false }
            return true
        }
    }

    package func coordinator(
        launcher: FixedLauncher? = nil,
        registry: VerifiedNativeAppRegistry? = nil,
        gate: TurnGate? = nil
    ) -> PairingCoordinator {
        PairingCoordinator(store: self, launcher: launcher, nativeApps: registry, gate: gate)
    }

    func read(_ account: String) throws -> Entry? {
        guard let value = try saved(), value.account == account else { return nil }
        return value.entry
    }
    func insert(_ record: Record) throws {
        try directory.save(Saved(account: record.account, entry: .credential(record)), to: file, insert: true)
    }
    func replace(_ account: String, with entry: Entry) throws {
        guard try read(account) != nil else { throw PairingFailure.storageUnavailable }
        try directory.save(Saved(account: account, entry: entry), to: file)
    }
    func delete(_ account: String) throws {
        if try read(account) != nil { try directory.remove(file) }
    }
}
