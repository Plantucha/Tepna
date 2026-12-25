<!--
  RADIO-DELAY-FLOOR-2026-11-03-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
  Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
  project root, or http://www.apache.org/licenses/LICENSE-2.0
-->
**Status:** DONE — 2026-12-25 (the floor map is BUILT and it holds. §5d measures the delay from R peak to pulse foot over the archive, and it holds between nights. §5f adds the hour rule, which it meets, and §5g shows that the index axis of the ECG loses it. §5h puts the floor band into `radio-clock.js`, and §5i measures the absolute level from shared movement. §5j holds the result of the first nights from 2026-12-20 on: PASS, on four units. §5a to §5c hold the earlier measurements.) · **Created:** 2026-11-03

# The radio delay has a floor, and the band reads its tail

## 1 · The row

Ledger row `2026-11-02-the-radio-band-reads-the-delay-spread-and-discards-its-floor` logs it against
`radio-clock.js`, and that row closes to this brief. The brief claims no `**Residue:**` field of its
own: check8g holds a claim to a row whose SOURCE is the brief, and this row's source is the module.

> **Night labels are ordinals, not dates (de-dated 2026-12-01).** Nights 1 to 3 are the nights this
> brief names, in capture order. The ordinals are local to this brief. A night here is one of the owner's
> own sleep recordings, and the owner ruled on 2026-09-24 that per-night values stay off the public repo.
> Run dates, decision dates, residue keys and brief filenames keep their dates.

`radio-clock.js` §4 bands an axis on `spreadMs`, the half-IQR of the residual about the width-21
running median. Wren's box-local read of the six Polar sidecars (nights 1 to 3, one connection
per device per night) measured the other edge of the same residual:

| stream | floor MAD | bulk IQR | worst 5-min window |
|---|---|---|---|
| H10 ECG | 2.2 ms | 32 ms | 6.9–12.4 ms |
| H10 ACC | 0.6 ms | 25 ms | — |
| Verity PPG | 9.3 ms | 180 ms | 37–40 ms |
| Verity ACC | 10.5 ms | 205 ms | — |

A frame waits in the device buffer and then for a connection event, so the delay carries a hard
minimum and a long upper tail. The band measures the tail. On the Verity it rejects an axis whose
floor holds to 9 ms.

## 2 · What this unit built

`anchorFloor(anchors, correctionAt, opts)` reads the floor of the SAME residual the spine publishes:
`hostMs − devMs − correctionAt(devMs)`, minimum and maximum per 5-min host window
(`CK_RADIO_FLOOR_WIN_MS`), medians and MADs over those windows, against a full IQR of the bulk. The
row quoted full IQRs, so this one does too — `stackJitterMs` is a HALF-IQR, and a reader comparing
the two straight would halve the tail. Every accepted axis carries it as `floor`; all six refusals
carry `floor: null`.

## 3 · What the measurement refuted

🔴 **A sharp floor is not a one-sided delay.** The obvious remedy — band the axis on `floorMadMs` —
dies on a control. At 300 anchors per window a symmetric ±32 ms plant reads `floorOverBulk` 0.0955
against the one-sided 8/180 ms plant's 0.2916. The symmetric shape reads SHARPER. Any distribution
bounded below reads a sharp floor, so the statistic cannot carry the decision.

What separates the two shapes is `asymmetry` — the upper excursion over the lower one — and it
separates them at both cadences with no overlap: 2.486 and 2.191 one-sided against 0.898 and 0.961
symmetric.

🔴 **`floorMadMs` is an extreme-value statistic.** One shape reads 0.2916 at 300 anchors per window
and 0.0450 at 1500. The floor did not sharpen; the sampling did. So `anchorsPerWindow` rides beside
it, and a reader comparing two streams' floors owes that count the way §7 owes an anchor count
beside a `ppm`. `asymmetry` carries no such debt.

🔴 **One anchor in a window is its own minimum and its own maximum.** Over such a population the
floor series, the ceiling series and the bulk are one series, so `floorMadMs` would report the bulk
scatter under the floor's name. The function refuses there by name and keeps `usedWindows` and
`anchorsPerWindow` real, because those two counts say how to fix it.

## 4 · What the band still does

Nothing changed. `anchorFloor` annotates (§∅: reduced coverage annotates, a discontinuity refuses).
A stream rejected over the 50 ms bound keeps its rejection while its floor sits at 9 % of its
spread, and the suite pins that leg. Moving the band needs §5.

## 5 · The decisive test, and why it is not here

The row states it: **PAT on the floor-mapped axis, stable between nights.** A per-connection floor
would convert the per-connection BLE offset (`PAT-PACKET-ARRIVAL`, −867…+1321 ms between nights)
into a per-model constant that one calibration removes. That claim needs the beat path and the
box-local sidecars.

🔴 **CORRECTED 2026-11-04 (Heron, rig measurement): the paragraph below measured a symlink, not a
corpus.** `find uploads/ -name '*RADIOCLOCK*'` returns 0, and `find -L uploads/ -name '*RADIOCLOCK*'`
returns 11 over the same tree. `uploads/vigil-archive` is a symlink to `/mnt/nas/vigil-archive`, and a
plain `find` never follows one. `docs/CORPUS-LOCATIONS.md` records that link under my own 2026-11-01
decision, and its table already names `/mnt/nas/vigil-archive/captures` canonical for a rig reader. The
eleven sidecars cover nights 1, 2 and 3, and each one reached the rig before
2026-11-03, the date this brief carries. So §5 needs no box session. A rig session reads the archive
directly, and the arm keeps only its real cost: the beat path over three nights.

For the record, the sentence this correction withdraws: "The rig holds no `*RADIOCLOCK*` file (`find`
over `uploads/` returns 0, and `DEX_UPLOADS` is unset), so the arm belongs to a session on the capture
box." The `DEX_UPLOADS` half stays true and never mattered: the tools fall back to the primary
checkout's `uploads/`, which is where the symlink sits.

### 5a · Measured 2026-11-04 (Heron, rig over the NAS archive): the floor's anchor is the controller clock

The sidecar carries **three** clocks, and the published floor pairs two of them:

| column | clock |
|---|---|
| `last_sensor_ns` | the device's own PMD clock |
| `anchor_us` | the BLE **controller** clock, a counter whose epoch survives no controller reset |
| `acl_rx_ns` | the **host** clock, a `CLOCK_REALTIME` nanosecond stamp |

`radioclock.py` says so itself: `anchor_us` is "a controller counter", and `OffsetEstimator` keeps the
controller-to-host offset as a running median. The published floor reads `anchor_us − last_sensor_ns`,
so it measures the device against the CONTROLLER. `DexClock.hostAxis` anchors on the host stamp
(CLAUDE.md §🔒.7), so a floor map built on the controller carries the controller-to-host divergence
straight into the node's axis.

I ran the row's own method over the archived nights — floor per five-minute window, Theil-Sen through
the window minima with pairs at least twenty minutes apart, MAD about that line — on all three pairs.
Each line spans about seven hours over seventy or more windows.

**The published pair, device against controller:**

| night | Verity floor MAD | H10 floor MAD | Verity rate | H10 rate |
|---|---|---|---|---|
| night 1 | 8.26 · 10.18 ms | 2.58 · 1.26 ms | 359 ms/h | 386 ms/h |
| night 2 | 68.73 · 76.47 ms | 70.04 · 71.84 ms | 415 ms/h | 452 ms/h |
| night 3 | 9.70 · 12.49 ms | 0.88 · 3.18 ms | 357 ms/h | 384 ms/h |

**The control, controller against host — no device clock enters it:**

| night | rate | MAD |
|---|---|---|
| night 1 | 457.5 · 457.7 ms/h | 0.49 · 1.89 ms |
| night 2 | 531.6 · 539.1 ms/h | 82.41 · 92.26 ms |
| night 3 | 457.1 · 457.9 ms/h | 0.58 · 2.27 ms |

**The axis pair, device against host:**

| night | Verity | H10 |
|---|---|---|
| night 1 | −98.5 ms/h · MAD 2.91 · 7.38 ms | −71.3 ms/h · MAD 1.62 · 0.72 ms |
| night 2 | −118.0 ms/h · MAD 29.16 · 30.33 ms | −79.1 ms/h · MAD 13.54 · 4.18 ms |
| night 3 | −97.7 ms/h · MAD 3.08 · 10.37 ms | −72.7 ms/h · MAD 0.73 · 1.48 ms |

What the three tables say together:

1. 🔴 **The night that looks worst on the published pair holds no device fact.** The control carries no
   device clock, and on night 2 its MAD runs about forty times the other two nights. Both devices
   share one host and one controller, so two independent device crystals cannot inflate in step.
2. 🔴 **The controller is the degraded element.** The axis pair stayed far tighter on that same night,
   and the controller sits inside the degraded pair and outside the tighter one.
3. **On the axis pair each device keeps its own rate across nights** — the Verity near −98 ms/h, the
   H10 near −72 ms/h. On the published pair the same two rates move by about a sixth between nights.
4. **So the floor map belongs on the host stamp.** Anchoring it there drops the controller term, and
   the host stamp is the one the node's axis already reads.
5. ⚠️ **Every archived sidecar carries the nine-column header.** `device_clock` and `anchor_epoch`
   landed on 2026-11-02 (#4267, #4272), after these nights ended. A reader of this corpus cannot cut
   the axis at a link establishment by column, so it must infer a seam from `conn_handle` and from
   gaps in `anchor_us`. The night 3 files show two handles per device, which is a reconnect; the
   other two nights show one each.

A session scratchpad holds the streaming script that measured this, so the result is a measurement and
not a shipped tool. The port belongs with the beat half, which still owes the PAT comparison.

### 5b · Measured 2026-11-04 (Heron, rig over the NAS archive): the beat half reads UNDERPOWERED at one pair

§5a's scratchpad script now ships as `tools/pat-floor-offset.mjs`. It streams each night's sidecars,
folds the delay floor per five-minute window, fits Theil-Sen through the window minima with pairs at
least twenty minutes apart, and emits one `tepna.verdict/1` object. It anchors the axis on `acl_rx_ns`,
reads the civil stamp only as a cross-check, and names a refusal for every connection it drops. It
carries 23 selftests and a `--verdict-sample` leg, and `tools/verdict-adoption.json` adopts it.

**The floor map, device against host, on a night-wide `acl_rx_ns` axis:**

| night | Verity rate · MAD | H10 rate · MAD | PPG−ECG offset | drift over the overlap |
|---|---|---|---|---|
| night 1 | −98.67 ms/h · 3.25 ms | −71.43 ms/h · 1.40 ms | 522.74 ms over 7.83 h | −213.41 ms |
| night 2 | −101.76 ms/h · 6.48 ms | −72.83 ms/h · 1.23 ms | 1151.83 ms over 8.00 h | −231.38 ms |
| night 3 | −100.03 · −98.02 ms/h | −73.94 · −73.15 ms/h | 1572.57 · 1644.98 ms | −159.55 · −150.02 ms |

Night 3 reconnected, so each device holds two lines there, and two of its four cross pairs refuse
over zero overlap. The floor sharpens the inter-device offset to 1.2 to 6.5 ms of MAD, and each device
keeps its own rate across all three nights. That is the clock half, and it holds.

The row's own target is the between-nights spread. On the floor-mapped axis the PPG−ECG offset
spans 522.74 to 1644.98 ms over the three nights, a 1122 ms spread against the 2188 ms of the
−867…+1321 ms it would replace. **So the floor map halves that spread and leaves no constant.**

The run names its own denominator. It reports 103 nights offered under the archive root and three
folded here, beside a `corpus-population` verdict that reads PASS for movement across the read.

**The beat offsets**, from `node tools/pat-host-offset.mjs --scan --json` grouped per night:

| night | median beat offset | median RR | scored windows | within-night spread |
|---|---|---|---|---|
| night 1 | 577 ms | 1030 ms | 3 | 270 ms |
| night 2 | 200 ms | 1154 ms | 4 | 374 ms |

The pick rule behind both rows is the peak-count argmax. The run above scored each PPG channel by
peak count and took the argmax as the consensus reference. `tools/pat-host-offset.mjs` reads the
shipped `snr-pick-guarded` rule since 2026-11-23, so a re-run can name another channel. Six archive
nights measured that change: the pick moved on 4 of 5 scored streams. Nine of twelve shared windows
moved a number.

The rig corpus copy holds none of the three nights this table covers. So nobody re-ran them. A
reader must not hold a fresh run against these two rows.

**The agreement test** compares the two. Between those two nights the floor offset moved 629.09 ms and
the beat offset moved −377 ms modulo an RR of 1092 ms, so the two disagree by −86.0 ms. Board note
#3332 posted the criterion before this data existed: a median absolute disagreement at or under 90 ms,
over four or more night pairs, and fewer than four pairs reads UNDERPOWERED. One pair survives, so the
figure sits inside the tolerance and decides nothing:

```json
{
  "schema": "tepna.verdict/1",
  "gate": "pat-floor-offset",
  "status": "UNDERPOWERED",
  "scope": "internal",
  "population": {
    "checked": 1,
    "eligible": 3,
    "excluded": 2
  },
  "criterion": {
    "name": "floor_beat_disagreement_median_abs",
    "threshold": 90,
    "unit": "ms",
    "direction": "lte"
  },
  "result": {
    "medianAbsDisagreementMs": 86.01545614749193,
    "pairs": [
      {
        "pair": "night 1/night 2",
        "floorMoveMs": 629.0886698290706,
        "beatMoveMs": -376.7177734375,
        "rrMs": 1091.8218994140625,
        "disagreementMs": -86.01545614749193
      }
    ],
    "excludedPairs": [
      {
        "pair": "night 1/night 3",
        "reason": "no beat offset"
      },
      {
        "pair": "night 2/night 3",
        "reason": "no beat offset"
      }
    ]
  },
  "evidence": [
    "tools/pat-floor-offset.mjs",
    "~/Tepna/uploads/vigil-archive/captures",
    "<scratchpad>/beats265.json"
  ],
  "reason": "1 pair(s) against a floor of 4; the median disagreement reads 86.0 ms and decides nothing",
  "producedBy": {
    "tool": "tools/pat-floor-offset.mjs",
    "commit": "3ae4c73fb"
  },
  "at": "2026-11-04T12:08:08Z"
}
```

The object's two local evidence paths read as `~/…` and `<scratchpad>/…` above, because a tracked file
carries no absolute home path. The beat input is a scratchpad artefact of the scan command named
above, so a re-run regenerates it.

Two facts hold the figure short of a decision:

1. **The beat path gives nothing for night 3**, so both pairs that would reach four refuse by name.
   That night's ECG scan stops at a recorded clock seam, four of its PPG streams parse zero samples,
   and three of those hold zero bytes.
2. 🔴 **The within-night beat spread dwarfs the criterion.** The scored windows of one night spread
   270 to 374 ms around their own median, against a 90 ms bound between nights. So an agreement inside
   90 ms over one pair is weaker evidence than the number looks.

#### Two clocks of one night, one hour apart: the DST fall-back

I chased a 16 ms/h disagreement between the port and the scratchpad script, and it was neither
implementation. The night 2 session ran 22:40 to 05:44 and crossed the host zone's DST fall-back.
**The sidecar's civil column rewinds an hour there, and the sample streams of the same session do
not.** The two paths render one instant differently by construction:

| path | what stamps the civil column | behaviour at the fall-back |
|---|---|---|
| the sidecar | `radioclock.phone_ts` renders `acl_rx_ns` in the host's local zone | rewinds 3600 s |
| a sample stream | `capture._now()`, which absorbs a DST relabelling (#96f981452, 2026-07-18) | stays monotonic |

Both behaviours are the ones their own code documents. Measured over that night's archive:

| reading | value |
|---|---|
| the sidecar's step | `2026-11-01T01:59:59.436` → `2026-11-01T01:00:01.686` |
| `d_civil` across it | −3597.7 s |
| `d_acl` across the same two rows | +2.25 s |
| sidecar rows whose civil-against-`acl` skew moved | 62684 of 105694 (59.3 %) |
| extreme skew | −3600.0 s |
| backward steps in `acl_rx_ns` | 0 |
| real rewinds in the three sample streams | 0 over 3780597, 1598560 and 3610606 rows |
| the session's last stamp, sample stream against sidecar | `06:44` against `05:44` |

🔴 **So a reader joining a sample stream to a sidecar by civil stamp misaligns that night's tail by
3600 s.** The archived nine-column sidecar carries no absorbed-shift column, so the hour stays
irrecoverable from the civil stamp alone. It stays recoverable from `acl_rx_ns`, which sits in the
same row, and from the device counter.

The rate figure says what the choice of axis costs. Fitted against the civil stamp, that night's
Verity floor reads **−118.23 ms/h with a MAD of 28.15 ms**; fitted against `acl_rx_ns`, the same bytes
read **−101.76 ms/h with a MAD of 6.48 ms**. §5a's axis-pair table quotes the first pair of numbers for
night 2, and this measurement supersedes that row. A 16 ms/h error sat in the one figure whose
whole purpose names a per-device rate.

Two consequences beyond this brief:

- 🔴 The Clock Contract's overnight check — 22:00→06:00 as about 8 h monotonic — passes on the sample
  stream and fails on the sidecar, for one night a year.
- The remedy belongs to the collector, which can write the absorbed shift beside the stamp. Correcting
  the archived bytes is out: captured bytes stay immutable.

**What §5 still owes:** three more night pairs. The clock half holds and the agreement test runs, so
the arm is now a corpus question and not a method question. A band decision waits on four pairs.

### 5c · Fixed 2026-11-04 (Heron): the sidecar now writes in ONE offset frame, and the archive does not

§5b measured the disagreement; `radioclock.run` now anchors a `localstamp.CivilFrame` on the first row
of EACH FILE and renders every stamp of that file in that offset. (One frame per RUN shipped first, and
this service runs for days: every night after a transition then read an hour out until a restart. Tern
batch 44 K4, board #11266, made it one frame per file.) A fall-back night therefore counts on past `02:00` instead of
repeating `01:00`, which is the discipline `capture._now()` already keeps for the sample streams
(`capture.py` §A1 rule 1). The run telemetry carries `civil_frame`, so a night that crossed a
transition names the frame and the row count instead of reframing its rows in silence. Invariant 1 holds:
this process still reads nothing from `capture.py`.

🔴 **THE ARCHIVE KEEPS THE DEFECT, BY DESIGN.** Captured bytes are immutable, so every sidecar written
before this change still rewinds 3600 s at the night 3 seam. `localstamp.LocalStampResolver`
recovers the right INSTANT for those rows by continuity, which is enough for a reader of the sidecar
alone. It is NOT enough for a join: that session's sample stamps sit in the pre-seam offset, so a
reader pairing the two files by civil label misaligns the post-seam tail by one hour. Treat that one
night's sample stamps as EDT labels, and take the pairing from the device counters.

### 5d · Decided 2026-12-19 (Heron): on the floor axis the delay from R peak to pulse foot is steady between nights

**The delay moves by a median of 8 ms between nights. The device counters moved by 2593 ms over the
same nights.** The archive now holds 46 nights with a radio sidecar, an H10 ECG and a Verity PPG.

**§5b asked the wrong pair of numbers.** Its floor offset is a difference of two device counters. Its
beat offset comes from `pat-host-offset`, which starts each stream at its first host stamp, so the
counters cancel out of it. The two numbers live in two frames. Their agreement could not judge the
floor, and a larger corpus could not repair that. `pat-floor-offset --beats` now reads `UNKNOWN` over
captures and names this reason.

**A second fault sat beside it.** The box starts a new sidecar each civil day, and a night crosses
midnight. A reader of one folder gets the hours of two different nights. The new tool joins the folder
of the next day.

**The new test puts the beats themselves on the floor axis.** `tools/pat-floor-delay.mjs` maps each R
peak and each foot through the floor line of its own stream, and reads foot minus R. It chooses the
beat that fits by spread alone, and it never looks at the delay to choose. Board entry 17380 held both
criteria before the run.

| figure, pooled over 47 connection pairs, 46 nights, 327 h | floor axis | first-stamp axis |
|---|---|---|
| median absolute difference between pairs | **8.0 ms** | — |
| median delay, R to foot | 311.6 ms | — |
| range of the delay | 291 to 335 ms | 324 to 647 ms |
| MAD between units (45 units with both axes) | 5.8 ms | 39.0 ms |
| MAD between beats inside one unit, median | 7.7 ms | — |

- **Criterion 1 passes:** 8.0 ms against the 90 ms limit, over 47 units against a floor of 4.
- **Criterion 2 passes:** the floor axis narrows the MAD by 33.2 ms (95 % 12.4 to 49.2).
- **No unit left the count.** Each of the 47 resolved its beat, with a median margin of 5.8 over the
  next best beat against a limit of 1.3.
- **The delay does not follow the counters:** r = -0.03 between the counter offset and the delay. The
  counter offset itself ran from -694 to +1899 ms.

So the floor turns the offset of each connection into a figure that PAT can use. That offset is the
blocker `PAT-PACKET-ARRIVAL` §1 names, and its target was about 10 ms.

**What this does not say:**

- The level of 312 ms holds an unknown constant. Each device has a shortest delay above zero, and the
  difference of the two sits inside every figure here. So a change between nights means something, and the level
  does not.
- One sleeper, one pair of devices and one capture box gave all of it.
- A steady delay is not yet a vascular measure. §5e compares it with the RR interval. Nobody has
  compared it with posture or blood pressure.

**The band this earns.** The band of `radio-clock.js` reads the tail of the delay, so it rejects an axis
that this test shows is good. A floor band can stand beside it. I pre-state its rule here, for nights
from 2026-12-20 on: a stream is fit for a beat comparison between nights when its floor line spans
30 min or more and its MAD is 10 ms or less. Over this archive the largest line MAD was 7.2 ms, so no
night here can test the rejection side.

### 5e · The delay follows the heart, inside a night and between nights (2026-12-19, Heron)

Board entry 17382 held three criteria before the run. The same tool reads them, over the same 47
connection pairs. It cuts each pair in 5-min bins of 100 beats or more. A bin holds the median delay
and the median RR interval, and the corpus gives 3923 bins.

| claim | figure | limit | verdict |
|---|---|---|---|
| A · the delay holds inside a night, second half against first half | median absolute difference 6.9 ms | 10 ms | PASS |
| B · inside a pair the delay follows RR | positive in 41 of 47 pairs, median rho 0.34, p = 1.8e-7 | p < 0.01 | PASS |
| C · between pairs the delay follows RR | rho 0.52, p = 0.0002 by permutation | p < 0.01 | PASS |

- **A against the older axis:** `PAT-RELATIVE-REFRAME` measured 43.8 ms for the same statistic. The
  signed median here is -0.8 ms, so the halves show no common drift.
- **The slope of B:** the delay grows by 7.2 ms for each 100 ms of RR (quartiles 4.4 to 10.6).
- **The control of B:** the RR series moves in a circle by a random lag. The median rho then stays
  between -0.15 and 0.09 in 200 draws, and no draw reaches 0.34.

**The old test of §5b, over the larger corpus, reads 263.8 ms against its limit of 90 ms.** It used 820
of 1081 night pairs, and the other 261 hold no usable offset. That figure judges nothing. §5d says why:
the two offsets live in two frames.

**What §5e does not say:**

- The delay starts at the R peak, so it holds the time before the heart ejects blood. A change of that
  time and a change in the artery look the same here.
- The foot detector reads the shape of the pulse. A shape that changes with heart rate can move the foot.
- Both series come from the same sleeper and the same two devices. The result says nothing about blood pressure.

### 5f · Hour by hour, the delay meets the rule that the beat-free anchor failed (2026-12-19, Heron)

Board entry 17389 held this rule before the run. It is the rule of `PAT-NO-VALID-ANCHOR` §10: a night
passes when most of its hours hold an IQR of 60 ms or less. An hour needs 600 beats, and the tool drops
no outlier beat. PASS needs a lower 95 % Wilson bound above 0.5 over 20 nights or more.

| foot | nights that pass | hours at 60 ms or less | median IQR of an hour |
|---|---|---|---|
| the foot of the beat | **46 of 46** (lower bound 0.92) | 364 of 364 | 11.3 ms |
| control: the foot 37 beats later | 0 of 46 | 0 of 364 | 1810 ms |

- **What places the streams:** the radio floor alone. No beat enters the two floor lines.
- **What the beats do decide:** which whole beat a foot belongs to. The tool picks it by spread, so the
  steady hours prove a steady delay and not the beat number.
- **The comparison with §10 is loose.** Its 38 nights are 25 phone nights and 13 box nights. These 46 are
  box nights with a radio sidecar. The phone tree holds no sidecar, so this rule cannot run there.
- **The level needs §5i.** §10 also asks for a plausible level. The delay here holds the difference of
  the two device floors, and §5i measures that constant.

### 5g · The index axis of the ECG loses the delay that the counter axis holds (2026-12-19, Heron)

Five PAT tools started on `--ecg-axis linear` at the time of this run. That axis times an R peak as `t0 + i/fs`, with one rate
for the whole file. Board entries 17428 and 17430 held two criteria before the run. Both arms take the
same peaks and the same feet, and both stand on the floor axis.

| over 46 nights, 364 h | index axis | counter axis |
|---|---|---|
| nights that pass the hour rule of §5f | 6 | 46 |
| nights where no beat shift stands clear | 35 | 0 |
| hours at an IQR of 60 ms or less | 121 | 364 |
| median IQR of an hour | 91.1 ms | 11.3 ms |

- **Criterion 1, paired by night: PASS.** The index axis widens the median hour IQR by 81 ms, and the
  95 % interval runs from 58 to 99 ms. It is wider on each of the 46 nights.
- **Criterion 2: PASS.** The counter axis passes on 46 nights and the index axis on 6.
- **The size of the error:** inside one night the index time walks away from the counter by a median of
  554 ms, and by 1799 ms at most.

**What it means for older figures.** A PAT figure from a box night on the index axis carries this walk. A
night that failed there did not show that the delay is unsteady. This run covers no phone night.

**The default of those five tools is `counter` since 2026-12-19.** The owner ruled on this table.
`PAT-AXIS-FLIP-BAR-2026-12-11-BRIEF.md` §4 carries the ruling.

### 5h · The floor band stands in `radio-clock.js` (2026-12-19, Heron)

`DexRadio.radioAxis` now gives `floorBand` beside the tail band, on every answer. The band reads the host
receive stamp of each row minus its device stamp. That is the axis pair of §5a, and no controller
counter enters it.

**The two bands answer two questions.** The tail band asks if the controller anchors are a second clock.
The floor band asks if the fastest frames of each window hold a line. Over the archive of 49 nights, the
tail band rejects 55 of the 106 ECG and PPG streams. The floor of 46 of those 55 is fit.

| over 49 archived nights | streams | floor is fit | tail band rejects |
|---|---|---|---|
| H10 ECG | 53 | 49 | 5 |
| Verity PPG | 53 | 48 | 50 |

**One fit, one place.** `tools/pat-floor-offset.mjs` now reads the fit, its limits and its split at an
empty window from the module. Its report is byte-identical on all 49 nights before and after that move.

⚠️ **The scatter limit has rejected nothing yet.** The archive gives 180 lines, and 175 of them are fit.
The other 5 are shorter than 30 min. So this archive shows that fit lines work, and it cannot show
what a line over 10 ms does to the delay.

`tools/pat-floor-delay.mjs` carries the judge. The board held its criterion on 2026-12-19 (entry 17447),
before the first of its nights. The judge prints the spread of the unfit units and does not judge it.

### 5i · Movement that both devices record gives the absolute level (2026-12-19, Heron)

The delay of §5d holds one unknown constant: the difference K of the two device floors. Each device stamps
its accelerometer, its ECG and its PPG on one counter. So each floor line also carries the movement of
its own device, and the lag between the chest movement and the arm movement is K. No beat enters K.

`tools/pat-movement-level.mjs` measures it. Three nights tuned the method, and the judged run leaves them
out. The board held five criteria before anyone read a result of the judged nights (entry 17451).

| criterion | limit | measured |
|---|---|---|
| half width of the 95 % interval of K | 25 ms | 6.9 ms |
| peak of the mean correlation, against an arm moved by 60 s | higher | 0.356 against 0.011 |
| K when the arm leads, against K when the chest leads | 25 ms apart | −8.8 ms against −11.9 ms |
| K in a wider and in a narrower band | 25 ms apart | −2.2 ms and −6.6 ms |
| the pulse delay minus K | 100 to 400 ms, one beat shift | 322.7 ms |

- **K is −11.9 ms**, with a 95 % interval from −19.1 to −5.4 ms, over 4547 movements of 43 nights.
- **The level is 322.7 ms**, from 316.1 to 329.9 ms. It is 310.8 ms on the floor axis, minus K.
- **The beat number is now settled.** §5f chose the beat by its spread. At the true level, the next foot
  falls outside the possible range on either side.
- **K shows no movement between nights that this method can see.** Single units scatter by 12.9 ms (MAD),
  and two halves of one unit differ by 27.5 ms.

**What the level contains.** It runs from the R peak that `ECGDSP` marks to the foot that `PPGDSP` marks.
Three terms stay inside it, and this run cannot separate them:

- the time from chest movement to arm movement, if one part of the body always moves first;
- a filter delay that differs between two sensors of one device;
- the marking delay of the two detectors.

**Two builds of the method agree inside the interval.** The scout script that met the criteria first gave
K = −14.8 ms. The tool starts its search for the next movement at another second, so it keeps other
movements. It gives −11.9 ms, and this table holds the figures of the tool.

⚠️ **One movement places nothing, and one night places K to about 20 ms.** The figure is a pooled one. A
night keeps its steady floor delay, and the pooled K then gives its level.

### 5j · The first nights from 2026-12-20 on meet the band (2026-12-25, Heron)

The owner allowed one read of these nights. It ran one time, on main at `dabbdbd91`, with the band and the
criterion of §5h and no change to either. The verdict `pat-floor-band` reads **PASS**.

| from 2026-12-20 on | count |
|---|---|
| nights in the read | 6 |
| nights with no pair of ECG and PPG captures | 3 |
| units that the rule can judge | 4 |
| units that are fit, with a delay | 4 |
| units that are unfit | 0 |

Three facts limit this result, and each text that uses it must state them:

- **Four units is the least count that the rule accepts.** The result has no reserve.
- **The four units come from three nights at most.** They are not four separate nights.
- **One of the four units was not new.** An earlier run (board entry 18329) already saw one unit of the
  first night, with older beat detectors. So at most three units are new.

The result supports the band on these units. It does not show how the band behaves on other nights. No unit
was unfit, so the read also gives no information about the scatter limit. A larger read needs a new word
of the owner.

### Acceptance

- [x] The floor of the published residual reads as a statistic beside the band, never as a band input.
- [x] A symmetric control stands beside the one-sided plant, and the suite states which statistic
      separates them.
- [x] `anchorsPerWindow` ships beside `floorMadMs`, and a leg pins the sampling dependence.
- [x] Absence refuses by name: no spine, no correction curve, one window, one anchor per window.
- [x] PAT per night on the floor-mapped axis, over the six box-local sidecars, with the between-nights
      spread quoted against the −867…+1321 ms it would replace. **MET 2026-11-04 (§5b):
      `tools/pat-floor-offset.mjs` runs it over the eleven archived sidecars of three nights. The
      spread reads 1122 ms against the 2188 ms it would replace, so the map halves it and leaves no
      constant. The agreement test against the beat path reads UNDERPOWERED at one night pair.**
- [x] A band decision, if §5 earns one, with the threshold pre-stated before the data that judges it.
      **MET 2026-12-19 (§5d): the floor earns a band. Its rule is a line of 30 min or more with a MAD of
      10 ms or less, pre-stated for nights from 2026-12-20 on.**
- [x] `radio-clock.js` publishes that floor band beside the tail band. **MET 2026-12-19 (§5h).**
- [x] The first nights from 2026-12-20 on judge that band: `tools/pat-floor-delay.mjs` prints the
      verdict `pat-floor-band`, and it needs four fit units. **MET 2026-12-25 (§5j): PASS, on the least
      count that the rule accepts.**

VERIFIED-BY tests/dex-tests.js#radio-clock floor band — a steady floor reads fit beside a tail band that refuses
VERIFIED-BY tools/pat-floor-delay.mjs#three units decide nothing
