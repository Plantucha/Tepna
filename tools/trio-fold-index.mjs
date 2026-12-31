#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* trio-fold-index.mjs — what the repo still knows about the trio folds after they left git.
 *
 * The folds live on the local NAS only (owner ruling 2026-11-29, TRIO-OUT-OF-GIT-2026-11-28). Three
 * judges listed them with `git ls-files`: `fold-generation`, `trio-eligible-nights` and the
 * TABLE-PROVENANCE gate. This module gives those judges the same three facts from one committed file,
 * `analysis/trio-nas-manifest.json`, which `trio-to-nas.mjs` writes:
 *   the path of each fold file, its SHA-256 and git blob id, and the text of each night's stamp.
 * A digest over `path\0sha12(bytes)` needs no more than that, so each published identity re-resolves to
 * the same value with the folds or without them.
 *
 * A STAMP CANNOT DRIFT FROM ITS HASH. The index holds the stamp text and the SHA-256 of the stamp file,
 * and a text that does not give that hash stops the read.
 *
 * THIS MODULE IMPORTS NO WRITER AND STARTS NO PROCESS. A caller that wants the index of another commit
 * passes the text to `parseFoldIndex`.
 *
 *   node tools/trio-fold-index.mjs --selftest
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

export const INDEX_REL = 'analysis/trio-nas-manifest.json';
export const TRIO_REL = 'uploads/trio';
const STAMP = '.trio-stamp';
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

/** The index in one manifest text. → null for a manifest that never held stamps. Throws when it cannot answer for each stamp that it lists. */
export function parseFoldIndex(text) {
  const doc = JSON.parse(text);
  if (!Array.isArray(doc.files) || !doc.files.length) throw new Error(`${INDEX_REL} lists no file`);
  if (!doc.stamps) return null; // a manifest from before the folds left git; it lists files and no stamp
  const files = new Map();
  for (const f of doc.files) files.set(`${TRIO_REL}/${f.path}`, { sha256: f.sha256, blob: f.blob ?? null });
  const stamps = new Map();
  for (const [night, body] of Object.entries(doc.stamps)) stamps.set(`${TRIO_REL}/${night}/${STAMP}`, body);
  for (const [path, held] of files) {
    if (!path.endsWith(`/${STAMP}`)) continue;
    if (!stamps.has(path)) throw new Error(`${INDEX_REL} lists ${path} and holds no text for it`);
    if (sha256(stamps.get(path)) !== held.sha256) throw new Error(`${INDEX_REL}: the text of ${path} does not give its SHA-256`);
  }
  for (const path of stamps.keys()) if (!files.has(path)) throw new Error(`${INDEX_REL} holds a text for ${path} and does not list it`);
  return {
    paths: [...files.keys()].sort(),
    sha256Of: (path) => files.get(path)?.sha256 ?? null,
    blobOf: (path) => files.get(path)?.blob ?? null,
    stampText: (path) => stamps.get(path) ?? null
  };
}

/** The index of one checkout. → null when the checkout holds none; throws on a bad one. */
export function readFoldIndex(root) {
  const p = join(root, INDEX_REL);
  return existsSync(p) ? parseFoldIndex(readFileSync(p, 'utf8')) : null;
}

function selftest() {
  let pass = 0;
  let fail = 0;
  const ok = (cond, label) => {
    if (cond) pass++;
    else {
      fail++;
      console.log(`  ✗ ${label}`);
    }
  };
  const throws = (doc, want) => {
    try {
      parseFoldIndex(JSON.stringify(doc));
      return false;
    } catch (err) {
      return want.test(err.message);
    }
  };
  const body = '{"codeDigest":"aa"}\n';
  const files = [
    { path: '2026-06-12/.trio-stamp', sha256: sha256(body), blob: 'b1' },
    { path: '2026-06-12/ECGDex_2026-06-12.node-export.json', sha256: sha256('x'), blob: 'b2' }
  ];
  const good = parseFoldIndex(JSON.stringify({ files, stamps: { '2026-06-12': body } }));
  ok(good.paths.length === 2 && good.paths[0] === 'uploads/trio/2026-06-12/.trio-stamp', 'the paths are those of the checkout, sorted');
  ok(good.sha256Of('uploads/trio/2026-06-12/ECGDex_2026-06-12.node-export.json') === sha256('x'), 'a listed file gives its SHA-256');
  ok(good.blobOf(good.paths[1]) === 'b2' && good.stampText(good.paths[0]) === body, 'a listed file gives its blob, and a stamp its text');
  ok(good.sha256Of('uploads/trio/none') === null && good.blobOf('uploads/trio/none') === null, 'a file that is not listed gives null');
  ok(throws({ files, stamps: {} }, /holds no text/), 'a listed stamp with no text stops the read');
  ok(throws({ files, stamps: { '2026-06-12': body + ' ' } }, /does not give its SHA-256/), 'a changed stamp text stops the read');
  ok(throws({ files, stamps: { '2026-06-12': body, '2026-06-13': body } }, /does not list it/), 'a stamp text with no file stops the read');
  ok(parseFoldIndex(JSON.stringify({ files })) === null, 'a manifest from before the stamps is not an index');
  ok(throws({ files: [] }, /lists no file/), 'an empty index stops the read');
  ok(readFoldIndex('/nonexistent') === null, 'a checkout with no index gives null');
  console.log(`trio-fold-index selftest: ${pass} passed, ${fail} failed`);
  return fail ? 1 : 0;
}

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(process.argv.slice(2), { valued: [], boolean: ['--selftest'] }, { tool: 'tools/trio-fold-index.mjs' });
  process.exitCode = selftest();
}
