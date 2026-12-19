<!--
  README.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

<div align="center">

# Tepna — the Dex Suite

### Read one raw biosignal → grade every number → fuse across signals.
**Your data never leaves the browser — and CI proves it on every commit.**

[![Live at tepna.net](https://img.shields.io/badge/live-tepna.net-2a6fdb?style=for-the-badge)](https://tepna.net)
[![Suite v3.12.0](https://img.shields.io/badge/suite-v3.12.0-2a6fdb?style=for-the-badge)](CHANGELOG.md)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2a6fdb?style=for-the-badge)](LICENSE)
[![DOI](https://zenodo.org/badge/1286425809.svg)](https://doi.org/10.5281/zenodo.22068939)

[![No network · CI-enforced](https://img.shields.io/badge/no_network-CI--enforced-1f8a5b)](no-network.html)
[![Every metric graded](https://img.shields.io/badge/every_metric-evidence_graded-8a5cf6)](#every-number-is-graded)
[![Reproducible](https://img.shields.io/badge/20_of_23_papers-regenerate_from_their_tool-8a5cf6)](papers/papers.html)
![Nodes](https://img.shields.io/badge/nodes-9_live-555)
![Releases](https://img.shields.io/badge/releases-78_shipped-555)

**[tepna.net](https://tepna.net)**  ·  [github.com/Plantucha/Tepna](https://github.com/Plantucha/Tepna)

<!-- readme-synced: 06545a2ca 2026-12-19 -->
<sub>Counts on this page last stamped at commit `06545a2ca` (2026-12-19) by the release cut, which rewrites this line each release. The rest of the page is authored. `git log --oneline 06545a2ca..origin/main` lists what landed since.</sub>

</div>

Tepna is a set of single-signal analyzers for the physiology sensors people actually own — a ring
oximeter, a chest strap, an armband, a CGM, a CPAP machine — plus one capture box that records them
all night on one clock. Each analyzer reads **one** raw signal, derives its metrics, and reports over a
shared bus (**Ganglior**) so a fusion layer (the **Integrator**) can read across signals. Every number
carries an **evidence grade**. The suite uploads nothing, ever: a headless gate boots every shipped surface
and fails the build if anything reaches for the network.

What it finds that **holds** ships as a graded metric. The project publishes what **fails** too — [*Dead
Ends*](papers/dead-ends.html) is the citable map of the walls. The long-form *why* is
[`docs/WHY-THIS-EXISTS.md`](docs/WHY-THIS-EXISTS.md).

---

## Deterministic by design. AI-assisted in development.

Tepna uses AI as a software engineering tool. It does not use AI as a signal-processing engine.

- **No generative model reads your data.** No analyzer, no part of the Ganglior bus and no part of
  the Integrator calls a language model or a remote service. The no-network gate fails the build
  when a shipped surface reaches for the network. The capture box records and stores, and calls no
  model.
- **Most methods are explicit code.** Signal decoding, filtering, beat detection, feature extraction
  and every metric follow versioned code that you can read.
- **One exception: sleep stages come from fixed neural networks.** ECGDex and OxyDex stage a night
  with the Klimbat feature networks (Planicka 2026, v0.4.0, CC BY 4.0, [doi:10.5281/zenodo.25029926](https://doi.org/10.5281/zenodo.25029926)).
  EEGDex stages with a fixed network of its own. The weights ship inside each page and run on your
  device. These networks classify epochs and generate nothing. The code hash covers their weights,
  but you cannot read a weight the way you read a formula.
- **AI agents build and audit the code.** Several AI coding sessions write the code, review it, write
  the tests and mutation tests, and keep the docs. One human owner directs them and sets the rules
  they work under. The sessions also set each metric's evidence grade. All of that work ends before
  a release, as code and data that you can read and run again.

**Reproducible under defined conditions.** One input file, one configuration and one version of the
code give the same numbers. A known-answer gate holds this on every commit: each fixture binds the
hash of its input and the hash of the bundle's code to the hash of the output
([`verify-provenance.html`](verify-provenance.html)). The parts below vary. The gates set the first
two aside by name:

| what varies | why |
|---|---|
| the `generated` time in every export | it records when you clicked export |
| the VO₂ max estimate and the Karvonen heart-rate zones | they read your profile (age, sex), which is configuration, not input |
| the GlucoDex demo days | the demo generator draws random numbers; it reads no file of yours |
| the last bits of a result across browsers | JavaScript does not fix the last bit of `Math.exp` and its kin, and the stage weights ship at half precision; the gates run one browser engine |
| the recording itself | radio timing, device clocks and sensor contact differ every night; reproducibility starts at the saved file |

**Reproducible is not correct.** A number that comes back the same every time can still be wrong.
Accuracy needs validation against a reference, and the evidence grade below says how far each metric
got. A passing CI run proves that the code does what the tests ask. It does not prove the physiology.

**AI builds and audits the instruments. The instruments measure.**

---

## Get it running

```bash
git clone https://github.com/Plantucha/Tepna.git
```

Open **`index.html`** in a browser and click your device. No build, no server, no install: every app
is one self-contained HTML file that runs from disk. One sensor is a complete starting point — an
O2Ring alone feeds OxyDex, an H10 alone feeds ECGDex and PulseDex, a Muse headband feeds EEGDex — and an Android phone running the
free Polar Sensor Logger or the Wellue app produces files the apps read directly. The capture box is
the always-on, one-clock upgrade, not the entry fee.

---

## The apps

| App | Signal | Device | What it reports | Guide |
|---|---|---|---|---|
| **OxyDex** | SpO₂ · motion | Wellue O2Ring | ODI-4 · T90 · hypoxic burden · motion % · arousal index | [reference](OxyDex%20Reference.html) |
| **ECGDex** | raw ECG | Polar H10 | QTc · rMSSD · beat-level RR | [reference](ECGDex%20Reference.html) |
| **PulseDex** | RR intervals | Polar H10 · Coospo · Wahoo | rMSSD · SDNN · nonlinear HRV | [reference](PulseDex%20Reference.html) |
| **PpgDex** | raw PPG | Polar Verity Sense · O2Ring | PPI → HRV · pulse-wave morphology | [reference](PpgDex%20Reference.html) |
| **HRVDex** | HRV summaries | exports | an additive multi-day HRV ledger | [reference](HRVDex%20Reference.html) |
| **GlucoDex** | CGM | exports | Time in Range · GMI | [reference](GlucoDex%20Reference.html) |
| **CPAPDex** | CPAP therapy | ResMed EDF | pressure · leak · respiratory events · breath rate | [reference](CPAPDex%20Reference.html) |
| **MotionDex** | IMU | Polar Verity Sense · H10 | body position · actigraphy · motion quality | [reference](MotionDex%20Reference.html) |
| **EEGDex** | raw EEG | Muse | band powers · hypnogram · sleep architecture | [reference](EEGDex%20Reference.html) |

Each app writes a `ganglior.node-export` JSON. The **Integrator** fuses them; the **Data Unifier**
routes single dropped files to the right app; **OverDex** does the same for a whole folder.

---

## Every number is graded

Each metric carries one of five evidence tiers, shown as a disc badge whose **shape** encodes trust
(so it reads the same in greyscale and to colour-blind users). A higher tier is not a better metric,
only a louder one.

| Tier | Means | Example |
|---|---|---|
| **measured** | read off the device | mean SpO₂, mean HR |
| **validated** | anchored to a published standard | ODI-4 · rMSSD · SDNN · QTc · Time in Range · GMI |
| **emerging** | published, device-dependent | nonlinear HRV, cardiopulmonary coupling |
| **experimental** | internally consistent, not externally confirmed | hypoxic burden (fixed-94 % area) |
| **heuristic** | directional only | VO₂ max estimate from HRV |

Each node states the grade of every metric it shows in its own `<node>-registry.js`, in the `evidence`
field. A large share sits at experimental or heuristic. That distribution is the honest version of the
count, which is why the ladder leads. If you read nothing else, read the validated row.
**validated** means that the formula follows a published standard. It is not a clinical validation
of this device, this pipeline or this suite, and no part of Tepna is a medical device.

---

## The privacy claim is a test

[`no-network.html`](no-network.html) statically scans every shipped surface, boots each one in a
trapped iframe where any cross-origin request throws, and asserts zero egress; a planted canary inside
the gate means a vacuous "all clear" cannot pass. Every bundle also ships a strict Content-Security-
Policy with `connect-src 'none'` and hash-only `script-src`. [`verify-provenance.html`](verify-provenance.html)
content-addresses every bundle and every known-answer fixture, so a shipped app is provably the code
it claims to be.

**Every pull request must pass every protected check** (the list is `FALLBACK_REQUIRED` in
[`tools/pr-walker.mjs`](tools/pr-walker.mjs))**:** `tests` (**36,191 assertions** across **1593 groups**,
six partitioned shards) · `no-network` · `types` · `biome` · `browser-gates` (every bundle booted
headless, computed values asserted in the DOM) · `stale-file` (an edit that never read the upstream
version cannot overwrite a brief) · `capture-host` on py3.12, py3.13 and py3.14 —
**12,900+ Python tests** at a 100 % statement *and* branch floor — and a diff-scoped **mutation** gate
that breaks the lines a PR touched and refuses to merge what the suite would not notice. `CodeQL` runs beside them,
and a `static` job re-derives every ledger the tree claims so a stale artefact reds the PR.

---

## The Health Box

The apps read files; something has to write them. **`capture-host/`** is a Python service for a small
bedside PC that holds the live Bluetooth links — H10 ECG, Verity PPG and IMU, the O2Ring's SpO₂ and
raw PPG, the Muse's raw EEG, the CPAP's live flow — and writes the vendors' own file layouts into per-night folders. It
is a producer outside the browser suite: no app ever talks to a device. It has its own gate,
`capture-host/check.sh`, because this code runs unattended against hardware that misbehaves while
nobody is awake.

Every morning the box judges the night it recorded. **Night QC** checks coverage and gaps, the
**loss audit** attributes every minute worn but not recorded to its cause and holds it to the owner's
bar (≤ 1 % of worn time), and **SOLID-NIGHT** composes one verdict per night across devices and
bands. Every judgement is one `tepna.verdict/1` object with a pre-stated criterion, written beside its
prose — and an absent measurement is `null` with a reason, never a zero.

Per-device capture instructions without the box live in [`how-to-collect/`](how-to-collect/health-box.md).

---

## Method, in four rules

- **Measurement before interpretation.** A number is not a measurement until someone checks the
  acquisition path that produced it. ECGDex's `estimatedAHI` was withdrawn in v2.0.0, not relabelled:
  it correlated with device-scored AHI at r = −0.151.
- **Time is a measurement.** Two devices reporting milliseconds need not share one. The Clock Contract
  puts every stream on a floating wall-clock axis, reconciles device crystals against the capture
  host with a running median that refuses rather than guesses, and names a drawn axis as drawn.
- **Agreement is not confirmation.** Two sensors agreeing is evidence only if they are independent;
  the spread of residuals, not a rate, decides whether a recording holds a second clock at all.
- **The suite tests the gates too.** `tools/mutate.mjs` and the Python mutation gate break the code on
  purpose and report what the suite fails to notice; the ledger records each surviving mutant with
  the probe that excused it, and never waves one through.

**In `3.12.0` (2026-12-16 → 2026-12-19, 100 commits, 99 changesets).** 10 added · 5 changed · 83 fixed · 1 security. Full history in the **[changelog](CHANGELOG.md)**.

---

## Suite at a glance

**Suite version:** 3.12.0 &nbsp;—&nbsp; **78** ledger-backed releases, each computed from a green tree, with **0 changesets** pending since (the tree is exactly the release).

20 of the **23 working preprints** in [`papers/`](papers/papers.html) regenerate from the live
tool behind them; the index tags the three that do not yet. The methods overview is
[`Science.html`](Science.html); the system design is [`Architecture.html`](Architecture.html).

---

## The hardware

Every sensor is bone-stock and spoken to over the vendor's own protocol; the CPAP link is read-only by
construction. Approximate US street prices, 2026:

| Hardware | Role | Price |
|---|---|---:|
| Lenovo ThinkCentre M900 Tiny (used) | the Health Box | ~$120 |
| Wellue O2Ring-S | overnight SpO₂ · pulse · motion · raw PPG | ~$170 |
| Polar H10 | raw ECG · RR · IMU | ~$90 |
| Polar Verity Sense | raw PPG · IMU | ~$105 |
| nRF52840 dongles ×3 (open-source Zephyr HCI image) | the box's Bluetooth radios | ~$30 |
| ez Share WiFi SD card | pulls the CPAP's card | ~$25 |
| | **core capture kit** | **≈ $550** |

Optional: a GPS stratum-1 time server (the box holds microsecond offsets against it), a ResMed
AirSense 11 (therapy equipment that was already there), an Abbott Lingo CGM, a Muse S Athena for the
EEG node (EEGDex). One attended lab night costs more than the whole kit and records one night; this records every
night, raw, in your own bed. The two are not substitutes: if you suspect a sleep disorder, see a
physician, and bring your exports.

---

## Repo map

| You want… | Look at |
|---|---|
| a map of every document | [`DOCS-INDEX.md`](DOCS-INDEX.md) — start here before opening any brief |
| the 60-second orientation for contributors | [`ORIENTATION.md`](ORIENTATION.md) |
| the house rules | [`CLAUDE.md`](CLAUDE.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`ARCHITECTURE-PRINCIPLES.md`](ARCHITECTURE-PRINCIPLES.md) |
| how an app is built | `<node>-dsp.js` · `-render.js` · `-app.js` · `-registry.js` + `<App>.src.html`; edit these, never the bundled `*.html` |
| the research tools and papers | `*-analysis.html` and [`papers/`](papers/papers.html) |
| every script, indexed | [`docs/TOOLS-INDEX.md`](docs/TOOLS-INDEX.md) |
| open verified defects | [`briefs/RESIDUE.md`](briefs/RESIDUE.md) |

## Acknowledgements

Tepna stands on others' documented work: [nglessner/o2ring-s-protocol](https://github.com/nglessner/o2ring-s-protocol)
(the O2Ring-S protocol reference), [m-kozlowski/airbreak-plus](https://github.com/m-kozlowski/airbreak-plus)
descending from [osresearch/airbreak](https://github.com/osresearch/airbreak) (the CPAP protocol),
[Polar Sensor Logger](https://play.google.com/store/apps/details?id=com.j_ware.polarsensorlogger) by j-ware,
and the open-source foundations the capture lane leans on: [bleak](https://github.com/hbldh/bleak),
[mutmut](https://github.com/boxed/mutmut), chrony.
[Development tools (not shipped)](THIRD-PARTY.md#development-tools-not-shipped)
names every tool this repo builds, checks and searches with, gives each one's
licence, and shows that none of them reaches a bundle. Built in the open with
[![Built with Claude Code](https://img.shields.io/badge/built_with-Claude_Code-D97757?logo=anthropic&logoColor=white)](https://claude.com/claude-code).

## Licensing

Apache-2.0. Author: **Michal Planicka** ([ORCID 0009-0008-3501-3596](https://orcid.org/0009-0008-3501-3596)).
Brand: **Tepna**. See `LICENSE`, `NOTICE`, `CITATION.cff` and `THIRD-PARTY.md`. Tepna is **not a medical
device** and does not diagnose, treat or monitor any condition.
