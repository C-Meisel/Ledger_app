#!/bin/zsh
# Build Ledger.app: a tiny macOS app bundle that runs desktop.py from THIS folder.
# Re-run it if you move the project folder.   Usage: ./make_app.sh [destination-dir]
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="$HERE/../.venv/bin/python"
[[ -x "$PY" ]] || PY="$HERE/.venv/bin/python"
[[ -x "$PY" ]] || { echo "No virtualenv found next to $HERE (expected ../.venv or ./.venv)"; exit 1; }
PY="$(cd "$(dirname "$PY")" && pwd)/python"
DEST="${1:-$HERE}"
APP="$DEST/Ledger.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Ledger</string>
  <key>CFBundleDisplayName</key><string>Ledger</string>
  <key>CFBundleIdentifier</key><string>local.ledger.app</string>
  <key>CFBundleVersion</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>Ledger</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
# App icon (River v3 wide, from Icon_design.pptx): Finder and the Dock read it from Resources.
[[ -f "$HERE/AppIcon.icns" ]] && cp "$HERE/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
# The log goes to ~/Library/Logs: launches failed silently when it was written inside ~/Documents.
cat > "$APP/Contents/MacOS/Ledger" <<LAUNCH
#!/bin/zsh
LOG="\$HOME/Library/Logs/Ledger.log"
echo "\$(date) launcher start" >> "\$LOG"
cd "$HERE" 2>>"\$LOG" || { echo "\$(date) cd failed" >> "\$LOG"; exit 1; }
exec "$PY" "$HERE/desktop.py" >> "\$LOG" 2>&1
LAUNCH
chmod +x "$APP/Contents/MacOS/Ledger"
echo "Built $APP"
