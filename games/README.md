# Hafa TV games (party mode)

Run the party game server on a Mac with Node 22 or later and show the big screen in Google Chrome on the TV Mac.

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
6. Run the tests with `node --test lan-tls.test.mjs games/*.test.mjs` (uses ephemeral port 0 and temporary certificates).
