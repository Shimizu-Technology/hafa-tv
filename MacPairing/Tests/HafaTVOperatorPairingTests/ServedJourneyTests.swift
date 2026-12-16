import Foundation
@testable import HafaTVOperator
import HafaTVPairing
import Testing
@testable import HafaTVOperatorPairing

/// Opt in with HAFATV_E2E_NODE set to an absolute path to Node 22.13 or later.
/// The combined journey's real PairingModel, OperatorSession and HostProcess reach a
/// child whose TV page is the actual served page, home.cjs and grid.cjs from gridHandler.
/// The page and frontend are in-memory fakes. No socket, TV or Jellyfin server is used.
@Suite(.enabled(if: journeyNode != nil, "Set HAFATV_E2E_NODE to an absolute Node 22.13+ path"))
struct ServedJourneyTests {
    @Test(.timeLimit(.minutes(1))) @MainActor
    func oneStartAndTwoManualRelaunchesOpenThreeServedPages() async throws {
        try await withJourney(fixture: "served-journey") { journey in
            try await journey.verify(expecting: ["search", "inspect", "resume"])
            let session = try #require(journey.model.rehearsal)
            #expect(session.phase == .stopped && journey.children.all.isEmpty)

            try journey.start(session)
            let host = try #require(journey.children.latest)
            for cycle in 1...3 {
                if cycle > 1 {
                    try #require(session.allows(.relaunch))
                    session.perform(.relaunch)
                    session.perform(.relaunch)
                }
                // Signed focus, explicit Match, one served OK and a timely local confirmation.
                try await journey.verifiedCycle(session, host: host, call: cycle)
            }
            #expect(journey.children.all.count == 1)
            let opens = host.writes.map(\.action).filter { $0 == "start" || $0 == "relaunch" }
            #expect(opens == ["start", "relaunch", "relaunch"])
            #expect(host.writes.filter { $0.action == "match" }.count == 3)
            #expect(host.writes.filter { $0.action == "confirmJellyfin" }.count == 3)
            #expect(host.resultWrites.map(\.action) == Array(repeating: "launchAccepted", count: 3))
            #expect(host.events.filter { $0.state == .waiting }.count == 3)
            #expect(host.events.filter { $0.state == .confirmedJellyfin }.count == 3)
            #expect(!host.events.contains { $0.state == .warning || $0.state == .pageEnded })

            // No automatic retry after the third confirmed opening.
            try await Task.sleep(for: .milliseconds(400))
            #expect(journey.probe.calls == 3 && session.machine.state == .confirmedJellyfin)

            await journey.model.stop()
            #expect(session.phase == .stopped && session.notice == .stopped)
            try #require(await journeyUntil(JourneyRecorder.closeLimit) { host.closed })
            // Pages two and three each refused the previous page's signed choice.
            try host.expectWire(sameChildReplays: 2)
            #expect(try !journey.hasUnresolvedLaunch())
        }
    }
}
