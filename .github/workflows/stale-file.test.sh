#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
#
# The stale-file check, on repositories made here. The test runs the STEP OF THE WORKFLOW, cut out of
# `stale-file.yml`. The first form of this test held a copy of the step, so a fault of the step was a
# fault of the copy, and the copy printed its verdicts and always exited 0 (2026-12-23).
set -uo pipefail
# A caller can hold GIT_DIR, and `git init` below would then write to that repository (tools/git-env.mjs).
# shellcheck disable=SC2046 # one word for each name
unset $(git rev-parse --local-env-vars)
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
D="$(mktemp -d)" || exit 1
trap 'rm -rf "$D"' EXIT
export RUNNER_TEMP="$D/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
mkdir "$RUNNER_TEMP"
bad=0 ran=0
ck() { # <name> <got> <want>
  ran=$((ran + 1))
  if [ "$2" = "$3" ]; then echo "  ✓ $1"; else bad=$((bad + 1)); echo "  ✗ $1 — got '$2', want '$3'"; fi
}

# The text of the one `run: |` block, without its indent.
awk '/^        run: \|$/ {on = 1; next} on && /[^ ]/ && !/^          / {exit} on {print substr($0, 11)}' \
  "$HERE/stale-file.yml" > "$D/step.sh"
ck "the step was cut out of the workflow" "$(grep -c 'comm -12' "$D/step.sh")" 1

# One made-up GitHub (`hub`) and one runner clone (`work`) for each case.
start() {
  rm -rf "$D/hub" "$D/work"
  git init -q -b main "$D/hub"
  cd "$D/hub" || exit 1
  git config user.email t@example.invalid; git config user.name t
  git config uploadpack.allowFilter true
  mkdir briefs
  seq 1 40 > briefs/X-BRIEF.md; echo idx > DOCS-INDEX.md; echo code > app.js
  git add briefs/X-BRIEF.md DOCS-INDEX.md app.js; git commit -qm base
}
edit() { # <file> <line of text>: put one line on top
  printf '%s\n' "$2" | cat - "$1" > "$D/t"; cat "$D/t" > "$1"; git add "$1"; git commit -qm "$2"
}
REAL_GIT="$(command -v git)"
fake_git() { # <verb> <exit code>: a git that answers one verb by itself
  cat > "$D/git" <<X
#!/bin/sh
[ "\$1" = $1 ] && exit $2
exec $REAL_GIT "\$@"
X
  chmod +x "$D/git"
}
# Run the step as the runner does (`bash -e`), with the PR head from the event. Prints the exit code.
step() { # <PR head> [clone options]
  local head="$1"; shift
  git switch -q main
  git clone -q --no-local "$@" "file://$D/hub" "$D/work" 2>/dev/null
  if [ -n "${CUT:-}" ]; then
    # A git that answers the fetch and cannot get a content: the promisor remote is gone.
    git -C "$D/work" config remote.origin.promisor true
    fake_git fetch 0; mv "$D/hub" "$D/gone"
  fi
  (cd "$D/work" && PATH="${CUT:+$D:}$PATH" BASE_REF=main PR_HEAD="$head" bash -e "$D/step.sh") > "$D/out" 2>&1
  local rc=$?
  if [ -n "${CUT:-}" ]; then mv "$D/gone" "$D/hub"; fi
  echo "$rc"
}

# A · the PR and main both changed the brief, in different places. Git merges that with no conflict.
start; git switch -qc pr; echo "my edit" >> briefs/X-BRIEF.md; git add briefs/X-BRIEF.md; git commit -qm "my edit"
PR=$(git rev-parse HEAD); git switch -q main; edit briefs/X-BRIEF.md "their answer"
git merge -q --no-commit --no-ff pr > /dev/null 2>&1; ck "A · git itself sees no conflict" "$?" 0; git merge --abort
ck "A · a brief that moved on main is a red" "$(step "$PR")" 1
ck "A · the red names the brief" "$(grep -c '▸ briefs/X-BRIEF.md' "$D/out")" 1

# B · main changed source only. Source is the job of git.
start; git switch -qc pr; edit briefs/X-BRIEF.md "my edit"; PR=$(git rev-parse HEAD)
git switch -q main; edit app.js "churn"
ck "B · source churn on main is not a red" "$(step "$PR")" 0

# C · the PR stands on the tip of main.
start; edit briefs/X-BRIEF.md "their answer"; git switch -qc pr; edit briefs/X-BRIEF.md "my edit"
ck "C · a PR on the tip of main is not a red" "$(step "$(git rev-parse HEAD)")" 0

# D · no PR head in the event: the step says so (board #19390 F1).
start; git switch -qc pr; edit briefs/X-BRIEF.md "my edit"
ck "D · an event with no PR head passes" "$(step '')" 0
ck "D · and the step says that the checkout is the head" "$(grep -c '::notice::no PR head' "$D/out")" 1

# E · the PR MOVED the brief, and main changed it. Rename detection prints the new name only (board #20303).
start; git switch -qc pr; git mv briefs/X-BRIEF.md briefs/Y-BRIEF.md; edit briefs/Y-BRIEF.md "my edit"
PR=$(git rev-parse HEAD); git switch -q main; edit briefs/X-BRIEF.md "their answer"
ck "E · a moved brief that changed on main is a red" "$(step "$PR")" 1
ck "E · the red names the old name" "$(grep -c '▸ briefs/X-BRIEF.md' "$D/out")" 1
rm -rf "$D/work"
CUT=1; ck "E · the same red in a clone with no file contents and no remote" "$(step "$PR" --filter=blob:none)" 1
ck "E · and it names the old name" "$(grep -c '▸ briefs/X-BRIEF.md' "$D/out")" 1
CUT=

# G · names that git prints in quotes, and one with a space (board #20391). Each name is one file.
# The last name holds a byte that is not UTF-8, and `grep` in a UTF-8 locale calls such a list binary.
export LC_ALL=C.UTF-8
for n in 'briefs/É-BRIEF.md' 'briefs/a "q"-BRIEF.md' $'briefs/a\tb-BRIEF.md' $'briefs/a\nb-BRIEF.md' 'briefs/a b-BRIEF.md' $'briefs/\xc9-BRIEF.md'; do
  start; cp briefs/X-BRIEF.md "$n"; git add "$n"; git commit -qm "one more brief"
  git switch -qc pr; echo "my edit" >> "$n"; git add "$n"; git commit -qm "my edit"; PR=$(git rev-parse HEAD)
  git switch -q main; edit "$n" "their answer"
  ck "G · ${n@Q} that moved on main is a red" "$(step "$PR")" 1
  ck "G · the red names it on one line" "$(LC_ALL=C grep -acF "▸ ${n//$'\n'/?}" "$D/out")" 1
  ck "G · and it shows the commit of main" "$(LC_ALL=C grep -ac '^      [0-9a-f]* their answer$' "$D/out")" 1
  rm -rf "$D/work"; git switch -q pr; git rebase -q main > /dev/null 2>&1
  ck "G · after a rebase it is not a red" "$(step "$(git rev-parse HEAD)")" 0
done

# H · the head holds the text of main (board #26949). A Mergify batch keeps its old base after the
# PRs before it merge, so the two lists name the file, and its content is the same on the two sides.
# The first commit of the branch is its own. Without it the same edit on the same parent is the SAME
# commit as the one of main, the branch then stands on main, and the case tests nothing.
batch() { # a branch from the old base that holds the edit of main, and one more change
  start; git switch -qc pr; git commit -q --allow-empty -m "the batch starts"
  edit briefs/X-BRIEF.md "their answer"; edit "$1" "my edit"
  PR=$(git rev-parse HEAD); git switch -q main; edit briefs/X-BRIEF.md "their answer"
}
batch app.js
ck "H · the branch does not stand on main" "$(git merge-base --is-ancestor main "$PR"; echo $?)" 1
ck "H · the same content at the head and on main is not a red" "$(step "$PR")" 0
ck "H · the run prints the file that left the overlap" "$(grep -c '^= briefs/X-BRIEF.md moved on main, and the head holds the same content' "$D/out")" 1
rm -rf "$D/work"
CUT=1; ck "H · the same in a clone with no file contents and no remote" "$(step "$PR" --filter=blob:none)" 0
CUT=
# The same branch name as a Mergify batch gives no exemption: the content decides.
batch briefs/X-BRIEF.md; git branch -qm pr mergify/merge-queue/made-up-0000
ck "H · different content is a red, also on a branch with the name of a batch" "$(step "$PR")" 1
ck "H · and no file left the overlap" "$(grep -c '^= ' "$D/out")" 0
# Two guarded files: one has the same content, and one does not.
start; git switch -qc pr; git commit -q --allow-empty -m "the batch starts"
edit DOCS-INDEX.md "their row"; edit briefs/X-BRIEF.md "my edit"; PR=$(git rev-parse HEAD)
git switch -q main; edit DOCS-INDEX.md "their row"; edit briefs/X-BRIEF.md "their answer"
ck "H · one same file and one different file is a red" "$(step "$PR")" 1
ck "H · the red names the different file only" "$(grep -c '▸ ' "$D/out") $(grep -c '▸ briefs/X-BRIEF.md' "$D/out")" "1 1"
ck "H · and the same file left the overlap" "$(grep -c '^= DOCS-INDEX.md moved on main' "$D/out")" 1
# A deletion on each side.
start; git switch -qc pr; edit briefs/X-BRIEF.md "my edit"; PR=$(git rev-parse HEAD)
git switch -q main; git rm -q briefs/X-BRIEF.md; git commit -qm "main deleted it"
ck "H · a file that main deleted is a red" "$(step "$PR")" 1
start; git switch -qc pr; git rm -q briefs/X-BRIEF.md; git commit -qm "the head deleted it"; PR=$(git rev-parse HEAD)
git switch -q main; edit briefs/X-BRIEF.md "their answer"
ck "H · a file that the head deleted is a red" "$(step "$PR")" 1
# A git that cannot read the object: the file stays in the overlap.
batch app.js; rm -rf "$D/work"; git clone -q --no-local "file://$D/hub" "$D/work" 2>/dev/null
fake_git rev-parse 128
(cd "$D/work" && PATH="$D:$PATH" BASE_REF=main PR_HEAD="$PR" bash -e "$D/step.sh") > "$D/out" 2>&1
ck "H · a git that cannot read the object is a red" "$?" 1
ck "H · and the red names the file" "$(grep -c '▸ briefs/X-BRIEF.md' "$D/out")" 1

# F · git fails: a red, never "0 guarded files".
rm -rf "$D/work"; git clone -q --no-local "file://$D/hub" "$D/work" 2>/dev/null
for verb in fetch diff; do
  fake_git "$verb" 128
  (cd "$D/work" && PATH="$D:$PATH" BASE_REF=main PR_HEAD="$PR" bash -e "$D/step.sh") > "$D/out" 2>&1
  ck "F · a git $verb that fails is a red" "$?" 1
  ck "F · and the red says that nothing was compared" "$(grep -c '::error::.*nothing was compared' "$D/out")" 1
done

echo "stale-file step: $((ran - bad)) of $ran checks passed"
[ "$bad" = 0 ]
