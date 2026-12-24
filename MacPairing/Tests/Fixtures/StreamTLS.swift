import Foundation
import CryptoKit

@main struct StreamTLS {
    static func main() async throws {
        let address = "127.0.0.1"
        let port = Int(CommandLine.arguments[1])!
        let leaf = try Data(contentsOf: URL(fileURLWithPath: "leaf.der"))
        let pin = Data(SHA256.hash(data: leaf))
        // The same calls again through the relay that keeps them on one interface.
        if CommandLine.arguments.count > 2 {
            try await relayed(address: CommandLine.arguments[2], port: port, pin: pin)
            return
        }
        let candidate = try await PairingCandidate.inspect(address: address, port: port)
        precondition(candidate.target.leafSHA256 == pin)
        let token = try PairingToken(bytes: Data("synthetic".utf8))
        let launch = VizioRequest(path: FixedLauncher.path,
                                  body: try FixedLauncher(host: "trial.invalid").body(), token: token)
        let endpoint = try PairingEndpoint(address: address, port: port, pin: pin)
        let transport = PinnedTransport(endpoint)
        _ = try await transport.dispatch(launch, window: LaunchWindow(deadline: .now + .seconds(10)))
        await transport.close()

        var mismatch = pin
        mismatch[0] ^= 1
        let other = try PairingEndpoint(address: address, port: port, pin: mismatch)
        let rejected = PinnedTransport(other)
        do {
            _ = try await rejected.dispatch(launch, window: LaunchWindow(deadline: .now + .seconds(10)))
            fatalError("Unexpected launch with a different pin")
        } catch PairingFailure.reconfirmDevice {}
        await rejected.close()

        let target = candidate.target
        let registry = try VerifiedNativeAppRegistry(target: target, firmware: "fixture-fw",
            runtime: [VizioAppIdentifier(appID: "synthetic-runtime", namespace: 4)], mappings: [:])
        let record = Record(account: target.account, model: target.model, leafSHA256: pin,
                            clientID: UUID(), token: token.bytes)
        let coordinator = PairingCoordinator(store: FixtureStore(record: record), nativeApps: registry)
        try await coordinator.resume(selected: target, peer: candidate.openChannel(nativeApps: registry))
        let read = Task { await coordinator.readCurrentApp(on: target, firmware: registry.firmware) }
        let result = await read.value
        let connected = await coordinator.isConnected
        precondition(read.isCancelled && result == .failed(.reconfirmDevice) && !connected)
        try await keys(address: address, port: port, pin: pin, registry: registry, token: token)
    }

    /// One press each: taken, answered with no, and an answer that never comes.
    static func keys(address: String, port: Int, pin: Data, registry: VerifiedNativeAppRegistry,
                     token: PairingToken) async throws {
        let transport = PinnedTransport(try PairingEndpoint(address: address, port: port, pin: pin, nativeApps: registry))
        func press(_ key: RemoteKey) async throws {
            _ = try await transport.dispatch(.init(path: RemoteKey.path, body: key.body(), token: token),
                                             window: LaunchWindow(deadline: .now + .seconds(10)))
        }
        try await press(.volumeUp)
        do { try await press(.input); fatalError("Unexpected yes") } catch is TVRefused {}
        do { try await press(.home); fatalError("Unexpected answer") } catch is DispatchUncertain {}
        do { try await press(.back); fatalError("Unexpected answer") } catch is DispatchUncertain {}
        try await press(.mute)
        await transport.close()
        try await refused(PairingEndpoint(address: address, port: Self.port(open: false), pin: pin, nativeApps: registry), token: token)
        // A TV that takes the connection and then says nothing stays a missing answer.
        let silent = PinnedTransport(try PairingEndpoint(address: address, port: Self.port(open: true), pin: pin, nativeApps: registry))
        do {
            _ = try await silent.dispatch(.init(path: RemoteKey.path, body: RemoteKey.ok.body(), token: token),
                                          window: LaunchWindow(deadline: .now + .seconds(10)))
            fatalError("Unexpected answer from a silent TV")
        } catch is DispatchUncertain {}
        await silent.close()
    }

    /// A TV that takes no connection got no key, and that is no missing answer.
    static func refused(_ endpoint: PairingEndpoint, token: PairingToken) async throws {
        let transport = PinnedTransport(endpoint)
        do {
            _ = try await transport.dispatch(.init(path: RemoteKey.path, body: RemoteKey.ok.body(), token: token),
                                             window: LaunchWindow(deadline: .now + .seconds(10)))
            fatalError("Unexpected answer from nobody")
        } catch PairingFailure.unavailable {}
        await transport.close()
    }

    /// A port of this Mac that takes connections and never says a word, or that was just free and refuses them.
    static func port(open: Bool) -> Int {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bound = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, size) == 0 && getsockname(fd, $0, &size) == 0
            }
        }
        precondition(bound)
        if open { precondition(listen(fd, 4) == 0) } else { close(fd) }
        return Int(UInt16(bigEndian: address.sin_port))
    }

    /// The system never uses a proxy for this Mac's own addresses, so the TV has a made-up address
    /// here, and only the relay knows that it is this server.
    static func relayed(address: String, port: Int, pin: Data) async throws {
        let relay = InterfaceRelay(interface: "lo0") { host, port in host == address ? ("127.0.0.1", port) : nil }
        let entry = try await relay.start()
        let candidate = try await PairingCandidate.inspect(address: address, port: port, relay: entry)
        precondition(candidate.target.leafSHA256 == pin && candidate.endpoint.relay == entry)
        let token = try PairingToken(bytes: Data("synthetic".utf8))
        let launch = VizioRequest(path: FixedLauncher.path,
                                  body: try FixedLauncher(host: "trial.invalid").body(), token: token)
        let transport = PinnedTransport(candidate.endpoint)
        _ = try await transport.dispatch(launch, window: LaunchWindow(deadline: .now + .seconds(10)))
        await transport.close()
        var mismatch = pin
        mismatch[0] ^= 1
        let rejected = PinnedTransport(try PairingEndpoint(address: address, port: port, pin: mismatch, relay: entry))
        do {
            _ = try await rejected.dispatch(launch, window: LaunchWindow(deadline: .now + .seconds(10)))
            fatalError("Unexpected launch with a different pin")
        } catch PairingFailure.reconfirmDevice {}
        await rejected.close()
        let registry = try VerifiedNativeAppRegistry(target: candidate.target, firmware: "fixture-fw",
            runtime: [VizioAppIdentifier(appID: "synthetic-runtime", namespace: 4)], mappings: [:])
        try await refused(PairingEndpoint(address: address, port: Self.port(open: false), pin: pin, nativeApps: registry, relay: entry),
                          token: token)
        // Without its relay the endpoint must fail, never fall back to the system's own route.
        await relay.stop()
        let cut = PinnedTransport(candidate.endpoint)
        do {
            _ = try await cut.dispatch(launch, window: LaunchWindow(deadline: .now + .seconds(10)))
            fatalError("Unexpected launch without the relay")
        } catch is DispatchUncertain {}
        await cut.close()
    }
}

private struct FixtureStore: PairingStore {
    let record: Record
    func read(_ account: String) -> Entry? { .credential(record) }
    func replace(_ account: String, with entry: Entry) {}
    func insert(_ record: Record) { preconditionFailure() }
    func delete(_ account: String) { preconditionFailure() }
}
