/*
 * tools/verified-by-core.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * A DONE BRIEF NAMES THE TEST THAT PROVES IT (briefs/BRIEF-TEST-LINKS-2026-12-04-BRIEF.md).
 *
 * A DONE brief says "this holds", and nothing re-read that statement after the merge. A later PR
 * could delete or rename the test that proved the brief, and the brief still read DONE. A brief now
 * links its test on a line of its own:
 *
 *   VERIFIED-BY <path>#<needle>
 *   VERIFIED-BY none — <reason>
 *
 * This module is the ONE parser and the ONE resolver. `tests/run-tests.mjs` (§8d¹) resolves every
 * link in `briefs/`, and `tools/brief-verified-by.mjs` asks only whether a link is PRESENT. So the
 * repository keeps one resolver, the same split as `CLAIM … FROM` and `brief-header-claims.mjs`.
 *
 * ⚠️ A FILE PATH ALONE IS NOT A LINK. `tests/dex-tests.js` always exists, so a check on the path
 * passes forever. The needle must name ONE test inside the file:
 *   · `tests/dex-tests.js` — a substring of the title of exactly one `group('…')` call;
 *   · a `.py` file         — the exact name of one `def test_…` function;
 *   · any other file       — a literal substring that occurs exactly once.
 * Zero matches is `test-gone`, two or more is `ambiguous-needle`, and an absent file is
 * `missing-file`. The resolver reads files only. It runs no test, so it stays cheap.
 *
 * ⚠️ A LINE INSIDE A CODE FENCE IS AN EXAMPLE, NOT A LINK. The brief that defines the form quotes it
 * in a fence, and a scanner that read the fence would red on `<path>`.
 */

export const REASONS = ['missing-file', 'test-gone', 'ambiguous-needle', 'malformed'];

const LINE = /^[ \t]*(?:[-*][ \t]+)?VERIFIED-BY\b(.*)$/;
const FENCE = /^[ \t]*(```|~~~)/;

/**
 * Every `VERIFIED-BY` line of a text, outside code fences, in order.
 * Each record is `{ line, kind, path, needle, reason }`, where `kind` is `link`, `none` or `malformed`.
 */
export function parseVerifiedBy(text) {
  const out = [];
  let fence = null;
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  for (const [i, raw] of lines.entries()) {
    const f = raw.match(FENCE);
    if (f) {
      if (fence == null) fence = f[1];
      else if (f[1] === fence) fence = null;
      continue;
    }
    if (fence != null) continue;
    const m = raw.match(LINE);
    if (!m) continue;
    const rest = m[1].trim();
    if (/^none\b/.test(rest)) {
      const reason = rest
        .replace(/^none\b/, '')
        .replace(/^[\s—–:-]+/, '')
        .trim();
      out.push({ line: i + 1, kind: reason ? 'none' : 'malformed', path: null, needle: null, reason: reason || null });
      continue;
    }
    const h = rest.indexOf('#');
    const path = h > 0 ? rest.slice(0, h).trim() : '';
    const needle = h > 0 ? rest.slice(h + 1).trim() : '';
    if (!path || !needle || /\s/.test(path)) {
      out.push({ line: i + 1, kind: 'malformed', path: path || null, needle: needle || null, reason: null });
      continue;
    }
    out.push({ line: i + 1, kind: 'link', path, needle, reason: null });
  }
  return out;
}

/** The titles of every `group('…')` call in a test file, with the quote escapes undone. */
export function groupTitles(src) {
  const out = [];
  const re = /\bgroup\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const m of String(src || '').matchAll(re)) out.push(m[2].replace(/\\(['"`\\])/g, '$1'));
  return out;
}

/** The names of every `def test_…` function in a Python test file. */
export function pytestNames(src) {
  const out = [];
  for (const m of String(src || '').matchAll(/^[ \t]*(?:async[ \t]+)?def[ \t]+(test_\w*)[ \t]*\(/gm)) out.push(m[1]);
  return out;
}

/** How many tests in `src` the needle names, read by the rule for that path. */
export function countMatches(path, src, needle) {
  if (path === 'tests/dex-tests.js') return groupTitles(src).filter((t) => t.includes(needle)).length;
  if (/\.py$/.test(path)) return pytestNames(src).filter((n) => n === needle).length;
  let n = 0;
  let at = String(src).indexOf(needle);
  while (at >= 0) {
    n += 1;
    at = String(src).indexOf(needle, at + 1);
  }
  return n;
}

/**
 * Resolve one link. `read(path)` returns the file text, or null when the file is absent.
 * Returns `{ matches, reason }`, where `reason` is null only when exactly one test matches.
 */
export function resolveVerifiedBy(link, read) {
  if (!link || link.kind !== 'link') return { matches: null, reason: link && link.kind === 'none' ? null : 'malformed' };
  const src = read(link.path);
  if (src == null) return { matches: null, reason: 'missing-file' };
  const matches = countMatches(link.path, src, link.needle);
  if (matches === 0) return { matches, reason: 'test-gone' };
  if (matches > 1) return { matches, reason: 'ambiguous-needle' };
  return { matches, reason: null };
}
