import Foundation

/// The keys of the TV's own remote that this host may press. One key, one press, nothing else:
/// a request to `/key_command/` that isn't the exact body of one of these never leaves the Mac.
package enum RemoteKey: String, CaseIterable, Hashable, Sendable {
    case powerOn, powerOff, volumeUp, volumeDown, mute
    case home, back, up, down, left, right, ok, input

    static let path = "/key_command/"

    /// SmartCast code set and code, from public precedents. Which ones a TV answers to differs by model,
    /// so only the keys listed in the settings are offered.
    private var code: (set: Int, code: Int) {
        switch self {
        case .powerOff: (11, 0)
        case .powerOn: (11, 1)
        case .volumeDown: (5, 0)
        case .volumeUp: (5, 1)
        case .mute: (5, 4)
        case .down: (3, 0)
        case .left: (3, 1)
        case .ok: (3, 2)
        case .right: (3, 7)
        case .up: (3, 8)
        case .back: (4, 0)
        case .home: (4, 15)
        case .input: (7, 1)
        }
    }

    /// Volume changes nothing on the screen, so it may go out while an app is still opening.
    package var isVolume: Bool { self == .volumeUp || self == .volumeDown || self == .mute }

    private struct Body: Encodable {
        struct Press: Encodable { let CODESET, CODE: Int; let ACTION: String }
        let KEYLIST: [Press]
    }

    func body() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        // A whole press, never KEYDOWN: a lost KEYUP would leave the TV holding the key.
        return try encoder.encode(Body(KEYLIST: [.init(CODESET: code.set, CODE: code.code, ACTION: "KEYPRESS")]))
    }

    static func accepts(_ data: Data) -> Bool {
        allCases.contains { (try? $0.body()) == data }
    }
}

/// What one key press did. Nothing sends a key a second time, whatever this says.
package enum KeyDispatch: Equatable, Sendable {
    /// The TV answered SUCCESS. The key itself has no other proof.
    case sent
    /// The TV answered, and it wasn't SUCCESS.
    case notTaken
    /// The press may have reached the TV. No answer came.
    case uncertain
    /// Nothing was written to the TV.
    case notSent(PairingFailure)
    case pairingRejected
}

/// Thrown by a transport when the TV gave a complete answer that refuses the request.
struct TVRefused: Error {}
