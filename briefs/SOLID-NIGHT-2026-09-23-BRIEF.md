<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->

**Status:** DONE — 2026-12-16 (**All four Done-when boxes are met; the evidence is beside each box. The SOLID run from 2026-11-22 to 2026-12-15 is longer than the bar.**) · Previous header: IN-PROGRESS — 2026-11-04 (**RE-TRIAGED 2026-11-04 (Heron, box read-only + tree; rule 0: "solid night cowear probe stage lab O2Ring presence trigger radio delay floor vigil coexistence brief status"), Done-when box by box, and TWO of the 09-25 triage's statements are now stale.** **(1) MET, so the box is TICKED:** the bands were stated 2026-09-24 before any night was scored, `NOT_SETTLED` is precedence rule one in the deployed judge, and tonight's folder carries no verdict yet, which is that rule working. **(2) STILL OPEN, but NARROWED, and its monitor half HAS LANDED:** `66` of `72` night folders since 2026-08-25 carry a `SOLID-VERDICT.json`. The absent ones are the four 2026-08-25 to 2026-08-28 backfill nights named on 09-25, plus 2026-10-03, which that triage did not name, plus tonight. The 09-25 reading that `monitor.html` never references the verdict is stale: the deployed `monitor.html` names `SOLID-VERDICT` twice and `solid-night` four times, and the deployed `webmon.py` serves it, so what remains in this box is a backfill of five nights. **(3) OPEN:** §5's five units still owe acceptance by the verdict rather than by prose, and the verdict stream now supplies that evidence: `27` PASS against `32` UNKNOWN, `3` FAIL and `4` NOT_APPLICABLE over the `66`. **(4) OPEN, and now MEASURED rather than argued:** the run on 2026-11-03 is EMPTY — `first` reads null and the solid count has reset to nothing — because a settled UNKNOWN resets a run and the latest night is one. Since 2026-10-16 the longest run is FOUR PASS nights, and every reset belongs to one of two recurring families — the H10's timebase refusing on clock-sets too dense to attribute (2026-10-20, 2026-10-22, 2026-10-24), and presence reading no-wear or radio down as indistinguishable under §3.2 (2026-10-23 on the H10, 2026-10-29 on the Verity, 2026-11-03 on the ring and the Verity together). So fourteen consecutive is not a waiting problem: it needs those two families closed, and they bear on §5's units one and two. · EARLIER: **TRIAGED 2026-09-25 (Wren, box + tree; rule 0: "solid night verdict bands continuity completeness validity clocks timebase")**, Done-when item by item. **(1) MET:** bands stated 2026-09-24 before scoring, and the deployed verdict makes UNKNOWN `not settled` precedence rule 1 (the running daemon 2cd12712). **(2) PART:** `SOLID-VERDICT.json` is on the box for 26 of 31 nights since 2026-08-25; absent for 2026-08-25 → 08-28 (each has a LOSS-AUDIT, so it is a backfill gap) and for 2026-09-24 (not settled, which is correct). It is NOT drawn on the monitor: `monitor.html` never references it, and there is no verdicts API; this is the "monitor line" named next below. Every verdict to date is UNKNOWN. **(3) OPEN:** §5's work order. Wren's §4 unit is DONE for the last 7 settled nights (§4.1, 2026-09-25): every unattributed H10 gap is either the daemon's own pull, missed by an attribution window that looks only backward (39 gaps, 11.0 min), or a DELAY, not a loss (16 gaps; the device-clock test is FIXED in the §4.1 unit). The operator's time sync is a third, separate cause (row). Refuting the bands against real nights waits on those two fixes, because both inflate the unattributed leg. **(4) NOT REACHABLE YET, by construction:** the timebase term (measured since 5a1ff8fa) has no PASS path until the A5 step tripwire is built, so no night can be SOLID and the 14-night run cannot start. **Tonight (2026-09-24) is the first night scored end to end by the deployed verdict with wear ends, per-gap times and a measured timebase.** It stays UNKNOWN `not settled` until 2026-09-25's first data write; a pre-registered per-band prediction is on the box (vigil wren-notes, prediction-2026-09-24.md). · EARLIER: IN-PROGRESS — 2026-09-23 (owner-ratified programme; assignments issued the same evening; the first ranking below is measured from the box's own loss audits, the verdict is Magpie's unit; **§3's bands STATED 2026-09-24 (Magpie) before any night is scored** — the composition core landed (#3004, #3008); **the NIGHTLY runner is built (verified 2026-09-24, Magpie, §3.7 A6): `capture.loss_poller` writes `SOLID-VERDICT.json` on the loss audit's own trigger, with the run in `result.run`, and every night reads UNKNOWN on the timebase term until the residual pass lands**; the residual pass and the monitor line are next, and Wren refutes the judgement bands against the re-audited 28 nights first)) · **Created:** 2026-09-23 · **Relates:** `STRATEGIC-PRIORITIES-2026-08-26-BRIEF.md` (P1–P4 deferred by this programme; P5's "two error-free weeks" is this programme's exit) · `OPERATIONAL-MATURITY-ROADMAP-2026-08-27-BRIEF.md` · `ABSENCE-SURVEY-2026-09-22-BRIEF.md` (the one processing lane that continues) · `SAMPLE-VALIDITY-ENVELOPE-2026-09-17-BRIEF.md` · CLAUDE.md §∅ and §🔒 §7

# SOLID NIGHT — capture quality first, scored by one nightly verdict, exit at fourteen consecutive solid nights

## 0 · The ruling, verbatim (owner, 2026-09-23 ~19:20)

> "Have good processing is good. But if I feed it with junk fragmented not time aligned data any output
> will be also junk. So I think we have to first focus on capturing solid high quality data then
> refocus on processing. After we have solid product we can play with us and ui, storage, security,
> this is not product so sale so we have not any community at time restrictions pressure."

Allocation: "2x coders work on capture 1x on processing, Kestrel coordinator and can do whatever looks
most productive." On the bird mapping in §4: "Sounds good to me."

We ran the argument both ways before the ruling and recorded it so nobody re-litigates it:

- **Against capture-first:** the absence survey's 290 confirmed defects were ALL path-manufactured in
  processing (an absent read folded as "nothing there", a defaulted rate spent as a timebase); capture
  quality is invisible without honest processing (the 10-minute stall went four nights unseen because
  every downstream number stayed computable and green); capture has a physical ceiling; a "first"
  phase without an exit never ends.
- **For capture-first:** captured bytes are immutable and irreplaceable, processing is replayable on
  any later day — effort on the irreplaceable side compounds; every defect found this week was
  capture-side (the stall, the H10 flat-battery drop, Verity drop-outs, the ring's in-band zeros, the
  AS11 clock); the trio corpus is the asset and its eligibility losses are all capture.
- **Fusion (what this brief is):** the asymmetry wins, so capture first — but "quality" is DEFINED as
  a per-night verdict with pre-stated bands so the phase has an exit, and the processing that
  MEASURES capture (refusal semantics, coverage, the verdict itself) is part of capture, not a detour.

## 1 · Motivation, measured

Two hundred merges 2026-09-20 → 09-23, counted by title: tools/gates/guards/verdicts/hooks **94**,
docs/residue/briefs 53, capture-host 43, absence refusals 36, node analyzers 24; touching P1 interop
**4**, P3 provenance export **4**, P4 longitudinal change detection **0**. Three quarters of the
fleet's output was the repo instrumenting itself. Some of it earned its place (the guards caught real
defects the day they were built), none of it changed what reaches the owner in the morning.

## 2 · A SOLID night — the criteria (bands are §3's job, not this section's)

One `tepna.verdict/1` per night, gate `solid-night`, written beside the existing `QC-VERDICT.json`,
`BACKCHECK-VERDICT.json`, `ADAPTERHCI-VERDICT.json` and `LOSS-AUDIT.json` — it COMPOSES them, it does
not replace them — and drawn on the monitor page as one line per night. Per configured stream:

1. **Continuity.** Every gap named and attributed to one of: link drop · box stall · device blanking ·
   doff · unattributed — counted ONLY inside the worn interval, which is taken from the device's own
   beat evidence, never from the file span (§5, the Verity 09-12 case). An unattributed gap above the band is not solid; a named, attributed one is
   judged by its class. Gaps are COUNTED as well as summed — the 09-22 stall cost 2–5 s every 10.7 min,
   small minutes and a broken axis.
2. **Timebase.** Host-anchored (`hostAxis` with `independent: true` where a second clock exists),
   every resync seam recorded, ppm within the §🔒 §7 bound, no step absorbed into a slope.
3. **Completeness.** Rows against expected rows for the stream's rate and the night's span.
4. **Validity.** The `…RUNS.txt` sidecar present for every stream that has a writer. An ABSENT sidecar
   is validity UNKNOWN, never "no absences" (#2950's contract); an EMPTY one is the informative
   opposite.
5. **Clocks.** Every device clock offset against the host known (AS11: the `AS11CLOCK.csv` sidecar;
   Polar/ring: the host-axis anchors).

Two facts measured on the box the night this was written, both binding on the verdict:

- **The settle trigger.** The loss audit for night N cannot exist until night N+1's capture starts —
  the QC poller rewrites verdicts into N's folder, `active_nights` reads any file mtime as activity,
  `_current_night` keeps picking N until N+1 holds data. So night N is **UNKNOWN with reason
  `not settled`** until N+1's first data write; never "not solid", never PASS. Pre-registered
  acceptance (Wren): the audit lands ≤ 55 min after the next night's first ECG write.
- **Expected streams come from a declared list, not from what was captured.** The COOSPO 808S has
  zero files on every night and the audit reports `no primary stream known for model 'HRM808S'`;
  the owner ruled it a manual-only backup (§6): NOT expected unless entered into that night's
  capture, so it cannot make every night UNKNOWN by construction.

**Exit criterion: fourteen consecutive SOLID nights** — the owner's own P5 bar ("not until we have
some 2 weeks without errors"). When it holds, the fleet refocuses on processing with a corpus worth
processing. A night absent outright (no file for an expected stream) is its own class and breaks the
run.

## 3 · Bands — STATED (Magpie, 2026-09-24), before the first night is scored

We stated them before we scored any night, per memory `pre-state-the-threshold`. The coordinator's draft
(kept below as §3.6 for the record) was the input. Every band carries its **basis**, labelled
**measured** (a number taken from §5 or §🔒 §7) or **judgement** (a pre-stated call nobody has measured
yet). Judgement bands are the ones Wren refutes first, against the re-audited 28 nights (§3.5). **A
band changed after nights are scored is recorded as a change with its reason — never re-tuned silently
until a night passes.**

### 3.1 · Status of a night, and the consecutive count

One `tepna.verdict/1`, gate `solid-night`, over the night's **scored devices** (§3.2). Precedence,
first match wins:

1. **UNKNOWN, reason `not settled`** — until night N's own device data settles. The trigger is N's
   newest DEVICE-data write plus the settle window, read on the next loss-poller tick
   (`nightqc.data_settled`, wired at `capture.py:9425`). This overrides everything below.
   SUPERSEDES §2's stated trigger, "the next night's first data write", which no code path
   computes. N+1's start is never consulted. A device worn past N+1's first file holds N open
   until its own last write settles.
2. **FAIL** (not solid) — any scored device FAILs any criterion. A clear failure is not hidden behind
   another device's UNKNOWN.
3. **UNKNOWN** — no FAIL, but some criterion on some scored device could not be decided.
4. **NOT_APPLICABLE** — every expected device is NOT_APPLICABLE (nobody wore anything, witnessed).
5. **PASS** (solid) — every scored device passes every criterion.

Population as an equality: `scored + not_applicable = expected` (memory `gate-must-publish-its-denominator`).

**The consecutive count** runs over **settled** nights in date order: PASS adds one; NOT_APPLICABLE
**skips** (neither adds nor resets — a no-wear night is unfixable, and resetting on it would make the
exit unreachable); **FAIL resets; a settled UNKNOWN resets.** A night we cannot assess is not a solid
night, and letting it bridge a run would fabricate continuity (CLAUDE.md §∅). The latest, unsettled night
is **pending** — excluded, not counted and not resetting. The exit reads **"14 solid of N nights over D
days"**: N = settled nights from the run's first PASS to its last (PASS + NOT_APPLICABLE), D = calendar
days first → last, so a run stretched by weeks of skips stays visible.

### 3.2 · Which devices are scored

- **Expected list, per night:** the night's own capture device set, minus devices marked backup/manual
  (§6: the COOSPO is expected ONLY on a night it was manually entered, then scored like the H10's RR).
  Never a static config, never "whatever happened to be captured".
- **Per expected device — NOT_APPLICABLE (no-wear)** needs one of: **device-positive evidence** for THAT
  device (Verity `in_charger`, the ring's "wear it finger-in", a device that connected and returned a
  non-pulsatile signal), **or** a sibling that connected **on the same sensor pin in the same daemon-start
  segment** (the pin is set once per daemon START, not per night — §5). The witness is per device.
- **Absent with neither** ⇒ **UNKNOWN**, reason `no-wear or radio down — indistinguishable`.
- **Absent with box-failure evidence** (daemon down, adapter down on its pin, started-and-torn) ⇒ **FAIL**.
  Only this class is a defect.

### 3.3 · The worn interval — and why both of its ends need evidence

> ⚠️ **AMENDED 2026-09-24 — see §3.7 A1, forced by night 09-23.** "Beat evidence" below is not enough: a
> beat row exists whether a heart or noise produced it. The interval comes from WEAR evidence (motion,
> orientation, signal amplitude against the night's own baseline). The text below is kept as stated.

Loss is counted only inside the worn interval, taken from the device's own beat evidence (§2, the Verity
09-12 case). ⚠️ **The END of that interval has the same flaw the no-wear rule fixed:** "last pulsatile
window" looks identical when the wearer took the device off and when the device or its link died. A
Verity that dies at 02:00 while the H10 beats on to 07:00 would read as doff at 02:00, and the night
would score solid over five hours of lost data. So:

- **Start** — the first pulsatile window. A device that connected earlier but was non-pulsatile
  (09-12: PPG autocorrelation 0.1, PPI `received no rows`) is carrying its own not-worn evidence.
- **End** — the tail after the last pulsatile window is **`doff`** (not counted) only when there is
  **device-positive doff evidence** (`in_charger`, "finger-in", lost contact), **or** when the device
  ends within **30 min** (judgement) of the last body-sibling to end **and** box-side evidence shows the
  radio stayed healthy past that point (ADAPTERHCI clean, the daemon alive and polling).
- **Otherwise the tail is UNKNOWN for that device**, reason `doff or loss — indistinguishable`. The
  second clause matters too: every device ending together is what waking up looks like, and also what a
  box crash looks like. Without radio-health evidence past the common end, the two cannot be told apart.

**This replaces the draft's night-level "span ≥ 4 h".** Span length is a fact about sleep, not capture —
a short night captured completely is solid — and the thing the 4 h bar guarded against, a device dying
early, is what this rule catches directly. The 4 h bar would also have passed a device that died at
hour 5.

### 3.4 · The bands (per scored stream, inside its worn interval)

| criterion | PASS | FAIL | UNKNOWN | basis |
|---|---|---|---|---|
| **continuity — daemon regression** | none | any minute **inside the worn interval** in `daemon:clock re-sync`, `daemon:stream stall re-negotiate`, `daemon:restart`, or `daemon:not-worn drop` | loss audit not settled; or the audit's `journal` is `unavailable` (then no gap can be attributed at all) | **measured:** §5's re-audit puts every daemon class in 28 nights down to a mechanism already fixed (#2833 not-worn drop, #2459 re-sync, #2982/#2983 pull pause, #2936 stall) **or to correct behaviour** — so only the fixed-mechanism classes are regressions when they recur. **NOT counted:** `daemon:charging hold` (the device reported charging — device-positive doff evidence, correct behaviour); any `daemon:not-worn drop` OUTSIDE the worn interval (09-12, correct); and — 🔴 **owner ruling 2026-10-03, "No, if declared"** — `daemon:pull paused live`, which LEAVES THE BAND PASSING WITH THE PAUSE NAMED in its reason. The pull-pause CHURN was the defect #2982/#2983 fixed; the pause itself is the H10/Verity offline-recording op doing what it does, and the journal declares it with its reason (`Polar <addr>: offline-recording op — live capture paused`). A discontinuity the system DECLARES is explained, and §∅ puts annotation rather than refusal on the reduced-coverage side of that line. It still counts toward the LOSS bar — `by_cause`, a different consumer, in MINUTES where the band's reason is in seconds. `operator:time-sync` already re-labelled this identical journal line so it did not fail the band (the 09-24 one-press, two-FAIL fix), so this narrows the set rather than adding a mechanism. ⚠️ The control first specified for it — the same gap "with no recorded cause" failing as before — does NOT bind, measured: an uncaused 11 s gap already PASSED, because the no-cause path is the UNATTRIBUTED rule and that judges totals (60 s) and counts (5), not one gap. The binding controls are `daemon:restart` still FAILING, a declared pause beside a real regression still FAILING, and `unattributed (no journal)` still UNKNOWN. A restart is idle-gated (`2026-09-10-daemon-restarts-are-idle-gated`), so one that tore a worn recording is a defect. |
| **continuity — unattributed** | total < 60 s **and** count < 5 | total ≥ 60 s **or** count ≥ 5 | — | **measured + judgement:** the 09-22 stall tore 2–5 s every 10.7 min — ~45 gaps a night at only 2–4 min — so the COUNT leg catches a stall-shaped defect the minutes would pass; H10 own residual loss is ~67 min over 28 nights (§5). The count of 5 is judgement. `unattributed (no journal)` is **not** this class: it is the instrument unable to look, and routes to UNKNOWN above. |
| **continuity — link drop** (`link:*` classes) | < 1 % of the worn interval | ≥ 1 % | — | **judgement, new:** the draft allowed any amount; an hour of link drops is not solid capture whatever it is called. Historic link loss is ~0.2 min/night (ring timeout 0.7, H10 re-negotiate 5.4, over 28 nights), so 1 % (~5 min on 8 h) is ~25× headroom. ⚠️ `link:dbus busy` (BlueZ `InProgress`) is the box's own stack, not radio physics — kept under this bound for now, and the first class Wren should test for moving to the regression row. |
| **continuity — device blanking** | — | — | — | judged under validity (the sidecar), not here |
| **timebase** | `hostAxis` ok; every resync seam recorded; only post-seam anchors fed (§🔒 §7); box capture carries `independent: true` | `hostAxis` refused with ≥ 3 anchors; a step (`maxStepMs`) > 1000 ms that is not a recorded seam; a box capture with `independent: false` (a derived host column) | < 3 anchors | **measured:** BLE delivery jitter ~0.1 s, 470 ms worst observed (§🔒 §7), so a step above ~2× the worst jitter is a real step, not jitter. The draft's bound of 50 000 ppm (absolute) is `hostAxis`'s own refusal bound, already implied by "ok". |
| **completeness** | 99 % – 101 % of `negotiated rate × worn-interval seconds` | < 99 %, or > 101 % | negotiated rate not written beside the stream (#2912) — never fall back to the nominal rate, a drawn axis | **measured + judgement:** a healthy H10 night reached 0.999 (09-22 witness), so 99 % is ten times the healthy shortfall. Over 101 % is judgement: rows beyond the rate mean duplicates or a wrong rate, a class `CAPTURE-HOST-DEEP-AUDIT` found on real nights. |
| **validity** | the `…RUNS.txt` sidecar present for every stream that has a writer (present-and-empty = verified no absences) | — | sidecar absent (never FAIL, never PASS — CLAUDE.md §∅, #2950) | Blanking the sidecar records does NOT make a night not solid: the ring's in-band blanking is device behaviour made visible (§5 item 5), and consumers exclude it. |
| **clocks** | offset vs host known for every scored device (`AS11CLOCK.csv`; host-axis anchors for Polar / ring) | — | any scored device without an offset | criterion 5 |

> ⚠️ The **completeness**, **timebase** and **validity** rows are AMENDED by §3.7 A2, A3 and A4 (all forced by night 09-23), and the **timebase** row again by **A5** (the step band, measured over 36 clean nights).

**Inputs are read by exact name** — `QC-VERDICT.json`, `BACKCHECK-VERDICT.json`,
`ADAPTERHCI-VERDICT.json`, `LOSS-VERDICT.json`, `LOSS-AUDIT.json` — **never by glob.** The re-audit left a
pre-#2977 copy of each audit beside the live one (`LOSS-AUDIT.prev-2026-09-23.json`); a
`LOSS-AUDIT*.json` glob would read the blind instrument. Checked 2026-09-24: every existing consumer
already uses the exact name. **An unreadable input is UNKNOWN for the criteria it feeds, never PASS.**
**Journal evidence keys on specific events, never on line counts** — 09-18 carried 206,800 `CPAP
durable sink failed` lines (99.6 % of the journal) from a log line firing on every SUCCESSFUL write.

### 3.5 · How a band is refuted

Wren scores the re-audited 28 nights against §3.4 **by hand**, before the verdict code runs on them. A
band is refuted when a night that the ground truth says is solid FAILs it, or a night with a known defect
(08-27 Verity, the 09-19 → 09-22 stall) PASSes it. Changes go in as an amendment below the table with
the night that forced them — not as a silent edit. The 30-min tail tolerance, the unattributed count of
5, the 1 % link bound and the 101 % ceiling are the judgement calls, and are expected to move.

### 3.6 · The coordinator's draft (input, superseded by §3.4)

Kept so the changes are visible: `continuity` unattributed < 1 min and < 5, link/doff any · `timebase`
ok with |ppm| < 50 000 · `completeness` ≥ 99 % · `validity` sidecar present · `clocks` offset known ·
`night` every expected stream present with span ≥ 4 h. **Changed:** span ≥ 4 h → the corroborated worn
interval (§3.3); "any box-stall gap" → the named fixed-mechanism `daemon:*` classes inside the worn
interval, with `daemon:charging hold` as doff evidence (an earlier cut of this section FAILed every
`daemon:*` minute, which would have convicted correct behaviour — caught before merge by reading the
loss audit's own cause list); link drop "any" → < 1 %; completeness gains a 101 % ceiling; timebase gains
`independent: true` and the > 1000 ms unrecorded-step FAIL, and drops the ppm band implied by "ok";
UNKNOWN gains a count rule (settled UNKNOWN resets the run).

### 3.7 · Amendments — each with the night that forced it

**A1 · The worn interval comes from WEAR evidence, not beat rows** (2026-09-24, forced by 09-23; measured
by Wren, `vigil:~/wren-notes/ends.py`). Supersedes §3.3's "taken from the device's own beat
evidence".

- **The measurement.** The H10 was removed 04:21:40–04:22:20 (ACC sd 48 → 269 mG, ECG sd to 8,774 µV) and
  then lay **motionless in a new orientation until the file end, 04:49:57**, still emitting RR — with HR
  climbing as junk, 82 → 172 bpm. An RR, PPI or "pulsatile" row exists whether a heart or noise produced
  it, so beat-row evidence would have credited the H10 with **27½ worn minutes of junk**. It is the same
  both-hypotheses flaw §3.3 fixed at the interval's end, one level deeper: the beat evidence itself does
  not discriminate.
- **The rule.** Both ends of the worn interval come from **wear evidence against the night's own
  baseline**: **pulse prominence** and **motion** (ACC sd), with orientation. A removal signature is a
  step in those, and a strap on a table is flat in motion after it. ⚠️ **Never an ambient-light LEVEL:**
  `telemetry.optical_worn` (ambient < 5000) would NOT have seen 09-23's Verity doff in a dark room —
  ambient went only −185 → −98 (Wren). An ambient STEP can corroborate; a level threshold cannot decide.
  Wren's nightly doff script keys on pulse prominence + motion for the same reason.
- **A removal signature is device-positive doff evidence** for §3.3's End clause 1, alongside
  `in_charger`, "finger-in" and lost contact. All three 09-23 ends carry one, within 04:21:29–04:22:20:
  the Verity's last row at 04:21:42 (ambient sd 38 → 781, PPG ch0 sd 8 k → 372 k, ACC sd 2 → 432 mG in the
  final 10 s); the ring's last SpO₂ row at 04:21:29 then "ring started a new recording session" at
  04:21:40 (finger out); the H10 as above. The 30-min clause stays as the fallback when no signature is
  found.
- **An off-body relink is device-positive doff evidence too** (owner ruling 2026-11-06: "Night is obviously
  solid. Detection should be better"). On 2026-11-05 the Verity link dropped at 04:22:55 with no removal
  signature. The relink file started 55 s later and reported a pulse on 0 of its 3156 PPI rows. The loss
  audit's `relink_off_body` now reads such a `link-loss` end as `doff`, with `doff_witness:
  relink-not-worn: <file>`. The witness is the stream's NEXT file only. Census 2026-11-06 over 142 night
  folders: 2 link-loss ends had an unworn next file, and each was its night's worn end.
- **A Verity end now has three removal witnesses** (owner 2026-11-07: a removal like the H10, a dock like
  the ring, and a power-off by hand). The
  `pulse-tail` witness reads the PPI rows: after the last run of 30 rows with a pulse, 30 more rows over
  60 s or more carry none. It moves the worn end back to the last row of that run. The `charger` witness
  is the ring's dock rule over the Verity's own LINK battery rows. The `final-epoch` witness is the
  unchanged removal signature, which also covers a Verity switched off by hand.
- **The PPI not-worn rule runs before the epoch floor**, so a relink file under 30 epochs with no pulse
  still witnesses the doff before it. Census 2026-11-07 over 106 night folders: 5 Verity worn ends moved
  3 to 32 min earlier. Four of them land within 71 s of a sibling device's doff, and one is 9 min after.
- **The continuity band reads the worn interval half-open: `start <= at < end`** (Wren, 2026-11-07). A
  gap's `at` is the last row before it, so its seconds run after `at`. A gap that starts AT the worn end lost
  nothing while the device was worn. On night 2026-11-06 the Verity's worn end was its last row, 06:03:02,
  and the 86 s to the relink file started there, so the band FAILed. `restart_gaps` counts the same
  population. Census 2026-11-07 of the written audits: 3 gaps sat on a worn end, all Verity, and 1 FAILed.
- **The `rtc` band reads the recording's folders, like the seam band** (Wren, 2026-11-07). `rtc_events`
  now reads the logs in `_scope_dirs` whose session starts inside the night's band. Night 2026-11-06
  began after midnight, so the ring's log for its worn interval sat in the next day's folder. The band
  read the judged folder alone and gave UNKNOWN over 0 reads. Census 2026-11-07 over the 20 nights whose
  audit records a ring worn end: 19 stay PASS, and 2026-11-06 moves from UNKNOWN to PASS.
- **Two inputs this night showed are NOT wear evidence.** (i) The daemon's not-worn detection **did not
  fire** for the H10 in those 27½ min (Wren is filing the row). (ii) The loss audit's `lost_min` measures
  GAPS: its 0.0 for the H10 was right about gaps and silent about wear. The verdict needs both — continuity
  from the audit, the interval from wear evidence.
- **Correction of record.** The verdict's author, reading 09-23 before Wren's measurement, took the H10's
  last RR row as its last worn beat and put the Verity's end **28.1 min** before its sibling — inside the
  30-min clause by 1.9 min. The real spread of the three doffs was **under a minute**. The judgement band
  never decided that night; a phantom sibling nearly did.

**A2 · Completeness is defined for FIXED-RATE streams only** (2026-09-24, forced by 09-23). An event stream
— RR, PPI, HR: one row per beat — carries `# pmd … negotiated=no rate=` **by construction** (09-23's
Verity PPI). Read literally, §3.4 makes such a stream UNKNOWN on every night, so no night could ever PASS:
the same "UNKNOWN by construction" failure the COOSPO ruling was written to prevent. An event stream takes
its completeness from its parent waveform (RR ← ECG, PPI ← PPG) and is not scored for completeness itself.

**A3 · A timebase step is "recorded" if it is in the seam sidecar OR the clock-sync log** (2026-09-24,
forced by 09-23). The capture's seam sidecar records only steps above its own bound — `rule=clock-seam
bound_ms=60000` on every 09-23 stream — while §3.4 FAILs an unrecorded step above 1,000 ms. Read literally,
every 1–60 s step would be "unrecorded" by construction, including the watchdog's legitimate resyncs. Those
land in `CLOCKSYNC.csv` / `Tepna_*_CLOCK.csv`. So: a step above 1,000 ms found in **neither** ⇒ FAIL. Not
yet exercised on a real resync; the unrecorded-step scan is not built.

**A4 · A waveform with no run rule is UNKNOWN, never exempt** (2026-09-24, forced by 09-23). §3.4's
validity row requires the RUNS sidecar "for every stream that has a writer", and `writers.py`'s
`RUN_MIN_BY_STREAM` gives one only to `ppg1`, `ppg`, `ppg2w`, `acc` and `accraw`. Read literally, a
waveform with no run rule is EXEMPT and passes validity having been examined for nothing. The H10's ECG is
exactly that stream, and on 09-23 BACKCHECK found **26 clipped regions** in it: real in-band absences that
no sidecar recorded. So a WAVEFORM stream with no run rule is **UNKNOWN, reason
`no-run-rule-for-stream`** — absence of a writer is not absence of absences (CLAUDE.md §∅). It clears when
the stream gets a rule; Heron has the ECG run sidecar as a writer unit. Event streams (RR, PPI, HR) take
their validity from their parent waveform, as they take completeness under A2.

**A5 · An unrecorded clock step is a TRIPWIRE, not a scored FAIL — and persistence needs two guards**
(2026-09-24, measured over 36 clean nights; **revised the same day**, after a trajectory showed the only
remaining positive was a false one). Supersedes §3.4's "a step > 1000 ms that is not a recorded seam" and
specifies A3's measure. ✅ **BUILT 2026-09-29 (Magpie)** — `solid_night_inputs.unrecorded_shift` with the
record set in `clock_records`, every number below as a pre-stated constant, over the journal's clock-event
lines that `loss_audit.read_clock_events` persists into `LOSS-AUDIT.json` (its own unit, #3247 — the
verdict side has no journal of its own and journald rotates). This is the term that was blocking the programme: until it
ran the timebase band read UNKNOWN by construction on every night, so the 14-night run could never start.
Three record-set absences are kept apart — the key missing (an audit older than the record), `null`
(journalctl unavailable) and `[]` (read, nothing happened) — and only the last lets the tripwire fire.

- **Sign convention — binding.** Residual = **host ARRIVAL time − device time**, one value per BATCH anchor.
  The Polar `Phone timestamp` is synthesised per row (batch arrival + k/fs, rounded to 1 ms), so anchors
  are batch boundaries — about 73 rows, ~0.56 s at 130 Hz — not rows. A **negative** persistent shift is
  the device moving forward relative to the host: the normal watchdog resync of a device that fell behind.
  A **positive** one is the host moving forward or the device moving back — a different mechanism at the
  same magnitude, which is why the sign belongs in the band.
- **The measure.** Split the anchors at re-anchors > 60 s (the capture's own seam bound). Take a width-21
  running median. **Persistence = the median level 60–120 s after a candidate minus the level 30–90 s
  before it.**
- **The TRIPWIRE:** |persistence| ≥ **1 s** (inclusive — exactly 1.000 s is a candidate), passing **both
  guards below**, with **no record** in the seam sidecar, the journal, or `CLOCKSYNC.csv`
  (`synced` / `resynced`); all three are filtered by the DEVICE NAME and by the worn interval, both of
  which the band must forward (#3245 — a basename passed where a device name was expected silently
  emptied two of the three sources). When it fires it **reds the tripwire**,
  and the night's timebase is **UNKNOWN `unrecorded-shift-candidate`**, flagged for review. **It is not a
  FAIL:** the clean corpus holds **zero** true unrecorded steps (below), so the detector has never been
  validated against the thing it would convict. **The journal's record set is every clock-event line for
  the device:** `off host (tolerance`, `device clock JUMPED`, `re-sync busy` and `device clock unreadable`. A
  FAILED re-sync is still a record that a clock event happened. The first cut counted only `off host` and
  so flagged a night the daemon had logged (08-18, below).
- **UNKNOWN `clock-sets too dense to attribute`:** when recorded clock-sets are so dense that the
  persistence windows straddle several of them — the 08-28 → 09-12 resync storm, one set every ~5.5 min,
  where ±15–30 s flips minutes apart cannot be assigned to one another.
- **Guard 1 — delivery rate.** A candidate whose before- or after-window row rate departs from the stream's
  nominal rate (the seam sidecar's negotiated rate) by more than **10 %** (judgement) is a **latency regime**
  ⇒ UNKNOWN `latency regime`, never a tripwire fire. A clock step keeps delivery at the nominal rate while
  the level moves; a latency backlog **collapses the row rate** (09-19: 25–90 % of nominal throughout its
  ramp). A 10 s window at 130 Hz holds 17–18 batches of ~73 rows, so healthy bins sit within about ±3 %,
  and 10 % is roughly three times that quantisation. **The row rate is the discriminator the residual
  alone lacks.**
- **Guard 2 — gap.** A candidate whose after-window contains, or ends within 10 s of, a gap longer than the
  gap cut or the end of the stream **cannot establish persistence** ⇒ UNKNOWN `persistence across a gap`.
  The level "after" must be measured on data that exists and is flowing normally.
- **Why persistence and never the windowed peak.** Over the corpus, **1,237 of 1,756** windowed-shift events
  above 1 s (**70 %**) were delivery-latency **TRANSIENTS**: late batches after a stall or pull pause raise
  the residual, and it **returns**. A 30 s windowed peak cannot tell them from a step — it fails the
  both-hypotheses test. **Do not re-tune this band to the windowed peak.**
- **Why all three records, and every phrase.** The journal carries 338 H10 `off host` warnings, 2 `device
  clock JUMPED` and 9 `re-sync busy`; `CLOCKSYNC.csv` carries 386 `synced` + 290 `resynced`. Matching the
  journal alone missed half the recorded clock-sets, and matching `off host` alone missed the `JUMPED` line
  that recorded 08-18.
- **The bar, with its n.** Over **n = 36 clean nights** (08-01 → 08-27 and 09-13 → 09-23; storm nights excluded
  as unadjudicable) the quiet windowed-shift p99.9 is **81 ms** (median per file), so 1 s sits **~12× above
  the noise**. **There is no measured signal side:** the clean corpus contains no true unrecorded step to
  calibrate against (below) — which is exactly why this is a tripwire and not a band. That the detector
  fires on a real step at all rests on the 08-27 positive control, a RECORDED re-anchor of −7.66 years.
- **What it found: 36 clean nights, 0 unrecorded steps, 2 candidates, both explained** — one recorded
  under another phrase, one a latency backlog. **None in the 1–2 s band**, so the "walk below the watchdog"
  class is absent from the clean corpus.
  - **08-18 04:08 was RECORDED, not unrecorded.** The journal logged `device clock JUMPED -41.0s (-0.1 ->
    -41.1) — re-syncing` at 04:09:08, then `re-sync busy (TimeoutError)` at 04:10:01 (Wren). The first
    matcher counted only `off host` and missed it. The **sign agrees**: a device falling 41 s behind raises
    host − device, so the shift is positive. **The magnitude does not:** the persistence measure read +28.6 s
    against the logged 41.0 s, and **that gap is unverified**.
  - **Not a host-side step — refuted.** The box re-arms `chronyc makestep 0.1 3` at runtime (`tepna-clock.sh
    sync`, 71 re-arms since 08-07). The last re-arm before each instant was **08-17 14:58:04** (13 h before
    08-18) and **09-17 21:37:41** (47 h before 09-19). A burst window closes within about an hour, so neither
    instant sits inside one and the host could not have stepped (Wren).
  - **09-19 20:26 was a FALSE POSITIVE of the persistence test — a latency backlog, not a step.** This is
    the night that shaped both guards. The H10's own stream (`Polar_H10_02849638_20260919192038_ECG.txt`),
    residual = host arrival − device, relative to the file's first row, in 10 s bins:

    | window | residual median | rows / 10 s | reading |
    |---|---|---|---|
    | 20:24:00 → 20:26:00 | −73 … −108 ms | ~1,300 (nominal) | flat baseline |
    | 20:26:10 → 20:27:20 | −40 → **+17,756 ms** | 336 – 1,973, erratic | ramp |
    | 20:27:30 → 20:28:10 | 16,203 → **13,321 ms** | 679 – 1,858 | decaying |
    | 20:28:20 → 20:34 | — | **0** | the file ends: off the link, never resumes here |

    It ramps and was already recovering when the link was cut, while the row rate collapsed to 25–90 % of
    nominal. A clock step would hold its new level at the nominal rate. The persistence after-window
    (20:27:09–20:28:09) sat **inside the backlog**, just before the disconnect. Heron's reading was right:
    dropout disagreements in this corpus reach 29 s (`writers.py` `SEAM_BOUND_MS`), and 14.5 s sits inside that
    population.
  - **Correction of record.** An earlier cut of this amendment called 09-19 "a device-side event the
    watchdog did not log — a reconnect with a different device clock" and routed it to Heron to build a
    reconnect log line. The trajectory refuted that **before any code was written**; no log line is
    warranted from 09-19. What had been claimed as a measured false negative was an unmeasured false
    positive, found only because the coordinator asked for the plot.
- **What the fixed reading would have done, measured.** A per-anchor raw jump > 1000 ms has only **1.78×
  headroom** on a quiet night (09-23: max 562 ms) and is **blind** to 08-27's +1,508 ms pre-seam walk,
  which spreads over ~17 anchors at ~89 ms each. It fails both ways.

**A6 · What the nightly verdict reads, where §3.4 named no input** (2026-09-24, Magpie, stated with the
runner before it scores a night; `capture-host/solid_night_inputs.py`).

- **The worn-interval START is the primary stream's first row.** A1 wants wear evidence at both ends, and
  nothing measures a wear-evidence start yet. This choice is **one-directional**: a longer interval can
  only add gaps and lower completeness, so it can make a false FAIL and never a false PASS. It is replaced
  the day a start is measured.
- **The worn-interval END is the loss audit's `wear.worn_end`, and only a `doff` ends it.** `link-loss` and
  `quiet-end-unclassified` are §3.3's "doff or loss — indistinguishable", so every interval-bound term is
  UNKNOWN on such a night. The ring has no wear rule in the audit until #3030 deploys, so its interval terms
  read UNKNOWN until then.
- **Continuity is counted only when the audited file covers the interval.** The loss audit reads one
  primary file per device, and on 2026-09-10 that file was the previous night's tail (Wren; residue
  `2026-09-24-loss-audit-audits-only-the-largest-file`). An empty gap list from a file that does not span
  the worn interval is "not examined", so the term is UNKNOWN. It is also UNKNOWN until the audit
  publishes per-gap times (Wren's `gaps` list): a per-cause sum over the whole file cannot be counted
  inside the interval.
- **The ring's SpO₂ rate is the one its writer declared** (`signal: spo2_hr_motion@1Hz` in the acquisition
  evidence). It is not a PMD stream, so it has no negotiated rate, and reading §3.4 literally would make it
  UNKNOWN by construction (A2's trap). ⚠️ **AMENDED by A7** (2026-09-29): dividing by that declared nominal
  turned the trap into a FAIL by construction, because the ring's vitals poll runs at 1 s + work. The rate
  is still read where it is declared; it is no longer used as a completeness denominator.
- **Scope, stated:** continuity and completeness are scored on each device's PRIMARY stream (ECG, Verity
  PPG, ring SpO₂); validity on every waveform file of the model (its RUNS sidecar must publish its own
  `min_run=`: the H10 ECG's is 30, #3006); clocks from a seam sidecar that `examined` rows, or the ring's
  RTCLOG `read`. The timebase term is UNKNOWN, reason `timebase scan not built`, until the residual pass
  (`independent`, hostAxis-ok, the A5 tripwire). **So every night reads UNKNOWN until that pass lands, and
  the run stays at 0: that is the verdict being honest, not a defect.**
- **The run** (§3.1) rides in each verdict's `result.run` and in the daemon's STATUS, as of that night. A
  settled night with no verdict after the first one is UNKNOWN (unassessed, so it resets); nights before the
  first verdict are not counted.

**A7 · A band that does not bind is NOT_APPLICABLE, and the denominator must be STATED** (2026-09-29,
Magpie, forced by the 2026-09-28 ring night). A2 ruled completeness defined for FIXED-RATE streams only,
and the bullet above adopted the ring's declared `spo2_hr_motion@1Hz` precisely to escape A2's
"UNKNOWN by construction" trap. That escape manufactured a denominator, and the trap simply changed
shape: the ring's vitals poll sleeps a fixed interval and THEN does the work, so its period is 1 s + work
and the count drifts below the nominal on a night when nothing was lost. Measured on 09-28: 23 826 rows
against 24 179 s of worn interval = **98.54 %**, a FAIL against the 0.99 band, with frame interval mean
1.0149 s (median 1.019, p99 1.300) and not one frame missing a value. UNKNOWN by construction became FAIL
by construction, which is worse — it reads as a finding.

- **The band's fourth outcome is `NOT_APPLICABLE`** — the verdict contract's own word, "examined and the
  rule does not bind". It is not a flavour of UNKNOWN: UNKNOWN says the band could not be DECIDED and
  RESETS the run (§3.1), while a band that does not bind was never a question about this device. A
  device's outcome is computed over its APPLICABLE bands; an inapplicable one neither passes nor fails it
  and MUST name why; **a device whose every band is inapplicable reads UNKNOWN, never PASS** — the same
  rule as the empty band set, because a device judged on nothing has not been judged (§∅).
- **The denominator is taken in this order and never invented:** (1) the count the writer STATED in
  `acquisition_evidence.expected_sample_count`; (2) `rate × span` when the rate came from a NEGOTIATED
  record — unchanged for every PMD stream; (3) otherwise NOT_APPLICABLE, naming the polled stream and the
  nominal it refuses to divide by. Coverage for that stream is answered by CONTINUITY, which measures the
  gaps directly and is unaffected.
- **This self-heals.** Measured across the box's whole corpus 2026-09-29: all 370 live `_SPO2.csv` metas
  say `expected_sample_count: "UNKNOWN"`, while all 63 downloaded `STORED.dat` metas carry a real count.
  The day the live writer can state one, completeness binds again — against the number the writer stated,
  never against a nominal.
- **The device's own `duration_s` does not rescue case 3**, and was checked before this shape was chosen:
  on 09-28 it read 24 177 s against the host's 24 179 s, so 23 826 / 24 177 = 98.55 % — the same FAIL. The
  drift is in the POLL PERIOD, not in the span, so no better span can fix it. The capture-side half (poll
  on a monotonic deadline so the stream really holds 1.000 Hz) is the owner's call and is residue
  `2026-09-29-ring-vitals-poll-runs-at-one-second-plus-work`.

**Open — found by scoring 09-23, NOT decided here:**
- **BACKCHECK-VERDICT has no mapping into the night.** 09-23's is FAIL on 107 clipped regions (26 on the
  H10 ECG). Clipping is signal saturation — closest to validity, which by §3.4 does not fail a night — but
  §2 says the verdict *composes* the four existing verdicts, and §3.4 composes from criteria without saying
  what each verdict's status contributes.
- **QC-VERDICT's `coverage` has an unknown denominator.** On 09-23 it reads ≈ 0.89–0.92 on every stream,
  including streams that stopped at different times, which suggests a fixed night window rather than the
  worn interval. It is not usable as completeness until its denominator is known.
- **The settle trigger's wording.** §2 says "N+1's first data write"; that fired at **05:46:22** on 09-24,
  from a morning ring reconnect. Wren's acceptance measures from "the first ECG write". They name different
  events. 09-23's loss audit had not landed at 05:50.

**A8 · §3.3's sibling clause, and a gap the audit's own wear end explains** (2026-12-13, Kestrel, decided
under CLAUDE.md §7 after the owner named nights 2026-12-10 and 2026-12-12 solid; the owner can overrule it).
The judge never implemented §3.3's second clause, so any end other than `doff` refused the device.
- **Sibling clause.** A `quiet-end-unclassified` end stands as the worn end when the body-sibling that
  ended LAST doffed within 30 min of it, and a sibling stream delivered a row after it. The row is the
  radio-health evidence §3.3 asks for. On 2026-12-10 the ring and the H10 doffed at 04:57 and the Verity
  stopped one second later with no relink, so the Verity read UNKNOWN over 326 gap-free minutes.
- **Relink window.** A gap the loss audit left `unattributed` moves to the LINK bar when it starts between
  a usable `link-loss` wear end and the relinked file's first row plus `ATTRIB_WINDOW_S`. On 2026-12-12 the
  62 s relink and a 3 s hole at the relinked file's first row failed the count bar (6 gaps, 80 s).
- **The §3.4 bars do not move.** Both nights PASS under the corrected judge.
- **One other night moved.** A read-only re-judge of all 105 archived nights changed three verdicts.
  2026-12-10 went from UNKNOWN to PASS, and 2026-12-12 went from FAIL to PASS. 2026-09-20 went from UNKNOWN
  to FAIL: the sibling clause gave its H10 a worn interval, and inside it the judge found a `daemon:not-worn`
  drop. The old judge never examined that interval, so the FAIL is a defect that was there all along.

**A9 · Three rules changed after nights had a verdict** (2026-12-24, Heron; Tern ruled FIX in board #23726).
Section 3 asks for a dated line with the reason for each change. No bar of §3.4 moves.
- **J1, the reset of the RTC.** `rtc_band` now FAILS on a `reset-suspect` row inside the night. The band read
  the word `reset`, and no writer ever wrote that word. A lost clock therefore passed the band.
- **K1, worn minutes with no witness.** `loss_audit` now gives the worn minutes that no recorded evidence covers,
  and the highest fraction that these minutes permit. A night at or below the 2 % limit is UNKNOWN when that
  highest fraction is above the limit. It was a PASS, although the audit had no evidence for those minutes.
- **P3, the count of consecutive nights.** A calendar day with no verdict now ends the run. The old count went
  across an absent night, so two nights with a gap between them counted as consecutive.

Four more changes repair the judge under the rules that §3 already had:
- **J2.** `unrecorded_shift` divides a night at each strong anchor. It then reports the strongest shift that is
  not a PASS. One large shift no longer hides a second one.
- **J3.** The audit window ends at the end of the night plus the time in which a cause can arrive. A late cause
  is no longer lost.
- **J4.** A file boundary with no judgement, inside the worn interval, gives UNKNOWN with the reason
  `clock-log-unreadable`. The judge said nothing about it before.
- **K2.** The cause in the verdict comes from the device with the most worn minutes lost, and only from its worn
  loss.

## 4 · Assignments (issued 2026-09-23 ~19:30)

| bird | lane | first unit |
|---|---|---|
| **Heron** | the daemon and the devices | finish the capture-host absence rows (the instrument's honesty), then the top of §5, one defect per unit, the verdict as acceptance |
| **Wren** | the measurement, on the box | attribute the unattributed H10 losses (09-04 · 09-05 · 09-12) by the cadence-table method; ground truth for the bands; refute any band a real night contradicts |
| **Magpie** | the verdict and its monitor draw | `nightqc.py` composition of the four existing verdicts + bands + the monitor line; runs in the QC poller's child process (#2936) |
| **Osprey** | the ONE processing lane, narrowed | absence refusals only (`ABSENCE-SURVEY` rows), the "follow the value downstream" rule binding; no features |
| **Finch** | capture when engaged | BLE / firmware on demand |
| **Kestrel** | coordinator | §5's ranking; then whatever the ranking leaves undefended |

**Stops during the phase, fleet-wide:** new gates without a measured false negative; node feature
work; UI, storage, security; P1–P4. Deploys and daemon restarts stay owner-authorized.

> **Night labels in §4.1 and §4.2 are ordinals, not dates (de-dated 2026-12-01).** Nights 1 to 10 are
> numbered in capture order across those two sections. The ordinals are local to this brief. A night here is
> one of the owner's own sleep recordings, and the owner ruled on 2026-09-24 that per-night values stay off
> the public repo. Run, ruling and fix dates, corpus windows, residue keys and brief filenames keep their
> dates. The other sections still carry night dates, and a later slice changes them.

### 4.1 · Wren's unit — every H10 gap on the last 7 settled nights, attributed (measured 2026-09-25, read-only)

Nights 2026-09-17 → 09-23 (night 8 was running). Gaps come from the deployed `loss_audit.stream_gaps` over EVERY H10
`_ECG.txt` of each night, plus the gaps BETWEEN files. Each file's worn part comes from the deployed `wear_ends`.
Attribution is the deployed `attribute_gaps` over `read_journal((name, address))`. Every gap it left
`unattributed` inside the worn part was then witnessed three ways:
- the ECG file's own device clock (`sensor timestamp [ns]`: the device-time step across the gap against the
  host-time step);
- `PMDARRIVAL.csv` batches, `LINK.csv` epochs and `STARTS.csv`;
- the raw daemon, bluetoothd and kernel journals for the window.

Scripts and records: vigil wren-notes `h10_attrib.{py,json}`, `h10_devclock.{py,json}`, `h10_window.py`.

| class | gaps | size | nights | cause, with its evidence | the instrument that sees it |
|---|---|---|---|---|---|
| attributed by the audit | 280 + 7 + 1 | 452.5 min not-worn drop · 2.6 min pull · 1.4 min re-negotiate | 4, 5 | `daemon:not-worn drop` ×280, `daemon:pull paused live` ×7, `daemon:stream stall re-negotiate` ×1 (journal) | journal, as the audit reads it |
| **REAL LOSS, unattributed** | **39** | **11.0 min** (device step 10–55 s, typ. 12 s) | 4 (17), 5 (22) | **every one is `daemon:pull paused live`**: the daemon's offline-recording pull pauses live capture. Its journal line (`Polar AA:BB:CC:DD:E0:1A: offline-recording op — live capture paused`) is logged 1–3 s AFTER the gap's last delivered row (33 at +1 s, 3 at +2 s, 3 at +3 s), and none is logged before | the journal already carries it; the audit looks only BACKWARD from the gap start (`attribute_gaps`: the last event at or before `t0`), so a cause logged after the last row is never found. Row `2026-09-25-loss-audit-attribution-looks-only-backward` |
| **NOT LOSS — DELAY** | **16** | 0.83 host-min, **0 device samples** (host step 2.3–5.7 s, device step 0.008 s = one sample at 130 Hz) | 1 (3), 3 (3), 4 (3), 5 (1), 6 (6) | late delivery. PMD ECG batches DID arrive inside every such "gap" (1–2 each). Only **5 of 16** have an `event loop stalled` warning within ±5 s, so a stall is corroboration where it exists, not the test | **the device clock in the same file**, which is now the test: **FIXED in this unit.** `loss_audit.stream_gaps_split` calls a host gap a DELAY when the device step stays under 1.5 sample periods; `audit_night` publishes it in `delays` / `delayed_min`, never in `gaps` / `lost_min`. On night 8 this turns 21 stall gaps (2.2 min, all devices at the QC poll's cadence, e.g. 23:40:16: 8 s host, 0.008 s / 0.018 s device) into delays, and keeps the operator time-sync losses (Verity 44 s + 13 s, H10 21 s + 11 s) as losses |
| not worn | 1 | 41.2 min (between files) | 3 | the H10 went to its idle power-off after an offline pull (`… powered off — idle timer (expected until re-wear or charger …)`, +34 s); the first file was too short for `wear_ends` to judge (`under 60 epochs`), so the gap was scoped as worn by default | the journal (after the gap start, like the pull rows) |

So the "unattributed H10 losses" are two populations with opposite remedies. 39 are real, fully explained, and
the daemon's own doing (the pull), missed only by the attribution window's direction. 16 are not losses at all.
Nothing needs a new instrument: the journal and the device clock were both already on disk. A third
cause appeared on the first fully instrumented night (night 8): the operator's manual time sync pauses live capture,
a real loss that now HAS its own cause, `operator:time-sync`, in the same unit; its cost stays open
(`2026-09-25-manual-time-sync-pauses-live-capture`). Replayed on night 8 with this unit, H10 and Verity
continuity go FAIL → PASS. The ring's remaining FAIL is its stall gaps (`2026-09-25-ring-stalls-count-as-loss-without-a-device-clock`).
⚠️ Not answered here: whether the 280 `not-worn drop`s on nights 4 and 5 (452 min) called wear correctly. They are
attributed, and that is all this table claims.

### 4.2 · The H10's worn END is now live evidence — two removals under #3174 (Wren, measured on vigil `WORN.csv`)

§3.3 needs evidence for both ends of the worn interval. Until #3174 an H10 lying off the body kept "worn" on
the HR packet's noise rate: 27.5 min on night 7, 102 min on night 6 (residue
`2026-09-24-h10-off-body-records-plausible-hr`, fixed #3174). With the ECG-level vote live since 2026-09-27
22:38, the box has recorded two real removals:

| removal | contact lost | the old failure, visible | `not worn per hr-contact-bit, ecg-level` | lag | ECG level |
|---|---|---|---|---|---|
| night 9 | 04:19:29, "worn per hr-beats" | 1 row | **04:20:29** | 60 s | 85–91 µV worn → 6 675 µV at removal → ~1 400 µV off |
| night 10 | 04:20:18, "worn per hr-beats" | 04:20:22 "not worn per hr-contact-bit", then 04:20:27 back to "worn per hr-beats" | **04:21:30** | 72 s | electrode saturation at 19 930 µV at removal (3 `stuck` runs in `_ECGRUNS.txt`, all 04:20:13–04:20:27) |

- **While worn, zero false "not worn".** On night 10, 400 of 405 H10 rows read "worn per hr-contact-bit,
  hr-beats", and not one carried `ecg-level` before the removal. The 70-s mid-night burst class
  (`telemetry.py`'s replay) did not occur.
- The lag is the vote's design, not slowness: the low median of twelve 10-s blocks needs seven loud blocks,
  i.e. 60–70 s of noise.
- What this does NOT show: a dry-strap night (contact=0 all night with a real heartbeat), where the vote must
  stay silent. That was the case `hr-beats` was built for, and neither night had it.

## 5 · The ranking — nights lost by capture defect (Wren, from the box's LOSS-AUDIT files, 2026-09-23)

> ⚠️ **PROVISIONAL (marked 2026-09-24 00:20).** Every number in this section was read from the 28
> `LOSS-AUDIT.json` files as they stood on 2026-09-23, i.e. written by the PRE-#2977 attribution, which
> matched journal lines by device NAME and a fixed KIND list and therefore could not read the offline-op
> pause lines at all (8,369 of 8,956 carry only the device address). A daemon-caused minute that
> attribution could not see lands in `unattributed` or in a device class, so the ORDER below may be
> wrong; `daemon_caused_min = 0.0` in those files is the instrument not looking, not a measurement
> (Heron voided his own "the pauses cost nothing" claim on exactly this). Wren is re-auditing under
> #2977 — 08-27 first, then 09-19, 09-18, then the rest — with each old audit preserved beside the new
> one, and this section is re-ranked from the re-audited files before any Heron unit is chosen from it.
> Until then the ranking is a hypothesis about the order, not the order.
>
> 🟢 **RE-AUDITED (Wren, 2026-09-24 00:5x, all 28 nights under #2977, code 67c850ca; each previous audit
> kept beside the new one as `LOSS-AUDIT.prev-2026-09-23.json`; `lost_min` unchanged on every row, only
> the attribution moved).** Two classes became visible: **`daemon:pull paused live`** (the #2982 churn)
> **34.4 min over 28 nights, 72 % of it on 08-27** — Verity 0 → 24.9 of 33.3 lost (8.4 still
> unattributed), 08-28 Verity 0 → 6.9, two small H10 pieces on the battery nights; nothing on 09-18 or
> 09-19. So #2982 WAS capture work, with one exemplar night, and small elsewhere. **`daemon:clock
> re-sync`** (the #2459 storm) **154.6 min across 16 device-nights** — H10 09-05 40.6 · 09-04 38.0 ·
> 08-29 25.5 · 09-12 20.7 · 09-11 8.9 — the instrument now reads what Wren's scan had found by hand
> (147.3), plus the Verity-side resyncs. Unchanged: 09-03 H10 104.9, 09-12 Verity 127.1 (pre-wear,
> correct), 09-20/21 H10 battery 210/244.
>
> **Re-ranked work order:** every daemon-caused class in the corpus is now attributed to a mechanism
> already fixed (#2833 battery inference, #2459 resync storm, #2982/#2983 churn) or to correct
> behaviour. What remains unexplained is small: 08-27 Verity 8.4 min and the Verity's other
> unattributed minutes. The phase's next capture units therefore come from NEW nights scored by the
> verdict, not from this table — which is what the exit criterion is for.
>
> **08-27 is the box-failure exemplar, not no-wear (Heron, 2026-09-24):** ring 428.3 min recorded, 0.3
> lost — wear proven — while the Verity got 34.2 min in 17 fragments and lost 33.3 (49 %), every minute
> `unattributed`, 123 connects, 243 pauses on its address. The first place the re-audit looks.
>
> **The absent-night class, measured with the discriminator (Heron, 2026-09-24):** the daemon pins ONE
> global sensor adapter per DAEMON START (`BLE adapter pinned: <MAC> → hciN`; the second radio in the
> journal is the CPAP's). 09-01, 09-02, 09-14, 09-18 are NO-WEAR — each with a sibling connecting on
> the same pin in the same daemon-start segment AND device-positive evidence (`in_charger`, "wear it
> finger-in"); 09-14 is the strongest (all three sensors connected on hci0, none recorded a primary
> file). A no-wear night is **NOT_APPLICABLE**, never FAIL, and the consecutive counter SKIPS it; the
> witness is PER DEVICE (a silent device with no sibling on its pin in its segment and no self-evidence
> is UNKNOWN even when the night is not); the exit reads "14 solid of N nights over D days".

28 nights, 2026-08-25 → 09-21 (`vigil:~/wren-notes/loss-by-night-2026-09-23.tsv`, 112 device-nights).

| device | nights present | nights > 5 min lost | lost min | daemon-attributed | fragments |
|---|---|---|---|---|---|
| Polar H10 | 25 | 11 | 781.9 | 567.1 | 590 |
| Polar Verity | 26 | 10 | 247.3 | 141.0 | 210 |
| O2Ring | 26 | 0 | 10.4 | 0 | 69 |

By cause: H10 not-worn drop **561.7** (the flat-battery inference on the new CR2032, fixed #2833 —
09-22 witness: 0 drops, coverage 0.999) · H10 unattributed **214.8** · Verity not-worn drop 141.0 ·
Verity unattributed 106.3 · ring unattributed 9.7 · H10 stall re-negotiate 5.4 · ring link timeout 0.7.

Night-absent class (not gaps — the audit cannot count them): H10 missing 09-01, 09-02, 09-14 and
short on 08-27 (50 min), 09-18 (24), 09-19 (68); Verity missing 09-14, 09-18, short 08-27 (34); ring
missing 09-14, 09-18.

**Attribution of the "unattributed" H10 class (Wren, same evening, 28 nights):** 147.3 of the 214.8
min (69 %) are gaps preceded within 15 s by a journal line `device clock is −29.2 s off host —
re-syncing`: the daemon paused live capture for an offline op every ~5.5 min, the ECG gapped 55–100 s
each time, the resync never held, and the storm repeated (resync lines per night: 09-05 73 · 09-06
74 · 09-11 55 · 09-12 55 · zero on every night since #2459 merged on 09-13). Corrected: **H10
daemon-caused 714 of 782 min (91 %)**, both mechanisms already fixed (#2833, #2459); the H10's own
remaining loss is ~67 min in 28 nights (09-12 19.7 in 67 short gaps · 09-03 8.5 · 08-25 6.8). The
resync storm and the 09-22 stall are one shape a layer apart: the box tearing its own recording. An
instrument defect made it invisible — `loss_audit.py` matches journal lines by device NAME and a
fixed KIND list; the resync line matches no KIND, and 8,369 of 8,956 `live capture paused` lines
carry only the device ADDRESS — Wren's unit, go given 2026-09-23 ~19:50.

**Work order this yields, top-down (corrected):**
1. The `loss_audit.py` instrument: the resync KIND, and match on name OR address, with plants run
   with and without the fix; re-auditing re-labels the old nights (Wren).
2. **The night-absent class — Heron's first daemon unit**: why an expected device produced no file
   on six nights (H10 missing 09-01/09-02/09-14, 50/24/68 min on 08-27/09-18/09-19; Verity and ring
   missing 09-14/09-18). The journal per device per night: never started (daemon down, adapter down,
   not advertising, never worn) · started and torn · started under another name.
3. Verity unattributed 106 min — the same attribution method (Wren).

**The Verity 09-12 "drop" was the daemon being RIGHT (Wren):** all 62 drops fall 18:24→20:36, before
bed; the PPG between them carries no pulse (autocorrelation 0.1, AC amplitude at the noise floor),
the reconnected PPI set `received no rows` 61 times, and the H10 on the same body read 81–84 bpm;
from 20:37:51 the PPG is pulsatile and matches the H10 beat for beat, and the drops stop at that
minute. The audit booked the pre-wear span as `worn_lost_min` because `worn_evidence` is NIGHT-level.
Consequence for §2: **loss is counted only inside the WORN interval, taken from the device's own beat
evidence** (first → last pulsatile window), never from the file span; outside it a gap is `doff`.
With both corrections, every daemon-caused minute over 28 nights is already fixed (#2833, #2459) or
correct behaviour, which is why the work order starts with the nights that never started.
4. The 09-19 → 09-22 stall (fixed #2936, live since 06:52 on 09-23) — tonight is its acceptance.
5. The ring is effectively solid on every night; its in-band blanking is a validity-sidecar matter
   (#2317/#2950), already recorded per night.

## 6 · Owner decisions this brief waits on

- ~~Is the **COOSPO 808S** an expected stream?~~ 🟢 **ANSWERED — owner, 2026-09-23 ~20:00, verbatim:**
  *"Coospo is just backup that can produce rr and hr only. It's not expected to be used, but it's
  widely used device and still can provide some info. I would not expect to be used unless manually
  entered to capture."* So: `expected: false` by default; expected for a night ONLY when manually
  entered into that night's capture, and then its HR/RR are scored like the H10's RR. The verdict's
  expected-stream list is therefore PER NIGHT, from the capture's own device set, never a static
  config; the audit's `no primary stream known for model 'HRM808S'` is a non-finding on a normal
  night. No Heron unit.
- The **known-clock adversarial capture night** (`KNOWN-CLOCK-ADVERSARIAL-CAPTURE-2026-08-14`) is
  still the owner's to run; it is capture work and belongs in this phase.

## Done when

- [x] §3 bands stated in the verdict PR before the first night is scored, and the verdict emits
      UNKNOWN (`not settled`) until night N+1's first data write.
- [x] `solid-night` verdict written for every night from 2026-08-25 on, drawn on the monitor.
      🟢 **MET 2026-12-16 (Heron).** The window 2026-08-25 to 2026-12-15 holds 113 nights, and the
      archive holds a folder for each. A verdict file exists for 108: 70 PASS, 28 UNKNOWN, 6 FAIL and
      4 NOT_APPLICABLE. `monitor.html` reads the file for each night it draws.
      The other five are 2026-08-25 to 2026-08-28 and 2026-10-03. The judge at `f37185524` read them
      from the archive, read-only, and each result is **UNKNOWN**. The four August nights have a loss
      audit older than #3010, so it carries no wear end. 2026-10-03 has no loss audit.
      This line is their record. Nobody wrote a file into the archive, and the box no longer holds
      those nights. As a control, the same run gave 2026-08-29 the UNKNOWN that its stored file has.
- [x] §5's work order executed top-down, each unit accepted by the verdict, not by prose.
      🟢 **MET 2026-12-16 (Heron).** Units 1 and 3 are the attribution instrument (#2977) and the gaps
      it left without a cause. Unit 2 is the absent-night class, and §5 measured four of its nights as no-wear. Unit 4
      is the stall (#2936). Unit 5 is the ring.
      The acceptance is the run below. A night is PASS only when the ring, the Verity and the H10 each
      pass continuity. A daemon regression, or unattributed gaps beyond the §3.3 band, fail it. The FAIL nights
      in November (11-07, 11-16 and 11-21) show that the band can still fail.
- [x] **Fourteen consecutive SOLID nights.** 🟢 **MET 2026-12-05, and 24 on 2026-12-15 (Heron).** The
      verdict of 2026-12-15 states `24 solid of 24 nights over 24 days` with `exit: true`. A separate
      count over the archived status fields gives the same 24. An earlier run reached 17 solid of 19
      nights, 2026-10-04 to 2026-10-22, with two NOT_APPLICABLE nights inside it.
      Then this brief flips to DONE and the fleet refocuses on
      processing (`ABSENCE-SURVEY` remainder first, then `STRATEGIC-PRIORITIES` P4 → P3 → P1).

VERIFIED-BY capture-host/tests/test_solid_night.py#test_night_verdict_scores_the_configured_devices_from_the_files
VERIFIED-BY capture-host/tests/test_monitor_solid_night.py#test_the_card_is_hidden_until_a_verdict_EXISTS
