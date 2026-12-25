import Foundation

/// Private stdin/stdout JSON lines between this Mac app and operator.mjs. Nothing else crosses.
public enum HostState: String, Sendable, CaseIterable {
    /// Supervised mode only: the opening is durable and Node waits for this Mac's single launch reply.
    case idle, launchPending, waiting, comparing
    /// Stage B only: Match is saved, but the TV page has not yet answered its active reply.
    case matchSaved
    case active, selected, confirmingJellyfin, confirmedJellyfin
    /// Opt-in supervised seven-favorites mode only: native baseline/dispatch/verification and its terminal outcomes.
    case nativePending, nativeVerified, nativeAlreadyOpen, nativeNotSent
    case warning, acknowledged, pageEnded, ended, failed

    /// True for the four native-app states in opt-in supervised seven-favorites mode.
    var isNative: Bool {
        switch self {
        case .nativePending, .nativeVerified, .nativeAlreadyOpen, .nativeNotSent: true
        default: false
        }
    }
}

/// Whose TV a supervised warning belongs to. Absent in the original rehearsal.
public enum WarningSet: String, Sendable, CaseIterable {
    /// Recorded for the TV this session verified. Check it, then acknowledge here.
    case selected = "this"
    /// Recorded for a different TV. Only a session for that TV can acknowledge it.
    case other
    /// A legacy or unreadable record. Acknowledge only after checking the original TV.
    case unknown
}

public enum OperatorAction: String, Sendable, CaseIterable {
    case start, relaunch, match, confirmJellyfin, acknowledge, stop
}

/// Private replies to `launchPending`. Sent only by OperatorSession, never offered as operator buttons.
enum LaunchReport: String, Sendable, CaseIterable {
    case launchAccepted, launchNotSent
}

public enum Tile: String, Sendable, CaseIterable {
    case jellyfin = "Jellyfin", youTube = "YouTube", disney = "Disney+", netflix = "Netflix"
    case hulu = "Hulu", spotify = "Spotify", peacock = "Peacock"
    case paramount = "Paramount+", starz = "Starz"
}

/// Only fixed text derived from these cases reaches the operator. Child output is never shown.
public enum ProtocolViolation: Error, Equatable, Sendable {
    case malformed, unexpectedField, revision, unsolicited, expiredGrant, overflow
}

/// Twelve lowercase hex characters, shown as three groups of four.
public struct Comparison: Equatable, Sendable {
    public let value: String

    init(_ value: String) throws(ProtocolViolation) {
        guard value.utf8.count == 12,
              value.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw .malformed
        }
        self.value = value
    }

    public var groups: [String] {
        stride(from: 0, to: 12, by: 4).map { start in
            let chars = Array(value)
            return String(chars[start..<start + 4])
        }
    }
}

public struct HostEvent: Equatable, Sendable {
    public let revision: Int
    public let state: HostState
    public let comparison: Comparison?
    public let tile: Tile?
    public let set: WarningSet?

    public static let lineLimit = 160
    static let maxRevision = 1 << 53

    /// Strict parse. Any unknown key, type, value or extra field is a violation.
    public init(line: Data) throws(ProtocolViolation) {
        guard !line.isEmpty, line.count <= Self.lineLimit,
              line.allSatisfy({ (0x20...0x7e).contains($0) }) else { throw .malformed }
        let object: Any
        do { object = try JSONSerialization.jsonObject(with: line) }
        catch { throw .malformed }
        guard let fields = object as? [String: Any] else { throw .malformed }
        guard Set(fields.keys).isSubset(of: ["revision", "state", "comparison", "tile", "set"]) else {
            throw .unexpectedField
        }
        guard let number = fields["revision"] as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(), !CFNumberIsFloatType(number),
              number.int64Value >= 0, number.int64Value <= Self.maxRevision else { throw .malformed }
        guard let name = fields["state"] as? String, let state = HostState(rawValue: name) else {
            throw .malformed
        }
        var comparison: Comparison?
        if let raw = fields["comparison"] {
            guard state == .comparing, let text = raw as? String else { throw .unexpectedField }
            comparison = try Comparison(text)
        } else if state == .comparing {
            throw .malformed
        }
        var tile: Tile?
        let requiresTile = state == .selected || state.isNative
        if let raw = fields["tile"] {
            guard requiresTile, let text = raw as? String, let named = Tile(rawValue: text),
                  !state.isNative || named != .jellyfin else {
                throw .unexpectedField
            }
            tile = named
        } else if requiresTile {
            throw .malformed
        }
        var set: WarningSet?
        if let raw = fields["set"] {
            guard state == .warning, let text = raw as? String, let named = WarningSet(rawValue: text) else {
                throw .unexpectedField
            }
            set = named
        }
        self.revision = Int(number.int64Value)
        self.state = state
        self.comparison = comparison
        self.tile = tile
        self.set = set
    }
}

extension OperatorAction {
    /// Fixed key order and no free text. The newline terminates the record.
    public func line(revision: Int) -> Data { actionLine(rawValue, revision) }
}

extension LaunchReport {
    func line(revision: Int) -> Data { actionLine(rawValue, revision) }
}

private func actionLine(_ action: String, _ revision: Int) -> Data {
    Data("{\"action\":\"\(action)\",\"revision\":\(revision)}\n".utf8)
}
