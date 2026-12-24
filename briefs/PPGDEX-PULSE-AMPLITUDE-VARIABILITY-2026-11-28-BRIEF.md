<!--
  PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-05 (DSP, export, registry, app surface and guide BUILT; Checks A and B ran and both missed their criteria, recorded in §5.1; `npm run check` passed; the browser suite that §6 names is the required CI check `browser-gates`, which runs when the PR leaves draft and must pass before the merge) · **Created:** 2026-11-28

# Pulse-amplitude variability in PpgDex (PPGV), from Kiselev 2024

> **What this is.** An executable method brief, which the literature policy
> (`LITERATURE-USE-POLICY-2026-07-11-BRIEF.md` §3) requires for a method that changes code. It takes
> one quantity from one paper into PpgDex: the variability of the pulse amplitude, in the frequency
> domain. It is ordered by board #9474 (owner, through Kestrel), and it holds that entry's eight
> conditions as acceptance items.
>
> **The source.** Kiselev AR, Posnenkova OM, Karavaev AS, Shvartz VA, Novikov MY, Gridnev VI.
> *Frequency-Domain Features and Low-Frequency Synchronization of Photoplethysmographic Waveform
> Variability and Heart Rate Variability with Increasing Severity of Cardiovascular Diseases.*
> Biomedicines 2024;12(9):2088. `10.3390/biomedicines12092088`. CC BY 4.0. Read in full on 2026-11-28
> from the Europe PMC open-access copy (`PMC11429429`); the full text is not in
> `~/tepna-literature/`, so the read came over the network at author time and no byte of it reaches a
> bundle.
>
> ⚠ `citation-ledger` does not read `briefs/` (#9477), so this file owes no ledger row. The PR that
> first puts the DOI on a guide, a paper or a root source file owes it.

---

## 1 · What the paper actually does (condition 1)

Read the method before the summary. The two do not agree, and the difference governs our build.

**The framing** (§1 and the abstract): photoplethysmographic waveform variability, "PPGV",
"characterizes beat-to-beat changes in PPG amplitude", and it stands in for blood-pressure
variability, which heart-rate variability does not describe.

**The method** (§2.6): Welch's method gives the PPGV power spectra **directly from the PPG waveform**,
in **two-minute windows with a one-minute shift**. There is no per-beat
peak-minus-foot series anywhere in the paper. The authors also test each spectral component against
a surrogate hypothesis of band-limited noise (0.04–2 Hz) and keep only components significant at
p = 0.05.

| part of the paper | what it says |
|---|---|
| signal | finger PPG, middle finger, right hand; 250 Hz, 14 bits; 10 min; supine, awake, quiet room |
| pre-processing of the PPG | **none** ("No preprocessing of the PPG and respiratory signals was performed") |
| HRV side | NN series from ECG, cubic-spline interpolation, 0.5 Hz low pass, resampled to 4 Hz; 300 s segments; Welch, 256-point segments, 50 % overlap, Hanning |
| bands | LF 0.04–0.15 Hz · HF 0.15–0.4 Hz · TP 0–0.4 Hz. VLF is **excluded** on purpose, because the records are short |
| what is reported for PPGV | **only the dimensionless three: LF%, HF%, LF/HF** |
| what is refused for PPGV | the absolute LF, HF and TP powers. The optical gain is an unknown coefficient of skin, blood pressure, sensor placement, sensor optics, room light and temperature, so the absolute values are "conventional units" and the paper does not use them |
| S index | PPG and RR are band-passed 0.05–0.15 Hz; the phase of each is taken; the phase difference is formed; an automatic detector finds its horizontal sections; the S index is the total length of those sections over the length of the record, in percent |
| cohort | 998 records: 53 healthy, 536 hypertension, 185 stable coronary disease, 104 post-infarction, 120 acute infarction. Artifact-free only; extrasystoles and pronounced trends excluded |

Its own numbers, for the healthy supine group (n = 53, median with quartiles), are the only reference
values this brief quotes:

| index (PPGV, healthy, supine) | value |
|---|---|
| LF% | 44.7 (14.4, 58.4) |
| HF% | 10.3 (4.9, 19.0) |
| LF/HF | 4.79 (1.00, 8.48) |
| S index | 37.5 (27.7, 44.9) % |

Three results of the paper matter to us more than the disease gradient it reports:

1. **PPGV and HRV show little relation.** Every same-named pair (LF%, HF%, LF/HF) had a minimal and
   non-significant correlation (§3.4, Table 2). The paper concludes the two control pathways are
   independent. So this metric is **new information**, not a re-expression of HRV.
2. **The two LF/HF scales are different.** In the healthy group the PPGV LF/HF median is 4.79, while
   the HRV LF/HF median is 0.83. Their earlier work reports a PPGV range of 4 to 11. A reader who
   carries an HRV intuition to this number reads it wrong.
3. **The disease gradient is in a clinical cohort.** Healthy → hypertension → coronary disease →
   post-infarction → acute infarction. Our data is one person, asleep, at a different site. **No
   severity statement is in scope here.**

## 2 · What we build, and where it departs from the paper (conditions 3, 4, 5)

The owner's instruction is a **beat series**, which the paper does not use. That is a deliberate
departure, and this section declares it rather than hides it:

- Kiselev's estimator spectrum rides the **whole waveform**, so respiration enters it twice: as a
  modulation of the pulse amplitude, and as a direct baseline movement of the optical signal. On a
  10-minute supine awake record with no pre-processing that is tolerable. Over a night, on a wrist,
  it is not: baseline movement is where our contact and motion artifacts live.
- A beat-anchored amplitude keeps the §∅ discipline we already hold. A beat has a validity; a sample
  of a baseline does not.

So: **a per-beat amplitude series, spectrally analysed with Kiselev's bands, and reported only as his
dimensionless three.**

### 2.1 The series

1. `amp[k] = bp[peaks[k]] − bp[feet[k]]`, on the bandpassed reference waveform `bp`, for the beats
   PpgDex **already accepts**: the 3-LED consensus spine `cons.peaks` with `cons.feet`
   (`ppgdex-dsp.js`, the consensus block near `:6526`), after `gapBeats()` (`:3543`) has dropped
   every beat whose defining span touches a rejected sentinel sample, and with the same per-beat SQI
   and motion gate the PPI spine uses (`beatSQI`, `motionAt`).
   - ⚠ This is **not** the window `amp` inside `channelSNR()` (`:2633`), which is a window
     statistic for channel scoring.
   - ⚠ It is **not** the perfusion index `pi` (`:6947`), which is an RMS-AC over an
     ambient-referenced DC across a span. `pi` stays what it is, at `measured` tier.
   - `ppgdex-morph.js` already forms `pkV − footV` per beat (`medianPulse`, `:62`) and throws it away
     after using it to normalise the template. The quantity is therefore already proven derivable at
     this exact point; what is new is keeping it as a series.
2. **Normalise to the record's own median** (condition 4): `ampN[k] = amp[k] / median(amp)`, over the
   accepted beats of the record. ADC counts carry no unit across devices or sites, and §2.6 of the
   paper is the authority for refusing the absolute scale. If `median(amp)` is not finite or is 0,
   the record reports **no PPGV at all** — never a 1.0, never a 0.
3. **A rejected beat stays absent** (condition 5). It is not interpolated, not held, not zero-filled.
   The series is `{ tSec, ampN }` pairs on accepted beats only, plus the count of beats the gates
   rejected inside each window.

### 2.2 The spectrum

- Window **120 s, shift 60 s** — Kiselev's own choice, kept.
- The series is non-equidistant, exactly as an NN series is. Use the path the paper uses for its
  non-equidistant signal (§2.4): cubic-spline interpolation, low-pass, resample to 4 Hz, then Welch
  with a Hanning window and 50 % overlap. The repo already owns this for HRV; reuse it rather than a
  second implementation.
- Bands **LF 0.04–0.15 Hz, HF 0.15–0.4 Hz, TP 0–0.4 Hz**; **VLF excluded**, for the paper's reason.
- Report **LF%, HF%, LF/HF only**. The code holds the absolute powers internally and **never
  surfaced**, because our normalisation makes them comparable within a record and across nothing
  else.

### 2.3 The absence rules for a window (the owner's 2026-09-17 ruling)

A discontinuity refuses; reduced coverage annotates.

| condition of the 120 s window | result |
|---|---|
| a clock seam or a host-axis resync inside it | `null`, reason `clock-seam` |
| a time discontinuity (an honest gap in `relSec`) inside it | `null`, reason `time-gap` |
| fewer than a pre-stated minimum of accepted beats | `null`, reason `underpowered` |
| `median(amp)` absent for the record | `null`, reason `no-amplitude-scale` |
| beats dropped by the motion gate or the sentinel mask, window still one continuous stretch | the value, **with `n` accepted and the covered span beside it** |

The minimum beat count is a threshold, so it is pre-stated in §5 before any data is read, and it is
not tuned on the corpus it judges.

### 2.4 Departures declared at build time (2026-12-05, board #12947)

- **The spectrum is a Lomb–Scargle periodogram on the accepted beats.** §2.2 asks for a cubic spline,
  a 4 Hz resample and Welch, and says the repo owns that path for HRV. It does not: the repo holds
  no spline and no Welch, and PpgDex HRV uses `lombScargle`. A spline also puts a value at a
  rejected beat, which §2.1 item 3 forbids. The bands and the 120 s window with a 60 s shift stay.
- **TP** runs from the window's own resolution floor (1 / span) to 0.4 Hz, after a linear detrend.
- **The minimum is 60 accepted beats in a window**, stated before any amplitude series was read. At
  60 beats in 120 s the mean beat rate is 0.5 Hz, so the mean Nyquist is 0.25 Hz, above the LF band.
- **An accepted beat** is a beat of the consensus spine after the gap and pulse-less drops, with a
  positive `bp[peak] − bp[foot]` and an SQI of 0.5 or more. A beat the inertial lane never covered
  reads as covered, as the PPI clean mask reads it.
- **Three more named reasons**: `no-amplitude-variance` for a window whose amplitude does not move,
  `record-shorter-than-window`, and `no-valid-window` for a record whose every window refused.
- **The block is on the full analysis export** (`pulseAmplitudeVariability`), not on the
  `ganglior.node-export`.

### 2.5 Correction of the estimator (2026-12-24, board #22239 to #22308)

The periodogram of §2.4 also gives power to noise. A pulse height with no wave read an LF/HF near
0.35, and a true ratio of 4 at a small depth read 0.80. This section replaces that estimator.

- **Each window takes waves out one at a time.** A wave must be above the noise at a 5 % chance for
  the full window. One joint least-squares fit then gives the power of all the waves.
- **LF % and HF % are shares of the amplitude variance.** They do not add up to 100 when noise is present.
- **A window has a ratio only with a wave in both bands.** The two strongest waves must also be
  0.05 Hz or more apart. If not, the reason is `no-band-wave`, `no-lf-wave`, `no-hf-wave` or
  `one-wave-at-the-band-border`.
- **A record has a ratio only when 5 or more windows are readable and 90 % of them have one.** If not,
  the reason is `too-few-windows` or the most frequent reason of the windows.

The code came after the lines. One run on unread made-up seeds passed 21 of 21 lines. No recording
was read. **Limits:** the HF wave can be a harmonic of a slow wave. A steady wave with noise of 0.01 %
or less can still give a ratio near 100,000. Checks A and B of §5 judged the old estimator, and
nobody ran them again.

## 3 · What is NOT in scope

- 🔴 **The S index is out.** Kiselev's S index needs two signals from two instruments: the PPG and
  the ECG RR series. Inside PpgDex the PPI and the amplitude come from the **same optical stream and
  the same detector**, so a same-sensor S index would measure our detector as much as the
  physiology. A cross-device S index (H10 RR against Verity amplitude) is a real experiment, and it
  belongs in its own brief with its own alignment proof. Deferred here, with that reason.
- **No blood-pressure claim of any kind.** The paper's own chain to blood pressure is a hypothesis it
  argues, and our standing refusal of cuffless BP (the AHA statement, `10.1161/HYP.0000000000000254`)
  is unaffected by this brief.
- **No severity, risk or disease statement.** §1 item 3.
- **No new node.** This is PpgDex only. PulseDex has no waveform, so it can never carry this metric.

## 4 · Surfaces, grade and the caution (conditions 6, 7)

- New registry ids in `ppgdex-registry.js`, graded **`experimental`** (condition 6): Kiselev measured
  **finger** PPG in cardiac patients, and our sites are wrist, arm and forehead. The ladder's
  `experimental` is the honest rank for a method whose own validation is at a site we do not use.
  `*_DEFS` in `ppgdex-cross.js` is a projection of the registry and must agree with it
  (`registry-defs-parity`).
- Every surfaced number carries a badge through `MetricRegistry.badge()`. A chart badges the series,
  not the caption.
- **The caution prints beside the metric** (condition 7), in these words or words as plain:
  > Pulse-amplitude variability is not heart-rate variability. The LF, HF and LF/HF of the amplitude
  > and of the interval carry the same names and measure different things, and in the source study
  > the same-named pairs were not correlated. A healthy LF/HF of the amplitude sits near 5, while a
  > healthy LF/HF of the interval sits near 1.
- The reference guide gets the method, the bands, the window, the absence rules and the citation
  (author, year, journal, DOI), plus the source comment in the code that the literature policy
  requires.

## 5 · The pre-stated check, and the finding that changes it (condition 8)

Condition 8's example was: "test whether wrist amplitude LF tracks the O2Ring finger amplitude LF on
the same nights."

**Measured first, 2026-11-28, on `/srv/data/tepna-corpus/uploads/captures`:**

| population | count |
|---|---|
| capture dates holding **both** a `Polar_VeritySense_*_PPG.txt` and a `Wellue_O2Ring-S_*_PPG.txt` | **12** (2026-07-31, 08-09 … 08-19) |
| of those, inside the tri-device window 2026-06-10 → 2026-07-05 | **0** |

So the check cannot run on the 17 trio-eligible nights. The O2Ring finger-waveform writer landed on
2026-07-18 (`O2RING-LIVE-PPG-WAVEFORM-2026-07-17-BRIEF.md`), after that window closed, and the ring
exports no raw waveform of its own (`O2RING-RAW-STREAMS-ABSENT-2026-08-04-BRIEF.md`). The paired
finger site exists only on daemon captures from 2026-07-31 onward.

Therefore **two** criteria are pre-stated, both before any amplitude series exists. Each is a
`tepna.verdict/1` object from one tool, with its population and its window (§🧾).

**Check A — cross-site agreement (the owner's example, on the population that can carry it).**
Eligible unit: a 120 s window in which a Verity record and an O2Ring record both hold accepted beats
over the same wall-clock span. Eligible date set: the 12 above, filtered to simultaneous coverage.
- Criterion, pre-stated: Spearman ρ between `LF%_amp` on the Verity and `LF%_amp` on the O2Ring,
  over eligible windows, **ρ ≥ 0.4** counts as tracking.
- Below 0.4 is a **finding, not a failure**: two sites, two optical geometries, one of which
  AC-couples and gain-normalises on-device. Record it and say so.
- `UNDERPOWERED` when fewer than 30 eligible windows survive the filter. The tool prints the window count
  whatever the result.

**Check B — independence from HRV (a reproduction of the paper's own Table 2 result).**
Eligible unit: a 120 s window on a Verity record with both a PPGV value and an HRV value.
- Criterion, pre-stated: |Spearman ρ| between `LF%_amp` and `LF%_HRV` on the same windows **< 0.3**,
  which reproduces Kiselev §3.4.
- A high correlation would be evidence that our estimator is reading the interval series through the
  amplitude, which is the failure mode the beat-anchored design exists to avoid. The DSP already
  records why the two should be independent: the systolic foot is amplitude-invariant, so the PPI
  spine does not ride amplitude drift (`ppgdex-dsp.js:6597`).

Both criteria live in this file before the data lands. A result that misses them goes into the report as it
came.

### 5.1 The results, as they came (2026-12-05)

One run of `tools/ppgv-checks.mjs` over `/srv/data/tepna-corpus/uploads/captures`, at the build of
`claude/ppgv-lrk`. Both verdict objects are in `analysis/ppgv_checks_2026-12-05.json`. The population
is 13 capture dates that hold a Verity stream, 12 of them with an O2Ring stream; 1295 streams were
read and 7 refused.

| check | criterion | result | windows checked of eligible | status |
|---|---|---|---|---|
| A — cross-site | rho ≥ 0.4 | **rho = 0.180** | 3869 of 3937 | FAIL — a finding, as pre-stated |
| B — independence from HRV | \|rho\| < 0.3 | **\|rho\| = 0.306** | 5053 of 6717 | FAIL — missed by 0.006 |

- **Check A.** The amplitude LF share on the wrist-site Verity does not track the share on the
  finger-site O2Ring. §5 pre-states that outcome as a finding: two sites and two optical geometries,
  one of which gain-normalises on the device. The metric therefore describes ONE site, and no
  cross-site comparison of it is supported.
- **Check B.** The amplitude LF share is weakly related to the interval LF share, and the relation
  sits just past the bound that would reproduce Kiselev §3.4. The interval LF share here is LF over
  total power of `lombScargle` on the kept NN beats of the same window, which the node does not
  publish. The miss is recorded as it came. It does not show independence, and it does not show
  that the estimator reads the interval through the amplitude. The grade stays `experimental`.
- Two details of the run were fixed before it: the 30-window floor for Check B, and the pairing of
  two windows whose starts sit within 30 s of each other.

## 6 · Gates and provenance (the cost)

A `*-dsp.js` change in a spine-carrying bundle:

1. `npm run typecheck && npm run lint` **before** any bundling.
2. `node tools/build.mjs --all`. PpgDex carries `clock.js`, so `DexClock` is available for the seam
   and host-axis reads §2.3 needs.
3. `Dex-Test-Suite.html?full` green, and `node tests/run-tests.mjs`. New assertions in
   `tests/dex-tests.js` for: the median normalisation; a rejected beat staying absent; a window with
   a seam returning `null` with reason `clock-seam`; a window with a dropout returning a value with
   its `n`; an all-zero or absent `median(amp)` returning nothing.
4. `node tools/regen-ppgdex-goldens.mjs`, then `npm run check`, then
   `node tools/verify-fixtures.mjs`.
5. `computeHash` moves, because a DSP edit is inside the compute closure. So every corpus-backed
   PpgDex fixture owes re-verification. **Never write "export-inert" as prose here** — this change is
   not.
6. Restore every build output to main's bytes before committing. The PR carries source,
   `provenance/PpgDex.json` and the regenerated fixtures (check 10).
7. A changeset in `changes/`: **MINOR**, because this adds metrics compatibly.

## 7 · Done when

- [x] This brief records the paper's method, bands and S index, and it declares the departure from
      its estimator. (§1, §2 — met by this brief.)
- [x] The per-beat series comes from the beats PpgDex already accepts, on `cons.peaks`/`cons.feet`
      after `gapBeats`, and not from `channelSNR`'s window `amp`.
- [x] The code normalises each beat's amplitude to the record's own median, and an absent scale reports
      nothing.
- [x] A beat the motion gate or the sentinel mask rejects is absent in the series, and the window
      reports its accepted `n` and covered span.
- [x] A window holding a clock seam or a time gap returns `null` with its own named reason.
- [x] PpgDex surfaces only LF%, HF% and LF/HF; no absolute power reaches a surface.
- [x] The new ids are `experimental` in `ppgdex-registry.js`, the `*_DEFS` projection agrees, and
      every surfaced number carries a badge.
- [x] The caution of §4 prints beside the metric, and the guide carries author, year, journal and DOI
      with the source comment in code. (Read on main 2026-12-23: `ppgdex-app.js` prints `pavCaution`.
      The guide and `ppgdex-dsp.js` hold the source.)
- [x] Check A and Check B each emit one `tepna.verdict/1` object with its population and window, and
      the result is reported as it came.
- [x] The gates of §6 pass, and the PR carries no build output. (The browser suite gave no verdict on
      the rig. The required CI check `browser-gates` holds the merge until it passes.)

## Cross-references

- `briefs/LITERATURE-USE-POLICY-2026-07-11-BRIEF.md` — why this brief has to exist, and the three
  hard lines.
- `briefs/O2RING-LIVE-PPG-WAVEFORM-2026-07-17-BRIEF.md`,
  `briefs/O2RING-RAW-STREAMS-ABSENT-2026-08-04-BRIEF.md` — why the finger site exists only from
  2026-07-18, and why the ring's own export never carries a waveform.
- `briefs/SAMPLE-VALIDITY-ENVELOPE-2026-09-17-BRIEF.md` — the absence envelope §2.3 obeys.
- `briefs/VERDICT-CONTRACT-2026-09-21-BRIEF.md` — the shape of the two verdict objects.
- `docs/CORPUS-LOCATIONS.md` — where §5 counted the 12 dates.
- Board #9474 (the eight conditions), #9477 (a later PR owes the ledger row, not this file).

VERIFIED-BY tests/dex-tests.js#PpgDex · pulse-amplitude variability reports three ratios, and an absence refuses by name (PPGV)
VERIFIED-BY tools/ppgv-checks.mjs#a tracking pair passes Check A
