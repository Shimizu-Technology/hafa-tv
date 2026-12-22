import Foundation
import HafaTVOperator
import HafaTVPairing

/// The operator's view of one seven-favorite child. A single Node process carries both the
/// native bridge and the operator vocabulary over one private pipe (SevenDuplexChannel).
/// Launch starts the process, sends the native ready line for the verified TV and only then
/// opens the operator channel, so `N ready` always precedes operator traffic. Until then at most
/// a few operator lines wait in memory. Any startup failure closes both channels and the
/// session sees a closed host that did not exit cleanly.
final class FavoritesHost: HostChannel, @unchecked Sendable {
    private static let pendingLimit = 4
    private let duplex: SevenDuplexChannel
    private let native: NativeBridgeHost
    private let lock = NSLock()
    private var operatorReady = false
    private var closed = false
    private var failed = false
    private var nativeClean = false
    private var pending: [Data] = []
    private var startup: Task<AsyncStream<HostOutput>?, Never>?

    init(configuration: HostConfiguration, coordinator: PairingCoordinator, context: FavoriteAppsContext,
         generation: Int) {
        duplex = SevenDuplexChannel(configuration: configuration)
        native = NativeBridgeHost(coordinator: coordinator, target: context.registry.target,
                                  registry: context.registry, generation: generation,
                                  channel: duplex.nativeChannel)
    }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        let opened = Task { [duplex, native] () -> AsyncStream<HostOutput>? in
            do {
                try await native.start()
                let operatorStream = try duplex.operatorChannel.launch()
                // Deliver every accepted line, including a Stop queued before the channel opened,
                // even when close() has already begun. close() waits for this step.
                let queued: [Data] = self.lock.withLock {
                    self.operatorReady = true
                    defer { self.pending.removeAll() }
                    return self.pending
                }
                for line in queued where !duplex.operatorChannel.send(line) {
                    self.lock.withLock { self.failed = true }
                }
                return operatorStream
            } catch {
                self.lock.withLock { self.failed = true }
                return nil
            }
        }
        lock.withLock { startup = opened }
        Task {
            guard let operatorStream = await opened.value else {
                continuation.yield(.closed)
                continuation.finish()
                return
            }
            for await output in operatorStream { continuation.yield(output) }
            continuation.finish()
        }
        return stream
    }

    func send(_ line: Data) -> Bool {
        let ready: Bool? = lock.withLock {
            guard !closed, !failed else { return nil }
            if operatorReady { return true }
            guard pending.count < Self.pendingLimit else { return nil }
            pending.append(line)
            return false
        }
        switch ready {
        case true?: return duplex.operatorChannel.send(line)
        case false?: return true
        case nil: return false
        }
    }

    func close() async {
        let opening: Task<AsyncStream<HostOutput>?, Never>? = lock.withLock {
            closed = true
            return startup
        }
        // Let startup finish first, so an accepted Stop reaches the child instead of being dropped.
        // Startup is bounded: the bridge needs only the coordinator's answer and one write.
        _ = await opening?.value
        // The child's own Stop ends the native bridge first. The operator close waits up to the
        // handoff grace for that, then ends the process. A bridge still running is stopped here.
        await duplex.operatorChannel.close()
        await native.stop()
        await native.waitUntilStopped()
        let clean = await native.completedCleanly
        lock.withLock { nativeClean = clean }
    }

    var exitedCleanly: Bool {
        lock.withLock { !failed && nativeClean } && duplex.exitedCleanly
    }
}
