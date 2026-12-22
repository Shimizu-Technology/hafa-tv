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

/// Seven-favorite builds: one read of the open app, saved for a favorite, and a names-only summary.
@MainActor
protocol FavoriteRecordingAdapter: PairingAdapter {
    func recordFavorite(_ app: NativeApp, for tv: InspectedTV) async -> FavoriteRecordOutcome
    func favoriteSummary(for tv: InspectedTV) -> FavoriteAppsSummary?
}

/// Production adapter over the existing discovery, candidate and coordinator.
@MainActor
public final class VizioPairingAdapter: PairingAdapter, FixedLaunchAdapter, FavoriteRecordingAdapter {
    private let acquire: () throws -> PairingOwnership
    private var owner: PairingOwnership?
    private let discovery: VizioDiscovery
    private var coordinator: PairingCoordinator
    private var found: [DiscoveredTV] = []
    private var inspected: (id: UUID, candidate: PairingCandidate)?
    /// Seven-favorite builds only. Each verified TV gets its own coordinator, bound to the
    /// registry built from the private apps file for that TV and firmware.
    private let favorites: FavoriteAppsSource?
    private(set) var native: FavoriteAppsContext?
    /// Apps saved since the current TV was checked.
    private var saved: Set<NativeApp> = []

    public convenience init(coordinator: PairingCoordinator) {
        self.init(coordinator: coordinator, acquire: PairingOwnership.acquire)
    }

    /// The seven-favorite adapter. Its coordinators open the fixed launcher and only the apps
    /// recorded in the private file for the TV the operator verifies.
    convenience init(favorites launcher: FixedLauncher, apps: FavoriteAppsSource) {
        self.init(coordinator: PairingCoordinator(launcher: launcher), acquire: PairingOwnership.acquire,
                  favorites: apps)
    }

    init(discovery: VizioDiscovery = VizioDiscovery(), coordinator: PairingCoordinator,
         acquire: @escaping () throws -> PairingOwnership, favorites: FavoriteAppsSource? = nil) {
        self.acquire = acquire
        self.discovery = discovery
        self.coordinator = coordinator
        self.favorites = favorites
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
        if let favorites {
            // A fresh coordinator per verified TV. The previous one holds no connection by now.
            await coordinator.stop()
            native = favorites.context(for: candidate)
            saved = []
            coordinator = native.map { PairingCoordinator(launcher: favorites.launcher, nativeApps: $0.registry) }
                ?? PairingCoordinator(launcher: favorites.launcher)
            try Task.checkCancellation()
            guard found.contains(tv) else { throw PairingFailure.cancelled }
        }
        let result = InspectedTV(tv: tv, model: candidate.target.model)
        inspected = (result.id, candidate)
        return result
    }

    private func channel(for candidate: PairingCandidate) throws -> any PairingChannel {
        guard let native, native.registry.target == candidate.target else { return candidate.openChannel() }
        return try candidate.openChannel(nativeApps: native.registry)
    }

    public func resume(_ tv: InspectedTV) async throws {
        let candidate = try current(tv)
        try await coordinator.resume(selected: candidate.target, peer: channel(for: candidate))
    }

    public func pair(_ tv: InspectedTV, confirmed: Bool,
                     pin: @escaping @Sendable () async throws -> PIN) async throws {
        let candidate = try current(tv)
        try await coordinator.pair(selected: candidate.target, confirmed: confirmed,
                                   peer: channel(for: candidate), pin: pin)
    }

    /// The verified TV's coordinator and registry for one seven-favorite session.
    func favoritesSession(for tv: InspectedTV) -> (PairingCoordinator, FavoriteAppsContext)? {
        guard let candidate = try? current(tv), let native, native.registry.target == candidate.target else { return nil }
        return (coordinator, native)
    }

    /// Reads the app the TV shows now and saves it for `app`. Nothing is sent but the read.
    /// The current verification keeps its registry. A saved app opens after checking the TV again.
    func recordFavorite(_ app: NativeApp, for tv: InspectedTV) async -> FavoriteRecordOutcome {
        guard let favorites, let (coordinator, native) = favoritesSession(for: tv) else { return .readFailed }
        let target = native.registry.target, firmware = native.registry.firmware
        let read = await coordinator.recordCurrentApp(on: target, firmware: firmware)
        guard (try? current(tv)) != nil, self.native?.registry == native.registry else { return .readFailed }
        switch read {
        case .reading(.app(let observed)):
            guard let runtime = try? FavoriteAppsSource.runtime(),
                  !runtime.contains(where: { $0.slot == observed.slot }) else { return .launcher }
            if let other = favorites.recorded(target: target, firmware: firmware)
                .first(where: { $0.key != app && $0.value.slot == observed.slot }) {
                return .sameAs(other.key.rawValue)
            }
            do { try favorites.save(app, as: observed, target: target, firmware: firmware) }
            catch { return .saveFailed }
            saved.insert(app)
            return .recorded(app.rawValue, address: observed.message != nil)
        case .reading(.none): return .noApp
        case .reading(.unknown): return .unreadable
        case .pairingRejected: return .pairingEnded
        case .failed: return .readFailed
        }
    }

    /// Names only, for the operator window.
    func favoriteSummary(for tv: InspectedTV) -> FavoriteAppsSummary? {
        guard favorites != nil, (try? current(tv)) != nil else { return nil }
        guard let native else {
            return FavoriteAppsSummary(active: [], saved: [], available: false, status: "unavailable")
        }
        let order = NativeApp.allCases
        let status = switch native.status {
        case .empty: "empty"
        case .recorded: "recorded"
        case .otherTV: "otherTV"
        case .otherFirmware: "otherFirmware"
        case .invalid: "invalid"
        }
        return FavoriteAppsSummary(active: order.filter(native.recorded.contains).map(\.rawValue),
                                   saved: order.filter(saved.contains).map(\.rawValue),
                                   available: true, status: status)
    }

    // Stop and Forget end discovery without releasing the app's reservation.
    private func endDiscovery() {
        discovery.stop()
        found = []
    }

    public func stop() async {
        endDiscovery()
        inspected = nil
        native = nil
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
