#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# guard-trailer.test.sh — self-test for guard-trailer.sh.
#
# Drives the hook exactly as the harness does: the tool-call JSON on stdin, exit 2
# meaning DENY. Every DENY is paired with an ALLOW differing in ONE property, so a
# rule that fires on everything scores as loudly as one that fires on nothing — the
# same discipline as guard-format.test.sh.
# ═══════════════════════════════════════════════════════════════════════════════
set -uo pipefail
# A caller can hold GIT_DIR, and `git init` below would then write to that repository (tools/git-env.mjs).
# shellcheck disable=SC2046 # one word for each name
unset $(git rev-parse --local-env-vars)
H="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/guard-trailer.sh"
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
pass=0

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# The hook must not inherit the running session's hatch.
unset CLAUDE_ALLOW_NO_TRAILER
# Nor its pane: the name check then reads the name of the bird that runs this test.
unset HERDR_PANE_ID HERDR_BIN_PATH TEPNA_NAME_CHECK

# ⚠ THE PAYLOAD IS FED FROM A FILE, NOT A PIPE, AND THAT IS NOT TIDINESS. The hook used to exit
# at the hatch check BEFORE reading stdin (it drains first now; the last leg pins that), so a `jq | hook` pipeline leaves jq writing to a
# closed pipe: jq dies on SIGPIPE, and under this script's `pipefail` the pipeline reports
# **141** instead of the hook's own 0. Measured while writing this test — the hatch case was
# the only one affected, because every other path reads stdin to the end. A redirect asks the
# hook what it decided; a pipe asks the pipeline, which is a different question (CLAUDE.md
# §4b: the verdict must come from the thing being judged).
run() { # run <command-string> -> prints exit code
  jq -nc --arg c "$1" '{tool_input:{command:$c}}' > "$TMP/payload.json"
  bash "$H" < "$TMP/payload.json" >/dev/null 2>&1
  printf '%s' "$?"
}
expect() { # expect <want> <label> <command>
  local want="$1" label="$2" cmd="$3" got
  got="$(run "$cmd")"
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf '  ✕ %s — wanted exit %s, got %s\n' "$label" "$want" "$got" >&2
  fi
}

# ── -m, the simple shape ────────────────────────────────────────────────────────
expect 2 'DENY  -m without a trailer' 'git commit -m "fix: a thing"'
# Past one pipe buffer (64 KB): a hook that pipes the command into `grep -q` misses the commit.
expect 2 'DENY  a very long message without a trailer' "git commit -m '$(printf 'a line of the message that says nothing\n%.0s' $(seq 2500))'"
expect 0 'ALLOW -m with a trailer' 'git commit -m "fix: a thing

Fleet-Session: Magpie"'

# ── -F, the fleet's normal shape ────────────────────────────────────────────────
printf 'fix: no trailer here\n' > "$TMP/bare.txt"
printf 'fix: with one\n\nFleet-Session: Magpie\n' > "$TMP/ok.txt"
expect 2 'DENY  -F file without a trailer' "git commit -F $TMP/bare.txt"
expect 0 'ALLOW -F file with a trailer' "git commit -F $TMP/ok.txt"
expect 0 'ALLOW -F file with a RELAY trailer' "$(printf 'fix: x\n\nFleet-Session: Wren (relay: Magpie)\n' > "$TMP/relay.txt"; echo "git commit -F $TMP/relay.txt")"

# An empty `Fleet-Session:` is not a declaration — the `timeout-minutes: 0` shape.
printf 'fix: x\n\nFleet-Session:\n' > "$TMP/empty.txt"
expect 2 'DENY  an EMPTY Fleet-Session: is not a declaration' "git commit -F $TMP/empty.txt"

# ── the unreadable shapes FAIL OPEN ─────────────────────────────────────────────
expect 0 'ALLOW an editor commit (no -m/-F — no message exists yet)' 'git commit'
expect 0 'ALLOW -F - (stdin, which the hook cannot see)' 'git commit -F -'
expect 0 'ALLOW -F naming an unreadable path (the commit fails on its own terms)' "git commit -F $TMP/does-not-exist.txt"

# ── not a commit at all ─────────────────────────────────────────────────────────
expect 0 'ALLOW git commit-tree (not a commit)' 'git commit-tree abc123 -p def456'
expect 0 'ALLOW git commit --help' 'git commit --help'
expect 0 'ALLOW an unrelated command' 'git status --short'
expect 0 'ALLOW a command merely CONTAINING the word commit' 'echo "remember to commit"'

# ── A HEREDOC BODY AND A QUOTED PHRASE ARE DATA, NOT COMMANDS (#8023) ───────────
# Measured 2026-11-23: this hook denied a `python3` heredoc that creates no commit,
# because the script in the body carried the phrase the legs above assert on, and it
# reported `message source: -m`. The matcher read `(^|[;&|]|\s)git\s+...commit`, so ANY
# whitespace before the phrase was command position. Two halves fix it: the body is
# stripped, and the matcher needs a line start, a separator, an opener or a keyword.
# Each ALLOW below is paired with a DENY differing in ONE property — where the phrase sits.
expect 0 'ALLOW a heredoc BODY whose commit sits at a line start (it commits nothing)' $'cat > /dev/null <<\'SH\'\ngit commit -m "no trailer"\nSH'
expect 0 'ALLOW a python heredoc BODY carrying the phrase as two string literals' $'python3 -I - <<\'PY\'\nrun(["git", "commit", "-m", "no trailer"])\nPY'
expect 0 'ALLOW a heredoc body plus an unrelated -m elsewhere (the -m is not a message)' $'cat > /dev/null <<\'SH\'\ngit commit -m "no trailer"\nSH\ngrep -m 1 commit /dev/null'
expect 2 'DENY  the same commit on the line AFTER the body ends' $'cat <<\'PY\' > /dev/null\nrun(["git", "commit", "-m", "in the body"])\nPY\ngit commit -m "real, and no trailer"'
expect 0 'ALLOW the phrase inside a quoted argument (a space is NOT command position)' 'echo "the hook denies git commit -m with no trailer"'
expect 0 'ALLOW the phrase inside a grep PATTERN' "grep -rn 'runs git commit -m' .claude/hooks"
expect 2 'DENY  a real commit after && (a separator IS command position)' 'git add CONTRIBUTING.md && git commit -m "no trailer"'
expect 2 'DENY  a real commit after then (a keyword is command position too)' 'if true; then git commit -m "no trailer"; fi'
# ⚠ THE TRAILER IS STILL READ FROM THE FULL COMMAND, and this leg is why. A message may
# arrive through a heredoc, so a trailer search over the STRIPPED text would deny a commit
# whose trailer the hook refused to look at — §4b's shape wearing a refusal.
expect 0 'ALLOW -m whose trailer arrives through a heredoc body' $'git commit -m "$(cat <<\'EOF\'\nfix: x\n\nFleet-Session: Magpie\nEOF\n)"'

# ── the tree is the COMMAND's, not the hook's (--amend reads HEAD) ──────────────
W="$TMP/w"
mkdir -p "$W"
( cd "$W" && git init -q . && git config user.email t@t && git config user.name t \
  && : > a.txt && git add a.txt && git commit -q -m "seed: no trailer" ) >/dev/null 2>&1
expect 2 'DENY  --amend in a worktree whose HEAD has no trailer' "cd $W && git commit --amend --no-edit"
expect 2 'DENY  --amend via git -C, same tree' "git -C $W commit --amend --no-edit"
( cd "$W" && git commit -q --amend -m "seed: now with one

Fleet-Session: Magpie" ) >/dev/null 2>&1
expect 0 'ALLOW --amend once HEAD carries a trailer' "cd $W && git commit --amend --no-edit"
# ⚠ The pair above is the whole point: the two commands are IDENTICAL and the verdict
# flips with the tree's own HEAD, so the guard is demonstrably reading the command's
# tree rather than the hook's cwd (guard-format.sh was inert for every worktree commit
# until this was measured, 2026-09-22).

# ── the hatch ───────────────────────────────────────────────────────────────────
jq -nc --arg c 'git commit -m "no trailer"' '{tool_input:{command:$c}}' > "$TMP/hatch.json"
got="$(CLAUDE_ALLOW_NO_TRAILER=1 bash "$H" < "$TMP/hatch.json" >/dev/null 2>&1; printf '%s' "$?")"
if [ "$got" = "0" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf '  ✕ the hatch must allow — got %s\n' "$got" >&2; fi

# ── the refusal must SAY the fix, or it is a wall rather than a signal ──────────
jq -nc --arg c 'git commit -m "no trailer"' '{tool_input:{command:$c}}' > "$TMP/deny.json"
out="$(bash "$H" < "$TMP/deny.json" 2>&1 >/dev/null)"
for want in 'Fleet-Session: <YourName>' 'CLAUDE_ALLOW_NO_TRAILER=1' 'SELF-DECLARED'; do
  if <<<"$out" grep -qF "$want"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf '  ✕ the refusal does not mention: %s\n' "$want" >&2; fi
done

# ── THE NAME AGAINST THE PANE (board #32474, #32485) ────────────────────────────
# A made-up herdr names the pane, so no leg reads the real one. `named` prints the exit code and
# whether the session got a warning.
cat > "$TMP/herdr" <<'EOF'
#!/bin/sh
echo '{"result":{"agents":[{"pane_id":"t:p1","name":"kestrel"},{"pane_id":"t:p2","name":"heron"},{"pane_id":"t:p3"}]}}'
EOF
chmod +x "$TMP/herdr"
named() { # named <pane> <setting> <command> -> "<exit> <warned|silent>"
  local out rc
  jq -nc --arg c "$3" '{tool_input:{command:$c}}' > "$TMP/payload.json"
  out="$(HERDR_PANE_ID="$1" HERDR_BIN_PATH="$TMP/herdr" TEPNA_NAME_CHECK="$2" bash "$H" < "$TMP/payload.json" 2>/dev/null)"; rc=$?
  if printf '%s' "$out" | jq -e '.hookSpecificOutput | .hookEventName == "PreToolUse" and (.additionalContext | contains("Name check"))' >/dev/null 2>&1
  then printf '%s warned' "$rc"; else printf '%s silent' "$rc"; fi
}
expect_named() { # expect_named <want> <label> <pane> <setting> <command>
  local got; got="$(named "$3" "$4" "$5")"
  if [ "$got" = "$1" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf '  ✕ %s — wanted %s, got %s\n' "$2" "$1" "$got" >&2; fi
}
own='git commit -m "fix: x

Fleet-Session: Heron"'
other='git commit -m "fix: x

Fleet-Session: Kestrel"'
printf 'fix: x\n\nFleet-Session: Kestrel (relay: Heron)\n' > "$TMP/relay-me.txt"
printf 'fix: x\n\nFleet-Session: Kestrel\n' > "$TMP/other.txt"
expect_named '0 silent' 'the name of the pane passes' t:p2 refuse "$own"
expect_named '0 warned' 'another name warns, and the commit goes on' t:p2 '' "$other"
expect_named '0 warned' 'another name in a -F file warns' t:p2 '' "git commit -F $TMP/other.txt"
expect_named '2 silent' 'another name is denied under refuse' t:p2 refuse "$other"
expect_named '0 silent' 'off compares nothing' t:p2 off "$other"
expect_named '0 silent' 'a relay by this pane passes' t:p2 refuse "git commit -F $TMP/relay-me.txt"
expect_named '0 silent' 'a pane with no name compares nothing' t:p3 refuse "$other"
expect_named '0 silent' 'a terminal with no pane behaves as before' '' refuse "$other"
expect_named '2 silent' 'no trailer is still denied in a named pane' t:p2 off 'git commit -m "fix: x"'

# ⚠ THE HOOK MUST DRAIN STDIN BEFORE THE HATCH EXITS, AND NO LEG ABOVE CAN SEE IT. Every
# leg above reads the hook's verdict as DENY (exit 2) or ALLOW (anything else), so a hatch
# release that left the writer on a closed pipe — the harness, in production — scored as
# the ALLOW it wanted: the writer's 141 (SIGPIPE) is "not 2". This leg watches the WRITER's
# fate instead. The pipe stays ON PURPOSE (a redirect has no writer to lose), the payload is
# sized from `fs.pipe-max-size` so the kernel cannot absorb it, and it repeats because the defect is a race.
# Same contract trim-output.test.sh pins (#3493).
head -c "$_PROBE_BYTES" /dev/zero | tr '\0' x > "$TMP/stdin-big"
jq -nc --rawfile c "$TMP/stdin-big" '{tool_input:{command:$c}}' > "$TMP/stdin-big.json"
_worst=0
for _i in 1 2 3 4 5; do
  cat "$TMP/stdin-big.json" | CLAUDE_ALLOW_NO_TRAILER=1 bash "$H" >/dev/null 2>&1
  _rc="${PIPESTATUS[0]}"; [ "$_rc" != 0 ] && _worst="$_rc"
done
if [ "$_worst" = 0 ]; then pass=$((pass + 1))
else fail=$((fail + 1)); printf '  ✕ the writer into the hatched hook exited %s (141 = SIGPIPE, the hook never read it)\n' "$_worst" >&2; fi

printf '%s\n' "$([ "$fail" -eq 0 ] && printf '✓ all %s assertions passed' "$pass" || printf '✗ %s of %s assertions FAILED' "$fail" "$((pass + fail))")"
[ "$fail" -eq 0 ] || exit 1
