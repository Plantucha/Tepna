/*
 * tools/build-docs.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Build the public GitHub-Pages deploy snapshot in ../docs (the served root per
 * docs/SITE-DEPLOY-AND-LAYOUT.md §D) from the repo-root source of truth. TWO phases, one command:
 *
 *   PHASE 1 — page-body sync (root → docs/, per-page):
 *     • straight copy every deploy .html whose root form links only to shipped targets
 *       (apps, guides, content, papers, clean wiring) — so re-bundles + content edits propagate;
 *     • MECHANICAL de-link for pages that link to non-shipped targets (Tier-3 tools/gates + any raw
 *       .md): every <a href="NON-PUBLIC">…</a> → <span class="tool-off">…</span>. This reproduces the
 *       existing hand-de-linked wiring pages byte-for-byte (verified 2026-07-04);
 *     • PRESERVE pages listed in suite.manifest.json deploy.delinkPreserve (editorially de-linked —
 *       e.g. Science.html's reworded lab-bench prose): never clobbered; flagged if root changed.
 *       Pass --force-delink to overwrite a preserved page with the mechanical de-link anyway.
 *
 *   PHASE 2 — discoverability artifacts (regenerated after the sync so they see the current page set):
 *     docs/{sitemap.xml, robots.txt, feed.xml, about.json, llms.txt, llms-full.txt}
 *
 *   PHASE 3 — project the canonical suite.manifest.json version into README + both index.html twins.
 *
 * ONE PASS SETTLES THE TREE (`build-docs && build-docs --check` is clean — it was not, before
 * 2026-07-14). The trap: llms-full.txt (Phase 2) concatenates README.md, which Phase 3 stamps — so
 * generating artifacts from on-disk bytes made the run order-dependent and left llms-full.txt one
 * release behind. Artifacts now derive their text via applyStamp() instead of re-reading the file.
 * If you add an artifact that embeds a stamped source, STAMP THE TEXT — do not re-read the file.
 *
 * Run:   node tools/build-docs.mjs                 (sync + regenerate)
 *        node tools/build-docs.mjs --check         (diff-only; non-zero exit if docs/ is stale)
 *        node tools/build-docs.mjs --force-delink  (also overwrite preserved pages, mechanical de-link)
 *
 * Pure / no-deps / no-network. Scope = every deploy file with a repo-root twin: HTML page bodies
 * (Phase 1a, with the de-link / preserve logic) + CSS/JS/image assets (Phase 1b, byte-compare + copy)
 * + the generated artifacts (Phase 2). Archival .md, .nojekyll, and the artifacts have no root twin and
 * are left untouched. A brand-new file not yet present in docs/ needs a first manual add.
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). A run with no flags rewrites
 * the tracked `docs/` deploy tree and the stamped root twins, and CI re-checks that tree with
 * `--check`. A run launched from another worktree would rebuild the shared root's `docs/` and leave
 * this checkout stale, so the writing form resolves the write tree through `writeRootOrDie`.
 * `--check`, `--list-owned` and `--selftest` write nothing, so they keep their own reach, and so does every read of
 * a root twin.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, copyFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgv, isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { writeRootOrDie } from './write-root.mjs';

/** The arguments of this tool. A token outside it stops the run before any read (board #29353). */
const ARGV = { boolean: ['--check', '--list-owned', '--force-delink', '--selftest'] };
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) refuseUnknownArgvOrExit(process.argv.slice(2), ARGV, { tool: 'build-docs' });

/* A SCRIPT IS NOT PAGE TEXT. An app page allows each inline script by its hash, so one changed byte in
   a script makes the browser refuse it, and the app does not start. A link that a script prints is
   therefore left as it is: `pageText` applies a function to the text outside the scripts only. */
const SCRIPT_RE = /(<script\b[\s\S]*?<\/script>)/i;
function pageText(html, fn) {
  return html
    .split(SCRIPT_RE)
    .map((part, i) => (i % 2 ? part : fn(part)))
    .join('');
}
/** How many inline scripts the page's own policy refuses. A page with no hash in its policy gives 0. */
function refusedScripts(html) {
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/i);
  if (!policy || !policy[1].includes("'sha256-")) return 0;
  let refused = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    // `data-inline-src=` names an inlined module, which the policy does judge. Only a real `src` is a file.
    if (/(^|\s)src=/.test(m[1]) || /\btype="application\/(ld\+)?json"/.test(m[1])) continue;
    if (!policy[1].includes(`'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`)) refused++;
  }
  return refused;
}
/** Replaces each link that `drop` names with a plain span of the class `cls`, outside the scripts. */
function delinkText(html, drop, cls) {
  return pageText(html, (t) => t.replace(/<a\b[^>]*?\bhref="([^"]+)"[^>]*?>([\s\S]*?)<\/a>/gi, (m, href, inner) => (drop(href) ? `<span class="${cls}">${inner}</span>` : m)));
}

/** A link as a file name: `ECGDex%20Reference.html` names the file `ECGDex Reference.html`. A broken escape stays as written. */
function decodedHref(href) {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}
/** The demo files that the CPAPDex source names. One entry that is not a plain EDF name in single quotes makes the
    whole list unreadable, and the result is empty. A part of the list would pass as the whole of it. */
function demoFilesOf(src) {
  const m = src.match(/var DEMO_FILES = \[([^\]]+)\]/);
  const entries = m
    ? m[1]
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
  const names = entries.map((x) => (x.match(/^'([\w.-]+\.edf)'$/) || [])[1]).filter(Boolean);
  return names.length === entries.length ? names : [];
}

/* Every read keeps its own reach, so this starts at the tool's own checkout. A WRITING run reassigns
   it to the agreed write tree below, or `writeRootOrDie` refuses two checkouts that disagree. */
const SELF_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let ROOT = SELF_ROOT;
const manifest = JSON.parse(readFileSync(join(ROOT, 'suite.manifest.json'), 'utf8'));
const DEPLOY_REL = (manifest.deploy && manifest.deploy.dir) || 'docs';
const DELINK_CLASS = (manifest.deploy && manifest.deploy.delinkClass) || 'tool-off';
const PRESERVE = new Set((manifest.deploy && manifest.deploy.delinkPreserve) || []);
/* deploy.exclude — a page that has a root source and is NOT served (Kestrel, 2026-12-05, on SM-1:
   `templates/Visual-Language-Spec.html` is a design template with no roster row, no description and
   no h1). The served set is the content of the deploy dir, so an excluded page leaves it here: a full
   run deletes its served copy, and --check reds while the copy exists. The page then is not public, so
   every served link to it de-links and the sitemap drops it, both by the existing rules. */
const EXCLUDE = new Set((manifest.deploy && manifest.deploy.exclude) || []);
const ARTIFACT_NAMES = new Set(['sitemap.xml', 'robots.txt', 'feed.xml', 'about.json', 'llms.txt', 'llms-full.txt']);
const BASE = manifest.site.url.replace(/\/+$/, '') + '/';
/* SEO-1 (Tern batch 213 S1 + O1) — the URL the host serves for a page. The host answers `X.html` with a
   308 to `X`, and `index.html` with a 308 to the root (measured 2026-12-05 on tepna.net/OxyDex.html and
   tepna.net/index.html). A canonical or a sitemap entry that names the `.html` form names a redirect, so
   both name the served form. `encodeURI` runs after the strip, so a space still reads `%20`. */
const servedPath = (rel) => {
  const bare = String(rel)
    .replace(/(^|\/)index\.html$/i, '$1')
    .replace(/\.html$/i, '');
  return encodeURI(bare);
};
/* ── the date stamped into sitemap <lastmod> / feed <updated> / llms-full's header ────────────
   THE RELEASE DATE, NOT `new Date()`. A wall-clock stamp made this tool NON-DETERMINISTIC: it
   rewrote three committed artifacts every time the calendar rolled over, with no content change — so
   `build-docs --check` goes RED tomorrow on a tree that is perfectly in sync, and a CI drift gate
   built on it would cry wolf every midnight. (That is why the gate could not be wired before: the
   guard would have failed for a reason that is not drift.) It was also DISHONEST: <lastmod> claimed
   every served page was modified on whatever day the build happened to run. The newest
   RELEASE-MANIFEST record is the honest answer to "when did this served tree last change" — the
   suite ships by release — and it is stable between releases, so the artifacts become a pure
   function of committed content. Same doctrine as the Clock Contract's "never fabricate now()" and
   tools/build.mjs's determinism. Never fall back to now(): that re-arms the daily false red. */
const BUILD_DATE = (() => {
  const rel = JSON.parse(readFileSync(join(ROOT, 'RELEASE-MANIFEST.json'), 'utf8')).releases;
  const newest = Array.isArray(rel) && rel.length ? rel[rel.length - 1] : null;
  if (!newest || !/^\d{4}-\d{2}-\d{2}$/.test(newest.date || '')) {
    throw new Error('build-docs: RELEASE-MANIFEST.json carries no dated release record — refusing to stamp a wall-clock date (it would red the deploy drift gate every midnight)');
  }
  return newest.date;
})();
const LIST_OWNED = process.argv.includes('--list-owned');
/* --list-owned prints, one per line, every docs/ path this builder OWNS — i.e. every path a full
   run would (re)write. It implies --check so it can never write while answering.

   WHY IT EXISTS (DEEP-AUDIT-V-FOLLOWUPS, adversarial pass 2026-08-05). `tools/rebase-safe.mjs`
   treated the WHOLE `docs/` prefix as generated, and that is false: this builder writes a docs/ file
   only where a ROOT TWIN exists, plus the six artifacts — and `.md` is filtered out of the asset list
   entirely, so the 30 archival docs (`docs/COMPLIANCE/*`, `EVENT-LEXICON.md`, `LEXICON.md`,
   `docs/papers/*`, …) are AUTHORED and owned by nobody. Measured: modify `docs/EVENT-LEXICON.md` and
   `--check` still reports "current"; a full run does not restore it.
   Consequence, before this: a rebase conflict in an authored spec was classified generated,
   auto-resolved by discarding your side, and then NOT restored by the rebuild — a silent revert
   reported as ✓, i.e. the tool doing the exact thing it exists to prevent. The doctrine says the
   generated set is ASKED FOR, NEVER GUESSED; `docs/` was the one place it guessed. Now it can ask. */
const OWNED = new Set();
const SELFTEST = IS_CLI && process.argv.includes('--selftest');
const CHECK = process.argv.includes('--check') || LIST_OWNED || SELFTEST;
const FORCE_DELINK = process.argv.includes('--force-delink');

/* The write tree (header, THE WRITE READING). A writing run must agree with the caller's checkout.
   A `--check`, `--list-owned` or `--selftest` run writes nothing, so it keeps its own reach. */
if (!CHECK) ROOT = writeRootOrDie(import.meta.url);
const DEPLOY = join(ROOT, DEPLOY_REL);

// ── walk a dir for files (relative paths) ───────────────────────────────────
function walk(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, base, out);
    else out.push(relative(base, abs).split('\\').join('/'));
  }
  return out;
}
const excludedPresent = walk(DEPLOY).filter((p) => EXCLUDE.has(p));
const deployFiles = walk(DEPLOY).filter((p) => !EXCLUDE.has(p));
const htmlPages = deployFiles.filter((p) => /\.html$/i.test(p)).sort();
const htmlSet = new Set(htmlPages);

// ── de-link predicate + mechanical transform (proven byte-exact vs the hand de-link) ──
function resolveRel(dir, href) {
  const parts = dir ? dir.split('/') : [];
  for (const seg of href.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg === '.' || seg === '') continue;
    else parts.push(seg);
  }
  return parts.join('/');
}
function isNonPublic(dir, href) {
  const c = href.split('#')[0].split('?')[0];
  if (!c) return false; // pure anchor
  if (/^(https?:)?\/\//i.test(c) || /^mailto:/i.test(c)) return false; // external
  if (/\.md$/i.test(c)) return true; // raw markdown is never a public link
  if (/\.html$/i.test(c)) return !htmlSet.has(resolveRel(dir, decodedHref(c)));
  return false; // css/js/img asset — keep
}
function mechanicalDelink(html, dir) {
  return delinkText(html, (href) => isNonPublic(dir, href), DELINK_CLASS);
}
function hasNonPublic(html, dir) {
  return [...html.matchAll(/<a\b[^>]*?\bhref="([^"]+)"[^>]*?>/gi)].some((m) => isNonPublic(dir, m[1]));
}

// ── PHASE 1 — page-body sync ────────────────────────────────────────────────
const log = { copy: [], delink: [], preserve: [], asset: [], stale: [], missingRoot: [], assetNoTwin: [], stamp: [], meta: [], handVer: [], countDrift: [], ldNoAnchor: [] };

// ── PHASE 0 — project roster-derived <head> discovery meta into the guide + content pages ────
//   REPO-DISCOVERABILITY-FOLLOWUPS §5.3/§5.6. suite.manifest.json is the single source; this UPSERTS a
//   marked, roster-derived meta block (description · canonical · OG/Twitter) into each reference guide +
//   content page's <head>, in place at ROOT, so Phase 1a then syncs it to docs/. Idempotent — a
//   `<!-- meta:auto … /meta:auto -->` region is REPLACED, never duplicated — and `--check` reds if the
//   roster moved without a re-run. The front door (index.html) keeps its bespoke hand-authored head; only
//   the uniform guide/content set is generated (so the four surfaces can't drift from the roster).
/* The public surfaces describe what the SITE SERVES, which is not the whole roster. Two node states
   reach no served page: a planned node has no app yet, and a node with `deploy: false` ships in the
   repo and is deliberately not published (the same field `fusion[]` already carries). A third state
   has no reference page: `guide: null`. A URL built from a null guide publishes `<site>/null` —
   absence rendered as a value (CLAUDE.md §∅), which is what this filter pair exists to stop. The
   prose list names every served node; only the two URL projections need a guide. */
const served = manifest.nodes.filter((n) => !n.planned && n.deploy !== false);
const guided = served.filter((n) => n.guide);

const metaEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const META_RE = /<!-- meta:auto\b[\s\S]*?<!-- \/meta:auto -->\n?/;
/* SM-1 (Tern batch 212 shapes 2 and 4, batch 216 S12) — the app pages and the papers join the target
   list, and each carries JSON-LD built from the same roster.
   AN APP: the block goes into `<App>.src.html`, the source the bundler reads, so the bundle and its
   served copy carry it after the next build. The canonical names the served app page, never the source.
   THE APP JSON-LD GOES INTO THE SERVED COPY ONLY (`withAppLd`, in the deploy transform beside the
   version footer). The bundler turns every inline <script> of a source into a hashed block, so a
   JSON-LD script in `<App>.src.html` moved `manifestHash` on all 10 bundles (measured 2026-12-05).
   The meta tags are not script, and they move neither hash. The app JSON-LD carries NO version: the
   front page states the suite version once.
   A PAPER: the roster holds no row per paper, so the page is its own source. The title is the page
   `<title>`. The description is that title and the first sentence of the page's own abstract. A first sentence that
   names a draft, states a percentage, holds an entity or runs long does not make a description (a
   superseded figure must not become the search snippet), and the page then gets a sentence built from
   its title alone. Only a SERVED paper is a target: an unserved one has no URL to name. */
const ldPerson = { '@type': 'Person', name: manifest.site.author };
const ldSuite = { '@type': 'SoftwareApplication', name: manifest.site.name, url: manifest.site.url };
function appTargets() {
  const dev = (n) => (n.device && n.device !== '—' ? ` for ${n.device}` : '');
  const rows = [
    ...served
      .filter((n) => n.app)
      .map((n) => ({
        n,
        title: `${n.id} — ${n.signal} analyzer · ${manifest.site.name}`,
        desc: `${n.summary} ${n.id} is the local ${n.signal} analyzer${dev(n)}: open your own file and read evidence-graded metrics in your browser, with no upload and no account.`
      })),
    ...(manifest.fusion || [])
      .filter((n) => n.app && n.deploy !== false)
      .map((n) => ({ n, title: `${n.id} — ${manifest.site.name}`, desc: `${n.summary} ${n.id} reads the exports of the Tepna analyzers in your browser, with no upload and no account.` }))
  ];
  return rows.map(({ n, title, desc }) => ({
    rel: n.app.replace(/\.html$/i, '.src.html'),
    urlRel: n.app,
    ogType: 'website',
    title,
    desc,
    servedLd: {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: n.id,
      applicationCategory: 'HealthApplication',
      operatingSystem: 'Any (modern web browser)',
      url: BASE + servedPath(n.app),
      description: desc,
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      license: manifest.site.licenseUrl,
      author: ldPerson,
      isPartOf: ldSuite,
      disclaimer: manifest.site.intendedUse,
      ...(n.guide ? { softwareHelp: { '@type': 'WebPage', name: `${n.id} technical reference`, url: BASE + servedPath(n.guide) } } : {})
    }
  }));
}
const plainText = (h) =>
  String(h)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([:;,.)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .trim();
function paperTargets() {
  const out = [];
  for (const rel of htmlPages.filter((p) => p.startsWith('papers/') && p !== 'papers/papers.html')) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) continue;
    const html = readFileSync(abs, 'utf8');
    const tm = html.match(/<title>([^<]*)<\/title>/i);
    if (!tm) continue; // no title, no honest headline — the page stays without a block
    const headline = tm[1]
      .replace(/&amp;/g, '&')
      .replace(/\s+—\s+Tepna (preprint|perspective)\s*$/i, '')
      .trim();
    const am = html.match(/<(div|section|p)\b[^>]*class="abstract"[^>]*>([\s\S]*?)<\/\1>/i);
    if (!am) {
      out.push({ rel, title: `${headline} — ${manifest.site.name}`, desc: `${headline}. A companion page to a ${manifest.site.name} working preprint.` });
      continue;
    }
    const body = plainText(am[2])
      .replace(/^Abstract\s+/, '')
      .replace(/^[A-Z][a-z]+\.\s+/, '');
    const sm = body.match(/^(.*?[.?!])\s+(?=[A-Z(])/);
    const first = sm ? sm[1] : '';
    const usable = first.length >= 60 && headline.length + first.length <= 300 && !/[%&]|Draft|\b(al|e\.g|i\.e|vs|cf)\.$/.test(first);
    const desc = usable
      ? `${headline}. ${first}`
      : `Working preprint from the ${manifest.site.name} project: ${headline}. Methods, results and stated limits in full, open under ${manifest.site.license}.`;
    out.push({
      rel,
      title: `${headline} — ${manifest.site.name} preprint`,
      desc,
      ld: {
        '@context': 'https://schema.org',
        '@type': 'ScholarlyArticle',
        headline,
        description: desc,
        url: BASE + servedPath(rel),
        inLanguage: 'en',
        genre: 'working preprint',
        author: ldPerson,
        license: manifest.site.licenseUrl,
        isPartOf: { '@type': 'WebSite', name: manifest.site.name, url: manifest.site.url }
      }
    });
  }
  return out;
}
/* JSON-LD inside a <script>: `<` is written as \u003c, so no value can close the element or open a comment. */
const ldScript = (obj) => `<script type="application/ld+json">\n${JSON.stringify(obj, null, 2).replace(/</g, '\\u003c')}\n</script>`;
const metaTargets = [
  ...manifest.nodes
    .filter((n) => !n.planned && n.guide)
    .map((n) => ({
      rel: n.guide,
      title: `${n.id} Reference — ${n.signal} · ${manifest.site.name}`,
      desc: `${n.summary} ${n.id} is a local-first ${n.signal} analyzer${n.device && n.device !== '—' ? ` for ${n.device}` : ''} — evidence-graded metrics, 100% in your browser, no upload or account.`
    })),
  ...manifest.content.filter((c) => c.description && /\.html$/i.test(c.href)).map((c) => ({ rel: c.href, title: `${c.label} — ${manifest.site.name}`, desc: c.description })),
  ...appTargets(),
  ...paperTargets()
];
function metaBlock(t) {
  const d = metaEsc(t.desc),
    ti = metaEsc(t.title),
    u = metaEsc(BASE + servedPath(t.urlRel || t.rel)),
    img = `${BASE}tepna-og.png`;
  return [
    '<!-- meta:auto — roster-derived by tools/build-docs.mjs (REPO-DISCOVERABILITY-FOLLOWUPS §5.3/§5.6); do not hand-edit, re-run the builder -->',
    `<meta name="description" content="${d}">`,
    `<link rel="canonical" href="${u}">`,
    '<meta name="theme-color" content="#070A0E">',
    `<meta property="og:type" content="${t.ogType || 'article'}">`,
    '<meta property="og:site_name" content="Tepna">',
    `<meta property="og:title" content="${ti}">`,
    `<meta property="og:description" content="${d}">`,
    `<meta property="og:url" content="${u}">`,
    `<meta property="og:image" content="${img}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${ti}">`,
    `<meta name="twitter:description" content="${d}">`,
    `<meta name="twitter:image" content="${img}">`,
    ...(t.ld ? [ldScript(t.ld)] : []),
    '<!-- /meta:auto -->'
  ].join('\n');
}
function upsertMeta(abs, block) {
  // Inject the block into THIS file's own <head>, preserving the rest of the file byte-for-byte — so a
  // `preserve`d docs twin (editorially de-linked, Phase 1 skips it) still gets the meta without losing
  // its body. Returns true if the file changed (and was written, unless --check).
  if (!existsSync(abs)) return null;
  const orig = readFileSync(abs, 'utf8');
  /* FUNCTION replacements, not strings — the `$`-interpretation class that broke four analysis tools
     on 2026-09-28 (`tools/build-analysis.mjs`, residue 2026-10-27-a-replacement-string-interpreted-a-dollar-into-four-tools).
     `block` is built from the page's own TITLE and DESCRIPTION, which are authored prose, and prose may
     contain `$&` or a dollar before a backtick. Neither is reachable through a function replacement. */
  const next = META_RE.test(orig) ? orig.replace(META_RE, () => block + '\n') : orig.replace(/<\/head>/i, () => block + '\n</head>');
  if (next === orig) return false;
  if (!CHECK) writeFileSync(abs, next);
  return true;
}
/* THE FRONT PAGE JSON-LD IS THE SAME OBJECT AS `about.json` (Tern batch 216 S12). The hand-typed copy
   named 7 of the 9 served nodes. A marked `ld:auto` region in index.html is REPLACED with the roster
   object, plus the link that lets a reader find about.json. This never INSERTS the region: a front
   page that lost its markers reads stale under --check, never silently unmanaged. */
const LD_RE = /<!-- ld:auto\b[\s\S]*?<!-- \/ld:auto -->/;
{
  const abs = join(ROOT, 'index.html');
  const orig = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
  if (orig === null || !LD_RE.test(orig)) {
    log.stale.push('index.html (no ld:auto region)');
    if (!CHECK) console.error('index.html holds no ld:auto region — the front-page JSON-LD is unmanaged');
  } else {
    const region = [
      '<!-- ld:auto — roster-derived by tools/build-docs.mjs, the same object as about.json; do not hand-edit, re-run the builder -->',
      '<link rel="alternate" type="application/ld+json" href="about.json">',
      ldScript(aboutObject()),
      '<!-- /ld:auto -->'
    ].join('\n');
    const next = orig.replace(LD_RE, () => region);
    if (next !== orig) {
      if (CHECK) log.stale.push('index.html');
      else {
        writeFileSync(abs, next);
        log.meta.push('index.html');
      }
    }
  }
}
/* served app page → its JSON-LD region. The anchor is the END of the page's own meta:auto block, never
   `</head>`: a bundle inlines every script, and a script may hold that string. A page with no anchor
   is left as it is and NAMED (`log.ldNoAnchor`), so an app whose source lost its block cannot ship
   without JSON-LD in silence. */
const APP_LD = new Map(metaTargets.filter((t) => t.servedLd).map((t) => [t.urlRel, ldScript(t.servedLd)]));
const APP_LD_RE = /<!-- ld:app\b[\s\S]*?<!-- \/ld:app -->\n?/g;
const META_END = '<!-- /meta:auto -->\n';
function withAppLd(rel, html) {
  const ld = APP_LD.get(rel);
  if (!ld) return html;
  const bare = html.replace(APP_LD_RE, () => '');
  const at = bare.indexOf(META_END);
  if (at < 0) {
    log.ldNoAnchor.push(rel);
    return html;
  }
  const cut = at + META_END.length;
  return bare.slice(0, cut) + '<!-- ld:app — roster-derived by tools/build-docs.mjs; served copy only -->\n' + ld + '\n<!-- /ld:app -->\n' + bare.slice(cut);
}
for (const t of metaTargets) {
  const block = metaBlock(t);
  const rootAbs = join(ROOT, t.rel);
  if (!existsSync(rootAbs)) {
    log.missingRoot.push(t.rel);
    continue;
  }
  // ROOT (source of truth). DEPLOY twin too: Phase 1 propagates it for a normal page, but a `preserve`d
  // page (Science.html) is never re-synced, so inject directly into its own head there as well.
  const rootChanged = upsertMeta(rootAbs, block);
  const docsChanged = upsertMeta(join(DEPLOY, t.rel), block);
  if (rootChanged) {
    if (CHECK) log.stale.push(t.rel);
    else log.meta.push(t.rel);
  }
  if (docsChanged) {
    if (CHECK) log.stale.push('docs/' + t.rel);
  }
}
// A visible, current-version footer stamped into every SERVED page (docs/ only — never the root source
// bundles, whose version-in-bundle stamping stays deferred per CLAUDE.md §📦, since a string in a bundle
// would move its file bytes and force an all-app re-bundle each release). Applied inside syncPage's
// deploy transform, so `docs/ == delink(root) + footer` and `--check` stays consistent; the deploy-drift
// gate then enforces currency for free (bump the version without re-running build-docs → stale footer →
// red). Idempotent: an existing badge is REPLACED, never duplicated. CSP-safe (inline style is permitted;
// there is no script), pointer-events:none so it never covers a control.
const _VER_FOOTER_RE = /\n?<div data-tepna-ver\b[^>]*>[\s\S]*?<\/div>(?=\s*<\/body>)/i;
function withFooter(html) {
  // A CLEARLY VISIBLE pill (not a faint corner mark): light text on a dark translucent chip with a
  // subtle border + shadow, so it reads on both the dark app bundles and the lighter content pages.
  const badge =
    `\n<div data-tepna-ver style="position:fixed;right:8px;bottom:8px;z-index:2147483000;` +
    `font:600 11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:#dbeafe;` +
    `background:rgba(15,23,34,.82);border:1px solid rgba(120,170,220,.4);border-radius:999px;` +
    `padding:2px 9px;letter-spacing:.03em;box-shadow:0 1px 4px rgba(0,0,0,.3);` +
    `pointer-events:none;user-select:none" title="Tepna suite version">v${manifest.version}</div>`;
  /* Same class as `upsertMeta` above. `badge` carries only a semver today and so cannot contain a `$`
     pattern — but the guarantee should live in the CALL, not in a fact about the current contents of a
     variable, because that fact is exactly what a later edit changes without noticing. */
  if (_VER_FOOTER_RE.test(html)) return html.replace(_VER_FOOTER_RE, () => badge);
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, () => badge + '\n</body>');
  return html; // a fragment with no </body> — nothing to anchor to, leave it
}

/* §📦 — NO VERSION IS HAND-TYPED. `withFooter` stamps the live version on every served page, so a
   page that ALSO types `Tepna v1.0.0` into its own text shows two versions at once (Science and
   Architecture on 2026-11-08, beside v2.28.0; 13 papers carried the same colophon). This returns the
   hand-typed versions a reader would SEE: the stamped footer, comments, <style> and <script> are cut
   first, because a CSS banner comment is not on the page. A version filled in by a script from
   suite.manifest.json (papers.html's `#suiteVer`) splits `Tepna` from `v…` with a tag and is not read.
   Each cut span becomes a space, never '': this READS text and sanitizes nothing, and a space cannot
   join two halves into a new `<!--` or `<script` (CodeQL js/incomplete-multi-character-sanitization). */
function handTypedVersions(html) {
  const visible = String(html)
    .replace(_VER_FOOTER_RE, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  return visible.match(/\bTepna\s+v\d+\.\d+\.\d+/g) || [];
}

/* A COUNT A PAGE STATES IS HELD TO WHAT THE PAGE SHOWS. A ribbon number marked `data-count="<kind>"`
   must equal the distinct items of that kind in the SAME copy, because the served twin de-links
   pages the root links (Science on 2026-11-08 read "10 runnable tools" over a served copy that
   linked none and named six). Kinds: `preprints` = distinct `<a class="rd" href>`; `tools` = distinct
   `<a class="tool" href>` plus each bench name `<span class="bd">`. Returns one string per mismatch. */
const _COUNTERS = {
  preprints: (h) => [...h.matchAll(/<a class="rd" href="([^"]+)"/g)].map((m) => m[1]),
  tools: (h) => [...[...h.matchAll(/<a class="tool" href="([^"]+)"/g)].map((m) => m[1]), ...[...h.matchAll(/<span class="bd">([^<]+)<\/span>/g)].map((m) => m[1].trim())]
};
function countDrift(html) {
  const out = [];
  for (const m of String(html).matchAll(/<b data-count="([a-z]+)">([\d,]+)<\/b>/g)) {
    const count = _COUNTERS[m[1]];
    const stated = Number(m[2].replace(/,/g, ''));
    if (!count) out.push(`unknown kind "${m[1]}"`);
    else if (new Set(count(html)).size !== stated) out.push(`${m[1]} states ${stated}, shows ${new Set(count(html)).size}`);
  }
  return out;
}

function syncPage(rel) {
  const rootAbs = join(ROOT, rel);
  const docsAbs = join(DEPLOY, rel);
  if (!existsSync(rootAbs)) {
    log.missingRoot.push(rel);
    return;
  } // docs-only page (no source) — leave
  const dir = rel.includes('/') ? rel.split('/').slice(0, -1).join('/') : '';
  const root = readFileSync(rootAbs, 'utf8');
  const base = rel.split('/').pop();
  const preserved = PRESERVE.has(base) || PRESERVE.has(rel);
  let desired;
  /* A root twin exists ⇒ this builder writes it — EXCEPT a delinkPreserve page. Its served copy is
     editorially reworded, so no rebuild restores it: `rebase-safe` must classify it SOURCE and stop,
     not auto-resolve one side away (owner-board #10895; same mechanism as the TOOLS-INDEX row). */
  if (!(preserved && !FORCE_DELINK)) OWNED.add(rel);
  if (preserved && !FORCE_DELINK) {
    // preserve editorial de-link; only warn if root drifted from a mechanical baseline
    const cur = existsSync(docsAbs) ? readFileSync(docsAbs, 'utf8') : '';
    if (hasNonPublic(root, dir)) log.preserve.push(rel);
    if (mechanicalDelink(root, dir) !== cur && CHECK) {
      /* editorial divergence is expected; not counted stale */
    }
    const stamped = withFooter(cur); // the version footer still applies to a preserved twin
    if (handTypedVersions(stamped).length) log.handVer.push('docs/' + rel);
    for (const d of countDrift(stamped)) log.countDrift.push(`docs/${rel}: ${d}`);
    for (const d of countDrift(root)) log.countDrift.push(`${rel}: ${d}`); // the root a preserved twin no longer copies
    if (stamped !== cur) {
      if (CHECK) log.stale.push('docs/' + rel);
      else writeFileSync(docsAbs, stamped);
    }
    return;
  }
  desired = withAppLd(rel, withFooter(hasNonPublic(root, dir) ? mechanicalDelink(root, dir) : root));
  const refused = refusedScripts(desired);
  if (refused) throw new Error(`build-docs: the policy of ${DEPLOY_REL}/${rel} refuses ${refused} of its own inline scripts, so that page would not start`);
  if (handTypedVersions(desired).length) log.handVer.push(rel);
  for (const d of countDrift(desired)) log.countDrift.push(`${rel}: ${d}`);
  const cur = existsSync(docsAbs) ? readFileSync(docsAbs, 'utf8') : null;
  const kind = desired === root ? log.copy : log.delink;
  if (cur !== desired) {
    if (CHECK) {
      log.stale.push(rel);
    } else {
      writeFileSync(docsAbs, desired);
      kind.push(rel);
    }
  }
}
for (const rel of htmlPages) syncPage(rel);
for (const rel of excludedPresent) {
  if (CHECK) log.stale.push(`${DEPLOY_REL}/${rel} (excluded from the served set)`);
  else unlinkSync(join(DEPLOY, rel));
}

// ── PHASE 1b — asset sync (css / js / images: byte-compare, copy on drift) ───
const assetFiles = deployFiles.filter((p) => !/\.(html|md)$/i.test(p) && p !== '.nojekyll' && !ARTIFACT_NAMES.has(p));
function syncAsset(rel) {
  const rootAbs = join(ROOT, rel),
    docsAbs = join(DEPLOY, rel);
  if (!existsSync(rootAbs)) {
    log.assetNoTwin.push(rel);
    return;
  } // docs-only / generated — leave
  OWNED.add(rel);
  const a = readFileSync(rootAbs);
  const b = existsSync(docsAbs) ? readFileSync(docsAbs) : null;
  if (b && a.equals(b)) return; // in-sync (byte-identical)
  if (CHECK) log.stale.push(rel);
  else {
    copyFileSync(rootAbs, docsAbs);
    log.asset.push(rel);
  }
}
for (const rel of assetFiles) syncAsset(rel);
/* The CPAPDex demo fetches its made-up EDF files from `uploads/`, and the site serves `docs/` only, so
   the demo on the site found no file. The list is READ from the app, so the two cannot differ, and a
   list that cannot be read stops the build. */
const DEMO_ASSETS = (() => {
  const names = demoFilesOf(readFileSync(join(ROOT, 'cpapdex-app.js'), 'utf8'));
  if (!names.length) throw new Error('build-docs: cpapdex-app.js names no DEMO_FILES that this tool can read in full — the demo of the site would have no data');
  return names.map((n) => 'uploads/' + n);
})();
for (const rel of DEMO_ASSETS) {
  if (!existsSync(join(ROOT, rel))) throw new Error(`build-docs: ${rel} is missing, and the CPAPDex demo needs it`);
  if (!CHECK) mkdirSync(join(DEPLOY, 'uploads'), { recursive: true });
  if (!assetFiles.includes(rel)) syncAsset(rel);
}

// ── VERSION STAMP RULES — declared HERE, above Phase 2, because Phase 2 CONSUMES them ───────
//   The rules are APPLIED by Phase 3 below (writing README + both index.html twins); they are declared
//   this early because llms-full.txt (a Phase-2 artifact) CONCATENATES README.md — a Phase-3 stamp
//   target. Generating that artifact from README's on-disk bytes made the run ORDER-DEPENDENT: Phase 2
//   read the version the PREVIOUS run had stamped, so a single `node tools/build-docs.mjs` left
//   llms-full.txt one release behind and `--check` then reported it STALE until you ran the writer a
//   second time. (Seen for real at v1.10.1: the artifact still read `Suite version: 1.10.0` while
//   Phase 3 had just stamped 1.10.1 into README.) Phase 2 now derives its text through applyStamp(),
//   so every artifact is a pure function of (source text, canonical version) and ONE pass settles.
//   Keep this invariant if you add an artifact that embeds a stamped file: stamp the text, don't
//   re-read the file. Phase NUMBERS are stable identities (briefs cite "build-docs Phase 3") — this
//   moves the DECLARATION, not the phase.
const VERSION = manifest.version;
/* The RELEASE COUNT is machine-known too, and it rotted for the same reason the version badge did:
   nothing projected it. Read from the append-only ledger rather than counted by hand. */
const RELEASES = (() => {
  try {
    const m = JSON.parse(readFileSync(join(ROOT, 'RELEASE-MANIFEST.json'), 'utf8'));
    const r = Array.isArray(m) ? m : m.releases || m.records || [];
    return r.length || null;
  } catch {
    return null;
  }
})();
/* THE BADGE IS A SURFACE TOO — it read `v1.16.0` through FOUR releases while the prose one line below
   it read the truth, because only the prose was in this list. A number a tool maintains stays correct;
   the one beside it rots silently, and the badge is the first thing anyone sees. Anything on the front
   page that is derivable from a ledger belongs here, not in a human's memory. */
const stampRules = [
  [
    'README.md',
    [
      [/(\*\*Suite version:\*\*\s*)\d+\.\d+\.\d+/g, `$1${VERSION}`],
      [/(!\[Suite v)\d+\.\d+\.\d+/g, `$1${VERSION}`],
      [/(badge\/suite-v)\d+\.\d+\.\d+/g, `$1${VERSION}`],
      ...(RELEASES
        ? [
            [/(badge\/releases-)\d+(_shipped)/g, `$1${RELEASES}$2`],
            [/(\*\*)\d+(\*\* ledger-backed releases)/g, `$1${RELEASES}$2`]
          ]
        : [])
    ]
  ],
  [
    'index.html',
    [
      [/("softwareVersion":\s*")\d+\.\d+\.\d+(")/g, `$1${VERSION}$2`],
      [/(Michal Planicka · Apache-2\.0 · v)\d+\.\d+\.\d+/g, `$1${VERSION}`]
    ]
  ],
  [
    'docs/index.html',
    [
      [/("softwareVersion":\s*")\d+\.\d+\.\d+(")/g, `$1${VERSION}$2`],
      [/(Michal Planicka · Apache-2\.0 · v)\d+\.\d+\.\d+/g, `$1${VERSION}`]
    ]
  ]
];
/* the canonical version projected INTO a source file's text (no disk read, no write) */
const applyStamp = (rel, txt) => {
  const rule = stampRules.find(([f]) => f === rel);
  if (!rule) return txt;
  let out = txt;
  for (const [re, repl] of rule[1]) out = out.replace(re, repl);
  return out;
};

// ── PHASE 2 — discoverability artifacts (regenerate off the synced page set) ─
const encPath = (p) => encodeURI(p).replace(/&/g, '&amp;');
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pageTitle = (rel) => {
  try {
    const m = readFileSync(join(DEPLOY, rel), 'utf8').match(/<title>([^<]*)<\/title>/i);
    return m ? m[1].trim() : rel;
  } catch {
    return rel;
  }
};
function buildSitemap() {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    htmlPages
      .filter((p) => p !== '404.html') // the not-found page is served at any unknown path, never indexed
      .map((p) => `  <url>\n    <loc>${BASE + servedPath(p).replace(/&/g, '&amp;')}</loc>\n    <lastmod>${BUILD_DATE}</lastmod>\n  </url>`)
      .join('\n') +
    `\n</urlset>\n`
  );
}
function buildRobots() {
  return `# ${manifest.site.brand}\n# tepna.net is a public deployment (also fully usable offline). Index freely.\nUser-agent: *\nAllow: /\n\nSitemap: ${BASE}sitemap.xml\n`;
}
function buildFeed() {
  const papers = htmlPages.filter((p) => p.startsWith('papers/') && p !== 'papers/papers.html');
  const entries = papers.map((p) => {
    const u = BASE + encPath(p);
    return `  <entry>\n    <title>${xmlEsc(pageTitle(p))}</title>\n    <link href="${u}"/>\n    <id>${u}</id>\n    <updated>${BUILD_DATE}T00:00:00Z</updated>\n  </entry>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n  <title>${xmlEsc(manifest.site.name)} — working preprints</title>\n  <link href="${BASE}papers/papers.html"/>\n  <link rel="self" href="${BASE}feed.xml"/>\n  <id>${BASE}papers/papers.html</id>\n  <updated>${BUILD_DATE}T00:00:00Z</updated>\n  <author><name>${xmlEsc(manifest.site.author)}</name></author>\n${entries.join('\n')}\n</feed>\n`;
}
function aboutObject() {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: manifest.site.name,
    alternateName: manifest.site.brand,
    applicationCategory: 'HealthApplication',
    operatingSystem: 'Any (modern web browser)',
    softwareVersion: manifest.version,
    url: manifest.site.url,
    codeRepository: manifest.site.repo,
    description: manifest.site.description,
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    license: manifest.site.licenseUrl,
    author: { '@type': 'Person', name: manifest.site.author },
    disclaimer: manifest.site.intendedUse,
    featureList: ['100% local — no network, no upload, no account', 'Evidence-graded metrics (every number carries a trust badge)', ...served.map((n) => `${n.id}: ${n.signal} — ${n.summary}`)],
    softwareHelp: guided.map((n) => ({ '@type': 'WebPage', name: `${n.id} technical reference`, url: manifest.site.url + encodeURI(n.guide) }))
  };
}
function buildAbout() {
  return JSON.stringify(aboutObject(), null, 2) + '\n';
}
function buildLlms() {
  const L = [
    `# ${manifest.site.name}`,
    '',
    `> ${manifest.site.description}`,
    '',
    `Repository: ${manifest.site.repo} · License: ${manifest.site.license} · Author: ${manifest.site.author}`,
    '',
    '## Reference guides (per node)'
  ];
  for (const n of guided) L.push(`- [${n.id}](${manifest.site.url}${encodeURI(n.guide)}): ${n.signal} — ${n.summary}`);
  L.push('', '## Overview');
  for (const c of manifest.content) L.push(`- [${c.label}](${manifest.site.url}${encodeURI(c.href)})`);
  L.push('', '## Authoritative context (source repository)');
  for (const d of manifest.authoritativeContext) L.push(`- [${d.title}](${manifest.site.repo}/blob/main/${encodeURI(d.repoPath)}): ${d.note}`);
  L.push('', `Full concatenated context: ${manifest.site.url}llms-full.txt`, '');
  return L.join('\n');
}
function buildLlmsFull() {
  let out = `# ${manifest.site.brand} — concatenated authoritative context\n# Generated ${BUILD_DATE}. Public docs only (the internal build/gate constitution CLAUDE.md is intentionally excluded).\n\n`;
  for (const d of manifest.authoritativeContext) {
    let body;
    try {
      // STAMPED, not raw-from-disk. README.md is BOTH an authoritativeContext source AND a Phase-3
      // stamp target, so reading its bytes here would fold in whatever version the PREVIOUS run left
      // behind — see the applyStamp header note. Stamping the text we concatenate makes this artifact
      // a pure function of (source text, canonical version), independent of phase order.
      body = applyStamp(d.repoPath, readFileSync(join(ROOT, d.repoPath), 'utf8'));
    } catch {
      body = `(not found: ${d.repoPath})`;
    }
    out += `\n\n${'='.repeat(78)}\n# ${d.title} — ${d.repoPath}\n${'='.repeat(78)}\n\n${body}`;
  }
  return out;
}
const artifacts = { 'sitemap.xml': buildSitemap(), 'robots.txt': buildRobots(), 'feed.xml': buildFeed(), 'about.json': buildAbout(), 'llms.txt': buildLlms(), 'llms-full.txt': buildLlmsFull() };

/* Every repo path a release run of this tool can rewrite: the generated artifacts under the deploy
   dir, plus every Phase-3 version-stamp target (README.md, index.html and its docs/ twin).
   Derived from the SAME `artifacts` map and `stampRules` the run uses — not a second list — so a
   new artifact or stamp target is covered the moment it is added there.
   Deliberately lists every MANAGED path, not only the ones that changed this run: `git add` on an
   unchanged file is a no-op, and listing only the changed set makes the line non-idempotent (run
   the tool twice and the second, shorter list silently drops the first run's files). Quoted where
   a path contains a space so the line pastes as-is. Explicit paths; never `git add -A` (§👥.2). */
function releaseSurfaces() {
  const q = (p) => (/\s/.test(p) ? `"${p}"` : p);
  return [...Object.keys(artifacts).map((n) => `${DEPLOY_REL}/${n}`), ...stampRules.map(([rel]) => rel)].sort().map(q);
}
for (const [name, content] of Object.entries(artifacts)) {
  OWNED.add(name);
  const dest = join(DEPLOY, name);
  const cur = existsSync(dest) ? readFileSync(dest, 'utf8') : null;
  if (cur !== content) {
    if (CHECK) log.stale.push(name);
    else writeFileSync(dest, content);
  }
}

// ── PHASE 3 — project suite.manifest.json version into the human/discovery surfaces ─────────
//   CONTROLLED-RELEASES-FOLLOWUPS F2. suite.manifest.json is canonical (release.mjs stamps it +
//   CITATION.cff); this projects that ONE version into README + index.html (root & docs twin) so the
//   release-ledger check-6 stamp-parity gate has real surfaces to compare. Each rule UPDATES an existing
//   marker's number in place — it never INSERTS a marker (introduce a new marker by hand once, then this
//   maintains it), so a surface that lost its marker stays lost and check-6 reds it as `unstamped`.
//   VERSION / stampRules / applyStamp are declared ABOVE Phase 2 (which consumes them); this phase is
//   where they are WRITTEN to disk.
for (const [rel] of stampRules) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) {
    log.missingRoot.push(rel);
    continue;
  }
  OWNED.add(rel);
  const orig = readFileSync(abs, 'utf8');
  const txt = applyStamp(rel, orig);
  if (txt !== orig) {
    if (CHECK) log.stale.push(rel);
    else {
      writeFileSync(abs, txt);
      log.stamp.push(rel);
    }
  }
}

// ── report ──────────────────────────────────────────────────────────────────
/* The self-test judges made-up text. It runs as `--check` does up to here, so it writes nothing, and a
   tool that cannot load its inputs or read the pages has no green self-test. The drift rules have their
   own legs in the probe `buildDocsDriftProbe` (tests/run-tests.mjs), which plants one fault at a time. */
if (SELFTEST) {
  const code = `x('<a href="gone.html">G</a>')`;
  const hash = createHash('sha256').update(code).digest('base64');
  const page = (js) => `<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${hash}'"><a href="gone.html">G</a><script>${js}</script><a href="kept.html">K</a>`;
  const out = delinkText(page(code), (h) => h === 'gone.html', 'off');
  const legs = [
    ['a dropped link in the page text becomes a span', out.includes('"><span class="off">G</span><script>')],
    ['a kept link stays a link', out.endsWith('<a href="kept.html">K</a>')],
    ['a link inside a script stays as it is', out.includes(`<script>${code}</script>`)],
    ['the policy accepts the script after the change of the page', refusedScripts(out) === 0],
    ['a changed script is counted as refused', refusedScripts(page(code + ';')) === 1],
    ['a changed inlined module is counted as refused', refusedScripts(page(code) + '<script data-inline-src="x.js">1</script>') === 1],
    ['a script from a file is not counted', refusedScripts(page(code) + '<script src="x.js"></script>') === 0],
    ['a data block is not a script that runs', refusedScripts(page(code) + '<script type="application/ld+json">{}</script>') === 0],
    ['a page with no hash in its policy gives 0', refusedScripts('<script>1</script>') === 0],
    ['an escaped space in a link is a space in the file name', decodedHref('A%20B.html') === 'A B.html'],
    ['a broken escape stays as written', decodedHref('A%2.html') === 'A%2.html'],
    ['two demo files are read from the source', demoFilesOf("var DEMO_FILES = ['a_PLD.edf', 'a_EVE.edf'];").join() === 'a_PLD.edf,a_EVE.edf'],
    ['a source with no list gives no file', demoFilesOf('var OTHER = 1;').length === 0],
    ['a list with no EDF name gives no file', demoFilesOf("var DEMO_FILES = ['a.csv'];").length === 0],
    ['one unreadable name makes the whole list unreadable', demoFilesOf(`var DEMO_FILES = ['a_PLD.edf', "a_SA2.edf"];`).length === 0],
    ['a path outside the folder is not a file name', demoFilesOf("var DEMO_FILES = ['../a.edf'];").length === 0],
    ['a guide link with an escaped space stays a link', mechanicalDelink('<a href="ECGDex%20Reference.html">G</a>', '').startsWith('<a ')],
    ['CONTROL: a link to a page that is not served becomes a span', mechanicalDelink('<a href="No%20Such%20Page.html">G</a>', '').startsWith('<span ')],
    ['an unknown flag is refused', !checkArgv(['--chek'], ARGV).ok],
    ['CONTROL: the call of package.json is accepted', checkArgv(['--check'], ARGV).ok]
  ];
  const bad = legs.filter((l) => !l[1]);
  for (const [name] of bad) console.error(`✗ ${name}`);
  console.log(bad.length ? `build-docs: ${bad.length} of ${legs.length} selftests failed` : `all ${legs.length} selftests passed`);
  process.exit(bad.length ? 1 : 0);
}
if (LIST_OWNED) {
  for (const rel of Array.from(OWNED).sort()) console.log(rel.startsWith('docs/') ? rel : DEPLOY_REL + '/' + rel);
  process.exit(0);
}
if (log.countDrift.length) {
  console.error(`STATED COUNT DRIFT (${log.countDrift.length}): ${log.countDrift.join('; ')} — fix the number or the links`);
  if (CHECK) process.exit(1);
}
if (log.ldNoAnchor.length) console.error(`APP JSON-LD NOT PLACED (${log.ldNoAnchor.length}): ${log.ldNoAnchor.join(', ')} — the bundle carries no meta:auto block yet; rebuild it from its source`);
if (log.handVer.length) {
  console.error(`HAND-TYPED VERSION (${log.handVer.length}): ${log.handVer.join(', ')} — the stamped footer carries the version; delete the typed one (§📦)`);
  if (CHECK) process.exit(1);
}
if (CHECK) {
  if (log.stale.length) {
    console.error(`STALE (${log.stale.length}): ${log.stale.join(', ')}`);
    console.error('run: node tools/build-docs.mjs');
    process.exit(1);
  }
  console.log(
    `docs/ current — ${htmlPages.length} pages, ${assetFiles.length} assets, ${Object.keys(artifacts).length} artifacts, ${log.preserve.length} preserved (${[...PRESERVE].join(', ') || 'none'})`
  );
} else {
  console.log(`Phase 0 (head meta): projected roster meta into ${log.meta.length} guide/content page(s)${log.meta.length ? ' (' + log.meta.length + ' updated)' : ' (all current)'}`);
  console.log(`Phase 1a (pages):  copied ${log.copy.length}, de-linked ${log.delink.length}, preserved ${log.preserve.length} (${[...PRESERVE].join(', ') || 'none'})`);
  if (log.preserve.length) console.log(`  ⚠ preserved (editorial de-link — re-apply manually if you edited its source, or --force-delink): ${log.preserve.join(', ')}`);
  console.log(`Phase 1b (assets): synced ${log.asset.length} of ${assetFiles.length} (css/js/img)`);
  console.log(`Phase 2 (artifacts): (re)generated ${Object.keys(artifacts).length}`);
  console.log(`Phase 3 (version stamp): projected v${VERSION} into ${log.stamp.length} surface(s)${log.stamp.length ? ' (' + log.stamp.join(', ') + ')' : ''}`);
  // ── what to stage ───────────────────────────────────────────────────────────
  //   This tool is the ONLY place that knows which paths it writes, so it is the only honest place
  //   to print the stage list. tools/release.mjs used to carry a hand-maintained copy, and it had
  //   drifted: it omitted sitemap.xml / feed.xml / llms-full.txt and docs/index.html. Following it
  //   literally produced a release commit missing four files that this run had just rewritten —
  //   and `--check` could not catch it, because --check reads the WORKING TREE (where they were
  //   already correct) while CI checks out the COMMIT (where they were absent).
  //   Derived from the same `artifacts` map and `log.stamp` the run actually used, so adding an
  //   artifact cannot silently fall out of the list. Explicit paths, never `git add -A` (§👥.2).
  console.log(`\nStage exactly what this run wrote:\n    git add ${releaseSurfaces().join(' ')}`);
}
