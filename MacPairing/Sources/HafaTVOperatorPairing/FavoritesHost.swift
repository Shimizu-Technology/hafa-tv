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
    /// After a delivered Stop, how long close() lets the child end the session itself.
    static let stopDrain = Duration.seconds(8)
    private let duplex: SevenDuplexChannel
    private let native: NativeBridgeHost
    private let lock = NSLock()
    private var operatorReady = false
    private var closed = false
    private var failed = false
    private var nativeClean = false
    private var pending: [Data] = []
    private var startup: Task<AsyncStream<HostOutput>?, Never>?
    private var forwarding: Task<Void, Never>?
    private var stopSent = false
    private let ended: @Sendable (NativeBridgeEnd) -> Void

    /// `ended` runs once, when the native bridge has ended for any reason. Every end disconnects
    /// the coordinator, so the pairing owner must leave its verified state.
    init(configuration: HostConfiguration, coordinator: PairingCoordinator, context: FavoriteAppsContext,
         generation: Int, ended: @escaping @Sendable (NativeBridgeEnd) -> Void = { _ in }) {
        self.ended = ended
        duplex = SevenDuplexChannel(configuration: configuration)
        native = NativeBridgeHost(coordinator: coordinator, target: context.registry.target,
                                  registry: context.registry, generation: generation,
                                  channel: duplex.nativeChannel)
    }

    func launch() throws -> AsyncStream<HostOutput> {
        let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
        let opened = Task { [duplex, native, ended] () -> AsyncStream<HostOutput>? in
            do {
                do {
                    try await native.start()
                } catch {
                    ended(await native.ending ?? .failed)
                    throw error
                }
                Task {
                    await native.waitUntilStopped()
                    ended(await native.ending ?? .failed)
                }
                let operatorStream = try duplex.operatorChannel.launch()
                // Deliver every accepted line, including a Stop queued before the channel opened,
                // even when close() has already begun. close() waits for this step.
                let queued: [Data] = self.lock.withLock {
                    self.operatorReady = true
                    defer { self.pending.removeAll() }
                    return self.pending
                }
                for line in queued {
                    if duplex.operatorChannel.send(line) {
                        if Self.isStop(line) { self.lock.withLock { self.stopSent = true } }
                    } else {
                        self.lock.withLock { self.failed = true }
                    }
                }
                return operatorStream
            } catch {
                self.lock.withLock { self.failed = true }
                return nil
            }
        }
        let forward = Task {
            guard let operatorStream = await opened.value else {
                continuation.yield(.closed)
                continuation.finish()
                return
            }
            for await output in operatorStream { continuation.yield(output) }
            continuation.finish()
        }
        lock.withLock {
            startup = opened
            forwarding = forward
        }
        return stream
    }

    func send(_ line: Data) -> Bool {
        // A Stop withdraws native dispatch now, not when the child's own Stop arrives: a launch
        // still waiting for its window must not leave the Mac in between.
        if Self.isStop(line) { native.gate.revoke() }
        let ready: Bool? = lock.withLock {
            guard !closed, !failed else { return nil }
            if operatorReady { return true }
            guard pending.count < Self.pendingLimit else { return nil }
            pending.append(line)
            return false
        }
        switch ready {
        case true?:
            let sent = duplex.operatorChannel.send(line)
            if sent, Self.isStop(line) { lock.withLock { stopSent = true } }
            return sent
        case false?: return true
        case nil: return false
        }
    }

    func close() async {
        let opening: Task<AsyncStream<HostOutput>?, Never>? = lock.withLock {
            closed = true
            return startup
        }
        native.gate.revoke()
        // Let startup finish first, so an accepted Stop reaches the child instead of being dropped.
        // Startup is bounded: the bridge needs only the coordinator's answer and one write.
        _ = await opening?.value
        // A delivered Stop lets the child close its bridge and exit on its own, which a slow
        // machine may take a few seconds to do. Wait for that, bounded, before forcing anything.
        let (stopping, forward) = lock.withLock { (stopSent, forwarding) }
        if stopping, let forward { await Self.first(forward, orAfter: Self.stopDrain) }
        // The child's own Stop ends the native bridge first. The operator close waits up to the
        // handoff grace for that, then ends the process. A bridge still running is stopped here.
        await duplex.operatorChannel.close()
        await native.stop()
        await native.waitUntilStopped()
        let clean = await native.completedCleanly
        lock.withLock { nativeClean = clean }
    }

    /// Returns when `task` finishes or `limit` passes, whichever is first. Never waits for both.
    static func first(_ task: Task<Void, Never>, orAfter limit: Duration) async {
        let once = OnceResume()
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            once.set(continuation)
            let timer = Task {
                try? await Task.sleep(for: limit)
                once.resume()
            }
            Task {
                await task.value
                timer.cancel()
                once.resume()
            }
        }
    }

    private static func isStop(_ line: Data) -> Bool {
        (try? JSONSerialization.jsonObject(with: line) as? [String: Any])?["action"] as? String == "stop"
    }

    var exitedCleanly: Bool {
        lock.withLock { !failed && nativeClean } && duplex.exitedCleanly
    }
}

/// Resumes one continuation at most once.
final class OnceResume: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Never>?
    private var done = false

    func set(_ continuation: CheckedContinuation<Void, Never>) {
        let resumeNow = lock.withLock { () -> Bool in
            if done { return true }
            self.continuation = continuation
            return false
        }
        if resumeNow { continuation.resume() }
    }

    func resume() {
        let pending: CheckedContinuation<Void, Never>? = lock.withLock {
            guard !done else { return nil }
            done = true
            defer { continuation = nil }
            return continuation
        }
        pending?.resume()
    }
}
