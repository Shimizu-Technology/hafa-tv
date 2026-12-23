import CryptoKit
import Foundation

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

    package init(candidate: PairingCandidate, registry: VerifiedNativeAppRegistry, store: FilePairingStore) throws {
        guard registry.target == candidate.target, registry.firmware == candidate.firmware else {
            throw PairingFailure.forgetRequired
        }
        let endpoint = try candidate.endpoint.withNativeApps(registry)
        try self.init(target: candidate.target, store: store) { PinnedTransport(endpoint, pollTimeout: 2) }
    }

    init(target: Target, store: FilePairingStore, connect: @escaping @Sendable () -> any VizioTransport) throws {
        guard try store.matches(target), case .credential(let record) = try store.read(target.account) else {
            throw PairingFailure.forgetRequired
        }
        self.init(token: try PairingToken(bytes: record.token), onDenial: {
            // Persist before returning to the recorder or waiting for child
            // shutdown. A storage failure must still stop the live session.
            try? store.block(target)
        }, connect: connect)
    }

    package init(token: PairingToken, onDenial: @escaping @Sendable () -> Void = {},
                 connect: @escaping @Sendable () -> any VizioTransport) {
        self.onDenial = onDenial
        transport = connect()
        reconnect = connect
        self.token = token
    }

    /// Recording still requires two definite readings. Only the watcher
    /// tolerates transport failures, and it never retries a command.
    package func poll() async throws -> PanelReading {
        try await pollDetailed().panel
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
        try await readDetailed().panel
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
