#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
#
# fetch-compared-trees.sh, on clones made here: with the remote present, and with the remote gone.
set -uo pipefail
# A caller can hold GIT_DIR, and `git init` below would then write to that repository (tools/git-env.mjs).
# shellcheck disable=SC2046 # one word for each name
unset $(git rev-parse --local-env-vars)
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
D="$(mktemp -d)" || exit 1
trap 'rm -rf "$D"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
bad=0 ran=0
ck() { # <name> <got> <want>
  ran=$((ran + 1))
  if [ "$2" = "$3" ]; then echo "  ✓ $1"; else bad=$((bad + 1)); echo "  ✗ $1 — got '$2', want '$3'"; fi
}

# main and the branch both moved: `same.md` stays, `both.md` differs on each side, `old.md` moves.
git init -q -b main "$D/hub"; cd "$D/hub" || exit 1
git config user.email t@example.invalid; git config user.name t; git config uploadpack.allowFilter true
echo s > same.md; seq 1 30 > both.md; seq 40 80 > old.md
git add same.md both.md old.md; git commit -qm base
git switch -qc pr; git mv old.md new.md; echo pr >> both.md; git add both.md; git commit -qm pr
git switch -q main; seq 2 30 > both.md; echo n > main-only.md; git add both.md main-only.md; git commit -qm main

clone() { cd "$D" || exit 1; rm -rf "$D/work"; git clone -q --no-local --filter=blob:none -b pr "file://$D/hub" "$D/work"; cd "$D/work" || exit 1; }
absent() { git rev-list --objects --missing=print --no-walk origin/main "$(git merge-base origin/main HEAD)" HEAD | grep -c '^?'; }

clone
ck "CONTROL · a light clone does not hold the contents of the base" "$([ "$(absent)" -gt 0 ] && echo yes)" yes
bash "$HERE/fetch-compared-trees.sh" > "$D/out" 2>&1; ck "with the remote present the step passes" "$?" 0
ck "each content of the three trees is then in the clone" "$(absent)" 0
mv "$D/hub" "$D/gone"
ck "a file of the base reads with the remote gone" "$(git show origin/main:main-only.md 2>&1)" n
ck "a file of the merge base reads with the remote gone" "$(git show "$(git merge-base origin/main HEAD)":old.md 2>/dev/null | wc -l)" 41
bash "$HERE/fetch-compared-trees.sh" > "$D/out" 2>&1; ck "a second run needs no remote" "$?" 0
mv "$D/gone" "$D/hub"

clone; mv "$D/hub" "$D/gone"
bash "$HERE/fetch-compared-trees.sh" > "$D/out" 2>&1; ck "with the remote gone the step is a red" "$?" 1
ck "the red names the step" "$(grep -c '::error::fetch-compared-trees' "$D/out")" 1
bash "$HERE/fetch-compared-trees.sh" no-such-ref > "$D/out" 2>&1; ck "an unknown base is a red" "$?" 1

# HEAD of a pull request run is the merge commit. The merge changes `both.md` again, so the
# version of the branch head is in no tree of main and not in the merge. Only a named head brings it.
mv "$D/gone" "$D/hub"; cd "$D/hub" || exit 1
git switch -q main; git switch -qc merged; git merge -q -X theirs pr -m merged
cd "$D" || exit 1; rm -rf "$D/work"; git clone -q --no-local --filter=blob:none -b merged "file://$D/hub" "$D/work"; cd "$D/work" || exit 1
bash "$HERE/fetch-compared-trees.sh" origin/main "" "" > "$D/out" 2>&1; ck "an empty argument is skipped" "$?" 0
mv "$D/hub" "$D/gone"
ck "CONTROL · an unnamed branch head is not in the clone" "$(git show origin/pr:both.md > /dev/null 2>&1 || echo absent)" absent
mv "$D/gone" "$D/hub"
bash "$HERE/fetch-compared-trees.sh" origin/main "$(git rev-parse origin/main)" "$(git rev-parse origin/pr)" > "$D/out" 2>&1; ck "a named branch head passes" "$?" 0
mv "$D/hub" "$D/gone"
ck "the branch head reads with the remote gone" "$(git show origin/pr:both.md 2>/dev/null | tail -1)" pr
ck "the point where the branch left main reads with the remote gone" "$(git show "$(git merge-base origin/main~0 origin/pr)":both.md 2>/dev/null | wc -l)" 30

# A diff that says it worked and fetched nothing: the count is the proof, and not the exit code.
mv "$D/gone" "$D/hub"; clone; mv "$D/hub" "$D/gone"
printf '%s\n' '#!/bin/sh' "[ \"\$1\" = diff ] && exit 0" "exec $(command -v git) \"\$@\"" > "$D/git"; chmod +x "$D/git"
PATH="$D:$PATH" bash "$HERE/fetch-compared-trees.sh" > "$D/out" 2>&1; ck "a diff that fetched nothing is a red" "$?" 1
ck "the red gives the count" "$(grep -c '[1-9][0-9]* object(s) of the compared trees are not in this clone' "$D/out")" 1

echo "fetch-compared-trees: $((ran - bad)) of $ran checks passed"
[ "$bad" = 0 ]
