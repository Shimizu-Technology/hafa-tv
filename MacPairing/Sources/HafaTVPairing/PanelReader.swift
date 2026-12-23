import CryptoKit
import Foundation

/// Canonical identity of one `/app/current` reply, separate from any display name.
/// An incomplete or odd reply has no identity (`sha256 == nil`) and equals nothing, itself included.
package struct ReadingIdentity: Equatable, Sendable, PrivateValue {
    package let sha256: String?
    package var isPresent: Bool { sha256 != nil }

    package static let none = ReadingIdentity(sha256: nil)

    init(sha256: String?) {
        self.sha256 = sha256
    }

    package static func == (lhs: Self, rhs: Self) -> Bool {
        guard let left = lhs.sha256, let right = rhs.sha256 else { return false }
        return left == right
    }
}

/// A panel reading together with its raw-value identity and the monotonic moment
/// its reply arrived, kept apart from display classification.
package struct PanelObservation: Sendable, PrivateValue {
    package let reading: PanelReading
    package let identity: ReadingIdentity
    package let arrivedAt: ContinuousClock.Instant
}

package enum PanelReading: Equatable, Sendable, PrivateValue {
    case off, otherInput, smartCast(CurrentAppReading), unknown
    /// SmartCast app whose MESSAGE is not a fixed address (for example Vizio Home
    /// after power-on reports a bundle descriptor). Only the slot is kept, so the
    /// watcher can recognize the recorded Home slot. It never authorizes a launch.
    case smartCastSlot(VizioAppIdentifier.Slot)
}

/// Detailed readback for the TV probe tool: preserves the raw input name, raw MESSAGE
/// (even when non-URL), and exact SHA-256 fingerprints with and without MESSAGE.
package struct DetailedPanelReading: Equatable, Sendable, PrivateValue {
    package let panel: PanelReading
    package let power: String
    package let inputName: String?
    package let appID: String?
    package let namespace: Int?
    package let rawMessage: String?
    package let fingerprint: String
    package let slotFingerprint: String

    package var shortFingerprint: String { String(fingerprint.prefix(12)) }
    package var slotShortFingerprint: String { String(slotFingerprint.prefix(12)) }

    package init(panel: PanelReading, power: String, inputName: String?,
                 appID: String?, namespace: Int?, rawMessage: String?,
                 fingerprint: String, slotFingerprint: String) {
        self.panel = panel
        self.power = power
        self.inputName = inputName
        self.appID = appID
        self.namespace = namespace
        self.rawMessage = rawMessage
        self.fingerprint = fingerprint
        self.slotFingerprint = slotFingerprint
    }

    package static func fingerprintHash(power: String, inputName: String?,
                                        value: Any?, includeMessage: Bool) -> String {
        var envelope: [String: Any] = ["power": power]
        envelope["input"] = inputName ?? NSNull()
        if let dict = value as? [String: Any] {
            if !includeMessage {
                var stripped = dict
                stripped.removeValue(forKey: "MESSAGE")
                envelope["value"] = stripped
            } else {
                envelope["value"] = dict
            }
        } else if let value {
            envelope["value"] = value
        } else {
            envelope["value"] = NSNull()
        }
        let data = (try? JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys])) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

/// Read-only polling uses a separate pinned session. It cannot take the
/// coordinator's native baseline/dispatch slot or rotate credentials each tick.
package actor PanelReader {
    static let powerPath = "/state/device/power_mode"
    static let inputPath = "/menu_native/dynamic/tv_settings/devices/current_input"
    private var transport: any VizioTransport
    private let reconnect: @Sendable () -> any VizioTransport
    private let onDenial: @Sendable () -> Void
    private var failures = 0
    package var recovering: Bool { failures > 0 }
    private let token: PairingToken
    private let now: @Sendable () -> ContinuousClock.Instant

    package init(
        candidate: PairingCandidate,
        registry: VerifiedNativeAppRegistry,
        store: FilePairingStore,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now }
    ) throws {
        guard registry.target == candidate.target, registry.firmware == candidate.firmware else {
            throw PairingFailure.forgetRequired
        }
        let endpoint = try candidate.endpoint.withNativeApps(registry)
        try self.init(target: candidate.target, store: store, now: now) { PinnedTransport(endpoint, pollTimeout: 2) }
    }

    init(
        target: Target,
        store: FilePairingStore,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        connect: @escaping @Sendable () -> any VizioTransport
    ) throws {
        guard try store.matches(target), case .credential(let record) = try store.read(target.account) else {
            throw PairingFailure.forgetRequired
        }
        self.init(token: try PairingToken(bytes: record.token), onDenial: {
            // Persist before returning to the recorder or waiting for child
            // shutdown. A storage failure must still stop the live session.
            try? store.block(target)
        }, now: now, connect: connect)
    }

    package init(
        token: PairingToken,
        onDenial: @escaping @Sendable () -> Void = {},
        now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        connect: @escaping @Sendable () -> any VizioTransport
    ) {
        self.onDenial = onDenial
        transport = connect()
        reconnect = connect
        self.token = token
        self.now = now
    }

    /// Recording still requires two definite readings. Only the watcher
    /// tolerates transport failures, and it never retries a command.
    package func poll() async throws -> PanelReading {
        try await pollObserved().reading
    }

    package func pollObserved() async throws -> PanelObservation {
        do {
            let observation = try await readObserved()
            failures = 0
            return observation
        } catch PairingFailure.unavailable {
            try Task.checkCancellation()
            failures += 1
            if failures >= 3 { throw PairingFailure.unavailable }
            if failures == 2 {
                await transport.close()
                transport = reconnect() // same endpoint, registry and TLS pin
            }
            return PanelObservation(reading: .unknown, identity: .none, arrivedAt: now())
        }
    }

    /// Same three-strike rule and reconnect as `poll()`, preserving detailed
    /// fields and fingerprints for the probe tool.
    package func pollDetailed() async throws -> DetailedPanelReading {
        do {
            let reading = try await readDetailed()
            failures = 0
            return reading
        } catch PairingFailure.unavailable {
            try Task.checkCancellation()
            failures += 1
            if failures >= 3 { throw PairingFailure.unavailable }
            if failures == 2 {
                await transport.close()
                transport = reconnect() // same endpoint, registry and TLS pin
            }
            let fp = DetailedPanelReading.fingerprintHash(power: "unknown", inputName: nil, value: nil, includeMessage: true)
            return DetailedPanelReading(panel: .unknown, power: "unknown", inputName: nil,
                                        appID: nil, namespace: nil, rawMessage: nil,
                                        fingerprint: fp, slotFingerprint: fp)
        }
    }

    package func close() async { await transport.close() }

    private func get(_ path: String) async throws -> Data {
        let data = try await transport.exchange(.init(path: path, body: nil, token: token))
        if VizioChannel.isExplicitDenial(data) {
            onDenial()
            throw PairingFailure.pairingRejected
        }
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (root["STATUS"] as? [String: Any])?["RESULT"] as? String == "SUCCESS" else {
            throw PairingFailure.unavailable
        }
        return data
    }

    private struct Response<T: Decodable>: Decodable {
        struct Row: Decodable { let VALUE: T }
        let ITEM: Row?
        let ITEMS: [Row]?
        var value: T? {
            let rows = [ITEM].compactMap { $0 } + (ITEMS ?? [])
            return rows.count == 1 ? rows.first?.VALUE : nil
        }
    }

    static func power(_ data: Data) -> Bool? {
        switch try? JSONDecoder().decode(Response<Int>.self, from: data).value {
        case 0: false
        case 1: true
        default: nil
        }
    }

    static func inputName(_ data: Data) -> String? {
        guard let name = try? JSONDecoder().decode(Response<String>.self, from: data).value,
              !name.isEmpty else { return nil }
        return name
    }

    static func smartCast(_ data: Data) -> Bool? {
        guard let name = inputName(data) else { return nil }
        return ["SMARTCAST", "CAST"].contains(name.uppercased())
    }

    package func read() async throws -> PanelReading {
        try await readObserved().reading
    }

    /// Reads power, input and current app, recording the raw app identity and
    /// the monotonic moment the reply arrived apart from display classification.
    package func readObserved() async throws -> PanelObservation {
        guard let on = Self.power(try await get(Self.powerPath)) else {
            return PanelObservation(reading: .unknown, identity: .none, arrivedAt: now())
        }
        guard on else {
            return PanelObservation(reading: .off, identity: .none, arrivedAt: now())
        }
        guard let smartCast = Self.smartCast(try await get(Self.inputPath)) else {
            return PanelObservation(reading: .unknown, identity: .none, arrivedAt: now())
        }
        guard smartCast else {
            return PanelObservation(reading: .otherInput, identity: .none, arrivedAt: now())
        }
        return try await readCurrentAppObserved()
    }

    /// Reads only `/app/current`, returning the reading, raw-value identity and arrival time.
    package func readCurrentAppObserved() async throws -> PanelObservation {
        let data = try await get(NativeAppLaunch.currentAppPath)
        let arrivedAt = now()
        let reading = NativeAppLaunch.decodeCurrentApp(data)
        let panel: PanelReading
        if reading == .unknown, let slot = Self.slot(data) {
            panel = .smartCastSlot(slot)
        } else {
            panel = .smartCast(reading)
        }
        return PanelObservation(reading: panel, identity: Self.identity(of: data), arrivedAt: arrivedAt)
    }

    package func readDetailed() async throws -> DetailedPanelReading {
        guard let on = Self.power(try await get(Self.powerPath)) else {
            let fp = DetailedPanelReading.fingerprintHash(power: "unknown", inputName: nil, value: nil, includeMessage: true)
            return DetailedPanelReading(panel: .unknown, power: "unknown", inputName: nil,
                                        appID: nil, namespace: nil, rawMessage: nil,
                                        fingerprint: fp, slotFingerprint: fp)
        }
        guard on else {
            let fp = DetailedPanelReading.fingerprintHash(power: "off", inputName: nil, value: nil, includeMessage: true)
            return DetailedPanelReading(panel: .off, power: "off", inputName: nil,
                                        appID: nil, namespace: nil, rawMessage: nil,
                                        fingerprint: fp, slotFingerprint: fp)
        }
        let inputData = try await get(Self.inputPath)
        guard let name = Self.inputName(inputData) else {
            let fp = DetailedPanelReading.fingerprintHash(power: "on", inputName: nil, value: nil, includeMessage: true)
            return DetailedPanelReading(panel: .unknown, power: "on", inputName: nil,
                                        appID: nil, namespace: nil, rawMessage: nil,
                                        fingerprint: fp, slotFingerprint: fp)
        }
        guard ["SMARTCAST", "CAST"].contains(name.uppercased()) else {
            let fp = DetailedPanelReading.fingerprintHash(power: "on", inputName: name, value: nil, includeMessage: true)
            return DetailedPanelReading(panel: .otherInput, power: "on", inputName: name,
                                        appID: nil, namespace: nil, rawMessage: nil,
                                        fingerprint: fp, slotFingerprint: fp)
        }
        let data = try await get(NativeAppLaunch.currentAppPath)
        return Self.decodeDetailed(inputName: name, appData: data)
    }

    package static func decodeDetailed(inputName: String, appData: Data) -> DetailedPanelReading {
        let reading = NativeAppLaunch.decodeCurrentApp(appData)
        let panel: PanelReading
        if reading == .unknown, let slot = Self.slot(appData) {
            panel = .smartCastSlot(slot)
        } else {
            panel = .smartCast(reading)
        }
        let rawValue = ((try? JSONSerialization.jsonObject(with: appData) as? [String: Any])?["ITEM"] as? [String: Any])?["VALUE"]
        let dict = rawValue as? [String: Any]
        let appID = dict?["APP_ID"] as? String
        let namespace = dict?["NAME_SPACE"] as? Int
        let rawMessage: String?
        if let msg = dict?["MESSAGE"] as? String, !msg.isEmpty {
            rawMessage = msg
        } else {
            rawMessage = nil
        }
        let fullFP = DetailedPanelReading.fingerprintHash(power: "on", inputName: inputName, value: rawValue, includeMessage: true)
        let slotFP = DetailedPanelReading.fingerprintHash(power: "on", inputName: inputName, value: rawValue, includeMessage: false)
        return DetailedPanelReading(panel: panel, power: "on", inputName: inputName,
                                    appID: appID, namespace: namespace, rawMessage: rawMessage,
                                    fingerprint: fullFP, slotFingerprint: slotFP)
    }

    /// SHA-256 of the raw app `VALUE` object with keys sorted, from a `SUCCESS` reply
    /// with exactly one app. Any incomplete or odd reply yields `.none` (no identity,
    /// equal to nothing including itself).
    package static func identity(of data: Data) -> ReadingIdentity {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (root["STATUS"] as? [String: Any])?["RESULT"] as? String == "SUCCESS" else {
            return .none
        }
        let hasItem = root.keys.contains("ITEM")
        let hasItems = root.keys.contains("ITEMS")
        guard hasItem != hasItems else { return .none }
        let item: [String: Any]
        if hasItem {
            guard let single = root["ITEM"] as? [String: Any] else { return .none }
            item = single
        } else {
            guard let items = root["ITEMS"] as? [Any], items.count == 1,
                  let single = items[0] as? [String: Any] else { return .none }
            item = single
        }
        guard let value = item["VALUE"] as? [String: Any], !value.isEmpty,
              let appID = value["APP_ID"] as? String, !appID.isEmpty,
              let namespace = value["NAME_SPACE"] as? NSNumber,
              CFGetTypeID(namespace) != CFBooleanGetTypeID(),
              !CFNumberIsFloatType(namespace),
              JSONSerialization.isValidJSONObject(value),
              let canonical = try? JSONSerialization.data(
                withJSONObject: value,
                options: [.sortedKeys, .withoutEscapingSlashes]
              ) else {
            return .none
        }
        let digest = SHA256.hash(data: canonical).map { String(format: "%02x", $0) }.joined()
        return ReadingIdentity(sha256: digest)
    }

    /// APP_ID and NAME_SPACE of a SUCCESS `/app/current` reply, ignoring MESSAGE.
    package static func slot(_ data: Data) -> VizioAppIdentifier.Slot? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let value = (root["ITEM"] as? [String: Any])?["VALUE"] as? [String: Any],
              let appID = value["APP_ID"] as? String,
              let namespace = value["NAME_SPACE"] as? Int,
              let plain = try? VizioAppIdentifier(appID: appID, namespace: namespace) else { return nil }
        return plain.slot
    }
}
