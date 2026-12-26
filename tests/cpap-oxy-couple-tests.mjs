// Tepna — tests/cpap-oxy-couple-tests.mjs
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// Which ring time, which CPAP night and which class `tools/cpap-oxy-couple.mjs` scores. All input is
// made up: 44 apneas, about 10 min apart, and a ring that dips 30 s after each one.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyEvents, classOf, clockRefusal, durationRow, pairNights, ringSpans } from '../tools/cpap-oxy-couple-core.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const fails = [];
const same = (got, want, name) => {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) pass++;
  else fails.push(`${name}: got ${a}, want ${b}`);
};

/* ── the parts ── */
const T0 = Date.UTC(2026, 0, 14, 23);
const S = (values, hz = 1) => ({ recording: { startEpochMs: T0, durationMin: 60 }, timeseries: { spo2: { hz, values } } });
const run = (n, v) => new Array(n).fill(v);
const rel = (r) => r.spans.map((x) => x.map((t) => (t - T0) / 1000));
const gap = (n) => rel(ringSpans(S([...run(20, 97), ...run(n, null), ...run(20, 97)])));
same(gap(9), [[0, 49]], 'a run of 9 s with no value is no hole');
same(
  gap(10),
  [
    [0, 20],
    [30, 50]
  ],
  'a run of 10 s with no value is a hole'
);
same(rel(ringSpans(S([...run(30, null), ...run(20, 97), ...run(30, null)]))), [[30, 50]], 'an absent edge is not observed');
same(ringSpans(S(run(40, null))), { spans: [], holesKnown: true }, 'a series with no value has no span');
same(ringSpans({ recording: { startEpochMs: T0, durationMin: 60 } }), { spans: [[T0, T0 + 3600e3]], holesKnown: false }, 'no series: one span, and its holes are unknown');
same(ringSpans({ recording: {} }), { spans: [], holesKnown: false }, 'no start: no span');

const OK = { rung: 'measured-host-relative', shiftMs: 0 };
const night = (al, extra = {}) => ({ recording: { startEpochMs: T0, therapyHours: 8, clockAlignment: al, ...extra }, ganglior_events: [] });
same(clockRefusal(night(OK)), null, 'the host-relative rung is a measured clock');
same(clockRefusal(night({ rung: 'measured-disciplined', shiftMs: -5 })), null, 'the disciplined rung is a measured clock');
same(clockRefusal(night({ rung: 'none', reason: 'no-companion' })), 'no measured clock (no-companion)', 'rung none gives its reason');
same(clockRefusal(night({ rung: 'measured-disciplined', mixed: true })), 'its sessions are on more than one clock', 'a mixed night is refused');
same(clockRefusal(night({ rung: 'measured-disciplined', shiftMs: null })), 'its measured clock gives no shift', 'a measured rung with no shift is refused');
same(clockRefusal(night(null)), 'the export states no clock', 'an export with no clock field is refused');

const H = 3600e3;
const ring = (file, a, b) => ({ file, spans: [[T0 + a * H, T0 + b * H]], holesKnown: true, desats: [{ tMs: T0 + a * H }] });
{
  const A = ring('a.csv', 0, 5);
  const B = ring('b.csv', 5, 8);
  const C = ring('c.csv', 4, 7);
  const cp = [night(OK)];
  const r = pairNights([C, B, A], cp);
  same([r.nights.length, r.nights[0].files, r.nights[0].desats.length], [1, ['a.csv', 'b.csv'], 2], 'two files with no common time make one night');
  same(
    r.files.filter((x) => !x.used),
    [{ file: 'c.csv', used: false, reason: 'overlaps a.csv + b.csv of the same night' }],
    'a file that overlaps an accepted file is named'
  );
  same(pairNights([A, B, C], cp).nights[0].files, r.nights[0].files, 'the order of the files decides nothing');
  const bad = pairNights([{ file: 'x', reason: 'why' }, { file: 'y', spans: [], desats: [] }, ring('z', 20, 24)], cp);
  same(
    bad.files.map((x) => x.reason),
    ['why', 'no measured SpO2 span', 'no CPAP night overlaps it for more than 1 h'],
    'each file that is not used has one reason'
  );
  same(bad.nights, [], 'a night with no ring file is not scored');
  const late = ring('late.csv', 7, 9.5);
  same(pairNights([late], [night({ rung: 'measured-disciplined', shiftMs: 1.4 * H })]).nights.length, 1, 'the ring file joins the night on the shifted start');
  same(pairNights([late], [night(OK)]).nights.length, 0, '…and without the shift the two have 1 h in common, which is not enough');
  same([bad.cpapUnplaced, pairNights([A], [night(OK, { therapyHours: null }), night(OK)]).cpapUnplaced], [0, 1], 'a CPAP night with no therapy time is counted');
}

const ev = (cls, impulse = 'apnea') => ({ impulse, tMs: T0, meta: { class: cls, durSec: 20 } });
same(
  [ev('central'), ev('obstructive'), ev('unclassified'), ev(undefined), ev(null, 'hypopnea'), ev(null, 'leak')].map(classOf),
  ['central', 'obstructive', 'unclassified', 'unclassified', 'hypopnea', null],
  'an apnea with no kind is unclassified'
);
{
  const n = night(OK);
  n.ganglior_events = [ev('central'), { ...ev('central'), tMs: null }, { ...ev(null, 'leak'), tMs: null }];
  const c = classifyEvents([{ cpap: n, spans: [], desats: [] }]);
  same([c.classes.central.length, c.unplaced], [1, 1], 'an event with no stamp is counted and not scored');
}
same([null, -1, 0, 14.9, 15, 25, 500].map(durationRow), ['no dur.', 'no dur.', '≤15 s', '≤15 s', '15–25 s', '>25 s', '>25 s'], 'an absent duration has its own row');

/* ── the tool, on made-up nights ── */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpap-oxy-couple-'));
const p2 = (n) => String(n).padStart(2, '0');
const AP = [];
for (let k = 1; k <= 44; k++) AP.push(k * 600 + ((k * k * 53) % 240));
const csv = (from, to, { dips = true, hole = null, timeOnly = false } = {}) => {
  const out = ['Time,Oxygen Level,Pulse Rate,Motion'];
  for (let i = from; i < to; i++) {
    if (hole && i >= hole[0] && i < hole[1]) continue;
    let v = 97;
    if (dips) for (const a of AP) if (Math.abs(i - a - 30) < 20) v = Math.min(v, 97 - Math.round(7 * (1 - Math.abs(i - a - 30) / 20)));
    const d = new Date(T0 + i * 1000);
    const hms = [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map(p2).join(':');
    out.push(`${timeOnly ? hms : `${hms} ${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`},${v},${58 + (i % 5)},0`);
  }
  return out.join('\n') + '\n';
};
/* The device clock is 39 min fast on every night here, as CPAPDex exports it: the stamps stay on that clock and
   the alignment states the shift. */
const FAST = 39 * 60000;
const cpap = ({ cls = 'central', dur = 20, al = { rung: 'measured-disciplined', shiftMs: -FAST } } = {}) => ({
  exports: [
    {
      recording: { startEpochMs: T0 + FAST, therapyHours: 8.5, clockAlignment: al },
      metrics: {},
      ganglior_events: AP.map((a) => ({ tMs: T0 + FAST + a * 1000, impulse: 'apnea', node: 'CPAPDex', meta: { class: cls, durSec: dur } }))
    }
  ]
});
let seq = 0;
function tool(files, exp) {
  const d = path.join(dir, String(seq++));
  fs.mkdirSync(path.join(d, 'oxy'), { recursive: true });
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(d, 'oxy', n), t);
  fs.writeFileSync(path.join(d, 'c.json'), JSON.stringify(exp));
  const r = spawnSync(process.execPath, [path.join(REPO, 'tools/cpap-oxy-couple.mjs'), '--exports', path.join(d, 'c.json'), '--oxy', path.join(d, 'oxy')], { encoding: 'utf8' });
  return { rc: r.status, out: r.stdout, err: r.stderr };
}
/* what the object of a run says about one class at 0–90 s: [n, lift] */
const cell = (r, k) => {
  const line = r.out.split('\n').find((l) => l.includes('"gate":"cpap-oxy-couple"'));
  const v = line && JSON.parse(line.slice(line.indexOf('{')));
  const c = v && v.result && (v.result.cells || v.result)[`${k}@0–90 s`];
  return c ? [c.n, c.lift] : [0, null]; // a run that scored nothing carries no result
};
const excluded = (r) => {
  const m = r.out.match(/"excluded":(\d+)/);
  return m ? Number(m[1]) : null;
};
const has = (r, text, name) => same(r.out.includes(text), true, name);
const F = 'O2Ring_20260114230000.csv';
const all = csv(0, 28800);
const R = {
  control: tool({ [F]: all }, cpap()),
  noClock: tool({ [F]: all }, cpap({ al: { rung: 'none', reason: 'no-companion' } })),
  shortDips: tool({ [F]: csv(0, 14400) }, cpap()),
  shortFlat: tool({ [F]: csv(0, 14400, { dips: false }) }, cpap()),
  two: tool({ [F]: csv(0, 14400), 'O2Ring_20260115030100.csv': csv(14460, 28800) }, cpap()),
  twice: tool({ [F]: all, 'copy.csv': all }, cpap()),
  hole: tool({ [F]: csv(0, 28800, { hole: [9000, 19800] }) }, cpap()),
  unclassified: tool({ [F]: all }, cpap({ cls: 'unclassified', dur: null })),
  noDur: tool({ [F]: all }, cpap({ dur: null })),
  timeOnly: tool({ [F]: csv(0, 28800, { timeOnly: true }) }, cpap())
};
fs.rmSync(dir, { recursive: true, force: true });
if (process.argv.includes('--show')) for (const [k, r] of Object.entries(R)) console.log(`── ${k} rc=${r.rc}\n${r.out}${r.err}`);

same([R.control.rc, ...cell(R.control, 'central')], [0, 44, 11], 'a device clock 39 min fast: the shift puts each event on its desaturation');
same([R.noClock.rc, cell(R.noClock, 'central')[0]], [2, 0], 'a night with no measured clock is not scored, and the run refuses');
has(R.noClock, `CPAP night: no measured clock (no-companion), by name: ${F}`, 'the file of that night is named with the clock as the reason');
/* the ring stops after 4 h: what it did not see is excluded, with or without a desaturation */
const seen4h = AP.filter((a) => a < 14400).length;
same([cell(R.shortDips, 'central')[0], excluded(R.shortDips)], [seen4h, 44 - seen4h], 'a ring that stops: the events after its end are excluded');
same([cell(R.shortFlat, 'central')[0], excluded(R.shortFlat)], [seen4h, 44 - seen4h], 'a night with no desaturation excludes the same events');
const between = AP.filter((a) => a >= 14400 && a < 14460).length; // the ring was off for 1 min between the files
same([cell(R.two, 'central')[0], excluded(R.two)], [44 - between, between], 'two ring files: each event is scored one time');
same(cell(R.twice, 'central'), cell(R.control, 'central'), 'a second copy of the night changes nothing');
has(R.twice, `overlaps ${F} of the same night, by name: copy.csv`, 'the copy is named');
const inHole = AP.filter((a) => a >= 9000 && a < 19800).length;
same([cell(R.hole, 'central')[0], excluded(R.hole)], [44 - inHole, inHole], 'the events in a hole of the ring are excluded');
same([cell(R.unclassified, 'obstructive')[0], cell(R.unclassified, 'unclassified')[0]], [0, 44], 'an unclassified apnea is not obstructive');
same([/no dur\.\s+n=\s+44/.test(R.noDur.out), /≤15 s\s+n=/.test(R.noDur.out)], [true, false], 'an absent duration is not a short apnea');
same([R.timeOnly.rc, ...cell(R.timeOnly, 'central')], [0, 44, 11], 'a file with time-only stamps takes its date from its name');

if (fails.length) {
  console.error(`cpap-oxy-couple: ${fails.length} FAILED of ${pass + fails.length}`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`cpap-oxy-couple: ✓ ${pass} assertions`);
