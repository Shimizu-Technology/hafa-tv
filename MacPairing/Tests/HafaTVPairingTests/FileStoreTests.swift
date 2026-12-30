import os
import Foundation
import Testing
@testable import HafaTVPairing

private func scratch() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    return url
}

@Test(.timeLimit(.minutes(2))) func storeRejectsLinksWrongOwnerAndBroadPermissions() throws {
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

@Test(.timeLimit(.minutes(2))) func replaceUnsafeReplacesBadTurnEntryWithoutFollowingLinksWhileKeepingStrictRead() throws {
    let url = try scratch()
    defer { try? FileManager.default.removeItem(at: url) }
    let dir = try PrivateDirectory(url.path)
    let turnURL = url.appendingPathComponent("Turn.json")
    let fresh = Data(#"{"version":1}"#.utf8)

    // 1. Symlink: strict read fails, default save fails, replaceUnsafe replaces entry without touching target.
    let outside = try scratch()
    defer { try? FileManager.default.removeItem(at: outside) }
    let target = outside.appendingPathComponent("target.txt")
    try Data("untouched".utf8).write(to: target)
    try FileManager.default.createSymbolicLink(atPath: turnURL.path, withDestinationPath: target.path)
    #expect(throws: PairingFailure.self) { try dir.data("Turn.json", limit: 65536) }
    #expect(throws: PairingFailure.self) { try dir.save(data: fresh, to: "Turn.json") }
    try dir.save(data: fresh, to: "Turn.json", replaceUnsafe: true)
    #expect(try dir.data("Turn.json", limit: 65536) == fresh)
    #expect(try Data(contentsOf: target) == Data("untouched".utf8))

    // 2. Second hard link: strict read fails, replaceUnsafe replaces entry without touching the other link.
    let alias = url.appendingPathComponent("Turn.alias")
    try FileManager.default.linkItem(at: turnURL, to: alias)
    #expect(throws: PairingFailure.self) { try dir.data("Turn.json", limit: 65536) }
    #expect(throws: PairingFailure.self) { try dir.save(data: fresh, to: "Turn.json") }
    let replaced = Data(#"{"version":1,"turn":null}"#.utf8)
    try dir.save(data: replaced, to: "Turn.json", replaceUnsafe: true)
    #expect(try dir.data("Turn.json", limit: 65536) == replaced)
    #expect(try Data(contentsOf: alias) == fresh)
    try FileManager.default.removeItem(at: alias)

    // 3. Wrong mode (0640): strict read fails, replaceUnsafe atomically installs a clean 0600 file.
    #expect(chmod(turnURL.path, 0o640) == 0)
    #expect(throws: PairingFailure.self) { try dir.data("Turn.json", limit: 65536) }
    #expect(throws: PairingFailure.self) { try dir.save(data: fresh, to: "Turn.json") }
    try dir.save(data: fresh, to: "Turn.json", replaceUnsafe: true)
    #expect(try dir.data("Turn.json", limit: 65536) == fresh)
    var info = stat()
    #expect(lstat(turnURL.path, &info) == 0 && (info.st_mode & 0o777) == 0o600 && info.st_nlink == 1)
}

@Test(.timeLimit(.minutes(2))) func credentialSurvivesReopenButNeverChangesIdentity() throws {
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

@Test(.timeLimit(.minutes(2))) func panelParserRejectsUnknownPowerAndAmbiguousInput() {
    #expect(PanelReader.power(Data(#"{"ITEM":{"VALUE":1}}"#.utf8)) == true)
    #expect(PanelReader.power(Data(#"{"ITEMS":[{"VALUE":0}]}"#.utf8)) == false)
    #expect(PanelReader.power(Data(#"{"ITEM":{"VALUE":2}}"#.utf8)) == nil)
    #expect(PanelReader.smartCast(Data(#"{"ITEMS":[{"VALUE":"SmartCast"}]}"#.utf8)) == true)
    #expect(PanelReader.smartCast(Data(#"{"ITEMS":[{"VALUE":"HDMI-1"}]}"#.utf8)) == false)
    #expect(PanelReader.smartCast(Data(#"{"ITEMS":[{"VALUE":"Cast"},{"VALUE":"HDMI"}]}"#.utf8)) == nil)
}

@Test(.timeLimit(.minutes(2))) func serviceLogIsAppendOnlyAndRejectsLinksAndUnsafeModes() throws {
    let url = try scratch()
    defer { try? FileManager.default.removeItem(at: url) }
    let dir = try PrivateDirectory(url.path)
    let logs = url.appendingPathComponent("logs")
    let log = logs.appendingPathComponent("service.log")
    for _ in 1...2 {
        let handle = try dir.openLog()
        try handle.write(contentsOf: Data("ok".utf8))
        try handle.close()
    }
    let folder = try PrivateDirectory(logs.path)
    #expect(try folder.data("service.log") == Data("okok".utf8))
    #expect(chmod(log.path, 0o644) == 0)
    #expect(throws: PairingFailure.self) { try dir.openLog() }
    try FileManager.default.removeItem(at: log)
    try FileManager.default.createSymbolicLink(at: log, withDestinationURL: url.appendingPathComponent("target"))
    #expect(throws: PairingFailure.self) { try dir.openLog() }
    try FileManager.default.removeItem(at: logs)
    try FileManager.default.createSymbolicLink(at: logs, withDestinationURL: url)
    #expect(throws: PairingFailure.self) { try dir.openLog() }
}

private actor PollFixture: VizioTransport {
    nonisolated let leafSHA256 = Data(repeating: 1, count: 32)
    private var busy = false
    private var replies: [Result<String, PairingFailure>]
    private(set) var closes = 0
    init(_ replies: [Result<String, PairingFailure>]) { self.replies = replies }
    func exchange(_ request: VizioRequest) throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        guard !replies.isEmpty else { throw PairingFailure.unconfirmed }
        return Data(try replies.removeFirst().get().utf8)
    }
    func close() { closes += 1 }
}

private let powerOn = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":1}}"#
private let powerOff = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":0}}"#
private let input = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEMS":[{"VALUE":"CAST"}]}"#
private let badStatus = #"{"STATUS":{"RESULT":"FAILED"}}"#

@Test(.timeLimit(.minutes(2))) func watcherToleratesReadFailuresAndRefreshesTheReaderBeforeTeardown() async throws {
    let first = PollFixture([.failure(.unavailable), .success(powerOff),
                             .success(powerOn), .success(badStatus),
                             .success(powerOn), .success(input), .failure(.unavailable)])
    let second = PollFixture([.success(powerOff)])
    let transports = OSAllocatedUnfairLock(initialState: [first, second])
    let reader = PanelReader(token: try PairingToken(bytes: Data("synthetic".utf8))) {
        transports.withLock { $0.removeFirst() }
    }
    #expect(try await reader.poll() == .unknown)
    #expect(try await reader.poll() == .off)
    #expect(try await reader.poll() == .unknown)
    #expect(await first.closes == 0)
    #expect(try await reader.poll() == .unknown)
    #expect(await first.closes == 1)
    #expect(try await reader.poll() == .off)
    await reader.close()
    #expect(await second.closes == 1)
}

@Test(.timeLimit(.minutes(2))) func watcherThirdFailureRequiresReconnectAndTrustFailuresAreImmediate() async throws {
    let fixture = PollFixture([.success(badStatus), .failure(.unavailable), .success(badStatus),
                               .failure(.reconfirmDevice), .success(#"{"STATUS":{"RESULT":"PAIRING_DENIED"}}"#)])
    let denials = OSAllocatedUnfairLock(initialState: 0)
    let reader = PanelReader(token: try PairingToken(bytes: Data("synthetic".utf8)),
                             onDenial: { denials.withLock { $0 += 1 } }) { fixture }
    #expect(try await reader.poll() == .unknown)
    #expect(try await reader.poll() == .unknown)
    await #expect(throws: PairingFailure.unavailable) { try await reader.poll() }
    await #expect(throws: PairingFailure.reconfirmDevice) { try await reader.poll() }
    #expect(denials.withLock { $0 } == 0)
    await #expect(throws: PairingFailure.pairingRejected) { try await reader.poll() }
    #expect(denials.withLock { $0 } == 1)
}

@Test(.timeLimit(.minutes(2))) func pauseSnapshotSurvivesReplacementAndRemovalButStillRejectsHardLinks() throws {
    let url = try scratch()
    defer { try? FileManager.default.removeItem(at: url) }
    let dir = try PrivateDirectory(url.path)
    let pause = url.appendingPathComponent("Pause.json")
    try dir.save(1, to: "Pause.json")
    for value in 1...2 {
        // Force the exact gap between openat and fstat without a timing race.
        let snapshot = try FileHandle(forReadingFrom: pause)
        defer { try? snapshot.close() }
        if value == 1 { try dir.save(2, to: "Pause.json") }
        else { try dir.remove("Pause.json") }
        let fd = snapshot.fileDescriptor
        #expect(throws: PairingFailure.storageUnavailable) { try dir.check(fd, as: .file) }
        try dir.check(fd, as: .snapshot)
        #expect(try snapshot.readToEnd() == Data(String(value).utf8))
        #expect(try dir.load("Pause.json", as: Int.self) == (value == 1 ? 2 : nil))
    }

    try dir.save(3, to: "Pause.json")
    try FileManager.default.linkItem(at: pause, to: url.appendingPathComponent("alias"))
    #expect(throws: PairingFailure.storageUnavailable) { try dir.data("Pause.json") }
    #expect(throws: PairingFailure.storageUnavailable) { try dir.save(4, to: "Pause.json") }
    #expect(throws: PairingFailure.storageUnavailable) { try dir.remove("Pause.json") }
}
