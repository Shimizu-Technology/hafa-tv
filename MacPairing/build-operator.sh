#!/bin/bash
# Local, ad hoc signed rehearsal. No credentials, certificates or settings go in the bundle.
set -euo pipefail
cd "$(dirname "$0")/.."
product=HafaTVOperatorApp
name='Hafa TV Operator'
identifier=com.shimizutechnology.hafatv.rehearsal
if [[ $# == 1 && ${1:-} == --paired ]]; then
    product=HafaTVPairedOperatorApp
    name='Hafa TV Pairing Preview'
    identifier=com.shimizutechnology.hafatv.pairingpreview
elif [[ $# != 0 ]]; then
    echo 'Usage: build-operator.sh [--paired]' >&2
    exit 2
fi
node_path=$(node -p 'process.execPath')
"$node_path" -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 13)) process.exit(1)'
swift build --package-path MacPairing -c release --product $product
bin=$(swift build --package-path MacPairing -c release --show-bin-path)
stage=$(mktemp -d "$PWD/MacPairing/.build/operator.XXXXXXXX")
app="$stage/$name.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp "$bin/$product" "$contents/MacOS/"
cp operator.mjs rehearsal.mjs supervisor.mjs recovery.mjs journal.mjs destination.mjs choice.mjs proof.mjs home.html home.cjs proof.cjs grid.cjs "$contents/Resources/"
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
plutil -insert HafaTVNodePath -string "$node_path" "$plist"
codesign --sign - "$app"
codesign --verify --strict "$app"
printf '%s\n' "$contents/MacOS/$product"
