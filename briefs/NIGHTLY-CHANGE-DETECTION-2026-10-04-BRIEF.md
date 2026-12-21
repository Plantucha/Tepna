<!--
  NIGHTLY-CHANGE-DETECTION-2026-10-04-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS (2026-12-21: the tool and its limits are built, and the timer runs; two boxes wait for a live morning) · **Created:** 2026-10-04 ·

# Differentiator — the nightly series gets a change detector (the "derivator", reading two: d/dt across nights)

**BUILT 2026-12-19, see §6.** Owner ruling 2026-10-04 ("should we build derivator?" → "both"). This is the second
reading: the time derivative. The gate judges every night on its own (`QC-VERDICT`, `LOSS-VERDICT`, `SOLID-VERDICT`,
the per-night hat), and the trio table re-derives over the whole corpus, but nothing watches the **series** of
nightly figures for the night something changed. Two changes this cycle were found late, by hand:

| change | when it happened | when it was found | by |
|---|---|---|---|
| ring host-axis replay seam, +4170.55 ppm and a 7.37 h `maxStepMs` published for a crystal | night of 2026-09-21 | 2026-10-03, in the 93-night re-fold (#3255) | Heron, re-deriving the corpus |
| Vigil Nights page empty (`KeyError: 'gaps_s'`) | ≤ 2026-09-30 06:00 | 2026-10-03 16:2x, owner screenshot | the owner |
| ring completeness read 98.4–98.5 % every night (polled-snapshot model error, E17) | since the band existed | 2026-09-29, the first SOLID verdict read | Wren |

A detector over the nightly series would have raised the first on the morning of 09-22 (one night's ppm 50×
the corpus p95), the second the first morning the index returned an error object instead of a list, and the
third as "every night, same value, never PASS" — a flat line is a change too.

## 1 · The property

A rig-side tool, **Differentiator** (`tools/differentiator.mjs`), runs after the archive pull and reads **only the published verdict
files** (never raw signal): per night and per device, the band statuses, the per-site σ, the loss fraction and
causes, the QC coverages, the ring `ppm` and `maxStepMs`, the RTC offset/drift once the RTC band exists. It
keeps one tracked series file per figure (append-only, keyed by night) and emits ONE `tepna.verdict/1` per
morning:

- **`PASS`** — no figure crossed its pre-stated change bound last night.
- **`FAIL`** — never. A detector does not convict; it names. The non-PASS status is **`UNKNOWN`** with
  `reason` listing each figure that moved, its bound, and the night it moved from.
- **Bounds are pre-stated from the corpus**, per figure, before the first morning it runs: a level bound
  (|x − median₉₀| > k·MAD₉₀) and a run bound (the same value N nights running where the figure is expected
  to vary — the E17 shape). `k` and `N` are written here when the corpus is read, with the distribution quoted,
  and are not tuned afterwards; a figure whose corpus MAD is 0 (it never varied) reports `NOT_APPLICABLE` for
  the level bound and keeps the run bound.
- **∅ rule:** a night with no verdict file (unsettled, as 2026-10-02 was for 12 h) is a point of *unknown*,
  not a gap to skip and not a zero; three unknown nights running is itself a named change ("the box has not
  judged a night since …").
- One line per moved figure goes to the morning report; the tool files nothing automatically — a bird reads it.

## 2 · What it reads first (the adoption set)

| figure | source file | shape to catch |
|---|---|---|
| ring `ppm` and `maxStepMs` per segment | `PpgDex` export / fold record | the 09-21 step: a level jump 50× p95 |
| per-device band status, SOLID | `SOLID-VERDICT.json` | the same band failing N nights running; a device flipping PASS↔UNKNOWN |
| `worn_not_recorded_fraction` + `top_cause` | `LOSS-VERDICT.json` | a cause appearing that never appeared; the fraction trending toward the bar |
| QC coverage per stream | `QC-VERDICT.json` | a stream stepping down and staying down (a strap, a firmware, a BLE change) |
| nights-index health | `/api/nights` reachable via the pull's copy | an error object where a list should be — the 09-30 blank page |
| RTC offset at every read, drift | `*_RTCLOG.csv` summary (RTC band, pending) | a reset (0 in 620 files so far — the first one is the point) |

## 3 · Cost

- Reader + series files + one verdict: one unit (Osprey's analysis lane, or Wren's measurement lane since it
  consumes box verdicts). No DSP, no bundle, no fixture moves. Rig timer after `tepna-archive-pull.timer`,
  owner-enabled like the tier.
- Bounds derivation: half a unit — the 90-night corpus is already mirrored; the RTC derivation Magpie did on
  2026-10-04 (620 files → p50/p95/p99, cadence, resets) is the template.
- The morning-report line: the fleet already reads the SOLID verdict each morning; this adds one paragraph.

## 4 · What this is not

- Not a verdict on the night; the night's own verdicts stay authoritative. This is a verdict on the *series*.
- Not anomaly detection over signals; it never opens a raw file. Signal-level steps belong to the Clock
  Contract and the seam sidecars.
- Not an alert that acts. It names; the bird and the owner decide.

## 5 · Done when

- [x] A series exists for the §2 figures over the mirrored archive. §6 states the limit of each rule beside
  its distribution. The tool derives the series on each run, and §6 says why.
- [ ] The tool emits one verdict per morning and the 09-21 night, replayed, reads as the change it was.
  The verdict exists. The replay of 09-21 does not fire, and §6 gives the reason.
- [ ] One real change caught the morning after it happened — cited here with the figure and the bound.
- [x] Timer installed (repo-tracked unit, owner-enabled); `TOOLS-INDEX` row. The unit is
  `tools/systemd/tepna-differentiator.timer`. The owner enabled it on 2026-12-21, on the rig, after
  `tepna-archive-pull.timer`. A run by hand that day finished with success.

## 6 · The limits, stated 2026-12-19 before the first morning

The archive held 148 nights on that day, with no calendar night absent. 120 of them have a figure that the
tool can judge. The tool judged each night in the table from its past only.

| rule | limit | fired, of the times it could |
|---|---|---|
| level, all 16 figures | more than 5 · MAD from the median of the last 90 values | 50 of 781 |
| level, worst figures (the three H10 coverages) | the same | 6 of 55 each |
| run | the same value on 10 nights running, at the printed grain | 0 of 716 |
| new state or new cause | not in the last 90 values | 15 of 842 |
| flip | a status leaves a state that it held for 10 nights | 19 of 422 |
| not PASS | a status is not PASS on 3 nights running | 11 of 803 |
| absence | a verdict file is absent on 3 nights running | 0 of 500 |

**Why 5.** At 3 · MAD the H10 ECG coverage fired on 12 of 55 nights, and the clip count on 12 of 58. At 5 · MAD
they fire on 6 and on 5. At 8 · MAD the ring `ppg` and `spo2` coverages never fire, so a step in the ring would pass unseen.

**Why 10 nights.** The longest run of one value in a figure that varies was 7 nights. The minutes lost and the
journal errors have no run limit, because a constant 0 is their good state.

**A changed judge is a hint and no cause.** Each move says whether the commit of the judge changed too. That is
true for 50 of the 62 moves of the last 60 nights. But the box updates itself, and the commit in the QC file changed
on 54 of 59 nights.

**A level or a new state needs 30 earlier values.** With fewer, the tool leaves the figure out and says so.

Four points differ from §1 and §2:

1. **No tracked series file.** Figures of one night stay out of the public repository, and the box judges old
   nights again after a fix. So the tool derives the series from the archive on each run.
2. **The 09-21 step does not fire in the replay.** The replay read the folds as they stood before the repair. The
   ring step was 1416 · MAD from the median on that night, and the ring rate was 5.01 · MAD from it. But the
   series had 29 earlier values, one fewer than the limit asks for. The limit stays at 30, because a limit that
   moves to catch a known case measures nothing.
3. **The ring axis needs `--folds`.** The folds are no verdict files, and they end on 2026-11-08. The timer does
   not read them.
4. **Two rows of §2 have no source yet.** The archive holds no copy of `/api/nights`, and no verdict file states
   the RTC offset.

A state that lasts is no new move, but it is no silence either. The tool prints it as `STANDS`. The first replay
showed one: `BACKCHECK` has read UNKNOWN on each night for more than a month, because its check examined
nothing. That was a real fault: the check read the morning folder, and the verdict counted the evening folder.
Its fix has its own pull request.

Companion: `VERDICT-CONTRIBUTIONS-2026-10-04-BRIEF.md` — **Attribution**, reading one (a fused figure says which input it is made of).

**Name (owner, 2026-10-04):** Integrator ↔ **Differentiator** — the mathematical inverse, chosen over "derivator" so the pair reads
as one idea; the owner's word is kept here for search.
