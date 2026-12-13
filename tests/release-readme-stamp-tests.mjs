// Tepna — tests/release-readme-stamp-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The README sync stamp is written by the release cut (`tools/release.mjs`, readmeAudit row
   'sync stamp'). A person moved it by hand until 2026-12-12, and it read 2026-11-18 while 1,560
   commits landed after it. These plants hold the cut's behaviour: it rewrites the stamp to the
   commit it was cut from, it leaves the stamp alone without a commit, and the reader matches the
   writer's own output. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readmeAudit, stampCitation, syncStamp, SYNC_STAMP_RE } from '../tools/release.mjs';

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};

const ctx = (head) => ({
  from: '1.0.0',
  to: '1.1.0',
  date: '2026-12-12',
  fromDate: '2026-12-01',
  commits: 3,
  head,
  pendingSplit: { n: 1, minor: 1, patch: 0, major: 0, level: 'minor' },
  typeCounts: [['added', 1]],
  assertions: null,
  groups: null,
  pyTests: null
});
const page = 'intro\n' + syncStamp('43082c083', '2026-11-18') + '\nbody\n';
const stampRow = (rows) => rows.find((r) => r.what === 'sync stamp');

// 1 · the reader matches the writer's output, so the cut can find what it wrote last time
const m = page.match(SYNC_STAMP_RE);
ok(m && m[1] === '43082c083' && m[2] === '2026-11-18', 'SYNC_STAMP_RE reads the commit and the date that syncStamp wrote');

// 2 · the cut rewrites the stamp to its own HEAD and date, and changes nothing else
const r = stampRow(readmeAudit(page, ctx('d88658b28')));
ok(r && r.readme === '43082c083 2026-11-18', 'the row reports the stamp the page carries now');
ok(r && r.now === 'behind HEAD d88658b28', 'the row names the HEAD the stamp is behind');
const out = r && r.apply ? r.apply(page) : page;
ok(out === 'intro\n' + syncStamp('d88658b28', '2026-12-12') + '\nbody\n', 'apply() writes the new stamp in place and leaves the rest of the page alone');
ok((out.match(/readme-synced:/g) || []).length === 1, 'apply() leaves exactly one stamp');

// 3 · no commit (git absent): the row writes nothing, so the stamp is never blanked or faked
const r0 = stampRow(readmeAudit(page, ctx(null)));
ok(r0 && r0.apply === null && r0.cut === null, 'a null head leaves the stamp untouched');

// 4 · a page without the marker reports it missing and writes nothing
const rm = stampRow(readmeAudit('no stamp here\n', ctx('d88658b28')));
ok(rm && rm.readme === '(marker missing)' && rm.apply === null, 'a missing marker is reported, never invented');

// 5 · the real README carries a stamp the cut can read (else the cut would silently skip it)
const readme = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
ok(SYNC_STAMP_RE.test(readme), 'README.md carries a sync stamp in the form the cut reads');

// 6 · the cut stamps the version and the release day into the citation file, and nothing else
const cff = 'cff-version: 1.2.0\ntitle: "X"\nversion: 1.0.0\ndate-released: "2026-06-18"\nlicense: Apache-2.0\n';
ok(
  stampCitation(cff, '1.1.0', '2026-12-12') === 'cff-version: 1.2.0\ntitle: "X"\nversion: 1.1.0\ndate-released: "2026-12-12"\nlicense: Apache-2.0\n',
  'stampCitation writes the version and the release day in place and leaves cff-version alone'
);
ok(stampCitation('version: 1.0.0\n', '1.1.0', '2026-12-12') === 'version: 1.1.0\n', 'a file without date-released gets no such field');
ok(stampCitation(cff, '1.0.0', '2026-06-18') === cff, 'equal values leave the file byte-equal');
ok(stampCitation('date-released: 2026-06-18\n', '1.1.0', '2026-12-12') === 'date-released: "2026-12-12"\n', 'an unquoted day is read and written quoted');

// 7 · the real citation file carries both fields in the form the cut reads (else the cut would skip one)
const realCff = stampCitation(readFileSync(fileURLToPath(new URL('../CITATION.cff', import.meta.url)), 'utf8'), '0.0.1', '1999-01-01');
ok(realCff.includes('\nversion: 0.0.1\n') && realCff.includes('\ndate-released: "1999-01-01"\n'), 'CITATION.cff carries a version and a release day the cut can stamp');

if (fails.length) {
  console.error(`release-readme-stamp: ${fails.length} FAILED, ${pass} passed`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`release-readme-stamp: ${pass} passed`);
