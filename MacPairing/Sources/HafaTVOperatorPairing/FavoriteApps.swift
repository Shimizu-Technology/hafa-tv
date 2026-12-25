import Foundation
import HafaTVPairing

/// What the private apps file holds for the TV the operator verified.
package enum FavoriteAppsStatus: Equatable, Sendable {
    /// No file yet, or nothing recorded for this TV.
    case empty
    /// Recorded apps for this TV and firmware. Others stay off.
    case recorded
    /// The file names another TV, or this TV with another certificate. Nothing from it is used.
    case otherTV
    /// The TV's firmware changed since recording. Record again.
    case otherFirmware
    /// The file could not be read or failed validation. Nothing from it is used.
    case invalid
}

/// What one recording attempt found. Copy only: no identifier or address reaches the window.
public enum FavoriteRecordOutcome: Equatable, Sendable {
    /// Saved. `address` says the app opens through a fixed address the TV reported.
    case recorded(String, address: Bool)
    /// The TV reports no app open.
    case noApp
    /// The TV shows the launcher, Jellyfin or another page in the shared web runtime.
    case launcher
    /// The TV's answer was not one valid app. Nothing was saved.
    case unreadable
    /// The open app is already saved for another favorite. Nothing was saved.
    case sameAs(String)
    /// The read failed. The TV connection may have ended; check the TV again.
    case readFailed
    /// The pairing was refused. Forget and pair again.
    case pairingEnded
    /// This Mac could not save the private apps file.
    case saveFailed
}

/// What the window may show about recorded apps. Names only.
public struct FavoriteAppsSummary: Equatable, Sendable {
    /// Apps the current verification can open.
    public let active: [String]
    /// Apps saved since this TV was checked. They take effect after checking the TV again.
    public let saved: [String]
    /// False when the TV reported no usable firmware. No app can be recorded or opened.
    public let available: Bool
    public let status: String
}

/// The verified TV's registry: recorded apps only, bound to its identity and firmware.
package struct FavoriteAppsContext: Sendable, PrivateValue {
    package let registry: VerifiedNativeAppRegistry
    package let status: FavoriteAppsStatus
    /// The same for the file with the later apps. Trouble with it turns only those apps off.
    package let moreStatus: FavoriteAppsStatus
    package init(registry: VerifiedNativeAppRegistry, status: FavoriteAppsStatus,
                 moreStatus: FavoriteAppsStatus = .empty) {
        self.registry = registry
        self.status = status
        self.moreStatus = moreStatus
    }
    package var recorded: Set<NativeApp> { Set(NativeApp.allCases.filter { registry.mapping(for: $0) != nil }) }
}

/// The private file of apps recorded on this Mac from the TV's own readback.
///
/// Shape (one TV per file):
/// `{"v":1,"tv":"<64 hex>","firmware":"<id>","apps":{"YouTube":{"appId":"…","namespace":5}, …}}`
/// An app may also carry `"message"`, the fixed address the TV reported for it. Nothing here is
/// typed by a person, read from a page or received from the child. Launch and readback use the
/// recorded identifier. An app whose slot collides with the launcher runtime or another app stays off.
///
/// A program from before Paramount+ and Starz refuses a whole `Apps.json` that names an app it
/// doesn't know, and then doesn't start its service. So `Apps.json` holds only the apps that program
/// knows. The later ones are in `MoreApps.json` beside it, in the same shape, which it never opens.
package struct FavoriteAppsSource: Sendable {
    package static let fileLimit = 16 * 1024
    /// The apps in `MoreApps.json`. An app added after these goes here too, only once no program
    /// that doesn't know it can come back. Otherwise it needs a file of its own.
    package static let moreApps: Set<NativeApp> = [.paramountPlus, .starz]
    static let firstApps = Set(NativeApp.allCases).subtracting(moreApps)
    package let launcher: FixedLauncher
    package let file: URL
    package var moreFile: URL { file.deletingLastPathComponent().appendingPathComponent("MoreApps.json") }

    package init(launcher: FixedLauncher, file: URL) {
        self.launcher = launcher
        self.file = file
    }

    /// `~/Library/Application Support/Hafa TV/Apps.json` for the effective account.
    package static func defaultFile(home: URL) -> URL {
        home.appendingPathComponent("Library/Application Support/Hafa TV/Apps.json")
    }

    /// The launcher's web runtime. It is never a recorded app.
    package static func runtime() throws -> [VizioAppIdentifier] {
        [try VizioAppIdentifier(appID: FixedLauncher.appID, namespace: FixedLauncher.namespace)]
    }

    /// Nil only when the TV reported no usable firmware. Without it no app can be read or opened.
    package func context(for candidate: PairingCandidate) -> FavoriteAppsContext? {
        guard let firmware = candidate.firmware else { return nil }
        return context(target: candidate.target, firmware: firmware)
    }

    package func context(target: Target, firmware: String) -> FavoriteAppsContext? {
        func data(_ loaded: Loaded) -> Data? {
            switch loaded {
            case .missing: nil
            case .data(let data): data
            case .failed: Data("unreadable".utf8)
            }
        }
        return Self.context(target: target, firmware: firmware, data: data(load(file)), more: data(load(moreFile)))
    }

    private static func contents(of data: Data?, holding known: Set<NativeApp>, target: Target,
                                 firmware: String) -> (FavoriteAppsStatus, [NativeApp: VizioAppIdentifier]) {
        guard let data else { return (.empty, [:]) }
        guard let file = parse(data, holding: known) else { return (.invalid, [:]) }
        guard file.tv == target.appsBinding else { return (.otherTV, [:]) }
        guard file.firmware == firmware else { return (.otherFirmware, [:]) }
        return (file.apps.isEmpty ? .empty : .recorded, file.apps)
    }

    package static func context(target: Target, firmware: String, data: Data?,
                                more: Data? = nil) -> FavoriteAppsContext? {
        guard let runtime = try? runtime() else { return nil }
        let (status, first) = contents(of: data, holding: firstApps, target: target, firmware: firmware)
        let (moreStatus, later) = contents(of: more, holding: moreApps, target: target, firmware: firmware)
        var apps = first.merging(later) { mine, _ in mine }
        // Apps that share a slot are ambiguous: every claimant stays off. Then add the rest one
        // at a time, so an entry the registry refuses (for example the runtime's slot) turns only itself off.
        var claims: [VizioAppIdentifier.Slot: Int] = [:]
        for identifier in apps.values { claims[identifier.slot, default: 0] += 1 }
        apps = apps.filter { claims[$0.value.slot] == 1 }
        var mappings: [NativeApp: VerifiedNativeAppMapping] = [:]
        var registry = try? VerifiedNativeAppRegistry(target: target, firmware: firmware, runtime: runtime, mappings: [:])
        for app in NativeApp.allCases {
            guard let identifier = apps[app],
                  let mapping = try? VerifiedNativeAppMapping(firmware: firmware, launch: identifier, readback: [identifier])
            else { continue }
            var next = mappings
            next[app] = mapping
            if let candidate = try? VerifiedNativeAppRegistry(target: target, firmware: firmware,
                                                               runtime: runtime, mappings: next) {
                mappings = next
                registry = candidate
            }
        }
        guard let registry else { return nil }
        return FavoriteAppsContext(registry: registry, status: status, moreStatus: moreStatus)
    }

    /// The apps already saved for this TV and firmware.
    package func recorded(target: Target, firmware: String) -> [NativeApp: VizioAppIdentifier] {
        saved(in: file, holding: Self.firstApps, target: target, firmware: firmware)
            .merging(saved(in: moreFile, holding: Self.moreApps, target: target, firmware: firmware)) { mine, _ in mine }
    }

    private func saved(in file: URL, holding known: Set<NativeApp>, target: Target,
                       firmware: String) -> [NativeApp: VizioAppIdentifier] {
        guard case .data(let data) = load(file) else { return [:] }
        return Self.contents(of: data, holding: known, target: target, firmware: firmware).1
    }

    /// What one raw current-app read means for `app`, saving it when it is a usable app. The
    /// read must be the TV's own report with its address, never the canonicalized form.
    package func record(_ read: CurrentAppRead, as app: NativeApp, target: Target,
                        firmware: String) -> FavoriteRecordOutcome {
        switch read {
        case .reading(.app(let observed)):
            guard let runtime = try? Self.runtime(),
                  !runtime.contains(where: { $0.slot == observed.slot }),
                  observed.slot != VizioAppIdentifier.otherAddress.slot else { return .launcher }
            if let other = recorded(target: target, firmware: firmware)
                .first(where: { $0.key != app && $0.value.slot == observed.slot }) {
                return .sameAs(other.key.rawValue)
            }
            do { try save(app, as: observed, target: target, firmware: firmware) }
            catch { return .saveFailed }
            return .recorded(app.rawValue, address: observed.message != nil)
        case .reading(.none): return .noApp
        case .reading(.unknown): return .unreadable
        case .pairingRejected: return .pairingEnded
        case .failed: return .readFailed
        }
    }

    /// Records one app for this TV and firmware, keeping its other recorded apps. A file for a
    /// different TV or firmware is replaced. Owner-only, written atomically.
    package func save(_ app: NativeApp, as identifier: VizioAppIdentifier, target: Target, firmware: String) throws {
        let later = Self.moreApps.contains(app)
        let known = later ? Self.moreApps : Self.firstApps
        let file = later ? moreFile : self.file
        // A file that cannot be read now is never overwritten. Its recorded apps may still be fine.
        if case .failed = load(file) { throw PairingFailure.storageUnavailable }
        var apps = saved(in: file, holding: known, target: target, firmware: firmware)
        apps[app] = identifier
        let data = try Self.encode(tv: target.appsBinding, firmware: firmware, apps: apps)
        let directory = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        // Never write into a folder someone else owns or can write.
        var folder = stat()
        guard lstat(directory.path, &folder) == 0, Self.safeFolder(folder),
              Self.noExtendedAccess(acl_get_link_np(directory.path, ACL_TYPE_EXTENDED)) else {
            throw PairingFailure.storageUnavailable
        }
        let temporary = directory.appendingPathComponent(".Apps.\(UUID().uuidString).json")
        guard FileManager.default.createFile(atPath: temporary.path, contents: data,
                                             attributes: [.posixPermissions: 0o600]) else {
            throw PairingFailure.storageUnavailable
        }
        // rename(2) replaces the old file atomically, whether or not it exists.
        guard rename(temporary.path, file.path) == 0 else {
            try? FileManager.default.removeItem(at: temporary)
            throw PairingFailure.storageUnavailable
        }
    }

    enum Loaded {
        case missing
        case data(Data)
        /// Present but unreadable, oversized, not a regular file or a link. Never overwritten.
        case failed
    }

    /// Trusted only when this account owns the folder and the file, nobody else can write the
    /// folder, and nobody else can read or write the file. Read through one no-follow descriptor,
    /// so the checked file is the file read.
    func load(_ file: URL) -> Loaded {
        let directory = file.deletingLastPathComponent().path
        var folder = stat()
        if lstat(directory, &folder) != 0 { return errno == ENOENT ? .missing : .failed }
        guard Self.safeFolder(folder), Self.noExtendedAccess(acl_get_link_np(directory, ACL_TYPE_EXTENDED)) else {
            return .failed
        }
        let descriptor = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        if descriptor < 0 { return errno == ENOENT ? .missing : .failed }
        defer { close(descriptor) }
        var status = stat()
        guard fstat(descriptor, &status) == 0, (status.st_mode & S_IFMT) == S_IFREG,
              status.st_uid == geteuid(), (status.st_mode & 0o077) == 0,
              status.st_size <= Self.fileLimit,
              Self.noExtendedAccess(acl_get_fd_np(descriptor, ACL_TYPE_EXTENDED)) else { return .failed }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = read(descriptor, &buffer, buffer.count)
            if count == 0 { break }
            guard count > 0, data.count + count <= Self.fileLimit else { return .failed }
            data.append(contentsOf: buffer[0..<count])
        }
        return .data(data)
    }

    /// True only when there is no extended ACL entry, which could grant access the mode bits
    /// do not show. Any entry at all, or an unreadable ACL, fails.
    static func noExtendedAccess(_ acl: acl_t?) -> Bool {
        guard let acl else { return errno == ENOENT }
        defer { acl_free(UnsafeMutableRawPointer(acl)) }
        var entry: acl_entry_t?
        // Darwin reports an empty ACL as EINVAL. Any other answer, including an entry, fails.
        return acl_get_entry(acl, ACL_FIRST_ENTRY.rawValue, &entry) != 0 && errno == EINVAL
    }

    /// A real folder owned by this account that no one else can write.
    static func safeFolder(_ status: stat) -> Bool {
        (status.st_mode & S_IFMT) == S_IFDIR && status.st_uid == geteuid() && (status.st_mode & 0o022) == 0
    }

    struct File {
        let tv: String
        let firmware: String
        let apps: [NativeApp: VizioAppIdentifier]
    }

    /// Strict: exact keys, plain ASCII with no escapes, valid identifiers and addresses, only the apps that belong in this file.
    static func parse(_ data: Data, holding known: Set<NativeApp> = firstApps) -> File? {
        guard !data.isEmpty, data.count <= fileLimit,
              data.allSatisfy({ ((0x20...0x7e).contains($0) && $0 != 0x5c) || $0 == 0x0a }),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              Set(root.keys) == ["v", "tv", "firmware", "apps"],
              let version = root["v"] as? NSNumber, CFGetTypeID(version) == CFNumberGetTypeID(), version == 1,
              let tv = root["tv"] as? String, tv.utf8.count == 64,
              tv.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              let firmware = root["firmware"] as? String,
              let entries = root["apps"] as? [String: Any] else { return nil }
        var apps: [NativeApp: VizioAppIdentifier] = [:]
        for (name, value) in entries {
            guard let app = NativeApp(rawValue: name), known.contains(app), let fields = value as? [String: Any],
                  Set(fields.keys).isSubset(of: ["appId", "namespace", "message"]),
                  let appID = fields["appId"] as? String,
                  let namespace = fields["namespace"] as? NSNumber, CFGetTypeID(namespace) == CFNumberGetTypeID(),
                  let space = Int(exactly: namespace.doubleValue) else { return nil }
            let message: String?
            if fields.keys.contains("message") {
                guard let text = fields["message"] as? String else { return nil }
                message = text
            } else {
                message = nil
            }
            guard let identifier = try? VizioAppIdentifier(appID: appID, namespace: space, message: message) else {
                return nil
            }
            apps[app] = identifier
        }
        return File(tv: tv, firmware: firmware, apps: apps)
    }

    private struct AppWire: Encodable {
        let appId: String
        let namespace: Int
        let message: String?
    }

    private struct FileWire: Encodable {
        let v: Int
        let tv: String
        let firmware: String
        let apps: [String: AppWire]
    }

    static func encode(tv: String, firmware: String, apps: [NativeApp: VizioAppIdentifier]) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes, .prettyPrinted]
        var wire: [String: AppWire] = [:]
        for (app, id) in apps { wire[app.rawValue] = AppWire(appId: id.appID, namespace: id.namespace, message: id.message) }
        return try encoder.encode(FileWire(v: 1, tv: tv, firmware: firmware, apps: wire))
    }
}
