# Hafa TV pairing

Offline macOS library for issue 4. No executable, network client, UI, or control path is present. No runtime dependencies outside the platform.

## Host integration

1. Sign the Mac host with the intended data protection Keychain access. Use one coordinator for the lifetime of the exclusive supervisor journal lock. Keep the transport and all credentials inside the trusted Mac component. Never bridge a token, PIN, identifier or certificate through Node, a page, an argument or a log.
2. Discover the selected set again on each connection. Build a Target from the stable identifier reported by the Vizio, the exact supported model and a 32-byte SHA-256 digest of the peer leaf certificate. Discovery must supply a genuine stable device identifier. Do not derive it from the host address or device name.
3. For first pairing, present the selected device for local operator confirmation and call pair(selected:confirmed:peer:pin:). Provide a private, cancellable local PIN prompt. The coordinator asks the injected PairingChannel for fresh evidence first. The future driver must check the binding on every operation before transmitting anything sensitive, cancel outstanding challenges on close, refuse redirects and never silently reconnect to a different peer.
4. For reuse, call resume(selected:peer:) on a new identity-checked channel. A mismatch requires a visible stop, explicit local Forget for the old selection and fresh pairing. No automatic retries. Only a verified, explicit rejection returns the rejection result from validate. A transport outage throws. The coordinator writes a blocking marker before saved-token validation and restores the credential after acceptance or a transport failure. A process crash or failed restoration during this interval can require Forget and new pairing. A blocked record alone does not prove the TV rejected it.
5. Stop closes the peer. Cancel any Mac PIN UI as part of Stop. Forget closes the peer and deletes the selected local item. Handle deletionFailed explicitly. The operator must know the TV may retain its entry. Forget cannot remove other apps' pairings. The supervisor separately tears down listeners and keeps unresolved dispatch warnings.
6. This package does not authorize page requests or enable live control. The signed-choice gate, operator review, live driver, signed-host Keychain tests and physical TV acceptance remain open.

## Verification

On December 16, 2026, Swift 6.3.3 on arm64 macOS built this draft and passed all nine Swift Testing cases using swift test with a disposable scratch directory. The tests use synthetic identities, mock channels and a memory store. They inspect Keychain request dictionaries without making any Security framework store calls. Tests cover record scope, malformed input, changed identity and pin, cancellation and refusal, transient outage versus explicit rejection, independent pairings, storage failure, Forget during validation, Stop during validation and Stop during PIN entry.
