import Foundation
@testable import HafaTVOperator
import HafaTVPairing
import Testing
@testable import HafaTVOperatorPairing

// Documentation-range address only. No transport, Keychain or hardware.
private let stopTV = DiscoveredTV(id: 0, address: "192.0.2.30", port: 7345)
private enum StopTimeout: Error { case timeout }

/// One ordered record shared by the adapter, the host and the launcher.
@MainActor private final class Trail {
    var events: [String] = []
    var failDeletion = false
}

@MainActor
private final class StopAdapter: PairingAdapter {
    let trail: Trail
    init(_ trail: Trail) { self.trail = trail }
    func search() async throws -> [DiscoveredTV] { [stopTV] }
    func inspect(_ tv: DiscoveredTV) async throws -> InspectedTV { InspectedTV(tv: tv, model: "V655-G9") }
    func resume(_ tv: InspectedTV) async throws {}
    func pair(_ tv: InspectedTV, confirmed: Bool, pin: @escaping @Sendable () async throws -> PIN) async throws {}
    func stop() async { trail.events.append("adapter.stop") }
    func forget(_ tv: InspectedTV) async throws {
        trail.events.append("adapter.forget")
        if trail.failDeletion { throw StopTimeout.timeout }
    }
}

/// Records writes in order. Close is observed on the main actor so it orders against the adapter.
private final class StopHost: HostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var lines: [String] = []
    var exitedCleanly = true
    private var gate: AsyncStream<Void>?
    func holdClose() -> AsyncStream<Void>.Continuation {
        let (stream, continuation) = AsyncStream.makeStream(of: Void.self)
        lock.withLock { gate = stream }
        return continuation
    }
    let trail: Trail
    init(_ trail: Trail) { self.trail = trail }
    var sent: [String] { lock.withLock { lines } }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        lock.withLock { self.continuation = continuation }
        return stream
    }
    func send(_ line: Data) -> Bool {
        let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any]
        lock.withLock { lines.append(object?["action"] as? String ?? "?") }
        return true
    }
    func close() async {
        await MainActor.run { trail.events.append("host.closing") }
        if let gate = lock.withLock({ gate }) {
            for await _ in gate {}
        }
        lock.withLock { continuation?.yield(.closed); continuation?.finish() }
        await MainActor.run { trail.events.append("host.close") }
    }
    func emit(_ text: String) { lock.withLock { _ = continuation?.yield(.line(Data(text.utf8))) } }
}

/// Waits for the test to answer. Counts every call, including one made after Stop.
@MainActor private final class StopLauncher {
    let trail: Trail
    init(_ trail: Trail) { self.trail = trail }
    private(set) var calls = 0
    private var waiter: CheckedContinuation<LauncherReply, Never>?
    var waiting: Bool { waiter != nil }
    func launch() async -> LauncherReply {
        calls += 1
        trail.events.append("launcher")
        return await withCheckedContinuation { waiter = $0 }
    }
    func reply(_ reply: LauncherReply) { waiter?.resume(returning: reply); waiter = nil }
}

@MainActor
private struct Rig {
    let trail = Trail()
    let model: PairingModel
    let session: OperatorSession
    let host: StopHost
    let launcher: StopLauncher
    let opens: () -> Int

    init() async throws {
        let trail = trail
        let host = StopHost(trail)
        let launcher = StopLauncher(trail)
        var opened = 0
        let unused = URL(fileURLWithPath: "/synthetic/operator.mjs")
        let session = OperatorSession(configuration: HostConfiguration(node: unused, script: unused, environment: [:]),
                                      open: { _ in opened += 1; return host },
                                      launch: { await launcher.launch() })
        let model = PairingModel(adapter: StopAdapter(trail), locallyAuthorized: true) { _ in session }
        model.search()
        try await waitUntil { model.step == .choosing }
        model.select(stopTV.id)
        model.inspect()
        try await waitUntil { model.step == .confirming }
        model.confirm()
        try await waitUntil { model.step == .verified }
        try #require(model.rehearsal === session)
        self.model = model
        self.session = session
        self.host = host
        self.launcher = launcher
        self.opens = { opened }
    }

    /// Start and the idle snapshot. The host has received exactly one start.
    func started() async throws {
        session.perform(.start)
        host.emit(#"{"revision":0,"state":"idle"}"#)
        try await waitUntil { host.sent == ["start"] }
    }

    /// The operator's synchronous UI action. Nothing is awaited here.
    func end(forget: Bool) {
        if forget {
            model.requestForget()
            model.forget(confirmed: true)
            #expect(model.step == .forgetting)
        } else {
            model.beginStop()
            #expect(model.step == .stopping)
        }
        #expect(model.rehearsal == nil && model.pairedEndpoint == nil)
        #expect(session.phase == .stopping || session.phase == .stopped)
        #expect(!session.allows(.start))
    }

    func join(forget: Bool, opened: Bool = true) async throws {
        if forget { try await waitUntil { model.step == .idle } } else { await model.stop() }
        #expect(model.step == .idle && model.notice == (forget ? .forgotten : .stopped))
        try await drainQueue()
        // The child closes before the adapter stops or forgets.
        let close = trail.events.firstIndex(of: "host.close")
        let adapter = trail.events.firstIndex(of: forget ? "adapter.forget" : "adapter.stop")
        let adapterIndex = try #require(adapter)
        if opened {
            let closeIndex = try #require(close)
            #expect(closeIndex < adapterIndex)
        } else {
            #expect(close == nil)
        }
        #expect(session.phase == .stopped)
    }

    /// A stale reference to the retired child can never open or write anything.
    func expectStaleRefuses() async throws {
        let writes = host.sent
        for action in OperatorAction.allCases {
            #expect(!session.allows(action))
            session.perform(action)
        }
        try await drainQueue()
        #expect(opens() == 1 && host.sent == writes && session.phase == .stopped)
    }
}

@MainActor
private func waitUntil(_ condition: @MainActor () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(2)
    while !condition() {
        guard ContinuousClock.now < end else { throw StopTimeout.timeout }
        await Task.yield()
    }
}

@MainActor
private func drainQueue() async throws {
    for _ in 0..<10 {
        await Task.yield()
        try await Task.sleep(for: .milliseconds(5))
    }
}

/// Stop or Forget retires a launching child with an idle line queued for its reader.
/// It must not write the automatic start to the child.
@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func queuedHostLineAfterEndWritesNothing(forget: Bool) async throws {
    let rig = try await Rig()
    rig.session.perform(.start)
    #expect(rig.session.phase == .launching)
    rig.host.emit(#"{"revision":0,"state":"idle"}"#)
    rig.end(forget: forget)
    try await rig.join(forget: forget)
    #expect(!rig.host.sent.contains("start"))
    #expect(rig.launcher.calls == 0)
    try await rig.expectStaleRefuses()
}

@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func failedChildCleanupReachesPairedOwner(forget: Bool) async throws {
    let rig = try await Rig()
    rig.host.exitedCleanly = false
    try await rig.started()
    rig.session.handle(.line(Data(#"{"revision":1,"state":"failed"}"#.utf8)))
    rig.end(forget: forget)
    try await waitUntil { rig.model.step == .idle }
    #expect(rig.session.notice == .cleanupFailed)
    #expect(rig.model.notice == (forget ? .forgottenCleanupFailed : .cleanupFailed))
    #expect(rig.launcher.calls == 0)
}

/// The model learns the terminal result while the launch callback is still suspended.
@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func terminalReplyPrecedesRetirement(rejected: Bool) async throws {
    let rig = try await Rig()
    rig.host.exitedCleanly = !rejected
    try await rig.started()
    rig.host.emit(#"{"revision":1,"state":"launchPending"}"#)
    try await waitUntil { rig.launcher.waiting }
    rig.model.launcherReturned(rejected ? .pairingRejected : .notSent(.storageUnavailable), from: rig.session)
    let writes = rejected ? ["start", "stop"] : ["start", "launchNotSent", "stop"]
    #expect(rig.host.sent == writes)
    #expect(rig.model.pairedEndpoint == nil && rig.model.rehearsal == nil)
    #expect(rig.session.phase == .stopping && !rig.session.allows(.start))
    rig.launcher.reply(.accepted)
    try await waitUntil { rig.model.step == (rejected ? .needsForget : .idle) }
    #expect(rig.host.sent == writes)
    #expect(rig.model.notice == (rejected ? .cleanupFailed : .storageUnavailable))
    if rejected {
        rig.end(forget: true)
        try await waitUntil { rig.model.step == .idle }
        #expect(rig.model.notice == .forgottenCleanupFailed)
    }
}

@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func deletionRetryPreservesCleanupGuidance(invoked: Bool) async throws {
    let rig = try await Rig()
    rig.host.exitedCleanly = false
    rig.trail.failDeletion = true
    try await rig.started()
    if invoked {
        rig.host.emit(#"{"revision":1,"state":"launchPending"}"#)
        try await waitUntil { rig.launcher.waiting }
    }
    rig.end(forget: true)
    if invoked { rig.launcher.reply(.uncertain) }
    try await waitUntil { rig.model.step == .needsForget }
    #expect(rig.model.notice == .deletionAndCleanupFailed)
    if invoked { #expect(rig.session.notice == .launchUnresolved) }
    rig.trail.failDeletion = false
    rig.end(forget: true)
    try await waitUntil { rig.model.step == .idle }
    #expect(rig.model.notice == .forgottenCleanupFailed)
    #expect(rig.trail.events.filter { $0 == "host.close" }.count == 1)
}

/// beginLaunch queued its task before the operator acted. The launcher must never run.
@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func queuedLaunchAfterEndNeverCallsTheLauncher(forget: Bool) async throws {
    let rig = try await Rig()
    try await rig.started()
    // Deliver the grant synchronously, then end before yielding the main actor.
    rig.session.handle(.line(Data(#"{"revision":1,"state":"launchPending"}"#.utf8)))
    try #require(rig.session.machine.state == .launchPending)
    defer { rig.launcher.reply(.uncertain) }
    #expect(rig.launcher.calls == 0)
    rig.end(forget: forget)
    try await rig.join(forget: forget)
    #expect(rig.launcher.calls == 0)
    #expect(!rig.trail.events.contains("launcher"))
    #expect(rig.host.sent == ["start", "stopBeforeLaunch"])
    #expect(rig.session.notice == .stopped)
    try await rig.expectStaleRefuses()
}

/// The launcher answered in the same event as Stop or Forget. The reply is dropped.
@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func launcherReplyQueuedBeforeEndIsDropped(forget: Bool) async throws {
    let rig = try await Rig()
    try await rig.started()
    rig.host.emit(#"{"revision":1,"state":"launchPending"}"#)
    try await waitUntil { rig.launcher.waiting }
    rig.launcher.reply(.accepted)
    rig.end(forget: forget)
    try await rig.join(forget: forget)
    #expect(rig.launcher.calls == 1)
    #expect(rig.host.sent == ["start", "stop"])
    #expect(rig.session.notice == .launchUnresolved)
    try await rig.expectStaleRefuses()
}

/// A verified child that never started cannot be started through a stale reference.
@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func unstartedChildCannotStartAfterEnd(forget: Bool) async throws {
    let rig = try await Rig()
    rig.end(forget: forget)
    // Inside the window before teardown reaches the child.
    #expect(!rig.session.allows(.start))
    rig.session.perform(.start)
    #expect(rig.session.phase == .stopped)
    try await rig.join(forget: forget, opened: false)
    #expect(rig.opens() == 0 && rig.host.sent.isEmpty)
    let writes = rig.host.sent
    rig.session.perform(.start)
    try await drainQueue()
    #expect(rig.opens() == 0 && rig.host.sent == writes && rig.session.phase == .stopped)
}

/// A second Stop or Quit joins the same teardown and does not deadlock.
@Test(.timeLimit(.minutes(2))) @MainActor func repeatedEndJoinsOneTeardown() async throws {
    let rig = try await Rig()
    try await rig.started()
    rig.model.beginStop()
    rig.model.beginStop()
    async let first: Void = rig.model.stop()
    async let second: Void = rig.model.stop()
    _ = await (first, second)
    #expect(rig.trail.events.filter { $0 == "adapter.stop" }.count == 1)
    #expect(rig.trail.events.filter { $0 == "host.close" }.count == 1)
    #expect(rig.model.step == .idle && rig.session.phase == .stopped)
}

/// Unchanged: a standalone session restarts after its own Stop.
@Test(.timeLimit(.minutes(2))) @MainActor func standaloneSessionStillRestartsAfterStop() async throws {
    let trail = Trail()
    var hosts: [StopHost] = []
    let unused = URL(fileURLWithPath: "/synthetic/operator.mjs")
    let session = OperatorSession(configuration: HostConfiguration(node: unused, script: unused, environment: [:]),
                                  open: { _ in let host = StopHost(trail); hosts.append(host); return host })
    session.perform(.start)
    await session.stop()
    #expect(session.phase == .stopped && session.allows(.start))
    session.perform(.start)
    #expect(session.phase == .launching && hosts.count == 2)
    await session.stop()
}

@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func pairedTeardownWaitsForCloseCompletion(forget: Bool) async throws {
    let rig = try await Rig()
    try await rig.started()
    let gate = rig.host.holdClose()
    defer { gate.finish() }
    rig.end(forget: forget)
    try await waitUntil { rig.trail.events.contains("host.closing") }
    try await drainQueue()
    #expect(rig.trail.events == ["host.closing"])
    #expect(rig.session.phase == .stopping)
    gate.finish()
    try await rig.join(forget: forget)
}
