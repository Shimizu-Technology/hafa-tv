import Foundation
@testable import HafaTVOperator
@testable import HafaTVPairing
import Testing
@testable import HafaTVOperatorPairing

// Stage B wiring through the shared signed-operator factory, the real PairingModel,
// OperatorSession and PairingCoordinator. Synthetic identities, documentation-range TV
// addresses, a generic private server address and in-memory records only. No Node child,
// socket, Bonjour, Keychain, Jellyfin server or TV.
private let alpha = try! Target(stableID: "synthetic-jf-A", model: "V655-G9", leafSHA256: Data(repeating: 8, count: 32))
private let beta = try! Target(stableID: "synthetic-jf-B", model: "V655-G9", leafSHA256: Data(repeating: 9, count: 32))
private let launcherName = "launcher.example.test"
private let fixedLauncher = try! FixedLauncher(host: launcherName)
private let alphaTV = DiscoveredTV(id: 0, address: "192.0.2.31", port: 7345)
private let betaTV = DiscoveredTV(id: 1, address: "192.0.2.32", port: 7345)
private let syntheticNode = "/usr/bin/true"
private let approvedReview = #"{"launcherHost":"launcher.example.test","frontendAddress":"192.0.2.10","serverAddress":"10.0.0.40","approvedVersion":"10.11.6","browserCompatible":true,"licenseCompatible":true,"operatorApproved":true,"provenanceVerified":true,"storageReviewed":true,"trustedLan":true,"tvLayoutVerified":true}"#
/// TV here must never reach the child. Only the verified endpoint supplies it.
private let stageB = [
    "LOCAL": "192.0.2.10", "TV": "198.51.100.77", "NAME": launcherName,
    "CERT": "/synthetic/cert.pem", "KEY": "/synthetic/key.pem", "HOME": "/synthetic/home",
    "JELLYFIN": "10.0.0.40", "JELLYFIN_REVIEW": approvedReview
]

private func token(for target: Target) -> Data { Data("fixture-\(target.stableID)".utf8) }

private enum JellyfinTimeout: Error { case timeout, setup }

@MainActor
private func waitUntil(_ limit: Duration = .seconds(3), _ condition: () -> Bool) async throws {
    let end = ContinuousClock.now + limit
    while !condition() {
        guard ContinuousClock.now < end else { throw JellyfinTimeout.timeout }
        await Task.yield()
        try await Task.sleep(for: .milliseconds(5))
    }
}

@MainActor
private func drain() async throws {
    for _ in 0..<20 {
        await Task.yield()
        try await Task.sleep(for: .milliseconds(5))
    }
}

private func setup(flag: Any? = true, signed: () -> Bool = { true }, node: Any? = syntheticNode,
                   script: URL? = URL(fileURLWithPath: "/synthetic/jellyfin-operator.mjs"),
                   environment: [String: String] = stageB,
                   mode: SignedOperator = .jellyfin) -> FixedRehearsalSetup? {
    FixedRehearsalSetup(flag: flag, signed: signed, node: node, script: script, environment: environment, mode: mode)
}

// MARK: Gates

@Test(.timeLimit(.minutes(2))) func onlyTheSignedJellyfinBooleanAndApprovedSettingsEnableStageB() throws {
    var checks = 0
    let refused: [Any?] = [nil, false, "YES", "true", 1, NSNumber(value: 1), [true], ["HafaTVJellyfin": true]]
    for flag in refused {
        #expect(setup(flag: flag, signed: { checks += 1; return true }) == nil)
    }
    // The signature is never consulted without the flag, and a failed one keeps Stage B off.
    #expect(checks == 0)
    #expect(setup(signed: { false }) == nil)

    let ready = try #require(setup(signed: { checks += 1; return true }))
    #expect(checks == 1 && ready.mode == .jellyfin && ready.launcher == fixedLauncher)
    // The six original keys minus TV, plus exactly the approved server and review.
    #expect(Set(ready.settings.keys) == ["LOCAL", "NAME", "CERT", "KEY", "HOME", "JELLYFIN", "JELLYFIN_REVIEW"])
    #expect(String(describing: ready) == "[private]" && String(reflecting: ready) == "[private]")

    // Every setting is required. No review flag or server is ever assumed.
    for key in ["NAME", "LOCAL", "CERT", "KEY", "HOME", "JELLYFIN", "JELLYFIN_REVIEW"] {
        var missing = stageB
        missing[key] = nil
        #expect(setup(environment: missing) == nil, "\(key)")
    }
    for flag in JellyfinSettings.reviewFlags {
        var unapproved = stageB
        unapproved["JELLYFIN_REVIEW"] = approvedReview.replacingOccurrences(of: "\"\(flag)\":true", with: "\"\(flag)\":false")
        #expect(setup(environment: unapproved) == nil, "\(flag)")
    }
    for server in ["203.0.113.5", "jellyfin.example.test", "10.0.0.40:8096", "127.0.0.1"] {
        var invalid = stageB
        invalid["JELLYFIN"] = server
        #expect(setup(environment: invalid) == nil, "\(server)")
    }
    var newer = stageB
    newer["JELLYFIN_REVIEW"] = approvedReview.replacingOccurrences(of: "10.11.6", with: "10.11.7")
    #expect(setup(environment: newer) == nil)

    // Each mode runs only its own child script.
    #expect(setup(script: URL(fileURLWithPath: "/synthetic/fixed-rehearsal.mjs")) == nil)
    #expect(setup(script: URL(fileURLWithPath: "/synthetic/operator.mjs")) == nil)
    #expect(setup(script: nil) == nil && setup(node: nil) == nil && setup(node: 42) == nil)
    #expect(setup(mode: .fixedRehearsal) == nil)
}

@Test(.timeLimit(.minutes(2))) func stageAIgnoresTheJellyfinSettings() throws {
    let fixed = try #require(setup(script: URL(fileURLWithPath: "/synthetic/fixed-rehearsal.mjs"), mode: .fixedRehearsal))
    #expect(Set(fixed.settings.keys) == ["LOCAL", "NAME", "CERT", "KEY", "HOME"])
    var plain = stageB
    plain["JELLYFIN"] = nil
    plain["JELLYFIN_REVIEW"] = nil
    #expect(setup(script: URL(fileURLWithPath: "/synthetic/fixed-rehearsal.mjs"), environment: plain,
                  mode: .fixedRehearsal) != nil)
}

@Test(.timeLimit(.minutes(2))) func eachSignedOperatorHasItsOwnIdentity() {
    #expect(SignedOperator.jellyfin.identifier == "com.shimizutechnology.hafatv.jellyfin")
    #expect(SignedOperator.fixedRehearsal.identifier == "com.shimizutechnology.hafatv.fixedrehearsal")
    #expect(SignedOperator.jellyfin.flagKey == "HafaTVJellyfin" && JellyfinOperator.flagKey == "HafaTVJellyfin")
    #expect(SignedOperator.fixedRehearsal.flagKey == "HafaTVFixedRehearsal")
    #expect(SignedOperator.jellyfin.entry == .jellyfin && SignedOperator.jellyfin.resource + ".mjs" == HostEntry.jellyfin.rawValue)
    #expect(SignedOperator.fixedRehearsal.resource + ".mjs" == HostEntry.fixedRehearsal.rawValue)
    #expect(SignedOperator.jellyfin.presentation == .jellyfin && SignedOperator.jellyfin.unavailable == .jellyfinUnavailable)
    // The test runner is neither bundle.
    #expect(!FixedRehearsal.signatureValid(.main, identifier: SignedOperator.jellyfin.identifier))
    #expect(!FixedRehearsal.signatureValid(.main))
}

@Test(.timeLimit(.minutes(2))) @MainActor func unavailableStageBKeepsPairingOffAndSaysWhatToCheck() async throws {
    // The test runner's bundle has no HafaTVJellyfin key and no Apple signature.
    let model = JellyfinOperator.model(bundle: .main, environment: stageB)
    #expect(model.step == .off && !model.isAuthorized && model.presentation == .jellyfinUnavailable)
    #expect(model.presentation.operatorPage == .simulated)
    model.search()
    try await drain()
    #expect(model.step == .off && model.rehearsal == nil && model.candidates.isEmpty)
    let copy = PairingCopy(model: model)
    #expect(copy.headline == "Jellyfin operator unavailable")
    #expect(copy.detail.contains("nothing is sent to a TV") && copy.detail.contains("approved Jellyfin review"))
    // No setting value is ever echoed.
    for value in [stageB["JELLYFIN"]!, launcherName, "10.11.6"] {
        #expect(!copy.detail.contains(value))
    }
}

// MARK: Wiring

@Test(.timeLimit(.minutes(2))) @MainActor func verifiedSessionOpensOnlyTheFixedPageAndForwardsTheApprovedSettings() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    #expect(rig.hosts.all.isEmpty && rig.tv.targets.isEmpty && session.machine.supervised)
    let paired = PairingCopy(model: rig.model)
    #expect(paired.headline == "TV identity checked" && paired.detail.contains("approved Jellyfin page"))
    #expect(!paired.detail.localizedCaseInsensitiveContains("simulat"))

    let host = try await rig.pending(session)
    let configuration = try #require(rig.hosts.configurations.last)
    #expect(configuration.script.lastPathComponent == "jellyfin-operator.mjs")
    #expect(Set(configuration.environment.keys) == Set(HostEntry.jellyfin.inherited + [HostConfiguration.bindingKey]))
    #expect(configuration.environment[HostConfiguration.bindingKey] == alpha.recoveryBinding)
    #expect(configuration.environment["TV"] == alphaTV.address && configuration.environment["NAME"] == launcherName)
    #expect(configuration.environment["JELLYFIN"] == stageB["JELLYFIN"])
    #expect(configuration.environment["JELLYFIN_REVIEW"] == approvedReview)
    // The only TV request is the fixed launcher on the verified TV.
    #expect(rig.tv.targets == [alpha] && rig.tv.launchers == [fixedLauncher])
    #expect(Copy(session: session, page: .jellyfin).headline == "Opening the launcher on the TV")
    for action in [OperatorAction.start, .relaunch, .match, .confirmJellyfin, .acknowledge] {
        #expect(!session.allows(action))
    }
    rig.tv.answer(.acceptedByTV)
    try await waitUntil { host.sent == ["start", "launchAccepted"] }
    await rig.model.stop()
    #expect(session.phase == .stopped && session.notice == .launchUnresolved)
    try await drain()
    #expect(rig.tv.targets == [alpha] && rig.hosts.all.count == 1)
}

@Test(.timeLimit(.minutes(2))) @MainActor func matchStaysInsideTheOriginalTenSecondOpening() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    let host = try await rig.pending(session)
    rig.tv.answer(.acceptedByTV)
    try await waitUntil { host.sent == ["start", "launchAccepted"] }
    host.emit(#"{"revision":2,"state":"waiting"}"#)
    rig.clock.advance(.seconds(8))
    host.emit(#"{"revision":3,"state":"comparing","comparison":"0123456789ab"}"#)
    try await waitUntil { session.machine.state == .comparing }
    // Unlike Stage A, the first comparison opens no separate 30-second window.
    rig.clock.advance(.milliseconds(1_900))
    #expect(session.allows(.match))
    #expect(Countdown.kind(session.machine.state, page: .jellyfin) == .match)
    rig.clock.advance(.milliseconds(200))
    #expect(!session.allows(.match))
    session.perform(.match)
    try await waitUntil { session.phase == .stopped }
    // The possibly opened launcher is unresolved and nothing retries.
    #expect(host.sent == ["start", "launchAccepted", "stop"] && session.notice == .launchUnresolved)
    try await drain()
    #expect(rig.tv.targets == [alpha] && rig.hosts.all.count == 1)
    await rig.model.stop()
}

@Test(.timeLimit(.minutes(2))) @MainActor func confirmationIsDeliberateOncePerRevisionAndTimely() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    let host = try await rig.active(session)
    #expect(Copy(session: session, page: .jellyfin).headline == "Screen accepted")

    host.emit(#"{"revision":6,"state":"confirmingJellyfin"}"#)
    try await waitUntil { session.machine.state == .confirmingJellyfin }
    let asking = Copy(session: session, page: .jellyfin)
    #expect(asking.headline == "Check the selected TV" && asking.detail.contains("sign-in screen or library"))
    // Armed only after a short delay, so a stray click cannot confirm.
    #expect(!session.allows(.confirmJellyfin))
    session.perform(.confirmJellyfin)
    #expect(!host.sent.contains("confirmJellyfin"))
    rig.clock.advance(.milliseconds(800))
    #expect(session.allows(.confirmJellyfin))
    session.perform(.confirmJellyfin)
    session.perform(.confirmJellyfin)
    // An identical echo neither re-arms nor permits a second confirmation.
    host.emit(#"{"revision":6,"state":"confirmingJellyfin"}"#)
    try await drain()
    #expect(!session.allows(.confirmJellyfin))
    session.perform(.confirmJellyfin)
    #expect(host.sent.filter { $0 == "confirmJellyfin" }.count == 1)

    host.emit(#"{"revision":7,"state":"confirmedJellyfin"}"#)
    try await waitUntil { session.machine.state == .confirmedJellyfin }
    let confirmed = Copy(session: session, page: .jellyfin)
    #expect(confirmed.headline == "Jellyfin opening confirmed" && confirmed.detail.contains("Quick Connect"))
    #expect(confirmed.detail.contains("Never type a Jellyfin password"))
    // A confirmed opening sends no further TV command. Only the operator's Relaunch can.
    #expect(session.allows(.relaunch) && !session.allows(.confirmJellyfin))
    #expect(rig.tv.targets == [alpha])
    await rig.model.stop()
}

@Test(.timeLimit(.minutes(2))) @MainActor func lateConfirmationIsRefusedAndTheWarningNeedsAFreshStart() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    let host = try await rig.active(session)
    host.emit(#"{"revision":6,"state":"confirmingJellyfin"}"#)
    try await waitUntil { session.machine.state == .confirmingJellyfin }
    rig.clock.advance(.seconds(10))
    #expect(!session.allows(.confirmJellyfin))
    session.perform(.confirmJellyfin)
    try await drain()
    #expect(!host.sent.contains("confirmJellyfin"))

    host.emit(#"{"revision":7,"state":"warning"}"#)
    try await waitUntil { session.machine.state == .warning }
    let warning = Copy(session: session, page: .jellyfin)
    #expect(warning.headline == "Unconfirmed result" && warning.detail.contains("never turns it into a pass"))
    #expect(!session.allows(.relaunch) && !session.allows(.start) && session.allows(.acknowledge))
    session.perform(.acknowledge)
    host.emit(#"{"revision":8,"state":"acknowledged"}"#)
    try await waitUntil { session.machine.state == .acknowledged }
    // Acknowledgment sends nothing to the TV. A separate Relaunch must follow.
    #expect(rig.tv.targets == [alpha] && session.allows(.relaunch))
    await rig.model.stop()
}

@Test(.timeLimit(.minutes(2))) func stageBReadyNeedsTheTVsAnswerAfterTheSavedMatch() throws {
    let start = ContinuousClock.now
    func at(_ ms: Int) -> Instant { start + .milliseconds(ms) }
    func line(_ revision: Int, _ state: String, _ extra: String = "") -> Data {
        Data(#"{"revision":\#(revision),"state":"\#(state)"\#(extra)}"#.utf8)
    }
    func matched(_ m: inout OperatorMachine) throws {
        try m.receive(line(0, "idle"), at: at(0))
        _ = m.command(.start, at: at(0))
        try m.receive(line(1, "launchPending"), at: at(100))
        _ = m.report(.launchAccepted, at: at(200))
        try m.receive(line(2, "waiting"), at: at(300))
        try m.receive(line(3, "comparing", #","comparison":"0123456789ab""#), at: at(400))
        #expect(m.command(.match, at: at(1200)) != nil)
    }
    // Stage A and other supervised hosts never accept the Stage B state.
    for other in [OperatorMachine(supervised: true), OperatorMachine(supervised: true, separateMatch: true),
                  OperatorMachine(supervised: true, separateMatch: true, awaitsActivation: true)] {
        var m = other
        try matched(&m)
        #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(4, "matchSaved"), at: at(1300)) }
    }

    var m = OperatorMachine(supervised: true, awaitsActivation: true)
    try matched(&m)
    // Match alone never makes the screen ready.
    var direct = m
    #expect(throws: ProtocolViolation.unsolicited) { try direct.receive(line(4, "active"), at: at(1300)) }
    // A slow save may finish after the opening deadline, inside the cleanup grace.
    try m.receive(line(4, "matchSaved"), at: at(10_500))
    #expect(m.state == .matchSaved && !m.unresolvedLaunch && !m.savingMatch && m.remaining(at: at(10_500)) == nil)
    #expect(!m.cleanupTimedOut(at: at(60_000)) && !m.openingTimedOut(at: at(60_000)))
    for action in OperatorAction.allCases where action != .stop {
        #expect(!m.allows(action, at: at(10_500)), "\(action)")
    }
    #expect(m.allows(.stop, at: at(10_500)))
    var again = m
    #expect(throws: ProtocolViolation.unsolicited) { try again.receive(line(5, "matchSaved"), at: at(10_600)) }

    // A lost page offers only a deliberate Relaunch. No warning to acknowledge.
    var lost = m
    try lost.receive(line(5, "pageEnded"), at: at(20_000))
    #expect(lost.allows(.relaunch, at: at(20_000)) && !lost.allows(.acknowledge, at: at(20_000)))
    // The viewer's OK can follow the page's answer before this Mac reads ready.
    var chosen = m
    try chosen.receive(line(5, "confirmingJellyfin"), at: at(11_000))
    #expect(chosen.remaining(at: at(11_000)) == .seconds(10))
    try m.receive(line(5, "active"), at: at(11_000))
    #expect(m.allows(.relaunch, at: at(11_000)))
    #expect(throws: ProtocolViolation.unsolicited) { try m.receive(line(6, "matchSaved"), at: at(11_100)) }
}

@Test(.timeLimit(.minutes(2))) @MainActor func aSlowMatchSaveWaitsForTheTVAndALostPageOffersOnlyRelaunch() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    let host = try await rig.pending(session)
    rig.tv.answer(.acceptedByTV)
    try await waitUntil { host.sent == ["start", "launchAccepted"] }
    host.emit(#"{"revision":2,"state":"waiting"}"#)
    host.emit(#"{"revision":3,"state":"comparing","comparison":"0123456789ab"}"#)
    try await waitUntil { session.machine.state == .comparing }
    rig.clock.advance(.seconds(1))
    try #require(session.allows(.match))
    session.perform(.match)
    try await waitUntil { host.sent.last == "match" }
    // The save outlasts the ten-second opening but finishes inside the cleanup grace.
    rig.clock.advance(.seconds(10))
    session.tick()
    #expect(session.phase == .running && session.machine.savingMatch)
    host.emit(#"{"revision":4,"state":"matchSaved"}"#)
    try await waitUntil { session.machine.state == .matchSaved }
    let saved = Copy(session: session, page: .jellyfin)
    #expect(saved.headline == "Match saved · Waiting for the TV" && !saved.detail.contains("OK ready"))
    for action in [OperatorAction.start, .relaunch, .match, .confirmJellyfin, .acknowledge] {
        #expect(!session.allows(action))
    }
    // Node bounds this wait by lost contact. No local timer turns it into a warning.
    rig.clock.advance(.seconds(30))
    session.tick()
    #expect(session.phase == .running && session.notice == nil)

    host.emit(#"{"revision":5,"state":"pageEnded"}"#)
    try await waitUntil { session.machine.state == .pageEnded }
    #expect(Copy(session: session, page: .jellyfin).headline == "Launcher closed")
    #expect(session.allows(.relaunch) && !session.allows(.acknowledge))
    session.perform(.relaunch)
    try await waitUntil { host.sent.last == "relaunch" }
    host.emit(#"{"revision":6,"state":"launchPending"}"#)
    try await waitUntil { rig.tv.waiting && rig.tv.targets.count == 2 }
    rig.tv.answer(.acceptedByTV)
    try await waitUntil { host.sent.last == "launchAccepted" }
    #expect(rig.tv.targets == [alpha, alpha])
    await rig.model.stop()
}

@Test(.timeLimit(.minutes(2))) @MainActor func hostFailureOffersOnlyStopAndActionableChecks() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    session.perform(.start)
    let host = try #require(rig.hosts.all.last)
    // A failed server preflight is the first reply. Nothing reaches the TV.
    host.emit(#"{"revision":0,"state":"failed"}"#)
    try await waitUntil { session.machine.state == .failed }
    for action in [OperatorAction.start, .relaunch, .match, .confirmJellyfin, .acknowledge] {
        #expect(!session.allows(action))
    }
    #expect(session.allows(.stop))
    let failed = Copy(session: session, page: .jellyfin)
    for phrase in ["Quick Connect", "approved version", "Stop", "Never change server settings",
                   "saved warning", "original TV", "approved session"] {
        #expect(failed.detail.contains(phrase), "\(phrase)")
    }
    await rig.model.stop()
    #expect(rig.tv.targets.isEmpty && host.sent == ["stop"])
}

@Test(.timeLimit(.minutes(2))) @MainActor func aReplacedSelectionKeepsItsOwnTVBinding() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let first = try await rig.verify(alphaTV.id)
    let oldInspection = try #require(rig.model.inspected?.id)
    await rig.model.stop()
    let second = try await rig.verify(betaTV.id, stale: oldInspection)
    #expect(second !== first && !first.allows(.start))
    first.perform(.start)
    // A result for the replaced session changes nothing.
    rig.model.launcherReturned(.uncertain, from: first)
    #expect(rig.model.step == .verified && rig.model.rehearsal === second && rig.hosts.all.isEmpty)

    let host = try await rig.pending(second)
    #expect(rig.hosts.configurations.last?.environment["TV"] == betaTV.address)
    #expect(rig.hosts.configurations.last?.environment[HostConfiguration.bindingKey] == beta.recoveryBinding)
    #expect(rig.tv.targets == [beta])
    rig.tv.answer(.uncertain)
    try await waitUntil { rig.model.step == .idle }
    #expect(rig.model.notice == .launchUnconfirmed && host.sent == ["start", "stop"])
    #expect(await !rig.adapter.coordinator.isConnected)
    #expect(rig.tv.targets == [beta])
}

@Test(.timeLimit(.minutes(2))) @MainActor func stageBWordingNeverSaysSimulated() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    var seen: [String] = []
    func record() {
        let copy = Copy(session: session, page: .jellyfin)
        seen.append(copy.headline + " " + copy.detail)
    }
    record()
    let host = try await rig.active(session, observe: record)
    record()
    for (revision, line) in [(6, #""state":"selected","tile":"Netflix""#), (7, #""state":"ended""#)] {
        host.emit("{\"revision\":\(revision),\(line)}")
        try await waitUntil { session.machine.event?.revision == revision }
        record()
    }
    for text in seen {
        #expect(!text.localizedCaseInsensitiveContains("simulat"), "\(text)")
    }
    #expect(seen.contains { $0.hasPrefix("Netflix chosen") && $0.contains("Only Jellyfin opens") })
    await rig.model.stop()
}

// MARK: Fixtures

private struct FixtureFiles {
    let directory: URL
    let script: String

    init() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("hafatv-jellyfin-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        script = directory.appendingPathComponent("jellyfin-operator.mjs").path
        try Data("// synthetic\n".utf8).write(to: URL(fileURLWithPath: script))
    }

    func remove() { try? FileManager.default.removeItem(at: directory) }
}

private final class MemoryStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var data: [String: Entry] = [:]

    func read(_ account: String) throws -> Entry? { lock.withLock { data[account] } }

    func insert(_ record: Record) throws {
        try lock.withLock {
            guard data[record.account] == nil else { throw PairingFailure.storageUnavailable }
            data[record.account] = .credential(record)
        }
    }

    func replace(_ account: String, with entry: Entry) throws {
        try lock.withLock {
            guard data[account] != nil else { throw PairingFailure.storageUnavailable }
            data[account] = entry
        }
    }

    func delete(_ account: String) throws { lock.withLock { data[account] = nil } }
}

/// The TV side of every channel. A launch waits for the test.
@MainActor
private final class FakeTV {
    private(set) var targets: [Target] = []
    private(set) var launchers: [FixedLauncher] = []
    private var pending: CheckedContinuation<LauncherDispatch, Never>?
    var waiting: Bool { pending != nil }

    func open(_ launcher: FixedLauncher, on target: Target) async -> LauncherDispatch {
        targets.append(target)
        launchers.append(launcher)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { pending = $0 }
        } onCancel: {
            Task { @MainActor in self.answer(.acceptedByTV) }
        }
    }

    func answer(_ result: LauncherDispatch) {
        pending?.resume(returning: result)
        pending = nil
    }
}

private final class FakeChannel: LauncherChannel, @unchecked Sendable {
    private let reported: Target
    private let tv: FakeTV

    init(_ reported: Target, tv: FakeTV) {
        self.reported = reported
        self.tv = tv
    }

    func identity() async throws -> Target { reported }
    func requestPIN(clientID: UUID, name: String, boundTo: Target) async throws {}
    func pair(pin: PIN, boundTo: Target) async throws -> PairingToken { try PairingToken(bytes: token(for: reported)) }

    func validate(token presented: PairingToken, boundTo: Target) async throws -> Validation {
        presented.bytes == token(for: reported) ? .accepted : .explicitlyRejected
    }

    func close() async { await tv.answer(.acceptedByTV) }

    func openLauncher(_ launcher: FixedLauncher, boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        #expect(target == reported)
        return await tv.open(launcher, on: target)
    }
}

/// The real coordinator behind synthetic discovery. Binds launches as VizioPairingAdapter does.
@MainActor
private final class JellyfinAdapter: FixedLaunchAdapter {
    let tv: FakeTV
    let coordinator: PairingCoordinator
    private let store = MemoryStore()
    var firstTV = alphaTV
    private let identities: [Int: Target] = [alphaTV.id: alpha, betaTV.id: beta]
    private var inspected: (id: UUID, target: Target)?

    init(tv: FakeTV) throws {
        self.tv = tv
        coordinator = PairingCoordinator(store: store, launcher: fixedLauncher)
        for target in [alpha, beta] {
            try store.insert(Record(account: target.account, model: target.model, leafSHA256: target.leafSHA256,
                                    clientID: UUID(), token: token(for: target)))
        }
    }

    func search() async throws -> [DiscoveredTV] {
        inspected = nil
        return [firstTV, betaTV]
    }

    func inspect(_ found: DiscoveredTV) async throws -> InspectedTV {
        let target = try #require(identities[found.id])
        let result = InspectedTV(tv: found, model: target.model)
        inspected = (result.id, target)
        return result
    }

    func resume(_ selected: InspectedTV) async throws {
        let target = try current(selected)
        try await coordinator.resume(selected: target, peer: FakeChannel(target, tv: tv))
    }

    func pair(_ selected: InspectedTV, confirmed: Bool, pin: @escaping @Sendable () async throws -> PIN) async throws {
        let target = try current(selected)
        try await coordinator.pair(selected: target, confirmed: confirmed, peer: FakeChannel(target, tv: tv), pin: pin)
    }

    func stop() async {
        inspected = nil
        await coordinator.stop()
    }

    func forget(_ selected: InspectedTV) async throws {
        let target = try current(selected)
        try await coordinator.forget(selected: target)
        inspected = nil
    }

    func fixedLaunch(for selected: InspectedTV) -> FixedLaunch? {
        guard let target = try? current(selected) else { return nil }
        let coordinator = coordinator
        return { window in await coordinator.openLauncher(on: target, window: window) }
    }

    func recoveryBinding(for selected: InspectedTV) -> String? {
        try? current(selected).recoveryBinding
    }

    private func current(_ selected: InspectedTV) throws -> Target {
        guard let inspected, inspected.id == selected.id else { throw PairingFailure.reconfirmDevice }
        return inspected.target
    }
}

private final class FakeHost: HostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var lines: [String] = []
    let exitedCleanly = true
    var sent: [String] { lock.withLock { lines } }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        lock.withLock { self.continuation = continuation }
        return stream
    }

    func send(_ line: Data) -> Bool {
        let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any]
        lock.withLock { lines.append(object?["action"] as? String ?? "?") }
        return true
    }

    func close() async {
        lock.withLock {
            continuation?.yield(.closed)
            continuation?.finish()
        }
    }

    func emit(_ text: String) { lock.withLock { _ = continuation?.yield(.line(Data(text.utf8))) } }
}

@MainActor
private final class Hosts {
    private(set) var configurations: [HostConfiguration] = []
    private(set) var all: [FakeHost] = []

    func open(_ configuration: HostConfiguration) -> FakeHost {
        let host = FakeHost()
        configurations.append(configuration)
        all.append(host)
        return host
    }
}

@MainActor
private final class ManualClock {
    private(set) var now = ContinuousClock.now
    func advance(_ duration: Duration) { now += duration }
}

@MainActor
private final class Rig {
    let files: FixtureFiles
    let clock: ManualClock
    let tv: FakeTV
    let hosts: Hosts
    let adapter: JellyfinAdapter
    let model: PairingModel

    init() throws {
        let tv = FakeTV(), hosts = Hosts(), clock = ManualClock()
        let adapter = try JellyfinAdapter(tv: tv)
        let files = try FixtureFiles()
        guard let setup = FixedRehearsalSetup(flag: true, signed: { true }, node: syntheticNode,
                                              script: URL(fileURLWithPath: files.script),
                                              environment: stageB, mode: .jellyfin) else {
            files.remove()
            throw JellyfinTimeout.setup
        }
        self.tv = tv
        self.clock = clock
        self.hosts = hosts
        self.adapter = adapter
        self.files = files
        model = FixedRehearsal.model(setup: setup, adapter: adapter, open: { hosts.open($0) }, now: { clock.now })
        #expect(model.isAuthorized && model.step == .idle && model.presentation == .jellyfin)
        #expect(model.presentation.operatorPage == .jellyfin)
    }

    /// Explicit search, selection, inspection and confirmation of a saved pairing.
    func verify(_ id: Int, stale: UUID = UUID()) async throws -> OperatorSession {
        model.search()
        try await waitUntil { model.step == .choosing }
        model.select(id)
        model.inspect()
        try await waitUntil { model.step == .confirming }
        model.confirm()
        try await waitUntil { model.step == .verified }
        try #require(model.rehearsal == nil)
        let inspection = try #require(model.inspected?.id)
        model.approveJellyfin(for: stale)
        try #require(model.rehearsal == nil)
        model.approveJellyfin(for: inspection)
        return try #require(model.rehearsal)
    }

    /// Start, the idle snapshot and the child's launchPending. The TV holds one open request.
    func pending(_ session: OperatorSession) async throws -> FakeHost {
        let before = tv.targets.count
        try #require(session.allows(.start))
        session.perform(.start)
        let host = try #require(hosts.all.last)
        host.emit(#"{"revision":0,"state":"idle"}"#)
        try await waitUntil { host.sent == ["start"] }
        host.emit(#"{"revision":1,"state":"launchPending"}"#)
        try await waitUntil { tv.waiting && tv.targets.count == before + 1 }
        return host
    }

    /// A timely accepted launch, comparison and deliberate Match within the ten-second opening.
    func active(_ session: OperatorSession, observe: () -> Void = {}) async throws -> FakeHost {
        let host = try await pending(session)
        observe()
        tv.answer(.acceptedByTV)
        try await waitUntil { host.sent == ["start", "launchAccepted"] }
        host.emit(#"{"revision":2,"state":"waiting"}"#)
        try await waitUntil { session.machine.state == .waiting }
        observe()
        host.emit(#"{"revision":3,"state":"comparing","comparison":"0123456789ab"}"#)
        try await waitUntil { session.machine.state == .comparing }
        observe()
        clock.advance(.seconds(1))
        try #require(session.allows(.match))
        session.perform(.match)
        // Node saves the Match, then reports ready only after the page answers.
        host.emit(#"{"revision":4,"state":"matchSaved"}"#)
        try await waitUntil { session.machine.state == .matchSaved }
        observe()
        host.emit(#"{"revision":5,"state":"active"}"#)
        try await waitUntil { session.machine.state == .active }
        return host
    }
}

// The fixture uses the actual Stage B entry and grid with in-memory listeners.
// Synthetic private addresses exercise the production allowlist without a socket.
@Test(.enabled(if: journeyNode != nil), .timeLimit(.minutes(1)), arguments: [false, true])
@MainActor func jellyfinOperatorPipeConfirmsThreeIndependentOpenings(interruptFirst: Bool) async throws {
    let node = try #require(journeyNode)
    let home = FileManager.default.temporaryDirectory
        .appendingPathComponent("hafatv-jellyfin-operator-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: home) }
    let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Fixtures/jellyfin/jellyfin-operator.mjs")
    var environment = stageB
    environment["LOCAL"] = "10.0.0.10"
    environment["JELLYFIN"] = "10.0.0.30"
    environment["JELLYFIN_REVIEW"] = approvedReview
        .replacingOccurrences(of: "192.0.2.10", with: "10.0.0.10")
        .replacingOccurrences(of: "10.0.0.40", with: "10.0.0.30")
    environment["HOME"] = home.path
    let config = try #require(setup(node: node, script: script, environment: environment))
    let tv = FakeTV(), clock = ManualClock()
    let adapter = try JellyfinAdapter(tv: tv)
    adapter.firstTV = DiscoveredTV(id: alphaTV.id, address: "10.0.0.20", port: 7345)
    let model = FixedRehearsal.model(setup: config, adapter: adapter, now: { clock.now })
    do {
        if interruptFirst {
            let first = try await verifySelection(model)
            try await openPipe(tv, clock, first, .start)
            await model.stop()
            try #require(!first.cleanupFailed && tv.targets == [alpha])
            // Keep the same journal. Only the fixture's per-child receipt and placeholders expire.
            for name in ["clean-exit", "cert.pem", "key.pem"] {
                try FileManager.default.removeItem(at: home.appendingPathComponent(name))
            }
        }
        let session = try await verifySelection(model)
        if interruptFirst {
            session.perform(.start)
            try await waitUntil(.seconds(8)) { session.machine.state == .warning }
            #expect(session.notice == .recoveredWarning && !session.allows(.start))
            try #require(session.allows(.acknowledge))
            session.perform(.acknowledge)
            try await waitUntil { session.machine.state == .acknowledged }
            #expect(tv.targets == [alpha] && !tv.waiting)
        }
        for action in [OperatorAction.start, .relaunch, .relaunch] {
            try await openPipe(tv, clock, session, action)
            clock.advance(.seconds(1))
            try #require(session.allows(.confirmJellyfin))
            session.perform(.confirmJellyfin)
            session.perform(.confirmJellyfin)
            try await waitUntil { session.machine.state == .confirmedJellyfin }
        }
        await model.stop()
        #expect(!session.cleanupFailed && tv.targets == Array(repeating: alpha, count: interruptFirst ? 4 : 3))
        struct Receipt: Decodable { let journal: Bool, pages: Int, navigations: [Int] }
        let data = try Data(contentsOf: home.appendingPathComponent("clean-exit"))
        let receipt = try JSONDecoder().decode(Receipt.self, from: data)
        #expect(receipt.journal && receipt.pages == 3 && receipt.navigations == [1, 1, 1])
    } catch {
        await model.stop()
        throw error
    }
}

@MainActor private func verifySelection(_ model: PairingModel) async throws -> OperatorSession {
    model.search()
    try await waitUntil { model.step == .choosing }
    model.select(alphaTV.id)
    model.inspect()
    try await waitUntil { model.step == .confirming }
    model.confirm()
    try await waitUntil { model.step == .verified }
    try #require(model.rehearsal == nil)
    let inspection = try #require(model.inspected?.id)
    model.approveJellyfin(for: UUID())
    try #require(model.rehearsal == nil)
    model.approveJellyfin(for: inspection)
    return try #require(model.rehearsal)
}
@MainActor private func openPipe(_ tv: FakeTV, _ clock: ManualClock, _ session: OperatorSession, _ action: OperatorAction) async throws {
    try #require(session.allows(action))
    session.perform(action)
    session.perform(action)
    try await waitUntil(.seconds(8)) { tv.waiting }
    tv.answer(.acceptedByTV)
    try await waitUntil { session.machine.state == .comparing }
    clock.advance(.seconds(1))
    try #require(session.allows(.match))
    session.perform(.match)
    try await waitUntil { session.machine.state == .confirmingJellyfin }
    #expect(!session.allows(.confirmJellyfin))
}

@Test(.timeLimit(.minutes(2))) @MainActor func stageBWarningsStayWithTheirTVAcrossAddressChangesAndReselection() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    // TV B cannot acknowledge a warning that belongs to TV A.
    let other = try await rig.verify(betaTV.id)
    other.perform(.start)
    let blocked = try #require(rig.hosts.all.last)
    #expect(rig.hosts.configurations.last?.environment[HostConfiguration.bindingKey] == beta.recoveryBinding)
    blocked.emit(#"{"revision":0,"state":"warning","set":"other"}"#)
    try await waitUntil { other.machine.state == .warning }
    #expect(!other.allows(.acknowledge) && !other.allows(.start) && other.allows(.stop))
    let copy = Copy(session: other, page: .jellyfin)
    #expect(copy.headline == "Unconfirmed result on another TV" && copy.detail.contains("Checking this TV cannot clear it"))
    await rig.model.stop()
    #expect(blocked.sent == ["stop"] && rig.tv.targets.isEmpty)

    // TV A at a changed address is still TV A and may acknowledge after checking it.
    rig.adapter.firstTV = DiscoveredTV(id: alphaTV.id, address: "192.0.2.33", port: 7345)
    let session = try await rig.verify(alphaTV.id)
    session.perform(.start)
    let host = try #require(rig.hosts.all.last)
    #expect(rig.hosts.configurations.last?.environment["TV"] == "192.0.2.33")
    #expect(rig.hosts.configurations.last?.environment[HostConfiguration.bindingKey] == alpha.recoveryBinding)
    host.emit(#"{"revision":0,"state":"warning","set":"this"}"#)
    try await waitUntil { session.machine.state == .warning }
    #expect(session.allows(.acknowledge) && !session.allows(.start))
    #expect(Copy(session: session, page: .jellyfin).detail.contains("never turns it into a pass"))
    session.perform(.acknowledge)
    try await waitUntil { host.sent == ["acknowledge"] }
    await rig.model.stop()
    #expect(rig.tv.targets.isEmpty)
}
