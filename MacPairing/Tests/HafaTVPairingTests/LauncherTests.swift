import Foundation
import Testing
@testable import HafaTVPairing

// Synthetic names and identities only. Nothing here opens a socket.
private let fixed = try! FixedLauncher(host: "launcher.example.invalid")
private let canonical = #"{"VALUE":{"APP_ID":"17","MESSAGE":"https://launcher.example.invalid:8754/","NAME_SPACE":4}}"#
private let deviceInfo = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-A"}}}}"#
private let success = #"{"STATUS":{"RESULT":"SUCCESS"}}"#
private let failed = #"{"STATUS":{"RESULT":"FAILED"}}"#
private let denied = #"{"STATUS":{"RESULT":"PAIRING_DENIED"}}"#
private let alpha = try! Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 7, count: 32))
private let beta = try! Target(stableID: "synthetic-B", model: "V655-G9", leafSHA256: alpha.leafSHA256)
private let token = try! PairingToken(bytes: Data("synthetic-token".utf8))
private let address = [10, 0, 0, 7].map(String.init).joined(separator: ".")

private func eventually(_ condition: @Sendable () async -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(15)
    while !(await condition()) {
        guard ContinuousClock.now < end else { throw PairingFailure.unavailable }
        await Task.yield()
    }
}

private enum Step: Sendable { case reply(String), fail(any Error), hold(String), completedAtStop(String, Int, Bool, Int?) }

private actor Pad: LaunchTransport {
    nonisolated let leafSHA256 = alpha.leafSHA256
    private var replies: [String]
    private var steps: [Step]
    private var released = false
    private var closed = false
    private var busy = false
    private(set) var holding = false
    private(set) var exchanged: [VizioRequest] = []
    private(set) var dispatched: [VizioRequest] = []
    private(set) var closes = 0

    init(_ steps: [Step], replies: [String] = [deviceInfo, deviceInfo]) {
        self.steps = steps
        self.replies = replies
    }
    func exchange(_ request: VizioRequest) throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        exchanged.append(request)
        guard !replies.isEmpty else { throw URLError(.timedOut) }
        return Data(replies.removeFirst().utf8)
    }
    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        guard window.claim() else { throw PairingFailure.unavailable }
        dispatched.append(request)
        guard !steps.isEmpty else { throw URLError(.timedOut) }
        switch steps.removeFirst() {
        case .reply(let reply): return Data(reply.utf8)
        case .fail(let error): throw error
        case .completedAtStop(let reply, let code, let cancelled, let length):
            let endpoint = try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256)
            let transport = PinnedTransport(endpoint)
            let urlRequest = try endpoint.build(request)
            let response = HTTPURLResponse(url: urlRequest.url!, statusCode: code,
                                           httpVersion: nil, headerFields: length.map { ["Content-Length": String($0)] })!
            let (bytes, writer) = AsyncThrowingStream<UInt8, Error>.makeStream()
            for byte in reply.utf8 { writer.yield(byte) }
            holding = true
            try await eventually { await self.closed }
            await transport.close()
            writer.finish(throwing: cancelled ? URLError(.cancelled) : nil)
            do { return try await transport.collect(bytes, response: response, request: urlRequest) }
            catch { throw DispatchUncertain() }
        case .hold(let reply):
            // Bytes are on the wire. Close or cancellation interrupts the reply only.
            holding = true
            let end = ContinuousClock.now + .seconds(15)
            while !released, !closed, !Task.isCancelled, ContinuousClock.now < end { await Task.yield() }
            holding = false
            guard released, !closed, !Task.isCancelled else { throw URLError(.cancelled) }
            return Data(reply.utf8)
        }
    }
    func release() { released = true }
    func close() { closed = true; closes += 1 }
}

/// A transport that predates launch support.
private actor Plain: VizioTransport {
    nonisolated let leafSHA256 = alpha.leafSHA256
    private var busy = false
    private var replies = [deviceInfo, deviceInfo]
    func exchange(_ request: VizioRequest) throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        return Data(replies.removeFirst().utf8)
    }
    func close() {}
}

private func authorized(_ steps: [Step]) async throws -> (VizioChannel, Pad) {
    let pad = Pad(steps)
    let channel = VizioChannel(transport: pad)
    let target = try await channel.identity()
    #expect(target == alpha)
    #expect(try await channel.validate(token: token, boundTo: alpha) == .accepted)
    return (channel, pad)
}

private actor LaunchPeer: LauncherChannel {
    private var results: [LauncherDispatch]
    private var hold: Bool
    private let onClose: LauncherDispatch
    private(set) var holding = false
    private(set) var closed = false
    private(set) var launchers: [FixedLauncher] = []
    private(set) var targets: [Target] = []

    init(_ results: [LauncherDispatch] = [], hold: Bool = false, onClose: LauncherDispatch = .uncertain) {
        self.results = results
        self.hold = hold
        self.onClose = onClose
    }
    func identity() -> Target { alpha }
    func requestPIN(clientID: UUID, name: String, boundTo: Target) {}
    func pair(pin: PIN, boundTo: Target) -> PairingToken { token }
    func validate(token: PairingToken, boundTo: Target) -> Validation { .accepted }
    func close() { closed = true }
    func release() { hold = false }
    func openLauncher(_ launcher: FixedLauncher, boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        launchers.append(launcher)
        targets.append(target)
        if hold {
            holding = true
            let end = ContinuousClock.now + .seconds(15)
            while hold, !closed, ContinuousClock.now < end { await Task.yield() }
            holding = false
            if closed { return onClose }
        }
        return results.isEmpty ? .acceptedByTV : results.removeFirst()
    }
}

private func connected(_ peer: LaunchPeer, store: Memory = Memory(),
                       launcher: FixedLauncher? = fixed) async throws -> PairingCoordinator {
    let coordinator = PairingCoordinator(store: store, launcher: launcher)
    try await coordinator.pair(selected: alpha, confirmed: true, peer: peer) { try PIN("0000") }
    #expect(await coordinator.isConnected)
    return coordinator
}

@Suite(.timeLimit(.minutes(2)))
struct FixedLauncherTests {
    @Test func matchesNodeLauncherNames() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Fixtures/launcher-hosts.json")
        let cases = try JSONDecoder().decode([String: [String]].self, from: Data(contentsOf: file))
        for host in try #require(cases["valid"]) { _ = try FixedLauncher(host: host) }
        for host in try #require(cases["invalid"]) {
            #expect(throws: PairingFailure.unavailable) { try FixedLauncher(host: host) }
        }
    }

    @Test func onlyALowercaseNameBecomesTheFixedHTTPSPage() throws {
        for host in ["launcher.example.invalid", "a-1.b2.invalid"] {
            #expect(try FixedLauncher(host: host).message == "https://\(host):8754/")
        }
        let long = String(repeating: "a", count: 64)
        let huge = Array(repeating: String(repeating: "a", count: 63), count: 4).joined(separator: ".")
        for host in ["", "localhost", "tv.localhost", "launcher", address, "192.0.2.4", "0x7f.0x1", "::1", "[::1]",
                     "Launcher.example.invalid", "launcher.invalid.", ".invalid", "a..invalid", "-a.invalid",
                     "a-.invalid", "launcher.invalid:8754", "launcher.invalid/x", "user@launcher.invalid",
                     "https://launcher.invalid", "launcher.invalid?x=1", "launcher.invalid#x", "a b.invalid",
                     "l\u{0430}uncher.invalid", "\(long).invalid", huge] {
            #expect(throws: PairingFailure.unavailable) { try FixedLauncher(host: host) }
        }
        #expect(String(reflecting: fixed) == "[private]")
        #expect(Mirror(reflecting: fixed).children.isEmpty)
    }

    @Test func bodyIsCanonicalAndTheOnlyAcceptedShape() throws {
        let body = try fixed.body()
        #expect(String(decoding: body, as: UTF8.self) == canonical)
        #expect(FixedLauncher.accepts(body))
        for bad in [canonical.replacingOccurrences(of: #""17""#, with: #""18""#),
                    canonical.replacingOccurrences(of: ":4}", with: ":5}"),
                    canonical.replacingOccurrences(of: ":4}", with: #":"4"}"#),
                    canonical.replacingOccurrences(of: "https:", with: "http:"),
                    canonical.replacingOccurrences(of: ":8754/", with: ":8753/"),
                    canonical.replacingOccurrences(of: ":8754/", with: ":8754/jellyfin"),
                    canonical.replacingOccurrences(of: ":8754/", with: ":8754/?next=x"),
                    canonical.replacingOccurrences(of: "launcher.example.invalid", with: address),
                    canonical.replacingOccurrences(of: "https://launcher.example.invalid:8754/", with: ""),
                    canonical.replacingOccurrences(of: #""NAME_SPACE":4"#, with: #""NAME_SPACE":4,"ACTION":"play""#),
                    canonical.replacingOccurrences(of: "}}", with: #"},"URI":"x"}"#),
                    canonical.replacingOccurrences(of: ":8754/", with: #":8754\/"#),
                    canonical.replacingOccurrences(of: ",", with: ", "),
                    #"{"VALUE":{"APP_ID":"17","NAME_SPACE":4,"MESSAGE":null}}"#, "{}", ""] {
            #expect(!FixedLauncher.accepts(Data(bad.utf8)))
        }
    }

    @Test func endpointBuildsOnlyAnAuthorizedFixedLaunch() throws {
        let endpoint = try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256)
        let body = try fixed.body()
        let request = try endpoint.build(.init(path: "/app/launch", body: body, token: token))
        #expect(request.httpMethod == "PUT")
        #expect(request.url?.scheme == "https")
        #expect(request.url?.path == "/app/launch")
        #expect(request.url?.query == nil)
        #expect(request.httpBody == body)
        #expect(request.value(forHTTPHeaderField: "AUTH") == "synthetic-token")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let other = Data(canonical.replacingOccurrences(of: #""17""#, with: #""3""#).utf8)
        for input in [VizioRequest(path: "/app/launch", body: body, token: nil),
                      VizioRequest(path: "/app/launch", body: nil, token: token),
                      VizioRequest(path: "/app/launch", body: other, token: token),
                      VizioRequest(path: "/app/launch/", body: body, token: token),
                      VizioRequest(path: "/key_command/", body: body, token: token)] {
            #expect(throws: PairingFailure.unavailable) { try endpoint.build(input) }
        }
    }

    @Test func onlyInitialPinRejectionProvesNoDispatch() throws {
        let endpoint = try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256)
        let changed = Data(repeating: 8, count: 32)
        let initial = PinnedPeer(endpoint)
        #expect(initial.launchFailure is DispatchUncertain)
        #expect(!initial.evaluatePin(host: address, port: 7345, digest: changed))
        #expect(initial.launchFailure as? PairingFailure == .reconfirmDevice)
        #expect(!initial.evaluatePin(host: address, port: 7345, digest: alpha.leafSHA256))
        let later = PinnedPeer(endpoint)
        #expect(later.evaluatePin(host: address, port: 7345, digest: alpha.leafSHA256))
        #expect(!later.evaluatePin(host: address, port: 7345, digest: changed))
        #expect(later.launchFailure is DispatchUncertain)
    }

    @Test func ambiguousOrEncodedDenialCannotRevokePairing() async throws {
        let endpoint = try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256)
        let transport = PinnedTransport(endpoint)
        let request = try endpoint.build(.init(path: FixedLauncher.path, body: fixed.body(), token: token))
        #expect(request.value(forHTTPHeaderField: "Accept-Encoding") == "identity")
        for headers in [["Content-Encoding": "gzip"], ["Content-Length": "invalid"],
                        ["Content-Length": String(denied.utf8.count), "Transfer-Encoding": "chunked"]] {
            let response = HTTPURLResponse(url: request.url!, statusCode: 403,
                                           httpVersion: nil, headerFields: headers)!
            let (bytes, writer) = AsyncStream<UInt8>.makeStream()
            for byte in denied.utf8 { writer.yield(byte) }
            writer.finish()
            await #expect(throws: PairingFailure.unavailable) {
                _ = try await transport.collect(bytes, response: response, request: request)
            }
        }
        await transport.close()
    }

    @Test func pinnedTransportSeparatesLaunchAndRefusesBeforeIO() async throws {
        let transport = PinnedTransport(try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256))
        let launch = VizioRequest(path: "/app/launch", body: try fixed.body(), token: token)
        await #expect(throws: PairingFailure.unavailable) { try await transport.exchange(launch) }
        await #expect(throws: PairingFailure.unavailable) {
            try await transport.dispatch(.init(path: "/state/device/deviceinfo", body: nil, token: token), window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        await #expect(throws: PairingFailure.unavailable) {
            try await transport.dispatch(.init(path: "/app/launch", body: Data("{}".utf8), token: token), window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        await transport.close()
        await #expect(throws: PairingFailure.cancelled) { try await transport.dispatch(launch, window: LaunchWindow(deadline: .now + .seconds(10))) }
    }


}

@Suite(.timeLimit(.minutes(2)))
struct LauncherChannelTests {
    @Test func launchNeedsAcceptedValidationForTheSameTarget() async throws {
        let pad = Pad([.reply(success)], replies: [deviceInfo, denied])
        let channel = VizioChannel(transport: pad)
        #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
        let target = try await channel.identity()
        #expect(await channel.openLauncher(fixed, boundTo: target, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
        #expect(try await channel.validate(token: token, boundTo: target) == .explicitlyRejected)
        #expect(await channel.openLauncher(fixed, boundTo: target, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
        let (ready, other) = try await authorized([.reply(success)])
        #expect(await ready.openLauncher(fixed, boundTo: beta, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.reconfirmDevice))
        #expect(await ready.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
        #expect(await pad.dispatched.isEmpty)
        #expect(await other.dispatched.isEmpty)
    }

    @Test func acceptedLaunchCarriesOnlyTheFixedPageAndValidatedToken() async throws {
        let (channel, pad) = try await authorized([.reply(success), .reply(success)])
        #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        let sent = await pad.dispatched
        try #require(sent.count == 2)
        for request in sent {
            #expect(request.path == "/app/launch")
            #expect(request.body.map { String(decoding: $0, as: UTF8.self) } == canonical)
            #expect(request.token?.bytes == token.bytes)
        }
        #expect(await pad.exchanged.map(\.path) == ["/state/device/deviceinfo", "/state/device/deviceinfo"])
        #expect(LauncherDispatch.acceptedByTV.mayHaveReachedTV)
        #expect(!LauncherDispatch.notSent(.unavailable).mayHaveReachedTV)
    }

    @Test func definiteNonDispatchKeepsTheSessionWithoutRetrying() async throws {
        let (channel, pad) = try await authorized([.fail(PairingFailure.unavailable), .reply(success)])
        #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await pad.dispatched.count == 1)
        #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        #expect(await pad.dispatched.count == 2)
    }

    @Test func uncertainRejectedOrChangedPinSpendsTheSession() async throws {
        let cases: [(Step, LauncherDispatch)] = [
            (.fail(URLError(.timedOut)), .uncertain), (.fail(DispatchUncertain()), .uncertain),
            (.reply(failed), .uncertain), (.reply("{}"), .uncertain), (.reply(denied), .pairingRejected),
            (.fail(PairingFailure.reconfirmDevice), .notSent(.reconfirmDevice))
        ]
        for (step, expected) in cases {
            let (channel, pad) = try await authorized([step, .reply(success)])
            #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == expected)
            #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
            #expect(await pad.dispatched.count == 1)
        }
    }

    @Test func overlappingLaunchIsRefusedNotQueued() async throws {
        let (channel, pad) = try await authorized([.hold(success), .reply(success)])
        let first = Task { await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await pad.holding }
        #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.busy))
        await #expect(throws: PairingFailure.busy) { try await channel.validate(token: token, boundTo: alpha) }
        await pad.release()
        #expect(await first.value == .acceptedByTV)
        #expect(await pad.dispatched.count == 1)
    }

    @Test func closeDuringLaunchIsUncertainAndCloseBeforeSendsNothing() async throws {
        let (channel, pad) = try await authorized([.hold(success)])
        let work = Task { await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await pad.holding }
        await channel.close()
        #expect(await work.value == .uncertain)
        #expect(await pad.closes == 1)
        #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.cancelled))
        #expect(await pad.dispatched.count == 1)

        let (idle, quiet) = try await authorized([.reply(success)])
        await idle.close()
        #expect(await idle.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.cancelled))
        #expect(await quiet.dispatched.isEmpty)
    }

    @Test func cancellationBeforeSendsNothingAndDuringIsUncertain() async throws {
        let (channel, pad) = try await authorized([.hold(success)])
        let early = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        #expect(await early.value == .notSent(.cancelled))
        #expect(await pad.dispatched.isEmpty)
        let late = Task { await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await pad.holding }
        late.cancel()
        #expect(await late.value == .uncertain)
        #expect(await channel.openLauncher(fixed, boundTo: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
        #expect(await pad.dispatched.count == 1)
    }

    @Test func transportWithoutLaunchSupportSendsNothing() async throws {
        let channel = VizioChannel(transport: Plain())
        let target = try await channel.identity()
        #expect(try await channel.validate(token: token, boundTo: target) == .accepted)
        #expect(await channel.openLauncher(fixed, boundTo: target, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
    }
}

@Suite(.timeLimit(.minutes(2)))
struct LauncherCoordinatorTests {
    @Test func dispatchClaimRequiresTimeAndSurvivesNoReplay() async throws {
        let store = Memory()
        let peer = LaunchPeer()
        let coordinator = try await connected(peer, store: store)
        let expired = LaunchWindow(deadline: .now)
        let stopped = LaunchWindow(deadline: .now + .seconds(10))
        #expect(stopped.cancelBeforeSend())
        for window in [expired, stopped] {
            #expect(await coordinator.openLauncher(on: alpha, window: window) == .notSent(.unavailable))
            #expect(window.cancelBeforeSend())
            guard case .credential? = try store.read(alpha.account) else {
                Issue.record("Refusal lost the saved pairing")
                return
            }
        }
        #expect(await peer.launchers.isEmpty)
        let current = LaunchWindow(deadline: .now + .seconds(10))
        #expect(await coordinator.openLauncher(on: alpha, window: current) == .acceptedByTV)
        #expect(!current.cancelBeforeSend())
        #expect(!current.claim())
        #expect(await peer.launchers == [fixed])
        await coordinator.stop()
    }

    @Test func requiresConfiguredLauncherSessionAndSelectedTV() async throws {
        let unconfigured = LaunchPeer()
        let plain = try await connected(unconfigured, launcher: nil)
        #expect(await plain.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await PairingCoordinator(store: Memory(), launcher: fixed).openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
        let peer = LaunchPeer()
        let coordinator = try await connected(peer)
        #expect(await coordinator.openLauncher(on: beta, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.reconfirmDevice))
        #expect(await coordinator.isConnected)
        let cancelled = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        #expect(await cancelled.value == .notSent(.cancelled))
        #expect(await unconfigured.launchers.isEmpty)
        #expect(await peer.launchers.isEmpty)
    }

    @Test func opensOnlyTheConfiguredLauncherOnTheBoundTV() async throws {
        let peer = LaunchPeer([.acceptedByTV, .notSent(.unavailable), .acceptedByTV])
        let coordinator = try await connected(peer)
        #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        #expect(await coordinator.isConnected)
        // A definite failure keeps the session. Only a new operator call sends again.
        #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await coordinator.isConnected)
        #expect(await peer.launchers.count == 2)
        #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        #expect(await peer.launchers == [fixed, fixed, fixed])
        #expect(await peer.targets == [alpha, alpha, alpha])
    }

    @Test func overlapIsRefusedAndStopKeepsTheUncertainResult() async throws {
        let peer = LaunchPeer(hold: true)
        let coordinator = try await connected(peer)
        let first = Task { await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await peer.holding }
        #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.busy))
        await #expect(throws: PairingFailure.busy) { try await coordinator.resume(selected: alpha, peer: LaunchPeer()) }
        await coordinator.stop()
        #expect(await first.value == .uncertain)
        #expect(await !coordinator.isConnected)
        #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
        #expect(await peer.launchers.count == 1)
    }

    @Test func uncertainEndsTheSessionWithoutRetry() async throws {
        for result in [LauncherDispatch.uncertain, .notSent(.reconfirmDevice)] {
            let peer = LaunchPeer([result])
            let coordinator = try await connected(peer)
            #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == result)
            #expect(await !coordinator.isConnected)
            #expect(await peer.closed)
            #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
            #expect(await peer.launchers.count == 1)
        }
    }

    @Test func failedReservationSendsNothing() async throws {
        let store = Memory()
        let peer = LaunchPeer()
        let coordinator = try await connected(peer, store: store)
        store.fail("replace")
        #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.storageUnavailable))
        #expect(await peer.launchers.isEmpty)
        #expect(await !coordinator.isConnected)
    }

    @Test func storageFailureAfterDispatchKeepsThePairingBlocked() async throws {
        let store = Memory()
        let peer = LaunchPeer(hold: true)
        let coordinator = try await connected(peer, store: store)
        let work = Task { await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await peer.holding }
        store.fail("replace")
        await peer.release()
        #expect(await work.value == .uncertain)
        #expect(await !coordinator.isConnected)
        guard case .blocked? = try store.read(alpha.account) else {
            Issue.record("missing reservation"); return
        }
    }

    @Test(arguments: [false, true])
    func lateAcceptanceAfterStopOrForgetIsUncertain(forget: Bool) async throws {
        let store = Memory()
        let peer = LaunchPeer(hold: true, onClose: .acceptedByTV)
        let coordinator = try await connected(peer, store: store)
        let work = Task { await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await peer.holding }
        if forget { try await coordinator.forget(selected: alpha) }
        else { await coordinator.stop() }
        #expect(await work.value == .uncertain)
        #expect(await !coordinator.isConnected)
        if forget { #expect(try store.read(alpha.account) == nil) }
    }

    @Test(arguments: [denied, success, String(denied.dropLast())], [200, 401, 403])
    func completeReplyAtStopPreservesOnlyDenial(_ reply: String, code: Int) async throws {
        for cancelled in [false, true] {
            try await checkReplyAtStop(reply, code: code, cancelled: cancelled)
        }
    }

    @Test(arguments: [200, 401, 403], [false, true])
    func denialMustMatchDeclaredByteCount(code: Int, cancelled: Bool) async throws {
        // Even a syntactically complete object can be a prefix of a longer response.
        for delta in [1, 0, -1] {
            try await checkReplyAtStop(denied, code: code, cancelled: cancelled,
                                       length: denied.utf8.count + delta)
        }
    }

    private func checkReplyAtStop(_ reply: String, code: Int, cancelled: Bool, length: Int? = nil) async throws {
        let store = Memory()
        try store.insert(Record(account: alpha.account, model: alpha.model,
                                leafSHA256: alpha.leafSHA256, clientID: UUID(), token: token.bytes))
        let coordinator = PairingCoordinator(store: store, launcher: fixed)
        let pad = Pad([.completedAtStop(reply, code, cancelled, length)])
        try await coordinator.resume(selected: alpha, peer: VizioChannel(transport: pad))
        let work = Task { await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await pad.holding }
        await coordinator.stop()
        let result = await work.value
        let complete = length.map { $0 == reply.utf8.count } ?? !cancelled
        if reply == denied && complete {
            #expect(result == .pairingRejected)
            guard case .blocked? = try store.read(alpha.account) else {
                Issue.record("Stop masked the complete pairing denial"); return
            }
        } else {
            #expect(result == .uncertain)
            guard case .credential? = try store.read(alpha.account) else {
                Issue.record("an inconclusive response was treated as rejection"); return
            }
        }
    }

    @Test func explicitRejectionBlocksTheSavedPairing() async throws {
        let store = Memory()
        let peer = LaunchPeer([.pairingRejected])
        let coordinator = try await connected(peer, store: store)
        #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .pairingRejected)
        #expect(await !coordinator.isConnected)
        guard case .blocked? = try store.read(alpha.account) else {
            Issue.record("rejection did not block the saved pairing"); return
        }
        await #expect(throws: PairingFailure.forgetRequired) {
            try await coordinator.resume(selected: alpha, peer: LaunchPeer())
        }
    }

    @Test func forgetDuringLaunchCannotRestoreARecord() async throws {
        let store = Memory()
        let peer = LaunchPeer(hold: true, onClose: .pairingRejected)
        let coordinator = try await connected(peer, store: store)
        let work = Task { await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await peer.holding }
        try await coordinator.forget(selected: alpha)
        #expect(await work.value == .pairingRejected)
        #expect(try store.read(alpha.account) == nil)
        #expect(await !coordinator.isConnected)
    }
}

@Test(.timeLimit(.minutes(2))) func fileReservationDoesNotEraseCredentialsDuringLaunch() async throws {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: url) }
    let dir = try PrivateDirectory(url.path)
    let coordinator = FilePairingStore(dir).coordinator(launcher: fixed)
    let peer = LaunchPeer([.pairingRejected], hold: true)
    try await coordinator.pair(selected: alpha, confirmed: true, peer: peer) { try PIN("0000") }
    let task = Task { await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(15))) }
    try await eventually { await peer.holding }
    #expect(try FilePairingStore(dir).matches(alpha))
    await peer.release()
    #expect(await task.value == .pairingRejected)
    #expect(try !FilePairingStore(dir).paired)
}
