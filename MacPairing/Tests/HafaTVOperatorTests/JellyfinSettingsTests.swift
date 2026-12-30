import Foundation
import Testing
@testable import HafaTVOperator

// Stage B settings and the per-mode child allowlist. Synthetic values only: documentation-range
// and generic private addresses, no household data. Nothing is launched and no socket opens.

private let flags = JellyfinSettings.reviewFlags

private func review(_ overrides: [String: String] = [:], drop: String? = nil) -> String {
    var fields: [String: String] = Dictionary(uniqueKeysWithValues: flags.map { ($0, "true") })
    fields["approvedVersion"] = "\"10.11.6\""
    fields["launcherHost"] = "\"launcher.example.test\""
    fields["frontendAddress"] = "\"192.0.2.10\""
    fields["serverAddress"] = "\"10.0.0.40\""
    for (key, value) in overrides { fields[key] = value }
    if let drop { fields[drop] = nil }
    let body = fields.keys.sorted().map { "\"\($0)\":\(fields[$0]!)" }.joined(separator: ",")
    return "{" + body + "}"
}

private let approved = review()

private let synthetic = ["LOCAL": "192.0.2.10", "TV": "192.0.2.20", "NAME": "launcher.example.test",
                         "CERT": "/synthetic/cert.pem", "KEY": "/synthetic/key.pem", "HOME": "/synthetic/home",
                         "JELLYFIN": "10.0.0.40", "JELLYFIN_REVIEW": approved,
                         "PATH": "/usr/bin:/bin", "SECRET_SHOULD_NOT_PASS": "x"]

/// One disposable folder holding each entry name. Node itself is /usr/bin/true and never runs.
private struct Entries {
    let folder: URL
    init() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("hafatv-jf-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        for entry in HostEntry.allCases {
            try Data("// synthetic\n".utf8).write(to: folder.appendingPathComponent(entry.rawValue))
        }
    }
    func path(_ entry: HostEntry) -> String { folder.appendingPathComponent(entry.rawValue).path }
    func remove() { try? FileManager.default.removeItem(at: folder) }
}

@Test(.timeLimit(.minutes(2))) func onlyPrivateCanonicalIPv4AddressesNameTheServer() {
    for good in ["10.0.0.1", "10.255.255.254", "172.16.0.5", "172.31.255.254", "192.168.0.1", "192.168.255.9"] {
        #expect(JellyfinSettings.privateIPv4(good), "\(good)")
    }
    for bad in ["", "10.0.0", "10.0.0.1.2", "10.0.0.256", "010.0.0.1", "10.00.0.1", "192.168.1.01",
                "172.15.0.1", "172.32.0.1", "192.169.0.1", "203.0.113.5", "198.51.100.7", "127.0.0.1",
                "169.254.1.1", "0.0.0.0", "255.255.255.255", " 10.0.0.1", "10.0.0.1 ", "10.0.0.1:8096",
                "http://10.0.0.1", "server.example.test", "localhost", "fe80::1", "::ffff:10.0.0.1",
                "10.0.0.-1", "10.0.0.+1", "10.0..1", "1e1.0.0.1", "\u{0661}0.0.0.1", "10.0.0.1\n"] {
        #expect(!JellyfinSettings.privateIPv4(bad), "\(bad)")
    }
}

@Test(.timeLimit(.minutes(2))) func reviewMustBeTheExactApprovedObject() {
    #expect(JellyfinSettings.approvedReview(approved))
    // Pretty-printed input from a local settings file is the same review.
    let pretty = "{\n  " + approved.dropFirst().dropLast().replacingOccurrences(of: ",", with: ",\n  ") + "\n}\n"
    #expect(JellyfinSettings.approvedReview(pretty))

    var refused: [String] = ["", "null", "true", "[]", "{}", "[\(approved)]", "\"\(approved)\"", approved + "x"]
    for flag in flags {
        // Never assumed: every flag must be present and the JSON boolean true.
        refused.append(review(drop: flag))
        for value in ["false", "\"true\"", "1", "null", "[true]", "{}"] {
            refused.append(review([flag: value]))
        }
        // A duplicate cannot flip an earlier false, in either order.
        refused.append(review([flag: "false"]).replacingOccurrences(of: "}", with: ",\"\(flag)\":true}"))
        refused.append(review().replacingOccurrences(of: "}", with: ",\"\(flag)\":false}"))
        // Nor can an escaped spelling of the same key.
        let escaped = "\\u00" + String(format: "%02x", flag.utf8.first!) + flag.dropFirst()
        refused.append(review([flag: "false"]).replacingOccurrences(of: "}", with: ",\"\(escaped)\":true}"))
    }
    refused.append(review(drop: "approvedVersion"))
    for version in ["\"10.11.7\"", "\"10.11\"", "\"v10.11.6\"", "\" 10.11.6\"", "\"10.11.6 \"", "10.116", "null", "true"] {
        refused.append(review(["approvedVersion": version]))
    }
    refused.append(review(["observedVersion": "\"10.11.6\""]))
    refused.append(review(["extra": "true"]))
    refused.append(review(["Operatorapproved": "true"]))
    refused.append(approved.replacingOccurrences(of: "{", with: "{" + String(repeating: " ", count: 1100)))
    refused.append(approved.replacingOccurrences(of: "\"trustedLan\"", with: "\"trustedLan\u{00a0}\""))
    for text in refused {
        #expect(!JellyfinSettings.approvedReview(text), "\(text)")
    }
}

@Test(.timeLimit(.minutes(2))) func bothSettingsAreRequiredAndNeitherIsDefaulted() {
    let both = synthetic
    for key in ["LOCAL", "NAME", "JELLYFIN"] {
        var changed = both
        changed[key] = key == "NAME" ? "other.example.test" : "10.0.0.99"
        #expect(!JellyfinSettings.valid(changed))
    }
    #expect(JellyfinSettings.valid(both))
    #expect(!JellyfinSettings.valid([:]))
    #expect(!JellyfinSettings.valid(["JELLYFIN": "10.0.0.40"]))
    #expect(!JellyfinSettings.valid(["JELLYFIN_REVIEW": approved]))
    #expect(!JellyfinSettings.valid(["JELLYFIN": "203.0.113.5", "JELLYFIN_REVIEW": approved]))
    #expect(!JellyfinSettings.valid(["JELLYFIN": "10.0.0.40", "JELLYFIN_REVIEW": review([flags[0]: "false"])]))
}

@Test(.timeLimit(.minutes(2))) func eachEntryPassesOnlyItsOwnAllowlist() throws {
    let entries = try Entries()
    defer { entries.remove() }
    let original = Set(HostConfiguration.inherited)
    #expect(Set(HostEntry.rehearsal.inherited) == original && Set(HostEntry.fixedRehearsal.inherited) == original)
    #expect(Set(HostEntry.jellyfin.inherited) == original.union(["JELLYFIN", "JELLYFIN_REVIEW"]))

    // Non-B modes never forward the Jellyfin keys, even when the launch environment has them.
    for entry in [HostEntry.rehearsal, .fixedRehearsal] {
        let configuration = try HostConfiguration(node: "/usr/bin/true", script: entries.path(entry),
                                                  from: synthetic, entry: entry)
        #expect(Set(configuration.environment.keys) == original, "\(entry)")
    }
    let jellyfin = try HostConfiguration(node: "/usr/bin/true", script: entries.path(.jellyfin),
                                         from: synthetic, entry: .jellyfin)
    #expect(Set(jellyfin.environment.keys) == Set(HostEntry.jellyfin.inherited))
    #expect(jellyfin.environment["JELLYFIN"] == "10.0.0.40" && jellyfin.environment["JELLYFIN_REVIEW"] == approved)
    #expect(jellyfin.script.lastPathComponent == "jellyfin-operator.mjs")

    // Every Stage B key is required, and an invalid review or server never reaches the child.
    for key in HostEntry.jellyfin.inherited {
        var missing = synthetic
        missing[key] = nil
        #expect(throws: ConfigurationError.missingEnvironment, "\(key)") {
            try HostConfiguration(node: "/usr/bin/true", script: entries.path(.jellyfin), from: missing, entry: .jellyfin)
        }
    }
    for (key, value) in [("JELLYFIN", "203.0.113.5"), ("JELLYFIN", "jellyfin.example.test"),
                         ("JELLYFIN_REVIEW", review([flags[6]: "false"])), ("JELLYFIN_REVIEW", review(drop: flags[0]))] {
        var invalid = synthetic
        invalid[key] = value
        #expect(throws: ConfigurationError.missingEnvironment, "\(key)") {
            try HostConfiguration(node: "/usr/bin/true", script: entries.path(.jellyfin), from: invalid, entry: .jellyfin)
        }
    }
    // Each entry accepts only its own script.
    for entry in HostEntry.allCases {
        for other in HostEntry.allCases where other != entry {
            #expect(throws: ConfigurationError.invalidPath, "\(entry) \(other)") {
                try HostConfiguration(node: "/usr/bin/true", script: entries.path(other), from: synthetic, entry: entry)
            }
        }
    }
}

@Test(.timeLimit(.minutes(2))) @MainActor func jellyfinCountdownKeepsOneOpeningWindowThroughMatch() {
    // Stage B keeps the original ten-second opening including Match. Only Stage A splits it.
    for state in [HostState.idle, .launchPending, .waiting, .acknowledged, .active] {
        #expect(Countdown.kind(state, page: .jellyfin) == .launch, "\(state)")
    }
    #expect(Countdown.kind(.comparing, page: .jellyfin) == .match)
    #expect(Countdown.kind(.confirmingJellyfin, page: .jellyfin) == .confirmJellyfin)
    #expect(Countdown(remaining: .seconds(5), kind: .match, page: .jellyfin).fractionRemaining == 0.5)
    #expect(Countdown(remaining: .seconds(24), kind: .match, fixedPage: true).fractionRemaining == 0.8)

    #expect(Countdown.text(remaining: .seconds(4), kind: .launch, page: .jellyfin) == "4 s left to open the launcher and match")
    #expect(Countdown.text(remaining: .seconds(3), kind: .match, page: .jellyfin) == "3 s left to match")
    #expect(Countdown.text(remaining: .seconds(7), kind: .confirmJellyfin, page: .jellyfin) == "About 7 s left to confirm Jellyfin on this Mac")
    #expect(Countdown.text(remaining: .zero, kind: .confirmJellyfin, page: .jellyfin).contains("unconfirmed"))
    #expect(Countdown.text(remaining: .zero, kind: .launch, page: .jellyfin).contains("may have been sent"))
    // Earlier builds keep their wording.
    #expect(Countdown.text(remaining: .seconds(7), kind: .confirmJellyfin) == "7 s left to confirm Jellyfin (simulation)")
    #expect(Countdown.text(remaining: .seconds(4), kind: .launch, fixedPage: true) == "4 s left to open the launcher")
}

@Test(.timeLimit(.minutes(2))) @MainActor func jellyfinOperatorWordingIsGenuineAndGuidesExit() {
    let unconfigured = OperatorSession(configuration: nil)
    for page in [OperatorPage.jellyfin, .fixedPage, .simulated] {
        let card = Copy(session: unconfigured, page: page)
        #expect(card.headline == "Host unavailable" && !card.detail.contains("Press Start"))
    }
    #expect(NoticeRow.text(.notConfigured, page: .jellyfin).contains("Stop and disconnect"))
    let notices: [Notice] = [.notConfigured, .unavailable, .refused, .violation, .hostExited, .recoveredWarning,
                             .stopped, .launcherUnavailable, .cleanupTimeout, .cleanupFailed, .launcherStuck,
                             .launchUnresolved]
    for notice in notices {
        let text = NoticeRow.text(notice, page: .jellyfin)
        #expect(!text.localizedCaseInsensitiveContains("simulat") && !text.localizedCaseInsensitiveContains("rehearsal"),
                "\(notice)")
    }
    #expect(NoticeRow.text(.stopped, page: .jellyfin).contains("not signed out"))
    #expect(NoticeRow.text(.stopped) == "Rehearsal stopped.")

    let live = JellyfinConfirmationPanel.text(live: true)
    for text in [live.title, live.detail, live.label, live.hint, live.stop] {
        #expect(!text.localizedCaseInsensitiveContains("simulat"))
    }
    #expect(live.detail.contains("sign-in screen or library") && live.hint.contains("Sends nothing to the TV"))
    #expect(JellyfinConfirmationPanel.text(live: false).label == "Confirm Jellyfin in simulation")

    let guidance = JellyfinGuidance.items.map(\.text).joined(separator: " ")
    for phrase in ["Quick Connect", "Never type a Jellyfin password", "sign out in Jellyfin", "new sign-in",
                   "may interrupt playback", "signs anyone out", "not encrypted", "Press Home"] {
        #expect(guidance.contains(phrase), "\(phrase)")
    }
    #expect(!guidance.localizedCaseInsensitiveContains("simulat"))
}

@Test(.timeLimit(.minutes(2))) @MainActor func signedOutCheckCannotApproveThePlaybackReview() {
    var environment = synthetic
    let options = ["signedOutCheck": "true", "browserCompatible": "false", "tvLayoutVerified": "false"]
    environment["JELLYFIN_REVIEW"] = review(options)
    #expect(JellyfinSettings.valid(environment))
    #expect(JellyfinSettings.signedOutCheck(environment))
    #expect(!JellyfinSettings.approvedReview(review(options)))
    let session = OperatorSession(configuration: HostConfiguration(node: URL(fileURLWithPath: "/usr/bin/true"),
        script: URL(fileURLWithPath: "/synthetic/jellyfin-operator.mjs"), environment: environment))
    #expect(session.signedOutCheck)
    for key in options.keys {
        var invalid = options
        invalid[key] = key == "signedOutCheck" ? "false" : "true"
        environment["JELLYFIN_REVIEW"] = review(invalid)
        #expect(!JellyfinSettings.valid(environment))
    }
}
