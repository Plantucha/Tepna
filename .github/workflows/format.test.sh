#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
#
# The changed-files step of `format.yml`, on repositories made here. The test cuts the STEP out of the
# workflow and runs it with `bash -e`, as the runner does. A case with the remote absent must be red:
# Biome read such a git as "0 files" and exited 0 (board #20303, #20388).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
D="$(mktemp -d)" || exit 1
trap 'rm -rf "$D"' EXIT
export RUNNER_TEMP="$D/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
mkdir "$RUNNER_TEMP" "$D/bin"
bad=0 ran=0
ck() { # <name> <got> <want>
  ran=$((ran + 1))
  if [ "$2" = "$3" ]; then echo "  ✓ $1"; else bad=$((bad + 1)); echo "  ✗ $1 — got '$2', want '$3'"; fi
}

# The pinned Biome of this checkout. `npx` in a made-up repository would ask the network for one.
BIOME="$ROOT/node_modules/.bin/biome"
if [ ! -x "$BIOME" ]; then echo "  ✗ no Biome in node_modules — run npm ci"; exit 2; fi
export BIOME
cat > "$D/bin/npx" << 'EOF'
#!/usr/bin/env bash
shift
exec "$BIOME" "$@"
EOF
chmod +x "$D/bin/npx"

awk '/^        run: \|$/ {on = 1; next} on && /[^ ]/ && !/^          / {exit} on {print substr($0, 11)}' \
  "$HERE/format.yml" | sed "s/\${{ github.base_ref || 'main' }}/main/" > "$D/step.sh"
ck "the step was cut out of the workflow" "$(grep -c 'biome ci' "$D/step.sh")" 1
ck "and no expression of the runner stays in it" "$(grep -c '{{' "$D/step.sh")" 0

# One made-up GitHub (`hub`), and one runner clone (`work`) for each case.
GOOD="const a = 1;
export { a };"
BAD="const   a = 1
export {a}"
start() {
  rm -rf "$D/hub"
  git init -q -b main "$D/hub"
  cd "$D/hub" || exit 1
  git config user.email t@example.invalid; git config user.name t
  git config uploadpack.allowFilter true
  cp "$ROOT/biome.json" biome.json
  printf '%s\n' "$BAD" > old.js                       # a file of main that the PR does not change
  { printf '%s\n' "$GOOD"; seq -f '// line %g' 1 40; } > moved.js
  printf '%s\n' "$GOOD" > gone.js
  git add biome.json old.js moved.js gone.js; git commit -qm base
  git switch -qc pr
}
save() { git add "$1"; git commit -qm "$1"; }
step() { # [no-remote]: the exit code of the step in a clone with no file contents
  rm -rf "$D/work" "$D/out"
  git clone -q --no-local --filter=blob:none -b pr "file://$D/hub" "$D/work" 2> /dev/null || return 90
  cd "$D/work" || return 91
  if [ "${1:-}" = no-remote ]; then
    # `git fetch origin main` must pass here, or it hides the read of old contents that this case is about.
    cat > "$D/bin/git" << 'EOF'
#!/usr/bin/env bash
[ "$1" = fetch ] && [ "$2" = --no-tags ] && exit 0
exec "$REAL_GIT" "$@"
EOF
    chmod +x "$D/bin/git"
    git remote set-url origin "file://$D/absent"
  fi
  PATH="$D/bin:$PATH" bash -e "$D/step.sh" > "$D/out" 2>&1
  local rc=$?
  rm -f "$D/bin/git"
  cd "$D" || exit 1
  sed -i 's/\x1b\[[0-9;]*m//g' "$D/out"
  return "$rc"
}
REAL_GIT="$(command -v git)"
export REAL_GIT
checked() { grep -oE 'Checked [0-9]+ files?' "$D/out" | grep -oE '[0-9]+' | head -n 1; }
run() { step "$@"; echo $?; }

# A · one moved file and one new file with a bad format: the two files, and a red.
start; git mv moved.js other.js; echo "// more" >> other.js; save other.js
printf '%s\n' "$BAD" > new.js; save new.js
ck "A · a badly formatted new file is a red (the code of xargs for a command that failed)" "$(run)" 123
ck "A · Biome read the two files" "$(checked)" 2
ck "A · the step names the file" "$(grep -q 'new.js' "$D/out"; echo $?)" 0
ck "A · it does not name the bad file that the PR left alone" "$(grep -q 'old.js' "$D/out"; echo $?)" 1

# B · the same PR in a clone that lost its remote. The diff reads old contents, and git has none.
ck "B · with the remote absent the step is a red (the code of git)" "$(run no-remote)" 128
ck "B · and Biome did not start" "$(checked)" ""

# C · good files only.
start; printf '%s\n' "$GOOD" > "a name.js"; save "a name.js"
ck "C · a good file with a space in its name passes" "$(run)" 0
ck "C · and Biome read it" "$(checked)" 1

# D · a PR with no script: `biome.json` skips the file.
start; echo "text" > note.md; save note.md
ck "D · a PR with no script passes" "$(run)" 0
ck "D · and Biome read no file" "$(checked)" 0

# E · a PR that only deletes. An empty list must not become "check the whole tree".
start; git rm -q gone.js; git commit -qm gone
ck "E · a PR that only deletes passes" "$(run)" 0
ck "E · and Biome did not start" "$(checked)" ""

# F · main changed a bad file after the PR left it. That is not a change of the PR.
start; printf '%s\n' "$GOOD" > new.js; save new.js
git switch -q main; echo "// main" >> old.js; save old.js; git switch -q pr
ck "F · a file that only main changed does not count" "$(run)" 0
ck "F · and Biome read the file of the PR" "$(checked)" 1

# G · `biome.json` excludes `docs/`. A bad script there is in the list, and Biome does not read it.
start; mkdir docs; printf '%s\n' "$BAD" > docs/x.js; save docs/x.js
ck "G · a bad script that biome.json excludes passes, also alone" "$(run)" 0
ck "G · and Biome read no file" "$(checked)" 0
git -C "$D/hub" switch -q pr; cd "$D/hub" || exit 1; printf '%s\n' "$GOOD" > new.js; save new.js
ck "G · and it passes beside a good file" "$(run)" 0
ck "G · and Biome read the good file only" "$(checked)" 1

echo "format step: $((ran - bad)) of $ran checks passed"
[ "$bad" = 0 ]
