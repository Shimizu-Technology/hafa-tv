# Hafa TV control

Run the control server with Node 22.13 or later. It serves the pages in `public/` directly.

| Environment variable | Value |
| --- | --- |
| `HAFA_CONTROL_CONVERTER` | Absolute path to the `hafa-photo-convert` executable from this repository |
| `HAFA_CONTROL_STATE` | Absolute path to the service's private data directory |
| `HAFA_CONTROL_NAME` | DNS name for the control page |
| `HAFA_CONTROL_PORT` | HTTPS port used in invite links |
| `HAFA_CONTROL_INTERFACE` | Local interface for the HTTPS listener |
| `HAFA_CONTROL_TLS` | Directory containing `identity.pem`, the certificate chain followed by its matching private key |
| `HAFA_CONTROL_TLS_UID`, `HAFA_CONTROL_TLS_GID` | Numeric owner and group IDs for the shared TLS material |
| `HAFA_CONTROL_IMMICH` | Optional local Immich address (`http://127.0.0.1:PORT`) |
| `HAFA_CONTROL_IMMICH_FROM` | Start date for photo review (`YYYY-MM-DD` in `Pacific/Guam`, or ISO timestamp); required when `HAFA_CONTROL_IMMICH` is set |

Run `node control/cli.mjs serve` as the control service account. Use `serve --private` to open the local administration socket by itself. That mode uses the configured name and port when preparing a link for the next HTTPS session.

Run these commands as the control service account on the same host, with `HAFA_CONTROL_STATE` set to the server's directory.

1. `node control/cli.mjs first-owner` prints the first owner's invite link. Open it in the browser to approve and tap **Ask to join**.
2. Compare the code on that device, then run `node control/cli.mjs confirm CODE` on the host.
3. `node control/cli.mjs devices` lists approved devices and their IDs. If the only owner loses access, run `node control/cli.mjs replace-owner DEVICE_ID` and confirm the new device's code through the same flow.

Run the control tests with `node --test control/control.test.mjs control/control-page.test.mjs control/tv.test.mjs`. The server tests start HTTPS on an ephemeral loopback port and use a freshly generated certificate and a temporary database.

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

## Photos in games

An owner can choose photos for the games on the control page: **Use in games** on
one photo, or **Photos for games** to go through several in a row. Each gets a
person, place or event, a short name, and a year or "not sure".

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

The list is good for ten minutes, and the server renews it about every five. If
the server stops, or an older version runs that doesn't know the folder, the games
stop using family photos when the list runs out, also in the middle of a game. After
going back to an older version, or switching this off, stop the server and empty the
folder to do that at once. A running server fills it again.

If the folder can't be used, the log says `controlGamePhotosFailed`. The rest of
the control page keeps working and the server tries again every few seconds. If
the right list can't be written, for example because the disk is full, the list is
removed, so the games have no family photos instead of a hidden one. Only when it
can't be removed or emptied either do the page and the reply to a change say that a
game may still show a photo until the list runs out. If only the folder's mode or
group is wrong, nothing new is written, but files of hidden photos are still removed.

`games-photos.mjs` in the repository root has the reader for the game server.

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
currently on the TV, offers listed app buttons and **Back to Hafa TV** for
owners and members, and provides automatic-return pause and resume controls for
owners. If the socket is absent or the TV service does not answer, `/tv` notes
that the TV service isn't answering while home screen messages and slideshow
speed keep working.
