#!/usr/bin/env bash
set -euo pipefail
app=org.brickbrick.mortar
arch=$(flatpak --default-arch)
build=$(mktemp -d)
repo=$(mktemp -d)
install -Dm755 "$1" "$build/files/bin/mortar"
install -Dm644 src-tauri/icons/32x32.png "$build/files/share/icons/hicolor/32x32/apps/$app.png"
mkdir -p "$build/files/share/applications" "$build/export/share/applications" "$build/export/share/icons/hicolor/32x32/apps"
cat > "$build/files/share/applications/$app.desktop" <<EOF
[Desktop Entry]
Name=Mortar
Type=Application
Exec=mortar
Icon=$app
Categories=AudioVideo;Video;AudioVideoEditing;
Terminal=false
EOF
cp "$build/files/share/applications/$app.desktop" "$build/export/share/applications/"
cp "$build/files/share/icons/hicolor/32x32/apps/$app.png" "$build/export/share/icons/hicolor/32x32/apps/"
cat > "$build/metadata" <<EOF
[Application]
name=$app
runtime=org.gnome.Platform/$arch/49
sdk=org.gnome.Sdk/$arch/49
command=mortar
[Context]
shared=network;ipc;
sockets=wayland;fallback-x11;pulseaudio;
devices=dri;
filesystems=xdg-videos;xdg-music:ro;xdg-pictures:ro;xdg-download;
[Session Bus Policy]
org.freedesktop.secrets=talk
EOF
flatpak build-export --arch="$arch" "$repo" "$build" stable
flatpak build-bundle --arch="$arch" --runtime-repo=https://flathub.org/repo/flathub.flatpakrepo "$repo" "$2" "$app" stable
flatpak build-import-bundle "$repo" "$2"
