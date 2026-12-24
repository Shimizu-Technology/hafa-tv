import Foundation
import Network
import os

/// Sends the service's calls to the TV over one named network interface.
///
/// The Mac can have a cable and Wi-Fi on the same network, and the system picks one. That one can
/// be slow without being down. `URLSession` has no setting for the interface, so its connections go
/// through this relay on loopback, which dials the TV on the interface that was configured. The
/// relay only moves bytes: TLS, the pinned certificate and every request stay end to end.
///
/// It reaches nothing but a TV's private address and ports, as `SelectedAddress` does.
package actor InterfaceRelay {
    /// Where a call may go, or `nil`. Tests send a made-up address to their own server.
    typealias Route = @Sendable (String, Int) -> (String, Int)?

    private let interface: String
    private let route: Route
    private var listener: NWListener?
    private var port: UInt16?

    package init(interface: String) {
        self.init(interface: interface) { address, port in
            (try? SelectedAddress(address: address, port: port)) == nil ? nil : (address, port)
        }
    }

    init(interface: String, route: @escaping Route) {
        self.interface = interface
        self.route = route
    }

    deinit { listener?.cancel() }

    /// The system's interface of that name, or `nil` when there is none.
    static func named(_ name: String) -> NWInterface? {
        guard let interface = IPv4Address("0.0.0.0%\(name)")?.interface, interface.name == name else { return nil }
        return interface
    }

    /// The loopback port of the running relay. Starts it, or starts it again after it failed.
    package func start() async throws -> UInt16 {
        if let port, let listener, case .ready = listener.state { return port }
        stop()
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [interface, route] client in
            RelayedCall(client: client, interface: interface, route: route).start()
        }
        let started = OSAllocatedUnfairLock<CheckedContinuation<Bool, Never>?>(initialState: nil)
        let ready = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            started.withLock { $0 = continuation }
            listener.stateUpdateHandler = { state in
                let result: Bool
                switch state {
                case .ready: result = true
                case .failed, .cancelled, .waiting: result = false
                default: return
                }
                started.withLock { waiting in
                    defer { waiting = nil }
                    return waiting
                }?.resume(returning: result)
            }
            listener.start(queue: DispatchQueue(label: "hafa.tv.relay"))
        }
        guard ready, let port = listener.port?.rawValue else {
            listener.cancel()
            throw PairingFailure.unavailable
        }
        self.listener = listener
        self.port = port
        return port
    }

    package func stop() {
        listener?.cancel()
        listener = nil
        port = nil
    }
}

/// One `CONNECT` call. Everything runs on its own serial queue.
private final class RelayedCall: @unchecked Sendable {
    typealias Route = InterfaceRelay.Route
    private static let connectTimeout: DispatchTimeInterval = .seconds(5)
    private static let headLimit = 4096

    private let client: NWConnection
    private let interface: String
    private let route: Route
    private let queue = DispatchQueue(label: "hafa.tv.relay.call")
    private var tv: NWConnection?
    private var head = Data()
    private var open = false
    private var refused = false
    /// Connections whose last bytes went on, and connections that are closed on both ends.
    private var finished: Set<ObjectIdentifier> = []
    private var closed: Set<ObjectIdentifier> = []
    private var over = false

    init(client: NWConnection, interface: String, route: @escaping Route) {
        self.client = client
        self.interface = interface
        self.route = route
    }

    func start() {
        // The connections hold the call until it ends.
        client.stateUpdateHandler = { state in
            switch state {
            case .failed: self.failed(self.client)
            case .cancelled: self.end()
            default: break
            }
        }
        client.start(queue: queue)
        queue.asyncAfter(deadline: .now() + Self.connectTimeout) { [weak self] in
            guard let self, !self.open else { return }
            self.refuse("504 Gateway Timeout")
        }
        readHead()
    }

    private func readHead() {
        client.receive(minimumIncompleteLength: 1, maximumLength: Self.headLimit) { data, _, complete, error in
            guard !self.over else { return }
            if let data { self.head.append(data) }
            if let end = self.head.range(of: Data("\r\n\r\n".utf8)) {
                // The client may not speak before the answer.
                guard end.upperBound == self.head.endIndex, let (address, port) = self.destination() else {
                    return self.refuse("400 Bad Request")
                }
                guard let target = self.route(address, port) else { return self.refuse("403 Forbidden") }
                return self.dial(target.0, target.1)
            }
            guard error == nil, !complete, self.head.count < Self.headLimit else { return self.end() }
            self.readHead()
        }
    }

    private func destination() -> (String, Int)? {
        guard let line = String(data: head, encoding: .utf8)?.components(separatedBy: "\r\n").first else { return nil }
        let words = line.split(separator: " ", omittingEmptySubsequences: false)
        guard words.count == 3, words[0] == "CONNECT", words[2] == "HTTP/1.1" || words[2] == "HTTP/1.0" else { return nil }
        let parts = words[1].split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, IPv4Address(String(parts[0])) != nil,
              let port = UInt16(parts[1]), port > 0 else { return nil }
        return (String(parts[0]), Int(port))
    }

    private func dial(_ address: String, _ port: Int) {
        guard let required = InterfaceRelay.named(interface), let ip = IPv4Address(address),
              let endpoint = NWEndpoint.Port(rawValue: UInt16(port)) else { return refuse("502 Bad Gateway") }
        let options = NWProtocolTCP.Options()
        options.noDelay = true
        let parameters = NWParameters(tls: nil, tcp: options)
        parameters.requiredInterface = required
        parameters.preferNoProxies = true
        let tv = NWConnection(host: .ipv4(ip), port: endpoint, using: parameters)
        self.tv = tv
        tv.stateUpdateHandler = { state in
            // Its end must not end the client, whose answer isn't out yet. Taking the handler away is not
            // enough: a state that was already on its way, like a second `waiting`, still gets here.
            guard !self.refused else { return }
            switch state {
            case .ready:
                guard !self.open, !self.over else { return }
                self.open = true
                self.client.send(content: Data("HTTP/1.1 200 Connection Established\r\n\r\n".utf8),
                                 completion: .contentProcessed { error in
                    guard error == nil else { return self.end() }
                    self.copy(from: self.client, to: tv)
                    self.copy(from: tv, to: self.client)
                })
            // Never another interface, and no waiting for this one: the caller has its own retries.
            case .waiting, .cancelled: self.open ? self.end() : self.refuse("502 Bad Gateway")
            case .failed: self.open ? self.failed(tv) : self.refuse("502 Bad Gateway")
            default: break
            }
        }
        tv.start(queue: queue)
    }

    private func copy(from source: NWConnection, to target: NWConnection) {
        source.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, complete, error in
            guard !self.over else { return }
            let copied: @Sendable (NWError?) -> Void = { failure in
                guard failure == nil else { return self.end() }
                guard complete || error != nil else { return self.copy(from: source, to: target) }
                // Pass the end on in its own direction. The other one may still have an answer to give.
                // On its own: together with the last bytes, the system sometimes holds both back.
                target.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { failure in
                    self.finished.insert(ObjectIdentifier(source))
                    if failure != nil || error != nil || self.finished.count == 2 ||
                        self.closed.contains(ObjectIdentifier(source)) { self.end() }
                })
            }
            guard let data, !data.isEmpty else { return copied(nil) }
            target.send(content: data, completion: .contentProcessed(copied))
        }
    }

    /// A connection also counts as failed once both ends closed it, often before its last bytes went
    /// on to the other side. So until those have gone on, the copying brings the end.
    private func failed(_ connection: NWConnection) {
        closed.insert(ObjectIdentifier(connection))
        if !open || finished.contains(ObjectIdentifier(connection)) { end() }
    }

    private func refuse(_ status: String) {
        guard !over, !open else { return }
        open = true
        refused = true
        tv?.stateUpdateHandler = nil
        tv?.cancel()
        client.send(content: Data("HTTP/1.1 \(status)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8),
                    contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in self.end() })
    }

    private func end() {
        guard !over else { return }
        over = true
        client.cancel()
        tv?.cancel()
        client.stateUpdateHandler = nil
        tv?.stateUpdateHandler = nil
        tv = nil
    }
}
