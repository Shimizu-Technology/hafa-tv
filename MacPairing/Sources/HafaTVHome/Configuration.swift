import Darwin
import Foundation
import HafaTVOperator
import HafaTVPairing
import HafaTVOperatorPairing

/// Decoded representation of `phoneActions` and `remoteKeys` in settings so an invalid shape
/// (anything other than an array of strings) never stops the service.
enum WordsSetting: Equatable, Sendable, PrivateValue {
    case absent
    case list([String])
    case invalid

    /// The words as values of `Value`. One unknown or repeated word drops the whole list (`nil`).
    func parsed<Value: RawRepresentable & Hashable>(_: Value.Type) -> [Value]? where Value.RawValue == String {
        switch self {
        case .absent: return []
        case .invalid: return nil
        case .list(let words):
            let values = words.compactMap(Value.init(rawValue:))
            return values.count == words.count && Set(values).count == values.count ? values : nil
        }
    }
}

private extension KeyedDecodingContainer {
    func words(_ key: Key) -> WordsSetting {
        if !contains(key) || (try? decodeNil(forKey: key)) == true { return .absent }
        return (try? decode([String].self, forKey: key)).map(WordsSetting.list) ?? .invalid
    }
}

/// The four game settings. Anything but none or four texts turns games off and
/// never stops the service.
enum GamesSetting: Equatable, Sendable, PrivateValue {
    case absent
    case all(host: String, directory: String, owner: String, group: String)
    case invalid
}

struct Settings: Decodable, PrivateValue {
    let hostname, certificate, key, jellyfinServer, reviewFile, stateDir: String
    /// Where the service listens: a fixed address, or an interface by name whose address may change.
    /// With an interface the calls to the TV use it too, and `localAddress` is ignored.
    let localAddress, localInterface: String?

    let photosDir: String?
    let iconsDir: String?
    var iconFolder: String { iconsDir ?? stateDir + "/icons" }
    let publishedDir: String?
    let publishedOwner: String?
    let sharedGroup: String?
    let statusDir: String?
    let phoneActions: WordsSetting
    /// The keys of the TV's remote that the control page offers, only ones this TV answers to.
    let remoteKeys: WordsSetting
    let games: GamesSetting

    private enum CodingKeys: String, CodingKey {
        case hostname, localAddress, localInterface, certificate, key, jellyfinServer, reviewFile, stateDir
        case photosDir, iconsDir, publishedDir, publishedOwner, sharedGroup, statusDir, phoneActions, remoteKeys
        case gamesHost, gamesDir, gamesOwner, gamesGroup
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hostname = try c.decode(String.self, forKey: .hostname)
        localInterface = try c.decodeIfPresent(String.self, forKey: .localInterface)
        localAddress = try c.decodeIfPresent(String.self, forKey: .localAddress)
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
        phoneActions = c.words(.phoneActions)
        remoteKeys = c.words(.remoteKeys)
        let gameKeys: [CodingKeys] = [.gamesHost, .gamesDir, .gamesOwner, .gamesGroup]
        let gameTexts = gameKeys.compactMap { try? c.decode(String.self, forKey: $0) }
        if gameKeys.allSatisfy({ !c.contains($0) || (try? c.decodeNil(forKey: $0)) == true }) {
            games = .absent
        } else if gameTexts.count == gameKeys.count {
            games = .all(host: gameTexts[0], directory: gameTexts[1], owner: gameTexts[2], group: gameTexts[3])
        } else {
            games = .invalid
        }
    }

    static func load(file: URL) throws -> Settings {
        let directory = try PrivateDirectory(file.deletingLastPathComponent().path)
        guard let values = try directory.load(file.lastPathComponent, as: Settings.self) else { throw HomeError.config }
        return values
    }
}

struct GamesConfiguration: Equatable, Sendable, PrivateValue {
    let host: String
    let link: GameLinkConfiguration

    var destinationURL: String { "https://\(host):8757/" }
}

struct Configuration: Sendable, PrivateValue {
    let settings: Settings
    let state: PrivateDirectory
    let store: FilePairingStore
    let launcher: FixedLauncher
    let apps: FavoriteAppsSource
    /// The child's environment without what depends on this Mac's address.
    private let baseEnvironment: [String: String]
    private let review: String
    private let interfaceAddress: @Sendable (String) -> String?
    /// Keeps the calls to the TV on the configured interface. `nil` with a fixed address.
    private let relay: InterfaceRelay?
    let assets: URL
    let publishedUID: uid_t?
    let sharedGID: gid_t?
    let phoneActions: [PhoneAction]
    let phoneActionsIgnored: Bool
    let remoteKeys: [RemoteKey]
    let remoteKeysIgnored: Bool
    let games: GamesConfiguration?
    let gamesIgnored: Bool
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
         resolveGroup: (String) -> gid_t? = Configuration.lookupGroup,
         interfaceAddress: @escaping @Sendable (String) -> String? = LocalInterface.address(of:)) throws {
        if let interface = values.localInterface {
            guard LocalInterface.valid(interface) else { throw HomeError.config }
            relay = InterfaceRelay(interface: interface)
        } else {
            guard let address = values.localAddress, JellyfinSettings.privateIPv4(address) else { throw HomeError.config }
            relay = nil
        }
        self.interfaceAddress = interfaceAddress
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
        let actions = values.phoneActions.parsed(PhoneAction.self)
        phoneActions = actions ?? []
        phoneActionsIgnored = actions == nil
        let keys = values.remoteKeys.parsed(RemoteKey.self)
        remoteKeys = keys ?? []
        remoteKeysIgnored = keys == nil
        if case .all(let host, let directory, let owner, let group) = values.games,
           host != values.hostname, (try? FixedLauncher(host: host)) != nil,
           Self.validSharedPath(directory),
           Self.validAccountName(owner), let uid = resolveUser(owner),
           Self.validAccountName(group), let gid = resolveGroup(group) {
            games = GamesConfiguration(
                host: host,
                link: GameLinkConfiguration(directory: directory, group: gid, peerUID: uid)
            )
        } else {
            games = nil
        }
        gamesIgnored = games == nil && values.games != .absent
        let review = URL(fileURLWithPath: values.reviewFile)
        guard values.iconFolder.hasPrefix("/"), !values.iconFolder.utf8.contains(0),
              values.reviewFile.hasPrefix("/"), values.certificate.hasPrefix("/"), values.key.hasPrefix("/"),
              let data = try PrivateDirectory(review.deletingLastPathComponent().path).data(review.lastPathComponent, limit: 1024),
              let text = String(data: data, encoding: .utf8) else { throw HomeError.config }
        self.review = text
        baseEnvironment = ["NAME": values.hostname, "CERT": values.certificate, "KEY": values.key,
                           "JELLYFIN": values.jellyfinServer, "HOME": values.stateDir]
        // The interface may be down right now, so check the review with a stand-in for its address.
        _ = try environment(local: values.localInterface == nil ? values.localAddress ?? "" : Self.standIn)
    }

    /// Stands for the interface's address in checks that don't need the real one.
    private static let standIn = "10.0.0.1"

    /// What the child gets when this Mac is at `local`.
    func environment(local: String) throws -> [String: String] {
        var text = review
        if let interface = settings.localInterface {
            guard let named = LocalInterface.review(review, on: interface, at: local) else { throw HomeError.interfaceReview }
            text = named
        }
        var values = baseEnvironment
        values["LOCAL"] = local
        values["JELLYFIN_REVIEW"] = text
        guard JellyfinSettings.approvedReview(text), JellyfinSettings.valid(values) else { throw HomeError.config }
        return values
    }

    /// This Mac's address for the TV right now.
    func localAddress() throws -> String {
        guard let interface = settings.localInterface else { return settings.localAddress ?? "" }
        guard let address = interfaceAddress(interface) else { throw HomeError.interfaceDown }
        return address
    }

    /// Whether the service must start again because its interface got another address.
    /// An interface that is only gone for a moment keeps its connections: the TV's silence decides then.
    func moved(from local: String) -> Bool {
        guard let interface = settings.localInterface, let address = interfaceAddress(interface) else { return false }
        return address != local
    }

    static func jellyfinURL(at local: String) -> String { "http://\(local):8753/web/index.html" }

    /// Checks everything that is on this Mac. An interface without an address at this moment is no fault
    /// of the configuration, since the service waits for one: that comes back as a warning.
    func validate(node testNode: String? = nil) throws -> String? {
        var warning: String?
        let local: String
        do { local = try localAddress() }
        catch HomeError.interfaceDown {
            local = Self.standIn
            warning = "Warning: the interface in localInterface has no private IPv4 address right now. The service waits for one."
        }
        let environment = try environment(local: local)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: testNode ?? node)
        process.currentDirectoryURL = assets
        process.environment = environment
        process.arguments = ["--input-type=module", "-e",
            "import './favorites-operator.mjs'; import {homeTLS} from './home-tls.mjs'; homeTLS(process.env)"]
        process.standardError = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw HomeError.config }
        return warning
    }

    func host(for address: String, target: Target, local: String) throws -> HostConfiguration {
        guard address != local, address != settings.jellyfinServer else { throw HomeError.config }
        var env = try environment(local: local)
        env["TV"] = address
        let base = try HostConfiguration(node: node, script: assets.appendingPathComponent("favorites-operator.mjs").path,
                                         from: env, entry: .favorites)
        guard let bound = base.bound(to: target.recoveryBinding) else { throw HomeError.config }
        return try bound.unattended(photos: settings.publishedDir == nil ? settings.photosDir : nil,
                                    icons: settings.iconFolder,
                                    published: settings.publishedDir, status: settings.statusDir,
                                    publishedUID: publishedUID, sharedGID: sharedGID,
                                    gamesHost: games?.host)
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
        let through = try await relay?.start()
        func inspect(_ location: Location) async throws -> PairingCandidate? {
            try Task.checkCancellation()
            guard let candidate = try? await PairingCandidate.inspect(address: location.address, port: location.port,
                                                                      relay: through)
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

    /// The apps and Vizio Home saved for this TV. The service needs Home; recording doesn't.
    /// Home and the first apps never wait for the later ones.
    func saved(target: Target, firmware: String, daemon: Bool) throws -> (FavoriteAppsContext, VizioAppIdentifier?) {
        _ = try state.data("Apps.json")
        guard let all = apps.context(target: target, firmware: firmware), all.status == .empty || all.status == .recorded
        else { throw HomeError.apps }
        if all.moreStatus != .empty, all.moreStatus != .recorded {
            log("Can't use MoreApps.json. \(FavoriteAppsSource.moreNames) stay off until they are recorded again.")
        }
        let recorded: RecordedHome?
        if daemon {
            recorded = try state.load("Home.json", as: RecordedHome.self)
        } else {
            recorded = (try? state.load("Home.json", as: RecordedHome.self)) ?? nil
        }
        let (context, off) = try recorded?.clearing(all) ?? (all, [])
        for app in off {
            log("\(app.rawValue) in MoreApps.json is the same app as Vizio Home. It stays off until it is recorded again.")
        }
        guard daemon else { return (context, nil) }
        guard let recorded else { throw HomeError.recordHome }
        return (context, try recorded.validated(for: context.registry))
    }

    func connect(daemon: Bool, gate: TurnGate? = nil) async throws -> Connection {
        guard try store.paired else { throw PairingFailure.forgetRequired }
        let local = try localAddress()
        let (location, candidate) = try await find()
        guard let firmware = candidate.firmware else { throw HomeError.apps }
        let (context, home) = try saved(target: candidate.target, firmware: firmware, daemon: daemon)
        let base = context.registry
        let registry = try VerifiedNativeAppRegistry(target: candidate.target, firmware: base.firmware,
            runtime: base.runtime, mappings: base.mappings, recordedHome: home)
        let coordinator = store.coordinator(launcher: launcher, registry: registry, gate: gate)
        do {
            try await coordinator.resume(selected: candidate.target, peer: candidate.openChannel(nativeApps: registry))
            let reader = try PanelReader(candidate: candidate, registry: registry, store: store)
            let tileReader = daemon ? try PanelReader(candidate: candidate, registry: registry, store: store) : nil
            let phoneReader = daemon ? try PanelReader(candidate: candidate, registry: registry, store: store) : nil
            let gameReader = (daemon && games != nil) ? try PanelReader(candidate: candidate, registry: registry, store: store) : nil
            if try state.load("Location.json", as: Location.self) != location {
                try state.save(location, to: "Location.json")
            }
            return Connection(location: location, context: FavoriteAppsContext(registry: registry, status: context.status, moreStatus: context.moreStatus),
                              home: home, coordinator: coordinator, reader: reader,
                              tileReader: tileReader, phoneReader: phoneReader, gameReader: gameReader, local: local)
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
    let gameReader: PanelReader?
    /// This Mac's address in this session, or `nil` in tests without one.
    let local: String?
    var target: Target { context.registry.target }

    init(
        location: Location,
        context: FavoriteAppsContext,
        home: VizioAppIdentifier?,
        coordinator: PairingCoordinator,
        reader: PanelReader,
        tileReader: PanelReader? = nil,
        phoneReader: PanelReader? = nil,
        gameReader: PanelReader? = nil,
        local: String? = nil
    ) {
        self.location = location
        self.context = context
        self.home = home
        self.coordinator = coordinator
        self.reader = reader
        self.tileReader = tileReader
        self.phoneReader = phoneReader
        self.gameReader = gameReader
        self.local = local
    }

    func close() async {
        await reader.close()
        if let tileReader { await tileReader.close() }
        if let phoneReader { await phoneReader.close() }
        if let gameReader { await gameReader.close() }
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
            let refused: HomeError = FavoriteAppsSource.moreApps.contains(app) ? .moreApps : .apps
            if let saved = try state.load("Home.json", as: RecordedHome.self),
               let home = try? saved.validated(for: context.registry), home.slot == observed.slot {
                throw refused
            }
            guard case .recorded = apps.record(read, as: app, target: target, firmware: firmware)
            else { throw refused }
            log("Favorite recorded.")
        } else {
            if let clash = context.registry.mappings.first(where: { $0.value.launch.slot == observed.slot }) {
                log("The app on the TV is already recorded as \(clash.key.rawValue).")
            }
            try state.save(RecordedHome(observed, registry: context.registry), to: "Home.json")
            log("Vizio Home recorded.")
        }
    }
}
