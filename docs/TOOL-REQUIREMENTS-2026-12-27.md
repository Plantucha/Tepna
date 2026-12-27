<!-- SPDX-License-Identifier: Apache-2.0 -->
# Tool requirements: the state of each tool on 2026-12-27

**Status:** REFERENCE (a dated census, not a living page) — last-verified 2026-12-27

This page compares each tool in `tools/` and `capture-host/tools/` with three of the eight tool requirements. The tree is `origin/main` at `ed9d0f8d1b`.

## The eight requirements

1. The tool refuses an unknown flag and an absent argument before it reads or writes.
2. The tool has a self-test on made-up input. The self-test prints its count of legs, and it exits 1 on a failure.
3. Each rule of the tool has a leg that goes red on a planted fault.
4. The tool exits 0 for a pass, 1 for a failure and 2 when it could not look. An empty input is no pass.
5. The tool prints its input folder and the count of its inputs.
6. The tool writes only to the output that the caller names. It replaces no file without a flag for that.
7. An absent value is `null` with a reason, never a number.
8. A second reader reads the tool before its first run for a result.

A module that only other files load needs no self-test of its own. Its legs are in the test suite.

This page measures points 1, 2 and 4. It does not measure points 3, 5, 6, 7 and 8.

## How the census worked

- Each file ran two times in a sandbox: with no argument, and with the one flag `--no-such-flag-9f3`. The sandbox had no network, no corpus and a read-only tree. Each run had a limit of 25 seconds.
- `tools/argv-reads.mjs` read the source of each `.mjs` tool that reads arguments. The two methods agree on each tool that both of them decided. For `tools/queue-doctor.mjs` the author read the source, because the scan found no read.
- `tools/selftest-all.mjs` ran each `.mjs` self-test. The Python self-tests ran one at a time.

## Counts

The census read 496 files. 43 are silent modules, 16 are libraries and 4 are test files. The table has the other 433.

| point | result | tools |
|---|---|---|
| 1 | refuses the unknown flag | 204 |
| 1 | does not refuse it | 184 |
| 1 | open | 45 |
| 2 | self-test is green and prints a count | 294 |
| 2 | self-test is green, but no count was read | 51 |
| 2 | no self-test found | 83 |
| 2 | other (test file beside it, red, or open) | 5 |
| 4 | stops with exit 2 on a run with no argument | 246 |
| 4 | exits 1 where it could not look | 20 |
| 4 | exits 0 with nothing examined: a fault | 14 |
| 4 | exits 0 with nothing examined, or with a printed FAIL: on purpose | 22 |
| 4 | exits 0 on its default input | 81 |
| 4 | exits 1 with a finding of its own | 5 |
| 4 | a different exit code | 3 |
| 4 | open | 42 |

89 tools have the good result in all three columns: `yes`, a count, and `2`.

## How to read a cell

**Point 1, unknown flag**

- `yes`: the tool named the flag, or printed its usage, and stopped with an exit code other than 0.
- `NO`: the tool ran on and exited 0, or the source shows that no read can refuse the flag.
- `NO (data)`: the tool took the flag as a value, for example as a folder or a query.
- `open`: the tool stopped for a different reason, or the time ended. The source did not decide it.

**Point 2, self-test**

- A number is the count of legs that the self-test printed.
- `green, no count`: the self-test passed, but the census read no count of legs.
- `none`: no self-test was found. For a Python tool, its legs can be in `capture-host/tests/`.

**Point 4, exit code of a run with no argument**

- `2`: the tool stopped and said that it could not look.
- `1, FAULT`: the tool could not look, but its exit code says that it found a failure.
- `0, FAULT` and `0, on purpose`: the tool examined nothing, or printed a FAIL, and exited 0. The next section gives the reason for each.
- `0 (has a default input)`: the tool has a subject without an argument. This cell is not a fault.
- `open (sandbox)`: the read-only tree, the absent browser or an absent package stopped the tool. This cell is not a fault.

## The tools that exit 0 with nothing examined

The reading comes from the source of each tool. On purpose means that the header, a comment, a leg or a stricter flag of the tool states the exit code. Such a tool runs in a gate or a timer, or gives a report. Each other tool is a fault.

| tool | reading | reason |
|---|---|---|
| `tools/af-screen-rhythm-study.mjs` | fault | A study tool with no input prints `NOT RUN` and exits 0. A chain reads that as a pass. |
| `tools/ble-jitter-probe.py` | fault | It reads an empty input and exits 0. |
| `tools/breathing-rate-round2.mjs` | fault | A study tool with no input prints `NOT RUN` and exits 0. A chain reads that as a pass. |
| `tools/breathing-rate-study.mjs` | fault | A study tool with no input prints `NOT RUN` and exits 0. A chain reads that as a pass. |
| `tools/breathing-source-score.mjs` | fault | A study tool with no input prints `NOT RUN` and exits 0. A chain reads that as a pass. |
| `tools/combinator.mjs` | fault | A study tool with no input prints `NOT RUN` and exits 0. A chain reads that as a pass. |
| `tools/ecg-physionet-differential.mjs` | fault | It finds no record, prints `SKIP` and exits 0. |
| `tools/eeg-night-summary-study.mjs` | fault | A study tool with no input prints `NOT RUN` and exits 0. A chain reads that as a pass. |
| `tools/mask-foot-paired-bar.mjs` | fault | It walks zero paired nights, prints `NOT_RUN` and exits 0. |
| `tools/mask-h10-offset-bar.mjs` | fault | It walks zero paired nights, prints `NOT_RUN` and exits 0. |
| `tools/oxydex-event-study.mjs` | fault | A study tool with no input prints `NOT RUN` and exits 0. A chain reads that as a pass. |
| `tools/survivor-witness.mjs` | fault | The model call failed, no probe ran, and the exit code is 0. |
| `tools/trio-cache-audit.mjs` | fault | It finds no stamped night, prints `NOT_RUN` and exits 0. `npm run verify:trio-cache` calls it, and the source gives no reason for the 0. |
| `tools/usage-guard.mjs` | fault | It finds no session, prints `NOT_RUN` and exits 0. The source gives no reason for the 0. |
| `capture-host/tools/covscope.py` | on purpose | A report. With `--check` the same state exits 2. |
| `capture-host/tools/mutate_diff.py` | on purpose | No Python file changed, so the gate has no subject. The header says so. |
| `capture-host/tools/mutate_lines.py` | on purpose | No line changed. The tool is advisory, and it exits 2 when it could not look. |
| `tools/absence-regression.mjs` | on purpose | The commit range is empty. A range that git refused exits 2. Two legs hold this. |
| `tools/assertion-strength.mjs` | on purpose | It lists candidates, and the model step is off by default. A model call that failed exits 2. |
| `tools/board-corpus.mjs` | on purpose | For the primary machine only. The header gives exit 0 for a machine with no board. |
| `tools/board-nudge.sh` | on purpose | A timer script. A machine with no board has nothing to do. |
| `tools/ci-tree-reuse.mjs` | on purpose | When it cannot decide, the full workflow runs. The header says so. |
| `tools/live-surface-audit.mjs` | on purpose | It reads the live host only with `--fetch`. With that flag `NOT_RUN` exits 2. Two legs hold this. |
| `tools/mutation-equiv-source.mjs` | on purpose | The ledger has no open entry in scope. A reader that could not look exits 2. |
| `tools/mutation-excused-rate.mjs` | on purpose | A report. With `--strict` each result that is no pass exits 1. The header says so. |
| `tools/pr-compliance.mjs` | on purpose | The local form judges one check of ten and prints `UNDERPOWERED`. The header gives exit 0 for a run with no PR. |
| `tools/regen-eegdex-goldens.mjs` | on purpose | A regenerator in write mode. The source says that a worktree holds no corpus, and the summary names each absent input. |
| `tools/regen-glucodex-goldens.mjs` | on purpose | A regenerator in write mode. The source says that a worktree holds no corpus, and the summary names each absent input. |
| `tools/regen-hrvdex-goldens.mjs` | on purpose | A regenerator in write mode. The source says that a worktree holds no corpus, and the summary names each absent input. |
| `tools/regen-integrator-goldens.mjs` | on purpose | A regenerator in write mode. The source says that a worktree holds no corpus, and the summary names each absent input. |
| `tools/regen-motiondex-goldens.mjs` | on purpose | A regenerator in write mode. The source says that a worktree holds no corpus, and the summary names each absent input. |
| `tools/regen-oxydex-goldens.mjs` | on purpose | A regenerator in write mode. The source says that a worktree holds no corpus, and the summary names each absent input. |
| `tools/regen-ppgdex-goldens.mjs` | on purpose | A regenerator in write mode. The source says that a worktree holds no corpus, and the summary names each absent input. |
| `tools/regen-pulsedex-goldens.mjs` | on purpose | A regenerator in write mode. The source says that a worktree holds no corpus, and the summary names each absent input. |
| `tools/verify-draft-kills.mjs` | on purpose | A report. With `--strict` a run that decided nothing exits 2. |
| `tools/xss-sink-gate.mjs` | on purpose | The change adds no sink. A comment gives the reason. |

## Three guards that never refused

At `ed9d0f8d1b`, `tools/seam-sidecar-yield.mjs`, `tools/tch-four-corner-census.mjs` and `tools/wild-anchor-census.mjs` called the guard, but left out `argv`. So the guard accepted each command line. A text search for the guard counted these three as good.

The change that adds this page repairs the three calls. Each of the three has a new leg that starts the tool with an unknown flag. The guard now also refuses a call that gives no list of arguments. The table shows these three after the repair, and each other tool at `ed9d0f8d1b`.

## Repairs after the census

The table above keeps the state at the census. A later change repaired eight of the 14 faults. Each of these tools now exits 2 and says "could not look", and each has a leg for that:

- `tools/ble-jitter-probe.py`
- `tools/breathing-source-score.mjs`
- `tools/combinator.mjs`
- `tools/mask-foot-paired-bar.mjs`
- `tools/mask-h10-offset-bar.mjs`
- `tools/survivor-witness.mjs`
- `tools/trio-cache-audit.mjs`
- `tools/usage-guard.mjs`

The other six still exit 0 with nothing examined. A stamped plan or its result names the hash of each one, so an edit breaks that record:

- `tools/af-screen-rhythm-study.mjs`
- `tools/breathing-rate-round2.mjs`
- `tools/breathing-rate-study.mjs`
- `tools/ecg-physionet-differential.mjs`
- `tools/eeg-night-summary-study.mjs`
- `tools/oxydex-event-study.mjs`

Do not read exit code 0 of these six as a pass. Read the status that the tool prints.

## Limits

- A `2` shows the exit code for an absent argument only. It does not show the exit code for an empty folder.
- No self-test got a planted fault. Thus the page does not show that a self-test exits 1 on a failure.
- Scripts in private folders and scripts that are only on the capture box have no row.
- `capture-host/tools/probe_firstrow_equivalence.py` fails because its line range in `writers.py` is out of date.
- `capture-host/tools/seal_vectors.py` starts to write into `capture-host/tests/vectors/` on a run with no argument. The census saw this by chance and did not search for more such tools.

## The table

| tool | 1: refuses an unknown flag | 2: self-test | 4: exit code with no argument |
|---|---|---|---|
| `capture-host/tools/backfill_arrival.py` | open | none | 2 |
| `capture-host/tools/covscope.py` | yes | none | 0, on purpose |
| `capture-host/tools/derive_edf_dict.py` | open | none | 2 |
| `capture-host/tools/find_blindspots.py` | yes | none | 0 (has a default input) |
| `capture-host/tools/find_unwired.py` | NO | none | 0 (has a default input) |
| `capture-host/tools/mutate.py` | yes | none | 1, FAULT (could not look) |
| `capture-host/tools/mutate_diff.py` | yes | green, no count | 0, on purpose |
| `capture-host/tools/mutate_lines.py` | yes | none | 0, on purpose |
| `capture-host/tools/mutate_pure.py` | open | none | 2 |
| `capture-host/tools/mutate_set.py` | yes | 9 | 2 |
| `capture-host/tools/mutate_swallow.py` | yes | 22 | 2 |
| `capture-host/tools/mutate_triage.py` | yes | none | 2 |
| `capture-host/tools/mutmut_scoped.py` | open | none | 2 |
| `capture-host/tools/probe_equivalence.py` | yes | open (needs to write) | open (sandbox) |
| `capture-host/tools/probe_firstrow_equivalence.py` | yes | RED on main | 1 (its own finding) |
| `capture-host/tools/probe_radioclock_equiv.py` | NO | 8 | 0 (has a default input) |
| `capture-host/tools/probe_verity_equivalence.py` | open | none | 1, FAULT (crash) |
| `capture-host/tools/relevance.sh` | yes | none | 0 (has a default input) |
| `capture-host/tools/root_reads.py` | open | none | 2 |
| `capture-host/tools/scan_coexistence.py` | open | none | 2 |
| `capture-host/tools/scan_signature_only_defaults.py` | yes | none | 0 (has a default input) |
| `capture-host/tools/seal_vectors.py` | open | none | open (sandbox) |
| `capture-host/tools/seq_suite.py` | yes | none | open (no end in 25 s) |
| `capture-host/tools/verity_sdk_trial.py` | yes | none | 1, FAULT (could not look) |
| `tools/absence-ledger.mjs` | yes | 71 | 0 (has a default input) |
| `tools/absence-regression.mjs` | NO | 106 | 0, on purpose |
| `tools/acc-acc-control.mjs` | yes | 22 | 2 |
| `tools/acc-select-compare.mjs` | NO | green, no count | 2 |
| `tools/acc-shared-movement.mjs` | yes | green, no count | 2 |
| `tools/adev-curve.mjs` | yes | 29 | 2 |
| `tools/af-screen-rhythm-study.mjs` | yes | 49 | 0, FAULT |
| `tools/ai-probe-overnight.sh` | open | none | 2 |
| `tools/analysis-rerun.mjs` | yes | 100 | open (sandbox) |
| `tools/aperiodic-method-compare.mjs` | NO | green, no count | 2 |
| `tools/aperiodic-offset.mjs` | NO | green, no count | 2 |
| `tools/archive-manifest.mjs` | yes | 79 | 2 |
| `tools/argv-probe-reach.mjs` | yes | 19 | 0 (has a default input) |
| `tools/argv-reads.mjs` | yes | 81 | 0 (has a default input) |
| `tools/argv-survey.mjs` | yes | 23 | 0 (has a default input) |
| `tools/assertion-strength.mjs` | NO | 29 | 0, on purpose |
| `tools/astgrep-gate.mjs` | NO | 13 | 0 (has a default input) |
| `tools/auto-rescue.sh` | NO (data) | test file beside it | 2 |
| `tools/battery-quality-study.mjs` | yes | 43 | 2 |
| `tools/beat-capture-recapture.mjs` | NO | green, no count | 2 |
| `tools/beat-comb-analysis.mjs` | yes | 37 | 2 |
| `tools/beat-correspondence.mjs` | yes | 52 | 2 |
| `tools/beat-error-recovery.mjs` | NO | green, no count | 2 |
| `tools/beat-injection-recovery.mjs` | NO | green, no count | 2 |
| `tools/beat-leg-closure.mjs` | NO | 39 | 2 |
| `tools/ble-jitter-probe.py` | NO | green, no count | 0, FAULT |
| `tools/board-corpus.mjs` | NO | 27 | 0, on purpose |
| `tools/board-note.mjs` | yes | 14 | 2 |
| `tools/board-nudge.sh` | NO | none | 0, on purpose |
| `tools/board-share.mjs` | yes | 51 | 0 (has a default input) |
| `tools/board.mjs` | NO | 169 | 0 (has a default input) |
| `tools/box-sample.mjs` | NO | 62 | open (sandbox) |
| `tools/breathing-rate-round2.mjs` | yes | 45 | 0, FAULT |
| `tools/breathing-rate-study.mjs` | yes | 47 | 0, FAULT |
| `tools/breathing-source-score.mjs` | yes | 51 | 0, FAULT |
| `tools/brief-gaps.mjs` | NO | 30 | open (no end in 25 s) |
| `tools/brief-header-claims.mjs` | NO | 46 | 0 (has a default input) |
| `tools/brief-verified-by.mjs` | NO | 18 | 0 (has a default input) |
| `tools/brief-verified-index.mjs` | NO | none | 0 (has a default input) |
| `tools/browser-lane.mjs` | open | 16 | open (sandbox) |
| `tools/build-analysis.mjs` | yes | 61 | open (sandbox) |
| `tools/build-docs.mjs` | NO | none | open (sandbox) |
| `tools/build.mjs` | open | none | 2 |
| `tools/bus-conf-provenance.mjs` | yes | 81 | 0 (has a default input) |
| `tools/buzz-fiducial-correlate.mjs` | open | green, no count | 2 |
| `tools/buzz-onset-extract.mjs` | open | green, no count | 2 |
| `tools/cgm-variability-check.mjs` | NO | 21 | 2 |
| `tools/check-stranded.mjs` | NO | 48 | 2 |
| `tools/checkout-advance.mjs` | yes | 40 | 0 (has a default input) |
| `tools/ci-flake-census.mjs` | yes | 38 | 2 |
| `tools/ci-step-parity.mjs` | NO | 46 | 0 (has a default input) |
| `tools/ci-timing.mjs` | NO | 54 | 2 |
| `tools/ci-tree-reuse.mjs` | NO | 45 | 0, on purpose |
| `tools/closure-tol-hac.mjs` | NO | none | 2 |
| `tools/codex-export.mjs` | yes | 22 | 0 (has a default input) |
| `tools/cohort-fit.mjs` | NO | 50 | 2 |
| `tools/cohort-runner-headless.mjs` | NO | none | 2 |
| `tools/combinator.mjs` | yes | 82 | 0, FAULT |
| `tools/commit-shape.mjs` | NO | 39 | open (no end in 25 s) |
| `tools/common-mode-blind-trial.mjs` | NO | 39 | 2 |
| `tools/compute-feeder.mjs` | yes | 33 | 2 |
| `tools/consensus-polarity-wiring.mjs` | yes | 36 | 0 (has a default input) |
| `tools/consensus-refpick-dissent.mjs` | yes | 119 | 0 (has a default input) |
| `tools/corpus-archive-parity.mjs` | yes | 15 | 2 |
| `tools/corpus-census.mjs` | NO | 61 | 2 |
| `tools/corpus-reads.mjs` | yes | 58 | 0 (has a default input) |
| `tools/corpus-scope.mjs` | yes | 172 | 2 |
| `tools/corpus-tier.mjs` | NO | 35 | 2 |
| `tools/cpap-corpus.mjs` | open | none | 2 |
| `tools/cpap-oxy-couple.mjs` | open | 15 | 2 |
| `tools/cpap-sa2-agreement.mjs` | yes | 56 | 2 |
| `tools/cvhr-edge-widen.mjs` | yes | 51 | 2 |
| `tools/cvhr-fold-rescore.mjs` | yes | 50 | 2 |
| `tools/cvhr-gap-edge.mjs` | yes | green, no count | 0 (has a default input) |
| `tools/deep-desat-falsifier.mjs` | NO | 23 | 2 |
| `tools/deep-flow-join.mjs` | yes | none | 2 |
| `tools/deep-vlf-probe.mjs` | NO | green, no count | 2 |
| `tools/defect-bench-pyspan.py` | open | none | 1, FAULT (crash) |
| `tools/defect-bench-solve.mjs` | open | 33 | open (no end in 25 s) |
| `tools/defect-bench.mjs` | NO | 73 | open (no end in 25 s) |
| `tools/defect-pin-census.mjs` | NO | 13 | 0 (has a default input) |
| `tools/derive-open-ahi.mjs` | yes | 222 | 2 |
| `tools/derive-sigma-window.mjs` | yes | none | 1, FAULT (could not look) |
| `tools/detector-change-advisory.mjs` | NO | 28 | 0 (has a default input) |
| `tools/device-stability.mjs` | yes | 48 | 2 |
| `tools/differentiator.mjs` | yes | 25 | 2 |
| `tools/display-census.mjs` | yes | 52 | open (no end in 25 s) |
| `tools/doc-search-audit.mjs` | NO | none | 0 (has a default input) |
| `tools/doc-search.mjs` | NO (data) | 200 | 2 |
| `tools/docs-constants.mjs` | NO | 28 | 0 (has a default input) |
| `tools/dsp-review-qwen.mjs` | open | 42 | open (sandbox) |
| `tools/dual-clock-rate.mjs` | yes | none | 2 |
| `tools/ecg-apnea-correlate.mjs` | NO | 38 | 2 |
| `tools/ecg-physionet-differential.mjs` | NO | 43 | 0, FAULT |
| `tools/ecg-rate-transfer.mjs` | NO | 24 | 2 |
| `tools/ecg-template-xcorr-residual.mjs` | NO | 70 | 2 |
| `tools/edge-settle.mjs` | NO | 37 | 2 |
| `tools/eeg-night-summary-study.mjs` | yes | 43 | 0, FAULT |
| `tools/eegdex-selftest.mjs` | open | none | open (no end in 25 s) |
| `tools/effort-event-window.mjs` | yes | 64 | 2 |
| `tools/effort-typing-census.mjs` | yes | 36 | 2 |
| `tools/eqc-power.mjs` | NO | none | 0 (has a default input) |
| `tools/eqc-run.mjs` | NO | 18 | 2 |
| `tools/estate-drift.mjs` | yes | 53 | 2 |
| `tools/event-stamp-side.mjs` | yes | 20 | 2 |
| `tools/extreme-mutate.mjs` | NO | 77 | 2 |
| `tools/find-copied-bodies.mjs` | NO | green, no count | 0 (has a default input) |
| `tools/find-unwired-js.mjs` | NO | green, no count | open (no end in 25 s) |
| `tools/findings-ledger.mjs` | NO | 22 | 2 |
| `tools/flag-exit-drive.mjs` | yes | 44 | 1 (its own finding) |
| `tools/flag-exit-scan.mjs` | NO | 37 | 0 (has a default input) |
| `tools/fleet-names.mjs` | NO | 20 | 0 (has a default input) |
| `tools/fleet-turns.mjs` | NO | 13 | 2 |
| `tools/fold-generation.mjs` | yes | 158 | 1, FAULT (crash) |
| `tools/formula-constant-audit.mjs` | NO | 63 | 0 (has a default input) |
| `tools/frozen-timeline-check.mjs` | NO | none | open (sandbox) |
| `tools/gap-s-sweep.mjs` | NO | 24 | 2 |
| `tools/gate-subject.mjs` | NO | green, no count | 0 (has a default input) |
| `tools/gate-tightness.mjs` | NO | 28 | open (no end in 25 s) |
| `tools/gemini-review.mjs` | NO | 93 | 1, FAULT (could not look) |
| `tools/gen-comparator-twin.mjs` | NO | none | 0 (has a default input) |
| `tools/gen-ecg-night-pair.mjs` | NO | none | 1, FAULT (could not look) |
| `tools/gen-maskoff-twin.mjs` | NO | none | 0 (has a default input) |
| `tools/geometry-passthrough.mjs` | yes | none | 0 (has a default input) |
| `tools/geometry-probe.mjs` | yes | none | 0 (has a default input) |
| `tools/geometry-scan.mjs` | yes | 21 | 2 |
| `tools/git-env-selftests.mjs` | yes | 36 | 0 (has a default input) |
| `tools/gpu-gate.mjs` | yes | 29 | 2 |
| `tools/guarantees.mjs` | yes | 12 | 2 |
| `tools/guide-anchor-audit.mjs` | NO | 29 | 1 (its own finding) |
| `tools/guide-directive-audit.mjs` | NO | 12 | 0 (has a default input) |
| `tools/gyro-scale-oracle.mjs` | NO | 66 | 2 |
| `tools/h10-confidence-join-census.mjs` | NO | 24 | 2 |
| `tools/h10-session-rate.mjs` | NO | 50 | 2 |
| `tools/handoff-lint.mjs` | yes | 40 | 2 |
| `tools/hook-contract.mjs` | NO | 55 | open (no end in 25 s) |
| `tools/hook-liveness.mjs` | yes | 59 | 2 |
| `tools/hostaxis-estimator-bakeoff.mjs` | NO | none | 2 |
| `tools/importer-flag-probe.mjs` | yes | 39 | 0 (has a default input) |
| `tools/integrator-block-precision.mjs` | yes | green, no count | 2 |
| `tools/integrator-contributions.mjs` | yes | 7 | 0 (has a default input) |
| `tools/integrator-surface-gate.mjs` | yes | 542 | 0 (has a default input) |
| `tools/judge-targets.mjs` | yes | 91 | 0 (has a default input) |
| `tools/killcheck.mjs` | NO | 50 | 2 |
| `tools/klimbat-seqnet-convert.mjs` | yes | none | 1, FAULT (could not look) |
| `tools/known-clock-recovery.mjs` | yes | green, no count | 2 |
| `tools/known-clock-substrate.mjs` | yes | 9 | 2 |
| `tools/land-pr.mjs` | yes | 44 | 2 |
| `tools/live-surface-audit.mjs` | yes | 30 | 0, on purpose |
| `tools/lomb-share-profile.mjs` | yes | 60 | 1, FAULT (could not look) |
| `tools/make-eeg-stage-net.mjs` | yes | none | 2 |
| `tools/make-synthetic-edf.mjs` | yes | none | 0 (has a default input) |
| `tools/make-synthetic-eeg-edf.mjs` | yes | none | 0 (has a default input) |
| `tools/make-synthetic-inputs.mjs` | yes | none | 0 (has a default input) |
| `tools/make-synthetic-raw-frames.mjs` | yes | none | 0 (has a default input) |
| `tools/mask-foot-paired-bar.mjs` | yes | 39 | 0, FAULT |
| `tools/mask-h10-offset-bar.mjs` | NO | 99 | 0, FAULT |
| `tools/measurement-emitter-perf-oxydex.mjs` | NO | 29 | 2 |
| `tools/measurement-walk.mjs` | open | 58 | 2 |
| `tools/memory-program.mjs` | yes | none | 2 |
| `tools/memory-supersession.mjs` | yes | 24 | 2 |
| `tools/module-carriers.mjs` | NO | 26 | 0 (has a default input) |
| `tools/motion-rho-vs-minrho.mjs` | NO | none | 2 |
| `tools/mutate-ledger-merge.mjs` | yes | green, no count | 2 |
| `tools/mutate-triage.mjs` | open | 35 | 2 |
| `tools/mutate.mjs` | open | 412 | 2 |
| `tools/mutation-adoption-delta.mjs` | yes | 48 | 2 |
| `tools/mutation-ai-probe.mjs` | NO | 170 | 64, CHECK |
| `tools/mutation-crawl.mjs` | open | green, no count | open (sandbox) |
| `tools/mutation-draft-py.mjs` | yes | 115 | 2 |
| `tools/mutation-equiv-source.mjs` | yes | 128 | 0, on purpose |
| `tools/mutation-excused-rate.mjs` | yes | 40 | 0, on purpose |
| `tools/mutation-reach.mjs` | yes | 19 | 2 |
| `tools/mutation-suite.mjs` | yes | 219 | 1 (its own finding) |
| `tools/mutation-summary.mjs` | yes | 30 | 2 |
| `tools/mutation-survivors.mjs` | yes | 145 | 2 |
| `tools/mutation-worklist.mjs` | yes | 44 | 0 (has a default input) |
| `tools/name-lease.mjs` | yes | 19 | 2 |
| `tools/nearest-advocate.mjs` | NO | green, no count | 2 |
| `tools/new-changeset.mjs` | open | 13 | 2 |
| `tools/night-rule-horizon.mjs` | yes | 51 | 2 |
| `tools/night-trends.mjs` | yes | 28 | 2 |
| `tools/no-network-surface-parity.mjs` | NO | 20 | 0 (has a default input) |
| `tools/no-third-party-names.mjs` | NO | 18 | 0 (has a default input) |
| `tools/nsrr-ahi-refit.mjs` | open | 70 | 2 |
| `tools/nsrr-ahiest-validate.mjs` | yes | 24 | 0 (has a default input) |
| `tools/nsrr-coupling-bout-fpr.mjs` | NO | 26 | 2 |
| `tools/nsrr-criterion-sweep.mjs` | NO | 103 | 2 |
| `tools/nsrr-eeg-ingest.mjs` | yes | 48 | 0 (has a default input) |
| `tools/nsrr-effort-typing.mjs` | NO | 44 | 2 |
| `tools/nsrr-fetch.sh` | open | none | 2 |
| `tools/nsrr-oxstat-validate.mjs` | yes | 25 | 0 (has a default input) |
| `tools/nsrr-oxydex-odi.mjs` | NO | 48 | 2 |
| `tools/nsrr-resprate-validate.mjs` | yes | 39 | 0 (has a default input) |
| `tools/nsrr-score-pool.mjs` | open | 97 | 2 |
| `tools/nsrr-stage-validate.mjs` | NO | green, no count | 2 |
| `tools/ntfy-board-bridge.mjs` | NO | 83 | 1, FAULT (crash) |
| `tools/null-fuzz.mjs` | open | 39 | open (no end in 25 s) |
| `tools/o2ring-dat-timefit.mjs` | yes | green, no count | 2 |
| `tools/o2ring-finger-roundtrip.mjs` | yes | 15 | 2 |
| `tools/o2ring-finger-validate-batch.mjs` | yes | 15 | 2 |
| `tools/o2ring-frame-cadence.mjs` | yes | green, no count | 2 |
| `tools/o2ring-step-imbalance.mjs` | yes | 11 | 2 |
| `tools/odi4-shhs-recut.mjs` | NO | 22 | 2 |
| `tools/ollama-router-check.mjs` | yes | 5 | 2 |
| `tools/ollama-router.py` | open | green, no count | open (no end in 25 s) |
| `tools/oracle-beat-statistics.mjs` | yes | 24 | 2 |
| `tools/oracle-ecg-firmware-rr.mjs` | NO | 63 | 2 |
| `tools/oracle-ecg-model.mjs` | yes | 32 | open (no end in 25 s) |
| `tools/oracle-ppg-device-beats.mjs` | NO | 57 | 2 |
| `tools/oxy-hr-bias.mjs` | NO | 31 | 2 |
| `tools/oxydex-event-study.mjs` | yes | 139 | 0, FAULT |
| `tools/oxydex-export-staleness.mjs` | yes | green, no count | 2 |
| `tools/paper-claim-markers.mjs` | NO | 120 | 0 (has a default input) |
| `tools/paper-reference-use.mjs` | NO | 34 | 0 (has a default input) |
| `tools/papers-audit.mjs` | yes | 14 | 0 (has a default input) |
| `tools/pat-axis-leg-audit.mjs` | yes | 23 | 2 |
| `tools/pat-buzz-stability.mjs` | open | green, no count | 2 |
| `tools/pat-connection-stability.mjs` | yes | none | 2 |
| `tools/pat-dip-index.mjs` | yes | none | 2 |
| `tools/pat-dip-validate.mjs` | yes | none | 2 |
| `tools/pat-drift-attribution.mjs` | NO | 27 | 2 |
| `tools/pat-ecg-axis-residual.mjs` | open | green, no count | 2 |
| `tools/pat-fiducial-compare.mjs` | NO | green, no count | 2 |
| `tools/pat-fiducial-jitter.mjs` | yes | 21 | 2 |
| `tools/pat-fiducial.mjs` | NO | green, no count | 2 |
| `tools/pat-finger-coupler.mjs` | NO | none | 2 |
| `tools/pat-floor-delay.mjs` | yes | 41 | 2 |
| `tools/pat-floor-offset.mjs` | open | 81 | 2 |
| `tools/pat-host-offset.mjs` | NO | none | 2 |
| `tools/pat-hrv-windows.mjs` | NO | none | 1, FAULT (could not look) |
| `tools/pat-literature-spec.mjs` | NO | 21 | 1, FAULT (could not look) |
| `tools/pat-mask-census.mjs` | yes | 69 | 2 |
| `tools/pat-matchrate-strict.mjs` | NO | none | 2 |
| `tools/pat-mode-posture.mjs` | yes | 28 | 2 |
| `tools/pat-movement-level.mjs` | yes | 21 | 2 |
| `tools/pat-per-led.mjs` | NO | 5 | 1, FAULT (could not look) |
| `tools/pat-pinned-move.mjs` | yes | 45 | 2 |
| `tools/pat-ppg-ppg-control.mjs` | NO | none | 2 |
| `tools/pat-residual-structure.mjs` | NO | 33 | 2 |
| `tools/pat-seams.mjs` | yes | 39 | 2 |
| `tools/pat-three-corner.mjs` | NO | 24 | 1, FAULT (could not look) |
| `tools/pat-window-gates.mjs` | NO | 16 | 2 |
| `tools/pat-window-oracle.mjs` | NO | 218 | 2 |
| `tools/pat-window-scaling.mjs` | NO | none | 1, FAULT (could not look) |
| `tools/pb-agreement.mjs` | NO | green, no count | 2 |
| `tools/pb-fusion-blast.mjs` | NO | green, no count | 2 |
| `tools/pb-operating-point.mjs` | yes | green, no count | 2 |
| `tools/per-group-coverage.mjs` | NO | 28 | open (sandbox) |
| `tools/pin-coverage.mjs` | yes | 25 | 4, CHECK |
| `tools/plan-slim.mjs` | NO | 6 | 2 |
| `tools/pletha-marker-oracle.mjs` | yes | 19 | 2 |
| `tools/port-parity.mjs` | yes | 24 | 0 (has a default input) |
| `tools/ppg-autogain-e2.mjs` | NO | green, no count | 1, FAULT (could not look) |
| `tools/ppg-bridge-hrv-validate.mjs` | NO | green, no count | 2 |
| `tools/ppg-channel-combination.mjs` | NO | 36 | 2 |
| `tools/ppg-foot-consensus-e1.mjs` | NO | green, no count | 2 |
| `tools/ppg-foot-residual-sweep.mjs` | NO | green, no count | 2 |
| `tools/ppg-fusion-e3.mjs` | NO | green, no count | 2 |
| `tools/ppg-gap-bridge-scan.mjs` | yes | green, no count | 2 |
| `tools/ppg2w-rate.mjs` | yes | green, no count | 2 |
| `tools/ppg2w-spo2-fit.mjs` | yes | green, no count | 2 |
| `tools/ppgv-checks.mjs` | yes | 21 | 2 |
| `tools/ppi-jitter-vs-ecg.mjs` | NO | 203 | 2 |
| `tools/pr-caps.mjs` | NO | 10 | 0 (has a default input) |
| `tools/pr-compliance.mjs` | NO | 183 | 0, on purpose |
| `tools/pr-open.mjs` | yes | 59 | 2 |
| `tools/pr-preflight.mjs` | yes | 36 | 2 |
| `tools/pr-walker.mjs` | yes | 451 | open (sandbox) |
| `tools/pre-statement-stamp.mjs` | open | 67 | 2 |
| `tools/prist-score.mjs` | yes | 65 | 2 |
| `tools/probe-child-death-codes.mjs` | yes | 28 | 0 (has a default input) |
| `tools/probe-clock-equivalence.mjs` | NO | 12 | 2 |
| `tools/probe-coverage.mjs` | yes | 43 | 2 |
| `tools/probe-equivalence.mjs` | NO | 81 | 2 |
| `tools/probe-reach.mjs` | yes | 27 | 2 |
| `tools/probe-realm.mjs` | yes | 62 | 2 |
| `tools/pulse-agreement.mjs` | NO | 15 | 2 |
| `tools/pulse-template-toa.mjs` | NO | 8 | 2 |
| `tools/queue-doctor.mjs` | NO | none | 2 |
| `tools/qwen-agent.mjs` | yes | green, no count | 2 |
| `tools/qwen-idle-driver.sh` | NO | none | 0 (has a default input) |
| `tools/qwen-lead-check.mjs` | yes | 44 | 2 |
| `tools/qwen-lead-triage.mjs` | yes | 33 | 2 |
| `tools/qwen-mypy-fix.mjs` | NO | 50 | 2 |
| `tools/r5-hr-reference.mjs` | yes | 21 | 2 |
| `tools/read-ref-drift.mjs` | yes | 43 | 2 |
| `tools/reanchor-equivalence.mjs` | NO | 144 | 0 (has a default input) |
| `tools/rebase-safe.mjs` | yes | none | 2 |
| `tools/record-privacy.mjs` | yes | 18 | 0 (has a default input) |
| `tools/record-rerun-compare.mjs` | yes | 17 | 2 |
| `tools/refpick-figure-census.mjs` | yes | 23 | 0 (has a default input) |
| `tools/regen-cpap-goldens.mjs` | NO | none | open (sandbox) |
| `tools/regen-ecgdex-goldens.mjs` | NO | none | 0 (has a default input) |
| `tools/regen-eegdex-goldens.mjs` | NO | none | 0, on purpose |
| `tools/regen-glucodex-goldens.mjs` | NO | none | 0, on purpose |
| `tools/regen-goldens.mjs` | open | 66 | 2 |
| `tools/regen-hrvdex-goldens.mjs` | NO | none | 0, on purpose |
| `tools/regen-integrator-goldens.mjs` | NO | none | 0, on purpose |
| `tools/regen-motiondex-goldens.mjs` | NO | none | 0, on purpose |
| `tools/regen-oxydex-goldens.mjs` | NO | none | 0, on purpose |
| `tools/regen-ppgdex-goldens.mjs` | NO | none | 0, on purpose |
| `tools/regen-pulsedex-goldens.mjs` | NO | none | 0, on purpose |
| `tools/release-due.mjs` | NO | 45 | 2 |
| `tools/release-land.mjs` | yes | green, no count | open (sandbox) |
| `tools/release.mjs` | yes | none | open (no end in 25 s) |
| `tools/remote-gate.sh` | open | none | 2 |
| `tools/repack-daily.sh` | open | none | 9, CHECK |
| `tools/repo-map.mjs` | yes | 58 | 0 (has a default input) |
| `tools/required-contexts.mjs` | NO | 25 | 0 (has a default input) |
| `tools/residue-citations.mjs` | NO | 86 | 0 (has a default input) |
| `tools/residue-cite-drift.mjs` | open | 117 | open (no end in 25 s) |
| `tools/residue-ids.mjs` | NO | 263 | 0 (has a default input) |
| `tools/residue-merge.mjs` | yes | green, no count | 2 |
| `tools/residue-path-leads.mjs` | NO | 28 | 0 (has a default input) |
| `tools/residue-promises.mjs` | NO | 51 | 2 |
| `tools/resp-acc-headless.mjs` | yes | 35 | 2 |
| `tools/resp-cardiac-suppression-e8.mjs` | NO | green, no count | 2 |
| `tools/respcv-lomb-share.mjs` | yes | 60 | 1, FAULT (could not look) |
| `tools/rho-overlap-power.mjs` | open | 7 | 2 |
| `tools/ring-flat-optics.mjs` | yes | 28 | 2 |
| `tools/ring-offset-census.mjs` | yes | 35 | 2 |
| `tools/ring-rate-cause.mjs` | yes | 68 | 2 |
| `tools/ring-stall-census.mjs` | yes | 19 | 2 |
| `tools/robustness-rerun-ab.mjs` | yes | 40 | 2 |
| `tools/run-check.mjs` | yes | 119 | open (no end in 25 s) |
| `tools/run-step.mjs` | yes | 31 | 2 |
| `tools/run-tests-verdict.mjs` | NO | 57 | 2 |
| `tools/screen-draft-inputs.mjs` | yes | 19 | 2 |
| `tools/seam-sidecar-yield.mjs` | yes | 102 | 2 |
| `tools/secret-scan.mjs` | yes | 79 | 2 |
| `tools/selftest-all.mjs` | NO | 84 | open (no end in 25 s) |
| `tools/seqnet-eval.mjs` | open | 21 | 2 |
| `tools/seqnet-export.py` | open | none | open (sandbox) |
| `tools/seqnet-predict-bs1.py` | open | none | open (sandbox) |
| `tools/served-link-check.mjs` | yes | 12 | 0 (has a default input) |
| `tools/severity-ladder-audit.mjs` | NO | none | 0 (has a default input) |
| `tools/shellcheck-gate.mjs` | NO | 25 | 2 |
| `tools/sidecar-census.mjs` | yes | 33 | 0 (has a default input) |
| `tools/sigma-corpus-headless.mjs` | yes | none | 2 |
| `tools/sigma-night-bootstrap.mjs` | NO | 15 | 2 |
| `tools/sladit-agreement.mjs` | yes | 119 | 2 |
| `tools/spindle-round2-score.mjs` | yes | 48 | 2 |
| `tools/stage-lab.mjs` | yes | 57 | 2 |
| `tools/stamp-consumer-census.mjs` | yes | 110 | 0 (has a default input) |
| `tools/ste-lint.mjs` | yes | 96 | 2 |
| `tools/stitch-31d-run.mjs` | yes | 73 | 2 |
| `tools/stmt-delete.mjs` | NO | 88 | 2 |
| `tools/stuck-run-lengths.mjs` | NO | 18 | 2 |
| `tools/suite-determinism.mjs` | open | 70 | 2 |
| `tools/survivor-witness.mjs` | yes | 14 | 0, FAULT |
| `tools/sync-docs-index.mjs` | NO | none | 0 (has a default input) |
| `tools/sync-main.sh` | yes | test file beside it | 2 |
| `tools/synth-desat-kinetics.mjs` | yes | green, no count | 2 |
| `tools/systemd/install-seq-suite-timer.sh` | yes | test file beside it | 2 |
| `tools/tch-bootstrap-ci.mjs` | NO | 19 | 2 |
| `tools/tch-degeneracy-d7.mjs` | NO | 49 | 2 |
| `tools/tch-degeneracy-stats.mjs` | yes | green, no count | 2 |
| `tools/tch-estimator-bakeoff.mjs` | NO | 12 | 0 (has a default input) |
| `tools/tch-firmware-reference.mjs` | open | 99 | 2 |
| `tools/tch-four-corner-census.mjs` | yes | 138 | 2 |
| `tools/tch-fused-corpus.mjs` | NO | 5 | 2 |
| `tools/tch-minrho-corpus.mjs` | NO | none | 2 |
| `tools/tch-multinight.mjs` | NO | 92 | 0 (has a default input) |
| `tools/tch-per-epoch-rho.mjs` | NO | 5 | 1, FAULT (could not look) |
| `tools/tch-pooled-hat.mjs` | open | 14 | 2 |
| `tools/tch-reference-record.mjs` | NO | 104 | 2 |
| `tools/tch-reference-validation.mjs` | open | none | 2 |
| `tools/tch-third-corner.mjs` | NO | 28 | 2 |
| `tools/tch-window-sensitivity.mjs` | yes | 7 | 2 |
| `tools/timestamp-bench-headless.mjs` | yes | 13 | 2 |
| `tools/timing-disruptors.mjs` | yes | 42 | 2 |
| `tools/tools-index.mjs` | NO | green, no count | open (sandbox) |
| `tools/treatment-response-recut.mjs` | NO | 13 | 2 |
| `tools/treatment-response-yield-pin.mjs` | NO | 108 | 2 |
| `tools/trio-batch.mjs` | yes | green, no count | 2 |
| `tools/trio-cache-audit.mjs` | NO | 18 | 0, FAULT |
| `tools/trio-dir.mjs` | yes | 12 | 0 (has a default input) |
| `tools/trio-eligible-nights.mjs` | NO | 42 | open (sandbox) |
| `tools/trio-power-headless.mjs` | yes | 22 | open (sandbox) |
| `tools/trio-to-nas.mjs` | yes | 18 | open (no end in 25 s) |
| `tools/unit-health.mjs` | NO | 70 | 2 |
| `tools/unit-launch.sh` | yes | none | 2 |
| `tools/unit-start.mjs` | yes | 10 | 2 |
| `tools/update-watch.mjs` | NO | 87 | open (no end in 25 s) |
| `tools/usage-guard.mjs` | NO | 58 | 0, FAULT |
| `tools/validate-exports.mjs` | NO | 15 | 2 |
| `tools/verdict-adoption.mjs` | NO | 222 | open (no end in 25 s) |
| `tools/verdict-undeclared.mjs` | NO | 17 | 2 |
| `tools/verify-draft-kills.mjs` | yes | 19 | 0, on purpose |
| `tools/verify-drafts.mjs` | NO | 14 | open (sandbox) |
| `tools/verify-fixtures.mjs` | yes | green, no count | 2 |
| `tools/verify-seals.mjs` | yes | none | 1, FAULT (could not look) |
| `tools/vrtet-score.mjs` | NO | 157 | 2 |
| `tools/wearable-sync.mjs` | NO | 44 | 2 |
| `tools/wild-anchor-census.mjs` | yes | 64 | 2 |
| `tools/withdraw-fragment-verdict.mjs` | yes | 22 | 2 |
| `tools/witness-baseline.mjs` | yes | 20 | open (no end in 25 s) |
| `tools/workflow-timeout-guard.mjs` | NO | 18 | 0 (has a default input) |
| `tools/write-root-adoption.mjs` | yes | 53 | 0 (has a default input) |
| `tools/write-targets.mjs` | yes | 80 | 1 (its own finding) |
| `tools/wt-done.mjs` | yes | green, no count | 2 |
| `tools/wt-new.mjs` | yes | 20 | 2 |
| `tools/xerj-bench.mjs` | NO | 17 | open (no end in 25 s) |
| `tools/xerj-load.mjs` | NO | 85 | 2 |
| `tools/xerj-query.mjs` | yes | 139 | 2 |
| `tools/xmt-ground-truth.mjs` | NO | 32 | 2 |
| `tools/xss-sink-gate.mjs` | NO | 85 | 0, on purpose |
| `tools/zotero-fill.mjs` | NO | 11 | 2 |

## Libraries

These files print nothing, or only a usage line, on a run with no argument. A number is the count of legs of their self-test.

| library | self-test |
|---|---|
| `capture-host/tools/ax210_postinstall.py` | none |
| `tools/argv-guard.mjs` | none |
| `tools/child-bound.mjs` | 45 |
| `tools/home-paths.mjs` | 24 |
| `tools/merge-base.mjs` | 10 |
| `tools/mutation-map.mjs` | 39 |
| `tools/net-bound.mjs` | 47 |
| `tools/nsrr-aai-overlap.mjs` | 82 |
| `tools/nsrr-aai-validate.mjs` | 25 |
| `tools/pw-launch.mjs` | 22 |
| `tools/regen-goldens-core.mjs` | none |
| `tools/run-progress.mjs` | 25 |
| `tools/strip-markup.mjs` | 42 |
| `tools/table-provenance-core.mjs` | 16 |
| `tools/verdict-exit.mjs` | 30 |
| `tools/write-root.mjs` | 47 |

## Silent modules and test files

These modules read no arguments and print nothing when they run. Other files load them.

- `tools/bge-reindex-driver.sh`
- `tools/build-core.js`
- `tools/capture-recapture.mjs`
- `tools/circular-stats.mjs`
- `tools/claim-source.mjs`
- `tools/combinator-core.mjs`
- `tools/consensus-dissent-core.mjs`
- `tools/corpus-scope-core.mjs`
- `tools/cpap-oxy-couple-core.mjs`
- `tools/drift-report.js`
- `tools/edge-settle-core.mjs`
- `tools/fold-provenance.mjs`
- `tools/git-env.mjs`
- `tools/hook-test-lib.sh`
- `tools/host-updates-core.mjs`
- `tools/js-lex.mjs`
- `tools/mutate-recover.mjs`
- `tools/mutation-key-core.mjs`
- `tools/ollama-router-watch.sh`
- `tools/ppi-match.mjs`
- `tools/probe-batteries/cpapdex-dsp.mjs`
- `tools/probe-batteries/ecgdex-dsp.mjs`
- `tools/probe-batteries/glucodex-dsp.mjs`
- `tools/probe-batteries/hrvdex-dsp.mjs`
- `tools/probe-batteries/motiondex-dsp.mjs`
- `tools/probe-batteries/oxydex-dsp.mjs`
- `tools/probe-batteries/ppgdex-dsp.mjs`
- `tools/probe-batteries/pulsedex-dsp.mjs`
- `tools/proc-mem-core.mjs`
- `tools/read-lines-bounded.mjs`
- `tools/realm-manifest.js`
- `tools/regex-escape-core.mjs`
- `tools/repo-origin.mjs`
- `tools/seqnet-infer.mjs`
- `tools/stage-lab-core.mjs`
- `tools/tch-corpus.js`
- `tools/trio-anchor.mjs`
- `tools/trio-fold-clock.mjs`
- `tools/trio-fold-export.mjs`
- `tools/trio-fold-merge.mjs`
- `tools/trio-fold-validity.mjs`
- `tools/verdict-emit.mjs`
- `tools/verified-by-core.mjs`

These are test files.

- `tools/auto-rescue.test.sh`
- `tools/hook-test-lib.test.sh`
- `tools/sync-main.test.sh`
- `tools/systemd/install-seq-suite-timer.test.sh`
