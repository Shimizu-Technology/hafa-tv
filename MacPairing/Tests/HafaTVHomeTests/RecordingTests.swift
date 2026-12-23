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

@Test(arguments: [["record", "hulu"], ["record-home"]])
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
