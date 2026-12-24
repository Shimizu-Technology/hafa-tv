# Hafa TV games

Run the Hafa TV game server on Node 22 or later in either **party mode** (Mac browser on `127.0.0.1:8757`) or **TV mode** (signed HTTPS screen on `:8757` paired with the TV service over a private Unix socket).

## Party mode

1. Place your TLS certificate chain and key in `<tls-dir>/identity.pem` (`chmod 0750 <tls-dir>`, `chmod 0640 <tls-dir>/identity.pem`).
2. Set `HAFA_GAMES_SCREEN=party`, `HAFA_GAMES_NAME=<host>` (43 chars max), `HAFA_GAMES_INTERFACE=<iface>` (for example `en0`), `HAFA_GAMES_TLS=<tls-dir>`, `HAFA_GAMES_TLS_UID=$(id -u)`, and `HAFA_GAMES_TLS_GID=$(id -g)`.
3. To test the server directly, run `node games/server.mjs` (prints `gamesReady` on stderr; stops cleanly on `SIGINT` or `SIGTERM`).
4. For party mode across two Macs:
   - On the server Mac, start the server so it restarts automatically and stays up after you close the terminal:
     `nohup games/party/serve.sh >/tmp/hafa-games.log 2>&1 &`
     (Press Ctrl-C when running in the foreground, or send `SIGTERM` to stop both the script and the server.)
   - On the TV Mac, open the tunnel, keep the screen awake, and launch full-screen Chrome:
     `games/party/show.sh <ssh-server>`
     (Press Ctrl-C to close the Chrome window, tunnel, and `caffeinate` it started. Set `HAFA_GAMES_PORT` to use a port other than `8757`.)
5. Players on the home Wi-Fi scan the QR code or visit `https://<host>:8756/` and enter the 4-letter code.

## TV mode

1. Set `HAFA_GAMES_SCREEN=tv`, `HAFA_GAMES_SOCKET=<absolute-path-to-games.sock>`, and the same `HAFA_GAMES_NAME`, `HAFA_GAMES_INTERFACE`, `HAFA_GAMES_TLS`, `HAFA_GAMES_TLS_UID`, and `HAFA_GAMES_TLS_GID` variables.
2. Both the TLS folder (`0750`) / `identity.pem` (`0640`) and the game socket folder (`0750`) / `games.sock` (`0660`) are checked against `HAFA_GAMES_TLS_UID` and `HAFA_GAMES_TLS_GID` (same owner and group).
3. Optional control socket: set `HAFA_GAMES_CONTROL=<absolute-path-to-folder>` (TV mode only; refused in party mode). The folder must be owned by this service account, mode `0750`, have no ACL entries, and not be a symlink. The server removes only its own stale `control.sock` and creates the socket with mode `0660` before accepting connections.
4. Both ports (`8756` for guests, `8757` for the TV screen) bind the named interface's LAN IPv4 address. Port `8757` answers only while a daemon attempt is open and only to the TV address named in `open`; the room is created at `matched`.
5. The game server reconnects to `HAFA_GAMES_SOCKET` every 2 s if the TV service is starting or restarting.
6. Game settings (`game`, `pack`, `matchLength`, `drawLength`, `time`) live in server memory across rooms and reset to defaults on restart.

## Tests

Run the suite with `node --test choice.test.mjs lan-tls.test.mjs games/*.test.mjs` (uses ephemeral port 0 and temporary certificates/sockets).
