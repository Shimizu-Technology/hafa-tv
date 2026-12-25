import Foundation

/// Closed set of the favorites besides Jellyfin, in the order of the row on the TV.
/// Jellyfin stays on the fixed launcher/web runtime with local operator confirmation.
package enum NativeApp: String, CaseIterable, Hashable, Sendable {
    case youtube = "YouTube"
    case disneyPlus = "Disney+"
    case netflix = "Netflix"
    case hulu = "Hulu"
    case spotify = "Spotify"
    case peacock = "Peacock"
    case paramountPlus = "Paramount+"
    case starz = "Starz"
}

/// A Vizio SmartCast (APP_ID, NAME_SPACE) pair matching Node's `destination.mjs` bounds, plus the
/// optional fixed launch address that some Vizio apps carry in MESSAGE. An address is accepted only
/// as the TV itself reported it for that app. It never comes from a page, the child or the network.
package struct VizioAppIdentifier: Hashable, Sendable, PrivateValue {
    package let appID: String
    package let namespace: Int
    package let message: String?

    package init(appID: String, namespace: Int, message: String? = nil) throws {
        guard Self.isValidIdentifier(appID), (0...99).contains(namespace),
              message.map(Self.isValidMessage) ?? true else {
            throw PairingFailure.unavailable
        }
        self.appID = appID
        self.namespace = namespace
        self.message = message
    }

    /// Reported to Node for a registered app's slot showing a different address. It is a positive
    /// observation of some other app, so a launch in progress ends unconfirmed, never verified.
    /// Reserved: no runtime or mapping may use this slot.
    package static let otherAddress = try! VizioAppIdentifier(appID: "hafa-tv-other-address", namespace: 99)

    /// The same app slot without its address. Two identifiers in one slot cannot be told apart in Node.
    package var slot: Slot { Slot(appID: appID, namespace: namespace) }

    package struct Slot: Hashable, Sendable {
        let appID: String
        let namespace: Int
    }

    static func isValidIdentifier(_ value: String) -> Bool {
        (1...64).contains(value.utf8.count) && value.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) ||
                byte == 45 || byte == 46 || byte == 95
        }
    }

    /// One absolute http or https address with a host, at most 512 visible ASCII bytes, no
    /// credentials and none of the characters a JSON body, header or markup could reinterpret.
    package static func isValidMessage(_ value: String) -> Bool {
        let forbidden: Set<UInt8> = [0x22, 0x27, 0x3c, 0x3e, 0x5c, 0x5e, 0x60, 0x7b, 0x7c, 0x7d]
        guard (1...512).contains(value.utf8.count),
              value.utf8.allSatisfy({ (0x21...0x7e).contains($0) && !forbidden.contains($0) }),
              value.hasPrefix("https://") || value.hasPrefix("http://"),
              let components = URLComponents(string: value),
              ["http", "https"].contains(components.scheme),
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil else { return false }
        return true
    }
}

/// One verified native-app mapping for a specific TV firmware.
/// Launch and readback identifiers are recorded separately because they can differ.
package struct VerifiedNativeAppMapping: Equatable, Sendable, PrivateValue {
    package let firmware: String
    package let launch: VizioAppIdentifier
    package let readback: [VizioAppIdentifier]

    package init(firmware: String, launch: VizioAppIdentifier, readback: [VizioAppIdentifier]) throws {
        guard VizioAppIdentifier.isValidIdentifier(firmware),
              (1...4).contains(readback.count),
              Set(readback.map(\.slot)).count == readback.count else {
            throw PairingFailure.unavailable
        }
        self.firmware = firmware
        self.launch = launch
        self.readback = readback
    }
}

/// Explicitly injected, immutable mapping registry bound to one verified TV firmware.
/// Contains no production mappings and accepts no caller-supplied IDs or URLs at launch time.
package struct VerifiedNativeAppRegistry: Equatable, Sendable, PrivateValue {
    package let firmware: String
    package let target: Target
    package let runtime: [VizioAppIdentifier]
    package let mappings: [NativeApp: VerifiedNativeAppMapping]
    private let launchBodies: [NativeApp: Data]
    let homeBody: Data?
    private let allowedBodies: Set<Data>

    package init(
        target: Target,
        firmware: String,
        runtime: [VizioAppIdentifier],
        mappings: [NativeApp: VerifiedNativeAppMapping],
        recordedHome: VizioAppIdentifier? = nil
    ) throws {
        guard VizioAppIdentifier.isValidIdentifier(firmware),
              (1...4).contains(runtime.count),
              Set(runtime).count == runtime.count else {
            throw PairingFailure.unavailable
        }
        guard Set(runtime.map(\.slot)).count == runtime.count, runtime.allSatisfy({ $0.message == nil }) else {
            throw PairingFailure.unavailable
        }
        guard !runtime.contains(where: { $0.slot == VizioAppIdentifier.otherAddress.slot }) else {
            throw PairingFailure.unavailable
        }
        var reserved = Set(runtime.map(\.slot))
        reserved.insert(VizioAppIdentifier.otherAddress.slot)
        if let fixedRuntime = try? VizioAppIdentifier(appID: FixedLauncher.appID, namespace: FixedLauncher.namespace) {
            reserved.insert(fixedRuntime.slot)
        }

        // Node sees only APP_ID and NAME_SPACE, so slots, not whole identifiers, must be disjoint.
        var claimed: Set<VizioAppIdentifier.Slot> = []
        var bodies: [NativeApp: Data] = [:]
        var allowed: Set<Data> = []

        for app in NativeApp.allCases {
            guard let mapping = mappings[app] else { continue }
            guard mapping.firmware == firmware else { throw PairingFailure.unavailable }
            let ownSlots = Set(([mapping.launch] + mapping.readback).map(\.slot))
            guard ownSlots.isDisjoint(with: reserved),
                  ownSlots.isDisjoint(with: claimed) else {
                throw PairingFailure.unavailable
            }
            claimed.formUnion(ownSlots)
            let body = try NativeAppLaunch.body(for: mapping.launch)
            bodies[app] = body
            allowed.insert(body)
        }

        self.firmware = firmware
        self.target = target
        self.runtime = runtime
        self.mappings = mappings
        self.launchBodies = bodies
        if let recordedHome {
            guard !reserved.contains(recordedHome.slot), !claimed.contains(recordedHome.slot) else {
                throw PairingFailure.unavailable
            }
            let body = try NativeAppLaunch.body(for: recordedHome)
            homeBody = body
            allowed.insert(body)
        } else {
            homeBody = nil
        }
        self.allowedBodies = allowed
    }

    package func mapping(for app: NativeApp) -> VerifiedNativeAppMapping? {
        mappings[app]
    }

    func launchBody(for app: NativeApp) -> Data? {
        launchBodies[app]
    }

    /// True only for the exact canonical bytes of a verified mapping in this registry.
    func acceptsLaunchBody(_ data: Data) -> Bool {
        allowedBodies.contains(data)
    }

    /// The reading Node may compare. The launcher's web runtime is the runtime whatever page it
    /// shows. A registered app's slot counts only with exactly its recorded address. Any other
    /// address in that slot is reported as `otherAddress`, a distinct app, so it can never verify
    /// a launch or serve as a baseline. So is any other app that carries an address. Any other
    /// app without one is reported as itself.
    package func canonical(_ reading: CurrentAppReading) -> CurrentAppReading {
        guard case .app(let observed) = reading else { return reading }
        if let runtime = runtime.first(where: { $0.slot == observed.slot }) { return .app(runtime) }
        if let fixed = try? VizioAppIdentifier(appID: FixedLauncher.appID, namespace: FixedLauncher.namespace),
           fixed.slot == observed.slot {
            return .unknown
        }
        for mapping in mappings.values {
            if let readback = mapping.readback.first(where: { $0.slot == observed.slot }) {
                return .app(readback == observed ? readback : VizioAppIdentifier.otherAddress)
            }
        }
        // An unrecorded app with an address could be one of several apps sharing its slot.
        // Dropping the address would make them look alike, so it reads as the reserved other app.
        guard observed.message == nil else { return .app(VizioAppIdentifier.otherAddress) }
        guard let plain = try? VizioAppIdentifier(appID: observed.appID, namespace: observed.namespace) else {
            return .unknown
        }
        return .app(plain)
    }
}

/// Typed readback from Vizio `GET /app/current`. A nonempty MESSAGE is kept only when it is one
/// valid fixed address. The coordinator canonicalizes readings before Node sees them.
package enum CurrentAppReading: Equatable, Sendable, PrivateValue {
    /// TV answered SUCCESS with no active app (missing, null, or empty VALUE).
    case none
    /// TV answered SUCCESS with a valid APP_ID, NAME_SPACE, and empty/absent MESSAGE.
    case app(VizioAppIdentifier)
    /// TV answered SUCCESS, but the payload was malformed or carried a nonempty MESSAGE.
    case unknown
}

/// Result of one guarded `GET /app/current` read.
/// Node owns baseline/transition verification and outcome state.
package enum CurrentAppRead: Equatable, Sendable {
    case reading(CurrentAppReading)
    case failed(PairingFailure)
    /// The TV explicitly denied the saved pairing. The session ended and Forget is required.
    case pairingRejected

    package var endsSession: Bool {
        switch self {
        case .reading, .failed(.unavailable), .failed(.busy), .failed(.cancelled): false
        default: true
        }
    }
}

enum NativeAppLaunch {
    static let currentAppPath = "/app/current"

    private struct Body: Codable {
        struct Value: Codable {
            let APP_ID: String
            let NAME_SPACE: Int
            let MESSAGE: String
        }
        let VALUE: Value
    }

    /// Canonical native app launch body. MESSAGE is empty or the recorded fixed address.
    static func body(for identifier: VizioAppIdentifier) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(
            Body(VALUE: .init(APP_ID: identifier.appID, NAME_SPACE: identifier.namespace,
                              MESSAGE: identifier.message ?? ""))
        )
    }

    private struct DynamicCodingKey: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    private enum ValueField: Decodable {
        case empty
        case app(VizioAppIdentifier)
        case unknown

        private enum Keys: String, CodingKey {
            case APP_ID, NAME_SPACE, MESSAGE
        }

        init(from decoder: Decoder) {
            if let single = try? decoder.singleValueContainer(), single.decodeNil() {
                self = .empty
                return
            }
            guard let dynamic = try? decoder.container(keyedBy: DynamicCodingKey.self) else {
                self = .unknown
                return
            }
            if dynamic.allKeys.isEmpty {
                self = .empty
                return
            }
            guard let keyed = try? decoder.container(keyedBy: Keys.self),
                  let appID = try? keyed.decode(String.self, forKey: .APP_ID),
                  let namespace = try? keyed.decode(Int.self, forKey: .NAME_SPACE) else {
                self = .unknown
                return
            }
            var message: String?
            if keyed.contains(.MESSAGE), !((try? keyed.decodeNil(forKey: .MESSAGE)) ?? false) {
                // A nonempty MESSAGE must be one valid fixed address. Anything else is unknown.
                guard let text = try? keyed.decode(String.self, forKey: .MESSAGE) else {
                    self = .unknown
                    return
                }
                message = text.isEmpty ? nil : text
            }
            guard let identifier = try? VizioAppIdentifier(appID: appID, namespace: namespace, message: message) else {
                self = .unknown
                return
            }
            self = .app(identifier)
        }
    }

    private struct Item: Decodable {
        let VALUE: ValueField?
    }

    private struct Envelope: Decodable {
        let ITEM: Item?
    }

    /// Decodes a `SUCCESS` `/app/current` payload into a typed reading.
    /// Caller must verify `STATUS.RESULT` first.
    static func decodeCurrentApp(_ data: Data) -> CurrentAppReading {
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: data),
              let item = envelope.ITEM else {
            return .unknown
        }
        guard let value = item.VALUE else {
            return .none
        }
        switch value {
        case .empty: return .none
        case .app(let identifier): return .app(identifier)
        case .unknown: return .unknown
        }
    }
}

/// A channel whose validated session can read the current Vizio app and dispatch a
/// single verified native app from its injected registry.
protocol NativeAppChannel: PairingChannel {
    var verifiedFirmware: String? { get async }
    nonisolated var nativeApps: VerifiedNativeAppRegistry? { get }
    func readCurrentApp(boundTo target: Target, firmware: String) async -> CurrentAppRead
    func launchNativeApp(
        _ app: NativeApp,
        boundTo target: Target,
        firmware: String,
        window: LaunchWindow
    ) async -> LauncherDispatch
}
