import Foundation
import HafaTVOperator

/// Stage B: the separately signed Jellyfin operator. Start and Relaunch open only the fixed
/// HTTPS launcher on the verified TV, through the same launch, retirement and warning path as
/// Stage A. Choosing Jellyfin on that page opens the approved Jellyfin page on the TV itself.
/// The operator confirms each opening here within ten seconds. This Mac never sends a Jellyfin
/// command, reads library data, holds a Jellyfin session or proxies sign-in.
///
/// Reached only from the compile-time Stage B branch of the paired app. Needs the signed bundle's
/// HafaTVJellyfin boolean and the operator's approved JELLYFIN and JELLYFIN_REVIEW settings at
/// launch. No page, IPC, child output or default can enable it or mark a review flag true.
@MainActor
public enum JellyfinOperator {
    public nonisolated static let flagKey = "HafaTVJellyfin"

    /// Authorized only when the signed bundle says so and every setting validates.
    /// Otherwise pairing stays off and the window says what to check.
    public static func model(bundle: Bundle = .main,
                             environment: [String: String] = ProcessInfo.processInfo.environment) -> PairingModel {
        FixedRehearsal.signedModel(.jellyfin, bundle: bundle, environment: environment)
    }
}
