import AppKit
@testable import HafaTVOperator
import Foundation
import HafaTVPairing
import Testing
@testable import HafaTVOperatorPairing

// Documentation-range addresses and a synthetic PIN only.
private let tvA = DiscoveredTV(id: 0, address: "192.0.2.10", port: 7345)
private let tvB = DiscoveredTV(id: 1, address: "192.0.2.11", port: 7345)
private let syntheticPIN = "0000"
private enum Offline: Error { case offline }

@MainActor
private final class FakeAdapter: PairingAdapter {
    var calls: [String] = []
    var found = [tvA, tvB]
    var errors: [String: any Error] = [:]
    var hold: Set<String> = []
    var ignoresCancel = false
    var receivedPIN: String?
    private var held: [String: CheckedContinuation<Void, any Error>] = [:]

    func isHeld(_ name: String) -> Bool { held[name] != nil }
    func release(_ name: String) { held.removeValue(forKey: name)?.resume() }

    private func pause(_ name: String) async throws {
        guard hold.contains(name) else { return }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { held[name] = $0 }
        } onCancel: {
            Task { @MainActor in
                guard !self.ignoresCancel else { return }
                self.held.removeValue(forKey: name)?.resume(throwing: CancellationError())
            }
        }
    }

    private func finish(_ name: String) throws {
        if let error = errors[name] { throw error }
    }

    func search() async throws -> [DiscoveredTV] {
        calls.append("search")
        try await pause("search")
        try finish("search")
        return found
    }

    func inspect(_ tv: DiscoveredTV) async throws -> InspectedTV {
        calls.append("inspect")
        try await pause("inspect")
        try finish("inspect")
        return InspectedTV(tv: tv, model: "V655-G9")
    }

    func resume(_ tv: InspectedTV) async throws {
        calls.append("resume")
        try await pause("resume")
        try finish("resume")
    }

    func pair(_ tv: InspectedTV, confirmed: Bool, pin: @escaping @Sendable () async throws -> PIN) async throws {
        #expect(confirmed)
        calls.append("pair")
        try await pause("request")
        let entered = try await pin()
        receivedPIN = entered.digits
        calls.append("sent")
        try await pause("validate")
        try finish("pair")
    }

    func stop() async { calls.append("stop") }

    func forget(_ tv: InspectedTV) async throws {
        calls.append("forget")
        try await pause("forget")
        try finish("forget")
    }
}

@MainActor
private func until(_ condition: @MainActor () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(2)
    while !condition() {
        guard ContinuousClock.now < end else { throw Offline.offline }
        await Task.yield()
    }
}

@MainActor
private func reach(_ step: PairingStep, _ model: PairingModel) async throws {
    try await until { model.step == step }
}

@MainActor
private func confirmed(_ model: PairingModel, select tv: DiscoveredTV = tvA) async throws {
    model.search()
    try await reach(.choosing, model)
    model.select(tv.id)
    model.inspect()
    try await reach(.confirming, model)
}

@MainActor
private func paired(_ fake: FakeAdapter) async throws -> PairingModel {
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    try await confirmed(model)
    model.confirm()
    try await reach(.verified, model)
    return model
}

@Test(.timeLimit(.minutes(2))) @MainActor func gateIsClosedByDefault() async {
    let fake = FakeAdapter()
    let model = PairingModel(adapter: fake)
    #expect(model.step == .off && !model.isAuthorized)
    model.search()
    model.select(tvA.id)
    model.inspect()
    model.confirm()
    model.pair()
    model.submitPIN(syntheticPIN)
    model.requestForget()
    model.forget(confirmed: true)
    await model.cancel()?.value
    await model.deactivate()?.value
    await model.stop()
    #expect(model.step == .off)
    #expect(fake.calls.isEmpty)
    #expect(!model.canSearch && !model.canStop && model.pairedEndpoint == nil)
}

@Test(.timeLimit(.minutes(2))) @MainActor func nothingStartsWithoutSearch() async {
    let fake = FakeAdapter()
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    await model.deactivate()?.value
    await model.stop()
    model.inspect()
    model.confirm()
    model.pair()
    #expect(model.step == .idle && model.notice == nil)
    #expect(fake.calls.isEmpty)
}

@Test(.timeLimit(.minutes(2))) @MainActor func firstPairingNeedsSelectionConfirmationAndPIN() async throws {
    let fake = FakeAdapter()
    fake.found = [tvB]
    fake.errors["resume"] = PairingFailure.missingPairing
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    model.search()
    try await reach(.choosing, model)
    // A single result still needs an explicit choice.
    #expect(!model.canInspect && model.selection == nil)
    model.inspect()
    model.select(tvA.id)
    #expect(model.selection == nil)
    model.select(tvB.id)
    model.inspect()
    try await reach(.confirming, model)
    #expect(fake.calls == ["search", "inspect"])
    model.pair()
    #expect(model.step == .confirming)
    model.confirm()
    try await reach(.notPaired, model)
    #expect(model.pairedEndpoint == nil && !model.isVerified)
    fake.hold = ["request"]
    model.pair()
    try await until { fake.isHeld("request") }
    model.submitPIN(syntheticPIN)
    #expect(model.step == .requestingPIN)
    fake.release("request")
    try await reach(.enteringPIN, model)
    model.submitPIN("12a")
    #expect(model.notice == .wrongPIN && model.step == .enteringPIN)
    #expect(!fake.calls.contains("sent"))
    model.submitPIN(syntheticPIN)
    try await reach(.verified, model)
    #expect(fake.receivedPIN == syntheticPIN)
    #expect(fake.calls == ["search", "inspect", "resume", "pair", "sent"])
    #expect(model.notice == nil)
    #expect(model.pairedEndpoint == PairedEndpoint(address: tvB.address, port: tvB.port))
}

@Test(.timeLimit(.minutes(2))) @MainActor func savedPairingResumesWithoutPIN() async throws {
    let fake = FakeAdapter()
    let model = try await paired(fake)
    #expect(fake.calls == ["search", "inspect", "resume"])
    #expect(model.pairedEndpoint?.address == tvA.address)
    await model.stop()
    #expect(model.step == .idle && model.notice == .stopped)
    #expect(model.pairedEndpoint == nil && model.candidates.isEmpty && model.inspected == nil)
    #expect(fake.calls.last == "stop")
}

@Test(.timeLimit(.minutes(2))) @MainActor func cancellingPINEntrySendsNothing() async throws {
    let fake = FakeAdapter()
    fake.errors["resume"] = PairingFailure.missingPairing
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    try await confirmed(model)
    model.confirm()
    try await reach(.notPaired, model)
    model.pair()
    try await reach(.enteringPIN, model)
    await model.cancel()?.value
    #expect(model.step == .idle && model.notice == .cancelled)
    #expect(fake.receivedPIN == nil && !fake.calls.contains("sent"))
    #expect(fake.calls.last == "stop")
    model.submitPIN(syntheticPIN)
    #expect(fake.receivedPIN == nil && model.step == .idle)
}

@Test(.timeLimit(.minutes(2))) @MainActor func stopWaitsForLateWorkAndDropsItsResult() async throws {
    let fake = FakeAdapter()
    fake.hold = ["resume"]
    fake.ignoresCancel = true
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    try await confirmed(model)
    model.confirm()
    try await until { fake.isHeld("resume") }
    let stopping = Task { await model.stop() }
    try await reach(.stopping, model)
    let second = Task { await model.stop() }
    await Task.yield()
    #expect(model.step == .stopping)
    fake.release("resume")
    await stopping.value
    await second.value
    #expect(model.step == .idle && model.notice == .stopped && !model.isVerified)
    #expect(fake.calls.filter { $0 == "stop" }.count == 1)
}

@Test(.timeLimit(.minutes(2))) @MainActor func deactivationEndsUnverifiedWorkOnly() async throws {
    let fake = FakeAdapter()
    fake.hold = ["search"]
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    model.search()
    try await until { fake.isHeld("search") }
    await model.deactivate()?.value
    #expect(model.step == .idle && model.notice == .deactivated && model.candidates.isEmpty)
    #expect(fake.calls == ["search", "stop"])

    let chosen = PairingModel(adapter: FakeAdapter(), locallyAuthorized: true)
    try await confirmed(chosen)
    await chosen.deactivate()?.value
    #expect(chosen.step == .idle && chosen.inspected == nil)

    let verified = try await paired(FakeAdapter())
    await verified.deactivate()?.value
    #expect(verified.isVerified && verified.pairedEndpoint != nil)
}

@Test(.timeLimit(.minutes(2))) @MainActor func forgetNeedsExplicitConfirmation() async throws {
    let fake = FakeAdapter()
    let model = try await paired(fake)
    model.forget(confirmed: true)
    model.requestForget()
    #expect(model.confirmingForget)
    model.forget(confirmed: false)
    #expect(!model.confirmingForget && model.isVerified && !fake.calls.contains("forget"))
    model.requestForget()
    model.dismissForget()
    model.forget(confirmed: true)
    #expect(!fake.calls.contains("forget"))
    model.requestForget()
    model.forget(confirmed: true)
    try await reach(.idle, model)
    #expect(model.notice == .forgotten && fake.calls.last == "forget")
    #expect(model.pairedEndpoint == nil && model.inspected == nil)
}

@Test(.timeLimit(.minutes(2))) @MainActor func deletionFailureIsReportedEvenThroughStop() async throws {
    let fake = FakeAdapter()
    fake.errors["forget"] = PairingFailure.deletionFailed
    fake.hold = ["forget"]
    let model = try await paired(fake)
    model.requestForget()
    model.forget(confirmed: true)
    try await until { fake.isHeld("forget") }
    let stopping = Task { await model.stop() }
    await Task.yield()
    fake.release("forget")
    await stopping.value
    #expect(model.step == .needsForget && model.notice == .deletionFailed)
    #expect(model.canForget && model.inspected != nil && !model.isVerified)
    fake.errors["forget"] = nil
    fake.hold = []
    model.requestForget()
    model.forget(confirmed: true)
    try await reach(.idle, model)
    #expect(model.notice == .forgotten)
}

@Test(.timeLimit(.minutes(2))) @MainActor func failuresMapToFixedGuidance() async throws {
    let cases: [(String, any Error, PairingStep, PairingNotice)] = [
        ("resume", PairingFailure.forgetRequired, .needsForget, .noLongerAccepted),
        ("resume", PairingFailure.reconfirmDevice, .needsForget, .changedIdentity),
        ("resume", PairingFailure.unavailable, .idle, .unreachable),
        ("resume", Offline.offline, .idle, .unreachable),
        ("resume", PairingFailure.storageUnavailable, .idle, .storageUnavailable),
        ("resume", PairingFailure.busy, .idle, .busy),
        ("inspect", PairingFailure.reconfirmDevice, .idle, .unverified),
        ("inspect", PairingFailure.unavailable, .idle, .unreachable),
        ("search", PairingFailure.unavailable, .idle, .searchFailed),
    ]
    for (stage, error, step, notice) in cases {
        let fake = FakeAdapter()
        fake.errors[stage] = error
        let model = PairingModel(adapter: fake, locallyAuthorized: true)
        model.search()
        if stage != "search" {
            try await reach(.choosing, model)
            model.select(tvA.id)
            model.inspect()
        }
        if stage == "resume" {
            try await reach(.confirming, model)
            model.confirm()
        }
        try await until { model.notice != nil }
        #expect(model.step == step, "\(stage) \(error)")
        #expect(model.notice == notice, "\(stage) \(error)")
        #expect(model.pairedEndpoint == nil)
        #expect(model.canForget == (step == .needsForget))
    }

    let empty = FakeAdapter()
    empty.found = []
    let model = PairingModel(adapter: empty, locallyAuthorized: true)
    model.search()
    try await until { model.notice != nil }
    #expect(model.step == .idle && model.notice == .noneFound)
}

@Test(.timeLimit(.minutes(2))) @MainActor func rejectedPINAllowsOnlyAFreshExplicitAttempt() async throws {
    let fake = FakeAdapter()
    fake.errors["resume"] = PairingFailure.missingPairing
    fake.errors["pair"] = PairingFailure.pairingRejected
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    try await confirmed(model)
    model.confirm()
    try await reach(.notPaired, model)
    model.pair()
    try await reach(.enteringPIN, model)
    model.submitPIN(syntheticPIN)
    try await until { model.notice == .pinRejected }
    #expect(model.step == .notPaired && !model.isVerified)
    #expect(fake.calls.filter { $0 == "pair" }.count == 1)
}

@Test(.timeLimit(.minutes(2))) func privateValuesStayPrivate() {
    let inspected = InspectedTV(tv: tvA, model: "V655-G9")
    let endpoint = PairedEndpoint(address: tvA.address, port: tvA.port)
    for value: any PrivateValue in [tvA, inspected, endpoint] {
        #expect(String(describing: value) == "[private]")
        #expect(String(reflecting: value) == "[private]")
        #expect(Mirror(reflecting: value).children.isEmpty)
    }
    let notices: [PairingNotice] = [.noneFound, .searchFailed, .unreachable, .busy, .unverified, .changedIdentity,
                                    .pinRejected, .wrongPIN, .noLongerAccepted, .storageUnavailable, .cancelled,
                                    .stopped, .deactivated, .interruptedVerification, .forgotten, .deletionFailed]
    for notice in notices {
        let text = PairingCopy.text(notice)
        #expect(!text.contains("192.0.2") && !text.contains(syntheticPIN))
    }
}

@Test(.timeLimit(.minutes(2))) @MainActor func productionAdapterRefusesUndiscoveredTargets() async {
    let adapter = VizioPairingAdapter(coordinator: PairingCoordinator())
    let stranger = InspectedTV(tv: tvA, model: "V655-G9")
    await #expect(throws: PairingFailure.reconfirmDevice) { try await adapter.inspect(tvA) }
    await #expect(throws: PairingFailure.reconfirmDevice) { try await adapter.resume(stranger) }
    await #expect(throws: PairingFailure.reconfirmDevice) {
        try await adapter.pair(stranger, confirmed: true) { try PIN(syntheticPIN) }
    }
    await #expect(throws: PairingFailure.reconfirmDevice) { try await adapter.forget(stranger) }
    await adapter.stop()
    await adapter.stop()
}

private final class WaitingHost: HostChannel {
    let exitedCleanly = true
    func launch() throws -> AsyncStream<HostOutput> { AsyncStream { _ in } }
    func send(_ line: Data) -> Bool { true }
    func close() async {}
}

@Test(.timeLimit(.minutes(2)), arguments: [true, false]) @MainActor
func rehearsalFollowsVerifiedSelectionAndClosesFirst(forget: Bool) async throws {
    let fake = FakeAdapter()
    let unused = URL(fileURLWithPath: "/unused")
    let config = HostConfiguration(node: unused, script: unused, environment: [:])
    let child = OperatorSession(configuration: config, open: { _ in WaitingHost() })
    var addresses: [String] = []
    let model = PairingModel(adapter: fake, locallyAuthorized: true) { endpoint in
        addresses.append(endpoint.address)
        return child
    }
    if forget { fake.errors["resume"] = PairingFailure.missingPairing }
    try await confirmed(model, select: tvB)
    #expect(addresses.isEmpty && model.rehearsal == nil)
    model.confirm()
    if forget {
        try await reach(.notPaired, model)
        model.pair()
        try await reach(.enteringPIN, model)
        #expect(addresses.isEmpty)
        model.submitPIN(syntheticPIN)
    }
    try await reach(.verified, model)
    #expect(addresses == [tvB.address] && model.rehearsal === child)
    child.perform(.start)
    #expect(child.phase == .launching)
    if forget {
        fake.hold.insert("forget")
        model.requestForget()
        model.forget(confirmed: true)
        try await until { fake.isHeld("forget") }
        #expect(model.rehearsal == nil && child.phase == .stopped)
        fake.release("forget")
        try await reach(.idle, model)
    } else {
        await model.stop()
    }
    #expect(model.rehearsal == nil && child.phase == .stopped && model.pairedEndpoint == nil)
}

@Test(.timeLimit(.minutes(2)), arguments: [true, false]) @MainActor
func interruptedVerificationCannotOpenARehearsal(cancel: Bool) async throws {
    let fake = FakeAdapter()
    fake.errors["resume"] = PairingFailure.missingPairing
    fake.hold = ["validate"]
    fake.ignoresCancel = true
    var created = false
    let model = PairingModel(adapter: fake, locallyAuthorized: true) { _ in
        created = true
        return nil
    }
    try await confirmed(model)
    model.confirm()
    try await reach(.notPaired, model)
    model.pair()
    try await reach(.enteringPIN, model)
    model.submitPIN(syntheticPIN)
    try await until { fake.isHeld("validate") }
    // The peer can finish saving before the model receives the result.
    fake.release("validate")
    let cleanup = cancel ? model.cancel() : model.deactivate()
    #expect(model.step == .stopping)
    await cleanup?.value
    #expect(!created && model.pairedEndpoint == nil && model.step == .idle)
    #expect(model.notice == .interruptedVerification)
    #expect(PairingCopy.text(.interruptedVerification).contains("may have saved"))
    #expect(!fake.calls.contains("forget"))
}

@Test(.timeLimit(.minutes(2)), arguments: [NSWindow.didResignKeyNotification, NSWindow.willMiniaturizeNotification])
@MainActor func onlyThePanelWindowCancelsPIN(_ notification: Notification.Name) async throws {
    let fake = FakeAdapter()
    fake.errors["resume"] = PairingFailure.missingPairing
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    let focus = PairingFocus()
    focus.model = model
    let old = NSObject(), current = NSObject()
    focus.observe(old)
    focus.observe(current)
    try await confirmed(model)
    model.confirm()
    try await reach(.notPaired, model)
    model.pair()
    try await reach(.enteringPIN, model)
    NotificationCenter.default.post(name: notification, object: old)
    #expect(model.step == .enteringPIN)
    NotificationCenter.default.post(name: notification, object: current)
    #expect(model.step == .stopping)
    model.submitPIN(syntheticPIN)
    try await reach(.idle, model)
    #expect(fake.receivedPIN == nil && model.notice == .deactivated)
    focus.observe(nil)
}

@Test(.timeLimit(.minutes(2))) @MainActor func forgetConfirmationExcludesPINAndCannotSurviveFocusLoss() async throws {
    let fake = FakeAdapter()
    fake.errors["resume"] = PairingFailure.missingPairing
    let model = PairingModel(adapter: fake, locallyAuthorized: true)
    try await confirmed(model)
    model.confirm()
    try await reach(.notPaired, model)
    model.requestForget()
    model.pair()
    #expect(model.step == .notPaired && model.confirmingForget)
    await model.deactivate()?.value
    model.forget(confirmed: true)
    #expect(!model.confirmingForget && model.step == .idle)
    #expect(!fake.calls.contains("pair") && !fake.calls.contains("forget"))
}

@Test(.timeLimit(.minutes(2))) @MainActor func closingPanelImmediatelyEndsVerifiedSessionAndQuitJoins() async throws {
    let fake = FakeAdapter()
    let model = try await paired(fake)
    let focus = PairingFocus()
    focus.model = model
    let window = NSObject()
    focus.observe(window)
    model.requestForget()
    NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: window)
    #expect(model.isVerified && !model.confirmingForget)
    model.forget(confirmed: true)
    NotificationCenter.default.post(name: NSWindow.willCloseNotification, object: window)
    #expect(model.step == .stopping && model.pairedEndpoint == nil)
    model.beginStop()
    await model.stop()
    #expect(model.step == .idle && !fake.calls.contains("forget"))
    #expect(fake.calls.filter { $0 == "stop" }.count == 1)
    focus.observe(nil)
}
