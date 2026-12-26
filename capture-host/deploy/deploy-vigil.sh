#!/usr/bin/env bash
# tepna-capture — deploy/deploy-vigil.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# Tepna Vigil — one-shot deploy for a fresh Ubuntu Server box. Idempotent; safe to re-run.
# Run ON THE BOX as the `vigil` user:  bash deploy-vigil.sh
set -euo pipefail

REPO=https://github.com/Plantucha/Tepna.git
DEST="${TEPNA_DEPLOY_DEST:-/opt/tepna}"   # the overrides are for the tests
DATA="${TEPNA_DEPLOY_DATA:-/srv/tepna}"
CHRONY="${TEPNA_DEPLOY_CHRONY:-/etc/chrony}"
NTP_SERVER=192.168.0.123

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
stop() { echo "   ✗ $1 FAILED — stopped here; nothing after this step was done" >&2; exit 1; }
FAILED=()   # steps that failed and do not stop the deploy; the last lines name them and the exit code is 1

say "1/8  packages"
sudo apt-get update -qq
sudo apt-get install -y -qq bluez python3-venv python3-pip git rsync chrony

say "2/8  code -> $DEST"
sudo mkdir -p "$DEST"; sudo chown "$USER:$USER" "$DEST"
# One line for each command: `set -e` does not see a failure in the middle of `a && b && c`, and the deploy
# then went on with the old code.
if [ -d "$DEST/.git" ]; then
  git -C "$DEST" fetch -q origin || stop "git fetch"
  git -C "$DEST" checkout -q main || stop "git checkout main"
  git -C "$DEST" pull -q --ff-only || stop "git pull"
else git clone -q "$REPO" "$DEST" || stop "git clone"; fi
echo "   at $(git -C "$DEST" rev-parse --short HEAD)"

say "2b/8  serve the CURRENT bundles"
# The served directory is a COPY, and until 2026-07-26 nothing refreshed it — it was populated by
# hand once and drifted a full day behind. Syncing here means a deploy can never leave the phone
# loading an app that opens, renders and computes with last week's DSP.
bash "$DEST/capture-host/deploy/sync-apps.sh" ||
  { echo "   ✗ bundle sync failed (see above)"; FAILED+=("2b bundle sync"); }

say "2c/8  /etc must match the repo"
# Three files are copied by hand into system directories and nothing compared them again. On
# 2026-07-26 the installed udev rule was TWO fixes behind and a hot-plugged adapter spent the evening
# unprotected — with `systemctl status` green the whole time, because the file was present and only
# its CONTENT was old. MANAGED files are installed; the site-templated unit is only reported, because
# the repo's copy names a user this box does not have and installing it would stop capture.
# `--install` exits 1 when it FOUND a stale file, also when it repaired it, so a second run gives the verdict.
# Exit 3 is a reload that failed. The second run is then red too: it reads the mark of the owed reload.
CHECK_ETC="$DEST/capture-host/deploy/check-system-files.sh"
ETC_RC=0
sudo bash "$DEST/capture-host/deploy/check-system-files.sh" --install || ETC_RC=$?
if [ "$ETC_RC" != 0 ] && ! bash "$CHECK_ETC"; then
  echo "   ✗ /etc install FAILED — the check of the system files is still red (see above)"; FAILED+=("2c /etc install")
fi
if [ "$ETC_RC" = 3 ]; then
  echo "   ✗ /etc reload FAILED — the new files are in place and not in use (see above)"; FAILED+=("2c /etc reload")
fi

say "3/8  python venv"
cd "$DEST/capture-host"
[ -d .venv ] || python3 -m venv .venv
./.venv/bin/pip install -q --upgrade pip
./.venv/bin/pip install -q -r requirements.txt
echo "   $(./.venv/bin/python -c 'import bleak,yaml,aiohttp;print("bleak+yaml+aiohttp OK")')"

say "4/8  data dirs"
sudo mkdir -p "$DATA/captures" "$DATA/app" /var/log/tepna
sudo chown -R "$USER:$USER" "$DATA" /var/log/tepna

say "5/8  USB autosuspend — drop any stale 50- rule, then arm BOTH radios now"
# ONE OWNER FOR THIS RULE: step 2c installs the tracked systemd/99-tepna-btdongle.rules, which covers
# both radios and more. Until 2026-11-08 this step ALSO wrote its own copy as 50-tepna-btdongle.rules,
# and that prefix loses: udev applies rules in lexical order, and Ubuntu's own
# /usr/lib/udev/rules.d/60-autosuspend.rules runs after a 50- file and sets power/control back to
# `auto`. The tracked file's own header tells the operator to delete that copy, so the deploy does it.
# A box deployed before 2026-11-08 still carries the losing file.
sudo rm -f /etc/udev/rules.d/50-tepna-btdongle.rules
sudo udevadm control --reload
sudo udevadm trigger --action=add --attr-match=idVendor=2357 || true
sudo udevadm trigger --action=add --attr-match=idVendor=8087 || true

say "6/8  chrony -> $NTP_SERVER"
# ONE FILE HOLDS OUR SERVERS: sources.d/tepna.sources, written by the helper behind the monitor's clock page.
# This step added the server to chrony.conf until 2026-12-26. chrony keeps the first entry of a server, so the
# line there made the monitor's poll time have no effect, and the monitor could not take the server away.
sudo systemctl restart chrony
old="$(awk -v s="$NTP_SERVER" '$1 == "server" && $2 == s { print FNR; exit }' "$CHRONY/chrony.conf" 2>/dev/null)" || old=""
if [ -n "$old" ]; then
  echo "   $CHRONY/chrony.conf line $old sets $NTP_SERVER, from an older deploy. The monitor cannot change it."
  echo "   Remove that line by hand, and then set the server on the clock page of the monitor."
elif [ -e "$CHRONY/sources.d/tepna.sources" ]; then
  echo "   $CHRONY/sources.d/tepna.sources exists — left alone, the monitor owns it"
else
  sudo sh "$DEST/capture-host/tepna-clock.sh" ntp 1024 "$NTP_SERVER" ||
    { echo "   ✗ the NTP server is not in effect (see above)"; FAILED+=("6 NTP server"); }
fi
sleep 2; chronyc -n tracking | sed -n '1,3p;/Root dispersion/p;/Leap/p' || true

say "7/8  config"
if [ -f config.yaml ]; then echo "   config.yaml exists — left alone"
else echo "   >>> copy the generated config.yaml here, then re-run <<<"; fi

say "8/8  facts you need"
echo "   adapters:"; hciconfig 2>/dev/null | grep -E '^hci|BD Address' | sed 's/^/     /' || echo "     (none — is the dongle plugged in?)"
echo "   USB BT devices:"; lsusb | grep -iE '2357|8087|bluetooth' | sed 's/^/     /' || true
for d in /sys/bus/usb/devices/*/; do
  if [ -f "$d/idVendor" ] && grep -qE '2357|8087' "$d/idVendor" 2>/dev/null; then
    echo "     $(basename "$d")  vendor=$(cat "$d/idVendor")  power/control=$(cat "$d/power/control" 2>/dev/null)"
    echo "       -> watchdog.usb_path: $(basename "$d")"
  fi
done
echo
echo "   timezone: $(timedatectl show -p Timezone --value)   synced: $(timedatectl show -p NTPSynchronized --value)"
echo "   free on $DATA: $(df -h --output=avail "$DATA" | tail -1 | tr -d ' ')"
echo
echo "NEXT: put config.yaml in $DEST/capture-host/, then smoke-test:"
echo "  cd $DEST/capture-host && ./.venv/bin/python capture.py --config config.yaml"
if [ ${#FAILED[@]} -gt 0 ]; then
  echo
  printf '✗ FAILED: %s\n' "${FAILED[@]}"
  exit 1
fi
