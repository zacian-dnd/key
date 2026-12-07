#!/usr/bin/env bash
# Builds KEY.app: the native SwiftUI app with the KEY engine inside.
#
#   apps/macos/scripts/bundle.sh             # build for this Mac's architecture
#   apps/macos/scripts/bundle.sh --zip       # …and a .zip to share
#
# Environment:
#   NODE_BIN       a self-contained Node.js binary to embed (default: download the
#                  official build of the Node version on your PATH)
#   SIGN_IDENTITY  a "Developer ID Application: …" identity; default is ad hoc
#
# Output: apps/macos/dist/KEY.app
set -euo pipefail

if [[ "$(uname)" != "Darwin" ]]; then
  echo "KEY.app can only be built on macOS." >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")/.." && pwd)"     # apps/macos
ROOT="$(cd "$HERE/../.." && pwd)"             # the repository
OUT="$HERE/dist"
APP="$OUT/KEY.app"
ZIP=0
for a in "$@"; do
  case "$a" in
    --zip) ZIP=1 ;;
    *) echo "Unknown option: $a" >&2; exit 1 ;;
  esac
done

VERSION="$(node -p "require('$ROOT/package.json').version")"
ARCH="$(uname -m)"                            # arm64 or x86_64
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }

step "1/6  Building the engine and the phone remote"
cd "$ROOT"
[[ -d node_modules ]] || npm ci
npm run build:main
npm run build:renderer

step "2/6  Building the app (release, $ARCH)"
cd "$HERE"
swift build -c release --product KEY
BIN="$(swift build -c release --product KEY --show-bin-path)/KEY"

step "3/6  Assembling KEY.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/engine"
cp "$BIN" "$APP/Contents/MacOS/KEY"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>KEY</string>
  <key>CFBundleDisplayName</key><string>KEY</string>
  <key>CFBundleIdentifier</key><string>dev.key.mac</string>
  <key>CFBundleExecutable</key><string>KEY</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSSupportsAutomaticTermination</key><false/>
  <key>NSLocalNetworkUsageDescription</key><string>Phone Link lets your phone follow and steer missions over your local network.</string>
  <key>NSHumanReadableCopyright</key><string>MIT License</string>
</dict>
</plist>
PLIST

# The icon, from build/icon.png
ICONSET="$(mktemp -d)/AppIcon.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$ROOT/build/icon.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$ROOT/build/icon.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

step "4/6  Adding the engine"
ENGINE="$APP/Contents/Resources/engine"
cp "$ROOT/dist/engine/"*.mjs "$ENGINE/"

# The phone remote's page (served by Phone Link)
mkdir -p "$ENGINE/remote"
for f in remote.html manifest.webmanifest remote-icon.png; do
  [[ -f "$ROOT/dist/renderer/$f" ]] && cp "$ROOT/dist/renderer/$f" "$ENGINE/remote/"
done
cp -R "$ROOT/dist/renderer/assets" "$ENGINE/remote/assets"

# Production dependencies only (the agent SDKs)
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$ENGINE/"
(cd "$ENGINE" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
rm -f "$ENGINE/package-lock.json"

step "5/6  Embedding Node.js"
if [[ -z "${NODE_BIN:-}" ]]; then
  NODE_VERSION="$(node -v)"
  NODE_ARCH="$([[ "$ARCH" == "arm64" ]] && echo arm64 || echo x64)"
  CACHE="$HERE/.build/node-cache"
  DIR="node-$NODE_VERSION-darwin-$NODE_ARCH"
  if [[ ! -x "$CACHE/$DIR/bin/node" ]]; then
    mkdir -p "$CACHE"
    echo "Downloading Node.js $NODE_VERSION ($NODE_ARCH) from nodejs.org…"
    curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$DIR.tar.gz" | tar -xz -C "$CACHE"
  fi
  NODE_BIN="$CACHE/$DIR/bin/node"
fi
# Homebrew's node links to other Homebrew libraries, so it won't run from inside the app.
if otool -L "$NODE_BIN" | grep -qE '/opt/homebrew|/usr/local/(opt|Cellar)'; then
  echo "NODE_BIN ($NODE_BIN) depends on Homebrew libraries. Use the official build from nodejs.org." >&2
  exit 1
fi
cp "$NODE_BIN" "$ENGINE/node"
chmod +x "$ENGINE/node"

step "6/6  Signing"
ENTITLEMENTS="$(mktemp)"
cat > "$ENTITLEMENTS" <<'ENT'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <!-- Node.js compiles JavaScript at run time and loads the SDKs' native modules. -->
  <key>com.apple.security.cs.allow-jit</key><true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
  <key>com.apple.security.cs.disable-library-validation</key><true/>
</dict>
</plist>
ENT
if [[ -n "${SIGN_IDENTITY:-}" ]]; then
  # Inside out: native modules and executables first, then the app.
  find "$ENGINE" -type f \( -name '*.node' -o -name '*.dylib' -o -perm -111 \) -print0 |
    while IFS= read -r -d '' f; do
      file -b "$f" | grep -q 'Mach-O' || continue
      codesign --force --timestamp --options runtime --entitlements "$ENTITLEMENTS" --sign "$SIGN_IDENTITY" "$f"
    done
  codesign --force --timestamp --options runtime --entitlements "$ENTITLEMENTS" --sign "$SIGN_IDENTITY" "$APP"
  echo "Signed with $SIGN_IDENTITY. Notarize with: xcrun notarytool submit … --wait"
else
  codesign --force --deep --sign - "$APP"
  echo "Signed ad hoc (fine on this Mac; other Macs need a Developer ID signature)."
fi

if [[ $ZIP == 1 ]]; then
  # "-native" keeps it apart from the Electron build's KEY-<version>-mac-<arch>.dmg in a release.
  ditto -c -k --keepParent "$APP" "$OUT/KEY-$VERSION-mac-$ARCH-native.zip"
  echo "Zipped: $OUT/KEY-$VERSION-mac-$ARCH-native.zip"
fi

printf '\n\033[1mDone:\033[0m %s\n' "$APP"
