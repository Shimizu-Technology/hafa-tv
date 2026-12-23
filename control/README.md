# Hafa TV control

Run the control server with Node 22.13 or later. It serves the pages in `public/` directly.

| Environment variable | Value |
| --- | --- |
| `HAFA_CONTROL_STATE` | Absolute path to the service's private data directory |
| `HAFA_CONTROL_NAME` | DNS name for the control page |
| `HAFA_CONTROL_PORT` | HTTPS port used in invite links |
| `HAFA_CONTROL_INTERFACE` | Local interface for the HTTPS listener |
| `HAFA_CONTROL_TLS` | Directory containing `identity.pem`, the certificate chain followed by its matching private key |
| `HAFA_CONTROL_TLS_UID`, `HAFA_CONTROL_TLS_GID` | Numeric owner and group IDs for the shared TLS material |

Run `node control/cli.mjs serve` as the control service account. Use `serve --private` to open the local administration socket by itself. That mode uses the configured name and port when preparing a link for the next HTTPS session.

Run these commands as the control service account on the same host, with `HAFA_CONTROL_STATE` set to the server's directory.

1. `node control/cli.mjs first-owner` prints the first owner's invite link. Open it in the browser to approve and tap **Ask to join**.
2. Compare the code on that device, then run `node control/cli.mjs confirm CODE` on the host.
3. `node control/cli.mjs devices` lists approved devices and their IDs. If the only owner loses access, run `node control/cli.mjs replace-owner DEVICE_ID` and confirm the new device's code through the same flow.

Run the control tests with `node --test control/control.test.mjs`. They start HTTPS on an ephemeral loopback port and use a freshly generated certificate and a temporary database.
