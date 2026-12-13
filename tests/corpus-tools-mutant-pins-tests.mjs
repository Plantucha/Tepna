// Tepna — tests/corpus-tools-mutant-pins-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* Pins for the survivors of Tern batch 3 (board #10868, thread 7 #10869) in five corpus tools:
   `fold-generation`, `corpus-scope-core`, `regen-goldens-core`, `pat-matchrate-strict`,
   `trio-fold-validity`. One leg per survivor, each over the input the report named. A plant of the
   mutant on the one line must red the leg named in its message. */
import { digestOf, eraReason, oidDelta, repoRelative, trackedFiles } from '../tools/fold-generation.mjs';
import { classifyRoot, dedupeByIdentity, dedupeRoots, digestNights, parseRoots, snapshotNights } from '../tools/corpus-scope-core.mjs';
import { diff, merge, ownedListing } from '../tools/regen-goldens-core.mjs';
import { axisOpts, median, quantile, rPeakTimesOnAxis, rawLags, strictMatchRate } from '../tools/pat-matchrate-strict.mjs';
import { runsSidecarPath } from '../tools/trio-fold-validity.mjs';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE_T = dirname(fileURLToPath(import.meta.url));

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};
const same = (got, want, what) => ok(JSON.stringify(got) === JSON.stringify(want), `${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

/* ── fold-generation ── */
same(trackedFiles('x', { cwd: '/tmp' }), null, 'fold-generation:75 an unlistable tree is null, never an empty corpus');
same(
  digestOf(null, () => Buffer.alloc(0)),
  null,
  'fold-generation:84 an absent file set digests to null, never to an empty string'
);
same(repoRelative('/srv/elsewhere', { cwd: '/home/x/repo' }), null, 'fold-generation:98 a corpus outside the checkout has no repo-relative root');
{
  let got = 'threw';
  try {
    got = eraReason(null, null);
  } catch {}
  same(got, null, 'fold-generation:559 an unmeasured disagreement census does not crash the verdict');
}
same(
  oidDelta(
    new Map([
      ['a', '1'],
      ['b', '2']
    ]),
    new Map([
      ['a', '1'],
      ['b', '9']
    ])
  ).moved,
  1,
  'fold-generation:672 a CHANGED input file counts as moved'
);

/* ── corpus-scope-core ── */
same(classifyRoot('…').why, 'elided', 'corpus-scope-core:57 a placeholder root reads elided, not not-absolute');
same(classifyRoot('box1:/srv/x').why, 'remote', 'corpus-scope-core:58 a host name with a digit is remote');
same(classifyRoot('a.b-c:/srv/x').why, 'remote', 'corpus-scope-core:58 a host name with a dot and a dash is remote');
same(parseRoots('a cell | `/srv/prose` | note\n| `~/kept` | note |').length, 1, 'corpus-scope-core:68 a backticked path outside the first cell is no root');
{
  const rows = dedupeRoots(
    [
      { root: '/a', count: 2 },
      { root: '/a/b', count: 1 }
    ],
    (r) => r
  );
  same(
    rows.map((r) => [r.counted, r.why ?? null]),
    [
      [true, null],
      [false, 'nested-in /a']
    ],
    'corpus-scope-core:107 a nested root is reported and not summed'
  );
}
same(digestNights(['a', 'b']), digestNights(['b', 'a']), 'corpus-scope-core:178 the night digest does not depend on the order given');
{
  const r = dedupeByIdentity([
    { p: '/t1/a.txt', size: 10 },
    { p: '/t2/a.txt', size: 99 }
  ]);
  same([r.kept.length, r.conflicts], [2, ['a.txt']], 'corpus-scope-core:685 one basename at two sizes keeps both and names the conflict');
}
same(snapshotNights('/no/such/dir/for/a/snapshot').ok, false, 'corpus-scope-core:235 an unreadable root is not a measured empty population');

/* ── regen-goldens-core ── */
same(
  merge({ kernel: 'NEW', rate: 2 }, { kernel: 'COMMITTED', rate: 1 }),
  { kernel: 'COMMITTED', rate: 2 },
  'regen-goldens-core:92 a volatile key keeps the committed value, a measured key takes the fresh one'
);
{
  const out = [];
  diff({ a: 1.0000001 }, { a: 1 }, '', out);
  same(out, ['a: 1 → 1.0000001'], 'regen-goldens-core:106 a 1e-7 move is reported, so the threshold stays tight');
  const quiet = [];
  diff({ a: 1 + 1e-12 }, { a: 1 }, '', quiet);
  same(quiet, [], 'regen-goldens-core:106 a 1e-12 move is below the threshold and is not reported');
}
same(ownedListing([{ name: '../../etc/passwd' }], '/r/uploads', '/r'), null, 'regen-goldens-core:64 a fixture name that leaves the repo refuses the listing');

/* ── pat-matchrate-strict ── */
same(median([1, 2]), 1.5, 'pat-matchrate-strict:105 an even-length median is the mean of the middle pair');
same(quantile([0, 10], 0.9), 9, 'pat-matchrate-strict:113 a quantile between two samples interpolates');
{
  const rec = { t0Ms: 0, fs: 100, devMsAt: (p) => p * 20 };
  same(Array.from(rPeakTimesOnAxis(rec, [1, 2])), [20, 40], 'pat-matchrate-strict:223 no opts takes the counter axis (device ms), not the linear one');
  same(Array.from(rPeakTimesOnAxis(rec, [1, 2], axisOpts('linear'))), [10, 20], 'pat-matchrate-strict:223 an explicit linear axis still reads the index clock');
}
{
  let err = null;
  try {
    axisOpts('bogus');
  } catch (e) {
    err = String(e.message);
  }
  ok(err && /never bogus/.test(err), 'pat-matchrate-strict:216 an unknown axis name throws');
}
same(rawLags([1000], [2500]).length, 0, 'pat-matchrate-strict:672 a lag past the physiological ceiling is not a match');
{
  const BLOCK = 5 * 60000;
  const lags = [
    { t: 0, lag: 100 },
    { t: 1000, lag: 100 },
    { t: BLOCK, lag: 200 },
    { t: BLOCK + 1000, lag: 200 }
  ];
  same(strictMatchRate(lags, 4).matchRate, 0, 'pat-matchrate-strict:726 each block is judged against the OTHER blocks, so two disagreeing blocks match nothing');
}

/* ── trio-fold-validity ── */
same(runsSidecarPath('/n/x_ecg.txt', 'ecg'), null, 'trio-fold-validity:31 a lowercase stream name gets no guessed path');
same(runsSidecarPath('/n/x_PPG.txt.bak', 'PPG'), null, 'trio-fold-validity:33 a path that does not END in the tail gets no guessed path');

/* ── nsrr-fetch.sh (Shrike report 807 S1, S2) ──
   A stub client stands in for the network. Each case runs the real script over a two-id cohort in a
   temporary tree with one stream. A minimal EDF declares one signal, one record and two samples, so a
   complete file is 516 bytes. */
{
  const edf = (bytes) => {
    const b = Buffer.alloc(516, 0x20);
    b.write('1', 236);
    b.write('1', 252);
    b.write('2', 256 + 216);
    return b.subarray(0, bytes);
  };
  const runFetch = (mode) => {
    const dir = mkdtempSync(join(tmpdir(), 'nsrr-fetch-'));
    try {
      const ids = join(dir, 'ids');
      mkdirSync(ids);
      for (const id of ['a', 'b']) writeFileSync(join(ids, id + '-nsrr.xml'), '');
      writeFileSync(join(dir, 'tok'), 't\n');
      writeFileSync(join(dir, 'ok.edf'), edf(516));
      writeFileSync(join(dir, 'short.edf'), edf(300));
      // The stub writes a complete EDF for id a. For id b it follows `mode`: complete, nothing, or a
      // truncated file and then a kill of its worker, as a careless pkill would leave it.
      const stub = join(dir, 'nsrr');
      writeFileSync(
        stub,
        [
          '#!/usr/bin/env bash',
          'p=$2; mkdir -p "$(dirname "$p")"',
          'case "$p" in',
          `  */a.edf) cp "${dir}/ok.edf" "$p" ;;`,
          `  */b.edf) case "${mode}" in ok) cp "${dir}/ok.edf" "$p" ;; noop) : ;; killed) cp "${dir}/short.edf" "$p"; kill -9 $PPID ;; esac ;;`,
          'esac'
        ].join('\n') + '\n'
      );
      chmodSync(stub, 0o755);
      const dest = join(dir, 'dest');
      const r = spawnSync('bash', [join(HERE_T, '..', 'tools', 'nsrr-fetch.sh')], {
        env: { PATH: process.env.PATH, HOME: dir, N: '1', DEST: dest, IDSRC: ids, NSRR: stub, TOKEN_FILE: join(dir, 'tok') },
        encoding: 'utf8',
        timeout: 60000
      });
      let log = '';
      try {
        log = readFileSync(join(dest, 'shard.log'), 'utf8');
      } catch {}
      return { status: r.status, out: r.stdout || '', log };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const good = runFetch('ok');
  ok(
    good.status === 0 && /complete=2\/2/.test(good.log) && /^EXIT=0$/m.test(good.out),
    `nsrr-fetch: a complete cohort exits 0 and says complete=2/2 — got status ${good.status}, out ${JSON.stringify(good.out)}`
  );
  const noop = runFetch('noop');
  ok(noop.status === 1 && /^EXIT=1$/m.test(noop.log) && /1 of 2/.test(noop.out), `nsrr-fetch 807 S2: a no-op fetch exits 1, not 0 — got status ${noop.status}, out ${JSON.stringify(noop.out)}`);
  const killed = runFetch('killed');
  ok(
    killed.status === 1 && /files=2 complete=1\/2/.test(killed.log) && /^EXIT=1$/m.test(killed.log),
    `nsrr-fetch 807 S1: a truncated file left by a killed worker reads as 1 of 2 complete — got status ${killed.status}, log ${JSON.stringify(killed.log)}`
  );
}

if (fails.length) {
  console.error(`corpus-tools-mutant-pins: ${fails.length} FAILED of ${pass + fails.length}`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`corpus-tools-mutant-pins: ✓ ${pass} assertions`);
