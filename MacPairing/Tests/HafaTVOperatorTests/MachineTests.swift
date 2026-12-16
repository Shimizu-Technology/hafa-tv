import Foundation
import Testing
@testable import HafaTVOperator

private let origin = ContinuousClock.now
private func at(_ ms: Int) -> Instant { origin + .milliseconds(ms) }
private func line(_ revision: Int, _ state: HostState, _ extra: String = "") -> Data {
    Data(#"{"revision":\#(revision),"state":"\#(state.rawValue)"\#(extra)}"#.utf8)
}
private let compare = #","comparison":"a1b2c3d4e5f6""#
private func text(_ data: Data?) -> String? { data.map { String(decoding: $0, as: UTF8.self) } }

@Test func fullRehearsalRound() throws {
    var m = OperatorMachine()
    #expect(m.command(.start, at: at(0)) == nil)
    try m.receive(line(0, .idle), at: at(0))
    #expect(m.allows(.start, at: at(0)) && !m.allows(.relaunch, at: at(0)) && !m.allows(.match, at: at(0)))
    #expect(text(m.command(.start, at: at(100), pressed: at(0))) == "{\"action\":\"start\",\"revision\":0}\n")
    #expect(m.command(.start, at: at(150)) == nil)
    try m.receive(line(1, .waiting), at: at(400))
    #expect(m.remaining(at: at(400)) == .milliseconds(9600))
    try m.receive(line(2, .comparing, compare), at: at(2000))
    #expect(!m.allows(.match, at: at(2100)))
    #expect(m.allows(.match, at: at(2750)))
    #expect(text(m.command(.match, at: at(3000))) == "{\"action\":\"match\",\"revision\":2}\n")
    #expect(m.command(.match, at: at(3010)) == nil)
    try m.receive(line(3, .active), at: at(3200))
    #expect(m.deadline == nil && m.remaining(at: at(3200)) == nil)
    try m.receive(line(4, .selected, #","tile":"Jellyfin""#), at: at(8000))
    #expect(m.event?.tile == .jellyfin)
    #expect(text(m.command(.relaunch, at: at(9000))) == "{\"action\":\"relaunch\",\"revision\":4}\n")
    try m.receive(line(5, .waiting), at: at(9100))
    #expect(m.remaining(at: at(9100)) == .milliseconds(9900))
}

@Test func matchClosesAtTheLocalDeadline() throws {
    var m = OperatorMachine()
    try m.receive(line(0, .idle), at: at(0))
    _ = m.command(.start, at: at(1500), pressed: at(0))
    try m.receive(line(1, .comparing, compare), at: at(9000))
    #expect(m.allows(.match, at: at(9999)))
    #expect(!m.allows(.match, at: at(10000)))
    #expect(m.command(.match, at: at(10001)) == nil)
    #expect(m.remaining(at: at(12000)) == .zero)
    #expect(m.allows(.stop, at: at(12000)))
}

@Test func changedComparisonRearms() throws {
    var m = OperatorMachine()
    try m.receive(line(0, .idle), at: at(0))
    _ = m.command(.start, at: at(0))
    try m.receive(line(1, .comparing, compare), at: at(100))
    try m.receive(line(2, .comparing, #","comparison":"000000000000""#), at: at(1000))
    #expect(!m.allows(.match, at: at(1500)))
    #expect(m.allows(.match, at: at(1750)))
}

@Test func staleAndUnsolicitedEventsAreViolations() throws {
    var fresh = OperatorMachine()
    for state in [HostState.waiting, .comparing, .active, .selected, .acknowledged, .ended, .failed] {
        let extra = state == .comparing ? compare : state == .selected ? #","tile":"Hulu""# : ""
        #expect(throws: ProtocolViolation.unsolicited) { try fresh.receive(line(0, state, extra), at: at(0)) }
    }
    try fresh.receive(line(3, .idle), at: at(0))
    #expect(throws: ProtocolViolation.revision) { try fresh.receive(line(3, .ended), at: at(0)) }
    #expect(throws: ProtocolViolation.revision) { try fresh.receive(line(2, .ended), at: at(0)) }
    // No automatic start: the host cannot open a screen session the operator never asked for.
    #expect(throws: ProtocolViolation.unsolicited) { try fresh.receive(line(4, .waiting), at: at(0)) }
    #expect(fresh.state == .idle && fresh.event?.revision == 3)
}

@Test func warningBlocksLaunchesUntilAcknowledged() throws {
    var m = OperatorMachine()
    try m.receive(line(0, .warning), at: at(0))
    #expect(!m.allows(.start, at: at(0)) && !m.allows(.relaunch, at: at(0)) && !m.allows(.match, at: at(0)))
    #expect(m.allows(.stop, at: at(0)))
    #expect(text(m.command(.acknowledge, at: at(0))) == "{\"action\":\"acknowledge\",\"revision\":0}\n")
    try m.receive(line(1, .acknowledged), at: at(100))
    // Acknowledging produced no start. A fresh one needs a separate action.
    #expect(m.deadline == nil)
    #expect(m.allows(.start, at: at(200)) && !m.allows(.relaunch, at: at(200)))
}

@Test func delayedJournalReplyKeepsOriginalWindowForStartAndRelaunch() throws {
    var m = OperatorMachine()
    try m.receive(line(0, .idle), at: at(0))
    for (action, offset, revision) in [(OperatorAction.start, 0, 1), (.relaunch, 11000, 5)] {
        let sent = m.command(action, at: at(offset))
        #expect(sent != nil)
        let expired = m.expire(at: at(offset + 3000))
        #expect(!expired && !m.allows(action, at: at(offset + 3000)))
        try m.receive(line(revision, .waiting), at: at(offset + 3500))
        try m.receive(line(revision + 1, .comparing, compare), at: at(offset + 4000))
        #expect(m.allows(.match, at: at(offset + 5000)))
        #expect(!m.allows(.match, at: at(offset + 10000)))
        try m.receive(line(revision + 2, .warning), at: at(offset + 10000))
        _ = m.command(.acknowledge, at: at(offset + 10100))
        try m.receive(line(revision + 3, .acknowledged), at: at(offset + 10200))
    }
}

@Test func stopAlwaysWorksOnceTheRevisionIsKnown() throws {
    var m = OperatorMachine()
    #expect(m.command(.stop, at: at(0)) == nil)
    try m.receive(line(7, .idle), at: at(0))
    _ = m.command(.start, at: at(0))
    #expect(text(m.command(.stop, at: at(1))) == "{\"action\":\"stop\",\"revision\":7}\n")
    for state in [HostState.failed, .ended] {
        var n = OperatorMachine()
        try n.receive(line(0, .idle), at: at(0))
        _ = n.command(.relaunch, at: at(0))
        _ = n.command(.start, at: at(0))
        try n.receive(line(1, state), at: at(0))
        #expect(n.command(.stop, at: at(0)) != nil)
        #expect(!n.allows(.match, at: at(0)) && !n.allows(.acknowledge, at: at(0)))
    }
}

@Test func refusalEchoCannotExtendDeadlineOrAuthorizeAnotherStart() throws {
    var m = OperatorMachine()
    try m.receive(line(1, .idle), at: at(0))
    _ = m.command(.start, at: at(0))
    try m.receive(line(2, .waiting), at: at(100))
    try m.receive(line(3, .comparing, compare), at: at(200))
    try m.receive(line(3, .comparing, compare), at: at(900))
    #expect(m.allows(.match, at: at(950)))
    #expect(!m.allows(.match, at: at(10000)))
    try m.receive(line(4, .warning), at: at(10000))
    _ = m.command(.acknowledge, at: at(10100))
    try m.receive(line(5, .acknowledged), at: at(10200))
    #expect(!m.allows(.start, at: at(10200)))
    #expect(m.allows(.relaunch, at: at(10200)))
}
