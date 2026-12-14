/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * seqnet-eval.mjs — run the JS port over REAL cached nights exactly as seqnet.py does (same fold hash, same
 * column drop, same presence flags, same tensorise, same Viterbi) and score it: pooled/per-cohort κ, and —
 * when the Python run's saved probabilities are given — the per-night max |Δ| between the two implementations.
 *
 *   node seqnet-eval.mjs --weights fold0.json --cache <lab-cache> --cohorts a,b,.. --fold 0 [--proba <dir>] [--limit N] [--verdict out.json]
 *   node seqnet-eval.mjs --selftest | --verdict-sample
 *
 * THE CRITERION IS STATED BEFORE THE RUN (STAGE-LAB brief §24, 2026-10-12), not read off it: the port is
 * at parity when EVERY compared night's max |Δ proba| against the Python run is ≤ 2e-3 (Python saves
 * float16, whose resolution near 1.0 is ~5e-4), and κ_JS − κ_Python on the same nights is within
 * ±0.002 (Viterbi ties can flip single epochs). One night outside the band is a FAIL; a run with no
 * Python probabilities to compare against is NOT_RUN — never a pass by absence.
 *
 * THREE THINGS THE RUN REFUSES TO READ AS A MEASUREMENT (reviewer item 684):
 *  - a label that is not a class 0..K-1 and not a negative absence mark. A typed array turns `null`
 *    into 0, and 0 is wake, so the cache is refused by name before a night is scored.
 *  - a Python κ over other nights. The fold file of seqnet.py holds one confusion and the cohort per
 *    night and no night id, so the two runs are compared by cohort: the night count and the labelled
 *    epochs of each class. One difference, and no gap is taken; the verdict is then UNKNOWN.
 *  - a κ that is not a number. A run that scored no labelled epoch is UNKNOWN, never PASS.
 * `--limit` is a cut of the fold: the nights it left out stay in `population.eligible`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { foldOf, loadWeights, seqnetForward, viterbi } from './seqnet-infer.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((a, i, arr) => (a.startsWith('--') ? [a.slice(2), arr[i + 1] !== undefined && !arr[i + 1].startsWith('--') ? arr[i + 1] : true] : null))
    .filter(Boolean)
);
const FEAT = args.features || 'oxy1';
const model = args.weights ? loadWeights(JSON.parse(fs.readFileSync(args.weights, 'utf8'))) : null;
const meta = model ? model.meta : {};
const K = model ? model.arch.K : 4;

/* THE LISTER IS THE POPULATION RULE AND IT CARRIES A NAME, or `snapshotEntries` publishes `rule:
   null` — an inline arrow reads as the parameter's own key. One cohort directory is one root, so the
   walk takes one snapshot per cohort rather than one over the first (row
   2026-10-28-the-multi-root-enumerators-need-a-census-not-a-night-snapshot). */
const listFeatureCaches = (dir) =>
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(`.${FEAT}.json`))
    .sort();

/* `account` CARRIES THE REMOVALS OUT. A cache whose `skipped` flag is set left this list with no
   count and no name, so the fold's night total described the survivors alone (§∅ — reduced coverage
   annotates, it is never silently renormalised). The members come from the snapshot, so the figures
   and the published population are taken over ONE listing of each directory. */
function listNights(snaps, account) {
  const nights = [];
  for (const { cohort, snap } of snaps) {
    if (!snap.ok) continue;
    for (const f of snap.members) {
      const m = JSON.parse(fs.readFileSync(path.join(snap.root, f), 'utf8'));
      if (m.skipped) {
        account.skipped.push(`${cohort}/${m.id != null ? m.id : f}`);
        continue;
      }
      nights.push({ cohort, id: m.id, bin: path.join(snap.root, f.slice(0, -5) + '.f32'), k: m.k, n: m.n, y: labelsOf(m.labels, m.n, K, `${cohort}/${m.id != null ? m.id : f}`), names: m.names });
    }
  }
  return nights;
}

/**
 * The labels of one cached night as an Int32Array. A label is an integer class 0..K-1, or a negative
 * integer that marks an epoch with no score. Anything else is a refusal: `Int32Array.from` reads
 * `null`, `undefined` and a word as 0, and class 0 is wake.
 */
export function labelsOf(labels, n, K, where) {
  if (!Array.isArray(labels)) throw new Error(`${where}: the cache holds no label list`);
  if (labels.length !== n) throw new Error(`${where}: the cache holds ${labels.length} label(s) for ${n} epoch(s)`);
  const y = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const v = labels[i];
    if (!Number.isInteger(v) || v >= K) throw new Error(`${where}: the label ${JSON.stringify(v)} at epoch ${i} is not a class 0..${K - 1} and not a negative absence mark`);
    y[i] = v;
  }
  return y;
}

/** tensorise(): keep columns, per-row missing fraction, per-block presence over the whole night, nan→0, clip ±8. */
function tensorise(t, keep, blockCols) {
  const raw = new Float32Array(fs.readFileSync(t.bin).buffer.slice(0), 0, t.n * t.k);
  const kk = keep.length,
    nb = blockCols.length,
    kin = kk + 1 + nb;
  const pres = blockCols.map((cols) => {
    for (let r = 0; r < t.n; r++) for (const c of cols) if (!Number.isNaN(raw[r * t.k + keep[c]])) return 1;
    return 0;
  });
  const X = new Float32Array(t.n * kin);
  for (let r = 0; r < t.n; r++) {
    let miss = 0;
    for (let j = 0; j < kk; j++) {
      let v = raw[r * t.k + keep[j]];
      if (Number.isNaN(v)) {
        miss++;
        v = 0;
      } else if (!Number.isFinite(v)) v = 0;
      X[r * kin + j] = v > 8 ? 8 : v < -8 ? -8 : v;
    }
    X[r * kin + kk] = miss / kk;
    for (let b = 0; b < nb; b++) X[r * kin + kk + 1 + b] = pres[b];
  }
  return { X, kin };
}

/** Minimal .npy reader for float16/float32 C-order arrays (what seqnet.py --save-proba writes). */
function readNpy(file) {
  const buf = fs.readFileSync(file);
  const hlen = buf.readUInt16LE(8),
    header = buf.toString('latin1', 10, 10 + hlen);
  const descr = /'descr':\s*'([^']+)'/.exec(header)[1],
    shape = /'shape':\s*\(([^)]*)\)/
      .exec(header)[1]
      .split(',')
      .map((s) => parseInt(s, 10))
      .filter((x) => !Number.isNaN(x));
  const off = 10 + hlen,
    n = shape.reduce((a, b) => a * b, 1),
    out = new Float32Array(n);
  if (descr === '<f2') for (let i = 0; i < n; i++) out[i] = half(buf.readUInt16LE(off + 2 * i));
  else if (descr === '<f4') for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(off + 4 * i);
  else throw new Error('npy dtype ' + descr);
  return { data: out, shape };
}
function half(h) {
  const s = h & 0x8000 ? -1 : 1,
    e = (h >> 10) & 0x1f,
    f = h & 0x3ff;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}

export const PARITY = { probaTol: 2e-3, kappaTol: 0.002 };

/**
 * The parity verdict from per-night results: [{ cohort, id, n, maxDelta|null }], κ of the JS port and, when
 * known, of the Python run on the same nights. Pure, so the selftest can plant every outcome.
 * `kappaPyRefusal` is the sentence that says why the Python κ was not taken (the fold file describes
 * other nights); `cutByLimit` is the count of fold nights that `--limit` left out.
 */
export function parityVerdict(
  nightResults,
  { kappaJs, kappaPy = null, kappaPyRefusal = null, scoredEpochs = null, unscoredEpochs = null, cutByLimit = 0, evidence = [], commit, commitReason, at } = {}
) {
  const criterion = {
    name: `every compared night has max |Δ proba(JS − Python)| ≤ ${PARITY.probaTol} and |κ_JS − κ_Python| ≤ ${PARITY.kappaTol} (pre-stated, brief §24)`,
    threshold: 0,
    unit: 'nights outside the band',
    direction: 'eq'
  };
  const base = { gate: 'seqnet-port-parity', criterion, evidence: evidence.slice(), tool: 'tools/seqnet-eval.mjs', commit, commitReason, at };
  const compared = nightResults.filter((r) => r.maxDelta != null);
  const bad = compared.filter((r) => r.maxDelta > PARITY.probaTol);
  const eligible = nightResults.length + cutByLimit;
  const population = { checked: compared.length, eligible, excluded: eligible - compared.length };
  const worst = compared.reduce((m, r) => Math.max(m, r.maxDelta), 0);
  /* A κ over no labelled epoch is 0/0. JSON writes NaN as null without a word, so the object says null on purpose. */
  const kappaJsNum = Number.isFinite(kappaJs) ? kappaJs : null;
  const kappaGap = kappaPy == null || kappaJsNum == null ? null : Math.abs(kappaJsNum - kappaPy);
  const result = {
    nights: nightResults.length,
    compared: compared.length,
    outsideBand: bad.length,
    worstDelta: worst,
    kappaJs: kappaJsNum,
    kappaPy,
    kappaGap,
    scoredEpochs,
    unscoredEpochs,
    cutByLimit
  };
  if (!compared.length) {
    return makeVerdict({ ...base, status: 'NOT_RUN', population, result: null, reason: 'no night had a Python probability file to compare against — parity was not measured' });
  }
  if (bad.length) {
    return makeVerdict({
      ...base,
      status: 'FAIL',
      population,
      result,
      reason: `${bad.length} of ${compared.length} night(s) outside the band, worst max |Δ proba| ${worst.toExponential(2)} > ${PARITY.probaTol}`
    });
  }
  if (kappaGap != null && kappaGap > PARITY.kappaTol) {
    return makeVerdict({
      ...base,
      status: 'FAIL',
      population,
      result,
      reason: `every night within ${PARITY.probaTol} but κ differs by ${kappaGap.toFixed(4)} > ${PARITY.kappaTol} (κ_JS ${kappaJs.toFixed(4)}, κ_Python ${kappaPy.toFixed(4)})`
    });
  }
  if (kappaPyRefusal) {
    return makeVerdict({
      ...base,
      status: 'UNKNOWN',
      population,
      result,
      reason: `every compared night is within ${PARITY.probaTol}, but the κ half of the criterion was not measured: ${kappaPyRefusal}`
    });
  }
  if (kappaJsNum == null) {
    return makeVerdict({
      ...base,
      status: 'UNKNOWN',
      population,
      result,
      reason: `every compared night is within ${PARITY.probaTol}, but κ of the port is not a number${scoredEpochs == null ? '' : ` (${scoredEpochs} epoch(s) with a label scored)`}`
    });
  }
  return makeVerdict({ ...base, status: 'PASS', population, result, reason: null });
}

export function kappaOf(C, K) {
  let n = 0,
    tr = 0;
  const rs = new Float64Array(K),
    cs = new Float64Array(K);
  for (let i = 0; i < K; i++)
    for (let j = 0; j < K; j++) {
      n += C[i][j];
      rs[i] += C[i][j];
      cs[j] += C[i][j];
      if (i === j) tr += C[i][j];
    }
  let pe = 0;
  for (let i = 0; i < K; i++) pe += rs[i] * cs[i];
  pe /= n * n;
  return (tr / n - pe) / (1 - pe);
}

const kappaText = (k, digits) => (Number.isFinite(k) ? k.toFixed(digits) : 'not measured');

/**
 * The Python run from the `out` list of its fold JSON. seqnet.py writes one confusion and the cohort
 * per night, and no night id. Returns the pooled κ and, per cohort, the night count and the labelled
 * epochs of each class (the row sums).
 */
export function pythonFoldOf(out, K) {
  if (!Array.isArray(out)) throw new Error('the Python fold file holds no `out` list');
  const C = Array.from({ length: K }, () => new Float64Array(K));
  const nights = [];
  for (const e of out) {
    const rows = new Array(K).fill(0);
    for (let i = 0; i < K; i++)
      for (let j = 0; j < K; j++) {
        C[i][j] += e.conf[i][j];
        rows[i] += e.conf[i][j];
      }
    nights.push({ cohort: e.cohort, rows });
  }
  return { kappa: kappaOf(C, K), cohorts: cohortSummary(nights, K) };
}

/** Per cohort: the night count and the labelled epochs of each class, from [{ cohort, rows: [K] }]. */
export function cohortSummary(nights, K) {
  const by = {};
  for (const { cohort, rows } of nights) {
    if (!by[cohort]) by[cohort] = { nights: 0, rows: new Array(K).fill(0) };
    by[cohort].nights++;
    for (let i = 0; i < K; i++) by[cohort].rows[i] += rows[i];
  }
  return by;
}

/** null when two cohort summaries describe one set of nights; else the first difference, in words. */
export function populationDifference(js, py) {
  const names = [...new Set([...Object.keys(js), ...Object.keys(py)])].sort();
  for (const c of names) {
    const a = js[c] || { nights: 0, rows: [] },
      b = py[c] || { nights: 0, rows: [] };
    if (a.nights !== b.nights) return `cohort ${c} has ${a.nights} night(s) in the run of the port and ${b.nights} in the Python fold file`;
    for (let i = 0; i < a.rows.length; i++)
      if (a.rows[i] !== b.rows[i]) return `cohort ${c} has ${a.rows[i]} labelled epoch(s) of class ${i} in the run of the port and ${b.rows[i]} in the Python fold file`;
  }
  return null;
}

function run() {
  if (!args.cache || !args.cohorts) {
    console.error('seqnet-eval: --cache <lab-cache> and --cohorts a,b,.. are required');
    process.exit(2);
  }
  const cohorts = String(args.cohorts).split(',');
  const POP = { list: listFeatureCaches, unit: 'cached-nights' };
  const snaps = cohorts.map((c) => ({ cohort: c, snap: snapshotEntries(path.join(args.cache, c), POP) }));
  for (const s of snaps) if (!s.snap.ok) console.error(`  ✕ cohort ${s.cohort}: ${s.snap.reason}`);
  if (!snaps.some((s) => s.snap.ok)) {
    console.error(`seqnet-eval: no cohort cache under ${args.cache} could be enumerated — nothing was read`);
    process.exit(2);
  }
  const account = { skipped: [] };
  const nights = listNights(snaps, account);
  const fold = parseInt(args.fold, 10),
    group = !!meta.group_subjects;
  let test = nights.filter((t) => foldOf(t.cohort, t.id, group) === fold);
  const otherFolds = nights.length - test.length;
  const beforeLimit = test.length;
  if (args.limit) test = test.slice(0, parseInt(args.limit, 10));
  const cutByLimit = beforeLimit - test.length;
  const namesAll = nights.find((t) => t.names).names;
  const rx = meta.drop ? new RegExp(meta.drop) : null;
  const keep = namesAll.map((nm, j) => (rx && rx.test(nm) ? -1 : j)).filter((j) => j >= 0);
  const keepNames = keep.map((j) => namesAll[j]);
  if (meta.names && (meta.names.length !== keepNames.length || meta.names.some((n, i) => n !== keepNames[i])))
    throw new Error("feature names differ from the model's — refusing (a column shift would read as a result)");
  const blockCols = (meta.block_prefixes || ['spo2.', 'pulse.', 'motion.']).map((pre) => keepNames.map((nm, j) => (nm.startsWith(pre) ? j : -1)).filter((j) => j >= 0));
  const logT = Float64Array.from(meta.logT.flat()),
    logPrior = Float64Array.from(meta.logPrior);
  const M = Array.from({ length: K }, () => new Float64Array(K));
  const perCohort = {};
  const results = [];
  const labelRows = [];
  let msTotal = 0,
    epochs = 0,
    scoredEpochs = 0,
    unscoredEpochs = 0;
  for (const t of test) {
    const { X } = tensorise(t, keep, blockCols);
    const t0 = performance.now();
    const r = seqnetForward(model, X, t.n);
    const p = viterbi(r.proba, t.n, K, logT, logPrior);
    msTotal += performance.now() - t0;
    epochs += t.n;
    if (!perCohort[t.cohort]) perCohort[t.cohort] = Array.from({ length: K }, () => new Float64Array(K));
    const Mc = perCohort[t.cohort];
    const rows = new Array(K).fill(0);
    for (let i = 0; i < t.n; i++)
      if (t.y[i] >= 0) {
        M[t.y[i]][p[i]]++;
        Mc[t.y[i]][p[i]]++;
        rows[t.y[i]]++;
        scoredEpochs++;
      } else unscoredEpochs++;
    labelRows.push({ cohort: t.cohort, rows });
    let maxDelta = null;
    if (args.proba) {
      const f = path.join(args.proba, `${t.cohort}~${t.id}.npy`);
      if (fs.existsSync(f)) {
        const py = readNpy(f).data;
        maxDelta = 0;
        for (let i = 0; i < py.length; i++) maxDelta = Math.max(maxDelta, Math.abs(py[i] - r.proba[i]));
      }
    }
    results.push({ cohort: t.cohort, id: t.id, n: t.n, maxDelta });
  }
  const kappaJs = kappaOf(M, K);
  const perClass = [];
  for (let c = 0; c < K; c++) {
    let tp = M[c][c],
      col = 0,
      row = 0;
    for (let i = 0; i < K; i++) {
      col += M[i][c];
      row += M[c][i];
    }
    const P = tp / Math.max(col, 1),
      R = tp / Math.max(row, 1);
    perClass.push(`P${P.toFixed(3)}/R${R.toFixed(3)}/F${((2 * P * R) / Math.max(P + R, 1e-9)).toFixed(3)}`);
  }
  console.log(
    `JS port · fold ${fold} · ${test.length} test nights · ${epochs} epochs · ${(msTotal / 1000).toFixed(1)} s (${(msTotal / Math.max(test.length, 1)).toFixed(0)} ms/night) · kin ${keep.length + 1 + blockCols.length}`
  );
  console.log(`pooled kappa ${kappaText(kappaJs, 4)} | ${['W', 'light', 'deep', 'REM'].map((n, i) => n + ' ' + perClass[i]).join(' | ')}`);
  for (const [c, Mc] of Object.entries(perCohort)) console.log(`  ${c.padEnd(12)} kappa ${kappaText(kappaOf(Mc, K), 3)}`);
  const compared = results.filter((r) => r.maxDelta != null);
  if (compared.length) console.log(`proba vs Python (float16-saved): ${compared.length} nights, max |Δ| ${Math.max(...compared.map((r) => r.maxDelta)).toExponential(2)}`);
  let kappaPy = null,
    kappaPyRefusal = null;
  if (args['python-fold']) {
    const py = pythonFoldOf(JSON.parse(fs.readFileSync(args['python-fold'], 'utf8')).out, K);
    const diff = populationDifference(cohortSummary(labelRows, K), py.cohorts);
    if (diff) {
      kappaPyRefusal = `the Python fold file does not describe the nights that the port scored (${diff})`;
      console.log(`kappa: no gap is taken — ${kappaPyRefusal}`);
    } else {
      kappaPy = py.kappa;
      console.log(`kappa: JS ${kappaText(kappaJs, 4)} vs Python ${kappaText(kappaPy, 4)} (gap ${kappaText(Math.abs(kappaJs - kappaPy), 4)})`);
    }
  }
  const v = parityVerdict(results, {
    kappaJs,
    kappaPy,
    kappaPyRefusal,
    scoredEpochs,
    unscoredEpochs,
    cutByLimit,
    evidence: [args.weights, args.proba, args['python-fold']].filter(Boolean)
  });
  console.log(`verdict: ${v.status}${v.reason ? ' — ' + v.reason : ''}`);
  /* ── THE POPULATION EVERY FIGURE ABOVE WAS TAKEN OVER ─────────────────────────────────────────── */
  const offered = snaps.reduce((a, s) => a + (s.snap.ok ? s.snap.n : 0), 0);
  console.log(
    `  population: ${offered} cached night(s) offered by ${snaps.filter((s) => s.snap.ok).length} of ${snaps.length} cohort cache(s); ${test.length} scored` +
      `; ${account.skipped.length} marked skipped in the cache${account.skipped.length ? ` (${account.skipped.join(', ')})` : ''}` +
      `; ${otherFolds} in another fold; ${cutByLimit} cut by --limit` +
      `; ${scoredEpochs} epoch(s) with a label scored, ${unscoredEpochs} without a label left out`
  );
  for (const { cohort, snap } of snaps) {
    if (!snap.ok) continue;
    const population = populationVerdict(snap, snapshotEntries(path.join(args.cache, cohort), POP), { tool: 'tools/seqnet-eval.mjs', evidence: ['tools/seqnet-eval.mjs'] });
    const rule = ruleLine(population);
    if (rule) console.log(`  ${rule}`);
    console.log(`POPULATION ${JSON.stringify(population)}`);
  }
  if (args.verdict) {
    fs.writeFileSync(args.verdict, JSON.stringify(v, null, 2) + '\n');
    console.log(`→ ${args.verdict}`);
  }
  process.exit(v.status === 'PASS' ? 0 : 1);
}

export function verdictSample() {
  const nights = [
    { cohort: 'a', id: '1', n: 900, maxDelta: 4e-4 },
    { cohort: 'a', id: '2', n: 850, maxDelta: 9e-4 }
  ];
  return parityVerdict(nights, {
    kappaJs: 0.5,
    kappaPy: 0.501,
    evidence: ['--verdict-sample: planted per-night deltas, no model read'],
    commit: null,
    commitReason: '--verdict-sample: planted nights, no model read, no code identity claimed'
  });
}

function selftest() {
  let pass = 0;
  const fails = [];
  const ok = (c, w) => {
    if (c) pass++;
    else fails.push(w);
  };
  const AT = { commit: null, commitReason: 'selftest', evidence: ['selftest: planted per-night deltas, no model read'] };
  const good = [
    { cohort: 'a', id: '1', n: 10, maxDelta: 1e-3 },
    { cohort: 'b', id: '2', n: 10, maxDelta: 1.9e-3 }
  ];
  ok(parityVerdict(good, { kappaJs: 0.5, kappaPy: 0.501, ...AT }).status === 'PASS', 'PASS: every night within 2e-3 and κ within 0.002');
  ok(parityVerdict(good, { kappaJs: 0.5, kappaPy: 0.51, ...AT }).status === 'FAIL', 'FAIL: nights fine but κ gap 0.01');
  const bad = [...good, { cohort: 'c', id: '3', n: 10, maxDelta: 2.1e-3 }];
  const vb = parityVerdict(bad, { kappaJs: 0.5, kappaPy: 0.5, ...AT });
  ok(vb.status === 'FAIL' && /1 of 3/.test(vb.reason), `FAIL: one night at 2.1e-3 is named: ${vb.reason}`);
  const none = [{ cohort: 'a', id: '1', n: 10, maxDelta: null }];
  const vn = parityVerdict(none, { kappaJs: 0.5, ...AT });
  ok(vn.status === 'NOT_RUN' && vn.population.checked === 0 && vn.population.excluded === 1, 'NOT_RUN: nothing compared is never a pass');
  ok(parityVerdict(good, { kappaJs: 0.5, ...AT }).status === 'PASS', 'PASS without a Python κ: the per-night band alone decides, κ gap is null');
  /* reviewer item 684 */
  const refuses = (fn) => {
    try {
      fn();
      return '';
    } catch (e) {
      return String(e.message);
    }
  };
  const y = labelsOf([1, -1, 3, 0], 4, 4, 'a/1');
  ok(y[0] === 1 && y[1] === -1 && y[2] === 3 && y[3] === 0, 'labels: classes and the absence mark are kept as they are');
  ok(/label null at epoch 1/.test(refuses(() => labelsOf([1, null], 2, 4, 'a/1'))), 'labels: a null is refused by name, never read as wake');
  ok(/label "x" at epoch 0/.test(refuses(() => labelsOf(['x'], 1, 4, 'a/1'))), 'labels: a word is refused');
  ok(
    /label 4 at epoch 0/.test(refuses(() => labelsOf([4], 1, 4, 'a/1'))) && /label 1.5 /.test(refuses(() => labelsOf([1.5], 1, 4, 'a/1'))),
    'labels: a class outside 0..K-1 and a fraction are refused'
  );
  ok(
    /2 label\(s\) for 3 epoch/.test(refuses(() => labelsOf([0, 1], 3, 4, 'a/1'))) && /no label list/.test(refuses(() => labelsOf(null, 3, 4, 'a/1'))),
    'labels: a short list and an absent list are refused'
  );
  const vNaN = parityVerdict(good, { kappaJs: NaN, scoredEpochs: 0, unscoredEpochs: 20, ...AT });
  ok(vNaN.status === 'UNKNOWN' && vNaN.result.kappaJs === null && /0 epoch\(s\) with a label scored/.test(vNaN.reason), `UNKNOWN: no labelled epoch is never a PASS: ${vNaN.reason}`);
  const vRef = parityVerdict(good, { kappaJs: 0.5, kappaPyRefusal: 'the Python fold file does not describe the nights that the port scored (cohort a has 1 night(s) ...)', ...AT });
  ok(vRef.status === 'UNKNOWN' && vRef.result.kappaGap === null && /cohort a has 1 night/.test(vRef.reason), 'UNKNOWN: a Python kappa over other nights gives no gap and no PASS');
  ok(parityVerdict(bad, { kappaJs: NaN, kappaPyRefusal: 'x', ...AT }).status === 'FAIL', 'FAIL stays FAIL: a night outside the band decides before the kappa half');
  const vCut = parityVerdict(good, { kappaJs: 0.5, cutByLimit: 3, ...AT });
  ok(vCut.population.eligible === 5 && vCut.population.excluded === 3 && vCut.result.cutByLimit === 3, 'a --limit cut stays in the eligible count');
  const conf = (a, b) => [
    [a, 0],
    [0, b]
  ];
  const py = pythonFoldOf(
    [
      { cohort: 'a', conf: conf(3, 2) },
      { cohort: 'a', conf: conf(1, 1) },
      { cohort: 'b', conf: conf(0, 4) }
    ],
    2
  );
  const js = cohortSummary(
    [
      { cohort: 'a', rows: [3, 2] },
      { cohort: 'a', rows: [1, 1] },
      { cohort: 'b', rows: [0, 4] }
    ],
    2
  );
  ok(
    py.cohorts.a.nights === 2 && py.cohorts.a.rows[0] === 4 && Math.abs(py.kappa - 1) < 1e-12 && populationDifference(js, py.cohorts) === null,
    'the Python fold: same nights by cohort, night count and class rows'
  );
  const jsLimit = cohortSummary(
    [
      { cohort: 'a', rows: [3, 2] },
      { cohort: 'b', rows: [0, 4] }
    ],
    2
  );
  ok(/cohort a has 1 night\(s\) in the run of the port and 2 in the Python fold file/.test(populationDifference(jsLimit, py.cohorts)), 'the Python fold: a --limit cut is a different set of nights');
  const jsRows = cohortSummary(
    [
      { cohort: 'a', rows: [3, 2] },
      { cohort: 'a', rows: [1, 2] },
      { cohort: 'b', rows: [0, 4] }
    ],
    2
  );
  ok(
    /cohort a has 4 labelled epoch\(s\) of class 1 in the run of the port and 3 /.test(populationDifference(jsRows, py.cohorts)),
    'the Python fold: equal night counts with other labels are a different set'
  );
  ok(
    /cohort c has 0 night\(s\) in the run of the port and 1 /.test(populationDifference(cohortSummary([], 2), pythonFoldOf([{ cohort: 'c', conf: conf(1, 1) }], 2).cohorts)),
    'the Python fold: a cohort of one side only is named'
  );
  ok(/no `out` list/.test(refuses(() => pythonFoldOf(undefined, 2))), 'the Python fold: a file with no out list is refused');
  const v = verdictSample();
  ok(v.schema === 'tepna.verdict/1' && v.status === 'PASS' && v.criterion.direction === 'eq' && v.population.eligible === 2, 'the sample is a valid PASS object');
  ok(
    Math.abs(
      kappaOf(
        [
          [5, 0],
          [0, 5]
        ],
        2
      ) - 1
    ) < 1e-12 &&
      Math.abs(
        kappaOf(
          [
            [5, 5],
            [5, 5]
          ],
          2
        )
      ) < 1e-12,
    'κ: perfect = 1, chance = 0'
  );
  if (fails.length) {
    console.error(`seqnet-eval selftest: ${fails.length} failed, ${pass} passed`);
    for (const f of fails) console.error('  ✗ ' + f);
    process.exit(1);
  }
  console.log(`seqnet-eval: all ${pass} selftests passed`);
}

// Dispatch only when run as the entry point, so tests can import parityVerdict without starting a run.
const isMain = isCliEntry(import.meta.url);
if (isMain) {
  if (process.argv.includes('--selftest')) selftest();
  else if (process.argv.includes('--verdict-sample')) console.log(JSON.stringify(verdictSample(), null, 2));
  else run();
}
