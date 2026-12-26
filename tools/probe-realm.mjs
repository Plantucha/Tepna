#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
/* ══════════════════════════════════════════════════════════════════════════════════════════════
 * probe-realm.mjs — the ONE realm and the ONE digest of the probe batteries.
 *
 * Two faults, measured on the GlucoDex battery (board #26962 and #26969):
 *
 *   1. A battery did not repeat its own answers. `genSynthetic` reads `Math.random` and the time
 *      of day, and each battery handed the HOST `Math` and `Date` to its realm. Two runs of the
 *      unchanged source differed, so each mutant of those families looked different and no family
 *      could find an equivalent one. `openRealm` gives the realm a seeded `Math.random` and a
 *      fixed clock; `runFamily` starts the seed again before each family, so a family gives one
 *      answer in a fresh realm (the child of probe-equivalence) and in a shared realm (its parent).
 *      The DSP source does not change.
 *
 *   2. The digest did not see the middle of a long member. A typed array gave its length and its
 *      head; a long list gave head, tail and a sum over FINITE NUMBERS ONLY, so 0, null and NaN
 *      were one value, and two lists of objects were one list. `digest` hashes EVERY member of a
 *      long list and of a typed array, after the same normalisation as a short one.
 *
 *   node tools/probe-realm.mjs --selftest
 *   node tools/probe-realm.mjs --repeat [<src.js> …]   # each family two times, unchanged source
 *
 * `--repeat` exits 0 when each family of each battery repeats, 1 when one does not, and 2 when a
 * battery or its realm could not load (it could not look).
 * ══════════════════════════════════════════════════════════════════════════════════════════════ */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const IS_MAIN = isCliEntry(import.meta.url);

/** The instant each realm reads as "now": 2026-01-15 12:00:00, a made-up value. */
export const FIXED_NOW_MS = Date.UTC(2026, 0, 15, 12, 0, 0);
export const SEED = 0x9e3779b9;
/** A list or a typed array longer than this is given as length, head, tail and a hash of all of it. */
export const LONG = 40;

/* mulberry32 — small, fast, and its whole state is one integer, so a reseed is one assignment. */
function seeded(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.reseed = (s) => {
    a = s >>> 0;
  };
  return next;
}

/** A `Date` whose "now" is fixed. `new FixedDate(x)` is the real `Date` of x; the prototype is shared,
 *  so `instanceof` and each method agree with the Date that the battery itself makes. */
export function fixedDate(RealDate = Date, nowMs = FIXED_NOW_MS) {
  function FixedDate(...a) {
    if (!new.target) return new RealDate(nowMs).toString();
    return a.length ? new RealDate(...a) : new RealDate(nowMs);
  }
  FixedDate.prototype = RealDate.prototype;
  FixedDate.UTC = RealDate.UTC;
  FixedDate.parse = RealDate.parse;
  FixedDate.now = () => nowMs;
  return FixedDate;
}

/** Give `ctx` a seeded `Math.random` and a fixed clock. The host `Math` and `Date` do not change:
 *  the realm gets an object that inherits from `Math`, and a constructor that wraps `Date`. */
export function seedRealm(ctx) {
  const rnd = seeded(SEED);
  /* Each other member is read through the prototype; `E` and its peers are read-only and need no copy. */
  const M = Object.create(Math);
  Object.defineProperty(M, 'random', { value: rnd, writable: true, enumerable: false, configurable: true });
  ctx.Math = M;
  ctx.Date = fixedDate(Date);
  Object.defineProperty(ctx, '__probeReseed', { value: () => rnd.reseed(SEED), enumerable: false, configurable: true });
  return ctx;
}

/** The realm of a battery: its declared globals, `globalThis`, a silent console, the seed and the clock. */
export function openRealm(battery) {
  const ctx = battery && battery.realmGlobals ? battery.realmGlobals() : {};
  ctx.globalThis = ctx;
  if (!ctx.console) ctx.console = { log() {}, warn() {}, error() {} };
  return seedRealm(ctx);
}

/** Run one family from the start of the seed. Each caller of a `probe` goes through here. */
export function runFamily(ctx, fam, subj) {
  if (!ctx || typeof ctx.__probeReseed !== 'function') throw new Error('runFamily: the realm has no seed — open it with openRealm');
  ctx.__probeReseed();
  return fam.probe(subj);
}

const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 24);

/** One number of a digest. From 1 up it keeps six decimals: a stamp in ms has 13 digits, and it must keep
 *  each one. Below 1 it keeps nine significant digits. Six decimals there gave one answer for 3e-7 and 4e-7.
 *  LIMIT: the rounding hides the last bits of a result that is not near zero, such as 0.1 + 0.2. It does not
 *  hide them when a sum cancels: (0.1 + 0.2) - 0.3 and 0.1 + (0.2 - 0.3) differ. A mutant that changes only
 *  the order of such a sum can thus read as different. That is the safe side, because no entry comes from it.
 *  When two answers differ only near zero, look at the two values. */
export function numberKey(x) {
  if (!Number.isFinite(x)) return 'N:' + String(x);
  if (Math.abs(x) < 1) return Number(x.toPrecision(9));
  const r = Math.round(x * 1e6) / 1e6;
  return Number.isFinite(r) ? r : x; // above about 1.8e302 the product overflows, and JSON writes that as null
}

/** The digest of one answer. Each member of a long list and of a typed array is in the hash.
 *  null, NaN, the two infinities, undefined and 0 stay apart. Object keys are sorted. */
export function digest(v) {
  const seen = new WeakSet();
  const norm = (x) => {
    if (typeof x === 'number') return numberKey(x);
    if (x === undefined) return 'U:undefined';
    if (typeof x === 'bigint') return 'B:' + String(x);
    if (typeof x === 'function') return 'F:' + (x.name || '');
    if (x === null || typeof x !== 'object') return x;
    if (seen.has(x)) return '[cyc]';
    seen.add(x);
    const isView = ArrayBuffer.isView(x) && !(x instanceof DataView);
    if (isView || Array.isArray(x)) {
      /* `Array.from` and not `map`: a hole of a sparse list must be a member, not a skipped index. */
      const all = Array.from(x, norm);
      const tag = isView ? 'TA:' + x.constructor.name : 'A';
      if (all.length <= LONG) return isView ? [tag, all] : all;
      return [tag, all.length, all.slice(0, 12), all.slice(-6), hashOf(JSON.stringify(all))];
    }
    if (x instanceof Date) return 'D:' + (Number.isNaN(x.getTime()) ? 'invalid' : x.getTime());
    if (x instanceof Map) return ['MAP', norm([...x.entries()])];
    if (x instanceof Set) return ['SET', norm([...x.values()])];
    const o = {};
    for (const k of Object.keys(x).sort()) o[k] = norm(x[k]);
    return o;
  };
  try {
    const out = JSON.stringify(norm(v));
    return out === undefined ? 'U:' + String(v) : out;
  } catch (e) {
    return 'UNSER:' + String(e && e.message).slice(0, 40);
  }
}

/** Load a battery and its unchanged source into a new seeded realm. Returns { ctx, subj } or { err }. */
export function loadRealm(battery, src, depSrcs) {
  const ctx = openRealm(battery);
  const strip = (t) => t.replace(/^export\s.*$/gm, '');
  try {
    for (const d of depSrcs) vm.runInNewContext(strip(d), ctx, { timeout: 15000 });
  } catch (e) {
    return { err: 'dep: ' + String(e && e.message).slice(0, 60) };
  }
  try {
    vm.runInNewContext(strip(src), ctx, { timeout: 15000 });
  } catch (e) {
    return { err: String(e && e.message).slice(0, 70) };
  }
  try {
    const subj = battery.subject(ctx);
    return subj ? { ctx, subj } : { err: 'battery.subject() returned nothing' };
  } catch (e) {
    return { err: 'subject: ' + String(e && e.message).slice(0, 60) };
  }
}

/** Run each family two times: one time in a shared realm in the declared order, one time each in a
 *  fresh realm. A family repeats when the two answers are equal. A family whose probe throws gives
 *  the text of the throw as its answer, and that text must repeat too. */
export function repeatRows(battery, src, depSrcs, load = loadRealm) {
  const shared = load(battery, src, depSrcs);
  if (shared.err) return { err: shared.err, rows: [] };
  const answer = (realm, fam) => {
    try {
      return JSON.stringify(runFamily(realm.ctx, fam, realm.subj));
    } catch (e) {
      return 'THREW:' + String(e && e.message).slice(0, 80);
    }
  };
  const rows = [];
  for (const fam of battery.families) {
    const a = answer(shared, fam);
    const fresh = load(battery, src, depSrcs);
    if (fresh.err) return { err: fresh.err, rows };
    const b = answer(fresh, fam);
    let cases = null;
    let differ = a === b ? 0 : null;
    if (a !== b) {
      try {
        const A = JSON.parse(a);
        const B = JSON.parse(b);
        if (Array.isArray(A) && Array.isArray(B)) {
          cases = Math.max(A.length, B.length);
          differ = 0;
          for (let i = 0; i < cases; i++) if (JSON.stringify(A[i]) !== JSON.stringify(B[i])) differ++;
        }
      } catch {
        /* a thrown answer is not a list — `differ` stays null, and the row still reads as not repeated */
      }
    }
    rows.push({ name: fam.name, same: a === b, differ, cases });
  }
  return { err: null, rows };
}

export function batteryFiles(root = ROOT) {
  return readdirSync(join(root, 'tools/probe-batteries'))
    .filter((f) => f.endsWith('.mjs'))
    .sort()
    .map((f) => f.replace(/\.mjs$/, '.js'));
}

async function repeatMain(files) {
  let bad = 0;
  let blind = 0;
  let total = 0;
  for (const file of files) {
    let battery;
    let src;
    let deps;
    try {
      battery = await import(pathToFileURL(join(ROOT, 'tools/probe-batteries', file.replace(/\.js$/, '') + '.mjs')).href);
      src = readFileSync(join(ROOT, file), 'utf8');
      deps = (battery.deps || []).map((f) => readFileSync(join(ROOT, f), 'utf8'));
    } catch (e) {
      console.log(`⏱ UNEXAMINED ${file} — ${String(e && e.message).split('\n')[0]}`);
      blind++;
      continue;
    }
    const r = repeatRows(battery, src, deps);
    if (r.err) {
      console.log(`⏱ UNEXAMINED ${file} — the realm did not load: ${r.err}`);
      blind++;
      continue;
    }
    if (!r.rows.length) {
      console.log(`⏱ UNEXAMINED ${file} — the battery has no family`);
      blind++;
      continue;
    }
    const no = r.rows.filter((x) => !x.same);
    total += r.rows.length;
    bad += no.length;
    console.log(`${no.length ? '✗' : '✓'} ${file} — ${r.rows.length - no.length} of ${r.rows.length} families repeat`);
    for (const x of no) console.log(`    ✗ ${x.name}${x.differ === null ? '' : ` — ${x.differ} of ${x.cases} cases differ`}`);
  }
  console.log(`\nprobe-realm --repeat · ${files.length} batteries · ${total} families · ${bad} do not repeat · ${blind} not examined`);
  return blind ? 2 : bad ? 1 : 0;
}

async function selftest() {
  let pass = 0;
  let fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) pass++;
    else {
      fail++;
      console.log(`  ✗ ${name}${detail === undefined ? '' : ' — ' + detail}`);
    }
  };
  const long = (fill) => Array.from({ length: 60 }, (_, i) => fill(i));
  const at30 = (base, v) => long((i) => (i === 30 ? v : base(i)));
  const num = (i) => 100 + i;

  /* ── digest: the middle of a long member ── */
  ok('digest · a long list sees a changed middle value', digest(at30(num, 130)) !== digest(at30(num, 131)));
  ok('digest · 0 and null differ in the middle', digest(at30(num, 0)) !== digest(at30(num, null)));
  ok('digest · 0 and NaN differ in the middle', digest(at30(num, 0)) !== digest(at30(num, Number.NaN)));
  ok('digest · null and NaN differ in the middle', digest(at30(num, null)) !== digest(at30(num, Number.NaN)));
  ok('digest · null and undefined differ in the middle', digest(at30(num, null)) !== digest(at30(num, undefined)));
  ok('digest · NaN and Infinity differ in the middle', digest(at30(num, Number.NaN)) !== digest(at30(num, Infinity)));
  ok('digest · two lists of objects differ in the middle', digest(at30((i) => ({ t: i, flag: false }), { t: 30, flag: true })) !== digest(long((i) => ({ t: i, flag: false }))));
  ok('digest · two lists of strings differ in the middle', digest(at30((i) => 's' + i, 'other')) !== digest(long((i) => 's' + i)));
  ok(
    'digest · a nested long list in a long list of objects is read',
    (() => {
      const mk = (v) => long((i) => ({ i, inner: i === 30 ? at30(num, v) : [] }));
      return digest(mk(1)) !== digest(mk(2));
    })()
  );
  const ta = (v) => {
    const a = new Float64Array(60);
    for (let i = 0; i < 60; i++) a[i] = i === 30 ? v : num(i);
    return a;
  };
  ok('digest · a typed array sees a changed middle value', digest(ta(130)) !== digest(ta(131)));
  ok('digest · a typed array keeps 0 and NaN apart in the middle', digest(ta(0)) !== digest(ta(Number.NaN)));
  ok(
    'digest · a typed array sees its last value',
    (() => {
      const a = ta(130);
      const b = ta(130);
      b[59] = -1;
      return digest(a) !== digest(b);
    })()
  );
  ok('digest · a typed array and a list with equal values differ', digest(new Float64Array([1, 2])) !== digest([1, 2]));
  ok('digest · two typed-array types with equal values differ', digest(new Float64Array(60)) !== digest(new Float32Array(60)));
  ok('digest · 3e-7 and 4e-7 differ, and so do their negatives', digest(3e-7) !== digest(4e-7) && digest(-3e-7) !== digest(-4e-7), digest([3e-7, 4e-7]));
  ok('digest · 3e-7 is not 0, and 3e-7 is not -3e-7', digest(3e-7) !== digest(0) && digest(3e-7) !== digest(-3e-7));
  ok('digest · nine significant digits below 1: the ninth is read, the tenth is not', digest(0.000123456781) !== digest(0.000123456782) && digest(0.0001234567811) === digest(0.0001234567812));
  ok('digest · the last bits of a sum do not matter, below 1 and above', digest(0.1 + 0.2) === digest(0.3) && digest(1.1 + 2.2) === digest(3.3));
  ok('digest · LIMIT: a sum that cancels keeps its last bits, so the order of the sum shows', digest(0.1 + 0.2 - 0.3) !== digest(0.1 + (0.2 - 0.3)));
  ok('digest · the edge is 1: the seventh decimal is read below it, and not above it', digest(0.5000001) !== digest(0.5000002) && digest(1.0000001) === digest(1.0000002));
  ok('digest · from 1 up six decimals are read', digest(1.000001) !== digest(1.000002) && digest(-1.000001) !== digest(-1.000002));
  ok('digest · two stamps that are 1 ms apart differ, also below zero', digest(1767225600000) !== digest(1767225600001) && digest(-1767225600000) !== digest(-1767225600001));
  ok('digest · the largest number is not null', digest([Number.MAX_VALUE]) !== digest([null]), digest([Number.MAX_VALUE]));
  ok('digest · a short list is given in full', digest([1, null, 0]) === '[1,null,0]', digest([1, null, 0]));
  ok('digest · a short list keeps undefined and null apart', digest([undefined]) !== digest([null]));
  ok(
    'digest · a hole of a sparse list is a member',
    (() => {
      const a = long(num);
      const b = long(num);
      delete b[30];
      return digest(a) !== digest(b);
    })()
  );
  ok(
    'digest · the hash is over values, so equal long lists agree',
    (() => {
      const one = digest(long(num));
      const two = digest(long(num));
      return one === two;
    })()
  );
  ok('digest · key order of an object does not matter', digest({ a: 1, b: 2 }) === digest({ b: 2, a: 1 }));
  ok('digest · an undefined answer is a string, and is not the null answer', typeof digest(undefined) === 'string' && digest(undefined) !== digest(null), digest(undefined));
  ok(
    'digest · a cycle does not throw',
    typeof digest(
      (() => {
        const o = {};
        o.o = o;
        return o;
      })()
    ) === 'string'
  );
  ok('digest · two dates differ', digest(new Date(1000)) !== digest(new Date(2000)));
  ok('digest · a Map sees its values', digest(new Map([[1, 2]])) !== digest(new Map([[1, 3]])));
  ok('digest · the tail outside the head is read at member 53', digest(at30(num, 130)) !== digest(long((i) => (i === 53 ? -1 : num(i)))));

  /* ── the realm ── */
  const r1 = seedRealm({});
  const r2 = seedRealm({});
  const draw = (c, n) => Array.from({ length: n }, () => c.Math.random());
  const d1 = draw(r1, 5);
  ok('realm · two realms give the same random values', JSON.stringify(d1) === JSON.stringify(draw(r2, 5)));
  ok('realm · the values are in [0, 1) and are not constant', d1.every((x) => x >= 0 && x < 1) && new Set(d1).size === 5, JSON.stringify(d1));
  const d1b = draw(r1, 5);
  ok('realm · the sequence moves', JSON.stringify(d1) !== JSON.stringify(d1b));
  r1.__probeReseed();
  ok('realm · a reseed starts the sequence again', JSON.stringify(draw(r1, 5)) === JSON.stringify(d1));
  ok('realm · the host Math.random is not the seeded one', Math.random !== r1.Math.random && r1.Math !== Math);
  ok('realm · the other Math members stay', r1.Math.floor(2.7) === 2 && r1.Math.PI === Math.PI && r1.Math.max(1, 3) === 3);
  ok('realm · Date.now is fixed', r1.Date.now() === FIXED_NOW_MS && r2.Date.now() === FIXED_NOW_MS);
  ok('realm · new Date() is the fixed instant', new r1.Date().getTime() === FIXED_NOW_MS);
  ok('realm · new Date(x) is the Date of x', new r1.Date(5000).getTime() === 5000 && new r1.Date(2026, 0, 2).getDate() === 2);
  ok('realm · Date.UTC and Date.parse stay', r1.Date.UTC(2026, 0, 1) === Date.UTC(2026, 0, 1) && r1.Date.parse('2026-01-01T00:00:00Z') === Date.UTC(2026, 0, 1));
  ok('realm · a host Date is an instance of the realm Date', new Date(1) instanceof r1.Date && new r1.Date(1) instanceof Date);
  ok('realm · Date() with no `new` is a string of the fixed instant', r1.Date() === new Date(FIXED_NOW_MS).toString());
  ok('realm · the seed hook is not an enumerable member', !Object.keys(r1).includes('__probeReseed'));
  ok(
    'realm · code in the vm reads the seeded random and the fixed clock',
    (() => {
      const c = openRealm({ realmGlobals: () => ({ Math, Date }) });
      const got = vm.runInNewContext('[Math.random(), Date.now(), new Date().getTime()]', c);
      const want = seedRealm({}).Math.random();
      return got[0] === want && got[1] === FIXED_NOW_MS && got[2] === FIXED_NOW_MS;
    })()
  );
  ok(
    'realm · openRealm gives a console and globalThis',
    (() => {
      const c = openRealm({});
      return c.globalThis === c && typeof c.console.log === 'function';
    })()
  );
  ok(
    'realm · runFamily refuses a realm with no seed',
    (() => {
      try {
        runFamily({}, { probe: () => 1 }, {});
        return false;
      } catch (e) {
        return /no seed/.test(e.message);
      }
    })()
  );
  ok(
    'realm · runFamily gives one answer in a shared realm and in a fresh one',
    (() => {
      const fam = { probe: (s) => [s.r(), s.r()] };
      const mk = () => {
        const c = seedRealm({});
        return { c, s: { r: () => c.Math.random() } };
      };
      const a = mk();
      a.s.r();
      a.s.r();
      a.s.r();
      const b = mk();
      return JSON.stringify(runFamily(a.c, fam, a.s)) === JSON.stringify(runFamily(b.c, fam, b.s));
    })()
  );

  /* ── the repeat test, on a made-up battery ── */
  const SRC_RND = 'globalThis.S = { gen: () => Math.random(), now: () => Date.now(), fix: () => 7 };';
  const fake = (realmGlobals) => ({
    realmGlobals,
    subject: (c) => c.S,
    families: [
      { name: 'gen', probe: (s) => [digest(s.gen()), digest(s.gen())] },
      { name: 'fix', probe: (s) => [digest(s.fix())] },
      { name: 'now', probe: (s) => [digest(s.now())] }
    ]
  });
  const good = repeatRows(
    fake(() => ({ Math, Date })),
    SRC_RND,
    []
  );
  ok('repeat · a battery in the seeded realm repeats each family', good.err === null && good.rows.length === 3 && good.rows.every((x) => x.same), JSON.stringify(good.rows));
  /* The control: the same battery in a realm with NO seed must be found. The loader below is the old
     realm — the host Math and Date — and a clock that moves. */
  let tick = 0;
  const oldLoad = (battery, src) => {
    const ctx = battery.realmGlobals();
    ctx.globalThis = ctx;
    ctx.Date = { now: () => ++tick };
    Object.defineProperty(ctx, '__probeReseed', { value: () => {}, configurable: true });
    vm.runInNewContext(src, ctx);
    return { ctx, subj: battery.subject(ctx) };
  };
  const old = repeatRows(
    fake(() => ({ Math, Date })),
    SRC_RND,
    [],
    oldLoad
  );
  const byName = Object.fromEntries(old.rows.map((x) => [x.name, x]));
  ok(
    'repeat · the control: an unseeded realm does NOT repeat the random family',
    byName.gen && byName.gen.same === false && byName.gen.differ === 2 && byName.gen.cases === 2,
    JSON.stringify(byName.gen)
  );
  ok('repeat · the control: a moving clock does NOT repeat the clock family', byName.now && byName.now.same === false);
  ok('repeat · the control: the fixed family still repeats', byName.fix && byName.fix.same === true);
  ok(
    'repeat · a realm that does not load is an error, not a pass',
    repeatRows(
      fake(() => ({})),
      'throw new Error("no")',
      []
    ).err !== null
  );
  ok('repeat · a battery with no subject is an error', repeatRows({ subject: () => null, families: [] }, '', []).err !== null);
  ok(
    'repeat · a family that throws a moving text does not repeat',
    (() => {
      let n = 0;
      const b = {
        subject: () => ({}),
        families: [
          {
            name: 't',
            probe: () => {
              throw new Error('x' + ++n);
            }
          }
        ]
      };
      const r = repeatRows(b, '', []);
      return r.rows.length === 1 && r.rows[0].same === false && r.rows[0].differ === null;
    })()
  );
  ok(
    'files · each battery of the directory is listed as its source name',
    (() => {
      const f = batteryFiles();
      return f.length >= 8 && f.includes('glucodex-dsp.js') && f.every((x) => x.endsWith('.js'));
    })()
  );

  /* OxyDex and MotionDex keep an own function for a long list. Each must use `numberKey`, so each is asked here. */
  for (const name of ['oxydex-dsp', 'motiondex-dsp']) {
    const own = (await import(pathToFileURL(join(ROOT, 'tools/probe-batteries', name + '.mjs')).href)).s;
    ok('battery ' + name + ' · its own function tells 3e-7 from 4e-7', own(3e-7) !== own(4e-7) && own([3e-7]) !== own([4e-7]), own([3e-7, 4e-7]));
    ok('battery ' + name + ' · its own function still rounds from 1 up', own(1.0000001) === own(1.0000002) && own(1.000001) !== own(1.000002));
  }

  console.log(`probe-realm selftest: ${pass} passed, ${fail} failed`);
  return fail ? 1 : 0;
}

if (IS_MAIN) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest', '--repeat'], positional: true }, { tool: 'probe-realm' });
  if (argv.includes('--selftest')) {
    // No top-level await here, for the reason that stands at `--repeat` below.
    selftest().then(
      (code) => process.exit(code),
      (e) => {
        console.error(e);
        process.exit(1);
      }
    );
  } else if (argv.includes('--repeat')) {
    const named = argv.filter((a) => !a.startsWith('--'));
    /* NOT a top-level await: a battery imports `digest` from this module, and a module that waits at
       its top level for an import of its own importer never settles (node exits 13). */
    repeatMain(named.length ? named : batteryFiles()).then(
      (code) => process.exit(code),
      (e) => {
        console.log(`⏱ UNEXAMINED probe-realm --repeat — ${String(e && e.message).split('\n')[0]}`);
        process.exit(2);
      }
    );
  } else {
    console.error('usage: node tools/probe-realm.mjs --selftest | --repeat [<src.js> …]');
    process.exit(2);
  }
}
