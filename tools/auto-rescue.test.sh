#!/usr/bin/env bash
# SPDX-FileCopyrightText: Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# auto-rescue.test.sh — self-test for auto-rescue.sh.
#
# Each case runs in a made-up repository under a temp directory. A shim `git` on PATH fails ONE named
# subcommand and passes every other call to the real git, so each case reaches exactly one exit.
# A failed case must print its own message, exit 2, and leave no ref under refs/rescue/.
set -uo pipefail
# A caller can hold GIT_DIR, and `git init` below would then write to that repository (tools/git-env.mjs).
# shellcheck disable=SC2046 # one word for each name
unset $(git rev-parse --local-env-vars)
S="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/auto-rescue.sh"
fail=0

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

REAL_GIT="$(command -v git)"
export REAL_GIT
mkdir "$TMP/shim"
cat > "$TMP/shim/git" <<'SHIM'
#!/usr/bin/env bash
sub=""; skip=0
for a in "$@"; do
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in -C) skip=1 ;; *) sub="$a"; break ;; esac
done
[ "$sub" = "${FAIL_SUB:-}" ] && exit 128
exec "$REAL_GIT" "$@"
SHIM
chmod +x "$TMP/shim/git"

fresh() { # fresh <name> <clean|dirty>
  local d="$TMP/$1"
  git init -q -b main "$d"
  printf 'one\n' > "$d/a.txt"
  git -C "$d" add a.txt && git -C "$d" commit -qm base
  if [ "$2" = dirty ]; then
    printf 'two\n' >> "$d/a.txt"
    printf 'new\n' > "$d/b.txt"
  fi
}

refs() { git -C "$1" for-each-ref --format='%(refname)' 'refs/rescue/*' | wc -l | tr -d ' '; }

expect() { # expect <exit> <refs> <text> <label> <dir> [<failing subcommand>]
  local want="$1" nrefs="$2" text="$3" label="$4" dir="$5" sub="${6:-}" out rc got before after
  before="$(git -C "$dir" status --porcelain)"
  out="$(FAIL_SUB="$sub" PATH="$TMP/shim:$PATH" bash "$S" "$dir" 2>&1)"; rc=$?
  after="$(git -C "$dir" status --porcelain)"
  got="$(refs "$dir")"
  if [ "$rc" = "$want" ] && [ "$got" = "$nrefs" ] && [[ "$out" == *"$text"* ]] && [ "$before" = "$after" ]; then
    echo "  ok    exit $rc  $label"
  else
    echo "  FAIL  $label: exit $rc (want $want), $got ref(s) (want $nrefs), output: $out"
    fail=1
  fi
}

fresh clean clean
expect 0 0 "" "clean tree → nothing to do" "$TMP/clean"

fresh dirty dirty
expect 0 1 "snapshotted 2 path(s)" "dirty tree → one ref" "$TMP/dirty"
if [ "$(git -C "$TMP/dirty" show "$(git -C "$TMP/dirty" for-each-ref --format='%(refname)' 'refs/rescue/*'):b.txt")" = new ]; then
  echo "  ok            the ref holds the untracked file"
else
  echo "  FAIL  the ref does not hold the untracked file"; fail=1
fi
expect 0 1 "" "same tree again → no second ref" "$TMP/dirty"

fresh status dirty
expect 2 0 "git status failed" "status cannot be read → 2, never \"clean\"" "$TMP/status" status
fresh stage dirty
expect 2 0 "could not stage" "cannot stage → 2" "$TMP/stage" add
fresh wtree dirty
expect 2 0 "write-tree failed" "write-tree fails → 2" "$TMP/wtree" write-tree
fresh ctree dirty
expect 2 0 "commit-tree failed" "commit-tree fails → 2" "$TMP/ctree" commit-tree
fresh uref dirty
expect 2 0 "update-ref failed" "update-ref fails → 2, never \"snapshotted\"" "$TMP/uref" update-ref

mkdir "$TMP/plain"
out="$(GIT_CEILING_DIRECTORIES="$TMP" bash "$S" "$TMP/plain" 2>&1)"; rc=$?
if [ "$rc" = 2 ] && [[ "$out" == *"not a git repository"* ]]; then echo "  ok    exit 2  not a repository"; else echo "  FAIL  not a repository: exit $rc, output: $out"; fail=1; fi

if [ "$fail" = 0 ]; then echo "auto-rescue.test: all passed"; else echo "auto-rescue.test: FAILED"; exit 1; fi
