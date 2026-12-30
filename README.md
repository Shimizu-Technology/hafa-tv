# Hafa TV · Jellyfin navigation trial

This temporary Mac host lets the Vizio load the existing household Jellyfin Web client in TV layout. It serves only static web assets. The TV still contacts Jellyfin for user actions and media. Nothing changes on the media server, Samsung or TV firmware.

## What was verified

On December 16, 2026 the temporary prototype loaded the Jellyfin 10.11.6 sign-in screen on a V655-G9. The physical remote moved focus to Quick Connect. The saved version adds validation, limits and shutdown handling. The host smoke test fetched the index, configuration and all 29 initial JavaScript bundles. Leon confirmed Quick Connect, library navigation and episode playback on the original trial. Sign-in took about 10–15 seconds around a host restart. He noticed navigation lag and repeated Quick Connect errors after playback. Pressing Home stopped those dialogs.

## Follow-up trial

Use a freshly opened page. The updated page allows one Quick Connect request per document. After five seconds, the same button offers a reload for a retry. Reload before asking for another code. Discard any old code. This prevents overlapping attempts started through that button. It does not cancel pending server requests or hide a genuine error. A single failed request can still show an alert.

The TV page replaces the card zoom transition with an immediate white outline on animated cards. Compare Right and Left on a fully loaded row, then open an episode. Check focus visibility, pause, resume, Back, and whether any alerts return after playback. Sign out and reopen to verify fresh authorization. On the same Vizio, Leon confirmed that reopening the updated trial returned to the signed-in library, navigation felt faster and an episode played properly. This was a warm launch. It did not exercise a fresh Quick Connect attempt. Home exits the page and can leave the account signed in. Leon then used the remote to sign out and confirmed a return to the sign-in screen. He reported success on the follow-up fresh Quick Connect check without recurring alerts. This short test does not establish long-term reliability or cover every failed authorization. The temporary host was stopped after the trial.

## Run locally

Use Node 22. Run `node --test jellyfin.test.mjs`. Supply private IPv4 addresses at runtime in LOCAL (Mac Wi-Fi), TV (selected Vizio) and JF (existing Jellyfin server). Do not save household values in this repository.

Run `node jellyfin.mjs` in the foreground. The page is at `/web/index.html` on port 8753 of the selected interface. Use a separate authorized TV launch session. The host itself has no pairing or command interface. It stops after 15 minutes or on Ctrl-C. Stopping can interrupt viewing and does not sign anyone out.

## Limits

Use only on a trusted household LAN. Local HTTP is unencrypted. Address filtering limits routine access and does not authenticate the caller. Do not publish this listener or add remote control routes. Use a regular viewing profile with Quick Connect, keep codes private and sign out from Jellyfin before ending the trial. The TV may retain its session. Playback may affect watch history.

The test uses the household installation’s own [Jellyfin Web](https://github.com/jellyfin/jellyfin-web/tree/v10.11.6) files at runtime. It sets the layout preference in this separate browser origin before initialization and supplies the existing server in the web configuration. No Jellyfin bundle or credentials are included here. Recheck compatibility when upgrading.

## Home screen design and household photos

Every launcher page shares `home.html` and `home.cjs`. The screen shows the Guam time and date, a Chamorro greeting for the hour (Buenas dias, Buenas tatdes or Buenas noches) and one row of nine favorites: Jellyfin, YouTube, Disney+, Netflix, Hulu, Spotify, Peacock, Paramount+ and Starz. The focused icon grows inside a white ring. Left and Right wrap at both ends. Up and Down leave focus in place. Only `transform` and `opacity` animate, and Reduce Motion turns both off. The page fetches no fonts, scripts or images from the internet.

After ten seconds without a key, and only while a photo is showing, the icons, the large clock, the shading and the Hafa TV mark fade off the photo. A small clock with the date stays in the bottom left corner with "Press OK for apps" beside it, and so does a home screen message. The first key only brings everything back, except Left, which goes back to the photo before (see [Optional published photo set](#optional-published-photo-set)). It neither moves nor opens anything, also while it is held down. The next press works as usual. The icons stay whenever there is no photo, while a choice is under way, while the page says "Reconnecting…" and after the session ends. A waking arrow counts as input for the session as before, and a waking OK sends nothing.

The control page can dress the screen up: Christmas, New Year, none, or by date in Guam (Christmas from December 1 to 26, New Year from December 30 to January 2). New Year is a gold garland with the year in its middle, a little foil confetti, and a few slow fireworks at the sides and high up, never where there is something to read. The year and the fireworks under a message wait until it's gone. On December 31, while only the photos are on screen, the last ten seconds are counted large in the middle. "Happy New Year" with the year follows, large for about eight seconds and then where the clock is, with more fireworks and confetti, until the clock says 12:01. With the apps showing, both stand where the clock is, also if the photos leave for a moment. It goes by the Mac's clock, as the clock on the screen does: the Mac says its time with every answer to the page (`X-Hafa-Time`), and from the first one on the page counts the time that passes by itself. Until then, and four minutes after the last one, it goes by the TV's own clock. A greeting by the Mac's time comes once however either clock is set. With Reduce Motion the fireworks stand still and there is no count.

On the TV service's page, OK on an app says "Opening Netflix…" in the middle of the photo, and how to come back. The photo stays, and nothing loads or moves any more. The page only says that an app didn't open when the service answered that nothing was sent. If the app hasn't taken the screen after 15 seconds, it says that it can't tell. Page recovery then opens Hafa TV again. The next page has the ring on the last app chosen with the remote, and says so if that one certainly didn't open in the last two minutes. The child process keeps this in memory, so after a new TV connection the ring is on the first tile. Apps opened from a phone aren't remembered.

Household photos can fill the background. Add them on the Mac:

```sh
node photos.mjs add ~/Downloads/IMG_1234.HEIC ~/Pictures/beach.jpg
node photos.mjs list
node photos.mjs remove <name from list>
```

Adding converts each picture, including iPhone HEIC, to a 1920-pixel JPEG with macOS `sips` and stores it in `~/Library/Application Support/Hafa TV/Photos`. That folder is outside Pictures, Desktop and Documents, so macOS never pauses the host to ask for folder access. Adding prints only counts, never the original file names. `list` shows the generated names that `remove` accepts.

A launcher starts without waiting for photos. It reads up to 150 prepared JPEGs in the background. Each one must have a complete JPEG structure: tables, a frame with real dimensions, scan data and an end marker. If the scan reaches eight seconds, the host uses every photo already validated and ignores late reads. The host serves the grid immediately and includes the latest photo count with each signed photo grant. Each page load shuffles the photo indexes and shows every photo once before repeating the order. The first photo appears as soon as it decodes. Wide photos fill the screen. Portraits fit in full over a dim copy that blurs where supported. The TV holds only two images at a time, including during a fade. It preloads one image ahead and rotates every 8 seconds with a 1.2-second crossfade. Adjust both values in `PHOTO_TIMING` in [home.cjs](home.cjs). Reduce Motion disables the fade. Rotation pauses while the page is hidden. A slow image leaves the current one visible. The page cancels a load after 15 seconds.

Only the signed HTTPS launchers serve photos, and only to the selected TV, behind the same address, host name and TLS checks as the page. Photo access also follows the signed launcher session. Photos are served only at URLs carrying a random key. The host hands that key to the page in a response header, and only after a signed heartbeat that the matched session answers as active. Unsigned enrollment, an unmatched page, or another browser at the TV's address gets no key. The page loses the key at once when it makes a choice, when the operator relaunches or stops, or when the session ends. If the page simply stops answering, the key expires within 10 seconds. A retired page cannot disturb its successor's key. When the launcher page ends, it immediately takes the current photo off the screen, cancels any pending photo and stops the rotation. Only after a choice on the TV service's page does the photo on screen stay, until the app takes the screen or for about three minutes. A host that stays up for Jellyfin playback therefore stops serving photos once its launcher session is over. The plain HTTP navigation test and Jellyfin shortcut never serve photos, so household pictures never cross the network unencrypted. Photos are sent with `no-store`, so a removed photo cannot reappear from the TV's cache. No route accepts uploads, and no photo leaves the household network. Restart the launcher to pick up changes. Keep the photos to pictures the household is happy to see on the shared TV.

## Hafa TV home screen · navigation test

Run `node --test` with Node 22. For a temporary, read-only screen, supply the Mac Wi-Fi address as LOCAL and the selected TV address as TV at runtime, then run `node screen.mjs`. Open the host root on port 8754 in the authorized TV display session. Ctrl-C closes the listener. It also stops automatically after 15 minutes. A loaded page can remain visible after shutdown. Use Home to leave it.

Start at Jellyfin. Move left to Starz and right to wrap back to Jellyfin. Three more Right presses reach Netflix. OK explains why an app is unavailable. Pressing OK again must never launch an app in this navigation test. Verify Home and record what Back does.

The browser check below the brand reports only whether the current page has a secure context and whether a browser key API is visible. An HTTP page cannot establish what a trusted HTTPS page would support. No key is generated and no result is sent anywhere. The screen has no TV control, pairing, sign-in, storage or reporting interface. A device address is only a static file filter. It cannot authorize a command.

## Opt-in Jellyfin shortcut

Run `node shortcut.mjs` with LOCAL, TV and JF set as described above. Use this command by itself. It starts both temporary listeners and exits if either port is busy. The navigation-only command stays unchanged.

On a trusted home network, open the launcher at the Mac's port 8754. OK on Jellyfin replaces the page with the TV-layout client at the same host on port 8753. The other tiles remain unavailable. This is ordinary browser navigation. It grants no TV command access and never accepts a destination from the viewer. A ten-second warning applies only while the launcher remains on screen. If the browser replaces it with an error, use Home. Confirm success by looking for the actual Jellyfin sign-in screen or library.

Use a regular viewer profile. Both pages use unencrypted local HTTP. Jellyfin may keep the profile signed in. Sign out in Jellyfin before leaving. Home exits to Vizio and does not sign out. The 15-minute timer starts when the Mac process launches. Ctrl-C or timeout closes both listeners and may interrupt playback.

## Signed choice rehearsal · issue 3

Run this separately from the navigation and Jellyfin shortcuts. It displays the nine tiles and verifies one simulated Jellyfin choice. No TV driver, account, pairing credential or navigation target is available to the page. The server has no route for operator actions. The trial never opens Jellyfin.

Press Home and confirm Vizio Home is visible before starting. A pairing PIN can appear over an old page. It only confirms pairing is underway. The Mac reports the first page request, signing script request and accepted enrollment separately. None proves that the page is visible. If the old screen remains, stop and return to Home before a new attempt.

Use Node 22 and an interactive Mac terminal. Set LOCAL and TV to the selected private IPv4 addresses, NAME to the dedicated DNS name resolving to LOCAL, and CERT and KEY to the local certificate chain and private key paths. Keep all values out of source control. Check the host clock, DNS, certificate validity and TV availability before starting. Run `node proof.mjs`. It binds only LOCAL on port 8754. Type `start` immediately before the separate supervised display launch to https://NAME:8754/. The operator must see the focused Jellyfin tile and the same three groups of characters on both screens. Type `match` only if all groups match within ten seconds of typing `start`. Launch, page loading and key generation all count toward those ten seconds. Otherwise press Return to stop. Never share the displayed comparison or redirect terminal output to a log.

The browser generates a new nonextractable signing key. The comparison binds its public key to the origin and random attempt. The Mac checks each signature against the current one-use challenge and fixed action list. The page has nine seconds to restore contact between accepted events, five minutes without viewer input and a fifteen-minute maximum. Press OK once on Jellyfin. Expect a single verified simulation on the Mac and TV. Home remains available. On any uncertain result, exit to Home and stop the host. A fresh attempt requires a new process. Remove any temporary DNS record and verify removal.

The Vizio passed an independent HTTPS key-generation, signing, verification and remote OK test. The combined comparison and signed choice still need hardware validation. A successful rehearsal cannot enable control. Operator approval, a reviewed command lifecycle and independent hardware testing are required before live dispatch.

## Offline launch recovery

The rehearsal does not import the launch modules. No TV commands are enabled.
The future Mac supervisor must exclusively own a private journal directory,
load recovery before Start, use a monotonic clock and call tick at least once
per second. Pass only authenticated page events and local operator decisions.
Use recoveryTiles(favorites(mappings, observedFirmware)) with a fresh firmware
reading from the selected TV. Missing or changed firmware disables all tiles.
Use Node 22.13+ with built-in node:sqlite for exclusive journal ownership.
Keep the private directory on local disk. Never remove owner.sqlite. A second
supervisor must exit on lock failure. Await Stop and flush before closing the
journal. Process exit releases the lock without clearing pending attempts. No household
mappings ship here. Use currentKey on a fresh response just before native
dispatch and send only in the same turn as a successful dispatch decision.

The journal records a pending attempt before dispatch. An interrupted attempt
can therefore require acknowledgment even if the host stopped before sending.
Check the TV before acknowledging. Acknowledging never retries. A new launch
always takes a separate action. Stop and Forget here only end session authority.
Listener shutdown, pairing and credential removal belong to the future host.

## Supervised tile simulation

Run `node --test` for the offline suite. It uses synthetic IDs and does not need a TV.
For a separately authorized screen test, use the same HTTPS settings as the signed
rehearsal and run `node rehearsal.mjs` in a local Mac terminal. Start at Vizio Home.
Type `start` just before the separate display launch. Within ten seconds, compare the
three groups and the focused Jellyfin tile. Type `match` only if they agree.
Select one tile with OK. All nine tiles use simulated mappings. A signed selection
does not launch an app or count as physical verification.

Press Home, then type `relaunch` before opening a fresh screen. If the result is
uncertain, check the TV before typing `acknowledge`. Acknowledging never launches
anything. Type `stop` to close the listener. The simulator exits after 15 minutes.
It uses its own private recovery journal under Application Support/Hafa TV/Simulation.

### Integrated offline rehearsal

`integratedHost` in `integrated-host.mjs` joins the signed grid, recovery journal and Jellyfin lifecycle with injected Mac and frontend fixtures. Run `node --test integrated-host.test.mjs` for three simulated Home and Relaunch cycles, native readbacks and interrupted choices.

Call `operator.prepare()` before Start. Pass only `page` to the grid handler. Drive `operator.tick()` from the simulator and keep match, confirmation and recovery local. A changed Mac session or firmware ends the host. Await Stop, exit or Forget before releasing the journal. A new session needs a fresh host. This simulation sends no TV commands and cannot count as physical playback evidence.

### Mac operator window for the signed rehearsal

Build locally on macOS 13 or later with Swift 6 and Node 22.13 or later. Run `MacPairing/build-operator.sh` from the repository root. The last line gives the executable path inside a new ad hoc signed app bundle. Keep the local Node installation in place. This build has no distribution signature, pairing access or TV launch commands.

Open the printed executable from a trusted terminal with the same private runtime settings as the HTTPS rehearsal (`LOCAL`, `TV`, `NAME`, `CERT`, `KEY` and `HOME`). CERT and KEY are file paths. Keep their values outside the repo. The bundle contains the rehearsal scripts and records the Node executable path. It includes no household settings or certificates. Opening the app alone starts no listener.

1. Return to Vizio Home first. Have the separately authorized display launch ready. Start begins the ten-second window and opens the local rehearsal listener. Open the launcher only once the Mac says “Waiting for the TV screen”. The operator app cannot load a page on the TV by itself.
2. Compare all three groups on the Mac and the TV while Jellyfin is focused. Click Match only if they agree. A mismatch, timeout or missing screen means Stop and Home. An unresolved warning requires a separate acknowledgment after checking the screen.
3. Choose a tile once. The window shows a simulated selection. Use Home and Relaunch for a new comparison. Stop or quit to close the child and listener.

The Swift window exchanges revisioned messages with `operator.mjs` over private pipes. The child rejects outdated input and can repeat the unchanged state. The Mac ignores exact repeats and stops on conflicting revisions. Neither comparison approval nor acknowledgment is exposed over HTTP. The simulation journal is shared with the terminal rehearsal, so run only one at a time.

Use `swift test --package-path MacPairing` and `node --test` for offline coverage. Physical display, timing, accessibility and remote input still need an integrated test.

### Mac pairing preview

The [separate pairing preview](MacPairing/README.md#pairing-preview) keeps discovery and pairing disabled in the packaged app. Its synthetic tests cover the handoff from verified TV selection to the rehearsal and shutdown before Forget. The default rehearsal remains independent of pairing.

### Jellyfin confirmation rehearsal

The integrated test runs the Swift operator session and Node child over private pipes with a simulated viewer and frontend. Run `HAFATV_E2E_NODE="$(node -p process.execPath)" swift test --package-path MacPairing --filter ConfirmEndToEndTests` on macOS with Node 22.13 or later. Run `node --test` for the host tests, including abrupt child exit and recovery.

`integratedTrial` accepts the same injected fixtures as `integratedHost` and owns the supplied journal through close. It enables only Jellyfin. A blocked preflight reports failure before Start. A recovered warning stays in the journal if preflight fails. Reopen with a ready frontend to acknowledge it.

After a signed choice, the host sends `confirmingJellyfin`. The local operator must explicitly send `confirmJellyfin` for that revision. The host accepts it only for the pending attempt and strictly before ten seconds from simulated dispatch. The Mac countdown starts on receipt and may lag the host. A late response leaves a warning. Acknowledgment clears the warning and requires a separate action to open another screen.

The ordinary packaged operator stays in rehearsal mode. The [separate Stage B build](JELLYFIN.md) uses the supervised handoff. A simulated confirmation gives no credit for a physical launch, sign-in or playback.

Match and Confirm wait for the journal write before publishing success. During that delay, the viewer can keep the session alive but cannot submit a tile. A failed final write ends the session and leaves the previous pending record for recovery. If an opening fails before dispatch and cleanup succeeds, use Relaunch to make a new attempt. Even when the screen still says Session ended, each attempt consumes its own revision.

Keep the journal on a local filesystem that supports hard links. Leave `recovery.previous` in place if present. Before clearing an attempt or warning, the journal links the current unresolved record there and syncs the directory. A current warning supersedes any older link. If only the link holds the warning, a retry keeps it intact. It removes the link only after syncing the replacement. If that sync fails, restart recovers the warning even when `recovery.json` already looks clear. A power loss just after link removal can bring back an extra warning requiring acknowledgment.

### Signed Jellyfin navigation in offline tests

The handoff fixture uses `integratedHandoffTrial` with injected Mac and frontend adapters. Pass the approved frontend's local IPv4 address as `{ jellyfinLocal: local }` in the fifth argument of `gridHandler`. The served page, enrollment and signed choice response must agree on the fixed Jellyfin client address. The default operator omits this option and stays in rehearsal mode.

A single signed Jellyfin choice can return a navigation response only after the journal records the pending attempt. Disconnecting before dispatch cancels that choice. Once the host releases the response, only the operator's timely confirmation can verify the opening. Losing the response or closing the page cannot clear the warning. The local frontend stays available during playback until the operator stops the host.

Tests replace browser navigation and the frontend listener. They cannot establish whether the Vizio permits navigation from HTTPS to the local HTTP client. The client connection is unencrypted. Verify the trust and sign-out steps in JELLYFIN.md before any real sign-in.

### Supervised opening in offline tests

The `supervisedHandoffTrial` fixture adds a private exchange between the Mac and Node. After Start or Relaunch, Node saves the pending attempt before sending `launchPending`. Node marks dispatch when it writes the grant to the pipe. Expiry before that step leaves no warning. The page can report focus while the Mac fixture is working. Node withholds the comparison and refuses Match until it receives `launchAccepted` for that revision. The operator must still compare the screens and press Match within the original ten seconds. Without a Match, the Mac stops an accepted opening at the cutoff even if the pipe is silent. A Match pressed in time can finish saving until three seconds after the cutoff. This never extends the time to press Match. The supervised host reports passive Home detection as `pageEnded`. A Relaunch from the immediately preceding active screen can cross that notification once. A new opening consumes both revisions. If the page expires while a timely Match is being saved, the host reports `pageEnded` only after the save succeeds. The Mac shows the completed match and permits manual Relaunch. The expired page stays closed and the comparison revision cannot relaunch.

Before invoking the callback, the Mac may end the private pipe with `stopBeforeLaunch` and the original Start or Relaunch revision. This cancels only the matching unanswered grant, including a deadline or pairing interruption for that grant in the same process. Losing pairing still immediately closes the page. A stale revision cannot clear another opening. The Mac checks for a clean exit after the journal flush. A refused non-dispatch report with a remaining warning or a failed final write prevents a clean cleanup result.

If the fixture proves nothing was sent, `launchNotSent` retires the page immediately. Node waits for the journal to clear before offering a manual Relaunch. A timely non-dispatch report can finish saving after the deadline without extending the time to launch or Match. If delivery is uncertain, the Mac stops the child without sending a result. Stop, a lost pipe or an expired deadline while the result is pending leaves a warning. Acknowledging it never starts a new attempt.

The ordinary rehearsal uses no launcher callback. These tests use synthetic replies and give no evidence of a TV launch.

### Offline native favorites trial

Run `node --test integrated-host.test.mjs` with Node 22. The test supplies
a simulated Mac selection and synthetic IDs for all eight native favorites.
Run `node --test native-bridge.test.mjs` to exercise the pipe protocol for
all eight services. The [Mac tests](MacPairing/README.md) also run a separate
Node child against a synthetic paired TV. The separately signed Hafa TV app
(below) packages this trial. Real app availability and transitions still need a TV check.

Run `node --test combined-favorites.test.mjs combined-grid.test.mjs` for the
nine-tile rehearsal. The served HTML and the enrollment reply must both opt
in. The ordinary Jellyfin page refuses the combined reply. A native-only
trial also requires explicit opt-in on both sides. A plain rehearsal page
rejects native enrollment before signing any choice. The tests use an
in-memory frontend, synthetic app IDs and a simulated operator. Jellyfin
alone can navigate to the fixed local page and needs a separate confirmation.
The other tiles never redirect the browser.

For a native choice the trial reads the current app after recording the signed choice. It skips
an already-open target and refuses an unreadable baseline. For a different
starting app, the driver receives one service name and an attempt tied to
the selection. The host checks for a changed, matching readback for up to
ten seconds. It can finish that check after the page exits. Stop or Forget
ends the check and preserves any unresolved warning for the original TV.

Before enabling a tile, verify its stock launch and record its launch and
readback IDs separately for that TV and firmware. Test a transition from
a different app and confirm the visible destination. Leave any unproven,
ambiguous or stale mapping disabled.

### Hafa TV app · favorites

`MacPairing/build-operator.sh --favorites CERTIFICATE_SHA1` packages the signed **Hafa TV** app
(`com.shimizutechnology.hafatv.favorites`). It needs the same six launch settings and the approved
`JELLYFIN` and `JELLYFIN_REVIEW` values as the Jellyfin build. The signed-out check stays in that
build. The child is `favorites-operator.mjs`. One private pipe carries the native bridge and the
operator vocabulary. Run `node --test favorites-operator.test.mjs` for the Node host and
`swift test --package-path MacPairing --filter packagedFavorites` (with `HAFATV_E2E_NODE`) for the packaged Swift path.

Apps open only as recorded from the TV itself. After you check the TV, the window lists the
other favorites. On the TV, press Home, open one app with the remote and wait for it to finish
opening. Choose it on the Mac and press **Record**. The Mac reads which app the TV reports and
saves it in `~/Library/Application Support/Hafa TV/Apps.json` (owner-only), or in `MoreApps.json`
beside it for Paramount+ and Starz. Nothing else is sent to the TV. Some Vizio apps open through a fixed web address that the TV reports with the app.
That exact address is kept and reused only for that app. No address is typed in, taken from the
page or received from the child. The file is bound to this TV's identity, certificate and
firmware. A different TV or a firmware update means recording again. An app whose identifier
matches the launcher's web runtime or another app stays off. Saved apps take effect after
**Stop and disconnect**, then Search and Check this TV again. Approve the TV only after recording.
The Mac trusts the file only when this account owns it and its folder, nobody else can read or
write the file and nobody else can write the folder. A file that fails those checks, cannot be
read, is a link or carries an extended ACL is left untouched. Every recorded app stays off until its
permissions are fixed or it is moved aside; the launcher page and Jellyfin are unaffected.

Each Hafa TV tile still needs a signed choice after Match. The Mac reads the current app, opens
the recorded app once and requires the TV to report it within ten seconds. Nothing is retried.
An app already open is reported, not reopened. An unrecorded app's tile stays greyed out.
If the TV shows a recorded app at a different address, or any other app that reports an
address, before the choice, nothing is sent: press Home first.

Stop ends the TV connection. Any end of the session, including a timeout, the child exiting or
the TV refusing the pairing, returns the window to Search (or Forget, after a refusal). Check
this TV and approve it again before the next Start. If an earlier TV request is still finishing,
Check reports the TV busy; try again in a moment.

### Offline supervised favorites

Run `node --test supervised-favorites.test.mjs` to check the Mac operator
protocol across all favorites. The host waits for a signed heartbeat
after saving Match. It reports each native result only after the journal
write finishes. The [Swift pipe test](MacPairing/README.md#offline-favorites-operator)
uses the served grid, a synthetic TV and a simulated launcher. Both installed
operators keep their existing launch controls.

## Always-on home on the Mac mini

The mini runs `hafa-tv-home` as `agent` without a desktop session. It serves the
same favorites, photos and Jellyfin Web client. Vizio still owns the Home
button. **Home** leaves an app and returns to stock Home. The mini confirms
the recorded Home screen and requests Hafa TV. **Back** on the launcher
does nothing, so it never leaves Hafa TV. The remote's Input and Menu keys still
reach inputs and settings. To use Vizio Home itself, run `pause` and press
Home. Leaving Vizio Home afterwards doesn't end a manual pause.

### Prepare the mini

Use macOS 26 on Apple silicon, Swift 6.2 Command Line Tools and Node with
`node:sqlite` at `/opt/homebrew/bin/node` (Node 22.13 or newer). Stop the
supervised session before attempting to use the same TV. The GUI keeps using its
own Keychain and files. Do not copy a pairing credential.

As `agent`, from this repo, create the private directories.

```sh
umask 077
prefix="$HOME/.local/lib/hafa-tv-home"
state="$HOME/.local/share/hafa-tv-home"
mkdir -p "$prefix" "$state/photos" "$state/logs"
chmod 700 "$prefix" "$state" "$state/photos" "$state/logs"
home="$prefix/hafa-tv-home"
```

Keep the following files outside Git. Create `$prefix/config.json` with mode
0600. Replace every placeholder locally. Use absolute paths, the mini's private
LAN IPv4 address and the approved server's private IPv4 address. For a different
configuration path, put `--config /absolute/path` before the command and adjust
the plist arguments accordingly.

```json
{
  "hostname": "placeholder.shimizu-technology.com",
  "localAddress": "<mini LAN IPv4>",
  "certificate": "/Users/agent/.local/share/hafa-tv-home/acme/certificates/placeholder.shimizu-technology.com.crt",
  "key": "/Users/agent/.local/share/hafa-tv-home/acme/certificates/placeholder.shimizu-technology.com.key",
  "jellyfinServer": "<Jellyfin LAN IPv4>",
  "reviewFile": "/Users/agent/.local/share/hafa-tv-home/jellyfin-review.json",
  "photosDir": "/Users/agent/.local/share/hafa-tv-home/photos",
  "iconsDir": "/Users/agent/.local/share/hafa-tv-home/icons",
  "stateDir": "/Users/agent/.local/share/hafa-tv-home"
}
```

Optional keys for live photo publishing (replace placeholders with local paths,
account and group names):

```json
  "publishedDir": "/path/to/shared/published",
  "publishedOwner": "<publisher account>",
  "sharedGroup": "<shared group>",
  "statusDir": "/path/to/shared/status"
```

Optional keys for the control page's TV screen. List only what this TV does:

```json
  "phoneActions": ["return", "YouTube", "Netflix"],
  "remoteKeys": ["powerOn", "powerOff", "volumeUp", "volumeDown", "mute", "home", "back",
                 "up", "down", "left", "right", "ok", "input"]
```

- `phoneActions` lists what a phone may open: `return` (back to Hafa TV) and any of
  `YouTube`, `Disney+`, `Netflix`, `Hulu`, `Spotify`, `Peacock`, `Paramount+` and `Starz`.
  The page shows them in this order, and only the ones recorded on this TV. One wrong or
  repeated name turns the whole list off, and the status then says `phoneActions=ignored`.
  A program or control page from before Spotify, Paramount+ and Starz doesn't know those
  names. See [Add an app](#add-an-app-to-a-tv-thats-already-set-up).
- `remoteKeys` puts a remote on that screen for whoever may control the TV. Each
  key is sent once over the paired connection. Try every key on your own TV and
  leave out the ones it doesn't take. Without the setting there is no remote.
  One wrong or repeated name turns the whole list off, and the status then says
  `remoteKeys=ignored`. Update the control page before you add the setting, since
  an older control page doesn't know it and shows the TV service as not answering.
- The TV hands these keys to whatever is on, as from its own remote. When the icons
  on Hafa TV have faded, the first key only brings them back and the next one works.
- After `powerOn` from the page a pause ends. If the TV comes on with Vizio Home
  or with Hafa TV's own page from before, Hafa TV opens. Another input or an app
  may be somebody's choice, so it stays. Home on the remote brings Hafa TV then.
- A Mac with both a cable and Wi-Fi can use one of them by name. Replace
  `localAddress` with `"localInterface": "en1"`, and `frontendAddress` in the
  review file with `"frontendInterface": "en1"`. Both must have the same name.
  The host then listens on that interface's private IPv4 address and also calls
  the TV over that interface, never over another one. When the address changes
  it starts again on the new one, and while the interface has no address it
  waits. Set the keeper's `HAFA_TV_IFACE` to the same name, so the DNS name
  follows too. A fixed `localAddress` with `frontendAddress` keeps working as
  before and leaves the choice of interface to macOS. Two things are not tied to
  the interface: name lookups, and the calls that the Node child makes to the
  Jellyfin server. macOS picks the way for those.
- The separate keeper handles DNS and certificate issuance. Point the name at
  the mini on the LAN. Provide an agent-owned full chain and matching private
  key, both regular files with mode 0600. Every 30 seconds the listener checks
  both files for changes. It verifies the name, dates, key match and TLS context
  before swapping. A partial renewal leaves the prior context in use and logs
  one warning until recovery. No daemon restart is needed for renewal.
- Follow [the Jellyfin review](JELLYFIN.md) for this exact setup. Save the full
  review JSON at `reviewFile` with mode 0600. Set `launcherHost`, `frontendAddress`
  and `serverAddress` to match the new host and addresses. A signed-out check
  alone cannot enable this host. The child checks the approved server version
  and Quick Connect availability on startup. Allow the TV to reach TCP 8754
  (HTTPS launcher) and 8753 (HTTP static client) on this trusted LAN only.
  The TV contacts Jellyfin directly. Home and shutdown do not sign anyone out.
- Use 0700 directories owned by `agent` for configuration, review, photos and
  state. Keep state files 0600 with no extended ACLs or links. The mini stores
  the credential in `Pairing.json`, since this account has no login Keychain.
  Keep the entire directory private, including backups. Copy prepared JPEGs
  from the existing photo collection into `photosDir` before starting. Use
  mode 0600 and keep the generated names (16 lowercase hexadecimal digits
  followed by `.jpg`). The mini serves up to 150 photos from this folder, each at
  most 4 MiB. A set published by the control server can hold 5,000, and the TV
  plays every one before it repeats any.
- Run `MacPairing/deploy/install-mini.sh` as `agent`. It builds the release
  product, installs the binary and a fixed asset list, validates the config and
  prints the administrator commands. It never invokes sudo. Check again with
  `"$home" validate`. Validation reads only local files. If the interface in
  `localInterface` has no address at that moment, it warns and checks the rest.

### Optional published photo set

When `publishedDir` is omitted, the host loads prepared JPEGs from `photosDir`
at startup as before. When `publishedDir` is set (together with `publishedOwner`
and `sharedGroup`), the host never opens or reads `photosDir` (you may keep
`photosDir` in `config.json` as an empty 0700 folder for rollback compatibility)
and reads `manifest.json` from `publishedDir` before every heartbeat and every
photo request, with a 2-second manifest read time limit so a stalled read never
disables the launcher.

The host picks each published photo itself, so every photo is shown once before
any repeats, across apps, Home presses and restarts. The last 50 photos of a
round (half the set if it is small) wait at the start of the next one. It keeps
the IDs shown this round in `PhotoOrder.json` in `stateDir` (mode 0600, at most
256 KiB), written every 30 seconds at most and when the host stops. Deleting the
file only starts a new round. If it is missing, damaged or can't be written,
photos keep playing and the round lasts until the host restarts.

Shared directories (`publishedDir`, `publishedDir/photos` and `statusDir`) use
mode 0750 and shared files use mode 0640 under the configured `sharedGroup`
(published files owned by `publishedOwner`; `statusDir` and `now.json` owned by
the service account). Every open uses `O_NOFOLLOW` and verifies owner, group,
mode, single link and size limits. A missing, malformed, unsafe or timed-out
manifest yields no key and count 0, clearing the backdrop while keeping the
launcher tiles usable. Photo changes reach the TV without a restart: a changed
manifest SHA-256 retires the old key immediately, and the host signals published
mode to the page so it enforces an 8-second photo lease measured from heartbeat
send time on both monotonic and wall clocks, ensuring removed photos leave the
screen within 10 seconds at any slideshow speed. When `statusDir` is set, the
host makes a best-effort atomic write of the last two served photo IDs and
current set ID to `status/now.json`, refreshes it on each valid heartbeat, and
clears it when the set or session ends without blocking requests or shutdown.
With every signed message the page also names the photo on its screen, by the number
or request it asked for it with. The host counts only that as shown, and writes the
photo as a fifth key, `front`, always one of `photos`. A control page from before
`front` existed refuses the whole file, so update the control page first, and when
going back, the TV service first.

The manifest may also ask for one photo at once ("Show on the TV now" on the
control page). The next heartbeat answer tells the page, which drops the photo it
had loaded ahead, fetches the asked one at `/photos/<key>/show/<request>/<0|1>`
and fades it in. It stays 30 seconds, or as long as
the others when they stay longer (a minute at most), then the round goes on: the photo shown
counts as shown and the dropped one comes later. The host takes a request only
within 5 seconds of when it was made, only once, only when it's younger than the
host itself, and not from a manifest written before the wall clock stepped back,
so neither a restart nor a clock change brings an old one back. An answer without
the request takes the photo off at once. Anything odd, and the slideshow goes on.

While only a photo is on screen, Left on the TV's remote goes back to the photo before
it, Left again further back, and Right forward again. Past the newest one the show goes
on. The page says no more than `back` or `forward`, two fixed words of its signed
session. The host picks the photo, skips what is no longer in the set or can't be read,
and answers with a one-time request at the same address as above. It remembers in memory what was really on screen and when, one entry a
photo, also across apps and new pages. What was on before the host started comes from the
round in `PhotoOrder.json`, without times. A photo called back stays as long as one asked
for with "Show on the TV now" and counts for nothing in the round. It stays when the set
changes, as long as it is in the new one too: the host says so with the new key, and the
page keeps nothing else. A new request from the control page wins. A small line in the
place of "Press OK for apps" says how long ago the photo was on. The page holds two
pictures at most, as before, and the file of the one that just left the screen.

The manifest may also say when the photos are from (`taken`). Each heartbeat answer
tells the page the dates of only the last photos it was given, under the number or
request it asked for them with. While the icons are away, the page shows the date in
the bottom right corner, such as "June 14, 2019" over "7 years ago". It fades with
its own photo. A photo without a date shows nothing there, and a damaged `taken`
costs only the dates.

### Optional games

Four more keys connect the TV service to the separate game server. Leave them
out and the home screen has no Games button. Set all four or none:

```json
  "gamesHost": "<games server DNS name>",
  "gamesDir": "/path/to/shared/games",
  "gamesOwner": "<games account>",
  "gamesGroup": "<games shared group>"
```

- `gamesHost` is the name in the game page's address, `https://<gamesHost>:8757/`.
  It's a lowercase DNS name and can't be the same as `hostname`.
- `gamesDir` is the folder where the TV service opens its socket, `games.sock`.
  The service account must own it, with group `gamesGroup`, mode 0750 and no
  extended ACL. Use a real path without links.
- `gamesOwner` is the only account that may connect to that socket.
- `gamesGroup` is the group that lets that account reach the folder.

If a setting is missing or wrong, games stay off and everything else works. The
log says `gamesIgnored` once and `status` ends with `games=ignored`. If the
socket can't be opened, the log says `gameLinkFailed` once and the service tries
again every 30 seconds. Until the game server connects, the Games button is grey and says that games are starting. After two
minutes it says that they aren't working right now.

To let phones start a game too, add `"game"` to the `phoneActions` list.
Update the control page before you do: an older one refuses the service's answer
once games are in it.

A game ends with **End game** on the TV or a phone, or with Home on a remote. After
**End game** the service opens the TV's own Home, and from there Hafa TV opens again
as it does at any other time. If the game server stops or its page goes quiet, the same happens
after about 20 seconds. The service never opens Hafa TV over a game that is
starting, on or ending. A pause set during a game leaves the game alone, and
Hafa TV comes back when the pause is over. Starting a game ends a pause.

To switch games off, take the four keys and `"game"` out and restart the service.

### Optional private app icons

The built-in glyphs appear immediately. To replace them on the unattended
launcher, put square JPEGs in `iconsDir` (defaults to `<stateDir>/icons`).
Use `jellyfin.jpg`, `youtube.jpg`, `disney.jpg`, `netflix.jpg`, `hulu.jpg`,
`spotify.jpg`, `peacock.jpg`, `paramount.jpg` and `starz.jpg`. The directory must belong to `agent` with
mode 0700. Each file must belong to `agent` with mode 0600, have a single
link and pass the same JPEG checks and 4 MiB limit as photos. Use real
paths without symlinks. Keep the artwork outside Git.

The host reads the directory at startup. Missing, unsafe or undecodable
images leave their glyphs in place. The selected TV needs a live signed
grant to fetch the icons over HTTPS. Its private cache can keep them for a
day. Household photos still use `no-store`.

### Optional words for a tile without an app

An app that isn't recorded on this TV has a grey tile that says "Unavailable". It can say
what to do instead, for example for Spotify. Off by default. To switch it on, put
`tile-cards.json` in `<stateDir>`, owned by `agent` with mode 0600, and restart the service:

```json
{
  "Spotify": {
    "title": "Music plays from your phone",
    "steps": ["Open Spotify on your phone", "Tap the speaker sign", "Choose this TV"]
  }
}
```

Try the steps on the real TV first. The key is the app's name on the tile. The title has at most
60 characters, and there are exactly three steps of at most 80. The pictures are fixed: a phone,
the speaker sign and a TV. The tile then has its colors, and OK opens the card. Back, OK or an
arrow closes it, and so do 60 seconds. If the file is wrong or can be read by others, the tile stays
grey. Once the app is recorded, the tile opens the app and the words are ignored.

### DNS and certificate keeper

The mini already runs this separate job every 15 minutes as `agent`. The
[keeper script](MacPairing/deploy/dns-cert-keeper.sh) and
[plist](MacPairing/deploy/com.shimizu.hafa-tv-dns-cert.plist) are included for
maintenance. The installer leaves the running job alone. Before updating the
script at `$state/bin/dns-cert-keeper.sh`, set `HAFA_TV_HOST` to the same name
as the launcher in the existing agent-owned 0600 `$state/secrets/cloudflare.env`
alongside `CF_DNS_API_TOKEN` and `CF_ZONE_ID`. Keep those values out of the
plist. The keeper checks the LAN address on `en0`, maintains one unproxied A
record even when only the proxy setting changed, and checks that the certificate
and private key match. A missing or mismatched pair triggers immediate repair
with `lego run --renew-force` (lego 5.10.3). Matching pairs renew normally
with 30 days or less remaining. It writes redacted events to `$state/logs/dns-cert.log`.
The daemon watches the resulting certificate files independently.

### Pair and record before loading

Keep the TV awake on SmartCast. Pairing uses Bonjour when no address is supplied.
If more than one TV matches, use `pair "$TV_ADDRESS"` with the selected private
address. The PIN is read once from non-terminal standard input. Use a private
FIFO so the command can start the challenge before the PIN is available.

```sh
mkfifo -m 600 "$state/pin.pipe"
cat "$state/pin.pipe" | "$home" pair
rm "$state/pin.pipe"
```

When the PIN appears on the intended TV, send the four digits from a protected
file in a second `agent` shell with `cat "$PIN_FILE" > "$HOME/.local/share/hafa-tv-home/pin.pipe"`.
Remove the temporary PIN file afterward. Never put digits on the command line.

1. Either copy the GUI's private `Apps.json` (and `MoreApps.json`, if there is one)
   to `$state` with mode 0600, or open each app from stock Home and run `"$home" record YouTube`,
   `"$home" record 'Disney+'`, `"$home" record Netflix`, `"$home" record Hulu`
   and `"$home" record Peacock` while each is visible. `Spotify`, `Paramount+` and
   `Starz` work the same way. An app you leave out keeps a grey tile that says so.
2. Press Home, wait for Vizio Home to settle, then run `"$home" record-home`.
   Two readings must agree. Home must have a distinct app identifier outside
   the launcher runtime and recorded favorites. If it is missing or ambiguous,
   takeover stays disabled. Never substitute an ID from another model.
   The watcher matches Home by app ID and namespace only. On the V655-G9,
   Vizio Home reports a local page address after the Home key and a bundle
   descriptor after power-on, so the MESSAGE can't identify it. Recording
   guarantees no launcher runtime or favorite shares that slot. In the
   power-on state the TV accepts a launch without switching, so the daemon
   first reopens the recorded Home, then checks immediately. If the power-on
   screen persists, it retries up to twice, waiting at least 10 seconds between attempts.
3. Run the printed install and bootstrap commands as an administrator. For a
   foreground check before loading, run `"$home" run` and stop with Ctrl-C.
   The daemon, recorder and pairing command share an exclusive lock.

The importer uses the GUI's version-1 parser, size limit, known service names,
identifier and fixed-address checks. It requires the same stable TV identity,
TLS leaf fingerprint and firmware. The IP is only a cache. Duplicate app slots
and collisions with the launcher stay disabled. Move aside an incompatible
file privately and record again. Home has its own binding in `Home.json`.

### Add an app to a TV that's already set up

An app has a grey tile until it's recorded, and phones don't offer it. Do this as `agent`,
one app at a time, after both the TV service and the control page are updated. An older
control page refuses the service's answers once a new name is in them.

The recorder and the service can't run together, so the service is stopped for these steps.
The apps you use now keep their recordings. Signing in to the app is done on the TV itself
and never passes through Hafa TV.

1. Stop the service as an administrator: `sudo launchctl bootout system/com.shimizu.hafa-tv-home`.
2. On the TV, press Home, open the app with the remote and wait until it has fully opened.
3. Run `"$home" record "Paramount+"` (or `record Starz`, `record Spotify`). It says
   `Favorite recorded.` If it doesn't, nothing was saved: check what's on the TV and try again.
   Repeat steps 2 and 3 for the next app.
4. To offer it on phones too, add the same name to `phoneActions` in `$prefix/config.json`,
   for example `"Paramount+"`. Keep the file's mode 0600.
5. Check with `"$home" validate`, then `"$home" status`. The status must not say `phoneActions=ignored`.
6. Start the service: `sudo launchctl bootstrap system /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist`.
   Press Home on the remote. The tile now has its colors, and OK opens the app.

**Going back to an older version.** `Apps.json` never gets a name that an older program
doesn't know, because that program refuses the whole file for one. Paramount+ and Starz are in
`MoreApps.json`, which it never opens. So it starts with the recordings as they are. Leave
both files in place. For the settings it depends on how you go back:

- The control installer's `rollback` also puts back the `config.json` from before the update. Nothing is left to do.
- If you put back only the old program, take `Spotify`, `Paramount+` and `Starz` out of `phoneActions` in
  `$prefix/config.json` and restart. With them in it the old program runs, and the TV works, but it ignores the
  whole list, so phones offer no apps and no way back to Hafa TV.
- If you put back only the old control page (`rollback-page`), take them out too. With them in it that page
  shows the TV service as not answering.
- An old control page can also refuse the last thing a phone opened, if it was one of these three.
  That ends an hour after it was opened.

**If `MoreApps.json` is damaged** or from another TV or firmware, only Paramount+ and Starz go grey. The log
says so. Move the file aside and record them again.
If one of its apps has the same slot as Vizio Home or an app in `Apps.json`, only the app in `MoreApps.json` is off.
Record it again while the right app is open.

An open app is left alone however long nobody presses a key, for example while Spotify plays
music. Hafa TV comes back when the TV shows its own Home. It doesn't matter whether that app is
recorded. If the TV itself leaves the app for its Home screen, Hafa TV opens then too. A pause prevents that.

### Operation and recovery

```sh
"$home" status
"$home" pause 15
"$home" resume
tail -f "$state/logs/service.log"
```

Both plists direct launchd output to `/dev/null`. The service opens
`logs/service.log` under the configured state directory as `agent` and sends
diagnostics, including fatal startup errors, there. If the config cannot be
read, it tries the default state directory. The keeper opens its own log.
Both require an owner-only log directory and 0600 regular files. Unsafe logs
are refused. If a log is missing, check the directory, ownership and modes.

Status treats stale TV observations as offline, keeps showing
`reconnecting` during a long discovery attempt, and shows `storageBlocked`
while turn state cannot be saved. Pause defaults to 15 minutes
and accepts 1–1440.
The end time survives a restart. Pause affects automatic launches and page recovery only.

The watcher polls every 750 ms while awake. A second Home sample 500 ms
later confirms the visit. On wake it can skip that delay once SmartCast shows
the recorded Home. After reopening power-on Home, it checks immediately and
then every 250 ms for up to two seconds if needed. The daemon checks power,
input and current app again before sending. HDMI, other inputs, native
apps, the web runtime and unknown readings never trigger takeover. Standby
uses a power-only check every 1.5 seconds. One or two failed polls count as unknown.
After the second, the watcher opens a new pinned reader while the child keeps
serving. A third consecutive failure reconnects the whole session. A lost
coordinator, rejected pairing or failed TLS identity check ends it immediately.
Reconnect delays stop increasing at six seconds. Bonjour can find a moved TV
by its stable identity. A stuck Home gets at most
three sent attempts with increasing delays (15 seconds, then 60 seconds); a
refused check waits 5 seconds without spending an attempt. Leave Home for
another input and return to retry.

The page on the TV can't sign in twice, so a lost page is opened again without
the remote. The child gives a page up after 9 seconds of silence. After 15 more
the daemon takes a turn, looks at the TV once more, opens the recorded Home and
lets the normal return follow. It does this only while the TV shows the
launcher's address and that page is ours: `Turn.json` records when a tile may
have opened Jellyfin, which can keep the same address, and nothing is sent then.
A pause, a turn or choice under way, a question open on a phone, any other
screen and an unreachable TV hold it back. Repeats wait 30, 60, 120 and then
300 seconds. Five steady minutes, or switching the TV off, start the waits over.
After a restart or update the same check brings Hafa TV back if it was on.
Meanwhile the page says "Reconnecting…" and keeps the photos it already has. A
photo hidden just before can therefore stay up to three minutes after the
connection was lost, instead of eight seconds. A page that the Mac answers and
refuses drops its photos at once. After three minutes the page drops its photos
and asks for Home.

A changed TV certificate or rejected credential stops control and
logs `re-pair needed`. Unload, verify the physical TV, move the old pairing file
aside securely and pair again. Record Home and the apps again if their binding
changed. Never override the pin. The mini's exclusive process lock releases
on a crash. Only an explicit denial replaces the saved credential with a
rejection marker. A new session always checks the identity and validates the
credential before use.

The signed GUI still requires matching and confirmation. Here, a fresh accepted
launch, a pinned reading of the exact HTTPS launcher URL, signed focus
and a signed activation pulse replace the comparison step. A generic web
runtime without a URL cannot activate the page. Only the selected TV's address can enroll over
HTTPS. Use a trusted household network. Signed heartbeats keep the live page
available while idle. Nine seconds of silence ends it. Native choices still
need a baseline and readback. A Jellyfin choice first checks the current app
through the daemon's turn gate to confirm Hafa TV is still on screen, and
releases the navigation reply only within 3 seconds of asking and 1 second of
that reading. The daemon checks for a new completed TV request for the client
index and a fresh compatible current-app reading. Neither proves playback. Only warnings for this
same TV are cleared automatically, with an unconfirmed log and no replay.

### Troubleshooting

If status says the host is listening but the TV cannot connect, check DNS
and the macOS application firewall. An administrator must allow the real
Homebrew Node executable. Repeat these commands after `brew upgrade node`
because the path changes. Leave the firewall enabled.

```sh
firewall=/usr/libexec/ApplicationFirewall/socketfilterfw
node_path="$(/opt/homebrew/bin/node -p 'require("node:fs").realpathSync(process.execPath)')"
sudo "$firewall" --add "$node_path"
sudo "$firewall" --unblockapp "$node_path"
sudo "$firewall" --getappblocked "$node_path"
```

If status says `journalBlocked`, an unresolved dispatch belongs to another
TV or the journal cannot be verified. The daemon stops the listeners and
waits without retrying. Boot out the job. Check the original TV and the
configured state directory. Restore the correct directory if it was changed.
If the original dispatch has been accounted for and the journal cannot be
reused, move the whole private journal aside as `agent`, keeping the files
together. Then bootstrap the installed plist as an administrator.

```sh
journal="$state/Library/Application Support/Hafa TV/Supervised"
mv "$journal" "$journal.saved-$(date +%s)"
sudo launchctl bootstrap system /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist
```

**Hardware acceptance is still required.** Verify Home's app ID and namespace
across power cycles and returns from other apps. A matching Home slot
with a different `MESSAGE` is `bootHome`. Verify that the daemon reopens
the recorded Home first and waits for its recorded reading before launching
Hafa TV. Aim for about 1.5 seconds from stock Home appearing to visible tiles.
The private log measures the first Home poll, child handoff, final
recheck, TV response and signed focus. Only the viewer can confirm first
paint. Confirm that the launcher reports its exact URL
before activation. Check the recorded Home return,
power-on timing, HDMI and native-app immunity, Back and pause expiry, private icons and glyph fallbacks,
wide and portrait photos, shuffled rotation, live photo additions and removals (within 10 seconds without a restart), a grey tile for an app that isn't recorded, and a Jellyfin handoff and return. If the TV reports
only a shared web runtime, status can say `web`. If it keeps reporting the
launcher URL after navigation, Jellyfin stays unconfirmed.

### Rollback and uninstall

```sh
sudo launchctl bootout system/com.shimizu.hafa-tv-home
sudo rm /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist
```

Bootout sends SIGTERM and stops takeover and both listeners. Press Home to
leave any cached page. Stock Vizio operation needs no firmware change. For an
upgrade, boot out before rerunning the installer. To uninstall, remove only
the installed prefix and this service's private state after preserving any
wanted recordings and photos. Coordinate removal of the separate keeper and
certificate files first. Removing local state does not revoke TV pairings or
Jellyfin sessions.
