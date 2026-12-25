#!/usr/bin/env bash
# tepna-capture — deploy/enable-fold-timer.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# ARM THE SELF-SUSTAINED FOLD on vigil — the last step of
# VIGIL-SELF-SUSTAINED-FOLDING-2026-09-01-BRIEF acceptance 2:
#   sudo bash enable-fold-timer.sh            # the first fold lands in tomorrow's 10:00 dead zone
#   sudo bash enable-fold-timer.sh --fold-now # fold as soon as the timer starts
#
# WHY A NARROW SCRIPT AND NOT `install-services.sh`: that installer arms every unit on the box, from
# the capture daemon to the sniffer. This box records every night, so the one missing step gets one
# script.
#
# MEASURED ON VIGIL 2026-11-29 (read-only, Heron): both unit files sit in /etc/systemd/system and are
# BYTE-IDENTICAL to the repo copies (#3611, f0c9b486d); /opt/tepna/capture-host/deploy/tepna-fold.sh is
# deployed; /opt/tepna/tools/trio-batch.mjs is present; node v22.22.1 IS on the box, so the wrapper's
# "no node runtime" exit 4 no longer applies. The ONE missing thing is the enable:
# `systemctl is-enabled tepna-fold.timer` answers `disabled` and `journalctl -u tepna-fold` holds no
# entry, so no night has ever folded on the box.
#
# THIS SCRIPT RESTARTS NOTHING AND CANNOT COST A RECORDING. It touches no capture unit. The fold runs
# as vigil inside a 4 GB cgroup fence, niced, with NoNewPrivileges and no dependency in either
# direction on tepna-capture.service. The brief's failure mode holds: "tonight's fold is missing",
# never "tonight's recording is lost".
#
# ⚠️ THE FIRST FIRING FOLDS THE WHOLE CORPUS — 99 night folders at the 2026-12-02 reading. The unit
# carries TimeoutStartSec=9900 and SuccessExitStatus=0 4. The wrapper reads that cap and stops the
# fold 120 s under it, so a first pass that needs longer ENDS with a verdict, newest night first, and
# the next firing resumes where it stopped because the wrapper passes `--skip-existing`. That is a
# slow start, not a lost fold.
#
# ⚠️ AND A MOVED CODE DIGEST VOIDS EVERY NIGHT'S STAMP, so a day whose fold modules changed re-folds
# from scratch and the cap truncates it again. A deploy DURING a fold is worse: 2026-12-02 the run
# stopped at a code split after 4 of 58 planned nights, 2 h 45 min under the cap. Keep deploys out
# of the fold's hours.
#
# ⚠️ AND WHY THE DEFAULT WRITES A STAMP FIRST. The timer is `Persistent=true`, so starting it after the
# day's 10:00 has passed replays the missed firing IMMEDIATELY — a full-corpus fold in the evening,
# running into the hours when the night's capture starts. The fence protects the recording, but the
# brief asked for the daytime dead zone, so the default pre-dates the timer's own stamp file to now:
# systemd then reads today as served and fires for the first time at tomorrow's 10:00. A timer that was
# disarmed has an old stamp, so it is written again. A timer that already runs keeps its own.
# `--fold-now` leaves the stamp alone and takes the catch-up deliberately.
#
# Test seams (tests/test_fold_unit.py): TEPNA_ETC_SYSTEMD, TEPNA_FOLD_SYSTEMD_SRC, TEPNA_FOLD_STAMP,
# TEPNA_FOLD_ROOT, TEPNA_FOLD_SRC, TEPNA_FOLD_NODE. Any one of them also stands in for root, so the
# suite runs the real script instead of reading its comments.
set -uo pipefail

FOLD_NOW=0
case "${1:-}" in
  --fold-now) FOLD_NOW=1 ;;
  "") ;;
  *) echo "usage: sudo bash $0 [--fold-now]"; exit 2 ;;
esac

SRC="${TEPNA_FOLD_SYSTEMD_SRC:-/opt/tepna/capture-host/systemd}"
DST="${TEPNA_ETC_SYSTEMD:-/etc/systemd/system}"
STAMP="${TEPNA_FOLD_STAMP:-/var/lib/systemd/timers/stamp-tepna-fold.timer}"
ROOT="${TEPNA_FOLD_ROOT:-/opt/tepna}"
CAPTURES="${TEPNA_FOLD_SRC:-/srv/tepna/captures}"
NODE="${TEPNA_FOLD_NODE:-node}"
WRAPPER="$ROOT/capture-host/deploy/tepna-fold.sh"

SEAMED=0
[ -n "${TEPNA_ETC_SYSTEMD:-}${TEPNA_FOLD_SYSTEMD_SRC:-}${TEPNA_FOLD_STAMP:-}${TEPNA_FOLD_ROOT:-}${TEPNA_FOLD_SRC:-}" ] && SEAMED=1
if [ "$SEAMED" = 0 ] && [ "$(id -u)" != 0 ]; then echo "run with sudo: sudo bash $0"; exit 1; fi
# Ownership is root's to give. Under a seam the targets are a tmp tree and the caller is not root, so
# `install -o root` would fail on the harness rather than on the box.
OWN=(-m 0644)
[ "$SEAMED" = 0 ] && OWN=(-o root -g root -m 0644)

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

say "1/5  pre-flight — every input the fold needs, named when it is absent"
fail=0
for p in "$CAPTURES" "$ROOT/tools/trio-batch.mjs" "$WRAPPER"; do
  if [ -e "$p" ]; then echo "  ✓ $p"; else echo "  ✗ ABSENT: $p"; fail=1; fi
done
if command -v "$NODE" >/dev/null 2>&1; then
  echo "  ✓ node $("$NODE" --version 2>/dev/null || echo '(version unread)')"
else
  echo "  ✗ ABSENT: a node runtime ($NODE). Every firing would exit 4 and fold nothing."
  fail=1
fi
[ "$fail" = 0 ] || { echo; echo "REFUSED: fix the absences above first."; exit 3; }

say "2/5  the unit files, from the repo rather than a hand-placed copy"
NEED_RELOAD=0
for u in tepna-fold.service tepna-fold.timer; do
  if [ ! -f "$SRC/$u" ]; then
    echo "  ✗ $SRC/$u is absent — this tree is not a full checkout."; exit 3
  fi
  if cmp -s "$SRC/$u" "$DST/$u"; then
    echo "  ✓ $DST/$u already matches the repo"
  else
    install -D "${OWN[@]}" "$SRC/$u" "$DST/$u" || { echo "  ✗ could not install $DST/$u"; exit 4; }
    echo "  ✓ installed $DST/$u from the repo"
    NEED_RELOAD=1
  fi
done
if [ "$NEED_RELOAD" = 1 ]; then systemctl daemon-reload && echo "  ✓ daemon-reload"; fi

say "3/5  the first-firing stamp"
if [ "$FOLD_NOW" = 1 ]; then
  echo "  — skipped on --fold-now: the missed 10:00 replays as soon as the timer starts."
elif systemctl is-active --quiet tepna-fold.timer; then
  # A running timer starts nothing when it is enabled again, and its stamp is its record of the last fold.
  echo "  ✓ the timer already runs — its stamp is left alone."
else
  if ! mkdir -p "$(dirname "$STAMP")"; then echo "  ✗ could not create $(dirname "$STAMP")"; exit 4; fi
  # `touch` also moves a stamp that exists: one from before the timer was disarmed would replay the fold now.
  if ! touch "$STAMP"; then echo "  ✗ could not write $STAMP"; exit 4; fi
  chmod 0644 "$STAMP"
  if [ "$SEAMED" = 0 ]; then chown root:root "$STAMP"; fi
  echo "  ✓ wrote $STAMP — today reads as served, so the first fold is tomorrow at 10:00."
fi

say "4/5  enable the TIMER, never the oneshot service"
# `systemctl enable --now tepna-fold.service` would fold the whole corpus here, inside an install.
systemctl enable --now tepna-fold.timer || { echo "  ✗ enable failed"; exit 4; }
echo "  ✓ is-enabled: $(systemctl is-enabled tepna-fold.timer 2>&1) · is-active: $(systemctl is-active tepna-fold.timer 2>&1)"

say "5/5  what the box says now"
systemctl list-timers tepna-fold.timer --all --no-pager
cat <<'TXT'

  Read the fold's journal as a SYSTEM unit:   journalctl -u tepna-fold -n 50
  `--user-unit` matches nothing here, raises no error, and reads as a quiet box.
  The folds land in /srv/tepna/trio (the wrapper creates it).
  To disarm:  sudo systemctl disable --now tepna-fold.timer
TXT
