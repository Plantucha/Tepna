#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
#
# fetch-compared-trees.sh [<ref> …] — brings each file content of HEAD, of each <ref> (origin/main when
# none is given) and of the merge base of each two of them into a clone made without contents
# (`filter: blob:none`). An empty argument is skipped: a push run has no pull request to name.
#
# WHY. In such a clone `git show <base>:<file>` is a read from the network, and it can fail. Many checks
# read a failed `git show` as "the file was absent at the base", which is a legal green. So a CI job that
# downloads no old content runs this step first. The step is the one place that can fail for the network.
# The proof is the count at the end, and not the exit code of the diffs: git names each content that the
# clone does not hold.
#
# Exit 0: the clone holds each content of those trees. Exit 1: it does not, or git failed.
set -euo pipefail

fail() { echo "::error::fetch-compared-trees: $1"; exit 1; }

refs=(HEAD)
for r in "$@"; do [ -z "$r" ] || refs+=("$r"); done
[ "${#refs[@]}" -gt 1 ] || refs+=(origin/main)

# HEAD of a pull request run is a merge commit, so the head of the branch and the point where the branch
# left main are two more trees. A check that reads `<base>...<head>` reads both.
trees=("${refs[@]}")
for ((i = 0; i < ${#refs[@]}; i++)); do
  for ((j = i + 1; j < ${#refs[@]}; j++)); do
    mb="$(git merge-base "${refs[i]}" "${refs[j]}")" || fail "no merge base between ${refs[i]} and ${refs[j]}"
    trees+=("$mb")
  done
done

# A diff fetches in one request the contents that it prints. `--no-renames` prints both sides of a move.
for t in "${trees[@]}"; do
  git diff --no-renames "$t" HEAD > /dev/null || fail "git could not read the contents of $t"
done

list="$(git rev-list --objects --missing=print --no-walk "${trees[@]}")" || fail "git could not list the compared trees"
absent="$(grep -c '^?' <<< "$list" || true)"
[ "$absent" = 0 ] || fail "$absent object(s) of the compared trees are not in this clone"
echo "✓ the clone holds each of the $(wc -l <<< "$list") object(s) of ${refs[*]} and their merge bases"
