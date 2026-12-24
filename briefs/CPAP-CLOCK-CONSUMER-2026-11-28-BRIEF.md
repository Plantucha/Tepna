<!-- SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-12-04 (#6546 landed unit 2 and #6666 landed unit 3; verified on origin/main 93984a792 on 2026-12-04 by Wren: night 20261127 exports `offsetSec` 1305.798 s on rung 1, 0.002 s from the CPAP row of board #9606; `verify-fixtures.mjs` green; `npm run check` 75 of 76, with `verify:shellcheck` NOT_RUN because the worktree has no shellcheck; browser gates PASS) · **Created:** 2026-11-28

**Follows:** `AS11-CLOCK-DISCIPLINE-2026-08-24-BRIEF.md`, `POOLED-CLOCK-FIT-2026-07-31-BRIEF.md`, `CPAP-CLOCK-LONGITUDINAL-SEGMENT-2026-08-21-BRIEF.md` · **Affects:** `cpapdex-dsp.js`, `cpapdex-app.js`, `cpapdex-fusion.js`, `cpapdex-render.js`, `integrator-dsp.js`, `integrator-render.js`, `tests/dex-tests.js`

# CPAP clock consumer — CPAPDex and the Integrator read the measured AS11 offset

## 0 · Why

The owner ruled on 2026-11-28 (board #9602): put the CPAP on real time in the Integrator and in the
Combinator. The AS11 clock reads about 21 min 46 s fast. The owner added a ladder (board #9603): a
measured value is first, cross-correlation stays as a full fallback, and the page always names its
source.

Unit 1 is the box side, PR #6074. The harvest writes one file per card night:
`captures/cpap/DATALOG/<night>/Tepna_CPAPCLOCK.json`, schema `tepna.cpap-clock/1`, written by
`capture-host/cpap_clock_companion.py`. No node reads that file yet. This brief sets the design of the
three consumer units. Wren owns them (board #9637).

Rule 0: `doc-search "CPAPDex consumer of measured AS11 clock offset companion file, Integrator prefers
measured offset over fitClockOffset"` → board #9602 and #9603, memory note `cpap-clock-42min-offset`,
`CPAPDEX-STR-SUMMARY-INGEST-2026-08-21-BRIEF.md` (its STR applier stopped because no measured
offset existed), `capture-host/cpap_stream.py`.

## 1 · The input: `tepna.cpap-clock/1`

The fields that a consumer reads. The module header in `capture-host/cpap_clock_companion.py` is the
contract; this table is a projection of it.

| field | meaning |
|---|---|
| `offsetSec` | DEVICE − HOST in seconds. Positive when the AS11 reads later than the host. `null` when the night had no usable anchors. |
| `reason` | `null` when `offsetSec` has a value. Otherwise a name: `no-anchors-in-window`, `analyze-refused`. |
| `deviceZoneMin` | The fixed zone of the SD stamps, minutes east of UTC. −240 on this device (board #9613: 37 of 39 nights). |
| `hostZoneMin` | The one zone of the therapy, minutes east of UTC. −240 before 2026-11-01, −300 after. `null` when the therapy crosses a zone change, when its end is unread (CC-ZONE), or when the night states no zone (TZ-4). |
| `hostZoneStartMin`, `hostZoneEndMin` | The box zone at the host instant of the first EDF start and of the last EDF end (start + the header span). The end is `null` when an EDF header gives no span. |
| `crossesZoneChange`, `hostZoneReason` | `true` when the two ends differ, `null` when the end is unread. The reason is `clock-seam`, `edf-span-unread`, `host-zone-unstated` or `zone-one-end` when `hostZoneMin` is `null`. `zone-one-end` says that only one end of the therapy has a witness for the offset. With a `clock-seam` from an offset arm the value is `true` and both ends are `null`. |
| `hostZoneStated`, `hostZoneSource` | TZ-4. The first is `true` when the night itself stated a zone. The second names the arm that resolved it: `stated`, `carried`, `offset-recorded` or `offset-voted`. A night with no zone has `absent`, `no-sidecar`, `zone-changed`, `zone-unloadable` or `no-night-folder`, or the offset arm that refused it. Since generation 3 `configured` is not a word here. |
| `windowDeviceEpochS` | `[lo, hi]`, the anchor window on the device axis: the first EDF start − 6 h to the last EDF start + 6 h, or to the last EDF end + 1 h where that is later. |
| `anchors`, `spanS`, `measuredAtMs` | The evidence: anchor count, host span of the anchors, host time of the last anchor (floating ms). The stamp is floating in the zone the night states, and `null` when none does (TZ-4). |
| `hostSync` | `{rows, absoluteOkRows, held, references, stratumMax, rootDispersionMsMax, absorbedUnknownRows}` from the box's own clock log over the anchor span in real host seconds, or `null`. `absorbedUnknownRows` counts the rows with no `capture_absorbed_sec` value. |
| `hostSyncReason` | `no-host-clock-rows` when `hostSync` is `null`. A night with no zone has its `hostZoneReason` here. |

**A night with no zone name (generation 3, board #21331 and #21394).** The zone name starts in December
2026. For an earlier night the companion reads the offset from the night's own files, in this order:

1. `offset-recorded`: the `utc_offset_sec` column of `STARTS.csv`. The witnesses are the last start row
   before the therapy and the first start row that is 2 h or more after it. Each is at most 48 h away.
2. `offset-voted`: the vote of the file times (`nightqc.recover_writer_offset`), for an end with no start
   row. Only a file that closed 0 to 60 s after its last row votes. The vote is off for an archive when
   one date with a recorded offset gives a different vote, or when no such date exists. A witness of
   the end must also be a file that opened after the therapy, because a file keeps the offset that it
   opened with.

The two ends must agree, and so must each row and each single file between them. One file that differs
is a `clock-seam`, and the majority does not hide it. A clock log that says the stamps sat in an old zone
between the witnesses (`capture_absorbed_sec`, 7.5 min or more) is a `clock-seam` too.

**Generation 4 (board #21834, points R2 to R5).**

- A date whose files agree on an offset that no zone has counts as a date that differs. Such a date shows
  a copy that moved the file times, so the vote is off.
- A file is a control only when the start rows prove its offset. The start rows before, in and after the
  file must all have that offset, and no second recorded offset may fit. A file near a change of the
  recorded offset is thus no control (board #22150).
- A harvest writes a night with `zone-one-end` again while its capture folders still change. These are
  the folder of the night and those of the three days after it. The night thus gets a later witness.
- A new write keeps an old `clock-seam`, as it keeps an old zone, when the two documents measured one
  device offset.
- A new write also keeps the old zone when only the folder of a witness is gone. An old `offset-voted` zone does not hold in that case.

**Limit.** The column `capture_absorbed_sec` exists since 2026-10-26. Before that date, sample files that
overlap without a gap can carry the old offset past the therapy. Each file then votes the old zone, and
nothing in the archive says so. The same holds for a shift that no row of the clock log recorded.

For both arms `hostZoneStated` stays `false`, because the night stated no zone name.

## 2 · The correction

CPAPDex builds each `tMs` from the EDF header. The header holds device civil time at
`deviceZoneMin`. The other nodes stamp in host civil time. So the shift has two terms, a clock term
and a zone term:

```
hostUtcMs      = deviceCivilMs − deviceZoneMin·60 000 − offsetSec·1000
hostCivilMs    = hostUtcMs + hostZoneMin·60 000
shiftMs        = (hostZoneMin − deviceZoneMin)·60 000 − offsetSec·1000
```

- 🔴 **The sign.** `offsetSec` is device − host. The consumer SUBTRACTS it. An added offset turns a
  21 min error into a 42 min error (memory note `cpap-clock-42min-offset`).
- 🔴 **The zone term is not optional.** After 2026-11-01 the zone term is −60 min. A consumer that
  applies only the clock term puts every event one hour late.
- **Check on a real night.** `20261128_010506_BRP.edf` starts at 01:05:06 device civil. With
  `offsetSec` +1305.9, `deviceZoneMin` −240 and `hostZoneMin` −300, the host civil start is
  2026-11-27 23:43:20. The box detected therapy start at 04:43:41Z (`SESSIONDETECT.csv`), which is
  23:43:41 host civil. The two agree within 21 s.
- A night that crosses a zone change of the box is a clock seam (owner ruling 2026-09-17). Since
  CC-ZONE the companion writes `hostZoneMin` `null` with `hostZoneReason` `clock-seam`, and the
  consumer refuses the companion. Since CZJ-1, CPAPDex keeps that companion and puts the session on
  rung `none` with the reason `clock-seam` (or `edf-span-unread`), never a borrowed one.
- A night that states no zone is the third such refusal (TZ-4). The box records in the local zone of
  wherever it stands, so an off-box reader cannot fold that night in its own zone. The companion
  publishes every zone-bearing field as `null` under `host-zone-unstated`, and it leaves `hostSync`
  unread for the same reason: a sync read resolves civil stamps. The CPAPDex comment at
  `cpapdex-dsp.js` still names two of the three reasons, and the code passes any reason through.

## 3 · The ladder (board #9603)

A consumer selects ONE rung, top first, and names it.

| rung | name | condition | the value |
|---|---|---|---|
| 1 | `measured-disciplined` | A companion covers the night, `offsetSec` is not `null`, and `hostSync.held` is `true`. | The companion offset, as real time. |
| 2 | `measured-host-relative` | A companion covers the night and `offsetSec` is not `null`, but `hostSync` is `null` or `held` is `false`. | The companion offset, labelled host-relative, not real time. |
| 3 | `estimated-xcorr` | No usable companion. The Integrator's pooled fit has a confident value. | `fitClockOffsetPooled`, as the Integrator uses it today. |
| 4 | `none` | No source could align the night. | The device clock, unchanged, with the reason. |

Rules:

1. **Coverage.** A companion covers a session when the session's device start sits inside
   `windowDeviceEpochS`. The night folder name is not the join key. A multi-night drop matches each
   session to its own companion.
2. **A companion with `offsetSec: null` is not rung 4.** The consumer falls through to rung 3, and it
   carries the companion's `reason` beside the rung-3 value.
3. **CPAPDex alone has rungs 1, 2 and 4.** Rung 3 needs partner nodes, so only the Integrator can
   reach it.
4. **The host-state record.** #9603 asks for the sync source, the stratum and the host offset
   estimate. The companion carries `references`, `stratumMax` and `rootDispersionMsMax`. The box log
   has no host-offset column, so `rootDispersionMsMax` stands in for it (#9636, decision 4). A
   companion without `hostSync` takes rung 2 (#9603 rule 1).
5. **Never a zero for absence.** No companion means `clockAlignment.offsetSec: null`, never `0`. A
   zero says that the clocks agreed.

## 4 · Unit 2 — CPAPDex

- [x] **Route the file.** `cpapdex-app.js` `handleFileList` sends every `.json` to the peer-export path
      today. Read a file named `Tepna_CPAPCLOCK.json` or with `schema: "tepna.cpap-clock/1"` as a
      companion, before the peer path. A malformed companion is ignored with a status line, never
      guessed.
- [x] **Pure function in the DSP.** `CpapDsp.clockAlignment(companions, sessionDeviceStartMs)` returns
      `{ rung, offsetSec, zoneShiftMin, shiftMs, source, anchors, spanS, measuredAtMs, hostSync,
      reason }`. All numbers are `null` on rung 4. CPAPDex does not carry `clock.js`, so the function
      uses no `DexClock` (§3 of `CLAUDE.md`).
- [x] **Declare, never shift (amended 2026-11-29).** CPAPDex does NOT move any `tMs` or `t0Ms`.
      The CPAP invariants keep device time verbatim and put a reference axis BESIDE it, never in its
      place (INV3, INV4; `CPAPDEX-STR-SUMMARY-INGEST-2026-08-21-BRIEF.md`, design ratified
      2026-08-25). `CpapDsp.applyStrClockOffset` already follows that rule. CPAPDex attaches the
      result of `clockAlignment` to the night as `night.clockAlignment` and changes nothing else.
- [x] **Export.** `cpapBuildExport` writes `recording.clockAlignment` with the fields above. On rung 4
      the export states `rung: "none"` and the reason (`no-companion` when no file came with the EDFs).
      `startEpochMs`, every `tMs` and every event `t` stay on the device axis. A consumer that wants
      the host axis adds `clockAlignment.shiftMs`.
- [x] **Page.** The night header names the rung and the offset, with a badge from
      `MetricRegistry.badge()`, and shows the host-axis start beside the device start. Rung 2 reads
      "host-relative". Rung 4 reads "device clock — not aligned".
- [x] **Tests.** `tests/dex-tests.js`: the sign (a +1300 s companion gives a negative clock term), the
      zone term (−240 → −300 gives −60 min more), coverage by window, the `offsetSec: null`
      fall-through, the `held: false` rung 2, rung 4 with no companion, and the device `tMs` unchanged
      on every rung. A committed synthetic twin fixture carries a companion; the corpus fixtures carry
      none, so they read rung 4.
- [x] **Gates.** A DSP and export change moves `manifestHash` and `computeHash`. Regenerate the CPAPDex
      fixtures, run `npm run check`, `Dex-Test-Suite.html?full` and `verify-fixtures.mjs`. The changeset
      is MINOR: a new export field, compatible.

## 5 · Unit 3 — Integrator

- [x] **Apply the rung.** When a CPAPDex record carries `clockAlignment.rung` 1 or 2, the Integrator
      adds `clockAlignment.shiftMs` to that node's event `tMs`, ONCE, in the place where it applies a
      fitted skew today. That node then takes no fitted skew in `skewApplied` (amended 2026-11-29: the
      shift moved here from CPAPDex, §4).
- [x] **Keep the fit as the check.** The pooled fit (`fitClockOffsetPooled`; `fitClockOffset` is
      deprecated) still runs on that node, on the shifted events. It estimates the residual. The rung-3
      equivalent of the whole offset is the measured shift plus that residual.
- [x] **The 10 s flag.** When rung 1 or 2 and a confident pooled fit both exist, show both numbers. A
      residual larger than 10 s (one scoreable event, #9603 rule 3) gets a visible flag on the page and
      `clockAlignment.disagreementFlag: true` in the Integrator output.
- [x] **Rung 3 unchanged.** A record without `clockAlignment`, an old export or a phone capture, takes
      today's path. Do not weaken `fitClockOffsetPooled`, `detectClockSkew` or their thresholds (#9603
      rule 4).
- [x] **Tests.** A rung-1 record is not shifted twice; a 15 s residual flags and a 5 s residual does not;
      an old export without the field reaches rung 3 with the same result as today.

## 6 · Combinator

`COMBINATOR-2026-11-14-BRIEF.md` step 1 puts every stream on the host axis before any comparison. For
the CPAP stream, its alignment input is the `clockAlignment` of §3: rung 1 or 2 from the companion,
else rung 3 from the pooled fit. The Combinator does not compute a CPAP offset of its own.

## 7 · Done when

- [x] Unit 2 merged (#6546, 2026-12-02): CPAPDex names the rung on the page and in the export, and the tests of §4 pass.
- [x] Unit 3 merged (#6666, 2026-12-02): the Integrator prefers rung 1 or 2, shows the pooled residual, and flags a
      residual over 10 s.
- [x] On night 20261127 the CPAPDex export reads `offsetSec` within 1 s of the CPAP row of board #9606
      (+1305.8 s) and rung 1.
- [x] The gates of §4 pass on the final state of each unit. Verified 2026-12-04 on origin/main 93984a792:
      `verify-fixtures.mjs` green, `npm run check` 75 of 76 (`verify:shellcheck` NOT_RUN, no shellcheck
      in the worktree), `npm run gates:browser:local` PASS.

VERIFIED-BY tests/dex-tests.js#CPAPDex clock consumer — the measured AS11 offset, per night, sign and zone term
VERIFIED-BY tests/dex-tests.js#Integrator applies a measured CPAP clock once and checks it with the pooled fit

## 8 · Out of scope

- The box side. PR #6074 owns the file and its tests.
- The STR applier of `CPAPDEX-STR-SUMMARY-INGEST-2026-08-21-BRIEF.md`. Unit 2 shifts the STR
  boundaries that CPAPDex already reads, and nothing more.
- A zone model for other CPAP devices. The companion carries `deviceZoneMin`, so a consumer never
  hard-codes −240.
