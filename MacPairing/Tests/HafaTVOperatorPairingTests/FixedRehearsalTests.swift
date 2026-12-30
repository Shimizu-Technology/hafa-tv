import Foundation
@testable import HafaTVOperator
@testable import HafaTVPairing
import Testing
@testable import HafaTVOperatorPairing

// Stage A wiring through the production FixedRehearsal factory, the real PairingModel,
// OperatorSession and PairingCoordinator. Synthetic identities, documentation-range
// addresses and in-memory records only. No Node child, socket, Bonjour, Keychain or TV.
private let alpha = try! Target(stableID: "synthetic-fixed-A", model: "V655-G9", leafSHA256: Data(repeating: 5, count: 32))
private let beta = try! Target(stableID: "synthetic-fixed-B", model: "V655-G9", leafSHA256: Data(repeating: 6, count: 32))
private let rotatedAlpha = try! Target(stableID: alpha.stableID, model: "V655-G9", leafSHA256: Data(repeating: 7, count: 32))
private let fixedName = "launcher.example.test"
private let fixedLauncher = try! FixedLauncher(host: fixedName)
private let alphaTV = DiscoveredTV(id: 0, address: "192.0.2.21", port: 7345)
private let betaTV = DiscoveredTV(id: 1, address: "192.0.2.22", port: 7345)
private let fixedPIN = "0000"
/// TV here must never reach the child. Only the verified endpoint supplies it.
private let fixedSettings = [
    "LOCAL": "192.0.2.10", "TV": "198.51.100.77", "NAME": fixedName,
    "CERT": "/synthetic/cert.pem", "KEY": "/synthetic/key.pem", "HOME": "/synthetic/home"
]
private let syntheticNode = "/usr/bin/true"

private func token(for target: Target) -> Data { Data("fixture-\(target.stableID)".utf8) }

private enum FixedTimeout: Error { case timeout, setup }

@MainActor
private func waitUntil(_ limit: Duration = .seconds(3), _ condition: () -> Bool) async throws {
    let end = ContinuousClock.now + limit
    while !condition() {
        guard ContinuousClock.now < end else { throw FixedTimeout.timeout }
        await Task.yield()
        try await Task.sleep(for: .milliseconds(5))
    }
}

/// Lets queued main-actor work run without expecting any particular change.
@MainActor
private func drain() async throws {
    for _ in 0..<20 {
        await Task.yield()
        try await Task.sleep(for: .milliseconds(5))
    }
}

// MARK: Gate

@Test(.timeLimit(.minutes(2))) func onlyASignedPlistBooleanEnablesTheFixedRehearsal() throws {
    let script = URL(fileURLWithPath: "/synthetic/fixed-rehearsal.mjs")
    var checks = 0
    let refused: [Any?] = [nil, false, "YES", "true", 1, NSNumber(value: 1), [true], ["HafaTVFixedRehearsal": true]]
    for flag in refused {
        let setup = FixedRehearsalSetup(flag: flag, signed: { checks += 1; return true }, node: syntheticNode,
                                        script: script, environment: fixedSettings)
        #expect(setup == nil)
    }
    // The signature is never consulted without the flag.
    #expect(checks == 0)
    #expect(FixedRehearsalSetup(flag: true, signed: { false }, node: syntheticNode, script: script,
                                environment: fixedSettings) == nil)

    let setup = try #require(FixedRehearsalSetup(flag: true, signed: { checks += 1; return true },
                                                 node: syntheticNode, script: script, environment: fixedSettings))
    #expect(checks == 1)
    #expect(setup.launcher == fixedLauncher)
    // Same private keys as operator.mjs, minus TV.
    #expect(setup.settings["TV"] == nil && Set(setup.settings.keys) == ["LOCAL", "NAME", "CERT", "KEY", "HOME"])
    #expect(String(describing: setup) == "[private]" && String(reflecting: setup) == "[private]")
    #expect(FixedRehearsal.enabled(true) && !FixedRehearsal.enabled(false))
}

@Test(.timeLimit(.minutes(2))) func launcherNameMustMatchTheSharedHostCases() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Fixtures/launcher-hosts.json")
    let cases = try JSONDecoder().decode([String: [String]].self, from: Data(contentsOf: url))
    func setup(_ environment: [String: String], node: Any? = syntheticNode,
               script: URL? = URL(fileURLWithPath: "/synthetic/fixed-rehearsal.mjs")) -> FixedRehearsalSetup? {
        FixedRehearsalSetup(flag: true, signed: { true }, node: node, script: script, environment: environment)
    }
    for name in try #require(cases["valid"]) {
        var environment = fixedSettings
        environment["NAME"] = name
        #expect(setup(environment) != nil, "\(name)")
    }
    for name in try #require(cases["invalid"]) {
        var environment = fixedSettings
        environment["NAME"] = name
        #expect(setup(environment) == nil, "\(name)")
    }
    for key in ["NAME", "LOCAL", "CERT", "KEY", "HOME"] {
        var missing = fixedSettings
        missing[key] = nil
        #expect(setup(missing) == nil)
    }
    #expect(setup(fixedSettings, node: nil) == nil && setup(fixedSettings, node: 42) == nil)
    #expect(setup(fixedSettings, script: nil) == nil)
}

@Test(.timeLimit(.minutes(2))) @MainActor func unavailableBuildKeepsPairingOffAndSaysWhy() async throws {
    // The test runner's bundle has no HafaTVFixedRehearsal key and no Apple signature.
    let model = FixedRehearsal.model(bundle: .main, environment: fixedSettings)
    #expect(model.step == .off && !model.isAuthorized && model.presentation == .fixedRehearsalUnavailable)
    model.search()
    try await drain()
    #expect(model.step == .off && model.rehearsal == nil && model.candidates.isEmpty)
    let copy = PairingCopy(model: model)
    #expect(copy.headline == "Fixed rehearsal unavailable" && copy.detail.contains("nothing is sent to a TV"))
    // The ordinary preview keeps its own wording.
    let preview = PairingModel(adapter: VizioPairingAdapter(coordinator: PairingCoordinator()))
    #expect(preview.presentation == .preview && PairingCopy(model: preview).headline == "Pairing is off")
}

@Test(.timeLimit(.minutes(2))) func dispatchReplyMatchesTheTestedJourneyMapping() {
    let failures: [PairingFailure] = [.busy, .cancelled, .unconfirmed, .reconfirmDevice, .unavailable,
                                      .pairingRejected, .missingPairing, .forgetRequired, .storageUnavailable,
                                      .deletionFailed]
    let all = failures.map(LauncherDispatch.notSent) + [.acceptedByTV, .uncertain, .pairingRejected]
    for dispatch in all {
        #expect(dispatch.reply == journeyReply(dispatch))
        // Only a definite non-dispatch skips the warning.
        #expect((dispatch.reply == .notSent) == !dispatch.mayHaveReachedTV)
    }
}

@Test(.timeLimit(.minutes(2))) func eachHostEntryAcceptsOnlyItsOwnScript() throws {
    let files = try FixtureFiles()
    defer { files.remove() }
    let ordinary = try HostConfiguration(node: syntheticNode, script: files.ordinary, from: fixedSettings)
    #expect(ordinary.script.lastPathComponent == "operator.mjs")
    let fixed = try HostConfiguration(node: syntheticNode, script: files.fixed, from: fixedSettings, entry: .fixedRehearsal)
    #expect(fixed.script.lastPathComponent == "fixed-rehearsal.mjs")
    #expect(throws: ConfigurationError.invalidPath) {
        try HostConfiguration(node: syntheticNode, script: files.fixed, from: fixedSettings)
    }
    #expect(throws: ConfigurationError.invalidPath) {
        try HostConfiguration(node: syntheticNode, script: files.ordinary, from: fixedSettings, entry: .fixedRehearsal)
    }
    // A link with the fixed name that resolves to the ordinary entry is refused.
    #expect(throws: ConfigurationError.invalidPath) {
        try HostConfiguration(node: syntheticNode, script: files.disguised, from: fixedSettings, entry: .fixedRehearsal)
    }
}

@Test(.timeLimit(.minutes(2))) @MainActor func productionAdapterBindsNoLaunchWithoutAnInspectedTV() {
    let coordinator = PairingCoordinator(store: FixedStore(), launcher: fixedLauncher)
    let adapter = VizioPairingAdapter(coordinator: coordinator)
    #expect(adapter.fixedLaunch(for: InspectedTV(tv: alphaTV, model: "V655-G9")) == nil)
}

// MARK: Wiring

@Test(.timeLimit(.minutes(2))) @MainActor func verifiedSessionOpensOnlyTheFixedPageOnTheVerifiedTV() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    // Verification alone starts nothing.
    #expect(rig.hosts.all.isEmpty && rig.tv.targets.isEmpty && session.machine.supervised)
    let paired = PairingCopy(model: rig.model)
    #expect(paired.detail.contains("fixed launcher page") && paired.detail.contains("simulated"))

    let host = try await rig.pending(session)
    let configuration = try #require(rig.hosts.configurations.last)
    #expect(configuration.script.lastPathComponent == "fixed-rehearsal.mjs")
    #expect(configuration.environment["TV"] == alphaTV.address && configuration.environment["NAME"] == fixedName)
    #expect(Set(configuration.environment.keys) == Set(HostConfiguration.inherited + [HostConfiguration.bindingKey]))
    #expect(configuration.environment[HostConfiguration.bindingKey] == alpha.recoveryBinding)
    #expect(rig.tv.targets == [alpha] && rig.tv.launchers == [fixedLauncher])
    #expect(Copy(session: session, fixedPage: true).headline == "Opening the launcher on the TV")
    #expect(Copy(session: session).headline == "Simulating a launcher request")
    #expect(Countdown.text(remaining: .seconds(4), kind: .launch, fixedPage: true) == "4 s left to open the launcher")

    // One owner: an overlapping request is refused, never queued, and the operator is locked out.
    #expect(await rig.adapter.coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.busy))
    for action in [OperatorAction.start, .relaunch, .match, .confirmJellyfin, .acknowledge] {
        #expect(!session.allows(action))
    }
    #expect(rig.adapter.stored(alpha) == .blocked)

    rig.tv.answer(.acceptedByTV)
    try await waitUntil { host.sent == ["start", "launchAccepted"] }
    #expect(rig.model.step == .verified && rig.model.rehearsal === session)
    #expect(rig.adapter.stored(alpha) == .credential)
    host.emit(#"{"revision":2,"state":"waiting"}"#)
    try await waitUntil { session.machine.state == .waiting }
    #expect(Copy(session: session, fixedPage: true).detail.contains("does not prove the page opened"))

    // Stop before Match keeps the possible opening unresolved. Nothing retries.
    await rig.model.stop()
    #expect(host.sent == ["start", "launchAccepted", "stop"])
    #expect(session.phase == .stopped && session.notice == .launchUnresolved)
    #expect(rig.model.step == .idle && rig.model.notice == .stopped)
    try await drain()
    #expect(rig.tv.targets == [alpha] && rig.hosts.all.count == 1)
}

@Test(.timeLimit(.minutes(2)), arguments: [LauncherDispatch.uncertain, .pairingRejected, .notSent(.forgetRequired),
                  .notSent(.storageUnavailable), .notSent(.reconfirmDevice), .notSent(.unconfirmed)])
@MainActor
func terminalOutcomesRetireTheSelectionWithoutRetry(_ outcome: LauncherDispatch) async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    let host = try await rig.pending(session)
    rig.tv.answer(outcome)

    try await waitUntil { session.phase == .stopped && host.closes == 1 }
    // A possible dispatch stops without a result. A definite one is reported before Stop.
    let possible = outcome.mayHaveReachedTV
    #expect(host.sent == (possible ? ["start", "stop"] : ["start", "launchNotSent", "stop"]))
    #expect(session.notice == (possible ? .launchUnresolved : .stopped) && !session.cleanupFailed)

    let expected: (PairingStep, PairingNotice) = switch outcome {
    case .pairingRejected, .notSent(.forgetRequired): (.needsForget, .noLongerAccepted)
    case .notSent(.storageUnavailable): (.idle, .storageUnavailable)
    case .notSent(.reconfirmDevice): (.idle, .changedIdentity)
    case .uncertain: (.idle, .launchUnconfirmed)
    default: (.idle, .stopped)
    }
    try await waitUntil { rig.model.step == expected.0 }
    #expect(rig.model.notice == expected.1 && rig.model.rehearsal == nil && rig.model.pairedEndpoint == nil)
    #expect(await !rig.adapter.coordinator.isConnected)
    #expect(await rig.adapter.coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))

    // The retired session can never start again.
    #expect(!session.allows(.start))
    session.perform(.start)
    try await drain()
    #expect(rig.hosts.all.count == 1 && rig.tv.targets == [alpha])
    // Only an explicit rejection keeps the saved pairing blocked.
    #expect(rig.adapter.stored(alpha) == (outcome == .pairingRejected ? .blocked : .credential))
    #expect(rig.adapter.stored(beta) == .credential)

    if expected.0 == .needsForget {
        #expect(rig.model.canForget)
        rig.model.requestForget()
        rig.model.forget(confirmed: true)
        try await waitUntil { rig.model.step == .idle }
        #expect(rig.model.notice == .forgotten)
        #expect(rig.adapter.stored(alpha) == nil && rig.adapter.stored(beta) == .credential)
    }
    #expect(rig.tv.targets == [alpha])
}

@Test(.timeLimit(.minutes(2)), arguments: [false, true]) @MainActor
func stopOrForgetDuringDispatchStaysUncertain(forget: Bool) async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    let host = try await rig.pending(session)
    #expect(rig.adapter.stored(alpha) == .blocked)

    // The TV accepts only as the request is cancelled. That is never a success.
    if forget {
        rig.model.requestForget()
        rig.model.forget(confirmed: true)
    } else {
        rig.model.beginStop()
    }
    #expect(rig.model.rehearsal == nil && !session.allows(.start))
    try await waitUntil { rig.model.step == .idle }
    try await waitUntil { session.notice == .launchUnresolved }
    #expect(rig.model.notice == (forget ? .forgotten : .stopped))
    #expect(session.phase == .stopped && host.sent == ["start", "stop"])
    #expect(await !rig.adapter.coordinator.isConnected)
    #expect(rig.adapter.stored(alpha) == (forget ? nil : .credential))
    #expect(rig.adapter.stored(beta) == .credential)
    try await drain()
    #expect(rig.tv.targets == [alpha] && rig.hosts.all.count == 1)
}

@Test(.timeLimit(.minutes(2))) @MainActor func originalCutoffDuringDispatchIsNeverExtended() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    let host = try await rig.pending(session)
    // Ten seconds from the local Start, with the TV still silent.
    rig.clock.advance(.seconds(10))
    try await waitUntil { session.phase == .stopped && host.closes == 1 }
    // The cancelled request may have reached the TV. The warning stays and nothing retries.
    try await waitUntil { session.notice == .launchUnresolved }
    try await waitUntil { rig.model.step == .idle }
    #expect(host.sent == ["start", "stop"] && host.resultWrites.isEmpty)
    #expect(rig.model.notice == .launchUnconfirmed && rig.model.rehearsal == nil)
    #expect(await !rig.adapter.coordinator.isConnected)
    #expect(rig.adapter.stored(alpha) == .credential)
    try await drain()
    #expect(rig.tv.targets == [alpha] && rig.hosts.all.count == 1)
}

@Test(.timeLimit(.minutes(2))) @MainActor func changedIdentityCancelledPairingAndAnIndependentTV() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    // A rotated certificate never receives the saved credential.
    rig.adapter.identities[alphaTV.id] = rotatedAlpha
    try await rig.confirm(alphaTV.id)
    try await waitUntil { rig.model.step == .needsForget }
    #expect(rig.model.notice == .changedIdentity && rig.model.rehearsal == nil)
    await rig.model.stop()

    // Nor does a connection that reports a different TV from the one inspected.
    rig.adapter.identities[alphaTV.id] = alpha
    rig.adapter.connects = beta
    try await rig.confirm(alphaTV.id)
    try await waitUntil { rig.model.step == .needsForget }
    #expect(rig.model.notice == .changedIdentity && rig.model.rehearsal == nil)
    #expect(!rig.tv.log.contains("validate") && rig.adapter.stored(alpha) == .credential)

    // Forget removes only this TV's record.
    rig.model.requestForget()
    rig.model.forget(confirmed: true)
    try await waitUntil { rig.model.step == .idle }
    #expect(rig.model.notice == .forgotten)
    #expect(rig.adapter.stored(alpha) == nil && rig.adapter.stored(beta) == .credential)

    // Fresh pairing is required. Cancelling it grants nothing.
    rig.adapter.connects = nil
    try await rig.confirm(alphaTV.id)
    try await waitUntil { rig.model.step == .notPaired }
    rig.model.pair()
    try await waitUntil { rig.model.step == .enteringPIN }
    rig.model.cancel()
    try await waitUntil { rig.model.step == .idle }
    #expect(rig.model.notice == .cancelled && rig.model.rehearsal == nil)
    #expect(rig.tv.log.contains("requestPIN") && !rig.tv.log.contains("pair"))
    #expect(rig.adapter.stored(alpha) == nil && rig.hosts.all.isEmpty && rig.tv.targets.isEmpty)
    #expect(await rig.adapter.coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))

    // The independent TV verifies from its own record and opens only on itself.
    let session = try await rig.verify(betaTV.id)
    let host = try await rig.pending(session)
    #expect(rig.hosts.configurations.last?.environment["TV"] == betaTV.address)
    #expect(rig.tv.targets == [beta])
    rig.tv.answer(.acceptedByTV)
    try await waitUntil { host.sent == ["start", "launchAccepted"] }
    await rig.model.stop()
    #expect(rig.tv.targets == [beta])
}

@Test(.timeLimit(.minutes(2))) @MainActor func freshPairingThenAReplacedSelectionKeepsItsOwnBinding() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    rig.adapter.removeRecord(alpha)
    try await rig.confirm(alphaTV.id)
    try await waitUntil { rig.model.step == .notPaired }
    rig.model.pair()
    try await waitUntil { rig.model.step == .enteringPIN }
    rig.model.submitPIN(fixedPIN)
    try await waitUntil { rig.model.step == .verified }
    let first = try #require(rig.model.rehearsal)
    #expect(rig.adapter.stored(alpha) == .credential && rig.tv.targets.isEmpty)

    await rig.model.stop()
    let second = try await rig.verify(betaTV.id)
    #expect(second !== first && !first.allows(.start))
    first.perform(.start)
    // A result for the replaced session changes nothing.
    rig.model.launcherReturned(.uncertain, from: first)
    #expect(rig.model.step == .verified && rig.model.rehearsal === second)
    #expect(rig.hosts.all.isEmpty)

    let host = try await rig.pending(second)
    #expect(rig.tv.targets == [beta])
    rig.tv.answer(.uncertain)
    try await waitUntil { rig.model.step == .idle }
    #expect(rig.model.notice == .launchUnconfirmed && host.sent == ["start", "stop"])
    #expect(rig.tv.targets == [beta])
}

@Test(.timeLimit(.minutes(2))) @MainActor func modelSessionAndCallbackFormNoCycle() async throws {
    weak var model: PairingModel?
    weak var session: OperatorSession?
    do {
        let rig = try Rig()
        defer { rig.files.remove() }
        session = try await rig.verify(alphaTV.id)
        model = rig.model
        await rig.model.stop()
    }
    try await drain()
    #expect(model == nil && session == nil)
}

// MARK: Fixtures

/// Disposable entry files. Node is never run: the host channel is a fake.
private struct FixtureFiles {
    let directory: URL
    let fixed: String
    let ordinary: String
    let disguised: String

    init() throws {
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("hafatv-fixed-rehearsal-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        let link = directory.appendingPathComponent("link")
        try FileManager.default.createDirectory(at: link, withIntermediateDirectories: false)
        fixed = directory.appendingPathComponent("fixed-rehearsal.mjs").path
        ordinary = directory.appendingPathComponent("operator.mjs").path
        disguised = link.appendingPathComponent("fixed-rehearsal.mjs").path
        for path in [fixed, ordinary] {
            try Data("// synthetic\n".utf8).write(to: URL(fileURLWithPath: path))
        }
        try FileManager.default.createSymbolicLink(atPath: disguised, withDestinationPath: ordinary)
    }

    func remove() { try? FileManager.default.removeItem(at: directory) }
}

private final class FixedStore: PairingStore, @unchecked Sendable {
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

private enum Stored: Equatable { case credential, blocked }

/// The TV side of every channel. A launch waits for the test, or answers acceptance on cancellation.
@MainActor
private final class FakeTV {
    private(set) var log: [String] = []
    private(set) var targets: [Target] = []
    private(set) var launchers: [FixedLauncher] = []
    private var pending: CheckedContinuation<LauncherDispatch, Never>?
    var waiting: Bool { pending != nil }
    var holdBeforeClaim = false
    var inPreflight = false

    func prepare() async {
        guard holdBeforeClaim else { return }
        inPreflight = true
        defer { inPreflight = false }
        let end = ContinuousClock.now + .seconds(5)
        while !Task.isCancelled && holdBeforeClaim && ContinuousClock.now < end {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    func note(_ call: String) { log.append(call) }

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

    /// Closing the peer ends an outstanding request. The coordinator treats it as interrupted.
    func closed() { answer(.acceptedByTV) }
}

private final class FakeChannel: LauncherChannel, @unchecked Sendable {
    private let reported: Target
    private let tv: FakeTV

    init(_ reported: Target, tv: FakeTV) {
        self.reported = reported
        self.tv = tv
    }

    func identity() async throws -> Target {
        await tv.note("identity")
        return reported
    }

    func requestPIN(clientID: UUID, name: String, boundTo: Target) async throws {
        #expect(boundTo == reported && name == "Hafa TV")
        await tv.note("requestPIN")
    }

    func pair(pin: PIN, boundTo: Target) async throws -> PairingToken {
        #expect(boundTo == reported && pin.digits == fixedPIN)
        await tv.note("pair")
        return try PairingToken(bytes: token(for: reported))
    }

    func validate(token presented: PairingToken, boundTo: Target) async throws -> Validation {
        #expect(boundTo == reported)
        await tv.note("validate")
        return presented.bytes == token(for: reported) ? .accepted : .explicitlyRejected
    }

    func close() async {
        await tv.note("close")
        await tv.closed()
    }

    func openLauncher(_ launcher: FixedLauncher, boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        await tv.prepare()
        guard window.claim() else { return .notSent(.unavailable) }
        #expect(target == reported)
        return await tv.open(launcher, on: target)
    }
}

/// The real coordinator behind synthetic discovery. Binds launches as VizioPairingAdapter does.
@MainActor
private final class FixedAdapter: FixedLaunchAdapter {
    let tv: FakeTV
    let coordinator: PairingCoordinator
    private let store = FixedStore()
    var identities: [Int: Target] = [alphaTV.id: alpha, betaTV.id: beta]
    var firstTV = alphaTV
    var connects: Target?
    private var inspected: (id: UUID, target: Target)?

    init(tv: FakeTV) throws {
        self.tv = tv
        coordinator = PairingCoordinator(store: store, launcher: fixedLauncher)
        for target in [alpha, beta] {
            try store.insert(Record(account: target.account, model: target.model, leafSHA256: target.leafSHA256,
                                    clientID: UUID(), token: token(for: target)))
        }
    }

    func stored(_ target: Target) -> Stored? {
        switch try? store.read(target.account) {
        case .credential?: .credential
        case .blocked?: .blocked
        case nil: nil
        }
    }

    func removeRecord(_ target: Target) { try? store.delete(target.account) }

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
        try await coordinator.resume(selected: target, peer: FakeChannel(connects ?? target, tv: tv))
    }

    func pair(_ selected: InspectedTV, confirmed: Bool, pin: @escaping @Sendable () async throws -> PIN) async throws {
        let target = try current(selected)
        try await coordinator.pair(selected: target, confirmed: confirmed,
                                   peer: FakeChannel(connects ?? target, tv: tv), pin: pin)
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

/// Records each child's configuration. The child is a scripted fake.
private final class FakeHost: HostChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<HostOutput>.Continuation?
    private var lines: [String] = []
    private var closeCount = 0
    let exitedCleanly = true
    var sent: [String] { lock.withLock { lines } }
    var resultWrites: [String] { sent.filter { $0 == "launchAccepted" || $0 == "launchNotSent" } }
    var closes: Int { lock.withLock { closeCount } }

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
            closeCount += 1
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
private final class FixedClock {
    private(set) var now = ContinuousClock.now
    func advance(_ duration: Duration) { now += duration }
}

@MainActor
private final class Rig {
    let files: FixtureFiles
    let clock: FixedClock
    let tv: FakeTV
    let adapter: FixedAdapter
    let hosts: Hosts
    let model: PairingModel

    init(settings: [String: String] = fixedSettings) throws {
        let tv = FakeTV(), hosts = Hosts(), clock = FixedClock()
        let adapter = try FixedAdapter(tv: tv)
        let files = try FixtureFiles()
        guard let setup = FixedRehearsalSetup(flag: true, signed: { true }, node: syntheticNode,
                                              script: URL(fileURLWithPath: files.fixed),
                                              environment: settings) else {
            files.remove()
            throw FixedTimeout.setup
        }
        self.tv = tv
        self.clock = clock
        self.hosts = hosts
        self.adapter = adapter
        self.files = files
        model = FixedRehearsal.model(setup: setup, adapter: adapter, open: { hosts.open($0) }, now: { clock.now })
        #expect(model.isAuthorized && model.step == .idle && model.presentation == .fixedRehearsal)
    }

    /// Explicit search, selection, inspection and confirmation.
    func confirm(_ id: Int) async throws {
        model.search()
        try await waitUntil { model.step == .choosing }
        model.select(id)
        model.inspect()
        try await waitUntil { model.step == .confirming }
        model.confirm()
    }

    func verify(_ id: Int) async throws -> OperatorSession {
        try await confirm(id)
        try await waitUntil { model.step == .verified }
        return try #require(model.rehearsal)
    }

    /// Start, the idle snapshot and Node's launchPending. The TV holds one open request.
    func pending(_ session: OperatorSession) async throws -> FakeHost {
        let before = tv.targets.count
        try #require(session.allows(.start))
        session.perform(.start)
        let host = try #require(hosts.all.last)
        host.emit(#"{"revision":0,"state":"idle"}"#)
        try await waitUntil { host.sent == ["start"] }
        host.emit(#"{"revision":1,"state":"launchPending"}"#)
        try await waitUntil { tv.waiting && tv.targets.count == before + 1 }
        #expect(session.machine.state == .launchPending)
        return host
    }
}

/// The real fixed-page trial runs over HostProcess pipes with a synthetic signed viewer.
@Test(.enabled(if: journeyNode != nil), .timeLimit(.minutes(1))) @MainActor
func fixedPagePipeRequiresMatchAndEndsWithOnlyASimulation() async throws {
    let files = try FixtureFiles()
    defer { files.remove() }
    let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Fixtures/fixed/fixed-rehearsal.mjs")
    var settings = fixedSettings
    settings["HOME"] = files.directory.path
    let node = try #require(journeyNode)
    let setup = try #require(FixedRehearsalSetup(flag: true, signed: { true }, node: node,
                                                 script: script, environment: settings))
    let tv = FakeTV(), clock = FixedClock()
    let adapter = try FixedAdapter(tv: tv)
    let model = FixedRehearsal.model(setup: setup, adapter: adapter, now: { clock.now })
    do {
        model.search()
        try await waitUntil { model.step == .choosing }
        model.select(alphaTV.id)
        model.inspect()
        try await waitUntil { model.step == .confirming }
        model.confirm()
        try await waitUntil { model.step == .verified }
        let session = try #require(model.rehearsal)
        session.perform(.start)
        try await waitUntil(.seconds(8)) { tv.waiting }
        tv.answer(.acceptedByTV)
        try await waitUntil { session.machine.state == .comparing }
        #expect(!session.allows(.match))
        #expect(Countdown.kind(.waiting, fixedPage: true) == .launch)
        #expect(Countdown.kind(.comparing, fixedPage: true) == .match)
        clock.advance(.seconds(25))
        try #require(session.allows(.match))
        session.perform(.match)
        try await waitUntil { session.machine.state == .selected }
        #expect(session.machine.event?.tile == .jellyfin)
        #expect(!session.allows(.confirmJellyfin) && session.allows(.relaunch))
        #expect(tv.targets == [alpha] && tv.launchers == [fixedLauncher])
        await model.stop()
        #expect(!session.cleanupFailed && session.phase == .stopped)
    } catch {
        await model.stop()
        throw error
    }
}


@Test(.timeLimit(.minutes(2))) @MainActor func fixedJournalIgnoresLaunchEnvironmentHome() throws {
    let settings = try #require(FixedRehearsal.accountSettings(fixedSettings))
    let account = try PairingOwnership.accountHome()
    let matches = settings["HOME"] == account.path
    #expect(matches)
    #expect(settings["HOME"] != fixedSettings["HOME"])
}

@Test(.timeLimit(.minutes(2))) func acknowledgmentWarnsAboutDelayedDelivery() {
    for text in [Copy.acknowledgment, Copy.acknowledged] {
        #expect(text.contains("earlier request may still arrive"))
        #expect(text.contains("no new request"))
    }
}

@Test(.timeLimit(.minutes(2)), arguments: [true, false]) @MainActor
func preflightCancellationProvesNoDispatch(atDeadline: Bool) async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    rig.tv.holdBeforeClaim = true
    session.perform(.start)
    let host = try #require(rig.hosts.all.last)
    host.emit(#"{"revision":0,"state":"idle"}"#)
    try await waitUntil { host.sent == ["start"] }
    host.emit(#"{"revision":1,"state":"launchPending"}"#)
    try await waitUntil { rig.tv.inPreflight }
    if atDeadline {
        rig.clock.advance(.seconds(10))
        session.tick()
    } else {
        await rig.model.stop()
    }
    try await waitUntil { session.phase == .stopped }
    #expect(session.notice == (atDeadline ? .launcherUnavailable : .stopped))
    #expect(host.sent == ["start", "stopBeforeLaunch"])
    #expect(rig.tv.targets.isEmpty && rig.adapter.stored(alpha) == .credential)
    await rig.model.stop()
}

// MARK: Recovery binding

@Test(.timeLimit(.minutes(2))) func recoveryBindingIsOpaqueDomainSeparatedAndFollowsOnlyTheIdentity() throws {
    let binding = alpha.recoveryBinding
    #expect(binding.utf8.count == 64 && binding.allSatisfy { "0123456789abcdef".contains($0) })
    #expect(binding != beta.recoveryBinding && binding != alpha.account && !binding.contains(alpha.stableID))
    // The address is never part of it. A rotated certificate keeps it but is refused before any session.
    #expect(binding == rotatedAlpha.recoveryBinding)
}

@Test(.timeLimit(.minutes(2))) func onlySupervisedEntriesTakeAWellFormedBindingAndNeverInheritOne() throws {
    let files = try FixtureFiles()
    defer { files.remove() }
    var inherited = fixedSettings
    inherited[HostConfiguration.bindingKey] = beta.recoveryBinding
    let fixed = try HostConfiguration(node: syntheticNode, script: files.fixed, from: inherited, entry: .fixedRehearsal)
    #expect(fixed.environment[HostConfiguration.bindingKey] == nil)
    let bound = try #require(fixed.bound(to: alpha.recoveryBinding))
    #expect(bound.environment[HostConfiguration.bindingKey] == alpha.recoveryBinding)
    #expect(Set(bound.environment.keys) == Set(HostConfiguration.inherited + [HostConfiguration.bindingKey]))
    let ordinary = try HostConfiguration(node: syntheticNode, script: files.ordinary, from: fixedSettings)
    #expect(ordinary.bound(to: alpha.recoveryBinding) == nil)
    for bad in ["", alpha.recoveryBinding.uppercased(), String(alpha.recoveryBinding.dropLast()),
                alpha.recoveryBinding + "0", alpha.stableID, alpha.account + " "] {
        #expect(fixed.bound(to: bad) == nil, "\(bad.count)")
    }
    let setup = try #require(FixedRehearsalSetup(flag: true, signed: { true }, node: syntheticNode,
                                                 script: URL(fileURLWithPath: files.fixed), environment: inherited))
    #expect(setup.settings[HostConfiguration.bindingKey] == nil)
}

@Test(.timeLimit(.minutes(2))) @MainActor func eachVerifiedSessionCarriesOnlyItsOwnTVBinding() async throws {
    var inherited = fixedSettings
    inherited[HostConfiguration.bindingKey] = beta.recoveryBinding
    let rig = try Rig(settings: inherited)
    defer { rig.files.remove() }
    let first = try await rig.verify(alphaTV.id)
    _ = try await rig.pending(first)
    #expect(rig.hosts.configurations.last?.environment[HostConfiguration.bindingKey] == alpha.recoveryBinding)
    await rig.model.stop()

    // The same TV at a changed address keeps its binding. The address only reaches TV.
    let moved = DiscoveredTV(id: alphaTV.id, address: "192.0.2.23", port: 7345)
    rig.adapter.firstTV = moved
    let again = try await rig.verify(moved.id)
    _ = try await rig.pending(again)
    #expect(rig.hosts.configurations.last?.environment["TV"] == moved.address)
    #expect(rig.hosts.configurations.last?.environment[HostConfiguration.bindingKey] == alpha.recoveryBinding)
    await rig.model.stop()

    let other = try await rig.verify(betaTV.id)
    _ = try await rig.pending(other)
    #expect(rig.hosts.configurations.last?.environment[HostConfiguration.bindingKey] == beta.recoveryBinding)
    await rig.model.stop()
    #expect(rig.hosts.configurations.count == 3)
    // No identity or Keychain account ever reaches a child.
    for configuration in rig.hosts.configurations {
        for value in configuration.environment.values {
            for target in [alpha, beta] {
                #expect(!value.contains(target.stableID) && value != target.account)
            }
        }
    }
}

@Test(.timeLimit(.minutes(2))) @MainActor func anotherTVsWarningOffersNoAcknowledgmentAndSaysWhatToDo() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(betaTV.id)
    session.perform(.start)
    let host = try #require(rig.hosts.all.last)
    host.emit(#"{"revision":0,"state":"warning","set":"other"}"#)
    try await waitUntil { session.machine.state == .warning }
    #expect(session.notice == .recoveredWarning && session.machine.event?.set == .other)
    for action in [OperatorAction.start, .relaunch, .match, .confirmJellyfin, .acknowledge] {
        #expect(!session.allows(action))
    }
    #expect(session.allows(.stop))
    session.perform(.acknowledge)
    try await drain()
    #expect(host.sent.isEmpty)
    for page in [OperatorPage.fixedPage, .jellyfin] {
        let copy = Copy(session: session, page: page)
        #expect(copy.headline == "Unconfirmed result on another TV")
        for phrase in ["Checking this TV cannot clear it", "may still arrive", "select the TV that had the opening",
                       "Pair it again if it was forgotten"] {
            #expect(copy.detail.contains(phrase), "\(phrase)")
        }
    }
    await rig.model.stop()
    #expect(rig.tv.targets.isEmpty && host.sent == ["stop"])
}

@Test(.timeLimit(.minutes(2))) @MainActor func anUnknownTVWarningNeedsTheExplicitOriginalTVAcknowledgment() async throws {
    let rig = try Rig()
    defer { rig.files.remove() }
    let session = try await rig.verify(alphaTV.id)
    session.perform(.start)
    let host = try #require(rig.hosts.all.last)
    host.emit(#"{"revision":0,"state":"warning","set":"unknown"}"#)
    try await waitUntil { session.machine.state == .warning }
    #expect(!session.allows(.start) && !session.allows(.relaunch) && session.allows(.acknowledge))
    let copy = Copy(session: session, page: .fixedPage)
    #expect(copy.headline == "Unconfirmed result, TV unknown")
    #expect(copy.detail.contains("Check the TV that had the earlier opening") && copy.detail.contains("may still arrive"))
    session.perform(.acknowledge)
    try await waitUntil { host.sent == ["acknowledge"] }
    host.emit(#"{"revision":1,"state":"acknowledged"}"#)
    try await waitUntil { session.machine.state == .acknowledged }
    // Acknowledgment sent nothing to the TV. Only a separate Start can open the launcher.
    #expect(rig.tv.targets.isEmpty && session.allows(.start))
    await rig.model.stop()
}

@Test(.timeLimit(.minutes(2))) func supervisedAcknowledgmentNamesTheOriginalTVAndLateArrival() {
    for set in [WarningSet.selected, .unknown] {
        #expect(Copy.acknowledgmentDetail(set).contains("may still arrive later"))
        #expect(Copy.acknowledgmentDetail(set).contains("no new request"))
    }
    #expect(Copy.acknowledgeLabel(.selected).contains("this TV, which had the opening"))
    #expect(Copy.acknowledgeLabel(.unknown).contains("the TV that had the earlier opening"))
    // The original rehearsal keeps its wording.
    #expect(Copy.acknowledgeLabel(nil) == "I checked the TV · Acknowledge")
    #expect(Copy.acknowledgmentDetail(nil) == Copy.acknowledgment)
}
