#!/bin/sh
# Build the files that people download. They are collected in release/.
#
#   scripts/build.sh native    for the system this runs on
#   scripts/build.sh mac       universal .dmg (needs a Mac)
#   scripts/build.sh windows   .exe installer, cross-compiled in Docker
#   scripts/build.sh linux     .deb and .AppImage for x86_64, built in Docker
#   scripts/build.sh all       mac, windows and linux
#
# The names stay the same in every version, so that links to the latest one keep working.
set -eu
cd "$(dirname "$0")/.."
mkdir -p release

# What the Finder and Python leave behind does not belong into the packages.
find skills engine \( -name .DS_Store -o -name __pycache__ \) -prune -exec rm -rf {} +

# The page is built once, before the parts that differ between the systems.
CONFIG='{"build":{"beforeBuildCommand":""}}'

collect() { # folder with the bundles, kind
  case "$2" in
    windows) cp "$1"/nsis/*.exe release/Lets-Drawing-Studio-Windows.exe ;;
    linux)
      cp "$1"/deb/*.deb release/Lets-Drawing-Studio-Linux.deb
      cp "$1"/appimage/*.AppImage release/Lets-Drawing-Studio-Linux.AppImage
      ;;
  esac
}

mac() {
  folder=src-tauri/target/universal-apple-darwin/release/bundle/macos
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  pnpm tauri build --target universal-apple-darwin --bundles app --config "$CONFIG"
  uv run -q --no-project --python 3.12 --with-requirements scripts/dmg.txt python -B scripts/dmg.py \
    "$folder/Lets Drawing Studio.app" release/Lets-Drawing-Studio-Mac.dmg
  # An installed app replaces itself with this. Notes of the Finder in it would break the signature.
  tar --no-mac-metadata --no-xattrs -czf release/update-mac.app.tar.gz -C "$folder" "Lets Drawing Studio.app"
}

image() { # platform, system
  docker build --platform "$1" -t "lets-drawing-$2" -f "scripts/cross/$2.Dockerfile" scripts/cross
}

contain() { # platform, system, folder of the results, command
  docker run --rm --platform "$1" \
    -v "$PWD:/work" -v "lets-drawing-$2-target:/target" \
    -v "lets-drawing-$2-registry:/opt/cargo/registry" -v "lets-drawing-$2-cache:/root/.cache" \
    -e CARGO_TARGET_DIR=/target -e APPIMAGE_EXTRACT_AND_RUN=1 -e NO_STRIP=true \
    "lets-drawing-$2" sh -euc "rm -rf /target/$3/bundle; $4; cp -R /target/$3/bundle release/"
  collect release/bundle "$2"
  rm -rf release/bundle
}

windows() {
  native="linux/$(uname -m | sed 's/x86_64/amd64/; s/aarch64/arm64/')"
  image "$native" windows
  contain "$native" windows x86_64-pc-windows-msvc/release \
    "tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis --config '$CONFIG'"
}

linux() {
  image linux/amd64 linux
  contain linux/amd64 linux release "tauri build --bundles deb,appimage --config '$CONFIG'"
}

native() {
  rm -rf src-tauri/target/release/bundle
  case "$(uname -s)" in
    Darwin) mac ;;
    Linux)
      APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=true pnpm tauri build --bundles deb,appimage --config "$CONFIG"
      collect src-tauri/target/release/bundle linux
      ;;
    *)
      pnpm tauri build --bundles nsis --config "$CONFIG"
      collect src-tauri/target/release/bundle windows
      ;;
  esac
}

case "${1:-}" in
  native | mac | windows | linux) pnpm build; "$1" ;;
  all) pnpm build; mac; windows; linux ;;
  *) sed -n '2,10s/^# \{0,1\}//p' "$0"; exit 1 ;;
esac
ls -lh release
