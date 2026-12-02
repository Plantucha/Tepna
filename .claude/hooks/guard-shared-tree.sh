#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# guard-shared-tree.sh — PreToolUse(Bash) guard for a repo worked by SEVERAL agent
# sessions at once.
#
# This checkout is routinely shared. Files you did not create are routinely in the
# tree. Two classes of git command are therefore unsafe here, and both have already
# caused real damage:
#
#   BLANKET STAGING  git add -A / git add . / git commit -a
#     Sweeps whatever a concurrent session has in flight into YOUR commit, published
#     under YOUR message. Happened: commit cabd7f7 ("fix(ppgdex): …") also carries an
#     unrelated CPAP brief, its DOCS-INDEX row, and a ledger regen.
#
#   TREE DESTRUCTION  git reset --hard / git checkout . / git restore . /
#                     git stash / git clean -f
#     Discards uncommitted work that may be another session's ONLY copy. Nearly
#     happened: a session tried to reset this tree while another's unbacked-up clock
#     fix was sitting in it.
#
# Denies with an explanation so the agent adjusts rather than retries.
# Read-only forms (git stash list/show) are allowed.
#
# Escape hatch: CLAUDE_ALLOW_BLANKET_GIT=1 (set it deliberately, when you know the
# tree is yours alone).
# ═══════════════════════════════════════════════════════════════════════════════
set -uo pipefail

# ⚠ STDIN IS DRAINED FIRST, BEFORE ANY EXIT. The harness writes the tool-call JSON into this
# hook's stdin, so a hatch that exits before reading it leaves the writer on a closed pipe and
# the writer takes SIGPIPE (141 under `pipefail`). Same contract and same fix as trim-output.sh
# (#3493). The test reads the WRITER's fate, because a verdict of "not 2" cannot see it.
payload="$(cat 2>/dev/null)" || exit 0
[ "${CLAUDE_ALLOW_BLANKET_GIT:-}" = "1" ] && exit 0

cmd="$(printf '%s' "$payload" | jq -r '.tool_input.command // empty' 2>/dev/null)" || exit 0
[ -z "$cmd" ] && exit 0

cmdn="${cmd//\\$'\n'/ }"; cmdn="${cmdn//$'\n'/ }"      # fold continuations + newlines
cmd_noquotes="$(sed "s/'[^']*'/''/g; s/\"[^\"]*\"/\"\"/g" <<<"$cmdn")"
# …AND STRIP HEREDOC BODIES TOO. The quote-stripping above exists because a commit MESSAGE may
# legitimately contain `-a`. But the long messages written in this repo arrive by HEREDOC
# (`git commit -F - <<'MSG' … MSG`), which is not quoted — so a message that merely mentions
# `git commit -a`, as one documenting THIS FILE must, was denied. Same intent, one more delimiter.
# Measured 2026-08-05: it blocked the commit shipping the rebase-guard rule.
cmd_noquotes="$(printf '%s' "$cmd_noquotes" | sed -E "s/<<-?'?([A-Za-z_][A-Za-z0-9_]*)'?.*[[:space:]]\1([[:space:]]|$)/ /g")"

# ── A HEREDOC BODY IS DATA — AND EVERY RULE GETS TO SEE THAT, NOT JUST `commit` ──────────────────
#    Residue 2026-09-20-guard-strips-quotes-for-one-rule-only: the stripping above is wired into ONE
#    of twelve rules, so whether a session may WRITE DOWN what it did depends on which rule the thing
#    it did belongs to. Measured on the live hook: a `git commit -F - <<'MSG'` whose message merely
#    DESCRIBES a blanket add is denied — by the `add` rule, which reads the body raw — even though the
#    `commit` rule strips it. The commit message is the artifact whose whole job is to describe what
#    was done, so the more precisely a session documents itself, the more likely it is blocked.
#
#    ⚠ THE ROW'S OWN REMEDY IS REFUSED, AND MEASURED BEFORE REFUSING. It says the reasoning
#    generalises to every rule — i.e. match `$cmd_noquotes` everywhere. That would REOPEN a live
#    bypass: quotes after `bash -c` are CODE, and the raw match is what catches them. Five probes
#    against the shipped hook, reading the JSON decision (this hook denies via stdout and EXITS 0):
#        deny  git add -A
#        deny  bash -c "git add -A"        <- goes dark under the row's remedy
#        deny  git clean -f
#        deny  bash -c 'git clean -f'      <- goes dark under the row's remedy
#        deny  git commit -F - <<'MSG' … describes the -A form in prose … MSG   <- the defect
#
#    So the line is not quotes-vs-raw, it is DATA-vs-CODE, and the shell already draws it: a heredoc
#    body is data UNLESS the heredoc feeds an interpreter (`bash <<EOF`, `python3 - <<PY`, `sh -s`),
#    where the body is the program. `$cmd_nohere` therefore blanks heredoc bodies for ALL rules, and
#    LEAVES the interpreter ones in place — a property of the shell, not a heuristic tuned to today.
#    Quote-stripping stays `commit`-only for exactly the same reason it always was.
# ⚠ THE DECISION IS MADE PER HEREDOC, WALKING THE TEXT (residue 2026-09-23-heredoc-strip-is-decided-once-
#   for-many). It used to be made ONCE, for the first heredoc, and applied to all of them with `sed … /g`,
#   so a plain heredoc ahead of an interpreter one (`cat > n.md <<MD … MD` then `bash <<SH git add -A SH`)
#   blanked the interpreter's program too and every rule went blind to it. Now each `<<WORD` is judged on
#   the text between the previous heredoc's closer and itself — which is where its owner is named.
cmd_nohere=""
_hd_rest="$cmdn"
_hd_open="<<-?'?([A-Za-z_][A-Za-z0-9_]*)'?"
while [[ "$_hd_rest" =~ $_hd_open ]]; do
  _hd_tok="${BASH_REMATCH[0]}"; _hd_w="${BASH_REMATCH[1]}"
  _hd_pre="${_hd_rest%%"$_hd_tok"*}"
  _hd_post="${_hd_rest#*"$_hd_tok"}"
  # ⚠ THE STRIP FAILS CLOSED, reusing the rule the rebase-guard learned the hard way: a terminator word
  #   appearing a SECOND time as a standalone token lets a strip swallow real commands after the heredoc
  #   (measured 2026-08-05: a body ending `A`, then a real `git checkout origin/main -- oxydex-dsp.js`,
  #   then a stray `A` — the checkout was stripped and the rule passed). So act only when the terminator
  #   appears EXACTLY ONCE standalone in the whole command; otherwise keep the rest of the text raw.
  if [ "$(printf '%s' "$cmdn" | grep -oE "(^|[[:space:]])$_hd_w([[:space:]]|$)" | wc -l)" -ne 1 ] \
     || ! [[ "$_hd_post" =~ (^|[[:space:]])"$_hd_w"([[:space:]]|$) ]]; then
    break
  fi
  _hd_end="${BASH_REMATCH[0]}"
  _hd_body="${_hd_post%%"$_hd_end"*}"
  _hd_after="${_hd_post#*"$_hd_end"}"
  # Does the command OWNING this heredoc read it as a program? If so the body is CODE and every rule
  # keeps it raw — but it is still SKIPPED PAST to its closer, so text inside a program is never
  # mistaken for a further heredoc opener.
  if printf '%s' "$_hd_pre" | grep -qE '(^|[;&|[:space:]])(bash|sh|zsh|python3?|node|perl|ruby|php)([[:space:]]|$)'; then
    cmd_nohere="$cmd_nohere$_hd_pre$_hd_tok$_hd_body$_hd_end"
  else
    cmd_nohere="$cmd_nohere$_hd_pre "
  fi
  _hd_rest="$_hd_after"
done
if [ -n "$_hd_rest" ]; then
  cmd_nohere="$cmd_nohere$_hd_rest"
fi

GITX='(^|[^[:alnum:]_-])([^[:space:];&|]*/)?git([[:space:]]+(-[cC][[:space:]]*("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:]]+)|--git-dir=("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:]]+)|--work-tree=("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:]]+)|--exec-path=[^[:space:]]*|--no-pager))*[[:space:]]+'
QT='["'"'"']?'

# HOW A RULE IS MATCHED — read this before adding one.
#
# Rules match $cmdn: the RAW command with line-continuations and newlines folded to spaces. RAW,
# because a quote-stripped match cannot see `bash -c "git add -A"`. FOLDED, because grep is
# line-oriented, so `git add \<newline> -A` otherwise splits across two lines and matches nothing —
# that one defeats every rule in this file at once.
#
# The single exception is the `commit` rule, which matches $cmd_noquotes: a commit MESSAGE legitimately
# contains these strings ("fix -a flag parsing"), and there is no non-Bash path to a commit message,
# so a raw match there blocks documenting the very rules in this file. Stripping quotes for that ONE
# rule does not reopen `bash -c "..."`, because the add/reset/clean rules still match it raw.
#
# Every rule composes $GITX rather than spelling its own anchor. $GITX absorbs a path prefix
# (/usr/bin/git) and git's global options (-C <p>, -c k=v, --git-dir=). Those defeated six of the
# seven rules when each rule hand-rolled its anchor and only update-ref handled -C.
#
# KNOWN GAPS — this guard stops the accidental form, not a determined one. It cannot see through
# shell evaluation: `G=git; $G add -A`, `$(echo git) add -A`, `echo -A | xargs git add`, or a
# `-c alias.z=...` indirection. Do not describe it as complete.


# ── A DENIAL CANCELS THE WHOLE INVOCATION, SO IT SAYS WHAT IT CANCELLED ─────────────────────────
#    Residue 2026-09-20-guard-denial-takes-the-whole-invocation. A PreToolUse hook denies the ENTIRE
#    Bash call, so a correct objection to one clause silently cancels every unrelated clause beside
#    it. THE REPORTABLE PROPERTY IS THE SILENCE, NOT THE BREADTH: the rule that fires is right, and
#    the operator is told a rule was violated while being told nothing about the work that was
#    cancelled to enforce it — a FALSE BELIEF ABOUT STATE, the same shape as a push returning rc=0
#    while carrying nothing. Measured instance: one call chained `gh pr create …` then a forced
#    worktree removal; the removal was denied, correctly, and THE PR WAS NEVER CREATED. Nothing said
#    so. It surfaced only when a later command tripped over the missing file.
#
#    The per-call blast radius is the harness's, not this hook's — it cannot run half an invocation.
#    What it CAN do is stop being silent, so the denial now lists the other top-level clauses. They
#    are split on `;`, `&&` and `||` at the top level only: a clause inside a quoted string or a
#    heredoc body is not a command, and splitting there would invent work that was never going to run.
#    ⚠ This is a REPORT, not a claim about what would have succeeded: a later clause might have
#    failed on its own merits. It says what was in the call, which is exactly what the operator
#    cannot otherwise see.
_other_clauses() {
  printf '%s' "$cmd_nohere" \
    | sed -E "s/'[^']*'/''/g; s/\"[^\"]*\"/\"\"/g" \
    | tr ';' '\n' | sed -E 's/[[:space:]]*(&&|\|\|)[[:space:]]*/\n/g' \
    | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' | grep -vE '^$' | head -8
}
# ── A FAIL-CLOSED GUARD OWES ITS USER THE WAY OUT, IN THE DENIAL ITSELF ─────────────────────────
#    A heredoc feeding an interpreter is read RAW, deliberately: the body is a program, and "this is
#    documentation" is a claim the guard cannot check — accepting it would reopen the `-c` bypass
#    through a different door. So prose composed inside `python3 - <<'PY'` that MENTIONS a forbidden
#    form is denied, and that is correct rather than regrettable ([[guards-read-prose-as-code]],
#    accepted deliberately as fail-closed).
#    But a session that did everything right and cannot tell a correct denial from a broken guard
#    reaches for the escape hatch — measured in #2088, where exactly that happened twice with
#    CLAUDE_ALLOW_STALE_BRIEF. So when the denied command carries an interpreter heredoc, the message
#    names the remedy: prose belongs in a plain file. It is one extra paragraph, shown only to the
#    sessions who need it.
#    ⚠ IT ALSO NAMES WHAT THE SHORTCUT COSTS, because the obvious shortcut is the wrong tool: the
#    hatch disables THIS WHOLE GUARD (`:32`, before every rule), so using it to write a PR body turns
#    off the protection against a blanket add in order to DESCRIBE one. Naming that is a stronger
#    deterrent than the advice alone.
#    ⚠ AND IT ASKS FOR A SELF-REPORT, because the obvious failure signal cannot be observed: nothing
#    records hatch usage — no telemetry, no log, an env var leaves no trace — so "sessions reached for
#    the hatch instead of moving to plain files" is unfalsifiable as a metric. A self-report is weak
#    evidence and it is the only evidence available; asking for it in the denial costs nothing and is
#    the difference between a check and a caveat.
_prose_remedy() {
  printf '%s' "$cmdn" | grep -qE "<<-?'?[A-Za-z_]" || return 0
  _pre1="$(printf '%s' "$cmdn" | sed -E "s/<<-?'?[A-Za-z_].*//")"
  printf '%s' "$_pre1" | grep -qE '(^|[;&|[:space:]])(bash|sh|zsh|python3?|node|perl|ruby|php)([[:space:]]|$)' || return 0
  # shellcheck disable=SC2016  # the single quotes hold PROSE about shell forms; expansion would rewrite the examples it shows.
  printf '\n\nWRITING PROSE THAT MENTIONS A FORBIDDEN FORM? The body of an INTERPRETER heredoc\n(`python3 - <<PY`, `bash <<EOF`) is a PROGRAM, so every rule reads it raw — the guard cannot tell\na quoted command inside a program from one about to run. A heredoc fed to anything else (a commit\nmessage, a PR body) IS treated as prose and is stripped. So:\n\n    cat > /tmp/body.md <<\x27EOF\x27      # prose in a plain file, no interpreter\n    ...\n    EOF\n    gh pr create --body-file /tmp/body.md\n    git commit -F /tmp/msg.txt\n\nThis is fail-closed on purpose: "it is only documentation" is a claim nothing can verify.\n\nTHE ESCAPE HATCH IS NOT THE REMEDY HERE. CLAUDE_ALLOW_BLANKET_GIT=1 disables THIS WHOLE GUARD,\nevery rule, for the rest of the command — so reaching for it to write a PR body means turning\noff the protection against a blanket add in order to describe one. The plain file costs a line.\nIf you do use the hatch on a prose denial, SAY SO in the PR or the commit: nothing records hatch\nuse, so a self-report is the only evidence that this paragraph is not working.'
}
deny() {
  local _n _list _extra=""
  _list="$(_other_clauses)"
  _n="$(printf '%s\n' "$_list" | grep -c . 2>/dev/null || echo 0)"
  if [ "${_n:-0}" -gt 1 ]; then
    _extra="$(printf '\n\n⚠ THIS DENIAL CANCELLED THE WHOLE INVOCATION — %s clause(s), none of which ran:\n%s\n\nOnly the clause named above was objected to; the rest were cancelled to enforce it and left NO\ntrace. Re-issue the ones you still want, separately, and check whether anything they were going to\nwrite is missing.' "$_n" "$(printf '%s\n' "$_list" | sed 's/^/    /')")"
  fi
  _extra="$_extra$(_prose_remedy)"
  jq -nc --arg r "$1$_extra" \
    '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'
  exit 0
}

# `git update-ref refs/heads/X` — moving a ref that may be CHECKED OUT
#
# THE REF IS NOT THE TREE. `update-ref` is PLUMBING: it moves the ref and touches neither the
# working tree nor the index, and unlike every porcelain equivalent it performs NO worktree check.
# Compare, on a checked-out `main`:
#     git fetch origin main:main      -> "refusing to fetch into branch ... checked out at ..."
#     git branch -f main origin/main  -> "cannot force update the branch 'main' used by worktree ..."
#     git push . origin/main:main     -> refused
#     git update-ref refs/heads/main  -> SILENTLY SUCCEEDS
#
# 2026-08-03: a session ran it every iteration to "sync local main". Sound while main was not
# checked out; it later was, and nobody re-checked. HEAD then advanced while the tree stayed frozen,
# so every file a merged PR ADDED read as deleted. A subsequent `git add -A` staged 214 entries
# including 47 live-file deletions — 25 of them changesets, which would have silently dropped ~20
# parallel work-units from the next changelog. The count GREW with every merge instead of converging.
#
# The check that hid it: `git rev-list --count HEAD..origin/main` returned 0. The ref WAS synced.
_RE2="$GITX"'(update-ref([[:space:]]+--stdin|[[:space:]]+(-d[[:space:]]+|--no-deref[[:space:]]+)*'"$QT"'refs/heads/)|branch[[:space:]]+([^;&|]*[[:space:]])?(-f\b|--force\b)|push[[:space:]]+\.([[:space:]]|$)|symbolic-ref[[:space:]]+HEAD)'
if grep -qE "$_RE2" <<<"$cmd_nohere"; then
  deny "BLOCKED: 'git update-ref refs/heads/...' in a shared checkout.

THE REF IS NOT THE TREE. update-ref is plumbing — it moves the ref and touches neither the working tree nor the index, and it is the ONLY form that skips git's checked-out-branch check. Every porcelain equivalent already refuses by name:

    git fetch origin main:main      refusing to fetch into branch ... checked out at ...
    git branch -f main origin/main  cannot force update the branch 'main' used by worktree ...

If the branch is checked out anywhere, moving its ref silently desynchronises that tree: files a merged PR ADDED then read as DELETED, and the next blanket add stages them for removal. That happened on 2026-08-03 — 47 live files, 25 of them changesets.

Instead, use the porcelain and let it refuse:
    git fetch origin main:main          # fails loudly if main is checked out
    # or work in your own worktree off origin/main and never touch local main at all

And to CHECK a tree is in sync, use 'git status --porcelain' (the tree), not 'git rev-list --count HEAD..origin/main' (the ref). The ref comparison returned 0 the whole time."
fi

# `git add -A` / `--all` / `.` / `:/`  — blanket staging
# `git add *` was allowed (adversarial pass 2026-08-05). Both spellings are blanket staging:
#   git add *     the SHELL expands it to every top-level entry
#   git add '*'   git's OWN pathspec glob, which matches every file RECURSIVELY — strictly worse
# Same damage as `-A`: it sweeps a concurrent session's in-flight files into your commit under your
# message. `git add ./*` is the same thing with a prefix.
_RE="$GITX"'add[[:space:]]+([^;&|]*[[:space:]])?(-A\b|--all\b|-u\b|--update\b|\.([[:space:]]|$)|:/|'"$QT"'(\./)?\*'"$QT"'([[:space:]]|$))'

# ── THE ONE BLANKET ADD THAT TOUCHES NOTHING: a TEMP-INDEX snapshot ──────────────────────────────
# CLAUDE.md §👥.2's own rescue recipe is `GIT_INDEX_FILE=/tmp/r.idx sh -c 'git add -A; git write-tree'`
# — the documented way to PRESERVE another session's uncommitted work without touching their tree.
# This guard denied it on the command text, so the procedure for rescuing work was itself
# unexecutable, and the documented escape hatch is for "when the tree is genuinely yours alone",
# which is precisely when a rescue is NOT needed. Measured 2026-08-16: a peer session could snapshot
# one file by explicit path but could not snapshot the 188-file shared tree at all.
#
# A blanket add into a SEPARATE index writes to a throwaway file. It touches no working-tree file and
# not the repo's index, so none of the damage this rule exists to prevent is reachable.
#
# DELIBERATELY NARROW. The exemption requires GIT_INDEX_FILE to name something that is NOT the repo's
# own index, so `GIT_INDEX_FILE=.git/index git add -A` stays DENIED — that is ordinary blanket
# staging wearing the recipe's clothes. `git commit -a` is not exempted at all: it commits.
_TEMPIDX=0
if grep -qE 'GIT_INDEX_FILE=[^[:space:];&|]+' <<<"$cmd_nohere" \
   && ! grep -qE 'GIT_INDEX_FILE=[^[:space:];&|]*\.git/index' <<<"$cmd_nohere"; then
  _TEMPIDX=1
fi

if [ "$_TEMPIDX" != 1 ] && grep -qE "$_RE" <<<"$cmd_nohere"; then
  deny "BLOCKED: blanket staging in a SHARED checkout (CONTRIBUTING §6).

Several agent sessions work this repo at once, so the working tree is not yours alone — a blanket add sweeps their in-flight files into your commit, under your message. That is exactly how cabd7f7 ended up carrying an unrelated brief.

Instead: stage by EXPLICIT PATH —
    git add path/to/file-you-actually-changed.js ...
Run 'git status' first; if files you don't recognize are there, LEAVE them.

Better still: work in your own worktree, where this cannot arise —
    node tools/wt-new.mjs <task>-<3 chars>   (claude/<task>-<3 chars> on /srv/data/wt, node_modules linked)"
fi

# `git commit -a` / `-am` / `--all`  — blanket staging via commit.
# Test against a QUOTE-STRIPPED copy: a commit MESSAGE may legitimately contain "-a"
# (e.g. git commit -m 'fix -a flag parsing') and must not be mistaken for the flag.
# Only this rule strips quotes (see the header block) — `git add "."` must still be caught by the rule above.
if grep -qE "$GITX"'commit\b[^;&|]*([[:space:]]-[a-zA-Z]*a[a-zA-Z]*\b|[[:space:]]--all\b)' <<<"$cmd_noquotes"; then
  deny "BLOCKED: 'git commit -a' stages every tracked modification in a SHARED checkout (CONTRIBUTING §6) — including other sessions' in-flight edits.

Instead: 'git add <explicit paths>' then a bare 'git commit'."
fi

# `git reset --hard` — destroys uncommitted work
if grep -qE "$GITX"'reset\b[^;&|]*(--hard|--keep)\b' <<<"$cmd_nohere"; then
  deny "BLOCKED: 'git reset --hard' discards uncommitted work in a SHARED checkout — which may be another session's ONLY copy.

If you must reset, FIRST preserve what is there (this does not touch the tree):
    TREE=\$(GIT_INDEX_FILE=/tmp/rescue.idx sh -c 'cp .git/index /tmp/rescue.idx; git add -A; git write-tree')
    git branch rescue/\$(date +%F)-wip \$(git commit-tree \$TREE -p HEAD -m 'rescue: WIP snapshot')
…then ask the user before discarding anything you did not write."
fi

# `git checkout <ref> -- <SOURCE path>` — the mid-rebase conflict "shortcut" that silently reverts work
#
# Nearly every PR here must rebase, because `main` moves during review and the two orchestrator
# bundles are re-bundled by ANY change to ANY inlined module — so PRs that share no source at all
# still collide in them. The obvious shortcut is fatal:
#
#     git checkout origin/main -- $(git diff --name-only --diff-filter=U)
#
# It is CORRECT for a generated artifact (whose content is a function of source — neither side is
# authoritative, so you take either and rebuild) and DESTRUCTIVE for a source file, and it fails
# SILENTLY: the rebase completes, the tree is clean, the branch pushes, and the commit message still
# describes changes that are no longer in it. Measured 2026-08-05: one such line reverted a test
# group, a DSP fix and a provenance entry out of a single commit. Only
# `git show HEAD:<file> | grep` caught it.
#
# ⚠ The ref separator must accept `=` as well as whitespace. `git restore --source=origin/main -- x.js`
# is the SAME operation as the space form and BYPASSED the first version of this rule, which looked
# for a ref only after whitespace. Found by an adversarial pass, not by review — the space form was
# the one anybody would think to test.
#
# This rule fires only when the path list contains something OUTSIDE the generated set — a bundle,
# docs/, provenance/ are all fine and pass through. It deliberately does NOT try to enumerate the
# generated set in bash: `tools/rebase-safe.mjs` reads it from the builders that own it, and this
# guard just refuses the hand-rolled form and points there.
# HEREDOC BODIES ARE TEXT, NOT COMMANDS. This rule matches a command SHAPE that people also need to
# WRITE ABOUT — a changeset, a brief, this file. Dogfooding it blocked the very `git add` that was
# committing the rule, because the staged changeset described the bypass it fixes. `$cmd_noquotes`
# does not help: a heredoc body is not quoted. So this rule alone also tests a copy with `<<'W' … W`
# bodies removed. Same tradeoff, and same reason, as the quote-stripping on `git commit -a` above.
# THE STRIP MUST FAIL CLOSED. `.*` is greedy and newlines are folded, so a terminator word appearing
# a SECOND time as a standalone token lets the strip swallow real commands after the heredoc —
# measured: a body ending `A`, a real `git checkout origin/main -- oxydex-dsp.js`, then a stray `A`,
# and the checkout was stripped and the rule passed. POSIX sed has no lazy quantifier, so instead:
# strip only when the terminator appears EXACTLY ONCE standalone (the closer; the opener `<<'W'` is
# quoted and does not count). Anything else keeps the full text and the rule runs on it.
# ONE HEREDOC-STRIPPING IMPLEMENTATION, NOT TWO. This rule grew its own copy (`cmd_nohd`) because it
# was the second rule to need it; the residue that made it every rule's (2026-09-20-guard-strips-
# quotes-for-one-rule-only) also made keeping a private copy a drift risk — two spellings of
# "a heredoc body is data" would eventually disagree about which bodies. `$cmd_nohere` above IS this
# rule's old logic, fail-closed test included, plus the interpreter exemption.
cmd_nohd="$cmd_nohere"
# THE SOURCE PATHS ARE EXTRACTED, NOT INFERRED FROM THE WHOLE COMMAND. Three holes in the first
# version, all found by an adversarial pass 2026-08-05, all of the accidental kind this guard exists
# to stop:
#   1. THE EXTENSION LIST OMITTED `.py`/`.sh`. Every line of `capture-host/` is Python and its deploy
#      scripts are shell, so the single largest body of source in this repo was uncovered.
#   2. THE PATH HAD TO END IN WHITESPACE OR EOL, so `-- "clock.js"` — a quoted path, which is how
#      anyone writes one containing a space, and this repo ships "Data Unifier.html" — slipped past.
#   3. THE docs//provenance/ EXEMPTION WAS COMMAND-WIDE. One generated path anywhere in the argument
#      list disabled the rule for the SOURCE files beside it. That is not a corner: a real conflict
#      list mixes the two, which is the whole reason this rule exists.
# So: pull out every token that LOOKS like a source path, drop the ones that are generated, and fire
# only if something is left. Wrong in the safe direction — an unrecognised extension is simply not
# matched, it never suppresses a match elsewhere.
#   4. THE PATHS WERE READ FROM THE WHOLE COMMAND, not from the checkout's own segment, so any
#      unrelated `.txt`/`.sh` mentioned in a `&&`-joined step supplied the "source path" for a
#      checkout that never touched one. This over-blocks (safe direction) but it fires on ordinary
#      compound commands — it blocked three consecutive attempts to run this rule's OWN test harness.
#      Paths now come from the checkout/restore segment only.
_ckseg="$(grep -oE "$GITX"'(checkout|restore)[^;&|]*' <<<"$cmd_nohd" || true)"
# A TRAVERSING PATH MUST NOT INHERIT THE PREFIX EXEMPTION. `provenance/../oxydex-dsp.js` matches
# `^provenance/` and was filtered OUT of the source list, so the rule stayed silent on a path that
# resolves to a root source file. tools/rebase-safe.mjs fixed this in the CLASSIFIER (#990); the hook
# kept the walkable prefix test. Anything containing `..` is kept as source regardless of its prefix —
# git never emits such a path from --diff-filter=U, so this only ever over-flags a hand-written one.
#   5. `docs/` IS NOT WHOLESALE GENERATED, and the hook and the classifier disagreed about it.
#      `build-docs.mjs` owns the SERVED copies under docs/ — a root page synced down, an asset
#      byte-copied, the six site artifacts it names — but docs/ ALSO holds 28 AUTHORED specs no builder
#      writes: docs/LEXICON.md, docs/EVENT-LEXICON.md, docs/EXPORT-SHAPES.md, all of docs/COMPLIANCE/.
#      #990 fixed exactly this in the CLASSIFIER, so `rebase-safe.mjs --classify docs/LEXICON.md` says
#      SOURCE — while this hook still waved through the hand-rolled checkout that reverts it. A guard
#      and the tool it points at must not disagree about the same path. `docs/**.md` is therefore kept
#      as source; every other docs/ path stays exempt, because those really are rebuildable.
#   6. AUTHORED `*.html` WAS INVISIBLE. The list carried `src.html` but not `html`, so `Science.html`,
#      `index.html` and every `* Reference.html` — all hand-written — could be reverted silently. This
#      is the mirror of the glob rebase-safe.mjs's own docstring refuses to use, for the same reason.
#      The bundles ARE rebuildable, so they stay exempt by name. That list is a deliberate exception to
#      "never enumerate the generated set in bash", and it is safe BECAUSE it is an allow-list: if a
#      bundle is added to the fleet and not added here, the guard merely over-denies and points at
#      `npm run rebase`, which is the correct answer for a bundle conflict anyway.
# ⚠ 6. A BARE DIRECTORY HAS NO EXTENSION, AND THE WIDER OPERATION WAS THE UNGUARDED ONE (2026-09-03).
#      The extraction below keys on a FILE EXTENSION, so `-- briefs/X-BRIEF.md` denied while
#      `-- briefs` — which restores every file in the directory, including every other session's
#      in-flight brief — was waved through. The narrow operation was blocked and the wide one allowed.
#      Measured after a session ran exactly that in the shared root and staged 78 briefs into the
#      root's index; no content was lost, but only because nobody had edits in flight at that minute.
#      So directory tokens after `--` are collected too, and treated as SOURCE unconditionally: a
#      directory is never wholesale-generated here (even `docs/` holds 28 authored specs, which is why
#      the awk below already prints `docs/*.md`), and over-denying points at `npm run rebase`, which is
#      the right answer for a real conflict anyway. `provenance` is the one arguable case and is NOT
#      exempted — restoring it wholesale discards `verifiedUnder` stamps that only a corpus run can
#      re-earn, which is a worse loss than a rebuild.
# ⚠ SCOPED TO THE `--` SEPARATOR, and that scoping is load-bearing. Without it the first version of
#   this extraction tokenised the WHOLE segment, so `git checkout -b claude/x origin/main` — creating a
#   branch, the most ordinary command in this repo — read `claude/x` and `origin/main` as directory
#   paths and was DENIED. The token must also START path-shaped: a QUOTED path containing a space
#   (`-- "Data Unifier.html"`) tokenises to `"Data`, which has no extension and would otherwise read as
#   a directory — the same quoted-path case the awk below already handles at its tail. Caught by the harness's MUST-ALLOW half, which is the half that stops a guard
#   becoming something people route around. The destructive form always names its paths after `--`.
_dirpaths=""
# shellcheck disable=SC2020  # SET2 is spelled out as two newlines so space AND tab map over without relying on padding.
case "$_ckseg" in
  *" -- "*) _dirpaths="$(sed -E 's/.*[[:space:]]--[[:space:]]+//' <<<"$_ckseg" \
      | tr ' \t' '\n\n' \
      | grep -E '^[A-Za-z0-9._/][^[:space:];&|"'"'"']*$' \
      | grep -vE '\.[A-Za-z0-9]+$' || true)" ;;
esac
_srcpaths="$( { grep -oE '[^[:space:];&|"'"'"']+\.(js|mjs|py|sh|md|json|css|toml|ya?ml|txt|cff|html)' <<<"$_ckseg" || true; printf '%s\n' "$_dirpaths"; } \
  | grep -v '^$' \
  | awk '
      /\.\./                                   { print; next }   # traversal never inherits an exemption
      /^(\.\/)?docs\/.*\.md$/                  { print; next }   # AUTHORED spec under docs/ (see 5)
      /^(\.\/)?(docs|provenance)\//            { next }          # served copy / ledger fragment
      /^(\.\/)?(ECGDex|OxyDex|PulseDex|GlucoDex|PpgDex|HRVDex|CPAPDex|Integrator|MotionDex|OverDex)\.html$/ { next }
      /^(\.\/)?Unifier\.html$/                 { next }          # tail of the quoted "Data Unifier.html"
                                               { print }
    ' || true)"

# UNKNOWABLE PATHS MUST FAIL CLOSED. The extraction above needs a path token to be VISIBLE — so the
# canonical form, the one CLAUDE.md §2c prints and the one that did the damage,
#     git checkout origin/main -- $(git diff --name-only --diff-filter=U)
# names no path at all and this rule stayed silent on its own worked example. Measured against main
# 2026-08-05: ALLOWED, along with the backtick and `| xargs` spellings. A command substitution means
# the path list is not knowable statically, and `tools/rebase-safe.mjs` already settles that exact
# ambiguity the only safe way — unknown classifies as SOURCE. This guard now agrees with the tool it
# points at, instead of being strictest about the spellings nobody uses.
_ckdyn=''
grep -qE "$GITX"'(checkout|restore)[^;&|]*(\$\(|`)' <<<"$cmd_nohd" && _ckdyn=1
grep -qE 'xargs([[:space:]]+-[^[:space:]]+)*[[:space:]]+(git[[:space:]]+)?(checkout|restore)([[:space:]]|$)' <<<"$cmd_nohd" && _ckdyn=1

# `--ours` / `--theirs` NAME NO REF, so the ref clause never fired for them — yet taking one side
# wholesale IS the destructive operation this rule exists to refuse, and for tests/dex-tests.js it is
# exactly the wrong answer (restore main's copy, then RE-RUN your insertion). The ref clause was
# written from the shape of the command that caused the incident rather than from the operation.
_ckside=''
grep -qE "$GITX"'(checkout|restore)[^;&|]*--(ours|theirs)([[:space:]]|$)' <<<"$cmd_nohd" && _ckside=1

if [ -n "$_ckdyn" ] || { [ -n "$_srcpaths" ] && grep -qE "$GITX"'(checkout|restore)([[:space:]]|$)' <<<"$cmd_nohd" && { [ -n "$_ckside" ] || { grep -qE "$GITX"'(checkout|restore)[[:space:]]+([^;&|]*[[:space:]=])?(origin/|HEAD|[0-9a-f]{7,40})' <<<"$cmd_nohd" || grep -qE "$GITX"'(checkout|restore)[[:space:]]+([^;&|]*[[:space:]])?(--source[= ][^[:space:]]+|[^-][^[:space:];&|]*[[:space:]]+--[[:space:]])' <<<"$cmd_nohd"; }; }; }; then
  deny "BLOCKED: 'git checkout <ref> -- <source path>' in a shared checkout.

This is the mid-rebase conflict shortcut, and it is the one that fails SILENTLY. It is correct for a
GENERATED artifact — a bundle, docs/, provenance/ — whose content is a function of source, so neither
side of the conflict is authoritative and the answer is to take either and REBUILD. It is DESTRUCTIVE
for a source file: the rebase finishes, the tree is clean, the push succeeds, and your commit message
still describes changes that are no longer in the commit. Measured 2026-08-05 — one such line dropped
a test group, a DSP fix and a provenance entry at once.

Use the tool that knows the difference (it asks the BUILDERS which paths they own, so it cannot
guess wrong, and it fails CLOSED if it cannot tell):

    node tools/rebase-safe.mjs

It auto-resolves generated conflicts, rebuilds every generated tree, and STOPS on a source conflict
instead of picking a side. For tests/dex-tests.js specifically: restore main's copy and RE-RUN your
insertion — never keep one side wholesale.

If the path really is one the BUILDERS or a REGENERATOR own — a bundle, docs/, provenance/, an
uploads/ golden — the sanctioned spelling of this checkout lives in that same tool. It refuses a
source path, and it names the recipe that re-earns each one:

    node tools/rebase-safe.mjs --resolve <path...> [--onto <ref>]

That subcommand exists because THIS rule cannot tell a generated path from a source one, and because
the hatch below is read from the HOOK's environment, which a Bash call cannot set. So re-spelling the
command above does not help: every form is denied, including the one this paragraph used to suggest
(measured 2026-10-29, row 2026-10-29-the-remedy-rebase-safe-prints-is-denied-by-the-hook-in-every-spelling).

If you are reverting your OWN edit to a source file, the NO-REF form is allowed — and VERIFY after:
    git checkout -- <file>
    git show HEAD:<file> | grep -c <an identifier your change adds>"
fi

# `git checkout .` / `git checkout -- .` / `git restore .` — discards working-tree changes
if grep -qE "$GITX"'(checkout[[:space:]]+([^;&|]*[[:space:]])?(-f\b|--force\b)|(checkout|restore)[[:space:]]+([^;&|]*[[:space:]])?(--[[:space:]]+)?(\.([[:space:]]|$)|:/))' <<<"$cmd_nohere"; then
  deny "BLOCKED: discarding ALL working-tree changes in a SHARED checkout — they may be another session's only copy.

Restore only the paths you own:
    git checkout -- path/you/changed.js"
fi

# `git stash` (mutating forms) — hides another session's work out from under it
if grep -qE "$GITX"'stash([[:space:]]|$)' <<<"$cmd_nohere" \
   && grep -oE "$GITX"'stash([[:space:]]+[^[:space:];&|]+)?' <<<"$cmd_nohere" \
      | grep -qvE 'stash[[:space:]]+(list|show)$'; then
  deny "BLOCKED: 'git stash' in a SHARED checkout would sweep another session's uncommitted work into your stash — invisible to them, and easy to lose.

If you need a clean tree, use your OWN worktree instead:
    node tools/wt-new.mjs <task>-<3 chars>   (claude/<task>-<3 chars> on /srv/data/wt, node_modules linked)
('git stash list' / 'git stash show' are allowed.)"
fi

# `git clean -f` — deletes untracked files (another session's new files)
if grep -qE "$GITX"'clean\b[^;&|]*-[a-zA-Z]*f' <<<"$cmd_nohere"; then
  deny "BLOCKED: 'git clean -f' DELETES untracked files — which in a shared checkout includes new files another session has not committed yet (briefs, changesets, fixtures).

Delete only what you created, by name."
fi


# `git rm -r --cached .` / `git rm -rf .` — blanket removal. Same damage class as blanket staging
# (it stages a deletion of everything, including files that are another session's only copy), and
# there was no rule for it at all.
if grep -qE "$GITX"'rm[[:space:]]+([^;&|]*[[:space:]])?(-[a-zA-Z]*r[a-zA-Z]*\b|--cached\b)[^;&|]*(\.([[:space:]]|$)|:/)' <<<"$cmd_nohere"; then
  deny "BLOCKED: blanket 'git rm' in a SHARED checkout.

This stages a deletion of every matching file — including files another session created and has not
committed. Remove by EXPLICIT PATH instead: git rm path/to/file.

Escape hatch when the tree is genuinely yours alone: CLAUDE_ALLOW_BLANKET_GIT=1"
fi

# Flags whose ONLY purpose is to override a safety check that exists to protect UNCOMMITTED or
# UNMERGED work — i.e. exactly the other session's work this guard exists for. The unforced form of
# each is allowed, because git's own refusal is the protection.
#   git worktree remove --force   overrides "contains modified or untracked files"
#   git branch -D                 overrides "not fully merged"
# A reviewer of THIS PR had their worktree removed out from under them mid-session. That is the
# failure being prevented, observed, in this repo, today.
if grep -qE "$GITX"'worktree[[:space:]]+remove[[:space:]]+([^;&|]*[[:space:]])?(-f\b|--force\b)' <<<"$cmd_nohere"; then
  deny "BLOCKED: 'git worktree remove --force' in a SHARED checkout.

--force exists to override git's refusal to remove a worktree holding modified or untracked files.
That refusal is the protection: those files may be another session's only copy.

Run it WITHOUT --force. If git refuses, that is the guard working — look at what is in there first.

Escape hatch when the tree is genuinely yours alone: CLAUDE_ALLOW_BLANKET_GIT=1"
fi

if grep -qE "$GITX"'branch[[:space:]]+([^;&|]*[[:space:]])?-D\b' <<<"$cmd_nohere"; then
  deny "BLOCKED: 'git branch -D' in a SHARED checkout.

-D overrides git's refusal to delete a branch that is not fully merged — which is how another
session's unmerged work disappears. Use -d; if git refuses, the branch still holds unmerged commits.

Escape hatch when the tree is genuinely yours alone: CLAUDE_ALLOW_BLANKET_GIT=1"
fi


# `git fetch --depth` / `git pull --depth` — grafts the ONE object store every worktree shares.
# Residue 2026-10-20-a-depth-limited-fetch-grafts-the-shared-object-store. A worktree has its own
# tree and index but NOT its own object store: a depth-limited fetch in any of them writes
# `.git/shallow` for all of them. `tools/commit-shape.mjs` refuses on a shallow clone by design
# (exit 2), so every session's `npm run check` then stops at step 3 and the other 36 steps never
# run, with the cause outside every failing diff. Measured 2026-10-20 04:41Z: one
# `git fetch origin <branch> --depth=1` in the primary checkout left exactly one sha in
# `.git/shallow`, and a peer repaired it with `git fetch --unshallow origin`. The shared store has
# no use for ANY depth option, so `--deepen` and the two `--shallow-*` forms are denied with it.
# `--unshallow` is the repair and is allowed. A `git clone --depth` writes a NEW store and is allowed.
if grep -qE "$GITX"'(fetch|pull)([[:space:]]+[^;&|]*)?[[:space:]]--(depth|deepen|shallow-since|shallow-exclude)([=[:space:]]|$)' <<<"$cmd_nohere"; then
  deny "BLOCKED: a depth-limited 'git fetch' / 'git pull' in a checkout that SHARES its object store.

Every worktree of this repo reads one .git object store. A depth option writes .git/shallow for ALL
of them, and tools/commit-shape.mjs then refuses every session's 'npm run check' (exit 2, shallow clone).

To read a peer's branch, fetch nothing extra:
    gh pr diff <N>
    git fetch origin <branch> && git show FETCH_HEAD:<path>     # a FULL fetch
If .git/shallow already exists, repair it:
    git fetch --unshallow origin

Escape hatch, only in a clone that is genuinely yours alone: CLAUDE_ALLOW_BLANKET_GIT=1"
fi

exit 0
