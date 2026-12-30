import Foundation

/// One instance per exclusive local supervisor. No web interface. The only launches are
/// the fixed launcher and, when explicitly configured, verified native apps from an
/// injected immutable registry.
public actor PairingCoordinator {
    private let store: any PairingStore
    private let launcher: FixedLauncher?
    private let nativeApps: VerifiedNativeAppRegistry?
    private let gate: TurnGate?
    private var channel: (any PairingChannel)?
    private var selected: Target?
    private var connected = false
    private var closing = false
    private var deleting = 0
    private var drainingNativeOperation = false
    private var stopWaiters: [CheckedContinuation<Void, Never>] = []
    private let stopGrace: Duration
    var waitingForStopCount: Int { stopWaiters.count }
    private var stopTimeout: Task<Void, Never>?
    private var working = false
    private var validatingAccount: String?
    public var isConnected: Bool { connected }
    package private(set) var rejectionMarkerWriteFailed = false
    /// No operation, close or native drain is still running, so nothing can write back.
    package var isSettled: Bool { !closing && !drainingNativeOperation && !working }

    // A new pairing or resume on the same TV is still a different connection.
    private var connection: UUID?
    // Retain only the identity of the shutdown, never its command authority.
    private var closingConnection: UUID?

    func nativeConnection(for registry: VerifiedNativeAppRegistry) async -> UUID? {
        guard let id = connection, selected == registry.target, nativeApps == registry,
              let peer = channel as? any NativeAppChannel, peer.nativeApps == registry,
              await peer.verifiedFirmware == registry.firmware, connection == id else { return nil }
        return id
    }

    func stop(connection id: UUID) async {
        if connection == id {
            await stop()
        } else if closingConnection == id, closing || drainingNativeOperation {
            await waitForStop()
        }
    }

    public init() { self.init(store: MacKeychain()) }
    public init(launcher: FixedLauncher) { self.init(store: MacKeychain(), launcher: launcher) }
    package init(launcher: FixedLauncher? = nil, nativeApps: VerifiedNativeAppRegistry, gate: TurnGate? = nil) {
        self.init(store: MacKeychain(), launcher: launcher, nativeApps: nativeApps, gate: gate)
    }
    init(store: any PairingStore, launcher: FixedLauncher? = nil, nativeApps: VerifiedNativeAppRegistry? = nil,
         gate: TurnGate? = nil, stopGrace: Duration = .seconds(1)) {
        self.store = store
        self.launcher = launcher
        self.nativeApps = nativeApps
        self.gate = gate
        self.stopGrace = stopGrace
    }

    private func check() throws {
        guard channel != nil, !Task.isCancelled else { throw PairingFailure.cancelled }
    }

    private func stored(_ target: Target) throws -> Entry? {
        do { return try store.read(target.account) }
        catch { throw PairingFailure.storageUnavailable }
    }

    private func settle(_ target: Target, saved: Entry, denied: Bool) throws {
        guard validatingAccount == target.account else { return } // Forget won.
        do { try store.settle(target.account, saved: saved, denied: denied) }
        catch { throw PairingFailure.storageUnavailable }
    }

    // Keep the operation slot until every late callback has returned, even after Stop.
    private func perform(_ target: Target, peer: any PairingChannel,
                         body: () async throws -> Void) async throws {
        guard deleting == 0, !closing, !working, channel == nil else { throw PairingFailure.busy }
        working = true
        rejectionMarkerWriteFailed = false
        channel = peer
        defer { working = false }
        do {
            try check()
            let observed = try await peer.identity()
            try check()
            guard target == observed else { throw PairingFailure.reconfirmDevice }
            try await body()
            try check()
            connection = UUID()
            connected = true
            selected = target
        } catch {
            let cancelled = channel == nil || Task.isCancelled || error is CancellationError
            if channel != nil { await closePeer() }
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
            try check()
            do { try store.reserve(selected.account) }
            catch { throw PairingFailure.storageUnavailable }
            validatingAccount = selected.account
            defer { validatingAccount = nil }
            let result: Validation
            do { result = try await peer.validate(token: token, boundTo: selected) }
            catch {
                try settle(selected, saved: saved, denied: false)
                throw error
            }
            do { try settle(selected, saved: saved, denied: result == .explicitlyRejected) }
            catch where result == .explicitlyRejected {
                // A storage outage cannot turn a refusal into a retryable failure.
                rejectionMarkerWriteFailed = true
                throw PairingFailure.forgetRequired
            }
            guard result == .accepted else { throw PairingFailure.forgetRequired }
            try check()
        }
    }

    /// Call only on deliberate local operator input. Opens the configured launcher on the
    /// connected TV once. Concurrent calls are refused, never queued, and nothing retries.
    /// An uncertain or rejected result ends the session. Stop or Forget during the request
    /// still reports that it may have reached the TV.
    package func openLauncher(on selected: Target, window: LaunchWindow) async -> LauncherDispatch {
        guard let launcher else { return .notSent(.unavailable) }
        return await dispatch(on: selected, window: window, destination: .launcher(launcher))
    }

    // Validation, reads and launches use the same store-specific reservation.
    private func reserveCredential(_ bound: Target) -> Result<Entry, PairingFailure> {
        do {
            guard let entry = try stored(bound), case .credential(let record) = entry,
                  record.account == bound.account, record.model == bound.model,
                  record.leafSHA256 == bound.leafSHA256 else {
                return .failure(.forgetRequired)
            }
            try store.reserve(bound.account)
            return .success(entry)
        } catch {
            return .failure(.storageUnavailable)
        }
    }

    package func openRecordedHome(on target: Target, window: LaunchWindow) async -> LauncherDispatch {
        await dispatch(on: target, window: window, destination: .home)
    }

    private enum Destination {
        case home
        case launcher(FixedLauncher)
        case native(NativeApp, VerifiedNativeAppRegistry)
    }

    private func dispatch(on selected: Target, window: LaunchWindow, destination: Destination) async -> LauncherDispatch {
        guard !closing, !working else { return .notSent(.busy) }
        guard connected, let peer = channel, let bound = self.selected else { return .notSent(.unconfirmed) }
        guard bound == selected else { return .notSent(.reconfirmDevice) }
        guard !Task.isCancelled else { return .notSent(.cancelled) }
        if let gate {
            guard await gate.accepts(window) else {
                return .notSent(.unavailable)
            }
            guard !closing, !working else { return .notSent(.busy) }
            guard connected, channel === peer, self.selected == bound else { return .notSent(.unconfirmed) }
            guard !Task.isCancelled else { return .notSent(.cancelled) }
        }
        let send: () async -> LauncherDispatch
        switch destination {
        case .home:
            guard let channel = peer as? VizioChannel, let nativeApps, channel.nativeApps == nativeApps else {
                return .notSent(.unavailable)
            }
            send = { await channel.openRecordedHome(boundTo: bound, window: window) }
        case .launcher(let launcher):
            guard let launch = peer as? any LauncherChannel else { return .notSent(.unavailable) }
            send = { await launch.openLauncher(launcher, boundTo: bound, window: window) }
        case .native(let app, let registry):
            guard registry.target == bound, let native = peer as? any NativeAppChannel,
                  native.nativeApps == registry else {
                return .notSent(.unavailable)
            }
            send = { await native.launchNativeApp(app, boundTo: bound, firmware: registry.firmware, window: window) }
        }
        working = true
        if case .native = destination { drainingNativeOperation = true }
        defer { finishReservation() }
        let saved: Entry
        switch reserveCredential(bound) {
        case .success(let entry): saved = entry
        case .failure(let reason):
            await closePeer()
            return .notSent(reason)
        }
        validatingAccount = bound.account
        defer { validatingAccount = nil }
        let reply = await send()
        // An explicit refusal still blocks reuse even when Stop won the race.
        let interrupted = channel !== peer || Task.isCancelled
        let result: LauncherDispatch = interrupted ? reply.interruptedResult : reply
        do { try settle(bound, saved: saved, denied: result == .pairingRejected) }
        catch {
            await closePeer()
            if result == .pairingRejected { return .pairingRejected }
            return result.mayHaveReachedTV ? .uncertain : .notSent(.storageUnavailable)
        }
        if result.endsSession, channel === peer { await closePeer() }
        return result
    }

    /// Reads the current Vizio app on the bound TV for the exact verified firmware.
    /// Serialized under the same coordinator ownership as pairing and launches.
    /// Node owns baseline and transition verification; this returns only a typed read.
    package func readCurrentApp(on selected: Target, firmware: String, connection id: UUID? = nil) async -> CurrentAppRead {
        guard let nativeApps else { return .failed(.unavailable) }
        let result = await read(on: selected, firmware: firmware, connection: id)
        guard case .reading(let reading) = result else { return result }
        return .reading(nativeApps.canonical(reading))
    }

    /// Records what the TV reports while the operator has opened an app from Vizio Home.
    /// The same guarded read as verification, returned as the TV reported it, address included.
    /// The caller may show it only on this Mac and save it only to the private apps file.
    package func recordCurrentApp(on selected: Target, firmware: String) async -> CurrentAppRead {
        await read(on: selected, firmware: firmware, connection: nil)
    }

    private func read(on selected: Target, firmware: String, connection id: UUID?) async -> CurrentAppRead {
        if let id, connection != id { return .failed(.unconfirmed) }
        guard let nativeApps, nativeApps.firmware == firmware else { return .failed(.unavailable) }
        guard !closing, !working else { return .failed(.busy) }
        guard connected, let peer = channel, let bound = self.selected else { return .failed(.unconfirmed) }
        guard bound == selected else { return .failed(.reconfirmDevice) }
        guard !Task.isCancelled else { return .failed(.cancelled) }
        guard nativeApps.target == bound, let native = peer as? any NativeAppChannel,
              native.nativeApps == nativeApps else { return .failed(.unavailable) }
        working = true
        drainingNativeOperation = true
        defer { finishReservation() }
        let saved: Entry
        switch reserveCredential(bound) {
        case .success(let entry): saved = entry
        case .failure(let reason):
            await closePeer()
            return .failed(reason)
        }
        validatingAccount = bound.account
        defer { validatingAccount = nil }
        let reply = await native.readCurrentApp(boundTo: bound, firmware: firmware)
        let interrupted = channel !== peer || Task.isCancelled
        // A cancellation cannot revive a spent channel or hide a changed pin.
        let result: CurrentAppRead = interrupted && !reply.endsSession ? .failed(.cancelled) : reply
        do { try settle(bound, saved: saved, denied: result == .pairingRejected) }
        catch {
            await closePeer()
            if result == .pairingRejected { return .pairingRejected }
            return .failed(.storageUnavailable)
        }
        if result.endsSession, channel === peer { await closePeer() }
        return result
    }

    /// Dispatches one verified native app on the bound TV for the exact verified firmware
    /// using a one-use LaunchWindow. Concurrent calls are refused, never queued, and nothing
    /// retries. Node owns pre-dispatch baseline checks and post-dispatch readback verification.
    package func launchNativeApp(
        _ app: NativeApp,
        on selected: Target,
        firmware: String,
        window: LaunchWindow,
        connection id: UUID? = nil
    ) async -> LauncherDispatch {
        if let id, connection != id { return .notSent(.unconfirmed) }
        guard let nativeApps,
              nativeApps.firmware == firmware,
              nativeApps.launchBody(for: app) != nil else {
            return .notSent(.unavailable)
        }
        return await dispatch(on: selected, window: window, destination: .native(app, nativeApps))
    }

    /// Presses one key of the remote on the bound TV, once, with the gate's key pass.
    package func press(_ key: RemoteKey, on selected: Target, window: LaunchWindow) async -> KeyDispatch {
        func ready() -> PairingFailure? {
            if closing || working { return .busy }
            guard connected, channel != nil, let bound = self.selected else { return .unconfirmed }
            if bound != selected { return .reconfirmDevice }
            return Task.isCancelled ? .cancelled : nil
        }
        if let reason = ready() { return .notSent(reason) }
        guard let peer = channel, let keys = peer as? any KeyChannel, let gate,
              await gate.accepts(window) else { return .notSent(.unavailable) }
        if let reason = ready() { return .notSent(reason) }
        guard channel === peer else { return .notSent(.unconfirmed) }
        working = true
        defer { finishReservation() }
        let saved: Entry
        switch reserveCredential(selected) {
        case .success(let entry): saved = entry
        case .failure(let reason):
            await closePeer()
            return .notSent(reason)
        }
        validatingAccount = selected.account
        defer { validatingAccount = nil }
        let reply = await keys.press(key, boundTo: selected, window: window)
        let result: KeyDispatch = reply == .sent && (channel !== peer || Task.isCancelled) ? .uncertain : reply
        do { try settle(selected, saved: saved, denied: result == .pairingRejected) }
        catch {
            await closePeer()
            if result == .pairingRejected { return .pairingRejected }
            return window.wasClaimed ? .uncertain : .notSent(.storageUnavailable)
        }
        if result == .pairingRejected || result == .notSent(.reconfirmDevice), channel === peer { await closePeer() }
        return result
    }

    private func finishReservation() {
        working = false
        drainingNativeOperation = false
        if !closing { releaseStops() }
    }

    private func releaseStops() {
        if !closing && !drainingNativeOperation { closingConnection = nil }
        stopTimeout?.cancel()
        stopTimeout = nil
        for waiter in stopWaiters { waiter.resume() }
        stopWaiters.removeAll()
    }

    // Clear authority synchronously. Repeated requests share the same close.
    private func beginClose() {
        guard let peer = channel else { return }
        closing = true
        channel = nil
        selected = nil
        closingConnection = connection
        connection = nil
        connected = false
        Task {
            await peer.close()
            closing = false
            if !drainingNativeOperation { releaseStops() }
        }
    }

    private func waitForStop() async {
        if stopTimeout == nil {
            stopTimeout = Task {
                do { try await Task.sleep(for: stopGrace) } catch { return }
                guard !Task.isCancelled else { return }
                // Release callers only. Keep the operation and peer locked
                // until their real callbacks return, even after a timeout.
                releaseStops()
            }
        }
        await withCheckedContinuation { stopWaiters.append($0) }
    }

    // Internal failures arrive before reservation or after settlement.
    // Never wait on the operation that is requesting its own close.
    private func closePeer() async {
        drainingNativeOperation = false
        beginClose()
        if closing { await waitForStop() }
    }

    public func stop() async {
        beginClose()
        // The operator session handles late fixed-launcher responses itself.
        if closing || drainingNativeOperation { await waitForStop() }
    }

    /// Local-only removal. The TV may still show its pairing entry.
    public func forget(selected: Target) async throws {
        deleting += 1
        defer { deleting -= 1 }
        if validatingAccount == selected.account { validatingAccount = nil }
        await stop()
        do { try store.delete(selected.account) }
        catch { throw PairingFailure.deletionFailed }
    }
}
