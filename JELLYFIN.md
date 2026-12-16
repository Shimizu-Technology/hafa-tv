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
independently inspect a browser or prove playback. No live launcher calls this
module until the remaining hardware checks and approvals pass.
