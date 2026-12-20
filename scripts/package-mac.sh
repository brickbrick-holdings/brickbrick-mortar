#!/usr/bin/env bash
set -euo pipefail
version=$(node -p "require('./package.json').version")
app="src-tauri/target/$TARGET/release/bundle/macos/Mortar.app"
stem="out/Mortar-$version-macos-universal"
cp crates/target/release/universal out/mortar-cli-macos
plutil -extract NSHumanReadableCopyright raw "$app/Contents/Info.plist" | grep -F 'BrickBrick LLC'
inputs=(APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID)
configured=0
for input in "${inputs[@]}"; do if [[ -n "${!input:-}" ]]; then configured=$((configured+1)); fi; done
if [[ "$configured" == 0 ]]; then
  echo "::notice::Apple Developer ID secrets absent. Building unsigned Mac packages."
elif [[ "$configured" != 6 ]]; then
  echo "::error::Incomplete Apple signing configuration"; exit 1
else
  tmp=$(mktemp -d)
  key="$tmp/mortar.keychain-db"
  trap 'security delete-keychain "$key" || true; rm -f "$tmp/id.p12" "$tmp/notary.zip"' EXIT
  password=$(openssl rand -hex 24)
  security create-keychain -p "$password" "$key"
  security unlock-keychain -p "$password" "$key"
  security set-keychain-settings -lut 21600 "$key"
  printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$tmp/id.p12"
  security import "$tmp/id.p12" -k "$key" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$key" >/dev/null
  security list-keychains -d user -s "$key" "$HOME/Library/Keychains/login.keychain-db"
  sign() { codesign --force --keychain "$key" --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$@"; }
  notarize() {
    xcrun notarytool submit "$1" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_PASSWORD" --wait --output-format json > "$tmp/result.json"
    [[ $(plutil -extract status raw "$tmp/result.json") == Accepted ]]
    xcrun stapler staple "$2"
    xcrun stapler validate "$2"
  }
  sign --options runtime --entitlements src-tauri/entitlements.plist "$app"
  sign --options runtime out/mortar-cli-macos
  codesign --verify --deep --strict "$app"
  ditto -c -k --keepParent "$app" "$tmp/notary.zip"
  notarize "$tmp/notary.zip" "$app"
fi
ditto -c -k --keepParent "$app" "$stem.app.zip"
stage=$(mktemp -d)
ditto "$app" "$stage/Mortar.app"
ln -s /Applications "$stage/Applications"
hdiutil create -volname Mortar -srcfolder "$stage" -format UDZO "$stem.dmg"
if [[ "$configured" == 6 ]]; then
  sign "$stem.dmg"
  notarize "$stem.dmg" "$stem.dmg"
  spctl --assess --type execute "$app"
fi
