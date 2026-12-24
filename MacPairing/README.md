# Hafa TV pairing

macOS library for issue 4. It includes foreground Bonjour discovery and a pairing client. The separate rehearsal executable does not link the pairing library or launch TV apps. No runtime dependencies outside the platform.

## Host integration

1. Sign the Mac host with the intended data protection Keychain access. Use one coordinator for the lifetime of the paired app, which holds a separate ownership lock from the child journal. Keep the transport and all credentials inside the trusted Mac component. Never bridge a token, PIN, identifier or certificate through Node, a page, an argument or a log.
2. On deliberate input call `VizioDiscovery.search()` and stop it on leaving the foreground. Declare local network use and `_viziocast._tcp` in the host. After four seconds require an explicit choice even for one result. Use `PairingCandidate.inspect(address:port:)` on that choice. The first handshake captures the presented leaf and cancels. A separate pinned connection reads identity. The initial observation alone establishes no trust. The candidate builds its Target from the stable identifier reported by the Vizio, the exact supported model and a 32-byte SHA-256 digest of the peer leaf certificate. Discovery must supply a genuine stable device identifier. Do not derive it from the host address or device name.
3. For first pairing, present the selected device for local operator confirmation and call pair(selected:confirmed:peer:pin:). Provide a private, cancellable local PIN prompt. The coordinator asks the injected PairingChannel for fresh evidence first. Pass a fresh `openChannel()` for each operation. The driver must check the binding on every operation before transmitting anything sensitive, cancel outstanding challenges on close, refuse redirects and never silently reconnect to a different peer.
4. For reuse, call resume(selected:peer:) on a new identity-checked channel. A mismatch requires a visible stop, explicit local Forget for the old selection and fresh pairing. No automatic retries. A successful device information read confirms identity only. It cannot prove that the TV will accept control commands. Only a verified, explicit rejection returns the rejection result from validate. A transport outage throws. The coordinator writes a blocking marker before saved-token validation and restores the credential after acceptance or a transport failure. A process crash or failed restoration during this interval can require Forget and new pairing. A blocked record alone does not prove the TV rejected it.
5. Stop closes the peer. Cancel any Mac PIN UI as part of Stop. Forget closes the peer and deletes the selected local item. Handle deletionFailed explicitly. The operator must know the TV may retain its entry. Forget cannot remove other apps' pairings. The supervisor separately tears down listeners and keeps unresolved dispatch warnings.
6. This package does not authorize page requests. Only the separately signed Stage A and Stage B apps can request the launcher below. Verify signing, Keychain access and local permissions before the supervised household trial. Physical acceptance remains open.

## Fixed launcher transport

`PairingCoordinator(launcher:)` takes one `FixedLauncher(host:)`, a lowercase DNS name whose certificate the TV already trusts. The name starts with a letter and ends with a letters-only label. The Mac and Node use the same test cases. The page is always `https://<name>:8754/`. Addresses, schemes, ports, paths and queries are refused. After `pair` or `resume` succeeds, `openLauncher(on:window:)` sends that page to the bound TV once, on deliberate local operator input only. It takes no URL, app or payload. The request carries the saved credential inside the Mac process and goes out on a fresh connection that rechecks the certificate pin. The transport refuses any other launch body and keeps launches off the pairing exchange.

The result is one of `notSent` (no launch was issued, and a temporary failure can allow a fresh attempt), `acceptedByTV` (not proof that the page opened or has focus), `uncertain` (may have reached the TV; the session ends) or `pairingRejected` (the saved pairing is blocked until Forget). Overlapping calls get `notSent(.busy)` and are never queued. The coordinator never retries. Stop, Forget or task cancellation during the request still reports `uncertain`. The supervisor owns the ten-second readiness proof, the durable unresolved warning and acknowledgment.

A complete authenticated PAIRING_DENIED response on HTTP 200, 401 or 403 blocks reuse. If the stream ends in cancellation, the received byte count must match an explicit Content-Length. Without it the result remains uncertain. A status code alone cannot establish rejection. Requests ask for uncompressed responses. The host refuses compressed bodies, ambiguous framing and any mismatch with a declared byte count before interpreting the result.

Before dispatch, the coordinator temporarily blocks the saved pairing until it receives a result other than rejection. A crash or failed restoration may require Forget and fresh pairing. A rejected certificate before the first trust grant on the fresh launch connection requires reconfirmation without a dispatch warning. Later connection failures and a late acceptance after Stop or Forget count as uncertain.

The Conjure web runtime identifiers (`APP_ID` 17, `NAME_SPACE` 4) come from public SmartCast precedents and are unverified on the V655-G9. The tests use synthetic transports only and open no sockets.

## Verification

On December 16, 2026, Swift 6.3.3 on arm64 macOS built this draft and passed the original nine Swift Testing cases using swift test with a disposable scratch directory. The tests use synthetic identities, mock channels and a memory store. They inspect Keychain request dictionaries without making any Security framework store calls. Tests cover record scope, malformed input, changed identity and pin, cancellation and refusal, transient outage versus explicit rejection, independent pairings, storage failure, Forget during validation, Stop during validation and Stop during PIN entry.

Run `swift test --package-path MacPairing` from the repository root. The additional tests use synthetic Bonjour results, a fake transport and request construction checks. They do not browse the LAN, perform TLS handshakes or pair with a TV. Live certificate, pairing, cancellation and saved credential behavior still require the integrated Mac and Vizio test.

## Pairing preview

Run `MacPairing/build-operator.sh --paired` from the repository root to package the separate ad hoc signed preview. It opens with **Pairing is off**. The app sets authorization to false in source. No environment variable or web request can enable it. The default build still contains only the rehearsal. Neither build can launch a TV app.

The pairing flow requires an explicit search, selection, inspection and confirmation. Only a verified selection supplies the rehearsal's TV address. The PIN and pairing credential stay on the Mac side of the child process boundary. Losing window focus or minimizing cancels unfinished pairing and leaves a verified connection available. If cancellation races the final save, the session stays closed. Select the TV again to check for a saved pairing or explicitly forget it. Stop, mismatch, window close and quit end the rehearsal before closing the pairing. Forget requires confirmation and waits for the rehearsal to stop before removing the selected local record. It cannot remove the TV's own pairing entry.

Paired Stop and confirmed Forget immediately retire the operator session. A queued launch cannot start, late replies are discarded and an old window reference cannot restart the child. Until the fixed transport claims the request, the Mac can stop with proof of non-dispatch using the revision of the initiating press. This covers an unread grant and a queued grant at the cutoff. The host clears that reservation before shutdown. A grant that expires before invocation reports Launcher unavailable after clean shutdown. A failed write or unsuccessful child exit reports a cleanup failure. The Mac tracks cleanup separately from a possibly sent launch, so both results survive shutdown. If Forget also fails, the operator sees both failures and keeps the cleanup guidance after retrying removal. The next Start checks for a saved warning. Once the launcher starts, cancellation alone cannot prove non-dispatch. A new verified selection gets a fresh session. Standalone rehearsal sessions still support Start after Stop.

Run `HAFATV_E2E_NODE="$(node -p process.execPath)" swift test --package-path MacPairing` with Node 22.13 or later. The optional pipe test uses a temporary home directory, real child processes and a synthetic signed viewer. It covers slow startup, duplicate selection, interrupted relaunch and recovery across restarts without a listener. CI enables these tests.

`CombinedJourneyTests` connects the pairing model to the supervised Node child over private pipes. It repeats the signed Jellyfin handoff three times with separate local Match, confirmation and Relaunch actions. It also checks warning recovery after Stop or Forget during opening and while Jellyfin awaits confirmation. The fixture replays a previous synthetic choice while its replacement page is active, both within one process and after restart. Each child reports a clean exit only after closing the frontend and journal. The tests use an in-memory pairing adapter, an injected launcher, a simulated frontend and a disposable journal. They do not exercise TV navigation, sign-in, playback or the Keychain.

`ServedJourneyTests` drives the supervised child through one Start and two manual Relaunches. Each simulated acceptance loads the actual launcher scripts from the in-memory grid handler. The test compares the page code with the Mac pipe message, exercises remote keys and checks one fixed Jellyfin navigation per page. The browser DOM, TV and frontend are simulated. Physical Home behavior, TLS, sign-in and playback still need household verification.

`CoordinatorJourneyTests` runs the same pipe through `PairingCoordinator.openLauncher` with two synthetic TVs, distinct in-memory records and a fake TV channel. A TV acceptance still requires Match. The test adapter treats rejection as uncertain for recovery and verifies that reuse stays blocked until Forget and fresh pairing. The fixed rehearsal uses the same conservative mapping. Its callback reports each coordinator result to `PairingModel.launcherReturned` for its own session. A result that ends the coordinator's session leaves the verified state, retires that session and requires fresh verification. A rejection or a missing saved record offers Forget. A possible dispatch keeps the host's saved warning. When the launcher reports definite non-dispatch in time, the session sends that result before closing the pipe. A successful journal clear leaves no warning. Failed cleanup is reported separately. Results from a session that Stop, Forget or a new verification replaced change nothing.

Live use still needs a signed build with Keychain access, local network permission and the integrated hardware check. The window layout and VoiceOver remain unverified on the Mac.

## Exclusive pairing ownership

The paired app keeps one adapter for its whole lifetime. In an authorized build its first explicit Search reserves the effective user's pairing directory from the system account record, independent of HOME and CFFIXED_USER_HOME, before Bonjour starts. A second copy reports contention immediately. A missing or inaccessible parent, unexpected ownership, shared permissions or a symlink at the lock directory prevents discovery. The disabled preview never tries to acquire the lock.

The advisory lock is on the empty private directory `~/Library/Application Support/Hafa TV Pairing Owner`. Leave that directory in place. Stop and Forget close the connection while the app retains ownership. Quit invalidates the session synchronously and waits for teardown. When the owner is released it explicitly unlocks before closing, so a temporary descriptor copy cannot extend ownership. Process exit releases the descriptor even after a crash. The descriptor is closed on exec. Node separately locks its simulation journal. This guard covers cooperating copies on the same Mac account only.

The Mac test suite uses the system Perl executable for a second process that tries the same lock in a temporary directory. The app has no Perl dependency.
## Fixed-page rehearsal (Stage A)

Build from the repository root with `MacPairing/build-operator.sh --fixed-rehearsal "$HAFATV_RELEASE_CERT_SHA1"` using the signing and installation checks below. Use `com.shimizutechnology.hafatv.fixedrehearsal` as the identifier throughout those checks. This produces **Hafa TV Fixed Rehearsal.app** in a fresh staging directory. Only this mode compiles with `HAFATV_FIXED_REHEARSAL`, sets the signed `HafaTVFixedRehearsal` plist flag and includes `fixed-rehearsal.mjs`. Neither an environment flag nor a web request enables it in the other builds.

Use only during the approved trial. After local verification of the selected TV, Start or Relaunch requests the fixed page once. The Mac must receive the comparison for the accepted launch and signed TV focus within ten seconds of that press. You then have 30 seconds to check that Jellyfin is highlighted and all three groups agree before clicking Match. The host starts that timer when it publishes the comparison, so the Mac countdown can lag slightly. Heartbeats keep the page connected without restarting the timer. If they differ, stop. OK on Jellyfin verifies a signed choice and ends the page without opening an app. The other six favorites stay unavailable. There is no Jellyfin server, navigation target or live tile mode in this bundle.

The Node child trusts the local operator account and uses private pipes. Refusing terminal input does not authenticate its parent. It cannot send a TV command. The fixed build derives its home from the effective Mac account. Changing the launch environment’s `HOME` cannot select a different journal. The Supervised journal at `~/Library/Application Support/Hafa TV/Supervised` is separate from the standalone Simulation journal. A possibly sent opening blocks another attempt across restarts and selections until the operator checks the TV, acknowledges the warning and starts separately. A simulated tile choice writes no dispatch record.

## Signed paired operator

The local release packages `Hafa TV Paired Operator.app` with bundle ID `com.shimizutechnology.hafatv.pairedoperator`. It uses the same paired executable as the preview and opens with **Pairing is off**. Its plist declares local network use and `_viziocast._tcp`. The default build and `--paired` still produce their existing ad hoc bundles.

1. On an authorized macOS build host with Swift 6 or later, make the approved Apple-issued code-signing certificate and matching private key available to `codesign`. Use the certificate's 40-digit hexadecimal SHA-1 fingerprint. Keep the same bundle ID and signing team across updates and verify continuity before rotating the identity.
2. From the repository root, pass the fingerprint as a positional argument.

   ```sh
   MacPairing/build-operator.sh --paired-release "$HAFATV_RELEASE_CERT_SHA1"
   ```

   The script uses Hardened Runtime and disables the timestamp service for this local artifact. It verifies the signature against the release identifier, Apple trust anchor and exact leaf fingerprint before printing the executable path. A signing or verification failure removes the staging bundle. This route produces a local app bundle. Gatekeeper and all existing host policies still apply. Distribution would require a separately approved timestamping and notarization workflow.
3. On the authorized trial Mac, use macOS 13 or later and a Node 22.13 or later executable with built-in SQLite at `/opt/homebrew/bin/node` or `/usr/local/bin/node`. With the operator app quit, install the entire signed `.app` in `/Applications`, using the normal replacement flow for updates. Keep the installed path and bundle identity stable. Verify the installed signature and plist before first launch.

   ```sh
   app='/Applications/Hafa TV Paired Operator.app'
   plutil -lint "$app/Contents/Info.plist"
   codesign --verify --strict -R "=identifier \"com.shimizutechnology.hafatv.pairedoperator\" and anchor apple generic and certificate leaf = H\"$HAFATV_RELEASE_CERT_SHA1\"" "$app"
   ```

   Opening the current build should show **Pairing is off** and require no live settings.
4. Before any authorized LAN rehearsal, provide the private runtime values outside the bundle and repository. The packaged host contract is `LOCAL`, `TV`, `NAME`, `CERT`, `KEY` and `HOME`. The paired code supplies `TV` in memory from the verified selection. Keep the TLS files at external paths and use a trusted local launch environment. Confirm the Mac's Local Network permission for this installed bundle when the OS requests access.
5. Before any separately authorized live pairing, verify the signed app's access to the macOS Data Protection Keychain. The store uses the app's default access group. Confirm the effective application identifier and group for the chosen signing route, and add any required Apple-authorized entitlements and provisioning profile before signing an authorized validation build. The current script adds neither. Verify add, read, update and deletion with an isolated test record, including access after reinstall or update with the same app identity. Complete the approved caller-trust and control-free TV checks before any live commands.

Run `node --test MacPairing/build-operator.test.mjs` to verify the packaging paths using command stubs. This covers bundle contents, plist inputs and failure handling. Real signing, installation and Keychain access require the authorized checks above.

## Supervised launcher callback

Both signed stages and offline fixtures inject a launch callback into `OperatorSession`. The callback runs once per new `launchPending` revision after a local Start or Relaunch. The fixed transport checks the original deadline immediately before starting network I/O, after credential lookup. Stop can revoke that permission until the transport claims it. The session checks the original ten-second deadline before invoking the callback and again before reporting its result. An accepted request still needs an explicit Match. At ten seconds the Mac refuses new grants and late pages. Only the fixed rehearsal gives a timely comparison its own 30-second Match window. Other rehearsals retain the original ten-second cutoff. If the host is still clearing an opening it never granted, the Mac waits for that result with Stop available. For an opening without a grant or a timely report of non-dispatch, the Mac gives the journal three extra seconds after the original cutoff. If confirmation is still missing, it shuts down the child and reports a timeout. The next Start checks the journal for an unresolved attempt. A successful clear shows Launcher unavailable and permits an explicit Relaunch.

Stop invalidates the session, cancels the callback and closes the child. After the child closes, Stop waits up to one second for the callback. Quit can then finish. If the callback is still running, Start stays locked until it returns or the operator quits and reopens the app. A late result is discarded. Any future transport must bound its own work and respond to cancellation.

## Stage B · signed Jellyfin operator

Build separately with `bash MacPairing/build-operator.sh --jellyfin "$CERTIFICATE_SHA1"` from the repository root. The release compiler flag is `HAFATV_JELLYFIN`. The signed bundle requires the Boolean `HafaTVJellyfin` and identifier `com.shimizutechnology.hafatv.jellyfin`. Do not reuse the Stage A provisioning profile. Verify this build's profile, entitlements, signature, Local Network permission and isolated Keychain operations before household use. The packaging command alone does not provision or install the app.

Quit Stage A first. Follow the [client checks and local settings](../JELLYFIN.md). Use the restricted signed-out check before approving the playback review.
The app requires a fresh local decision for each verified TV. The launcher
name and both LAN addresses must match the review. The verified selection
supplies TV. Both stages use the same account's Supervised journal. Update both signed builds before switching between them. Older builds do not enforce TV ownership. The app derives a separate recovery digest from the verified TV's stable identity. Only that TV can acknowledge its warning, even after Forget, a restart or an address change. If a legacy warning has no identity, acknowledge only after personally identifying and checking the original TV. If that is impossible, leave the warning in place. Do not delete or move the journal. The other six tiles stay unavailable.

Run `HAFATV_E2E_NODE="$(node -p process.execPath)" swift test --package-path MacPairing` for the private-pipe journey. The child uses a synthetic viewer, in-memory listeners and disposable storage. It does not exercise the Vizio, the installed signature, or actual sign-in or playback.

## Native favorites under development

The package has an optional native app registry. The Stage A and Stage B operators never supply one. The Hafa TV favorites build supplies one built from the apps recorded on this Mac for the verified TV (see the repository README, "Hafa TV app · seven favorites"). Without it, the transport rejects current-app reads and native launches. A registry is scoped to one verified target and firmware. The firmware reported at identification and validation must agree. Missing or malformed versions leave native controls unavailable without disabling the fixed launcher.

The channel accepts only registered service names. It sends the fixed address recorded for that app from this TV's own current-app reading, or an empty message when none was recorded. A reading in a recorded app's slot counts only with exactly its recorded address. Any other address reads as a reserved other app: it never verifies a launch and is never used as a baseline. So does any other app that reports an address, since two such apps can share a slot. The Swift tests use synthetic identities, transport responses and stores. The offline bridge connects the Node trial to the Swift coordinator through private pipes. Only the favorites build packages the Node bridge, as one child over the duplex pipe; Stage A and Stage B never include it. Firmware compatibility and the recorded mappings still need the supervised session on the TV before live use.

From the repository root, run `HAFATV_E2E_NODE="$(node -p process.execPath)" swift test --package-path MacPairing --filter NativeBridge` on macOS with Node 22.13 or later. A disposable home holds each recovery journal. The tests use signed synthetic choices, an in-memory pairing store and a fake TV channel. The seven-tile test runs a simulated browser against the served grid and uses one Mac connection and recovery journal across all seven choices. It checks the Jellyfin handoff separately and expects exactly six native launches with independent readbacks. A smaller registry covers unmapped-service refusal. These tests simulate the initial launcher opening, the operator and the TV. They provide no evidence of physical openings or playback.

The Mac advertises services only when the firmware observed during pairing matches the registry. Each bridge belongs to one connection. Even if the same TV reconnects, an older bridge cannot read from it, launch an app or stop the new connection. The Mac supplies the recovery binding, firmware and readback mappings. The child can request a current-app read or one registered service by name after a fresh baseline. It cannot supply launch payloads or request pairing or deletion. A command response alone never verifies an opening. Stop revokes the pending grant and preserves a warning if the Mac cannot establish that the request stayed local.

Stop revokes the selection immediately. Concurrent Stop and Forget calls share a one-second wait for the peer to close and the native read or launch to settle. If that expires, the old operation still blocks reuse until it finishes. Forget can delete the local record after that wait without a late reply restoring it. The fixed launcher keeps its own callback grace period even when the coordinator also has native mappings.

### Offline seven-favorite operator

With `HAFATV_E2E_NODE` set to the absolute path of Node 22, run
`swift test --filter sevenFavoritesOperatorPipe` from this directory.
The Swift state machine drives a Node child over private pipes. An in-memory
TV signs choices on the served grid. The test confirms Jellyfin separately
and requires six changed readbacks. The driver and frontend are synthetic.

Outside the tests, only the separately signed Hafa TV app enables the supervised favorites mode. A native choice blocks
Relaunch during verification. A verified switch, an app already open and
a request never sent have distinct results. Uncertain openings still require
the original TV's warning to be resolved. That app (`build-operator.sh --favorites`) runs it
through `FavoritesHost`, which starts the native
bridge for the verified TV before opening the operator channel. Run
`swift test --filter packagedFavorites` with `HAFATV_E2E_NODE` set.

### Games, end to end

From the repository root, run `HAFATV_E2E_GAMES=1 HAFATV_E2E_NODE="$(node -p process.execPath)" swift test --package-path MacPairing --filter GameJourneyTests`
with Node 22.13 or later and Chrome. It takes about a minute. The daemon, the page
process, the game server and both pages are the real ones, joined by their real pipes,
socket and HTTPS on this Mac. A headless Chrome is the TV's browser, and only the TV's
own interface is played. A game starts from the Games button and from a phone, two
phones join, a live game runs, and Hafa TV comes back after End game and after the game
server dies. CI doesn't run it.

### One child for operator and driver

Run `HAFATV_E2E_NODE="$(node -p process.execPath)" swift test --filter SevenDuplex`
from this directory and `node --test duplex-pipe.test.mjs` from the repository root.
The offline test connects the operator and native bridge to the same Node child.
It uses one in-memory journal and a fake paired TV. The test requires all seven
choices in order, six native launch requests, twelve reads and a clean exit.
The fixed launcher response and Jellyfin confirmation are simulated.

Each line starts with `N` for the native bridge or `O` for the operator, followed
immediately by JSON and a newline. The Mac sends native readiness first.
The handshake allows 4096 bytes of JSON. Later native messages allow 256 bytes,
operator actions 128 and operator events 160. The adapter rejects oversized
or incomplete lines. On Stop the child asks the Mac to close the native session
and waits for its reply before ending the operator session. Neither installed
operator uses this framing.

If the driver ends first, the operator can still receive a warning and send
Stop or revoke an unused grant. A successful native close covers only the
terminal message written to the pipe. The operator checks the child exit and
drains stdout through EOF before it reports clean shutdown. A truncated final
line or a stream still open one second after process close fails that check.

The same offline fixture now also drives `OperatorSession` through Start,
Match, Jellyfin confirmation, six Relaunch actions and Stop. The test repeats
Match, Confirm Jellyfin and Relaunch immediately after each accepted press
and checks that each action runs once. A separate test stops the session
before the first host event or after a refused Start. Both channels close
cleanly without reading or launching an app. If a grant may be unread, the
Mac sends the request-specific cancellation first, then Stop. A refusal
leaves nothing to cancel, so Stop starts the shutdown in that case.
The package-only initializer requires an injected channel and launcher and
refuses all three packaged host entries. The public initializer keeps its
original behavior.

`OperatorPage.favorites` supplies the panel text and VoiceOver announcements
for this mode. It grants no permissions. When a saved warning appears at startup, the panel combines its history and
TV-specific instructions in one VoiceOver announcement. The tests check the wording for a
verified switch, a service already open, a request never sent and an unresolved
opening. No packaged app selects this panel yet. Layout and spoken feedback
still need a Mac check before live use.
