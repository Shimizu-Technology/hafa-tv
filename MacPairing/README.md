# Hafa TV pairing

macOS library for issue 4. It includes foreground Bonjour discovery and a pairing client. The separate rehearsal executable does not link the pairing library or launch TV apps. No runtime dependencies outside the platform.

## Host integration

1. Sign the Mac host with the intended data protection Keychain access. Use one coordinator for the lifetime of the paired app, which holds a separate ownership lock from the child journal. Keep the transport and all credentials inside the trusted Mac component. Never bridge a token, PIN, identifier or certificate through Node, a page, an argument or a log.
2. On deliberate input call `VizioDiscovery.search()` and stop it on leaving the foreground. Declare local network use and `_viziocast._tcp` in the host. After four seconds require an explicit choice even for one result. Use `PairingCandidate.inspect(address:port:)` on that choice. The first handshake captures the presented leaf and cancels. A separate pinned connection reads identity. The initial observation alone establishes no trust. The candidate builds its Target from the stable identifier reported by the Vizio, the exact supported model and a 32-byte SHA-256 digest of the peer leaf certificate. Discovery must supply a genuine stable device identifier. Do not derive it from the host address or device name.
3. For first pairing, present the selected device for local operator confirmation and call pair(selected:confirmed:peer:pin:). Provide a private, cancellable local PIN prompt. The coordinator asks the injected PairingChannel for fresh evidence first. Pass a fresh `openChannel()` for each operation. The driver must check the binding on every operation before transmitting anything sensitive, cancel outstanding challenges on close, refuse redirects and never silently reconnect to a different peer.
4. For reuse, call resume(selected:peer:) on a new identity-checked channel. A mismatch requires a visible stop, explicit local Forget for the old selection and fresh pairing. No automatic retries. A successful device information read confirms identity only. It cannot prove that the TV will accept control commands. Only a verified, explicit rejection returns the rejection result from validate. A transport outage throws. The coordinator writes a blocking marker before saved-token validation and restores the credential after acceptance or a transport failure. A process crash or failed restoration during this interval can require Forget and new pairing. A blocked record alone does not prove the TV rejected it.
5. Stop closes the peer. Cancel any Mac PIN UI as part of Stop. Forget closes the peer and deletes the selected local item. Handle deletionFailed explicitly. The operator must know the TV may retain its entry. Forget cannot remove other apps' pairings. The supervisor separately tears down listeners and keeps unresolved dispatch warnings.
6. This package does not authorize page requests or enable live control. The signed-choice gate, operator review, live driver, signed-host Keychain tests and physical TV acceptance remain open.

## Verification

On December 16, 2026, Swift 6.3.3 on arm64 macOS built this draft and passed the original nine Swift Testing cases using swift test with a disposable scratch directory. The tests use synthetic identities, mock channels and a memory store. They inspect Keychain request dictionaries without making any Security framework store calls. Tests cover record scope, malformed input, changed identity and pin, cancellation and refusal, transient outage versus explicit rejection, independent pairings, storage failure, Forget during validation, Stop during validation and Stop during PIN entry.

Run `swift test --package-path MacPairing` from the repository root. The additional tests use synthetic Bonjour results, a fake transport and request construction checks. They do not browse the LAN, perform TLS handshakes or pair with a TV. Live certificate, pairing, cancellation and saved credential behavior still require the integrated Mac and Vizio test.

## Pairing preview

Run `MacPairing/build-operator.sh --paired` from the repository root to package the separate ad hoc signed preview. It opens with **Pairing is off**. The app sets authorization to false in source. No environment variable or web request can enable it. The default build still contains only the rehearsal. Neither build can launch a TV app.

The pairing flow requires an explicit search, selection, inspection and confirmation. Only a verified selection supplies the rehearsal's TV address. The PIN and pairing credential stay on the Mac side of the child process boundary. Losing window focus or minimizing cancels unfinished pairing and leaves a verified connection available. If cancellation races the final save, the session stays closed. Select the TV again to check for a saved pairing or explicitly forget it. Stop, mismatch, window close and quit end the rehearsal before closing the pairing. Forget requires confirmation and waits for the rehearsal to stop before removing the selected local record. It cannot remove the TV's own pairing entry.

Run `HAFATV_E2E_NODE="$(node -p process.execPath)" swift test --package-path MacPairing` with Node 22.13 or later. The optional pipe test uses a temporary home directory, real child processes and a synthetic signed viewer. It covers slow startup, duplicate selection, interrupted relaunch and recovery across restarts without a listener. CI enables this test.

Live use still needs a signed build with Keychain access, local network permission and the integrated hardware check. The window layout and VoiceOver remain unverified on the Mac.

## Exclusive pairing ownership

The paired app keeps one adapter for its whole lifetime. In an authorized build its first explicit Search reserves the effective user's pairing directory from the system account record, independent of HOME and CFFIXED_USER_HOME, before Bonjour starts. A second copy reports contention immediately. A missing or inaccessible parent, unexpected ownership, shared permissions or a symlink at the lock directory prevents discovery. The disabled preview never tries to acquire the lock.

The advisory lock is on the empty private directory `~/Library/Application Support/Hafa TV Pairing Owner`. Leave that directory in place. Stop and Forget close the connection while the app retains ownership. Quit invalidates the session synchronously and waits for teardown. Process exit releases the descriptor even after a crash. The descriptor is closed on exec. Node separately locks its simulation journal. This guard covers cooperating copies on the same Mac account only.

The Mac test suite uses the system Perl executable for a second process that tries the same lock in a temporary directory. The app has no Perl dependency.
