#!/bin/bash
# package-dmg.sh — wrap build/Lecture Planner.app in a distributable DMG with a
# "Drag to the Applications folder" background. Run scripts/build-app.sh first.
#
# Per the macOS-DMG lesson: Finder automation (osascript) is unreliable from scripts
# (error -1743), so the FIRST run pauses for a one-time manual Finder layout and saves
# the resulting .DS_Store as a template. Every later run reuses it — no manual step.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

APP_NAME="Lecture Planner"
BUILD="$ROOT/build"
BUNDLE="$BUILD/$APP_NAME.app"
DMG_OUT="$BUILD/$APP_NAME.dmg"
RW_DMG="$BUILD/$APP_NAME-rw.dmg"
BG_PNG="$BUILD/dmg_background.png"
TEMPLATE="$ROOT/Resources/dmg_template.ds_store"

[[ -d "$BUNDLE" ]] || { echo "Missing $BUNDLE — run scripts/build-app.sh first."; exit 1; }
mkdir -p "$ROOT/Resources"

# ── 1. Background PNG (pure stdlib; minimal bitmap font) ────────────────────────
BG_PNG="$BG_PNG" python3 - <<'PYEOF'
import struct, zlib, os
W, H = 540, 360
BG   = (245, 245, 247)
LINE = (210, 210, 212)
TEXT = (120, 120, 128)
GLYPHS = {
  ' ': 0, 'D':0b11100_10010_10001_10001_10001_10010_11100, 'r':0b00000_00000_10110_11001_10000_10000_10000,
  'a':0b00000_00000_01110_00001_01111_10001_01111, 'g':0b00000_00000_01111_10001_01111_00001_01110,
  't':0b01000_01000_11110_01000_01000_01001_00110, 'o':0b00000_00000_01110_10001_10001_10001_01110,
  'h':0b10000_10000_10110_11001_10001_10001_10001, 'e':0b00000_00000_01110_10001_11111_10000_01110,
  'A':0b00100_01010_10001_10001_11111_10001_10001, 'p':0b00000_00000_11110_10001_11110_10000_10000,
  'l':0b01100_00100_00100_00100_00100_00100_01110, 'i':0b00100_00000_01100_00100_00100_00100_01110,
  'c':0b00000_00000_01110_10000_10000_10000_01110, 'n':0b00000_00000_10110_11001_10001_10001_10001,
  's':0b00000_00000_01110_10000_01110_00001_11110, 'f':0b00110_01000_11110_01000_01000_01000_01000,
  'd':0b00001_00001_01101_10011_10001_10011_01101, 'F':0b11111_10000_11110_10000_10000_10000_10000,
  '→':0b00000_00100_00010_11111_00010_00100_00000,
}
def draw(text, x, y, px):
    for ch in text:
        b = GLYPHS.get(ch, 0)
        for row in range(7):
            for col in range(5):
                if b & (1 << (34 - row*5 - col)):
                    if 0 <= x+col < W and 0 <= y+row < H: px[y+row][x+col] = TEXT
        x += 6
px = [[BG]*W for _ in range(H)]
label = "Drag to the Applications folder  →"
draw(label, (W - len(label)*6)//2, 300, px)
def chunk(tag, d):
    c = tag + d
    return struct.pack('>I', len(d)) + c + struct.pack('>I', zlib.crc32(c) & 0xffffffff)
rows = b''.join(b'\x00' + b''.join(bytes(p) for p in row) for row in px)
with open(os.environ['BG_PNG'], 'wb') as f:
    f.write(b'\x89PNG\r\n\x1a\n')
    f.write(chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 2, 0, 0, 0)))
    f.write(chunk(b'IDAT', zlib.compress(rows, 9)))
    f.write(chunk(b'IEND', b''))
print("Background image written.")
PYEOF

# ── 2. Create + mount RW DMG ────────────────────────────────────────────────────
rm -f "$RW_DMG" "$DMG_OUT"
hdiutil create -volname "$APP_NAME" -size 600m -fs "HFS+" -ov "$RW_DMG" >/dev/null
MOUNT_DIR="$(mktemp -d)"
hdiutil attach "$RW_DMG" -mountpoint "$MOUNT_DIR" -noautoopen -quiet

# ── 3. Populate ─────────────────────────────────────────────────────────────────
ditto "$BUNDLE" "$MOUNT_DIR/$APP_NAME.app"
ln -s /Applications "$MOUNT_DIR/Applications"
mkdir -p "$MOUNT_DIR/.background"
cp "$BG_PNG" "$MOUNT_DIR/.background/background.png"
chflags hidden "$MOUNT_DIR/.background"

# ── 4. Finder layout (.DS_Store) ──────────────────────────────────────────────────
if [[ -f "$TEMPLATE" ]]; then
  cp "$TEMPLATE" "$MOUNT_DIR/.DS_Store"
  echo "Finder layout applied from template ✓"
else
  echo ""
  echo "First-time layout setup — opening DMG in Finder…"
  open "$MOUNT_DIR"
  cat <<'STEPS'

In the Finder window that opened:
  1. Cmd+J (View Options) → Icon size ~100, Background: Picture
     → choose .background/background.png  (Cmd+Shift+. shows hidden files)
  2. Drag the app icon to the left, the Applications alias to the right
  3. Resize the window to frame the background, then close View Options
STEPS
  read -rp "Press Enter when the layout looks right… "
  if [[ -f "$MOUNT_DIR/.DS_Store" ]]; then
    cp "$MOUNT_DIR/.DS_Store" "$TEMPLATE"
    echo "Template saved → Resources/dmg_template.ds_store (git-track it; future runs are automatic)"
  else
    echo "WARNING: Finder did not write .DS_Store — background will not appear."
  fi
fi

# ── 5. Detach by device node (more reliable than mountpoint) ───────────────────────
DEV=$(diskutil info "$MOUNT_DIR" 2>/dev/null | awk '/Device Node/{print $3}' | head -1)
hdiutil detach "${DEV:-$MOUNT_DIR}" -quiet

# ── 6. Convert to compressed read-only DMG ─────────────────────────────────────────
hdiutil convert "$RW_DMG" -format UDZO -o "$DMG_OUT" >/dev/null
rm -f "$RW_DMG"

echo ""
echo "Done: build/$APP_NAME.dmg  ($(du -sh "$DMG_OUT" | cut -f1))"
echo "Recipients: right-click → Open on first launch (unsigned, no Developer ID)."
