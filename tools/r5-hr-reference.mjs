/*
 * tools/r5-hr-reference.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * R5 (TCH-REFERENCE-VALIDATION §7) on the HR triplet — and the answer is that IT CANNOT BE RUN.
 * This tool exists to PROVE that, and to salvage the one thing that can.
 *
 * TCH-REFERENCE-VALIDATION worked because CPAP is a genuine FOURTH device: its error is independent
 * of the two estimates it judges. That is what let it measure ρ(err_ECG, err_PPG) = 0.42 and expose the
 * violated independence assumption.
 *
 * The HR triplet is {ECGDex, PpgDex, OxyDex}, and its "closest thing to truth" — the chest-ECG
 * Pan–Tompkins leg — IS ONE OF THE THREE CORNERS. That is fatal, and not for the obvious reason.
 *
 *   The obvious problem: measuring the other two against E makes their errors share a term,
 *       e_P = err_P − err_E ,   e_O = err_O − err_E
 *   so even under perfect independence ρ(e_P, e_O) > 0. The apparent fix is to test the measured ρ
 *   against the ρ expected from the shared reference alone:
 *       ρ₀ = σ_E² / √( (σ_P²+σ_E²)(σ_O²+σ_E²) )
 *
 *   THAT FIX DOES NOT WORK — the null IS the measurement:
 *       var(P−O) = var(e_P − e_O) = var(e_P) + var(e_O) − 2·cov(e_P, e_O)
 *       σ_E²(TCH) = [var(E−P) + var(E−O) − var(P−O)] / 2  ≡  cov(e_P, e_O)      ← IDENTITY
 *   Substituting gives ρ₀ ≡ ρ_measured. Verified on the committed corpus to 6.7e-14. The excess is
 *   exactly zero BY ALGEBRA, NOT BY DATA, so the test has ZERO POWER: it cannot detect dependence even
 *   if the dependence is enormous. Reporting a "no excess correlation" result would be meaningless — and
 *   reporting a positive one would FABRICATE TCH-REFERENCE-VALIDATION's Finding B.
 *
 *   The same collapse makes the σ comparison vacuous: TCH reproduces the pairwise variances by
 *   construction, so σ_measured(X)² = σ_X² + σ_E² is an identity too.
 *
 * ⇒ RULE: a three-cornered hat CANNOT be validated using one of its OWN corners as the reference.
 *   Validation requires a genuinely external Nth device. (One is one cable away — CPAPDex's `_SA2.edf`
 *   already carries a `Pulse.1s` lane, currently all −1: the "no oximeter connected" sentinel.)
 *
 * WHAT THIS TOOL DOES SALVAGE — bias. The hat has NO bias term at all, so bias is information it does
 * not encode, and measuring it against the ECG is NOT circular. The 2026-07-12 run on 17 nights read
 * OxyDex as ≈0.36 bpm low (R5-HR-TRIPLET-FOLLOWUPS reads that as an estimator confound). That run's
 * gate dropped only a HIGH corner. On the 127 complete nights of 2026-12-12, under the two-sided gate,
 * the gated OxyDex bias is +0.008 bpm and the PPG bias −0.004 bpm. Every σ the fleet publishes is
 * blind to bias either way. The tool prints the numbers and claims no direction in advance.
 *
 * A night that lacks a corner is skipped under a named cause (58 of 185 on 2026-12-12); before HXT-7
 * the first such night threw ENOENT and nothing printed.
 *
 * Read-only against uploads/trio/. No bundle, no ledger, no manifestHash move.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { NIGHT_RE, populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { trioFoldDir } from './trio-dir.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const TRIO = trioFoldDir(REPO);
export const CORNERS = ['ECGDex', 'PpgDex', 'OxyDex'];
export const GATE_BPM = 10;

// Below two samples a spread does not exist, and over no samples a mean does not exist: both are null.
export const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const vr = (a) => {
  if (a.length < 2) return null;
  const m = mean(a);
  return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1);
};
export const sd = (a) => {
  const v = vr(a);
  return v == null ? null : Math.sqrt(v);
};
const pearson = (x, y) => {
  const n = x.length,
    mx = mean(x),
    my = mean(y);
  let sxy = 0,
    sx = 0,
    sy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx,
      dy = y[i] - my;
    sxy += dx * dy;
    sx += dx * dx;
    sy += dy * dy;
  }
  return sx > 0 && sy > 0 ? sxy / Math.sqrt(sx * sy) : null;
};
// TCH: σ_A² = [var(A−B) + var(A−C) − var(B−C)] / 2   (the classic ρ=0 solve the fleet ships)
export function tch(E, P, O) {
  const d = (X, Y) => X.map((v, i) => v - Y[i]);
  const vEP = vr(d(E, P)),
    vEO = vr(d(E, O)),
    vPO = vr(d(P, O));
  const s = (a, b, c) => {
    if (a == null || b == null || c == null) return null;
    const v = (a + b - c) / 2;
    return v > 0 ? Math.sqrt(v) : null;
  };
  return { ecg: s(vEP, vEO, vPO), ppg: s(vEP, vPO, vEO), oxy: s(vEO, vPO, vEP) };
}

/* ── load the committed corpus, aligned on the 5-min epoch grid ── */
// One corner's epochs keyed by 5-min slot. An epoch with no hr stays out. An epoch with no finite key
// stays out and counts as unkeyed. An epoch on a key already held replaces it and counts as collapsed.
export function epochMap(j) {
  const m = new Map();
  let collapsed = 0,
    unkeyed = 0;
  for (const e of (j.timeseries || {}).epochs || []) {
    if (e.hr == null) continue;
    const k = e.tMs != null ? Math.round(e.tMs / 300000) * 5 : e.tMin; // `tMs` first: `tMin` counts from each leg’s own start
    if (!Number.isFinite(k)) {
      unkeyed++;
      continue;
    }
    if (m.has(k)) collapsed++;
    m.set(k, e.hr);
  }
  return { m, collapsed, unkeyed };
}

// One night: all three corners, or a named cause. A night that lacks a corner is skipped, never a crash.
export function loadNight(dir, n, read = readFileSync) {
  const maps = {};
  const absent = [];
  for (const c of CORNERS) {
    let text;
    try {
      text = read(`${dir}/${n}/${c}_${n}.node-export.json`, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        absent.push(c);
        continue;
      }
      return { n, cause: 'unreadable export', detail: `${c}: ${err.code ?? err.message}` };
    }
    try {
      maps[c] = epochMap(JSON.parse(text));
    } catch (err) {
      return { n, cause: 'unparseable export', detail: `${c}: ${err.message}` };
    }
  }
  if (absent.length) return { n, cause: 'absent corner', detail: absent.join(', ') };
  return { n, maps };
}

// A night is a directory under uploads/trio/. A file there (a batch ledger) is not a night.
export const nightDirs = (entries) =>
  entries
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

export function align(nights) {
  const E = [],
    P = [],
    O = [],
    NIGHT = [];
  const skipped = {};
  let collapsed = 0,
    unkeyed = 0,
    complete = 0;
  for (const r of nights) {
    if (!r.maps) {
      skipped[r.cause] = r.cause in skipped ? skipped[r.cause] + 1 : 1;
      continue;
    }
    complete++;
    const { ECGDex: e, PpgDex: p, OxyDex: o } = r.maps;
    collapsed += e.collapsed + p.collapsed + o.collapsed;
    unkeyed += e.unkeyed + p.unkeyed + o.unkeyed;
    for (const k of [...e.m.keys()].filter((k) => p.m.has(k) && o.m.has(k)).sort((a, b) => a - b)) {
      E.push(e.m.get(k));
      P.push(p.m.get(k));
      O.push(o.m.get(k));
      NIGHT.push(r.n);
    }
  }
  return { E, P, O, NIGHT, skipped, collapsed, unkeyed, complete };
}

// the #36 artifact gate: drop an epoch where ONE corner disagrees with BOTH others by >10 bpm, on
// EITHER side. Before HXT-7 only the high side dropped, so a low outlier stayed in (Shrike 638 F1).
export function keepEpoch(e, p, o, bpm = GATE_BPM) {
  const out = (x, a, b) => x - Math.max(a, b) > bpm || Math.min(a, b) - x > bpm;
  return !(out(e, p, o) || out(p, e, o) || out(o, e, p));
}

const fx = (x, d) => (x == null ? '—' : x.toFixed(d));
const sg = (x, d) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(d)}`);
const pct = (a, b) => (a == null || b == null || a === 0 ? '—' : `${(((b - a) / a) * 100).toFixed(0)}%`);
// What the gate did to a bias, read off the two numbers, never asserted in advance.
export const gateEffect = (a, b) => (a == null || b == null ? 'no bias to compare' : Math.abs(b) < Math.abs(a) ? 'the gate shrinks it' : 'the gate does not shrink it');

export function stats(data, idx) {
  const e = idx.map((i) => data.E[i]),
    p = idx.map((i) => data.P[i]),
    o = idx.map((i) => data.O[i]);
  const errP = p.map((v, i) => v - e[i]); // PPG error vs the chest-ECG reference
  const errO = o.map((v, i) => v - e[i]); // OxyDex error vs the chest-ECG reference
  const nights = [...new Set(idx.map((i) => data.NIGHT[i]))].sort();
  return { n: idx.length, nights, biasP: mean(errP), biasO: mean(errO), sP: sd(errP), sO: sd(errO), tch: tch(e, p, o), rho: pearson(errP, errO) };
}

function report(label, s) {
  const t = s.tch;
  const span = s.nights.length ? `${s.nights[0]} → ${s.nights[s.nights.length - 1]}` : 'no night';
  console.log(`\n════ ${label}  (n = ${s.n} epochs, ${s.nights.length} nights, ${span}) ════`);

  console.log('\n  A · BIAS vs the chest-ECG reference — TCH is BLIND to this by construction');
  console.log('     corner    bias (bpm)   |   TCH reports (σ only)');
  console.log(`     PpgDex   ${sg(s.biasP, 3)}        |   σ = ${fx(t.ppg, 2)}  (no bias term exists)`);
  console.log(`     OxyDex   ${sg(s.biasO, 3)}        |   σ = ${fx(t.oxy, 2)}`);

  console.log('\n  B · σ: measured-against-reference vs the reference-free TCH estimate');
  console.log('     corner    σ_measured = SD(X − ECG)      σ_TCH      note');
  console.log(`     PpgDex        ${fx(s.sP, 2)}                    ${fx(t.ppg, 2)}       σ_measured = √(σ_PPG² + σ_ECG²) → an UPPER BOUND`);
  console.log(`     OxyDex        ${fx(s.sO, 2)}                    ${fx(t.oxy, 2)}       same`);
  console.log(`     ECGDex         —  (it IS the reference — CIRCULAR)   ${fx(t.ecg, 2)}       UNVALIDATABLE here`);

  console.log('\n  C · INDEPENDENCE — ⚠️ THIS TEST IS VACUOUS ON THIS TRIPLET. It is printed to PROVE that.');
  // The obvious correction: even under perfect independence, sharing −err_ECG induces
  //     ρ₀ = σ_E² / √((σ_P²+σ_E²)(σ_O²+σ_E²))
  // It does NOT work, because σ_E²(TCH) ≡ cov(e_P, e_O) — an ALGEBRAIC IDENTITY (see the header).
  // So ρ₀ ≡ ρ_measured, always, and the excess is exactly zero regardless of the data.
  const sE = t.ecg,
    sPt = t.ppg,
    sOt = t.oxy;
  let rho0 = null;
  if (sE != null && sPt != null && sOt != null) rho0 = (sE * sE) / Math.sqrt((sPt * sPt + sE * sE) * (sOt * sOt + sE * sE));
  console.log(`     measured  ρ(err_PPG, err_OXY)                        = ${fx(s.rho, 6)}`);
  console.log(`     null      ρ₀ from the shared reference alone         = ${fx(rho0, 6)}`);
  if (s.rho != null && rho0 != null) {
    console.log(`     excess    = ${(s.rho - rho0).toExponential(1)}  ← FLOATING-POINT ZERO, BY ALGEBRA, NOT BY DATA`);
    console.log(`     ⇒ the test has EXACTLY ZERO POWER: it cannot detect dependence even if it is enormous.`);
    console.log(`       A hat cannot be validated using one of its OWN corners as the reference. An external`);
    console.log(`       Nth device is required — see the brief §4 (connect the ResMed oximeter).`);
  }
}

function main() {
  const popBefore = snapshotNights(TRIO);
  if (!popBefore.ok) {
    console.error(`refused: ${popBefore.reason} — ${TRIO}`);
    console.log('POPULATION ' + JSON.stringify(populationVerdict(popBefore, popBefore, { tool: 'tools/r5-hr-reference.mjs', evidence: ['tools/r5-hr-reference.mjs'] })));
    process.exit(2);
  }
  const entries = readdirSync(TRIO, { withFileTypes: true });
  const offered = nightDirs(entries);
  const data = align(offered.map((n) => loadNight(TRIO, n)));
  const skips = Object.entries(data.skipped).map(([c, k]) => `${k} ${c}`);
  console.log(
    `nights: ${offered.length} offered (${entries.length - offered.length} other entries) · ${data.complete} with all three corners · ${skips.length ? `skipped: ${skips.join(', ')}` : 'none skipped'}`
  );
  console.log(`epochs: ${data.E.length} on a key all three corners hold · ${data.collapsed} collapsed onto a held 5-min key · ${data.unkeyed} with no key`);
  /* The population of the walk, before the empty-run exit: a run with no common epoch still walked it. */
  const population = populationVerdict(popBefore, snapshotNights(TRIO), { tool: 'tools/r5-hr-reference.mjs', evidence: ['tools/r5-hr-reference.mjs'] });
  const populationRule = ruleLine(population);
  if (populationRule) console.log(populationRule);
  console.log('POPULATION ' + JSON.stringify(population));
  if (!data.E.length) {
    console.error('✗ r5-hr-reference: no epoch holds all three corners, so no bias and no σ exist to report');
    process.exitCode = 2;
    return;
  }
  const idx = data.E.map((_, i) => i);
  const keep = idx.map((i) => keepEpoch(data.E[i], data.P[i], data.O[i]));
  const all = stats(data, idx);
  const gated = stats(
    data,
    idx.filter((i) => keep[i])
  );
  report('UNGATED — every epoch', all);
  report('ARTIFACT-GATED (#36 cross-corner gate, both sides)', gated);

  console.log(`\n\n════ R5 result (no pre-stated bar, so no verdict) ════`);
  console.log(`  epochs: ${all.n} → ${gated.n} after the artifact gate (${all.n - gated.n} dropped, ${((100 * (all.n - gated.n)) / all.n).toFixed(1)}%)`);
  console.log(`\n  THE ONE NON-VACUOUS RESULT — BIAS (TCH has no bias term, so this is information it does not encode)`);
  console.log(`    PpgDex:  ${sg(all.biasP, 3)} → ${sg(gated.biasP, 3)} bpm   (${gateEffect(all.biasP, gated.biasP)})`);
  console.log(`    OxyDex:  ${sg(all.biasO, 3)} → ${sg(gated.biasO, 3)} bpm   (${gateEffect(all.biasO, gated.biasO)})`);
  console.log(`    Every σ the fleet publishes is blind to this by construction.`);

  console.log(`\n  ⚠️ The gate's effect on agreement is PARTLY CIRCULAR — do NOT cite it as validation:`);
  console.log(`    σ_measured(PPG):  ${fx(all.sP, 2)} → ${fx(gated.sP, 2)}   (${pct(all.sP, gated.sP)})`);
  console.log(`    σ_measured(OXY):  ${fx(all.sO, 2)} → ${fx(gated.sO, 2)}   (${pct(all.sO, gated.sO)})`);
  console.log(`    The gate is DEFINED by cross-corner disagreement, so measuring cross-corner agreement after it`);
  console.log(`    is close to tautological. The gate's real evidence is the SQI channel it does NOT use`);
  console.log(`    (TRIO-ARTIFACT-GATE §1: burst epochs at SQI 0.37-0.45 vs a 0.52 baseline, beat count doubling).`);

  const { ppg, ecg } = gated.tch;
  const root = ppg != null && ecg != null ? Math.sqrt(ppg ** 2 + ecg ** 2).toFixed(2) : '—';
  console.log(`\n  σ_TCH vs σ_measured is ALSO an identity here (TCH reproduces the pairwise variances by`);
  console.log(`  construction): sqrt(${fx(ppg, 2)}^2 + ${fx(ecg, 2)}^2) = ${root} = the measured ${fx(gated.sP, 2)}. It validates NOTHING.`);
}

export function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (cond, msg) => {
    if (cond) pass++;
    else {
      fail++;
      console.log(`  ✗ ${msg}`);
    }
  };
  // F1: the gate drops a corner 20 bpm out on EITHER side, in every corner position.
  ok(!keepEpoch(80, 60, 60) && !keepEpoch(60, 80, 60) && !keepEpoch(60, 60, 80), 'a high corner drops');
  ok(!keepEpoch(40, 60, 60), 'a low ECG corner drops');
  ok(!keepEpoch(60, 40, 60), 'a low PPG corner drops');
  ok(!keepEpoch(60, 60, 40), 'a low OxyDex corner drops');
  ok(keepEpoch(70, 60, 60) && keepEpoch(50, 60, 60) && keepEpoch(60, 60, 60), 'exactly 10 bpm out stays in, on both sides');
  ok(keepEpoch(60, 50, 70), 'a 20 bpm spread with the middle corner 10 from each stays in');
  // F2: no samples give no mean, one sample gives no spread, and the hat refuses below two epochs.
  ok(mean([]) === null && sd([]) === null && sd([5]) === null, 'empty and single-sample statistics are null');
  ok(Math.abs(sd([1, 3]) - Math.SQRT2) < 1e-12 && mean([1, 3]) === 2, 'two samples give a real mean and spread');
  const t1 = tch([60], [61], [62]);
  ok(t1.ecg === null && t1.ppg === null && t1.oxy === null, 'one epoch gives no TCH σ');
  // F3: a collapsed key and an unkeyed epoch count; an absent hr stays out.
  const em = epochMap({ timeseries: { epochs: [{ tMin: 0, hr: 60 }, { tMin: 0, hr: 100 }, { tMs: 600000, hr: 70 }, { hr: 80 }, { tMin: 5, hr: null }] } });
  ok(em.collapsed === 1 && em.m.get(0) === 100, 'a second epoch on one key counts as collapsed');
  ok(em.m.get(10) === 70 && em.unkeyed === 1 && !em.m.has(5) && em.m.size === 2, 'tMs keys, an unkeyed epoch counts, an absent hr stays out');
  ok(epochMap({}).m.size === 0, 'an export with no timeseries gives no epoch');
  // The corpus crash: a night that lacks a corner is skipped under a named cause.
  const ex = (hr) =>
    JSON.stringify({
      timeseries: {
        epochs: [
          { tMin: 0, hr },
          { tMin: 5, hr: hr + 1 }
        ]
      }
    });
  const reader = (files) => (path) => {
    const hit = Object.keys(files).find((k) => path.endsWith(k));
    if (!hit || files[hit] === undefined) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
    if (files[hit] instanceof Error) throw files[hit];
    return files[hit];
  };
  const full = { 'ECGDex_N.node-export.json': ex(60), 'PpgDex_N.node-export.json': ex(62), 'OxyDex_N.node-export.json': ex(59) };
  const good = loadNight('/r', 'N', reader(full));
  ok(good.maps && good.maps.OxyDex.m.get(5) === 60, 'a full night loads all three corners');
  const noPpg = loadNight('/r', 'N', reader({ ...full, 'PpgDex_N.node-export.json': undefined }));
  ok(noPpg.cause === 'absent corner' && noPpg.detail === 'PpgDex', 'an absent corner skips the night and names the corner');
  const denied = loadNight('/r', 'N', reader({ ...full, 'ECGDex_N.node-export.json': Object.assign(new Error('denied'), { code: 'EACCES' }) }));
  ok(denied.cause === 'unreadable export' && /EACCES/.test(denied.detail), 'a failed read names its error, not an absence');
  const torn = loadNight('/r', 'N', reader({ ...full, 'OxyDex_N.node-export.json': '{"timeseries":' }));
  ok(torn.cause === 'unparseable export' && /OxyDex/.test(torn.detail), 'a torn export is unparseable, not absent');
  const al = align([good, noPpg, denied, noPpg, torn, good]);
  ok(
    al.complete === 2 && al.E.length === 4 && al.skipped['absent corner'] === 2 && al.skipped['unreadable export'] === 1 && al.skipped['unparseable export'] === 1,
    'align counts complete and skipped nights by cause'
  );
  const dirent = (name, dir) => ({ name, isDirectory: () => dir });
  ok(nightDirs([dirent('2026-07-02', true), dirent('trio-batch-verdicts.json', false), dirent('2026-07-01', true)]).join() === '2026-07-01,2026-07-02', 'only a directory is a night, in date order');
  const none = align([noPpg]);
  ok(none.E.length === 0 && none.complete === 0, 'no complete night gives no epoch');
  // Shrike's case: one +20 and one −20 PPG outlier. Both drop, and the gated PPG bias returns to 0.
  const d = { E: [60, 60, 60, 60], P: [60, 80, 40, 60], O: [60, 60, 60, 60], NIGHT: ['a', 'a', 'b', 'b'] };
  const idx = [0, 1, 2, 3].filter((i) => keepEpoch(d.E[i], d.P[i], d.O[i]));
  const g = stats(d, idx);
  ok(idx.length === 2 && g.biasP === 0 && g.nights.join() === 'a,b', 'the gate drops both outliers and the gated bias is 0');
  ok(
    gateEffect(-6.667, -0.36) === 'the gate shrinks it' && gateEffect(0, -6.667) === 'the gate does not shrink it' && gateEffect(null, 1) === 'no bias to compare',
    'the gate-effect label reads the two numbers'
  );
  console.log(`r5-hr-reference selftest: ${pass} assertions passed, ${fail} failed`);
  return fail === 0;
}

/** The verdict object over a made-up snapshot of three nights, for the adoption gate. It reads no fold. */
export function verdictSample() {
  const at = '2026-10-25T00:00:00Z';
  const nights = ['2026-06-11', '2026-06-12', '2026-06-13'];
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
  return populationVerdict(snap, snap, { tool: 'tools/r5-hr-reference.mjs', at, evidence: ['tools/r5-hr-reference.mjs'] });
}

if (isCliEntry(import.meta.url)) {
  const args = process.argv.slice(2);
  const bad = args.find((a) => a !== '--selftest' && a !== '--verdict-sample');
  if (bad !== undefined) {
    console.error(`✗ r5-hr-reference: unknown flag ${bad} (it accepts --selftest and --verdict-sample)`);
    process.exit(2);
  }
  if (args.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    process.exit(0);
  }
  if (args.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  main();
}
