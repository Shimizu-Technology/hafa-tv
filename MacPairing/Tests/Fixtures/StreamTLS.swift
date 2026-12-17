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
    }
}
