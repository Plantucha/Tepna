#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# run-hook-tests.test.sh — self-test for run-hook-tests.sh.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
run="$here/run-hook-tests.sh"
# shellcheck source=tools/hook-test-lib.sh
. "$here/hook-test-lib.sh"
d="$(mktemp -d)" || exit 1
trap 'rm -rf "$d"' EXIT
bad=0
leg() { # leg <name> <wanted exit> <needle> ; reads $out and $rc
  if [ "$rc" = "$2" ] && says "$3" "$out"; then echo "ok   $1"; else
    echo "FAIL $1 — exit $rc, wanted $2 with: $3"; bad=1
  fi
}

echo 'echo alpha-text' >"$d/a.sh"
echo 'echo beta-text; exit 3' >"$d/b.sh"
echo "kill -9 \"\$PPID\"; sleep 5" >"$d/k.sh"
echo "echo \"home=\$(ls -A \"\$HOME\" | wc -l)\"; touch \"\$HOME/mark\"" >"$d/h.sh"

out="$(bash "$run" "$d/a.sh" 2>&1)"; rc=$?
leg "a green test gives exit 0 and the count" 0 "1 of 1 hook tests passed"
leg "the output of the test is printed" 0 "alpha-text"

out="$(bash "$run" "$d/b.sh" "$d/a.sh" 2>&1)"; rc=$?
leg "a red test gives exit 1 and its name" 1 "✗ $d/b.sh"
leg "the test after a red one runs also" 1 "alpha-text"
leg "the count holds the red one" 1 "1 of 2 hook tests passed"

out="$(bash "$run" "$d/absent.sh" 2>&1)"; rc=$?
leg "a test file that is absent is red" 1 "0 of 1 hook tests passed"

out="$(bash "$run" "$d/k.sh" 2>&1)"; rc=$?
leg "a test that ends with no status is red" 1 "exit absent"

out="$(bash "$run" 2>&1)"; rc=$?
leg "no test named is exit 2" 2 "nothing ran"

out="$(HOOK_TEST_JOBS=many bash "$run" "$d/a.sh" 2>&1)"; rc=$?
leg "a job count that is no number is exit 2" 2 "not a count"

out="$(bash "$run" "$d/h.sh" "$d/h.sh" 2>&1)"; rc=$?
if [ "$rc" = 0 ] && [ "$(grep -c '^home=0$' <<<"$out")" = 2 ]; then echo "ok   each test gets its own empty home"; else
  echo "FAIL each test gets its own empty home — $out"; bad=1
fi

# Two tests that wait for each other pass only when both run at the same time.
meet() { # meet <own> <other> ; polls for up to 2 s
  # shellcheck disable=SC2016  # the text is the body of the made-up test
  printf 'touch "%s/%s"; for _ in $(seq 20); do [ -e "%s/%s" ] && exit 0; sleep 0.1; done; exit 1\n' "$d" "$1" "$d" "$2"
}
meet m1 m2 >"$d/m1.sh"; meet m2 m1 >"$d/m2.sh"
out="$(HOOK_TEST_JOBS=2 bash "$run" "$d/m1.sh" "$d/m2.sh" 2>&1)"; rc=$?
leg "two jobs run two tests at the same time" 0 "2 of 2 hook tests passed"
rm -f "$d/m1" "$d/m2"
out="$(HOOK_TEST_JOBS=1 bash "$run" "$d/m1.sh" "$d/m2.sh" 2>&1)"; rc=$?
leg "CONTROL · one job runs them one after the other" 1 "1 of 2 hook tests passed"

[ "$bad" = 0 ] && echo "run-hook-tests: every leg as declared"
exit "$bad"
