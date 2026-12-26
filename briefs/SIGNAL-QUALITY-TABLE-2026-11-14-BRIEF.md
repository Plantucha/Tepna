<!--
  SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS (the ECGDex pilot, the §7.4 spine move and the adoptions of the other six nodes are COMPLETE. §7.10 closes the H10 reference with a negative result. The second-edge clock read of §3d is BUILT. The box writes it since 2026-12-19. The grid question of §8 has an answer. The oscillator and band-edge questions stay open) · **Created:** 2026-11-14

# Signal-quality table — every Dex shows its sensors before its results

Owner request, 2026-11-14: every Dex shows a table of sensor quality values before it shows any
measured or calculated value. ECGDex is the pilot. The `COMBINATOR-2026-11-14-BRIEF.md` consumes
this table, so this brief lands first.

## 1 · Why

A result is only as good as the channel under it. Today each node computes quality facts, but it
scatters them across cards, export fields and prose. A reader sees a heart rate before the reader
sees that 30 % of the night was a rail or an absent span. The table puts the channel facts first,
in one shape, on every node.

## 2 · Prior work this brief builds on

| what | where |
|---|---|
| per-beat ECG SQI (kurtosis, bSQI, RR plausibility, rail) and its term means | `ecgdex-dsp.js` `computeSQI` |
| rail detection from the file's own histogram, with an `absent` state | `ecgdex-dsp.js` `ecgRails`, `quality.ecgRail` |
| absent spans out-of-band, written by the box | `_ECGRUNS.txt` / `_PPGRUNS.txt` (`PPG-ABSENCE-AS-VALUE`) |
| second-clock facts: `independent`, `ppm`, anchors, resyncs | `clock.js` `DexClock.hostAxis`, `quality.timingSource` |
| drift over averaging time | `capture-host/allan.py`, `ALLAN-DEVIATION-2026-08-12-BRIEF` |
| quality and confidence stay separate axes | `ARCHITECTURE-PRINCIPLES.md` ("Confidence ≠ quality") |
| SQI code already present | cpapdex, ecgdex, integrator, motiondex, oxydex and ppgdex `*-dsp.js` |
| ambient light as an SQI was refuted | PPGDex deep-dive §3.2 |

The table reuses these facts. It does not compute a second version of any of them.

## 3 · What the table holds

One row per input channel. One column per quality fact. Each cell is a value, a `null` with a
named reason, or a value with `n` beside it (§∅: a discontinuity refuses, reduced coverage
annotates).

| fact | definition | absent when |
|---|---|---|
| coverage | covered span ÷ recording span, plus the list of gaps with their reasons | never; zero coverage is a real value |
| rail / clipping | share of samples at the file's own rail, by run length | the file has no rail (`absent`) |
| flatline | share of time inside runs longer than the channel's own run-length limit | the channel has no run-length baseline |
| in-band SNR | power in the physiological band ÷ power outside it, in dB | the window is too short for the band |
| mains hum | power at 50 or 60 Hz and harmonics ÷ in-band power | the sample rate cannot see the mains line |
| node SQI | the node's existing composite and its named terms | the node has none |
| timing | `independent`, `timingSource`, resync count, `ppm` with anchor count and span | the stream has no second clock |
| reference error | bias, limits of agreement and MAE against a reference stream | no reference stream exists: `null`, reason `no-reference` |

## 3b · Sidecar ledger, with values before and after

Owner question, 2026-11-14: does the table show every sidecar, and the values before and after
each one applies? The answer is now yes. The table gains a sidecar ledger, one row per sidecar
that the box can write for the node's streams.

The ledger READS its sidecar set from the registry in `tools/sidecar-census.mjs`, which the
`sidecar-census` gate already holds. The table below is a reader's summary, not a second
declaration. Two declarations of one set drift apart (Magpie, board #6195).

| name shown | file | what it tells the node |
|---|---|---|
| Signal gaps — ECG | `_ECGRUNS.txt` | spans where the ECG stream holds no valid samples |
| Signal gaps — optical | `_PPGRUNS.txt` | spans where the PPG stream holds no valid samples |
| Signal gaps — optical, 2nd stream | `_PPG2WRUNS.txt` | the same, for the second PPG stream |
| Signal gaps — motion | `_ACCRUNS.txt` | spans where the accelerometer holds no valid samples |
| Clock jumps — ECG | `_ECGSEAMS.txt` | instants where the ECG device clock stepped or resynced |
| Clock jumps — optical | `_PPGSEAMS.txt` | the same, for the PPG stream |
| Clock jumps — motion | `_ACCSEAMS.txt` | the same, for the accelerometer |
| Clock jumps — heart rate | `_HRSEAMS.txt` | the same, for the device heart-rate stream |
| Clock jumps — beat intervals | `_PPISEAMS.txt` | the same, for the device beat-interval stream |
| Radio clock log | `_RADIOCLOCK.csv` | the radio controller's own timing of each connection event, an optional second clock below the host stack |
| Ring clock log | `_RTCLOG.csv` | the O2Ring's real-time clock, read once per connect |
| Bluetooth link log | `_LINK.csv` | the host's link status for the night (one file per night, tied to no stream) |
| Ring contact log | `_OXYFRAME.txt` | the O2Ring's per-frame finger-contact flag |

The table shows the human-readable name first. The file name sits beside it in small type, so a
reader can still find the file. The names come from the registry in `tools/sidecar-census.mjs`,
which gains a `label` field for each tag.

Each ledger row has a state from a closed set:

- `read` — the node found the sidecar and applied it.
- `absent` — the box wrote no sidecar for this stream. The row says so, and it never reads as clean.
- `not-read` — the sidecar exists, but the node has no reader for it. The table shows this state
  as a defect, because a fact that the node drops is invisible otherwise.
- `not-applicable` — the sidecar cannot exist for this recording, for example a phone export
  (§3c) or `_OXYFRAME` against an ECG stream.

Each fact that a sidecar changes shows two values: the value before the sidecar applies and the
value after it applies. Examples: coverage before and after the node masks the RUNS spans, resync
count before and after the SEAMS file, and the axis rate before and after `hostAxis`. The
difference is the sidecar's effect, and the reader can see it. When the two values are equal,
the row still shows both. The equality is a measured result, not an omission.

## 3d · Clock drift overnight and per window

Owner request, 2026-11-14: the table shows each device's drift over the whole night and per
window. The reader then sees whether the clock drifted slowly or moved in sudden steps.

Drift needs a time reference, not a second clock inside the same file. The table computes drift
against the best reference the night holds, and it names that reference in the row. The
references, best first:

| reference | example | what limits it |
|---|---|---|
| radio clock log | `_RADIOCLOCK.csv` on a box night | the controller's own timing, below the host stack |
| host arrival stamps | box capture of any device, the O2Ring included | BLE jitter and link stalls |
| device clock log | the O2Ring's `_RTCLOG.csv`, one reading per connect | few anchors per night |
| another device in the same night | O2Ring pulse rate against H10 ECG heart rate | cross-correlation lag per window, so it measures the RELATIVE drift of two devices |

The O2Ring always gets a drift row. On a box night its host stamps are a reference, although its
divergence is mostly the link stalling and not the ring's oscillator (§🔒.7). The row shows that
divergence and names the cause it cannot exclude. On a vendor export with no host stamps, the
row uses another device in the same night when one exists.

The ring's clock log already exists. The box reads the ring's real-time clock every 600 s over
the live link (`capture-host/capture.py` `_OXYII_INFO_EVERY_S`, GET_INFO bytes 24 to 31) and
writes each read to `_RTCLOG.csv`. Over 2026-08-22 to 2026-11-02 the box logged 5 387 reads, and
the ring clock ran about 24 ppm fast against the host (`WEARABLE-DRIFT-DIRECT-2026-08-02-BRIEF`
§9.2). Two limits apply:

- The ring reports whole seconds. A 1 s step over one 10 min window is about 1 700 ppm, so one
  read per window cannot resolve drift inside the window. Only read pairs hours apart resolve a
  rate.
- The real-time clock is not proven to share an oscillator with the 125 Hz sample stream. A rate
  for one says nothing about the other until a measurement links them. The ring's 1 Hz stored record
  does not run at the rate of the real-time clock (§7.10).

Owner proposal, 2026-11-14: read the ring's clock at every window start. The proposal works if
the box times the SECOND EDGE. The box polls the clock in a short burst until the seconds value
changes, and it stamps that change on the host clock. The edge instant is good to about one BLE
round trip, not 1 s. One edge per window then gives a sub-second anchor per window.

Built without the burst, 2026-12-19: the box sends one more clock read per 10 minutes at a point of the
second that moves, and logs its round trip. The reads of one night then confine the rate together
(`WEARABLE-DRIFT-DIRECT-2026-08-02-BRIEF.md` §9.6). Each row of it is a `phase` row in `_RTCLOG.csv`.
A burst needs many frames per edge. This needs one.

**The box writes these rows (2026-12-23, Heron, read-only).** The clock logs from 2026-12-19 to 2026-12-22 hold 202
`phase` rows, and each one carries its round trip. The round trip is 100 ms or less in 158 rows, and the longest is
286 ms. The design in `capture-host/capture.py` assumed a trip of 250 ms, and only for its simulated precision. The
band of one read is 1 s plus the trip that its row holds. So the longest trip makes the band of that one read 36 ms
wider than the assumption, and it makes no read wrong. I counted rows only, and I computed no rate.

This is capture-host work in Heron's lane, and a deploy to vigil stays owner-authorized. OxyDex
reads `_RTCLOG.csv` for the drift cell since 2026-12-19 (§7.6).

A drift row reads `null` only when the night holds no reference at all, reason
`no-time-reference`. A host column that is the device time rounded is not a reference
(`independent` false), so the table moves to the next reference in the list.

| view | fact | source |
|---|---|---|
| night | total divergence in ms, and the rate in ppm with anchor count and span | `hostAxis` `spanPpm`, `n` |
| night | the Allan curve of the time error (§3) | `capture-host/allan.py` rules |
| per window | divergence change inside the window, in ms, and its rate in ppm | raw anchor residuals |
| per window | largest single jump inside the window, in ms | raw anchor residuals |
| events | each step with its instant and size, and each resync | `_clockResyncs`, the SEAMS sidecar |

The per-window cells read the RAW anchor residuals, never the smoothed correction. The width-21
running median in `hostAxis` smooths a sudden step across many anchors by design. `clock.js`
records that 287 of 1547 accepted axes carry a raw step that the smoothed `maxStepMs` reports
at under a tenth of its size. So the smoothed curve can show slow drift where the clock jumped.
The table shows both: `maxStepMs` (what the correction kept) and `rawMaxStepMs` (what the
columns did).

The table names three patterns, from the per-window strip:

- Slow drift: the rate stays near one value in every window, and no window holds a jump.
- Step: one window holds a jump, and the level after the jump stays shifted. A resync or a SEAMS
  row at that instant confirms it.
- Spike: one anchor jumps, and the next anchors return to the old level. This is usually a link
  stall on the host side, not a clock change. The table marks it and keeps it out of the rate.

The table names the pattern and shows the numbers. It never removes a step from the night figure
without saying so. A window without enough anchors reads `null`, reason `too-few-anchors`.

### Drift chart

The drift section also renders one chart with two stacked panels that share the night's time
axis. The reader sees the shape of the drift before reading any number.

1. Top panel, divergence: the x axis is wall-clock time (`tMs`, §🔒). The y axis is host minus
   device time in ms, relative to the first anchor.
   - Each raw anchor residual is a dot. The reader sees the BLE jitter and each spike directly.
   - The `hostAxis` correction is a line over the dots. Where the line leaves the dots, the
     smoother removed a jump.
   - A step is a vertical marker with its size. A spike is a ringed dot. A resync or a SEAMS
     row is a full-height rule.
   - An absent span from the RUNS sidecar is a shaded band, so a gap never reads as flat drift.
2. Bottom panel, per-window rate: one bar per window, in ppm, on the same windows as the
   strip. A window that reads `null` shows an empty slot with its reason, never a zero bar.

A second, small chart shows the Allan curve on log-log axes. Each point shows its term count.
The chart leaves out a point that reads `null` and marks its slot. Faint guide lines show the slopes
−1, −½, 0, +½ and +1 from `ALLAN-DEVIATION-2026-08-12-BRIEF`, so the reader can name the noise
type. The Integrator already draws a τ-curve sparkline in `integrator-render.js`; the pilot
reuses that drawing code where it fits.

Both charts badge each series, not the caption (§🎫). The chart title names the reference from
the list above. A recording with no reference shows no chart and one line: "no time reference".
A relative drift against another device carries that device's name in the title.

## 3c · Recordings without sidecars

Only the capture box writes sidecars. Many recordings come from another source, and the table
must stay honest for them.

| source | sidecars | how the node knows |
|---|---|---|
| capture box (`capture-host`) | yes, per the registry | box filename and header |
| Polar Sensor Logger phone export | none | its own stamp columns (CLAUDE.md "Capture provenance") |
| vendor app export (O2Ring, Welltory and others) | none | vendor format |
| CPAP SD card (EDF) | none | EDF header |

The node classifies the source first, from the file itself. It never guesses the source from an
absent sidecar, because a box night with a lost sidecar must read `absent`, not phone.

For a source without sidecars:

- Every sidecar row reads `not-applicable`, reason `source-writes-no-sidecars`. The table shows
  this state as neutral, never as a defect and never as clean.
- Each fact that a sidecar would change shows its BEFORE value only. The AFTER value reads
  `null`, reason `no-sidecar`. The node never copies the before value into the after cell.
- Coverage and absence come from the in-stream run-length detector (§∅), and the cell names that
  method. A run-length estimate is weaker than a box declaration, so its badge sits lower.
- Timing comes from the file's own two stamp columns when they exist. A phone export whose host
  column is the device time rounded has no second clock (`independent` false). The drift row
  then uses another device in the same night (§3d), or reads `null`, reason `no-time-reference`.
- The night summary names the source in its first cell, so a reader compares like with like.

The table rejects one proposed fact. Percent of full scale (%FS) describes a datasheet, not a
recording, and no device in the corpus publishes a full-scale accuracy. Drift belongs to the
clock, so the timing row and the Allan curve carry it, never an SD of the signal.

Rules for the Allan curve in the timing row:

- The input is the time error between two clocks, never the signal itself.
- The curve needs an evenly spaced series. A RUNS gap or a SEAMS step splits the series into
  segments, and the curve uses the longest segment. The row names that segment's span.
- Each point carries its term count `n`. A point with too few terms reads `null`, as
  `capture-host/allan.py` already does.
- The row shows the curve, never one number. The slope says whether more averaging helps.
- A stream whose `independent` flag is false has no second clock, so its curve reads `null`.

## 4 · Shape and placement

- The table has two views: a per-window strip (one cell per epoch) and a night summary row.
- The node renders the table above its first result card.
- Every cell carries an evidence badge through `MetricRegistry.badge()`.
- The export carries the table as a new field, `signalQuality`, beside `quality`. Old consumers
  ignore it, so the change is MINOR.
- A cell never shows `0` for an unmeasured fact (§∅).

## 5 · Cost

A shared helper that reaches more than one bundle is a spine change (§👥.3). It moves
`manifestHash` and `computeHash` on every carrier, and every corpus-backed fixture of those nodes
owes re-verification. The pilot therefore keeps the helper node-local in ECGDex. The helper moves
to a spine module only after a second node adopts it.

## 6 · Pilot — ECGDex

Assignee: decided on the agent board (`--kind decision`, 2026-11-14).

- [x] The ECGDex DSP emits `signalQuality` per channel with every fact in §3, from existing
      fields where they exist.
- [x] Each `null` cell carries a named reason. A gate asserts that no cell holds `0` over an
      absent fact.
- [x] The sidecar ledger lists every ECG-side sidecar in §3b with its state. A gate fails when
      a sidecar on disk reads `not-read` without a named reason.
- [x] Each fact that a sidecar changes shows its value before and after the sidecar applies.
- [x] The table shows the night drift against the best reference from §3d and names it. It
      also shows the per-window drift strip from raw residuals, and each step or spike with its instant (§3d).
- [x] The drift chart renders the divergence panel and the per-window rate panel, plus the
      Allan chart, with a badge on each series (§3d).
      *(`ECGUI.sqDriftPanels` draws the three series from the published facts and measures nothing of
      its own: the divergence panel reads `driftProfile.windows[].residFirstMs` (RAW residuals, per
      §3d), the rate panel reads `windows[].ppm` against the night value, and the Allan panel reads
      `hostAxis.stability.curve`. Each refusal prints the axis's OWN reason — no axis, the axis's
      `reason` when it refused, the rounded-stamp reason when `independent` is false, and an empty
      curve — so a panel never draws an absence as a flat line.)*
- [x] A Polar Sensor Logger ECG export renders the table with every sidecar row
      `not-applicable` and every AFTER cell `null`. A test covers this case.
      *(The DATA half reads the origin from the filename, because the two writers' ECG text is
      byte-identical, and under a vendor name all 25 ledger rows read `not-applicable` while the
      epoch cell's before and after are both named absences. The RENDER half now goes through the
      builder, because a cell the table drops is invisible to a leg that reads the object alone: the
      ledger count line reads `25 listed · 0 read · 25 not-applicable`, every drawn after value is a
      dash with its own reason, and no row claims a sidecar was read.)*
- [x] The render shows the table at the top of the existing Signal Quality section, above that
      section's first result card, with a badge in every cell.
      *(This box read "above the first result card" at creation. The owner's direction moved it: the
      table "surfaces in the existing Signal Quality section of ECGDex … Put the table at the top of
      that section" (agent board entry 6514), and the wording moved with the diff that built it. The
      two cards are `#sqTableCard` and `#sqDriftCard` in `ECGDex.src.html`, both inside
      `#qualitySection` and both above `#qualityCard`; a suite leg reads the three offsets in that
      order. Every row label, every channel cell and every ledger row carries a disc from
      `MetricRegistry.badge()` through the registry, and a leg resolves all 14 labels to a `measured`
      entry — because `badgeForLabel` FABRICATES an `experimental` disc for a label it cannot
      resolve, and that branch prints no warning.)*
- [x] The per-window strip aligns to the epochs that the HRV and staging code already use.
- [x] `tests/dex-tests.js` gains a group for the table over the committed ECGDex fixtures.
- [x] The ECGDex fixtures regenerate through `tools/regen-ecgdex-goldens.mjs`, and
      `tools/verify-fixtures.mjs` re-verifies them.
- [x] `npm run check` and `Dex-Test-Suite.html?full` pass.

## 7 · Rollout after the pilot

1. PpgDex, which has the most channels and a RUNS sidecar (DONE 2026-11-25). The node emits
   `signalQuality` over its optical and motion columns, each column holding the ten facts of §3,
   and its own 25-row §3b ledger. Four facts of the optical column stay absent under a named
   reason, because this node builds no drift walk and measures no mains ratio. The §3d drift
   panels stay out for the same reason: the node computes no drift profile at all.
2. MotionDex and OxyDex. OxyDex shows O2Ring drift against the host stamps on a box night, and
   against the H10 when the night holds one (§3d). OxyDex is DONE for the host reference (§7.6,
   2026-12-19). MotionDex is DONE (§7.7). The H10 gives no drift cell for
   one night (§7.10).
3. CPAPDex and GlucoDex, which do not carry `clock.js`, so their timing row reads `null`. GlucoDex is
   DONE (§7.8), and CPAPDex is DONE (§7.9).
4. The helper now lives in the spine module `sq-table.js` (DONE 2026-11-25). The move landed
   ahead of the adopter, because PpgDex holds no quality machinery yet. Its adoption is a unit
   of its own.
5. EEGDex (DONE 2026-11-29). The node emits `signalQuality` with ONE COLUMN PER CHANNEL LABEL
   the file carries, not one per channel it stages: it stages one EEG derivation per run, and a
   column for that derivation alone would hide the other electrodes that reached the node
   unread. Each unstaged column carries `not-applicable` on all ten facts, so the table drops
   the column and keeps its scope-card census. Five facts of the staged column draw: coverage,
   the epoch population, the flatline share, the rail census and the axis rate.
   - **The rail cell is a ROAD fact.** An EDF header declares `physMin` and `physMax` per
     signal, so the census counts the clip against a declared bound and the cell is measured —
     a measured 0 on a clean record. The raw-frame road declares no range, so the same cell is
     `not-applicable` under the #9467 ACC-rail rule, and it names the missing declaration
     rather than a missing signal.
   - **The axis-rate cell is `failed`, not `not-applicable`, on the EDF road.** The input is
     present and the measurement cannot be made, which is the ruling's second row, so the card
     draws and carries its reason.
   - **The §3b ledger is EMPTY, and the table says why.** `tools/sidecar-census.mjs` declares no
     RUNS row and no SEAMS row for an EEG stream, so this node has no validity companion to read
     and none to miss.
   - The §3d drift panels stay out, as they do for PpgDex: this node builds no drift profile, so
     `eegdex-render.js` passes no `lineChart` and the factory's refusal is a named throw.
   - EEGDex is the first adopter whose column names and units come out of a FILE rather than out
     of the repo, so `sq-table.js` now escapes both through `dex-escape.js`.
6. OxyDex (DONE 2026-12-19). Each night panel draws the table above its
   first result, and a rich export carries `signalQuality` on each night. Three columns: SpO₂,
   pulse rate and motion.
   - **The drift cell reads the ring clock log.** Each `read` row is one anchor for
     `DexClock.hostAxis`, and the anchors start after the last clock set. With 21 reads or fewer
     the axis median covers the whole series, so the cell is `failed` and gives the count. A night
     whose reads hold one offset is `failed` too. The resolution of the log is its bound.
   - Measured on the 20 newest ring clock logs of the box over 1 kB: 14 gave a rate and 6 refused.
     The rates ran from 0.0 to -75.7 ppm. **On all 14 the uncertainty was larger than the rate**, so
     the log bounds the drift and does not yet size it. The log states its offset to 0.1 s. The
     second-edge read of §3d is what would size it. The box sets the clock once more at session
     end, so a clock set with no read after it opens no new stretch.
   - **A constant SpO₂ stretch is no fault by itself.** A healthy sleeper holds one value for more
     than ten minutes. The flatline cell counts a stretch only when the pulse holds one value too,
     and it counts the other plateaus beside the share.
   - Rail, SNR and mains are `not-applicable`: 100 % is a legal SpO₂ value, and a derived number
     has no signal band. A night from an export holds no samples, so the card prints that reason.

7. MotionDex (DONE 2026-12-19). The table stands above the key metrics, and a rich export carries
   `signalQuality`. Four columns: the armband accelerometer, the chest accelerometer, the gyroscope
   and the magnetometer.
   - **The rate cell reads `DexClock.hostAxis` on the two stamps of each row.** The older app files
     in the corpus derive one stamp from the other, so the cell is `failed` there and says so.
   - **The flatline cell counts a run of one second or more** in which x, y and z all hold one value.
     A run on a single axis is no fault, because a still sensor repeats a value.
   - Rail, reference, SNR and mains are `not-applicable`, each with its reason. No declared range of
     an accelerometer stream reaches this node, and the armband and the chest move apart.
   - A review session starts from an export and holds no samples, so the page prints that reason.
8. GlucoDex (DONE 2026-12-19). The table stands above the key metrics, and a rich export carries
   `signalQuality`. One column, the glucose sensor, describes the wear as the file held it.
   - **A clock seam refuses the coverage cell.** When the stated zone offset changes inside the file,
     the envelope is not one continuous stretch. A gap does not refuse it: the share carries the loss.
   - **The flatline cell counts a run of one value that lasts two hours or more.** On one real 28-day
     wear, the longest steady run was 80 minutes. One wear is a thin basis, so the cell prints its
     limit. A reading at the bound of the export leaves this count, because the rail cell holds it.
   - Six facts are `not-applicable`: the node score, the axis rate, the drift, the reference, SNR and
     mains. One clock and one sensor reach this node, and glucose has no signal band.
9. CPAPDex (DONE 2026-12-19). The table stands above the key metrics, and a rich export carries
   `signalQuality`. Six columns describe the channels of the machine: the airflow, the mask pressure,
   the delivered pressure, the leak, and the blood oxygen and pulse of the oximeter.
   - **The coverage cell divides by the time the file declares.** A truncated file shows its loss. A
     file that allows time between two records (`EDF+D`) refuses the share by name.
   - **An oximeter that nobody wore reads a measured 0 %.** The machine wrote the channel and filled
     it with a placeholder, so the channel is present and holds no reading.
   - **The airflow and the mask pressure alone carry a flatline limit: 2 s and 5 s.** On 79 real
     sessions of one machine, the longest steady runs were 0.8 s and 2.3 s. One machine and one user
     is a thin basis, so the cell carries its limit. The other channels hold a legal constant value.
   - The rail cell counts samples at the range that the file declares. The airflow alone counts the
     lower bound, because 0 is a legal leak and a legal pressure.
   - The node score is the seal score of the mask, and it stands on the leak column alone.
   - The axis rate, the drift, the reference, SNR and mains are `not-applicable`, each with its reason.
     The ledger names one sidecar, the clock offset of the machine.

10. The H10 as a drift reference for the ring (MEASURED 2026-12-19, a negative result). §3d names
    the heart rate of the H10 as the last reference for the ring. The method compares the 1 Hz pulse of the
    ring's stored record with the ECG heart rate, window by window, and reads the drift of the lag.
    - **The criterion came first.** The reference resolves a night when two standard errors of the
      rate are 24 ppm or less, because the ring's real-time clock runs about 24 ppm fast. The median
      over the nights had to pass.
    - **It does not pass.** The median over 85 nights is 35.9 ppm, and 29 nights are at 24 ppm or less. So
      the table takes no drift cell from the H10. The spread between nights also shows that the
      standard error reads about 1.5 times too small.
    - **The pooled rate is still useful.** The stored record keeps host time: −1.7 ppm, 95 % interval
      −7.5 to +4.5. On the nights that hold a clock log, the ring's real-time clock does not. `WEARABLE-DRIFT-DIRECT-2026-08-02-BRIEF`
      §9.5 holds the method, the controls and the paired comparison.
    - **So the drift cell of OxyDex describes the ring's real-time clock.** It is no rate for the
      grid of the SpO₂ samples.

## 8 · Open questions

- Does the ring's real-time clock share an oscillator with its 125 Hz sample stream? The
  second-edge read (§3d) can answer it, by comparing the two rates over one night. One part is
  known: the 1 Hz stored record and the real-time clock run at different rates (§7.10).
  **Correction, 2026-12-23 (Heron): one night cannot answer it.** The true nominal rate of the stream is not
  known, so a difference between the two rates of one night says nothing about the oscillator. Two rates that
  move together over many nights would point to one oscillator. The test needs the change from night to night,
  and that change must be larger than the band of the clock read (10 to 16 ppm for one night, in simulation).
  Nobody has run it.

- Which band edges define in-band SNR for each channel type? The pilot states ECG edges before
  it measures, as a pre-stated criterion.
- Does the per-window strip use the node's epoch or a fixed 30 s grid? The Combinator needs one
  grid across nodes.
  **Answered, checked 2026-12-26 (Plover).** The strip uses the epoch of the node (the ticked item above).
  The Combinator has its own grid of five minutes of the wall clock: `WIN_MS` in `tools/combinator.mjs`,
  and §6 of `COMBINATOR-2026-11-14-BRIEF.md`.
