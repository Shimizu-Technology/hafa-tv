import Foundation
@testable import HafaTVOperator
import HafaTVPairing
import Testing
@testable import HafaTVOperatorPairing

let journeyNode = ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"]

// Documentation-range addresses and a synthetic PIN only.
private let journeyTV = DiscoveredTV(id: 0, address: "192.0.2.20", port: 7345)
let journeyPIN = "0000"

/// Opt in with HAFATV_E2E_NODE set to an absolute path to Node 22.13 or later.
/// The real PairingModel hands a verified endpoint to a real OperatorSession whose
/// HostProcess pipes reach supervisedHandoffTrial. One disposable HOME per test.
@Suite(.enabled(if: journeyNode != nil, "Set HAFATV_E2E_NODE to an absolute Node 22.13+ path"))
struct CombinedJourneyTests {
    @Test(.timeLimit(.minutes(1))) @MainActor
    func threeManualJellyfinCyclesFromOneVerifiedPairing() async throws {
        try await withJourney { journey in
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            #expect(journey.endpoints == [PairedEndpoint(address: journeyTV.address, port: journeyTV.port)])
            // Verification alone opens nothing.
            #expect(session.phase == .stopped && journey.children.all.isEmpty)

            try journey.start(session)
            let host = try #require(journey.children.latest)
            for cycle in 1...3 {
                if cycle > 1 {
                    try #require(session.allows(.relaunch))
                    session.perform(.relaunch)
                    session.perform(.relaunch)
                }
                try await journey.verifiedCycle(session, host: host, call: cycle)
            }
            let opens = host.writes.map(\.action).filter { $0 == "start" || $0 == "relaunch" }
            #expect(opens == ["start", "relaunch", "relaunch"])
            #expect(host.resultWrites.map(\.action) == Array(repeating: "launchAccepted", count: 3))
            #expect(host.events.filter { $0.state == .confirmedJellyfin }.count == 3)
            #expect(!host.events.contains { $0.state == .warning || $0.state == .pageEnded })

            await journey.model.stop()
            #expect(journey.model.step == .idle && journey.model.notice == .stopped)
            #expect(session.phase == .stopped && session.notice == .stopped)
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
            try host.expectWire(sameChildReplays: 2)
            #expect(try !journey.hasUnresolvedLaunch())

            // A fresh verified session after verified completions starts without a stale warning.
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let fresh = try #require(journey.model.rehearsal)
            #expect(fresh !== session)
            try journey.start(fresh)
            let next = try #require(journey.children.latest)
            #expect(next !== host)
            let pending = try await journey.launchPending(fresh, call: 4)
            #expect(next.events.map(\.state) == [.idle, .launchPending])
            // A definite non-dispatch needs no acknowledgment.
            try journey.probe.reply(.notSent, to: 4)
            _ = try await journey.waitFor(.ended, in: fresh)
            #expect(next.resultWrites == [.init(action: "launchNotSent", revision: pending.revision)])
            #expect(fresh.notice == nil && !fresh.allows(.acknowledge) && fresh.allows(.relaunch))
            #expect(try !journey.hasUnresolvedLaunch())
            await journey.model.stop()
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { next.closed })
            try next.expectWire()
            #expect(journey.probe.calls == 4)
        }
    }

    @Test(.timeLimit(.minutes(1))) @MainActor
    func stopInterruptsAnAcceptedAttemptAndRecoversOnAFreshVerifiedSession() async throws {
        try await withJourney { journey in
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            try journey.start(session)
            let host = try #require(journey.children.latest)
            let pending = try await journey.launchPending(session, call: 1)
            try journey.probe.reply(.accepted, to: 1)
            _ = try await journey.waitFor(.comparing, in: session)
            #expect(host.resultWrites == [.init(action: "launchAccepted", revision: pending.revision)])
            #expect(try journey.hasUnresolvedLaunch())

            // Operator Stop before Match. The possibly sent launch keeps its warning.
            await journey.model.stop()
            #expect(journey.model.step == .idle && journey.model.notice == .stopped)
            #expect(journey.model.rehearsal == nil && journey.model.pairedEndpoint == nil)
            #expect(session.phase == .stopped && session.notice == .launchUnresolved)
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
            #expect(host.writes.map(\.action) == ["start", "launchAccepted", "stop"])
            try host.expectWire()
            #expect(try journey.hasUnresolvedLaunch())

            try await journey.verify(expecting: ["search", "inspect", "resume"])
            try await journey.recover(from: journey.model.rehearsal, after: host, calls: 1)
        }
    }

    @Test(.timeLimit(.minutes(1))) @MainActor
    func forgetInterruptsAPendingGrantAndRecoversAfterFreshPairing() async throws {
        try await withJourney { journey in
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            try journey.start(session)
            let host = try #require(journey.children.latest)
            _ = try await journey.launchPending(session, call: 1)
            #expect(try journey.hasUnresolvedLaunch())

            // Forget needs a separate inline confirmation and preempts the unanswered launcher call.
            journey.model.forget(confirmed: true)
            #expect(journey.model.step == .verified && journey.model.rehearsal === session)
            journey.model.requestForget()
            journey.model.forget(confirmed: true)
            #expect(journey.model.step == .forgetting && journey.model.rehearsal == nil)
            try #require(await journeyUntil { journey.model.step == .idle })
            #expect(journey.model.notice == .forgotten && !journey.adapter.saved)
            #expect(journey.adapter.calls.suffix(1) == ["forget"])
            #expect(session.phase == .stopped && session.notice == .launchUnresolved)
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
            #expect(host.writes.map(\.action) == ["start", "stop"])
            #expect(host.resultWrites.isEmpty)
            try host.expectWire()
            #expect(try journey.hasUnresolvedLaunch())

            try await journey.pairAgain()
            try await journey.recover(from: journey.model.rehearsal, after: host, calls: 1)
        }
    }

    @Test(.timeLimit(.minutes(1)), arguments: [false, true]) @MainActor
    func interruptedJellyfinHandoffRequiresAcknowledgment(forget: Bool) async throws {
        try await withJourney { journey in
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            try journey.start(session)
            let host = try #require(journey.children.latest)
            _ = try await journey.pendingHandoff(session, host: host, call: 1)
            if forget {
                journey.model.requestForget()
                journey.model.forget(confirmed: true)
                try #require(await journeyUntil(JourneyRecorder.closeLimit) { journey.model.step == .idle })
                #expect(journey.model.notice == .forgotten && !journey.adapter.saved)
            } else {
                await journey.model.stop()
                #expect(journey.model.notice == .stopped && journey.adapter.saved)
            }
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
            session.perform(.confirmJellyfin)
            #expect(host.writes.map(\.action) == ["start", "launchAccepted", "match", "stop"])
            try host.expectWire()
            let warning = try #require(try journey.unresolved())
            #expect(warning["target"] == "Jellyfin" && warning["reason"] == "interrupted")
            if forget { try await journey.pairAgain() }
            else { try await journey.verify(expecting: ["search", "inspect", "resume"]) }
            try await journey.recover(from: journey.model.rehearsal, after: host, calls: 1, restartReplays: 1)
        }
    }
}

// MARK: Fixtures

typealias JourneyLaunch = @MainActor @Sendable () async -> LauncherReply

/// The journey's pairing seam. A rehearsal session calls `launcher` once per launchPending.
@MainActor
protocol JourneyPairing: PairingAdapter {
    var calls: [String] { get set }
    var saved: Bool { get }
    func launcher(probe: JourneyProbe, session: JourneySessionRef) -> JourneyLaunch
}

extension JourneyPairing {
    func launcher(probe: JourneyProbe, session: JourneySessionRef) -> JourneyLaunch { { await probe.open() } }
}

/// The session a launch callback was made for. Weak, so a retired session is not kept alive.
@MainActor
final class JourneySessionRef {
    weak var session: OperatorSession?
}

/// How the host reports one coordinator dispatch to the session. Only notSent proves nothing left the Mac.
func journeyReply(_ dispatch: LauncherDispatch) -> LauncherReply {
    switch dispatch {
    case .acceptedByTV: .accepted
    case .notSent: .notSent
    case .uncertain, .pairingRejected: .uncertain
    }
}

/// Discovery and pairing without a network. A saved pairing lives in memory only.
@MainActor
private final class JourneyAdapter: JourneyPairing {
    var calls: [String] = []
    private(set) var saved = true

    func search() async throws -> [DiscoveredTV] {
        calls.append("search")
        return [journeyTV]
    }

    func inspect(_ tv: DiscoveredTV) async throws -> InspectedTV {
        calls.append("inspect")
        return InspectedTV(tv: tv, model: "V655-G9")
    }

    func resume(_ tv: InspectedTV) async throws {
        calls.append("resume")
        guard saved else { throw PairingFailure.missingPairing }
    }

    func pair(_ tv: InspectedTV, confirmed: Bool, pin: @escaping @Sendable () async throws -> PIN) async throws {
        #expect(confirmed)
        calls.append("pair")
        #expect(try await pin().digits == journeyPIN)
        saved = true
    }

    func stop() async { calls.append("stop") }

    func forget(_ tv: InspectedTV) async throws {
        calls.append("forget")
        saved = false
    }
}

@MainActor
final class JourneyClock {
    private(set) var now = ContinuousClock.now
    func advance(_ duration: Duration) { now += duration }
}

/// A nil cancellation reply holds the call until the test answers it after teardown.
@MainActor
final class JourneyProbe {
    private(set) var calls = 0
    var cancellationReply: LauncherDispatch? = .uncertain
    private var drained = false
    private var pending: [Int: CheckedContinuation<LauncherDispatch, Never>] = [:]

    func open() async -> LauncherReply { journeyReply(await dispatch()) }

    /// The TV side of one launch. The coordinator journey reaches it through a fake channel.
    func dispatch() async -> LauncherDispatch {
        guard !drained else { return .uncertain }
        calls += 1
        let call = calls
        let reply = cancellationReply
        return await withTaskCancellationHandler {
            await withCheckedContinuation { pending[call] = $0 }
        } onCancel: {
            guard let reply else { return }
            Task { @MainActor in self.pending.removeValue(forKey: call)?.resume(returning: reply) }
        }
    }

    func reply(_ result: LauncherReply, to call: Int) throws {
        let dispatch: LauncherDispatch = switch result {
        case .accepted: .acceptedByTV
        case .notSent: .notSent(.unavailable)
        case .uncertain: .uncertain
        }
        try answer(dispatch, to: call)
    }

    func answer(_ result: LauncherDispatch, to call: Int) throws {
        let saved = pending.removeValue(forKey: call)
        try #require(saved).resume(returning: result)
    }

    func drain() {
        drained = true
        for reply in pending.values { reply.resume(returning: .uncertain) }
        pending.removeAll()
    }
}

struct JourneyWrite: Decodable, Equatable {
    let action: String
    let revision: Int
}

/// Records both sides of the production HostProcess without replacing its framing or child.
final class JourneyRecorder: HostChannel, @unchecked Sendable {
    private let receipt: URL?
    private let process: HostProcess
    private let lock = NSLock()
    private var sent: [Data] = []
    private var received: [HostOutput] = []

    init(_ configuration: HostConfiguration) {
        receipt = configuration.environment["HOME"].map { URL(fileURLWithPath: $0).appendingPathComponent("clean-exit") }
        process = HostProcess(configuration)
    }

    func launch() throws -> AsyncStream<HostOutput> {
        let inner = try process.launch()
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
        guard process.send(line) else { return false }
        lock.withLock { sent.append(line) }
        return true
    }

    var exitedCleanly: Bool { process.exitedCleanly }
    func close() async { await process.close() }

    private var output: [HostOutput] { lock.withLock { received } }
    private var input: [Data] { lock.withLock { sent } }
    static let closeLimit = HostProcess.grace * 3 + .seconds(1)
    var closed: Bool { output.last == .closed }
    var writes: [JourneyWrite] { input.compactMap { try? JSONDecoder().decode(JourneyWrite.self, from: $0) } }
    var resultWrites: [JourneyWrite] { writes.filter { $0.action == "launchAccepted" || $0.action == "launchNotSent" } }
    var events: [HostEvent] {
        output.compactMap {
            guard case .line(let line) = $0 else { return nil }
            return try? HostEvent(line: line)
        }
    }

    /// Fixed keys both ways. Nothing from the pairing, endpoint or viewer crosses the pipe.
    func expectWire(sameChildReplays: Int = 0, restartReplays: Int = 0) throws {
        let receipt = try #require(self.receipt)
        let data = try #require(try? Data(contentsOf: receipt), "Child did not confirm a clean exit after closing the frontend and journal")
        try FileManager.default.removeItem(at: receipt)
        let counts = try JSONDecoder().decode([String: Int].self, from: data)
        #expect(counts == ["sameChildReplays": sameChildReplays, "restartReplays": restartReplays])
        #expect(events.last?.state == .ended)

        for line in input {
            let fields = try #require(JSONSerialization.jsonObject(with: line) as? [String: Any])
            #expect(Set(fields.keys) == ["action", "revision"])
            let write = try JSONDecoder().decode(JourneyWrite.self, from: line)
            #expect(OperatorAction(rawValue: write.action) != nil || LaunchReport(rawValue: write.action) != nil)
            #expect(write.revision >= 0)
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
            #expect(Set(fields.keys) == expected)
        }
    }
}

@MainActor
final class JourneyChildren {
    private(set) var all: [JourneyRecorder] = []
    var latest: JourneyRecorder? { all.last }

    func open(_ configuration: HostConfiguration) -> JourneyRecorder {
        let host = JourneyRecorder(configuration)
        all.append(host)
        return host
    }
}

@MainActor
final class Journey {
    let home: URL
    let adapter: any JourneyPairing
    let clock = JourneyClock()
    let probe: JourneyProbe
    let children = JourneyChildren()
    private(set) var endpoints: [PairedEndpoint] = []
    private(set) var model: PairingModel!

    init(home: URL, node: String, fixture: String = "combined-journey",
         adapter: @MainActor (JourneyProbe) throws -> any JourneyPairing) throws {
        self.home = home
        let probe = JourneyProbe()
        self.probe = probe
        self.adapter = try adapter(probe)
        let script = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Fixtures/\(fixture)/operator.mjs").standardizedFileURL.path
        model = PairingModel(adapter: self.adapter, locallyAuthorized: true) { [unowned self] endpoint in
            endpoints.append(endpoint)
            // The verified endpoint selects the TV. Every other value is synthetic.
            guard let configuration = try? HostConfiguration(node: node, script: script, from: [
                "LOCAL": "192.0.2.10", "TV": endpoint.address, "NAME": "launcher.example.test",
                "CERT": "/synthetic/cert.pem", "KEY": "/synthetic/key.pem", "HOME": home.path
            ]) else { return nil }
            let children = children, clock = clock, owner = JourneySessionRef()
            let session = OperatorSession(configuration: configuration, open: { children.open($0) },
                                          now: { clock.now }, launch: self.adapter.launcher(probe: probe, session: owner))
            owner.session = session
            return session
        }
    }

    // MARK: Pairing

    /// Explicit operator search, selection, inspection and confirmation of one synthetic TV.
    func confirmDevice() async throws {
        model.search()
        try #require(await journeyUntil { model.step == .choosing })
        #expect(model.rehearsal == nil && !model.canInspect)
        model.inspect()
        #expect(model.step == .choosing)
        model.select(journeyTV.id)
        model.inspect()
        try #require(await journeyUntil { model.step == .confirming })
        #expect(model.rehearsal == nil)
    }

    func verify(expecting calls: [String]) async throws {
        adapter.calls = []
        try await confirmDevice()
        model.confirm()
        try #require(await journeyUntil { model.step == .verified })
        #expect(adapter.calls == calls)
        try #require(model.rehearsal != nil)
    }

    func pairAgain() async throws {
        // The forgotten pairing is never reused. A fresh PIN pairing is required.
        adapter.calls = []
        try await confirmDevice()
        model.confirm()
        try #require(await journeyUntil { model.step == .notPaired })
        #expect(model.rehearsal == nil)
        model.pair()
        try #require(await journeyUntil { model.step == .enteringPIN })
        model.submitPIN(journeyPIN)
        try #require(await journeyUntil { model.step == .verified })
        #expect(adapter.calls == ["search", "inspect", "resume", "pair"])
        #expect(endpoints.count == 2)
    }

    // MARK: Operator session

    func start(_ session: OperatorSession) throws {
        try #require(session.allows(.start))
        session.perform(.start)
        try #require(session.phase == .launching)
    }

    func waitFor(_ state: HostState, in session: OperatorSession) async throws -> HostEvent {
        try #require(await journeyUntil { session.machine.state == state })
        return try #require(session.machine.event)
    }

    func launchPending(_ session: OperatorSession, call: Int) async throws -> HostEvent {
        let pending = try await waitFor(.launchPending, in: session)
        try #require(await journeyUntil { probe.calls >= call })
        #expect(probe.calls == call)
        for action in [OperatorAction.start, .relaunch, .match, .confirmJellyfin, .acknowledge] {
            #expect(!session.allows(action))
        }
        return pending
    }

    /// One launch grant, explicit Match and signed Jellyfin choice with the fixed handoff.
    func pendingHandoff(_ session: OperatorSession, host: JourneyRecorder, call: Int) async throws -> HostEvent {
        let pending = try await launchPending(session, call: call)
        let accepted = host.resultWrites.count
        try probe.reply(.accepted, to: call)
        _ = try await waitFor(.comparing, in: session)
        #expect(host.resultWrites.count == accepted + 1)
        #expect(host.resultWrites.last == .init(action: "launchAccepted", revision: pending.revision))
        #expect(try hasUnresolvedLaunch())

        // Match stays disarmed until the operator has had time to compare.
        #expect(!session.allows(.match))
        clock.advance(.seconds(1))
        try #require(session.allows(.match))
        let matches = host.writes.count
        session.perform(.match)
        session.perform(.match)
        #expect(host.writes.count == matches + 1 && host.writes.last?.action == "match")

        // The fixture's viewer presses OK on Jellyfin once the page is active.
        let confirming = try await waitFor(.confirmingJellyfin, in: session)
        // The released handoff is possibly sent until the operator confirms it.
        let record = try #require(try unresolved())
        #expect(record["target"] == "Jellyfin" && record["reason"] == "pending")
        return confirming
    }

    func verifiedCycle(_ session: OperatorSession, host: JourneyRecorder, call: Int) async throws {
        let confirming = try await pendingHandoff(session, host: host, call: call)
        let before = host.writes.count
        try await Task.sleep(for: .milliseconds(400))
        try #require(session.machine.event == confirming)
        #expect(host.writes.count == before)
        #expect(!session.allows(.confirmJellyfin) && !session.allows(.relaunch))
        clock.advance(.seconds(1))
        try #require(session.allows(.confirmJellyfin))
        session.perform(.confirmJellyfin)
        session.perform(.confirmJellyfin)
        try #require(host.writes.count == before + 1)
        #expect(host.writes.last == .init(action: "confirmJellyfin", revision: confirming.revision))
        _ = try await waitFor(.confirmedJellyfin, in: session)
        #expect(session.notice == nil && !session.allows(.confirmJellyfin))

        // Nothing relaunches until the operator asks for it.
        try await Task.sleep(for: .milliseconds(400))
        #expect(session.machine.state == .confirmedJellyfin)
        #expect(host.writes.count == before + 1 && probe.calls == call)
        #expect(try !hasUnresolvedLaunch())
    }

    /// The recovered warning blocks every opening. Acknowledge alone sends nothing.
    /// Only a separate Start after acknowledgment receives a launch grant.
    func recover(from session: OperatorSession?, after previous: JourneyRecorder, calls: Int,
                 restartReplays: Int = 0) async throws {
        let session = try #require(session)
        try start(session)
        let host = try #require(children.latest)
        #expect(host !== previous)
        let warning = try await waitFor(.warning, in: session)
        #expect(session.notice == .recoveredWarning)
        #expect(host.writes.isEmpty)
        for action in [OperatorAction.start, .relaunch, .match, .confirmJellyfin] {
            #expect(!session.allows(action))
            session.perform(action)
        }
        #expect(host.writes.isEmpty)
        // Cross the real pipe past the Swift gate. Node refuses with an exact echo.
        let echoes = host.events.filter { $0 == warning }.count
        try #require(host.send(OperatorAction.start.line(revision: warning.revision)))
        try #require(await journeyUntil { host.events.filter { $0 == warning }.count > echoes })
        #expect(session.machine.event == warning && probe.calls == calls)

        try #require(session.allows(.acknowledge))
        session.perform(.acknowledge)
        session.perform(.acknowledge)
        let acknowledged = try await waitFor(.acknowledged, in: session)
        try await Task.sleep(for: .milliseconds(400))
        #expect(session.machine.event == acknowledged)
        #expect(host.writes.map(\.action) == ["start", "acknowledge"])
        #expect(probe.calls == calls && host.resultWrites.isEmpty)
        #expect(!host.events.contains { $0.state == .launchPending })
        #expect(try !hasUnresolvedLaunch())

        try #require(session.allows(.start))
        session.perform(.start)
        try await verifiedCycle(session, host: host, call: calls + 1)
        #expect(host.writes.map(\.action) ==
            ["start", "acknowledge", "start", "launchAccepted", "match", "confirmJellyfin"])

        await model.stop()
        #expect(session.phase == .stopped && session.notice == .stopped)
        try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
        try host.expectWire(restartReplays: restartReplays)
        #expect(try !hasUnresolvedLaunch())
    }

    func hasUnresolvedLaunch() throws -> Bool { try unresolved() != nil }

    func unresolved() throws -> [String: String]? {
        let data = try Data(contentsOf: home.appendingPathComponent("recovery.json"))
        let fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let record = try #require(fields["unresolved"])
        if record is NSNull { return nil }
        return try #require(record as? [String: String])
    }
}

@MainActor
func journeyUntil(_ limit: Duration = .seconds(5), _ condition: () -> Bool) async -> Bool {
    let end = ContinuousClock.now + limit
    while !condition() {
        guard !Task.isCancelled, ContinuousClock.now < end else { return false }
        try? await Task.sleep(for: .milliseconds(20))
    }
    return true
}

@MainActor
func withJourney(fixture: String = "combined-journey",
                 adapter: @MainActor (JourneyProbe) throws -> any JourneyPairing = { _ in JourneyAdapter() },
                 _ body: (Journey) async throws -> Void) async throws {
    let home = FileManager.default.temporaryDirectory
        .appendingPathComponent("hafatv-combined-journey-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: home) }
    let journey = try Journey(home: home, node: try #require(journeyNode), fixture: fixture, adapter: adapter)
    do {
        try await body(journey)
    } catch {
        journey.probe.drain()
        await journey.model.stop()
        throw error
    }
    journey.probe.drain()
    await journey.model.stop()
    for child in journey.children.all {
        #expect(await journeyUntil(JourneyRecorder.closeLimit) { child.closed })
    }
}
