#!/usr/bin/env node
/*
 * tools/regen-oxydex-goldens.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * Regenerate OxyDex's committed golden fixtures by RE-RUNNING THE REAL MODULES on their committed
 * inputs and re-exporting — never by hand-editing a value (CLAUDE.md §🔏). The shared scaffolding
 * (diff/merge/rerecord/loop) lives ONCE in tools/regen-goldens-core.mjs; this file supplies only
 * OxyDex's realm + fixture builders. Also reachable as `node tools/regen-goldens.mjs --node OxyDex`.
 *
 * OxyDex was the one code-gated node WITHOUT a regenerator (CPAPDex/GlucoDex/PulseDex/MotionDex all
 * had one), so DEEP-AUDIT-II §2.1/§2.2 — which moves every OxyDex export — had no sanctioned way to
 * move an output byte. Written as the one-off CLAUDE.md anticipates ("copy the CPAP/GlucoDex pair").
 *
 * It drives the SAME seam the equivalence gate drives — OxyDex.compute({ text }) → nights[0] — in a
 * vm realm co-loaded in OxyDex.src.html order.
 *
 * NOTE the two container shapes: the two real summaries are stored as a ONE-ELEMENT ARRAY, the
 * synthetic golden as the bare night object. The equiv gate already tolerates both (`fixPick`), so
 * each fixture is rewritten in the shape it already has rather than normalised to one.
 *
 *   OxyDex_2026-06-13_1056_summary   real O2Ring CSV              [real recording, gitignored]
 *   OxyDex_2026-06-25_0439_summary   real O2Ring CSV              [real recording, gitignored]
 *   synthetic_oxydex_golden          committed synthetic O2Ring   [committed — runs in CI]
 *
 *   node tools/regen-oxydex-goldens.mjs           # regenerate + re-record + report what moved
 *   node tools/regen-oxydex-goldens.mjs --check   # report only, write nothing (CI-safe)
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { makeRerecord, recipeInputPath, resolveCorpus, runRegen } from './regen-goldens-core.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

/* A run with no flag WRITES, so a flag that nobody reads must stop here, before the first read. The
   dispatcher imports this file and checks its own command line. */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--check', '--list-owned'] }, { tool: 'regen-oxydex-goldens' });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Committed fixtures are TRACKED artifacts of this checkout — never redirected (see resolveCorpus).
const UP = path.join(REPO, 'uploads');
// Raw recordings are gitignored and may live elsewhere; DEX_UPLOADS-aware, shared with verify-fixtures.
const CORPUS = resolveCorpus(REPO);
const CHECK = process.argv.includes('--check');
const ManifestGate = createRequire(import.meta.url)(path.join(REPO, 'manifest-gate.js'));
const DexBuild = createRequire(import.meta.url)('./build-core.js');
const { OXY_FUSION_REALM } = createRequire(import.meta.url)('./realm-manifest.js');

/* ── the OxyDex.src.html script order (headless subset — no render/app) ── */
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
  // clock.js BEFORE oxydex-dsp.js — the delegating DSP aliases DexClock.parseTimestamp at load.
  for (const f of OXY_FUSION_REALM) vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

const CTX = realm();
const { OxyDex } = CTX;

/* MEASUREMENT-PROVENANCE-ROADMAP §3 — the fixture's `measurement.*.code` names the SHIPPED bundle. A
   headless source-module run has no bundle identity of its own (the running OxyDex.html reads its stamp
   off <html data-manifest-hash data-compute-hash>), so the regenerator reads the hashes off the built
   bundle by the same projection manifest-gate.js defines and hands them to compute() as `opts.code`.
   Build BEFORE regenerating: a stale OxyDex.html would stamp the fixtures with a hash the ledger no
   longer carries — and the `measurement · fixture code identity` gate reds exactly that. */
async function bundleCode() {
  const bp = path.join(REPO, 'OxyDex.html');
  if (!fs.existsSync(bp)) throw new Error('OxyDex.html is not built — run `node tools/build.mjs --app OxyDex` first (the fixtures stamp its code identity)');
  const text = fs.readFileSync(bp, 'utf8');
  const code = { manifestHash: await ManifestGate.manifestHashFromText(text), computeHash: await ManifestGate.computeHashFromText(text) };
  if (!code.manifestHash || !code.computeHash) throw new Error('OxyDex.html is not a plain-inline owned bundle — refusing to stamp a null code identity');
  return code;
}
const CODE = await bundleCode();

/* O2Ring CSV → compute() → nights[0], or null when the input is absent (gitignored recording).
   `wrap` reproduces the fixture's existing container: [night] for the summaries, night for the twin. */
const fromCSV = (file, wrap, opts) => {
  const p = recipeInputPath(REPO, file);
  if (!fs.existsSync(p)) return null;
  const res = OxyDex.compute({ text: fs.readFileSync(p, 'utf8') }, Object.assign({ code: CODE }, opts || {}));
  const night = res && res.nights && res.nights[0];
  if (!night) return null;
  return wrap ? [night] : night;
};

/* A STORED O2Ring `.dat` night WITH its acquisition envelope — the fixture that makes the envelope hop
   REAL (residue 2026-09-21-measurement-envelope-hop-unexercised: every other OxyDex fixture is a CSV,
   so `evidence.envelopeRef` was null-with-reason on all of them and the Phase C session_id join had
   only ever been exercised by a plant). Built through the SAME functions the app's drop path runs, in
   the same order — `decodeO2RingBinToCSV` → `computeNight` → `_attachAcqEvidence` (the real join,
   keyed on the envelope's session_id against the filename) → `buildNightElement` with the bundle's
   code identity — so nothing in oxydex-dsp.js changes and `computeHash` stays put. `compute()` itself
   has no envelope input (the app attaches the envelope between night and element, from its batch bag),
   which is why this reproduces that seam by hand rather than adding an opt to the compute path.
   ⚠ A malformed envelope, or one whose session_id does not sit in the filename, attaches NOTHING —
   the join is the DSP's, and this tool does not paper over a miss: the fixture would then carry
   envelopeRef null + reason, and the walk's envelope hop would read ∘/null, which is the row re-opening. */
const fromDatWithEnvelope = (datFile, metaFile) => {
  const dp = recipeInputPath(REPO, datFile),
    mp = recipeInputPath(REPO, metaFile);
  if (!fs.existsSync(dp) || !fs.existsSync(mp)) return null;
  const bytes = new Uint8Array(fs.readFileSync(dp));
  const csv = OxyDex.decodeO2RingBinToCSV(bytes, datFile, null);
  const night = OxyDex.computeNight({ text: csv }, datFile);
  if (!night) return null;
  night.fname = night.fname || datFile;
  const meta = JSON.parse(fs.readFileSync(mp, 'utf8'));
  const acq = meta && meta.acquisition_evidence;
  const bag = {};
  if (acq && acq.session_id) bag[acq.session_id] = acq;
  OxyDex._attachAcqEvidence(night, bag);
  const el = OxyDex.buildNightElement(night, { provenance: null, kernel: null, ecgFusion: null, ansAge: null, code: CODE });
  return [el];
};

/* A PAIRED night: the committed synthetic O2Ring night PLUS the synthetic ECG node-export that
   covers it (residue 2026-10-06-no-committed-fixture-pairs-an-ecg). Built through the SAME functions
   the app's render path runs, in the same order — `computeNight` → `oxyEcgForNight` (the real
   date pairing, through `_ecgByDate`) → `oxyComputeFusion` → `oxyEcgFusionBlock` → `buildNightElement`
   — so nothing in oxydex-dsp.js changes. `compute()` has no ECG input: the app pairs between night
   and element, from its own batch bag, which is the seam this reproduces by hand.
   ⚠ A pair that does not pair attaches NOTHING, and this tool does not paper over a miss: the fixture
   would then carry `ecgFusion: null` and the row would re-open. The ECG side is generated by
   tools/gen-ecg-night-pair.mjs and committed, so CI re-runs this leg. */
const fromCSVWithEcg = (csvFile, ecgFile) => {
  const cp = recipeInputPath(REPO, csvFile),
    ep = path.join(UP, ecgFile);
  if (!fs.existsSync(cp) || !fs.existsSync(ep)) return null;
  const night = OxyDex.computeNight({ text: fs.readFileSync(cp, 'utf8') }, csvFile);
  if (!night) return null;
  night.fname = night.fname || csvFile;
  const ecg = JSON.parse(fs.readFileSync(ep, 'utf8'));
  const date = CTX._oxyEcgDate(ecg.recording && ecg.recording.startEpochMs);
  CTX._ecgByDate = {};
  CTX._ecgByDate[date] = ecg;
  const paired = CTX.oxyEcgForNight(night);
  const F = paired ? CTX.oxyComputeFusion(night, paired) : null;
  const el = OxyDex.buildNightElement(night, { provenance: null, kernel: null, ecgFusion: CTX.oxyEcgFusionBlock(F), ansAge: null, code: CODE });
  return [el];
};

const FIXTURES = [
  { name: 'OxyDex_2026-06-13_1056_summary.json', real: true, build: () => fromCSV('O2Ring S 2100_20260612230016.csv', true) },
  { name: 'OxyDex_2026-06-25_0439_summary.json', real: true, build: () => fromCSV('O2Ring S 2100_20260624222730.csv', true) },
  { name: 'synthetic_oxydex_golden.node-export.json', build: () => fromCSV('synthetic_oxydex_o2ring.csv', false) },
  /* 🔴 THE FIRST OXYDEX GOLDEN WHOSE INPUT CARRIES ABSENT SECONDS, and that absence is the whole point.
     Every other committed OxyDex fixture has `nMeasured == nTotal`, and the gapped twin
     (`synthetic_oxydex_o2ring_gap.csv`, 7200 rows of which 1800 are the device's `'- -'` no-reading)
     had NO committed output — so no fixture exercised a null-bearing night. That is why #3408's
     regression was invisible to `npm run check`: carrying absent rows made `null < 90` reachable in the
     CT counters and in the bradycardia run, and on main this input reported **1829 seconds below 80 %
     SpO₂** where the truth is ~29. A golden over this input makes the whole class visible to every
     future PR instead of to whoever happens to look. */
  {
    name: 'synthetic_oxydex_gap_golden.node-export.json',
    build: () => fromCSV('synthetic_oxydex_o2ring_gap.csv', false),
    newRecord: {
      added: '2026-10-11',
      inputs: ['synthetic_oxydex_o2ring_gap.csv'],
      note: "The first OxyDex golden over an input with ABSENT seconds (1800 of 7200 carry the device's no-reading marker). Minted with the fix for the #3408 regression it would have caught: unguarded `v < 90` / `hr < 40` counted every absent second as time below the threshold and as bradycardia. Pins the absence path — coverage, the CT counters, the ODI denominator and the measured-vs-row counts — on a committed input."
    }
  },
  /* The RICH night. The signal-quality table and its sidecar ledger exist under `opts.rich` alone, so
     no light fixture can carry them. It shares its input with the gap golden above, so the pair isolates
     exactly what the flag adds. */
  {
    name: 'synthetic_oxydex_rich_golden.node-export.json',
    build: () => fromCSV('synthetic_oxydex_o2ring_gap.csv', false, { rich: true }),
    newRecord: {
      added: '2026-12-19',
      inputs: ['synthetic_oxydex_o2ring_gap.csv'],
      note: 'SIGNAL-QUALITY-TABLE-2026-11-14 §7 — the first committed RICH OxyDex night. It pins signalQuality: three columns of ten cells and the 25-row sidecar ledger. Shares its input with synthetic_oxydex_gap_golden.node-export.json, so the pair isolates what opts.rich adds. The input carries 1800 absent seconds of 7200, so coverage and the epoch population are short of full here.'
    }
  },
  {
    name: 'OxyDex_2026-09-19_2245_stored_summary.json',
    real: true,
    build: () => fromDatWithEnvelope('Wellue_O2Ring-S_20260919224526_STORED.dat', 'Wellue_O2Ring-S_20260919224526_STORED.dat.meta.json'),
    newRecord: {
      added: '2026-09-21',
      inputs: ['Wellue_O2Ring-S_20260919224526_STORED.dat', 'Wellue_O2Ring-S_20260919224526_STORED.dat.meta.json'],
      note: 'MEASUREMENT-PROVENANCE-ROADMAP / residue 2026-09-21-measurement-envelope-hop-unexercised — the FIRST OxyDex fixture whose input is a stored O2Ring .dat night WITH its acquisition envelope (capture-host pull_session sidecar, ganglior.acquisition-evidence 1.1.0), so measurement.*.evidence.envelopeRef is a REAL session_id joined by the DSP (_attachAcqEvidence) rather than null-with-reason. 7.1 h box night 2026-09-19 (25,670 samples, device summary VALID/COMPLETE). Inputs are corpus-backed (gitignored, like the two CSV summaries): the .gitignore excludes real recordings by policy and the pair sits in the canonical corpus under smoketest-captures/stored/.'
    }
  },
  /* 🔴 THE FIRST OXYDEX FIXTURE WITH AN ECG COUNTERPART, and the pairing is the whole point. */
  {
    name: 'OxyDex_synthetic_ecg_paired_summary.json',
    build: () => fromCSVWithEcg('synthetic_oxydex_o2ring.csv', 'synthetic_ecg_night.node-export.json'),
    newRecord: {
      added: '2026-10-19',
      inputs: ['synthetic_oxydex_o2ring.csv', 'synthetic_ecg_night.node-export.json'],
      note: "residue 2026-10-06-no-committed-fixture-pairs-an-ecg — the FIRST committed OxyDex fixture whose node-export carries a non-null ecgFusion block. Every other fixture is built with ecgFusion: null, so a fusion change moved computeHash while each golden moved only its code stamps, and GATE C could not see the path at all. The ECG side is a 2 h synthetic rich ECGDex export generated from this night's own t0, desat onsets and pulse curve (tools/gen-ecg-night-pair.mjs), so the pair is a pair by construction: four autonomic surges land 3 to 5 s before the four SpO2 nadirs. Pins confirmed 4 of 4, the arousal latency, the apnea type, per-stage nadir depth, the HR cross-check and the real-HRV block. The ECG export carries no coverage, cardiorespiratory or personalization data, so crcPLV, hypoxicDosePerEvent, ecgFloor, respRateInstability and the confirmed percentage stay null-with-reason here."
    }
  }
];

const rerecord = makeRerecord({ repo: REPO, node: 'OxyDex', bundle: 'OxyDex.html', fixturesDir: UP, corpusDir: CORPUS, ManifestGate });
await runRegen({ fixtures: FIXTURES, fixturesDir: UP, corpusDir: CORPUS, check: CHECK, rerecord, absentInputHint: 'copy the O2Ring *.csv into uploads/ to regenerate' });
