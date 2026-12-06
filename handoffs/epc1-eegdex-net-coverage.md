# EPC-1 — the EEGDex net posterior carries its epoch's coverage

Unit: EPC-1. Session: Osprey. Branch: `claude/epc1-osp`. Worktree: `wt-epc1-osp` (see
`docs/CORPUS-LOCATIONS.md` for the worktree root this fleet uses).

Rule 0: `eegdex stage net posterior coverage count absent inputs` → residue row
`2026-12-06-eegdex-net-posterior-carries-no-coverage-count` (Shrike 375 A1), unit SNF-1 handoff
`handoffs/snf1-stage-summary-empty-pool.md`.

## The defect

`eegdex-stage-net.js` answers a posterior for every epoch, through `runPrepared` and `evaluate`.
Neither published a coverage count. A reader could not tell a fully measured epoch from one where
the design substituted most inputs.

## Why the count comes from the `miss` column

`prepare` clips an absent input to 0 before the network sees it. A 0 is a legal standardized value,
so `runPrepared` cannot count absence from the values it receives. The design keeps its own record:
`prepare` writes the absent SHARE of the epoch into the `miss` column, before the clip erases the
evidence. That column is the only honest source.

## The two measurements this rests on

- The share is a float32. `Math.round(share * 36)` recovers the integer exactly for all 0..36.
  `Math.trunc` is wrong on 12 of the 37 counts, among them 11, 13, 15, 17, 21, 22, 25 and 26.
- The design width is 36, not `NIN`. `prepare` received 36 columns (the 35 of block `eeg` plus
  `time_of_night`) and ADDS `miss` and `present`. A count over `NIN` would read 36 measured of 38
  for a fully measured epoch. Measured through the real modules: rows width 36, prepared width 38.

## One documented divergence

`eegdex-stage-model.js stages()` counts FINITENESS, so an infinity reads absent there. The `miss`
column counts NaN alone, so an infinity reads measured, which is what reproduces the fit. Both
denominators are the same 36. The code says so at the site.

## State

Code complete. 46 assertions green in the group `EEGDex stage net — the port reproduces the fit,
and the shell says whose data it is`. Lint and typecheck green. The build moved `EEGDex.html` only,
the single carrier of `eegdex-stage-net.js`, and re-stamped 2 fixture records in
`provenance/EEGDex.json`.

The build also moved `ECGDex.html` and `OxyDex.html`. That is main's own staleness after the SNF-1
source change, not this unit. This unit restores both to the ref's bytes, and the staleness is
worth a residue row.

## Next

Gate chain, then the PR with `Residue-fixed: 2026-12-06-eegdex-net-posterior-carries-no-coverage-count`.
