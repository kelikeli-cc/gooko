#!/bin/bash
# Installs the Gooko server as a user LaunchAgent: starts at login, restarts after a crash, drains on stop.
# Usage: scripts/launchd.sh [install|uninstall|restart|status|logs]
# Optional settings in ~/.gooko/server/gooko.env (KEY=value lines), e.g. GOOKO_REQUIRE_MOUNT=/Users/me/Code when the
# code lives on an external volume, GOOKO_MAX_RUNNING_SESSIONS=3, GOOKO_IDLE_MINUTES=30.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
IDENTITY="$REPO/apps/desktop/electron/identity.json"
LABEL="$(/usr/bin/plutil -extract launchdLabel raw "$IDENTITY")"
APP_ID="$(/usr/bin/plutil -extract appId raw "$IDENTITY")"
SERVER_APP_ID="$(/usr/bin/plutil -extract serverAppId raw "$IDENTITY")"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
STATE="${GOOKO_HOME:-$HOME/.gooko}/server"
LOG="$STATE/logs/gooko.log"
DOMAIN="gui/$(id -u)"
SOURCE_HELPER_APP="${GOOKO_SERVER_HELPER_APP:-/Applications/Gooko.app/Contents/Helpers/Gooko Server.app}"
INSTALLED_HELPER_APP="$STATE/Gooko Server.app"
INSTALLED_LAUNCHER="$INSTALLED_HELPER_APP/Contents/MacOS/gooko-server"

# launchd starts with a bare PATH: a fixed one (FALLBACK_PATH in src/login-path.ts); the server adds the login shell's
# when it starts, so a tool installed later is found after a restart.
SERVICE_PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  printf '%s' "$s"
}

# The service's label is this Mac's one: with a HOME that is not this account's own (a test's), the real launchctl would
# swap the running server for a plist that is about to be deleted. Only a stand-in launchctl may be used then.
own_launchd_only() {
  local real_home found
  real_home="$(/usr/bin/id -P 2>/dev/null | cut -d: -f9 || true)"
  found="$(command -v launchctl 2>/dev/null || true)"
  if [ -n "$real_home" ] && [ ! "$HOME" -ef "$real_home" ] && [ -n "$found" ] && [ "$found" -ef /bin/launchctl ]; then
    echo "error: HOME is $HOME, not this account's $real_home; refusing to change the real $LABEL service" >&2
    exit 1
  fi
}

# Stops a service and waits until launchd has let it go: bootout returns before the old process is gone (up to
# ExitTimeOut 180s), and a new one cannot be bootstrapped (or take the port) until then.
stop_label() {
  local label="$1"
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  for _ in $(seq 1 190); do launchctl print "$DOMAIN/$label" >/dev/null 2>&1 || break; sleep 1; done
  if launchctl print "$DOMAIN/$label" >/dev/null 2>&1; then
    echo "error: previous $label service did not exit within 190s" >&2
    exit 1
  fi
}

# Held while the service is swapped or removed (src/lock.ts's lock, as the app's install takes it): no update starts
# meanwhile, and the app (apps/desktop/electron/server-install.ts) does not load the old service back in the middle.
hold_update_lock() {
  mkdir -p "$STATE/update"
  exec 9>>"$STATE/update/update.lock"
  if ! /usr/bin/lockf -s -t 0 9; then
    echo "error: an update or another install is running; try again once it is done" >&2
    exit 1
  fi
}

STAGED_HELPER=""
BACKUP_HELPER=""
PLIST_TMP=""

install() {
  local node launcher_bin="" program_args_xml extra_xml=""
  own_launchd_only
  hold_update_lock
  node="$(cd "$REPO" && mise which node 2>/dev/null || command -v node)"
  mkdir -p "$STATE/logs" "$(dirname "$PLIST")"
  PLIST_TMP="${PLIST}.tmp.$$"
  trap '[ -n "${STAGED_HELPER:-}" ] && rm -rf "$STAGED_HELPER" 2>/dev/null || true; [ -n "${PLIST_TMP:-}" ] && rm -f "$PLIST_TMP" 2>/dev/null || true' EXIT

  # Copy Gooko Server.app into $STATE so desktop self-updates (which replace and delete /Applications/Gooko.app)
  # never unlink the running server helper's on-disk bundle and break macOS TCC attribution.
  if [ -n "${GOOKO_SERVER_LAUNCHER:-}" ]; then
    if [ -f "$GOOKO_SERVER_LAUNCHER" ] && [ -x "$GOOKO_SERVER_LAUNCHER" ]; then
      launcher_bin="$GOOKO_SERVER_LAUNCHER"
    fi
  elif [ -f "$SOURCE_HELPER_APP/Contents/MacOS/gooko-server" ] && [ -x "$SOURCE_HELPER_APP/Contents/MacOS/gooko-server" ]; then
    STAGED_HELPER="$STATE/Gooko Server.app.staging.$$"
    rm -rf "$STAGED_HELPER"
    /usr/bin/ditto "$SOURCE_HELPER_APP" "$STAGED_HELPER"
    if [ ! -f "$STAGED_HELPER/Contents/MacOS/gooko-server" ] || [ ! -x "$STAGED_HELPER/Contents/MacOS/gooko-server" ]; then
      echo "error: copied helper is missing executable gooko-server binary" >&2
      exit 1
    fi
    if [ -d "$STAGED_HELPER/Contents/_CodeSignature" ]; then
      /usr/bin/codesign --verify --deep --strict "$STAGED_HELPER"
    fi
    /usr/bin/xattr -dr com.apple.quarantine "$STAGED_HELPER" 2>/dev/null || true
    launcher_bin="$INSTALLED_LAUNCHER"
  elif [ -f "$INSTALLED_LAUNCHER" ] && [ -x "$INSTALLED_LAUNCHER" ]; then
    echo "note: $SOURCE_HELPER_APP not found; keeping existing $INSTALLED_HELPER_APP" >&2
    launcher_bin="$INSTALLED_LAUNCHER"
  fi

  if [ -n "$launcher_bin" ]; then
    # Launch through the signed helper bundle so macOS TCC (App Management, Files & Folders, Login Items)
    # attributes the server and its child tools to Gooko instead of bare `node`.
    program_args_xml="    <string>$(xml_escape "$launcher_bin")</string>
    <string>$(xml_escape "$REPO")</string>
    <string>$(xml_escape "$STATE/gooko.env")</string>
    <string>$(xml_escape "$node")</string>
    <string>src/main.ts</string>"
    extra_xml="  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>$(xml_escape "$APP_ID")</string>
    <string>$(xml_escape "$SERVER_APP_ID")</string>
  </array>
  <key>ProcessType</key><string>Interactive</string>"
  else
    echo "note: ${GOOKO_SERVER_LAUNCHER:-$SOURCE_HELPER_APP/Contents/MacOS/gooko-server} not found; falling back to bash+node (install /Applications/Gooko.app then re-run install for Gooko TCC attribution)" >&2
    program_args_xml="    <string>/bin/bash</string>
    <string>-c</string>
    <string>if [ -f &quot;$(xml_escape "$STATE")/gooko.env&quot; ]; then set -a; . &quot;$(xml_escape "$STATE")/gooko.env&quot;; set +a; fi; if [ -n &quot;\${GOOKO_REQUIRE_MOUNT:-}&quot; ] &amp;&amp; ! mount | grep -q &quot; on \$GOOKO_REQUIRE_MOUNT (&quot;; then echo &quot;waiting for \$GOOKO_REQUIRE_MOUNT&quot; &gt;&amp;2; exit 1; fi; cd &quot;$(xml_escape "$REPO")&quot; &amp;&amp; exec &quot;$(xml_escape "$node")&quot; src/main.ts</string>"
  fi

  cat > "$PLIST_TMP" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <!-- Starts from the internal disk: when the code is on an external volume that is not mounted yet, it exits and
       launchd tries again (GOOKO_REQUIRE_MOUNT in gooko.env). -->
  <key>ProgramArguments</key>
  <array>
$program_args_xml
  </array>
$extra_xml
  <key>WorkingDirectory</key><string>$(xml_escape "$STATE")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$SERVICE_PATH</string>
    <key>HOME</key><string>$(xml_escape "$HOME")</string>
    <key>GOOKO_HOME</key><string>$(xml_escape "$(dirname "$STATE")")</string>
    <key>LANG</key><string>en_US.UTF-8</string>
    <key>LC_ALL</key><string>en_US.UTF-8</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <!-- On stop the server waits for setups (15 s) and lets running turns settle (120 s) before exiting. -->
  <key>ExitTimeOut</key><integer>180</integer>
  <key>StandardOutPath</key><string>$(xml_escape "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$LOG")</string>
</dict>
</plist>
PLIST_EOF
  chmod 644 "$PLIST_TMP"
  plutil -lint "$PLIST_TMP" >/dev/null
  stop_label "$LABEL"
  # Atomically swap the helper bundle only after the previous gooko-server process has fully exited.
  if [ -n "$STAGED_HELPER" ]; then
    BACKUP_HELPER="$STATE/Gooko Server.app.prev.$$"
    rm -rf "$BACKUP_HELPER"
    if [ -e "$INSTALLED_HELPER_APP" ]; then
      mv "$INSTALLED_HELPER_APP" "$BACKUP_HELPER"
    fi
    if ! mv "$STAGED_HELPER" "$INSTALLED_HELPER_APP"; then
      if [ -e "$BACKUP_HELPER" ]; then
        mv "$BACKUP_HELPER" "$INSTALLED_HELPER_APP" 2>/dev/null || true
      fi
      echo "error: failed to install $INSTALLED_HELPER_APP" >&2
      exit 1
    fi
    STAGED_HELPER=""
    rm -rf "$BACKUP_HELPER"
    BACKUP_HELPER=""
  fi
  mv "$PLIST_TMP" "$PLIST"
  PLIST_TMP=""
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "installed $LABEL; logs: $LOG"
}

case "${1:-install}" in
  install) install ;;
  uninstall)
    own_launchd_only
    hold_update_lock
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "removed $LABEL" ;;
  restart) own_launchd_only; launchctl kickstart -k "$DOMAIN/$LABEL" ;;
  status) launchctl print "$DOMAIN/$LABEL" | grep -E "^\s+(state|pid|last exit code|runs) =" ;;
  logs) tail -n "${2:-50}" "$LOG" ;;
  *) echo "usage: $0 [install|uninstall|restart|status|logs]" >&2; exit 2 ;;
esac
