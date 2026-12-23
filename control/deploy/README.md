# Hafa TV Control Service Deployment Runbook

This directory holds the step-by-step installer, LaunchDaemon templates, and rollback tooling for the Hafa TV control service (`com.shimizu.hafa-control`).

## Safety rules

- **Never put real hostnames, LAN addresses, credentials, or household details into Git.** Copy [config.example.env](config.example.env) to a private path outside the repository, set mode `0600`, and pass `--config /path/to/private.env` to every command.
- Every step supports `--dry-run` to print the exact plan without making any change.
- Every step is safe to rerun after a partial failure.
- Cutover (`switch`) refuses to run unless the TV is `off` or on the Hafa TV `launcher`. Never cut over while someone is watching an app.
- Always stop at the first error and follow the printed `RECOVERY:` guidance before continuing.

## Prerequisites

1. Build the release Swift binaries as the TV service account (never build as `root`):
   ```sh
   swift build --package-path MacPairing -c release --product hafa-photo-convert
   swift build --package-path MacPairing -c release --product hafa-tv-home
   ```
2. Verify Node.js 22.13+ is installed at `NODE_BIN` (default `/opt/homebrew/bin/node`) and allow its real executable path in the macOS application firewall if upgraded (see root `README.md`).
3. Create your private config file outside the repository (mode `0600`) from `config.example.env`.
4. Ensure the TV service's `cloudflare.env` (mode `0600`) has `HAFA_CONTROL_HOST` set to the distinct control hostname (and `HAFA_CONTROL_TLS_DIR` / `HAFA_CONTROL_TLS_GROUP` if using non-default paths). Update the deployed `dns-cert-keeper.sh` from `MacPairing/deploy/dns-cert-keeper.sh`.

## Cutover order

Run every `install-control.sh` step with `--dry-run` first to review the plan, then run without `--dry-run` as `root` (via `sudo`).

### 1. Create hidden account and shared group

```sh
sudo control/deploy/install-control.sh account --config "$CFG" --dry-run
sudo control/deploy/install-control.sh account --config "$CFG"
```

- **Worked when:** prints `OK: account _hafacontrol (uid=...) and group _hafashare (gid=...) verified with exact membership [agent, _hafacontrol].`
- **If it fails:**
  - *ID already taken:* change `CONTROL_UID` / `SHARED_GID` to `auto` or another unused ID below 500 and rerun.
  - *Existing account with different settings:* inspect `dscl . -read /Users/_hafacontrol` and resolve the conflict manually; the installer refuses to overwrite mismatched accounts.
  - *Interrupted halfway:* rerun `account` safely; it completes missing attributes and clears its in-progress marker.

### 2. Create private and shared folders

```sh
sudo control/deploy/install-control.sh folders --config "$CFG" --dry-run
sudo control/deploy/install-control.sh folders --config "$CFG"
```

- **Worked when:** prints `OK: all private and shared folders created with exact owners and modes.`
  - `/Library/Application Support/HafaControl/{,photos,work}`: `_hafacontrol`, `0700`
  - `/Library/Application Support/HafaTVShared`: `root:wheel`, `0755`
  - `published/` and `published/photos/`: `_hafacontrol:_hafashare`, `0750`
  - `status/` and `control-tls/`: `agent:_hafashare`, `0750`
  - `/usr/local/lib/hafa-control`: `root:wheel`, `0755`
- **If it fails:** if a symlink is reported along any path, remove the symlink and rerun `folders`.

### 3. Install root-owned code, converter, and plist templates

```sh
sudo control/deploy/install-control.sh code --config "$CFG" --dry-run
sudo control/deploy/install-control.sh code --config "$CFG"
```

- **Worked when:** prints `OK: root-owned control code, converter binary, and private/network plists installed in /usr/local/lib/hafa-control.`
- **If it fails:** confirm `hafa-photo-convert` was built as the TV service user and `CONVERTER_BIN` points to it, then rerun `code`.

### 4. Issue and install the control TLS certificate

Run the updated DNS/certificate keeper as the TV service user (`agent`) or wait for its launchd interval so it creates the unproxied A record, issues the control certificate, and atomically installs `control-tls/identity.pem` (`agent:_hafashare`, mode `0640`).

- **Worked when:** `dns-cert.log` records `control: installed combined certificate` and `control-tls/identity.pem` exists with mode `0640` and group `_hafashare`.
- **If it fails:** the launcher host continues working independently. Check `dns-cert.log` (redacted), verify `control-tls/` is `agent:_hafashare` `0750`, and rerun the keeper.

### 5. Verify permissions and bidirectional isolation

```sh
sudo control/deploy/install-control.sh verify --config "$CFG"
```

- **Worked when:** prints `OK: accounts, group membership, owners, modes, symlinks and bidirectional isolation verified.`
  - Confirms `_hafacontrol` cannot read the TV service's private directory, `Pairing.json`, or `config.json`.
  - Confirms `agent` cannot read `HafaControl/`, `photos/`, or `control.sqlite`.
  - Confirms shared read access works in both directions (`agent` -> `published/`, `_hafacontrol` -> `status/` and `control-tls/`).
- **If it fails:** rerun `account`, `folders`, or `code` to fix the reported mismatch, then rerun `verify`.

### 6. Start control service in private mode (no LAN listener yet)

```sh
sudo control/deploy/install-control.sh launchd --mode private --config "$CFG" --dry-run
sudo control/deploy/install-control.sh launchd --mode private --config "$CFG"
```

- **Worked when:** prints `OK: com.shimizu.hafa-control loaded in private mode.` Only the local Unix admin socket inside `HafaControl/` is open; port 8755 is not listening yet.
- **If it fails:** check `launchctl print system/com.shimizu.hafa-control` and rerun `launchd --mode private`.

### 7. Stage, import, verify published hashes, and clean staging

```sh
sudo control/deploy/install-control.sh stage --config "$CFG" --dry-run
sudo control/deploy/install-control.sh stage --config "$CFG"
sudo control/deploy/install-control.sh clean-staging --config "$CFG"
```

- **Worked when:**
  - `stage` prints `OK: staged N shown and M hidden photo(s); verified K published photo(s) (setId=...). Next: run 'clean-staging'.`
  - `clean-staging` prints `OK: staging directory removed (...).`
- **If `stage` fails:** the live TV service is completely untouched. Inspect the import error (such as a missing expected hidden file or unreadable source), fix it, and rerun `stage`. Run `clean-staging` if aborting.

### 8. Switch the TV service to `publishedDir`

Confirm the TV is off or on the Hafa TV launcher, then run:

```sh
sudo control/deploy/install-control.sh switch --config "$CFG" --dry-run
sudo control/deploy/install-control.sh switch --config "$CFG"
```

- **Worked when:** prints:
  1. `TV status safe for transition (app=off|launcher, ...)`
  2. `Confirmed: com.shimizu.hafa-tv-home unloaded; daemon, Node child, and ports 8753/8754 are all gone.`
  3. `Saved pre-cutover TV binary, assets, config and plist to ...`
  4. `OK: switched com.shimizu.hafa-tv-home to publishedDir; old photos archived to ... and legacy photosDir is empty.`
- **If `switch` fails:**
  - *TV is showing an app:* nothing was touched. Wait until the TV is off or on Hafa TV and rerun `switch`.
  - *Photos changed since staging:* nothing was stopped (or if detected after unload, run `rollback`). Rerun `stage`, `clean-staging`, and `switch`.
  - *Old process or listener (8753/8754) refused to stop:* photos were NOT archived and config was NOT changed. Inspect remaining PIDs/listeners, stop them, or reload the existing plist with `sudo launchctl bootstrap system /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist`.
  - *Config validation or bootstrap failed:* run `sudo control/deploy/install-control.sh rollback --config "$CFG"` to return cleanly to the saved pre-cutover version (showing no photos).

### 9. Rehearse rollback, then switch forward again

Before opening the control page on the LAN, prove rollback works on the live host:

```sh
sudo control/deploy/install-control.sh rollback --config "$CFG"
# Verify TV launcher works and shows no photos (legacy photosDir is empty).
sudo control/deploy/install-control.sh switch --config "$CFG"
# Verify TV launcher shows the published photos and app tiles work.
```

- **Worked when:** `rollback` prints `OK: rolled back com.shimizu.hafa-tv-home to the saved version with empty photosDir (shows no photos).` and the subsequent `switch` preserves the original rollback bundle and brings the published set back live.

### 10. Open the control service on the LAN and approve the first owner

```sh
sudo control/deploy/install-control.sh launchd --mode network --config "$CFG" --dry-run
sudo control/deploy/install-control.sh launchd --mode network --config "$CFG"
```

- **Worked when:** prints `OK: com.shimizu.hafa-control loaded in network mode.`
- Approve the first owner from the host as `_hafacontrol`:
  ```sh
  sudo -u _hafacontrol env HAFA_CONTROL_STATE="/Library/Application Support/HafaControl" \
    /opt/homebrew/bin/node /usr/local/lib/hafa-control/control/cli.mjs first-owner
  # Open the link on the owner's phone/computer, tap "Ask to join", compare the 4-digit code, then confirm:
  sudo -u _hafacontrol env HAFA_CONTROL_STATE="/Library/Application Support/HafaControl" \
    /opt/homebrew/bin/node /usr/local/lib/hafa-control/control/cli.mjs confirm CODE
  ```

## Real-hardware acceptance checks before release

Complete these checks on the real TV and household phones before deleting the photo archive:

1. **Control page reachability:** opens over trusted HTTPS on the home LAN at its own hostname; unreachable from the public internet.
2. **Crash / power-loss recovery:** control service restarts automatically (`KeepAlive`); while stopped, the TV keeps showing its last published photos and launcher tiles keep working.
3. **Photo lifecycle:** invite and confirm a phone without extra instructions; hide the photo marked "On TV now" and confirm it leaves the TV within 10 seconds (including during a fade) and does not return; restore it; upload 3 photos and verify they enter rotation without touching the host.
4. **Unavailable photos resilience:** temporarily remove or invalidate the published set and confirm the backdrop clears while all app buttons remain usable, then restore.
5. **Sleep-and-wake check (required):** while a photo is visible on the TV, turn the TV off, hide that photo from the control page, then turn the TV back on and record/watch the first seconds after wake. Confirm the hidden photo does not flash on screen at wake. If the TV browser suspends without firing `hidden`/`pagehide`/`freeze` and flashes an old photo on wake, update the TV service to send Hafa TV a fresh page reload at power-on before allowing photos.
6. **Archive cleanup:** delete `LEGACY_PHOTOS_ARCHIVE_DIR` and `ROLLBACK_BUNDLE_DIR` only after every hardware check above is accepted.

## Uninstall

To remove everything created by this installer:

```sh
# 1. If the TV service is still using publishedDir, roll back first:
sudo control/deploy/install-control.sh rollback --config "$CFG"

# 2. Remove installer-managed job, code, shared folders, staging, account and group.
#    By default this PRESERVES the photo database (/Library/Application Support/HafaControl):
sudo control/deploy/install-control.sh uninstall --config "$CFG" --dry-run
sudo control/deploy/install-control.sh uninstall --config "$CFG"

# 3. Only if you explicitly want to delete the photo database and prepared photos too:
sudo control/deploy/install-control.sh uninstall --config "$CFG" --remove-photo-database
```

`uninstall` never touches `/Users/agent/.local/lib/hafa-tv-home`, `/Users/agent/.local/share/hafa-tv-home`, the `agent` account, `com.shimizu.hafa-tv-home`, or the archived photos.
