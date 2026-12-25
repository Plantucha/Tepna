#!/usr/bin/env bash
# tepna-capture — deploy/enable-restart-control.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# Let a deploy finish itself — restart the capture daemon WITHOUT an interactive password,
# and without opening a root hole.
#   sudo bash enable-restart-control.sh
#
# WHY. `git pull` only puts new code on disk; the running daemon keeps serving the old build until
# something restarts it, and `vigil` cannot call systemctl. On 2026-07-30 the box therefore sat on
# `63a0703` with the fixes present but not running, because the restart wanted a password nobody was
# awake to type. A capture box that cannot complete its own deploy runs stale code all night.
#
# Deliberately a SEPARATE sudoers file from /etc/sudoers.d/tepna: that one is written whole by
# enable-clock-control.sh, so appending here would be clobbered the next time it runs.
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo: sudo bash $0"; exit 1; }
SRC="${TEPNA_SRC:-/opt/tepna/capture-host}"   # test seam (tests/test_deploy_installers_run.py); `sudo` drops it
DST=/usr/local/lib/tepna          # helper_path.SYSTEM_DIRS[0] — preferred over the in-repo copy
USER_=vigil
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

say "1/3  deploy the helpers root-owned"
# THE WHOLE POINT, same as enable-clock-control.sh: a NOPASSWD grant must name a file the granted user
# CANNOT rewrite. The in-repo copy is vigil-owned, so granting sudo on it would let anything running as
# vigil — a compromised browser tab, a bad pip install, the unauthenticated web API — replace the script
# and get passwordless root. Root-owned 0755 under /usr/local/lib/tepna is the only safe target.
# tepna-sysfiles.sh is the drift installer (owner ruling 2026-10-12): it installs from GitHub, never from
# this checkout. tepna-usbreset.sh is the USB re-bind of the watchdog, tepna-btmon.sh the HCI recording,
# and tepna-cpap-wifi.sh the join of the CPAP card. Until 2026-12 no installer granted those three, so a new
# box had none of them. ALL OF THEM ARE CHECKED BEFORE THE FIRST ONE IS INSTALLED.
HELPERS=(tepna-restart.sh tepna-sysfiles.sh tepna-usbreset.sh tepna-btmon.sh tepna-cpap-wifi.sh)
for h in "${HELPERS[@]}"; do
  [ -f "$SRC/$h" ] || { echo "  ✗ $SRC/$h missing — pull the repo first"; exit 1; }
done
for h in "${HELPERS[@]}"; do
  install -D -o root -g root -m 0755 "$SRC/$h" "$DST/$h" || { echo "  ✗ could not install $DST/$h"; exit 1; }
  echo "  ✓ $DST/$h  $(stat -c'%U:%G %a' "$DST/$h")"
done

say "2/3  scoped sudoers grant (validated before install)"
# NOT `NOPASSWD: /usr/bin/systemctl`. That would hand vigil every unit on the box, including the ability
# to mask the services that constrain it. Each helper takes a fixed verb, so the blast radius is exactly
# what its verbs do. One line for each name, never the folder: a wildcard also grants a file that nobody
# reviewed.
TMP=$(mktemp)
cat > "$TMP" <<RULES
# Tepna Vigil — ONLY these helpers. Root-owned, non-writable by $USER_.
$USER_ ALL=(root) NOPASSWD: $DST/tepna-restart.sh
# Install drifted MANAGED /etc + helper files from GitHub main (never from the checkout).
$USER_ ALL=(root) NOPASSWD: $DST/tepna-sysfiles.sh
# The USB re-bind of a wedged adapter, the HCI recording, and the Wi-Fi join of the CPAP card.
$USER_ ALL=(root) NOPASSWD: $DST/tepna-usbreset.sh
$USER_ ALL=(root) NOPASSWD: $DST/tepna-btmon.sh
$USER_ ALL=(root) NOPASSWD: $DST/tepna-cpap-wifi.sh
RULES
if visudo -cqf "$TMP"; then
  install -o root -g root -m 0440 "$TMP" /etc/sudoers.d/tepna-restart || { echo "  ✗ could not install the grant"; rm -f "$TMP"; exit 1; }
  echo "  ✓ /etc/sudoers.d/tepna-restart installed and syntax-valid"
else
  echo "  ✗ sudoers syntax INVALID — not installed (nothing changed)"; rm -f "$TMP"; exit 1
fi
rm -f "$TMP"

# NoNewPrivileges must already be off for sudo to work at all from the daemon's own context; that is
# enable-clock-control.sh's doing and is NOT re-applied here. This grant is for the SHELL path (a deploy
# script, an ssh one-liner), which is unaffected by the unit's setting.

say "3/3  verify"
echo "  helper owner  : $(stat -c'%U:%G %a' "$DST/tepna-restart.sh")"
echo "  sudo -n status: $(sudo -u $USER_ sudo -n $DST/tepna-restart.sh status 2>&1 | head -1)"
echo "  sudo -n drift : $(sudo -u $USER_ sudo -n $DST/tepna-sysfiles.sh check 2>&1 | tail -1)"
echo
echo "  a deploy can now finish itself:"
echo "    ssh $USER_@<box> 'cd /opt/tepna && git pull --ff-only && sudo -n $DST/tepna-restart.sh restart'"
