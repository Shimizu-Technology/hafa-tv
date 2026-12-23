#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
if [[ $(id -un) != agent || $HOME != /Users/agent ]]; then
    echo "Run as the mini's agent account." >&2
    exit 1
fi
if launchctl print system/com.shimizu.hafa-tv-home >/dev/null 2>&1; then
    echo 'Unload the previous daemon before updating.' >&2
    exit 1
fi
prefix="$HOME/.local/lib/hafa-tv-home"
state="$HOME/.local/share/hafa-tv-home"
plist=com.shimizu.hafa-tv-home.plist
for dir in "$prefix" "$prefix/assets" "$state" "$state/photos" "$state/logs"; do
    mkdir -p "$dir"
    [[ ! -L "$dir" && -O "$dir" ]] || exit 1
    chmod 700 "$dir"
done
if [[ ! -f "$prefix/config.json" ]]; then
    echo "Create $prefix/config.json with mode 600 per README, then rerun." >&2
    exit 1
fi
/opt/homebrew/bin/node -e "require('node:sqlite'); if (+process.versions.node.split('.')[0] < 22) process.exit(1)"
plutil -lint "MacPairing/deploy/$plist"
swift build --package-path MacPairing -c release --product hafa-tv-home
install -m 700 MacPairing/.build/release/hafa-tv-home "$prefix/"
for file in favorites-operator.mjs home-tls.mjs duplex-pipe.mjs jellyfin-operator.mjs \
    jellyfin-session.mjs jellyfin.mjs trial-ui.mjs journal.mjs native-bridge.mjs \
    operator.mjs photos.mjs proof.mjs supervised-favorites.mjs native-trial.mjs \
    integrated-trial.mjs integrated-host.mjs rehearsal.mjs supervisor.mjs recovery.mjs \
    destination.mjs choice.mjs home.html home.cjs proof.cjs grid.cjs; do
    install -m 600 "$file" "$prefix/assets/"
done
"$prefix/hafa-tv-home" validate
install -m 600 "MacPairing/deploy/$plist" "$prefix/"
log="$state/logs/service.log"
[[ ! -L "$log" && ( ! -e "$log" || ( -f "$log" && -O "$log" ) ) ]] || exit 1
touch "$log"
chmod 600 "$log"
cat <<INSTRUCTIONS
Pair and record Home before loading. As an administrator, run:
sudo install -o root -g wheel -m 644 "$prefix/$plist" "/Library/LaunchDaemons/$plist"
sudo launchctl bootstrap system "/Library/LaunchDaemons/$plist"
To unload:
sudo launchctl bootout system/com.shimizu.hafa-tv-home
INSTRUCTIONS
