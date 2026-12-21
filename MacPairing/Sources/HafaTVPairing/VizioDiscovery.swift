import Darwin
import Foundation

/// A transient location only. Never use a candidate as a Target or a credential lookup key.
public struct VizioCandidate: Hashable, Sendable, PrivateValue {
    public let address: String
    public let port: UInt16

    init?(socket: Data, advertisedPort: Int) {
        guard advertisedPort == 7345 || advertisedPort == 9000,
              socket.count == MemoryLayout<sockaddr_in>.size else { return nil }
        let raw = socket.withUnsafeBytes { $0.loadUnaligned(as: sockaddr_in.self) }
        guard raw.sin_len == socket.count, raw.sin_family == AF_INET,
              UInt16(bigEndian: raw.sin_port) == advertisedPort else { return nil }
        let bytes = withUnsafeBytes(of: raw.sin_addr.s_addr) { Array($0) }
        guard bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1]))
                || (bytes[0] == 192 && bytes[1] == 168) else { return nil }
        address = bytes.map(String.init).joined(separator: ".")
        port = UInt16(advertisedPort)
    }
}

@MainActor
protocol CandidateBrowser: AnyObject, Sendable {
    var results: Set<VizioCandidate> { get }
    func start(failed: @escaping @MainActor () -> Void)
    func stop()
}

/// Call only on deliberate local input. Stop when the host leaves the foreground.
/// Present all results to the operator, including a single result, before peer verification.
@MainActor
public final class VizioDiscovery {
    private let makeBrowser: () -> any CandidateBrowser
    private let duration: Duration
    private var current: (any CandidateBrowser)?
    private var pending: CheckedContinuation<[VizioCandidate], any Error>?
    private var timer: Task<Void, Never>?

    public convenience init() {
        self.init(duration: .seconds(4), makeBrowser: { BonjourBrowser() })
    }

    init(duration: Duration, makeBrowser: @escaping () -> any CandidateBrowser) {
        self.duration = duration
        self.makeBrowser = makeBrowser
    }

    public func search() async throws -> [VizioCandidate] {
        guard current == nil else { throw PairingFailure.busy }
        // A cancelled caller always sees the pairing error, never a bare CancellationError.
        if Task.isCancelled { throw PairingFailure.cancelled }
        let browser = makeBrowser()
        let result: [VizioCandidate]
        do {
        result = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                current = browser
                pending = continuation
                timer = Task { [duration] in
                    do { try await Task.sleep(for: duration) } catch { return }
                    guard current === browser else { return }
                    let choices = browser.results.sorted { ($0.address, $0.port) < ($1.address, $1.port) }
                    finish(.success(choices))
                }
                browser.start { [weak self, weak browser] in
                    guard let self, let browser, self.current === browser else { return }
                    self.finish(.failure(PairingFailure.unavailable))
                }
            }
        } onCancel: {
            Task { @MainActor in
                if self.current === browser { self.stop() }
            }
        }
        } catch {
            // A browser failure can race the caller's cancellation. Cancellation wins.
            if Task.isCancelled { throw PairingFailure.cancelled }
            throw error
        }
        if Task.isCancelled { throw PairingFailure.cancelled }
        return result
    }

    public func stop() { finish(.failure(PairingFailure.cancelled)) }

    private func finish(_ result: Result<[VizioCandidate], any Error>) {
        guard let browser = current, let continuation = pending else { return }
        current = nil
        pending = nil
        timer?.cancel()
        timer = nil
        browser.stop()
        continuation.resume(with: result)
    }
}

@MainActor
private final class BonjourBrowser: NSObject, CandidateBrowser, @preconcurrency NetServiceBrowserDelegate, @preconcurrency NetServiceDelegate {
    private let browser = NetServiceBrowser()
    private var services: [String: NetService] = [:]
    private var resolved: [String: Set<VizioCandidate>] = [:]
    private var fail: (@MainActor () -> Void)?
    var results: Set<VizioCandidate> { Set(resolved.values.joined()) }

    func start(failed: @escaping @MainActor () -> Void) {
        fail = failed
        browser.delegate = self
        browser.searchForServices(ofType: "_viziocast._tcp.", inDomain: "local.")
    }

    func stop() {
        fail = nil
        browser.delegate = nil
        browser.stop()
        for service in services.values {
            service.delegate = nil
            service.stop()
        }
        services.removeAll()
        resolved.removeAll()
    }

    func netServiceBrowser(_ sender: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) { fail?() }
    func netServiceBrowserDidStopSearch(_ sender: NetServiceBrowser) { fail?() }

    func netServiceBrowser(_ sender: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        guard fail != nil, service.type.lowercased() == "_viziocast._tcp.",
              service.domain.lowercased() == "local.", services.count < 32,
              services[service.name] == nil else { return }
        services[service.name] = service
        service.delegate = self
        service.resolve(withTimeout: 3)
    }

    func netServiceBrowser(_ sender: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        resolved.removeValue(forKey: service.name)
        if let old = services.removeValue(forKey: service.name) {
            old.delegate = nil
            old.stop()
        }
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        guard services[sender.name] === sender else { return }
        resolved[sender.name] = Set((sender.addresses ?? []).compactMap {
            VizioCandidate(socket: $0, advertisedPort: sender.port)
        })
    }

    func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
        guard services[sender.name] === sender else { return }
        resolved.removeValue(forKey: sender.name)
    }
}
