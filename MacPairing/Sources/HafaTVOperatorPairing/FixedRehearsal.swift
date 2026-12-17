import Foundation
import HafaTVOperator
import HafaTVPairing
import Security

/// One fixed launcher request for the TV the operator verified. Never retried.
typealias FixedLaunch = @Sendable (LaunchWindow) async -> LauncherDispatch

/// An adapter that can bind the fixed launch and launch recovery to its current verified TV.
@MainActor
protocol FixedLaunchAdapter: PairingAdapter {
    func fixedLaunch(for tv: InspectedTV) -> FixedLaunch?
    /// Target.recoveryBinding for the inspected TV, or nil when it is not the current one.
    func recoveryBinding(for tv: InspectedTV) -> String?
}

extension LauncherDispatch {
    /// What the session hears. Only a definite non-dispatch is notSent. A rejection can
    /// follow a sent request, so it keeps the warning like any other possible dispatch.
    var reply: LauncherReply {
        switch self {
        case .acceptedByTV: .accepted
        case .notSent: .notSent
        case .uncertain, .pairingRejected: .uncertain
        }
    }
}

/// A separately signed paired operator that opens only the fixed HTTPS launcher. Each build
/// compiles in at most one. Stage A simulates every tile. Stage B adds the approved Jellyfin page.
enum SignedOperator: Sendable, CaseIterable {
    case fixedRehearsal, jellyfin

    /// The signed Info.plist boolean that must be true.
    var flagKey: String {
        switch self {
        case .fixedRehearsal: FixedRehearsal.flagKey
        case .jellyfin: JellyfinOperator.flagKey
        }
    }

    /// The dedicated bundle the signature must name.
    var identifier: String {
        switch self {
        case .fixedRehearsal: "com.shimizutechnology.hafatv.fixedrehearsal"
        case .jellyfin: "com.shimizutechnology.hafatv.jellyfin"
        }
    }

    /// The bundled child's resource name, without the .mjs extension.
    var resource: String {
        switch self {
        case .fixedRehearsal: "fixed-rehearsal"
        case .jellyfin: "jellyfin-operator"
        }
    }

    var entry: HostEntry {
        switch self {
        case .fixedRehearsal: .fixedRehearsal
        case .jellyfin: .jellyfin
        }
    }

    var presentation: PairingPresentation {
        switch self {
        case .fixedRehearsal: .fixedRehearsal
        case .jellyfin: .jellyfin
        }
    }

    var unavailable: PairingPresentation {
        switch self {
        case .fixedRehearsal: .fixedRehearsalUnavailable
        case .jellyfin: .jellyfinUnavailable
        }
    }
}

/// Values checked once at app start. The Node child receives the same NAME the launcher uses.
/// TV is never read from here. It comes from the verified endpoint for each session.
struct FixedRehearsalSetup: Sendable, PrivateValue {
    let launcher: FixedLauncher
    let node: String
    let script: String
    let settings: [String: String]
    let mode: SignedOperator

    /// The signed bundle boolean comes first. The signature check runs only when it is set.
    /// Stage B also requires the approved Jellyfin server and review. None is ever assumed.
    init?(flag: Any?, signed: () -> Bool, node: Any?, script: URL?, environment: [String: String],
          mode: SignedOperator = .fixedRehearsal) {
        guard FixedRehearsal.enabled(flag), signed(),
              let node = node as? String, let script = script?.path,
              script.hasSuffix("/" + mode.entry.rawValue),
              let name = environment["NAME"], let launcher = try? FixedLauncher(host: name) else { return nil }
        var settings: [String: String] = [:]
        for key in mode.entry.inherited where key != "TV" {
            guard let value = environment[key], !value.isEmpty, value.utf8.count <= 4096,
                  !value.utf8.contains(0) else { return nil }
            settings[key] = value
        }
        if mode == .jellyfin, !JellyfinSettings.valid(settings) { return nil }
        self.launcher = launcher
        self.node = node
        self.script = script
        self.settings = settings
        self.mode = mode
    }
}

/// Stage A: a signed paired operator that opens only the fixed HTTPS launcher on deliberate
/// local Start or Relaunch. Every tile choice stays simulated in fixed-rehearsal.mjs.
/// Reached only from the compile-time Stage A branch of the paired app.
@MainActor
public enum FixedRehearsal {
    public nonisolated static let flagKey = "HafaTVFixedRehearsal"

    /// Authorized only when the signed bundle says so and its settings validate.
    /// Otherwise pairing stays off and the window says why.
    public static func model(bundle: Bundle = .main,
                             environment: [String: String] = ProcessInfo.processInfo.environment) -> PairingModel {
        signedModel(.fixedRehearsal, bundle: bundle, environment: environment)
    }

    /// Shared by Stage A and Stage B. Each mode checks its own flag, identifier, script and settings.
    static func signedModel(_ mode: SignedOperator, bundle: Bundle,
                            environment: [String: String]) -> PairingModel {
        guard let settings = accountSettings(environment) else { return unavailable(mode) }
        let setup = FixedRehearsalSetup(flag: bundle.object(forInfoDictionaryKey: mode.flagKey),
                                        signed: { signatureValid(bundle, identifier: mode.identifier) },
                                        node: bundle.object(forInfoDictionaryKey: HostConfiguration.nodeKey),
                                        script: bundle.url(forResource: mode.resource, withExtension: "mjs"),
                                        environment: settings, mode: mode)
        guard let setup else { return unavailable(mode) }
        guard ["/opt/homebrew/bin/node", "/usr/local/bin/node"].contains(setup.node),
              FileManager.default.isExecutableFile(atPath: setup.node) else { return unavailable(mode) }
        let coordinator = PairingCoordinator(launcher: setup.launcher)
        return model(setup: setup, adapter: VizioPairingAdapter(coordinator: coordinator))
    }

    // Pairing ownership and launch recovery must follow the same effective account.
    static func accountSettings(_ environment: [String: String]) -> [String: String]? {
        guard let home = try? PairingOwnership.accountHome() else { return nil }
        var settings = environment
        settings["HOME"] = home.path
        return settings
    }

    static func unavailable(_ mode: SignedOperator = .fixedRehearsal) -> PairingModel {
        PairingModel(adapter: VizioPairingAdapter(coordinator: PairingCoordinator()), locallyAuthorized: false,
                     presentation: mode.unavailable)
    }

    /// A plist boolean only. Strings, numbers and absent keys keep the mode off.
    nonisolated static func enabled(_ flag: Any?) -> Bool {
        guard let number = flag as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return false }
        return number.boolValue
    }

    /// Apple-anchored signature over this bundle, including its Info.plist and resources.
    /// An ad hoc or edited bundle fails, so the flag cannot be added after signing.
    nonisolated static func signatureValid(_ bundle: Bundle,
                                           identifier: String = SignedOperator.fixedRehearsal.identifier) -> Bool {
        guard bundle.bundleIdentifier == identifier else { return false }
        var code: SecStaticCode?
        var requirement: SecRequirement?
        guard SecStaticCodeCreateWithPath(bundle.bundleURL as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString("identifier \"\(identifier)\" and anchor apple generic" as CFString,
                                             [], &requirement) == errSecSuccess,
              let requirement else { return false }
        let flags = SecCSFlags(rawValue: UInt32(kSecCSCheckAllArchitectures) | UInt32(kSecCSStrictValidate))
        return SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess
    }

    static func model(setup: FixedRehearsalSetup, adapter: any FixedLaunchAdapter,
                      open: @escaping (HostConfiguration) -> any HostChannel = { HostProcess($0) },
                      now: @escaping () -> Instant = { ContinuousClock.now }) -> PairingModel {
        let link = ModelLink()
        let model = PairingModel(adapter: adapter, locallyAuthorized: true, presentation: setup.mode.presentation,
                                 signedOutCheck: JellyfinSettings.signedOutCheck(setup.settings)) { endpoint in
            session(for: endpoint, setup: setup, adapter: adapter, link: link, open: open, now: now)
        }
        link.model = model
        return model
    }

    /// One session per verified selection. The launch and the child's recovery journal are bound
    /// to that TV's identity now. The child sees only the opaque binding, never an inherited one.
    private static func session(for endpoint: PairedEndpoint, setup: FixedRehearsalSetup,
                                adapter: any FixedLaunchAdapter, link: ModelLink,
                                open: @escaping (HostConfiguration) -> any HostChannel,
                                now: @escaping () -> Instant) -> OperatorSession? {
        guard let tv = link.model?.inspected, tv.tv.address == endpoint.address, tv.tv.port == endpoint.port,
              let launch = adapter.fixedLaunch(for: tv), let binding = adapter.recoveryBinding(for: tv) else { return nil }
        var settings = setup.settings
        settings["TV"] = endpoint.address
        guard let configuration = (try? HostConfiguration(node: setup.node, script: setup.script, from: settings,
                                                          entry: setup.mode.entry))?.bound(to: binding),
              configuration.environment["NAME"].flatMap({ try? FixedLauncher(host: $0) }) == setup.launcher else {
            return OperatorSession(configuration: nil)
        }
        let owner = SessionLink()
        // Record the result with the model before the session sees the reply. The model
        // ignores results for a session that Stop, Forget or a new verification replaced.
        let session = OperatorSession(configuration: configuration, open: open, now: now) { [link, owner] in
            guard let deadline = owner.session?.machine.deadline else { return .notSent }
            let window = LaunchWindow(deadline: deadline)
            owner.session?.trackPreflight { window.cancelBeforeSend() }
            let result = await launch(window)
            if let session = owner.session { link.model?.launcherReturned(result, from: session) }
            return result.reply
        }
        owner.session = session
        return session
    }
}

/// Weak links break model → session → callback → model.
@MainActor
final class ModelLink {
    weak var model: PairingModel?
}

@MainActor
final class SessionLink {
    weak var session: OperatorSession?
}
