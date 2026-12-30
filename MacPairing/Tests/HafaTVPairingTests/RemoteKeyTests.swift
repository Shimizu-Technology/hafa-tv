import Foundation
import Testing
@testable import HafaTVPairing

// Synthetic names and identities only. Nothing here opens a socket.
private let tv = try! Target(stableID: "synthetic-keys", model: "V655-G9", leafSHA256: Data(repeating: 9, count: 32))
private let token = try! PairingToken(bytes: Data("synthetic-token".utf8))
private let registry = try! VerifiedNativeAppRegistry(
    target: tv, firmware: "synthetic-fw",
    runtime: [try! VizioAppIdentifier(appID: "synthetic-runtime", namespace: 4)], mappings: [:]
)
private let info = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-keys"}}}}"#

private actor KeyPad: LaunchTransport {
    enum Reply: Sendable { case answer(String), refused, lost, hold }
    nonisolated let leafSHA256 = tv.leafSHA256
    private var replies: [Reply]
    private(set) var pressed: [VizioRequest] = []
    private(set) var closed = false
    private var held: CheckedContinuation<Void, Never>?

    init(_ replies: [Reply]) { self.replies = replies }
    func exchange(_ request: VizioRequest) -> Data { Data(info.utf8) }
    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard window.claim() else { throw PairingFailure.unavailable }
        pressed.append(request)
        switch replies.removeFirst() {
        case .answer(let result): return Data(#"{"STATUS":{"RESULT":"\#(result)"}}"#.utf8)
        case .refused: throw TVRefused()
        case .lost: throw DispatchUncertain()
        case .hold:
            await withCheckedContinuation { held = $0 }
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
        }
    }
    var holding: Bool { held != nil }
    func release() { held?.resume(); held = nil }
    func close() { closed = true }
}

private final class KeyStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entry: Entry? = .credential(Record(account: tv.account, model: tv.model, leafSHA256: tv.leafSHA256,
                                                   clientID: UUID(), token: token.bytes))
    func read(_ account: String) -> Entry? { lock.withLock { entry } }
    func insert(_ record: Record) { lock.withLock { entry = .credential(record) } }
    func replace(_ account: String, with next: Entry) { lock.withLock { entry = next } }
    func delete(_ account: String) { lock.withLock { entry = nil } }
}

private func connected(_ replies: [KeyPad.Reply], gate: TurnGate,
                       nativeApps: VerifiedNativeAppRegistry? = registry) async throws -> (PairingCoordinator, KeyPad) {
    let pad = KeyPad(replies)
    let coordinator = PairingCoordinator(store: KeyStore(), nativeApps: nativeApps, gate: gate)
    try await coordinator.resume(selected: tv, peer: VizioChannel(transport: pad, nativeApps: nativeApps))
    return (coordinator, pad)
}

private func eventually(_ condition: @Sendable () async -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(15)
    while !(await condition()) {
        guard ContinuousClock.now < end else { throw PairingFailure.unavailable }
        await Task.yield()
    }
}

@Suite(.timeLimit(.minutes(2)))
struct RemoteKeyTests {
    @Test func everyKeyIsOneExactPressAndNothingElseLeavesTheMac() throws {
        let expected: [RemoteKey: (Int, Int)] = [
            .powerOff: (11, 0), .powerOn: (11, 1), .volumeDown: (5, 0), .volumeUp: (5, 1), .mute: (5, 4),
            .down: (3, 0), .left: (3, 1), .ok: (3, 2), .right: (3, 7), .up: (3, 8),
            .back: (4, 0), .home: (4, 15), .input: (7, 1)
        ]
        #expect(expected.count == RemoteKey.allCases.count)
        let address = [10, 0, 0, 7].map(String.init).joined(separator: ".")
        let endpoint = try PairingEndpoint(address: address, port: 7345, pin: tv.leafSHA256, nativeApps: registry)
        for (key, code) in expected {
            let body = try key.body()
            #expect(String(decoding: body, as: UTF8.self) ==
                #"{"KEYLIST":[{"ACTION":"KEYPRESS","CODE":\#(code.1),"CODESET":\#(code.0)}]}"#)
            let request = try endpoint.build(.init(path: "/key_command/", body: body, token: token))
            #expect(request.httpMethod == "PUT" && request.httpBody == body)
            #expect(request.url?.absoluteString == "https://\(address):7345/key_command/")
        }
        func refused(_ body: String?, token: PairingToken? = token, on endpoint: PairingEndpoint) {
            #expect(throws: PairingFailure.unavailable) {
                _ = try endpoint.build(.init(path: "/key_command/", body: body.map { Data($0.utf8) }, token: token))
            }
        }
        let good = String(decoding: try RemoteKey.volumeUp.body(), as: UTF8.self)
        refused(nil, on: endpoint)
        refused(good, token: nil, on: endpoint)
        refused(good.replacingOccurrences(of: "KEYPRESS", with: "KEYDOWN"), on: endpoint)
        refused(#"{"KEYLIST":[{"ACTION":"KEYPRESS","CODE":2,"CODESET":11}]}"#, on: endpoint)
        refused(#"{"KEYLIST":[{"ACTION":"KEYPRESS","CODE":1,"CODESET":5},{"ACTION":"KEYPRESS","CODE":1,"CODESET":5}]}"#, on: endpoint)
        refused(good, on: try PairingEndpoint(address: address, port: 7345, pin: tv.leafSHA256))
    }

    @Test func aPressGoesOutOnceAndSaysWhatTheTVAnswered() async throws {
        let gate = TurnGate(save: { _ in })
        let (coordinator, pad) = try await connected(
            [.answer("SUCCESS"), .answer("INVALID_PARAMETER"), .refused, .lost, .answer("SUCCESS")], gate: gate)
        func press(_ key: RemoteKey) async -> KeyDispatch {
            guard let pass = await gate.takeKey(alongsideSent: false) else { return .notSent(.busy) }
            let result = await coordinator.press(key, on: tv, window: pass)
            await gate.finishKey(pass)
            return result
        }
        #expect(await press(.volumeUp) == .sent)
        #expect(await press(.input) == .notTaken)
        #expect(await press(.home) == .notTaken)
        #expect(await press(.volumeUp) == .uncertain)
        // One lost answer neither repeats the press nor ends the session that Hafa TV's page lives on.
        #expect(await pad.pressed.count == 4)
        #expect(await coordinator.isConnected)
        #expect(await press(.volumeDown) == .sent)
        #expect(await pad.pressed.map(\.body) == [RemoteKey.volumeUp, .input, .home, .volumeUp, .volumeDown].map { try? $0.body() })
        #expect(await pad.pressed.allSatisfy { $0.path == "/key_command/" && $0.token?.bytes == token.bytes })
    }

    @Test func onlyTheGatesPassAndTheRightTVPress() async throws {
        let gate = TurnGate(save: { _ in })
        let (coordinator, pad) = try await connected([.answer("PAIRING_DENIED")], gate: gate)
        let own = LaunchWindow(deadline: .now + .seconds(5))
        #expect(await coordinator.press(.ok, on: tv, window: own) == .notSent(.unavailable))
        let pass = try #require(await gate.takeKey(alongsideSent: false))
        let other = try Target(stableID: "synthetic-other", model: tv.model, leafSHA256: tv.leafSHA256)
        #expect(await coordinator.press(.ok, on: other, window: pass) == .notSent(.reconfirmDevice))
        #expect(await pad.pressed.isEmpty)
        #expect(await coordinator.press(.ok, on: tv, window: pass) == .pairingRejected)
        #expect(await !coordinator.isConnected)
        await gate.finishKey(pass)
        #expect(await coordinator.press(.ok, on: tv, window: pass) == .notSent(.unconfirmed))

        // Without the recorded apps the TV's firmware was never checked.
        let bare = TurnGate(save: { _ in })
        let (plain, untouched) = try await connected([.answer("SUCCESS")], gate: bare, nativeApps: nil)
        let next = try #require(await bare.takeKey(alongsideSent: false))
        #expect(await plain.press(.ok, on: tv, window: next) == .notSent(.unavailable))
        #expect(await untouched.pressed.isEmpty)
    }

    // OK on a tile and OK on the Games button both ask for a turn while the TV still owes the answer to OK.
    @Test(arguments: [TurnRequest.tile, .gameStart])
    func aKeyAndATurnNeverGoOutTogether(pressed: TurnRequest) async throws {
        let gate = TurnGate(save: { _ in })
        let (coordinator, pad) = try await connected([.hold], gate: gate)
        let pass = try #require(await gate.takeKey(alongsideSent: false))
        let press = Task { await coordinator.press(.volumeUp, on: tv, window: pass) }
        try await eventually { await pad.holding }
        #expect(await gate.takeKey(alongsideSent: true) == nil)
        #expect(await gate.take(.automaticReturn) == .refused(.busy))
        #expect(await gate.take(.pageRecovery) == .refused(.busy))
        #expect(await gate.take(.gameEnd) == .refused(.busy))
        #expect(await gate.take(.phone(action: "Netflix"), id: "zero") == .refused(.busy))
        // Only what the key pressed on our page may start, and it goes on when the key is done.
        guard case .taken(let tile) = await gate.take(pressed) else { Issue.record("expected a turn"); return }
        let begin = Task { await gate.beginSending(for: tile) }
        #expect(await gate.takeKey(alongsideSent: true) == nil)
        try await Task.sleep(for: .milliseconds(20))
        #expect(await gate.snapshot().activeTurn?.step == .taken)
        await pad.release()
        #expect(await press.value == .sent)
        await gate.finishKey(pass)
        #expect(await begin.value == .ready)
        #expect(await gate.refuse(for: tile, beforeHanding: true))

        // A turn that ends meanwhile doesn't wait on.
        let other = try #require(await gate.takeKey(alongsideSent: false))
        guard case .taken(let left) = await gate.take(pressed) else { Issue.record("expected a turn"); return }
        let ended = Task { await gate.beginSending(for: left) }
        try await Task.sleep(for: .milliseconds(20))
        #expect(await gate.refuse(for: left, reason: .cancelled))
        #expect(await ended.value == .refused(.refused))
        await gate.finishKey(other)

        guard case .taken(let handle) = await gate.take(.phone(action: "Netflix"), id: "one") else {
            Issue.record("expected a turn"); return
        }
        #expect(await gate.takeKey(alongsideSent: true) == nil)
        #expect(await gate.beginSending(for: handle) == .ready)
        let turnPass = try #require(await gate.issuePass(for: handle, readingArrivedAt: .now))
        #expect(await gate.takeKey(alongsideSent: true) == nil)
        #expect(turnPass.claim())
        #expect(await gate.takeKey(alongsideSent: true) == nil) // The TV hasn't answered the launch yet.
        #expect(await gate.tvAnswered(for: handle))
        #expect(await gate.takeKey(alongsideSent: false) == nil)
        let volume = try #require(await gate.takeKey(alongsideSent: true))
        await gate.finishKey(volume)
        #expect(await gate.confirmOpened(for: handle, proofArrivedAt: .now))
        #expect(await gate.takeKey(alongsideSent: false) != nil)
    }

    @Test func aPressIsNeverKeptForLater() async throws {
        let gate = TurnGate(save: { _ in })
        let pass = try #require(await gate.takeKey(alongsideSent: false))
        try await Task.sleep(for: .milliseconds(1050))
        #expect(!pass.claim())
        await gate.finishKey(pass)
        let last = try #require(await gate.takeKey(alongsideSent: false))
        await gate.shutdown()
        #expect(!last.claim())
        #expect(await gate.takeKey(alongsideSent: false) == nil)
    }
}
