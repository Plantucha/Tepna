#!/usr/bin/env bash
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# ai-probe-overnight.sh — run the AI input probe to CONVERGENCE, then draft assertions for
# everything it found. Designed to be left running overnight, unattended.
#
#   tools/ai-probe-overnight.sh                    # all files with a journal, until converged
#   AI_PROBE_LIMIT=20 tools/ai-probe-overnight.sh  # smoke mode: cap mutants per file per pass
#
# WHAT "RESOLVED" MEANS HERE, precisely — because "run until it resolves all kills" has a false
# reading. The terminal state is NOT "every mutant killed". It is: every survivor either
#   (a) has a PROVEN distinguishing input recorded (KILL — a drafted assertion follows), or
#   (b) has exhausted the 5-tier sampling ladder without one (NONE, tier 5/5), or
#   (c) is structurally unreachable (no call handle / mutant will not load / source moved past
#       the ±40-line window / took the process down).
# (b) and (c) are honest residue, not failure: a probe cannot promise every mutant is killable —
# some genuinely are equivalent. What it promises is that nothing REACHABLE is left untried.
#
# CONVERGENCE, not a fixed pass count: a pass that adds 0 kills AND runs 0 inputs across every
# file means the retry filter found nothing left with ladder room — nothing a further pass could
# do differently. Stop there. MAX_PASSES is a backstop against a driver bug, not the mechanism.
#
# Every per-mutant verdict is journalled as it happens (kill the driver at ANY time; re-running
# resumes), each file is pid-locked against concurrent probes, and a hang-mutant is bounded by the
# vm timeout — the three failures that were each hit once before this script existed.
set -u
W="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
C="${AI_PROBE_CRAWL:-/run/media/michal/647A504F7A50205A/crawl-results-2026-08-18}"
LIMIT="${AI_PROBE_LIMIT:-0}"
MAX_PASSES="${AI_PROBE_MAX_PASSES:-8}"
# The moment to stop, as epoch seconds; 0 means none. A supervisor with a wall passes a moment before
# it. Measured 2026-11-24: the nightly triage had no such limit here, so its unit killed pass 2 at 8 h,
# and the run ended as a timeout with no verdict.
DEADLINE="${AI_PROBE_DEADLINE:-0}"
case "$DEADLINE" in
  '' | *[!0-9]*)
    echo "AI_PROBE_DEADLINE must be epoch seconds, got: $DEADLINE" >&2
    exit 2
    ;;
esac
# The same check for the two counts. A pass cap that is no number fails the loop test, so the sweep ran
# no pass and the drafts came from an earlier night's journals. A cap of 0 does the same.
case "$MAX_PASSES" in
  '' | *[!0-9]* | 0)
    echo "AI_PROBE_MAX_PASSES must be a whole number above 0, got: $MAX_PASSES" >&2
    exit 2
    ;;
esac
case "$LIMIT" in
  '' | *[!0-9]*)
    echo "AI_PROBE_LIMIT must be a whole number, got: $LIMIT" >&2
    exit 2
    ;;
esac
MIN_STEP=60                     # a step with less time than this does not start
LOG_FILTER='tier [0-9] tried'   # per-input noise; the journal keeps everything

# step_cap <cap>: the seconds a step may take — its own cap, or what is left before the deadline. Prints
# 0 when there is too little left to start. Never pass that 0 to `timeout`, where 0 means "no limit".
step_cap() {
  local left
  if [ "$DEADLINE" -eq 0 ]; then echo "$1"; return; fi
  left=$((DEADLINE - $(date +%s)))
  if [ "$left" -lt "$MIN_STEP" ]; then echo 0
  elif [ "$left" -lt "$1" ]; then echo "$left"
  else echo "$1"; fi
}
# cut_by_deadline <rc>: true when `timeout` ended the step because the deadline came, not its own cap.
cut_by_deadline() { [ "$1" -eq 124 ] && [ "$DEADLINE" -ne 0 ] && [ "$(date +%s)" -ge "$DEADLINE" ]; }

cd "$W" || exit 1
FILES=()
for j in .mutate-journal/*.jsonl; do
  [ -e "$j" ] || continue
  f="$(basename "$j" .jsonl)"
  [ -f "$f" ] && FILES+=("$f")
done
if [ "${#FILES[@]}" -eq 0 ]; then
  echo "no journals in $W/.mutate-journal — nothing to probe" >&2
  exit 2
fi
echo "OVERNIGHT AI PROBE — ${#FILES[@]} file(s): ${FILES[*]}"
echo "  crawl dir $C · per-file limit ${LIMIT:-none} · max passes $MAX_PASSES"

pass=0
gpu_busy=0
no_server=0
time_up=0
declare -A CANARY_REFUSED=()
# Both arrays hold the draft. CANARY_UNEXAMINED only narrows the REASON the skip prints, so a reader
# is never told the source moved when the real finding is that the crawl recorded no case.
declare -A CANARY_UNEXAMINED=()
# What the LAST pass learned about each file: examined, refused, locked, unfinished or failed. The word
# CONVERGED and the exit code both read these counts, never the progress counters alone, because a pass
# that examined no file also adds no kill and runs no input (Shrike 764).
declare -A PROBED=()
count_probed() {
  local f n=0
  for f in "${!PROBED[@]}"; do [ "${PROBED[$f]}" = "$1" ] && n=$((n + 1)); done
  echo "$n"
}
name_probed() {
  local f
  for f in "${FILES[@]}"; do [ "${PROBED[$f]:-}" = "$1" ] && printf ' %s' "$f"; done
  echo
}
# journal_lines: the answers on disk, or `unreadable`. The probe writes its journals under the checkout
# whatever --crawl-dir says, so a count of the crawl directory saw no change when the two differ.
journal_lines() {
  local js=() n
  for j in "$W"/.mutation-crawl/*.ai-probe.jsonl; do [ -e "$j" ] && js+=("$j"); done
  if [ "${#js[@]}" -eq 0 ]; then echo 0; return; fi
  if n="$(set -o pipefail; cat -- "${js[@]}" | wc -l)"; then echo "$n"; else echo unreadable; fi
}
# say_stopped <passes> <why>: the fixed point in words. Only an examined file can converge.
say_stopped() {
  local ex
  ex="$(count_probed examined)"
  if [ "$ex" -eq 0 ]; then
    echo "STOPPED after $1 pass(es) — NOT converged: the probe examined 0 of ${#FILES[@]} file(s)."
  elif [ "$ex" -lt "${#FILES[@]}" ]; then
    echo "STOPPED after $1 pass(es) — $ex of ${#FILES[@]} file(s) CONVERGED ($2); the others were not examined."
  else
    echo "CONVERGED after $1 pass(es) — $2."
  fi
}
# A failed probe is red before any deferral, so a deadline cannot hide the same crash night after night.
red_if_probe_failed() {
  local n
  n="$(count_probed failed)"
  [ "$n" -eq 0 ] && return
  echo "!! PROBE FAILED for $n of ${#FILES[@]} file(s):$(name_probed failed) — this run is RED"
  exit 1
}
stopped=0
while [ "$pass" -lt "$MAX_PASSES" ]; do
  pass=$((pass + 1))
  # Convergence is measured on the JOURNAL, not the pass tally. The per-file "N newly KILLABLE"
  # counts seed-pool re-hits every pass (deterministic seeds re-fire), so pass_kills can never
  # reach 0 on a file with any seed-killable key — measured 2026-08-23: passes 4-8 identical at
  # 53 "new" kills, and the CONVERGED line below never printed; the driver always ran to
  # MAX_PASSES. A pass that appended nothing to any journal learned nothing, whatever it counted.
  jlines="$(journal_lines)"
  # rc 2 is the probe's CANARY refusal — the source moved since the crawl, so the recorded lines
  # no longer address this code. Keyed by file so the LAST pass's verdict is the one that stands.
  echo "########## PASS $pass  $(date '+%F %T') ##########"
  pass_kills=0
  pass_inputs=0
  for f in "${FILES[@]}"; do
    cap="$(step_cap 5400)"
    if [ "$cap" -eq 0 ]; then time_up=1; break 2; fi
    echo "═══ $f (pass $pass) ═══"
    LIM=()
    [ "$LIMIT" != "0" ] && LIM=(--limit "$LIMIT")
    out="$(timeout "$cap" node tools/mutation-ai-probe.mjs --file "$f" --retry-none "${LIM[@]}" --crawl-dir "$C" 2>&1)"
    rc=$?
    printf '%s\n' "$out" | grep -vE "$LOG_FILTER"
    # Exit 4: a GPU job held the card for the probe's whole wait. The pass is not finished, so it must
    # not read as a pass that learned nothing (the fixed point below would print CONVERGED).
    if [ "$rc" -eq 4 ]; then gpu_busy=1; break 2; fi
    # Exit 5: the model server gave no answer twice in a row. The next file would get none either.
    if [ "$rc" -eq 5 ]; then no_server=1; break 2; fi
    # The deadline cut this file. The pass is not finished, so it must not read as a fixed point either.
    if cut_by_deadline "$rc"; then time_up=1; break 2; fi
    # A canary refusal (exit 2), a lock refusal (exit 3), an unexamined file (exit 6) or a file with
    # nothing left to probe (exit 7) is a per-file verdict, not a driver error.
    [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ] && [ "$rc" -ne 3 ] && [ "$rc" -ne 6 ] && [ "$rc" -ne 7 ] && [ "$rc" -ne 124 ] && echo "!! $f exited $rc — journal retains everything answered so far"
    # Exit 6 holds the draft for the same reason exit 2 does: the journal this file would draft from
    # is unproven or absent — a different cause, the same consequence. Since 2026-11-29 the probe also
    # leaves with 6 when its crawl, source or journal is absent, which it read as 0 before.
    # Exit 7 does NOT hold the draft. The probe READ this file's crawl and journal and found no
    # survivor it can call, which the header above calls honest residue, and an earlier pass may hold
    # kills that still deserve a draft. Exit 64 is an operator error, so it stays loud above.
    if [ "$rc" -eq 2 ] || [ "$rc" -eq 6 ]; then CANARY_REFUSED["$f"]=1; else unset 'CANARY_REFUSED[$f]'; fi
    if [ "$rc" -eq 6 ]; then CANARY_UNEXAMINED["$f"]=1; else unset 'CANARY_UNEXAMINED[$f]'; fi
    case "$rc" in
      0 | 7) PROBED["$f"]=examined ;;
      2 | 6) PROBED["$f"]=refused ;;
      3) PROBED["$f"]=locked ;;
      124)
        # The step's own cap, because the deadline left the loop above. The next pass resumes the file.
        PROBED["$f"]=unfinished
        echo "!! $f did not finish in $cap s — journal retains everything answered so far"
        ;;
      *) PROBED["$f"]=failed ;;
    esac
    # Progress accounting from the summary line the tool always prints:
    #   "N newly KILLABLE of M (K already answered, T inputs run, ...)"
    line="$(printf '%s\n' "$out" | grep -oE '[0-9]+ newly KILLABLE of [0-9]+ \([0-9]+ already answered, [0-9]+ inputs run' | tail -1)"
    if [ -n "$line" ]; then
      k="$(printf '%s' "$line" | grep -oE '^[0-9]+')"
      t="$(printf '%s' "$line" | grep -oE '[0-9]+ inputs run' | grep -oE '[0-9]+')"
      pass_kills=$((pass_kills + k))
      pass_inputs=$((pass_inputs + t))
    fi
  done
  echo "── pass $pass: $pass_kills new kill(s), $pass_inputs input(s) run ──"
  node tools/mutation-ai-probe.mjs --status 2>&1
  echo "── pass $pass: $(count_probed examined) of ${#FILES[@]} file(s) examined, $(count_probed refused) refused, $(count_probed locked) locked, $(count_probed unfinished) unfinished, $(count_probed failed) failed ──"
  now_jlines="$(journal_lines)"
  # A file cut by its cap prints no summary line, so its zeros are not a measurement. The journal decides.
  if [ "$pass_kills" -eq 0 ] && [ "$pass_inputs" -eq 0 ] && [ "$(count_probed unfinished)" -eq 0 ]; then
    stopped=1
    say_stopped "$pass" "nothing reachable has ladder room left"
    break
  fi
  if [ "$now_jlines" = unreadable ]; then
    echo "!! a probe journal cannot be read, so this pass cannot be compared with the one before it"
  elif [ "$now_jlines" = "$jlines" ]; then
    stopped=1
    say_stopped "$pass" "journals unchanged across a full pass (fixed point)"
    break
  fi
done

red_if_probe_failed
[ "$stopped" -eq 0 ] && [ "$pass" -ge "$MAX_PASSES" ] && echo "NOT CONVERGED — the pass cap of $MAX_PASSES came before a fixed point."
if [ "$gpu_busy" -eq 1 ]; then
  echo "⏸ DEFERRED: a GPU job holds the card. No draft ran; the journals keep every answer, and the next run resumes."
  exit 4
fi
if [ "$time_up" -eq 1 ]; then
  echo "⏸ DEFERRED: the time budget is spent. No draft ran; the journals keep every answer, and the next run resumes."
  exit 4
fi
if [ "$no_server" -eq 1 ]; then
  echo "⏹ NO SERVER: the local model gave no answer. No draft ran; the journals keep every answer, and the next run resumes."
  exit 5
fi

echo "########## DRAFTING  $(date '+%F %T') ##########"
# Every killable — crawl-found and probe-found — becomes a proposed assertion in a review file.
# Drafts are PROPOSALS: a projection can discriminate and still pin the wrong behaviour, so nothing
# here lands in tests/dex-tests.js without a human read.
draft_fail=0
draft_skipped=0
draft_done=0
for f in "${FILES[@]}"; do
  cap="$(step_cap 3600)"
  if [ "$cap" -eq 0 ]; then time_up=1; break; fi
  echo "═══ draft $f ═══"
  # NOT `... | tail -4`. A pipeline reports TAIL's status, so this step could fail completely and
  # still exit 0 — measured 2026-08-23: mutation-suite refused all 8 files (--crawl-dir was missing
  # from its CLI_FLAGS) and the calling triage script logged "probe converged" and reported green
  # for three consecutive runs. Capture the command's OWN code first, truncate for reading after.
  # ⛔ GATE THE DRAFT ON THE PROBE'S OWN VERDICT. Measured 2026-08-24: the probe refused four files
  # with "CANARY DID NOT FIRE — the source moved since the crawl, so recorded lines no longer address
  # this code", and the drafter then consumed that same stale data ANYWAY. cpapdex produced 0 of 49
  # and motiondex 0 of 13 — drafts against recordings that no longer describe the source. Worse,
  # oxydex refused too yet drafted 24 assertions, because it still had a DAY-OLD ai-probe.json to
  # draft from: its output looked like the run's best result and was the least trustworthy in it.
  # One half of the tool refusing loudly while the other half proceeds silently is the whole failure.
  if [ -n "${CANARY_REFUSED[$f]:-}" ]; then
    if [ -n "${CANARY_UNEXAMINED[$f]:-}" ]; then
      echo "⛔ SKIPPED — the probe examined nothing for this file (exit 6), so it proved nothing."
      echo "   Its crawl, source or journal was absent, or its canary found no case to run."
      echo "   Drafting would pin outputs nothing ever checked. The probe's own lines above say which."
    else
      echo "⛔ SKIPPED — the probe's canary ran its proven cases and saw no kill (exit 2)."
      echo "   A moved source does not cause this, because it reads as exit 6. The probe's lines above"
      echo "   name the missed cases. Drafting would pin outputs that a blind harness produced."
    fi
    draft_skipped=$((draft_skipped + 1))
    continue
  fi
  out="$(timeout "$cap" node tools/mutation-suite.mjs --draft "$f" --crawl-dir "$C" 2>&1)"; rc=$?
  # NOT `| tail -4`. The per-candidate rejection reasons are the only field that distinguishes a weak
  # model from a broken harness, and the tail discarded every one of them — the same truncation whose
  # exit-code half was fixed on 2026-08-23, in this very line. Print it all; the log is a diagnostic.
  printf '%s\n' "$out"
  if cut_by_deadline "$rc"; then time_up=1; break; fi
  if [ "$rc" -ne 0 ]; then
    echo "!! draft FAILED for $f (exit $rc)"
    draft_fail=$((draft_fail + 1))
  fi
  draft_done=$((draft_done + 1))
done
echo "########## DONE  $(date '+%F %T') ##########"
node tools/mutation-ai-probe.mjs --status 2>&1
# shellcheck disable=SC2012  # a count of OUR OWN generated .drafts.js names under .git/; the glob is ours, not user input.
echo "drafts: $(ls "$W"/.git/tepna-mutation/*.drafts.js 2>/dev/null | wc -l) file(s) in .git/tepna-mutation/ — each needs a human read before adoption"

# A step that refused every file must not exit 0. This is the only thing standing between a broken
# drafting phase and a caller that reports the whole night green.
if [ "$draft_skipped" -gt 0 ]; then
  echo "!! $draft_skipped file(s) SKIPPED — the probe proved nothing for them, so a draft would rest"
  echo "   on data nothing checked. Their crawl is stale or absent. Re-crawl them; until then this"
  echo "   run drafted for only part of the fleet."
fi
if [ "$draft_fail" -gt 0 ]; then
  echo "!! DRAFTING FAILED for $draft_fail of ${#FILES[@]} file(s) — this run is RED"
  exit 1
fi
unfinished="$(count_probed unfinished)"
if [ "$unfinished" -gt 0 ]; then
  echo "⏸ DEFERRED: the probe did not finish $unfinished of ${#FILES[@]} file(s):$(name_probed unfinished). The journals keep every answer, and the next run resumes."
  exit 4
fi
# After the failure check: a red draft stays red when the deadline also came.
if [ "$time_up" -eq 1 ]; then
  echo "⏸ DEFERRED: the time budget is spent in the draft phase. $draft_done of ${#FILES[@]} file(s) drafted; the next run drafts them all again."
  exit 4
fi
# Last, because a failure and a deferral each carry their own code. 6 is the probe's own word for a
# file it could not examine; here it means the same for the whole fleet.
if [ "$draft_done" -eq 0 ] && [ "$draft_skipped" -gt 0 ]; then
  echo "⏱ UNEXAMINED: 0 of ${#FILES[@]} file(s) drafted, because the probe proved nothing for any of them."
  exit 6
fi
# A locked file belongs to another probe, so this run learned nothing about it.
if [ "$(count_probed examined)" -eq 0 ]; then
  echo "⏱ UNEXAMINED: the probe examined 0 of ${#FILES[@]} file(s), $(count_probed locked) of them locked by another probe."
  exit 6
fi
