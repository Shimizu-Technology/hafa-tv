import Foundation
@testable import HafaTVOperator
@testable import HafaTVPairing
import Testing
@testable import HafaTVOperatorPairing

// Synthetic identities only. Each record lives in an in-memory store, never the Keychain.
private let alpha = try! Target(stableID: "synthetic-journey-A", model: "V655-G9", leafSHA256: Data(repeating: 1, count: 32))
private let beta = try! Target(stableID: "synthetic-journey-B", model: "V655-G9", leafSHA256: Data(repeating: 3, count: 32))
private let rotatedAlpha = try! Target(stableID: alpha.stableID, model: "V655-G9", leafSHA256: Data(repeating: 2, count: 32))
private let fixedLauncher = try! FixedLauncher(host: "launcher.example.test")

private func syntheticToken(for target: Target) -> Data {
    Data("fixture-\(target.stableID)".utf8)
}

/// The combined journey with the real PairingCoordinator between the session and the TV.
/// Every launchPending reaches `openLauncher` through a fake LauncherChannel. Same opt-in.
@Suite(.enabled(if: journeyNode != nil, "Set HAFATV_E2E_NODE to an absolute Node 22.13+ path"))
struct CoordinatorJourneyTests {
    @Test(.timeLimit(.minutes(1)), arguments: [LauncherDispatch.notSent(.unavailable), .uncertain, .pairingRejected])
    @MainActor
    func coordinatorOutcomesNeverRetry(_ outcome: LauncherDispatch) async throws {
        try await withCoordinatorJourney { journey, tv in
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            try journey.start(session)
            let host = try #require(journey.children.latest)
            _ = try await journey.launchPending(session, call: 1)
            // One owner: a second dispatch is refused while the first is unanswered.
            var overlap: LauncherDispatch?
            let duplicate = Task { @MainActor in
                overlap = await tv.coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10)))
            }
            // Never await an erroneously queued call while holding its predecessor.
            guard await journeyUntil(.seconds(2), { overlap != nil }) else {
                duplicate.cancel()
                journey.probe.drain()
                Issue.record("The overlapping launch did not return while the first was pending")
                return
            }
            try #require(overlap == .notSent(.busy) && journey.probe.calls == 1)
            try journey.probe.answer(outcome, to: 1)
            #expect(tv.opened == [alpha] && tv.launchers == [fixedLauncher])

            guard outcome.mayHaveReachedTV else {
                // Definite non-dispatch: no warning, the connection stays, Relaunch is a new operator action.
                _ = try await journey.waitFor(.ended, in: session)
                #expect(session.notice == nil && !session.allows(.acknowledge))
                // The connection stayed, so the verified selection and its session stay too.
                #expect(journey.model.step == .verified && journey.model.rehearsal === session)
                #expect(journey.model.pairedEndpoint != nil && journey.model.notice == nil)
                #expect(try !journey.hasUnresolvedLaunch() && journey.probe.calls == 1)
                for call in 2...3 {
                    try #require(session.allows(.relaunch))
                    session.perform(.relaunch)
                    try await journey.verifiedCycle(session, host: host, call: call)
                }
                #expect(tv.dispatches == [outcome, .acceptedByTV, .acceptedByTV])
                #expect(tv.opened == [alpha, alpha, alpha] && tv.saved)
                await journey.model.stop()
                try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
                try host.expectWire(sameChildReplays: 1)
                return
            }

            try #require(await journeyUntil(JourneyRecorder.closeLimit) { session.phase == .stopped && host.closed })
            #expect(session.notice == .launchUnresolved && tv.dispatches == [outcome])
            #expect(host.writes.map(\.action) == ["start", "stop"] && host.resultWrites.isEmpty)
            try host.expectWire()
            #expect(try journey.hasUnresolvedLaunch())
            // The coordinator ended its session. Nothing reaches the TV without fresh verification.
            #expect(await !tv.coordinator.isConnected)
            #expect(await tv.coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
            #expect(journey.probe.calls == 1)

            // The model left its verified selection and retired the stopped child for good.
            let rejected = outcome == .pairingRejected
            try #require(await journeyUntil { journey.model.step == (rejected ? .needsForget : .idle) })
            #expect(journey.model.notice == (rejected ? .noLongerAccepted : .launchUnconfirmed))
            #expect(journey.model.rehearsal == nil && journey.model.pairedEndpoint == nil)
            #expect(!session.allows(.start))
            session.perform(.start)
            #expect(journey.children.all.count == 1 && session.notice == .launchUnresolved)
            #expect(journey.endpoints.count == 1 && tv.log.filter { $0 == "validate" }.count == 1)

            if rejected {
                #expect(tv.stored(alpha) == .blocked)
                // Forget is offered directly. The blocked record is never sent again.
                #expect(journey.model.canForget)
                journey.model.requestForget()
                journey.model.forget(confirmed: true)
                try #require(await journeyUntil { journey.model.step == .idle })
                #expect(journey.model.notice == .forgotten && tv.stored(alpha) == nil)
                #expect(tv.stored(beta) == .credential)
                try await journey.pairAgain()
            } else {
                #expect(tv.saved && !journey.model.canForget)
                try await journey.verify(expecting: ["search", "inspect", "resume"])
            }
            try await journey.recover(from: journey.model.rehearsal, after: host, calls: 1)
            #expect(tv.opened == [alpha, alpha] && tv.dispatches == [outcome, .acceptedByTV])
        }
    }

    /// A refusal that ended the coordinator's session before anything left the Mac.
    @Test(.timeLimit(.minutes(1)), arguments: [LauncherDispatch.notSent(.storageUnavailable), .notSent(.forgetRequired),
                                               .notSent(.reconfirmDevice), .notSent(.unconfirmed)])
    @MainActor
    func terminalNonDispatchNeedsFreshVerificationWithoutAWarning(_ outcome: LauncherDispatch) async throws {
        try await withCoordinatorJourney { journey, tv in
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            try journey.start(session)
            let host = try #require(journey.children.latest)
            _ = try await journey.launchPending(session, call: 1)
            try journey.probe.answer(outcome, to: 1)

            // The session reports the non-dispatch before it is stopped, so nothing needs acknowledgment.
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { session.phase == .stopped && host.closed })
            #expect(session.notice == .stopped && !session.cleanupFailed)
            #expect(host.resultWrites.map(\.action) == ["launchNotSent"])
            #expect(host.writes.first?.action == "start" && host.writes.last?.action == "stop")
            try host.expectWire()
            #expect(try !journey.hasUnresolvedLaunch())

            let forget = outcome == .notSent(.forgetRequired)
            try #require(await journeyUntil { journey.model.step == (forget ? .needsForget : .idle) })
            let expected: PairingNotice = switch outcome {
            case .notSent(.forgetRequired): .noLongerAccepted
            case .notSent(.storageUnavailable): .storageUnavailable
            case .notSent(.reconfirmDevice): .changedIdentity
            default: .stopped
            }
            #expect(journey.model.notice == expected)
            #expect(journey.model.rehearsal == nil && journey.model.pairedEndpoint == nil)
            #expect(!session.allows(.start) && journey.children.all.count == 1)
            #expect(await !tv.coordinator.isConnected)
            #expect(await tv.coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
            // A definite refusal restores the reserved record. Only a TV rejection keeps it blocked.
            #expect(tv.stored(alpha) == .credential && tv.dispatches == [outcome] && journey.probe.calls == 1)

            if forget {
                journey.model.requestForget()
                journey.model.forget(confirmed: true)
                try #require(await journeyUntil { journey.model.step == .idle })
                #expect(journey.model.notice == .forgotten && tv.stored(alpha) == nil && tv.stored(beta) == .credential)
                try await journey.pairAgain()
            } else {
                try await journey.verify(expecting: ["search", "inspect", "resume"])
            }
            // A fresh session starts without a recovered warning.
            let fresh = try #require(journey.model.rehearsal)
            try journey.start(fresh)
            let next = try #require(journey.children.latest)
            #expect(next !== host)
            try await journey.verifiedCycle(fresh, host: next, call: 2)
            #expect(tv.dispatches == [outcome, .acceptedByTV] && tv.opened == [alpha, alpha])
            await journey.model.stop()
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { next.closed })
            try next.expectWire()
        }
    }

    @Test(.timeLimit(.minutes(1))) @MainActor
    func staleResultsCannotEndAReplacementSelection() async throws {
        try await withCoordinatorJourney { journey, tv in
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let first = try #require(journey.model.rehearsal)
            await journey.model.stop()
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let second = try #require(journey.model.rehearsal)
            #expect(second !== first)

            // A replaced session, or a result that kept the connection, changes nothing.
            let ignored: [(LauncherDispatch, OperatorSession)] = [
                (.uncertain, first), (.pairingRejected, first),
                (.notSent(.unavailable), second), (.notSent(.busy), second), (.acceptedByTV, second)
            ]
            for (result, session) in ignored {
                journey.model.launcherReturned(result, from: session)
                #expect(journey.model.step == .verified && journey.model.rehearsal === second)
            }
            #expect(journey.model.pairedEndpoint != nil)
            #expect(await tv.coordinator.isConnected)

            // Stop during a dispatch. The same session's late refusal arrives after teardown.
            journey.probe.cancellationReply = nil
            try journey.start(second)
            let host = try #require(journey.children.latest)
            _ = try await journey.launchPending(second, call: 1)
            journey.model.beginStop()
            try #require(await journeyUntil(JourneyRecorder.closeLimit + .seconds(2)) { journey.model.step == .idle })
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
            try journey.probe.answer(.pairingRejected, to: 1)
            try #require(await journeyUntil { second.notice == .launchUnresolved })
            #expect(tv.dispatches == [.pairingRejected])
            #expect(journey.model.step == .idle && journey.model.notice == .stopped && journey.model.rehearsal == nil)
            try host.expectWire()
            #expect(try journey.hasUnresolvedLaunch())

            // The refusal still blocks reuse. Fresh verification leads to Forget, never to the TV.
            #expect(tv.stored(alpha) == .blocked)
            let validations = tv.log.filter { $0 == "validate" }.count
            try await journey.confirmDevice()
            journey.model.confirm()
            try #require(await journeyUntil { journey.model.step == .needsForget })
            #expect(journey.model.notice == .noLongerAccepted)
            #expect(tv.log.filter { $0 == "validate" }.count == validations)
            journey.model.requestForget()
            journey.model.forget(confirmed: true)
            try #require(await journeyUntil { journey.model.step == .idle })
            #expect(journey.model.notice == .forgotten && tv.stored(beta) == .credential)

            // Fresh pairing, then the saved warning gates the next opening.
            try await journey.confirmDevice()
            journey.model.confirm()
            try #require(await journeyUntil { journey.model.step == .notPaired })
            journey.model.pair()
            try #require(await journeyUntil { journey.model.step == .enteringPIN })
            journey.model.submitPIN(journeyPIN)
            try #require(await journeyUntil { journey.model.step == .verified })
            try await journey.recover(from: journey.model.rehearsal, after: host, calls: 1)
            #expect(tv.opened == [alpha, alpha] && tv.dispatches == [.pairingRejected, .acceptedByTV])
        }
    }

    @Test(.timeLimit(.minutes(1)), arguments: [false, true], [false, true]) @MainActor
    func stopOrForgetDuringCoordinatorDispatchKeepsTheWarning(forget: Bool, afterTeardown: Bool) async throws {
        try await withCoordinatorJourney { journey, tv in
            journey.probe.cancellationReply = afterTeardown ? nil : .acceptedByTV
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            try journey.start(session)
            let host = try #require(journey.children.latest)
            _ = try await journey.launchPending(session, call: 1)
            #expect(tv.stored(alpha) == .blocked)

            // Exercise both cancellation-time acceptance and acceptance after disconnect.
            if forget {
                journey.model.requestForget()
                journey.model.forget(confirmed: true)
            } else {
                journey.model.beginStop()
            }
            try #require(await journeyUntil(JourneyRecorder.closeLimit + .seconds(2)) { journey.model.step == .idle })
            try #require(await !tv.coordinator.isConnected)
            try #require(tv.log.contains("close"))
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
            try #require(host.exitedCleanly && host.resultWrites.isEmpty)
            #expect(journey.model.notice == (forget ? .forgotten : .stopped))
            if forget { try #require(tv.stored(alpha) == nil) }
            if afterTeardown {
                try #require(tv.dispatches.isEmpty && session.notice == .launcherStuck)
                if !forget { #expect(tv.stored(alpha) == .blocked) }
                try journey.probe.answer(.acceptedByTV, to: 1)
                try #require(await journeyUntil { session.notice == .launchUnresolved })
                #expect(journey.model.step == .idle && journey.model.notice == (forget ? .forgotten : .stopped))
            }
            #expect(tv.stored(alpha) == (forget ? nil : .credential))
            #expect(tv.stored(beta) == .credential)
            #expect(tv.dispatches == [.uncertain] && journey.probe.calls == 1)
            #expect(session.phase == .stopped && session.notice == .launchUnresolved)
            #expect(host.writes.map(\.action) == ["start", "stop"] && host.resultWrites.isEmpty)
            try host.expectWire()
            #expect(try journey.hasUnresolvedLaunch())

            if forget { try await journey.pairAgain() }
            else { try await journey.verify(expecting: ["search", "inspect", "resume"]) }
            try await journey.recover(from: journey.model.rehearsal, after: host, calls: 1)
            #expect(tv.opened == [alpha, alpha])
        }
    }

    @Test(.timeLimit(.minutes(1))) @MainActor
    func changedIdentityCancelledPairingAndAnIndependentTV() async throws {
        try await withCoordinatorJourney { journey, tv in
            // A rotated certificate on the same TV never receives the saved credential.
            tv.reported = rotatedAlpha
            try await journey.confirmDevice()
            journey.model.confirm()
            try #require(await journeyUntil { journey.model.step == .needsForget })
            #expect(journey.model.notice == .changedIdentity && journey.model.rehearsal == nil)
            await journey.model.stop()

            // Nor does a connection whose identity differs from the one the operator inspected.
            tv.reported = alpha
            tv.connects = beta
            try await journey.confirmDevice()
            journey.model.confirm()
            try #require(await journeyUntil { journey.model.step == .needsForget })
            #expect(journey.model.notice == .changedIdentity && journey.model.rehearsal == nil)
            #expect(!tv.log.contains("validate") && tv.stored(alpha) == .credential)

            // Forget removes only this TV's record.
            journey.model.requestForget()
            journey.model.forget(confirmed: true)
            try #require(await journeyUntil { journey.model.step == .idle })
            #expect(journey.model.notice == .forgotten)
            #expect(tv.stored(alpha) == nil && tv.stored(beta) == .credential)

            // Control now needs a fresh pairing. Cancelling it grants nothing.
            tv.connects = nil
            try await journey.confirmDevice()
            journey.model.confirm()
            try #require(await journeyUntil { journey.model.step == .notPaired })
            journey.model.pair()
            try #require(await journeyUntil { journey.model.step == .enteringPIN })
            journey.model.cancel()
            try #require(await journeyUntil { journey.model.step == .idle })
            #expect(journey.model.notice == .cancelled && journey.model.rehearsal == nil)
            #expect(tv.log.contains("requestPIN") && !tv.log.contains("pair"))
            #expect(tv.stored(alpha) == nil && journey.endpoints.isEmpty && journey.children.all.isEmpty)
            #expect(await !tv.coordinator.isConnected)
            #expect(await tv.coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))

            // The independent pairing still verifies and opens only on its own TV.
            tv.reported = beta
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            try journey.start(session)
            let host = try #require(journey.children.latest)
            try await journey.verifiedCycle(session, host: host, call: 1)
            #expect(tv.opened == [beta] && tv.launchers == [fixedLauncher] && tv.dispatches == [.acceptedByTV])
            await journey.model.stop()
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
            try host.expectWire()
        }
    }
}

// MARK: Fixtures

/// The coordinator's store, in memory. Both synthetic TVs start paired.
private final class JourneyStore: PairingStore, @unchecked Sendable {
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

/// The real coordinator behind a fixture adapter. Discovery and inspection report `reported`.
/// Each resume or pair opens a fresh fake channel that reports `connects`, if set.
@MainActor
private final class CoordinatorAdapter: JourneyPairing {
    var calls: [String] = []
    var reported = alpha
    var connects: Target?
    let coordinator: PairingCoordinator
    weak var model: PairingModel?
    private let store = JourneyStore()
    private let probe: JourneyProbe
    private var selected: Target?
    private(set) var log: [String] = []
    private(set) var opened: [Target] = []
    private(set) var launchers: [FixedLauncher] = []
    private(set) var dispatches: [LauncherDispatch] = []

    init(probe: JourneyProbe) throws {
        self.probe = probe
        coordinator = PairingCoordinator(store: store, launcher: fixedLauncher)
        for target in [alpha, beta] {
            try store.insert(Record(account: target.account, model: target.model, leafSHA256: target.leafSHA256,
                                    clientID: UUID(), token: syntheticToken(for: target)))
        }
    }

    var saved: Bool { stored(reported) == .credential }

    func stored(_ target: Target) -> Stored? {
        switch try? store.read(target.account) {
        case .credential?: .credential
        case .blocked?: .blocked
        case nil: nil
        }
    }

    func search() async throws -> [DiscoveredTV] {
        calls.append("search")
        return [DiscoveredTV(id: 0, address: "192.0.2.20", port: 7345)]
    }

    func inspect(_ tv: DiscoveredTV) async throws -> InspectedTV {
        calls.append("inspect")
        selected = reported
        return InspectedTV(tv: tv, model: reported.model)
    }

    func resume(_ tv: InspectedTV) async throws {
        calls.append("resume")
        try await coordinator.resume(selected: try #require(selected), peer: channel())
    }

    func pair(_ tv: InspectedTV, confirmed: Bool, pin: @escaping @Sendable () async throws -> PIN) async throws {
        calls.append("pair")
        try await coordinator.pair(selected: try #require(selected), confirmed: confirmed, peer: channel(), pin: pin)
    }

    func stop() async {
        calls.append("stop")
        await coordinator.stop()
    }

    func forget(_ tv: InspectedTV) async throws {
        calls.append("forget")
        try await coordinator.forget(selected: try #require(selected))
    }

    /// Bound to the target verified when the session was made. Records what the coordinator returned
    /// and reports it to the model for that session before the session sees the reply.
    func launcher(probe: JourneyProbe, session: JourneySessionRef) -> JourneyLaunch {
        let coordinator = coordinator
        guard let target = selected else { return { .notSent } }
        return { [weak self] in
            guard let deadline = session.session?.machine.deadline else { return .notSent }
            let result = await coordinator.openLauncher(on: target, window: LaunchWindow(deadline: deadline))
            self?.dispatches.append(result)
            if let model = self?.model, let session = session.session {
                model.launcherReturned(result, from: session)
            }
            return journeyReply(result)
        }
    }

    private func channel() throws -> JourneyChannel {
        JourneyChannel(identity: try connects ?? #require(selected), adapter: self)
    }

    func note(_ call: String) { log.append(call) }

    func open(_ launcher: FixedLauncher, on target: Target) async -> LauncherDispatch {
        opened.append(target)
        launchers.append(launcher)
        return await probe.dispatch()
    }
}

/// One pinned connection. Answers the probe for launches and accepts any synthetic pairing.
private final class JourneyChannel: LauncherChannel, @unchecked Sendable {
    private let reported: Target
    private weak var adapter: CoordinatorAdapter?

    init(identity: Target, adapter: CoordinatorAdapter) {
        reported = identity
        self.adapter = adapter
    }

    func identity() async throws -> Target {
        await adapter?.note("identity")
        return reported
    }

    func requestPIN(clientID: UUID, name: String, boundTo: Target) async throws {
        #expect(boundTo == reported)
        await adapter?.note("requestPIN")
    }

    func pair(pin: PIN, boundTo: Target) async throws -> PairingToken {
        #expect(boundTo == reported && pin.digits == journeyPIN)
        await adapter?.note("pair")
        return try PairingToken(bytes: syntheticToken(for: reported))
    }

    func validate(token: PairingToken, boundTo: Target) async throws -> Validation {
        #expect(boundTo == reported)
        await adapter?.note("validate")
        return token.bytes == syntheticToken(for: reported) ? .accepted : .explicitlyRejected
    }

    func close() async { await adapter?.note("close") }

    func openLauncher(_ launcher: FixedLauncher, boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        #expect(target == reported)
        guard let adapter else { return .notSent(.unavailable) }
        return await adapter.open(launcher, on: target)
    }
}

@MainActor
private func withCoordinatorJourney(_ body: (Journey, CoordinatorAdapter) async throws -> Void) async throws {
    var made: CoordinatorAdapter?
    try await withJourney(adapter: { probe in
        let adapter = try CoordinatorAdapter(probe: probe)
        made = adapter
        return adapter
    }) { journey in
        let adapter = try #require(made)
        adapter.model = journey.model
        try await body(journey, adapter)
    }
}
