import Darwin
import Foundation
import os
import Testing
@testable import HafaTVHome
import HafaTVOperator
import HafaTVOperatorPairing
@testable import HafaTVPairing

private let journeyNode = ProcessInfo.processInfo.environment["HAFATV_E2E_NODE"]
private let journeyWanted = ProcessInfo.processInfo.environment["HAFATV_E2E_GAMES"] == "1" && journeyNode != nil

private let jTarget = try! Target(
    stableID: "synthetic-journey-tv", model: "V655-G9", leafSHA256: Data(repeating: 7, count: 32)
)
private let jLauncherName = "launcher.example.test"
private let jGamesName = "games.example.test"
private let jLauncherURL = "https://\(jLauncherName):8754/"
private let jGamesURL = "https://\(jGamesName):8757/"
private let jToken = try! PairingToken(bytes: Data("synthetic-journey-token".utf8))
private let jFirmware = "synthetic-fw-j1"
private let jHome = try! VizioAppIdentifier(appID: "synthetic-home", namespace: 4, message: "https://home.example.test/")
private let jRegistry = try! VerifiedNativeAppRegistry(
    target: jTarget, firmware: jFirmware,
    runtime: [try! VizioAppIdentifier(appID: "17", namespace: 4)], mappings: [:], recordedHome: jHome
)
private let jLocation = Location(address: "10.0.0.20", port: 7345)
private let jLocal = "10.0.0.10"

private struct JourneyError: Error, CustomStringConvertible { let description: String }

/// The other end of `tv.mjs`: the TV's browser and the real game server.
private actor LivingRoom {
    private let process = Process()
    private let input = Pipe()
    private var waiting: [Int: CheckedContinuation<Data, any Error>] = [:]
    private var last = 0
    private(set) var sent: [String] = []

    func start(fixtures: URL, home: URL, socket: String, group: gid_t) async throws {
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: try #require(journeyNode))
        process.arguments = [fixtures.appendingPathComponent("tv.mjs").path]
        process.environment = [
            "HOME": NSHomeDirectory(), "FOLDER": home.path, "SOCKET": socket, "GROUP": String(group), "TV": jLocation.address,
            "LAUNCHER": jLauncherName, "GAMES": jGamesName,
            "PATH": ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin", "TMPDIR": NSTemporaryDirectory()
        ]
        process.standardInput = input
        process.standardOutput = output
        let lines = output.fileHandleForReading.bytes.lines
        _ = try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, any Error>) in
            waiting[0] = cont
            Task { [weak self] in
                do { for try await line in lines { await self?.took(Data(line.utf8)) } } catch {}
                await self?.ended()
            }
            do { try process.run() } catch { waiting.removeValue(forKey: 0)?.resume(throwing: error) }
        }
    }

    private func took(_ line: Data) {
        guard let reply = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let id = reply["id"] as? Int, let cont = waiting.removeValue(forKey: id) else { return }
        if let error = reply["error"] as? String { cont.resume(throwing: JourneyError(description: error)) }
        else { cont.resume(returning: line) }
    }

    private func ended() {
        for cont in waiting.values { cont.resume(throwing: JourneyError(description: "The living room stopped")) }
        waiting = [:]
    }

    /// Gives the answer as JSON.
    @discardableResult
    func ask(_ op: String, _ fields: [String: any Sendable] = [:]) async throws -> String {
        try await ask(op, plain: fields)
    }

    @discardableResult
    private func ask(_ op: String, plain fields: [String: Any]) async throws -> String {
        last += 1
        let id = last
        var line = try JSONSerialization.data(withJSONObject: fields.merging(["id": id, "op": op]) { $1 })
        line.append(0x0a)
        let reply = try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, any Error>) in
            guard process.isRunning else { return cont.resume(throwing: JourneyError(description: "Not running")) }
            waiting[id] = cont
            input.fileHandleForWriting.write(line)
        }
        let value = (try JSONSerialization.jsonObject(with: reply) as? [String: Any])?["value"] ?? NSNull()
        return String(decoding: try JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed), as: UTF8.self)
    }

    func page(_ expression: String, seconds: Int = 30) async throws {
        try await ask("until", ["expression": expression, "seconds": seconds])
    }

    /// The raw reply to `/app/current`.
    func currentApp() async throws -> Data {
        Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":\#(try await ask("app"))}}"#.utf8)
    }

    func launch(_ body: Data) async throws {
        guard let value = (try JSONSerialization.jsonObject(with: body) as? [String: Any])?["VALUE"] as? [String: Any],
              let app = value["APP_ID"] as? String else { throw JourneyError(description: "Not an app launch") }
        sent.append(app == "17" ? value["MESSAGE"] as? String ?? "" : app)
        try await ask("launch", plain: ["value": value])
    }

    func stop() {
        try? input.fileHandleForWriting.close()
        if process.isRunning { process.waitUntilExit() }
    }
}

/// The TV's own interface. What it says it shows is what the browser really shows.
private struct BrowserTV: LaunchTransport {
    let room: LivingRoom
    let leafSHA256 = jTarget.leafSHA256

    func exchange(_ request: VizioRequest) async throws -> Data {
        switch request.path {
        case "/state/device/deviceinfo":
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":{"MODEL_NAME":"V655-G9","VERSION":"synthetic-fw-j1","SYSTEM_INFO":{"SERIAL_NUMBER":"synthetic-journey-tv"}}}}"#.utf8)
        case PanelReader.powerPath:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":1}}"#.utf8)
        case PanelReader.inputPath:
            return Data(#"{"STATUS":{"RESULT":"SUCCESS"},"ITEM":{"VALUE":"SMARTCAST"}}"#.utf8)
        case NativeAppLaunch.currentAppPath:
            return try await room.currentApp()
        default:
            throw PairingFailure.unavailable
        }
    }

    func dispatch(_ request: VizioRequest, window: LaunchWindow) async throws -> Data {
        guard window.claim(), let body = request.body else { throw PairingFailure.unavailable }
        try await room.launch(body)
        return Data(#"{"STATUS":{"RESULT":"SUCCESS"}}"#.utf8)
    }

    func close() {}
}

private final class JourneyStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: Entry] = [jTarget.account: .credential(Record(
        account: jTarget.account, model: jTarget.model, leafSHA256: jTarget.leafSHA256,
        clientID: UUID(), token: jToken.bytes
    ))]
    func read(_ account: String) throws -> Entry? { lock.withLock { entries[account] } }
    func insert(_ record: Record) throws { lock.withLock { entries[record.account] = .credential(record) } }
    func replace(_ account: String, with entry: Entry) throws { lock.withLock { entries[account] = entry } }
    func delete(_ account: String) throws { lock.withLock { entries[account] = nil } }
}

/// The daemon, the page process, the game server and both pages, all of them real and joined by their real
/// sockets, pipes and HTTPS. Only the TV's own interface is played, by a headless Chrome.
///
/// Opt in with HAFATV_E2E_GAMES=1 and HAFATV_E2E_NODE. It needs Chrome and takes about a minute, since
/// it runs at the real speed.
@Suite(.enabled(if: journeyWanted, "Set HAFATV_E2E_GAMES=1 and HAFATV_E2E_NODE, with Chrome installed"))
struct GameJourneyTests {
    @Test(.timeLimit(.minutes(6))) @MainActor
    func gamesOpenOnTheTVAndHafaTVComesBackAfterEveryKindOfEnd() async throws {
        let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Fixtures/games-journey", isDirectory: true)
        let id = UUID().uuidString.prefix(8).lowercased()
        let root = URL(fileURLWithPath: "/private/tmp/gj-\(id)", isDirectory: true)
        let socketDir = root.appendingPathComponent("tv", isDirectory: true)
        try FileManager.default.createDirectory(at: socketDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        #expect(chown(socketDir.path, geteuid(), getegid()) == 0)
        try FileManager.default.setAttributes([.posixPermissions: 0o750], ofItemAtPath: socketDir.path)

        let room = LivingRoom()
        do {
            try await room.start(fixtures: fixtures, home: root,
                                 socket: socketDir.appendingPathComponent("games.sock").path, group: getegid())
            try await run(room, fixtures: fixtures, root: root, socketDir: socketDir)
        } catch {
            await room.stop()
            throw error
        }
        await room.stop()
    }

    @MainActor
    private func run(_ room: LivingRoom, fixtures: URL, root: URL, socketDir: URL) async throws {
        let tv = BrowserTV(room: room), store = JourneyStore()
        let review = #"{"launcherHost":"\#(jLauncherName)","frontendAddress":"\#(jLocal)","serverAddress":"10.0.0.30","operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,"licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}"#
        let base = try HostConfiguration(
            node: try #require(journeyNode), script: fixtures.appendingPathComponent("favorites-operator.mjs").path,
            from: [
                "LOCAL": jLocal, "TV": jLocation.address, "NAME": jLauncherName, "HOME": root.path,
                "CERT": root.appendingPathComponent("launcher/cert.pem").path,
                "KEY": root.appendingPathComponent("launcher/key.pem").path,
                "JELLYFIN": "10.0.0.30", "JELLYFIN_REVIEW": review
            ], entry: .favorites
        )
        let child = try #require(base.bound(to: jTarget.recoveryBinding))
            .unattended(photos: root.path, icons: root.path, gamesHost: jGamesName)
        let link = GameLinkConfiguration(directory: socketDir.path, group: getegid(), peerUID: geteuid())
        let context = FavoriteAppsContext(registry: jRegistry, status: .recorded)
        let saved = OSAllocatedUnfairLock<Data?>(initialState: nil)
        let words = OSAllocatedUnfairLock<[String]>(initialState: [])
        let gate = TurnGate(load: { saved.withLock { $0 } }, save: { request in saved.withLock { $0 = request.payload } })
        let runtime = DaemonRuntime(
            now: { ContinuousClock.now }, wallNow: { Date() }, schedule: TurnGate.defaultScheduler,
            sleep: { try? await Task.sleep(for: $0) },
            connect: { gate in
                let coordinator = PairingCoordinator(store: store, launcher: try FixedLauncher(host: jLauncherName),
                                                     nativeApps: jRegistry, gate: gate)
                try await coordinator.resume(selected: jTarget, peer: VizioChannel(transport: tv, nativeApps: jRegistry))
                let reader = { PanelReader(token: jToken) { tv } }
                return Connection(location: jLocation, context: context, home: jHome, coordinator: coordinator,
                                  reader: reader(), tileReader: reader(), phoneReader: reader(), gameReader: reader(),
                                  local: jLocal)
            },
            makeHost: { connection, gate in
                let tiles = PanelReader(token: jToken) { tv }
                return FavoritesHost(
                    configuration: child, coordinator: connection.coordinator, context: context, generation: 1,
                    turnGate: gate, expectedLauncher: jLauncherURL,
                    tileAppReader: {
                        do { return .observation(try await tiles.readCurrentAppObserved()) }
                        catch let failure as PairingFailure { return .failed(failure) }
                        catch { return .failed(.unavailable) }
                    }
                )
            },
            isPaused: { _ in false }, publishStatus: { _ in }, clearNowStatus: {},
            launcherURL: jLauncherURL, jellyfinURL: { "http://\($0):8753/web/index.html" }, reconfirmDevice: {},
            phoneActions: [.return, .game], phoneLog: { word in words.withLock { $0.append(word) } },
            gamesURL: jGamesURL, makeGameLink: { GameLink(link) }
        )
        let daemon = Daemon(gate: gate, runtime: runtime)
        let running = Task { @MainActor in await daemon.run() }
        defer { running.cancel() }

        func eventually(_ what: String, seconds: Int = 40, _ condition: () async throws -> Bool) async throws {
            let end = ContinuousClock.now + .seconds(seconds)
            while try await !condition() {
                guard ContinuousClock.now < end else {
                    let app = String(decoding: try await room.currentApp(), as: UTF8.self)
                    let events = try await room.ask("events")
                    throw JourneyError(description: "\(what). TV: \(app). Sent: \(await room.sent). Games: \(events)")
                }
                try await Task.sleep(for: .milliseconds(50))
            }
        }
        func state() async throws -> WireState {
            guard case .state(let state) = await daemon.phoneActions.handle(.state) else {
                throw JourneyError(description: "No state")
            }
            return state
        }
        func homeScreenIsBack(_ why: String) async throws {
            try await eventually("Hafa TV came back \(why)") { try await state().live }
            try await room.page("location.href === '\(jLauncherURL)' && document.getElementById('focused').textContent === 'Jellyfin'")
        }
        func gameIsOn() async throws {
            try await eventually("The game is on") { try await state().game == .on }
            try await room.page("document.querySelectorAll('.tv-wall-tile').length === 12")
        }

        // The TV is on its own Home. The service opens Hafa TV there by itself.
        try await homeScreenIsBack("from Vizio Home")
        try await room.page("document.getElementById('games').getAttribute('data-unavailable') === 'true'")
        try await room.ask("startGames")
        let ready = "document.getElementById('games')?.getAttribute('data-unavailable') === 'false'"
        try await room.page(ready)
        #expect(await room.sent == [jLauncherURL])

        // 1. From the Games button to the twelve games. Two phones join, and one of the live games starts.
        try await room.ask("key", ["key": "ArrowUp"])
        try await room.ask("key", ["key": "Enter"])
        try await gameIsOn()
        #expect(await room.sent == [jLauncherURL], "The page moves by itself. Nothing is sent to the TV")
        #expect(try await room.ask("joinPhone", ["place": 0]) == "1")
        #expect(try await room.ask("joinPhone", ["place": 1]) == "2")
        let coconut = #"document.querySelector('[data-game-id="coconut"]')"#
        try await room.page("(\(coconut).click(), \(coconut).classList.contains('is-chosen'))")
        try await room.page("(b => !b || (!b.disabled && (b.click(), true)))(document.querySelector('[data-focus-key=\"action:start\"]'))")
        try await eventually("Coconut Catch started") {
            try await room.ask("room").contains(#""kind":"coconut""#)
        }
        // Longer than a silent page is given before the service would bring Hafa TV back.
        for _ in 0..<20 {
            try await Task.sleep(for: .seconds(1))
            #expect(try await state().game == .on)
        }
        #expect(await room.sent == [jLauncherURL], "Nothing is sent over a game")

        // 2. Back, End game: the TV goes to its Home, and Hafa TV comes back.
        try await room.ask("key", ["key": "Backspace"])
        try await room.page("!document.getElementById('end-modal').hidden")
        try await room.page("(b => b && (b.click(), true))([...document.querySelectorAll('#end-modal button')].find(b => /end/i.test(b.textContent)))")
        try await eventually("Vizio Home is sent") { await room.sent.count >= 2 }
        try await homeScreenIsBack("after End game")
        #expect(await room.sent == [jLauncherURL, "synthetic-home", jLauncherURL])
        #expect(try await state().game == .ready)

        // 3. From a phone, and then the game server dies.
        try await room.page(ready)
        guard case .ticket(let ticket) = await daemon.phoneActions.handle(.ask(what: .game)) else {
            throw JourneyError(description: "No ticket for a game")
        }
        guard case .result(let going) = await daemon.phoneActions.handle(.go(ticket: ticket.id)) else {
            throw JourneyError(description: "The phone's game was refused")
        }
        #expect(going.outcome == .working)
        try await gameIsOn()
        #expect(try await state().last?.outcome == .opened)
        try await room.ask("stopGames")
        try await eventually("Vizio Home is sent", seconds: 60) { await room.sent.count >= 4 }
        try await homeScreenIsBack("after the game server died")
        #expect(await room.sent.suffix(2) == ["synthetic-home", jLauncherURL])
        #expect(try await state().game == .down)

        // 4. The server is back, and so are the games.
        try await room.ask("startGames")
        try await room.page(ready)
        try await room.ask("key", ["key": "ArrowUp"])
        try await room.ask("key", ["key": "Enter"])
        try await gameIsOn()
        #expect(await room.sent.count == 5)

        running.cancel()
        await running.value
    }
}
