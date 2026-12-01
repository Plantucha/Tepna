// SPDX-FileCopyrightText: Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ── THE RUN RECORD OF A KILLED FOLD ─────────────────────────────────────────────────────────────
 * `tools/trio-batch.mjs` writes the per-night `.trio-stamp` as each night lands, and the RUN record —
 * `provenance/trio-fold.json`: the file set it read, the volumes it read them from, the code digest it
 * ran under — in ONE statement at the end of the dispatch. Measured (board #10489): the first on-box
 * fold was SIGTERMed at the unit's 3 h `TimeoutStartSec` with 37 of 57 nights folded, and the ledger
 * recorded nothing about that run at all.
 *
 * The fold's night loop runs at module evaluation, so nothing in the dispatch is callable from here
 * (see the note in `trio-fold-validity-tests.mjs`). This leg therefore does the only honest thing: it
 * SPAWNS a real multi-night fold over a synthetic corpus and SIGTERMs it between nights, exactly where
 * the cap kill landed, then reads what is on disk.
 *
 * WHAT IT DOES NOT CLAIM. The synthetic streams are two-sample stubs, so the nights do not land all
 * three node-exports — this measures the RUN RECORD and the reached/unreached arithmetic, never the
 * DSPs. The pure rules behind the flush (`signalStop`, `onceOnly`) are pinned in
 * `node tools/trio-batch.mjs --selftest`. */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const fails = [];
const ok = (name, cond, detail) => {
  if (cond) pass++;
  else fails.push(`${name}${detail ? ` — ${detail}` : ''}`);
};

/* A NIGHT THE FOLD'S OWN GATE ADMITS: an O2Ring anchor plus a concurrent H10 ECG and Verity PPG, all
   23:00 → 03:00 (inside the default 21–9 nocturnal band, 4 h of three-way overlap against the 3 h
   floor). The planner takes `t0` from the 14-digit filename stamp and `tEnd` from the tail stamp, so
   two rows per stream are enough to be admitted — and a stream of two samples is why no night here
   lands a full trio. `slowRows` makes ONE night expensive to parse, which is what gives the kill below
   a window that does not depend on a sleep. */
const pad = (n) => String(n).padStart(2, '0');
function writeNight(root, day, slowRows) {
  const dir = join(root, `2026-01-${pad(day)}`);
  mkdirSync(dir, { recursive: true });
  const stamp = `202601${pad(day)}230000`;
  const next = pad(day + 1);
  writeFileSync(join(dir, `O2Ring S 2100_${stamp}.csv`), ['Time,Oxygen Level,Pulse Rate,Motion', `23:00:00 ${pad(day)}/01/2026,97,60,0`, `03:00:00 ${next}/01/2026,96,61,1`].join('\n') + '\n');
  writeFileSync(
    join(dir, `Polar_H10_AA11BB22_202601${pad(day)}_230000_ECG.txt`),
    ['Phone timestamp;sensor timestamp [ns];ecg [uV]', `2026-01-${pad(day)}T23:00:00.000;1000;10`, `2026-01-${next}T03:00:00.000;2000;12`].join('\n') + '\n'
  );
  const ppg = ['Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient'];
  const n = slowRows || 0;
  for (let i = 0; i < n; i++) {
    const ms = i * 18;
    const h = 23 + Math.floor(ms / 3600e3);
    const t = new Date(Date.UTC(2026, 0, day, h % 24, Math.floor(ms / 60e3) % 60, Math.floor(ms / 1000) % 60, ms % 1000));
    ppg.push(`${t.toISOString().slice(0, 23)};${i * 18000000};${100 + (i % 7)};100;100;5`);
  }
  if (!n) {
    ppg.push(`2026-01-${pad(day)}T23:00:00.000;1000;100;100;100;5`);
    ppg.push(`2026-01-${next}T03:00:00.000;2000;101;101;101;5`);
  } else ppg.push(`2026-01-${next}T03:00:00.000;${n * 18000000};101;101;101;5`);
  writeFileSync(join(dir, `Polar_Sense_CC33DD44_202601${pad(day)}_230000_PPG.txt`), ppg.join('\n') + '\n');
}

/* `killAt` is a LINE, never a timer: the parent prints `▸ <night>  [i/n]` as it dispatches each night,
   so the signal lands at a known point in the plan instead of at a guessed millisecond. */
function foldRun(src, out, { killAt, args = [] } = {}) {
  return new Promise((res) => {
    const kid = spawn(process.execPath, ['tools/trio-batch.mjs', '--src', src, '--out', out, '--jobs', '1', ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '',
      log = '',
      killed = false;
    kid.stdout.on('data', (d) => {
      buf += d;
      log += d;
      if (killAt && !killed && killAt.test(buf)) {
        killed = true;
        kid.kill('SIGTERM');
      }
    });
    kid.stderr.on('data', (d) => {
      log += d;
    });
    kid.on('close', (code, signal) => res({ code, signal, log, killed }));
  });
}
const ledgerOf = (out) => {
  try {
    return JSON.parse(readFileSync(join(out, 'trio-fold.json'), 'utf8'));
  } catch {
    return null;
  }
};
const reasons = (rec) => Object.fromEntries(rec.nights.map((n) => [n.key, n.notOkReason]));
/* The verdicts file holds BOTH verdicts: `run` is the admission gate, decided before any node ran, and
   `fold` is the outcome. A kill used to leave the first alone on disk, which reads as a run that went
   fine, so these legs read `fold` and never `run` for the outcome. */
const verdictsOf = (out) => {
  try {
    return JSON.parse(readFileSync(join(out, 'trio-batch-verdicts.json'), 'utf8'));
  } catch {
    return null;
  }
};

const tmp = mkdtempSync(join(tmpdir(), 'trio-flush-'));
try {
  /* Three nights at `--jobs 1`, the middle one carrying ~1 MB of PPG rows: the kill fires on night 2's
     dispatch line, which is the SECOND night the pool dispatches in either direction.
     ⚠️ WHICH night is unreached follows the DISPATCH ORDER, and that order is newest-first (the
     default since the box fold starved its newest nights — see `OLDEST_FIRST` in trio-batch.mjs). So
     the pool runs 01-03, then 01-02, and NIGHT 1 is the one nobody looks at. The order itself is
     asserted on the control run below, off the parent's own dispatch lines. */
  const src = join(tmp, 'src');
  for (const day of [1, 2, 3]) writeNight(src, day, day === 2 ? 60000 : 0);

  const out = join(tmp, 'out-killed');
  const killedRun = await foldRun(src, out, { killAt: /^▸ 2026-01-02\b/m });
  ok('the run was killed where the test aimed (night 2 dispatched)', killedRun.killed, killedRun.log.slice(-400));
  ok(
    '…and it DIED BY THE SIGNAL, so the unit journal still names what ended it',
    killedRun.signal === 'SIGTERM' || killedRun.code === 143,
    JSON.stringify({ code: killedRun.code, signal: killedRun.signal })
  );
  ok('the flush says so on stdout, with the count of nights it reached', /⊘ run stopped : the run was killed by SIGTERM/.test(killedRun.log), killedRun.log.slice(-400));

  const killedLedger = ledgerOf(out);
  ok('🔴 THE RUN RECORD EXISTS — a cap kill no longer loses the run it folded under', killedLedger != null && Array.isArray(killedLedger.folds), 'no trio-fold.json under the out tree');
  if (killedLedger) {
    const rec = killedLedger.folds[killedLedger.folds.length - 1];
    ok('one record, not two — the flush and the end of the dispatch cannot both write', killedLedger.folds.length === 1, `folds=${killedLedger.folds.length}`);
    ok('the record names the signal that ended the run', rec.stoppedBy === 'SIGTERM', JSON.stringify(rec.stoppedBy));
    ok('it carries the whole PLAN, not only the nights it reached', rec.nightCount === 3, String(rec.nightCount));
    ok(
      'the run-level facts a stamp cannot hold are there',
      /^[0-9a-f]{16}$/.test(String(rec.fileSetDigest)) && /^[0-9a-f]{16}$/.test(String(rec.codeDigest)) && rec.fileCount === 9,
      JSON.stringify({ files: rec.fileCount, set: rec.fileSetDigest })
    );
    const why = reasons(rec);
    ok('a night nobody looked at is NOT-ATTEMPTED, which is what the resume re-plans', why['2026-01-01'] === 'not-attempted', JSON.stringify(why));
    ok('…and a night the run DID reach does not borrow that reason', why['2026-01-03'] !== 'not-attempted', JSON.stringify(why));
  }

  const killedVerdicts = verdictsOf(out);
  ok('🔴 THE FOLD VERDICT EXISTS TOO — the killed run states its own outcome', killedVerdicts != null && killedVerdicts.fold != null, 'no fold verdict under the out tree');
  if (killedVerdicts && killedVerdicts.fold) {
    const f = killedVerdicts.fold;
    ok('it does not speak for the nights it never folded', f.status === 'UNDERPOWERED', JSON.stringify({ status: f.status, reason: f.reason }));
    ok('its reason names the signal that ended the run', /killed by SIGTERM/.test(String(f.reason)), JSON.stringify(f.reason));
    ok('…and not the code split that did not happen', !/code split/.test(String(f.reason)), JSON.stringify(f.reason));
    ok(
      'the nights nobody looked at are EXCLUDED, never counted as nights that landed nothing',
      f.population.checked + f.population.excluded === f.population.eligible && f.population.excluded >= 1,
      JSON.stringify(f.population)
    );
    ok(
      'the admission verdict is still beside it, and it is not the outcome',
      killedVerdicts.run != null && killedVerdicts.run.gate !== f.gate,
      JSON.stringify({ run: killedVerdicts.run && killedVerdicts.run.gate, fold: f.gate })
    );
  }

  /* THE CONTROL, and it is the anti-vacuity check: the same corpus run to the end writes the same one
     record with `stoppedBy: null`. Without it, a flush that fired on every run would pass above. */
  const outFull = join(tmp, 'out-full');
  const fullRun = await foldRun(src, outFull);
  const fullLedger = ledgerOf(outFull);
  ok('an unkilled run still writes exactly one record', fullLedger != null && fullLedger.folds.length === 1, fullRun.log.slice(-400));
  if (fullLedger) {
    ok('∅ …and it records no signal stop, because none happened', fullLedger.folds[0].stoppedBy === null, JSON.stringify(fullLedger.folds[0].stoppedBy));
    ok(
      '…with every planned night reached, so none reads not-attempted',
      Object.values(reasons(fullLedger.folds[0])).every((r) => r !== 'not-attempted'),
      JSON.stringify(reasons(fullLedger.folds[0]))
    );
  }
  ok('the unkilled run exits by code, never by a signal', fullRun.signal == null, JSON.stringify({ code: fullRun.code, signal: fullRun.signal }));
  const fullVerdicts = verdictsOf(outFull);
  ok(
    '…and its fold verdict names no stop at all',
    fullVerdicts && fullVerdicts.fold && !/killed by|code split|never examined/.test(String(fullVerdicts.fold.reason)),
    JSON.stringify(fullVerdicts && fullVerdicts.fold && fullVerdicts.fold.reason)
  );
  ok(
    '∅ …over the whole population, with nothing excluded',
    fullVerdicts && fullVerdicts.fold && fullVerdicts.fold.population.excluded === 0,
    JSON.stringify(fullVerdicts && fullVerdicts.fold && fullVerdicts.fold.population)
  );
  /* ── THE DISPATCH ORDER, read off the parent's OWN lines ──────────────────────────────────────
     The pool takes the newest night first. That is what makes a run killed at the unit's
     `TimeoutStartSec` deliver the most recent captures instead of re-folding a backlog it never gets
     past: measured on vigil, 38 of 57 nights folded each day and the 19 newest never got an export.
     `dispatchOrder` is pinned by `node tools/trio-batch.mjs --selftest`; THESE legs pin the WIRING,
     which is the part the box actually runs. */
  const dispatched = (log) => (log.match(/^▸ \d{4}-\d\d-\d\d/gm) || []).map((l) => l.slice(1).trim());
  const J = (a) => JSON.stringify(a);
  ok('🔴 the pool dispatches the NEWEST night first', J(dispatched(fullRun.log)) === J(['2026-01-03', '2026-01-02', '2026-01-01']), J(dispatched(fullRun.log)));

  const outOld = join(tmp, 'out-oldest');
  const oldRun = await foldRun(src, outOld, { args: ['--oldest-first'] });
  ok('…and --oldest-first restores the chronological order', J(dispatched(oldRun.log)) === J(['2026-01-01', '2026-01-02', '2026-01-03']), J(dispatched(oldRun.log)));
  ok('…over the same three nights either way, so the flag reorders the plan and never filters it', dispatched(oldRun.log).length === 3, J(dispatched(oldRun.log)));
  const oldLedger = ledgerOf(outOld);
  /* `at` is the only field that may differ: two runs over one corpus must not disagree about the
     corpus because of the direction the pool handed the nights out. */
  const strip = (r) => J({ ...r, at: null });
  ok(
    'the run record does not move with the direction — the ledger is identical but for its timestamp',
    oldLedger != null && fullLedger != null && strip(oldLedger.folds[0]) === strip(fullLedger.folds[0]),
    J({ newest: fullLedger && fullLedger.folds[0].nights.map((n) => n.key), oldest: oldLedger && oldLedger.folds[0].nights.map((n) => n.key) })
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`trio-fold-flush: ${pass} passing, ${fails.length} failing`);
for (const f of fails) console.log(`  ✕ ${f}`);
process.exit(fails.length ? 1 : 0);
