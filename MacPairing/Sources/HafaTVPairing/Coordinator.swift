import Foundation

/// One instance per exclusive local supervisor. No web interface. The only launch is the
/// fixed launcher configured at construction.
public actor PairingCoordinator {
    private let store: any PairingStore
    private let launcher: FixedLauncher?
    private var channel: (any PairingChannel)?
    private var selected: Target?
    private var connected = false
    private var closing = false
    private var working = false
    private var validatingAccount: String?
    public var isConnected: Bool { connected }

    public init() { store = MacKeychain(); launcher = nil }
    public init(launcher: FixedLauncher) { store = MacKeychain(); self.launcher = launcher }
    init(store: any PairingStore, launcher: FixedLauncher? = nil) {
        self.store = store
        self.launcher = launcher
    }

    private func check() throws {
        guard channel != nil, !Task.isCancelled else { throw PairingFailure.cancelled }
    }

    private func stored(_ target: Target) throws -> Entry? {
        do { return try store.read(target.account) }
        catch { throw PairingFailure.storageUnavailable }
    }

    private func replace(_ target: Target, with entry: Entry) throws {
        do { try store.replace(target.account, with: entry) }
        catch { throw PairingFailure.storageUnavailable }
    }

    // Keep the operation slot until every late callback has returned, even after Stop.
    private func perform(_ target: Target, peer: any PairingChannel,
                         body: () async throws -> Void) async throws {
        guard !closing, !working, channel == nil else { throw PairingFailure.busy }
        working = true
        channel = peer
        defer { working = false }
        do {
            try check()
            let observed = try await peer.identity()
            try check()
            guard target == observed else { throw PairingFailure.reconfirmDevice }
            try await body()
            try check()
            connected = true
            selected = target
        } catch {
            let cancelled = channel == nil || Task.isCancelled || error is CancellationError
            if channel != nil { await stop() }
            if cancelled { throw PairingFailure.cancelled }
            throw error as? PairingFailure ?? .unavailable
        }
    }

    /// Confirmation must come from the operator's visible selection on this Mac.
    public func pair(selected: Target, confirmed: Bool, peer: any PairingChannel,
                     pin: @Sendable () async throws -> PIN) async throws {
        guard confirmed else { throw PairingFailure.unconfirmed }
        try await perform(selected, peer: peer) {
            guard try stored(selected) == nil else { throw PairingFailure.forgetRequired }
            let clientID = UUID()
            try await peer.requestPIN(clientID: clientID, name: "Hafa TV", boundTo: selected)
            try check()
            let digits = try await pin()
            try check()
            let token = try await peer.pair(pin: digits, boundTo: selected)
            try check()
            let result = try await peer.validate(token: token, boundTo: selected)
            try check()
            guard result == .accepted else { throw PairingFailure.pairingRejected }
            let record = Record(account: selected.account, model: selected.model,
                                leafSHA256: selected.leafSHA256, clientID: clientID, token: token.bytes)
            do { try store.insert(record) }
            catch { throw PairingFailure.storageUnavailable }
        }
    }

    /// A rejected pairing cannot be retried, even after restarting the supervisor.
    public func resume(selected: Target, peer: any PairingChannel) async throws {
        try await perform(selected, peer: peer) {
            guard let saved = try stored(selected) else { throw PairingFailure.missingPairing }
            guard case .credential(let record) = saved else { throw PairingFailure.forgetRequired }
            guard record.account == selected.account, record.model == selected.model,
                  record.leafSHA256 == selected.leafSHA256 else { throw PairingFailure.reconfirmDevice }
            guard let token = try? PairingToken(bytes: record.token) else {
                throw PairingFailure.forgetRequired
            }
            // Fail closed across an interrupted validation. Restore on definite transport
            // failure or acceptance. Forget during validation must never resurrect a key.
            try check()
            try replace(selected, with: .blocked)
            validatingAccount = selected.account
            defer { validatingAccount = nil }
            let result: Validation
            do { result = try await peer.validate(token: token, boundTo: selected) }
            catch {
                if validatingAccount == selected.account { try replace(selected, with: saved) }
                throw error
            }
            guard result == .accepted else { throw PairingFailure.forgetRequired }
            if validatingAccount == selected.account { try replace(selected, with: saved) }
            try check()
        }
    }

    /// Call only on deliberate local operator input. Opens the configured launcher on the
    /// connected TV once. Concurrent calls are refused, never queued, and nothing retries.
    /// An uncertain or rejected result ends the session. Stop or Forget during the request
    /// still reports that it may have reached the TV.
    public func openLauncher(on selected: Target) async -> LauncherDispatch {
        guard let launcher else { return .notSent(.unavailable) }
        guard !closing, !working else { return .notSent(.busy) }
        guard connected, let peer = channel, let bound = self.selected else { return .notSent(.unconfirmed) }
        guard bound == selected else { return .notSent(.reconfirmDevice) }
        guard !Task.isCancelled else { return .notSent(.cancelled) }
        guard let launch = peer as? any LauncherChannel else { return .notSent(.unavailable) }
        working = true
        defer { working = false }
        // Reserve the saved record before dispatch, just as for resume. A crash
        // or storage failure must not turn an explicit denial into a reusable key.
        let saved: Entry
        do {
            guard let entry = try stored(bound), case .credential(let record) = entry,
                  record.account == bound.account, record.model == bound.model,
                  record.leafSHA256 == bound.leafSHA256 else {
                await stop()
                return .notSent(.forgetRequired)
            }
            saved = entry
            try replace(bound, with: .blocked)
        } catch {
            await stop()
            return .notSent(.storageUnavailable)
        }
        validatingAccount = bound.account
        defer { validatingAccount = nil }
        let reply = await launch.openLauncher(launcher, boundTo: bound)
        // An explicit refusal still blocks reuse even when Stop won the race.
        let interrupted = channel !== peer || Task.isCancelled
        let result: LauncherDispatch = interrupted && reply == .acceptedByTV ? .uncertain : reply
        if result != .pairingRejected, validatingAccount == bound.account {
            do { try replace(bound, with: saved) }
            catch {
                await stop()
                return result.mayHaveReachedTV ? .uncertain : .notSent(.storageUnavailable)
            }
        }
        let current = channel === peer
        switch result {
        case .acceptedByTV, .notSent(.unavailable), .notSent(.busy), .notSent(.cancelled):
            break
        default:
            if current { await stop() }
        }
        return result
    }

    public func stop() async {
        guard let peer = channel else { return }
        closing = true
        channel = nil
        selected = nil
        connected = false
        await peer.close()
        closing = false
    }

    /// Local-only removal. The TV may still show its pairing entry.
    public func forget(selected: Target) async throws {
        if validatingAccount == selected.account { validatingAccount = nil }
        await stop()
        do { try store.delete(selected.account) }
        catch { throw PairingFailure.deletionFailed }
    }
}
