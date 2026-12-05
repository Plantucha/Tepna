<!-- SPDX-License-Identifier: Apache-2.0 -->
# GX-1 — GlucoDex: compression detection all day, and a bridged cell is not a reading

**state:** DONE
**unit:** Fix two OPEN GlucoDex residue rows in one PR. One row is the compression pass gated to 23:00-08:00. The other is a bridged short-gap cell counted as a measured value.
**bird:** magpie-opus
**branch:** claude/gx1-mgo
**worktree:** ../wt-gx1-mgo
**doc-search:** glucodex compression artefact night only isNight gate, bridged FLAG.GAP cell counted in mean GMI TIR
**stopping-point:** PR #7104 is open as a draft at `fd7ffbde4`. `npm run check` passed 76 of 76 steps, and `verify-fixtures` was green.
**next-step:** None for this unit. The walker undrafts the PR and writes both residue closures after the merge. Then run `node tools/wt-done.mjs` on the worktree.
**done-when:** One draft PR fixes both rows with tests that red on main, carries `Residue-fixed:` for both keys, and `npm run check` plus `verify-fixtures` pass.

## Rows

- `2026-12-02-glucodex-compression-artefact-is-detected-only-at-night` (`glucodex-dsp.js:660`, `isNight`).
- `2026-12-02-glucodex-a-bridged-cell-counts-as-a-measured-reading` (`glucodex-dsp.js:779`, `_ana`).

## Open questions

- Kestrel assigned this unit (board, 2026-12-05). Coordinator: Kestrel. Post claims and the PR on thread 7.
- GlucoDex does not carry `clock.js`, so `DexClock` is undefined there (CLAUDE.md §3).
- Run one browser lane at a time on the rig (board #12867). A green check plus verify-fixtures opens the PR.
- One open PR at a time for this bird. After this unit, write the handoff back as DONE and report on thread 7.
- Decisions are on board #12874. A daytime run is a candidate, not a rejection. The bridge bound is one missed reading.
- A second session committed and rebased in this worktree during the gates (board #12887). No answer came before the PR opened.
