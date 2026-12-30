import Foundation
import Testing
@testable import HafaTVOperator

private final class FakeHost: HostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var lines: [String] = []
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

// Never launched: the session only hands it to the fake factory.
private let configuration = HostConfiguration(node: URL(fileURLWithPath: "/synthetic/node"),
                                              script: URL(fileURLWithPath: "/synthetic/operator.mjs"),
                                              environment: [:])

@MainActor
private func settle(_ until: () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(2)
    while !until() {
        guard ContinuousClock.now < end else { throw CancellationError() }
        await Task.yield()
        try await Task.sleep(for: .milliseconds(5))
    }
}

@MainActor
private func make() -> (OperatorSession, FakeHost, () -> Int) {
    let host = FakeHost()
    var opened = 0
    let session = OperatorSession(configuration: configuration, open: { _ in opened += 1; return host })
    return (session, host, { opened })
}

@MainActor
private func makeControlled() -> (OperatorSession, FakeHost, Box) {
    let clock = Box(ContinuousClock.now)
    let host = FakeHost()
    let session = OperatorSession(configuration: configuration, open: { _ in host }, now: { clock.value })
    return (session, host, clock)
}

@MainActor
private func advanceToActive(_ session: OperatorSession, _ host: FakeHost, _ clock: Box) async throws {
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    host.emit(#"{"revision":1,"state":"waiting"}"#)
    host.emit(#"{"revision":2,"state":"comparing","comparison":"abcdefabcdef"}"#)
    try await settle { session.machine.state == .comparing }
    clock.value += .milliseconds(800)
    session.perform(.match)
    try await settle { host.sent.count == 2 }
    host.emit(#"{"revision":3,"state":"active"}"#)
    try await settle { session.machine.state == .active }
}

@MainActor @Test(.timeLimit(.minutes(2))) func unconfiguredBuildCannotStart() {
    let session = OperatorSession(configuration: nil, open: { _ in FakeHost() })
    #expect(session.notice == .notConfigured && !session.allows(.start))
    session.perform(.start)
    #expect(session.phase == .stopped)
}

@MainActor @Test(.timeLimit(.minutes(2))) func startLaunchesThenSendsOneStart() async throws {
    let (session, host, opened) = make()
    #expect(!session.allows(.match) && !session.allows(.confirmJellyfin)
            && !session.allows(.relaunch) && !session.allows(.stop))
    session.perform(.start)
    #expect(session.phase == .launching && opened() == 1)
    session.perform(.start)
    #expect(opened() == 1)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    #expect(host.sent == ["{\"action\":\"start\",\"revision\":0}\n"])
    #expect(session.phase == .running && !session.allows(.start))
    host.emit(#"{"revision":1,"state":"waiting"}"#)
    host.emit(#"{"revision":2,"state":"comparing","comparison":"abcdefabcdef"}"#)
    try await settle { session.machine.state == .comparing }
    session.perform(.match)
    #expect(host.sent.count == 1)
    try await Task.sleep(for: .milliseconds(800))
    session.perform(.match)
    session.perform(.match)
    #expect(host.sent.last == "{\"action\":\"match\",\"revision\":2}\n" && host.sent.count == 2)
    await session.stop()
    #expect(host.sent.last == "{\"action\":\"stop\",\"revision\":2}\n")
    #expect(host.closed == 1 && session.phase == .stopped && session.notice == .stopped)
    #expect(session.machine.state == nil && !session.allows(.stop))
}

@MainActor @Test(.timeLimit(.minutes(2))) func recoveredWarningIsNeverStartedPast() async throws {
    let (session, host, _) = make()
    session.perform(.start)
    host.emit(#"{"revision":9,"state":"warning"}"#)
    try await settle { session.phase == .running }
    #expect(host.sent.isEmpty && session.notice == .recoveredWarning)
    #expect(!session.allows(.start) && !session.allows(.relaunch)
            && !session.allows(.confirmJellyfin) && session.allows(.acknowledge))
    session.perform(.acknowledge)
    host.emit(#"{"revision":10,"state":"acknowledged"}"#)
    try await settle { session.machine.state == .acknowledged }
    #expect(host.sent == ["{\"action\":\"acknowledge\",\"revision\":9}\n"])
    session.perform(.start)
    #expect(host.sent.last == "{\"action\":\"start\",\"revision\":10}\n")
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2))) func violationsAndEOFStopTheHost() async throws {
    for bad in [#"{"revision":0,"state":"idle","text":"x"}"#, #"{"revision":0,"state":"waiting"}"#,
                #"{"revision":0,"state":"confirmingJellyfin"}"#, #"{"revision":0,"state":"confirmedJellyfin"}"#] {
        let (session, host, _) = make()
        session.perform(.start)
        host.emit(bad)
        try await settle { session.phase == .stopped }
        #expect(session.notice == .violation && host.closed == 1 && host.sent.isEmpty)
    }
    let (session, host, _) = make()
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    host.emit(#"{"revision":0,"state":"ended"}"#)
    try await settle { session.phase == .stopped }
    #expect(session.notice == .violation)

    let (other, second, opened) = make()
    other.perform(.start)
    second.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { other.phase == .running }
    second.end()
    try await settle { other.phase == .stopped }
    #expect(other.notice == .hostExited && second.closed == 1)
    other.perform(.start)
    #expect(opened() == 2 && other.phase == .launching)
    await other.stop()
}

@MainActor @Test(.timeLimit(.minutes(2))) func missingIdleTimesOut() async throws {
    let (session, host, clock) = makeControlled()
    session.perform(.start)
    clock.value += .seconds(5)
    session.tick()
    try await settle { session.phase == .stopped }
    #expect(session.notice == .unavailable && host.sent.isEmpty)
}

@MainActor @Test(.timeLimit(.minutes(2))) func pendingOpenStopsAtDeadlineWithoutRetry() async throws {
    let (session, host, clock) = makeControlled()
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    clock.value += .seconds(3)
    session.tick()
    #expect(session.notice == nil && !session.allows(.start))
    clock.value += .seconds(7)
    session.tick()
    #expect(session.phase == .stopping && !session.allows(.start))
    try await settle { session.phase == .stopped }
    #expect(session.notice == .refused && host.closed == 1)
    #expect(host.sent.count == 2 && host.sent.last?.contains("stop") == true)
    await session.stop()
}

@MainActor private final class Box { var value: Instant; init(_ value: Instant) { self.value = value } }

@MainActor @Test(.timeLimit(.minutes(2))) func quitJoinsTheStopAlreadyRequested() async throws {
    let (session, host, _) = make()
    session.perform(.start)
    host.emit(#"{"revision":1,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    session.perform(.stop)
    #expect(session.phase == .stopping)
    #expect(!session.allows(.match) && !session.allows(.confirmJellyfin) && !session.allows(.start))
    await session.stop()
    #expect(session.phase == .stopped && host.closed == 1)
}

@MainActor @Test(.timeLimit(.minutes(2))) func synchronousChildSetupCountsAgainstMatchDeadline() async throws {
    let start = ContinuousClock.now
    let clock = Box(start)
    let host = FakeHost()
    let session = OperatorSession(configuration: configuration, open: { _ in
        clock.value += .seconds(2)
        return host
    }, now: { clock.value })
    session.perform(.start)
    host.emit(#"{"revision":1,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    host.emit(#"{"revision":2,"state":"comparing","comparison":"abcdefabcdef"}"#)
    try await settle { session.machine.state == .comparing }
    clock.value = start + .seconds(9)
    #expect(session.allows(.match))
    clock.value = start + .seconds(10)
    #expect(!session.allows(.match))
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2))) func delayedReplyAtCutoffCannotBeatNextTick() async throws {
    let (session, host, clock) = makeControlled()
    session.perform(.start)
    host.emit(#"{"revision":1,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    clock.value += .seconds(10)
    session.handle(.line(Data(#"{"revision":2,"state":"waiting"}"#.utf8)))
    #expect(session.phase == .stopping)
    await session.stop()
    #expect(host.closed == 1 && session.notice == .refused)
}

@MainActor @Test(.timeLimit(.minutes(2))) func jellyfinConfirmBlocksDoublePressAndAllowsRelaunch() async throws {
    let (session, host, clock) = makeControlled()
    try await advanceToActive(session, host, clock)

    host.emit(#"{"revision":4,"state":"confirmingJellyfin"}"#)
    try await settle { session.machine.state == .confirmingJellyfin }
    #expect(!session.allows(.confirmJellyfin) && !session.allows(.relaunch) && session.allows(.stop))
    // Before arming, perform writes nothing.
    session.perform(.confirmJellyfin)
    #expect(host.sent.count == 2)

    clock.value += .milliseconds(750)
    #expect(session.allows(.confirmJellyfin))
    // Double press sends exactly one action bound to revision 4.
    session.perform(.confirmJellyfin)
    session.perform(.confirmJellyfin)
    #expect(host.sent.count == 3)
    #expect(host.sent.last == "{\"action\":\"confirmJellyfin\",\"revision\":4}\n")
    #expect(!session.allows(.confirmJellyfin) && !session.allows(.relaunch) && session.allows(.stop))

    host.emit(#"{"revision":5,"state":"confirmedJellyfin"}"#)
    try await settle { session.machine.state == .confirmedJellyfin }
    #expect(!session.allows(.confirmJellyfin) && session.allows(.relaunch) && session.allows(.stop))

    // Relaunch is allowed immediately after confirmedJellyfin.
    session.perform(.relaunch)
    #expect(host.sent.last == "{\"action\":\"relaunch\",\"revision\":5}\n")
    host.emit(#"{"revision":6,"state":"waiting"}"#)
    try await settle { session.machine.state == .waiting }
    await session.stop()
    #expect(host.sent.last == "{\"action\":\"stop\",\"revision\":6}\n")
}

@MainActor @Test(.timeLimit(.minutes(2))) func jellyfinExpiryTransitionsToWarningWithoutKillingHost() async throws {
    let (session, host, clock) = makeControlled()
    try await advanceToActive(session, host, clock)

    host.emit(#"{"revision":4,"state":"confirmingJellyfin"}"#)
    try await settle { session.machine.state == .confirmingJellyfin }
    clock.value += .seconds(10)
    session.tick()
    // Node owns the authoritative 10s deadline: local expiry closes Confirm without stopping the host.
    #expect(session.phase == .running && !session.allows(.confirmJellyfin) && session.allows(.stop))
    session.perform(.confirmJellyfin)
    #expect(host.sent.count == 2)

    host.emit(#"{"revision":5,"state":"warning"}"#)
    try await settle { session.machine.state == .warning }
    #expect(session.allows(.acknowledge) && !session.allows(.relaunch) && !session.allows(.confirmJellyfin))
    session.perform(.acknowledge)
    host.emit(#"{"revision":6,"state":"acknowledged"}"#)
    try await settle { session.machine.state == .acknowledged }
    #expect(session.allows(.relaunch) && !session.allows(.start))
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2))) func unsolicitedConfirmedJellyfinStopsHostWithViolation() async throws {
    let (session, host, clock) = makeControlled()
    try await advanceToActive(session, host, clock)

    host.emit(#"{"revision":4,"state":"confirmingJellyfin"}"#)
    try await settle { session.machine.state == .confirmingJellyfin }
    // Host tries to auto-confirm without explicit local confirmation.
    host.emit(#"{"revision":5,"state":"confirmedJellyfin"}"#)
    try await settle { session.phase == .stopped }
    #expect(session.notice == .violation && host.closed == 1)
    #expect(!host.sent.contains { $0.contains("confirmJellyfin") })
}

@MainActor @Test(.timeLimit(.minutes(2))) func unansweredConfirmJellyfinReportsRefusedWithoutImplicitRetry() async throws {
    let (session, host, clock) = makeControlled()
    try await advanceToActive(session, host, clock)

    host.emit(#"{"revision":4,"state":"confirmingJellyfin"}"#)
    try await settle { session.machine.state == .confirmingJellyfin }
    clock.value += .milliseconds(800)
    session.perform(.confirmJellyfin)
    #expect(host.sent.count == 3)

    clock.value += .seconds(3)
    session.tick()
    #expect(session.notice == .refused && session.phase == .running)
    // A journal clear may still be pending. A second click cannot resend it.
    #expect(!session.allows(.confirmJellyfin))
    session.perform(.confirmJellyfin)
    #expect(host.sent.count == 3)
    let waiting = Copy(session: session, page: .favorites).announcement
    host.emit(#"{"revision":5,"state":"warning"}"#)
    try await settle { session.machine.state == .warning }
    #expect(session.notice == nil)
    let warning = Copy(session: session, page: .favorites).announcement
    #expect(warning != waiting)
    #expect(warning.contains("Check the TV before acknowledging"))
    for page in [OperatorPage.simulated, .fixedPage, .jellyfin] {
        let copy = Copy(session: session, page: page)
        #expect(copy.announcement == copy.headline)
    }
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2))) func stopWorksDuringConfirmingAndConfirmedJellyfin() async throws {
    let (first, firstHost, firstClock) = makeControlled()
    try await advanceToActive(first, firstHost, firstClock)
    firstHost.emit(#"{"revision":4,"state":"confirmingJellyfin"}"#)
    try await settle { first.machine.state == .confirmingJellyfin }
    await first.stop()
    #expect(firstHost.sent.last == "{\"action\":\"stop\",\"revision\":4}\n")
    #expect(first.phase == .stopped && first.notice == .stopped)

    let (second, secondHost, secondClock) = makeControlled()
    try await advanceToActive(second, secondHost, secondClock)
    secondHost.emit(#"{"revision":4,"state":"confirmingJellyfin"}"#)
    try await settle { second.machine.state == .confirmingJellyfin }
    secondClock.value += .milliseconds(800)
    second.perform(.confirmJellyfin)
    secondHost.emit(#"{"revision":5,"state":"confirmedJellyfin"}"#)
    try await settle { second.machine.state == .confirmedJellyfin }
    await second.stop()
    #expect(secondHost.sent.last == "{\"action\":\"stop\",\"revision\":5}\n")
    #expect(second.phase == .stopped && second.notice == .stopped)
}

@MainActor @Test(.timeLimit(.minutes(2))) func fixedSimulationCopyForJellyfinStates() async throws {
    let (session, host, clock) = makeControlled()
    try await advanceToActive(session, host, clock)

    host.emit(#"{"revision":4,"state":"confirmingJellyfin"}"#)
    try await settle { session.machine.state == .confirmingJellyfin }
    let confirming = Copy(session: session)
    #expect(confirming.headline == "Confirm Jellyfin in simulation")
    #expect(confirming.detail.contains("simulation"))
    #expect(confirming.detail.contains("Nothing was sent to the TV"))
    #expect(Countdown.text(remaining: .seconds(7), kind: .confirmJellyfin)
            == "7 s left to confirm Jellyfin (simulation)")
    #expect(Countdown.text(remaining: .zero, kind: .confirmJellyfin)
            == "Time is up. Confirmation is closed; waiting for the host.")

    clock.value += .milliseconds(800)
    session.perform(.confirmJellyfin)
    host.emit(#"{"revision":5,"state":"confirmedJellyfin"}"#)
    try await settle { session.machine.state == .confirmedJellyfin }
    let confirmed = Copy(session: session)
    #expect(confirmed.headline == "Jellyfin confirmed in simulation")
    #expect(confirmed.detail.contains("simulated"))
    #expect(confirmed.detail.contains("Nothing was launched"))
    #expect(confirmed.detail.contains("not playback evidence"))
    #expect(confirmed.detail.contains("Relaunch"))
    await session.stop()
}

@MainActor @Test(.timeLimit(.minutes(2)), arguments: [WarningSet.selected, .other, .unknown])
func recoveredFavoritesWarningGivesOneTVSpecificInstruction(_ set: WarningSet) async throws {
    let host = FakeHost()
    let config = HostConfiguration(node: configuration.node,
                                   script: URL(fileURLWithPath: "/synthetic/seven-duplex.mjs"),
                                   environment: [:])
    let session = OperatorSession(favoritesConfiguration: config, open: { _ in host }, launch: { .accepted })
    session.perform(.start)
    host.emit(#"{"revision":0,"state":"warning","set":"\#(set.rawValue)"}"#)
    try await settle { session.phase == .running }
    #expect(host.sent.isEmpty)
    #expect(session.notice == .recoveredWarning)
    #expect(session.allows(.acknowledge) == (set != .other))
    let row = NoticeRow.text(.recoveredWarning, page: .favorites)
    #expect(!row.contains("Check the TV"))
    let copy = Copy(session: session, page: .favorites)
    #expect(copy.announcement.hasPrefix(row + " "))
    switch set {
    case .other:
        #expect(copy.detail.contains("Checking this TV cannot clear it"))
        #expect(copy.announcement.contains("Stop and select the original TV"))
    case .unknown:
        #expect(copy.detail.contains("Check the TV that had the earlier opening"))
        #expect(copy.announcement.contains("If you cannot identify it, leave the warning in place"))
    case .selected:
        #expect(copy.announcement.contains("Check the TV before acknowledging"))
    }
    await session.stop()
}
