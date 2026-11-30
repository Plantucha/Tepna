<!-- SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-11-29 · **Created:** 2026-11-29

# Withings Health Mate sleep data in the Data Unifier

The owner asked for the Withings sleep data in the Data Unifier, and not in a separate importer.
Kestrel placed the unit on board #10264 with eight numbered items. This brief records what landed,
and the measurements that decided each design choice.

The export is an account export of 100 CSV files. It sits outside the repo. No row of it is in this
repo, and every fixture in the test group is synthetic (item 8).

## 1. What landed

| file | role |
|---|---|
| `withings-blocks.js` | the `start,duration,value` block grammar: the splitter, the de-duplication, the stamp rule, the per-sample time axis, and the two code tables |
| `adapters/withings-bed-sleep.js` | the mat's stages → `SignalFrame(sleepstage)`, stage set `wake-light-deep-rem` |
| `adapters/withings-bed-hr.js` | the mat's heart rate → `SignalFrame(hr)`, irregular |
| `adapters/withings-watch-sleep.js` | the watch's stages → `SignalFrame(sleepstage)`, stage set `wake-sleep` |
| `adapters/withings-watch-spo2.js` | the watch's SpO2 spot reads → `SignalFrame(spo2)`, irregular |
| `signal-spec.js` | the new `sleepstage` signal type, with both stage sets |

Four adapters carry four ids, because `dex-coload.js` reads an adapter id off the file basename, and
the co-load gate holds the manifest to the registered set. One file holds the grammar they share.
`dex-coload.js` names it under a new `vendorLibs:` key, so the host-membership gate demands it in
every realm that carries the adapters, and no adapter owns a global.

- [x] 1 · four adapters under `adapters/withings-*.js`, each detecting one file
- [x] 2 · mat heart rate → `hr`, watch SpO2 → `spo2`, both irregular like `welltory-summary.js`
- [x] 3 · a `sleepstage` type in `signal-spec.js`; `signal-frame.js` is untouched
- [x] 4 · the watch reads sleep or wake only, and no surface shows its `deep`
- [x] 5 · exact duplicate rows removed, and the count reported
- [x] 6 · every stamp through `DexClock.parseTimestamp`, with its own `offsetMin`
- [x] 7 · the badge tier comes from the registry ladder, and a vendor stage is not validated
- [x] 8 · synthetic fixtures only

## 2. The measurements behind the choices

### The duplicate rows are the vendor's (item 5)

Every non-empty `raw_bed_*.csv` holds each row exactly twice. Measured 2026-11-29 over all 27
`raw_bed_*` files of the owner's export:

| file | rows | unique | duplicate copies | highest multiplicity |
|---|---|---|---|---|
| `raw_bed_sleep-state.csv` | 20,502 | 10,251 | 10,251 | 2 |
| `raw_bed_hr.csv` | 20,502 | 10,251 | 10,251 | 2 |
| `raw_bed_Chest Movement Rate.csv` | 3,964 | 1,982 | 1,982 | 2 |

`raw_tracker_sleep-state.csv` (6,581 rows) and `raw_spo2_auto_spo2.csv` (39,022 rows) hold none.
So `parseBlocks` de-duplicates always and reports the count. A count of 0 means the file carried
none, and the two facts stay apart.

### The stage codes were verified, not assumed

The export's own `sleep.csv` carries per-night `light (s)`, `deep (s)`, `rem (s)` and `awake (s)`.
For a mat night whose summary `from` stamp equals the first stamp of a raw block run, the per-code
second totals of `raw_bed_sleep-state.csv` equal those columns, code for code. The night of
2022-01-05 02:41 +01:00 gave code 1 = 311 min, code 2 = 88 min and code 3 = 175 min, against
`light 311 / deep 88 / rem 175`. 1,345 of 2,891 mat runs matched a summary row by stamp. So the
table is 0 = wake, 1 = light, 2 = deep, 3 = REM. A code outside it reads `null`.

### The watch does not resolve four classes (item 4)

Over the 1,508 nights both devices recorded, the watch reported no REM at all, and a mean 264 min
of its own `deep` a night. The mat reported 61 min. Minute agreement was 0.39, and kappa 0.12
(fleet measurement, 2026-11-29; the figures reached this unit through board #10264).

A class that one device finds four times as often as the other, while the two agree on barely a
third of the minutes, is not the same class under one name. The watch adapter therefore declares
`stageSet: 'wake-sleep'`, and every non-wake code reads `sleep`. The test group holds the whole
sample array of a watch frame to carrying neither `deep` nor `rem`, and a control holds a mat frame
to carrying `deep` — so the leg stays discriminating.

The vendor's own code survives on each sample as `vendorCode`, a number and not a stage name. A
captured byte is immutable (§∅), and dropping the code would make the refusal unauditable. A
consumer that maps a `vendorCode` back onto `deep` writes a new defect.

### A hand-written CSV splitter is load-bearing

The export quotes a value array only when the array holds a comma, so one file carries both
`"[60,60,60]"` and a bare `[120]`. A `line.split(',')` shatters the first shape. A `/,(?=\[)/`
split shatters the second. The test group pins both shapes and the naive split beside them.

### Two clocks in one file (item 6)

The raw files carry `+01:00` and also `+02:00`, because the owner's year crosses a clock change.
Every stamp goes through `DexClock.parseTimestamp`, and every sample keeps its row's own
`offsetMin`, so `utcMs = tMs − offsetMin × 60000` stays recoverable per sample. `frame.offsetsSeen`
names every offset the file carried.

The canonical `tMs` is floating wall-clock ms (§🔒.1), so one wall-clock minute under two offsets
gives one `tMs`. That is the contract, and `offsetMin` carries the difference. The group asserts it.

### §∅ legs

- A JSON `null` in a value array reads `null`, and the parser counts it.
- An honest `0` stays `0`. A 0 bpm is out of the plausibility range, so the tripwire counts it and
  keeps the value. Nothing reads a value as absence.
- The parser drops a row whose stamp does not parse, and counts it. It anchors that row to no
  neighbour, because an interpolated stamp is a fabricated one.
- A block whose duration column goes absent keeps the sample that still has a stamp, with
  `durSec: null`, and stops. The rest of the file is untouched.
- A code no table names reads `null`, and never the nearest class. `wake` is a scored class, so it
  is not the answer for an unreadable code.

### The badge tier (item 7)

Each frame carries `provenance.derived = true` and a note that names its rung of the evidence ladder
(§🎫). The mat's stages, the mat's heart rate and the watch's stages are `heuristic`: a closed vendor
method, which nothing in this repo or in the export holds against a polysomnogram. The watch's SpO2
is `emerging` at best, and this repo does not validate it against a reference oximeter.

`Data Unifier.html` carries no `metric-registry.js`, so the adapters name the tier as a string, and
the test group asserts the word is a rung of `MetricRegistry.EVIDENCE_ORDER` in the lanes that
carry the ladder. The group also asserts the rung sits below `validated`.

## 3. What this unit did NOT do

- **`sleep.csv` has no adapter.** It holds one summary row a night, and 3,676 rows for two devices,
  and it names no device in any column. The mat rows and the watch rows are not separable from the
  columns alone. A summary adapter needs a device rule first, and this unit has none to offer.
- **No `how-to-collect/` page.** Every other adapter has one, and `How to Collect Data.html`
  mirrors that directory. The page is a separate doc unit.
- **No node computes over a `sleepstage` frame.** `SignalSpec.sleepstage.dsp()` is undefined, and
  the suite's resolver tripwire pins that. A consumer of the two stage series is the next step, and
  `Data Unifier.html` already shows the frame, its counts and its warnings.

## 4. Gates

`npm run typecheck` · `npm run lint` · `npm run check` (full) · the new group
`Withings Health Mate adapters — the block grammar, the duplicate rows, two stage sets and a watch
that never says deep`, 138 assertions in both lanes.

Only `Data Unifier.html` and `OverDex.html` carry the new files. Both are non-provenance
orchestrators, so no `manifestHash` moved and no fixture owes re-verification.
