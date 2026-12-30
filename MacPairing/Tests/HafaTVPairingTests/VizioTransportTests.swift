import Foundation
import Testing
@testable import HafaTVPairing

private let pin = Data(repeating: 7, count: 32)
// Construct a private fixture in memory. Never open a socket.
private let address = [10, 0, 0, 7].map(String.init).joined(separator: ".")

@Test(.timeLimit(.minutes(2))) func onlySelectedPrivateEndpointAndLeaf() throws {
    for host in ["192.0.2.1", "127.0.0.1", "localhost", "::1", "10.0.0.7@invalid", "10.0.0.007", "10.7"] {
        #expect(throws: PairingFailure.reconfirmDevice) {
            try PairingEndpoint(address: host, port: 7345, pin: pin)
        }
    }
    #expect(throws: PairingFailure.reconfirmDevice) {
        try PairingEndpoint(address: address, port: 443, pin: pin)
    }
    #expect(throws: PairingFailure.reconfirmDevice) {
        try PairingEndpoint(address: address, port: 7345, pin: Data())
    }
    for port in [7345, 9000] {
        let endpoint = try PairingEndpoint(address: address, port: port, pin: pin)
        #expect(endpoint.accepts(host: address, port: port, digest: pin))
        #expect(!endpoint.accepts(host: address, port: port, digest: Data(repeating: 1, count: 32)))
        #expect(!endpoint.accepts(host: address, port: 443, digest: pin))
        #expect(!endpoint.accepts(host: "trial.invalid", port: port, digest: pin))
        #expect(String(reflecting: endpoint) == "[private]")
    }
}

@Test(.timeLimit(.minutes(2))) func pairingTransportLimitsHeadersMethodsAndPaths() throws {
    let endpoint = try PairingEndpoint(address: address, port: 7345, pin: pin)
    let token = try PairingToken(bytes: Data("fixture".utf8))
    let info = "/state/device/deviceinfo"
    let data = Data("{}".utf8)
    let input = VizioRequest(path: info, body: nil, token: token)
    let request = try endpoint.build(input)
    #expect(request.httpMethod == "GET")
    #expect(request.url?.scheme == "https")
    #expect(request.url?.query == nil)
    #expect(request.value(forHTTPHeaderField: "AUTH") == "fixture")
    #expect(String(reflecting: input) == "[private]")
    for path in ["/pairing/start", "/pairing/pair", "/pairing/cancel"] {
        let put = try endpoint.build(.init(path: path, body: data, token: nil))
        #expect(put.httpMethod == "PUT")
        #expect(put.value(forHTTPHeaderField: "AUTH") == nil)
        #expect(throws: PairingFailure.unavailable) {
            try endpoint.build(.init(path: path, body: data, token: token))
        }
        #expect(throws: PairingFailure.unavailable) {
            try endpoint.build(.init(path: path, body: nil, token: nil))
        }
    }
    for path in [info, "/app/launch", "/pairing/start?x=y", "https://other.invalid/"] {
        #expect(throws: PairingFailure.unavailable) {
            try endpoint.build(.init(path: path, body: data, token: nil))
        }
    }
}

@Test(.timeLimit(.minutes(2))) func sessionDoesNotPersistAndClosedTransportRejectsBeforeIO() async throws {
    let config = PinnedTransport.configuration()
    #expect(config.httpCookieStorage == nil)
    #expect(config.urlCache == nil)
    #expect(config.urlCredentialStorage == nil)
    #expect(config.httpShouldSetCookies == false)
    #expect(config.timeoutIntervalForResource <= 10)
    let transport = PinnedTransport(try PairingEndpoint(address: address, port: 7345, pin: pin))
    await transport.close()
    await transport.close()
    await #expect(throws: PairingFailure.cancelled) {
        try await transport.exchange(.init(path: "/state/device/deviceinfo", body: nil, token: nil))
    }
}
