import Foundation

/// Returns when `task` finishes or `limit` passes, whichever is first. Never waits for both:
/// a task that ignores cancellation keeps running, but the caller moves on.
package func firstOf(_ task: Task<Void, Never>, orAfter limit: Duration) async {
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

/// Resumes one continuation at most once, whichever side arrives first.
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
