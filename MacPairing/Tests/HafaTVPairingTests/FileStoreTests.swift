import Foundation
import Testing
@testable import HafaTVPairing

private func scratch() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    return url
}

@Test func storeRejectsLinksWrongOwnerAndBroadPermissions() throws {
    let url = try scratch()
    defer { try? FileManager.default.removeItem(at: url) }
    let dir = try PrivateDirectory(url.path)
    #expect(throws: PairingFailure.self) { try PrivateDirectory(url.path, owner: geteuid() + 1) }
    try dir.save("synthetic", to: "Data.json")
    let path = url.appendingPathComponent("Data.json").path
    var info = stat()
    #expect(lstat(path, &info) == 0 && info.st_mode & 0o777 == 0o600)
    #expect(chmod(path, 0o640) == 0)
    #expect(throws: PairingFailure.self) { try dir.data("Data.json") }
    #expect(throws: PairingFailure.self) { try dir.save(1, to: "Data.json") }
    #expect(chmod(path, 0o600) == 0)
    try FileManager.default.createSymbolicLink(atPath: url.appendingPathComponent("Pairing.json").path,
                                               withDestinationPath: path)
    #expect(throws: PairingFailure.self) { try FilePairingStore(dir).paired }
    #expect(throws: PairingFailure.self) { try dir.save(1, to: "Pairing.json") }
    let link = url.appendingPathComponent("folder")
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: url)
    #expect(throws: PairingFailure.self) { try PrivateDirectory(link.path) }
    #expect(chmod(url.path, 0o755) == 0)
    #expect(throws: PairingFailure.self) { try dir.data("Data.json") }
}

@Test func credentialSurvivesReopenButNeverChangesIdentity() throws {
    let url = try scratch()
    defer { try? FileManager.default.removeItem(at: url) }
    let dir = try PrivateDirectory(url.path)
    let owner = try dir.lock()
    defer { try? owner.close() }
    #expect(throws: PairingFailure.busy) { try dir.lock() }
    let store = FilePairingStore(dir)
    func target(_ id: String, _ leaf: UInt8) throws -> Target {
        try Target(stableID: id, model: "V655-G9", leafSHA256: Data(repeating: leaf, count: 32))
    }
    let a = try target("synthetic-A", 1)
    let record = Record(account: a.account, model: a.model, leafSHA256: a.leafSHA256,
                        clientID: UUID(), token: Data("synthetic".utf8))
    try store.insert(record)
    #expect(throws: PairingFailure.self) { try store.insert(record) }
    let reopened = FilePairingStore(try PrivateDirectory(url.path))
    #expect(try reopened.matches(a))
    #expect(try !reopened.matches(target("synthetic-B", 1)))
    #expect(throws: PairingFailure.forgetRequired) { try reopened.matches(target("synthetic-A", 2)) }
    try store.block(a)
    #expect(try !reopened.paired)
    try store.replace(a.account, with: .credential(record))
    #expect(try reopened.matches(a))
    try store.delete(a.account)
    #expect(try !reopened.paired)
}

@Test func panelParserRejectsUnknownPowerAndAmbiguousInput() {
    #expect(PanelReader.power(Data(#"{"ITEM":{"VALUE":1}}"#.utf8)) == true)
    #expect(PanelReader.power(Data(#"{"ITEMS":[{"VALUE":0}]}"#.utf8)) == false)
    #expect(PanelReader.power(Data(#"{"ITEM":{"VALUE":2}}"#.utf8)) == nil)
    #expect(PanelReader.smartCast(Data(#"{"ITEMS":[{"VALUE":"SmartCast"}]}"#.utf8)) == true)
    #expect(PanelReader.smartCast(Data(#"{"ITEMS":[{"VALUE":"HDMI-1"}]}"#.utf8)) == false)
    #expect(PanelReader.smartCast(Data(#"{"ITEMS":[{"VALUE":"Cast"},{"VALUE":"HDMI"}]}"#.utf8)) == nil)
}
