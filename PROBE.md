# Real TV Probe Runbook (`probe/tv-session`, do not merge)

One-time test tool for GitHub issue #55. Never merge this branch into `main`.

This guide is written for two people who have never run it before:
- **Mac person**: sits at the Mac with two labelled terminal windows (below).
- **TV person**: sits in front of the TV with the TV remote and one phone on the home Wi-Fi.

### Two Terminal Windows on the Mac

The probe runs under the `agent` account, which is **not** an administrator — every `sudo` command will fail if run as `agent`, including the Emergency Restore below. Keep **two clearly labelled terminal windows** open side by side before touching the service:

- **`[Admin window]`** — logged in as an administrator account on the Mac. Used **only** for `sudo launchctl ...` commands (testing `sudo`, unloading the service, reloading it, and Emergency Restore).
- **`[agent window]`** — logged in as `agent`. Used for **everything else** (rehearsal, build, staging, `validate`, running `probe`, `lsof`, `hafa-tv-home status`, and cleanup).

All paths, hostnames, and ports below are placeholders.

> **PRIVATE TERMINAL OUTPUT:** Once the probe starts, the terminal prints your hostname and a one-time phone link. Do **not** screenshot, copy, or share terminal output. Only copy the small **Public-safe summary for issue #55** at the very end.

---

## Emergency: How to Put the Normal TV Service Back at Any Point

You can stop the probe at any time (type `q`, press `Ctrl-C`, or close the terminal). Follow these exact lines in the labelled window on the Mac to restore the normal TV service:

1. **`[agent window]`** If the probe is still running, press `Ctrl-C` and wait for the shell prompt to return.
2. **`[agent window]`** Check that nothing is listening on ports `8753`, `8754`, or your chosen `probePort` (for example `8758`):
   ```sh
   lsof -nP -iTCP:8753,8754,8758 -sTCP:LISTEN
   ```
   - **You should see:** empty output.
   - **If a `node` line appears:** wait 2 seconds and run the check again; if it is still there, stop that exact PID with `kill <PID>`.
3. **`[Admin window]`** Load the normal TV service again:
   ```sh
   sudo launchctl bootstrap system /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist
   ```
   - **If `launchctl bootstrap` says `Bootstrap failed` (for example `Bootstrap failed: 5: Input/output error`):** check in the **`[agent window]`** whether the service is already loaded:
     ```sh
     launchctl print system/com.shimizu.hafa-tv-home | head -n 20
     ```
     If it is already loaded, continue to step 4 to confirm it is healthy. If it is not loaded, verify you are in the **`[Admin window]`** and re-check `lsof -nP -iTCP:8753,8754,8758 -sTCP:LISTEN` before retrying `bootstrap`.
4. **`[agent window]`** Wait 5 seconds, then check service status:
   ```sh
   /path/to/installed/hafa-tv-home status
   ```
   - **You should see:** `paired=yes reachable=yes power=on ... takeover=watching host=listening`.
5. Ask the TV person to press **Home** on the TV remote.
   - **TV person should see:** Vizio Home briefly, then Hafa TV opens by itself within a few seconds.
   - **If Hafa TV does not open:** wait 15 seconds, run `/path/to/installed/hafa-tv-home status` in the **`[agent window]`**, and check whether `takeover=` says `paused` (if so, run `/path/to/installed/hafa-tv-home resume` in the **`[agent window]`**).

---

## Part 1 · Before the TV Person Arrives (Mac Person Only, Not Timed)

### 1. Rehearse once against the fake TV (`[agent window]`)

1. **`[agent window]`** From this repo checkout on branch `probe/tv-session`, build the debug binary:
   ```sh
   swift build --package-path MacPairing --product hafa-tv-home
   ```
2. **`[agent window]`** Run the rehearsal (safe while the live TV service is running; uses a fake TV and temporary folder):
   ```sh
   MacPairing/.build/debug/hafa-tv-home probe --rehearse --out /path/to/rehearsal-out
   ```
3. Walk through every step once so you know all prompts (`Enter` = continue, `1..5` = what the TV person sees, `y`/`n` = did it work, `r` = repeat once, `s` = skip, `q` = stop).

### 2. Check `"Takeover ms"` in the existing service log (`[agent window]`)

1. **`[agent window]`** Open the normal service log in `/path/to/state/logs/`.
2. Find recent lines containing `Takeover ms`.
3. Write down the typical `recheck=` value in milliseconds. If `recheck=` is often over `2000` ms, note that for later timeout tuning.

### 3. Build and stage a clean private copy from this one commit (`[agent window]`)

Do **not** copy assets from `/path/to/installed/assets/` (that can mix two different commits). Copy only `config.json` from the installed folder, and install the full asset list from this checkout — run all commands below in the **`[agent window]`**:

1. **`[agent window]`** Create a private output folder for the session recording:
   ```sh
   mkdir -m 700 /path/to/probe-records
   ```
2. **`[agent window]`** Build the release binary from this `probe/tv-session` checkout:
   ```sh
   swift build --package-path MacPairing -c release --product hafa-tv-home
   ```
3. **`[agent window]`** Stage the private copy with the full asset list from this single commit:
   ```sh
   umask 077
   rm -rf /path/to/probe-copy
   mkdir -m 700 /path/to/probe-copy /path/to/probe-copy/assets
   cp -p /path/to/installed/config.json /path/to/probe-copy/config.json
   install -m 700 MacPairing/.build/release/hafa-tv-home /path/to/probe-copy/hafa-tv-home
   for file in favorites-operator.mjs home-tls.mjs duplex-pipe.mjs jellyfin-operator.mjs \
       jellyfin-session.mjs jellyfin.mjs trial-ui.mjs journal.mjs native-bridge.mjs \
       operator.mjs photos.mjs published.mjs published-manifest.mjs proof.mjs \
       supervised-favorites.mjs native-trial.mjs integrated-trial.mjs integrated-host.mjs \
       rehearsal.mjs supervisor.mjs recovery.mjs destination.mjs choice.mjs home.html \
       home.cjs proof.cjs grid.cjs probe-server.mjs probe-qr.mjs; do
     install -m 600 "$file" /path/to/probe-copy/assets/
   done
   ```
4. **`[agent window]`** Add an unused port outside `8753–8756` to `/path/to/probe-copy/config.json` (keep mode `0600`):
   ```json
   "probePort": 8758
   ```
5. **`[agent window]`** Verify the staged copy before unloading the live service (`validate` also checks that `probePort` is present and not `8753–8756`):
   ```sh
   /path/to/probe-copy/hafa-tv-home --config /path/to/probe-copy/config.json validate
   /opt/homebrew/bin/node -e "import('/path/to/probe-copy/assets/probe-server.mjs'); import('/path/to/probe-copy/assets/probe-qr.mjs')"
   ```
   - **You should see:** `Configuration valid.` and zero errors from `node`.
   - **If either command fails:** stop and fix the staged copy before touching the live service.

### 4. Test the Admin window, stop the normal service, and start the probe

1. Ask the TV person to confirm the TV is **on**, on **SmartCast**, and signed into **Jellyfin**.
2. **`[Admin window]`** **Test the Admin window BEFORE stopping the service** so you know `sudo` and Emergency Restore work:
   ```sh
   sudo -v && sudo launchctl print system/com.shimizu.hafa-tv-home | head -n 5
   ```
   - **You should see:** `sudo` succeeds and prints the loaded `com.shimizu.hafa-tv-home` service header.
   - **If `sudo` fails:** you are in the wrong window (likely `agent`). Switch to an administrator account before continuing.
3. **`[Admin window]`** Unload the normal TV service:
   ```sh
   sudo launchctl bootout system/com.shimizu.hafa-tv-home
   ```
4. **`[agent window]`** Confirm the normal service is unloaded:
   ```sh
   launchctl print system/com.shimizu.hafa-tv-home
   ```
   - **You should see:** a "Could not find service" error (non-zero exit).
   - **If it prints service details:** run step 3 again in the **`[Admin window]`**; the probe will refuse to start while the service is loaded.
5. **`[agent window]`** Start the probe from the private copy:
   ```sh
   /path/to/probe-copy/hafa-tv-home --config /path/to/probe-copy/config.json probe --out /path/to/probe-records
   ```
   - **Mac person should see:** the private-output warning, the initial TV reading, a **QR code with the one-time phone link under it**, and then the prompt for Step 1.
   - **If the probe refuses to start:** read the `REFUSED:` line (service still loaded, TV off/wrong input, missing/forbidden `probePort`, or unfinished action in `Turn.json`/recovery journal) and fix that first.
   - **How to clear an unfinished `Turn.json` (do not delete or hand-edit it):**
     1. **`[Admin window]`** Load the normal TV service:
        ```sh
        sudo launchctl bootstrap system /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist
        ```
     2. **`[agent window]`** Wait about 15 seconds until the service settles, then confirm `/path/to/installed/hafa-tv-home status` shows `takeover=watching host=listening` (with no pending action).
     3. **`[Admin window]`** Unload the normal TV service again:
        ```sh
        sudo launchctl bootout system/com.shimizu.hafa-tv-home
        ```
     4. **`[agent window]`** Confirm `launchctl print system/com.shimizu.hafa-tv-home` returns "Could not find service", then start the probe again.
6. **Before pressing Enter on Step 1** (the 30-minute clock does **not** start until you press `Enter` on Step 1):
   - Have the TV person scan the QR code on the Mac screen with the phone's camera (phone must be on home Wi-Fi) and open the link in Safari/browser.
   - **Phone will say** "cannot connect" right now — that is expected! The throwaway test server only turns on during Step G1. Keep that browser tab open so you just tap Refresh during Step G1.

---

## Part 2 · The 30-Minute Session (Two-Person Playbook)

### Ground rules

- **Clock:** The 30-minute clock starts when you press `Enter` on Step 1 (elapsed time is saved in the recording so `--resume` carries on from where you stopped). The 11 core steps total **~24.5 min** (**~26.5 min** including optional Step 7), fitting comfortably inside the 30:00 limit. At **30:00**, the tool stops starting new steps, marks anything unrun as `not proven`, and prints a resume command with `--more-time` if you want **15 more minutes** to finish remaining steps.
- **If running behind, leave out steps in this order (first to drop -> last to drop):**
  1. **Step 7** (already last and optional — only decides whether phones may launch Jellyfin directly).
  2. **Step G2** (fallback game launch from Vizio Home).
  3. **Step 9** (power-on edge case; defaults safely to "The TV just turned on…").
  4. **Step 8b** (Jellyfin-to-YouTube race check).
- **Screen list (asked after every step):**
  `1` = Hafa TV · `2` = Vizio Home · `3` = the app · `4` = Jellyfin · `5` = something else.
- **One repeat max:** If a step fails or starts from the wrong screen, you may type `r` **once** for that step.
- **Automatic return is paused** except when the tool explicitly runs Return or restores Hafa TV before a step that needs it.
- **If you stop early or the TV connection drops:** The tool retries reads twice (3 strikes) before stopping, leaves any already-completed steps intact, saves the `0600` recording, and prints the exact ready-to-paste resume command for the **`[agent window]`**:
  ```sh
  /path/to/probe-copy/hafa-tv-home --config /path/to/probe-copy/config.json probe --resume '/path/to/probe-records/probe-YYYYMMDD-HHMMSS-xxxx.json' --from <STEP>
  ```
  (If stopped at the 30:00 clock limit, the printed command includes `--more-time` to allow 15 more minutes.)
  - **Important after any `--resume`:** Each run generates a fresh one-time phone link and QR code. If Step G1 has not run yet, **the phone must scan the new QR code** (the old tab from before the stop will no longer work).
- **Stop immediately** (`q` or `Ctrl-C`) if the TV refuses pairing, if the TV person wants to stop, or if Home stops bringing back Hafa TV (after 2 slow/failed returns over 10 s in a row, the tool pauses and asks whether to continue or stop with `q`). Then run the **Emergency Restore** steps at the top of this page.

---

### Step 1 · Hafa TV steady reading (~1.5 min)

- **Mac person:**
  1. Press `Enter` at `Ready?`.
  2. If the terminal says Hafa TV is not live yet, tell the TV person to press **Home** on the remote.
  3. Wait while automatic return opens Hafa TV and the tool observes for 20 seconds.
  4. Ask the TV person which screen they see (`1..5`) and enter it.
  5. Enter `y` or `n` for whether Hafa TV stayed cleanly on screen for the full 20 seconds.
- **TV person:**
  1. If asked, press **Home** on the TV remote once and wait.
  2. Watch Hafa TV for 20 seconds without pressing any remote buttons.
  3. Tell the Mac person what screen is showing and whether it stayed steady.
- **What each should see:**
  - **TV:** Vizio Home briefly (if Home was pressed), then Hafa TV stays on screen cleanly for 20 s.
  - **Mac:** `Hafa TV signed session live`, then `live & exact steady: yes`.
- **If it doesn't happen:**
  - If the TV stays on Vizio Home and Hafa TV never opens, try `r` once. If Home fails twice, stop and restore the normal service.

---

### Step 2 · Open Jellyfin with OK (~2.5 min)

- **Mac person:**
  1. Press `Enter` at `Ready?` (tool checks Hafa TV is live first and runs Return if needed).
  2. Tell the TV person to highlight **Jellyfin** on Hafa TV and press **OK**.
  3. Press `Enter` while Jellyfin is loading, then enter what the TV person sees (`1..5`).
  4. Wait until Jellyfin's menu appears, press `Enter`, then enter what the TV person sees (`1..5`).
  5. Tell the TV person to start playing any video in Jellyfin, then press `Enter`.
  6. Wait 30 seconds while the tool observes playback.
  7. Enter what the TV person saw (`1..5`, usually `4`), then enter `y` or `n`.
- **TV person:**
  1. On Hafa TV, move to **Jellyfin** and press **OK**.
  2. Say out loud when it starts loading, when the menu appears, and when a video starts playing.
  3. Let the video play for 30 seconds without touching the remote.
- **What each should see:**
  - **TV:** Jellyfin loads, shows its menu, and plays video for 30 s.
  - **Mac:** Three recorded phases (`loading`, `menu`, `playing`).
- **If it doesn't happen:**
  - If Jellyfin does not open or asks to sign in, answer `n` and let the TV person sign in or press **Home** before Step 3.

---

### Step 3 · Launch YouTube while Jellyfin plays (~1.5 min)

- **Mac person:**
  1. Confirm Jellyfin is still playing from Step 2, then press `Enter` at `Ready?`. *(If you resumed at `--from 3`, the tool brings Hafa TV live first and prompts the TV person to press OK on Jellyfin and start playing.)*
  2. Just before sending YouTube, the tool asks what the TV person sees right now — enter `4` (Jellyfin). Any other answer refuses to send so a dead Hafa TV page can never count as a pass.
  3. Wait up to 10 seconds (tool sends YouTube once).
  4. Enter what the TV person sees (`1..5`, `3` if YouTube opened), then enter `y` or `n`.
- **TV person:**
  1. Keep Jellyfin playing and do **not** press any remote buttons.
  2. Tell the Mac person whether **YouTube** opened within 10 seconds.
- **What each should see:**
  - **TV:** YouTube opens over Jellyfin within 10 seconds.
  - **Mac:** `Observed exact match at <ms> ms`.
- **If it doesn't happen:**
  - If the Mac prints `Refused: wrong starting screen`, make sure Jellyfin is playing and type `r` once.
  - If YouTube does not open within 10 s, answer `n` (or try `r` once). Before Step 4, ask the TV person to open **YouTube** with the TV remote so Step 4 has a good start.

---

### Step 4 · YouTube 60 s play, then Return via Vizio Home (~2.5 min)

- **Mac person:**
  1. Press `Enter` at `Ready?`.
  2. Tell the TV person to play any YouTube video, then press `Enter`.
  3. Wait 60 seconds while the tool observes YouTube readings.
  4. Enter what the TV person sees (`3` = the app).
  5. Wait while the tool sends Vizio Home once, then ends the pause for automatic return.
  6. Enter what the TV person sees (`1` = Hafa TV), then enter `y` or `n`.
- **TV person:**
  1. Start playing any YouTube video and let it play for 60 seconds.
  2. Do not press any remote buttons while the TV switches to Vizio Home and then back to Hafa TV.
- **What each should see:**
  - **TV:** Video plays 60 s, then Vizio Home appears, then Hafa TV opens by itself.
  - **Mac:** `Sent recorded Vizio Home: acceptedByTV`, then `Hafa TV signed session live`.
- **If it doesn't happen:**
  - If the Mac prints `Refused: wrong starting screen`, have the TV person open YouTube with the remote and type `r` once.
  - If Return does not bring Hafa TV back, answer `n`; the tool will guide the TV person to press **Home** so Step 5 starts from Hafa TV.

---

### Step 5 · Launch Disney+, Hulu, Peacock, Netflix in turn (~4.5 min)

Spotify is never tested. The four apps run one at a time in that order.

- **Mac person (repeat for each of the 4 apps):**
  1. Press `Enter` at `Ready?` for Step 5, then `Enter` at `Ready?` for the current app.
  2. Wait up to 10 seconds (tool sends that app once).
  3. Enter what the TV person sees (`3` = the app if it opened), then enter `y` or `n`.
  4. If an app fails, follow the prompt to have the TV person press **Home** so the next app starts from Hafa TV (or type `r` once to retry that app).
- **TV person:**
  1. Watch each app (**Disney+**, **Hulu**, **Peacock**, **Netflix**) open one at a time without pressing buttons.
  2. Tell the Mac person what screen appeared and `yes` or `no` for each.
  3. If an app does not open, press **Home** when asked so Hafa TV comes back first.
- **What each should see:**
  - **TV:** Each app opens within 10 seconds.
  - **Mac:** `Observed exact match at <ms> ms` for each passing app.
- **If it doesn't happen:**
  - If the Mac prints `Refused: target is already showing`, press **Home** to return to Hafa TV and type `r` once.
  - A second failure keeps that app off phones; move on to the next app.

---

### Step 6 · Second Return from last opened app + arrow on Hafa TV (~1.5 min)

- **Mac person:**
  1. Leave the last app that opened in Step 5 on screen (if none opened in Step 5, the tool prompts the TV person to open **YouTube** with the remote first).
  2. Press `Enter` at `Ready?`.
  3. Wait while the tool sends Vizio Home once and ends the pause for automatic return.
  4. Once Hafa TV is on screen, tell the TV person to press the **Right arrow** on the remote.
  5. Enter what the TV person sees (`1` = Hafa TV), then enter `y` or `n` for whether Hafa TV returned cleanly AND the highlight moved right.
- **TV person:**
  1. Wait without pressing buttons until Hafa TV comes back.
  2. Press the **Right arrow** on the TV remote once.
  3. Tell the Mac person whether the highlight moved right.
- **What each should see:**
  - **TV:** Vizio Home opens, Hafa TV returns on its own, and pressing Right moves the highlight.
  - **Mac:** `Hafa TV signed session live`.
- **If it doesn't happen:**
  - If the highlight does not move or Hafa TV does not appear, answer `n` (or try `r` once after reopening the app with the remote).

---

### Step G1 · Test page via Hafa TV handoff (~3.5 min)

**Important:** Save the **Back** button on the TV remote for **LAST** (after Phase 2 scribbling), because Vizio may exit the page when Back is pressed.

- **Mac person:**
  1. Press `Enter` at `Ready?` (tool ensures Hafa TV is live, starts the throwaway HTTPS server, and sends `location.replace`).
  2. Wait until the Mac prints `TV page loaded: yes`.
  3. Ask the TV person whether `å ñ ǻ '` look clear on the TV, and enter `y` or `n`.
  4. Tell the TV person to press **Left, Right, Up, Down, OK** (NOT Back yet), refresh the phone tab from before Step 1, and scribble on the phone square for **Phase 1 (SSE)**.
  5. When done with Phase 1, press `Enter`, then enter `y` or `n` for whether lines appeared live on the TV during **Phase 1 (SSE)**.
  6. Tell the TV person to scribble again on the phone square for **Phase 2 (100 ms fetch)**, press `Enter` when done, then enter `y` or `n` for whether lines appeared live during **Phase 2 (100 ms fetch)**.
  7. Now tell the TV person to press **Back** on the TV remote (saved for last), then press `Enter`.
  8. Wait for `Throwaway HTTPS server stopped`, then tell the TV person to press **Home** on the remote.
  9. Wait for automatic return to bring Hafa TV back, enter what the TV person sees (`1` = Hafa TV), then enter `y` or `n` for whether pressing **Home** brought Hafa TV back cleanly.
- **TV person:**
  1. Watch Hafa TV open the test page.
  2. Check that the letters `å ñ ǻ '` and the sun picture look clear; say `yes` or `no`.
  3. Press **Left, Right, Up, Down, OK** on the TV remote (**do not press Back yet**).
  4. On the phone, tap **Refresh** on the page you scanned earlier, and draw a few lines in the white square (**Phase 1: SSE**).
  5. When the phone banner changes to **Phase 2: 100 ms Fetch**, draw a few more lines in the square.
  6. When asked, press **Back** on the TV remote (last!).
  7. When asked, press **Home** on the TV remote and wait for Hafa TV to come back.
- **What each should see:**
  - **TV:** Clear letters `å ñ ǻ '`, sun SVG, key names appearing as pressed, phone lines drawing live in both modes, and Hafa TV returning after Home.
  - **Mac:** `TV page loaded: yes`, `[TV key]` lines, non-zero `drawn=` counts for both SSE and 100 ms fetch, `Throwaway HTTPS server stopped`, and `Home brought Hafa TV back: yes`.
- **If it doesn't happen:**
  - If the phone tab cannot connect (including after a `--resume`, which generates a fresh token), verify the phone is on the home Wi-Fi and scan/open the **latest** QR code or link printed in the terminal.
  - If pressing **Back** already exited the test page to Vizio Home, the tool records the Home button as **not tested** instead of crediting Home.
  - If `TV page loaded: no`, answer `n` (starting a game needs redesign).

---

### Step G2 · Test page launched directly from Vizio Home (~1.5 min)

- **Mac person:**
  1. Press `Enter` at `Ready?`.
  2. Tell the TV person to press **Home** on the TV remote so **Vizio Home** is showing, then press `Enter`.
  3. Wait while the tool launches the test page directly from Vizio Home and stops the throwaway server.
  4. Tell the TV person to press **Home** again and wait for Hafa TV to return.
  5. Enter what the TV person sees (`1` = Hafa TV), then enter `y` or `n`.
- **TV person:**
  1. Press **Home** on the TV remote so Vizio Home is on screen (it will stay on Vizio Home because return is paused).
  2. Watch the test page open directly.
  3. When asked, press **Home** again and wait for Hafa TV to return.
- **What each should see:**
  - **TV:** Test page opens directly from Vizio Home, then Home brings Hafa TV back.
  - **Mac:** `Test page loaded: yes`, `TV reading: testPage exact=true`, `Home brought Hafa TV back: yes`.
- **If it doesn't happen:**
  - If the Mac prints `Refused: wrong starting screen`, have the TV person press **Home** so Vizio Home is showing and type `r` once.

---

### Step 8 · Return from Jellyfin via Vizio Home (~2 min)

- **Mac person:**
  1. Press `Enter` at `Ready?` (tool ensures Hafa TV is live first).
  2. Tell the TV person to press **OK** on **Jellyfin** and start playing a video, then press `Enter`.
  3. Just before sending Vizio Home, the tool asks what the TV person sees right now — enter `4` (Jellyfin). Any other answer refuses to send so a dead Hafa TV page, Home, or another app can never count as a pass.
  4. Wait while the tool sends Vizio Home once and ends the pause for automatic return.
  5. Enter what the TV person sees (`1` = Hafa TV), then enter `y` or `n`.
- **TV person:**
  1. On Hafa TV, press **OK** on **Jellyfin** and start playing any video, and confirm Jellyfin is on screen (`4`).
  2. Wait without touching the remote while Vizio Home opens and Hafa TV returns.
- **What each should see:**
  - **TV:** Jellyfin plays, then Vizio Home opens, then Hafa TV returns automatically.
  - **Mac:** `Hafa TV signed session live`.
- **If it doesn't happen:**
  - If the Mac prints `Refused: person sees ... not Jellyfin (4)` or `Refused: target is already showing`, make sure Jellyfin actually opened and is playing, then type `r` once.

---

### Step 8b · Jellyfin OK immediately followed by YouTube, watch 15 s from OK (~1.5 min)

On `main`, pressing OK on Jellyfin checks the TV first (which can take up to 3 s to release the page) and holds the turn for **13 s from OK**. This step times from OK using the child's own Jellyfin event and watches through 15 s from OK.

- **Mac person:**
  1. Press `Enter` at `Ready?` (tool ensures Hafa TV is live first).
  2. Count down `3, 2, 1` with the TV person: as soon as they press **OK** on **Jellyfin**, press `Enter` **at once**.
  3. Wait while the tool confirms the child's own Jellyfin event (refusing Vizio Home, another app, or a dead page), checks that the send is not more than ~2 s after release, sends YouTube once, and watches until **15 seconds from OK**.
  4. Enter what the TV person sees after 15 seconds (`3` = the app if YouTube stayed).
  5. Answer `y` or `n` to **"Did Jellyfin start to open before YouTube?"** (requires `y` to pass), then enter `y` or `n` for whether YouTube opened and stayed for 15 s from OK.
- **TV person:**
  1. Highlight **Jellyfin** on Hafa TV.
  2. On the Mac person's cue, press **OK** once and set the remote down.
  3. Watch for 15 seconds from pressing OK to see whether Jellyfin started to open before **YouTube** opened and stayed on screen.
- **What each should see:**
  - **TV:** Jellyfin begins opening, then YouTube opens and stays on screen for the full 15 seconds from OK.
  - **Mac:** `YouTube opened at <ms> ms from send (<ms> ms from OK)` and `YouTube held for 15 s from OK without Jellyfin coming back: yes`.
- **If it doesn't happen:**
  - If the Mac prints `Refused: opening Jellyfin did not begin` (or refused Vizio Home / another app), make sure Hafa TV is live and the person pressed OK on Jellyfin, then type `r` once.
  - If the Mac prints `Not proven: sent too late`, Enter was pressed too long after OK; type `r` once to try again right after OK.
  - If YouTube never opened, the summary records `YouTube never opened` separately from Jellyfin taking over.
  - If another screen replaced YouTube, the summary names the screen seen and only says the 13 s hold must be longer if Jellyfin came back **past 13 s from OK**.

---

### Step 9 · Power off, wait 10 s, power on, send YouTube at first `bootHome` reading (~2 min)

- **Mac person:**
  1. Press `Enter` at `Ready?`.
  2. First tell the TV person to press **Home** on the TV remote (so the TV is not left on YouTube from Step 8b), then turn the TV **off** within **60 seconds**.
  3. Wait for `TV is off. Waiting 10 s…` and then `Ask the person to turn the TV ON` (limit: **60 seconds**).
  4. Tell the TV person to turn the TV **on** within **60 seconds** and not press anything else.
  5. If the TV's network drops while it turns off or restarts, the tool does **not** end the session — wait for the TV to come back on the network and press `Enter` when prompted to read again.
  6. Wait up to 10 seconds while the tool confirms the first power-on reading is `bootHome` and sends YouTube once.
  7. Enter what the TV person sees (`3` = YouTube or `2` = Vizio Home), then enter `y` or `n`.
- **TV person:**
  1. First press **Home** on the TV remote, then press **Power** to turn the TV **off** (within 60 s).
  2. Wait until the Mac person says the 10 seconds are up.
  3. Press **Power** to turn the TV **on** (within 60 s) and do not touch any other button.
- **What each should see:**
  - **TV:** Either YouTube opens right away, or the TV stays on Vizio Home (both outcomes are useful answers).
  - **Mac:** `First power-on reading: bootHome`, then either `Observed exact match` or `No exact readback for YouTube within 10 s`.
- **What a pass does and doesn't prove:**
  - **Proves:** The TV accepts a direct native app launch (YouTube) while it is in the `bootHome` power-on state.
  - **Does not prove:** Live-service behavior on its own — on `main`, the normal TV service automatically sends recorded Vizio Home at the first `bootHome` reading before opening Hafa TV, and automatic return is paused during this step.
- **If it doesn't happen:**
  - If the first power-on reading is anything other than `bootHome` (such as `home`, `launcher`, or `otherInput`), the tool refuses to send; press Home first, turn off from Hafa TV / Vizio Home, and type `r` once.

---

### Step 7 *(Optional — only if time is left before 30:00)* · Direct Jellyfin launch (~2 min)

Skip (`s`) if you are close to 30 minutes (or finish later with `--resume ... --from 7 --more-time`).

- **Mac person:**
  1. Press `Enter` at `Ready?`.
  2. For `fromHafaTV`: tell the TV person to press **Home** on the remote (**the TV will stay on Vizio Home while automatic return is paused**), then press `Enter` — the tool unpauses automatic return to bring Hafa TV back, and then sends Jellyfin directly once.
  3. Enter what the TV person sees (`4` = Jellyfin if it opened) and `y`/`n` for whether Jellyfin responded to **OK**.
  4. For `fromYouTube`: tell the TV person to open **YouTube** with the TV remote, then press `Enter`.
  5. Enter what the TV person sees (`4` = Jellyfin if it opened) and `y`/`n`.
- **TV person:**
  1. Press **Home** when asked (it will stay on Vizio Home until the Mac person presses Enter); wait for Hafa TV to come back and then watch whether Jellyfin opens and responds to **OK**.
  2. Open **YouTube** with the TV remote when asked; watch whether Jellyfin opens over YouTube and responds to **OK**.
- **What each should see:**
  - **TV:** Jellyfin opens and responds to OK both times (or fails, which keeps Jellyfin remote-only).
  - **Mac:** `TV reported Jellyfin address itself: YES/NO`.

---

## Part 3 · Put the Normal TV Service Back and Verify (Not Timed)

1. **`[agent window]`** Confirm the probe exited and nothing is listening on ports `8753`, `8754`, or `probePort` (for example `8758`):
   ```sh
   lsof -nP -iTCP:8753,8754,8758 -sTCP:LISTEN
   ```
   - **You should see:** empty output.
   - **If a `node` line appears:** wait 2 seconds and check again; if still present, stop that exact PID with `kill <PID>`.
2. **`[Admin window]`** Reload the normal TV service:
   ```sh
   sudo launchctl bootstrap system /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist
   ```
   - **If `launchctl bootstrap` says `Bootstrap failed`:** check whether the service is already loaded in the **`[agent window]`** with `launchctl print system/com.shimizu.hafa-tv-home | head -n 20`. If it is already loaded, continue to step 3; if not, confirm you are in the **`[Admin window]`** and re-check `lsof` above before retrying.
3. **`[agent window]`** Confirm the job is loaded and healthy:
   ```sh
   launchctl print system/com.shimizu.hafa-tv-home | head -n 20
   /path/to/installed/hafa-tv-home status
   ```
   - **You should see:** `paired=yes reachable=yes ... takeover=watching host=listening` (no `journalBlocked` or `re-pair needed`).
4. Ask the TV person to press **Home** on the TV remote.
   - **TV person should see:** Hafa TV opens by itself within a few seconds.
5. **`[agent window]`** Delete the temporary staging copy:
   ```sh
   rm -rf /path/to/probe-copy
   ```
6. **`[agent window]`** Keep `/path/to/probe-records/probe-*.json` private (`0600`). Copy **only** the `Public-safe summary for issue #55` lines (pass/fail and seconds per app) into GitHub issue #55. Do **not** share full terminal output.

---

## Part 4 · One-Page Sheet for the Person at the TV

**Time:** 25–30 minutes (starts when Step 1 begins; 11 core steps take ~24.5 min, ~26.5 min with optional Step 7). You can pause or stop at any time.  
**You need:** the TV remote and one phone on the home Wi-Fi.  
**Before we start:** scan the QR code on the Mac screen with the phone and leave that tab open (it will say "cannot connect" until Step G1 — that's normal). If we stop and resume later, **scan the new QR code** on the Mac screen before Step G1.  
**After each step, tell the Mac person two things:**
1. Which screen you see: **1 = Hafa TV**, **2 = Vizio Home**, **3 = the app**, **4 = Jellyfin**, or **5 = something else**.
2. **Yes** or **No** for whether it worked.

Nothing turns the TV on or changes HDMI inputs for you.

1. **Step 1 (1.5 min):** If asked, press **Home** once. Watch **Hafa TV** for 20 seconds without pressing anything. Tell the Mac person if it stayed clean.
2. **Step 2 (2.5 min):** On Hafa TV, press **OK** on **Jellyfin**. Say when it loads, when the menu appears, and start any video for 30 seconds.
3. **Step 3 (1.5 min):** Leave Jellyfin playing and confirm it is on screen (`4`), then wait. Tell the Mac person if **YouTube** opens within 10 seconds. *(If not, open YouTube with the remote before Step 4.)*
4. **Step 4 (2.5 min):** Play any YouTube video for 60 seconds, then wait hands-off while **Vizio Home** opens and **Hafa TV** comes back on its own.
5. **Step 5 (4.5 min):** Watch **Disney+**, **Hulu**, **Peacock**, and **Netflix** open one at a time. Say what you see and yes/no for each. *(If one fails, press **Home** when asked.)*
6. **Step 6 (1.5 min):** Leave the last opened app on screen *(if none opened in Step 5, open YouTube with the remote)*. Wait for **Hafa TV** to return on its own, then press the **Right arrow** once.
7. **Step G1 (3.5 min):** Watch the test page open.
   - Say if `å ñ ǻ '` and the sun picture look clear.
   - Press **Left, Right, Up, Down, OK** (**do not press Back yet**).
   - Refresh the phone tab (or scan the newest QR if resumed) and scribble in the square (**Phase 1: SSE**); say whether lines appeared live.
   - When the phone banner changes to **Phase 2: 100 ms Fetch**, scribble again; say whether lines appeared live.
   - **Last:** press **Back** on the remote when asked.
   - Then press **Home** when asked and wait for **Hafa TV** to return; say whether Home brought Hafa TV back.
8. **Step G2 (1.5 min):** Press **Home** so Vizio Home shows, watch the test page open directly, then press **Home** again and wait for **Hafa TV** to return.
9. **Step 8 (2 min):** On Hafa TV, press **OK** on **Jellyfin**, start playing a video, confirm Jellyfin is on screen (`4`), then wait hands-off while **Vizio Home** opens and **Hafa TV** returns.
10. **Step 8b (1.5 min):** Highlight **Jellyfin** on Hafa TV. On the Mac person's cue, press **OK** once and watch for 15 seconds from OK to see if Jellyfin started opening before **YouTube** opened and stayed on screen.
11. **Step 9 (2 min):** First press **Home** on the remote, then press **Power** to turn the TV **off** (within 60 s), wait for the Mac person's 10-second count, then press **Power** to turn it **on** (within 60 s) and wait hands-off.
12. **Step 7 *(optional, only if time is left)* (2 min):** Press **Home** (it stays on Vizio Home until the Mac person presses Enter), wait for Hafa TV and watch whether Jellyfin opens and responds to **OK**; then open **YouTube** with the remote and watch whether Jellyfin opens again and responds to **OK**.
