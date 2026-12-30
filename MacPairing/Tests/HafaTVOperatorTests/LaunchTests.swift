import Foundation
import Testing
@testable import HafaTVOperator

private final class FakeHost: HostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var lines: [String] = []
    let exitedCleanly = true
    private var closes = 0
    var sent: [String] { lock.withLock { lines } }
    var closed: Int { lock.withLock { closes } }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        lock.withLock { self.continuation = continuation }
        return stream
    }
    func send(_ line: Data) -> Bool {
        lock.withLock { lines.append(String(decoding: line, as: UTF8.self)) }
        return true
    }
    func close() async {
        lock.withLock { closes += 1; continuation?.yield(.closed); continuation?.finish() }
    }
    func emit(_ text: String) { lock.withLock { _ = continuation?.yield(.line(Data(text.utf8))) } }
    func end() { lock.withLock { _ = continuation?.yield(.closed) } }
}

/// Synthetic launcher. Each call waits for the test to answer and ignores cancellation,
/// so Stop must bound its wait and prevent overlap.
@MainActor private final class FakeLauncher {
    private(set) var calls = 0
    private(set) var cancelled = false
    private var waiter: CheckedContinuation<LauncherReply, Never>?
    var waiting: Bool { waiter != nil }

    func launch() async -> LauncherReply {
        calls += 1
        let value = await withCheckedContinuation { waiter = $0 }
        cancelled = Task.isCancelled
        return value
    }
    func reply(_ reply: LauncherReply) {
        waiter?.resume(returning: reply)
        waiter = nil
    }
}

@MainActor private final class Box { var value: Instant; init(_ value: Instant) { self.value = value } }

private let configuration = HostConfiguration(node: URL(fileURLWithPath: "/synthetic/node"),
                                              script: URL(fileURLWithPath: "/synthetic/operator.mjs"),
                                              environment: [:])
private let reports = ["launchAccepted", "launchNotSent"]

@MainActor
private func settle(_ until: () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(2)
    while !until() {
        guard ContinuousClock.now < end else { throw CancellationError() }
        await Task.yield()
        try await Task.sleep(for: .milliseconds(5))
    }
}

/// Lets queued main-actor work run without expecting any particular change.
@MainActor
private func drain() async throws {
    for _ in 0..<10 {
        await Task.yield()
        try await Task.sleep(for: .milliseconds(5))
    }
}

@MainActor
private func make() -> (OperatorSession, FakeHost, FakeLauncher, Box) {
    let clock = Box(ContinuousClock.now)
    let host = FakeHost()
    let launcher = FakeLauncher()
    let session = OperatorSession(configuration: configuration, open: { _ in host },
                                  now: { clock.value }, launch: { await launcher.launch() })
    return (session, host, launcher, clock)
}

/// Start, then Node's launchPending at revision 1. The launcher is called and waiting.
@MainActor
private func pending(_ session: OperatorSession, _ host: FakeHost, _ launcher: FakeLauncher) async throws {
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    host.emit(#"{"revision":1,"state":"launchPending"}"#)
    try await settle { launcher.waiting }
    #expect(session.machine.state == .launchPending && launcher.calls == 1)
}

// MARK: Protocol and machine

@Test(.timeLimit(.minutes(2))) func launchReportsCarryOnlyActionAndRevision() throws {
    for report in LaunchReport.allCases {
        let line = report.line(revision: 7)
        #expect(String(decoding: line, as: UTF8.self) == "{\"action\":\"\(report.rawValue)\",\"revision\":7}\n")
        let object = try #require(try JSONSerialization.jsonObject(with: line) as? [String: Any])
        #expect(Set(object.keys) == ["action", "revision"])
    }
    // Private replies are never operator actions.
    #expect(OperatorAction.allCases.allSatisfy { !reports.contains($0.rawValue) })
    #expect(throws: ProtocolViolation.unexpectedField) {
        try HostEvent(line: Data(#"{"revision":1,"state":"launchPending","tile":"Jellyfin"}"#.utf8))
    }
}

@Test(.timeLimit(.minutes(2))) func unsupervisedMachineRefusesLaunchPending() throws {
    let origin = ContinuousClock.now
    var m = OperatorMachine()
    try m.receive(Data(#"{"revision":0,"state":"idle"}"#.utf8), at: origin)
    _ = m.command(.start, at: origin)
    #expect(throws: ProtocolViolation.unsolicited) {
        try m.receive(Data(#"{"revision":1,"state":"launchPending"}"#.utf8), at: origin)
    }
    let report = m.report(.launchAccepted, at: origin)
    #expect(report == nil)
}

@Test(.timeLimit(.minutes(2))) func supervisedMachineReportsOnceBeforeTheCutoff() throws {
    let origin = ContinuousClock.now
    func at(_ ms: Int) -> Instant { origin + .milliseconds(ms) }
    func line(_ text: String) -> Data { Data(text.utf8) }

    var fresh = OperatorMachine(supervised: true)
    #expect(throws: ProtocolViolation.unsolicited) { try fresh.receive(line(#"{"revision":0,"state":"launchPending"}"#), at: at(0)) }
    try fresh.receive(line(#"{"revision":0,"state":"idle"}"#), at: at(0))
    // Without a local Start, launchPending is unsolicited.
    #expect(throws: ProtocolViolation.unsolicited) { try fresh.receive(line(#"{"revision":1,"state":"launchPending"}"#), at: at(0)) }
    // A supervised page cannot skip the launch.
    var skip = fresh
    _ = skip.command(.start, at: at(0))
    #expect(throws: ProtocolViolation.unsolicited) { try skip.receive(line(#"{"revision":1,"state":"waiting"}"#), at: at(100)) }

    var m = fresh
    _ = m.command(.start, at: at(500), pressed: at(0))
    try m.receive(line(#"{"revision":1,"state":"launchPending"}"#), at: at(600))
    #expect(m.launch == .pending && m.unresolvedLaunch && m.remaining(at: at(600)) == .milliseconds(9400))
    for action in OperatorAction.allCases where action != .stop {
        #expect(!m.allows(action, at: at(600)), "\(action)")
    }
    var late = m
    let tooLate = late.report(.launchAccepted, at: at(10000))
    #expect(tooLate == nil && late.openingTimedOut(at: at(10000)))
    let first = m.report(.launchAccepted, at: at(9999))
    let again = m.report(.launchAccepted, at: at(9999))
    let other = m.report(.launchNotSent, at: at(9999))
    #expect(first.map { String(decoding: $0, as: UTF8.self) } == "{\"action\":\"launchAccepted\",\"revision\":1}\n")
    #expect(again == nil && other == nil)
    #expect(m.openingTimedOut(at: at(10000)))
    // A second launchPending for the same action is never answered again.
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(#"{"revision":2,"state":"launchPending"}"#), at: at(9999)) }
    try m.receive(line(#"{"revision":2,"state":"comparing","comparison":"a1b2c3d4e5f6"}"#), at: at(9999))
    #expect(m.launch == .accepted && m.unresolvedLaunch && m.openingTimedOut(at: at(10000)))
    // Losing a page cannot stand in for an explicit Match.
    #expect(throws: ProtocolViolation.unsolicited) {
        try m.receive(line(#"{"revision":3,"state":"pageEnded"}"#), at: at(9999))
    }
    let afterPage = m.report(.launchAccepted, at: at(9999))
    #expect(!m.allows(.match, at: at(9999)) && afterPage == nil)
}

@Test(.timeLimit(.minutes(2))) func notSentEndsQuietlyAndAllowsOnlyRelaunch() throws {
    let origin = ContinuousClock.now
    func line(_ text: String) -> Data { Data(text.utf8) }
    var m = OperatorMachine(supervised: true)
    try m.receive(line(#"{"revision":0,"state":"idle"}"#), at: origin)
    _ = m.command(.start, at: origin)
    try m.receive(line(#"{"revision":1,"state":"launchPending"}"#), at: origin)
    var silent = m
    #expect(throws: ProtocolViolation.unsolicited) { try silent.receive(line(#"{"revision":2,"state":"ended"}"#), at: origin) }
    var accepted = m
    _ = accepted.report(.launchAccepted, at: origin)
    #expect(throws: ProtocolViolation.unsolicited) { try accepted.receive(line(#"{"revision":2,"state":"ended"}"#), at: origin) }
    _ = m.report(.launchNotSent, at: origin)
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(#"{"revision":2,"state":"waiting"}"#), at: origin) }
    try m.receive(line(#"{"revision":2,"state":"ended"}"#), at: origin)
    #expect(m.launch == .notSent && !m.unresolvedLaunch)
    #expect(m.allows(.relaunch, at: origin) && !m.allows(.start, at: origin) && !m.allows(.match, at: origin))
    _ = m.command(.relaunch, at: origin)
    #expect(m.launch == nil)
}

// MARK: Session

@MainActor @Test(.timeLimit(.minutes(2))) func rehearsalWithoutInjectionTreatsLaunchPendingAsViolation() async throws {
    let host = FakeHost()
    let session = OperatorSession(configuration: configuration, open: { _ in host })
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    host.emit(#"{"revision":1,"state":"launchPending"}"#)
    try await settle { session.phase == .stopped }
    #expect(session.notice == .violation && host.closed == 1)
    #expect(!host.sent.contains { $0.contains("launch") })
}

@MainActor @Test(.timeLimit(.minutes(2))) func acceptedLaunchStillNeedsAnExplicitMatch() async throws {
    let (session, host, launcher, clock) = make()
    try await pending(session, host, launcher)
    let copy = Copy(session: session)
    #expect(copy.headline == "Simulating a launcher request" && copy.detail.contains("Stop is always available"))
    #expect(Countdown.kind(.launchPending) == .launch)
    #expect(!session.allows(.start) && !session.allows(.relaunch) && !session.allows(.match)
            && !session.allows(.acknowledge) && session.allows(.stop))
    session.perform(.relaunch)
    session.perform(.start)
    // An exact echo neither calls the launcher again nor writes anything.
    host.emit(#"{"revision":1,"state":"launchPending"}"#)
    try await drain()
    #expect(host.sent.count == 1 && launcher.calls == 1)

    launcher.reply(.accepted)
    try await settle { host.sent.count == 2 }
    #expect(host.sent.last == "{\"action\":\"launchAccepted\",\"revision\":1}\n")
    host.emit(#"{"revision":2,"state":"waiting"}"#)
    host.emit(#"{"revision":3,"state":"comparing","comparison":"abcdefabcdef"}"#)
    try await settle { session.machine.state == .comparing }
    try await drain()
    #expect(host.sent.count == 2 && !session.allows(.match))
    clock.value += .milliseconds(800)
    session.perform(.match)
    #expect(host.sent.last == "{\"action\":\"match\",\"revision\":3}\n")
    host.emit(#"{"revision":4,"state":"active"}"#)
    try await settle { session.machine.state == .active }
    #expect(!session.machine.unresolvedLaunch && launcher.calls == 1)
    await session.stop()
    #expect(session.notice == .stopped && host.closed == 1)
}

@MainActor @Test(.timeLimit(.minutes(2))) func provenNotSentShowsUnavailableAndOnlyRelaunchCallsAgain() async throws {
    let (session, host, launcher, _) = make()
    try await pending(session, host, launcher)
    launcher.reply(.notSent)
    try await settle { host.sent.count == 2 }
    #expect(host.sent.last == "{\"action\":\"launchNotSent\",\"revision\":1}\n")
    host.emit(#"{"revision":2,"state":"ended"}"#)
    try await settle { session.machine.state == .ended }
    let copy = Copy(session: session)
    #expect(copy.headline == "Launcher unavailable" && copy.detail.contains("nothing opened"))
    #expect(session.allows(.relaunch) && !session.allows(.start) && session.notice == nil)
    try await drain()
    #expect(launcher.calls == 1 && host.sent.count == 2)

    session.perform(.relaunch)
    #expect(host.sent.last == "{\"action\":\"relaunch\",\"revision\":2}\n")
    host.emit(#"{"revision":3,"state":"launchPending"}"#)
    try await settle { launcher.waiting }
    #expect(launcher.calls == 2)
    session.perform(.stop)
    launcher.reply(.notSent)
    await session.stop()
    #expect(session.notice == .launchUnresolved && host.sent.last == "{\"action\":\"stop\",\"revision\":3}\n")
    #expect(host.sent.filter { $0.contains("launchNotSent") }.count == 1)
}

@MainActor @Test(.timeLimit(.minutes(2))) func uncertainReplyStopsTheChildAndRecoveryNeedsTwoActions() async throws {
    let (session, host, launcher, _) = make()
    try await pending(session, host, launcher)
    launcher.reply(.uncertain)
    try await settle { session.phase == .stopped }
    #expect(session.notice == .launchUnresolved && host.closed == 1)
    #expect(host.sent == ["{\"action\":\"start\",\"revision\":0}\n", "{\"action\":\"stop\",\"revision\":1}\n"])

    // The next child surfaces the journal's warning. Acknowledging sends nothing else.
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"warning"}"#)
    try await settle { session.phase == .running }
    #expect(session.notice == .recoveredWarning && !session.allows(.start) && !session.allows(.relaunch))
    session.perform(.acknowledge)
    host.emit(#"{"revision":1,"state":"acknowledged"}"#)
    try await settle { session.machine.state == .acknowledged }
    try await drain()
    #expect(host.sent.count == 3 && launcher.calls == 1)
    session.perform(.start)
    host.emit(#"{"revision":2,"state":"launchPending"}"#)
    try await settle { launcher.waiting }
    #expect(host.sent.last == "{\"action\":\"start\",\"revision\":1}\n" && launcher.calls == 2)
    session.perform(.stop)
    launcher.reply(.accepted)
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2))) func stopInvalidatesSynchronouslyAndJoinsTheLauncher() async throws {
    let (session, host, launcher, _) = make()
    try await pending(session, host, launcher)
    let earliestTimeout = ContinuousClock.now + .seconds(1)
    session.perform(.stop)
    #expect(session.phase == .stopping && host.sent.last == "{\"action\":\"stop\",\"revision\":1}\n")
    #expect(!session.allows(.start) && !session.allows(.stop))
    try await settle { host.closed == 1 }
    // A busy main actor can resume here after the real one-second grace period.
    // An early close is still a failure. In either state Start must stay locked.
    let phase = session.phase
    if phase == .stopped {
        #expect(ContinuousClock.now >= earliestTimeout && session.notice == .launcherStuck)
    } else {
        #expect(phase == .stopping)
    }
    #expect(!session.allows(.start))
    session.perform(.start)
    #expect(session.phase == phase)
    launcher.reply(.accepted)
    await session.stop()
    try await settle { session.allows(.start) }
    #expect(session.phase == .stopped && session.notice == .launchUnresolved)
    #expect(!host.sent.contains { reports.contains(where: $0.contains) } && launcher.calls == 1)
}

@MainActor @Test(.timeLimit(.minutes(2))) func eofBeforeTheReplyKeepsTheWarningAndDropsTheResult() async throws {
    let (session, host, launcher, _) = make()
    try await pending(session, host, launcher)
    host.end()
    try await settle { session.phase == .stopping }
    launcher.reply(.notSent)
    try await settle { session.phase == .stopped }
    #expect(session.notice == .launchUnresolved && host.closed == 1)
    #expect(!host.sent.contains { reports.contains(where: $0.contains) })
}

@MainActor @Test(.timeLimit(.minutes(2))) func cutoffWinsAgainstAReplyArrivingAtTheDeadline() async throws {
    // Reply first, at exactly ten seconds from the press, before any tick.
    let (session, host, launcher, clock) = make()
    try await pending(session, host, launcher)
    clock.value += .seconds(10)
    launcher.reply(.accepted)
    try await settle { session.phase == .stopped }
    #expect(session.notice == .launchUnresolved && !host.sent.contains { reports.contains(where: $0.contains) })

    // Tick first, then the reply.
    let (other, otherHost, otherLauncher, otherClock) = make()
    try await pending(other, otherHost, otherLauncher)
    otherClock.value += .seconds(10)
    other.tick()
    #expect(other.phase == .stopping)
    otherLauncher.reply(.notSent)
    await other.stop()
    #expect(other.notice == .launchUnresolved && !otherHost.sent.contains { reports.contains(where: $0.contains) })
}

@MainActor @Test(.timeLimit(.minutes(2))) func replyJustBeforeCutoffIsSentButNodeMustStillAnswerInTime() async throws {
    let (session, host, launcher, clock) = make()
    try await pending(session, host, launcher)
    clock.value += .milliseconds(9999)
    session.tick()
    launcher.reply(.accepted)
    try await settle { host.sent.count == 2 }
    #expect(host.sent.last == "{\"action\":\"launchAccepted\",\"revision\":1}\n")
    clock.value += .milliseconds(1)
    session.tick()
    try await settle { session.phase == .stopped }
    #expect(session.notice == .launchUnresolved)
    // A late page after the cutoff cannot arrive on a stopped session.
    host.emit(#"{"revision":2,"state":"waiting"}"#)
    try await drain()
    #expect(session.machine.state == nil && host.sent.count == 3)
}

@MainActor @Test(.timeLimit(.minutes(2))) func nodeWarningBeforeTheReplyRejectsTheStaleCompletion() async throws {
    let (session, host, launcher, _) = make()
    try await pending(session, host, launcher)
    host.emit(#"{"revision":2,"state":"warning"}"#)
    try await settle { session.machine.state == .warning }
    session.perform(.acknowledge)
    host.emit(#"{"revision":3,"state":"acknowledged"}"#)
    try await settle { session.machine.state == .acknowledged }
    // Node gave up on the launch, but the launcher has not returned. Nothing may overlap it.
    #expect(!session.allows(.start) && !session.allows(.relaunch))
    launcher.reply(.accepted)
    try await drain()
    #expect(host.sent == ["{\"action\":\"start\",\"revision\":0}\n", "{\"action\":\"acknowledge\",\"revision\":2}\n"])
    #expect(session.phase == .running && session.allows(.relaunch) && launcher.calls == 1)
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2))) func offContractLaunchTransitionsStopTheHost() async throws {
    let cases: [(reply: LauncherReply?, lines: [String])] = [
        (nil, [#"{"revision":2,"state":"comparing","comparison":"abcdefabcdef"}"#]),
        (nil, [#"{"revision":2,"state":"ended"}"#]),
        (nil, [#"{"revision":2,"state":"launchPending"}"#]),
        (nil, [#"{"revision":2,"state":"active"}"#]),
        (.accepted, [#"{"revision":2,"state":"ended"}"#]),
        (.accepted, [#"{"revision":2,"state":"waiting"}"#, #"{"revision":3,"state":"ended"}"#]),
        (.notSent, [#"{"revision":2,"state":"waiting"}"#])
    ]
    for (reply, lines) in cases {
        let (session, host, launcher, _) = make()
        try await pending(session, host, launcher)
        if let reply {
            launcher.reply(reply)
            try await settle { host.sent.count == 2 }
        }
        for line in lines { host.emit(line) }
        try await settle { session.phase == .stopping || session.phase == .stopped }
        launcher.reply(.accepted)
        try await settle { session.phase == .stopped }
        #expect(session.notice == .launchUnresolved, "\(lines)")
        // Only the violation's stop line follows. No report and no second launcher call.
        #expect(host.sent.last?.hasPrefix("{\"action\":\"stop\"") == true, "\(lines)")
        #expect(launcher.calls == 1 && host.sent.count == (reply == nil ? 2 : 3), "\(lines)")
    }
}

@MainActor @Test(.timeLimit(.minutes(2))) func launchCopyIsFixed() {
    #expect(Countdown.text(remaining: .seconds(4), kind: .launch) == "4 s left to finish the simulated launch and match")
    #expect(Countdown.text(remaining: .zero, kind: .launch) == "Time is up. The host stops and keeps the warning.")
    #expect(Countdown.kind(.comparing) == .match && Countdown.kind(.confirmingJellyfin) == .confirmJellyfin)
}

@MainActor
@Test(.timeLimit(.minutes(2)), arguments: [LauncherReply.accepted, .notSent])
func pendingEchoAfterReportCannotInvokeLauncherAgain(_ reply: LauncherReply) async throws {
    let (session, host, launcher, _) = make()
    try await pending(session, host, launcher)
    launcher.reply(reply)
    try await settle { host.sent.count == 2 }
    session.handle(.line(Data(#"{"revision":1,"state":"launchPending"}"#.utf8)))
    try await drain()
    #expect(launcher.calls == 1)
    launcher.reply(.uncertain)
    await session.stop()
}

@MainActor
@Test(.timeLimit(.minutes(2)), arguments: [false, true])
func queuedLaunchRechecksStopAndDeadlineBeforeInvocation(stop: Bool) async throws {
    let (session, host, launcher, clock) = make()
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    session.handle(.line(Data(#"{"revision":1,"state":"launchPending"}"#.utf8)))
    // The launch task cannot run until this actor yields.
    if stop { session.perform(.stop) }
    else { clock.value += .seconds(10) }
    try await drain()
    #expect(launcher.calls == 0)
    launcher.reply(.uncertain)
    await session.stop()
    #expect(session.notice == (stop ? .stopped : .launcherUnavailable))
    #expect(host.sent.count == 2 && host.sent.last?.contains("stopBeforeLaunch") == true)
}

@MainActor @Test(.timeLimit(.minutes(2))) func timelyNonDispatchCanSettleAfterCutoff() async throws {
    let (session, host, launcher, clock) = make()
    try await pending(session, host, launcher)
    clock.value += .milliseconds(9999)
    launcher.reply(.notSent)
    try await settle { host.sent.count == 2 }
    clock.value += .milliseconds(1)
    session.tick()
    #expect(!session.allows(.relaunch) && !session.allows(.match))
    #expect(session.machine.remaining(at: clock.value) == nil)
    #expect(Copy(session: session).headline == "Saving the launch result")
    session.handle(.line(Data(#"{"revision":2,"state":"ended"}"#.utf8)))
    #expect(session.machine.launch == .notSent && session.allows(.relaunch))
    await session.stop()
    #expect(session.notice == .stopped)
}

@MainActor @Test(.timeLimit(.minutes(2)), arguments: ["warning", "failed"])
func invalidatedHostCancelsPendingLauncher(_ state: String) async throws {
    let (session, host, launcher, _) = make()
    try await pending(session, host, launcher)
    session.handle(.line(Data("{\"revision\":2,\"state\":\"\(state)\"}".utf8)))
    launcher.reply(.accepted)
    try await drain()
    #expect(launcher.cancelled)
    #expect(host.sent.count == 1)
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2))) func warningBeforeQueuedLaunchDoesNotLockRelaunch() async throws {
    let (session, host, launcher, _) = make()
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    // No actor yield between the grant, its cancellation and acknowledgment.
    session.handle(.line(Data(#"{"revision":1,"state":"launchPending"}"#.utf8)))
    session.handle(.line(Data(#"{"revision":2,"state":"warning"}"#.utf8)))
    session.perform(.acknowledge)
    session.handle(.line(Data(#"{"revision":3,"state":"acknowledged"}"#.utf8)))
    try await drain()
    #expect(launcher.calls == 0)
    #expect(session.allows(.relaunch))
    session.perform(.relaunch)
    #expect(host.sent.last == "{\"action\":\"relaunch\",\"revision\":3}\n")
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2)), arguments: [false, true])
func grantAtCutoffCannotLaunch(tickFirst: Bool) async throws {
    let (session, host, launcher, clock) = make()
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    clock.value += .seconds(10)
    if tickFirst { session.tick() }
    #expect(session.phase == .running && session.allows(.stop))
    #expect(!session.allows(.relaunch) && !session.allows(.match))
    session.handle(.line(Data(#"{"revision":1,"state":"launchPending"}"#.utf8)))
    try await drain()
    #expect(launcher.calls == 0)
    launcher.reply(.uncertain)
    await session.stop()
    #expect(session.notice == .launcherUnavailable)
    #expect(Copy(session: session).headline == "Launcher unavailable")
    #expect(session.allows(.start))
}

@MainActor @Test(.timeLimit(.minutes(2)), arguments: [false, true], [false, true])
func cleanupCutoffWinsOverLateTerminalLine(reported: Bool, tickFirst: Bool) async throws {
    let (session, host, launcher, clock) = make()
    if reported {
        try await pending(session, host, launcher)
        launcher.reply(.notSent)
        try await settle { host.sent.count == 2 }
    } else {
        session.perform(.start)
        host.emit(#"{"revision":0,"state":"idle"}"#)
        try await settle { host.sent.count == 1 }
    }
    clock.value += .milliseconds(12999)
    session.tick()
    #expect(session.phase == .running && !session.allows(.relaunch))
    clock.value += .milliseconds(1)
    if tickFirst { session.tick() }
    session.handle(.line(Data(#"{"revision":2,"state":"ended"}"#.utf8)))
    #expect(session.phase == .stopping)
    await session.stop()
    #expect(session.notice == .cleanupTimeout)
    #expect(launcher.calls == (reported ? 1 : 0))
}

@MainActor @Test(.timeLimit(.minutes(2)), arguments: [false, true], [false, true])
func acceptedOpeningExpiresLocally(comparing: Bool, tickFirst: Bool) async throws {
    let (session, host, launcher, clock) = make()
    try await pending(session, host, launcher)
    launcher.reply(.accepted)
    try await settle { host.sent.count == 2 }
    let waiting = #"{"revision":2,"state":"waiting"}"#
    let comparison = #"{"revision":2,"state":"comparing","comparison":"abcdefabcdef"}"#
    session.handle(.line(Data((comparing ? comparison : waiting).utf8)))
    clock.value += .milliseconds(9999)
    session.tick()
    #expect(session.phase == .running && session.allows(.match) == comparing)
    clock.value += .milliseconds(1)
    if tickFirst { session.tick() }
    else {
        clock.value += .seconds(4)
        session.handle(.line(Data(#"{"revision":3,"state":"comparing","comparison":"abcdefabcdef"}"#.utf8)))
    }
    #expect(session.phase == .stopping && !session.allows(.match))
    await session.stop()
    #expect(session.notice == .launchUnresolved && launcher.calls == 1)
    #expect(host.sent.last == "{\"action\":\"stop\",\"revision\":2}\n")
}

@MainActor @Test(.timeLimit(.minutes(1))) func stuckLauncherCannotHoldQuitOrOverlapAnotherStart() async throws {
    let (session, host, launcher, _) = make()
    try await pending(session, host, launcher)
    defer { launcher.reply(.uncertain) }
    let started = ContinuousClock.now
    session.perform(.stop)
    await session.stop()
    // The product waits one second for a non-cooperative launcher. Allow scheduler
    // delay while still requiring Quit to return with the callback held.
    #expect(ContinuousClock.now - started < .seconds(5))
    #expect(session.phase == .stopped)
    #expect(host.closed == 1 && session.notice == .launcherStuck)
    #expect(!session.allows(.start) && !session.allows(.relaunch))
    session.perform(.start)
    launcher.reply(.accepted)
    try await settle { session.allows(.start) }
    #expect(session.notice == .launchUnresolved && launcher.cancelled)
    #expect(launcher.calls == 1 && host.sent.count == 2)
}

@MainActor @Test(.timeLimit(.minutes(2))) func slowPreflightKeepsTheCleanUnsentResultAfterShutdown() async throws {
    let (session, host, launcher, clock) = make()
    try await pending(session, host, launcher)
    defer { launcher.reply(.notSent) }
    // The preflight is still awaiting storage. Revocation wins before dispatch.
    session.trackPreflight { true }
    clock.value += .seconds(10)
    session.tick()
    await session.stop()
    #expect(session.notice == .launcherStuck && !session.allows(.start))
    #expect(host.sent.last == "{\"action\":\"stopBeforeLaunch\",\"revision\":0}\n")
    #expect(!session.cleanupFailed && host.closed == 1)
    launcher.reply(.notSent)
    try await settle { session.allows(.start) }
    #expect(session.notice == .launcherUnavailable && launcher.cancelled)
    #expect(host.sent.count == 2)
    #expect(Countdown.text(remaining: .zero, kind: .launch, fixedPage: true).contains("may have been sent"))
}

@MainActor @Test(.timeLimit(.minutes(2))) func stalledMatchKeepsOriginalCleanupLimit() async throws {
    let (session, host, launcher, clock) = make()
    try await pending(session, host, launcher)
    launcher.reply(.accepted)
    try await settle { host.sent.count == 2 }
    session.handle(.line(Data(#"{"revision":2,"state":"comparing","comparison":"abcdefabcdef"}"#.utf8)))
    clock.value += .seconds(1)
    session.perform(.match)
    clock.value += .milliseconds(11999)
    session.tick()
    #expect(session.machine.savingMatch && !session.allows(.match))
    clock.value += .milliseconds(1)
    session.handle(.line(Data(#"{"revision":3,"state":"active"}"#.utf8)))
    #expect(session.phase == .stopping)
    await session.stop()
    #expect(session.notice == .launchUnresolved)
}

@Test(.timeLimit(.minutes(2))) func fixedComparisonHasOneIndependentWindow() throws {
    let start = ContinuousClock.now
    let ready = start + .milliseconds(9999)
    var m = OperatorMachine(supervised: true, separateMatch: true)
    try m.receive(Data(#"{"revision":0,"state":"idle"}"#.utf8), at: start)
    _ = m.command(.start, at: start)
    try m.receive(Data(#"{"revision":1,"state":"launchPending"}"#.utf8), at: start)
    _ = m.report(.launchAccepted, at: start)
    try m.receive(Data(#"{"revision":2,"state":"waiting"}"#.utf8), at: start)
    let comparison = Data(#"{"revision":3,"state":"comparing","comparison":"a1b2c3d4e5f6"}"#.utf8)
    #expect(m.openingTimedOut(at: start + .seconds(10)))
    #expect(throws: ProtocolViolation.unsolicited) {
        try m.receive(comparison, at: start + .seconds(10))
    }
    try m.receive(comparison, at: ready)
    #expect(!m.allows(.match, at: ready + .milliseconds(749)))
    try m.receive(comparison, at: ready + .seconds(20))
    #expect(throws: ProtocolViolation.unsolicited) {
        try m.receive(Data(#"{"revision":4,"state":"comparing","comparison":"abcdefabcdef"}"#.utf8),
                      at: ready + .seconds(21))
    }
    #expect(m.allows(.match, at: ready + .milliseconds(29999)))
    #expect(!m.allows(.match, at: ready + .seconds(30)))
    #expect(m.openingTimedOut(at: ready + .seconds(30)))
}

@Test(.timeLimit(.minutes(2))) @MainActor func countdownUsesTheCurrentWindow() {
    #expect(Countdown(remaining: .seconds(24), kind: .match, fixedPage: true).fractionRemaining == 0.8)
    #expect(Countdown(remaining: .seconds(5), kind: .launch, fixedPage: true).fractionRemaining == 0.5)
    #expect(Countdown(remaining: .seconds(5), kind: .match).fractionRemaining == 0.5)
    #expect(Countdown(remaining: .seconds(5), kind: .confirmJellyfin).fractionRemaining == 0.5)
}
