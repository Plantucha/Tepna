// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Which apps a change can move. A runtime file that no page of the list names moves all ten.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { APPS, NAMES } from './apps.mjs';

const REPO = path.resolve(import.meta.dirname, '../..');
const { scanRefs } = createRequire(import.meta.url)('../../tools/build-core.js');
const HOME = 'tests/page-export/';
const JOB = '.github/workflows/browser-gates.yml';
/* Folders whose files never go into a page. A new folder is not in this list, so it moves all ten apps. */
const APART =
  /^(briefs|audits|changes|docs|docs-archive|handoffs|how-to-collect|licensing|papers|pre-statements|experiments|capture-host|provenance|uploads|analysis|analysis-src|codeql|\.github|\.claude)\//;
/* The build of an app reads one HTML file, its own `.src.html`, and that file is in the list of the app. The other kinds here are no part of a page. */
const NEVER = /\.(html|md|cff|txt|py|sh)$|^\.[\w-]+$|^\.mergify\.yml$/;

/** The tools that this test and the build of a page load, by their import lines. */
function toolsInUse() {
  const seen = new Set(),
    todo = [
      'tools/build.mjs',
      ...fs.readdirSync(path.join(REPO, HOME, 'inputs')).map((f) => HOME + 'inputs/' + f),
      HOME + 'run.mjs',
      HOME + 'page.mjs',
      HOME + 'affected.mjs',
      HOME + 'selftest.mjs'
    ].filter((f) => /\.m?js$/.test(f));
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || !fs.existsSync(path.join(REPO, f))) continue;
    seen.add(f);
    const s = fs.readFileSync(path.join(REPO, f), 'utf8');
    for (const m of s.matchAll(/(?:from|import|require\)?|\))\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1])));
    for (const m of s.matchAll(/['"]([\w.-]+\.m?js)['"]/g)) for (const d of ['tools/', '']) if (fs.existsSync(path.join(REPO, d + m[1]))) todo.push(d + m[1]);
  }
  return seen;
}
/** The files of each page: the page source, and each file that it names. */
export function filesOf() {
  return new Map(
    NAMES.map((a) => {
      const src = APPS[a].page + '.src.html',
        refs = scanRefs(fs.readFileSync(path.join(REPO, src), 'utf8'));
      return [a, new Set([src, ...refs.styles, ...refs.scripts])];
    })
  );
}
/** The apps of a list of changed files, each with the first file that moves it. */
export function affected(changed, { pages = filesOf(), tools = toolsInUse() } = {}) {
  const why = new Map(),
    all = (f) => NAMES.forEach((a) => why.has(a) || why.set(a, f));
  for (const f of changed) {
    const own = NAMES.filter((a) => pages.get(a).has(f));
    if (own.length) for (const a of own) why.has(a) || why.set(a, f);
    else if (f.startsWith(HOME) || f === JOB) all(f);
    else if (/^(tools|codegen)\//.test(f)) tools.has(f) && all(f);
    else if (APART.test(f) || f.startsWith('tests/')) continue;
    else if (NEVER.test(f)) continue;
    else all(f);
  }
  return NAMES.filter((a) => why.has(a)).map((app) => ({ app, why: why.get(app) }));
}
