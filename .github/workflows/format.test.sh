#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
#
# The changed-files step of Biome, on repositories made here. The test runs the STEP OF THE WORKFLOW, cut
# out of `format.yml`, with the real Biome of this checkout. Biome reads a git that failed as "0 files" and
# exits 0, so a step that ends green can have checked nothing. The text of the step cannot show that.
set -uo pipefail
# A caller can hold GIT_DIR, and `git init` below would then write to that repository (tools/git-env.mjs).
# shellcheck disable=SC2046 # one word for each name
unset $(git rev-parse --local-env-vars)
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
D="$(mktemp -d)" || exit 1
trap 'rm -rf "$D"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
bad=0 ran=0
ck() { # <name> <got> <want>
  ran=$((ran + 1))
  if [ "$2" = "$3" ]; then echo "  ✓ $1"; else bad=$((bad + 1)); echo "  ✗ $1 — got '$2', want '$3'"; fi
}

BIOME="$ROOT/node_modules/@biomejs/biome/bin/biome"
[ -f "$BIOME" ] || { echo "format.test.sh: no Biome in node_modules — run npm ci. This test looked at nothing."; exit 1; }

# The text of the step that holds `biome ci --changed`, without its indent. GitHub fills the expression.
awk '/^        run: \|$/ {on = 1; next} on && /[^ ]/ && !/^          / {exit} on {print substr($0, 11)}' \
  "$HERE/format.yml" | sed "s/\${{ github.base_ref || 'main' }}/main/" > "$D/step.sh"
ck "the step was cut out of the workflow" "$(grep -c '^npx @biomejs/biome ci --changed' "$D/step.sh")" 1
# shellcheck disable=SC2016 # the text `${{` is the thing to look for
ck "no expression of GitHub is left in it" "$(grep -c '\${{' "$D/step.sh")" 0

# `npx` finds the package in the repository, and the made-up one has none. This one answers with the real Biome.
mkdir "$D/bin" "$D/cut"
cat > "$D/bin/npx" <<X
#!/bin/sh
[ "\$1" = @biomejs/biome ] || { echo "npx: not the package of the step: \$1"; exit 97; }
shift
exec node "$BIOME" "\$@"
X
# A git that answers the fetch and cannot get a content: the promisor remote is gone.
cat > "$D/cut/git" <<X
#!/bin/sh
[ "\$1" = fetch ] && exit 0
exec $(command -v git) "\$@"
X
chmod +x "$D/bin/npx" "$D/cut/git"

GOOD="const a = 1;
export default a;"
UGLY="const a    =   1
export default a"

# One made-up GitHub (`hub`) with a branch `pr` that holds one new file, and one light clone of it (`work`).
start() { # <text of the new file>
  rm -rf "$D/hub" "$D/work"
  git init -q -b main "$D/hub"
  cd "$D/hub" || exit 1
  git config user.email t@example.invalid; git config user.name t
  git config uploadpack.allowFilter true
  cp "$ROOT/biome.json" biome.json
  printf '%s\n' "$UGLY" > old.js; seq 1 60 > notes.txt
  git add biome.json old.js notes.txt; git commit -qm base
  git switch -qc pr
  # A file that moved and changed: rename detection reads its old content, which a light clone lacks.
  git mv notes.txt moved.txt; echo more >> moved.txt; git add moved.txt
  printf '%s\n' "$1" > new.js; git add new.js; git commit -qm "the pull request"
}
step() { # Prints the exit code. With CUT set, the remote is gone when the step starts.
  git clone -q --no-local --filter=blob:none -b pr "file://$D/hub" "$D/work" 2> /dev/null
  [ -z "${CUT:-}" ] || mv "$D/hub" "$D/gone"
  (cd "$D/work" && PATH="${CUT:+$D/cut:}$D/bin:$PATH" bash -e "$D/step.sh") > "$D/raw" 2>&1
  local rc=$?
  sed 's/\x1b\[[0-9;]*m//g' "$D/raw" > "$D/out" # Biome colours its output on some terminals
  [ -z "${CUT:-}" ] || mv "$D/gone" "$D/hub"
  echo "$rc"
}
files() { sed -n 's/^Checked \([0-9]*\) files\{0,1\}.*/\1/p' "$D/out"; }

start "$GOOD"
ck "A · a pull request with a clean file is green" "$(step)" 0
ck "A · …and Biome read that one file, not the old one with the bad format" "$(files)" 1

start "$UGLY"
ck "B · a new file with a bad format is a red" "$(step)" 1
ck "B · …and the output names that file" "$(grep -c '^new\.js' "$D/out")" 1

start "$UGLY"
ck "C · a clone that cannot get an old content is a red" "$([ "$(CUT=1 step)" != 0 ] && echo red)" red
ck "C · …and Biome did not start" "$(grep -c 'Checked' "$D/out")" 0

# The reason of the guard: with no `git diff` before it, the same clone ends green over a bad file.
grep -v '^git diff' "$D/step.sh" > "$D/t"; mv "$D/t" "$D/step.sh"
start "$UGLY"
ck "D · CONTROL · without the guard the same clone ends green" "$(CUT=1 step)" 0
ck "D · …over no file" "$(files)" 0

echo "format.test.sh: $((ran - bad)) of $ran passed"
[ "$bad" = 0 ]
