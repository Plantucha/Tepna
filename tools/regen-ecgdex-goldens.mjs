#!/usr/bin/env node
/*
 * tools/regen-ecgdex-goldens.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * Regenerate ECGDex's committed node-export fixtures by RE-RUNNING THE REAL MODULES on their
 * committed inputs and re-exporting — never by hand-editing a value (CLAUDE.md §🔏). The shared
 * scaffolding (diff/merge/rerecord/loop) lives ONCE in tools/regen-goldens-core.mjs (FOLLOWUPS-III §3);
 * this file supplies only ECGDex's realm + fixture builders. Also reachable as
 * `node tools/regen-goldens.mjs --node ECGDex`.
 *
 * ECGDex carried a COMMITTED, code-gated synthetic golden (synthetic_ecgdex_golden.node-export.json,
 * CPAP-REAL-CORPUS §P9) with a live CI equiv/GATE-C leg (env.equiv.ecgdex_synth) but NO regen tool —
 * so a DSP change that legitimately MOVED the export had no sanctioned way to move an output byte. This
 * closes that gap, mirroring what the OxyDex/PpgDex recipes did for their nodes.
 *
 * It drives the SAME seam the equivalence gate drives (tests/dex-tests.js Phase-9 `ecgdex` case) —
 * ECGDex.compute({ text }) — in a vm realm co-loaded in ECGDex.src.html order (headless subset — no
 * render/app/DOM shell). ecgdex-morph.js is co-loaded so ECGDSP.analyze runs morph-active exactly as
 * the gate does (ecgdex-dsp.js calls global.ECGMorph inside try/catch). The gate's pick is the
 * identity, so the golden IS the compute() result.
 *
 * FIXTURES
 *   ECGDex_2026-06-27_equiv    real Polar H10 *_ECG.txt clip        [real recording, gitignored]
 *   synthetic_ecgdex_golden    committed synthetic H10 ECG stream   [committed — runs in CI]
 *
 * USAGE
 *   node tools/regen-ecgdex-goldens.mjs           # regenerate + re-record + report what moved
 *   node tools/regen-ecgdex-goldens.mjs --check   # report only, write nothing (CI-safe)
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { makeRerecord, recipeInputPath, resolveCorpus, runRegen } from './regen-goldens-core.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { makeStageNight } from '../ecgdex-stager.js';

/* A run with no flag WRITES, so a flag that nobody reads must stop here, before the first read. The
   dispatcher imports this file and checks its own command line. */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--check', '--list-owned'] }, { tool: 'regen-ecgdex-goldens' });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Committed fixtures are TRACKED artifacts of this checkout — never redirected (see resolveCorpus).
const UP = path.join(REPO, 'uploads');
// Raw recordings are gitignored and may live elsewhere; DEX_UPLOADS-aware, shared with verify-fixtures.
const CORPUS = resolveCorpus(REPO);
const CHECK = process.argv.includes('--check');
const ManifestGate = createRequire(import.meta.url)(path.join(REPO, 'manifest-gate.js'));
// ESM-MIGRATION: ecgdex-dsp.js is a dual-mode ES module — shed its top-level export/import via the
// single classicify source before vm-loading it (else "Unexpected token 'export'"). No-op on classic files.
const DexBuild = createRequire(import.meta.url)('./build-core.js');

/* ── the ECGDex.src.html script order (headless subset — no render/app/DOM shell) ── */
function realm() {
  const noop = () => {};
  const el = () => ({
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    append: noop,
    removeChild: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop
  });
  const sb = {
    document: {
      getElementById: () => null,
      createElement: el,
      createTextNode: () => ({}),
      querySelector: () => null,
      querySelectorAll: () => [],
      head: el(),
      body: el(),
      documentElement: el(),
      addEventListener: noop,
      readyState: 'complete'
    },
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
    },
    console,
    setTimeout,
    clearTimeout
  };
  sb.window = sb;
  sb.self = sb;
  sb.globalThis = sb;
  const ctx = vm.createContext(sb);
  ctx.__DEX_NAMESPACED__ = true;
  // clock.js BEFORE ecgdex-dsp.js — the DSP aliases DexClock.parseTimestamp at load. ecgdex-morph.js
  // AFTER the DSP so ECGDSP.analyze finds global.ECGMorph (morph-active, matching the equiv gate).
  for (const f of [
    'kernel-constants.js',
    'clock.js',
    'sq-table.js',
    'signal-frame.js',
    'dex-export.js',
    'metric-registry.js',
    'ecgdex-registry.js',
    'ecgdex-dsp.js',
    'ecgdex-morph.js',
    'ecgdex-busit.js'
  ])
    vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
  /* THE STAGE NETWORK OF THE NODE (unit KL-4c-2). `ECGDSP.analyze` reads it through a global at call
     time, and a realm without it publishes no stage. This realm loads the feature block and the
     shipped weight file, so the analysis here gives the stage answer that the page gives. */
  if (!ctx.ECGFEAT) vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, 'ecgdex-stage-features.js'), 'utf8')), ctx, { filename: 'ecgdex-stage-features.js' });
  ctx.ECGDexStager = { stageNight: makeStageNight(JSON.parse(fs.readFileSync(path.join(REPO, 'ecg-klimbat-feature-net-v0.4.0-f16.json'), 'utf8'))) };
  return ctx;
}

const { ECGDex } = realm();

/* MEASUREMENT-PROVENANCE-ROADMAP §12 — ECGDex is the SECOND emitter; its fixtures' `measurement.*.code` names
   the SHIPPED bundle, read off ECGDex.html by manifest-gate.js's projection (same recipe as
   regen-oxydex-goldens). Build BEFORE regenerating. */
async function bundleCode() {
  const bp = path.join(REPO, 'ECGDex.html');
  if (!fs.existsSync(bp)) throw new Error('ECGDex.html is not built — run `node tools/build.mjs --app ECGDex` first (the fixtures stamp its code identity)');
  const text = fs.readFileSync(bp, 'utf8');
  const code = { manifestHash: await ManifestGate.manifestHashFromText(text), computeHash: await ManifestGate.computeHashFromText(text) };
  if (!code.manifestHash || !code.computeHash) throw new Error('ECGDex.html is not a plain-inline owned bundle — refusing to stamp a null code identity');
  return code;
}
const CODE = await bundleCode();

/* Polar H10 *_ECG.txt → compute({ text }) → the node-export (the equiv gate's pick is identity),
   or null when the input is absent (gitignored recording). */
const fromECG = (file) => {
  const p = recipeInputPath(REPO, file);
  if (!fs.existsSync(p)) return null;
  return ECGDex.compute({ text: fs.readFileSync(p, 'utf8') }, { code: CODE });
};

/* The RICH export — `compute(input, { rich: true })`. Only `signal-orchestrate.emitEcgNodeExport`
   passes that flag in production, and it is the shape the INTEGRATOR consumes. */
const fromECGRich = (file) => {
  const p = recipeInputPath(REPO, file);
  if (!fs.existsSync(p)) return null;
  return ECGDex.compute({ text: fs.readFileSync(p, 'utf8') }, { rich: true, code: CODE });
};

/* THE SUMMARY EXPORT PAYLOAD — what the app's JSON button writes, through the headless
   `ecgBuildSummaryExport` (the app's old inline `buildV2`). `generated` is PINNED, because the
   payload stamps `new Date().toISOString()` and a fixture cannot hold a clock. It is ANCHORED to
   the recording's own start, never to a literal: a constant here would have to be repeated in the
   suite leg, and two copies of a magic string drift. `kernel` and `provenance` are null, because
   both are app-realm globals and a fixture that stamped them would pin the build, not the payload. */
const fromSummary = (file) => {
  const p = recipeInputPath(REPO, file);
  if (!fs.existsSync(p)) return null;
  const r = ECGDex.computeResult({ text: fs.readFileSync(p, 'utf8') }, { code: CODE });
  const generated = r && r.t0Ms != null ? new Date(r.t0Ms).toISOString() : null;
  return ECGDex.buildSummaryExport(r, { kernel: null, provenance: null, generated: generated });
};

const FIXTURES = [
  { name: 'ECGDex_2026-06-27_equiv.node-export.json', real: true, build: () => fromECG('Polar_H10_AAAAAAAA_20260617_010615_ECG_clip.txt') },
  { name: 'synthetic_ecgdex_golden.node-export.json', build: () => fromECG('synthetic_ecgdex_h10.txt') },
  /* The FRAGMENTED twin (INTEGRATOR-GAP-AWARE-OVERLAP part 2). Its whole reason to exist is that both
     fixtures above are contiguous, so neither can catch a regression in `recording.coverage` — the
     field the Integrator's apnea denominator now rests on. Committed input ⇒ CI re-runs it. */
  {
    name: 'synthetic_ecgdex_gapped_golden.node-export.json',
    build: () => fromECG('synthetic_ecgdex_h10_gapped.txt'),
    newRecord: {
      added: '2026-07-28',
      inputs: ['synthetic_ecgdex_h10_gapped.txt'],
      note: 'INTEGRATOR-GAP-AWARE-OVERLAP part 2 — the FRAGMENTED committed twin. Three ~6.7 s recorded segments inside a 60 s envelope, so recording.coverage must declare 3 segments / ~20 s recorded. Every other equiv fixture is gapless, which is why the gap-aware apnea-denominator defect shipped green.'
    }
  },
  /* The RICH export, which is what the INTEGRATOR actually reads — and had NO committed fixture, exactly
     as PpgDex did until INTEGRATOR-OXYDEX-ADAPTER-GAP-FOLLOWUPS §1 closed it on 2026-08-01. Every other
     ECGDex golden is the LIGHT export (`kernel schema recording ganglior_events reserved`), so
     `hrv.time.*`, `hrv.frequency.*` — including `respFromEDR` — `quality`, `timeseries`, `sleep`,
     `apnea` and `hrvStability` had no committed leg at all. #634 changed `respFromEDR` and the equiv
     fixture reproduced byte-for-byte WITHOUT covering it, which is precisely the blind spot this closes.
     Same committed input as the clean twin — only the `rich` flag differs. */
  {
    name: 'synthetic_ecgdex_rich_golden.node-export.json',
    build: () => fromECGRich('synthetic_ecgdex_h10.txt'),
    newRecord: {
      added: '2026-08-01',
      inputs: ['synthetic_ecgdex_h10.txt'],
      note: 'ECGDEX-EDR-RESP-ACCURACY §7.4 — the INTEGRATOR-FACING rich export (compute(input,{rich:true})), which had no committed fixture. Pins hrv.time.*, hrv.frequency.* (incl. respFromEDR, the field #634 changed), quality, timeseries, sleep, apnea and hrvStability. Shares the clean twin input with synthetic_ecgdex_golden.node-export.json, so the pair isolates exactly what opts.rich adds.'
    }
  },
  /* The SUMMARY payload the user downloads. It had NO committed fixture at all: the suite drives
     `exportGanglior`, so the 505-line payload a reader actually reads was pinned by source text
     only (row `2026-11-24-four-nodes-summary-export-payload-has-no-known-answer`). Same committed
     input as the clean twin, so the pair isolates what the summary road adds over the light one. */
  {
    name: 'synthetic_ecgdex_summary.export.json',
    build: () => fromSummary('synthetic_ecgdex_h10.txt'),
    newRecord: {
      added: '2026-11-25',
      inputs: ['synthetic_ecgdex_h10.txt'],
      note: 'The ECGDex summary export payload (the app JSON button), through the headless ecgBuildSummaryExport. Pins the whole 505-line envelope: recording, quality, hrv, morphology, timeseries, sleep, apnea and the profile terms. `generated` is pinned to a fixed ISO string, and kernel/provenance are null, so the fixture holds the PAYLOAD and never the build.'
    }
  }
];

const rerecord = makeRerecord({ repo: REPO, node: 'ECGDex', bundle: 'ECGDex.html', fixturesDir: UP, corpusDir: CORPUS, ManifestGate });
await runRegen({ fixtures: FIXTURES, fixturesDir: UP, corpusDir: CORPUS, check: CHECK, rerecord, absentInputHint: 'copy the Polar H10 *_ECG.txt into uploads/ to regenerate' });
