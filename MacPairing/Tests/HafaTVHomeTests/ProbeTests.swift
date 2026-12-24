import Darwin
import Foundation
import Testing
@testable import HafaTVHome
@testable import HafaTVOperator
@testable import HafaTVOperatorPairing
@testable import HafaTVPairing

// MARK: - Test Doubles

@MainActor
private final class ScriptedTerminal: ProbeTerminal {
    private var queue: [String?]
    private(set) var output = ""
    private(set) var prompts: [String] = []
    var onPrompt: ((String, Int) -> String?)?
    var onAsyncPrompt: (@MainActor (String) async -> Void)?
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
        if let asyncHook = onAsyncPrompt {
            await asyncHook(prompt)
        }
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

/// Complete answer queue for all 12 steps in session order:
/// 1, 2, 3, 4, 5 (Disney+, Hulu, Peacock, Netflix), 6, G1, G2, 8, 8b, 9, optional 7.
private func makeFullSessionInputs(answer: String = "y") -> [String?] {
    [
        // Step 1: ready, personSees(1=Hafa TV), answer
        "", "1", answer,
        // Step 2: ready, loading enter + sees(4), menu enter + sees(4), playing enter + sees(4), answer
        "", "", "4", "", "4", "", "4", answer,
        // Step 3: ready, pre-send sees(4=Jellyfin), sees(3=the app), answer
        "", "4", "3", answer,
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
        // Step G1: ready, glyphs y, done SSE + lines y, done fetch + lines y, press Back last, sees after Home(1), Home answer
        "", "y", "", "y", "", "y", "", "1", answer,
        // Step G2: ready, on Vizio Home enter, sees after Home(1), answer
        "", "", "1", answer,
        // Step 8: ready, Jellyfin playing enter, pre-send sees(4=Jellyfin), sees(1=Hafa TV), answer
        "", "", "4", "1", answer,
        // Step 8b: ready, press OK on Jellyfin -> Enter AT ONCE, sees after 15 s(3), Jellyfin started before YouTube(y), answer
        "", "", "3", "y", answer,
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
        if prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
            tv.emitJellyfinChildEvent()
        } else if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen") {
            // Pressing Home while paused lands on Vizio Home; ensureHafaTVLive must unpause return.
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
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
    #expect(try Command(["probe", "--resume", "/tmp/probe/p.json", "--from", "g1"]) ==
            .probe(outDir: nil, rehearse: false, resumeFile: "/tmp/probe/p.json", fromStep: "G1"))
    #expect(try Command(["probe", "--rehearse", "--from", "8B"]) ==
            .probe(outDir: nil, rehearse: true, resumeFile: nil, fromStep: "8b"))
    for bad in [["probe"], ["probe", "--out"], ["probe", "--out", "relative/dir"],
                ["probe", "--rehearse", "--rehearse"], ["probe", "--unknown"],
                ["probe", "--out", "/a", "--out", "/b"],
                ["probe", "--resume", "relative.json"], ["probe", "--resume", "/tmp/dir/"],
                ["probe", "--rehearse", "--from", "99"],
                ["probe", "--out", "/tmp/a", "--resume", "/tmp/a/f.json"]] {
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
@Test func clockAt30MinutesStopsStartingNewStepsAndMarksRemainingNotProven() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    var fakeTime: TimeInterval = 1000
    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y"))
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Did Hafa TV stay on screen") {
            // Advance past 30 minutes right at the end of Step 1
            fakeTime += 30 * 60 + 5
        }
        return nil
    }

    var t = ProbeTiming.fastTest
    t.clockWarnSeconds = 30 * 60
    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: t, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        sessionClock: { fakeTime }
    )
    let record = try await runner.run()
    #expect(record.outcome == "stoppedAtClockLimit")
    #expect(record.stopReason == "clockLimit")
    #expect(terminal.output.contains("--more-time"))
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
        "", "4", "3", "y",                  // Step 3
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
        "", "4", "3", "n",      // Step 3: run, pre-send 4, answer n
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
    #expect(tv.sentActions.isEmpty) // Step 3 started on live Hafa TV (not Jellyfin), so starting-screen check refused send!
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
    terminal.onWrite = { text in
        if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
    terminal.onPrompt = { prompt, _ in
        if !cancelled && terminal.output.contains(marker) {
            cancelled = true
            taskToCancel?.cancel()
            return nil
        }
        if prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
            tv.emitJellyfinChildEvent()
        } else if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen") {
            // Pressing Home while paused lands on Vizio Home; ensureHafaTVLive must unpause return.
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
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
@Test(arguments: allStepCodes.filter { $0 != "9" })
func connectionDropAtEveryStepStopsSafelyWithoutSecondSend(dropAtCode: String) async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y"))
    let marker = "Step \(dropAtCode) ["
    var dropped = false

    var armedStep9 = false
    terminal.onWrite = { text in
        if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
    terminal.onPrompt = { prompt, _ in
        if !dropped && terminal.output.contains(marker) && prompt.contains("Ready?") {
            dropped = true
            tv.failNextReadWithDrop()
        } else if prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
            tv.emitJellyfinChildEvent()
        } else if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen") {
            // Pressing Home while paused lands on Vizio Home; ensureHafaTVLive must unpause return.
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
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
    #expect(saved.steps.first(where: { $0.stepCode == dropAtCode })?.status == "notProven")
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

    terminal.onWrite = { text in
        if !turnedOff && text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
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
        } else if !turnedOff && prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
            tv.emitJellyfinChildEvent()
        } else if !turnedOff && (prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin")) {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if !turnedOff && prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !turnedOff && (prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen")) {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !turnedOff && prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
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

    terminal.onWrite = { text in
        if !switched && text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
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
        } else if !switched && prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
            tv.emitJellyfinChildEvent()
        } else if !switched && (prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin")) {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if !switched && prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !switched && (prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen")) {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !switched && prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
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
    terminal.onWrite = { text in
        if !changed && text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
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
        } else if !changed && prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
            tv.emitJellyfinChildEvent()
        } else if !changed && (prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin")) {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
        } else if !changed && prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !changed && (prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen")) {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if !changed && prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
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

// MARK: - Rework 1 Item-by-Item Regression Tests (Items 4–9, 12–15, 18–19)

@MainActor
@Test func startingScreenCheckedBeforeEverySendAndMax1Removed() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    var b = FakeProbeTV.Behavior()
    b.initialClass = "recordedApp"
    b.initialLive = false
    let tv = FakeProbeTV(behavior: b)
    tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
    let server = MockProbeServer()

    let terminal = ScriptedTerminal([
        "s", "s",                             // Skip 1, 2
        "", "4", "3", "y",                    // Step 3: YouTube already showing -> refused!
        "", "", "1", "y",                     // Step 4: on Hafa TV -> refused, fingerprints=0!
        "",                                   // Step 5 enter
        "", "3", "y",                         //   Disney+ already showing -> refused!
        "s", "s", "s",                        //   skip Hulu, Peacock, Netflix
        "", "", "1", "r", "", "1", "y",       // Step 6: Hafa TV showing -> refused on try 1 AND repeat!
        "s",                                  // Skip G1
        "", "", "1", "y",                     // Step G2: on Hafa TV (not Vizio Home) -> refused!
        "s", "s", "s",                        // Skip 8, 8b, 9
        "", "", "4", "y", "", "4", "y"        // Step 7: fromHafaTV ok (sends 1), fromYouTube on Hafa TV -> refused!
    ])
    terminal.onWrite = { text in
        if text.contains("Step 4 [") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if text.contains("--- Step 5 · Disney+") {
            tv.setState(readingClass: "recordedApp", app: "Disney+", exact: true, live: false)
        } else if text.contains("Step 6 [") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if text.contains("Step G2 [") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if text.contains("--- Step 7 (optional) · fromHafaTV") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if text.contains("--- Step 7 (optional) · fromYouTube") {
            tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
        } else if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let record = try await runner.run()

    #expect(!tv.sentActions.contains("native:YouTube"))
    #expect(!tv.sentActions.contains("native:Disney+"))
    #expect(!tv.sentActions.contains("home"))
    #expect(!tv.sentActions.contains("testPageDirect"))
    #expect(tv.sentActions.filter { $0 == "jellyfinDirect" }.count == 1)
    #expect(terminal.output.contains("target is already showing"))
    #expect(terminal.output.contains("How to fix:"))

    let summary = try #require(record.summary)
    #expect(summary.phoneApps.isEmpty)
    #expect(summary.returnFromAppsOffered == false)
    let s4Decision = try #require(summary.decisions.first(where: { $0.question.contains("Step 4") }))
    #expect(s4Decision.answer.contains("YouTube fingerprints=0"))
}

@MainActor
@Test func personSeesAndG1LettersAndHomeDecideVerdicts() async throws {
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal([
            "", "2", "y",                           // Step 1: saw Vizio Home (mismatch!)
            "s",                                    // Step 2 skip
            "", "4", "2", "y",                      // Step 3: pre-send 4, saw Vizio Home (mismatch!)
            "s", "s", "s",                          // Skip 4, 5, 6
            "", "n", "", "y", "", "y", "", "1", "y",          // Step G1: letters = "n"
            "q"                                     // Stop at G2
        ])
        terminal.onWrite = { text in
            if text.contains("Step 3 [") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            } else if text.contains("Step G1 [") {
                tv.setState(readingClass: "launcher", app: nil, exact: true, live: true)
            } else if text.contains("Ask the person to press Home on the TV remote now.") {
                tv.simulateHomePress()
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
        )
        let record = try await runner.run()
        let summary = try #require(record.summary)
        #expect(summary.decisions.first(where: { $0.question.contains("Step 1") })?.answer.contains("Not proven") == true)
        #expect(!summary.phoneApps.contains("YouTube"))
        let g1Dec = try #require(summary.decisions.first(where: { $0.question.contains("Step G1") }))
        #expect(g1Dec.decision.contains("not proven"))
        #expect(g1Dec.decision.contains("letters"))
    }

    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.homeReturnWorks = false
        let tv = FakeProbeTV(behavior: b)
        let terminal = ScriptedTerminal([
            "", "y", "", "y", "", "y", "", "1", "y",
            "q"
        ])
        terminal.onWrite = { text in
            if text.contains("Ask the person to press Home on the TV remote now.") {
                tv.simulateHomePress()
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "G1"
        )
        let record = try await runner.run()
        let g1Dec = try #require(record.summary?.decisions.first(where: { $0.question.contains("Step G1") }))
        #expect(g1Dec.decision.contains("not proven"))
        #expect(g1Dec.decision.contains("Home"))
    }

    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal([
            "", "y", "", "y", "", "y", "", "2", "y",
            "q"
        ])
        terminal.onWrite = { text in
            if text.contains("Ask the person to press Home on the TV remote now.") {
                tv.simulateHomePress()
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "G1"
        )
        let record = try await runner.run()
        let g1Dec = try #require(record.summary?.decisions.first(where: { $0.question.contains("Step G1") }))
        #expect(g1Dec.decision.contains("not proven"))
        #expect(g1Dec.decision.contains("Vizio Home"))
    }
}

@MainActor
@Test func step8bRequiresJellyfinBeganMeasuresFromSendAndSeparatesYoutubeNeverOpened() async throws {
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal(["", "", "1", "n", "q"])
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let record = try await runner.run()
        #expect(tv.sentActions.isEmpty)
        let s8b = try #require(record.steps.first(where: { $0.id == "step8b" }))
        #expect(s8b.attempts[0].jellyfinOpenBegan == false)
        #expect(s8b.attempts[0].note == "jellyfinNeverBegan")
        let dec = try #require(record.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
        #expect(dec.answer.contains("opening Jellyfin never began"))
    }

    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.failApps = [.youtube]
        let tv = FakeProbeTV(behavior: b)
        let terminal = ScriptedTerminal(["", "", "4", "y", "n", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press Enter AT ONCE to send YouTube") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
                tv.emitJellyfinChildEvent()
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let record = try await runner.run()
        let dec = try #require(record.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
        #expect(dec.answer.contains("YouTube never opened"))
        #expect(dec.decision.contains("YouTube never opened"))
        #expect(!dec.decision.contains("Jellyfin came back over YouTube"))
    }

    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.appDelayMs = [.youtube: 60]
        let tv = FakeProbeTV(behavior: b)
        var t = ProbeTiming.fastTest
        t.step8bHoldSeconds = 0.25
        let terminal = ScriptedTerminal(["", "", "4", "y", "n", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press Enter AT ONCE to send YouTube") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
                tv.emitJellyfinChildEvent()
            }
            return nil
        }
        terminal.onWrite = { text in
            if text.contains("YouTube opened at ") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: t, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let record = try await runner.run()
        let s8b = try #require(record.steps.first(where: { $0.id == "step8b" }))
        let matchMs = try #require(s8b.attempts[0].matchMs)
        let note = try #require(s8b.attempts[0].note)
        #expect(matchMs >= 50)
        #expect(note.hasPrefix("lostYouTubeAt_"))
        let digits = note.dropFirst("lostYouTubeAt_".count).prefix(while: { $0.isNumber })
        let lostMs = try #require(Int(digits))
        #expect(lostMs >= matchMs)
        let dec = try #require(record.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
        #expect(dec.decision.contains("Jellyfin came back over YouTube"))
    }
}

@MainActor
@Test func step2DecidesFromMenuAndPlaybackOnlyAndRequiresYes() async throws {
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal([
            "", "", "4", "", "4", "", "4", "y",
            "q"
        ])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("Jellyfin is loading") {
                tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
            } else if prompt.contains("Jellyfin's menu") || prompt.contains("play a video in Jellyfin") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "2"
        )
        let record = try await runner.run()
        let dec = try #require(record.summary?.decisions.first(where: { $0.question.contains("Step 2") }))
        #expect(dec.decision.contains("\"Jellyfin is on.\""))
    }

    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal([
            "", "", "4", "", "4", "", "4", "n",
            "q"
        ])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("Jellyfin is loading") || prompt.contains("Jellyfin's menu") || prompt.contains("play a video in Jellyfin") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "2"
        )
        let record = try await runner.run()
        let dec = try #require(record.summary?.decisions.first(where: { $0.question.contains("Step 2") }))
        #expect(dec.answer.contains("Not proven"))
        #expect(dec.decision.contains("Keep generic unknown-screen wording."))
    }
}

@MainActor
@Test func stepG1RecordsAllThreeReadingsAndAsksBackLast() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    let terminal = ScriptedTerminal([
        "", "y", "", "y", "", "y", "", "1", "y",
        "q"
    ])
    terminal.onWrite = { text in
        if text.contains("Hafa TV handoff sent") {
            tv.setState(readingClass: "web", app: nil, exact: false, live: false)
        } else if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("done scribbling in Phase 2") {
            tv.setState(readingClass: "testPage", app: nil, exact: true, live: false)
        }
        return nil
    }
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "G1"
    )
    let record = try await runner.run()
    let g1 = try #require(record.steps.first(where: { $0.id == "stepG1" }))
    let obs = try #require(g1.attempts[0].screenObservations)
    let before = try #require(obs.first(where: { $0.phase == "beforeHandoff" })?.reading)
    let afterLoad = try #require(obs.first(where: { $0.phase == "afterLoad" })?.reading)
    let atEnd = try #require(obs.first(where: { $0.phase == "atEnd" })?.reading)
    #expect(before.readingClass == "launcher")
    #expect(afterLoad.readingClass == "web")
    #expect(atEnd.readingClass == "testPage")

    let sseIdx = try #require(terminal.prompts.firstIndex(where: { $0.contains("Phase 1 (SSE)") }))
    let fetchIdx = try #require(terminal.prompts.firstIndex(where: { $0.contains("Phase 2 (100 ms fetch)") }))
    let backIdx = try #require(terminal.prompts.firstIndex(where: { $0.contains("press Back on the TV remote") }))
    #expect(sseIdx < fetchIdx && fetchIdx < backIdx)
}

@MainActor
@Test(arguments: ["1", "2", "4", "6", "G1", "G2", "8", "8b", "9", "7"])
func everyStepAllowsAtMostOneRepeat(stepCode: String) async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    let tv = FakeProbeTV()
    let server = MockProbeServer()
    var repeatInputs: [String?] = []
    switch stepCode {
    case "1":
        repeatInputs = ["", "1", "r", "1", "r", "n", "q"]
    case "2":
        repeatInputs = ["", "", "4", "", "4", "", "4", "r", "", "4", "", "4", "", "4", "r", "n", "q"]
    case "4":
        repeatInputs = ["", "", "3", "1", "r", "", "3", "1", "r", "n", "q"]
    case "6":
        repeatInputs = ["", "", "1", "r", "", "1", "r", "n", "q"]
    case "G1":
        repeatInputs = ["", "y", "", "y", "", "y", "", "1", "r", "y", "", "y", "", "y", "", "1", "r", "n", "q"]
    case "G2":
        repeatInputs = ["", "", "1", "r", "", "1", "r", "n", "q"]
    case "8":
        repeatInputs = ["", "", "4", "1", "r", "", "4", "1", "r", "n", "q"]
    case "8b":
        repeatInputs = ["", "", "3", "y", "r", "", "3", "y", "r", "n", "q"]
    case "9":
        repeatInputs = ["", "2", "r", "2", "r", "n", "q"]
    case "7":
        repeatInputs = ["", "", "4", "r", "", "4", "r", "n", "", "4", "r", "", "4", "r", "n"]
    default:
        break
    }

    let terminal = ScriptedTerminal(repeatInputs)
    terminal.onWrite = { text in
        if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
        if stepCode == "9" && text.contains("turn the TV OFF") {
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
    }
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("YouTube video is playing") || prompt.contains("open YouTube with the TV remote") {
            tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        } else if prompt.contains("press Enter AT ONCE") {
            tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            tv.emitJellyfinChildEvent()
        } else if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin") {
            tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
        } else if prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        } else if prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        }
        return nil
    }
    let runner = ProbeRunner(
        tv: tv, server: server, terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: stepCode
    )
    let record = try await runner.run()
    let step = try #require(record.steps.first(where: { $0.stepCode == stepCode }))
    let expectedAttempts = stepCode == "7" ? 4 : 2
    #expect(step.attempts.count == expectedAttempts)
    #expect(terminal.output.contains("Please enter y, n, s, or q."))
}

@MainActor
@Test func preSessionQRShownBeforeClockStartsAndPrivacyWarningPrinted() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var clockReadCount = 0
    let tv = FakeProbeTV()
    let terminal = ScriptedTerminal(["", "1", "y", "q"])
    let fakePhoneURL = "https://placeholder.shimizu-technology.com:8758/phone/0123456789abcdef0123456789abcdef"
    var qrPrintedBeforeClock = false
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        sessionClock: {
            clockReadCount += 1
            if clockReadCount == 1 {
                qrPrintedBeforeClock = terminal.output.contains("██▀▄") && terminal.output.contains(fakePhoneURL)
            }
            return 1000
        },
        preSessionPhoneURL: fakePhoneURL,
        renderQR: { _ in "  ██▀▄\n  ▄▀██\n" }
    )
    _ = try await runner.run()
    #expect(qrPrintedBeforeClock == true)
    let qrIdx = try #require(terminal.output.range(of: "██▀▄")?.lowerBound)
    let urlIdx = try #require(terminal.output.range(of: fakePhoneURL)?.lowerBound)
    let step1Idx = try #require(terminal.output.range(of: "Step 1 [")?.lowerBound)
    #expect(qrIdx < urlIdx && urlIdx < step1Idx)
    #expect(terminal.output.contains("Do NOT screenshot, copy, or share this terminal output."))
}

@MainActor
@Test func failedSaveIsAnnouncedImmediatelyAndStopsNextStep() async throws {
    let outDir = try makeTempDir()
    defer {
        try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: outDir.path)
        try? FileManager.default.removeItem(at: outDir)
    }
    let tv = FakeProbeTV()
    let terminal = ScriptedTerminal(["", "1", "y", "", "", "4", "", "4", "", "4", "y"])
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Did Hafa TV stay on screen") {
            try? FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: outDir.path)
        }
        return nil
    }
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let record = try await runner.run()
    #expect(record.outcome == "saveFailed")
    #expect(terminal.output.contains("[ERROR] Failed to save recording"))
    #expect(!terminal.output.contains("Step 2 ["))
}

@MainActor
@Test func bootHomeNormalizationSendIsRecordedAndRejectionIsNotDropped() async throws {
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.returnLandsOnBootHome = true
        let tv = FakeProbeTV(behavior: b)
        tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        let terminal = ScriptedTerminal(["", "", "1", "y", "q"])
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "6"
        )
        let record = try await runner.run()
        let s6 = try #require(record.steps.first(where: { $0.id == "step6" }))
        #expect(s6.attempts[0].extraSends?.contains(where: { $0.hasPrefix("normalizeHome:acceptedByTV") }) == true)
    }

    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.returnLandsOnBootHome = true
        b.normalizeHomeOutcome = .pairingRejected
        let tv = FakeProbeTV(behavior: b)
        tv.setState(readingClass: "recordedApp", app: "YouTube", exact: true, live: false)
        let terminal = ScriptedTerminal(["", "", "1", "y", "q"])
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "6"
        )
        let record = try await runner.run()
        #expect(record.outcome == "pairingRejected")
        #expect(record.stopReason == "pairingRejected")
    }
}

// MARK: - Item 11 (+ Items 1, 2, 3, 10): Real LiveProbeTV + Real favorites-operator Child + Fake TV

private let liveTestNode: String? = [
    ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"],
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node"
].compactMap { $0 }.first { FileManager.default.isExecutableFile(atPath: $0) }

/// Synthetic fake Vizio SmartCast TV backing real VizioChannel, PairingCoordinator, and PanelReader.
private final class FakeSmartCastTVState: @unchecked Sendable {
    private let lock = NSLock()
    let leaf = Data(repeating: 9, count: 32)
    let firmware = "synthetic-fw-1"
    let stableID = "synthetic-live-tv-A"
    let model = "V655-G9"
    let host = "placeholder.shimizu-technology.com"
    let localAddress = "10.0.0.10"
    let tvAddress = "10.0.0.20"
    let jellyfinServer = "10.0.0.30"
    let probePort = 8758

    var power: Int = 1
    var inputName: String = "SMARTCAST"
    var currentAppID: String = "synthetic-home"
    var currentNamespace: Int = 4
    var currentMessage: String? = "https://home.example.test/"
    var failNextCurrentReads: Int = 0
    var readerConnectCount: Int = 0
    var launchRequests: [String] = []
    var ctrlPort: Int = 0
    var powerOnLaunchesYouTube: Bool = false
    var directJellyfinReportsSelf: Bool = false
    var returnLandsOnBootHome: Bool = false

    func withLock<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    var launcherURL: String { "https://\(host):8754/" }
    var jellyfinURL: String { "http://\(localAddress):8753/web/index.html" }
    var probePageURL: String { "https://\(host):\(probePort)/" }

    func setHome(boot: Bool = false) {
        withLock {
            power = 1
            inputName = "SMARTCAST"
            currentAppID = "synthetic-home"
            currentNamespace = 4
            currentMessage = boot ? #"{"bundle":"boot"}"# : "https://home.example.test/"
        }
    }

    func setLauncher() {
        withLock {
            power = 1
            inputName = "SMARTCAST"
            currentAppID = "17"
            currentNamespace = 4
            currentMessage = launcherURL
        }
    }

    func setJellyfin() {
        withLock {
            power = 1
            inputName = "SMARTCAST"
            currentAppID = "17"
            currentNamespace = 4
            currentMessage = jellyfinURL
        }
    }

    func setApp(appID: String, namespace: Int, message: String? = nil) {
        withLock {
            power = 1
            inputName = "SMARTCAST"
            currentAppID = appID
            currentNamespace = namespace
            currentMessage = message
        }
    }

    func setOff() {
        withLock { power = 0 }
    }

    func callControl(_ path: String, body: [String: Any] = [:]) {
        let port = withLock { ctrlPort }
        guard port > 0, let url = URL(string: "http://127.0.0.1:\(port)\(path)") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        let sem = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { _, _, _ in sem.signal() }.resume()
        _ = sem.wait(timeout: .now() + .seconds(3))
    }

    func handleExchange(_ request: VizioRequest, isReader: Bool) throws -> Data {
        switch request.path {
        case "/state/device/deviceinfo":
            let json = """
            {"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"SERIAL_NUMBER":"\(stableID)","MODEL_NAME":"\(model)","SYSTEM_INFO":{"VERSION":"\(firmware)"}}}}
            """
            return Data(json.utf8)
        case "/state/device/power_mode":
            let shouldFail: Bool = withLock {
                if isReader && failNextCurrentReads > 0 {
                    failNextCurrentReads -= 1
                    return true
                }
                return false
            }
            if shouldFail { throw PairingFailure.unavailable }
            let p = withLock { power }
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":\#(p)}}"#.utf8)
        case "/menu_native/dynamic/tv_settings/devices/current_input":
            let inp = withLock { inputName }
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":"\#(inp)"}}"#.utf8)
        case "/app/current":
            let (appID, ns, msg) = withLock { (currentAppID, currentNamespace, currentMessage) }
            var val: [String: Any] = ["APP_ID": appID, "NAME_SPACE": ns]
            val["MESSAGE"] = msg ?? ""
            let obj: [String: Any] = ["STATUS": ["RESULT": "SUCCESS"], "ITEM": ["VALUE": val]]
            return try JSONSerialization.data(withJSONObject: obj)
        default:
            throw PairingFailure.unavailable
        }
    }

    func handleDispatch(_ request: VizioRequest, window: LaunchWindow) throws -> Data {
        guard window.claim() else { throw PairingFailure.unavailable }
        guard request.path == "/app/launch", let body = request.body,
              let root = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
              let val = root["VALUE"] as? [String: Any],
              let appID = val["APP_ID"] as? String,
              let ns = val["NAME_SPACE"] as? Int else {
            throw PairingFailure.unavailable
        }
        let msg = val["MESSAGE"] as? String
        withLock { launchRequests.append("\(appID):\(ns):\(msg ?? "")") }

        if appID == "17" && ns == 4 && msg == launcherURL {
            setLauncher()
        } else if appID == "synthetic-home" && ns == 4 {
            let boot = withLock { returnLandsOnBootHome }
            setHome(boot: boot)
        } else if appID == "17" && ns == 4 && msg == probePageURL {
            setApp(appID: "17", namespace: 4, message: probePageURL)
        } else if appID == "17" && ns == 4 && msg == jellyfinURL {
            let reportsSelf = withLock { directJellyfinReportsSelf }
            if reportsSelf { setJellyfin() } else { setLauncher() }
        } else {
            let isBootHome = withLock { currentAppID == "synthetic-home" && currentMessage != "https://home.example.test/" }
            let allowPowerOn = withLock { powerOnLaunchesYouTube }
            if !isBootHome || allowPowerOn {
                setApp(appID: appID, namespace: ns, message: nil)
            }
        }
        return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
    }
}

private final class FakeSmartCastTransport: LaunchTransport, @unchecked Sendable {
    let state: FakeSmartCastTVState
    let isReader: Bool
    var leafSHA256: Data { state.leaf }

    init(state: FakeSmartCastTVState, isReader: Bool) {
        self.state = state
        self.isReader = isReader
    }

    func exchange(_ request: VizioRequest) async throws -> Data {
        try state.handleExchange(request, isReader: isReader)
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        try state.handleDispatch(request, window: window)
    }

    func close() async {}
}

@MainActor
private struct LiveFakeTVHarness {
    let rootDir: URL
    let state: FakeSmartCastTVState
    let liveTV: LiveProbeTV
    let appIDs: [NativeApp: String]

    static func start(initialHome: Bool = true, staleLauncher: Bool = false) async throws -> LiveFakeTVHarness {
        let node = try #require(liveTestNode)
        let rootDir = try makeTempDir()
        let stateDir = rootDir.appendingPathComponent("state")
        let scratchHome = rootDir.appendingPathComponent("scratch-home")
        let photosDir = rootDir.appendingPathComponent("photos")
        let iconsDir = rootDir.appendingPathComponent("icons")
        for d in [stateDir, scratchHome, photosDir, iconsDir] {
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: false,
                                                    attributes: [.posixPermissions: 0o700])
        }

        let tvState = FakeSmartCastTVState()
        if staleLauncher {
            tvState.setLauncher()
        } else if initialHome {
            tvState.setHome(boot: false)
        }

        let target = try Target(stableID: tvState.stableID, model: tvState.model, leafSHA256: tvState.leaf)
        let runtime = try VizioAppIdentifier(appID: "17", namespace: 4)
        let homeID = try VizioAppIdentifier(appID: "synthetic-home", namespace: 4, message: "https://home.example.test/")
        var mappings: [NativeApp: VerifiedNativeAppMapping] = [:]
        var appIDs: [NativeApp: String] = [:]
        for (idx, app) in NativeApp.allCases.enumerated() {
            let aid = "syn-app-\(idx)"
            appIDs[app] = aid
            let id = try VizioAppIdentifier(appID: aid, namespace: 5)
            mappings[app] = try VerifiedNativeAppMapping(firmware: tvState.firmware, launch: id, readback: [id])
        }
        let registry = try VerifiedNativeAppRegistry(
            target: target, firmware: tvState.firmware, runtime: [runtime],
            mappings: mappings, recordedHome: homeID
        )
        let launcher = try FixedLauncher(host: tvState.host)
        let privDir = try PrivateDirectory(stateDir.path)
        let store = FilePairingStore(privDir)
        let token = try PairingToken(bytes: Data("synthetic-live-token".utf8))
        let record = Record(account: target.account, model: target.model,
                            leafSHA256: target.leafSHA256, clientID: UUID(), token: token.bytes)
        try store.insert(record)

        let coordinator = store.coordinator(launcher: launcher, registry: registry)
        let channel = VizioChannel(transport: FakeSmartCastTransport(state: tvState, isReader: false),
                                   nativeApps: registry)
        try await coordinator.resume(selected: target, peer: channel)

        let reader = PanelReader(token: token) {
            tvState.withLock { tvState.readerConnectCount += 1 }
            return FakeSmartCastTransport(state: tvState, isReader: true)
        }

        let conn = Connection(
            location: Location(address: tvState.tvAddress, port: 7345),
            context: FavoriteAppsContext(registry: registry, status: .recorded),
            home: homeID,
            coordinator: coordinator,
            reader: reader
        )

        let ctrlFile = rootDir.appendingPathComponent("ctrl.port")
        let review = #"{"launcherHost":"placeholder.shimizu-technology.com","frontendAddress":"10.0.0.10","serverAddress":"10.0.0.30","operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,"licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}"#
        let fixtureScript = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Fixtures/probe-live-child.mjs")
            .standardizedFileURL

        let env: [String: String] = [
            "LOCAL": tvState.localAddress,
            "TV": tvState.tvAddress,
            "NAME": tvState.host,
            "CERT": rootDir.appendingPathComponent("cert.pem").path,
            "KEY": rootDir.appendingPathComponent("key.pem").path,
            "HOME": scratchHome.path,
            "JELLYFIN": tvState.jellyfinServer,
            "JELLYFIN_REVIEW": review,
            "TV_BINDING": target.recoveryBinding,
            "HAFA_HOME": "1",
            "PHOTOS": photosDir.path,
            "ICONS": iconsDir.path,
            "PROBE_URL": tvState.probePageURL,
            "PROBE_CTRL_FILE": ctrlFile.path
        ]
        let hostConfig = HostConfiguration(node: URL(fileURLWithPath: node), script: fixtureScript, environment: env)
        let child = FavoritesHost(configuration: hostConfig, coordinator: coordinator, context: conn.context, generation: 1)

        let jellyTarget = try ProbeWebTarget.jellyfin(localAddress: tvState.localAddress)
        let testPageTarget = try ProbeWebTarget.testPage(host: tvState.host, port: tvState.probePort)
        let liveTV = LiveProbeTV(
            launcherURL: tvState.launcherURL,
            tv: conn,
            probePort: tvState.probePort,
            jellyfinTarget: jellyTarget,
            testPageTarget: testPageTarget,
            child: child,
            scratchHome: scratchHome,
            recoveryBackoffSeconds: 0.02,
            eventPollSpacingSeconds: 0.02
        )
        try await liveTV.startChild()

        let deadline = ProcessInfo.processInfo.systemUptime + 5.0
        while !FileManager.default.fileExists(atPath: ctrlFile.path) && ProcessInfo.processInfo.systemUptime < deadline {
            try? await Task.sleep(for: .milliseconds(20))
        }
        let portText = try String(contentsOf: ctrlFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        tvState.withLock { tvState.ctrlPort = Int(portText) ?? 0 }
        try #require(tvState.withLock { tvState.ctrlPort } > 0)

        return LiveFakeTVHarness(rootDir: rootDir, state: tvState, liveTV: liveTV, appIDs: appIDs)
    }

    func cleanup() async {
        await liveTV.close()
        try? FileManager.default.removeItem(at: rootDir)
    }
}

@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func liveProbeTVItem3Step1WorksFromBothVizioHomeAndStaleHafaTV() async throws {
    do {
        let h = try await LiveFakeTVHarness.start(initialHome: true, staleLauncher: false)
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var t = ProbeTiming.fastTest
        t.launchWatchSeconds = 4.0
        t.homeReturnWaitSeconds = 4.0
        let terminal = ScriptedTerminal(["", "1", "y", "q"])
        let runner = ProbeRunner(
            tv: h.liveTV, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: t, rehearsal: false,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
        )
        let record = try await runner.run()
        await h.cleanup()
        let s1 = try #require(record.steps.first(where: { $0.id == "step1" }))
        #expect(s1.status == "completed")
        #expect(s1.attempts[0].exactMatch == true)
        #expect(record.summary?.decisions.first(where: { $0.question.contains("Step 1") })?.answer.hasPrefix("Pass") == true)
    }

    do {
        let h = try await LiveFakeTVHarness.start(initialHome: false, staleLauncher: true)
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var t = ProbeTiming.fastTest
        t.launchWatchSeconds = 4.0
        t.homeReturnWaitSeconds = 4.0
        let terminal = ScriptedTerminal(["", "1", "y", "q"])
        terminal.onWrite = { text in
            if text.contains("Ask the person to press Home on the TV remote now.") {
                h.state.setHome(boot: false)
            }
        }
        let runner = ProbeRunner(
            tv: h.liveTV, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: t, rehearsal: false,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
        )
        let record = try await runner.run()
        await h.cleanup()
        let s1 = try #require(record.steps.first(where: { $0.id == "step1" }))
        #expect(s1.status == "completed")
        #expect(s1.attempts[0].exactMatch == true)
        #expect(record.summary?.decisions.first(where: { $0.question.contains("Step 1") })?.answer.hasPrefix("Pass") == true)
    }
}

@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func liveProbeTVItem1AnswersWarningDuringLongPromptAndReturnStillWorks() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var t = ProbeTiming.fastTest
    t.launchWatchSeconds = 4.0
    t.homeReturnWaitSeconds = 4.0

    final class SlowPromptTerminal: ProbeTerminal {
        var queue: [String?]
        var output = ""
        let onSlowPrompt: (@MainActor () async -> Void)?
        init(_ queue: [String?], onSlowPrompt: (@MainActor () async -> Void)? = nil) {
            self.queue = queue
            self.onSlowPrompt = onSlowPrompt
        }
        func write(_ text: String) { output += text }
        func readLine(prompt: String) async -> String? {
            if prompt.contains("press OK on Jellyfin and start playing"), let onSlowPrompt {
                await onSlowPrompt()
            }
            guard !queue.isEmpty else { return nil }
            return queue.removeFirst()
        }
    }

    let terminal = SlowPromptTerminal(["", "", "4", "1", "y", "q"]) {
        h.state.setJellyfin()
        await Task.detached {
            h.state.callControl("/tv-choose-jellyfin", body: ["fetchIndex": false])
            h.state.callControl("/advance-clock", body: ["ms": 15000])
        }.value
        let end = ProcessInfo.processInfo.systemUptime + 3.0
        while h.liveTV.acknowledgedWarnings == 0 && ProcessInfo.processInfo.systemUptime < end {
            try? await Task.sleep(for: .milliseconds(30))
        }
    }

    let runner = ProbeRunner(
        tv: h.liveTV, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: false,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "8"
    )
    let record = try await runner.run()
    let acked = h.liveTV.acknowledgedWarnings
    await h.cleanup()

    #expect(acked >= 1)
    let s8 = try #require(record.steps.first(where: { $0.id == "step8" }))
    #expect(s8.status == "completed")
    #expect(s8.attempts[0].exactMatch == true)
    #expect(record.summary?.returnFromJellyfinOffered == true)
}

@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func liveProbeTVItem1AlwaysAnswersLaunchPendingEvenAfterPause() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    defer { Task { await h.cleanup() } }
    // Trigger automatic return to send `.start` to the child, then IMMEDIATELY pause before
    // `launchPending` is pumped so `openingAutoReturn` becomes false while `launchPending` arrives!
    h.liveTV.setAutoReturnPaused(false)
    // First poll starts dwell; wait >0.5 s for Watcher dwell so `.start` is sent to child
    try await h.liveTV.pumpHost()
    try await Task.sleep(for: .milliseconds(600))
    try await h.liveTV.pumpHost()
    // Pause right after `.start` was sent, before `.launchPending` is processed!
    h.liveTV.setAutoReturnPaused(true)
    // Wait for child to emit launchPending, then pumpHost MUST answer launchNotSent!
    let end = ProcessInfo.processInfo.systemUptime + 3.0
    while h.liveTV.answeredUnexpectedLaunchPending == 0 && ProcessInfo.processInfo.systemUptime < end {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.05)
    }
    #expect(h.liveTV.answeredUnexpectedLaunchPending >= 1)
    // Now unpausing again must still allow a real Return to succeed (child is not stuck in launchPending!)
    h.liveTV.setAutoReturnPaused(false)
    let retEnd = ProcessInfo.processInfo.systemUptime + 4.0
    while !(await h.liveTV.launcherLive()) && ProcessInfo.processInfo.systemUptime < retEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.05)
    }
    #expect(await h.liveTV.launcherLive() == true)
    await h.cleanup()
}

@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func liveProbeTVItem2ThreeStrikeReconnectMarksNotProvenAndResumes() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var t = ProbeTiming.fastTest
    t.launchWatchSeconds = 4.0
    t.homeReturnWaitSeconds = 4.0

    h.state.withLock { h.state.failNextCurrentReads = 1 }
    let r1 = try await h.liveTV.readDetailed(elapsedMs: 0)
    #expect(r1.readingClass == "home")
    #expect(h.state.withLock { h.state.readerConnectCount } == 1)

    h.state.withLock { h.state.failNextCurrentReads = 2 }
    let r2 = try await h.liveTV.readDetailed(elapsedMs: 0)
    #expect(r2.readingClass == "home")
    #expect(h.state.withLock { h.state.readerConnectCount } == 2)

    let terminal1 = ScriptedTerminal(["", "1", "y", ""])
    terminal1.onWrite = { text in
        if text.contains("Step 2 [") {
            h.state.withLock { h.state.failNextCurrentReads = 5 }
        }
    }
    let recorder = try ProbeRecorder(outDir: outDir.path)
    let runner1 = ProbeRunner(
        tv: h.liveTV, server: MockProbeServer(), terminal: terminal1,
        recorder: recorder, timing: t, rehearsal: false,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let rec1 = try await runner1.run()
    #expect(rec1.outcome == "connectionLost")
    #expect(rec1.steps.first(where: { $0.id == "step1" })?.status == "completed")
    #expect(rec1.steps.first(where: { $0.id == "step2" })?.status == "notProven")
    #expect(terminal1.output.contains("--resume '\(recorder.fileURL.path)' --from 2"))

    h.state.withLock { h.state.failNextCurrentReads = 0 }
    let (resumedRecorder, loadedRecord) = try ProbeRecorder.loadForResume(filePath: recorder.fileURL.path)
    let terminal2 = ScriptedTerminal([
        "", "", "4", "", "4", "", "4", "y",
        "q"
    ])
    terminal2.onPrompt = { prompt, _ in
        if prompt.contains("Jellyfin is loading") {
            h.state.setJellyfin()
            Task.detached { h.state.callControl("/tv-choose-jellyfin", body: ["fetchIndex": true]) }
        }
        return nil
    }
    let runner2 = ProbeRunner(
        tv: h.liveTV, server: MockProbeServer(), terminal: terminal2,
        recorder: resumedRecorder, timing: t, rehearsal: false,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        initialRecord: loadedRecord, startFromStepCode: "2"
    )
    let rec2 = try await runner2.run()
    await h.cleanup()

    #expect(rec2.steps.first(where: { $0.id == "step1" })?.status == "completed")
    #expect(rec2.steps.first(where: { $0.id == "step2" })?.status == "completed")
    #expect(try fileMode(recorder.fileURL.path) == 0o600)
}

@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func liveProbeTVItem10EnsuresHafaTVLiveBeforeStepThatNeedsIt() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var t = ProbeTiming.fastTest
    t.launchWatchSeconds = 4.0
    t.homeReturnWaitSeconds = 4.0

    let terminal = ScriptedTerminal([
        "", "", "4", "", "4", "", "4", "y",
        "q"
    ])
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Jellyfin is loading") {
            h.state.setJellyfin()
            Task.detached { h.state.callControl("/tv-choose-jellyfin", body: ["fetchIndex": true]) }
        }
        return nil
    }
    let runner = ProbeRunner(
        tv: h.liveTV, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: false,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "2"
    )
    let record = try await runner.run()
    let launches = h.state.withLock { h.state.launchRequests }
    await h.cleanup()

    #expect(launches.contains(where: { $0.contains(h.state.launcherURL) }))
    #expect(record.steps.first(where: { $0.id == "step2" })?.status == "completed")
}

@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(3)))
func liveProbeTVFull12StepSessionEndToEnd() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var t = ProbeTiming.fastTest
    t.launchWatchSeconds = 4.0
    t.homeReturnWaitSeconds = 4.0
    t.handoffWaitSeconds = 4.0
    t.step2ObserveSeconds = 0.25

    let terminal = ScriptedTerminal(makeFullSessionInputs(answer: "y"))
    terminal.onWrite = { text in
        if text.contains("Ask the person to press Home on the TV remote now.") {
            h.state.setHome(boot: false)
        } else if text.contains("Hafa TV handoff sent") {
            h.state.setApp(appID: "17", namespace: 4, message: h.state.probePageURL)
        } else if text.contains("YouTube opened at ") {
            // In Step 8b, real hold is 15 s so any pending Jellyfin handoff warning expires & is acknowledged.
            Task.detached { h.state.callControl("/advance-clock", body: ["ms": 15000]) }
        } else if text.contains("turn the TV OFF") {
            h.state.setOff()
            Task.detached {
                try? await Task.sleep(for: .milliseconds(50))
                h.state.setHome(boot: true)
            }
        }
    }
    terminal.onAsyncPrompt = { prompt in
        if prompt.contains("Jellyfin is loading") || prompt.contains("press OK on Jellyfin and start playing") {
            h.state.setJellyfin()
            await Task.detached {
                h.state.callControl("/tv-choose-jellyfin", body: ["fetchIndex": true])
            }.value
            // Give promptServingHost() a brief window to receive and confirm confirmingJellyfin,
            // just like a human waiting for Jellyfin to finish opening and start a video.
            try? await Task.sleep(for: .milliseconds(250))
        } else if prompt.contains("press Enter AT ONCE to send YouTube") {
            h.state.setJellyfin()
            await Task.detached {
                h.state.callControl("/tv-choose-jellyfin", body: ["fetchIndex": true])
            }.value
        }
    }
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Vizio Home is showing") || prompt.contains("TV stays on Vizio Home while paused") || prompt.contains("Hafa TV is on screen") {
            h.state.setHome(boot: false)
        } else if prompt.contains("open YouTube with the TV remote") {
            if let ytID = h.appIDs[.youtube] {
                h.state.setApp(appID: ytID, namespace: 5, message: nil)
            }
        }
        return nil
    }

    let runner = ProbeRunner(
        tv: h.liveTV, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: false,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let record = try await runner.run()
    await h.cleanup()

    #expect(record.outcome == "completed")
    #expect(record.steps.map(\.stepCode) == allStepCodes)
    #expect(record.steps.allSatisfy { $0.status == "completed" })
    let summary = try #require(record.summary)
    #expect(summary.phoneApps == ["YouTube", "Disney+", "Hulu", "Peacock", "Netflix"])
    #expect(summary.returnFromAppsOffered == true)
    #expect(summary.returnFromJellyfinOffered == true)
}

// MARK: - Rework 4 Regression Tests (Items 1–7, 9–15, 17–21, 23)

/// Item 1: Every single prompt in the entire tool handles `q`, `s`, a wrong key, and an empty line
/// through the unified prompt helper, sending NOTHING on `q`, `s`, or wrong key.
@MainActor
@Test(.timeLimit(.minutes(2)))
func item1EveryPromptHandlesQSWrongKeyAndEmptyLineWithoutSending() async throws {
    let baseAnswers = makeFullSessionInputs(answer: "y")
    let sweepTiming = ProbeTiming(
        step1ObserveSeconds: 0.002,
        step2ObserveSeconds: 0.002,
        step4ObserveSeconds: 0.002,
        step8bHoldSeconds: 0.002,
        step9PowerOffWaitSeconds: 0.002,
        step9PowerOffTimeoutSeconds: 0.05,
        step9PowerOnTimeoutSeconds: 0.05,
        launchWatchSeconds: 0.05,
        homeReturnWaitSeconds: 0.08,
        jellyfinRaceBeginWaitSeconds: 0.02,
        step8bMaxOkToSendMs: 2000,
        step8bHoldLimitMs: 13_000,
        pollIntervalMs: 1,
        observePollMs: 1,
        handoffWaitSeconds: 0.02,
        clockWarnSeconds: 22 * 60
    )

    // First discover the exact prompt count across a full 12-step session
    let discoverDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: discoverDir) }
    let discoverTV = FakeProbeTV()
    let discoverTerm = ScriptedTerminal(baseAnswers)
    wireStandardTransitions(discoverTV, terminal: discoverTerm)
    let discoverRunner = ProbeRunner(
        tv: discoverTV, server: MockProbeServer(), terminal: discoverTerm,
        recorder: try ProbeRecorder(outDir: discoverDir.path),
        timing: sweepTiming, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let fullRec = try await discoverRunner.run()
    #expect(fullRec.outcome == "completed")
    let totalPrompts = discoverTerm.prompts.count
    #expect(totalPrompts >= 40)

    for idx in 0..<totalPrompts {
        let promptText = discoverTerm.prompts[idx]
        let isContinue = promptText.contains("[Enter = continue")
        let isYesNo = promptText.contains("[y/n")
        let isScreen = promptText.contains("[1=Hafa TV")
        #expect(isContinue || isYesNo || isScreen, "Unexpected prompt format: \(promptText)")

        // Test 1: `q` stops cleanly and triggers ZERO sends after this prompt
        do {
            let dir = try makeTempDir()
            defer { try? FileManager.default.removeItem(at: dir) }
            let tv = FakeProbeTV()
            var sendsAtPrompt = 0
            let answers = Array(baseAnswers.prefix(idx)) + ["q"]
            let term = ScriptedTerminal(answers)
            wireStandardTransitions(tv, terminal: term)
            let origHook = term.onPrompt
            term.onPrompt = { p, count in
                if count == idx + 1 { sendsAtPrompt = tv.sentActions.count }
                return origHook?(p, count)
            }
            let runner = ProbeRunner(
                tv: tv, server: MockProbeServer(), terminal: term,
                recorder: try ProbeRecorder(outDir: dir.path),
                timing: sweepTiming, rehearsal: true,
                checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
            )
            let rec = try await runner.run()
            #expect(rec.outcome == "stopped", "q did not stop at prompt #\(idx): \(promptText)")
            #expect(tv.sentActions.count == sendsAtPrompt, "q sent an action at prompt #\(idx): \(promptText)")
        }

        // Test 2: `s` skips cleanly and sends NOTHING at that prompt (followed by `q` at next prompt)
        do {
            let dir = try makeTempDir()
            defer { try? FileManager.default.removeItem(at: dir) }
            let tv = FakeProbeTV()
            var sendsAtPrompt = 0
            var sendsAtNextPrompt: Int?
            let answers = Array(baseAnswers.prefix(idx)) + ["s", "q", "q", "q"]
            let term = ScriptedTerminal(answers)
            wireStandardTransitions(tv, terminal: term)
            let origHook = term.onPrompt
            term.onPrompt = { p, count in
                if count == idx + 1 { sendsAtPrompt = tv.sentActions.count }
                else if count == idx + 2 && sendsAtNextPrompt == nil { sendsAtNextPrompt = tv.sentActions.count }
                return origHook?(p, count)
            }
            let runner = ProbeRunner(
                tv: tv, server: MockProbeServer(), terminal: term,
                recorder: try ProbeRecorder(outDir: dir.path),
                timing: sweepTiming, rehearsal: true,
                checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
            )
            _ = try await runner.run()
            let afterSkipSends = sendsAtNextPrompt ?? tv.sentActions.count
            #expect(afterSkipSends == sendsAtPrompt, "s triggered a send at prompt #\(idx): \(promptText)")
        }

        // Test 3: wrong key (`z`) asks again without sending, then `q` stops
        do {
            let dir = try makeTempDir()
            defer { try? FileManager.default.removeItem(at: dir) }
            let tv = FakeProbeTV()
            var sendsAtPrompt = 0
            let answers = Array(baseAnswers.prefix(idx)) + ["z", "q"]
            let term = ScriptedTerminal(answers)
            wireStandardTransitions(tv, terminal: term)
            let origHook = term.onPrompt
            term.onPrompt = { p, count in
                if count == idx + 1 { sendsAtPrompt = tv.sentActions.count }
                return origHook?(p, count)
            }
            let runner = ProbeRunner(
                tv: tv, server: MockProbeServer(), terminal: term,
                recorder: try ProbeRecorder(outDir: dir.path),
                timing: sweepTiming, rehearsal: true,
                checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
            )
            let rec = try await runner.run()
            #expect(rec.outcome == "stopped")
            #expect(tv.sentActions.count == sendsAtPrompt, "wrong key triggered a send at prompt #\(idx): \(promptText)")
            #expect(term.prompts.count == idx + 2, "wrong key did not re-prompt at #\(idx): \(promptText)")
            #expect(term.prompts[idx] == term.prompts[idx + 1])
        }

        // Test 4: empty line (`""`) continues on continue prompts, and re-prompts (without saving/sending) on y/n & screen prompts
        if isYesNo || isScreen {
            let dir = try makeTempDir()
            defer { try? FileManager.default.removeItem(at: dir) }
            let tv = FakeProbeTV()
            var sendsAtPrompt = 0
            let answers = Array(baseAnswers.prefix(idx)) + ["", "q"]
            let term = ScriptedTerminal(answers)
            wireStandardTransitions(tv, terminal: term)
            let origHook = term.onPrompt
            term.onPrompt = { p, count in
                if count == idx + 1 { sendsAtPrompt = tv.sentActions.count }
                return origHook?(p, count)
            }
            let runner = ProbeRunner(
                tv: tv, server: MockProbeServer(), terminal: term,
                recorder: try ProbeRecorder(outDir: dir.path),
                timing: sweepTiming, rehearsal: true,
                checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
            )
            let rec = try await runner.run()
            #expect(rec.outcome == "stopped")
            #expect(tv.sentActions.count == sendsAtPrompt, "empty line triggered send at #\(idx): \(promptText)")
            #expect(term.prompts.count == idx + 2, "empty line did not re-prompt at #\(idx): \(promptText)")
            #expect(term.prompts[idx] == term.prompts[idx + 1])
        }
    }
}

/// Item 2: Step 3 refuses to send / pass J5 if person does not confirm Jellyfin (4) before send,
/// and `--from 3` opens Jellyfin from live Hafa TV first.
@MainActor
@Test func item2Step3RequiresJellyfinBeforeSendAndResumeOpensFromLiveHafaTV() async throws {
    // Dead Hafa TV page looks like non-live launcher; person says 1 (Hafa TV) -> MUST NOT send or pass J5!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.initialClass = "launcher"
        b.initialLive = false
        let tv = FakeProbeTV(behavior: b)
        let terminal = ScriptedTerminal([
            "s", "s",               // Skip 1, 2
            "", "1", "1", "y",      // Step 3: Ready, pre-send sees 1 (Hafa TV!), post-sees 1, answer y
            "q"
        ])
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
        )
        let rec = try await runner.run()
        #expect(tv.sentActions.isEmpty)
        let s3 = try #require(rec.steps.first(where: { $0.id == "step3" }))
        #expect(s3.attempts[0].note == "personSeesNotJellyfin")
        #expect(rec.summary?.phoneApps.contains("YouTube") == false)
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 3") }))
        #expect(dec.answer.contains("Not proven"))
        #expect(!dec.decision.contains("J5 passes"))
    }

    // Resume `--from 3` starting on Vizio Home: brings Hafa TV live first, prompts to open Jellyfin, confirms 4, then sends YouTube!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.initialClass = "home"
        b.initialLive = false
        let tv = FakeProbeTV(behavior: b)
        let terminal = ScriptedTerminal([
            "", "", "4", "3", "y",  // Step 3: Ready, opened Jellyfin Enter, pre-send 4 (Jellyfin), post-sees 3, y
            "q"
        ])
        var sawJellyfinPrep = false
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press OK on Jellyfin from Hafa TV") {
                sawJellyfinPrep = true
                tv.setState(readingClass: "launcher", app: nil, exact: true, live: false)
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "3"
        )
        let rec = try await runner.run()
        #expect(sawJellyfinPrep == true)
        #expect(tv.sentActions.contains("autoReturn:launcher"))
        #expect(tv.sentActions.filter { $0 == "native:YouTube" }.count == 1)
        #expect(rec.summary?.phoneApps.contains("YouTube") == true)
    }
}

/// Items 3 & 17: Step 8b rejects sends > ~2 s after OK ("not proven: sent too late", offering repeat),
/// times the hold from OK, and only says "longer" past 13 s from OK.
@MainActor
@Test func item3And17Step8bRejectsLateSendAndOnlySaysLongerPast13sFromOK() async throws {
    // Subcase A (Item 3): Enter pressed 3 s after OK -> "not proven: sent too late", nothing sent, repeat succeeds!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal([
            "", "", "4", "r",       // Attempt 1: late send -> refused, person presses r to repeat
            "", "3", "y", "y",      // Attempt 2: timely send -> passes
            "q"
        ])
        var attemptCount = 0
        terminal.onWrite = { text in
            if text.contains("Ask the person to press Home on the TV remote now.") {
                tv.simulateHomePress()
            }
        }
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press Enter AT ONCE to send YouTube") {
                attemptCount += 1
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
                if attemptCount == 1 {
                    // Simulate OK having happened 3.0 s ago (> 2.0 s limit)
                    tv.setJellyfinOKAt(ProcessInfo.processInfo.systemUptime - 3.0)
                } else {
                    tv.setJellyfinOKAt(ProcessInfo.processInfo.systemUptime)
                }
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let rec = try await runner.run()
        let s8b = try #require(rec.steps.first(where: { $0.id == "step8b" }))
        #expect(s8b.attempts.count == 2)
        #expect(s8b.attempts[0].note == "sentTooLate")
        #expect((s8b.attempts[0].okToSendMs ?? 0) >= 2500)
        #expect(s8b.attempts[0].actionSent == nil)
        #expect(terminal.output.contains("Not proven: sent too late"))
        #expect(s8b.attempts[1].actionSent == "YouTube")
        #expect(s8b.attempts[1].exactMatch == true)
        #expect(tv.sentActions.filter { $0 == "native:YouTube" }.count == 1)
    }

    // Subcase B (Item 3): Late send NOT repeated still reports "Not proven: sent too late" even if operator answers y
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal(["", "", "3", "y", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press Enter AT ONCE to send YouTube") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
                tv.setJellyfinOKAt(ProcessInfo.processInfo.systemUptime - 3.0)
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let rec = try await runner.run()
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
        #expect(dec.answer.contains("Not proven: sent too late"))
        #expect(!dec.decision.contains("enough"))
    }

    // Subcase C (Item 17): Jellyfin comes back WITHIN 13 s from OK -> must NOT say "longer"
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        var t = ProbeTiming.fastTest
        t.step8bHoldSeconds = 0.25
        t.step8bHoldLimitMs = 13_000
        let terminal = ScriptedTerminal(["", "", "4", "y", "n", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press Enter AT ONCE to send YouTube") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
                tv.emitJellyfinChildEvent()
            }
            return nil
        }
        terminal.onWrite = { text in
            if text.contains("YouTube opened at ") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: t, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let rec = try await runner.run()
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
        #expect(!dec.decision.contains("must be longer"))
        #expect(dec.decision.contains("within 13 s from OK"))
    }

    // Subcase D (Item 17): Jellyfin comes back PAST 13 s from OK -> MUST say "the 13 s hold must be longer"
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.appDelayMs = [.youtube: 40]
        let tv = FakeProbeTV(behavior: b)
        var t = ProbeTiming.fastTest
        t.step8bHoldSeconds = 0.25
        t.step8bHoldLimitMs = 20 // Scaled threshold for fast test: lostMs (~45 ms) > 20 ms simulates past 13 s from OK
        let terminal = ScriptedTerminal(["", "", "4", "y", "n", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press Enter AT ONCE to send YouTube") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
                tv.emitJellyfinChildEvent()
            }
            return nil
        }
        terminal.onWrite = { text in
            if text.contains("YouTube opened at ") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: t, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let rec = try await runner.run()
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
        #expect(dec.decision.contains("past 13 s from OK"))
        #expect(dec.decision.contains("must be longer"))
    }
}

/// Item 4: Step 9 requires `bootHome` as the first power-on reading (rejects `home`/other screens)
/// and explains what a pass does and doesn't prove.
@MainActor
@Test func item4Step9RequiresBootHomeAndExplainsPassLimits() async throws {
    // First power-on reading is `home` (NOT bootHome) -> refused, nothing sent, cannot pass!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.powerOnLaunchWorks = true
        let tv = FakeProbeTV(behavior: b)
        let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil, exactMatch: false,
                                     slotMatch: false, shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                     messageKind: "none", personSees: nil)
        let home = ProbeReadingRecord(elapsedMs: 25, readingClass: "home", recordedApp: nil, exactMatch: true,
                                      slotMatch: true, shortFingerprint: "111111111111", slotShortFingerprint: "111100000000",
                                      messageKind: "recorded", personSees: nil)
        let terminal = ScriptedTerminal(["", "3", "y", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("Ready?") {
                tv.enqueueReadings([off, home])
                tv.setState(readingClass: "home", app: nil, exact: true, live: false)
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "9"
        )
        let rec = try await runner.run()
        #expect(tv.sentActions.isEmpty)
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 9") }))
        #expect(dec.answer.contains("not bootHome"))
        #expect(!dec.answer.hasPrefix("Pass"))
    }

    // First power-on reading is `bootHome` and launch works -> passes and states what pass does/doesn't prove!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.powerOnLaunchWorks = true
        let tv = FakeProbeTV(behavior: b)
        let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil, exactMatch: false,
                                     slotMatch: false, shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                     messageKind: "none", personSees: nil)
        let boot = ProbeReadingRecord(elapsedMs: 25, readingClass: "bootHome", recordedApp: nil, exactMatch: false,
                                      slotMatch: true, shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                      messageKind: "other", personSees: nil)
        let terminal = ScriptedTerminal(["", "3", "y", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("Ready?") {
                tv.enqueueReadings([off, boot])
                tv.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "9"
        )
        let rec = try await runner.run()
        #expect(tv.sentActions == ["native:YouTube"])
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 9") }))
        #expect(dec.answer.hasPrefix("Pass from bootHome"))
        #expect(dec.decision.contains("does not prove"))
        #expect(dec.decision.contains("reopens Vizio Home"))
    }
}

/// Item 5: Match times are measured AFTER the reading returns, not before.
@MainActor
@Test func item5MatchTimeMeasuredAfterReadReturns() async throws {
    @MainActor
    final class SlowReadProbeTV: ProbeTV {
        let inner: FakeProbeTV
        let delayOnMatchMs: Int
        init(inner: FakeProbeTV, delayOnMatchMs: Int) {
            self.inner = inner
            self.delayOnMatchMs = delayOnMatchMs
        }
        var recordedApps: Set<NativeApp> { inner.recordedApps }
        var hasRecordedHome: Bool { inner.hasRecordedHome }
        var launcherURL: String { inner.launcherURL }
        var jellyfinURL: String { inner.jellyfinURL }
        var probePageURL: String { inner.probePageURL }
        var isAutoReturnPaused: Bool { inner.isAutoReturnPaused }
        func setAutoReturnPaused(_ paused: Bool) { inner.setAutoReturnPaused(paused) }
        func isConnected() async -> Bool { await inner.isConnected() }
        func launcherLive() async -> Bool { await inner.launcherLive() }
        func readDetailed(elapsedMs: Int) async throws -> ProbeReadingRecord {
            if inner.currentApp == "Disney+" {
                try? await Task.sleep(for: .milliseconds(delayOnMatchMs))
            }
            return try await inner.readDetailed(elapsedMs: elapsedMs)
        }
        func launchNative(_ app: NativeApp) async throws -> ProbeDispatchOutcome { try await inner.launchNative(app) }
        func launchLauncher() async throws -> ProbeDispatchOutcome { try await inner.launchLauncher() }
        func launchJellyfinDirect() async throws -> ProbeDispatchOutcome { try await inner.launchJellyfinDirect() }
        func launchProbePageDirect() async throws -> ProbeDispatchOutcome { try await inner.launchProbePageDirect() }
        func launchRecordedHome() async throws -> ProbeDispatchOutcome { try await inner.launchRecordedHome() }
        func triggerProbeHandoff() async throws -> Bool { try await inner.triggerProbeHandoff() }
        func pumpHost() async throws { try await inner.pumpHost() }
        func waitForHostEvent(timeout: TimeInterval) async { await inner.waitForHostEvent(timeout: timeout) }
        func markJellyfinRaceStart() { inner.markJellyfinRaceStart() }
        func jellyfinOpenBegan() async -> Bool { await inner.jellyfinOpenBegan() }
        func jellyfinOKTimestamp() -> TimeInterval? { inner.jellyfinOKTimestamp() }
        func jellyfinReleaseTimestamp() -> TimeInterval? { inner.jellyfinReleaseTimestamp() }
        func drainAutoSends() -> [String] { inner.drainAutoSends() }
        func close() async { await inner.close() }
    }

    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    let tv = SlowReadProbeTV(inner: FakeProbeTV(), delayOnMatchMs: 120)
    var t = ProbeTiming.fastTest
    t.launchWatchSeconds = 2.0
    let terminal = ScriptedTerminal(["", "", "3", "y", "q"])
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "5"
    )
    let rec = try await runner.run()
    let s5 = try #require(rec.steps.first(where: { $0.id == "step5" }))
    let disney = try #require(s5.attempts.first(where: { $0.subLabel == "Disney+" }))
    let matchMs = try #require(disney.matchMs)
    #expect(matchMs >= 100, "matchMs (\(matchMs)) must include the 120 ms read duration")
}

/// Item 6: Step G1 reads after Back; if Back already exited to Vizio Home, Home is recorded as not tested.
@MainActor
@Test func item6StepG1ReadsAfterBackAndDoesNotCreditHomeIfAlreadyOnHome() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    let tv = FakeProbeTV()
    let terminal = ScriptedTerminal(["", "y", "", "y", "", "y", "", "1", "y", "q"])
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("press Back on the TV remote") {
            // Simulate Back exiting the test page straight to Vizio Home!
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        }
        return nil
    }
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "G1"
    )
    let rec = try await runner.run()
    let g1 = try #require(rec.steps.first(where: { $0.id == "stepG1" }))
    #expect(g1.attempts[0].homeButtonNotTested == true)
    #expect(g1.attempts[0].homeBroughtHafaTVBack == nil)
    #expect(g1.attempts[0].exactMatch == false)
    let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step G1") }))
    #expect(dec.answer.contains("HomeBack=not tested"))
    #expect(dec.decision.contains("Home button not tested"))
}

/// Item 7: Step G1 reports "not tested" (not "SSE failed/slow") when 0 batches were sent in Phase 1.
@MainActor
@Test func item7StepG1ZeroBatchesSentMeansNotTested() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var m = ProbeServerMetrics()
    m.tvLoaded = true
    m.userAgent = "SyntheticTV/66.0"
    m.capabilities = ProbeCapabilities(eventSource: true, sseConnected: true, canvas: true, svg: true, fetch: true, requestAnimationFrame: true)
    m.sse = ProbeDrawModeMetrics() // 0 batches sent in Phase 1!
    m.fetchLoop = ProbeDrawModeMetrics(batchesSent: 4, batchesDrawn: 4, missingPieces: 0, sequenceGapsReported: 0,
                                       medianDelayMs: 55.0, p95DelayMs: 70.0, maxDelayMs: 80.0, medianRawAckMs: 56.0,
                                       frames: 20, slowFramesOver34ms: 0, medianFrameMs: 16.6, p95FrameMs: 17.0, maxFrameMs: 17.5)
    let tv = FakeProbeTV()
    let terminal = ScriptedTerminal(["", "y", "", "y", "", "y", "", "1", "y", "q"])
    terminal.onWrite = { text in
        if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(metrics: m), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "G1"
    )
    let rec = try await runner.run()
    let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step G1") }))
    #expect(!dec.decision.contains("SSE failed/slow"))
    #expect(dec.decision.contains("SSE not tested (0 batches sent)"))
    #expect(dec.answer.contains("SSE not tested (0 batches sent)"))
}

/// Item 9: Step G2 waits up to handoffWaitSeconds for the page to load before stopping its server.
@MainActor
@Test func item9StepG2WaitsForTVPageLoadBeforeStoppingServer() async throws {
    @MainActor
    final class DelayedLoadServer: ProbeTestServer {
        private(set) var isRunning = false
        private var snapshotCalls = 0
        private var loaded = false

        func start(mode: ProbeServerMode) async throws -> ProbeServerStartInfo {
            isRunning = true
            snapshotCalls = 0
            loaded = false
            return ProbeServerStartInfo(port: 8758, tvUrl: "https://placeholder.shimizu-technology.com:8758/", phoneUrl: nil)
        }
        func switchToPoll() async throws {}
        func snapshot() async -> ProbeServerMetrics {
            snapshotCalls += 1
            if snapshotCalls >= 3 { loaded = true }
            var m = ProbeServerMetrics()
            m.tvLoaded = loaded
            return m
        }
        func stop() async -> ProbeServerMetrics {
            isRunning = false
            var m = ProbeServerMetrics()
            m.tvLoaded = loaded
            return m
        }
    }

    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    let tv = FakeProbeTV()
    let srv = DelayedLoadServer()
    let terminal = ScriptedTerminal(["", "", "1", "y", "q"])
    terminal.onWrite = { text in
        if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Vizio Home is showing") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        }
        return nil
    }
    var t = ProbeTiming.fastTest
    t.handoffWaitSeconds = 1.0
    let runner = ProbeRunner(
        tv: tv, server: srv, terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "G2"
    )
    let rec = try await runner.run()
    let g2 = try #require(rec.steps.first(where: { $0.id == "stepG2" }))
    #expect(g2.attempts[0].serverMetrics?.tvLoaded == true)
    #expect(g2.attempts[0].exactMatch == true)
    let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step G2") }))
    #expect(dec.answer.hasPrefix("Pass"))
}

/// Item 10: InteractiveTerminal clears typed-ahead input on a real PTY before each prompt.
@MainActor
@Test func item10InteractiveTerminalFlushesTypedAheadInputOnRealPTY() async throws {
    var master: Int32 = -1
    var slave: Int32 = -1
    #expect(openpty(&master, &slave, nil, nil, nil) == 0)
    defer {
        if master >= 0 { close(master) }
        if slave >= 0 { close(slave) }
    }
    // Pre-buffer two extra Enters BEFORE readLine is called!
    let extraEnters = Array("\n\n".utf8)
    _ = extraEnters.withUnsafeBytes { Darwin.write(master, $0.baseAddress!, extraEnters.count) }
    try await Task.sleep(for: .milliseconds(30))

    let term = InteractiveTerminal(inputFD: slave, outputFD: slave)
    let readTask = Task { @MainActor in
        await term.readLine(prompt: "Ready? ")
    }
    // Wait until prompt is written, then send the intended answer `"s\n"`.
    try await Task.sleep(for: .milliseconds(80))
    let realAnswer = Array("s\n".utf8)
    _ = realAnswer.withUnsafeBytes { Darwin.write(master, $0.baseAddress!, realAnswer.count) }
    let result = await readTask.value
    #expect(result == "s", "Typed-ahead extra Enters must be cleared before reading the prompt")
}

/// Item 11: Two slow Home presses do NOT end the session; tool asks again and only counts a failure after Vizio Home was seen.
@MainActor
@Test func item11TwoSlowHomePressesAskAgainWithoutEndingSession() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var b = FakeProbeTV.Behavior()
    b.initialClass = "launcher"
    b.initialLive = false
    let tv = FakeProbeTV(behavior: b)
    var t = ProbeTiming.fastTest
    t.homeReturnWaitSeconds = 0.04
    let terminal = ScriptedTerminal([
        "",             // Step 1 Ready
        "",             // Retry #1 after 1st slow Home timeout
        "",             // Retry #2 after 2nd slow Home timeout (on this try person presses Home!)
        "1", "y",       // Step 1 completes!
        "q"
    ])
    var retryCount = 0
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("press Enter to wait again") {
            retryCount += 1
            if retryCount == 2 {
                tv.simulateHomePress()
            }
        }
        return nil
    }
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let rec = try await runner.run()
    #expect(retryCount == 2)
    #expect(rec.stopReason != "homeReturnFailedTwice")
    let s1 = try #require(rec.steps.first(where: { $0.id == "step1" }))
    #expect(s1.status == "completed")
    #expect(s1.attempts[0].exactMatch == true)
}

/// Item 12: Connection lost at a prompt prints the full ready-to-paste resume command;
/// connection lost during a send still asks what the person saw and prints the full resume command.
@MainActor
@Test func item12ConnectionLostAtPromptAndSendPrintsFullResumeCommandAndAsksPersonSees() async throws {
    // Subcase A: Connection drops while waiting at a prompt -> prints full ready-to-paste resume command
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal(["", "1", "y"])
        terminal.onAsyncPrompt = { prompt in
            if prompt.contains("Ready?") && terminal.output.contains("Step 2 [") {
                tv.failNextReadWithDrop()
                await tv.close()
                try? await Task.sleep(for: .milliseconds(150))
            }
        }
        let recorder = try ProbeRecorder(outDir: outDir.path)
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: recorder, timing: .fastTest, rehearsal: false,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            resumeCommandPrefix: "/path/to/probe-copy/hafa-tv-home --config /path/to/probe-copy/config.json probe"
        )
        let rec = try await runner.run()
        #expect(rec.outcome == "connectionLost")
        #expect(terminal.output.contains("/path/to/probe-copy/hafa-tv-home --config /path/to/probe-copy/config.json probe --resume '\(recorder.fileURL.path)' --from 2"))
    }

    // Subcase B: Send reply is lost during Step 5 Disney+ -> STILL asks what person saw and prints full resume command!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal([
            "",         // Step 5 Ready
            "",         // Disney+ Ready -> send drops!
            "3"         // Person reports what they saw after the lost reply!
        ])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("Ready?") && terminal.output.contains("Step 5 · Disney+") {
                tv.failNextSendWithDrop()
            }
            return nil
        }
        let recorder = try ProbeRecorder(outDir: outDir.path)
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: recorder, timing: .fastTest, rehearsal: false,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "5",
            resumeCommandPrefix: "/path/to/probe-copy/hafa-tv-home --config /path/to/probe-copy/config.json probe"
        )
        let rec = try await runner.run()
        #expect(rec.outcome == "connectionLost")
        let s5 = try #require(rec.steps.first(where: { $0.id == "step5" }))
        let disney = try #require(s5.attempts.first(where: { $0.subLabel == "Disney+" }))
        #expect(disney.personSees == "the app", "Must still ask what the person saw when a send reply is lost")
        #expect(terminal.output.contains("/path/to/probe-copy/hafa-tv-home --config /path/to/probe-copy/config.json probe --resume '\(recorder.fileURL.path)' --from 5"))
    }
}

/// Item 13: Resuming and skipping or stopping leaves previously proven results untouched.
@MainActor
@Test func item13ResumingAndSkippingOrStoppingLeavesProvenResultsAlone() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    // First run completes Steps 1..5 cleanly
    let tv1 = FakeProbeTV()
    let term1 = ScriptedTerminal([
        "", "1", "y",                       // Step 1 pass
        "", "", "4", "", "4", "", "4", "y", // Step 2 pass
        "", "4", "3", "y",                  // Step 3 pass
        "", "", "3", "1", "y",              // Step 4 pass
        "", "", "3", "y", "", "3", "y", "", "3", "y", "", "3", "y", // Step 5 all 4 pass
        "q"                                 // Stop at Step 6
    ])
    wireStandardTransitions(tv1, terminal: term1)
    let recorder1 = try ProbeRecorder(outDir: outDir.path)
    let r1 = ProbeRunner(
        tv: tv1, server: MockProbeServer(), terminal: term1, recorder: recorder1,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let rec1 = try await r1.run()
    #expect(rec1.summary?.phoneApps == ["YouTube", "Disney+", "Hulu", "Peacock", "Netflix"])

    // Resume from Step 1, skip Step 1, stop at Step 2 -> Step 1 & Step 2 MUST stay completed & passing!
    let (rec2Recorder, loaded1) = try ProbeRecorder.loadForResume(filePath: recorder1.fileURL.path)
    let r2 = ProbeRunner(
        tv: FakeProbeTV(), server: MockProbeServer(), terminal: ScriptedTerminal(["s", "q"]),
        recorder: rec2Recorder, timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        initialRecord: loaded1, startFromStepCode: "1"
    )
    let rec2 = try await r2.run()
    #expect(rec2.steps.first(where: { $0.id == "step1" })?.status == "completed")
    #expect(rec2.steps.first(where: { $0.id == "step2" })?.status == "completed")
    #expect(rec2.summary?.decisions.first(where: { $0.question.contains("Step 1") })?.answer.hasPrefix("Pass") == true)

    // Resume from Step 5, enter Step 5, skip Disney+, stop at Hulu -> Step 5 & all 4 apps MUST stay passing!
    let (rec3Recorder, loaded2) = try ProbeRecorder.loadForResume(filePath: recorder1.fileURL.path)
    let r3 = ProbeRunner(
        tv: FakeProbeTV(), server: MockProbeServer(), terminal: ScriptedTerminal(["", "s", "q"]),
        recorder: rec3Recorder, timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        initialRecord: loaded2, startFromStepCode: "5"
    )
    let rec3 = try await r3.run()
    #expect(rec3.steps.first(where: { $0.id == "step5" })?.status == "completed")
    #expect(rec3.summary?.phoneApps == ["YouTube", "Disney+", "Hulu", "Peacock", "Netflix"])
}

/// Item 14: Writing to a closed output descriptor does not crash InteractiveTerminal so normal cleanup runs.
@MainActor
@Test func item14InteractiveTerminalIgnoresWriteErrorsOnClosedDescriptor() async throws {
    var fds: [Int32] = [-1, -1]
    #expect(pipe(&fds) == 0)
    close(fds[0]) // Close read end so writing to fds[1] triggers EPIPE!
    defer { close(fds[1]) }

    let term = InteractiveTerminal(inputFD: fds[1], outputFD: fds[1])
    // Must not raise SIGPIPE or NSFileHandleOperationException!
    term.write("Testing closed terminal write\n")
    let line = await term.readLine(prompt: "Prompt on closed fd: ")
    #expect(line == nil)
}

/// Item 15: Clock starts on Step 1's Enter (not before), saves elapsed time, and resumes from there.
@MainActor
@Test func item15ClockStartsOnStep1EnterAndCarriesOverAcrossResume() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }

    var fakeTime: TimeInterval = 5000
    var advancedPreEnter = false
    let tv1 = FakeProbeTV()
    let term1 = ScriptedTerminal(["", "1", "y", "q"])
    term1.onPrompt = { prompt, _ in
        if !advancedPreEnter && prompt.contains("Ready?") && term1.output.contains("Step 1 [") {
            advancedPreEnter = true
            // 3 minutes pass BEFORE pressing Enter on Step 1 (e.g. scanning QR) -> must NOT count!
            fakeTime += 180
        } else if prompt.contains("Did Hafa TV stay on screen") {
            // 10 minutes pass DURING Step 1 -> MUST count and be saved!
            fakeTime += 600
        }
        return nil
    }
    let recorder1 = try ProbeRecorder(outDir: outDir.path)
    let r1 = ProbeRunner(
        tv: tv1, server: MockProbeServer(), terminal: term1, recorder: recorder1,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        sessionClock: { fakeTime }
    )
    let rec1 = try await r1.run()
    let savedElapsed = try #require(rec1.elapsedSeconds)
    #expect(savedElapsed >= 599 && savedElapsed <= 601, "Expected ~600 s elapsed (excluding 180 s pre-Enter wait), got \(savedElapsed)")

    // Resume from Step 2 and advance 20.5 more minutes -> total 30.5 min >= 30 min stops before Step 3!
    let (recorder2, loaded) = try ProbeRecorder.loadForResume(filePath: recorder1.fileURL.path)
    var resumeTime: TimeInterval = 9000
    let tv2 = FakeProbeTV()
    let term2 = ScriptedTerminal(["", "", "4", "", "4", "", "4", "y", "", "4", "3", "y"])
    term2.onPrompt = { prompt, _ in
        if prompt.contains("Jellyfin is loading") {
            tv2.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
        } else if prompt.contains("Did Jellyfin open from Hafa TV") {
            resumeTime += 20.5 * 60
        }
        return nil
    }
    let r2 = ProbeRunner(
        tv: tv2, server: MockProbeServer(), terminal: term2, recorder: recorder2,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        sessionClock: { resumeTime },
        initialRecord: loaded, startFromStepCode: "2"
    )
    let rec2 = try await r2.run()
    #expect(rec2.outcome == "stoppedAtClockLimit")
    #expect(rec2.stopReason == "clockLimit")
    #expect(rec2.steps.first(where: { $0.id == "step3" })?.status == "notProven")
}

/// Item 18: Unfinished-action check refuses Turn.json when step == "sending" or corrupt, and allows "closed".
@Test func item18UnfinishedJournalDetectionCatchesTurnJsonSendingAndCorrupt() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }

    let turnURL = dir.appendingPathComponent("Turn.json")
    let closedTurn = TurnFile(
        turn: TurnRecord(id: "t1", turnNumber: 1, kind: .automaticReturn(attempt: 1),
                         step: .closed, outcome: .opened, reason: nil, pauseEnded: false, updatedAt: Date()),
        lastPhoneAction: nil
    )
    try closedTurn.encoded().write(to: turnURL)
    #expect(!Configuration.hasUnfinishedJournal(in: dir.path))

    let sendingTurn = TurnFile(
        turn: TurnRecord(id: "t2", turnNumber: 2, kind: .tile,
                         step: .sending, outcome: nil, reason: nil, pauseEnded: false, updatedAt: Date()),
        lastPhoneAction: nil
    )
    try sendingTurn.encoded().write(to: turnURL)
    #expect(Configuration.hasUnfinishedJournal(in: dir.path))

    try Data("not-json".utf8).write(to: turnURL)
    #expect(Configuration.hasUnfinishedJournal(in: dir.path))
}

/// Items 19 & 20: validate refuses missing/forbidden probePort with clear diagnostic,
/// and live preflight refuses a loaded service with REFUSED: before locking stateDir.
@Test func items19And20ValidateProbePortAndPreflightRefusedBeforeLock() throws {
    for badPort in [nil, 0, 80, 1023, 8753, 8754, 8755, 8756, 65536] {
        #expect(throws: HomeError.invalidProbePort) {
            try ProbePreflight.validateProbePort(badPort)
        }
    }
    let portDiag = diagnostic(HomeError.invalidProbePort)
    #expect(portDiag.contains("probePort"))
    #expect(portDiag.hasPrefix("REFUSED:"))

    // Item 20: even when stateDir lock is held, liveProbePreflight refuses with REFUSED: service running!
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let priv = try PrivateDirectory(dir.path)
    let lock = try priv.lock()
    defer { try? lock.close() }
    #expect(throws: HomeError.serviceRunning) {
        try Home.liveProbePreflight(
            probePort: 8758,
            checkNormalServiceStopped: { false },
            checkUnfinishedAction: { false }
        )
    }
    let serviceDiag = diagnostic(HomeError.serviceRunning)
    #expect(serviceDiag.hasPrefix("REFUSED: The normal TV service is still running."))
    #expect(!serviceDiag.contains("Another operation owns this state"))
}

/// Item 23: LiveProbeTV does NOT accept the Hafa TV launcher address as proof that Jellyfin opened.
@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func item23LiveProbeTVDoesNotConfirmJellyfinOnLauncherAddress() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    defer { Task { await h.cleanup() } }

    // Bring Hafa TV live via automatic return
    h.liveTV.setAutoReturnPaused(false)
    let liveEnd = ProcessInfo.processInfo.systemUptime + 4.0
    while !(await h.liveTV.launcherLive()) && ProcessInfo.processInfo.systemUptime < liveEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.05)
    }
    #expect(await h.liveTV.launcherLive() == true)
    h.liveTV.setAutoReturnPaused(true)

    // TV chooses Jellyfin and fetches index -> child enters confirmingJellyfin,
    // while TV /app/current STILL reports launcherURL (Hafa TV address!).
    h.state.setLauncher()
    await Task.detached {
        h.state.callControl("/tv-choose-jellyfin", body: ["fetchIndex": true])
    }.value

    // Pump while TV reports launcherURL: MUST reach confirmingJellyfin and MUST NOT confirm!
    let confirmWaitEnd = ProcessInfo.processInfo.systemUptime + 3.0
    while h.liveTV.currentHostState != .confirmingJellyfin && ProcessInfo.processInfo.systemUptime < confirmWaitEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.04)
    }
    #expect(h.liveTV.currentHostState == .confirmingJellyfin)
    for _ in 0..<8 {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.04)
    }
    #expect(h.liveTV.currentHostState == .confirmingJellyfin,
            "Hafa TV launcher address must NOT confirm Jellyfin (got \(String(describing: h.liveTV.currentHostState)))")

    // Now switch TV /app/current to jellyfinURL -> MUST confirm Jellyfin cleanly!
    h.state.setJellyfin()
    let doneEnd = ProcessInfo.processInfo.systemUptime + 3.0
    while h.liveTV.currentHostState != .confirmedJellyfin && ProcessInfo.processInfo.systemUptime < doneEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.04)
    }
    #expect(h.liveTV.currentHostState == .confirmedJellyfin)
    await h.cleanup()
}

// MARK: - Rework 5 Regression Tests (Merge + Items 1–7)

/// Merge checks: Settings decodes probePort with main's CodingKeys/init(from:),
/// a closed Turn.json with reason `alreadyHome` counts as finished, lock refusal works,
/// and probe never creates main's phone control socket.
@MainActor
@Test func rework5MergeConfigDecodesProbePortAlreadyHomeTurnAndNoPhoneControl() async throws {
    let base = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: base) }
    let stateDir = base.appendingPathComponent("state")
    let photosDir = base.appendingPathComponent("photos")
    let statusDir = base.appendingPathComponent("status")
    try FileManager.default.createDirectory(at: stateDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    try FileManager.default.createDirectory(at: photosDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    try FileManager.default.createDirectory(at: statusDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o750])

    let reviewFile = base.appendingPathComponent("review.json")
    let reviewJSON = """
    {"launcherHost":"placeholder.shimizu-technology.com","frontendAddress":"10.0.0.10","serverAddress":"10.0.0.30","operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,"licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}
    """
    try Data(reviewJSON.utf8).write(to: reviewFile)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: reviewFile.path)

    let cfgFile = base.appendingPathComponent("config.json")
    let cfgJSON: [String: Any] = [
        "hostname": "placeholder.shimizu-technology.com",
        "localAddress": "10.0.0.10",
        "certificate": base.appendingPathComponent("cert.pem").path,
        "key": base.appendingPathComponent("key.pem").path,
        "jellyfinServer": "10.0.0.30",
        "reviewFile": reviewFile.path,
        "stateDir": stateDir.path,
        "photosDir": photosDir.path,
        "probePort": 8758,
        "phoneActions": ["youtube"]
    ]
    try JSONSerialization.data(withJSONObject: cfgJSON).write(to: cfgFile)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: cfgFile.path)

    // probePort MUST be decoded (not silently ignored by main's CodingKeys/init(from:))
    let loaded = try Settings.load(file: cfgFile)
    #expect(loaded.probePort == 8758)
    #expect(loaded.phoneActions == .list(["youtube"]))
    #expect(try ProbePreflight.validateProbePort(loaded.probePort) == 8758)

    // Finished Turn.json with reason `alreadyHome` must be read as finished (not unfinished)
    let turnURL = stateDir.appendingPathComponent("Turn.json")
    let alreadyHomeTurn = TurnFile(
        turn: TurnRecord(id: "t-ah", turnNumber: 1, kind: .phone(action: "return"),
                         step: .closed, outcome: .notSent, reason: .alreadyHome,
                         pauseEnded: false, updatedAt: Date()),
        lastPhoneAction: PhoneActionRecord(id: "t-ah", action: "return", outcome: .notSent,
                                           reason: .alreadyHome, pauseEnded: false, updatedAt: Date())
    )
    try alreadyHomeTurn.encoded().write(to: turnURL)
    #expect(!Configuration.hasUnfinishedJournal(in: stateDir.path))

    // Holding stateDir lock still refuses another sender with PairingFailure.busy
    let priv = try PrivateDirectory(stateDir.path)
    let lock = try priv.lock()
    defer { try? lock.close() }
    #expect(throws: PairingFailure.busy) {
        _ = try priv.lock()
    }

    // Running probe never creates main's phone control socket
    let runner = ProbeRunner(
        tv: FakeProbeTV(), server: MockProbeServer(), terminal: ScriptedTerminal(["q"]),
        recorder: try ProbeRecorder(outDir: base.path),
        timing: .fastTest, rehearsal: false,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    _ = try await runner.run()
    #expect(!FileManager.default.fileExists(atPath: statusDir.appendingPathComponent(ControlSocketLimits.socketName).path))
}

/// Item 1 (Blocker) — Step 8: pressing Home, opening Netflix, landing on a dead Hafa TV page,
/// or landing on an unknown screen must NEVER pass Step 8.
@MainActor
@Test func rework5Item1Step8RefusesHomeNetflixDeadPageAndUnknownScreen() async throws {
    let cases: [(name: String, cls: String, app: String?, live: Bool, personChoice: String)] = [
        ("home_honest", "home", nil, false, "2"),
        ("home_wrongAnswer4", "home", nil, false, "4"),
        ("netflix_honest", "recordedApp", "Netflix", false, "3"),
        ("netflix_wrongAnswer4", "recordedApp", "Netflix", false, "4"),
        ("deadHafaTV_honest", "launcher", nil, false, "1"),
        ("unknown_honest", "other", nil, false, "5"),
        ("unknown_wrongAnswer4", "other", nil, false, "4")
    ]
    for c in cases {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal([
            "",                 // Step 8 Ready
            "",                 // Enter after "press OK on Jellyfin and start playing"
            c.personChoice,     // What's on the TV now?
            "1", "y",           // Post-step sees + y (even if operator answers y!)
            "q"
        ])
        terminal.onWrite = { text in
            if text.contains("Ask the person to press Home on the TV remote now.") {
                tv.simulateHomePress()
            }
        }
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press OK on Jellyfin and start playing") {
                tv.setState(readingClass: c.cls, app: c.app, exact: c.cls != "other", live: c.live)
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8"
        )
        let rec = try await runner.run()
        let s8 = try #require(rec.steps.first(where: { $0.id == "step8" }))
        #expect(s8.attempts[0].actionSent == nil, "Case \(c.name) must send nothing")
        #expect(!tv.sentActions.contains("home"), "Case \(c.name) must not send Vizio Home")
        #expect(rec.summary?.returnFromJellyfinOffered == false, "Case \(c.name) must NOT pass Step 8")
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 8:") }))
        #expect(!dec.answer.hasPrefix("Pass"), "Case \(c.name) decision must not be Pass: \(dec.answer)")
    }
}

/// Item 1 (Blocker) — Step 8b: pressing Home, opening Netflix, landing on a dead Hafa TV page,
/// or landing on an unknown screen must NEVER pass Step 8b, and answering "n" to
/// "Did Jellyfin start to open before YouTube?" must also prevent a pass.
@MainActor
@Test func rework5Item1Step8bRefusesHomeNetflixDeadPageUnknownAndRequiresJellyfinBeforeYouTube() async throws {
    let badScreens: [(name: String, cls: String, app: String?, live: Bool, emitChildEvent: Bool)] = [
        ("home_noEvent", "home", nil, false, false),
        ("home_evenWithEvent", "home", nil, false, true),
        ("netflix_noEvent", "recordedApp", "Netflix", false, false),
        ("netflix_evenWithEvent", "recordedApp", "Netflix", false, true),
        ("deadHafaTV_noEvent", "launcher", nil, false, false),
        ("unknown_noEvent", "other", nil, false, false),
        ("unknown_evenWithEvent", "other", nil, false, true)
    ]
    for c in badScreens {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal(["", "", "3", "y", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press Enter AT ONCE to send YouTube") {
                tv.setState(readingClass: c.cls, app: c.app, exact: c.cls != "other", live: c.live)
                if c.emitChildEvent { tv.emitJellyfinChildEvent() }
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let rec = try await runner.run()
        let s8b = try #require(rec.steps.first(where: { $0.id == "step8b" }))
        #expect(s8b.attempts[0].actionSent == nil, "Case \(c.name) must not send YouTube")
        #expect(tv.sentActions.isEmpty, "Case \(c.name) must send nothing")
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
        #expect(!dec.answer.hasPrefix("Pass"), "Case \(c.name) must NOT pass Step 8b: \(dec.answer)")
    }

    // Even when child event fired and YouTube held 15 s, answering "n" to "Did Jellyfin start to open before YouTube?" prevents Pass!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal(["", "", "3", "n", "y", "q"])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("press Enter AT ONCE to send YouTube") {
                tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
                tv.emitJellyfinChildEvent()
            }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "8b"
        )
        let rec = try await runner.run()
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
        #expect(!dec.answer.hasPrefix("Pass"), "Answering n to Jellyfin-before-YouTube must NOT pass")
        #expect(dec.answer.contains("Not proven"))
        #expect(terminal.prompts.contains(where: { $0.contains("Did Jellyfin start to open before YouTube?") }))
    }
}

/// Item 1 (Blocker) on real LiveProbeTV: losing live Hafa TV (Home, Netflix, dead page, unknown)
/// without the Node child emitting its own Jellyfin event MUST NOT count as jellyfinOpenBegan.
@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func rework5Item1LiveProbeTVStep8bOnlyAcceptsChildJellyfinEvent() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    defer { Task { await h.cleanup() } }
    // Bring Hafa TV live
    h.liveTV.setAutoReturnPaused(false)
    let liveEnd = ProcessInfo.processInfo.systemUptime + 4.0
    while !(await h.liveTV.launcherLive()) && ProcessInfo.processInfo.systemUptime < liveEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.05)
    }
    #expect(await h.liveTV.launcherLive() == true)
    h.liveTV.setAutoReturnPaused(true)

    h.liveTV.markJellyfinRaceStart()
    // Simulate TV moving to Home, Netflix, dead page (clock advance kills heartbeat -> pageEnded), unknown
    h.state.setHome(boot: false)
    #expect(await h.liveTV.jellyfinOpenBegan() == false)
    #expect(h.liveTV.jellyfinReleaseTimestamp() == nil)

    if let nfID = h.appIDs[.netflix] {
        h.state.setApp(appID: nfID, namespace: 5, message: nil)
    }
    #expect(await h.liveTV.jellyfinOpenBegan() == false)
    #expect(h.liveTV.jellyfinReleaseTimestamp() == nil)

    // Advance child clock so Hafa TV heartbeat expires (dead page -> pageEnded/ended) without Jellyfin choice!
    h.state.setLauncher()
    await Task.detached { h.state.callControl("/advance-clock", body: ["ms": 20000]) }.value
    try await Task.sleep(for: .milliseconds(100))
    #expect(await h.liveTV.jellyfinOpenBegan() == false)
    #expect(h.liveTV.jellyfinReleaseTimestamp() == nil)
    await h.cleanup()
}

/// Item 2: Step 8b's lateness limit must NOT grow with operator lateness.
/// Enter 4.4 s after OK (with child release shortly after OK) must be rejected as sentTooLate.
@MainActor
@Test func rework5Item2Step8bLatenessLimitFixedAtChildEventAndRejects4400msLate() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    let tv = FakeProbeTV()
    let terminal = ScriptedTerminal(["", "", "3", "y", "q"])
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            // OK happened 4.4 s ago; child released 0.2 s after OK (4.2 s ago) -> limit is 2.2 s, NOT 5.0 s!
            let now = ProcessInfo.processInfo.systemUptime
            tv.emitJellyfinChildEvent(okAt: now - 4.4, releasedAt: now - 4.2)
        }
        return nil
    }
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "8b"
    )
    let rec = try await runner.run()
    let s8b = try #require(rec.steps.first(where: { $0.id == "step8b" }))
    #expect(s8b.attempts[0].note == "sentTooLate")
    #expect(s8b.attempts[0].actionSent == nil)
    #expect(tv.sentActions.isEmpty)
    let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
    #expect(dec.answer.contains("Not proven: sent too late"))
}

/// Item 2 on real LiveProbeTV: release timestamp is captured when the child event arrives,
/// so pressing Enter >2 s later is rejected as sentTooLate rather than stretching the limit.
@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func rework5Item2LiveProbeTVStep8bRejectsLateEnterAfterChildRelease() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var t = ProbeTiming.fastTest
    t.launchWatchSeconds = 4.0
    t.homeReturnWaitSeconds = 4.0
    t.step8bMaxOkToSendMs = 300 // Tight threshold so test finishes quickly while proving release time isn't stretched!

    let terminal = ScriptedTerminal(["", "", "4", "n", "q"])
    terminal.onAsyncPrompt = { prompt in
        if prompt.contains("press Enter AT ONCE to send YouTube") {
            h.state.setJellyfin()
            await Task.detached {
                h.state.callControl("/tv-choose-jellyfin", body: ["fetchIndex": true])
            }.value
            // Wait 600 ms (> 300 ms limit) AFTER child emits confirmingJellyfin while promptServingHost pumps!
            try? await Task.sleep(for: .milliseconds(600))
        }
    }
    let runner = ProbeRunner(
        tv: h.liveTV, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: false,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "8b"
    )
    let rec = try await runner.run()
    let launches = h.state.withLock { h.state.launchRequests }
    await h.cleanup()

    let s8b = try #require(rec.steps.first(where: { $0.id == "step8b" }))
    #expect(s8b.attempts[0].note == "sentTooLate")
    #expect(s8b.attempts[0].actionSent == nil)
    #expect(!launches.contains(where: { $0.contains("YouTube") }))
}

/// Item 3: Clock stops at 30 minutes, prints --more-time in the resume command,
/// resuming without --more-time stops immediately, and resuming WITH --more-time allows 15 more minutes.
@MainActor
@Test func rework5Item3ClockStopsAt30MinAndMoreTimeAdds15Min() async throws {
    // CLI flag parsing for --more-time
    #expect(try Command(["probe", "--resume", "/tmp/p.json", "--from", "2", "--more-time"]) ==
            .probe(outDir: nil, rehearse: false, resumeFile: "/tmp/p.json", fromStep: "2", moreTime: true))
    #expect(throws: HomeError.self) { try Command(["probe", "--out", "/tmp/p", "--more-time"]) }
    #expect(throws: HomeError.self) { try Command(["probe", "--resume", "/tmp/p.json", "--more-time", "--more-time"]) }

    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var clock1: TimeInterval = 1000
    let term1 = ScriptedTerminal(["", "1", "y"])
    term1.onPrompt = { prompt, _ in
        if prompt.contains("Did Hafa TV stay on screen") {
            clock1 += 30 * 60 + 10 // 30m 10s elapsed
        }
        return nil
    }
    let recorder1 = try ProbeRecorder(outDir: outDir.path)
    let r1 = ProbeRunner(
        tv: FakeProbeTV(), server: MockProbeServer(), terminal: term1, recorder: recorder1,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        sessionClock: { clock1 }
    )
    let rec1 = try await r1.run()
    #expect(rec1.outcome == "stoppedAtClockLimit")
    #expect(rec1.stopReason == "clockLimit")
    #expect(term1.output.contains("--resume '\(recorder1.fileURL.path)' --from 2 --more-time"))

    // Resuming WITHOUT --more-time stops immediately without running Step 2
    let (recNoMore, loaded1) = try ProbeRecorder.loadForResume(filePath: recorder1.fileURL.path)
    let termNoMore = ScriptedTerminal(["", "", "4", "", "4", "", "4", "y"])
    let rNoMore = ProbeRunner(
        tv: FakeProbeTV(), server: MockProbeServer(), terminal: termNoMore, recorder: recNoMore,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        initialRecord: loaded1, startFromStepCode: "2", moreTime: false
    )
    let outNoMore = try await rNoMore.run()
    #expect(outNoMore.outcome == "stoppedAtClockLimit")
    #expect(outNoMore.steps.first(where: { $0.id == "step2" })?.status == "notProven")

    // Resuming WITH --more-time allows 15 more minutes: Step 2 runs, then +15m 5s stops before Step 3!
    let (recMore, loaded2) = try ProbeRecorder.loadForResume(filePath: recorder1.fileURL.path)
    var clock2: TimeInterval = 5000
    let tv2 = FakeProbeTV()
    let term2 = ScriptedTerminal(["", "", "4", "", "4", "", "4", "y", "", "4", "3", "y"])
    term2.onPrompt = { prompt, _ in
        if prompt.contains("Jellyfin is loading") {
            tv2.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
        } else if prompt.contains("Did Jellyfin open from Hafa TV") {
            clock2 += 15 * 60 + 5 // Exceeds the +15 min extension
        }
        return nil
    }
    let rMore = ProbeRunner(
        tv: tv2, server: MockProbeServer(), terminal: term2, recorder: recMore,
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        sessionClock: { clock2 },
        initialRecord: loaded2, startFromStepCode: "2", moreTime: true
    )
    let outMore = try await rMore.run()
    #expect(outMore.steps.first(where: { $0.id == "step2" })?.status == "completed")
    #expect(outMore.outcome == "stoppedAtClockLimit")
    #expect(outMore.steps.first(where: { $0.id == "step3" })?.status == "notProven")
}

/// Item 4: Resuming at Step 5 on a dead Hafa TV page prepares Hafa TV BEFORE Disney+ attempt 1
/// so Disney+'s only repeat is not wasted.
@MainActor
@Test func rework5Item4ResumeStep5OnDeadHafaTVPreparesBeforeDisneyPlus() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    var b = FakeProbeTV.Behavior()
    b.initialClass = "launcher"
    b.initialExact = true
    b.initialLive = false // Dead Hafa TV page!
    let tv = FakeProbeTV(behavior: b)
    let terminal = ScriptedTerminal([
        "",             // Step 5 Ready
        "", "3", "y",   // Disney+ passes on attempt 1!
        "q"             // Stop at Hulu
    ])
    terminal.onWrite = { text in
        if text.contains("Ask the person to press Home on the TV remote now.") {
            tv.simulateHomePress()
        }
    }
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: .fastTest, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "5"
    )
    let rec = try await runner.run()
    let s5 = try #require(rec.steps.first(where: { $0.id == "step5" }))
    let disneyAttempts = s5.attempts.filter { $0.subLabel == "Disney+" }
    #expect(disneyAttempts.count == 1, "Disney+ must succeed on attempt 1 without wasting its repeat")
    #expect(disneyAttempts[0].actionSent == "Disney+")
    #expect(disneyAttempts[0].exactMatch == true)
    #expect(tv.sentActions == ["autoReturn:launcher", "native:Disney+"])
}

/// Item 6: Real LiveProbeTV sends NOTHING to the TV while automatic return is paused
/// (on bootHome, on home, and even if launchPending arrives after pausing).
@MainActor
@Test(.enabled(if: liveTestNode != nil), .timeLimit(.minutes(2)))
func rework5Item6LiveProbeTVSendsNothingWhileAutoReturnPaused() async throws {
    let h = try await LiveFakeTVHarness.start(initialHome: true)
    defer { Task { await h.cleanup() } }
    #expect(h.liveTV.isAutoReturnPaused == true)

    // 1) TV on bootHome while paused for >0.8 s (past Watcher dwell): ZERO sends!
    h.state.setHome(boot: true)
    let bootEnd = ProcessInfo.processInfo.systemUptime + 0.8
    while ProcessInfo.processInfo.systemUptime < bootEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.05)
    }
    #expect(h.state.withLock { h.state.launchRequests }.isEmpty, "Must send nothing on bootHome while paused")

    // 2) TV on Vizio Home while paused for >0.8 s (past Watcher dwell): ZERO sends!
    h.state.setHome(boot: false)
    let homeEnd = ProcessInfo.processInfo.systemUptime + 0.8
    while ProcessInfo.processInfo.systemUptime < homeEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.05)
    }
    #expect(h.state.withLock { h.state.launchRequests }.isEmpty, "Must send nothing on Vizio Home while paused")

    // 3) Unpause briefly to trigger `.start`, then re-pause BEFORE `launchPending` is handled: STILL zero sends!
    h.liveTV.setAutoReturnPaused(false)
    try await h.liveTV.pumpHost()
    try await Task.sleep(for: .milliseconds(600))
    try await h.liveTV.pumpHost()
    h.liveTV.setAutoReturnPaused(true)
    let pendingEnd = ProcessInfo.processInfo.systemUptime + 3.0
    while h.liveTV.answeredUnexpectedLaunchPending == 0 && ProcessInfo.processInfo.systemUptime < pendingEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.05)
    }
    #expect(h.liveTV.answeredUnexpectedLaunchPending >= 1)
    #expect(h.state.withLock { h.state.launchRequests }.isEmpty, "Must not send launcher when paused before launchPending")

    // 4) Now unpause -> launcher IS sent and Hafa TV becomes live!
    h.liveTV.setAutoReturnPaused(false)
    let liveEnd = ProcessInfo.processInfo.systemUptime + 4.0
    while !(await h.liveTV.launcherLive()) && ProcessInfo.processInfo.systemUptime < liveEnd {
        try await h.liveTV.pumpHost()
        await h.liveTV.waitForHostEvent(timeout: 0.05)
    }
    #expect(await h.liveTV.launcherLive() == true)
    #expect(!h.state.withLock { h.state.launchRequests }.isEmpty)
    await h.cleanup()
}

/// Item 7a: Step 8b's summary names the actual screen seen when YouTube is replaced by a non-Jellyfin screen.
@MainActor
@Test func rework5Item7aStep8bSummaryNamesNonJellyfinScreen() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    let tv = FakeProbeTV()
    var t = ProbeTiming.fastTest
    t.step8bHoldSeconds = 0.25
    let terminal = ScriptedTerminal(["", "", "2", "y", "n", "q"]) // Person saw Vizio Home (2)
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("press Enter AT ONCE to send YouTube") {
            tv.setState(readingClass: "jellyfin", app: nil, exact: true, live: false)
            tv.emitJellyfinChildEvent()
        }
        return nil
    }
    terminal.onWrite = { text in
        if text.contains("YouTube opened at ") {
            tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        }
    }
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "8b"
    )
    let rec = try await runner.run()
    let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step 8b") }))
    #expect(!dec.decision.contains("Jellyfin came back"), "Must not claim Jellyfin came back when Vizio Home appeared")
    #expect(dec.decision.contains("Vizio Home"))
    #expect(dec.answer.contains("Vizio Home"))
}

/// Item 7b: Step G1 asks about each drawing mode (SSE, 100 ms fetch) and Home return separately.
@MainActor
@Test func rework5Item7bStepG1AsksDrawingModesAndHomeSeparately() async throws {
    // Subcase A: SSE visual = n, 100 ms fetch visual = y, Home = y -> fallback to 100 ms fetch works!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal(["", "y", "", "n", "", "y", "", "1", "y", "q"])
        terminal.onWrite = { text in
            if text.contains("Ask the person to press Home on the TV remote now.") {
                tv.simulateHomePress()
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "G1"
        )
        let rec = try await runner.run()
        #expect(terminal.prompts.contains(where: { $0.contains("Phase 1 (SSE)?") }))
        #expect(terminal.prompts.contains(where: { $0.contains("Phase 2 (100 ms fetch)?") }))
        #expect(terminal.prompts.contains(where: { $0.contains("Did pressing Home bring Hafa TV back cleanly?") }))
        let g1 = try #require(rec.steps.first(where: { $0.id == "stepG1" }))
        #expect(g1.attempts[0].sseDrawAnswer == "n")
        #expect(g1.attempts[0].fetchDrawAnswer == "y")
        #expect(g1.attempts[0].homeReturnAnswer == "y")
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step G1") }))
        #expect(dec.decision.contains("100 ms fetch loop works as fallback"))
    }

    // Subcase B: SSE = y, fetch = y, Home = n -> G1 not proven due to Home!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal(["", "y", "", "y", "", "y", "", "1", "n", "q"])
        terminal.onWrite = { text in
            if text.contains("Ask the person to press Home on the TV remote now.") {
                tv.simulateHomePress()
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "G1"
        )
        let rec = try await runner.run()
        let dec = try #require(rec.summary?.decisions.first(where: { $0.question.contains("Step G1") }))
        #expect(dec.decision.contains("not proven"))
        #expect(dec.decision.contains("Home return answer was n"))
    }
}

/// Item 7c: Resume commands quote the recording path (both on connection drop and in summary).
@MainActor
@Test func rework5Item7cResumeCommandQuotesPathWithSpaces() async throws {
    let base = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: base) }
    let spacedDir = base.appendingPathComponent("probe dir with spaces")
    try FileManager.default.createDirectory(at: spacedDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])

    let tv = FakeProbeTV()
    let terminal = ScriptedTerminal([""])
    terminal.onPrompt = { prompt, _ in
        if prompt.contains("Ready?") { tv.failNextReadWithDrop() }
        return nil
    }
    let recorder = try ProbeRecorder(outDir: spacedDir.path)
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal, recorder: recorder,
        timing: .fastTest, rehearsal: false,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
    )
    let rec = try await runner.run()
    #expect(rec.outcome == "connectionLost")
    let quoted = "'\(recorder.fileURL.path)'"
    let matches = terminal.output.components(separatedBy: "--resume \(quoted) --from 1").count - 1
    #expect(matches >= 2, "Both inline connection-loss and summary resume commands must quote the recording path")
}

/// Item 7d: If the reply to the G1 handoff or an automatic return is lost, still ask what the person sees.
@MainActor
@Test func rework5Item7dLostReplyOnG1HandoffAndAutoReturnAsksPersonSees() async throws {
    // Subcase A: G1 handoff drops connection -> still asks what the person sees!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        let tv = FakeProbeTV()
        let terminal = ScriptedTerminal([
            "",     // G1 Ready -> handoff drops!
            "5"     // Person reports what they see after lost handoff reply!
        ])
        terminal.onPrompt = { prompt, _ in
            if prompt.contains("Ready?") { tv.failNextSendWithDrop() }
            return nil
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "G1"
        )
        let rec = try await runner.run()
        #expect(rec.outcome == "connectionLost")
        let g1 = try #require(rec.steps.first(where: { $0.id == "stepG1" }))
        #expect(g1.attempts[0].actionSent == "probeHandoff")
        #expect(g1.attempts[0].personSees == "something else")
    }

    // Subcase B: Step 1 automatic return drops connection -> still asks what the person sees!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.initialClass = "home"
        b.initialLive = false
        b.homeReturnWorks = false
        let tv = FakeProbeTV(behavior: b)
        let terminal = ScriptedTerminal([
            "",     // Step 1 Ready -> autoReturn starts and drops!
            "1"     // Person reports what they see after lost auto-return reply!
        ])
        terminal.onWrite = { text in
            if text.contains("Ending pause so automatic return opens Hafa TV") {
                tv.failNextReadWithDrop()
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
        )
        let rec = try await runner.run()
        #expect(rec.outcome == "connectionLost")
        let s1 = try #require(rec.steps.first(where: { $0.id == "step1" }))
        #expect(s1.attempts[0].actionSent == "autoReturn")
        #expect(s1.attempts[0].personSees == "Hafa TV")
    }
}

/// Item 7e: Step 9 tells the person to press Home first and states the off/wait/on time limits.
@MainActor
@Test func rework5Item7eStep9SaysPressHomeFirstAndTimeLimits() async throws {
    let outDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: outDir) }
    let tv = FakeProbeTV()
    var t = ProbeTiming.fastTest
    t.step9PowerOffTimeoutSeconds = 60
    t.step9PowerOffWaitSeconds = 0.02
    t.step9PowerOnTimeoutSeconds = 60
    let terminal = ScriptedTerminal(["", "2", "n", "q"])
    terminal.onWrite = { text in
        if text.contains("turn the TV OFF") {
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
    }
    let runner = ProbeRunner(
        tv: tv, server: MockProbeServer(), terminal: terminal,
        recorder: try ProbeRecorder(outDir: outDir.path),
        timing: t, rehearsal: true,
        checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
        startFromStepCode: "9"
    )
    _ = try await runner.run()
    #expect(terminal.output.contains("press Home"))
    #expect(terminal.output.contains("60 s"))
}

/// Item 7f: Two slow returns (over 10 s) ask instead of ending the session,
/// and a network drop while the TV restarts in Step 9 asks again without ending the session.
@MainActor
@Test func rework5Item7fTwoSlowReturnsAndStep9NetworkDropAskAgain() async throws {
    // Subcase A: Two slow returns (> launchWatchSeconds) ask the operator; pressing Enter continues session!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.homeReturnWorks = false
        let tv = FakeProbeTV(behavior: b)
        // Step 1 starts on Vizio Home -> slow return #1 -> repeat -> slow return #2 -> asks to continue -> Enter! -> finishes Step 1 -> Step 2 starts!
        tv.setState(readingClass: "home", app: nil, exact: true, live: false)
        let terminal = ScriptedTerminal([
            "",             // Step 1 Ready (slow return #1)
            "2", "r",       // Repeat Step 1 (slow return #2 -> asks whether to continue!)
            "",             // Enter to keep going (does NOT end session!)
            "2", "n",       // Finish Step 1
            "q"             // Reach Step 2 cleanly and quit!
        ])
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false }
        )
        let rec = try await runner.run()
        #expect(rec.stopReason != "homeReturnFailedTwice")
        #expect(terminal.output.contains("Step 2 ["), "Session must continue to Step 2 after pressing Enter on 2 slow returns")
    }

    // Subcase B: Network drop while TV restarts in Step 9 does NOT end session; asks again and completes Step 9 + reaches Step 7!
    do {
        let outDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: outDir) }
        var b = FakeProbeTV.Behavior()
        b.powerOnLaunchWorks = true
        let tv = FakeProbeTV(behavior: b)
        let terminal = ScriptedTerminal([
            "",             // Step 9 Ready
            "",             // Press Enter after network drop during off wait
            "",             // Press Enter after network drop during restart/on wait
            "3", "y",       // Step 9 sees YouTube, passes!
            "s"             // Step 7 reached and skipped!
        ])
        terminal.onWrite = { text in
            if text.contains("turn the TV OFF") {
                tv.failNextReadsTransiently(1)
                let off = ProbeReadingRecord(elapsedMs: 5, readingClass: "off", recordedApp: nil,
                                             exactMatch: false, slotMatch: false,
                                             shortFingerprint: "000000000000", slotShortFingerprint: "000000000000",
                                             messageKind: "none", personSees: nil)
                tv.enqueueReadings([off])
            } else if text.contains("turn the TV ON") {
                tv.failNextReadsTransiently(1)
                let boot = ProbeReadingRecord(elapsedMs: 25, readingClass: "bootHome", recordedApp: nil,
                                              exactMatch: false, slotMatch: true,
                                              shortFingerprint: "bbbbbbbbbbbb", slotShortFingerprint: "bbbb00000000",
                                              messageKind: "other", personSees: nil)
                tv.enqueueReadings([boot])
                tv.setState(readingClass: "bootHome", app: nil, exact: false, live: false)
            }
        }
        let runner = ProbeRunner(
            tv: tv, server: MockProbeServer(), terminal: terminal,
            recorder: try ProbeRecorder(outDir: outDir.path),
            timing: .fastTest, rehearsal: true,
            checkNormalServiceStopped: { true }, checkUnfinishedAction: { false },
            startFromStepCode: "9"
        )
        let rec = try await runner.run()
        #expect(rec.outcome == "completed")
        #expect(rec.stopReason == nil)
        let s9 = try #require(rec.steps.first(where: { $0.id == "step9" }))
        #expect(s9.status == "completed")
        #expect(s9.attempts[0].exactMatch == true)
        #expect(terminal.output.contains("Step 7 ["), "Session must continue to Step 7 after Step 9 network drop")
    }
}

/// Item 7g: Stale scratch folder cleanup removes ONLY the tool's own exact `<prefix><UUID>` directories
/// and never touches output folders, non-matching names, or symlinks.
@Test func rework5Item7gScratchCleanupRemovesOnlyExactPatternOwnedDirs() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let fm = FileManager.default

    let ownLive = dir.appendingPathComponent("hafa-tv-probe-home-" + UUID().uuidString)
    let ownRehearse = dir.appendingPathComponent("hafa-tv-rehearse-" + UUID().uuidString)
    let rehearseOut = dir.appendingPathComponent("hafa-tv-rehearse-out-" + UUID().uuidString)
    let badSuffix = dir.appendingPathComponent("hafa-tv-probe-home-not-a-uuid")
    let extraChars = dir.appendingPathComponent("hafa-tv-probe-home-" + UUID().uuidString + "-extra")
    let unrelated = dir.appendingPathComponent("unrelated-folder")
    let symTarget = dir.appendingPathComponent("real-target")
    let symMatching = dir.appendingPathComponent("hafa-tv-probe-home-" + UUID().uuidString)

    for u in [ownLive, ownRehearse, rehearseOut, badSuffix, extraChars, unrelated, symTarget] {
        try fm.createDirectory(at: u, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    }
    try fm.createSymbolicLink(atPath: symMatching.path, withDestinationPath: symTarget.path)

    let removed = ProbePreflight.cleanupStaleScratchFolders(in: dir)
    #expect(removed == 2)
    #expect(!fm.fileExists(atPath: ownLive.path))
    #expect(!fm.fileExists(atPath: ownRehearse.path))
    #expect(fm.fileExists(atPath: rehearseOut.path))
    #expect(fm.fileExists(atPath: badSuffix.path))
    #expect(fm.fileExists(atPath: extraChars.path))
    #expect(fm.fileExists(atPath: unrelated.path))
    #expect(fm.fileExists(atPath: symTarget.path))
    var st = stat()
    #expect(lstat(symMatching.path, &st) == 0, "Symlink must not be followed or removed")
}

