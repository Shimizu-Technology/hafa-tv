import Darwin
import Foundation
import HafaTVOperator

/// The network interface this service answers and calls the TV on, by name.
/// Its address may change, so it's looked up again each time.
enum LocalInterface {
    /// A name such as `en1`.
    static func valid(_ name: String) -> Bool {
        (1..<Int(IFNAMSIZ)).contains(name.utf8.count) &&
            name.utf8.allSatisfy { (48...57).contains($0) || (97...122).contains($0) }
    }

    /// The interface's only private IPv4 address, or `nil` while it's down, has none or has several.
    static func address(of name: String) -> String? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        var found: [String] = []
        var next = list
        while let entry = next {
            defer { next = entry.pointee.ifa_next }
            guard String(cString: entry.pointee.ifa_name) == name,
                  Int32(entry.pointee.ifa_flags) & (IFF_UP | IFF_RUNNING) == IFF_UP | IFF_RUNNING,
                  let address = entry.pointee.ifa_addr, address.pointee.sa_family == sa_family_t(AF_INET) else { continue }
            var text = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(address, socklen_t(address.pointee.sa_len), &text, socklen_t(text.count),
                              nil, 0, NI_NUMERICHOST) == 0 else { continue }
            found.append(text.withUnsafeBufferPointer { String(cString: $0.baseAddress!) })
        }
        guard found.count == 1, let only = found.first, JellyfinSettings.privateIPv4(only) else { return nil }
        return only
    }

    /// The review approves one frontend. With an interface it names that instead of an address,
    /// and the child gets the review with the address of the moment.
    ///
    /// Returns `nil` when the review doesn't name exactly this interface.
    static func review(_ text: String, on interface: String, at address: String) -> String? {
        let key = "\"frontendInterface\""
        guard text.components(separatedBy: key).count == 2, !text.contains("\"frontendAddress\""),
              !text.contains("\\"),
              let fields = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              fields["frontendInterface"] as? String == interface,
              let name = text.range(of: key),
              let value = text.range(of: "\"\(interface)\"", range: name.upperBound..<text.endIndex) else { return nil }
        // Only the colon and spaces may be between them, so this is that key's own value.
        guard text[name.upperBound..<value.lowerBound].allSatisfy({ $0 == ":" || $0.isWhitespace }) else { return nil }
        return text.replacingCharacters(in: name.lowerBound..<value.upperBound, with: "\"frontendAddress\":\"\(address)\"")
    }
}
