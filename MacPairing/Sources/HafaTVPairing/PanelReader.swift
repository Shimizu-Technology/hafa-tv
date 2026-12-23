import Foundation

package enum PanelReading: Equatable, Sendable, PrivateValue {
    case off, otherInput, smartCast(CurrentAppReading), unknown
    /// SmartCast app whose MESSAGE is not a fixed address (for example Vizio Home
    /// after power-on reports a bundle descriptor). Only the slot is kept, so the
    /// watcher can recognize the recorded Home slot. It never authorizes a launch.
    case smartCastSlot(VizioAppIdentifier.Slot)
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

    init(token: PairingToken, onDenial: @escaping @Sendable () -> Void = {},
         connect: @escaping @Sendable () -> any VizioTransport) {
        self.onDenial = onDenial
        transport = connect()
        reconnect = connect
        self.token = token
    }

    /// Recording still requires two definite readings. Only the watcher
    /// tolerates transport failures, and it never retries a command.
    package func poll() async throws -> PanelReading {
        do {
            let reading = try await read()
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
            return .unknown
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

    static func smartCast(_ data: Data) -> Bool? {
        guard let name = try? JSONDecoder().decode(Response<String>.self, from: data).value,
              !name.isEmpty else { return nil }
        return ["SMARTCAST", "CAST"].contains(name.uppercased())
    }

    package func read() async throws -> PanelReading {
        guard let on = Self.power(try await get(Self.powerPath)) else { return .unknown }
        guard on else { return .off }
        guard let smartCast = Self.smartCast(try await get(Self.inputPath)) else { return .unknown }
        guard smartCast else { return .otherInput }
        let data = try await get(NativeAppLaunch.currentAppPath)
        let reading = NativeAppLaunch.decodeCurrentApp(data)
        if reading == .unknown, let slot = Self.slot(data) { return .smartCastSlot(slot) }
        return .smartCast(reading)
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
