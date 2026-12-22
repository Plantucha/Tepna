<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-22 · **Created:** 2026-12-09

# Time stamps that a reader can check, for pre-statements and their results

**Owner decision, 2026-12-09:** do it, narrow and at low priority. The owner approved the outbound step: the
tool sends the SHA-256 of a file to two RFC 3161 time stamp services and to the OpenTimestamps calendars.

## Why

A pre-statement says what a read reads, what we expect and what each outcome means. It is worth only as much
as the proof that it existed before the read. Today a Tepna pre-statement rests on its commit date and on our
provenance lines. An author can set a commit date. A reader outside the fleet cannot check our provenance
lines.

The Klimbat repository closed this gap on 2026-12-06. Its `pre-statements/README.md` gives the order, and its
`pre-statements/stamp.py` gives the tool. Each text gets three stamps:

| file | what it is | whom the reader trusts |
|---|---|---|
| `NAME.digicert.tsr`, `NAME.sectigo.tsr` | a signed RFC 3161 statement: a file with this SHA-256 existed at this time | either of two companies that do not depend on each other |
| `NAME.ots` | an OpenTimestamps proof that ties the hash into a Bitcoin transaction | no company; the chain |

Only the SHA-256 leaves the machine. The two service stamps are complete at once. The Bitcoin proof is
complete when a block holds it, some hours later.

## Scope

In scope: a pre-statement of a read and the result of that read.

Out of scope, with the reason:

- **Code and releases.** GitHub records the push and merge times, which an author cannot set. Zenodo gives
  each release a DOI and a date.
- **Briefs.** A brief's status line changes under `CLAUDE.md` §📌. A stamp covers a file that never changes.
- **App bundles.** Nothing here enters a bundle. The 100 % local rule for the apps stays as it is.

## The order

1. Write `pre-statements/YYYY-MM-DD-name.md`.
2. Stamp it. Commit and push the text with its stamps.
3. Only then run the read.
4. Write `pre-statements/YYYY-MM-DD-name.result.md` with the figures as they fell. Stamp it. Commit and push
   it.

Nobody edits a text after its stamp. A correction is a new file, `NAME.note-N.md`, with its own stamps. The
first file stays.

## Acceptance

- [x] `pre-statements/README.md` states the order above, the three stamps, the check commands, and what a
      stamp does not prove.
- [x] `tools/pre-statement-stamp.mjs` (or a port of `stamp.py` under `tools/`) with three verbs: `stamp FILE`,
      `upgrade`, `verify [FILE]`. Run `node tools/name-lease.mjs` on the name first.
- [x] `verify` needs no network. It checks each service stamp against the file as committed and prints its
      time. It checks that each `.ots` file proves this file, and says whether it reaches a block.
- [x] `verify` emits one `tepna.verdict/1` object, and its registration follows the skill `emit-a-verdict`. A text whose
      stamp it cannot read is a refusal, never a pass.
- [x] A `--selftest` with committed synthetic input runs offline in `npm run check`.
- [x] The `upgrade` commits go out as one batch a day, not one commit for each stamp, so the queue carries
      one extra PR a day at most.
- [x] The first stamped Tepna pre-statement lands through this tool. It is the AF screen study of 2026-12-17
      (#8169), with the two service stamps. Checked on 2026-12-22: `verify` reads PASS over the 11 texts in
      `pre-statements/`. The two studies of 2026-12-19 also hold the Bitcoin proof, which `upgrade` completed
      on 2026-12-22. The six texts of the two earlier studies have no `.ots` file. The two service stamps
      are what `verify` requires, so this is no fault in them.
- [x] `DOCS-INDEX.md` lists the README.

VERIFIED-BY tools/pre-statement-stamp.mjs#stamps from two synthetic authorities over the committed text: PASS

## Trigger

This brief builds when the next Tepna pre-statement is due. The likely first one is the blind rerun, when the
owner names its set. Until then it costs nothing.

## Notes

- The rig has `ots` in `~/.local/bin`. The check of a block needs a Bitcoin node or a block
  explorer. The offline `verify` says only whether the proof reaches a block; the README gives the `ots
  verify` command for the full check.
- `stamp.py` in Klimbat is 7,653 bytes, by the same author, under Apache-2.0. A port keeps its SPDX header.
- Search: `bitcoin timestamp opentimestamps ots proof pre-statement` found no prior Tepna work on stamps. The
  nearest hit is the memory lesson `prove-a-pre-statement-from-provenance-not-dates`, which this brief
  extends with a proof that an outside reader can check.
