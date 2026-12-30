import Darwin
import Foundation
import Testing
@testable import HafaTVPairing

private func socket(_ first: UInt8, _ second: UInt8, port: UInt16 = 7345) -> Data {
    var raw = sockaddr_in()
    raw.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    raw.sin_family = sa_family_t(AF_INET)
    raw.sin_port = port.bigEndian
    raw.sin_addr.s_addr = (UInt32(first) << 24 | UInt32(second) << 16 | 42).bigEndian
    return withUnsafeBytes(of: raw) { Data($0) }
}

@Test(.timeLimit(.minutes(2))) func privateCandidatesOnly() throws {
    for (a,b): (UInt8,UInt8) in [(10,0), (10,255), (172,16), (172,31), (192,168)] {
        for port: UInt16 in [7345,9000] {
            let value = try #require(VizioCandidate(socket: socket(a,b,port: port), advertisedPort: Int(port)))
            #expect(value.address == "\(a).\(b).0.42")
            #expect(value.port == port)
            #expect(String(describing: value) == "[private]")
            #expect(String(reflecting: value) == "[private]")
            #expect(Mirror(reflecting: value).children.isEmpty)
        }
    }
    for (a,b): (UInt8,UInt8) in [(172,15), (172,32), (192,0), (127,0), (169,254), (224,0), (0,0)] {
        #expect(VizioCandidate(socket: socket(a,b), advertisedPort: 7345) == nil)
    }
}

@Test(.timeLimit(.minutes(2))) func rejectsMalformedAndInconsistentSockets() {
    let valid = socket(10,0)
    var wrongLength = valid
    wrongLength[0] = 0
    var wrongFamily = valid
    wrongFamily[1] = UInt8(AF_INET6)
    for data in [Data(), valid.dropLast(), valid + Data([0]), wrongLength, wrongFamily] {
        #expect(VizioCandidate(socket: data, advertisedPort: 7345) == nil)
    }
    #expect(VizioCandidate(socket: valid, advertisedPort: 9000) == nil)
    #expect(VizioCandidate(socket: socket(10,0,port: 443), advertisedPort: 443) == nil)
    #expect(VizioCandidate(socket: valid, advertisedPort: -1) == nil)
}

@MainActor
private final class FakeBrowser: CandidateBrowser {
    var results = Set<VizioCandidate>()
    var fail: (@MainActor () -> Void)?
    var stops = 0
    var onStop: (@MainActor () -> Void)?
    func start(failed: @escaping @MainActor () -> Void) { fail = failed }
    func stop() { stops += 1; onStop?() }
}

// Bounded, cancellation-aware polling so a regression fails instead of hanging CI.
@MainActor
private func waitUntil(_ condition: @MainActor () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(10)
    while !condition() {
        try Task.checkCancellation()
        guard ContinuousClock.now < end else { throw PairingFailure.unavailable }
        await Task.yield()
    }
}

@Test(.timeLimit(.minutes(2))) @MainActor func browseReturnsEveryCandidateThenCleansUp() async throws {
    let browser = FakeBrowser()
    let service = VizioDiscovery(duration: .milliseconds(10)) { browser }
    #expect(browser.fail == nil)
    let first = try #require(VizioCandidate(socket: socket(10,1), advertisedPort: 7345))
    let other = try #require(VizioCandidate(socket: socket(10,2), advertisedPort: 7345))
    browser.results = [other, first, first]
    let found = try await service.search()
    #expect(found == [first, other])
    service.stop()
    #expect(browser.stops == 1)
}

@Test(.timeLimit(.minutes(1))) @MainActor func stopOverlapAndStaleCallback() async throws {
    let first = FakeBrowser(), next = FakeBrowser()
    var queue = [first, next]
    let service = VizioDiscovery(duration: .seconds(30)) { queue.removeFirst() }
    let operation = Task { try await service.search() }
    try await waitUntil { first.fail != nil }
    await #expect(throws: PairingFailure.busy) { try await service.search() }
    service.stop()
    service.stop()
    await #expect(throws: PairingFailure.cancelled) { try await operation.value }
    #expect(first.stops == 1)
    let again = Task { try await service.search() }
    try await waitUntil { next.fail != nil }
    first.fail?()
    #expect(next.stops == 0)
    next.fail?()
    await #expect(throws: PairingFailure.unavailable) { try await again.value }
    #expect(next.stops == 1)
}

@Test(.timeLimit(.minutes(1))) @MainActor func cancellingTaskStopsBrowse() async throws {
    let browser = FakeBrowser()
    let service = VizioDiscovery(duration: .seconds(30)) { browser }
    let operation = Task { try await service.search() }
    try await waitUntil { browser.fail != nil }
    operation.cancel()
    await #expect(throws: PairingFailure.cancelled) { try await operation.value }
    #expect(browser.stops == 1)
}

@Test(.timeLimit(.minutes(1))) @MainActor func cancellationBeforeSearchNeverStartsBrowse() async {
    var made = 0
    let service = VizioDiscovery(duration: .seconds(30)) { made += 1; return FakeBrowser() }
    let operation = Task { @MainActor in
        while !Task.isCancelled { await Task.yield() }
        return try await service.search()
    }
    operation.cancel()
    await #expect(throws: PairingFailure.cancelled) { try await operation.value }
    #expect(made == 0)
}

// The timer can finish the browse before cancellation lands. Even rounds cancel while browsing.
// Odd rounds cancel from inside stop(), after the timer has chosen success but before the
// continuation resumes. Either order must report the pairing error, never a result.
@Test(.timeLimit(.minutes(1))) @MainActor func cancellationRacingCompletionStillReportsCancelled() async throws {
    let candidate = try #require(VizioCandidate(socket: socket(10,1), advertisedPort: 7345))
    for round in 0..<40 {
        let browser = FakeBrowser()
        browser.results = [candidate]
        let service = VizioDiscovery(duration: round % 2 == 1 ? .milliseconds(1) : .seconds(30)) { browser }
        let operation = Task { try await service.search() }
        if round % 2 == 1 { browser.onStop = { operation.cancel() } }
        try await waitUntil { browser.fail != nil }
        if round % 2 == 0 { operation.cancel() }
        await #expect(throws: PairingFailure.cancelled) { try await operation.value }
        #expect(browser.stops == 1)
    }
}

@Test(.timeLimit(.minutes(1))) @MainActor func browserFailureRacingCancellationReportsCancelled() async throws {
    let browser = FakeBrowser()
    let service = VizioDiscovery(duration: .seconds(30)) { browser }
    let operation = Task { try await service.search() }
    browser.onStop = { operation.cancel() }
    try await waitUntil { browser.fail != nil }
    browser.fail?()
    await #expect(throws: PairingFailure.cancelled) { try await operation.value }
}
