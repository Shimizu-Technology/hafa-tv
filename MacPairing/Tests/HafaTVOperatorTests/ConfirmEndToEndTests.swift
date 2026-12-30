import Foundation
import Testing
@testable import HafaTVOperator

private let confirmNode = ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"]

/// Opt in with HAFATV_E2E_NODE set to an absolute path to Node 22.13 or later.
/// The same disposable HOME follows three real children to test journal recovery.
@Suite(.enabled(if: confirmNode != nil, "Set HAFATV_E2E_NODE to an absolute Node path"),
       .timeLimit(.minutes(2)))
struct ConfirmEndToEndTests {
    @Test @MainActor func blockedPreflightNeverSendsStart() async throws {
        let home = FileManager.default.temporaryDirectory
            .appendingPathComponent("hafatv-confirm-e2e-blocked-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: home) }
        let recorder = try await withSession(home: home) { session, host in
            try #require(await until { session.machine.state == .failed })
            #expect(host.writes.isEmpty && session.notice == nil)
            for action in OperatorAction.allCases {
                #expect(session.allows(action) == (action == .stop))
            }
        }
        try recorder.expectTranscript(actions: [.stop], states: [.failed, .ended])
    }

    @Test @MainActor func confirmationAtTenSecondsIsTooLate() async throws {
        let home = FileManager.default.temporaryDirectory
            .appendingPathComponent("hafatv-confirm-e2e-cutoff-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: home) }
        let recorder = try await withSession(home: home) { session, _ in
            _ = try await matchAndSelect(session)
            try #require(await until { session.allows(.confirmJellyfin) })
            session.perform(.confirmJellyfin)
            try #require(await until { session.machine.state == .warning })
            #expect(!session.allows(.relaunch) && !session.allows(.confirmJellyfin))
        }
        try recorder.expectTranscript(actions: [.start, .match, .confirmJellyfin, .stop],
            states: [.idle, .waiting, .comparing, .active, .confirmingJellyfin, .warning, .ended])
    }

    @Test(.timeLimit(.minutes(1))) @MainActor
    func confirmsOnlyTheCurrentAttemptAndRecoversAnInterruptedOne() async throws {
        let home = FileManager.default.temporaryDirectory
            .appendingPathComponent("hafatv-confirm-e2e-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: home) }

        let verified = try await withSession(home: home) { session, host in
            let pending = try await matchAndSelect(session)
            #expect(session.notice == nil)
            try await confirm(pending, in: session, through: host)
        }
        try verified.expectTranscript(
            actions: [.start, .match, .confirmJellyfin, .stop],
            states: [.idle, .waiting, .comparing, .active, .confirmingJellyfin, .confirmedJellyfin, .ended])

        // The settled choice leaves a clean journal. Relaunch after another verified choice.
        let interrupted = try await withSession(home: home) { session, host in
            let earlier = try await matchAndSelect(session)
            try await confirm(earlier, in: session, through: host)
            try #require(session.allows(.relaunch))
            session.perform(.relaunch)
            let pending = try await matchAndSelect(session)
            #expect(pending.revision > earlier.revision)
            #expect(!session.allows(.relaunch))
            session.perform(.relaunch)
            #expect(session.allows(.stop))

            // Inject exactly the previous confirmation over the real pipe, past the Swift button gate.
            try #require(host.send(OperatorAction.confirmJellyfin.line(revision: earlier.revision)))
            try #require(await until { host.occurrences(of: pending) == 2 })
            #expect(session.machine.event == pending)
            #expect(session.notice == nil)
            // withSession stops this child before the current attempt is confirmed.
        }
        try interrupted.expectTranscript(
            actions: [.start, .match, .confirmJellyfin, .relaunch, .match, .confirmJellyfin, .stop],
            states: [.idle, .waiting, .comparing, .active, .confirmingJellyfin, .confirmedJellyfin,
                     .waiting, .comparing, .active, .confirmingJellyfin, .confirmingJellyfin, .ended])

        let recovered = try await withSession(home: home) { session, host in
            try #require(await until { session.machine.state == .warning })
            #expect(session.notice == .recoveredWarning)
            for action in [OperatorAction.start, .relaunch, .match, .confirmJellyfin] {
                #expect(!session.allows(action))
                session.perform(action)
            }
            #expect(host.writes.isEmpty)
            try #require(session.allows(.acknowledge))
            session.perform(.acknowledge)
            try #require(await until { session.machine.state == .acknowledged })
            // Observe two channel poll periods before asking for a fresh Start.
            try await Task.sleep(for: .milliseconds(400))
            #expect(session.machine.state == .acknowledged)
            #expect(host.writes.count == 1)
            try #require(session.allows(.start))
            session.perform(.start)
            let pending = try await matchAndSelect(session)
            try await confirm(pending, in: session, through: host)
        }
        try recovered.expectTranscript(
            actions: [.acknowledge, .start, .match, .confirmJellyfin, .stop],
            states: [.warning, .acknowledged, .waiting, .comparing, .active,
                     .confirmingJellyfin, .confirmedJellyfin, .ended])
    }
}

/// A recorder forwards every byte and event to the production HostProcess and OperatorSession.
private final class ConfirmPipeRecorder: HostChannel, @unchecked Sendable {
    private let host: HostProcess
    private let lock = NSLock()
    private var sent: [Data] = []
    private var received: [HostOutput] = []

    init(_ configuration: HostConfiguration) { host = HostProcess(configuration) }

    var writes: [Data] { lock.withLock { sent } }
    private var outputs: [HostOutput] { lock.withLock { received } }

    func launch() throws -> AsyncStream<HostOutput> {
        let inner = try host.launch()
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        Task {
            for await output in inner {
                lock.withLock { received.append(output) }
                continuation.yield(output)
            }
            continuation.finish()
        }
        return stream
    }

    func send(_ line: Data) -> Bool {
        lock.withLock { sent.append(line) }
        return host.send(line)
    }

    func close() async { await host.close() }

    func occurrences(of event: HostEvent) -> Int {
        outputs.count { output in
            guard case .line(let line) = output else { return false }
            return (try? HostEvent(line: line)) == event
        }
    }

    var closed: Bool { outputs.last == .closed }

    func expectTranscript(actions: [OperatorAction], states: [HostState]) throws {
        let actionNames = try writes.map { line in
            let fields = try #require(JSONSerialization.jsonObject(with: line) as? [String: Any])
            #expect(Set(fields.keys) == ["action", "revision"])
            return try #require(fields["action"] as? String)
        }
        #expect(actionNames == actions.map(\.rawValue))
        let events = try outputs.compactMap { output -> HostEvent? in
            if output == .closed { return nil }
            guard case .line(let line) = output else {
                Issue.record("Expected a bounded state record")
                return nil
            }
            let event = try HostEvent(line: line)
            if event.state == .confirmingJellyfin || event.state == .confirmedJellyfin {
                let fields = try #require(JSONSerialization.jsonObject(with: line) as? [String: Any])
                #expect(Set(fields.keys) == ["revision", "state"])
            }
            return event
        }
        #expect(events.map(\.state) == states)
    }
}

@MainActor
private func until(_ limit: Duration = .seconds(5), _ condition: () -> Bool) async -> Bool {
    let end = ContinuousClock.now + limit
    while !condition() {
        guard !Task.isCancelled, ContinuousClock.now < end else { return false }
        try? await Task.sleep(for: .milliseconds(20))
    }
    return true
}

@MainActor
private func matchAndSelect(_ session: OperatorSession) async throws -> HostEvent {
    try #require(await until { session.machine.state == .comparing })
    #expect(!session.allows(.confirmJellyfin))
    session.perform(.confirmJellyfin)
    try #require(await until { session.allows(.match) })
    session.perform(.match)
    try #require(await until { session.machine.state == .confirmingJellyfin })
    return try #require(session.machine.event)
}

@MainActor
private func confirm(_ pending: HostEvent, in session: OperatorSession, through host: ConfirmPipeRecorder) async throws {
    let before = host.writes.count
    // A signed choice must remain pending through channel polls without local input.
    try await Task.sleep(for: .milliseconds(400))
    try #require(session.machine.event == pending)
    #expect(host.writes.count == before)
    try #require(await until { session.allows(.confirmJellyfin) })
    session.perform(.confirmJellyfin)
    session.perform(.confirmJellyfin)
    let writes = host.writes
    try #require(writes.count == before + 1)
    let line = try #require(writes.last)
    let fields = try #require(JSONSerialization.jsonObject(with: line) as? [String: Any])
    #expect(fields["revision"] as? Int == pending.revision)
    try #require(await until { session.machine.state == .confirmedJellyfin })
    #expect(!session.allows(.confirmJellyfin))
    session.perform(.confirmJellyfin)
    #expect(host.writes.count == before + 1)
}

@MainActor
private func withSession(home: URL, _ body: (OperatorSession, ConfirmPipeRecorder) async throws -> Void)
    async throws -> ConfirmPipeRecorder {
    let fixture = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Fixtures/confirm-e2e/operator.mjs").standardizedFileURL.path
    let configuration = try HostConfiguration(node: try #require(confirmNode), script: fixture, from: [
        "LOCAL": "192.0.2.10", "TV": "192.0.2.20", "NAME": "launcher.example.test",
        "CERT": "/synthetic/cert.pem", "KEY": "/synthetic/key.pem", "HOME": home.path
    ])
    let host = ConfirmPipeRecorder(configuration)
    let session = OperatorSession(configuration: configuration, open: { _ in host })
    session.perform(.start)
    do {
        try #require(session.phase == .launching)
        try await body(session, host)
    } catch {
        await session.stop()
        throw error
    }
    let stopping = ContinuousClock.now
    await session.stop()
    #expect(ContinuousClock.now - stopping < HostProcess.grace)
    #expect(await until(.seconds(2)) { host.closed })
    #expect(session.phase == .stopped)
    #expect(session.notice == .stopped)
    return host
}
