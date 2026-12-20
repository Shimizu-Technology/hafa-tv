import Foundation

/// Closed set of the six non-Jellyfin favorites for Phase 2.
/// Jellyfin stays on the fixed launcher/web runtime with local operator confirmation.
package enum NativeApp: String, CaseIterable, Hashable, Sendable {
    case youtube = "YouTube"
    case disneyPlus = "Disney+"
    case netflix = "Netflix"
    case hulu = "Hulu"
    case spotify = "Spotify"
    case peacock = "Peacock"
}

/// A Vizio SmartCast (APP_ID, NAME_SPACE) pair matching Node's `destination.mjs` bounds.
package struct VizioAppIdentifier: Hashable, Sendable, PrivateValue {
    package let appID: String
    package let namespace: Int

    package init(appID: String, namespace: Int) throws {
        guard Self.isValidIdentifier(appID), (0...99).contains(namespace) else {
            throw PairingFailure.unavailable
        }
        self.appID = appID
        self.namespace = namespace
    }

    static func isValidIdentifier(_ value: String) -> Bool {
        (1...64).contains(value.utf8.count) && value.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) ||
                byte == 45 || byte == 46 || byte == 95
        }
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
              Set(readback).count == readback.count else {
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
    private let allowedBodies: Set<Data>

    package init(
        target: Target,
        firmware: String,
        runtime: [VizioAppIdentifier],
        mappings: [NativeApp: VerifiedNativeAppMapping]
    ) throws {
        guard VizioAppIdentifier.isValidIdentifier(firmware),
              (1...4).contains(runtime.count),
              Set(runtime).count == runtime.count else {
            throw PairingFailure.unavailable
        }
        var reserved = Set(runtime)
        if let fixedRuntime = try? VizioAppIdentifier(appID: FixedLauncher.appID, namespace: FixedLauncher.namespace) {
            reserved.insert(fixedRuntime)
        }

        var claimed: Set<VizioAppIdentifier> = []
        var bodies: [NativeApp: Data] = [:]
        var allowed: Set<Data> = []

        for app in NativeApp.allCases {
            guard let mapping = mappings[app] else { continue }
            guard mapping.firmware == firmware else { throw PairingFailure.unavailable }
            let ownIdentifiers = Set([mapping.launch] + mapping.readback)
            guard ownIdentifiers.isDisjoint(with: reserved),
                  ownIdentifiers.isDisjoint(with: claimed) else {
                throw PairingFailure.unavailable
            }
            claimed.formUnion(ownIdentifiers)
            let body = try NativeAppLaunch.body(for: mapping.launch)
            bodies[app] = body
            allowed.insert(body)
        }

        self.firmware = firmware
        self.target = target
        self.runtime = runtime
        self.mappings = mappings
        self.launchBodies = bodies
        self.allowedBodies = allowed
    }

    package func mapping(for app: NativeApp) -> VerifiedNativeAppMapping? {
        mappings[app]
    }

    func launchBody(for app: NativeApp) -> Data? {
        launchBodies[app]
    }

    /// True only for the exact canonical empty-MESSAGE bytes of a verified mapping in this registry.
    func acceptsLaunchBody(_ data: Data) -> Bool {
        allowedBodies.contains(data)
    }
}

/// Typed readback from Vizio `GET /app/current`.
/// Nonempty MESSAGE payloads are dropped and reported as `.unknown`.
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

    /// Canonical native app launch body with empty MESSAGE only.
    static func body(for identifier: VizioAppIdentifier) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(
            Body(VALUE: .init(APP_ID: identifier.appID, NAME_SPACE: identifier.namespace, MESSAGE: ""))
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
                  let namespace = try? keyed.decode(Int.self, forKey: .NAME_SPACE),
                  let identifier = try? VizioAppIdentifier(appID: appID, namespace: namespace) else {
                self = .unknown
                return
            }
            if keyed.contains(.MESSAGE) {
                let isNull = (try? keyed.decodeNil(forKey: .MESSAGE)) ?? false
                let isEmptyString = (try? keyed.decode(String.self, forKey: .MESSAGE)) == ""
                guard isNull || isEmptyString else {
                    self = .unknown
                    return
                }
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
