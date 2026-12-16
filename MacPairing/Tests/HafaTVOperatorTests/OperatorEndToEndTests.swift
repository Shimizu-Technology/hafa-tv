import Foundation
import Testing
@testable import HafaTVOperator

/// Optional: the real HostProcess and OperatorSession drive operator.mjs's channel and the rehearsal
/// over private pipes. The runner names a trusted Node binary by absolute path:
/// HAFATV_E2E_NODE=/absolute/path/to/node swift test --package-path MacPairing --filter OperatorEndToEnd
/// The fixture opens no listener, reads no settings files and talks to no television.
enum EndToEnd {
    static let node = ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"]
    static let script = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Fixtures/operator-e2e/operator.mjs").standardizedFileURL.path
    /// HOLD in the fixture.
    static let hold = Duration.milliseconds(4500)
}

/// Passes everything through to the real HostProcess and keeps a copy of both directions.
private final class Recorder: HostChannel, @unchecked Sendable {
    private let host: HostProcess
    private let lock = NSLock()
    private var lines: [Data] = []
    private var written: ContinuousClock.Instant?
    private var outputs: [HostOutput] = []
    private var finished = false

    init(_ configuration: HostConfiguration) {
        host = HostProcess(configuration)
    }

    func launch() throws -> AsyncStream<HostOutput> {
        let inner = try host.launch()
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        Task {
            for await output in inner {
                lock.withLock { outputs.append(output) }
                continuation.yield(output)
            }
            lock.withLock { finished = true }
            continuation.finish()
        }
        return stream
    }

    func send(_ line: Data) -> Bool {
        lock.withLock {
            lines.append(line)
            if written == nil { written = .now }
        }
        return host.send(line)
    }

    func close() async { await host.close() }

    /// When the first line went to the child.
    var firstWrite: ContinuousClock.Instant? { lock.withLock { written } }

    var actions: [String] {
        lock.withLock { lines }.compactMap { line in
            (try? JSONSerialization.jsonObject(with: line) as? [String: Any])?["action"] as? String
        }
    }

    /// Every line from the child, parsed strictly. A malformed line appears as nil.
    var states: [HostState?] {
        lock.withLock { outputs }.compactMap { output in
            guard case .line(let line) = output else { return nil }
            return .some(try? HostEvent(line: line).state)
        }
    }

    /// True once stdout reached EOF, which follows the child's exit.
    func drained(within limit: Duration) async -> Bool {
        let end = ContinuousClock.now + limit
        while !lock.withLock({ finished && outputs.last == .closed }) {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return true
    }
}

private final class Opened {
    var last: Recorder?
}

/// Every wait is bounded. A false result fails the expectation instead of hanging.
@MainActor
private func until(_ limit: Duration = .seconds(5), _ condition: () -> Bool) async -> Bool {
    let end = ContinuousClock.now + limit
    while !condition() {
        guard ContinuousClock.now < end else { return false }
        try? await Task.sleep(for: .milliseconds(20))
    }
    return true
}

/// Synthetic values only. HOME is a disposable folder, so the real journal stays out of the user's home.
private func configuration(home: URL) throws -> HostConfiguration {
    try HostConfiguration(node: try #require(EndToEnd.node), script: EndToEnd.script, from: [
        "LOCAL": "192.0.2.10", "TV": "192.0.2.20", "NAME": "launcher.example.test",
        "CERT": "/synthetic/cert.pem", "KEY": "/synthetic/key.pem", "HOME": home.path])
}

/// One operator Start through Stop. Stop always runs, and the child must leave on its own.
@MainActor
private func session(home: URL, _ body: (OperatorSession, Recorder) async throws -> Void) async throws -> Recorder {
    let opened = Opened()
    let session = OperatorSession(configuration: try configuration(home: home), open: { configuration in
        let recorder = Recorder(configuration)
        opened.last = recorder
        return recorder
    })
    session.perform(.start)
    let host = try #require(opened.last)
    #expect(session.phase == .launching)
    do { try await body(session, host) }
    catch { await session.stop(); throw error }
    let began = ContinuousClock.now
    await session.stop()
    #expect(ContinuousClock.now - began < HostProcess.grace, "the child exited without being signalled")
    #expect(await host.drained(within: .seconds(2)))
    #expect(session.phase == .stopped)
    #expect(session.notice == .stopped)
    return host
}

@Suite(.serialized, .enabled(if: EndToEnd.node != nil, "Set HAFATV_E2E_NODE to an absolute Node path"))
struct OperatorEndToEnd {
    @Test(.timeLimit(.minutes(1))) @MainActor
    func startMatchSelectRelaunchWarningAndStop() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("hafatv-e2e-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: home) }

        // 1. Start waits out a slow journal reply, then Match, one selection and Relaunch.
        // Stop during the unverified relaunch leaves a warning in the journal.
        let first = try await session(home: home) { session, host in
            var heldPastTimeout = false
            let opened = await until(.seconds(9)) {
                // Two ticker periods past the action timeout, measured from the write.
                if let written = host.firstWrite, session.machine.state == .idle, session.machine.awaitingHost,
                   session.notice == nil, session.phase == .running,
                   ContinuousClock.now - written > OperatorMachine.acceptance + .milliseconds(500) {
                    heldPastTimeout = true
                }
                return session.machine.state == .comparing
            }
            #expect(opened)
            // The fixture holds the reply past the three-second action timeout. The opening stayed pending.
            #expect(heldPastTimeout)
            #expect(ContinuousClock.now - (host.firstWrite ?? .now) >= EndToEnd.hold)
            #expect(host.actions == ["start"])
            let comparison = try #require(session.machine.event?.comparison)
            #expect(comparison.groups.count == 3)
            #expect(await until { session.allows(.match) })
            session.perform(.match)
            #expect(await until { session.machine.state == .selected })
            #expect(session.machine.event?.tile == .netflix)
            // Home on the TV is outside the rehearsal. The operator's next step is Relaunch.
            #expect(session.allows(.relaunch))
            session.perform(.relaunch)
            #expect(await until { session.machine.state == .waiting })
            #expect(session.notice == nil)
        }
        #expect(first.actions == ["start", "match", "relaunch", "stop"])
        #expect(first.states == [.idle, .waiting, .comparing, .active, .selected, .waiting, .ended])

        // 2. A new process recovers the warning. Nothing opens until acknowledgment and a separate Start.
        let second = try await session(home: home) { session, host in
            #expect(await until { session.machine.state == .warning })
            #expect(session.phase == .running)
            #expect(session.notice == .recoveredWarning)
            for action in [OperatorAction.start, .relaunch, .match] {
                #expect(!session.allows(action))
                session.perform(action)
            }
            #expect(host.actions.isEmpty)
            session.perform(.acknowledge)
            #expect(await until { session.machine.state == .acknowledged })
            #expect(session.notice == nil)
            // Acknowledgment opens nothing by itself.
            try await Task.sleep(for: .milliseconds(400))
            #expect(session.machine.state == .acknowledged)
            #expect(host.actions == ["acknowledge"])
            session.perform(.start)
            #expect(await until { session.machine.state == .comparing })
            #expect(await until { session.allows(.match) })
            session.perform(.match)
            #expect(await until { session.machine.state == .selected })
            #expect(session.machine.event?.tile == .jellyfin)
        }
        #expect(second.actions == ["acknowledge", "start", "match", "stop"])
        #expect(second.states == [.warning, .acknowledged, .waiting, .comparing, .active, .selected, .ended])

        // 3. A settled selection leaves no stale warning for the next process.
        let third = try await session(home: home) { session, _ in
            #expect(await until { session.machine.state == .waiting })
            #expect(session.notice == nil)
        }
        #expect(third.actions == ["start", "stop"])
        #expect(third.states == [.idle, .waiting, .ended])
    }
}
