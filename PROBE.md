# Real TV Probe Runbook (`probe/tv-session`, do not merge)

One-time test tool for GitHub issue #55. Runs in the foreground against the TV with automatic return paused except where a step explicitly ends the pause to test Return. Never merge this branch into `main`.

All paths, hostnames, and ports below are placeholders.

---

## Part 1 · Lead Runbook

### 1. Before the person arrives (not timed)

1. **Rehearse every step against the fake TV** (safe while the live service is running — never touches live state, ports 8753–8756, or the TV):
   ```sh
   swift build --package-path MacPairing --product hafa-tv-home
   MacPairing/.build/debug/hafa-tv-home probe --rehearse --out /path/to/rehearsal-out
   ```
   Walk through every prompt (`1..5` screen pairing, `y`/`n`, `r` repeat, `s` skip, `q` stop) so there are no surprises.

2. **Check `"Takeover ms"` in the existing service log** before changing anything. Note the typical `recheck` duration. If `recheck` is often over 2 seconds, record that before finalizing phone-action timeouts.

3. **Prepare the laptop, phone, and private copy:**
   - Create a private `0700` folder for the session results:
     ```sh
     mkdir -m 700 /path/to/probe-records
     ```
   - Have one phone connected to the home Wi-Fi ready to open the one-time HTTPS link during Step G1.
   - Build the release binary from the `probe/tv-session` checkout:
     ```sh
     swift build --package-path MacPairing -c release --product hafa-tv-home
     ```
   - Stage a **private copy** of the installed service folder (never modify the live installed binary or assets):
     ```sh
     umask 077
     mkdir -m 700 /path/to/probe-copy /path/to/probe-copy/assets
     cp -p /path/to/installed/config.json /path/to/probe-copy/config.json
     cp -p /path/to/installed/assets/* /path/to/probe-copy/assets/
     install -m 700 MacPairing/.build/release/hafa-tv-home /path/to/probe-copy/hafa-tv-home
     for file in favorites-operator.mjs proof.mjs grid.cjs probe-server.mjs; do
       install -m 600 "$file" /path/to/probe-copy/assets/
     done
     ```
   - Edit `/path/to/probe-copy/config.json` (keep mode `0600`) to add an unused port outside `8753–8756` for the throwaway test page server:
     ```json
     "probePort": 8758
     ```

### 2. Stop the normal service and start the probe

1. Make sure the TV is **on** and on **SmartCast** (showing Hafa TV or Vizio Home), with Jellyfin already signed in.
2. Unload the installed `launchd` job:
   ```sh
   sudo launchctl bootout system/com.shimizu.hafa-tv-home
   ```
3. Confirm it is unloaded (must print that the service could not be found and exit non-zero):
   ```sh
   launchctl print system/com.shimizu.hafa-tv-home
   ```
4. Start the probe from the private copy:
   ```sh
   /path/to/probe-copy/hafa-tv-home --config /path/to/probe-copy/config.json probe --out /path/to/probe-records
   ```
   - The tool refuses to start if the normal service is still loaded, the TV is off or on another input, or another action is unfinished in the recovery journal.
   - Before Step 1 starts, the tool takes one initial reading to confirm the TV is on SmartCast.
   - The probe child runs with an isolated temporary `HOME` directory so a crash, Ctrl-C, or dropped TV connection cannot leave a recovery journal entry in the live service's state folder.

### 3. Running the timed session (25 minutes)

- **Step order:** `1`, `2`, `3`, `4`, `5` (`Disney+`, `Hulu`, `Peacock`, `Netflix`), `6`, `G1`, `G2`, `8`, `8b`, `9`, then optional `7` if time remains. `Spotify` is never launched. (Core steps take 21 minutes; 4 minutes spare for one repeat or Step 7.)
- **One limit:** `10 s` from send to exact recorded readback. One repeat (`r`) is allowed on a failure; a second failure keeps that app off phones.
- **Pair every reading with what the person sees:** `1=Hafa TV`, `2=Vizio Home`, `3=the app`, `4=Jellyfin`, `5=something else`.
- **Known-good starts:** if a step fails, have the person press **Home** on the TV remote so the next step starts from Hafa TV (if Step 3 fails, open YouTube with the remote before Step 4; if no app in Step 5 opened, open YouTube with the remote before Step 6).
- **Clock & stop rules:**
  - The tool warns at **22 minutes** and starts no new steps. Any step that did not run counts as **not proven**, never as a pass.
  - **Stop at once** (`q` or `Ctrl-C`) if the TV refuses pairing, if Home fails to bring back Hafa TV in two tries (the tool also enforces this automatically), or if the person has had enough.
- The private `0600` JSON file in `/path/to/probe-records/` is updated atomically after every step.

### 4. Put the normal service back and verify (not timed)

1. Confirm the probe exited cleanly and nothing is listening on `probePort` (e.g. `8758`):
   ```sh
   lsof -nP -iTCP:8758 -sTCP:LISTEN
   ```
2. Reload the installed `launchd` job:
   ```sh
   sudo launchctl bootstrap system /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist
   ```
3. Verify the live service is back:
   ```sh
   launchctl print system/com.shimizu.hafa-tv-home
   /path/to/installed/hafa-tv-home status
   ```
   Confirm the status line shows `paired=yes reachable=yes takeover=watching host=listening` (no `journalBlocked` or `re-pair needed`).
4. Press **Home** on the TV remote and confirm **Hafa TV returns by itself** within a few seconds.
5. Remove the temporary staging folder when done:
   ```sh
   rm -rf /path/to/probe-copy
   ```
6. Keep `/path/to/probe-records/probe-*.json` private (`0600`). Copy **only** the public-safe summary block (pass/fail and seconds per app) into GitHub issue #55.

---

## Part 2 · One-Page Sheet for the Person at the TV

**Time:** about 20–25 minutes. You can pause or stop at any time.  
**What you need:** the TV remote and one phone on the home Wi-Fi.  
**What you tell the operator after each step:**
1. Which screen you see: **Hafa TV**, **Vizio Home**, **the app**, **Jellyfin**, or **something else**.
2. **Yes** or **No** for whether the step worked.

Nothing powers the TV on or changes inputs for you. If a step doesn't work, press **Home** on the remote to reset back to Hafa TV before the next step.

| Step | Time | What you do | What you should see |
|---|---:|---|---|
| **1** | 1 min | Make sure Hafa TV is on screen, then watch for 20 seconds without pressing anything. | Hafa TV stays on screen with no flicker or disconnect. |
| **2** | 2 min | Press **OK** on **Jellyfin**. Tell the operator as it loads, when the menu appears, and while a short video plays for 30 seconds. | Jellyfin opens, shows its menu, and plays video. |
| **3** | 1 min | Keep Jellyfin playing and wait without pressing the remote. | **YouTube** opens over Jellyfin within 10 seconds. *(If it doesn't, open YouTube with the remote before Step 4.)* |
| **4** | 2.5 min | Play any YouTube video for 60 seconds, then wait while the tool tests Return. | Video plays, then **Vizio Home** opens and **Hafa TV** comes back on its own. |
| **5** | 4 min | Watch **Disney+**, **Hulu**, **Peacock**, and **Netflix** open one at a time. Say yes/no for each. *(If one fails, press **Home**.)* | Each app opens within 10 seconds. |
| **6** | 1.5 min | Leave the last app that opened on screen *(if none opened in Step 5, open **YouTube** with the remote first)* and wait for Return. Once Hafa TV is back, press **Right arrow**. | Vizio Home opens, Hafa TV comes back on its own, and the highlight moves right. |
| **G1** | 3.5 min | Watch Hafa TV open the test page. Check whether `å ñ ǻ '` look right. Press **Left, Right, Up, Down, OK, Back**. Open the phone link and scribble twice (Phase 1, then Phase 2). Press **Home** when asked. | Letters `å ñ ǻ '` and the sun picture look clear; keys show on screen; phone scribbles draw live on the TV; Home brings Hafa TV back. |
| **G2** | 1 min | Press **Home** so Vizio Home is showing, watch the test page open again, then press **Home**. | Test page opens from Vizio Home, and Home brings Hafa TV back. |
| **8** | 2 min | Open **Jellyfin** with **OK**, play something, then wait for Return. | Vizio Home opens and Hafa TV comes back on its own. |
| **8b** | 1 min | From Hafa TV, press **OK** on **Jellyfin** and tell the operator right away; watch **YouTube** for 15 seconds. | YouTube opens and stays on screen for the full 15 seconds without Jellyfin coming back over it. |
| **9** | 1.5 min | Turn the TV **off** with the remote, wait 10 seconds, then turn it **on** and don't press anything else. | Either YouTube opens right away, or the TV stays on Vizio Home. |
| **7** *(optional)* | 1.5 min | *Only if time is left:* watch Jellyfin open once from Hafa TV, then switch to YouTube with the remote and watch Jellyfin open again; press **OK** on something. | Jellyfin opens and responds to OK both times. |
