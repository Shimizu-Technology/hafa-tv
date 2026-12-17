import Foundation

/// Stage B only. The operator supplies both values at app start as explicitly approved local
/// settings. Nothing here reads a page, the network or child output, and no flag defaults to true.
/// The child independently reads the server's version before any control.
public enum JellyfinSettings {
    /// The household server's private IPv4 address.
    public static let serverKey = "JELLYFIN"
    /// A JSON object recording Leon's client trust and storage review.
    public static let reviewKey = "JELLYFIN_REVIEW"
    public static let keys = [serverKey, reviewKey]
    public static let approvedVersion = "10.11.6"
    /// Each must be the JSON boolean true. The separate check keeps browser and layout approval false.
    public static let reviewFlags = [
        "operatorApproved", "trustedLan", "storageReviewed", "provenanceVerified",
        "licenseCompatible", "browserCompatible", "tvLayoutVerified"
    ]
    static let reviewLimit = 1024

    /// True only when both values are present and valid. Callers never learn which one failed,
    /// so no value can reach the operator window.
    public static func valid(_ environment: [String: String]) -> Bool {
        guard let server = environment[serverKey], let review = environment[reviewKey] else { return false }
        guard privateIPv4(server), approvedReview(review) || signedOutCheck(environment),
              let fields = try? JSONSerialization.jsonObject(with: Data(review.utf8)) as? [String: Any] else { return false }
        return fields["serverAddress"] as? String == server &&
            fields["frontendAddress"] as? String == environment["LOCAL"] &&
            fields["launcherHost"] as? String == environment["NAME"]
    }

    /// Four canonical decimal octets inside 10/8, 172.16/12 or 192.168/16. No names,
    /// ports, leading zeros, whitespace or IPv6.
    public static func privateIPv4(_ value: String) -> Bool {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard value.utf8.count <= 15, parts.count == 4 else { return false }
        var octets: [Int] = []
        for part in parts {
            guard (1...3).contains(part.utf8.count), part.utf8.allSatisfy({ (48...57).contains($0) }),
                  part.utf8.count == 1 || part.utf8.first != 48,
                  let octet = Int(part), octet <= 255 else { return false }
            octets.append(octet)
        }
        switch (octets[0], octets[1]) {
        case (10, _), (172, 16...31), (192, 168): return true
        default: return false
        }
    }

    /// Strict: one JSON object, exactly the expected keys once each, every flag the boolean
    /// true and approvedVersion exactly "10.11.6". Numbers, strings and absent keys fail.
    public static func approvedReview(_ value: String) -> Bool {
        validate(value, check: false)
    }

    public static func signedOutCheck(_ environment: [String: String]) -> Bool {
        guard let review = environment[reviewKey] else { return false }
        return validate(review, check: true)
    }

    private static func validate(_ value: String, check: Bool) -> Bool {
        let bytes = Data(value.utf8)
        guard !bytes.isEmpty, bytes.count <= reviewLimit,
              // No escapes: a valid review never needs one, and an escaped key could hide a duplicate.
              bytes.allSatisfy({ ((0x20...0x7e).contains($0) && $0 != 0x5c) || $0 == 0x09 || $0 == 0x0a || $0 == 0x0d }),
              let fields = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any] else { return false }
        let flags = reviewFlags + (check ? ["signedOutCheck"] : [])
        let context = ["launcherHost", "frontendAddress", "serverAddress"]
        guard context.allSatisfy({ (fields[$0] as? String)?.isEmpty == false }) else { return false }
        let expected = flags + context + ["approvedVersion"]
        guard Set(fields.keys) == Set(expected) else { return false }
        // The parser keeps the last duplicate. Reject ambiguous occurrences as well as duplicate keys.
        for key in expected where value.components(separatedBy: "\"\(key)\"").count != 2 { return false }
        for flag in flags {
            let required = !(check && ["browserCompatible", "tvLayoutVerified"].contains(flag))
            guard let number = fields[flag] as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID(),
                  number.boolValue == required else { return false }
        }
        guard let version = fields["approvedVersion"] as? String, version == approvedVersion else { return false }
        return true
    }
}
