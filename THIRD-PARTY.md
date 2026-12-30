# Third-Party Notices

**Tepna — Physiological-Signal Analysis Suite**
Copyright 2026 Michal Planicka · Licensed under Apache-2.0 (see `LICENSE`/`NOTICE`).

---

## Summary

Tepna bundles **no third-party source code** and (after the font change below)
**no third-party fonts** either. The shipped bundle makes **no network calls** —
no CDNs, no web fonts, no analytics, no telemetry. Everything runs locally from
a single HTML file per node.

**The hosting layer stands outside that claim.** The copy served from the project
website sits behind a CDN, and the CDN adds its own analytics script to every page
it serves. `tools/live-surface-audit.mjs` reads the served bytes and found that
script on all four audited pages on 2026-11-11. A bundle you download carries
none of it. All charts/visuals across every node are hand-authored (inline
SVG, or the first-party canvas renderer `hrvdex-chart.js` in HRVDex) — there are
no charting-library dependencies.

| Category        | Status                                                            |
|-----------------|-------------------------------------------------------------------|
| Code libraries  | None bundled. No runtime dependencies.                            |
| Fonts           | System stacks only (see below). No `@font-face`, no CDN.          |
| Network         | None in the bundle. 100% local / offline. The hosted copy carries a CDN analytics script (`tools/live-surface-audit.mjs`). |
| Data files      | User-supplied recordings only (`uploads/`). Not redistributed.    |

---

## Code libraries

**None.** The suite has no runtime code dependencies. HRVDex's charts are drawn
by a first-party canvas renderer (`hrvdex-chart.js`, Apache-2.0); every other
node uses hand-authored inline SVG. (Historically HRVDex inlined Chart.js +
@kurkle/color (MIT); these were removed in June 2026 and replaced with the
first-party renderer, so no third-party code ships.)

---

## Fonts

The suite uses **operating-system font stacks only**. The names `Inter` and
`IBM Plex Mono` may still appear in CSS `font-family` declarations, but they
are *fallback labels* — when the named font is not installed they resolve to
`system-ui` / `ui-monospace`. **No font binaries are shipped, fetched, or
embedded.** There is therefore no font-license obligation.

> PulseDex historically embedded **IBM Plex Mono** and **Inter** woff2 binaries
> as inliner assets. Both were removed in June 2026 so PulseDex matches every
> other node (system `ui-monospace` / `system-ui`). **No third-party font
> remains** anywhere in the suite.

---

## Clinical & scientific references (NOT code dependencies)

The metrics, formulas, and thresholds implemented in the analyzers are drawn
from the peer-reviewed literature. These are **scholarly citations**, not
software dependencies, and carry no software license. The authoritative,
per-metric reference lists live in the node reference guides (e.g.
`OxyDex Reference.html`, `ECGDex Reference.html`) and in the preprints under
`papers/`. Each metric also carries an evidence grade
(measured · validated · emerging · experimental · heuristic).

---

## Vendor data formats (interoperability, not bundled code)

The parsers read files produced by third-party hardware/apps (e.g. O2Ring /
Wellue / ViATOM oximeters, Polar H10 + Verity Sense via the Polar Sensor Logger
app, NSRR EDF/XML polysomnography exports). Supporting a vendor's file *format*
is interoperability and creates no licensing obligation; no vendor code is
included.

---

## Device protocols (interoperability implementations — no vendor code included)

The **capture host** (`capture-host/`, out-of-suite — it is not part of any
shipped `Foo.html` bundle) talks to sensors directly over BLE. Those protocol
implementations are original Apache-2.0 code written for interoperability; no
vendor source is copied or redistributed.

| Protocol | Our implementation | Provenance |
|---|---|---|
| **Polar PMD** (Polar Measurement Data — streaming ECG/ACC/PPG/PPI/gyro/mag over service `FB005C80`) | `capture-host/polar_pmd.py` | Wire format per Polar's published PMD specification, distributed with the Polar BLE SDK. |
| **Polar PS-FTP** (RFC60/RFC76 framing over characteristic `FB005C51` — read-only listing + fetch of onboard recordings, and `SET_LOCAL_TIME`) | `capture-host/polar_psftp.py` | Wire format per the Polar BLE SDK's protocol definitions (`pftp_request.proto` field numbering and the RFC60/RFC76 framing rules). |
| **Wellue / ViATOM "OxyII"** (0xA5 framing, CRC-8, live SpO₂/PR + finger PPG, stored `.dat` transfer) | `capture-host/oxyii.py`, `capture-host/pull_session.py` | Reverse-engineered from device traffic; documented in `briefs/O2RING-PROTOCOL-2026-07-17-BRIEF.md`. |
| **Polar PS-FTP over USB HID** (the same PS-FTP protobufs carried in 64-byte HID reports on the dock, `0da4:0008`) | `capture-host/probe_polar_usb.py` (read-only probe) | Framing corroborated against **`rsc-dev/loophole`** (MIT) — see the note below. |

**Polar BLE SDK** (`github.com/polarofficial/polar-ble-sdk`) — **not a
dependency.** It is proprietary (`spdx_id: NOASSERTION`;
`Polar_SDK_License.txt`), not an OSS licence, and Tepna does not link,
redistribute, or vendor any part of it. It is named here only because Polar's
protocol documentation ships with it and is the reference for the rows
above. Polar's terms additionally state that its SDK and devices are "not
intended to be used in life critical, life supporting or medical purpose" —
consistent with Tepna's own non-device intended-use disclaimer.

**`rsc-dev/loophole`** (`github.com/rsc-dev/loophole`, **MIT**, © Radoslaw
Matusiak) — **not a dependency, and no code is copied.** It is a Python
read-only file-access tool for older Polar watches over USB (A360, Loop, M400 —
and `0da4:0008` is literally the *Loop* product id our dock enumerates as). It
is cited because it independently documents the same USB framing Tepna derived
for `probe_polar_usb.py`: the `(len + 8) << 2` size/flags byte, the `len + 4`
RFC60 length, and the `[0x01, 0x05, packet_no]` host ACK. Being able to point at
an **MIT** implementation of those constants — rather than only at
`profanum429/v800_downloader` (**GPL-3.0**), which the probe consulted first —
keeps the provenance of Tepna's Apache-2.0 code clean. Protocol facts are not
themselves copyrightable, and the implementation is Tepna's own; the MIT
corroboration is belt-and-braces, not a licence grant either way.

Polar, Polar H10 and Verity Sense are trademarks of Polar Electro Oy; Wellue
and ViATOM are trademarks of their respective owners. Used for identification
only, with no affiliation or endorsement implied.

### Runtime libraries

`capture-host/requirements.txt` declares four third-party Python libraries. I
read every licence below from the installed distribution: its SPDX expression
where it publishes one, otherwise the `LICENSE` text it ships in its own
`dist-info`.

A version is a measurement, not a pin, so each table names its host and its
date. The **capture box** is production. Its venv is
`/opt/tepna/capture-host/.venv`, the interpreter `tepna-capture.service` names in
its own `ExecStart`, on CPython 3.14.4. The **rig** is the development checkout,
`~/Tepna/capture-host/.venv`, on CPython 3.13.11. I read both on
2026-10-18.

| Library | Box | Rig | Licence | Purpose |
|---|---|---|---|---|
| **bleak** | 3.0.2 | 3.0.2 | MIT | Cross-platform BLE central; the capture daemon's radio interface. |
| **PyYAML** | 6.0.3 | 6.0.3 | MIT | Parses `config.yaml`. |
| **aiohttp** | 3.14.3 | 3.14.2 | Apache-2.0 AND MIT | The monitor and control surface (`webmon.py`): scan, bond, forget, and the live waveform stream. |
| **cryptography** | 50.0.0 | 50.0.0 | Apache-2.0 OR BSD-3-Clause | AES-256-CBC for the ResMed AS11 encrypted BLE channel (`as11_cipher.py`). |

An earlier revision of this table read aiohttp 3.14.4 and cryptography 50.0.2.
Neither number matched either venv. The aiohttp figure equals the box's *Python*
version, which is the shape of a transcription slip.

`requirements.txt` declares `cryptography>=50.0.0`, the version both venvs carry.
A dependency bot had raised the floor to 50.0.1, which no venv met. That step only
relinks the wheels to OpenSSL 4.0.2, and the AS11 path calls no API it changed. The
owner lowered the floor on 2026-10-25, and row
`2026-10-18-the-cryptography-floor-is-met-by-neither-venv` records it.

#### The runtime closure

The four declared libraries pull in eleven more. Walking `requires_dist` with
each host's own environment markers evaluated returns the same fifteen
distributions on both, so only aiohttp's patch version differs between the
hosts. A walk that ignores markers over-counts: the rig also installs
`typing_extensions` for the development tooling, and the runtime closure asks
for that package only below Python 3.13.

| Library | Version | Licence | Pulled in by |
|---|---|---|---|
| **aiohappyeyeballs** | 2.7.1 | PSF-2.0 | aiohttp |
| **aiosignal** | 1.4.0 | Apache-2.0 | aiohttp |
| **attrs** | 26.1.0 | MIT | aiohttp |
| **cffi** | 2.1.1 | MIT-0 | cryptography |
| **dbus-fast** | 5.0.22 | MIT | bleak |
| **frozenlist** | 1.8.0 | Apache-2.0 | aiohttp |
| **idna** | 3.18 | BSD-3-Clause | yarl |
| **multidict** | 6.7.1 | Apache-2.0 | yarl |
| **propcache** | 0.5.2 | Apache-2.0 | yarl |
| **pycparser** | 3.0 | BSD-3-Clause | cffi |
| **yarl** | 1.24.5 | Apache-2.0 | aiohttp |

Every version above matches on both hosts. The whole closure is permissive and
Apache-2.0 compatible: MIT, MIT-0, BSD-3-Clause, Apache-2.0 and PSF-2.0. Three
packages publish a licence classifier rather than an SPDX expression
(`aiosignal`, `multidict`, `propcache`), so for those three I read Apache-2.0
from the `LICENSE` text each one ships. No copyleft licence appears anywhere in
the closure, and none of these packages reaches a browser bundle.

#### The zone helper's closure (installed by the owner, not by `requirements.txt`)

`capture-host/requirements-gps-zone.txt` pins the boundary lookup for
`gps_zone.py` (VIGIL-ZONE-TRAVELS TZ-3). The owner installs it on the capture box
at deploy. The daemon and CI do not install it. I read each licence from a
`pip install --target` of the pinned pair on the rig on 2026-12-04. The box does
not carry the pair yet.

| Library | Version | Licence | Pulled in by |
|---|---|---|---|
| **timezonefinder** | 9.2.0 | MIT | `requirements-gps-zone.txt` |
| **timezonefinder-data** | 4.2026.6 | **ODbL-1.0** | timezonefinder |
| **numpy** | 2.5.5 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | timezonefinder |
| **flatbuffers** | 25.12.19 | Apache-2.0 | timezonefinder |
| **cffi** | 2.1.1 | MIT-0 | timezonefinder |
| **pycparser** | 3.12 | BSD-3-Clause | cffi |

`timezonefinder-data` holds the boundary polygons of timezone-boundary-builder
release 2026f, which derives them from OpenStreetMap data. ODbL-1.0 covers the
data, not the code that reads it. The box only reads the polygons and
redistributes none of them, and no browser bundle reaches them.

---

## Development tools (not shipped)

These tools build, check, search and measure the repo. **No shipped `Foo.html`
bundles, links to, fetches or imports any of them.** The suite's runtime
dependency list stays empty with every one of them installed, so the summary at
the top of this file still holds.

Each version is the repo's own pin where one exists. Each licence was read from
the installed copy, from its own licence file, or from the tool's own output —
never from memory. Where no copy was available to read, the row says **not
verified** rather than quoting a licence.

### Build, lint, type and test

| tool | version or pin | licence | use | where it runs |
|---|---|---|---|---|
| **Node.js** | `>=18` (`package.json` engines); CI pins 20 and 22 | MIT (`Expat`, per the distribution's own copyright file) | runs the bundler, every gate and every tool under `tools/` | dev box · CI |
| **Biome** (`@biomejs/biome`) | 2.5.3, a `devDependency` | MIT OR Apache-2.0 | `npm run lint`, `npm run format` | dev box · CI |
| **ast-grep** (`@ast-grep/cli`) | 0.50.0, a `devDependency` | MIT (read from the installed package metadata) | `npm run verify:astgrep`, the four house rules over the syntax tree | dev box · CI |
| **Acorn** (`acorn`) | 8.18.0, a `devDependency` | MIT (read from the installed copy's own licence file) | parses a staged JS file in the write-time syntax guard | dev box |
| **TypeScript** (`tsc`) | 5.5.4, pinned inside `npm run typecheck` | Apache-2.0 | `tsc --noEmit` over the JS surface | dev box · CI |
| **Playwright** | 1.65.2, installed `--no-save` by the browser workflow | Apache-2.0 | drives the browser render-coverage gate | CI |
| **pytest** | `>=9.1.1` | MIT | the capture-host suite | capture box · dev box · CI |
| **pytest-cov** (with **coverage**) | `>=7.1.0` (coverage 7.15.2) | MIT (coverage: Apache-2.0) | the 100 % statement and branch floor | capture box · dev box · CI |
| **pytest-xdist** | `>=3.8.0` | MIT | runs that suite in parallel | capture box · dev box · CI |
| **pytest-timeout** | `>=2.4.0` | MIT | the per-test bound, so a hang still has a verdict | capture box · dev box · CI |
| **pytest-asyncio** | `>=1.4.0` | not verified | the asynchronous capture tests | capture box · dev box · CI |
| **Hypothesis** | `>=6.168.3` | MPL-2.0 | property tests over the clock surface | capture box · dev box · CI |
| **Ruff** | `>=0.16.9` | MIT | Python lint, and `ruff format` for style | capture box · dev box · CI |
| **mypy** | `>=2.3.1` | MIT | the ratcheting type gate | capture box · dev box · CI |
| **mutmut** | `==3.8.0`, pinned exactly | BSD-3-Clause | the diff-scoped mutation gate | capture box · dev box · CI |
| **ShellCheck** | 0.11.0, carried by the `shellcheck-py` wheel `>=0.11.0.1` | **GPL-3.0** (the wheel's own wrapper is MIT) | the shell lint in `capture-host/check.sh` | capture box · dev box · CI |
| **detect-secrets** | `>=1.5.0` | not verified | the secrets audit against the committed baseline | CI |

### Local search and local models

Rule 0 of this repo runs a search before any build, so this table covers what
that search uses. Each piece binds to the loopback interface and reaches no
network.

| tool | version or pin | licence | use | where it runs |
|---|---|---|---|---|
| **xerj** | v1.0.0-rc.105 (licence read 2026-11-30) | Apache-2.0 (read from its own repository; the binary prints none) | the hybrid index behind `tools/doc-search.mjs` | dev box, loopback only |
| the **local model runtime** (`ollama`) | 0.40.26 (licence read 2026-12-27) | MIT (read from its own repository) | serves the three models below | dev box, loopback only |
| **bge-m3** | the runtime's own tag | MIT (read from the model's own licence) | embeds a query and each document chunk for the search above | dev box, loopback only |
| **qwen3-coder:30b** | the runtime's own tag | Apache-2.0 (read from the model's own licence) | the local review baseline that `tools/dsp-review-qwen.mjs` measures | dev box, loopback only |
| **qwen3.8:27b** | the runtime's own tag | Apache-2.0 (read from the model's own licence) | the local baseline behind `tools/qwen-mypy-fix.mjs`, which proposes type patches a human reads | dev box, loopback only |

### Reference tools (not shipped)

`briefs/PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md` names these PhysioNet
packages as references for our own figures. **No box of this project installs one,
and no file here holds a line of one.** Each oracle that exists reads the
published paper and holds its own code. A tool that runs a package later must
start it as a separate process.

The licence is the one that the page of the package gave on 2026-12-22. Nobody
here read the licence files inside the packages.

| package | version | licence on its page | what follows it here | URL |
|---|---|---|---|---|
| **ECG-Derived Respiration** | 1.0.0 | ODC-By 1.0 | no oracle yet (row 1) | https://physionet.org/content/edr/1.0.0/ |
| **ECGPUWAVE** | 1.3.4 | ODC-By 1.0; the text of the same page says GPL | no oracle yet (row 2) | https://physionet.org/content/ecgpuwave/1.3.4/ |
| **WFDB Software Package** | 10.7.0 | GPL-3.0 | no oracle yet (row 2) | https://physionet.org/content/wfdb/10.7.0/ |
| **Sample Entropy Estimation** | 1.0.0 | ODC-By 1.0 | `tools/oracle-beat-statistics.mjs`, from the paper (row 3) | https://physionet.org/content/sampen/1.0.0/ |
| **Software for computing Heart Rate Fragmentation** | 1.0.0 | GPL-3.0 | `tools/oracle-beat-statistics.mjs`, from the paper (row 4) | https://physionet.org/content/heart-rate-fragmentation-code/1.0.0/ |
| **ECGSYN** | 1.0.0 | GPL-3.0 | `tools/oracle-ecg-model.mjs`, from the paper (row 5) | https://physionet.org/content/ecgsyn/1.0.0/ |
| **Model for Simulating ECG and PPG Signals with Arrhythmia Episodes** | 1.3.1 | GPL-3.0 | no oracle yet (row 5) | https://physionet.org/content/ecg-ppg-simulator-arrhythmia/1.3.1/ |
| **edf-anonymize** | 1.0.0 | ODC-By 1.0 | no tool yet (row 6) | https://physionet.org/content/edf-anonymize/1.0.0/ |
| **Apnea Detection from the ECG** | 1.0.0 | ODC-By 1.0 | no tool yet (row 7) | https://physionet.org/content/apdet/1.0.0/ |

### Copyleft, and why it reaches nothing

**One tool here carries the GPL, and it runs as a separate program.** A shell
script invokes ShellCheck as a child process and reads its text output. Nothing
links against it, and no file of this repo derives from it. The capture-host tests
import Hypothesis, which carries MPL-2.0. Those tests ship in no bundle, and this
project redistributes none of them. No `Foo.html` carries a byte of any tool on
this page.

### What is left out, and why

- **Two licences stay unverified.** `capture-host/requirements-dev.txt` declares `pytest-asyncio` and `detect-secrets`, and CI installs both. Neither sits in the environment that supplied every other licence here, so this page quotes none for them.
- **GitHub's own workflow actions.** `.github/workflows/` names checkout, language setup, cache, artifact upload, dependency review and code scanning. They run inside the hosted runner. No box of this project installs them, and this page reads no licence for them.
- **A table row needs a caller.** This page lists no tool that the tracked tree never names. That rule kept a symbol indexer and a passage reranker out: neither appears anywhere in the tree today.

---

## The data sets behind the EEG stage models

One model file carries the fitted numbers of the EEG stage model of EEGDex.
`eeg-stage-net-p88-2026-11-28.json` holds the weights of the small net, and
`eegdex-stage-net.js` evaluates it. Two files of a fitted formula stood beside
it until 2026-12-10, and they left the repository on that day. The fit of the
net read 8 public sleep corpora, under 14 fit names. No file holds a sample of
any recording, and no bundle fetches one.

Two of the three licences below ask for attribution as a condition. CC0 asks
for none. This section names every corpus of the fit, because the
project gives the credit to all of them.

Each row gives the identifier, the version and the licence that this project
read AT THE SOURCE on 2026-11-24: the snapshot's own description file, the
record's own metadata, or the project page. Where a source states no version,
the row says so. No cell comes from a second-hand inventory.

**The rows give an accession identifier and a version, and no DOI string.** The
DOI gate of this repo holds every DOI of a reader-facing surface against
`audits/CITATION-VERIFICATION-2026-08-05.json`, which records papers that
resolve at Crossref. A data-repository DOI resolves at DataCite instead, so that
ledger cannot verify one, and a row there would claim a check that nobody ran.
The identifier and the version below reach the same record.

| fit names | corpus | identifier and version | licence (read at the source) | what I read |
|---|---|---|---|---|
| `boashb` · `boaspsg` · `boashb.ff` · `boaspsg.ff` · `boashb.fm2` | The Bitbrain Open Access Sleep (BOAS) dataset | OpenNeuro `ds005555`, snapshot 1.1.3 | CC0 | the snapshot's own `dataset_description.json` |
| `surrey` | Surrey cEEGrid sleep data set | OpenNeuro `ds005207`, snapshot 1.0.0 | CC0 | the snapshot's own `dataset_description.json` |
| `isleeps` | Polysomnography Dataset for Sleep Analysis in Indian Stroke Patients | Zenodo record `14873844`; the record states no version number, and it is the last of its chain | CC BY 4.0 (the record gives `cc-by-4.0`) | the record's own metadata |
| `isleeps2` · `isleeps2.c` | Polysomnography Dataset for Sleep Analysis in Ischemic Stroke Patients | figshare article `29253068`, version 2 | CC BY 4.0 | the article's own metadata |
| `anphy` · `anphy.ff` | ANPHY-Sleep | OSF project `r26fh`; the project states no version number | CC0 1.0 Universal | the project's own licence record |
| `hmc` | Haaglanden Medisch Centrum sleep staging database | PhysioNet `hmc-sleep-staging`, version 1.1 | CC BY 4.0 | the project page |
| `ucddb` | St. Vincent's University Hospital / University College Dublin Sleep Apnea Database | PhysioNet `ucddb`, version 1.0.0 | Open Data Commons Attribution License v1.0 | the project page |
| `capslpdb` | CAP Sleep Database | PhysioNet `capslpdb`, version 1.0.0 | Open Data Commons Attribution License v1.0 | the project page |

A suffix on a fit name gives another view of the same night, never other data.
`.ff` and `.fm2` are other EEG derivations, and `.c` is a central derivation.
`boashb` and `boaspsg` are the headband recording and the laboratory recording
of the same subjects.

The two formula files that left on 2026-12-10 read these same corpora. So no
corpus outside the table reached a file that this repository carried.

Every licence above sits inside the set that this project accepts: CC0, CC BY
4.0 or the Open Data Commons Attribution License. No corpus asks for
non-commercial use, for a share-alike term, or for a signed agreement. The
sources also give three versions that the hand-off left open: 1.1 for `hmc`,
1.0.0 for `ucddb` and 1.0.0 for `capslpdb`.

### What each licence permits for a model fitted on the data

A fitted model is not a copy of a recording. It is a work that this project
made from the contents of a database. So the question here is narrow. May this
project put the fitted numbers inside a bundle that a reader keeps, and what
must travel beside them?

This project read the three licence TEXTS at their source on 2026-11-28, and
every clause number below comes from those texts. This table records what each
licence says, and it is not legal advice.

| licence, and the fit names under it | the clauses that answer | what the text permits | what must travel with the model |
|---|---|---|---|
| **CC0 1.0** — `boashb` · `boaspsg` · `boashb.ff` · `boaspsg.ff` · `boashb.fm2` · `surrey` · `anphy` · `anphy.ff` | §2 the waiver; §3 the fallback licence; §4 the limits | Every use, for every purpose, and a commercial one among them. The text puts NO condition on a person who redistributes the work, or anything that person makes from it. §4 keeps trademark and patent rights out of the waiver, and it clears no third-party right. | Nothing. This project names the corpus anyway. |
| **CC BY 4.0** — `isleeps` · `isleeps2` · `isleeps2.c` · `hmc` | §2(a)(1)(B) and §3(a)(4) for the share; §3(a)(1) for the notice; §4(b) and §4(c) for the database right | Adapted Material may be shared. §3(a)(4) lets this project put its own terms on its own contributions, while those terms may not stop a recipient from meeting the licence. Apache-2.0 stops nothing. §4(b) makes a database that this project derives from the contents into Adapted Material. | The credit to the creator, a copyright notice, a notice of this licence, a notice of the warranty disclaimer, a link to the material, and a statement that this project changed it. §3(a)(1). |
| **ODC-By 1.0** — `ucddb` · `capslpdb` | §1.0 for the definition; §3.1 for commercial use; §4.3 for the notice | A fitted model is a Produced Work, because §1.0 covers a work that results from the use of the whole or a substantial part of the Contents. §4.3 says that a Produced Work does NOT carry the §4.2 database notices. §3.1 includes commercial use. No share-alike term reaches a Produced Work. | One notice, when this project publicly uses the Produced Work: the notice tells the reader that the contents came from the database, and that the database is available under this licence. §4.3. |

**No licence of the 8 corpora blocks a fitted model from entering a bundle.**
No row is non-commercial, no row is share-alike, and no row asks for a signed
agreement. The three texts sit at `creativecommons.org/publicdomain/zero/1.0/`,
`creativecommons.org/licenses/by/4.0/` and `opendatacommons.org/licenses/by/1-0/`,
each one under its `legalcode` page where it has one.

### The notice travels with the bundle, and this page does not

A `Foo.html` of this project is ONE file, and a reader keeps that file alone.
This page stays in the repository, so it does not reach the reader of the
bundle. A bundle that inlines a fitted model therefore carries its own notice.

`EEGDex.html` inlines `eeg-stage-net-p88-2026-11-28.json` since 2026-11-28. It
inlined a formula file beside it until 2026-12-10. **The page
now carries the notice**, in the model section under the intended-use stamp: it
names each of the 8 corpora below, it groups them under the 3 licences, and it
gives the 2 licence texts that ask for a notice. Each corpus name on that page
is the string of the table below, byte for byte, and the group
`EEGDex stage net` of `tests/dex-tests.js` DERIVES the 8 names from this file
rather than holding a list of its own, so a renamed row reds the gate instead of
drifting away from the page.

Before that notice the page named no corpus and no licence: a search of the
built page for `BOAS`, `ds005555`, `cEEGrid`, `iSLEEPS`, `ANPHY`, `Haaglanden`,
`CC BY`, `CC0` and `ODC` returned 8 counts of 0, and the two hits for `ucddb`
and `capslpdb` were the `fit.names` string of the model file, which is an
identifier and not a notice. `briefs/EEGDEX-STAGE-NET-2026-11-28-BRIEF.md`
carried the fix as acceptance item 7. The one notice answered for three model
files then, and it answers for the net now.

## The Lapat parity vectors

| artefact | source | identifier and version | licence | what this project did |
|---|---|---|---|---|
| `tests/vectors/lapat-a2a-parity.json` | Lapat, formula file `apnoea/objects/A2a.json`, and the values of `est.py` and `fit.py` | Planicka 2026, release `v0.2.1`; doi:10.5281/zenodo.25362340 | CC BY 4.0 in the release, © 2026 Michal Planicka; Apache-2.0 in this repository, from the same author | It holds the two coefficients without a change, as test input. The five series are made up, and no recording is in the file |

**The release.** Planicka M. (2026). *Lapat: apnoea severity from one-hertz oximetry. Open-data fit, blind
test*, version 0.2.1. Zenodo, software. doi:10.5281/zenodo.25362340.

## The Klimbat small network in EEGDex

`EEGDex.html` inlines `eeg-stage-net-p88-2026-11-28.json` since 2026-11-28, and it loads with that
net since 2026-12-05. Since 2026-12-10 the net is the one stage model of the page. The Klimbat project
offers the same network in its release `v0.4.0`, as the member `eeg/small-net`. The manifest of that
release states the same SHA-256 for the weight file as the manifest of release `v0.1.0`.

| artefact | source | identifier and version | licence | what this project did |
|---|---|---|---|---|
| `eeg-stage-net-p88-2026-11-28.json` | Klimbat, the member `eeg/small-net`, one weight file of three nets | release `v0.4.0`; `tests/vectors/eegdex-klimbat-small-net.json` states the SHA-256 of the weight file, as the release manifest gives it | CC BY 4.0 in the release, © 2026 Michal Planicka; Apache-2.0 in this repository, from the same author | It compared the two files, number for number, and it changed no byte of the file in this repository. |

**The paper.** Planicka M. (2026). *Klimbat EEG: sleep staging from one EEG channel, fitted on open data
only: a small network, a stager that is a coefficient table, and what an unseen clinic calls deep
sleep.* Klimbat release `v0.4.0`. Zenodo, preprint, version 5. doi:10.5281/zenodo.25029887.

**The release.** Planicka M. (2026). *Klimbat: small sleep stagers from open data (code, formulas and network
weights)*, version 0.4.0. Zenodo, software. doi:10.5281/zenodo.25029926.

**The comparison, measured on 2026-12-05.** Each file holds 32 tensors, and every shape is equal.
The 76 standardisation numbers are bit-equal. 13,956 of 13,956 weights equal the release weight
written with 6 significant digits, which is the rounding that the file declares. 437 of them are
bit-equal as stored, so the two files are not byte-equal. The worst relative difference is 4.9e-6.

**The change is stated, as CC BY 4.0 §3(a)(1)(B) asks.** Each weight is rounded to 6 significant
digits. `tests/vectors/eegdex-stage-net.json` holds the rounded file within 1e-4 of the posteriors of
the fit.

**The fit corpora are the 8 of the section above**, so this section adds no licence to that set.

**The notice travels with the bundle.** The model section of `EEGDex.html` names the member, the
release, the licence with its link, the paper and the change.

## The expert marks behind the spindle read of EEGDex

EEGDex counts sleep spindles with a rule of its own. On 2026-12-24 a pre-stated read compared that rule
with the marks of one expert, on 8 excerpts. The rule failed, and it counts too many spindles. The text of
the metric says so. The plan of the read is `pre-statements/2026-12-23-prist-spindle-count.md`.

- **Set:** DREAMS Sleep Spindles Database.
- **Credit:** University of Mons, TCTS Laboratory (Stéphanie Devuyst, Thierry Dutoit), and Université
  Libre de Bruxelles, CHU de Charleroi Sleep Laboratory (Myriam Kerkhofs).
- **Licence:** Creative Commons Attribution-NonCommercial-NoDerivs 3.0 Unported (CC BY-NC-ND 3.0).

This repository holds no signal and no mark of the set. The rule was not tuned on it. The authors of the
set did not review EEGDex.

## The data sets behind the ECG stage model

`ecgdex-stage-features.js` computes the columns that the built-in stage network of ECGDex reads.
The weights are in this repository, in `ecg-klimbat-feature-net-v0.4.0-f16.json`, and `ECGDex.html`
inlines that file. Two files of a fitted formula of the same line stood beside it until 2026-12-10,
and they left the repository on that day. No file of this line holds a sample of any recording, and
no bundle fetches one.

**A bundle owes the attribution notice when a model file enters it**, and the first such pull
request landed on 2026-11-29. Two of the licences below ask for attribution as a condition, so
**the page carries the notice**, above the licence ribbon: it names each of the 12 corpora below,
it groups them under the 4 licences, and it gives the 2 licence texts that ask for a notice. Each
corpus name on that page is the string of the tables above and below, byte for byte, and the group
`ECGDex built-in stage network wiring` of `tests/dex-tests.js` DERIVES the 12 names rather than
holding a list of its own. It reads the 12 fit names of the network file, then maps each name to
the corpus cell of its own row. Seven of the names sit in the rows of the EEG section, and the last
row below points at them. So a renamed row reds the gate instead of drifting away from the page.

**The notice lost one cohort on 2026-12-10.** The fit of the formula read 13 names. The fit of the
network reads 12 of them: every name except `dodo`, the apnoea cohort of the Dreem Open Datasets.
The record of the Dreem Open Datasets stays in the table, because the healthy cohort `dodh` is in
the same record. So the 12 names still reach 12 corpora and 4 licences.

Seven of the names also fed the EEG models, so the section above already carries their rows. The
table below gives the five records that are new to this file, and it names the seven.

Each row gives the identifier, the version and the licence that this project read AT THE SOURCE on
the date the row states. No cell comes from a second-hand inventory. As in the section above, the
rows give an accession identifier and a version and no DOI string, because a data-repository DOI
resolves at DataCite and the repo's DOI ledger cannot verify one.

| fit names | corpus | identifier and version | licence (read at the source) | what I read, and when |
|---|---|---|---|---|
| `dodh` | Dreem Open Datasets, the healthy cohort | Zenodo record `15900394`, version v1 | MIT License | the record's own metadata, 2026-11-29 |
| `slpdb` | MIT-BIH Polysomnographic Database | PhysioNet `slpdb`, version 1.0.0 | Open Data Commons Attribution License v1.0 | the project page, 2026-11-29 |
| `covisleep` | COVISLEEP, a sleep data set for the effect of long COVID on chronic insomnia | Zenodo record `10527276`; the record states "First Upload" and no version number | CC BY 4.0 | the record's own metadata, 2026-11-29 |
| `msl` | Mobile Sleep Lab | Zenodo record `14020530`, version v2 | CC BY 4.0 | the record's own metadata, 2026-11-29 |
| `aauwss` | Aalborg University Wearable Sleep Study | Zenodo record `16919071`, version 1.1 | CC BY 4.0 | the record's own metadata, 2026-11-29 |
| `hmc` · `ucddb` · `capslpdb` · `isleeps` · `isleeps2` · `anphy` · `surrey` | the seven corpora the EEG section above names | as that section states | CC BY 4.0 · Open Data Commons Attribution License v1.0 · CC0 1.0 | as that section states, 2026-11-24 |

**No licence of the 12 corpora blocks a fitted model from entering a bundle.** No row is
non-commercial, no row is share-alike, and no row asks for a signed agreement. MIT is the one
licence this file adds to the set the section above lists, and it is permissive: it asks for the
notice, which the bundle already carries.

## The data sets behind the oximetry stage model

`tools/stage-lab-core.mjs` computes the 256 columns that the oximetry stage model of OxyDex reads: 135
of the `spo2.` block, 120 of the `pulse.` block, and `time_of_night`. No feature code is new to this
line. The model is the built-in stage network, in `oxy-klimbat-feature-net-v0.4.0-f16.json`, which the
section below describes. The file holds fitted numbers and no recording: no file of this line holds a
sample of any recording, and no bundle fetches one.

**A bundle owes the attribution notice when a model file enters it.** `OxyDex.html` inlines the
network file, and two of the licences below ask for attribution as a condition. So **the page carries
the notice**, above the licence ribbon: it names each of the 6 corpora below, it groups them under the
3 licences, and it gives the 2 licence texts that ask for a notice. Each corpus name on that page is
the string of the tables above and below, byte for byte, and the group `OxyDex built-in stage network
wiring` of `tests/dex-tests.js` DERIVES the 6 names from the MODEL FILE's own `source.fit_corpora`
rather than holding a list of its own, then maps each name to the corpus cell of its own row below,
because 5 of the names sit in rows that point at the sections above. So a renamed row reds the gate
instead of drifting away from the page.

The page carried a fitted stage formula from 2026-11-30, in a file of its own, fitted on the same six
names. That file left the repository on 2026-12-10, when the page became a one-stager page.

The fit names **six** cohorts, and every one of them already fed a model this repository ships, so
the two sections above already carry its record's row. The table below is therefore a map and not a
new set of reads: each row points at the row that states the licence, and only `boas` needs a row of
its own, because the sections above hold that record under two other cohort names.

The `boas` cohort of this fit is the oximeter channels of the BOAS laboratory recording — the same
OpenNeuro snapshot that `boashb` and `boaspsg` name above, read for a different pair of channels.

| fit names | corpus | identifier and version | licence (read at the source) | what this project read, and when |
|---|---|---|---|---|
| `boas` | The Bitbrain Open Access Sleep (BOAS) dataset, the oximeter channels of the laboratory recording | OpenNeuro `ds005555`, snapshot 1.1.3 | CC0 1.0 | the snapshot's own `dataset_description.json`, 2026-11-24 |
| `isleeps` · `ucddb` · `capslpdb` | the three corpora the EEG section above names | as that section states | CC BY 4.0 · Open Data Commons Attribution License v1.0 | as that section states, 2026-11-24 |
| `covisleep` · `aauwss` | the two Zenodo records the ECG section above names | as that section states | CC BY 4.0 | as that section states, 2026-11-29 |

**No licence of the six corpora blocks a fitted model from entering a bundle.** No row is
non-commercial, no row is share-alike, and no row asks for a signed agreement. This file adds no
licence to the set the two sections above already list: CC0 1.0, CC BY 4.0 and the Open Data Commons
Attribution License v1.0, and the two that ask for a notice are the two the EEG and ECG pages already
give.

The network was fitted on the expert stage labels of these six names and no others. So the model
file is a derived work of this set alone, and the answer of `licensing/LICENSING-BRIEF.md` for the EEG
net covers it unchanged.

## The Klimbat stage network in OxyDex

`OxyDex.html` inlines `oxy-klimbat-feature-net-v0.4.0-f16.json`. The file is the oximeter feature
network of the Klimbat project, release `v0.4.0`: five fitted members, which the page averages. The
file holds fitted weights and no recording. The page has carried this network since 2026-12-05, then
from release `v0.1.0`. The manifest of release `v0.4.0` states the same SHA-256 for each of the five
weight files, so the weights did not change and the file names the newer release.

| artefact | source | identifier and version | licence | what this project did |
|---|---|---|---|---|
| `oxy-klimbat-feature-net-v0.4.0-f16.json` | Klimbat, the member `oximeter/feature-net`, five weight files | release `v0.4.0`; the file states the SHA-256 of each weight file, as the release manifest gives it | CC BY 4.0, © 2026 Michal Planicka | `tools/klimbat-seqnet-convert.mjs` checked each checksum, then stored each weight in half precision. Nothing was fitted again. |

**The paper.** Planicka M. (2026). *Klimbat Oximeter: sleep staging from a finger oximeter with models fitted
on openly licensed data only.* Klimbat release `v0.4.0`. Zenodo, preprint, version 5.
doi:10.5281/zenodo.25029917.

**The release.** Planicka M. (2026). *Klimbat: small sleep stagers from open data (code, formulas and network
weights)*, version 0.4.0. Zenodo, software. doi:10.5281/zenodo.25029926.

**The change is stated, as CC BY 4.0 §3(a)(1)(B) asks.** The release stores 32-bit weights. The page
stores each weight as the nearest half-precision number, which halves the file. The largest rounding
step is 4.9e-4 on one weight. `tests/oxydex-stager-tests.mjs` holds the rounded file against
posteriors of the unrounded weights: the mean posterior stays within 2e-4 and no epoch changes its
stage, on 680 epochs of four synthetic tables.

**The fit corpora are the six of the section above.** The file names them in `source.fit_corpora`,
and the group `OxyDex built-in stage network wiring` of `tests/dex-tests.js` maps each of the six to
its row. So the corpus notice of the page answers for this artefact, and this section adds no licence
to the set above.

**The notice travels with the bundle.** The footer of `OxyDex.html` names the network, the release,
the licence with its link, the paper and the change.

## The Klimbat stage network in ECGDex

`ECGDex.html` inlines `ecg-klimbat-feature-net-v0.4.0-f16.json`. The file is the strap feature
network of the Klimbat project, release `v0.4.0`: five fitted members, which the page averages. The
file holds fitted weights and no recording. The page has carried this network since 2026-12-05, then
from release `v0.1.0`. The manifest of release `v0.4.0` states the same SHA-256 for each of the five
weight files, so the weights did not change and the file names the newer release. Since 2026-12-10
the network is the one stage answer of the page: the rule stager left the engine on that day.

| artefact | source | identifier and version | licence | what this project did |
|---|---|---|---|---|
| `ecg-klimbat-feature-net-v0.4.0-f16.json` | Klimbat, the member `strap/feature-net`, five weight files | release `v0.4.0`; the file states the SHA-256 of each weight file, as the release manifest gives it | CC BY 4.0, © 2026 Michal Planicka | `tools/klimbat-seqnet-convert.mjs` checked each checksum, then stored each weight in half precision. Nothing was fitted again. |

**The paper.** Planicka M. (2026). *Klimbat Heart: sleep staging from one ECG lead, fitted on open data only:
a network, a chest-strap version and a closed-form stager.* Klimbat release `v0.4.0`. Zenodo, preprint,
version 5. doi:10.5281/zenodo.25029908.

**The release.** Planicka M. (2026). *Klimbat: small sleep stagers from open data (code, formulas and network
weights)*, version 0.4.0. Zenodo, software. doi:10.5281/zenodo.25029926.

**The change is stated, as CC BY 4.0 §3(a)(1)(B) asks.** The release stores 32-bit weights. The page
stores each weight as the nearest half-precision number, which halves the file. The largest rounding
step is 4.9e-4 on one weight. `tests/ecgdex-stager-tests.mjs` holds the rounded file against
posteriors of the unrounded weights: the mean posterior stays within 2e-4 and no epoch changes its
stage, on 680 epochs of four synthetic tables.

**The fit corpora are the twelve of the ECG section above.** The file names them in
`source.fit_corpora`, and the group `ECGDex built-in stage network wiring` of `tests/dex-tests.js`
maps each of the twelve to its row. So the corpus notice of the page answers for this artefact, and
this section adds no licence to the set above.

**The notice travels with the bundle.** The footer of `ECGDex.html` names the network, the release,
the licence with its link, the paper and the change.

## The Busit rule in ECGDex

`ecgdex-morph.js` holds the rule and the settings of Busit, for the screen for atrial fibrillation (AF)
of ECGDex. Busit is a separate project of the same author. It holds unchanged files of Tepna in its
folder `vendor/`, so each project names the other.

| artefact | source | identifier and version | licence | what this project did |
|---|---|---|---|---|
| `AF_RULE` and the window code in `ecgdex-morph.js` | Busit, the settings file `rule-2.json` and the formulas of `busit2.mjs` | Planicka 2026, release `v0.1.1`, DOI `10.5281/zenodo.25418382`; <https://github.com/Plantucha/busit> | Apache-2.0 in both, © 2026 Michal Planicka | It wrote the rule into the app, with the same settings. One difference: a record with no feature in any window reads `insufficient`, and the frozen tool reads `no-af` |

**The release.** Planicka M. (2026). *Busit: a screen for atrial fibrillation from the beat intervals of
one ECG lead*, version 0.1.1. Software. Zenodo.
<https://doi.org/10.5281/zenodo.25418382>. Its `ATTRIBUTION.md` names the ECG sets of the fit and of the
blind read, and the papers behind the method. This repository holds no signal of those sets.

**The false-alarm study.** `pre-statements/2026-12-19-busit-false-alarm-study.result.md` gives counts from
three open sets, and this repository holds no signal of them. ECGDex prints two results of the earlier rule,
6.07 % of 1,121 people and 32 of 560 people. Both come from the set
Autonomic Aging 1.0.0 (ODbL 1.0). Its paper: Schumann A, Bär KJ. (2022). *Autonomic aging – A dataset to
quantify changes of cardiovascular autonomic function during healthy aging.* Scientific Data 9:95.
doi:10.1038/s41597-022-01202-y. The plan of the study names the two other sets.

## Busit 0.3 and tenhz-af in ECGDex

`ecgdex-busit.js` is the AF screen of ECGDex. It holds the engine of Busit 0.3.0 with its settings. The
engine is a port of the program tenhz-af v2.2, and its numbers come from the model file of that program.

| artefact | source | identifier and version | licence | what this project did |
|---|---|---|---|---|
| `ecgdex-busit.js` | Busit, `engine3.mjs` and the answer rule of `screen.mjs` | Planicka 2026, release `v0.3.0`; the DOI of all versions is `10.5281/zenodo.25418381`; <https://github.com/Plantucha/busit> | Apache-2.0 in both, © 2026 Michal Planicka | It put the engine and its numbers in one file for the page. It splits the record at a dropout, and it counts the lost time as time with no window. The release counts the time with beats. ECGDex counts the time in windows of 64 beats, so it says "Insufficient" more often |
| the detector, the features and the model in that file | tenhz-af v2.2, Titus Jayarathna | the copy in `third-party/tenhz-af/` of Busit | MIT | Busit wrote the Python program again in JavaScript |

ECGDex states two results of Busit 0.3: 96.9 % over 42 patients, and 2 of 560 people. Both come from the
original Python program. The notice of
tenhz-af:

```
MIT License

Copyright (c) 2026 Titus Jayarathna

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## The Klopytat nets in ECGDex

`ecgdex-klopytat.js` and `ecg-klopytat-plan15-net.json` are a second caller of PVCs. Klopytat is a
separate project of the same author. The release is `v0.2.0`: <https://github.com/Plantucha/klopytat>.
Planicka 2026: the DOI of all versions is `10.5281/zenodo.25683939`.

- The code, `ecgdex-klopytat.js`, is Apache-2.0, © 2026 Michal Planicka.
- The numbers, `ecg-klopytat-plan15-net.json`, are CC BY 4.0
  (<https://creativecommons.org/licenses/by/4.0/>). Credit: "Klopytat v0.1.0, © 2026 Michal Planicka,
  CC BY 4.0". One change: each weight is rounded to one signed byte. The nets are the same in `v0.1.0` and `v0.2.0`.

The nets were fitted on the three sets below. This repository holds no recording of them.

| corpus | identifier and version | licence |
|---|---|---|
| MIT-BIH Arrhythmia Database | PhysioNet `mitdb` | Open Data Commons Attribution License v1.0 |
| MIT-BIH Normal Sinus Rhythm Database | PhysioNet `nsrdb` | Open Data Commons Attribution License v1.0 |
| MIT-BIH Noise Stress Test Database | PhysioNet `nstdb` | Open Data Commons Attribution License v1.0 |

The Klopytat project read the three licences on the project pages on 2026-12-20. A later form of the nets
used a set with a non-commercial licence. That form is not in this repository.

## LOINC codes in the FHIR export

`capture-host/night_fhir.py` writes four LOINC codes with their names: 2708-6, 59408-5, 8867-4 and 8637-1.

This material contains content from LOINC (<http://loinc.org>). LOINC is copyright © Regenstrief
Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee, and is
available at no cost under the license at <http://loinc.org/license>. LOINC® is a registered United
States trademark of Regenstrief Institute, Inc.

## Credit for an idea

Hatched bad-signal stretches in ECGDex. Idea: Rheinfranke, Vitalspur,
<https://github.com/Rheinfranke/vitalspur>. No code or data was used.
