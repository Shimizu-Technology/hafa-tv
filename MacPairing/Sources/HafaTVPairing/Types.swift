import CryptoKit
import Foundation

public enum PairingFailure: Error, Equatable, Sendable {
    case busy, cancelled, unconfirmed, reconfirmDevice, unavailable
    case pairingRejected, missingPairing, forgetRequired, storageUnavailable, deletionFailed
}

public protocol PrivateValue: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {}

extension PrivateValue {
    public var description: String { "[private]" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: [:]) }
}

/// Only the TV's stable reported identifier belongs here. Addresses are never lookup keys.
public struct Target: Equatable, Sendable, PrivateValue {
    public let stableID: String
    public let model: String
    public let leafSHA256: Data

    public init(stableID: String, model: String, leafSHA256: Data) throws {
        guard !stableID.isEmpty, stableID.utf8.count <= 512,
              stableID.utf8.allSatisfy({ (33...126).contains($0) }),
              stableID.range(of: #"^\d{1,3}(\.\d{1,3}){3}$"#, options: .regularExpression) == nil,
              model == "V655-G9", leafSHA256.count == 32 else {
            throw PairingFailure.reconfirmDevice
        }
        self.stableID = stableID
        self.model = model
        self.leafSHA256 = leafSHA256
    }

    var account: String {
        SHA256.hash(data: Data("vizio:\(stableID)".utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Names this TV in the private favorite apps file. Opaque and domain-separated: never the
    /// identity, the Keychain account or the recovery binding. A changed certificate changes it.
    package var appsBinding: String {
        let leaf = leafSHA256.map { String(format: "%02x", $0) }.joined()
        return SHA256.hash(data: Data("hafa-tv.favorite-apps.v1\u{0}vizio\u{0}\(stableID)\u{0}\(leaf)".utf8))
            .map { String(format: "%02x", $0) }.joined()
    }

    /// Ties an unresolved supervised launch to this TV across address changes, Forget and restart.
    /// Opaque and domain-separated: never the identity itself and never equal to the Keychain account.
    /// The NUL separators cannot occur in a stable ID.
    public var recoveryBinding: String {
        SHA256.hash(data: Data("hafa-tv.supervised-recovery.v1\u{0}vizio\u{0}\(stableID)".utf8))
            .map { String(format: "%02x", $0) }.joined()
    }
}

public struct PairingToken: Sendable, PrivateValue {
    public let bytes: Data

    public init(bytes: Data) throws {
        guard (1...512).contains(bytes.count), bytes.allSatisfy({ (33...126).contains($0) }) else {
            throw PairingFailure.pairingRejected
        }
        self.bytes = bytes
    }
}

public struct PIN: Sendable, PrivateValue {
    public let digits: String
    public init(_ digits: String) throws {
        guard digits.utf8.count == 4, digits.utf8.allSatisfy({ (48...57).contains($0) }) else {
            throw PairingFailure.pairingRejected
        }
        self.digits = digits
    }
}

public enum Validation: Sendable { case accepted, explicitlyRejected }

/// Future local driver only. Each new instance represents a single discovery and connection.
/// Resolve and verify without credentials. Bind every later operation to the same TLS peer,
/// aborting before writing on any change. Never follow redirects or retry automatically.
public protocol PairingChannel: AnyObject, Sendable {
    func identity() async throws -> Target
    func requestPIN(clientID: UUID, name: String, boundTo: Target) async throws
    func pair(pin: PIN, boundTo: Target) async throws -> PairingToken
    func validate(token: PairingToken, boundTo: Target) async throws -> Validation
    /// Idempotent. Cancel an outstanding pairing challenge and invalidate further writes.
    func close() async
}
