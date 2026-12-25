<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->

**Status:** PROPOSED (core BUILT, remainder the cohort lane of §5 — verified 2026-12-25, Plover, against `origin/main`: the app, the registry, the goldens, the landing card and the README rows are on main. The stager is scored against laboratory scorings, and that study gave FAIL, so the Integrator rule of §6 is dropped. Muse files exist now. Section 7a gives the evidence, and it wins over the older text of this line) · Previous header: PROPOSED — 2026-09-20 (RE-SCOPED by owner ruling 2026-09-20: "try a public EEG dataset first". Zero Muse files exist in the corpus (re-verified 2026-09-02) and no device is being sought now; the pipeline is to be validated on public sleep-EEG — NSRR PSG EEG channels, to which access is approved — before any hardware. The Muse-specific build is deferred behind that) · **Created:** (undated — pre-2026-07-03, grandfathered) · **TRIAGED 2026-09-25 (Magpie):** the NODE is built — `eegdex-dsp.js`, `codegen/generated/eegdex-registry.js`, `eegdex-reference.html`, `codegen/manifests/eegdex.manifest.json`, `tools/eegdex-selftest.mjs`. **The 2026-09-20 re-scope is NOT started:** no public-dataset ingest exists in `eegdex-dsp.js` or `tools/`, and doc-search over the code corpus returns no code hit for the subject at all — verify the RE-SCOPE, not the original plan. Stop: nobody has chosen the dataset. **RE-VERIFIED 2026-11-04 (Magpie):** the finding above still holds. `eegdex-dsp.js` declares no parse, ingest or EDF entry point, and `tools/` holds only `eegdex-selftest.mjs`. The NSRR text that arrived in the node is the data-use acknowledgement, not an ingest. The stop is unchanged: nobody has chosen the dataset. **SURFACE BUILT 2026-11-09 (Magpie, #eegskel):** the EDF ingest and the app surface now exist — `EEGDSP.ingestEDF` reads an EEG channel out of `cpapdex-edf.js`'s reader, `eegdex-render.js` and `eegdex-app.js` draw it, and `EEGDex.src.html` co-loads the four modules. The 2026-11-04 line above is superseded on that one point only: an EDF entry point exists, and EDF is the format NSRR PSG ships. §7.1 is discharged (see the eight `eegdex · …` groups in `tests/dex-tests.js`, which both runners now EXECUTE rather than read). §7.2 to §7.4 are NOT: there is no `EEGDex.html`, the node is not on the roster, and the cohort lane is untouched. **The stop is still the dataset** — the ingest has never seen a real recording, so registering the node would ship an unexercised path. **BUNDLE SHIPPED 2026-11-14 (Heron, #eegsurf; owner order 2026-11-14, board #6256 and #6258):** `EEGDex.html` is now the tenth provenance-gated bundle, and `EEGDSP.genOvernight` writes a seeded overnight night that returns its own ground-truth hypnogram. Every simulator surface reads "synthetic — not a recording". §7.2 and §7.3 are discharged, and the cohort lane of §7.4 stays untouched. **The dataset stop stands:** a deterministic simulator exercises the registration path while no real recording has, so the landing tile keeps "soon" and the README keeps *planned*. **INGEST VALIDATED ON REAL NSRR PSG 2026-11-30 (Osprey, `#eegnsrr`; the owner's dataset choice, board #10213 item 3): THE DATASET STOP IS DISCHARGED.** `EEGDSP.ingestEDF` read every SHHS1 PSG record EXACTLY — `ok`, a finite `fs`, a sample count equal to the header's `recordsRead * fs * recDurSec`, and a parsed header stamp — against a band pre-stated at >= 99.5 %: CLAIM eegIngestExactRecords = 5136 FROM analysis/eeg_ingest_nsrr_shhs1_2026-11-30.json#population/scored records, with CLAIM eegIngestThrew = 0 FROM analysis/eeg_ingest_nsrr_shhs1_2026-11-30.json#population/threw thrown and none refused (`tools/nsrr-eeg-ingest.mjs`, driven by `nsrr-score-pool.mjs`; verdict PASS, half-width +/-0.0000). CLAIM eegHeaderStampParsed = 5136 FROM analysis/eeg_ingest_nsrr_shhs1_2026-11-30.json#pooled/headerStampParsed header stamps parsed, and CLAIM eegOffsetMinNonNull = 0 FROM analysis/eeg_ingest_nsrr_shhs1_2026-11-30.json#pooled/offsetMinNonNull carried a zone, which is the Clock Contract's own answer for an EDF header that states none. The ingest leg of §7.1 now rests on a corpus and not only on bytes authored inside a test. **THE STAGER IS STILL UNVALIDATED** — the annotation XML is not read, and a hypnogram scored against the SHHS1 expert labels is a separate claim with its own band, so the landing tile keeps `EEGDex · soon` and the READMEs keep *planned*. **One finding, NOT fixed in that PR:** the EEG channel auto-pick is decided by the EDF header's channel ORDER, because the ingest's label pattern takes the first match. SHHS1 spells the EEG labels five ways (`EEG(sec)` · `EEG 2` · `EEG` · `EEG sec` · `EEG(SEC)`, counted in analysis/eeg_ingest_nsrr_shhs1_2026-11-30.json#pooled/byChannel), and CLAIM eegOrderDecidedDerivation = 5081 FROM analysis/eeg_ingest_nsrr_shhs1_2026-11-30.json#pooled/orderDecidedDerivation headers carry more than one of them. The node therefore took the primary `EEG` label on CLAIM eegPrimaryLabelPicks = 74 FROM analysis/eeg_ingest_nsrr_shhs1_2026-11-30.json#pooled/primaryEegLabelPicks records and a secondary derivation on all the rest. Neither derivation is wrong and either stages. The choice was accidental rather than declared (row `2026-11-30-eegdex-channel-pick-follows-edf-header-order`). The pick is unchanged, but the ingest now names its rule (`first-eeg-label-in-header-order`, or `named`) and every label the pattern matched, on the status line, on the `Channel` row and in the export's `quality` bag (`channelRule`, `channelCandidates`), so a reader sees that another derivation sat in the file.

# Build Brief — EEGDex (Muse single-channel EEG node) + cohort integration

> **For the next thread / an AI coder.** Read `CLAUDE.md` first (it is law), then `LEXICON.md`
> (naming), then this. EEGDex is the **8th Dex node** and the only one that can do *real* sleep
> staging — every other node ships a "sleep stages are HR/SpO₂ heuristics, **not EEG**" apology
> (see `OxyDex Reference.html`, `ECGDex Reference.html`, `ecgdex-registry.js`). EEGDex is the node
> those apologies point at. Build it to that standard or don't claim staging.

---

## 0. Decisions already made (override at will, but these are the recommended defaults)

| Fork | Default chosen | Why |
|---|---|---|
| **Input format** | **Mind Monitor CSV** (Muse) | The dominant consumer Muse export; one well-documented layout. Add Muse Direct / museS later as additional regex branches, same as we add Polar formats per-file. |
| **Headline metric** | **Real sleep staging** (Wake/N1/N2/N3/REM hypnogram) + band powers | The unique value. Sleep-architecture metrics (SOL/WASO/SE/N3%/REM%/cycles) ride on the hypnogram. |
| **Deliverable** | **Full node** (`eegdex-dsp.js` + `-registry.js` + `-render.js` + `-app.js` + `EEGDex.src.html` → bundle `EEGDex.html`) **and** cohort integration | Match the other nodes; don't leave a half-node. |
| **Cohort integration** | **Yes** — SYNTH `renderEEG` + EEGDex worker lane + staging scoring | EEGDex must be cohort-validated like the other 7 nodes. The synthetic ground truth **already carries a sleep latent** (see §5) so staging is scorable on day one. |
| **Staging evidence grade** | **`emerging`** | Single-channel automated staging is literature-backed but **not PSG-validated**. Never grade it `validated`. Band powers = `measured`; ratios = `emerging`; spindle/SWA = `experimental`. |

If the user wants raw-EEG-only ingest or PSG-grade claims, stop and re-confirm — those change the parser and the badges.

---

## 1. Non-negotiables inherited from the suite (do not relitigate)

- **File pattern:** build from external `eegdex-*.js` referenced by `EEGDex.src.html`, then bundle to
  standalone `EEGDex.html` via the inliner. **Edit the `.js` + `.src.html`, never the bundled `.html`;
  re-bundle after changes.** 100% local — no network, no CDNs.
- **Fonts:** system stacks only. No `@font-face`, no CDN, no woff2. (`'Inter'`/`'IBM Plex Mono'` in a
  stack that falls through to `system-ui`/`ui-monospace` is the house style — see `AUDIT.md`.)
- **`parseTimestamp` is a local duplicate** in `eegdex-dsp.js` (mirror it from any existing
  `*-dsp.js`; do **not** extract a shared util). This is intentional per the Clock Contract.
- **Naming (`LEXICON.md`):** the node is **`EEGDex`** — acronym stem stays all-caps, capital `D`,
  closed compound. Never `EegDex`, `EEG-Dex`, `eegdex` in prose. Global is **`EEGDSP`** (mirror
  `ECGDSP`/`OXYDSP` style), registry globals **`EEG_REGISTRY`** + **`EegRegistry`**.

---

## 2. THE CLOCK CONTRACT (verbatim from `CLAUDE.md` §🔒 — EEGDex MUST obey)

- Canonical unit: **UTC-normalized floating wall-clock ms** `tMs = Date.UTC(y,mo-1,d,h,mi,s,ms)`.
  Never a real UTC instant, never a `Date`/string as source of truth.
- Mirror `parseTimestamp(raw, opts) → { tMs, offsetMin } | null` with the full resolution order
  (numeric epoch → ISO+zone → ISO no-zone → explicit vendor regex → time-only+anchor → `null`).
  **Mind Monitor stamps** look like `2026-05-12 23:55:00.400` (no zone) → branch 3 (`Date.UTC` of
  components verbatim, `offsetMin=null`); some exports carry `±HH:MM` → branch 2 (zone authoritative).
  Add the exact Mind Monitor column/format to the parser by regex — **never** `new Date(str)`/`Date.parse`
  on a vendor string, **never** fall back to `now()`. A missing stamp must surface as `null`.
- Per-recording anchors: `t0Ms` = first valid sample's `tMs`; `dateAnchorMs` from full date in data,
  else 14-digit filename stamp, else file `lastModified`→floating, else `null` (date unknown).
- **Display ALWAYS via `getUTC*`** — `fmtClock/fmtDate/fmtDateTime` from `getUTCHours()/…`; pass
  `{ timeZone:'UTC' }` to any `toLocale*`. Viewer-timezone independence is a test (re-render under a
  changed `TZ` → identical clock).

### Export contract (cross-node currency)
Node JSON export: `schema.name:"ganglior.node-export"`, `schema.node:"EEGDex"`, `bus:"ganglior"`,
`recording.startEpochMs` = floating `t0Ms`, `ganglior_events:[{ t:"HH:MM:SS", impulse, node, conf, meta? }]`
with **wall-clock `t` (no date)**; new emitters SHOULD also write absolute floating `tMs` per event.
EEGDex events = stage transitions, arousals, spindle bursts, SWA peaks (impulse names below).

---

## 3. Evidence badges — ONE canonical source (`CLAUDE.md` §🎫)

- Apps load **`metric-registry.js`** (injects the badge stylesheet; exposes `MetricRegistry.BADGE_CSS`).
  Do **not** hardcode disc CSS. The 5-tier ladder is `measured · validated · emerging · experimental ·
  heuristic` (ranks 0→4); **disc shape = trust, never hue**.
- **Grade source of truth = `eegdex-registry.js`** (`EEG_REGISTRY`): each metric's `evidence` field.
  Build `EegRegistry` with `idForLabel`, `REGISTRY`, `ALIAS` (mirror `pulsedex-registry.js` /
  `ecgdex-registry.js` exactly — read one before writing).
- If you ship an `EEGDex Reference.html`, the **doc must conform to the registry**, not vice-versa.
- **Gate wiring:** to cover EEGDex in the shared `cohesion-badges` group, pass its
  `EEG_REGISTRY`+`EegRegistry`(+ reference-guide text if built) into `env` in **both**
  `tests/run-tests.mjs` **and** `Dex-Test-Suite.html`. Never reintroduce retired vocabulary
  (proxy→heuristic, composite→experimental, "provisionally validated"→emerging).

---

## 4. The EEGDex DSP (`eegdex-dsp.js`, exposes `window.EEGDSP`)

Mirror the structure of `pulsedex-dsp.js` (parser + pure math + a single analyze entry). Suggested API:

```
EEGDSP = {
  parseTimestamp,                       // mirrored, Clock-Contract
  parseMindMonitor(text) → { t0Ms, offsetMin, fs, chMicroV:{TP9,AF7,AF8,TP10}, bands?:{delta,theta,alpha,beta,gamma}, hsi? },
  analyze(rec, opts?) → {               // the whole engine
    t0Ms, durMin, fs, source,
    bandPowers:{ abs:{delta,…}, rel:{…} },           // measured / emerging
    hypnogram:[{ tMs, stage:'W'|'N1'|'N2'|'N3'|'REM', conf }],   // 30-s epochs — emerging
    architecture:{ TST, SOL, WASO, SE, n3Pct, remPct, nCycles, remLatency },  // measured-on-hypnogram
    spindles?:[{tMs,durMs,freqHz}], swa?:{ saPerHr, peakUv },     // experimental
    quality:{ analyzablePct, contactPct, meanHSI },              // measured/quality
    events:[…ganglior_events…], kernel:{hash,version}
  },
  // pure helpers (bandpass, welchPSD, epochStage, …) — give style objects UNIQUE names
}
```

- **Staging approach (emerging):** 30-s epochs; per-epoch relative band powers + a small rule/threshold
  or lightweight model → stage. Cite the basis (e.g. single-channel automated staging literature) in the
  registry `cite`. Keep it deterministic and dependency-free (no model downloads — 100% local).
- **Bands:** if the export carries Mind Monitor's precomputed band columns, you MAY use them (label
  `measured` for absolute, `emerging` for derived ratios); if raw-only, compute via Welch PSD on the
  4 channels (then everything downstream is your own math).
- **Contact/quality:** Mind Monitor exposes a Horseshoe/HSI contact indicator — gate epochs on it;
  surface `contactPct`. Off-head spans → `null` stage, not fabricated.

### 4a. The scored domain, and the posterior floor (DXS-1a, 2026-12-09)

**The node declares no in-bed window.** The scored domain is the recording the reader hands it. An epoch
recorded outside the domain the model was fit on still reaches the stager, and the fit answers a
posterior there as it does anywhere. No quality gate refuses such an epoch, because it is signal:
`epochBands` refuses a flat or a railed run only.

**`opts.minPosterior` is the floor, and it ships OFF.** Its default is `null`, which refuses
nothing, so no published figure moves. An epoch whose largest posterior falls under a floor the
caller sets reads `stage: null` with `absentReason: 'ambiguous-posterior'`. The absence is the
STAGE: `conf` and `deepScore` survive, because they are the posterior the fit really answered, and
nulling them would hide the measurement that explains the refusal. A floor that is not `null` must
be a finite number in (0, 1]; any other value refuses the night as `bad-posterior-floor` rather
than disabling itself, because a silent fallback to OFF would read as a night nothing refused.

**A low posterior says this model named no class. It never says the wearer left the bed.** The
out-of-bed detector is DXS-1b, and it waits on a judge set the owner names. The floor VALUE waits
on the same set and on a stamped pre-statement: turning it on moves SE, Wake % and the total sleep
time, and `EEGDex Reference.html` states that on each of those figures. The test sets the floor;
no shipped surface does (Kestrel's routing, board #14347, over the sizing in board #14342).

---

## 5. Cohort integration — the synthetic EEG lane

**The ground truth already has a sleep latent**, so staging is immediately scorable:
each `uploads/synthetic/ground_truth_nightN.json` event carries `meta.rem` (REM pressure 0..1) and
`meta.supine`; nights have `t0Ms`/`durSec`/`story`. Use these (and the apnea/desat timeline) to drive a
coherent hypnogram so the synthetic EEG agrees with the same night the other nodes see.

1. **`synth-gen.js` → add `renderEEG(tl)`** (mirror `renderRR`/`renderPPG`). Emit Mind Monitor-format
   CSV (or raw µV) for the night, with a latent stage track that: spends more time in N3 early-night,
   REM in later cycles (use the existing per-event `meta.rem` envelope as the REM-pressure curve),
   fragments around apnea clusters (arousals at event ends), all on **floating `tMs`**. Stamp the latent
   hypnogram into `SYNTH.groundTruth(tl)` as `hypnogram:[…]` so the cohort can score against it.
2. **`cohort-worker.js` → add EEGDex to a realm.** EEGDex is headless-friendly (CSV in, JSON out) and
   IIFE/clean-global if you keep `EEGDSP` self-contained — it can join the **`rrgluco`** realm (cheap)
   **or** get its own kind if staging is heavy. Add `'eegdex-dsp.js','eegdex-registry.js'` to that
   realm's `SCRIPTS`. Build the minimal envelope (band powers + hypnogram + architecture + quality +
   kernel) the way `runPulse`/`runGluco` do.
3. **`cohort-runner.html` → score it.** Add to `finishPatient` via the `extra` bag (like
   `ecgScore`/`cpapPerNight`): **staging accuracy + Cohen's κ** of detected vs latent hypnogram
   (epoch-aligned), plus REM%/N3% abs-error and architecture deltas. New flags: `eeg_stage_kappa_low`,
   `eeg_contact_low`, `eeg_threw`. Add distributions (κ, REM%, N3%) + a health row + a timing bar
   (`eeg` key, same plumbing as `ecg`/`ppg`). Folds into the same Integrator path.
4. **Frozen-seed reproducibility** still holds: `renderEEG` renders EEG from the same `tl` seed; no new RNG
   stream outside the established `mulberry32(tl.seed + offset)` pattern.

---

## 6. Integrator + cross-node (the payoff)

> **RULING 2026-12-25 (Tern, board #26425): the deference rule below is DROPPED.** The fused stage does
> not defer to EEGDex. The study of 2026-12-18 gave FAIL: none of the four primary summaries agrees, over
> 497 nights. The Integrator keeps the comparison in pairs (`compareSleepSources`, #8803). A new study with
> a pre-statement and a PASS can open the question again. A rule for clinic nights only is rejected,
> because the one set that agreed (`isruc`) was seen after the read.

- EEGDex emits the **authoritative hypnogram**. The Integrator (`integrator-dsp.js`,
  `IntegratorDSP.normalizeFile → runFusion`) should treat an EEG `sleep.stageMinutes`/hypnogram as
  **higher-evidence** than the HR/SpO₂/ECG sleep *proxies* — when an EEGDex record overlaps, the fused
  sleep stage should defer to it (and the other nodes' proxies become corroboration, not the source).
  Confirm the existing fusion overlap/kernel-audit path accepts the new node with no special-casing.
- **`fascia` back-compat alias** on input still applies (Integrator reads it); don't break it.

---

## 7. Definition of done (gates — `CLAUDE.md`)

1. **`Dex-Test-Suite.html`** all-green (`#summary` pill). Add EEGDex assertions to `tests/dex-tests.js`
   (the shared contract): `parseMindMonitor`/`analyze` signatures + return shapes, Clock-Contract
   round-trips (first/last shown == raw; viewer-TZ independence; overnight monotonic past midnight),
   and the `cohesion-badges` coverage (registry ≡ `dex-badges.css` ≡ any reference doc). Same file runs
   under `node tests/run-tests.mjs` — keep both runners' `env` updated.
   ✅ **DISCHARGED 2026-11-09** (`#eegskel`): eight groups under `eegdex · …`, executed by BOTH
   runners — `env.EEGDSP` and `env.EEGUI` are published in each, and an availability leg reds when a
   module fails to load, because each loader otherwise prints a console line only. They pin the
   synthetic hypnogram, the five band shares and their sum, the four named refusals, the EDF ingest
   over bytes authored inside the test file, the node export's stage events and the render strings.
   `parseMindMonitor` is NOT among them: the re-scope above replaced the Mind Monitor CSV with an EDF
   ingest, and no Mind Monitor file exists to write a round-trip against.
2. **Re-bundle `EEGDex.html`** from `EEGDex.src.html` after DSP/app changes, then open
   **`verify-provenance.html`** — no red verdicts (a fresh node has no stamped-hash fixtures yet, so
   "no provenance" on old fixtures is fine; just confirm the new bundle's `buildHash` computes).
3. **Cohort:** `cohort-regression.html` still green; a small `cohort-runner.html` FAST run shows EEGDex
   κ/REM%/N3% populated, 0 throws, fusion overlap intact.
4. Update `COHORT-VALIDATION-README.md` (add EEGDex to the lane node list + timing table) and the
   landing card (`index.html` line ~308: flip `EEGDex · soon` to live) and the `Planned` rows in
   `uploads/READ.ME.md` / `README_Ganglior.md`.

### 7a. State on 2026-12-25 (Plover, read against `origin/main` 0d3eb6ed1e)

| item | state | evidence |
|---|---|---|
| §7.1 the test groups | done 2026-11-09 | the note under item 1 |
| §7.2 the bundle | done 2026-11-14 | `EEGDex.html` and `provenance/EEGDex.json` |
| §7.3 the cohort lane | **open** | no code file holds `renderEEG`, and `cohort-worker.js` has no EEG line |
| §7.4 the landing card and the README rows | done | #5073 put EEGDex on the public site, and `index.html` links to `EEGDex.html` |
| §7.4 the cohort text | **open** | it goes with §7.3 |
| §6 the fused stage defers to EEGDex | dropped 2026-12-25 | the ruling at the top of §6 (board #26425) |

**Older statements that no longer hold:**

- "Zero Muse files exist in the corpus." The capture daemon writes Muse files since 2026-11-15, and
  #5079 reads its raw device frames (`EEGDSP.ingestMuseRaw`).
- "The stager is still unvalidated." `pre-statements/2026-12-18-eeg-night-summary-study.result.md`
  scored the shipped path against laboratory scorings of 497 nights in six sets. **The result is FAIL:
  none of the four primary night summaries agrees.** Thus the staging grade does not go up.
- "The channel pick is accidental." The node names its rule since #6343, and the residue row has the state "fixed".

**Note on §6.** The ruling at the top of §6 drops the deference rule, so no work remains there.

---

## 8. Capture provenance (mirror `CLAUDE.md` §🎙️)
Document EEGDex's real-capture path the way ECG/PPG document Polar Sensor Logger: **Muse headband →
Mind Monitor app** (or Muse Direct) → CSV export with its own timestamp column. Treat Mind Monitor's
export layout as a first-class input format; honor the Clock Contract on its stamps (regex the explicit
format). Add real column/timestamp formats to `eegdex-dsp.js` as you encounter actual files.

---

### Quick-start order for the next thread
1. Read `pulsedex-dsp.js` + `pulsedex-registry.js` + one `*.src.html` (structure) and `metric-registry.js`
   (badge injection). 2. Write `eegdex-dsp.js` (parser+analyze+staging) → `eegdex-registry.js`. 3. Wire
   `tests/dex-tests.js` + both runners; get green. 4. `eegdex-render.js`+`eegdex-app.js`+`EEGDex.src.html`;
   bundle; provenance-check. 5. `synth-gen.js renderEEG` + cohort worker/runner scoring. 6. Integrator
   deference + docs/landing. Commit-quality per step.
