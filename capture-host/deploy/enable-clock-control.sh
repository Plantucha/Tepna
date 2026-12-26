#!/usr/bin/env bash
# tepna-capture — deploy/enable-clock-control.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# Option B — let the monitor set the clock/NTP again, WITHOUT opening a root hole.
#   sudo bash enable-clock-control.sh [--during-recording]
#
# IT RESTARTS THE CAPTURE DAEMON, so it asks first whether that costs a recording. deploy/seal_guard.py
# answers, the same guard as enable-night-seal.sh. Only its exit 0 is a quiet box: a tree it cannot read
# counts as a recording. --during-recording goes on in spite of the answer, for a box with no night yet.
#
# Exit 0 = the daemon runs with the new settings · 1 = a step failed, or the daemon is not active after
# the restart · 2 = usage · 5 = a recording is in progress, or its state is unknown (nothing changed).
#
# Test seams (tests/test_deploy_installers_run.py): TEPNA_SRC, TEPNA_ETC_SYSTEMD. `sudo` drops both.
set -uo pipefail
FORCE=0
for a in "$@"; do
  case "$a" in
    --during-recording) FORCE=1 ;;
    *) echo "usage: sudo bash $0 [--during-recording]"; exit 2 ;;
  esac
done
[ "$(id -u)" = 0 ] || { echo "run with sudo: sudo bash $0"; exit 1; }
SRC="${TEPNA_SRC:-/opt/tepna/capture-host}"
UNIT_DIR="${TEPNA_ETC_SYSTEMD:-/etc/systemd/system}/tepna-capture.service.d"
CAPTURES=/srv/tepna/captures
GUARD_MIN=15
DST=/usr/local/lib/tepna          # helper_path.SYSTEM_DIRS[0] — checked BEFORE the in-repo copy
USER_=vigil
UPLINK_DIR=/var/lib/tepna-uplink                    # tepna-wifi.sh and the drop-in below name it too
OLD_UPLINK_CONF=/srv/tepna/run/tepna-uplink.conf
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

say "0/4  the recording guard"
sudo -u "$USER_" "$SRC/.venv/bin/python" "$SRC/deploy/seal_guard.py" "$CAPTURES" "$GUARD_MIN" "$SRC/config.yaml"; rc=$?
if [ "$rc" != 0 ]; then
  if [ "$FORCE" = 1 ]; then
    echo "  ⚠ the guard gave exit $rc, and --during-recording goes on. The restart below ends each open recording."
  else
    [ "$rc" = 4 ] || echo "  ✗ The guard could not prove that the box is quiet (exit $rc)."
    echo "    A restart now would cost a recording. Nothing was changed. Run it again after the night closes."
    exit 5
  fi
fi

say "1/4  deploy the helpers root-owned"
# THE WHOLE POINT. A NOPASSWD grant must name a file the granted user CANNOT rewrite. The in-repo copy is
# vigil-owned and group-writable, so granting sudo on it would let anything running as vigil — a
# compromised browser tab, a bad pip package, the unauthenticated web API — overwrite the script and get
# instant passwordless root. Root-owned 0755 under /usr/local/lib/tepna is the only safe target, and
# helper_path.resolve() prefers it automatically.
for h in tepna-clock.sh tepna-rssi.sh tepna-btreset.sh tepna-wifi.sh; do
  [ -f "$SRC/$h" ] || { echo "  skip $h (not in repo)"; continue; }
  install -D -o root -g root -m 0755 "$SRC/$h" "$DST/$h" || { echo "  ✗ could not install $DST/$h"; exit 1; }
  echo "  ✓ $DST/$h  $(stat -c'%U:%G %a' "$DST/$h")"
done
# The folder in which tepna-wifi.sh writes the config of its supplicant. Only root can write it, and only
# root can write its parent. The helper runs in the sandbox of the daemon, so it cannot make it itself.
install -d -o root -g root -m 0700 "$UPLINK_DIR" || { echo "  ✗ could not make $UPLINK_DIR"; exit 1; }
echo "  ✓ $UPLINK_DIR  root:root 700"
# Until 2026-12-25 that config was here, and it can hold a Wi-Fi key. The service user owns this folder, so
# the service user removes it.
sudo -u "$USER_" rm -f "$OLD_UPLINK_CONF" || echo "  ⚠ could not remove $OLD_UPLINK_CONF: it can hold a Wi-Fi key"

say "2/4  scoped sudoers grant (validated before install)"
TMP=$(mktemp)
cat > "$TMP" <<RULES
# Tepna Vigil — the monitor's clock/NTP + RSSI helpers, and the watchdog's last recovery rung. ONLY
# these. Root-owned, non-writable by $USER_.
$USER_ ALL=(root) NOPASSWD: $DST/tepna-clock.sh
$USER_ ALL=(root) NOPASSWD: $DST/tepna-rssi.sh
$USER_ ALL=(root) NOPASSWD: $DST/tepna-btreset.sh
# The Wi-Fi UPLINK helper (scan/join/leave/status). Listed explicitly rather than relying on a
# wildcard, because THIS FILE REWRITES THE WHOLE GRANT: anything not named here is removed the
# next time this script runs, and a helper that works until someone re-runs the installer is
# worse than one that never worked.
$USER_ ALL=(root) NOPASSWD: $DST/tepna-wifi.sh
RULES
if visudo -cqf "$TMP"; then
  install -o root -g root -m 0440 "$TMP" /etc/sudoers.d/tepna || { echo "  ✗ could not install the grant"; rm -f "$TMP"; exit 1; }
  echo "  ✓ /etc/sudoers.d/tepna installed and syntax-valid"
else
  echo "  ✗ sudoers syntax INVALID — not installed (nothing changed)"; rm -f "$TMP"; exit 1
fi
rm -f "$TMP"

say "3/4  allow the daemon to escalate to those helpers"
# NoNewPrivileges=yes makes sudo structurally impossible, so it has to go for the clock buttons to work.
# Everything else stays: ProtectSystem=strict, ProtectHome, the ReadWritePaths allowlist. The blast
# radius is now exactly the root-owned scripts that the two grants name, not "root".
mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/clock-control.conf" <<'DROPIN'
[Service]
# Option B (2026-07-25): the monitor's Save&apply / Sync now / Set timezone call tepna-clock.sh under
# sudo, which NoNewPrivileges forbids outright. Relaxed here rather than in the unit so re-running
# install-services.sh cannot silently revert it. Paired with /etc/sudoers.d/tepna, which scopes the
# grant to two root-owned, non-user-writable helpers.
NoNewPrivileges=no
# ⚠️ AND THE THREE PATHS THE UNIT FILE SAID WERE HERE AND WERE NOT (found 2026-08-30).
# tepna-capture.service's own comment describes this drop-in as containing exactly this line, and
# explains why: ProtectSystem=strict mounts the whole hierarchy read-only and sudo'd children inherit
# it, so /etc/chrony blocks writing the servers and /run/chrony blocks chronyc from creating the reply
# socket it needs to talk to chronyd AT ALL. Only NoNewPrivileges was ever written, so Sync now failed
# with "chronyc could not be reached — is chronyd running?" on a box where chronyd was running fine and
# NTPSynchronized was already yes. The prose was right; the script did not implement it.
# The `-` prefix makes each path optional, so a box without chrony still starts.
# The last path is the folder of tepna-wifi.sh, made in step 1. The service user owns each path of the unit
# itself, and root must not start a supplicant on a config that this user can exchange.
ReadWritePaths=-/etc/chrony -/etc/systemd/timesyncd.conf.d -/run/chrony -/var/lib/tepna-uplink
DROPIN
wrote=$?
[ "$wrote" = 0 ] || { echo "  ✗ could not write $UNIT_DIR/clock-control.conf — the daemon was not restarted"; exit 1; }
systemctl daemon-reload || { echo "  ✗ daemon-reload failed — the daemon was not restarted"; exit 1; }
systemctl restart tepna-capture; restarted=$?
sleep 5
state="$(systemctl is-active tepna-capture 2>/dev/null)"
if [ "$restarted" != 0 ] || [ "$state" != active ]; then
  echo "  ✗ tepna-capture is '${state:-unknown}' after the restart (exit $restarted). THE BOX IS NOT RECORDING."
  echo "    Read: journalctl -u tepna-capture -n 50"
  exit 1
fi

say "4/4  verify"
echo "  unit           : $state / NoNewPrivileges=$(systemctl show tepna-capture -p NoNewPrivileges --value)"
echo "  helper resolved: $(sudo -u $USER_ "$SRC/.venv/bin/python" -c "import sys;sys.path.insert(0,'$SRC');import helper_path as h;p=h.resolve('tepna-clock.sh');print(p,'| safely-owned:',h.is_safely_owned(p))" 2>/dev/null)"
# shellcheck disable=SC2016  # the backticks are PROSE — Markdown-style emphasis inside a message we
# print, not a command substitution we forgot to escape. Single quotes are exactly right here.
echo "  sudo -n works  : $(sudo -u $USER_ sudo -n $DST/tepna-clock.sh status >/dev/null 2>&1 && echo yes || echo 'no (check the helper accepts `status`)')"
code=$(curl -s -o /tmp/cs.json -w '%{http_code}' --max-time 20 -X POST http://127.0.0.1:8760/api/clock/sync)
echo "  POST /api/clock/sync -> HTTP $code"
echo "  response: $(head -c 200 /tmp/cs.json)"
