import Foundation
import Security
import Testing
@testable import HafaTVPairing

private let first = try! Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 1, count: 32))
private let other = try! Target(stableID: "synthetic-B", model: "V655-G9", leafSHA256: first.leafSHA256)
private let rotated = try! Target(stableID: first.stableID, model: "V655-G9", leafSHA256: Data(repeating: 2, count: 32))
private let syntheticPIN = try! PIN("0000")
private let sample = try! PairingToken(bytes: Data("synthetic-token".utf8))
private enum Failure: Error { case offline }

final class Memory: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var data: [String:Entry] = [:]
    private var fault: String?
    func fail(_ name: String?) { lock.withLock { fault = name } }
    func read(_ account: String) throws -> Entry? {
        try lock.withLock {
            if fault == "read" { throw Failure.offline }
            return data[account]
        }
    }
    func insert(_ record: Record) throws {
        try lock.withLock {
            guard data[record.account] == nil, fault != "insert" else { throw Failure.offline }
            data[record.account] = .credential(record)
        }
    }
    func replace(_ account: String, with entry: Entry) throws {
        try lock.withLock {
            guard data[account] != nil, fault != "replace" else { throw Failure.offline }
            data[account] = entry
        }
    }
    func delete(_ account: String) throws {
        try lock.withLock {
            guard fault != "delete" else { throw Failure.offline }
            data[account] = nil
        }
    }
}

private actor Gate {
    var entered = false
    var suspended: CheckedContinuation<Void,Never>?
    func wait() async {
        await withCheckedContinuation { entered = true; suspended = $0 }
    }
    func release() { suspended?.resume(); suspended = nil }
    func started() async throws {
        let end = ContinuousClock.now + .seconds(2)
        while !entered {
            guard ContinuousClock.now < end else { throw Failure.offline }
            await Task.yield()
        }
    }
}

private actor Peer: PairingChannel {
    let target: Target
    let result: Validation?
    let gate: Gate?
    var events: [String] = []
    init(_ target: Target = first, result: Validation? = .accepted, gate: Gate? = nil) {
        self.target = target
        self.result = result
        self.gate = gate
    }
    func identity() -> Target { events.append("identity"); return target }
    func requestPIN(clientID: UUID, name: String, boundTo: Target) {
        #expect(name == "Hafa TV")
        #expect(boundTo == target)
        events.append("request")
    }
    func pair(pin: PIN, boundTo: Target) -> PairingToken {
        #expect(pin.digits == syntheticPIN.digits && boundTo == target)
        events.append("pair")
        return sample
    }
    func validate(token: PairingToken, boundTo: Target) async throws -> Validation {
        #expect(token.bytes == sample.bytes && boundTo == target)
        events.append("validate")
        await gate?.wait()
        guard let result else { throw Failure.offline }
        return result
    }
    func close() { events.append("close") }
}

private func enroll(_ store: Memory, target: Target = first) async throws {
    let c = PairingCoordinator(store: store)
    let peer = Peer(target)
    try await c.pair(selected: target, confirmed: true, peer: peer) { syntheticPIN }
    #expect(await c.isConnected)
    await c.stop()
    #expect(await peer.events == ["identity", "request", "pair", "validate", "close"])
}

@Test(.timeLimit(.minutes(2))) func keychainScopeAndPrivacy() throws {
    let record = Record(account: first.account, model: first.model, leafSHA256: first.leafSHA256,
                        clientID: UUID(), token: sample.bytes)
    let fields = try MacKeychain.item(record)
    #expect(fields[kSecAttrService as String] as? String == "com.shimizutechnology.hafatv.vizio.pairing")
    #expect(fields[kSecAttrAccount as String] as? String == first.account)
    #expect(first.account != other.account && first.account == rotated.account)
    #expect(!first.account.contains(first.stableID))
    #expect(fields[kSecAttrSynchronizable as String] as? Bool == false)
    #expect(fields[kSecUseDataProtectionKeychain as String] as? Bool == true)
    #expect(fields[kSecAttrAccessible as String] as? String == kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
    let bytes = try #require(fields[kSecValueData as String] as? Data)
    guard case .credential(let decoded) = try JSONDecoder().decode(Entry.self, from: bytes)
        else { Issue.record("record did not round-trip"); return }
    #expect(decoded.token == sample.bytes)
    for value: any PrivateValue in [sample, first, syntheticPIN, record, Entry.credential(record)] {
        #expect(String(reflecting: value) == "[private]")
        #expect(Mirror(reflecting: value).children.isEmpty)
    }
}

@Test(.timeLimit(.minutes(2))) func invalidInput() {
    for id in ["", " ", "192.0.2.1", "fake\n", String(repeating:"x", count:513)] {
        #expect(throws: PairingFailure.reconfirmDevice) {
            try Target(stableID: id, model: first.model, leafSHA256: first.leafSHA256)
        }
    }
    #expect(throws: PairingFailure.reconfirmDevice) {
        try Target(stableID: first.stableID, model: "Other", leafSHA256: first.leafSHA256)
    }
    #expect(throws: PairingFailure.reconfirmDevice) {
        try Target(stableID: first.stableID, model: first.model, leafSHA256: Data())
    }
    #expect(throws: PairingFailure.pairingRejected) { try PIN("00x0") }
    #expect(throws: PairingFailure.pairingRejected) { try PairingToken(bytes: Data()) }
}

@Test(.timeLimit(.minutes(2))) func selectedAndFreshIdentityMustAgree() async throws {
    let store = Memory()
    let c = PairingCoordinator(store: store)
    let untouched = Peer()
    await #expect(throws: PairingFailure.unconfirmed) {
        try await c.pair(selected: first, confirmed: false, peer: untouched) { syntheticPIN }
    }
    #expect(await untouched.events.isEmpty)
    try await enroll(store)
    for target in [other, rotated] {
        let changed = Peer(target)
        await #expect(throws: PairingFailure.reconfirmDevice) { try await c.resume(selected: first, peer: changed) }
        #expect(await changed.events == ["identity", "close"])
    }
    let rotatedPeer = Peer(rotated)
    await #expect(throws: PairingFailure.reconfirmDevice) { try await c.resume(selected: rotated, peer: rotatedPeer) }
    #expect(await rotatedPeer.events == ["identity", "close"])
    let freshConnection = Peer()
    try await c.resume(selected: first, peer: freshConnection)
    #expect(await freshConnection.events == ["identity", "validate"])
    await c.stop()
}

@Test(.timeLimit(.minutes(2))) func cancelOrRejectLeavesNoProvisionalItem() async throws {
    let store = Memory()
    let c = PairingCoordinator(store: store)
    let peer = Peer()
    await #expect(throws: PairingFailure.cancelled) {
        try await c.pair(selected: first, confirmed: true, peer: peer) { throw CancellationError() }
    }
    #expect(await peer.events == ["identity", "request", "close"])
    await #expect(throws: PairingFailure.pairingRejected) {
        try await c.pair(selected: first, confirmed: true, peer: Peer(result: .explicitlyRejected)) { syntheticPIN }
    }
    #expect(try store.read(first.account) == nil)
    #expect(await !c.isConnected)
}

@Test(.timeLimit(.minutes(2))) func outageVersusRejectionAndForget() async throws {
    let store = Memory()
    try await enroll(store)
    try await enroll(store, target: other)
    let c = PairingCoordinator(store: store)
    await #expect(throws: PairingFailure.unavailable) { try await c.resume(selected: first, peer: Peer(result: nil)) }
    let rejected = Peer(result: .explicitlyRejected)
    await #expect(throws: PairingFailure.forgetRequired) { try await c.resume(selected: first, peer: rejected) }
    #expect(await rejected.events == ["identity", "validate", "close"])
    let next = PairingCoordinator(store: store)
    let peer = Peer()
    await #expect(throws: PairingFailure.forgetRequired) { try await next.resume(selected: first, peer: peer) }
    #expect(await peer.events == ["identity", "close"])
    await #expect(throws: PairingFailure.forgetRequired) {
        try await next.pair(selected: first, confirmed: true, peer: Peer()) { syntheticPIN }
    }
    try await next.forget(selected: first)
    await #expect(throws: PairingFailure.missingPairing) { try await next.resume(selected: first, peer: Peer()) }
    try await next.resume(selected: other, peer: Peer(other))
    await next.stop()
    try await enroll(store)
}

@Test(.timeLimit(.minutes(2))) func storageFailures() async throws {
    let store = Memory()
    let c = PairingCoordinator(store: store)
    store.fail("insert")
    await #expect(throws: PairingFailure.storageUnavailable) {
        try await c.pair(selected: first, confirmed: true, peer: Peer()) { syntheticPIN }
    }
    #expect(await !c.isConnected)
    store.fail(nil)
    try await enroll(store)
    for op in ["read","replace"] {
        store.fail(op)
        let peer = Peer()
        await #expect(throws: PairingFailure.storageUnavailable) { try await c.resume(selected: first, peer: peer) }
        #expect(await peer.events == ["identity", "close"])
    }
    store.fail(nil)
    try await c.resume(selected: first, peer: Peer())
    store.fail("delete")
    await #expect(throws: PairingFailure.deletionFailed) { try await c.forget(selected: first) }
    #expect(await !c.isConnected)
}

@Test(.timeLimit(.minutes(2))) func forgetBeatsLateValidation() async throws {
    let store = Memory()
    try await enroll(store)
    let c = PairingCoordinator(store: store)
    let gate = Gate()
    let peer = Peer(gate: gate)
    let task = Task { try await c.resume(selected: first, peer: peer) }
    try await gate.started()
    await #expect(throws: PairingFailure.busy) { try await c.resume(selected: first, peer: Peer()) }
    try await c.forget(selected: first)
    await gate.release()
    await #expect(throws: PairingFailure.cancelled) { try await task.value }
    #expect(try store.read(first.account) == nil)
    #expect(await !c.isConnected)
}

@Test(.timeLimit(.minutes(2))) func stopPreservesSavedPairingUnlessExplicitlyRejected() async throws {
    for outcome: Validation? in [.accepted, nil, .explicitlyRejected] {
        let store = Memory()
        try await enroll(store)
        let c = PairingCoordinator(store: store)
        let gate = Gate()
        let peer = Peer(result: outcome, gate: gate)
        let task = Task { try await c.resume(selected: first, peer: peer) }
        try await gate.started()
        await c.stop()
        await gate.release()
        await #expect(throws: PairingFailure.cancelled) { try await task.value }
        #expect(await !c.isConnected)
        if outcome == .explicitlyRejected {
            await #expect(throws: PairingFailure.forgetRequired) { try await c.resume(selected: first, peer: Peer()) }
        } else {
            try await c.resume(selected: first, peer: Peer())
            await c.stop()
        }
    }
}

@Test(.timeLimit(.minutes(2))) func stoppingDuringPINPreventsLateSubmission() async throws {
    let store = Memory()
    let c = PairingCoordinator(store: store)
    let peer = Peer()
    let gate = Gate()
    let task = Task {
        try await c.pair(selected: first, confirmed: true, peer: peer) {
            await gate.wait()
            return syntheticPIN
        }
    }
    try await gate.started()
    await c.stop()
    await gate.release()
    await #expect(throws: PairingFailure.cancelled) { try await task.value }
    #expect(await peer.events == ["identity", "request", "close"])
    #expect(try store.read(first.account) == nil)
}

@Test(.timeLimit(.minutes(2))) func fileReservationSurvivesInterruptionButAnExplicitDenialPersists() async throws {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: url) }
    let dir = try PrivateDirectory(url.path)
    let store = FilePairingStore(dir)
    let coordinator = store.coordinator()
    try await coordinator.pair(selected: first, confirmed: true, peer: Peer()) { syntheticPIN }
    await coordinator.stop()
    let gate = Gate()
    let resume = Task { try await coordinator.resume(selected: first, peer: Peer(gate: gate)) }
    try await gate.started()
    // Observe the exact bytes that would survive a power loss during validation.
    let reopened = FilePairingStore(dir)
    #expect(try reopened.matches(first))
    await gate.release()
    try await resume.value
    await coordinator.stop()
    await #expect(throws: PairingFailure.forgetRequired) {
        try await coordinator.resume(selected: first, peer: Peer(result: .explicitlyRejected))
    }
    #expect(try !FilePairingStore(dir).paired)
    let retry = Peer()
    await #expect(throws: PairingFailure.forgetRequired) {
        try await reopened.coordinator().resume(selected: first, peer: retry)
    }
    #expect(await retry.events == ["identity", "close"])
}

@Test(.timeLimit(.minutes(2))) func validationDenialWinsWhenTheFileStoreCannotSaveItsMarker() async throws {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: url) }
    let store = FilePairingStore(try PrivateDirectory(url.path))
    let coordinator = store.coordinator()
    try await coordinator.pair(selected: first, confirmed: true, peer: Peer()) { syntheticPIN }
    await coordinator.stop()
    let gate = Gate()
    let peer = Peer(result: .explicitlyRejected, gate: gate)
    let resume = Task { try await coordinator.resume(selected: first, peer: peer) }
    try await gate.started()
    // Simulate storage disappearing after reservation but before the TV responds.
    try FileManager.default.removeItem(at: url.appendingPathComponent("Pairing.json"))
    await gate.release()
    await #expect(throws: PairingFailure.forgetRequired) { try await resume.value }
    #expect(await coordinator.rejectionMarkerWriteFailed)
    #expect(await !coordinator.isConnected)
    #expect(await peer.events == ["identity", "validate", "close"])
}
