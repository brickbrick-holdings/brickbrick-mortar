#!/usr/bin/env bash
set -euo pipefail
trap 'echo "Linux packaging failed on line $LINENO" >&2' ERR
app=org.brickbrick.mortar
cmp "scripts/$app.metainfo.xml" "packaging/flathub/$app.metainfo.xml"
appstreamcli validate --no-net "packaging/flathub/$app.metainfo.xml"
version=$(node -p "require('./package.json').version")
base="src-tauri/target/$TARGET/release"
stem="out/Mortar-$version-$FLAVOR"
cp crates/target/release/mortar-cli "out/mortar-cli-$FLAVOR"
for ext in deb rpm AppImage; do cp "$base"/bundle/*/*"$version"*."$ext" "$stem.$ext"; done
bash scripts/make-flatpak.sh "$base/mortar" "$stem.flatpak"
scratch=$(mktemp -d)
dpkg-deb -R "$stem.deb" "$scratch/deb"
sed -i 's/^Maintainer:.*/Maintainer: BrickBrick LLC/' "$scratch/deb/DEBIAN/control"
dpkg-deb --root-owner-group -b "$scratch/deb" "$stem.deb"
dpkg-deb -f "$stem.deb" Maintainer | grep -Fx 'BrickBrick LLC'
# The Linux RPM bundler has no vendor option. Preserve its payload and requirements.
if [[ $(rpm -qp --queryformat '%{VENDOR}' "$stem.rpm") != "BrickBrick LLC" ]]; then
  mkdir -p "$scratch/payload"
  bsdtar -xf "$stem.rpm" -C "$scratch/payload"
  test -s "$scratch/payload/usr/bin/mortar"
  {
    printf 'Name: mortar\nVersion: %s\nRelease: 1\nSummary: Mortar video editor\nLicense: MIT\nVendor: BrickBrick LLC\nPackager: BrickBrick LLC\nAutoReqProv: no\n' "$version"
    rpm -qp --requires "$stem.rpm" | sed -e '/^rpmlib(/d' -e '/^$/d' -e 's/^/Requires: /'
    printf '%%description\nMortar local video editor\n%%install\ncp -a "%s/payload/." "%%{buildroot}/"\n%%files\n' "$scratch"
    (cd "$scratch/payload" && find . \( -type f -o -type l \) -printf '"/%P"\n')
  } > "$scratch/mortar.spec"
  rpmbuild --define "_topdir $scratch/rpm" --define '__os_install_post %{nil}' -bb "$scratch/mortar.spec"
  cp "$scratch"/rpm/RPMS/*/*.rpm "$stem.rpm"
fi
rpm -qp --queryformat '%{VENDOR}\n' "$stem.rpm" | grep -Fx 'BrickBrick LLC'
rpm -qpl "$stem.rpm" | grep "$app.metainfo.xml"
test -s "$scratch/deb/usr/share/metainfo/$app.metainfo.xml"
chmod +x "$stem.AppImage"
image=$(realpath "$stem.AppImage")
(cd "$scratch" && "$image" --appimage-extract >/dev/null)
mkdir "$scratch/rpm-check"
bsdtar -xf "$stem.rpm" -C "$scratch/rpm-check"
for dir in "$scratch/deb" "$scratch/squashfs-root" "$scratch/rpm-check"; do
  appstreamcli validate --no-net "$dir/usr/share/metainfo/$app.metainfo.xml"
  test -s "$dir/usr/share/icons/hicolor/scalable/apps/$app.svg"
  grep -E '^Exec=.*[Mm]ortar' "$dir"/usr/share/applications/*.desktop
  test -s "$dir/usr/share/metainfo/$app.metainfo.xml"
  for dim in 256x256 512x512; do test -s "$dir/usr/share/icons/hicolor/$dim/apps/$app.png"; done
done
