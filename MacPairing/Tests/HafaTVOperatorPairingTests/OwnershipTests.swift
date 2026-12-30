import Darwin
import Foundation
@testable import HafaTVPairing
import Testing
@testable import HafaTVOperatorPairing

private func temporaryParent() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false)
    return url
}

// A separate process attempts exactly one nonblocking lock, then exits without unlocking.
private func otherProcess(_ directory: URL) throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
    process.environment = [:]
    process.arguments = ["-e", """
        use Fcntl qw(:flock);
        use Errno qw(EWOULDBLOCK);
        open(my $dir, '<', $ARGV[0]) or exit 2;
        exit 0 if flock($dir, LOCK_EX | LOCK_NB);
        exit 1 if $! == EWOULDBLOCK;
        exit 3;
        """, directory.path]
    try process.run()
    process.waitUntilExit()
    return process.terminationStatus
}

@Test(.timeLimit(.minutes(2))) func oneOwnerUntilReleaseOrProcessExit() throws {
    let parent = try temporaryParent()
    defer { try? FileManager.default.removeItem(at: parent) }
    let directory = parent.appendingPathComponent("Hafa TV Pairing Owner")
    try withExtendedLifetime(PairingOwnership(parent: parent)) { () throws -> Void in
        #expect(throws: OwnershipError.occupied) { try PairingOwnership(parent: parent) }
        #expect(try otherProcess(directory) == 1)
    }
    #expect(try otherProcess(directory) == 0)
    _ = try PairingOwnership(parent: parent)
}

@Test(.timeLimit(.minutes(2))) func releasingOwnerUnlocksEvenWithAnOutstandingDescriptorCopy() throws {
    let parent = try temporaryParent()
    defer { try? FileManager.default.removeItem(at: parent) }
    let directory = parent.appendingPathComponent("Hafa TV Pairing Owner")
    // Model a concurrent process launch holding a copy until exec. Inspect only
    // the test instance so production callers never get access to the descriptor.
    let copy = try withExtendedLifetime(PairingOwnership(parent: parent)) { owner in
        let fd = try #require(Mirror(reflecting: owner).descendant("descriptor") as? Int32)
        let duplicate = fcntl(fd, F_DUPFD_CLOEXEC, 0)
        try #require(duplicate >= 0)
        return duplicate
    }
    defer { close(copy) }
    #expect(try otherProcess(directory) == 0)
    _ = try PairingOwnership(parent: parent)
}

@Test(.timeLimit(.minutes(2))) func refuseSharedDirectoryOrRedirectedOwner() throws {
    let parent = try temporaryParent()
    defer { try? FileManager.default.removeItem(at: parent) }
    let path = parent.appendingPathComponent("Hafa TV Pairing Owner")
    let files = FileManager.default
    try files.createSymbolicLink(at: path, withDestinationURL: parent)
    #expect(throws: OwnershipError.unavailable) { try PairingOwnership(parent: parent) }
    try files.removeItem(at: path)
    try files.createDirectory(at: path, withIntermediateDirectories: false)
    try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: path.path)
    #expect(throws: OwnershipError.unavailable) { try PairingOwnership(parent: parent) }
}

@Test(.timeLimit(.minutes(2)), arguments: [OwnershipError.occupied, .unavailable]) @MainActor
func ownershipFailurePrecedesDiscovery(_ error: OwnershipError) async throws {
    var calls = 0
    let adapter = VizioPairingAdapter(coordinator: PairingCoordinator()) {
        calls += 1
        throw error
    }
    let preview = PairingModel(adapter: adapter)
    preview.search()
    #expect(calls == 0 && preview.step == .off)
    let model = PairingModel(adapter: adapter, locallyAuthorized: true)
    model.search()
    model.search()
    let deadline = ContinuousClock.now + .seconds(2)
    while model.step == .searching && ContinuousClock.now < deadline { await Task.yield() }
    #expect(calls == 1 && model.step == .idle)
    #expect(model.notice == (error == .occupied ? .ownerBusy : .ownerUnavailable))
    #expect(model.candidates.isEmpty && model.pairedEndpoint == nil)
}

@MainActor
private final class EmptyBrowser: CandidateBrowser {
    let results: Set<VizioCandidate> = []
    var starts = 0
    func start(failed: @escaping @MainActor () -> Void) { starts += 1 }
    func stop() {}
}

@Test(.timeLimit(.minutes(2))) @MainActor func successfulSearchKeepsOwnershipThroughDiscoveryTeardown() async throws {
    let parent = try temporaryParent()
    defer { try? FileManager.default.removeItem(at: parent) }
    let browser = EmptyBrowser()
    let discovery = VizioDiscovery(duration: .milliseconds(1)) { browser }
    var acquisitions = 0
    var adapter: VizioPairingAdapter? = VizioPairingAdapter(discovery: discovery, coordinator: PairingCoordinator()) {
        acquisitions += 1
        return try PairingOwnership(parent: parent)
    }
    for _ in 0..<2 {
        let results = try await adapter?.search()
        #expect(results?.isEmpty == true)
        await adapter?.stop()
        #expect(throws: OwnershipError.occupied) { try PairingOwnership(parent: parent) }
    }
    #expect(browser.starts == 2 && acquisitions == 1)
    adapter = nil
    _ = try PairingOwnership(parent: parent)
}

@Test(.timeLimit(.minutes(2))) func accountHomeResolvesWithoutCreatingAReservation() throws {
    let home = try PairingOwnership.accountHome()
    #expect(home.isFileURL && home.path.hasPrefix("/") && home.path != "/")
}
