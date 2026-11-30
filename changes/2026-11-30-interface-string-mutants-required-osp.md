---
bump: minor
type: changed
---

A string mutant that lands on bytes a consumer reads is now REQUIRED, and the gate names the rule that
placed it. Prose stays excused.

`capture-host/tools/mutate_diff.py` excluded every string-literal mutant from the kill requirement.
mutmut wraps each literal in `XX` sentinels, so one rule covered a log message, a dict key, a `strftime`
pattern and a filesystem glob alike. The gate's own header stated the reason — 29 of 33 survivors on one
function were log wording — and `briefs/STRING-MUTANT-REQUIREDNESS-2026-10-19-BRIEF.md` re-measured it
over six diffs and found the ratio inverted: 9 of 12 excluded mutants changed bytes a consumer reads, and
3 were prose. The owner ruled YES on 2026-11-29 (board #10139 item 4).

`capture-host/mutation_diff.py` gains `string_role`, which carries the brief's §5 placing table, plus
`interface_role_of_pair` and `interface_detail` that apply it to a mutant's own diff. A placed literal
returns the new verdict `INTERFACE_STRING`, which `is_string_only` reads as False — required, fail-closed,
for callers still on the bool API. `tools/mutate_diff.py` records each one under `interface_string` with
the §5 rule that placed it, counts it as `interfaceString`, and then requires the kill: it is not added to
`not_required_keys`, so `notRequired` keeps its meaning exactly and no artifact needs a schema bump.

Three things are worth a reader's argument, and the brief states each one rather than hiding it:

- **The gate holds no AST where it decides.** `string_only_verdict` receives `mutmut show` output and
  nothing else, so each rule reads the source LINE the diff carries. The line is complete, so §5's rows
  are decidable on it, but a rule that would need the enclosing statement cannot fire.
- **The default is PROSE.** The gate excuses every string mutant today, so a default of INTERFACE would demand
  kills nobody placed. PROSE here means "no rule of §5 placed this literal", and the reason string says so.
- **The lexical row ships, narrowed.** §5's last row reads the text rather than the tree, and the brief
  asks a reader to challenge it first. It ships because that row alone places the one genuine defect the brief
  found: `nights_index.py:827` case-flipped to `"cpap-ble/datalog/????????"` matches nothing
  on a case-sensitive filesystem, and the whole scan silently finds no folders. The rule narrows to a
  literal with no whitespace that carries a slash, a `*`, or a run of at least two `?`, and the prose rows
  run first, so a `help=` text with a slash stays PROSE.

The brief's §4 table supplies the inline selftest cases. 32 pytest cases pin each row of §5 by its REASON
as well as its role, including the rows that must NOT fire: a prose keyword, a logger argument, an
argparse positional, a dict value outside a dumped record, a sentence ending in one question mark, and
`for pat in (...)`, which is iteration and not a comparison.

The gate scored this diff under the new rule, and the rule placed 14 string mutants as interface-reaching
in it. 12 of those are one defect in the inline selftest's equivalence fixture: `classify` reads a row's
`class` only when that row is also a survivor, so a renamed key on any other row changed no bucket, and
twelve key literals sat in the table that no assertion could see. The fixture now builds its rows through
one `_eq_row` helper, which writes the keys once, where the excused-bucket comparison reads them for two rows. The absent-mutant plant reuses that first row instead of restating it, and the
equivalence-ledger key that quoted the old line now quotes the new one — the mutated argument and
`classify`'s normalisation of it do not move, so the proof there is the same proof.

Four more kills come from the new code: a literal that mutmut replaces WHOLE starts on its opening quote
and ends on its closing one, so the containment test admits both boundaries; a list element opens a
bracket and does not close one, so the subscript rule needs both halves; `d[ "a" ]` puts its
whitespace inside the brackets, so each side strips the end that faces the literal. The quote
strip drops its length guard, which no caller could reach, and `interface_detail` drops a `not removed`
clause that an empty pair already answered by iterating nothing.

**One id in this file was not an address.** The suite's `_SELFTEST_FAULTS` rows name a parametrize id
from the message the selftest must print, and one of those messages carries `§`. pytest ascii-escapes a
non-ASCII param id, so the id it REPORTS reads `[string_role:\xa75 misplaced]` and selecting that
reported id finds nothing: pytest exits **4** (usage error), measured 2026-11-30 against this file — 1 of
the 39 node ids mutmut recorded for `x_selftest` and `x_string_only_verdict`. mutmut raises
`BadTestExecutionCommandsException` on exit 4, so one unselectable id in a mutant's test list ends the
whole run before it applies the mutant. The ids are now sanitised to ASCII by `_fault_id`, the message
keeps its `§`, and a test holds the generator rather than today's rows.

**And the fix moved the numbers, which is how the five new survivors appeared.** With the ids selectable,
the gate corroborated the eight refutations it could not reach before: the same branch now reads
`refuted: 0`, `excused: 8`, over 978 generated and 764 killed. It also read **5 blocking survivors**, all
in `x_selftest`, all replacing a row's `class` argument with `None` over a green suite. That is the SAME
defect this changeset already records for the KEYS, one field over — `classify` compares `class` only
inside its `if _hits:` arm, so on a row that is not a survivor the literal was read by nothing.

Every bucket carries the ENTRY, so the class is observable in the output without widening the survivor
list. `want` now holds `(key, class)` pairs instead of bare keys, written out rather than derived from
the row table: a mutant edits the table, so a derived expectation would move with it and pass both ways.
Five hand plants each red exactly that comparison and name their own row — `real_gap` `('c', None)`,
`refuted` `('d', None)`, `orphaned` `('e', None)` and `('h', None)`, `not_decided` `('g', None)` — and an
inert control on the neighbouring line stays green, so the red is the behavioural separation and not a
source digest. `("f", None)` is the survivor dict, which carries no class by construction; the comment
says so, because an absent field and a class named `None` must stay distinguishable (§∅).

**The first fix for those five brought eight of its own, and they are instructive.** The paired
comparison gave `unclassified` the pair `("f", None)` — that bucket holds the SURVIVOR dict, which
carries no class — and `sorted` cannot compare None with a string, so the table needed an ordering
helper. No bucket in this fixture holds two rows whose order that helper decides, so nothing could
observe it: eight mutants of `_pair_order` and of the `key=` arguments that called it survived a green
suite. A defensive helper that no row exercises is a blind spot the size of itself.

So there is no helper. `unclassified` has its own keys-only check, every pair in `want` carries a real
class, and plain `sorted` is total over those pairs. A future row that broke that raises a TypeError in
the selftest, which is a loud immediate signal rather than a silent blind spot. The rows read
`x["class"]` and never `.get`: if the field stops travelling into the bucket this must KeyError, not
read as a row whose class is absent (§∅). The `unclassified` expectation is one literal that both the
test and its message read — written twice, a mutant moves the test's copy and the message prints the
other one, so the failure reads `['f'] != ['f']` and tells a reader nothing.

Eleven hand plants, eleven reds: the five class rows, the `"key"` and `"class"` literals (KeyError,
which is still a detection), both inverted comparisons, and both `unclassified` literals. The inert
control on the neighbouring line stays green each time.

**The round after that left one survivor, and it was a message nothing read.** 1005 generated, 805
killed, `refuted: 0`, `excused: 8`, **1 blocking**: `fail(...)` → `fail(None)` on the `unclassified`
check's own sentence. The fault table held ONE row over the all-buckets-empty `classify` stub, and
that row asserts the `excused` sentence — so the second sentence the same stub prints had no reader.

The table now holds TWO rows over that stub, one per sentence, and the stub moves out to
`_classify_every_bucket_empty` rather than appearing twice. A plant of `fail(None)` reds exactly the new
row and leaves the other three classify rows green; an inert control on the neighbouring line passes
all four. This is the rule the table already states for `refusal_reason` — a check whose message
nobody asserts keeps its exit code and loses its words.
