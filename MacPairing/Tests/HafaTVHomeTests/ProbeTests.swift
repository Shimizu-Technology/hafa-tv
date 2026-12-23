import Darwin
import Foundation
import Testing
@testable import HafaTVHome
@testable import HafaTVPairing

// MARK: - Test Doubles

@MainActor
private final class ScriptedTerminal: ProbeTerminal {
    private var queue: [String?]
    private(set) var output = ""
    private(set) var prompts: [String] = []
    var onPrompt: ((String, Int) -> String?)?
    var onWrite: ((String) -> Void)?

    init(_ responses: [String?] = []) {
        self.queue = responses
    }

    func write(_ text: String) {
        output += text
        onWrite?(text)
    }

    func readLine(prompt: String) async -> String? {
        prompts.append(prompt)
        if let hook = onPrompt, let value = hook(prompt, prompts.count) {
            return value
        }
        guard !queue.isEmpty else { return nil }
        return queue.removeFirst()
    }
}

@MainActor
private final class MockProbeServer: ProbeTestServer {
    private(set) var startCalls: [ProbeServerMode] = []
    private(set) var switchCalls = 0
    private(set) var stopCalls = 0
    private(set) var isRunning = false
    var metricsToReturn: ProbeServerMetrics

    init(metrics: ProbeServerMetrics? = nil) {
        if let metrics {
            self.metricsToReturn = metrics
        } else {
            var m = ProbeServerMetrics()
            m.tvLoaded = true
            m.userAgent = "SyntheticTV/66.0"
            m.rttMs = 2.0
            m.capabilities = ProbeCapabilities(eventSource: true, sseConnected: true,
                                               canvas: true, svg: true, fetch: true,
                                               requestAnimationFrame: true)
            m.remoteKeys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter", "Back"]
            m.sse = ProbeDrawModeMetrics(batchesSent: 5, batchesDrawn: 5, missingPieces: 0,
                                         sequenceGapsReported: 0, medianDelayMs: 18.0, p95DelayMs: 24.0,
                                         maxDelayMs: 26.0, medianRawAckMs: 19.0, frames: 5,
                                         slowFramesOver34ms: 0, medianFrameMs: 16.5, p95FrameMs: 17.0,
                                         maxFrameMs: 17.2)
            m.fetchLoop = ProbeDrawModeMetrics(batchesSent: 5, batchesDrawn: 5, missingPieces: 0,
                                               sequenceGapsReported: 0, medianDelayMs: 65.0, p95DelayMs: 92.0,
                                               maxDelayMs: 95.0, medianRawAckMs: 66.0, frames: 5,
                                               slowFramesOver34ms: 0, medianFrameMs: 16.6, p95FrameMs: 17.1,
                                               maxFrameMs: 17.4)
            self.metricsToReturn = m
        }
    }

    func start(mode: ProbeServerMode) async throws -> ProbeServerStartInfo {
        startCalls.append(mode)
        isRunning = true
        return ProbeServerStartInfo(
            port: 8758,
            tvUrl: "https://placeholder.shimizu-technology.com:8758/",
            phoneUrl: mode == .handoff ? "https://placeholder.shimizu-technology.com:8758/phone/0123456789abcdef0123456789abcdef" : nil
        )
    }

    func switchToPoll() async throws { switchCalls += 1 }
    func snapshot() async -> ProbeServerMetrics { metricsToReturn }
    func stop() async -> ProbeServerMetrics {
        if isRunning { stopCalls += 1 }
        isRunning = false
        return metricsToReturn
    }
}

private func makeTempDir() throws -> URL {
    let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("hafatv-probe-test-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o700])
    return url
}

private func fileMode(_ path: String) throws -> mode_t {
    var st = stat()
    guard lstat(path, &st) == 0 else { throw PairingFailure.storageUnavailable }
    return st.st_mode & 0o7777
}

private let allStepCodes = ["1", "2", "3", "4", "5", "6", "G1", "G2", "8", "8b", "9", "7"]

/// Complete answer queue for all 12 steps in design-4c-session.md order:
/// 1, 2, 3, 4, 5 (Disney+, Hulu, Peacock, Netflix), 6, G1, G2, 8, 8b, 9, optional 7.
private func makeFullSessionInputs(answer: String = "y") -> [String?] {
    [
        // Step 1: ready, personSees(1=Hafa TV), answer
        "", "1", answer,
        // Step 2: ready, loading enter + sees(4), menu enter + sees(4), playing enter + sees(4), answer
        "", "", "4", "", "4", "", "4", answer,
        // Step 3: ready, sees(3=the app), answer
        "", "3", answer,
        // Step 4: ready, video playing enter, sees after 60s(3), sees after Return(1), answer
        "", "", "3", "1", answer,
        // Step 5: ready, then Disney+, Hulu, Peacock, Netflix (ready, sees(3), answer each)
        "",
        "", "3", answer,
        "", "3", answer,
        "", "3", answer,
        "", "3", answer,
        // Step 6: ready, sees(1=Hafa TV), answer
        "", "1", answer,
        // Step G1: ready, glyphs y, done SSE, done fetch, sees after Home(1), answer
        "", "y", "", "", "1", answer,
        // Step G2: ready, on Vizio Home enter, sees after Home(1), answer
        "", "", "1", answer,
        // Step 8: ready, Jellyfin playing enter, sees(1=Hafa TV), answer
        "", "", "1", answer,
        // Step 8b: ready, press OK on Jellyfin -> Enter AT ONCE, sees after 15 s(3), answer
        "", "", "3", answer,
        // Step 9: ready, sees(2=Vizio Home), answer
        "", "2", answer,
        // Step 7 (optional, last): ready, fromHafaTV enter + sees(4) + answer, fromYouTube enter + sees(4) + answer
        "", "", "4", answer, "", "4", answer
    ]
}

@MainActor
private func wireStandardTransitions(_ tv: FakeProbeTV, terminal: ScriptedTerminal) {
    var armedStep9 = false
    terminal.onWrite = { text in
        if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") || prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("Hafa TV is on screen") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        } else if prompt.contains("done scribbling in Phase 2") {
            tv.simulateHomePress()
        } else if !armedStep9 && prompt.contains("Ready?") && terminal.output.contains("Step 9 [") {
            armedStep9 = true
            let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                         exactMatch: false, slotMatch: false,
                                         shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                         messageKind: "none", personSees: nil)
            let boot = ProbeReadingRecord(elapsedMs: 25, readingClass: "bootHome", recordedApp: nil,
                                          exactMatch: false, slotMatch: true,
                                          shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                          messageKind: "other", personSees: nil)
            tv.enqueueReadings([off, boot])
            tv.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
        }
        return nil
    }
}

// MARK: - Command, Preflight, Target, Fingerprint & Journal Tests

@Test func probeCommandParsingAndValidation() throws {
    #expect(try Command(["probe", "--rehearse"]) == .probe(outDir: nil, rehearse: true))
    #expect(try Command(["probe", "--out", "/tmp/probe"]) == .probe(outDir: "/tmp/probe", rehearse: false))
    #expect(try Command(["probe", "--rehearse", "--out", "/tmp/probe"]) == .probe(outDir: "/tmp/probe", rehearse: true))
    #expect(try Command(["probe", "--out", "/tmp/probe", "--rehearse"]) == .probe(outDir: "/tmp/probe", rehearse: true))
    for bad in [["probe"], ["probe", "--out"], ["probe", "--out", "relative/dir"],
                ["probe", "--rehearse", "--rehearse"], ["probe", "--unknown"],
                ["probe", "--out", "/a", "--out", "/b"]] {
        #expect(throws: HomeError.self) { try Command(bad) }
    }
    for badPort in [nil, 0, 80, 1023, 8753, 8754, 8755, 8756, 65536] {
        #expect(throws: HomeError.self) { try ProbePreflight.validateProbePort(badPort) }
    }
    #expect(try ProbePreflight.validateProbePort(8758) == 8758)
}

@Test func probeWebTargetAndEndpointAllowlist() throws {
    let jelly = try ProbeWebTarget.jellyfin(localAddress: "10.0.0.10")
    #expect(jelly.message == "http://10.0.0.10:8753/web/index.html")
    let testPage = try ProbeWebTarget.testPage(host: "placeholder.shimizu-technology.com", port: 8758)
    #expect(testPage.message == "https://placeholder.shimizu-technology.com:8758/")

    #expect(throws: PairingFailure.unavailable) { try ProbeWebTarget.jellyfin(localAddress: "192.0.2.1") }
    #expect(throws: PairingFailure.unavailable) { try ProbeWebTarget.testPage(host: "localhost", port: 8758) }
    for forbidden in [8753, 8754, 8755, 8756, 80] {
        #expect(throws: PairingFailure.unavailable) {
            try ProbeWebTarget.testPage(host: "placeholder.shimizu-technology.com", port: forbidden)
        }
    }

    let pin = Data(repeating: 3, count: 32)
    let token = try PairingToken(bytes: Data("synthetic".utf8))
    let plain = try PairingEndpoint(address: "10.0.0.20", port: 7345, pin: pin)
    #expect(throws: PairingFailure.unavailable) {
        try plain.build(.init(path: "/app/launch", body: try jelly.body(), token: token))
    }
    let configured = try plain.withProbeTargets([jelly, testPage])
    let req1 = try configured.build(.init(path: "/app/launch", body: try jelly.body(), token: token))
    let req2 = try configured.build(.init(path: "/app/launch", body: try testPage.body(), token: token))
    #expect(req1.httpMethod == "PUT" && req2.httpMethod == "PUT")
    let otherTarget = try ProbeWebTarget.testPage(host: "placeholder.shimizu-technology.com", port: 8759)
    #expect(throws: PairingFailure.unavailable) {
        try configured.build(.init(path: "/app/launch", body: try otherTarget.body(), token: token))
    }
}

@Test func detailedReadingFingerprintDetectsMessageDriftWhileHoldingSlot() throws {
    let target = try Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 1, count: 32))
    let runtime = try VizioAppIdentifier(appID: "17", namespace: 4)
    let yt = try VizioAppIdentifier(appID: "1", namespace: 5)
    let mapping = try VerifiedNativeAppMapping(firmware: "syn", launch: yt, readback: [yt])
    let registry = try VerifiedNativeAppRegistry(target: target, firmware: "syn", runtime: [runtime], mappings: [.youtube: mapping])

    let idle = Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"1","NAME_SPACE":5,"MESSAGE":""}}}"#.utf8)
    let playing = Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"APP_ID":"1","NAME_SPACE":5,"MESSAGE":"video=abc123"}}}"#.utf8)
    let d1 = PanelReader.decodeDetailed(inputName: "SMARTCAST", appData: idle)
    let d2 = PanelReader.decodeDetailed(inputName: "SMARTCAST", appData: playing)
    #expect(d1.shortFingerprint != d2.shortFingerprint)
    #expect(d1.slotShortFingerprint == d2.slotShortFingerprint)

    let c1 = classifyDetailed(d1, elapsedMs: 0, registry: registry, home: nil,
                              launcherURL: "https://placeholder.shimizu-technology.com:8754/",
                              jellyfinURL: "http://10.0.0.10:8753/web/index.html",
                              probePageURL: "https://placeholder.shimizu-technology.com:8758/")
    let c2 = classifyDetailed(d2, elapsedMs: 500, registry: registry, home: nil,
                              launcherURL: "https://placeholder.shimizu-technology.com:8754/",
                              jellyfinURL: "http://10.0.0.10:8753/web/index.html",
                              probePageURL: "https://placeholder.shimizu-technology.com:8758/")
    #expect(c1.readingClass == "recordedApp" && c1.recordedApp == "YouTube" && c1.exactMatch)
    #expect(c2.readingClass == "recordedApp" && c2.recordedApp == "YouTube" && !c2.exactMatch && c2.slotMatch)
}

@Test func unfinishedJournalDetectionCatchesRecoveryPreviousAndCorruptFiles() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    #expect(!Configuration.hasUnfinishedJournal(in: dir.path))

    let sup = dir.appendingPathComponent("Library/Application Support/Hafa TV/Supervised")
    try FileManager.default.createDirectory(at: sup, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
    let rec = sup.appendingPathComponent("recovery.json")
    try Data(#"{"v":1,"unresolved":null}"#.utf8).write(to: rec)
    #expect(!Configuration.hasUnfinishedJournal(in: dir.path))

    try Data(#"{"v":1,"unresolved":{"attempt":"a1","kind":"start","target":"launcher","reason":"pending"}}"#.utf8).write(to: rec)
    #expect(Configuration.hasUnfinishedJournal(in: dir.path))

    try Data(#"{"v":1,"unresolved":null}"#.utf8).write(to: rec)
    try Data("corrupt".utf8).write(to: sup.appendingPathComponent("recovery.previous"))
    #expect(Configuration.hasUnfinishedJournal(in: dir.path))
    try FileManager.default.removeItem(at: sup.appendingPathComponent("recovery.previous"))

    try Data(#"{"state":"sending"}"#.utf8).write(to: dir.appendingPathComponent("Action.json"))
    #expect(Configuration.hasUnfinishedJournal(in: dir.path))
}

@MainActor
@Test func hostFeedIgnoresProbeHandoffNoticeWithoutBreakingRevisions() {
    let feed = HostFeed()
    feed.consume(.line(Data(#"{"revision":1,"state":"active"}"#.utf8)))
    #expect(!feed.failed && !feed.probeHandoffSent)
    feed.consume(.line(Data(#"{"notice":"probeHandoffSent"}"#.utf8)))
    #expect(!feed.failed && feed.probeHandoffSent)
    feed.consume(.line(Data(#"{"revision":2,"state":"pageEnded"}"#.utf8)))
    #expect(!feed.failed && feed.event?.state == .pageEnded)
}

// MARK: - Full Rehearsal, Return via Vizio Home, Connection Check, Screen Pairing, Order & 0600

@MainActor
@Test func fullRehearsalPassesEveryStepUsesRecordedHomeReturnAndNeverSendsTwice() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y"))
    wireStandardTransitions(tv, terminal: terminal)

    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true },
        checkUnfinishedAction: { false }
    )

    let record = try await runner.run()
    #expect(record.outcome == "completed")
    #expect(record.steps.map(\.stepCode) == allStepCodes)
    #expect(record.steps.allSatisfy { $0.status == "completed" })
    #expect(try fileMode(recorder.fileURL.path) == 0o600)
    #expect(!server.isRunning)
    #expect(tv.isAutoReturnPaused == true)

    // Step 2 recorded all three screen observations (loading, menu, playing) paired with personSees
    let s2 = try #require(record.steps.first(where: { $0.id == "step2" }))
    #expect(s2.attempts[0].screenObservations?.map(\.phase) == ["loading", "menu", "playing"])
    #expect(s2.attempts[0].screenObservations?.allSatisfy { $0.personSees == "Jellyfin" } == true)

    // Step 4 sent recorded Vizio Home, then unpaused for automatic return
    let s4 = try #require(record.steps.first(where: { $0.id == "step4" }))
    #expect(s4.attempts[0].actionSent == "home")
    #expect(s4.attempts[0].homeBroughtHafaTVBack == true)

    // Step 5 order is Disney+, Hulu, Peacock, Netflix (Spotify never sent)
    let s5 = try #require(record.steps.first(where: { $0.id == "step5" }))
    #expect(s5.attempts.compactMap(\.subLabel) == ["Disney+", "Hulu", "Peacock", "Netflix"])
    #expect(!tv.sentActions.contains("native:Spotify"))

    // Step 6 returned from Netflix (the last opened app in Step 5!)
    let s6 = try #require(record.steps.first(where: { $0.id == "step6" }))
    #expect(s6.attempts[0].subLabel == "Netflix")
    #expect(s6.attempts[0].actionSent == "home")

    // Step G2 observed exact testPage reading and Home brought Hafa TV back
    let sG2 = try #require(record.steps.first(where: { $0.id == "stepG2" }))
    #expect(sG2.attempts[0].readingOnTestPage?.readingClass == "testPage")
    #expect(sG2.attempts[0].exactMatch == true)
    #expect(sG2.attempts[0].homeBroughtHafaTVBack == true)

    // Step 8b sent YouTube immediately after Jellyfin OK and verified 15 s hold
    let s8b = try #require(record.steps.first(where: { $0.id == "step8b" }))
    #expect(s8b.attempts[0].actionSent == "YouTube")
    #expect(s8b.attempts[0].exactMatch == true)

    // Exact single-send discipline: 3 Return sends via recorded Home (Steps 4, 6, 8)
    #expect(tv.sentActions.filter { $0 == "home" }.count == 3)
    #expect(tv.sentActions.filter { $0 == "native:Disney+" }.count == 1)
    #expect(tv.sentActions.filter { $0 == "native:Hulu" }.count == 1)
    #expect(tv.sentActions.filter { $0 == "native:Peacock" }.count == 1)
    #expect(tv.sentActions.filter { $0 == "native:Netflix" }.count == 1)
    #expect(tv.sentActions.filter { $0 == "native:YouTube" }.count == 3) // Step 3 + Step 8b + Step 9
    #expect(tv.sentActions.filter { $0 == "jellyfinDirect" }.count == 2) // Step 7a + Step 7b

    let summary = try #require(record.summary)
    #expect(summary.phoneApps == ["YouTube", "Disney+", "Hulu", "Peacock", "Netflix"])
    #expect(summary.confirmationWindowSeconds == 10)
    #expect(summary.returnFromAppsOffered == true)
    #expect(summary.returnFromJellyfinOffered == true)
}

@MainActor
@Test func clockAt22MinutesStopsStartingNewStepsAndMarksRemainingNotProven() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    var fakeTime: TimeInterval = 1000
    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y"))
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Did Hafa TV stay on screen") {
            // Advance past 22 minutes right at the end of Step 1
            fakeTime += 22 * 60 + 5
        }
        return nil
    }

    var t = ProbeTiming.fastTest
    t.clockWarnSeconds = 22 * 60
    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: t, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        sessionClock: { fakeTime }
    )
    let record = try await runner.run()
    #expect(record.outcome == "stoppedAt22Min")
    #expect(record.stopReason == "clock22Min")
    #expect(record.steps.first(where: { $0.id == "step1" })?.status == "completed")
    // All remaining 11 steps were NOT started and count as notProven (never pass)
    let unrun = record.steps.filter { $0.id != "step1" }
    #expect(unrun.count == 11)
    #expect(unrun.allSatisfy { $0.status == "notProven" })
    let summary = try #require(record.summary)
    #expect(summary.phoneApps.isEmpty)
    #expect(summary.returnFromAppsOffered == false)
    #expect(summary.returnFromJellyfinOffered == false)
}

@MainActor
@Test func stopRuleTriggersImmediatelyWhenHomeFailsTwice() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    var b = FakeProbeTV.Behavior()
    b.homeReturnWorks = false
    let tv = FakeProbeTV(behavior: b)
    let server = MockProbeServer()
    // Run Steps 1, 2, 3, then Step 4 Return fails (failure #1) -> recovery to Hafa TV fails (failure #2) -> stops at once!
    let terminal = ScriptedTerminal([
        "", "1", "y",                       // Step 1
        "", "", "4", "", "4", "", "4", "y", // Step 2
        "", "3", "y",                       // Step 3
        "", "", "3", "2", "n"               // Step 4: Return fails (#1), person says n -> recover Home fails (#2) -> STOP!
    ])
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Jellyfin is loading") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        }
        return nil
    }
    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let record = try await runner.run()
    #expect(record.outcome == "stoppedHomeReturnFailed")
    #expect(record.stopReason == "homeReturnFailedTwice")
    // Step 5 and beyond never ran
    #expect(record.steps.first(where: { $0.id == "step5" })?.status == "notProven")
}

@MainActor
@Test func answersNoRepeatSkipAndStopPreserveRecordingsAndMarkNotProven() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal([
        "", "1", "r", "1", "n", // Step 1: run, repeat, then n
        "s",                    // Step 2: skip (-> notProven)
        "", "3", "n",           // Step 3: run, answer n
        "q"                     // Step 4: stop
    ])
    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let record = try await runner.run()
    #expect(record.outcome == "stopped")
    #expect(record.steps.first(where: { $0.id == "step1" })?.attempts.count == 2)
    #expect(record.steps.first(where: { $0.id == "step2" })?.status == "notProven")
    #expect(record.steps.first(where: { $0.id == "step3" })?.attempts[0].personAnswer == "n")
    #expect(record.steps.first(where: { $0.id == "step4" })?.status == "aborted")
    #expect(record.steps.first(where: { $0.id == "step5" })?.status == "notProven")
    #expect(tv.sentActions == ["native:YouTube"])
    #expect(try fileMode(recorder.fileURL.path) == 0o600)
}

// MARK: - Startup Refusal Tests

@MainActor
@Test func refusesToStartWhenNormalServiceRunningOrTVOffOrActionUnfinished() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    do {
        let tv = FakeProbeTV()
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: ScriptedTerminal([]),
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: false,
            checkNormalServiceStopped: { false }, checkUnfinishedAction: { false }
        )
        await #expect(throws: HomeError.serviceRunning) { _ = try await runner.run() }
        #expect(tv.sentActions.isEmpty)
    }

    do {
        let tv = FakeProbeTV()
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: ScriptedTerminal([]),
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: false,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { true }
        )
        await #expect(throws: HomeError.unfinishedAction) { _ = try await runner.run() }
        #expect(tv.sentActions.isEmpty)
    }

    for badClass in ["off", "otherInput"] {
        var b = FakeProbeTV.Behavior()
        b.initialClass = badClass
        let tv = FakeProbeTV(behavior: b)
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: ScriptedTerminal([]),
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: false,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
        )
        await #expect(throws: HomeError.tvOff) { _ = try await runner.run() }
        #expect(tv.sentActions.isEmpty)
    }
}

// MARK: - Negative Tests at Every Step: Ctrl-C, Connection Drop, TV Off, Other Input, Changing App

@MainActor
@Test(arguments: allStepCodes)
func ctrlCAtEveryStepStopsCleanlyClosesServerAndSavesProgress(cancelAtCode: String) async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y"))
    var taskToCancel: Task<ProbeRecord, Error>?
    let marker = "Step \(cancelAtCode) ["
    var cancelled = false

    var armedStep9 = false
    terminal.onPrompt = { prompt, _ in
        if !cancelled && terminal.output.contains(marker) {
            cancelled = true
            taskToCancel?.cancel()
            return nil
        }
        if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") || prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("Hafa TV is on screen") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        } else if prompt.contains("done scribbling in Phase 2") {
            tv.simulateHomePress()
        } else if !armedStep9 && prompt.contains("Ready?") && terminal.output.contains("Step 9 [") {
            armedStep9 = true
            let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                         exactMatch: false, slotMatch: false,
                                         shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                         messageKind: "none", personSees: nil)
            let boot = ProbeReadingRecord(elapsedMs: 25, readingClass: "bootHome", recordedApp: nil,
                                          exactMatch: false, slotMatch: true,
                                          shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                          messageKind: "other", personSees: nil)
            tv.enqueueReadings([off, boot])
            tv.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
        }
        return nil
    }

    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        onRehearsalServerReady: { mode, _ in
            if mode == .launch { tv.simulateHomePress() }
        }
    )

    let task = Task { @MainActor in try await runner.run() }
    taskToCancel = task
    let record = try await task.value

    #expect(record.outcome == "cancelled" || record.outcome == "stopped")
    #expect(!server.isRunning)
    #expect(tv.isAutoReturnPaused == true)
    #expect(try fileMode(recorder.fileURL.path) == 0o600)
    let expectedCompleted = allStepCodes.firstIndex(of: cancelAtCode)!
    let saved = try JSONDecoder().decode(ProbeRecord.self, from: Data(contentsOf: recorder.fileURL))
    #expect(saved.steps.filter { $0.status == "completed" }.count == expectedCompleted)
}

@MainActor
@Test(arguments: allStepCodes)
func connectionDropAtEveryStepStopsSafelyWithoutSecondSend(dropAtCode: String) async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y"))
    let marker = "Step \(dropAtCode) ["
    var dropped = false

    var armedStep9 = false
    terminal.onPrompt = { prompt, _ in
        if !dropped && terminal.output.contains(marker) && prompt.contains("Ready?") {
            dropped = true
            tv.failNextReadWithDrop()
        } else if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") || prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("Hafa TV is on screen") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        } else if prompt.contains("done scribbling in Phase 2") {
            tv.simulateHomePress()
        } else if !armedStep9 && prompt.contains("Ready?") && terminal.output.contains("Step 9 [") {
            armedStep9 = true
            let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                         exactMatch: false, slotMatch: false,
                                         shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                         messageKind: "none", personSees: nil)
            let boot = ProbeReadingRecord(elapsedMs: 25, readingClass: "bootHome", recordedApp: nil,
                                          exactMatch: false, slotMatch: true,
                                          shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                          messageKind: "other", personSees: nil)
            tv.enqueueReadings([off, boot])
            tv.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
        }
        return nil
    }

    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        onRehearsalServerReady: { mode, _ in
            if mode == .launch { tv.simulateHomePress() }
        }
    )

    let record = try await runner.run()
    #expect(record.outcome == "connectionLost")
    #expect(!server.isRunning)
    #expect(try fileMode(recorder.fileURL.path) == 0o600)
    let saved = try JSONDecoder().decode(ProbeRecord.self, from: Data(contentsOf: recorder.fileURL))
    #expect(saved.steps.first(where: { $0.stepCode == dropAtCode })?.status == "connectionLost")
}

@MainActor
@Test(arguments: allStepCodes.filter { $0 != "9" })
func tvGoingOffAtEveryStepPreventsSendAndRecordsOff(offAtCode: String) async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y") + ["q", "q", "q", "q"])
    let marker = "Step \(offAtCode) ["
    var turnedOff = false
    var headersAtFault = 0
    var sendsBeforeOff = 0
    var armedStep9 = false

    terminal.onPrompt = { prompt, _ in
        let headerCount = terminal.output.components(separatedBy: "------------------------------------------------------------------------").count
        if !turnedOff && terminal.output.contains(marker) && prompt.contains("Ready?") {
            turnedOff = true
            headersAtFault = headerCount
            sendsBeforeOff = tv.sentActions.count
            tv.setState(readingClass: "off", app: nil, exact: false, live: false)
        } else if turnedOff && prompt.contains("Ready?") && headerCount > headersAtFault {
            return "q"
        } else if turnedOff && prompt.contains("[y/n") {
            return "n"
        } else if !turnedOff && (prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") || prompt.contains("press Enter AT ONCE to send YouTube")) {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if !turnedOff && prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !turnedOff && prompt.contains("Hafa TV is on screen") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if !turnedOff && prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        } else if !turnedOff && prompt.contains("done scribbling in Phase 2") {
            tv.simulateHomePress()
        } else if !turnedOff && !armedStep9 && prompt.contains("Ready?") && terminal.output.contains("Step 9 [") {
            armedStep9 = true
            let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                         exactMatch: false, slotMatch: false,
                                         shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                         messageKind: "none", personSees: nil)
            let boot = ProbeReadingRecord(elapsedMs: 25, readingClass: "bootHome", recordedApp: nil,
                                          exactMatch: false, slotMatch: true,
                                          shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                          messageKind: "other", personSees: nil)
            tv.enqueueReadings([off, boot])
            tv.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
        }
        return nil
    }

    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        onRehearsalServerReady: { mode, _ in
            if mode == .launch && !turnedOff { tv.simulateHomePress() }
        }
    )

    let record = try await runner.run()
    #expect(!server.isRunning)
    #expect(tv.sentActions.count == sendsBeforeOff)
    let offStep = record.steps.first(where: { $0.stepCode == offAtCode })
    let sawOff = offStep?.attempts.contains { attempt in
        attempt.readings.contains(where: { $0.readingClass == "off" }) || attempt.note == "off" || attempt.note == "tvOff"
    }
    #expect(sawOff == true)
}

@MainActor
@Test(arguments: allStepCodes)
func tvChangingToOtherInputAtEveryStepPreventsSendAndRecordsChange(switchAtCode: String) async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y") + ["q", "q", "q", "q"])
    let marker = "Step \(switchAtCode) ["
    var switched = false
    var headersAtFault = 0
    var sendsBeforeSwitch = 0
    var armedStep9 = false

    terminal.onPrompt = { prompt, _ in
        let headerCount = terminal.output.components(separatedBy: "------------------------------------------------------------------------").count
        if !switched && terminal.output.contains(marker) && prompt.contains("Ready?") {
            switched = true
            headersAtFault = headerCount
            sendsBeforeSwitch = tv.sentActions.count
            if switchAtCode == "9" {
                let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                             exactMatch: false, slotMatch: false,
                                             shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                             messageKind: "none", personSees: nil)
                let hdmi = ProbeReadingRecord(elapsedMs: 25, readingClass: "otherInput", recordedApp: nil,
                                              exactMatch: false, slotMatch: false,
                                              shortFingerprint: "dddddddddddd", slotShortFingerprint: "dddddddddddd",
                                              messageKind: "none", personSees: nil)
                tv.enqueueReadings([off, hdmi])
            }
            tv.setState(readingClass: "otherInput", app: nil, exact: false, live: false)
        } else if switched && prompt.contains("Ready?") && headerCount > headersAtFault {
            return "q"
        } else if switched && prompt.contains("[y/n") {
            return "n"
        } else if !switched && (prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") || prompt.contains("press Enter AT ONCE to send YouTube")) {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if !switched && prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !switched && prompt.contains("Hafa TV is on screen") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if !switched && prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        } else if !switched && prompt.contains("done scribbling in Phase 2") {
            tv.simulateHomePress()
        } else if !switched && !armedStep9 && prompt.contains("Ready?") && terminal.output.contains("Step 9 [") {
            armedStep9 = true
            let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                         exactMatch: false, slotMatch: false,
                                         shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                         messageKind: "none", personSees: nil)
            let boot = ProbeReadingRecord(elapsedMs: 25, readingClass: "bootHome", recordedApp: nil,
                                          exactMatch: false, slotMatch: true,
                                          shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                          messageKind: "other", personSees: nil)
            tv.enqueueReadings([off, boot])
            tv.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
        }
        return nil
    }

    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        onRehearsalServerReady: { mode, _ in
            if mode == .launch && !switched { tv.simulateHomePress() }
        }
    )

    let record = try await runner.run()
    #expect(!server.isRunning)
    #expect(tv.sentActions.count == sendsBeforeSwitch)
    let changedStep = record.steps.first(where: { $0.stepCode == switchAtCode })
    let sawOther = changedStep?.attempts.contains { attempt in
        attempt.readings.contains(where: { $0.readingClass == "otherInput" }) || attempt.note == "otherInput"
    }
    #expect(sawOther == true)
}

@MainActor
@Test(arguments: allStepCodes)
func tvChangingAppAtEveryStepRecordsChangeWithoutFalseMatchOrDoubleSend(changeAtCode: String) async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y") + ["q", "q", "q", "q"])
    let marker = "Step \(changeAtCode) ["
    var changed = false
    var headersAtFault = 0
    var sendsAtStepStart = 0

    let unexpectedApp = ProbeReadingRecord(
        elapsedMs: 15, readingClass: "other", recordedApp: nil,
        exactMatch: false, slotMatch: false,
        shortFingerprint: "eeeeeeeeeeee", slotShortFingerprint: "eeeeeeeeeeee",
        messageKind: "other", personSees: nil
    )

    var armedStep9 = false
    terminal.onPrompt = { prompt, _ in
        let headerCount = terminal.output.components(separatedBy: "------------------------------------------------------------------------").count
        if !changed && terminal.output.contains(marker) && prompt.contains("Ready?") {
            changed = true
            headersAtFault = headerCount
            sendsAtStepStart = tv.sentActions.count
            tv.behavior.failApps = Set(NativeApp.allCases)
            if changeAtCode == "9" {
                let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                             exactMatch: false, slotMatch: false,
                                             shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                             messageKind: "none", personSees: nil)
                tv.enqueueReadings([off, unexpectedApp, unexpectedApp, unexpectedApp])
            } else {
                tv.enqueueReadings([unexpectedApp, unexpectedApp, unexpectedApp, unexpectedApp])
            }
            tv.setState(readingClass: "other", app: nil, exact: false, live: false)
        } else if changed && prompt.contains("Ready?") && headerCount > headersAtFault {
            return "q"
        } else if changed && prompt.contains("[y/n") {
            return "n"
        } else if !changed && (prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") || prompt.contains("press Enter AT ONCE to send YouTube")) {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if !changed && prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !changed && prompt.contains("Hafa TV is on screen") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if !changed && prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        } else if !changed && prompt.contains("done scribbling in Phase 2") {
            tv.simulateHomePress()
        } else if !changed && !armedStep9 && prompt.contains("Ready?") && terminal.output.contains("Step 9 [") {
            armedStep9 = true
            let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                         exactMatch: false, slotMatch: false,
                                         shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                         messageKind: "none", personSees: nil)
            let boot = ProbeReadingRecord(elapsedMs: 25, readingClass: "bootHome", recordedApp: nil,
                                          exactMatch: false, slotMatch: true,
                                          shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                          messageKind: "other", personSees: nil)
            tv.enqueueReadings([off, boot])
            tv.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
        }
        return nil
    }

    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        onRehearsalServerReady: { mode, _ in
            if mode == .launch && !changed { tv.simulateHomePress() }
        }
    )

    let record = try await runner.run()
    #expect(!server.isRunning)
    let affected = record.steps.first(where: { $0.stepCode == changeAtCode })
    let sawChanged = affected?.attempts.contains { attempt in
        attempt.readings.contains(where: { $0.readingClass == "other" })
    }
    #expect(sawChanged == true)
    let maxExpectedSends = changeAtCode == "5" ? 5 : changeAtCode == "7" ? 2 : 2
    #expect(tv.sentActions.count - sendsAtStepStart <= maxExpectedSends)
}

@MainActor
@Test func failedAppGetsOneSendYoutubeDriftLoosensNothingAndWordingMatchesSessionDesign() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    var b = FakeProbeTV.Behavior()
    b.failApps = [.hulu]
    b.youtubePlaybackChangesMessage = true
    let tv = FakeProbeTV(behavior: b)
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y"))
    wireStandardTransitions(tv, terminal: terminal)

    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        onRehearsalServerReady: { mode, _ in
            if mode == .launch { tv.simulateHomePress() }
        }
    )
    let record = try await runner.run()
    #expect(tv.sentActions.filter { $0 == "native:Hulu" }.count == 1)
    let summary = try #require(record.summary)
    #expect(!summary.phoneApps.contains("Hulu"))
    #expect(summary.phoneApps == ["YouTube", "Disney+", "Peacock", "Netflix"])

    // Step 4: changing YouTube reading is recorded only and loosens nothing
    let s4Decision = summary.decisions.first(where: { $0.question.contains("Step 4") })
    #expect(s4Decision?.decision.contains("loosens nothing") == true)
    // Step 9: new power-on wording
    let s9Decision = summary.decisions.first(where: { $0.question.contains("Step 9") })
    #expect(s9Decision?.decision.contains("The TV just turned on. Try again in a moment, or tap Return to Hafa TV.") == true)
    // Step 7: direct Jellyfin didn't report itself -> stays off phones
    let s7Decision = summary.decisions.first(where: { $0.question.contains("Step 7") })
    #expect(s7Decision?.decision.contains("Open Jellyfin with the TV remote") == true)
}

@MainActor
@Test func step6AsksPersonToOpenYouTubeWithRemoteWhenNoAppOpenedInStep5() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    // Skip steps 1..4, skip Step 5 (so lastOpenedStep5App == nil), run Step 6 (must prompt to open YouTube with remote!), then quit
    let terminal = ScriptedTerminal([
        "s", "s", "s", "s", "s", // Steps 1..5 skipped -> no app opened in Step 5
        "", "", "1", "y",        // Step 6: ready, opened YouTube with remote enter, sees(1=Hafa TV), answer y
        "q"                      // Step G1: stop
    ])
    var sawYouTubePrepPrompt = false
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("open YouTube with the TV remote first") {
            sawYouTubePrepPrompt = true
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        }
        return nil
    }
    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let record = try await runner.run()
    #expect(sawYouTubePrepPrompt == true)
    let s6 = try #require(record.steps.first(where: { $0.id == "step6" }))
    #expect(s6.status == "completed")
    #expect(s6.attempts[0].subLabel == "YouTube(remote)")
}

@Test func probeRecorderRefusesWorldReadableDirectoryAndSymlink() throws {
    let base = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: base) }
    let wide = base.appendingPathComponent("wide")
    try FileManager.default.createDirectory(at: wide, withIntermediateDirectories: false,
                                            attributes: [.posixPermissions: 0o755])
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: wide.path)
    #expect(throws: (any Error).self) { _ = try ProbeRecorder(outDir: wide.path) }

    let link = base.appendingPathComponent("link")
    try FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: base.path)
    #expect(throws: (any Error).self) { _ = try ProbeRecorder(outDir: link.path) }
}
