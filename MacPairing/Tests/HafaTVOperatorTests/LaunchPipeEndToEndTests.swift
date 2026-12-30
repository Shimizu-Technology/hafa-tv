import Combine
import Foundation
import Testing
@testable import HafaTVOperator

private let launchNode = ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"]

@Suite(.enabled(if: launchNode != nil, "Set HAFATV_E2E_NODE to an absolute Node 22.13+ path"),
       .timeLimit(.minutes(2)))
struct LaunchPipeEndToEndTests {
    @Test @MainActor func relaunchCrossesHomeAlreadyInPipe() async throws {
        try await withLaunchHome(.home) { home in
            try await withLaunchPipe(home) { pipe in
                let pending = try await pipe.launchPending(call: 1)
                pipe.host.beforeHome = { [weak session = pipe.session] in
                    guard await launchUntil(.seconds(5), { session?.machine.state == .active }) else { return }
                    session?.perform(.relaunch)
                }
                try pipe.launch.reply(.accepted, to: 1)
                _ = try await pipe.waitFor("comparing")
                pipe.clock.advance(.seconds(1))
                pipe.session.perform(.match)
                let second = try await pipe.launchPending(call: 2)
                #expect(second.revision == pending.revision + 4)
                #expect(pipe.host.writes.filter { $0.action == "relaunch" }.count == 1)
                try await pipe.acceptAndMatch(second, call: 2)
            }
        }
    }

    @Test(arguments: [LaunchFixture.focused, .lost])
    @MainActor func timelyMatchSettlesAfterCutoff(_ mode: LaunchFixture) async throws {
        try await withLaunchHome(mode) { home in
            try await withLaunchPipe(home) { pipe in
                _ = try await pipe.launchPending(call: 1)
                try pipe.launch.reply(.accepted, to: 1)
                _ = try await pipe.waitFor("comparing")
                pipe.clock.advance(.milliseconds(9999))
                pipe.session.perform(.match)
                pipe.clock.advance(.milliseconds(51))
                pipe.session.tick()
                #expect(!pipe.session.allows(.match) && !pipe.session.allows(.relaunch))
                _ = try await pipe.waitFor(mode == .lost ? "pageEnded" : "active")
                #expect(try !hasUnresolvedLaunch(home))
                if mode == .lost {
                    #expect(!pipe.host.events.contains { $0.state == .active || $0.state == .warning })
                    #expect(pipe.session.notice == nil && pipe.session.allows(.relaunch))
                    #expect(pipe.launch.calls == 1)
                    pipe.session.perform(.relaunch)
                    let second = try await pipe.launchPending(call: 2)
                    try await pipe.acceptAndMatch(second, call: 2)
                }
            }
        }
    }

    @Test(arguments: [LaunchFixture.focused, .waiting])
    @MainActor func acceptedStillNeedsLocalMatch(_ mode: LaunchFixture) async throws {
        try await withLaunchHome(mode) { home in
            try await withLaunchPipe(home) { pipe in
                let pending = try await pipe.launchPending(call: 1)
                for action in [OperatorAction.start, .relaunch, .match] {
                    #expect(!pipe.session.allows(action))
                    pipe.session.perform(action)
                    try await pipe.refused(action.rawValue, on: pending)
                }
                #expect(pipe.host.resultWrites.isEmpty)
                let stale = pending.revision - 1
                try await pipe.refused("launchAccepted", on: pending, revision: stale)
                #expect(pipe.launch.calls == 1)
                #expect(!pipe.host.events.contains { $0.state == .comparing })
                #expect(pipe.host.resultWrites == [.init(action: "launchAccepted", revision: stale)])
                #expect(try hasUnresolvedLaunch(home))

                try await pipe.acceptAndMatch(pending, expectsWaiting: mode == .waiting)
                #expect(try !hasUnresolvedLaunch(home))
            }

            // A verified opening should start from idle after the child exits.
            try await withLaunchPipe(home) { pipe in
                let pending = try await pipe.launchPending(call: 1)
                #expect(pipe.host.events.first?.state == .idle)
                try await pipe.acceptAndMatch(pending, expectsWaiting: mode == .waiting)
            }
        }
    }

    @Test(arguments: [false, true])
    @MainActor func preGrantExpiryAllowsManualRelaunch(tickFirst: Bool) async throws {
        try await withLaunchHome(.pregrant) { home in
            try await withLaunchPipe(home) { pipe in
                // Deliver the actual terminal line at the local cutoff, with or without a prior tick.
                pipe.host.beforeEnded = { [weak session = pipe.session, clock = pipe.clock] in
                    clock.advance(.seconds(10))
                    if tickFirst { session?.tick() }
                }
                try #require(await launchUntil { pipe.session.phase == .stopped || pipe.session.machine.state == .ended })
                try #require(pipe.session.phase == .running)
                #expect(pipe.host.events.map(\.state) == [.idle, .ended])
                #expect(pipe.launch.calls == 0 && pipe.host.resultWrites.isEmpty)
                #expect(try !hasUnresolvedLaunch(home))
                #expect(Copy(session: pipe.session).headline == "Launcher unavailable")
                #expect(!pipe.session.allows(.start) && !pipe.session.allows(.match))
                try #require(pipe.session.allows(.relaunch))
                pipe.session.perform(.relaunch)
                let pending = try await pipe.launchPending(call: 1)
                try await pipe.acceptAndMatch(pending)
            }
        }
    }

    @Test(arguments: [false, true], [false, true]) @MainActor
    func retireBeforeInvocation(atCutoff: Bool, failedClear: Bool) async throws {
        try await withLaunchHome(failedClear ? .fault : .focused) { home in
            try await withLaunchPipe(home) { pipe in
                pipe.host.beforeGrant = { [weak session = pipe.session, clock = pipe.clock] data in
                    if atCutoff {
                        session?.handle(.line(data))
                        clock.advance(.seconds(10))
                    }
                    // Otherwise the grant is still unread by the session.
                    session?.retire()
                }
                try #require(await launchUntil { pipe.session.phase == .stopped })
                #expect(pipe.launch.calls == 0)
                let request = try #require(pipe.host.events.first?.revision)
                #expect(pipe.host.writes == [.init(action: "start", revision: request),
                                             .init(action: "stopBeforeLaunch", revision: request)])
                #expect(pipe.host.exitedCleanly == !failedClear)
                #expect(pipe.session.notice == (failedClear ? .cleanupFailed : .stopped))
                #expect(try hasUnresolvedLaunch(home) == failedClear)
            }
            try await withLaunchPipe(home) { fresh in
                if failedClear {
                    _ = try await fresh.waitFor("warning")
                    #expect(fresh.host.writes.isEmpty && fresh.launch.calls == 0)
                } else {
                    _ = try await fresh.launchPending(call: 1)
                    #expect(fresh.host.events.first?.state == .idle)
                    try fresh.launch.reply(.notSent, to: 1)
                    _ = try await fresh.waitFor("ended")
                }
            }
        }
    }

    @Test(arguments: [LaunchFixture.pregrantfault, .nodeCutoff]) @MainActor
    func retirementReportsUnsettledClear(mode: LaunchFixture) async throws {
        try await withLaunchHome(mode) { home in
            try await withLaunchPipe(home) { pipe in
                if mode == .pregrantfault {
                    _ = try await pipe.waitFor("failed")
                    #expect(pipe.launch.calls == 0)
                } else {
                    _ = try await pipe.launchPending(call: 1)
                    try pipe.launch.reply(.notSent, to: 1)
                    _ = try await pipe.waitFor("warning")
                }
                pipe.session.retire()
                await pipe.session.stop()
                #expect(!pipe.host.exitedCleanly)
                #expect(pipe.session.notice == .cleanupFailed)
                #expect(try hasUnresolvedLaunch(home))
            }
            try await withLaunchPipe(home) { next in
                _ = try await next.waitFor("warning")
                #expect(next.host.writes.isEmpty && next.launch.calls == 0)
            }
        }
    }

    @Test @MainActor func stalledOpeningCleanupStopsWithoutGrant() async throws {
        try await withLaunchHome(.stalled) { home in
            try await withLaunchPipe(home) { pipe in
                try #require(await launchUntil { (try? hasUnresolvedLaunch(home)) == true })
                pipe.clock.advance(.milliseconds(12999))
                pipe.session.tick()
                #expect(pipe.session.phase == .running && pipe.session.allows(.stop))
                #expect(!pipe.session.allows(.relaunch) && !pipe.session.allows(.match))
                pipe.clock.advance(.milliseconds(1))
                pipe.session.tick()
                #expect(pipe.session.phase == .stopping)
                await pipe.session.stop()
                #expect(pipe.session.notice == .cleanupTimeout)
                #expect(pipe.host.writes.map(\.action) == ["start", "stopBeforeLaunch"])
                #expect(pipe.launch.calls == 0 && pipe.host.resultWrites.isEmpty)
                #expect(try !hasUnresolvedLaunch(home))
            }
        }
    }

    @Test @MainActor func definitelyUnsentRequiresASeparateRelaunch() async throws {
        try await withLaunchHome(.focused) { home in
            try await withLaunchPipe(home) { pipe in
                let pending = try await pipe.launchPending(call: 1)
                try pipe.launch.reply(.notSent, to: 1)
                let ended = try await pipe.waitFor("ended")
                #expect(pipe.session.machine.launch == .notSent)
                #expect(Copy(session: pipe.session).headline == "Launcher unavailable")
                #expect(try !hasUnresolvedLaunch(home))
                #expect(pipe.host.resultWrites == [.init(action: "launchNotSent", revision: pending.revision)])
                for action in [OperatorAction.start, .match, .acknowledge] {
                    #expect(!pipe.session.allows(action))
                    pipe.session.perform(action)
                }
                try await pipe.refused("start", on: ended)
                #expect(pipe.launch.calls == 1)

                try #require(pipe.session.allows(.relaunch))
                pipe.session.perform(.relaunch)
                let fresh = try await pipe.launchPending(call: 2)
                #expect(fresh.revision > pending.revision)
                // The previous result must be refused even when a new result is expected.
                try await pipe.refused("launchNotSent", on: fresh, revision: pending.revision)
                try await pipe.acceptAndMatch(fresh, call: 2)
            }
        }
    }

    @Test(arguments: LaunchInterruption.allCases)
    @MainActor func interruptedLaunchWarnsOnRestart(_ interruption: LaunchInterruption) async throws {
        try await withLaunchHome(interruption == .nodeCutoff ? .nodeCutoff : .focused) { home in
            try await withLaunchPipe(home) { first in
                let pending = try await first.launchPending(call: 1)
                switch interruption {
                case .stop:
                    first.session.perform(.stop)
                case .eof:
                    await first.host.close() // Close the real stdin without writing Stop.
                case .uncertain:
                    try first.launch.reply(.uncertain, to: 1)
                case .swiftCutoff:
                    first.clock.advance(.seconds(10))
                    try first.launch.reply(.accepted, to: 1)
                    // This case advances only Swift's clock. Give the old reply a turn
                    // before closing the child with the Node clock still frozen.
                    try await Task.sleep(for: .milliseconds(300))
                    #expect(first.host.resultWrites.isEmpty)
                    await first.session.stop()
                case .nodeCutoff:
                    try first.launch.reply(.notSent, to: 1)
                    _ = try await first.waitFor("warning")
                    await first.session.stop()
                }
                if interruption == .stop || interruption == .eof {
                    // Observe the child's EOF before releasing the outstanding
                    // callback. Start is blocked until the callback returns.
                    try #require(await first.host.waitForEOF())
                    #expect(!first.session.allows(.start))
                    first.session.perform(.start)
                    #expect(first.launch.calls == 1)
                    try first.launch.reply(.accepted, to: 1)
                }
                try #require(await launchUntil(.seconds(5)) { first.session.phase == .stopped })
                #expect(try hasUnresolvedLaunch(home))
                #expect(first.host.resultWrites == (interruption == .nodeCutoff
                    ? [.init(action: "launchNotSent", revision: pending.revision)] : []))
                if interruption == .eof { #expect(!first.host.writes.contains { $0.action == "stop" }) }

                try await first.restart { next in
                    let warning = try await next.waitFor("warning")
                    #expect(next.session.notice == .recoveredWarning)
                    #expect(next.host.writes.isEmpty)
                    for action in [OperatorAction.start, .relaunch, .match] {
                        #expect(!next.session.allows(action))
                        next.session.perform(action)
                        try await next.refused(action.rawValue, on: warning)
                    }
                    #expect(next.launch.calls == 1)
                    try #require(next.session.allows(.acknowledge))
                    next.session.perform(.acknowledge)
                    let acknowledged = try await next.waitFor("acknowledged")
                    try await next.refused("match", on: acknowledged)
                    try await Task.sleep(for: .milliseconds(400))
                    #expect(next.session.machine.event == acknowledged)
                    #expect(next.launch.calls == 1)
                    #expect(!next.host.writes.contains { $0.action == "launchAccepted" || $0.action == "launchNotSent" })
                    #expect(try !hasUnresolvedLaunch(home))

                    try #require(next.session.allows(.start))
                    next.session.perform(.start)
                    let fresh = try await next.launchPending(call: 2)
                    if interruption == .stop || interruption == .eof {
                        // The previous callback must not have written to either child.
                        try await next.refused("match", on: fresh)
                        try await Task.sleep(for: .milliseconds(250))
                        #expect(next.session.machine.event == fresh)
                        #expect(first.host.resultWrites.isEmpty && next.host.resultWrites.isEmpty)
                    }
                    try await next.acceptAndMatch(fresh, call: 2)
                }
            }
        }
    }

    @Test @MainActor func acceptedDoesNotExtendTheLocalMatchWindow() async throws {
        try await withLaunchHome(.focused) { home in
            try await withLaunchPipe(home) { pipe in
                let pending = try await pipe.launchPending(call: 1)
                pipe.clock.advance(.seconds(9))
                try pipe.launch.reply(.accepted, to: 1)
                _ = try await pipe.waitFor("comparing")
                #expect(pipe.host.resultWrites == [.init(action: "launchAccepted", revision: pending.revision)])
                #expect(try hasUnresolvedLaunch(home))

                pipe.clock.advance(.seconds(1))
                #expect(!pipe.session.allows(.match))
                pipe.session.perform(.match)
                #expect(!pipe.host.writes.contains { $0.action == "match" })
                // Node's clock is frozen. The Mac must end the unresolved opening itself.
                pipe.session.tick()
                try #require(await launchUntil { pipe.session.phase == .stopped })
                #expect(pipe.session.notice == .launchUnresolved)
                #expect(try hasUnresolvedLaunch(home))
            }
        }
    }

    @Test @MainActor func uninjectedSessionRefusesLaunchPending() async throws {
        try await withLaunchHome(.focused) { home in
            try await withLaunchPipe(home, injected: false) { pipe in
                try #require(await launchUntil(.seconds(5)) { pipe.session.phase == .stopped })
                #expect(pipe.host.events.map { $0.state.rawValue }.contains("launchPending"))
                #expect(pipe.host.resultWrites.isEmpty)
                #expect(pipe.launch.calls == 0)
                #expect(try hasUnresolvedLaunch(home))
            }
        }
    }

    @Test @MainActor func legacyHandoffNeverRequestsInjection() async throws {
        try await withLaunchHome(.legacy) { home in
            try await withLaunchPipe(home, injected: false) { pipe in
                _ = try await pipe.waitFor("comparing")
                #expect(pipe.launch.calls == 0 && pipe.host.resultWrites.isEmpty)
                try await pipe.match()
                #expect(pipe.launch.calls == 0 && pipe.host.resultWrites.isEmpty)
            }
        }
    }
}

enum LaunchFixture: String {
    case focused, home, lost, waiting, legacy, pregrant, stalled, fault, pregrantfault
    case nodeCutoff = "node-cutoff"
}

enum LaunchInterruption: CaseIterable {
    case stop, eof, uncertain, swiftCutoff, nodeCutoff
}

@MainActor
private final class LaunchClock {
    private(set) var now = ContinuousClock.now
    func advance(_ duration: Duration) { now += duration }
}

/// A continuation deliberately ignores cancellation so the test can return a stale result.
@MainActor
private final class LaunchProbe {
    private(set) var calls = 0
    private var pending: [Int: CheckedContinuation<LauncherReply, Never>] = [:]

    func open() async -> LauncherReply {
        calls += 1
        return await withCheckedContinuation { pending[calls] = $0 }
    }

    func reply(_ result: LauncherReply, to call: Int) throws {
        let saved = pending.removeValue(forKey: call)
        let continuation = try #require(saved)
        continuation.resume(returning: result)
    }

    func drain() {
        for reply in pending.values { reply.resume(returning: .uncertain) }
        pending.removeAll()
    }
}

private struct LaunchWrite: Decodable, Equatable {
    let action: String
    let revision: Int
}

/// Record both sides of the production adapter without replacing its byte framing or child.
private final class LaunchPipeRecorder: HostChannel, @unchecked Sendable {
    private let process: HostProcess
    private let lock = NSLock()
    private var sent: [Data] = []
    private var received: [HostOutput] = []
    private let stdoutEnd = AsyncStream<Bool>.makeStream(bufferingPolicy: .bufferingNewest(1))
    @MainActor var beforeHome: (() async -> Void)?
    var exitedCleanly: Bool { process.exitedCleanly }
    @MainActor var beforeGrant: ((Data) -> Void)?
    @MainActor var beforeEnded: (() -> Void)?

    init(_ configuration: HostConfiguration) { process = HostProcess(configuration) }

    func launch() throws -> AsyncStream<HostOutput> {
        let inner = try process.launch()
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        Task { @MainActor in
            for await output in inner {
                if case .line(let data) = output, (try? HostEvent(line: data))?.state == .launchPending {
                    beforeGrant?(data)
                    beforeGrant = nil
                }
                if case .line(let data) = output, (try? HostEvent(line: data))?.state == .ended {
                    beforeEnded?()
                    beforeEnded = nil
                }
                if case .line(let data) = output, (try? HostEvent(line: data))?.state == .pageEnded {
                    await beforeHome?()
                    beforeHome = nil
                }
                lock.withLock { received.append(output) }
                continuation.yield(output)
            }
            stdoutEnd.continuation.yield(output.last == .closed)
            stdoutEnd.continuation.finish()
            continuation.finish()
        }
        return stream
    }

    func send(_ line: Data) -> Bool {
        guard process.send(line) else { return false }
        lock.withLock { sent.append(line) }
        return true
    }

    func close() async { await process.close() }

    private var output: [HostOutput] { lock.withLock { received } }
    private var input: [Data] { lock.withLock { sent } }
    @MainActor func waitForEOF() async -> Bool {
        if output.last == .closed { return true }
        var end = stdoutEnd.stream.makeAsyncIterator()
        return await end.next() ?? false
    }
    var writes: [LaunchWrite] { input.compactMap { try? JSONDecoder().decode(LaunchWrite.self, from: $0) } }
    var resultWrites: [LaunchWrite] { writes.filter { $0.action == "launchAccepted" || $0.action == "launchNotSent" } }
    var events: [HostEvent] {
        output.compactMap {
            guard case .line(let line) = $0 else { return nil }
            return try? HostEvent(line: line)
        }
    }

    func expectWire() throws {
        for line in input {
            let fields = try #require(JSONSerialization.jsonObject(with: line) as? [String: Any])
            #expect(Set(fields.keys) == ["action", "revision"])
            _ = try JSONDecoder().decode(LaunchWrite.self, from: line)
        }
        for record in output where record != .closed {
            guard case .line(let line) = record else {
                Issue.record("Expected a bounded state record")
                continue
            }
            let event = try HostEvent(line: line)
            let fields = try #require(JSONSerialization.jsonObject(with: line) as? [String: Any])
            var expected: Set<String> = ["state", "revision"]
            if event.state == .comparing { expected.insert("comparison") }
            if event.state == .selected { expected.insert("tile") }
            #expect(Set(fields.keys) == expected)
        }
    }
}

@MainActor
private final class LaunchChildren {
    private(set) var latest: LaunchPipeRecorder?

    func open(_ configuration: HostConfiguration) -> LaunchPipeRecorder {
        let host = LaunchPipeRecorder(configuration)
        latest = host
        return host
    }
}

@MainActor
private struct LaunchRun {
    let session: OperatorSession
    let host: LaunchPipeRecorder
    let clock: LaunchClock
    let launch: LaunchProbe
    let children: LaunchChildren

    func restart(_ body: (LaunchRun) async throws -> Void) async throws {
        try #require(session.phase == .stopped)
        try await runLaunchChild(session, clock: clock, launch: launch, children: children, body)
    }

    func waitFor(_ state: String) async throws -> HostEvent {
        let (events, continuation) = AsyncStream<HostEvent>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let observation = session.$machine.combineLatest(session.$phase).sink { machine, phase in
            if let event = machine.event, event.state.rawValue == state {
                continuation.yield(event)
                continuation.finish()
            } else if phase == .stopped {
                continuation.finish()
            }
        }
        defer { observation.cancel() }
        var iterator = events.makeAsyncIterator()
        return try #require(await iterator.next(),
            "Expected \(state), last child states: \(host.events.map(\.state)), notice: \(String(describing: session.notice))")
    }

    func launchPending(call: Int) async throws -> HostEvent {
        let pending = try await waitFor("launchPending")
        try #require(await launchUntil { launch.calls >= call })
        #expect(launch.calls == call)
        return pending
    }

    /// Cross the actual pipe to test Node's gate independent of the Swift button gate.
    func refused(_ action: String, on event: HostEvent, revision: Int? = nil) async throws {
        let before = host.events.filter { $0 == event }.count
        let wire = Data("{\"action\":\"\(action)\",\"revision\":\(revision ?? event.revision)}\n".utf8)
        try #require(host.send(wire))
        try #require(await launchUntil { host.events.filter { $0 == event }.count > before })
        #expect(session.machine.event == event)
    }

    func acceptAndMatch(_ pending: HostEvent, call: Int = 1, expectsWaiting: Bool = false) async throws {
        let before = host.resultWrites
        try launch.reply(.accepted, to: call)
        _ = try await waitFor("comparing")
        #expect(host.resultWrites == before + [.init(action: "launchAccepted", revision: pending.revision)])
        let visible = host.events.filter { $0.revision > pending.revision }
        #expect(visible.first?.state == .waiting || visible.first?.state == .comparing)
        if expectsWaiting { #expect(visible.first?.state == .waiting) }
        #expect(!visible.contains { $0.state == .active })
        #expect(!session.allows(.match))
        try await match()
        #expect(launch.calls == call)
    }

    func match() async throws {
        clock.advance(.seconds(1))
        try #require(session.allows(.match))
        let before = host.writes.count
        session.perform(.match)
        session.perform(.match)
        _ = try await waitFor("active")
        #expect(host.writes.count == before + 1 && host.writes.last?.action == "match")
    }
}

@MainActor
private func launchUntil(_ limit: Duration = .seconds(5), _ condition: () -> Bool) async -> Bool {
    let end = ContinuousClock.now + limit
    while !condition() {
        guard !Task.isCancelled, ContinuousClock.now < end else { return false }
        try? await Task.sleep(for: .milliseconds(20))
    }
    return true
}

@MainActor
private func withLaunchHome(_ mode: LaunchFixture, _ body: (URL) async throws -> Void) async throws {
    let home = FileManager.default.temporaryDirectory
        .appendingPathComponent("hafatv-launch-pipe-\(mode.rawValue)-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: home) }
    try await body(home)
}

private func hasUnresolvedLaunch(_ home: URL) throws -> Bool {
    let data = try Data(contentsOf: home.appendingPathComponent("recovery.json"))
    let fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let record = try #require(fields["unresolved"])
    return !(record is NSNull)
}

@MainActor
private func withLaunchPipe(_ home: URL, injected: Bool = true, _ body: (LaunchRun) async throws -> Void) async throws {
    let fixture = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Fixtures/launch-pipe-e2e/operator.mjs").standardizedFileURL.path
    let configuration = try HostConfiguration(node: try #require(launchNode), script: fixture, from: [
        "LOCAL": "192.0.2.10", "TV": "192.0.2.20", "NAME": "launcher.example.test",
        "CERT": "/synthetic/cert.pem", "KEY": "/synthetic/key.pem", "HOME": home.path
    ])
    let children = LaunchChildren()
    let clock = LaunchClock()
    let probe = LaunchProbe()
    let session: OperatorSession
    if injected {
        session = OperatorSession(configuration: configuration, open: { children.open($0) }, now: { clock.now },
                                  launch: { await probe.open() })
    } else {
        session = OperatorSession(configuration: configuration, open: { children.open($0) }, now: { clock.now })
    }
    try await runLaunchChild(session, clock: clock, launch: probe, children: children, body)
}

@MainActor
private func runLaunchChild(_ session: OperatorSession, clock: LaunchClock, launch: LaunchProbe,
                            children: LaunchChildren, _ body: (LaunchRun) async throws -> Void) async throws {
    let previous = children.latest
    session.perform(.start)
    let host = try #require(children.latest)
    try #require(host !== previous)
    let run = LaunchRun(session: session, host: host, clock: clock, launch: launch, children: children)
    do {
        try await body(run)
    } catch {
        launch.drain()
        await session.stop()
        throw error
    }
    session.perform(.stop)
    launch.drain()
    await session.stop()
    try #require(await host.waitForEOF())
    try host.expectWire()
}
