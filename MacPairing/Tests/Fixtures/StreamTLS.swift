import Foundation
import CryptoKit

@main struct StreamTLS {
    static func main() async throws {
        let address = "127.0.0.1"
        let port = Int(CommandLine.arguments[1])!
        let leaf = try Data(contentsOf: URL(fileURLWithPath: "leaf.der"))
        let pin = Data(SHA256.hash(data: leaf))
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
    }
}

private struct FixtureStore: PairingStore {
    let record: Record
    func read(_ account: String) -> Entry? { .credential(record) }
    func replace(_ account: String, with entry: Entry) {}
    func insert(_ record: Record) { preconditionFailure() }
    func delete(_ account: String) { preconditionFailure() }
}
