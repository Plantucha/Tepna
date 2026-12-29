#!/usr/bin/env node
/*
 * tools/regen-integrator-goldens.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * Regenerate the Integrator's committed golden by RE-RUNNING THE REAL MODULES on inputs rebuilt
 * in-code — never by hand-editing a value (CLAUDE.md §🔏). Shared scaffolding lives in
 * tools/regen-goldens-core.mjs; this file supplies only the Integrator's realm + fixture builder.
 *
 * WHY IT EXISTS (DEEP-AUDIT-III §6.6 → FOLLOWUPS §1.5). `tools/regen-goldens.mjs`'s NODES map covered
 * all 8 nodes but NOT the Integrator — yet provenance/Integrator.json carries a code-gated fixture with
 * a real `verifiedUnder` stamp and a live equiv leg. So a TCH-fusion change that legitimately MOVED that
 * output had NO sanctioned way to be re-recorded, and hand-editing is forbidden: the only legal move was
 * blocked. This closes the last empty cell in the class-13 coverage matrix.
 *
 * SINGLE-SOURCED INPUTS. The three-node co-recorded night is built by tests/tch-golden-inputs.js, the
 * SAME builder the equivalence gate uses. A private copy here would drift from the gate — the
 * sibling-divergence class the parent audit exists to fix — so there is exactly one builder and the
 * gate's own `≡ committed golden` assertion proves this tool and that gate agree.
 *
 * FIXTURE
 *   integrator_tch_golden.node-export.json   inputs rebuilt IN-CODE (inputHashes:{}) — a pure function
 *                                            of Integrator code; no node compute is ever run, so an
 *                                            OxyDex/ECGDex/PpgDex DSP change cannot move it.
 *
 * USAGE
 *   node tools/regen-integrator-goldens.mjs           # regenerate + re-record + report what moved
 *   node tools/regen-integrator-goldens.mjs --check   # report only, write nothing (CI-safe)
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { makeRerecord, resolveCorpus, runRegen } from './regen-goldens-core.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

/* A run with no flag WRITES, so a flag that nobody reads must stop here, before the first read. The
   dispatcher imports this file and checks its own command line. */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--check', '--list-owned'] }, { tool: 'regen-integrator-goldens' });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Committed fixtures are TRACKED artifacts of this checkout — never redirected (see resolveCorpus).
const UP = path.join(REPO, 'uploads');
// Raw recordings are gitignored and may live elsewhere; DEX_UPLOADS-aware, shared with verify-fixtures.
const CORPUS = resolveCorpus(REPO);
const CHECK = process.argv.includes('--check');
const require = createRequire(import.meta.url);
const ManifestGate = require(path.join(REPO, 'manifest-gate.js'));
const DexBuild = require(path.join(REPO, 'tools', 'build-core.js'));
const { tchGoldenInputs } = require(path.join(REPO, 'tests', 'tch-golden-inputs.js'));
const { apneaNullTwins } = require(path.join(REPO, 'tests', 'apnea-null-twins.js'));
const { respirationFusionTwins } = require(path.join(REPO, 'tests', 'respiration-fusion-twins.js'));
const { fusionNightTwins } = require(path.join(REPO, 'tests', 'fusion-night-twins.js'));
globalThis.tchGoldenInputs = tchGoldenInputs; // hrstat-class-twins builds ON the TCH night, so it needs the builder in scope
const { hrStatClassTwins } = require(path.join(REPO, 'tests', 'hrstat-class-twins.js'));

/* Integrator.src.html script order (headless subset — no render/app/DOM shell). */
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
  // clock.js BEFORE integrator-dsp.js — the delegating DSP aliases DexClock.parseTimestamp at load.
  for (const f of ['kernel-constants.js', 'clock.js', 'signal-frame.js', 'dex-export.js', 'metric-registry.js', 'event-coupling.js', 'integrator-tch.js', 'integrator-dsp.js'])
    if (fs.existsSync(path.join(REPO, f))) vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

const ctx = realm();
/* integrator-dsp.js declares its fusion functions at module top level (the equivalence gate reaches
   them as `ctx.adaptEnvelopeNode` / `ctx.fuseHRVConsensus`, not through window.IntegratorDSP), so read
   them the same way the gate's runner does — one seam, no second convention. */
const adaptEnvelopeNode = ctx.adaptEnvelopeNode;
const runFusion = ctx.runFusion;
const buildFusionExport = ctx.buildFusionExport;
const fuseHRVConsensus = ctx.fuseHRVConsensus;
const fuseApneaEvents = ctx.fuseApneaEvents;
const fuseRespirationRate = ctx.fuseRespirationRate;

/* adapt → fuseHRVConsensus, exactly the seam the equivalence gate drives. */
const buildTch = () => {
  if (typeof adaptEnvelopeNode !== 'function' || typeof fuseHRVConsensus !== 'function') return null;
  const recs = tchGoldenInputs().map((x) => adaptEnvelopeNode(x.json, x.node, x.node)[0]);
  return {
    schema: {
      name: 'ganglior.integrator-tch-golden',
      version: '1.0',
      doc: 'Deterministic HR-hat (ECG+PPG+Oxy) golden — first code-gated Integrator fixture (INTEGRATOR-THREE-CORNERED-HAT-FOLLOWUPS-II §2). Inputs rebuilt in-code by the equivalence gate.'
    },
    consensus: fuseHRVConsensus(recs, 1000)
  };
};

/* The APNEA-NULL twins (DEEP-AUDIT-VI-FOLLOWUPS §4.3). Before these, the Integrator's only
   code-gated fixture was the TCH consensus above, which carries no `apneaNullModel` at all — so
   §4.2b changed the reportability gate and `regen` reported "0 moved" because NOTHING COMMITTED
   COULD EXPRESS THE CHANGE. That is silence by construction, the failure class this repo keeps
   finding, and it is what these close.
   FOUR twins, and each earns its place by catching a mutant the others miss:
     coupled/uncoupled — the two DIRECTIONS of the gate (published / withheld). A corpus with one
       direction can only half-fail: a null that published everything would go green on `coupled`.
     gapped            — the ONLY twin that sees `_coveredShift`; on a single-segment night a
       covered-time wrap and a wall-clock wrap are identical, measured.
     contended         — the ONLY twin that sees the null scoring the PUBLISHED matching. Its desats
       cluster 12 s apart so they compete for one surge; elsewhere an exclusive and a non-exclusive
       scorer agree, so the central claim of §4.2b was unwitnessed.
   ONE fixture, four twins: any byte of any twin moving reds the ledger. */
/* D3's twins (owner ruling 2026-09-17). Before these, NOTHING COMMITTED COULD EXPRESS THE RULING:
   neither OxyDex GATE-B fixture carries `tchEpochs` or `hrStat` at all, and these Integrator goldens'
   inputs are exports still labelled `median-rate`, so `hrStatMixed` read mixed before and after the
   change. Both regen tools reported "0 moved" — silence by construction, exactly as the apnea twins
   below were minted to close.
   TWO nights because one direction can only half-fail: `comparable` catches a REVERT to name-equality
   keying (three distinct names, legs agreeing to 0.3 sigma, flag must stay false); `incomparable`
   catches a flag hard-wired to false, which would sail through the first twin with the guard gone. */
const buildHrStatTwins = () => {
  if (typeof adaptEnvelopeNode !== 'function' || typeof fuseHRVConsensus !== 'function') return null;
  const out = {
    schema: {
      name: 'ganglior.integrator-hrstat-class-twins',
      version: '1.0',
      doc: "Committed synthetic twins for D3's comparability-keyed hrStatMixed. Inputs rebuilt in-code by tests/hrstat-class-twins.js on top of tests/tch-golden-inputs.js — the same night the equivalence gate uses, with only the per-epoch hrStat label differing between the two twins."
    },
    twins: {}
  };
  for (const k of ['comparable', 'incomparable']) {
    const recs = hrStatClassTwins(k).map((x) => adaptEnvelopeNode(x.json, x.node, x.node)[0]);
    const fused = fuseHRVConsensus(recs, 1000);
    /* PER BLOCK, not top-level — `fuseHRVConsensus` publishes the flag inside `blocks[]`, and reading
       `fused.hrStatMixed` yields undefined, which serialises to null and makes BOTH twins identical.
       Caught by checking the minted bytes discriminated rather than trusting that they would. */
    out.twins[k] = fused && Array.isArray(fused.blocks) ? fused.blocks.map((b) => ({ hrStats: b.hrStats || null, hrStatMixed: typeof b.hrStatMixed === 'boolean' ? b.hrStatMixed : null })) : null;
  }
  return out;
};

const buildApneaTwins = () => {
  if (typeof adaptEnvelopeNode !== 'function' || typeof fuseApneaEvents !== 'function') return null;
  const T = apneaNullTwins();
  const out = {
    schema: {
      name: 'ganglior.integrator-apnea-null-twins',
      version: '1.0',
      doc: 'Committed synthetic twins for the apnea chance-null (DEEP-AUDIT-VI-FOLLOWUPS §4.3) and for its attribution block (the contributions contract §1 — the four-node `attributed` twin is the only one whose block is not all-null). Inputs rebuilt in-code by tests/apnea-null-twins.js, the same builder the equivalence gate uses.'
    },
    twins: {}
  };
  for (const k of ['coupled', 'uncoupled', 'gapped', 'contended', 'attributed']) {
    const recs = T[k].map((x) => adaptEnvelopeNode(x.json, x.node, x.node)[0]);
    const fused = fuseApneaEvents(recs, 120000, {});
    /* `contributions` is minted here, not asserted here: a block that is all-null on the four
       two-node twins and carries shares on the four-node one is exactly the discrimination the
       fixture exists to hold (VERDICT-CONTRIBUTIONS §1). */
    out.twins[k] = fused
      ? {
          nullModel: fused.nullModel,
          nConf: fused.findings.length,
          confirmedAHI: fused.confirmedAHI,
          confirmedAHIReportable: fused.confirmedAHIReportable,
          overlapHours: fused.overlapHours,
          contributions: fused.contributions || null
        }
      : null;
  }
  return out;
};

const buildRespTwins = () => {
  if (typeof adaptEnvelopeNode !== 'function' || typeof fuseRespirationRate !== 'function') return null;
  const T = respirationFusionTwins();
  const out = {
    schema: {
      name: 'ganglior.integrator-respiration-fusion-twins',
      version: '1.0',
      doc: 'Committed synthetic twins for fuseRespirationRate (residue 2026-09-02-respiration-fusion-no-fixture). Inputs rebuilt in-code by tests/respiration-fusion-twins.js; only the FUSED verdicts are committed.'
    },
    twins: {}
  };
  for (const k of ['agree', 'disjoint', 'sameNode', 'single']) {
    const recs = T[k].map((x) => adaptEnvelopeNode(x.json, x.node, x.node)[0]);
    const fused = fuseRespirationRate(recs);
    /* Record what the function RETURNS, not what I assumed it returns. The first version of this
       builder pinned `brpm` and `methods`; the real fields are `consensusBrpm` and `mechanisms`, so
       the golden captured an undefined value and a null beside a perfectly good fusion — a fixture
       that would have gone green while pinning nothing about the number it exists to protect. */
    out.twins[k] = fused
      ? {
          n: fused.n,
          consensusBrpm: fused.consensusBrpm,
          spreadBrpm: fused.spreadBrpm,
          agree: fused.agree,
          overlapVerified: fused.overlapVerified,
          mechanisms: fused.mechanisms || null,
          mechanismsIndependent: fused.mechanismsIndependent
        }
      : null;
  }
  /* 🔴 ANTI-VACUITY, ENFORCED AT MINT TIME. The rate lives at a DIFFERENT path per node
     (hrv.frequency.respRate vs motion.respRateBrpm); a twin that put it anywhere else yields zero
     candidates and every downstream assertion passes on an empty fusion — which is precisely the
     blindness this fixture exists to end. So refuse to write a golden whose positive control is null. */
  if (!out.twins.agree) throw new Error('respiration twins: `agree` produced NO fusion — the fixture would be vacuous, refusing to write it');
  return out;
};

/* NIGHT-LEVEL fusion — `runFusion` → `buildFusionExport`, the pair no code-gated fixture re-ran
   (residue `2026-09-05-integrator-fusion-no-code-gated-fixture`). The sub-fuser twins above pin
   their own fuser; this pins the assembled night.

   ⚠ `generated` MUST be stripped at EVERY depth, not just the top. It appears twice — top level and
   nested under `schema` — and stripping only the top one leaves two timestamp leaves that differ
   between two calls in the SAME process, at identical byte LENGTH. That reads as nondeterminism and
   would make this fixture flap in CI forever. */
const VOLATILE_KEYS = new Set(['generated']);
const stripVolatile = (v) => {
  if (Array.isArray(v)) return v.map(stripVolatile);
  if (v && typeof v === 'object') {
    const c = {};
    for (const k of Object.keys(v).sort()) if (!VOLATILE_KEYS.has(k)) c[k] = stripVolatile(v[k]);
    return c;
  }
  return v;
};

const buildNightFusion = () => {
  if (typeof adaptEnvelopeNode !== 'function' || typeof runFusion !== 'function' || typeof buildFusionExport !== 'function') return null;
  const T = fusionNightTwins();
  const out = {
    schema: {
      name: 'ganglior.integrator-fusion-night-twins',
      version: '1.0',
      doc: 'Committed synthetic multi-node nights re-run through runFusion -> buildFusionExport. Inputs rebuilt in-code by tests/fusion-night-twins.js, so inputHashes is {} and CI reproduces them with no corpus. `generated` is stripped at every depth: it appears at the top level and under schema, and both move per call.'
    },
    nights: {}
  };
  for (const k of ['apneaNight', 'uncoupledNight', 'hrvNight']) {
    const recs = T[k].map((x) => adaptEnvelopeNode(x.json, x.node, x.node)[0]).filter(Boolean);
    out.nights[k] = stripVolatile(buildFusionExport(recs, runFusion(recs, {})));
  }
  /* NON-VACUITY, in the shape the respiration builder already uses: a night that fused to nothing
     would pin nothing while reading green. `hrvNight` is named explicitly because it is the ONLY
     twin that populates hrvConsensus — if it ever stops, the pair silently loses that surface. */
  const nEmpty = (v) => v == null || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
  for (const k of Object.keys(out.nights)) {
    if (nEmpty(out.nights[k])) throw new Error('fusion-night twins: `' + k + '` produced NO export — refusing to write a vacuous fixture');
  }
  if (nEmpty(out.nights.hrvNight.hrvConsensus)) {
    throw new Error('fusion-night twins: hrvNight no longer populates hrvConsensus — the pair would lose that surface silently');
  }
  if (JSON.stringify(out.nights.apneaNight) === JSON.stringify(out.nights.uncoupledNight)) {
    throw new Error('fusion-night twins: coupled and uncoupled nights fused IDENTICALLY — the pair cannot express coupling');
  }
  return out;
};

const FIXTURES = [
  /* `builtFrom` names the source that builds each input IN CODE (regen-goldens-core.mjs ownedListing),
     read from the builder each `build*` calls. A fixture whose input is a function has no `uploads/`
     name, and without this every rebase held all five as undeclared. */
  { name: 'integrator_tch_golden.node-export.json', real: false, build: buildTch, builtFrom: ['tests/tch-golden-inputs.js'] },
  {
    name: 'integrator_fusion_night_twins.node-export.json',
    real: false,
    build: buildNightFusion,
    newRecord: true,
    builtFrom: ['tests/fusion-night-twins.js', 'tests/apnea-null-twins.js', 'tests/tch-golden-inputs.js', 'tests/respiration-fusion-twins.js']
  },
  {
    name: 'integrator_respiration_fusion_twins.node-export.json',
    real: false,
    build: buildRespTwins,
    builtFrom: ['tests/respiration-fusion-twins.js'],
    newRecord: {
      added: '2026-09-03',
      inputs: [],
      note: 'ADDED 2026-09-03 (residue 2026-09-02-respiration-fusion-no-fixture). The respiration-fusion path had NO committed fixture, so a value going missing from it was undetectable — not "nothing reflected the defect" but NOTHING COULD. That is why PpgDex\'s exported respiration reached no fusion for a month with every gate green. Four twins isolate the two guards fuseRespirationRate names: temporal overlap, and one-observer-per-node before the n>=2 floor.'
    }
  },
  {
    name: 'integrator_hrstat_class_twins.node-export.json',
    real: false,
    build: buildHrStatTwins,
    builtFrom: ['tests/hrstat-class-twins.js', 'tests/tch-golden-inputs.js'],
    newRecord: {
      added: '2026-09-18',
      inputs: [],
      note: "ADDED 2026-09-18 (D3, owner ruling 2026-09-17; residue 2026-09-17-no-fixture-expresses-epoch-hrstat). OxyDex's epoch HR moved median->mean and the Integrator's mixed-statistic flag moved from NAME EQUALITY to measured COMPARABILITY — and both regen tools reported \"0 fixtures moved\", because NO committed artifact could express either half: neither OxyDex GATE-B fixture carries tchEpochs or hrStat at all, and these goldens' inputs are exports still labelled median-rate, so hrStatMixed read mixed before and after. Silence by construction, the same failure integrator_apnea_null_twins was minted to close. TWO twins because one direction can only half-fail: `comparable` (ECGDex+PpgDex rate-of-mean, OxyDex mean-rate) must read hrStatMixed FALSE and is what catches a revert to name-equality keying; `incomparable` (OxyDex median-rate) must read TRUE and is what catches a flag hard-wired false, which would pass the first twin with the guard gone. Inputs rebuilt in-code from tests/tch-golden-inputs.js — the same night the equivalence gate consumes — with ONLY the per-epoch hrStat label differing, so a byte difference between the twins can only be the label. Generated by re-running the real modules; never hand-edited."
    }
  },
  {
    name: 'integrator_apnea_null_twins.node-export.json',
    real: false,
    build: buildApneaTwins,
    builtFrom: ['tests/apnea-null-twins.js'],
    // `newRecord` = MINT this fixture's ledger entry if absent, rather than skip. Without it,
    // standing up a new fixture means hand-writing an export AND a ledger record — the two things
    // §🔏 forbids outright. With it the bytes come from the real modules and the hashes from the gates.
    newRecord: {
      added: '2026-09-02',
      inputs: [],
      note: "ADDED 2026-09-02 (DEEP-AUDIT-VI-FOLLOWUPS §4.3). The Integrator's only code-gated fixture was integrator_tch_golden, a TCH consensus export carrying NO apneaNullModel — so when §4.2b replaced the apnea reportability gate's chance-null, `regen` reported \"0 fixtures moved\" because no committed artifact could express the change. Silence by construction, not evidence. FOUR twins, inputs rebuilt in-code by tests/apnea-null-twins.js (the same builder the equiv gate uses, so the two cannot drift): `coupled` and `uncoupled` are the two DIRECTIONS of the gate (published at the surrogate floor / withheld mid-range) because a corpus expressing one direction can only half-fail; `gapped` declares recording.coverage.segments with a 100-min hole and is the ONLY twin that can see _coveredShift, since on a single-segment night a covered-time wrap and a wall-clock wrap are byte-identical; `contended` clusters desats 12 s apart so several compete for one surge, and is the ONLY twin that can see the null scoring the PUBLISHED exclusive matching — elsewhere an exclusive and a non-exclusive scorer agree, leaving §4.2b's central claim unwitnessed. Each of the five mutants tried against this fixture moves its bytes; the last two are each caught by exactly one twin. Generated by re-running the real modules via tools/regen-integrator-goldens.mjs, never hand-edited."
    }
  }
];

const rerecord = makeRerecord({ repo: REPO, node: 'Integrator', bundle: 'Integrator.html', fixturesDir: UP, corpusDir: CORPUS, ManifestGate });
await runRegen({
  fixtures: FIXTURES,
  fixturesDir: UP,
  corpusDir: CORPUS,
  check: CHECK,
  rerecord,
  absentInputHint: 'inputs are rebuilt in-code — an absent build means the Integrator realm failed to load'
});
