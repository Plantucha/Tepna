// Tepna — tests/trio-anchor-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* `tools/trio-anchor.mjs` — a session file is keyed by the instant its DATA starts, not by the instant
   its NAME carries (residue 2026-09-22-capture-filename-stamp-disagrees-with-content).

   `trio-batch.mjs` runs its night loop at import, so nothing inside it is callable from a test — the
   same reason `tools/drift-report.js` was extracted. The rule lives in its own module for exactly that
   reason, and these are its plants: the real 2026-08-24 shape (a name 18.7 h early), the `.dat`
   exception, and a correctly-named file that must come out byte-identical. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { anchoredRec, startOf, utc } from '../tools/trio-anchor.mjs';
// A namespace import, so an ABSENT export reads as a failed assertion below rather than a link error.
import * as Anchor from '../tools/trio-anchor.mjs';
import * as Fit from '../tools/o2ring-dat-timefit.mjs';

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};
const eq = (got, want, what) => ok(got === want, `${what}: got ${got}, want ${want}`);

const DIR = mkdtempSync(join(tmpdir(), 'trio-anchor-'));
const write = (name, body) => {
  const full = join(DIR, name);
  writeFileSync(full, body);
  return full;
};
const nightKeyOf = (tMs) => new Date(tMs - 12 * 3600e3).toISOString().slice(0, 10); // trio-batch's own key

try {
  /* ── THE 2026-08-24 SHAPE: named 05:23:58, data starts 22:22:32 — 16.98 h later ───────────────
     Measured on the real file (Polar_VeritySense_0C301E3F_20260824052358_PPG.txt, 1,140,789 rows,
     22:22:32 → 04:31:20). Under the name it keys to 2026-08-23 and that night's fold was committed
     with NO PpgDex leg; under its content it keys to 2026-08-24, where it belongs. */
  const named = utc(2026, 8, 24, 5, 23, 58);
  const verity = write(
    'Polar_VeritySense_0C301E3F_20260824052358_PPG.txt',
    '# timebase=host-disciplined\nPhone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient\n' +
      '2026-08-24T22:22:32.113;841906623837465445;350997;300973;417102;-192\n' +
      '2026-08-24T22:22:32.131;841906641837465445;350991;300961;417099;-192\n'
  );
  const rec = anchoredRec({ name: 'v', full: verity, t0: named, bytes: 1, dev: 'Sense', stream: 'PPG' });
  eq(rec.t0, utc(2026, 8, 24, 22, 22, 32), 'the 08-24 Verity is anchored on its first data row');
  eq(rec.named, named, 'the filename stamp is KEPT as `named` — the disagreement stays visible');
  eq(rec.contentT0, true, 'the record says it is keyed on content');
  eq(nightKeyOf(rec.named), '2026-08-23', 'the NAME keys it to the wrong night (the defect)');
  eq(nightKeyOf(rec.t0), '2026-08-24', 'the CONTENT keys it to the night it was recorded on');

  /* ── A CORRECTLY-NAMED FILE IS UNCHANGED — no churn in the plan ─────────────────────────────── */
  const goodT0 = utc(2026, 8, 24, 22, 22, 32);
  const good = anchoredRec({ name: 'g', full: verity, t0: goodT0, bytes: 1, dev: 'Sense', stream: 'PPG' });
  eq(good.t0, goodT0, 'a file whose name agrees with its data keeps that t0');
  eq(good.contentT0, false, 'and is not marked content-keyed');
  eq(nightKeyOf(good.t0), '2026-08-24', 'same night key as before the change');

  /* ── THE .dat EXCEPTION: no per-row stamps, so the NAME is all it has ───────────────────────── */
  const datT0 = utc(2026, 8, 24, 5, 23, 58);
  const dat = write('Wellue_O2Ring-S_S8AW2100_20260824052358_STORED.dat', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 98, 60, 0, 97, 61, 1, 0xff, 0xff]));
  eq(startOf({ full: dat, kind: 'dat' }), null, 'startOf refuses a .dat rather than reading bytes as a stamp');
  const drec = anchoredRec({ name: 'd', full: dat, t0: datT0, bytes: 1, kind: 'dat' });
  eq(drec.t0, datT0, 'a .dat keeps the filename stamp');
  eq(drec.contentT0, false, 'and says so');

  /* ── THE O2Ring TEXT STAMP (Clock Contract rule 4, DMY) ─────────────────────────────────────── */
  const o2 = write('o2.csv', 'Time,SpO2,PR\n21:09:52 03/05/2026,98,61\n');
  eq(startOf({ full: o2 }), utc(2026, 5, 3, 21, 9, 52), 'the O2Ring HH:MM:SS DD/MM/YYYY stamp reads as DMY');

  /* ── ABSENCE IS THE NAME, NEVER A FABRICATED INSTANT (§∅) ───────────────────────────────────── */
  eq(startOf({ full: join(DIR, 'does-not-exist.txt') }), null, 'an unreadable file falls back to the name');
  const headerOnly = write('h.txt', '# timebase=host-disciplined\nPhone timestamp;channel 0\n');
  eq(startOf({ full: headerOnly }), null, 'a file with only comments and a header has no content stamp');
  const noStamp = write('n.txt', 'Phone timestamp;channel 0\n;123\nnot-a-stamp;124\n');
  eq(startOf({ full: noStamp }), null, 'rows whose first column is not a stamp yield null, never a guess');
  const fallback = anchoredRec({ name: 'f', full: noStamp, t0: named, bytes: 1 });
  eq(fallback.t0, named, 'and the record then keeps the filename stamp');

  /* ── COMMENTS AND THE HEADER ARE SKIPPED, NOT COUNTED AS ROWS ───────────────────────────────── */
  const commented = write('c.txt', '# a\n# b\nPhone timestamp;x\n2026-08-24T22:22:32.113;1\n');
  eq(startOf({ full: commented }), utc(2026, 8, 24, 22, 22, 32), 'the first DATA row is found past the comments');

  /* ── A NAME LATER THAN THE DATA IS STILL TAKEN FROM CONTENT ─────────────────────────────────
     Not observed in this corpus (0 of 67 disagreements are negative), so this pins the rule rather
     than a measurement: the rule is "the data says when it started", in both directions. */
  const late = anchoredRec({ name: 'l', full: commented, t0: utc(2026, 8, 25, 12, 0, 0), bytes: 1 });
  eq(late.t0, utc(2026, 8, 24, 22, 22, 32), 'content wins even when the name is later');
} finally {
  rmSync(DIR, { recursive: true, force: true });
}

/* ── THE FOLD'S SESSION-MERGE RULE IS ONE SHARED ANSWER (residue
   2026-09-29-fold-session-merge-rule-is-module-local-to-trio-batch) ──────────────────────────────
   `trio-batch.mjs` held `mergeIv` / `ivIntersect` / `ivSpan` / the concurrent-set rule as module-local
   consts, so `tools/cvhr-fold-rescore.mjs` re-derived them and proved equivalence per tool. The rule now
   lives here and both tools import it. These legs pin the rule and that neither tool re-derives it. */
{
  const H = 3.6e6;
  const names = ['mergeIv', 'ivIntersect', 'ivSpan', 'concurrentWith'];
  for (const k of names) ok(typeof Anchor[k] === 'function', `trio-anchor.mjs exports ${k} (the fold's session-merge rule is shared, not module-local)`);
  if (names.every((k) => typeof Anchor[k] === 'function')) {
    const { mergeIv, ivIntersect, ivSpan, concurrentWith } = Anchor;
    eq(
      ivSpan(
        mergeIv([
          [0, H],
          [2 * H, 3 * H]
        ])
      ),
      2 * H,
      'a stream is the MEASURE of its sessions, not the outer span (the formulation the CVHR control rejected)'
    );
    eq(
      JSON.stringify(
        mergeIv([
          [2 * H, 3 * H],
          [0, H],
          [H, 1.5 * H]
        ])
      ),
      JSON.stringify([
        [0, 1.5 * H],
        [2 * H, 3 * H]
      ]),
      'touching sessions merge, independent of input order'
    );
    eq(mergeIv([null, [0, H]]).length, 1, 'an absent window is dropped, not merged as a zero');
    eq(
      JSON.stringify(
        ivIntersect(
          [
            [0, 2 * H],
            [3 * H, 5 * H]
          ],
          [[H, 4 * H]]
        )
      ),
      JSON.stringify([
        [H, 2 * H],
        [3 * H, 4 * H]
      ]),
      'the intersection of two merged sets is per-block'
    );
    const anchor = mergeIv([
      [0, 2 * H],
      [3 * H, 5 * H]
    ]);
    const recs = [
      { id: 'in', iv: [H, 2.5 * H] },
      { id: 'day', iv: [10 * H, 11 * H] },
      { id: 'edge', iv: [5 * H, 6 * H] },
      { id: 'late', iv: [4 * H, 7 * H] }
    ];
    const c = concurrentWith(recs, anchor, (r) => r.iv);
    eq(c.kept.map((r) => r.id).join(','), 'in,late', 'every record touching the anchor is kept; zero-overlap and endpoint-only records are dropped');
    eq(c.kept[0], recs[0], 'the kept records are the caller’s own objects');
    eq(c.overlapMs, 2 * H, 'the overlap is the MERGED kept set ∩ anchor');
    eq(
      concurrentWith([], anchor, (r) => r.iv),
      null,
      'no records → null, never an empty overlap of 0'
    );
    eq(
      concurrentWith(recs, [], (r) => r.iv),
      null,
      'no anchor → null'
    );
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const tb = readFileSync(join(here, '..', 'tools', 'trio-batch.mjs'), 'utf8');
  const cv = readFileSync(join(here, '..', 'tools', 'cvhr-fold-rescore.mjs'), 'utf8');
  const imports = (src, k) => new RegExp(`import\\s*\\{[^}]*\\b${k}\\b[^}]*\\}\\s*from\\s*'\\./trio-anchor\\.mjs'`).test(src);
  const localDef = (src, k) => new RegExp(`(^|\\n)\\s*(export\\s+)?(const\\s+${k}\\s*=|function\\s+${k}\\s*\\()`).test(src);
  for (const k of ['mergeIv', 'ivIntersect', 'ivSpan', 'concurrentWith']) {
    ok(imports(tb, k), `trio-batch.mjs imports ${k} from ./trio-anchor.mjs`);
    ok(!localDef(tb, k), `trio-batch.mjs does not re-derive ${k} locally`);
  }
  for (const k of ['mergeIv', 'ivIntersect', 'ivSpan']) {
    ok(imports(cv, k), `cvhr-fold-rescore.mjs imports ${k} from ./trio-anchor.mjs rather than re-deriving it`);
    ok(!localDef(cv, k), `cvhr-fold-rescore.mjs does not re-derive ${k} locally`);
  }
}

/* ── THE STORED RING FILE OF `capture-host` (residue
   2026-12-24-trio-batch-does-not-read-the-stored-ring-file-of-the-capture-host) ───────────────────
   Every name, stamp and byte below is made up. */
{
  const H = 3.6e6;
  const { storedRingStamp, isRingBinary, splitStoredRing } = Anchor;
  eq(storedRingStamp('Wellue_O2Ring-S_20260110230000_STORED.dat'), '20260110230000', 'the name capture-host writes (no device id) is a stored ring file');
  eq(storedRingStamp('Wellue_O2Ring-S_S8AW0001_20260110230000_STORED.dat'), '20260110230000', 'the form with a device id still is');
  for (const no of [
    'Wellue_O2Ring-S_20260110230000_STORED.dat.meta.json',
    'Wellue_O2Ring-S_20260110230000_STORED.dat.part',
    'Wellue_O2Ring-S_2026011023000_STORED.dat',
    'Wellue_O2Ring-S_A_B_20260110230000_STORED.dat',
    '20260110230000.dat'
  ])
    eq(storedRingStamp(no), null, `${no} is not a stored ring file`);

  const HEAD = [1, 3, 0, 0, 0, 0, 0, 0, 4, 0];
  const ringBytes = (seconds, head = HEAD) => {
    const b = Buffer.alloc(10 + seconds * 3 + 3);
    Buffer.from(head).copy(b);
    for (let i = 0; i < seconds; i++) b.set([96 + (i % 2), 60, 0], 10 + i * 3);
    b.set([0xff, 0xff, 0], 10 + seconds * 3);
    return b;
  };
  const D = mkdtempSync(join(tmpdir(), 'trio-stored-'));
  try {
    const put = (name, body) => {
      const full = join(D, name);
      writeFileSync(full, body);
      return full;
    };
    /* The planner's head check and the DSP's own must agree, or the compute step throws on a file the
       planner let through. The DSP's function is read from its source and run on the same bytes. */
    const dsp = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'oxydex-dsp.js'), 'utf8');
    const body = /\n {2}function isO2RingBin\(bytes\) \{\n([\s\S]*?)\n {2}\}\n/.exec(dsp);
    ok(!!body, 'oxydex-dsp.js still defines isO2RingBin');
    const dspSays = new Function('bytes', body ? body[1] : 'return null;');
    const heads = [
      ['good', ringBytes(60)],
      ['ten seconds', ringBytes(9)],
      ['39 bytes', ringBytes(60).subarray(0, 39)],
      ['40 bytes', ringBytes(60).subarray(0, 40)],
      ['empty', Buffer.alloc(0)]
    ];
    for (let i = 0; i < 10; i++)
      heads.push([
        `byte ${i} changed`,
        ringBytes(
          60,
          HEAD.map((v, k) => (k === i ? v + 1 : v))
        )
      ]);
    for (const [what, b] of heads) eq(isRingBinary(put('h.dat', b)), dspSays(new Uint8Array(b)), `the head check agrees with OxyDex.isO2RingBin: ${what}`);
    eq(isRingBinary(put('h.dat', ringBytes(60))), true, 'a ring binary is one');
    eq(isRingBinary(join(D, 'absent.dat')), false, 'an unreadable file is not one');

    /* WHERE THE SAMPLES END (residue 2026-12-29-two-tools-end-a-ring-file-at-the-first-ff-ff-record).
       `absent` are the seconds with no reading; `tail` is what follows the records. */
    const ringFile = (seconds, absent, tail) => {
      const b = Buffer.alloc(10 + seconds * 3);
      Buffer.from(HEAD).copy(b);
      for (let i = 0; i < seconds; i++) b.set(absent.includes(i) ? [0xff, 0xff, 7] : [96 + (i % 2), 60, 1], 10 + i * 3);
      return Buffer.concat([b, Buffer.from(tail)]);
    };
    const MARK = [0xff, 0xff, 0];
    // Each byte outside the mark reads as a sample when a reader takes the trailer for data.
    const TRAILER = Array(48).fill(90);
    TRAILER.splice(4, 4, 0x48, 0x12, 0x5a, 0xda);
    const cases = [
      ['A: one empty second at 10 min of 3 h', ringFile(10800, [600], [...MARK, ...TRAILER]), 10800, 0],
      ['B: a trailer and no end mark', ringFile(10800, [], TRAILER), 10800, 0],
      ['C: no trailer', ringFile(10800, [], MARK), 10800, 0],
      ['no trailer and an empty second', ringFile(10800, [600], MARK), 600, 10199],
      ['a trailer with an empty second at each end', ringFile(100, [0, 99], [...MARK, ...TRAILER]), 99, 0],
      ['a reading of 50 behind an end mark', ringFile(100, [], [...MARK, 50, 60, 1, ...TRAILER]), 102, 0],
      ['a reading of 100 behind an end mark', ringFile(100, [], [...MARK, 100, 60, 1, ...TRAILER]), 102, 0],
      ['a value outside the range is no reading', ringFile(100, [], [...MARK, 49, 60, 1, 101, 60, 1, ...TRAILER]), 100, 0],
      ['a finished file with no reading', ringFile(5, [0, 1, 2, 3, 4], TRAILER), 0, 0],
      ['a head and nothing else', Buffer.from(HEAD), 0, 0],
      ['a cut last record', ringFile(60, [], [96, 60]), 60, 0]
    ];
    const pageBody = /\n {2}function _o2RingDataEnd\(bytes\) \{\n([\s\S]*?)\n {2}\}\n/.exec(dsp);
    ok(!!pageBody, 'oxydex-dsp.js still defines _o2RingDataEnd');
    const pageEnd = new Function('bytes', pageBody ? pageBody[1] : 'return null;');
    for (const [what, bytes, seconds, unread] of cases) {
      eq(Fit.ringSeconds?.(bytes), seconds, `${what}: its length in seconds`);
      eq(Fit.ringDataEnd?.(bytes).unread, unread, `${what}: the readings left out`);
      eq(JSON.stringify(Fit.ringDataEnd?.(bytes)), JSON.stringify(pageEnd(new Uint8Array(bytes))), `${what}: the page ends it at the same byte`);
      eq(Fit.readDat(put('t.dat', bytes)).length, seconds, `${what}: the clock fit reads as many seconds`);
    }
    {
      const rows = Fit.readDat(put('t.dat', cases[0][1]));
      eq(JSON.stringify(rows[600]), '{"spo2":null,"pr":null,"motion":null}', 'a second with no reading is null for the clock fit');
      eq(JSON.stringify(rows[601]), '{"spo2":97,"pr":60,"motion":1}', 'and the next second keeps its own place');
    }
    eq(Fit.ringUnreadNote?.('x.dat', 0), null, 'a decode that left nothing out has no line');
    ok(/^x\.dat: 3 record\(s\)/.test(Fit.ringUnreadNote?.('x.dat', 3) ?? ''), 'and one that left readings out names the file and the count');

    const csv = (id, iv) => ({ id, kind: 'csv', iv });
    const dat = (id, iv, stored = true) => ({ id, kind: 'dat', stored, iv });
    const split = (recs, csvs, readable = () => true) => splitStoredRing(recs, csvs, (r) => r.iv, readable);
    const names = (l) => l.map((r) => r.id).join(',');
    {
      const c = [csv('c1', [H, 2 * H]), csv('c2', [3 * H, 4 * H])];
      const s = split([c[0], dat('whole', [0, 8 * H]), c[1]], c);
      eq(names(s.kept), 'c1,c2', 'a stored file that overlaps a ring CSV leaves, whatever its stamp');
      eq(s.out[0]?.reason, 'ring-csv-overlaps', 'and says why');
      eq(s.out[0]?.overlapMs, 2 * H, 'with the time all CSVs cover');
      eq(s.out[0]?.spanMs, 8 * H, 'and its own length');
    }
    eq(names(split([dat('alone', [0, 8 * H])], []).kept), 'alone', 'a night with no ring CSV keeps its stored file');
    eq(names(split([csv('c', [0, H]), dat('second', [H, 5 * H])], [csv('c', [0, H])]).kept), 'c,second', 'a stored session that only touches the CSV is a second recording');
    eq(names(split([dat('other-key', [0, 8 * H])], [csv('elsewhere', [7 * H, 9 * H])]).kept), '', 'a CSV filed under another night still covers it');
    eq(names(split([dat('bare', [0, 8 * H], false)], [csv('c', [0, 8 * H])]).kept), 'bare', 'a bare vendor .dat is not judged here: its twin rule is the equal stamp');
    {
      const s = split([dat('none', [5, 5]), dat('other-format', [0, H])], [], (r) => r.id !== 'other-format');
      eq(names(s.kept), '', 'a stored file with no samples, or of another format, never becomes an anchor');
      eq(s.out.map((w) => `${w.reason}/${w.spanMs}/${w.overlapMs}`).join(','), 'no-readable-samples/null/null,no-readable-samples/null/null', 'and its length is absent, not zero');
    }

    /* THE PLAN ITSELF. The batch runs its walk at import, so it is run as a child with `--dry-run`. */
    const night = (root, { csvFrom, stored = [], h10 = true }) => {
      const dir = join(D, root, '2026-01-10');
      mkdirSync(join(D, root, 'stored'), { recursive: true });
      mkdirSync(join(D, root, 'mirror'), { recursive: true });
      mkdirSync(dir, { recursive: true });
      if (csvFrom)
        writeFileSync(
          join(dir, `Wellue_O2Ring-S_S8AW0001_20260110${csvFrom.replaceAll(':', '')}_SPO2.csv`),
          `Time,Oxygen Level,Pulse Rate,Motion\n${csvFrom} 10/01/2026,97,60,0\n03:00:00 11/01/2026,96,61,1\n`
        );
      for (const [where, stamp, bytes] of stored) writeFileSync(join(D, root, where, `Wellue_O2Ring-S_${stamp}_STORED.dat`), bytes);
      if (h10) {
        writeFileSync(join(dir, 'Polar_H10_AA11BB22_20260110230000_ECG.txt'), 'Phone timestamp;sensor timestamp [ns];ecg [uV]\n2026-01-10T23:00:00.000;1000;10\n2026-01-11T03:00:00.000;2000;12\n');
        writeFileSync(
          join(dir, 'Polar_VeritySense_CC33DD44_20260110230000_PPG.txt'),
          'Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient\n2026-01-10T23:00:00.000;1000;100;100;100;5\n2026-01-11T03:00:00.000;2000;101;101;101;5\n'
        );
      }
      return join(D, root);
    };
    const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
    const planOf = (src) => {
      const r = spawnSync(process.execPath, ['tools/trio-batch.mjs', '--src', src, '--out', join(D, 'out'), '--dry-run'], { cwd: repo, encoding: 'utf8' });
      return `${r.stdout}${r.stderr}`;
    };
    const STAMP = '20260110225800';
    const full = ringBytes(4 * 3600);
    const only = planOf(night('only', { stored: [['stored', STAMP, full]] }));
    ok(!/no O2Ring anchor|not a concurrent trio night/.test(only), 'a night whose only ring record is the stored file has an anchor');
    ok(/2026-01-10/.test(only), 'and the plan names it');

    const both = planOf(night('both', { csvFrom: '23:00:05', stored: [['stored', STAMP, full]] }));
    const csvOnly = planOf(night('csvonly', { csvFrom: '23:00:05' }));
    ok(
      /stored ring file: 2026-01-10: Wellue_O2Ring-S_20260110225800_STORED\.dat left out — a ring CSV covers 4\.0 h of its 4\.0 h/.test(both),
      'a night with a ring CSV names the stored file it leaves out'
    );
    // The POPULATION row holds the instant of the read, so it differs between any two runs.
    const rest = (log, root) =>
      log
        .split('\n')
        .filter((l) => l.trim() && !/stored ring file:|^POPULATION /.test(l))
        .join('\n')
        .replaceAll(join(D, root), '<src>');
    eq(rest(both, 'both'), rest(csvOnly, 'csvonly'), 'and its plan is otherwise the plan of the night with no stored file');

    /* The plan states the length of the recording it left out, so the length that `endOf` gives is read there. */
    const gapPlan = planOf(night('gap', { csvFrom: '23:00:05', stored: [['stored', STAMP, ringFile(4 * 3600, [600], [...MARK, ...TRAILER])]] }));
    ok(/_STORED\.dat left out — a ring CSV covers 4\.0 h of its 4\.0 h/.test(gapPlan), 'an empty second at 10 min does not cut the recording in the plan');

    /* THE FOLD NAMES WHAT THE DECODE LEFT OUT. A split night prints through its parent, which passes on
       only the lines whose first mark it knows, so the line is read at the parent. */
    const foldOf = (src) => {
      const r = spawnSync(process.execPath, ['tools/trio-batch.mjs', '--src', src, '--out', join(D, 'fold-out')], { cwd: repo, encoding: 'utf8' });
      return `${r.stdout}${r.stderr}`;
    };
    const cut = foldOf(night('cut', { stored: [['stored', STAMP, ringFile(4 * 3600, [12600], MARK)]] }));
    ok(/^ {4}⚠ OxyDex {2}Wellue_O2Ring-S_20260110225800_STORED\.dat: 1799 record\(s\)/m.test(cut), 'the fold prints the count of the readings it did not read');
    const whole = foldOf(night('whole', { stored: [['stored', STAMP, ringFile(4 * 3600, [12600], [...MARK, ...TRAILER])]] }));
    ok(/^ {4}✓ OxyDex/m.test(whole) && !/that look like readings/.test(whole), 'and a finished file folds with no such line');

    const twoSizes = planOf(
      night('twosizes', {
        csvFrom: '23:00:05',
        stored: [
          ['stored', STAMP, full],
          ['mirror', STAMP, ringBytes(3 * 3600)]
        ]
      })
    );
    ok(!/REFUSED/.test(twoSizes), 'two copies of different sizes do not refuse a night that has its ring CSV');
    const twoSizesOnly = planOf(
      night('twosizesonly', {
        stored: [
          ['stored', STAMP, full],
          ['mirror', STAMP, ringBytes(3 * 3600)]
        ]
      })
    );
    ok(/2026-01-10: Wellue_O2Ring-S_20260110225800_STORED\.dat exists twice with DIFFERENT sizes/.test(twoSizesOnly), 'with no ring CSV the same two copies ARE ambiguous, and the night is refused');

    const foreign = planOf(night('foreign', { stored: [['stored', '20260215230000', Buffer.alloc(500, 7)]] }));
    ok(/20260215230000_STORED\.dat left out — it holds no samples this fold can read/.test(foreign), 'a stored file of another format is named');
    ok(!/⊘ 2026-02-15/.test(foreign), 'and a night that held nothing else gets no row of its own');
  } finally {
    rmSync(D, { recursive: true, force: true });
  }
}

if (fails.length) {
  console.error(`trio-anchor: ${fails.length} FAILED of ${pass + fails.length}`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`trio-anchor: ✓ ${pass} assertions — t0 from content, the name as the stated fallback`);
