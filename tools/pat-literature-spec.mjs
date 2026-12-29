#!/usr/bin/env node
/*
 * tools/pat-literature-spec.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * PAT MEASURED TO THE PUBLISHED SPEC, PLUS AN ERROR BUDGET THAT WORKS BACKWARDS FROM IT.
 *
 * The published beat-to-beat PAT standard deviation is 7.21 ms with an optimised fiducial and
 * 8.22–15.4 ms with traditional ones (PLOS One 2024, doi:10.1371/journal.pone.0298354), of which
 * 3.44–5.12 ms is respiratory modulation. The fiducial term comes from THIS repo's own measurement,
 * not from an unattributable figure: 1.88–6.33 ms per LED by three-cornered hat
 * (`PAT-FORENSICS-FIDUCIAL-JITTER-2026-08-28-BRIEF.md` §5e). This repo's
 * own `PPG-SAMPLE-RATE-AND-PAT` §3 measured residIQR 18.68 ms at 176 Hz with the machinery below.
 * So the target is TENS of ms, and any measurement returning ~90 ms is describing its own harness.
 *
 * THREE RULES TAKEN FROM THE LITERATURE, NOT FROM ANALOGY:
 *
 * 1 · FIDUCIAL — the intersecting-tangent FOOT, from the 3-LED consensus, on the host-disciplined
 *     per-sample axis. This is exactly `pat-feasibility-worker.js ppgFootTimes`:
 *       detectChannel per LED → consensusBeats → cons.feet → rec.relSec INTERPOLATED at the
 *       sub-sample foot position. A plain `rel[idx]` subscript misses at a fractional index,
 *       which is the correction #4069 made in the worker and this tool carried until
 *       2026-11-01.
 *     NOT `PPGDSP.analyze().tt`, which is the Malik-corrected PPI series — a different, coarser
 *     quantity. Substituting it is what produced a 5× inflated scatter in an earlier attempt here.
 *     Ranked fiducials (Physiol. Meas. 2019, doi:10.1088/1361-6579/ab009b): tangent-intersection and
 *     first-derivative apex beat the raw minimum; the plain foot is among the worst.
 *
 * 2 · SEARCH WINDOW — bounded, and a beat with no foot inside it contributes NOTHING. The literature
 *     constrains the foot to within ~RRI/3 of the R-peak (Sci. Rep. 2021, s41598-021-90056-2). The
 *     failure mode this prevents is the expensive one: with a window wider than one RR, a dropped
 *     foot pairs the R-peak with the NEXT cycle and injects a whole heartbeat of error. `pat-align.js
 *     coupleRtoFoot` already implements the rejecting form (`lag > hi` ⇒ "this beat's foot is
 *     missing, contribute nothing") with PHYS = [200, 650] ms; that rule is mirrored here.
 *
 * 3 · STATISTIC — beat-to-beat SD of PAT, which is what the literature reports. Not a windowed IQR:
 *     that was an HRV convention borrowed by analogy, and PAT has its own.
 *
 * THE ERROR BUDGET (the point of the exercise). Timing error adds in quadrature, so knowing what the
 * answer SHOULD be turns the measurement into a subtraction:
 *
 *     sigma_measured² = sigma_sampling² + sigma_respiratory² + sigma_fiducial² + sigma_UNEXPLAINED²
 *
 * The first three are known or bounded from the literature, from this repo's own fiducial
 * measurement and from each scored night's own sample rates. Whatever is left is the term we are
 * losing somewhere. A large single residual points at one mechanism worth hunting; a residual that
 * vanishes means the budget is closed and the measurement is as good as the hardware allows. (If
 * instead it is seven unrelated small errors, the residual will be modest and no single term will
 * dominate — that is a real possible outcome and it is reported as such rather than forced onto a
 * culprit.)
 *
 * FOUR OUTCOMES, AND THE IDENTITY IS READ ON BOTH SIDES. A measured SD BELOW the known floor does
 * not close the budget — it falsifies the identity, because the known terms then claim more scatter
 * than the data holds. That case prints as OVER-SUBSCRIBED and its residual is null, never 0. The
 * fiducial term is a measured INTERVAL, so each end is answered on its own, and a bound whose two
 * ends disagree prints the dependence rather than one conclusion. At this repo's own prior of
 * 18.68 ms the two ends DO disagree, which the point value 5.69 ms used to hide.
 *
 *   node tools/pat-literature-spec.mjs --dir <captures root> [--night 2026-08-03] [--site ring|ankle]
 *                                        [--pinned-from-recompute] [--ecg-axis linear|piecewise|counter]
 *   node tools/pat-literature-spec.mjs --selftest         # the budget's four outcomes, no corpus
 *   node tools/pat-literature-spec.mjs --verdict-sample   # the verdict shape, examining nothing
 *
 * EXIT: 0 measured · 1 a front-door refusal or an absent module · 2 the run examined nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dissentStampOf, dissentTallyLine, refpickOf, refpickTallyLine } from './consensus-dissent-core.mjs';
import { NIGHT_RE, coverageIdentity, notANight, populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { exitFor } from './verdict-exit.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
/* The ECG axis arithmetic is single-sourced in `pat-matchrate-strict.mjs` for row
   2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock: this tool held a private `t0 + i/fs`,
   so no axis request could reach it. `rPeakTimesOnAxis` is pure in the parsed record, so this
   import loads no second DSP spine beside the realm below. */
import { dropGapFeet, holdOverGaps, rPeakTimesOnAxis } from './pat-matchrate-strict.mjs';

/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────
   Row 2026-11-02-no-caller-hands-the-shared-pat-foot-extractor-its-sidecar: the foot extractor has
   taken a `runsText` validity sidecar since the PAT foot ports landed, and this caller handed it
   none, so a blanking run the box recorded reached the foot detector as signal — a flat rail is a
   plausible diastole, and no reader could tell it from one. `readRunsSidecar` names which of four
   things happened per stream, and the tally prints beside the numbers: §∅, reduced coverage
   annotates, and an ABSENT sidecar is validity UNKNOWN for that stream, never a clean one. Most of
   this corpus predates the writer, so most streams read `absent` and parse exactly as they did
   before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DexBuild = createRequire(import.meta.url)(path.join(ROOT, 'tools', 'build-core.js'));
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const DIR = arg('--dir', null);
const ONLY = arg('--night', null);
const SITE = arg('--site', 'ankle'); // which PPG corner to pair the ECG against
const ECG_AXIS = arg('--ecg-axis', 'counter'); /* THE DEFAULT IS THE H10 SAMPLE COUNTER since 2026-12-19, by
   owner ruling, after a run over 46 nights (`RADIO-DELAY-FLOOR-2026-11-03` §5g). `linear` takes one rate for the
   whole file, so inside a night its beats walk from the counter by a median of 554 ms, and it widens
   the hour IQR of the pulse delay by 81 ms. The numbers that this tool published before that date
   stand on `linear`: give `--ecg-axis linear` to reproduce one. */
/* A typoed axis must refuse at the front door. The night loop below absorbs a throw out of the
   extractor and reads it as a night whose detector failed, so without this check `--ecg-axis
   bogus` exits 0 over 0 scored nights — a verdict about something never examined. */
if (ECG_AXIS !== 'linear' && ECG_AXIS !== 'piecewise' && ECG_AXIS !== 'counter') {
  console.error(`--ecg-axis is linear, piecewise or counter, never ${ECG_AXIS}`);
  process.exit(2);
}
/* THE COUNTERFACTUAL, OFF BY DEFAULT. The foot extractor refuses a foot every optical channel was
   pinned through, and it believes a `_PPGRUNS.txt` companion alone — 170 of 3618 PPG recordings
   carry one, so the refusal reaches 4.7 % of them and this tool's own call site hands over none.
   The flag feeds the extractor the in-JS recompute instead, which answers how far these residuals
   move once the refusal reaches every night. Absent, every number this tool prints is the number it
   printed before the switch existed. */
const FROM_RECOMPUTE = argv.includes('--pinned-from-recompute');
const SIGMA_RESP_MS = 4.3; // 3.44–5.12 ms, midpoint (PLOS One 2024)
/* ∅ THE FIDUCIAL TERM IS A MEASURED INTERVAL, NOT AN UNCITED POINT.
   `SIGMA_FID_MS = 5.69` rode here under the comment "intersecting tangents RMSE (PTT algorithm
   paper)", which names no paper. The two constants beside it carry DOIs (`:9-10`, `:25`), so the
   bare handle broke this file's own convention, and nothing in the tree attributes 5.69 ms: the
   briefs that quote it say "the literature supplied" and point back at this file. The number also
   DECIDED the printed conclusion — at the repo's own prior (18.68 ms) the term present prints
   "several small unrelated errors" and the term absent prints "one term dominates".

   This repo measured the quantity itself. A three-cornered hat over the Verity's three optical
   channels returns 1.88 to 6.33 ms of fiducial jitter PER LED
   (`briefs/PAT-FORENSICS-FIDUCIAL-JITTER-2026-08-28-BRIEF.md` §5e), and the 3-LED consensus this
   tool takes its foot from is at most as noisy as one LED, so the interval BOUNDS the term rather
   than estimating it. The budget below runs at both ends. A conclusion that does not hold at both
   ends names the dependence instead of choosing one side. Shrike 482.1. */
const SIGMA_FID_LO_MS = 1.88,
  SIGMA_FID_HI_MS = 6.33;
const SIGMA_FID_SOURCE = 'three-cornered hat per LED, PAT-FORENSICS-FIDUCIAL-JITTER-2026-08-28 §5e';

/** Uniform quantisation SD of one sample interval. */
const qSamp = (f) => 1000 / f / Math.sqrt(12);
/**
 * THE BUDGET, AS ARITHMETIC ONLY, so `--selftest` drives the same code the corpus run drives.
 * `S` is the pooled WITHIN-night SD in ms; `ratePairs` carries one `{ ecg, ppg }` per scored night
 * that reported both rates. Returns `{ ok: false, reason }` when a term has no measurement, and
 * never substitutes a default for one. The fiducial bound is a parameter so a later, narrower
 * measurement replaces it at the call site and the selftest can drive ends this corpus cannot reach.
 */
function budgetAnswer(S, ratePairs, fidLo = SIGMA_FID_LO_MS, fidHi = SIGMA_FID_HI_MS) {
  if (!Array.isArray(ratePairs) || !ratePairs.length) return { ok: false, reason: 'no scored night reported both sample rates' };
  if (!Number.isFinite(S)) return { ok: false, reason: 'no night holds two paired beats, so there is no within-night SD' };
  const sSampAll = ratePairs.map((r) => Math.hypot(qSamp(r.ecg), qSamp(r.ppg)));
  const sSampLo = Math.min(...sSampAll),
    sSampHi = Math.max(...sSampAll);
  const knownLo = Math.hypot(sSampLo, SIGMA_RESP_MS, fidLo),
    knownHi = Math.hypot(sSampHi, SIGMA_RESP_MS, fidHi);
  /* ONE END OF THE FIDUCIAL BOUND, ANSWERED ON ITS OWN. ∅ `unexp` is NULL when the identity is
     over-subscribed: no real number describes a residual the data cannot hold, and 0 is a legal
     residual that means the opposite. */
  const leg = (known) => {
    const over = known > S;
    return { known, over, unexp: over ? null : Math.sqrt(S * S - known * known), excess: over ? known - S : null };
  };
  const lo = leg(knownHi), // the LARGEST known floor leaves the SMALLEST residual
    hi = leg(knownLo);
  const label = (L) => (L.over ? 'over-subscribed' : L.unexp < 5 ? 'closes' : L.unexp > 3 * L.known ? 'one-term' : 'several');
  return { ok: true, S, sSampLo, sSampHi, knownLo, knownHi, lo, hi, labelLo: label(lo), labelHi: label(hi), decided: label(lo) === label(hi) };
}
/** A budget that refused decided nothing, so the run leaves with 2. A budget that was computed leaves with 0. */
const budgetExit = (b) => exitFor(b.ok ? 'PASS' : 'UNKNOWN');
export { budgetAnswer, budgetExit };

/* THE SAMPLE THE ADOPTION GATE READS — two identical fabricated snapshots, so the object is
   complete and no corpus is touched. The night names are FABRICATED and dated 1970 so no reader
   takes them for a measured population: the snapshot's `digest: null` was the only thing saying so
   while the names were two real capture dates. Shrike 482 extra. */
function verdictSample() {
  const at = '2026-10-25T00:00:00Z';
  const nights = ['1970-01-01', '1970-01-02'];
  const snap = {
    ok: true,
    root: 'uploads/trio',
    reason: null,
    n: nights.length,
    nights,
    digest: null,
    maxCtimeMs: null,
    at,
    rule: String(NIGHT_RE),
    ruleIsDefault: true,
    rejectedNightShaped: [],
    admittedNonNight: []
  };
  return populationVerdict(snap, snap, {
    tool: 'tools/pat-literature-spec.mjs',
    at,
    evidence: ['tools/pat-literature-spec.mjs']
  });
}
export { verdictSample };
if (argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}
const SELFTEST = argv.includes('--selftest');
/* ∅ THE SELFTEST RUNS BELOW THE REALM BUILD, NOT ABOVE IT. Residue
   `2026-10-28-a-selftest-that-exits-before-the-realm-build-reads-green-on-a-dead-tool`: a flag that
   exits at module scope says nothing about the 120 lines under it, and `tools/flag-exit-scan.mjs`
   counts that shape. So this flag skips the corpus requirement and nothing else — the realm, the
   PPGDSP guard and the ECGDSP guard all run first, and a dead realm fails the selftest too. */
if (!DIR && !SELFTEST) {
  console.error('need --dir <captures root> (or --selftest)');
  process.exit(1);
}

/* PHYS mirrored from pat-align.js — NOT re-derived. A second copy of a threshold drifts. */
const PHYS_LO = 200,
  PHYS_HI = 650;

const ctx = vm.createContext({
  console: { log() {}, warn() {}, error() {} },
  Math,
  JSON,
  Date,
  Uint8Array,
  Int16Array,
  Float32Array,
  Float64Array,
  Array,
  Object,
  Number,
  String,
  isFinite,
  isNaN,
  parseInt,
  parseFloat
});
ctx.window = ctx;
ctx.self = ctx;
ctx.globalThis = ctx;
for (const f of ['clock.js', 'kernel-constants.js', 'metric-registry.js', 'pat-gate.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js']) {
  try {
    vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(ROOT, f), 'utf8')), ctx, { filename: f });
  } catch (e) {
    console.error('load fail', f, e.message.slice(0, 110));
  }
}
/* ∅ `PATGate` CARRIES THE PINNED-SPAN REFUSAL AND NOTHING BOUND IT: `pat-gate.js` loads into the
   realm above, and the copy below calls `PATGate.runRanges` on the first pinned span. Unbound, that
   call threw `PATGate is not defined`, under a branch no reachable night entered — every night here
   hands over no `_PPGRUNS.txt`, so only the recompute leg below reaches it. Measured 2026-11-02. */
const ECGDSP = ctx.ECGDSP || ctx.ECGDex,
  PPGDSP = ctx.PPGDSP || ctx.PpgDex,
  PATGate = ctx.PATGate;
if (!PATGate || typeof PATGate.runRanges !== 'function') {
  console.error('PATGate.runRanges unavailable — the pinned-span refusal cannot run');
  process.exit(1);
}
for (const fn of ['detectChannel', 'consensusBeats', 'parsePPG'])
  if (typeof PPGDSP[fn] !== 'function') {
    console.error(`PPGDSP.${fn} unavailable — cannot use the sanctioned fiducial`);
    process.exit(1);
  }
/* ∅ THE SAME GUARD OWES ECGDSP, WHICH IT NEVER NAMED. The loop above only warns on a load
   failure, so an unreadable `ecgdex-dsp.js` left `ECGDSP` undefined, the R-peak extractor threw
   inside the night loop, the `catch` below swallowed it, every night printed `⊘ extractor failed`
   and the tool exited 0 over nothing measured. Shrike 482.3. */
if (!ECGDSP) {
  console.error('ECGDSP unavailable (ecgdex-dsp.js did not load into the realm) — no R-peak can be found');
  process.exit(1);
}
for (const fn of ['parseECG', 'detectOriented'])
  if (typeof ECGDSP[fn] !== 'function') {
    console.error(`ECGDSP.${fn} unavailable — cannot find the R-peaks`);
    process.exit(1);
  }

/* ══ THE SELFTEST, OVER FABRICATED NUMBERS AND NO CORPUS ══
   The budget decides what a reader is told, so every outcome it can print is driven here, including
   the two it could not reach before: the over-subscribed side of the identity, and a bound whose two
   ends disagree. A corpus run cannot prove these — it holds whatever scatter it holds. */
if (SELFTEST) {
  const RATES = [{ ecg: 130, ppg: 176 }];
  const want = [];
  const check = (name, got, exp) => {
    want.push({ name, ok: got === exp, got, exp });
  };
  const base = budgetAnswer(18.68, RATES);
  const NARROW_LO = 1.88,
    NARROW_HI = 2.0;
  check('a term with no rate refuses the budget', budgetAnswer(18.68, []).ok, false);
  check('…and names the reason', budgetAnswer(18.68, []).reason, 'no scored night reported both sample rates');
  check('an SD that is not finite refuses the budget', budgetAnswer(NaN, RATES).ok, false);
  /* MEASURED, AND THE POINT OF THE CHANGE: at the repo's own prior the two ends of the fiducial
     bound disagree, so the old single printed conclusion was an artefact of the point value. */
  check("the repo's own prior decides nothing across the bound", base.decided, false);
  check('…several small errors at the wide end', base.labelLo, 'several');
  check('…and one dominant term at the narrow end', base.labelHi, 'one-term');
  /* An SD UNDER the known floor: 1.88–6.33 fiducial over 130/176 Hz puts the floor near 5.2–8.2 ms. */
  const under = budgetAnswer(4.0, RATES);
  check('an SD below the floor is over-subscribed, not closed', under.labelLo, 'over-subscribed');
  check('…at both ends', under.labelHi, 'over-subscribed');
  check('…and the residual it cannot compute is NULL, never 0', under.lo.unexp, null);
  check('…and the shortfall is named', Math.round(100 * under.lo.excess) / 100 > 0, true);
  /* An SD between the two ends of the fiducial bound: the floor is over-subscribed at one end and
     closes at the other, so no single conclusion is earned. */
  const split = budgetAnswer(7.0, RATES);
  check('an SD inside the fiducial bound decides nothing', split.decided, false);
  check('…over-subscribed at the wide end', split.labelLo, 'over-subscribed');
  check('…and a residual at the narrow end', split.hi.unexp != null, true);
  /* A residual under 5 ms at both ends closes the budget honestly. TODAY'S BOUND CANNOT REACH IT:
     closure at the narrow end needs S < sqrt(knownLo² + 25) = 7.39 ms, and the wide end is already
     over-subscribed at 8.14 ms, so the two legs below drive a NARROWER bound rather than a fabricated
     corpus. The property itself is asserted after them. */
  const closes = budgetAnswer(6.0, RATES, NARROW_LO, NARROW_HI);
  check('a small residual at both ends closes', closes.decided && closes.labelHi, 'closes');
  check('…and the residual is a real number', closes.lo.unexp > 0 && closes.hi.unexp < 5, true);
  const wide = budgetAnswer(7.0, RATES);
  check('with the measured bound, closure at the narrow end implies over-subscription at the wide end', Math.sqrt(wide.knownLo * wide.knownLo + 25) < wide.knownHi, true);
  /* The largest known floor must leave the smallest residual, or the interval is printed backwards. */
  check('the wide fiducial end leaves the smaller residual', base.lo.unexp < base.hi.unexp, true);
  check('…and the wide end carries the larger known total', base.lo.known > base.hi.known, true);
  /* A refused budget left with 0, so a caller read the refusal as an answer. Shrike MTX-21. */
  check('a refused budget leaves with 2', budgetExit(budgetAnswer(18.68, [])), 2);
  check('CONTROL · a computed budget leaves with 0, decided or not', budgetExit(base), 0);
  const own = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  check('…and the refusal branch of the run sets that code', /budget is not computed: [^\n]*\n\s*process\.exitCode = budgetExit\(B\);/.test(own), true);
  const bad = want.filter((w) => !w.ok);
  for (const w of want) console.log(`  ${w.ok ? '✓' : '✗'} ${w.name}${w.ok ? '' : `  — got ${JSON.stringify(w.got)}, want ${JSON.stringify(w.exp)}`}`);
  /* The summary names a COUNT the suite parses, so a selftest that silently stopped asserting
     cannot read as a pass (§4b). */
  console.log(bad.length ? `\n  selftest: ${bad.length} of ${want.length} FAILED` : `\n  all ${want.length} selftests passed`);
  process.exit(bad.length ? 1 : 0);
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1));
};
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const iqr = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length * 0.75)] - s[Math.floor(s.length * 0.25)];
};

/* ── the sanctioned extractors, each declaring its own port below ── */
/* ── @port-from pat-feasibility-worker.js#ecgRpeakTimes ─────────────────────────
   @port-sha ac6188adb84e
   RECONCILED 2026-12-29 against that source text, for the mark of a wide PVC. The worker now gives the
   samples before the filter (`oriented.samples`) to `refinePeaks`. This copy does not call
   `refinePeaks`, so no beat time of it moves.
   RECONCILED 2026-12-28 against that source text, for an empty confidence map. The worker returns one
   more field, `artifactGateReason`, and no beat moves. NOT PORTED: this copy runs no artifact gate, so
   it has no reason to give.
   RECONCILED 2026-12-28 against that source text, for holes and recorded seams. The worker now counts
   its confidence, its artifact seconds and its blanked seconds on the time axis of the beats, and it
   publishes `endMs`, `holes` and `seams`. This copy counts no such second. The rule that
   times a beat did not change, so no beat time of this copy changes.
   RECONCILED 2026-12-27 against that source text, for the inverted lead. The worker takes its first
   beats from `ECGDSP.detectOriented`, and this copy does the same. NOT PORTED: the field `mainWave`
   of the result, which no caller of this copy reads.
   RECONCILED 2026-12-24 against that source text. The worker's leg now publishes the reason of an
   artifact gate that did not run (`artifactGateReason`) and `null` seconds for it. This copy runs no
   artifact gate, so no line of it changes and no number it publishes moves.
   RECONCILED 2026-12-02 against that source text, for Tern batch 12 row P-1. The worker's leg asked
   `ecgAxisAvailable` before it timed a beat: a record with no `tMsAt` or no `devMsAt` falls to the
   mean rate, and the leg now publishes the axis it USED, the axis the caller asked for, a named
   reason when the two differ, and the beats a counter could not place. THIS COPY NEEDS NO CHANGE:
   `rPeakTimesOnAxis` REFUSES an axis the record cannot serve rather than falling back, which is the
   stronger half of the same rail, and a caller here names its axis and holds the answer already (the
   deviation declared above). So no number this tool publishes moves.
   RECONCILED 2026-11-26 against that source text, for row
   2026-11-26-the-pat-worker-holds-a-knobless-piecewise-ecg-axis. The worker's leg gained `opts.axis`
   at position three, over the three axis names this copy already carries, and it gained the
   sortedness refusal the shared `rPeakTimesOnAxis` has held since #4783. THE TWO DEFAULTS DIFFER BY
   DESIGN: the worker keeps `piecewise`, the axis its pages shipped, and this copy keeps `counter`.
   A flip on either side moves published numbers, so each default stays a PAT-programme and owner
   call. The worker also publishes `ecgAxis` beside its train. DELIBERATELY NOT PORTED: a caller here
   names its axis through `axisOpts` and already holds the answer, while the worker's own consumers
   carried no request at all, which is the row's defect.
   RECONCILED 2026-11-05 against that source text, for row
   2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. The worker's leg now publishes a
   validity record on all three companion states rather than a bare `null`, and holds its unmeasured
   union at `null` where the companion's rows went unplaced. The `blanking` block below already
   carried both facts — `sidecar: 'absent' | 'read' | 'unplaced'` with `null` sizes beside the parser's
   own reason — so this copy reconciles with no code change. The worker's `validity` record serves the
   worker's own consumers, which is why it stays outside this port.
   PORTED 2026-11-05 for row 2026-11-03-the-ecg-leg-of-the-shared-pat-extractor-takes-no-sidecar. The
   header above read "ported verbatim in behaviour" while only the foot leg carried a declaration, so
   nothing held this copy to its source. `runsText` (OPTIONAL, LAST — §🧪) carries the
   `_ECGRUNS.txt` bytes, and a blanking run the box recorded leaves ahead of the R-peak train, which
   is where §∅ puts the rail. Absent, every line below runs as it did.
   The return keeps `{ fs, times, n }` and gains `nDetected` and `blanking`, so each reader holds.
   DELIBERATELY NOT PORTED: the source's `hrConfidence`, `dropArtifactPeaks` gating and
   `unmeasuredSec`, which this spec has never run.
   AXIS, DECLARED 2026-11-11 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
   The source times a peak on `rec.tMsAt` and falls back to the index form; this copy held the
   index form alone, so the deviation went undeclared and no axis request could reach it. Both
   sides now route through `rPeakTimesOnAxis`, and `--ecg-axis` names which axis. The default was
   `linear` until 2026-12-19 and is `counter` since (owner ruling); the note at the flag says why. */
function ecgRpeakTimes(text, runsText) {
  const rec = runsText ? ECGDSP.parseECG(text, { runsText }) : ECGDSP.parseECG(text);
  if (!rec || rec.t0Ms == null) return null;
  /* The one road to the first beats, as in the worker: on a lead whose main wave points down, the places come from a
     copy with the opposite sign. */
  const oriented = ECGDSP.detectOriented(rec.int16, rec.fs);
  const detected = oriented.peaks;
  const sawSidecar = !!rec.runsSidecar;
  const unplacedWhy = typeof rec.blankingSpansReason === 'string' && rec.blankingSpansReason ? rec.blankingSpansReason : null;
  const blankRanges = PATGate.runRanges(rec.blankingSpans);
  const blanked = PATGate.dropInRuns(detected, blankRanges);
  const peaks = blanked.kept;
  const t = rPeakTimesOnAxis(rec, peaks, { axis: ECG_AXIS });
  /* ∅ A `null` count states that no run set reached this leg. A `0` states that one arrived and
     named no run inside the stream. */
  return {
    fs: rec.fs,
    times: Array.from(t),
    n: peaks.length,
    nDetected: detected.length,
    blanking: {
      sidecar: sawSidecar ? (unplacedWhy ? 'unplaced' : 'read') : 'absent',
      reason: unplacedWhy,
      nRanges: sawSidecar && !unplacedWhy ? blankRanges.length : null,
      nDropped: sawSidecar && !unplacedWhy ? blanked.nDropped : null
    }
  };
}
/* ── @port-from pat-feasibility-worker.js#ppgFootTimes ─────────────────────────────
   @port-sha e8a7c8c6ae83
   RECONCILED 2026-12-28 against that source text, for holes and recorded seams. The worker now counts
   its confidence and its unmeasured seconds on the time axis of the feet, and it publishes `endMs`,
   `holes` and `seams`. This copy counts no such second. The rule that times a foot did not change,
   so no foot time of this copy changes.
   RECONCILED 2026-12-27 against that source text. The worker now reads the beat quality at whole
   samples, and with one voting channel it reads it on the voter. This copy reads no beat quality,
   so no line of it changes.
   RECONCILED 2026-12-25 against that source text, for PG-1. The parse marks the rows that it could
   not place at a clock step in `rec.stepAbsent`. The worker drops each foot that touches one, on the
   held leg and on the raw leg. This copy drops the same feet, through `dropGapFeet`.
   RECONCILED 2026-12-22 against that source text. The worker refuses a recording whose rows are ALL
   device markers, because the hold then fills every row with 0. This copy refuses it too, with the
   same reason, and its raw leg still runs.
   RECONCILED 2026-12-11 against that source text, for decision #14808 (Heron). The worker's mask is
   the DEFAULT now, and an explicit `opts.holdGaps === false` is the opt-out. Brief
   `PAT-MARKER-MASK-DEFAULT-2026-12-11-BRIEF.md` §3.3 pre-stated a paired bar against the H10 R-peak
   and §3.4 ran it over 95 scored nights, which prices the hold at -0.68 ms per matched foot. A
   movement bar cannot referee a correctness question, and the ring writes the marker rows itself.
   This copy carries the same default, so the copies hold one rule.
   PORTED 2026-12-01 for decision #10704 (Kestrel). The worker's mask read OPT-IN then: a truthy
   `opts.holdGaps` holds the O2Ring marker rows over before `detectChannel` and drops every foot
   that touches one (`PPGDSP.gapBeats`). Absent, the leg is RAW, as it was before 2026-11-30. #6366
   (decision #10512) had made the mask the default; the full corpus census then moved 338 of 869
   judged ring recordings past the bar Wren pre-stated on 2026-09-26. This copy gates both steps on
   the same switch, through `holdOverGaps` / `dropGapFeet` from `pat-matchrate-strict.mjs`, so the
   copies hold one rule.
   RECONCILED 2026-11-26 against that source text, for the four-site PAT unit. The worker gained
   three options, OPTIONAL and LAST in the signature: `sign` forces the channel polarity,
   `footHiHz` re-times the foot in a narrower band, and `seamsText` carries the stream's own seam
   sidecar. DELIBERATELY NOT PORTED. Only the forehead corner supplies them, and that corner lives
   in the worker alone — no caller of this copy reads a headband frame log. With all three absent
   the worker runs every line below as it did, so no published number moves. The source's own
   `parsePPG` call carries `seamsText` beside `runsText` inside the SAME guarded ternary this copy
   holds, because the validity ratchet reads a companion only in a call's own argument list. A copy
   passing `runsText` alone reaches the same parse, so the shape stays as written below.
   RECONCILED 2026-11-25 against that source text, for row
   2026-09-26-pat-finger-feet-detected-on-unmasked-156-rows. The worker gained an optional
   `opts.holdGaps`, which holds the sentinel gaps over before `detectChannel` the way the node's
   `analyze` already does, plus `gapSamplesHeld` / `wouldHoldGapSamples` on its record.
   DELIBERATELY NOT PORTED, and the reason is the census rather than the cost: `tools/pat-mask-census.mjs`
   loads the WORKER into a vm and calls both legs there, because a move measured over a copy measures
   a third pipeline (`tools/pat-pinned-move.mjs` states that rule and this unit follows it). So no
   caller of this copy needs the switch, and porting it would put a second unexercised hold in the
   tree. The unconditional half IS visible here: with the switch absent the worker holds nothing, so
   every line below still runs as it did and no published number moves.
   RECONCILED 2026-11-06 against that source text, for row
   2026-11-05-the-two-bundle-workers-still-discard-the-polarity-return. The worker now reads the
   polarity signs BEFORE the pass and keeps the return as a stamp, which is the shape this copy
   already ran, so no line here changed. One difference remains, and it is the LANE: this copy
   labels through the node core, the worker through the browser `consensus-dissent.js`.
   `tests/dex-tests.js` holds the two vocabularies and all five shapes equal over a planted sign
   table, so a lane that renamed an abstention reds rather than drifting.
   PORTED 2026-11-05 for row 2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. The worker
   now SIZES an unconfirmed span set without consuming it, and this copy runs the same count:
   `annotateOnly` below builds the ranges, walks the feet and keeps every one. The default still never
   flips, so every time this copy publishes holds. The worker's `validity` / `unmeasuredSec` block
   stays outside the port for the reason the header already gives.
   RECONCILED 2026-11-03 against that source text, for row
   2026-11-01-the-consensus-polarity-wiring-reached-one-of-ten-callers. The worker now applies the consensus
   polarity decision, in the place and the order this copy applies it: after the per-channel
   detection and BEFORE the reference pick. The difference this block recorded in the other
   direction is therefore closed, and both sides run one polarity rule.
   RECONCILED 2026-11-02 against the pre-polarity source text, for row
   2026-11-01-the-pat-foot-ports-cannot-run-the-recompute-counterfactual. The worker's optional
   `opts.pinnedFromRecompute` now lives here, so this copy runs the counterfactual the switch exists
   to run. `opts` is OPTIONAL and LAST per §🧪, and absent or false every line below runs as it did,
   so no published residual moves. This copy exports nothing, so the switch reaches it through the
   `--pinned-from-recompute` flag above and the report column names the leg that ran.
   READ against the pre-switch text on 2026-11-01, for row
   2026-11-01-the-pat-foot-ports-stand-behind-the-shipped-definition. Two of the worker's corrections
   now live here.

   1 · THE `relSec` LOOKUP INTERPOLATES. `cons.feet` are sub-sample positions, so a plain `rel[idx]`
       subscript misses at EVERY fractional index and the old copy fell through to `idx / fs` on all
       of them — trading the measured per-sample axis for a synthesised constant-rate one. Measured
       2026-11-01 before this edit: 43 of 43 feet on `uploads/synthetic_ppgdex_verity.txt` and 9559 of
       9559 on a real 11,279 s Verity night took the fallback. That night's MEASURED axis spans
       23,606.9 s against the synthesised 11,279.4 s, so the two placements sit 3.4 h apart at the
       last foot. The worker names the same defect and its own measurement; this is the same fix.
       POPULATION, measured 2026-11-01 by running this tool over the 100 archive nights before and
       after: 71 nights scored on both sides and ALL 71 moved. Median PAT fell on 42 and rose on 28
       (p50 -7 ms, range -278 to +196 ms); SD fell on 46 and rose on 25 (p50 -6.6 ms); yield rose on
       48 and fell on 19 (p50 +9 points), and one further night began to score. Before the edit the
       report column read `yes` on all 71 while NO foot took the measured axis.
   2 · THE PINNED-SPAN REFUSAL (#4069). A consensus foot every channel was pinned through was
       measured by nothing and is refused; one pinned channel of three is reduced COVERAGE and is
       annotated (§∅). `runsText` is OPTIONAL and LAST per §🧪, so a caller that hands over no
       `_PPGRUNS.txt` gets the record above unchanged. This tool's own call site hands over none
       today, which row 2026-10-17-sample-parsers-called-without-their-sidecar holds.

   DELIBERATELY NOT PORTED. The worker's `beatSQI` / `beatConfidence` / `unmeasuredSec` / `validity`
   block serves the worker's own consumers, and nothing here reads those fields: a port is not a
   merge.
 */
function ppgFootTimes(text, runsText, opts) {
  const rec = runsText ? PPGDSP.parsePPG(text, { runsText }) : PPGDSP.parsePPG(text);
  if (!rec || rec.t0Ms == null) return null;
  const hold = !(opts && opts.holdGaps === false);
  /* ∅ All rows are markers, so the hold has no good sample and would write 0 in every row. */
  if (hold && rec.gap && rec.gap.length && rec.gap.every((g) => g)) throw new Error('every PPG sample is a device marker, so the file holds no measured sample.');
  const chIn = hold && rec.gap ? rec.ch.map((c) => holdOverGaps(c, rec.gap)) : rec.ch;
  const per = chIn.map((c) => PPGDSP.detectChannel(c, rec.fs));
  /* CONSENSUS POLARITY — apply BEFORE the reference pick, which is the order `analyze` ships
     (`ppgdex-dsp.js` applies, then picks): a flipped dissenter's peak count moves, so a pick made
     first would ratify a reference chosen under the polarity the device-wide majority overrules.
     The call is a no-op on a unanimous set and on a 1-1 split, so no undissenting night moves. */
  /* ∅ THE RETURN IS THE ONLY RECORD THAT THIS STREAM MOVED, and the signs are read BEFORE the pass:
     after it the dissenter carries the majority sign and every stream reads unanimous. The spec holds
     its residuals against the literature, so a reader has to see which streams the shipped pass
     corrected first (row 2026-11-04-pat-figures-were-published-under-the-overruled-polarity). */
  const vote = PPGDSP.polarityVote(per, rec.fs);
  const polaritySigns = vote.signs;
  const polarity = dissentStampOf(
    polaritySigns,
    PPGDSP.applyConsensusPolarity(per, (i, sgn) => PPGDSP.detectChannel(chIn[i], rec.fs, sgn), rec.fs),
    vote.maj
  );
  /* The reference pick, NAMED at the site so the census reads a declaration rather than a loop
     shape, and a tie stops hiding: `consensus-dissent-core.mjs#refpickOf`. Same pick. */
  const refpick = refpickOf(per, 'peak-argmax');
  const refIdx = refpick.idx;
  /* @polarity-decision applies
     The residuals this spec holds against the literature now come from the whole channel set. */
  const gapDrop = dropGapFeet(PPGDSP.consensusBeats(per, refIdx, rec.fs), hold ? rec.gap : null, PPGDSP.gapBeats);
  let cons = dropGapFeet(gapDrop.cons, rec.stepAbsent, PPGDSP.stepAbsentBeats).cons;
  /* `opts.pinnedFromRecompute` MEASURES the move that consuming the recompute would make, rather
     than asserting it: the spans then come from the recompute `parsePPG` publishes on every path,
     and row 2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed still holds the question
     of whether the shipped default should consume them. A record that publishes no spans array ran
     no leg at all, so `recomputeRan` keeps "nobody looked" apart from "nothing was pinned" (§∅),
     and the sidecar leg's own arithmetic stays untouched. */
  const fromRecompute = !!(opts && opts.pinnedFromRecompute);
  const recomputeRan = fromRecompute && !rec.pinnedCrossCheck && Array.isArray(rec.spans);
  /* ∅ AN UNCONFIRMED SPAN SET STILL HAS A SIZE — ported 2026-11-05 with the worker's own fix for row
     2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. Neither condition above decides
     whether a reader learns the MAGNITUDE, and the default path published `null` counts beside a
     `null` source — a record that cannot tell "the recompute would refuse nothing here" from "nobody
     sized it". `annotateOnly` builds the same ranges, walks the same feet and keeps every one, so the
     published times never move; the counts leave as `wouldDropAllPinned` / `wouldPartialPinned`. */
  const annotateOnly = !fromRecompute && !rec.pinnedCrossCheck && Array.isArray(rec.spans);
  const chRanges = [];
  if ((rec.pinnedCrossCheck || recomputeRan || annotateOnly) && Array.isArray(rec.spans)) {
    for (const sp of rec.spans) chRanges.push(PATGate.runRanges((sp && sp.spans) || []));
  }
  const chCursors = chRanges.map((r) => PATGate.inRunsCursor(r));
  const footIdx = [];
  let nAllPinned = 0,
    nPartPinned = 0;
  for (let fi = 0; fi < cons.feet.length; fi++) {
    let hits = 0;
    for (let cj = 0; cj < chCursors.length; cj++) if (chCursors[cj](cons.feet[fi])) hits++;
    if (chCursors.length && hits === chCursors.length) {
      nAllPinned++;
      /* ANNOTATE, NEVER DROP: the counting path keeps the foot, so every published time is the one
         this copy published before the count existed. */
      if (!annotateOnly) continue;
    }
    if (hits) nPartPinned++;
    footIdx.push(fi);
  }
  if (nAllPinned && !annotateOnly) {
    /* `agree` is index-aligned with `feet`, so it is cut with the same index list — the worker's
       reason, and the same trap here. */
    cons = {
      ...cons,
      feet: footIdx.map((i) => cons.feet[i]),
      agree: cons.agree ? footIdx.map((i) => cons.agree[i]) : cons.agree
    };
  }
  const rel = rec.relSec,
    fs = rec.fs,
    t0 = rec.t0Ms;
  const relOk = (k) => rel && rel[k] != null && isFinite(rel[k]);
  const t = [];
  let nViaRel = 0;
  for (let i = 0; i < cons.feet.length; i++) {
    const idx = cons.feet[i];
    const lo = Math.floor(idx),
      hi = Math.ceil(idx),
      fr = idx - lo;
    let sec;
    if (relOk(lo) && relOk(hi)) {
      sec = rel[lo] + fr * (rel[hi] - rel[lo]);
      nViaRel++;
    } else sec = idx / fs;
    t.push(t0 + sec * 1000);
  }
  /* §∅ `usedRelSec` USED TO READ "the array was present", and it printed `yes` on a night where
     every foot took the fallback. It now means what the column claims: EVERY foot resolved through
     the measured axis. The two counts travel beside it so a partial night reads as one. */
  return {
    fs: rec.fs,
    times: t,
    n: cons.feet.length,
    gapFeetDropped: gapDrop.dropped,
    polarity,
    polaritySigns,
    refpick,
    usedRelSec: cons.feet.length > 0 && nViaRel === cons.feet.length,
    feetViaRelSec: nViaRel,
    feetViaSampleRate: cons.feet.length - nViaRel,
    droppedAllPinned: rec.pinnedCrossCheck || recomputeRan ? nAllPinned : null,
    partialPinned: rec.pinnedCrossCheck || recomputeRan ? nPartPinned : null,
    /* ∅ WHAT AN UNCONFIRMED SPAN SET WOULD HAVE REFUSED, and the pair reads as a count only where the
       scan ran: `null` where no span set existed, a number — 0 included — where it walked the feet and
       refused none of them. Both are `null` whenever a leg above actually dropped, because there the
       two fields above carry the real figure. */
    wouldDropAllPinned: annotateOnly ? nAllPinned : null,
    wouldPartialPinned: annotateOnly ? nPartPinned : null,
    /* §∅ THE SOURCE NAMES ITSELF, so a reader never reads a recompute as a sidecar: nothing
       confirmed the recompute's spans. `null` where neither leg ran. */
    pinnedSource: rec.pinnedCrossCheck ? '_PPGRUNS.txt' : recomputeRan ? 'recompute' : null
  };
}
/* coupleRtoFoot — the REJECTING form. A beat whose foot is not inside the window contributes nothing. */
function coupleRtoFoot(R, F, lo, hi) {
  const pairs = [];
  let j = 0,
    missed = 0;
  for (let i = 0; i < R.length; i++) {
    const r = R[i];
    while (j < F.length && F[j] < r) j++;
    let got = false;
    for (let k = j; k < F.length; k++) {
      const lag = F[k] - r;
      if (lag > hi) break; // foot missing for this beat — REJECT, never take the next cycle
      if (lag >= lo) {
        pairs.push(lag);
        got = true;
        break;
      }
    }
    if (!got) missed++;
  }
  return { lags: pairs, missed, yield: pairs.length / Math.max(1, R.length) };
}
const biggest = (dir, re) =>
  fs
    .readdirSync(dir)
    .filter((f) => re.test(f))
    .map((f) => ({ f: path.join(dir, f), s: fs.statSync(path.join(dir, f)).size }))
    .sort((a, b) => b.s - a.s)[0];

const RE = { ankle: /veritysense.*_PPG\.txt$/i, ring: /o2ring.*_PPG\.txt$/i };
console.log(`PAT TO THE PUBLISHED SPEC — ECG R-peak → intersecting-tangent consensus FOOT (${SITE})`);
console.log(`  window [${PHYS_LO}, ${PHYS_HI}] ms, a beat with no foot inside it is REJECTED (never paired to the next cycle)`);
console.log(`  target: literature beat-to-beat SD 7.21 ms (optimised) … 15.4 ms (worst traditional); repo's own prior run 18.68 ms\n`);
console.log('  night        R-peaks   feet   paired  yield  |  PAT med   SD    IQR   | feet via relSec');
console.log('  ' + '-'.repeat(88));

/* ONE WALK, AND THE WALK IS THE POPULATION. The two filters that used to sit in one `.filter()`
   are DIFFERENT KINDS of statement: `NIGHT_RE` is the shared NIGHT RULE, so it goes to
   `snapshotNights`, which measures it over the same listing and names every night-shaped name it
   refused — folded into the filter it dropped a refused night in silence. `--night` is a
   SELECTION over that offer and stays here, named by the count of nights it leaves unread. Row
   2026-10-25-a-hard-coded-year-rule-refuses-a-night-and-the-verdict-reads-eligible-one. */
const popBefore = snapshotNights(DIR, { re: NIGHT_RE });
const nights = popBefore.nights.filter((d) => (!ONLY || d === ONLY) && fs.statSync(path.join(DIR, d)).isDirectory());
const covered = [];
const ALL = [];
/* One stamp per SCORED night, so the pooled line counts the same streams the table above lists. */
const polStamps = [];
const pickStamps = [];
/* ∅ EVERY SCORED NIGHT'S RATE PAIR, NOT THE LAST ONE. `anyFs` held one object that each night
   overwrote, so the sampling term below was priced at the LAST scored night's two rates and the
   dead fallbacks `|| 130` / `|| 176` would have hidden an absent rate behind a constant. The set
   below carries every pair, and an absent rate stays null and refuses the term. Shrike 482 extra. */
const fsPairs = [];
/* THE WITHIN-NIGHT SCATTER, PER NIGHT. The literature value is a beat-to-beat SD INSIDE one
   recording, so the budget cannot hold it against a pool that also carries each night's own mean
   PAT. Shrike 482 extra. */
const perNight = [];
/* A SWALLOWED EXTRACTOR ERROR IS NAMED, NOT DISCARDED. Shrike 482.3. */
const extractorErrs = [];
for (const n of nights) {
  const dir = path.join(DIR, n);
  const eF = biggest(dir, /Polar_H10_.*_ECG\.txt$/i),
    pF = biggest(dir, RE[SITE]);
  if (!eF || !pF) {
    console.log(`  ${n}  ⊘ missing a stream`);
    continue;
  }
  let E = null,
    P = null,
    eErr = null,
    pErr = null;
  try {
    E = ecgRpeakTimes(fs.readFileSync(eF.f, 'utf8'), runsOf(eF.f, 'ECG'));
  } catch (e) {
    eErr = (e && e.message) || String(e);
  }
  try {
    P = ppgFootTimes(fs.readFileSync(pF.f, 'utf8'), runsOf(pF.f, 'PPG'), { pinnedFromRecompute: FROM_RECOMPUTE });
  } catch (e) {
    pErr = (e && e.message) || String(e);
  }
  if (!E || !P) {
    /* The two ways to lose an extractor read differently: a THROW names a broken path, and a null
       return names a file the extractor read and refused. Print both, and keep the message. */
    const why = [eErr ? 'ECG threw: ' + eErr.slice(0, 90) : E ? null : 'ECG gave no answer', pErr ? 'PPG threw: ' + pErr.slice(0, 90) : P ? null : 'PPG gave no answer'].filter(Boolean).join(' · ');
    console.log(`  ${n}  ⊘ extractor failed — ${why}`);
    extractorErrs.push({ night: n, ecg: eErr, ppg: pErr });
    continue;
  }
  fsPairs.push({ night: n, ecg: Number.isFinite(E.fs) ? E.fs : null, ppg: Number.isFinite(P.fs) ? P.fs : null });
  const c = coupleRtoFoot(E.times, P.times, PHYS_LO, PHYS_HI);
  if (c.lags.length < 200) {
    console.log(`  ${n}  ⊘ only ${c.lags.length} pairs in the window`);
    continue;
  }
  console.log(
    `  ${n}  ${String(E.n).padStart(7)} ${String(P.n).padStart(6)} ${String(c.lags.length).padStart(8)}  ${(100 * c.yield).toFixed(0).padStart(4)}%  | ` +
      `${med(c.lags).toFixed(0).padStart(6)}ms ${sd(c.lags).toFixed(1).padStart(6)} ${iqr(c.lags).toFixed(0).padStart(5)}   | ${P.feetViaRelSec}/${P.n}` +
      (P.pinnedSource
        ? `  pinned ${P.droppedAllPinned}+${P.partialPinned} (${P.pinnedSource})`
        : P.wouldDropAllPinned != null
          ? `  would pin ${P.wouldDropAllPinned}+${P.wouldPartialPinned} (unconfirmed recompute, none refused)`
          : '  pinned spans unsized')
  );
  ALL.push(...c.lags);
  perNight.push({ night: n, n: c.lags.length, sd: sd(c.lags) });
  /* ROWS, NOT NAMES: `notANight` keys on `row.night` and refuses a bare name (board #4054). */
  covered.push({ night: n, ok: true });
  polStamps.push(P.polarity);
  pickStamps.push(P.refpick);
}
console.log('  ' + '-'.repeat(88));
/* THE POPULATION, REPORTED BEFORE THE EARLY EXIT — a run that measures nothing still walked a root,
   and the status labels MOVEMENT of the night population, never coverage. */
const population = populationVerdict(popBefore, snapshotNights(DIR, { re: NIGHT_RE }), {
  tool: 'tools/pat-literature-spec.mjs',
  evidence: ['tools/pat-literature-spec.mjs']
});
const unscored = notANight({ n: nights.length, nights }, covered);
/* THE IDENTITY BINDS THE PRINTED FIGURE TO THE ARITHMETIC (board #4088). */
coverageIdentity({ n: nights.length, nights }, covered, unscored, { printedScored: covered.length });
console.log(
  `\n  population: ${popBefore.n} offered under ${DIR} · ${nights.length} selected · ${covered.length} scored · movement ${population.status}${ONLY ? ` · --night left ${popBefore.n - nights.length} offered night(s) unread` : ''}${population.reason ? ' — ' + population.reason : ''}`
);
const rl = ruleLine(population);
if (rl) console.log('  ' + rl);
console.log(dissentTallyLine(polStamps));
console.log(refpickTallyLine(pickStamps));
console.log(`  selected but not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
console.log('POPULATION ' + JSON.stringify(population));
const validity = validityLine(VALIDITY);
if (validity) console.log('  ' + validity);
if (!ALL.length) {
  /* ⏱ A RUN THAT SCORED NOTHING COULD NOT LOOK, AND THAT IS NOT A PASS. This exited 0, so a
     broken realm, an empty root and a clean corpus all read the same to a caller. §4c: a step that
     examined nothing exits 2 and says what it could not examine. Shrike 482.3. */
  console.log(`\n  ⏱ UNEXAMINED — nothing measured: ${nights.length} night(s) selected, 0 scored.`);
  if (extractorErrs.length) {
    console.log(`    ${extractorErrs.length} night(s) lost an extractor:`);
    for (const e of extractorErrs) console.log(`      ${e.night}  ECG ${e.ecg || 'no throw'} · PPG ${e.ppg || 'no throw'}`);
  }
  process.exit(2);
}
if (extractorErrs.length) console.log(`  extractor lost ${extractorErrs.length} of ${nights.length} selected night(s) — named in the table above`);

const Sall = sd(ALL);
/* ∅ THE STATISTIC THE LITERATURE REPORTS IS A WITHIN-NIGHT SD. `sd(ALL)` pools every lag of every
   night, so it also carries the spread of the nights' own mean PATs, which the table above prints
   per night. Held against a within-night published figure, that inflation lands in UNEXPLAINED and
   reads as a defect of the instrument. The budget takes the pooled WITHIN-night SD below; the
   across-night figure stays printed, and says what it is. Shrike 482 extra. */
const dfSum = perNight.reduce((t, r) => t + (Number.isFinite(r.sd) ? r.n - 1 : 0), 0);
const S = dfSum > 0 ? Math.sqrt(perNight.reduce((t, r) => t + (Number.isFinite(r.sd) ? (r.n - 1) * r.sd * r.sd : 0), 0) / dfSum) : NaN;
console.log(`\n  CORPUS — ${ALL.length} paired beats · PAT median ${med(ALL).toFixed(0)} ms · IQR ${iqr(ALL).toFixed(0)} ms`);
console.log(`    SD within night (pooled over ${perNight.length} night(s), the published statistic) : ${Number.isFinite(S) ? S.toFixed(1) + ' ms' : '— (no night holds two pairs)'}`);
console.log(`    SD across the pool (carries the between-night spread of the medians)      : ${Sall.toFixed(1)} ms`);

/* ══ THE ERROR BUDGET — work backwards from what the number SHOULD be ══
   ∅ THE IDENTITY IS CHECKED ON BOTH SIDES. `unexp` used to read `S > known ? … : 0`, so a measured
   SD BELOW the known floor — which FALSIFIES the identity, because the known terms then claim more
   scatter than the data holds — became 0 and printed as "Budget CLOSES … hardware-limited", with
   "0 % of the measured SD" for a clamp rather than a measurement. The under-run is now its own
   answer, with its own name, and the residual it cannot compute is null. Shrike 482.2. */
const ratePairs = fsPairs.filter((r) => r.ecg != null && r.ppg != null);
const rateless = fsPairs.filter((r) => r.ecg == null || r.ppg == null);
const B = budgetAnswer(S, ratePairs);
console.log(`\n  ERROR BUDGET   sigma_measured² = sampling² + respiratory² + fiducial² + UNEXPLAINED²`);
if (!B.ok) {
  /* ∅ A TERM WITH NO MEASUREMENT REFUSES THE BUDGET RATHER THAN DEFAULTING. */
  console.log(`    ⊘ the budget is not computed: ${B.reason}`);
  process.exitCode = budgetExit(B);
  if (rateless.length) console.log(`      ${rateless.length} scored night(s) reported a rate as absent: ${rateless.map((r) => r.night).join(', ')}`);
} else {
  const rateSet = [...new Set(ratePairs.map((r) => `${r.ecg}/${r.ppg} Hz`))];
  const { sSampLo, sSampHi, knownLo, knownHi, lo, hi } = B;
  const pct = (L) => (L.unexp == null ? '—' : ((100 * L.unexp) / S).toFixed(0) + '%');
  console.log(`    sampling      ${rateSet.join(' · ')}  ⇒ ${sSampLo.toFixed(2)}–${sSampHi.toFixed(2)} ms over ${ratePairs.length} scored night(s)`);
  console.log(`    respiratory   ${SIGMA_RESP_MS.toFixed(2)} ms  (3.44–5.12 published, irreducible physiology)`);
  console.log(`    fiducial      ${SIGMA_FID_LO_MS.toFixed(2)}–${SIGMA_FID_HI_MS.toFixed(2)} ms  (${SIGMA_FID_SOURCE}; the 3-LED consensus is at most one LED's jitter)`);
  console.log(`    ── known total (quadrature) : ${knownLo.toFixed(2)}–${knownHi.toFixed(2)} ms`);
  console.log(`    ── MEASURED (within night)  : ${S.toFixed(2)} ms`);
  console.log(`    ── UNEXPLAINED              : ${lo.unexp == null ? '—' : lo.unexp.toFixed(2)}–${hi.unexp == null ? '—' : hi.unexp.toFixed(2)} ms   (${pct(lo)}–${pct(hi)} of the measured SD)`);
  if (lo.over && hi.over) {
    console.log(
      `\n    ⊘ The budget is OVER-SUBSCRIBED at both ends. The known terms claim ${knownLo.toFixed(2)}–${knownHi.toFixed(2)} ms of` +
        `\n    scatter and the data holds ${S.toFixed(2)} ms, short by ${hi.excess.toFixed(2)}–${lo.excess.toFixed(2)} ms. The identity is not closed:` +
        `\n    one known term is too large for this corpus, and the fiducial bound is the first to check.`
    );
  } else if (!B.decided) {
    console.log(
      `\n    ⊘ The budget does not decide. At the ${SIGMA_FID_HI_MS.toFixed(2)} ms end of the measured fiducial bound it reads` +
        `\n    "${B.labelLo}", and at the ${SIGMA_FID_LO_MS.toFixed(2)} ms end it reads "${B.labelHi}". A narrower fiducial measurement` +
        `\n    is what would settle it; no single printed conclusion is earned here.`
    );
  } else if (B.labelHi === 'closes') {
    console.log(`\n    Budget CLOSES at both ends of the fiducial bound. Nothing material is being lost — this is hardware-limited.`);
  } else if (B.labelHi === 'one-term') {
    console.log(
      `\n    ONE term dominates at both ends (${lo.unexp.toFixed(0)}–${hi.unexp.toFixed(0)} ms vs ${knownLo.toFixed(0)}–${knownHi.toFixed(0)} ms known). A single mechanism is worth hunting.`
    );
  } else {
    console.log(`\n    Residual is comparable to the known terms at both ends — consistent with SEVERAL small unrelated\n    errors rather than one culprit. No single fix will close this.`);
  }
  if (rateless.length) console.log(`    note: ${rateless.length} scored night(s) reported a rate as absent and are outside the sampling term: ${rateless.map((r) => r.night).join(', ')}`);
}
