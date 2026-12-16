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
