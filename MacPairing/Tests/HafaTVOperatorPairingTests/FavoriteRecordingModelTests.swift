import Foundation
import Testing
@testable import HafaTVOperator
@testable import HafaTVPairing
@testable import HafaTVOperatorPairing

// Documentation-range address only.
private let tv = DiscoveredTV(id: 0, address: "192.0.2.20", port: 7345)
private enum Timeout: Error { case timeout }

@MainActor
private final class RecordingAdapter: FavoriteRecordingAdapter {
    var outcome: FavoriteRecordOutcome = .recorded("YouTube", address: false)
    var hold = false
    var calls: [String] = []
    private var held: CheckedContinuation<Void, Never>?

    func release() { held?.resume(); held = nil }
    var isHeld: Bool { held != nil }

    func search() async throws -> [DiscoveredTV] { [tv] }
    func inspect(_ tv: DiscoveredTV) async throws -> InspectedTV { InspectedTV(tv: tv, model: "V655-G9") }
    func resume(_ tv: InspectedTV) async throws {}
    func pair(_ tv: InspectedTV, confirmed: Bool, pin: @escaping @Sendable () async throws -> PIN) async throws {}
    func stop() async { calls.append("stop") }
    func forget(_ tv: InspectedTV) async throws {}
    func recordFavorite(_ app: NativeApp, for tv: InspectedTV) async -> FavoriteRecordOutcome {
        calls.append("record " + app.rawValue)
        if hold { await withCheckedContinuation { held = $0 } }
        return outcome
    }
    func favoriteSummary(for tv: InspectedTV) -> FavoriteAppsSummary? {
        FavoriteAppsSummary(active: [], saved: [], available: true, status: "empty")
    }
}

@MainActor
private func until(_ condition: @MainActor () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(2)
    while !condition() {
        guard ContinuousClock.now < end else { throw Timeout.timeout }
        await Task.yield()
    }
}

@MainActor
private func verified(_ adapter: RecordingAdapter) async throws -> PairingModel {
    let model = PairingModel(adapter: adapter, locallyAuthorized: true, presentation: .favorites) { _ in nil }
    model.search()
    try await until { model.step == .choosing }
    model.select(tv.id)
    model.inspect()
    try await until { model.step == .confirming }
    model.confirm()
    try await until { model.step == .verified }
    #expect(model.rehearsal == nil)
    return model
}

@MainActor
struct FavoriteRecordingModelTests {
    @Test func aSavedAppIsReportedAndTheTVStaysVerified() async throws {
        let adapter = RecordingAdapter()
        let model = try await verified(adapter)
        model.record("YouTube")
        try await until { model.recordOutcome != nil }
        #expect(model.recordOutcome == .recorded("YouTube", address: false))
        #expect(model.step == .verified)
        #expect(!model.recording)
    }

    @Test func aRefusedPairingRequiresForget() async throws {
        let adapter = RecordingAdapter()
        adapter.outcome = .pairingEnded
        let model = try await verified(adapter)
        model.record("Netflix")
        try await until { model.step == .needsForget }
        #expect(model.notice == .noLongerAccepted)
        #expect(model.canForget)
    }

    @Test func aFailedReadEndsTheConnectionInsteadOfStayingVerified() async throws {
        let adapter = RecordingAdapter()
        adapter.outcome = .readFailed
        let model = try await verified(adapter)
        model.record("Hulu")
        try await until { model.step == .idle }
        #expect(model.notice == .unreachable)
        #expect(adapter.calls.contains("stop"))
        #expect(model.recordOutcome == nil)
    }

    @Test func stopDuringARecordDiscardsItsResultAndAllowsNoApproval() async throws {
        let adapter = RecordingAdapter()
        adapter.hold = true
        let model = try await verified(adapter)
        model.record("Spotify")
        try await until { adapter.isHeld }
        #expect(model.recording)
        await model.stop()
        adapter.release()
        try await until { !model.recording }
        #expect(model.step == .idle)
        #expect(model.recordOutcome == nil)
    }

    @Test func unknownNamesAndOtherBuildsNeverRead() async throws {
        let adapter = RecordingAdapter()
        let model = try await verified(adapter)
        model.record("Not an app")
        let other = PairingModel(adapter: adapter, locallyAuthorized: true, presentation: .jellyfin)
        other.record("YouTube")
        #expect(!adapter.calls.contains { $0.hasPrefix("record") })
        #expect(other.favoriteApps == nil)
    }
}
