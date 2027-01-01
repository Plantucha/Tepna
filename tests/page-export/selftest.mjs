// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The legs that need no browser: `node tests/page-export/run.mjs --self-test`. A small made page stands for an app.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { affected, filesOf } from './affected.mjs';
import { NAMES } from './apps.mjs';
import { audit, judge, plants, sweep } from './audit.mjs';
import { dig, judge as word, nums, pageCompare, read } from './compare.mjs';
import { below } from './page.mjs';

const HERE = import.meta.dirname,
  REPO = path.resolve(HERE, '../..'),
  RUN = path.join(HERE, 'run.mjs');
const text = (f) => fs.readFileSync(path.join(HERE, f), 'utf8');

/* The small app: one page with a rate, a count, an absent value, a limit and a clock that no export holds. */
const E = {
  rules: [
    { at: /rate$/, t: /^([\d.]+) per hour$/, to: () => ['j:rate'] },
    { at: /count$/, t: /^(\d+) of (\d+)$/, to: (_x, _m, _T, g) => ['j:' + ['n', 'of'][g - 1]] },
    { at: /mean$/, t: /^([\d.]+|—)$/, to: () => ['j:mean'] },
    { at: /limit$/, skip: 'limit' },
    { at: /clock$/, t: /^(\d\d:\d\d)$/, none: 'the export has no field for it' }
  ],
  refusedRules: [],
  META: /^schema/,
  exportsOf: (f) => {
    const raw = JSON.parse(f.json);
    return { j: { raw, also: new Set(), get: (r) => dig(raw, r) } };
  },
  pairs: () => []
};
const T = (at, t) => ({ at, t, box: '', row: '', col: -1, before: '', shown: true });
const state = (label, o, more = []) => ({
  label,
  files: { json: JSON.stringify(o) },
  texts: [
    T('.rate', `${o.rate.toFixed(1)} per hour`),
    T('.count', `${o.n} of ${o.of}`),
    T('.mean', o.mean == null ? '—' : String(o.mean)),
    T('.limit', 'at least 3 nights'),
    T('.clock', '22:15'),
    ...more
  ]
});
const A = { rate: 4.26, n: 12, of: 40, mean: null },
  B = { rate: 9.13, n: 31, of: 55, mean: 7 };
const LIST = { differences: [], texts: { limit: ['at least # nights'] } };
const two = (more) => [state('a', A, more), state('b', B)];
const faults = (states, known = LIST, app = E, whole = true) => judge(audit(app, states), known, whole).bad.map((b) => b.filter(Boolean).join(' :: '));
const has = (list, s) => list.some((x) => x.includes(s));

const legs = {
  'the words of one number': (ok) => {
    for (const [raw, ex, f, want] of [
      ['4', 4, 1, 'same'],
      ['4.3', 4.26, 1, 'rounded'],
      ['4.2', 4.26, 1, 'different'],
      ['50', 0.5, 100, 'unit'],
      ['—', null, 1, 'same'],
      ['—', 0, 1, 'absence differs'],
      ['0', null, 1, 'absence differs'],
      ['4', undefined, 1, 'page only'],
      ['—', undefined, 1, 'no field, dash'],
      ['4', 'four', 1, 'different']
    ])
      ok(word(raw, ex, f) === want, `${raw} against ${ex}: ${word(raw, ex, f)}, and ${want} is correct`);
    ok(read('1 h 49 min').v === 109, 'hours and minutes read as minutes');
  },
  'a build id is no number in each shape': (ok) => {
    for (const id of ['d29540ba0abe', '053fed79584a', '12345678901e', '123456789012', '9c95832b94']) ok(!nums(`build ${id}`).length, `${id} is an id`);
    for (const t of ['17 beats', '-4.3 %', '1,234,567 rows', '12345678 rows', '1767225600000 ms']) ok(nums(t).length === 1, `${t} has one number`);
    ok(nums('build 053fed79584a, 3 nights').length === 1, 'a number beside an id stays');
  },
  'a number with no rule is unmatched': (ok) => {
    const rows = pageCompare(E.rules, [T('.new', '17 beats')], E.exportsOf({ json: '{}' })).rows;
    ok(rows.length === 1 && rows[0].word === 'unmatched', 'the word is unmatched');
  },
  'the clean page has no fault': (ok) => {
    const f = faults(two());
    ok(!f.length, f.join(' / '));
  },
  'each kind of new fault is seen': (ok) => {
    ok(has(faults(two([T('.new', '17 beats')])), 'unmatched'), 'a number with no rule');
    ok(has(faults(two([T('.limit', 'at most 9 hours')])), 'is not listed'), 'a new text that is no result');
    ok(has(faults(two([T('.rate', '5.0 per hour')])), 'different'), 'a wrong number');
    ok(has(faults(two([T('.mean', '0')])), 'absence differs'), 'a zero for an absent value');
    ok(has(faults([{ ...state('a', A), errors: ['x is not defined'] }, state('b', B)]), 'page error'), 'an error of the page');
    const lost = state('a', A);
    lost.files.json = JSON.stringify({ rate: A.rate, n: A.n, mean: null });
    ok(has(faults([lost, state('b', B)]), 'page only'), 'a field that the export lost');
  },
  'a scene with no compared number fails': (ok) => {
    ok(has(faults([...two(), { ...state('c', A), texts: [] }]), 'scene with no compared number'), 'an empty page');
    const refused = { label: 'r', noExport: true, files: { json: null }, texts: [] };
    ok(!faults([...two(), refused]).length, 'a refused file is no fault');
    ok(has(faults([...two(), { ...refused, files: { json: '{}' } }]), 'export of a refused recording'), 'an export of a refused file');
    ok(has(faults([...two(), { ...refused, texts: [T('.rate', '4.0 per hour')] }]), 'number of a refused recording'), 'a number of a refused file');
  },
  'a rule that meets no text fails': (ok) => {
    const more = (r) => ({ ...E, rules: [...E.rules, r] }),
      idle = { at: /gone$/, t: /^(\d+)$/, to: () => ['j:n'] };
    ok(has(faults(two(), LIST, more(idle)), 'rule with no text'), 'with no reason');
    ok(!faults(two(), LIST, more({ ...idle, idle: 'comes with a second file only' })).length, 'with a reason');
    ok(!faults(two(), LIST, more(idle), false).length, 'a part of the scenes does not judge the rules');
  },
  'the known list': (ok) => {
    const s = two([T('.rate', '5.0 per hour')]),
      name = [...audit(E, s).faults.keys()][0],
      row = (o) => ({ ...LIST, differences: [{ name, states: { a: 1 }, ...o }] });
    ok(!faults(s, row({ why: 'a reason' })).length, 'a listed difference passes');
    ok(has(faults(s, row({})), 'no residue key and no reason'), 'a row needs its reason');
    ok(has(faults(two(), row({ why: 'a reason' })), 'known difference that is gone'), 'a gone difference fails');
    ok(has(faults(s, row({ why: 'a reason', states: undefined })), 'names no state'), 'a row needs its states');
    /* A listed fault hides nothing in another state, and no second one in its own state. */
    const both = [s[0], state('b', B, [T('.rate', '5.0 per hour')])];
    ok(has(faults(both, row({ why: 'a reason' })), 'b 1, listed 0'), 'a listed fault in another state is a new fault');
    ok(!faults(both, row({ why: 'a reason', states: { a: 1, b: 1 } })).length, 'a row can name two states');
    ok(has(faults(s, row({ why: 'a reason', states: { a: 1, b: 1 } })), 'b: 0 now, 1 listed'), 'a fault that left one state is gone there');
    ok(has(faults(two([T('.rate', '5.0 per hour'), T('.rate', '6.0 per hour')]), row({ why: 'a reason' })), 'a 2, listed 1'), 'a second fault in the same state is a new fault');
    const u = two([T('.new', '17 beats')]),
      un = [...audit(E, u).faults.keys()][0];
    ok(has(faults(u, { ...LIST, differences: [{ name: un, why: 'a reason', states: { a: 1 } }] }), 'unmatched'), 'no row can hold an unmatched number');
  },
  'five plants': (ok) => {
    const got = plants(E, two(), LIST);
    for (const k of ['page', 'export', 'lost', 'zero', 'other']) ok(got[k], 'plant ' + k);
    /* A plant that only repeats a fault of the known list is no plant. */
    const every = ['.rate', '.count', '.mean'].flatMap((at) => ['j:rate', 'j:n', 'j:of', 'j:mean'].map((r) => ({ name: `different | page | ${at} | ${r}`, why: 'a reason', states: { a: 9, b: 9 } })));
    ok(!plants(E, two(), { ...LIST, differences: every }).page, 'a fault of the known list does not count as a plant');
  },
  'one changed digit': (ok) => {
    const s = sweep(E, two());
    ok(s.changed === 3 && !s.blind.length, `${s.changed} rules changed, ${s.blind.length} blind`);
    /* This rule reads one value only, and a skip takes each other value. So a wrong number shows no fault. */
    const blind = { ...E, rules: [...E.rules, { at: /beats$/, t: /^(12)$/, to: () => ['j:n'] }, { at: /beats$/, skip: 'limit' }] };
    ok(sweep(blind, two([T('.beats', '12')])).blind.length === 1, 'a rule that hides a wrong number is blind');
  },
  'no recorded file opens': (ok, tmp) => {
    fs.mkdirSync(path.join(tmp, 'uploads'));
    for (const f of ['open.txt', 'uploads/a.txt']) fs.writeFileSync(path.join(tmp, f), 'x');
    fs.symlinkSync(path.join(tmp, 'uploads'), path.join(tmp, 'link'));
    const child = (f) => spawnSync(process.execPath, ['--import', path.join(HERE, 'guard.mjs'), '-e', `require('fs').readFileSync(${JSON.stringify(f)})`], { encoding: 'utf8' });
    for (const f of ['uploads/a.txt', 'link/a.txt']) ok(/CLOSED/.test(child(path.join(tmp, f)).stderr), f + ' is refused in a child program');
    ok(/CLOSED/.test(child(path.join(REPO, 'uploads', 'a.csv')).stderr), 'the folder of the repository is refused');
    ok(child(path.join(tmp, 'open.txt')).status === 0, 'another file opens');
    fs.mkdirSync(path.join(tmp, 'work'));
    fs.symlinkSync(path.join(tmp, 'open.txt'), path.join(tmp, 'work', 'out.txt'));
    ok(below(tmp, path.join(tmp, 'open.txt')) && !below(path.join(tmp, 'work'), path.join(tmp, 'open.txt')), 'a page gets a file of the work folder only');
    ok(!below(path.join(tmp, 'work'), path.join(tmp, 'work', 'out.txt')), 'a link out of the work folder is refused');
    /* The guard also stops the removal of a whole tree, so this folder goes by name. */
    fs.unlinkSync(path.join(tmp, 'uploads/a.txt'));
    fs.rmdirSync(path.join(tmp, 'uploads'));
  },
  'the apps of a change': (ok) => {
    const list = (...f) => affected(f).map((x) => x.app),
      pages = filesOf(),
      own = [...pages.get('hrvdex')].find((f) => f.endsWith('.js') && NAMES.filter((a) => pages.get(a).has(f)).length === 1),
      shared = [...pages.get('hrvdex')].find((f) => NAMES.filter((a) => pages.get(a).has(f)).length > 5);
    ok(list(own).join() === 'hrvdex', `${own} moves one app`);
    ok(list(shared).length === NAMES.filter((a) => pages.get(a).has(shared)).length, `${shared} moves each app that holds it`);
    for (const f of [
      'a-new-worker.js',
      'a-new-look.css',
      'tools/build.mjs',
      'tools/build-core.js',
      'package-lock.json',
      'a-new-model.json',
      'a-new-folder/a.js',
      'tests/page-export/page.mjs',
      '.github/workflows/browser-gates.yml'
    ])
      ok(list(f).length === 10, f + ' moves all ten');
    for (const f of [
      'briefs/RESIDUE.md',
      'README.md',
      'provenance/HRVDex.json',
      'HRVDex.html',
      'Dex-Test-Suite.html',
      'Data Unifier.src.html',
      'papers/a.html',
      '.gitignore',
      'changes/x.md',
      'tests/dex-tests.js',
      'capture-host/a.py',
      'pre-statements/a.result.md.ots',
      'how-to-collect/img/a.png',
      'experiments/a/run.mjs',
      'analysis-src/a.html.src',
      'codeql/a.yml'
    ])
      ok(!list(f).length, f + ' moves none');
  },
  'the lists and the makers': (ok) => {
    const ledger = fs.readFileSync(path.join(REPO, 'briefs/RESIDUE.md'), 'utf8'),
      hashes = JSON.parse(text('inputs/hashes.json'));
    for (const a of NAMES) {
      const k = JSON.parse(text(`known/${a}.json`));
      for (const d of k.differences) {
        ok(d.residue || d.why, `${a}: a row with no reason: ${d.name}`);
        if (d.residue) ok(ledger.includes(`| ${d.residue} |`), `${a}: no row ${d.residue} in the ledger`);
        ok(!d.name.startsWith('unmatched'), `${a}: a row for an unmatched number`);
      }
      ok(Object.keys(hashes[a] || {}).length && Object.values(hashes[a]).every((h) => /^[0-9a-f]{64}$/.test(h)), `${a}: each made file has a hash`);
    }
    const files = fs
      .readdirSync(HERE, { recursive: true })
      .map(String)
      .filter((f) => /\.(mjs|json|md)$/.test(f) && f !== 'selftest.mjs');
    ok(files.length > 40, files.length + ' files of the folder');
    for (const f of files) {
      const s = text(f);
      ok(!/\/(home|srv|mnt)\/|[\w.]+@[\w-]+\.(com|net|org|edu|io|dev)\b/.test(s), f + ' holds no path of a machine and no address');
      ok(!/board #\d|#\d{5}\b/.test(s), f + ' names no message number');
      if (f.endsWith('.mjs')) ok(!/\.waitForFunction\(/.test(s), f + ' has no wait that the content rule of a page refuses');
      if (f.startsWith('inputs')) ok(!/Math\.random|Date\.now|new Date\(\)|randomBytes|randomUUID/.test(s), f + ' makes the same bytes each time');
    }
  },
  'the ten apps together': (ok, tmp) => {
    const run = (apps, got) => {
      const d = fs.mkdtempSync(path.join(tmp, 'c-'));
      for (const a in got) fs.writeFileSync(path.join(d, a + '.json'), JSON.stringify({ status: got[a], reason: got[a] === 'PASS' ? null : 'made' }));
      const v = path.join(tmp, 'v.json'),
        r = spawnSync(process.execPath, [RUN, '--collect', d, '--verdict', v], { encoding: 'utf8', env: { ...process.env, PAGE_EXPORT_APPS: apps } });
      return { code: r.status, v: JSON.parse(fs.readFileSync(v, 'utf8')) };
    };
    const none = run('[]', {});
    ok(none.code === 2 && none.v.status === 'NOT_RUN' && none.v.reason, 'no changed page gives NOT_RUN with its reason');
    const absent = run('', {});
    ok(absent.code === 2 && /gave no list/.test(absent.v.reason), 'an absent list of apps is no pass');
    const pass = run('["hrvdex"]', { hrvdex: 'PASS' });
    ok(pass.code === 0 && pass.v.status === 'PASS' && pass.v.population.excluded === 9 && pass.v.population.excludedReasons.length === 9, 'one app passes, and nine stand in excluded with a reason');
    ok(run('["hrvdex","ecgdex"]', { hrvdex: 'PASS', ecgdex: 'FAIL' }).code === 1, 'one fault gives 1');
    const lost = run('["hrvdex","ecgdex"]', { hrvdex: 'PASS' });
    ok(lost.code === 2 && lost.v.status === 'UNKNOWN', 'a lost machine is no pass');
    ok(run('["hrvdex"]', { hrvdex: 'UNKNOWN' }).code === 2, 'an app that could not look is no pass');
  },
  'a call that cannot look': (ok) => {
    const run = (...a) => spawnSync(process.execPath, [RUN, ...a], { encoding: 'utf8' }).status;
    ok(run() === 2, 'no mode');
    ok(run('--app', 'nodex') === 2, 'an app that is not in the list');
    ok(run('--app', 'hrvdex', '--scene', 'nowhere') === 2, 'a scene that is not in the list');
    ok(run('--affected', '--base', 'HEAD') === 2, 'a branch with no change');
    if (fs.existsSync('/dev/shm')) ok(run('--app', 'hrvdex', '--input-only', '--work', '/dev/shm') === 2, 'a work folder in memory');
    ok(run('--app', 'hrvdex', '--input-only') === 0, 'the made files of one app have their hashes');
  }
};
export function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-export-legs-'));
  let n = 0,
    bad = 0;
  try {
    for (const [name, leg] of Object.entries(legs)) {
      const was = n;
      const ok = (is, what) => {
        n++;
        if (is) return;
        bad++;
        console.log(`  FAIL ${name}: ${what}`);
      };
      try {
        leg(ok, tmp);
      } catch (e) {
        ok(false, e.stack);
      }
      if (n === was) ok(false, 'this leg asked nothing');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`page-export self-test: ${Object.keys(legs).length} legs, ${n} questions, ${bad} failed`);
  return bad ? 1 : 0;
}
