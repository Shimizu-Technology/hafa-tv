import Foundation
import Testing
@testable import HafaTVOperator

private let origin = ContinuousClock.now
private func at(_ ms: Int) -> Instant { origin + .milliseconds(ms) }
private func line(_ revision: Int, _ state: HostState, _ extra: String = "") -> Data {
    Data(#"{"revision":\#(revision),"state":"\#(state.rawValue)"\#(extra)}"#.utf8)
}
private func tileLine(_ revision: Int, _ state: HostState, _ tile: Tile) -> Data {
    line(revision, state, #","tile":"\#(tile.rawValue)""#)
}
private let compare = #","comparison":"a1b2c3d4e5f6""#
private let nativeTerminals: [HostState] = [.nativeVerified, .nativeAlreadyOpen, .nativeNotSent]
private let nativeStates: [HostState] = [.nativePending, .nativeVerified, .nativeAlreadyOpen, .nativeNotSent]
private let nonJellyfinTiles = Tile.allCases.filter { $0 != .jellyfin }

/// Walks a supervised Stage B / seven-favorites machine to `matchSaved` (revision 4).
private func matchSavedMachine(favorites: Bool = true) throws -> OperatorMachine {
    var m = OperatorMachine(supervised: true, awaitsActivation: true, favorites: favorites)
    try m.receive(line(0, .idle), at: at(0))
    #expect(m.command(.start, at: at(0)) != nil)
    try m.receive(line(1, .launchPending), at: at(100))
    #expect(m.report(.launchAccepted, at: at(200)) != nil)
    try m.receive(line(2, .waiting), at: at(300))
    try m.receive(line(3, .comparing, compare), at: at(400))
    #expect(m.command(.match, at: at(1200)) != nil)
    try m.receive(line(4, .matchSaved), at: at(1300))
    return m
}

/// Walks a supervised seven-favorites machine to `active` (revision 5).
private func activeFavoritesMachine() throws -> OperatorMachine {
    var m = try matchSavedMachine(favorites: true)
    try m.receive(line(5, .active), at: at(1400))
    return m
}

@Test(.timeLimit(.minutes(2))) func favoritesModeIsDefaultOffAndRequiresSupervisedAwaitsActivation() throws {
    // No new operator actions exist.
    #expect(OperatorAction.allCases == [.start, .relaunch, .match, .confirmJellyfin, .acknowledge, .stop])

    // Every non-qualifying machine configuration rejects all four native states.
    let disabled: [(OperatorMachine, Bool, Bool)] = [
        (OperatorMachine(), false, false),
        (OperatorMachine(favorites: true), false, false),
        (OperatorMachine(awaitsActivation: true, favorites: true), false, false),
        (OperatorMachine(supervised: true, favorites: true), true, false),
        (OperatorMachine(supervised: true, separateMatch: true, favorites: true), true, false),
        (OperatorMachine(supervised: true, separateMatch: true, awaitsActivation: true, favorites: true), true, false),
        (OperatorMachine(supervised: true, awaitsActivation: true), true, true)
    ]
    for (initial, isSupervised, usesActivation) in disabled {
        var m = initial
        try m.receive(line(0, .idle), at: at(0))
        _ = m.command(.start, at: at(0))
        var rev = 1
        if isSupervised {
            try m.receive(line(rev, .launchPending), at: at(100))
            _ = m.report(.launchAccepted, at: at(200))
            rev += 1
        }
        try m.receive(line(rev, .waiting), at: at(300))
        rev += 1
        try m.receive(line(rev, .comparing, compare), at: at(400))
        _ = m.command(.match, at: at(1200))
        rev += 1
        if usesActivation {
            try m.receive(line(rev, .matchSaved), at: at(1300))
            for state in nativeStates {
                #expect(throws: ProtocolViolation.unsolicited) {
                    try m.receive(tileLine(rev + 1, state, .youTube), at: at(1350))
                }
            }
            rev += 1
        }
        try m.receive(line(rev, .active), at: at(1400))
        for state in nativeStates {
            #expect(throws: ProtocolViolation.unsolicited) {
                try m.receive(tileLine(rev + 1, state, .youTube), at: at(1500))
            }
        }
        #expect(m.state == .active && m.event?.revision == rev)
    }
}

@Test(.timeLimit(.minutes(2)), arguments: [HostState.nativeVerified, .nativeAlreadyOpen, .nativeNotSent])
func nativePendingBlocksRelaunchAndSettlesForSameTileOnly(_ terminal: HostState) throws {
    var m = try activeFavoritesMachine()
    try m.receive(tileLine(6, .nativePending, .youTube), at: at(2000))
    #expect(m.state == .nativePending && m.event?.tile == .youTube)
    #expect(m.deadline == nil && m.remaining(at: at(2000)) == nil)
    #expect(!m.openingTimedOut(at: at(30_000)) && !m.cleanupTimedOut(at: at(30_000)))
    for action in OperatorAction.allCases where action != .stop {
        #expect(!m.allows(action, at: at(2000)), "\(action)")
    }
    #expect(m.allows(.stop, at: at(2000)))

    // Exact echo is ignored without error or state change.
    try m.receive(tileLine(6, .nativePending, .youTube), at: at(2500))
    #expect(m.state == .nativePending && m.event?.revision == 6)

    // Mismatched tile is rejected and leaves machine unchanged.
    #expect(throws: ProtocolViolation.unsolicited) {
        try m.receive(tileLine(7, terminal, .netflix), at: at(2600))
    }
    #expect(m.state == .nativePending && m.event?.tile == .youTube && m.event?.revision == 6)

    // Same tile settles cleanly and permits Relaunch (never Start or Acknowledge).
    try m.receive(tileLine(7, terminal, .youTube), at: at(2700))
    #expect(m.state == terminal && m.event?.tile == .youTube && m.deadline == nil)
    #expect(m.allows(.relaunch, at: at(2700)) && m.allows(.stop, at: at(2700)))
    #expect(!m.allows(.start, at: at(2700)) && !m.allows(.match, at: at(2700))
            && !m.allows(.confirmJellyfin, at: at(2700)) && !m.allows(.acknowledge, at: at(2700)))

    // Relaunch opens a fresh supervised Stage B session.
    let relaunch = m.command(.relaunch, at: at(3000))
    #expect(relaunch.map { String(decoding: $0, as: UTF8.self) } == "{\"action\":\"relaunch\",\"revision\":7}\n")
    try m.receive(line(8, .launchPending), at: at(3100))
    #expect(m.report(.launchAccepted, at: at(3200)) != nil)
    try m.receive(line(9, .waiting), at: at(3300))
    try m.receive(line(10, .comparing, compare), at: at(3400))
    #expect(m.command(.match, at: at(4200)) != nil)
    try m.receive(line(11, .matchSaved), at: at(4300))
    try m.receive(line(12, .active), at: at(4400))
    #expect(m.state == .active && m.allows(.relaunch, at: at(4400)))
}

@Test(.timeLimit(.minutes(2))) func fastNativeTransitionsDirectlyFromActiveAndMatchSaved() throws {
    for tile in nonJellyfinTiles {
        // Fast nativePending directly from matchSaved -> terminal.
        var pendingFromSaved = try matchSavedMachine()
        try pendingFromSaved.receive(tileLine(5, .nativePending, tile), at: at(1400))
        #expect(!pendingFromSaved.allows(.relaunch, at: at(1400)))
        try pendingFromSaved.receive(tileLine(6, .nativeVerified, tile), at: at(1500))
        #expect(pendingFromSaved.allows(.relaunch, at: at(1500)))

        // Fast terminal directly from active and from matchSaved.
        for terminal in nativeTerminals {
            var fromActive = try activeFavoritesMachine()
            try fromActive.receive(tileLine(6, terminal, tile), at: at(1500))
            #expect(fromActive.state == terminal && fromActive.event?.tile == tile)
            #expect(fromActive.allows(.relaunch, at: at(1500)) && fromActive.allows(.stop, at: at(1500)))

            var fromSaved = try matchSavedMachine()
            try fromSaved.receive(tileLine(5, terminal, tile), at: at(1500))
            #expect(fromSaved.state == terminal && fromSaved.event?.tile == tile)
            #expect(fromSaved.allows(.relaunch, at: at(1500)) && fromSaved.allows(.stop, at: at(1500)))
        }
    }
}

@Test(.timeLimit(.minutes(2))) func racingRelaunchFromActiveAcceptsNativePendingOrFastTerminal() throws {
    for state in nativeStates {
        var m = try activeFavoritesMachine()
        #expect(m.command(.relaunch, at: at(2000)) != nil)
        try m.receive(tileLine(6, state, .disney), at: at(2100))
        #expect(m.state == state && m.event?.tile == .disney && !m.awaitingHost && m.deadline == nil)
        // The raced Relaunch was superseded: a subsequent launchPending is unsolicited.
        #expect(throws: ProtocolViolation.unsolicited) {
            try m.receive(line(7, .launchPending), at: at(2200))
        }
    }
}

@Test(.timeLimit(.minutes(2))) func warningAndFailedAreAllowedDuringNativePending() throws {
    // Warning during nativePending blocks relaunch until acknowledged, then permits relaunch.
    for (setExtra, canAcknowledge) in [("", true), (#","set":"this""#, true),
                                       (#","set":"unknown""#, true), (#","set":"other""#, false)] {
        var m = try activeFavoritesMachine()
        try m.receive(tileLine(6, .nativePending, .hulu), at: at(2000))
        try m.receive(line(7, .warning, setExtra), at: at(12_000))
        #expect(m.state == .warning && !m.allows(.relaunch, at: at(12_000)) && !m.allows(.start, at: at(12_000)))
        #expect(m.allows(.acknowledge, at: at(12_000)) == canAcknowledge && m.allows(.stop, at: at(12_000)))

        // Late terminal native state after warning is rejected as unsolicited.
        for late in nativeStates {
            #expect(throws: ProtocolViolation.unsolicited) {
                try m.receive(tileLine(8, late, .hulu), at: at(12_100))
            }
        }
        if canAcknowledge {
            #expect(m.command(.acknowledge, at: at(12_200)) != nil)
            try m.receive(line(8, .acknowledged), at: at(12_300))
            #expect(m.allows(.relaunch, at: at(12_300)) && !m.allows(.start, at: at(12_300)))
            // Stale native result after acknowledged is still rejected.
            #expect(throws: ProtocolViolation.unsolicited) {
                try m.receive(tileLine(9, .nativeVerified, .hulu), at: at(12_400))
            }
        }
    }

    // Failed during nativePending leaves only Stop.
    var failing = try activeFavoritesMachine()
    try failing.receive(tileLine(6, .nativePending, .spotify), at: at(2000))
    try failing.receive(line(7, .failed), at: at(2500))
    #expect(failing.state == .failed && failing.allows(.stop, at: at(2500)))
    for action in OperatorAction.allCases where action != .stop {
        #expect(!failing.allows(action, at: at(2500)), "\(action)")
    }
}

@Test(.timeLimit(.minutes(2))) func negativePathsRejectSelectedStaleAndOffContractTransitions() throws {
    // 1. Fresh / idle / opening states never accept native states.
    var fresh = OperatorMachine(supervised: true, awaitsActivation: true, favorites: true)
    for state in nativeStates {
        #expect(throws: ProtocolViolation.unsolicited) {
            try fresh.receive(tileLine(0, state, .peacock), at: at(0))
        }
    }
    try fresh.receive(line(0, .idle), at: at(0))
    for state in nativeStates {
        #expect(throws: ProtocolViolation.unsolicited) {
            try fresh.receive(tileLine(1, state, .peacock), at: at(10))
        }
    }

    // 2. Favorites mode never uses `selected` for any tile.
    var active = try activeFavoritesMachine()
    for tile in Tile.allCases {
        #expect(throws: ProtocolViolation.unsolicited) {
            try active.receive(tileLine(6, .selected, tile), at: at(2000))
        }
    }
    #expect(active.state == .active && active.event?.revision == 5)

    // 3. During nativePending, off-contract transitions (second pending, ended, pageEnded,
    //    active, matchSaved, selected, Jellyfin confirmation) are all rejected.
    var pending = try activeFavoritesMachine()
    try pending.receive(tileLine(6, .nativePending, .netflix), at: at(2000))
    let refusedDuringPending: [Data] = [
        tileLine(7, .nativePending, .netflix),
        tileLine(7, .nativePending, .hulu),
        tileLine(7, .selected, .netflix),
        line(7, .ended),
        line(7, .pageEnded),
        line(7, .active),
        line(7, .matchSaved),
        line(7, .confirmingJellyfin),
        line(7, .confirmedJellyfin),
        line(7, .acknowledged)
    ]
    for bad in refusedDuringPending {
        #expect(throws: ProtocolViolation.unsolicited) { try pending.receive(bad, at: at(2100)) }
    }
    // Stale lower or equal revision with a different state is a revision violation.
    #expect(throws: ProtocolViolation.revision) {
        try pending.receive(tileLine(6, .nativeVerified, .netflix), at: at(2100))
    }
    #expect(throws: ProtocolViolation.revision) {
        try pending.receive(tileLine(5, .nativeVerified, .netflix), at: at(2100))
    }
    #expect(pending.state == .nativePending && pending.event?.tile == .netflix && pending.event?.revision == 6)

    // 4. Terminal native states cannot transition to another native state, warning, selected, or Jellyfin.
    for terminal in nativeTerminals {
        var settled = try activeFavoritesMachine()
        try settled.receive(tileLine(6, terminal, .youTube), at: at(2000))
        for next in nativeStates {
            #expect(throws: ProtocolViolation.unsolicited) {
                try settled.receive(tileLine(7, next, .youTube), at: at(2100))
            }
        }
        for other in [line(7, .warning), line(7, .confirmingJellyfin), line(7, .pageEnded),
                      tileLine(7, .selected, .youTube)] {
            #expect(throws: ProtocolViolation.unsolicited) { try settled.receive(other, at: at(2100)) }
        }
        #expect(settled.state == terminal && settled.event?.revision == 6)
    }

    // 5. Jellyfin confirmation path remains unchanged in favorites mode.
    var jelly = try activeFavoritesMachine()
    try jelly.receive(line(6, .confirmingJellyfin), at: at(2000))
    #expect(!jelly.allows(.confirmJellyfin, at: at(2749)) && jelly.allows(.confirmJellyfin, at: at(2750)))
    #expect(jelly.command(.confirmJellyfin, at: at(2800)) != nil)
    try jelly.receive(line(7, .confirmedJellyfin), at: at(2900))
    #expect(jelly.state == .confirmedJellyfin && jelly.allows(.relaunch, at: at(2900)))
}

@Test(.timeLimit(.minutes(2))) @MainActor func nativeOperatorViewCopyIsTruthfulAndNeverClaimsFalseCredit() throws {
    for page in [OperatorPage.jellyfin, .fixedPage, .simulated] {
        var pending = try activeFavoritesMachine()
        try pending.receive(tileLine(6, .nativePending, .youTube), at: at(2000))
        let pendingCopy = Copy(machine: pending, page: page)
        #expect(pendingCopy.headline == "Checking YouTube on the TV")
        #expect(pendingCopy.detail.contains("Relaunch stays off") && pendingCopy.detail.contains("Stop is always available"))
        #expect(!pendingCopy.headline.localizedCaseInsensitiveContains("simulat"))
        #expect(!pendingCopy.detail.localizedCaseInsensitiveContains("simulat"))

        var verified = pending
        try verified.receive(tileLine(7, .nativeVerified, .youTube), at: at(2500))
        let verifiedCopy = Copy(machine: verified, page: page)
        #expect(verifiedCopy.headline == "YouTube opened on the TV")
        #expect(verifiedCopy.detail.contains("Verified") && verifiedCopy.detail.contains("Relaunch"))
        #expect(!verifiedCopy.detail.localizedCaseInsensitiveContains("simulat"))

        var already = try activeFavoritesMachine()
        try already.receive(tileLine(6, .nativeAlreadyOpen, .disney), at: at(2000))
        let alreadyCopy = Copy(machine: already, page: page)
        #expect(alreadyCopy.headline == "Disney+ already open")
        #expect(alreadyCopy.detail.contains("This Mac sent no launch request."))
        #expect(alreadyCopy.symbol != verifiedCopy.symbol)
        #expect(!alreadyCopy.detail.localizedCaseInsensitiveContains("simulat"))

        var notSent = try activeFavoritesMachine()
        try notSent.receive(tileLine(6, .nativeNotSent, .peacock), at: at(2000))
        let notSentCopy = Copy(machine: notSent, page: page)
        #expect(notSentCopy.headline == "Peacock not sent")
        #expect(notSentCopy.detail == "This Mac sent no request to open Peacock. Check the TV and press Home on the remote. Choose Relaunch when ready.")
        #expect(!notSentCopy.detail.localizedCaseInsensitiveContains("simulat"))
    }
}

@Test(.timeLimit(.minutes(2))) func fastNativeWarningCanArriveBeforeTheActiveUpdate() throws {
    let warning = line(5, .warning, #","set":"this""#)
    var favorites = try matchSavedMachine()
    try favorites.receive(warning, at: at(1500))
    #expect(favorites.allows(.acknowledge, at: at(1500)))
    #expect(!favorites.allows(.relaunch, at: at(1500)))
    var jellyfinOnly = try matchSavedMachine(favorites: false)
    #expect(throws: ProtocolViolation.unsolicited) {
        try jellyfinOnly.receive(warning, at: at(1500))
    }
}

@Test(.timeLimit(.minutes(2)), .enabled(if: EndToEnd.node != nil))
func sevenFavoritesOperatorPipe() async throws {
    let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .deletingLastPathComponent().appendingPathComponent("Fixtures/seven-operator.mjs")
    let node = try #require(EndToEnd.node)
    let host = HostProcess(HostConfiguration(node: URL(fileURLWithPath: node), script: script, environment: [:]))
    var machine = OperatorMachine(supervised: true, awaitsActivation: true, favorites: true)
    var time = at(0)
    var verified: [Tile] = []
    do {
        for await output in try host.launch() {
            guard case .line(let data) = output else {
                #expect(output == .closed)
                break
            }
            try machine.receive(data, at: time)
            let command: Data?
            switch machine.state {
            case .idle: command = machine.command(.start, at: time)
            case .launchPending: command = machine.report(.launchAccepted, at: time)
            case .comparing, .confirmingJellyfin:
                time += .seconds(1)
                command = machine.command(machine.state == .comparing ? .match : .confirmJellyfin, at: time)
            case .confirmedJellyfin, .nativeVerified:
                let tile = machine.state == .confirmedJellyfin ? Tile.jellyfin : try #require(machine.event?.tile)
                verified.append(tile)
                command = machine.command(verified.count == Tile.allCases.count ? .stop : .relaunch, at: time)
            case .waiting, .matchSaved, .active, .nativePending, .ended: continue
            default: throw ProtocolViolation.unsolicited
            }
            let line = try #require(command)
            try #require(host.send(line))
        }
    } catch {
        await host.close()
        throw error
    }
    await host.close()
    #expect(host.exitedCleanly)
    #expect(verified == Tile.allCases)
}
