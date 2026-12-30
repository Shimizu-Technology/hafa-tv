import Foundation
import Testing
@testable import HafaTVOperator
@testable import HafaTVPairing
@testable import HafaTVOperatorPairing

// Synthetic identities, firmware, app IDs and documentation addresses only.
private let tvA = try! Target(stableID: "synthetic-apps-A", model: "V655-G9", leafSHA256: Data(repeating: 3, count: 32))
private let tvB = try! Target(stableID: "synthetic-apps-B", model: "V655-G9", leafSHA256: Data(repeating: 4, count: 32))
private let tvANewLeaf = try! Target(stableID: "synthetic-apps-A", model: "V655-G9", leafSHA256: Data(repeating: 5, count: 32))
private let launcher = try! FixedLauncher(host: "launcher.example.test")

private func scratch() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("htv-apps-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
}

@Suite(.timeLimit(.minutes(2)))
struct FavoriteAppsTests {
    @Test func savedAppsRoundTripForTheSameTVAndFirmwareOnly() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = FavoriteAppsSource(launcher: launcher, file: FavoriteAppsSource.defaultFile(home: dir))
        let youtube = try VizioAppIdentifier(appID: "synthetic-1", namespace: 5)
        let disney = try VizioAppIdentifier(appID: "synthetic-2", namespace: 4, message: "https://example.invalid/app/")
        try source.save(.youtube, as: youtube, target: tvA, firmware: "synthetic-fw")
        try source.save(.disneyPlus, as: disney, target: tvA, firmware: "synthetic-fw")

        let attributes = try FileManager.default.attributesOfItem(atPath: source.file.path)
        #expect((attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        let text = try String(contentsOf: source.file, encoding: .utf8)
        #expect(!text.contains("synthetic-apps-A"))

        let data = try Data(contentsOf: source.file)
        let context = try #require(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw", data: data))
        #expect(context.status == .recorded)
        #expect(context.recorded == [.youtube, .disneyPlus])
        #expect(context.registry.mapping(for: .disneyPlus)?.launch == disney)
        #expect(context.registry.launchBody(for: .disneyPlus) != nil)

        for (target, firmware, status) in [(tvB, "synthetic-fw", FavoriteAppsStatus.otherTV),
                                           (tvANewLeaf, "synthetic-fw", .otherTV),
                                           (tvA, "synthetic-fw-2", .otherFirmware)] {
            let other = try #require(FavoriteAppsSource.context(target: target, firmware: firmware, data: data))
            #expect(other.status == status)
            #expect(other.recorded.isEmpty)
        }
        // Recording for another TV replaces the file instead of mixing two TVs.
        try source.save(.netflix, as: youtube, target: tvB, firmware: "synthetic-fw")
        let replaced = try Data(contentsOf: source.file)
        #expect(FavoriteAppsSource.context(target: tvB, firmware: "synthetic-fw", data: replaced)?.recorded == [.netflix])
        #expect(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw", data: replaced)?.status == .otherTV)
    }

    /// The recordings on a TV that's already set up, as the program before Paramount+ and Starz wrote them.
    private static let before = """
    {
      "apps" : {
        "Disney+" : {
          "appId" : "synthetic-2",
          "message" : "https://example.invalid/app/",
          "namespace" : 4
        },
        "Hulu" : {
          "appId" : "synthetic-4",
          "namespace" : 3
        },
        "Netflix" : {
          "appId" : "synthetic-3",
          "namespace" : 3
        },
        "Peacock" : {
          "appId" : "synthetic-5",
          "namespace" : 2
        },
        "YouTube" : {
          "appId" : "synthetic-1",
          "namespace" : 5
        }
      },
      "firmware" : "synthetic-fw",
      "tv" : "\(tvA.appsBinding)",
      "v" : 1
    }
    """

    /// Update: the old file works as it is. Rollback: whatever is recorded afterwards, `Apps.json`
    /// names only apps the old program knows, because it refuses the whole file for any other name.
    @Test func recordingsSurviveTheUpdateAndARollback() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = FavoriteAppsSource(launcher: launcher, file: FavoriteAppsSource.defaultFile(home: dir))
        try FileManager.default.createDirectory(at: source.file.deletingLastPathComponent(),
                                                withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let old = Data(Self.before.utf8)
        #expect(FileManager.default.createFile(atPath: source.file.path, contents: old,
                                               attributes: [.posixPermissions: 0o600]))
        let five: Set<NativeApp> = [.youtube, .disneyPlus, .netflix, .hulu, .peacock]
        let updated = try #require(source.context(target: tvA, firmware: "synthetic-fw"))
        #expect(updated.status == .recorded)
        #expect(updated.moreStatus == .empty)
        #expect(updated.recorded == five)

        func record(_ app: NativeApp, _ id: String) throws -> FavoriteRecordOutcome {
            source.record(.reading(.app(try VizioAppIdentifier(appID: id, namespace: 6))), as: app,
                          target: tvA, firmware: "synthetic-fw")
        }
        #expect(try record(.paramountPlus, "synthetic-7") == .recorded("Paramount+", address: false))
        #expect(try record(.starz, "synthetic-8") == .recorded("Starz", address: false))
        // Not one byte of the old recordings changed.
        #expect(try Data(contentsOf: source.file) == old)
        // An app is recorded once, whichever file it is in.
        #expect(try record(.starz, "synthetic-7") == .sameAs("Paramount+"))
        #expect(try record(.spotify, "synthetic-7") == .sameAs("Paramount+"))
        #expect(try record(.spotify, "synthetic-6") == .recorded("Spotify", address: false))

        let all = try #require(source.context(target: tvA, firmware: "synthetic-fw"))
        #expect(all.recorded == Set(NativeApp.allCases))
        #expect(source.recorded(target: tvA, firmware: "synthetic-fw").count == NativeApp.allCases.count)
        #expect((try FileManager.default.attributesOfItem(atPath: source.moreFile.path)[.posixPermissions]
                 as? NSNumber)?.intValue == 0o600)

        let known: Set<String> = ["YouTube", "Disney+", "Netflix", "Hulu", "Spotify", "Peacock"]
        func names(_ file: URL) throws -> Set<String> {
            let root = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
            #expect(Set(root.keys) == ["v", "tv", "firmware", "apps"])
            return Set(try #require(root["apps"] as? [String: Any]).keys)
        }
        #expect(try names(source.file) == known)
        #expect(try names(source.moreFile) == ["Paramount+", "Starz"])
    }

    /// Whatever is wrong with the later file, the first apps work as before.
    @Test func troubleInTheLaterFileTurnsOffOnlyItsApps() throws {
        let old = Data(Self.before.utf8)
        func later(tv: Target = tvA, firmware: String = "synthetic-fw", name: String = "Starz",
                   id: String = "synthetic-8") -> Data {
            Data(#"{"v":1,"tv":"\#(tv.appsBinding)","firmware":"\#(firmware)","apps":{"\#(name)":{"appId":"\#(id)","namespace":2}}}"#.utf8)
        }
        let cases: [(Data, FavoriteAppsStatus)] = [
            (later(), .recorded), (later(tv: tvB), .otherTV), (later(firmware: "synthetic-fw-2"), .otherFirmware),
            (later(name: "Netflix"), .invalid), (Data("not json".utf8), .invalid)
        ]
        for (more, status) in cases {
            let context = try #require(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw", data: old, more: more))
            #expect(context.status == .recorded)
            #expect(context.moreStatus == status)
            #expect(context.recorded.subtracting([.starz]) == [.youtube, .disneyPlus, .netflix, .hulu, .peacock])
            #expect(context.recorded.contains(.starz) == (status == .recorded))
        }
        // Between the files `Apps.json` wins: a later app in Peacock's slot is off and Peacock stays on.
        let shared = try #require(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw", data: old,
                                                             more: later(id: "synthetic-5")))
        #expect(shared.recorded == [.youtube, .disneyPlus, .netflix, .hulu, .peacock])
        // Two apps in the same file that share a slot can't be told apart, so both are off.
        let slot = try VizioAppIdentifier(appID: "synthetic-8", namespace: 2)
        let twins = try FavoriteAppsSource.encode(tv: tvA.appsBinding, firmware: "synthetic-fw",
                                                  apps: [.paramountPlus: slot, .starz: slot])
        let both = try #require(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw", data: old, more: twins))
        #expect(both.recorded == [.youtube, .disneyPlus, .netflix, .hulu, .peacock])
    }

    /// The window names the later file's trouble also when the first file is fine.
    @Test func theWindowNamesTheRightFile() throws {
        let bad = try #require(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw",
                                                          data: Data(Self.before.utf8), more: Data("not json".utf8)))
        #expect(bad.summary(saved: []).status == "recorded")
        #expect(bad.summary(saved: []).moreStatus == "invalid")
        for status in ["empty", "recorded"] { #expect(FavoriteAppsRecorder.moreStatusText(status) == nil) }
        for status in ["otherTV", "otherFirmware", "invalid"] {
            #expect(try #require(FavoriteAppsRecorder.moreStatusText(status)).hasPrefix("Paramount+ and Starz: "))
        }
        #expect(try #require(FavoriteAppsRecorder.moreStatusText("invalid")).contains("MoreApps.json"))
        #expect(!FavoriteAppsRecorder.statusText("invalid").contains("MoreApps.json"))
    }

    @Test func emptyOrMissingFileStillAllowsRecordingReads() throws {
        let context = try #require(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw", data: nil))
        #expect(context.status == .empty)
        #expect(context.recorded.isEmpty)
        #expect(context.registry.target == tvA)
    }

    @Test func everyAppSharingASlotStaysOff() throws {
        let tv = tvA.appsBinding
        let json = """
        {"v":1,"tv":"\(tv)","firmware":"synthetic-fw","apps":{
        "YouTube":{"appId":"synthetic-1","namespace":5},
        "Netflix":{"appId":"synthetic-1","namespace":5},
        "Hulu":{"appId":"17","namespace":4,"message":"https://example.invalid/x"},
        "Spotify":{"appId":"synthetic-3","namespace":4}}}
        """
        let context = try #require(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw", data: Data(json.utf8)))
        #expect(context.recorded == [.spotify])
    }

    @Test(arguments: [
        #"{"v":2,"tv":"TV","firmware":"synthetic-fw","apps":{}}"#,
        #"{"v":1,"tv":"TV","firmware":"synthetic-fw","apps":{"Unknown":{"appId":"a","namespace":1}}}"#,
        #"{"v":1,"tv":"TV","firmware":"synthetic-fw","apps":{"YouTube":{"appId":"a","namespace":1,"extra":1}}}"#,
        #"{"v":1,"tv":"TV","firmware":"synthetic-fw","apps":{"YouTube":{"appId":"a","namespace":"1"}}}"#,
        #"{"v":1,"tv":"TV","firmware":"synthetic-fw","apps":{"YouTube":{"appId":"a","namespace":1,"message":"javascript:x"}}}"#,
        #"{"v":1,"tv":"TV","firmware":"synthetic-fw","apps":{"YouTube":{"appId":"a\u0020","namespace":1}}}"#,
        #"{"v":1,"tv":"TV","firmware":"synthetic-fw","apps":{},"more":true}"#,
        "not json"
    ])
    func invalidFilesUseNothing(_ template: String) throws {
        let json = template.replacingOccurrences(of: "\"TV\"", with: "\"\(tvA.appsBinding)\"")
        let context = try #require(FavoriteAppsSource.context(target: tvA, firmware: "synthetic-fw", data: Data(json.utf8)))
        #expect(context.status == .invalid)
        #expect(context.recorded.isEmpty)
    }

    @Test func aSymlinkedFileIsNeverRead() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = FavoriteAppsSource(launcher: launcher, file: FavoriteAppsSource.defaultFile(home: dir))
        let real = dir.appendingPathComponent("elsewhere.json")
        try source.save(.youtube, as: try VizioAppIdentifier(appID: "synthetic-1", namespace: 5),
                        target: tvA, firmware: "synthetic-fw")
        try FileManager.default.moveItem(at: source.file, to: real)
        try FileManager.default.createSymbolicLink(at: source.file, withDestinationURL: real)
        #expect(source.recorded(target: tvA, firmware: "synthetic-fw").isEmpty)
        // A file that cannot be read is never replaced, so its other apps are not lost.
        #expect(throws: PairingFailure.self) {
            try source.save(.netflix, as: try VizioAppIdentifier(appID: "synthetic-2", namespace: 3),
                            target: tvA, firmware: "synthetic-fw")
        }
        #expect(FavoriteAppsSource.parse(try Data(contentsOf: real))?.apps.keys.contains(.youtube) == true)
    }

    @Test func anUnreadableFileIsKeptAndTreatedAsInvalid() throws {
        let dir = try scratch()
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: dir.path)
            try? FileManager.default.removeItem(at: dir)
        }
        let source = FavoriteAppsSource(launcher: launcher, file: FavoriteAppsSource.defaultFile(home: dir))
        try source.save(.youtube, as: try VizioAppIdentifier(appID: "synthetic-1", namespace: 5),
                        target: tvA, firmware: "synthetic-fw")
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: source.file.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: source.file.path) }
        #expect(throws: PairingFailure.self) {
            try source.save(.netflix, as: try VizioAppIdentifier(appID: "synthetic-2", namespace: 3),
                            target: tvA, firmware: "synthetic-fw")
        }
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: source.file.path)
        #expect(source.recorded(target: tvA, firmware: "synthetic-fw").keys.sorted { $0.rawValue < $1.rawValue } == [.youtube])
    }

    /// A restored or shared file others can read or write, or a folder others can write, is never
    /// trusted and never overwritten.
    @Test(arguments: [(0o644, 0o700), (0o600, 0o770), (0o600, 0o777)])
    func filesOthersCanReachAreNeverTrusted(file mode: Int, folder: Int) throws {
        let dir = try scratch()
        let source = FavoriteAppsSource(launcher: launcher, file: FavoriteAppsSource.defaultFile(home: dir))
        let folderPath = source.file.deletingLastPathComponent().path
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folderPath)
            try? FileManager.default.removeItem(at: dir)
        }
        try source.save(.youtube, as: try VizioAppIdentifier(appID: "synthetic-1", namespace: 5),
                        target: tvA, firmware: "synthetic-fw")
        let saved = try Data(contentsOf: source.file)
        try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: source.file.path)
        try FileManager.default.setAttributes([.posixPermissions: folder], ofItemAtPath: folderPath)
        #expect(source.recorded(target: tvA, firmware: "synthetic-fw").isEmpty)
        guard case .failed = source.load(source.file) else { Issue.record("an unsafe file was trusted"); return }
        #expect(throws: PairingFailure.self) {
            try source.save(.netflix, as: try VizioAppIdentifier(appID: "synthetic-2", namespace: 3),
                            target: tvA, firmware: "synthetic-fw")
        }
        #expect(try Data(contentsOf: source.file) == saved)
    }

    /// An extended ACL can grant access the mode bits do not show, so any entry on the file or
    /// its folder makes the file untrusted and never overwritten.
    @Test(arguments: [false, true])
    func extendedAccessIsNeverTrusted(onFolder: Bool) throws {
        let dir = try scratch()
        let source = FavoriteAppsSource(launcher: launcher, file: FavoriteAppsSource.defaultFile(home: dir))
        let folderPath = source.file.deletingLastPathComponent().path
        let target = onFolder ? folderPath : source.file.path
        defer {
            _ = try? chmod(["-N", target])
            try? FileManager.default.removeItem(at: dir)
        }
        try source.save(.youtube, as: try VizioAppIdentifier(appID: "synthetic-1", namespace: 5),
                        target: tvA, firmware: "synthetic-fw")
        let saved = try Data(contentsOf: source.file)
        #expect(source.recorded(target: tvA, firmware: "synthetic-fw").count == 1)
        try #require(try chmod(["+a", "everyone allow read", target]) == 0)
        #expect(source.recorded(target: tvA, firmware: "synthetic-fw").isEmpty)
        #expect(throws: PairingFailure.self) {
            try source.save(.netflix, as: try VizioAppIdentifier(appID: "synthetic-2", namespace: 3),
                            target: tvA, firmware: "synthetic-fw")
        }
        #expect(try Data(contentsOf: source.file) == saved)
    }

    /// The adapter's recording path: one raw read becomes an outcome, saving only a usable app.
    @Test func recordingKeepsTheReportedAddressAndRefusesLauncherAndSharedSlots() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = FavoriteAppsSource(launcher: launcher, file: FavoriteAppsSource.defaultFile(home: dir))
        let address = "https://example.invalid/app/index.html"
        let disney = try VizioAppIdentifier(appID: "synthetic-2", namespace: 4, message: address)
        let record = { (read: CurrentAppRead, app: NativeApp) in
            source.record(read, as: app, target: tvA, firmware: "synthetic-fw")
        }
        #expect(record(.reading(.app(disney)), .disneyPlus) == .recorded("Disney+", address: true))
        // The exact address the TV reported is what is saved and later launched.
        #expect(source.recorded(target: tvA, firmware: "synthetic-fw")[.disneyPlus]?.message == address)
        // The launcher's own runtime is never an app, whatever page it shows.
        let runtime = try VizioAppIdentifier(appID: FixedLauncher.appID, namespace: FixedLauncher.namespace,
                                             message: "https://launcher.example.test:8754/")
        #expect(record(.reading(.app(runtime)), .hulu) == .launcher)
        // Another favorite already holds that slot.
        let sameSlot = try VizioAppIdentifier(appID: "synthetic-2", namespace: 4)
        #expect(record(.reading(.app(sameSlot)), .hulu) == .sameAs("Disney+"))
        #expect(record(.reading(.none), .hulu) == .noApp)
        #expect(record(.reading(.unknown), .hulu) == .unreadable)
        #expect(record(.pairingRejected, .hulu) == .pairingEnded)
        #expect(record(.failed(.unconfirmed), .hulu) == .readFailed)
        #expect(Set(source.recorded(target: tvA, firmware: "synthetic-fw").keys) == [.disneyPlus])
        // An untrusted file is never replaced.
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: source.file.path)
        let hulu = try VizioAppIdentifier(appID: "synthetic-3", namespace: 3)
        #expect(record(.reading(.app(hulu)), .hulu) == .saveFailed)
    }

    @Test func outcomesNeverShowIdentifiers() {
        for outcome in [FavoriteRecordOutcome.recorded("YouTube", address: true), .recorded("Hulu", address: false),
                        .noApp, .launcher, .unreadable, .sameAs("Netflix"), .readFailed, .pairingEnded, .saveFailed] {
            let text = FavoriteAppsRecorder.outcomeText(outcome)
            #expect(!text.contains("http"))
            #expect(!text.contains("synthetic"))
        }
    }
}

private func chmod(_ arguments: [String]) throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/chmod")
    process.arguments = arguments
    try process.run()
    process.waitUntilExit()
    return process.terminationStatus
}
