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

@MainActor @Test func unconfiguredBuildCannotStart() {
    let session = OperatorSession(configuration: nil, open: { _ in FakeHost() })
    #expect(session.notice == .notConfigured && !session.allows(.start))
    session.perform(.start)
    #expect(session.phase == .stopped)
}

@MainActor @Test func startLaunchesThenSendsOneStart() async throws {
    let (session, host, opened) = make()
    #expect(!session.allows(.match) && !session.allows(.relaunch) && !session.allows(.stop))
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

@MainActor @Test func recoveredWarningIsNeverStartedPast() async throws {
    let (session, host, _) = make()
    session.perform(.start)
    host.emit(#"{"revision":9,"state":"warning"}"#)
    try await settle { session.phase == .running }
    #expect(host.sent.isEmpty && session.notice == .recoveredWarning)
    #expect(!session.allows(.start) && !session.allows(.relaunch) && session.allows(.acknowledge))
    session.perform(.acknowledge)
    host.emit(#"{"revision":10,"state":"acknowledged"}"#)
    try await settle { session.machine.state == .acknowledged }
    #expect(host.sent == ["{\"action\":\"acknowledge\",\"revision\":9}\n"])
    session.perform(.start)
    #expect(host.sent.last == "{\"action\":\"start\",\"revision\":10}\n")
    await session.stop()
}

@MainActor @Test func violationsAndEOFStopTheHost() async throws {
    for bad in [#"{"revision":0,"state":"idle","text":"x"}"#, #"{"revision":0,"state":"waiting"}"#] {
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

@MainActor @Test func missingIdleTimesOut() async throws {
    let clock = Box(ContinuousClock.now)
    let host = FakeHost()
    let session = OperatorSession(configuration: configuration, open: { _ in host }, now: { clock.value })
    session.perform(.start)
    clock.value += .seconds(5)
    session.tick()
    try await settle { session.phase == .stopped }
    #expect(session.notice == .unavailable && host.sent.isEmpty)
}

@MainActor @Test func pendingOpenStopsAtDeadlineWithoutRetry() async throws {
    let clock = Box(ContinuousClock.now)
    let host = FakeHost()
    let session = OperatorSession(configuration: configuration, open: { _ in host }, now: { clock.value })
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

@MainActor @Test func quitJoinsTheStopAlreadyRequested() async throws {
    let (session, host, _) = make()
    session.perform(.start)
    host.emit(#"{"revision":1,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    session.perform(.stop)
    #expect(session.phase == .stopping)
    #expect(!session.allows(.match) && !session.allows(.start))
    await session.stop()
    #expect(session.phase == .stopped && host.closed == 1)
}

@MainActor @Test func synchronousChildSetupCountsAgainstMatchDeadline() async throws {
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

@MainActor @Test func delayedReplyAtCutoffCannotBeatNextTick() async throws {
    let clock = Box(ContinuousClock.now)
    let host = FakeHost()
    let session = OperatorSession(configuration: configuration, open: { _ in host }, now: { clock.value })
    session.perform(.start)
    host.emit(#"{"revision":1,"state":"idle"}"#)
    try await settle { host.sent.count == 1 }
    clock.value += .seconds(10)
    session.handle(.line(Data(#"{"revision":2,"state":"waiting"}"#.utf8)))
    #expect(session.phase == .stopping)
    await session.stop()
    #expect(host.closed == 1 && session.notice == .refused)
}
