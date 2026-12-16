#!/bin/bash
# Local, ad hoc signed rehearsal. No credentials, certificates or settings go in the bundle.
set -euo pipefail
cd "$(dirname "$0")/.."
node_path=$(node -p 'process.execPath')
"$node_path" -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 13)) process.exit(1)'
swift build --package-path MacPairing -c release --product HafaTVOperatorApp
bin=$(swift build --package-path MacPairing -c release --show-bin-path)
stage=$(mktemp -d "$PWD/MacPairing/.build/operator.XXXXXXXX")
app="$stage/Hafa TV Operator.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp "$bin/HafaTVOperatorApp" "$contents/MacOS/"
cp operator.mjs rehearsal.mjs supervisor.mjs recovery.mjs journal.mjs destination.mjs choice.mjs proof.mjs home.html home.cjs proof.cjs grid.cjs "$contents/Resources/"
plist="$contents/Info.plist"
plutil -create xml1 "$plist"
plutil -insert CFBundleIdentifier -string com.shimizutechnology.hafatv.rehearsal "$plist"
plutil -insert CFBundleName -string 'Hafa TV Operator' "$plist"
plutil -insert CFBundleExecutable -string HafaTVOperatorApp "$plist"
plutil -insert CFBundlePackageType -string APPL "$plist"
plutil -insert CFBundleVersion -string 1 "$plist"
plutil -insert LSMinimumSystemVersion -string 13.0 "$plist"
plutil -insert NSLocalNetworkUsageDescription -string 'Serve the rehearsal screen to the selected TV on your local network.' "$plist"
plutil -insert HafaTVNodePath -string "$node_path" "$plist"
codesign --sign - "$app"
codesign --verify --strict "$app"
printf '%s\n' "$contents/MacOS/HafaTVOperatorApp"
