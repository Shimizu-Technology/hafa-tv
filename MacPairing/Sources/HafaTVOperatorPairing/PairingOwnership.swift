import Darwin
import Foundation

enum OwnershipError: Error { case occupied, unavailable }

/// One paired supervisor per local Mac account. Keep the descriptor through shutdown.
/// This is independent of the Node child's shorter-lived simulation journal.
final class PairingOwnership {
    private let descriptor: Int32

    static func acquire() throws -> PairingOwnership {
        // Resolve the signed-in account independently of the child's HOME setting.
        guard let home = FileManager.default.homeDirectory(forUser: NSUserName()) else {
            throw OwnershipError.unavailable
        }
        return try PairingOwnership(parent: home.appendingPathComponent("Library/Application Support"))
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

    deinit { close(descriptor) }
}
