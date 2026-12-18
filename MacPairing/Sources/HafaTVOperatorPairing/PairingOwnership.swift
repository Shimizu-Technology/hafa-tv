import Darwin
import Foundation

enum OwnershipError: Error { case occupied, unavailable }

/// One paired supervisor per local Mac account. Keep the descriptor through shutdown.
/// This is independent of the Node child's shorter-lived simulation journal.
final class PairingOwnership {
    private let descriptor: Int32

    static func acquire() throws -> PairingOwnership {
        let home = try accountHome()
        return try PairingOwnership(parent: home.appendingPathComponent("Library/Application Support"))
    }

    // Foundation home paths can be redirected per launch. Keychain scope follows the account.
    static func accountHome() throws -> URL {
        let uid = geteuid()
        var record = passwd()
        var result: UnsafeMutablePointer<passwd>?
        var buffer = [CChar](repeating: 0, count: 65536)
        return try buffer.withUnsafeMutableBufferPointer { bytes in
            guard getpwuid_r(uid, &record, bytes.baseAddress, bytes.count, &result) == 0,
                  result != nil, record.pw_uid == uid, let directory = record.pw_dir,
                  let path = String(validatingCString: directory), path.hasPrefix("/"), path != "/" else {
                throw OwnershipError.unavailable
            }
            return URL(fileURLWithPath: path, isDirectory: true)
        }
    }

    init(parent: URL) throws {
        let path = parent.appendingPathComponent("Hafa TV Pairing Owner").path
        guard mkdir(path, 0o700) == 0 || errno == EEXIST else { throw OwnershipError.unavailable }
        let fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw OwnershipError.unavailable }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == geteuid(), info.st_mode & 0o777 == 0o700 else {
            close(fd)
            throw OwnershipError.unavailable
        }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            let busy = errno == EWOULDBLOCK
            close(fd)
            throw busy ? OwnershipError.occupied : OwnershipError.unavailable
        }
        descriptor = fd
    }

    deinit {
        // Close alone waits for the last copy of this open file description.
        // Release ownership even if a concurrent child has not reached exec yet.
        while flock(descriptor, LOCK_UN) != 0 && errno == EINTR {}
        close(descriptor)
    }
}
