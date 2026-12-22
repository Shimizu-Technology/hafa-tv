#!/bin/bash
# Package a local operator. Household settings and TLS files stay outside the bundle.
set -euo pipefail
cd "$(dirname "$0")/.."
product=HafaTVOperatorApp
name='Hafa TV Operator'
identifier=com.shimizutechnology.hafatv.rehearsal
signing_identity=-
fixed=false
jellyfin=false
favorites=false
build=(swift build --package-path MacPairing -c release)
usage() {
    echo 'Usage: build-operator.sh [--paired | --paired-release CERTIFICATE_SHA1 | --fixed-rehearsal CERTIFICATE_SHA1 | --jellyfin CERTIFICATE_SHA1 | --favorites CERTIFICATE_SHA1]' >&2
    exit 2
}
case "$#:${1:-}" in
    0:) ;;
    1:--paired)
        product=HafaTVPairedOperatorApp
        name='Hafa TV Pairing Preview'
        identifier=com.shimizutechnology.hafatv.pairingpreview
        ;;
    2:--paired-release|2:--fixed-rehearsal|2:--jellyfin|2:--favorites)
        [[ $2 =~ ^[0-9a-fA-F]{40}$ ]] || usage
        signing_identity=$2
        product=HafaTVPairedOperatorApp
        name='Hafa TV Paired Operator'
        identifier=com.shimizutechnology.hafatv.pairedoperator
        if [[ $1 == --favorites ]]; then
            favorites=true
            name='Hafa TV'
            identifier=com.shimizutechnology.hafatv.favorites
            build+=(--scratch-path "$PWD/MacPairing/.build/favorites" -Xswiftc -DHAFATV_FAVORITES)
        elif [[ $1 == --jellyfin ]]; then
            jellyfin=true
            name='Hafa TV Jellyfin'
            identifier=com.shimizutechnology.hafatv.jellyfin
            build+=(--scratch-path "$PWD/MacPairing/.build/jellyfin" -Xswiftc -DHAFATV_JELLYFIN)
        elif [[ $1 == --fixed-rehearsal ]]; then
            fixed=true
            name='Hafa TV Fixed Rehearsal'
            identifier=com.shimizutechnology.hafatv.fixedrehearsal
            build+=(--scratch-path "$PWD/MacPairing/.build/fixed" -Xswiftc -DHAFATV_FIXED_REHEARSAL)
        fi
        ;;
    *) usage ;;
esac

if [[ $signing_identity == - ]]; then
    node_path=$(node -p 'process.execPath')
    "$node_path" -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 13)) process.exit(1)'
else
    # The installed app uses a system-wide Node, independent of the build account.
    node_path=$(node -e '
      const { spawnSync } = require("node:child_process")
      for (const bin of ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) {
        const result = spawnSync(bin, ["-e", "require(\"node:sqlite\")"], {env:{}})
        if (result.status === 0) { console.log(bin); process.exit(0) }
      }
      process.exit(1)
    ')
    [[ $node_path == /opt/homebrew/bin/node || $node_path == /usr/local/bin/node ]] || exit 1
fi
"${build[@]}" --product "$product"
bin=$("${build[@]}" --show-bin-path)
resources=(
    operator.mjs rehearsal.mjs supervisor.mjs recovery.mjs journal.mjs
    destination.mjs choice.mjs proof.mjs photos.mjs home.html home.cjs proof.cjs grid.cjs
)
if [[ $fixed == true ]]; then
    resources+=(fixed-rehearsal.mjs)
elif [[ $jellyfin == true ]]; then
    resources+=(jellyfin-operator.mjs integrated-host.mjs integrated-trial.mjs
                jellyfin-session.mjs jellyfin.mjs trial-ui.mjs)
elif [[ $favorites == true ]]; then
    resources+=(favorites-operator.mjs jellyfin-operator.mjs integrated-host.mjs integrated-trial.mjs jellyfin-session.mjs
                jellyfin.mjs trial-ui.mjs native-trial.mjs native-bridge.mjs supervised-favorites.mjs
                duplex-pipe.mjs)
fi
for input in "$bin/$product" "${resources[@]}"; do
    if [[ ! -f $input || -L $input ]]; then
        echo 'Operator packaging requires regular build inputs without symlinks.' >&2
        exit 1
    fi
done

stage=$(mktemp -d "$PWD/MacPairing/.build/operator.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
app="$stage/$name.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp "$bin/$product" "$contents/MacOS/"
cp "${resources[@]}" "$contents/Resources/"
plist="$contents/Info.plist"
plutil -create xml1 "$plist"
plutil -insert CFBundleIdentifier -string "$identifier" "$plist"
plutil -insert CFBundleName -string "$name" "$plist"
plutil -insert CFBundleExecutable -string "$product" "$plist"
plutil -insert CFBundlePackageType -string APPL "$plist"
plutil -insert CFBundleVersion -string 1 "$plist"
plutil -insert LSMinimumSystemVersion -string 13.0 "$plist"
plutil -insert NSLocalNetworkUsageDescription -string 'Serve the rehearsal screen to the selected TV on your local network.' "$plist"
if [[ $product == HafaTVPairedOperatorApp ]]; then
    plutil -insert NSBonjourServices -json '["_viziocast._tcp"]' "$plist"
    plutil -replace NSLocalNetworkUsageDescription -string 'Find the TV you select for pairing and serve the local rehearsal screen.' "$plist"
fi
if [[ $fixed == true ]]; then
    plutil -insert HafaTVFixedRehearsal -json true "$plist"
    plutil -replace NSLocalNetworkUsageDescription -string 'Pair with the selected TV and open the fixed launcher page. Tile choices are simulated.' "$plist"
elif [[ $favorites == true ]]; then
    plutil -insert HafaTVFavorites -json true "$plist"
    plutil -replace NSLocalNetworkUsageDescription -string 'Pair with the selected TV, serve the launcher and Jellyfin web client on your home network, and open the favorite apps you recorded on this TV.' "$plist"
elif [[ $jellyfin == true ]]; then
    plutil -insert HafaTVJellyfin -json true "$plist"
    plutil -replace NSLocalNetworkUsageDescription -string 'Pair with the selected TV and serve the launcher and Jellyfin web client on your home network.' "$plist"
fi
plutil -insert HafaTVNodePath -string "$node_path" "$plist"
if [[ $signing_identity == - ]]; then
    codesign --sign - "$app"
    codesign --verify --strict "$app"
else
    codesign --sign "$signing_identity" --options runtime --timestamp=none "$app"
    requirement="identifier \"$identifier\" and anchor apple generic and certificate leaf = H\"$signing_identity\""
    codesign --verify --strict -R "=$requirement" "$app"
fi
trap - EXIT INT TERM
printf '%s\n' "$contents/MacOS/$product"
