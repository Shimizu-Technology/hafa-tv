import Foundation

/// One identity observation, one PIN exchange or resume, one identity recheck.
/// After acceptance, only the fixed launcher (and, when explicitly configured with
/// a verified registry, current-app GET, verified native app PUT and the remote's keys), one request at a time.
/// The transport must pin the leaf before each write and interrupt I/O on close.
actor VizioChannel: LauncherChannel, NativeAppChannel, KeyChannel {
    private enum State {
        case fresh
        case identified(Target, firmware: String?)
        case waiting(Target, String, Challenge, firmware: String?)
        case issued(Target, PairingToken, firmware: String?)
        case authorized(Target, PairingToken, firmware: String?)
        case spent
        case closed
    }

    private let transport: any VizioTransport
    var verifiedFirmware: String? {
        guard case .authorized(_, _, let firmware) = state else { return nil }
        return firmware
    }

    /// The firmware read with the identity, before any credential. Pairing verifies it again.
    var observedFirmware: String? {
        switch state {
        case .identified(_, let firmware), .waiting(_, _, _, let firmware), .issued(_, _, let firmware),
             .authorized(_, _, let firmware): firmware
        default: nil
        }
    }

    nonisolated let nativeApps: VerifiedNativeAppRegistry?
    private let leaf: Data
    private var state: State = .fresh
    private var pendingCancel: Data?
    private var exchanging = false
    private static let info = "/state/device/deviceinfo"

    init(transport: any VizioTransport, nativeApps: VerifiedNativeAppRegistry? = nil) {
        self.transport = transport
        if let pinned = transport as? PinnedTransport, pinned.nativeApps != nativeApps {
            self.nativeApps = nil
        } else {
            self.nativeApps = nativeApps
        }
        leaf = transport.leafSHA256
    }

    private func check(_ expected: Target? = nil, _ supplied: Target? = nil) throws {
        if case .closed = state { throw PairingFailure.cancelled }
        guard !Task.isCancelled else { throw PairingFailure.cancelled }
        guard !exchanging else { throw PairingFailure.busy }
        guard leaf.count == 32, leaf == transport.leafSHA256, expected == supplied else {
            throw PairingFailure.reconfirmDevice
        }
    }

    private func send(_ path: String, body: Data? = nil, token: PairingToken? = nil) async throws -> Data {
        // Consume the state before suspending. Failure requires a fresh channel.
        state = .spent
        exchanging = true
        defer { exchanging = false }
        do {
            return try await transport.exchange(.init(path: path, body: body, token: token))
        } catch {
            if case .closed = state { throw PairingFailure.cancelled }
            if Task.isCancelled || error is CancellationError { throw PairingFailure.cancelled }
            if error as? PairingFailure == .reconfirmDevice { throw PairingFailure.reconfirmDevice }
            throw PairingFailure.unavailable
        }
    }

    func identity() async throws -> Target {
        try check()
        guard case .fresh = state else { throw PairingFailure.busy }
        let data = try await send(Self.info)
        try check()
        guard try status(data) == "SUCCESS" else { throw PairingFailure.unavailable }
        let observed = try device(data)
        state = .identified(observed.target, firmware: observed.firmware)
        return observed.target
    }

    func requestPIN(clientID: UUID, name: String, boundTo target: Target) async throws {
        try check()
        guard case .identified(let observed, let firmware) = state else { throw PairingFailure.unconfirmed }
        try check(observed, target)
        guard name == "Hafa TV" else { throw PairingFailure.unconfirmed }
        let id = clientID.uuidString.lowercased()
        let body = try JSONEncoder().encode(["DEVICE_ID": id, "DEVICE_NAME": name])
        let data = try await send("/pairing/start", body: body)
        if case .closed = state { throw PairingFailure.cancelled }
        try pairingStatus(data)
        pendingCancel = body
        try check()
        let challenge = try decode(Item<Challenge>.self, data).ITEM
        guard challenge.CHALLENGE_TYPE == 1, challenge.PAIRING_REQ_TOKEN >= 0 else {
            throw PairingFailure.unavailable
        }
        state = .waiting(target, id, challenge, firmware: firmware)
    }

    func pair(pin: PIN, boundTo target: Target) async throws -> PairingToken {
        try check()
        guard case .waiting(let observed, let id, let challenge, let firmware) = state else {
            throw PairingFailure.unconfirmed
        }
        try check(observed, target)
        let response = Response(DEVICE_ID: id, CHALLENGE_TYPE: challenge.CHALLENGE_TYPE,
                                PAIRING_REQ_TOKEN: challenge.PAIRING_REQ_TOKEN, RESPONSE_VALUE: pin.digits)
        let data = try await send("/pairing/pair", body: JSONEncoder().encode(response))
        try check()
        try pairingStatus(data)
        let value = try decode(Item<Credential>.self, data).ITEM.AUTH_TOKEN
        let token = try PairingToken(bytes: Data(value.utf8))
        pendingCancel = nil
        state = .issued(target, token, firmware: firmware)
        return token
    }

    /// Success confirms the same identity and no explicit denial. Public device
    /// info alone cannot establish entitlement to control the TV.
    func validate(token: PairingToken, boundTo target: Target) async throws -> Validation {
        try check()
        let priorFirmware: String?
        switch state {
        case .identified(let observed, let firmware):
            try check(observed, target)
            priorFirmware = firmware
        case .issued(let observed, let issued, let firmware):
            try check(observed, target)
            guard token.bytes == issued.bytes else { throw PairingFailure.unconfirmed }
            priorFirmware = firmware
        default:
            throw PairingFailure.unconfirmed
        }
        let data = try await send(Self.info, token: token)
        // Preserve an explicit denial even if Stop raced the reply. The coordinator
        // restores a saved credential on transport error, never on explicit denial.
        guard leaf == transport.leafSHA256 else { throw PairingFailure.reconfirmDevice }
        let result = try status(data)
        if result == "PAIRING_DENIED" { return .explicitlyRejected }
        try check()
        guard result == "SUCCESS" else { throw PairingFailure.unavailable }
        let observed = try device(data)
        guard observed.target == target else { throw PairingFailure.reconfirmDevice }
        let verifiedFirmware: String? = (priorFirmware != nil && priorFirmware == observed.firmware)
            ? priorFirmware : nil
        state = .authorized(target, token, firmware: verifiedFirmware)
        return .accepted
    }

    /// Sends nothing but the configured launcher. Acceptance or a definite pre-write failure
    /// keeps the session for a later operator attempt. Any other result or a changed pin spends it.
    func openLauncher(_ launcher: FixedLauncher, boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        let token: PairingToken
        let body: Data
        do {
            try check()
            guard case .authorized(let observed, let issued, _) = state else { return .notSent(.unconfirmed) }
            try check(observed, target)
            token = issued
            body = try launcher.body()
        } catch {
            if error as? PairingFailure == .reconfirmDevice { state = .spent }
            return .notSent(error as? PairingFailure ?? .unavailable)
        }
        return await dispatch(body, token: token, window: window)
    }

    /// Reads the current Vizio app over the pinned session only when explicitly configured
    /// with a verified registry matching the observed TV firmware and bound target.
    func readCurrentApp(boundTo target: Target, firmware: String) async -> CurrentAppRead {
        let token: PairingToken
        do {
            try check()
            guard let nativeApps else { return .failed(.unavailable) }
            guard case .authorized(let observed, let issued, let observedFirmware) = state else {
                return .failed(.unconfirmed)
            }
            try check(observed, target)
            guard nativeApps.target == target, nativeApps.firmware == firmware, observedFirmware == firmware else {
                return .failed(.unavailable)
            }
            token = issued
        } catch {
            if error as? PairingFailure == .reconfirmDevice { state = .spent }
            return .failed(error as? PairingFailure ?? .unavailable)
        }
        exchanging = true
        defer { exchanging = false }
        let data: Data
        do {
            data = try await transport.exchange(.init(path: NativeAppLaunch.currentAppPath, body: nil, token: token))
        } catch {
            let failure = error as? PairingFailure
            if leaf != transport.leafSHA256 || failure == .reconfirmDevice {
                if case .authorized = state { state = .spent }
                return .failed(.reconfirmDevice)
            }
            if case .closed = state { return .failed(.cancelled) }
            if let failure { return .failed(failure) }
            if Task.isCancelled || error is CancellationError { return .failed(.cancelled) }
            return .failed(.unavailable)
        }
        guard leaf == transport.leafSHA256 else {
            if case .authorized = state { state = .spent }
            return .failed(.reconfirmDevice)
        }
        if Self.isExplicitDenial(data) {
            if case .authorized = state { state = .spent }
            return .pairingRejected
        }
        guard case .authorized = state, !Task.isCancelled else {
            return .failed(.cancelled)
        }
        guard (try? status(data)) == "SUCCESS" else {
            return .failed(.unavailable)
        }
        return .reading(NativeAppLaunch.decodeCurrentApp(data))
    }

    /// Dispatches one verified native app with an empty MESSAGE on a fresh pinned connection
    /// guarded by a one-use LaunchWindow. Default channels without a registry refuse all calls.
    func launchNativeApp(
        _ app: NativeApp,
        boundTo target: Target,
        firmware: String,
        window: LaunchWindow
    ) async -> LauncherDispatch {
        let token: PairingToken
        let body: Data
        do {
            try check()
            guard let nativeApps else { return .notSent(.unavailable) }
            guard case .authorized(let observed, let issued, let observedFirmware) = state else {
                return .notSent(.unconfirmed)
            }
            try check(observed, target)
            guard nativeApps.target == target, nativeApps.firmware == firmware,
                  observedFirmware == firmware,
                  let encoded = nativeApps.launchBody(for: app) else {
                return .notSent(.unavailable)
            }
            token = issued
            body = encoded
        } catch {
            if error as? PairingFailure == .reconfirmDevice { state = .spent }
            return .notSent(error as? PairingFailure ?? .unavailable)
        }
        return await dispatch(body, token: token, window: window)
    }

    func openRecordedHome(boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        guard case .authorized(let observed, let token, let firmware) = state,
              let nativeApps, let body = nativeApps.homeBody, nativeApps.target == target,
              firmware == nativeApps.firmware else { return .notSent(.unconfirmed) }
        do { try check(observed, target) }
        catch { return .notSent(error as? PairingFailure ?? .unavailable) }
        return await dispatch(body, token: token, window: window)
    }

    /// Presses one key of the remote, once. Unlike a launch, a lost answer doesn't end the session:
    /// one volume step can't be worth taking Hafa TV's own page down with the connection.
    func press(_ key: RemoteKey, boundTo target: Target, window: LaunchWindow) async -> KeyDispatch {
        let token: PairingToken
        let body: Data
        do {
            try check()
            guard case .authorized(let observed, let issued, let firmware) = state else { return .notSent(.unconfirmed) }
            try check(observed, target)
            guard let nativeApps, nativeApps.target == target, firmware == nativeApps.firmware else {
                return .notSent(.unavailable)
            }
            token = issued
            body = try key.body()
        } catch {
            if error as? PairingFailure == .reconfirmDevice { state = .spent }
            return .notSent(error as? PairingFailure ?? .unavailable)
        }
        guard let transport = transport as? any LaunchTransport else { return .notSent(.unavailable) }
        exchanging = true
        defer { exchanging = false }
        let data: Data
        do {
            data = try await transport.dispatch(.init(path: RemoteKey.path, body: body, token: token), window: window)
        } catch let failure as PairingFailure {
            if leaf != transport.leafSHA256 || failure == .reconfirmDevice {
                if case .authorized = state { state = .spent }
                return .notSent(.reconfirmDevice)
            }
            return .notSent(failure)
        } catch is TVRefused {
            return .notTaken
        } catch {
            return .uncertain
        }
        guard leaf == transport.leafSHA256 else {
            if case .authorized = state { state = .spent }
            return .uncertain
        }
        switch try? status(data) {
        case "SUCCESS": return .sent
        case "PAIRING_DENIED":
            if case .authorized = state { state = .spent }
            return .pairingRejected
        case .some: return .notTaken
        case nil: return .uncertain
        }
    }

    private func dispatch(_ body: Data, token: PairingToken, window: LaunchWindow) async -> LauncherDispatch {
        guard let transport = transport as? any LaunchTransport else { return .notSent(.unavailable) }
        exchanging = true
        defer { exchanging = false }
        let data: Data
        do {
            data = try await transport.dispatch(.init(path: FixedLauncher.path, body: body, token: token), window: window)
        } catch let failure as PairingFailure {
            if leaf != transport.leafSHA256 || failure == .reconfirmDevice {
                if case .authorized = state { state = .spent }
                return .notSent(.reconfirmDevice)
            }
            return .notSent(failure)
        } catch {
            if case .authorized = state { state = .spent }
            return .uncertain
        }
        guard leaf == transport.leafSHA256 else {
            if case .authorized = state { state = .spent }
            return .uncertain
        }
        switch try? status(data) {
        case "SUCCESS":
            guard case .authorized = state, !Task.isCancelled else {
                if case .authorized = state { state = .spent }
                return .uncertain
            }
            return .acceptedByTV
        case "PAIRING_DENIED":
            if case .authorized = state { state = .spent }
            return .pairingRejected
        default:
            if case .authorized = state { state = .spent }
            return .uncertain
        }
    }

    func close() async {
        if case .closed = state { return }
        state = .closed
        let body = pendingCancel
        pendingCancel = nil
        if let body, !exchanging, leaf == transport.leafSHA256 {
            // The prompt task may already be cancelled. Only this bounded cleanup
            // runs independently, and close waits for it before invalidating TLS.
            let cancel = VizioRequest(path: "/pairing/cancel", body: body, token: nil)
            await Task.detached { [transport] in
                _ = try? await transport.exchange(cancel)
            }.value
        }
        await transport.close()
    }

    private struct Response: Encodable {
        let DEVICE_ID: String
        let CHALLENGE_TYPE, PAIRING_REQ_TOKEN: Int
        let RESPONSE_VALUE: String
    }
    private struct Envelope: Decodable {
        struct Status: Decodable { let RESULT: String }
        let STATUS: Status
    }
    private struct Item<T: Decodable>: Decodable { let ITEM: T }
    private struct Challenge: Decodable { let CHALLENGE_TYPE, PAIRING_REQ_TOKEN: Int }
    private struct Credential: Decodable { let AUTH_TOKEN: String }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        guard let value = try? JSONDecoder().decode(type, from: data) else {
            throw PairingFailure.unavailable
        }
        return value
    }

    static func isExplicitDenial(_ data: Data) -> Bool {
        (try? JSONDecoder().decode(Envelope.self, from: data).STATUS.RESULT.uppercased()) == "PAIRING_DENIED"
    }

    private func status(_ data: Data) throws -> String {
        try decode(Envelope.self, data).STATUS.RESULT.uppercased()
    }

    private func pairingStatus(_ data: Data) throws {
        switch try status(data) {
        case "SUCCESS": return
        case "PAIRING_DENIED": throw PairingFailure.pairingRejected
        default: throw PairingFailure.unavailable
        }
    }

    // Firmware is optional for the fixed launcher. A malformed version must
    // invalidate native mappings without preventing ordinary pairing.
    private struct Firmware: Decodable {
        let value: String
        init(from decoder: Decoder) throws {
            value = (try? decoder.singleValueContainer().decode(String.self)) ?? ""
        }
    }

    private struct Info: Decodable {
        struct System: Decodable {
            let SERIAL_NUMBER, MODEL_NAME: String?
            let VERSION: Firmware?
        }
        struct Value: Decodable {
            let SERIAL_NUMBER, MODEL_NAME: String?
            let VERSION: Firmware?
            let SYSTEM_INFO: System?
        }
        struct Record: Decodable {
            let SERIAL_NUMBER, MODEL_NAME: String?
            let VERSION: Firmware?
            let VALUE: Value?
        }
        let ITEM: Record?
        let ITEMS: [Record]?
    }

    private func device(_ data: Data) throws -> (target: Target, firmware: String?) {
        let info = try decode(Info.self, data)
        let records = [info.ITEM].compactMap { $0 } + (info.ITEMS ?? [])
        guard records.count == 1, let record = records.first else { throw PairingFailure.reconfirmDevice }
        let value = record.VALUE
        let system = value?.SYSTEM_INFO
        let ids = Set([record.SERIAL_NUMBER, value?.SERIAL_NUMBER, system?.SERIAL_NUMBER].compactMap { $0 })
        let models = Set([record.MODEL_NAME, value?.MODEL_NAME, system?.MODEL_NAME].compactMap { $0 })
        guard ids.count == 1, let id = ids.first, models.count == 1, let model = models.first else {
            throw PairingFailure.reconfirmDevice
        }
        let versions = Set([record.VERSION, value?.VERSION, system?.VERSION].compactMap { $0?.value })
        let firmware: String? = if versions.count == 1, let version = versions.first,
                                   VizioAppIdentifier.isValidIdentifier(version) {
            version
        } else {
            nil
        }
        return (try Target(stableID: id, model: model, leafSHA256: leaf), firmware)
    }
}
