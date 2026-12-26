#!/bin/bash
# build-app.sh — build a self-contained, universal (arm64+x64) "Lecture
# Planner.app". Output: build/Lecture Planner.app (ad-hoc signed;
# right-click → Open on other Macs).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Remove a directory robustly. Finder re-creates .DS_Store in any folder it has
# open, which races plain `rm -rf` ("Directory not empty"). Rename out of the live
# path first (atomic), then delete; retry to be safe.
robust_rm() {
  local t="$1"; [ -e "$t" ] || return 0
  local tmp="${t}.delete.$$"
  mv "$t" "$tmp" 2>/dev/null || tmp="$t"
  for _ in 1 2 3; do
    [ -e "$tmp" ] || break
    rm -rf "$tmp" 2>/dev/null || true
    [ -e "$tmp" ] && { find "$tmp" -name .DS_Store -delete 2>/dev/null || true; sleep 0.3; }
  done
  [ -e "$t" ] && { echo "Could not remove $t (close any Finder window showing it)"; return 1; } || return 0
}

APP_NAME="Lecture Planner"
BUNDLE_ID="com.lectureplanner.app"
# ARCH: "universal" (arm64+x64 in one .app, ~2x the size, runs anywhere),
# or "arm64" / "x64" for a single-slice build (roughly half the size).
# Override per run:  ARCH=arm64 npm run build:app
ARCH="${ARCH:-universal}"
BUILD="$ROOT/build"
DIST="$BUILD/dist"
mkdir -p "$BUILD"

# ── 1. Tooling ────────────────────────────────────────────────────────────────
if [ ! -x "$ROOT/node_modules/.bin/electron-packager" ]; then
  echo "Installing @electron/packager…"
  npm install --save-dev @electron/packager >/dev/null 2>&1
fi

# ── 2. Icons — the app icon and the .lecplan document-type icon, rasterized
#       straight from their SVG sources (Resources/icon-final.svg,
#       Resources/file-icon-final.svg) at each target size. sips re-renders
#       the vector per size rather than scaling up one raster — confirmed
#       crisper (sharper text edges) than upscaling a 512px base when
#       compared directly. ──────────────────────────────────────────────
echo "Generating icons…"
build_icns() {
  local svg="$1" out_icns="$2" iconset="$3"
  robust_rm "$iconset"; mkdir -p "$iconset"
  for s in 16 32 128 256 512; do
    sips -z $s $s -s format png "$svg" --out "$iconset/icon_${s}x${s}.png" >/dev/null
    sips -z $((s*2)) $((s*2)) -s format png "$svg" --out "$iconset/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$iconset" -o "$out_icns"
}
build_icns "$ROOT/Resources/icon-final.svg" "$BUILD/icon.icns" "$BUILD/icon.iconset"
build_icns "$ROOT/Resources/file-icon-final.svg" "$BUILD/file-icon.icns" "$BUILD/file-icon.iconset"

# ── 3. Package the .app (prunes devDeps; bundles express/sortablejs). Building
#       "universal" downloads both the arm64 and x64 Electron runtimes the
#       first time and merges them into one bundle — this step needs network
#       access and takes longer than a single-arch build. ───────────────────
echo "Packaging ($ARCH)… first run downloads both Electron runtimes."
robust_rm "$DIST"
npx --yes --package=@electron/packager electron-packager . "$APP_NAME" \
  --platform=darwin --arch="$ARCH" --out="$DIST" --overwrite \
  --app-bundle-id="$BUNDLE_ID" --app-version="$(node -p "require('./package.json').version")" \
  --icon="$BUILD/icon.icns" --prune=true --no-asar \
  --extend-info="$ROOT/electron/document-type.plist" \
  --ignore='(^/build($|/))' \
  --ignore='(^/scripts($|/))' \
  --ignore='(^/Resources($|/))' \
  --ignore='(^/\.git($|/))' \
  --ignore='(^/\.claude($|/))' \
  --ignore='(^/CLAUDE\.md$)' \
  --ignore='(^/work-log\.md$)' \
  --ignore='(^/next-steps\.md$)' \
  --ignore='(^/README\.md$)' \
  --ignore='(^/\.gitignore$)' \
  --ignore='(^/package-lock\.json$)' \
  --ignore='(^/grocery-populator($|/))' \
  --ignore='(^/examples($|/))'

SRC_APP="$DIST/$APP_NAME-darwin-$ARCH/$APP_NAME.app"

# electron-packager's --icon only sets the app's own CFBundleIconFile; the
# .lecplan document-type icon (electron/document-type.plist's
# CFBundleTypeIconFile) has no packager flag, so it's copied in by hand —
# must happen before signing, since codesign covers the whole bundle and a
# file added afterward would invalidate the signature.
cp "$BUILD/file-icon.icns" "$SRC_APP/Contents/Resources/file-icon.icns"

# ── 4. Ad-hoc sign (arm64 requires at least an ad-hoc signature to launch) ──────
echo "Ad-hoc signing…"
codesign --force --deep --sign - "$SRC_APP"

# ── 5. Place final .app where package-dmg.sh expects it ─────────────────────────
robust_rm "$BUILD/$APP_NAME.app"
# Move (not copy) the signed bundle out of the packager's staging dir, then
# drop the staging dir — otherwise a second full copy of the app stays on disk.
mv "$SRC_APP" "$BUILD/$APP_NAME.app"
robust_rm "$DIST"

# Packaging writes a fixed 1 Jan 1980 mtime; stamp the bundle (and contents) with
# the build time. mtime isn't part of the code signature, so this is safe post-sign.
find "$BUILD/$APP_NAME.app" -exec touch {} +

echo ""
echo "Done: build/$APP_NAME.app  ($(du -sh "$BUILD/$APP_NAME.app" | cut -f1))"
echo "Run it:  open \"build/$APP_NAME.app\""
