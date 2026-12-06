---
bump: patch
type: added
brief: none
---

`tools/handoff-lint.mjs` names every field a handoff holds in no form.

CLAUDE.md §6 states what a handoff must hold. `handoffs/README.md` states the
machine form of that list as nine `**field:** value` lines, and it puts the open
questions under their own heading. `tools/unit-launch.sh` refuses a file
with an absent field at the launch, so a file nobody launches was read by
nothing.

The tool reads the fields through `parseHandoff` and `FIELDS` in
`tools/unit-start.mjs`, which is the reader the launcher's own path uses. It adds
no second parser for the same shape. A tool that re-spelled the field form would
pass files the launcher refuses.

Two rules, and one of them decides. `absent-field` reports a field the file
holds in neither the machine form nor in prose, and an armed run exits 1 on one.
`loose-field` reports a field in prose, as `- Unit: X-1`. The tool counts and
prints it, and it never decides the verdict, because the backlog carries
hundreds of them.

`--all` reads every file of `handoffs/`, and it excludes `README.md` by name
with the count beside the report. `--advisory` keeps the report at exit 0, for a
sweep over a backlog that nobody must clear. The sweep of 2026-12-06 read 235
files and reported 893 absent fields and 1273 prose fields. `done-when` leads
the absent tally at 206, and `worktree` trails it at 4.

The owner approved the tool, and no required context runs it. That decision
comes after the sweep.
