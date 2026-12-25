#!/usr/bin/env node
/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * xerj-load — write doc-search's EXISTING chunks and cached bge-m3 vectors into a xerj index
 * carrying a `dense_vector` mapping, so one engine can serve BM25 + kNN + hybrid in one request.
 *
 *   node tools/xerj-load.mjs                 # load every eligible file into a FRESH generation, then
 *                                            # move the name to it and delete the one it replaced
 *   node tools/xerj-load.mjs --limit 50      # a slice, for a probe — into `<index>-probe`, deleted
 *                                            # at the end, never promoted
 *   node tools/xerj-load.mjs --dry-run       # count and classify, write nothing
 *   node tools/xerj-load.mjs --selftest      # the properties below
 *   node tools/xerj-load.mjs --json          # one tepna.verdict/1 on stdout
 *   node tools/xerj-load.mjs --only ext:agent-board/ --newer-than 10
 *                                            # UPSERT the files under a prefix that changed in the
 *                                            # last N minutes into the generation that serves now
 *   node tools/xerj-load.mjs --only '*' --newer-than 20
 *                                            # the same over EVERY file: the 15-minute tick
 *
 * ⚠️ NEVER RE-CHUNK AND NEVER RE-EMBED. `doc-search.mjs`'s `chunk()` is the single source of truth:
 * the cache stores ONE 1024-dim vector per chunk, positionally, so the i-th vector describes the
 * i-th chunk of `${file} :: ${body}` and nothing else. Re-chunking with different parameters, or
 * pairing a cached vector with text read from a file that has since changed, silently indexes a
 * vector that describes text nobody will ever see — a search index that is confidently wrong, with
 * no symptom at query time. So this tool reproduces doc-search's own validity rule verbatim
 * (`h` matches AND the chunk count matches) and SKIPS anything else, counting what it skipped.
 *
 * ⚠️ SOURCE ONLY. The corpus is `listDocs()`, which is a non-recursive list of named directories
 * precisely so a glob cannot reach `uploads/` or a recording — doc-search's own header says so. That
 * argument is inherited, so this tool also ASSERTS it per path and refuses on a hit: the project's
 * one hard line (nothing captured leaves the box) is not something to hold by reasoning alone.
 *
 * ⚠️ LOOPBACK ONLY, and no model is ever downloaded. xerj refuses to call bge-m3 itself (its proxy
 * mode will not attest a remote provider's assets, and its own embedder is MiniLM), so vectors come
 * from OUR cache, already computed by doc-search against Ollama. `--embed-mode neural` would fetch a
 * model and is never used here.
 *
 * JUDGE-ROOT READING (2026-11-15, brief WRITE-ROOT-ADOPTION §6.4): THIS TOOL JUDGES NO TREE. The one
 * child it spawns asks `git rev-parse` for a commit stamp at the tool root, and that stamp names the code
 * which produced the verdict, so it is right in the checkout of the tool itself. The judge-root wrapper is
 * not owed here, and `tools/write-root-adoption.json` carries the row under `arms.judge.exempt`.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHUNKER, cacheHit, chunk, listExternalDocs, readDoc, readLines } from './doc-search.mjs';
import { resolveStatePath } from './mutation-map.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { escapeRe } from './regex-escape-core.mjs';
import { boundedFetch } from './net-bound.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

export const DEFAULT_INDEX = 'tepna-hybrid';
export const DEFAULT_URL = 'http://127.0.0.1:9200';
export const VECTOR_DIMS = 1024;
export const CACHE_MODEL = 'bge-m3';
/** Paths this tool refuses outright, whatever the corpus says. The hard line, mechanically. */
export const EXT_PREFIX = 'ext:';
/* Built ONCE and only if an `ext:` entry is actually seen — 2,891 paths is cheap, but a tool that
   walks external roots it never needs is a tool that fails on a machine where they are absent. */
let _extAbs = null;
function extAbs() {
  if (_extAbs) return _extAbs;
  _extAbs = new Map();
  try {
    for (const { key, abs } of listExternalDocs()) _extAbs.set(key, abs);
  } catch {
    /* absent config ⇒ an empty map, so every ext: entry reports `missing` rather than throwing */
  }
  return _extAbs;
}

export const FORBIDDEN = [/(^|\/)uploads\//, /\.edf$/i, /(^|\/)captures?\//, /\.(dat|bin|wav)$/i];

/** Loopback only — a non-loopback host is a refusal, never a warning. */
export function isLoopback(url) {
  try {
    const h = new URL(url).hostname;
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

/** The index mapping: BM25 text beside a cosine dense_vector, so one query can ask both. */
export function mapping(dims = VECTOR_DIMS) {
  return {
    mappings: {
      properties: {
        path: { type: 'keyword' },
        chunk_index: { type: 'long' },
        chunk_count: { type: 'long' },
        line_start: { type: 'long' },
        line_end: { type: 'long' },
        symbols: { type: 'keyword' },
        file_hash: { type: 'keyword' },
        text: { type: 'text' },
        vec: { type: 'dense_vector', dims, index: true, similarity: 'cosine' }
      }
    }
  };
}

/**
 * WHICH FUNCTION A CODE CHUNK SITS IN. `file:812-840` says where; `· computeODI` says what, before the
 * reader opens the file. universal-ctags reads the file and returns each scope with its first and last
 * line. Only scopes with an end line count, so a chunk names a function only when it sits inside it.
 * Display only: the search body never reads `symbols`, so no ranking moves.
 */
export const CTAGS_EXT = /\.(c?m?js|py|sh|ts|kt|java|swift|c|h|cc|cpp)$/;
const SCOPE_KINDS = new Set(['function', 'method', 'class', 'member', 'getter', 'setter', 'constructor', 'interface', 'object']);

/** ctags JSON lines → `[{ name, line, end }]` for scope kinds with an end line. */
export function parseCtags(out) {
  const scopes = [];
  for (const ln of String(out ?? '').split('\n')) {
    if (!ln.startsWith('{')) continue;
    let t;
    try {
      t = JSON.parse(ln);
    } catch {
      continue;
    }
    if (t._type !== 'tag' || !SCOPE_KINDS.has(t.kind) || !Number.isInteger(t.line) || !Number.isInteger(t.end) || t.end < t.line) continue;
    scopes.push({ name: t.name, line: t.line, end: t.end });
  }
  return scopes;
}

/** The scopes that overlap lines `[ls, le]`, innermost first, at most `max`, names unique. */
export function enclosingSymbols(scopes, ls, le, max = 3) {
  const hit = (scopes ?? []).filter((t) => t.line <= le && t.end >= ls).sort((a, b) => a.end - a.line - (b.end - b.line) || a.line - b.line);
  return [...new Set(hit.map((t) => t.name))].slice(0, max);
}

/** Run ctags on one file. Absent ctags or a failed run ⇒ null: no symbol field, never a guessed one. */
export function ctagsScopes(file, abs, run = spawnSync) {
  if (!CTAGS_EXT.test(file)) return null;
  const r = run('ctags', ['--output-format=json', '--fields=+nKe', '-f', '-', abs], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r?.error || r?.status !== 0) return null;
  return parseCtags(r.stdout);
}

/**
 * Run ctags ONCE over many files → `Map(abs → scopes | null)`, one key for each item.
 * MEASURED 2026-12-25 (board #25688): one ctags child for each file made about 2,800 serial
 * children on a full load, and on the loaded rig most of the wall time went to the wait between
 * them. One child for each window of files removes that wait.
 * A file gets scopes only when ctags ANSWERED for it: `--extras=+f` writes one `file` tag for each
 * input that ctags read. A file with no such tag gives null, as absent ctags or a failed run does.
 * The tags are grouped by their `path`. ctags sorts its output by name, as the per-file call did, so each file keeps the order of the old call. A path with a line
 * break cannot go in the list, and it gives null.
 */
export function ctagsScopesMany(items, run = spawnSync) {
  const out = new Map();
  const want = [];
  for (const { file, abs } of items) {
    if (!abs || !CTAGS_EXT.test(file)) continue;
    out.set(abs, null);
    if (!/[\r\n]/.test(abs)) want.push(abs);
  }
  if (!want.length) return out;
  const r = run('ctags', ['--output-format=json', '--fields=+nKe', '--extras=+f', '-f', '-', '-L', '-'], {
    input: `${want.join('\n')}\n`,
    encoding: 'utf8',
    maxBuffer: 1 << 28
  });
  if (r?.error || r?.status !== 0) return out;
  const answered = new Set();
  const lines = new Map();
  for (const ln of String(r.stdout ?? '').split('\n')) {
    if (!ln.startsWith('{')) continue;
    let t;
    try {
      t = JSON.parse(ln);
    } catch {
      continue;
    }
    if (typeof t?.path !== 'string') continue;
    if (t.kind === 'file') answered.add(t.path);
    else if (lines.has(t.path)) lines.get(t.path).push(ln);
    else lines.set(t.path, [ln]);
  }
  for (const abs of want) if (answered.has(abs)) out.set(abs, parseCtags((lines.get(abs) ?? []).join('\n')));
  return out;
}

/** How many cache entries share one ctags child. */
export const CTAGS_WINDOW = 256;

/**
 * JS SCOPES. ctags 6.2 gives no end line for a JS function, so no JS chunk named its function. The
 * JS parser (a pinned devDependency) reads the file and returns every named function, class and
 * method with its first and last line. A function takes the name of the declaration, variable,
 * property or assignment that holds it, and a module wrapped in an immediately called function
 * takes the name of its variable. Absent parser or a file it cannot parse ⇒ null, as for ctags.
 */
export const JS_EXT = /\.[cm]?js$/;

/** The parser's `parse`, or null when the devDependency is absent. */
export function jsParser(req = createRequire(import.meta.url)) {
  try {
    return req('acorn').parse;
  } catch {
    return null;
  }
}

const FN_VALUE = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'ClassExpression']);
const keyName = (k) => (k?.type === 'Identifier' ? k.name : k?.type === 'PrivateIdentifier' ? `#${k.name}` : k?.type === 'Literal' ? String(k.value) : null);

/** Source text → `[{ name, line, end }]` for every named scope, or null when it does not parse. */
export function jsScopes(raw, parse = jsParser()) {
  if (!parse) return null;
  let ast = null;
  for (const sourceType of ['module', 'script']) {
    try {
      ast = parse(raw, { ecmaVersion: 'latest', sourceType, locations: true, allowHashBang: true, allowReturnOutsideFunction: sourceType === 'script' });
      break;
    } catch {
      ast = null;
    }
  }
  if (!ast) return null;
  const scopes = [];
  const add = (name, n) => {
    if (name && n.loc) scopes.push({ name: String(name), line: n.loc.start.line, end: n.loc.end.line });
  };
  for (const stack = [ast]; stack.length; ) {
    const n = stack.pop();
    if (n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') add(n.id?.name, n);
    else if (n.type === 'MethodDefinition') add(keyName(n.key), n);
    else if ((n.type === 'Property' || n.type === 'PropertyDefinition') && FN_VALUE.has(n.value?.type)) add(keyName(n.key), n);
    else if (n.type === 'VariableDeclarator' && (FN_VALUE.has(n.init?.type) || FN_VALUE.has(n.init?.callee?.type))) add(n.id?.name, n);
    else if (n.type === 'AssignmentExpression' && FN_VALUE.has(n.right?.type)) add(n.left?.type === 'MemberExpression' ? keyName(n.left.property) : n.left?.name, n);
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) for (const c of v) c && typeof c.type === 'string' && stack.push(c);
      else if (v && typeof v.type === 'string') stack.push(v);
    }
  }
  return scopes;
}

/**
 * WHERE EACH CHUNK SITS IN ITS FILE, as 1-based `[first, last]` lines, or `null` per chunk when it
 * cannot be placed. A hit printed as `[chunk 34/259]` sends the reader scrolling; `file:812-840`
 * opens at the passage. Two paths:
 *   EXACT  — the body IS the file (Markdown, Python, shell, external code). Replay the whitespace
 *            collapse `chunk()` applies, keep each kept character's raw offset, and read the lines
 *            off the raw offsets of the chunk's first and last character.
 *   ANCHOR — the body is DERIVED (JS comments, HTML text). Find the chunk's first and last whole
 *            words in the raw file, allowing comment decoration, tags and entities between words.
 *            A chunk whose words cannot be found is `null`; a guessed line is worse than none.
 * Pure: `chunks` is the list `planFile` already holds, so the pairing with vector i cannot drift.
 */
export function chunkLines(file, body, raw, chunks) {
  const src = String(raw);
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  const lineAt = (off) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const prefix = `${file} :: `;
  if (body === src) {
    const S = `${prefix}${body}`;
    let c = '';
    const orig = [];
    let inWs = false;
    for (let i = 0; i < S.length; i++) {
      if (/\s/.test(S[i])) {
        if (!inWs) {
          c += ' ';
          orig.push(i);
        }
        inWs = true;
      } else {
        c += S[i];
        orig.push(i);
        inWs = false;
      }
    }
    let lead = 0;
    while (c[lead] === ' ') lead++;
    let end = c.length;
    while (end > lead && c[end - 1] === ' ') end--;
    c = c.slice(lead, end);
    const map = orig.slice(lead, end);
    let from = 0;
    return chunks.map((ch) => {
      const at = c.indexOf(ch, from);
      if (at < 0 || !ch.length) return null;
      from = at + 1;
      const a = Math.max(0, map[at] - prefix.length);
      const b = Math.max(0, map[at + ch.length - 1] - prefix.length);
      return [lineAt(a), lineAt(b)];
    });
  }
  const esc = escapeRe;
  const SEP = '(?:[\\s*/#─-╿]|<[^>]*>|&[a-z]+;)+';
  const find = (words, from) => {
    if (!words.length) return null;
    const re = new RegExp(words.map(esc).join(SEP), 'g');
    re.lastIndex = from;
    const m = re.exec(src);
    return m ? { at: m.index, end: m.index + m[0].length - 1 } : null;
  };
  const K = 4;
  let from = 0;
  return chunks.map((ch, i) => {
    let t = String(ch);
    if (t.startsWith(prefix)) t = t.slice(prefix.length);
    const w = t.split(' ').filter(Boolean);
    /* A chunk is cut at a fixed character count, so its first and last words may be halves. */
    if (i > 0) w.shift();
    if (i < chunks.length - 1) w.pop();
    const head = find(w.slice(0, K), from);
    if (!head) return null;
    from = head.at + 1;
    const tail = find(w.slice(-K), head.at);
    return tail ? [lineAt(head.at), lineAt(tail.end)] : null;
  });
}

/**
 * PURE CORE. Decide what one cache line contributes, given the live file body.
 *
 * Returns `{ ok: true, docs: [...] }`, or `{ ok: false, reason }` where reason is one of:
 *   'forbidden'      — the path is corpus/recording shaped; refuse regardless of the corpus list
 *   'missing'        — the file is gone since the cache was written
 *   'stale-hash'     — the body changed, so the cached vectors describe text that no longer exists
 *   'chunk-mismatch' — the chunk count moved, so vector i no longer pairs with chunk i
 *   'pre-fix-chunker' — the vectors came from the cutter that split a pair, and this text has one
 *   'no-vectors'     — the entry carries none (doc-search keeps text-only entries when the embedder is down)
 *   'bad-dims'       — a vector is not `dims` long, so the mapping would reject it anyway
 *
 * @param {{file: string, h: string, vecs: number[][]}} entry
 * @param {string|null} body  the file body as `readDoc` returns it, or null when absent
 * @param {string|null} [raw]  the file as read from disk; absent ⇒ no line range, never a guessed one
 * @param {{name: string, line: number, end: number}[]|null} [scopes]  ctags scopes; absent ⇒ no symbols
 */
export function planFile(entry, body, dims = VECTOR_DIMS, chunkFn = chunk, raw = null, scopes = null) {
  const file = entry?.file ?? '';
  if (!file) return { ok: false, reason: 'missing' };
  if (FORBIDDEN.some((re) => re.test(file))) return { ok: false, reason: 'forbidden' };
  const vecs = entry?.vecs;
  if (!Array.isArray(vecs) || vecs.length === 0) return { ok: false, reason: 'no-vectors' };
  if (body == null) return { ok: false, reason: 'missing' };
  /* doc-search's OWN validity rule, reproduced rather than reinvented (see buildIndex): the body
     hash and the chunk count must BOTH match, or the positional pairing is broken. */
  const h = createHash('sha256').update(body).digest('hex').slice(0, 16);
  if (entry.h !== h) return { ok: false, reason: 'stale-hash' };
  const chunks = chunkFn(`${file} :: ${body}`);
  if (chunks.length !== vecs.length) return { ok: false, reason: 'chunk-mismatch' };
  if (!cacheHit(entry, h, chunks, `${file} :: ${body}`)) return { ok: false, reason: 'pre-fix-chunker' };
  if (vecs.some((v) => !Array.isArray(v) || v.length !== dims)) return { ok: false, reason: 'bad-dims' };
  let repaired = 0;
  const lines = raw == null ? null : chunkLines(file, body, raw, chunks);
  return {
    ok: true,
    get repaired() {
      return repaired;
    },
    docs: chunks.map((raw, i) => ({
      /* A DETERMINISTIC id keeps one chunk one document WITHIN a generation. It does NOT make a
         reload into the same index idempotent — the engine's vector graph appends on overwrite and
         never reclaims (measured 2026-10-11, see `main`), which is why every load is a fresh index. */
      _id: `${file}#${i}`,
      path: file,
      chunk_index: i,
      chunk_count: chunks.length,
      /* An unknown range is ABSENT from the document, never 0 (CLAUDE.md §∅). */
      ...(lines?.[i] ? { line_start: lines[i][0], line_end: lines[i][1] } : {}),
      ...(() => {
        const sy = lines?.[i] && scopes ? enclosingSymbols(scopes, lines[i][0], lines[i][1]) : [];
        return sy.length ? { symbols: sy } : {};
      })(),
      file_hash: h,
      text: (() => {
        const r = sanitizeText(raw);
        repaired += r.repaired;
        return r.text;
      })(),
      vec: vecs[i]
    }))
  };
}

/**
 * Replace UNPAIRED surrogates with U+FFFD, and say how many were found.
 *
 * ⚠️ MEASURED 2026-10-10, and it is a property of the chunker rather than of any one file.
 * `chunk()` cut at a fixed CHARACTER count until 2026-10-20, so a cut could land between the two halves of a
 * surrogate pair — an emoji split down the middle. doc-search never notices: it embeds the string
 * locally and nothing serialises it. `JSON.stringify` then emits a lone `\udXXX`, which is not valid
 * JSON text, and xerj refuses the whole bulk batch with `lone leading surrogate in hex escape` —
 * one broken chunk aborting 128 good ones.
 *
 * `chunk()` now keeps a pair whole, and `cacheHit` refuses a pre-fix entry over a text the old
 * cutter split, so doc-search re-embeds exactly those files. This repair stays as the guard for any
 * other source of a lone half, and the count is reported so "we altered the text" is never silent.
 */
export function sanitizeText(t) {
  let repaired = 0;
  const out = String(t).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, () => {
    repaired += 1;
    return '\uFFFD';
  });
  return { text: out, repaired };
}

/** Bulk body for one batch — NDJSON, action line then source line. */
export function bulkBody(index, docs) {
  const out = [];
  for (const d of docs) {
    const { _id, ...src } = d;
    out.push(JSON.stringify({ index: { _index: index, _id } }));
    out.push(JSON.stringify(src));
  }
  return `${out.join('\n')}\n`;
}

/* THE FAST LANE (owner, 2026-10-31: board posts reach search within minutes, not on the hourly
   reload). `--only <prefix> --newer-than <min>` writes into the generation that serves the alias NOW,
   and only the files under `prefix` whose mtime falls inside the window. It never creates or promotes a
   generation, so the hourly full load stays the source of truth and resets whatever this lane wrote.
   ⚠️ It OVERWRITES ids, which is the write the engine never reclaims (xerj-org/xerj#2796, measured
   again on rc.100 2026-10-31: an 87.7 MB graph for 1,000 live vectors after 20 overwrites). The
   window keeps that to the files that changed — a few board posts per tick — and the next hourly
   generation discards the growth. A file that LEFT the prefix keeps its old docs until that reload.

   THE WHOLE CORPUS RIDES IT TOO (owner, 2026-11-05: "Take it"). `--only '*'` matches every file, so the
   15-minute tick carries a changed brief or tool into search, and the full load runs once a night, not
   hourly (row 2026-11-03-hybrid-searches-stall-during-the-hourly-generation-load: every hourly load
   stalled the searches at :22–:24). Two writes keep an upsert equal to what a full load would hold:
   a changed file first loses EVERY doc under its path, so a file that shrank keeps no stale tail, and a
   file that no longer exists loses its docs, as a full load would skip it. */
export function matchesPrefix(file, only) {
  return only === '*' || String(file).startsWith(only);
}

export function inFastLane(file, only, mtimeMs, nowMs, newerMin) {
  if (!only) return true;
  if (!matchesPrefix(file, only)) return false;
  if (!(newerMin > 0)) return true;
  return Number.isFinite(mtimeMs) && nowMs - mtimeMs <= newerMin * 60000;
}

/* THE FAST LANE CLEARS AFTER IT WRITES, AND ONLY THE OLD CONTENT. A rewritten id overwrites its doc in
   place; what stays behind is the tail of a file that now has fewer chunks, and every doc of that tail
   carries the OLD `file_hash`. Measured 2026-11-05: a delete-by-path sent BEFORE the bulk write removed
   the docs the write had just added (a brief read 13 → 0 docs), and a refresh between the two did not
   make it reliable. A delete that names the old hash cannot match a doc this run wrote. */
export function staleDocsBody(fileHashes) {
  return JSON.stringify({
    query: {
      bool: {
        should: fileHashes.map(([path, hash]) => ({
          bool: { filter: [{ term: { path } }], must_not: [{ term: { file_hash: hash } }] }
        })),
        minimum_should_match: 1
      }
    }
  });
}

/** A delete-by-query body that removes every doc under the named paths. */
export function deleteByPathsBody(paths) {
  return JSON.stringify({ query: { terms: { path: paths } } });
}

/* A GONE-FILE SWEEP THAT WOULD EMPTY THE INDEX IS A WRONG ROOT, NOT A DELETION. Run from a checkout that
   lacks the corpus, every cached file reads as gone. Above half of the files under the prefix, the
   sweep refuses and deletes nothing. */
export const GONE_MAX_SHARE = 0.5;
export function goneSweepAllowed(gone, inPrefix) {
  return inPrefix > 0 && gone <= inPrefix * GONE_MAX_SHARE;
}

/** The one generation the alias points at, or null when no alias holds the name. */
export function servingGeneration(aliasJson) {
  if (!aliasJson || typeof aliasJson !== 'object' || Array.isArray(aliasJson)) return null;
  const k = Object.keys(aliasJson).filter((n) => !aliasJson[n]?.error);
  return k.length === 1 ? k[0] : null;
}

/** One index per load: `<alias>-<UTC second stamp>`. `alias` is the name readers keep using. */
export function generationName(alias, at = new Date()) {
  return `${alias}-${at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
    .toLowerCase()}`;
}

/** Is `name` a generation of `alias` — and so ours to retire once it no longer serves the alias? */
export function isGeneration(name, alias) {
  const lit = escapeRe(alias);
  return new RegExp(`^${lit}-\\d{8}t\\d{6}z$`).test(String(name));
}

/** The ONE request that moves readers: every old holder removed, the new one added, atomically. */
export function swapActions(alias, olds, next) {
  return {
    actions: [...olds.filter((o) => o !== next).map((index) => ({ remove: { index, alias } })), { add: { index: next, alias } }]
  };
}

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (cond, what) => {
    ran += 1;
    if (!cond) fail.push(what);
  };
  const vec = (n) => Array.from({ length: n }, (_, i) => i / n);
  const chunk2 = (t) => [`${t}-a`, `${t}-b`];
  const body = 'hello world';
  const h = createHash('sha256').update(body).digest('hex').slice(0, 16);

  // 1 · THE HAPPY PATH pairs vector i with chunk i and nothing else.
  const good = planFile({ file: 'docs/a.md', h, vecs: [vec(4), vec(4)] }, body, 4, chunk2);
  ok(good.ok && good.docs.length === 2, 'a valid entry yields one doc per chunk');
  ok(good.ok && (good.docs[0].vec === undefined) === false && good.docs[1].chunk_index === 1, 'chunk_index is positional');
  ok(good.ok && good.docs[0]._id === 'docs/a.md#0', 'the id is deterministic, so a reload overwrites');

  /* 2 · THE DEFECT THIS TOOL EXISTS TO AVOID. A changed body must not be paired with cached
         vectors — it would index a vector describing text that no longer exists, and nothing at
         query time would reveal it. */
  ok(planFile({ file: 'docs/a.md', h: 'deadbeefdeadbeef', vecs: [vec(4), vec(4)] }, body, 4, chunk2).reason === 'stale-hash', 'a changed body is skipped as stale-hash');
  ok(planFile({ file: 'docs/a.md', h, vecs: [vec(4)] }, body, 4, chunk2).reason === 'chunk-mismatch', 'a moved chunk count is skipped');
  {
    /* A pre-fix entry over a text the old cutter split pairs vector i with a chunk it never embedded. */
    const split = `${'a'.repeat(1199 - 'docs/s.md :: '.length)}\u{1F600}${'b'.repeat(2000)}`;
    const hs = createHash('sha256').update(split).digest('hex').slice(0, 16);
    const four = [vec(4), vec(4), vec(4), vec(4)];
    ok(planFile({ file: 'docs/s.md', h: hs, vecs: four }, split, 4).reason === 'pre-fix-chunker', 'a pre-fix entry over a split pair is skipped');
    const fresh = planFile({ file: 'docs/s.md', h: hs, vecs: four, c: CHUNKER }, split, 4);
    ok(fresh.ok && fresh.docs.length === 4 && fresh.repaired === 0, 'a re-embedded entry loads with no repair', JSON.stringify({ ok: fresh.ok, r: fresh.reason }));
  }
  ok(planFile({ file: 'docs/a.md', h, vecs: [vec(3), vec(3)] }, body, 4, chunk2).reason === 'bad-dims', 'a wrong-dimension vector is skipped');
  ok(planFile({ file: 'docs/a.md', h, vecs: [] }, body, 4, chunk2).reason === 'no-vectors', 'a text-only entry is skipped');
  ok(planFile({ file: 'docs/a.md', h, vecs: [vec(4), vec(4)] }, null, 4, chunk2).reason === 'missing', 'a vanished file is skipped');

  // 3 · THE HARD LINE, asserted rather than inherited from the corpus list.
  for (const p of ['uploads/OxyDex_2026.json', 'a/uploads/x.md', 'night.edf', 'captures/run1.dat']) {
    ok(planFile({ file: p, h, vecs: [vec(4), vec(4)] }, body, 4, chunk2).reason === 'forbidden', `${p} is refused as forbidden`);
  }

  // 4 · LOOPBACK ONLY.
  ok(isLoopback('http://127.0.0.1:9200') && isLoopback('http://localhost:9200'), 'loopback hosts are accepted');
  ok(!isLoopback('http://10.0.0.5:9200') && !isLoopback('https://example.com'), 'a non-loopback host is refused');

  // 5 · THE MAPPING asks for a cosine dense_vector beside BM25 text, which is what makes one
  //     request able to serve both halves.
  const m = mapping(1024).mappings.properties;
  ok(m.vec.type === 'dense_vector' && m.vec.dims === 1024 && m.vec.similarity === 'cosine', 'the mapping is a cosine dense_vector of 1024 dims');
  ok(m.text.type === 'text' && m.path.type === 'keyword', 'text is BM25-searchable and path is a keyword');

  // 6 · BULK BODY is NDJSON with an action line per doc and a trailing newline.
  const b = bulkBody('idx', good.ok ? good.docs : []);
  ok(b.endsWith('\n') && b.trim().split('\n').length === 4, 'the bulk body is two lines per doc and ends with a newline');
  ok(JSON.parse(b.split('\n')[0]).index._id === 'docs/a.md#0', 'the action line carries the deterministic id');

  /* 7 · THE SURROGATE REPAIR. A split emoji is not a hypothetical: it aborted a 128-document bulk
         batch on the first real load, and the count must be reported rather than silently applied. */
  const lone = sanitizeText(`a${String.fromCharCode(0xd83d)}b`);
  ok(lone.repaired === 1 && lone.text === 'a\uFFFDb', 'a lone high surrogate is replaced and counted');
  const lowOnly = sanitizeText(`a${String.fromCharCode(0xdc00)}b`);
  ok(lowOnly.repaired === 1, 'a lone LOW surrogate is replaced too');
  const pair = sanitizeText('a\u{1F600}b');
  ok(pair.repaired === 0 && pair.text === 'a\u{1F600}b', 'a WELL-FORMED pair is left byte-identical');
  ok(JSON.parse(JSON.stringify({ t: lone.text })).t === 'a\uFFFDb', 'the repaired text survives a JSON round-trip');

  /* 8 · ONE GENERATION PER LOAD. The 2026-10-11 defect: a reload into one index grew the HNSW graph
         without bound. A load now names a fresh index, the alias moves in one request, and only a
         name of exactly that shape is ever retired — never the alias, never a probe, never a sibling. */
  const at = new Date('2026-10-11T22:05:09.123Z');
  ok(generationName('tepna-hybrid', at) === 'tepna-hybrid-20261011t220509z', 'a generation is the alias plus a UTC second stamp');
  ok(isGeneration(generationName('tepna-hybrid', at), 'tepna-hybrid'), 'a generation name is recognised as one');
  ok(!isGeneration('tepna-hybrid', 'tepna-hybrid'), 'the alias itself is not a generation');
  ok(!isGeneration('tepna-hybrid-probe', 'tepna-hybrid'), 'a probe index is not a generation');
  ok(
    !isGeneration('tepna-hybrid-x-20261011t220509z', 'tepna-hybrid') && !isGeneration('tepna-hybrid2-20261011t220509z', 'tepna-hybrid'),
    'a sibling index with a stamp is not a generation of this alias'
  );
  const sw = swapActions('tepna-hybrid', ['tepna-hybrid-20261011t210000z', 'tepna-hybrid-20261011t220509z'], 'tepna-hybrid-20261011t220509z');
  ok(
    sw.actions.length === 2 && sw.actions[0].remove.index === 'tepna-hybrid-20261011t210000z' && sw.actions[1].add.index === 'tepna-hybrid-20261011t220509z',
    'the swap removes every other holder and adds the new one, in one request'
  );
  ok(swapActions('a', [], 'a-20261011t220509z').actions.length === 1 && swapActions('a', [], 'a-20261011t220509z').actions[0].add.alias === 'a', 'with nothing to remove the swap is a single add');

  /* 9 · LINE RANGES. A hit names `file:first-last`; an unplaceable chunk carries no range at all. */
  const md = Array.from({ length: 120 }, (_, i) => `line${i + 1} has  some\twords here`).join('\n');
  const mdChunks = chunk(`docs/m.md :: ${md}`);
  const mdLines = chunkLines('docs/m.md', md, md, mdChunks);
  const rawLines = md.split('\n');
  ok(mdChunks.length > 2 && mdLines.every(Boolean), 'EXACT: every chunk of a Markdown body is placed');
  ok(mdLines[0][0] === 1 && mdLines[mdLines.length - 1][1] === 120, 'EXACT: the first chunk opens at line 1 and the last closes at the last line');
  ok(
    mdChunks.every((c, i) => {
      const words = c.replace(/^docs\/m\.md :: /, '').split(' ');
      return rawLines[mdLines[i][0] - 1].includes(words[0]) && rawLines[mdLines[i][1] - 1].includes(words[words.length - 1]);
    }),
    "EXACT: each chunk's first and last fragments sit on its first and last line"
  );
  ok(
    mdLines.every((r, i) => i === 0 || r[0] >= mdLines[i - 1][0]),
    'EXACT: the ranges advance with the chunk index'
  );
  const js = '/* alpha beta gamma delta\n * epsilon zeta eta theta */\nrun();\n\n// iota kappa lambda mu\n';
  const jsBody = readDoc('t.js', js);
  const jsLines = chunkLines('t.js', jsBody, js, chunk(`t.js :: ${jsBody}`));
  ok(jsLines.length === 1 && jsLines[0]?.[0] === 1 && jsLines[0]?.[1] === 5, 'ANCHOR: JS comment text is placed across decoration and code');
  ok(chunkLines('t.js', 'derived', 'nothing here', ['t.js :: zzz qqq'])[0] === null, 'ANCHOR: words absent from the file give null, not a guess');
  const noRaw = planFile({ file: 'docs/a.md', h, vecs: [vec(4)] }, body, 4, (t) => [t]);
  ok(noRaw.ok && !('line_start' in noRaw.docs[0]), 'without the raw file the document carries no line field, not 0');
  const withRaw = planFile({ file: 'docs/a.md', h, vecs: [vec(4)] }, body, 4, (t) => [t], body);
  ok(withRaw.ok && withRaw.docs[0].line_start === 1 && withRaw.docs[0].line_end === 1, 'CONTROL: with the raw file the same document is placed at line 1');
  ok(mapping(4).mappings.properties.line_start.type === 'long', 'the mapping carries the line fields');

  /* CTAGS SYMBOLS: a chunk names the scopes it overlaps, innermost first; no ctags ⇒ no field. */
  const tags = [
    '{"_type": "tag", "name": "outer", "line": 1, "end": 100, "kind": "function"}',
    '{"_type": "tag", "name": "inner", "line": 10, "end": 20, "kind": "method"}',
    '{"_type": "tag", "name": "CONST", "line": 12, "kind": "variable"}',
    '{"_type": "tag", "name": "noEnd", "line": 12, "kind": "function"}',
    '{"_type": "tag", "name": "later", "line": 30, "end": 40, "kind": "function"}',
    'not json'
  ].join('\n');
  const sc = parseCtags(tags);
  ok(sc.length === 3 && !sc.some((t) => t.name === 'CONST' || t.name === 'noEnd'), 'ctags: only scope kinds WITH an end line count');
  ok(enclosingSymbols(sc, 12, 15).join() === 'inner,outer', 'a chunk inside a method names it before the enclosing function');
  ok(enclosingSymbols(sc, 18, 35).join() === 'inner,later,outer', 'a chunk across two functions names both');
  ok(enclosingSymbols(sc, 200, 210).length === 0, 'a chunk outside every scope names none');
  ok(enclosingSymbols(sc, 12, 15, 1).join() === 'inner', 'the cap keeps the innermost');
  ok(ctagsScopes('a.md', '/x') === null, 'a non-code file is not tagged');
  ok(ctagsScopes('a.js', '/x', () => ({ error: new Error('ENOENT') })) === null, 'absent ctags gives null, not an empty list');
  ok(ctagsScopes('a.js', '/x', () => ({ status: 1, stdout: '' })) === null, 'a failed ctags run gives null');
  ok(ctagsScopes('a.py', '/x', () => ({ status: 0, stdout: tags })).length === 3, 'CONTROL: a good run parses');

  /* ONE CTAGS CHILD FOR A WINDOW (board #25688). Each leg feeds a made-up ctags answer. */
  const tg = (path, name, line, end, kind = 'function') => JSON.stringify({ _type: 'tag', name, path, line, end, kind });
  const ft = (path) => JSON.stringify({ _type: 'tag', name: path, path, kind: 'file' });
  const three = [
    { file: 'a.py', abs: '/r/a.py' },
    { file: 'b.sh', abs: '/r/b.sh' },
    { file: 'c.py', abs: '/r/c.py' }
  ];
  const calls = [];
  const ctGood = (cmd, args, o) => {
    calls.push({ cmd, args, input: o.input });
    return { status: 0, stdout: [ft('/r/b.sh'), tg('/r/b.sh', 'g', 1, 2), tg('/r/a.py', 'f', 3, 9), ft('/r/a.py'), tg('/r/a.py', 'h', 4, 5, 'method'), tg('/r/c.py', 'x', 1, 2)].join('\n') };
  };
  const mm = ctagsScopesMany([...three, { file: 'd.md', abs: '/r/d.md' }], ctGood);
  ok(calls.length === 1 && calls[0].args.includes('-L') && calls[0].input === '/r/a.py\n/r/b.sh\n/r/c.py\n', 'one ctags child reads the whole window from its list');
  ok(
    mm
      .get('/r/a.py')
      ?.map((s) => s.name)
      .join() === 'f,h',
    'the tags of a file stay with that file, in any output order'
  );
  ok(mm.get('/r/b.sh')?.length === 1, 'CONTROL: a second answered file parses');
  ok(mm.has('/r/c.py') && mm.get('/r/c.py') === null, 'a file ctags did not answer gives null, even with tags under its path');
  ok(!mm.has('/r/d.md'), 'a non-code file is not tagged');
  const ctQuiet = ctagsScopesMany([{ file: 'e.py', abs: '/r/e.py' }], () => ({ status: 0, stdout: ft('/r/e.py') }));
  ok(Array.isArray(ctQuiet.get('/r/e.py')) && ctQuiet.get('/r/e.py').length === 0, 'an answered file with no scope gives an empty list, as the per-file call did');
  ok(
    [...ctagsScopesMany(three, () => ({ error: new Error('ENOENT') })).values()].every((v) => v === null),
    'absent ctags gives null for every file'
  );
  ok(
    [...ctagsScopesMany(three, () => ({ status: 1, stdout: ctGood('', [], {}).stdout })).values()].every((v) => v === null),
    'a failed ctags run gives null for every file'
  );
  const ctNl = ctagsScopesMany([{ file: 'f.py', abs: '/r/f\n.py' }], () => {
    throw new Error('no child for a path with a line break');
  });
  ok(ctNl.get('/r/f\n.py') === null, 'a path with a line break gives null and starts no child');
  const tEntry = { file: 't.js', h: createHash('sha256').update('alpha beta').digest('hex').slice(0, 16), vecs: [[0, 0, 0, 0]] };
  const tagged = planFile(tEntry, 'alpha beta', 4, (t) => [t], 'alpha beta', [{ name: 'fn', line: 1, end: 3 }]);
  ok(tagged.ok && tagged.docs[0].symbols?.join() === 'fn', 'planFile writes the symbols of a placed chunk');
  const untagged = planFile(tEntry, 'alpha beta', 4, (t) => [t], 'alpha beta', null);
  ok(untagged.ok && !('symbols' in untagged.docs[0]), 'no scopes ⇒ no symbols field, never an empty one');
  ok(mapping(4).mappings.properties.symbols.type === 'keyword', 'the mapping carries the symbols field');

  /* JS SCOPES: the walker names functions ctags leaves without an end line. It runs here on a
     hand-built syntax tree, so the checks hold where the parser is absent (CI installs no packages). */
  const L = (a, b) => ({ start: { line: a }, end: { line: b } });
  const id = (name) => ({ type: 'Identifier', name });
  const fnx = (type, a, b) => ({ type, loc: L(a, b), body: { type: 'BlockStatement', body: [] } });
  const decl = (name, a, b, init) => ({ type: 'VariableDeclaration', declarations: [{ type: 'VariableDeclarator', loc: L(a, b), id: id(name), init }] });
  const tree = {
    type: 'Program',
    body: [
      { type: 'FunctionDeclaration', id: id('top'), loc: L(1, 6), body: { type: 'BlockStatement', body: [decl('inner', 2, 4, fnx('ArrowFunctionExpression', 2, 4))] } },
      {
        type: 'ClassDeclaration',
        id: id('Box'),
        loc: L(7, 11),
        body: { type: 'ClassBody', body: [{ type: 'MethodDefinition', key: id('open'), loc: L(8, 10), value: fnx('FunctionExpression', 8, 10) }] }
      },
      decl('api', 12, 12, { type: 'ObjectExpression', properties: [{ type: 'Property', key: id('load'), loc: L(12, 12), value: fnx('FunctionExpression', 12, 12) }] }),
      {
        type: 'ExpressionStatement',
        expression: { type: 'AssignmentExpression', loc: L(13, 13), left: { type: 'MemberExpression', object: id('api'), property: id('save') }, right: fnx('ArrowFunctionExpression', 13, 13) }
      },
      decl('n', 14, 14, { type: 'Literal', value: 4 }),
      decl('Mod', 15, 17, { type: 'CallExpression', callee: fnx('FunctionExpression', 15, 17), arguments: [] })
    ]
  };
  const seen = [];
  const stub = (raw, o) => {
    seen.push(o.sourceType);
    if (o.sourceType === 'module') throw new Error('not a module');
    return tree;
  };
  const jsc = jsScopes('ignored', stub);
  const sAt = (nm) => jsc?.find((t) => t.name === nm);
  ok(seen.join() === 'module,script', 'a file that is not a module is parsed again as a script');
  ok(sAt('top')?.line === 1 && sAt('top')?.end === 6, 'a function declaration spans its lines');
  ok(sAt('inner')?.line === 2 && sAt('inner')?.end === 4, 'an arrow takes the name of its variable');
  ok(sAt('Box')?.end === 11 && sAt('open')?.line === 8 && sAt('open')?.end === 10, 'a class and its method are scopes');
  ok(sAt('load')?.line === 12 && sAt('save')?.line === 13, 'a property and an assignment name their function');
  ok(sAt('Mod')?.line === 15 && sAt('Mod')?.end === 17, 'a module in an immediately called function takes its variable name');
  ok(!sAt('n') && !sAt('api'), 'a variable that holds no function is not a scope');
  ok(enclosingSymbols(jsc, 3, 3).join() === 'inner,top', 'a chunk in the arrow names it before the function');
  ok(
    jsScopes('x', () => {
      throw new Error('bad');
    }) === null,
    'a file that does not parse gives null, not an empty list'
  );
  ok(jsScopes('x', null) === null, 'absent parser gives null');
  ok(
    jsParser(() => {
      throw new Error('absent');
    }) === null,
    'jsParser returns null when the package is absent'
  );
  ok(JS_EXT.test('a.mjs') && JS_EXT.test('a.cjs') && JS_EXT.test('a.js') && !JS_EXT.test('a.json'), 'JS_EXT takes js, mjs and cjs only');
  /* The real parser, where it is installed: the same shapes from source text. */
  const realParse = jsParser();
  let notRun = 0;
  if (realParse) {
    const real = jsScopes('export function top() {\n  const inner = () => 1;\n}\nvar Mod = (function () {\n  return 1;\n})();', realParse);
    ok(
      real
        ?.map((t) => `${t.name}:${t.line}-${t.end}`)
        .sort()
        .join() === 'Mod:4-6,inner:2-2,top:1-3',
      'the real parser gives the same scopes from source text'
    );
    ok(jsScopes('return 1;', realParse)?.length === 0, 'the real parser reads a script with a top-level return');
    ok(jsScopes('function (', realParse) === null, 'the real parser gives null on a file that does not parse');
  } else notRun = 3;

  /* THE FAST LANE takes only files under its prefix, and only inside the window. A file whose mtime
     cannot be read is OUT, never in — an unreadable stamp does not count as a change. */
  const now = 1_000_000_000;
  ok(inFastLane('docs/a.md', '', Number.NaN, now, 0), 'without --only every file is in');
  ok(!inFastLane('docs/a.md', 'ext:agent-board/', now, now, 10), 'a file outside the prefix is out');
  ok(inFastLane('ext:agent-board/7/1.md', 'ext:agent-board/', now - 9 * 60000, now, 10), 'a file changed inside the window is in');
  ok(!inFastLane('ext:agent-board/7/1.md', 'ext:agent-board/', now - 11 * 60000, now, 10), 'a file older than the window is out');
  ok(!inFastLane('ext:agent-board/7/1.md', 'ext:agent-board/', Number.NaN, now, 10), 'an unreadable mtime is out');
  ok(inFastLane('ext:agent-board/7/1.md', 'ext:agent-board/', Number.NaN, now, 0), 'no window means every file under the prefix');
  ok(inFastLane('briefs/X.md', '*', now - 9 * 60000, now, 10) && inFastLane('ext:memory/a.md', '*', now, now, 10), '`*` takes every file inside the window');
  ok(!inFastLane('briefs/X.md', '*', now - 11 * 60000, now, 10), '`*` still holds the window');
  ok(matchesPrefix('tools/a.mjs', '*') && !matchesPrefix('tools/a.mjs', 'ext:') && matchesPrefix('ext:a/b.md', 'ext:'), 'a prefix matches by start, `*` matches all');
  {
    const q = JSON.parse(
      staleDocsBody([
        ['a.md', 'h1'],
        ['b.md', 'h2']
      ])
    ).query.bool;
    ok(q.minimum_should_match === 1 && q.should.length === 2, 'the stale delete names each written file once');
    ok(q.should[0].bool.filter[0].term.path === 'a.md' && q.should[0].bool.must_not[0].term.file_hash === 'h1', 'a written file loses only the docs whose hash is not the one just written');
  }
  ok(JSON.parse(deleteByPathsBody(['a.md', 'b.md'])).query.terms.path.join() === 'a.md,b.md', 'the delete names the paths and nothing else');
  ok(goneSweepAllowed(10, 100) && goneSweepAllowed(50, 100), 'a sweep up to half the prefix runs');
  ok(!goneSweepAllowed(51, 100) && !goneSweepAllowed(0, 0), 'a sweep above half, or over an empty prefix, refuses');
  ok(servingGeneration({ 'tepna-hybrid-20261031t102147z': { aliases: { 'tepna-hybrid': {} } } }) === 'tepna-hybrid-20261031t102147z', 'the alias names the generation it serves');
  ok(servingGeneration({ error: { type: 'alias_not_found' }, status: 404 }) === null || servingGeneration({}) === null, 'no alias, no generation');
  ok(servingGeneration({ a: {}, b: {} }) === null, 'an alias over two generations is refused, not guessed');
  ok(servingGeneration(null) === null && servingGeneration([]) === null, 'a malformed answer is no generation');

  const absent = notRun ? ` (${notRun} JS parser checks not run: the parser is absent)` : '';
  const line = fail.length ? `xerj-load selftest · ${fail.length} of ${ran} FAILED${absent}` : `all ${ran} selftests passed${absent}`;
  return { ok: fail.length === 0, ran, fail, line };
}

/* ── everything below is I/O; the core above is pure and is what the suite drives ── */

async function req(url, path, method, body, ndjson = false) {
  /* 300 s, not the 30 s api default: this one call carries a BULK body, and CLAUDE.md §4c measured
     this tool's whole run at 108.7 s under load 44 against 25.5 s idle. A bound under that would abort
     a request the repo has already recorded as normal. */
  const res = await boundedFetch(
    `${url}${path}`,
    {
      method,
      headers: body ? { 'content-type': ndjson ? 'application/x-ndjson' : 'application/json' } : {},
      body
    },
    { cls: 'api', ms: 300000, label: 'the xerj index request' }
  );
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

export function verdictOf({ status, counts, reason, generation = null }) {
  let commit = null;
  try {
    commit = createRequire(import.meta.url)('node:child_process')
      .execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', cwd: ROOT })
      .trim();
  } catch {
    commit = null;
  }
  const eligible = counts.files;
  const v = Verdict.make({
    gate: 'xerj-load',
    status,
    population: { checked: status === 'NOT_RUN' ? 0 : counts.loaded + counts.skipped, eligible, excluded: status === 'NOT_RUN' ? eligible : eligible - (counts.loaded + counts.skipped) },
    criterion: { name: 'every-eligible-cached-file-is-loaded-with-its-own-vectors', threshold: 0, unit: 'unexplained files', direction: 'eq' },
    result: status === 'NOT_RUN' ? null : { ...counts, generation },
    evidence: ['tools/xerj-load.mjs', 'tools/doc-search.mjs'],
    reason: reason === undefined ? null : reason,
    producedBy: commit ? { tool: 'tools/xerj-load.mjs', commit } : { tool: 'tools/xerj-load.mjs', commit: null, commitReason: 'git rev-parse unavailable' },
    at: new Date().toISOString()
  });
  const check = Verdict.validate(v);
  if (!check.ok) throw new Error(`xerj-load produced an invalid verdict: ${check.errors.join('; ')}`);
  return v;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) {
    const r = selftest();
    process.stdout.write(`${r.line}\n`);
    for (const f of r.fail) process.stdout.write(`  ✕ ${f}\n`);
    process.exit(r.ok ? 0 : 1);
  }
  const flag = (n, d) => {
    const i = argv.indexOf(n);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  const asJson = argv.includes('--json');
  const dry = argv.includes('--dry-run');
  const url = flag('--url', DEFAULT_URL);
  const index = flag('--index', DEFAULT_INDEX);
  const limit = Number(flag('--limit', '0')) || 0;
  const batch = Number(flag('--batch', '64')) || 64;
  const only = flag('--only', '');
  const newerMin = Number(flag('--newer-than', '0')) || 0;
  const nowMs = Date.now();
  if (newerMin && !only) {
    process.stderr.write('xerj-load: REFUSING — --newer-than needs --only <prefix>; a full load reads every file.\n');
    process.exit(2);
  }

  if (!isLoopback(url)) {
    process.stderr.write(`xerj-load: REFUSING — ${url} is not loopback. This tool is dev-only and never leaves the box.\n`);
    process.exit(2);
  }

  const cachePath = resolveStatePath(ROOT, 'doc-search-index.jsonl');
  if (!existsSync(cachePath)) {
    process.stderr.write(`xerj-load: REFUSING — no doc-search cache at ${cachePath}.\n  Run \`node tools/doc-search.mjs "<anything>"\` once to build it; this tool never embeds.\n`);
    if (asJson)
      process.stdout.write(
        `${JSON.stringify(verdictOf({ status: 'NOT_RUN', counts: { files: 0, loaded: 0, skipped: 0, docs: 0, skips: {} }, reason: 'no doc-search cache — nothing to load' }), null, 1)}\n`
      );
    process.exit(2);
  }

  /* ONE GENERATION PER LOAD — `index` is the NAME readers use, and after this run it is an alias.
     ⚠️ MEASURED 2026-10-11. Writing the same deterministic ids into ONE index every hour looked
     idempotent and was not: the engine's HNSW graph appends a vector on every overwrite and never
     reclaims the old one, then rewrites the whole graph file on every flush. After 4,643 bulk writes
     the index measured 9.7 GB on disk (3.3 GB graph for 62k documents — 53 KB per 4 KB vector), the
     server 11.3 GB RSS, searches 13–22 s, and the engine's memory breaker refused every further write.
     So a load builds a FRESH index named `<index>-<UTC stamp>`, fills it, and only then moves the
     alias to it in one request; the generation it replaced is deleted, which the engine honours on
     disk. A `--limit` probe loads into `<index>-probe`, which is deleted at the end and never
     promoted — a slice must not become what every reader sees. */
  const probe = limit > 0;
  let target = dry ? index : probe ? `${index}-probe` : generationName(index);
  if (only && !dry) {
    const held = await req(url, `/_alias/${index}`, 'GET');
    const serving = held.status === 200 ? servingGeneration(held.json) : null;
    if (!serving) {
      process.stderr.write(`xerj-load: REFUSING — --only writes into the generation serving ${index}, and none does (${held.status}). Run a full load first.\n`);
      if (asJson)
        process.stdout.write(
          `${JSON.stringify(verdictOf({ status: 'NOT_RUN', counts: { files: 0, loaded: 0, skipped: 0, docs: 0, skips: {} }, reason: `no generation serves ${index}` }), null, 1)}\n`
        );
      process.exit(2);
    }
    target = serving;
  }
  if (!dry && !only) {
    if (probe) await req(url, `/${target}`, 'DELETE');
    const made = await req(url, `/${target}`, 'PUT', JSON.stringify(mapping()));
    if (made.status >= 300) {
      process.stderr.write(`xerj-load: could not create ${target}: ${made.text.slice(0, 200)}\n`);
      process.exit(2);
    }
    process.stderr.write(`xerj-load: created ${target} with a ${VECTOR_DIMS}-dim cosine dense_vector mapping\n`);
  }

  const counts = { files: 0, loaded: 0, skipped: 0, docs: 0, repairedChunks: 0, tagged: 0, symbolDocs: 0, skips: {} };
  if (only) Object.assign(counts, { cleared: 0, gone: 0, removed: 0, goneRefused: false });
  const written = new Map();
  const gone = [];
  let inPrefix = 0;
  let pending = [];
  let win = [];
  let header = null;
  const deleteBody = async (body) => {
    const r = await req(url, `/${target}/_delete_by_query`, 'POST', body);
    if (r.status >= 300 || r.json?.failures?.length) throw new Error(`delete_by_query failed (${r.status}): ${r.text.slice(0, 200)}`);
    return Number(r.json?.deleted) || 0;
  };
  const flush = async () => {
    if (!pending.length || dry) {
      pending = [];
      return;
    }
    if (only) for (const d of pending) written.set(d.path, d.file_hash);
    const r = await req(url, '/_bulk', 'POST', bulkBody(target, pending), true);
    if (r.status >= 300 || (r.json && r.json.errors)) {
      const first = r.json?.items?.find((i) => i.index?.error)?.index?.error;
      throw new Error(`bulk failed (${r.status}): ${JSON.stringify(first || r.text.slice(0, 200))}`);
    }
    pending = [];
  };

  try {
    await fill();
  } catch (e) {
    /* A half-built generation is never promoted, so readers still have the previous one; delete it
       so it does not sit on disk, and let the error surface. If even that fails, the next successful
       promotion retires it by name (`isGeneration`). */
    if (!dry && !only) await req(url, `/${target}`, 'DELETE').catch(() => {});
    throw e;
  }

  /* THE CTAGS WINDOW. Entries wait in `win` until one ctags child answers for all of them
     (`ctagsScopesMany`), and then `drain` plans them in cache order, as the per-file loop did.
     Under `--limit` a window never holds more entries than the limit still allows, so the run
     reads, counts and loads the same entries as before. */
  async function drain() {
    const items = win;
    win = [];
    const many = ctagsScopesMany(items.filter((i) => i.rawText != null && !JS_EXT.test(i.entry.file)).map((i) => ({ file: i.entry.file, abs: i.abs })));
    for (const { entry, abs, rawText, body } of items) {
      counts.files += 1;
      const scopes = rawText == null ? null : JS_EXT.test(entry.file) ? jsScopes(rawText) : (many.get(abs) ?? null);
      if (scopes?.length) counts.tagged += 1;
      const plan = planFile(entry, body, VECTOR_DIMS, chunk, rawText, scopes);
      if (!plan.ok) {
        counts.skipped += 1;
        counts.skips[plan.reason] = (counts.skips[plan.reason] || 0) + 1;
        continue;
      }
      counts.loaded += 1;
      counts.docs += plan.docs.length;
      counts.symbolDocs += plan.docs.filter((d) => d.symbols).length;
      counts.repairedChunks += plan.repaired;
      for (const d of plan.docs) {
        pending.push(d);
        if (pending.length >= batch) await flush();
      }
    }
  }

  async function fill() {
    for await (const line of readLines(cachePath)) {
      const t = line.trim();
      if (!t) continue;
      let entry;
      try {
        entry = JSON.parse(t);
      } catch {
        continue;
      }
      if (header === null && entry.model) {
        header = entry.model;
        /* THE MODEL IS PART OF THE CONTRACT. A cache written by a different embedder carries vectors
         from a different space; loading them under a 1024-dim bge-m3 mapping would produce a kNN
         ranking that means nothing and looks fine. */
        if (header !== CACHE_MODEL) {
          process.stderr.write(`xerj-load: REFUSING — cache model is ${header}, expected ${CACHE_MODEL}.\n`);
          process.exit(2);
        }
        continue;
      }
      if (!entry.file) continue;
      if (only) {
        const a = entry.file.startsWith(EXT_PREFIX) ? extAbs().get(entry.file) : join(ROOT, entry.file);
        if (matchesPrefix(entry.file, only)) {
          inPrefix += 1;
          if (a && !existsSync(a)) {
            gone.push(entry.file);
            continue;
          }
        }
        let m = Number.NaN;
        try {
          m = a ? statSync(a).mtimeMs : Number.NaN;
        } catch {
          m = Number.NaN;
        }
        if (!inFastLane(entry.file, only, m, nowMs, newerMin)) continue;
      }
      /* EXTERNAL DOCS ARE IN SCOPE, and that is a fairness requirement rather than a convenience.
       doc-search ranks over repo AND external roots (today's own Rule 0 answer came from
       `ext:memory/...`), so an index holding only the repo would lose those hits and the benchmark
       would read as "hybrid is worse" when the real difference is a smaller corpus. The roots are
       vendor SDK source and the memory dir, each declaring its own source extensions — no
       recording, no capture — and every path still passes the FORBIDDEN assertion below. */
      let body = null;
      let rawText = null;
      const abs = entry.file.startsWith(EXT_PREFIX) ? extAbs().get(entry.file) : join(ROOT, entry.file);
      if (abs && existsSync(abs)) {
        try {
          rawText = readFileSync(abs, 'utf8');
          body = readDoc(entry.file, rawText);
        } catch {
          body = null;
          rawText = null;
        }
      }
      win.push({ entry, abs, rawText, body });
      if (win.length >= (limit ? Math.min(CTAGS_WINDOW, limit - counts.loaded) : CTAGS_WINDOW)) {
        await drain();
        if (limit && counts.loaded >= limit) break;
      }
    }
    await drain();
    await flush();
    if (only && written.size) {
      await req(url, `/${target}/_refresh`, 'POST');
      const pairs = [...written];
      for (let i = 0; i < pairs.length; i += 200) counts.cleared += await deleteBody(staleDocsBody(pairs.slice(i, i + 200)));
    }
    if (only && gone.length) {
      counts.gone = gone.length;
      if (!goneSweepAllowed(gone.length, inPrefix) || dry) counts.goneRefused = !dry;
      else for (let i = 0; i < gone.length; i += 500) counts.removed += await deleteBody(deleteByPathsBody(gone.slice(i, i + 500)));
    }
  }

  /* EXAMINED-NOTHING REFUSAL. A run that loaded no document is not a clean load; it means the cache,
     the corpus or the staleness rule stopped matching. Reporting PASS over 0 is the failure shape
     this repo refuses, so it is a FAIL with the skip histogram as the evidence. */
  const nothing = counts.docs === 0;
  /* In the fast lane an empty window is the common case — no board post changed — and it is not a
     broken cache: nothing in scope was eligible, so the rule does not bind. A window that HELD files
     and loaded none of them is still the failure above. */
  const quiet = only && counts.files === 0;
  const status = quiet ? 'NOT_APPLICABLE' : nothing ? 'FAIL' : 'PASS';
  const reason = quiet
    ? `no file under ${only} changed in the last ${newerMin || '∞'} min`
    : nothing
      ? `loaded 0 documents from ${counts.files} cache entries — skips: ${JSON.stringify(counts.skips)}`
      : null;

  /* PROMOTE OR DISCARD. Readers move only to a generation that loaded something; a load of zero or a
     probe is deleted and the alias stays where it was. */
  let generation = null;
  if (only && !dry) {
    if (!nothing) await req(url, `/${target}/_refresh`, 'POST');
    generation = { index: target, promoted: false, upserted: counts.docs };
  } else if (!dry) {
    if (nothing || probe) {
      await req(url, `/${target}`, 'DELETE');
      generation = { index: target, promoted: false, deleted: true };
    } else {
      generation = { index: target, promoted: true, ...(await promote(url, index, target)) };
    }
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify(verdictOf({ status, counts, reason, generation }), null, 1)}\n`);
  } else {
    process.stdout.write(`xerj-load · ${dry ? 'DRY RUN · ' : ''}index ${index}\n`);
    process.stdout.write(`  cache entries (files)      : ${counts.files}\n`);
    process.stdout.write(`  loaded (file / chunk docs) : ${counts.loaded} / ${counts.docs}\n`);
    process.stdout.write(`  skipped                    : ${counts.skipped}\n`);
    process.stdout.write(`  chunks with a split pair repaired : ${counts.repairedChunks}\n`);
    process.stdout.write(`  files / chunks naming a symbol : ${counts.tagged} / ${counts.symbolDocs}\n`);
    for (const [k, n] of Object.entries(counts.skips).sort((a, b) => b[1] - a[1])) process.stdout.write(`    ${k.padEnd(16)} ${n}\n`);
    if (only && dry) process.stdout.write(`  fast lane (dry): ${counts.files} file(s) in the window · ${counts.gone} gone file(s) of ${inPrefix} under ${only}\n`);
    if (only && generation) {
      process.stdout.write(`  fast lane: ${counts.docs} doc(s) under ${only} upserted into ${generation.index}\n`);
      process.stdout.write(`  fast lane: ${counts.cleared} stale doc(s) cleared after the write · ${counts.removed} doc(s) of ${counts.gone} gone file(s) removed\n`);
      if (counts.goneRefused) process.stdout.write(`  ✕ REFUSING the gone-file sweep: ${counts.gone} of ${inPrefix} files under ${only} read as gone — a wrong root, not a deletion\n`);
    } else if (generation?.promoted)
      process.stdout.write(`  generation ${generation.index} now serves ${index} · replaced ${generation.replaced.join(', ') || 'nothing'} · retired ${generation.retired.length}\n`);
    else if (generation) process.stdout.write(`  ${probe ? 'probe' : 'empty generation'} ${generation.index} deleted · ${index} untouched\n`);
    if (quiet) process.stdout.write(`  · ${reason}\n`);
    else if (nothing) process.stdout.write('  ✕ loaded NOTHING — see the skip histogram above\n');
  }
  process.exit(nothing && !quiet ? 1 : 0);
}

/**
 * Move `alias` to `next` in one request and retire what it pointed at.
 *
 * Three states are possible on entry, and the first run after this change meets the second:
 *   - `alias` is an alias over one or more generations → swap, then delete those generations;
 *   - `alias` is a REAL index wearing that name (every load before 2026-10-11) → an alias cannot
 *     share a name with an index, so the real one is deleted first; readers see no index for the
 *     moment between that delete and the swap, once, and the one-shot unit retries on failure;
 *   - nothing holds the name → add the alias.
 * Afterwards every other `<alias>-<stamp>` index is deleted too: an orphan of an aborted run.
 */
export async function promote(url, alias, next) {
  const held = await req(url, `/_alias/${alias}`, 'GET');
  const olds = held.json && typeof held.json === 'object' && !Array.isArray(held.json) ? Object.keys(held.json).filter((k) => k !== next) : [];
  const replaced = [...olds];
  if (olds.length === 0) {
    const real = await req(url, `/${alias}`, 'GET');
    if (real.status === 200) {
      const gone = await req(url, `/${alias}`, 'DELETE');
      if (gone.status >= 300) throw new Error(`could not delete the legacy index ${alias} (${gone.status}): ${gone.text.slice(0, 200)}`);
      replaced.push(alias);
    }
  }
  const sw = await req(url, '/_aliases', 'POST', JSON.stringify(swapActions(alias, olds, next)));
  if (sw.status >= 300) throw new Error(`alias swap failed (${sw.status}): ${sw.text.slice(0, 200)}`);
  const cat = await req(url, '/_cat/indices?h=index&format=json', 'GET');
  const names = Array.isArray(cat.json) ? cat.json.map((r) => r.index).filter((n) => typeof n === 'string') : [];
  const retired = [];
  for (const n of names) {
    if (n === next || !(olds.includes(n) || isGeneration(n, alias))) continue;
    const d = await req(url, `/${n}`, 'DELETE');
    if (d.status < 300) retired.push(n);
  }
  return { replaced, retired };
}

if (isCliEntry(import.meta.url)) {
  main().catch((e) => {
    process.stderr.write(`xerj-load: ${e.message}\n`);
    process.exit(2);
  });
}
