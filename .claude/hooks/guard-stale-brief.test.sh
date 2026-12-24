#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# guard-stale-brief.test.sh — self-test for guard-stale-brief.sh.
#
# Builds a THROWAWAY repo with a real divergence (a brief advanced on `origin/main`
# that a branch does not have) and drives the hook exactly as the harness does: the
# tool-call JSON on stdin. A guard nobody has watched fail is not a guard — every
# DENY case below is paired with an ALLOW case that differs in ONE property, so a
# rule that fires on everything scores as loudly as one that fires on nothing.
# ═══════════════════════════════════════════════════════════════════════════════
set -uo pipefail
# A caller can hold GIT_DIR, and `git init` below would then write to that repository (tools/git-env.mjs).
# shellcheck disable=SC2046 # one word for each name
unset $(git rev-parse --local-env-vars)

# THE HOOK MUST NOT INHERIT THE RUNNING SESSION'S HATCH. `CLAUDE_ALLOW_STALE_BRIEF=1` is documented in
# command position, and that is also the position which EXPORTS it to every child — `npm run
# check` is a child, so every DENY leg below would score ALLOW and the gate would report a
# disarmed instrument as broken legs. Measured 2026-10-21: 9 of the 11 hatch-reading
# self-tests moved from PASS to RED with their own hatch exported. Gated by
# the suite group `every hatch-reading hook has a self-test its own hatch cannot disarm`, whose
# population is `.claude/hooks/` itself. A leg that WANTS the hatch sets it inline, per leg,
# which an `unset` at the top of the file does not touch.
unset CLAUDE_ALLOW_STALE_BRIEF
H="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/guard-stale-brief.sh"
# The shared needle readers. A leg whose PASS is an ABSENCE needs a reader that cannot fail to
# look, and `grep` through a pipe reads "could not look" as "not there" — row
# 2026-11-09-four-selftest-legs-print-ok-when-their-reader-fails-to-look.
_LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tools/hook-test-lib.sh"
if [ ! -r "$_LIB" ]; then printf '  REFUSE  the needle readers are unreadable at %s\n' "$_LIB" >&2; exit 2; fi
# The path is a runtime expression, so shellcheck resolves it only under -x, which no gate runs.
# shellcheck source=../../tools/hook-test-lib.sh disable=SC1091
. "$_LIB"
# ⚠ THE WRITER-FATE PAYLOAD IS SIZED FROM THE KERNEL, NOT FROM A ROUND NUMBER. `--probe-bytes` returns
# four times this box's `fs.pipe-max-size` with a 4 MiB floor, and nothing past that ceiling can be
# absorbed into a pipe. The literal 100 KB these legs used to stage looked like twice the 64 KB pipe
# buffer, but `cat` moves a file in with `copy_file_range`, which may push pages past the 16-slot
# limit up to `fs.pipe-max-size` (1048576 here). Measured 2026-10-20 against a planted non-draining
# hook, 12 trials a size: 100 KB stranded the writer 7 times, 4000 KB 12 of 12. Re-measured the same
# day under load average 20: 100 KB stranded it 35 times of 36, one batch reading 11 of 12 — so the
# RATE is the box's scheduling at that moment, not a property of the size, and a sample cannot bound
# it. The derived size needs no rate: nothing past `fs.pipe-max-size` can be absorbed at all. A leg
# that is a coin flip on a broken hook is SILENT rather than flaky, because the hook it guards drains.
# A size that cannot be derived refuses (exit 2) — it is a leg that would examine nothing.
_PROBE_TOOL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tools/hook-contract.mjs"
_PROBE_BYTES="$(node "$_PROBE_TOOL" --probe-bytes 2>/dev/null)"
case "$_PROBE_BYTES" in ''|*[!0-9]*) printf '  REFUSE  the writer-fate payload size could not be derived (%s --probe-bytes)\n' "$_PROBE_TOOL" >&2; exit 2 ;; esac

fail=0

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# ── a repo where origin/main has a brief commit the working branch lacks ────────
UP="$TMP/upstream"; WORK="$TMP/work"
git init -q --bare "$UP"
git clone -q "$UP" "$WORK" 2>/dev/null
cd "$WORK" || exit 1
git config user.email t@t; git config user.name t
mkdir -p briefs tools
printf 'v1\n' > briefs/SHARED-BRIEF.md
printf 'v1\n' > briefs/OTHER-BRIEF.md
printf 'v1\n' > DOCS-INDEX.md
printf 'v1\n' > README.md
git add -A >/dev/null; git commit -qm base
git branch -M main; git push -q origin main 2>/dev/null

# my branch, based here
git checkout -qb mine
# …meanwhile main advances, touching ONLY SHARED-BRIEF.md + DOCS-INDEX.md
git checkout -q main
printf 'v2 — a concurrent session answered §2 here\n' > briefs/SHARED-BRIEF.md
printf 'v2\n' > DOCS-INDEX.md
# README + briefs/notes.txt + docs/briefs/x.md ALSO move, so the "not in the guarded set"
# ALLOWs below differ from the DENYs in the guarded-set membership ALONE. Without this the
# fixture is a tautology: every out-of-set file was also an unmoved file, and a mutant that
# dropped the set check entirely still scored green (measured — it survived M1).
printf 'v2\n' > README.md
mkdir -p docs/briefs
printf 'v2\n' > briefs/notes.txt
printf 'v2\n' > docs/briefs/x.md
git add -A >/dev/null
git commit -qm 'concurrent: answer §2'
git push -q origin main 2>/dev/null
git checkout -q mine
git fetch -q origin main 2>/dev/null

run() { # run <file_path> ; echoes DENY or ALLOW
  printf '{"tool_input":{"file_path":"%s"}}' "$1" | bash "$H" >/dev/null 2>&1
  [ $? -eq 2 ] && echo DENY || echo ALLOW
}
expect() { # expect <want> <label> <file>
  local got; got="$(run "$3")"
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$got" "$1"; fail=$((fail+1)); fi
}

# ── A PRECONDITION NOBODY MEASURED IS NOT A PRECONDITION ────────────────────────────────────────
# Rows 2026-11-04-the-hooks-gate-flakes-on-the-worktree-creating-cd-shape and
# 2026-11-05-the-stale-brief-self-test-flake-reds-a-leg-the-row-does-not-name. Every `git` line that
# builds a fixture in this file is silenced — `git clone`, `git push`, `git fetch`, `git worktree
# add`, `git merge` and `git cherry-pick` among them. A setup that fails therefore leaves the legs
# below judging the hook over a state nobody built, and the red names the RULE.
#
# Three groups already measure their own state: the stale root beside its current worktree, then
# `MERGE_HEAD`, then `CHERRY_PICK_HEAD`. Each one hand-rolls the same `if`. `fixture` below states
# that shape once, and the six groups that carried no such line now use it.
#
# FALSIFIED 2026-11-10, one sabotage a group: each sabotage reds its OWN line, and no other
# line claims it. Three of the six changed nothing else in the 191 legs — a `$TMP/norepo` that
# IS a repo, an `$R2` that never runs `git init`, and an oversized payload of zero bytes — so
# those three legs used to pass over a state nobody built. The sabotage that reds 80 legs is the
# main fixture, which is the other reason its failure cannot be either flake arrival.
#
# ⚠ THIS EXPLAINS NEITHER FLAKE ARRIVAL. Both reds hit ONE leg, and the main fixture builds the
# state that forty legs read, so its failure reds forty. The point is narrower: a reader can now
# tell "the hook answered wrongly" from "the state the leg reads never existed". §∅ holds for a
# precondition as much as for a sample.
fixture() { # fixture <what the legs below read> <measured token> <wanted token>
  if [ "$2" = "$3" ]; then printf '  ok    fixture: %-50s %s\n' "$1" "$3"; return 0; fi
  printf '  FAIL  fixture: %s — measured %s, want %s\n' "$1" "${2:-<empty>}" "$3"
  printf '        THE LEGS BELOW WOULD JUDGE THE HOOK OVER A STATE NOBODY BUILT.\n'
  fail=$((fail + 1))
}
_fx_base="$(git -C "$WORK" merge-base HEAD origin/main 2>/dev/null)"
_fx_moved="$(git -C "$WORK" log --oneline "$_fx_base"..origin/main -- briefs/SHARED-BRIEF.md 2>/dev/null)"
fixture "the guarded brief moved on origin/main, this branch lacks it" \
  "$([ -n "$_fx_moved" ] && echo MOVED || echo UNMOVED)" MOVED
_fx_other="$(git -C "$WORK" log --oneline "$_fx_base"..origin/main -- briefs/OTHER-BRIEF.md 2>/dev/null)"
fixture "the paired control brief did NOT move" \
  "$([ -z "$_fx_other" ] && echo UNMOVED || echo MOVED)" UNMOVED

echo "### the divergence it exists to catch"
expect DENY  "brief advanced on origin/main, branch has not"        "briefs/SHARED-BRIEF.md"
expect DENY  "…absolute path resolves to the same rule"             "$WORK/briefs/SHARED-BRIEF.md"
expect DENY  "DOCS-INDEX.md is guarded for the same reason"         "DOCS-INDEX.md"

echo
echo "### the paired ALLOWs — each differs in exactly ONE property"
# same directory, same extension, same branch state — but NOT advanced upstream.
expect ALLOW "a brief that did NOT move upstream"                   "briefs/OTHER-BRIEF.md"
# advanced upstream, but not in the guarded set.
expect ALLOW "README moved upstream too — but is out of the set"    "README.md"
expect ALLOW "briefs/ non-markdown moved too — still not a brief"   "briefs/notes.txt"
expect ALLOW "docs/briefs/ moved too — 'briefs/' must ANCHOR"      "docs/briefs/x.md"

echo
echo "### §3 — a write that arrives through Bash (the matcher was a TOOL name, not a write)"
runcmd() { # runcmd <command string> ; echoes DENY or ALLOW
  jq -nc --arg c "$1" '{tool_input:{command:$c}}' | bash "$H" >/dev/null 2>&1
  [ $? -eq 2 ] && echo DENY || echo ALLOW
}
expectcmd() { # expectcmd <want> <label> <command>
  local got; got="$(runcmd "$3")"
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$got" "$1"; fail=$((fail+1)); fi
}
# The four routes the brief's own author actually used, all previously unguarded.
expectcmd DENY  "cat > a stale brief"                               "cat > briefs/SHARED-BRIEF.md <<'X'
v3
X"
expectcmd DENY  "sed -i on a stale brief"                           "sed -i 's/a/b/' briefs/SHARED-BRIEF.md"
expectcmd DENY  "python heredoc — path behind a VARIABLE"           "python3 - <<'PY'
p='briefs/SHARED-BRIEF.md'
io.open(p,'w').write('v3')
PY"
expectcmd DENY  "DOCS-INDEX.md through a redirect"                  "printf 'v3' >> DOCS-INDEX.md"

# Paired ALLOWs. Each differs in ONE property from a DENY above, and the first two are the
# ones that matter: this hook's OWN remedy names a brief, so a guard that fired on reading
# would deny its own advice.
expectcmd ALLOW "the remedy this hook prints is a READ, not a write"  "git log -p HEAD..origin/main -- 'briefs/SHARED-BRIEF.md'"
expectcmd ALLOW "grep of a stale brief is not a write"                "grep -n 'v1' briefs/SHARED-BRIEF.md | head"
expectcmd ALLOW "write-shaped, but the brief did NOT move upstream"   "sed -i 's/a/b/' briefs/OTHER-BRIEF.md"
expectcmd ALLOW "write-shaped, but out of the guarded set"            "sed -i 's/a/b/' README.md"
expectcmd ALLOW "staging a stale brief is not writing it"             "git add briefs/SHARED-BRIEF.md"

# ── The two defects measured 2026-09-02, each negated by one leg ────────────────────────────
# (1) A RUN OF >=3 '>' IS A CONFLICT MARKER, NOT A REDIRECT. This exact command — the standard
#     way to find conflict hunks after a rebase — was DENIED as a write, while being a read, and
#     being the read a session performs while doing the rebase this guard asks for.
expectcmd ALLOW "conflict-marker grep is a READ, not a redirect"      "grep -n '<<<<<<<\\|=======\\|>>>>>>>' briefs/SHARED-BRIEF.md"
# The negation: two '>' is a real append and must still be caught, so the strip cannot be widened.
expectcmd DENY  "a real >> append is still a write"                   "printf 'v3' >> briefs/SHARED-BRIEF.md"

# (2) THE INLINE HATCH. The hook runs as a separate process BEFORE the command it gates, so an
#     inline prefix never reached the env check — while the denial text and CLAUDE.md advertised it.
expectcmd ALLOW "inline hatch in command position releases it"        "CLAUDE_ALLOW_STALE_BRIEF=1 sed -i 's/a/b/' briefs/SHARED-BRIEF.md"
# ⚠ The `cd` target must be the TEST REPO, not /tmp. A first draft used /tmp and passed against the
#   UNFIXED hook — the cd-extraction resolved a non-repo, the guard failed open, and the leg proved
#   nothing. It has to reach the staleness query to be testing command-position matching at all.
expectcmd ALLOW "inline hatch after && is command position too"       "cd $WORK && CLAUDE_ALLOW_STALE_BRIEF=1 sed -i 's/a/b/' briefs/SHARED-BRIEF.md"
# A SECOND HATCH HAD NO SPELLING. The pattern read one assignment after the separator, so a bird that
# needed two hatches at once could spell only the first. Pre-fix this leg read DENY.
expectcmd ALLOW "a hatch STACKED behind another is command position too" "cd $WORK && CLAUDE_ALLOW_BLANKET_GIT=1 CLAUDE_ALLOW_STALE_BRIEF=1 sed -i 's/a/b/' briefs/SHARED-BRIEF.md"
# The negation, and the reason the match is anchored: merely NAMING the variable must not release
# the guard, or writing prose about the hatch would disable it.
expectcmd DENY  "the variable merely QUOTED does not release it"      "echo 'set CLAUDE_ALLOW_STALE_BRIEF=1 to override' >> briefs/SHARED-BRIEF.md"

echo
echo "### §3b — the interpreter arm is a READ ALLOWLIST, and an unknown form denies"
# Owner ruling 1, fleet board #1549: invert the write-verb list to a read allowlist that fails
# closed. The four forms below are the ones measured 2026-10-26 (#1437, hatches cleared, one
# command per arm) to rewrite a stale guarded doc with BOTH guards silent. Each was invisible to
# the enumeration this arm used to carry, and each must now deny.
#
# THE PRE-INVERSION CONTROL, measured 2026-10-26: this whole file was run against `origin/main`'s
# copy of the hook, from inside a checkout (the hook derives the repo root from its own location, so
# a copy under /tmp REFUSES on the payload-size probe and measures nothing). It read
# `FAIL — 9 problem(s)` with 102 ok: the four write forms above, the two unknown-form legs, the two
# post-`;` legs and the in-place perl all came back ALLOW. The other new legs pass under both hooks
# by design — they assert the guard does NOT fire, so only these nine discriminate.
expectcmd DENY  "pathlib write_text — invisible to the old verb list" "python3 -c \"import pathlib; pathlib.Path('briefs/SHARED-BRIEF.md').write_text('v3')\""
expectcmd DENY  "shutil.copy ONTO a stale brief"                     "python3 -c \"import shutil; shutil.copy('/tmp/x.md','briefs/SHARED-BRIEF.md')\""
expectcmd DENY  "os.replace ONTO a stale brief"                      "python3 -c \"import os; os.replace('/tmp/x.md','briefs/SHARED-BRIEF.md')\""
expectcmd DENY  "node appendFileSync on a stale brief"               "node -e \"require('fs').appendFileSync('briefs/SHARED-BRIEF.md','v3')\""
# THE CONTROL from that same run, and the reason the four legs above measure the inversion rather
# than a change of fixture: `writeFileSync` is the one verb the old list held, and it denied then.
expectcmd DENY  "the writeFileSync control, which denied BEFORE too" "node -e \"require('fs').writeFileSync('briefs/SHARED-BRIEF.md','v3')\""

# 🔴 THE FAIL-CLOSED DIRECTION, WHICH IS THE POINT OF THE INVERSION. Neither leg is a write, and
# neither reaches the path through a form the allowlist recognises. Both ALLOWED under the old
# enumeration. Denying them is the cost the ruling accepts: a guard that fails open on an unknown
# verb protects nothing it has not already enumerated.
expectcmd DENY  "an unknown form on a guarded path fails closed"     "python3 -c \"import mymod; mymod.roundtrip('briefs/SHARED-BRIEF.md')\""
expectcmd DENY  "…and the index is guarded on the same terms"        "python3 -c \"import mymod; mymod.roundtrip('DOCS-INDEX.md')\""

# The paired ALLOWs, without which the arm would be a blanket denial on every interpreter that
# names a brief. Each names a guarded path in program text and reaches it through a known read.
expectcmd ALLOW "open() with no mode is a read"                      "python3 -c \"print(open('briefs/SHARED-BRIEF.md').read())\""
expectcmd ALLOW "read_text() on a stale brief is a read"             "python3 -c \"import pathlib; print(pathlib.Path('briefs/SHARED-BRIEF.md').read_text())\""
expectcmd ALLOW "readFileSync on a stale brief is a read"            "node -e \"console.log(require('fs').readFileSync('briefs/SHARED-BRIEF.md','utf8'))\""

# ⚠ THE BOUNDARY OF THE INVERSION, PINNED AS TWO LEGS. A script FILE's source is not text this
# hook can read: `node tools/ste-lint.mjs briefs/X-BRIEF.md` names the path as an ARGUMENT and does
# its work inside a file the hook never opens. So the allowlist judges INLINE program text only.
# Failing closed over command text instead would deny every brief-reading tool in this repo on its
# first use — the allowlist-on-the-wrong-axis defect `capture-host/nights_index.py:97` records.
expectcmd ALLOW "a script FILE naming a brief is not program text"   "node tools/ste-lint.mjs briefs/SHARED-BRIEF.md"
# …and the flag that is NOT an inline program must not drag the clause in as program text.
expectcmd ALLOW "a long flag ending in 'e' is not an inline program" "node tools/ste-lint.mjs --trace briefs/SHARED-BRIEF.md"
# The same script file with a redirect, which the FIRST arm catches in command text as before.
expectcmd DENY  "…but a redirect beside that script IS command text" "node tools/ste-lint.mjs --json > briefs/SHARED-BRIEF.md"

# 🔴 THE SPLITTER LEG, which is the defect this unit measured in its own first draft. A `;` inside
# a quoted payload is NOT a clause boundary, and a `tr`-based split cut the flag away from the path.
# Both legs below read ALLOW under that split and DENY under the tokenizer that replaced it.
expectcmd DENY  "a ';' inside the quoted payload is not a boundary"  "python3 -c \"import pathlib; pathlib.Path('briefs/SHARED-BRIEF.md').write_text('v3')\""
expectcmd DENY  "…and the same for an unknown form after a ';'"      "python3 -c \"import mymod; mymod.roundtrip('briefs/SHARED-BRIEF.md')\""
# The paired ALLOW the tokenizer buys: a READ of a guarded path in one clause, and an unrelated
# inline program in another. A splitter that kept whole clauses would hand the path to the program.
expectcmd ALLOW "a read clause beside an unrelated inline program"   "grep -n v1 briefs/SHARED-BRIEF.md && node -e \"console.log(1)\""

# An in-place perl names its target as an ARGUMENT, so no program-text rule can reach it. It is the
# in-place sed one word apart, and the old verb list saw neither.
expectcmd DENY  "an in-place perl on a stale brief"                  "perl -pi -e 's/a/b/' briefs/SHARED-BRIEF.md"
expectcmd ALLOW "…and a perl with no -i flag is not a write"         "perl -ne 'print if /v1/' briefs/SHARED-BRIEF.md"

# The hatch, in command position, over the hardest of the new denials. The denial names it, so a
# session that meets an unknown form has one documented way past it.
expectcmd ALLOW "the hatch releases a new fail-closed denial"        "CLAUDE_ALLOW_STALE_BRIEF=1 python3 -c \"import mymod; mymod.roundtrip('briefs/SHARED-BRIEF.md')\""

echo
echo "### THE TARGET SCAN — a guarded path written as DATA is not a write of that path"
# Residue 2026-10-26-a-guarded-path-written-as-data-reads-as-a-write-of-that-path. The interpreter
# arm used to deny on a write verb standing ANYWHERE in the program, so a report written to a temp
# file denied because its CONTENT quoted a brief. The scan now resolves the TARGET slot of each
# write form, one level through a literal assignment, and reads the verdict off that path alone.
# Each ALLOW below differs from the DENY above it in one property: WHERE the guarded path sits.
expectcmd ALLOW "a report elsewhere may quote a brief in its content"  "python3 - <<'PY'
open('$TMP/elsewhere.txt', 'w').write('the rows live in briefs/SHARED-BRIEF.md')
PY"
expectcmd DENY  "…and the same call with the brief as the target"      "python3 - <<'PY'
open('briefs/SHARED-BRIEF.md', 'w').write('the rows live here')
PY"
expectcmd ALLOW "…target behind a variable, resolving outside the repo" "python3 - <<'PY'
p = '$TMP/elsewhere.txt'
open(p, 'w').write('the rows live in briefs/SHARED-BRIEF.md')
PY"
expectcmd DENY  "…and the same variable resolving TO the brief"        "python3 - <<'PY'
p = 'briefs/SHARED-BRIEF.md'
open(p, 'w').write('v3')
PY"
expectcmd ALLOW "a node report elsewhere, the brief named in the JSON" "node -e \"require('fs').writeFileSync('$TMP/r.json', JSON.stringify({doc:'briefs/SHARED-BRIEF.md'}))\""
expectcmd DENY  "…and the same writeFileSync behind a const"           "node -e \"const p='briefs/SHARED-BRIEF.md'; require('fs').writeFileSync(p,'v3')\""
expectcmd ALLOW "reading the brief and writing a summary elsewhere"    "python3 - <<'PY'
s = open('briefs/SHARED-BRIEF.md').read()
open('$TMP/elsewhere.txt', 'w').write(s[:10])
PY"
expectcmd ALLOW "a with-open handle pointing outside the repo"         "python3 - <<'PY'
with open('$TMP/elsewhere.txt', 'w') as fh:
    fh.write('briefs/SHARED-BRIEF.md')
PY"
expectcmd DENY  "…and the same handle opened on the brief"             "python3 - <<'PY'
with open('briefs/SHARED-BRIEF.md', 'w') as fh:
    fh.write('v3')
PY"
# A copy READS its first argument and WRITES its last, so the direction decides the verdict. The
# move family is the pair that bites: `Path(x).replace(y)` moves the RECEIVER onto its argument,
# the opposite slot from `.write_text(` — and `.replace(` is also the string method, so an
# unresolvable receiver there is a SKIP rather than a denial.
expectcmd ALLOW "a copy FROM the brief is a read of it"                "python3 -c \"import shutil; shutil.copy('briefs/SHARED-BRIEF.md','$TMP/copy.md')\""
expectcmd DENY  "…and a copy ONTO the brief is a write of it"          "python3 -c \"import shutil; shutil.copy('$TMP/copy.md','briefs/SHARED-BRIEF.md')\""
expectcmd DENY  "a move onto the brief names arg 1, not the receiver"  "python3 -c \"import pathlib; pathlib.Path('$TMP/copy.md').replace('briefs/SHARED-BRIEF.md')\""
expectcmd ALLOW "…and a string .replace() is no file move at all"      "python3 - <<'PY'
s = open('briefs/SHARED-BRIEF.md').read().replace('v1', 'v2')
open('$TMP/elsewhere.txt', 'w').write(s)
PY"
# THE SCAN SUBTRACTS DENIALS, so every arm it cannot read must fail closed. These three are the
# whole of that: a target it cannot resolve, a program that writes through a shell, and text it
# cannot tokenize. An `awk` that will not run leaves the scan empty, which is the fourth — the old
# verb rule then answers, unchanged.
expectcmd DENY  "an unresolvable target fails closed"                  "python3 - <<'PY'
import sys
# the rows live in briefs/SHARED-BRIEF.md
open(sys.argv[1], 'w').write('v3')
PY"
# ⚠ THE SHELL-OUT LEG CARRIES NO `cp` AND NO `mv`. Written with `os.system('cp x briefs/…')` it
# denies on the clause-adjacency arm instead, two arms earlier, and scores green while the arm it
# claims to cover never runs. A leg must be unreachable by every rule but the one it names.
expectcmd DENY  "a program that shells out fails closed"               "python3 - <<'PY'
import subprocess
# the rows live in briefs/SHARED-BRIEF.md
subprocess.run(['/bin/true'])
PY"
expectcmd DENY  "an unterminated literal fails closed"                 "python3 - <<'PY'
# briefs/SHARED-BRIEF.md is the doc, and this apostrophe (don't) closes no literal
open('$TMP/elsewhere.txt', 'w').write('v3')
PY"
echo
echo "### THE BUILT TARGET — the path spelled in no one place"
# This block was a KNOWN GAP reading ALLOW until `resolve` learned to join pieces. The full path
# never appears in the program text, so the interpreter arm's gate never opened. The repair is not a
# gate at all: the scan runs ungated, and ONLY its affirmative verdict denies. Its other denials say
# what it could not read, and every script writing to a computed path produces one of those.
expectcmd DENY  "a target built by concatenation"                      "python3 - <<'PY'
d = 'briefs/'
open(d + 'SHARED-BRIEF.md', 'w').write('v3')
PY"
expectcmd DENY  "the same join over three pieces"                      "python3 - <<'PY'
d = 'briefs/'
stem = 'SHARED-BRIEF'
open(d + stem + '.md', 'w').write('v3')
PY"
# ⚠ CONTROL 1 — THE AFFIRMATIVE VERDICT IS THE ONLY ONE THIS ARM MAY ACT ON. A join that resolves
# to a path naming no brief must stay ALLOW, and this is the leg that fails if the arm ever starts
# honouring the scan's `cannot resolve` denials with no gate in front of them.
expectcmd ALLOW "a join that resolves to a path with no brief in it"   "python3 - <<'PY'
d = '$TMP/'
open(d + 'elsewhere.txt', 'w').write('v3')
PY"
# ⚠ CONTROL 2 — A PIECE THAT IS A CALL IS NOT A PIECE, and this is the remaining blind spot, pinned
# as behaviour the guard has. The return value of a call is not knowable here, so the target stays
# unresolved, and with no guarded path in the program text no arm fires.
expectcmd ALLOW "KNOWN GAP: a piece of the join is a call"             "python3 - <<'PY'
import os
open(os.environ['D'] + 'SHARED-BRIEF.md', 'w').write('v3')
PY"
# ⚠ CONTROL 3 — an AMBIGUOUS variable resolves to nothing, by the rule that shipped with the scan.
# Two assignments make the prefix unknowable, so the join cannot be completed either.
expectcmd ALLOW "KNOWN GAP: the prefix is assigned twice"              "python3 - <<'PY'
d = 'briefs/'
d = 'elsewhere/'
open(d + 'SHARED-BRIEF.md', 'w').write('v3')
PY"

echo
echo "### THE ARGV CHANNEL — the path in the argument list, the write in the program"
# The argv row was this block's second KNOWN GAP until the arm below it in the hook joined the two
# channels. Neither half is a write on its own: the command line carries a guarded path and no verb,
# the program carries a write whose target the scan cannot resolve. The join is the TARGET SLOT, so
# the four controls under each DENY are the ones that say the arm reads a slot and not a path.
expectcmd DENY  "a target handed in through argv"                      "python3 - briefs/SHARED-BRIEF.md <<'PY'
import sys
open(sys.argv[1], 'w').write('v3')
PY"
expectcmd DENY  "the same, with the program inline and argv after it"  "python3 -c \"import sys; open(sys.argv[1], 'w').write('v3')\" briefs/SHARED-BRIEF.md"
# ⚠ CONTROL 1 — THE ARM MUST NOT FIRE ON AN EMPTY PROGRAM. This is the catastrophe the design brief
# names: widen the interpreter gate to the command line and every brief-reading tool in this repo
# denies on its first use, because that gate fails closed on an unknown read form. Here there is no
# program text at all, so the arm never runs. Leg 193's `ste-lint` call is the same statement.
expectcmd ALLOW "a script FILE plus a brief is not a program"          "python3 tools/reads.py briefs/SHARED-BRIEF.md"
# ⚠ CONTROL 2 — a RESOLVED target that is not guarded. The scan answers ALLOW, so the slot question
# is never asked, and a guarded path in argv does not make a write elsewhere a write of the brief.
expectcmd ALLOW "argv names a brief, the write resolves elsewhere"     "python3 - briefs/SHARED-BRIEF.md <<'PY'
import sys
open('$TMP/elsewhere.txt', 'w').write('v3')
PY"
# ⚠ CONTROL 3 — a program with no write. The scan answers NOWRITE, which is the common case for
# every reader that takes its path as an argument.
expectcmd ALLOW "argv names a brief and the program only reads"        "python3 - briefs/SHARED-BRIEF.md <<'PY'
import sys
print(open(sys.argv[1]).read())
PY"
# ⚠ CONTROL 4 — the other half alone. An argv write with no guarded path in the argument list is
# the shape of every ordinary script, and nothing here may touch it.
expectcmd ALLOW "an argv write whose argument is not a brief"          "python3 - $TMP/elsewhere.txt <<'PY'
import sys
open(sys.argv[1], 'w').write('v3')
PY"

echo
echo "### WHAT THE DENIAL SAYS — the verdict is not the only thing a reader has to act on"
# Residue 2026-10-26-a-guarded-path-written-as-data-reads-as-a-write-of-that-path. The interpreter
# arm cannot see its target, so a program that writes elsewhere and merely NAMES a guarded doc is
# denied the same way as one that writes it. Whether the arm narrows is a call the owner holds, and
# none of the legs here move a verdict. They pin the TEXT, because the text is what tells an operator
# which of the two cases they are in. Every needle below is paired with a command that must NOT
# print it — a line the block prints unconditionally would otherwise score as loudly as a real one.
saysof() { # saysof <command string> ; echoes the hook's stderr, the denial text
  # shellcheck disable=SC2069  # deliberate: stdout goes to /dev/null and the leg reads the hook's STDERR.
  jq -nc --arg c "$1" '{tool_input:{command:$c}}' | bash "$H" 2>&1 >/dev/null
}
saysof_f() { # saysof_f <file_path> ; same, for an Edit/Write payload
  # shellcheck disable=SC2069  # deliberate: stdout goes to /dev/null and the leg reads the hook's STDERR.
  printf '{"tool_input":{"file_path":"%s"}}' "$1" | bash "$H" 2>&1 >/dev/null
}
# A NEEDLE-ON-A-MESSAGE FAIL IS UNREADABLE WITHOUT THE MESSAGE. Residue
# 2026-11-04-the-hooks-gate-flakes-on-the-worktree-creating-cd-shape: one leg redded under the full
# `npm run check` over a diff that touched no hook, and the red named the RULE rather than the text,
# so the reader could not tell three states apart - the hook printed nothing, the hook denied
# without the block under test, or the block named another path. Reproduced 2026-11-05 at one red in
# 30 runs of this file 6-way concurrent, and on a DIFFERENT leg, so the next arrival will not be the
# leg that row names. Every failure that judges captured text now prints that text.
dump_msg() { # dump_msg <what was judged> <text>
  printf '        -- what the hook said about %s (%s bytes) --\n' "$1" "${#2}"
  if [ -z "$2" ]; then printf '        (nothing: the hook printed no diagnostic at all)\n'
  else printf '%s\n' "$2" | sed 's/^/        | /'; fi
}

# ── A NEEDLE FAILURE HAS THREE CAUSES, AND A ONE-SHOT FLAKE OFFERS NO SECOND CHANCE ─────────────
# Rows 2026-11-04-the-hooks-gate-flakes-on-the-worktree-creating-cd-shape and
# 2026-11-05-the-stale-brief-self-test-flake-reds-a-leg-the-row-does-not-name. One red arrived in 30
# runs 6-way concurrent over no diff, and 310 later runs reproduced nothing, so the next arrival is
# the only evidence anyone gets. Printing the judged text tells a reader WHAT the hook said. It
# still reports three different causes as one line, and §∅ holds for a capture as much as for a
# sample: an empty capture is not a text difference, and neither is a capture that ended early.
#
# The hook writes its whole diagnostic in ONE `cat >&2` heredoc (guard-stale-brief.sh:869), measured
# 2026-11-06 at 1949, 1951, 2017, 2053 and 2584 bytes over all five arms. Every one sits under
# PIPE_BUF, so each is a single atomic write, and all five close with the same line. Two needles 56
# bytes apart inside ONE assignment (guard-stale-brief.sh:760) cannot arrive separately from that.
# A failing leg therefore re-captures the SAME command once and classifies the pair.
# A RECIPE IS A SHAPE, NOT A GUESS, AND THERE ARE SIX SHAPES. Each capture helper in this file
# drives the hook its own way: plain stdin, an Edit/Write payload, the JSON `bashrun`, a run from a
# named cwd, and the two PATH-shimmed drives that break a reader on purpose. A leg whose shape has
# no recipe prints no cause at all, while the closing note of this file promises a cause on every
# failure. Measured 2026-11-11 before this change: 38 legs judged captured text and 22 of them
# could re-run. The two-field recipes carry a tab between their fields, because every command here
# holds spaces and none holds a tab. `bashrun` counts a problem of its own on an unparseable
# payload; a recapture runs it inside `$( )`, so that count cannot reach this shell.
_TAB="$(printf '\t')"
_recapture() { # _recapture cmd:|file:|bash:|blind:<payload> | from:|awk:<field><TAB><command>
  local _p _one _two
  case "$1" in
    cmd:*)   saysof "${1#cmd:}" ;;
    file:*)  saysof_f "${1#file:}" ;;
    bash:*)  bashrun "${1#bash:}" ;;
    blind:*) saysof_blind "${1#blind:}" ;;
    from:*|awk:*)
      _p="${1#*:}"; _one="${_p%%"$_TAB"*}"; _two="${_p#*"$_TAB"}"
      if [ "$_one" = "$_p" ]; then
        printf 'REFUSE: a %s: recipe carries no tab between its two fields' "${1%%:*}"
      elif [ "${1%%:*}" = from ]; then msgcmd_from "$_one" "$_two"
      else saysof_awk "$_one" "$_two"; fi ;;
    *) printf 'REFUSE: a recapture recipe with no cmd:, file:, bash:, blind:, from: or awk: prefix' ;;
  esac
}
# ── THE READER MUST NOT BE ABLE TO FAIL TO LOOK ──────────────────────────────────
# Row 2026-11-09-guard-selftest-reads-a-failed-reader-as-an-absent-needle, and then row
# 2026-11-09-four-selftest-legs-print-ok-when-their-reader-fails-to-look for the three other hook
# self-tests that needed the same reader. `says` therefore lives in `tools/hook-test-lib.sh`,
# sourced at the top of this file, and its header carries the measurement, the three states a
# piped `grep -qF` folds into one word, and the reason the quotes in the pattern are load-bearing.
classify() { # classify <first text> <retry text> <needle> ; one token naming the cause
  local a=ABSENT b=ABSENT
  says "$3" "$1" && a=PRESENT
  says "$3" "$2" && b=PRESENT
  if [ -z "$1" ] && [ -z "$2" ]; then printf 'NO-OUTPUT-TWICE'
  elif [ -z "$1" ]; then printf 'FIRST-CAPTURE-EMPTY'
  elif [ "$a" != "$b" ]; then printf 'NOT-REPRODUCIBLE'
  else printf 'STABLE-TEXT'; fi
}
_cause_note() { # _cause_note <token> ; where the token sends the reader
  case "$1" in
    NO-OUTPUT-TWICE)     printf 'the hook printed nothing on either run, so no arm fired: read the arm selection' ;;
    FIRST-CAPTURE-EMPTY) printf 'run one printed nothing and run two printed, so the capture failed and the hook held' ;;
    NOT-REPRODUCIBLE)    printf 'two runs of one command disagree, which is the logged flake rather than your diff' ;;
    STABLE-TEXT)         printf 'both runs agree, so the text really differs: your diff, or another arm answered' ;;
    *)                   printf 'unclassified token, so treat the pair above as the evidence' ;;
  esac
}
# EVERY LEG THAT JUDGES CAPTURED TEXT IS COUNTED, AND THE COUNTS ARE THEMSELVES A LEG. The closing
# note of this file promises that every failure names one of four causes. That promise is only as
# wide as the recipes, so the two counters below measure its width while the legs run, and a leg at
# the foot of this file reds when a text-judging leg carries no recipe. A source scan cannot measure
# this: a recipe reaches a leg through a variable as often as through a literal.
_legs_text=0
_legs_recap=0
_countleg() { # _countleg <recipe or empty> ; one text-judging leg, and whether it can re-run
  _legs_text=$((_legs_text+1))
  if [ -n "${1:-}" ]; then _legs_recap=$((_legs_recap+1)); fi
}
_failnote() { # _failnote <label> <needle> <text> [<recipe>] ; the cause block under a failed leg
  local retry verdict
  printf '        needle: %s\n' "$2"; dump_msg "$1" "$3"
  if [ -n "${4:-}" ]; then
    retry="$(_recapture "$4")"
    verdict="$(classify "$3" "$retry" "$2")"
    printf '        the same command re-run: %s bytes against %s · CAUSE: %s\n' "${#retry}" "${#3}" "$verdict"
    printf '        %s\n' "$(_cause_note "$verdict")"
    if [ "$retry" != "$3" ]; then dump_msg "the same command re-run" "$retry"; fi
  else
    printf '        no recapture recipe on this leg, so the cause stays unclassified\n'
  fi
}
expectsays() { # expectsays <PRESENT|ABSENT> <label> <needle> <text> [<recapture recipe>]
  local got
  _countleg "${5:-}"
  if says "$3" "$4"; then got=PRESENT; else got=ABSENT; fi
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$got" "$1"; fail=$((fail+1))
    _failnote "$2" "$3" "$4" "${5:-}"
  fi
}
# ONE LEG READS TWO NEEDLES, because the hook may state a distance or state that it has none. The
# cause block classifies on the FIRST needle, which is the one the leg is named for.
expectsays2() { # expectsays2 <PRESENT|ABSENT> <label> <needle> <alternate needle> <text> <recipe>
  local got
  _countleg "${6:-}"
  if says "$3" "$5" || says "$4" "$5"; then got=PRESENT; else got=ABSENT; fi
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$got" "$1"; fail=$((fail+1))
    printf '        the alternate needle this leg also accepts: %s\n' "$4"
    _failnote "$2" "$3" "$5" "${6:-}"
  fi
}

# These needles used to hang on the data case, which now ALLOWs and therefore says nothing. The
# denial that still carries the program-text vocabulary is the one the scan CANNOT resolve: the
# target is an argv element and a guarded path stands in the program as prose. That is the arm
# where an operator most needs to be told which of the two cases they are in, because the hook is
# refusing on what it could not read rather than on what it saw.
_unres_cmd="python3 - <<'PY'
import sys
# the rows live in briefs/SHARED-BRIEF.md
open(sys.argv[1],'w').write('v3')
PY"
_unres_msg="$(saysof "$_unres_cmd")"
expectsays PRESENT "an unresolved target names the scan that refused"     "a write whose target this scan cannot resolve" "$_unres_msg" "cmd:$_unres_cmd"
expectsays PRESENT "…and quotes the expression it could not resolve"      "sys.argv[1]" "$_unres_msg" "cmd:$_unres_cmd"
expectsays PRESENT "…and says the path was read in program text alone"    "read ONLY inside a heredoc the shell hands to an interpreter" "$_unres_msg" "cmd:$_unres_cmd"
expectsays PRESENT "…and warns that every path sat inside the program"    "EVERY PATH ABOVE WAS READ INSIDE PROGRAM TEXT ALONE" "$_unres_msg" "cmd:$_unres_cmd"
expectsays PRESENT "…and names the candidate set as a candidate set"      "which is a candidate set and not a target" "$_unres_msg" "cmd:$_unres_cmd"
# The arm's OTHER two fail-closed reasons say what they could not read, and never borrow the
# resolved wording. A denial that names the wrong reason sends the reader to the wrong remedy.
_shell_cmd="python3 - <<'PY'
import subprocess
# the rows live in briefs/SHARED-BRIEF.md
subprocess.run(['/bin/true'])
PY"
_shell_msg="$(saysof "$_shell_cmd")"
expectsays PRESENT "a shell-out says the channel is unreadable"           "shells out" "$_shell_msg" "cmd:$_shell_cmd"
expectsays ABSENT  "…and claims no resolved target"                       "target IS a guarded path" "$_shell_msg" "cmd:$_shell_cmd"
# And the data case, which the scan cleared, prints nothing at all: no verdict, so no text.
_data_cmd="python3 - <<'PY'
p='$TMP/elsewhere.txt'
open(p,'w').write('briefs/SHARED-BRIEF.md holds the rows')
PY"
_data_msg="$(saysof "$_data_cmd")"
expectsays ABSENT  "a cleared data mention prints no denial at all"       "STALE BRIEF" "$_data_msg" "cmd:$_data_cmd"

# The ARGV arm's denial is the one that must NOT borrow the program-text vocabulary. The guarded
# path stands in the command line there, so the candidate-set wording is truthful and the
# program-text warning would send the reader to look in the wrong place for the path.
_argv_cmd="python3 - briefs/SHARED-BRIEF.md <<'PY'
import sys
open(sys.argv[1],'w').write('v3')
PY"
_argv_msg="$(saysof "$_argv_cmd")"
expectsays PRESENT "the argv arm names the slot it read"                 "target the program reads from its own arguments" "$_argv_msg" "cmd:$_argv_cmd"
expectsays PRESENT "…and names the other channel it joined"               "a guarded path in the interpreter" "$_argv_msg" "cmd:$_argv_cmd"
expectsays ABSENT  "…and does NOT claim the path sat in program text"     "EVERY PATH ABOVE WAS READ INSIDE PROGRAM TEXT ALONE" "$_argv_msg" "cmd:$_argv_cmd"

# The BUILT-TARGET denial is the only one in this hook that can name a certain target, because the
# scan resolved it. So it must say the joined value, and it must not describe a candidate set.
_join_cmd="python3 - <<'PY'
d = 'briefs/'
open(d + 'SHARED-BRIEF.md', 'w').write('v3')
PY"
_join_msg="$(saysof "$_join_cmd")"
expectsays PRESENT "a joined target is named in the denial"              "briefs/SHARED-BRIEF.md" "$_join_msg" "cmd:$_join_cmd"
expectsays PRESENT "…and the source says the target is certain"            "so the target is certain" "$_join_msg" "cmd:$_join_cmd"
expectsays ABSENT  "…and never calls it a candidate set"                   "which is a candidate set and not a target" "$_join_msg" "cmd:$_join_cmd"

# The control, differing in ONE property: the write verb stands in the command beside the path.
_sed_cmd="sed -i 's/a/b/' briefs/SHARED-BRIEF.md"
_sed_msg="$(saysof "$_sed_cmd")"
expectsays PRESENT "an in-place sed is named as the shape that fired"      "an in-place sed" "$_sed_msg" "cmd:$_sed_cmd"
expectsays PRESENT "…and the path is reported in the command text"         "read in the command text" "$_sed_msg" "cmd:$_sed_cmd"
expectsays ABSENT  "…and the program-text warning is NOT printed"          "EVERY PATH ABOVE WAS READ INSIDE PROGRAM TEXT ALONE" "$_sed_msg" "cmd:$_sed_cmd"
expectsays ABSENT  "…and no interpreter verb is claimed"                   "an interpreter write verb" "$_sed_msg" "cmd:$_sed_cmd"

# A redirect reaches the first arm, which DOES test adjacency, so the shape says so.
_redir_cmd="printf 'v3' >> briefs/SHARED-BRIEF.md"
_redir_msg="$(saysof "$_redir_cmd")"
expectsays PRESENT "a redirect names the clause-adjacent shape"            "standing in the same clause as the guarded path" "$_redir_msg" "cmd:$_redir_cmd"

# A payload path is the one case with no heuristic in it at all, and the text must not pretend to one.
_pay_path="briefs/SHARED-BRIEF.md"
_pay_msg="$(saysof_f "$_pay_path")"
expectsays PRESENT "a payload path is reported as named by the payload"    "named by the tool payload" "$_pay_msg" "file:$_pay_path"
expectsays PRESENT "…and the source line says the target is certain"       "so the target is certain" "$_pay_msg" "file:$_pay_path"
expectsays ABSENT  "…and claims no write shape it never tested"            "WHY THIS COMMAND READS AS A WRITE: a" "$_pay_msg" "file:$_pay_path"

echo
echo "### THE INSTRUMENT ITSELF — a needle failure above must name which of four causes it is"
# A classifier nobody has watched decide is worth no more than the unclassified line it replaced.
# Each leg below drives classify() over a pair that reads one way only. The live leg proves the
# recipe reaches the hook, and the last one proves an unprefixed recipe refuses rather than guesses.
expectis() { # expectis <want> <label> <got>
  if [ "$3" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$3"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$3" "$1"; fail=$((fail+1)); fi
}
expectis NO-OUTPUT-TWICE     "two silent runs read as no arm firing"            "$(classify "" "" "a needle")"
expectis FIRST-CAPTURE-EMPTY "a silent run beside a loud one reads as a cut"    "$(classify "" "holds a needle here" "a needle")"
expectis NOT-REPRODUCIBLE    "a needle on one run alone reads as the flake"     "$(classify "holds nothing" "holds a needle here" "a needle")"
expectis STABLE-TEXT         "two runs that agree read as a real difference"    "$(classify "holds nothing" "holds nothing either" "a needle")"
_live="$(_recapture "cmd:$_argv_cmd")"
expectis PRESENT             "a live recapture reproduces the argv denial"      "$(says "target the program reads from its own arguments" "$_live" && echo PRESENT || echo ABSENT)"
expectis REFUSE              "an unprefixed recipe refuses instead of guessing" "$(_recapture 'briefs/SHARED-BRIEF.md' | cut -d: -f1)"
for _tok in NO-OUTPUT-TWICE FIRST-CAPTURE-EMPTY NOT-REPRODUCIBLE STABLE-TEXT; do
  if [ -n "$(_cause_note "$_tok")" ]; then echo "  ok    the cause note for $_tok reaches the reader"
  else echo "  FAIL  $_tok carries no cause note, so the token tells a reader nothing"; fail=$((fail+1)); fi
done

# ⚠ THE READER IS UNDER TEST TOO. The row is
# 2026-11-09-guard-selftest-reads-a-failed-reader-as-an-absent-needle, and the old shape read a
# reader that could not look as an absent needle. classify
# turned two such reads into STABLE-TEXT. These legs pin the three properties the new reader has and
# the old one did not. The last pair is the regression. It runs the OLD idiom against a reader that
# exits 2, over a text that HOLDS the needle, and shows which word that produced.
expectis PRESENT "a needle holding * and [ and ? reads as literal text" \
  "$(says 'a*b[c]?' 'x a*b[c]? y' && echo PRESENT || echo ABSENT)"
expectis ABSENT  "…and that needle does not glob onto text it never holds" \
  "$(says 'a*b[c]?' 'x azzb y' && echo PRESENT || echo ABSENT)"
_big="$(printf '%0200000d' 0)holds a needle here"
expectis PRESENT "a 200000-byte text, over the 64 KiB pipe buffer, still reads" \
  "$(says 'holds a needle here' "$_big" && echo PRESENT || echo ABSENT)"
_cannot_look() { return 2; } # a reader that FAILED: grep exits 2 on an error, not on a miss
expectis ABSENT  "THE OLD IDIOM: a reader exiting 2 over text that HOLDS the needle" \
  "$(printf '%s' 'holds a needle here' | _cannot_look && echo PRESENT || echo ABSENT)"
expectis PRESENT "…and the new reader reads that same text as PRESENT" \
  "$(says 'a needle' 'holds a needle here' && echo PRESENT || echo ABSENT)"
unset _big

echo
echo "### escape hatch + degenerate inputs"
got="$(printf '{"tool_input":{"file_path":"briefs/SHARED-BRIEF.md"}}' | CLAUDE_ALLOW_STALE_BRIEF=1 bash "$H" >/dev/null 2>&1; [ $? -eq 2 ] && echo DENY || echo ALLOW)"
if [ "$got" = ALLOW ]; then echo "  ok    CLAUDE_ALLOW_STALE_BRIEF=1 releases it"
else echo "  FAIL  escape hatch did not release"; fail=$((fail+1)); fi
expect ALLOW "no file_path in the payload"                          ""
got="$(printf 'not json' | bash "$H" >/dev/null 2>&1; [ $? -eq 2 ] && echo DENY || echo ALLOW)"
if [ "$got" = ALLOW ]; then echo "  ok    malformed payload fails OPEN, never blocks blindly"
else echo "  FAIL  malformed payload denied"; fail=$((fail+1)); fi

echo
echo "### fails OPEN outside a repo (a git hiccup must not block all doc edits)"
mkdir -p "$TMP/norepo/briefs"; printf 'x\n' > "$TMP/norepo/briefs/A.md"
# The ALLOW below wants the no-repo case. A dir that IS in a repo with no moved brief also allows,
# so an unmeasured setup turns this leg vacuous rather than red.
fixture "the no-repo dir sits outside every git repo" \
  "$(git -C "$TMP/norepo" rev-parse --show-toplevel >/dev/null 2>&1 && echo IN-A-REPO || echo OUTSIDE)" OUTSIDE
got="$(cd "$TMP/norepo" && printf '{"tool_input":{"file_path":"briefs/A.md"}}' | bash "$H" >/dev/null 2>&1; [ $? -eq 2 ] && echo DENY || echo ALLOW)"
if [ "$got" = ALLOW ]; then echo "  ok    no git repo ⇒ ALLOW"
else echo "  FAIL  denied outside a repo"; fail=$((fail+1)); fi
# a repo with no origin/main at all
R2="$TMP/noremote"; mkdir -p "$R2/briefs"; (cd "$R2" && git init -q . && git config user.email t@t && git config user.name t && printf 'x\n' > briefs/A.md && git add -A >/dev/null && git commit -qm x)
# Same vacuity in the other direction: a `git init` that failed leaves NO repo, which allows for
# the reason the leg above already covers. This leg needs a repo that carries no `origin/main`.
fixture "the no-remote repo is a repo, and carries no origin/main" \
  "$(git -C "$R2" rev-parse --git-dir >/dev/null 2>&1 \
      && { git -C "$R2" rev-parse --verify -q origin/main >/dev/null 2>&1 && echo HAS-ORIGIN || echo NO-ORIGIN; } \
      || echo NOT-A-REPO)" NO-ORIGIN
got="$(cd "$R2" && printf '{"tool_input":{"file_path":"briefs/A.md"}}' | bash "$H" >/dev/null 2>&1; [ $? -eq 2 ] && echo DENY || echo ALLOW)"
if [ "$got" = ALLOW ]; then echo "  ok    no origin/main ⇒ ALLOW"
else echo "  FAIL  denied with no origin/main"; fail=$((fail+1)); fi

echo
echo "### the message names the commits (a bare refusal teaches nothing)"
msg="$(cd "$WORK" && printf '{"tool_input":{"file_path":"briefs/SHARED-BRIEF.md"}}' | bash "$H" 2>&1 >/dev/null)"
for want in "answer §2" "rebase-safe" "CLAUDE_ALLOW_STALE_BRIEF" "git log -p"; do
  if grep -qF -- "$want" <<<"$msg"; then echo "  ok    message carries '$want'"
  else echo "  FAIL  message missing '$want'"; fail=$((fail+1)); fi
done

echo
echo "### the WIRING — a hook that is not wired is inert, however green its behaviour reads"
# This is the §3 defect one level up: the guard was correct and simply never ran for Bash.
# Nothing else in the tree reads .claude/settings.json, so a silent unwiring — or a widened
# matcher quietly reverted — would leave every case above passing.
S="$(cd "$(dirname "$H")/.." && pwd)/settings.json"
if [ -f "$S" ]; then
  wired="$(jq -r --arg h guard-stale-brief.sh '
    [.hooks.PreToolUse[]? | select(any(.hooks[]?; .command | test($h))) | .matcher] | sort | join(",")
  ' "$S" 2>/dev/null)"
  case "$wired" in
    *"Edit|Write"*) echo "  ok    wired for Edit|Write" ;;
    *) echo "  FAIL  not wired for Edit|Write (matchers: '$wired')"; fail=$((fail+1)) ;;
  esac
  case "$wired" in
    *Bash*) echo "  ok    wired for Bash — §3, where computed edits arrive" ;;
    *) echo "  FAIL  not wired for Bash — a heredoc/sed -i/redirect write bypasses this guard"; fail=$((fail+1)) ;;
  esac
  # An `if:` clause on THIS entry would silently re-open §3 for every non-matching command.
  unconditional="$(jq -r --arg h guard-stale-brief.sh '
    [.hooks.PreToolUse[]? | select(.matcher | test("Bash")) | .hooks[]? | select(.command | test($h)) | (.["if"] // "none")] | join(",")
  ' "$S" 2>/dev/null)"
  if [ "$unconditional" = "none" ]; then echo "  ok    the Bash entry is unconditional (no 'if:' narrowing it)"
  else echo "  FAIL  the Bash entry carries if='$unconditional' — commands outside it bypass the guard"; fail=$((fail+1)); fi
else
  echo "  FAIL  .claude/settings.json not found at $S"; fail=$((fail+1))
fi

echo
echo "### THE TREE THE HOOK MEASURES — every case above runs with cwd INSIDE the repo under test,"
echo "### so hook-cwd and edit-target are the SAME tree by construction and cannot disagree."
# 0 That is why this file passed while the guard was a repo-wide no-op. CLAUDE.md mandates worktrees,
#   so the real deployment ALWAYS has hook-cwd (= $CLAUDE_PROJECT_DIR, the shared root) different from
#   the tree being edited. Two independent defects appear only when they differ:
#     - `root="$(git rev-parse --show-toplevel)"` resolves in the hook's cwd, so `rel="${f#"$root"/}"`
#       fails to strip a path from ANOTHER worktree; `cands` ends up empty and the hook ALLOWs.
#     - `base="$(git merge-base HEAD origin/main)"` likewise reads the hook's cwd HEAD, so staleness
#       is asked of the wrong tree entirely.
#   Measured 2026-08-18 on the live repo: with the root at origin/main the hook's own query returned
#   '' for DOCS-INDEX.md and for a brief that had moved within 20 commits. It allowed everything.
STALE="$TMP/stale-worktree"
CUR="$TMP/current-worktree"
git -C "$WORK" worktree add -q --detach "$STALE" mine 2>/dev/null
git -C "$WORK" worktree add -q --detach "$CUR" origin/main 2>/dev/null
# `run_from` cds into these two trees. A `worktree add` that failed leaves the cd failing, so the
# subshell measures whatever tree it already stood in.
_fx_s="$(git -C "$STALE" rev-parse HEAD 2>/dev/null)"
_fx_c="$(git -C "$CUR" rev-parse HEAD 2>/dev/null)"
fixture "the stale and current worktrees exist, at DIFFERENT commits" \
  "$([ -n "$_fx_s" ] && [ -n "$_fx_c" ] && [ "$_fx_s" != "$_fx_c" ] && echo TWO-TREES || echo NOT-BUILT)" TWO-TREES

run_from() { # run_from <cwd> <file_path>
  ( cd "$1" && printf '{"tool_input":{"file_path":"%s"}}' "$2" | bash "$H" >/dev/null 2>&1
    [ $? -eq 2 ] && echo DENY || echo ALLOW )
}
expect_from() { # expect_from <want> <label> <cwd> <file>
  local got; got="$(run_from "$3" "$4")"
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$got" "$1"; fail=$((fail+1)); fi
}

# THE FALSE NEGATIVE - the dangerous direction. The EDITED tree is genuinely stale while the tree the
# hook happens to sit in is current. This is exactly the overwrite the guard exists to stop.
expect_from DENY  "STALE worktree edited while cwd-tree is CURRENT" "$CUR" "$STALE/briefs/SHARED-BRIEF.md"

# THE FALSE POSITIVE - the mirror, and the one that merely annoys: the edited tree already HAS the
# commit while the tree the hook sits in does not, so a block denies a perfectly safe edit.
expect_from ALLOW "CURRENT worktree edited while cwd-tree is STALE" "$STALE" "$CUR/briefs/SHARED-BRIEF.md"

# ANTI-VACUITY: the same two trees must still answer correctly when cwd IS the edited tree, so a
# "fix" that stopped resolving anything cannot pass by blanket-allowing or blanket-denying.
expect_from DENY  "...stale tree, cwd inside IT - still denied"     "$STALE" "$STALE/briefs/SHARED-BRIEF.md"
expect_from ALLOW "...current tree, cwd inside IT - still allowed"  "$CUR"   "$CUR/briefs/SHARED-BRIEF.md"

# ── THE BASH ROUTE'S TREE — the residual gap the hook's own header documented ──────────────────
# The file_path route resolves from the edited file; the Bash route carried no file, so it fell
# back to the hook's cwd (the shared root) and asked staleness of a tree the author was not
# editing. Measured 2026-08-20: three FALSE DENIALS in one session, each naming a commit the
# editing worktree already had. These are the same two directions as above, through `cd`.
runcmd_from() { # runcmd_from <cwd> <command>
  ( cd "$1" && jq -nc --arg c "$2" '{tool_input:{command:$c}}' | bash "$H" >/dev/null 2>&1
    [ $? -eq 2 ] && echo DENY || echo ALLOW )
}
expectcmd_from() { # expectcmd_from <want> <label> <cwd> <command>
  local got; got="$(runcmd_from "$3" "$4")"
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$got" "$1"; fail=$((fail+1)); fi
}

# FALSE POSITIVE — the one measured in the wild. The `cd` names a CURRENT tree while the hook
# sits in a STALE one; without the cd-resolution this DENIES a perfectly safe edit.
expectcmd_from ALLOW "bash cd->CURRENT tree while cwd-tree is STALE" "$STALE" \
  "cd $CUR && python3 -c \"open('briefs/SHARED-BRIEF.md','w').write('v3')\""

# FALSE NEGATIVE — the dangerous mirror. The `cd` names a STALE tree while the hook sits in a
# CURRENT one, so cwd-fallback would ALLOW the overwrite this guard exists to stop.
expectcmd_from DENY  "bash cd->STALE tree while cwd-tree is CURRENT" "$CUR" \
  "cd $STALE && python3 -c \"open('briefs/SHARED-BRIEF.md','w').write('v3')\""

# ANTI-VACUITY: a "fix" that blanket-allows or blanket-denies must not pass. Same two trees,
# cwd already inside the tree the cd names.
expectcmd_from DENY  "bash cd->STALE, cwd inside IT - still denied"  "$STALE" \
  "cd $STALE && python3 -c \"open('briefs/SHARED-BRIEF.md','w').write('v3')\""
expectcmd_from ALLOW "bash cd->CURRENT, cwd inside IT - still allowed" "$CUR" \
  "cd $CUR && python3 -c \"open('briefs/SHARED-BRIEF.md','w').write('v3')\""

# ── THE TREE THAT DOES NOT EXIST YET (measured 2026-09-10) ────────────────────────────────────
# `git worktree add <p> && cd <p> && cat >> briefs/X.md` reaches this hook BEFORE <p> exists, so the
# `-d` test fails, `edit_dir` falls back to the hook's cwd, and the verdict is measured against the
# shared root — 33 commits behind at the time, producing a denial that listed ten commits the new
# worktree already contained. It cannot be repaired silently (at PreToolUse there is no tree to ask,
# so any base would be a guess) and it fails CLOSED, which is the safe direction. What is asserted
# here is that the denial SAYS SO: a block that cannot explain itself trains the reader to reach for
# the escape hatch by reflex, and a hatch-by-reflex guard is one that fails the day it is right.
msgcmd_from() { # msgcmd_from <cwd> <command> — the hook's stderr
  # shellcheck disable=SC2069  # deliberate: stdout goes to /dev/null and the leg reads the hook's STDERR.
  ( cd "$1" && jq -nc --arg c "$2" '{tool_input:{command:$c}}' | bash "$H" 2>&1 >/dev/null )
}
ghost="$STALE/does-not-exist-yet"
ghost_cmd="cd $ghost && python3 -c \"open('briefs/SHARED-BRIEF.md','w').write('v3')\""
expectcmd_from DENY "bash cd->a tree that does not exist yet - still denied" "$STALE" "$ghost_cmd"
gm="$(msgcmd_from "$STALE" "$ghost_cmd")"
_ghost_rec="from:$STALE$_TAB$ghost_cmd"
expectsays PRESENT "...and the denial NAMES the missing tree" "THIS BASE BELONGS TO THE SHARED ROOT" "$gm" "$_ghost_rec"
expectsays PRESENT "...and quotes the path it could not resolve" "$ghost" "$gm" "$_ghost_rec"
# ANTI-VACUITY for the message: a tree that DOES exist must NOT carry the explanation, or the note
# becomes wallpaper on every denial and stops meaning anything.
_exist_cmd="cd $STALE && python3 -c \"open('briefs/SHARED-BRIEF.md','w').write('v3')\""
em="$(msgcmd_from "$STALE" "$_exist_cmd")"
expectsays ABSENT "...and an EXISTING tree carries no such note" "THIS BASE BELONGS TO THE SHARED ROOT" "$em" "from:$STALE$_TAB$_exist_cmd"

# ...and an unparseable/absent cd must fall back to the old behaviour rather than erroring:
# cwd is the STALE tree and nothing names another, so the stale answer still applies.
expectcmd_from DENY  "bash with NO cd - falls back to cwd (stale)"   "$STALE" \
  "python3 -c \"open('briefs/SHARED-BRIEF.md','w').write('v3')\""

echo
echo "### file integrity"
if grep -qP '[\x00-\x08\x0b\x0c\x0e-\x1f]' "$H"; then
  echo "  FAIL  control character in the hook"; fail=$((fail+1))
else echo "  ok    no control characters"; fi
# This hook INVERTS the sibling's shape: every ALLOW leaves early via `… || exit 0`, so the
# terminal statement is the DENY. The dead-code hazard is therefore an UNCONDITIONAL bare
# `exit 0` on its own line — one of those short-circuits the guard into a no-op while every
# behavioural case above still reads green, because the harness only sees "not 2".
if [ "$(tail -n1 "$H")" = "exit 2" ]; then echo "  ok    terminal statement is the DENY (exit 2)"
else echo "  FAIL  last line is '$(tail -n1 "$H")', not 'exit 2' — the guard may fall through to ALLOW"; fail=$((fail+1)); fi
n=$(grep -cE '^[[:space:]]*exit 0[[:space:]]*$' "$H")
if [ "$n" -ne 0 ]; then echo "  FAIL  $n unconditional bare 'exit 0' — everything below it is DEAD CODE"; fail=$((fail+1))
else echo "  ok    no unconditional early exit (every ALLOW is guarded by a condition)"; fi
bash -n "$H" && echo "  ok    syntax"

echo
echo "### A STALE SHARED ROOT MUST NOT DENY AN EDIT IN A CURRENT WORKTREE"
# Residue `2026-09-05-sync-main-skips-while-root-dirty`. The guard's base is
# `merge-base(HEAD, origin/main)` of the tree it RESOLVES, and `tepna-sync-main.timer` refuses to
# fast-forward the shared root while it holds uncommitted paths — its normal state here — so the
# root sits chronically behind. Measured on rig-x870: 42 commits behind at 02:15 with 7 dirty paths.
#
# The behaviour below was already CORRECT and entirely unpinned, which is the real exposure: nothing
# would have caught a regression reintroducing the 2026-08-20 false denials. Each case states WHICH
# tree it identifies, because that — not the root's staleness — is what decides the answer.
# `--branch main` is load-bearing: the bare upstream's HEAD still points at `master`, so a plain
# clone checks nothing out and every later query answers "fatal: Needed a single revision" —
# which the fixture non-vacuity check below catches rather than letting the ALLOWs pass empty.
STALE="$TMP/stale"; git clone -q --branch main "$UP" "$STALE" 2>/dev/null
( cd "$STALE" && git config user.email t@t && git config user.name t \
    && git fetch -q origin main 2>/dev/null && git checkout -q -B main HEAD~1 ) >/dev/null 2>&1
git -C "$STALE" worktree add -q "$TMP/fresh" -b fresh origin/main >/dev/null 2>&1
sb="$(git -C "$STALE" rev-list --count HEAD..origin/main 2>/dev/null)"
fb="$(git -C "$TMP/fresh" rev-list --count HEAD..origin/main 2>/dev/null)"
if [ "${sb:-0}" -ge 1 ] && [ "${fb:-1}" -eq 0 ]; then
  echo "  ok    fixture is non-vacuous — root $sb behind, worktree $fb behind"
else
  echo "  FAIL  fixture did not build a stale root beside a current worktree (${sb:-?} / ${fb:-?})"; fail=$((fail+1))
fi
# Run from the STALE root's cwd, exactly as a PreToolUse hook does.
rr() { ( cd "$STALE" && printf '%s' "$1" | bash "$H" >/dev/null 2>&1; [ $? -eq 2 ] && echo DENY || echo ALLOW ); }
HOOKDIR="$(cd "$(dirname "$H")" && pwd)"
expectr() { local got; got="$(rr "$3")"
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$got" "$1"; fail=$((fail+1)); fi; }

expectr ALLOW "current worktree named by ABSOLUTE file_path"  "{\"tool_input\":{\"file_path\":\"$TMP/fresh/briefs/SHARED-BRIEF.md\"}}"
expectr ALLOW "current worktree named by a leading cd"        "{\"tool_input\":{\"command\":\"cd $TMP/fresh && sed -i s/a/b/ briefs/SHARED-BRIEF.md\"}}"
# The paired DENYs differ in ONE property: the tree named is the STALE one, not the current one.
expectr DENY  "…and the STALE tree by absolute path still denies" "{\"tool_input\":{\"file_path\":\"$STALE/briefs/SHARED-BRIEF.md\"}}"
expectr DENY  "…and the STALE tree by a leading cd still denies"  "{\"tool_input\":{\"command\":\"cd $STALE && sed -i s/a/b/ briefs/SHARED-BRIEF.md\"}}"

# ── 2026-10-26: a computed edit also names its tree in the ABSOLUTE PATH IT WRITES, and this
#    route read only a `cd`. Each ALLOW is paired with the DENY that proves the signal is read,
#    and the last leg is the false NEGATIVE the anchoring exists to prevent.
expectr ALLOW "current worktree named by the path WRITTEN"    "{\"tool_input\":{\"command\":\"printf x >> $TMP/fresh/briefs/SHARED-BRIEF.md\"}}"
expectr DENY  "…the STALE tree by the path written denies"    "{\"tool_input\":{\"command\":\"printf x >> $STALE/briefs/SHARED-BRIEF.md\"}}"
expectr ALLOW "an in-place sed on the current tree's path"    "{\"tool_input\":{\"command\":\"sed -i s/a/b/ $TMP/fresh/briefs/SHARED-BRIEF.md\"}}"
expectr DENY  "a READ of the current tree beside a stale write" "{\"tool_input\":{\"command\":\"grep -c x $TMP/fresh/briefs/SHARED-BRIEF.md ; sed -i s/a/b/ briefs/SHARED-BRIEF.md\"}}"

# THE RESIDUAL GAP, pinned as the behaviour it HAS rather than the one the docs claimed. With no
# file_path and no parseable `cd` there is NO signal identifying the edited tree, so the hook
# measures its own cwd. A denial here is possible ONLY while that tree is stale — when it is current
# the base IS origin/main and the range is empty by construction — so this route cannot distinguish
# "you are editing this stale tree" (deny is right) from "you are editing elsewhere" (deny is a
# false positive). Pinned so the limitation is visible, not so it is endorsed.
expectr DENY  "no tree signal → measured against cwd (documented gap)" '{"tool_input":{"command":"sed -i s/a/b/ briefs/SHARED-BRIEF.md"}}'

echo
echo "### A HEREDOC BODY IS DATA — the sibling's rule, which this hook never got (#2871's blind half)"
# Measured 2026-09-22, twice in one hour and in opposite lanes: a peer writing a note to the MEMORY
# directory (no repo file touched at all) and this hook's own author writing a reproduction script
# were both DENIED, because each command's heredoc body QUOTED a guarded path — and one quoted a
# `sed -i` inside a string literal. Describing a file read as editing it. Every DENY below is paired
# with an ALLOW differing in ONE property, and all of them name the STALE tree, so an ALLOW is the
# strip working rather than the staleness query finding nothing.
expectr ALLOW "heredoc body merely QUOTES a guarded path (cat: not an interpreter)" \
  "{\"tool_input\":{\"command\":\"cd $STALE && cat > /tmp/note.md <<'EOF'\nthe row lives in briefs/SHARED-BRIEF.md and is appended there\nEOF\"}}"
expectr ALLOW "…and a body quoting a sed -i as PROSE (the exact 2026-09-22 shape)" \
  "{\"tool_input\":{\"command\":\"cd $STALE && cat > /tmp/repro.py <<'PY'\ncases = {'real': \\\"sed -i s/x/y/ briefs/SHARED-BRIEF.md\\\"}\nPY\"}}"
# ANTI-VACUITY, and the reason the strip is INTERPRETER-AWARE: for `python3 - <<PY` the body IS the
# program — the computed-edit case §3 added Bash matching for — so it must stay visible.
expectr DENY  "an INTERPRETER heredoc that writes a guarded path is still seen" \
  "{\"tool_input\":{\"command\":\"cd $STALE && python3 - <<'PY'\nopen('briefs/SHARED-BRIEF.md','w').write('x')\nPY\"}}"
expectr DENY  "…and a plain in-place edit is unaffected by the strip" \
  "{\"tool_input\":{\"command\":\"cd $STALE && sed -i s/a/b/ briefs/SHARED-BRIEF.md\"}}"

# THE REPORTED CASE, and it is a COMPOUND neither block reproduces alone: the guarded path is quoted
# as PROSE in a `cat <<MD` body, and the write verb (`open(p,'w').write(`) lives in a SECOND,
# interpreter heredoc whose own path is a different file entirely. The hook ANDs "a guarded path
# appears anywhere" with "looks_like_write sees a verb anywhere", so the two blocks together denied
# while either alone allowed — which is why the first reconstruction of this report passed on both
# copies and proved nothing. Measured against the real command, 2026-09-22 (Osprey).
expectr ALLOW "two heredocs: path as prose in one, write verb in the other (the reported case)" \
  "{\"tool_input\":{\"command\":\"cd $STALE && cat > /tmp/note.md <<'MD'\nthe row lives in briefs/SHARED-BRIEF.md\nMD\npython3 - <<'PY'\nopen('/tmp/other.md','w').write('x')\nPY\"}}"
# The same command with the python block swapped for a plain append — the discriminator that proves
# the write verb came from the interpreter block and not from the prose one.
expectr ALLOW "…and with the second block a plain append instead" \
  "{\"tool_input\":{\"command\":\"cd $STALE && cat > /tmp/note.md <<'MD'\nthe row lives in briefs/SHARED-BRIEF.md\nMD\nprintf x >> /tmp/other.md\"}}"
# THE FORMER KNOWN GAP, NOW CLOSED (row 2026-09-23-heredoc-strip-is-decided-once-for-many). A guarded
# path inside an INTERPRETER body is code, and the strip is about which body is data, never about how
# many bodies there are. The rule used to decide interpreter-vs-data ONCE for the FIRST heredoc and
# then blank every later body with `sed … /g`, so this was an ALLOW in both copies; it is now decided
# PER heredoc, and this is the anti-vacuity leg for the pair above — a DENY.
expectr DENY "a path in a SECOND, interpreter heredoc is code, not stripped" \
  "{\"tool_input\":{\"command\":\"cd $STALE && cat > /tmp/note.md <<'MD'\nharmless prose\nMD\npython3 - <<'PY'\nopen('briefs/SHARED-BRIEF.md','w').write('x')\nPY\"}}"

echo
echo "### A MERGE IN PROGRESS IS THE REMEDY BEING PERFORMED, NOT A STALE TREE"
# Mid-merge, HEAD is the PRE-merge commit while the working tree already carries the upstream text —
# so measured against HEAD alone every upstream commit reads as one the author does not have, and the
# guard denies the resolution edit while pointing at the very commits they are looking at. Reported
# 2026-09-23 by a session resolving a ledger conflict; reproduced here with both controls, because a
# false positive whose only way out is the escape hatch is how a hatch becomes reflex.
MM="$TMP/midmerge"
mkdir -p "$MM/up/briefs"
( cd "$MM/up" && git init -q . && git config user.email t@t && git config user.name t \
  && printf 'base\n' > briefs/SHARED-BRIEF.md && git add -A && git commit -qm base && git branch -M main ) >/dev/null 2>&1
( git clone -q "$MM/up" "$MM/work" && cd "$MM/work" && git config user.email t@t && git config user.name t \
  && git checkout -qb feature && printf 'base\nmine\n' > briefs/SHARED-BRIEF.md && git commit -qam mine ) >/dev/null 2>&1
( cd "$MM/up" && printf 'base\nUPSTREAM\n' > briefs/SHARED-BRIEF.md && git commit -qam upstream ) >/dev/null 2>&1
( cd "$MM/work" && git fetch -q origin main ) >/dev/null 2>&1

# The paired DENY: same tree, same branch, same upstream — differing ONLY in that no merge is running.
expectr DENY  "stale branch, no merge running → denies (the case it exists for)" \
  "{\"tool_input\":{\"command\":\"cd $MM/work && sed -i s/a/b/ briefs/SHARED-BRIEF.md\"}}"

( cd "$MM/work" && git merge origin/main >/dev/null 2>&1; printf 'base\nmine\nUPSTREAM\n' > briefs/SHARED-BRIEF.md; git add briefs/SHARED-BRIEF.md ) >/dev/null 2>&1
if [ -f "$MM/work/.git/MERGE_HEAD" ]; then
  echo "  ok    fixture is non-vacuous — MERGE_HEAD is set and the upstream text is in the tree"
else
  echo "  FAIL  fixture did not leave a merge in progress; the leg below would prove nothing"
  fail=$((fail + 1))
fi
expectr ALLOW "…and mid-merge, with the upstream commits already in the tree, it does not" \
  "{\"tool_input\":{\"command\":\"cd $MM/work && sed -i s/a/b/ briefs/SHARED-BRIEF.md\"}}"

# ANTI-VACUITY: the relaxation is keyed on the merge being IN PROGRESS, not on the file. Finish the
# merge and the answer must stay ALLOW for the right reason — the commits are genuinely in HEAD now.
( cd "$MM/work" && git commit -qm merge ) >/dev/null 2>&1
expectr ALLOW "…and after the merge commit, for the ordinary reason" \
  "{\"tool_input\":{\"command\":\"cd $MM/work && sed -i s/a/b/ briefs/SHARED-BRIEF.md\"}}"

# A conflicted CHERRY-PICK of an upstream commit is the same situation by a different command, and it
# is in the fix on its own measurement rather than by analogy with the merge case: DENY before the
# change, ALLOW after, stale control unchanged. (`REVERT_HEAD` is deliberately not covered — see the
# hook's header: measuring it showed it is either a no-op or a false allow.)
CP="$TMP/cherrypick"
mkdir -p "$CP/up/briefs"
( cd "$CP/up" && git init -q . && git config user.email t@t && git config user.name t \
  && printf 'base\n' > briefs/SHARED-BRIEF.md && git add -A && git commit -qm base && git branch -M main ) >/dev/null 2>&1
( git clone -q "$CP/up" "$CP/work" && cd "$CP/work" && git config user.email t@t && git config user.name t \
  && git checkout -qb feature && printf 'base\nmine\n' > briefs/SHARED-BRIEF.md && git commit -qam mine ) >/dev/null 2>&1
( cd "$CP/up" && printf 'base\nUPSTREAM\n' > briefs/SHARED-BRIEF.md && git commit -qam upstream ) >/dev/null 2>&1
( cd "$CP/work" && git fetch -q origin main && git cherry-pick "$(git rev-parse origin/main)" >/dev/null 2>&1
  printf 'base\nmine\nUPSTREAM\n' > briefs/SHARED-BRIEF.md; git add briefs/SHARED-BRIEF.md ) >/dev/null 2>&1
if [ -f "$CP/work/.git/CHERRY_PICK_HEAD" ]; then
  echo "  ok    fixture is non-vacuous — CHERRY_PICK_HEAD is set"
else
  echo "  FAIL  no cherry-pick in progress; the leg below would prove nothing"
  fail=$((fail + 1))
fi
expectr ALLOW "…and a conflicted cherry-pick of the upstream commit, likewise" \
  "{\"tool_input\":{\"command\":\"cd $CP/work && sed -i s/a/b/ briefs/SHARED-BRIEF.md\"}}"

echo
echo "### THE TWO COPIES OF THE STRIPPER STAY BYTE-IDENTICAL"
# The rule lives in two hooks because each is invoked standalone and must work from a checkout that
# carries no shared helper. A copy that drifts is exactly how ONE of them was fixed in #2871 and the
# other was not, so the parity is asserted rather than trusted.
# Normalised on the ONE thing that legitimately differs: each hook names its folded command
# variable for itself ($cmdn there, $cmdf here). Everything else must match byte for byte.
# shellcheck disable=SC2016  # sed scripts in single quotes; $cmdn and $C are sed text, not this shell's.
_strip_of() { sed -n '/^cmd_nohere=/,/^fi$/p' "$1" | sed 's/\$cmdn/$C/g; s/\$cmdf/$C/g'; }
_A="$(_strip_of "$HOOKDIR/guard-shared-tree.sh")"
_B="$(_strip_of "$HOOKDIR/guard-stale-brief.sh")"
if [ -n "$_A" ] && [ "$_A" = "$_B" ]; then
  echo "  ok    guard-shared-tree and guard-stale-brief carry the same heredoc rule"
else
  echo "  FAIL  the heredoc stripper DRIFTED between the two hooks (or could not be extracted)"
  fail=$((fail + 1))
fi

echo
echo "### THE DENIAL NAMES THE TREE IT MEASURED — and cd_missing is found wherever it sits"
# Measured 2026-09-23: `cd <root> && git worktree add <wt> && cd <wt> && <edit>` was denied with
# "91 commit(s) you do not have" and NO tree named, against a worktree that was AT origin/main.
# The first `cd` was the root — which EXISTS — so the head -1 rule claimed it and `cd_missing`
# stayed empty. The root has to be the first cd: it is where `git worktree add` runs.
bashrun() { # bashrun <command> ; echoes the stderr
  #  ⚠ ANTI-VACUITY: an UNPARSEABLE payload makes the hook exit 0 with no output, which reads
  #     exactly like "the rule did not fire". The first draft of these legs escaped `&&` as `\&\&`,
  #     which is not a JSON escape, so jq returned nothing and two legs failed against a hook that
  #     was correct. Assert the payload parses before trusting any verdict drawn from it.
  local js; js="$(printf '{"tool_input":{"command":"%s"}}' "$1")"
  printf '%s' "$js" | jq -e '.tool_input.command' >/dev/null 2>&1 || {
    echo "  FAIL  bashrun payload is not valid JSON — every verdict below would be vacuous"
    fail=$((fail+1)); return
  }
  # shellcheck disable=SC2069  # deliberate: stdout goes to /dev/null and the leg reads the hook's STDERR.
  printf '%s' "$js" | bash "$H" 2>&1 >/dev/null
}
_plain_cmd="sed -i s/a/b/ briefs/SHARED-BRIEF.md"
MSG_PLAIN="$(bashrun "$_plain_cmd")"
expectsays  PRESENT "a denial names the tree it measured" "MEASURED AGAINST:" "$MSG_PLAIN" "bash:$_plain_cmd"
expectsays2 PRESENT "…and how far behind that tree is" "behind origin/main" "distance from origin/main unknown" "$MSG_PLAIN" "bash:$_plain_cmd"

# THE SHAPE THAT DEFEATED IT: a leading cd to an EXISTING dir, then the worktree that does not exist.
MISSING="$TMP/not-created-yet"
# This is the leg row 2026-11-04-the-hooks-gate-flakes-on-the-worktree-creating-cd-shape names, and
# it carried no recipe until 2026-11-11, so the one arrival that row holds could not be classified.
# The directory that must read as missing arrives in the needle of the second leg below.
_wt_cmd="cd $WORK && git worktree add $MISSING && cd $MISSING && sed -i s/a/b/ briefs/SHARED-BRIEF.md"
MSG_WT="$(bashrun "$_wt_cmd")"
expectsays PRESENT "a LATER cd to a not-yet-created tree is still detected" "THIS BASE BELONGS TO THE SHARED ROOT" "$MSG_WT" "bash:$_wt_cmd"
expectsays PRESENT "…and the notice names which directory does not exist yet" "$MISSING" "$MSG_WT" "bash:$_wt_cmd"
# NARROWNESS: an ordinary subdirectory hop to a dir that EXISTS must not be reported as missing.
_hop_cmd="cd $WORK && cd briefs && sed -i s/a/b/ SHARED-BRIEF.md"
MSG_HOP="$(bashrun "$_hop_cmd")"
expectsays ABSENT "an existing subdirectory hop is NOT a missing tree" "THIS BASE BELONGS TO THE SHARED ROOT" "$MSG_HOP" "bash:$_hop_cmd"

# ⚠ THE HOOK MUST DRAIN STDIN BEFORE THE HATCH EXITS, AND NO LEG ABOVE CAN SEE IT. Every
# leg above reads the hook's verdict as DENY (exit 2) or ALLOW (anything else), so a hatch
# release that left the writer on a closed pipe — the harness, in production — scored as
# the ALLOW it wanted: the writer's 141 (SIGPIPE) is "not 2". This leg watches the WRITER's
# fate instead. The pipe stays ON PURPOSE (a redirect has no writer to lose), the payload is
# sized from `fs.pipe-max-size` so the kernel cannot absorb it, and it repeats because the defect is a race.
# Same contract trim-output.test.sh pins (#3493).
head -c "$_PROBE_BYTES" /dev/zero | tr '\0' x > "$TMP/stdin-big"
jq -nc --rawfile c "$TMP/stdin-big" '{tool_input:{command:$c}}' > "$TMP/stdin-big.json"
# The writer-fate leg reads rc=0 over an EMPTY payload just as happily as over an oversized one, so
# a `jq` that failed scores the race green. The size is the leg, and the leg now measures it.
_fx_json="$(wc -c < "$TMP/stdin-big.json" 2>/dev/null)"
fixture "the oversized payload exceeds the pipe ceiling" \
  "$([ "${_fx_json:-0}" -gt "$_PROBE_BYTES" ] && echo OVER || echo UNDER)" OVER
_worst=0
for _i in 1 2 3 4 5; do
  cat "$TMP/stdin-big.json" | CLAUDE_ALLOW_STALE_BRIEF=1 bash "$H" >/dev/null 2>&1
  _rc="${PIPESTATUS[0]}"; [ "$_rc" != 0 ] && _worst="$_rc"
done
if [ "$_worst" = 0 ]; then echo "  ok    the hatch drains a payload past pipe-max, 5 writers live   rc=0"
else echo "  FAIL  the writer into the hatched hook exited $_worst (141 = SIGPIPE, the hook never read it)"; fail=$((fail+1)); fi

echo
echo "### §3c — a candidate reader that could not run is not a reader that found nothing"
# Residue 2026-11-06-the-stale-brief-guard-reads-an-empty-candidate-set-as-no-candidate. `sort -u`
# runs at exactly two places in the hook, both of them the candidate pipeline, so a stub that
# cannot run names the blind reader and touches nothing else. The legs pair on ONE property: the
# same write denies with the reader working and with it broken, and a read allows either way.
BLIND="$TMP/blindbin"
mkdir -p "$BLIND"
printf '#!/bin/sh\nexit 3\n' > "$BLIND/sort"
chmod +x "$BLIND/sort"
# A `chmod` that failed leaves PATH skipping the stub, so these legs would drive the WORKING reader
# and still print ok. The stub has to win the PATH lookup, and that is what this measures.
fixture "the sort stub shadows the real sort on PATH" \
  "$(PATH="$BLIND:$PATH" command -v sort)" "$BLIND/sort"
runcmd_blind() { # runcmd_blind <command string> ; the same drive, under a sort that cannot run
  jq -nc --arg c "$1" '{tool_input:{command:$c}}' | PATH="$BLIND:$PATH" bash "$H" >/dev/null 2>&1
  [ $? -eq 2 ] && echo DENY || echo ALLOW
}
expectblind() { # expectblind <want> <label> <command>
  local got; got="$(runcmd_blind "$3")"
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$2" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$2" "$got" "$1"; fail=$((fail+1)); fi
}
saysof_blind() { # saysof_blind <command string> ; the hook's stderr under the broken reader
  # shellcheck disable=SC2069  # deliberate: stdout goes to /dev/null and the leg reads the hook's STDERR.
  jq -nc --arg c "$1" '{tool_input:{command:$c}}' | PATH="$BLIND:$PATH" bash "$H" 2>&1 >/dev/null
}
expectblind DENY  "a write to a stale brief, candidate reader broken" "sed -i 's/a/b/' briefs/SHARED-BRIEF.md"
expectcmd   DENY  "the same write with the reader working"            "sed -i 's/a/b/' briefs/SHARED-BRIEF.md"
expectblind ALLOW "a read of a stale brief, candidate reader broken"  "grep -n 'v1' briefs/SHARED-BRIEF.md | head"
_blind_cmd="sed -i 's/a/b/' briefs/SHARED-BRIEF.md"
_blindsays="$(saysof_blind "$_blind_cmd")"
expectsays PRESENT "the denial names the reader that could not look"  "WHAT COULD NOT LOOK" "$_blindsays" "blind:$_blind_cmd"
expectsays PRESENT "the denial carries the status it read"            "exited 3" "$_blindsays" "blind:$_blind_cmd"
expectsays PRESENT "the denial sends the reader at the box, not the diff" "it is not your command" "$_blindsays" "blind:$_blind_cmd"

echo
echo "### §3d — an awk reader that could not run is not a reader that found nothing"
# Residue 2026-11-06-the-stale-brief-guard-loses-three-write-shape-arms-with-no-awk. Four readers in
# the hook are `awk`: the program-text tokenizer, and the three arms that read `WT_SCAN`. Each one
# prints NOTHING when it cannot run, and nothing is the same text a clean program produces. Two
# stubs part the two halves, because only the `WT_SCAN` calls carry a `guarded=` assignment.
AWKREAL="$(command -v awk)"
AWKSCAN="$TMP/awkscanblind"
mkdir -p "$AWKSCAN"
# shellcheck disable=SC2016  # a printf FORMAT: the shim's "$@" and $a belong to the shim, not to this shell.
printf '#!/bin/sh\nfor a in "$@"; do case "$a" in guarded=*) exit 3 ;; esac; done\nexec %s "$@"\n' \
  "$AWKREAL" > "$AWKSCAN/awk"
AWKDEAD="$TMP/awkdead"
mkdir -p "$AWKDEAD"
printf '#!/bin/sh\nexit 3\n' > "$AWKDEAD/awk"
chmod +x "$AWKSCAN/awk" "$AWKDEAD/awk"
fixture "the scan-blind awk stub shadows awk on PATH" \
  "$(PATH="$AWKSCAN:$PATH" command -v awk)" "$AWKSCAN/awk"
fixture "the dead awk stub shadows awk on PATH" \
  "$(PATH="$AWKDEAD:$PATH" command -v awk)" "$AWKDEAD/awk"
runcmd_awk() { # runcmd_awk <stub dir> <command string>
  jq -nc --arg c "$2" '{tool_input:{command:$c}}' | PATH="$1:$PATH" bash "$H" >/dev/null 2>&1
  [ $? -eq 2 ] && echo DENY || echo ALLOW
}
expectawk() { # expectawk <want> <stub dir> <label> <command string>
  local got; got="$(runcmd_awk "$2" "$4")"
  if [ "$got" = "$1" ]; then printf '  ok    %-58s %s\n' "$3" "$got"
  else printf '  FAIL  %-58s got %s, want %s\n' "$3" "$got" "$1"; fail=$((fail+1)); fi
}
saysof_awk() { # saysof_awk <stub dir> <command string> ; the hook's stderr under that stub
  # shellcheck disable=SC2069  # deliberate: stdout goes to /dev/null and the leg reads the hook's STDERR.
  jq -nc --arg c "$2" '{tool_input:{command:$c}}' | PATH="$1:$PATH" bash "$H" 2>&1 >/dev/null
}
# THE BUILT TARGET IS THE ISOLATING CASE. Its program text spells no guarded path — `briefs/` alone
# does not match `GUARDED_RE` — so arm 1's gate never opens and the scan's affirmative verdict is
# the ONLY reader of this class. A scan that cannot run used to leave it silent, which is a pass.
_awk_built="python3 - <<'PY'
d = 'briefs/'
open(d + 'SHARED-BRIEF.md', 'w').write('v3')
PY"
expectawk DENY  "$AWKSCAN" "the built target, write-target scan broken"  "$_awk_built"
expectcmd DENY             "the same built target with the scan working"  "$_awk_built"
# …and the broken scan denies nothing it was never asked about: both commands below carry no
# program text at all, so no arm calls the scan and the sentinel stays unset.
expectawk ALLOW "$AWKSCAN" "a read of a stale brief, scan broken"        "grep -n 'v1' briefs/SHARED-BRIEF.md | head"
expectawk ALLOW "$AWKSCAN" "a write to a brief that did NOT move, scan broken" "sed -i 's/a/b/' briefs/OTHER-BRIEF.md"
# THE DEAD TOKENIZER TAKES EVERY ARM WITH IT, because `prog_text` arrives empty and all three gates
# ask the program text a question. This write denied before the stub and allowed under it.
_awk_prog="python3 -c \"import pathlib; pathlib.Path('briefs/SHARED-BRIEF.md').write_text('v3')\""
expectawk DENY  "$AWKDEAD" "a pathlib write to a stale brief, tokenizer dead" "$_awk_prog"
expectcmd DENY             "the same write with the tokenizer working"         "$_awk_prog"
# The tokenizer's blindness is gated on the command naming an interpreter. With none, its output
# would be empty either way, so these two keep the answer they have on every working box.
expectawk ALLOW "$AWKDEAD" "a read of a stale brief, tokenizer dead"     "grep -n 'v1' briefs/SHARED-BRIEF.md | head"
expectawk ALLOW "$AWKDEAD" "a command naming no interpreter, tokenizer dead" "ls -la briefs"
_awkd_rec="awk:$AWKDEAD$_TAB$_awk_prog"
_awkd_msg="$(saysof_awk "$AWKDEAD" "$_awk_prog")"
expectsays PRESENT "the denial names the reader that could not look"     "WHAT COULD NOT LOOK" "$_awkd_msg" "$_awkd_rec"
expectsays PRESENT "…and names the tokenizer rather than a candidate reader" "program-text tokenizer" "$_awkd_msg" "$_awkd_rec"
expectsays PRESENT "…and carries the status it read"                      "exited 3" "$_awkd_msg" "$_awkd_rec"
_awks_rec="awk:$AWKSCAN$_TAB$_awk_built"
_awks_msg="$(saysof_awk "$AWKSCAN" "$_awk_built")"
expectsays PRESENT "the scan's own blindness names the scan"              "write-target scan" "$_awks_msg" "$_awks_rec"
expectsays ABSENT  "…and does not borrow the tokenizer's wording"         "program-text tokenizer" "$_awks_msg" "$_awks_rec"

echo
echo "### EVERY LEG THAT JUDGES CAPTURED TEXT CAN NAME ITS CAUSE"
# Rows 2026-11-04-the-hooks-gate-flakes-on-the-worktree-creating-cd-shape and
# 2026-11-05-the-stale-brief-self-test-flake-reds-a-leg-the-row-does-not-name. The note at the foot
# of this file promises a cause on every failure, and on 2026-11-11 the promise held for 22 of 38
# text-judging legs: 8 legs printed the text and classified nothing, and 8 more carried no recipe.
# The next arrival lands on a leg nobody can predict, so the width of the promise is the thing to
# hold. The four recipe shapes below run LIVE here, where every capture helper is defined.
# ⚠ EACH SHAPE IS PROVED ON ITS OWN DIAGNOSTIC, NOT ON ONE BORROWED NEEDLE. A drive under a
# broken reader denies for a different reason and prints different words, so a single needle would
# have read ABSENT on two live recipes and said nothing about whether they ran.
_rec_live() { # _rec_live <recipe> <needle that shape's own denial carries>
  if says "$2" "$(_recapture "$1")"; then printf PRESENT; else printf ABSENT; fi
}
expectis PRESENT "the bash: recipe re-runs the JSON drive"        "$(_rec_live "bash:$_plain_cmd" 'MEASURED AGAINST:')"
expectis PRESENT "the from: recipe re-runs the drive from a cwd"  "$(_rec_live "from:$STALE$_TAB$ghost_cmd" 'MEASURED AGAINST:')"
expectis PRESENT "the blind: recipe re-runs the broken reader"    "$(_rec_live "blind:$_blind_cmd" 'WHAT COULD NOT LOOK')"
expectis PRESENT "the awk: recipe re-runs the dead tokenizer"     "$(_rec_live "$_awkd_rec" 'WHAT COULD NOT LOOK')"
# A two-field recipe with no tab is a recipe that cannot be read, and it refuses rather than
# treating the whole payload as one field and re-running something else.
expectis REFUSE  "a from: recipe with no tab refuses"             "$(_recapture "from:$STALE" | cut -d: -f1)"
expectis REFUSE  "an awk: recipe with no tab refuses"             "$(_recapture "awk:$AWKDEAD" | cut -d: -f1)"
# THE FLOOR IS ANTI-VACUITY: counters that never incremented would satisfy the equality at 0 = 0.
if [ "$_legs_text" -lt 38 ]; then
  echo "  FAIL  only $_legs_text leg(s) judged captured text, so this census examined almost nothing"
  fail=$((fail+1))
elif [ "$_legs_text" -ne "$_legs_recap" ]; then
  echo "  FAIL  $((_legs_text - _legs_recap)) of $_legs_text text-judging leg(s) carry no recapture recipe"
  fail=$((fail+1))
else
  printf '  ok    %-58s %s\n' "every text-judging leg can re-run and classify" "$_legs_recap of $_legs_text"
fi

echo
if [ "$fail" -eq 0 ]; then
  echo "PASS — every DENY paired with an ALLOW that differs in one property"
else
  echo "FAIL — $fail problem(s)"
  # A RED HERE IS NOT YET YOUR DIFF, AND THE FILE SAYS SO ITSELF. Residue
  # 2026-11-04-the-hooks-gate-flakes-on-the-worktree-creating-cd-shape logged a red under the full
  # `npm run check` on a branch that touched no hook. Reproduced 2026-11-05: one red in 30 runs of
  # this file 6-way concurrent against the shared root at `origin/main`, with no diff at all, and on
  # a different leg from the one that row names. 310 later runs at 6-way and 8-way reproduced
  # nothing, so the rate follows the box load and the mechanism is still unproven.
  cat <<'NOTE'
       Re-run this file ALONE before you change a hook over the lines above:
           bash .claude/hooks/guard-stale-brief.test.sh
       A standalone pass means the red is this file's measured flake, not your diff
       (briefs/RESIDUE.md, 2026-11-04-the-hooks-gate-flakes-on-the-worktree-creating-cd-shape).
       Every failure above prints the hook's own text, re-runs the same command once, and names
       one of four causes: NO-OUTPUT-TWICE, FIRST-CAPTURE-EMPTY, NOT-REPRODUCIBLE, STABLE-TEXT.
       Quote that token and both byte counts when you log the next arrival. STABLE-TEXT is the
       only one of the four that points at the diff in front of you.
       That promise is measured, not asserted: the census leg above counts the legs that judge
       captured text and the legs that can re-run, and it reds when the two differ.
NOTE
fi
exit $((fail > 0))
