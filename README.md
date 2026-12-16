# Hafa TV · Jellyfin navigation trial

This temporary Mac host lets the Vizio load the existing household Jellyfin Web client in TV layout. It serves only static web assets. The TV still contacts Jellyfin for user actions and media. Nothing changes on the media server, Samsung or TV firmware.

## What was verified

On December 16, 2026 the temporary prototype loaded the Jellyfin 10.11.6 sign-in screen on a V655-G9. The physical remote moved focus to Quick Connect. The saved version adds validation, limits and shutdown handling. The host smoke test fetched the index, configuration and all 29 initial JavaScript bundles. Physical sign-in, playback, sign-out and reliable return remain separate acceptance checks.

## Run locally

Use Node 22. Run `node --test jellyfin.test.mjs`. Supply private IPv4 addresses at runtime in LOCAL (Mac Wi-Fi), TV (selected Vizio) and JF (existing Jellyfin server). Do not save household values in this repository.

Run `node jellyfin.mjs` in the foreground. The page is at `/web/index.html` on port 8753 of the selected interface. Use a separate authorized TV launch session. The host itself has no pairing or command interface. It stops after 15 minutes or on Ctrl-C. Stopping can interrupt viewing and does not sign anyone out.

## Limits

Use only on a trusted household LAN. Local HTTP is unencrypted. Address filtering limits routine access and does not authenticate the caller. Do not publish this listener or add remote control routes. Use a regular viewing profile with Quick Connect, keep codes private and sign out from Jellyfin before ending the trial. The TV may retain its session. Playback may affect watch history.

The test uses the household installation’s own [Jellyfin Web](https://github.com/jellyfin/jellyfin-web/tree/v10.11.6) files at runtime. It sets the layout preference in this separate browser origin before initialization and supplies the existing server in the web configuration. No Jellyfin bundle or credentials are included here. Recheck compatibility when upgrading.
