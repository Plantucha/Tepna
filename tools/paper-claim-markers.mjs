#!/usr/bin/env node
/*
 * paper-claim-markers.mjs — which published papers bind a number to a committed artifact.
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * A PUBLISHED NUMBER THAT NO MARKER BINDS IS PROSE, AND NO GATE READS PROSE.
 * Residue row `2026-11-08-twenty-papers-carry-no-claim-marker-and-the-resolver-skips-papers` has two
 * halves. The READER half landed as #4815: `tools/table-provenance-core.mjs` now lists `papers` in
 * `STAMP_ROOTS`, so a stamp inside a paper is read. The WRITER half is this one: 20 of the 23 papers
 * carry no `CLAIM` marker and no `TABLE-PROVENANCE` stamp, so the suite's resolver has nothing to
 * resolve there, and the row recorded that debt as unmeasured rather than wrong.
 *
 * THIS GATE MEASURES THE DEBT AND STOPS IT GROWING. It writes no marker, because each marker needs a
 * reader to bind one number to one committed artifact, and a wrong binding publishes a wrong
 * provenance. So today's unmarked set is FROZEN, and the gate reds on a paper the baseline does not
 * hold. The baseline may only SHRINK, which `--base` enforces against the ref.
 *
 *   node tools/paper-claim-markers.mjs                      # check
 *   node tools/paper-claim-markers.mjs --base origin/main    # …and refuse baseline GROWTH
 *   node tools/paper-claim-markers.mjs --json                # one tepna.verdict/1
 *   node tools/paper-claim-markers.mjs --verdict-sample      # the verdict shape, examining nothing
 *   node tools/paper-claim-markers.mjs --work-list           # the unmarked papers, the artifact each could bind to, and what produced each
 *   node tools/paper-claim-markers.mjs --write-baseline      # freeze today's unmarked set
 *   node tools/paper-claim-markers.mjs --selftest
 *
 * THE POPULATION, AND WHY EVERY EXCLUSION SHRINKS THE FINDING SET. Eligible is each `papers/*.html`
 * file. Three classes leave the checked set with a named reason, and each withholds judgement:
 *
 *   | class                            | why this screen cannot decide it |
 *   |----------------------------------|----------------------------------|
 *   | `no-published-number`            | the body states no number, so there is nothing for a marker to bind |
 *   | `declared-not-a-paper`           | a reader declared the page a tool or an index, not a paper |
 *   | `declared-no-empirical-claim`    | a reader declared the page a perspective that states no result |
 *
 * THE INDEX IS CHECKED SINCE 2026-12-05 (PP-3). `papers/papers.html` was a fourth class, `index-page`,
 * on the ground that it publishes no result of its own. Its cards restate each paper's numbers, and
 * 15 cards went stale in five weeks with no gate to report it. So the index now carries markers too,
 * each one an HTML comment directly before the digits it binds, and `indexUnbound` reds a marker
 * whose next visible number differs from its value. The suite's resolver holds the value to the record.
 *
 * A HIDDEN MARKER IS HELD TO ITS NEIGHBOUR IN EVERY PAPER (row
 * `2026-12-08-paper-claim-markers-no-leg-holds-a-paper-marker-to-its-prose`). A paper prints the
 * marker itself, so the figure a reader sees IS the marker's value, and the suite's resolver holds
 * that value to the record. A marker inside an HTML comment prints nothing, so an edited figure
 * beside it keeps a PASS. `commentMarkerUnbound` applies the index rule to those markers in every
 * paper. The index keeps one extra leg, because the index prints no marker of its own.
 *
 * THE LAST TWO ARE DECLARED, AND THE FIRST ONE IS COMPUTED. Residue row
 * `2026-11-29-publishesnumber-counts-markup-digits-so-two-papers-cannot-leave-the-baseline` measured
 * two pages whose every digit token is a section number, a version string, a product name, a licence
 * identifier or an undecoded entity. The number screen ruled both in, so each one sat in the baseline
 * owing a marker for a result it never published, and no marker could ever retire the key. The row
 * sized the fix at six carve-outs inside `publishesNumber`, and six regexes that infer a page's intent
 * from its markup need a seventh for the next perspective page. So the gate takes a DECLARATION
 * instead: `tools/paper-claim-marker-baseline.json` carries a `declared` map, one entry per page, each
 * with a reason from `DECLARED_REASONS`, the evidence, who declared it and when.
 *
 * A DECLARATION IS DATA A READER CAN CHECK, AND THE TREE CAN FALSIFY IT. A page that binds a number
 * with a `CLAIM` marker or a resolving stamp states a result, so a declaration that it publishes none
 * is WRONG and reds. A malformed declaration excludes nothing: the page stays CHECKED and the gate
 * reds, because an unreadable declaration must never be the thing that removes a paper from the
 * census. A declared key that names no paper reds, and a page both declared and baselined reds, so the
 * two maps can never disagree in silence. Appending a declaration is REPORTED, never refused — a
 * reader's dated assertion arrives in a diff with its reason, and this gate cannot judge intent. The
 * `unmarked` ratchet keeps its refusal, because a new unmarked paper is a new DEBT.
 *
 * THE NUMBER SCREEN IS DELIBERATELY NARROW. A four-digit year, an ISO date and an in-repo `<code>`
 * pointer are not published results, and the reference list is the other papers' numbers, not this
 * paper's. All four are removed before the screen reads a digit. A version string (`v1.2.3`) would
 * read as a number, which widens the CHECKED set and can only cost the gate a finding it must then
 * justify — it cannot hide one.
 *
 * A DESTINATION IS A PATH IN THE TREE, AND THE WORK LIST MUST NOT SEND A READER TO THE WRONG ONE.
 * Measured at `f45cc1e80`: `declaredPaper` prefixed `papers/` onto every bare name a record wrote, so
 * the three `tch-firmware-reference-*` records — which publish into `sensor-trio-night.html`, a page
 * the repository root carries — read as a paper that does not exist. The work list reported three
 * `which no paper file carries` warnings about a file that is there, and the singular/plural rule
 * offered all three as leads on `papers/sensor-trio-nights.html`. `papers/cpap-flow-reference.html`
 * carried the same three as token leads, on the shared word `reference`. So the tree decides a
 * destination, a declaration decides a token lead, and a record stating `supersededFigure` says so
 * beside its own lead. The work list now names one bindable paper where it named two.
 *
 * THE PAPER NAMES ITS PRODUCER, AND A COINCIDENT VALUE DOES NOT. Every lead this file knew read a
 * RECORD: a declared destination, or a shared slug token. No record names any of the 19 baselined
 * papers, and a grep over all 19 finds no `analysis/` path, so the work list offered 0 leads for 19
 * papers and would have kept doing so. Two further leads were measured at `ca2fdab90`, and one
 * survived.
 *
 * REFUTED — A LEAD KEYED ON THE VALUE. Match every number a paper states against every numeric leaf
 * of the 23 committed records under `analysis/` (4031 distinct values). 18 of the 19 papers return at
 * least one hit, `papers/dead-ends.html` returns 106 over 242 stated numbers, and its top hits bind a
 * published figure to an H10 accelerometer epoch standard deviation. This is CLAUDE.md §∅'s
 * value-keyed detector, which flags every singleton, so it is not in this file.
 *
 * KEPT — THE PRODUCER THE MASTHEAD DECLARES. 11 of the 19 name an artifact the tree carries, and the
 * work list prints it with the cost of re-running it: a `node-tool` re-runs here, an `analysis-page`
 * needs a browser over the corpus. That names the artifact whose output a reader commits as a record
 * and then binds. The other 8 declare none, which is a finding about the paper, not about the marker.
 *
 * A MALFORMED STAMP IS NOT A MARKER. `parseStamps` reports a stamp with no `producer=`, no `output=`
 * or no table above it as malformed, and this gate counts it as absent, because a marker that the
 * resolver refuses binds nothing. The paper's finding line names it, so the two cases never read alike.
 *
 * ⚠️ WHAT A BASELINED PAPER IS NOT. It is not approved. It is GRANDFATHERED, and the only legal way to
 * retire a key is to bind one of its numbers with a marker the suite resolves, or to drop the paper.
 * A key that names no file reds: a baseline that describes a tree which no longer exists has stopped
 * measuring anything.
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). `--write-baseline` rewrites
 * `tools/paper-claim-marker-baseline.json`, a TRACKED ratchet that `verify:paper-claim-markers` judges
 * against `--base`. A run launched from another worktree would freeze the baseline in a tree no PR of
 * this unit carries. It resolves the write tree through `writeRootOrDie` at the write site. Every other
 * mode writes nothing and keeps its reach.
 *
 * THE JUDGE READING (§6 of the same brief). The gate reads the papers and the baseline of the tree it
 * resolves, and it reads the same baseline at `--base`. A run launched from another worktree judged
 * the papers of this checkout and reported PASS for that one. The ratchet run now refuses with exit 2.
 * `--work-list` prints a list and no verdict, so it keeps its reach.
 */

import { execFileSync, execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { stripElement, stripTags } from './strip-markup.mjs';
import { parseStamps } from './table-provenance-core.mjs';
import { mergeBaseOf, withMadeUpHistory } from './merge-base.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';

let ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
export const BASELINE_PATH = 'tools/paper-claim-marker-baseline.json';
export const DECLARED_REASONS = ['not-a-paper', 'no-empirical-claim'];
export const DECLARED_FIELDS = ['reason', 'why', 'declaredBy', 'declared'];
export const EXCLUSION_REASONS = ['no-published-number', ...DECLARED_REASONS.map((r) => `declared-${r}`)];
export const INDEX_PAGE = 'papers/papers.html';
export const ARTIFACT_DIR = 'analysis/published-numbers';
export const DECLARED_NOTE =
  "A reader's dated declaration that the page publishes no result a CLAIM marker could bind, with the page's own words as the evidence. Each entry states a reason from DECLARED_REASONS, the evidence, who declared it and when. A declaration is falsifiable: a page that binds a number reds it, a malformed entry excludes nothing, and a key that names no paper reds.";
export const BASELINE_REASON = 'residue 2026-11-08-twenty-papers-carry-no-claim-marker-and-the-resolver-skips-papers · board #4527 CitB-1';

const REFS_RE = /<ol class="refs">[\s\S]*?<\/ol>/g;
const META_RE = /<p class="meta"[^>]*>([\s\S]*?)<\/p>/g;
/* The masthead's own words for what produced the paper, and the `·` that ends the declaration. */
const PRODUCER_RE = /(?:Analysis(?:\s+tools?)?|Benchmark harness)\s*:/i;
const SEPARATOR_RE = /\u00b7|&middot;/;
const PRODUCER_CODE_RE = /<code>([^<]+)<\/code>/g;
/* EVERY marker the page carries, bare or sourced. This half COUNTS nothing on its own: the suite
   resolves the sourced form alone, so a bare marker is read below as a marker that binds nothing.
   Row 2026-12-08-paper-claim-markers-a-bare-claim-marker-unmarks-a-paper. */
const CLAIM_RE = /CLAIM\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*(-?\d+(?:\.\d+)?)/g;
/* The RESOLVABLE form, copied term for term from the suite's `CLAIM_FROM` (`tests/run-tests.mjs`).
   The marker names the committed artifact and the key inside it, so one generic checker reads it. A
   marker with no `FROM` names no artifact, and no resolver anywhere reads it. */
const CLAIM_FROM_RE = /CLAIM\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*(-?\d+(?:\.\d+)?)\s+FROM\s+([^\s#`]+)#([A-Za-z0-9_./-]+)/g;
const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const YEAR_RE = /\b(?:19|20)\d{2}\b/g;
const NUMBER_RE = /\d+(?:\.\d+)?/;
/* A declaration states the day it was made. An unparsable date is no attribution, so it fails closed. */
const DECLARED_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The paper's own prose: no script, no style, no reference list, no in-repo `<code>` pointer, no markup.
 *
 * @param {string} html the page
 * @returns {string} the visible text, one line
 */
export function bodyText(html) {
  let s = stripElement(String(html || ''), 'script');
  s = stripElement(s, 'style');
  s = s.replace(REFS_RE, ' ');
  s = stripElement(s, 'code');
  return stripTags(s).replace(/\s+/g, ' ').trim();
}

/**
 * Does the body state a number a marker could bind? Years and ISO dates are stamps, not results.
 *
 * @param {string} body the paper's visible text
 * @returns {boolean}
 */
export function publishesNumber(body) {
  const s = String(body || '')
    .replace(ISO_DATE_RE, ' ')
    .replace(YEAR_RE, ' ');
  return NUMBER_RE.test(s);
}

/* A HIDDEN marker: one comment, then the digits it binds with no character between them. */
const HIDDEN_MARK_RE = /<!--\s*CLAIM\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*(-?\d+(?:\.\d+)?)\s+FROM\s+\S+\s*-->/g;
const MARK_DIGITS_RE = /^(&minus;|[\u2212+-])?(\d[\d,]*(?:\.\d+)?)/;

/**
 * The HIDDEN markers of one page that do not bind the number printed after them.
 *
 * A comment marker prints nothing, so a reader of the page never sees it. That makes it possible to
 * edit the visible digits and leave the marker, and the resolver would still read the marker as true.
 * So each hidden marker must stand directly before a number equal to its value. Every paper carries
 * this rule, because a hidden marker hides the same way wherever it sits.
 *
 * @param {string} html the page source
 * @returns {string[]} one line per hidden marker that binds nothing
 */
export function commentMarkerUnbound(html) {
  const src = String(html || '');
  const out = [];
  for (const m of src.matchAll(HIDDEN_MARK_RE)) {
    const tok = src.slice(m.index + m[0].length).match(MARK_DIGITS_RE);
    if (!tok) {
      out.push(`${m[1]} = ${m[2]} stands before no number`);
      continue;
    }
    const seen = Number(tok[2].replace(/,/g, '')) * (tok[1] && tok[1] !== '+' ? -1 : 1);
    if (seen !== Number(m[2])) out.push(`${m[1]} = ${m[2]} stands before ${tok[0]}`);
  }
  return out;
}

/**
 * The index markers that bind nothing, hidden or printed.
 *
 * The index prints no marker of its own, so a marker written there as visible text binds nothing a
 * reader can check, and this leg reports it. A paper prints its markers, so that leg belongs to the
 * index alone.
 *
 * @param {string} html the index source
 * @returns {string[]} one line per marker that binds nothing
 */
export function indexUnbound(html) {
  const src = String(html || '');
  const out = commentMarkerUnbound(src);
  const hidden = [...src.matchAll(new RegExp(HIDDEN_MARK_RE.source, 'g'))].length;
  const all = [...src.matchAll(new RegExp(CLAIM_RE.source, 'g'))].length;
  if (all !== hidden) out.push(`${all - hidden} marker(s) stand outside a comment, and the index prints no marker`);
  return out;
}

/**
 * A reader's dated declaration that one page publishes no result a marker could bind.
 *
 * FAIL CLOSED. Every field is required, the reason comes from the vocabulary and the date is ISO, so a
 * one-word entry excludes nothing. A malformed declaration returns no reason and a problem, and the
 * caller keeps the page in the checked set.
 *
 * @param {string} file a paper path
 * @param {Record<string, unknown>} declared the baseline's declared map
 * @returns {{reason: string|null, problem: string|null}}
 */
export function declaredExclusion(file, declared) {
  const d = declared && typeof declared === 'object' ? declared[file] : null;
  if (d === undefined || d === null) return { reason: null, problem: null };
  if (typeof d !== 'object' || Array.isArray(d)) return { reason: null, problem: `${file} — the declaration is not an object` };
  for (const f of DECLARED_FIELDS) {
    if (typeof d[f] !== 'string' || !d[f].trim()) return { reason: null, problem: `${file} — the declaration states no ${f}` };
  }
  if (!DECLARED_REASONS.includes(d.reason)) return { reason: null, problem: `${file} — "${d.reason}" is no declared reason: ${DECLARED_REASONS.join(' | ')}` };
  if (!DECLARED_DATE_RE.test(d.declared)) return { reason: null, problem: `${file} — "${d.declared}" is no ISO date, so the declaration carries no day` };
  return { reason: `declared-${d.reason}`, problem: null };
}

/**
 * One paper read for markers. Pure: the caller reads the file and supplies the declarations.
 *
 * @param {{file: string, text: string}} paper
 * @param {Record<string, unknown>} [declared] the baseline's declared map
 * @returns {{file: string, excluded: string|null, claims: string[], bareClaims: string[], stamps: number, malformedStamps: string[], marked: boolean, declarationProblem: string|null, declaredRedundant: boolean, unboundMarkers: string[]}}
 */
export function scanPaper({ file, text }, declared = {}) {
  const src = String(text || '');
  const out = {
    file,
    excluded: null,
    claims: [],
    bareClaims: /** @type {string[]} */ ([]),
    stamps: 0,
    malformedStamps: [],
    marked: false,
    declarationProblem: null,
    declaredRedundant: false,
    unboundMarkers: /** @type {string[]} */ ([])
  };
  out.unboundMarkers = file === INDEX_PAGE ? indexUnbound(src) : commentMarkerUnbound(src);
  const decl = declaredExclusion(file, declared);
  if (decl.problem) out.declarationProblem = decl.problem;
  if (decl.reason) {
    /* THE TREE FALSIFIES THE DECLARATION. A page that already binds a number states a result, so the
       gate reports the contradiction and reads the page normally rather than trusting the entry. */
    const bound = (src.match(new RegExp(CLAIM_RE.source, 'g')) || []).length + parseStamps(src, file).stamps.length;
    if (bound) out.declarationProblem = `${file} — the declaration states no published result, and the page binds ${bound} marker(s)`;
    else {
      /* The computed screen may already cover it, which costs nothing and is worth one notice. */
      out.declaredRedundant = !publishesNumber(bodyText(src));
      out.excluded = decl.reason;
      return out;
    }
  }
  if (!publishesNumber(bodyText(src))) {
    out.excluded = 'no-published-number';
    return out;
  }
  for (const m of src.matchAll(new RegExp(CLAIM_FROM_RE.source, 'g'))) out.claims.push(m[1]);
  /* A BARE MARKER BINDS NOTHING, so it never marks the paper. It reads like a mark and no resolver
     resolves it, which is worse than no marker at all, so the census reports it by name. */
  const sourcedAt = new RegExp(`^${CLAIM_FROM_RE.source}`);
  for (const m of src.matchAll(new RegExp(CLAIM_RE.source, 'g'))) {
    if (!sourcedAt.test(src.slice(m.index))) out.bareClaims.push(`${m[1]} = ${m[2]} names no FROM source, so no resolver reads it`);
  }
  const st = parseStamps(src, file);
  out.stamps = st.stamps.length;
  out.malformedStamps = st.malformed.slice();
  out.marked = out.claims.length > 0 || out.stamps > 0;
  return out;
}

/**
 * The artifacts an unmarked paper could bind to, by shared slug token. A HINT for the reader who
 * writes the marker, never a criterion: a shared token means the names agree, not that the numbers do.
 *
 * @param {string} file a paper path
 * @param {string[]} artifacts the file names under `analysis/published-numbers`
 * @returns {string[]} the candidate artifact names
 */
export function artifactCandidates(file, artifacts) {
  const toks = String(file || '')
    .replace(/^papers\//, '')
    .replace(/\.html$/, '')
    .split('-')
    .filter((t) => t.length >= 4);
  return (artifacts || []).filter((a) => toks.some((t) => a.includes(t))).sort();
}

/**
 * The `.html` an artifact DECLARES it was published in, exactly as the record writes it. A record
 * states its destination as prose with a path at its head, so this reads the first `.html` it names
 * and rewrites nothing.
 *
 * @param {string} publishedIn the record's own field
 * @returns {string|null} the declared path as written, or null
 */
export function declaredHtml(publishedIn) {
  const m = /([A-Za-z0-9._/-]+\.html)/.exec(String(publishedIn || ''));
  return m ? m[1] : null;
}

/** Does the repository carry this repo-relative path. The default reader for every function below. */
export function treeHasDefault(p) {
  return existsSync(join(ROOT, String(p || '')));
}

/**
 * The token leads a DECLARATION has already decided. A shared slug token only says two names agree,
 * so a record that states its own destination answers the question the token was guessing at.
 *
 * Measured at `f45cc1e80`: `papers/cpap-flow-reference.html` carried three token leads, and all three
 * records declare `sensor-trio-night.html`. The overlap is the word `reference`. A lead kept beside a
 * declaration that contradicts it is the wrong binding one step closer.
 *
 * @param {string} file the paper the leads were offered for
 * @param {string[]} candidates the candidate artifact names, as `artifactCandidates` returns them
 * @param {{name: string, publishedIn: string}[]} records the artifact records
 * @returns {string[]} the candidates no declaration contradicts
 */
export function usableCandidates(file, candidates, records) {
  const byName = new Map();
  for (const r of records || []) byName.set(String((r && r.name) || '').replace(/^.*\//, ''), r);
  return (candidates || []).filter((cand) => {
    const r = byName.get(String(cand).replace(/^.*\//, ''));
    const states = String((r && r.publishedIn) || '').trim();
    if (!states) return true;
    const html = declaredHtml(states);
    return html ? html.replace(/^papers\//, '') === String(file).replace(/^papers\//, '') : false;
  });
}

/**
 * The producing artifacts a paper DECLARES in its own masthead, exactly as it writes them.
 *
 * Every Tepna paper carries a `<p class="meta">` masthead naming what produced it, under one of
 * three labels the corpus itself writes — `Analysis tool:`, `Analysis tools:`, `Analysis:` and
 * `Benchmark harness:` — followed by `<code>` paths. That line is the paper's own statement, so it
 * is evidence rather than a guess, and it answers the one question the reader who writes a marker
 * has to answer first: which artifact do I re-run to get a record to bind to.
 *
 * THE LABEL SET IS ENUMERATED, AND `Detectors:` IS DELIBERATELY OUT. Read over the 24 papers, the
 * masthead segments that name a path the tree carries fall under those labels, plus `Detectors:`
 * (6 segments, every one a `*-dsp.js` module), `Preregistration:` (one acceptance file) and 12
 * unlabelled continuations of a `Detectors:` list. A detector is a component the analysis tool
 * drove, not the artifact that emits the number, so binding a paper figure to one would publish a
 * wrong provenance. An unlabelled sweep also reads four revision-note paragraphs, whose labels are
 * prose fragments (`NOT because of the generator:`), which is why the set is a list and not a shape.
 *
 * A LEAD, NEVER A CRITERION. A producer says where a number came from. It does not say the number
 * is bound, and this function feeds the work list alone — the verdict and the ratchet never read it.
 *
 * @param {string} html the page
 * @returns {string[]} the declared paths, in the order the masthead writes them, deduplicated
 */
export function declaredProducers(html) {
  const out = [];
  for (const m of String(html || '').matchAll(META_RE)) {
    const seg = m[1];
    const at = seg.search(PRODUCER_RE);
    if (at === -1) continue;
    /* The masthead is one `·`-separated list, so the declaration ends at the next separator.
       Reading to the end of the line instead would swallow `Detectors:` and `Substrate:`. */
    const tail = seg.slice(at);
    const stop = tail.search(SEPARATOR_RE);
    for (const c of (stop > 0 ? tail.slice(0, stop) : tail).matchAll(PRODUCER_CODE_RE)) {
      const p = c[1].replace(/&nbsp;/g, ' ').trim();
      if (p && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

/**
 * Where a declared producer sits in the tree, and what running it costs.
 *
 * A paper writes a bare tool name the root carries (`qrs-yield-analysis.html`), a repo-relative
 * path (`tools/known-clock-recovery.mjs`), a sibling page under `papers/`
 * (`timestamp-pathology-analysis.html`) or a path relative to `papers/` (`../clock.js`), so the
 * candidates are tried in that order and the FIRST the tree carries wins. A name the tree carries
 * nowhere reads `absent`, which is a finding about the paper and not about the marker.
 *
 * @param {string} named the path as the masthead writes it
 * @param {(p: string) => boolean} [treeHas] the tree reader
 * @returns {{named: string, path: string|null, kind: 'node-tool'|'analysis-page'|'other'|'absent'}}
 */
export function resolveProducer(named, treeHas = treeHasDefault) {
  const raw = String(named || '').trim();
  const candidates = [raw, `tools/${raw}`, `papers/${raw}`, raw.replace(/^(?:\.\.\/)+/, '')];
  const path = candidates.find((p) => p && !p.includes(' ') && treeHas(p)) || null;
  if (!path) return { named: raw, path: null, kind: 'absent' };
  if (path.endsWith('.mjs')) return { named: raw, path, kind: 'node-tool' };
  if (path.endsWith('.html')) return { named: raw, path, kind: 'analysis-page' };
  return { named: raw, path, kind: 'other' };
}

/**
 * The producer leads for one paper, resolved against the tree.
 *
 * @param {string} text the paper's source
 * @param {(p: string) => boolean} [treeHas] the tree reader
 * @returns {{named: string, path: string|null, kind: string}[]}
 */
export function producerLeads(text, treeHas = treeHasDefault) {
  return declaredProducers(text).map((p) => resolveProducer(p, treeHas));
}

/**
 * The PAPER an artifact declares, or null when it declares something that is not a paper.
 *
 * A BARE NAME IS NOT A PAPER BY DEFAULT, AND THE TREE DECIDES IT. This read prefixed `papers/` onto
 * every bare name. Measured at `f45cc1e80`: the three `tch-firmware-reference-*` records publish into
 * `sensor-trio-night.html`, a page the repository root carries, so the work list printed three
 * `which no paper file carries` warnings about a file that exists, and the singular/plural rule
 * attached all three records to `papers/sensor-trio-nights.html`. A reader following that lead binds
 * one paper's number to a record published in another page, which is the wrong provenance this gate
 * exists to refuse.
 *
 * @param {string} publishedIn the record's own field
 * @param {(p: string) => boolean} [treeHas] does the tree carry this repo-relative path
 * @returns {string|null} the declared paper path, or null when the destination is not a paper
 */
export function declaredPaper(publishedIn, treeHas = treeHasDefault) {
  const raw = declaredHtml(publishedIn);
  if (!raw) return null;
  if (raw.startsWith('papers/')) return raw;
  const under = `papers/${raw}`;
  if (treeHas(under)) return under;
  if (treeHas(raw)) return null;
  return under;
}

/**
 * The records whose destination is a page the tree carries OUTSIDE `papers/`. Such a record binds no
 * paper number, so it is neither a lead nor a dangling pointer — it is a record about another surface.
 *
 * @param {{name: string, publishedIn: string}[]} records the artifact records
 * @param {(p: string) => boolean} [treeHas] does the tree carry this repo-relative path
 * @returns {{name: string, declared: string}[]}
 */
export function pageDestinations(records, treeHas = treeHasDefault) {
  const out = [];
  for (const r of records || []) {
    const raw = declaredHtml(r && r.publishedIn);
    if (!raw || raw.startsWith('papers/')) continue;
    if (treeHas(`papers/${raw}`)) continue;
    if (treeHas(raw)) out.push({ name: r.name, declared: raw });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The artifacts that DECLARE this paper, and how exactly each one names it. A near miss is reported
 * as one: the record names a file that is not this paper and is not any paper, and the stem differs
 * by a trailing `s`. The reader decides, so this never rewrites the record's own words.
 *
 * @param {string} file a paper path
 * @param {{name: string, publishedIn: string}[]} records the artifact records
 * @param {Set<string>|string[]} [paperFiles] every paper that exists, to tell a near miss from a hit
 * @returns {{name: string, publishedIn: string, declared: string, exact: boolean}[]}
 */
export function declaredLeads(file, records, paperFiles = [], treeHas = treeHasDefault) {
  const live = paperFiles instanceof Set ? paperFiles : new Set(paperFiles || []);
  const stem = (f) =>
    String(f)
      .replace(/^papers\//, '')
      .replace(/\.html$/, '')
      .replace(/s$/, '');
  const want = stem(file);
  const out = [];
  for (const r of records || []) {
    const d = declaredPaper(r && r.publishedIn, treeHas);
    if (!d) continue;
    const superseded = !!(r && r.superseded);
    if (d === file) out.push({ name: r.name, publishedIn: r.publishedIn, declared: d, exact: true, superseded });
    else if (!live.has(d) && stem(d) === want) out.push({ name: r.name, publishedIn: r.publishedIn, declared: d, exact: false, superseded });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Records whose `publishedIn` names an `.html` that NEITHER a paper nor the rest of the tree carries.
 * A committed record pointing at a file that does not exist has stopped naming its destination, so a
 * reader following it binds nothing. A record naming a page outside `papers/` is not dangling —
 * `pageDestinations` reports that case, because the file is there and the binding is not a paper's.
 *
 * @param {{name: string, publishedIn: string}[]} records the artifact records
 * @param {Set<string>|string[]} paperFiles every paper that exists
 * @param {(p: string) => boolean} [treeHas] does the tree carry this repo-relative path
 * @returns {{name: string, declared: string}[]}
 */
export function danglingPublished(records, paperFiles, treeHas = treeHasDefault) {
  const live = paperFiles instanceof Set ? paperFiles : new Set(paperFiles || []);
  const out = [];
  for (const r of records || []) {
    const d = declaredPaper(r && r.publishedIn, treeHas);
    if (d && !live.has(d)) out.push({ name: r.name, declared: d });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The census over every paper, plus the ratchet's state.
 *
 * @param {{file: string, text: string}[]} papers
 * @param {Record<string, string>} baseline the grandfathered unmarked set
 * @param {string[]} [artifacts] the file names under `analysis/published-numbers`
 * @param {{name: string, publishedIn: string}[]} [records] the artifact records
 * @param {(p: string) => boolean} [treeHas] does the tree carry this repo-relative path
 * @param {Record<string, unknown>} [declared] the declared-exclusion map
 */
export function census(papers, baseline, artifacts = [], records = [], treeHas = treeHasDefault, declared = {}) {
  const base = baseline && typeof baseline === 'object' ? baseline : {};
  const decl = declared && typeof declared === 'object' ? declared : {};
  const list = papers || [];
  const c = {
    papers: list.length,
    eligible: list.length,
    checked: 0,
    excluded: 0,
    byReason: {},
    marked: 0,
    claims: 0,
    stamps: 0,
    malformedStamps: [],
    unmarked: [],
    unbaselined: [],
    discharged: [],
    unresolvedBaseline: [],
    workList: {},
    declaredList: {},
    producerList: {},
    danglingPublished: [],
    pageDestinations: [],
    declaredExclusions: 0,
    declarationProblems: [],
    redundantDeclarations: [],
    unresolvedDeclared: [],
    declaredAlsoBaselined: [],
    unboundMarkers: [],
    bareClaims: []
  };
  for (const r of EXCLUSION_REASONS) c.byReason[r] = 0;
  const livePapers = new Set(list.map((p) => p.file));
  c.danglingPublished = danglingPublished(records, livePapers, treeHas);
  c.pageDestinations = pageDestinations(records, treeHas);
  const seen = new Set();
  for (const p of list) {
    seen.add(p.file);
    const s = scanPaper(p, decl);
    if (s.declarationProblem) c.declarationProblems.push(s.declarationProblem);
    if (s.declaredRedundant) c.redundantDeclarations.push(s.file);
    if (s.excluded) {
      c.excluded++;
      c.byReason[s.excluded] = (c.byReason[s.excluded] || 0) + 1;
      if (s.excluded.startsWith('declared-')) c.declaredExclusions++;
      continue;
    }
    c.checked++;
    for (const u of s.unboundMarkers) c.unboundMarkers.push(`${s.file} — ${u}`);
    for (const b of s.bareClaims) c.bareClaims.push(`${s.file} — ${b}`);
    c.claims += s.claims.length;
    c.stamps += s.stamps;
    for (const m of s.malformedStamps) c.malformedStamps.push(m);
    if (s.marked) {
      c.marked++;
      continue;
    }
    c.unmarked.push(s.file);
    c.workList[s.file] = usableCandidates(s.file, artifactCandidates(s.file, artifacts), records);
    c.declaredList[s.file] = declaredLeads(s.file, records, livePapers, treeHas);
    c.producerList[s.file] = producerLeads(p.text, treeHas);
    if (!(s.file in base)) c.unbaselined.push(s.file);
  }
  const live = new Set(c.unmarked);
  for (const k of Object.keys(base)) {
    if (!seen.has(k)) {
      c.unresolvedBaseline.push(k);
      continue;
    }
    /* A DECLARED PAGE LEFT THE CHECKED SET, SO IT NEVER GAINED A MARKER. Reading it as discharged
       would tell the next reader to drop the key with `--write-baseline`, which is the right act for
       the wrong reason, and the two maps would keep contradicting each other in silence. */
    if (k in decl) {
      c.declaredAlsoBaselined.push(k);
      continue;
    }
    if (!live.has(k)) c.discharged.push(k);
  }
  for (const k of Object.keys(decl)) if (!seen.has(k)) c.unresolvedDeclared.push(k);
  return c;
}

/** @param {Record<string, string>} prior @param {Record<string, string>} now */
export function baselineGrowth(prior, now) {
  const was = new Set(Object.keys(prior || {}));
  return Object.keys(now || {}).filter((k) => !was.has(k));
}

/**
 * A census that examined no paper decides nothing — CLAUDE.md §4b. An absent `papers/` directory reads
 * exactly like a clean tree, so it refuses; a corpus whose every paper is excluded examined each one
 * and found the rule does not bind.
 *
 * @param {ReturnType<typeof census>} c
 */
export function censusStatus(c) {
  if (!c.eligible) return 'NOT_RUN';
  /* A DECLARATION THAT DOES NOT HOLD REDS EVEN WHERE THE RULE DOES NOT BIND. The entry describes a
     tree, so a NOT_APPLICABLE over it would report success about a map this run read and found wrong. */
  if ((c.declarationProblems || []).length || (c.unresolvedDeclared || []).length || (c.declaredAlsoBaselined || []).length) return 'FAIL';
  if (!c.checked) return 'NOT_APPLICABLE';
  if ((c.unboundMarkers || []).length || (c.bareClaims || []).length) return 'FAIL';
  return c.unbaselined.length || c.unresolvedBaseline.length ? 'FAIL' : 'PASS';
}

function headSha() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf-8' }).trim();
  } catch {
    return null;
  }
}

/** PURE — the run status. Shrike 413 A3: an unresolved stated `--base` left the ratchet's growth half
 *  unexamined, and the run still printed PASS and exited 0. A PASS over that gap is UNKNOWN. */
export function finalStatus(base, reasons, growthExamined) {
  if (base === 'PASS' && reasons.length) return 'FAIL';
  if (base === 'PASS' && growthExamined === false) return 'UNKNOWN';
  return base;
}

/** PURE — PASS 0; NOT_RUN and UNKNOWN 2, because the gate could not look (§4c); else 1. */
export function exitOf(status) {
  return status === 'PASS' ? 0 : status === 'NOT_RUN' || status === 'UNKNOWN' ? 2 : 1;
}

export function verdictOf({ c, growth = [], status, reason = null, growthExamined = null, declaredGrowth = [] }) {
  const st = status || censusStatus(c);
  const v = Verdict.make({
    gate: 'paper-claim-markers',
    status: st,
    population: { checked: c.checked, eligible: c.eligible, excluded: c.excluded },
    criterion: {
      name: 'no_unmarked_paper_outside_the_baseline',
      threshold: 0,
      unit: 'papers',
      direction: 'eq'
    },
    result:
      st === 'NOT_RUN'
        ? null
        : {
            papersScanned: c.papers,
            marked: c.marked,
            claimMarkers: c.claims,
            bareClaimMarkers: (c.bareClaims || []).slice(),
            provenanceStamps: c.stamps,
            malformedStamps: c.malformedStamps.slice(),
            unmarked: c.unmarked.length,
            grandfathered: c.unmarked.length - c.unbaselined.length,
            unbaselined: c.unbaselined.slice(),
            unresolvedBaseline: c.unresolvedBaseline.slice(),
            discharged: c.discharged.length,
            excludedByReason: c.byReason,
            declaredExclusions: c.declaredExclusions,
            declarationProblems: (c.declarationProblems || []).slice(),
            redundantDeclarations: (c.redundantDeclarations || []).slice(),
            unresolvedDeclared: (c.unresolvedDeclared || []).slice(),
            declaredAlsoBaselined: (c.declaredAlsoBaselined || []).slice(),
            declaredGrowth: (declaredGrowth || []).slice(),
            baselineGrowth: (growth || []).slice(),
            baselineGrowthExamined: growthExamined
          },
    evidence: ['tools/paper-claim-markers.mjs', BASELINE_PATH, 'briefs/RESIDUE.md'],
    reason:
      st === 'PASS'
        ? null
        : reason || (st === 'NOT_RUN' ? 'no paper was read' : st === 'NOT_APPLICABLE' ? 'every paper left the checked set with a named reason' : 'a paper states a number that no marker binds'),
    producedBy: { tool: 'tools/paper-claim-markers.mjs', commit: headSha() },
    at: new Date().toISOString()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`paper-claim-markers produced an invalid verdict: ${chk.errors.join('; ')}`);
  return v;
}

export function readPapers(root = ROOT) {
  const dir = join(root, 'papers');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.html'))
    .sort()
    .map((f) => ({ file: `papers/${f}`, text: readFileSync(join(dir, f), 'utf8') }));
}

export function readArtifacts(root = ROOT) {
  const dir = join(root, ARTIFACT_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
}

export function readArtifactRecords(root = ROOT) {
  const dir = join(root, ARTIFACT_DIR);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith('.json'))
    .sort()) {
    let j;
    try {
      j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch {
      continue;
    }
    /* `supersededFigure` is the record's OWN statement that its claims replace what the page still
       says, so a reader must not bind the paper's prose to them. Presence is the whole signal. */
    out.push({
      name: f,
      publishedIn: typeof j.publishedIn === 'string' ? j.publishedIn : '',
      superseded: !!(j && j.supersededFigure)
    });
  }
  return out;
}

export function readBaseline(root = ROOT) {
  const p = join(root, BASELINE_PATH);
  if (!existsSync(p)) return {};
  const j = JSON.parse(readFileSync(p, 'utf8'));
  return j.unmarked && typeof j.unmarked === 'object' ? j.unmarked : {};
}

/** The declared-exclusion map, which a reader writes by hand and `--write-baseline` carries through. */
export function readDeclared(root = ROOT) {
  const p = join(root, BASELINE_PATH);
  if (!existsSync(p)) return {};
  const j = JSON.parse(readFileSync(p, 'utf8'));
  return j.declared && typeof j.declared === 'object' ? j.declared : {};
}

/**
 * The baseline entries appended since HEAD left `ref`. The old side is the MERGE BASE: at the tip, an entry
 * the base dropped later reads as one this branch appended.
 *
 * AN ABSENT COMMIT AND AN ABSENT FILE READ THE SAME THROUGH `git show`, and only the second is a legal
 * green, so no merge base is `examined: false` (CLAUDE.md §4b, success reported about something never examined).
 */
export function growthSince(root, ref, unmarked, declared) {
  const from = mergeBaseOf(root, ref);
  if (!from) return { examined: false, growth: [], declaredGrowth: [] };
  try {
    const prior = JSON.parse(execFileSync('git', ['show', `${from}:${BASELINE_PATH}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    return {
      examined: true,
      growth: baselineGrowth(prior.unmarked || {}, unmarked),
      declaredGrowth: baselineGrowth(prior.declared || {}, declared)
    };
  } catch {
    /* ABSENT AT THE BASE IS NOT GROWTH — that is how this gate's own first commit passes. */
    return { examined: true, growth: [], declaredGrowth: [] };
  }
}

export function selftest() {
  let ran = 0;
  const fail = [];
  const ok = (cond, what) => {
    ran++;
    if (!cond) fail.push(what);
  };
  const page = (body) => `<html><body>${body}</body></html>`;
  const paper = (file, body) => ({ file, text: page(body) });
  const stamp = (producer, output) => `<table><tr><td>7</td></tr></table>\n<!-- TABLE-PROVENANCE producer="${producer}" output="${output}" -->`;

  // THE TWO OUTCOMES, each against the other as its control.
  /* ROW 2026-12-08-paper-claim-markers-a-bare-claim-marker-unmarks-a-paper. The suite resolves the
     sourced form alone, so a bare marker leaves the number bound to nothing. It must NOT mark. */
  const bare = scanPaper(paper('papers/a.html', '<p>The median was 4.2 ms. CLAIM aMedian = 4.2</p>'));
  ok(!bare.marked && bare.claims.length === 0 && bare.excluded === null, 'a bare CLAIM marker does not mark the paper');
  ok(bare.bareClaims.length === 1 && bare.bareClaims[0].startsWith('aMedian = 4.2'), 'and the bare marker is reported by name');
  const cBare = census([paper('papers/a.html', '<p>The median was 4.2 ms. CLAIM aMedian = 4.2</p>')], {});
  ok(cBare.bareClaims.length === 1 && censusStatus(cBare) === 'FAIL', 'a bare marker reds the census');
  ok(
    census([paper('papers/a.html', '<p>The median was 4.2 ms. CLAIM aMedian = 4.2 FROM analysis/published-numbers/x.json#claims/m</p>')], {}).bareClaims.length === 0,
    'CONTROL · the same marker with a source is no finding'
  );
  const none = scanPaper(paper('papers/a.html', '<p>The median was 4.2 ms.</p>'));
  ok(!none.marked && none.claims.length === 0 && none.excluded === null, 'the same prose with no marker reads unmarked');

  const sourced = scanPaper(paper('papers/a.html', '<p>CLAIM aNights = 49 FROM analysis/published-numbers/x.json#claims/nights</p>'));
  ok(sourced.marked && sourced.claims[0] === 'aNights' && sourced.bareClaims.length === 0, 'the sourced form marks the paper, and reads as no bare marker');

  const stamped = scanPaper({ file: 'papers/a.html', text: page(`<p>49 nights.</p>${stamp('tools/x.mjs', 'abc123def456')}`) });
  ok(stamped.marked && stamped.stamps === 1 && stamped.malformedStamps.length === 0, 'a TABLE-PROVENANCE stamp marks the paper');
  const malformed = scanPaper({ file: 'papers/a.html', text: page('<p>49 nights.</p><!-- TABLE-PROVENANCE producer="tools/x.mjs" -->') });
  ok(!malformed.marked && malformed.stamps === 0 && malformed.malformedStamps.length === 1, 'a malformed stamp binds nothing, and is reported');

  // THE EXCLUSIONS, each against a checked control.
  const IXM = '<!-- CLAIM ixA = -4.2 FROM analysis/a.json#claims/a -->';
  const index = scanPaper(paper(INDEX_PAGE, `<p>Bias ${IXM}&minus;4.20 ms.</p>`));
  ok(index.excluded === null && index.marked && index.unboundMarkers.length === 0, 'the index page is checked, and a marker before its own number binds');
  ok(
    indexUnbound(`<p>${IXM}\u22124.2</p>`).length === 0 && indexUnbound('<p><!-- CLAIM ixN = 1961 FROM analysis/a.json#n -->1,961 epochs</p>').length === 0,
    'a typographic minus and a thousands separator read as the same number'
  );
  ok(indexUnbound(`<p>Bias ${IXM}&minus;4.3 ms.</p>`).length === 1, 'an edited digit after an unchanged marker is reported');
  ok(indexUnbound(`<p>Bias ${IXM}4.2 ms.</p>`).length === 1, 'a dropped sign is reported');
  ok(indexUnbound(`<p>Bias ${IXM} about &minus;4.2 ms.</p>`).length === 1, 'a marker that stands before no number is reported');
  ok(indexUnbound('<p>CLAIM ixA = 4.2 FROM analysis/a.json#claims/a ms.</p>').length === 1, 'a marker printed as visible text is reported');
  const cIx = census([paper(INDEX_PAGE, `<p>Bias ${IXM}&minus;4.3 ms.</p>`)], {});
  ok(cIx.unboundMarkers.length === 1 && censusStatus(cIx) === 'FAIL', 'an unbound index marker reds the census');

  /* ROW 2026-12-08-paper-claim-markers-no-leg-holds-a-paper-marker-to-its-prose. A hidden marker in
     ANY paper prints nothing, so the figure beside it can move alone and the marker still reads true.
     The index rule holds in every paper. A paper that PRINTS its marker needs no such leg. */
  const HID = '<!-- CLAIM pA = 4.2 FROM analysis/a.json#claims/a -->';
  ok(commentMarkerUnbound(`<p>Bias ${HID}4.2 ms.</p>`).length === 0, 'a hidden marker before its own number binds');
  const edited = scanPaper(paper('papers/c.html', `<p>Bias ${HID}4.3 ms.</p>`));
  ok(edited.unboundMarkers.length === 1 && edited.unboundMarkers[0] === 'pA = 4.2 stands before 4.3', 'an edited figure beside a hidden marker in a paper is reported');
  const cHid = census([paper('papers/c.html', `<p>Bias ${HID}4.3 ms.</p>`)], {});
  ok(cHid.unboundMarkers.length === 1 && cHid.unboundMarkers[0] === 'papers/c.html \u2014 pA = 4.2 stands before 4.3', 'and the census names the paper each line came from');
  ok(cHid.unbaselined.length === 0 && censusStatus(cHid) === 'FAIL', 'and the hidden marker alone reds the census');
  ok(
    scanPaper(paper('papers/c.html', '<p>Bias CLAIM pA = 4.2 FROM analysis/a.json#claims/a ms.</p>')).unboundMarkers.length === 0,
    'CONTROL \u00b7 a paper prints its markers, so a visible marker is no finding'
  );
  ok(censusStatus(census([paper(INDEX_PAGE, '<p>The 23 papers.</p>')], {})) === 'FAIL', 'CONTROL · an index with a number and no marker is a finding like any paper');
  const prose = scanPaper(paper('papers/b.html', '<p>We found no effect at all.</p>'));
  ok(prose.excluded === 'no-published-number', 'a body with no number leaves the checked set');
  ok(scanPaper(paper('papers/b.html', '<p>We found 0.3 of an effect.</p>')).excluded === null, 'a body with a number stays in it');

  // THE DECLARED CHANNEL, with the undeclared page that must NOT leave as its control.
  const DECL = { 'papers/t.html': { reason: 'not-a-paper', why: 'the regeneration tool page', declaredBy: 'board #9969', declared: '2026-11-29' } };
  const TOOLBODY = '<p>Deterministic; 100% local.</p>';
  const withDecl = (over) => ({ 'papers/t.html': { ...DECL['papers/t.html'], ...over } });
  const tool = scanPaper(paper('papers/t.html', TOOLBODY), DECL);
  ok(tool.excluded === 'declared-not-a-paper' && !tool.declarationProblem && !tool.declaredRedundant, 'a declared page leaves the checked set under the reason the reader named');
  ok(scanPaper(paper('papers/u.html', TOOLBODY), DECL).excluded === null, 'CONTROL · the same body on an undeclared page stays in the checked set');
  ok(scanPaper(paper('papers/t.html', TOOLBODY)).excluded === null, 'CONTROL · the same page with no map at all stays in it too');
  ok(declaredExclusion('papers/t.html', DECL).reason === 'declared-not-a-paper', 'the reason is the vocabulary token with the declared prefix');
  ok(declaredExclusion('papers/u.html', DECL).problem === null && declaredExclusion('papers/u.html', DECL).reason === null, 'an undeclared page yields neither a reason nor a problem');
  ok(declaredExclusion('papers/t.html', null).reason === null, 'an absent map declares nothing');

  // THE PLANTS. Each one must exclude NOTHING, so a one-word entry can never be the hatch.
  for (const f of DECLARED_FIELDS) {
    const s0 = scanPaper(paper('papers/t.html', TOOLBODY), withDecl({ [f]: '' }));
    ok(s0.excluded === null && !!s0.declarationProblem, `a declaration stating no ${f} excludes nothing and reports`);
  }
  ok(scanPaper(paper('papers/t.html', TOOLBODY), withDecl({ reason: 'inconvenient' })).excluded === null, 'a reason outside the vocabulary excludes nothing');
  ok(scanPaper(paper('papers/t.html', TOOLBODY), withDecl({ declared: '29/11/2026' })).excluded === null, 'a declaration with no ISO date excludes nothing');
  ok(scanPaper(paper('papers/t.html', TOOLBODY), { 'papers/t.html': 'not-a-paper' }).excluded === null, 'a bare string in place of a declaration excludes nothing');
  ok(scanPaper(paper('papers/t.html', TOOLBODY), { 'papers/t.html': ['not-a-paper'] }).excluded === null, 'an array in place of a declaration excludes nothing either');

  // THE TREE FALSIFIES A DECLARATION, and a redundant one is a notice rather than a refusal.
  const contra = scanPaper(paper('papers/t.html', '<p>4.2 ms. CLAIM tMedian = 4.2 FROM analysis/published-numbers/t.json#claims/m</p>'), DECL);
  ok(contra.excluded === null && contra.marked && !!contra.declarationProblem, 'a declared page that binds a number contradicts its own declaration and stays checked');
  const contraStamp = scanPaper({ file: 'papers/t.html', text: page(`<p>49 nights.</p>${stamp('tools/x.mjs', 'abc123def456')}`) }, DECL);
  ok(contraStamp.excluded === null && !!contraStamp.declarationProblem, 'a resolving stamp falsifies it too');
  const redun = scanPaper(paper('papers/t.html', '<p>no number of any kind</p>'), DECL);
  ok(redun.excluded === 'declared-not-a-paper' && redun.declaredRedundant, 'a declaration the computed screen already covers excludes, and says it is redundant');

  // THE CENSUS over the same declarations.
  const DP = [
    paper('papers/t.html', TOOLBODY),
    paper('papers/a.html', '<p>4.2 ms. CLAIM aMedian = 4.2 FROM analysis/published-numbers/a.json#claims/m</p>'),
    paper('papers/z.html', '<p>No effect at all.</p>')
  ];
  const cDec = census(DP, {}, [], [], treeHasDefault, DECL);
  ok(cDec.checked === 1 && cDec.excluded === 2 && cDec.eligible === 3, 'the population arithmetic still holds: checked + excluded = eligible');
  ok(cDec.declaredExclusions === 1 && cDec.byReason['declared-not-a-paper'] === 1 && censusStatus(cDec) === 'PASS', 'the census counts the declared exclusion under its own reason and passes');
  ok(census(DP, {}, [], [], treeHasDefault).declaredExclusions === 0 && censusStatus(census(DP, {}, [], [], treeHasDefault)) === 'FAIL', 'CONTROL · with no declaration the same page is a finding');
  const cDecGone = census([paper('papers/a.html', '<p>4.2 ms. CLAIM aMedian = 4.2 FROM analysis/published-numbers/a.json#claims/m</p>')], {}, [], [], treeHasDefault, DECL);
  ok(cDecGone.unresolvedDeclared.length === 1 && censusStatus(cDecGone) === 'FAIL', 'a declared key that names no paper reds');
  const cDecBoth = census([paper('papers/t.html', TOOLBODY)], { 'papers/t.html': BASELINE_REASON }, [], [], treeHasDefault, DECL);
  ok(cDecBoth.declaredAlsoBaselined.length === 1 && cDecBoth.discharged.length === 0 && censusStatus(cDecBoth) === 'FAIL', 'a page both declared and baselined reds, and never reads as discharged');
  const cDecBad = census([paper('papers/t.html', TOOLBODY)], {}, [], [], treeHasDefault, withDecl({ why: '' }));
  ok(cDecBad.declarationProblems.length === 1 && cDecBad.unbaselined.length === 1 && censusStatus(cDecBad) === 'FAIL', 'a malformed declaration reds AND leaves its page in the finding set');
  ok(
    censusStatus(census([paper('papers/z.html', '<p>No effect at all.</p>')], {}, [], [], treeHasDefault, DECL)) === 'FAIL',
    'an unresolved declaration reds even where the rule binds no checked paper'
  );
  ok(baselineGrowth({}, DECL).length === 1 && baselineGrowth(DECL, {}).length === 0, 'an appended declaration reads as growth, and a dropped one does not');
  ok(verdictOf({ c: cDec, declaredGrowth: ['papers/t.html'] }).result.declaredGrowth.length === 1, 'the verdict carries the declared growth this run reported');
  ok(verdictOf({ c: cDec }).result.declaredExclusions === 1, 'and the count of pages a reader declared out');

  // THE NUMBER SCREEN's own controls.
  ok(!publishesNumber('Published in 2026. Revised 2026-11-08.'), 'a year and an ISO date are not published numbers');
  ok(publishesNumber('The ICC was 0.91.'), 'a decimal is');
  ok(bodyText('<p>5 ms</p><ol class="refs"><li>Bland JM 1986;1:307.</li></ol>') === '5 ms', 'the reference list is not the paper body');
  ok(bodyText('<script>var n = 7;</script><p>no result</p>') === 'no result', 'a script body is not the paper body');
  ok(!publishesNumber(bodyText('<p>see <code>tools/x.mjs:68</code></p>')), 'an in-repo pointer is not a published number');

  // THE RATCHET, both directions.
  const papers = [
    paper('papers/a.html', '<p>4.2 ms. CLAIM aMedian = 4.2 FROM analysis/published-numbers/a.json#claims/m</p>'),
    paper('papers/b.html', '<p>0.91 ICC.</p>'),
    paper('papers/z.html', '<p>No effect at all.</p>')
  ];
  const open = census(papers, {});
  ok(open.checked === 2 && open.excluded === 1 && open.eligible === 3, 'the population arithmetic holds: checked + excluded = eligible');
  ok(open.unmarked.length === 1 && open.unbaselined.length === 1 && censusStatus(open) === 'FAIL', 'an unmarked paper outside the baseline reds');
  const held = census(papers, { 'papers/b.html': BASELINE_REASON });
  ok(held.unmarked.length === 1 && held.unbaselined.length === 0 && censusStatus(held) === 'PASS', 'the same paper inside the baseline passes');
  const fixed = census([paper('papers/b.html', '<p>0.91 ICC. CLAIM bIcc = 0.91 FROM analysis/published-numbers/b.json#claims/icc</p>')], { 'papers/b.html': BASELINE_REASON });
  ok(fixed.discharged.length === 1 && fixed.unmarked.length === 0, 'a paper that gained a marker reads discharged');
  const gone = census([paper('papers/a.html', '<p>4.2 ms. CLAIM aMedian = 4.2 FROM analysis/published-numbers/a.json#claims/m</p>')], { 'papers/zz.html': BASELINE_REASON });
  ok(gone.unresolvedBaseline.length === 1 && censusStatus(gone) === 'FAIL', 'a baseline key that names no paper reds');
  ok(baselineGrowth({ 'papers/b.html': 'x' }, { 'papers/b.html': 'x', 'papers/c.html': 'x' }).length === 1, 'an appended key reads as growth');
  ok(baselineGrowth({ 'papers/b.html': 'x', 'papers/c.html': 'x' }, { 'papers/b.html': 'x' }).length === 0, 'a dropped key does not');

  // THE WORK LIST is a hint, and the gate's state never moves with it.
  ok(
    artifactCandidates('papers/sigma-no-reference.html', ['sigma-corpus-2026-10-21.json', 'ahi-refit-2026-10-13.json'])[0] === 'sigma-corpus-2026-10-21.json',
    'a shared slug token names the candidate artifact'
  );
  ok(artifactCandidates('papers/b.html', ['sigma-corpus-2026-10-21.json']).length === 0, 'a paper sharing no token names none');
  ok(census(papers, {}, []).unbaselined.length === census(papers, {}, ['sigma-corpus-2026-10-21.json']).unbaselined.length, 'the artifact list cannot change the finding set');

  // THE PRODUCER CHANNEL. The paper declares what produced it, and the tree decides what that costs.
  const MAST = '<p class="meta">Draft v2 \u00b7 July 2026 \u00b7 Analysis tool: <code>qrs-yield-analysis.html</code> \u00b7 Detectors: real <code>ecgdex-dsp.js</code></p>';
  ok(declaredProducers(MAST).join(',') === 'qrs-yield-analysis.html', 'the masthead declaration stops at the separator, so a detector is not a producer');
  ok(declaredProducers('<p class="meta">Draft v1 \u00b7 Analysis: <code>a.html</code>, <code>b.mjs</code></p>').length === 2, 'a two-artifact declaration reads both');
  ok(declaredProducers('<p class="meta">Draft v1 \u00b7 Benchmark harness: <code>cohort-runner.html</code></p>')[0] === 'cohort-runner.html', 'the harness label is in the enumerated set');
  ok(declaredProducers('<p class="meta">Draft v1 \u00b7 Detectors: <code>ecgdex-dsp.js</code></p>').length === 0, 'a detector-only masthead declares no producer');
  ok(declaredProducers('<p>Analysis tool: <code>x.mjs</code></p>').length === 0, 'a declaration outside the meta line is prose');
  const hasOnly = (set) => (q) => set.includes(q);
  ok(resolveProducer('known-clock-recovery.mjs', hasOnly(['tools/known-clock-recovery.mjs'])).kind === 'node-tool', 'a bare tool name resolves under tools/ and re-runs here');
  ok(resolveProducer('x-analysis.html', hasOnly(['papers/x-analysis.html'])).path === 'papers/x-analysis.html', 'a sibling page resolves under papers/');
  ok(resolveProducer('../clock.js', hasOnly(['clock.js'])).kind === 'other', 'a path relative to papers/ resolves at the root');
  ok(resolveProducer('x.html', hasOnly(['x.html', 'papers/x.html'])).path === 'x.html', 'the root wins over papers/, so one name reads one way');
  ok(resolveProducer('gone.html', hasOnly([])).kind === 'absent', 'a producer the tree carries nowhere reads absent, never resolved');
  ok(producerLeads(MAST, hasOnly(['qrs-yield-analysis.html']))[0].kind === 'analysis-page', 'a page producer carries the cost of a browser run');
  const withMast = [paper('papers/b.html', `<p>0.91 ICC.</p>${MAST}`), paper('papers/z.html', '<p>No effect at all.</p>')];
  const pc = census(withMast, { 'papers/b.html': BASELINE_REASON }, [], [], hasOnly(['qrs-yield-analysis.html']));
  ok(pc.producerList['papers/b.html'].length === 1 && censusStatus(pc) === 'PASS', 'a producer lead rides beside the census and never moves its status');
  ok(
    census(withMast, {}, [], [], hasOnly([])).unbaselined.length === census(withMast, {}, [], [], hasOnly(['qrs-yield-analysis.html'])).unbaselined.length,
    'what the tree carries cannot change the finding set'
  );

  // THE DECLARED CHANNEL. An artifact names its own destination, and that name beats a shared token.
  const REC = [
    { name: 'analysis/published-numbers/sigma-corpus-2026-10-21.json', publishedIn: 'papers/sigma-no-reference.html' },
    { name: 'analysis/published-numbers/tch-firmware-reference-2026-09-26.json', publishedIn: 'papers/sensor-trio-night.html' },
    { name: 'analysis/published-numbers/odi4-2026-10-02.json', publishedIn: 'briefs/ODI4-2026-10-02-BRIEF.md' }
  ];
  const LIVE = new Set(['papers/sigma-no-reference.html', 'papers/sensor-trio-nights.html']);
  ok(declaredPaper('papers/sigma-no-reference.html') === 'papers/sigma-no-reference.html', 'a declared paper path reads back whole');
  ok(declaredPaper('sigma-no-reference.html') === 'papers/sigma-no-reference.html', 'a bare file name is read under papers/');
  ok(declaredPaper('briefs/ODI4-2026-10-02-BRIEF.md') === null, 'a brief destination declares no paper');
  ok(declaredPaper(null) === null, 'an absent destination declares no paper');
  const dl = declaredLeads('papers/sigma-no-reference.html', REC, LIVE);
  ok(dl.length === 1 && dl[0].exact === true, 'an exact declaration leads the paper it names');
  const near = declaredLeads('papers/sensor-trio-nights.html', REC, LIVE);
  ok(near.length === 1 && near[0].exact === false && near[0].declared === 'papers/sensor-trio-night.html', 'a singular/plural miss still leads, and says what it named');
  ok(declaredLeads('papers/b.html', REC, LIVE).length === 0, 'a paper no artifact names gets no declared lead');
  const dang = danglingPublished(REC, LIVE);
  ok(dang.length === 1 && dang[0].declared === 'papers/sensor-trio-night.html', 'a destination no paper carries reads as dangling');
  ok(danglingPublished(REC, new Set()).length === 2, 'every paper destination dangles when no paper is live');
  ok(census(papers, {}, [], REC).unbaselined.length === census(papers, {}, []).unbaselined.length, 'the record list cannot change the finding set either');

  // THE DESTINATION IS A PATH IN THE TREE, AND A BARE NAME IS NOT A PAPER BY DEFAULT. The live records
  // write `sensor-trio-night.html`, which the repository ROOT carries, so every leg below supplies its
  // own reader rather than the tree's.
  const has = (paths) => (q) => new Set(paths).has(q);
  const BARE = [
    { name: 'tch-firmware-reference-2026-11-06.json', publishedIn: 'sensor-trio-night.html (the validation note)' },
    { name: 'sigma-corpus-2026-10-21.json', publishedIn: 'papers/sigma-no-reference.html §4', superseded: true }
  ];
  ok(declaredHtml('sensor-trio-night.html (the note)') === 'sensor-trio-night.html', 'the declared path reads back as the record wrote it');
  ok(declaredPaper('sensor-trio-night.html', has(['sensor-trio-night.html'])) === null, 'a bare name the root carries declares no paper');
  ok(declaredPaper('sensor-trio-night.html', has(['papers/sensor-trio-night.html'])) === 'papers/sensor-trio-night.html', 'a bare name papers/ carries declares that paper');
  ok(declaredPaper('sensor-trio-night.html', has([])) === 'papers/sensor-trio-night.html', 'a bare name nothing carries still reads under papers/, so it stays reportable');
  ok(declaredLeads('papers/sensor-trio-nights.html', BARE, LIVE, has(['sensor-trio-night.html'])).length === 0, 'a record published in a root page leads no same-stem paper');
  ok(declaredLeads('papers/sensor-trio-nights.html', BARE, LIVE, has([])).length === 1, 'the singular/plural lead survives when nothing carries the destination');
  ok(danglingPublished(BARE, LIVE, has(['sensor-trio-night.html'])).length === 0, 'a destination the tree carries does not dangle');
  ok(danglingPublished(BARE, LIVE, has([])).length === 1, 'a destination nothing carries does');
  const pd = pageDestinations(BARE, has(['sensor-trio-night.html']));
  ok(pd.length === 1 && pd[0].declared === 'sensor-trio-night.html', 'the page destination names the file the record wrote');
  ok(pageDestinations(BARE, has([])).length === 0, 'an absent destination is no page destination');
  ok(pageDestinations(BARE, has(['papers/sensor-trio-night.html'])).length === 0, 'a destination under papers/ is no page destination either');
  ok(usableCandidates('papers/cpap-flow-reference.html', ['tch-firmware-reference-2026-11-06.json'], BARE).length === 0, 'a token lead whose record declares another page drops out');
  ok(usableCandidates('papers/sigma-no-reference.html', ['sigma-corpus-2026-10-21.json'], BARE).length === 1, 'a token lead whose record declares this paper stays');
  ok(usableCandidates('papers/b.html', ['x.json'], BARE).length === 1, 'a candidate with no record at all keeps its token lead');
  ok(usableCandidates('papers/b.html', ['y.json'], [{ name: 'y.json', publishedIn: '' }]).length === 1, 'and so does one whose record declares nothing');
  ok(usableCandidates('papers/b.html', ['z.json'], [{ name: 'z.json', publishedIn: 'briefs/X-BRIEF.md §4' }]).length === 0, 'a record published in a brief decides its token lead too');
  const sup = declaredLeads('papers/sigma-no-reference.html', BARE, LIVE, has(['papers/sigma-no-reference.html']));
  ok(sup.length === 1 && sup[0].superseded === true, 'a record stating a superseded figure carries that flag into its lead');
  ok(census(papers, {}, [], BARE, has(['sensor-trio-night.html'])).pageDestinations.length === 1, 'the census reports the page destination');
  const cd = census(papers, {}, [], BARE, has(['sensor-trio-night.html'])).danglingPublished;
  ok(cd.length === 1 && cd[0].declared === 'papers/sigma-no-reference.html', 'and the only dangling pointer left is the record naming a paper this corpus lacks');

  // THE REFUSALS.
  ok(censusStatus(census([], {})) === 'NOT_RUN', 'an empty corpus examines nothing and refuses');
  ok(censusStatus(census([paper('papers/z.html', '<p>No effect at all.</p>')], {})) === 'NOT_APPLICABLE', 'a corpus of nothing but excluded papers is not applicable');

  // THE VERDICT.
  const v = verdictOf({ c: held });
  ok(v.status === 'PASS' && v.population.checked === 2 && v.result.grandfathered === 1, 'the verdict validates and carries the population it judged');
  ok(verdictOf({ c: census([], {}) }).result === null, 'a NOT_RUN verdict carries no result');
  ok(
    v.result.baselineGrowthExamined === null && verdictOf({ c: held, growthExamined: false }).result.baselineGrowthExamined === false,
    'the verdict states whether baseline growth was examined, so an unresolved --base is not a silent green'
  );
  /* Shrike 413 A3: the status and the exit code carry the unexamined growth too, not the JSON alone. */
  ok(finalStatus('PASS', [], false) === 'UNKNOWN' && exitOf('UNKNOWN') === 2, '413 · a PASS census over an unresolved --base is UNKNOWN and exits 2');
  ok(finalStatus('PASS', [], null) === 'PASS' && finalStatus('PASS', [], true) === 'PASS' && exitOf('PASS') === 0, '413 CONTROL · no --base, or a resolved one, keeps PASS and exit 0');
  ok(finalStatus('PASS', ['x'], false) === 'FAIL' && exitOf('FAIL') === 1, '413 · a failing reason still outranks the unexamined growth');
  ok(finalStatus('NOT_RUN', [], false) === 'NOT_RUN' && exitOf('NOT_RUN') === 2, '413 CONTROL · NOT_RUN keeps its own status and exit 2');
  ok(verdictOf({ c: held, status: 'UNKNOWN', reason: 'a stated --base did not resolve', growthExamined: false }).status === 'UNKNOWN', '413 · the UNKNOWN verdict validates with its reason');

  /* THE OLD SIDE IS THE BRANCH POINT, for both lists of the baseline. */
  const list = (keys) => Object.fromEntries(keys.map((k) => [`papers/${k}.html`, 'x']));
  const baselineOf = (keys) => JSON.stringify({ unmarked: list(keys), declared: list(keys) });
  withMadeUpHistory({ point: { [BASELINE_PATH]: baselineOf(['a', 'b']) }, main: { [BASELINE_PATH]: baselineOf(['a']) }, branch: { 'x.txt': 'x' } }, (dir, { tip, unrelated }) => {
    const older = growthSince(dir, tip, list(['a', 'b']), list(['a', 'b']));
    ok(older.examined && older.growth.length === 0 && older.declaredGrowth.length === 0, 'an entry main dropped is not growth of an older branch');
    const grown = growthSince(dir, tip, list(['a', 'b', 'c']), list(['a', 'b', 'c']));
    ok(grown.growth.length === 1 && grown.declaredGrowth.length === 1, 'CONTROL: an entry the branch appends is still growth, in each list');
    ok(growthSince(dir, unrelated, list(['a', 'b', 'c']), {}).examined === false, 'no merge base is unexamined growth, never a read of the tip');
  });

  const line = fail.length ? `paper-claim-markers selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ok: fail.length === 0, ran, fail, line };
}

function main() {
  const argv = process.argv.slice(2);

  if (argv.includes('--verdict-sample')) {
    process.stdout.write(`${JSON.stringify(verdictOf({ c: census([], {}), status: 'NOT_RUN', reason: 'sample only; this invocation read no paper' }), null, 1)}\n`);
    process.exit(0);
  }

  if (argv.includes('--selftest')) {
    const r = selftest();
    for (const f of r.fail) process.stderr.write(`✕ ${f}\n`);
    process.stdout.write(`${r.line}\n`);
    process.exit(r.ok ? 0 : 1);
  }

  const papers = readPapers();
  const artifacts = readArtifacts();
  const records = readArtifactRecords();
  const declared = readDeclared();
  const c = census(papers, readBaseline(), artifacts, records, treeHasDefault, declared);

  if (argv.includes('--work-list')) {
    for (const f of c.unmarked) {
      const cand = c.workList[f] || [];
      const decl = c.declaredList[f] || [];
      if (decl.length) {
        for (const d of decl) {
          const miss = d.exact ? '' : ` (near miss: it names ${d.declared}, which no paper carries)`;
          const sup = d.superseded ? ' · the record carries `supersededFigure`, so its claims replace what the paper states — bind that field or re-cut the paper, never `claims`' : '';
          process.stdout.write(`${f} — DECLARED by ${ARTIFACT_DIR}/${d.name}${miss}${sup}\n`);
        }
      } else if (cand.length) {
        process.stdout.write(`${f} — token lead only (the names share a word, and no record declares a destination): ${ARTIFACT_DIR}/{${cand.join(', ')}}\n`);
      } else {
        /* TWO ABSENCES, AND THEY ARE NOT THE SAME READ. No token at all leaves the reader nothing to
           check; a token every declaration contradicts leaves a record the reader may want to see. */
        const raw = artifactCandidates(f, artifacts).length;
        process.stdout.write(raw ? `${f} — no artifact declares it, and ${raw} token lead(s) are decided against it\n` : `${f} — no artifact declares it, and none shares a slug token\n`);
      }
      /* THE PAPER'S OWN ANSWER TO "WHICH ARTIFACT". A record declares a destination, and the papers
         here have no record yet, so the only party that can name the producer is the paper. */
      const prod = c.producerList[f] || [];
      if (!prod.length) process.stdout.write('    produced by: the masthead declares no analysis tool\n');
      for (const pr of prod) {
        process.stdout.write(pr.kind === 'absent' ? `    produced by: ${pr.named}, which nothing in the tree carries\n` : `    produced by: ${pr.path} (${pr.kind})\n`);
      }
    }
    const declared = c.unmarked.filter((f) => (c.declaredList[f] || []).length).length;
    const tokenOnly = c.unmarked.filter((f) => !(c.declaredList[f] || []).length && (c.workList[f] || []).length).length;
    const withProducer = c.unmarked.filter((x) => (c.producerList[x] || []).some((pr) => pr.kind !== 'absent')).length;
    process.stdout.write(
      `· ${c.unmarked.length} unmarked paper(s): ${declared} declared by an artifact, ${tokenOnly} with a token lead only, ${withProducer} naming a producing artifact the tree carries\n`
    );
    for (const d of c.danglingPublished) process.stdout.write(`⚠ ${ARTIFACT_DIR}/${d.name} publishes into ${d.declared}, which nothing in the tree carries\n`);
    for (const d of c.pageDestinations) process.stdout.write(`· ${ARTIFACT_DIR}/${d.name} publishes into ${d.declared}, a page outside papers/ — it binds no paper number\n`);
    process.exit(0);
  }

  if (argv.includes('--write-baseline')) {
    const unmarked = {};
    for (const k of c.unmarked) unmarked[k] = BASELINE_REASON;
    /* THE DECLARATIONS ARE A READER'S WORK, AND THIS FLAG REWRITES THE WHOLE FILE. Carrying them
       through is load-bearing: a regeneration that dropped them would silently return two declared
       pages to the finding set, and the next run would baseline them again as unmarked debt. */
    const priorFile = existsSync(join(ROOT, BASELINE_PATH)) ? JSON.parse(readFileSync(join(ROOT, BASELINE_PATH), 'utf8')) : {};
    writeFileSync(
      join(writeRootOrDie(import.meta.url), BASELINE_PATH),
      `${JSON.stringify(
        {
          note: 'The papers that state a number no CLAIM marker and no TABLE-PROVENANCE stamp binds. GRANDFATHERED, never approved: each one needs a reader to bind one number to one committed artifact. The set may only SHRINK.',
          declaredNote: typeof priorFile.declaredNote === 'string' ? priorFile.declaredNote : DECLARED_NOTE,
          generated: new Date().toISOString().slice(0, 10),
          declared: priorFile.declared && typeof priorFile.declared === 'object' ? priorFile.declared : {},
          unmarked
        },
        null,
        1
      )}\n`
    );
    process.stdout.write(`paper-claim-markers: wrote ${Object.keys(unmarked).length} baselined paper(s) to ${BASELINE_PATH}\n`);
    process.exit(0);
  }

  /* The verdict judges the checkout of the run, so a run from another checkout refuses here. */
  ROOT = judgeRootOrDie(import.meta.url);

  /* THE RATCHET'S OTHER HALF: without it, appending to the baseline is the escape hatch. */
  let growth = [];
  let declaredGrowth = [];
  let growthExamined = null;
  const bi = argv.indexOf('--base');
  if (bi !== -1 && !argv[bi + 1]) {
    /* A STATED --base WITH NO VALUE examined nothing too (Shrike 413 A3). */
    growthExamined = false;
    process.stderr.write('· paper-claim-markers: --base carries no ref, so baseline growth was NOT examined\n');
  } else if (bi !== -1) {
    const ref = argv[bi + 1];
    const since = growthSince(ROOT, ref, readBaseline(), declared);
    growthExamined = since.examined;
    growth = since.growth;
    declaredGrowth = since.declaredGrowth;
    if (!growthExamined) process.stderr.write(`· paper-claim-markers: --base ${ref} gives no merge base with HEAD, so baseline growth was NOT examined\n`);
  }

  const reasons = [];
  if (c.unbaselined.length) reasons.push(`${c.unbaselined.length} paper(s) state a number outside the baseline`);
  if (c.unboundMarkers.length) reasons.push(`${c.unboundMarkers.length} hidden marker(s) do not bind the number printed after them`);
  if (c.bareClaims.length) reasons.push(`${c.bareClaims.length} claim marker(s) carry no FROM source, so no resolver reads them`);
  if (c.unresolvedBaseline.length) reasons.push(`${c.unresolvedBaseline.length} baseline key(s) name no paper`);
  if (growth.length) reasons.push(`${growth.length} key(s) APPENDED to the baseline — a ratchet may only shrink`);
  if (c.declarationProblems.length) reasons.push(`${c.declarationProblems.length} declared exclusion(s) do not hold`);
  if (c.unresolvedDeclared.length) reasons.push(`${c.unresolvedDeclared.length} declared key(s) name no paper`);
  if (c.declaredAlsoBaselined.length) reasons.push(`${c.declaredAlsoBaselined.length} page(s) are declared excluded AND baselined as unmarked`);
  const base = censusStatus(c);
  const status = finalStatus(base, reasons, growthExamined);
  if (status === 'UNKNOWN') reasons.push('a stated --base did not resolve, so baseline growth was NOT examined');

  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(verdictOf({ c, growth, status, reason: reasons.join('; ') || null, growthExamined, declaredGrowth }), null, 1)}\n`);
  } else {
    for (const f of c.unbaselined) process.stderr.write(`✕ ${f} — a published number binds to nothing: add a CLAIM marker or a TABLE-PROVENANCE stamp\n`);
    for (const u of c.unboundMarkers) process.stderr.write(`✕ ${u}\n`);
    for (const b of c.bareClaims) process.stderr.write(`✕ ${b} — write the marker as CLAIM name = value FROM <artifact>#<key>\n`);
    for (const k of c.unresolvedBaseline) process.stderr.write(`✕ ${BASELINE_PATH} holds "${k}", which names no paper — drop the key\n`);
    for (const g of growth) process.stderr.write(`✕ ${BASELINE_PATH} gained "${g}" — the baseline may only shrink\n`);
    for (const m of c.declarationProblems) process.stderr.write(`✕ ${m}\n`);
    for (const k of c.unresolvedDeclared) process.stderr.write(`✕ ${BASELINE_PATH} declares "${k}" excluded, and that names no paper — drop the declaration\n`);
    for (const k of c.declaredAlsoBaselined) process.stderr.write(`✕ ${BASELINE_PATH} declares "${k}" excluded AND baselines it as unmarked — drop the unmarked key\n`);
    for (const k of c.redundantDeclarations) process.stdout.write(`· ${k} — the computed screen already excludes it, so the declaration is redundant\n`);
    for (const g of declaredGrowth) process.stdout.write(`· ${BASELINE_PATH} gained the declaration "${g}" — a reader asserted it, and this run reports it\n`);
    for (const m of c.malformedStamps) process.stdout.write(`· ${m} — the stamp binds nothing until it resolves\n`);
    if (c.discharged.length) process.stdout.write(`· ${c.discharged.length} baselined paper(s) now carry a marker — drop them with --write-baseline\n`);
    if (status === 'PASS')
      process.stdout.write(
        `paper-claim-markers: ✓ PASS — ${c.checked} of ${c.eligible} papers checked, ${c.marked} marked by ${c.claims} CLAIM marker(s) and ${c.stamps} stamp(s), ${c.unmarked.length} grandfathered, ${c.declaredExclusions} declared excluded\n`
      );
    else process.stderr.write(`\npaper-claim-markers: ${status} — ${reasons.join('; ') || 'the census examined nothing'}\n`);
  }
  process.exit(exitOf(status));
}

if (isCliEntry(import.meta.url)) main();
