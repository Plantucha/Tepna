#!/usr/bin/env bash
# tepna-capture — deploy/tepna-fold.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# FOLD THE BOX'S OWN NIGHTS. Production vigil has no dev-box access, so folding and QC run here
# (VIGIL-SELF-SUSTAINED-FOLDING-2026-09-01-BRIEF, acceptance 2).
#
# ⚠️ CONTAINMENT, NOT DETECTION. This script does NOT try to decide whether a recording is live. The
# protection is three mechanisms that cannot be wrong about it:
#   tepna-fold.service  MemoryMax=4G + MemorySwapMax=0   — the fold cannot grow into capture's RAM
#   tepna-fold.service  OOMScoreAdjust=500               — under host pressure the kernel picks the fold
#   tepna-capture.service OOMScoreAdjust=-500            — and never the recording
#   tepna-fold.timer    a daytime OnCalendar             — it starts long after any night has closed
# A live-recording detector would be a fourth claim that can read wrong in exactly the window where
# being wrong costs a night. The acceptance line is "tonight's fold is absent", never "tonight's
# recording is lost", and a cgroup delivers that without asking a question it might misanswer.
#
# EXIT 4 IS NORMAL, not a failure: there is nothing this box can fold right now. The unit declares
# `SuccessExitStatus=0 4` for the same reason tepna-report.service does.
set -euo pipefail

# Overridable for the test harness ONLY — production reads the box's own tree.
ROOT="${TEPNA_FOLD_ROOT:-/opt/tepna}"
SRC="${TEPNA_FOLD_SRC:-/srv/tepna/captures}"
OUT="${TEPNA_FOLD_OUT:-/srv/tepna/trio}"
NODE="${TEPNA_FOLD_NODE:-node}"

say() { printf 'tepna-fold: %s\n' "$*"; }

# `node` is ABSENT on vigil as shipped (measured 2026-09-24, re-read 2026-10-17). Installing a runtime
# on the production box is the owner's call, so this exits 4 and says which step is owed — never
# non-zero, which would mail a failure every single day for a decision nobody has taken yet.
if ! command -v "$NODE" >/dev/null 2>&1; then
  say "no node runtime on this box — the fold is owed a Node install (owner). Nothing folded."
  exit 4
fi
if [ ! -d "$SRC" ]; then
  say "no captures directory at $SRC — nothing to fold."
  exit 4
fi
if [ ! -f "$ROOT/tools/trio-batch.mjs" ]; then
  say "no fold tool at $ROOT/tools/trio-batch.mjs — this tree is not a full checkout."
  exit 4
fi

mkdir -p "$OUT"
# NO `--jobs`. The planner probes, and since VIGIL-SELF-SUSTAINED-FOLDING it also reads this unit's own
# `memory.max`, so the cgroup fence lowers the probe instead of killing the children it started.
# `--skip-existing` makes a daily timer idempotent: a night already folded from the same inputs by the
# same code is left alone.
# ⏱ END BEFORE THE UNIT'S CAP, INSTEAD OF DYING UNDER IT.
# MEASURED on this box, the 3 h runs of 2026-11-30 and 2026-12-01: each run started 37 of 57 planned
# nights and each was SIGTERMed at the unit's TimeoutStartSec with ONE night still folding. On
# 2026-12-01 the folder for 2026-11-11 then held 1 of the 6 files a folded night carries, and no
# stamp. The unit itself read `failed` with `Result=timeout`, which no reader can tell apart from a
# fold that broke.
#
# ONE CAP, NOT TWO. A constant here would be a second cap, free to drift from the unit's own — E14 in
# NIGHT-0928-ERRORS-2026-09-29-BRIEF is that defect, a `--max-hours 5` beside a different
# TimeoutStartSec. So this reads the cap FROM THE UNIT and subtracts the tail the run needs to write
# its record and its verdict. This wrapper is the unit's only ExecStart step, so "now" is the unit's
# own start to within a second.
#
# An absent unit, `infinity`, or a cap this cannot read leaves NO deadline, and the run then behaves
# exactly as it does today. A wall nobody can read is absent, never a guess.
UNIT="${TEPNA_FOLD_UNIT:-tepna-fold.service}"
TAIL_SEC="${TEPNA_FOLD_DEADLINE_TAIL_SEC:-120}"
deadline=()
end=""   # the second in which the unit kills this script; empty when no cap is known
if [ -n "${TEPNA_FOLD_DEADLINE:-}" ]; then
  # An explicit wall, for a hand run and for the tests. It wins over the unit's cap.
  deadline=(--deadline "$TEPNA_FOLD_DEADLINE")
  say "deadline: $TEPNA_FOLD_DEADLINE (TEPNA_FOLD_DEADLINE)"
elif [ "$(systemctl show "$UNIT" -p LoadState --value 2>/dev/null || true)" = "loaded" ]; then
  cap="$(systemctl show "$UNIT" -p TimeoutStartUSec --value 2>/dev/null || true)"
  cap_us=""
  case "$cap" in
    '' | infinity) ;;
    # `systemctl` prints the cap as `3h`, so the microseconds come from the one tool that parses a
    # systemd timespan. The μs line is the only line of its output whose value is all digits.
    # `|| true`: the pipeline fails under `pipefail` when the cap is not a timespan this parses, and
    # an unreadable cap is an ABSENT deadline, not a dead fold.
    *) cap_us="$(systemd-analyze timespan "$cap" 2>/dev/null | sed -n 's/^[^:]*:[[:space:]]*\([0-9][0-9]*\)$/\1/p' | head -1 || true)" ;;
  esac
  [ -z "$cap_us" ] || end="$(($(date +%s) + cap_us / 1000000))"
  if [ -z "$cap_us" ]; then
    say "no deadline: $UNIT declares TimeoutStartUSec=${cap:-<unreadable>}, which names no finite cap this can read"
  elif [ "$((cap_us / 1000000 - TAIL_SEC))" -le 0 ]; then
    say "no deadline: the ${TAIL_SEC}s tail is the whole of $UNIT's $cap cap, so a deadline would stop the run before it starts"
  else
    left="$((cap_us / 1000000 - TAIL_SEC))"
    deadline=(--deadline "$(($(date +%s) + left))")
    say "deadline in ${left}s — $UNIT's own TimeoutStartSec ($cap) less a ${TAIL_SEC}s tail for the run record"
  fi
else
  say "no deadline: $UNIT is not loaded here, so there is no cap to end before"
fi
# NO `--jobs`. The planner probes, and since VIGIL-SELF-SUSTAINED-FOLDING it also reads this unit's own
# `memory.max`, so the cgroup fence lowers the probe instead of killing the children it started.
# ── PUBLISH THE RUN, SO A DEPLOY DOES NOT LAND UNDER IT ──────────────────────────────────────────
# `trio-batch.mjs` re-reads its `CODE_DIGEST` per night, so a checkout that moves mid-run gives the
# nights after the seam different numbers. The fold then refuses the next night and ends UNDERPOWERED:
# on 2026-12-02 the 10:09 run reached 4 of 58 planned nights and exited 3, split by this box's own
# hourly updater. `tepna-update.sh` now reads this marker and holds the pull while a fold runs.
#
# The subshell below writes its own PID and then `exec`s the fold, so the marker names the node process
# itself. Nothing removes it at the end, which is why the reader requires a live PID and a young marker rather than the file alone.
# An unwritable marker warns and folds anyway: the fold's own code-split guard is the backstop, and a
# box that cannot write here must still fold.
RUN_MARK="${TEPNA_FOLD_RUN_MARK:-/srv/tepna/.tepna-fold-running}"
say "folding $SRC -> $OUT"
rc=0
(
  printf '%s\n' "$BASHPID" > "$RUN_MARK" 2>/dev/null \
    || say "could not publish the run marker at $RUN_MARK — a deploy may split this fold"
  exec "$NODE" "$ROOT/tools/trio-batch.mjs" --src "$SRC" --out "$OUT" --skip-existing "${deadline[@]}"
) || rc=$?

# ── THE STEPS AFTER THE FOLD END BEFORE THE CAP TOO ──────────────────────────────────────────────
# A fold that stops at its deadline leaves only the tail. A step that runs on past the cap ends the unit as
# `failed`, and a good fold then reads as a broken one. So each step gets the time that is left, less a
# reserve for the steps after it. With no known cap there is no limit, as for the fold.
MIN_STEP_SEC=5
within() {
  local reserve="$1" left_sec
  shift
  [ -n "$end" ] || { "$@"; return; }
  left_sec="$((end - $(date +%s) - reserve))"
  [ "$left_sec" -ge "$MIN_STEP_SEC" ] || return 124
  timeout "$left_sec" "$@"
}

# ── the weekly trends, from the exports that the fold left ───────────────────────────────────────
# The monitor's Trends tab reads this one small file (`/api/trends`). A fold that stopped at its deadline
# leaves whole nights, so the trends run after it too. The trends never change the exit status of the
# fold: a failed trend step says so here, and the file of the day before stays in place with its own date.
if [ -f "$ROOT/tools/night-trends.mjs" ]; then
  # Into a side file first, so a step that dies part-way leaves the last good file alone.
  { within 30 "$NODE" "$ROOT/tools/night-trends.mjs" --captures "$SRC" --folds "$OUT" > "$OUT/TRENDS.json.part" \
      && mv -f "$OUT/TRENDS.json.part" "$OUT/TRENDS.json"; } \
    || { rm -f "$OUT/TRENDS.json.part"; say "the weekly trends did not run — the file of the last good run stays"; }
else
  say "no trends tool at $ROOT/tools/night-trends.mjs — the Trends tab keeps its last file"
fi

# ── what delays the sensor packets, over the last 14 night folders ───────────────────────────────
# The monitor draws it from one small file (`/api/timing`). Each folder costs a few seconds, so a folder is
# read once, and again when a packet file is newer than its answer (a recording can pass the 10:00 fold) or
# when the tool is newer (an update of the tool changes what an answer holds).
# The journal of the capture service names the work of the box. Its window runs to the noon after the night.
# A box whose journal this account cannot read gets no file, so the next day tries again.
TIMING="${TEPNA_FOLD_TIMING:-$(dirname "$OUT")/timing}"
timing_night() {
  journalctl -u tepna-capture -o short-unix --no-hostname --no-pager \
    --since "$1 00:00:00" --until "$(date -d "$1 + 1 day" +%F) 12:00:00" \
    | within 20 "$NODE" "$ROOT/tools/timing-disruptors.mjs" --captures "$SRC" --night "$1" --journal - > "$2.part" \
    && mv -f "$2.part" "$2"
}
if [ -f "$ROOT/tools/timing-disruptors.mjs" ]; then
  mkdir -p "$TIMING/nights" || say "could not make $TIMING/nights"
  rm -f "$TIMING"/nights/*.json.part   # a run that the cap ended leaves its half file
  days=("$SRC"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9])
  # The newest night first: when the time ends before the list does, the nights that wait are the old ones.
  for ((i = ${#days[@]} - 1, stop = ${#days[@]} - 14; i >= 0 && i >= stop; i--)); do
    path="${days[i]}"
    day="${path##*/}"
    answer="$TIMING/nights/$day.json"
    if [ "$answer" -nt "$ROOT/tools/timing-disruptors.mjs" ]; then
      newer=(-newer "$answer")
    else
      newer=()
    fi
    [ -n "$(find "$path" -maxdepth 1 -name '*_PMDARRIVAL.csv' "${newer[@]}" -print -quit 2>/dev/null)" ] || continue
    if [ -n "$end" ] && [ "$((end - $(date +%s)))" -lt "$((20 + MIN_STEP_SEC))" ]; then
      say "no time left before the cap — the next run reads $day and the nights before it"
      break
    fi
    timing_night "$day" "$answer" || { rm -f "$answer.part"; say "no timing answer for $day — the next run tries again"; }
  done
  { within 5 "$NODE" "$ROOT/tools/timing-disruptors.mjs" --pool "$TIMING/nights" > "$TIMING/TIMING.json.part" \
      && mv -f "$TIMING/TIMING.json.part" "$TIMING/TIMING.json"; } \
    || { rm -f "$TIMING/TIMING.json.part"; say "the timing table did not run — the file of the last good run stays"; }
else
  say "no timing tool at $ROOT/tools/timing-disruptors.mjs — the timing table keeps its last file"
fi
exit "$rc"
