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
No values are bundled. The playback review must have exactly these fields.

- `launcherHost`, `frontendAddress` and `serverAddress` are the reviewed
  values of `NAME`, `LOCAL` and `JELLYFIN`. Changing any of them requires
  a new review. The operator checks the network and browser in person.
  Only the unattended service on the mini also takes `frontendInterface` in
  place of `frontendAddress` (see the README). The commands here do not.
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

## Signed-out compatibility check

Get separate permission for this check. Start with a signed-out TV. If you
cannot verify that, stop. Use the same signed Stage B app, launcher name,
Mac LAN IPv4 address, reviewed client and Jellyfin server intended for the trial.
Set `signedOutCheck` to true and both `browserCompatible` and
`tvLayoutVerified` to false in the local review. All other checks still apply.
This decision authorizes only the signed-out check. Mixed settings fail.

After verifying the TV, choose **Check this TV while signed out**. From
Vizio Home, complete Start and Match within ten seconds. Wait for the TV
to invite OK, then press OK on Jellyfin once. Verify that the HTTPS launcher
opens the separate HTTP page at port 8753, the public server check passes,
and the actual signed-out Jellyfin Web layout is visible and legible.
Confirm on the Mac within ten seconds of handoff only if all three checks pass.
The Mac countdown is approximate. The host enforces the deadline.
Stop on a browser warning, missing banner, retained account, library,
blank page or incompatible layout. Never enter credentials or approve a code.

The check serves the same static client with a restrictive content policy,
blocks input and reads only public server metadata across origins. A client
that requires more endpoints may fail this check. Do not relax the policy
during a trial. No client or TV report sets review flags. Press Home and
close the check. Record the result privately without codes or identifiers.

## Supervised opening

After a separate review and permission for sign-in, quit the check and
launch again with the playback review. Omit `signedOutCheck`. Approve
Jellyfin for the exact verified TV only after checking this browser, server,
network and shared storage. Stop and repeat the review if any changes.
Every new selection requires a new decision, even on the same Mac.

From stock Home, press Start once. Stage B requires Match within ten seconds
of Start or Relaunch, including host preparation. Stage A alone has a separate
30-second comparison window. Compare every group with Jellyfin highlighted.
The Mac then shows Match saved until the launcher on the TV answers. Only
that answer makes it say Screen accepted. If the launcher ended meanwhile,
the timely Match leaves no warning: press Home, then Relaunch.
After Match, remote OK releases one fixed navigation to the separate local
web client. Confirm this opening on the Mac within ten seconds of dispatch
only if the TV shows the sign-in screen or library. Acknowledging an
unconfirmed result sends no command and never counts as success.

Home ends the visible session. Use a deliberate Relaunch to return. The
static listener outlives launcher expiry. Sign out on the TV before Stop,
Forget or Quit, then verify that reopening requires fresh authorization.
These checks still require household testing.
