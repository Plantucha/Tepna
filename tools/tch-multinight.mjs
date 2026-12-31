#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * tch-multinight.mjs — multi-night three-cornered-hat A/B harness
 *   (classic reference-free σ  vs  per-night motion-derived ρ)
 *
 * WHY — INTEGRATOR-THREE-CORNERED-HAT-FOLLOWUPS-III §1 asks for a DISTRIBUTION +
 * reference-anchored MAGNITUDE check across MANY trio nights. The single real
 * 2026-07-06 rescue (docs/INTEGRATOR-TCH-REALDATA-VALIDATION-2026-07-06.md §6:
 * OxyDex σ 0.03 → 1.02 bpm under a measured co-motion ρ=0.655) was run ad-hoc on
 * user-provided files that never entered the repo (privacy posture). This turns
 * that ad-hoc run into a REPEATABLE, COMMITTED artifact:
 *
 *   1. The default run (no `--dir`) — a deterministic SYNTHETIC multi-night corpus with KNOWN
 *      planted per-device σ and a known co-motion structure, spanning the
 *      positive-variance and quiet-order regimes. Because truth is known this is a
 *      STRONGER magnitude check than one real night: it asserts the estimator
 *      recovers the planted σ, names the right culprit every night, and that the
 *      per-night motion-ρ RESCUES the quiet-order nights (classic leaves the quiet
 *      sensor at a pathological ≈0) — the §6 mechanism as a known-answer.
 *   2. `--dir <path>` — the drop-in path: point it at a folder of real per-night
 *      trio node-export triples (the §6 input contract) and it produces the real
 *      distribution + magnitude table via the SAME code path.
 *
 * FAITHFULNESS — runs the SHIPPED `IntegratorTCH.threeCorneredHat` kernel (v1.2.0,
 * integrator-tch.js) and mirrors the shipped `_tchRhoFromMotion` aggregation from
 * integrator-dsp.js (mean of the POSITIVE pairwise motion correlations, clamped to
 * [0, 0.9]) so the classic-vs-ρ A/B matches what fuseHRVConsensus does end-to-end.
 *
 * DETERMINISTIC — seeded LCG (mulberry32 + Box–Muller), no Date.now / Math.random,
 * so the self-test known-answers are stable across runs and machines.
 *
 * USAGE
 *   node tools/tch-multinight.mjs                   # known-answer synthetic corpus: no `--dir` (CI-safe)
 *   node tools/tch-multinight.mjs --dir uploads/trio # real nights, one subdir/night
 *   node tools/tch-multinight.mjs --json             # machine-readable rows
 * ════════════════════════════════════════════════════════════════════════ */

import { readFileSync, existsSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { printVerdict, undeclaredVerdict, verdictSample } from './verdict-undeclared.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { populationVerdict, snapshotNights, ruleLine, digestNights, NIGHT_RE } from './corpus-scope-core.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const require = createRequire(import.meta.url);
const TCH = require(join(ROOT, 'integrator-tch.js'));
/* One code version — whether the mix of code versions moves a multi-night median. See tools/tch-corpus.js:
   this harness reported a PpgDex σ of 2.71 and later 3.44 over corpora that mixed two producing-code
   versions, and nothing in the output said so. */
const TchCorpus = require(join(ROOT, 'tools', 'tch-corpus.js'));

/* ── deterministic seeded normals (same generator family as tests/tch-selftest) ── */
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normals(seed, n) {
  const r = mulberry32(seed),
    o = [];
  for (let i = 0; i < n; i += 2) {
    const u1 = Math.max(r(), 1e-12),
      u2 = r();
    const m = Math.sqrt(-2 * Math.log(u1));
    o.push(m * Math.cos(2 * Math.PI * u2));
    o.push(m * Math.sin(2 * Math.PI * u2));
  }
  return o.slice(0, n);
}

/* ── faithful mirror of integrator-dsp.js `_tchRhoFromMotion` (§1) ───────────
   ρ = clamp( Σr²/Σr over node-pairs of r = max(pearson(motion_i, motion_j), 0), 0, 0.9 )
   — the coupled-pair-weighted aggregate (FU-IV §1); see integrator-dsp.js for why not mean or max.
   Needs ≥2 motion-bearing nodes; null → classic solve. Uses the SHIPPED
   IntegratorTCH.pearson so the correlation is computed identically to the gate. */
function rhoFromMotion(motions) {
  const present = motions.filter((m) => Array.isArray(m) && m.some((v) => v != null && isFinite(v)));
  if (present.length < 2) return null;
  const rs = [],
    ns = [];
  for (let i = 0; i < present.length; i++)
    for (let j = i + 1; j < present.length; j++) {
      const r = TCH.pearson(present[i], present[j]);
      if (r == null) continue;
      rs.push(r);
      // overlap behind that pair — mirrors integrator-dsp.js `_tchRhoFromMotion` (FU-IV FOLLOWUPS §4)
      let nOv = 0;
      for (let k = 0; k < present[i].length; k++) {
        const a = present[i][k],
          b = present[j][k];
        if (a != null && b != null && isFinite(a) && isFinite(b)) nOv++;
      }
      ns.push(nOv);
    }
  if (!rs.length) return null;
  const pos = rs.map((r) => Math.max(r, 0));
  const denom = pos.reduce((a, b) => a + b, 0);
  const mean = denom / pos.length;
  // COUPLED-PAIR-WEIGHTED — mirrors integrator-dsp.js `_tchRhoFromMotion`, which carries the reasoning
  // and the measured mean/weighted/max comparison. Keep the two in step.
  const weighted = denom > 0 ? pos.reduce((a, b) => a + b * b, 0) / denom : 0;
  const rho = Math.max(0, Math.min(0.9, weighted));
  return {
    value: +rho.toFixed(3),
    meanPairR: +mean.toFixed(3),
    weightedPairR: +weighted.toFixed(3),
    nMotionNodes: present.length,
    nPairs: rs.length,
    nOverlapMin: ns.length ? Math.min(...ns) : null,
    nOverlapMax: ns.length ? Math.max(...ns) : null
  };
}

/* ── run one night's A/B: classic (no ρ) vs per-night motion-ρ ──────────────
   night = { label, series:{ECGDex,PpgDex,OxyDex:[{tMin,v}]}, motion:{node:[…]},
             truth?:{node:σ} }. Returns a comparison row. */
function runNight(night, labels) {
  const [LA, LB, LC] = labels;
  const al = TCH.alignTriplet(night.series[LA], night.series[LB], night.series[LC], { key: 'tMin', val: 'v' });
  const base = {
    label: night.label,
    n: al.keys.length,
    marker: night.marker,
    code: night.code,
    // The hat is only a THREE-cornered hat if all three corners are timed; see loadNight.
    method: night.pseudo ? 'pseudo-three-cornered-hat' : 'three-cornered-hat',
    evidence: night.pseudo ? 'heuristic' : null,
    axisProvenance: night.prov,
    windowReason: night.windowReason || null
  };
  /* BEFORE the overlap verdict — an incomplete night has no overlap to report, and saying so in
     overlap's words sends the reader to the wrong place (see classifyCompleteness). */
  const cornersPresent = labels.filter((l) => Array.isArray(night.series[l]) && night.series[l].length > 0);
  /* BEFORE completeness: was this ever a night? An incomplete night is a night this fold failed; a
     `logs/` directory is not, and saying either in the other's words sends the reader to a fold that
     never existed (see classifyNightShape). */
  const notANight = classifyNightShape(night.label, cornersPresent);
  if (notANight) return { ...base, ok: false, notANight: true, reason: notANight };
  const incomplete = classifyCompleteness(cornersPresent, labels, night.hasStamp !== false);
  if (incomplete) return { ...base, ok: false, incomplete: true, reason: incomplete };
  if (al.keys.length < 12) return { ...base, ok: false, reason: 'overlap ' + al.keys.length + ' < 12' };

  // align motion onto the SAME shared epoch keys the HR triplet resolved on
  const motionAligned = labels.map((lab) => {
    const src = night.motion && night.motion[lab];
    if (!Array.isArray(src)) return null;
    const map = new Map(src.map((o) => [o.tMin, o.v]));
    const v = al.keys.map((k) => (map.has(k) ? map.get(k) : null));
    return v.some((x) => x != null) ? v : null;
  });
  const rho = rhoFromMotion(motionAligned);

  const classic = TCH.threeCorneredHat(al.A, al.B, al.C, { labels, minN: 12 });
  const opts = { labels, minN: 12 };
  if (rho && rho.value > 0) opts.rho = rho.value;
  const withRho = TCH.threeCorneredHat(al.A, al.B, al.C, opts);

  return {
    ...base,
    ok: true,
    rho: rho ? rho.value : null,
    rhoMeanR: rho ? rho.meanPairR : null,
    // FU-IV §1: the aggregation only has something to aggregate when nPairs > 1. On the trio
    // corpus it is 1 on every night (ECGDex exports no motion series), so mean/max/any weighted
    // mean are the SAME number — printed so that stays visible rather than assumed.
    rhoNPairs: rho ? rho.nPairs : null,
    rhoNOvMin: rho ? rho.nOverlapMin : null,
    rhoNOvMax: rho ? rho.nOverlapMax : null,
    rhoNodes: rho ? rho.nMotionNodes : null,
    extRejected: !!withRho.externalRhoRejected,
    classic,
    withRho,
    truth: night.truth || null,
    // per-node σ for the corner that is quietest / smoothed under the quiet-order regime
    sigmaClassic: sigmaMap(classic),
    sigmaRho: sigmaMap(withRho)
  };
}
function sigmaMap(r) {
  if (!r || !r.ok || !r.sigma) return null;
  const o = {};
  Object.keys(r.sigma).forEach((k) => {
    o[k] = +r.sigma[k].toFixed(3);
  });
  return o;
}

/* ════════════════════════════════════════════════════════════════════════
 * SYNTHETIC multi-night corpus (known-answer)
 * ──────────────────────────────────────────────────────────────────────── */
const LABELS = ['ECGDex', 'PpgDex', 'OxyDex']; // H10-ECG · Verity-PPG · O2Ring/Oxy
const TOOL = 'tools/tch-multinight.mjs';

/* One night — a PLANTED-CORRELATION FACTOR MODEL (bpm, per 30-s epoch).
 * Each device's deviation from the latent truth L is
 *     e_i = s_i · ( √g_i·Zg  +  √q_i·Zq  +  √(1−g_i−q_i)·Z_i )
 * with independent standard normals Zg (global shared driver), Zq (an EXTRA driver
 * shared by H10 & Oxy only — the quiet-order coupling), and per-device Z_i. By
 * construction Var(e_i)=s_i² EXACTLY (loadings sum to 1) and the pairwise error
 * correlations are a KNOWN matrix:
 *     corr(H10,Oxy)=√(gH·gO)+√(qH·qO)   corr(·,PPG)=√(g_·gP)   (PPG carries no Zq)
 * so obs_i = L + e_i is the exact TCH correlated model  V_ij=s_i²+s_j²−2ρ_ij s_i s_j.
 * The motion index is a PROXY tied to the SAME shared drivers (+ its own noise), so
 * its pairwise correlation lands near the mean common-mode ρ — exactly what
 * `_tchRhoFromMotion` estimates. quiet-order nights load Zq heavily on H10 & Oxy
 * (corr → ~0.9, both small σ) so classic drives the quieter corner pathological. */
function synthNight(spec) {
  const N = spec.n || 120,
    seed = spec.seed;
  const L = (() => {
    const w = normals(seed, N),
      v = [];
    let acc = 58;
    for (let i = 0; i < N; i++) {
      acc += w[i] * 0.6;
      v.push(acc);
    }
    return v;
  })();
  const Zg = normals(seed + 1, N),
    Zq = normals(seed + 2, N); // shared drivers
  const Z = { ECGDex: normals(seed + 11, N), PpgDex: normals(seed + 22, N), OxyDex: normals(seed + 33, N) };
  const mNoise = { ECGDex: normals(seed + 44, N), PpgDex: normals(seed + 55, N), OxyDex: normals(seed + 66, N) };
  const s = spec.sigma,
    ld = spec.load,
    mScale = spec.motionScale || 1.4,
    mNz = spec.motionNoise || 0.5;

  const series = {},
    motion = {};
  for (const lab of LABELS) {
    const g = ld[lab].g,
      q = ld[lab].q,
      indep = Math.max(0, 1 - g - q);
    series[lab] = [];
    motion[lab] = [];
    for (let i = 0; i < N; i++) {
      const shared = Math.sqrt(g) * Zg[i] + Math.sqrt(q) * Zq[i]; // common-mode driver mix
      const e = s[lab] * (shared + Math.sqrt(indep) * Z[lab][i]); // Var = s² exactly
      series[lab].push({ tMin: i * 0.5, v: L[i] + e });
      // motion index: same shared drivers (physical premise: motion drives shared error) + noise, ≥0
      motion[lab].push({ tMin: i * 0.5, v: Math.abs(mScale * shared + mNz * mNoise[lab][i]) });
    }
  }
  return { label: spec.label, series, motion, truth: { ...s }, regime: spec.regime };
}

/* The corpus: a distribution across regimes. Verity (PpgDex) is always the loudest
 * (the real-corpus finding: median σ̂ ≈ 2.8 bpm — the trustworthy culprit). Loadings:
 *   positive-variance → a single modest global ρ≈0.4 (all pairs), classic mildly
 *     under-estimates, motion-ρ un-biases σ upward toward planted.
 *   quiet-order → H10 & Oxy heavily co-loaded on Zq (corr≈0.9) with tiny σ, PPG loud
 *     and mostly independent → classic drives the quiet corner pathological; the
 *     per-night motion-ρ RESCUES it (the §6 mechanism, as a known-answer). */
function synthCorpus() {
  // positive-variance: a single modest global ρ≈0.40 (all pairs equal), σ well-separated
  const PV = { ECGDex: { g: 0.4, q: 0 }, PpgDex: { g: 0.4, q: 0 }, OxyDex: { g: 0.4, q: 0 } };
  // quiet-order: a strong global ρ≈0.60 with OxyDex the SMALLEST-σ corner (the smoothed
  // O2Ring pulse of §6) → classic drives OxyDex σ pathological; a matching motion-ρ rescues it.
  const QO = { ECGDex: { g: 0.6, q: 0 }, PpgDex: { g: 0.6, q: 0 }, OxyDex: { g: 0.6, q: 0 } };
  const specs = [
    { label: 'PV-1', seed: 101, regime: 'positive', load: PV, sigma: { ECGDex: 0.9, PpgDex: 2.8, OxyDex: 1.4 } },
    { label: 'PV-2', seed: 202, regime: 'positive', load: PV, sigma: { ECGDex: 1.0, PpgDex: 3.2, OxyDex: 1.6 } },
    { label: 'PV-3', seed: 303, regime: 'positive', load: PV, sigma: { ECGDex: 0.8, PpgDex: 2.4, OxyDex: 1.2 } },
    { label: 'QO-1', seed: 404, regime: 'quiet-order', load: QO, sigma: { ECGDex: 1.0, PpgDex: 2.9, OxyDex: 0.5 } },
    { label: 'QO-2', seed: 505, regime: 'quiet-order', load: QO, sigma: { ECGDex: 1.1, PpgDex: 3.4, OxyDex: 0.5 } },
    { label: 'QO-3', seed: 606, regime: 'quiet-order', load: QO, sigma: { ECGDex: 0.9, PpgDex: 2.6, OxyDex: 0.45 } }
  ];
  return specs.map(synthNight);
}

/* ════════════════════════════════════════════════════════════════════════
 * REAL-NIGHT ingest — one subdirectory per night, three node-export JSONs.
 * Contract (the §6 inputs): a node export carries `timeseries.epochs[]` with
 * per-epoch `hr` and (for the motion-ρ) `motionIndex`, plus a floating `tMs`.
 * Node identity is read from schema.node / the filename (ECGDex/PpgDex/OxyDex).
 * ──────────────────────────────────────────────────────────────────────── */
/* ⚠️ AN INCOMPLETE NIGHT IS NOT AN OVERLAP FAILURE, and before this it reported as one.
   A `trio-batch` fold child that dies on a V8 heap-limit abort leaves the exports it had already
   written in the night directory and no `.trio-stamp` (the stamp is written only at 3/3). This tool
   is the consumer that lists such a directory — `readdirSync` + every `*.json` — and it never read
   the stamp, so a 2-of-3 night fell through to `alignTriplet`, produced an empty intersection, and
   was reported as `overlap 0 < 12`.

   Measured 2026-09-12 on a planted 2-of-3 directory: exactly that string. It is the SAME string a
   genuine three-corner night with no epoch overlap produces — one name, two causes, and the one a
   reader would chase (epoch alignment) is not the one that happened (a fold that aborted).

   Residue `2026-09-07-partial-exports-survive-child-abort`. The row proposed writer-side remedies
   (temp name + rename, or a `.partial` marker) and blocked on "no such consumer has been shown to
   exist". One does, and the protection it needs is already ON DISK: the fold's own stamp. So the fix
   is that the reader USES it, not that the writer drops a second marker.

   PURE so `--selftest` can pin it without a filesystem — the tool's real `--dir` path needs the
   gitignored corpus, which is how the `prov` ReferenceError above reached main. */
function classifyCompleteness(cornersPresent, labels, hasStamp) {
  const missing = labels.filter((l) => cornersPresent.indexOf(l) < 0);
  if (!missing.length) return null;
  return (
    'incomplete night — ' +
    (cornersPresent.length ? cornersPresent.join('+') : 'no') +
    ' corner(s) present, missing ' +
    missing.join('+') +
    (hasStamp ? '' : ' · no .trio-stamp in this directory, so the fold did not complete')
  );
}

/* ⚠️ A DIRECTORY UNDER THE ROOT IS NOT A NIGHT BECAUSE IT SITS THERE. This tool's walk declares
   `{ re: /./ }` — ANY subdirectory — so a `logs/`, a `.cache/` or a half-copied folder reaches
   `runNight` beside the real nights. Measured 2026-10-21 on a planted root: `.cache` and `logs` each
   printed `incomplete night — no corner(s) present … no .trio-stamp in this directory, so the fold
   did not complete`, the heading named all three EXCLUDED nights in one list, and the verdict object
   published `eligible: 5` over a root holding three nights. Every one of those sentences blames a
   fold that never ran, and the one directory that really WAS an aborted fold hid among them —
   `classifyCompleteness`'s own one-name-two-causes defect, one level up.
   Residue `2026-10-21-the-multinight-tool-counts-any-directory-as-a-night`.

   🔴 IT REFUSES NOTHING BY NAME ALONE. The wide walk is deliberate: a hand-made or planted root
   labels its nights `PV-1`, `QO-2`, and this tool's own known-answer corpus is exactly that. With the
   name test alone the six synthetic nights all read as non-nights, and the selftest did not go red so
   much as go QUIET: 7 checks failed and the count fell from 57 to 33, because the per-night loop
   `continue`s past an unsolved row and 24 assertions simply stopped being evaluated (measured
   2026-10-21, `26/33 passed` — the §4b family, a pass reported about something never examined). So the two pieces of evidence bind together — a name that is not
   night-shaped AND not one corner on disk. A night-shaped name with no corner stays an INCOMPLETE
   night, because a fold that aborted before its first write is a night this tool failed to estimate,
   and the stamp sentence is true of it.

   PURE, like its sibling, so `--selftest` pins it with no filesystem. */
function classifyNightShape(label, cornersPresent) {
  if (NIGHT_RE.test(label)) return null;
  if (cornersPresent.length) return null;
  return 'not a night — the name is not YYYY-MM-DD and no node export is here, so no fold ever ran in this directory';
}

/* THE SCORED SET IS THE POPULATION THE VERDICT REPORTS. The walk cannot know that a directory holds
   no night — only the read can — so the snapshot comes back wide and the content narrows it here,
   by NAME, with the dropped names kept rather than counted. `rule` stays the walk's own account of
   its rule, and `admittedNonNight` keeps the non-night names this run really did score. What came
   out is printed by `distributionHeading`, on the same line as the number it changes. */
/* ⚠️ NARROWING THE SNAPSHOT NARROWS ITS OWN ACCOUNT OF ITS RULE. `ruleLine` renders
   `admittedNonNight` as `non-night names it counted as nights`, and once the read has removed them
   that list is empty — true of the scored set, and indistinguishable from a root that held no stray
   directory at all. That is the very reading `ruleLine` exists to prevent, pointing the other way,
   so the tool states the gap between the listing and the scored set in its own words. */
function notNightLine(notNights) {
  const names = [...notNights].sort();
  if (!names.length) return null;
  return '  not nights: ' + names.join(', ') + ' — the walk admitted each as a night and the read removed it: no night-shaped name and no node export';
}

function scoredSnapshot(snap, notNights) {
  if (!snap.ok || !notNights.size) return snap;
  const nights = (snap.nights || []).filter((x) => !notNights.has(x));
  return { ...snap, n: nights.length, nights, digest: digestNights(nights), admittedNonNight: (snap.admittedNonNight || []).filter((x) => !notNights.has(x)) };
}

/* The fold's code digest, from its completion stamp. `null` when there is no stamp, when the stamp does
   not parse, or when it carries no digest: TchCorpus then puts the night in an unrecorded cohort. */
function foldCodeOf(dir) {
  try {
    const d = JSON.parse(readFileSync(join(dir, '.trio-stamp'), 'utf8')).codeDigest;
    return typeof d === 'string' && d ? d : null;
  } catch {
    return null;
  }
}

/* The corpus split over the rows a run scored, so the report and `--selftest` use one wiring. */
function splitOf(rows, solvedSet) {
  return TchCorpus.cohortSplit(rows.map((x) => ({ night: x.label, marker: x.marker, code: x.code, solved: solvedSet.has(x.label) })));
}

function readNightDir(dir) {
  const files = readdirSync(dir).filter((f) => /\.json$/i.test(f));
  const epochsOf = {},
    series = {},
    motion = {},
    /* Per-corner axis provenance AND the pseudo-TCH flag. Both were used at the bottom of this
       loop and returned at the end WITHOUT ever being declared (#1418), so `--dir` threw
       `ReferenceError: prov is not defined` on its first real night — the tool's entire
       real-data path. `--selftest` never calls readNightDir, and `--dir` needs the gitignored
       corpus, so no gate in this repo could see it. */
    prov = {};
  /* The producing-code marker, read off the export rather than remembered. `quality.timingSource` is
     the field the host-axis work added, so its absence FROM A PPGDEX EXPORT dates a night to before
     that change — which is exactly the cohort split that made two published σ medians incomparable.
     Tri-state (TchCorpus.cohortOf's contract): a night with NO PpgDex export at all keeps `marker`
     undefined — no cohort, because absence of the wearable is not old-code evidence (the 2026-09-01
     refold's 46 early no-wearable nights read as pre-host-axis under the old two-state rule and
     raised a false MIXED banner over a single-generation corpus). A PpgDex export WITHOUT the field
     sets null — the genuine old-code signature. */
  let marker;
  let pseudo = false;
  for (const f of files) {
    let j;
    try {
      j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch {
      continue;
    }
    const node = nodeOf(j, f);
    if (!node || !LABELS.includes(node)) continue;
    if (node === 'PpgDex') {
      if (j.quality && j.quality.timingSource !== undefined) marker = j.quality.timingSource;
      else if (marker === undefined) marker = null;
    }
    /* PER-CORNER AXIS PROVENANCE, for every corner — not just the one that publishes it (2026-08-17).
       `marker` above is a COHORT LABEL read from PpgDex alone; it refuses nothing and says nothing
       about the other two. TCH needs the three errors uncorrelated, and a corner whose exported axis
       is `index × nominal_rate` has zero apparent instability by construction while its real error
       reappears as ≈ δ·dHR/dt — a function of the COMMON signal. So the run has to say which corners
       declared per-sample device timing and which did not, or the σ table reads as if all three did.
       POSITIVE declaration only: `device`/`device+host` count, `host` (drawn) and absent do not.
       OxyDex publishes no `quality` block at all, so today it always reads absent — which is the
       honest answer, and it upgrades itself if that changes. */
    const _ts = (j.quality && j.quality.timingSource) || j.timingSource || null;
    prov[node] = _ts;
    if (_ts !== 'device' && _ts !== 'device+host') pseudo = true;
    const eps = (j.timeseries && j.timeseries.epochs) || (j.series && j.series.epochs) || [];
    epochsOf[node] = { eps, span: computeSpanOf(j), lost: TCH.windowLostInScrub(j) };
  }
  /* ONE GRID FOR THE LEGS PRESENT (EDGE-SETTLE-FLOOR-2026-10-18 §4.2), by the Integrator's own rule.
     A leg folded before the settle floor states no computed span. The night then has no common window
     and keeps the key it always had. */
  const present = Object.keys(epochsOf);
  const spans = present.map((n) => epochsOf[n].span);
  const win = TCH.commonWindow(spans);
  const windowReason = present.length
    ? TCH.commonWindowReason(
        spans,
        present.map((n) => epochsOf[n].lost)
      )
    : null;
  for (const node of present) {
    const hr = [],
      mo = [];
    const eps = win ? TCH.onCommonGrid(epochsOf[node].eps, win).pts : epochsOf[node].eps;
    for (const e of eps) {
      const key = win ? e.gridMin : epKey(e);
      if (key == null) continue;
      if (e.hr != null && isFinite(e.hr)) hr.push({ tMin: key, v: e.hr });
      if (e.motionIndex != null && isFinite(e.motionIndex)) mo.push({ tMin: key, v: e.motionIndex });
    }
    if (hr.length) series[node] = hr;
    if (mo.length) motion[node] = mo;
  }
  /* Read, not inferred: the fold's own completion stamp. `.trio-stamp` is deliberately NOT `*.json`
     (see `trio-batch.mjs`'s STAMP comment) precisely so the glob above cannot see it — which is why
     it has to be asked for by name. */
  return { label: dir.split('/').pop(), series, motion, marker, code: foldCodeOf(dir), prov, pseudo, windowReason, hasStamp: existsSync(join(dir, '.trio-stamp')) };
}
/* THE FILENAME PREFIX DECIDES FIRST, because a SITE export carries its parent's `schema.node`.
   `trio-batch` writes `PpgDexFinger_<night>` and `PpgDexForehead_<night>` beside `PpgDex_<night>`, and
   all three say `schema.node: "PpgDex"`. The schema test alone read the finger as the wrist corner:
   on a night with no Verity export the O2Ring finger stood in as the Verity corner, and on a night
   with both, the finger's `timingSource` set `pseudo` for the run. A `<Label>_` prefix names its
   corner. A prefix that STARTS with a label and goes on is a site export and is no trio corner. A
   name with no such prefix falls back to the schema, as before. */
function nodeOf(j, fname) {
  const tok = /^([A-Za-z]+)_/.exec(
    String(fname || '')
      .split('/')
      .pop()
  );
  if (tok) {
    if (LABELS.includes(tok[1])) return tok[1];
    if (LABELS.some((L) => tok[1].startsWith(L))) return null;
  }
  const s = (j.schema && (j.schema.node || j.node)) || j.node || '';
  for (const L of LABELS) if (String(s).includes(L) || new RegExp(L, 'i').test(fname)) return L;
  return null;
}
/* The settled span and the grid a node computed on, or null on an export that predates the floor. */
export function computeSpanOf(j) {
  const r = (j && j.recording) || {};
  if (!Number.isFinite(r.computeStartMs) || !Number.isFinite(r.computeEndMs)) return null;
  return { startMs: r.computeStartMs, endMs: r.computeEndMs, gridStartMs: r.epochGridStartMs, gridSource: r.epochGridSource };
}
// 5-min epoch key on the floating-ms grid (mirrors integrator-dsp _epKey), tMin fallback
function epKey(e) {
  if (e.tMs != null && isFinite(e.tMs)) return Math.round(e.tMs / 300000) * 5;
  if (e.tMin != null && isFinite(e.tMin)) return e.tMin;
  return null;
}

/* ════════════════════════════════════════════════════════════════════════
 * Reporting + verdict
 * ──────────────────────────────────────────────────────────────────────── */
function median(xs) {
  const a = xs
    .filter((x) => x != null && isFinite(x))
    .slice()
    .sort((p, q) => p - q);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/* ── A MEDIAN WITH NO SPREAD BESIDE IT IS NOT A MEASUREMENT (report 450 A2) ────────────────────
   §F3 cited a 0.73 bpm shift in one of these medians. The per-night values behind a single
   printed median span 2.18 to 3.68 bpm, which is wider than the shift the median was cited for, and
   a reader who meets the median alone cannot see that. The range, the two quartiles and the `n`
   therefore travel with every median this tool publishes.
   ∅ — an empty set gives `null` for every field, never a zero. A zero `min` reads as a night
   whose σ was measured at zero. */
/* ── Σσ² OVER THREE CORNERS, OR NOTHING (report 450 A3) ──────────────────────────
   Module scope, so `--selftest` calls it rather than reaching inside `verify`. A σ of exactly zero is
   a legal value and sums; an ABSENT member nulls the whole sum. */
export function sumVariance(m) {
  if (!m) return null;
  let t = 0;
  for (const L of LABELS) {
    const v = m[L];
    if (v == null || !isFinite(v)) return null;
    t += v * v;
  }
  return t;
}

/* THE EPOCH COLUMN, as a value a leg can read (report 450 A3). */
export function epochCell(row) {
  return row.notANight || row.incomplete ? '  —' : String(row.n).padStart(3);
}

function spreadOf(xs) {
  const r3 = (x) => (x == null ? null : +x.toFixed(3));
  const a = xs
    .filter((x) => x != null && isFinite(x))
    .slice()
    .sort((p, q) => p - q);
  if (!a.length) return { n: 0, min: null, p25: null, p50: null, p75: null, max: null };
  const q = (f) => a[Math.min(a.length - 1, Math.max(0, Math.round(f * (a.length - 1))))];
  return { n: a.length, min: r3(a[0]), p25: r3(q(0.25)), p50: r3(median(a)), p75: r3(q(0.75)), max: r3(a[a.length - 1]) };
}
function spreadLine(s) {
  return s.n ? 'n=' + s.n + ' · ' + fmt(s.min) + '–' + fmt(s.max) + ' (p25 ' + fmt(s.p25) + ' · p75 ' + fmt(s.p75) + ')' : 'n=0 · no night contributed';
}

/* THE DENOMINATOR IS THE PRODUCT, so it is computed here and pinned by `--selftest` rather than
   only formatted inline. Residue `2026-09-12-partial-fold-reads-as-zero-overlap`.

   ⚠️ THE CONTROL IS WHAT MAKES THIS A RULE AND NOT A BLANKET. A night that failed for a REAL reason
   — a genuine `overlap 0 < 12`, a degenerate solve — is a night this tool tried and could not
   estimate, and it MUST keep counting in the denominator: excluding those would flatter the yield,
   which is the same defect in the opposite direction. Only `incomplete` (the fold never produced
   the corners) is excluded, and the count and the night names are printed on the same line as the
   number they change, because a filter the reader cannot see is not an improvement over a wrong
   denominator. */
/** The nights whose legs were compared with no common window, by reason, or '' when there is none (§∅).
    Silence here hid a scrub that deleted the window from every folded night until 2026-12-19. */
export function noWindowLine(rows) {
  const nights = rows.filter((x) => !x.notANight);
  const by = {};
  for (const x of nights) if (x.windowReason) by[x.windowReason] = (by[x.windowReason] ?? 0) + 1;
  const keys = Object.keys(by).sort();
  if (!keys.length) return '';
  return (
    'NO COMMON WINDOW on ' + keys.reduce((a, k) => a + by[k], 0) + ' of ' + nights.length + ' night(s): ' + keys.map((k) => k + ' ' + by[k]).join(', ') + ' — their legs are paired by clock time alone'
  );
}
function distributionHeading(nSolved, rows) {
  /* A DIRECTORY THAT WAS NEVER A NIGHT LEAVES BOTH COUNTS AND ITS OWN CLAUSE. Before this it joined
     the incomplete nights, so `logs` and `.cache` read as folds that never finished and the one
     genuine aborted fold stood in the same list as two directories no fold had touched. The two
     exclusions are different facts about the root, so they are two clauses with two reasons. */
  const notNights = rows.filter((x) => x.notANight);
  const nights = rows.filter((x) => !x.notANight);
  const incomplete = nights.filter((x) => x.incomplete);
  const foldable = nights.length - incomplete.length;
  return (
    'distribution (' +
    nSolved +
    ' estimated / ' +
    foldable +
    ' foldable night(s)' +
    (incomplete.length
      ? ' · ' + incomplete.length + ' incomplete night(s) EXCLUDED from both counts — the fold never finished, so this is not an estimation failure: ' + incomplete.map((x) => x.label).join(', ')
      : '') +
    (notNights.length
      ? ' · ' + notNights.length + ' directory(ies) EXCLUDED as NOT NIGHTS — no night-shaped name and no node export, so no fold ever ran there: ' + notNights.map((x) => x.label).join(', ')
      : '') +
    '):'
  );
}

/* The statistic the verdict object carries — the same medians report() prints, as data. Pure. */
function summarize(rows) {
  const isBoundary = (x) => x.withRho.method === 'correlated' || x.withRho.method === 'classic-clamped';
  const solvedAll = rows.filter((x) => x.ok && x.withRho.ok);
  const solved = solvedAll.filter((x) => !isBoundary(x));
  const culpritSig = solved.map((x) => (x.sigmaRho ? x.sigmaRho[x.withRho.loudest] : null)).filter((v) => v != null);
  const medOf = (f) => {
    const v = solved.map(f).filter((x) => x != null && isFinite(x));
    return v.length ? +median(v).toFixed(3) : null;
  };
  /* THE PUBLISHED OBJECT CARRIES THE SPREAD TOO (report 450 A2), so a reader of the verdict file
     meets the same range the printed report shows. */
  const spreadRows = (f) => spreadOf(solved.map(f));
  const per = {};
  for (const L of LABELS)
    per[L] = {
      classic: medOf((x) => x.sigmaClassic && x.sigmaClassic[L]),
      rhoOn: medOf((x) => x.sigmaRho && x.sigmaRho[L]),
      classicSpread: spreadRows((x) => x.sigmaClassic && x.sigmaClassic[L]),
      rhoOnSpread: spreadRows((x) => x.sigmaRho && x.sigmaRho[L])
    };
  /* NIGHTS, not directories. A non-night directory published as `eligible` over-states the corpus a
     figure was cut from, and the names travel so a reader can chase the subtraction (a count cannot
     be chased). */
  const nights = rows.filter((x) => !x.notANight);
  const notNights = rows.filter((x) => x.notANight).map((x) => x.label);
  /* ── THE DENOMINATOR IS THE NIGHTS THE RUN COULD FOLD (report 450 A1) ────────────────
     `nights` counts every night-shaped name, so a root of two directories no export could be read
     from published `eligible: 2` while `distributionHeading` had already excluded both. An
     incomplete night never reached the estimator, so it belongs outside the estimator's population
     — and `unsolved` counted it as a night the estimator had failed on.
     The nights outside `eligible` travel as NAMES rather than as a count, because a count cannot be
     chased back to the directory it came from. */
  const incompleteNights = nights
    .filter((x) => x.incomplete)
    .map((x) => x.label)
    .sort();
  const foldable = nights.length - incompleteNights.length;
  return {
    nights: nights.length,
    foldable,
    notNights,
    incomplete: incompleteNights.length,
    incompleteNights,
    solved: solved.length,
    degenerate: solvedAll.length - solved.length,
    unsolved: foldable - solvedAll.length,
    medianCulpritSigmaRhoOnBpm: culpritSig.length ? +median(culpritSig).toFixed(3) : null,
    culpritSigmaSpread: spreadOf(culpritSig),
    medianSigmaBpm: per
  };
}
/* VERDICT-CONTRACT §3b — this A/B never pre-stated a band on the σ medians (real-night numbers are on
   record: §F3), so the object is UNKNOWN by design with summarize() in `result`; on the known-answer
   corpus the checks decide the SELF-TEST (exit code), not the verdict. */
/* THE NIGHT CELL IS 11 WIDE (Shrike 713). It was 7, so a 10-character date ran into a 3-digit
   epoch count (`2026-07-18112`), and `tch-degeneracy-stats.mjs` read that fused token. */
const LABEL_CELL = (label) => String(label).padEnd(11);
function emitVerdict(rows, evidence) {
  const v = verdictOf(rows, evidence);
  printVerdict(v);
  return v;
}
/* A `--dir` RUN THAT SOLVED NO NIGHT EXITS 2 (Shrike 713 S3). The verdict is UNKNOWN by design and
   keeps its text, but a wrapper, a timer or a CI step reads only the code, and 0 told it the run
   had measured something. A run that solved at least one night keeps 0. */
export function dirExit(v) {
  return v && v.population && v.population.checked > 0 ? 0 : 2;
}
/* THE OBJECT, BESIDE THE PRINT (report 450 A1), so a leg reads the population this tool publishes
   instead of parsing the line it printed. */
export function verdictOf(rows, evidence) {
  const st = summarize(rows);
  const v = undeclaredVerdict({
    tool: 'tools/tch-multinight.mjs',
    stat: { label: 'IntegratorTCH multi-night σ medians (bpm), classic vs per-night motion-ρ', ...st },
    /* `eligible` IS THE FOLDABLE SET (report 450 A1), so `excluded` holds one unit: a night the
         fold delivered and the estimator could not solve. The incomplete nights and the non-night
         names ride in `stat` by name, since this helper derives `excluded` from the two counts. */
    population: { checked: st.solved, eligible: st.foldable },
    evidence
  });
  /* ── A RUN THAT FOLDED NOTHING STILL SAYS WHAT IT WALKED (report 450 A1) ───────────────
     `undeclaredVerdict` drops `result` when `checked` is 0, so the named buckets above go with it and
     the reason reads "0 of 0". That collapses an EMPTY root and a root of two nights nobody could
     fold into one sentence (∅). The names therefore ride in the reason, which every status carries. */
  if (v.population.checked === 0 && (st.nights || st.notNights.length))
    v.reason +=
      ` — this run walked ${st.nights} night-shaped name(s) and folded none` +
      (st.incomplete ? `: ${st.incompleteNights.join(', ')} never reached the estimator` : '') +
      (st.notNights.length ? ` · ${st.notNights.length} name(s) hold no export: ${st.notNights.join(', ')}` : '');
  return v;
}

function report(rows, { json } = {}) {
  if (json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  const w = (s, n) => String(s).padEnd(n);
  const r = (s, n) => String(s).padStart(n);
  console.log('\n  ' + 'night'.padEnd(11) + '  n   ρ     method(classic→ρ)          σ classic (E/P/O)       σ ρ-on (E/P/O)        culprit');
  console.log('  ' + '─'.repeat(104));
  for (const row of rows) {
    if (!row.ok) {
      /* ∅ — A NIGHT NO FOLD ALIGNED HAS NO EPOCH COUNT (report 450 A3). This column printed `0`
         for a directory holding no readable export, in the same column as a real epoch count. An
         overlap refusal keeps its number: there the 0 IS the measured overlap. */
      console.log('  ' + LABEL_CELL(row.label) + epochCell(row) + '   —    ' + row.reason);
      continue;
    }
    const sc = row.sigmaClassic,
      sr = row.sigmaRho;
    const f3 = (o) => (o ? [o.ECGDex, o.PpgDex, o.OxyDex].map((x) => (x == null ? ' — ' : x.toFixed(2))).join('/') : 'solve-failed');
    const meth = (row.classic.method || '?') + '→' + (row.withRho.method || '?') + (row.extRejected ? ' ⚠ρ-REJECTED' : '');
    console.log(
      '  ' +
        LABEL_CELL(row.label) +
        r(row.n, 3) +
        '  ' +
        r(row.rho == null ? '—' : row.rho.toFixed(2), 4) +
        '  ' +
        w(meth, 24) +
        '  ' +
        w(f3(sc), 20) +
        '  ' +
        w(f3(sr), 20) +
        '  ' +
        (row.withRho.culprit || (row.withRho.ok ? 'not separable' : null) || row.classic.culprit || '?')
    );
  }
  /* DISTRIBUTION — A BOUNDARY SOLUTION IS NOT A MEASUREMENT.
     When the classic split goes negative the kernel sets `negative` and falls to the correlated
     solve, which searches for the MINIMUM |rho| that restores a non-negative fit. At that minimum
     the member which drove the negativity sits exactly ON the non-negativity boundary — so its σ
     comes out at ~0 BY CONSTRUCTION, not by measurement. On this corpus that printed
     σ[OxyDex]=0.02 bpm (07-23) and σ[PpgDex]=0.01 bpm (07-24): read plainly, "this sensor is
     essentially perfect", which is the precise opposite of what happened. What happened is that the
     three-cornered hat's uncorrelated-error assumption failed for that night and the member's error
     cannot be separated at all.
     Folding those into a median mixes a modelling failure in with real estimates and drags the
     median toward zero. They are reported, and counted, but they do not vote. */
  // The test is the METHOD, not the `negative` flag. Both rescue paths set `negative` — it only
  // records that the CLASSIC split went negative — but they are not the same kind of answer:
  //   correlated-external  rho came from an independent estimate (co-motion), and the solve lands
  //                        INTERIOR. A real rescue; its sigmas are measurements. The synthetic
  //                        known-answer corpus is built on exactly this path, and an earlier cut of
  //                        this filter keyed on `negative` and threw away 3 of its 6 nights whose
  //                        sigmas (1.09/3.06/0.43) are nowhere near a boundary.
  //   correlated           the auto search for the MINIMUM |rho| restoring non-negativity, so by
  //                        construction one member lands exactly ON zero. That member's sigma is a
  //                        property of where the search stopped, not of the sensor.
  const isBoundary = (x) => x.withRho.method === 'correlated' || x.withRho.method === 'classic-clamped';
  const solvedAll = rows.filter((x) => x.ok && x.withRho.ok);
  const degenerate = solvedAll.filter(isBoundary);
  const solved = solvedAll.filter((x) => !isBoundary(x));
  const culpritSig = solved.map((x) => (x.sigmaRho ? x.sigmaRho[x.withRho.loudest] : null));
  /* BEFORE the medians, not after. §F3's PpgDex 2.71 → 3.44 was published and only later found to span
     different night sets; a reader must meet the corpus verdict before the number it qualifies. */
  const solvedSet = new Set(solved.map((x) => x.label));
  /* ── A NIGHT THAT WAS NEVER FOLDED IS NOT A NIGHT THIS TOOL FAILED TO ESTIMATE.
     Residue `2026-09-12-partial-fold-reads-as-zero-overlap`. The sibling fix taught the per-night
     line to say `incomplete night` instead of `overlap 0 < 12`; the DENOMINATOR still counted it.
     A `trio-batch` child that aborted mid-fold therefore degraded the reported estimation yield —
     `1 estimated / 2 nights` where only one night was ever foldable — and inflated the corpus line
     to `all 2 cohorted night(s)`. Two runs over the same recordings then disagree on yield because
     of a heap limit, and nothing in the output says so.
     Treated exactly like the degenerate-boundary nights above: reported, EXCLUDED, and the count
     and reason printed on the same line as the number they change. Removing them silently would be
     the mirror-image defect — a filter the reader cannot see. */
  const foldable = rows.filter((x) => !x.incomplete && !x.notANight);
  const split = splitOf(foldable, solvedSet);
  const corpusVerdict = TchCorpus.corpusVerdict(split);
  const corpusLine = TchCorpus.corpusLine(split);
  if (corpusLine) console.log('\n' + corpusLine);
  if (noWindowLine(rows)) console.log('\n  ' + noWindowLine(rows));
  console.log('\n  ' + distributionHeading(solved.length, rows));
  if (degenerate.length) {
    console.log(
      '    ' +
        degenerate.length +
        ' night(s) EXCLUDED — negative classic variance, so the correlated fit sits on the\n' +
        '    non-negativity boundary and the boundary member\u2019s \u03c3 is ~0 by construction, not by measurement:\n' +
        degenerate.map((d) => '      ' + d.label + '  \u03c3 ' + LABELS.map((L) => fmt(d.sigmaRho && d.sigmaRho[L])).join('/') + '  (method ' + d.withRho.method + ')').join('\n')
    );
  }
  if (!solved.length) {
    console.log('    no night produced a non-degenerate solution — nothing to summarise.');
    return;
  }
  /* EVERY MEDIAN PRINTS ITS SPREAD (report 450 A2). See `spreadOf` for why the range matters more
     than the median on this corpus. */
  const cSpread = spreadOf(culpritSig);
  console.log('    median culprit σ (ρ-on)  = ' + fmt(cSpread.p50) + ' bpm  · ' + spreadLine(cSpread));
  LABELS.forEach((L) => {
    const spC = spreadOf(solved.map((x) => x.sigmaClassic && x.sigmaClassic[L]));
    const spR = spreadOf(solved.map((x) => x.sigmaRho && x.sigmaRho[L]));
    console.log('    median σ[' + L + ']  classic=' + fmt(spC.p50) + '  ρ-on=' + fmt(spR.p50) + ' bpm');
    console.log('      spread  classic ' + spreadLine(spC) + '  ·  ρ-on ' + spreadLine(spR));
  });
  /* PER-COHORT medians when the corpus is mixed. Saying "mixed" without saying what the mix is worth
     leaves a reader unable to judge whether it matters — on this corpus it is 1.5 bpm of PpgDex σ,
     which is larger than the shift §F3 was trying to attribute. Keyed on the VERDICT, not on the
     structural cohort count: a second cohort with no solutions contributes to no median, so there is
     no mix to price (corpusVerdict already named it). */
  if (split && (corpusVerdict.state === 'mixed' || corpusVerdict.state === 'confounded')) {
    console.log('\n    per-cohort medians (classic) — the mix is worth this much:');
    const cohortWidth = Math.max(15, ...Object.keys(split.cohorts).map((c) => c.length));
    Object.keys(split.cohorts)
      .sort()
      .forEach((c) => {
        const set = new Set(split.cohorts[c]);
        const sub = solved.filter((x) => set.has(x.label));
        if (!sub.length) {
          console.log('      ' + c.padEnd(cohortWidth) + ' n=  0   (no night in this cohort produced a solution)');
          return;
        }
        console.log(
          '      ' + c.padEnd(cohortWidth) + ' n=' + String(sub.length).padStart(3) + '   ' + LABELS.map((L) => L + ' ' + fmt(median(sub.map((x) => x.sigmaClassic && x.sigmaClassic[L])))).join('  ')
        );
      });
  }
}
function fmt(x) {
  return x == null ? ' — ' : x.toFixed(2);
}

/* ── known-answer verdict for the synthetic corpus ────────────────────────── */
function verify(rows, corpus, nested) {
  const checks = [];
  const ok = (name, cond, detail) => {
    checks.push({ name, pass: !!cond, detail: detail || '' });
  };
  /* A LEG THAT COULD NOT LOOK IS NEITHER A PASS NOR A FAIL (report 450 A3, CLAUDE.md §4c). It
     counts against the green line and exits 2 — the repo's word for "it could not look" — rather
     than reporting a verdict about an input it never read. */
  const unexamined = (name, detail) => {
    checks.push({ name, pass: false, unexamined: true, detail: detail || '' });
  };
  const byLabel = Object.fromEntries(corpus.map((c) => [c.label, c]));

  /* ── AN INCOMPLETE NIGHT MUST NOT REPORT AS AN OVERLAP FAILURE (residue
     `2026-09-07-partial-exports-survive-child-abort`). Pinned here rather than on a directory
     because `--dir` needs the gitignored corpus, and that gap is how a `ReferenceError` in
     `readNightDir` reached main. `classifyCompleteness` is pure for exactly this reason.

     ⚠️ THE CONTROL IS THE POINT, not the positive. Before the fix, a 2-of-3 night and a genuine
     three-corner night with disjoint epochs BOTH printed `overlap 0 < 12` — measured side by side
     2026-09-12. A rule that merely fires on the partial night would be indistinguishable from one
     that fires on everything, so the completeness check must return null for a full corner set and
     let overlap keep its own verdict. */
  const _L = ['ECGDex', 'PpgDex', 'OxyDex'];
  ok('completeness · a full corner set is NOT convicted — overlap keeps its own verdict', classifyCompleteness(_L, _L, false) === null, String(classifyCompleteness(_L, _L, false)));
  ok('completeness · …and a full set with the fold stamp is equally uncontested', classifyCompleteness(_L, _L, true) === null);
  {
    const PS = { schema: { node: 'PpgDex' } };
    ok('nodeOf · the wrist export is the PpgDex corner', nodeOf(PS, 'PpgDex_2026-08-20.node-export.json') === 'PpgDex', String(nodeOf(PS, 'PpgDex_2026-08-20.node-export.json')));
    ok(
      'nodeOf · 🔴 a finger export with schema.node PpgDex is NO corner',
      nodeOf(PS, 'PpgDexFinger_2026-08-22.node-export.json') === null,
      String(nodeOf(PS, 'PpgDexFinger_2026-08-22.node-export.json'))
    );
    ok('nodeOf · 🔴 a forehead export is NO corner', nodeOf(PS, 'PpgDexForehead_2026-11-22.node-export.json') === null, String(nodeOf(PS, 'PpgDexForehead_2026-11-22.node-export.json')));
    ok(
      'nodeOf · a name with no label prefix falls back to the schema',
      nodeOf({ schema: { node: 'OxyDex' } }, 'night.json') === 'OxyDex',
      String(nodeOf({ schema: { node: 'OxyDex' } }, 'night.json'))
    );
  }
  const _p = classifyCompleteness(['ECGDex', 'PpgDex'], _L, false);
  ok('completeness · a 2-of-3 night NAMES the missing corner instead of blaming overlap', /missing OxyDex/.test(_p || '') && !/overlap/.test(_p || ''), String(_p));
  ok('completeness · …and says the corners it DID find, so the reader can see what the fold got through', /ECGDex\+PpgDex/.test(_p || ''), String(_p));
  ok('completeness · an absent .trio-stamp is reported as the cause', /no \.trio-stamp/.test(_p || ''), String(_p));
  /* A directory with the stamp but a missing corner is a DIFFERENT fault — a stamped fold that
     nonetheless lacks a node — so the stamp sentence must not be appended where it is untrue. */
  const _ps = classifyCompleteness(['ECGDex', 'PpgDex'], _L, true);
  ok('completeness · a STAMPED night missing a corner is still incomplete, but is not blamed on the stamp', /missing OxyDex/.test(_ps || '') && !/trio-stamp/.test(_ps || ''), String(_ps));
  ok('completeness · an empty directory names all three, not none', /missing ECGDex\+PpgDex\+OxyDex/.test(classifyCompleteness([], _L, false) || ''), String(classifyCompleteness([], _L, false)));

  /* ── A NIGHT WITH NO COMMON WINDOW IS NAMED (2026-12-19) ── */
  const _w = [
    { label: 'a', windowReason: 'window-lost-in-scrub' },
    { label: 'b', windowReason: 'leg-states-no-window' },
    { label: 'c', windowReason: null },
    { label: 'logs', notANight: true }
  ];
  ok('window · each reason is counted over the nights', /^NO COMMON WINDOW on 2 of 3 night\(s\): leg-states-no-window 1, window-lost-in-scrub 1 /.test(noWindowLine(_w)), noWindowLine(_w));
  ok('window · CONTROL · a root where each night has its window prints nothing', noWindowLine([{ label: 'c', windowReason: null }]) === '', noWindowLine([{ label: 'c', windowReason: null }]));

  /* ── THE DENOMINATOR (residue `2026-09-12-partial-fold-reads-as-zero-overlap`). The sibling fix
     taught the per-night line to stop blaming overlap; the yield still counted an unfolded night,
     so a heap-limit abort silently degraded a run's reported estimation rate. */
  const _rows = (...xs) => xs;
  const _n = (label, extra) => ({ label: label, ...extra });
  const _mixed = _rows(_n('a'), _n('b'), _n('bad-fold', { incomplete: true }));
  ok('denominator · an unfolded night leaves the yield denominator', /2 foldable night\(s\)/.test(distributionHeading(2, _mixed)), distributionHeading(2, _mixed));
  ok('denominator · …and the exclusion is STATED with its count, never applied silently', /1 incomplete night\(s\) EXCLUDED/.test(distributionHeading(2, _mixed)), distributionHeading(2, _mixed));
  ok('denominator · …and the excluded night is NAMED, so the reader can go and look at it', /bad-fold/.test(distributionHeading(2, _mixed)), distributionHeading(2, _mixed));
  /* ⚠️ THE CONTROL. A night that failed for a REAL reason — genuine zero overlap, a degenerate
     solve — is one this tool TRIED and could not estimate. It must keep counting, or the yield
     flatters itself: the same defect pointing the other way. */
  const _tried = _rows(_n('a'), _n('no-overlap'), _n('degenerate'));
  ok(
    'denominator · CONTROL · a night that genuinely failed still counts — excluding it would flatter the yield',
    /1 estimated \/ 3 foldable night\(s\)\)?:/.test(distributionHeading(1, _tried)),
    distributionHeading(1, _tried)
  );
  ok('denominator · CONTROL · …and with nothing incomplete the line carries no exclusion clause at all', !/EXCLUDED/.test(distributionHeading(1, _tried)), distributionHeading(1, _tried));

  /* ── A DIRECTORY IS NOT A NIGHT BECAUSE IT SITS UNDER THE ROOT (residue
     `2026-10-21-the-multinight-tool-counts-any-directory-as-a-night`). Pinned on the pure classifier
     and on the heading, because the `--dir` path these reach needs the gitignored corpus.

     ⚠️ THE TWO CONTROLS CARRY THE DESIGN. The first says a name test alone would refuse this
     tool's own known-answer corpus, whose nights are called `PV-1` and `QO-2`; the second says a
     content test alone would call an aborted fold a non-night and let a real failure leave the
     denominator. Only the conjunction names what happened in both directions. */
  const _NS = classifyNightShape('logs', []);
  ok('nightshape · a directory with no night-shaped name and no corner is NOT a night', /not a night/.test(_NS || ''), String(_NS));
  ok('nightshape · …and it is never blamed on a fold, because no fold ever ran there', !/trio-stamp|incomplete/.test(_NS || '') && /no fold ever ran/.test(_NS || ''), String(_NS));
  ok(
    'nightshape · CONTROL · a planted label WITH a corner is still scored — `PV-1` is how this tool names its own nights',
    classifyNightShape('PV-1', ['ECGDex']) === null,
    String(classifyNightShape('PV-1', ['ECGDex']))
  );
  ok(
    'nightshape · CONTROL · a night-shaped name with no corner stays an INCOMPLETE night — a fold that aborted before its first write still failed',
    classifyNightShape('2026-06-12', []) === null && /missing ECGDex\+PpgDex\+OxyDex/.test(classifyCompleteness([], _L, false) || ''),
    String(classifyNightShape('2026-06-12', []))
  );
  const _mixed2 = _rows(_n('2026-06-10'), _n('2026-06-12', { incomplete: true }), _n('logs', { notANight: true }));
  ok(
    'denominator · a non-night leaves both counts, so one real night is one foldable night',
    /1 estimated \/ 1 foldable night\(s\)/.test(distributionHeading(1, _mixed2)),
    distributionHeading(1, _mixed2)
  );
  ok(
    'denominator · …in its OWN clause, with its own reason and its name',
    /1 directory\(ies\) EXCLUDED as NOT NIGHTS[^:]*: logs/.test(distributionHeading(1, _mixed2)),
    distributionHeading(1, _mixed2)
  );
  ok(
    'denominator · …and the genuine aborted fold keeps the incomplete clause to itself',
    /1 incomplete night\(s\) EXCLUDED[^:]*: 2026-06-12 ·/.test(distributionHeading(1, _mixed2)),
    distributionHeading(1, _mixed2)
  );
  const _sum = summarize(_rows(_n('2026-06-10', { ok: false }), _n('logs', { notANight: true, ok: false })));
  ok('verdict · the published night population counts nights, not directories', _sum.nights === 1 && _sum.unsolved === 1, JSON.stringify({ nights: _sum.nights, unsolved: _sum.unsolved }));
  ok('verdict · …and the subtraction travels as NAMES, because a count cannot be chased', String(_sum.notNights) === 'logs', JSON.stringify(_sum.notNights));
  const _snap = {
    ok: true,
    root: '/x',
    n: 2,
    nights: ['2026-06-10', 'logs'],
    digest: digestNights(['2026-06-10', 'logs']),
    rule: '/./',
    ruleIsDefault: false,
    rejectedNightShaped: [],
    admittedNonNight: ['logs']
  };
  const _scored = scoredSnapshot(_snap, new Set(['logs']));
  ok(
    'population · the scored snapshot drops the named non-night and re-digests the set it kept',
    _scored.n === 1 && _scored.digest === digestNights(['2026-06-10']),
    JSON.stringify({ n: _scored.n, digest: _scored.digest })
  );
  ok(
    'population · …and the rule it declared stays on the record, minus the directories it never scored',
    _scored.rule === '/./' && String(_scored.admittedNonNight) === '',
    JSON.stringify(_scored.admittedNonNight)
  );
  ok('population · CONTROL · a root with no non-night comes back untouched, never re-derived', scoredSnapshot(_snap, new Set()) === _snap);
  ok('population · CONTROL · ∅ an unreadable root is never narrowed into a zero', scoredSnapshot({ ok: false, nights: [], n: 0 }, new Set(['logs'])).ok === false);
  ok(
    'population · the gap between the listing and the scored set is STATED, since the narrowed rule line can no longer show it',
    /not nights: \.cache, logs — .*no night-shaped name and no node export/.test(notNightLine(new Set(['logs', '.cache'])) || ''),
    String(notNightLine(new Set(['logs', '.cache'])))
  );
  ok('population · CONTROL · a root with no such directory says nothing at all', notNightLine(new Set()) === null);

  for (const row of rows) {
    const spec = byLabel[row.label];
    ok(row.label + ': A/B solved', row.ok && row.classic && row.withRho, row.reason || '');
    if (!row.ok || !row.withRho.ok) continue;
    // (1) culprit = the planted-loudest device (PpgDex/Verity) on EVERY night
    const loudest = Object.entries(spec.truth).sort((a, b) => b[1] - a[1])[0][0];
    ok(row.label + ': culprit = planted-loudest (' + loudest + ')', row.withRho.culprit === loudest, 'got ' + row.withRho.culprit);
    // (2) culprit σ recovered within a factor of planted (reference-anchored magnitude).
    // Positive-variance nights recover tightly (×1.6); a scalar-ρ solve on a quiet-order
    // night whose true correlation is a matrix recovers the culprit only to ×2.
    const cS = row.sigmaRho[loudest],
      cT = spec.truth[loudest];
    const fac = spec.regime === 'quiet-order' ? 2.0 : 1.6;
    ok(row.label + ': culprit σ magnitude ≈ planted (×' + fac + ')', cS != null && cS > cT / fac && cS < cT * fac, 'planted ' + cT.toFixed(2) + ' → ' + fmt(cS));

    if (spec.regime === 'quiet-order') {
      // (3) THE RESCUE (§6): the reference-free classic path leaves the quiet Oxy corner
      // pathological (the negative-variance 'correlated' auto-fallback drives it ≈0, or it
      // sits far below its true σ); a per-night motion-ρ LIFTS it off the pathological floor.
      const oClassic = row.sigmaClassic ? row.sigmaClassic.OxyDex : null;
      const oRho = row.sigmaRho ? row.sigmaRho.OxyDex : null;
      const quietSig = (oClassic != null && oClassic < 0.35) || row.classic.method === 'correlated' || row.classic.negative;
      ok(row.label + ': classic shows the quiet-order signature', quietSig, 'classic OxyDex σ=' + fmt(oClassic) + ' method=' + row.classic.method);
      ok(
        row.label + ': motion-ρ RESCUES OxyDex σ (lifts clearly above classic)',
        oRho != null && oClassic != null && oRho > oClassic + 0.2 && oRho > 0.4,
        'classic ' + fmt(oClassic) + ' → ρ-on ' + fmt(oRho)
      );
      ok(row.label + ': a real co-motion ρ was derived (>0)', row.rho != null && row.rho > 0, 'ρ=' + fmt(row.rho));
    } else {
      // (4) positive-variance: the total recovered variance Σσ² does NOT fall under ρ — the
      // §5 invariant (positive common-mode makes classic UNDER-estimate; ρ un-biases σ upward).
      // Per-node it can redistribute (a scalar-ρ solve may lower one corner while raising others),
      // so the invariant is on the SUM, not each component.
      /* ── AN ABSENT σ IS NOT ZERO VARIANCE (report 450 A3) ──────────────────────────
         `sum` added `0` for a corner whose σ was absent. `sigmaMap` returns null whole when a solve
         fails, so the gap is a solve that RETURNS a sigma object with one member undefined: that
         corner then entered Σσ² as a corner of zero error variance, and this comparison — the only
         check binding ρ to the §5 mechanism — read as a property of the estimator over a member it
         had never measured. A non-finite member now nulls the whole sum, and the leg says it could
         not look. */
      const s2c = sumVariance(row.sigmaClassic),
        s2r = sumVariance(row.sigmaRho);
      const invariantLeg = row.label + ': ρ does not lower total Σσ² (§5 invariant)';
      if (s2c == null || s2r == null) unexamined(invariantLeg, 'a corner carries no σ, so Σσ² is not computable — classic=' + fmt(s2c) + ' ρ-on=' + fmt(s2r));
      else ok(invariantLeg, s2r >= s2c - 0.5, 'Σσ² classic=' + fmt(s2c) + ' → ρ-on=' + fmt(s2r));
    }
  }

  /* ════ REPORT 450 A2 · EVERY MEDIAN CARRIES ITS SPREAD ════════════════════════════ */
  {
    const sp = spreadOf([1, 2, 3, 4, 9]);
    ok('spread · the range and the quartiles come off the values, with the n they came from', sp.n === 5 && sp.min === 1 && sp.max === 9 && sp.p50 === 3, JSON.stringify(sp));
    const spE = spreadOf([]);
    ok(
      'spread · ∅ CONTROL · an empty set gives null for every field, never a zero',
      spE.n === 0 && spE.min === null && spE.p25 === null && spE.p50 === null && spE.p75 === null && spE.max === null,
      JSON.stringify(spE)
    );
    const spN = spreadOf([2, null, Number.NaN, 6, undefined]);
    ok('spread · an absent member drops out, and n counts the measured values only', spN.n === 2 && spN.min === 2 && spN.max === 6, JSON.stringify(spN));
    ok('spread · the line names the n and the range it came from', /^n=5 · 1\.00–9\.00 \(p25 /.test(spreadLine(sp)), spreadLine(sp));
    ok('spread · ∅ CONTROL · an empty set prints no range at all', spreadLine(spE) === 'n=0 · no night contributed', spreadLine(spE));
  }
  {
    const st = summarize(rows);
    const P = st.medianSigmaBpm.PpgDex;
    ok('spread · the published object carries a spread beside each median', !!(P.rhoOnSpread && P.classicSpread && P.rhoOnSpread.n === st.solved), JSON.stringify(P.rhoOnSpread));
    ok('spread · …and the median sits inside its own range', P.rhoOnSpread.min <= P.rhoOn && P.rhoOn <= P.rhoOnSpread.max, P.rhoOnSpread.min + ' <= ' + P.rhoOn + ' <= ' + P.rhoOnSpread.max);
    /* ANTI-VACUITY: a spread equal to the median everywhere would pass the two legs above and say
       nothing. This corpus spreads the PpgDex corner, which is the number §F3 cited. */
    ok('spread · …and the corpus spread is real, not a repeated median', P.rhoOnSpread.max - P.rhoOnSpread.min > 0.2, P.rhoOnSpread.min + '–' + P.rhoOnSpread.max);
    ok('spread · the culprit σ median carries one too', !!(st.culpritSigmaSpread && st.culpritSigmaSpread.n === st.solved), JSON.stringify(st.culpritSigmaSpread));
  }

  /* ════ REPORT 450 A1 · THE DENOMINATOR IS THE FOLDABLE NIGHTS ═════════════════════ */
  {
    const _solved = (label) => ({
      label,
      ok: true,
      withRho: { ok: true, method: 'correlated-external', culprit: 'PpgDex', loudest: 'PpgDex' },
      sigmaClassic: { ECGDex: 1, PpgDex: 2, OxyDex: 1.5 },
      sigmaRho: { ECGDex: 1.2, PpgDex: 2.6, OxyDex: 1.8 }
    });
    const mixed = [_solved('2026-06-10'), { label: '2026-06-11', ok: false, incomplete: true }, { label: 'logs', ok: false, notANight: true }];
    const stM = summarize(mixed);
    ok(
      'denominator · the foldable count leaves out the incomplete night',
      stM.nights === 2 && stM.foldable === 1 && stM.incomplete === 1,
      JSON.stringify({ n: stM.nights, f: stM.foldable, i: stM.incomplete })
    );
    ok('denominator · …and it travels by NAME, because a count cannot be chased', stM.incompleteNights.join() === '2026-06-11', JSON.stringify(stM.incompleteNights));
    ok('denominator · an incomplete night is no longer counted as a night the estimator failed on', stM.unsolved === 0, 'unsolved=' + stM.unsolved);
    const stC = summarize([_solved('2026-06-10'), _solved('2026-06-12')]);
    ok(
      'denominator · CONTROL · with nothing incomplete the foldable set IS the nights',
      stC.foldable === 2 && stC.incomplete === 0 && !stC.incompleteNights.length,
      JSON.stringify({ f: stC.foldable, i: stC.incompleteNights })
    );
    const vM = verdictOf(mixed, ['<leg>']);
    const vNone = verdictOf(
      [
        { label: '2026-06-11', ok: false, incomplete: true },
        { label: 'logs', ok: false, notANight: true }
      ],
      ['<leg>']
    );
    ok(
      'denominator · ∅ a run that folded nothing still names what it walked',
      vNone.population.eligible === 0 && /walked 1 night-shaped name\(s\) and folded none: 2026-06-11/.test(vNone.reason) && /logs/.test(vNone.reason),
      vNone.reason
    );
    ok(
      'denominator · CONTROL · …and a run that folded a night carries no such clause',
      !/folded none/.test(verdictOf([_solved('2026-06-10')], ['<leg>']).reason),
      verdictOf([_solved('2026-06-10')], ['<leg>']).reason.slice(0, 60)
    );
    ok(
      'denominator · the verdict publishes the foldable set as `eligible`, and the arithmetic closes',
      vM.population.eligible === 1 && vM.population.checked === 1 && vM.population.checked + vM.population.excluded === vM.population.eligible,
      JSON.stringify(vM.population)
    );
    ok(
      'denominator · …and `stat` still names every night outside it',
      vM.result.incompleteNights.join() === '2026-06-11' && vM.result.notNights.join() === 'logs',
      JSON.stringify({ i: vM.result.incompleteNights, nn: vM.result.notNights })
    );
  }

  /* ════ REPORT 450 A3 · AN ABSENT σ IS NOT ZERO VARIANCE ═══════════════════════ */
  {
    ok('Σσ² · three present corners sum', sumVariance({ ECGDex: 1, PpgDex: 2, OxyDex: 2 }) === 9, String(sumVariance({ ECGDex: 1, PpgDex: 2, OxyDex: 2 })));
    ok('Σσ² · ∅ an absent corner nulls the whole sum, rather than entering it as zero variance', sumVariance({ ECGDex: 1, PpgDex: 2 }) === null, String(sumVariance({ ECGDex: 1, PpgDex: 2 })));
    ok('Σσ² · CONTROL · a σ measured at zero is a value and still sums', sumVariance({ ECGDex: 1, PpgDex: 0, OxyDex: 2 }) === 5, String(sumVariance({ ECGDex: 1, PpgDex: 0, OxyDex: 2 })));
    ok('Σσ² · a failed solve carries no map at all, and that is null too', sumVariance(null) === null, String(sumVariance(null)));
    ok(
      'epochs · ∅ a night no fold aligned prints no epoch count',
      epochCell({ n: 0, incomplete: true }).trim() === '—' && epochCell({ n: 0, notANight: true }).trim() === '—',
      JSON.stringify(epochCell({ n: 0, incomplete: true }))
    );
    ok('epochs · CONTROL · an overlap refusal keeps its measured count, zero included', epochCell({ n: 0 }).trim() === '0' && epochCell({ n: 7 }).trim() === '7', JSON.stringify(epochCell({ n: 0 })));
  }
  if (!nested) {
    /* THE GATE ITSELF REPORTS THE ABSENCE. A doctored PV row drops one corner of its ρ-on map, so the
       §5 invariant leg has nothing to compare; it must say it could not look. `nested` stops this
       inner call from re-entering the same leg. */
    const doctored = rows.map((r) => (r.label === 'PV-1' && r.sigmaRho ? { ...r, sigmaRho: { ECGDex: r.sigmaRho.ECGDex, PpgDex: r.sigmaRho.PpgDex } } : r));
    const inner = verify(doctored, corpus, true);
    const leg = inner.find((c) => /PV-1.*§5 invariant/.test(c.name));
    ok('Σσ² · the gate reports UNEXAMINED over a night whose corner carries no σ', !!(leg && leg.unexamined && !leg.pass), JSON.stringify(leg));
    const legOk = checks.find((c) => /PV-1.*§5 invariant/.test(c.name));
    ok('Σσ² · CONTROL · …and the same leg PASSES on the undoctored night', !!(legOk && legOk.pass && !legOk.unexamined), JSON.stringify(legOk));
  }
  return checks;
}

/* ════════════════════════════════════════════════════════════════════════
 * main
 * ──────────────────────────────────────────────────────────────────────── */
function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  /* `--selftest` runs the synthetic known-answer corpus and ignores `--dir`, so the self-test can
     never reach a corpus. `tools/selftest-all.mjs` finds the tool by this call and reads the summary. */
  const selftest = argv.includes('--selftest');
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample('tools/tch-multinight.mjs'), null, 1));
    process.exit(0);
  }
  const dirIx = argv.indexOf('--dir');

  console.log('IntegratorTCH multi-night A/B — kernel v' + TCH.VERSION + '  (classic vs per-night motion-ρ)');

  if (dirIx >= 0 && !selftest) {
    const base = argv[dirIx + 1];
    if (!base || !existsSync(base)) {
      console.error('  --dir: path not found: ' + base);
      process.exit(2);
    }
    /* ONE walk, and the walk is the population. This tool takes ANY subdirectory as a night, so
       the snapshot takes the same rule rather than the default night-shaped one — a name filter
       the tool does not apply would report a population it never scored
       (RESIDUE 2026-10-21-forty-one-corpus-enumerators-report-no-population).

       🔴 THAT RULE IS WIDER THAN NIGHT-SHAPED, so it counts a plain directory as a night, and the
       `ruleLine` below names every such directory. The hazard runs the opposite way from a filter
       that drops nights, and before this neither direction reached the verdict. */
    const popBefore = snapshotNights(base, { re: /./ });
    const subs = popBefore.nights.map((d) => join(base, d));
    if (!subs.length) {
      console.error('  --dir: expected one subdirectory per night (each with 3 node-export JSONs) under ' + base);
      process.exit(2);
    }
    const rows = subs.map((d) => runNight(readNightDir(d), LABELS));
    const notNights = new Set(rows.filter((r) => r.notANight).map((r) => r.label));
    const population = populationVerdict(scoredSnapshot(popBefore, notNights), scoredSnapshot(snapshotNights(base, { re: /./ }), notNights), { tool: TOOL, evidence: [TOOL] });
    report(rows, { json });
    /* ── A STABILITY VERDICT IS NOT A COVERAGE FIGURE (report 450 A1) ──────────────────
       This line read `population: PASS — 2 night(s) covered of 2` over a root of two directories no
       export could be read from. `populationVerdict` compares the root before the run with the root
       after it, so its `checked` counts the nights that STAYED in the root, and never the nights a
       fold covered. Each sentence now names what it measures, and the fold line takes the foldable
       nights as its denominator. */
    const st = summarize(rows);
    console.log(
      `  root stability: ${population.status} — ${population.population.checked} of ${population.population.eligible} night(s) stayed in the root through the run${population.reason ? ` · ${population.reason}` : ''}`
    );
    console.log(
      `  fold coverage: ${st.solved} of ${st.foldable} foldable night(s) produced a σ` +
        (st.incomplete ? ` · ${st.incomplete} incomplete night(s) never reached the estimator: ${st.incompleteNights.join(', ')}` : '')
    );
    {
      const rl = ruleLine(population);
      if (rl) console.log(rl);
      const nn = notNightLine(notNights);
      if (nn) console.log(nn);
    }
    console.log('\n  (real nights: no planted truth → distribution is the verdict; compare median σ to the corpus reference.)');
    const v = emitVerdict(rows, [base]);
    if (dirExit(v) === 2) {
      console.error(`\n  ⊘ no night solved under ${base}, so the run measured nothing (exit 2)`);
      process.exitCode = 2;
    }
    return;
  }

  // default / --selftest : synthetic known-answer corpus
  const corpus = synthCorpus();
  const rows = corpus.map((c) => runNight(c, LABELS));
  report(rows, { json });
  emitVerdict(rows, ['<synthetic known-answer corpus built in this tool: synthCorpus()>']);
  const checks = verify(rows, corpus);
  /* 713 S3 · the exit map over two named rows sets: the solved corpus, and a root that folded nothing */
  checks.push({
    name: '713 S3 · a --dir run that solved no night exits 2, and one that solved nights exits 0',
    pass: dirExit(verdictOf([], ['<empty>'])) === 2 && dirExit(verdictOf(rows, ['<synthetic>'])) === 0
  });
  /* Two folds, one host-axis generation. Real directories, so the stamp reader and the row both answer. */
  const twoFolds = mkdtempSync(join(tmpdir(), 'tch-two-folds-'));
  try {
    const stamps = { '2026-07-01': '{"codeDigest":"aaaa"}', '2026-08-01': '{"codeDigest":"bbbb"}', '2026-08-02': '{', '2026-08-03': null, '2026-08-04': '{"codeDigest":""}' };
    const read = Object.entries(stamps).map(([label, stamp]) => {
      const dir = mkdtempSync(join(twoFolds, 'n'));
      writeFileSync(join(dir, 'PpgDex_' + label + '.node-export.json'), JSON.stringify({ schema: { node: 'PpgDex' }, quality: { timingSource: 'host' } }));
      if (stamp != null) writeFileSync(join(dir, '.trio-stamp'), stamp);
      return runNight({ ...readNightDir(dir), label }, LABELS);
    });
    checks.push({
      name: 'a night carries the code digest of its fold stamp, and null when no digest is readable',
      pass: JSON.stringify(read.map((x) => x.code)) === '["aaaa","bbbb",null,null,null]',
      detail: JSON.stringify(read.map((x) => x.code))
    });
    const solved = (n) => TchCorpus.corpusVerdict(splitOf(read.slice(0, n), new Set(read.slice(0, n).map((x) => x.label)))).state;
    checks.push({
      name: 'two folds of one host-axis generation are not one code version',
      pass: solved(2) === 'confounded' && solved(1) === 'one-code-version',
      detail: solved(2) + ' / ' + solved(1)
    });
  } finally {
    rmSync(twoFolds, { recursive: true, force: true });
  }
  /* 713 · the night label never fuses with the epoch count, which `tch-degeneracy-stats.mjs` parses */
  checks.push({
    name: '713 · a 10-character date label keeps a space before the epoch count',
    pass: /^2026-07-18 +112$/.test(LABEL_CELL('2026-07-18') + '112') && LABEL_CELL('2026-07-18').length === 11
  });
  const pass = checks.filter((c) => c.pass).length,
    blind = checks.filter((c) => c.unexamined).length,
    fail = checks.length - pass - blind;
  console.log('\n  known-answer checks: ' + pass + '/' + checks.length + ' passed' + (blind ? ' · ' + blind + ' UNEXAMINED' : ''));
  for (const c of checks) if (!c.pass) console.log('    ' + (c.unexamined ? '⏱ UNEXAMINED ' : '✗ ') + c.name + (c.detail ? '  [' + c.detail + ']' : ''));
  if (fail) {
    console.error('\n  SELF-TEST RED — ' + fail + ' known-answer check(s) failed');
    process.exit(1);
  }
  /* A LEG THAT COULD NOT LOOK KEEPS THE GREEN LINE OFF THE SCREEN (report 450 A3). Exit 2 says the
     suite could not examine an input, which is neither the pass nor the failure above. */
  if (blind) {
    console.error('\n  SELF-TEST UNEXAMINED — ' + blind + ' known-answer check(s) could not look at their input');
    process.exit(2);
  }
  console.log('  ✓ multi-night mechanism + rescue + magnitude reproduced on the known-answer corpus');
  console.log('  all ' + checks.length + ' selftests passed\n');
}

/* ⚠️ ENTRY GUARD — without it this file runs its CLI the moment anything imports it, and calls `process.exit` (3 sites) — including
   `exit(1)` on a failed self-test. An importer would be KILLED, not handed an error it could
   catch, which is why a guard matters here more than the others.
   Swept 2026-08-19 alongside `device-stability.mjs` and `beat-leg-closure.mjs`: a bare top-level
   `main()` is indistinguishable from a module until something imports it, and `tests/run-tests.mjs`
   wraps tool imports in `try { … } catch { return null }` — so the consequence surfaces as a
   SILENT SKIP or a killed parent, never as a red. No importer exists for this file today (verified:
   0 real `import` statements repo-wide, the apparent hits being prose that names it), so this is
   PREVENTIVE — the guard costs one line and the absence costs a debugging session. */
if (isCliEntry(import.meta.url)) main();
