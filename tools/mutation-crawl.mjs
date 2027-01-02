// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/**
 * MUTATION CRAWL — run the MEASUREMENT unattended, so a person only does the judgement.
 *
 * A mutation sweep produces survivors. A survivor is not a work item: on `ppgdex-dsp.js`, 767 of them
 * across 84 functions, and roughly three quarters cannot be killed by ANY input. Turning that pile
 * into work means, per survivor, finding an input that separates it from the original — mechanical,
 * slow, and exactly what a machine should do while nobody is watching.
 *
 * So this crawls: sweep → triage → probe → append to a work list. It runs for hours, resumes after a
 * crash, and hands back "these N mutants ARE killable, and here is the input that proves it for each"
 * instead of "here are 767 survivors, good luck".
 *
 * WHAT IT DELIBERATELY DOES NOT DO — WRITE TESTS.
 * Every kill in this repo's mutation work came from reading a distinguishing input and deciding what
 * CONTRACT it implies: that a flat spectrum means "no peak" rather than "rate zero"; that a refusal
 * must still NAME the node it is refusing. A script can hand you the input. It cannot decide what the
 * code ought to promise, and a generated assertion that merely pins current output would kill the
 * mutant while proving nothing. The judgement stays with the author.
 *
 * IT NEVER TOUCHES SOURCE, TESTS, OR GIT. It writes only under its results directory. `mutate.mjs`
 * does mutate files while sweeping, but only inside its own disposable worktrees (`--jobs > 1`), and
 * it carries its own on-disk backup + `recoverStale()` for the case where it is killed mid-run.
 *
 * THE NUMBER IT REPORTS IS A LOWER BOUND, AND THE PROVENANCE TRAVELS WITH IT.
 * "Killable" means "this battery found a distinguishing input". A battery too narrow to make two
 * outputs differ reports "equivalent" about ITSELF, not about the code — measured, twice, painfully:
 * one probe read `PPGDSP.loadOwnExport`, which is `undefined`, so every case threw the identical
 * "not a function" and original matched mutant BY CONSTRUCTION. It reported 0 of 22. Pointed at the
 * right handle, the same battery found 17. Every record therefore carries `battery` (which one) and
 * `batteryInputs` (how many), and a probe whose outputs never varied is reported as UNUSABLE rather
 * than as evidence of equivalence.
 *
 * USAGE
 *   node tools/mutation-crawl.mjs                        # crawl the default DSP fleet
 *   node tools/mutation-crawl.mjs --file hrvdex-dsp.js   # one file (repeatable)
 *   node tools/mutation-crawl.mjs --max-hours 40         # stop starting new work after 40 h
 *   node tools/mutation-crawl.mjs --jobs 12              # pin the worker pool (default: mutate.mjs
 *                                                        sizes it from cores AND free memory)
 *   node tools/mutation-crawl.mjs --out /tmp/crawl       # results directory
 *   node tools/mutation-crawl.mjs --status               # read the checkpoint, run nothing
 *   node tools/mutation-crawl.mjs --selftest             # known-answer, touches nothing
 *
 * Resume is automatic, at three levels, and each is guarded by the hash of the source file and of
 * `tests/dex-tests.js` — never by time or by trust:
 *   · a file whose result carries `complete: true` is skipped entirely;
 *   · a file whose SWEEP completed but whose PROBE failed reuses the cached sweep (no re-test);
 *   · a sweep interrupted mid-flight resumes from `mutate.mjs`'s journal.
 * If either hash has moved, the cache and the journal are refused and the sweep runs cold, saying
 * which input changed. The per-file ceiling is whatever remains of `--max-hours`, not a constant.
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-19). The default
 * results folder is the untracked `.mutation-crawl` beside this tool, and `--out` moves it.
 * `judgeRootOrDie` stands before the first write, so a crawl launched from another checkout exits 2.
 * The row stays pending, as the brief asks.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { recoverStale, pendingBackups } from './mutate-recover.mjs';
import vm from 'node:vm';
import { isCliEntry } from './argv-guard.mjs';
import { judgeRootOrDie } from './write-root.mjs';
import { escapeRe } from './regex-escape-core.mjs';
import { classify, CLS_CODE, CLS_COMMENT } from './js-lex.mjs';
import { buildScope, carryJournal, fnHasher, groupHashes, readScopeHeader } from './mutate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const OUT = opt('--out', join(ROOT, '.mutation-crawl'));
/* NO LOCAL DEFAULT, deliberately. This tool does not run the workers — `mutate.mjs` spawns them, and
   it is the one that knows what a worker costs. Duplicating a sizing rule here produced exactly the
   drift CLAUDE.md warns about for any two-copy threshold: `mutate.mjs` grew a memory-aware default
   and this file went on passing a core-derived 16 straight past it, because an explicit `--jobs`
   always wins. So the flag is forwarded ONLY when a caller actually gave one; otherwise the value is
   `mutate.mjs`'s to choose. Measured cost of the old behaviour: 16 workers under `tepna-nightly-triage`
   drove the unit's **cgroup** MemoryPeak to 16.57 GB. That figure includes reclaimable page cache and
   is therefore an upper bound rather than the workers' own memory (residue
   `2026-09-23-memorypeak-is-a-cgroup-figure`); `mutate.mjs` carries the full reading. */
const JOBS = has('--jobs') ? +opt('--jobs', '0') : null;
const MAX_MS = +opt('--max-hours', 48) * 3600 * 1000;
const T0 = Date.now();

/* PHASE 1 of MUTATION-FLEET-EXPANSION-2026-08-25: the fleet is no longer the nine DSPs. Both additions
   were VERIFIED to mutate effectively in this realm before being added, because each carries a reason
   it might silently not:

   · `clock.js` is ALSO IN `SPINE` above, so it is loaded PRISTINE before every target. That ordering
     could have made a clock.js mutant a no-op — the pristine copy installing `DexClock` and the
     mutated one being ignored — which would read as "every mutant survives", a finding-shaped nothing.
     It does not: the target runs AFTER the spine (line ~227 vs ~225) and overwrites it. Measured with
     a `tzOffset` mutant through `parseTimestamp(1700000000000)`:
         pristine  tMs=1699982000000  offsetMin=-300
         mutated   tMs=1699999999001  offsetMin=-0.01665
   · `manifest-gate.js` carries ONE deliberate NUL byte, which makes `file(1)` call it `data` and plain
     `grep` skip it silently (fleet memory: grep-cannot-see-manifest-gate — use `git grep`). The realm
     is unaffected: the NUL survives into the string and the module evaluates, exposing 11 functions
     (`isPlainInline`, `plainInlineAssets`, `sha256hex`, `sha16`, `manifestHashFromText`, …).

   Both checks are the examined-nothing rule applied to the expansion itself: a file that generates
   mutants is not thereby a file whose mutants DO anything. */
const DEFAULT_FLEET = [
  'hrvdex-dsp.js',
  'motiondex-dsp.js',
  'pulsedex-dsp.js',
  'cpapdex-dsp.js',
  'glucodex-dsp.js',
  'ppgdex-dsp.js',
  'oxydex-dsp.js',
  'ecgdex-dsp.js',
  'integrator-dsp.js',
  'eegdex-dsp.js',
  'clock.js',
  'manifest-gate.js',
  /* MEASUREMENT-INSTANCE-CONTRACT-2026-09-17 — a validator whose mutants nothing kills is a validator
     that asserts nothing, which is the one failure mode a schema authority cannot afford. */
  'measurement-block.js',
  'verdict.js',
  /* PHASE 2a — the priority pair named in MUTATION-FLEET-EXPANSION §2: the binary EDF parser and the
     crossnight stats. User-facing math, and a binary parser is where a surviving mutant is least
     likely to be caught by eye. §2a's survey measured all six as loading on SPINE alone with their
     own handle (CpapEdf, CPAPCross, ECGCross, OXYCross, PPGCross, PulseCross) and NO
     `typeof X !== 'undefined'` guards, so no co-load recipe and no incomplete-realm false-kill risk.
     Measured mutant load: 227 + 211 + 99 + 101 + 95 + 93 = 826, against Phase 1's 259. The fleet goes
     11 → 17 files; if the overnight budget needs throttling, cpapdex-edf and cpapdex-cross are half
     of that total between them. */
  'cpapdex-edf.js',
  'cpapdex-cross.js',
  'ecgdex-cross.js',
  'oxydex-cross.js',
  'ppgdex-cross.js',
  'pulsedex-cross.js',
  /* PHASE 2b — the remainder of MUTATION-FLEET-EXPANSION §2's measured twenty (2026-08-26): the
     nine registries, the shared metric-registry, the co-load trio and cpapdex-fusion. Per §2a's
     recipe survey all expose handles and load standalone; cpapdex-fusion is the ONE file where an
     incomplete realm can FALSE-KILL (it guards with `typeof X !== 'undefined'`) — its kills are not
     trusted until the realm-completeness check in that survey row is honoured. oxydex-fusion is
     DELIBERATELY absent: §2a reclassified it to Phase 3 (DOM-coupled page-scope render file). */
  'cpapdex-registry.js',
  'ecgdex-registry.js',
  'glucodex-registry.js',
  'hrvdex-registry.js',
  'motiondex-registry.js',
  'oxydex-registry.js',
  'ppgdex-registry.js',
  'pulsedex-registry.js',
  'metric-registry.js',
  'cpapdex-coimport.js',
  'crossnight-envelope.js',
  'dex-coload.js',
  'cpapdex-fusion.js'
];

const log = (s) => process.stderr.write('  ' + s + '\n');

/* ── ANOTHER SWEEP ON THE BOX IS A REASON TO WAIT, NOT TO COMPETE ───────────────────────────────
   Two sweeps on 24 cores do not take twice as long each — they start TIMING OUT, and a timed-out
   mutant is scored INVALID and silently leaves the denominator. Measured: a contended run reported
   `killed 79 invalid 25` and read as if a quarter of a module's coverage had vanished. Unattended,
   nobody is there to notice, so the crawl backs off instead.

   Matched on the command line rather than by process group, and this function is careful to exclude
   ITS OWN pid: `pgrep -f` matching your own command line is a classic self-deadlock, and a wait loop
   that waits on itself never exits. */
export function otherSweepPids(psOutput, selfPid) {
  const out = [];
  for (const line of String(psOutput).split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const cmd = m[2];
    if (pid === selfPid) continue;
    if (!/\bnode\b/.test(cmd)) continue;
    if (!/tools\/mutate\.mjs/.test(cmd)) continue;
    if (/mutation-crawl/.test(cmd)) continue; // our own launcher, not a sweep
    out.push(pid);
  }
  return out;
}
function busy() {
  try {
    return otherSweepPids(execSync('ps -eo pid,args --no-headers', { encoding: 'utf8' }), process.pid);
  } catch {
    return [];
  }
}
async function waitForQuiet() {
  for (;;) {
    const b = busy();
    if (!b.length) return true;
    if (Date.now() - T0 > MAX_MS) return false;
    log('another sweep is running (pid ' + b.join(', ') + ') — waiting 5 min rather than competing');
    await new Promise((r) => setTimeout(r, 300000));
  }
}

/* ── REALM LOADING ──────────────────────────────────────────────────────────────────────────────
   A DSP is an IIFE that hangs its API off a global. WHICH global differs per file and sometimes per
   FUNCTION within a file — `PPGDSP` and `PpgDex` are both present in ppgdex-dsp.js and do not carry
   the same members. So do not guess a name: load, then collect every global object that owns
   functions, and let the caller look a function up across all of them. Guessing the handle is the
   bug that made a probe report 0 of 22. */
/* THE SPINE MUST BE CO-LOADED FIRST. `clock.js` is inlined into every bundle and the delegating DSPs
   (oxydex/pulsedex/hrvdex/ecgdex/integrator) alias `DexClock` at module scope — so a realm without it
   throws `DexClock is not defined` at LOAD, before a single function exists to probe. Measured: the
   first end-to-end run of this crawler reported "0 KILLABLE of 298 survivors" for exactly that
   reason, and looked like a finding.

   This list is WIDER than `dex-coload.js`'s `shared:` (which is `['clock.js']` alone) and the comment
   here used to claim it mirrored it — it does not, and should not: co-loading is about what a running
   app needs, this is about what a module body can reference before any function is called. It also
   carried `dex-units.js`, which does not exist in this repo and never has; every load is
   `existsSync`-guarded so it cost nothing but a reader's confidence. Each entry below resolves. */
const SPINE = ['clock.js', 'clock-seam.js', 'kernel-constants.js', 'metric-registry.js', 'dex-export.js', 'signal-frame.js'];
export function loadRealm(text) {
  const src = String(text).replace(/^export .*$/gm, '');
  const ctx = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    Math,
    Date,
    JSON,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Float64Array,
    Float32Array,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int32Array,
    ArrayBuffer,
    DataView,
    BigInt,
    TextDecoder,
    TextEncoder,
    RegExp,
    Error,
    TypeError,
    RangeError,
    Map,
    Set,
    WeakMap,
    Promise,
    setTimeout,
    clearTimeout,
    structuredClone
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.self = ctx;
  ctx.global = ctx;
  /* ── A DOM STUB, BECAUSE A DSP THAT TOUCHES `document` AT LOAD TIME IS NOT A DSP THAT NEEDS A DOM.
     `oxydex-dsp.js:153` reads `document.documentElement.outerHTML` while the module body runs, so the
     whole realm threw `document is not defined` and the probe reported UNMEASURED for the fleet's
     LARGEST file — 1477 survivors, more than every other node's survivors put together, invisible
     for two full crawls (measured 2026-08-16 and again on 2026-08-17 after a 193-minute re-sweep).
     Six references in that file, all incidental: an `outerHTML` read for parser provenance and five
     `getElementById`/`createElement` calls inside UI handlers no probe ever enters.

     The stub is INERT ON PURPOSE — every getter returns an empty string or null, every method is a
     no-op. It exists to let the module body finish, not to simulate a browser: a stub that returned
     plausible elements would let UI code run under the prober and make a mutant's verdict depend on
     a fake DOM, which is a worse failure than the one being fixed. Anything that genuinely needs a
     document belongs in the browser lane, where there is a real one. */
  /* `dataset` and `style` are plain bags rather than getters: `metric-registry.js:applyTier` guards
     on `document.body` being truthy and then WRITES `b.dataset.mode`. Introducing a document makes
     that path execute for the first time, so the stub has to absorb the write — the selftest below
     caught it as `Cannot set properties of undefined (setting 'mode')`. It is the general hazard of
     stubbing a host object: the stub's SHAPE decides which branches run, so every field here exists
     because something real reached for it, and each one absorbs rather than answers. */
  const stubEl = () => ({
    outerHTML: '',
    innerHTML: '',
    textContent: '',
    value: '',
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    removeChild() {},
    addEventListener() {},
    setAttribute() {},
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => []
  });
  ctx.document = {
    documentElement: stubEl(),
    body: stubEl(),
    getElementById: () => null,
    createElement: () => stubEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}
  };
  vm.createContext(ctx);
  for (const dep of SPINE) {
    const p = join(ROOT, dep);
    if (existsSync(p)) vm.runInContext(readFileSync(p, 'utf8').replace(/^export .*$/gm, ''), ctx);
  }
  vm.runInContext(src, ctx);
  return ctx;
}
/** Every callable reachable as `<global>.<name>`, deduped by identity, with where it was found. */
export function calleesOf(ctx, seedKeys) {
  const found = new Map();
  const visit = (obj, path, depth) => {
    if (!obj || typeof obj !== 'object' || depth > 2) return;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (typeof v === 'function') {
        if (!found.has(k)) found.set(k, path + '.' + k);
      } else if (v && typeof v === 'object' && depth < 2) {
        /* DESCEND ONE LEVEL. HRVDex hangs its testable API off `HRVDex._bare.computeDerived`, not off
           `HRVDex.computeDerived` — a flat scan finds nothing and reports every survivor as
           UNREACHABLE, which is indistinguishable from "this code is untestable". Measured: the first
           run after the realm was fixed called all 298 hrvdex survivors unreachable for this reason. */
        visit(v, path + '.' + k, depth + 1);
      }
    }
  };
  for (const g of seedKeys) visit(ctx[g], g, 1);
  return found;
}
function globalNames(ctx) {
  return Object.keys(ctx).filter((k) => ctx[k] && typeof ctx[k] === 'object' && !['window', 'globalThis', 'self', 'global', 'console', 'JSON', 'Math'].includes(k));
}

/* ── BATTERIES ──────────────────────────────────────────────────────────────────────────────────
   Per-function batteries where the shape is known; a generic one otherwise. The generic battery is
   deliberately weak and SAYS SO in the record — its job is to find the easy half, not to license a
   claim of equivalence. A survivor that only a hand-built battery could separate must come back as
   "not distinguished by the generic battery", which is a different statement from "equivalent". */
const NN = (f, amp, n) => {
  const tt = [],
    nn = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    const rr = 1000 + amp * Math.sin(2 * Math.PI * f * t);
    nn.push(rr);
    tt.push(t);
    t += rr / 1000;
  }
  return [tt, nn];
};
const PPG_TEXT = (n, cols, hdr) => {
  const H6 = 'Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient';
  const H3 = 'Phone timestamp;sensor timestamp [ns];channel 0';
  const L = [];
  if (hdr) L.push(cols === 6 ? H6 : H3);
  const start = Date.UTC(2026, 5, 21, 6, 5, 23);
  for (let i = 0; i < n; i++) {
    const ms = new Date(start + Math.round((i * 1000) / 135)).toISOString().replace('Z', '');
    const v = 200000 + Math.round(3000 * Math.sin((2 * Math.PI * 1.1 * i) / 135));
    L.push(cols === 6 ? `${ms};${i * 7407407};${v};${v + 11};${v + 22};${v + 33}` : `${ms};${i * 7407407};${v}`);
  }
  return L.join('\n');
};
const NODE_EXPORT = (o) => Object.assign({ schema: { name: 'ganglior.node-export', node: 'PpgDex' } }, o);

export const BATTERIES = {
  /* Frequency-domain: every band edge plus just inside and outside it, lengths spanning the minimum,
     amplitudes including zero (a FLAT signal is the only input where "no peak" is observable). */
  spectral: {
    name: 'spectral',
    args() {
      const out = [];
      const F = [0.003, 0.0031, 0.0029, 0.04, 0.0401, 0.0399, 0.15, 0.1501, 0.1499, 0.4, 0.401, 0.399, 0.01, 0.08, 0.25, 0.5];
      for (const n of [7, 8, 9, 20, 60, 300]) for (const f of F) for (const amp of [0, 1, 40, 120]) out.push(NN(f, amp, n));
      out.push(
        [[], []],
        [[0], [1000]],
        [
          [0, 1, 2],
          [1000, 1000, 1000]
        ]
      );
      return out;
    }
  },
  /* Text parsing: row counts across every floor, both column layouts, headerless, junk, blanks. */
  ppgText: {
    name: 'ppgText',
    args() {
      const out = [];
      for (const n of [0, 1, 5, 9, 10, 11, 50, 300]) for (const cols of [3, 6]) for (const hdr of [true, false]) out.push([PPG_TEXT(n, cols, hdr)]);
      for (const raw of ['', ' ', '\n', 'not a ppg file', ';;;;;', '1;2;3;4;5;6']) out.push([raw]);
      return out;
    }
  },
  /* Node-export validation: schema shape, node identity in every spelling, carrier variants. */
  nodeExport: {
    name: 'nodeExport',
    args() {
      return [
        [null],
        [undefined],
        [42],
        ['x'],
        [[]],
        [{}],
        [{ schema: 1 }],
        [{ schema: { name: 'other', node: 'PpgDex' } }],
        [{ schema: { node: 'PpgDex' } }],
        [{ schema: { name: 'ganglior.node-export', node: '' } }],
        [{ schema: { name: 'ganglior.node-export', node: 'OxyDex' } }],
        [{ schema: { name: 'ganglior.node-export', node: '  PpgDex  ' } }],
        [NODE_EXPORT({ summary: { n: 1 } })],
        [NODE_EXPORT({ sessions: [] })],
        [NODE_EXPORT({ sessions: [{ a: 1 }] })],
        [NODE_EXPORT({ sessions: [{ a: 1 }, { a: 2 }, { a: 3 }] })],
        [NODE_EXPORT({ sessions: { a: 1 } })],
        [NODE_EXPORT({ crossNight: { nights: 2 }, sessions: [{ a: 1 }] })],
        [{ schema: { name: 'ganglior.node-export', node: 'PpgDex', scrubbed: true }, sessions: [{ a: 1 }] }],
        [NODE_EXPORT({ sessions: [{ hrv: { from: 's' } }], hrv: { from: 't' } })],
        [NODE_EXPORT({ sessions: [{ a: 1 }], hrv: { from: 't' }, quality: { q: 1 }, personalization: { p: 1 } })]
      ];
    }
  },
  /* The fallback. Universal shapes only — it finds crashes and gross refusals, little else. */
  generic: {
    name: 'generic',
    args() {
      const A = [undefined, null, 0, 1, -1, NaN, Infinity, '', 'x', '0', true, false, [], [1, 2, 3], {}, { a: 1 }];
      const out = [];
      for (const a of A) out.push([a]);
      for (const a of [null, 0, 1, [], [1, 2, 3], {}]) for (const b of [null, 0, 1, [], { a: 1 }]) out.push([a, b]);
      return out;
    }
  }
};
/** Which battery suits a function, by name. Explicit table first — never guess from arity alone. */
export function batteryFor(fnName) {
  const n = String(fnName);
  if (/lombScargle|spectral|freqDomain|welch/i.test(n)) return BATTERIES.spectral;
  if (/^parse(PPG|Ppg)|parseSignal/i.test(n)) return BATTERIES.ppgText;
  if (/loadOwnExport|NodeExport|scrubExport/i.test(n)) return BATTERIES.nodeExport;
  return BATTERIES.generic;
}

/** Run a battery and return a stable string. Non-serialisable results are labelled, not dropped. */
/* ── A MUTANT THAT NEVER RETURNS MUST NOT WEDGE THE CRAWL ───────────────────────────────────────
   `fn.apply(null, args)` called from the HOST has no timeout and cannot be interrupted. Mutation
   testing MANUFACTURES non-terminating loops — deleting the body of `while (t < prev) t += 86400000;`
   leaves `while (cond) ;` — so this is an expected output, not an edge case.

   Measured 2026-08-16: ppgdex-dsp.js swept fine (538/1346 killed, 808 survivors, canary PASSED,
   38 min) and then the probe phase ran **11 h 11 m of CPU at 93 %, single-threaded, with zero
   output**, produced no result file, and blocked oxydex and ecgdex from ever being crawled. It would
   not have stopped on its own.

   THE FIX IS WHERE THE CALL HAPPENS, NOT WHAT IT CALLS. `vm`'s `timeout` interrupts synchronous
   script execution — but only for code running INSIDE `runInContext`. Holding a function reference
   from the realm and calling it out here escapes that entirely, which is exactly what this did. So
   the call is moved back inside the realm, where the timeout applies.

   Both the ORIGINAL and the MUTANT run under the same budget, so a genuinely slow function times out
   on both sides and produces no false difference. A timeout is recorded as its own outcome rather
   than as a throw: "did not terminate" is a real behavioural difference, and labelling it keeps it
   from being read as an ordinary killable one-liner — no test can assert "hangs" the way it asserts
   a value. */
const PROBE_TIMEOUT_MS = +opt('--probe-timeout-ms', 2000);
/* A PROBED FUNCTION'S ASYNC FAILURE IS DATA, NOT DEATH (2026-08-27). A throw inside a Promise
   EXECUTOR is converted to a rejection, passes the try/catch below as an ordinary return value,
   and detonates later as an unhandledRejection — which by Node default kills the process.
   Measured: cpapdex-fusion `detectChannelsAsync` (rec.ch on undefined) crash-looped the fleet
   relauncher twice. The precise fix is the Promise-catch in runBattery; this global hook is the
   backstop for rejections scheduled beyond it (timers inside probed code). It logs and lives. */
process.on('unhandledRejection', (e) => {
  process.stderr.write('  ⚠ probed code rejected asynchronously (contained): ' + String((e && e.message) || e).slice(0, 120) + '\n');
});
function runBattery(fn, bat, ctx) {
  const out = [];
  for (const args of bat.args()) {
    let r;
    try {
      if (ctx) {
        ctx.__probeFn = fn;
        ctx.__probeArgs = args;
        r = vm.runInContext('__probeFn.apply(null, __probeArgs)', ctx, { timeout: PROBE_TIMEOUT_MS });
      } else {
        r = fn.apply(null, args);
      }
    } catch (e) {
      const msg = String((e && e.message) || e);
      r = /Script execution timed out|ERR_SCRIPT_EXECUTION_TIMEOUT/i.test(msg) ? 'TIMEOUT:' + PROBE_TIMEOUT_MS + 'ms — did not terminate' : 'THREW:' + (e && e.message);
    } finally {
      if (ctx) {
        ctx.__probeFn = undefined;
        ctx.__probeArgs = undefined;
      }
    }
    // An async result cannot be probed synchronously. Attach a no-op catch so a rejected
    // executor cannot become an unhandledRejection, and label it so it never reads as an
    // ordinary killable diff — "returns a Promise" is not a value a test can pin this way.
    if (r && typeof r.then === 'function') {
      r.catch(() => {});
      r = 'ASYNC-PROMISE (not awaited by the probe)';
    }
    let s;
    try {
      s = JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? String(v) : ArrayBuffer.isView(v) ? Array.from(v).slice(0, 8) : v));
    } catch {
      s = 'UNSERIALISABLE';
    }
    out.push(s === undefined ? 'undefined' : s);
  }
  return out;
}
/* A DIFFERENCE THE PROBE ITSELF CAUSED IS NOT EVIDENCE ABOUT THE CODE.
   A DSP guards optional co-loaded modules with `typeof DexUnits !== 'undefined' && DexUnits…`. In a
   realm that lacks DexUnits the ORIGINAL short-circuits safely, while the `&&`→`||` mutant evaluates
   the missing identifier and throws `DexUnits is not defined`. The two differ — but only because the
   probe's realm is incomplete, and in the real suite both would take the same path. Counting that as
   KILLABLE hands someone a work item that cannot be written.

   So: a difference whose mutant output is a ReferenceError for an identifier the BASE realm also
   lacks is reported as REALM-ARTEFACT. Co-loading the spine (above) removes most of these; this
   catches whatever the list misses, which matters because the list will always be one module behind
   the code. */
/* Shrike 864 S1: A HANG PROVES NO BEHAVIOUR. `runBattery` turns a `vm` timeout into the row
   `TIMEOUT:<ms> — did not terminate`, and a row-by-row compare then read that label as a
   distinguishing output. So a mutant that never terminated entered the KILLABLE count, with the
   timeout text as its "mutant" output, and no test can assert a hang. The first DECIDING difference
   is the first one where neither side timed out. `hang` says that some input differed only by a
   timeout, so a mutant with no deciding difference and a hang is UNDECIDED, never equivalent. PURE. */
export const isTimeoutRow = (row) => typeof row === 'string' && row.startsWith('TIMEOUT:');
export function firstDecidingDiff(baseRows, rows) {
  let hang = false;
  for (let z = 0; z < Math.max(rows.length, baseRows.length); z++) {
    if (rows[z] === baseRows[z]) continue;
    if (isTimeoutRow(rows[z]) || isTimeoutRow(baseRows[z])) {
      hang = true;
      continue;
    }
    return { idx: z, hang };
  }
  return { idx: -1, hang };
}

export function isRealmArtefact(origRow, mutRow, ctxHasIdent) {
  const m = /^"?THREW:(?:ReferenceError: )?([A-Za-z_$][\w$]*) is not defined/.exec(String(mutRow));
  if (!m) return null;
  if (/is not defined/.test(String(origRow))) return null; // both failed the same way → not it
  return ctxHasIdent(m[1]) ? null : m[1];
}
/** True when a battery produced ANY variety — the guard against a probe that never ran its subject. */
export function batteryIsUsable(rows) {
  const s = new Set(rows);
  if (s.size > 1) return true;
  const only = rows[0];
  /* The leading `"` matters: results are JSON-stringified, so a thrown string arrives as
     `"THREW:… is not a function"`, and an anchored /^THREW/ never matches it. The selftest caught
     this — which is the guard that exists to catch a probe reading the wrong handle, failing in
     exactly the way it was written to detect. */
  return !(only === undefined || /^"?THREW:.*is not a function/.test(String(only)));
}

// ── the crawl ──────────────────────────────────────────────────────────────────────────────────

/* ── A SWEEP THAT RAN FOR HOURS MUST NEVER BE THROWN AWAY ───────────────────────────────────────
   Three separate ways this tool used to discard work it had already paid for, all measured on the
   2026-08-16/17 fleet crawl:

   1. `timeout: 6 h` was a CONSTANT while the crawl's own budget is 48 h. `integrator-dsp.js` ran
      717 of 1845 mutants in 354 min at 8 jobs, hit the ceiling, threw `spawnSync node ETIMEDOUT`,
      and the crawl recorded an error — six hours of test execution, gone. The ceiling now derives
      from the budget actually remaining, so a file that legitimately needs 5.5 h is not killed by
      a number that has nothing to do with it.
   2. `mutate.mjs` has journalled every verdict since it was written, and takes `--resume` — the
      crawl passed neither. So even the interrupted run above could have continued from mutant 717
      and did not, because nobody asked it to.
   3. A sweep whose PROBE failed left `complete:false`, and resume is per-file on `complete:true` —
      so the next run re-swept from zero to reach the same failing probe. `oxydex-dsp.js` re-ran a
      193-minute sweep on 2026-08-17 to fail on `document is not defined` a second time.

   RESUMING IS ONLY SOUND ACROSS IDENTICAL CODE, and `--resume` deliberately does not check: it
   replays every recorded verdict, which is right for "the same run continued" and wrong for
   anything else. (`--incremental` is the hash-validated mode, but it never reuses a SURVIVED
   verdict — on a survivor-heavy file it re-tests almost everything, which is not what is needed
   here.) So the CRAWL supplies the identity guard that `--resume` lacks: it stamps the source and
   the test file's hashes beside the journal, and resumes only on an exact match. A mismatch
   discards the journal and sweeps cold, saying which input moved. This fails CLOSED — a stale
   journal replayed against changed code would fabricate verdicts for mutants that were never run
   under it, which is this repo's oldest failure class wearing a new hat (§🔏). */
const sha16 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** The identity a journal/sweep was produced under: the mutated source + the suite that judged it. */
export function sweepIdentity(srcText, testsText) {
  return { srcHash: sha16(String(srcText)), testsHash: sha16(String(testsText)) };
}

/** Which of the two inputs moved — the message a resume refusal owes the reader. */
export function identityDrift(a, b) {
  if (!a || !b) return 'no recorded identity';
  const out = [];
  if (a.srcHash !== b.srcHash) out.push('source changed');
  if (a.testsHash !== b.testsHash) out.push('the suite that judges this file changed');
  return out.join(' + ') || null;
}

/** Only worth logging "sweeping cold" when there was something on disk it could have used. */
function hasCacheOrJournal(outFile, journal) {
  return existsSync(outFile) || existsSync(journal);
}

/* ── THE SUITE HASH COVERS THE GROUPS THAT JUDGE THIS FILE, NOT ALL OF THEM ──────────────────────
   The crawl runs `mutate.mjs` with `--group=<stem>`, so the other groups' bodies never execute in the
   sweep. Hashing the whole of `tests/dex-tests.js` made every suite edit a cold sweep of every file.
   Some session edits the suite every day, so the first few targets spent the whole budget each night:
   on 2026-12-13, 26 of 32 targets were never examined.

   WHAT STAYS IN THE HASH: each selected group as written, its title and tag, and ALL code outside the
   groups (helpers, the runner shell), with comments and blank lines dropped because the comment above
   a new group sits outside it.

   FAILS CLOSED. `null` means "hash the whole suite", and every doubt returns it: no listing, a group
   the text does not show, a group with no end before the next one, or no group for this file. A group
   end read too EARLY only moves text into the outside part, which is hashed. */
const GROUP_OPEN_RE = /^ {4}group\(/;
const GROUP_END_RE = /^ {4}(?:\}|\]|.*\S)?\);\s*$/;

/** Split the suite text into its groups and the code outside them, or null when it cannot. */
export function splitSuite(testsText) {
  const text = String(testsText);
  const cls = classify(text);
  const groups = [];
  const outside = [];
  let open = null;
  let pos = 0;
  for (const line of text.split('\n')) {
    const start = pos;
    pos += line.length + 1;
    const isCode = (col) => cls[start + col] === CLS_CODE;
    if (GROUP_OPEN_RE.test(line) && isCode(4)) {
      if (open) return null; // the group before this one never ended
      open = [];
    }
    if (open) {
      open.push(line);
      if (GROUP_END_RE.test(line) && isCode(line.lastIndexOf(');')) && (open.length === 1 || /^ {4}\S/.test(line))) {
        groups.push(open.join('\n'));
        open = null;
      }
      continue;
    }
    let kept = '';
    for (let i = 0; i < line.length; i++) if (cls[start + i] !== CLS_COMMENT) kept += line[i];
    if (kept.trim()) outside.push(kept.trimEnd());
  }
  return open ? null : { groups, outside: outside.join('\n') };
}

/* THE TITLE OF ONE SPLIT GROUP, as the runner prints it, or null when it is not one plain literal.
   A literal with `${` or a `+` after it is computed at run time, so the text cannot name it. */
const GROUP_TITLE_RE = /^ {4}group\(\s*(?:'((?:\\[\s\S]|[^'\\\n])*)'|"((?:\\[\s\S]|[^"\\\n])*)"|`((?:\\[\s\S]|[^`\\$])*)`)\s*,/;
const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
export function groupTitle(groupText) {
  const m = GROUP_TITLE_RE.exec(String(groupText));
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3]).replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|\r?\n|([\s\S]))/g, (all, a, b, c, d) => {
    const hex = a || b || c;
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    return d === undefined ? '' : (ESCAPES[d] ?? d);
  });
}

/* ONE LISTED GROUP → ITS TEXT. A count was the whole test here until 2027-01-02, and a loop that makes
   four groups broke it: 2047 listed against 2043 in the text, so each file was judged against the hash
   of the WHOLE suite, and each new test on main restarted each sweep cold.
   The walk matches by TITLE, in declaration order. A listed group that is not the next one of the text
   was made by a loop; its code is then in `outside`, which every file hashes. Each group of the text
   must find its listing, or the answer is null and the whole suite is hashed. */
export function alignListing(split, listed) {
  if (!split || !Array.isArray(listed) || !listed.length || !split.groups.length) return null;
  const titles = split.groups.map(groupTitle);
  const out = [];
  let i = 0;
  for (const g of listed) out.push(i < titles.length && g && g.title === titles[i] ? i++ : null);
  return i === titles.length ? out : null;
}

/** The part of the suite that `--group=<stem>` can run, as one text, or null for "use all of it".
 *  `listed` is the `groups` array of `run-tests.mjs --list --json`, in declaration order. */
export function scopedSuite(split, listed, stem) {
  const at = alignListing(split, listed);
  if (!at) return null;
  // `dexGroupMatcher` reads a term as a case-insensitive regex over title OR tag, and a comma as OR.
  // Over word characters and `-` that is a substring test. Any other stem hashes the whole suite.
  if (!/^[\w-]+$/.test(stem)) return null;
  const want = stem.toLowerCase();
  const hit = (s) => (s || '').toLowerCase().includes(want);
  const picked = [];
  for (const [i, g] of listed.entries()) {
    if (hit(g.title) || hit(g.tag)) picked.push(JSON.stringify([g.title, g.tag]) + '\n' + (at[i] === null ? '(made by a loop: its code is outside the groups)' : split.groups[at[i]]));
  }
  return picked.length ? picked.join('\n') + '\n\u0000outside\n' + split.outside : null;
}

/* One split and one listing per suite text: the listing boots the runner (about 9 s), and a pull can
   move the suite in the middle of a run. */
let _suiteMemo = { hash: null, split: null, listed: null };
function suiteFor(testsText) {
  const hash = sha16(testsText);
  if (_suiteMemo.hash === hash) return _suiteMemo;
  let listed = null;
  try {
    listed = JSON.parse(
      execFileSync(process.execPath, ['tests/run-tests.mjs', '--list', '--json'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 })
    ).groups;
  } catch {
    /* no listing ⇒ scopedSuite answers null ⇒ the whole suite is hashed */
  }
  _suiteMemo = { hash, split: splitSuite(testsText), listed };
  if (!alignListing(_suiteMemo.split, listed)) log('  ⚠ the suite could not be split into groups — each file is judged against the hash of the WHOLE suite this run');
  return _suiteMemo;
}

function currentIdentity(file) {
  let tests = '';
  try {
    tests = readFileSync(join(ROOT, 'tests/dex-tests.js'), 'utf8');
  } catch {
    /* no suite readable ⇒ no identity ⇒ nothing may be resumed, which fails closed */
    return null;
  }
  try {
    const src = readFileSync(join(ROOT, file), 'utf8');
    const { split, listed } = suiteFor(tests);
    const scoped = scopedSuite(split, listed, basename(file).replace(/\.(js|mjs)$/, ''));
    return { ...sweepIdentity(src, scoped == null ? tests : scoped), testsScope: scoped == null ? 'whole suite' : 'the groups of this file' };
  } catch {
    return null;
  }
}

/* ── THE DECISION, AS A PURE FUNCTION ───────────────────────────────────────────────────────────
   Three inputs on disk (a cached sweep, a state stamp, a journal) and one computed identity give
   four possible actions, and the two expensive mistakes are OPPOSITE: re-sweeping when a cache was
   valid costs 193 minutes, and reusing when it was not fabricates verdicts. Deciding that inline
   made both branches unreachable from a test, which is how this tool's sibling `land-pr.mjs` earned
   its own pure decision core. `reason` is not decoration — it is what the log line prints, so a
   refusal that a reader cannot explain cannot ship. */
const onlySuiteMoved = (then, now) => !!then && !!now && !!then.srcHash && then.srcHash === now.srcHash && then.testsHash !== now.testsHash;

/* A MOVED SUITE OVER THE SAME SOURCE IS `carry`, NOT `cold` (2027-01-02). A file of 1345 mutants needs
   more than one night, and a day on main moves its groups about twice, so a journal that only an
   unchanged suite may resume is thrown away before the file ends. `carryJournal` keeps the kills whose
   killing group is byte-identical and drops each other verdict, so a survivor is always tested again. */
export function sweepPlan({ hasSweep, hasState, hasJournal, state, now }) {
  /* No identity computable (unreadable source or suite) ⇒ nothing may be trusted. Fails CLOSED. */
  if (!now) return { action: 'cold', reason: 'no identity for the current source/suite' };
  const drift = state ? identityDrift(state.identity, now) : 'no recorded identity';
  if (hasSweep && hasState && state && state.complete) {
    if (!drift) return { action: 'reuse', reason: 'source and suite hash unchanged' };
    if (hasJournal && onlySuiteMoved(state.identity, now)) return { action: 'carry', reason: 'cached sweep not reusable: ' + drift };
    return { action: 'cold', reason: 'cached sweep not reusable: ' + drift };
  }
  if (hasJournal) {
    if (!drift) return { action: 'resume', reason: 'same source, same suite' };
    if (state && onlySuiteMoved(state.identity, now)) return { action: 'carry', reason: 'journal not resumable as it is (' + drift + ')' };
    return { action: 'cold', reason: 'journal not resumable (' + drift + ')' };
  }
  return { action: 'cold', reason: 'no cache, no journal' };
}

/* ── THE CRAWL-LEVEL SKIP, AS A PURE FUNCTION (MUTATION-ACCOUNTING-LOOP §E4, closing §3-G3) ─────
   The per-file `sweepPlan` above has always been identity-guarded. The CRAWL-level skip was not: it
   read `complete: true` and moved on, forever, no matter how far `tests/dex-tests.js` had travelled.
   `complete` meant "was finished once", and it was being read as "is still true".

   Measured 2026-08-27 over `.mutation-crawl/`: **29 of 29 complete crawls** carry a `testsHash` that
   no longer matches the suite. Every one of them was being skipped permanently, which is why five
   survivor classes are never revisited when the suite improves — including the 159 draft adoptions
   made this week, whose entire purpose is to convert survivors into kills.

   ⚠️ IDENTITY IS IN THE SIBLING, NOT IN THE RESULT — and the brief's spec assumed otherwise. A
   `.crawl.json` records file/complete/killed/survivors/… and NO identity at all; the hashes live in
   `<file>.sweep-state.json` beside it. So this reads the sibling, and (below) starts stamping the
   identity into the result too — a crawl result separated from its sibling is currently unauditable,
   and that is a second, smaller instance of the same gap.

   THE TWO HASHES MEAN DIFFERENT THINGS AND GET DIFFERENT ANSWERS. A moved `testsHash` means the same
   mutants were judged by a better suite: the survivor list is still a valid list of mutants, so it is
   re-PROBED, which is cheap. A moved `srcHash` means the file itself changed: line numbers moved and
   the recorded survivors may not exist any more, so nothing may be reused and it re-SWEEPS. Treating
   both as "stale" would either throw away reusable work or reuse a list that no longer describes the
   file.

   Fails CLOSED on absence: a complete result whose identity cannot be read is not provably current,
   so it re-sweeps rather than being skipped on trust. */
export function crawlPlan({ hasResult, result, state, now }) {
  if (!hasResult || !result) return { action: 'sweep', reason: 'no result on disk' };
  if (!result.complete) return { action: 'sweep', reason: 'previous result is incomplete' };
  if (result.canary === 'PENDING') return { action: 'sweep', reason: 'the canary of the previous result never ran' };
  /* A VOID file measured NOTHING — the canary survived, so the harness was not shown to be detecting
     kills. Re-probing it would produce findings from a harness known to be blind. Its canary question
     is a human's to answer first, and the skip line must say so rather than reading as "done". */
  if (result.voided) return { action: 'skip-void', reason: 'VOID (canary failed) — a human must answer the canary question before this file can be re-examined' };
  /* ⚠️ THE TWO HASHES HAVE DIFFERENT OWNERS, and conflating them made the first version re-probe the
     same file forever. `<file>.sweep-state.json` records what the SWEEP ran under; the result's own
     `identity` (written by a re-probe) records what the FINDINGS were last judged under. A re-probe
     does not re-run the sweep, so it must NOT restamp the sibling — that would claim a sweep that
     never happened. Taking the sibling for both hashes instead left the result's fresh testsHash
     unreachable, so every subsequent run re-probed again: measured on clock.js, the second run
     re-probed identically rather than skipping.
     So: SOURCE validity belongs to the sweep, SUITE validity to whatever last judged. */
  const sweepId = (state && state.identity) || result.identity || null;
  const judgedId = result.identity || (state && state.identity) || null;
  if (!sweepId || !judgedId || !now) return { action: 'sweep', reason: 'complete, but no recorded identity to check it against — cannot prove it is current' };
  const was = { srcHash: sweepId.srcHash, testsHash: judgedId.testsHash };
  if (was.srcHash !== now.srcHash) return { action: 'sweep', reason: 'source changed — the recorded survivors may not exist any more' };
  /* 🔴 A MOVED SUITE NEEDS A RE-TEST, NOT A RE-PROBE — and §E4's spec said re-probe. MEASURED, by
     building the re-probe lane and running it: `probeFile` never loads `tests/dex-tests.js`, never
     runs the suite, and contains zero references to it. It builds a realm from the SOURCE and runs
     batteries, so a probe finding is a property of the CODE. A better suite cannot change it.
     Two stranded files were re-probed end-to-end and BOTH moved nothing: clock.js (probed 13,
     killable 1, unreachable 28, 12 findings) and hrvdex-dsp.js (probed 86, killable 11, unreachable
     85, 31 findings) came back byte-identical — including hrvdex, whose adoption is independently
     known to have killed 3 of its recorded survivors (§E3's measured delta).
     What a moved suite changes is whether those mutants are still SURVIVORS, which only re-running
     them against the suite can answer. So the action is a re-SWEEP: correct and expensive. A cheap
     survivors-only re-test would need targeting `mutate.mjs` at a recorded mutant list, which it
     cannot currently do — that is the corrected §E4 and it is scoped separately. Routing to a probe
     would have shipped a lane that runs, reports, and cannot detect the thing it exists to detect. */
  if (was.testsHash !== now.testsHash)
    return {
      action: 're-sweep',
      reason: 'the suite that judges this file changed — the recorded survivors must be RE-TESTED against the new suite (a probe cannot do this: it never loads the suite)'
    };
  return { action: 'skip', reason: 'complete and current' };
}

/* ── THE DEADLINE THIS RUN ACTUALLY DIES AT, WHICH IS NOT THE BUDGET ─────────────────────────────
   Measured 2026-09-28: this crawl ran 8 h 1 min 30 s under `--max-hours 5` and was ended by its
   unit's `TimeoutStartSec=8h`, not by its own budget — then SIGKILLed 90 s later with a live mutant
   (`pulsedex-dsp.js`, `&&`→`||`) still in the shared root, restored by hand. Two numbers that are one
   decision, and nothing compared them at runtime.

   PURE. `null` when the pair is fine; a sentence naming BOTH numbers when it is not, because a
   refusal that says only "budget too large" sends the reader to change the wrong one. */
export function budgetRefusal(maxMs, deadlineMs, marginMs) {
  if (!(deadlineMs > 0)) return null; // no deadline known — nothing to compare, and saying so is §∅
  const h = (ms) => (ms / 3600000).toFixed(1) + ' h';
  if (maxMs + marginMs > deadlineMs) {
    return (
      'budget ' +
      h(maxMs) +
      " is not comfortably under this run's deadline of " +
      h(deadlineMs) +
      ' (margin ' +
      h(marginMs) +
      '). Lower --max-hours to at most ' +
      h(Math.max(0, deadlineMs - marginMs)) +
      ", or raise the unit's TimeoutStartSec — they are ONE decision expressed as two numbers, and the " +
      'one that loses is whichever is smaller: on 2026-09-28 the unit won, SIGKILLed the sweep 90 s ' +
      'after SIGTERM, and left a live mutant in the shared root.'
    );
  }
  return null;
}

/* The deadline in ms, read from the unit that is actually running us — never assumed. `INVOCATION_ID`
   is set by systemd for its own jobs, so its presence is what makes `systemctl show` the right source
   rather than a guess about how this was launched. A `--deadline <hours>` argument covers a hand-run;
   absence of both is honest and returns null (the comparison is then skipped, not faked). */
function runDeadlineMs() {
  const arg = +opt('--deadline', 0);
  if (arg > 0) return arg * 3600 * 1000;
  if (!process.env.INVOCATION_ID) return 0;
  try {
    const unit = opt('--unit', 'tepna-nightly-triage');
    const out = execFileSync('systemctl', ['--user', 'show', unit, '-p', 'TimeoutStartUSec', '--value'], {
      encoding: 'utf8',
      timeout: 10000
    }).trim();
    const m = /^(\d+)$/.exec(out);
    if (m) return +m[1] / 1000;
    const hm = /^(?:(\d+)h)?\s*(?:(\d+)min)?\s*(?:(\d+)s)?$/.exec(out);
    if (hm && (hm[1] || hm[2] || hm[3])) return ((+hm[1] || 0) * 3600 + (+hm[2] || 0) * 60 + (+hm[3] || 0)) * 1000;
  } catch {}
  return 0;
}

/* ── RUN THE SWEEP IN ITS OWN PROCESS GROUP, AND REAP THE GROUP ──────────────────────────────────
   `execFileSync`'s `timeout` signals the direct child only. `mutate.mjs` runs a worker POOL, and a
   grandchild holding the stdout pipe keeps the parent's read open long after the child is gone — so
   the call does not return and the budget is never enforced. That is how a 5 h budget became an 8 h
   run: the ceiling was always computed correctly at the call and never able to act.

   `detached: true` puts the child in a NEW process group whose id is its pid, so `kill(-pid)` reaches
   the pool as well. SIGTERM first, because `mutate.mjs` handles it and restores `<file>.mutate-backup`;
   SIGKILL only after a grace, because a restore that is interrupted is the failure being fixed.

   ⚠️ Heron is building the same shape for mutmut's workers in `capture-host/mutate.py` — one tool per
   lane, the same lesson: a pool outlives the handle you kept. */
/* `opts.cwd` defaults to the repo root, because a sweep must run where the sources are. The selftest's
   plant overrides it with a scratch directory, so a process that escapes the group kill holds no
   worktree open (2026-10-21: one leaked pair pinned a worktree git had already removed). */
export const CRAWL_GRACE_MS = 30000;
function runMutateBounded(args, budgetMs, onLog, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', args, { cwd: opts.cwd || ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const group = -child.pid;
    let out = '',
      err = '',
      killed = null,
      hard = null;
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += String(d).slice(0, 4000);
    });
    const soft = setTimeout(
      () => {
        killed = 'budget';
        onLog && onLog("   budget spent mid-sweep — SIGTERM to the sweep's process GROUP (pool included)");
        try {
          process.kill(group, 'SIGTERM');
        } catch {}
        hard = setTimeout(() => {
          onLog && onLog('   the group did not exit in ' + CRAWL_GRACE_MS / 1000 + ' s — SIGKILL');
          try {
            process.kill(group, 'SIGKILL');
          } catch {}
        }, CRAWL_GRACE_MS);
      },
      Math.max(60000, budgetMs)
    );
    child.on('error', (e) => {
      clearTimeout(soft);
      if (hard) clearTimeout(hard);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(soft);
      if (hard) clearTimeout(hard);
      /* ∅ THE ONE LINE THAT ANSWERS "WHAT DID THIS HOLD?" WAS THROWN AWAY ON SUCCESS.
         `mutate.mjs` prints `memory held: self VmHWM … · worst worker VmHWM … · pool RSS sum at its
         peak …` on stderr at the end of every file (#6123 added it precisely so the fleet would stop
         arguing from a cgroup figure). This function kept stderr only to quote 300 characters of it
         into a REJECTION, so a run that SUCCEEDED discarded every memory reading it took.

         Measured 2026-11-29: the nightly log carries the line 0 times across every log on disk,
         while `tools/mutate.mjs` on `origin/main` prints it once per file. So the owner's 8 GB
         per-consumer question had only `systemctl show MemoryPeak` to answer it — 10 762 096 640 B
         for that run — and `MemoryPeak` is a cgroup figure that counts reclaimable page cache
         (residue `2026-09-23-memorypeak-is-a-cgroup-figure`), which is an upper bound and not what
         the pool held. The measurement existed. The pipe dropped it.

         Forwarded on EVERY exit, success included, and matched over the whole buffer rather than the
         tail: the per-mutant heartbeat also writes stderr, so the line is not last, and the 4 000
         character cap below is per CHUNK, which can split a line across two reads. */
      for (const line of String(err).split('\n')) {
        if (/^\s*memory held:/.test(line)) onLog && onLog('   ' + line.trim());
      }
      if (killed) {
        /* ∅ A REAP IS UNDECIDED, AND THE CALLER MUST NOT READ IT AS A THROW. `killed` carries one
           value, `budget`, set by the soft timer above, so every reap here is this crawl's own
           graceful stop. The flag travels on the error OBJECT rather than in its text: a caller
           that matched the words would flip its branch on any edit to the sentence. */
        const reaped = new Error('sweep stopped: ' + killed + ' — group reaped, no verdict for this file');
        reaped.reapedAtBudget = true;
        return reject(reaped);
      }
      if (code !== 0) return reject(new Error('mutate.mjs exited ' + code + ': ' + err.slice(-300)));
      resolve(out);
    });
  });
}

/* ∅ IS THIS RECORD A MEASUREMENT, OR A REFUSAL WEARING A MEASUREMENT'S SHAPE?
   `mutate.mjs` answers a file whose own clean baseline is red with an NDJSON row carrying `error` +
   `baselineRefused` and NO counters at all — it selected mutants and tested none — and it exits 0 on
   purpose, because `diffVerdict` answers NOT_RUN with exit 0 so a refusal reds no PR. So
   `runMutateBounded` RESOLVES, the record parses, and only the fields are absent.

   Returns null for a real measurement, and otherwise the reason this file measured nothing. The test
   is `Array.isArray(rec.survivors)` and NOT `rec.error`, because the absent list is what the caller
   is about to read: a record with counters but no list, from any future shape, is still unreadable,
   and an unreadable record is not an empty one. */
export function sweepRefusal(rec) {
  const canaryIdle = !!rec && rec.canary === 'PENDING';
  if (rec && Array.isArray(rec.survivors) && !canaryIdle) return null;
  const why = String(
    (rec && rec.error) ||
      (canaryIdle && 'the canary never ran, so nothing shows that this sweep could detect a kill') ||
      'the sweep record carried no `survivors` array, and an unreadable record is not an empty one'
  );
  return {
    why,
    baselineRefused: !!(rec && rec.baselineRefused),
    baselineRed: (rec && rec.baselineRed) || []
  };
}
/* ── THE CRAWL'S TAIL LINE AND EXIT CODE ─────────────────────────────────────────────
   🔴 THE DEFECT THIS CLOSES. `main` ended with one unconditional line — `crawl finished` — and no exit
   code at all. Two budget breaks leave the target loop early, a thrown sweep is recorded and skipped,
   and a refused sweep is recorded as UNMEASURED. Every one of those ended on the same word and left
   node with status 0, so the shell and the unit read a finished crawl over files nobody examined.
   Shrike report 398 (A1, A3) names both halves.

   ⚠️ A SURVIVOR IS NOT A FAILURE. This is a measurement tool: surviving mutants are its normal
   output and they exit 0. What exits non-zero is a run that decided nothing (§4b, success reported
   about something never examined). The prior art is `capture-host/mutation_sweep.py`'s
   `sweep_exit_verdict`, which closed this exact shape in the Python lane on 2026-10-18.

   ∅ A BUDGET STOP ANNOTATES, IT DOES NOT REFUSE. The nightly unit stops on its budget by design, so
   a stop that NAMES the targets it never reached is reduced coverage, and the owner's 2026-09-17
   ruling keeps the value and the count beside it. A thrown sweep is the other case: the tool itself
   broke, nothing re-reads that record this run, and the status says so (code 1).

   `o` counts the per-target outcomes — every arm of the loop increments exactly one of them, so
   `measured + skipped + missing + unmeasured + voided + failed + unreached` equals `targets`.
   Returns `{ code, tail }`, and `tail` is the whole line the run prints. */
export const CRAWL_COUNTERS = ['targets', 'measured', 'skipped', 'missing', 'unmeasured', 'voided', 'failed', 'reaped'];
/* ∅ WHICH ANSWER IS THIS ERROR? The loop below asks this function, and the selftest asks the same
   one, so no leg can pass over a branch the loop does not take. The flag lives on the error OBJECT:
   a reader that matched the message text would bucket a THROW carrying those same words as a reap,
   and the leg `the word of the message never decides it` holds that line. */
export function sweepFailureBucket(e) {
  return e && e.reapedAtBudget === true ? 'reaped' : 'failed';
}

/* ∅ ONE CALL, SO THE LOOP HAS NO BRANCH A SELFTEST CANNOT REACH. The catch in the crawl loop used
   to pick the counter itself, and a hand plant that inverted that arm survived every leg: the branch
   sat inside the long loop and nothing could call it. This function raises the counter AND returns
   the line, so both halves of the decision answer to a known input. */
export function recordSweepFailure(outcome, e) {
  const bucket = sweepFailureBucket(e);
  outcome[bucket]++;
  return bucket === 'reaped' ? '   sweep REAPED at the budget — undecided, and the next run resumes this file' : '   sweep FAILED: ' + String(e && e.message).slice(0, 120);
}

/* A FILE RECORDED VOID IS NOT COMPLETE. The loop raised `skipped` for it, which the tail prints as
   "already complete", so a fleet of old VOID records read as a finished crawl. PURE. */
export const skipCounter = (action) => (action === 'skip-void' ? 'voided' : 'skipped');

export function crawlExitVerdict(o) {
  /* ∅ A COUNTER THE CALLER NEVER KEPT IS NOT A ZERO. The first draft read each one as
     `+(o && o[k]) || 0`, which publishes an absent count as a measured none — exactly the shape this
     function exists to end. An absent counter means the loop grew an arm that keeps no count, so the
     verdict REFUSES and names the field. */
  const absent = CRAWL_COUNTERS.filter((k) => !Number.isFinite(o && o[k]));
  if (absent.length)
    return {
      code: 2,
      tail: 'crawl verdict REFUSED — this run kept no count of ' + absent.join(', ') + ', so nothing here states what it examined.'
    };
  const n = (k) => o[k];
  const targets = n('targets');
  const examined = n('measured') + n('unmeasured') + n('voided') + n('failed') + n('reaped');
  const unreached = Math.max(0, targets - examined - n('skipped') - n('missing'));
  const parts = [
    n('measured') + ' measured',
    n('skipped') + ' already complete',
    n('unmeasured') + ' unmeasured',
    n('voided') + ' voided',
    n('failed') + ' FAILED',
    n('reaped') + ' reaped at the budget',
    n('missing') + ' not found'
  ];
  const head =
    o && o.stoppedReason ? 'crawl STOPPED EARLY (' + o.stoppedReason + ') — ' + unreached + ' of ' + targets + ' target(s) were never examined' : 'crawl finished over ' + targets + ' target(s)';
  const tail = head + ': ' + parts.join(' · ') + '. `node tools/mutation-crawl.mjs --status` for the summary.';
  if (!targets) return { code: 2, tail: 'crawl examined NO file — name a target with --file, or let the default fleet stand. ' + tail };
  if (!examined && !n('skipped')) return { code: 2, tail: tail + ' This run examined nothing and read no complete result, so it says nothing about any target.' };
  if (n('failed')) return { code: 1, tail: tail + ' A sweep THREW, so this crawl is not a measurement of every target it names.' };
  /* A VOID OR UNMEASURED TARGET WAS VISITED, NOT MEASURED. With no measurement and no complete result
     beside it, the run says nothing about any target. A reap is not in this rule: the budget stops it by
     design and the next run resumes that file. Shrike 2092. */
  if (!n('measured') && !n('skipped') && !n('reaped')) return { code: 2, tail: tail + ' Each target it reached was voided or unmeasured, so this crawl measured NOTHING.' };
  return { code: 0, tail };
}
async function sweep(file, { root = ROOT, out = OUT, run = runMutateBounded, identity = currentIdentity } = {}) {
  const outFile = join(out, basename(file) + '.sweep.json');
  const stateFile = join(out, basename(file) + '.sweep-state.json');
  const journal = join(root, '.mutate-journal', file.replace(/[/\\]/g, '_') + '.jsonl');
  const now = identity(file);
  let state = null;
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    /* absent or unreadable ⇒ no stamp ⇒ the planner treats it as unattributable */
  }
  const plan = sweepPlan({ hasSweep: existsSync(outFile), hasState: existsSync(stateFile), hasJournal: existsSync(journal), state, now });

  /* A completed sweep is a pure function of (source, suite): if both still hash the same, re-running
     it cannot produce a different answer — so a probe that failed last time gets a second attempt for
     the price of the probe, not the price of the sweep. */
  if (plan.action === 'reuse') {
    try {
      const rec = JSON.parse(readFileSync(outFile, 'utf8'));
      if (!sweepRefusal(rec)) {
        log('   ↻ REUSING the cached sweep — ' + plan.reason + ' (' + rec.survivors.length + ' survivors, no re-test needed)');
        return rec;
      }
      log('   cached sweep unreadable as a record — sweeping cold');
    } catch {
      log('   cached sweep unreadable — sweeping cold');
    }
  } else if (plan.action === 'resume') {
    log('   ↻ RESUMING from the journal — ' + plan.reason);
  } else if (plan.action === 'carry') {
    log('   ↻ ' + plan.reason + ' — keeping the kills that the suite change did not touch');
  } else if (hasCacheOrJournal(outFile, journal)) {
    log('   ' + plan.reason + ' — sweeping cold');
  }

  /* THE JOURNAL IS PUT RIGHT BEFORE THE STAMP NAMES IT. `mutate.mjs` empties a cold journal only after
     its clean baseline is green. So a refused or reaped baseline left the OLD journal beside a stamp
     with the NEW identity, and the next night resumed verdicts of another suite as current. */
  const prepared = prepareJournal(plan.action, {
    journal: existsSync(journal) ? readFileSync(journal, 'utf8') : null,
    src: readFileSync(join(root, file), 'utf8'),
    suite: readFileSync(join(root, 'tests/dex-tests.js'), 'utf8')
  });
  if (prepared.text === null) rmSync(journal, { force: true });
  else if (prepared.rewrite) {
    writeFileSync(journal + '.tmp', prepared.text);
    renameSync(journal + '.tmp', journal);
  }
  const carriedKills = plan.action === 'carry' ? prepared.kept : plan.action === 'resume' ? ((state && state.carriedKills) ?? null) : 0;
  if (plan.action === 'carry') log('   ' + prepared.kept + ' kill(s) kept, ' + prepared.dropped + ' other verdict(s) dropped and tested again');
  const stamp = { file, identity: now, carriedKills };
  writeFileSync(stateFile, JSON.stringify({ ...stamp, complete: false, startedAt: new Date().toISOString() }, null, 2) + '\n');

  /* The ceiling is what is LEFT OF THE BUDGET, not a constant unrelated to it. */
  const remaining = MAX_MS - (Date.now() - T0);
  const args = ['tools/mutate.mjs', '--file', file, '--limit', '9999', '--bail', '--json'];
  // Forward the pool size only when the caller pinned one; otherwise mutate.mjs sizes it from cores
  // AND available memory, which this tool cannot do better from here.
  if (JOBS != null) args.splice(4, 0, '--jobs', String(JOBS));
  if (prepared.text !== null) args.push('--resume');
  const txt = await run(args, remaining, log);
  const rec = JSON.parse(txt.trim().split('\n')[0]);
  writeFileSync(outFile, JSON.stringify(rec, null, 2) + '\n');
  /* A REFUSED BASELINE IS NOT A COMPLETE SWEEP, and the stamp said that it was. */
  const done = !sweepRefusal(rec);
  writeFileSync(stateFile, JSON.stringify({ ...stamp, complete: done, [done ? 'finishedAt' : 'startedAt']: new Date().toISOString() }, null, 2) + '\n');
  return done ? { ...rec, carriedKills } : rec;
}

/** What the journal must hold before a sweep starts. PURE. `text: null` means "no journal". */
export function prepareJournal(action, { journal, src, suite }) {
  if (journal === null || (action !== 'resume' && action !== 'carry')) return { text: null, rewrite: false, kept: 0, dropped: 0 };
  if (action === 'resume') return { text: journal, rewrite: false, kept: null, dropped: 0 };
  const c = carryJournal(journal, src, suite);
  return c.kept ? { ...c, rewrite: true } : { text: null, rewrite: false, kept: 0, dropped: c.dropped };
}

/* ── THE ARCHIVE NUMBER COMES FROM THE DISK ─────────────────────────────────────────────────────
   It came from `generation` in the last record. A stopped sweep writes a record without that field, so
   the count began at 1 again, `.gen1.json` existed already, and the next result was not archived.
   `prevText` is the result to keep, or null. When the newest archive holds the same bytes (a run that
   archived and was then stopped), it is not written twice. PURE. */
export function archivePlan(names, stem, prevText, readArchive) {
  let top = 0;
  for (const n of names) {
    const d = n.startsWith(stem + '.gen') && n.endsWith('.json') ? n.slice(stem.length + 4, -5) : '';
    if (/^\d+$/.test(d)) top = Math.max(top, +d);
  }
  const name = (n) => stem + '.gen' + n + '.json';
  if (prevText === null || (top && readArchive(name(top)) === prevText)) return { write: null, generation: top + 1 };
  return { write: name(top + 1), generation: top + 2 };
}

/* ── WHOSE TURN IT IS ───────────────────────────────────────────────────────────────────────────
   The fleet ran in one fixed order. `hrvdex-dsp.js` was swept again each night because one test moved,
   then `motiondex-dsp.js` took the rest of the budget, and 30 of 32 files were never examined. The file
   whose last attempt is the oldest now goes first, and a file with no attempt goes before all of them.
   A sort by RESULT would be wrong: a file that no night can finish would hold the front forever. */
export function fairOrder(targets, lastAttemptMs) {
  const at = new Map(targets.map((f) => [f, lastAttemptMs(f)]));
  const key = (f) => (Number.isFinite(at.get(f)) ? at.get(f) : Number.NEGATIVE_INFINITY);
  return targets
    .map((f, i) => [f, i])
    .sort((a, b) => (key(a[0]) === key(b[0]) ? a[1] - b[1] : key(a[0]) < key(b[0]) ? -1 : 1))
    .map(([f]) => f);
}
/** The files this run examines: the ones the caller names, in that order, or the fleet in fair order. */
export function chooseTargets(args, lastAttempt) {
  const named = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '--file' && args[i + 1]) named.push(args[i + 1]);
  return named.length ? named : fairOrder(DEFAULT_FLEET, lastAttempt);
}
const readJsonOrNull = (p) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};
function lastAttemptMs(file) {
  const st = readJsonOrNull(join(OUT, basename(file) + '.sweep-state.json'));
  return st ? Date.parse(st.finishedAt || st.startedAt || '') : Number.NaN;
}

/* ── THE FILES WITH NO RESULT, AND THEIR AGE ────────────────────────────────────────────────────
   The tail line counted them ("30 of 32 target(s) were never examined") and named none, so a file could
   stay without a result for weeks and the log of each night read the same. */
const DAY_MS = 86400000;
const OLD_RESULT_DAYS = 14;
const isResult = (r) => !!r && r.complete === true && r.canary !== 'PENDING' && !r.voided && !r.probeFailed && !r.error;
export function resultRow(file, rec, olderResults, nowMs) {
  const good = [rec, ...olderResults].filter((r) => isResult(r) && Number.isFinite(Date.parse(r.generatedAt || '')));
  const at = good.length
    ? good
        .map((r) => r.generatedAt)
        .sort()
        .at(-1)
    : null;
  const ageDays = at === null ? null : Math.floor((nowMs - Date.parse(at)) / DAY_MS);
  if (isResult(rec)) return { file, hasResult: true, why: null, at, ageDays };
  const undated = !good.length && olderResults.some(isResult);
  const why = !rec
    ? 'no run has written a record'
    : rec.canary === 'PENDING'
      ? 'the canary never ran'
      : rec.voided
        ? 'void: the canary survived'
        : rec.probeFailed
          ? 'the probe failed'
          : rec.unmeasured
            ? 'the clean baseline failed' + ((rec.baselineRed || []).length ? ': ' + rec.baselineRed.join(' · ') : '')
            : /budget/.test(String(rec.error || ''))
              ? 'the budget stopped the sweep'
              : 'the sweep did not finish: ' + String(rec.error || 'no error recorded').slice(0, 120);
  return { file, hasResult: false, why, at, ageDays, undated };
}
export function resultLines(rows) {
  const none = rows.filter((r) => !r.hasResult);
  const old = rows.filter((r) => r.hasResult && !(r.ageDays <= OLD_RESULT_DAYS)).sort((a, b) => (b.ageDays ?? 1e9) - (a.ageDays ?? 1e9));
  const out = ['FILES WITH NO RESULT: ' + none.length + ' of ' + rows.length];
  for (const r of none)
    out.push('  ' + r.file + ' — ' + r.why + ' · last result: ' + (r.at ? r.at + ' (' + r.ageDays + ' days old)' : r.undated ? 'an archived one, its date is not recorded' : 'none'));
  out.push('RESULTS OLDER THAN ' + OLD_RESULT_DAYS + ' DAYS: ' + old.length + ' of ' + (rows.length - none.length));
  for (const r of old) out.push('  ' + r.file + ' — ' + (r.at ? r.at + ' (' + r.ageDays + ' days old)' : 'its date is not recorded'));
  return out;
}
function resultRows(targets) {
  const names = existsSync(OUT) ? readdirSync(OUT) : [];
  return targets.map((file) => {
    const stem = basename(file) + '.crawl.json';
    const older = names.filter((n) => n.startsWith(stem + '.gen') && n.endsWith('.json')).map((n) => readJsonOrNull(join(OUT, n)));
    return resultRow(file, readJsonOrNull(join(OUT, stem)), older, Date.now());
  });
}
function enclosingFn(lines, lineNo) {
  for (let i = Math.min(lineNo - 1, lines.length - 1); i >= 0; i--) {
    const m = lines[i].match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/) || lines[i].match(/^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\()/);
    if (m && !['if', 'for', 'while', 'switch', 'catch', 'return'].includes(m[1])) return m[1];
  }
  return '(top level)';
}
/* ── CALL-SITE CONTEXT ──────────────────────────────────────────────────────────────────────────
   Where else in the repo does this identifier appear? Grouped by area, because the area is what a
   reader actually sorts on: a function referenced only from `tests/` and `tools/regen-*` is fixture
   scaffolding; one referenced from `adapters/` or another DSP is load-bearing. Counted over a corpus
   read ONCE per file rather than grepping per function — there are hundreds of functions and the
   corpus is a few megabytes.

   Word-boundary matched. A substring match would count `computeDerivedX` as a reference to
   `computeDerived`, and inflating a signal that exists to be read by eye is worse than omitting it. */
export function callSiteContext(fnName, corpus) {
  const re = new RegExp('\\b' + escapeRe(fnName) + '\\b');
  const areas = {};
  const files = [];
  for (const [path, text] of corpus) {
    if (!re.test(text)) continue;
    const area = path.startsWith('tests/')
      ? 'tests'
      : path.startsWith('tools/')
        ? 'tools'
        : path.startsWith('adapters/')
          ? 'adapters'
          : path.includes('/')
            ? 'other'
            : /-dsp\.js$/.test(path)
              ? 'dsp'
              : 'root';
    areas[area] = (areas[area] || 0) + 1;
    files.push(path);
  }
  return { areas, files: files.slice(0, 6), total: files.length };
}
/* ∅ THE POPULATION A KILLABLE COUNT IS A RATE OVER. A finding for a function no battery can call
   (UNREACHABLE, UNRESOLVABLE, BATTERY-UNUSABLE) carries a survivor count and NO per-mutant row, so
   its survivors were never examined for a distinguishing input. Summing every finding's `survivors`
   gave the file's whole total as the denominator of a number measured over the PROBED groups alone.
   `null` is impossible here and no field is defaulted to 0 on absence: a findings list that is not an
   array is `null` throughout, because an unread record is not a file with nothing in it.
   Shrike report 398 A2. */
export function probedPopulation(findings) {
  if (!Array.isArray(findings)) return { survivors: null, probedSurvivors: null, killable: null, unprobedGroups: null };
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const probed = findings.filter((x) => x && x.status === 'PROBED');
  return {
    survivors: findings.reduce((a, x) => a + num(x && x.survivors), 0),
    probedSurvivors: probed.reduce((a, x) => a + num(x.survivors), 0),
    killable: findings.reduce((a, x) => a + num(x && x.killable), 0),
    unprobedGroups: findings.length - probed.length
  };
}

/** Read the JS corpus once: every tracked .js/.mjs outside node_modules, keyed by repo-relative path. */
function readCorpus() {
  const out = [];
  let list = [];
  try {
    list = execSync('git ls-files "*.js" "*.mjs"', { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
      .split('\n')
      .filter(Boolean);
  } catch {
    return out;
  }
  for (const f of list) {
    try {
      out.push([f, readFileSync(join(ROOT, f), 'utf8')]);
    } catch {}
  }
  return out;
}

function probeFile(file, rec) {
  const abs = join(ROOT, file);
  // exclude the file under test: it DEFINES the function, which is not a reference to it
  const corpus = readCorpus().filter(([p]) => p !== file);
  const SRC = readFileSync(abs, 'utf8');
  const lines = SRC.split('\n');
  /* This realm is for STRUCTURAL DISCOVERY ONLY — seeds and call paths, computed before any battery
     runs, so it cannot be polluted. Each function then gets its own fresh base below. */
  let discovery;
  try {
    discovery = loadRealm(SRC);
  } catch (e) {
    return { probed: 0, error: 'realm load failed: ' + e.message, findings: [] };
  }
  const seeds = globalNames(discovery);
  const callees = calleesOf(discovery, seeds);

  // group survivors by enclosing function; only those we can actually CALL are probeable
  const byFn = new Map();
  for (const s of rec.survivors || []) {
    const fn = enclosingFn(lines, s.line);
    if (!byFn.has(fn)) byFn.set(fn, []);
    byFn.get(fn).push(s);
  }
  const findings = [];
  let probed = 0;
  for (const [fn, list] of [...byFn.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const path = callees.get(fn);
    if (!path) {
      findings.push({ fn, survivors: list.length, status: 'UNREACHABLE', note: 'not exported — no handle to call it with' });
      continue;
    }
    const bat = batteryFor(fn);
    const resolve = (root, dotted) => dotted.split('.').reduce((o, seg) => (o == null ? o : o[seg]), root);
    /* FRESH BASE REALM PER FUNCTION — not per file.
       The MUTANT side already reloads for every mutant; the base did not, so one `base` was shared by
       every function in the file. A battery that leaves module state behind (a cache, a counter, a
       lazily-built table) therefore polluted the ORIG side of every LATER function's comparison, and
       the recorded "original" output was then a function of probe ORDER. That is the orig-side
       pollution behind the dominant real-divergence mode in the 2026-08-27 draft batch: three of the
       five genuine divergences THREW because they expected state a clean realm does not have.
       MEASURED before building (2026-08-28): loadRealm costs 29 ms across all 30 fleet files and
       1054 ms if reloaded for each of the 608 callable functions — 1.1 s against a crawl in which
       oxydex-dsp.js alone takes 116 minutes. Under 0.02 %, so the cheap fix is the affordable one and
       no realm-state hash is needed to make dirt merely DETECTABLE. */
    let base;
    try {
      base = loadRealm(SRC);
    } catch (e) {
      findings.push({ fn, survivors: list.length, status: 'UNRESOLVABLE', callPath: path, note: 'base realm reload failed: ' + e.message });
      continue;
    }
    const baseFn = resolve(base, path);
    if (typeof baseFn !== 'function') {
      findings.push({ fn, survivors: list.length, status: 'UNRESOLVABLE', callPath: path, note: 'the recorded path did not resolve to a function — not evidence about the code' });
      continue;
    }
    const baseRows = runBattery(baseFn, bat, base);
    if (!batteryIsUsable(baseRows)) {
      findings.push({
        fn,
        survivors: list.length,
        status: 'BATTERY-UNUSABLE',
        battery: bat.name,
        note: 'every input produced the same result — the probe is not exercising this function; NOT evidence of equivalence'
      });
      continue;
    }
    const per = [];
    for (const m of list) {
      const L = lines.slice();
      const i = m.line - 1;
      if (!L[i] || !L[i].includes(String(m.before).trim())) {
        per.push({ line: m.line, op: m.op, status: 'ANCHOR-MISS' });
        continue;
      }
      L[i] = L[i].replace(String(m.before).trim(), String(m.after).trim());
      let mut;
      try {
        mut = loadRealm(L.join('\n'));
      } catch {
        per.push({ line: m.line, op: m.op, status: 'WONT-LOAD' });
        continue;
      }
      let rows;
      try {
        rows = runBattery(resolve(mut, path), bat, mut);
      } catch (e) {
        per.push({ line: m.line, op: m.op, status: 'PROBE-THREW', detail: e.message });
        continue;
      }
      probed++;
      const { idx, hang } = firstDecidingDiff(baseRows, rows);
      const artefact = idx < 0 ? null : isRealmArtefact(baseRows[idx], rows[idx], (id) => id in base);
      if (artefact) {
        per.push({
          line: m.line,
          op: m.op,
          status: 'REALM-ARTEFACT',
          missing: artefact,
          note: 'the mutant differs only by throwing on `' + artefact + '`, which this probe realm lacks — the suite co-loads it, so this is not a work item'
        });
      } else if (idx < 0 && hang) {
        per.push({
          line: m.line,
          op: m.op,
          status: 'UNDECIDED-TIMEOUT',
          note: 'the mutant differs only by not terminating inside the probe timeout — no test can assert a hang, so this is neither a work item nor an equivalence'
        });
      } else if (idx < 0) {
        per.push({ line: m.line, op: m.op, status: 'no-distinguishing-input' });
      } else {
        const args = bat.args()[idx];
        let argStr;
        try {
          argStr = JSON.stringify(args, (kk, v) => (Array.isArray(v) && v.length > 8 ? v.slice(0, 8).concat(['…+' + (v.length - 8)]) : v));
        } catch {
          argStr = '(unserialisable)';
        }
        per.push({
          line: m.line,
          op: m.op,
          status: 'KILLABLE',
          /* ⚠️ THE EDIT IS DATA, NOT A LABEL (2026-12-22). `before` and `after` were cut at 120
             characters, and `mutation-ai-probe` replays them with `mutateAtLine`. On a longer line the
             replay wrote the first 120 characters of `after` over the first 120 of `before`. That is
             a no-op when the edit sits past character 120, and a garbled line when it does not. The
             bound is now the 50k of `input`, with a flag that makes the probe refuse the record. */
          before: String(m.before).trim().slice(0, 50000),
          beforeTruncated: String(m.before).trim().length > 50000 || undefined,
          /* ⚠️ RECORD WHAT THE MUTATION ACTUALLY WAS. Without this, a KILLABLE record carries the
             ORIGINAL text and the operator NAME but not the replacement — and `mutation-ai-probe`'s
             canary replays it with `mutateAtLine(src, line, before, after)`, where `String(undefined)`
             becomes the literal identifier `undefined`. Measured 2026-08-24: `if (a > 0)` was replayed
             as `if (undefined)` — an expression-nulling mutation nobody recorded, in place of the
             `cmp > → >=` that was. Across the fleet: 165 KILLABLE records, 0 carrying `after`.
             So the canary has been proving the harness can detect *a* difference, never that it can
             detect THE recorded one. It worked as a liveness check by accident: nulling an expression
             usually also kills. The line above already uses `m.after` to build the mutant — it was
             simply never persisted. */
          after: String(m.after).trim().slice(0, 50000),
          afterTruncated: String(m.after).trim().length > 50000 || undefined,
          /* ⚠️ BOUNDED, NOT DISPLAY-TRUNCATED (2026-08-26). These fields are DATA, not labels:
             `--draft` JSON-parses `orig`/`mutant` to project a field, and the probe replays `input`.
             At the old 300/400-char display caps a genSynthetic day-series arrived as a valid-JSON
             PREFIX cut mid-token — every projection failed "not both JSON" and 109 of 116 killable
             mutants produced zero drafts. The bound is now 50k with an explicit flag; a consumer
             finding the flag refuses with the real reason instead of a parse error. */
          input: String(argStr).slice(0, 50000),
          inputTruncated: String(argStr).length > 50000 || undefined,
          orig: String(baseRows[idx]).slice(0, 50000),
          mutant: String(rows[idx]).slice(0, 50000),
          recordTruncated: String(baseRows[idx]).length > 50000 || String(rows[idx]).length > 50000 || undefined
        });
      }
    }
    findings.push({
      fn,
      survivors: list.length,
      status: 'PROBED',
      battery: bat.name,
      batteryInputs: bat.args().length,
      callPath: path,
      killable: per.filter((p) => p.status === 'KILLABLE').length,
      realmArtefacts: per.filter((p) => p.status === 'REALM-ARTEFACT').length,
      undecided: per.filter((p) => p.status === 'UNDECIDED-TIMEOUT').length,
      /* WHO ELSE REFERENCES THIS FUNCTION — reported, never acted on. The crawl ranks by COUNT, and
         count is not value: CPAPDex's two biggest clusters were `_synthEdfSet` (38 killable) and
         `_synthRaw` (11), which are SYNTHETIC FIXTURE GENERATORS — `cohort-gen.js` calls the first
         "test-shaped" in a comment. Their mutants are cheap to kill and worth little, while
         `pressureEnvelope`'s two are worth more than all 38. 49 of that file's 67 "work items" were
         not production code at all.

         Deliberately NOT a `_synth*` heuristic. A rule that decides what is production code fails
         silently the day a real DSP function is called `_synthesizeEnvelope`, and it would vanish
         from the work list with nothing to show it had been dropped.

         AND THIS IS NOT A CLASSIFIER EITHER — measured on the file that motivated it. It separates
         the EXTREMES well (`compute` 70 refs across root/dsp/adapters; `_synthRaw` 1 ref, tools-only)
         and NOT the middle: `_synthEdfSet` (a fixture generator) shows 7 refs across four areas,
         while `pressureEnvelope` (production, a shipped metric) shows 2 — the fixture looks MORE
         load-bearing than the real code. So this is a pointer to the call sites worth opening, not a
         ranking. Anyone using it to sort automatically will mis-rank `pressureEnvelope`. */
      referencedBy: callSiteContext(fn, corpus),
      mutants: per
    });
  }
  return { probed, findings };
}

function statusReport() {
  for (const l of resultLines(resultRows(DEFAULT_FLEET))) console.log(l);
  console.log('');
  if (!existsSync(OUT)) return console.log('no crawl results at ' + OUT);
  const files = readdirSync(OUT).filter((f) => f.endsWith('.crawl.json'));
  if (!files.length) return console.log('no completed files in ' + OUT);
  let tot = 0,
    probedTot = 0,
    kill = 0,
    counted = 0;
  console.log('MUTATION CRAWL — results in ' + OUT + '\n');
  for (const f of files.sort()) {
    const j = JSON.parse(readFileSync(join(OUT, f), 'utf8'));
    if (j.voided) {
      console.log('  ' + j.file.padEnd(22) + ' ⚠ VOID — canary survived; this file measured nothing');
      continue;
    }
    if (j.probeFailed) {
      console.log('  ' + j.file.padEnd(22) + ' ⚠ UNMEASURED — probe failed: ' + String(j.probeError || 'nothing probed').slice(0, 60));
      continue;
    }
    /* A SWEEP THAT REFUSED AND A SWEEP THAT DIED PART-WAY ARE BOTH EXCLUDED, AND THEY ARE NOT THE
       SAME SENTENCE. The `!j.complete` branch below already excludes a refusal from every total, so
       the arithmetic was right; the LINE was not. It read `sweep did not finish … re-run to resume`,
       which tells a reader that work exists part-way through and a resume continues it. A refusal
       tested nothing — `mutate.mjs` selected 2312 mutants on ppgdex-dsp.js and ran none — so there is
       no partial work to resume and the next run sweeps it cold. The reader's next action differs,
       which is the only reason to spend a branch on a message. */
    if (j.unmeasured) {
      console.log('  ' + j.file.padEnd(22) + ' ⚠ UNMEASURED — the sweep refused, so nothing here was tested: ' + String(j.error || 'no reason recorded').slice(0, 80));
      if ((j.baselineRed || []).length) console.log('  ' + ''.padEnd(22) + '   fix or quarantine: ' + j.baselineRed.join(' · '));
      continue;
    }
    /* A SWEEP THAT DIED IS NOT A FILE WITH NO SURVIVORS. The two guards above already refuse to
       report a void or unprobed file as a result; a sweep that failed outright had no such branch
       and fell through to the normal row, where `(j.findings || [])` is empty and every reduce
       returns 0. Measured 2026-08-16: integrator-dsp.js timed out at 717/1845 after 354 minutes
       (`spawnSync node ETIMEDOUT`) and the summary rendered

           integrator-dsp.js   killed undefined/NaN   survivors 0   KILLABLE 0

       then counted it in "across 6 file(s)" — a six-hour failure presented as a clean file with
       nothing left to do, and folded into the fleet totals as if it had contributed.

       The RESULT FILE was honest the whole time (`complete: false` plus the error), so resume
       correctly re-runs it. Only the summary lied, which is the worse place for it: resume is read
       by the tool, the summary is read by a person deciding whether the work is done. */
    if (!j.complete || j.error) {
      console.log('  ' + j.file.padEnd(22) + ' ⚠ INCOMPLETE — sweep did not finish: ' + String(j.error || 'no error recorded').slice(0, 60) + '  (re-run to resume; NOT counted below)');
      continue;
    }
    const pp = probedPopulation(j.findings);
    const k = pp.killable;
    const s = pp.survivors;
    tot += s;
    probedTot += pp.probedSurvivors;
    kill += k;
    counted++;
    console.log(
      '  ' +
        j.file.padEnd(22) +
        ' killed ' +
        String(j.killed).padStart(4) +
        '/' +
        String(j.tested - j.invalid).padEnd(5) +
        ' survivors ' +
        String(s).padStart(4) +
        /* ∅ THE KILLABLE COUNT IS A RATE OVER THE PROBED GROUPS, AND THE ROW GAVE IT THE WHOLE
           FILE'S SURVIVORS AS A DENOMINATOR. A function no battery can call produces a finding with
           a survivor count and no per-mutant row, so "KILLABLE 40" beside "survivors 800" read as 5 %
           of 800 when the probe had only looked at 120. Shrike report 398 A2. */
        ' (' +
        String(pp.probedSurvivors).padStart(4) +
        ' probed)' +
        '  KILLABLE ' +
        String(k).padStart(4) +
        (j.canary && j.canary !== 'PASSED' ? '   ⚠ canary ' + j.canary : '')
    );
  }
  /* `files.length` counts every result FILE, including the void / unmeasured / incomplete ones the
     loop above deliberately skipped — so the footer claimed six files while five had contributed.
     Count what was actually summed, and say plainly how many were excluded rather than quietly
     shrinking the denominator. */
  console.log(
    '\n  ' +
      kill +
      ' killable of ' +
      probedTot +
      ' survivors in the PROBED groups, of ' +
      tot +
      ' survivor(s) across ' +
      counted +
      ' file(s)' +
      (files.length - counted > 0 ? '   (' + (files.length - counted) + ' excluded above — void, unmeasured or incomplete)' : '')
  );
  console.log('  "killable" = a battery found a distinguishing input. It is a LOWER BOUND: see each');
  console.log("  finding's `battery` and `batteryInputs`, and note any BATTERY-UNUSABLE entries.");
}

function selftest() {
  let fail = 0;
  const ck = (n, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    console.log((ok ? '  ✓ ' : '  ✕ ') + n + (ok ? '' : '  got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want)));
    if (!ok) fail++;
  };
  /* ── THE PLANT: A PROCESS KILLED MID-MUTANT LEAVES A TREE THE NEXT START CLEANS ────────────────
     The property is about process LIFECYCLE, so the case kills a real process rather than simulating
     one. `kill -9` runs no handler — not the exit hook above, not mutate.mjs's SIGTERM restore — so
     if the artifact survives the next start, nothing in the system would ever have removed it. This
     is the exact 2026-10-10 shape: a mutant plus its `.mutate-backup` sitting in a tree for hours.
     Scratch directory, never the repo: this tool must not mutate anything to test that it unmutates. */
  console.log('restore-on-exit — a tree mutated by a SIGKILLed process is clean at the next start');
  {
    const scratch = mkdtempSync(join(tmpdir(), 'crawl-restore-'));
    const target = join(scratch, 'victim.js');
    const ORIGINAL = 'export const n = 1;\n';
    writeFileSync(target, ORIGINAL);
    /* A real process that mutates, writes the backup, then SIGKILLs ITSELF — the one exit no handler
       can observe. `execFileSync` throws on the signal death; that throw IS the setup succeeding. */
    try {
      execFileSync(
        'node',
        [
          '-e',
          'const fs=require("node:fs");const t=process.argv[1];' +
            'fs.writeFileSync(t+".mutate-backup",fs.readFileSync(t,"utf8"));' +
            'fs.writeFileSync(t,"export const n = 2;\\n");' +
            'process.kill(process.pid,"SIGKILL");',
          target
        ],
        { stdio: 'ignore' }
      );
    } catch {}
    ck('the killed process left a MUTANT', readFileSync(target, 'utf8'), 'export const n = 2;\n');
    ck('…and its backup beside it', existsSync(target + '.mutate-backup'), true);
    ck('ANTI-VACUITY · the backup holds the ORIGINAL, so a restore has something true to write', readFileSync(target + '.mutate-backup', 'utf8'), ORIGINAL);
    // The next start: the same recovery the crawl now calls before any work.
    recoverStale(scratch);
    ck('the next start RESTORED the source', readFileSync(target, 'utf8'), ORIGINAL);
    ck('…and removed the backup', existsSync(target + '.mutate-backup'), false);
    ck('pendingBackups then reports nothing to refuse over', pendingBackups(scratch), []);
    /* A restore that CANNOT happen. A directory at the target path makes the write fail for any user,
       root included, where a mode bit would not. */
    mkdirSync(join(scratch, 'stuck.js'));
    writeFileSync(join(scratch, 'stuck.js.mutate-backup'), ORIGINAL);
    mkdirSync(join(scratch, 'tools'), { recursive: true });
    mkdirSync(join(scratch, 'tools', 'stuck2.mjs'));
    writeFileSync(join(scratch, 'tools', 'stuck2.mjs.mutate-backup'), ORIGINAL);
    /* The prune has a bound, and a prune that does not answer does not stop the restore (Shrike 797). */
    writeFileSync(join(scratch, 'tools', 'late.mjs.mutate-backup'), 'export const late = 1;\n');
    const pruneCalls = [];
    const slowPrune = recoverStale(scratch, {
      child: (cmd, args, o) => {
        pruneCalls.push([cmd, args.join(' '), Number.isFinite(o.ms) && o.ms > 0]);
        return { ok: false, reason: 'planted: no answer inside the bound' };
      }
    });
    ck('the worktree prune carries a time bound', pruneCalls, [['git', 'worktree prune', true]]);
    ck('…and a prune with no answer still lets the tools/ restore run', slowPrune.recovered.includes('tools/late.mjs'), true);
    rmSync(join(scratch, 'tools', 'late.mjs'), { force: true });
    const stuck = recoverStale(scratch);
    ck('a restore that FAILED is returned by name', stuck.failed.map((x) => x.split(' ')[0]).sort(), ['stuck.js', 'tools/stuck2.mjs']);
    ck('…it is not counted as recovered', stuck.recovered.length, 0);
    ck('…its backup survives', readFileSync(join(scratch, 'stuck.js.mutate-backup'), 'utf8'), ORIGINAL);
    ck('…and pendingBackups names both directories', pendingBackups(scratch), ['stuck.js', 'tools/stuck2.mjs']);
    rmSync(scratch, { recursive: true, force: true });
  }

  /* THE WIRING, not just the property. The plant above proves the recovery works; this proves the
     CRAWL reaches it before it can mutate anything — which is the whole defect, since `mutate.mjs`
     already had a working recovery and the leftover still sat in the root for 2 h. A source check is
     the honest instrument for an ORDER claim: there is no way to observe "before any work" from
     outside without doing the work. */
  {
    const self = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    /* ⚠️ THE NEEDLES ARE BUILT BY CONCATENATION so they do not exist verbatim in this file. Written
       as plain literals, this check SELF-MATCHED: the selftest sits above `main()`, so `indexOf`
       found the assertion's own text first and the order read as false. §4's self-match — a pattern
       that matches the thing doing the matching — arriving in a source scan rather than a pgrep. */
    const guard = self.indexOf('refuseUnless' + 'Crawlable();');
    const firstWork = self.indexOf('mkdirSync(OUT, { rec' + 'ursive: true });');
    ck('the startup guard is wired into main()', guard > 0, true);
    ck('…and runs BEFORE the first write of the run', guard > 0 && firstWork > 0 && guard < firstWork, true);
    ck('the exit hook is registered at module scope, not inside main()', self.indexOf("process.on('ex" + "it'") < self.indexOf('async function ma' + 'in()'), true);
  }

  console.log('otherSweepPids — a wait loop that waits on itself never exits');
  const ps = ['  111 node tools/mutate.mjs --file a.js', '  222 node tools/mutation-crawl.mjs', '  333 node tools/mutate.mjs --file b.js', '  444 vim tools/mutate.mjs', '  555 grep mutate.mjs'].join(
    '\n'
  );
  ck('finds other sweeps', otherSweepPids(ps, 999), [111, 333]);
  ck('excludes SELF by pid', otherSweepPids(ps, 111), [333]);
  ck('excludes the crawler itself', otherSweepPids('  222 node tools/mutation-crawl.mjs', 999), []);
  ck('excludes an editor holding the file open', otherSweepPids('  444 vim tools/mutate.mjs', 999), []);
  ck('excludes a grep that merely mentions it', otherSweepPids('  555 grep mutate.mjs', 999), []);

  console.log('\nbatteryIsUsable — a probe that never ran its subject is not evidence of equivalence');
  ck('varied output is usable', batteryIsUsable(['1', '2', '2']), true);
  ck('all-identical "not a function" is UNUSABLE', batteryIsUsable(['"THREW:P.foo is not a function"', '"THREW:P.foo is not a function"']), false);
  ck('all-undefined is UNUSABLE', batteryIsUsable([undefined, undefined]), false);
  ck('all-identical but REAL output is usable (a constant function is legitimate)', batteryIsUsable(['null', 'null']), true);

  /* Count is not value. CPAPDex's two largest killable clusters were synthetic FIXTURE generators —
     49 of its 67 "work items" were not production code. This reports where a name is referenced so a
     reader can sort in seconds; it must never decide, and it must never over-count. */
  console.log('\ncallSiteContext — reports where a name is used, and never decides what that means');
  const corpus = [
    ['tests/dex-tests.js', 'CpapDsp._synthEdfSet(opts)'],
    ['tools/regen-cpap-goldens.mjs', '_synthEdfSet → buildSession'],
    ['adapters/resmed-edf.js', 'compute/buildNightFromSets/_synthEdfSet'],
    ['oxydex-dsp.js', 'nothing relevant here'],
    ['cohort-gen.js', 'CpapDsp._synthEdfSet is test-shaped']
  ];
  const ctx1 = callSiteContext('_synthEdfSet', corpus);
  ck('counts every referencing file', ctx1.total, 4);
  ck('…grouped by area, which is what a reader sorts on', JSON.stringify(ctx1.areas), '{"tests":1,"tools":1,"adapters":1,"root":1}');
  ck('a name nobody references reports zero', callSiteContext('neverUsedAnywhere', corpus).total, 0);
  /* Word-boundary: a substring match would count `computeDerivedX` as a use of `computeDerived`, and
     inflating a signal that exists to be read by eye is worse than omitting it. */
  ck('does NOT match a longer identifier containing the name', callSiteContext('computeDerived', [['a.js', 'computeDerivedX(1)']]).total, 0);
  ck('…but does match the exact identifier', callSiteContext('computeDerived', [['a.js', 'x = computeDerived(rows)']]).total, 1);
  ck('a regex-special name does not blow up', callSiteContext('a.b', [['a.js', 'zzz']]).total, 0);

  console.log('\nisRealmArtefact — a difference the PROBE caused is not evidence about the code');
  const noIdent = () => false,
    hasIdent = () => true;
  ck('mutant throws on a module the realm lacks → artefact', isRealmArtefact('undefined', '"THREW:DexUnits is not defined"', noIdent), 'DexUnits');
  ck('…with the ReferenceError prefix too', isRealmArtefact('undefined', '"THREW:ReferenceError: DexUnits is not defined"', noIdent), 'DexUnits');
  ck('…but NOT when the realm actually has it (a real bug)', isRealmArtefact('undefined', '"THREW:DexUnits is not defined"', hasIdent), null);
  ck('…and NOT when the original throws the same way', isRealmArtefact('"THREW:X is not defined"', '"THREW:X is not defined"', noIdent), null);
  ck('an ordinary value difference is never an artefact', isRealmArtefact('1', '2', noIdent), null);
  ck('a non-ReferenceError throw is never an artefact', isRealmArtefact('1', '"THREW:boom"', noIdent), null);

  console.log('\nbatteryFor — an explicit table, never a guess from arity');
  ck('lombScargle → spectral', batteryFor('lombScargle').name, 'spectral');
  ck('parsePPG → ppgText', batteryFor('parsePPG').name, 'ppgText');
  ck('loadOwnExport → nodeExport', batteryFor('ppgLoadOwnExport').name, 'nodeExport');
  ck('anything else → generic', batteryFor('someHelper').name, 'generic');
  ck(
    'every battery yields inputs',
    Object.values(BATTERIES).every((b) => b.args().length > 0),
    true
  );

  /* A NON-TERMINATING MUTANT IS AN EXPECTED OUTPUT OF MUTATION TESTING, NOT AN EDGE CASE.
     Deleting the body of `while (t < prev) t += 86400000;` leaves `while (cond) ;`. Before this
     guard, one such mutant wedged the ppgdex probe for 11 h 11 m of CPU with no output and no
     result file, and blocked two further files from ever being crawled. The shapes below are the
     real one and a bare spin; both must come back TIMEOUT rather than never coming back. */
  console.log('\nrunBattery — a mutant that never returns is timed out, not waited on');
  {
    const tctx = { Math, Number, String, Array, Object, JSON, isFinite };
    tctx.globalThis = tctx;
    vm.createContext(tctx);
    const one = (src, args) => runBattery(vm.runInContext('(' + src + ')', tctx), { args: () => [args] }, tctx)[0];
    ck('a terminating function still returns its value', one('function(a){return a*2}', [21]), '42');
    ck('a throwing function still reports THREW', /THREW:boom/.test(String(one('function(){throw new Error("boom")}', []))), true);
    ck('an infinite loop reports TIMEOUT', /^"?TIMEOUT:/.test(String(one('function(){var t=0;while(true){t++;}return t;}', []))), true);
    /* Shrike 864 S1 */
    const T = 'TIMEOUT:2000ms — did not terminate';
    ck('864 S1 · a mutant that differs only by a hang has no deciding difference', JSON.stringify(firstDecidingDiff(['1', '2'], ['1', T])), JSON.stringify({ idx: -1, hang: true }));
    ck('864 S1 · …and a base-side hang is no deciding difference either', firstDecidingDiff([T, '2'], ['5', '2']).idx, -1);
    ck('864 S1 CONTROL · a real difference after a hang still decides', JSON.stringify(firstDecidingDiff(['1', '2'], [T, '3'])), JSON.stringify({ idx: 1, hang: true }));
    ck('864 S1 CONTROL · a plain difference decides with no hang', JSON.stringify(firstDecidingDiff(['1', '2'], ['1', '3'])), JSON.stringify({ idx: 1, hang: false }));
    ck(
      '864 S1 · probeFile routes a hang-only mutant to UNDECIDED, never KILLABLE',
      /\} else if \(idx < 0 && hang\) \{\n\s+per\.push\(\{\n\s+line: m\.line,\n\s+op: m\.op,\n\s+status: 'UNDECIDED-TIMEOUT'/.test(readFileSync(fileURLToPath(import.meta.url), 'utf8')),
      true
    );
    ck('…including the `while (cond) ;` shape statement-deletion actually produces', /^"?TIMEOUT:/.test(String(one('function(t,prev){while(t<prev);return t;}', [0, 10]))), true);
  }

  /* RESUMING IS ONLY SOUND ACROSS IDENTICAL CODE. `--resume` replays verdicts without checking, so
     the identity guard is the crawl's, and it must refuse on EITHER input moving — a suite edit
     changes what "killed" means just as surely as a source edit does. */
  console.log('\nsweepIdentity / identityDrift — a journal is resumable only under the code that wrote it');
  const idA = sweepIdentity('source A', 'tests A');
  ck('the same inputs hash the same', identityDrift(idA, sweepIdentity('source A', 'tests A')), null);
  ck('a changed SOURCE refuses', identityDrift(idA, sweepIdentity('source B', 'tests A')), 'source changed');
  ck('a changed SUITE refuses — it changes what "killed" means', identityDrift(idA, sweepIdentity('source A', 'tests B')), 'the suite that judges this file changed');
  ck('both moving names both', identityDrift(idA, sweepIdentity('source B', 'tests B')), 'source changed + the suite that judges this file changed');
  /* Fails CLOSED: an absent identity is never treated as a match. The pre-existing journals on disk
     when this shipped had no stamp, and replaying them would have been exactly the fabricated-verdict
     failure the guard exists to prevent. */
  ck('a MISSING recorded identity refuses rather than matching', identityDrift(null, idA), 'no recorded identity');
  ck('…in either position', identityDrift(idA, null), 'no recorded identity');

  /* The two mistakes this planner sits between are OPPOSITE in cost: re-sweeping a valid cache spends
     193 minutes, reusing an invalid one fabricates verdicts. So both directions are asserted. */
  console.log('\nprobedPopulation — a killable count is a rate over the groups a battery could call (398 A2)');
  {
    const F = [
      { fn: 'a', status: 'PROBED', survivors: 100, killable: 40 },
      { fn: 'b', status: 'UNREACHABLE', survivors: 680 },
      { fn: 'c', status: 'UNRESOLVABLE', survivors: 20 }
    ];
    const pp = probedPopulation(F);
    ck('the file total still counts every survivor', pp.survivors, 800);
    ck('the PROBED denominator counts only the groups a battery reached', pp.probedSurvivors, 100);
    ck('the killable count is unchanged', pp.killable, 40);
    ck('the groups nobody probed are counted, not dropped', pp.unprobedGroups, 2);
    ck('an absent findings list is null, never a file of nothing', probedPopulation(undefined).probedSurvivors, null);
    ck('a file with no finding at all sums to zero, and says so', probedPopulation([]).survivors, 0);
  }

  console.log('\nsweepRefusal — a file that measured nothing must never be recorded as 0 survivors');
  {
    /* THE REAL RECORD, byte-shape as `mutate.mjs` wrote it under tepna-nightly-triage on 2026-11-29.
       It carries `error`, `baselineRefused` and `baselineRed` and NOTHING ELSE — no `killed`, no
       `tested`, no `invalid`, no `canary`, no `survivors`. Reading `.survivors.length` off it is the
       TypeError that ended the whole crawl at 10:42:55 EST with 26 of its 32 targets unreached. */
    const REFUSED = {
      file: 'ppgdex-dsp.js',
      error: 'ppgdex-dsp.js: its own clean baseline FAILED with 1 red group(s), so nothing here was measured — 2312 mutant(s) selected, none tested.',
      baselineRefused: true,
      baselineRed: ['measurement · fixture code identity — committed PpgDex blocks name the SHIPPED bundle']
    };
    ck('the 2026-11-29 refusal record is a REFUSAL, not a measurement', sweepRefusal(REFUSED) !== null, true);
    ck('…and it carries the reason forward verbatim, so the log names the red group', sweepRefusal(REFUSED).why, REFUSED.error);
    ck('…and the red group list, so a reader knows WHICH group to fix or quarantine', sweepRefusal(REFUSED).baselineRed, REFUSED.baselineRed);
    /* A measured file must pass straight through, INCLUDING the honest zero. A file whose suite kills
       every mutant has `survivors: []` — a real measurement that happens to be empty — and treating
       it as a refusal would throw away the one result the whole tool is trying to produce. The guard
       keys on the LIST, which is present, and not on its length. */
    ck('a measured file is NOT a refusal', sweepRefusal({ killed: 3, tested: 4, invalid: 0, survivors: [{ line: 1 }] }), null);
    ck('…and neither is a file the suite killed completely — [] is a measurement', sweepRefusal({ killed: 4, tested: 4, invalid: 0, survivors: [] }), null);
    /* Keyed on the list, not on `error`: a future record with counters and no list is still
       unreadable, and the caller is about to read the list. */
    ck('a record with counters but NO list is a refusal even with no `error`', sweepRefusal({ killed: 3, tested: 4 }) !== null, true);
    ck('…and says so rather than inventing a reason', /unreadable record is not an empty one/.test(sweepRefusal({ killed: 3 }).why), true);
    ck('`survivors` of the wrong type is not a list', sweepRefusal({ survivors: 407 }) !== null, true);
    ck('a null record is a refusal, not a crash', sweepRefusal(null) !== null, true);
    /* WIRING. The pure function above cannot prove the LOOP consults it: the 2026-11-29 crash was in
       the loop, and a guard nobody calls is the shape of this whole defect. Asserted against this
       file's own source, the way the baseline-refusal wiring check in `mutate.mjs` is. */
    const self = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    /* ⚠️ NEEDLES BY CONCATENATION, for the reason the wiring check above this one records: the
       selftest sits ABOVE `main()`, so a plain literal makes `indexOf` find THIS assertion's own
       text and the order reads true for the wrong reason. The first draft of this very block did
       exactly that and the third case failed — §4's self-match, arriving in a source scan. */
    const loop = self.slice(self.indexOf('rec = await swe' + 'ep(file);'));
    const guardAt = loop.indexOf('const refusal = sweepRef' + 'usal(rec);');
    const readAt = loop.indexOf('rec.surviv' + 'ors.length');
    ck('WIRING · the loop consults the guard after the sweep returns', guardAt > 0, true);
    ck('WIRING · …and does so BEFORE it reads `rec.survivors.length`', guardAt > 0 && readAt > 0 && guardAt < readAt, true);
    ck(
      'WIRING · the refused file is recorded unmeasured and `complete: false`, which `statusReport` excludes',
      guardAt > 0 && /unmeasured: true/.test(loop.slice(guardAt, readAt)) && /complete: false/.test(loop.slice(guardAt, readAt)),
      true
    );
  }

  console.log('\nsweepPlan — reuse what is provably the same, refuse everything else');
  console.log('\nscopedSuite — the suite hash covers the groups that judge the file');
  {
    const G = (title, body) => "    group(\n      '" + title + "',\n      't',\n      function (T) {\n        " + body + '\n      }\n    );\n';
    const suite = (a, b, helper, note) => '(function () {\n  function run() {\n    ' + helper + '\n    /* ' + note + ' */\n' + G('Foo one', a) + '    // between\n' + G('Bar two', b) + '  }\n})();\n';
    const L = [
      { title: 'Foo one', tag: 't' },
      { title: 'Bar two', tag: 't' }
    ];
    const h = (text, listed = L, stem = 'foo') => {
      const sc = scopedSuite(splitSuite(text), listed, stem);
      return sc == null ? null : sweepIdentity('s', sc).testsHash;
    };
    const base = suite('T.ok(1);', 'T.ok(2);', 'var h = 1;', 'note');
    ck('ANTI-VACUITY · the fixture splits into its two groups', splitSuite(base).groups.length, 2);
    ck('an edit to ANOTHER file group keeps the hash', h(suite('T.ok(1);', 'T.ok(99);', 'var h = 1;', 'note')) === h(base), true);
    ck('a comment between groups keeps the hash', h(suite('T.ok(1);', 'T.ok(2);', 'var h = 1;', 'other')) === h(base), true);
    ck('an edit to THIS file group moves it', h(suite('T.ok(5);', 'T.ok(2);', 'var h = 1;', 'note')) === h(base), false);
    ck('an edit to a shared helper moves it', h(suite('T.ok(1);', 'T.ok(2);', 'var h = 2;', 'note')) === h(base), false);
    ck('a new group for this file moves it', h(base.replace('  }\n})', G('Foo three', 'T.ok(3);') + '  }\n})'), L.concat({ title: 'Foo three', tag: 't' })) === h(base), false);
    ck('a group retagged INTO the selection moves it', h(base, [L[0], { title: 'Bar two', tag: 'foo' }]) === h(base), false);
    /* A LOOP MAKES GROUPS THAT THE TEXT DOES NOT SHOW (four of 2047 on 2027-01-02). */
    const LOOP = { title: 'Made by a loop', tag: 'foo' };
    ck('a group made by a loop between two others keeps the scope', h(base, [L[0], { title: 'Made by a loop', tag: 't' }, L[1]]) === h(base), true);
    ck('…and its text is taken from nobody: the group after it keeps its own', JSON.stringify(alignListing(splitSuite(base), [L[0], LOOP, L[1]])), '[0,null,1]');
    ck('…and a loop group of this file moves the hash', typeof h(base, [L[0], LOOP, L[1]]) === 'string' && h(base, [L[0], LOOP, L[1]]) !== h(base), true);
    ck('a group of the text with no listing ⇒ the whole suite', h(base, [L[0]]), null);
    ck('a listing in another order ⇒ the whole suite', h(base, [L[1], L[0]]), null);
    ck('a title computed at run time ⇒ the whole suite', h(base.replace("'Bar two'", "'Bar ' + two"), L), null);
    ck('a title with escapes reads as the runner prints it', groupTitle("    group('a \\u2014 b\\'s \\u{1F600} \\x41', 't',"), 'a \u2014 b\u2019s \u{1F600} A'.replace('\u2019', "'"));
    ck('a template title with a value in it has no fixed title', groupTitle('    group(`a ${b}`, '), null);
    ck('no listing ⇒ the whole suite', h(base, null), null);
    ck('no group for the file ⇒ the whole suite', h(base, L, 'zzz'), null);
    ck('the stem matches in any letter case', h(base, L, 'FOO') === h(base), true);
    ck('a stem the runner would read as a pattern ⇒ the whole suite', h(base, L, 'fo.'), null);
    ck('…and so is a comma, which the runner reads as OR', h(base, [L[0], { title: 'foo,bar', tag: 't' }], 'foo,bar'), null);
    ck('a group that never ends ⇒ the whole suite', splitSuite(base.replace('    );\n    // between', '    // between')), null);
    const live = splitSuite(readFileSync(join(ROOT, 'tests/dex-tests.js'), 'utf8'));
    ck('the REAL suite splits — a red here means every file is back on the whole-suite hash', (live?.groups.length ?? 0) > 1000, true);
    ck('a group opening inside a string is no group', splitSuite(base.replace('T.ok(2);', 'var s = `\n    group(\n    );\n`;')).groups.length, 2);
  }

  const ID = sweepIdentity('src', 'tests');
  const OLD = sweepIdentity('src OLD', 'tests');
  const P = (o) => sweepPlan({ hasSweep: false, hasState: false, hasJournal: false, state: null, now: ID, ...o });
  ck('a completed sweep under the same identity is REUSED', P({ hasSweep: true, hasState: true, state: { complete: true, identity: ID } }).action, 'reuse');
  ck('…and is REFUSED once the source moves', P({ hasSweep: true, hasState: true, state: { complete: true, identity: OLD } }).action, 'cold');
  ck('…naming what moved, because the log line is the reason', P({ hasSweep: true, hasState: true, state: { complete: true, identity: OLD } }).reason, 'cached sweep not reusable: source changed');
  ck('an INCOMPLETE sweep is not a cache — it falls through to the journal', P({ hasSweep: true, hasState: true, hasJournal: true, state: { complete: false, identity: ID } }).action, 'resume');
  ck('a journal under the same identity RESUMES', P({ hasJournal: true, hasState: true, state: { complete: false, identity: ID } }).action, 'resume');
  const NEWT = sweepIdentity('src', 'tests NEW');
  ck('…and is never RESUMED once the suite moves: only its kills are carried', P({ hasJournal: true, hasState: true, state: { complete: false, identity: NEWT } }).action, 'carry');
  ck('a complete sweep under a moved suite carries its kills too', P({ hasSweep: true, hasState: true, hasJournal: true, state: { complete: true, identity: NEWT } }).action, 'carry');
  const BOTH = { ...NEWT, srcHash: 'another' };
  ck('a moved SOURCE carries nothing, with a cached sweep', P({ hasSweep: true, hasState: true, hasJournal: true, state: { complete: true, identity: BOTH } }).action, 'cold');
  ck('…nor from a journal alone', P({ hasJournal: true, hasState: true, state: { complete: false, identity: BOTH } }).action, 'cold');
  ck('…but with no journal there is nothing to carry', P({ hasSweep: true, hasState: true, state: { complete: true, identity: NEWT } }).action, 'cold');
  ck('a moved SOURCE carries nothing', P({ hasJournal: true, hasState: true, state: { complete: false, identity: OLD } }).action, 'cold');
  ck('a stamp with no source hash carries nothing', P({ hasJournal: true, hasState: true, state: { complete: false, identity: { testsHash: 'x' } } }).action, 'cold');

  console.log('\nprepareJournal · what the journal holds before a sweep starts');
  {
    const src = 'function f(x) {\n  return x < 1;\n}\n';
    const T = (a) => "    group('A', 't', function (T) { " + a + " });\n    group('B', 't', function (T) { T.ok(2); });\n";
    const gh = groupHashes(T('T.ok(1);'));
    const fh = fnHasher(src)(2);
    const K = (n) => '2\u0000op' + n + '\u0000b\u0000a';
    const R = (o) => JSON.stringify(o);
    const journal =
      [
        R(buildScope({ file: 'f.js', limit: 9999, filter: 'f', bail: true, full: false, only: null, diff: null })),
        R({ k: K(1) }),
        R({ k: K(1), v: 'KILLED', ks: ['A'], fh, gh: { A: gh.get('A') } }),
        R({ k: K(2), v: 'KILLED', ks: ['B'], fh, gh: { B: gh.get('B') } }),
        R({ k: K(3), v: 'SURVIVED', fh }),
        R({ k: K(4), v: 'INVALID', r: 'timeout', fh }),
        R({ k: K(5), v: 'QUARANTINED', r: 'no-progress', fh }),
        R({ k: K(6) })
      ].join('\n') + '\n';
    const moved = T('T.ok(9);');
    const c = prepareJournal('carry', { journal, src, suite: moved });
    const keys = (c.text || '')
      .trim()
      .split('\n')
      .slice(1)
      .map((l) => JSON.parse(l).k.split('\u0000')[1]);
    ck('carry keeps ONLY the kill whose group did not move', keys.join(), 'op2');
    ck('…and counts what it dropped', c.kept + '/' + c.dropped, '1/4');
    ck('…and the scope header stays first, so a resume can check it', readScopeHeader(c.text) !== null, true);
    ck('a moved function drops its kills', prepareJournal('carry', { journal, src: src.replace('x < 1', 'x < 7'), suite: moved }).text, null);
    ck('a journal with no scope header carries nothing', prepareJournal('carry', { journal: journal.split('\n').slice(1).join('\n'), src, suite: moved }).text, null);
    ck('a resume keeps every byte', prepareJournal('resume', { journal, src, suite: moved }).text === journal, true);
    ck('a cold start leaves NO journal for the next night to resume', prepareJournal('cold', { journal, src, suite: moved }).text, null);
    ck('no journal on disk is no journal', prepareJournal('carry', { journal: null, src, suite: moved }).text, null);
  }

  console.log('\nfairOrder · whose turn it is');
  {
    const at = { a: 300, b: 100, c: 200 };
    ck('the oldest attempt goes first', fairOrder(['a', 'b', 'c'], (f) => at[f]).join(), 'b,c,a');
    ck('a file with no attempt goes before all of them', fairOrder(['a', 'b', 'n'], (f) => at[f] ?? Number.NaN).join(), 'n,b,a');
    ck('ties keep the order of the fleet', fairOrder(['x', 'y', 'z'], () => Number.NaN).join(), 'x,y,z');
    const oldest = DEFAULT_FLEET.at(-1);
    ck('the fleet of a night runs in fair order', chooseTargets(['--max-hours', '5'], (f) => (f === oldest ? 1 : 2))[0], oldest);
    ck('…and it loses no file', chooseTargets([], (f) => (f === oldest ? 1 : 2)).length, DEFAULT_FLEET.length);
    ck('named files keep the order of the caller', chooseTargets(['--file', 'b.js', '--file', 'a.js'], () => 1).join(), 'b.js,a.js');
    const dsps = readdirSync(ROOT).filter((f) => /^[a-z]+-dsp\.js$/.test(f));
    ck('every *-dsp.js of the suite is a target', dsps.length > 0 && dsps.filter((f) => !DEFAULT_FLEET.includes(f)).join(), '');
  }

  console.log('\narchivePlan · no result is lost');
  {
    const A = (names, prev, held = {}) => {
      const p = archivePlan(names, 'f.js.crawl.json', prev, (n) => held[n] ?? null);
      return p.write + ' ' + p.generation;
    };
    const g = (n) => 'f.js.crawl.json.gen' + n + '.json';
    ck('the first archive is 1, and the run writes 2', A([], 'R'), g(1) + ' 2');
    ck('🔴 eight archives on disk and a record that says nothing: the next one is 9', A([1, 2, 3, 4, 5, 6, 7, 8].map(g), 'R'), g(9) + ' 10');
    ck('the number is read as a number: 10 is after 9', A([g(10), g(9)], 'R'), g(11) + ' 12');
    ck('a file with nothing to keep still counts on from the disk', A([g(3)], null), 'null 4');
    ck('a result that the newest archive holds already is not written twice', A([g(1), g(2)], 'R', { [g(2)]: 'R' }), 'null 3');
    ck('CONTROL · an older archive with the same bytes does not stop it', A([g(1), g(2)], 'R', { [g(1)]: 'R', [g(2)]: 'S' }), g(3) + ' 4');
    ck('another file and a stray name do not count', A(['x.js.crawl.json.gen7.json', g('x'), 'f.js.crawl.json'], 'R'), g(1) + ' 2');
  }

  console.log('\nresultRow / resultLines · each file with no result, by name and with its age');
  {
    const now = Date.parse('2027-01-02T00:00:00Z');
    const good = { complete: true, generatedAt: '2026-12-21' };
    const row = (rec, older = []) => resultRow('f.js', rec, older, now);
    ck('a complete result has its age', row(good).hasResult + ':' + row(good).ageDays, 'true:12');
    ck('a reaped sweep has no result and names the budget', row({ complete: false, error: 'sweep stopped: budget' }).why, 'the budget stopped the sweep');
    ck('…and reads its age from the archived result', row({ complete: false, error: 'budget' }, [{ complete: true, generatedAt: '2026-12-01' }, good]).ageDays, 12);
    ck('a refused baseline names its red group', row({ complete: false, unmeasured: true, baselineRed: ['G1'] }).why, 'the clean baseline failed: G1');
    ck('a result whose canary never ran is NO result', row({ ...good, canary: 'PENDING' }).why, 'the canary never ran');
    ck('a void result is NO result', row({ ...good, voided: true }).hasResult, false);
    ck('a probe that failed is NO result', row({ ...good, complete: false, probeFailed: true }).hasResult, false);
    ck('…also when its record says complete', row({ ...good, probeFailed: true }).hasResult, false);
    ck('a file with no record has no age, never 0', row(null).ageDays, null);
    const txt = resultLines([row(null), { ...row(good), file: 'g.js' }, { ...row({ complete: true, generatedAt: '2026-09-20' }), file: 'h.js' }]).join('\n');
    ck('the lines count both lists over their own population', /NO RESULT: 1 of 3/.test(txt) && /14 DAYS: 1 of 2/.test(txt), true);
    ck('…name the file with no result', /f\.js — no run has written a record · last result: none/.test(txt), true);
    ck('…name the old one with its age, and not the new one', /h\.js — 2026-09-20 \(104 days old\)/.test(txt) && !/g\.js/.test(txt), true);
  }
  /* The journals already on disk when this shipped carried NO stamp. Replaying them would have been
     the fabricated-verdict failure this guard exists to prevent, so an unstamped journal is cold. */
  ck('an UNSTAMPED journal (pre-dating this guard) is never resumed', P({ hasJournal: true }).action, 'cold');
  ck('…saying so', P({ hasJournal: true }).reason, 'journal not resumable (no recorded identity)');
  ck('nothing on disk sweeps cold', P({}).action, 'cold');
  /* Fails closed on an unreadable source or suite: no identity ⇒ nothing is trusted, cache included.
     Asserted on the REASON, not just the action. Deleting the `!now` guard leaves the action `cold`
     either way — `identityDrift` refuses a null on either side — so an action-only assertion could
     not tell the two apart, and a planted deletion of that guard survived until this line checked the
     message. The distinction is worth keeping: it points at the unreadable SOURCE rather than at the
     journal, and sending a reader to the wrong file is the whole cost of a vague refusal. */
  /* ── crawlPlan — the CRAWL-level skip (§E4, closing §3-G3) ────────────────────────────────────
     The expensive mistakes here are opposite and both silent: skipping a file whose suite has moved
     strands it forever (measured: 29 of 29 complete crawls were in that state), and re-examining one
     whose identity is unchanged burns the box for nothing. Both directions are planted. */
  const IDN = { srcHash: 'S1', testsHash: 'T1' };
  const CP = (o) => crawlPlan({ hasResult: true, now: IDN, ...o });
  ck('crawl: no result on disk ⇒ sweep', crawlPlan({ hasResult: false, now: IDN }).action, 'sweep');
  ck('crawl: an incomplete result ⇒ sweep', CP({ result: { complete: false } }).action, 'sweep');
  /* THE NULL CONTROL, direction 1: an UNCHANGED identity must still skip. A re-examination lane that
     cannot decline is not identity-aware, it is just a slower crawl. */
  ck('NULL CONTROL: complete + unchanged identity still SKIPS', CP({ result: { complete: true }, state: { identity: IDN } }).action, 'skip');
  ck('…and says so in a way a reader can check', CP({ result: { complete: true }, state: { identity: IDN } }).reason, 'complete and current');
  /* Direction 2: a moved suite must NOT skip — the failure this whole unit exists to end. */
  ck('a moved testsHash routes to RE-SWEEP, not skip', CP({ result: { complete: true }, state: { identity: { srcHash: 'S1', testsHash: 'T-OLD' } } }).action, 're-sweep');
  /* The two hashes get DIFFERENT answers: a moved SOURCE invalidates the survivor list itself. */
  ck('a moved srcHash re-SWEEPS (the recorded survivors may not exist)', CP({ result: { complete: true }, state: { identity: { srcHash: 'S-OLD', testsHash: 'T1' } } }).action, 'sweep');
  /* VOID stays excluded, and the message must say WHY — a VOID file measured nothing, so re-probing
     it would produce findings from a harness never shown to detect kills. */
  ck('a result whose canary never ran is swept again', CP({ result: { complete: true, canary: 'PENDING', identity: { srcHash: 'S1', testsHash: 'T1' } } }).action, 'sweep');
  ck('a VOID file is never re-probed', CP({ result: { complete: true, voided: true }, state: { identity: { srcHash: 'S1', testsHash: 'T-OLD' } } }).action, 'skip-void');
  ck('…and the skip line names the canary question, not "done"', /canary/.test(CP({ result: { complete: true, voided: true } }).reason), true);
  /* Fails CLOSED on absence — unprovable currency is not currency. */
  ck('complete with NO recorded identity ⇒ sweep, never skip', CP({ result: { complete: true }, state: null }).action, 'sweep');
  ck('no computable current identity ⇒ sweep, never skip', crawlPlan({ hasResult: true, result: { complete: true }, state: { identity: IDN }, now: null }).action, 'sweep');
  /* Identity may also be stamped on the result itself (this change starts writing it); the sibling
     wins when both exist, because it is what the sweep actually recorded. */
  ck('identity on the RESULT is honoured when there is no sibling', crawlPlan({ hasResult: true, now: IDN, result: { complete: true, identity: IDN }, state: null }).action, 'skip');
  /* THE LANE MUST CONVERGE. A re-examination stamps the new testsHash onto the RESULT; if the plan
     read the sibling for both hashes, the same file would re-examine on every run forever — measured
     on clock.js before this was fixed: the second run repeated the first instead of skipping. Source
     validity belongs to the sweep, suite validity to whatever last judged. */
  ck(
    'after a re-examination the file SKIPS — the lane converges',
    crawlPlan({ hasResult: true, now: IDN, result: { complete: true, generation: 2, identity: IDN }, state: { identity: { srcHash: 'S1', testsHash: 'T-OLD' } } }).action,
    'skip'
  );
  ck(
    '…but a re-examined file whose SOURCE then moves still sweeps cold',
    crawlPlan({ hasResult: true, now: { srcHash: 'S2', testsHash: 'T1' }, result: { complete: true, generation: 2, identity: IDN }, state: { identity: IDN } }).action,
    'sweep'
  );

  const noId = sweepPlan({ hasSweep: true, hasState: true, hasJournal: true, state: { complete: true, identity: ID }, now: null });
  ck('no computable identity refuses even a complete cache', noId.action, 'cold');
  ck('…blaming the unreadable source, not the journal', noId.reason, 'no identity for the current source/suite');

  /* The realm must survive a module body that touches `document` at load. This is the assertion that
     was seen to FAIL against the pre-fix realm — it threw `document is not defined`, which is exactly
     how oxydex-dsp.js's 1477 survivors went unmeasured across two crawls. */
  console.log('\nbase-realm isolation — a probe must not inherit the state a previous probe left behind');
  {
    /* THE NULL CONTROL FOR THE FRESH-BASE-PER-FUNCTION FIX (2026-08-28). It demonstrates the
       POLLUTION FIRST and only then the isolation, because a test that shows only the clean case
       cannot tell a working fix from a mechanism that never applied. `probeFile` used to load ONE
       base realm per FILE and reuse it for every function's battery, so a function that leaves module
       state behind made the recorded ORIGINAL output a function of probe ORDER. Three of the five
       genuine divergences in the 2026-08-27 draft batch THREW because they expected exactly such
       inherited state. */
    const statefulSrc = 'var _n = 0;\nglobalThis.NS = { bump: function () { _n += 1; return _n; }, read: function () { return _n; } };\n';
    const shared = loadRealm(statefulSrc);
    shared.NS.bump();
    ck('POLLUTION IS REAL — a reused realm carries one probe\u2019s state into the next', shared.NS.read(), 1);
    const fresh = loadRealm(statefulSrc);
    ck('\u2026and a realm loaded per FUNCTION starts clean', fresh.NS.read(), 0);
    ck('\u2026while the polluted one is unchanged, so the two are genuinely different realms', shared.NS.read(), 1);
  }

  console.log('\nloadRealm — a DSP that reads `document` at load time must not take the realm down');
  {
    const probeSrc =
      'var _prov = document.documentElement.outerHTML;\n' + 'globalThis.Probe = { echo: function (x) { return x * 2; }, el: function () { return document.getElementById("nope"); } };\n';
    let realm = null,
      threw = null;
    try {
      realm = loadRealm(probeSrc);
    } catch (e) {
      threw = String((e && e.message) || e);
    }
    ck('a module body reading document.documentElement.outerHTML loads', threw, null);
    ck('…and its functions are then reachable', realm && typeof realm.Probe.echo === 'function' ? realm.Probe.echo(21) : null, 42);
    /* INERT, not simulated: the stub must not hand back a plausible element, or a mutant's verdict
       starts depending on a DOM this harness invented. */
    ck('getElementById returns null — the stub is inert, not a fake browser', realm && realm.Probe.el(), null);
  }

  /* ── THE BUDGET/DEADLINE PAIR, WHICH NOTHING COMPARED BEFORE ──────────────────────────────────── */
  console.log('\nbudgetRefusal — two numbers that are one decision');
  const H = (h) => h * 3600 * 1000;
  ck('5 h under an 8 h deadline with a 30 min margin is fine', budgetRefusal(H(5), H(8), H(0.5)), null);
  ck('…and so is the exact boundary', budgetRefusal(H(7.5), H(8), H(0.5)), null);
  ck(
    'the 2026-09-28 pairing REFUSES, and names both numbers',
    (() => {
      const w = budgetRefusal(H(48), H(8), H(0.5));
      return !!w && /48\.0 h/.test(w) && /8\.0 h/.test(w) && /7\.5 h/.test(w);
    })(),
    true
  );
  ck('an UNKNOWN deadline compares nothing rather than inventing one (§∅)', budgetRefusal(H(48), 0, H(0.5)), null);
  ck('…including a negative or absurd one', budgetRefusal(H(5), -1, H(0.5)), null);

  /* THE PLANT, and it is the 2026-09-28 mechanism exactly: a child that exits while a GRANDCHILD
     keeps the stdout pipe open. `execFileSync`'s timeout signals the child only, so the read never
     ends and the budget cannot act — measured as a 5 h budget running 8 h 1 min. Detaching the child
     into its own process group and killing the GROUP is what makes the ceiling real.

     ⚠️ 2026-10-21: this leg asserted only that the CALLER returned, so a plant that survived the
     group kill stayed invisible to it. Four processes in two pairs were found alive, 12 h 02 m and
     1 h 18 m after a 60 s intended lifetime, and one pair held a worktree git had already removed.
     Three changes answer three different halves of that:
       · the plant ANNOUNCES both pids to a file and the leg asserts both are gone. An absence check
         with nothing to look for passes on a detector that stopped looking, so the announcement
         count is asserted first.
       · the plant SELF-DESTRUCTS at 300 s. Whoever kills the group can itself be reaped — the
         harness watchdog does exactly that under box memory pressure — and an orphan nobody signals
         must still die. 300 s sits ABOVE the 120 s bound below, so an implementation that waits the
         plant out still fails this leg.
       · the plant runs in a SCRATCH CWD removed here, so an escapee pins nothing. */
  return (async () => {
    console.log('\nsweep · what one night leaves on disk, with a made-up suite and no real run');
    {
      const root = mkdtempSync(join(tmpdir(), 'crawl-sweep-'));
      const out = join(root, 'out');
      const journal = join(root, '.mutate-journal', 'f.js.jsonl');
      const stateFile = join(out, 'f.js.sweep-state.json');
      for (const d of [out, join(root, 'tests'), dirname(journal)]) mkdirSync(d);
      const src = 'function f(x) {\n  return x < 1;\n}\n';
      const suite = "    group('A', 't', function (T) { T.ok(1); });\n";
      writeFileSync(join(root, 'f.js'), src);
      writeFileSync(join(root, 'tests/dex-tests.js'), suite);
      const ID = { srcHash: 'S1', testsHash: 'T1' };
      const OLD = { srcHash: 'S0', testsHash: 'T0' };
      const head = JSON.stringify(buildScope({ file: 'f.js', limit: 9999, filter: 'f', bail: true, full: false, only: null, diff: null }));
      const kill = JSON.stringify({ k: '2\u0000op\u0000b\u0000a', v: 'KILLED', ks: ['A'], fh: fnHasher(src)(2), gh: { A: groupHashes(suite).get('A') } });
      const GOOD = { file: 'f.js', killed: 1, tested: 1, invalid: 0, canary: 'PASSED', survivors: [] };
      /* One night. `state` and `held` are what the night before left; the answer is what this one did. */
      const night = async (rec, state, held) => {
        rmSync(join(out, 'f.js.sweep.json'), { force: true });
        if (state) writeFileSync(stateFile, JSON.stringify(state));
        else rmSync(stateFile, { force: true });
        if (held) writeFileSync(journal, held);
        else rmSync(journal, { force: true });
        const saw = {};
        const run = async (args) => {
          saw.resume = args.includes('--resume');
          saw.journal = existsSync(journal) ? readFileSync(journal, 'utf8') : null;
          if (rec === null) throw new Error('budget');
          return JSON.stringify(rec) + '\n';
        };
        const back = await sweep('f.js', { root, out, run, identity: () => ID }).catch(() => null);
        return { ...saw, back, stamp: JSON.parse(readFileSync(stateFile, 'utf8')) };
      };
      const held = head + '\n' + kill + '\n';
      const refused = await night({ file: 'f.js', error: 'red baseline', baselineRefused: true }, null, null);
      ck('🔴 a refused sweep gets NO "complete" stamp', refused.stamp.complete + '/' + ('finishedAt' in refused.stamp), 'false/false');
      const idle = await night({ ...GOOD, canary: 'PENDING' }, null, null);
      ck('🔴 a sweep whose canary never ran gets none either', idle.stamp.complete, false);
      const good = await night(GOOD, null, null);
      ck('CONTROL · a measured sweep gets it', good.stamp.complete + '/' + ('finishedAt' in good.stamp) + '/' + good.resume, 'true/true/false');
      const stopped = await night(null, null, null);
      ck('a sweep that the budget stopped gets none', stopped.stamp.complete, false);
      const resumed = await night(GOOD, { complete: false, identity: ID }, held);
      ck('the same suite resumes, with each byte of the journal', resumed.resume + '/' + (resumed.journal === held), 'true/true');
      const carried = await night(GOOD, { complete: false, identity: { ...ID, testsHash: 'T0' } }, held + JSON.stringify({ k: 'x', v: 'SURVIVED' }) + '\n');
      ck('🔴 a moved suite gives --resume too, over the carried kills only', carried.resume + '/' + (carried.journal === held) + '/' + carried.back.carriedKills, 'true/true/1');
      const cold = await night(GOOD, { complete: false, identity: OLD }, held);
      ck('🔴 a cold start finds no old journal and does not resume', cold.resume + '/' + cold.journal, 'false/null');
      rmSync(root, { recursive: true, force: true });
    }
    console.log('\nrunMutateBounded — the memory reading survives a SUCCESSFUL run');
    /* A PLANT, not a stub, because the property is about the PIPE: a separate process writes the line
       to stderr and exits 0, and the question is whether anything downstream still holds it. The
       plant writes 5 000 characters of heartbeat noise AFTER the line, so a reader that keeps only
       the tail of stderr fails this leg. It also splits the line across two writes, so a reader that
       matches per CHUNK fails it too. Both are shapes this function had: it kept stderr only to quote
       300 characters into a rejection, and the per-chunk cap is 4 000 characters. */
    {
      const NOISE = 'x'.repeat(5000);
      const SAY =
        'process.stderr.write("  memory held: self VmHWM 512.0 MiB · worst worker VmHWM");' +
        'process.stderr.write(" 1040.0 MiB · pool RSS sum at its peak 7904.0 MiB over 8 live worker(s)\\n");' +
        'process.stderr.write("  ✓ killed 1/1 ' +
        NOISE +
        '\\n");' +
        'process.stdout.write(JSON.stringify({ file: "x.js", survivors: [] }) + "\\n");';
      const seen = [];
      const txt = await runMutateBounded(['-e', SAY], 60000, (l) => seen.push(l));
      const mem = seen.filter((l) => /memory held:/.test(l));
      ck('the run SUCCEEDED, so the record still reaches the caller', JSON.parse(txt.trim().split('\n')[0]).file, 'x.js');
      ck('…and the memory reading reached the log exactly once', mem.length, 1);
      ck('…whole, carrying the pool figure the 8 GB rule is judged against', /pool RSS sum at its peak 7904\.0 MiB over 8 live worker\(s\)/.test(mem[0] || ''), true);
      ck('…and the parent footprint the job count must reserve for', /self VmHWM 512\.0 MiB/.test(mem[0] || ''), true);
      ck('the heartbeat noise after it is NOT forwarded', seen.filter((l) => /killed 1\/1/.test(l)).length, 0);
    }

    console.log('\nrunMutateBounded — a grandchild holding stdout must not outlive the budget');
    const scratch = mkdtempSync(join(tmpdir(), 'crawl-bounded-'));
    const pidFile = join(scratch, 'plant.pids');
    /* `/proc/<pid>/cmdline`, not `kill(pid, 0)`, because a pid is reusable and a recycled pid reads
       ALIVE. The Python lane's twin (`test_PLANT_the_deadline_leaves_NO_DESCENDANT_alive` in
       `capture-host/tests/test_mutation_diff.py`) identifies its plant the same way, and it had the
       assertion this leg lacked. One tool per lane, one lesson, and this is the half that was missing.
       An empty sample means no answer, which is why the sample is asserted rather than assumed. */
    const cmdlineOf = (pid) => {
      try {
        return readFileSync('/proc/' + pid + '/cmdline', 'utf8');
      } catch {
        return '';
      }
    };
    const PLANT =
      'const fs=require("node:fs"),{spawn}=require("node:child_process");' +
      'const g=spawn(process.execPath,["-e","setTimeout(()=>process.exit(0),300000)"],{stdio:["ignore","inherit","inherit"]});' +
      'fs.writeFileSync(' +
      JSON.stringify(pidFile) +
      ',process.pid+" "+g.pid);' +
      'setTimeout(()=>{},60000);';
    const t0 = Date.now();
    /* Sample the plant WHILE it runs: afterwards there is nothing to record, and a recording taken
       after the fact cannot tell a dead plant from a plant that never started. */
    const call = runMutateBounded(['-e', PLANT], 1000, () => {}, { cwd: scratch });
    let plantPids = [];
    for (let i = 0; i < 100 && plantPids.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        plantPids = readFileSync(pidFile, 'utf8').trim().split(/\s+/).map(Number).filter(Number.isFinite);
      } catch {
        /* not written yet */
      }
    }
    const sampled = {};
    for (const pid of plantPids) sampled[pid] = cmdlineOf(pid);
    let threw = null,
      caught = null;
    try {
      await call;
    } catch (e) {
      caught = e;
      threw = String(e.message);
    }
    const took = Date.now() - t0;
    ck("the call RETURNS rather than hanging on the grandchild's pipe", threw != null, true);
    ck('…and says the budget stopped it, not that the sweep finished', /budget/.test(String(threw)), true);
    /* ∅ THE FLAG, READ OFF A REAL REAP. The loop buckets on this property, so a run that reports
       `budget` in its text and carries no flag would count as a THROW and red the nightly unit. */
    ck('…and the rejection CARRIES the reap flag rather than only the word', caught && caught.reapedAtBudget === true, true);
    ck('…so the loop buckets this very error as a reap', sweepFailureBucket(caught), 'reaped');
    /* 60 s is `runMutateBounded`'s own floor on the soft timer, + the 30 s grace, + slack. Before the
       fix this call does not return at all, so the bound is the assertion. */
    ck("…within the floor + grace, not at the unit's deadline hours later", took < 120000, true);
    /* THE PLANT'S OWN ABSENCE, which is the only thing that would have caught the leak. Both halves
       are asserted: the plant reported two pids, and both were running when sampled. Either one
       missing leaves an absence check with nothing to look for, which passes on a detector that
       stopped looking. */
    ck('the plant announced both pids — the absence check has something to look for', plantPids.length, 2);
    ck('…and both were running when sampled, so an absence below is a change of state', plantPids.filter((pid) => sampled[pid]).length, 2);
    const stillAlive = (pid) => !!sampled[pid] && cmdlineOf(pid) === sampled[pid];
    let survivors = plantPids.filter(stillAlive);
    for (let i = 0; survivors.length && i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      survivors = plantPids.filter(stillAlive);
    }
    /* Reap before reporting: a leg that finds a leak must not also leave one. Each survivor is killed
       by its own pid, and the GROUP only when the parent is itself an identified survivor — a group
       id is a pid too, and signalling a recycled one reaches a stranger. */
    if (survivors.length) {
      if (survivors[0] === plantPids[0]) {
        try {
          process.kill(-plantPids[0], 'SIGKILL');
        } catch {}
      }
      for (const pid of survivors) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }
    ck('…and no plant process outlives the bounded call', survivors, []);
    rmSync(scratch, { recursive: true, force: true });

    /* ── THE TAIL LINE AND THE EXIT CODE ─────────────────────────────────────────────
       Known answers over `crawlExitVerdict`. Each leg reads the CODE and the WORD the tail carries,
       because the defect was a tail that said `finished` over files nobody examined. The control is
       the full-coverage case: it must stay 0, or a nightly crawl of survivors reds its own unit. */
    console.log('\ncrawl exit verdict — the tail says what the run did, and the code agrees with it');
    {
      const base = { targets: 3, measured: 3, skipped: 0, missing: 0, unmeasured: 0, voided: 0, failed: 0, reaped: 0, stoppedReason: null };
      const V = (o) => crawlExitVerdict({ ...base, ...o });
      ck('every target measured — a survivor is not a failure, so the code is 0', V({}).code, 0);
      ck('…and the tail names the count it measured', V({}).tail.indexOf('3 measured') >= 0, true);
      ck('a budget stop annotates: the code stays 0', V({ measured: 1, stoppedReason: 'the budget ran out before b.js' }).code, 0);
      ck('…and the tail refuses the word that was the defect', V({ measured: 1, stoppedReason: 'the budget ran out before b.js' }).tail.indexOf('crawl finished') >= 0, false);
      ck('…and it names how many targets it never examined', V({ measured: 1, stoppedReason: 'the budget ran out before b.js' }).tail.indexOf('2 of 3 target(s) were never examined') >= 0, true);
      ck('a thrown sweep is the tool breaking, so the code is 1', V({ measured: 2, failed: 1 }).code, 1);
      ck('…and the tail says a sweep THREW', V({ measured: 2, failed: 1 }).tail.indexOf('A sweep THREW') >= 0, true);
      ck('a refused sweep annotates at 0, because the planner re-sweeps it', V({ measured: 2, unmeasured: 1 }).code, 0);
      ck('…and the tail counts the unmeasured file', V({ measured: 2, unmeasured: 1 }).tail.indexOf('1 unmeasured') >= 0, true);
      ck('a voided canary annotates at 0 and is counted', V({ measured: 2, voided: 1 }).tail.indexOf('1 voided') >= 0, true);
      ck('every target voided — the run measured nothing, so the code is 2', V({ measured: 0, voided: 3 }).code, 2);
      ck('…and so does every target unmeasured, or a mix of the two', [V({ measured: 0, unmeasured: 3 }).code, V({ measured: 0, voided: 1, unmeasured: 2 }).code].join(), '2,2');
      ck('…and the tail says it measured nothing', /measured NOTHING/.test(V({ measured: 0, voided: 3 }).tail), true);
      ck('a budget stop does not turn that into a pass', V({ measured: 0, voided: 1, stoppedReason: 'the budget ran out' }).code, 2);
      ck('CONTROL · one complete result beside the voids keeps 0', V({ measured: 0, skipped: 1, voided: 2 }).code, 0);
      ck('CONTROL · a target reaped at the budget keeps 0, because the next run resumes it', V({ measured: 0, reaped: 1, voided: 2 }).code, 0);
      ck('CONTROL · a throw still outranks it', V({ measured: 0, voided: 2, failed: 1 }).code, 1);
      ck('a file recorded VOID counts as voided, and a complete one as skipped', [skipCounter('skip-void'), skipCounter('skip')].join(), 'voided,skipped');
      ck('WIRING · the loop raises the counter that function names', /OUTCOME\[skipCounter\(plan\.action\)\]\+\+;/.test(readFileSync(fileURLToPath(import.meta.url), 'utf8')), true);
      ck('no target at all — the run examined nothing, so the code is 2', V({ targets: 0, measured: 0 }).code, 2);
      ck('every target missing — nothing examined and nothing complete, so the code is 2', V({ measured: 0, missing: 3 }).code, 2);
      ck('…but three targets already complete is a resumed crawl, not an empty one', V({ measured: 0, skipped: 3 }).code, 0);
      /* THE ARITHMETIC `crawlExitVerdict` DECLARES: unreached is the remainder, never a negative. */
      ck('unreached never goes below zero when the counters overrun the target list', V({ targets: 1, measured: 3 }).code, 0);
      /* ∅ AND AN ABSENT COUNTER REFUSES RATHER THAN READING AS A ZERO. */
      ck('a counter the run never kept refuses, it does not read as none', crawlExitVerdict({ targets: 3, measured: 1 }).code, 2);
      ck('…and the refusal names the fields it could not read', crawlExitVerdict({ targets: 3, measured: 1 }).tail.indexOf('skipped') >= 0, true);
      ck('…and an argument of no shape at all refuses too', crawlExitVerdict(undefined).code, 2);
      /* ∅ THE BUCKET, OVER THE FOUR SHAPES AN ERROR ARRIVES IN. */
      ck('an error carrying the flag buckets as a reap', sweepFailureBucket(Object.assign(new Error('x'), { reapedAtBudget: true })), 'reaped');
      ck('…a plain throw buckets as a failure', sweepFailureBucket(new Error('x')), 'failed');
      ck('…a rejection of no shape at all buckets as a failure', sweepFailureBucket(undefined), 'failed');
      ck('…and the word of the message never decides it', sweepFailureBucket(new Error('sweep stopped: budget — group reaped, no verdict for this file')), 'failed');
      ck('…nor does a flag of the wrong type', sweepFailureBucket(Object.assign(new Error('x'), { reapedAtBudget: 'yes' })), 'failed');

      /* ∅ THE COUNTER THE LOOP RAISES, read from the same call the loop makes. */
      {
        const o = { reaped: 0, failed: 0 };
        const line = recordSweepFailure(o, Object.assign(new Error('x'), { reapedAtBudget: true }));
        ck('a reaped error raises the reaped counter', o.reaped, 1);
        ck('…and leaves the failed counter alone', o.failed, 0);
        ck('…and its line says REAPED', line.indexOf('REAPED') >= 0, true);
        ck('…and never says FAILED', line.indexOf('FAILED') >= 0, false);
      }
      {
        const o = { reaped: 0, failed: 0 };
        const line = recordSweepFailure(o, new Error('mutate.mjs exited 7'));
        ck('a thrown error raises the failed counter', o.failed, 1);
        ck('…and leaves the reaped counter alone', o.reaped, 0);
        ck('…and its line carries the message it threw', line.indexOf('mutate.mjs exited 7') >= 0, true);
      }

      /* ∅ THE REAP LEGS. A sweep the budget reaped is undecided, so it annotates at 0 and the
         tail never says THREW — the two-night nightly failure above is exactly this read. */
      ck('a reaped sweep annotates at 0, because the next run resumes it', V({ measured: 2, reaped: 1 }).code, 0);
      ck('…and the tail counts it as reaped at the budget', V({ measured: 2, reaped: 1 }).tail.indexOf('1 reaped at the budget') >= 0, true);
      ck('…and the tail never calls a reap a throw', V({ measured: 2, reaped: 1 }).tail.indexOf('A sweep THREW') >= 0, false);
      ck('a reap beside a real throw still reads the throw, so the code is 1', V({ measured: 1, failed: 1, reaped: 1 }).code, 1);
      ck('a reap counts as examined, so it is not a target nobody reached', V({ targets: 3, measured: 2, reaped: 1 }).tail.indexOf('never examined') >= 0, false);
      ck('a run whose ONLY answer is a reap examined something, so the code is 0', V({ measured: 0, reaped: 3 }).code, 0);
      /* ∅ AND THE REFUSAL MUST BE THE REASON FOR THE 2. A first draft read only the code here, and
         a plant that dropped `reaped` from CRAWL_COUNTERS survived: the field then reached the
         arithmetic as `undefined`, `examined` became NaN, and the `examined nothing` arm answered 2
         as well. Two different reasons, one number — so the leg reads the WORDS of the refusal. */
      ck('∅ an absent reaped counter refuses rather than reading as none', crawlExitVerdict({ ...base, reaped: undefined }).code, 2);
      ck('…and the refusal says it kept no count of that field', crawlExitVerdict({ ...base, reaped: undefined }).tail.indexOf('kept no count of reaped') >= 0, true);
      ck('control · a complete counter set never refuses', V({}).code, 0);
    }

    console.log(fail ? '\nselftest: ' + fail + ' FAILED' : '\nselftest: all green');
    return fail ? 1 : 0;
  })();
}

// ── main ───────────────────────────────────────────────────────────────────────────────────────
/* RUN ONLY WHEN INVOKED AS A PROGRAM.
   Without this guard, `import { batteryFor } from './mutation-crawl.mjs'` STARTS A MULTI-HOUR CRAWL.
   That is not hypothetical — it happened the first time this file's own exports were imported to
   check them, and the import had to be killed. The functions above are exported precisely so they
   can be exercised without side effects; a module that acts on import cannot be. `mutate.mjs` has
   the same defect and deserves the same fix. */
/* `isCliEntry` compares the entry AS WRITTEN and its realpath, so neither a symlinked invocation nor
   `--preserve-symlinks-main` can flip this answer. Getting it wrong in either direction is silent. */
const INVOKED_DIRECTLY = isCliEntry(import.meta.url);
if (INVOKED_DIRECTLY) await main();

/* ── THE TWO STATES THAT MAKE A CRAWL MEANINGLESS, REFUSED BEFORE ANY WORK ───────────────────────
   Both were measured on 2026-10-10, in the same run.

   (b) A LEFTOVER MUTANT. `mutate.mjs` recovers at ITS startup, which is one layer too deep: the
   SCHEDULED entry point is this file, so after a crawl exits leaving `<file>.mutate-backup` beside a
   mutated source, the tree stays dirty until something happens to invoke mutate.mjs again — a day,
   or until a human notices. Measured: `pulsedex-dsp.js` held `for (let i2 = 0; i2 <= N; i2++)` for
   ~2 h while `tepna-sync-main.timer` correctly SKIPped the dirty root. It is also the ONLY answer to
   `kill -9`, which runs no handler at all. Recover first, then REFUSE if anything survived the
   recovery, because a mutant this tool cannot undo is one it must not add to.

   (1) A ROOT BEHIND `origin/main`. This is why that run's verdict was RED and the finding is worth
   more than the leftover: the crawl mutates the SHARED ROOT in place, its own leftover dirt made
   `sync-main` SKIP, and it then spent 5 h mutating source 75 commits stale — so four files were
   "skipped as stale against the current source" and their canaries fired over ZERO proven-killable
   inputs. A crawl of stale source does not produce a wrong number; it produces a number about code
   nobody has. The count goes in the reason, because "behind" without it reads as a rounding error. */
/* ── (a) RESTORE ON EVERY CATCHABLE EXIT ─────────────────────────────────────────────────────────
   `process.on('exit')` runs for a normal return, an explicit `process.exit()`, and after an uncaught
   exception — the whole catchable set — and `recoverStale` is a no-op when there is nothing to
   restore, so this costs one `readdir` on a clean exit. It is registered at module scope, before any
   work, because a hook installed later cannot cover a failure that happens earlier.

   ⚠️ DELIBERATELY NOT A SIGNAL HANDLER. SIGTERM to this process is already load-bearing: the budget
   path sends SIGTERM to the CHILD'S PROCESS GROUP so `mutate.mjs` restores its own backup, with
   SIGKILL only after a grace (see runMutateBounded, and the comment above it earned by a 5 h budget
   becoming an 8 h run). Installing a crawl-level SIGTERM handler would pre-empt Node's default
   termination and orphan that group — fixing the small leak by breaking the mechanism that prevents
   the large one. Signals keep the existing design; this hook covers what the design cannot see.
   And `kill -9` runs NO hook, by definition — the startup guard below is the only answer to it. */
process.on('exit', () => {
  try {
    recoverStale(ROOT);
  } catch {}
});

function refuseUnlessCrawlable() {
  const pending = pendingBackups(ROOT);
  if (pending.length) {
    recoverStale(ROOT);
    const left = pendingBackups(ROOT);
    if (left.length) {
      process.stderr.write(
        '⛔ REFUSING TO START — ' +
          left.length +
          ' leftover mutant(s) could not be restored: ' +
          left.join(', ') +
          '\n' +
          '   A mutant this tool cannot undo is one it must not add to. Restore by hand and re-run.\n'
      );
      process.exit(2);
    }
    log('recovered ' + pending.length + ' leftover mutant(s) from a previous exit before starting: ' + pending.join(', '));
  }
  let behind = null;
  try {
    /* The LOCAL `origin/main` ref — no fetch. Fetching inside a guard would write to a tree this
       tool promised never to touch, and a stale ref errs toward letting the run proceed. */
    behind = +execFileSync('git', ['rev-list', '--count', 'HEAD..origin/main'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    behind = null; // not a git tree, or no origin/main: not this guard's business to invent a reason
  }
  if (behind != null && behind > 0) {
    process.stderr.write(
      '⛔ REFUSING TO START — the tree is ' +
        behind +
        ' commit(s) behind origin/main.\n' +
        '   A crawl of stale source reports numbers about code nobody has: on 2026-10-10 a root left\n' +
        '   75 commits behind for 3 days produced 4 files skipped as stale and canaries over 0 inputs.\n' +
        '   Fast-forward the tree (or pass --allow-behind if you mean to crawl this exact revision).\n'
    );
    process.exit(2);
  }
}

async function main() {
  if (has('--selftest')) process.exit(await selftest());
  if (has('--status')) {
    statusReport();
    process.exit(0);
  }
  /* THE JUDGE READING (§6 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). A crawl restores leftovers in
     one checkout and publishes a verdict on its sources, so a run launched from another worktree
     refuses with exit 2. `--selftest` examines no tree, and `--status` only reads a checkpoint. */
  judgeRootOrDie(import.meta.url);

  if (!has('--allow-behind')) refuseUnlessCrawlable();
  else {
    /* The escape hatch still RECOVERS — only the behind-main refusal is waived, and it says so. */
    const pend = pendingBackups(ROOT);
    if (pend.length) {
      recoverStale(ROOT);
      log('recovered ' + pend.length + ' leftover mutant(s): ' + pend.join(', '));
    }
    log('⚠ --allow-behind: crawling this exact revision even if it is behind origin/main.');
  }

  mkdirSync(OUT, { recursive: true });
  const TARGETS = chooseTargets(argv, lastAttemptMs);

  /* ∅ ONE COUNTER PER ARM OF THE LOOP BELOW, so the tail line and the exit code are read from what
     the run DID rather than from the fact that it reached the end. `crawlExitVerdict` states the
     arithmetic it expects: every target increments exactly one of these, or goes unreached. */
  const OUTCOME = { targets: TARGETS.length, measured: 0, skipped: 0, missing: 0, unmeasured: 0, voided: 0, failed: 0, reaped: 0, stoppedReason: null };
  log('MUTATION CRAWL — measurement only. It never edits source, tests, or git.');
  log(
    'targets: ' + TARGETS.length + ' file(s) · jobs ' + (JOBS == null ? 'auto (mutate.mjs sizes from cores + free memory)' : JOBS) + ' · budget ' + (MAX_MS / 3600000).toFixed(1) + ' h · out ' + OUT
  );
  log('resume: a file with complete:true is skipped. Re-run this exact command to continue.\n');

  /* ── THE BUDGET AND THE DEADLINE, COMPARED AND JOURNALLED, BEFORE ANY WORK ──────────────────────
     Both numbers in the log on every run, so an overrun is visible in `journalctl` rather than only in
     `systemd-analyze` after the fact. On 2026-09-28 the log said nothing about either and the 8 h
     against 5 h was invisible until the unit failed. */
  const DEADLINE_MS = runDeadlineMs();
  const MARGIN_MS = 30 * 60 * 1000;
  log(
    'budget ' +
      (MAX_MS / 3600000).toFixed(1) +
      ' h · deadline ' +
      (DEADLINE_MS > 0
        ? (DEADLINE_MS / 3600000).toFixed(1) + ' h (' + (process.env.INVOCATION_ID ? 'from the unit' : 'from --deadline') + ')'
        : 'UNKNOWN — not run under a unit and no --deadline given, so the two cannot be compared') +
      ' · grace ' +
      CRAWL_GRACE_MS / 1000 +
      ' s'
  );
  const _why = budgetRefusal(MAX_MS, DEADLINE_MS, MARGIN_MS);
  if (_why) {
    log('✕ REFUSING before any work — ' + _why);
    log('  Nothing was swept and nothing was written. A run that cannot finish inside its own deadline');
    log('  does not fail cleanly: it is SIGKILLed mid-mutation and leaves the mutant in the shared root.');
    process.exit(2);
  }

  for (const file of TARGETS) {
    const dest = join(OUT, basename(file) + '.crawl.json');
    const statePath = join(OUT, basename(file) + '.sweep-state.json');
    const readJson = (p) => {
      try {
        return JSON.parse(readFileSync(p, 'utf8'));
      } catch {
        return null;
      }
    };
    const prev = existsSync(dest) ? readJson(dest) : null;
    const plan = crawlPlan({
      hasResult: !!prev,
      result: prev,
      state: existsSync(statePath) ? readJson(statePath) : null,
      now: existsSync(join(ROOT, file)) ? currentIdentity(file) : null
    });
    if (plan.action === 'skip' || plan.action === 'skip-void') {
      log('skip ' + file + ' (' + plan.reason + ')');
      OUTCOME[skipCounter(plan.action)]++;
      continue;
    }
    if (Date.now() - T0 > MAX_MS) {
      log('budget spent — stopping before ' + file);
      OUTCOME.stoppedReason = 'the budget ran out before ' + file;
      break;
    }
    if (!existsSync(join(ROOT, file))) {
      log('skip ' + file + ' (not found)');
      OUTCOME.missing++;
      continue;
    }
    if (!(await waitForQuiet())) {
      log('budget spent while waiting for a quiet box — stopping');
      OUTCOME.stoppedReason = 'the budget ran out while waiting for a quiet box, before ' + file;
      break;
    }

    /* ARCHIVE BEFORE RE-EXAMINING, never overwrite. The previous generation is the before-half of any
       delta, and a re-examination that destroys its own baseline cannot be checked. It comes after the
       budget checks, so a night that stops before this file archives nothing. */
    const again = isResult(prev); // a moved SOURCE replaces a result too, so it is kept the same way
    const kept = archivePlan(readdirSync(OUT), basename(dest), again ? JSON.stringify(prev, null, 2) + '\n' : null, (n) => readFileSync(join(OUT, n), 'utf8'));
    if (kept.write) writeFileSync(join(OUT, kept.write), JSON.stringify(prev, null, 2) + '\n', { flag: 'wx' });
    if (again) {
      log('── ' + file + ' — RE-EXAMINING: ' + plan.reason);
      log('   ' + (kept.write ? 'archived → ' + kept.write : 'already archived') + '; this run writes generation ' + kept.generation);
    }
    log('── ' + file + ' — sweeping (this is the long part)');
    let rec;
    const t = Date.now();
    try {
      rec = await sweep(file);
    } catch (e) {
      writeFileSync(dest, JSON.stringify({ file, complete: false, error: String(e.message).slice(0, 400) }, null, 2) + '\n');
      /* ∅ THE BUDGET REAP AND A THROW ARE DIFFERENT ANSWERS, AND ONE COUNTER CANNOT HOLD BOTH.
         Measured 2026-12-08: `tepna-nightly-triage.service` failed on two consecutive nights, each
         time 5 h after its start under `--max-hours 5`, because the file under sweep at the budget
         landed here and raised `failed`. `crawlExitVerdict` then took the code-1 arm and reported
         `A sweep THREW` over a run in which nothing threw, the nightly script read the code as
         fatal, and the probe, the second opinion, the distill step and the §5 scan never ran.
         The `--status` surface already called the same record INCOMPLETE, so two readers of one
         record disagreed. A reaped sweep decided nothing and the next run resumes it. */
      log(recordSweepFailure(OUTCOME, e));
      continue;
    }
    /* ∅ A SWEEP THAT REFUSED IS NOT A SWEEP WITH NO SURVIVORS, AND IT IS NOT A THROW EITHER.
       `mutate.mjs` answers a file whose own clean baseline is red with an NDJSON row that carries
       `error` + `baselineRefused` and NO counters at all — it selected mutants and tested none, so
       it measured nothing — and it exits 0 on purpose, because `diffVerdict` answers NOT_RUN with
       exit 0 and a refusal must red no PR. `runMutateBounded` therefore RESOLVES, the record parses,
       and only the fields are absent.

       This loop took the LENGTH of that absent list, so the first refusing file did not cost one
       file: it killed the whole crawl, and every target after it went unswept.
       ⚠️ The prose here deliberately does not spell the read as an expression. The WIRING case in
       `selftest` proves the guard sits BEFORE that expression by scanning this region of the source,
       and the first draft of this comment named it verbatim — so `indexOf` found the COMMENT, the
       order read false, and the check failed over a sentence rather than over the code.
       MEASURED 2026-11-29: `tepna-nightly-triage.service` ran from 09:33:39 EST, reached
       `ppgdex-dsp.js` — refused for the red group `measurement · fixture code identity — committed
       PpgDex blocks name the SHIPPED bundle` — and ended `Result=exit-code`,
       `ExecMainStatus=1` at 10:42:55 EST with `TypeError: Cannot read properties of undefined
       (reading 'length')` at this line. The run named 32 targets and skipped none: it measured 5,
       refused on the 6th, and never reached the remaining 26. The log said `crawl FAILED` with no
       per-file record for any of them.

       Record the refusal AS a refusal and keep crawling. The shape is the one `statusReport` already
       excludes (`!j.complete || j.error` → ⚠ INCOMPLETE, not counted) and the one the planner already
       re-sweeps (`!result.complete` → `action: 'sweep'`), so a refusal costs its own file and nothing
       else. It must never be written with `survivors: 0`, which reads as a measured file with nothing
       left to kill. */
    const refusal = sweepRefusal(rec);
    if (refusal) {
      const why = refusal.why;
      writeFileSync(
        dest,
        JSON.stringify(
          {
            file,
            complete: false,
            unmeasured: true,
            baselineRefused: refusal.baselineRefused || undefined,
            baselineRed: refusal.baselineRed.length ? refusal.baselineRed : undefined,
            identity: currentIdentity(file),
            generation: kept.generation,
            generatedAt: new Date(T0).toISOString().slice(0, 10),
            error: why.slice(0, 1200)
          },
          null,
          2
        ) + '\n'
      );
      log('   ⚠ UNMEASURED — the sweep reported no survivor list, so this file measured nothing:');
      log('     ' + why.slice(0, 300));
      log('     recorded as INCOMPLETE, NOT as 0 survivors; the crawl continues with the next file\n');
      OUTCOME.unmeasured++;
      continue;
    }
    log(
      '   killed ' +
        rec.killed +
        '/' +
        (rec.tested - rec.invalid) +
        '  survivors ' +
        rec.survivors.length +
        '  invalid ' +
        rec.invalid +
        '  canary ' +
        rec.canary +
        '  (' +
        Math.round((Date.now() - t) / 60000) +
        ' min)'
    );
    if (rec.canary === 'FAILED') {
      /* A voided sweep is not a smaller result, it is NO result: the harness could not be shown to be
       detecting kills, so nothing downstream of it means anything. Record and move on. */
      writeFileSync(
        dest,
        JSON.stringify({ file, complete: true, voided: true, canary: rec.canary, note: 'canary survived — the harness was not detecting kills; this file measured nothing' }, null, 2) + '\n'
      );
      log('   ⚠ CANARY FAILED — recorded as VOID, not as a low score');
      OUTCOME.voided++;
      continue;
    }
    log('   probing ' + rec.survivors.length + ' survivors for distinguishing inputs…');
    const p = probeFile(file, rec);
    const killable = (p.findings || []).reduce((a, x) => a + (x.killable || 0), 0);
    const unreachable = (p.findings || []).filter((x) => x.status === 'UNREACHABLE').reduce((a, x) => a + x.survivors, 0);
    /* A PROBE THAT COULD NOT RUN IS NOT A RESULT OF ZERO. If the realm failed to load, or nothing was
     probed at all, the file is recorded as PROBE-FAILED with `killable: null` — never as
     "0 killable", which reads as "nothing here is fixable" and is the precise false-equivalence this
     tool exists to prevent. It happened on the very first end-to-end run: `DexClock is not defined`
     killed the realm, and the result file said 0 of 298 as if that were a measurement. */
    const probeFailed = !!p.error || (rec.survivors.length > 0 && p.probed === 0);
    if (probeFailed) log('   ⚠ PROBE FAILED (' + (p.error || 'nothing was probed') + ') — recorded as unmeasured, NOT as zero');
    const tmp = dest + '.tmp';
    writeFileSync(
      tmp,
      JSON.stringify(
        {
          file,
          complete: !probeFailed,
          /* Stamped on the RESULT as well as the sibling: a crawl result separated from its
             `.sweep-state.json` was previously unauditable — it recorded no identity at all, which is
             the smaller sibling of the gap §E4 closes. */
          identity: currentIdentity(file),
          generation: kept.generation,
          probeFailed: probeFailed || undefined,
          probeError: p.error || undefined,
          generatedAt: new Date(T0).toISOString().slice(0, 10),
          killed: rec.killed,
          tested: rec.tested,
          invalid: rec.invalid,
          canary: rec.canary,
          carriedKills: rec.carriedKills ?? null, // kills kept from an earlier suite; null = not recorded
          survivors: rec.survivors.length,
          probed: p.probed,
          killable: probeFailed ? null : killable,
          unreachable: probeFailed ? null : unreachable,
          invalids: rec.invalids || [],
          findings: p.findings
        },
        null,
        2
      ) + '\n'
    );
    renameSync(tmp, dest); // atomic: a half-written result must never look complete
    log(
      probeFailed
        ? '   → UNMEASURED — no killable count reported for a probe that did not run\n'
        : '   → ' + killable + ' KILLABLE of ' + rec.survivors.length + ' survivors (' + unreachable + ' unreachable, not exported)\n'
    );
    OUTCOME.measured++;
  }
  const v = crawlExitVerdict(OUTCOME);
  log(v.tail);
  for (const l of resultLines(resultRows(TARGETS))) log(l);
  if (v.code) process.exitCode = v.code;
}
