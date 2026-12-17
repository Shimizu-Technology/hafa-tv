import Foundation
import HafaTVPairing

/// One discovery result shown to the operator. Lives in memory only.
public struct DiscoveredTV: Identifiable, Hashable, Sendable, PrivateValue {
    public let id: Int
    public let address: String
    public let port: Int

    public init(id: Int, address: String, port: Int) {
        self.id = id
        self.address = address
        self.port = port
    }
}

/// A discovery result whose identity the adapter has read over a pinned connection.
/// The Target and certificate pin stay inside the adapter. Only the model name is shown.
public struct InspectedTV: Hashable, Sendable, PrivateValue {
    public let id: UUID
    public let tv: DiscoveredTV
    public let model: String

    public init(id: UUID = UUID(), tv: DiscoveredTV, model: String) {
        self.id = id
        self.tv = tv
        self.model = model
    }
}

/// The model talks to discovery and pairing only through this seam.
/// Every method runs on deliberate operator input. Nothing here sends a TV command.
@MainActor
public protocol PairingAdapter: AnyObject {
    func search() async throws -> [DiscoveredTV]
    func inspect(_ tv: DiscoveredTV) async throws -> InspectedTV
    /// Reuse a saved pairing. Throws missingPairing when this Mac has none for the TV.
    func resume(_ tv: InspectedTV) async throws
    func pair(_ tv: InspectedTV, confirmed: Bool, pin: @escaping @Sendable () async throws -> PIN) async throws
    /// Idempotent. Ends discovery, closes the peer and drops every candidate.
    func stop() async
    /// Local removal only. Closes the peer first.
    func forget(_ tv: InspectedTV) async throws
}

/// Production adapter over the existing discovery, candidate and coordinator.
@MainActor
public final class VizioPairingAdapter: PairingAdapter, FixedLaunchAdapter {
    private let acquire: () throws -> PairingOwnership
    private var owner: PairingOwnership?
    private let discovery: VizioDiscovery
    private let coordinator: PairingCoordinator
    private var found: [DiscoveredTV] = []
    private var inspected: (id: UUID, candidate: PairingCandidate)?

    public convenience init(coordinator: PairingCoordinator) {
        self.init(coordinator: coordinator, acquire: PairingOwnership.acquire)
    }

    init(discovery: VizioDiscovery = VizioDiscovery(), coordinator: PairingCoordinator,
         acquire: @escaping () throws -> PairingOwnership) {
        self.acquire = acquire
        self.discovery = discovery
        self.coordinator = coordinator
    }

    public func search() async throws -> [DiscoveredTV] {
        try Task.checkCancellation()
        // The app retains this adapter across Stop and Forget. Quit releases the lock.
        if owner == nil { owner = try acquire() }
        inspected = nil
        found = []
        let results = try await discovery.search()
        found = results.enumerated().map {
            DiscoveredTV(id: $0.offset, address: $0.element.address, port: Int($0.element.port))
        }
        return found
    }

    /// Only an address this adapter just discovered can be inspected.
    public func inspect(_ tv: DiscoveredTV) async throws -> InspectedTV {
        guard found.contains(tv) else { throw PairingFailure.reconfirmDevice }
        inspected = nil
        let candidate = try await PairingCandidate.inspect(address: tv.address, port: tv.port)
        try Task.checkCancellation()
        guard found.contains(tv) else { throw PairingFailure.cancelled }
        let result = InspectedTV(tv: tv, model: candidate.target.model)
        inspected = (result.id, candidate)
        return result
    }

    public func resume(_ tv: InspectedTV) async throws {
        let candidate = try current(tv)
        try await coordinator.resume(selected: candidate.target, peer: candidate.openChannel())
    }

    public func pair(_ tv: InspectedTV, confirmed: Bool,
                     pin: @escaping @Sendable () async throws -> PIN) async throws {
        let candidate = try current(tv)
        try await coordinator.pair(selected: candidate.target, confirmed: confirmed,
                                   peer: candidate.openChannel(), pin: pin)
    }

    // Stop and Forget end discovery without releasing the app's reservation.
    private func endDiscovery() {
        discovery.stop()
        found = []
    }

    public func stop() async {
        endDiscovery()
        inspected = nil
        await coordinator.stop()
    }

    public func forget(_ tv: InspectedTV) async throws {
        let candidate = try current(tv)
        endDiscovery()
        // Keep the inspected TV after a deletion failure so the operator can retry Forget.
        try await coordinator.forget(selected: candidate.target)
        inspected = nil
    }

    /// Binds the fixed launch to the identity of the TV the operator just verified.
    /// The coordinator still refuses it unless that exact TV holds the current connection.
    /// Without a launcher on the coordinator every call reports notSent(.unavailable).
    func fixedLaunch(for tv: InspectedTV) -> FixedLaunch? {
        guard let target = try? current(tv).target else { return nil }
        let coordinator = coordinator
        return { window in await coordinator.openLauncher(on: target, window: window) }
    }

    /// The opaque recovery binding for the TV the operator just verified. Never the identity itself.
    func recoveryBinding(for tv: InspectedTV) -> String? {
        try? current(tv).target.recoveryBinding
    }

    private func current(_ tv: InspectedTV) throws -> PairingCandidate {
        guard let inspected, inspected.id == tv.id else { throw PairingFailure.reconfirmDevice }
        return inspected.candidate
    }
}
