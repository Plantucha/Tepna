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
