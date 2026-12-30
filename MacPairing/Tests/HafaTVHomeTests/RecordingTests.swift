import Foundation
import Testing
@testable import HafaTVHome
import HafaTVOperatorPairing
@testable import HafaTVPairing

private actor DeniedPanel: VizioTransport {
    nonisolated let leafSHA256 = Data(repeating: 1, count: 32)
    private var busy = false
    private(set) var paths: [String] = []

    func exchange(_ request: VizioRequest) throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        paths.append(request.path)
        return Data(#"{"STATUS":{"RESULT":"PAIRING_DENIED"}}"#.utf8)
    }

    func close() {}
}

@Test(.timeLimit(.minutes(2)), arguments: [["record", "hulu"], ["record-home"]])
func firstPanelDenialBlocksBothRecordingCommands(arguments: [String]) async throws {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: url) }
    let state = try PrivateDirectory(url.path)
    let panel = DeniedPanel()
    let target = try Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: panel.leafSHA256)
    let store = FilePairingStore(state)
    try store.insert(Record(account: target.account, model: target.model, leafSHA256: target.leafSHA256,
                            clientID: UUID(), token: Data("synthetic".utf8)))
    let reader = try PanelReader(target: target, store: store) { panel }
    let context = try #require(FavoriteAppsSource.context(target: target, firmware: "synthetic-fw", data: nil))
    let apps = try FavoriteAppsSource(launcher: FixedLauncher(host: "placeholder.shimizu-technology.com"),
                                      file: url.appendingPathComponent("Apps.json"))
    let tv = Connection(location: Location(address: "192.0.2.1", port: 7345), context: context,
                        home: nil, coordinator: store.coordinator(), reader: reader)
    let command = try Command(arguments)
    await #expect(throws: PairingFailure.pairingRejected) {
        try await tv.record(command, state: state, apps: apps)
    }
    // The marker must already be durable before the CLI closes the connection.
    let reopened = FilePairingStore(try PrivateDirectory(url.path))
    #expect(try !reopened.paired)
    #expect(throws: PairingFailure.forgetRequired) { try reopened.matches(target) }
    await tv.close()
    #expect(await panel.paths == [PanelReader.powerPath])
    #expect(try state.data("Apps.json") == nil)
    #expect(try state.data("Home.json") == nil)
}

/// What `connect` makes of the saved files, for the service and for the record commands.
@Suite(.timeLimit(.minutes(2)))
struct SavedAppsAndHomeTests {
    private final class Setup {
        let root: URL
        let config: Configuration
        let target = try! Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 1, count: 32))
        let firmware = "synthetic-fw"

        init() throws {
            let made = FileManager.default.temporaryDirectory.appendingPathComponent("hafatv-saved-" + UUID().uuidString)
            for path in ["state", "photos", "assets"] {
                try FileManager.default.createDirectory(at: made.appendingPathComponent(path), withIntermediateDirectories: true,
                                                        attributes: [.posixPermissions: 0o700])
            }
            root = made.resolvingSymlinksInPath()
            try Data("export {}\n".utf8).write(to: root.appendingPathComponent("assets/favorites-operator.mjs"))
            let state = root.appendingPathComponent("state").path
            let review = #"{"launcherHost":"launcher.example.test","frontendAddress":"10.0.0.10","serverAddress":"10.0.0.30","operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,"licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}"#
            #expect(FileManager.default.createFile(atPath: state + "/review.json", contents: Data(review.utf8),
                                                   attributes: [.posixPermissions: 0o600]))
            let values = ["hostname": "launcher.example.test", "localAddress": "10.0.0.10", "certificate": state + "/cert.pem",
                          "key": state + "/key.pem", "jellyfinServer": "10.0.0.30", "reviewFile": state + "/review.json",
                          "stateDir": state, "photosDir": root.appendingPathComponent("photos").path]
            config = try Configuration(JSONDecoder().decode(Settings.self, from: JSONEncoder().encode(values)),
                                       assets: root.appendingPathComponent("assets"))
        }
        deinit { try? FileManager.default.removeItem(at: root) }

        func id(_ name: String) throws -> VizioAppIdentifier { try VizioAppIdentifier(appID: "synthetic-" + name, namespace: 4) }
        func save(_ app: NativeApp, _ name: String) throws {
            try config.apps.save(app, as: id(name), target: target, firmware: firmware)
        }
        /// As recorded while no app had this slot.
        func saveHome() throws {
            let empty = try #require(FavoriteAppsSource.context(target: target, firmware: firmware, data: nil))
            try config.state.save(RecordedHome(id("home"), registry: empty.registry), to: "Home.json")
        }
        func saved(daemon: Bool) throws -> (FavoriteAppsContext, VizioAppIdentifier?) {
            try config.saved(target: target, firmware: firmware, daemon: daemon)
        }
    }

    @Test func aLaterAppInHomesSlotIsOffAndTheServiceStarts() throws {
        let setup = try Setup()
        try setup.save(.netflix, "netflix")
        try setup.save(.paramountPlus, "paramount")
        try setup.save(.starz, "home")
        try setup.saveHome()

        let (context, home) = try setup.saved(daemon: true)
        #expect(try home == setup.id("home"))
        #expect(context.recorded == [.netflix, .paramountPlus])
        #expect(context.status == .recorded && context.moreStatus == .recorded)
        // The registry `connect` builds from it, with Home in it, is accepted too.
        _ = try VerifiedNativeAppRegistry(target: setup.target, firmware: setup.firmware, runtime: context.registry.runtime,
                                          mappings: context.registry.mappings, recordedHome: home)

        // Recording: Home stays Home, so it can be recorded again, and no app can be recorded from it.
        let (recording, none) = try setup.saved(daemon: false)
        #expect(none == nil)
        #expect(recording.recorded == [.netflix, .paramountPlus])
        let saved = try #require(try setup.config.state.load("Home.json", as: RecordedHome.self))
        #expect(try saved.validated(for: recording.registry) == setup.id("home"))
        _ = try RecordedHome(setup.id("home"), registry: recording.registry)

        // Recorded again from the right app, Starz is back.
        try setup.save(.starz, "starz")
        #expect(try setup.saved(daemon: true).0.recorded == [.netflix, .paramountPlus, .starz])
    }

    @Test func aFirstAppInHomesSlotStillStopsTheService() throws {
        let setup = try Setup()
        try setup.save(.netflix, "home")
        try setup.save(.starz, "starz")
        try setup.saveHome()
        #expect(throws: HomeError.recordHome) { try setup.saved(daemon: true) }
        // Recording still connects, so Netflix can be recorded again.
        #expect(try setup.saved(daemon: false).0.recorded == [.netflix, .starz])
    }

    @Test func withoutHomeOnlyRecordingConnects() throws {
        let setup = try Setup()
        try setup.save(.starz, "home")
        #expect(throws: HomeError.recordHome) { try setup.saved(daemon: true) }
        let (context, _) = try setup.saved(daemon: false)
        // An app that is recorded already is never recorded as Home.
        #expect(throws: HomeError.recordHome) { try RecordedHome(setup.id("home"), registry: context.registry) }
        #expect(diagnostic(HomeError.moreApps).contains("MoreApps.json"))
    }
}
