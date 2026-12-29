/*
 * tools/regen-ppgdex-goldens.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 * Regenerate PpgDex's committed node-export fixtures by RE-RUNNING THE REAL MODULES on their
 * committed inputs, then re-recording each fixture. The shared diff/merge/rerecord/loop scaffolding
 * lives ONCE in tools/regen-goldens-core.mjs (FOLLOWUPS-III §3); this file supplies only PpgDex's
 * realm + fixture builders. Also reachable as `node tools/regen-goldens.mjs --node PpgDex`.
 *
 * PpgDex was a code-gated node WITHOUT a regenerator (CPAPDex/GlucoDex/PulseDex/MotionDex/OxyDex all
 * have one). When the integrator finger-PPG resourcing work (OXYDEX-PULSE-RESOURCING §2-4) taught the
 * PpgDex node-export to carry `recording.site`, its committed corpus golden went stale with no
 * sanctioned way to refresh it — this closes that gap, mirroring what DEEP-AUDIT-II §2.1 did for OxyDex.
 *
 * It drives the SAME seam the equivalence gate drives (tests/dex-tests.js Phase-9 `ppgdex` case) —
 * PpgDex.compute({ text }) — in a vm realm co-loaded in PpgDex.src.html order (headless subset — no
 * render/app/DOM shell). The gate's pick is the identity, so the golden IS the compute() result.
 *
 * FIXTURES
 *   PpgDex_2026-06-27_equiv   real Polar Verity Sense *_PPG.txt   [real recording, gitignored]
 *   synthetic_ppgdex_golden   committed synthetic Verity stream   [committed → runs in CI]
 *
 * USAGE
 *   node tools/regen-ppgdex-goldens.mjs           # regenerate + re-record + report what moved
 *   node tools/regen-ppgdex-goldens.mjs --check   # report only, write nothing (CI-safe)
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { makeRerecord, recipeInputPath, resolveCorpus, runRegen } from './regen-goldens-core.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

/* A run with no flag WRITES, so a flag that nobody reads must stop here, before the first read. The
   dispatcher imports this file and checks its own command line. */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--check', '--list-owned'] }, { tool: 'regen-ppgdex-goldens' });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Committed fixtures are TRACKED artifacts of this checkout — never redirected (see resolveCorpus).
const UP = path.join(REPO, 'uploads');
// Raw recordings are gitignored and may live elsewhere; DEX_UPLOADS-aware, shared with verify-fixtures.
const CORPUS = resolveCorpus(REPO);
const CHECK = process.argv.includes('--check');
const ManifestGate = createRequire(import.meta.url)(path.join(REPO, 'manifest-gate.js'));
const DexBuild = createRequire(import.meta.url)('./build-core.js');
const { PPG_REALM } = createRequire(import.meta.url)('./realm-manifest.js');

/* ── the PpgDex.src.html script order (headless subset — no render/app/DOM shell) ── */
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
  // clock.js BEFORE ppgdex-dsp.js — the DSP aliases DexClock.parseTimestamp at load.
  for (const f of PPG_REALM) vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

const { PpgDex } = realm();

/* MEASUREMENT-PROVENANCE-ROADMAP §12 — PpgDex is the THIRD emitter; its fixtures' `measurement.*.code` names
   the SHIPPED bundle, read off PpgDex.html by manifest-gate.js's projection (same recipe as
   regen-ecgdex-goldens). Build BEFORE regenerating. */
async function bundleCode() {
  const bp = path.join(REPO, 'PpgDex.html');
  if (!fs.existsSync(bp)) throw new Error('PpgDex.html is not built — run `node tools/build.mjs --app PpgDex` first (the fixtures stamp its code identity)');
  const text = fs.readFileSync(bp, 'utf8');
  const code = { manifestHash: await ManifestGate.manifestHashFromText(text), computeHash: await ManifestGate.computeHashFromText(text) };
  if (!code.manifestHash || !code.computeHash) throw new Error('PpgDex.html is not a plain-inline owned bundle — refusing to stamp a null code identity');
  return code;
}
const CODE = await bundleCode();

/* Polar Verity *_PPG.txt → compute({ text }) → the node-export (the equiv gate's pick is identity),
   or null when the input is absent (gitignored recording). */
const fromPPG = (file) => {
  const p = recipeInputPath(REPO, file);
  if (!fs.existsSync(p)) return null;
  return PpgDex.compute({ text: fs.readFileSync(p, 'utf8') }, { code: CODE });
};

/* The RICH export — `compute(input, { rich: true })`. Only `signal-orchestrate.emitPpgNodeExport`
   passes that flag in production, and it is the shape the INTEGRATOR consumes. */
const fromPPGRich = (file) => {
  const p = recipeInputPath(REPO, file);
  if (!fs.existsSync(p)) return null;
  return PpgDex.compute({ text: fs.readFileSync(p, 'utf8') }, { rich: true, code: CODE });
};

/* The SUMMARY payload the app's JSON button downloads, built through the headless builder the app
   now delegates to (row 2026-11-24-four-nodes-summary-export-payload-has-no-known-answer). It had NO
   committed fixture at all: the suite drives `compute()`, so the summary envelope a reader actually
   reads was pinned by source text only. The session is assembled exactly as `ppgdex-app.js` assembles
   one — `parsePPG` then `analyze`, plus the `ringRaw` flag the app attaches and the builder reads.
   `generated` is pinned to the recording's own start, and kernel/provenance are null, so the fixture
   holds the PAYLOAD and never the build. */
const fromSummary = (file) => {
  const p = recipeInputPath(REPO, file);
  if (!fs.existsSync(p)) return null;
  const r = PpgDex.computeResult({ text: fs.readFileSync(p, 'utf8') });
  const generated = r && r.t0Ms != null ? new Date(r.t0Ms).toISOString() : null;
  return PpgDex.buildSummaryExport(r, { kernel: null, provenance: null, generated: generated });
};

const FIXTURES = [
  { name: 'PpgDex_2026-06-27_equiv.node-export.json', real: true, build: () => fromPPG('Polar_Sense_BBBBBBBB_20260621_060523_PPG.txt') },
  { name: 'synthetic_ppgdex_golden.node-export.json', build: () => fromPPG('synthetic_ppgdex_verity.txt') },
  /* The FRAGMENTED twin (INTEGRATOR-GAP-AWARE-OVERLAP-FOLLOWUPS §2.2) — the same argument the ECGDex
     `_gapped` fixture makes, one node over. Every other committed PpgDex input is CONTIGUOUS, so
     `coverage()` returned null on all of them and `recording.coverage` — the field the Integrator's
     overlap denominator rests on — had no committed leg at all. A regression that stopped emitting
     it, or emitted the envelope instead of the segments, reproduced byte-identically on both clean
     twins. Committed input ⇒ CI re-runs it from committed bytes every push. */
  {
    name: 'synthetic_ppgdex_gapped_golden.node-export.json',
    build: () => fromPPG('synthetic_ppgdex_verity_gapped.txt'),
    newRecord: {
      added: '2026-07-31',
      inputs: ['synthetic_ppgdex_verity_gapped.txt'],
      note: 'INTEGRATOR-GAP-AWARE-OVERLAP-FOLLOWUPS §2.2 — the FRAGMENTED committed Verity twin. Two arm-off holes (6 s + 4 s) cut out of the clean 40 s twin, so recording.coverage must declare 3 segments / ~30 s recorded inside a 40 s envelope, source ble-dropout. Every other PpgDex equiv input is gapless, so the coverage emitter had no committed leg; the clean twin is retained as the control that must still declare nothing.'
    }
  },
  /* The RICH export, which is what the INTEGRATOR actually reads — and had NO committed fixture at all
     (INTEGRATOR-OXYDEX-ADAPTER-GAP-FOLLOWUPS §1, carried over from the parent's §5). Every other PpgDex
     golden is the LIGHT export: `compute({text})` emits `recording` + `ganglior_events` and NOTHING else,
     so `hrv.time.*`, `apnea.cvhrIndex` and the whole OXYDEX-PULSE-RESOURCING §Phase 2-4 wiring built on
     them were exercised only by in-test recompute. A drift in the rich block reproduced byte-identically
     on all three existing goldens, because none of them contains it. Same committed input as the clean
     twin — only the `rich` flag differs, which makes this fixture a pure test of that flag's output. */
  /* The O2Ring FINGER golden — pins PpgDex's finger DEFAULT, whatever it is. Every other committed
     PpgDex golden is a Verity (wrist, site !== 'finger'), so the finger path had no committed golden.
     This reuses the COMMITTED finger twin that already backs the O2RING-FINGER-SITE test group:
     compute({text}) with no timebase opt and a twin carrying no `# timebase=` embed ⇒ the DEFAULT.
     That default was 'device-crystal' from O2RING-ADAPTIVE-TIMEBASE Stage 3b until 2026-11-02 and is
     'host-disciplined' now (`RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md` §4 scored 93 nights against
     the H10 ECG: the crystal reads 0.24 bpm high over 22 box-QC-PASS nights, worse on 18 and better on
     none). So the golden records quality.timebase 'host-disciplined', timebaseSource 'default' and the
     host ROW rate. */
  {
    name: 'synthetic_ppgdex_o2ring_finger_golden.node-export.json',
    build: () => fromPPGRich('synthetic_ppgdex_o2ring_finger.txt'),
    newRecord: {
      added: '2026-08-08',
      inputs: ['synthetic_ppgdex_o2ring_finger.txt'],
      note: "The O2Ring FINGER golden, pinning PpgDex's finger DEFAULT. Reuses the committed finger twin from the O2RING-FINGER-SITE group, which carries no `# timebase=` embed. The RICH export (compute(input,{rich:true})) with NO timebase opt, so the golden records quality.timebase and quality.timebaseSource 'default' explicitly. The default was 'device-crystal' from O2RING-ADAPTIVE-TIMEBASE Stage 3b until 2026-11-02 and is 'host-disciplined' since, on the 93-night ECG score in RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md section 4. Every other PpgDex golden is a Verity, so the finger default has no other committed leg."
    }
  },
  /* The INVERTED-CONVENTION twin (PPG-FOOT-PLACEMENT §0). Every other committed PpgDex Verity input
     resolves to sign +1 — and every one of the 20 REAL Verity nights resolves to −1, because more blood
     absorbs more light and the raw optical signal DIPS on systole. So the committed corpus exercised a
     polarity the hardware never produces, and the path the device actually takes had no fixture at all.
     That is how `orient` could be wrong on 10 of 20 real nights while all five PpgDex goldens stayed
     green: a golden records whatever compute() returns, so it reds when a value MOVES and never when a
     value was wrong from the start. Byte-identical to the clean twin with the pulsatile term NEGATED
     (the DC is untouched — inverting the baseline too would make it unlike any real capture and would
     let a fix keying on baseline sign pass for the wrong reason), so the pair isolates polarity and
     nothing else. RICH, because the fields a mis-polarised record corrupts — hrv.*, apnea.cvhrIndex,
     quality.analyzablePct — live in the rich block. */
  {
    name: 'synthetic_ppgdex_inverted_golden.node-export.json',
    build: () => fromPPGRich('synthetic_ppgdex_verity_inverted.txt'),
    newRecord: {
      added: '2026-08-13',
      inputs: ['synthetic_ppgdex_verity_inverted.txt'],
      note: "PPG-FOOT-PLACEMENT §0 — the INVERTED-CONVENTION Verity twin, the polarity the real hardware actually produces (all 20 real nights resolve to sign -1; every other committed input resolves to +1). Byte-identical to the clean twin except the pulsatile term is negated, so the pair isolates polarity alone. Pins that detectChannel resolves a real-convention capture correctly end-to-end, through the rich block a mis-polarised record corrupts (analyzablePct, hrv.*, apnea.cvhrIndex). Minted after `orient`'s derivative-skew rule was found wrong on 10 of 20 real nights with all five existing goldens green."
    }
  },
  {
    name: 'synthetic_ppgdex_twoclock_golden.node-export.json',
    build: () => fromPPGRich('synthetic_ppgdex_verity_twoclock.txt'),
    newRecord: {
      added: '2026-10-31',
      inputs: ['synthetic_ppgdex_verity_twoclock.txt'],
      note: "Row 2026-10-29-no-committed-ppgdex-fixture-carries-a-host-axis — the TWO-CLOCK twin, the first committed PpgDex input whose host column is an independent clock. Every other committed input stamps the host from the device time, so DexClock.hostAxis reads independent:false on all of them (spread 0.75-0.93 ms, one stamp quantum), and the three goldens carrying the block publish only the side of it that says NO. This one pins the disciplined branch: independent:true, inertReason:null, timingSource 'device+host', spreadMs 9.48, and a 132 ppm rate that REACHES fs (rateApplied true over a 37 s span, the deliberate no-span-gate of board #2180). The divergence is a link stall of 9 ms between 14 s and 22 s, above CK_AXIS_INERT_MS and far below PPG_OFFSET_STEP_BOUND_MS, so the axis stays ONE segment and this fixture does not also become the first committed multi-segment night. Byte-identical to the clean twin except the Phone timestamp column. RICH, because PpgDex publishes recording.hostAxis only under opts.rich."
    }
  },
  {
    name: 'synthetic_ppgdex_rich_golden.node-export.json',
    build: () => fromPPGRich('synthetic_ppgdex_verity.txt'),
    newRecord: {
      added: '2026-08-01',
      inputs: ['synthetic_ppgdex_verity.txt'],
      note: 'INTEGRATOR-OXYDEX-ADAPTER-GAP-FOLLOWUPS §1 — the INTEGRATOR-FACING rich export (compute(input,{rich:true})), which had no committed fixture. Pins hrv.time.{sdnn,rmssd,sdnnRobust}, hrv.frequency, hrv.confidence, apnea.cvhrIndex and recording.site — every field integrator-dsp adaptPpgDex reads. Shares the clean twin input with synthetic_ppgdex_golden.node-export.json, so the pair isolates exactly what opts.rich adds.'
    }
  },
  {
    name: 'synthetic_ppgdex_summary.export.json',
    build: () => fromSummary('synthetic_ppgdex_verity.txt'),
    newRecord: {
      added: '2026-11-25',
      inputs: ['synthetic_ppgdex_verity.txt'],
      note: 'The PpgDex summary export payload (the app JSON button), through the headless ppgBuildSummaryExport. Row 2026-11-24-four-nodes-summary-export-payload-has-no-known-answer: this envelope was built inline in ppgdex-app.js buildV2, where no committed fixture could reach it, and the source pins in tests/dex-tests.js read named keys and never the bytes. Shares the clean twin input with synthetic_ppgdex_golden.node-export.json, so the pair isolates what the summary road adds over the node-export one. `generated` is pinned to the recording start, and kernel/provenance are null, so the fixture holds the PAYLOAD and never the build.'
    }
  }
];

const rerecord = makeRerecord({ repo: REPO, node: 'PpgDex', bundle: 'PpgDex.html', fixturesDir: UP, corpusDir: CORPUS, ManifestGate });
await runRegen({ fixtures: FIXTURES, fixturesDir: UP, corpusDir: CORPUS, check: CHECK, rerecord, absentInputHint: 'copy the Polar Verity *_PPG.txt into uploads/ to regenerate' });
