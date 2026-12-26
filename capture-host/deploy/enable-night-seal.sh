#!/usr/bin/env bash
# tepna-capture — deploy/enable-night-seal.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# TURN ON THE NIGHT SEAL on vigil — CAPTURE-NIGHT-SEAL-2026-09-21-BRIEF phase B, the owner's switch.
# The owner runs it in DAYTIME, with no device recording:
#   sudo bash enable-night-seal.sh             # edit the config, arm the audit timer, restart once
#   sudo bash enable-night-seal.sh --dry-run   # print what would change; write and restart nothing
#   sudo bash enable-night-seal.sh --restart   # restart even when the config was already on
#
# WHAT IT DOES, IN ORDER:
#   1. Pre-flight: the deployed code has the seal poller, the config and the venv python exist.
#   2. The recording guard: it REFUSES while any file under captures/ changed in the last 15 minutes.
#      A daemon restart in the middle of a recording costs that recording, so the script measures
#      file activity (diskguard.active_nights' own anchor), never the clock.
#   3. `seal.enabled: true` in config.yaml, through seal_config.py: a line edit inside the `seal:`
#      block, proven by a reload of both texts, with a dated backup. `research_consent` is left as
#      it is, or written as `null` (NOT ASKED) when absent. Kestrel #10270: ship with `null`; the
#      wording of the question is the owner's (brief §11 open item 2) and blocks nothing.
#   4. The nightly seal audit (brief §6): the same step as install-services.sh 1f, only the units.
#   5. ONE restart of tepna-capture.service. The daemon reads `seal:` at start, so the edit does
#      nothing until it restarts. ⚠️ And the edit and the restart must be ONE action: the monitor
#      re-emits config.yaml from its IN-MEMORY copy on every Settings save, so a save between the
#      edit and the restart would write `enabled: false` back.
#   6. Confirmation from the daemon's own log: `seal: ARMED` (exit 0) or `seal: REFUSED` (exit 6).
#      No line inside the wait is exit 7: a missing confirmation is not a pass.
#
# THE FIRST SEAL MAKES THE KEYS (sealbox.load_or_create_signing_key, brief §13 (1)). They go to
# <root>/keys (0600), never to the outbox, captures/ or a card. The card is written to
# <root>/card/<boxId>-card-k1.html, never beside the seals it opens. The owner opens it on any device and prints it.
#
# Exit 0 = armed · 1 = not root · 2 = usage · 3 = an input is absent · 4 = a step failed ·
# 5 = a recording is in progress (nothing changed) · 6 = the daemon REFUSED to arm · 7 = unconfirmed.
#
# Test seams (tests/test_night_seal_enable.py): TEPNA_ETC_SYSTEMD, TEPNA_SEAL_ROOT, TEPNA_SEAL_CONFIG,
# TEPNA_SEAL_PY, TEPNA_SEAL_CAPTURES, TEPNA_SEAL_AUDIT_DIR, TEPNA_SEAL_WAIT. Any one of them also
# stands in for root, so the suite runs the real script.
set -uo pipefail

DRY=0
FORCE_RESTART=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --restart) FORCE_RESTART=1 ;;
    *) echo "usage: sudo bash $0 [--dry-run] [--restart]"; exit 2 ;;
  esac
done

ROOT="${TEPNA_SEAL_ROOT:-/opt/tepna}"
APP="$ROOT/capture-host"
CONFIG="${TEPNA_SEAL_CONFIG:-$APP/config.yaml}"
PY="${TEPNA_SEAL_PY:-$APP/.venv/bin/python}"
CAPTURES="${TEPNA_SEAL_CAPTURES:-/srv/tepna/captures}"
AUDIT_DIR="${TEPNA_SEAL_AUDIT_DIR:-/srv/tepna/seal-audit}"
DST="${TEPNA_ETC_SYSTEMD:-/etc/systemd/system}"
WAIT="${TEPNA_SEAL_WAIT:-60}"
GUARD_MIN=15
UNIT=tepna-capture.service
WORD='seal: (ARMED|REFUSED|OFF)'      # the three answers of seal_poller to one start

SEAMED=0
[ -n "${TEPNA_ETC_SYSTEMD:-}${TEPNA_SEAL_ROOT:-}${TEPNA_SEAL_CONFIG:-}${TEPNA_SEAL_CAPTURES:-}${TEPNA_SEAL_AUDIT_DIR:-}" ] && SEAMED=1
if [ "$SEAMED" = 0 ] && [ "$(id -u)" != 0 ]; then echo "run with sudo: sudo bash $0"; exit 1; fi
OWN=(-m 0644)
[ "$SEAMED" = 0 ] && OWN=(-o root -g root -m 0644)
DIROWN=(-m 0750)
[ "$SEAMED" = 0 ] && DIROWN=(-o "${TEPNA_USER:-vigil}" -g "${TEPNA_USER:-vigil}" -m 0750)

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

say "1/6  pre-flight — every input, named when it is absent"
fail=0
for p in "$CONFIG" "$PY" "$APP/deploy/seal_config.py" "$APP/deploy/seal_guard.py" "$APP/sealbox.py" \
         "$APP/systemd/tepna-seal-audit.service" "$APP/systemd/tepna-seal-audit.timer" "$CAPTURES"; do
  if [ -e "$p" ]; then echo "  ✓ $p"; else echo "  ✗ ABSENT: $p"; fail=1; fi
done
if [ -e "$APP/capture.py" ] && grep -q '^async def seal_poller' "$APP/capture.py"; then
  echo "  ✓ the deployed capture.py carries seal_poller"
else
  echo "  ✗ ABSENT: seal_poller in $APP/capture.py — deploy the current code first"; fail=1
fi
[ "$fail" = 0 ] || { echo "  Nothing was changed."; exit 3; }

say "2/6  the recording guard — no DEVICE-CAPTURE file changed in the last ${GUARD_MIN} min"
# The old guard here was `find "$CAPTURES" -mindepth 2 -type f -mmin -15`, which counts ANY file. The
# box appends a LINK provenance row every 25 to 50 s while a post-night session stays open, so the
# owner's 05:40 run of 2026-12-09 refused 32 min after the last sample (board 14422). `seal_guard.py`
# reads the one definition of device data the night's QC and the retention pass share: a name parses
# as a capture name and no sidecar tag claims it. LINK, CLOCK, RADIOCLOCK and the bare CLOCKSYNC.csv
# all fail that test (board 14430). It asks that of the NIGHT folders alone, which is the same reach
# `nightqc` has: the trees the box pulls into (`cpap/`, `stored/`, `cpap-spool/`) hold
# copies whose source still holds the data, and one of them refused the 10:05 run over the record of a
# COMMITTED round (board 14462). The config names the folders of the live CPAP stream, and the guard
# asks there for a file in progress (board 27169). An unreadable tree exits non-zero rather than reading as quiet.
"$PY" "$APP/deploy/seal_guard.py" "$CAPTURES" "$GUARD_MIN" "$CONFIG"; rc=$?
if [ "$rc" != 0 ]; then
  if [ "$rc" = 4 ]; then
    echo "    A restart now would cost that recording. Nothing was changed. Run it again after the night closes."
  else
    echo "    The guard could not prove the box is quiet (exit $rc), so nothing was changed."
  fi
  exit 5
fi

say "3/6  seal.enabled: true in $CONFIG"
if [ "$DRY" = 1 ]; then
  "$PY" "$APP/deploy/seal_config.py" "$CONFIG" --dry-run; rc=$?
  [ "$rc" = 0 ] || exit 4
  echo; echo "  — dry run: no unit installed, nothing restarted."
  exit 0
fi
out=$("$PY" "$APP/deploy/seal_config.py" "$CONFIG"); rc=$?
echo "$out"
[ "$rc" = 0 ] || { echo "  ✗ the config edit failed (exit $rc) — nothing restarted."; exit 4; }
CHANGED=1
case "$out" in *"nothing to write"*) CHANGED=0 ;; esac

say "4/6  the nightly seal audit (brief §6; install-services.sh 1f)"
install -d "${DIROWN[@]}" "$AUDIT_DIR" || { echo "  ✗ could not create $AUDIT_DIR"; exit 4; }
NEED_RELOAD=0
for u in tepna-seal-audit.service tepna-seal-audit.timer; do
  if cmp -s "$APP/systemd/$u" "$DST/$u"; then
    echo "  ✓ $DST/$u already matches the repo"
  else
    install -D "${OWN[@]}" "$APP/systemd/$u" "$DST/$u" || { echo "  ✗ could not install $DST/$u"; exit 4; }
    echo "  ✓ installed $DST/$u from the repo"
    NEED_RELOAD=1
  fi
done
if [ "$NEED_RELOAD" = 1 ]; then systemctl daemon-reload && echo "  ✓ daemon-reload"; fi
systemctl enable --now tepna-seal-audit.timer || { echo "  ✗ could not enable tepna-seal-audit.timer"; exit 4; }
echo "  ✓ tepna-seal-audit.timer: $(systemctl is-enabled tepna-seal-audit.timer 2>&1)"

say "5/6  ONE restart of $UNIT"
if [ "$CHANGED" = 0 ] && [ "$FORCE_RESTART" = 0 ]; then
  echo "  — the config was already on, so no restart."
  # A CONFIG THAT IS ON IS NOT A DAEMON THAT IS ARMED. A first run whose restart failed leaves the config on,
  # and the second run gave exit 0 here. So the answer comes from the RUNNING daemon: the log of this one
  # start, its LAST word. A line of an earlier start says nothing about this one.
  say "6/6  the last answer of the running daemon"
  line=""
  state="$(systemctl is-active "$UNIT" 2>/dev/null)"
  run="$(systemctl show "$UNIT" -p InvocationID --value 2>/dev/null)"
  if [ "$state" = active ] && [ -n "$run" ]; then
    line=$(journalctl "_SYSTEMD_INVOCATION_ID=$run" -o cat --no-pager 2>/dev/null | grep -E "$WORD" | tail -1)
  fi
  case "$line" in
    *"seal: ARMED"*) echo "  ✓ $line"; exit 0 ;;
    *"seal: "*) echo "  ✗ $line"; echo "    Pass --restart if the config changed after this start."; exit 6 ;;
    *)
      echo "  ✗ UNCONFIRMED — $UNIT is '${state:-unknown}', and the log of its current start has no 'seal:' answer."
      echo "    Pass --restart to restart it and read the answer."; exit 7 ;;
  esac
fi
T0=$(date '+%Y-%m-%d %H:%M:%S')
# The deadman timer of `tepna-restart.sh stop` goes only AFTER the restart is good. When the restart fails,
# that timer is the one thing that starts the daemon again. A timer that fires in between starts a unit
# that is already starting, and that has no effect.
systemctl restart "$UNIT" || {
  echo "  ✗ restart failed — read: journalctl -u tepna-capture -n 50"
  echo "    A pending automatic start (tepna-capture-deadman.timer) was left as it was."
  exit 4
}
systemctl stop tepna-capture-deadman.timer 2>/dev/null || true
echo "  ✓ restarted at $T0 · $(systemctl is-active "$UNIT" 2>&1)"

say "6/6  the daemon's own answer (up to ${WAIT} s)"
line=""
for _ in $(seq "$WAIT"); do
  line=$(journalctl -u tepna-capture --since "$T0" -o cat --no-pager 2>/dev/null | grep -m1 -E "$WORD")
  [ -n "$line" ] && break
  sleep 1
done
case "$line" in
  *"seal: ARMED"*)
    echo "  ✓ $line"
    cat <<'TXT'

  The night seal is ON. The first SETTLED night after this one seals into the outbox.
  The keys are made on this first arm, under <root>/keys (0600); they never leave the box.
  Open the card (<root>/card/<boxId>-card-k1.html) on any device and print it.
  research_consent stays null (NOT ASKED) until the setup question is asked (brief §11).
  To turn it off: set seal.enabled: false in Settings or config.yaml, then restart the daemon.
TXT
    exit 0 ;;
  *"seal: REFUSED"*|*"seal: OFF"*)
    echo "  ✗ $line"; echo "    The config edit stands; read journalctl -u tepna-capture -n 80."; exit 6 ;;
  *)
    echo "  ✗ UNCONFIRMED — no 'seal:' line in the daemon's log within ${WAIT} s."
    echo "    Read: journalctl -u tepna-capture --since '$T0' -o cat | grep 'seal: '"; exit 7 ;;
esac
