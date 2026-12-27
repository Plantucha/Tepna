#!/usr/bin/env bash
# tepna-capture — check.sh
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE ONE COMMAND THAT CANNOT SILENTLY OMIT A GATE (CAPTURE-HOST-SUBPROCESS-SURFACE-FOLLOWUPS §5).
#
# CI runs ruff, shellcheck and pytest as three separate steps; locally there was no single invocation
# that ran all three, so "read BOTH gates" was a note rather than a check — and it failed twice the same
# way: `pytest --cov` printed 100 % and `ruff` failed on the very next line, same defect (an unused
# import), same position, in #852 and again in #880. A note is weaker than a check.
#
# WHY THIS AND NOT THE PRE-COMMIT HOOK §5 PROPOSED:
#   * A hook must be INSTALLED. `core.hooksPath` is not set in this repo and several agent sessions work
#     the tree at once, so the common state is a hook that exists in-repo and runs for nobody — a gate
#     that does not gate, which is this suite's worst failure class, not a mitigation of it.
#   * A hook fires on every commit, including deliberate WIP. §5's own warning applies: the last hook
#     proposed in that brief (CLAUDE.md §2b's outcome guard) would have blocked every release, and that
#     was discovered only by testing it against `tools/release.mjs`.
#   * The JS side already solved this exact problem with an aggregate (`npm run check`), described there
#     as "the only invocation that cannot silently omit a builder". This is that, for capture-host.
#
# ⚠️ EVERY GATE RUNS EVEN AFTER ONE FAILS, and the verdict is computed from the collected exit codes —
# never read off the tail of the output (CLAUDE.md §4b). Stopping at the first failure is how you fix
# ruff, re-run, and only then discover the suite was red too.
# ⚠️ A WORKTREE CARRIES NO `.venv`, AND THE COVERAGE FLOOR WENT UNMEASURED BECAUSE OF IT. A system
# interpreter without `pytest-cov` does not run the suite uncovered — it REFUSES the flags:
# `error: unrecognized arguments: --cov --cov-branch --cov-fail-under=100`, exit 4. That reads as a code
# failure and is an environment one (measured 2026-09-27). Tell is exit 4 with no `TOTAL` row.
# The preflight below turned that into a refusal, which is honest and still leaves the operator to
# find an interpreter by hand. `resolve_interpreter` now finds it: this tree's `.venv`, then
# `$DEX_PYTHON`, then the PRIMARY checkout's `.venv`, derived from git and never hardcoded — a
# worktree's `--git-common-dir` points into the primary's `.git`, so its parent is that checkout.
# Same search-and-print-what-you-looked-at shape as `.claude/hooks/guard-format.sh`, so "absent" is a
# conclusion someone can check:
#     ./check.sh --resolve-interpreter          # prints the choice and every candidate it read

set -uo pipefail                    # NOT -e: a failing gate must not abort the run
cd "$(dirname "$0")" || exit 2

# THIS RUN'S OWN OBJECT GOES FIRST. A kill, or a writer that fails, leaves the file of the run before, and
# that file can say PASS about a run that never ended. The two adopted children do the same below.
CHECK_VERDICT="${CHECK_VERDICT_OUT:-.check-verdict.json}"
rm -f "$CHECK_VERDICT"

# ── THE INTERPRETER: one resolution, every worktree ──────────────────────────────────────────────
# The candidates, in order, and why that order:
#   1. `$PYTHON` — the explicit hand. It wins over every derivation, and the tests script it.
#   2. this tree's `.venv/bin/python` — definitionally the right version for the tree being judged.
#   3. `$DEX_PYTHON` — the named override, the shape `$DEX_BIOME` already has on the JS side.
#   4. the PRIMARY checkout's `capture-host/.venv/bin/python`, derived from `--git-common-dir`.
#   5. `python3` on PATH — the last resort, and the one the preflight below refuses.
# ⚠️ A GUARD ANSWERS TWO QUESTIONS FROM ONE PATH: which tree am I judging, and where is the tool that
# judges it. The tree is this one; the tool is wherever a pinned copy lives. Candidate 4 is the second
# answer, and without it 27 of the rig's 28 trees reached no interpreter but `python3`.
resolve_interpreter() {           # resolve_interpreter <tree> [primary-root] → sets PY, PY_SEARCHED
  local tree="$1" primary="${2-}" cand
  PY_SEARCHED=''
  if [ -z "${primary:-}" ]; then
    local root common
    root="$(git -C "$tree" rev-parse --show-toplevel 2>/dev/null)"
    if [ -n "$root" ]; then
      common="$(cd "$root" && git rev-parse --git-common-dir 2>/dev/null)"
      case "${common:-}" in
        '') primary='' ;;
        /*) primary="$(dirname "$common")" ;;
        *)  primary="$(cd "$root" && cd "$(dirname "$common")" 2>/dev/null && pwd)" ;;
      esac
    fi
  fi
  PY=''
  for cand in "$tree/.venv/bin/python" "${DEX_PYTHON:-}" "${primary:+$primary/capture-host/.venv/bin/python}"; do
    [ -n "$cand" ] || continue
    if [ -x "$cand" ]; then
      PY="$cand"
      PY_SEARCHED="$PY_SEARCHED    $cand  ← chosen"$'\n'
      break
    fi
    PY_SEARCHED="$PY_SEARCHED    $cand  (absent)"$'\n'
  done
  [ -n "$PY" ] || PY=python3
}

PY="${PYTHON:-}"
PY_SEARCHED=''
if [ -z "$PY" ]; then
  resolve_interpreter "$PWD"
fi

# The probe form. It prints the choice and every candidate, runs no gate, and takes an explicit tree
# and primary so a test can script both without a real checkout.
if [ "${1-}" = "--resolve-interpreter" ]; then
  if [ -n "${2-}" ]; then resolve_interpreter "$2" "${3-}"; fi
  printf 'interpreter: %s\n' "$PY"
  printf 'searched:\n'
  printf '%s' "${PY_SEARCHED:-    (nothing: PYTHON was handed in)
}"
  exit 0
fi

# ── THE PREFLIGHT: the interpreter must carry the gate's own tools ───────────────────────────────────
# ⚠️ AN ABSENT MODULE IS INDISTINGUISHABLE FROM A FINDING, and that is why this runs BEFORE any gate.
# `$PY -m ruff` with no ruff installed exits 1, and `checkverdict.py` reads ruff's exit 1 as FAIL
# "violations found" — the one code where the environment and the diff produce the same number, so no
# per-code contract can separate them (`checkverdict.py` CONTRACTS, "ruff"). `--cov` with no pytest-cov
# is exit 4, UNKNOWN, and the 100 % floor goes unevaluated. Both land as a verdict ABOUT THE DIFF over a
# run that examined nothing (§∅; CLAUDE.md §🐍 "an absent tool is not a failing gate").
# Measured twice in one day from two worktrees — 2026-10-18 in `wt-mut63-osp`, 2026-10-19 in
# `wt-nqcframe-hrn` — both read `3 gate(s) failed` and neither failure was about the diff. The remedy
# was in this header both times, which is why it is now in the SCRIPT: a `git worktree` carries no
# `.venv`, so `PY` falls back to a bare `python3` that has none of requirements-dev.txt.
# Probed, never assumed from a path: wherever the tools exist — venv, system python, CI's installed
# interpreter — the probe passes and the gate runs exactly as before.
preflight_missing=()
"$PY" -c 'import ruff' 2>/dev/null || preflight_missing+=(ruff)
"$PY" -c 'import pytest_cov' 2>/dev/null || preflight_missing+=(pytest-cov)
if [ "${#preflight_missing[@]}" -ne 0 ]; then
  printf '\033[31m✗ REFUSED — the interpreter does not carry this gate'"'"'s own tools\033[0m\n'
  printf '  interpreter : %s\n' "$("$PY" -c 'import sys; print(sys.executable)' 2>/dev/null || echo "$PY")"
  printf '  missing     : %s\n' "${preflight_missing[*]}"
  printf '  Running anyway would red ruff, pytest and format over a run that examined nothing, and\n'
  printf '  ruff'"'"'s absent-module exit 1 is the same code as a real finding. Nothing ran.\n'
  printf '  candidates read:\n'
  printf '%s' "${PY_SEARCHED:-    (nothing: PYTHON was handed in)
}"
  printf '  Hand it an interpreter that has requirements-dev.txt, or name one in %s:\n' 'DEX_PYTHON'
  printf '    PYTHON=<primary checkout>/capture-host/.venv/bin/python ./check.sh\n'
  printf '  Or install them here: %s -m pip install -r requirements-dev.txt\n' "$PY"
  "$PY" checkverdict.py --write "$CHECK_VERDICT" \
    --refused "the interpreter carries none of: ${preflight_missing[*]} — nothing was examined" \
    ruff shellcheck pytest unwired covscope format \
    || printf '  verdict: NOT WRITTEN — checkverdict.py exited %s (nothing ran either way)\n' "$?"
  exit 2
fi

# ── the per-test bound ────────────────────────────────────────────────────────────────────────────
# A HANG HAS NO VERDICT, and that is its whole danger. Measured 2026-09-24: a check.sh run for a PR
# that had already merged sat at 99 % CPU for FOUR HOURS and was killed by something else — no exit
# code, no failing test, nothing to read. It is indistinguishable from a slow gate (§4c), and the
# suite is slow enough that nobody looks. A per-test bound converts that into one named FAILED test.
# Measured on main 2026-09-24 (8314 tests, `-n 4`, 7m54s): the SLOWEST single test is 31.98 s
# (`test_find_unwired.py::test_the_report_is_ADVISORY_and_always_exits_zero`), then 31.07 s and a
# cluster of 18–28 s in `test_probe_opcode_sweeps.py` — those are deliberate real sleeps, not CPU.
# ⚠️ MEASURE IT THE WAY THE GATE RUNS IT. Those figures are `--no-cov`; the gate runs WITH coverage
# instrumentation, and the same worst test is then 36.99 s (+16 %). A bound derived from the faster
# configuration is a bound derived from a run nobody performs. 180 s is 4.9x the 36.99 s figure. The bound is DELIBERATELY loose: the quantity it exists to catch
# was FOUR HOURS, i.e. 80x the bound, so precision buys nothing while headroom buys the one thing that
# matters — it cannot convict a working test on a contended box, which is the only way this change
# could make the gate worse. Raise it here if the suite grows a legitimately slower test; do not
# lower it to make a hang fail sooner.
PYTEST_TIMEOUT_S="${PYTEST_TIMEOUT_S:-180}"

names=(); codes=()
run_gate() {                        # run_gate <label> <cmd...>
  local label="$1"; shift
  printf '\n\033[1m▸ %s\033[0m\n' "$label"
  "$@"
  local rc=$?
  names+=("$label"); codes+=("$rc")
  return 0
}

run_gate "ruff"       "$PY" -m ruff check .
# Collected into an ARRAY, not a glob and not word-splitting inside `bash -c`: the repo has .sh files
# in subdirectories (deploy/, systemd/), so a bare *.sh would check only this directory while reporting
# success for the whole surface — the same shape as every other "gate that examined less than it said".
mapfile -t sh_files < <(find . -name '*.sh' -not -path './.venv*' | sort)
# Resolve shellcheck BESIDE THE INTERPRETER first — the same rule tests/test_shell_surface.py uses —
# so the pinned `shellcheck-py` wheel in .venv wins over whatever PATH holds, and a contributor who
# installed requirements-dev.txt without activating the venv is not handed exit 127 for a tool that
# is installed. Measured 2026-09-06: a bare `shellcheck` here exited 127 on a box whose only gap
# was the (then undeclared) wheel, and the 127 read as "the tool is absent on this box" four times.
# When neither location has it the bare name still fails with 127 — a missing tool stays visible.
SC="$(dirname "$PY")/shellcheck"; [ -x "$SC" ] || SC=shellcheck
run_gate "shellcheck" "$SC" --severity=style "${sh_files[@]}"
# pytest-xdist WHEN PRESENT (requirements-dev.txt declares it; CI runs `-n 4`). Measured on the rig
# 2026-09-09: serial 15m52s, `-n 4` 8m37s, same 6833 tests and the same coverage table — pytest-cov
# combines the workers' data itself. A venv without the plugin still runs the identical gate serially
# rather than failing on an unknown flag: absence of a speed-up is not absence of a gate.
# At most 8 workers. `-n auto` starts one for each core, 24 on the rig. On 2026-12-22 the rig held several
# gates at a load of 100 to 173, and three runs lost tests to the per-test bound with no defect in the code.
# `--maxprocesses` caps `auto`, so a box with fewer cores starts fewer workers.
PYTEST_MAX_WORKERS="${PYTEST_MAX_WORKERS:-8}"
XDIST=(); "$PY" -c 'import xdist' 2>/dev/null && XDIST=(-n auto --maxprocesses="$PYTEST_MAX_WORKERS")
# ⚠️ THE SAME "when present" SHAPE AS XDIST, WITH THE OPPOSITE HONESTY REQUIREMENT. A venv without
# xdist runs the identical gate slower, so silence there is true. A venv without pytest-timeout runs
# it WITH NO BOUND — absence of the plugin is absence of a guard, not absence of a speed-up — so the
# absence is ANNOUNCED. A guard that is missing and says nothing is the thing this bound is for.
TMO=()
if "$PY" -c 'import pytest_timeout' 2>/dev/null; then
  TMO=(--timeout="$PYTEST_TIMEOUT_S")
else
  printf '  \033[33m⚠ pytest-timeout ABSENT — NO per-test bound; a hang here produces no verdict\033[0m\n'
  printf '    install it: %s -m pip install -r requirements-dev.txt\n' "$PY"
fi
run_gate "pytest"     "$PY" -m pytest -q --cov --cov-branch --cov-fail-under=100 "${XDIST[@]}" "${TMO[@]}"
# Machinery that exists, is tested, and is connected to NOTHING — the sibling of "a check that reports
# success about something it never examined". No other gate can see it: every instance HAS passing
# tests, and the tests call the function directly, which is exactly the wiring production lacks. Seconds,
# no network. The floor is 0 and the allowlist is the escape hatch, with a reason required per entry.
# THE OBJECT IS READ, NOT THE EXIT CODE (VERDICT-CONTRACT §3d; residue 2026-10-12-find-unwired-has-not-
# adopted-the-verdict-schema-so-check-sh-can-never-read-pass). find_unwired is a tool of OURS, and its exit
# 1 cannot separate a finding from an uncaught exception — so it writes its own `tepna.verdict/1` to
# $UNWIRED_VERDICT_OUT and `checkverdict.py` reads that. The file is REMOVED FIRST: a stale object from an
# earlier run must never be read as this run's, and a run that wrote none reads UNKNOWN, not green.
UNWIRED_VERDICT="${UNWIRED_VERDICT_OUT:-.unwired-verdict.json}"
rm -f "$UNWIRED_VERDICT"
run_gate "unwired"    "$PY" tools/find_unwired.py --check --verdict-out "$UNWIRED_VERDICT"
# WHICH tools/*.py THE 100 % FLOOR NEVER LOOKED AT. `pyproject.toml` has `source = [".", "deploy"]` and
# coverage does not descend into a non-package directory, so a `tools/*.py` nothing imports is measured
# NOWHERE and its absence from the report reads exactly like 100 % (§∅). Measured 2026-10-20: nine of the
# fourteen print a row, five print none. The remedy is not coverage for the five — `tools/` is uncovered by
# design — it is a PIN per absent file with a reason, so a sixth cannot join them in silence.
# ⚠️ IT RUNS AFTER pytest AND READS THAT RUN'"'"'S `.coverage`: it cannot produce the data, only read it, and
# data older than the scope it would judge is a REFUSAL (exit 2), never a pass. Same object-not-exit-code
# reading as `unwired`, and the same removal of a stale file first.
COVSCOPE_VERDICT="${COVSCOPE_VERDICT_OUT:-.covscope-verdict.json}"
rm -f "$COVSCOPE_VERDICT"
run_gate "covscope"   "$PY" tools/covscope.py --check --verdict-out "$COVSCOPE_VERDICT"

# WHICH tools/verdict-adoption.json ROWS THIS LANE MOVES. Every capture-host/**/*.py file enters that
# registry's population, and until now nothing in this script could read it — so three units reached a
# green lane verdict beside a red required context: #4362 over a comment block in radioclock.py, #4388
# over a status word inside a FILENAME, and one over a new test file. Residue
# 2026-11-05-the-capture-host-gate-does-not-run-the-verdict-adoption-check.
# ⚠️ `--lane capture-host/` IS ONE SLICE OF THAT GATE, NEVER THE WHOLE ONE: 7 s against 172 s for all
# lanes on an idle rig, and the whole gate's own child cap has already closed on another lane's producer
# under load (§4c). All three arrivals above are population reds, which the slice reads.
# TWO ABSENCES, AND THEY CONVICT DIFFERENTLY. A tree carrying no registry puts none of its files in any
# population, so there is nothing to read and nothing this gate could miss: it returns 0 and prints that
# state. An absent node leaves a registry UNREAD, which is not a pass — exit 127 is NOT_RUN
# (`checkverdict.py` child_status), the same shape as an absent shellcheck.
# Both names are overridable for the reason PYTHON is: tests/test_check_script.py scripts the paths a
# box cannot (a tree with no registry, and a box with no node). The resolved values print below.
NODE="${NODE:-node}"
ADOPTION_ROOT="${ADOPTION_ROOT:-..}"
adoption_gate() {
  local tool="$ADOPTION_ROOT/tools/verdict-adoption.mjs"
  if [ ! -f "$tool" ] || [ ! -f "$ADOPTION_ROOT/tools/verdict-adoption.json" ]; then
    printf '  not convicting: %s carries no adoption registry, so no file here is in its population.\n' "$ADOPTION_ROOT"
    printf '  There is nothing to read, and so nothing this gate could miss.\n'
    return 0
  fi
  if ! command -v "$NODE" > /dev/null 2>&1; then
    printf '  \033[33mNOT RUN: %s is absent, so a registry this lane moves went unread\033[0m\n' "$NODE"
    printf '    run "npm run check" from a checkout that carries node\n'
    return 127
  fi
  "$NODE" "$tool" --check --lane capture-host/
}
run_gate "adoption"   adoption_gate

# THE HOUSE RULES OVER THE AST. `tools/astgrep-gate.mjs` reads every authored module here, and CI holds a
# merge on it (`local-steps.yml`). This script did not run it, so a counter with no entry in
# `tools/astgrep-allow.json` passed here and failed there. It reads the whole tree in about 8 s (measured
# 2026-12-26), so a finding outside this lane can also stop this gate, as it stops the merge.
# The absences are those of the leg above. A tree with no such tool has no rule to read, and that is a 0.
# An absent node or an absent `ast-grep` leaves the rules UNREAD: 127, the shape of an absent shellcheck.
astgrep_gate() {
  local tool="$ADOPTION_ROOT/tools/astgrep-gate.mjs"
  if [ ! -f "$tool" ]; then
    printf '  not convicting: %s carries no astgrep gate, so it has no house rule to read.\n' "$ADOPTION_ROOT"
    return 0
  fi
  if ! command -v "$NODE" > /dev/null 2>&1; then
    printf '  \033[33mNOT RUN: %s is absent, so the house rules went unread\033[0m\n' "$NODE"
    return 127
  fi
  if [ ! -x "$ADOPTION_ROOT/node_modules/.bin/ast-grep" ]; then
    printf '  \033[33mNOT RUN: ast-grep is not installed, so the house rules went unread\033[0m\n'
    printf '    run "npm ci", or link node_modules of the primary checkout into this worktree\n'
    return 127
  fi
  "$NODE" "$tool"
}
run_gate "astgrep"    astgrep_gate

# ── ADVISORY GATES (PYTHON-TYPES-AND-FORMAT-2026-08-27) ─────────────────────────────────────────
# These RUN and REPORT but cannot fail the run. Advisory here is not the ignorable kind: the counts
# print in the summary, and the flip conditions are pre-stated in the brief, not per-PR. 🔴 mypy's
# condition — 0 errors — was MET on 2026-10-09 and the flip is taken: the advisory leg still measures
# and reports, and a BLOCKING sibling named `mypy-ratchet` convicts on the state it recorded (see the
# §P3 block after it). An advisory leg cannot contribute to the verdict it sits inside, and two PRs
# raised the count above the baseline and merged green before this leg had one. ⚠️ THIS LINE USED TO CARRY THE NUMBER ITSELF and drifted the moment
# the ratchet was banked: it still read "baseline 99, 2026-09-13" after MYPY_BASELINE moved to
# 68, and that stale prose was handed between sessions as if it were a reading. A number written
# twice has one copy that nobody updates; the constant is the only place it may live.
#
# 🔴 THE FORMAT LEG IS NOW BLOCKING, AND OVER THE WHOLE TREE. The condition this line used to call
# "STILL PENDING" was DISCHARGED by the owner on 2026-10-05 ("Add formatter."); that word is the
# notice. Two things changed with it, and the second matters more:
#   · advisory → blocking, so a reformat-needed file REDS the gate instead of printing a note a
#     reader may skip. It was skipped: this leg reported `format=ISSUES` through 2026-10-04 while
#     six files sat drifted on main for a week, and the advisory line was read as noise;
#   · changed-files → WHOLE TREE, because DRIFT ON MAIN is the thing worth catching and a
#     changed-files check structurally cannot see it — a branch touching none of the drifted files
#     printed "0 changed .py files … nothing in scope" and passed while main itself was unformatted.
# The honest-empty-scope wording went with it, deliberately: `ruff format --check .` is never empty,
# so prose explaining that nothing was examined would now be unreachable.
#
# ⚠️ THE BIG-BANG PROHIBITION IS DISCHARGED, not ignored. It read "a big-bang reformat is FORBIDDEN
# by the brief: mutation canaries/journals/equivalence are keyed on line text+numbers, and a
# 263-file wave orphans that known-answer record at once". The reason was real and was measured
# before acting: 20 modules, 137 equivalence entries and 114 survivor entries keyed on text that a
# wave moves. OWNER RULING 2026-09-28 ("one whole-tree `ruff format` PR now") ordered the wave, and
# it was executed WITH the re-key that makes it safe rather than as the bare reformat the brief
# forbade: `ruff format` preserves the AST and mutmut's mutation is AST-driven, so every affected
# entry was mapped from its pre-format key to its post-format one by content, arguments untouched.
# Measured on that commit: 24 keys moved, 256 entries matching a generated mutant before AND after,
# 0 NEW orphans, 0 argument fields changed. The debt itself: 423 of 471 files, now 0.
#
# What the prohibition was protecting is therefore intact, and the rule it stated is still the rule
# for anyone doing this WITHOUT the re-key — the wave is safe only when the ledgers travel with it.
adv_names=(); adv_codes=(); adv_notes=(); adv_states=()
run_advisory() {                    # run_advisory <label> <note-on-fail> <cmd...>
  local label="$1"; local note="$2"; shift 2
  # A command may set ADVISORY_NOTE to replace the static note with what it MEASURED. Every other row
  # in the summary block is a live verdict (`✓ ruff ok`, `✗ pytest FAILED`), so a row that is constant
  # text formatted identically to those reads as a status while naming only a configured value — which
  # is how a mypy count of 104 was reported as "baseline 103" and believed. Cleared before each run so
  # a stale note cannot survive into the next advisory.
  ADVISORY_NOTE=""
  # A MACHINE-READABLE VERDICT BESIDE THE PROSE ONE. The note above is an English sentence, and
  # for an advisory that reports a DIRECTION that was the only place the direction existed:
  # `RISEN` and `at baseline` differ by a word and by nothing a script can key on. NOT by the exit
  # code either — measured 2026-09-19 across two real runs, the mypy leg exits **1 in both
  # states**, because mypy exits non-zero whenever any error exists and there are 41. So an
  # aggregate keyed on exit status sees the two cases as identical, which is how a RISEN count
  # reached `main` and then surfaced on a later branch as that author's fault.
  #
  # The default derives from `rc` so every leg gets a state without knowing about this seam; a
  # command that knows its own direction overrides it, exactly as `ADVISORY_NOTE` already works.
  ADVISORY_STATE=""
  printf '
[1m▸ %s (advisory)[0m
' "$label"
  "$@"
  local rc=$?
  adv_names+=("$label"); adv_codes+=("$rc"); adv_notes+=("${ADVISORY_NOTE:-$note}")
  if [ -n "$ADVISORY_STATE" ]; then adv_states+=("$ADVISORY_STATE")
  elif [ "$rc" -eq 0 ]; then adv_states+=("OK")
  else adv_states+=("ISSUES"); fi
  return 0
}
# PERSIST MYPY'S OUTPUT — the §P2 fix lane's work queue. `qwen-idle-driver.sh` stage 5 reads
# `.mypy-latest.txt` and, until this, NOTHING wrote it: the consumer shipped before the producer, so
# the lane skipped on every cycle. The skip was LOUD, which is why it surfaced in one tick instead of
# reading as clean — but a loud skip forever is still a lane that never runs.
#
# ⚠️ WRITTEN BY REDIRECT AND THEN ECHOED, NEVER `| tee`. A pipe would hand `run_advisory` tee's exit
# status instead of mypy's, and mypy's is the number the advisory reports (CLAUDE.md §4b — the check
# that ran and reported about something it never examined).
# `MYPY_OUT` is an OVERRIDE for the same reason `CHECK_VERDICT_OUT` is: tests/test_check_script.py runs
# this script in a sandbox under pytest-xdist, and eight sandboxes writing and re-reading ONE relative
# `.mypy-latest.txt` in the checkout read each other's lines — a RISEN count came back AT_BASELINE and
# a scripted abort came back with a number (measured 2026-09-22, 2–4 red of 35 per round at -n 8).
MYPY_OUT="${MYPY_OUT:-.mypy-latest.txt}"
# THE BASELINE IS COMPARED, NOT NARRATED. It used to live only inside the advisory's note string —
# "count may only go DOWN" — where nothing read it, so the count was free to rise and nobody would
# know. It did: the brief recorded 102 on 2026-09-03 and the tree measured 103 three days later,
# with every gate green throughout. An invariant stated in a label is not an invariant.
#
# ⚠️ A DECLARED RAISE GOES IN A COMMENT BESIDE THIS CONSTANT, and the CI job's refusal message names
# the marker verbatim. THIS BLOCK MUST NOT NAME IT: the job reads the constant's line and ONE line
# either side, and a glob for the marker cannot tell an instruction that spells it from a declaration
# that uses it — an instruction sitting in the window would make every raise read as declared. Any
# prose about the marker therefore stays here, two lines up or further, and never adjacent.
#
# §P3 FLIPPED 2026-10-20: this leg reports the direction and `mypy-ratchet` below fails the run on it.
MYPY_BASELINE=0
MYPY_BASELINE_DATE="2026-10-09"
mypy_advisory() {
  "$PY" -m mypy --ignore-missing-imports --explicit-package-bases . > "$MYPY_OUT" 2>&1
  local rc=$?
  cat "$MYPY_OUT"
  # The count comes from mypy's own summary line, never from counting lines of output: the output
  # carries `note:` lines too, and a line count would drift from the number the baseline describes.
  local n
  n=$(sed -n 's/^Found \([0-9]\+\) error.*/\1/p' "$MYPY_OUT" | tail -1)
  # A CLEAN run prints no "Found" line at all: mypy's summary is then "Success: no issues found in N
  # source files", and since MYPY_BASELINE reached 0 (#3373) that is the line every green run ends
  # with. Read it as the count 0 it is. Only these two shapes count; anything else stays NO COUNT.
  [ -z "$n" ] && n=$(sed -n 's/^Success: no issues found in [0-9]\+ source files\?$/0/p' "$MYPY_OUT" | tail -1)
  if [ -z "$n" ]; then
    # No summary line means mypy did not complete a run — an ABORT, not a clean tree. Reporting
    # "0 errors" here would be the loudest possible lie, so say what actually happened.
    printf '  mypy: NO COUNT — mypy did not report a summary line (it aborted, not passed)\n'
    ADVISORY_NOTE="NO COUNT — mypy aborted; nothing was examined"
    ADVISORY_STATE="NO_COUNT"
  elif ! "$PY" -c 'import bleak' 2>/dev/null; then
    # THE COUNT DEPENDS ON WHAT PIP INSTALLED, so it is only the baseline's quantity when the runtime
    # requirements are present. Measured 2026-09-26 on one tree with one mypy: 36 with only
    # requirements-dev.txt, 39 once requirements.txt (bleak, typed) is installed too — and 36 reads
    # "BELOW, bank it", which would set a baseline the primary machine can never meet. `bleak` is the
    # probe because it is the runtime dependency that carries the types the difference came from.
    printf '  mypy: %s errors — NOT COMPARABLE to the %s baseline (%s): the runtime requirements are not\n' \
           "$n" "$MYPY_BASELINE" "$MYPY_BASELINE_DATE"
    printf '        installed ("import bleak" failed), and without their types mypy counts fewer errors.\n'
    printf '        pip install -r requirements.txt, then read the direction.\n'
    ADVISORY_NOTE="$n (baseline $MYPY_BASELINE, NOT_COMPARABLE) — runtime requirements absent; the count is not the baseline's quantity"
    ADVISORY_STATE="NOT_COMPARABLE"
  elif [ "$n" -gt "$MYPY_BASELINE" ]; then
    printf '  mypy: %s errors — RISEN from the %s baseline (%s). The count may only go DOWN.\n' \
           "$n" "$MYPY_BASELINE" "$MYPY_BASELINE_DATE"
    ADVISORY_NOTE="$n (baseline $MYPY_BASELINE, RISEN) — the count may only go DOWN"
    ADVISORY_STATE="RISEN"
  elif [ "$n" -lt "$MYPY_BASELINE" ]; then
    printf '  mypy: %s errors — BELOW the %s baseline (%s). Lower MYPY_BASELINE to bank it, or the\n' \
           "$n" "$MYPY_BASELINE" "$MYPY_BASELINE_DATE"
    printf '        improvement can be spent again without anything noticing.\n'
    ADVISORY_NOTE="$n (baseline $MYPY_BASELINE, BELOW) — lower MYPY_BASELINE to bank it"
    ADVISORY_STATE="BELOW"
  else
    printf '  mypy: %s errors — at the %s baseline (%s).\n' "$n" "$MYPY_BASELINE" "$MYPY_BASELINE_DATE"
    # ⚠️ `AT_BASELINE`, never `NOT_RISEN`: `test_A_COUNT_AT_THE_BASELINE_SAYS_SO_WITHOUT_ALARM`
    # asserts the string "RISEN" is ABSENT from the whole run, and it greps stdout+stderr of the
    # entire script — so a token merely CONTAINING the word would red it. The negative assertion is
    # the valuable half of that test and the token must not collide with it.
    ADVISORY_NOTE="$n (baseline $MYPY_BASELINE, at baseline)"
    ADVISORY_STATE="AT_BASELINE"
  fi
  return "$rc"
}
if "$PY" -c 'import mypy' 2>/dev/null; then
  run_advisory "mypy" "baseline $MYPY_BASELINE ($MYPY_BASELINE_DATE) — count may only go DOWN; BLOCKING at 0"     mypy_advisory
  # `run_advisory` clears `ADVISORY_STATE` before each leg and `mypy_advisory` sets it, so this reads
  # the state THAT RUN recorded. Captured into its own name because the ratchet below must not depend
  # on which advisory leg ran last.
  MYPY_STATE="$ADVISORY_STATE"
else
  # No mypy ⇒ REMOVE the feed rather than leave yesterday's. A stale queue is worse than an absent
  # one: the lane would propose fixes for errors that may already be gone, and its acceptance rate —
  # the metric that decides whether the lane survives — would be measured against a dead list.
  rm -f "$MYPY_OUT"
  printf '
[1m▸ mypy (advisory)[0m
  mypy not installed (pip install -r requirements-dev.txt) — ADVISORY GATE DID NOT RUN
'
  adv_names+=("mypy"); adv_codes+=(127); adv_notes+=("not installed — nothing was examined"); adv_states+=("NOT_INSTALLED")
  MYPY_STATE="NOT_INSTALLED"
fi

# ── §P3: THE RATCHET IS BLOCKING, AND IT BLOCKS ON THE STATE ────────────────────────────────────────
# PYTHON-TYPES-AND-FORMAT-2026-08-27 §P3 pre-stated this flip and its condition: mypy blocks when the
# count reaches 0. `MYPY_BASELINE` reached 0 on 2026-10-09 (#3373), so the condition was met and the
# flip was owed. It was not taken, and the cost is measured rather than argued: #3715 and #3728 each
# raised the count above the baseline and BOTH merged with every gate green, because `run_advisory`
# records a leg's code and then returns 0 whatever it read. A leg that cannot fail does not contribute
# to the verdict it sits inside.
#
# IT READS THE STATE, NEVER mypy's EXIT CODE. Measured 2026-09-19: the leg exits 1 at the baseline and
# 1 above it, because mypy exits non-zero whenever any error exists — so an aggregate keyed on the code
# cannot tell the two apart, and at a baseline above 0 it would fire forever on every clean run. The
# state is the discriminator (`advisory-state: mypy=RISEN`), and `=` cannot occur in a Python
# identifier, so no test name can forge it.
#
# TWO STATES CANNOT CONVICT, and both stay a pass with the advisory's own loud note above:
#   · NOT_COMPARABLE — the runtime requirements are absent, so the count is not the baseline's
#     quantity (36 against 39 on one tree with one mypy, measured 2026-09-26). Convicting here would
#     red every box that has not installed requirements.txt, over a number that does not describe it.
#   · NOT_INSTALLED — an absent tool is not a failing gate (CLAUDE.md §🐍, the shellcheck-127 rule).
# NO_COUNT exits 2, not 1: mypy aborted, so the count was never measured, and `checkverdict.py` reads
# that as UNKNOWN rather than FAIL. The run still fails — nothing was examined, which is not a pass —
# but the object does not claim a finding about the diff that nobody made.
#
# The advisory ROW and the `advisory-state:` token are deliberately untouched: `test_check_script.py`
# asserts both directions of that prose and a peer's handoff predicate is anchored to its prefix, so
# this adds a blocking leg beside them rather than restructuring what readers already key on.
mypy_ratchet() {
  case "${MYPY_STATE:-}" in
    AT_BASELINE | BELOW)
      printf '  the count is at or below the %s baseline (%s) — the ratchet holds.\n' \
             "$MYPY_BASELINE" "$MYPY_BASELINE_DATE"
      return 0 ;;
    RISEN)
      printf '  BLOCKING: the count ROSE above the %s baseline (%s). The count may only go DOWN.\n' \
             "$MYPY_BASELINE" "$MYPY_BASELINE_DATE"
      printf '  Fix the new errors, or — if an upstream mypy release reports more on unchanged code —\n'
      printf '  raise MYPY_BASELINE with a declared reason on its own line: baseline-raised:<reason>.\n'
      return 1 ;;
    NO_COUNT)
      printf '  BLOCKING: mypy printed no summary line, so the count was never measured.\n'
      printf '  An unfinished measurement is not a clean tree. Read the output above for the abort.\n'
      return 2 ;;
    NOT_COMPARABLE)
      printf '  not convicting: the runtime requirements are absent, so this count is not the\n'
      printf '  baseline%ss quantity. pip install -r requirements.txt, then read the direction.\n' "'"
      return 0 ;;
    NOT_INSTALLED)
      printf '  not convicting: mypy is not installed, and an absent tool is not a failing gate.\n'
      printf '  install it: %s -m pip install -r requirements-dev.txt\n' "$PY"
      return 0 ;;
    *)
      printf '  BLOCKING: the mypy leg recorded no state (%s), so nothing above compared a count.\n' \
             "${MYPY_STATE:-empty}"
      return 2 ;;
  esac
}
run_gate "mypy-ratchet" mypy_ratchet
# ── THE FLOORS LEG: a declared version compared to an installed one, runtime and dev ───────────────
# NOTHING IN THIS TREE COMPARED A VERSION TO A FLOOR. `tests/test_dev_requirements.py` compares NAMES,
# so `requirements-dev.txt` could raise a floor with nobody reading it — and it had: measured
# 2026-10-12 on rig-x870, this venv ran ruff 0.16.0 against the declared `>=0.16.9` and hypothesis
# 6.165.10 against `>=6.168.3`, with every gate green. Three ruffs are in play (this file, the lint
# job's unpinned install, a session's venv) and no line said which one ran.
#
# BOTH DECLARING FILES SINCE 2026-10-26. The leg read the dev file alone, so the four RUNTIME floors in
# `requirements.txt` had no reader anywhere: CI installs that file in three jobs and satisfies every
# floor it declares, while the daemon keeps whatever its venv holds. The gap is measured — the file
# declares `cryptography>=50.0.1` and both venvs carried 50.0.0 on 2026-10-18. A runtime row reading
# ABSENT here is a finding too: it says the interpreter running this gate is not the daemon's.
#
# ADVISORY, for the same reason mypy is: a floor nobody has installed yet is an environment fact, not a
# finding about the diff, and a blocking check would red every local run until each box is upgraded.
# The owner decides when it blocks.
#
# THE STATE COMES FROM THE MODULE'S OWN `=`-ANCHORED TOKEN, never from the exit code alone and never
# from an English sentence — the same reasoning the `advisory-state:` block below records: `=` cannot
# occur in a Python identifier, so the token is unforgeable by a test name. An absent token is NO_STATE
# rather than a quiet pass, because a leg that printed nothing compared nothing.
devfloors_advisory() {
  local out rc
  out="$("$PY" devfloors.py 2>&1)"; rc=$?
  printf '%s\n' "$out"
  ADVISORY_STATE="$(printf '%s\n' "$out" | sed -n 's/^devfloors-state=\([A-Z_]*\)$/\1/p' | tail -1)"
  ADVISORY_NOTE="$(printf '%s\n' "$out" | sed -n 's/^devfloors-note=\(.*\)$/\1/p' | tail -1)"
  if [ -z "$ADVISORY_STATE" ]; then
    ADVISORY_STATE="NO_STATE"
    ADVISORY_NOTE="devfloors.py printed no state token — nothing was compared"
  fi
  return "$rc"
}
run_advisory "devfloors" "floors from requirements.txt and requirements-dev.txt against this interpreter" devfloors_advisory

# THE WHOLE TREE, and BLOCKING since the owner's 2026-10-05 notice (see the block at the top of this
# file for why both halves changed). `ruff format --check .` reads every tracked .py under this
# directory, so there is no scope to be empty and no drifted file on main that a branch can miss by
# not touching it — which is exactly how six files stayed unformatted for a week while this leg
# printed "empty scope" and passed.
run_gate "format" "$PY" -m ruff format --check .

echo
echo "──────── capture-host gates ────────"
for i in "${!adv_names[@]}"; do
  if [ "${adv_codes[$i]}" -eq 0 ]; then
    printf '  \033[36m◦\033[0m %-11s advisory ok\n' "${adv_names[$i]}"
  else
    printf '  \033[33m◦\033[0m %-11s ADVISORY exit %s — %s\n' "${adv_names[$i]}" "${adv_codes[$i]}" "${adv_notes[$i]}"
  fi
done
# THE MACHINE-READABLE VERDICT LINE. One line, fixed prefix, `key=value` per advisory leg — the
# thing a downstream reader keys on instead of parsing an English sentence.
#
# WHY `key=value` AND NOT A BARE WORD, measured 2026-09-19: a reader grepping the bare adjective has
# no correct option. Anchored to the sentence (`^\s*mypy: .*RISEN`) it breaks on any reflow that
# keeps the word but moves it — a FALSE GREEN. Loosened to `grep -c RISEN` it matches
# `test_A_RISEN_COUNT_IS_NAMED_AS_RISEN`, which pytest prints in its short summary whenever that
# test FAILS — so the test ABOUT the token, failing, reports as the condition the token names. A
# FALSE ALARM, self-referentially. Both failure modes are properties of the prose, not of the
# reader: the test guarantees the word appears SOMEWHERE, a reader needs it as the mypy VERDICT.
#
# `=` is what closes it, and the reason is structural rather than stylistic: `=` cannot occur in a
# Python identifier, so `mypy=RISEN` is UNFORGEABLE by a test name however that test is worded.
# The collision above cannot recur for this token.
#
# ADDITIVE ON PURPOSE. Every `  mypy: …` line above is byte-unchanged: `test_check_script.py`
# asserts the word in both directions, and a peer's handoff predicate is anchored to that exact
# prefix. Restructuring the sentence to carry a status would have passed the test and silently
# returned 0 for that reader — the same anchored-pattern failure, introduced by its own fix.
adv_state_line=""
for i in "${!adv_names[@]}"; do
  adv_state_line+="${adv_names[$i]}=${adv_states[$i]:-UNSPECIFIED} "
done
printf '  advisory-state: %s\n' "${adv_state_line% }"
failed=0
for i in "${!names[@]}"; do
  if [ "${codes[$i]}" -eq 0 ]; then
    printf '  \033[32m✓\033[0m %-11s ok\n' "${names[$i]}"
  else
    printf '  \033[31m✗\033[0m %-11s FAILED (exit %s)\n' "${names[$i]}" "${codes[$i]}"
    failed=$((failed + 1))
  fi
done

# THE OBJECT (VERDICT-CONTRACT §3d, wave 2). One `tepna.verdict/1` over the blocking children, written
# beside `.mypy-latest.txt` by `checkverdict.py` from the SAME arrays the rows above were printed from —
# a missing tool (exit 127) is NOT_RUN for that child and leaves the run UNKNOWN, never FAIL and never
# a PASS over the three that ran. The exit code below STAYS the shell's verdict (§3d); the object is
# what a reader keys on instead of "all gates green". `CHECK_VERDICT_OUT` relocates the file (tests).
child_pairs=(); for i in "${!names[@]}"; do child_pairs+=("${names[$i]}=${codes[$i]}"); done
adv_args=();    for i in "${!adv_names[@]}"; do adv_args+=(--advisory "${adv_names[$i]}=${adv_states[$i]:-UNSPECIFIED}"); done
"$PY" checkverdict.py --write "$CHECK_VERDICT" "${adv_args[@]}" \
  --object "unwired=$UNWIRED_VERDICT" --object "covscope=$COVSCOPE_VERDICT" "${child_pairs[@]}" \
  || printf '  verdict: NOT WRITTEN — checkverdict.py exited %s (the exit code below is still the gate)\n' "$?"

if [ "$failed" -ne 0 ]; then
  echo
  echo "  $failed gate(s) failed — the run above contains all of them, not just the first."
  exit 1
fi
echo "  all gates green"
