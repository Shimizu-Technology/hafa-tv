import Foundation
import Testing
@testable import HafaTVHome
import HafaTVPairing
import HafaTVOperator

@Test func homeNeedsContinuousDwellAndFreshInput() {
    for protected in [Screen.otherInput, .native, .unknown, .web, .launcher, .jellyfin, .unreachable] {
        var watcher = Watcher()
        #expect(watcher.shouldLaunch(.home, at: 0, paused: false) == false)
        #expect(watcher.shouldLaunch(.home, at: 0.49, paused: false) == false)
        #expect(watcher.shouldLaunch(protected, at: 2, paused: false) == false)
        #expect(watcher.shouldLaunch(.home, at: 4, paused: false) == false)
        #expect(watcher.shouldLaunch(.home, at: 6, paused: false) == true)
    }
}

@Test func powerEdgeWaitsForReadyHomeAndNeverTakesOverAnApp() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.off, at: 0, paused: false) == false)
    #expect(watcher.interval == 1.5)
    #expect(watcher.shouldLaunch(.unknown, at: 8, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 10, paused: false) == true)
    #expect(watcher.shouldLaunch(.home, at: 12, paused: false) == false)
    #expect(watcher.shouldLaunch(.off, at: 16, paused: false) == false)
    #expect(watcher.shouldLaunch(.otherInput, at: 26, paused: false) == false)
    #expect(watcher.shouldLaunch(.native, at: 28, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 30, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 32, paused: false) == true)
}

@Test func pauseExpiryStartsNewDwell() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.home, at: 0, paused: true) == false)
    #expect(watcher.shouldLaunch(.home, at: 899, paused: true) == false)
    #expect(watcher.shouldLaunch(.home, at: 900, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 902, paused: false) == true)
}

@Test func boundedFailuresAndRepairLatch() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.home, at: 0, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 2, paused: false) == true)
    #expect(watcher.shouldLaunch(.home, at: 16, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 17, paused: false) == true)
    #expect(watcher.shouldLaunch(.home, at: 76, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 77, paused: false) == true)
    #expect(watcher.shouldLaunch(.home, at: 9000, paused: false) == false)
    for i in 1...10 { _ = watcher.shouldLaunch(.unreachable, at: 9000 + Double(i), paused: false) }
    #expect(watcher.interval == 6)
    watcher.stopForRepair()
    for (i, screen) in [Screen.off, .home, .home, .home].enumerated() {
        #expect(watcher.shouldLaunch(screen, at: 10000 + Double(i * 10), paused: false) == false)
    }
}

@Test func commandVocabulary() throws {
    #expect(try Command(["pair"]) == .pair(nil))
    #expect(try Command(["pause"]) == .pause(15))
    #expect(try Command(["pause", "30"]) == .pause(30))
    #expect(try Command(["resume"]) == .resume)
    #expect(try Command(["record-home"]) == .recordHome)
    #expect(try Command(["record", "disney+"]) == .record(.disneyPlus))
    #expect(try Command(["run"]) == .run)
    #expect(try Command(["status"]) == .status)
    for args in [[], ["pause", "0"], ["pause", "1441"], ["pair", "192.0.2.1"], ["pair", "--pin"],
                 ["record", "Jellyfin"], ["record"], ["run", "now"], ["resume", "1"]] {
        #expect(throws: HomeError.self) { try Command(args) }
    }
}

@Test func recordedHomeIsBoundAndDisjoint() throws {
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
@Test func tlsNoticesCannotGrantAnEscape() {
    let feed = HostFeed()
    feed.consume(.line(Data(#"{"notice":"tlsRetained"}"#.utf8)))
    #expect(!feed.failed && feed.escape == nil)
    feed.consume(.line(Data(#"{"revision":1,"state":"active"}"#.utf8)))
    feed.consume(.line(Data(#"{"revision":2,"state":"vizioHome"}"#.utf8)))
    #expect(feed.escape == 2)
    feed.consume(.line(Data(#"{"revision":2,"state":"vizioHome"}"#.utf8)))
    #expect(!feed.failed && feed.escape == 2)
    feed.consume(.line(Data(#"{"revision":2,"state":"active"}"#.utf8)))
    #expect(feed.failed)
}

@Test func freshHomeVisitDoesNotInheritAnOldCooldown() {
    for previous in [Screen.off, .otherInput, .native, .jellyfin, .launcher] {
        var watcher = Watcher()
        _ = watcher.shouldLaunch(.home, at: 0, paused: false)
        #expect(watcher.shouldLaunch(.home, at: 2, paused: false) == true)
        _ = watcher.shouldLaunch(previous, at: 3, paused: false)
        if previous == .launcher { watcher.activated() }
        if previous != .off { _ = watcher.shouldLaunch(.home, at: 4, paused: false) }
        #expect(watcher.shouldLaunch(.home, at: 6, paused: false) == true)
    }
}

@Test func onlyExactLauncherCanMatchAndHomeIsRecognizedBySlot() throws {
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

@Test func powerOnHomeDescriptorKeepsItsSlot() throws {
    let body = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"TYPE":"T_APP_V1","VALUE":{"APP_ID":"synthetic-home","MESSAGE":"{\"app\":\"home\",\"bundle\":\"bundles/home\"}","NAME_SPACE":4}}}"#
    let data = Data(body.utf8)
    #expect(PanelReader.slot(data) == (try VizioAppIdentifier(appID: "synthetic-home", namespace: 4)).slot)
    #expect(PanelReader.slot(Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"x"}}}"#.utf8)) == nil)
}

@Test func statusKeepsReconnectAndJournalStatesThroughLongWaits() {
    for mode in [Report.Mode.reconnecting, .journalBlocked] {
        let status = Report(screen: .unreachable, mode: mode, listening: false)
        #expect(status.takeover(live: false, paused: false) == mode.rawValue)
    }
}

@Test func powerOnHomeNeverCountsAsALaunchAndKeepsTheWakeEdge() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.off, at: 0, paused: false) == false)
    for t in stride(from: 8.0, through: 40, by: 2) {
        #expect(watcher.shouldLaunch(.bootHome, at: t, paused: false) == false)
    }
    // After the daemon reopens recorded Home, the wake edge still skips dwell.
    #expect(watcher.shouldLaunch(.home, at: 42, paused: false) == true)
}

@Test func backEscapeEndsWhenTheViewerLeavesVizioHome() {
    var escape = EscapePause()
    func step(_ screen: Screen) -> Bool { escape.shouldResume(after: screen) }
    var r = step(.native); #expect(!r) // manual pause is never cut short
    escape.requested()
    r = step(.launcher); #expect(!r) // still leaving the launcher
    for screen in [Screen.home, .unknown, .unreachable, .bootHome] {
        r = step(screen); #expect(!r)
    }
    r = step(.native); #expect(r)
    r = step(.home); #expect(!r) // only once
    r = step(.native); #expect(!r)
    for left in [Screen.otherInput, .off, .jellyfin, .launcher, .web] {
        var e = EscapePause()
        e.requested()
        _ = e.shouldResume(after: .home)
        let resumed = e.shouldResume(after: left)
        #expect(resumed)
    }
    escape.requested()
    escape.clear()
    _ = step(.home)
    r = step(.native); #expect(!r)
}

@Test func fastTakeoverKeepsTheConfirmingSampleAndBacksOffWhenOffline() {
    var watcher = Watcher()
    #expect(watcher.shouldLaunch(.native, at: 0, paused: false) == false)
    #expect(watcher.interval == 0.75)
    #expect(watcher.shouldLaunch(.home, at: 0.75, paused: false) == false)
    #expect(watcher.interval == 0.5)
    #expect(watcher.shouldLaunch(.home, at: 1.25, paused: false) == true)
    #expect(watcher.shouldLaunch(.home, at: 2, paused: false) == false)
    for (i, delay) in [1.5, 3, 6, 6].enumerated() {
        _ = watcher.shouldLaunch(.unreachable, at: Double(i + 3), paused: false)
        #expect(watcher.interval == delay)
    }
}

@Test func normalizationIsBoundedAndReadyHomeCanLaunchImmediately() {
    var watcher = Watcher()
    for screen in [Screen.native, .otherInput, .web, .jellyfin, .launcher, .unknown, .off, .home] {
        #expect(watcher.shouldNormalize(screen, at: 0, paused: false) == false)
    }
    #expect(watcher.shouldNormalize(.bootHome, at: 0, paused: true) == false)
    #expect(watcher.shouldNormalize(.bootHome, at: 0, paused: false) == true)
    #expect(watcher.shouldLaunch(.bootHome, at: 0.1, paused: false) == false)
    #expect(watcher.interval == 0.25)
    #expect(watcher.shouldNormalize(.bootHome, at: 9.9, paused: false) == false)
    #expect(watcher.shouldNormalize(.bootHome, at: 10, paused: false) == true)
    #expect(watcher.shouldNormalize(.bootHome, at: 20, paused: false) == true)
    #expect(watcher.shouldNormalize(.bootHome, at: 60, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 61, paused: false) == true)
    #expect(watcher.shouldLaunch(.otherInput, at: 62, paused: false) == false)
    #expect(watcher.shouldNormalize(.bootHome, at: 63, paused: false) == true)
    #expect(watcher.shouldLaunch(.jellyfin, at: 64, paused: false) == false)
    #expect(watcher.shouldLaunch(.home, at: 65, paused: false) == false)
}

@Test func iconDirectoryDefaultsToStateAndAcceptsAnOverride() throws {
    var settings = Dictionary(uniqueKeysWithValues: ["hostname", "localAddress", "certificate", "key",
        "jellyfinServer", "reviewFile", "photosDir"].map { ($0, "synthetic") })
    settings["stateDir"] = "/synthetic/state"
    func decode(_ values: [String: String]) throws -> Settings {
        try JSONDecoder().decode(Settings.self, from: JSONEncoder().encode(values))
    }
    #expect(try decode(settings).iconFolder == "/synthetic/state/icons")
    settings["iconsDir"] = "/synthetic/art"
    #expect(try decode(settings).iconFolder == "/synthetic/art")
}
