import CryptoKit
import Foundation
import Security
import os

/// A first observation establishes no identity. Collect the presented leaf and
/// cancel this handshake, then require that exact pin on a separate session.
private final class CandidateProbe: NSObject, URLSessionTaskDelegate, Sendable {
    let selected: SelectedAddress
    let observed = OSAllocatedUnfairLock<Data?>(initialState: nil)

    init(_ selected: SelectedAddress) { self.selected = selected }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        defer { completionHandler(.cancelAuthenticationChallenge, nil) }
        let space = challenge.protectionSpace
        guard !space.isProxy(), space.host == selected.address, space.port == selected.port,
              space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else { return }
        let digest = Data(SHA256.hash(data: SecCertificateCopyData(leaf) as Data))
        observed.withLock { $0 = digest }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func read() async throws -> Data {
        try Task.checkCancellation()
        let url = try selected.url(path: "/state/device/deviceinfo")
        let session = URLSession(configuration: PinnedTransport.configuration(), delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            // AsyncBytes needs the challenge handler on the streaming task itself.
            _ = try await session.bytes(from: url, delegate: self)
        } catch {
            try Task.checkCancellation()
            if let pin = observed.withLock({ $0 }) { return pin }
        }
        throw PairingFailure.unavailable
    }
}

/// A fresh candidate for the local operator. Do not persist discovery addresses.
/// The coordinator rechecks identity and the stored pin before reusing a credential.
public struct PairingCandidate: PrivateValue, Sendable {
    public let target: Target
    /// The firmware the TV reported with its identity. Pairing must observe the same value again.
    package let firmware: String?
    let endpoint: PairingEndpoint

    private init(target: Target, firmware: String?, endpoint: PairingEndpoint) {
        self.target = target
        self.firmware = firmware
        self.endpoint = endpoint
    }

    public static func inspect(address: String, port: Int) async throws -> Self {
        let selected = try SelectedAddress(address: address, port: port)
        let digest = try await CandidateProbe(selected).read()
        let endpoint = try PairingEndpoint(address: address, port: port, pin: digest)
        let channel = VizioChannel(transport: PinnedTransport(endpoint))
        do {
            let target = try await channel.identity()
            let firmware = await channel.observedFirmware
            await channel.close()
            try Task.checkCancellation()
            return Self(target: target, firmware: firmware, endpoint: endpoint)
        } catch {
            await channel.close()
            throw error
        }
    }

    public func openChannel() -> any PairingChannel {
        VizioChannel(transport: PinnedTransport(endpoint))
    }

    package func openChannel(nativeApps: VerifiedNativeAppRegistry) throws -> any PairingChannel {
        try openChannel(nativeApps: nativeApps, probeTargets: [])
    }

    package func openChannel(nativeApps: VerifiedNativeAppRegistry,
                             probeTargets: [ProbeWebTarget]) throws -> any PairingChannel {
        guard nativeApps.target == target else { throw PairingFailure.reconfirmDevice }
        var configured = try endpoint.withNativeApps(nativeApps)
        if !probeTargets.isEmpty {
            configured = try configured.withProbeTargets(probeTargets)
        }
        let transport = PinnedTransport(configured)
        return VizioChannel(transport: transport, nativeApps: nativeApps)
    }
}
