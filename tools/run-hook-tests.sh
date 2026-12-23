#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# run-hook-tests.sh <test.sh>... — runs each hook self-test, some at the same time.
#
# One test per processor (HOOK_TEST_JOBS overrides the count). Each test gets its own empty HOME, so no
# two tests share a state file. The output of each test prints whole and in the order of the arguments.
# Every test runs, also after a red one, so one run names each red test.
#
# Exit 0: each test passed. Exit 1: a test failed, or it ended with no status. Exit 2: no test was named.
set -u

[ "$#" -gt 0 ] || { echo "run-hook-tests: no test was named, so nothing ran" >&2; exit 2; }
jobs_max="${HOOK_TEST_JOBS:-$(nproc 2>/dev/null || echo 2)}"
case "$jobs_max" in '' | 0 | *[!0-9]*) echo "run-hook-tests: HOOK_TEST_JOBS is not a count: $jobs_max" >&2; exit 2 ;; esac

tmp="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp"' EXIT

n=0
for t in "$@"; do
  while [ "$(jobs -rp | wc -l)" -ge "$jobs_max" ]; do wait -n; done
  mkdir "$tmp/home-$n"
  (
    HOME="$tmp/home-$n" bash "$t" >"$tmp/$n.out" 2>&1
    echo "$?" >"$tmp/$n.rc"
  ) &
  n=$((n + 1))
done
wait

red=()
i=0
for t in "$@"; do
  # A test with no status file did not end by itself. That is no pass.
  rc="$(cat "$tmp/$i.rc" 2>/dev/null)"
  echo "── $t · exit ${rc:-absent}"
  cat "$tmp/$i.out" 2>/dev/null
  [ "$rc" = 0 ] || red+=("$t")
  i=$((i + 1))
done
echo "run-hook-tests: $((n - ${#red[@]})) of $n hook tests passed"
[ "${#red[@]}" -eq 0 ] && exit 0
printf '  ✗ %s\n' "${red[@]}"
exit 1
