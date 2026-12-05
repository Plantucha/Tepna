<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-04 · **Created:** 2026-12-04

# A DONE brief names the test that proves it, and a gate reds when that test is gone

A DONE brief says "this holds". Nothing re-reads that statement after the merge. If a later PR
deletes or renames the test that proved the brief, the brief still reads DONE. The next session
then trusts a guarantee that no gate checks.

This brief adds one opt-in link form to brief text. The existing resolver in `tests/dex-tests.js`
§8d¹ resolves it, so the repository keeps one resolver. A ratchet then requires the link on new DONE
stamps only.

## Prior work

Rule 0: `brief header links to code and tests; gate flags a DONE brief whose test is gone` →
`docs/CLAUDE-MD-RATIONALE.md` (brief lifecycle), `DOCS-LEDGER-GATE-2026-07-03-BRIEF.md`,
`BRIEF-HEADER-CLAIM-RATCHET-2026-10-17-BRIEF.md`, `tools/brief-header-claims.mjs`.

1. `tests/dex-tests.js` §8d¹ resolves `CLAIM <name> = <value> FROM <path>#<ptr>` anywhere in
   `briefs/`. It reads numbers, not prose, by design. A claim that nobody marks is not gated, so
   the gate under-covers and never reds falsely.
2. `tools/brief-header-claims.mjs` is the requirement half for numbers in a Status header. It never
   resolves a pointer. It is a ratchet, not a mandate, because its extraction is not precise enough
   to mandate.
3. `docs-ledger` checks the status vocabulary, the index and the links in `DOCS-INDEX.md`. It does
   not check what a DONE brief points at.

The idea came from an outside knowledge-tree schema that links each rule to the code that implements
it and the test that verifies it. This brief takes the idea only. It adopts no tool and no format
from that project.

## Measured

Population: `briefs/*.md` on `origin/main` at 2026-12-04 20:32Z.

| count | what |
|---|---|
| 494 | briefs whose Status line reads DONE |
| 267 | of those, briefs that name a test file path (`tests/…`, `test_….py`) anywhere in the text |
| 1 | of those, briefs that quote a `group('…')` title |
| 7 | briefs that carry a `CLAIM … FROM` line |
| 1295 | `group('…')` calls in `tests/dex-tests.js` |

A file path is a weak link. `tests/dex-tests.js` always exists, so a check on the path alone passes
forever. The link must name the test itself.

## Design

### The link form

```
VERIFIED-BY <path>#<needle>
```

- `<path>` is a repository-relative file.
- `<needle>` names one test inside that file. For `tests/dex-tests.js` it is part of the title of
  exactly one `group('…')` call. For a pytest file it is a `def test_…` name. For any other file it is a
  literal substring that occurs exactly once.
- A brief may carry more than one link. Each link stands on its own line, outside a code fence.

### The resolver

§8d¹ gains one branch. For each `VERIFIED-BY` line in `briefs/`:

1. The path must exist. Else the gate reds with `missing-file`.
2. The needle must match exactly one test. Zero matches reds with `test-gone`. Two or more matches
   reds with `ambiguous-needle`.

The resolver reads files only. It runs no test, so it stays Node-lane and cheap. The browser lane
SKIPs, the same as §8d¹ today.

### The requirement

A ratchet in the shape of `tools/brief-header-claims.mjs`:

1. A diff can move a brief to DONE on or after the landing date of this brief. That brief must
   carry at least one `VERIFIED-BY` line.
2. A REFERENCE or CHECKPOINT brief is exempt. It is a living document, not a finished claim.
3. A DONE brief with no executable claim may carry `VERIFIED-BY none — <reason>`. The reason is free
   text, and a reviewer reads it.
4. The ratchet exempts the 494 existing DONE briefs. It never asks for a back-fill.

## Open questions

1. Is the requirement worth its cost on every DONE stamp, or should the link stay opt-in only? The
   recommendation is the ratchet. A finished item that still reads true costs the next session a
   full trace, which is the cost CLAUDE.md §👥.0 names for stale stamps.
2. Does `pr-compliance.mjs` or `docs-ledger` host the requirement? The recommendation is a separate
   tool beside `brief-header-claims.mjs`, wired into `npm run check`, so each tool keeps one job.

## Acceptance

- [x] §8d¹ resolves `VERIFIED-BY` lines and reds on `missing-file`, `test-gone` and
      `ambiguous-needle`, each with a selftest case.
- [x] The requirement ratchet refuses a new DONE stamp without a link and accepts the `none` form.
- [x] Both emit one `tepna.verdict/1` object.
- [x] This brief carries its own `VERIFIED-BY` line when it moves to DONE.
- [x] `npm run check` passes.

VERIFIED-BY tests/dex-tests.js#Brief VERIFIED-BY links name a test that still exists

Fleet-Session: Kestrel
