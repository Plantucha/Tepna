#!/usr/bin/env node
/*
 * tools/lomb-share-profile.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * `lombScargle`'s SHARE of a real ECGDex and PpgDex `compute()`, measured on the PRODUCT PATH.
 *
 * WHY THIS TOOL EXISTS, AND WHY IT IS A MEASUREMENT AND NOT AN OPTIMISATION.
 * `briefs/PROFILED-HOTSPOTS-CI-AND-DSP-2026-07-12-BRIEF.md` §1b records a decision of 2026-07-21:
 * **LEAVE `lombScargle` as-is.** It gives three reasons (sharding already took the gate from ~4 m to
 * ~1 m; a bit-identical CPU speedup re-associates floats inside a gated DSP; a non-identical speedup
 * changes published metric values, which needs fixture regeneration and owner sign-off). It then names
 * ONE revisit condition, verbatim: "Revisit only if a browser/`vm.runInThisContext` profile of the real
 * product pipeline (not the vm-realm harness — §0/§3's lesson) shows `lombScargle` is a genuine
 * product-path hotspot worth a metric-moving change."
 *
 * Residue `2026-11-08-lomb-scargle-makes-two-trig-passes-per-bin-and-sample` (#4673) claims 66 % of an
 * 8 h ECG compute and 28 % of an 8 h PPG compute. No tool in `tools/` profiles the product path, so the
 * claim and the 2026-07-21 decision have never met. This tool measures the revisit condition.
 *
 * THE INSTRUMENT. `lombScargle` is a closure-local function declaration, so patching the exported
 * property does NOT intercept the DSP's own calls. This tool rewrites the DECLARATION in memory —
 * never on disk — into a timing wrapper plus the original body under a new name, and refuses
 * (NOT_RUN) when the declaration text is not found exactly once.
 *
 * THREE ARMS per node, each a separate process, interleaved so slow drift hits all three:
 *   main  — `vm.runInThisContext`: the product path, the realm §1b asks about.
 *   vm    — `vm.runInContext` over a fresh context: the harness realm, the CONTROL. §0 of that brief
 *           measured a vm realm inflating tight numeric loops up to 12.3×, and §M1's retraction of a
 *           28 % finding is what that inflation cost. The arm quantifies the inflation here.
 *   clean — the product path with NO transform: the denominator the instrument did not touch, so the
 *           wrapper's own cost is reported rather than assumed.
 *
 * THE CRITERION IS PRE-STATED, and not by this tool: 35 %, which is §1b's own figure for `lombScargle`
 * ("35 % of the pre-shard gate"), carried into its revisit condition. A share at or above it on the
 * product path means the condition is met and the disposition is the owner's, because §1b's reasons 2
 * and 3 make any repair a metric decision. A share below it means the vm-realm figure did not survive
 * the move to the product path, exactly as §0 warns, and §1b's LEAVE stands on its own evidence.
 *
 *   node tools/lomb-share-profile.mjs --json
 *   node tools/lomb-share-profile.mjs --json --write audits/LOMB-SHARE-PROFILE-2026-11-10.json
 *   node tools/lomb-share-profile.mjs --json --only ecg --runs 1
 *   node tools/lomb-share-profile.mjs --selftest
 *
 * THE JUDGE READING (WRITE-ROOT-ADOPTION §6). The share belongs to the two DSP files of the tree this file
 * resolves. A run launched from another worktree timed the detectors of this checkout and published the
 * share for that one. A measured run now refuses with exit 2.
 * `--selftest` judges no tree, and `--child` runs inside the parent that this tool spawned, so both
 * keep their reach.
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { gitCommitOf, populationVerdict, snapshotEntries } from './corpus-scope-core.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';

const TOOL = 'tools/lomb-share-profile.mjs';
let REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const arg = (f, d = null) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);

/* ── PRE-STATED. §1b's own figure, copied from the brief, not chosen after a run. ───────────────── */
export const CRITERION = Object.freeze({
  name: 'lomb_self_share_pct_product_path',
  threshold: 35,
  unit: '%',
  direction: 'gte'
});
export const REALMS = Object.freeze(['main', 'vm', 'clean']);
export const DEFAULT_RUNS = 3;

/* The claimed shares are the residue row's, recorded here so the result is read against the claim. */
export const NODES = Object.freeze({
  ecg: Object.freeze({
    global: 'ECGDSP',
    dsp: 'ecgdex-dsp.js',
    decl: '  function lombScargle(nn, times, nf) {',
    params: 'nn, times, nf',
    files: Object.freeze(['clock.js', 'kernel-constants.js', 'ecgdex-dsp.js']),
    night: 'Polar_H10_02849638_20260611_210411_ECG.txt',
    claimPct: 66
  }),
  ppg: Object.freeze({
    global: 'PPGDSP',
    dsp: 'ppgdex-dsp.js',
    decl: '  function lombScargle(tt, nn) {',
    params: 'tt, nn',
    files: Object.freeze(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-registry.js', 'ppgdex-morph.js', 'ppgdex-dsp.js']),
    night: 'Polar_Sense_0C301E3F_20260611_210416_PPG.txt',
    claimPct: 28
  })
});

/* ── PURE: the source transform. Planted by --selftest, including both refusal arities. ─────────── */
export function wrapSource(src, decl, params) {
  const found = String(src).split(decl).length - 1;
  if (found !== 1) return { ok: false, found, text: null };
  const wrapper =
    `  function lombScargle(${params}) { var __t0 = __lsNow(); try { return __lsInner(${params}); }` +
    ` finally { __lsAcc += __lsNow() - __t0; __lsCalls++; } }\n` +
    `  function __lsInner(${params}) {`;
  return { ok: true, found, text: String(src).replace(decl, wrapper) };
}

/* ── PURE: the statistic and the decision. Planted by --selftest. ───────────────────────────────── */
export function median(xs) {
  const a = xs
    .filter(Number.isFinite)
    .slice()
    .sort((p, q) => p - q);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** The within-arm spread: max − min, null below two runs. It is the resolution, never a claim. */
export function spread(xs) {
  const a = xs.filter(Number.isFinite);
  if (a.length < 2) return null;
  return +(Math.max(...a) - Math.min(...a)).toFixed(2);
}

export function sharePct(lombMs, totalMs) {
  if (!Number.isFinite(lombMs) || !Number.isFinite(totalMs) || totalMs <= 0) return null;
  return +((lombMs / totalMs) * 100).toFixed(2);
}

/** rows: [{ node, realm, totalMs, lombMs, lombCalls, peakRssMB }] → medians per node and realm. */
export function summarise(rows) {
  const out = {};
  for (const node of Object.keys(NODES)) {
    const per = {};
    for (const realm of REALMS) {
      const r = rows.filter((x) => x.node === node && x.realm === realm);
      if (!r.length) continue;
      const totalMs = median(r.map((x) => x.totalMs));
      const lombMs = realm === 'clean' ? null : median(r.map((x) => x.lombMs));
      const perRunShares = r.map((x) => sharePct(x.lombMs, x.totalMs)).filter((x) => x != null);
      per[realm] = {
        runs: r.length,
        totalMs: totalMs == null ? null : +totalMs.toFixed(1),
        lombMs: lombMs == null ? null : +lombMs.toFixed(1),
        lombCalls: realm === 'clean' ? null : median(r.map((x) => x.lombCalls)),
        peakRssMB: median(r.map((x) => x.peakRssMB)),
        /* Shrike report 893 F2: the headline is the median of the per-run shares, so it and the
           spread below describe one estimand. A ratio of the two medians can fall outside every run. */
        sharePct: realm === 'clean' || median(perRunShares) == null ? null : +median(perRunShares).toFixed(2),
        /* The SPREAD is this instrument's own resolution. A delta no larger than it is unresolved,
           so the overhead leg below reports the number and says whether the run could see it. */
        spreadMs: spread(r.map((x) => x.totalMs)),
        sharePctSpread: perRunShares.length > 1 ? spread(perRunShares) : null,
        /* ∅ 467.3 — the transforms the arm's share actually rests on, and the refusals beside them. */
        spectraMeasured: median(r.map((x) => (x.spectrum ? x.spectrum.measured : null))),
        spectraRefused: median(r.map((x) => (x.spectrum ? x.spectrum.refused : null))),
        spectrumReasons: [...new Set(r.flatMap((x) => (x.spectrum ? Object.keys(x.spectrum.reasons) : [])))],
        specWindows: median(r.map((x) => (x.spectrum ? x.spectrum.windows : null))),
        specRefusedWindows: median(r.map((x) => (x.spectrum ? x.spectrum.refusedWindows : null)))
      };
    }
    if (Object.keys(per).length) out[node] = per;
  }
  return out;
}

/**
 * PURE. The cross-realm equality control. One digest per node is agreement; two is a split.
 *
 * The control REFUSES rather than reports: two digests for one node mean the wrapper moved that
 * node's own numbers, so every share the run measured is a share of a different computation.
 *
 * @param {Array<{node: string, digest: string}>} rows the completed arms
 * @param {string[]} keys the nodes this run asked for
 * @returns {{digests: Record<string, string[]>, digestSplit: string[]}}
 */
export function digestControl(rows, keys) {
  const digests = {};
  const digestSplit = [];
  for (const k of keys) {
    const set = new Set(rows.filter((x) => x.node === k).map((x) => x.digest));
    if (set.size) digests[k] = [...set];
    if (set.size > 1) digestSplit.push(`${k}: ${[...set].join(' vs ')}`);
  }
  return { digests, digestSplit };
}

/** The verdict fields. `meds` from summarise(); `pop` the child-run population. */
export function decide(meds, pop) {
  const nodes = {};
  for (const [k, per] of Object.entries(meds)) {
    const main = per.main || null;
    const vmArm = per.vm || null;
    const clean = per.clean || null;
    nodes[k] = {
      night: NODES[k].night,
      claimedPct: NODES[k].claimPct,
      productPathSharePct: main ? main.sharePct : null,
      vmRealmSharePct: vmArm ? vmArm.sharePct : null,
      lombCalls: main ? main.lombCalls : null,
      productPathTotalMs: main ? main.totalMs : null,
      cleanTotalMs: clean ? clean.totalMs : null,
      vmRealmTotalMs: vmArm ? vmArm.totalMs : null,
      realmInflation: vmArm && main && main.totalMs > 0 ? +(vmArm.totalMs / main.totalMs).toFixed(2) : null,
      instrumentOverheadPct: clean && main && clean.totalMs > 0 ? +(((main.totalMs - clean.totalMs) / clean.totalMs) * 100).toFixed(2) : null,
      instrumentOverheadMs: clean && main ? +(main.totalMs - clean.totalMs).toFixed(1) : null,
      /* A wrapper cost smaller than the arms' own spread is UNRESOLVED, not absent (§∅). */
      instrumentOverheadResolved: clean && main && clean.spreadMs != null && main.spreadMs != null ? Math.abs(main.totalMs - clean.totalMs) > Math.max(main.spreadMs, clean.spreadMs) : null,
      productPathRuns: main ? main.runs : null,
      productPathSpectraMeasured: main ? main.spectraMeasured : null,
      productPathSpectraRefused: main ? main.spectraRefused : null,
      productPathSpectrumReasons: main ? main.spectrumReasons : null,
      productPathSpecWindows: main ? main.specWindows : null,
      productPathSpecRefusedWindows: main ? main.specRefusedWindows : null,
      productPathSharePctSpread: main ? main.sharePctSpread : null,
      productPathSpreadMs: main ? main.spreadMs : null,
      peakRssMB: main ? main.peakRssMB : null
    };
  }
  const ecg = nodes.ecg ? nodes.ecg.productPathSharePct : null;
  if (pop.checked === 0) {
    return {
      status: 'NOT_RUN',
      reason: pop.reason || 'no product-path arm completed, so the revisit condition was not examined on either node',
      result: null
    };
  }
  /* ∅ 467.2 — THE REASON NAMES WHAT WAS ABSENT. With `--only ppg` the PPG arms complete and the rows
     are there, so "no product-path arm completed" was false on a run that measured what it was asked
     to measure. A run that examined something and still cannot decide is UNKNOWN, and UNKNOWN keeps
     the result it did measure (verdict.js: only NOT_RUN owes a null one). */
  if (ecg == null) {
    const examined = Object.keys(nodes).join(' and ') || 'no node';
    return {
      status: 'UNKNOWN',
      reason: pop.reason || `the run profiled ${examined}, and the revisit condition is pre-stated on the ECG node's product path, which carries no share here`,
      result: { nodes, criterion: CRITERION }
    };
  }
  /* ∅ 467.3 — a share over a transform that produced nothing decides nothing. `lombCalls` was
     published here and never read, so a refused spectrum reached the criterion as a cheap hotspot. */
  const em = nodes.ecg;
  const noTransform = em.lombCalls === 0 || (em.productPathSpectraMeasured != null && em.productPathSpectraMeasured === 0);
  if (noTransform) {
    const why =
      em.lombCalls === 0
        ? 'the ECG product path called lombScargle 0 times'
        : `every spectral block of the ECG product path refused (${(em.productPathSpectrumReasons || []).join('; ') || 'no reason given'})`;
    return {
      status: 'UNKNOWN',
      reason: `${why}, so the ${ecg} % share is the cost of a transform that produced no band, and it cannot decide the revisit condition`,
      result: { nodes, criterion: CRITERION }
    };
  }
  /* Shrike report 893 F1: the spread is this instrument's resolution (above), so a share within one
     spread of the bar is unresolved, never a PASS or a SHORTFALL by a hair. */
  const res = em.productPathSharePctSpread;
  if (Number.isFinite(res) && Math.abs(ecg - CRITERION.threshold) <= res) {
    return {
      status: 'UNKNOWN',
      reason: `the ${ecg} % share sits within its own ${res} pp run spread of the ${CRITERION.threshold} % bar, so the run cannot resolve the revisit condition`,
      result: { nodes, criterion: CRITERION }
    };
  }
  const met = ecg >= CRITERION.threshold;
  return {
    status: met ? 'PASS' : 'SHORTFALL',
    reason: met ? null : `lombScargle is ${ecg} % of an ECGDex product-path compute, below the 35 % §1b pre-stated, so the revisit condition is not met and §1b's LEAVE stands`,
    result: { nodes, criterion: CRITERION }
  };
}

/* ── The corpus. $DEX_UPLOADS ALONE, else the canonical corpus root then this checkout
   (docs/CORPUS-LOCATIONS.md). A worktree holds no recordings, so a search that finds nothing REFUSES
   and names where it looked.

   AN EXPLICIT OVERRIDE IS EXCLUSIVE, exactly as `resolveCorpus` reads it
   (`tools/regen-goldens-core.mjs`). This function used to push the override and then APPEND both
   canonical roots, while `findNight` below returns the first root that HITS rather than the first
   that exists. So an empty override never emptied the corpus: a probe that believed it had isolated
   this tool still read the live recordings, and every empty-root control over this tool was unsound
   (row `2026-11-19-the-empty-corpus-control-cannot-isolate-the-lomb-profile`). Of the 24 tools that
   name `DEX_UPLOADS`, this was the only one that appended a live root after it. */
export function corpusRoots() {
  if (process.env.DEX_UPLOADS) return [path.resolve(process.env.DEX_UPLOADS)];
  const r = ['/srv/data/tepna-corpus/uploads', path.join(REPO, 'uploads')];
  return r.filter((p, i) => r.indexOf(p) === i);
}

export function findNight(base, roots = corpusRoots()) {
  for (const root of roots) {
    const direct = path.join(root, base);
    if (fs.existsSync(direct)) return direct;
    let kids = [];
    try {
      kids = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of kids) {
      if (!d.isDirectory() && !d.isSymbolicLink()) continue;
      const p = path.join(root, d.name, base);
      try {
        if (fs.existsSync(p)) return p;
      } catch {
        /* an unreadable subtree is not a hit */
      }
    }
  }
  return null;
}

/* ── THE POPULATION IS MEASURED, NOT ASSUMED. `findNight` enumerates a corpus root and one
   subdirectory level, so this tool is a corpus enumerator and owes a population verdict: the
   capture set it searched can move while the profile runs (the corpus re-tier service rewrites it
   daily), and a share quoted over a night set nobody re-read describes neither set. The lister IS
   the rule, and it carries a name so the snapshot can publish which rule chose its members. */
export function listCaptureFiles(root) {
  const out = [];
  const capture = (name) => /\.(?:txt|csv|edf)$/i.test(name);
  let kids = [];
  try {
    kids = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    throw new Error('ENOENT');
  }
  for (const d of kids) {
    if (d.isFile() && capture(d.name)) out.push(d.name);
    if (!d.isDirectory() && !d.isSymbolicLink()) continue;
    let inner = [];
    try {
      inner = fs.readdirSync(path.join(root, d.name));
    } catch {
      continue;
    }
    for (const f of inner) if (capture(f)) out.push(`${d.name}/${f}`);
  }
  return out;
}

/* The root the nights actually came from, so the snapshot walks the tree the run read rather than
   the first candidate on the list. With no night resolved there is nothing to match, and the first
   candidate is what `findNight` looked at first. */
export function resolvedRootOf(nightPaths, roots = corpusRoots()) {
  for (const p of nightPaths) {
    const hit = roots.find((r) => String(p).startsWith(r + path.sep));
    if (hit) return hit;
  }
  return roots[0] || null;
}

/* ── The child: ONE (node, realm) run in its own process, so peak RSS and the JIT are its own. ─── */
export function realmShim(g) {
  const noop = () => {};
  /* The product-path arm shims the REAL global, where `navigator` is getter-only, so every property
     goes through one setter that falls back to defineProperty and leaves a usable value in place. */
  const set = (k, v) => {
    if (g[k] != null && (k === 'navigator' || k === 'console')) return;
    try {
      g[k] = v;
      if (g[k] === v) return;
    } catch {
      /* fall through to defineProperty */
    }
    try {
      Object.defineProperty(g, k, { value: v, writable: true, configurable: true });
    } catch {
      /* a frozen global property is the realm's, not ours to replace */
    }
  };
  set('window', g);
  set('self', g);
  if (g !== globalThis) set('globalThis', g);
  set('console', console);
  set('setTimeout', setTimeout);
  set('clearTimeout', clearTimeout);
  set('addEventListener', noop);
  set('removeEventListener', noop);
  set('document', {
    createElement: () => ({ style: {}, getContext: () => null, appendChild: noop }),
    getElementById: () => null,
    addEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    head: { appendChild: noop },
    body: {
      appendChild: noop,
      dataset: {},
      style: {},
      setAttribute: noop,
      classList: { add: noop, remove: noop, toggle: noop, contains: () => false }
    },
    documentElement: { outerHTML: '' }
  });
  set('navigator', { userAgent: 'v' });
  set('localStorage', { getItem: () => null, setItem: noop, removeItem: noop });
  set('__lsNow', () => Number(process.hrtime.bigint()) / 1e6);
  g.__lsAcc = 0;
  g.__lsCalls = 0;
  return g;
}

/* ∅ 467.3 — A TIMED CALL IS NOT A MEASURED TRANSFORM. `lombScargle` refuses under 12 accepted
   intervals and returns null bands, and a long record with no scored window refuses too. The wrapper
   still times that refusal and still counts the call, so `lombMs` became a few hundredths of a percent
   of the compute and the share published a hotspot figure over a transform that produced nothing.
   The census reads the export's own spectral blocks, which already name their refusal, so the decision
   below can tell a cheap transform from one that never ran. */
export function spectrumCensus(out) {
  const blocks = [];
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 6) return;
    if (!Array.isArray(o) && typeof o.method === 'string' && /lomb/i.test(o.method)) blocks.push(o);
    for (const v of Array.isArray(o) ? o : Object.values(o)) if (v && typeof v === 'object') walk(v, depth + 1);
  };
  walk(out, 0);
  let measured = 0;
  let refused = 0;
  const reasons = {};
  let windows = null;
  let refusedWindows = null;
  for (const b of blocks) {
    if (Number.isFinite(b.totalPower)) measured++;
    else {
      refused++;
      const k = typeof b.bandsAbsentReason === 'string' && b.bandsAbsentReason ? b.bandsAbsentReason : 'no reason given';
      reasons[k] = (reasons[k] || 0) + 1; // absence-ok: a tally seeded at zero for a reason not yet counted, never a measured value
    }
    if (Number.isFinite(b.windows)) windows = (windows == null ? 0 : windows) + b.windows;
    if (Number.isFinite(b.refusedWindows)) refusedWindows = (refusedWindows == null ? 0 : refusedWindows) + b.refusedWindows;
  }
  return { blocks: blocks.length, measured, refused, reasons, windows, refusedWindows };
}

/** A small, cheap cross-realm equality read: the top-level finite numbers of the output. */
export function scalarDigest(out) {
  const pick = [];
  const walk = (o, prefix, depth) => {
    if (!o || typeof o !== 'object' || depth > 1) return;
    for (const k of Object.keys(o).sort().slice(0, 40)) {
      const v = o[k];
      if (typeof v === 'number' && Number.isFinite(v)) pick.push(`${prefix}${k}=${v.toFixed(6)}`);
      else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, `${prefix}${k}.`, depth + 1);
    }
  };
  walk(out, '', 0);
  const text = pick.join('|');
  return {
    n: pick.length,
    sha: req('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 12)
  };
}

function childRun(key, realm, nightPath) {
  const node = NODES[key];
  const { classicify } = req(path.join(REPO, 'tools/build-core.js'));
  const transform = realm !== 'clean';
  let ctx;
  let run;
  if (realm === 'vm') {
    ctx = vm.createContext(realmShim({}));
    run = (code, filename) => vm.runInContext(code, ctx, { filename });
  } else {
    ctx = realmShim(globalThis);
    run = (code, filename) => vm.runInThisContext(code, { filename });
  }
  let found = null;
  for (const f of node.files) {
    let src = classicify(fs.readFileSync(path.join(REPO, f), 'utf8'));
    if (transform && f === node.dsp) {
      const w = wrapSource(src, node.decl, node.params);
      found = w.found;
      if (!w.ok) {
        process.stdout.write(`LOMB_JSON ${JSON.stringify({ node: key, realm, refused: `declaration found ${w.found} times, not once`, declFound: w.found })}\n`);
        return;
      }
      src = w.text;
    }
    run(src, f);
  }
  const text = fs.readFileSync(nightPath, 'utf8');
  const DSP = ctx[node.global];
  if (!DSP || typeof DSP.compute !== 'function') {
    process.stdout.write(`LOMB_JSON ${JSON.stringify({ node: key, realm, refused: `${node.global}.compute is not a function in the ${realm} realm` })}\n`);
    return;
  }
  const t0 = Number(process.hrtime.bigint()) / 1e6;
  const out = DSP.compute(text);
  const totalMs = Number(process.hrtime.bigint()) / 1e6 - t0;
  const dig = scalarDigest(out);
  process.stdout.write(
    `LOMB_JSON ${JSON.stringify({
      node: key,
      realm,
      totalMs: +totalMs.toFixed(1),
      lombMs: transform ? +ctx.__lsAcc.toFixed(1) : null,
      lombCalls: transform ? ctx.__lsCalls : null,
      declFound: found,
      peakRssMB: +(process.resourceUsage().maxRSS / 1024).toFixed(1),
      scalars: dig.n,
      digest: dig.sha,
      spectrum: spectrumCensus(out),
      bytes: fs.statSync(nightPath).size
    })}\n`
  );
}

/* ── The parent: interleave the arms, median the runs, emit ONE tepna.verdict/1. ────────────────── */
function spawnChild(key, realm, nightPath) {
  const out = execFileSync(process.execPath, ['--max-old-space-size=6144', path.join(REPO, TOOL), '--child', key, '--realm', realm, '--night', nightPath], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const line = out.split('\n').find((l) => l.startsWith('LOMB_JSON '));
  if (!line) throw new Error('the child printed no LOMB_JSON line');
  return JSON.parse(line.slice('LOMB_JSON '.length));
}

function main() {
  /* The verdict judges the checkout of the run, so a run from another checkout refuses here. */
  REPO = judgeRootOrDie(import.meta.url);
  const Verdict = req('../verdict.js');
  const runs = Math.max(1, Number(arg('--runs', DEFAULT_RUNS)) || DEFAULT_RUNS);
  const only = arg('--only', null);
  const keys = only ? [only] : Object.keys(NODES);
  /* A null commit owes a reason of its own (verdict.js: `producedBy.commit is null without
     producedBy.commitReason`). A bare catch returned null and the run then exited 2 on its own
     object, so the read goes through the shared one that names why. */
  const head = gitCommitOf(REPO);
  const commit = head.commit;
  const commitReason = head.reason;

  const nights = {};
  const missing = [];
  for (const k of keys) {
    if (!NODES[k]) {
      console.error(`${TOOL}: --only ${k} is not a node (${Object.keys(NODES).join(', ')})`);
      process.exit(2);
    }
    const p = findNight(NODES[k].night);
    if (p) nights[k] = p;
    else missing.push(`${k}: ${NODES[k].night}`);
  }

  const popRoot = resolvedRootOf(Object.values(nights));
  const popBefore = snapshotEntries(popRoot, { list: listCaptureFiles, unit: 'records' });

  const eligible = keys.length * REALMS.length * runs;
  const rows = [];
  const refusals = [];
  for (let r = 0; r < runs; r++) {
    for (const realm of REALMS) {
      for (const k of keys) {
        if (!nights[k]) continue;
        let got;
        try {
          got = spawnChild(k, realm, nights[k]);
        } catch (e) {
          refusals.push(`${k}/${realm}/run${r + 1}: ${String(e.message || e).slice(0, 160)}`);
          continue;
        }
        if (got.refused) refusals.push(`${k}/${realm}/run${r + 1}: ${got.refused}`);
        else rows.push(got);
      }
    }
  }

  const pop = {
    checked: rows.length,
    eligible,
    excluded: eligible - rows.length,
    reason: missing.length ? `the corpus holds no ${missing.join(' and ')} — searched ${corpusRoots().join(', ')}` : null
  };
  const corpusPopulation = populationVerdict(popBefore, snapshotEntries(popRoot, { list: listCaptureFiles, unit: 'records' }), { tool: TOOL, evidence: [TOOL] });
  const d = decide(summarise(rows), pop);
  const { digests, digestSplit } = digestControl(rows, keys);
  /* A node whose digests split did not compute one thing, so no share of it decides anything. */
  const split = digestSplit.length
    ? {
        status: 'UNKNOWN',
        reason: `the transformed and clean arms produced different output digests (${digestSplit.join('; ')}), so the arms did not compute the same thing and no share of them decides the revisit condition`
      }
    : null;
  const v = Verdict.make({
    gate: 'lomb-share-profile',
    status: split ? split.status : d.status,
    scope: 'internal',
    population: { checked: pop.checked, eligible: pop.eligible, excluded: pop.excluded },
    criterion: {
      ...CRITERION,
      preStated:
        "35 % is briefs/PROFILED-HOTSPOTS-CI-AND-DSP-2026-07-12-BRIEF.md §1b's own figure for lombScargle, carried into its revisit condition; the residue row #4673 claims 66 % (ECG) and 28 % (PPG). No threshold here comes from this run."
    },
    /* NOT_RUN carries `result: null` (verdict.js): nothing was examined, so the run wrapper has nothing to report. */
    result:
      (split ? split.status : d.status) === 'NOT_RUN'
        ? null
        : {
            ...d.result,
            runs,
            realms: [...REALMS],
            outputDigests: digests,
            outputDigestSplit: digestSplit.length ? digestSplit : null,
            corpusPopulation,
            refusals,
            note: "the `clean` arm carries no transform, so `instrumentOverheadPct` is the wrapper's own measured cost rather than an assumption; the `vm` arm is §0's inflation control"
          },
    evidence: [TOOL, 'briefs/PROFILED-HOTSPOTS-CI-AND-DSP-2026-07-12-BRIEF.md', 'ecgdex-dsp.js', 'ppgdex-dsp.js'],
    reason: split ? split.reason : d.reason,
    producedBy: commit == null ? { tool: TOOL, commit: null, commitReason } : { tool: TOOL, commit }
  });
  /* `validate` answers `{ ok, errors, checked }`, so a `.length` read of it is always `undefined`
     and the guard below only fires when written on `ok`. */
  const ck = Verdict.validate(v);
  if (!ck.ok) {
    console.error(`${TOOL}: the verdict is invalid — ${ck.errors.join('; ')}`);
    process.exit(2);
  }
  const text = `${JSON.stringify(v, null, 1)}\n`;
  const w = arg('--write', null);
  /* The write belongs to the checkout the caller stands in, which a worktree makes a different tree
     from this tool's own. `writeRootOrDie` refuses on a disagreement and names both. */
  if (w) fs.writeFileSync(path.join(writeRootOrDie(import.meta.url), w), text);
  if (has('--json') || w) process.stdout.write(text);
  if (!has('--json')) {
    for (const [k, n] of Object.entries(d.result ? d.result.nodes : {})) {
      /* ∅ 467.2 — the share is a median over `runs` of ONE night per node, and its own spread is in
         the same object. The human line published neither, so "18 examined" was the only figure a
         reader saw for a share measured on two recordings. */
      console.error(
        `${k}: product path ${n.productPathSharePct} % (claimed ${n.claimedPct} %) · vm realm ${n.vmRealmSharePct} % · realm inflation ${n.realmInflation}× · ${n.lombCalls} calls · ${n.productPathTotalMs} ms`
      );
      console.error(
        `  over ${n.productPathRuns == null ? 'n/a' : n.productPathRuns} run(s) of 1 night (${n.night}) · share spread ${n.productPathSharePctSpread == null ? 'n/a (one run)' : `${n.productPathSharePctSpread} pp`}` +
          ` · spectra ${n.productPathSpectraMeasured == null ? 'n/a' : n.productPathSpectraMeasured} measured, ${n.productPathSpectraRefused == null ? 'n/a' : n.productPathSpectraRefused} refused` +
          (n.productPathSpectrumReasons && n.productPathSpectrumReasons.length ? ` (${n.productPathSpectrumReasons.join('; ')})` : '')
      );
    }
    console.error(
      `corpus population: ${corpusPopulation.status} — ${corpusPopulation.population.checked} record(s) of ${corpusPopulation.population.eligible} under ${popRoot}` +
        (corpusPopulation.reason ? `\n  ${corpusPopulation.reason}` : '')
    );
    console.error(`${v.status}${v.reason ? ` — ${v.reason}` : ''}`);
  }
  process.exit(v.status === 'PASS' || v.status === 'SHORTFALL' ? 0 : 1);
}

/* ── Selftest. Every assertion is counted by the helper; the number is never typed. ─────────────── */
function selftest() {
  let n = 0;
  const fails = [];
  const ok = (what, cond, got) => {
    n++;
    if (!cond) fails.push(`${what} — got ${got}`);
  };
  const ecgSrc = fs.readFileSync(path.join(REPO, NODES.ecg.dsp), 'utf8');
  const ppgSrc = fs.readFileSync(path.join(REPO, NODES.ppg.dsp), 'utf8');

  const we = wrapSource(ecgSrc, NODES.ecg.decl, NODES.ecg.params);
  ok('the ECGDex declaration is found exactly once', we.ok && we.found === 1, we.found);
  const wp = wrapSource(ppgSrc, NODES.ppg.decl, NODES.ppg.params);
  ok('the PpgDex declaration is found exactly once', wp.ok && wp.found === 1, wp.found);
  ok('the PpgDex declaration does not appear in the ECGDex source, so the two transforms cannot cross-apply', ecgSrc.split(NODES.ppg.decl).length - 1 === 0, ecgSrc.split(NODES.ppg.decl).length - 1);
  ok('the wrapper keeps the original body under a new name', we.text.includes('function __lsInner(nn, times, nf) {'), 'absent');

  const none = wrapSource('function other() {}', NODES.ecg.decl, NODES.ecg.params);
  ok('an absent declaration refuses', !none.ok && none.found === 0, `${none.ok}/${none.found}`);
  const twice = wrapSource(`${NODES.ecg.decl}\n${NODES.ecg.decl}\n`, NODES.ecg.decl, NODES.ecg.params);
  ok('two declarations refuse', !twice.ok && twice.found === 2, `${twice.ok}/${twice.found}`);

  /* The wrapper preserves the return value and accumulates — planted in a realm, not reasoned about. */
  const plant = `  function lombScargle(nn, times, nf) {\n    return [nn + times, nf === undefined ? 'undef' : nf];\n  }\n  globalThis.__out2 = lombScargle(2, 3);\n  globalThis.__out3 = lombScargle(2, 3, 9);\n`;
  const wrapped = wrapSource(plant, NODES.ecg.decl, NODES.ecg.params);
  const sand = realmShim({});
  vm.runInNewContext(wrapped.text, sand);
  ok('the wrapped call returns what the body returns', JSON.stringify(sand.__out2) === '[5,"undef"]', JSON.stringify(sand.__out2));
  ok('a third argument passes through the wrapper', JSON.stringify(sand.__out3) === '[5,9]', JSON.stringify(sand.__out3));
  ok('the wrapper counts every call', sand.__lsCalls === 2, sand.__lsCalls);
  ok('the accumulator is a finite, non-negative duration', Number.isFinite(sand.__lsAcc) && sand.__lsAcc >= 0, sand.__lsAcc);

  ok('median of an even-length set', median([4, 1, 3, 2]) === 2.5, median([4, 1, 3, 2]));
  ok('median of an empty set is null, never 0', median([]) === null, median([]));
  ok('a share needs a positive denominator', sharePct(5, 0) === null, sharePct(5, 0));
  ok('a share is a percentage of the total', sharePct(33, 100) === 33, sharePct(33, 100));

  const rows = [
    { node: 'ecg', realm: 'main', totalMs: 1000, lombMs: 660, lombCalls: 300, peakRssMB: 900, digest: 'a' },
    { node: 'ecg', realm: 'main', totalMs: 1040, lombMs: 686, lombCalls: 300, peakRssMB: 900, digest: 'a' },
    { node: 'ecg', realm: 'vm', totalMs: 3000, lombMs: 2400, lombCalls: 300, peakRssMB: 900, digest: 'a' },
    { node: 'ecg', realm: 'clean', totalMs: 990, lombMs: null, lombCalls: null, peakRssMB: 900, digest: 'a' },
    { node: 'ecg', realm: 'clean', totalMs: 1030, lombMs: null, lombCalls: null, peakRssMB: 900, digest: 'a' }
  ];
  const meds = summarise(rows);
  /* Shrike report 893 F2: three runs of unequal cost. The runs read 10, 50 and 20 %; the ratio of medians reads 30 %. */
  const uneven = summarise([
    { node: 'ecg', realm: 'main', totalMs: 100, lombMs: 10, lombCalls: 1, peakRssMB: 1, digest: 'a' },
    { node: 'ecg', realm: 'main', totalMs: 200, lombMs: 100, lombCalls: 1, peakRssMB: 1, digest: 'a' },
    { node: 'ecg', realm: 'main', totalMs: 300, lombMs: 60, lombCalls: 1, peakRssMB: 1, digest: 'a' }
  ]).ecg.main;
  ok('the headline share is the median run, inside the range its spread describes', uneven.sharePct === 20 && uneven.sharePctSpread === 40, JSON.stringify([uneven.sharePct, uneven.sharePctSpread]));
  /* Shrike report 893 F1: a share within its own spread of the bar is unresolved, either side. */
  const near = (a, b) =>
    decide(
      summarise([
        { node: 'ecg', realm: 'main', totalMs: 1000, lombMs: a, lombCalls: 300, peakRssMB: 1, digest: 'a' },
        { node: 'ecg', realm: 'main', totalMs: 1000, lombMs: b, lombCalls: 300, peakRssMB: 1, digest: 'a' }
      ]),
      { checked: 2, eligible: 2, excluded: 0 }
    );
  const below = near(336, 356);
  ok('a share just below the bar inside its 2 pp spread is UNKNOWN, never a SHORTFALL', below.status === 'UNKNOWN' && /2 pp run spread/.test(below.reason), `${below.status} ${below.reason}`);
  ok('a share just above the bar inside its spread is UNKNOWN, never a PASS', near(344, 364).status === 'UNKNOWN', near(344, 364).status);
  ok(
    'CONTROL · a share clear of the bar by more than its spread still decides',
    near(300, 310).status === 'SHORTFALL' && near(400, 410).status === 'PASS',
    `${near(300, 310).status}/${near(400, 410).status}`
  );
  ok('the product-path share is the main arm', meds.ecg.main.sharePct === 65.98, meds.ecg.main.sharePct);
  ok('the clean arm carries no share, because it carries no instrument', meds.ecg.clean.sharePct === null, meds.ecg.clean.sharePct);
  const hot = decide(meds, { checked: 3, eligible: 3, excluded: 0 });
  ok('a share at or above the pre-stated 35 % meets the revisit condition', hot.status === 'PASS', hot.status);
  ok('the realm inflation is reported beside the share', hot.result.nodes.ecg.realmInflation === 2.94, hot.result.nodes.ecg.realmInflation);
  ok("the wrapper's own cost is reported, not assumed", hot.result.nodes.ecg.instrumentOverheadMs === 10, hot.result.nodes.ecg.instrumentOverheadMs);
  ok('a wrapper cost smaller than the arms own spread reads UNRESOLVED, never absent', hot.result.nodes.ecg.instrumentOverheadResolved === false, hot.result.nodes.ecg.instrumentOverheadResolved);
  ok('the spread of one run is null, never 0', spread([5]) === null, spread([5]));
  ok('the spread is the max less the min', spread([1000, 1040]) === 40, spread([1000, 1040]));
  ok('the headline share carries its own spread', hot.result.nodes.ecg.productPathSharePctSpread === 0.04, hot.result.nodes.ecg.productPathSharePctSpread);

  const cold = decide(summarise(rows.map((r) => (r.realm === 'main' ? { ...r, lombMs: 120 } : r))), { checked: 3, eligible: 3, excluded: 0 });
  ok('a share below the pre-stated 35 % is a SHORTFALL with a reason', cold.status === 'SHORTFALL' && /LEAVE stands/.test(cold.reason), cold.status);
  const nothing = decide({}, { checked: 0, eligible: 6, excluded: 6, reason: 'the corpus holds no night' });
  ok('an unexamined run is NOT_RUN and never a 0 % share', nothing.status === 'NOT_RUN' && nothing.reason === 'the corpus holds no night', nothing.status);
  ok('an unexamined run carries a null result, as verdict.js requires', nothing.result === null, JSON.stringify(nothing.result));

  /* ∅ 467.3 · the share must rest on a transform that produced a band. */
  const measuredOut = { hrv: { frequency: { method: 'Lomb–Scargle', totalPower: 4200, windows: 7, refusedWindows: 1 } } };
  const refusedOut = {
    hrv: { frequency: { method: 'Lomb–Scargle', totalPower: null, bandsAbsentReason: 'fewer than 12 accepted intervals (4) — the series cannot be transformed', windows: 0, refusedWindows: 9 } }
  };
  const cm = spectrumCensus(measuredOut);
  ok('a spectral block with a finite total power counts as measured', cm.measured === 1 && cm.refused === 0, `${cm.measured}/${cm.refused}`);
  ok('the census carries the window population of the block it read', cm.windows === 7 && cm.refusedWindows === 1, `${cm.windows}/${cm.refusedWindows}`);
  const cr = spectrumCensus(refusedOut);
  ok('a refused block counts as refused and keeps its own reason', cr.refused === 1 && Object.keys(cr.reasons)[0].startsWith('fewer than 12'), JSON.stringify(cr.reasons));
  ok('a census over an export with no spectral block reports 0 blocks, not a measured one', spectrumCensus({ a: 1 }).blocks === 0, spectrumCensus({ a: 1 }).blocks);
  ok('an absent window count stays null, never 0', spectrumCensus({ hrv: { frequency: { method: 'Lomb-Scargle', totalPower: 10 } } }).windows === null, 'zero');

  const refusedRows = rows.map((r) => (r.realm === 'clean' ? r : { ...r, lombMs: 3, spectrum: spectrumCensus(refusedOut) }));
  const refusedMeds = summarise(refusedRows);
  ok(
    'the arm carries the transforms its share rests on',
    refusedMeds.ecg.main.spectraMeasured === 0 && refusedMeds.ecg.main.spectraRefused === 1,
    `${refusedMeds.ecg.main.spectraMeasured}/${refusedMeds.ecg.main.spectraRefused}`
  );
  const over = decide(refusedMeds, { checked: 3, eligible: 3, excluded: 0 });
  ok('a share over a refused transform decides nothing and is never a SHORTFALL', over.status === 'UNKNOWN', over.status);
  ok('the refusal reason names the band reason the node gave', /fewer than 12 accepted intervals/.test(over.reason), over.reason);
  ok(
    'an undecided run keeps the result it did measure',
    over.result != null && over.result.nodes.ecg.productPathSharePct === 0.29,
    JSON.stringify(over.result && over.result.nodes.ecg.productPathSharePct)
  );
  const uncalled = decide(summarise(rows.map((r) => (r.realm === 'main' ? { ...r, lombCalls: 0, lombMs: 0 } : r))), { checked: 3, eligible: 3, excluded: 0 });
  ok('a product path that called the transform 0 times decides nothing', uncalled.status === 'UNKNOWN' && /0 times/.test(uncalled.reason), uncalled.status);

  /* ∅ 467.2 · a run that measured one node cannot report that no arm completed. */
  const ppgOnly = decide(summarise(rows.map((r) => ({ ...r, node: 'ppg' }))), { checked: 3, eligible: 3, excluded: 0 });
  ok('a run that profiled one node is UNKNOWN, never a NOT_RUN that says no arm completed', ppgOnly.status === 'UNKNOWN', ppgOnly.status);
  ok('the reason names the node the run did profile', /profiled ppg/.test(ppgOnly.reason) && !/no product-path arm completed/.test(ppgOnly.reason), ppgOnly.reason);
  ok('the run count rides beside the share', hot.result.nodes.ecg.productPathRuns === 2, hot.result.nodes.ecg.productPathRuns);

  /* The cross-realm control refuses rather than publishing two digests for one node. */
  const agree = digestControl(rows, ['ecg']);
  ok('one digest per node is agreement, and nothing is flagged', agree.digestSplit.length === 0 && agree.digests.ecg.length === 1, JSON.stringify(agree.digestSplit));
  const split = digestControl(
    rows.map((r) => (r.realm === 'clean' ? { ...r, digest: 'b' } : r)),
    ['ecg']
  );
  ok('two digests for one node are a split the control names', split.digestSplit.length === 1 && /a vs b/.test(split.digestSplit[0]), JSON.stringify(split.digestSplit));

  ok('a basename no corpus can hold is not found', findNight('lomb-share-no-such-night.txt') === null, 'found');

  /* THE OVERRIDE IS THE CONTROL, SO THE CONTROL OWES ASSERTIONS. `tools/` exists, holds no night and
     stays readable, so it is an override that can never hit. Leg one pins the root LIST and reds on
     every machine when the override stops being exclusive. Leg two pins the CONTROL property, and it
     bites only where a live corpus root exists, because a machine without one reads null either way.
     Leg three pins the fallback, so the fix cannot buy exclusivity by dropping a documented root. */
  const envHeld = process.env.DEX_UPLOADS;
  try {
    process.env.DEX_UPLOADS = path.join(REPO, 'tools');
    const only = corpusRoots();
    ok('an explicit DEX_UPLOADS override is exclusive, so no live root survives it', only.length === 1 && only[0] === path.resolve(path.join(REPO, 'tools')), JSON.stringify(only));
    ok('an override that can never hit isolates this tool', findNight(NODES.ecg.night) === null, 'found');
    delete process.env.DEX_UPLOADS;
    const fall = corpusRoots();
    ok('without an override both documented roots stay, in order', fall.length === 2 && fall[0] === '/srv/data/tepna-corpus/uploads' && fall[1] === path.join(REPO, 'uploads'), JSON.stringify(fall));
  } finally {
    if (envHeld === undefined) delete process.env.DEX_UPLOADS;
    else process.env.DEX_UPLOADS = envHeld;
  }
  ok(
    'every node names a committed-corpus night and a global',
    Object.values(NODES).every((x) => x.night && x.global && x.files.includes(x.dsp)),
    'incomplete'
  );

  const Verdict = req('../verdict.js');
  const v = Verdict.make({
    gate: 'lomb-share-profile',
    status: 'PASS',
    scope: 'internal',
    population: { checked: 3, eligible: 3, excluded: 0 },
    criterion: { ...CRITERION, preStated: 'the brief §1b figure' },
    result: hot.result,
    evidence: [TOOL],
    reason: null,
    producedBy: { tool: TOOL, commit: 'deadbeef' }
  });
  const ck2 = Verdict.validate(v);
  ok('the verdict this tool builds validates', ck2.ok, JSON.stringify(ck2.errors));

  /* The population leg. A corpus enumerator owes a population verdict, so the lister and the
     root-pick are measured over a planted tree rather than over whichever corpus this box holds. */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lombpop-'));
  fs.writeFileSync(path.join(tmp, 'A_ECG.txt'), 'x');
  fs.writeFileSync(path.join(tmp, 'notes.md'), 'x');
  fs.mkdirSync(path.join(tmp, 'nightly'));
  fs.writeFileSync(path.join(tmp, 'nightly', 'B_PPG.txt'), 'x');
  fs.mkdirSync(path.join(tmp, 'nightly', 'deeper'));
  fs.writeFileSync(path.join(tmp, 'nightly', 'deeper', 'C_ECG.txt'), 'x');
  const listed = listCaptureFiles(tmp).sort();
  ok('the lister reads one subdirectory level, exactly as findNight searches', JSON.stringify(listed) === '["A_ECG.txt","nightly/B_PPG.txt"]', JSON.stringify(listed));
  let threw = false;
  try {
    listCaptureFiles(path.join(tmp, 'absent-root'));
  } catch {
    threw = true;
  }
  ok('an unreadable root throws, so the snapshot refuses rather than reporting an empty population', threw, threw);
  const snapA = snapshotEntries(tmp, { list: listCaptureFiles, unit: 'records' });
  ok('the snapshot names the lister that chose its members', snapA.rule === 'listCaptureFiles', String(snapA.rule));
  ok('the snapshot counts the records it listed', snapA.ok && snapA.n === 2, `${snapA.ok}/${snapA.n}`);
  const stable = populationVerdict(snapA, snapA, { tool: TOOL, at: '2026-11-10T00:00:00Z' });
  ok('an unmoved population passes', stable.status === 'PASS', stable.status);
  fs.writeFileSync(path.join(tmp, 'D_ECG.txt'), 'x');
  const moved = populationVerdict(snapA, snapshotEntries(tmp, { list: listCaptureFiles, unit: 'records' }), { tool: TOOL, at: '2026-11-10T00:00:00Z' });
  ok('a population that moved under the run does not pass', moved.status !== 'PASS' && moved.reason != null, `${moved.status}/${moved.reason}`);
  const refused = populationVerdict(snapshotEntries(path.join(tmp, 'absent-root'), { list: listCaptureFiles, unit: 'records' }), snapA, { tool: TOOL, at: '2026-11-10T00:00:00Z' });
  ok('a root that cannot be enumerated reports NOT_RUN, never a count of 0 as a pass', refused.status === 'NOT_RUN', refused.status);
  ok(
    'the root-pick takes the root that actually held the night',
    resolvedRootOf([path.join(tmp, 'nightly', 'B_PPG.txt')], ['/nowhere', tmp]) === tmp,
    String(resolvedRootOf([path.join(tmp, 'nightly', 'B_PPG.txt')], ['/nowhere', tmp]))
  );
  ok('with no night resolved the root-pick names the first candidate searched, never null', resolvedRootOf([], ['/nowhere', tmp]) === '/nowhere', String(resolvedRootOf([], ['/nowhere', tmp])));
  fs.rmSync(tmp, { recursive: true, force: true });

  if (fails.length) {
    for (const f of fails) console.error(`✗ ${f}`);
    console.error(`${fails.length} of ${n} selftests FAILED`);
    process.exit(1);
  }
  console.log(`all ${n} selftests passed`);
}

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(argv, { boolean: ['--json', '--selftest'], valued: ['--write', '--runs', '--only', '--child', '--realm', '--night'] }, { tool: TOOL });
  if (has('--selftest')) selftest();
  else if (has('--child')) childRun(arg('--child'), arg('--realm', 'main'), arg('--night'));
  else main();
}
