import os
import CryptoKit
import Foundation
import Network
import Security

struct VizioRequest: Sendable, PrivateValue {
    let path: String
    let body: Data?
    let token: PairingToken?
}

protocol VizioTransport: Sendable {
    var leafSHA256: Data { get }
    func exchange(_ request: VizioRequest) async throws -> Data
    func close() async
}

struct SelectedAddress: Sendable, PrivateValue {
    let address: String
    let port: Int

    init(address: String, port: Int) throws {
        guard let ip = IPv4Address(address), [7345, 9000].contains(port) else {
            throw PairingFailure.reconfirmDevice
        }
        let bytes = Array(ip.rawValue)
        guard bytes.map({ String($0) }).joined(separator: ".") == address,
              bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1])) ||
                (bytes[0] == 192 && bytes[1] == 168) else { throw PairingFailure.reconfirmDevice }
        self.address = address
        self.port = port
    }

    func url(path: String) throws -> URL {
        var components = URLComponents()
        components.scheme = "https"
        components.host = address
        components.port = port
        components.path = path
        guard let url = components.url else { throw PairingFailure.unavailable }
        return url
    }
}

struct PairingEndpoint: Sendable, PrivateValue {
    let selected: SelectedAddress
    let pin: Data
    let nativeApps: VerifiedNativeAppRegistry?
    /// Loopback port of the `InterfaceRelay` that dials the TV, if an interface is configured.
    let relay: UInt16?

    init(address: String, port: Int, pin: Data, nativeApps: VerifiedNativeAppRegistry? = nil,
         relay: UInt16? = nil) throws {
        guard pin.count == 32, nativeApps == nil || nativeApps?.target.leafSHA256 == pin else { throw PairingFailure.reconfirmDevice }
        selected = try SelectedAddress(address: address, port: port)
        self.pin = pin
        self.nativeApps = nativeApps
        self.relay = relay
    }

    func withNativeApps(_ registry: VerifiedNativeAppRegistry) throws -> Self {
        try Self(address: selected.address, port: selected.port, pin: pin, nativeApps: registry, relay: relay)
    }

    func accepts(host: String, port: Int, digest: Data) -> Bool {
        host == selected.address && port == selected.port && digest == pin
    }

    func build(_ input: VizioRequest) throws -> URLRequest {
        switch input.path {
        case "/state/device/deviceinfo":
            guard input.body == nil else { throw PairingFailure.unavailable }
        case NativeAppLaunch.currentAppPath, PanelReader.powerPath, PanelReader.inputPath:
            guard nativeApps != nil, input.body == nil, input.token != nil else {
                throw PairingFailure.unavailable
            }
        case "/pairing/start", "/pairing/pair", "/pairing/cancel":
            guard let body = input.body, (1...8192).contains(body.count), input.token == nil else {
                throw PairingFailure.unavailable
            }
        case FixedLauncher.path:
            guard let body = input.body, input.token != nil,
                  FixedLauncher.accepts(body) || (nativeApps?.acceptsLaunchBody(body) ?? false) else {
                throw PairingFailure.unavailable
            }
        case RemoteKey.path:
            guard nativeApps != nil, let body = input.body, input.token != nil, RemoteKey.accepts(body) else {
                throw PairingFailure.unavailable
            }
        default:
            throw PairingFailure.unavailable
        }
        var request = URLRequest(url: try selected.url(path: input.path))
        request.httpMethod = input.body == nil ? "GET" : "PUT"
        request.httpBody = input.body
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        if input.body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let token = input.token {
            request.setValue(String(decoding: token.bytes, as: UTF8.self), forHTTPHeaderField: "AUTH")
        }
        return request
    }
}

final class PinnedPeer: NSObject, URLSessionTaskDelegate, Sendable {
    let endpoint: PairingEndpoint
    private let trustState = OSAllocatedUnfairLock(initialState: (accepted: false, rejected: false))
    var pinFailure: Bool { trustState.withLock { $0.rejected } }

    func evaluatePin(host: String, port: Int, digest: Data) -> Bool {
        trustState.withLock { state in
            guard !state.rejected, endpoint.accepts(host: host, port: port, digest: digest) else {
                state.rejected = true
                return false
            }
            state.accepted = true
            return true
        }
    }

    var launchFailure: any Error {
        if trustState.withLock({ $0.rejected && !$0.accepted }) {
            return PairingFailure.reconfirmDevice
        }
        return DispatchUncertain()
    }

    /// No connection to the TV came up at all, directly or through the relay, so nothing was written.
    /// A connection that broke or ran out of time proves nothing.
    func neverConnected(_ error: any Error) -> Bool {
        guard trustState.withLock({ !$0.accepted && !$0.rejected }) else { return false }
        let error = error as NSError
        return error.domain == NSURLErrorDomain && error.code == NSURLErrorCannotConnectToHost ||
            error.domain == kCFErrorDomainCFNetwork as String &&
            error.code == Int(CFNetworkErrors.cfErrorHTTPSProxyConnectionFailure.rawValue)
    }

    init(_ endpoint: PairingEndpoint) { self.endpoint = endpoint }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard !space.isProxy(), space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
              evaluatePin(host: space.host, port: space.port,
                               digest: Data(SHA256.hash(data: SecCertificateCopyData(leaf) as Data))) else {
            trustState.withLock { $0.rejected = true }
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

actor PinnedTransport: LaunchTransport {
    nonisolated let nativeApps: VerifiedNativeAppRegistry?
    nonisolated let leafSHA256: Data
    private let peer: PinnedPeer
    private let session: URLSession
    private var launch: URLSession?
    private var closed = false
    private var busy = false
    private static let keyTimeout: TimeInterval = 3

    init(_ endpoint: PairingEndpoint, pollTimeout: TimeInterval? = nil) {
        nativeApps = endpoint.nativeApps
        leafSHA256 = endpoint.pin
        peer = PinnedPeer(endpoint)
        let config = Self.configuration(relay: endpoint.relay)
        if let pollTimeout {
            config.timeoutIntervalForRequest = pollTimeout
            config.timeoutIntervalForResource = pollTimeout
        }
        session = URLSession(configuration: config, delegate: peer, delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    static func configuration(relay: UInt16? = nil) -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.urlCredentialStorage = nil
        // Never the system's proxies. TLS stays between this process and the TV either way.
        config.connectionProxyDictionary = relay.map { port in [
            kCFNetworkProxiesHTTPSEnable as String: 1,
            kCFNetworkProxiesHTTPSProxy as String: "127.0.0.1",
            kCFNetworkProxiesHTTPSPort as String: Int(port)
        ] } ?? [:]
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        config.httpMaximumConnectionsPerHost = 1
        config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = 5
        config.timeoutIntervalForResource = 8
        return config
    }

    // Launches and keys go only through dispatch.
    func exchange(_ input: VizioRequest) async throws -> Data {
        guard !closed, !Task.isCancelled else { throw PairingFailure.cancelled }
        guard !busy else { throw PairingFailure.busy }
        guard !peer.pinFailure else { throw PairingFailure.reconfirmDevice }
        guard input.path != FixedLauncher.path, input.path != RemoteKey.path else { throw PairingFailure.unavailable }
        busy = true
        defer { busy = false }
        let request = try peer.endpoint.build(input)
        do {
            return try await read(request, from: session)
        } catch {
            if peer.pinFailure { throw PairingFailure.reconfirmDevice }
            if closed || Task.isCancelled { throw PairingFailure.cancelled }
            throw PairingFailure.unavailable
        }
    }

    /// Use a fresh session for each deliberate operator action.
    /// Its own handshake checks the same pin before the request is written.
    func dispatch(_ input: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard !closed, !Task.isCancelled else { throw PairingFailure.cancelled }
        guard !busy else { throw PairingFailure.busy }
        guard !peer.pinFailure else { throw PairingFailure.reconfirmDevice }
        let isKey = input.path == RemoteKey.path
        guard isKey || input.path == FixedLauncher.path else { throw PairingFailure.unavailable }
        let request = try peer.endpoint.build(input)
        busy = true
        // Earlier pairing handshakes must not affect evidence for this launch.
        let launchPeer = PinnedPeer(peer.endpoint)
        let config = Self.configuration(relay: peer.endpoint.relay)
        if isKey {
            // Somebody is holding a phone and waiting.
            config.timeoutIntervalForRequest = Self.keyTimeout
            config.timeoutIntervalForResource = Self.keyTimeout
        }
        let once = URLSession(configuration: config, delegate: launchPeer, delegateQueue: nil)
        launch = once
        defer {
            busy = false
            launch = nil
            once.invalidateAndCancel()
        }
        // No suspension or storage work between the final check and starting I/O.
        guard window.claim() else { throw PairingFailure.unavailable }
        do {
            let (stream, response) = try await once.bytes(for: request, delegate: launchPeer)
            defer { stream.task.cancel() }
            let data = try await collect(stream, response: response, request: request)
            guard !launchPeer.pinFailure else { throw DispatchUncertain() }
            return data
        } catch {
            // Only rejection before any trust grant proves the PUT could not leave.
            if launchPeer.pinFailure { closed = true; session.invalidateAndCancel() }
            else if isKey, error is TVRefused { throw error }
            else if isKey, launchPeer.neverConnected(error) { throw PairingFailure.unavailable }
            throw launchPeer.launchFailure
        }
    }

    private func read(_ request: URLRequest, from session: URLSession) async throws -> Data {
        let (stream, response) = try await session.bytes(for: request, delegate: peer)
        defer { stream.task.cancel() }
        return try await collect(stream, response: response, request: request)
    }

    // Preserve a complete reply for the channel to check for explicit rejection.
    // Cancellation can invalidate a success, but cannot undo a received denial.
    func collect<Bytes: AsyncSequence>(_ stream: Bytes, response: URLResponse,
                                       request: URLRequest) async throws -> Data where Bytes.Element == UInt8 {
        guard let http = response as? HTTPURLResponse, http.url == request.url,
              http.expectedContentLength <= 1_048_576 else { throw PairingFailure.unavailable }
        // URLSession can decode compressed data. Only compare wire lengths to
        // identity bytes, and refuse ambiguous framing before reading the body.
        let encoding = http.value(forHTTPHeaderField: "Content-Encoding") ?? "identity"
        guard encoding.lowercased() == "identity" else { throw PairingFailure.unavailable }
        var expected = http.expectedContentLength
        if let length = http.value(forHTTPHeaderField: "Content-Length") {
            guard http.value(forHTTPHeaderField: "Transfer-Encoding") == nil,
                  length.utf8.allSatisfy({ (48...57).contains($0) }),
                  let count = Int64(length), count <= 1_048_576 else { throw PairingFailure.unavailable }
            expected = count
        }
        let ok = (200..<300).contains(http.statusCode)
        let authenticated = request.value(forHTTPHeaderField: "AUTH") != nil
        guard ok || (authenticated && [401, 403].contains(http.statusCode)) else {
            throw TVRefused()
        }
        var data = Data()
        var cancelled = false
        do {
            for try await byte in stream {
                guard data.count < 1_048_576 else { throw PairingFailure.unavailable }
                data.append(byte)
            }
        } catch {
            guard error is CancellationError || (error as? URLError)?.code == .cancelled else { throw error }
            cancelled = true
        }
        // Without a declared byte count only a clean stream end proves completeness.
        // A cancelled stream can contain a parseable prefix of a longer reply.
        guard !peer.pinFailure, expected < 0 || expected == Int64(data.count),
              !cancelled || http.value(forHTTPHeaderField: "Content-Length") != nil else {
            throw PairingFailure.unavailable
        }
        // A status code alone never revokes pairing. Only a complete denial
        // on an authenticated request can survive a cancelled stream or 401/403.
        if !ok || cancelled {
            guard authenticated, VizioChannel.isExplicitDenial(data) else {
                if !ok, !cancelled { throw TVRefused() }
                throw PairingFailure.unavailable
            }
        }
        return data
    }

    func close() {
        closed = true
        session.invalidateAndCancel()
        launch?.invalidateAndCancel()
    }
}
