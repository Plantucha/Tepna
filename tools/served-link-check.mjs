#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * served-link-check.mjs — which local links are DEAD on a deployed box?
 * ----------------------------------------------------------------------------
 * `CAPTURE-HOST-DEEP-AUDIT-FOLLOWUPS` §1.2 records two dead-link residues on the served tree and
 * says plainly what is missing: *"A link-checker over the SERVED tree is the honest gate, and would
 * have caught both."* This is it.
 *
 * ── WHY IT READS `sync-apps.sh` INSTEAD OF LISTING THE PAGES ────────────────────────────────────
 *
 * The served set is defined in exactly one place — `capture-host/deploy/sync-apps.sh`: the
 * provenance-gated apps (one `provenance/<App>.json` fragment each, so the app list cannot drift from
 * the gate), plus `PAGES`, `ASSETS` and `ASSET_DIRS`. A checker with its own copy of that list would
 * drift from the deploy script, and then agree with itself while the box served something else —
 * the same shape of defect §C7 already fixed once. So the arrays are parsed out of the script.
 *
 * ── WHAT COUNTS AS DEAD ─────────────────────────────────────────────────────────────────────────
 *
 * A local `href`/`src` on a served page that resolves to a path NOT in the served set. Skipped:
 * absolute URLs, `mailto:`, `data:`, `javascript:`, and pure `#fragment` links — none of them can
 * 404 on the box. A link into an `ASSET_DIRS` subtree is resolved against the real directory, so a
 * page linking `papers/foo.html` is only dead when that file genuinely is not there.
 *
 * The check is deliberately about EXISTENCE ON THE BOX, not about whether the file exists in the
 * repo: a page that links a harness which exists in the repo but is not served is still a dead link
 * for the person using the appliance, and that is §1.2's first residue.
 *
 * ── WHAT MAY STAY DEAD ──────────────────────────────────────────────────────────────────────────
 *
 * `KNOWN` below, each entry with its reason. A dead link outside that list reds `--strict`, and so does
 * an entry that excuses nothing, so the list cannot outlive its links.
 *
 * USAGE  node tools/served-link-check.mjs [--strict | --selftest]
 *        --strict   → exit 1 on a dead link that is not in KNOWN, or on a KNOWN entry with no dead link
 *        --selftest → made-up trees first, then the strict check on this repo
 * ════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const HARNESS = 'loads its modules as separate files, which the box does not get (sync-apps.sh, section C7)';
const SITE = 'a file of the public site, not of the box; build-docs.mjs writes it under docs/';
/* target → why it stays dead on the box */
export const KNOWN = {
  'Dex-Test-Suite.html': HARNESS,
  'cohort-regression.html': HARNESS,
  'cohort-runner.html': HARNESS,
  'synth-gen.html': HARNESS,
  'verify-provenance.html': HARNESS,
  'ECG Splitter.html': 'a developer page that no build owns, so nothing keeps a served copy current',
  'sitemap.xml': SITE,
  'feed.xml': SITE,
  'about.json': SITE
};

/* Pull a bash array literal, e.g. PAGES=("a.html" "b.html"\n  "c.html") */
function bashArray(sh, name) {
  const m = sh.match(new RegExp('^' + name + '=\\(([\\s\\S]*?)\\)', 'm'));
  if (!m) return [];
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

/* The served set of the tree at `root`, derived as the script derives it. Null when the script is absent. */
export function servedSet(root) {
  const file = path.join(root, 'capture-host/deploy/sync-apps.sh');
  if (!fs.existsSync(file)) return null;
  const sh = fs.readFileSync(file, 'utf8');
  const pages = bashArray(sh, 'PAGES');
  const assets = bashArray(sh, 'ASSETS');
  const assetDirs = bashArray(sh, 'ASSET_DIRS');
  /* A fragment is an app when its CONTENT names a bundle: `provenance/` also holds ledgers. */
  const prov = path.join(root, 'provenance');
  const apps = fs
    .readdirSync(prov)
    .filter((f) => f.endsWith('.json') && !f.startsWith('_') && f !== 'index.json')
    .filter((f) => /"bundle"\s*:/.test(fs.readFileSync(path.join(prov, f), 'utf8')))
    .map((f) => f.replace(/\.json$/, '') + '.html');
  /* The analysis pages: the TOOLS array of build-analysis.mjs, read with the pattern of the script. */
  const builder = path.join(root, 'tools/build-analysis.mjs');
  const block = fs.existsSync(builder) ? fs.readFileSync(builder, 'utf8').match(/^const TOOLS = \[[\s\S]*?^\];/m) : null;
  const analysis = block ? [...block[0].matchAll(/'([^'\n]+\.html)'/g)].map((x) => x[1]) : [];

  const served = new Set();
  for (const f of [...apps, ...pages, ...analysis, ...assets]) if (fs.existsSync(path.join(root, f))) served.add(f);
  for (const d of assetDirs) {
    const abs = path.join(root, d);
    if (!fs.existsSync(abs)) continue;
    (function walk(cur) {
      for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
        const p = path.join(cur, e.name);
        if (e.isDirectory()) walk(p);
        else served.add(path.relative(root, p).split(path.sep).join('/'));
      }
    })(abs);
  }
  return { served, apps, pages, analysis, assets, assetDirs };
}

const SKIP = /^(https?:|mailto:|tel:|data:|javascript:|#|\/\/)/i;

/* Each dead local link of each served page. */
export function deadLinks(root, served) {
  const pagesToScan = [...served].filter((f) => f.endsWith('.html')).sort();
  const dead = [];
  let refs = 0;

  for (const page of pagesToScan) {
    const src = fs.readFileSync(path.join(root, page), 'utf8');
    const dir = path.posix.dirname(page);
    const seen = new Set();
    /* SCAN INSIDE HTML TAGS ONLY, and require the attribute name to stand alone.
       Two false-positive classes made a naive /(?:href|src)=/ useless here:
         · the bundles are PLAIN-INLINE, so every inlined asset carries `data-inline-src="clock.js"`
           recording where its text came from — it never fetches. That alone reported the entire
           module graph of every bundle as dead (295 findings, ~95 % noise).
         · inlined JS contains plain assignments like `var src = 'chest-acc';`, which is not a link.
       Matching per-TAG kills both while still catching attributes written inside a JS template
       string (`html += '<a href="x.html">'`), because those are still `<...>` constructs. */
    for (const tag of src.matchAll(/<[a-zA-Z][^>]*>/g)) {
      const m = /(?<![-\w])(?:href|src)\s*=\s*["']([^"']+)["']/i.exec(tag[0]);
      if (!m) continue;
      let raw = m[1].trim();
      if (!raw || SKIP.test(raw)) continue;
      raw = raw.split('#')[0].split('?')[0];
      if (!raw) continue;
      /* Percent-decode before resolving. The guide filenames contain spaces, so pages link them as
         `OxyDex%20Reference.html`; comparing the encoded form against a real path reported all seven
         served guides as "does not exist at all". */
      try {
        raw = decodeURIComponent(raw);
      } catch {
        /* a malformed escape is itself a broken link — leave it as-is and let it be reported */
      }
      const target = path.posix.normalize(dir === '.' ? raw : path.posix.join(dir, raw));
      if (seen.has(target)) continue;
      seen.add(target);
      refs++;
      if (!served.has(target)) dead.push({ page, ref: m[1], target, inRepo: fs.existsSync(path.join(root, target)) });
    }
  }
  return { dead, refs, scanned: pagesToScan.length };
}

/* What `--strict` refuses: a dead link with no reason, and a reason with no dead link. */
export function verdict(dead, known) {
  const hit = new Set(dead.map((d) => d.target));
  return {
    unexplained: dead.filter((d) => !Object.hasOwn(known, d.target)),
    stale: Object.keys(known).filter((k) => !hit.has(k))
  };
}

function report(set, scan, known) {
  const { dead } = scan;
  console.log('Served-tree link check — the set is parsed from capture-host/deploy/sync-apps.sh\n');
  console.log(`  apps (provenance fragments) : ${set.apps.length}`);
  console.log(`  whitelisted PAGES           : ${set.pages.length}`);
  console.log(`  analysis pages              : ${set.analysis.length}`);
  console.log(`  ASSETS / ASSET_DIRS         : ${set.assets.length} / ${set.assetDirs.length} (${set.served.size} files served in total)`);
  console.log(`  pages scanned               : ${scan.scanned}`);
  console.log(`  distinct local refs         : ${scan.refs}`);
  console.log(`  DEAD on the box             : ${dead.length}\n`);

  const byPage = new Map();
  for (const d of dead) {
    if (!byPage.has(d.page)) byPage.set(d.page, []);
    byPage.get(d.page).push(d);
  }
  for (const [page, list] of [...byPage.entries()].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`  ${page} — ${list.length} dead`);
    for (const d of list) {
      /* "in repo, not served" is a DIFFERENT defect from "does not exist": the first is a whitelist
         decision, the second is a broken reference. Reporting them the same way would hide which. */
      const why = Object.hasOwn(known, d.target) ? `known: ${known[d.target]}` : 'NOT EXPLAINED';
      console.log(`      ${d.ref.padEnd(40)} ${d.inRepo ? 'exists in repo, NOT SERVED' : 'does not exist at all'} · ${why}`);
    }
    console.log('');
  }
  if (!dead.length) console.log('  every local link on every served page resolves inside the served set.');
}

/* 0 = each dead link has its reason and each reason has a dead link. */
function strictOn(root, known) {
  const set = servedSet(root);
  if (!set) return { rc: 1, text: 'capture-host/deploy/sync-apps.sh not found — cannot know what is served' };
  if (!set.apps.length || !set.pages.length || !set.analysis.length) return { rc: 1, text: 'a part of the served set reads as empty — sync-apps.sh or build-analysis.mjs changed shape', set };
  const scan = deadLinks(root, set.served);
  const v = verdict(scan.dead, known);
  const text = [...v.unexplained.map((d) => `✗ dead and not in KNOWN: ${d.page} → ${d.target}`), ...v.stale.map((k) => `✗ a KNOWN entry excuses no link, remove it: ${k}`)].join('\n');
  return { rc: text ? 1 : 0, text, set, scan };
}

function selftest() {
  let n = 0;
  let bad = 0;
  const ok = (cond, name) => {
    n++;
    if (!cond) bad++;
    console.log(`  ${cond ? '✓' : '✗'} ${name}`);
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'served-link-check-'));
  try {
    const put = (f, text) => {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    };
    ok(strictOn(root, {}).rc === 1, 'a tree with no sync-apps.sh is refused');
    put('capture-host/deploy/sync-apps.sh', 'PAGES=("index.html"\n  "Guide One.html")\nASSETS=("a.css")\nASSET_DIRS=("papers")\n');
    put('tools/build-analysis.mjs', "const TOOLS = [\n  /* a note */\n  'x-analysis.html',\n  'gone-analysis.html'\n];\nconst OTHER = ['no.html'];\n");
    put('provenance/App.json', '{ "bundle": "App.html" }');
    put('provenance/folds.json', '{ "schema": "s", "folds": [] }');
    put('provenance/index.json', '{ "bundle": "index" }');
    put('App.html', '<a href="Guide%20One.html#top">g</a><script data-inline-src="z.js">var src = "q.js";</script>');
    put('index.html', '<link href="a.css"><a href="x-analysis.html?n=1"><a href="papers/p.html"><a href="https://example.org/">');
    put('Guide One.html', '<a href="harness.html"><a href="harness.html#two"><a href="nowhere.html">');
    put('x-analysis.html', '<a href="index.html">');
    put('harness.html', '<script src="deps.js"></script>');
    put('papers/p.html', '<a href="../index.html"><a href="q.html">');
    put('a.css', '');
    const set = servedSet(root);
    ok(set.apps.join() === 'App.html', 'an app is a fragment that names a bundle; a ledger of folds is none');
    ok(set.pages.join('|') === 'index.html|Guide One.html', 'PAGES is read over two lines');
    ok(set.analysis.join() === 'x-analysis.html,gone-analysis.html', 'the analysis pages come from TOOLS and from no other array');
    ok(!set.served.has('gone-analysis.html') && !set.served.has('harness.html'), 'an absent page and an unlisted page are not served');
    const { dead, scanned } = deadLinks(root, set.served);
    ok(scanned === 5, 'each served page is scanned, the analysis pages too');
    ok(
      dead.map((d) => `${d.page}>${d.target}:${d.inRepo}`).join() === 'Guide One.html>harness.html:true,Guide One.html>nowhere.html:false,papers/p.html>papers/q.html:false',
      'the dead links are these three, each one time'
    );
    const all = { 'harness.html': 'r', 'nowhere.html': 'r', 'papers/q.html': 'r' };
    ok(strictOn(root, all).rc === 0, 'a reason for each dead link passes');
    const one = strictOn(root, { 'harness.html': 'r', 'nowhere.html': 'r' });
    ok(one.rc === 1 && one.text === '✗ dead and not in KNOWN: papers/p.html → papers/q.html', 'a dead link with no reason fails');
    const stale = strictOn(root, { ...all, 'index.html': 'r' });
    ok(stale.rc === 1 && stale.text === '✗ a KNOWN entry excuses no link, remove it: index.html', 'a reason with no dead link fails');
    put('tools/build-analysis.mjs', 'const LIST = [];\n');
    ok(/changed shape/.test(strictOn(root, all).text), 'a builder with no TOOLS array is refused, not read as no pages');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const here = strictOn(ROOT, KNOWN);
  ok(here.rc === 0, 'this repo: each dead link of the served pages has its reason');
  if (here.text) console.log(here.text);
  console.log(bad ? `\n✗ ${bad} of ${n} assertions failed` : `\n✓ served-link-check selftest: ${n} assertions passed`);
  return bad ? 1 : 0;
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--strict', '--selftest'], valued: [] }, { tool: 'served-link-check' });
  if (argv.includes('--selftest')) process.exitCode = selftest();
  else {
    const res = strictOn(ROOT, KNOWN);
    if (res.scan) report(res.set, res.scan, KNOWN);
    if (res.text) console.log(res.text);
    if (!res.scan || argv.includes('--strict')) process.exitCode = res.rc;
  }
}
