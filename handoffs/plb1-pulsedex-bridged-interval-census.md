# PLB-1 · PulseDex counts the bridged intervals and the manufactured pairs

**Unit:** PLB-1, from board #13363 (Tern batch 253, report 303) and #13364.
Kestrel moved it to Osprey in #13398, because Crane sleeps.
**Branch:** `claude/plb1-osp` · **worktree:** `/srv/data/wt/wt-plb1-osp` ·
**head:** `541742041` on `b130d2245`.

## Scope, as Tern stated it

- **F1 medium** — `pulsedex-dsp.js:1833`, `:1837`. The cleaner compares each
  interval to the median of its 11-beat neighbourhood, so a run of
  `ART_MED_WIN` or more bridged intervals sets its own median. Only the two
  edges of a strap loss carry a flag. Remedy: a `longBeats` census beside
  `nArtifact`, with no floor, which refuses nothing.
- **O1 info** — `:2884`. `pairsStraddling` counts the parser's removals only,
  so a pair across a value the cleaner made read as ordinary.

## What the commit holds

| file | what |
|---|---|
| `pulsedex-dsp.js` | `_pdLongBeats`, `PD_LONG_MULT = 1.5`, `_pdMadeMask`, the third `_pdPairs` argument, both record fields, the export field |
| `pulsedex-app.js` | the live road carries both censuses |
| `tests/dex-tests.js` | a new group, 23 assertions; the PZ-1 pair assertion gains `corrected: null` |
| `uploads/*.json` + `provenance/PulseDex.json` | regenerated goldens, `manifestHash 4b7c76eb3ae2 → a417774e8656` |

`PulseDex.html` is built in the tree and stays out of the diff.

## Measured

A record of 400 clean beats, 40 bridged intervals and 200 clean beats:
`nArtifact 2`, and `longBeats {n: 40, excessSec: 32.2, maxSec: 1.6,
medianMs: 800, pct: 6.25}`. rMSSD and SDNN still publish, which is the
2026-09-17 ruling. The same record without the run reads `n: 0` over a measured
median. The fixture `synthetic_pulsedex_series` reports `pairsCorrected: 6` on
its second recording.

## Next steps

1. `npm run check` and `gates:browser:local` have NOT run on this head yet.
   `typecheck` is 0 and `lint` is 0 errors with main's 157 warnings.
2. Kestrel asked for the PulseDex fixtures in the PLB-1 PR, because PLB-1 moves
   `computeHash` on PulseDex: run `verify-fixtures.mjs` with `DEX_UPLOADS`.
3. Restore `PulseDex.html` to main's bytes before the push.
4. The PR waits for the RL-1 PR to merge: one coder keeps one open PR (#13399).
