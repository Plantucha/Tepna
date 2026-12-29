#!/usr/bin/env bash
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
# Unwedge the O2Ring BLE link, capture one dual-wavelength sample, ALWAYS restore recording.
# The wedge signature: `bluetoothctl info` says Connected: yes while discovery cannot see the ring.
# A connected peripheral stops advertising, so bleak's discovery-based connect fails "not found".
set -u
# The ring's address is an argument, because the repo is public. The check comes BEFORE the trap and the
# first step, so a refused run never touches the capture service.
RING="${1:-}"
if ! [[ "$RING" =~ ^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$ ]]; then
  echo "usage: unwedge.sh <ring address>   (the o2ring entry in the box's config.yaml holds it)" >&2
  exit 2
fi

PY="${TEPNA_PYTHON:-/opt/tepna/capture-host/.venv/bin/python}"

# The two probes are NOT in the repo, and /tmp is empty after each boot. Without this check the script stopped
# the recording and cycled the radios before it found that a probe is absent.
SCAN="${TEPNA_RING_SCAN:-/tmp/scan.py}"
PROBE="${TEPNA_RING_PROBE:-/tmp/rprobe.py}"
for f in "$SCAN" "$PROBE"; do
  if [ ! -f "$f" ]; then
    echo "unwedge.sh: $f is absent, and the repo does not hold it. No step ran." >&2
    exit 2
  fi
done

# Every Bluetooth radio of the box, by the names that the kernel gives now. The names move at a boot, so a fixed
# pair can leave out the radio that holds the ring.
RADIOS=()
for p in "${TEPNA_BT_CLASS:-/sys/class/bluetooth}"/hci*; do
  [[ "${p##*/}" =~ ^hci[0-9]+$ ]] && RADIOS+=("${p##*/}")
done
if [ "${#RADIOS[@]}" -eq 0 ]; then
  echo "unwedge.sh: the box has no Bluetooth radio. No step ran." >&2
  exit 2
fi

# The EXIT trap is the ONE restore, and it keeps the script's own exit status. A restart that fails
# leaves the box NOT recording, so it names that and exits non-zero even after a good probe.
restore() {
  rc=$?
  echo "[restore] restarting tepna-capture"
  if ! sudo systemctl start tepna-capture; then
    echo "[restore] FAILED: tepna-capture did not restart. The box is NOT recording"
    [ "$rc" -eq 0 ] && rc=1
  fi
  exit "$rc"
}
# ^C and SIGTERM EXIT the script, and the EXIT trap restores once. A restore on INT alone used to
# return into the next step, so the adapters cycled and the probe ran with recording back up.
trap restore EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# A failed step stops the run, names itself and exits with its status. The EXIT trap still restores.
step() {
  "$@"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "[fail] $STEP: '$*' exited $rc"
    exit "$rc"
  fi
}

STEP="[1/5] stop"
echo "[1/5] stopping capture service (it holds the link)"
step sudo systemctl stop tepna-capture
sleep 2

echo "[2/5] dropping any stale BlueZ link"
# Unchecked on purpose: with no stale link both commands fail, and that is the state this step wants.
bluetoothctl disconnect "$RING" >/dev/null 2>&1
bluetoothctl remove "$RING"     >/dev/null 2>&1   # clears a cached, non-advertising entry
sleep 1

STEP="[3/5] adapter cycle"
echo "[3/5] cycling each adapter: ${RADIOS[*]}"
for a in "${RADIOS[@]}"; do step sudo hciconfig "$a" down; done
sleep 2
for a in "${RADIOS[@]}"; do step sudo hciconfig "$a" up; done
sleep 3

STEP="[4/5] scan"
echo "[4/5] scanning for the ring"
step "$PY" "$SCAN"

echo "[5/5] probing dual-wavelength (cmd 0x05) + vitals (cmd 0x04)"
# The probe's exit status decides the last line: a failed or timed-out probe leaves no fresh result,
# and /tmp/rprobe.json can then hold an earlier run's answer.
timeout 120 "$PY" "$PROBE"
rc=$?
if [ "$rc" -eq 0 ]; then
  echo "[done] result: /tmp/rprobe.json"
else
  echo "[done] probe failed (rc $rc) — /tmp/rprobe.json may be from an earlier run"
  exit "$rc"   # the EXIT trap still restores recording
fi
