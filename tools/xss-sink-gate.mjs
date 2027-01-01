#!/usr/bin/env node
/*
 * xss-sink-gate.mjs — regression gate for XSS sink fixes.
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * #3318/#3343 fixed XSS sinks by routing all untrusted strings through the
 * canonical escaper (dex-escape.js: escapeHTML). This gate fails if a PR adds
 * a new innerHTML sink without an accompanying escape call.
 *
 * Heuristic (diff-based): an added line containing `innerHTML` has its RHS
 * analyzed. All `escapeHTML()`/`esc()` calls are stripped (their arguments
 * are safe), string literals are stripped (static), and any remaining
 * identifiers are flagged as potentially unescaped. A line like
 * `el.innerHTML = userInput + escapeHTML(safeVar)` FAILS because `userInput`
 * survives the stripping.
 *
 * THE WHOLE STATEMENT, from 2026-12-29. The gate parses each changed file with
 * `acorn` and reads the whole value that a sink gets. Before, it read one line, so
 * `el.innerHTML = \`` with its template on the next lines read as clean: three
 * GlucoDex sinks passed that way, and one printed a meal name of the user's file as
 * markup (#9533). `outerHTML` and `insertAdjacentHTML` are sinks too. An added line
 * inside an OLDER sink is counted and printed, and it is not judged.
 *
 * NOT READ: markup that a string builds with a handler in it, `Object.assign`, `srcdoc`, `setHTMLUnsafe`
 * `document.write`, and an inline handler with no quotes.
 *
 * LIMITS: This is still heuristic. It cannot track data flow
 * through a variable or a function return, so `el.innerHTML = html` needs a reader. It DOES credit a file-local
 * escaper alias from 2026-11-12, by reading that one declaration's own body
 * (see A LOCAL ESCAPER EARNS ITS CREDIT below); an alias it cannot verify
 * there earns nothing. The words of a
 * template are literal text, and each name inside its `${...}` is flagged. Where safety cannot be established, the gate fails
 * conservatively. Human review is required for complex cases. Do not describe
 * it as comprehensive XSS detection.
 *
 * This is intentionally strict. If the input is statically trusted, document
 * why and add the line to the ALLOW table below. That table was prose only
 * until 2026-11-10: the header named it, no code read it, so the single way
 * past a false positive was to lower the ratchet baseline — which hides the
 * line instead of naming it. ALLOW now has teeth (see the staleness leg).
 *
 * Usage: node tools/xss-sink-gate.mjs --base <sha> | --full-tree | --selftest
 */

import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgv, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { blankComments, classify, CLS_CODE } from './js-lex.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

/* `acorn` is an exact dependency of this repo. A tree without it gets exit 2 and the reason: the gate
   could not look, and that is no pass. */
const PARSE = (() => {
  try {
    return createRequire(import.meta.url)('acorn').parse;
  } catch {
    return null;
  }
})();

// Known-safe identifiers (not user data).
const SAFE_IDENTS = new Set(['true', 'false', 'null', 'undefined', 'this']);

/* ── A LOCAL ESCAPER EARNS ITS CREDIT ─────────────────────────────────────────────────────────────
   The gate knew two NAMES, so a file that escapes through its own alias got no credit and a
   CORRECT fix read as a violation: job 131150408186 on #4959 named `escHtml` ITSELF as the unescaped
   identifier in `pat-feasibility.js`, where `escHtml` escapes `& < > "` (row
   2026-11-12-sink-gate-knows-two-escaper-names). A third name is not the remedy, because a name
   proves nothing about what a function does — `data-unifier-app.js` and `cpapdex-render.js` each
   declare an `esc` that leaves `"` alone, and each is credited today for being called `esc`.

   So a declaration whose NAME proposes an escaper is credited when its BODY either delegates to the
   canonical `escapeHTML` or escapes all four of `& < > "` itself. The quote is in that set because of
   the ATTRIBUTE finding (`tests/dex-tests.js` §8b-ii): `title="` + v + `"` breaks out on a bare quote
   with no angle bracket in sight, so a quote-blind escaper is not one.

   THE TWO CANONICAL NAMES KEEP THEIR NAME-BASED CREDIT, so this widens the gate and reds no tree
   nobody changed. The census in `--full-tree` is what makes the remaining name-only credit visible:
   it names every candidate declaration this rule could not verify.

   LIMITS: one declaration, one hop, one file. A delegation through a second alias, a method on an
   object, and an escaper imported from elsewhere are not followed and earn nothing. The span is
   brace-matched over `js-lex`'s classification — the ONE regex-aware lexer, never a second copy
   (`tools/js-lex.mjs` header) — and a body whose braces do not balance there is refused, not
   guessed at. */
export const MUST_ESCAPE = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;']
];
/* The name only PROPOSES a candidate; `escaperCredit` decides. A narrow proposal keeps a generic
   helper that happens to carry four replaces from laundering a sink it never escaped. */
const ESCAPER_NAME_RE = /^(?:esc|escape)[A-Za-z0-9_$]*$/;
/* A FUNCTION, not merely a name with an `=` after it. The first form took `const escal = perHour[0]
   > 0 ? … : 0` (`ecgdex-dsp.js:1897`, an escalation percentage) as a candidate and reported it as an
   unverified escaper, which is a census of nothing. The three accepted shapes are a declaration, a
   function expression, and an arrow. */
const DECL_RE = /\b(?:function\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:function\b|(?:\([^)]*\)|[A-Za-z_$][\w$]*)(?=\s*=>)))/g;
/* THE THREE ALTERNATIVES ARE DISJOINT ON THEIR FIRST CHARACTER, and that is what makes this scan
   LINEAR. The first form ended `[^/\\\n]`, which matched `[` and `]` itself, so `[]` parsed two ways
   and CodeQL `js/redos` rated it HIGH: exponential backtracking on a string that opens `.replace(/`
   and repeats `[]` (alert 303 against #4963, which merged with that alert unresolved because CodeQL
   is not a required context). A bare `]` outside a character class now ends the scan and the pattern
   earns no credit. That is the fail-closed direction and it costs this gate nothing: every character
   it must see — `&`, `<`, `>` and `"` — is either bare or inside a class. */
const REPLACE_PAT_RE = /\.replace\(\s*(\/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[\]])+\/[a-z]*)/g;

/* Strings and comments blanked to spaces, OFFSETS PRESERVED, so a `{` or a `;` inside a literal
   cannot end a body and a `/[&<>"]/` cannot desynchronise the scan — the defect `js-lex`'s header
   records. A regex literal's body stays CODE there, so a brace inside one can still refuse a span,
   which is the safe direction. */
function structureOf(src) {
  const cls = classify(src);
  let out = '';
  for (let i = 0; i < src.length; i++) out += cls[i] === CLS_CODE ? src[i] : src[i] === '\n' ? '\n' : ' ';
  return out;
}

/**
 * PURE CORE #4 — the body span of a declaration starting at `from`, read off the structural copy:
 * `{ … }` brace-matched, or an expression-bodied arrow up to its `;`.
 * @returns {[number, number]|null} null when neither closes — no span, no credit.
 */
export function declSpan(struct, from) {
  const brace = struct.indexOf('{', from);
  const arrow = struct.indexOf('=>', from);
  const semi = struct.indexOf(';', from);
  const braceIsBody = brace >= 0 && (semi < 0 || brace < semi) && (arrow < 0 || arrow > brace || /^\s*$/.test(struct.slice(arrow + 2, brace)));
  if (braceIsBody) {
    let depth = 0;
    for (let i = brace; i < struct.length; i++) {
      if (struct[i] === '{') depth += 1;
      else if (struct[i] === '}') {
        depth -= 1;
        if (depth === 0) return [brace, i + 1];
      }
    }
    return null;
  }
  if (arrow >= 0 && semi > arrow) return [arrow, semi + 1];
  return null;
}

/**
 * PURE CORE #5 — does this declaration body escape what an HTML sink needs escaped?
 * @returns {{credited: boolean, reason: string}}
 */
export function escaperCredit(body) {
  if (!body) return { credited: false, reason: 'its body does not close, so nothing was read' };
  if (/\bescapeHTML\s*\(/.test(body)) return { credited: true, reason: 'delegates to the canonical escapeHTML' };
  const pats = [...body.matchAll(REPLACE_PAT_RE)].map((m) => m[1]);
  if (!pats.length) return { credited: false, reason: 'it neither delegates to escapeHTML nor replaces anything' };
  const missing = MUST_ESCAPE.filter(([ch, ent]) => !(pats.some((pat) => pat.includes(ch)) && body.includes(ent))).map(([ch]) => ch);
  return missing.length ? { credited: false, reason: `its own replace chain does not escape ${missing.join(' ')}` } : { credited: true, reason: 'escapes & < > " itself' };
}

/**
 * PURE CORE #6 — the escaper names a FILE may be credited for, and the candidates that earned nothing.
 * @returns {{credited: string[], unverified: Array<{name: string, reason: string}>}}
 */
export function localEscapers(src) {
  const text = String(src || '');
  const struct = structureOf(text);
  const bare = blankComments(text);
  const credited = [];
  const unverified = [];
  for (const m of struct.matchAll(DECL_RE)) {
    const name = m[1] || m[2];
    if (!ESCAPER_NAME_RE.test(name)) continue;
    const span = declSpan(struct, m.index + m[0].length);
    const r = escaperCredit(span ? bare.slice(span[0], span[1]) : null);
    if (r.credited) {
      if (!credited.includes(name)) credited.push(name);
    } else if (!unverified.some((u) => u.name === name)) unverified.push({ name, reason: r.reason });
  }
  return { credited, unverified: unverified.filter((u) => !credited.includes(u.name)) };
}

/* 🔴 A SHADOWED CANONICAL NAME LOSES ITS CREDIT IN THAT FILE. Until 2026-11-12 `escapeHTML` and `esc`
   rode in unconditionally, so a quote-blind local `esc` kept its credit by NAME. A file that declares the
   name with a body that earned nothing gets no credit for it, and a file that declares nothing is untouched. */
/* The second argument of `classifySinkLine` and the return of `escapersFor` accept TWO shapes: a
   file's earned NAMES, which is what every caller passed before 2026-11-12, or the whole
   `localEscapers` result, which also carries the shadowed set. The array shape keeps working and
   earns no shadow, so an older caller reads exactly as it did. */
function escaperSets(escapers) {
  if (!escapers) return { credited: [], shadowed: [] };
  if (Array.isArray(escapers)) return { credited: escapers, shadowed: [] };
  const un = escapers.unverified || [];
  return {
    credited: escapers.credited || [],
    shadowed: un.map((u) => (typeof u === 'string' ? u : u && u.name)).filter(Boolean)
  };
}

/* ── ALLOW — statements a human read, with the reason ─────────────────────────────────────────────
   The heuristic judges ONE statement and cannot follow a value into the function that escaped it;
   its own LIMITS paragraph says so. A renderer that assembles markup in builders and writes it
   through a single helper therefore fails AT the helper, where no identifier can be escaped,
   because escaping assembled markup would escape the markup itself.

   `{ file, match, reason }`, all three required. `match` is literal text and never a pattern. It is
   the start of the statement, and after it only the argument list of the call it names and a `;` may
   stand (allowTailOk), so an entry cannot widen to cover a line nobody read. An entry with `opens: true`
   names the first lines of a long value, and its reason speaks for all of that value. It is scoped to one
   file, so the same statement elsewhere is still caught. The staleness leg in --full-tree is what
   stops this table from rotting into blanket approval: an entry that matches no sink in the tree
   FAILS the gate rather than sitting there. */
const ALLOW = [
  {
    file: 'data-unifier-app.js',
    match: "rowsEl.insertAdjacentHTML('beforeend', savedHTML(res.saved))",
    reason:
      'the result rows of a saved export. Read 2026-12-30: `savedHTML` passes each value through `esc`. Each label, grade and note is a literal of `savedRows`; the file name only selects a literal note and never enters the markup.'
  },
  {
    file: 'capture-host/workbench.js',
    match: '$(id).innerHTML = html',
    reason:
      'the ONE write of the page: `put(id, html)`. Read 2026-12-28, each caller: a text from the box, a file name or an error message passes `esc` (the monitor\'s own) where its template takes it; a text cut from the monitor\'s drawn strip is escaped there, and `plain` drops its tags and escapes a "<" that stays; the rest are constants and `toFixed` numbers. `test_a_text_from_the_box_cannot_become_markup` plants a tag in each named field'
  },
  {
    file: 'ecgdex-render.js',
    match: 'el.innerHTML = head + \'<div class="ov-none">No beat was detected in this recording.</div>\'',
    reason: 'the beat panel of the first screen with no beat. `head` is the literal two lines above: an icon of the page sprite and two words.'
  },
  {
    file: 'ecgdex-render.js',
    match: 'el.innerHTML = beatHtml',
    reason:
      'the beat panel of the first screen. renderBeatPanel builds beatHtml on the line above from sample values, beat counts and toFixed numbers, an ISO clock slice, the class names of CLS_NAME, literal reasons of beatInterval and badge markup. No file name and no text of a file reaches it.'
  },
  {
    file: 'ecgdex-render.js',
    match: 'tiles.innerHTML = overviewTiles(r)',
    reason:
      'the four figure tiles of the first screen. overviewTiles prints numbers of the finished result, literal labels, badge markup and the absence reasons, which are literals of ecgdex-dsp.js. No file name reaches it.'
  },
  {
    file: 'ecgdex-render.js',
    match: "doctor.innerHTML = global.DexDoctor ? global.DexDoctor.html(doctorNote(r)) : ''",
    reason:
      'the doctor sentence of Whole Night. doctorNote passes one true or false, one run length in minutes and two literal labels. DexDoctor.html prints the literal reasons and texts of dex-doctor-render.js and badge markup. No file name and no text of a file reaches it.'
  },
  {
    file: 'ecgdex-render.js',
    match: 'panels.innerHTML = overviewPanels(r)',
    reason:
      'the three panels of the first screen. overviewPanels prints counts, percentages, literal labels, the absence reasons of ecgdex-dsp.js, the poincare chart and the version badge of this page. It names the source as one of two literals, never by its file name.'
  },
  {
    file: 'ecgdex-render.js',
    match: 'el.innerHTML = loadHtml',
    reason: 'the load panel. loadHtml holds literal markup and one of three literal titles. The step, the share and the time left go in later as textContent.'
  },
  {
    file: 'ecgdex-render.js',
    match: 'box.innerHTML = askHtml',
    reason: 'the question before very large files. askHtml holds literal markup and two rounded numbers: the size of the drop and the time that the app works out from it.'
  },
  {
    file: 'ecgdex-render.js',
    match: 'box.innerHTML = firstTiles',
    reason:
      'the first figures of a night that still loads. firstTiles is nightTiles, the same builder as the tiles of the first screen, over three medians, a rate and a share of the analysis, with one literal empty tile behind it. No file name reaches it.'
  },
  {
    file: 'dex-timeline-render.js',
    match: 'el.innerHTML = block',
    reason:
      'the shared time axis, moved out of ecgdex-night-render.js on 2026-12-29. block holds literal markup, the lane list and the texts of the app script (literals of that file), coordinates that it calculates from finite numbers, and clock times. A value passes esc, and a gap reason passes through the word list of the app or through esc. No file name reaches it. An app that gives a lane name from a file breaks this reason: its reader checks the lane list'
  },
  {
    file: 'dex-timeline-render.js',
    match: "$(chart + 'v-' + def.id).innerHTML = value",
    reason: 'the value of one lane at the selected time. The value and the gap reason pass esc, which escapes five characters. The unit and the lane name are literals of the lane list of the app.'
  },
  {
    file: 'ppgdex-app.js',
    match: '$(\'qualityCard\').innerHTML = `<div class="card-h">How the signal score works</div>',
    opens: true,
    reason:
      'the card of the signal score. It prints literal text, badge markup of literal labels, counts, and the sensor ribbon that is drawn from finite numbers. No file name and no text of a file reaches it.'
  },
  {
    file: 'ppgdex-app.js',
    match: "$('secondTimingBody').innerHTML = note('This is a comparison. The main rMSSD of this page does not use it.') +",
    opens: true,
    reason:
      'the card of the second pulse timing. Each name, value, unit and sentence passes _pgesc. The rest is literal markup and evBadge markup of the three literal row names of secondTiming. No file name and no text of a file reaches it.'
  },
  {
    file: 'ppgdex-app.js',
    match: "$('cnTiles').innerHTML = cards.join('')",
    reason: 'the cards of the Across Nights page. They print the literal names and units of the metric list, finite numbers, and dates made from finite times. No file name reaches them.'
  },
  {
    file: 'ppgdex-app.js',
    match: "$('cnCharts').innerHTML = charts.join('')",
    reason:
      'the charts of the Across Nights page. They print the literal names and units of the metric list, the trend words of crossnight-envelope.js, coordinates made from finite numbers, and dates. No file name reaches them.'
  },
  {
    file: 'ppgdex-night-render.js',
    match: '$(now.id).innerHTML = `<div class="card-h">${now.title} <span class="st-note">${now.note}</span></div>` + TL.second(now.id, now.lanes)',
    reason: 'the second time chart of a page. The title, the note and the lanes are literals of CHARTS in that file, and the shared time axis draws the lanes. No file name reaches it.'
  },
  {
    file: 'ppgdex-night-render.js',
    match: 'el.innerHTML = html',
    reason:
      'the one sink helper (put) for the cards, the small tables and the summaries of the PpgDex pages. The builders print numbers through num, literal labels, clock times and badge markup. A reason or a grade text from the analysis passes esc. No file name reaches it.'
  },
  {
    file: 'pulsedex-overview.js',
    match: 'wrap.innerHTML = html',
    reason:
      'the notes above the summary of the PulseDex home page. The tier and the note of a refusal pass escapeHTML. The rest is literal text, counts, day spans and registry badges. No file name and no cell of a file reaches it.'
  },
  {
    file: 'pulsedex-overview.js',
    match: 'el.innerHTML = PX_PAGES[id]',
    opens: true,
    reason:
      'the number cards of the PulseDex pages. The names, units and ranges are literals, and the values are numbers of the analysis. The reason of an absent value passes pxWhy, which reads a table of literals and escapes a code that the table does not hold. No file name and no cell of a file reaches it.'
  },
  {
    file: 'pulsedex-overview.js',
    match: 'el.innerHTML = html',
    reason:
      'the PulseDex summary card. It holds the same literals and numbers as the number cards, and each reason passes pxWhy, which escapes a code that its table does not hold. No file name and no cell of a file reaches it.'
  },
  {
    file: 'pulsedex-render.js',
    match: 'wrap.innerHTML = html',
    reason:
      'the frame of the four trend charts. The titles are literals and the badges come from the registry. The caption of pdTrendCaption holds counts, and each reason code in it passes escapeHTML.'
  },
  {
    file: 'oxydex-look-render.js',
    match: 'el.innerHTML = html',
    reason:
      'the one writer of the OxyDex pages. The charts hold literal markup, numbers and clock times. Each text of a tile, each date, each name and each count of the quality page passes esc, which calls window.escHTML, and a number of a dip or of a chart passes Number.isFinite. A badge is the markup of the registry. A group in tests/dex-tests.js gives it a date and a saved file with markup in them. No file name reaches it.'
  },
  {
    file: 'oxydex-look-render.js',
    match: "el.insertAdjacentHTML('beforeend', html)",
    reason:
      'the one writer that adds to an element of the OxyDex pages. It gets a badge of the registry with a literal grade, a literal sentence, or a flagged number whose name and value are the text of a tile and pass esc. No file name reaches it.'
  },
  {
    file: 'integrator-look-render.js',
    match: 'el.innerHTML = h',
    reason:
      'the one writer of the Integrator pages. The charts hold literal markup, numbers and clock times that the app made from tMs. The name of a source, a reason, a stored label and a device name pass esc, and a group in tests/dex-tests.js gives it a source name with markup. A badge is the markup of the registry with a literal grade.'
  },
  {
    file: 'hrvdex-look-render.js',
    match: 'el.innerHTML = h',
    reason:
      'the one writer of the HRVDex pages. The charts hold literal markup, literal series names, numbers and dates that the app made from tMs. A metric name of the two lists and the date of a point or a row pass esc. A badge is the markup of the registry. A group in tests/dex-tests.js gives it a date with markup in it. No file name and no free text of a file reaches it.'
  },
  {
    file: 'pulsedex-look-render.js',
    match: 'el.innerHTML = html',
    reason:
      'the one writer of the PulseDex pages. The charts hold literal markup, numbers and clock times. The reason of a gap passes reasonText of dex-timeline-render.js, which escapes five characters, and a group in tests/dex-tests.js gives it a reason with markup in it. A day label is a date or a count. No file name reaches it.'
  },
  {
    file: 'eegdex-night-render.js',
    match: 'el.innerHTML = html',
    reason:
      'the one writer of the EEGDex pages. The number cards, counts and tables hold literal markup, numbers from Number.toFixed, and reasons. A reason, a unit and the channel label of the file pass esc, which escapes five characters. A group in tests/dex-tests.js gives it a channel label with markup in it. No file name reaches it.'
  },
  {
    file: 'ecgdex-night-render.js',
    match: 'list.innerHTML = notes(r)',
    reason: 'the counts below the time axis. notes prints counts as escaped numbers, literal labels, literal page names and badge markup. No file name reaches it.'
  },

  {
    file: 'ecgdex-night-render.js',
    match: 'sum.innerHTML = summary(r)',
    reason:
      'the Measurement Summary of the Whole Night page. summary prints literal row names, sentences and tags, evBadge markup of literal labels, and numbers that pass Number.isFinite or a comparison with 0. Each reason of the analysis passes esc. No file name reaches it.'
  },
  {
    file: 'ecgdex-freq-render.js',
    match: 'host.innerHTML = html(R, got)',
    reason:
      'the picture of the power by frequency. html prints literal names, evBadge markup of literal labels, coordinates and counts that it calculates from finite numbers, and clock times. No file name reaches it.'
  },
  {
    file: 'ecgdex-freq-render.js',
    match: 'host.innerHTML = `<p class="hv-p">There is no picture: ${got.reason}.</p>`',
    reason: 'the picture of the power by frequency. The reason is one of the literal texts of columns. No file name reaches it.'
  },
  {
    file: 'ecgdex-hrv-render.js',
    match: "$('hvSpecBody').innerHTML = spectrum(r)",
    reason:
      'the frequency spectrum of the HR Variability page. spectrum prints literal text, evBadge markup of a literal label, and coordinates, axis values and frequencies that it calculates from finite numbers. The absent reason passes why, which escapes it. No file name reaches it.'
  },
  {
    file: 'cpapdex-app.js',
    match: "host.innerHTML = R.pagePart('nights', history) + R.pagePart('quality', acq, true) + R.renderNight(CURRENT)",
    reason:
      'the rows of the night, as before the pages. pagePart puts literal markup around a body that cpapdex-render.js built, and that file escapes each text of a file through its esc. Markup in each text and number field of an export, and in file names, put no element in the page (2026-12-29).'
  },
  {
    file: 'cpapdex-app.js',
    match: "host.innerHTML = R && R.renderReviewView ? R.pagePart('home', '<div data-dx-result>' + R.renderReviewView(review) + '</div>', true) : ''",
    reason:
      'the review of a saved export, as before the pages. pagePart adds literal markup, and renderReviewView escapes each text of the export. The same test with markup in each field put no element in the page (2026-12-29).'
  },
  {
    file: 'cpapdex-night-render.js',
    match: 'el.innerHTML = html',
    reason:
      'the one writer of the CPAPDex pages. Each page is literal markup, badge markup of registry ids, and numbers: fmtBand or toFixed formats a measured value, and a count such as the sessions of a night prints as a number of the analysis. The mode of the machine passes through esc. A reason from a file or an export passes through the word list and then through esc, and so does the note of the fusion. A test gives it a reason with an img tag and reads the escaped text.'
  },
  {
    file: 'ecgdex-hrv-render.js',
    match: 'more.innerHTML = html',
    reason:
      'the two trends of the HR Variability page. trend prints literal titles, evBadge markup of two literal labels, and lineChart over the numbers of the 5-minute windows. The two formatters give Number.toFixed and a literal unit. No file name reaches it.'
  },
  {
    file: 'ecgdex-hrv-render.js',
    match: 'dist.innerHTML = html',
    reason:
      'the distribution of the beat intervals. histogram prints coordinates and axis values that it calculates from finite numbers, and literal markup. The badge label is a literal. No file name reaches it.'
  },
  {
    file: 'ecgdex-beats-render.js',
    match: 'top.innerHTML = row',
    reason:
      'the tiles of the Beats & Rhythm page. tiles prints literal names, evBadge markup of literal labels, and counts of the analysis through Number.toLocaleString. The rhythm tile prints one of three literal words and two numbers. No file name reaches it.'
  },
  {
    file: 'ecgdex-beats-render.js',
    match: 'host.innerHTML = body',
    reason:
      'the map of the beats through the night. night prints coordinates that it calculates from finite times, literal lane names and clock marks from a finite start time. No file name reaches it.'
  },
  {
    file: 'ecgdex-beats-render.js',
    match: 'dot.innerHTML = html',
    reason: 'the plot of the interval before and after each beat. scatter prints whole coordinates, axis values that it calculates from finite numbers, and literal markup.'
  },
  {
    file: 'ecgdex-beats-render.js',
    match: 'shape.innerHTML = html',
    reason: 'the distribution of the match to the typical beat. match prints coordinates and counts that it calculates from finite numbers, and literal markup.'
  },
  {
    file: 'ecgdex-sleep-render.js',
    match: 'top.innerHTML = row',
    reason:
      'the tiles of the Sleep & Surges page. tiles prints literal names, evBadge markup of literal labels, and numbers of the analysis. Each reason and the word of the link pass esc, which escapes five characters. No file name reaches it.'
  },
  {
    file: 'ecgdex-sleep-render.js',
    match: 'host.innerHTML = block',
    reason:
      'the night chart of the Sleep & Surges page. It is literal markup, the rows that ecgdex-night-render.js builds for its own page, and the causes of the surge search, which pass esc, with their time. No file name reaches it.'
  },
  {
    file: 'ecgdex-checks-render.js',
    match: 'el.innerHTML = html',
    reason:
      'put writes the tiles and the charts of three pages. The makers print literal names, evBadge markup of literal labels, and values from finite numbers. A reason of the analysis passes esc, which escapes five characters. No file name reaches it.'
  },
  {
    file: 'ecgdex-nights-render.js',
    match: "$('ntTiles').innerHTML = tiles(kept, undated, gaps)",
    reason: 'the tiles of the Across Nights page. tiles prints literal names, evBadge markup of literal labels, dates made from finite times and numbers. No file name reaches it.'
  },
  {
    file: 'ecgdex-nights-render.js',
    match: 'box.innerHTML = kept.length ? ownNights(kept, OPEN) + groups.map(card).join(\'\') : \'<div class="card"><p class="nt-no">No recording with a date is in this period.</p></div>\'',
    reason:
      'the charts of the Across Nights page. ownNights gives literal names, finite numbers and dates to dex-forms-render.js, which escapes each text. chart prints literal names and units, coordinates and values that it calculates from finite numbers, and dates made from finite times. No file name reaches it.'
  },
  {
    file: 'ecgdex-nights-render.js',
    match: 'td.innerHTML = small(BLOCK, rows[i])',
    reason:
      'the small charts of the trend table on the Across Nights page. small prints the literal names and units of the cross-night engine, coordinates and values that it calculates from finite numbers, and dates made from finite times. No file name reaches it.'
  },
  {
    file: 'ecgdex-nights-render.js',
    match: "$('ntTable').innerHTML = kept.length || undated.length ? table(kept, undated, gaps) : ''",
    reason:
      'the night table. table prints literal names, finite numbers and dates. The key of a recording can hold a file name, and it passes esc, which escapes five characters, into a quoted attribute.'
  },
  {
    file: 'hrvdex-render.js',
    match: "srbLabel.innerHTML = (score != null ? evBadge('HRV Score') : '') + 'HRV Score'",
    reason:
      "the label of the vendor score in the side bar. `score` is only compared with null and never printed. The label of evBadge is the literal 'HRV Score', so its output is MetricRegistry.badge() markup only."
  },
  {
    file: 'hrvdex-render.js',
    match: "el.innerHTML = evBadge('SDNN') + ' ' + escapeHTML(text)",
    reason:
      "the line above the all-night charts that names the rows they leave out (Tern #24321). The label of evBadge is the literal 'SDNN', so its output is MetricRegistry.badge() markup only. The text goes through escapeHTML, and it holds counts and fixed words."
  },
  {
    file: 'breathing-rate-night.js',
    match: 'doc.getElementById(name + id).innerHTML = html',
    reason:
      'the one sink helper (put) of the breathing rate page. Each builder that feeds it (tiles, hourTable, clockNote, reading, chart, legend, none) passes text through esc(), which `night-windows.js` declares. No builder prints a file name. The other terms are literal markup, colour constants, badge() over a static grade, and numbers.'
  },
  {
    file: 'mask-leak-night.js',
    match: 'doc.getElementById(id).innerHTML = html',
    reason:
      'the one sink helper (put) of the mask leak page. Each builder that feeds it (tiles, stretchTable, clockNote, reading, chart, none) passes its text through esc(), which `night-windows.js` declares. The other terms are literal markup, colour constants, badge() over a static grade, clock(), and numbers from toFixed.'
  },
  {
    file: 'event-response-night.js',
    match: 'doc.getElementById(id).innerHTML = html',
    reason:
      'the one sink helper (put) of the event response page. Each builder that feeds it (tiles, classTable, eventTable, clockNote, reading, chart, none) passes the text of a file through esc(), which `night-windows.js` declares. The other terms are literal markup, colour constants, badge() over a static grade, and numbers from toFixed.'
  },
  {
    file: 'clock-agreement-night.js',
    match: 'doc.getElementById(id).innerHTML = html',
    reason:
      'the one sink helper (put) of the clock agreement page. Each builder that feeds it (headline, streamTable, chart, stepTable, pairTable, hostTable, none) passes the text of a file through esc(), which this file declares. The other terms are literal markup, colour constants, badge() over a static grade, and numbers from toFixed.'
  },
  {
    file: 'ecgdex-app.js',
    match: 'el.innerHTML = klopRun',
    reason: 'the Klopytat progress ring. klopRun is one literal markup string. The percentage and the time go in by textContent.'
  },
  {
    file: 'ecgdex-app.js',
    match: 'el.innerHTML = klopTiles',
    reason: 'the Klopytat tiles. klopTiles holds literal markup, registry badges, three counts and one percentage of the caller, and the PVC count of the page. The limits text goes in by textContent.'
  },
  {
    file: 'ecgdex-app.js',
    match: 'el.innerHTML = html',
    reason:
      "the one sink helper (_sqSet) for the two signal-quality cards. Both builders live in ecgdex-render.js (sqTable, sqDriftPanels) and interpolate only repo constants \u2014 the \u00a73 fact labels, the sidecar ledger's own file names and labels, the pre-stated reason strings \u2014 plus numbers through _sqNum and SVG from lineChart. No dropped filename and no other user string reaches either builder, and the only raw markup is evBadge() output, which is MetricRegistry.badge() over a registry key."
  },
  {
    file: 'ecgdex-app.js',
    match: "$('tachoBody').innerHTML = UI.lineChart",
    reason:
      'the RR tachogram chart, read when this diff gave its y axis a unit. lineChart (ecgdex-render.js) writes text in exactly three places, opts.yfmt(ymx), opts.yfmt(ymn) and opts.xfmt(x), and this call site passes two arrow functions whose whole output is Number.toFixed(0) plus a literal unit string. Everything else the builder emits is a number through toFixed or a C.* colour constant. `tach` holds {x, y} numbers taken from r.tt and r.nn, so no filename and no other input string reaches the call.'
  },
  {
    file: 'ecgdex-app.js',
    match: "$('poincareBody').innerHTML = UI.poincare",
    reason:
      'the Poincare scatter card, read when this diff gave the builder its gap mask. poincare (ecgdex-render.js) writes text in exactly two places, the two literal axis labels. Every other interpolated value is a number through toFixed(1) or a C.* colour constant, and the ellipse arm is guarded by a boolean. The four arguments are numbers and flags: r.poincareNN holds RR intervals, r.sd1 and r.sd2 are numbers or null, and r.poincareSplice holds 0/1 pair flags. So no filename and no other input string reaches the call.'
  },
  {
    file: 'ppgdex-app.js',
    match: 'el.innerHTML = html',
    reason:
      "the one sink helper (_sqSet) for the signal-quality table card. The builder is sqTable in sq-table.js through ppgdex-render.js, and it interpolates only repo constants \u2014 the \u00a73 fact labels, the sidecar ledger's own file names and labels, the pre-stated reason strings \u2014 plus numbers through _sqNum and SVG from lineChart. No dropped filename and no other user string reaches the builder, and the only raw markup is evBadge() output, which is MetricRegistry.badge() over a registry key."
  },
  {
    file: 'glucodex-app.js',
    match: "$('sensorCard').innerHTML = h",
    reason:
      'the signal-quality table card. Three values reach `h`. The first is sqTable in sq-table.js, over the cells that glucoSignalQuality (glucodex-dsp.js) builds: every label, unit, scope note and reason there is a string literal of the repo, each value is a number, and no filename and no vendor string enters it. The second is the ledger reason, a literal that goes through _gesc. The third is the message of a thrown error, which also goes through _gesc. The only raw markup is MetricRegistry.badge() over a registry key.'
  },
  {
    file: 'eegdex-app.js',
    match: 'el.innerHTML = html',
    reason:
      "the one sink helper (_sqSet) for the signal-quality table card. The builder is sqTable in sq-table.js, and it interpolates the \u00a73 fact labels, the node's own pre-stated reason strings and numbers through _sqNum. EEGDex is the first adopter whose channel label and physical unit come out of a FILE rather than out of the repo, and sq-table.js escapes both through _sqEsc (dex-escape.js), which EEGDex.html carries. The only raw markup is evBadge() output, which is MetricRegistry.badge() over a registry key."
  },
  {
    file: 'glucodex-pages-render.js',
    match: 'host.innerHTML = html',
    reason:
      "the file's one sink helper (put). A name that comes from the reader or from a file (a meal, a food note, a word of the ECGDex file) goes through esc() first; the leg 'a meal name from the reader is text, not HTML' holds it. The other values are numbers, clock times and fixed words, and the only raw markup is MetricRegistry.badge() output via ev() and the shared parts."
  },
  {
    file: 'eegdex-render.js',
    match: 'el.innerHTML = html',
    reason:
      "the file's one sink helper (setHTML). Every value its builders interpolate goes through esc() or a number formatter, and the only raw markup is MetricRegistry.badge() output via evBadge(). The two EDF-derived strings — the channel label and the physical dimension — reach HTML only through row() and kpi(), which escape them."
  },
  {
    file: 'sensor-trio-night.js',
    match: "u.innerHTML = (real && s != null ? evb(useMeas ? 'refNight' : 'hat') + ' ' : '') + esc(txt) + (rh ? ' · ' + evb('hatRef') + ' ' + esc(rh) : '')",
    reason:
      "the per-corner σ caption. `real`, `s` and `useMeas` only choose a branch and are never written into the markup. evb() returns MetricRegistry.badge() markup for one of two static EV keys, 'refNight' or 'hat', and the caption text, the one value that carries numbers, goes through esc()."
  },
  {
    file: 'sensor-trio-night.js',
    match: "host.innerHTML = svgEl('svg', { class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'pairwise correlation polygon over ' + N + ' corners' }, s)",
    reason:
      'the pairwise correlation polygon, one vertex per solved corner (owner ruling 2026-11-29). svgEl() escapes every attribute value through esc(). W, H and N are numbers. The inner markup `s` is built only by svgEl() calls in this function: its text nodes are SHORT[k] and DEV[k].col, which are constants in this file, and numbers through f2(). No file name and no worker string reaches the markup.'
  },
  {
    file: 'pat-feasibility.js',
    match: 'box.innerHTML = \'<div class="muted">No O2Ring <code>_PPG.txt</code> for this night — the finger site and the hat need it.</div>\' + foreRow(m)',
    reason:
      'the no-ring path of the sites row, which now appends foreRow(m). foreRow writes literal headings and hcard() cells: LEG[*].name and LEG[*].col are constants in this file, the lags and IQRs are numbers through toFixed, the beat and window counts are numbers through String() or .length, and the only string from the worker, a leg reason, goes through escHtml(). No file name reaches the markup.'
  },
  {
    file: 'pat-feasibility.js',
    match: "box.innerHTML = '<div class=\"muted\" style=\"color:' + C.red + '\">finger leg failed: ' + escHtml(m.fingerError) + '</div>' + foreRow(m)",
    reason:
      'the finger-failed path of the sites row, which now appends foreRow(m). C.red is a colour constant, the error goes through escHtml(), and foreRow is the same builder the no-ring entry above reads: constants, numbers, and one reason through escHtml().'
  },
  {
    file: 'sensor-trio-night.js',
    match: 'el.innerHTML = parts.join',
    reason:
      "the four-corner panel's one sink helper (setFourHTML), which both of its paths use. Every value the panel interpolates is a number through cell() or toFixed, a corner label read from this file's own DEV table, or a refusal name through esc(String(...)); the solver's reasons are its own in-source strings. The only raw markup is evb() output, which is MetricRegistry.badge() over a static EV key. No file name and no parsed cell reaches the markup."
  },
  {
    file: 'sensor-trio-night.js',
    match: "rc.innerHTML = evb(useMeas ? 'refNight' : 'hat') + ' ' + esc((useMeas ? 'σ ' : 'σ̂ ') + NM.map((k) => f2(sg(k))).join(' / '))",
    reason:
      "the night-list row caption. `useMeas` only chooses a branch and is never written into the markup. evb() returns MetricRegistry.badge() markup for one of two static EV keys, 'refNight' or 'hat', and the σ triple, the one value that carries numbers, goes through esc()."
  },
  {
    file: 'pulsedex-render.js',
    match: "document.getElementById('wtHead').innerHTML = WT_VIEW_COLS.map((h) => `<th>${evBadge(h, false)}${escapeHTML(h)}</th>`).join('')",
    reason:
      'the Welltory table header, read when this diff gave each column its registry disc. The only input is WT_VIEW_COLS, the entries of WT_COLS that PulseDex shows; WT_COLS is a const array of column-name literals in pulsedex-render.js, so no file name and no parsed cell reaches the markup. The label still goes through escapeHTML(). The only raw markup is evBadge(h, false) output, which is MetricRegistry.badge() over a registry label, or nothing for an unregistered column.'
  },
  {
    file: 'hrvdex-render.js',
    match: "sel.innerHTML = PATTERN_METRICS.map((m) => '<option value=\"' + m.key + '\">' + _patName(m.key) + '</option>').join('')",
    reason:
      'the options of the metric lists on the Patterns page. PATTERN_METRICS is a table in the source of the app, and m.key is a key of that table. _patName() looks the key up in a second table of the source, or returns the label and the unit of the first one. So no file name and no parsed cell reaches the markup.'
  },
  {
    file: 'hrvdex-render.js',
    match: "sub.innerHTML = evBadge(_patLabel(key)) + _patName(key) + ' · μ ' + mean.toFixed(sdec) + ' · median ' + med.toFixed(sdec) + ' · σ ' + sd.toFixed(sdec) + ' · n ' + vals.length",
    reason:
      "the histogram stat line of the Distributions and Patterns tab, read when this diff gave it the badge the card carried nowhere. Every interpolated value is a number through toFixed(sdec), where sdec is a whole number from 1 to 6 that the bin width gives, or Array.length, except the metric name: _patLabel() looks the key up in PATTERN_METRICS and returns that table's own in-source label, and the key itself comes from the select whose options the page wrote from the same table, so no file name and no parsed cell reaches the markup. The only raw markup is evBadge() output, which is MetricRegistry.badge() over a registry key, and that helper escapes its own attributes."
  },
  {
    file: 'hrvdex-render.js',
    match: "sub.innerHTML = evBadge(_patLabel(key)) + _patName(key) + ' · highest <strong>' + hiD +",
    opens: true,
    reason:
      "the stat line of the weekday card on the Patterns tab, read again on 2026-12-26 when the two days lost their status colour. hiD and loD are names from the in-source array PATTERN_WEEKDAYS, or an empty string. hi and lo are averages through toFixed(1), and hiN and loN are Array.length. The metric name comes from _patLabel(), which looks the key up in PATTERN_METRICS and returns the label of that in-source table, or the literal 'unlisted metric'. So no file name and no parsed cell reaches the markup. The only raw markup is the output of evBadge(), which is MetricRegistry.badge() over that label, and that helper escapes its own attributes."
  },
  {
    file: 'hrvdex-render.js',
    match: "sub.innerHTML = evBadge(_patLabel(kx)) + _patShort(kx) + ' vs ' + evBadge(_patLabel(ky)) +",
    opens: true,
    reason:
      "the correlation stat line of the same tab, and the same population: the two metric names are PATTERN_METRICS labels looked up from select values the page itself wrote, the colour is one of three literal CSS strings, the strength word is one of four literals, and r and n are numbers through toFixed(2) and the Pearson helper's own count. The only raw markup is evBadge() output over a registry key."
  },
  {
    file: 'dex-parts-render.js',
    match: 'el.innerHTML = marked',
    reason:
      "the evidence marks of the side column, read when this diff added markSide(). `marked` is the box's own innerHTML, read back from the page, so each text of a file is escaped in it already. sideMarks() keeps each tag as it is and puts a literal span and badge() markup of a literal label around a number that a literal rule matches. It decodes nothing, and a text part stays a text part."
  },
  {
    file: 'ppgdex-profile.js',
    match: "$('srbLabel').innerHTML = (rm == null || typeof evBadge !== 'function' ? '' : evBadge('rMSSD')) + 'rMSSD'",
    reason:
      "the label of the rMSSD in the side column of PpgDex, read when this diff gave it its mark. `rm` is only compared with null and never printed. evBadge() returns MetricRegistry.badge() markup over the literal key 'rMSSD', and the text after it is a literal. No value of a record or of a file enters it."
  },
  {
    file: 'ecgdex-profile.js',
    match: "srbLabel.innerHTML = (typeof evBadge === 'function' ? evBadge('rMSSD') : '') + 'rMSSD'",
    reason:
      "the label of the ECGDex sidebar chip, read when the HRV Score left and rMSSD became the headline. The string holds two constants: evBadge() returns MetricRegistry.badge() markup over the static registry key 'rMSSD', and the text after it is a literal. No value of a record or of a file enters it."
  },
  {
    file: 'integrator-render.js',
    match: "box.innerHTML = emptyState('\u25a6', 'No timeline yet', _sub)",
    reason:
      'the §2.6 refusal arm of renderTimeline, re-read for ID-1 when an undeclared end became an unknown window and this arm became reachable. The glyph and the heading are literals written here, and `_sub` is one of two literal sentences chosen one line above by a boolean, so no record, node name, file name or event string reaches the call. emptyState interpolates its parameters into markup, and escaping them would escape the markup itself, which is the limit this table exists for. The sibling write at the top of the same function is the same statement over the same three literals.'
  },
  {
    file: 'integrator-render.js',
    match: "box.innerHTML = nIn === 0 ? emptyState( '◈', 'No events to fuse in the overlap',",
    opens: true,
    reason:
      'the findings empty state, read when Tern batch 73 A2 gave it the denominator it examined. The one interpolated value is `nIn`, which is fusion.window.nEventsInWindow: runFusion builds it with an integer counter over the dated recs, so it is a number or null and never a parsed string. Every other argument is a literal sentence written here. emptyState (this file) puts its title and its sub through esc(), the local escaper this gate credits, and its glyph argument is a literal from this call site. So no record, node name, file name or event string reaches the markup.'
  },
  {
    file: 'integrator-render.js',
    match: "tip.innerHTML = tickTip ? TL_EV_CONF() + esc(tickTip) : '<b>' + esc(D.fmtClock(ms)) + '</b> · ' + esc(D.fmtDate(ms))",
    reason:
      'the timeline hover readout, read when Tern batch 73 A7 gave the tick height its disc. TL_EV_CONF (this file) returns MetricRegistry.badge() over two literals written at its own definition, so it carries no input. tickTip reaches the markup only through esc(), the local escaper this gate credits, and the bare tickTip here is the ternary test rather than a written value. The other arm interpolates D.fmtClock and D.fmtDate, two getUTC formatters over a number, and each one still goes through esc(). So no record, node name, file name or event string reaches the markup.'
  },
  {
    file: 'integrator-render.js',
    match: 'tip.innerHTML = TL_EV_CONF() + esc(hit.tip)',
    reason:
      'the timeline tap readout, the same A7 change. TL_EV_CONF (this file) returns MetricRegistry.badge() over two literals written at its own definition, so it carries no input. hit.tip is the one other argument and it goes through esc(), the local escaper this gate credits. So no record, node name, file name or event string reaches the markup.'
  },
  {
    file: 'pat-feasibility.js',
    match: "vd.innerHTML = evb('verdict') + ' ' + escHtml(cell.text + vdTail)",
    reason:
      "the nights-table Gate cell, read when Tern batch 14 F-1 gave it the badge it never had. The whole text goes through escHtml(), which this file declares over & < > \" and which localEscapers credits here, so `cell.text` and `vdTail` are escaped. The one raw-markup term is evb('verdict'), which is MetricRegistry.badge() over one static EV key, and that helper escapes its own attributes. `cell` is PATGate.verdictCell's return, built from the gate's own label strings and Number.toFixed figures, and `vdTail` is one of two literals written here. No file name and no parsed cell reaches the markup."
  },
  {
    file: 'pat-feasibility.js',
    match: "vc.innerHTML = '<div class=\"vlabel\" style=\"color:' + tierColor(m.vd.tier) + '\">' + evb('verdict') + ' ' + escHtml(m.vd.label) + '</div>' + notCertifiedSig(m)",
    reason:
      "the focus-night verdict card, read when Tern batch 14 F-2 gave its label a grade. tierColor() maps m.vd.tier to one of three colour constants in this file and writes the tier nowhere. The label goes through escHtml(), which this file earns. evb('verdict') is MetricRegistry.badge() over one static EV key. notCertifiedSig() interpolates literal markup plus the gate's own refusal reason through the same escHtml(). So the only unescaped terms are a colour constant, badge markup and markup assembled in a builder, which is the limit this table exists for."
  },
  {
    file: 'integrator-render.js',
    match: 'hero.innerHTML += _endNotes(recs)',
    reason:
      'the lines above the results for a recording that stopped early (Tern #29209). _endNotes assembles markup, so the sink cannot escape its argument. Every value that a file supplies goes through one esc() call: the node label, the date and the reason. The reason is a token that the adapter holds to /^[a-z][a-z0-9-]{0,39}$/, and a known one prints as a literal sentence. The rest is literal markup.'
  },
  {
    file: 'integrator-render.js',
    match:
      "box.innerHTML = '<table class=\"data-table\"><thead><tr><th>Wall clock</th><th>Type</th><th>Conf <small>(not a probability)</small></th><th>Nodes</th><th>Note</th></tr></thead><tbody>' + body + '</tbody></table>'",
    reason:
      "the fusion findings table, read when IR-4 renamed its fifth column header from Evidence to Note, and again when the Conf header got the literal words 'not a probability'. `body` is assembled in the map directly above, and every value the fusion supplies passes an escaper or a number: D.fmtDateTime(f.tMs) over a numeric stamp, f.conf.toFixed(2), esc(f.type), (f.nodes || []).map(esc) and esc(f.note || ''). The only raw markup is evBadge(TYPE_EV[f.type]), which is MetricRegistry.badge() over a registry key, plus one of two literal colour strings. No file name and no other input string reaches the builder, so the sink writes markup this file assembled."
  },
  {
    file: 'integrator-render.js',
    match: 'box.innerHTML = respCompareHtml(fusion && fusion.respiration)',
    reason:
      'the breathing comparator, read when INTEGRATOR-COMPARATORS A1 added it. respCompareHtml assembles markup, so the sink cannot escape its argument. Inside it every string that a file can supply goes through esc(): the node name, the method, the reason tokens, the covered span, the bias cell and each note. The rate, the count and every coordinate are numbers, because the adapter keeps a rate and an instant only when each one is a finite number, and they print through toFixed. The hour labels are D.fmtClock over a number. The badge is MetricRegistry.badge() over literals in RESP_EV, and D.nodeColor gives one of the literal colours of the DSP. So no file name and no other input string reaches the markup.'
  },
  {
    file: 'integrator-render.js',
    match: 'box.innerHTML = hrCompareHtml(fusion && fusion.heartRate)',
    reason:
      'the heart-rate comparator, read when INTEGRATOR-COMPARATORS A2 added it. hrCompareHtml assembles markup, so the sink cannot escape its argument. Inside it every string that a file can supply goes through esc(): the node name, the statistic, the reason tokens, the covered span, the bias and limit cells and each note. The mean rate and every coordinate print through toFixed, and the pair count is a length that the fusion computes. The hour labels are D.fmtClock over a number. The badge is MetricRegistry.badge() over literals in HR_EV, and D.nodeColor gives one of the literal colours of the DSP. So no file name and no other input string reaches the markup.'
  },
  {
    file: 'integrator-render.js',
    match: 'box.innerHTML = beatIntervalHtml(fusion && fusion.beatIntervals)',
    reason:
      'the beat-interval comparator, read when INTEGRATOR-COMPARATORS A3 added it. beatIntervalHtml assembles markup, so the sink cannot escape its argument. Inside it every string that a file can supply goes through esc(): the reason tokens, each table cell, the list of windows with no value and the node name in the legend. The row names are literals and pass esc() too. The adapter keeps finite numbers only, and they print through toFixed or inside an esc() cell. The graph writes coordinates through toFixed and its label is a literal in esc(). The badge is MetricRegistry.badge() over literals in BI_EV. So no file name and no other input string reaches the markup.'
  },
  {
    file: 'integrator-render.js',
    match: 'box.innerHTML = sleepSourcesHtml(fusion && fusion.sleepSources)',
    reason:
      'the asleep-or-awake comparator, read when INTEGRATOR-COMPARATORS A4 added it. sleepSourcesHtml assembles markup, so the sink cannot escape its argument. The source names and the class labels are literals of this file and pass esc(). A reason token from a file goes through esc(), and an unknown one prints as escaped text. The counts and shares are numbers that the fusion computes, inside esc() cells. The adapter maps each class of a file onto a fixed set, and the lanes draw only a class of that set. The coordinates print through toFixed. The badge is MetricRegistry.badge() over literals in CLS_EV, and D.nodeColor gives one of the literal colours of the DSP. So no file name and no other input string reaches the markup.'
  },
  {
    file: 'integrator-report.js',
    match: 'host.innerHTML = html(night, root.MetricRegistry.badge, others)',
    reason:
      'the one-page night report. html assembles markup, so the sink cannot escape its argument. Each number passes fin(), which keeps a finite number and turns every other input into null. Titles, units and classes are literals of this file. The app names are the literals in NODES. The site is one of two literals. A reason from a file goes through esc(), and so does each text of a lane and of the list of absent parts. The badge is MetricRegistry.badge() over the literals in GRADES. So no file name and no other input string reaches the markup.'
  },
  {
    file: 'integrator-render.js',
    match: 'box.innerHTML = postureHtml(fusion && fusion.posture)',
    reason:
      'the posture comparator, read when INTEGRATOR-COMPARATORS A4 added it. postureHtml assembles markup, so the sink cannot escape its argument. The source names and the class labels are literals of this file and pass esc(). A reason token from a file goes through esc(), and an unknown one prints as escaped text. The counts and shares are numbers that the fusion computes, inside esc() cells. The adapter maps each class of a file onto a fixed set, and the lanes draw only a class of that set. The coordinates print through toFixed. The badge is MetricRegistry.badge() over literals in CLS_EV, and D.nodeColor gives one of the literal colours of the DSP. So no file name and no other input string reaches the markup.'
  },
  {
    file: 'oxydex-dsp.js',
    match: `_rEl.innerHTML = '<div class="results-loading">⏳ Reading ' + escHTML(_count) + '…</div>'`,
    reason: 'the text on an empty results block while files load. `_count` is the number of the files with the word for them, and it passes escHTML. No file name reaches the line.'
  },
  {
    file: 'oxydex-render.js',
    match: 'el.innerHTML = oxyStageNetInner(n)',
    reason:
      'the late write of the built-in stage network section, read when the section was added. oxyStageNetInner assembles markup, so the sink cannot escape its argument. Inside it every string goes through escHTML: the refusal text, the model id, the release, the licence, the first refusal reason and each limits sentence. The counts are numbers. The badge is _oxyBadgeById over a registry key. The strip is OxyDexStager.formulaSvg, which writes numbers through toFixed, colour constants, class names with the markup characters removed, and a literal label. The answer comes from the model block this page inlines and from the two numeric series of the night, so no filename and no other input string reaches the call. The slot id is checked against the same night key before the write.'
  },
  {
    file: 'hrvdex-profile.js',
    match: "d.innerHTML = D.groups.map((g) => grp(g.label, g.items.map((it) => di(it.label, it.value, it.formula)).join(''))).join('')",
    reason:
      'the one sink for the derived profile panel, read when HPD-1 moved the eleven rows into the pure hrvDerivedRows and left the render here. The two builders, grp and di, assemble markup, so the sink cannot escape its argument. Every value the rows interpolate is a number or a literal of this file. The eleven labels and the three group labels are literals. Each value cell is Number.toFixed output, an integer, the toFixed string bap_full, or the em dash. Each formula cell is a literal sentence, the literal _ab text over a literal field name, a decade or sex label chosen from literals, or a profile number. getProfile builds age, weight, height, sbp, dbp and vo2gt through its own n() and parseFloat, so each one is a number. bmiCat is one of four literal band names and vo2CatStr is one of calcVo2Cat own band names or its literal prompt. p.sex is a comparison key and never reaches the markup, so no filename and no other input string reaches the call.'
  },
  {
    file: 'ecgdex-app.js',
    match: "$('hypnoBody').innerHTML = _stageStrip(r.stageNet, r)",
    reason:
      'the one stage card of ECGDex, read in unit KL-4c-2 when the second card left. _stageStrip (this file) sends each string of the network answer through escapeHTML: the model id, the release, the licence, the first refusal reason and each limit sentence. The other values it writes are counts and the epoch length, which the stager computes as numbers. The strip is UI.hypnogram over stage names that _stageCase maps to a fixed set, the badge is evBadge of a registry id, and r gives the time axis its start time and its length test, which it writes as digits.'
  },
  {
    file: 'ecgdex-app.js',
    match: "$('tblBody').innerHTML = window.__summaryRows",
    opens: true,
    reason:
      'the ECGDex summary table, read when a low-confidence record lost the grades of its HRV rows. __summaryRows is the array that renderTable builds on the line above, for the CSV export too. Its metric names, units, targets, grades and notes are literals of this file or reason strings of ecgdex-dsp.js, and its values are computed numbers. The one typed value, vo2gt, goes through parseFloat in ecgdex-profile.js. No file name and no text of a record enters a row.'
  },
  {
    file: 'ecgdex-app.js',
    match: "$('crossNightTable').innerHTML = !nRows",
    opens: true,
    reason:
      'the ECGDex cross-night table, read when the page began to print the exported block. nRows is a counter, and with no row the sink gets an empty string. Each row holds a label and a unit from ECGCross.METRICS, numbers of crossNightBlock, the trend word of the envelope engine, and an SVG from lineChart over numbers. No recording name and no other text of a file enters a row.'
  },
  {
    file: 'motiondex-night-render.js',
    match: 'el.innerHTML = html',
    reason:
      'the one writer of the MotionDex pages. Each page is literal markup, badge markup of label literals, and numbers that toFixed or toLocaleString formats. A reason from a stored export passes through the word list or through esc, and so does the label of a validity file. A test gives it a reason with an img tag and reads the escaped text.'
  },
  {
    file: 'motiondex-render.js',
    match: 'txt.innerHTML = reviewBannerHtml(review)',
    reason:
      'the review banner of MotionDex, read when its counts got a badge. reviewBannerHtml (this file) sends each sentence through esc, also the one that holds the build stamp and the date of the stored export. The one markup it adds is evBadge over two label literals of this file. A test gives it a build stamp with an img tag and reads the escaped text.'
  }
];

/**
 * PURE CORE #3 — is this statement one a human exempted, in this file, with a reason?
 * `stmt` is the text of the statement, or its lines. An entry covers the WHOLE statement. Only an entry
 * with `opens: true` may name the first lines, and its reader read the lines below them too.
 * @returns {{file: string, match: string, reason: string}|null}
 */
export function allowedBy(file, stmt, table) {
  const lines = Array.isArray(stmt) ? stmt : [stmt];
  const covers = (a, n) => {
    const s = lines.slice(0, n).join(' ').trim();
    return s.startsWith(a.match) && allowTailOk(s.slice(a.match.length));
  };
  for (const a of table || ALLOW) {
    if (a.file !== file || !a.match || !a.reason) continue;
    if (covers(a, lines.length) || (a.opens === true && lines.some((_l, i) => covers(a, i + 1)))) return a;
  }
  return null;
}

/* The CONTAINMENT boundary the header promises. A statement that merely CONTAINS an entry's match
   is not the statement a human read: `el.innerHTML = html + name` contains `el.innerHTML = html`.
   So the text after the match may be only one balanced argument list, the arguments of the call the
   entry names, and an optional `;`. Anything else, such as a `+` that appends a value, is a statement
   nobody read, and the gate judges it again (Shrike item 1031, S2). */
export function allowTailOk(tail) {
  let rest = String(tail).trim();
  if (rest.startsWith('(')) {
    let depth = 0;
    let end = -1;
    for (const [i, ch] of [...rest].entries()) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) return false;
    rest = rest.slice(end + 1).trim();
  }
  return rest === '' || rest === ';';
}

/**
 * PURE CORE #1 — the verdict on ONE statement, as `sinksIn` gives it. A leading `+` or `-` of a diff row is not code.
 * `escapers` is optional: with nothing, only the two canonical names have credit.
 * @returns {{sink: boolean, unsafe: string[]}}
 */
export function classifySinkLine(line, escapers) {
  const { sinks, why } = sinksIn('line.js', line.replace(/^[+-]/, ''), escapers);
  if (why) throw new Error(`${why}: ${line}`);
  return sinks.length ? { sink: true, unsafe: sinks[0].unsafe } : { sink: false, unsafe: [] };
}

const isNode = (v) => !!v && typeof v === 'object' && typeof v.type === 'string';
const kidsOf = (n) => Object.values(n).flatMap((v) => (Array.isArray(v) ? v.filter(isNode) : isNode(v) ? [v] : []));

const newlines = (t) => t.split('\n').length - 1;
const ENTITY = { '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };

/* The programs of one file: a `.js` file is one, and a page has one for each script and each inline handler.
   `line` counts the lines above the program. Two scripts of a page can declare one name, so each parses alone. */
export function programsOf(file, text) {
  if (!/\.html$/.test(file)) return [{ code: text, line: 0 }];
  const out = [];
  let rest = '';
  let at = 0;
  for (const m of text.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script\s*>/gi)) {
    const from = m.index + '<script'.length + m[1].length + 1;
    const type = /(?:^|\s)type\s*=\s*["']?([^"'\s>]+)/i.exec(m[1]);
    if (!type || /^(?:module|text\/javascript|application\/javascript)$/i.test(type[1])) out.push({ code: m[2], line: newlines(text.slice(0, from)) });
    rest += text.slice(at, from) + m[2].replace(/[^\n]/g, ' ');
    at = from + m[2].length;
  }
  rest += text.slice(at);
  for (const m of rest.matchAll(/\son[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const code = m[1] ?? m[2];
    out.push({ code: code.replace(/&(?:quot|#39|apos|lt|gt|amp);/g, (e) => ENTITY[e]), line: newlines(rest.slice(0, m.index + m[0].length - code.length - 1)) });
  }
  return out;
}

/**
 * PURE CORE #7 — each HTML sink of one file, with the names that its WHOLE value holds outside an escaper.
 * @returns {{sinks: Array<{line: number, end: number, stmt: string, unsafe: string[]}>, why: (string|null)}}
 */
export function sinksIn(file, text, escapers, parse = PARSE) {
  if (!parse) return { sinks: [], why: '`acorn` is not installed' };
  const parts = [];
  for (const { code, line } of programsOf(file, text)) {
    let ast = null;
    let why = null;
    for (const sourceType of ['script', 'module']) {
      try {
        ast = parse(code, { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, sourceType });
        break;
      } catch (e) {
        why = why || `it does not parse — ${e.message}${line ? ` in the script after line ${line}` : ''}`;
      }
    }
    if (!ast) return { sinks: [], why };
    parts.push({ ast, code, line });
  }
  const sets = escaperSets(escapers);
  const credited = new Set(['escapeHTML', 'esc', ...sets.credited].filter((n) => !sets.shadowed.includes(n)));
  const isEscape = (n) => n.type === 'CallExpression' && credited.has(n.callee.type === 'MemberExpression' && !n.callee.computed ? n.callee.property.name : n.callee.name);
  const namesIn = (root) => {
    const out = [];
    const todo = [root];
    while (todo.length) {
      const n = todo.pop();
      if (isEscape(n)) continue;
      if (n.type === 'Identifier' && !SAFE_IDENTS.has(n.name)) out.push(n.name);
      if (n.type === 'PrivateIdentifier') out.push(`#${n.name}`);
      todo.push(...kidsOf(n).reverse());
    }
    return out;
  };
  const sinks = [];
  /* The key of a member: a name, a string, or a template with no value in it. */
  const prop = (n) => {
    if (n.type !== 'MemberExpression') return null;
    if (!n.computed) return n.property.name;
    return n.property.type === 'TemplateLiteral' && !n.property.expressions.length ? n.property.quasis[0].value.cooked : n.property.value;
  };
  for (const { ast, code, line } of parts) {
    /* A LINE ENDS AT `\n` AND NOWHERE ELSE, as in the diff. The parser also counts U+2028, U+2029 and a lone CR. */
    const lineAt = (offset) => line + 1 + newlines(code.slice(0, offset));
    const todo = [ast];
    while (todo.length) {
      const n = todo.pop();
      todo.push(...kidsOf(n));
      let at = null;
      let value = null;
      if (n.type === 'AssignmentExpression' && ['innerHTML', 'outerHTML'].includes(prop(n.left))) [at, value] = [n.left.property, n.right];
      else if (n.type === 'CallExpression' && n.arguments.length && prop(n.callee) === 'insertAdjacentHTML') [at, value] = [n.callee.property, n.arguments[1] || n.arguments[0]];
      if (at) sinks.push({ line: lineAt(at.start), end: lineAt(n.end), stmt: code.slice(n.start, n.end), unsafe: namesIn(value) });
    }
  }
  return { sinks: sinks.sort((a, b) => a.line - b.line), why: null };
}

/** The line numbers that a unified diff adds, for each file. */
export function addedLines(rows) {
  const out = new Map();
  let set = null;
  let at = 0;
  for (const l of rows) {
    if (l.startsWith('diff --git')) {
      const m = l.match(/ b\/(.+)$/);
      set = new Set();
      out.set(m ? m[1] : '', set);
      at = 0;
      continue;
    }
    const h = /^@@ -\S+ \+(\d+)/.exec(l);
    if (h) at = Number(h[1]);
    else if (at && l.startsWith('+')) set.add(at++);
    else if (at && l.startsWith(' ')) at += 1;
  }
  return out;
}

/**
 * PURE CORE #8 — judge the sinks that a diff adds, each one by its whole statement.
 * `sinksOf(file)` gives the sinks of the file at HEAD, as `sinksIn` does.
 * @returns {{violations: Array, allowed: Array, sinksAdded: number, edited: Array<{file, line}>, unread: Array<{file, why}>}}
 */
export function judgeDiff(rows, sinksOf) {
  const r = { violations: [], allowed: [], sinksAdded: 0, edited: [], unread: [] };
  for (const [file, lines] of addedLines(rows)) {
    if (!lines.size) continue;
    const { sinks, why } = sinksOf(file);
    if (why) {
      r.unread.push({ file, why });
      continue;
    }
    for (const s of sinks) {
      if (!lines.has(s.line)) {
        if (s.unsafe.length && [...lines].some((n) => n > s.line && n <= s.end)) r.edited.push({ file, line: s.line });
        continue;
      }
      r.sinksAdded += 1;
      if (!s.unsafe.length) continue;
      const parts = s.stmt.split('\n').map((t) => t.trim());
      const a = allowedBy(file, parts);
      const line = parts.join(' ').slice(0, 100);
      if (a) r.allowed.push({ file, line, match: a.match, reason: a.reason });
      else r.violations.push({ file, line, unsafe: [...new Set(s.unsafe)] });
    }
  }
  return r;
}

/**
 * PURE CORE #2 — `judgeDiff` over diff rows alone, for the legs that plant one. Each file holds its added rows and no other.
 * @returns {{violations: Array<{file,line,unsafe}>, sinksAdded: number}}
 */
export function scanDiff(rows, escapersFor) {
  const text = new Map([['', []]]);
  let file = '';
  for (const l of rows) {
    if (l.startsWith('diff --git')) {
      file = l.match(/ b\/(.+)$/)[1];
      text.set(file, []);
    } else if (l.startsWith('+') && !l.startsWith('+++')) text.get(file).push(l.slice(1));
  }
  const diff = [...text].flatMap(([f, t]) => [`diff --git a/${f} b/${f}`, '@@ -0,0 +1 @@', ...t.map((l) => `+${l}`)]);
  const r = judgeDiff(diff, (f) => sinksIn(f, text.get(f).join('\n'), escapersFor ? escapersFor(f) : null));
  if (r.unread.length) throw new Error(r.unread[0].why);
  return r;
}

/* An ALLOW entry that matched nothing in the population just scanned. Over the WHOLE TREE that means
   the line is gone or was renamed, so the exemption now covers nothing and must leave the table. */
export function staleAllow(allowed, table) {
  const t = table || ALLOW;
  return t.filter((a) => !allowed.some((x) => x.file === a.file && x.match === a.match));
}

/** The arguments of this tool. A token outside it stops the run before any read (board #29353). */
const ARGV = { valued: ['--base'], boolean: ['--selftest', '--json', '--full-tree'] };

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (c, w) => {
    ran += 1;
    if (!c) fail.push(w);
  };

  // THE PLANTED VIOLATION — an added sink with an unescaped variable, the #3318 shape.
  const bad = classifySinkLine('+  el.innerHTML = userInput;');
  ok(bad.sink && bad.unsafe.includes('userInput'), 'a planted unescaped sink is caught and the identifier named');
  /* The mixed case the header calls out: one escaped argument does NOT launder the line. */
  const mixed = classifySinkLine('+  el.innerHTML = userInput + escapeHTML(safeVar);');
  ok(mixed.unsafe.includes('userInput') && !mixed.unsafe.includes('safeVar'), 'an escaped call does not launder an unescaped sibling');

  /* THE CONTROLS — without these the gate could flag EVERY added line and still pass the plant. */
  ok(classifySinkLine('+  el.innerHTML = escapeHTML(x);').unsafe.length === 0, 'CONTROL: a fully escaped sink is clean');
  ok(classifySinkLine("+  el.innerHTML = '<b>static</b>';").unsafe.length === 0, 'CONTROL: a string literal is static, not user data');
  ok(classifySinkLine('+  const x = userInput;').sink === false, 'CONTROL: a line with no innerHTML is not a sink at all');
  ok(
    classifySinkLine('-  el.innerHTML = userInput;').sink === true && scanDiff(['-  el.innerHTML = userInput;']).violations.length === 0,
    'CONTROL: a REMOVED sink is not an addition — the scan is diff-directional'
  );

  /* THE MULTI-LINE SINK — the shape that read as safe until the CodeQL control named the file it hid
     in. The assignment's RHS is on the following line; without assembly the rhs is empty and the line
     is recorded clean while still counting as a sink examined. */
  const split = scanDiff(['diff --git a/x.js b/x.js', '+  el.innerHTML =', "+    userInput + '<br>' + n + ';'"]);
  ok(split.violations.length === 1 && split.violations[0].unsafe.includes('userInput'), 'a sink whose RHS is on the NEXT line is caught');
  ok(split.sinksAdded === 1, '…and counted once, not once per assembled line');

  /* ── THE METRIC SWITCH, PLANTED ────────────────────────────────────────────────────────────────
     The case the FILE count could not see: one file, five sinks, four of them escaped. The work is
     four fifths done and the file is still listed, so a files-based baseline moves by ZERO and the
     ratchet reports no progress on a real security fix. This is not hypothetical — #3437 escaped
     sinks in two listed files and the file count stayed 42, which is why the metric changed. */
  const fiveSinks = ['diff --git a/a.js b/a.js'];
  for (let k = 0; k < 5; k++) fiveSinks.push(`+  el${k}.innerHTML = userInput${k};`);
  const allBad = scanDiff(fiveSinks);
  ok(allBad.violations.length === 5, 'five unescaped sinks in one file count as FIVE', `got ${allBad.violations.length}`);
  ok([...new Set(allBad.violations.map((v) => v.file))].length === 1, '…and as ONE file');

  const fourFixed = ['diff --git a/a.js b/a.js'];
  for (let k = 0; k < 4; k++) fourFixed.push(`+  el${k}.innerHTML = escapeHTML(userInput${k});`);
  fourFixed.push('+  el4.innerHTML = userInput4;');
  const partly = scanDiff(fourFixed);
  ok(partly.violations.length === 1, 'escaping four of the five leaves ONE unescaped sink', `got ${partly.violations.length}`);
  ok([...new Set(partly.violations.map((v) => v.file))].length === 1, '…while the FILE count is unchanged at one — the blindness, in one assertion');
  /* And the ratchet must now MOVE on that work, where before it could not. */
  ok(ratchet(partly.violations.length, { count: 5 }).status === 'SHORTFALL', 'the sink ratchet asks to be LOWERED after the four fixes');
  ok(ratchet(1, { count: 1 }).status === 'PASS', 'an unchanged sink count passes');
  ok(ratchet(2, { count: 1 }).status === 'FAIL', 'a RISEN sink count fails');
  const fileMetric = [...new Set(partly.violations.map((v) => v.file))].length;
  ok(ratchet(fileMetric, { count: 1 }).status === 'PASS', 'CONTROL · the OLD file metric reports PASS over the same four fixes — it cannot see them');

  /* The ledger entry this gate reads must carry the new unit, or the gate and its baseline disagree
     about what the number means — which is how a ratchet silently measures the wrong thing. */
  const led = readBacklog(join(ROOT, BACKLOG_LEDGER), 'xss-sink-gate', (f) => readFileSync(f, 'utf-8'));
  ok(led != null, 'the backlog ledger still has an xss-sink-gate entry');
  ok(led != null && /sink/i.test(led.unit || ''), 'the ledger UNIT names sinks, not files', JSON.stringify(led && led.unit));
  ok(led != null && led.files != null, 'the ledger keeps files as a second, non-ratcheted column', JSON.stringify(led && led.files));

  const splitSafe = scanDiff(['diff --git a/x.js b/x.js', '+  el.innerHTML =', '+    escapeHTML(x);']);
  ok(splitSafe.violations.length === 0, 'CONTROL: a multi-line sink that IS escaped stays clean');

  /* THE TEMPLATE THAT OPENS ON THE SINK LINE. The line reader saw one backtick and no name, so three sinks
     of glucodex-app.js passed as escaped, and one of them printed a meal name as markup (#9533, #31064). */
  const PAGE = ['const a = 1;', "$('patternsBody').innerHTML = `", '  <div class="meals">', "    ${meals.map((m) => `<b>${m.label}</b>`).join('')}", '  </div>`;', 'const z = 2;'];
  const whole = (text, esc, file = 'x.js') => sinksIn(file, text, esc).sinks;
  const meal = whole(PAGE.join('\n'));
  ok(meal.length === 1 && meal[0].line === 2 && meal[0].end === 5, 'a template that opens on the sink line is read to its end');
  ok(meal[0].unsafe.includes('label'), '…and a name in a template inside that template is found');
  ok(!meal[0].unsafe.includes('div') && !meal[0].unsafe.includes('class'), 'CONTROL: the words of the template are literal text');
  ok(whole('el.innerHTML = `\n<b>${escapeHTML(m.label.replace(/a/g, (x) => f(g(x))))}</b>`;')[0].unsafe.length === 0, 'CONTROL: an escaped value is clean at each depth of brackets');
  ok(whole('el.innerHTML = `\n<b>${window.escapeHTML(m.label)}</b>`;')[0].unsafe.length === 0, 'CONTROL: the escaper of the window is the same escaper');
  const six = whole('el.innerHTML =\n  "a" +\n  "b" +\n  "c" +\n  "d" +\n  "e" +\n  name;');
  ok(six[0].unsafe.join() === 'name', 'a name on the sixth line below the sink is found');
  for (const [code, why] of [
    ["h.insertAdjacentHTML('beforeend', name);", 'insertAdjacentHTML is a sink'],
    ['h.outerHTML = name;', 'outerHTML is a sink'],
    ["h['innerHTML'] = name;", 'a sink in square brackets is a sink'],
    ['h.innerHTML += name;', 'an append is a sink'],
    ['h[`innerHTML`] = name;', 'a sink with a template as its key is a sink']
  ])
    ok(whole(code).length === 1 && whole(code)[0].unsafe.join() === 'name', why);
  ok(whole("h.insertAdjacentHTML(where, '<i></i>');")[0].unsafe.length === 0, 'CONTROL: the position of insertAdjacentHTML is not markup');
  ok(whole('// el.innerHTML = name;\nconst t = "el.innerHTML = name;"; if (el.innerHTML === name) f();').length === 0, 'CONTROL: a comment, a string and a comparison are not sinks');
  const html = whole('<p>it\'s</p>\n<script type="application/json">{"a":</script>\n<script>\nel.innerHTML = name;\n</script>', null, 'x.src.html');
  ok(html.length === 1 && html[0].line === 4, 'the script of a page is read, and the line is the line of the page');
  const page = (t) =>
    whole(t, null, 'x.src.html')
      .map((x) => `${x.line} ${x.unsafe}`)
      .join();
  ok(page('<script data-type="x">\nel.innerHTML = name;\n</script>') === '2 name', 'a data-type attribute is not the type of the script');
  ok(page('<script type="module">\nel.innerHTML = name;\n</script>') === '2 name', 'a module script is read');
  ok(page('<p>\n<b title="a > b" onclick="this.innerHTML = &quot;<i>&quot; + name">x</b>') === '2 name', 'an inline handler is read, with its entities as characters');
  ok(
    page('<b onclick="f(1)">x</b><script>const t = " onclick=\'el.innerHTML = name\'";</script>') === '',
    'CONTROL: a handler with no sink is clean, and a handler in a string of a script is not read'
  );
  ok(page('<script>\nconst a = 1;\n</script>\n<script type="module">\nconst a = 2;\nel.innerHTML = name;\n</script>') === '6 name', 'two scripts of a page can hold one name');
  /* The parser ends a line at U+2028, U+2029 and a lone CR, and the diff does not. */
  for (const [name, ch] of [
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029'],
    ['a lone CR', '\r']
  ])
    ok(whole(`const t = 1; /*${ch}*/\nel.innerHTML = name;`)[0].line === 2 && whole(`el.innerHTML = /*${ch}*/ name;`)[0].end === 1, `${name} ends no line, as in the diff`);
  ok(whole('class A { #label; f() { el.innerHTML = this.#label; } }')[0].unsafe.join() === '#label', 'a private field is a name');
  ok(/does not parse/.test(sinksIn('x.js', 'el.innerHTML = ;').why || ''), 'a file that does not parse gives a reason, and no empty list as a pass');
  ok(sinksIn('x.js', 'a();', null, null).why === '`acorn` is not installed', 'a tree with no parser gives a reason');

  /* WHICH SINK A DIFF ADDS — the line of the sink decides, and a change inside an older sink is counted. */
  const diffOf = (from, n) => [
    'diff --git a/x.js b/x.js',
    '--- a/x.js',
    '+++ b/x.js',
    `@@ -1,${PAGE.length - n} +1,${PAGE.length} @@`,
    ...PAGE.map((l, i) => `${i >= from && i < from + n ? '+' : ' '}${l}`)
  ];
  const judge = (rows, text = PAGE.join('\n')) => judgeDiff(rows, () => sinksIn('x.js', text));
  const added = judge(diffOf(1, 4));
  ok(added.violations.length === 1 && added.sinksAdded === 1 && added.edited.length === 0, 'an added sink with an added template is a violation');
  const inside = judge(diffOf(3, 1));
  ok(inside.violations.length === 0 && inside.sinksAdded === 0 && inside.edited.length === 1 && inside.edited[0].line === 2, 'a line added inside an older sink is counted as changed and not judged');
  ok(judge(diffOf(5, 1)).edited.length === 0 && judge(diffOf(0, 1)).edited.length === 0, 'CONTROL: a line beside an older sink is no change of it');
  ok(
    [...addedLines(['diff --git a/x.js b/x.js', '+++ b/x.js', '@@ -4,2 +7,3 @@', ' a', '-b', '+c', '+++d;', ' e']).get('x.js')].join() === '8,9',
    'an added line that starts with ++ is a line, and a removed line moves no number'
  );
  ok(judge(diffOf(1, 4), 'el.innerHTML = ;').unread.length === 1, 'a file that cannot be read is named');

  // The walk attributes a violation to the right FILE, which is what makes the failure routable.
  const walked = scanDiff(['diff --git a/oxydex-render.js b/oxydex-render.js', '+  el.innerHTML = n.date;']);
  ok(walked.violations.length === 1 && walked.violations[0].file === 'oxydex-render.js', 'the violation names the file it is in');
  ok(walked.sinksAdded === 1, 'the population counts sinks ADDED, so a pass over zero sinks is distinguishable');
  ok(scanDiff(['+++ b/x.js', '+  el.innerHTML = userInput;']).violations.length === 1, 'the +++ header is skipped but the following line is not');

  /* ── THE SHRINK-ONLY RATCHET ──────────────────────────────────────────────────────────────────────
     Four states, and the one that matters most is the THIRD: a count that FELL must not quietly pass,
     or the baseline stays at its seeded value forever and the ratchet stops being one. */
  ok(ratchet(5, null).status === 'NOT_RUN', 'no baseline yet ⇒ NOT_RUN, never a pass over an unrecorded number');
  ok(ratchet(6, { count: 5 }).status === 'FAIL', 'a count ABOVE the baseline fails — something was merged unexamined');
  ok(ratchet(4, { count: 5 }).status === 'SHORTFALL', 'a count BELOW the baseline is a SHORTFALL asking for the baseline to be lowered');
  ok(ratchet(5, { count: 5 }).status === 'PASS', 'an unchanged count passes');
  ok(/lower the baseline/.test(ratchet(4, { count: 5 }).reason || ''), '…and says what to do about it');
  ok(ratchet(0, { count: 0 }).status === 'PASS', 'a cleared backlog passes at zero');

  /* ── THE ALLOW TABLE, PLANTED BOTH WAYS ───────────────────────────────────────────────────────
     A hatch is only as good as its controls: these legs plant an exempt line, the SAME line in
     another file, a different line in the exempt file, and an entry with no reason. Without the
     three controls the predicate could exempt everything and still pass the plant. */
  const TBL = [{ file: 'a.js', match: 'el.innerHTML = html', reason: 'a human read this one and wrote down why' }];
  ok(allowedBy('a.js', '  el.innerHTML = html;', TBL) !== null, 'an exempt statement in its own file is recognised');
  ok(allowedBy('b.js', '  el.innerHTML = html;', TBL) === null, 'CONTROL: the SAME statement in another file is NOT exempt — an entry is file-scoped');
  ok(allowedBy('a.js', '  el.innerHTML = other;', TBL) === null, 'CONTROL: a different statement in the exempt file is NOT exempt');
  /* CONTAINMENT (Shrike item 1031, S2): a statement that CONTAINS the match is not the one a human read. */
  ok(allowedBy('a.js', '  el.innerHTML = html + name;', TBL) === null, 'a SUPERSET statement that appends a value to the exempt one is NOT exempt');
  ok(allowedBy('a.js', '  el.innerHTML = html', TBL) !== null, 'CONTROL: the exempt statement with no trailing semicolon is still exempt');
  ok(allowedBy('a.js', 'panel.el.innerHTML = html', TBL) === null, 'an entry is the START of the statement, so a longer target is NOT exempt');
  const LONG = ['el.innerHTML = html', '+ name'];
  ok(allowedBy('a.js', LONG, TBL) === null, 'an entry that covers the first line does not exempt the lines below it');
  ok(allowedBy('a.js', LONG, [{ ...TBL[0], opens: true }]) !== null, 'CONTROL: an entry that says it names the first lines exempts the statement');
  const CALL = [{ file: 'a.js', match: 'el.innerHTML = UI.chart', reason: 'the chart helper, read' }];
  ok(allowedBy('a.js', 'el.innerHTML = UI.chart(xs, { f: (v) => v.toFixed(0) + " ms" });', CALL) !== null, 'an entry that names a call covers that call with its own argument list');
  ok(allowedBy('a.js', 'el.innerHTML = UI.chart(xs) + name;', CALL) === null, 'a value appended AFTER the named call is NOT exempt');
  ok(allowedBy('a.js', 'el.innerHTML = UI.chart(xs;', CALL) === null, 'an unbalanced argument list is NOT exempt — the boundary fails closed');
  ok(allowedBy('a.js', 'el.innerHTML = UI.chartX(xs);', CALL) === null, 'a longer name that starts with the match is NOT exempt');
  ok(allowedBy('a.js', '  el.innerHTML = html;', [{ file: 'a.js', match: 'el.innerHTML = html', reason: '' }]) === null, 'an entry with NO reason exempts nothing — the reason IS the mechanism');

  const exempted = scanDiff(['diff --git a/eegdex-render.js b/eegdex-render.js', '+    el.innerHTML = html;']);
  ok(exempted.violations.length === 0 && exempted.allowed.length === 1, 'the real table exempts the real sink helper, as EXCLUDED rather than clean');
  ok(exempted.sinksAdded === 1, '…while the sink still counts as EXAMINED, so the verdict population stays honest');
  ok(scanDiff(['diff --git a/eegdex-render.js b/eegdex-render.js', '+    el.innerHTML = userInput;']).violations.length === 1, 'CONTROL: another unescaped sink in the exempt FILE is still caught');
  ok(staleAllow([], ALLOW).length === ALLOW.length, 'an ALLOW entry that matched no sink is reported stale');
  const plantedAll = ALLOW.filter((a) => allowedBy(a.file, `    ${a.match};`));
  ok(staleAllow(plantedAll, ALLOW).length === 0, '…and one that matched is not');
  ok(
    ALLOW.every((a) => a.file && a.match && a.reason && a.reason.length > 60),
    'every real ALLOW entry carries a file, a match and a reason long enough to be one'
  );
  ok(
    ALLOW.every((a) => existsSync(join(ROOT, a.file))),
    'every real ALLOW entry names a file that still exists'
  );

  /* ── THE ALIAS, PLANTED BOTH WAYS ─────────────────────────────────────────────────────────────
     The defect: `escHtml` escapes & < > " and read as the unescaped identifier itself (#4959). These
     legs plant the alias, the quote-blind near-miss, a prose declaration, and the generic helper —
     without the four controls the credit could be handed to any name in any comment. */
  const DELEG = '{ return escapeHTML(s); }';
  const FOURCH = "{ return String(s).replace(/[&<>\"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }[c]; }); }";
  const QUOTEBLIND = "{ return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }";
  ok(escaperCredit(DELEG).credited === true, 'a one-hop delegation to escapeHTML is credited');
  ok(escaperCredit(FOURCH).credited === true, 'a body that escapes & < > " itself is credited');
  ok(escaperCredit(QUOTEBLIND).credited === false, 'CONTROL: a quote-blind escaper is NOT credited — the ATTRIBUTE sink is why');
  ok(/does not escape "/.test(escaperCredit(QUOTEBLIND).reason), '…and the refusal names the character it leaves alone');
  ok(escaperCredit('{ return s.toUpperCase(); }').credited === false, 'CONTROL: a helper that replaces nothing earns nothing');
  ok(escaperCredit(null).credited === false, 'CONTROL: a body that could not be read earns nothing — refusal is the safe direction');

  /* THE DISJOINT ALTERNATION, PINNED BY ITS CONSEQUENCES. The first form of `REPLACE_PAT_RE` let its
     last alternative match `[` and `]`, so `[]` parsed two ways and CodeQL `js/redos` rated it HIGH
     (alert 303 against #4963). Measured on `.replace(/` + `[]`×N + `!`: the old form took 0.7 ms at
     N=14, 24 ms at N=22 and 6121 ms at N=30, while this one stays under 0.06 ms across all of them.
     The bound below is 6x under that 30-repetition reading, so it separates the two forms without
     asking a test to time anything tightly. */
  const CLASSFORM = '{ const M = { "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;" }; return s.replace(/[&<>"]/g, (c) => M[c]); }';
  ok(escaperCredit(CLASSFORM).credited === true, 'a ONE-class escaper is credited — the class alternative is what reads it');
  ok(escaperCredit('{ return s.replace(/]/g, "x"); }').credited === false, 'a bare "]" outside a class is not read, so the body earns nothing — fail closed');
  const ADVERSARIAL = `{ return s.replace(/${'[]'.repeat(30)}!; }`;
  const tReDoS = Date.now();
  const advCredit = escaperCredit(ADVERSARIAL).credited;
  ok(advCredit === false && Date.now() - tReDoS < 1000, 'an adversarial body is judged in bounded time — the alternatives are disjoint', `${Date.now() - tReDoS} ms`);

  const SRC_ALIAS = `function escHtml(s) ${FOURCH}\nel.innerHTML = escHtml(v);\n`;
  ok(localEscapers(SRC_ALIAS).credited.includes('escHtml'), "a file's own escHtml is read out of its declaration");
  ok(localEscapers(`function sanitize(s) ${FOURCH}`).credited.length === 0, 'CONTROL: a name that does not propose an escaper earns nothing, whatever its body does');
  ok(localEscapers(`/* function escHtml(s) ${FOURCH} */`).credited.length === 0, 'CONTROL: a declaration inside a COMMENT is prose and earns nothing');
  ok(localEscapers(`const escPath = (s) => s.replace(/x/g, "{");`).credited.length === 0, 'CONTROL: a brace inside a STRING does not open a body — the structural copy is why');
  ok(
    localEscapers(`const escArrow = (s) =>\n  String(s)\n    .replace(/&/g, '&amp;')\n    .replace(/</g, '&lt;')\n    .replace(/>/g, '&gt;')\n    .replace(/"/g, '&quot;');`).credited.includes(
      'escArrow'
    ),
    'an expression-bodied arrow escaper is credited too'
  );
  ok(
    localEscapers(`function esc(s) ${QUOTEBLIND}`).unverified.some((u) => u.name === 'esc'),
    'a candidate that earns nothing is REPORTED, not dropped — the name-only credit it keeps is the census subject'
  );
  ok(
    localEscapers('const escal = perHour[0] > 0 ? 100 : 0;').unverified.length === 0,
    'CONTROL: a NAME with an `=` after it is not a candidate — only a function is (the ecgdex-dsp.js escalation shape)'
  );
  ok(localEscapers(readFileSync(join(ROOT, 'ecgdex-dsp.js'), 'utf-8')).unverified.length === 0, '…measured on the real file that shape came from');

  /* THE ROW, BOTH WAYS: the same line reads as a violation without the file's escaper and clean with
     it, and an unescaped sibling still survives the credited call. */
  ok(classifySinkLine('+  el.innerHTML = escHtml(v);').unsafe.includes('escHtml'), 'the row reproduced: with no earned escaper the alias ITSELF reads as unescaped');
  ok(classifySinkLine('+  el.innerHTML = escHtml(v);', ['escHtml']).unsafe.length === 0, '…and with the earned escaper the same line is clean');
  ok(classifySinkLine('+  el.innerHTML = escHtml(v) + raw;', ['escHtml']).unsafe.includes('raw'), 'CONTROL: a credited alias does not launder an unescaped sibling');
  ok(classifySinkLine('+  el.innerHTML = esc(v);').unsafe.length === 0, 'CONTROL: the two canonical names keep their name-based credit, so this is a widening only');

  /* THE SHADOWED CANONICAL NAME, BOTH WAYS. A file that declares `esc` and earns nothing for the body
     withdraws the name from its own strip pattern, so the call stops laundering. The same file shape
     with a four-character body keeps the credit, which is what makes this a refusal and not a ban. */
  const SRC_BLIND_ESC = `function esc(s) ${QUOTEBLIND}`;
  const SRC_GOOD_ESC = `function esc(s) ${FOURCH}`;
  ok(
    classifySinkLine('+  el.innerHTML = esc(v);', localEscapers(SRC_BLIND_ESC)).unsafe.includes('v'),
    'a file whose own esc earns NOTHING no longer strips its esc call — the name-only laundering is withdrawn'
  );
  ok(classifySinkLine('+  el.innerHTML = esc(v);', localEscapers(SRC_GOOD_ESC)).unsafe.length === 0, 'CONTROL: the same file with a four-character esc body keeps the credit');
  ok(classifySinkLine('+  el.innerHTML = esc(v);', { credited: [], unverified: ['esc'] }).unsafe.includes('v'), 'the unverified set is read as bare NAMES too, not only as reason objects');
  ok(
    classifySinkLine('+  el.innerHTML = escapeHTML(v);', localEscapers(`function escapeHTML(s) ${QUOTEBLIND}\nfunction esc(s) ${QUOTEBLIND}`)).unsafe.includes('v'),
    'a file that shadows BOTH canonical names leaves no name to strip, and the null pattern strips nothing'
  );
  ok(classifySinkLine('+  el.innerHTML = esc(v);', ['escHtml']).unsafe.length === 0, 'CONTROL: the ARRAY shape earns no shadow, so every caller written before 2026-11-12 reads as it did');
  const perShadow = scanDiff(['diff --git a/x.js b/x.js', '+  el.innerHTML = esc(v);', 'diff --git a/y.js b/y.js', '+  el.innerHTML = esc(v);'], (f) =>
    f === 'x.js' ? localEscapers(SRC_BLIND_ESC) : localEscapers(SRC_GOOD_ESC)
  );
  ok(perShadow.violations.length === 1 && perShadow.violations[0].file === 'x.js', 'the withdrawal is FILE-SCOPED, like the credit: the quote-blind declarer is caught and its neighbour is not');

  /* FILE-SCOPED, like ALLOW: the credit belongs to the file that declares the escaper. */
  const perFile = scanDiff(['diff --git a/x.js b/x.js', '+  el.innerHTML = escHtml(v);', 'diff --git a/y.js b/y.js', '+  el.innerHTML = escHtml(v);'], (f) => (f === 'x.js' ? ['escHtml'] : []));
  ok(perFile.violations.length === 1 && perFile.violations[0].file === 'y.js', 'the earned credit is file-scoped: the same line in a file that declares nothing is still caught');
  ok(scanDiff(['diff --git a/x.js b/x.js', '+  el.innerHTML = escHtml(v);']).violations.length === 1, 'CONTROL: with no resolver at all the scan behaves exactly as before');

  /* THE REAL FILES — a rule nothing in the tree exercises is a rule nobody has read. */
  const realAlias = localEscapers(readFileSync(join(ROOT, 'pat-feasibility.js'), 'utf-8'));
  ok(realAlias.credited.includes('escHtml'), 'pat-feasibility.js earns escHtml on the real file — the row’s own subject', JSON.stringify(realAlias.credited));
  /* The census HAD a real subject in `data-unifier-app.js` and in `cpapdex-render.js`, each of which
     declared a local `esc` that escaped `& < >` and left the two quote characters alone. Both now
     delegate to the canonical `escapeHTML`, and a whole-tree run reports 0 unverified candidates, so
     no real quote-blind escaper is left to point a leg at. The SHAPE stays pinned by the synthetic
     QUOTEBLIND plant above. These two legs hold the real files to the arm the tree now uses — the
     one-hop delegation — because a rule nothing in the tree exercises is a rule nobody has read. */
  for (const f of ['data-unifier-app.js', 'cpapdex-render.js']) {
    const realDeleg = localEscapers(readFileSync(join(ROOT, f), 'utf-8'));
    ok(realDeleg.credited.includes('esc'), `${f} earns esc by BODY on the real file — the delegation arm`, JSON.stringify(realDeleg));
  }

  ok(EXCLUDED_PATHS.length > 0 && EXCLUDED_PATHS.every((e) => /\/$/.test(e.path) && typeof e.why === 'string' && e.why.length > 0), 'every path the gate does not scan is named, with its reason');

  /* ── THE RANGE READS THE BRANCH, NOT THE DISTANCE TO MAIN (board #11647) ──
     A real repository, because the defect lives in git's range semantics, not in the classifier.
     main removes a planted unescaped sink after the branch point; the branch never touches it. */
  ok(rangeOf('origin/main', 'HEAD', false) === 'origin/main...HEAD', 'the diff-scoped range is the merge-base form');
  ok(rangeOf(EMPTY_TREE, 'HEAD', true) === `${EMPTY_TREE}..HEAD`, 'CONTROL: the full-tree range keeps two dots, because the empty tree has no merge base');
  const repo = mkdtempSync(join(tmpdir(), 'xss-range-'));
  try {
    const g = (args) =>
      execSync(`git -c user.name=selftest -c user.email=selftest@invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null ${args}`, {
        cwd: repo,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
    const added = (range) => scanDiff(g(`diff ${range} -U3 -- '*.js'`).split('\n'));
    g('init -q -b main');
    writeFileSync(join(repo, 'a.js'), 'const keep = 1;\nel.innerHTML = userInput;\n');
    g('add a.js');
    g('commit -q -m base');
    g('branch feat');
    writeFileSync(join(repo, 'a.js'), 'const keep = 1;\n');
    g('commit -q -am fix-on-main');
    g('checkout -q feat');
    writeFileSync(join(repo, 'b.js'), 'const ok = 1;\n');
    g('add b.js');
    g('commit -q -m branch-work');
    ok(added(rangeOf('main', 'HEAD', false)).violations.length === 0, 'a branch behind a main commit that removes a sink passes');
    ok(added('main..HEAD').violations.length === 1, 'CONTROL: the two-dot range reads that removed sink as an addition of the branch');
    writeFileSync(join(repo, 'b.js'), 'const ok = 1;\nel2.innerHTML = otherInput;\n');
    g('commit -q -am branch-adds-a-sink');
    ok(added(rangeOf('main', 'HEAD', false)).violations.length === 1, 'CONTROL: a sink the branch adds is still caught under the merge-base range');
    /* THE TOOL ITSELF, on a branch: each end of `main` has its exit code. */
    const tool = () => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--base', 'main'], { encoding: 'utf8', cwd: repo });
    writeFileSync(join(repo, 'b.js'), 'el.innerHTML = `\n<b>${label}</b>`;\n');
    g('commit -q -am branch-adds-a-template');
    const found = tool();
    ok(found.status === 1 && /b\.js.*label/.test(found.stderr), `the tool exits 1 on an added template with a bare name, and names it (got ${found.status})`);
    writeFileSync(join(repo, 'b.js'), 'el.innerHTML = name;\n'.repeat(3000));
    g('commit -q -am branch-adds-many-sinks');
    const slow = spawnSync('sh', ['-c', '"$0" "$1" --base main --json | (sleep 0.5; cat)', process.execPath, fileURLToPath(import.meta.url)], { encoding: 'utf8', cwd: repo }).stdout;
    ok(slow.length > 100000 && slow.trimEnd().endsWith('}'), `a slow reader of --json gets the whole text (got ${slow.length} characters)`);
    writeFileSync(join(repo, 'b.js'), 'el.innerHTML = ;\n');
    g('commit -q -am branch-adds-a-file-that-does-not-parse');
    const blind = tool();
    ok(
      blind.status === 2 && /COULD NOT LOOK — b\.js: it does not parse/.test(blind.stderr) && blind.stdout === '',
      `the tool exits 2 on a file that does not parse, and names it (got ${blind.status})`
    );
  } catch (e) {
    ok(false, `the range legs could not build their repository: ${String(e.message || e).split('\n')[0]}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }

  ok(!checkArgv(['--bse', 'origin/main'], ARGV).ok, 'an unknown flag is refused');
  ok(!checkArgv(['--base'], ARGV).ok, 'a --base with no value is refused');
  ok(checkArgv(['--base', 'origin/main', '--json'], ARGV).ok, 'CONTROL: the call of package.json is accepted');
  /* The call site in main(), not only the shared check: the tool itself must stop with exit 2. */
  const bogus = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--bogus'], { encoding: 'utf8' });
  ok(bogus.status === 2, 'the tool itself exits 2 on an unknown flag');
  const noBase = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--base', ''], { encoding: 'utf8' });
  ok(noBase.status === 2 && /--base is empty/.test(noBase.stderr) && noBase.stdout === '', 'an empty --base gives exit 2 and the reason');
  const bare = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { encoding: 'utf8' });
  ok(bare.status === 2 && /no --base and no --full-tree/.test(bare.stderr) && bare.stdout === '', 'a run with no base gives exit 2 and the reason');
  const noRef = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--base', 'no-such-ref'], { encoding: 'utf8' });
  ok(noRef.status === 2 && /COULD NOT LOOK/.test(noRef.stderr) && noRef.stdout === '', 'a base that git does not know gives exit 2 and the reason, and no stack');

  const line = fail.length ? `xss-sink-gate selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ok: fail.length === 0, ran, fail, line };
}

/* THE PATHS THIS GATE DOES NOT SCAN, DISCLOSED (residue 2026-11-15-gates-share-an-undisclosed-file-exclusion).
   The pathspec once sat inline in the `git diff` call and no verdict named it, so a reader of a PASS
   could not tell that two directories were never examined. Both stay out for a stated reason, and the
   verdict now carries the list as `result.notScanned`. */
export const EXCLUDED_PATHS = [
  { path: 'tests/', why: 'the suite builds DOM fixtures with innerHTML on purpose; no page ships them' },
  { path: 'tools/', why: 'build and audit code, outside every app bundle; on 2026-11-15 no tools/*.js line wrote innerHTML' }
];

function verdictOf({ status, sinksAdded, violations, edited, base, fullTree, files, baseline, allowed, stale, escapers, reason }) {
  const exempt = (allowed || []).length;
  const v = Verdict.make({
    gate: 'xss-sink-gate',
    status,
    population: { checked: sinksAdded - exempt, eligible: sinksAdded, excluded: exempt },
    criterion: fullTree
      ? { name: 'the-whole-tree-backlog-of-unescaped-innerhtml-sinks-may-only-fall', threshold: baseline ? baseline.count : 0, unit: 'innerHTML sinks with an unescaped identifier', direction: 'lte' }
      : { name: 'no-added-innerhtml-sink-carries-an-unescaped-identifier', threshold: 0, unit: 'added sinks with an unescaped identifier', direction: 'eq' },
    result:
      status === 'NOT_RUN' && !fullTree
        ? null
        : {
            sinksAdded,
            violations: violations.map((v2) => ({ file: v2.file, unsafe: v2.unsafe })),
            allowed: (allowed || []).map((a) => ({ file: a.file, match: a.match, reason: a.reason })),
            ...(edited && edited.length ? { changedInsideNotJudged: edited } : {}),
            notScanned: EXCLUDED_PATHS.map((e) => ({ path: e.path, why: e.why })),
            ...(stale && stale.length ? { staleAllow: stale.map((a) => ({ file: a.file, match: a.match })) } : {}),
            ...(fullTree ? { mode: 'full-tree', unescapedSinks: violations.length, sinksInTree: sinksAdded, files, fileCount: files.length, baseline: baseline ? baseline.count : null } : {}),
            ...(escapers ? { escapers: { verified: escapers.verified.length, unverified: escapers.unverified } } : {})
          },
    evidence: ['tools/xss-sink-gate.mjs', 'dex-escape.js'],
    reason:
      status === 'PASS'
        ? null
        : reason ||
          (status === 'NOT_RUN' ? `no innerHTML sink was added in ${rangeOf(base, 'HEAD', fullTree)} — nothing was examined` : `${violations.length} added sink(s) carry an unescaped identifier`),
    producedBy: {
      tool: 'tools/xss-sink-gate.mjs',
      commit: (() => {
        try {
          return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
        } catch {
          return null;
        }
      })()
    },
    at: new Date().toISOString()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`xss-sink-gate produced an invalid verdict: ${chk.errors.join('; ')}`);
  return v;
}

/* THE RANGE IS THE MERGE-BASE FORM. CI passes `--base origin/main`. The two-dot form `base..HEAD`
   compares HEAD with the TIP of main, so a sink that main REMOVED after the branch point reads as a
   sink the branch ADDED, and a stale branch fails for a line it never wrote (board #11641, #11647;
   the same defect `tools/absence-regression.mjs` carried). The three-dot form `base...HEAD` compares
   HEAD with the merge base, so the diff holds only what the branch added.
   The full-tree scan keeps the two-dot form: its base is the EMPTY TREE, a tree and not a commit, so
   it has no merge base, and `git diff <tree>..HEAD` is the whole-tree diff that scan reads. */
export function rangeOf(base, head, fullTree) {
  return fullTree ? `${base}..${head}` : `${base}...${head}`;
}

/* THE EMPTY TREE. `git diff <empty>..HEAD` presents every tracked file as added, which turns this
   diff-scoped scanner into a whole-tree one WITHOUT touching its core — the same classifier, a larger
   population. That matters because code merged before a diff gate existed is never examined by it, so
   the backlog is invisible by construction rather than by neglect. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/* ⚠️ maxBuffer EXPLICITLY, and 1 MiB is why. Node's default killed the first full-tree run with
   `spawnSync ENOBUFS` on a 5.9 MiB diff — the same defect that made `verify-fixtures` report a PASSING
   suite as RED this morning. A truncated or refused capture is never a clean scan, so the buffer is
   sized for the whole tree and a genuine overflow still throws rather than returning a short read. */
function sh(cmd) {
  try {
    return execSync(cmd, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }).trim();
  } catch (e) {
    if (e.status === 1) return '';
    throw e;
  }
}

/* THE SHRINK-ONLY BACKLOG LEDGER, shared with absence-regression. Seeded from the first measured run;
   a count ABOVE it fails, a count below it asks to be lowered. It is debt, not approval, and it may
   only fall — the same ratchet as the resolvability baseline and the untimed-group share. */
export const BACKLOG_LEDGER = 'audits/FULL-TREE-BACKLOG.json';

export function readBacklog(file, gate, readFn) {
  try {
    const d = JSON.parse(readFn(file));
    const e = d && d.gates && d.gates[gate];
    return e && typeof e.count === 'number' ? e : null;
  } catch {
    return null;
  }
}

/**
 * PURE CORE — judge a full-tree count against the ledger. Separated so the selftest can plant a rise,
 * a fall and a first run with no ledger at all.
 * @returns {{status: string, reason: (string|null)}}
 */
export function ratchet(count, baseline) {
  if (baseline == null) return { status: 'NOT_RUN', reason: `no baseline recorded for this gate yet — seed ${BACKLOG_LEDGER} with the measured count (${count}) and the paths` };
  if (count > baseline.count) return { status: 'FAIL', reason: `full-tree backlog ROSE: ${count} > baseline ${baseline.count} — new findings were merged, not inherited` };
  if (count < baseline.count)
    return { status: 'SHORTFALL', reason: `backlog FELL to ${count} from ${baseline.count} — lower the baseline in ${BACKLOG_LEDGER}; a ratchet that is not tightened stops being one` };
  return { status: 'PASS', reason: null };
}

/** Exit 2: the gate read nothing, or not all. It is neither a pass nor a finding. */
function couldNotLook(why) {
  process.stderr.write(`xss-sink-gate: COULD NOT LOOK — ${why}\n`);
  process.exit(2);
}

function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, ARGV, { tool: 'xss-sink-gate' });
  if (argv.includes('--selftest')) {
    const r = selftest();
    process.stdout.write(`${r.line}\n`);
    for (const f of r.fail) process.stdout.write(`  ✕ ${f}\n`);
    process.exit(r.ok ? 0 : 1);
  }
  const asJson = argv.includes('--json');
  /* ⚠️ --full-tree IS NEVER A PR GATE. It scans the whole repo, so on any PR it would report the
     INHERITED backlog as that PR's findings — blocking work on code the author never touched, which is
     how a useful measurement becomes a thing people route around. It is a nightly/release reading of a
     number that may only fall. The PR gate stays diff-scoped and unchanged. */
  const fullTree = argv.includes('--full-tree');
  const baseIdx = process.argv.indexOf('--base');
  if (baseIdx >= 0 && !String(process.argv[baseIdx + 1]).trim()) couldNotLook('--base is empty, so HEAD would stand against itself');
  if (baseIdx < 0 && !fullTree) couldNotLook('no --base and no --full-tree, so there is no range to read');
  const base = fullTree ? EMPTY_TREE : process.argv[baseIdx + 1];

  const range = rangeOf(base, 'HEAD', fullTree);
  let diff = '';
  try {
    diff = sh(`git diff --no-ext-diff --no-renames ${range} -U3 -- '*.js' '*.src.html' ${EXCLUDED_PATHS.map((e) => `':!${e.path}'`).join(' ')}`);
  } catch (e) {
    couldNotLook(
      `git cannot read the range ${range}: ${
        String(e.stderr || e.message)
          .trim()
          .split('\n')[0]
      }`
    );
  }

  /* The earned escaper set is a property of the FILE, so it is read from the file on disk and
     memoised: a file holds about five sinks, and --full-tree reads every sink in the tree. A file the
     diff DELETED is gone from disk and earns nothing, which is the same answer as before this. */
  const escCache = new Map();
  const escapersOf = (f) => {
    if (!escCache.has(f)) {
      const abs = join(ROOT, f);
      escCache.set(f, existsSync(abs) ? localEscapers(readFileSync(abs, 'utf-8')) : { credited: [], unverified: [] });
    }
    return escCache.get(f);
  };
  /* The line numbers of the diff are the lines of HEAD, so the text comes from HEAD and not from the disk. */
  const atHead = (f) => execFileSync('git', ['show', `HEAD:${f}`], { encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
  const { violations, sinksAdded, allowed, edited, unread } = judgeDiff(diff.split('\n'), (f) => sinksIn(f, atHead(f), escapersOf(f)));
  if (unread.length) couldNotLook(unread.map((u) => `${u.file}: ${u.why}`).join('; '));
  const older = edited.length ? `  ${edited.length} older sink(s) changed inside and NOT judged: ${edited.map((e) => `${e.file}:${e.line}`).join(', ')}\n` : '';

  if (fullTree) {
    const files = [...new Set(violations.map((v) => v.file))].sort();
    const baseline = readBacklog(join(ROOT, BACKLOG_LEDGER), 'xss-sink-gate', (f) => readFileSync(f, 'utf-8'));
    /* 🔴 THE RATCHET COUNTS SINKS, NOT FILES — changed 2026-10-11 after measuring that it was blind to
       the work it exists to track. A file carries ~5 sinks (314 across 42 files) and leaves the list
       only when its LAST one is escaped, so escaping four of five moves the baseline by zero.
       MEASURED, not argued: #3437 escaped sinks in `dex-profile.js` and `resp-acc-analysis-app.js`,
       both of which REMAIN in the list because they hold others — and the file count stayed at 42. A
       ratchet that cannot see a merged security fix is not a ratchet, it is a number that happens to
       be true. `files` stays as a second column: it is the better unit for "how many modules still
       need review", just not for progress. */
    /* THE STALENESS LEG, and it only works here: over the whole tree every sink is in the population,
       so an entry that matched nothing is an exemption covering no line. A stale entry FAILS — the
       same teeth the co-load tables carry, for the same reason (an unread exemption rots silently). */
    /* THE NAME-ONLY CREDIT, COUNTED AND NOW WITHDRAWN IN THE DECLARING FILE. A canonical name that a
       file shadows with a declaration earning nothing no longer strips that file's calls (see
       `sinksIn`), so a quote-blind local `esc` launders nothing. The count stays in the reading
       because the credit a file EARNS is still by name at the call site, and a helper reached through
       an import is resolved nowhere. Both populations read 0 on 2026-11-12, so this leg protects the
       next such file rather than a line in the tree today. */
    const filesScanned = [...new Set([...diff.matchAll(/^diff --git a\/.+? b\/(.+)$/gm)].map((m) => m[1]))];
    const escapers = { verified: [], unverified: [] };
    for (const f of filesScanned) {
      const e = escapersOf(f);
      for (const n of e.credited) escapers.verified.push({ file: f, name: n });
      for (const u of e.unverified) escapers.unverified.push({ file: f, name: u.name, reason: u.reason });
    }
    const stale = staleAllow(allowed);
    const r = stale.length
      ? { status: 'FAIL', reason: `stale ALLOW entry (matches no sink in the tree): ${stale.map((a) => `${a.file} :: ${a.match}`).join(', ')}` }
      : ratchet(violations.length, baseline);
    if (asJson) {
      process.stdout.write(`${JSON.stringify(verdictOf({ status: r.status, sinksAdded, violations, base, fullTree: true, files, baseline, allowed, stale, escapers, reason: r.reason }), null, 1)}\n`);
    } else {
      process.stdout.write(`xss-sink-gate --full-tree · ${sinksAdded} innerHTML sink(s) in the tree · ${violations.length} with an unescaped identifier, in ${files.length} file(s)\n`);
      for (const f of files) process.stdout.write(`    ${f}\n`);
      process.stdout.write(
        `  baseline: ${baseline ? `${baseline.count} unescaped sink(s)` : '(none yet)'}${baseline && baseline.files != null ? ` · ${baseline.files} file(s), not ratcheted` : ''} · ${allowed.length} exempt by ALLOW → ${r.status}${r.reason ? ` — ${r.reason}` : ''}\n`
      );
      process.stdout.write(
        `  escapers: ${escapers.verified.length} verified local escaper(s) credited by BODY · ${escapers.unverified.length} candidate(s) unverified, each WITHDRAWN from its own file's strip pattern\n`
      );
      for (const u of escapers.unverified) process.stdout.write(`    ${u.file}: ${u.name} — ${u.reason}\n`);
    }
    process.exitCode = r.status === 'FAIL' ? 1 : 0;
    return;
  }

  /* NOT_RUN WHEN NO SINK WAS ADDED. A diff that adds no innerHTML sink gives this gate nothing to
     judge, and "every added sink is escaped" over zero sinks is not evidence of anything — it is the
     examined-nothing shape, which this repo reports rather than dresses up as a pass. */
  const status = sinksAdded === 0 ? 'NOT_RUN' : violations.length ? 'FAIL' : 'PASS';

  if (asJson) {
    process.stdout.write(`${JSON.stringify(verdictOf({ status, sinksAdded, violations, edited, base, allowed }), null, 1)}\n`);
  } else if (status === 'FAIL') {
    process.stderr.write('✕ xss-sink-gate: new innerHTML sink(s) without escape:\n');
    for (const v of violations.slice(0, 10)) process.stderr.write(`    ${v.file}: ${v.line} [unescaped: ${v.unsafe.join(', ')}]\n`);
    process.stderr.write('\nRoute untrusted strings through dex-escape.js escapeHTML (#3318).\n');
    process.stderr.write('If the input is statically trusted, document why and add to ALLOW.\n');
  } else if (status === 'NOT_RUN') {
    process.stdout.write(`xss-sink-gate: NOT_RUN — no innerHTML sink added in ${range}, so nothing was examined\n`);
  } else {
    process.stdout.write(`xss-sink-gate: ✓ PASS — ${sinksAdded} added sink(s) examined, ${sinksAdded - allowed.length} escaped, ${allowed.length} exempt by ALLOW\n`);
    for (const a of allowed) process.stdout.write(`    EXEMPT ${a.file}: ${a.line}\n      ${a.reason}\n`);
  }
  if (!asJson) process.stdout.write(older);
  /* No process.exit here: it cuts a `--json` text that a slow reader has not taken from the pipe yet. */
  process.exitCode = status === 'FAIL' ? 1 : 0;
}

main();
