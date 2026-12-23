import Darwin
import Foundation
import HafaTVOperator
import HafaTVPairing
import HafaTVOperatorPairing

/// Decoded representation of `phoneActions` in settings so an invalid shape
/// (anything other than an array of strings) never stops the service.
enum PhoneActionsSetting: Equatable, Sendable, PrivateValue {
    case absent
    case list([String])
    case invalid
}

struct Settings: Decodable, PrivateValue {
    let hostname, localAddress, certificate, key, jellyfinServer, reviewFile, stateDir: String

    let photosDir: String?
    let iconsDir: String?
    var iconFolder: String { iconsDir ?? stateDir + "/icons" }
    let publishedDir: String?
    let publishedOwner: String?
    let sharedGroup: String?
    let statusDir: String?
    let probePort: Int?
    let phoneActions: PhoneActionsSetting

    private enum CodingKeys: String, CodingKey {
        case hostname, localAddress, certificate, key, jellyfinServer, reviewFile, stateDir
        case photosDir, iconsDir, publishedDir, publishedOwner, sharedGroup, statusDir, probePort, phoneActions
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hostname = try c.decode(String.self, forKey: .hostname)
        localAddress = try c.decode(String.self, forKey: .localAddress)
        certificate = try c.decode(String.self, forKey: .certificate)
        key = try c.decode(String.self, forKey: .key)
        jellyfinServer = try c.decode(String.self, forKey: .jellyfinServer)
        reviewFile = try c.decode(String.self, forKey: .reviewFile)
        stateDir = try c.decode(String.self, forKey: .stateDir)
        photosDir = try c.decodeIfPresent(String.self, forKey: .photosDir)
        iconsDir = try c.decodeIfPresent(String.self, forKey: .iconsDir)
        publishedDir = try c.decodeIfPresent(String.self, forKey: .publishedDir)
        publishedOwner = try c.decodeIfPresent(String.self, forKey: .publishedOwner)
        sharedGroup = try c.decodeIfPresent(String.self, forKey: .sharedGroup)
        statusDir = try c.decodeIfPresent(String.self, forKey: .statusDir)
        probePort = try c.decodeIfPresent(Int.self, forKey: .probePort)
        if !c.contains(.phoneActions) || (try? c.decodeNil(forKey: .phoneActions)) == true {
            phoneActions = .absent
        } else if let words = try? c.decode([String].self, forKey: .phoneActions) {
            phoneActions = .list(words)
        } else {
            phoneActions = .invalid
        }
    }

    static func load(file: URL) throws -> Settings {
        let directory = try PrivateDirectory(file.deletingLastPathComponent().path)
        guard let values = try directory.load(file.lastPathComponent, as: Settings.self) else { throw HomeError.config }
        return values
    }
}

struct Configuration: Sendable, PrivateValue {
    let settings: Settings
    let state: PrivateDirectory
    let store: FilePairingStore
    let launcher: FixedLauncher
    let apps: FavoriteAppsSource
    let environment: [String: String]
    let assets: URL
    let publishedUID: uid_t?
    let sharedGID: gid_t?
    let phoneActions: [PhoneAction]
    let phoneActionsIgnored: Bool
    let node = "/opt/homebrew/bin/node"

    static func lookupUser(_ name: String) -> uid_t? {
        var record = passwd()
        var result: UnsafeMutablePointer<passwd>?
        var buffer = [CChar](repeating: 0, count: 4096)
        return buffer.withUnsafeMutableBufferPointer { bytes in
            guard getpwnam_r(name, &record, bytes.baseAddress, bytes.count, &result) == 0,
                  result != nil else { return nil }
            return record.pw_uid
        }
    }

    static func lookupGroup(_ name: String) -> gid_t? {
        var record = group()
        var result: UnsafeMutablePointer<group>?
        var buffer = [CChar](repeating: 0, count: 4096)
        return buffer.withUnsafeMutableBufferPointer { bytes in
            guard getgrnam_r(name, &record, bytes.baseAddress, bytes.count, &result) == 0,
                  result != nil else { return nil }
            return record.gr_gid
        }
    }

    private static func validSharedPath(_ path: String) -> Bool {
        guard path.hasPrefix("/"), !path.hasSuffix("/"), !path.utf8.contains(0),
              path.utf8.count <= 4096, !path.contains("//") else { return false }
        return !path.split(separator: "/").contains { $0 == "." || $0 == ".." }
    }

    private static func validAccountName(_ name: String) -> Bool {
        guard !name.isEmpty, name.utf8.count <= 255, name != ".", name != ".." else { return false }
        return name.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) ||
            byte == 45 || byte == 46 || byte == 95
        }
    }

    init(_ values: Settings, assets: URL,
         resolveUser: (String) -> uid_t? = Configuration.lookupUser,
         resolveGroup: (String) -> gid_t? = Configuration.lookupGroup) throws {
        guard JellyfinSettings.privateIPv4(values.localAddress) else { throw HomeError.config }
        settings = values
        self.assets = assets
        state = try PrivateDirectory(values.stateDir)
        store = FilePairingStore(state)
        launcher = try FixedLauncher(host: values.hostname)
        apps = FavoriteAppsSource(launcher: launcher, file: state.url.appendingPathComponent("Apps.json"))
        if let published = values.publishedDir {
            guard Self.validSharedPath(published),
                  let owner = values.publishedOwner, Self.validAccountName(owner),
                  let group = values.sharedGroup, Self.validAccountName(group),
                  let uid = resolveUser(owner),
                  let gid = resolveGroup(group) else { throw HomeError.config }
            if let status = values.statusDir {
                guard Self.validSharedPath(status) else { throw HomeError.config }
            }
            publishedUID = uid
            sharedGID = gid
        } else {
            guard values.statusDir == nil,
                  values.publishedOwner == nil,
                  values.sharedGroup == nil,
                  let photosDir = values.photosDir else { throw HomeError.config }
            _ = try PrivateDirectory(photosDir)
            publishedUID = nil
            sharedGID = nil
        }
        switch values.phoneActions {
        case .absent:
            phoneActions = []
            phoneActionsIgnored = false
        case .invalid:
            phoneActions = []
            phoneActionsIgnored = true
        case .list(let rawList):
            var parsedActions: [PhoneAction] = []
            var seenActions: Set<PhoneAction> = []
            var invalidEntry = false
            for raw in rawList {
                guard let action = PhoneAction(rawValue: raw), seenActions.insert(action).inserted else {
                    invalidEntry = true
                    break
                }
                parsedActions.append(action)
            }
            if invalidEntry {
                phoneActions = []
                phoneActionsIgnored = true
            } else {
                phoneActions = parsedActions
                phoneActionsIgnored = false
            }
        }
        let review = URL(fileURLWithPath: values.reviewFile)
        guard values.iconFolder.hasPrefix("/"), !values.iconFolder.utf8.contains(0),
              values.reviewFile.hasPrefix("/"), values.certificate.hasPrefix("/"), values.key.hasPrefix("/"),
              let data = try PrivateDirectory(review.deletingLastPathComponent().path).data(review.lastPathComponent, limit: 1024),
              let text = String(data: data, encoding: .utf8), JellyfinSettings.approvedReview(text) else { throw HomeError.config }
        environment = ["NAME": values.hostname, "CERT": values.certificate, "KEY": values.key,
                       "LOCAL": values.localAddress, "JELLYFIN": values.jellyfinServer,
                       "JELLYFIN_REVIEW": text, "HOME": values.stateDir]
        guard JellyfinSettings.valid(environment) else { throw HomeError.config }
    }

    func validate() throws {
        _ = try ProbePreflight.validateProbePort(settings.probePort)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: node)
        process.currentDirectoryURL = assets
        process.environment = environment
        process.arguments = ["--input-type=module", "-e",
            "import './favorites-operator.mjs'; import {homeTLS} from './home-tls.mjs'; homeTLS(process.env)"]
        process.standardError = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw HomeError.config }
    }

    func host(for address: String, target: Target) throws -> HostConfiguration {
        guard address != settings.localAddress, address != settings.jellyfinServer else { throw HomeError.config }
        var env = environment
        env["TV"] = address
        let base = try HostConfiguration(node: node, script: assets.appendingPathComponent("favorites-operator.mjs").path,
                                         from: env, entry: .favorites)
        guard let bound = base.bound(to: target.recoveryBinding) else { throw HomeError.config }
        return try bound.unattended(photos: settings.publishedDir == nil ? settings.photosDir : nil,
                                    icons: settings.iconFolder,
                                    published: settings.publishedDir, status: settings.statusDir,
                                    publishedUID: publishedUID, sharedGID: sharedGID)
    }

    func probeHost(for address: String, target: Target, homeOverride: String, probeURL: String) throws -> HostConfiguration {
        guard address != settings.localAddress, address != settings.jellyfinServer else { throw HomeError.config }
        var env = environment
        env["TV"] = address
        let base = try HostConfiguration(node: node, script: assets.appendingPathComponent("favorites-operator.mjs").path,
                                         from: env, entry: .favorites)
        guard let bound = base.bound(to: target.recoveryBinding) else { throw HomeError.config }
        return try bound.unattended(photos: settings.publishedDir == nil ? settings.photosDir : nil,
                                    icons: settings.iconFolder,
                                    published: settings.publishedDir, status: nil,
                                    publishedUID: publishedUID, sharedGID: sharedGID,
                                    homeOverride: homeOverride, probeURL: probeURL)
    }

    /// True if Turn.json, the supervised recovery journal, or Action.json in `stateDir` holds an
    /// unfinished, unreadable, or corrupt entry that must not be overwritten.
    static func hasUnfinishedJournal(in stateDir: String) -> Bool {
        let turnFile = URL(fileURLWithPath: stateDir).appendingPathComponent("Turn.json")
        var tInfo = stat()
        if lstat(turnFile.path, &tInfo) == 0 {
            guard (tInfo.st_mode & S_IFMT) == S_IFREG,
                  let data = try? Data(contentsOf: turnFile),
                  let decoded = TurnFile.decoded(from: data) else {
                return true
            }
            if decoded.turn?.step == .sending {
                return true
            }
        } else if errno != ENOENT {
            return true
        }
        let supervised = URL(fileURLWithPath: stateDir)
            .appendingPathComponent("Library/Application Support/Hafa TV/Supervised")
        for name in ["recovery.json", "recovery.previous"] {
            let file = supervised.appendingPathComponent(name)
            var info = stat()
            if lstat(file.path, &info) != 0 {
                if errno == ENOENT { continue }
                return true
            }
            guard (info.st_mode & S_IFMT) == S_IFREG,
                  let data = try? Data(contentsOf: file),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let version = obj["v"] as? Int, version == 1,
                  obj["unresolved"] is NSNull else {
                return true
            }
        }
        let actionFile = URL(fileURLWithPath: stateDir).appendingPathComponent("Action.json")
        var aInfo = stat()
        if lstat(actionFile.path, &aInfo) == 0 {
            guard (aInfo.st_mode & S_IFMT) == S_IFREG,
                  let data = try? Data(contentsOf: actionFile),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let state = obj["state"] as? String,
                  state != "sending" && state != "sent" else {
                return true
            }
        } else if errno != ENOENT {
            return true
        }
        return false
    }

    /// Best-effort cleanup of status/now.json if the Node child exits without clearing it.
    func clearNowStatus() {
        guard let dir = settings.statusDir, let gid = sharedGID else { return }
        let owner = geteuid()
        guard let resolved = realpath(dir, nil) else { return }
        defer { free(resolved) }
        guard String(cString: resolved) == dir else { return }
        let dfd = open(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard dfd >= 0 else { return }
        defer { close(dfd) }
        var dstat = stat()
        guard fstat(dfd, &dstat) == 0,
              (dstat.st_mode & S_IFMT) == S_IFDIR,
              dstat.st_uid == owner,
              dstat.st_gid == gid,
              (dstat.st_mode & 0o7777) == 0o750 else { return }
        let ffd = openat(dfd, "now.json", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard ffd >= 0 else { return }
        var fstatInfo = stat()
        let ok = fstat(ffd, &fstatInfo) == 0 &&
            (fstatInfo.st_mode & S_IFMT) == S_IFREG &&
            fstatInfo.st_uid == owner
        close(ffd)
        guard ok else { return }
        _ = unlinkat(dfd, "now.json", 0)
        _ = fsync(dfd)
    }

    func makeTurnGate(
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        wallNow: @escaping @Sendable () -> Date = { Date() },
        schedule: @escaping TurnTimerScheduler = TurnGate.defaultScheduler,
        save: TurnSaveFunction? = nil
    ) -> TurnGate {
        let directory = state
        let persist: TurnSaveFunction = save ?? { request in
            try directory.save(data: request.payload, to: "Turn.json", replaceUnsafe: true)
        }
        return TurnGate(
            load: { try directory.data("Turn.json", limit: 65536) },
            now: now,
            wallNow: wallNow,
            schedule: schedule,
            save: persist
        )
    }

    var controlSocketConfig: ControlSocketConfig? {
        guard let statusDir = settings.statusDir, let allowedUID = publishedUID, let sharedGID else {
            return nil
        }
        return ControlSocketConfig(statusDir: statusDir, allowedUID: allowedUID, sharedGID: sharedGID)
    }

    func pause(_ minutes: Int) throws {
        try setPause(Date().addingTimeInterval(Double(minutes) * 60))
    }

    func setPause(_ until: Date) throws {
        try state.save(until, to: "Pause.json")
    }

    func clearPause() throws {
        try state.remove("Pause.json")
    }

    func pauseUntil() throws -> Date? {
        try state.load("Pause.json", as: Date.self)
    }

    func paused(at now: Date = Date()) throws -> Bool {
        try (pauseUntil() ?? .distantPast) > now
    }
}

struct Location: Codable, Equatable, PrivateValue {
    let address: String
    let port: Int
}

extension Configuration {
    /// Inspect without credentials. A cache miss or address reuse falls through
    /// to Bonjour. Never select a replacement by model or by address alone.
    func find(pairing: Bool = false, address: String? = nil) async throws -> (Location, PairingCandidate) {
        func inspect(_ location: Location) async throws -> PairingCandidate? {
            try Task.checkCancellation()
            guard let candidate = try? await PairingCandidate.inspect(address: location.address, port: location.port)
            else { return nil }
            if pairing { return candidate }
            return try store.matches(candidate.target) ? candidate : nil
        }
        if let address {
            for port in [7345, 9000] {
                let location = Location(address: address, port: port)
                if let candidate = try await inspect(location) { return (location, candidate) }
            }
            throw HomeError.offline
        }
        if !pairing, let location = try state.load("Location.json", as: Location.self),
           let candidate = try await inspect(location) { return (location, candidate) }
        let results = try await VizioDiscovery().search()
        var found: (Location, PairingCandidate)?
        for result in results {
            let location = Location(address: result.address, port: Int(result.port))
            if let candidate = try await inspect(location) {
                if !pairing { return (location, candidate) }
                if let found, found.1.target != candidate.target { throw HomeError.usage }
                found = (location, candidate)
            }
        }
        guard let found else { throw HomeError.offline }
        return found
    }

    func pair(address: String?) async throws {
        guard isatty(STDIN_FILENO) == 0, try state.data("Pairing.json") == nil else { throw HomeError.usage }
        let (location, candidate) = try await find(pairing: true, address: address)
        let coordinator = store.coordinator()
        try await coordinator.pair(selected: candidate.target, confirmed: true, peer: candidate.openChannel()) {
            log("PIN requested. Waiting for standard input.")
            var bytes = [UInt8]()
            while bytes.count < 5 {
                var byte: UInt8 = 0
                let count = Darwin.read(STDIN_FILENO, &byte, 1)
                guard count >= 0 else { throw PairingFailure.cancelled }
                if count == 0 || byte == 10 { break }
                bytes.append(byte)
            }
            return try PIN(String(decoding: bytes, as: UTF8.self))
        }
        await coordinator.stop()
        try state.save(location, to: "Location.json")
        log("Paired.")
    }

    func connect(daemon: Bool, gate: TurnGate? = nil, probeTargets: [ProbeWebTarget] = []) async throws -> Connection {
        guard try store.paired else { throw PairingFailure.forgetRequired }
        let (location, candidate) = try await find()
        _ = try state.data("Apps.json")
        guard let context = apps.context(for: candidate), context.status == .empty || context.status == .recorded
        else { throw HomeError.apps }
        let base = context.registry
        var home: VizioAppIdentifier?
        if daemon {
            guard let saved = try state.load("Home.json", as: RecordedHome.self) else { throw HomeError.recordHome }
            home = try saved.validated(for: base)
        }
        let registry = try VerifiedNativeAppRegistry(target: candidate.target, firmware: base.firmware,
            runtime: base.runtime, mappings: base.mappings, recordedHome: home)
        let coordinator = store.coordinator(launcher: launcher, registry: registry, gate: gate)
        do {
            let channel = try candidate.openChannel(nativeApps: registry, probeTargets: probeTargets)
            try await coordinator.resume(selected: candidate.target, peer: channel)
            let reader = try PanelReader(candidate: candidate, registry: registry, store: store)
            let tileReader = daemon ? try PanelReader(candidate: candidate, registry: registry, store: store) : nil
            let phoneReader = daemon ? try PanelReader(candidate: candidate, registry: registry, store: store) : nil
            if try state.load("Location.json", as: Location.self) != location {
                try state.save(location, to: "Location.json")
            }
            return Connection(location: location, context: FavoriteAppsContext(registry: registry, status: context.status),
                              home: home, coordinator: coordinator, reader: reader,
                              tileReader: tileReader, phoneReader: phoneReader)
        } catch {
            if await coordinator.rejectionMarkerWriteFailed {
                log("Could not save the pairing rejection. Check private storage before restarting.")
            }
            await coordinator.stop()
            throw error
        }
    }
}

struct Connection: Sendable {
    let location: Location
    let context: FavoriteAppsContext
    let home: VizioAppIdentifier?
    let coordinator: PairingCoordinator
    let reader: PanelReader
    let tileReader: PanelReader?
    let phoneReader: PanelReader?
    var target: Target { context.registry.target }

    init(
        location: Location,
        context: FavoriteAppsContext,
        home: VizioAppIdentifier?,
        coordinator: PairingCoordinator,
        reader: PanelReader,
        tileReader: PanelReader? = nil,
        phoneReader: PanelReader? = nil
    ) {
        self.location = location
        self.context = context
        self.home = home
        self.coordinator = coordinator
        self.reader = reader
        self.tileReader = tileReader
        self.phoneReader = phoneReader
    }

    func close() async {
        await reader.close()
        if let tileReader { await tileReader.close() }
        if let phoneReader { await phoneReader.close() }
        await coordinator.stop()
    }

    func record(_ command: Command, state: PrivateDirectory, apps: FavoriteAppsSource) async throws {
        let app: NativeApp?
        switch command {
        case .record(let selected): app = selected
        case .recordHome: app = nil
        default: throw HomeError.usage
        }
        guard case .smartCast(.app(let observed)) = try await reader.read() else { throw HomeError.recordHome }
        let firmware = context.registry.firmware
        let read = await coordinator.recordCurrentApp(on: target, firmware: firmware)
        guard read == .reading(.app(observed)) else { throw HomeError.offline }
        if let app {
            if let saved = try state.load("Home.json", as: RecordedHome.self),
               let home = try? saved.validated(for: context.registry), home.slot == observed.slot {
                throw HomeError.apps
            }
            guard case .recorded = apps.record(read, as: app, target: target, firmware: firmware)
            else { throw HomeError.apps }
            log("Favorite recorded.")
        } else {
            try state.save(RecordedHome(observed, registry: context.registry), to: "Home.json")
            log("Vizio Home recorded.")
        }
    }
}
