# Hafa TV control

Run the control server with Node 22.13 or later. It serves the pages in `public/` directly.

| Environment variable | Value |
| --- | --- |
| `HAFA_CONTROL_CONVERTER` | Absolute path to the `hafa-photo-convert` executable from this repository |
| `HAFA_CONTROL_STATE` | Absolute path to the service's private data directory |
| `HAFA_CONTROL_NAME` | DNS name for the control page |
| `HAFA_CONTROL_AWAY_NAME` | Optional second DNS name, for the page's Tailscale address |
| `HAFA_CONTROL_DOOR` | Optional. Port 443 of the home address, for one address without a port: the number of the open socket that the program that starts this one hands over (`3` to `9`), or `none` when it couldn't open it |
| `HAFA_CONTROL_PORT` | HTTPS port of the home listener, and of the links when there's no address without a port |
| `HAFA_CONTROL_INTERFACE` | Local interface for the HTTPS listener |
| `HAFA_CONTROL_TLS` | Directory containing `identity.pem`, the certificate chain followed by its matching private key |
| `HAFA_CONTROL_TLS_UID`, `HAFA_CONTROL_TLS_GID` | Numeric owner and group IDs for the shared TLS material |
| `HAFA_CONTROL_IMMICH` | Optional local Immich address (`http://127.0.0.1:PORT`) |
| `HAFA_CONTROL_IMMICH_FROM` | Start date for photo review (`YYYY-MM-DD` in `Pacific/Guam`, or ISO timestamp); required when `HAFA_CONTROL_IMMICH` is set |
| `HAFA_CONTROL_GAMES` | Optional games host name for the guest link (`https://<host>:8756/`); set together with `HAFA_CONTROL_GAMES_DIR` and `HAFA_CONTROL_GAMES_UID` |
| `HAFA_CONTROL_MESSENGER` | Optional address of the messenger for family off island (`https://<host>`, no port or path), only with the games settings. `http://127.0.0.1:<port>` is for practice on one computer |
| `HAFA_CONTROL_GAMES_DIR` | Absolute path to the games control socket directory containing `control.sock` |
| `HAFA_CONTROL_GAMES_UID`, `HAFA_CONTROL_GAMES_GID` | Numeric owner ID (and optional group ID) for the games control socket directory and socket |

Run `node control/cli.mjs serve` as the control service account. Use `serve --private` to open the local administration socket by itself. That mode uses the configured name and port when preparing a link for the next HTTPS session.

Run these commands as the control service account on the same host, with `HAFA_CONTROL_STATE` set to the server's directory.

1. `node control/cli.mjs first-owner` prints the first owner's invite link. Open it in the browser to approve and tap **Ask to join**.
2. Compare the code on that device, then run `node control/cli.mjs confirm CODE` on the host.
3. `node control/cli.mjs devices` lists approved devices and their IDs. If the only owner loses access, run `node control/cli.mjs replace-owner DEVICE_ID` and confirm the new device's code through the same flow.

Run the control tests with `node --test control/control.test.mjs control/control-page.test.mjs control/tv.test.mjs control/games.test.mjs`. The server tests start HTTPS on an ephemeral loopback port and use a freshly generated certificate and a temporary database.

## Who may do what

The page knows two kinds of people. **Can manage** (`owner` in the code) may do everything, and only they invite,
change and remove people. **Family** (`member`) sees photos and sends new ones to be checked, and usually uses the TV
and starts games. What's different for one person is under **People**, their name, **Special rights**. A change takes
effect at that person's next request, and an open page follows within three seconds.

| Right | Name in the code | What it allows |
| --- | --- | --- |
| Use the TV | `tv-remote` | The volume, on and off and the TV's other keys, open apps, back to the photos, the message, show a photo now |
| Start games | `games` | Play: open games on the TV, skip turns, remove players and go back to the photos. This phone chooses in the room. Without it a member can still join a room that's open |
| Edit photos and albums | `photos` | Hide, bring back and delete photos, see hidden ones, approve or skip new ones (Immich included), albums, what plays |
| Add photos without a check | `uploads` | Photos this member sends go straight to the TV |
| Change how the TV looks | `tv` | All of Use the TV, and theme, speed, photo dates and staying in the TV's own menu |

Everybody may look at the albums, as far as they see the photos: an album is there with the photos that show, and one
whose photos are all hidden isn't there at all, for whoever can't edit photos. `/api/photos` sends no more than that.

A new Family invite starts with the first two on, and so does somebody who could manage and becomes Family. Nobody else's
rights change by themselves. Who had the whole `tv` keeps it, and it shows as a special right. Members from before there
were rights hold `tv-apps`: apps, the message and back to the photos, without the keys. Whoever misses one of the first
two has one button under People, **Give the usual Family rights**. Somebody has one of the TV's three rights at most, and
the stronger one holds the weaker ones. A version from before `tv-remote` doesn't know that right: after going back to
one, turn on **Control the TV** there for Family.
Before you go back to a version without the switches, cancel the open invites: see
[Go back](deploy/README.md#go-back).

[`public/rights.js`](public/rights.js) is the one definition, for the server and the page. Every route in
`http.mjs` names what it `needs`: a switch, `member`, `owner`, `joining` (devices without access that ask for
it) or `anyone`. Page files are `public` instead. The server doesn't start if a route has neither. To add an
address, name what it needs there and add it to the test that asks for every address as every kind of person.
The server looks the rights up again for every request, and every answer to a signed-in device carries them in
the `Hafa-Access` header. `Hafa-Page` next to it says which page the server has now, so that one from before an update can
load itself again (`public/updates.js`).

## Startup permissions

Prepare the state directory for the account running the service. That account must own the directory and its SQLite files. The directory uses mode `0700`. Existing SQLite files must be regular files with one link and mode `0600`. The server creates the database and the local socket in this directory.

The TLS directory and `identity.pem` must both belong to the owner and group configured by `HAFA_CONTROL_TLS_UID` and `HAFA_CONTROL_TLS_GID`. The directory uses mode `0750` and the PEM uses mode `0640`. Use a regular PEM file with one link. The control service account needs group read access when the TLS material belongs to a different account.

With your own paths in the environment, set the modes after assigning ownership:

```sh
chmod 0700 "${HAFA_CONTROL_STATE:?set the state directory}"
chmod 0750 "${HAFA_CONTROL_TLS:?set the TLS directory}"
chmod 0640 "${HAFA_CONTROL_TLS}/identity.pem"
```

If startup fails a file check, the CLI prints which check failed, such as `invalid-state-directory`, `invalid-state-file`, `invalid-tls-directory`, `invalid-tls-file`, or `invalid-tls-pair`. A successful `confirm CODE` prints the approved device’s ID, name, and invite purpose.

## Signed in

A browser is signed in with a cookie that lasts 400 days. Some phone browsers stop sending it after a while in the background, until somebody closes and opens the browser, although it's still there. So the page has a second proof beside it:

- While somebody is signed in, the page makes a key in the browser (P-256, in IndexedDB) that can sign but can't be read out, not even by the page. Each time the page is put away, the tab gets the key too (`history.state`), in case the browser loses the rest of its storage along with the cookie. The page sends the server the public half (`/api/key`). A device has a few keys at most at each address.
- When `/api/session` says that nobody is signed in, it also has a question. The page signs it and sends that to `/api/come-back`. The server then gives the browser a new cookie for the same device. A question works once, for two minutes, at the address that asked it, and not after a restart. Tries are limited each minute.
- The cookies from before (the five last used) go on counting, because the browser may find one again. All of them and the keys end when the device is removed, and when its sign-in at that address moves to another browser.
- When the cookie goes missing while the page is open, everything on the page stays, and the request that was refused goes again. Photos on their way go on.
- If the browser doesn't take the new cookie either, the page loads itself again, once in a minute at most, and then says what to do.
- Check again also gives a browser that seems to be a stranger one fresh start, because a new page may find what the open one couldn't.
- The log says what happened, without saying whose phone it is: `controlKey` when a key arrives, `controlComeBack` when somebody comes without a cookie, both with what the page found in the browser (`been:`, `storage:`).
- The cookie is set again when the page is opened, not with every answer.

A fix only helps a phone that runs it. When Chrome on an iPhone starts, it opens its tabs again, and takes scripts it still has without asking the server. So `index.html` names every script and style with the page's version (`/at/<version>/control.js`), and scripts name each other relative to that (`./parts.js`, never `/parts.js`). A signed-out page from before an update loads itself again too, and so does one that was opening just when the update came: the files of another version aren't served, so there's never a mix.

`earlier_sign_ins` and `device_keys` hold this. A version from before them finds the newest sign-in where it always was. Whoever it signs out meanwhile stays out, also after an update.

Each time the log has one line: `controlComeBack`, the time, what happened (`signedIn`, `noKey` or `refused`), how many of our cookies the browser sent, when the page noticed (`opened`, `reloaded`, or `again` for a tap), and the browser's version. It never says whose phone it was.

## One address, at home and away

With `HAFA_CONTROL_DOOR`, the page is `https://NAME`, without a port, at home and wherever a phone has Tailscale on. So there's one bookmark, one sign-in and one kind of link.

- **Over Tailscale** phones reach this Mac's home address itself: it's a route that this Mac announces to your Tailscale network. The name keeps its one DNS record, and a phone with Tailscale on goes that way at home too. When Tailscale on this Mac is down, such a phone has to turn it off to reach the page at home. Phones without Tailscale never notice.
- **Port 443** belongs to the system, and this server never has the rights for it. Something else opens it and hands it over. When the home address has changed since, the server ends, so the next start opens it anew.
- **The port from before** (`HAFA_CONTROL_PORT`) stays open. A browser tab there goes to the address without a port, with its path and what's behind the `#`, once it has seen that one answer. It stays when photos are still waiting to be sent there. An icon on the Home Screen stays too, because leaving would bring in the browser's bars. "This phone" there says the new address. The cookie belongs to the name and not the port, so the sign-in is the same. What a tab keeps for itself stays behind: words typed into a field, filters, and how far somebody had scrolled.
- Every link, invite and code has the address without a port, wherever it was made.
- What a phone sent and heard no answer to is remembered for all ways together, so sending it again another way does it once.
- Port 443 sends `Strict-Transport-Security` for one day, for this name only.
- `/api/reach` answers that somebody's here and nothing else. Only the page's addresses from before may read it from another address.

When port 443 can't be used, the page still runs on `HAFA_CONTROL_PORT`, and the links have that port again. The log says `controlPort443Unavailable` and what to do.

The second address below still works for whoever is signed in there. Its page then has one line and one button that lead to the one address, with the same link that works once. Invites made there are for the one address.

### Phones that come over Tailscale

Tailscale hands them on, so all of them arrive with this Mac's own address. With or without `HAFA_CONTROL_DOOR`:

- They have 128 connections together, beside the 128 of everybody at home, on each port. Phones that hang on one side never keep out the other.
- Each phone may try 5 wrong links and 10 requests to join in a minute, as every address at home may. Together they may try 25 and 20.
- Every answer to them says `Hafa-Way: tailscale`, and the page follows from the next answer on: it looks for the picture every 6 seconds instead of 2, and takes the small one, because it may go over mobile data.
- A program on this Mac looks the same as such a phone. It gets no further than anybody who isn't signed in.

## The second address

This is what there was before one address, and still is without that setting.

With `HAFA_CONTROL_AWAY_NAME` set, the same page also listens on this Mac's own Tailscale address, on the same port and with the same certificate, which then has to hold both names. Everything the home address refuses is refused there too.

- The server finds the Tailscale address by its range, `100.64.0.0/10`, on a tunnel interface, and looks again every second. The listener opens when the address appears, moves when it changes and closes when it goes. With two such tunnels it opens neither. Nothing here can stop the home address or the start of the server.
- Each listener only answers callers from its own network and only for its own name.
- A cookie, an invite or a link made at one address is worth nothing at the other. A signed-in device gets there with "Use this away from home", which makes a link that works once, for two minutes. The other page names the device and asks before it signs the browser in, because anybody could have sent the link. A browser that's already another device there can switch or stay. It can't switch to a member when it's the only browser where an owner is signed in. Both sign-ins belong to one device, so removing it or changing it counts at both addresses. The links are only in memory, and a restart ends them.
- Without the setting, nothing about a second address shows. Someone who isn't signed in at home isn't told about it either.

`devices` in the CLI then also lists where each device is signed in, as `signedInAt`.

The log says `controlAwayOpened` and `controlAwayClosed` when the listener comes and goes, `controlAwayNoCertificate` when the certificate lacks the second name, `controlAwayUnavailable` when it can't listen, and `controlAwayIgnored` when the name is wrong or the same as the home name.

## Changes from the page

A phone can lose its connection without noticing. So the page gives every change
its own number, in the `Hafa-Change` header, and sends the change again with the
same number when no answer comes. The server does it once and remembers the
answer for up to five minutes, for the same device, address and content. The
answer is gone sooner when too many are kept or the server restarts, and then the
same number does the change again.

A new change gets this by using `api(path, data)` in the page and `write(...)` in
the server's route table. If a second tap must not make a second thing, keep the
number and pass it again: `api(path, data, number)`.

## Photo library

Set `HAFA_CONTROL_PUBLISHED` to the absolute path of the published directory and
`HAFA_CONTROL_SHARED_GID` to its numeric group ID. The directory must belong to
the control service account and use mode `0750`. The server creates its photo
subdirectory, writes shared files with mode `0640`, and reconciles the library
before opening its listeners. Set `HAFA_CONTROL_STATUS` and
`HAFA_CONTROL_STATUS_UID` to enable the TV's current-photo indicator.

The local import command takes absolute paths. The expected-hidden file
contains one basename per line.

```sh
node control/cli.mjs import --shown "$shown" --hidden "$hidden" --expect-hidden "$list"
```

If an expected file is known to be gone, pass `--accept-missing-hidden LIST`
with those basenames. The command refuses shown files with those names.
It skips dot files and lists the names and reasons for refused entries. Any
hidden-side failure or unaccepted missing file blocks the entire shown side.
Any failure exits with status 1.

A photo that's sent again is recognised by its file or by the picture made from it. Known limit: when a phone saves the
same photo again with other pixels (another quality, or edited), it comes in as another photo.

The server uses the configured converter for uploads and import. Set
`HAFA_CONTROL_CONVERTER` before starting the daemon. With no converter, the
server still serves the existing photo library and reports that new photos
cannot be prepared.

### When a photo is from

A photo can have a date: a day (`2019-06-14`), a month or only a year. It's the wall
clock where the photo was taken, so there are no time zones. `how` says where it came from:

| `how` | From | Kept |
| --- | --- | --- |
| `camera` | The file's own EXIF date, read by the converter before it leaves everything out of the prepared picture | The day and the time |
| `saved` | When there's no camera date: Immich's date, or a list made by hand | Only the month |
| `person` | Someone set it on the page | As exact as they said |

A date in the future, before 1900 or from a clock that was never set counts as none. A date
found later never takes the place of one that's there, nor of a person's "no date".

The converter writes the date to a small file beside the prepared photo (`<photo>.taken`,
mode `0600`), never into the picture. An older converter writes none and an older server
ignores it, so either can be updated first.

`GET /api/photos` gives `taken` and `takenHow`. `POST /api/photos/:id/taken` takes
`{ version, taken }`, where `null` means no date, or `{ version, undo: true }`, which puts
back once what a person's last change replaced. A photo changed in between is 409
`photo-changed` with `current`. `POST /api/settings/dates` with `{ dates, version }` shows
the dates on the TV or not. `version` is `datesVersion` from the settings.

For photos added before this, run this as the control service account with the server up:

```sh
node control/cli.mjs photo-dates "$list"
```

The list is an absolute path to a file with one `{"hash", "taken", "how"}` per line. `hash`
is the SHA-256 of an original or a prepared file, `how` is `camera` or `saved`. It prints
only counts: `set`, `already`, `unknown` (no photo here has that hash) and `invalid`.
Unknown lines are normal, and running it twice changes nothing more.

The published manifest carries the dates as `taken`, a list in the order of `photos`: a day
at most, never the time or `how`. It's left out when the setting is off or no photo has a
date. An older TV host ignores it, and an older control server never writes it.

### Deleted photos

Deleting a photo moves it to **Recently deleted**. It leaves the TV's folder
before the change is saved, and only people who may edit photos still see it.
The server removes its files after 30 days. It counts the time since the server
started, also while the Mac sleeps, with a clock nobody can set, and saves that
once an hour. A computer clock that jumps a year ahead therefore removes nothing.
Time the server was off doesn't count, so those photos stay that much longer.
**Delete now** and **Empty** remove them at once. Afterwards only the photo's
checksum stays, so the import and the Immich review don't bring it back. Adding
the same photo again by hand does.

Whoever has **Edit photos and albums** may delete and restore. **Delete now** and
**Empty** are for owners.

Every photo that gets hidden, deleted or removed for good goes through
`photoLeaves` in `photos.mjs`, inside the change's transaction. Whatever else
uses photos lets go of them there. A photo that only leaves the TV because other
albums were chosen doesn't: `tv_photos` says which photos the TV may play.

### Turned photos

A turn never touches the photo as it was added. The server makes a second pair
of files from it under a new name, so the TV loads the new picture. If those
files are lost, the photo shows the way it was added and counts as not turned.

### Databases from before "Recently deleted"

At the first start the server rebuilds the photo table in one transaction. It
checks that every photo, state and album is still there and otherwise leaves
the old table alone. An older version of the server can still use the new
database, and doesn't show recently deleted photos. In that version, deleting one
photo is for good. A page that was left open from this version sends its deletes to
`/api/photos/many/delete`, which the older one doesn't have, so nothing is lost.
Going back also removes the turned files, and those photos show as they were added.

## Photos in games

Whoever has **Edit photos and albums** can choose photos for the games on the
control page: **Use in games** on one photo, or **Photos for games** to go through
several in a row. Each gets a person, place or event, a short name, and a year or
"not sure".

Set `HAFA_CONTROL_GAME_PHOTOS` to the absolute path of a folder for them and
`HAFA_CONTROL_GAME_PHOTOS_GID` to the numeric group ID of the account that runs
the games. Set both or neither. The folder must exist, belong to the control
service account and that group, and use mode `0750`. It can't be inside the
published, status or state directory, or contain one of them. Don't use the
published library's group: the server refuses to start with it, because everyone
who may read the library could then read the names and years. The
control service account must be a member of the games' group so it can hand files
to it.

The folder has `list.json` and five JPEG files for each photo, mode `0640`, with
a longest side of 12, 24, 48, 96 and 1280 pixels. A smaller photo isn't enlarged,
and below 288 pixels the first four shrink with it, so they are always a blur
beside the last. Pictures in any other size are never given to the games: the
server makes them again when it starts. The converter draws them from the prepared
photo, without metadata. Their IDs are random and differ from the IDs in the library.
Only marked photos that the TV may play are there: hiding or deleting a photo, or
choosing albums it isn't in, takes it out of the list before the change is saved,
and its files are removed right after. With nothing marked, nothing is written.

A hidden photo keeps its name and year, and is back in the games when it's shown
again. Deleting a photo ends its place there: `photoLeaves` in `photos.mjs` forgets
it. If the photo is restored or sent again, somebody has to choose it for the games
again. The same goes for one that an older version of the server deleted and restored.
The row remembers which file its pictures are drawn from (`source`). When the photo is
turned, here or by an older version, it gets a new ID in the games, so the old pictures
leave at once and it's back when the converter has drawn the turned ones. Photos that
somebody chose stay in the games when that person loses the right.

Names that differ only in capitals, spaces, apostrophes or other punctuation are the same
name (`game-names.mjs`), with one spelling. A photo that gets such a name takes the spelling
that's there. Writing it differently on a photo that has it changes it on all of them.

The list is good for ten minutes, and the server renews it about every five. If
the server stops, or an older version runs that doesn't know the folder, the games
stop using family photos when the list runs out, also in the middle of a game. After
going back to an older version, or switching this off, stop the server and empty the
folder to do that at once. A running server fills it again.

If the folder can't be used, the log says `controlGamePhotosFailed`. The rest of
the control page keeps working and the server tries again every few seconds. If
the right list can't be written, for example because the disk is full, the list is
removed, so the games have no family photos instead of a hidden one. Only when it
can't be removed or emptied either, or while pictures that should be gone can't be
removed, do the page and the reply to a change say that a game may still show a photo. If only the folder's mode or
group is wrong, nothing new is written, but files of hidden photos are still removed.

`games-photos.mjs` in the repository root has the reader, which the game server uses (`games/README.md`,
"Family photos"). The installers make the folder and set it up: `games/deploy/README.md`,
"Family photos in the games".

## Immich photo review

Set `HAFA_CONTROL_IMMICH` (`http://127.0.0.1:PORT`) and `HAFA_CONTROL_IMMICH_FROM`
before starting the server. An invalid value, or an address without a start date,
refuses to start (`invalid-immich-address` or `invalid-immich-start`). Without
both an address and a stored key, everything else works normally and `/api/review`
reports `not-set-up`.

Run these commands as the control service account with `HAFA_CONTROL_STATE` set:

- Set or replace the API key (requires `asset.read`, `asset.view`, and `asset.download` only):

  ```sh
  node control/cli.mjs immich-key
  ```

  The command prompts for the key without echoing it, verifies it against the
  configured Immich server, saves it atomically to `immich-key` (mode `0600`) in
  the state directory, and starts a full review pass. On success it prints JSON
  with `configured`, `version`, and `permissions`. On failure it prints an error
  code such as `key-refused`, `key-permissions`, `unreachable`,
  `immich-not-configured`, or `invalid-immich-key` and exits with status 1.
  The key is never passed in arguments or environment variables, and never
  printed or logged. If the stored file is damaged or has the wrong mode, the
  server ignores it, reports `controlImmichKeyIgnored` and runs without Immich;
  set the key again to repair it.

- Remove the stored key:

  ```sh
  node control/cli.mjs immich-key --remove
  ```

  Deletes `immich-key`, stops review passes and approvals, and prints
  `{"configured": false}`.

- Record photos already decided by hand (optional, before setting the key; works in `--private` mode):

  ```sh
  node control/cli.mjs immich-decided --added "$added_list" --skipped "$skipped_list"
  ```

  Pass at least one of `--added` or `--skipped` with an absolute path to a file
  containing one Immich photo ID per line. Prints `{"added": n, "skipped": n, "already": n}`.
  If any ID is invalid or appears in both lists, nothing is written and the
  command prints an error code and exits with status 1.

## TV actions

When `HAFA_CONTROL_STATUS` and `HAFA_CONTROL_STATUS_UID` are configured and the
TV service exposes `tv.sock` (mode `0660`, owned by `HAFA_CONTROL_STATUS_UID`,
group `HAFA_CONTROL_SHARED_GID`) in that directory, the page's first screen displays what is
currently on the TV, offers listed app buttons and **Back to photos**, and
provides automatic-return pause and resume controls (under Settings). Which of these a
member gets depends on [their rights](#who-may-do-what). If the socket is absent or the TV service does not answer, it notes
that the TV controls aren't working right now while home screen messages and slideshow
speed keep working.

When the TV service lists `remoteKeys` (see the main README), a device with
**Use the TV** also gets the TV's own remote: power, volume, mute, Home, Back,
arrows, OK and input. Only the listed keys show, and while the TV is off only
**Turn on the TV**. Holding a volume key repeats it, and each step waits for the
answer to the one before. A key is never sent again by itself. If an answer gets
lost, the page says so and leaves the next press to the person. One device may
send 300 keys a minute. Key presses aren't in the event log.
It works the same away from home. When the icons on Hafa TV have faded, the first key
only brings them back, as with the TV's remote.

### Show on the TV now

Whoever has **Use the TV** can put one photo on the TV at once: `POST /api/tv/show`
with `{ photo }`. The photo fades in within about three seconds, stays 30 seconds
(`SHOW_MS` in `published-manifest.mjs`), or as long as the other photos when they stay
longer (a minute at most), and then the slideshow goes on where it was.
The photo the TV had loaded ahead stays in the round, and the one shown counts as shown.

The answer is `{ sent: { request, photo, state, age } }` or `{ refused }`. A refusal never
waits for later:

| `refused` | Why |
| --- | --- |
| `off`, `otherInput`, `unreachable`, `needsPairing`, `busy` | What the TV service says |
| `notLive` | Something else is on the TV. The page asks once whether to switch, and then sends the photo again |
| `notShowing` | Hafa TV is on, but its photos aren't playing (no recent `now.json`) |
| `photoHidden`, `photoDeleted`, `photoWaiting`, `photoMissing` | The photo may not be on the TV now |

A member who can't see hidden photos gets 404 for a hidden or deleted one. Without an
answer from the TV service it's 503 `tv-unavailable`. `GET /api/tv/showing` gives the
last request as `{ show: null | { request, photo, state, age } }`. `state` is `sent`, then
`on` only once the TV's own `now.json` lists the photo, and `over` when it no longer does.
A request that no TV took within 15 seconds is `missed`. Asking again for the same
photo while it's sent or on is the same request. Another photo replaces it.

The request travels in the published manifest, as `show: { photo, request, at }`. The
photos and their order stay the same, so the TV keeps its key and nothing blinks. A
photo that doesn't play (other albums are chosen) still may be asked for. Its file is
copied into the published `photos` folder for the request, and the clean-up keeps it
only while the request is in the manifest. The request leaves the manifest after
80 seconds, when it's missed, when another one replaces it, and in the same change
that hides, deletes or turns the photo. It's only in memory, so a restart takes it out.

The TV takes a request only within 5 seconds of `at`, only when it was made after the
TV host started, once, and not from a manifest written before its clock stepped back.
Anything else, and the slideshow goes on as it was. An older TV ignores the field, and
the request ends as `missed`. An older control server never writes it. `now.json` and
the TV socket are unchanged, so both mixes play photos as before.

### What is in front, and what just played

`now.json` names the photo in front and the one loaded for next, or, for a moment after a request, the one
that goes and the one that comes. A newer TV service also says itself which one is in front (`front`), and that is
believed. For an older one `played.mjs` works out from the order of the reports which one is really in
front. It reads them every second, with no page open. `GET /api/now` (`photos`), the "On the TV" mark in the
library and "Hide this photo" are about that one alone. `next` is the photo that comes after it, and is only there when
the TV service says itself what's in front, and the photo isn't hidden or deleted.

`GET /api/now` also has `played: { on, photos: [{ id, ago }] }` for everybody who may see the photos: the one in
front, and the last few before it, newest first, with how many milliseconds ago each was last up.
`GET /api/played` has all of them, the one in front too. A photo is in it once. One that was only loaded ahead,
or that moved up without ever being seen, isn't. Whenever that isn't certain, and after a start, a gap in the reports or a
new list of photos, the first one named counts as in front. A hidden, deleted or missing photo leaves at once, and Undo
brings it back. This is only in memory, so after a restart it starts empty.

When the TV itself says that something else is on, `on` is `null` and the photo that was just up is the first one.

Without `front`, two cases can't be told from the reports. A photo that takes many seconds to load may count as played a little
before it is up. And one somebody asked for with Show on TV that the TV can't draw counts as in front for about five
seconds, and as played.

## Games

Set `HAFA_CONTROL_GAMES`, `HAFA_CONTROL_GAMES_DIR`, and `HAFA_CONTROL_GAMES_UID`
(plus optional `HAFA_CONTROL_GAMES_GID`) together, or leave all of them unset.
Partial or invalid values refuse to start (`invalid-games-host`,
`invalid-games-directory`, `invalid-games-uid`, `invalid-games-gid`). Without
these settings, the header hides the **Games** link for everyone and `/games` reports that
games aren't set up yet.

The games control directory must use mode `0750` and `control.sock` must use
mode `0660`, both owned by `HAFA_CONTROL_GAMES_UID` (and `HAFA_CONTROL_GAMES_GID`
when set), with no symlinks.

The page and the game server speak version 2 of that socket. `GET /state` and
every write answer `{ v: 2, room, chosen, options, games }`. For any other
version the page says "Update Hafa TV to use games." and nothing else, so update
the game server and the control server together.

| Request | Body |
|---|---|
| `GET /api/games` | |
| `POST /api/games/choose` | `{ game }` |
| `POST /api/games/set` | `{ game, key, value }` |
| `POST /api/games/start` | `{ game, room, stage }` |
| `POST /api/games/skip` | `{ room, stage }` |
| `POST /api/games/remove` | `{ room, playerId }` |
| `POST /api/games/end` | `{ room }` |
| `POST /api/games/play`, `/api/games/stop` | `{ game, room, stage }` |
| `POST /api/games/pause`, `/api/games/go-on` | `{ game, room }` |
| `GET /api/games/room` | |
| `GET /api/games/camera` | |
| `POST /api/games/camera/code`, `/api/games/camera/remove` | `{ of }`: its `rev`, or `null` |
| `POST /api/games/pass` | `{ room, guest }` |
| `GET /api/games/tv` | |
| `POST /api/games/tv/return` | `{}` |
| `POST /api/tv/game` | `{}` |
| `POST /api/games/tv/go` | `{ ticket }` |

They need the right **Start games**, except `room` and a pass for this phone
itself, which every member may have. The last four are for **Play** with no
room open: what's on, asking to go back to Hafa TV, asking to open Games, and
confirming either. They work like the addresses of the TV page, which need
**Use the TV**. An app's ticket is refused at `/api/games/tv/go`.

The page works the same at the second address, with one games client for both,
so a game started away shows at home at once. The games themselves have no
second address: phones join at `HAFA_CONTROL_GAMES` on the home Wi-Fi, and away
the page says so beside the link. The server doesn't start if that name is the
away name.

`room` is the room's own id, so a slow tap can't reach the next game. End and
Remove carry no stage because a game moves on by itself while someone reads the
question. A refused write changes nothing and answers 409 with one word.

**Play** takes the phone in hand into the room, in the same tab and without the
four letters. With no room it first opens games on the TV, and waits for it.
`POST /api/games/pass` gets a pass from the game server over the private socket:
a secret for one phone, one room and one use, that soon runs out. The page goes to the play
page with it behind the `#`, so it's never in a request's address or a log.
This server doesn't keep it, also not for a repeat with the same number, which
gets a new one. The game server keeps only a digest. If **Start games** is
switched off while such a phone asks, it gets no pass. The game server hears a made-up word for the phone (from its
device id), this server's own address for the way back, and whether it may run
games. `guest: true`, which needs **Start games**, is for the code on the page,
which brings a guest in the same way. `passes` in `GET /api/games` says that
the game server knows passes, and `seat` which player this phone is. A game
server from before them leaves `passes` false: then the page has its link to the
play page and the letters, as before.

**Family off island** plays along over the internet, for an evening that somebody
who can manage opens on **Play**. `GET /api/games/far` says how it stands. Whoever
has **Start games** hears only `{ phase, msLeft }`: that it's open, and until when.
Who knocks, who's in and everything that does something is for people who can
manage: `open` (`names`), `close`, `new-link`, `names` (`show`), `let-in` (`id`)
and `remove` (`id`), all under `/api/games/far/`. Each answers with how it stands
then, or 409 with one word, and works at the second address too. The link lets
a stranger knock, so it's never in that answer: `POST /api/games/far/link` gives
it, like a pass, and nothing keeps it. It's made with this server's own setting
`HAFA_CONTROL_MESSENGER`, and only the 32 signs behind the `#` come from the game
server. When that one names any other address, the answer is 503
`wrong-messenger`, there's nothing to share, and the log says
`controlWrongMessenger` once. A setting that's no such address, or one without the
games, refuses to start (`invalid-messenger`). The log says what was done and by whom,
never a guest's name. A house without that setting or without the program for it,
and an older game server, are `phase: 'off'`, and then the page shows nothing of it.

**The camera** is one phone or iPad under the TV, for the games people play with
their body ("The house camera" in `games/README.md`). Whoever has **Start games**
sees it, adds it, changes it and removes it, in the row above the games.
`GET /api/games/camera` says how it stands: `{ off, rev, name, doing, wanted, url }`,
where `rev` says which one it is, and `{ off: true }` in a house without the camera's page and with an older game server.
Then the page shows nothing of it. `POST /api/games/camera/code` gives the address
with a code that makes one device the camera. It's for devices at home, so away from
there the answer is 409 `home-only`, and nothing keeps it or writes it down.
`POST /api/games/camera/remove` takes the camera away at once, and the log says who
did. Both say which camera they mean (`of`: its `rev`, or `null`), and the answer is
409 `changed` when somebody else was quicker, and `not-saved` when it can't be kept. "Use this phone" opens the same address on this phone, with the way back.

The page offers every game the server lists, in two parts: with the camera and
with phones. Opening them needs the TV service to list `game` in `actions`.
What a game is played with, by how many and whether it's fun alone is the game
server's word: `GET /shelf` on its socket, asked once a minute. No state or command waits for it
or for a picture. An older one doesn't know that question, and then there's one part.

A game's picture is its own `games/modules/<game id>/icon.svg`, the same as on the
TV and the play page; the two older games' are in `games/look/icons/`. The server
reads them once at startup and serves them at `/game-icons/`. The two services can be from
different releases, so `/shelf` also has a mark of each picture. One that's new or different
there comes over the socket, is kept in memory, and is served at
`/api/games/picture/<game id>`. Only one with the mark on the shelf is used. Until it's here the
page has this server's own, and one that fails is asked for again a minute later. Either way it's
left out if it isn't a plain drawing, or has nothing in it.
A game without a picture shows its first letter.
