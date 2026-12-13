#!/usr/bin/env node
/*
 * tools/guide-anchor-audit.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * REFERENCE-GUIDE-AUDIT dimension 5, mechanised — the third sibling of `severity-ladder-audit.mjs`
 * (dim 3) and `formula-constant-audit.mjs` (dim 2). Dimension 5 asks that nothing in a guide points at
 * nothing: every `href="#x"` resolves to a real `id`, no `id` is duplicated, every section is reachable
 * from the nav, and every abbreviation in the section map is both defined and points somewhere real.
 *
 * WHY THIS ONE EARNS A TOOL: the defect it finds is created by REMOVING things. `BP`/`SBP`/`DBP` pointed
 * at a `profile` section deleted on 2026-06-23 when the BP-projection metric was hard-nulled — the
 * section went, the jump-links did not, and a reader clicking them in the abbreviation index went
 * nowhere for two months. Nothing else in the repo can see that: the metric registry has no opinion on
 * anchors, and `cohesion-badges` walks cards, not links.
 *
 * ⚠️ SCRIPTS ARE EXCLUDED, AND THAT IS NOT OPTIONAL. A first pass reported one dead anchor in EVERY
 * guide, all identical: `href="#'+target+'"` — a runtime-built href inside a `<script>`, i.e. JavaScript
 * string concatenation, not markup. Seven false positives from one missing exclusion. Anything matching
 * markup patterns must strip `<script>` blocks first or it is reading code as content.
 *
 * ⚠️ DECODE BEFORE COMPARING KEYS. The abbreviation list stores `SpO₂`, the section map may store
 * the same key differently, and a naive comparison reports both as "mapped but undefined". Measured: an
 * un-decoded pass claimed 6 undefined entries where exactly 1 was real — five were escape artefacts.
 * The tool decodes `\uXXXX` and `&#xNN;` on BOTH sides before comparing.
 *
 * ⚠️ EVERY QUOTING STYLE COUNTS, AND AN EMPTY READ IS A REFUSAL (Shrike 548). HTML follows `href='#x'`
 * and `href=#x` the same as `href="#x"`, so the scan reads all three; a double-quote-only scan never
 * saw a single-quoted link to a deleted section. A guide that yields no link and no id, a `<script>`
 * that never closes (the scanner drops the tail after it), or a section map with no parsable list is
 * REFUSED by name, never `0 defect(s)`. A sweep that refuses a guide, or finds none, exits 2.
 * The served copies under `docs/` are built from the root guides and sit outside this count.
 *
 *     node tools/guide-anchor-audit.mjs            # sweep every guide
 *     node tools/guide-anchor-audit.mjs --selftest
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { selfTest as stripSelfTest, stripElement } from './strip-markup.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { escapeRe } from './regex-escape-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function decodeKey(t) {
  return String(t)
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(Number.parseInt(h, 16)));
}

/* Delegates to the shared index scanner. It used to be a regex HERE, and it was wrong three times —
   each fix satisfied the previous CodeQL example and left the class open (`</script >`, then
   `</script foo>`). See `tools/strip-markup.mjs` for why scanning replaced pattern-matching and what a
   leak costs this specific tool: the seven phantom dead links it was built to remove. */
export function stripScripts(html) {
  return stripElement(html, 'script');
}

/**
 * Every value of attribute `name` in `src`: double-quoted, single-quoted or unquoted. The name must
 * follow whitespace or a quote, so `data-id` is not `id`.
 */
export function attrValues(src, name) {
  const re = new RegExp(`(?<=[\\s"'])${escapeRe(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, 'gi');
  return [...String(src).matchAll(re)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** True when a `<script>` never closes, so the shared scanner drops every byte after it. */
export function scriptTruncates(html) {
  const end = '\u0000guide-anchor-audit-end';
  return !stripElement(String(html) + end, 'script').endsWith(end);
}

export function auditGuide(html) {
  const body = stripScripts(html);
  const idList = attrValues(body, 'id').filter(Boolean);
  const ids = new Set(idList);
  const allIds = new Set(attrValues(html, 'id').filter(Boolean));
  const hrefs = attrValues(body, 'href')
    .filter((h) => h.startsWith('#'))
    .map((h) => h.slice(1))
    .filter(Boolean);
  const dead = [...new Set(hrefs.filter((h) => !ids.has(h)))].sort();
  const dup = [...ids].filter((i) => idList.filter((x) => x === i).length > 1);

  /* Abbreviation index: keys decoded on both sides, targets checked against the FULL id set (a jump may
     legitimately target a section whose id lives inside a scripted region of the document). */
  const abbrsRaw = /\babbrs\s*=\s*\[([\s\S]*?)\]\s*;/.exec(html);
  const mapRaw = /abbrSectionMap\s*=\s*\{([\s\S]*?)\}\s*;/.exec(html);
  const defined = new Set(abbrsRaw ? [...abbrsRaw[1].matchAll(/\["([^"]+)"/g)].map((m) => decodeKey(m[1])) : []);
  const mapped = mapRaw ? [...mapRaw[1].matchAll(/["']([^"']+)["']\s*:\s*["']([^"']+)["']/g)].map((m) => [decodeKey(m[1]), m[2]]) : [];
  const undefinedAbbr = mapped.filter(([k]) => defined.size && !defined.has(k)).map(([k]) => k);
  const deadAbbr = mapped.filter(([, v]) => !allIds.has(v));

  /* A read that found nothing to check is a refusal, never a clean guide. */
  const refused = [];
  if (scriptTruncates(html)) refused.push('a <script> never closes, so the tail after it went unread');
  if (!hrefs.length && !ids.size) refused.push('the guide holds no link and no id');
  if (mapped.length && !defined.size) refused.push(`the section map holds ${mapped.length} key(s), but no abbreviation list parsed`);

  return { links: hrefs.length, ids: ids.size, dead, dup, abbrs: defined.size, mapped: mapped.length, undefinedAbbr, deadAbbr, refused };
}

/** The sweep over every guide that `list()` names. `read(name)` gives its text. Exit 0, 1 on a defect, 2 on a refusal. */
export function sweep({ list, read, log = console.log }) {
  const guides = list()
    .filter((f) => /Reference\.html$/.test(f))
    .sort();
  let bad = 0;
  let refusedN = 0;
  log(`DENOMINATOR: ${guides.length} guide(s)\n`);
  for (const g of guides) {
    const r = auditGuide(read(g));
    if (r.refused.length) {
      refusedN++;
      log(`  ${g.padEnd(26)} REFUSED: ${r.refused.join('; ')}`);
      continue;
    }
    const n = r.dead.length + r.dup.length + r.undefinedAbbr.length + r.deadAbbr.length;
    bad += n;
    log(`  ${g.padEnd(26)} ${String(r.links).padStart(4)} links · ${String(r.ids).padStart(3)} ids · ${String(r.abbrs).padStart(3)} abbrs · ${String(r.mapped).padStart(3)} mapped · ${n} defect(s)`);
    if (r.dead.length) log(`        DEAD LINK      : ${JSON.stringify(r.dead.slice(0, 6))}`);
    if (r.dup.length) log(`        DUPLICATE id   : ${JSON.stringify(r.dup.slice(0, 6))}`);
    if (r.undefinedAbbr.length) log(`        MAPPED, UNDEFINED: ${JSON.stringify(r.undefinedAbbr.slice(0, 6))}`);
    if (r.deadAbbr.length) log(`        ABBR -> MISSING id: ${JSON.stringify(r.deadAbbr.slice(0, 6))}`);
  }
  const readN = guides.length - refusedN;
  log(`\n${bad} dimension-5 defect(s) across ${readN} guide(s) read.`);
  if (refusedN) log(`${refusedN} guide(s) could not be read, so their defects are unknown.`);
  if (!guides.length) log('No guide found: the sweep examined nothing.');
  if (refusedN || !guides.length) return 2;
  return bad === 0 ? 0 : 1;
}

function main() {
  return sweep({ list: () => readdirSync(ROOT), read: (g) => readFileSync(join(ROOT, g), 'utf8') });
}

/* ⚠️ THE FLAG IS `--selftest`, UNHYPHENATED, AND THAT IS LOAD-BEARING — `--self-test` is accepted only
   as an alias. Both the CI step (`tests.yml`, "Analysis-tool selftests", a `grep -rln -- '--selftest'`
   loop) and `tools/selftest-all.mjs` DISCOVER tools by that literal. This file originally spelled it
   hyphenated and used `===`, so it matched neither discovery form and was silently NOT ENROLLED: 44
   tools ran, this one never did, and its absence was indistinguishable from it passing. The CI step's
   "refuse a run finding fewer than ten" floor cannot see it either — the floor was met by the other 44.
   The banner must also read `all N selftests passed`: that is the string the runner parses for the
   COUNT, and a count is what makes a suite silently shrinking from 12 legs to 3 visible. */
if ((process.argv.includes('--selftest') || process.argv.includes('--self-test')) && isCliEntry(import.meta.url)) {
  let legs = 0;
  const eq = (c, m) => {
    legs++;
    if (!c) {
      console.error('SELF-TEST FAIL: ' + m);
      process.exit(1);
    }
  };
  const q = String.fromCharCode(34);
  eq(stripScripts(`<a href=${q}#real${q}></a><scr${'ipt'}>x='#'+t</scr${'ipt'}>`).includes('#real'), 'markup survives script strip');
  eq(!stripScripts(`<scr${'ipt'}>href=${q}#'+t+'${q}</scr${'ipt'}>`).includes("'+t+'"), 'runtime-built href is NOT read as markup');
  eq(!stripScripts(`<scr${'ipt'}>href=${q}#'+t+'${q}</scr${'ipt'} >`).includes("'+t+'"), 'SPACED closing tag </script > is still stripped');
  eq(!stripScripts(`<scr${'ipt'}>href=${q}#'+t+'${q}</scr${'ipt'} foo>`).includes("'+t+'"), 'ATTRIBUTED closing tag </script foo> is stripped');
  /* 12 → 27 when `elementBlocks` and the `</scriptable>`-in-a-body leg were added (2026-09-28), then
     27 → 42 when `stripTags` moved in beside them (2026-11-07) and brought 15 legs of its own. The
     count is pinned HERE, in a consumer, so it is bumped deliberately rather than loosened — but note
     the coupling: every leg added to the shared module reds this file, and `strip-markup --selftest` is
     already enrolled in `selftest-all` and CI's discovery loop, so a shrinking suite there is visible at
     the source without a second copy of the number. Left as a pin because narrowing someone else's
     deliberate assertion is not this unit's call. */
  eq(stripSelfTest() === 42, "the shared scanner's own 42 legs pass");
  eq(!stripScripts(`<a href=${q}#s${q}></a><scr${'ipt'}>href=${q}#'+t+'${q}`).includes("'+t+'"), 'UNCLOSED script truncates rather than leaking its tail');
  eq(stripScripts(`<a href=${q}#s${q}></a><scr${'ipt'}>x</scr${'ipt'}>`).includes('#s'), 'real markup before a script survives');
  eq(decodeKey('SpO\\u2082') === 'SpO₂', 'backslash-u decoded');
  eq(decodeKey('SpO&#x2082;') === 'SpO₂', 'numeric entity decoded');
  const good = auditGuide(`<a href=${q}#s${q}></a><div id=${q}s${q}></div>`);
  eq(good.dead.length === 0 && good.dup.length === 0, 'clean doc reports clean');
  const dead = auditGuide(`<a href=${q}#gone${q}></a><div id=${q}s${q}></div>`);
  eq(dead.dead.length === 1 && dead.dead[0] === 'gone', 'dead link found');
  const dupd = auditGuide(`<div id=${q}s${q}></div><div id=${q}s${q}></div>`);
  eq(dupd.dup.length === 1, 'duplicate id found');
  /* Shrike 548: every quoting style, and a read that found nothing is a refusal. */
  const ap = String.fromCharCode(39);
  const sq = auditGuide(`<div id=${ap}s${ap}></div><a href=${ap}#gone${ap}>x</a>`);
  eq(sq.links === 1 && sq.dead.join() === 'gone', 'a single-quoted link to an absent id is dead');
  const uq = auditGuide('<div id=s></div><a href=#gone>x</a>');
  eq(uq.links === 1 && uq.dead.join() === 'gone', 'an unquoted link to an absent id is dead');
  eq(auditGuide(`<div id=${ap}s${ap}></div><a href=${q}#s${q}>x</a>`).dead.length === 0, 'a double-quoted link to a single-quoted id resolves');
  eq(auditGuide(`<div id=s></div><div id=${q}s${q}></div><a href=#s>x</a>`).dup.join() === 's', 'a duplicate id across quoting styles is found');
  eq(auditGuide(`<div data-id=${q}s${q}></div><a href=${q}#s${q}>x</a>`).dead.join() === 's', 'data-id is not an id');
  eq(auditGuide(`<a href=${q}https://x.invalid/#s${q}>x</a><div id=${q}s${q}></div>`).links === 0, 'an off-page href is no anchor');
  eq(/no link and no id/.test(auditGuide('').refused.join()), 'an empty document is refused');
  eq(/no link and no id/.test(auditGuide('not a guide').refused.join()), 'a non-HTML text is refused');
  eq(good.refused.length === 0, 'a clean guide is not refused');
  const trunc = auditGuide(`<div id=${q}s${q}></div><scr${'ipt'}>x<a href=${q}#gone${q}>y</a>`);
  eq(/never closes/.test(trunc.refused.join()), 'an unclosed script is refused, not read in part');
  eq(!scriptTruncates(`<scr${'ipt'}>x</scr${'ipt'}><a href=${q}#s${q}></a>`), 'a closed script does not truncate');
  const noList = auditGuide(`<div id=${q}s${q}></div><a href=${q}#s${q}>x</a><scr${'ipt'}>const abbrSectionMap = {${q}SpO2${q}:${q}s${q}};</scr${'ipt'}>`);
  eq(/section map holds 1 key/.test(noList.refused.join()), 'a section map with no parsable list is refused');
  const docs = { 'A Reference.html': `<a href=${q}#s${q}></a><div id=${q}s${q}></div>`, 'B Reference.html': '', 'notes.md': '' };
  const out = [];
  const code = sweep({ list: () => Object.keys(docs), read: (g) => docs[g], log: (l) => out.push(l) });
  eq(code === 2 && out.some((l) => /B Reference\.html\s+REFUSED/.test(l)), 'a sweep with a refused guide exits 2 and names it');
  eq(out.some((l) => /across 1 guide\(s\) read/.test(l)) && out.some((l) => /^1 guide\(s\) could not be read/.test(l)), 'the sweep counts the guides it read apart from the refused ones');
  eq(sweep({ list: () => [], read: () => '', log: () => {} }) === 2, 'a sweep that finds no guide exits 2');
  eq(sweep({ list: () => ['A Reference.html'], read: (g) => docs[g], log: () => {} }) === 0, 'a sweep of clean guides exits 0');
  eq(sweep({ list: () => ['D Reference.html'], read: () => `<a href=${ap}#gone${ap}></a><div id=s></div>`, log: () => {} }) === 1, 'a sweep with a defect exits 1');
  console.log(`all ${legs} selftests passed`);
  process.exit(0);
}
if (isCliEntry(import.meta.url)) process.exit(main());
