<!-- SPDX-License-Identifier: Apache-2.0 -->
# HL-1 — a handoff holds every field, checked

**state:** RUNNING
**unit:** Write a lint that names every CLAUDE.md §6 field a handoff holds in no form, and sweep the backlog with it.
**bird:** magpie
**branch:** claude/hl1-mgp
**worktree:** /srv/data/wt/wt-hl1-mgp
**doc-search:** a tool that checks every required field of a handoff note is present
**stopping-point:** tools/handoff-lint.mjs holds the tool and its 40 selftests; `npm run check` runs over the committed head.
**next-step:** Read the `EXIT=` line of the gate log, then open the PR after #7270 merges.
**done-when:** `node tools/handoff-lint.mjs --selftest` passes, `--all --advisory` reports the sweep, the two adoption gates name the tool, and `npm run check` runs all 78 steps.

## What the tool does

Two rules, and one of them decides. `absent-field` reports a field the file holds in neither the
machine form nor in prose, and an armed run exits 1 on one. `loose-field` reports a field in prose,
as `- Unit: X-1`. The tool counts and prints it, and it never decides the verdict.

The field reader is `parseHandoff` in `tools/unit-start.mjs`, the reader the launcher's own path
uses. The tool adds no second parser, so a file it passes is a file the launcher accepts.

The sweep of 2026-12-06 read 235 files: 893 absent fields and 1273 prose fields. `done-when` leads
the absent tally at 206, and `worktree` trails it at 4.

## Open questions

- The owner approved the tool and not an armed context. Wiring it as a required gate waits on a
  separate decision, and the sweep above is the measurement that decision needs.
