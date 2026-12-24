import Darwin
import Foundation
import Testing
@testable import HafaTVPairing

/// A plain TCP server on loopback that answers `ping` with `pong`, `long` with a long answer after
/// which it hangs up, and counts its callers.
private final class Echo: @unchecked Sendable {
    static let long = 600_000
    let port: Int
    private let fd: Int32
    private let lock = NSLock()
    private var count = 0
    var callers: Int { lock.withLock { count } }

    init() throws {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bound = withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, size) == 0 && listen(fd, 8) == 0 && getsockname(fd, $0, &size) == 0
            }
        }
        guard bound else { throw PairingFailure.unavailable }
        self.fd = fd
        port = Int(UInt16(bigEndian: address.sin_port))
        Thread.detachNewThread { [self] in
            while true {
                let call = accept(fd, nil, nil)
                guard call >= 0 else { return }
                lock.withLock { count += 1 }
                var bytes = [UInt8](repeating: 0, count: 64)
                while true {
                    let got = read(call, &bytes, bytes.count)
                    guard got > 0 else { break }
                    let asked = String(decoding: bytes[0..<got], as: UTF8.self)
                    if asked == "ping" { _ = write(call, "pong", 4) }
                    if asked == "long" {
                        let answer = [UInt8](repeating: UInt8(ascii: "x"), count: Echo.long)
                        var sent = 0
                        while sent < answer.count {
                            let wrote = answer[sent...].withUnsafeBytes { write(call, $0.baseAddress, $0.count) }
                            guard wrote > 0 else { break }
                            sent += wrote
                        }
                        break
                    }
                }
                // The end arrived here while this direction is still open.
                _ = write(call, "bye", 3)
                close(call)
            }
        }
    }
    func stop() { shutdown(fd, SHUT_RDWR); close(fd) }
}

/// One call through the relay, as `URLSession` makes it. Returns what came back until the end.
private func call(_ relay: UInt16, _ request: String, then body: String? = nil) async -> String {
    await withCheckedContinuation { done in
        Thread.detachNewThread {
            let fd = socket(AF_INET, SOCK_STREAM, 0)
            defer { close(fd) }
            var limit = timeval(tv_sec: 20, tv_usec: 0)
            setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
            var address = sockaddr_in()
            address.sin_family = sa_family_t(AF_INET)
            address.sin_port = relay.bigEndian
            address.sin_addr.s_addr = inet_addr("127.0.0.1")
            let connected = withUnsafePointer(to: &address) { pointer in
                pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
                }
            }
            guard connected else { return done.resume(returning: "no relay") }
            func next() -> String? {
                var bytes = [UInt8](repeating: 0, count: 256)
                let got = read(fd, &bytes, bytes.count)
                return got > 0 ? String(decoding: bytes[0..<got], as: UTF8.self) : nil
            }
            _ = write(fd, request, request.utf8.count)
            var all = ""
            while !all.contains("\r\n\r\n"), let part = next() { all += part }
            if let body, all.hasPrefix("HTTP/1.1 200") {
                _ = write(fd, body, body.utf8.count)
                if let part = next() { all += part }
                shutdown(fd, SHUT_WR)
            }
            while let part = next() { all += part }
            done.resume(returning: all)
        }
    }
}

@Suite(.timeLimit(.minutes(1)))
struct InterfaceRelayTests {
    @Test func callsGoOutOnTheNamedInterfaceOnly() async throws {
        let server = try Echo()
        defer { server.stop() }
        let connect = "CONNECT 127.0.0.1:\(server.port) HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"

        let loopback = InterfaceRelay(interface: "lo0") { ($0, $1) }
        let answer = await call(try await loopback.start(), connect, then: "ping")
        #expect(answer == "HTTP/1.1 200 Connection Established\r\n\r\npongbye")
        #expect(server.callers == 1)
        await loopback.stop()

        // The system would reach the same address through loopback. The setting must not allow that.
        for name in [try otherInterface(), "nosuch0"] {
            let relay = InterfaceRelay(interface: name) { ($0, $1) }
            let refused = await call(try await relay.start(), connect, then: "ping")
            #expect(refused.hasPrefix("HTTP/1.1 50"), "\(refused)")
            await relay.stop()
        }
        #expect(server.callers == 1)
    }

    /// The TV may hang up right after its answer, and then its connection is closed before the last
    /// bytes went on to our side. They must still arrive.
    @Test func theEndOfAnAnswerIsNeverLost() async throws {
        let server = try Echo()
        defer { server.stop() }
        let connect = "CONNECT 127.0.0.1:\(server.port) HTTP/1.1\r\n\r\n"
        let relay = InterfaceRelay(interface: "lo0") { ($0, $1) }
        let port = try await relay.start()
        let established = "HTTP/1.1 200 Connection Established\r\n\r\n"
        for _ in 0..<40 {
            try #require(await call(port, connect, then: "ping") == established + "pongbye")
            let long = await call(port, connect, then: "long")
            try #require(long == established + String(repeating: "x", count: Echo.long) + "bye", "\(long.utf8.count)")
        }
        await relay.stop()
    }

    /// Giving up on the TV's side must not cut off the answer that says so.
    @Test func aRefusedCallAlwaysGetsItsAnswer() async throws {
        // Loopback has no way to this address, so the dial fails or waits.
        let relay = InterfaceRelay(interface: "lo0") { _, _ in ("192.0.2.1", 9) }
        let port = try await relay.start()
        for round in 0..<200 {
            let answer = await call(port, "CONNECT 192.0.2.1:9 HTTP/1.1\r\n\r\n")
            try #require(answer == "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "\(round): \(answer)")
        }
        await relay.stop()

        // An interface without a way there says so more than once, and many calls make it say it late.
        let other = InterfaceRelay(interface: try otherInterface()) { _, _ in ("127.0.0.1", 9) }
        let otherPort = try await other.start()
        for round in 0..<40 {
            let answers = await withTaskGroup(of: String.self, returning: [String].self) { calls in
                for _ in 0..<30 { calls.addTask { await call(otherPort, "CONNECT 192.0.2.1:9 HTTP/1.1\r\n\r\n") } }
                return await calls.reduce(into: []) { $0.append($1) }
            }
            try #require(answers.allSatisfy { $0.hasPrefix("HTTP/1.1 502 ") }, "\(round): \(Set(answers))")
        }
        await other.stop()
    }

    @Test func relayReachesNothingButATV() async throws {
        let server = try Echo()
        defer { server.stop() }
        let relay = InterfaceRelay(interface: "lo0")
        let port = try await relay.start()
        #expect(try await relay.start() == port, "one relay for the whole service")
        for target in ["127.0.0.1:\(server.port)", "192.0.2.1:7345", "10.0.0.7:22"] {
            #expect(await call(port, "CONNECT \(target) HTTP/1.1\r\n\r\n").hasPrefix("HTTP/1.1 403"), "\(target)")
        }
        for request in ["GET http://10.0.0.7:7345/ HTTP/1.1\r\n\r\n", "CONNECT tv.example.test:7345 HTTP/1.1\r\n\r\n",
                        "CONNECT 10.0.0.7:7345 HTTP/1.1\r\n\r\nearly"] {
            #expect(await call(port, request).hasPrefix("HTTP/1.1 400"), "\(request)")
        }
        #expect(server.callers == 0)
        await relay.stop()
    }

    @Test func transportsUseTheRelayOnlyWhenTheyHaveOne() throws {
        #expect(PinnedTransport.configuration().connectionProxyDictionary?.isEmpty == true)
        let proxy = try #require(PinnedTransport.configuration(relay: 4242).connectionProxyDictionary)
        #expect(proxy[kCFNetworkProxiesHTTPSEnable as String] as? Int == 1)
        #expect(proxy[kCFNetworkProxiesHTTPSProxy as String] as? String == "127.0.0.1")
        #expect(proxy[kCFNetworkProxiesHTTPSPort as String] as? Int == 4242)
        let address = [10, 0, 0, 7].map(String.init).joined(separator: ".")
        let endpoint = try PairingEndpoint(address: address, port: 7345, pin: Data(repeating: 7, count: 32), relay: 4242)
        #expect(endpoint.relay == 4242)
    }
}

/// Any interface of this Mac except loopback.
private func otherInterface() throws -> String {
    var list: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&list) == 0 else { throw PairingFailure.unavailable }
    defer { freeifaddrs(list) }
    var names: [String] = []
    var next = list
    while let entry = next {
        names.append(String(cString: entry.pointee.ifa_name))
        next = entry.pointee.ifa_next
    }
    return try #require(names.first { $0.hasPrefix("en") })
}
