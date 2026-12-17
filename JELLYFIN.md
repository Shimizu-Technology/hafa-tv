# Supervised Jellyfin session

Create one jellyfinSession per host run. Supply the verified local addresses,
a separate HTTPS launcher origin, and the operator's review for this exact
client, version, network and shared TV. Start checks the public Quick Connect
enabled flag on the selected private server. It never initiates authentication.
A disabled, malformed or missing response blocks the shortcut. Do not change
the server to compensate.

Only the local host can read destination(). It returns the fixed static client
address while the listener is ready. Keep it alive across page expiry, app
handoff and Home. Await stop(), forget() or exit() at host shutdown. These may
interrupt playback. Sign out in Jellyfin beforehand on a shared set.

HTTP on the home network is unencrypted. Verify the client source, license,
version, TV layout, browser compatibility, storage and sign-out before sign-in.
The flags represent an operator decision and external evidence. They do not
independently inspect a browser or prove playback. Only the [separately signed Stage B build](MacPairing/README.md#stage-b--signed-jellyfin-operator)
selects this host. The regular operator and Stage A cannot select it.

## Local review before use

The operator supplies the existing LOCAL, NAME, CERT and KEY settings along
with JELLYFIN (private IPv4 only) and JELLYFIN_REVIEW (one JSON object).
No values are bundled. The object must have exactly the following fields.

- `approvedVersion` is the string `10.11.6`. The child checks the public server
  version and Quick Connect availability before offering any opening.
- `provenanceVerified` and `licenseCompatible` cover the installed web files,
  their source, notices and local modifications. A version string alone
  cannot establish provenance.
- `browserCompatible` and `tvLayoutVerified` require signed-out evidence on
  this TV. Check the separate origin, cross-origin requests and TV layout.
- `trustedLan`, `storageReviewed` and `operatorApproved` require approval
  for unencrypted local HTTP and possible sign-in retention on the shared TV.

All seven decisions must be literal true booleans. Never set an unverified
decision to proceed. Recheck after any client, TV, server or network change.
Keep the review and household settings outside the repository. Stop at a
browser warning. Neither the launcher nor the Mac may handle login or media.

## Supervised opening

From stock Home, press Start once. Stage B requires Match within ten seconds
of Start or Relaunch, including host preparation. Stage A alone has a separate
30-second comparison window. Compare every group with Jellyfin highlighted.
After Match, remote OK releases one fixed navigation to the separate local
web client. Confirm this opening on the Mac within ten seconds of dispatch
only if the TV shows the sign-in screen or library. Acknowledging an
unconfirmed result sends no command and never counts as success.

Home ends the visible session. Use a deliberate Relaunch to return. The
static listener outlives launcher expiry. Sign out on the TV before Stop,
Forget or Quit, then verify that reopening requires fresh authorization.
These checks still require household testing.
