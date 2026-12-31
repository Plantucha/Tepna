#!/usr/bin/env bash
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# board-hook.test.sh — the inbox push and the finish check, against a fake agent-board.
set -uo pipefail

# THE HOOK MUST NOT INHERIT THE RUNNING SESSION'S HATCH. `CLAUDE_ALLOW_NO_BOARD_POST=1` is documented in
# command position, and that is also the position which EXPORTS it to every child — `npm run
# check` is a child, so every DENY leg below would score ALLOW and the gate would report a
# disarmed instrument as broken legs. Measured 2026-10-21: 9 of the 11 hatch-reading
# self-tests moved from PASS to RED with their own hatch exported. Gated by
# the suite group `every hatch-reading hook has a self-test its own hatch cannot disarm`, whose
# population is `.claude/hooks/` itself. A leg that WANTS the hatch sets it inline, per leg,
# which an `unset` at the top of the file does not touch.
unset CLAUDE_ALLOW_NO_BOARD_POST
unset CLAUDE_ALLOW_UNACKED
HOOK="$(cd "$(dirname "$0")" && pwd)/board-hook.sh"
# ⚠ THE WRITER-FATE PAYLOAD IS SIZED FROM THE KERNEL, NOT FROM A ROUND NUMBER. `--probe-bytes`
# returns four times this box's `fs.pipe-max-size` with a 4 MiB floor, and nothing past that
# ceiling can be absorbed into a pipe. guard-trailer.test.sh carries the measurement behind the
# formula. A size that cannot be derived refuses (exit 2): a leg that would examine nothing.
_PROBE_TOOL="$(cd "$(dirname "$0")/../.." && pwd)/tools/hook-contract.mjs"
_PROBE_BYTES="$(node "$_PROBE_TOOL" --probe-bytes 2>/dev/null)"
case "$_PROBE_BYTES" in ''|*[!0-9]*) printf '  REFUSE  the writer-fate payload size could not be derived (%s --probe-bytes)\n' "$_PROBE_TOOL" >&2; exit 2 ;; esac
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
pass=0; fail=0
check() { # name want got
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); echo "  ok    $1"
  else fail=$((fail + 1)); echo "  FAIL  $1"; echo "        want: $2"; echo "        got:  $3"; fi
}

# The fake board records its arguments and prints a hook reply for `hook`.
cat > "$T/board" <<'FAKE'
#!/usr/bin/env bash
cat >/dev/null
echo "$*" >> "$AGENT_BOARD_DIR/calls"
case " $* " in *" hook "*) echo '{"hookSpecificOutput":{"additionalContext":"board item"}}' ;; esac
FAKE
chmod +x "$T/board"
export AGENT_BOARD_BIN="$T/board" AGENT_BOARD_DIR="$T/dir" HERDR_ENV=0
# The ack check loads the board MODULE. Every leg above the ack block reads no module, so no
# leg can owe an ack by accident; the ack legs point AGENT_BOARD_PY at a fake module.
export AGENT_BOARD_PY="$T/no-module.py"
mkdir -p "$T/dir"

bash_use() { printf '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"%s"}}]}}\n' "$1"; }
# A command that spans lines cannot go through printf: jq quotes it.
bash_use_raw() { jq -c --arg c "$1" -n '{type:"assistant",message:{content:[{type:"tool_use",name:"Bash",input:{command:$c}}]}}'; }
stop() { printf '{"hook_event_name":"Stop","stop_hook_active":%s,"transcript_path":"%s"}' "$1" "$2"; }

echo "### NO FLEET NAME, NO WIRING"
got="$(printf '{"hook_event_name":"UserPromptSubmit"}' | AGENT_BOARD_NAME='' bash "$HOOK" inbox; echo "rc=$?")"
check "no name: silent, exit 0" "rc=0" "$got"
got="$(printf '{}' | AGENT_BOARD_NAME=muse bash "$HOOK" inbox; echo "rc=$?")"
check "a name outside the fleet: silent" "rc=0" "$got"
# A fleet name (crane, added 2026-11-26) IS wired — the inbox reply passes through.
got="$(printf '{"hook_event_name":"UserPromptSubmit"}' | AGENT_BOARD_NAME=crane bash "$HOOK" inbox)"
check "a fleet name (crane) is wired" '{"hookSpecificOutput":{"additionalContext":"board item"}}' "$got"
: > "$T/dir/calls"  # crane's own subscribe/hook calls above must not count toward the magpie stub below

echo "### INBOX"
export AGENT_BOARD_NAME=Magpie
got="$(printf '{"hook_event_name":"UserPromptSubmit"}' | bash "$HOOK" inbox)"
check "UserPromptSubmit passes the board reply through" '{"hookSpecificOutput":{"additionalContext":"board item"}}' "$got"
check "the first run subscribes the bird to thread 1" "1" "$(grep -c -- '--as magpie subscribe 1$' "$T/dir/calls")"
check "…and to tag:fleet" "1" "$(grep -c -- '--as magpie subscribe tag:fleet$' "$T/dir/calls")"
check "every turn: interval 0" "1" "$(grep -c -- '--as magpie hook --interval 0$' "$T/dir/calls")"
printf '{"hook_event_name":"PostToolUse"}' | bash "$HOOK" inbox >/dev/null
check "tool use: interval 300" "1" "$(grep -c -- 'hook --interval 300$' "$T/dir/calls")"
check "the second run does not subscribe again" "1" "$(grep -c -- 'subscribe 1$' "$T/dir/calls")"

echo "### FINISH"
tr="$T/t.jsonl"
{ bash_use "$HOME/.local/bin/agent-board --as magpie post 1 - --kind note < a.md"; bash_use "gh pr create --base main"; } > "$tr"
got="$(stop false "$tr" | bash "$HOOK" finish | jq -r .decision)"
check "a PR opened after the last post: block" "block" "$got"
got="$(stop false "$tr" | bash "$HOOK" finish | jq -r .reason | grep -c 'gh pr create')"
check "…and the reason names the command" "1" "$got"
got="$(stop true "$tr" | bash "$HOOK" finish)"
check "stop_hook_active: let the second stop through" "" "$got"
got="$(stop false "$tr" | CLAUDE_ALLOW_NO_BOARD_POST=1 bash "$HOOK" finish)"
check "the hatch lets it through" "" "$got"
bash_use "agent-board --as magpie post 1 - --kind note < b.md" >> "$tr"
got="$(stop false "$tr" | bash "$HOOK" finish)"
check "a post after the PR: no block" "" "$got"
bash_use "node tools/wt-done.mjs ../wt-x" >> "$tr"
got="$(stop false "$tr" | bash "$HOOK" finish | jq -r .decision)"
check "wt-done after the last post: block" "block" "$got"
bash_use "gh pr create --base main && node tools/board-note.mjs --as magpie n.md" > "$T/c.jsonl"
got="$(stop false "$T/c.jsonl" | bash "$HOOK" finish)"
check "a board-note chained onto the finish in one call: no block" "" "$got"
{ bash_use "node tools/board-note.mjs --as magpie n.md"; bash_use "gh pr ready 1"; } > "$T/c2.jsonl"
got="$(stop false "$T/c2.jsonl" | bash "$HOOK" finish | jq -r .decision)"
check "a board-note BEFORE a later finish still owes the post" "block" "$got"
for c in 'grep -n "gh pr create" CLAUDE.md' "git log --grep='gh pr ready'" 'echo run tools/wt-done.mjs later' "sed -n '/gh pr create/p' f"; do
  bash_use_raw "$c" > "$T/q.jsonl"
  check "a command that only NAMES a finish owes nothing: $c" "" "$(stop false "$T/q.jsonl" | bash "$HOOK" finish)"
done
# shellcheck disable=SC2016  # the $( ) is the literal text of a command, not an expansion here
for c in 'cd /x && gh pr create --draft' 'URL=$(gh pr create --draft)' 'GH_TOKEN=x timeout 60 gh pr ready 3' 'if gh pr create; then :; fi' 'git push; gh pr create' $'git push\ngh pr create' 'node /abs/tools/wt-done.mjs ../wt-x' 'tools/wt-done.mjs ../wt-x'; do
  bash_use_raw "$c" > "$T/q.jsonl"
  check "CONTROL: a finish that runs still owes the post: $c" "block" "$(stop false "$T/q.jsonl" | bash "$HOOK" finish | jq -r .decision)"
done
{ bash_use "gh pr ready 1"; bash_use "node tools/pr-open.mjs --as magpie --title T b.md"; } > "$T/o.jsonl"
check "pr-open posts, so it pays an earlier finish" "" "$(stop false "$T/o.jsonl" | bash "$HOOK" finish)"
{ bash_use "gh pr ready 1"; bash_use "node tools/pr-open.mjs --dry-run --as magpie --title T b.md"; } > "$T/o.jsonl"
check "CONTROL: pr-open --dry-run posts nothing, so the post is still owed" "block" "$(stop false "$T/o.jsonl" | bash "$HOOK" finish | jq -r .decision)"
bash_use "git push origin x" > "$T/p.jsonl"
got="$(stop false "$T/p.jsonl" | bash "$HOOK" finish)"
check "a plain push is not a finish" "" "$got"
got="$(stop false "$T/missing.jsonl" | bash "$HOOK" finish; echo "rc=$?")"
check "an unreadable transcript fails open" "rc=0" "$got"
got="$(stop false "$tr" | AGENT_BOARD_BIN="$T/none" bash "$HOOK" finish; echo "rc=$?")"
check "no agent-board installed fails open" "rc=0" "$got"

echo "### ACK OWED"
# A fake board module. It returns its open acks only when the caller asks for 3650 days or more,
# so a hook that kept the board's 7-day default would read an empty list and the block leg reds.
cat > "$T/fakeboard.py" <<'FAKEPY'
import contextlib, json, os
class Board:
    def __init__(self, read_only=False):
        assert read_only
    def open_acks(self, max_age_days=7):
        return json.load(open(os.environ["FAKE_ACKS"])) if max_age_days >= 3650 else []
    @contextlib.contextmanager
    def reading(self):
        yield None
    def _identity(self, conn, agent, jobdir="", groups=None):
        return {agent}, set(os.environ.get("FAKE_GROUPS", "").split())
FAKEPY
printf '[{"id":77,"thread_id":8,"author":"heron","body":"@magpie take the slot","ack":{"missing":["magpie"]}}]' > "$T/a-me.json"
printf '[{"id":78,"thread_id":8,"author":"heron","body":"@all read this","ack":{"missing":["all"]}}]' > "$T/a-all.json"
printf '[{"id":79,"thread_id":8,"author":"heron","body":"@wren only","ack":{"missing":["wren"]}}]' > "$T/a-other.json"
printf '[{"id":80,"thread_id":8,"author":"magpie","body":"@all mine","ack":{"missing":["all"]}}]' > "$T/a-own.json"
: > "$T/empty.jsonl"
ackrun() { stop "$1" "$T/empty.jsonl" | AGENT_BOARD_PY="$T/fakeboard.py" FAKE_ACKS="$2" FAKE_GROUPS="${3:-}" ${4:+env "$4"} bash "$HOOK" finish; }
check "an ack addressed to this bird: block" "block" "$(ackrun false "$T/a-me.json" | jq -r .decision)"
check "…the reason names the entry" "1" "$(ackrun false "$T/a-me.json" | jq -r .reason | grep -c '#77 by heron in thread 8')"
check "…and the ack command" "1" "$(ackrun false "$T/a-me.json" | jq -r .reason | grep -c 'agent-board --as magpie ack <id>')"
check "an ack addressed to a group this bird is in: block" "block" "$(ackrun false "$T/a-all.json" all | jq -r .decision)"
check "the same group, bird not a member: no block" "" "$(ackrun false "$T/a-all.json")"
check "an ack owed by another bird: no block" "" "$(ackrun false "$T/a-other.json" all)"
check "a decision this bird wrote: no block" "" "$(ackrun false "$T/a-own.json" all)"
check "stop_hook_active: let the second stop through" "" "$(ackrun true "$T/a-me.json")"
check "the hatch lets it through" "" "$(ackrun false "$T/a-me.json" "" CLAUDE_ALLOW_UNACKED=1)"
check "a module that will not load fails open" "rc=0" "$(stop false "$T/empty.jsonl" | AGENT_BOARD_PY="$T/board" bash "$HOOK" finish; echo "rc=$?")"
{ bash_use "gh pr create --base main"; } > "$T/both.jsonl"
got="$(stop false "$T/both.jsonl" | AGENT_BOARD_PY="$T/fakeboard.py" FAKE_ACKS="$T/a-me.json" bash "$HOOK" finish | jq -r .reason)"
check "a post and an ack both owed: one block names both" "2" "$(printf '%s' "$got" | grep -cE '^(Board post owed|Ack owed)')"
echo "### ONE GARBLED ENTRY MUST NOT DISARM THE GATE"
# Three shapes, measured against the pre-fix hook. It RAISED on an entry with no `ack` key and
# on an entry that is not an object, and it dropped the valid ack beside them. A `missing` field
# that is a string never raised: `set("magpie")` is a set of characters, so that entry matched
# nothing and said nothing. It reads as unreadable now, and the count is reported.
printf '[{"id":81,"thread_id":8,"author":"heron","body":"@magpie no ack key"}]' > "$T/a-garbled.json"
printf '[{"id":81,"thread_id":8,"author":"heron","body":"@magpie no ack key"},{"id":77,"thread_id":8,"author":"heron","body":"@magpie take the slot","ack":{"missing":["magpie"]}}]' > "$T/a-mixed.json"
printf '[{"id":82,"thread_id":8,"author":"heron","body":"@magpie string","ack":{"missing":"magpie"}},{"id":77,"thread_id":8,"author":"heron","body":"@magpie take the slot","ack":{"missing":["magpie"]}}]' > "$T/a-str.json"
printf '["oops",{"id":77,"thread_id":8,"author":"heron","body":"@magpie take the slot","ack":{"missing":["magpie"]}}]' > "$T/a-notdict.json"
check "a garbled entry beside a valid owed ack: still blocks" "block" "$(ackrun false "$T/a-mixed.json" | jq -r .decision)"
check "…and the reason names the valid entry" "1" "$(ackrun false "$T/a-mixed.json" | jq -r .reason | grep -c '#77 by heron in thread 8')"
check "…and it reports the entry it could not read" "1" "$(ackrun false "$T/a-mixed.json" | jq -r .reason | grep -c '1 further open entry/entries carry no readable ack field or date')"
check "a missing field that is a string: the valid ack beside it still blocks" "block" "$(ackrun false "$T/a-str.json" | jq -r .decision)"
check "an entry that is not an object at all: still blocks" "block" "$(ackrun false "$T/a-notdict.json" | jq -r .decision)"
check "a garbled entry alone owes nothing: no block" "" "$(ackrun false "$T/a-garbled.json")"
check "…and it exits 0" "rc=0" "$(ackrun false "$T/a-garbled.json"; echo "rc=$?")"

echo "### THE FLEET LIST, AND THE START DATE OF THE ADDED BIRDS"
# The hook carries a copy of the list, because it starts on every turn. The one list is BIRDS.
FLEET_TOOL="$(cd "$(dirname "$0")/../.." && pwd)/tools/fleet-names.mjs"
want="$(FLEET_TOOL="$FLEET_TOOL" node -e 'import(process.env.FLEET_TOOL).then((m) => console.log([...m.BIRDS].sort().join(" ")))')"
got="$(sed -nE 's/^FLEET_(FIRST|ADDED)="([a-z ]*)"$/\2/p' "$HOOK" | tr ' ' '\n' | sort | tr '\n' ' ' | sed 's/ $//')"
check "the one list was read" "yes" "$(case " $want " in *" kestrel "*) echo yes ;; *) echo "no: $want" ;; esac)"
check "the hook's list equals BIRDS of tools/fleet-names.mjs" "$want" "$got"
check "the first eight keep the rule for every age" 'FLEET_FIRST="kestrel heron osprey magpie finch wren crane plover"' "$(grep '^FLEET_FIRST=' "$HOOK")"
since="$(sed -nE 's/^ACK_SINCE="(.*)"$/\1/p' "$HOOK")"
check "the start date has the board's own stamp form" "1" "$(printf '%s\n' "$since" | grep -cE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$')"
dated() { # id name created_at-json
  printf '{"id":%s,"thread_id":7,"author":"heron","body":"@%s do this","created_at":%s,"ack":{"missing":["%s"]}}' "$1" "$2" "$3" "$2"
}
ackas() { AGENT_BOARD_NAME="$1" ackrun false "$2"; }
printf '[%s]' "$(dated 90 tern "\"$since\"")" > "$T/s-at.json"
printf '[%s]' "$(dated 91 tern '"2026-12-30T23:59:59Z"')" > "$T/s-before.json"
printf '[%s,%s]' "$(dated 91 tern '"2026-12-30T23:59:59Z"')" "$(dated 92 tern '"2027-02-01T08:00:00Z"')" > "$T/s-both.json"
printf '[%s,%s]' "$(dated 93 tern null)" "$(dated 92 tern '"2027-02-01T08:00:00Z"')" > "$T/s-nodate.json"
printf '[%s]' "$(dated 94 magpie '"2026-10-20T08:00:00Z"')" > "$T/s-first.json"
check "an added bird owes the ack of a decision at the start date: block" "block" "$(ackas tern "$T/s-at.json" | jq -r .decision)"
check "…a decision before the start date: no block" "" "$(ackas tern "$T/s-before.json")"
check "…one of each: only the new one is named" "#92" "$(ackas tern "$T/s-both.json" | jq -r .reason | grep -oE '#[0-9]+ by' | cut -d' ' -f1)"
check "…an entry with no date is not asked for, and it is counted" "#92 1" "$(ackas tern "$T/s-nodate.json" | jq -r .reason | sed -nE 's/^- (#[0-9]+) by .*/\1/p; s/^- ([0-9]+) further open.*/\1/p' | tr '\n' ' ' | sed 's/ $//')"
check "one of the first eight owes an old decision: block" "block" "$(ackas magpie "$T/s-first.json" | jq -r .decision)"
echo "### THE FIRST PUSH OF AN ADDED BIRD"
# The board marks a new entry as read when it pushes it, so a push that nobody sees loses the entry.
# This stand-in does the same: it gives its items one time. With SUB_FAILS each `subscribe` fails.
cat > "$T/board-once" <<'FAKE'
#!/usr/bin/env bash
cat >/dev/null
echo "$*" >> "$AGENT_BOARD_DIR/calls"
case " $* " in
  *" subscribe "*) [ -z "${SUB_FAILS:-}" ] ;;
  *" hook "*)
    [ -s "$PUSH" ] || exit 0
    jq -n --rawfile t "$PUSH" '{hookSpecificOutput: {hookEventName: "UserPromptSubmit", additionalContext: $t}}'
    : > "$PUSH" ;;
esac
FAKE
chmod +x "$T/board-once"
export PUSH="$T/push"
once() { printf '{"hook_event_name":"UserPromptSubmit"}' | AGENT_BOARD_BIN="$T/board-once" AGENT_BOARD_NAME="$1" bash "$HOOK" inbox | jq -r '.hookSpecificOutput.additionalContext // empty'; }
# shellcheck disable=SC2016  # the backticks are the literal text of a push, not a command
items() { printf '%s\n' '[agent-board] 4 new item(s) for you.' '- @you REMINDER: decision #11 by heron (#7 Work) still needs your ack. OLD' '- Your decision #12 (#7 Work) still lacks an ack from @crane.' '- @you #13 question by heron in #7 Work: does a REMINDER count?' '- #14 note by heron in #7 Work' 'Full text: `agent-board read`.'; }
: > "$T/dir/calls"; items > "$PUSH"
got="$(once rook)"
F="$T/dir/hook/first-entries-rook.txt"
check "the first push gives the count of the new entries and the file" "1" "$(printf '%s' "$got" | grep -c "2 new item(s) for rook are in $F")"
check "…it shows no old reminder" "0" "$(printf '%s' "$got" | grep -c 'REMINDER')"
check "…the file holds the new entries, and no reminder" "#13 #14" "$(grep -oE '^- (@you )?#[0-9]+' "$F" | grep -oE '#[0-9]+' | tr '\n' ' ' | sed 's/ $//')"
check "…and only its owner can read the file" "600" "$(stat -c %a "$F")"
check "…the call asks for the whole text" "1" "$(grep -c -- '--as rook hook --interval 0 --max-chars 100000000$' "$T/dir/calls")"
items > "$PUSH"
check "the second push goes through as the board gives it" "1" "$(once rook | grep -c 'decision #11')"
printf '%s\n' '[agent-board] 1 new item(s).' '- @you REMINDER: decision #11 by heron still needs your ack.' > "$PUSH"
check "old reminders alone: the first push says nothing" "" "$(once lark)"
items > "$PUSH"
check "one of the first eight: the first push goes through as it is" "1" "$(once magpie | grep -c 'decision #11')"
items > "$PUSH"; SUB_FAILS=1 once ibis >/dev/null
printf '%s\n' '- @you #15 question by heron in #7 Work: later' > "$PUSH"
check "a subscribe that fails does not repeat the first push" "1" "$(SUB_FAILS=1 once ibis | grep -c '#15 question')"
check "…and the bird has no subscribe marker" "no" "$([ -f "$T/dir/hook/subscribed-ibis" ] && echo yes || echo no)"
items > "$PUSH"
stop false "$T/empty.jsonl" | AGENT_BOARD_BIN="$T/board-once" AGENT_BOARD_NAME=swift bash "$HOOK" finish >/dev/null
check "the finish check does not take the first push" "1" "$(once swift | grep -c '2 new item(s) for swift')"
# THE REAL BOARD, where this machine has it: a made-up board in a private HOME.
REAL="$HOME/.local/bin/agent-board"
if [ -x "$REAL" ]; then
  mkdir -p "$T/real"
  real() { env -u AGENT_BOARD_NAME -u AGENT_BOARD_DIR -u HERDR_PANE_ID HOME="$T/real" AGENT_BOARD_DB="$T/real/.agent-board/board.db" "$@"; }
  real "$REAL" init >/dev/null; real "$REAL" --as heron new Work --body start >/dev/null
  real "$REAL" --as heron post 1 "an old decision" --kind decision --to petrel >/dev/null
  real python3 -c 'import os, sqlite3; c = sqlite3.connect(os.environ["AGENT_BOARD_DB"]); c.execute("update entries set remind_round=3, created_at=? where kind=?", ("2026-10-01T00:00:00Z", "decision")); c.commit()'
  real "$REAL" --as heron post 1 "a new question" --kind question --to petrel >/dev/null
  push() { printf '{"hook_event_name":"UserPromptSubmit"}' | real env AGENT_BOARD_BIN="$REAL" AGENT_BOARD_NAME=petrel bash "$HOOK" inbox | jq -r '.hookSpecificOutput.additionalContext // empty'; }
  check "real board: the first push points at the one new entry" "1" "$(push | grep -c '1 new item(s) for petrel')"
  check "…and the file holds the question, not the old decision" "a new question" "$(cat "$T/real/.agent-board/hook/first-entries-petrel.txt" | grep -oE 'a new question|an old decision')"
  check "…the next push repeats nothing" "" "$(push)"
  real "$REAL" --as heron post 1 "a later question" --kind question --to petrel >/dev/null
  check "…and a later question comes through" "1" "$(push | grep -c 'a later question')"
else
  echo "  skip  the four real-board legs: no agent-board on this machine"
fi

check "the post hatch leaves the ack check armed" "block" "$(ackrun false "$T/a-me.json" "" CLAUDE_ALLOW_NO_BOARD_POST=1 | jq -r .decision)"

echo "### A HEREDOC BODY IS DATA, NOT A COMMAND"
# The detector reads the command TEXT, so a note that QUOTES a finishing path used to count as
# running it: the hook asked for a note twice on 2026-10-20, after board #654 and #679 were
# already posted. Both directions are staged, because a quoted post would silence an owed note.
hd="$T/hd.jsonl"
bash_use "$HOME/.local/bin/agent-board --as magpie post 1 - --kind note < a.md" > "$hd"
bash_use_raw "$(printf 'cat > note.md <<%sEOF%s\nI retired the tree with node tools/wt-done.mjs ../wt-x\nEOF' "'" "'")" >> "$hd"
got="$(stop false "$hd" | bash "$HOOK" finish)"
check "a retirement path quoted in a heredoc is not a retirement" "" "$got"
bash_use "node tools/wt-done.mjs ../wt-x" >> "$hd"
got="$(stop false "$hd" | bash "$HOOK" finish | jq -r .decision)"
check "…and the real command on its own line still blocks" "block" "$got"
hp="$T/hp.jsonl"
# The quoted post comes AFTER the real finish on purpose: order alone would block either way,
# so only this arrangement can tell a stripped body from an unstripped one.
bash_use "gh pr ready 3783" > "$hp"
bash_use_raw "$(printf 'cat > note.md <<%sEOF%s\nposted with agent-board --as magpie post 1 - --kind note\nEOF' "'" "'")" >> "$hp"
got="$(stop false "$hp" | bash "$HOOK" finish | jq -r .decision)"
check "a post line quoted in a heredoc is not a post" "block" "$got"

echo "### THE WRITER'S FATE AT EVERY EXIT ABOVE THE WORK"
# ⚠ EVERY LEG ABOVE READS THE HOOK'S VERDICT, SO NONE OF THEM CAN SEE THIS. The harness writes
# the hook JSON down a pipe; an exit taken before `cat` strands that writer on a closed pipe and
# costs it SIGPIPE, while the verdict it printed still looks right. This leg reads the WRITER's
# own code through `PIPESTATUS[0]` instead. The pipe stays ON PURPOSE (a redirect has no writer
# to lose), the payload is sized past `fs.pipe-max-size`, and it repeats because the defect is a
# race. Three exits are staged, because board-hook's earliest is not a hatch: an absent board
# binary, then the hatch, then `stop_hook_active`. Same contract trim-output.test.sh pins (#3493).
head -c "$_PROBE_BYTES" /dev/zero | tr '\0' x > "$T/pad"
writer_fate() { # json-file [env=value …] → the worst writer exit over five trials
  local f="$1"; shift
  local _worst=0 _rc _i
  for _i in 1 2 3 4 5; do
    cat "$f" | env "$@" bash "$HOOK" finish >/dev/null 2>&1
    _rc="${PIPESTATUS[0]}"; [ "$_rc" != 0 ] && _worst="$_rc"
  done
  printf '%s' "$_worst"
}
jq -nc --rawfile p "$T/pad" --arg tr "$tr" '{hook_event_name:"Stop",stop_hook_active:false,transcript_path:$tr,pad:$p}' > "$T/stop-big.json"
jq -nc --rawfile p "$T/pad" --arg tr "$tr" '{hook_event_name:"Stop",stop_hook_active:true,transcript_path:$tr,pad:$p}' > "$T/stop-big-active.json"
check "the writer survives an absent board binary" "0" "$(writer_fate "$T/stop-big.json" AGENT_BOARD_BIN="$T/none")"
check "…the hatch" "0" "$(writer_fate "$T/stop-big.json" CLAUDE_ALLOW_NO_BOARD_POST=1)"
check "…and stop_hook_active" "0" "$(writer_fate "$T/stop-big-active.json" BOARD_HOOK_UNUSED=1)"

echo "board-hook: $pass passing, $fail failing"
[ "$fail" -eq 0 ]
