import Foundation
import os
import Testing
@testable import HafaTVHome
import HafaTVOperator
import HafaTVPairing

private let flags = #""serverAddress":"10.0.0.30","operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,"licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6""#
private func review(_ frontend: String) -> String { #"{"launcherHost":"launcher.example.test",\#(frontend),\#(flags)}"# }

/// The private folder and files a configuration needs, with made-up values.
private final class Folder {
    let root: URL
    init(review text: String) throws {
        let fm = FileManager.default
        let made = fm.temporaryDirectory.appendingPathComponent("hafatv-interface-" + UUID().uuidString)
        for path in ["state", "photos", "assets"] {
            try fm.createDirectory(at: made.appendingPathComponent(path), withIntermediateDirectories: true,
                                   attributes: [.posixPermissions: 0o700])
        }
        root = made.resolvingSymlinksInPath()
        try Data("export {}\n".utf8).write(to: root.appendingPathComponent("assets/favorites-operator.mjs"))
        let file = root.appendingPathComponent("state/review.json")
        try Data(text.utf8).write(to: file)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }
    deinit { try? FileManager.default.removeItem(at: root) }

    func configuration(_ local: [String: String],
                       address: @escaping @Sendable (String) -> String? = { _ in nil }) throws -> Configuration {
        let state = root.appendingPathComponent("state").path
        var values = ["hostname": "launcher.example.test", "certificate": state + "/cert.pem", "key": state + "/key.pem",
                      "jellyfinServer": "10.0.0.30", "reviewFile": state + "/review.json", "stateDir": state,
                      "photosDir": root.appendingPathComponent("photos").path]
        values.merge(local) { _, new in new }
        let settings = try JSONDecoder().decode(Settings.self, from: JSONEncoder().encode(values))
        return try Configuration(settings, assets: root.appendingPathComponent("assets"), interfaceAddress: address)
    }
}

@Suite(.timeLimit(.minutes(2))) struct LocalInterfaceTests {
    private let target = try! Target(stableID: "synthetic-A", model: "V655-G9", leafSHA256: Data(repeating: 2, count: 32))

    @Test func fixedAddressKeepsWorkingAsBefore() throws {
        let folder = try Folder(review: review(#""frontendAddress":"10.0.0.10""#))
        let config = try folder.configuration(["localAddress": "10.0.0.10"])
        #expect(try config.localAddress() == "10.0.0.10")
        #expect(!config.moved(from: "10.0.0.10"))
        let host = try config.host(for: "10.0.0.20", target: target, local: "10.0.0.10")
        #expect(host.environment["LOCAL"] == "10.0.0.10")
        #expect(host.environment["JELLYFIN_REVIEW"] == review(#""frontendAddress":"10.0.0.10""#))
        // The review still has to be for this address, and no address at all is no setting.
        #expect(throws: HomeError.self) { try folder.configuration(["localAddress": "10.0.0.11"]) }
        #expect(throws: HomeError.self) { try folder.configuration([:]) }
        #expect(throws: HomeError.self) { try folder.configuration(["localAddress": "203.0.113.9"]) }
    }

    @Test func interfaceGivesTheAddressOfTheMomentToEverything() throws {
        let folder = try Folder(review: review(#""frontendInterface" : "en7""#))
        let now = OSAllocatedUnfairLock<String?>(initialState: "10.0.0.10")
        // The fixed address left over in the file no longer counts.
        let config = try folder.configuration(["localInterface": "en7", "localAddress": "10.0.0.99"]) { name in
            name == "en7" ? now.withLock { $0 } : nil
        }
        for address in ["10.0.0.10", "10.0.0.77"] {
            now.withLock { $0 = address }
            let local = try config.localAddress()
            #expect(local == address)
            let host = try config.host(for: "10.0.0.20", target: target, local: local)
            #expect(host.environment["LOCAL"] == address)
            #expect(host.environment["JELLYFIN_REVIEW"] == review(#""frontendAddress":"\#(address)""#))
            #expect(JellyfinSettings.valid(host.environment))
        }
        #expect(config.moved(from: "10.0.0.10"))
        #expect(!config.moved(from: "10.0.0.77"))
        now.withLock { $0 = nil }
        #expect(!config.moved(from: "10.0.0.77"), "a short gap ends nothing by itself")
        #expect { try config.localAddress() } throws: { if case HomeError.interfaceDown = $0 { true } else { false } }
        // The TV can't be this Mac.
        #expect(throws: HomeError.self) { try config.host(for: "10.0.0.10", target: target, local: "10.0.0.10") }
    }

    @Test func serviceStartsWhileTheInterfaceIsDown() throws {
        let folder = try Folder(review: review(#""frontendInterface":"en7""#))
        let config = try folder.configuration(["localInterface": "en7"])
        #expect(throws: HomeError.self) { try config.localAddress() }
    }

    /// The installer stops when `validate` fails, and a cable may be out just then.
    @Test func aCheckWhileTheInterfaceIsDownOnlyWarns() throws {
        let folder = try Folder(review: review(#""frontendInterface":"en7""#))
        let down = try folder.configuration(["localInterface": "en7"])
        #expect(try down.validate(node: "/usr/bin/true")?.contains("localInterface") == true)
        #expect(throws: HomeError.self, "the rest is still checked") { try down.validate(node: "/usr/bin/false") }
        let up = try folder.configuration(["localInterface": "en7"]) { _ in "10.0.0.10" }
        #expect(try up.validate(node: "/usr/bin/true") == nil)
    }

    @Test func reviewMustNameTheSameInterface() throws {
        let wrong = [#""frontendInterface":"en8""#, #""frontendAddress":"10.0.0.10""#,
                     #""frontendInterface":"en7","frontendInterface":"en7""#,
                     #""frontendInterface":"en7","frontendAddress":"10.0.0.10""#,
                     #""frontendInterface":["en7"]"#, #""frontendInterface":"x","note":"en7""#,
                     #""other":{"frontendInterface":"en7"}"#]
        for text in wrong {
            #expect(LocalInterface.review(review(text), on: "en7", at: "10.0.0.10") == nil, "\(text)")
            let folder = try Folder(review: review(text))
            #expect(throws: HomeError.self, "\(text)") {
                try folder.configuration(["localInterface": "en7"]) { _ in "10.0.0.10" }
            }
        }
        // And an interface in the review means nothing next to a fixed address.
        let folder = try Folder(review: review(#""frontendInterface":"en7""#))
        #expect(throws: HomeError.self) { try folder.configuration(["localAddress": "10.0.0.10"]) }
        for name in ["", "en 7", "../en7", "EN7", "averyveryverylongname"] {
            #expect(throws: HomeError.self) { try folder.configuration(["localInterface": name]) }
        }
    }

    @Test func onlyAPrivateAddressOfARealInterfaceCounts() {
        #expect(LocalInterface.address(of: "lo0") == nil)
        #expect(LocalInterface.address(of: "nosuch0") == nil)
    }
}
