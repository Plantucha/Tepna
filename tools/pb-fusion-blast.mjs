#!/usr/bin/env node
/*
 * tools/pb-fusion-blast.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * DOES OXYDEX'S ALWAYS-ON `periodic_breathing` CHANNEL INFLATE AN INTEGRATOR CORROBORATION COUNT?
 * (OXYDEX-PB-OVERCALL-2026-07-31-BRIEF §3.4 / §4 item 4.)
 *
 * The parent brief established (§5.2) that OxyDex emits `periodic_breathing` on 36 of 37 nights and
 * that the detector is, to a good approximation, measuring mild hypoxemia burden rather than
 * periodicity. §3.4 then asks the fusion-layer question, by analogy with `integrator-dsp` §3.1 (a
 * second oximeter must not double the apnea index): what does a channel that is on almost every
 * night do to a rule whose whole job is counting how many independent signals agree?
 *
 * THE MEASUREMENT IS A COUNTERFACTUAL, NOT A HEAD-COUNT. Reporting "PB corroborated on N nights"
 * answers nothing — the informative quantity is how many of those N survive REMOVING the always-on
 * observer. So each night is fused TWICE against the SHIPPED `fusePeriodicBreathing`:
 *   (a) as recorded;
 *   (b) with OxyDex's `periodic_breathing` events stripped and nothing else changed.
 * The gap between (a) and (b) is the leg's entire contribution to the decision. `conf` is reported
 * the same way — the noisy-OR uplift the always-on leg adds to every block it joins.
 *
 * NO REIMPLEMENTATION. It co-loads `integrator-dsp.js` and drives `adaptEnvelopeNode` +
 * `fusePeriodicBreathing` — the same seam `tests/dex-tests.js` and `tools/regen-integrator-goldens.mjs`
 * reach them through. A private copy of the fusion rule would measure the copy.
 *
 * SCOPE, STATED SO IT IS NOT OVER-READ. `_pbObserver` admits three nodes; this pairs OxyDex with
 * CPAPDex only. The ECGDex cardiac-CVHR leg reads `apnea.cvhrIndex`, and the committed trio ECGDex
 * exports (generated 2026-07-12) carry NO `apnea` block at all — that block landed 2026-07-23
 * (`11091ef`), so its absence here is corpus staleness, NOT a dead leg. A re-run of
 * `tools/trio-batch.mjs` would exercise it; until then this tool reports the ECGDex leg as
 * unexercised rather than as inert, and says so in the output.
 *
 * USAGE
 *   node tools/pb-fusion-blast.mjs --cpap <cpap-exports.json> [--dir uploads/trio] [--json]
 *     --selftest   known-answer checks on synthetic records (no corpus, no I/O)
 *
 * `--cpap` takes the CPAPDex export corpus in the shape `tools/pb-agreement.mjs` consumes:
 * `{ exports: [ <ganglior.node-export>, … ] }`, each carrying a `_day` key (YYYYMMDD or YYYY-MM-DD).
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { gitCommitOf, notCovered, populationVerdict, ruleLine, snapshotEntries, snapshotNights } from './corpus-scope-core.mjs';
import vm from 'node:vm';
import { trioFoldDir } from './trio-dir.mjs';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const argv = process.argv.slice(2);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const AS_JSON = argv.includes('--json');
const SELFTEST = argv.includes('--selftest');
const DIR = opt('--dir', trioFoldDir(ROOT, { flag: '--dir' }));
const CPAP = opt('--cpap', null);

/* ── the Integrator realm ────────────────────────────────────────────────────────────────────
   Identical recipe to `tools/regen-integrator-goldens.mjs`: classicify + run the spine in load
   order (clock.js BEFORE integrator-dsp.js — the delegating DSP aliases DexClock.parseTimestamp at
   load), then read the fusion functions off the context the way the equivalence gate's runner does.
   `dataset: {}` on the element stub is load-bearing: metric-registry.js sets `b.dataset.mode`. */
function realm() {
  const DexBuild = require(join(ROOT, 'tools/build-core.js'));
  const el = () => ({
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    addEventListener() {},
    setAttribute() {},
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    insertAdjacentHTML() {},
    get textContent() {
      return '';
    },
    set textContent(v) {},
    get innerHTML() {
      return '';
    },
    set innerHTML(v) {},
    getContext: () => null
  });
  const sb = {
    console,
    Date,
    Math,
    JSON,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    Object,
    Array,
    String,
    Number,
    Error,
    Float32Array,
    Float64Array,
    Int16Array,
    Int32Array,
    Uint8Array,
    ArrayBuffer,
    DataView,
    TextDecoder,
    TextEncoder,
    setTimeout,
    clearTimeout,
    performance,
    URL,
    crypto,
    RegExp,
    Map,
    Set,
    Symbol,
    Promise,
    document: {
      createElement: el,
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      head: el(),
      body: el(),
      documentElement: el()
    },
    navigator: { userAgent: 'node' },
    localStorage: {
      _m: new Map(),
      getItem(k) {
        return this._m.has(k) ? this._m.get(k) : null;
      },
      setItem(k, v) {
        this._m.set(k, String(v));
      },
      removeItem(k) {
        this._m.delete(k);
      },
      clear() {
        this._m.clear();
      }
    }
  };
  sb.window = sb;
  sb.self = sb;
  sb.globalThis = sb;
  const ctx = vm.createContext(sb);
  ctx.__DEX_NAMESPACED__ = true;
  for (const f of ['kernel-constants.js', 'clock.js', 'signal-frame.js', 'dex-export.js', 'metric-registry.js', 'event-coupling.js', 'integrator-tch.js', 'integrator-dsp.js'])
    if (existsSync(join(ROOT, f))) vm.runInContext(DexBuild.classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

const dayKey = (d) => String(d).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
const stripPB = (json) => {
  const c = JSON.parse(JSON.stringify(json));
  c.ganglior_events = (c.ganglior_events || []).filter((e) => e.impulse !== 'periodic_breathing');
  return c;
};
const blockOf = (fused) => (fused && Array.isArray(fused.blocks) && fused.blocks.length ? fused.blocks[0] : null);

/* A LEG WITH NO WINDOW WAS NEVER EXAMINED (Shrike ABS-gate 603 S1). With no `recording` block the shipped
   adapter collapses the record to a zero-width span at the first event, so it can overlap nothing and
   the fusion reads "did not corroborate" for a leg it could not use. A leg is usable when one of its
   records spans a positive window. */
const legUsable = (recs) => Array.isArray(recs) && recs.some((r) => r && Number.isFinite(r.t0Ms) && Number.isFinite(r.endMs) && r.endMs > r.t0Ms);

/* One night → the counterfactual pair. `adapt`/`fpb` are the SHIPPED functions. */
function probeNight(adapt, fpb, oxyJson, cpapJson) {
  const cpapRecs = adapt(cpapJson, 'CPAPDex', 'cpap.json');
  const oxyRecs = adapt(oxyJson, 'OxyDex', 'oxy.json');
  const asRecorded = blockOf(fpb(oxyRecs.concat(cpapRecs)));
  const withoutOxyPB = blockOf(fpb(adapt(stripPB(oxyJson), 'OxyDex', 'oxy.json').concat(cpapRecs)));
  const oxyLeg = asRecorded ? (asRecorded.sources || []).find((s) => s.node === 'OxyDex') : null;
  const otherLegs = asRecorded ? (asRecorded.sources || []).filter((s) => s.node !== 'OxyDex') : [];
  return {
    oxyLegUsable: legUsable(oxyRecs),
    cpapLegUsable: legUsable(cpapRecs),
    corroborated: !!asRecorded,
    nObservers: asRecorded ? asRecorded.nObservers : 0,
    conf: asRecorded ? asRecorded.conf : null,
    corroboratedWithoutOxyPB: !!withoutOxyPB,
    confWithoutOxyPB: withoutOxyPB ? withoutOxyPB.conf : null,
    oxyEpisodes: (oxyJson.ganglior_events || []).filter((e) => e.impulse === 'periodic_breathing').length,
    oxyLegConf: oxyLeg ? oxyLeg.conf : null,
    otherNodes: otherLegs.map((s) => s.node)
  };
}

/* THE HEADLINE COUNTS ONLY NIGHTS WHOSE TWO LEGS WERE EXAMINED (603 S1). A night with an unusable leg
   leaves every denominator and is named with the leg it lacked. */
function summariseRows(rows) {
  const unusable = rows.filter((r) => !r.oxyLegUsable || !r.cpapLegUsable).map((r) => ({ night: r.night, reason: !r.oxyLegUsable ? 'oxydex-window-absent' : 'cpapdex-window-absent' }));
  const used = rows.filter((r) => r.oxyLegUsable && r.cpapLegUsable);
  const corr = used.filter((r) => r.corroborated);
  return {
    used,
    unusable,
    n: used.length,
    oxyOn: used.filter((r) => r.oxyEpisodes > 0).length,
    corr,
    survives: used.filter((r) => r.corroboratedWithoutOxyPB).length,
    uplift: corr.filter((r) => r.conf != null && r.oxyLegConf != null)
  };
}

/* ONE UNPARSEABLE EXPORT COSTS ONE NIGHT, never the sweep (603 F1). */
function readJsonOr(p, read = (f) => readFileSync(f, 'utf8')) {
  try {
    return { json: JSON.parse(read(p)), error: null };
  } catch (e) {
    return { json: null, error: String((e && e.message) || e) };
  }
}

/* A CPAP EXPORT WITH NO DAY KEY IS COUNTED, not dropped in silence (603 F3). */
function indexCpap(arr) {
  const byDay = new Map();
  let noDay = 0;
  for (const c of arr) {
    if (c && c._day) byDay.set(dayKey(c._day), c);
    else noDay++;
  }
  return { byDay, noDay };
}

/* A RUN THAT SCORED NO NIGHT EXITS 2, an empty root included (603 F2). */
const exitFor = (scored) => (scored === 0 ? 2 : 0);

/* ── selftest: known answers, no corpus ──────────────────────────────────────────────────────
   Three cases pin exactly the property the corpus run measures, so the tool's own logic is
   checkable on a machine with no medical data (the FIXTURE-VERIFICATION-GATE discipline: a
   committed adversarial twin beats a real file nothing else can re-run). */
function selftest(ctx) {
  const adapt = ctx.adaptEnvelopeNode,
    fpb = ctx.fusePeriodicBreathing;
  let fail = 0;
  const ok = (name, cond, detail) => {
    console.log((cond ? '  ok   ' : '  FAIL ') + name + (detail != null && !cond ? '  — ' + detail : ''));
    if (!cond) fail++;
  };
  if (typeof adapt !== 'function' || typeof fpb !== 'function') {
    console.log('  FAIL Integrator realm did not expose adaptEnvelopeNode / fusePeriodicBreathing');
    return 1;
  }
  const t0 = Date.UTC(2026, 5, 25, 22, 0, 0);
  const oxy = (n) => ({
    schema: { node: 'OxyDex' },
    recording: { startEpochMs: t0, durationMin: 480, offsetMin: null },
    ganglior_events: Array.from({ length: n }, (_, i) => ({ t: '22:30:00', tMs: t0 + 1800000 + i * 60000, impulse: 'periodic_breathing', node: 'OxyDex', conf: 0.5, meta: { cycleLen: 50 } }))
  });
  const cpap = (fires) => ({
    schema: { node: 'CPAPDex' },
    recording: { startEpochMs: t0, durationMin: 480, offsetMin: null, sessions: [{ mode: 'CPAP' }] },
    metrics: { residualAHI: 5, periodicBreathingPct: fires ? 7.5 : 0 },
    ganglior_events: fires ? [{ t: '22:35:00', tMs: t0 + 2100000, impulse: 'periodic_breathing', node: 'CPAPDex', conf: 0.8, meta: {} }] : []
  });

  // (1) OxyDex on, CPAPDex fires → corroborated; strip the OxyDex leg and it collapses.
  const a = probeNight(adapt, fpb, oxy(5), cpap(true));
  ok('OxyDex + firing CPAPDex corroborates at 2 observers', a.corroborated && a.nObservers === 2, JSON.stringify(a));
  ok('removing the OxyDex leg collapses that corroboration', a.corroboratedWithoutOxyPB === false, JSON.stringify(a));

  // (2) OxyDex on, CPAPDex silent → no corroboration. Held with (1) this is the whole finding:
  //     with OxyDex on in both, the verdict tracks CPAPDex and nothing else.
  const b = probeNight(adapt, fpb, oxy(5), cpap(false));
  ok('OxyDex + silent CPAPDex does NOT corroborate', b.corroborated === false, JSON.stringify(b));

  // (3) the noisy-OR uplift the always-on leg adds. Device leg = 0.8 x weight 1.0; OxyDex leg =
  //     median(0.5) x weight 0.6 = 0.30; 1 - (1-0.8)(1-0.30) = 0.86. Pinned as a number because
  //     "it raises confidence" is exactly the kind of claim this repo requires to be computed.
  ok('always-on leg lifts block conf 0.80 -> 0.86', a.conf === 0.86, 'conf=' + a.conf);
  ok('the OxyDex leg reports its own conf', a.oxyLegConf === 0.5, 'oxyLegConf=' + a.oxyLegConf);

  // (4) 603 S1 · a leg with no recording window was never examined.
  const noRec = oxy(1);
  delete noRec.recording;
  const u = probeNight(adapt, fpb, noRec, cpap(true));
  ok('an OxyDex export with no recording block is an unusable leg', u.oxyLegUsable === false && u.cpapLegUsable === true, JSON.stringify(u));
  ok('CONTROL · a complete OxyDex export is a usable leg', a.oxyLegUsable === true && a.cpapLegUsable === true);
  const cNoRec = cpap(true);
  delete cNoRec.recording;
  ok('a CPAPDex export with no recording block is an unusable leg', probeNight(adapt, fpb, oxy(1), cNoRec).cpapLegUsable === false);
  const sm = summariseRows([Object.assign({ night: 'n1' }, a), Object.assign({ night: 'n2' }, u), Object.assign({ night: 'n3' }, b)]);
  ok(
    'the unusable night leaves the denominator and is named',
    sm.n === 2 && sm.corr.length === 1 && sm.unusable.length === 1 && sm.unusable[0].night === 'n2' && sm.unusable[0].reason === 'oxydex-window-absent',
    JSON.stringify(sm.unusable)
  );
  ok('the always-on rate reads over the examined nights only', sm.oxyOn === 2 && sm.survives === 0 && sm.uplift.length === 1);
  // (5) 603 F1 · one unparseable export costs one night.
  const bad = readJsonOr('x', () => '"trunc');
  ok('a truncated export returns its error, not a throw', bad.json === null && typeof bad.error === 'string');
  ok('CONTROL · a whole export parses', readJsonOr('x', () => '{"a":1}').json.a === 1);
  // (6) 603 F3 · a CPAP export with no day key is counted.
  const ix = indexCpap([{ _day: '20260625' }, { recording: {} }, null]);
  ok('a CPAP export with no _day is counted', ix.noDay === 2 && ix.byDay.has('2026-06-25'));
  // (7) 603 F2 · no night scored exits 2.
  ok('a run that scored no night exits 2', exitFor(0) === 2 && exitFor(3) === 0);
  console.log(fail ? '\nselftest: ' + fail + ' FAILED' : '\nselftest: all green');
  return fail;
}

/* ── corpus run ──────────────────────────────────────────────────────────────────────────── */
function run(ctx) {
  const adapt = ctx.adaptEnvelopeNode,
    fpb = ctx.fusePeriodicBreathing;
  /* ── THE POPULATION THE BLAST RADIUS IS MEASURED OVER ──────────────────────────────────────
     Row 2026-10-21-forty-one-corpus-enumerators-report-no-population. `OxyDex nights in <dir> : N
     paired with a CPAPDex export: M` named two of three sets and left the OFFERED count out, so a
     reader could not tell a corpus holding 30 nights from one holding 147 of which 30 carry an
     OxyDex export. Three removals happen here, each for its own reason: no OxyDex export, no CPAP
     day matching the night, and the night rule itself. */
  const POP_TOOL = 'tools/pb-fusion-blast.mjs';
  const POP_EV = [POP_TOOL, 'tools/corpus-scope-core.mjs'];
  const snapBefore = snapshotNights(DIR);
  const commitOf = gitCommitOf();
  const rowsRef = [];
  const publishPopulation = () => {
    const population = populationVerdict(snapBefore, snapshotNights(DIR), {
      commit: commitOf.commit,
      commitReason: commitOf.reason,
      tool: POP_TOOL,
      evidence: POP_EV
    });
    console.log(`\npopulation: ${snapBefore.n} night(s) offered under ${DIR} · ${rowsRef.length} scored · movement ${population.status}` + (population.reason ? ` — ${population.reason}` : ''));
    const rule = ruleLine(population);
    if (rule) console.log(rule);
    /* The rows, not their names — `notCovered` reads `row[key]`. */
    const unscored = notCovered(snapBefore, rowsRef, { key: 'night' });
    if (unscored.length)
      console.log(`  ${unscored.length} offered night(s) scored no pair, by name: ${unscored.slice(0, 8).join(' · ')}${unscored.length > 8 ? ` · … (+${unscored.length - 8})` : ''}`);
    if (snapBefore.ok && unscored.length !== snapBefore.n - rowsRef.length) throw new Error(`population arithmetic: ${snapBefore.n} offered − ${rowsRef.length} scored ≠ ${unscored.length} unscored`);
    console.log('POPULATION ' + JSON.stringify(population));
    return population;
  };
  if (!snapBefore.ok) {
    console.error(`refused: ${snapBefore.reason} — ${DIR}`);
    publishPopulation();
    process.exit(2);
  }
  if (!CPAP || !existsSync(CPAP)) {
    console.error('need --cpap <cpap-exports.json> (see tools/cpap-corpus.mjs); --selftest runs without a corpus');
    /* The population publishes even here. A usage refusal scored nothing, and `NOT_RUN` over a root
       that offered 147 nights is a different statement from the same refusal over an absent root. */
    publishPopulation();
    process.exit(2);
  }
  const cpapDoc = JSON.parse(readFileSync(CPAP, 'utf8'));
  const cpapArr = Array.isArray(cpapDoc) ? cpapDoc : cpapDoc.exports || [];
  const { byDay, noDay: cpapNoDay } = indexCpap(cpapArr);

  /* ONE array, declared above so the publisher can read it from an exit that happens before the
     walk; this name is the walk's own view of it. */
  const rows = rowsRef;
  let oxyNights = 0,
    ecgSeen = 0,
    ecgWithApnea = 0;
  const unparseable = [];
  for (const d of snapBefore.nights) {
    const op = join(DIR, d, `OxyDex_${d}.node-export.json`);
    if (!existsSync(op)) continue;
    oxyNights++;
    const ep = join(DIR, d, `ECGDex_${d}.node-export.json`);
    if (existsSync(ep)) {
      ecgSeen++;
      const e = readJsonOr(ep).json;
      if (e && e.apnea && e.apnea.cvhrIndex != null) ecgWithApnea++;
    }
    const c = byDay.get(d);
    if (!c) continue;
    const oj = readJsonOr(op);
    if (!oj.json) {
      unparseable.push({ night: d, reason: 'unparseable-oxydex', error: oj.error });
      continue;
    }
    rows.push(Object.assign({ night: d }, probeNight(adapt, fpb, oj.json, c)));
  }

  const SM = summariseRows(rows);
  const { n, oxyOn, corr, survives, uplift } = SM;
  const out = {
    pairedNights: rows.length,
    examinedNights: n,
    unusableLegNights: SM.unusable,
    unparseableNights: unparseable,
    cpapExportsWithoutDay: cpapNoDay,
    oxyDexPBNights: oxyOn,
    oxyDexPBRate: n ? +(oxyOn / n).toFixed(3) : null,
    corroboratedNights: corr.length,
    corroboratedWithoutOxyDexPB: survives,
    decisionsOwedToTheAlwaysOnLeg: corr.length - survives,
    blockConf: uplift.map((r) => r.conf),
    ecgDexExportsSeen: ecgSeen,
    ecgDexExportsCarryingCvhrIndex: ecgWithApnea,
    nights: rows
  };
  if (AS_JSON) {
    /* The JSON consumer gets the object INSIDE the document, so one parse of stdout yields both the
       figures and the population they describe. */
    const population = populationVerdict(snapBefore, snapshotNights(DIR), {
      commit: commitOf.commit,
      commitReason: commitOf.reason,
      tool: POP_TOOL,
      evidence: POP_EV
    });
    console.log(JSON.stringify(Object.assign({ population, offered: snapBefore.n }, out), null, 2));
    return exitFor(n);
  }
  console.log('PB FUSION BLAST RADIUS — OXYDEX-PB-OVERCALL §3.4\n');
  console.log('  OxyDex nights in ' + DIR + ' : ' + oxyNights + '   paired with a CPAPDex export: ' + rows.length + '   both legs examined: ' + n);
  if (SM.unusable.length) console.log('  ' + SM.unusable.length + ' paired night(s) left the rates, a leg with no window: ' + SM.unusable.map((u) => u.night + ' (' + u.reason + ')').join(' · '));
  if (unparseable.length) console.log('  ' + unparseable.length + ' OxyDex export(s) did not parse: ' + unparseable.map((u) => u.night).join(' · '));
  if (cpapNoDay) console.log('  ' + cpapNoDay + ' CPAP export(s) carry no _day key and pair with nothing');
  console.log('  OxyDex emits periodic_breathing : ' + oxyOn + ' / ' + n + (n ? '  (' + Math.round((oxyOn / n) * 100) + ' %)' : ''));
  console.log('  fusePeriodicBreathing corroborates : ' + corr.length + ' / ' + n);
  console.log('  …still corroborates with the OxyDex leg removed : ' + survives + ' / ' + n);
  console.log('  → corroboration decisions owed entirely to the always-on leg : ' + (corr.length - survives));
  if (uplift.length) console.log('  block conf on corroborated nights : ' + uplift.map((r) => r.conf).join(', '));
  console.log('\n  ECGDex leg: ' + ecgWithApnea + ' of ' + ecgSeen + ' ECGDex exports carry apnea.cvhrIndex.');
  /* The caveat below used to print UNCONDITIONALLY, so once the corpus was regenerated the output read
     "18 of 18 carry apnea.cvhrIndex" immediately followed by an explanation of what "0 of N" means —
     a stale note contradicting the line above it, which is worse than no note: a reader skimming for
     the scope caveat finds one and concludes the leg is still unexercised. Print the state that
     actually holds. */
  if (!ecgWithApnea) {
    console.log('  (0 of N means UNEXERCISED, not inert — the apnea block landed 2026-07-23, after this corpus');
    console.log('   was generated. Re-run tools/trio-batch.mjs to bring the third observer into scope.)\n');
  } else if (ecgWithApnea < ecgSeen) {
    console.log('  (PARTIAL — the nights without the block predate 2026-07-23; the third observer is in scope');
    console.log('   only for the ' + ecgWithApnea + ' that carry it.)\n');
  } else {
    console.log('  (The third observer IS in scope on every night here — this run is not OxyDex×CPAPDex only.)\n');
  }
  for (const r of rows)
    console.log(
      '  ' +
        r.night +
        '  oxyPB=' +
        String(r.oxyEpisodes).padStart(3) +
        '  corroborated=' +
        (r.corroborated ? 'yes' : 'no ') +
        '  nObs=' +
        r.nObservers +
        '  conf=' +
        (r.conf == null ? '—' : r.conf) +
        '  withoutOxyPB=' +
        (r.corroboratedWithoutOxyPB ? 'yes' : 'no')
    );
  publishPopulation();
  /* 🔴 A RUN THAT PAIRED NO NIGHT RETURNED 0, printing `0 / 0` ratios and an empty table — the
     shape of a complete run over a corpus with nothing in it. The population object states it and
     the exit code makes a caller act on it (§∅). */
  return exitFor(n);
}

/* A NAMED lister: `snapshotEntries` publishes `rule: list.name`, and an inline arrow publishes
   `rule: null`. The adoption sample reads no corpus and no realm, and prints the object ALONE,
   because `verify:verdict-adoption` parses stdout as JSON. */
function sampleNights() {
  return ['2026-06-10', '2026-06-11', '2026-06-12'];
}
/* THE SAMPLE LIVES IN A NAMED HELPER, because `corpus-reads.mjs` blanks a `verdictSample` body
   before it decides whether this tool reports a population: a fabricated call left at top level
   would clear the tool over a walk no run makes (the lesson its own CONTROL leg records). */
function verdictSample() {
  const at = '2026-10-28T00:00:00Z';
  const snap = snapshotEntries('<uploads>/trio', { list: sampleNights, unit: 'nights', at });
  return populationVerdict(snap, snap, { tool: 'tools/pb-fusion-blast.mjs', at, evidence: ['tools/pb-fusion-blast.mjs', 'tools/corpus-scope-core.mjs'] });
}
if (argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}

const ctx = realm();
process.exit(SELFTEST ? selftest(ctx) : run(ctx));
