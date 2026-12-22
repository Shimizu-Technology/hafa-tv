import Foundation
import HafaTVPairing
import HafaTVOperator

public enum PairingStep: Equatable, Sendable {
    /// The local authorization gate is closed. Nothing reaches the adapter.
    case off
    case idle, searching, choosing, inspecting, confirming, checkingSaved, notPaired
    case requestingPIN, enteringPIN, verifying, verified, needsForget, forgetting, stopping
}

/// Fixed operator messages. Nothing here repeats an address, identity, code or entered text.
public enum PairingNotice: Equatable, Sendable {
    case noneFound, searchFailed, unreachable, busy, unverified, changedIdentity, pinRejected, wrongPIN
    case launchUnconfirmed, noLongerAccepted, storageUnavailable, cancelled, stopped, deactivated
    case cleanupFailed, forgottenCleanupFailed, deletionAndCleanupFailed
    case forgotten, deletionFailed, interruptedVerification, ownerBusy, ownerUnavailable
}

/// The signed Jellyfin mode also requires a separate review for each verified selection.
public enum PairingPresentation: Equatable, Sendable {
    /// The pairing preview. No launch exists.
    case preview
    /// Stage A: Start and Relaunch open the fixed launcher page. Tile choices stay simulated.
    case fixedRehearsal
    /// A Stage A build whose signature, bundle flag or settings failed. Pairing stays off.
    case fixedRehearsalUnavailable
    /// Stage B: Start and Relaunch open the fixed launcher page. Choosing Jellyfin opens
    /// the approved Jellyfin page, which the operator confirms on this Mac.
    case jellyfin
    /// A Stage B build whose signature, bundle flag, Jellyfin settings or review failed. Pairing stays off.
    case jellyfinUnavailable
    /// Seven favorites: the fixed launcher page, the approved Jellyfin page confirmed on this Mac
    /// and the apps recorded from this TV, each verified by the TV's own readback.
    case favorites
    /// A favorites build whose signature, bundle flag, Jellyfin settings or review failed. Pairing stays off.
    case favoritesUnavailable

    /// Builds whose sessions start only after the operator approves the verified TV.
    var needsApproval: Bool { self == .jellyfin || self == .favorites }

    /// The operator panel's wording for this build.
    public var operatorPage: OperatorPage {
        switch self {
        case .preview, .fixedRehearsalUnavailable, .jellyfinUnavailable, .favoritesUnavailable: .simulated
        case .fixedRehearsal: .fixedPage
        case .jellyfin: .jellyfin
        case .favorites: .favorites
        }
    }
}

/// The host configuration may read this while the pairing is verified. Address and port only.
public struct PairedEndpoint: Equatable, Sendable, PrivateValue {
    public let address: String
    public let port: Int
}

/// One owner for the operator's pairing flow. Every step needs a separate local action.
/// No discovery on appear, no retries and no TV commands.
@MainActor
public final class PairingModel: ObservableObject {
    @Published public private(set) var step: PairingStep
    @Published public private(set) var notice: PairingNotice?
    @Published public private(set) var candidates: [DiscoveredTV] = []
    @Published public private(set) var selection: DiscoveredTV.ID?
    @Published public private(set) var inspected: InspectedTV?
    @Published public private(set) var confirmingForget = false

    @Published public private(set) var rehearsal: OperatorSession?
    private let makeSession: (PairedEndpoint) -> OperatorSession?
    public let isAuthorized: Bool
    public let presentation: PairingPresentation
    let signedOutCheck: Bool
    private let adapter: any PairingAdapter
    private var operation: Task<Void, Never>?
    private var generation = 0
    private var pinRequest: CheckedContinuation<PIN, any Error>?
    private var teardown: Task<Void, Never>?

    /// `locallyAuthorized` must come from a deliberate local build or operator setting, never a page.
    public init(adapter: any PairingAdapter, locallyAuthorized: Bool = false,
                presentation: PairingPresentation = .preview,
                signedOutCheck: Bool = false,
                makeSession: @escaping (PairedEndpoint) -> OperatorSession? = { _ in nil }) {
        self.signedOutCheck = signedOutCheck
        self.makeSession = makeSession
        self.adapter = adapter
        self.presentation = presentation
        isAuthorized = locallyAuthorized
        step = locallyAuthorized ? .idle : .off
    }

    public var isVerified: Bool { step == .verified }

    /// In memory only, and only while verified. Never pass it through a page or a log.
    public var pairedEndpoint: PairedEndpoint? {
        guard step == .verified, let tv = inspected?.tv else { return nil }
        return PairedEndpoint(address: tv.address, port: tv.port)
    }

    public var canSearch: Bool { [.idle, .choosing].contains(step) }
    public var canInspect: Bool { step == .choosing && selection != nil }
    public var canForget: Bool { inspected != nil && [.notPaired, .verified, .needsForget].contains(step) }
    public var canCancel: Bool {
        [.searching, .choosing, .inspecting, .confirming, .checkingSaved, .notPaired,
         .requestingPIN, .enteringPIN, .verifying, .needsForget].contains(step)
    }
    public var canStop: Bool { ![.off, .idle, .stopping].contains(step) }

    // MARK: Operator actions

    public func search() {
        guard canSearch else { return }
        candidates = []
        selection = nil
        notice = nil
        step = .searching
        run { model, adapter in
            let found = try await adapter.search()
            return { model.found(found) }
        }
    }

    public func select(_ id: DiscoveredTV.ID?) {
        guard step == .choosing, id == nil || candidates.contains(where: { $0.id == id }) else { return }
        selection = id
    }

    public func inspect() {
        guard canInspect, let tv = candidates.first(where: { $0.id == selection }) else { return }
        notice = nil
        step = .inspecting
        run { model, adapter in
            let result = try await adapter.inspect(tv)
            return { model.inspected = result; model.step = .confirming }
        }
    }

    /// The operator confirms the TV in front of them. A saved pairing is reused,
    /// otherwise the model waits for a separate Pair action.
    public func confirm() {
        guard step == .confirming, let tv = inspected else { return }
        step = .checkingSaved
        run { model, adapter in
            do {
                try await adapter.resume(tv)
                return { model.verified() }
            } catch PairingFailure.missingPairing {
                return { model.step = .notPaired }
            }
        }
    }

    public func pair() {
        guard step == .notPaired, !confirmingForget, let tv = inspected else { return }
        notice = nil
        step = .requestingPIN
        let mine = generation + 1  // run() advances the generation before the body starts.
        run { model, adapter in
            try await adapter.pair(tv, confirmed: true) { [weak model] in
                guard let model else { throw CancellationError() }
                return try await model.awaitPIN(mine)
            }
            return { model.verified() }
        }
    }

    /// Validates locally first. A malformed entry is never sent and the prompt stays open.
    public func submitPIN(_ digits: String) {
        guard step == .enteringPIN, let request = pinRequest else { return }
        guard let pin = try? PIN(digits) else { notice = .wrongPIN; return }
        pinRequest = nil
        notice = nil
        step = .verifying
        request.resume(returning: pin)
    }

    private func verified() {
        recordOutcome = nil
        step = .verified
        if !presentation.needsApproval, let endpoint = pairedEndpoint { rehearsal = makeSession(endpoint) }
    }

    /// Bind the local decision to this inspection and the immutable launch settings.
    /// Ending the selection retires its only session and discards the approval.
    func approveJellyfin(for inspection: UUID) {
        guard presentation.needsApproval, step == .verified, inspected?.id == inspection,
              !confirmingForget, rehearsal == nil, !recording, let endpoint = pairedEndpoint else { return }
        rehearsal = makeSession(endpoint) ?? OperatorSession(configuration: nil)
    }

    // MARK: Recording favorite apps (seven-favorite builds only)

    /// The favorites session being torn down after its bridge ended, and whether it was refused.
    private weak var retiringNative: OperatorSession?
    private var lateRefusal = false

    @Published public private(set) var recording = false
    @Published public private(set) var recordOutcome: FavoriteRecordOutcome?

    /// The apps the current verification can open, and what was saved since it began.
    public var favoriteApps: FavoriteAppsSummary? {
        guard presentation == .favorites, step == .verified, let tv = inspected,
              let adapter = adapter as? any FavoriteRecordingAdapter else { return nil }
        return adapter.favoriteSummary(for: tv)
    }

    /// One read of the app the TV shows now, saved for `app` in the private apps file. Allowed
    /// only before this TV is approved, so it never overlaps a launcher session.
    public func record(_ app: String) {
        guard presentation == .favorites, step == .verified, rehearsal == nil, !recording, !confirmingForget,
              let native = NativeApp(rawValue: app), let tv = inspected,
              let adapter = adapter as? any FavoriteRecordingAdapter else { return }
        recording = true
        recordOutcome = nil
        let generation = generation
        Task { [weak self] in
            let outcome = await adapter.recordFavorite(native, for: tv)
            // A read that outlived Stop belongs to an old generation: reset already cleared it.
            guard let self, self.generation == generation else { return }
            self.recording = false
            guard self.inspected?.id == tv.id, self.step == .verified,
                  self.rehearsal == nil else { return }
            self.recordOutcome = outcome
            switch outcome {
            case .pairingEnded:
                // The coordinator already closed the connection and blocked the credential.
                self.step = .needsForget
                self.notice = .noLongerAccepted
            case .readFailed:
                // The connection may have ended. Never leave a disconnected TV looking verified.
                _ = self.end(notice: .unreachable)
            default:
                break
            }
        }
    }

    public func requestForget() {
        guard canForget else { return }
        confirmingForget = true
    }

    public func dismissForget() { confirmingForget = false }

    /// Requires the operator's explicit inline confirmation.
    public func forget(confirmed: Bool) {
        let wasConfirming = confirmingForget
        confirmingForget = false
        guard confirmed, wasConfirming, canForget, let tv = inspected else { return }
        let priorCleanupFailure = notice == .deletionAndCleanupFailed || notice == .cleanupFailed
        notice = nil
        let child = retireRehearsal()
        step = .forgetting
        let adapter = adapter
        begin()
        // A record in flight belongs to the old generation and is ignored when it returns.
        recording = false
        let mine = generation
        operation = Task { [weak self] in
            await child?.stop()
            let removed: Bool
            do { try await adapter.forget(tv); removed = true }
            catch { removed = false }
            guard let self, self.generation == mine else { return }
            self.operation = nil
            let cleanupFailed = priorCleanupFailure || child?.cleanupFailed == true
            if removed {
                self.reset(step: .idle, notice: cleanupFailed ? .forgottenCleanupFailed : .forgotten)
            } else {
                self.step = .needsForget
                self.notice = cleanupFailed ? .deletionAndCleanupFailed : .deletionFailed
            }
        }
    }

    /// Cancels the in-progress step. Use Stop to end a verified pairing.
    @discardableResult
    public func cancel() -> Task<Void, Never>? {
        guard canCancel else { return nil }
        return end(notice: .cancelled)
    }

    /// Always available while anything is open. The parent awaits this before tearing down.
    public func stop() async {
        await beginStop()?.value
    }

    /// Invalidate immediately in synchronous window callbacks. Quit joins this same teardown.
    @discardableResult
    public func beginStop() -> Task<Void, Never>? {
        end(notice: .stopped)
    }

    /// The window left the foreground. Unverified work ends; a verified pairing stays until Stop.
    @discardableResult
    public func deactivate() -> Task<Void, Never>? {
        if confirmingForget { dismissForget() }
        guard step != .verified, step != .forgetting, canStop else { return nil }
        return end(notice: .deactivated)
    }

    /// The host's launch callback reports each coordinator result for the session it belongs to.
    /// A result that ended the coordinator's session leaves the verified state at once and
    /// retires that session. Results from a retired or replaced session are ignored.
    /// Synchronous: the callback must never wait for its own session to stop.
    package func launcherReturned(_ result: LauncherDispatch, from session: OperatorSession) {
        guard result.endsSession, step == .verified, let child = rehearsal, child === session else { return }
        begin()
        child.retireAfterLaunch(mayHaveReachedTV: result.mayHaveReachedTV)
        let next: (PairingStep, PairingNotice) = switch result {
        case .pairingRejected, .notSent(.forgetRequired): (.needsForget, .noLongerAccepted)
        case .notSent(.storageUnavailable): (.idle, .storageUnavailable)
        case .notSent(.reconfirmDevice): (.idle, .changedIdentity)
        case .uncertain: (.idle, .launchUnconfirmed)
        default: (.idle, .stopped)
        }
        leaveVerified(child, next: next)
    }

    /// The favorites session's native bridge ended. Every end closes the coordinator's
    /// connection, so a later Start could not reach the TV: leave the verified state now.
    /// Ends from a retired or replaced session are ignored.
    package func nativeBridgeEnded(_ end: NativeBridgeEnd, from session: OperatorSession) {
        // A refusal that arrives while this session is still being torn down keeps Forget.
        if end == .pairingRejected, let retiring = retiringNative, retiring === session {
            lateRefusal = true
            return
        }
        guard presentation == .favorites, step == .verified, let child = rehearsal, child === session else { return }
        begin()
        child.retire()
        let next: (PairingStep, PairingNotice) = switch end {
        case .pairingRejected: (.needsForget, .noLongerAccepted)
        case .stopped: (.idle, .stopped)
        case .failed: (.idle, .unreachable)
        }
        leaveVerified(child, next: next)
    }

    private func leaveVerified(_ child: OperatorSession, next planned: (PairingStep, PairingNotice)) {
        rehearsal = nil
        confirmingForget = false
        step = .stopping
        retiringNative = child
        lateRefusal = false
        let mine = generation
        let adapter = adapter
        teardown = Task { @MainActor [weak self] in
            await child.stop()
            // The session's own close may have reported a refusal after the end that started this.
            var next = planned
            if let self, self.retiringNative === child {
                if self.lateRefusal { next = (.needsForget, .noLongerAccepted) }
                self.retiringNative = nil
                self.lateRefusal = false
            }
            // Forget stays available for a refused pairing. Anything else needs a fresh selection.
            if next.0 == .idle { await adapter.stop() }
            guard let self else { return }
            self.teardown = nil
            guard self.generation == mine else { return }
            let notice = child.cleanupFailed ? .cleanupFailed : next.1
            if next.0 == .idle { self.reset(step: .idle, notice: notice) }
            else { self.step = next.0; self.notice = notice }
        }
    }

    // MARK: Internals

    private func found(_ list: [DiscoveredTV]) {
        candidates = list
        selection = nil
        if list.isEmpty {
            step = .idle
            notice = .noneFound
        } else {
            step = .choosing
        }
    }

    private func awaitPIN(_ mine: Int) async throws -> PIN {
        guard generation == mine, step == .requestingPIN, pinRequest == nil else { throw CancellationError() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                pinRequest = continuation
                step = .enteringPIN
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                if self?.generation == mine { self?.cancelPIN() }
            }
        }
    }

    private func cancelPIN() {
        pinRequest?.resume(throwing: CancellationError())
        pinRequest = nil
    }

    private func begin() {
        generation += 1
    }

    /// Runs one adapter call. Results from a superseded generation are dropped.
    private func run(_ body: @escaping @MainActor (PairingModel, any PairingAdapter) async throws -> @MainActor () -> Void) {
        begin()
        let mine = generation
        let adapter = adapter
        operation = Task { [weak self] in
            guard let self, self.generation == mine, !Task.isCancelled else { return }
            do {
                let apply = try await body(self, adapter)
                guard self.generation == mine else { return }
                self.operation = nil
                apply()
            } catch {
                guard self.generation == mine else { return }
                self.operation = nil
                self.fail(error)
            }
        }
    }

    private func fail(_ error: any Error) {
        cancelPIN()
        if let failure = error as? OwnershipError {
            reset(step: .idle, notice: failure == .occupied ? .ownerBusy : .ownerUnavailable)
            return
        }
        switch error as? PairingFailure {
        case .reconfirmDevice? where inspected == nil:
            reset(step: .idle, notice: .unverified)
        case .reconfirmDevice?:
            step = .needsForget
            notice = .changedIdentity
        case .forgetRequired?:
            step = .needsForget
            notice = .noLongerAccepted
        case .pairingRejected?:
            step = .notPaired
            notice = .pinRejected
        case .storageUnavailable?:
            reset(step: .idle, notice: .storageUnavailable)
        case .busy?:
            reset(step: .idle, notice: .busy)
        case .cancelled?:
            reset(step: .idle, notice: .cancelled)
        case .unavailable? where step == .searching:
            reset(step: .idle, notice: .searchFailed)
        default:
            reset(step: .idle, notice: .unreachable)
        }
    }

    // Revoke the session before publishing its removal. Teardown awaits the same shutdown.
    private func retireRehearsal() -> OperatorSession? {
        let child = rehearsal
        child?.retire()
        rehearsal = nil
        return child
    }

    // Invalidate synchronously on the UI event, before a queued completion can verify the model.
    private func end(notice: PairingNotice) -> Task<Void, Never>? {
        if let teardown { return teardown }
        // Forget always finishes and reports its own result, including a deletion failure.
        if step == .forgetting { return operation }
        guard isAuthorized, step != .idle || operation != nil else { return nil }
        // A validated pairing may already be committed before its result reaches this actor.
        // Only explicit Forget may remove it.
        let result: PairingNotice = step == .verifying ? .interruptedVerification : notice
        begin()
        let child = retireRehearsal()
        step = .stopping
        confirmingForget = false
        cancelPIN()
        // A favorites session's bridge may still report a refusal while it closes.
        if presentation == .favorites, let child {
            retiringNative = child
            lateRefusal = false
        }
        let running = operation
        operation = nil
        running?.cancel()
        let adapter = adapter
        let task = Task { @MainActor [weak self] in
            await child?.stop()
            if let self, let child, self.retiringNative === child {
                let refused = self.lateRefusal
                self.retiringNative = nil
                self.lateRefusal = false
                if refused {
                    // The TV refused the pairing and the coordinator blocked it. Keep the
                    // inspected TV so Forget is offered now, as after any other refusal.
                    await running?.value
                    self.teardown = nil
                    self.step = .needsForget
                    self.notice = .noLongerAccepted
                    return
                }
            }
            await adapter.stop()
            await running?.value
            self?.reset(step: .idle, notice: child?.cleanupFailed == true ? .cleanupFailed : result)
            self?.teardown = nil
        }
        teardown = task
        return task
    }

    private func reset(step: PairingStep, notice: PairingNotice?) {
        recordOutcome = nil
        recording = false
        candidates = []
        selection = nil
        inspected = nil
        confirmingForget = false
        self.step = step
        self.notice = notice
    }
}
