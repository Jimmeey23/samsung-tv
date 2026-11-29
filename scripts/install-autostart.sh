#!/bin/bash
# Installs a macOS LaunchAgent so the remote server starts at login and restarts if it crashes.
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"
PORT="${PORT:-8090}"
APP_URL="${APP_URL:-https://samsung-tv-remote-chi.vercel.app}"
NGROK="$(command -v ngrok || true)"
LABEL="com.samsung-remote"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DIR/server.js</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict><key>PORT</key><string>$PORT</string><key>APP_URL</key><string>$APP_URL</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/samsung-remote.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/samsung-remote.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && sleep 2 || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
# Optional internet tunnel (ngrok). Set NGROK_DOMAIN to your free static ngrok domain for a stable URL.
if [ -n "$NGROK" ]; then
  NPLIST="$HOME/Library/LaunchAgents/$LABEL.ngrok.plist"
  URLARG=""; [ -n "$NGROK_DOMAIN" ] && URLARG="<string>--url=$NGROK_DOMAIN</string>"
  cat > "$NPLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL.ngrok</string>
  <key>ProgramArguments</key><array><string>$NGROK</string><string>http</string><string>$PORT</string>$URLARG<string>--log=stdout</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/samsung-remote-ngrok.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/samsung-remote-ngrok.log</string>
</dict></plist>
PL
  launchctl bootout "gui/$(id -u)/$LABEL.ngrok" 2>/dev/null && sleep 2 || true
  launchctl bootstrap "gui/$(id -u)" "$NPLIST"
  echo "ngrok tunnel installed."
fi
echo "Installed. Server runs on port $PORT at login. Logs: ~/Library/Logs/samsung-remote.log"
echo "Uninstall: launchctl bootout gui/\$(id -u)/$LABEL && rm $PLIST"
