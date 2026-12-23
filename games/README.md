# Hafa TV games (party mode)

Run the party game server on a Mac with Node 22 or later and open the big screen in a browser on the same Mac.

1. Place your TLS certificate chain and key in `<tls-dir>/identity.pem` (`chmod 0750 <tls-dir>`, `chmod 0640 <tls-dir>/identity.pem`).
2. Set `HAFA_GAMES_SCREEN=party`, `HAFA_GAMES_NAME=<host>` (43 chars max), `HAFA_GAMES_INTERFACE=<iface>` (for example `en0`), `HAFA_GAMES_TLS=<tls-dir>`, `HAFA_GAMES_TLS_UID=$(id -u)`, and `HAFA_GAMES_TLS_GID=$(id -g)`.
3. Start the server: `node games/server.mjs` (prints `gamesReady` on stderr; stops cleanly on `SIGINT` or `SIGTERM`).
4. Open `http://127.0.0.1:8757/` in a full-screen browser on the Mac for the TV screen.
5. Players on the home Wi-Fi scan the QR code or visit `https://<host>:8756/` and enter the 4-letter code.
6. Run the tests with `node --test lan-tls.test.mjs games/*.test.mjs` (uses ephemeral port 0 and temporary certificates).
