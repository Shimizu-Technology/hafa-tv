import Foundation
import Testing
@testable import HafaTVOperator

private let synthetic = ["LOCAL": "192.0.2.10", "TV": "192.0.2.20", "NAME": "launcher.example.test",
                         "CERT": "/synthetic/cert.pem", "KEY": "/synthetic/key.pem", "HOME": "/synthetic/home"]

/// A disposable folder with a shell script standing in for node and operator.mjs.
private func fixture(_ body: String) throws -> (URL, HostConfiguration) {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("hafatv-op-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    let script = folder.appendingPathComponent("operator.mjs")
    try Data(body.utf8).write(to: script)
    var environment = synthetic
    environment["PATH"] = "/usr/bin:/bin"
    environment["SECRET_SHOULD_NOT_PASS"] = "x"
    return (folder, try HostConfiguration(node: "/bin/sh", script: script.path, from: environment))
}

private func collect(_ stream: AsyncStream<HostOutput>) async -> [HostOutput] {
    var all: [HostOutput] = []
    for await output in stream { all.append(output) }
    return all
}

@Test(.timeLimit(.minutes(2))) func configurationIsStrict() throws {
    let (folder, good) = try fixture("")
    defer { try? FileManager.default.removeItem(at: folder) }
    #expect(good.environment == synthetic)
    let script = good.script.path
    for (node, path) in [("sh", script), ("/bin/sh", "operator.mjs"), ("/bin/../bin/sh", script),
                         ("/bin/sh", folder.path + "/./operator.mjs"), ("/bin/sh/", script),
                         ("/bin", script), ("/etc/hosts", script), ("/bin/sh", folder.path),
                         ("/bin/sh", folder.appendingPathComponent("other.mjs").path)] {
        #expect(throws: ConfigurationError.invalidPath, "\(node) \(path)") {
            try HostConfiguration(node: node, script: path, from: synthetic)
        }
    }
    for key in HostConfiguration.inherited {
        var missing = synthetic
        missing[key] = ""
        #expect(throws: ConfigurationError.missingEnvironment) {
            try HostConfiguration(node: "/bin/sh", script: script, from: missing)
        }
    }
    #expect(throws: ConfigurationError.missing) {
        try HostConfiguration.packaged(bundle: Bundle(for: BundleMarker.self), environment: synthetic)
    }
}

private final class BundleMarker {}

@Test(.timeLimit(.minutes(2))) func childGetsOnlyTheInheritedEnvironmentAndLineIO() async throws {
    let (folder, configuration) = try fixture("""
    /usr/bin/env | /usr/bin/sort
    echo "cwd=$(pwd -P)"
    while read -r line; do echo "got $line"; done
    """)
    defer { try? FileManager.default.removeItem(at: folder) }
    let host = HostProcess(configuration)
    let stream = try host.launch()
    #expect(throws: (any Error).self) { try host.launch() }
    #expect(host.send(OperatorAction.start.line(revision: 0)))
    await host.close()
    let lines = await collect(stream).compactMap { output -> String? in
        if case .line(let data) = output { return String(decoding: data, as: UTF8.self) }
        return nil
    }
    let environment = lines.filter { $0.contains("=") && !$0.hasPrefix("cwd=") && !$0.hasPrefix("got ") }
    let keys = Set(environment.map { String($0.prefix { $0 != "=" }) })
    // /bin/sh adds PWD, SHLVL and _ itself. Nothing from this process leaks through.
    #expect(keys.subtracting(["PWD", "SHLVL", "_"]) == Set(HostConfiguration.inherited))
    #expect(!lines.contains { $0.contains("SECRET_SHOULD_NOT_PASS") || $0.hasPrefix("PATH=") })
    #expect(lines.contains { $0.hasPrefix("cwd=/") && $0.hasSuffix("/" + folder.lastPathComponent) })
    #expect(lines.contains("got {\"action\":\"start\",\"revision\":0}"))
    #expect(!host.send(OperatorAction.stop.line(revision: 0)))
}

@Test(.timeLimit(.minutes(2))) func closeTerminatesAChildThatIgnoresEOFAndTERM() async throws {
    let (folder, configuration) = try fixture("trap '' TERM; echo ready; while :; do /bin/sleep 0.1; done")
    defer { try? FileManager.default.removeItem(at: folder) }
    let host = HostProcess(configuration)
    let stream = try host.launch()
    let started = ContinuousClock.now
    var iterator = stream.makeAsyncIterator()
    #expect(await iterator.next() == .line(Data("ready".utf8)))
    await host.close()
    #expect(ContinuousClock.now - started < .seconds(8))
    var rest: [HostOutput] = []
    while let next = await iterator.next() { rest.append(next) }
    #expect(rest.last == .closed)
    await host.close()
}

@Test(.timeLimit(.minutes(2))) func lineReaderBoundsInput() async {
    let (stream, continuation) = AsyncStream.makeStream(of: HostOutput.self)
    let reader = LineReader(continuation)
    #expect(reader.consume(Data("{\"a\":".utf8)))
    #expect(reader.consume(Data("1}\n{\"b\"".utf8)))
    #expect(!reader.consume(Data(repeating: 0x41, count: HostEvent.lineLimit)))
    #expect(!reader.consume(Data("\n".utf8)))
    #expect(await collect(stream) == [.line(Data("{\"a\":1}".utf8)), .overflow])
}

@Test(.timeLimit(.minutes(2))) func unattendedPublishedConfigurationIsValidated() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("hafatv-unatt-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }
    let script = folder.appendingPathComponent("favorites-operator.mjs")
    try Data("export {}\n".utf8).write(to: script)
    let review = #"{"launcherHost":"launcher.example.test","frontendAddress":"10.0.0.10","serverAddress":"10.0.0.30","operatorApproved":true,"trustedLan":true,"storageReviewed":true,"provenanceVerified":true,"licenseCompatible":true,"browserCompatible":true,"tvLayoutVerified":true,"approvedVersion":"10.11.6"}"#
    var env = synthetic
    env["LOCAL"] = "10.0.0.10"
    env["TV"] = "10.0.0.20"
    env["JELLYFIN"] = "10.0.0.30"
    env["JELLYFIN_REVIEW"] = review
    let base = try HostConfiguration(node: "/bin/sh", script: script.path, from: env, entry: .favorites)
    let bound = try #require(base.bound(to: String(repeating: "a", count: 64)))

    let legacy = try bound.unattended(photos: "/synthetic/photos", icons: "/synthetic/icons")
    #expect(legacy.environment["PHOTOS"] == "/synthetic/photos")
    #expect(legacy.environment["PUBLISHED_PHOTOS"] == nil)
    #expect(legacy.environment["STATUS_DIR"] == nil)

    let pub = try bound.unattended(photos: nil, icons: "/synthetic/icons",
                                   published: "/synthetic/published", status: "/synthetic/status",
                                   publishedUID: 505, sharedGID: 606)
    #expect(pub.environment["PHOTOS"] == nil)
    #expect(pub.environment["PUBLISHED_PHOTOS"] == "/synthetic/published")
    #expect(pub.environment["PUBLISHED_UID"] == "505")
    #expect(pub.environment["SHARED_GID"] == "606")
    #expect(pub.environment["STATUS_DIR"] == "/synthetic/status")

    #expect(throws: ConfigurationError.invalidPath) {
        try bound.unattended(photos: nil, icons: "/synthetic/icons")
    }
    #expect(throws: ConfigurationError.invalidPath) {
        try bound.unattended(photos: "/synthetic/photos", icons: "/synthetic/icons",
                             published: "/synthetic/published", publishedUID: nil, sharedGID: 606)
    }
    #expect(throws: ConfigurationError.invalidPath) {
        try bound.unattended(photos: "/synthetic/photos", icons: "/synthetic/icons",
                             published: nil, status: "/synthetic/status")
    }
    #expect(throws: ConfigurationError.invalidPath) {
        try bound.unattended(photos: "/synthetic/photos", icons: "/synthetic/icons",
                             published: "/synthetic/published/", publishedUID: 505, sharedGID: 606)
    }
}
