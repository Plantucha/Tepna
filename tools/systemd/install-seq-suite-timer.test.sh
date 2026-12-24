#!/usr/bin/env bash
# SPDX-FileCopyrightText: Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# install-seq-suite-timer.test.sh — self-test for install-seq-suite-timer.sh.
#
# Real git (a throwaway bare origin and a clone standing in for ~/Tepna), a FAKE systemctl on PATH that
# logs every call, links units for real and writes a verdict on `start`. Each refusal is paired with a
# run that differs in ONE property and succeeds, so a script that refuses everything scores as loudly as
# one that refuses nothing. Exit codes are the contract: 0 enabled · 1 a step failed · 2 refused.
# shellcheck disable=SC2016  # every assertion is a single-quoted string that ok() evals on purpose
set -uo pipefail
# A caller can hold GIT_DIR, and `git init` below would then write to that repository (tools/git-env.mjs).
# shellcheck disable=SC2046 # one word for each name
unset $(git rev-parse --local-env-vars)
S="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/install-seq-suite-timer.sh"
fail=0
pass=0
ok() { if eval "$1"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "  ✗ $2"; fi; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

git init -q --bare -b main "$TMP/origin.git"
git clone -q "$TMP/origin.git" "$TMP/seed" 2>/dev/null
git -C "$TMP/seed" checkout -q -b main
mkdir -p "$TMP/seed/tools/systemd"
printf '[Service]\n' >"$TMP/seed/tools/systemd/tepna-seq-suite.service"
printf '[Timer]\n' >"$TMP/seed/tools/systemd/tepna-seq-suite.timer"
git -C "$TMP/seed" add tools && git -C "$TMP/seed" commit -qm base && git -C "$TMP/seed" push -q origin main

# The fake systemctl. FAKE_START=verdict|none decides what `start` leaves behind.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_LOG"
[ "$1" = "--user" ] && shift
case "$1" in
  link) ln -s "$2" "$XDG_CONFIG_HOME/systemd/user/$(basename "$2")" ;;
  start) [ "${FAKE_START:-verdict}" = verdict ] && printf '{"schema": "tepna.verdict/1", "status": "PASS"}\n' >"$XDG_STATE_HOME/tepna/seq-suite-verdict.json" ;;
esac
exit 0
EOF
chmod +x "$TMP/bin/systemctl"

fresh() { # fresh <name> → a clean HOME with a repo clone and a venv python
  local h="$TMP/$1"
  rm -rf "$h" && mkdir -p "$h/cfg" "$h/state"
  git clone -q "$TMP/origin.git" "$h/Tepna" 2>/dev/null
  mkdir -p "$h/Tepna/capture-host/.venv/bin" && printf '#!/bin/sh\n' >"$h/Tepna/capture-host/.venv/bin/python"
  chmod +x "$h/Tepna/capture-host/.venv/bin/python"
}
run() { # run <name> [args…] → sets rc; output in $TMP/<name>.out
  local h="$TMP/$1"
  shift
  HOME="$h" XDG_CONFIG_HOME="$h/cfg" XDG_STATE_HOME="$h/state" FAKE_LOG="$h/calls" PATH="$TMP/bin:$PATH" \
    bash "$S" "$@" >"$h.out" 2>&1
  rc=$?
}

# 1 · CONTROL: a clean home installs, runs once and enables the timer.
fresh a && run a
ok '[ "$rc" -eq 0 ]' "clean install exits 0 (got $rc: $(tail -1 "$TMP/a.out"))"
ok '[ -d "$TMP/a/wt-seqsuite-timer" ] && git -C "$TMP/a/wt-seqsuite-timer" symbolic-ref -q HEAD >/dev/null; [ $? -ne 0 ]' "worktree exists and is detached"
ok 'grep -q "^SEQ_SUITE_VERDICT=$TMP/a/state/tepna/seq-suite-verdict.json$" "$TMP/a/cfg/tepna/seq-suite.env"' "env file names the verdict path"
ok '[ "$(readlink "$TMP/a/cfg/systemd/user/tepna-seq-suite.timer")" = "$TMP/a/wt-seqsuite-timer/tools/systemd/tepna-seq-suite.timer" ]' "timer links into the worktree"
ok 'grep -qx -- "--user start tepna-seq-suite.service" "$TMP/a/calls"' "one run by hand"
ok 'grep -qx -- "--user enable --now tepna-seq-suite.timer" "$TMP/a/calls"' "timer enabled"
ok '! grep -q "enable.*tepna-seq-suite.service" "$TMP/a/calls"' "the service is never enabled"

# 2 · a second run changes nothing and still exits 0; the env file is kept as written.
printf 'SEQ_SUITE_VERDICT=/custom\n' >"$TMP/a/cfg/tepna/seq-suite.env"
run a --no-first-run
ok '[ "$rc" -eq 0 ] && grep -q "kept" "$TMP/a.out"' "re-run is idempotent (got $rc)"
ok '[ "$(cat "$TMP/a/cfg/tepna/seq-suite.env")" = "SEQ_SUITE_VERDICT=/custom" ]' "an existing env file is never rewritten"

# 3 · PLANT: a regular unit file of the same name → exit 2 and no worktree.
fresh b && mkdir -p "$TMP/b/cfg/systemd/user" && printf 'old\n' >"$TMP/b/cfg/systemd/user/tepna-seq-suite.timer"
run b
ok '[ "$rc" -eq 2 ] && [ ! -e "$TMP/b/wt-seqsuite-timer" ]' "regular-file clash refuses before any change (got $rc)"
ok '[ "$(cat "$TMP/b/cfg/systemd/user/tepna-seq-suite.timer")" = old ]' "the clashing file is not overwritten"

# 4 · PLANT: a symlink to somewhere else → exit 2.
fresh c && mkdir -p "$TMP/c/cfg/systemd/user" && ln -s /elsewhere "$TMP/c/cfg/systemd/user/tepna-seq-suite.service"
run c
ok '[ "$rc" -eq 2 ]' "foreign symlink refuses (got $rc)"

# 5 · PLANT: no venv python → exit 2.
fresh d && rm "$TMP/d/Tepna/capture-host/.venv/bin/python"
run d
ok '[ "$rc" -eq 2 ] && ! grep -qs link "$TMP/d/calls"' "absent venv refuses before linking (got $rc)"

# 6 · PLANT: the first run writes no verdict → exit 1 and the timer is NOT enabled.
fresh e
FAKE_START=none run e
ok '[ "$rc" -eq 1 ] && ! grep -q "enable --now" "$TMP/e/calls"' "no verdict → exit 1, timer not enabled (got $rc)"

# 7 · --no-first-run never starts the service; an unknown argument refuses.
fresh f && run f --no-first-run
ok '[ "$rc" -eq 0 ] && ! grep -q " start " "$TMP/f/calls"' "--no-first-run skips the hand run (got $rc)"
fresh g && run g --bogus
ok '[ "$rc" -eq 2 ] && [ ! -e "$TMP/g/wt-seqsuite-timer" ]' "unknown argument refuses (got $rc)"

echo "install-seq-suite-timer.test.sh: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
