import Foundation
import Security

// One atomic Keychain item per brand and stable ID. No credential or pin in a rejection marker.
struct Record: Codable, Sendable, PrivateValue {
    let account: String
    let model: String
    let leafSHA256: Data
    let clientID: UUID
    let token: Data
}

enum Entry: Codable, Sendable, PrivateValue {
    case credential(Record)
    case blocked
}

protocol PairingStore: Sendable {
    func read(_ account: String) throws -> Entry?
    func insert(_ record: Record) throws
    func replace(_ account: String, with entry: Entry) throws
    func delete(_ account: String) throws
    func reserve(_ account: String) throws
    func settle(_ account: String, saved: Entry, denied: Bool) throws
}

// The GUI fails closed across a crash. Its Keychain rejection marker
// remains in place until a definite non-denial restores the saved item.
extension PairingStore {
    func reserve(_ account: String) throws { try replace(account, with: .blocked) }
    func settle(_ account: String, saved: Entry, denied: Bool) throws {
        if !denied { try replace(account, with: saved) }
    }
}

struct MacKeychain: PairingStore {
    static let service = "com.shimizutechnology.hafatv.vizio.pairing"

    static func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrSynchronizable as String: false
        ]
    }

    static func item(_ record: Record) throws -> [String: Any] {
        var fields = query(record.account)
        fields[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        fields[kSecValueData as String] = try JSONEncoder().encode(Entry.credential(record))
        return fields
    }

    func read(_ account: String) throws -> Entry? {
        var fields = Self.query(account)
        fields[kSecReturnData as String] = true
        fields[kSecMatchLimit as String] = kSecMatchLimitOne
        var raw: CFTypeRef?
        let status = SecItemCopyMatching(fields as CFDictionary, &raw)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let bytes = raw as? Data else {
            throw PairingFailure.storageUnavailable
        }
        return (try? JSONDecoder().decode(Entry.self, from: bytes)) ?? .blocked
    }

    func insert(_ record: Record) throws {
        guard SecItemAdd(try Self.item(record) as CFDictionary, nil) == errSecSuccess else {
            throw PairingFailure.storageUnavailable
        }
    }

    func replace(_ account: String, with entry: Entry) throws {
        let fields = [kSecValueData as String: try JSONEncoder().encode(entry)]
        guard SecItemUpdate(Self.query(account) as CFDictionary, fields as CFDictionary) == errSecSuccess else {
            throw PairingFailure.storageUnavailable
        }
    }

    func delete(_ account: String) throws {
        let status = SecItemDelete(Self.query(account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw PairingFailure.deletionFailed
        }
    }
}
