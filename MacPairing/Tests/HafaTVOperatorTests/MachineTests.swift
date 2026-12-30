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

/// Walks a machine through Start and Match into an active screen at revision 3.
private func activeMachine() throws -> OperatorMachine {
    var m = OperatorMachine()
    try m.receive(line(0, .idle), at: at(0))
    _ = m.command(.start, at: at(0))
    try m.receive(line(1, .waiting), at: at(100))
    try m.receive(line(2, .comparing, compare), at: at(200))
    _ = m.command(.match, at: at(1000))
    try m.receive(line(3, .active), at: at(1100))
    return m
}

@Test(.timeLimit(.minutes(2))) func fullRehearsalRound() throws {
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

@Test(.timeLimit(.minutes(2))) func matchClosesAtTheLocalDeadline() throws {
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

@Test(.timeLimit(.minutes(2))) func changedComparisonRearms() throws {
    var m = OperatorMachine()
    try m.receive(line(0, .idle), at: at(0))
    _ = m.command(.start, at: at(0))
    try m.receive(line(1, .comparing, compare), at: at(100))
    try m.receive(line(2, .comparing, #","comparison":"000000000000""#), at: at(1000))
    #expect(!m.allows(.match, at: at(1500)))
    #expect(m.allows(.match, at: at(1750)))
}

@Test(.timeLimit(.minutes(2))) func staleAndUnsolicitedEventsAreViolations() throws {
    var fresh = OperatorMachine()
    for state in [HostState.waiting, .comparing, .active, .selected,
                  .confirmingJellyfin, .confirmedJellyfin, .acknowledged, .ended] {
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

@Test(.timeLimit(.minutes(2))) func warningBlocksLaunchesUntilAcknowledged() throws {
    var m = OperatorMachine()
    try m.receive(line(0, .warning), at: at(0))
    #expect(!m.allows(.start, at: at(0)) && !m.allows(.relaunch, at: at(0))
            && !m.allows(.match, at: at(0)) && !m.allows(.confirmJellyfin, at: at(0)))
    #expect(m.allows(.stop, at: at(0)))
    #expect(text(m.command(.acknowledge, at: at(0))) == "{\"action\":\"acknowledge\",\"revision\":0}\n")
    try m.receive(line(1, .acknowledged), at: at(100))
    // Acknowledging produced no start. A fresh one needs a separate action.
    #expect(m.deadline == nil)
    #expect(m.allows(.start, at: at(200)) && !m.allows(.relaunch, at: at(200)))
}

@Test(.timeLimit(.minutes(2))) func delayedJournalReplyKeepsOriginalWindowForStartAndRelaunch() throws {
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

@Test(.timeLimit(.minutes(2))) func stopAlwaysWorksOnceTheRevisionIsKnown() throws {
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
        #expect(!n.allows(.match, at: at(0)) && !n.allows(.acknowledge, at: at(0))
                && !n.allows(.confirmJellyfin, at: at(0)))
    }
}

@Test(.timeLimit(.minutes(2))) func refusalEchoCannotExtendDeadlineOrAuthorizeAnotherStart() throws {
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

@Test(.timeLimit(.minutes(2))) func jellyfinConfirmationFlowAndRelaunchAfterConfirmed() throws {
    var m = try activeMachine()
    #expect(!m.allows(.confirmJellyfin, at: at(1100)))
    try m.receive(line(4, .confirmingJellyfin), at: at(2000))
    #expect(m.remaining(at: at(2000)) == .seconds(10))
    // Armed after 750 ms; other launch actions stay blocked while confirmation is pending.
    #expect(!m.allows(.confirmJellyfin, at: at(2749)))
    #expect(!m.allows(.start, at: at(2750)) && !m.allows(.relaunch, at: at(2750))
            && !m.allows(.match, at: at(2750)) && !m.allows(.acknowledge, at: at(2750)))
    #expect(m.allows(.stop, at: at(2000)))
    #expect(m.allows(.confirmJellyfin, at: at(2750)))

    // Bound to the exact confirming revision, with double-press protection.
    #expect(text(m.command(.confirmJellyfin, at: at(3000))) == "{\"action\":\"confirmJellyfin\",\"revision\":4}\n")
    #expect(m.command(.confirmJellyfin, at: at(3010)) == nil)
    #expect(!m.allows(.confirmJellyfin, at: at(3500)))
    #expect(m.allows(.stop, at: at(3500)))

    try m.receive(line(5, .confirmedJellyfin), at: at(3200))
    #expect(m.deadline == nil && m.remaining(at: at(3200)) == nil)
    #expect(!m.allows(.confirmJellyfin, at: at(3200)) && !m.allows(.start, at: at(3200))
            && !m.allows(.match, at: at(3200)) && !m.allows(.acknowledge, at: at(3200)))
    #expect(m.allows(.relaunch, at: at(3200)) && m.allows(.stop, at: at(3200)))

    // Relaunch after confirmed opens a fresh session.
    #expect(text(m.command(.relaunch, at: at(4000))) == "{\"action\":\"relaunch\",\"revision\":5}\n")
    try m.receive(line(6, .waiting), at: at(4100))
    #expect(m.remaining(at: at(4100)) == .milliseconds(9900))
}

@Test(.timeLimit(.minutes(2))) func jellyfinConfirmationClosesLocallyAndWarnsOnExpiry() throws {
    var m = try activeMachine()
    try m.receive(line(4, .confirmingJellyfin), at: at(2000))
    // Echo cannot reset arming or extend the 10-second window.
    try m.receive(line(4, .confirmingJellyfin), at: at(2700))
    #expect(m.allows(.confirmJellyfin, at: at(2750)))
    #expect(m.allows(.confirmJellyfin, at: at(11999)))
    #expect(!m.allows(.confirmJellyfin, at: at(12000)))
    #expect(m.command(.confirmJellyfin, at: at(12001)) == nil)
    #expect(m.remaining(at: at(13000)) == .zero)
    #expect(m.allows(.stop, at: at(13000)))

    // Authoritative expiry from Node moves the machine to warning.
    try m.receive(line(5, .warning), at: at(12100))
    #expect(m.deadline == nil && m.remaining(at: at(12100)) == nil)
    #expect(!m.allows(.confirmJellyfin, at: at(12100)) && !m.allows(.relaunch, at: at(12100)))
    #expect(m.allows(.acknowledge, at: at(12100)) && m.allows(.stop, at: at(12100)))
    // A late confirmedJellyfin after warning is refused as unsolicited.
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(6, .confirmedJellyfin), at: at(12200)) }
    #expect(m.state == .warning && m.event?.revision == 5)

    #expect(text(m.command(.acknowledge, at: at(12300))) == "{\"action\":\"acknowledge\",\"revision\":5}\n")
    try m.receive(line(6, .acknowledged), at: at(12400))
    #expect(!m.allows(.start, at: at(12400)) && m.allows(.relaunch, at: at(12400)))
}

@Test(.timeLimit(.minutes(2))) func unsolicitedJellyfinStatesAreRefusedAndLeaveMachineUnchanged() throws {
    // 1. confirmingJellyfin cannot follow idle, waiting, comparing, selected, warning, acknowledged, ended, failed.
    var fromIdle = OperatorMachine()
    try fromIdle.receive(line(0, .idle), at: at(0))
    #expect(throws: ProtocolViolation.unsolicited) { try fromIdle.receive(line(1, .confirmingJellyfin), at: at(10)) }
    #expect(throws: ProtocolViolation.unsolicited) { try fromIdle.receive(line(1, .confirmedJellyfin), at: at(10)) }
    #expect(fromIdle.state == .idle && fromIdle.event?.revision == 0)

    _ = fromIdle.command(.start, at: at(10))
    try fromIdle.receive(line(1, .waiting), at: at(20))
    #expect(throws: ProtocolViolation.unsolicited) { try fromIdle.receive(line(2, .confirmingJellyfin), at: at(30)) }
    try fromIdle.receive(line(2, .comparing, compare), at: at(40))
    #expect(throws: ProtocolViolation.unsolicited) { try fromIdle.receive(line(3, .confirmingJellyfin), at: at(50)) }
    // Active without Match is also refused.
    #expect(throws: ProtocolViolation.unsolicited) { try fromIdle.receive(line(3, .active), at: at(50)) }

    var fromSelected = try activeMachine()
    try fromSelected.receive(line(4, .selected, #","tile":"Netflix""#), at: at(2000))
    #expect(throws: ProtocolViolation.unsolicited) { try fromSelected.receive(line(5, .confirmingJellyfin), at: at(2100)) }
    #expect(throws: ProtocolViolation.unsolicited) { try fromSelected.receive(line(5, .confirmedJellyfin), at: at(2100)) }

    // 2. confirmedJellyfin cannot follow active directly or confirmingJellyfin without explicit local confirmJellyfin.
    var m = try activeMachine()
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(4, .confirmedJellyfin), at: at(1200)) }
    try m.receive(line(4, .confirmingJellyfin), at: at(2000))
    // No auto-confirm: host cannot declare confirmedJellyfin before the operator sends confirmJellyfin.
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(5, .confirmedJellyfin), at: at(2800)) }
    // Unsolicited opening or active/selected/higher confirmingJellyfin during confirmingJellyfin are all refused.
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(5, .waiting), at: at(2800)) }
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(5, .comparing, compare), at: at(2800)) }
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(5, .active), at: at(2800)) }
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(5, .selected, #","tile":"Jellyfin""#), at: at(2800)) }
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(5, .confirmingJellyfin), at: at(2800)) }
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(5, .acknowledged), at: at(2800)) }
    #expect(m.state == .confirmingJellyfin && m.event?.revision == 4)

    // 3. After an explicit confirmation in round 1, round 1's confirmation cannot satisfy round 2 or allow duplicate confirmed.
    #expect(m.command(.confirmJellyfin, at: at(2800)) != nil)
    try m.receive(line(5, .confirmedJellyfin), at: at(2900))
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(6, .confirmedJellyfin), at: at(3000)) }
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(6, .confirmingJellyfin), at: at(3000)) }
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(6, .warning), at: at(3000)) }
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(6, .waiting), at: at(3000)) }
    #expect(m.state == .confirmedJellyfin && m.event?.revision == 5)

    // Round 2: relaunch -> match -> active -> confirmingJellyfin; unsolicited confirmedJellyfin must fail again.
    _ = m.command(.relaunch, at: at(3100))
    try m.receive(line(6, .waiting), at: at(3200))
    try m.receive(line(7, .comparing, compare), at: at(3300))
    _ = m.command(.match, at: at(4100))
    try m.receive(line(8, .active), at: at(4200))
    try m.receive(line(9, .confirmingJellyfin), at: at(4300))
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(10, .confirmedJellyfin), at: at(5100)) }
    #expect(m.state == .confirmingJellyfin && m.event?.revision == 9)
}

@Test(.timeLimit(.minutes(2))) func racingRelaunchFromActiveAcceptsConfirmingJellyfin() throws {
    var m = try activeMachine()
    // Operator presses Relaunch just as the viewer chose Jellyfin on the prior active screen.
    #expect(text(m.command(.relaunch, at: at(2000))) == "{\"action\":\"relaunch\",\"revision\":3}\n")
    try m.receive(line(4, .confirmingJellyfin), at: at(2100))
    #expect(m.state == .confirmingJellyfin && !m.awaitingHost)
    #expect(m.remaining(at: at(2100)) == .seconds(10))
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(5, .waiting), at: at(2200)) }
}

@Test(.timeLimit(.minutes(2))) func jellyfinConfirmRefusalExpiresWithoutImplicitRetry() throws {
    var m = try activeMachine()
    try m.receive(line(4, .confirmingJellyfin), at: at(2000))
    #expect(text(m.command(.confirmJellyfin, at: at(3000))) == "{\"action\":\"confirmJellyfin\",\"revision\":4}\n")
    let early = m.expire(at: at(5999))
    #expect(!early)
    let expired = m.expire(at: at(6000))
    #expect(expired)
    #expect(!m.awaitingHost)
    // A slow authoritative confirmation for the same confirming revision is still accepted.
    try m.receive(line(5, .confirmedJellyfin), at: at(6500))
    #expect(m.state == .confirmedJellyfin)
}

@Test(.timeLimit(.minutes(2))) func recoveredOpeningNeedsAnotherExplicitRelaunch() throws {
    var machine = OperatorMachine()
    try machine.receive(line(1, .idle), at: at(0))
    #expect(machine.command(.start, at: at(0)) != nil)
    for revision in 2...3 {
        try machine.receive(line(revision, .ended), at: at(100 * revision))
        #expect(!machine.allows(.start, at: at(100 * revision)))
        #expect(machine.command(.relaunch, at: at(100 * revision)) != nil)
    }
    try machine.receive(line(4, .waiting), at: at(500))
    #expect(machine.state == .waiting)
}

@Test(.timeLimit(.minutes(2))) func anotherTVsWarningCannotBeAcknowledgedHere() throws {
    for (set, allowed) in [("", true), (#","set":"this""#, true), (#","set":"unknown""#, true), (#","set":"other""#, false)] {
        var m = OperatorMachine(supervised: true)
        try m.receive(line(0, .warning, set), at: at(0))
        #expect(m.allows(.acknowledge, at: at(1000)) == allowed, "\(set)")
        #expect(!m.allows(.start, at: at(1000)) && !m.allows(.relaunch, at: at(1000)) && m.allows(.stop, at: at(1000)))
        #expect((m.command(.acknowledge, at: at(1000)) != nil) == allowed, "\(set)")
    }
}
