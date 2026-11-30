<!--
  RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->
**Status:** DONE — 2026-10-29 · **Created:** 2026-10-29

# The ring's device-crystal timebase against the H10 ECG, over every night

This brief records one measurement and carries no code. The owner asked for it on 2026-10-29: "now test
it for all nights include phone nights". It answers one question. Over the whole corpus, does the ring's
finger PPG agree with the H10 ECG better on the device-crystal timebase or on the timebase it uses today?

🔴 **Result: the device-crystal timebase is worse.** Over 22 nights that passed the box QC, it reads
higher than the ECG on 18 nights and better on none. The median absolute error goes from 0.19 bpm to
0.48 bpm. The verdict is FAIL against the claim in `O2RING-ADAPTIVE-TIMEBASE-2026-08-08-BRIEF.md` §3.

## 1 · Why the question was open

`O2RING-ADAPTIVE-TIMEBASE-2026-08-08-BRIEF.md` §3 validated the device-crystal axis against the ECG on
one hour of one night. Both axes matched the ECG to 0.2 bpm there. The later bad-host
acceptance perturbed one real night. On that evidence `ppgdex-dsp.js:1404` made
`device-crystal` the default for a finger file with no `# timebase=` stamp.

Heron's #4098 then found two drawn device constants 5869 ppm apart, the second first seen on night 24.
Both validation nights fall before that night. So no measurement covered the later corpus.

## 2 · Method

1. The baseline is the trio fold of `/srv/data/tepna-corpus/smoketest-captures` at `e7fbdef9a`, run on
   2026-10-29 into a worktree. It admitted 97 of 106 nights and landed all three node-exports on 94.
   Older nights come from the committed `uploads/trio`. The later fold wins where both hold a night.
2. The crystal run is the same fold with one line changed in `tools/trio-batch.mjs:4261`. That line
   passes `{ timebase: 'device-crystal' }` to `PpgDex.parsePPG` for every ring finger file. The fold
   verdict matched the baseline: 94 of 97 nights complete, with the same three nights short.
3. The scorer bins RR intervals by absolute time into 5-minute bins. It drops corrected beats and
   intervals outside 250 ms to 2500 ms. A bin needs 100 intervals. A night needs 6 shared bins.
4. The scorer compares each ring run with the H10 `ECGDex` RR series of the same night. It also scores the Verity `PpgDex`
   series, as a control that the timebase change does not touch.
5. The box QC verdict comes from each night's `QC-VERDICT.json` under the vigil archive. The table shows `—` for a night
   without one. Most of those are phone nights.

6. Each ring run reads the `*_PPG.txt` file alone. Its host column carries the BLE arrival jitter, and the
   running median in `DexClock.hostAxis` absorbs it. The fold passes no `_PPGRUNS.txt` to the parser, so the
   parser computes its own runs. `_PMDARRIVAL.csv`, `CLOCKSYNC.csv` and `_RTCLOG.csv` feed no ring export.
   Both runs read the same inputs, so the comparison stays fair. The study does not show what those
   sidecars could add. The 5-minute bins also hide beat-to-beat timing.

The patch and the scorer stay out of the tree. §7 holds the scorer verbatim.

## 3 · Population

| set | nights |
|---|---|
| nights with any ring export | 102 |
| nights in both ring runs | 96 |
| nights scored (ECG present, 6 or more shared bins) | 93 |
| excluded: no ECG export (nights 18, 42 and 53) | 3 |

## 4 · Result

| group | nights | median MAE today → crystal (bpm) | median abs bias today → crystal (bpm) | crystal better / worse / same |
|---|---|---|---|---|
| box QC PASS | 22 | 0.19 → 0.48 | 0.00 → 0.24 | 0 / 18 / 4 |
| box QC not PASS | 14 | 0.31 → 0.52 | 0.01 → 0.27 | 0 / 10 / 4 |
| no box QC (phone) | 57 | 0.33 → 0.38 | 0.01 → 0.03 | 1 / 11 / 45 |
| all | 93 | 0.31 → 0.41 | 0.01 → 0.08 | 1 / 39 / 53 |

"Same" means the two MAE values differ by 0.1 bpm or less. A median is the upper middle value of the group.

The host-disciplined axis sits within 0.01 bpm of the ECG on almost every QC PASS night. The crystal axis
reads about 0.24 bpm high, roughly 0.4 %. The worst night is night 83, at +2.66 bpm.

Phone nights move least. 33 of the 93 baseline exports carry no `timebase` stamp, and 7 already ran on
the crystal default, so the crystal run changes little there. Three nights are poor on both axes:
nights 41, 46 and 47. The Verity reads 1.2 to 2.4 bpm off on the same nights, so the
recording is the cause there, not the timebase.

This study does not name the mechanism. It shows only that the crystal axis reads high against the
ECG on nights where the host axis does not.

```json
{ "schema": "tepna.verdict/1", "gate": "ring-device-crystal-vs-ecg", "status": "FAIL",
  "population": { "checked": 22, "eligible": 22, "excluded": 0 },
  "criterion": { "name": "median_abs_bias_crystal_vs_ecg_qc_pass", "threshold": 0.2, "unit": "bpm", "direction": "lte" },
  "result": { "medianAbsBiasCrystal": 0.24, "medianAbsBiasToday": 0.0, "medianMaeCrystal": 0.48, "medianMaeToday": 0.19, "crystalWorse": 18, "crystalBetter": 0 },
  "evidence": ["briefs/RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md"],
  "reason": "the device-crystal axis reads 0.24 bpm high against the H10 ECG over 22 QC PASS nights; the 0.2 bpm bound is the 2026-08-08 brief's own section 3 claim",
  "producedBy": { "tool": "briefs/RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md#7", "commit": "e7fbdef9a" }, "at": "2026-10-30T00:30:00Z" }
```

## 5 · What this changes

1. The host-disciplined axis stays the analysis axis. The owner does not need to switch the ring to its
   own clock.
2. The span floor planned for `ppgdex-dsp.js:1253` annotates and never refuses (board #2179, #2180). A
   refusal leaves `fs` uncorrected, which hands a short fragment to the axis this study rates worse.
3. That fix still owes its own test. This study scored whole nights. It does not show that the
   correction helps a fragment under `PPG_RATE_MIN_SPAN_S`.
4. The crystal default for an unstamped finger file is now unsupported. Residue row
   `2026-10-29-ring-device-crystal-axis-reads-high-against-the-ecg` holds it.

## 6 · Per-night table

Sorted with QC PASS nights first, then by night. Bias and MAE are in bpm against the H10 ECG.

> **Night labels are ordinals, not dates (de-dated 2026-11-30).** Nights 1 to 96 are the 96 nights
> with a ring export in both runs, in capture order. The owner ruled on 2026-09-24 that per-night values
> stay off the public repo, so no row names its date. §1 to §4 use the same ordinals.

| night | box QC | timebase today | 5-min bins | bias today | bias crystal | MAE today | MAE crystal | Verity MAE |
|---|---|---|---|---|---|---|---|---|
| 62 | PASS | host-disciplined | 69 | -0.02 | -0.02 | 0.28 | 0.28 | 0.05 |
| 63 | PASS | host-disciplined | 61 | 0 | -0.1 | 0.14 | 0.3 | 0.03 |
| 65 | PASS | host-disciplined | 86 | 0 | -0.01 | 0.18 | 0.17 | 0.06 |
| 68 | PASS | host-disciplined | 81 | -0.01 | 0.04 | 0.22 | 0.21 | 0.08 |
| 69 | PASS | host-disciplined | 80 | -0.01 | 0.3 | 0.11 | 0.53 | 0.07 |
| 70 | PASS | host-disciplined | 95 | 0 | 0.16 | 0.18 | 0.31 | 0.13 |
| 71 | PASS | host-disciplined | 78 | -0.01 | 0.24 | 0.16 | 0.5 | 0.08 |
| 75 | PASS | host-disciplined | 93 | 0 | 0.24 | 0.52 | 0.68 | 0.27 |
| 76 | PASS | host-disciplined | 107 | -0.08 | 0.32 | 0.31 | 0.75 | 0.04 |
| 77 | PASS | host-disciplined | 80 | 0 | 0.16 | 0.15 | 0.34 | 0.15 |
| 81 | PASS | host-disciplined | 70 | 0 | 0.78 | 0.22 | 0.91 | 0.29 |
| 82 | PASS | host-disciplined | 79 | 0 | 0.11 | 0.17 | 0.29 | 0.22 |
| 83 | PASS | host-disciplined | 81 | 0.02 | 2.66 | 0.34 | 2.91 | 0.36 |
| 84 | PASS | host-disciplined | 72 | 0 | 0.18 | 0.19 | 0.34 | 0.29 |
| 85 | PASS | device-crystal | 72 | 0.36 | 0.36 | 0.62 | 0.62 | 0.29 |
| 88 | PASS | host-disciplined | 78 | 0 | 0.24 | 0.21 | 0.43 | 0.28 |
| 89 | PASS | host-disciplined | 81 | 0 | 0.46 | 0.16 | 0.7 | 0.21 |
| 90 | PASS | host-disciplined | 74 | 0.01 | 0.2 | 0.22 | 0.42 | 0.32 |
| 93 | PASS | host-disciplined | 93 | 0 | 0.24 | 0.15 | 0.48 | 0.18 |
| 94 | PASS | host-disciplined | 72 | -0.01 | 0.31 | 0.17 | 0.5 | 0.14 |
| 95 | PASS | host-disciplined | 83 | 0 | 0.36 | 0.17 | 0.72 | 0.21 |
| 96 | PASS | host-disciplined | 92 | 0 | 0.11 | 0.19 | 0.35 | 0.08 |
| 64 | SHORTFALL | host-disciplined | 77 | -0.1 | -0.01 | 0.32 | 0.35 | 0.07 |
| 66 | SHORTFALL | host-disciplined | 99 | -0.01 | 0.47 | 0.43 | 0.82 | 0.03 |
| 67 | SHORTFALL | host-disciplined | 74 | 0 | 0.15 | 0.15 | 0.36 | 0.07 |
| 73 | SHORTFALL | host-disciplined | 75 | -0.01 | -0.52 | 0.39 | 0.86 | 0.15 |
| 74 | SHORTFALL | host-disciplined | 72 | -0.02 | 0.09 | 0.22 | 0.35 | 0.19 |
| 79 | SHORTFALL | device-crystal | 121 | -0.87 | -0.87 | 1.38 | 1.38 | 0.29 |
| 80 | SHORTFALL | host-disciplined | 75 | 0 | 0.27 | 0.27 | 0.52 | 0.35 |
| 72 | UNDERPOWERED | host-disciplined | 79 | -0.01 | 0.41 | 0.21 | 0.67 | 0.2 |
| 61 | FAIL | host-disciplined | 54 | -0.13 | -0.01 | 0.46 | 0.45 | 0.4 |
| 78 | FAIL | host-disciplined | 69 | 0 | 0.31 | 0.31 | 0.84 | 0.32 |
| 86 | FAIL | host-disciplined | 78 | 0.01 | 0.51 | 0.31 | 0.88 | 0.34 |
| 87 | FAIL | not stamped | 73 | 0 | 0.04 | 0.25 | 0.4 | 0.36 |
| 91 | FAIL | device-crystal | 88 | 0.22 | 0.22 | 0.39 | 0.39 | 0.21 |
| 92 | FAIL | host-disciplined | 77 | 0 | 0.08 | 0.21 | 0.45 | 0.11 |
| 1 | — | not stamped | 43 | -0.03 | -0.03 | 0.33 | 0.33 | 0.12 |
| 2 | — | not stamped | 105 | 0 | 0 | 0.38 | 0.38 | 0.28 |
| 3 | — | not stamped | 77 | 0 | 0 | 0.35 | 0.35 | 0.16 |
| 4 | — | not stamped | 61 | -0.01 | -0.01 | 0.39 | 0.39 | 0.2 |
| 5 | — | not stamped | 72 | 0 | 0 | 0.41 | 0.41 | 0.2 |
| 6 | — | not stamped | 79 | -0.66 | -0.66 | 0.77 | 0.77 | 0.11 |
| 7 | — | not stamped | 25 | -0.74 | -0.74 | 0.93 | 0.93 | 0.17 |
| 8 | — | not stamped | 56 | -0.74 | -0.74 | 0.91 | 0.91 | 0.25 |
| 9 | — | not stamped | 95 | -0.06 | -0.06 | 0.47 | 0.47 | 0.17 |
| 10 | — | not stamped | 89 | 0 | 0 | 0.19 | 0.19 | 0.07 |
| 11 | — | not stamped | 85 | -0.91 | -0.91 | 1.15 | 1.15 | 0.06 |
| 12 | — | not stamped | 87 | -0.01 | -0.01 | 0.23 | 0.23 | 0.24 |
| 13 | — | not stamped | 34 | -0.02 | -0.02 | 0.62 | 0.62 | 0.2 |
| 14 | — | not stamped | 83 | -0.03 | -0.03 | 0.24 | 0.24 | 0.16 |
| 15 | — | device-crystal | 111 | 0 | 0 | 0.27 | 0.27 | 0.06 |
| 16 | — | not stamped | 127 | -0.02 | -0.02 | 0.49 | 0.49 | 0.2 |
| 17 | — | device-crystal | 95 | 0 | 0 | 0.25 | 0.25 | 0.09 |
| 19 | — | not stamped | 125 | -0.04 | -0.04 | 0.44 | 0.44 | 0.16 |
| 20 | — | device-crystal | 113 | -0.04 | -0.04 | 0.25 | 0.25 | 0.05 |
| 21 | — | not stamped | 109 | -0.49 | -0.49 | 0.77 | 0.77 | 0.08 |
| 22 | — | not stamped | 75 | -0.01 | -0.01 | 0.32 | 0.32 | 0.1 |
| 23 | — | not stamped | 83 | -0.01 | -0.01 | 0.33 | 0.34 | 0.06 |
| 24 | — | not stamped | 86 | -0.02 | -0.01 | 0.26 | 0.3 | 0.12 |
| 25 | — | host-disciplined | 81 | 0 | 0 | 0.24 | 0.33 | 0.09 |
| 26 | — | host-disciplined | 91 | 0 | -0.03 | 0.29 | 0.32 | 0.08 |
| 27 | — | not stamped | 90 | 0 | -0.01 | 0.25 | 0.26 | 0.08 |
| 28 | — | not stamped | 90 | -0.06 | -0.06 | 0.25 | 0.27 | 0.08 |
| 29 | — | not stamped | 98 | -0.01 | -0.07 | 0.23 | 0.34 | 0.11 |
| 30 | — | host-disciplined | 73 | 0 | -0.01 | 0.14 | 0.22 | 0.07 |
| 31 | — | host-disciplined | 86 | 0 | -0.05 | 0.28 | 0.33 | 0.32 |
| 32 | — | not stamped | 92 | -0.01 | -0.02 | 0.31 | 0.41 | 0.29 |
| 33 | — | not stamped | 73 | 0 | -0.03 | 0.33 | 0.4 | 0.08 |
| 34 | — | not stamped | 48 | 0 | -0.01 | 0.36 | 0.37 | 0.62 |
| 35 | — | host-disciplined | 94 | 0 | -0.02 | 0.25 | 0.29 | 0.2 |
| 36 | — | not stamped | 61 | -0.03 | -0.09 | 0.42 | 0.47 | 0.69 |
| 37 | — | host-disciplined | 73 | 0 | 0 | 0.16 | 0.17 | 0.16 |
| 38 | — | not stamped | 113 | -0.27 | -0.01 | 0.68 | 0.81 | 0.12 |
| 39 | — | device-crystal | 105 | -0.08 | -0.08 | 0.52 | 0.52 | 0.25 |
| 40 | — | host-disciplined | 86 | -0.02 | 0.02 | 0.66 | 0.73 | 0.67 |
| 41 | — | not stamped | 23 | 0.1 | -0.87 | 3.55 | 3.01 | 2.37 |
| 43 | — | host-disciplined | 68 | 0.1 | -1.39 | 0.44 | 1.74 | 0.12 |
| 44 | — | host-disciplined | 62 | -0.02 | -0.68 | 0.37 | 1.16 | 0.23 |
| 45 | — | host-disciplined | 70 | -0.31 | -0.03 | 0.47 | 0.62 | 0.24 |
| 46 | — | not stamped | 77 | -0.01 | -1.77 | 1.52 | 2.39 | 1.69 |
| 47 | — | host-disciplined | 115 | 0 | -0.75 | 1.08 | 1.42 | 1.16 |
| 48 | — | not stamped | 75 | 0 | 0.1 | 0.36 | 0.44 | 0.22 |
| 49 | — | not stamped | 74 | -0.01 | 0.46 | 0.3 | 0.74 | 0.09 |
| 50 | — | host-disciplined | 64 | -0.01 | 0.13 | 0.22 | 0.35 | 0.08 |
| 51 | — | host-disciplined | 84 | 0.01 | -0.03 | 0.29 | 0.67 | 0.21 |
| 52 | — | host-disciplined | 81 | -0.19 | -0.18 | 0.91 | 0.91 | 0.85 |
| 54 | — | host-disciplined | 109 | -0.01 | -1.13 | 0.45 | 1.49 | 0.28 |
| 55 | — | host-disciplined | 81 | 0 | -0.02 | 0.31 | 0.31 | 0.13 |
| 56 | — | host-disciplined | 47 | 0 | -0.03 | 0.19 | 0.24 | 0.06 |
| 57 | — | host-disciplined | 78 | -0.07 | -0.02 | 0.33 | 0.27 | 0.13 |
| 58 | — | host-disciplined | 70 | -0.05 | -0.03 | 0.2 | 0.18 | 0.12 |
| 59 | — | host-disciplined | 74 | -0.01 | -0.05 | 0.16 | 0.19 | 0.09 |
| 60 | — | host-disciplined | 36 | -0.05 | -0.05 | 0.35 | 0.33 | 0.38 |

## 7 · Scorer

Run as `node ringtb-compare.mjs <baselineRoot,...> <crystalRoot> <qcRoot>`. Later baseline roots win.

```js
// Scores ring (PpgDexFinger, both timebases) and Verity (PpgDex) RR against the H10 ECGDex RR per 5-min bin.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [baseRoots, crysRoot, qcRoot] = process.argv.slice(2);
const BIN = 300000;
const read = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const find = (dir, pre) => { try { const f = readdirSync(dir).find((x) => x.startsWith(pre + '_') && x.endsWith('.node-export.json')); return f ? join(dir, f) : null; } catch { return null; } };

function bins(ex, key) {
  if (!ex) return null;
  const s = ex.timeseries && ex.timeseries[key];
  const t0 = ex.recording && ex.recording.startEpochMs;
  if (!s || !Array.isArray(s.tSec) || t0 == null) return null;
  const m = new Map();
  for (let i = 0; i < s.tSec.length; i++) {
    if (s.corrected && s.corrected[i]) continue;
    const ms = s.ms[i];
    if (!(ms > 250 && ms < 2500)) continue;
    const b = Math.floor((t0 + s.tSec[i] * 1000) / BIN);
    const a = m.get(b) || [0, 0];
    a[0] += ms; a[1]++;
    m.set(b, a);
  }
  const out = new Map();
  for (const [b, [sum, n]] of m) if (n >= 100) out.set(b, 60000 / (sum / n));
  return out;
}
function score(test, ref) {
  if (!test || !ref) return null;
  const d = [];
  for (const [b, hr] of test) if (ref.has(b)) d.push(hr - ref.get(b));
  if (d.length < 6) return { bins: d.length };
  d.sort((a, b) => a - b);
  const med = d[d.length >> 1];
  const mae = d.reduce((s, x) => s + Math.abs(x), 0) / d.length;
  const w2 = d.filter((x) => Math.abs(x) <= 2).length / d.length;
  return { bins: d.length, biasBpm: +med.toFixed(2), maeBpm: +mae.toFixed(2), within2: +(w2 * 100).toFixed(1) };
}
const qc = (n) => { const v = read(join(qcRoot, n, 'QC-VERDICT.json')); return v ? v.status : null; };

const roots = baseRoots.split(',');
const nights = new Set();
for (const r of [...roots, crysRoot]) { try { for (const n of readdirSync(r)) if (/^\d{4}-\d\d-\d\d$/.test(n)) nights.add(n); } catch {} }
const rows = [];
for (const n of [...nights].sort()) {
  // the LAST root holding the night wins (later roots are fresher folds)
  let bdir = null;
  for (const r of roots) if (existsSync(join(r, n))) bdir = join(r, n);
  const ecgEx = bdir && read(find(bdir, 'ECGDex'));
  const ecg = bins(ecgEx, 'rr');
  const fBase = bdir && read(find(bdir, 'PpgDexFinger'));
  const fCrys = read(find(join(crysRoot, n), 'PpgDexFinger'));
  const vBase = bdir && read(find(bdir, 'PpgDex'));
  const q = (ex) => ex && { fs: ex.quality && ex.quality.fs != null ? ex.quality.fs : (ex.recording && ex.recording.fs), timebase: ex.quality && ex.quality.timebase, hours: ex.recording && +(ex.recording.durSec / 3600).toFixed(2), ppm: ex.quality && ex.quality.hostAxis ? ex.quality.hostAxis.ppm : undefined };
  rows.push({
    night: n, qc: qc(n), ecg: !!ecg,
    ringToday: fBase ? { ...q(fBase), ...score(bins(fBase, 'ppi'), ecg) } : null,
    ringCrystal: fCrys ? { ...q(fCrys), ...score(bins(fCrys, 'ppi'), ecg) } : null,
    verityToday: vBase ? { ...q(vBase), ...score(bins(vBase, 'ppi'), ecg) } : null,
  });
}
process.stdout.write(JSON.stringify(rows, null, 1));
```
