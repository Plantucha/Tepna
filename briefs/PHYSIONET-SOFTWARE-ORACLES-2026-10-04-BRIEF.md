<!--
  PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS — 2026-12-22 (the packages stand in `THIRD-PARTY.md`, §3; sample entropy and fragmentation BUILT as one oracle, `tools/oracle-beat-statistics.mjs`, §4. The ECG model BUILT as an oracle, `tools/oracle-ecg-model.mjs`, §5. The other packages of §1 are not built. The comparison with the authors' own programs waits for the owner, because it needs a download) · **Created:** 2026-10-04 ·

# PhysioNet's software as ORACLES — seven packages, one rule, no new runtime dependency

**SIZED, NOT BUILT** (owner, 2026-10-04: "anything here can be used by Tepna?" → "write it up"). PhysioNet lists 56
software packages (https://physionet.org/about/software/). Seven are worth a unit each; the other forty-nine are MATLAB
toolboxes, clinical-text tools or simulators the suite has no lane for. One rule governs all seven, and it is the rule the
existing QRS differential already follows.

## 0 · The rule: reference material on the tools side, never a dependency in a bundle

`tools/ecg-physionet-differential.mjs` (`docs/ECG-PHYSIONET-DIFFERENTIAL-README.md`) scores ECGDex's Pan–Tompkins against
MIT-BIH expert annotations under the EC57 150 ms window with its **own** WFDB reader (formats 212 and 16, the `ecgcodes.h`
beat set, the `WFDB_INVALID_SAMPLE` sentinel) and **no PhysioNet code inside the repository**. That is the shape every
package below keeps:

- A package runs **off-tree** — a dev/analysis tool under `tools/` or a capture-host dev dependency that `check.sh` never
  imports at runtime — and the gate compares its output to ours. Nothing is inlined into a `Foo.html` (runtime SOUP stays
  empty by design, `docs/COMPLIANCE/`), nothing is added to `THIRD-PARTY.md` as a shipped component.
- **Licences bind the placement, not the use**: most PhysioNet packages are GPL-2.0/3.0 or BSD. A GPL tool invoked as a
  separate process to produce a reference number is an oracle; a GPL function copied into Apache-2.0 source is a licence
  violation. The literature policy's three hard lines apply (`LITERATURE-USE-POLICY-2026-07-11-BRIEF.md`): a reference
  value that reaches runtime is inlined as a cited constant, never fetched; attribution is author·year·DOI in the doc and
  a source comment in code.
- Every oracle emits ONE `tepna.verdict/1` with a **pre-stated** criterion, and its population is the set of public records
  it actually read (`VERDICT-CONTRACT-2026-09-21-BRIEF.md`).
- Public PhysioNet records are **open-access** for everything below. The **credentialing** the owner is completing (CITI
  training approved 2026-10-04 16:38; the credential application still owes a reference) is needed for the **deposit**
  path named in `CAPTURE-NIGHT-SEAL-2026-09-21-BRIEF.md` §(targets) and for protected sets such as MIMIC — not for any
  oracle here.

## 1 · The seven, by what each settles

| # | package (PhysioNet name) | licence (page of the package, read 2026-12-22) | what it settles for Tepna | placement | size |
|---|---|---|---|---|---|
| 1 | **ECG-Derived Respiration** | ODC-By 1.0 | the canonical EDR reference. ECGDex's EDR rate was lag-quantised at 4 Hz (unit in flight, Magpie) and the agreement panel compares two ESTIMATES; the CPAP `RespRate` is the measured reference where a CPAP night exists, and this package is the published algorithm to compare against where it does not. Oracle criterion pre-stated from the existing RRacc validation: MAE ≤ 1.1 brpm against the CPAP flow reference, with the reference's 0.74 brpm floor stated | `tools/oracle-edr-reference.mjs`, runs on MIT-BIH / Fantasia records with respiration channels | 1 unit |
| 2 | **ECGPUWAVE** + the WFDB detectors (`gqrs`, `sqrs`, `wqrs`) | ODC-By 1.0 (ECGPUWAVE; its text says GPL) · GPL-3.0 (WFDB) | more INDEPENDENT detectors for the QRS differential, so a Pan–Tompkins miss is attributed to the detector or to the record, not guessed. The differential already has the harness and the EC57 window; adding a detector is a column | extend `ecg-physionet-differential.mjs` to read a second annotation set | 1 unit |
| 3 | **Sample Entropy Estimation** (Costa / Goldberger `sampen`) | ODC-By 1.0 | the reference implementation of the statistic PulseDex computes with a 20 000-beat uniform decimation (`pulsedex-dsp.js sampEn`). A known-answer oracle on a public RR series answers the open question whether the decimated figure IS sample entropy; the row that follows decides window-vs-cap | **BUILT by definition** in `tools/oracle-beat-statistics.mjs` (§4) | ½ unit |
| 4 | **Software for computing Heart Rate Fragmentation** (Costa 2017) | GPL-3.0 | the published definition behind the suite's "fragmentation" vocabulary (PIP, IALS, PNNSS, PSS); a check that PulseDex/HRVDex figures match the paper's on a public record, with the citation the literature policy demands | **BUILT by definition** in the same tool (§4) | ½ unit |
| 5 | **ECGSYN** and **Model for Simulating ECG and PPG Signals with Arrhythmia** | GPL-3.0 (both) | SYNTHETIC records whose beat times and rhythms are known BY CONSTRUCTION — the fixture every plant this week wanted (rounding mutants survive on round numbers; a synthetic record with known 14.6 brpm respiration or a known RR series distinguishes them). The GENERATOR stays off-tree; its OUTPUT is committed as a fixture with the generator's parameters in the fixture's provenance record | **BUILT by definition** in `tools/oracle-ecg-model.mjs` (§5) | 1 unit |
| 6 | **edf-anonymize** | ODC-By 1.0 | required before any CPAP EDF leaves the box for a PhysioNet deposit (`CAPTURE-NIGHT-SEAL` §deposit); also the measured answer to "which EDF header fields carry identity" for the fixture-provenance census | capture-host deploy tooling, run on the rig, never on vigil | ½ unit, after the seal's phase B |
| 7 | **Apnea Detection from the ECG** (the 2000 Challenge entry) | ODC-By 1.0 | a published single-lead apnea detector to compare against the CPAP machine's own event log on nights where both exist — a second estimator for the CPAP-night validation, badged `emerging` | analysis tool, after 1 | 1 unit, later |

**Not taken, and why:** the MATLAB toolboxes (ECG-Kit, Cardiovascular Signal Toolbox, R-DECO, WFDB for MATLAB) — no Octave
lane and the project keeps one runtime; the cardiovascular simulators beyond #5; the de-identification and clinical-text
tools (no clinical text exists here); PhysioTag (an annotation platform, a service); `record`/`Digital Data Real-Time
Ingestion` (HP monitor capture — a different device class).

## 2 · Order

1. **#1 EDR reference**, because Magpie's EDR unit and the Integrator's CPAP comparator are being built now and need the
   published algorithm as their third leg. Lands as the oracle plus a `papers/` note of the number it produced.
2. **#5 synthetic fixtures**, because every drain this week paid for fixtures that could not distinguish a mutant.
   Done 2026-12-20 by definition (§5).
3. **#3 and #4** together, one PR: the two PulseDex/HRVDex reference checks. Done 2026-12-20 by definition (§4).
4. **#2** when the differential next moves.
5. **#6** with the night-seal's deposit phase; **#7** after a CPAP-night validation brief exists.

## 3 · Done when

- [ ] (rows 3, 4 and 5 done, §4 and §5) Each adopted oracle is a tool under `tools/` with a `TOOLS-INDEX` row, invoked as a separate process, emitting one
  `tepna.verdict/1` whose `evidence` names the public records read and whose `producedBy` names the package and version.
- [x] `THIRD-PARTY.md` lists each package under a "reference tools (not shipped)" heading with licence and URL; no bundle's
  `manifestHash` moves because of any of them (`computeHash` unchanged — quote it). Done 2026-12-22. The list is a page of
  text that no bundle inlines, so it moves no hash.
- [ ] (rows 3, 4 and 5 done: Richman 2000, Costa 2017 and McSharry 2003 are in the ledger and in the guides) The citation ledger carries each package's paper (author·year·journal·DOI) and the reader-facing docs cite it.
- [ ] (rows 3, 4 and 5 done, §4 and §5) One measured number per oracle written into the brief that owns the figure (EDR → the ECGDex reference; SampEn and
  fragmentation → the PulseDex reference; the differential → its README).

## 4 · Sample entropy and fragmentation: built by definition, 2026-12-20

`tools/oracle-beat-statistics.mjs` holds a second reading of the two papers, with no package. It compares PulseDex,
ECGDex and PpgDex with that reading over public beat annotations. The rule stood before the run: on every record, each
figure equals the reference to the last printed digit. The oracle is internal, because the same project wrote both
readings. A run of the authors' own programs needs a download, and that stays with the owner.

**The first run failed, and the code was wrong.** The population is the 18 records of nsrdb and the 40 records of mitdb
that have enough normal beats.

| figure | before | after |
|---|---|---|
| PIP, IALS, PSS of PulseDex and ECGDex | differ on 18 of 18 nsrdb records | equal on all |
| PIP, median difference on nsrdb | 13.4 points too low | 0 |
| PSS, median difference on nsrdb | 18.5 points too low | 0 |
| sample entropy of PulseDex and ECGDex | equal on all | equal on all |
| sample entropy of PpgDex on short mitdb stretches | differs on 6 of 28, by up to 0.06 | equal on all |

- **Level steps.** Costa, Davis & Goldberger 2017 count a change to zero or from zero as an inflection. Their segments
  hold only rises or only falls. The nodes gave a level step the sign of the step before it.
- **The sensor sets the size of the error.** nsrdb samples at 128 Hz, so 12 % of its steps are level. The strap gives
  1 ms intervals, and 1.5 % of its steps are level. Over 128 nights of the strap the PIP moved by 2.1 points (median).
- **The limits 55 % and 69 % are gone.** The paper gives no cut-off. 55.4 % is its median for healthy subjects over
  24 h. The limit of 69 % had no source in this repository.
- **PpgDex counted templates over two ranges.** Richman & Moorman 2000 take the first N−m templates for both lengths.
- **PAS is not judged.** The paper does not say if the interval that opens the next segment counts. The run prints both
  counts. On the nsrdb records with a low PIP the present count is nearer to the paper's healthy median.

**The 20 000-beat cap does not give sample entropy.** Ten nsrdb records hold a stretch above the cap. The thinned figure
minus the full figure has a median of 0.18 (−0.09 to 0.42). No caller in the suite reaches the cap today.

## 5 · The ECG model: built by definition, 2026-12-20

`tools/oracle-ecg-model.mjs` makes ECG records from the equations of McSharry 2003 (doi:10.1109/TBME.2003.808805). The
model sets each beat, the mean rate, the spread, the LF/HF ratio and the breathing frequency. ECGDex reads the trace and
PulseDex reads the intervals. The repository held the limits in a commit before the first run of the grid.

**PASS over 12 records of 100 min** (4 mean rates, 3 breathing frequencies, 4 ratios, 130 Hz):

| figure | ECGDex, worst record | PulseDex, worst record | limit |
|---|---|---|---|
| beats | 0 of 75,635 lost, 0 added | reads the intervals | 0 |
| SDNN | −1.38 % | −1.01 % | 2 % |
| RMSSD | −1.25 % | 1.09 % | 2 % |
| LF/HF, against the modelled beats | 2.67 % | 0.57 % | 5 % |
| LF/HF over the set ratio, median of the grid | 1.035 | 1.012 | 1 ± 0.1 |
| breathing rate | −0.2 breaths/min | not read | 1 breath/min |

**One 5-minute window does not give the LF/HF ratio.** The modelled rhythm never changes, and still 80 % of its 240
windows read 0.57 to 1.73 times the set ratio. ECGDex publishes the median over windows from 90 min of signal. Below that
it publishes one window, and it names that basis beside the figure. Both guides now state the spread.

- The modelled trace is clean. It holds no muscle noise, no lead-off and no ectopic beat, so a pass says nothing about a worn strap.
- The model is a second reading of the published equations. No run used the authors' program.
- A test that needs a trace with known beats can import `modelEcg` from the tool.
