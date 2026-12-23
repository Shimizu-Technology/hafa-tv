import Foundation

/// The only page this host may open on the TV: https://<configured name>:8754/.
/// Built once from host configuration. No caller supplies a scheme, port, path, query or app.
public struct FixedLauncher: Equatable, Sendable, PrivateValue {
    static let path = "/app/launch"
    // Conjure web runtime from public SmartCast precedents. Unverified on the V655-G9.
    package static let appID = "17"
    package static let namespace = 4
    static let port = 8754
    let host: String

    /// A lowercase DNS name with a certificate the TV already trusts. Addresses are refused.
    public init(host: String) throws {
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...253).contains(host.utf8.count), labels.count >= 2,
              let first = host.utf8.first, (97...122).contains(first),
              labels.allSatisfy({ label in
                  (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-" &&
                      label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
              }),
              let last = labels.last, last != "localhost", last.utf8.allSatisfy({ (97...122).contains($0) }) else {
            throw PairingFailure.unavailable
        }
        self.host = host
    }

    var message: String { "https://\(host):\(Self.port)/" }

    private struct Body: Codable {
        struct Value: Codable { let APP_ID: String; let NAME_SPACE: Int; let MESSAGE: String }
        let VALUE: Value
    }

    func body() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(Body(VALUE: .init(APP_ID: Self.appID, NAME_SPACE: Self.namespace, MESSAGE: message)))
    }

    /// True only for the canonical bytes of some valid fixed launcher.
    static func accepts(_ data: Data) -> Bool {
        guard let body = try? JSONDecoder().decode(Body.self, from: data) else { return false }
        let prefix = "https://", suffix = ":\(port)/", message = body.VALUE.MESSAGE
        guard message.hasPrefix(prefix), message.hasSuffix(suffix), message.count > prefix.count + suffix.count,
              let launcher = try? FixedLauncher(host: String(message.dropFirst(prefix.count).dropLast(suffix.count)))
        else { return false }
        return (try? launcher.body()) == data
    }
}

/// What one fixed launcher request did. Only `notSent` proves nothing left this Mac.
public enum LauncherDispatch: Equatable, Sendable {
    /// Nothing was written to the TV. No warning applies. The operator may try again after correction.
    case notSent(PairingFailure)
    /// The TV answered SUCCESS. This does not prove the launcher opened or has focus.
    case acceptedByTV
    /// The request may have reached the TV. Without timely page proof the operator must acknowledge.
    case uncertain
    /// The TV explicitly denied the saved pairing. The session ended and Forget is required.
    case pairingRejected

    // Cancellation may arrive on either side of the coordinator-to-bridge hop.
    // Preserve definitive refusals, but never credit an interrupted acceptance.
    var interruptedResult: Self { self == .acceptedByTV ? .uncertain : self }

    public var mayHaveReachedTV: Bool {
        if case .notSent = self { return false }
        return true
    }

    /// A terminal result invalidates the operator's selection even when a
    /// preflight check refused the request before opening a channel.
    package var endsSession: Bool {
        switch self {
        case .acceptedByTV, .notSent(.unavailable), .notSent(.busy), .notSent(.cancelled): false
        default: true
        }
    }
}

/// One original operator deadline, shared across actor hops and storage work.
/// Stop and the final transport claim compete under the same lock. Once claimed,
/// a cancellation cannot be used as evidence that the request was never sent.
package final class LaunchWindow: @unchecked Sendable {
    private let lock = NSLock()
    private let deadline: ContinuousClock.Instant
    private let now: @Sendable () -> ContinuousClock.Instant
    private var claimed = false
    private var claimedAt: ContinuousClock.Instant?
    private var cancelled = false

    package init(deadline: ContinuousClock.Instant) {
        self.deadline = deadline
        self.now = { ContinuousClock.now }
    }

    init(
        readingArrivedAt: ContinuousClock.Instant,
        turnDeadline: ContinuousClock.Instant,
        now: @escaping @Sendable () -> ContinuousClock.Instant
    ) {
        self.deadline = min(readingArrivedAt + TurnLimits.readingFreshness, turnDeadline)
        self.now = now
    }

    package var wasClaimed: Bool {
        lock.withLock { claimed }
    }

    package var claimTimestamp: ContinuousClock.Instant? {
        lock.withLock { claimedAt }
    }

    package func cancelBeforeSend() -> Bool {
        lock.withLock {
            cancelled = true
            return !claimed
        }
    }

    func claim() -> Bool {
        lock.withLock {
            let current = now()
            guard !cancelled, !claimed, !Task.isCancelled, current < deadline else { return false }
            claimed = true
            claimedAt = current
            return true
        }
    }
}

/// Thrown by a launch transport once request bytes may have left the Mac.
struct DispatchUncertain: Error {}

/// A transport that can send the single fixed launch on a fresh pinned connection.
/// Throw a PairingFailure only when nothing can have been written. Never retry.
package protocol LaunchTransport: VizioTransport {
    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data
}

/// A channel whose validated session can open the fixed launcher.
protocol LauncherChannel: PairingChannel {
    func openLauncher(_ launcher: FixedLauncher, boundTo: Target, window: LaunchWindow) async -> LauncherDispatch
}

/// Probe-only fixed web launch target on this unmerged branch.
/// Allows only the configured local Jellyfin address or the configured probe HTTPS page.
package struct ProbeWebTarget: Equatable, Sendable, PrivateValue {
    package let message: String

    package static func jellyfin(localAddress: String) throws -> Self {
        guard Self.isPrivateIPv4(localAddress) else { throw PairingFailure.unavailable }
        return Self(message: "http://\(localAddress):8753/web/index.html")
    }

    package static func testPage(host: String, port: Int) throws -> Self {
        let validated = try FixedLauncher(host: host)
        guard (1024...65535).contains(port), !(8753...8756).contains(port) else {
            throw PairingFailure.unavailable
        }
        return Self(message: "https://\(validated.host):\(port)/")
    }

    private init(message: String) { self.message = message }

    private static func isPrivateIPv4(_ value: String) -> Bool {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        var bytes: [Int] = []
        for part in parts {
            guard let n = Int(part), (0...255).contains(n), String(n) == part else { return false }
            bytes.append(n)
        }
        return bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1])) ||
            (bytes[0] == 192 && bytes[1] == 168)
    }

    private struct Body: Codable {
        struct Value: Codable { let APP_ID: String; let NAME_SPACE: Int; let MESSAGE: String }
        let VALUE: Value
    }

    package func body() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(Body(VALUE: .init(APP_ID: FixedLauncher.appID,
                                                    NAME_SPACE: FixedLauncher.namespace,
                                                    MESSAGE: message)))
    }
}
