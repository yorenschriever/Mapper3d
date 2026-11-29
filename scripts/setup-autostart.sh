#!/bin/zsh
set -e

MODE="${1:-both}"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_PATH="$(command -v node)"
UID_VALUE="$(id -u)"
LABEL="com.mapper3d.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/Mapper3D"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This setup script currently creates a macOS launch agent." >&2
  exit 1
fi
if [[ -z "$NODE_PATH" ]]; then
  echo "Node.js was not found in PATH." >&2
  exit 1
fi
if [[ "$MODE" == "http" ]]; then
  SERVER_ARGS="<string>--http</string>"
elif [[ "$MODE" == "https" ]]; then
  SERVER_ARGS="<string>--https</string>"
elif [[ "$MODE" == "both" ]]; then
  SERVER_ARGS=""
else
  echo "Usage: $0 [both|https|http]" >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_PATH</string>
    <string>$PROJECT_DIR/scripts/serve.js</string>
    $SERVER_ARGS
  </array>
  <key>WorkingDirectory</key>
  <string>$PROJECT_DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/server.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/server-error.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
</dict>
</plist>
EOF

launchctl bootout "gui/$UID_VALUE" "$PLIST" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$UID_VALUE" "$PLIST"

printf 'Mapper3D server installed and started for %s mode.\n' "$MODE"
printf 'Launch agent: %s\n' "$PLIST"
printf 'Logs: %s\n' "$LOG_DIR"
