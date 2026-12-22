<!-- SPDX: Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
**Status:** IN-PROGRESS — 2026-10-19 · **2026-12-22 (Heron), re-read against main:** the ACC join of item 5 is done since 2026-11-23, and #4444 fixed the headerless row. Three things stay open. The band item ships no per-band minimum duration, because that waits for a measured gap distribution. The occlusion experiment of §6 waits for a deliberate capture. The comment of item 12 still reads "Three co-located photodiodes" at `ppgdex-dsp.js` `CONSENSUS POLARITY`. That edit moves the `computeHash` of PpgDex, so it owes a fixture re-verification. · (NOT owner-blocked: the decision was answered 2026-09-06 — YES, exported values may move, all eight punch-list items approved in sequenced order. What remains is EXECUTION of those items; verified 2026-09-20 that approval ≠ landed. Executable by the fleet) · ⚠️ **API-LANE TRIAGE 2026-11-04 — RE-VERIFIED BY MAGPIE, NOT TAKEN ON ITS WORD.** Eleven items re-verified and three superseded. The lane cited a probe the repo does not hold, so I rebuilt it, reproduced its figures, and found a defect beside them: with no header `parsePPG` re-resolves its layout per ROW, so a junk field shifts the layout past the row-atomic guard this brief's own item added. Row `2026-11-04-a-headerless-ppg-row-resolves-its-own-layout-and-swallows-the-junk` logged. The ACC join and the per-band minimums stay open, and the occlusion ramp stays capture-gated. · **Created:** 2026-07-21 · **TRIAGED 2026-09-25 (Osprey): re-verified against `OWNER-DECISION-QUEUE-2026-09-03` — NOT owner-blocked, and the queue itself says so.** The queue's 2026-09-17 re-verification records this brief as *"answered directly"* on 2026-09-06 (*"YES, PpgDex's exported values MAY move, and all eight open punch-list items are approved"*) and reclassifies it as *"an engineering programme now, not a decision"*. So no owner call is outstanding and the remainder is fleet-executable, exactly as the 2026-09-20 stamp says. ⚠️ Carried forward for whoever executes: this brief is `BRIEF-CODE-ANCHOR-CHECK`'s motivating case — a punch-list item quoted `ppgdex-dsp.js:1999-2002` after #2333 deleted it — so re-read every anchor against the tree rather than against the brief's own text. Status unchanged. · **EXECUTED 2026-10-19 (Magpie): the median-pulse foot item LANDED** — the foot now comes from `det.feet` and the template is wide enough to hold the rise; the fixtures moved their two hash fields and no measured value, because morphology never reaches the node export. The rest of the punch list is unchanged and ticked in the landing order below, so the status stays IN-PROGRESS. · **RECORDED 2026-10-19 (Magpie): the `filtfilt` padding item had ALREADY LANDED on 2026-08-21 in #1614** and the punch list still read it open, so the next session opened a worktree for work already on `main`. Its section now records what shipped, including the half the author measured and dropped. No code moves in that diff. · **EXECUTED 2026-10-19 (Magpie): whole-night channel scoring LANDED (§4 #6 EXECUTED) — the scorer reads every 20 s window and ranks on the p25.** · **EXECUTED 2026-10-19 (Magpie).** The perfusion index LANDED. Its denominator now divides by the light, not by the detector's zero-light pedestal. Each epoch integrates its own span instead of repeating one whole-record number. The row's "2.0–3.4×" is wrong as written. Measured over the Verity nights of this corpus the correction runs 0.78–3.90×, median 2.02×, and 1.14–177× within one night. Status stays IN-PROGRESS. · **EXECUTED 2026-10-19 (Magpie): #2 treatment (2) LANDED (#3687).** DFA-α1 and sample entropy now segment at a dropped interval and pool inside the estimator. Both had read `null` on every Verity night of this corpus, so neither had ever shipped a value. Treatment (3) stays open, because `cvhrFromNN` reaches ECGDex. Status stays IN-PROGRESS. · **MEASURED 2026-10-19 (Magpie): #10 is NOT SHIPPED — see §✗ #10.** The group delay the row names is real and measured. Centring the ONE-BEAT average reads a planted 48 bpm waveform as 106.57 bpm, the 2× harmonic. Centring the short average alone is safe and changes nothing the acceptance endpoint can see: the jitter median reads 4.93 ms over nine nights for all three variants. The symmetric window the row pairs with the change has nothing to find. The code is unchanged and the item reads ✗ in the landing order. Status stays IN-PROGRESS. · **EXECUTED 2026-10-19 (Magpie): #11 LANDED.** A band whose upper edge sits at or below the covered span’s resolution floor now reads `null` with a named reason, and a band that loses only its lower edge keeps its value and carries `spanSec`. Measured over the Verity nights of this corpus, no epoch refuses — the shortest covered span sits well above every band’s threshold — while every band-reporting epoch carries a truncated VLF that now reports its support. §#11 holds the counts and the spans. #11 landed ahead of #5, which is the ACC item and sits in another lane. Status stays IN-PROGRESS. · **MEASURED 2026-10-19 (Magpie): #9 is NOT SHIPPED — see §6.5.** Experiment E-2, named in §6, now carries its apparatus, `tools/ppg-autogain-e2.mjs`, and the row's unsourced *"net benefit ≈ 0"* has a measurement behind it. Over the wrist recordings a stated size rule finds in this corpus, a level-step window costs a median 0.459 ms of rMSSD. Counting only the steps that leave the pulse AC alone — all that autogain can explain — four in five of those steps drop out as motion-shaped. The median falls with them to 0.147 ms, under the pre-stated bar. The section named above holds the counts. The code is unchanged and the item reads ✗ in the landing order. Status stays IN-PROGRESS. · **EXECUTED 2026-10-19 (Magpie): #2 treatment (3) LANDED, and the row asked for the wrong half.** The hole was already in the time axis: `tt` is gap-accumulated, and the detector holds the last rate flat across it. The per-second MASK is what the two nodes did not share. ECGDex drops an event stamped on a second a dropout spans. `cvhrFromNN` did not, so the same beats could yield different event counts on the two indices the Integrator corroborates against each other. `cvhrFromNN` now takes the mask, and the two nodes agree on every case of a planted battery that `tools/cvhr-gap-edge.mjs` carries. A HOLE EDGE ⚠️ STILL ADDS EVENTS in BOTH nodes, on covered seconds, because the band-pass support reaches across the boundary. Logged as residue, not repaired here. §#2 treatment (3) holds the counts. Status stays IN-PROGRESS. · **EXECUTED 2026-11-23 (Heron): #5 COMPLETED — the per-file fs half landed.** The ~2 s gravity low-pass and the posture `need` floor now read the native rate. The floor was the session average, so it fell with the packet loss it judged. It refused corpus windows over one dropped packet. `GRAV_MIN_COVER` now states the fraction, measured against a bimodal distribution. §✅ #5 holds every count. Status stays IN-PROGRESS. **Residue:** 2026-10-19-the-ppi-jitter-endpoint-cannot-see-a-2x-harmonic

# PpgDex optical algorithm — deep dive, ECG-validated baseline, and the ranked change list

> **What this brief is.** A full-stack review of how PpgDex processes the Polar Verity Sense raw optical
> stream (3 green LED pairs + ambient, ~176 Hz), settled against (a) the manufacturer's own documentation
> and hardware, (b) the peer literature, and (c) **20 nights of paired chest-ECG ground truth measured on
> this corpus**. It supplies the numbers the earlier PPG briefs asserted without measurement, and it
> **refutes two of them**. Every claim below is tagged `[POLAR]` (manufacturer doc / staff / datasheet),
> `[LIT]` (peer literature, author·year·venue·DOI), `[CORPUS]` (measured here), `[CODE]` (read from
> source), or `[OPEN]` (not established).
>
> **Reading order:** §1 settles the hardware (kills several proposals outright), §2 gives the measured
> baseline, §3 is the refuted list — read it before proposing anything — §4 is the ranked change list,
> §5 the acceptance gates.

---

## 0 · Relationship to the existing PPG briefs

- **`PPGDEX-MULTICHANNEL-FUSION-2026-07-18-BRIEF.md`** — its executed **§4 (degenerate-channel guard)
  stands and is correct**. Its **unexecuted Phases 1–2 (ambient subtraction, linear channel combining)
  are REFUTED by measurement** — see §3.1 and §3.2. That brief's premises were partly mismeasured: it
  reports cross-channel *r* 0.62–0.68, this corpus measures **0.95–1.00 in the pulse band at zero lag**
  (§1.2), and the Lee'18 SVD-fusion result it leans on came from a different sensor geometry. Do
  not execute Phases 1–2 as written.
- **`PPGDEX-OPTICAL-DETECTOR-AND-SIGMA-REDERIVE-2026-07-11-BRIEF.md`** — the cadence-adaptive refractory
  it introduced is **vindicated** and is the single most valuable thing in the DSP (§2.3).
- **`PPGDEX-BEAT-DETECTION-PERF-AND-HRV-FIDELITY-2026-07-02-BRIEF.md`** — the TERMA cutover stands; the
  detector is at the top of the field and is **not** the bottleneck (§3.4).
- Papers produced from this work: `papers/ppg-ecg-hrv-validation.html` (Draft v2) and
  `papers/ppg-quality-gate-pooling.html` (Draft v1).

---

## 1 · What the hardware actually is (settled)

### 1.1 Three green LED *pairs*, one photodiode — not three wavelengths, not three photodiodes

Four independent Polar staff statements in the official SDK tracker, plus the regulatory photographs:

- erkki-silvola, `polarofficial/polar-ble-sdk` issue **#52** (2019-12-30), answering "OH1 has six LEDs and
  only one photodiode, why three values?": *"The three separate values are LED pairs."* `[POLAR]`
- JOikarinen, issue **#188** (2021-10-11): *"OH1 and Verity Sense have both three PPG channels and one
  ambient channel"* and *"Opposite leds form a pair"*. `[POLAR]`
- jimmyzumthurm, issue **#445** (2024-03-04): *"Verity Sense has 3 pairs of green LEDs used for PPG signal
  sampling, so 3 channels in total and the fourth one is ambient."* `[POLAR]`
- andYgnite, issue **#671** (2025-08-06): *"All 3 PPG channels are using green light. There are no other
  wavelengths in Verity Sense."* `[POLAR]`
- **FCC ID `INW4J`** (Polar Electro Oy, model 4J = Verity Sense) internal photographs show six LED packages
  in a hexagon around a single central photodiode die, with a moulded light-blocking frame. FCC `INW2L`
  (OH1) is the identical topology. `[POLAR]`
- Wavelength ≈ **520 nm green** — Polar patents US9179849, US9314174, US9629562 specify green LEDs
  *"preferably 520 nm"*. `[POLAR]`

**Consequence — permanently rejected, do not propose:** SpO₂ / ratio-of-ratios, CHROM, POS, PBV,
multi-wavelength ICA, and any dual-wavelength motion-cancellation scheme. They require ≥2 wavelengths,
which this device does not have.

**Also rejected on structure:** a three-cornered hat over ch0/ch1/ch2. Motion is common-mode across
co-located same-wavelength paths, so TCH cancels it *by construction* and returns false confidence.
(This is the same trap `PPGDEX-MULTICHANNEL-FUSION` §6 correctly identified for ECG-agreement selection.)

### 1.2 The three channels are near-identical — measured

On this corpus: pairwise pulse-band correlation **0.95–1.00** at **exactly zero lag** (every lag estimator
within ±1 sample of zero), near-identical perfusion index (0.24 / 0.24 / 0.22 %), near-identical
cardiac/noise band-power ratio (211 / 210 / 213), DC agreeing within ~13 %. A green/red/IR triple would
show DC differing by multiples and AC/DC differing 3–5×. `[CORPUS]`

### 1.3 Ambient is a raw LEDs-off sample and is NOT pre-subtracted

TI AFE44xx-class 3-LED mode runs four phases per pulse-repetition period (LED2 → LED3 → LED1 → ambient);
in that mode the ALED2 slot is consumed by LED3, so there is **no on-chip difference register for LED3 at
all** — a host wanting ambient correction on all three LEDs must read four raw phases and subtract in
firmware, which is exactly the 4-tuple Polar streams. `[POLAR]` Confirmed empirically three ways: the
HF-band channel↔ambient correlation is **positive** (+0.24…+0.34, where on-chip subtraction would force
it strongly negative); ambient sits **152k–169k counts below** every LED channel rather than near them;
and on a real lights-on flicker episode the ambient→LED transfer gain is **1.008–1.011 at coherence
0.96**, i.e. ambient enters the LED slots at **unity gain**. `[CORPUS]`

### 1.4 Sample rate, wire format, and the empty vendor files

- **fs = 176.35–176.42 Hz, genuine.** Median Δ 5.6690–5.6706 ms, spread ±370 ns over 4.5 M samples, **zero
  gaps/duplicates/reordering**. A Welch PSD across 22–35 Hz shows no cliff at 27.5 Hz, refuting the "SDK
  reports 55 Hz" claim (andYgnite #844) — that governs *normal* mode. `[CORPUS][POLAR]`
- **Wire format:** PMD PPG frame type 0 = 12 bytes/sample, 4 channels × 3 bytes, signed 24-bit
  two's-complement little-endian; `RESOLUTION=0x16` = 22 ADC bits, full scale ±2,097,152. Largest observed
  |sample| is 650,983 = 31 % of that bound, so a saturation guard is a firmware-change alarm, not a routine
  event. Note `0x01` is the PMD *measurement type* (PPG), **not** the frame type. `[POLAR][CORPUS]`
- **The all-zero `_HR.txt` and header-only `_PPI.txt` are documented, not a bug.**
  `documentation/products/PolarVeritySense.md`: *"PPI online stream or offline recording is not supported
  in SDK MODE"*, and the same row for HR. Streaming raw PPG forces SDK mode. Deriving HR from the waveform
  is the only option, not a workaround. This confirms the `CLAUDE.md` §🎙️ honest-HR rule. `[POLAR]`
- **ACC is 25.84 Hz on all 53 files** in this corpus (the 26 Hz setting), never the 52 Hz assumed. `[CORPUS]`

### 1.5 Autogain is real

Polar confirms an automatic LED-intensity control producing abrupt DC level shifts: JOikarinen, issue
**#152** (2021-04-27), after consulting the PPG engineers — *"the reason seems to be a level change by
autogain algorithm that keeps the signal at a desired level… one can implement a high pass or a step
filter or just ignore the first seconds"*. Polar describes it as principally a start-of-measurement
effect. `[POLAR]` Measured here: **39 steps in one night on ch0**, magnitudes 6k–33k counts against a
pulse AC of ~1.2k, i.e. 5–25× the signal. `[CORPUS]`

### 1.6 Open

**Whether the per-phase OFFDAC currents are equal.** TI §8.3.3 allows them to differ per phase; if they do,
`ch_k − amb` retains a per-channel additive offset. Measured zero-light intercepts spread ±55k on a ~150k
signal. **Consequence:** an ambient-referenced perfusion index is a valid *within-channel, within-night*
trend and a 2–3× correction to a currently-wrong absolute number, but is **not absolutely calibrated**.
Resolvable by a deliberate occlusion ramp to zero perfusion. `[OPEN]`

---

## 2 · The measured baseline (20 paired ECG nights)

Corpus: 26 nights with simultaneous full-night raw Verity PPG and Polar H10 raw ECG started within seconds
of each other (`Ecg nightly/`); 20 yield a paired analysis — **1,477 five-minute epochs, 121.5 h**. ECG
reference is Pan–Tompkins with sub-sample parabolic refinement, validated at **0.244 ms** residual jitter
against template cross-correlation and **0.47 ms** median interval agreement against the H10's own RR
file. `[CORPUS]`

| Quantity | Median | IQR | Range across nights |
|---|---|---|---|
| Beat sensitivity | **1.0000** | 0.928–1.000 | 0.609–1.000 |
| Beat PPV | **1.0000** | 0.937–1.000 | 0.610–1.000 |
| PPI jitter (sd) | **5.92 ms** | 3.98–10.61 | 3.02–48.80 |
| PPI MAE | 3.94 ms | 3.00–6.00 | 2.25–39.95 |
| PPI bias | +0.01 ms | — | −0.62–+0.37 |
| rMSSD bias | **+4.24 %** | +1.83–+6.85 | −1.1–+118.9 |
| SDNN bias | +2.46 % | +1.15–+3.76 | +0.14–+63.0 |

### 2.1 rMSSD error is fiducial jitter and essentially nothing else

`rMSSD²_ppg = rMSSD²_ecg + k·σ²` fits at per-night **R² = 0.964** (IQR 0.937–0.989) with **k = 2.39**
(IQR 1.79–2.85), against a theoretical `k ∈ [2,6]` — near the lower end, as a foot-to-foot construction
predicts since each foot enters two intervals. Catastrophic epochs (|ΔrMSSD| > 25 %; **10.6 %** of the
corpus) are simply high-jitter epochs: median jitter 35.0 ms vs 5.5 ms, with 91 % exceeding 15 ms against
7 % of the rest. `[CORPUS]`

**The design budget therefore inverts in closed form:** σ ≤ **3.51 ms** → 1 % bias; ≤ **4.98 ms** → 2 %;
≤ **6.11 ms** → 3 %; ≤ **7.93 ms** → 5 %. Current operating point **5.92 ms**. *Every* accuracy proposal
must be scored as "how many ms of jitter does it remove", or it is not addressing the error.

> ### ⚠️ THE BUDGET NEEDS AN INTERVAL, NOT A POINT — and the table above already supplies it (2026-08-20)
>
> *"Current operating point 5.92 ms"* reads as a single number the bands can be applied to. **It is a
> median whose own IQR, two rows up, is 3.98 – 10.61 ms.** Laid against the budget's own thresholds:
>
> | | σ (ms) | implied rMSSD bias |
> |---|---|---|
> | lower quartile of nights | 3.98 | ~1.5 % |
> | **median — the quoted operating point** | **5.92** | **~3 %** |
> | upper quartile of nights | **10.61** | **beyond the 5 % band** |
>
> So the middle **50 %** of nights spans roughly 1.5 % to over 5 % bias. The operating point is not
> 5.92 ms; it is a distribution whose interquartile width is **6.6 ms** — wider than the entire
> 3.51 → 7.93 ms budget it is being scored against.
>
> **The consequence for the rule this section states.** *"Every accuracy proposal must be scored as how
> many ms of jitter does it remove"* is right, and incomplete: a proposal removing 1–2 ms **cannot be
> distinguished from night-to-night variation** at this dispersion. Scoring one against the median alone
> will call noise a win. The scoring rule needs an n and an interval — the paired-night design already
> supports it, since every row here was computed per night before being summarised.
>
> ### The 8.36 ms "failure to reproduce" was never a discrepancy, and BOTH tables said so
>
> `PPGDEX-JITTER-AND-REFERENCE-FOLLOWUPS` §1 opened on this figure not reproducing — measured 8.36 ms
> against this 5.92, *"+41 %"*. Symmetrically:
>
> - **8.36 sits inside THIS table's IQR** (3.98 – 10.61), and
> - **5.92 sits inside the 15-night run's IQR** (4.63 – 31.61, `O2RING-FINGER-HRV-VALIDATION` §8.1).
>
> Neither median is an outlier for the other. The two runs agree to within their own recorded
> dispersions, and each brief printed the IQR that shows it directly beside the median that did not use
> it. A whole followups brief was opened on a difference that the source tables already contained the
> means to dismiss.
>
> **The transferable rule:** when a figure is quoted here as a headline, quote it as *median (IQR, n)*
> and compare through the interval. `[CORPUS]` marks these as corpus measurements, and a corpus
> measurement without its spread is a point estimate wearing the authority of a distribution.

### 2.2 Alignment methodology (required for any future ECG-referenced work)

A **single global affine time map fails** and fails deceptively: it yields a physiologically impossible
−1 ms pulse-transit time and an apparent beat F1 of **0.26**, while the same data restricted to 20 minutes
matches at **1,244/1,245 beats with residual sd 8 ms**. Two independent BLE crystals do not drift at a
constant rate and PTT itself wanders. **Align per epoch**: coarse lag by instantaneous-HR cross-correlation
(no periodicity at the beat interval ⇒ cannot alias by a whole beat), local refinement, ±75 ms one-to-one
matching. Measured drift ~5.75 ppm, PTT ~165 ms. `[CORPUS]` Consistent with
`papers/wearable-clock-drift.html` and `PAT-FEASIBILITY-2026-07-08-BRIEF.md`.

### 2.3 What the current implementation gets right — do not "fix" these

- **The cadence-adaptive refractory** (`SUBH_FRAC`, `REFR_CADENCE_FRAC`) is the best thing in the file. It
  took four nights from a 1.90–2.19× doubled HR to within 1.2 bpm of chest ECG. `[CORPUS]`
- **The 3-LED event-level consensus** (≥2 of 3 within ±50 ms, 1-of-3 dropped as a gap, never median-filled).
- **The intersecting-tangent foot** — measured best-in-class on this device (§3.3).
- **Dropping rather than interpolating** 1-of-3 beats.

---

## 3 · REFUTED — measured negative results, do not re-propose without new evidence

### 3.1 Waveform-level fusion of the three channels — REFUTED

Out-of-sample (weights fit on one window, scored on the next), relative to selecting the best single
channel: **mean-of-3 0.95×, PCA-1 0.95×, max-SNR GEV beamformer 0.97×**. In-sample the beamformer appears
to win (1.03×) — that is overfitting. On the endpoint that matters, foot-to-foot PPI sd: **158.9 ms (ch0
alone) vs 163.7 (mean-of-3) and 164.3 (GEVD)**. The GEV weight vector collapses to `[0.0006, 0.0397,
−0.9992]` — it rediscovers channel selection, minus 5 %. `[CORPUS]`

**Why the √3 argument fails:** it assumes independent noise. The *noise-band* inter-channel correlation is
ρ = 0.942–0.987, giving `10·log10(3/(1+2ρ)) = 0.16 dB`, not 4.77 dB. `[CORPUS]` Polar's own guidance is
single-channel (jimmyzumthurm, #445). `[POLAR]`

*Residual open question:* fusion has been scored on SNR and on PPI sd, both losing. One dossier
measurement scoring *timing* on a much weaker detector favoured fusion; it may only show that fusion
rescues a weak detector. If ever revisited, score on **PPI jitter with the shipped detector**, nothing else.

### 3.2 Ambient subtraction and ambient-as-SQI, overnight — REFUTED

Ambient's within-minute std is a **hardware constant**: 34.66–35.16 counts across **all 53 non-daylight
sessions** (a 0.6 % spread). It has no overnight dynamic range, so it cannot function as a signal-quality
index at night, and subtracting it costs ~0.5 % SNR (hurts >2 % in 34 % of windows). Apparent gains
(1.21× median) come **only** from daytime/exercise files — chiefly `…20260620_181256`, which is not the
overnight use case. `[CORPUS]`

Retained as *insurance only*: a gated 1:1 subtraction (β = 1.0 per §1.3) that fires only above a hard
absolute ambient-AC threshold. Verify it fires on **zero** epochs across all paired nights before merge.

### 3.3 Changing the fiducial point — REFUTED on this device

Peralta et al. 2019 rank the middle-amplitude point (nM) above the tangent-intersection point (nT) in
supine — *Optimal fiducial points for pulse rate variability analysis from forehead and finger
photoplethysmographic signals*, Physiol Meas 40(2):025007, PMID 30669123,
[DOI 10.1088/1361-6579/ab009b](https://doi.org/10.1088/1361-6579/ab009b) — with supine P_HF relative error
nM 6.56 % vs nT 23.91 % (forehead). `[LIT]` **The ranking inverts here**, measured against ECG on 1,943
beats: `[CORPUS]`

| fiducial | jitter sd | MAE | ΔrMSSD |
|---|---|---|---|
| **intersecting tangent (shipped)** | **4.44 ms** | **3.56** | **−1.20 %** |
| middle-amplitude nM | 5.02 | 3.75 | −3.58 % |
| foot + parabolic | 5.32 | 3.98 | −0.89 % |
| max 1st derivative (n′A) | 6.44 | 6.32 | +2.33 % |
| max 2nd derivative | 7.42 | 7.53 | +7.45 % |
| systolic peak | 38.04 | 32.64 | +124 % |
| matched-filter xcorr | 40.85 | 34.18 | +142 % |

Both source papers close by stating the ranking is morphology- and site-dependent and must be re-derived
per site; neither tested the upper arm, green light, or 176 Hz. Peláez-Coca et al., IEEE JBHI
26(2):539–549 (2022), PMID 34310329, [DOI 10.1109/JBHI.2021.3099208](https://doi.org/10.1109/JBHI.2021.3099208)
does not evaluate nT at all and explicitly does not recommend plain nM below 250 Hz. `[LIT]`
**Any fiducial proposal must beat 4.44 ms measured, or it is refuted.** Note also that the tangent is
already **continuous** (fractional crossing), so quantisation contributes **0 ms** and raising fs buys
nothing — detector localisation noise is 2.7× the grid floor. `[CORPUS][CODE]`

### 3.4 Swapping the beat detector — not justified

Charlton et al., *Detecting beats in the photoplethysmogram: benchmarking open-source algorithms*,
Physiol Meas 43 (2022), [DOI 10.1088/1361-6579/ac826d](https://doi.org/10.1088/1361-6579/ac826d), ranks
MSPTD and qppg at the top. `[LIT]` But MSPTDfast v.2's published F1 is **statistically indistinguishable**
from the shipped TERMA on wearable-at-rest data, and our measured baseline is already sensitivity 1.0000 /
PPV 1.0000. There is no headroom to buy. `[LIT][CORPUS]`

### 3.5 Per-epoch adaptive channel selection — weak, deprioritised

A fixed whole-night reference loses >10 % SNR vs the per-window oracle in 18 % of windows; per-window
re-picking cuts that to 8.5 %. But the best-vs-second channel SNR margin on a good night is **0.03 %**
(3.025 vs 3.024), and switching the reference mid-record risks a step discontinuity in the PPI series at
each switch. Keep a **fixed** reference; improve only *how* it is chosen (§4 #6). `[CORPUS]`

### 3.6 Deep learning — not viable at the runtime boundary

The runtime is plain browser JS, deterministic, no network, weights inlined as source constants. No
published pretrained PPG model meets that under a permissive licence at a size that is inlineable. If a
data-driven component is ever wanted, the defensible form is a small logistic / gradient-boosted per-beat
SQI trained offline against this ECG corpus and shipped as a dozen coefficients — not a network. `[LIT]`

---

## 4 · Ranked change list

Ordered by gain ÷ cost. **★ = do first.** Sites are `ppgdex-dsp.js` unless stated.

| # | Change | Site | Expected gain | Risk | Confidence |
|---|---|---|---|---|---|
| **1 ★** | **Odd-reflected padding in `filtfilt`** (PAD = 3·fs/f_hp) + subtract record median. Currently there is **no padding at all** (`return reverse(applyBiquad(reverse(applyBiquad(x,c)),c))`). | `:142-144` | Repairs five surfaced numbers at once: terminal spurious beat 2→0; `orient` skew 65×→1×; `std(bp)` 6.18×→1×; `channelSNR` 2.92→10.9–21.0; first-window cadence 33.6→52 bpm | **Moves every fixture**; `env.equiv` PPG leg reds by design. Interior samples change <1e−6 | Very high |
| **2 ★ ✅** | **`buildPPI` gap flag; `correctRR` EXCLUDES, never fills.** Today rejected intervals are replaced by a running median of the last 7 accepted — a fabricated value that then flows into `nn`, SDNN, LF/HF, DFA-α1, SampEn, CVHR, epochs and `contentId`. | `:1116`, `:1149-1153`, `:1917`, `:2116` | At the file's own 28.8 % correction rate, ~29 % of the exported series stops being a constant. DFA-α1 falls and SampEn rises on degraded nights — that is the bias being removed | Low on clean data; large and *correct* on degraded | Very high |
| ~~3~~ | ~~Multi-session export shape fix~~ — **WITHDRAWN 2026-07-21, the claim was stale.** `integrator-dsp.js` already carries a `MULTI_CARRIERS` table matching all three fleet spellings (`nights`/`multiNight`, `recordings`/`multiRecording`, `sessions`/`multiSession`); DEEP-AUDIT-II §8.1 fixed exactly this bug. Verified in source before implementing. **No action.** | — | none | — | — |
| 4 | **`isFinite` on ch1/ch2/amb, row-atomic drop** | `:269-278` | Closes a silent 3-LED→2-LED degradation that reports `ledAgreementPct: 67`, zero peaks, and no error | None; byte-inert on clean captures | Very high |
| 5 ✅ | **ACC: per-file fs, sensor-ns join, overlap assert** | `:1811` | Removes a 2× rate error (25.84 vs assumed 52 Hz) and a 3.5–4.2 s (~600-sample) motion-gate misregistration | Low; motion gates shift where they were wrong | Very high |
| 6 | **Whole-night channel scoring (p25 aggregate), still one fixed reference** — replaces the single ~90 s mid-record window that currently decides for the whole night | `:1706-1755` (the brief said `:380-435`, which is 1,300 lines off) | Removes a 1-in-85 single-point-of-failure; changes the pick on 2 of 8 nights | ✅ **shipped** 2026-10-19 (#3678) — measured 8 of 27 nights, and the real-night fixture did NOT move a measured value — the one committed metric that moved is the seeded `qrs-equiv` witness, rMSSD 41.4 → 41.2. See §4 #6 EXECUTED | High |
| 7 ✅ | **Ambient-referenced perfusion index**, genuinely per-epoch — **EXECUTED 2026-10-19, see below** | `ppgdex-dsp.js perfWindow`, `ppgdex-morph.js perfusionIndex` + `perWindowMorph` (the `:2121-2123` anchor was stale) | PI stops dividing by the detector's ~650,000-count zero-light pedestal, and its per-epoch series stops being one repeated number | **Measured, not 2.0–3.4×: 0.78–3.90× over 27 nights, median 2.02×, and 1.14–177× WITHIN one night** — so the trend's shape moved too; docs moved with it | High on direction, medium on absolute calibration (§1.6) |
| 8 | **`morph.pre` 0.15 → 0.50 s** (or feed it `det.feet`) | `ppgdex-morph.js:39` | `riseTimeMs`/`crestTimeMs` stop being pinned to the window (147.4 ms ceiling vs 296 ms true); fixes `augmentationIndexPct`, `reflectionIndex`, SDPPG a-wave | Isolated to one node — cheapest gate in the list | Very high |
| 9 ✗ | **Autogain step detect + repair before filtering** — **MEASURED 2026-10-19 as E-2, NOT SHIPPED** (§6.5). The steps are real (§1.5 counts 39 in one night at 5–25× pulse AC) and `filtfilt` is zero-phase, so ringing does propagate **both** directions in time | `:730` pre-filter | Would remove bidirectional ringing around each step — measured at a median **0.147 ms** of rMSSD over 19 eligible nights, under the 0.35 ms bar, against a blast radius of every PpgDex fixture | The cell's *"one verifier measured net benefit ≈ 0"* had **no apparatus anywhere in the tree**; it does now (`tools/ppg-autogain-e2.mjs`), and the measurement agrees with the cell for a reason the cell never gave: 78 % of what a level-step detector finds is motion | High — positive control on 37/37 nights, plus a seeded null, because dropping any 1 % of adjacent pairs moves rMSSD by itself |
| 10 | **Centred TERMA moving averages** + symmetric search window — **MEASURED 2026-10-19, NOT SHIPPED** (§#10 below) | `:2178-2179`, `:2379` (the row's `:827-836`, `:656` are pre-#2333 anchors) | `movavg` is trailing, so W1/W2 impose 57 ms / 335 ms group delay; Elgendi specifies centred | Centring the ONE-BEAT average reads a planted 48 bpm as 106.57 bpm; centring the short one alone changes nothing the endpoint can see | High |
| 11 ✅ | **Epoch validity by time + per-band minimum durations** — **EXECUTED 2026-10-19, see below** | new | Converts "we computed rMSSD" into a bounded claim; stops silently reporting boundary-limited HF | Some nights emit `null` where they emitted a number — correct, but consumer-visible | Very high |
| 12 | **Fix the `:161` comment** — it says *"three co-located photodiodes"*; it is **one** photodiode and three LED pairs, and the site is the upper arm, not the wrist | `:161` | Documentation correctness (§1.1) | None | Very high |

### ⚠️ #8 has a PRECONDITION — measured 2026-08-19, before implementing it

The ceiling mechanism is confirmed exactly as described, in source:

```
ppgdex-morph.js:40   const pre = Math.round(fs * 0.15);   // template starts 150 ms before the peak
ppgdex-morph.js:79   let footI = 0, footV = beat[0];      // foot = global min over [0, sysI)
ppgdex-morph.js:135  const riseTimeMs = ms(sysI - footI);
```

`footI` cannot precede the template, and `sysI ≈ pre`, so **`riseTimeMs ≤ ms(pre) = 150 ms`** — the
150 ms bound the brief observed as 147.4 ms. The defect is real and the site is right.

⚠️ **But the bare constant swap 0.15 → 0.50 trades the artefact for an HR-dependent one, and the
parenthetical *"(or feed it `det.feet`)"* is the part that matters.** `footI` searches `[0, sysI)`,
i.e. `pre` seconds back. The previous beat's own foot enters that window when

```
RR < pre + riseTime  =  0.50 + ~0.25  =  0.75 s      ->   HR > 80 bpm
```

Above ~80 bpm the global minimum over the widened window can be the PREVIOUS beat's foot, and
`riseTimeMs` becomes pinned to the new 500 ms window instead of the old 150 ms one — the same defect,
relocated and harder to spot because 500 ms is a physiologically plausible number where 147.4 was not.

*(The weaker bound `pre+post > RR`, i.e. HR > 57 bpm, is NOT the failure point: the template spanning
more than one RR is harmless because the foot search never looks at `post`, and the previous beat's
diastolic decay approaches the foot from ABOVE, so it cannot win a minimum search.)*

**Committed-corpus HR is 66 and 48 bpm (RR 909 / 1250 ms), so the sleep regime is safe** — but PpgDex
reads a Verity Sense, a sports armband, and >80 bpm is not exotic there.

**So #8 should ship as one of:** (a) `det.feet` fed in directly, which removes the search and the bound
together; or (b) `pre = 0.50` **with the foot search bounded** to a plausible rise interval before
`sysI` rather than the whole window. Shipping the bare constant is only correct if the node is declared
sleep-only, which it is not. **Not implemented here** — the choice between (a) and (b) is a design call,
and this is the measurement that should precede it.

### ▶ #2 RE-SCOPED 2026-08-21 — half of it already shipped, and the rest is FOUR consumers with THREE different correct treatments

#2 reads *"`buildPPI` gap flag; `correctRR` EXCLUDES, never fills"*, and costs the exported series at
the file's own 28.8 % correction rate. Read against the tree before implementing, **both halves have
moved**:

**The gap flag EXISTS.** `:3705-3713` computes `spansTime` (`intervalsSpanningTimeGap`) and `bridged`
(intervals whose beats had one removed between them) and unions them into **`spansGap`**. Nothing to
build.

**And three of the six named consumers already exclude the fabrications.** `:3720` builds
`cleanMask[i] = corr.flags[i] === 0 && q0 >= 0.5 && q1 >= 0.5 && !spansGap[i]`, and every consumer
that receives it skips any PAIR touching a flagged interval —
`if (cleanMask && !(cleanMask[i-1] && cleanMask[i])) continue;` (`:2049`, `:2083`):

| consumer | call site | fabricated values reach it? |
|---|---|---|
| `timeDomain` → SDNN · rMSSD · pNN50 | `:3731` `timeDomain(nn, cleanMask, spansGap)` | **no — masked** |
| `poincare` → SD1 · SD2 | `:3732` `poincare(nn, cleanMask)` | **no — masked** |
| `buildEpochs` → the epoch series | `:3743` `buildEpochs(…, cleanMask, agreeI)` | **no — masked** |
| `lombScargle` → VLF · LF · HF · totalPower · lfhf | `:3733` `lombScargle(corr.tt, nn)` | **YES** |
| `dfaAlpha1` → DFA-α1 | `:3734` `dfaAlpha1(nn)` | **YES** |
| `sampEn` → SampEn | `:3735` `sampEn(nn)` | **YES** |
| `cvhrFromNN` → cvhrIndex | `:3696` `cvhrFromNN(corr.nn, corr.tt)` | **YES** |

So the row's *"flows into `nn`, SDNN, LF/HF, DFA-α1, SampEn, CVHR, epochs and `contentId`"* is **half
stale** — SDNN, rMSSD and the epochs were closed by `cleanMask` (and by PPGDEX-CORRECTRR-LOCKIN's
re-seed, 2026-08-13). Four consumers remain.

🔴 **"Exclude, never fill" is NOT one change, and that is the part worth deciding before coding.** The
four remaining consumers need three *different* treatments, because dropping a sample means something
different to each:

1. **`lombScargle` — dropping is exactly right.** Lomb-Scargle exists to spectrally analyse
   **irregularly sampled** series; it takes `(tt, nn)` pairs and has no notion of adjacency. Filtering
   both arrays by `cleanMask` is the textbook use, not a compromise.
2. **`dfaAlpha1` and `sampEn` — dropping is WRONG, and silently so.** Both are *sequence-structure*
   statistics: DFA integrates a cumulative walk and SampEn matches m-length templates. Deleting an
   interval splices two non-adjacent beats together and manufactures a pattern that was never in the
   record — trading a fabricated VALUE for a fabricated ADJACENCY, which is harder to see and no more
   honest. These need gap-aware **segmentation** (compute per contiguous run, combine), or an explicit
   refusal when the clean runs are too short.
3. **`cvhrFromNN` — needs the gap, not the mask.** It band-passes toward ~0.022–0.05 Hz, so it is
   sensitive to the time axis rather than to individual values; a removed interval must leave a HOLE
   in time, not close up. It is a faithful port of ECGDex's `detectCVHR`, so whatever is done here
   must be done there too or the Integrator loses its cross-node comparability (this file says so at
   `:1925`).

**Recommendation: land these as three separate changes, not one #2.** Only (1) is unambiguous. (2) is
a method choice with a real refusal threshold behind it, and (3) reaches a second node. Landing them
together would move every frequency, complexity and CVHR number at once with one changeset to explain
it.

### ✅ #2 treatment (2) EXECUTED 2026-10-19 (#3687) — the sequence metrics SEGMENT, and they had never shipped a value

Treatment (2) above asked for *"gap-aware segmentation (compute per contiguous run, combine), or an
explicit refusal when the clean runs are too short"*. The tree shipped the refusal, as
`hasSequenceGap ? null : dfaAlpha1(nn)`. This unit measured four things before moving any code, over
the 27 Verity `_PPG.txt` nights of this corpus:

1. **DFA-α1 and SampEn have never shipped a value from a real night.** Both read `null` on 27 of 27,
   because every night carries at least one dropped interval — 10 to 673 of them, median 93. The item's
   "~29 % of the exported series" undersells it: for these two metrics the exported series was EMPTY.
2. **The refusal was not buying much.** A median 97.7 % of each night's intervals sit in contiguous runs
   long enough to score. So most of the night the refusal threw away was scoreable.
3. **Pooling must live INSIDE the estimator, not over its outputs.** DFA sums squared residuals and
   window counts per scale across the runs and then fits ONE slope; SampEn sums the template counts A
   and B across the runs and then takes ONE log ratio. A mean of per-run outputs is a different and
   worse estimator: a log of a ratio is not the mean of logs, and a 50-beat run only ever sees the
   small scales.
4. **The splice bias carries a sign for SampEn and none for α1.** With the same pooled estimator on
   both sides, splicing reads SampEn HIGHER on 27 of 27 nights, median 0.08. For α1 there
   is no consistent sign — lower on 16, equal on 2, higher on 9 — though a stepped synthetic shows
   splicing can read a level change as long-range correlation (0.84 spliced against 0.57 pooled).

⚠️ **One measurement here was wrong before it was right, and the lesson is worth more than the number.**
The first draft of the SampEn direction came from a per-run AVERAGE of the two metrics. That average
stands in for the pooled estimator. It is not the estimator. It reported the opposite sign. An
estimator is not a stand-in for itself.

**What shipped.** `dfaAlpha1Segmented(nn, runs)` and `sampEnSegmented(nn, runs, m, tol)` pool as above;
`dfaAlpha1(nn)` and `sampEn(nn, m, r)` keep their exact signatures and delegate over a single run, so
every other caller is untouched and the whole-record values are bit-identical at four sizes, including
above the `MAXN` decimation cap. Per-run floors refuse a run under 50 beats (DFA) or 60 (SampEn), and a
night with no run over the floor still reports `null`, now with a named reason. The result literal
carries the §∅ annotation keys — `dfa1Segments`, `dfa1CoveragePct`, `sampenSegments`,
`sampenCoveragePct` and the two `*Reason` fields — only once a drop actually cut the series. So a
gapless committed fixture stays byte-stable. The segmented
path needs no O(N²) cap: its cost is Σnᵢ² over the runs, bounded by (longest run)·(intervals kept),
which peaks at 1.2e8 over these 27 nights against the 4e8 the existing cap still permits.

**Treatment (3) stays open on purpose.** `cvhrFromNN` needs the gap as a hole in TIME, and it is a
faithful port of ECGDex's `detectCVHR`, so it reaches a second node and belongs in its own unit with
its own changeset. Treatment (1) landed earlier; its call-site comment, which said these two metrics
were *"deliberately left alone"*, moved with this diff.

### ✅ #2 treatment (3) EXECUTED 2026-10-19 — the hole was already in the axis, the MASK was what the two nodes did not share

Treatment (3) above reads *"needs the gap, not the mask … a removed interval must leave a HOLE in time,
not close up"*. Read against the tree first, that premise does not hold: `tt` comes from `buildPPI` over
`footSec`, which is gap-accumulated, so a dropped interval has always left real time behind it, and the
1 Hz resample inside the detector holds the last beat's rate flat across that time rather than closing
it up. There was nothing to repair in the axis.

**What WAS split is the numerator.** ECGDex's `detectCVHR` takes a `spansGap` mask, builds a per-second
`covered` array, skips an event stamped on a second a dropout spans and publishes `coveredSec`.
`cvhrFromNN` took no mask at all — the parameter did not exist — so the same beats could produce
different event counts on the two nodes. That is the one thing the row was right to call cross-node: the
Integrator corroborates `apnea.cvhrIndex` between them, and a mask on one side only makes that
comparison a function of the dropouts.

**Both files argue, in a comment, that the mask cannot matter.** The words are *"the 1 Hz resample holds
the last beat's HR flat across a hole, so `res` decays to 0 there and the ENV_ON gate stays shut"*
(`ppgdex-dsp.js`, and its twin in `ecgdex-dsp.js`). Residue row
`2026-09-24-cvhr-held-grid-is-sound-the-plot-and-mae-are-not` read that reasoning as a complete answer
and closed the index as sound. It is right about the inside of a hole and silent about its edges.

**The apparatus: `tools/cvhr-gap-edge.mjs`**, a planted battery with a pre-stated criterion — over three
rate steps and seventeen hole lengths, the two nodes must return the SAME event count for the same beats
and the same mask. The control for each case is the identical leg built with no hole inserted at all.

🔴 **The control is the finding's first lesson.** The battery's first version used the same leg with a
ZERO-length hole as its control, because that keeps the beat count equal. A zero-length hole is a 0 ms
interval and an infinite instantaneous rate, and it suppresses three events on its own — so every hole
length read as *"the hole fabricated three events"*, a figure that was the control's artefact and not
the hole's. A control has to be a record the code can process, not merely one that differs in the single
field under test.

**Measured 2026-10-19, over 51 planted cases:**

| | before the port | after |
|---|---|---|
| cases where the two nodes disagree | **3 of 51** | **0 of 51** |
| largest disagreement | 1 event | 0 |
| events the ECGDex mask excludes | 3 | 3 |

All three disagreements are a rate step across a hole of 20 s to 25 s, where an event's stamped second
lands inside the hole itself. ECGDex dropped it and PpgDex kept it. The shipped comment's claim is
therefore false in a narrow band, which is exactly why the mask is not cosmetic.

🔴 **AND THE LARGER TERM IS UNREPAIRED, IN BOTH NODES.** Against the no-hole control a hole ADDS up to
two events, and they sit on COVERED seconds near the boundary. The reason is mechanical: a per-second
mask covers the seconds the hole spans, while the band-pass support — a 47 s and a 9 s moving average —
and the dip-to-rebound search of up to 48 s all reach ACROSS the boundary, so the flat held stretch
enters windows that are scored as measured. Both files state a ±2 s limit of this kind, and that limit
is about the exported HR series, not about the event detector. Logged as
`2026-10-19-a-cvhr-hole-edge-adds-events-on-covered-seconds`; repairing it is its own unit, because the
honest treatment is to exclude an event whose support window touches a hole, and that moves the index on
both nodes at once.

**Blast radius.** The six PpgDex fixtures moved their two hash fields and no measured value. None of
them carries a CVHR value at all — five refuse before the detector runs (*"beats 42 < 60"* and its
siblings) and the corpus-backed one is not a rich export — so GATE B and GATE C are blind to this change
and to its repair, exactly as they were for the morphology item. The executable group
*"PpgDex cvhrFromNN takes the GAP MASK"* is the only evidence that the wire is live: seven of its eleven
assertions red against `main`'s copy of the file.

### 🔴 THE PUNCH LIST IS ONE OWNER DECISION, NOT NINE ENGINEERING ITEMS (2026-08-20)

This brief has sat `IN-PROGRESS` since 2026-07-21 with exactly two items shipped. **Those two are
exactly the two whose Risk column reads "None"** — and that is not a coincidence, it is the whole
pattern:

> **The pattern BROKE, twice, and the table below records when.** #1 shipped 2026-08-21 and #8 on
> 2026-10-19, and neither Risk column reads "None". What unstuck them was the owner decision of
> 2026-09-06, not a cheaper diagnosis. The paragraph stands as written on 2026-08-20.

| item | Risk column | status |
|---|---|---|
| #4 | *"None; byte-inert on clean captures"* | ✅ **shipped** 2026-07-21 |
| #12 | *"None"* (a comment correction) | ✅ **shipped** 2026-07-21 |
| #3 | — | withdrawn, claim was stale |
| **#1 ★** | *"**Moves every fixture**; `env.equiv` PPG leg reds by design"* | ✅ **shipped** 2026-08-21 (#1614) — the prediction held, all six fixtures moved on OUTPUT |
| **#2 ★** | ~29 % of the exported series stops being a fabricated constant | **shipped** — treatment (1) landed, (2) 2026-10-19 (#3687), (3) 2026-10-19 (the gap mask reached `cvhrFromNN`, and the two nodes now count one way) |
| #5 | motion gates shift where they were wrong | **shipped** — join + overlap assert 2026-11-22; per-file fs 2026-11-23 |
| #6 | *"Reference identity changes ⇒ downstream moves on those nights"* | ✅ **shipped** 2026-10-19 (#3678) |
| #7 | *"Surfaced number changes 2–3.4×; docs must move with it"* | ✅ **shipped** 2026-10-19 — measured 0.78–3.90×, median 2.02×, and hash-only on every fixture |
| #8 | every morphology value (measured above) | ✅ **shipped** 2026-10-19 (#3673) — hash-only, see §4 #8 EXECUTED |
| #10 | peak times shift by a near-constant | open |
| #11 | *"Some nights emit `null` where they emitted a number — consumer-visible"* | open |
| #9 | experiment; *"measure before merging"* | open |

**Every remaining item changes published PpgDex numbers.** So the brief is not stalled on difficulty,
on measurement, or on missing tooling — three passes have now confirmed the diagnoses, resolved #8's
design call, and established that the regen machinery exists. It is stalled on a **decision that has
never been put to the owner**: *are PpgDex's exported values allowed to move?*

**Framed as nine items it looks like nine judgement calls, which is why each pass stopped at the same
line.** It is one: the answer unblocks #1, #2, #5, #6, #7, #8, #10 and #11 together, and the landing
order already sequences them. A "no" is equally decisive — it converts the list from open work into a
recorded set of known-and-accepted defects, which is a different and cheaper thing to maintain than
eight items that each read as actionable.

⚠️ **Two of them are marked ★ and are not cosmetic.** #1 repairs five surfaced numbers at once
(spurious terminal beat, a 65× `orient` skew, 6.18× `std(bp)`, `channelSNR` 2.92 → 10.9–21.0). #2 stops
`correctRR` **fabricating** rejected intervals from a running median — at the file's own 28.8 %
correction rate, roughly a third of the exported series is currently a filled constant flowing into
SDNN, LF/HF, DFA-α1, SampEn, CVHR and `contentId`. Both make the published numbers *more* honest, so
"do not move the numbers" preserves known-wrong ones.

**Nothing here is implemented, and nothing should be until that answer exists.**

### ▶ #8's DESIGN CALL RESOLVED 2026-08-20 — it is neither (a) nor (b), it is BOTH, and the cost was mis-rated

The precondition left the choice open between **(a)** *"feed it `det.feet`"* and **(b)** `pre = 0.50`
with a bounded foot search. Read to the line, **(a) is already half-present and is not sufficient
alone**:

- `medianPulse(bp, det, fs, sqi)` already destructures **`const { peaks, feet } = det;`**
  (`ppgdex-morph.js:36`), so no signature change is needed — `det.feet` is in scope today.
- It is **already trusted** for amplitude: `:52` normalises each beat by
  `bp[Math.round(feet[k])]`. The detected feet are good enough to divide by; only the *template-level*
  foot falls back to a global-minimum search (`:79-86`).
- **But the template is too short to hold the answer.** `pre = 0.15 s` spans 150 ms before the peak
  while the true foot sits at **~296 ms** (this brief's own figure, against the 147.4 ms ceiling). A
  `det.feet`-derived `footI` would land **outside** the window. (a) alone therefore cannot express the
  correct foot.

⇒ **#8 must widen `pre` AND derive `footI` from `det.feet`.** Widening alone re-creates the defect at
HR > 80 bpm (the precondition's finding); `det.feet` alone cannot reach the foot. Together, the search
disappears — so the previous beat's foot can never win a minimum, at any heart rate — and the window
merely has to *contain* 296 ms, which 0.50 s does with headroom.

⚠️ **The blast radius is wider than the punch-list row states.** It reads *"`riseTimeMs`/`crestTimeMs`
… fixes `augmentationIndexPct`, `reflectionIndex`, SDPPG a-wave"*. `footI`/`footV` also feed the
template **amplitude** normalisation (`:87`), `halfV` and the half-width search (`:119-122`), P1/P2
(`:141-142`), the a-wave search **start** (`:165`), `notchTimeMs` (`:221`) and the exported `marks`
block (`:214`). Every morphology number moves, not four of them.

✅ **And the cost was over-rated in the other direction: PpgDex HAS a regen tool.**
`tools/regen-ppgdex-goldens.mjs` ships and covers all **6** `provenance/PpgDex.json` fixtures, so #8
needs no new machinery — `CLAUDE.md` §🔏's list naming only CPAPDex/GlucoDex/PulseDex was stale and is
corrected in this PR. The row's *"cheapest gate in the list"* stands; what changes is that the
regeneration is routine rather than a prerequisite project.

### ✅ #8 EXECUTED 2026-10-19 — both halves, and the row's blast radius was wrong in the cheap direction

`ppgdex-morph.js` now spans `pre = 0.50 s` AND takes the template foot from `det.feet` — the median
offset over the same beats the template is built from. The change deletes the minimum search, so the previous
beat's foot cannot win it at any heart rate and the precondition's HR > 80 bpm relocation cannot occur.
A foot that is non-finite, at or after the peak, or outside the window contributes nothing; under four
surviving offsets the foot travels as `null` and `delineate` refuses with `reason:
'foot-offset-absent'`, which nulls every morphology number the UI reads.

**What moved, measured rather than asserted:** `PpgDex.html` manifestHash `f98ba9fe8953` →
`70dc617787fb`, computeHash `a9141203d3c5` → `a48ff5c3263e`. All six fixtures regenerated with
`tools/regen-ppgdex-goldens.mjs`, and **the only fields that moved in any of them are those two hashes
— not one measured value.** §5's primary endpoint is untouched by construction: `PPGMorph.analyze` is a
terminal consumer at `ppgdex-dsp.js:5432` and nothing in the detection or PPI path reads it, so no beat
time, interval or jitter figure depends on this change.

⚠️ **The blast-radius paragraph above says "every morphology number moves, not four of them". That is
true of the UI and false of the export.** `ganglior.node-export` carries no morphology value —
`riseTimeMs` and its siblings reach `ppgdex-app.js`'s cards and the median-pulse figure and stop there —
so no fixture ever held one, and no gate could see either the defect or its repair. The three committed
assertions added with this change are the only artifact that can: the planted 251.9 ms rise the retired
0.15 s template could not express (its ceiling was `ms(round(135 × 0.15))` = 148.1 ms), a −3 trough two
samples into the window that the deleted search would have read as ~489 ms, and all-non-finite feet
refusing by name.

⚠️ **Carried forward for #1, #6, #7 and #10:** §5's *"the `env.equiv` PPG leg **will** red"* holds only
for values the export carries. Size those items against the export, and when the number lives in the UI
the committed assertion is the deliverable, not the fixture move.

---

### ✅ #7 EXECUTED 2026-10-19 — the correction is not 2.0–3.4×, and the per-epoch half was a second defect

⚠️ **The Site column above was wrong.** `:2121-2123` holds no perfusion code in this tree. The number
is built in `ppgdex-dsp.js`'s `perfWindow` closure, and in `ppgdex-morph.js`'s `perfusionIndex` and
`perWindowMorph`. Re-read against the tree, exactly as the status line asks.

**The denominator divided by a pedestal, not by the light.** The Verity's ambient phase is the
detector's zero-light reading, and it sits about 650,000 counts from zero. Measured over 27 nights
(103.2 M rows, 162.7 h, no bad rows) it spans 650,473 to 650,720 counts, a spread of 0.038 %. So
`mean|ch|` was a hardware pedestal plus the pulsatile light, and the index read far too low. This is
not §3.2's refuted ambient subtraction.

**That refutation does not cover this one.** §3.2 subtracted ambient from the SIGNAL, and it failed
because ambient carries no overnight dynamic range. Referencing the DENOMINATOR to it is a different
claim, and this is the one measured here.

🔴 **The row's "2.0–3.4×" is wrong as written.** Over those 27 nights the correction runs 0.78× to
3.90×, median 2.02×. Only 13 of the 27 sit inside the stated band, and one night reads below 1.0.

🔴 **And it is not a scalar.** Within a single night the factor runs 1.14× to 177×, median 1.69×. So
the shipped PI trend had the wrong SHAPE, not only the wrong scale.

🔴 **A second, independent defect sat in the same number.** `perfWindow` closed over two whole-record
constants and discarded the epoch midpoint `buildEpochs` handed it. Every epoch therefore published
one repeated number as a per-epoch measurement. It now integrates over the epoch's own span.

**Measured old → new.** The `env.equiv` input moves 0.16 → 0.56, and its distinct epoch count moves
1 → 2. `synthetic_ppgdex_verity.txt` moves 0.33 → 1.09. `synthetic_ppgdex_o2ring_finger.txt` reads
19.77 both ways. That site has no ambient column, so the fallback stays inert on a finger ring.

**The bands moved onto the published table, not the other way round.** `PpgDex Reference.html`
publishes >2 strong, 0.5–2 weak, <0.5 very weak. `ppgdex-app.js` graded on 1 and 0.4 in two places,
which is neither that table nor any cited source. Those were cut points tuned down to fit the
pedestal, so a healthy night graded badly. The app now reads the guide's numbers, and this change
invents no new cut point.

⚠️ **No gate could see any of this, for the reason #8 carried forward.** `perfusionIndexPct` is
assembled in `ppgdex-app.js`, which no fixture-regen realm loads. The rich export's epoch projection is
a whitelist that does not name `pi`. All six fixtures therefore move their two hash fields only, and
the four committed assertions are the deliverable.

⚠️ **So #1's carried-forward warning does not hold for #7.** #1 records that *"#6, #7 and #10 sit
upstream like #1"*, and predicts the export carries the change. For #7 it does not: the index never
leaves the node, so the fixtures move on hashes alone, exactly as #8 did. #6 and #10 still need
sizing against the export in their own right.

⚠️ **Left undone, deliberately.** `raw` comes from `rec.ch[sel.idx]` while `bp` comes from
`perChannel[refIdxUsed].bp`, so the AC and DC terms can read different channels. The two indices agree
on every committed input, and only the harmonic-remap path can part them. Nothing exercises that path
today, so it rides a residue row rather than this PR.

**Landed out of the written order.** #6 is in flight and #1 is unsized, so #7 took the open slot.
Neither item touches `perfWindow`.

---

**Still NOT implemented here, deliberately.** This resolves the design question the precondition
posed, but #8 moves every exported morphology value on a shipped node — that is an owner-visible
change to published health numbers, and the two prior passes both stopped at the same line. The
implementation is now unblocked and specified; the decision to move those numbers is not this brief's
to take unilaterally.

> **Historical as of 2026-10-19.** The owner answered on 2026-09-06 — exported values MAY move — and
> #8 landed in #3673. Read the paragraph above as the 2026-08-20 state, not as an open hold.

### ✅ #1 EXECUTED 2026-08-21 (#1614) — and the brief never recorded it until 2026-10-19

`filtfilt` now pads with an odd reflection, `pad = 3·fs/lo`, supplied by `bandpass` because the settling
length is set by the high-pass corner and `filtfilt` cannot read it from the coefficients. Half of the
item was DROPPED on measurement: the prescribed record-median subtraction adds nothing on top of the
padding and flipped `cadenceSamples`'s 120 bpm + notch-1.2 case from ratio 1.040 to 2.000, reading the
HR half. That measurement lives in the source comment at `ppgdex-dsp.js` `bandpass`, so nobody re-adds
it blind.

**What moved, as the commit measured it.** On a synthetic raw channel (DC 120000, 1.1 Hz pulse, 0.02 Hz
wander): edge/mid SD 12.07× → 1.00×, interior difference 7.8e-5 at the pad boundary, 7.1e-8 at 1.5× pad,
exactly 0 beyond 2× pad. The brief had predicted "< 1e-6", which was optimistic at the boundary and
pessimistic beyond it. On the real equiv night the edge artefact was costing real beats: `cleanBeatPct`
98 → 100, `analyzablePct` 98 → 100, `correctionRatePct` 4.8 → 0, `ppiCorrFootPct` 4.8 → 0,
`ppiCorrPeakPct` 2.4 → 0.

⚠️ **The row's blast radius held here, which is the other half of #8's warning.** All six fixtures moved
on OUTPUT, not on hashes alone — the filter sits upstream of the exported RR spine, so the export
carries the change. Size each remaining item against what leaves the node: #6, #7 and #10 sit upstream
like #1, #8 sat downstream of the export boundary.

🔴 **The process defect this section repairs.** The code landed 2026-08-21 and the punch list still read
`1 → ` on 2026-10-19, so the next session re-opened a worktree for an item already on `main` and found
the padding in place. `CLAUDE.md` §👥.0 names the cost: a finished item that still reads open costs the
next session a full trace to prove it done. Here that trace is `git log -S 'ODD-REFLECTED PADDING'`,
which named #1614 in one command — cheap only because the source comment cites the brief section.

---

**Landing order** (one gated change at a time per `CLAUDE.md` §👥.3):
`4 ✅ → 12 ✅ → 8 ✅ → 1 ✅ → 6 ✅ → 7 ✅ → 2 ✅ → 10 ✗ → 11 ✅ → 5 ✅ → 9 ✗` *(#9 reads ✗: measured 2026-10-19 as E-2 and not shipped, §6.5. #10 reads ✗: measured 2026-10-19 and not shipped. One half breaks beat detection at 48 bpm. The other half changes nothing the acceptance endpoint can see. #2 reads ◐, not ✅. Treatments (1) and (2) have landed. Treatment (3) stays open, because it reaches ECGDex. #11 landed ahead of #5, which is the ACC item and sits in another lane. #3 withdrawn; #4 and #12 SHIPPED 2026-07-21, mutation-verified both directions, real-corpus equiv leg reproduces byte-identical)*

---

### ✗ #10 MEASURED 2026-10-19 (Magpie) — the delay is real, half the remedy breaks detection, and the endpoint sees neither

The row asked for two changes: centred TERMA moving averages, and a symmetric search window. Both were
measured on this corpus before either shipped. Neither ships. The code is unchanged.

**The group delay is real.** `movavg` (`ppgdex-dsp.js:2379`) is causal. The TERMA block calls it twice,
at 111 ms and 667 ms (`:2178-2179`), so the two averages lag by different amounts. The block of interest
straddles the systolic peak instead of ending on it. Centring the SHORT window corrects that: over three
corpus nights the peak's median offset from the block end moves from −62 ms to −11 ms at 176 Hz, and the
count of blocks whose chosen peak pins to the block START falls from 94 and 161 to 16 and 0.

**Centring the one-beat average breaks beat detection.** A planted 48 bpm waveform then reads
106.57 bpm. That is the 2× harmonic, and the suite names it `NOT the 2x harmonic` — its own label calls
that rate the one this failure mode exposes. The spine falls back from feet to peaks in the same run.

The mechanism is the lag itself. A trailing 667 ms mean stays elevated across the dicrotic notch. A
centred one dips under the short average there and opens a second block per beat. Centring the short
window alone keeps all 101 assertions of that group green, so the row's plural — "averages" — names two
changes and not one.

**The symmetric window has nothing to find.** The peak search runs forward from the block start. Across
three nights, each with over 7000 blocks, the chosen peak sits AT the block start 94, 161 and 4 times
under trailing averages, and 16, 0 and 2 times under centred ones. No peak sits before the block, so
widening the window backwards would find nothing. Widening it forward is worse. A tail sweep from
120 ms to 500 ms leaves the edge-pinned fraction nearly flat and drives the in-band RR share from 96 %
to 66 %, because the window reaches into the next upstroke.

**The brief's own endpoint adjudicates none of it.** All three variants read the same primary figure:

| variant | planted 48 bpm | PPI-jitter sd (IQR) | beat match | RMSSD bias | CVHR in band |
|---|---|---|---|---|---|
| shipped — both averages trailing | 48 bpm | **4.93 ms** (4.68–5.03) | 100.00 % | 3.79 % | 8/9 |
| short average centred | 48 bpm | **4.93 ms** (4.68–5.03) | 100.00 % | 4.07 % | 7/9 |
| both averages centred | **106.57 bpm** | **4.93 ms** (4.66–5.03) | 100.00 % | 4.07 % | 7/9 |

Nine nights of the Verity corpus, `tools/ppi-jitter-vs-ecg.mjs --dir <captures> --device verity
--sleep-only`, one run per variant. The acceptance bar in §4 is met by every row, including the row that
doubles the rate on a slow waveform: the jitter median does not rise and the match rate does not fall.
The corpus carries no low-rate night, and the jitter figure describes only beats that PAIR with ECG, so
a harmonic that fires at 48 bpm is invisible to both. The 48 bpm witness in `tests/dex-tests.js` is the
only surface that saw it. Logged as residue `2026-10-19-the-ppi-jitter-endpoint-cannot-see-a-2x-harmonic`.

**What the safe half costs.** Centring the short average moves three fixture-equivalence legs. The detector recovers
one beat at the record start, where the trailing mean needed history before the first block could form
(`ppi.n` 43 → 44). The node then marks that beat as not analyzable (`analyzablePct` 100 → 98), and the
RMSSD bias median moves 3.79 % → 4.07 % with one night leaving the Integrator CVHR band. Mechanism and
predicted direction hold; the second surface does not confirm them. Six fixtures and three equivalence legs would
move for a change with no measured benefit, so it stays unshipped.

**For whoever picks #10 up.** The row argues from the published method, and that argument is weaker than
it reads. `PPGDEX-BEAT-DETECTION-PERF-AND-HRV-FIDELITY-FOLLOWUPS-2026-07-02-BRIEF.md` §3 records that
this block already departs from Elgendi on the FEATURE, and for a measured reason: the clipped-amplitude
square recovered 10 beats in 6.5 min on a real channel against 338 for positive-slope energy, because a
supra-physiologic baseline transient dominates the amplitude energy. A window placement specified for
one feature does not carry to another by citation.

So the remaining case for centring the short average rests on the group delay alone, and that delay
costs nothing the endpoint can see. It needs a low-rate
surface in the endpoint first — a seeded slow night, or a corpus night under 50 bpm. Centring the
one-beat average needs no further work — this measurement refutes it, and the 48 bpm assertion will
catch it again.

### ✅ #6 EXECUTED 2026-10-19 (#3678) — the premise it rested on is measured, and it is false

`channelSNR` scored ONE ~90 s window from the middle of the record, and `pickChannel` ranked the three
LEDs on it for the whole night. On a 7.7 h night that window is 1 part in 300. The reference channel it
chose carries the scope trace, every morphology value and the SQI, and the PPI spine is re-derived on it.

**The premise, quoted from the §2 note that recorded it.** `PPGDEX-BEAT-DETECTION-PERF §2` demoted a
whole-record scorer to this windowed one for speed, and recorded the reason: *"a representative 60–120 s
window ranks the 3 LEDs identically to the whole night"*. Its Done-when clause reads *"the reference
channel on the reference night is unchanged vs the whole-record scorer"* — one night.

**Measured 2026-10-19 over 27 real Verity nights** (2.4–7.7 h, ~176 Hz, the box corpus): the mid-window
pick differs from the whole-night p25 pick on **8 of 27**. So the premise is false as written, and the
rate matches this brief's own prediction of 2 of 8.

**And the magnitude is small, which the brief never said either.** The mid-window pick's own whole-night
p25 sits a median 1.0 % and at most 2.5 % below the best channel's. The three LEDs are near-identical
(§1.2): the channel spread is a median 3.5 % and at most 12.2 %. So the pick was a near-tie, and the
single-point-of-failure was real without ever having been expensive on this corpus. What the change buys
is a bound: nothing bounded how wrong one 90 s window could be, and now the score reads every window.

**The perf trade it reverses costs 0.60 s.** Scoring all three channels over both bands across a 7.7 h
night takes 0.60 s, which is 3.6 % of what parsing the same file costs. The §2 note describes *"~6
whole-record filter passes before detection even started"*, and that is what under a second buys.

**What moved.** `PpgDex.html` manifestHash `70dc617787fb` → `f04d99a5cec4`, computeHash `a48ff5c3263e` →
`98529940d0e2`. All six fixtures regenerated. Three synthetic goldens moved `recording.contentId` and
its two `evidence.inputHash` mirrors, so the interval series moved and no surfaced metric did. **The
real-night fixture moved its two hash fields and nothing else** — on that 8.5 min slice the whole-night
p25 picks the channel the mid-window scorer picked.

**`PPGDEX-MULTICHANNEL-FUSION` §2 had already named this defect**, from the other direction: *"~0.25 %
of the data choosing the reference for 100 % of it"*, and an armband shift at 02:00 leaving the pick
stale. Its answer was to FUSE the three channels rather than pick one, and a 20-night null refuted
fusion (sign test p = 0.359), which left the windowed pick standing unexamined for another three months.
That brief also benchmarked per-window SNR selection at 614.9 ms over a 121 min file — the same order as
the 0.60 s measured here, and it was quoted there as the cost of doing selection *properly*.

**One committed metric moved, and it is the seeded witness.** The `qrs-equiv` worker's known answer
`PpgDex rMSSD (seed 12345)` reads 41.4 → **41.2**. On that seed the pick moves from ch2 to ch0, and both
margins are a near-tie: ch2 led the mid window 4.0227 to 4.0170, ch0 leads the p25 3.8587 to 3.8489.
`synth-gen.js renderPPG` builds ch2 at 1.05× pulse with 1.1× motion and 1.1× wander — 5 % more signal for
10 % more noise — and the per-window scores show where that is paid: in the two worst windows (t=400 s,
t=480 s) ch0 leads by 0.069 and 0.072, its largest margins anywhere, while ch2's 12 wins sit in clean
windows and never exceed 0.017. The midpoint sampled ch2's favourable region. **The direction was
predicted before the number was read**: a noisier reference jitters foot placement, rMSSD is a
successive-difference statistic, so leaving the noisiest channel must lower it. Each channel's own spine
ranks the same way (ch0 39.7 · ch1 39.1 · ch2 41.4, and ch2 alone at `cleanBeatPct` 97 against 98). `nn`
stays 551 and `cleanBeatPct` 99 either side, so this is interval TIMING on a cleaner channel, not
detection. The real-night fixture picks the same channel as before, which is why no fixture metric moved.

**p25, not the mean or the median.** A bad hour has to cost a channel the pick. The median forgives any
defect that holds for less than half the night, and the mean lets one clean hour pay for a bad one.

**§∅ in the scorer.** A window holding a non-finite sample is not scored low, it is not scored. A channel
with no scorable window carries `snr: null` and `nWindows: 0`, never `0`. `pickChannel` reads finiteness
rather than ordering, because `null > -Infinity` is TRUE in JavaScript — so the retired comparison would
have handed the reference slot to an unscorable channel ahead of a measured zero.

### ✅ #11 EXECUTED 2026-10-19 — the gate was a beat COUNT, and the bands now answer to the span

`buildEpochs` cuts 300 s windows by the clock (`for (let e0 = 0; e0 < tEnd; e0 += epLen)`) and drops an
epoch only at `idx.length < 5`. `lombScargle` refuses only at `nn.length < 8`. Neither gate reads a
DURATION, so an epoch holding 8 beats across 20 s reported `vlf`, `lf` and `hf` as if 300 s of signal
stood behind them.

**The criterion, pre-stated.** A covered span of `S` seconds resolves nothing below `1/S`. A band whose
UPPER edge sits at or below that floor holds no resolvable bin at all, so it reads `null` with
`bandReason: 'span-below-band-resolution'` — never `0` (§∅). A band that loses only its LOWER edge counts
as truncation, not absence: reduced coverage annotates (owner 2026-09-17), so it keeps its value and
carries `spanSec` beside it. The band edges alone fix the refusal thresholds: VLF refuses at or below
25 s, LF at or below 6.67 s, HF at or below 2.5 s.

**What dies with a refused band.** `totalPower` means the sum of the reported bands — the Task-Force
identity the suite asserts — so a total over the surviving subset would under-report by exactly the
refused band, and it refuses alongside any of them. `lfhf`, `lfnu` and `hfnu` need lf AND hf. `respRate`
is the HF argmax. Each reads `null` when its own inputs do. The epoch projection in the export carries
`spanSec` and, when it fires, `bandReason`; a key absent from a full-support path keeps the shape
byte-stable, exactly as `cvhrReason` and `ppiConfReason` already do in this file.

**Measured over 1099 epochs from 32 sessions of the box corpus**, counted at the shipped gate's own
output: 1098 report at least one band. The shortest covered span runs 35 s, so **this corpus refuses
nothing** — the change buys a bound, not a repair of a value anyone has seen. What it changes on every
night is the annotation: 1098 of 1098 band-reporting epochs carry a VLF whose LOWER edge needs 333 s
against a median covered span of 299 s, so every reported VLF sits truncated, and now says so by carrying
its span. Ten epochs cover under 120 s and two cover under 60 s. HF is never span-limited anywhere in the
corpus.

**VLF annotates rather than refuses, and that is deliberate.** The tempting remedy — fall back to the
whole-record spectrum for the low band — reaches for a number this programme already rejected.
`ppgdex-dsp.js` records that split as a grid lottery, with `df` pinned at 0.002 Hz against a night's
intrinsic ~3.8e-5 Hz, which is why the deep audit moved the primary band set ONTO the 5-minute epoch
median. Nothing honest stands ready to swap in, so the epoch VLF keeps its truncated value and reports
the support it rests on.

**No committed fixture moved a band value.** `tools/regen-ppgdex-goldens.mjs` moved 6 fixtures and the
census names only `manifestHash`, `computeHash` and the new `spanSec`
(`timeseries.epochs.0.spanSec: undefined → 37.35`). So the gates cannot witness this change on their own,
and two seeded tests carry it instead.

**The witness is a PAIR, because a refusal and a measured zero look alike.** `JSON.stringify(NaN)` reads
`null`, so an assertion comparing a band set through it can never fail. A flat 8-beat series spaces its
beats 1 s apart, spans 7 s and floors at 0.1429 Hz: VLF refuses, LF survives by 0.007 Hz and HF survives
wide, so the set reads `[null, 0, 0]` — one band absent, two measuring a real zero. A new flat 400-beat
series spans 399 s, floors at 0.0025 Hz under VLF's own lower edge, and reports every band as `0` while
attaching no reason. The first proves that a band with no resolvable bin refuses; the second proves that a
resolvable band does NOT refuse merely because its answer is zero.

**What this item does NOT ship.** The row pairs the duration gate with per-band minimum durations well
above the resolution floor — three cycles of a band's lowest frequency, for instance. That threshold nulls
the VLF of every epoch in this corpus, and the paragraph above says why nothing honest replaces it. The
inner-gap threshold also stays open: 5 of the 1098 epochs report across a gap over 60 s, and picking the
number from those 5 would read a threshold off the data it judges (§🧾). Both wait for a measured gap
distribution, and the gap one wants a residue row once somebody measures it.

### ▶ #5 EXECUTED IN PART 2026-11-22 — the join and the overlap assert landed, the per-file fs half did not

The row asks for three things: a per-file sample rate, a sensor-ns join, and an overlap assert. Two
of them landed here. One did not, and the next session should not have to re-derive which.

**The join — LANDED.** `parseSensorXYZ` rebases `relNs` to the stream's own first kept sample. So
`relSecOf` returned seconds-from-the-FILE-start while every motion consumer read it as
seconds-from-`t0Ms`. Over the canonical corpus that offset exceeds one 0.25 s grid cell on 1104 of
1413 paired ACC and PPG files. Median 0.675 s, IQR 0.33..1.19 s, p95 1.66 s, worst 3.5 h.

The row's
own "3.5-4.2 s (~600-sample) misregistration" understates the tail and overstates the median.
`relSecOf` now anchors each stream on its own wall-clock base, which mirrors
`motiondex-dsp.js relSecOf` (DEEP-AUDIT-II §7.2).

**The overlap assert — LANDED, in the §∅ form.** An inertial file that does not overlap the PPG span
now covers no cell. `meanMotionIndex` refuses and names `no-inertial-coverage`. Before this change
that same file reported `motionCoveredFrac` 1 and `meanMotionIndex` 0.03 with no reason at all.

**Per-file fs — HALF DONE, and I measured the remaining half.** `_nativeHz` reads the median
inter-sample interval, and the ~1 s gravity window of `accMag` uses it. Two sites still derive the
rate from `accRows.length / durSec`:

- the ~2 s gravity low-pass for posture — an under-stated rate shortens that window in real time;
- the `need` floor in `postureDetailAtSec` — an under-stated rate LOWERS the floor, so a thinly
  covered window passes a guard §∅ wrote to refuse it.

The second one is a design call, not a substitution. On the suite's own 1800 s posture case the floor
moves from 250 samples to 750, and that window holds exactly 750. A one-sample shortfall would flip
it. Somebody must pick that threshold against a measured coverage distribution, never against the
case that happens to sit on the boundary.

Status stays IN-PROGRESS.

### ✅ #5 COMPLETED 2026-11-23 — the per-file fs half landed, and the floor has a measurement under it

The section above asked somebody to pick this threshold against a measured coverage distribution,
never against the case that sits on the boundary. This is that measurement.

**Both remaining sites read the native rate.** The ~2 s gravity low-pass and the `need` floor in
`postureDetailAtSec` both took `accRows.length / durSec`. Both now take `_accHz`, keeping the span
average only as the fallback for a stream too short to hold three samples. All three rate sites in
the node now agree.

**The `need` floor did two jobs, and that was the real defect.** It was the refusal line AND the
denominator of the confidence coverage factor. As the session average it fell with the packet loss
it had to judge, so a window only had to be as covered as the session around it. §🧾 calls a
threshold the data moves no decision at all. `need` is now the count a FULLY covered 30 s window
holds at the native rate, and `GRAV_MIN_COVER = 0.5` states the fraction a window must carry.

**The measurement.** 2228 thirty-second windows, read from the first hour of 19 ACC files over
20 MB, sampled evenly from the 289 such files in the corpus. Window coverage is bimodal:

| p01 | p05 | p25 | median | below 0.5 | below 0.9 | below 1.0 |
|---|---|---|---|---|---|---|
| 0.012 | 0.998 | 0.999 | 0.9998 | 4.08 % | 4.22 % | 59.9 % |

Almost nothing lies between 0.5 and 0.9. A window is either essentially complete or nearly empty,
so the exact fraction carries little weight anywhere in that gap. The old floor had no such luck: it
equalled a COMPLETE window whenever the ACC spanned the session, so it cut through the dense mass
at the top and refused **46.6 %** of those 2228 windows over a dropped packet or two.

**What moves.** On a complete night the node stops refusing about half its posture windows and
scores them, with the coverage factor stating any shortfall. On the one badly lossy file in the
sample (native 202.7 Hz, span average 9.3 Hz) eleven windows run the other way: the node scored
them at a confidence of 1, and they now refuse. The suite group
*PpgDex posture — the gravity floor is the native rate* carries both directions, and 7 of its
behavioural legs red against the previous source.

⚠ The probe takes `durSec` as the ACC span itself, which makes the old floor as strict as it can
be. Where the accelerometer stops before the recording ends the old floor fell further. This
finding therefore understates its lax half and overstates its strict half.

Status stays IN-PROGRESS: items #9, #10 and #2 treatment (3) are open.

## 5 · Acceptance / Done-when

- **Primary endpoint: PPI jitter sd**, measured against paired H10 ECG using the §2.2 per-epoch alignment,
  reported as the median across ≥10 nights with its IQR. A change that does not move jitter, coverage, or a
  *correctness* defect is not worth its fixture churn.
- **No change may raise** median jitter, or lower median beat sensitivity below 1.0000.
  **⚠ RE-BASED 2026-08-03 — the 5.92 ms literal is retained below as history, but is NOT the bound.**
  This bound was a bare constant produced by the §2.2 apparatus, and §2.2 **names the method and no
  tool**, so the apparatus was never committed. The threshold was therefore unverifiable: nobody —
  including its author — could re-derive it, and a gate whose number cannot be reproduced cannot be
  enforced against a change. Re-measured with `tools/ppi-jitter-vs-ecg.mjs` (committed 2026-08-03,
  PR #756) on the current corpus, the **Verity** — the very device 5.92 ms describes — reads
  **8.36 ms** (15 nights, IQR 4.63–31.61).

  **The gap is NOT attributable** (corpus, method and figure are indistinguishable with no committed
  instrument to diff), so 5.92 ms is **not declared wrong and not overwritten with 8.36** — swapping one
  unverifiable constant for another would repeat the defect rather than fix it. What changes is the
  bound's FORM:

  > **The bound is a re-derivation, not a number.** Before a `ppgdex-dsp.js` change, run
  > `node tools/ppi-jitter-vs-ecg.mjs --dir <captures> --device <verity|o2ring> --sleep-only` and record
  > the median. After the change, run it again on the same corpus. **The after-median may not exceed the
  > before-median.** Both numbers go in the PR.

  This is enforceable by anyone at any time, which the constant never was. Baseline recorded 2026-08-03
  for reference, not as a threshold: **Verity 8.36 ms · O2Ring finger 8.16 ms** (16 nights, IQR
  6.52–21.46). Historical: the original §2.1 table's 5.92 ms (IQR 3.98–10.61, range 3.02–48.80).
  See `docs/PPGDEX-FINGER-HRV-VALIDATION-2026-08-03.md` §4 and
  `PPGDEX-JITTER-AND-REFERENCE-FOLLOWUPS-2026-08-03-BRIEF.md` §1.
- **No change may move the beat-count ratio out of 0.95–1.05 on any night, and the drop tally and the
  covered rate range go in the PR beside the two medians above** — added 2026-10-20, discharging
  `2026-10-19-the-ppi-jitter-endpoint-cannot-see-a-2x-harmonic`. The two medians above could not see a
  change that DOUBLES the detected rate, and the reason is the gate inside the endpoint rather than the
  corpus alone.

  `ppiJitterMs` refuses a window in which no two matched pairs are consecutive. A detector firing twice
  per beat leaves every second beat unpaired, so the refusal fires and the corpus loop drops the epoch.
  The epochs that survive are the ones where nothing went wrong, and both medians then read clean —
  a harmonic does not score badly here, it leaves the population. Measured 2026-10-20 on a planted
  48 bpm train: the clean train reads a jitter and a count ratio of 1.00, and doubling every beat
  refuses the jitter outright while the count ratio reads 2.00. The selftest pins both halves.

  So the endpoint now reports three figures the two medians cannot carry, and §4 reads them:
  the **beat-count ratio** finger/ECG per epoch, taken BEFORE the jitter gate; the **epochs dropped**
  by reason (thin · no envelope lag · jitter refused), because an epoch that never reached a figure
  still happened; and the **covered rate range** from the ECG side, because a variant that only
  misbehaves at 48 bpm is invisible on a corpus that never goes there.

  Measured 2026-10-20 on the sleep nights of the Verity leg: 9 nights, 810 epochs kept. The drop tally
  reads 0 thin, 0 no envelope lag and 0 jitter refused. So the gate never fired on this corpus, and the
  counters stand as a tripwire rather than a recovered loss.

  The ratio median is 1.00 with an IQR of 1.00–1.00, and the worst single epoch reads 1.85. That epoch
  sat inside both medians the whole time, which read 7.65 ms and 99.6 % on the same run. The covered
  reference rate has a median of 49.4 bpm, over epochs from 41.6 to 133.6 bpm.

  The ratio is a coverage bound, not a repair: a harmonic confined to a stretch of a night still only
  moves the ratio over the epochs it touches, and the per-night figure is a median. Quote the range with
  the figure, and never read the medians as a statement about rates the corpus does not contain.
- **Gate cost per `ppgdex-dsp.js` edit** (`CLAUDE.md` §🧪, §🔏, memory `tepna-three-stage-build`):
  `node tools/build.mjs --app PpgDex`, then `build-analysis.mjs` **and** `build-docs.mjs` (orchestrators,
  analysis and docs all inline the DSP — skipping these reds the CI drift guards), `npm run typecheck`,
  `biome format --write` on the whole changed file, `Dex-Test-Suite.html?full` all-green, fixture
  regeneration, `verify-provenance.html`. The `env.equiv` PPG leg **will** red for #1, #2, #6, #7, #10 —
  regenerate **all** PpgDex fixtures, not just the named one.
- **Export-inertness is computed, never asserted** (`CLAUDE.md` §🔒): either `computeHash` did not move
  (give the hash) or re-verify with `DEX_UPLOADS=<corpus> node tools/verify-fixtures.mjs`.
- **Drop a changeset** as the last action (`changes/README.md`).

## 6 · Open experiments

- **E-1 — ANSWERED 2026-08-03: NO** (§6.1). Foot-domain consensus does not recover the 1-of-3 drop
  rate — it roughly quintuples it — for no PPV gain. Apparatus: `tools/ppg-foot-consensus-e1.mjs`.
  The run's *incidental* finding (§6.2) is the one worth acting on.
- **E-2 — ANSWERED 2026-10-19: NO** (§6.5). Repairing autogain level steps before filtering is worth a
  median 0.147 ms of rMSSD over 19 eligible nights, under the pre-stated 0.35 ms bar: 78 % of what a
  level-step detector finds is motion. Apparatus: `tools/ppg-autogain-e2.mjs`. The run's *incidental*
  finding is the one worth acting on, and it is a mask question, not a filter one.
- **E-3 — ANSWERED 2026-08-04 (§6.4): the refutation STANDS, residual CLOSED.** On sleep nights fusion
  is a wash (+0.03 ms, 1.003x); the apparent 0.94 ms all-nights win lives entirely in daytime segments
  where nothing could promote. Apparatus: `tools/ppg-fusion-e3.mjs`.
- **E-4** — occlusion ramp to zero perfusion, to resolve the OFFDAC question (§1.6).

### 6.1 · E-1 is answered, and the answer is no

Scored on **18 Verity nights** against paired H10 chest ECG, shipped peak vote vs foot-domain vote,
identical chaining/refractory discipline so the two differ only in the domain they vote in:

| | peak vote (shipped) | foot vote (E-1) | Δ median |
|---|---|---|---|
| 1-of-3 drop rate | median 3.05 % (IQR 0.39–8.32) | median 16.10 % (IQR 1.16–28.82) | **+13.04 pp** |
| PPV @75 ms | median 95.76 % | median 95.76 % | +0.00 pp |
| recall of R-peaks | median 94.76 % | median 94.45 % | −0.31 pp |
| PPI-jitter sd | median 21.17 ms | median 21.47 ms | +0.29 ms |

E-1's premise was that the foot, being amplitude-invariant, should agree across channels *better* than
the peak. **It agrees worse.** The foot is a derived landmark (a tangent intersection reconstructed
from a minimum and a max-slope point), so its per-channel localisation noise is larger than the
peak's, and voting on it discards more beats rather than fewer. PPV is unmoved and jitter is
marginally worse, so there is no residual case for it either — we close E-1, and "blocking for any
consensus rework" is discharged.

Two qualifications, both against my own numbers. (a) The drop-rate columns count **clusters** in each
variant's own domain and are not a like-for-like ratio; the PPV/recall/jitter legs are the ones that
carry the verdict, and they are a wash. (b) On the *worst* nights (PPV 60–89 %) the foot vote was
consistently slightly better (e.g. 76.5 → 78.4 % PPV, 37.1 → 35.7 ms jitter). That is a real but small
effect confined to already-unusable nights, and it does not survive to the median.

**The de-offset step measured ~0 on every night** (per-channel median foot offsets 0.0–0.9 samples).
The premise that three wavelengths place the foot at measurably different instants is not borne out,
so that half of E-1 is inert — which matters for §6.2.

**E-1 does not apply to the O2Ring finger, and that is now measured rather than assumed:** all 6
finger nights collapse to **1 distinct channel** (`distinctChannelIdx` folds the replicated stream),
so `consensusBeats` takes its honest `nCh < 2` path and there is no vote to improve.

### 6.2 · What the run actually found — a channel that never joins the vote

**On 3 of 18 Verity nights one LED's peaks sit a fixed ~236 ms (13 samples) from the other two.** The
vote window is ±50 ms, so that channel joins **no** cluster: `kept3/3 = 0` for the entire night, every
surviving beat is 2-of-3, and the 3-LED vote silently runs as a 2-LED vote.

```
Polar_VeritySense_0C301E3F_20260720210   sign -1/-1/1   peak offset vs ch0 (ms) 0.0/0.0/-235.8   kept3/3=0
Polar_VeritySense_AC0C301E_20260725235   sign -1/1/-1   peak offset vs ch0 (ms) 0.0/-235.8/0.0   kept3/3=0
Polar_VeritySense_0C301E3F_20260721205   sign -1/1/-1   peak offset vs ch0 (ms) 0.0/-235.8/0.0   kept3/3=0
```

The displaced channel is in every case the one whose `detectChannel` **`sign`** was inferred opposite
to the other two — its "systolic peaks" land on the opposite phase of the pulse. A 4th night has
divergent signs with peaks still aligned (`kept3/3 = 7`), so **an inverted sign is correlated with,
but not sufficient for, the failure**; the operative condition is the displacement, which is what the
tool now flags.

**Severity — this is not a wrong number, it is a silent loss of redundancy.** Those nights still read
PPV 100 % and jitter 4.6–8.4 ms, because the two agreeing channels carry the record. What is lost is
the thing the vote exists for: there is no third opinion left, so a subsequent failure in either
survivor has nothing to outvote it. It also makes two shipped statistics misleading on those nights —
the drop rate reads ~51 % for what is a phase offset rather than a detection failure, and the
agreement ribbon reports 2/3 for every beat of a healthy 3-LED capture.

**The fix E-1 proposed was right; it was proposed in the wrong domain.** Measured foot offsets are
~0, so de-offsetting feet buys nothing — but a **peak**-domain de-offset (or a consensus-wide polarity
decision instead of the current per-channel one) addresses exactly this. That is a `ppgdex-dsp.js`
compute-path change with fixture consequences, so it is recorded here as the next experiment rather
than smuggled into a measurement PR:

- **E-5 — EXECUTED 2026-08-04 (§6.3): yes, on both halves.** A consensus-wide polarity decision
  restores `kept3/3` on all three affected nights and moves no other night's export — proven by
  `verify-fixtures`, not asserted.

### 6.3 · E-5 executed — the polarity decision is now device-wide

`orient` decided each channel's polarity **alone**, from the sign of its derivative-skewness with a
hard threshold at zero. Three co-located photodiodes share a polarity convention, so a channel whose
skew sits near zero could flip against two confident siblings on noise — and then never join a cluster
again for the rest of the night.

**The fix.** A *strict* majority of channels now decides the sign for all of them, and dissenters are
re-detected under it (`consensusSign` → `applyConsensusPolarity` → `detectChannel(chan, fs, forceSign)`,
the last param OPTIONAL and added LAST per §🧪, so the worker path is byte-unchanged). Deliberately
conservative in three ways, each pinned by a test:

* **only a strict majority acts** — a 1-1 split has no majority and is left alone; inventing a winner
  between two equally-confident channels would be worse than the condition being corrected;
* **unanimous records take an early-out and are byte-identical** — no re-detection, no export movement;
* **it re-runs the shipped detector on the corrected orientation** rather than shifting timestamps, so
  nothing is compensated after the fact.

**Measured effect** (real Verity captures, before → after):

| night | `kept3/3` | 1-of-3 drops | peak offset |
|---|---|---|---|
| 20260720210 | 0 → **21818** | 23202 → 795 | −235.8 ms → 0.0 |
| 20260725235 | 0 → **15486** | 15662 → 67 | −235.8 ms → 0.0 |
| 20260721205 | 0 → **7925** | 8305 → 187 | −235.8 ms → 0.0 |

End-to-end through `analyze`, the first night recovers **22154 → 22467 beats**. A clean night
(18166) and the committed fixture input (337) are **bit-identical**.

**Export-inertness is COMPUTED, not claimed** (§🔒). `computeHash` moved, as a DSP edit must, so the
claim was owed a re-verification rather than an assertion: `DEX_UPLOADS=… node tools/verify-fixtures.mjs`
re-ran the real corpus, the equiv fixture **reproduced**, and only `verifiedUnder` was re-stamped
(`40dbe2eceaf6 → 79869c74608d`). No fixture was regenerated. All four PpgDex fixture inputs have
unanimous signs, which is *why* they are untouched — checked before the code was written, not after.

**A note on how this was verified, because the first two attempts were wrong.** The mutation harness
initially reported every mutant SURVIVED — it was grepping the TAP count line instead of the summary,
so it could not have reported a kill. Once fixed, a real survivor appeared: deleting the call site from
`analyze` passed all 36 behavioural assertions, because a pure function nobody invokes is invisible to
tests of the function. The call-site assertion written to close that then *also* passed with the call
deleted, because its regex matched the function **declaration**. Final state: **7 of 8 mutants killed**,
the survivor documented equivalent (`signs.length < 2` → `< 1`, already covered by the `neg === 0`
branch). The lesson is the repo's own: a gate you have not watched fail is not evidence.

### 6.4 · E-3 answered — fusion still loses, and PCA-1 is the mean

§3.1 refuted waveform fusion on SNR and on whole-record PPI sd, leaving one residual: *"One dossier
measurement scoring timing on a much weaker detector favoured fusion; it may only show that fusion
rescues a weak detector. If ever revisited, score on PPI jitter with the SHIPPED detector, nothing
else."* Done, on 18 Verity nights against paired H10 ECG, every variant detected with `detectBeats`.

| variant | jitter, ALL nights (18) | jitter, SLEEP only (7) |
|---|---|---|
| consensus (shipped) | 21.17 ms | **8.50 ms** |
| best single channel | 21.49 (+0.32) | 8.50 (+0.00) |
| mean-of-3 | 20.23 (**−0.94**, 0.956×) | 8.53 (**+0.03**, 1.003×) |
| PCA-1 | 20.23 (−0.94) | 8.52 (+0.02) |

**The residual is closed, and it closed against fusion.** The all-nights column is the "win" — and it
is entirely daytime. Filter to sleep, the regime the promotion bar is about, and fusion is a dead
wash. PPV and recall move the same way (fusion's advantage sits in the IQR's lower half — the
87–89 % nights — never at the median). This is the identical shape to §3.2's ambient result, whose
apparent gains also came only from daytime/exercise files, and it is exactly the artifact the residual
named: fusion rescues a weak signal, and a weak signal is one no metric can promote on anyway.

**One §3.1 expectation does NOT survive, and it is worth correcting.** §3.1 found the GEV beamformer
collapsing to `[0.0006, 0.0397, −0.9992]` and concluded fusion "rediscovers channel selection". PCA-1
does not do that here: its weights are `[0.577, 0.577, 0.577]` = 1/√3 on **every** night, so PCA-1
rediscovers the equal-weight **mean** — and mean-of-3 and PCA-1 return identical beat trains, which is
why their rows above agree to 0.01 ms. That is a direct confirmation of §3.1's own ρ = 0.942–0.987
figure: when channels are near-collinear the leading eigenvector *is* their average. Collapsing onto
one channel is a property of the GEVD estimator, not of this sensor geometry. The refutation is
unaffected — fusion still loses — but the stated reason for it was wrong for PCA-1.

**A prerequisite worth recording.** Fusion could not have been measured honestly before E-5: averaging
or projecting channels whose polarity disagrees **cancels** the pulse, and the polarity split affects
3 of 7 sleep nights here. The shipped `applyConsensusPolarity` pass runs before any fusion in this
tool, so what is measured is fusion rather than the polarity defect. Pinned by a selftest assertion.

**Remaining open in §6: E-4 alone** (occlusion ramp to zero perfusion, which needs a deliberate
capture, not analysis). E-2 closed 2026-10-19 against the repair (§6.5).

### 6.5 · E-2 answered — the ringing is real, the repair cannot pay for itself, and most of what a step detector finds is motion

The row for #9 carried an unsourced cell: *"One verifier measured net benefit ≈ 0; measure before
merging."* `git log -S` finds that phrase only in this brief's own creation commit, `autogain` appears
in no source file and in no residue row, and no tool in the tree detects a level step. So the verdict
had no apparatus, and the item was unmeasured rather than answered. This section measures it.

**Apparatus: `tools/ppg-autogain-e2.mjs`** (`--selftest`, and a `tepna.verdict/1` object on every run).
The population is a stated rule, not a night list: every `Polar_VeritySense*_PPG.txt` under `--dir` at
or above 20 MB read through the symlink — **37 recordings, 2026-08-09 … 2026-08-19**. Four criteria are
stated in the file header before any count:

1. **Detection** on the raw chosen channel pre-filter, at the row's own site: 1 s block medians, a step
   where the adjacent medians differ by ≥ 5 robust sd of the blocks either side. The scale comes from
   the blocks' own IQR, so a step cannot inflate the figure that judges it.
2. **Window width** from the exported `settlingWidenSec(displacement, scale, 0.5, true)` — the brief's
   own closed form, at the detector path's 0.5 Hz corner, zero-phase, so the window opens on both sides
   of the step. This is that function's first use outside its unit test.
3. **Endpoint** `|rMSSD(all kept intervals) − rMSSD(intervals clear of every window)|`, where rMSSD is
   computed by a line-for-line mirror of the shipped `timeDomain` at full precision, because the node
   rounds rMSSD to 0.1 ms and the bar sits below that grid.
4. **The bar: 0.35 ms**, a tenth of §2.1's own 3.51 ms figure for 1 % rMSSD bias — so the threshold
   comes from this brief's published closed form and not from the data it judges.

| | all steps ≥ 5 sd | AC-quiet steps only |
|---|---|---|
| steps over the 19 eligible nights | 1226 (median 12.1/h) | 267 (22 % survive) |
| of those, ≥ 10 sd · ≥ 20 sd | 323 · 177 | 9 · 3 |
| median window width, each side | 3.09 s | 3.00 s |
| kept intervals a window touches | **1.34 %** | 0.47 % |
| of those, the clean mask already dropped | 6 % | 3 % |
| **median \|Δ rMSSD\|** | **0.459 ms** | **0.147 ms** |
| worst night | 2.757 ms | 0.528 ms |
| nights over both the bar and their own null | 12 of 19 | 3 of 19 |

**Two controls decide this, and both earned their place.** The POSITIVE control calls the node's own
`timeDomain(nn, cleanMask, null, adj)` and compares it with the baseline leg: it reproduced the shipped
rMSSD on **37 of 37** nights, and it failed on the first probe written for this experiment, which had
dropped the shipped clean-pair discipline and read 1.3 ms high. The NEGATIVE control is 40 seeded draws
that re-centre the same window set at random: dropping *any* 1–6 % of adjacent pairs moves rMSSD, so a
delta only counts above the p95 of that null. It immediately justified itself twice — the twelve nights
that clear it sit at **7–31×** their own null median, and it refuses all 18 nights whose whole-record
rMSSD runs 211–314 ms without any hand-drawn eligibility line.

**The answer is NO, and the discriminator is why.** A level-step detector fires on autogain *and* on
motion, and the two differ in a readable way: autogain moves the DC level and leaves the pulse AC
alone, while motion moves the level and inflates the AC with it. Count a step as autogain only when
`max(iqr[b−1], iqr[b]) < 2 ×` the record's AC scale and **1226 steps fall to 267** — 78 % of what the
detector finds is motion-shaped. The median delta falls with them, from 0.459 ms to **0.147 ms**, under
the pre-stated bar, and the count of nights clearing it falls from 12 to 3. The discriminator is
deliberately generous toward calling a step autogain, so 0.147 ms **over-states** the autogain share.
Repairing autogain steps before filtering cannot buy a tenth of 1 % rMSSD bias, and the row's blast
radius is every PpgDex fixture.

**The reconciliation with §1.5 holds.** §1.5 measured 39 steps in one night on ch0 at 5–25× the pulse
AC. The large steps here run at the same order — 177 steps at ≥ 20 sd over 19 nights — and the ≥ 5 sd
bound admits roughly seven times as many, almost all of them small.

**What this cannot say.** The endpoint is PPG-internal: it shows that the intervals around a level step
carry excess beat-to-beat variability, never that they are *wrong*, since nothing here references the
paired ECG. An ECG-paired follow-up would read the real error — and it owes §#10's lesson, that an
endpoint scoring only beats which pair with ECG is blind exactly where the pairing fails. The delta is
also a CEILING on a repair, not a prediction of one: dropping a damaged interval and repairing it both
converge on the clean population's statistic, so the figure bounds what any repair could recover and
does not say a repair would recover it.

**The measurement leaves one finding worth acting on, and it is not about autogain.** Over the eligible
nights a level-step-keyed window marks a median 1.34 % of kept intervals whose beat-to-beat variability
sits at 7–31× a matched random null, and the shipped clean mask keeps about **94 %** of them. That is a
mask question rather than a filter question, and most of it is motion. Logged as residue.

## 7 · References

1. Polar Electro. `polarofficial/polar-ble-sdk` issues #52, #152, #188, #445, #648, #671, #844;
   `documentation/products/PolarVeritySense.md`; Polar Measurement Data specification. `[POLAR]`
2. FCC IDs `INW4J` (Verity Sense) and `INW2L` (OH1) — internal photographs and test reports. `[POLAR]`
3. Polar Electro patents US9179849, US9314174, US9629562 — green optical heart-rate measurement. `[POLAR]`
4. Texas Instruments AFE4404 (SBAS689D) / AFE4900 datasheets — 3-LED mode phase structure, OFFDAC. `[POLAR]`
5. Peralta E, Lázaro J, Bailón R, Marozas V, Gil E. Optimal fiducial points for pulse rate variability
   analysis from forehead and finger photoplethysmographic signals. *Physiol Meas.* 2019;40(2):025007.
   PMID 30669123. [DOI 10.1088/1361-6579/ab009b](https://doi.org/10.1088/1361-6579/ab009b) `[LIT]`
6. Peláez-Coca MD, Hernando A, Lázaro J, Gil E. *IEEE J Biomed Health Inform.* 2022;26(2):539–549.
   PMID 34310329. [DOI 10.1109/JBHI.2021.3099208](https://doi.org/10.1109/JBHI.2021.3099208) `[LIT]`
7. Charlton PH, et al. Detecting beats in the photoplethysmogram: benchmarking open-source algorithms.
   *Physiol Meas.* 2022;43. [DOI 10.1088/1361-6579/ac826d](https://doi.org/10.1088/1361-6579/ac826d) `[LIT]`
8. Elgendi M. On the analysis of fingertip photoplethysmogram signals. *Curr Cardiol Rev.* 2012;8(1):14–25
   (TERMA). `[LIT]`
9. Task Force of the ESC/NASPE. Heart rate variability: standards of measurement, physiological
   interpretation and clinical use. *Circulation.* 1996;93(5):1043–1065. `[LIT]`
10. This work: `papers/ppg-ecg-hrv-validation.html` (Draft v2), `papers/ppg-quality-gate-pooling.html`.
