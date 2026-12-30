import Foundation
import os
import Testing
@testable import HafaTVPairing

// Synthetic names, identities, firmware strings and app identifiers only. Nothing opens a socket.
private let fixed = try! FixedLauncher(host: "launcher.example.invalid")
private let firmware = "synthetic-fw-1"
private let otherFirmware = "synthetic-fw-2"
private let runtimeApp = try! VizioAppIdentifier(appID: "synthetic-runtime", namespace: 4)
private let ytLaunch = try! VizioAppIdentifier(appID: "synthetic-yt-launch", namespace: 2)
private let ytReadback = try! VizioAppIdentifier(appID: "synthetic-yt-read", namespace: 2)
private let disneyLaunch = try! VizioAppIdentifier(appID: "synthetic-disney", namespace: 2)
private let netflixLaunch = try! VizioAppIdentifier(appID: "synthetic-netflix", namespace: 3)
private let startingApp = try! VizioAppIdentifier(appID: "synthetic-start", namespace: 2)

private let registry = try! VerifiedNativeAppRegistry(target: alpha,
    firmware: firmware,
    runtime: [runtimeApp],
    mappings: [
        .youtube: try! VerifiedNativeAppMapping(firmware: firmware, launch: ytLaunch, readback: [ytReadback]),
        .disneyPlus: try! VerifiedNativeAppMapping(firmware: firmware, launch: disneyLaunch, readback: [disneyLaunch]),
        .netflix: try! VerifiedNativeAppMapping(firmware: firmware, launch: netflixLaunch, readback: [netflixLaunch])
    ]
)

private let canonicalYouTube = #"{"VALUE":{"APP_ID":"synthetic-yt-launch","MESSAGE":"","NAME_SPACE":2}}"#
private let canonicalUnregistered = #"{"VALUE":{"APP_ID":"synthetic-other","MESSAGE":"","NAME_SPACE":2}}"#
private let deviceInfoWithFW = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-1","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-A"}}}}"#
private let deviceInfoWithoutFW = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-A"}}}}"#
private let deviceInfoOtherFW = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-2","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-A"}}}}"#
private let currentStartReply = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-start","NAME_SPACE":2,"MESSAGE":""}}}"#
private let currentYouTubeReply = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-yt-read","NAME_SPACE":2,"MESSAGE":null}}}"#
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
        try await Task.sleep(for: .milliseconds(5))
    }
}

private enum NativeStep: Sendable {
    case reply(String)
    case fail(any Error)
    case rotatedAndCancelled
    case hold(String)
    case completedAtStop(String, Int, Bool, Int?)
}

private actor NativePad: LaunchTransport {
    private nonisolated let pin = OSAllocatedUnfairLock(initialState: alpha.leafSHA256)
    nonisolated var leafSHA256: Data { pin.withLock { $0 } }
    private var exchangeSteps: [NativeStep]
    private var dispatchSteps: [NativeStep]
    private var released = false
    private var closed = false
    private var busy = false
    private(set) var holding = false
    private(set) var exchanged: [VizioRequest] = []
    private(set) var dispatched: [VizioRequest] = []
    private(set) var closes = 0

    init(
        exchange: [NativeStep] = [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW)],
        dispatch: [NativeStep] = []
    ) {
        self.exchangeSteps = exchange
        self.dispatchSteps = dispatch
    }

    func exchange(_ request: VizioRequest) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        exchanged.append(request)
        guard !exchangeSteps.isEmpty else { throw URLError(.timedOut) }
        return try await run(exchangeSteps.removeFirst(), request: request, isDispatch: false)
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        guard window.claim() else { throw PairingFailure.unavailable }
        dispatched.append(request)
        guard !dispatchSteps.isEmpty else { throw URLError(.timedOut) }
        return try await run(dispatchSteps.removeFirst(), request: request, isDispatch: true)
    }

    private func run(_ step: NativeStep, request: VizioRequest, isDispatch: Bool) async throws -> Data {
        switch step {
        case .reply(let reply):
            return Data(reply.utf8)
        case .fail(let error):
            throw error
        case .rotatedAndCancelled:
            pin.withLock { $0[0] ^= 1 }
            throw PairingFailure.cancelled
        case .completedAtStop(let reply, let code, let cancelled, let length):
            let endpoint = try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256, nativeApps: registry)
            let transport = PinnedTransport(endpoint)
            let urlRequest = try endpoint.build(request)
            let response = HTTPURLResponse(
                url: urlRequest.url!,
                statusCode: code,
                httpVersion: nil,
                headerFields: length.map { ["Content-Length": String($0)] }
            )!
            let (bytes, writer) = AsyncThrowingStream<UInt8, Error>.makeStream()
            for byte in reply.utf8 { writer.yield(byte) }
            holding = true
            try await eventually { await self.closed }
            await transport.close()
            writer.finish(throwing: cancelled ? URLError(.cancelled) : nil)
            do { return try await transport.collect(bytes, response: response, request: urlRequest) }
            catch { throw isDispatch ? (DispatchUncertain() as any Error) : PairingFailure.unavailable }
        case .hold(let reply):
            holding = true
            let end = ContinuousClock.now + .seconds(15)
            while !released, !closed, !Task.isCancelled, ContinuousClock.now < end { await Task.yield() }
            holding = false
            guard released, !closed, !Task.isCancelled else { throw URLError(.cancelled) }
            return Data(reply.utf8)
        }
    }

    func restorePin() { pin.withLock { $0 = alpha.leafSHA256 } }
    func release() { released = true }
    func close() { closed = true; closes += 1 }
}

private actor PlainFirmwareTransport: VizioTransport {
    nonisolated let leafSHA256 = alpha.leafSHA256
    private var busy = false
    private var replies = [deviceInfoWithFW, deviceInfoWithFW]
    func exchange(_ request: VizioRequest) throws -> Data {
        guard !busy else { throw PairingFailure.busy }
        busy = true
        defer { busy = false }
        return Data(replies.removeFirst().utf8)
    }
    func close() {}
}

private func authorizedNative(
    exchange: [NativeStep] = [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW)],
    dispatch: [NativeStep] = [],
    nativeApps: VerifiedNativeAppRegistry? = registry
) async throws -> (VizioChannel, NativePad) {
    let pad = NativePad(exchange: exchange, dispatch: dispatch)
    let channel = VizioChannel(transport: pad, nativeApps: nativeApps)
    let target = try await channel.identity()
    #expect(target == alpha)
    #expect(try await channel.validate(token: token, boundTo: alpha) == .accepted)
    return (channel, pad)
}

private actor NativePeer: LauncherChannel, NativeAppChannel {
    var verifiedFirmware: String? { nativeApps?.firmware }
    nonisolated let nativeApps: VerifiedNativeAppRegistry? = registry
    private var readResults: [CurrentAppRead]
    private var launchResults: [LauncherDispatch]
    private var holdClose = false
    private var holdResult = false
    private(set) var closing = false
    private(set) var closeCount = 0
    func delayShutdown() { holdClose = true; holdResult = true }
    func finishClose() { holdClose = false }
    func finishRead() { holdResult = false }
    private var holdRead: Bool
    private var holdLaunch: Bool
    private let onCloseRead: CurrentAppRead
    private let onCloseLaunch: LauncherDispatch
    private(set) var holding = false
    private(set) var waitingForReadRelease = false
    private(set) var closed = false
    private(set) var reads: [(Target, String)] = []
    private(set) var launches: [(NativeApp, Target, String)] = []
    private(set) var fixedLaunches: [FixedLauncher] = []

    init(
        reads: [CurrentAppRead] = [],
        launches: [LauncherDispatch] = [],
        holdRead: Bool = false,
        holdLaunch: Bool = false,
        onCloseRead: CurrentAppRead = .failed(.cancelled),
        onCloseLaunch: LauncherDispatch = .uncertain
    ) {
        self.readResults = reads
        self.launchResults = launches
        self.holdRead = holdRead
        self.holdLaunch = holdLaunch
        self.onCloseRead = onCloseRead
        self.onCloseLaunch = onCloseLaunch
    }

    func identity() -> Target { alpha }
    func requestPIN(clientID: UUID, name: String, boundTo: Target) {}
    func pair(pin: PIN, boundTo: Target) -> PairingToken { token }
    func validate(token: PairingToken, boundTo: Target) -> Validation { .accepted }
    func close() async {
        closeCount += 1
        closing = true
        while holdClose { try? await Task.sleep(for: .milliseconds(5)) }
        closed = true
    }
    func release() { holdRead = false; holdLaunch = false }

    func openLauncher(_ launcher: FixedLauncher, boundTo target: Target, window: LaunchWindow) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        fixedLaunches.append(launcher)
        while holdResult { try? await Task.sleep(for: .milliseconds(5)) }
        return .acceptedByTV
    }

    func readCurrentApp(boundTo target: Target, firmware: String) async -> CurrentAppRead {
        reads.append((target, firmware))
        if holdRead {
            holding = true
            let end = ContinuousClock.now + .seconds(15)
            while holdRead, !closed, ContinuousClock.now < end {
                try? await Task.sleep(for: .milliseconds(5))
            }
            holding = false
            waitingForReadRelease = holdResult
            while holdResult { try? await Task.sleep(for: .milliseconds(5)) }
            waitingForReadRelease = false
            if closed { return onCloseRead }
        }
        return readResults.isEmpty ? .reading(.app(startingApp)) : readResults.removeFirst()
    }

    func launchNativeApp(
        _ app: NativeApp,
        boundTo target: Target,
        firmware: String,
        window: LaunchWindow
    ) async -> LauncherDispatch {
        guard window.claim() else { return .notSent(.unavailable) }
        launches.append((app, target, firmware))
        if holdLaunch {
            holding = true
            let end = ContinuousClock.now + .seconds(15)
            while holdLaunch, !closed, ContinuousClock.now < end { await Task.yield() }
            holding = false
            if closed { return onCloseLaunch }
        }
        return launchResults.isEmpty ? .acceptedByTV : launchResults.removeFirst()
    }
}

private func connectedNative(
    _ peer: NativePeer,
    store: Memory = Memory(),
    launcher: FixedLauncher? = fixed,
    nativeApps: VerifiedNativeAppRegistry? = registry,
    stopGrace: Duration = .seconds(1)
) async throws -> PairingCoordinator {
    let coordinator = PairingCoordinator(store: store, launcher: launcher, nativeApps: nativeApps, stopGrace: stopGrace)
    try await coordinator.pair(selected: alpha, confirmed: true, peer: peer) { try PIN("0000") }
    #expect(await coordinator.isConnected)
    return coordinator
}

@Suite(.timeLimit(.minutes(2)))
struct NativeAppRegistryTests {
    @Test func closedEnumMatchesSpecOrderAndExcludesJellyfin() {
        #expect(NativeApp.allCases == [.youtube, .disneyPlus, .netflix, .hulu, .spotify, .peacock, .paramountPlus, .starz])
        #expect(NativeApp.allCases.map(\.rawValue) == ["YouTube", "Disney+", "Netflix", "Hulu", "Spotify", "Peacock",
                                                      "Paramount+", "Starz"])
        #expect(NativeApp(rawValue: "Jellyfin") == nil)
    }

    @Test func identifierAndRegistryValidationFailClosed() throws {
        for badID in ["", "bad id", "https://example.invalid", "a/b", String(repeating: "a", count: 65)] {
            #expect(throws: PairingFailure.unavailable) { try VizioAppIdentifier(appID: badID, namespace: 2) }
        }
        for badSpace in [-1, 100, 999] {
            #expect(throws: PairingFailure.unavailable) { try VizioAppIdentifier(appID: "ok", namespace: badSpace) }
        }
        // Invalid or empty runtime, stale mapping firmware, duplicate readback, collisions with runtime/fixed/other services.
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: "bad fw", runtime: [runtimeApp], mappings: [:])
        }
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: firmware, runtime: [], mappings: [:])
        }
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: firmware, runtime: [runtimeApp, runtimeApp], mappings: [:])
        }
        let stale = try VerifiedNativeAppMapping(firmware: otherFirmware, launch: ytLaunch, readback: [ytReadback])
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: firmware, runtime: [runtimeApp], mappings: [.youtube: stale])
        }
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppMapping(firmware: firmware, launch: ytLaunch, readback: [])
        }
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppMapping(firmware: firmware, launch: ytLaunch, readback: [ytReadback, ytReadback])
        }
        let runtimeCollision = try VerifiedNativeAppMapping(firmware: firmware, launch: runtimeApp, readback: [ytReadback])
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: firmware, runtime: [runtimeApp], mappings: [.youtube: runtimeCollision])
        }
        let fixedCollision = try VerifiedNativeAppMapping(
            firmware: firmware,
            launch: try VizioAppIdentifier(appID: FixedLauncher.appID, namespace: FixedLauncher.namespace),
            readback: [ytReadback]
        )
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: firmware, runtime: [runtimeApp], mappings: [.youtube: fixedCollision])
        }
        let crossCollision = try VerifiedNativeAppMapping(firmware: firmware, launch: disneyLaunch, readback: [ytReadback])
        #expect(throws: PairingFailure.unavailable) {
            try VerifiedNativeAppRegistry(target: alpha,
                firmware: firmware,
                runtime: [runtimeApp],
                mappings: [
                    .youtube: try VerifiedNativeAppMapping(firmware: firmware, launch: ytLaunch, readback: [ytReadback]),
                    .disneyPlus: crossCollision
                ]
            )
        }
        // Empty and partial registries are valid; omitted apps remain unmapped.
        let empty = try VerifiedNativeAppRegistry(target: alpha, firmware: firmware, runtime: [runtimeApp], mappings: [:])
        #expect(empty.launchBody(for: .youtube) == nil)
        #expect(registry.launchBody(for: .hulu) == nil)
        #expect(registry.launchBody(for: .spotify) == nil)
        #expect(registry.launchBody(for: .peacock) == nil)
        // PrivateValue redaction
        for value: any PrivateValue in [runtimeApp, registry, CurrentAppReading.app(ytReadback)] {
            #expect(String(reflecting: value) == "[private]")
            #expect(Mirror(reflecting: value).children.isEmpty)
        }
    }

    @Test func launchBodyUsesEmptyMessageOnlyAndRejectsUnregisteredCanonicalShapes() throws {
        let body = try #require(registry.launchBody(for: .youtube))
        #expect(String(decoding: body, as: UTF8.self) == canonicalYouTube)
        #expect(registry.acceptsLaunchBody(body))
        for rejected in [
            canonicalUnregistered,
            canonicalYouTube.replacingOccurrences(of: #""MESSAGE":"""#, with: #""MESSAGE":"https://example.invalid/""#),
            canonicalYouTube.replacingOccurrences(of: #""MESSAGE":"""#, with: #""MESSAGE":null"#),
            canonicalYouTube.replacingOccurrences(of: #""NAME_SPACE":2"#, with: #""NAME_SPACE":2,"EXTRA":1"#),
            canonicalYouTube.replacingOccurrences(of: ",", with: ", "),
            String(decoding: try fixed.body(), as: UTF8.self)
        ] {
            #expect(!registry.acceptsLaunchBody(Data(rejected.utf8)))
        }
    }

    @Test func currentAppDecodingKeepsOnlyOneValidFixedAddress() throws {
        let withAddress = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-start","NAME_SPACE":2,"MESSAGE":"https://example.invalid/tv/index.html"}}}"#
        #expect(NativeAppLaunch.decodeCurrentApp(Data(withAddress.utf8)) ==
            .app(try VizioAppIdentifier(appID: "synthetic-start", namespace: 2, message: "https://example.invalid/tv/index.html")))
        for rejected in [
            "javascript:alert(1)", "ftp://example.invalid/", "https://", "https://user:pw@example.invalid/",
            "https://example.invalid/<x>", "https://example.invalid/ space", "https://example.invalid/\\u0022",
            "https://example.invalid/" + String(repeating: "a", count: 512)
        ] {
            let body = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-start","NAME_SPACE":2,"MESSAGE":"\#(rejected)"}}}"#
            #expect(NativeAppLaunch.decodeCurrentApp(Data(body.utf8)) == .unknown)
            #expect((try? VizioAppIdentifier(appID: "synthetic-start", namespace: 2, message: rejected)) == nil)
        }
    }

    @Test func recordedAddressLaunchesAndReadsBackOnlyExactly() throws {
        let launcherRuntime = try VizioAppIdentifier(appID: "17", namespace: 4)
        let address = "https://example.invalid/app/index.html"
        let web = try VizioAppIdentifier(appID: "synthetic-web", namespace: 4, message: address)
        let registry = try VerifiedNativeAppRegistry(
            target: alpha, firmware: "synthetic-fw", runtime: [launcherRuntime],
            mappings: [.disneyPlus: try VerifiedNativeAppMapping(firmware: "synthetic-fw", launch: web, readback: [web])])
        let body = try #require(registry.launchBody(for: .disneyPlus))
        #expect(String(decoding: body, as: UTF8.self) ==
            #"{"VALUE":{"APP_ID":"synthetic-web","MESSAGE":"https:\/\/example.invalid\/app\/index.html","NAME_SPACE":4}}"#
                .replacingOccurrences(of: "\\/", with: "/"))
        #expect(registry.acceptsLaunchBody(body))
        // The exact address is the app. Another address in the same slot is unknown.
        #expect(registry.canonical(.app(web)) == .app(web))
        let other = try VizioAppIdentifier(appID: "synthetic-web", namespace: 4, message: "https://example.invalid/other")
        #expect(registry.canonical(.app(other)) == .app(VizioAppIdentifier.otherAddress))
        #expect(registry.canonical(.app(try VizioAppIdentifier(appID: "synthetic-web", namespace: 4))) ==
            .app(VizioAppIdentifier.otherAddress))
        #expect(VizioAppIdentifier.otherAddress.slot != web.slot)
        let reserved = VizioAppIdentifier.otherAddress
        #expect(throws: PairingFailure.self) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: "synthetic-fw", runtime: [launcherRuntime],
                mappings: [.hulu: try VerifiedNativeAppMapping(firmware: "synthetic-fw", launch: reserved, readback: [reserved])])
        }
        // The launcher runtime is the runtime whatever page it shows.
        let page = try VizioAppIdentifier(appID: "17", namespace: 4, message: "https://launcher.example.test:8754/")
        #expect(registry.canonical(.app(page)) == .app(launcherRuntime))
        // An unrelated app with an address reads as the reserved other app: two such apps in one
        // slot must never look alike. Without an address it is reported as itself.
        let unrelated = try VizioAppIdentifier(appID: "synthetic-other", namespace: 4, message: address)
        #expect(registry.canonical(.app(unrelated)) == .app(VizioAppIdentifier.otherAddress))
        let plainOther = try VizioAppIdentifier(appID: "synthetic-other", namespace: 4)
        #expect(registry.canonical(.app(plainOther)) == .app(plainOther))
        // A slot shared with the runtime or another app can never be registered.
        let clash = try VizioAppIdentifier(appID: "17", namespace: 4, message: address)
        #expect(throws: PairingFailure.self) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: "synthetic-fw", runtime: [launcherRuntime],
                mappings: [.peacock: try VerifiedNativeAppMapping(firmware: "synthetic-fw", launch: clash, readback: [clash])])
        }
        let twin = try VizioAppIdentifier(appID: "synthetic-web", namespace: 4, message: "https://example.invalid/twin")
        #expect(throws: PairingFailure.self) {
            try VerifiedNativeAppRegistry(target: alpha, firmware: "synthetic-fw", runtime: [launcherRuntime], mappings: [
                .disneyPlus: try VerifiedNativeAppMapping(firmware: "synthetic-fw", launch: web, readback: [web]),
                .peacock: try VerifiedNativeAppMapping(firmware: "synthetic-fw", launch: twin, readback: [twin])])
        }
    }

    @Test func currentAppDecodingDropsInvalidMessagesAndMalformedPayloads() {
        #expect(NativeAppLaunch.decodeCurrentApp(Data(currentStartReply.utf8)) == .app(startingApp))
        #expect(NativeAppLaunch.decodeCurrentApp(Data(currentYouTubeReply.utf8)) == .app(ytReadback))
        let noMessage = #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-start","NAME_SPACE":2}}}"#
        #expect(NativeAppLaunch.decodeCurrentApp(Data(noMessage.utf8)) == .app(startingApp))
        for empty in [
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":null}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{}}}"#
        ] {
            #expect(NativeAppLaunch.decodeCurrentApp(Data(empty.utf8)) == .none)
        }
        for unknown in [
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-start","NAME_SPACE":2,"MESSAGE":"not an address"}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-start","NAME_SPACE":2,"MESSAGE":123}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-start","NAME_SPACE":true,"MESSAGE":""}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"synthetic-start","NAME_SPACE":100,"MESSAGE":""}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"bad id","NAME_SPACE":2,"MESSAGE":""}}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"}}"#,
            #"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":"unexpected"}}"#
        ] {
            #expect(NativeAppLaunch.decodeCurrentApp(Data(unknown.utf8)) == .unknown)
        }
    }
}

@Suite(.timeLimit(.minutes(2)))
struct NativeAppTransportTests {
    @Test func defaultEndpointRefusesNativeCurrentAppAndArbitraryCanonicalPUT() throws {
        let defaultEndpoint = try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256)
        // Fixed launcher stays accepted on default endpoint.
        let fixedRequest = try defaultEndpoint.build(.init(path: FixedLauncher.path, body: try fixed.body(), token: token))
        #expect(fixedRequest.httpMethod == "PUT")
        // Default endpoint refuses /app/current GET and refuses native PUT even with canonical shape.
        for input in [
            VizioRequest(path: NativeAppLaunch.currentAppPath, body: nil, token: token),
            VizioRequest(path: FixedLauncher.path, body: Data(canonicalYouTube.utf8), token: token),
            VizioRequest(path: FixedLauncher.path, body: Data(canonicalUnregistered.utf8), token: token)
        ] {
            #expect(throws: PairingFailure.unavailable) { try defaultEndpoint.build(input) }
        }
    }

    @Test func configuredEndpointAllowsOnlyVerifiedNativePUTAndAuthenticatedCurrentAppGET() throws {
        let endpoint = try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256, nativeApps: registry)
        let get = try endpoint.build(.init(path: NativeAppLaunch.currentAppPath, body: nil, token: token))
        #expect(get.httpMethod == "GET")
        #expect(get.url?.path == "/app/current")
        #expect(get.value(forHTTPHeaderField: "AUTH") == "synthetic-token")
        #expect(get.value(forHTTPHeaderField: "Content-Type") == nil)

        let put = try endpoint.build(.init(path: FixedLauncher.path, body: Data(canonicalYouTube.utf8), token: token))
        #expect(put.httpMethod == "PUT")
        #expect(put.url?.path == "/app/launch")
        #expect(put.httpBody == Data(canonicalYouTube.utf8))
        #expect(put.value(forHTTPHeaderField: "AUTH") == "synthetic-token")
        #expect(put.value(forHTTPHeaderField: "Content-Type") == "application/json")

        // Fixed launcher remains accepted too.
        _ = try endpoint.build(.init(path: FixedLauncher.path, body: try fixed.body(), token: token))

        for bad in [
            VizioRequest(path: NativeAppLaunch.currentAppPath, body: nil, token: nil),
            VizioRequest(path: NativeAppLaunch.currentAppPath, body: Data("{}".utf8), token: token),
            VizioRequest(path: FixedLauncher.path, body: Data(canonicalYouTube.utf8), token: nil),
            VizioRequest(path: FixedLauncher.path, body: Data(canonicalUnregistered.utf8), token: token)
        ] {
            #expect(throws: PairingFailure.unavailable) { try endpoint.build(bad) }
        }
    }

    @Test func pinnedTransportKeepsNativePUTOffExchangeAndCurrentAppOffDispatch() async throws {
        let transport = PinnedTransport(try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256, nativeApps: registry))
        let put = VizioRequest(path: FixedLauncher.path, body: Data(canonicalYouTube.utf8), token: token)
        let get = VizioRequest(path: NativeAppLaunch.currentAppPath, body: nil, token: token)
        await #expect(throws: PairingFailure.unavailable) { try await transport.exchange(put) }
        await #expect(throws: PairingFailure.unavailable) {
            try await transport.dispatch(get, window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        await #expect(throws: PairingFailure.unavailable) {
            try await transport.dispatch(.init(path: FixedLauncher.path, body: Data(canonicalUnregistered.utf8), token: token),
                                         window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        await transport.close()
        await #expect(throws: PairingFailure.cancelled) { try await transport.exchange(get) }
        await #expect(throws: PairingFailure.cancelled) {
            try await transport.dispatch(put, window: LaunchWindow(deadline: .now + .seconds(10)))
        }
    }
}

@Suite(.timeLimit(.minutes(2)))
struct NativeAppChannelTests {
    @Test func pinChangeWinsOverCancellationOnReadAndDefiniteNonDispatch() async throws {
        let (reader, readPad) = try await authorizedNative(
            exchange: [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW), .rotatedAndCancelled])
        #expect(await reader.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.reconfirmDevice))
        // Even restoring the original pin cannot revive a spent channel.
        await readPad.restorePin()
        #expect(await reader.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.unconfirmed))
        let (writer, writePad) = try await authorizedNative(dispatch: [.rotatedAndCancelled])
        #expect(await writer.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
            window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.reconfirmDevice))
        await writePad.restorePin()
        #expect(await writer.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.unconfirmed))
    }

    @Test func anotherTVWithSamePinAndFirmwareCannotUseThisRegistry() async throws {
        let other = try VerifiedNativeAppRegistry(target: beta, firmware: firmware,
            runtime: registry.runtime, mappings: registry.mappings)
        let (channel, pad) = try await authorizedNative(nativeApps: other)
        #expect(await channel.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.unavailable))
        #expect(await channel.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
            window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await pad.exchanged.count == 2)
        #expect(await pad.dispatched.isEmpty)
    }

    @Test func defaultChannelRefusesNativeReadAndWriteWhileFixedLauncherWorks() async throws {
        let (channel, pad) = try await authorizedNative(dispatch: [.reply(success)], nativeApps: nil)
        #expect(await channel.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.unavailable))
        #expect(await channel.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await channel.openLauncher(fixed, boundTo: alpha,
                                           window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        #expect(await pad.exchanged.map(\.path) == ["/state/device/deviceinfo", "/state/device/deviceinfo"])
        #expect(await pad.dispatched.count == 1)
    }

    @Test func requiresExactVerifiedFirmwareAcrossIdentityAndValidate() async throws {
        let numeric = deviceInfoWithFW.replacingOccurrences(of: #""synthetic-fw-1""#, with: "123")
        let badCases: [[NativeStep]] = [
            [.reply(numeric), .reply(numeric)],
            [.reply(deviceInfoWithoutFW), .reply(deviceInfoWithoutFW)],
            [.reply(deviceInfoWithFW), .reply(deviceInfoOtherFW)],
            [.reply(deviceInfoWithoutFW), .reply(deviceInfoWithFW)],
            [.reply(deviceInfoWithFW.replacingOccurrences(of: #""VERSION":"synthetic-fw-1""#,
                                                          with: #""VERSION":"bad fw""#)),
             .reply(deviceInfoWithFW.replacingOccurrences(of: #""VERSION":"synthetic-fw-1""#,
                                                          with: #""VERSION":"bad fw""#))]
        ]
        for replies in badCases {
            let (channel, pad) = try await authorizedNative(exchange: replies, dispatch: [.reply(success)])
            #expect(await channel.verifiedFirmware == nil)
            #expect(await channel.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.unavailable))
            #expect(await channel.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
                                                  window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
            // Fixed launcher does not require native firmware mapping.
            #expect(await channel.openLauncher(fixed, boundTo: alpha,
                                               window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
            #expect(await pad.dispatched.count == 1)
        }
    }

    @Test func baselineReadNativeWriteAndReadbackKeepAuthorizedSession() async throws {
        let (channel, pad) = try await authorizedNative(
            exchange: [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW),
                       .reply(currentStartReply), .reply(currentYouTubeReply)],
            dispatch: [.reply(success)]
        )
        #expect(await channel.readCurrentApp(boundTo: alpha, firmware: firmware) == .reading(.app(startingApp)))
        #expect(await channel.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        #expect(await channel.readCurrentApp(boundTo: alpha, firmware: firmware) == .reading(.app(ytReadback)))
        #expect(await pad.exchanged.map(\.path) == [
            "/state/device/deviceinfo", "/state/device/deviceinfo", "/app/current", "/app/current"
        ])
        let sent = await pad.dispatched
        try #require(sent.count == 1)
        #expect(sent[0].path == "/app/launch")
        #expect(sent[0].body.map { String(decoding: $0, as: UTF8.self) } == canonicalYouTube)
        #expect(sent[0].token?.bytes == token.bytes)
    }

    @Test func refusesWrongTargetWrongFirmwareUnmappedAppAndNonLaunchTransport() async throws {
        let (channel, pad) = try await authorizedNative(
            exchange: [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW)],
            dispatch: [.reply(success)]
        )
        #expect(await channel.readCurrentApp(boundTo: alpha, firmware: otherFirmware) == .failed(.unavailable))
        #expect(await channel.launchNativeApp(.youtube, boundTo: alpha, firmware: otherFirmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await channel.launchNativeApp(.hulu, boundTo: alpha, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await channel.launchNativeApp(.youtube, boundTo: beta, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.reconfirmDevice))
        // Target mismatch spent the session.
        #expect(await channel.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.unconfirmed))
        #expect(await pad.dispatched.isEmpty)

        let plain = VizioChannel(transport: PlainFirmwareTransport(), nativeApps: registry)
        let target = try await plain.identity()
        #expect(try await plain.validate(token: token, boundTo: target) == .accepted)
        #expect(await plain.launchNativeApp(.youtube, boundTo: target, firmware: firmware,
                                            window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
    }

    @Test func rejectionRotationAndUncertainRepliesSpendTheChannel() async throws {
        // Rejection and rotation on GET /app/current
        let (deniedGet, _) = try await authorizedNative(
            exchange: [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW), .reply(denied)]
        )
        #expect(await deniedGet.readCurrentApp(boundTo: alpha, firmware: firmware) == .pairingRejected)
        #expect(await deniedGet.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.unconfirmed))

        let (rotatedGet, _) = try await authorizedNative(
            exchange: [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW), .fail(PairingFailure.reconfirmDevice)]
        )
        #expect(await rotatedGet.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.reconfirmDevice))
        #expect(await rotatedGet.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.unconfirmed))

        // Rejection, rotation, and uncertain replies on PUT /app/launch
        let cases: [(NativeStep, LauncherDispatch)] = [
            (.fail(URLError(.timedOut)), .uncertain),
            (.fail(DispatchUncertain()), .uncertain),
            (.reply(failed), .uncertain),
            (.reply("{}"), .uncertain),
            (.reply(denied), .pairingRejected),
            (.fail(PairingFailure.reconfirmDevice), .notSent(.reconfirmDevice))
        ]
        for (step, expected) in cases {
            let (channel, pad) = try await authorizedNative(dispatch: [step, .reply(success)])
            #expect(await channel.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
                                                  window: LaunchWindow(deadline: .now + .seconds(10))) == expected)
            #expect(await channel.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
                                                  window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
            #expect(await pad.dispatched.count == 1)
        }
    }

    @Test func overlappingNativeCallsAreRefusedAndCloseFailsClosed() async throws {
        let (channel, pad) = try await authorizedNative(
            exchange: [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW), .hold(currentStartReply)],
            dispatch: [.reply(success)]
        )
        let firstRead = Task { await channel.readCurrentApp(boundTo: alpha, firmware: firmware) }
        try await eventually { await pad.holding }
        #expect(await channel.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.busy))
        #expect(await channel.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.busy))
        #expect(await channel.openLauncher(fixed, boundTo: alpha,
                                           window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.busy))
        await pad.release()
        #expect(await firstRead.value == .reading(.app(startingApp)))

        let (busyPut, putPad) = try await authorizedNative(dispatch: [.hold(success)])
        let put = Task {
            await busyPut.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
                                          window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        try await eventually { await putPad.holding }
        await busyPut.close()
        #expect(await put.value == .uncertain)
        #expect(await busyPut.launchNativeApp(.youtube, boundTo: alpha, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.cancelled))
        #expect(await busyPut.readCurrentApp(boundTo: alpha, firmware: firmware) == .failed(.cancelled))
    }
}

@Suite(.timeLimit(.minutes(2)))
struct NativeAppCoordinatorTests {
    @Test(arguments: [true, false]) func stalledNativeWorkDoesNotBlockForget(stallClose: Bool) async throws {
        let store = Memory()
        let peer = NativePeer(holdRead: true)
        await peer.delayShutdown()
        if !stallClose { await peer.finishClose() }
        let coordinator = try await connectedNative(peer, store: store)
        let read = Task { await coordinator.readCurrentApp(on: alpha, firmware: firmware) }
        try await eventually { await peer.holding }
        // Bound the fixture itself so a regression cannot hang the suite.
        let fallback = Task {
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            await peer.finishClose()
            await peer.finishRead()
        }
        defer { fallback.cancel() }
        let start = ContinuousClock.now
        try await coordinator.forget(selected: alpha)
        #expect(ContinuousClock.now - start < .seconds(3))
        #expect(try store.read(alpha.account) == nil)
        #expect(await !coordinator.isConnected)
        // The stalled read still holds the fence that a successor waits for.
        #expect(await !coordinator.isSettled)
        await #expect(throws: PairingFailure.busy) {
            try await coordinator.resume(selected: alpha, peer: NativePeer())
        }
        await peer.finishClose()
        await peer.finishRead()
        #expect(await read.value == .failed(.cancelled))
        #expect(try store.read(alpha.account) == nil)
        #expect(await coordinator.isSettled)
    }

    @Test func combinedCoordinatorLeavesFixedLauncherGraceToOperator() async throws {
        let peer = NativePeer()
        await peer.delayShutdown()
        await peer.finishClose()
        let coordinator = try await connectedNative(peer)
        let launch = Task { await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) }
        try await eventually { await !peer.fixedLaunches.isEmpty }
        let start = ContinuousClock.now
        await coordinator.stop()
        await peer.finishRead()
        #expect(ContinuousClock.now - start < .milliseconds(800))
        #expect(await launch.value == .uncertain)
    }

    @Test(.timeLimit(.minutes(1))) func stopJoinsCloseAndDrainsTheInterruptedRead() async throws {
        let store = Memory()
        let peer = NativePeer(holdRead: true)
        await peer.delayShutdown()
        let coordinator = try await connectedNative(peer, store: store, stopGrace: .seconds(30))
        let read = Task { await coordinator.readCurrentApp(on: alpha, firmware: firmware) }
        do {
            try await eventually { await peer.holding }
        } catch {
            await peer.finishClose()
            await peer.finishRead()
            await coordinator.stop()
            throw error
        }
        let first = Task {
            await coordinator.stop()
            guard case .credential? = try store.read(alpha.account) else { return false }
            return true
        }
        let second = Task {
            await coordinator.stop()
            return await peer.closed
        }
        do {
            try await eventually { await coordinator.waitingForStopCount == 2 }
            await peer.finishClose()
            try await eventually { await peer.waitingForReadRelease }
            #expect(await peer.closed)
            #expect(await coordinator.waitingForStopCount == 2)
        } catch {
            await peer.finishClose()
            await peer.finishRead()
            _ = await first.result
            _ = await second.value
            throw error
        }
        await peer.finishRead()
        #expect(await read.value == .failed(.cancelled))
        #expect(try await first.value)
        #expect(await second.value)
        #expect(await peer.closeCount == 1)
        try await coordinator.resume(selected: alpha, peer: NativePeer())
        await coordinator.stop()
    }

    @Test func rejectDifferentMappingsEvenOnSameTVAndFirmware() async throws {
        let changed = try VerifiedNativeAppMapping(firmware: firmware, launch: startingApp, readback: [ytReadback])
        let other = try VerifiedNativeAppRegistry(target: alpha, firmware: firmware,
            runtime: registry.runtime, mappings: [.youtube: changed])
        let peer = NativePeer()
        let coordinator = try await connectedNative(peer, nativeApps: other)
        #expect(await coordinator.readCurrentApp(on: alpha, firmware: firmware) == .failed(.unavailable))
        #expect(await coordinator.launchNativeApp(.youtube, on: alpha, firmware: firmware,
            window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await peer.reads.isEmpty)
        #expect(await peer.launches.isEmpty)
        await coordinator.stop()
        let endpoint = try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256, nativeApps: other)
        let pinned = PinnedTransport(endpoint)
        let mismatch = VizioChannel(transport: pinned, nativeApps: registry)
        #expect(mismatch.nativeApps == nil)
        await mismatch.close()
        let pin = Data(repeating: 8, count: 32)
        let wrong = try PairingEndpoint(address: address, port: 7345, pin: pin)
        #expect(throws: PairingFailure.reconfirmDevice) { try wrong.withNativeApps(other) }
        #expect(throws: PairingFailure.reconfirmDevice) {
            try PairingEndpoint(address: address, port: 7345, pin: pin, nativeApps: other)
        }
    }

    @Test func cancellingReadCannotHideCertificateRotation() async throws {
        let peer = NativePeer(reads: [.failed(.reconfirmDevice)], holdRead: true)
        let coordinator = try await connectedNative(peer)
        let read = Task { await coordinator.readCurrentApp(on: alpha, firmware: firmware) }
        try await eventually { await peer.holding }
        read.cancel()
        await peer.release()
        #expect(await read.value == .failed(.reconfirmDevice))
        #expect(await !coordinator.isConnected)
        #expect(await peer.closed)
    }

    @Test func defaultCoordinatorRefusesNativeOperationsWhileFixedLauncherWorks() async throws {
        let peer = NativePeer()
        let coordinator = try await connectedNative(peer, launcher: fixed, nativeApps: nil)
        #expect(await coordinator.readCurrentApp(on: alpha, firmware: firmware) == .failed(.unavailable))
        #expect(await coordinator.launchNativeApp(.youtube, on: alpha, firmware: firmware,
                                                  window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await coordinator.openLauncher(on: alpha, window: LaunchWindow(deadline: .now + .seconds(10))) == .acceptedByTV)
        #expect(await peer.reads.isEmpty)
        #expect(await peer.launches.isEmpty)
        #expect(await peer.fixedLaunches == [fixed])
    }

    @Test func oneUseLaunchWindowAndMappedSelectionGuardNativeDispatch() async throws {
        let store = Memory()
        let peer = NativePeer()
        let coordinator = try await connectedNative(peer, store: store)
        let expired = LaunchWindow(deadline: .now)
        let cancelled = LaunchWindow(deadline: .now + .seconds(10))
        #expect(cancelled.cancelBeforeSend())
        for window in [expired, cancelled] {
            #expect(await coordinator.launchNativeApp(.youtube, on: alpha, firmware: firmware, window: window) == .notSent(.unavailable))
            #expect(window.cancelBeforeSend())
        }
        // Unmapped app, wrong firmware, wrong target send nothing.
        #expect(await coordinator.launchNativeApp(.peacock, on: alpha, firmware: firmware,
                                                  window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await coordinator.launchNativeApp(.youtube, on: alpha, firmware: otherFirmware,
                                                  window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unavailable))
        #expect(await coordinator.launchNativeApp(.youtube, on: beta, firmware: firmware,
                                                  window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.reconfirmDevice))
        #expect(await peer.launches.isEmpty)
        // One-use window succeeds once and refuses replay.
        let once = LaunchWindow(deadline: .now + .seconds(10))
        #expect(await coordinator.launchNativeApp(.youtube, on: alpha, firmware: firmware, window: once) == .acceptedByTV)
        #expect(!once.cancelBeforeSend())
        #expect(await coordinator.launchNativeApp(.youtube, on: alpha, firmware: firmware, window: once) == .notSent(.unavailable))
        #expect(await peer.launches.count == 1)
    }

    @Test func overlapStopForgetRotationAndRejectionFailClosed() async throws {
        // Overlap refused without queuing, Stop during PUT returns uncertain and ends session.
        let holdPeer = NativePeer(holdLaunch: true)
        let holdCoord = try await connectedNative(holdPeer)
        let first = Task {
            await holdCoord.launchNativeApp(.youtube, on: alpha, firmware: firmware,
                                            window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        try await eventually { await holdPeer.holding }
        #expect(await holdCoord.readCurrentApp(on: alpha, firmware: firmware) == .failed(.busy))
        #expect(await holdCoord.launchNativeApp(.disneyPlus, on: alpha, firmware: firmware,
                                                window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.busy))
        await holdCoord.stop()
        #expect(await first.value == .uncertain)
        #expect(await !holdCoord.isConnected)
        #expect(await holdCoord.readCurrentApp(on: alpha, firmware: firmware) == .failed(.unconfirmed))

        // Explicit rejection on GET blocks saved pairing until Forget.
        let store = Memory()
        let deniedPeer = NativePeer(reads: [.pairingRejected])
        let deniedCoord = try await connectedNative(deniedPeer, store: store)
        #expect(await deniedCoord.readCurrentApp(on: alpha, firmware: firmware) == .pairingRejected)
        #expect(await !deniedCoord.isConnected)
        guard case .blocked? = try store.read(alpha.account) else {
            Issue.record("GET rejection did not block saved pairing"); return
        }
        await #expect(throws: PairingFailure.forgetRequired) {
            try await deniedCoord.resume(selected: alpha, peer: NativePeer())
        }

        // Rotation on GET ends session.
        let rotPeer = NativePeer(reads: [.failed(.reconfirmDevice)])
        let rotCoord = try await connectedNative(rotPeer)
        #expect(await rotCoord.readCurrentApp(on: alpha, firmware: firmware) == .failed(.reconfirmDevice))
        #expect(await !rotCoord.isConnected)

        // Forget during PUT deletes record and never resurrects it.
        let forgetStore = Memory()
        let forgetPeer = NativePeer(holdLaunch: true, onCloseLaunch: .acceptedByTV)
        let forgetCoord = try await connectedNative(forgetPeer, store: forgetStore)
        let work = Task {
            await forgetCoord.launchNativeApp(.youtube, on: alpha, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        try await eventually { await forgetPeer.holding }
        try await forgetCoord.forget(selected: alpha)
        #expect(await work.value == .uncertain)
        #expect(try forgetStore.read(alpha.account) == nil)
        #expect(await !forgetCoord.isConnected)
    }

    @Test func completeDenialAtStopOnNativePUTBlocksSavedPairing() async throws {
        let store = Memory()
        try store.insert(Record(account: alpha.account, model: alpha.model,
                                leafSHA256: alpha.leafSHA256, clientID: UUID(), token: token.bytes))
        let coordinator = PairingCoordinator(store: store, launcher: fixed, nativeApps: registry)
        let pad = NativePad(
            exchange: [.reply(deviceInfoWithFW), .reply(deviceInfoWithFW)],
            dispatch: [.completedAtStop(denied, 403, true, denied.utf8.count)]
        )
        try await coordinator.resume(selected: alpha, peer: VizioChannel(transport: pad, nativeApps: registry))
        let work = Task {
            await coordinator.launchNativeApp(.youtube, on: alpha, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        try await eventually { await pad.holding }
        await coordinator.stop()
        #expect(await work.value == .pairingRejected)
        guard case .blocked? = try store.read(alpha.account) else {
            Issue.record("Stop masked complete native PUT pairing denial"); return
        }
    }

    @Test func storageFailureBeforeAndAfterNativeDispatchFailsClosed() async throws {
        let store = Memory()
        let peer = NativePeer(holdLaunch: true)
        let coordinator = try await connectedNative(peer, store: store)
        let work = Task {
            await coordinator.launchNativeApp(.youtube, on: alpha, firmware: firmware,
                                              window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        try await eventually { await peer.holding }
        store.fail("replace")
        await peer.release()
        #expect(await work.value == .uncertain)
        #expect(await !coordinator.isConnected)
        guard case .blocked? = try store.read(alpha.account) else {
            Issue.record("missing reservation after failed restore"); return
        }

        let preStore = Memory()
        let prePeer = NativePeer()
        let preCoord = try await connectedNative(prePeer, store: preStore)
        preStore.fail("replace")
        #expect(await preCoord.readCurrentApp(on: alpha, firmware: firmware) == .failed(.storageUnavailable))
        #expect(await prePeer.reads.isEmpty)
        #expect(await !preCoord.isConnected)
    }
}

@Suite(.timeLimit(.minutes(2)))
struct RecordedHomeTests {
    private let home = try! VizioAppIdentifier(appID: "synthetic-home", namespace: 2,
                                               message: "https://placeholder.shimizu-technology.com/home")

    private func withHome(_ id: VizioAppIdentifier) throws -> VerifiedNativeAppRegistry {
        try VerifiedNativeAppRegistry(target: alpha, firmware: firmware, runtime: registry.runtime,
                                      mappings: registry.mappings, recordedHome: id)
    }

    @Test func homeCannotClaimReservedOrMappedSlotsEvenWithAnotherMessage() throws {
        let launcher = try VizioAppIdentifier(appID: FixedLauncher.appID, namespace: FixedLauncher.namespace)
        for occupied in [runtimeApp, launcher, .otherAddress, ytLaunch, ytReadback] {
            let collision = try VizioAppIdentifier(appID: occupied.appID, namespace: occupied.namespace,
                                                  message: home.message)
            #expect(throws: PairingFailure.unavailable) { try withHome(collision) }
        }
    }

    @Test func onlyConfiguredEndpointAcceptsTheExactRecordedBody() throws {
        func endpoint(_ apps: VerifiedNativeAppRegistry) throws -> PairingEndpoint {
            try PairingEndpoint(address: address, port: 7345, pin: alpha.leafSHA256, nativeApps: apps)
        }
        let configured = try endpoint(withHome(home))
        let body = try NativeAppLaunch.body(for: home)
        let request = VizioRequest(path: FixedLauncher.path, body: body, token: token)
        #expect(try configured.build(request).httpBody == body)
        let other = try VizioAppIdentifier(appID: home.appID, namespace: home.namespace)
        for invalid in [try NativeAppLaunch.body(for: other), try NativeAppLaunch.body(for: startingApp),
                        body + Data(" ".utf8)] {
            #expect(throws: PairingFailure.unavailable) {
                try configured.build(.init(path: FixedLauncher.path, body: invalid, token: token))
            }
        }
        #expect(registry.homeBody == nil)
        #expect(throws: PairingFailure.unavailable) { try endpoint(registry).build(request) }
    }

    @Test func authorizedHomeSendsOneAuthenticatedLaunch() async throws {
        let (channel, pad) = try await authorizedNative(dispatch: [.reply(success)], nativeApps: withHome(home))
        let window = LaunchWindow(deadline: .now + .seconds(10))
        #expect(await channel.openRecordedHome(boundTo: alpha, window: window) == .acceptedByTV)
        #expect(await channel.openRecordedHome(boundTo: alpha, window: window) == .notSent(.unavailable))
        let sent = await pad.dispatched
        try #require(sent.count == 1)
        #expect(sent[0].path == FixedLauncher.path)
        #expect(try sent[0].body == NativeAppLaunch.body(for: home))
        #expect(sent[0].token?.bytes == token.bytes)
    }

    @Test func missingHomeOrDifferentFirmwareSendsNothing() async throws {
        for (apps, info) in [(registry, deviceInfoWithFW), (try withHome(home), deviceInfoOtherFW)] {
            let (channel, pad) = try await authorizedNative(exchange: [.reply(info), .reply(info)], nativeApps: apps)
            let window = LaunchWindow(deadline: .now + .seconds(10))
            #expect(await channel.openRecordedHome(boundTo: alpha, window: window) == .notSent(.unconfirmed))
            #expect(await pad.dispatched.isEmpty)
        }
    }

    @Test func deniedHomeSpendsTheSessionEvenWithAFreshWindow() async throws {
        let (channel, pad) = try await authorizedNative(dispatch: [.reply(denied)], nativeApps: withHome(home))
        #expect(await channel.openRecordedHome(boundTo: alpha,
            window: LaunchWindow(deadline: .now + .seconds(10))) == .pairingRejected)
        #expect(await channel.openRecordedHome(boundTo: alpha,
            window: LaunchWindow(deadline: .now + .seconds(10))) == .notSent(.unconfirmed))
        #expect(await pad.dispatched.count == 1)
    }
}
