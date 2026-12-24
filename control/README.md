# Hafa TV control

Run the control server with Node 22.13 or later. It serves the pages in `public/` directly.

| Environment variable | Value |
| --- | --- |
| `HAFA_CONTROL_CONVERTER` | Absolute path to the `hafa-photo-convert` executable from this repository |
| `HAFA_CONTROL_STATE` | Absolute path to the service's private data directory |
| `HAFA_CONTROL_NAME` | DNS name for the control page |
| `HAFA_CONTROL_AWAY_NAME` | Optional second DNS name, for the page's Tailscale address |
| `HAFA_CONTROL_PORT` | HTTPS port used in invite links |
| `HAFA_CONTROL_INTERFACE` | Local interface for the HTTPS listener |
| `HAFA_CONTROL_TLS` | Directory containing `identity.pem`, the certificate chain followed by its matching private key |
| `HAFA_CONTROL_TLS_UID`, `HAFA_CONTROL_TLS_GID` | Numeric owner and group IDs for the shared TLS material |
| `HAFA_CONTROL_IMMICH` | Optional local Immich address (`http://127.0.0.1:PORT`) |
| `HAFA_CONTROL_IMMICH_FROM` | Start date for photo review (`YYYY-MM-DD` in `Pacific/Guam`, or ISO timestamp); required when `HAFA_CONTROL_IMMICH` is set |
| `HAFA_CONTROL_GAMES` | Optional games host name for the guest link (`https://<host>:8756/`); set together with `HAFA_CONTROL_GAMES_DIR` and `HAFA_CONTROL_GAMES_UID` |
| `HAFA_CONTROL_GAMES_DIR` | Absolute path to the games control socket directory containing `control.sock` |
| `HAFA_CONTROL_GAMES_UID`, `HAFA_CONTROL_GAMES_GID` | Numeric owner ID (and optional group ID) for the games control socket directory and socket |

Run `node control/cli.mjs serve` as the control service account. Use `serve --private` to open the local administration socket by itself. That mode uses the configured name and port when preparing a link for the next HTTPS session.

Run these commands as the control service account on the same host, with `HAFA_CONTROL_STATE` set to the server's directory.

1. `node control/cli.mjs first-owner` prints the first owner's invite link. Open it in the browser to approve and tap **Ask to join**.
2. Compare the code on that device, then run `node control/cli.mjs confirm CODE` on the host.
3. `node control/cli.mjs devices` lists approved devices and their IDs. If the only owner loses access, run `node control/cli.mjs replace-owner DEVICE_ID` and confirm the new device's code through the same flow.

Run the control tests with `node --test control/control.test.mjs control/control-page.test.mjs control/tv.test.mjs control/games.test.mjs`. The server tests start HTTPS on an ephemeral loopback port and use a freshly generated certificate and a temporary database.

## Who may do what

An owner may do everything, and only an owner invites, changes and removes people. A member may see photos and
send new ones to be checked. An owner turns on the rest for each member under **Devices**, and it takes effect
at the member's next request. An open page follows within three seconds.

| Switch | Name in the code | What it allows |
| --- | --- | --- |
| Edit photos and albums | `photos` | Hide, bring back and delete photos, see hidden ones, approve or skip new ones (Immich included), albums, what plays |
| Add photos without a check | `uploads` | Photos this member sends go straight to the TV |
| Control the TV | `tv` | Open apps, go back to Hafa TV, pause, speed, theme, message |
| Start games | `games` | The Games page: start games on the TV, skip turns, remove players and end the game |

A new invite starts with all four on. Members from before these switches keep what they could do: everything
under Control the TV except pause, speed and theme. That right is called `tv-apps` in the code and shows as **Partly**.
Before you go back to a version without the switches, cancel the open invites: see
[Go back](deploy/README.md#go-back).

[`public/rights.js`](public/rights.js) is the one definition, for the server and the page. Every route in
`http.mjs` names what it `needs`: a switch, `member`, `owner`, `joining` (devices without access that ask for
it) or `anyone`. Page files are `public` instead. The server doesn't start if a route has neither. To add an
address, name what it needs there and add it to the test that asks for every address as every kind of person.
The server looks the rights up again for every request, and every answer to a signed-in device carries them in
the `Hafa-Access` header.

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

## The second address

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

The server uses the configured converter for uploads and import. Set
`HAFA_CONTROL_CONVERTER` before starting the daemon. With no converter, the
server still serves the existing photo library and reports that new photos
cannot be prepared.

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
group `HAFA_CONTROL_SHARED_GID`) in that directory, `/tv` displays what is
currently on the TV, offers listed app buttons and **Back to Hafa TV**, and
provides automatic-return pause and resume controls. Which of these a member gets
depends on [their switches](#who-may-do-what). If the socket is absent or the TV service does not answer, `/tv` notes
that the TV service isn't answering while home screen messages and slideshow
speed keep working.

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
| `GET /api/games/tv` | |
| `POST /api/games/tv/return` | `{}` |
| `POST /api/tv/game` | `{}` |
| `POST /api/games/tv/go` | `{ ticket }` |

They all need the switch **Start games**. The last four are for **Start on the
TV**: what's on, asking to go back to Hafa TV, asking to open Games, and
confirming either. They work like the addresses of the TV page, which need
**Control the TV**. An app's ticket is refused at `/api/games/tv/go`.

The page works the same at the second address, with one games client for both,
so a game started away shows at home at once. The games themselves have no
second address: phones join at `HAFA_CONTROL_GAMES` on the home Wi-Fi, and away
the page says so beside the link. The server doesn't start if that name is the
away name.

`room` is the room's own id, so a slow tap can't reach the next game. End and
Remove carry no stage because a game moves on by itself while someone reads the
question. A refused write changes nothing and answers 409 with one word.

The page offers every game the server lists, in three groups. **Start on the
TV** needs the TV service to list `game` in `actions`. The pictures are in
`games/look/icons/<game id>.svg`, the only copy in the repo. The server reads
them once at startup, serves them at `/game-icons/`, and leaves out anything
that isn't a plain drawing. A game without a picture shows its first letter.
