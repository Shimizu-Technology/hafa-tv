import Foundation
import Testing
@testable import HafaTVPairing

private let info = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-A"}}}}"#
private let challenge = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"CHALLENGE_TYPE":1,"PAIRING_REQ_TOKEN":42}}"#
private let issued = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"AUTH_TOKEN":"synthetic-token"}}"#
private let denied = #"{"STATUS":{"RESULT":"PAIRING_DENIED"}}"#
private let infoPath = "/state/device/deviceinfo"

private actor Script: VizioTransport {
    nonisolated let leafSHA256 = Data(repeating: 7, count: 32)
    private var replies: [String]
    private let delay: Int?
    private var busy = false
    private var release: CheckedContinuation<Void, Never>?
    private(set) var requests: [VizioRequest] = []
    private(set) var closes = 0

    init(_ replies: [String], delay: Int? = nil) {
        self.replies = replies
        self.delay = delay
    }
    func exchange(_ request: VizioRequest) async throws -> Data {
        try Task.checkCancellation()
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        requests.append(request)
        guard !replies.isEmpty else { throw URLError(.timedOut) }
        let reply = replies.removeFirst()
        if requests.count == delay {
            await withCheckedContinuation { release = $0 }
        }
        return Data(reply.utf8)
    }
    func close() {
        closes += 1
        release?.resume()
        release = nil
    }
    func waitForReply() async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while release == nil {
            guard ContinuousClock.now < deadline else { throw PairingFailure.unavailable }
            await Task.yield()
        }
    }
}

@Suite(.timeLimit(.minutes(2)))
struct VizioChannelTests {
    private let id = UUID()
    private func start(_ peer: VizioChannel, _ target: Target) async throws {
        try await peer.requestPIN(clientID: id, name: "Hafa TV", boundTo: target)
    }

    @Test func cancelledPINPromptStillCancelsTVChallenge() async throws {
        let script = Script([info, challenge, "{}"])
        let peer = VizioChannel(transport: script)
        let target = try Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: script.leafSHA256)
        let store = Memory()
        let coordinator = PairingCoordinator(store: store)
        let pairing = Task {
            try await coordinator.pair(selected: target, confirmed: true, peer: peer) {
                withUnsafeCurrentTask { $0?.cancel() }
                try Task.checkCancellation()
                return try PIN("0000")
            }
        }
        await #expect(throws: PairingFailure.cancelled) { try await pairing.value }
        await peer.close()
        #expect(await script.requests.map(\.path) == [infoPath, "/pairing/start", "/pairing/cancel"])
        #expect(await script.closes == 1)
        #expect(try store.read(target.account) == nil)
    }

    @Test func oneExchangeAndIdentityRecheck() async throws {
        let script = Script([info, challenge, issued, info])
        let peer = VizioChannel(transport: script)
        let target = try await peer.identity()
        #expect(target.stableID == "synthetic-A")
        #expect(target.leafSHA256 == script.leafSHA256)
        try await start(peer, target)
        await #expect(throws: PairingFailure.unconfirmed) { try await start(peer, target) }
        let token = try await peer.pair(pin: PIN("0012"), boundTo: target)
        #expect(token.bytes == Data("synthetic-token".utf8))
        await #expect(throws: PairingFailure.unconfirmed) {
            try await peer.validate(token: PairingToken(bytes: Data("other".utf8)), boundTo: target)
        }
        #expect(try await peer.validate(token: token, boundTo: target) == .accepted)
        await #expect(throws: PairingFailure.unconfirmed) {
            try await peer.validate(token: token, boundTo: target)
        }
        await peer.close()
        let requests = await script.requests
        try #require(requests.map(\.path) == [infoPath, "/pairing/start", "/pairing/pair", infoPath])
        #expect(requests.prefix(3).allSatisfy { $0.token == nil })
        #expect(requests[0].body == nil && requests[3].body == nil)
        #expect(requests[3].token?.bytes == token.bytes)
        let begin = try JSONDecoder().decode([String: String].self, from: #require(requests[1].body))
        #expect(begin == ["DEVICE_ID": id.uuidString.lowercased(), "DEVICE_NAME": "Hafa TV"])
        let pair = try JSONSerialization.jsonObject(with: #require(requests[2].body)) as? NSDictionary
        let expected: NSDictionary = ["DEVICE_ID": id.uuidString.lowercased(), "RESPONSE_VALUE": "0012",
                                      "CHALLENGE_TYPE": 1, "PAIRING_REQ_TOKEN": 42]
        #expect(pair == expected)
    }

    @Test func identityMustBeUniqueAndBound() async throws {
        for bad in [info.replacingOccurrences(of: "V655-G9", with: "other"),
                    info.replacingOccurrences(of: "synthetic-A", with: "192.0.2.1"),
                    info.replacingOccurrences(of: #""VALUE":"#, with: #""SERIAL_NUMBER":"other","VALUE":"#),
                    #"{"STATUS":{"RESULT":"SUCCESS"},"ITEMS":[{},{}]}"#] {
            let peer = VizioChannel(transport: Script([bad]))
            await #expect(throws: PairingFailure.reconfirmDevice) { try await peer.identity() }
        }
        let script = Script([#"{"STATUS":{"RESULT":"SUCCESS"},"ITEMS":[{"MODEL_NAME":"V655-G9","SERIAL_NUMBER":"synthetic-A"}]}"#])
        let peer = VizioChannel(transport: script)
        let other = try Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 0, count: 32))
        await #expect(throws: PairingFailure.unconfirmed) { try await start(peer, other) }
        let observed = try await peer.identity()
        await #expect(throws: PairingFailure.reconfirmDevice) { try await start(peer, other) }
        await #expect(throws: PairingFailure.unconfirmed) {
            try await peer.requestPIN(clientID: id, name: "Other", boundTo: observed)
        }
        await #expect(throws: PairingFailure.reconfirmDevice) {
            try await peer.validate(token: PairingToken(bytes: Data("synthetic".utf8)), boundTo: other)
        }
        #expect(await script.requests.count == 1)
    }

    @Test func validationDistinguishesRejectionOutageAndDrift() async throws {
        let token = try PairingToken(bytes: Data("synthetic".utf8))
        let peer = VizioChannel(transport: Script([info, denied]))
        let observed = try await peer.identity()
        #expect(try await peer.validate(token: token, boundTo: observed) == .explicitlyRejected)
        for replies in [[info], [info, "{}"], [info, #"{"STATUS":{"RESULT":"FAILED"}}"#]] {
            let other = VizioChannel(transport: Script(replies))
            let target = try await other.identity()
            await #expect(throws: PairingFailure.unavailable) {
                try await other.validate(token: token, boundTo: target)
            }
        }
        let drift = VizioChannel(transport: Script([info, info.replacingOccurrences(of: "synthetic-A", with: "synthetic-B")]))
        let target = try await drift.identity()
        await #expect(throws: PairingFailure.reconfirmDevice) {
            try await drift.validate(token: token, boundTo: target)
        }
    }

    @Test func cancelOutstandingChallengeOnlyOnce() async throws {
        for reply in [challenge, challenge.replacingOccurrences(of: "42", with: "true")] {
            let script = Script([info, reply])
            let peer = VizioChannel(transport: script)
            let target = try await peer.identity()
            if reply == challenge {
                try await start(peer, target)
            } else {
                await #expect(throws: PairingFailure.unavailable) { try await start(peer, target) }
            }
            await peer.close()
            await peer.close()
            await #expect(throws: PairingFailure.cancelled) {
                try await peer.pair(pin: PIN("0000"), boundTo: target)
            }
            let requests = await script.requests
            try #require(requests.map(\.path) == [infoPath, "/pairing/start", "/pairing/cancel"])
            #expect(requests[1].body == requests[2].body)
            #expect(requests[2].token == nil)
            #expect(await script.closes == 1)
        }
    }

    @Test func deniedOrInvalidPINReplyCannotBeRetried() async throws {
        for reply in [denied, issued.replacingOccurrences(of: "synthetic-token", with: "bad token")] {
            let script = Script([info, challenge, reply])
            let peer = VizioChannel(transport: script)
            let target = try await peer.identity()
            try await start(peer, target)
            await #expect(throws: PairingFailure.pairingRejected) {
                try await peer.pair(pin: PIN("0000"), boundTo: target)
            }
            await #expect(throws: PairingFailure.unconfirmed) {
                try await peer.pair(pin: PIN("0000"), boundTo: target)
            }
            #expect(await script.requests.count == 3)
            await peer.close()
        }
    }

    @Test func closeInterruptsEveryStepWithoutConcurrentCancel() async throws {
        for step in 1...4 {
            let script = Script([info, challenge, issued, info], delay: step)
            let peer = VizioChannel(transport: script)
            let work = Task {
                let target = try await peer.identity()
                try await start(peer, target)
                let token = try await peer.pair(pin: PIN("0000"), boundTo: target)
                return try await peer.validate(token: token, boundTo: target)
            }
            try await script.waitForReply()
            await #expect(throws: PairingFailure.busy) { try await peer.identity() }
            await peer.close()
            await #expect(throws: PairingFailure.cancelled) { try await work.value }
            #expect(await script.requests.count == step)
            #expect(await script.closes == 1)
        }
    }

    @Test func lateDenialStillBlocksSavedPairing() async throws {
        let script = Script([info, denied], delay: 2)
        let peer = VizioChannel(transport: script)
        let target = try await peer.identity()
        let work = Task { try await peer.validate(token: PairingToken(bytes: Data("synthetic".utf8)), boundTo: target) }
        try await script.waitForReply()
        await peer.close()
        #expect(try await work.value == .explicitlyRejected)
    }
}
