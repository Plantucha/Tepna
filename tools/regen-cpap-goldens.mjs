#!/usr/bin/env node
/*
 * tools/regen-cpap-goldens.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * Regenerate CPAPDex's committed node-export fixtures by RE-RUNNING THE REAL MODULES on their
 * committed inputs and re-exporting — never by hand-editing a value (CLAUDE.md §🔏). The shared
 * scaffolding (diff/merge/rerecord/loop) lives ONCE in tools/regen-goldens-core.mjs (FOLLOWUPS-III §3);
 * this file supplies only CPAPDex's realm + fixture builders. Also reachable as
 * `node tools/regen-goldens.mjs --node CPAPDex`.
 *
 * It drives the SAME chains the equivalence/golden gates drive, in a vm realm co-loaded like
 * CPAPDex.src.html:
 *   cpapdex_synthetic_golden            _synthEdfSet → buildSessionFromEdf → buildNight → cpapBuildExport
 *   cpapdex_synthetic_edf_golden        readEDF(5 committed .edf) → CPAPDex.compute({edfSets})
 *   cpapdex_synthetic_multinight_golden 3 day-shifted nights → cpapBuildMultiNightExport
 *   cpapdex-2026-06-12 / -06-16         real AirSense EDF sets       [gitignored recordings]
 *
 *   node tools/regen-cpap-goldens.mjs           # regenerate + re-record + report what moved
 *   node tools/regen-cpap-goldens.mjs --check   # report only, write nothing (CI-safe)
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { makeRerecord, recipeInputPath, resolveCorpus, runRegen } from './regen-goldens-core.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

/* A run with no flag WRITES, so a flag that nobody reads must stop here, before the first read. The
   dispatcher imports this file and checks its own command line. */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--check', '--list-owned'] }, { tool: 'regen-cpap-goldens' });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// ESM-MIGRATION: cpapdex-dsp.js is a dual-mode ES module — shed its top-level export/import via the
// single classicify source before vm-loading. No-op on the classic co-load files.
const DexBuild = createRequire(import.meta.url)('./build-core.js');
const ManifestGate = createRequire(import.meta.url)(path.join(REPO, 'manifest-gate.js'));
// Committed fixtures are TRACKED artifacts of this checkout — never redirected (see resolveCorpus).
const UP = path.join(REPO, 'uploads');
// Raw recordings are gitignored and may live elsewhere; DEX_UPLOADS-aware, shared with verify-fixtures.
const CORPUS = resolveCorpus(REPO);
const CHECK = process.argv.includes('--check');

/* ── the CPAPDex.src.html script order (headless subset — no render/app) ── */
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
  for (const f of [
    'kernel-constants.js',
    'clock.js',
    'signal-frame.js',
    'dex-export.js',
    'metric-registry.js',
    'sq-table.js',
    'crossnight-envelope.js',
    'cpapdex-registry.js',
    'cpapdex-edf.js',
    'cpapdex-dsp.js',
    'cpapdex-cross.js',
    'cpapdex-fusion.js'
  ])
    vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

const ctx = realm();
const { CpapEdf, CpapDsp, CpapFusion } = ctx;

const ab = (p) => {
  const b = fs.readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const KINDS = ['BRP', 'PLD', 'SA2', 'EVE', 'CSL'];

/* Read one session set from a `<stamp>_<TYPE>.edf` group. */
function readSet(stamps) {
  const set = {};
  for (const [type, file] of Object.entries(stamps)) {
    const p = recipeInputPath(REPO, file);
    if (!fs.existsSync(p)) return null;
    set[type] = CpapEdf.readEDF(ab(p));
  }
  return set;
}

/* ── the five fixtures ─────────────────────────────────────────────────────────────────── */
const DAY = 86400000;
const nightOf = (sets) => CpapDsp.buildNight(sets.map((s) => CpapDsp.buildSessionFromEdf(s, {})));

/* The breathing rate of each minute is a finer record than the summaries that a REAL night commits
   (.gitignore: "summary metrics only"). So a real golden pins the series by its count and its digest,
   and no minute of it enters the repo. GATE C applies the same projection in `tests/dex-tests.js`
   (`pinCpapMinutes`); a change on one side only reds that gate. The synthetic twins keep the values. */
const pinMinutes = (ex) => {
  const ts = ex.timeseries;
  const pin = (rows) => ({ n: rows.length, fnv1a: ctx.DexKernel.fnv1a(JSON.stringify(rows)) });
  return { ...ex, timeseries: { ...ts, respRate: pin(ts.respRate), pulse: pin(ts.pulse) } };
};

const FIXTURES = [
  {
    name: 'cpapdex_synthetic_golden.node-export.json',
    builtFrom: ['cpapdex-dsp.js'],
    build: () => CpapFusion.cpapBuildExport(nightOf([CpapDsp._synthEdfSet({ oxi: true, cs: true })]))
  },
  {
    name: 'cpapdex_synthetic_edf_golden.node-export.json',
    build: () => {
      const stamps = {};
      for (const k of KINDS) stamps[k] = `20260613_231433_${k}.edf`;
      const set = readSet(stamps);
      if (!set) return null;
      return ctx.CPAPDex.compute({ edfSets: [set] });
    }
  },
  {
    /* The RICH night. The signal-quality table exists under `opts.rich` alone, so no light fixture can
       carry it. It shares its input with the EDF twin above, so the pair isolates what the flag adds. */
    name: 'cpapdex_synthetic_edf_rich_golden.node-export.json',
    newRecord: {
      added: '2026-12-19',
      note: 'SIGNAL-QUALITY-TABLE-2026-11-14 §7 — the first committed RICH CPAPDex night. It pins signalQuality: six columns of ten cells and a ledger of one companion. Shares its five EDF inputs with cpapdex_synthetic_edf_golden.node-export.json, so the pair isolates what opts.rich adds.',
      inputs: KINDS.map((k) => `20260613_231433_${k}.edf`)
    },
    build: () => {
      const stamps = {};
      for (const k of KINDS) stamps[k] = `20260613_231433_${k}.edf`;
      const set = readSet(stamps);
      if (!set) return null;
      return ctx.CPAPDex.compute({ edfSets: [set] }, { rich: true });
    }
  },
  {
    // CPAP-CLOCK-CONSUMER §4 — the committed synthetic twin that CARRIES a clock companion. The corpus
    // fixtures carry none, so they keep rung none; this one pins rung 1, the sign and the zone term
    // through the headless compute, with the device axis unchanged (board #9704). The companion is synthetic: the
    // offset (+1305.9 s) and zones (−240 device, −300 host) are the 20261127 values of board #9606.
    name: 'cpapdex_synthetic_clock_golden.node-export.json',
    builtFrom: ['cpapdex-dsp.js'],
    newRecord: {
      added: '2026-12-01',
      note: 'Committed SYNTHETIC twin carrying a tepna.cpap-clock/1 companion (CPAP-CLOCK-CONSUMER §4). Pins rung measured-disciplined, the subtracted sign and the −60 min zone term through CPAPDex.compute, with the device axis unchanged.',
      inputs: []
    },
    build: () => {
      const set = CpapDsp._synthEdfSet({ oxi: true, cs: true });
      const th = set.PLD || set.BRP || set.SA2;
      const devS = (th.clock.t0Ms + 240 * 60000) / 1000;
      const companion = CpapDsp.parseClockCompanion(
        {
          schema: 'tepna.cpap-clock/1',
          night: 'synthetic',
          offsetSec: 1305.9,
          reason: null,
          deviceZoneMin: -240,
          hostZoneMin: -300,
          windowDeviceEpochS: [devS - 21600, devS + 21600],
          anchors: 680,
          spanS: 43000,
          measuredAtMs: th.clock.t0Ms + 9 * 3600000,
          hostSync: { rows: 360, absoluteOkRows: 360, held: true, references: ['PPS'], stratumMax: 1, rootDispersionMsMax: 0.3 },
          hostSyncReason: null
        },
        'Tepna_CPAPCLOCK.json'
      );
      return ctx.CPAPDex.compute({ edfSets: [set], clockCompanions: [companion] });
    }
  },
  {
    name: 'cpapdex_synthetic_multinight_golden.node-export.json',
    builtFrom: ['cpapdex-dsp.js'],
    build: () => {
      const mk = (delta) => {
        const set = CpapDsp._synthEdfSet({ oxi: true, cs: true });
        for (const k of KINDS) {
          if (set[k] && set[k].clock && set[k].clock.t0Ms != null) set[k].clock.t0Ms += delta;
          if (set[k] && set[k].annotations) {
            for (const a of set[k].annotations) if (a.tMs != null) a.tMs += delta;
          }
        }
        return nightOf([set]);
      };
      const chrono = [mk(0), mk(DAY), mk(2 * DAY)].sort((a, b) => (a.t0Ms || 0) - (b.t0Ms || 0));
      return CpapFusion.cpapBuildMultiNightExport(chrono);
    }
  },
  {
    // REAL night — two sessions (22:28 + 04:55). Inputs are gitignored personal recordings.
    name: 'cpapdex-2026-06-12.node-export.json',
    real: true,
    build: () => {
      const a = readSet({ BRP: '20260612_222830_BRP.edf', PLD: '20260612_222830_PLD.edf', SA2: '20260612_222830_SA2.edf', EVE: '20260612_222819_EVE.edf', CSL: '20260612_222819_CSL.edf' });
      const b = readSet({ BRP: '20260613_045505_BRP.edf', PLD: '20260613_045505_PLD.edf', SA2: '20260613_045505_SA2.edf', EVE: '20260613_045457_EVE.edf', CSL: '20260613_045457_CSL.edf' });
      if (!a || !b) return null;
      return pinMinutes(CpapFusion.cpapBuildExport(nightOf([a, b])));
    }
  },
  {
    // REAL night — single session.
    name: 'cpapdex-2026-06-16.json',
    real: true,
    build: () => {
      const s = readSet({ BRP: '20260616_213618_BRP.edf', PLD: '20260616_213618_PLD.edf', SA2: '20260616_213618_SA2.edf', EVE: '20260616_213611_EVE.edf', CSL: '20260616_213611_CSL.edf' });
      if (!s) return null;
      return pinMinutes(CpapFusion.cpapBuildExport(nightOf([s])));
    }
  },
  {
    // LIVE-vs-SD COMPARATOR pin-twin — a committed SYNTHETIC BRP pair (Flow.40ms, ns=1). One wall-clock
    // flow function sampled into two files (sd started 159 s earlier, amplitude ×0.998); int16
    // quantization is the only residual (deterministic, no RNG). Reproduces the night pin's identity
    // verdict (scale ~0.998) + the 27.35-min overlap geometry the real slice showed. Real patient
    // slices stay gitignored; this twin is what CI re-runs. Golden = compareChannel over the pair.
    name: 'cpapdex_comparator_golden.json',
    newRecord: {
      added: '2026-08-24 (CPAPDEX-LIVE-SD-COMPARATOR-2026-08-23-BRIEF) — synthetic BRP pin-twin, one wall-clock flow into two files (sd −159 s, ×0.998).',
      note: 'Committed SYNTHETIC live-vs-SD pin-twin; CPAPCross.compareChannel(Flow.40ms) known-answer. Reproduces the night pin identity verdict + 27.35-min overlap; guards the readEDF→compareChannel chain.',
      inputs: ['cpapdex_comparator_live_twin_BRP.edf', 'cpapdex_comparator_sd_twin_BRP.edf']
    },
    build: () => {
      const readOne = (f) => {
        const fp = recipeInputPath(REPO, f);
        if (!fs.existsSync(fp)) return null;
        return CpapEdf.readEDF(ab(fp));
      };
      const L = readOne('cpapdex_comparator_live_twin_BRP.edf');
      const S = readOne('cpapdex_comparator_sd_twin_BRP.edf');
      if (!L || !S) return null;
      const chL = L.signals['Flow.40ms'];
      const chS = S.signals['Flow.40ms'];
      return ctx.CPAPCross.compareChannel({ t0Ms: L.clock.t0Ms, fs: chL.fs, values: chL.data }, { t0Ms: S.clock.t0Ms, fs: chS.fs, values: chS.data });
    }
  }
];

const rerecord = makeRerecord({ repo: REPO, node: 'CPAPDex', bundle: 'CPAPDex.html', fixturesDir: UP, corpusDir: CORPUS, ManifestGate });
await runRegen({ fixtures: FIXTURES, fixturesDir: UP, corpusDir: CORPUS, check: CHECK, rerecord, absentInputHint: 'copy the EDFs into uploads/ to regenerate' });
