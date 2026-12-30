import Foundation
import Testing
@testable import HafaTVHome
import HafaTVPairing
import HafaTVOperator

@Test(.timeLimit(.minutes(2))) func homeNeedsContinuousDwellAndFreshInput() {
    for protected in [Screen.otherInput, .native, .unknown, .web, .launcher, .jellyfin, .unreachable] {
        var watcher = Watcher()
        #expect(watcher.shouldLaunch(.home, at: 0, paused: false) == false)
        #expect(watcher.shouldLaunch(.home, at: 0.49, paused: false) == false)
        #expect(watcher.shouldLaunch(protected, at: 2, paused: false) == false)
        #expect(watcher.shouldLaunch(.home, at: 4, paused: false) == false)
        #expect(watcher.shouldLaunch(.home, at: 6, paused: false) == true)
    }
}

@Test(.timeLimit(.minutes(2))) func powerEdgeWaitsForReadyHomeAndNeverTakesOverAnApp() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.off, at: 0, paused: false) == false)
    #expect(watcher.interval == 1.5)
    #expect(watcher.shouldLaunch(.unknown, at: 8, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 10, paused: false) == true)
    watcher.noteAutomaticLaunchStarted()
    #expect(watcher.shouldLaunch(.home, at: 12, paused: false) == false)
    #expect(watcher.shouldLaunch(.off, at: 16, paused: false) == false)
    #expect(watcher.shouldLaunch(.otherInput, at: 26, paused: false) == false)
    #expect(watcher.shouldLaunch(.native, at: 28, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 30, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 32, paused: false) == true)
}

@Test(.timeLimit(.minutes(2))) func pauseExpiryStartsNewDwell() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.home, at: 0, paused: true) == false)
    #expect(watcher.shouldLaunch(.home, at: 899, paused: true) == false)
    #expect(watcher.shouldLaunch(.home, at: 900, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 902, paused: false) == true)
}

@Test(.timeLimit(.minutes(2))) func boundedFailuresAndRepairLatch() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.home, at: 0, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 2, paused: false) == true)
    // A refused launch does not call recordAutomaticSent, so it spends no try and sets no 15 s wait.
    watcher.noteAutomaticLaunchStarted()
    #expect(watcher.shouldLaunch(.home, at: 7, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 8, paused: false) == true)
    // Sent try 1 waits 15 s; sent try 2 waits 60 s; sent try 3 stops further automatic retries.
    watcher.recordAutomaticSent(spent: 1, at: 8)
    #expect(watcher.shouldLaunch(.home, at: 22, paused: false, spentTries: 1) == false)
    #expect(watcher.shouldLaunch(.home, at: 23, paused: false, spentTries: 1) == true)
    watcher.recordAutomaticSent(spent: 2, at: 23)
    #expect(watcher.shouldLaunch(.home, at: 82, paused: false, spentTries: 2) == false)
    #expect(watcher.shouldLaunch(.home, at: 83, paused: false, spentTries: 2) == true)
    watcher.recordAutomaticSent(spent: 3, at: 83)
    #expect(watcher.shouldLaunch(.home, at: 9000, paused: false, spentTries: 3) == false)
    // Restored tries start their wait at start-up; resetAutomaticWait clears it.
    var restored = Watcher()
    restored.applyRestoredAutomaticTries(2, at: 0)
    #expect(restored.shouldLaunch(.home, at: 0, paused: false, spentTries: 2) == false)
    #expect(restored.shouldLaunch(.home, at: 59, paused: false, spentTries: 2) == false)
    #expect(restored.shouldLaunch(.home, at: 60, paused: false, spentTries: 2) == true)
    restored.resetAutomaticWait()
    #expect(restored.shouldLaunch(.home, at: 61, paused: false, spentTries: 0) == true)
    for i in 1...10 { _ = watcher.shouldLaunch(.unreachable, at: 9000 + Double(i), paused: false) }
    #expect(watcher.interval == 6)
    watcher.stopForRepair()
    for (i, screen) in [Screen.off, .home, .home, .home].enumerated() {
        #expect(watcher.shouldLaunch(screen, at: 10000 + Double(i * 10), paused: false) == false)
    }
    #expect(watcher.shouldNormalize(.bootHome, at: 10100, paused: false) == false)
}

@Test(.timeLimit(.minutes(2))) func commandVocabulary() throws {
    #expect(try Command(["pair"]) == .pair(nil))
    #expect(try Command(["pause"]) == .pause(15))
    #expect(try Command(["pause", "30"]) == .pause(30))
    #expect(try Command(["resume"]) == .resume)
    #expect(try Command(["record-home"]) == .recordHome)
    #expect(try Command(["record", "disney+"]) == .record(.disneyPlus))
    #expect(try Command(["record", "Paramount+"]) == .record(.paramountPlus))
    #expect(try Command(["record", "Starz"]) == .record(.starz))
    #expect(try Command(["record", "Spotify"]) == .record(.spotify))
    #expect(try Command(["run"]) == .run)
    #expect(try Command(["status"]) == .status)
    for args in [[], ["pause", "0"], ["pause", "1441"], ["pair", "192.0.2.1"], ["pair", "--pin"],
                 ["record", "Jellyfin"], ["record", "Paramount"], ["record"], ["run", "now"], ["resume", "1"]] {
        #expect(throws: HomeError.self) { try Command(args) }
    }
}

@Test(.timeLimit(.minutes(2))) func recordedHomeIsBoundAndDisjoint() throws {
    let target = try Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 1, count: 32))
    let runtime = try VizioAppIdentifier(appID: "17", namespace: 4)
    let favorite = try VizioAppIdentifier(appID: "synthetic-video", namespace: 2)
    let home = try VizioAppIdentifier(appID: "synthetic-home", namespace: 4)
    let mapping = try VerifiedNativeAppMapping(firmware: "syn", launch: favorite, readback: [favorite])
    let registry = try VerifiedNativeAppRegistry(target: target, firmware: "syn", runtime: [runtime], mappings: [.hulu: mapping])
    let saved = try RecordedHome(home, registry: registry)
    #expect(try saved.validated(for: registry) == home)
    let changed = try VerifiedNativeAppRegistry(target: target, firmware: "new", runtime: [runtime], mappings: [:])
    #expect(throws: HomeError.self) { try saved.validated(for: changed) }
    for collision in [runtime, favorite] {
        #expect(throws: HomeError.self) { try RecordedHome(collision, registry: registry) }
    }
    func screen(_ reading: CurrentAppReading) -> Screen {
        classify(.smartCast(reading), registry: registry, home: home, launcher: "launcher", jellyfin: "client")
    }
    #expect(screen(.none) == .unknown)
    #expect(screen(.unknown) == .unknown)
    #expect(screen(.app(home)) == .home)
    #expect(screen(.app(runtime)) == .web)
    #expect(screen(.app(favorite)) == .native)
}

@MainActor
@Test(.timeLimit(.minutes(2))) func tlsNoticesDoNotAdvanceRevisionAndVizioHomeEscapeFailsClosed() {
    let feed = HostFeed()
    feed.consume(.line(Data(#"{"notice":"tlsRetained"}"#.utf8)))
    #expect(!feed.failed && feed.event == nil)
    feed.consume(.line(Data(#"{"revision":1,"state":"active"}"#.utf8)))
    #expect(!feed.failed && feed.event?.state == .active)
    feed.consume(.line(Data(#"{"revision":2,"state":"vizioHome"}"#.utf8)))
    #expect(feed.failed)
}

@Test(.timeLimit(.minutes(2))) func screenAndPowerChangesSignalAutomaticTryReset() {
    for screen in [Screen.off, .otherInput, .native, .jellyfin] {
        #expect(Watcher.resetsAutomaticTries(for: screen) == true)
    }
    for screen in [Screen.home, .bootHome, .unknown, .unreachable, .web, .launcher] {
        #expect(Watcher.resetsAutomaticTries(for: screen) == false)
    }
}

@Test(.timeLimit(.minutes(2))) func onlyExactLauncherCanMatchAndHomeIsRecognizedBySlot() throws {
    let target = try Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 1, count: 32))
    let runtime = try VizioAppIdentifier(appID: "17", namespace: 4)
    let registry = try VerifiedNativeAppRegistry(target: target, firmware: "syn", runtime: [runtime], mappings: [:])
    let first = "https://placeholder.shimizu-technology.com:8754/"
    let other = "http://192.0.2.12:8753/web/index.html"
    func app(_ message: String?, id: String = "synthetic-home", space: Int = 4) throws -> VizioAppIdentifier {
        try VizioAppIdentifier(appID: id, namespace: space, message: message)
    }
    func screen(_ id: VizioAppIdentifier, _ home: VizioAppIdentifier? = nil) -> Screen {
        classify(.smartCast(.app(id)), registry: registry, home: home, launcher: first, jellyfin: other)
    }
    #expect(!screen(runtime).canMatchLauncher)
    #expect(try screen(app(first, id: "17")).canMatchLauncher)
    #expect(try !screen(app(other, id: "17")).canMatchLauncher)
    let plain = try app(nil), addressed = try app(first)
    // Home's MESSAGE differs between the Home key and power-on, so only the slot counts.
    #expect(screen(plain, plain) == .home)
    #expect(screen(addressed, addressed) == .home)
    #expect(screen(addressed, plain) == .bootHome)
    #expect(screen(plain, addressed) == .bootHome)
    #expect(try screen(app(other), addressed) == .bootHome)
    #expect(screen(plain, nil) == .unknown)
    #expect(try screen(app(first, space: 3), addressed) == .unknown)
    #expect(try screen(app(first, id: "different"), addressed) == .unknown)
    let slotOnly = { (slot: VizioAppIdentifier.Slot, home: VizioAppIdentifier?) in
        classify(.smartCastSlot(slot), registry: registry, home: home, launcher: first, jellyfin: other)
    }
    #expect(slotOnly(plain.slot, addressed) == .bootHome)
    #expect(try slotOnly(app(nil, id: "different").slot, addressed) == .unknown)
    #expect(slotOnly(plain.slot, nil) == .unknown)
}

@Test(.timeLimit(.minutes(2))) func powerOnHomeDescriptorKeepsItsSlot() throws {
    let body = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"TYPE":"T_APP_V1","VALUE":{"APP_ID":"synthetic-home","MESSAGE":"{\"app\":\"home\",\"bundle\":\"bundles/home\"}","NAME_SPACE":4}}}"#
    let data = Data(body.utf8)
    #expect(PanelReader.slot(data) == (try VizioAppIdentifier(appID: "synthetic-home", namespace: 4)).slot)
    #expect(PanelReader.slot(Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"x"}}}"#.utf8)) == nil)
}

@Test(.timeLimit(.minutes(2))) func statusKeepsReconnectAndJournalStatesThroughLongWaits() {
    for mode in [Report.Mode.reconnecting, .journalBlocked] {
        let status = Report(screen: .unreachable, mode: mode, listening: false)
        #expect(status.takeover(live: false, paused: false) == mode.rawValue)
    }
    let blocked = Report(screen: .home, mode: .storageBlocked, listening: true)
    #expect(blocked.takeover(live: true, paused: false) == "storageBlocked")
    #expect(blocked.takeover(live: false, paused: false) == "stopped")
}

@Test(.timeLimit(.minutes(2))) func powerOnHomeNeverCountsAsALaunchAndKeepsTheWakeEdge() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.off, at: 0, paused: false) == false)
    for t in stride(from: 8.0, through: 40, by: 2) {
        #expect(watcher.shouldLaunch(.bootHome, at: t, paused: false) == false)
    }
    // After the daemon reopens recorded Home, the wake edge still skips dwell.
    #expect(watcher.shouldLaunch(.home, at: 42, paused: false) == true)
}

@Test(.timeLimit(.minutes(2))) func fastTakeoverKeepsTheConfirmingSampleAndBacksOffWhenOffline() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.native, at: 0, paused: false) == false)
    #expect(watcher.interval == 0.75)
    #expect(watcher.shouldLaunch(.home, at: 0.75, paused: false) == false)
    #expect(watcher.interval == 0.5)
    #expect(watcher.shouldLaunch(.home, at: 1.25, paused: false) == true)
    watcher.noteAutomaticLaunchStarted()
    #expect(watcher.shouldLaunch(.home, at: 2, paused: false) == false)
    for (i, delay) in [1.5, 3, 6, 6].enumerated() {
        _ = watcher.shouldLaunch(.unreachable, at: Double(i + 3), paused: false)
        #expect(watcher.interval == delay)
    }
}

@Test(.timeLimit(.minutes(2))) func normalizationIsBoundedBySentTriesAndReadyHomeCanLaunchImmediately() {
    var watcher = Watcher()
    for screen in [Screen.native, .otherInput, .web, .jellyfin, .launcher, .unknown, .off, .home] {
        #expect(watcher.shouldNormalize(screen, at: 0, paused: false) == false)
    }
    #expect(watcher.shouldNormalize(.bootHome, at: 0, paused: true) == false)
    // Checking without sending does not spend a normalization try.
    for _ in 0..<5 {
        #expect(watcher.shouldNormalize(.bootHome, at: 0, paused: false) == true)
    }
    watcher.recordNormalizationSent(at: 0)
    #expect(watcher.shouldLaunch(.bootHome, at: 0.1, paused: false) == false)
    #expect(watcher.interval == 0.25)
    #expect(watcher.shouldNormalize(.bootHome, at: 9.9, paused: false) == false)
    #expect(watcher.shouldNormalize(.bootHome, at: 10, paused: false) == true)
    watcher.recordNormalizationSent(at: 10)
    #expect(watcher.shouldNormalize(.bootHome, at: 20, paused: false) == true)
    watcher.recordNormalizationSent(at: 20)
    #expect(watcher.shouldNormalize(.bootHome, at: 60, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 61, paused: false) == true)
    watcher.noteAutomaticLaunchStarted()
    #expect(watcher.shouldLaunch(.otherInput, at: 62, paused: false) == false)
    #expect(watcher.shouldNormalize(.bootHome, at: 63, paused: false) == true)
    #expect(watcher.shouldLaunch(.jellyfin, at: 64, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 65, paused: false) == false)
}

@Test(.timeLimit(.minutes(2))) func iconDirectoryDefaultsToStateAndAcceptsAnOverride() throws {
    var settings = Dictionary(uniqueKeysWithValues: ["hostname", "localAddress", "certificate", "key",
        "jellyfinServer", "reviewFile", "photosDir"].map { ($0, "synthetic") })
    settings["stateDir"] = "/synthetic/state"
    func decode(_ values: [String: String]) throws -> Settings {
        try JSONDecoder().decode(Settings.self, from: JSONEncoder().encode(values))
    }
    #expect(try decode(settings).iconFolder == "/synthetic/state/icons")
    settings["iconsDir"] = "/synthetic/art"
    #expect(try decode(settings).iconFolder == "/synthetic/art")
    #expect(try decode(settings).publishedDir == nil)
    #expect(try decode(settings).publishedOwner == nil)
    #expect(try decode(settings).sharedGroup == nil)
    #expect(try decode(settings).statusDir == nil)
    settings["publishedDir"] = "/synthetic/shared/published"
    settings["publishedOwner"] = "synthetic-publisher"
    settings["sharedGroup"] = "synthetic-shared"
    settings["statusDir"] = "/synthetic/shared/status"
    let withPublished = try decode(settings)
    #expect(withPublished.publishedDir == "/synthetic/shared/published")
    #expect(withPublished.publishedOwner == "synthetic-publisher")
    #expect(withPublished.sharedGroup == "synthetic-shared")
    #expect(withPublished.statusDir == "/synthetic/shared/status")
}

@Test(.timeLimit(.minutes(2))) func publishedAndStatusConfigurationPassThroughAndFailClosed() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("hafatv-home-pub-" + UUID().uuidString)
    try fm.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: root) }
    let resolved = try #require(realpath(root.path, nil))
    defer { free(resolved) }
    let realRoot = URL(fileURLWithPath: String(cString: resolved))
    let state = root.appendingPathComponent("state")
    let photos = root.appendingPathComponent("photos")
    let missingPhotos = root.appendingPathComponent("missing-legacy-photos")
    let assets = root.appendingPathComponent("assets")
    let shared = realRoot.appendingPathComponent("shared")
    let published = shared.appendingPathComponent("published")
    let status = shared.appendingPathComponent("status")
    for dir in [state, photos, assets] {
        try fm.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    }
    try fm.createDirectory(at: shared, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o755])
    for dir in [published, status] {
        try fm.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o750])
        try fm.setAttributes([.posixPermissions: 0o750], ofItemAtPath: dir.path)
    }
    let script = assets.appendingPathComponent("favorites-operator.mjs")
    try Data("export {}\n".utf8).write(to: script)
    let reviewFile = state.appendingPathComponent("review.json")
    let review = #"{"launcherHost":"launcher.example.test","frontendAddress":"10.0.0.10","serverAddress":"10.0.0.30","operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,"licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}"#
    try Data(review.utf8).write(to: reviewFile)
    try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: reviewFile.path)

    let target = try Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 2, count: 32))
    let ownerName = "synthetic-publisher"
    let groupName = "synthetic-shared"

    func makeSettings(photosDir: String? = photos.path,
                      publishedDir: String? = nil,
                      publishedOwner: String? = nil,
                      sharedGroup: String? = nil,
                      statusDir: String? = nil) throws -> Settings {
        var raw: [String: String] = [
            "hostname": "launcher.example.test",
            "localAddress": "10.0.0.10",
            "certificate": state.appendingPathComponent("cert.pem").path,
            "key": state.appendingPathComponent("key.pem").path,
            "jellyfinServer": "10.0.0.30",
            "reviewFile": reviewFile.path,
            "stateDir": state.path
        ]
        if let photosDir { raw["photosDir"] = photosDir }
        if let publishedDir { raw["publishedDir"] = publishedDir }
        if let publishedOwner { raw["publishedOwner"] = publishedOwner }
        if let sharedGroup { raw["sharedGroup"] = sharedGroup }
        if let statusDir { raw["statusDir"] = statusDir }
        return try JSONDecoder().decode(Settings.self, from: JSONEncoder().encode(raw))
    }

    // Without publishedDir: legacy environment unchanged, photosDir verified, user/group lookup not required.
    let legacy = try Configuration(try makeSettings(), assets: assets, resolveUser: { _ in nil }, resolveGroup: { _ in nil })
    let legacyHost = try legacy.host(for: "10.0.0.20", target: target, local: "10.0.0.10")
    #expect(legacyHost.environment["PHOTOS"] == photos.path)
    #expect(legacyHost.environment["PUBLISHED_PHOTOS"] == nil)
    #expect(legacyHost.environment["PUBLISHED_UID"] == nil)
    #expect(legacyHost.environment["SHARED_GID"] == nil)
    #expect(legacyHost.environment["STATUS_DIR"] == nil)

    // Without publishedDir: missing legacy photosDir fails.
    #expect(throws: (any Error).self) {
        try Configuration(try makeSettings(photosDir: missingPhotos.path), assets: assets,
                          resolveUser: { _ in nil }, resolveGroup: { _ in nil })
    }
    #expect(throws: HomeError.self) {
        try Configuration(try makeSettings(photosDir: nil), assets: assets,
                          resolveUser: { _ in nil }, resolveGroup: { _ in nil })
    }

    // With publishedDir: does NOT open or require legacy photosDir (even if photosDir points to a nonexistent path).
    let uid: uid_t = 555
    let gid: gid_t = getegid()
    let live = try Configuration(
        try makeSettings(photosDir: missingPhotos.path, publishedDir: published.path,
                         publishedOwner: ownerName, sharedGroup: groupName, statusDir: status.path),
        assets: assets,
        resolveUser: { $0 == ownerName ? uid : nil },
        resolveGroup: { $0 == groupName ? gid : nil }
    )
    let liveHost = try live.host(for: "10.0.0.20", target: target, local: "10.0.0.10")
    #expect(liveHost.environment["PHOTOS"] == nil)
    #expect(liveHost.environment["PUBLISHED_PHOTOS"] == published.path)
    #expect(liveHost.environment["PUBLISHED_UID"] == String(uid))
    #expect(liveHost.environment["SHARED_GID"] == String(gid))
    #expect(liveHost.environment["STATUS_DIR"] == status.path)

    // clearNowStatus removes a regular now.json in a valid 0750 directory and refuses symlinks.
    let nowFile = status.appendingPathComponent("now.json")
    try Data("{}".utf8).write(to: nowFile)
    try fm.setAttributes([.posixPermissions: 0o640], ofItemAtPath: nowFile.path)
    live.clearNowStatus()
    #expect(!fm.fileExists(atPath: nowFile.path))

    let outside = realRoot.appendingPathComponent("keep.txt")
    try Data("keep".utf8).write(to: outside)
    try fm.createSymbolicLink(atPath: nowFile.path, withDestinationPath: outside.path)
    live.clearNowStatus()
    #expect(fm.fileExists(atPath: outside.path))
    try fm.removeItem(at: nowFile)

    // Fail closed on missing/unresolvable account/group, statusDir/owner/group without publishedDir, or bad paths/names.
    #expect(throws: HomeError.self) {
        try Configuration(try makeSettings(publishedDir: published.path, publishedOwner: nil, sharedGroup: groupName),
                          assets: assets, resolveUser: { _ in uid }, resolveGroup: { _ in gid })
    }
    #expect(throws: HomeError.self) {
        try Configuration(try makeSettings(publishedDir: published.path, publishedOwner: ownerName, sharedGroup: nil),
                          assets: assets, resolveUser: { _ in uid }, resolveGroup: { _ in gid })
    }
    #expect(throws: HomeError.self) {
        try Configuration(try makeSettings(publishedDir: published.path, publishedOwner: ownerName, sharedGroup: groupName),
                          assets: assets, resolveUser: { _ in nil }, resolveGroup: { _ in gid })
    }
    #expect(throws: HomeError.self) {
        try Configuration(try makeSettings(publishedDir: published.path, publishedOwner: ownerName, sharedGroup: groupName),
                          assets: assets, resolveUser: { _ in uid }, resolveGroup: { _ in nil })
    }
    #expect(throws: HomeError.self) {
        try Configuration(try makeSettings(statusDir: status.path), assets: assets,
                          resolveUser: { _ in uid }, resolveGroup: { _ in gid })
    }
    #expect(throws: HomeError.self) {
        try Configuration(try makeSettings(publishedOwner: ownerName), assets: assets,
                          resolveUser: { _ in uid }, resolveGroup: { _ in gid })
    }
    #expect(throws: HomeError.self) {
        try Configuration(try makeSettings(sharedGroup: groupName), assets: assets,
                          resolveUser: { _ in uid }, resolveGroup: { _ in gid })
    }
    for badName in ["", "..", "bad name", "bad/name"] {
        #expect(throws: HomeError.self) {
            try Configuration(try makeSettings(publishedDir: published.path, publishedOwner: badName, sharedGroup: groupName),
                              assets: assets, resolveUser: { _ in uid }, resolveGroup: { _ in gid })
        }
        #expect(throws: HomeError.self) {
            try Configuration(try makeSettings(publishedDir: published.path, publishedOwner: ownerName, sharedGroup: badName),
                              assets: assets, resolveUser: { _ in uid }, resolveGroup: { _ in gid })
        }
    }
    for bad in ["relative/path", published.path + "/", "/tmp/../tmp/published"] {
        #expect(throws: HomeError.self) {
            try Configuration(try makeSettings(publishedDir: bad, publishedOwner: ownerName, sharedGroup: groupName),
                              assets: assets, resolveUser: { _ in uid }, resolveGroup: { _ in gid })
        }
    }
}
