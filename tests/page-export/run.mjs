#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Compares each number of a page with the files that the page saves, on made-up input. README.md in this folder tells how to use it.
//   --app <name> [--work <folder>] [--verdict <file>] [--suggest <file>] [--scene a,b] [--keep]   one app
//   --affected --base <commit> [--verdict <file>]                                                 the apps that a branch changes
//   --collect <folder> [--verdict <file>]                                                         the ten apps together
//   --self-test                                                                                   the legs that need no browser
// Exit: 0 pass, 1 a fault, 2 could not look. A run that looked at no app is never a pass.
import './guard.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refuseUnknownArgvOrExit } from '../../tools/argv-guard.mjs';
import { makeVerdict } from '../../tools/verdict-emit.mjs';
import { affected } from './affected.mjs';
import { APPS, NAMES } from './apps.mjs';
import { audit, faultsOf, examine, judge, plants, sweep } from './audit.mjs';
import { node } from './guard.mjs';

const HERE = import.meta.dirname,
  REPO = path.resolve(HERE, '../..'),
  TOOL = 'tests/page-export/run.mjs',
  RULE = { name: 'faults', threshold: 0, unit: 'faults that no row of known/ holds', direction: 'lte' };
class CannotLook extends Error {}
const stop = (m) => {
  throw new CannotLook(m);
};
const argv = process.argv.slice(2),
  has = (f) => argv.includes(f),
  value = (f) => (has(f) ? argv[argv.indexOf(f) + 1] : null);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const walk = (d, at = '') => fs.readdirSync(path.join(d, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(d, path.join(at, e.name)) : [path.join(at, e.name)]));

function emit(o) {
  /* A PASS holds no reason, so its sentence is only printed. */
  const v = makeVerdict({ gate: 'page-export', tool: TOOL, criterion: RULE, ...o, reason: o.status === 'PASS' ? null : o.reason });
  console.log(`VERDICT ${v.status}: ${o.reason}`);
  if (value('--verdict')) fs.writeFileSync(value('--verdict'), JSON.stringify(v, null, 2) + '\n');
  return v.status === 'PASS' ? 0 : v.status === 'FAIL' ? 1 : 2;
}
/* The input takes up to 400 MB, so a folder in memory is refused. */
function workFolder() {
  const root = value('--work') || process.env.RUNNER_TEMP || '/var/tmp';
  fs.mkdirSync(root, { recursive: true });
  const kind = fs.statfsSync(root).type;
  if (kind === 0x01021994 || kind === 0x858458f6) stop('the work folder is in memory: ' + root + '. Name a folder on a disk with --work');
  return fs.mkdtempSync(path.join(root, 'page-export-'));
}
/** Writes the input of one app and checks each file against its hash. */
async function makeInput(app, out, work, { hashes = json(path.join(HERE, 'inputs/hashes.json')) } = {}) {
  const { make } = await import(`./inputs/${app}.mjs`),
    got = {};
  make((scene, name, bytes) => {
    const f = path.join(out, scene, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, bytes, { flag: 'wx' });
    got[path.posix.join(scene, name)] = sha(bytes);
  }, work);
  const want = hashes[app] || {},
    moved = [...new Set([...Object.keys(want), ...Object.keys(got)])].filter((k) => want[k] !== got[k]);
  return { got, moved };
}
/** The built page, from the source files of this checkout. The bundle in the checkout is not read and not written. */
async function build(app, to) {
  const { buildOne } = await import('../../tools/build.mjs');
  const r = buildOne(APPS[app].page + '.html');
  fs.writeFileSync(to, r.html);
  return r.manifestHash;
}
async function look(app, names, { html, input, out, work, timezoneId }) {
  const { open } = await import('./page.mjs'),
    { scenes } = await import(`./scenes/${app}.mjs`),
    states = [];
  for (const w of names) {
    const t = Date.now(),
      { b, p, errors } = await open(html, { work, timezoneId });
    try {
      for (const s of await scenes[w](p, input, out)) {
        const d = path.join(out, w, s.label);
        fs.mkdirSync(d, { recursive: true });
        for (const k in s.files) if (s.files[k] != null) fs.writeFileSync(path.join(d, k + '.txt'), s.files[k]);
        if (has('--keep')) fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify({ ...s, scene: w, errors, n: states.length }));
        states.push({ ...s, scene: w, errors: errors.splice(0) });
      }
    } catch (e) {
      stop(`the scene ${w} of ${app} did not end: ${e.message}`);
    } finally {
      await b.close();
    }
    console.log(`  scene ${w}: ${Math.round((Date.now() - t) / 1000)} s`);
  }
  return states;
}
/* The same scenes in another time zone, for the makers and for the page. */
async function zones(app, E, states, o) {
  const { zone, scenes: names } = APPS[app].zones,
    bad = [];
  const made = JSON.parse(node([path.join(HERE, 'run.mjs'), '--app', app, '--input-only', '--work', o.work], { env: { ...process.env, TZ: zone }, encoding: 'utf8' }));
  if (made.moved.length) bad.push(['input that moves with the time zone', made.moved.slice(0, 5).join(', '), zone]);
  const out = path.join(o.work, 'zone');
  const again = await look(app, names, { ...o, out, timezoneId: zone });
  for (const s of again) {
    const was = states.find((x) => x.label === s.label),
      list = (x) => x.texts.map((t) => t.at + ' | ' + t.t);
    const [p, q] = [list(was), list(s)],
      i = p.findIndex((t, n) => t !== q[n]);
    if (i >= 0 || p.length !== q.length) bad.push(['page text that moves with the time zone', s.label, `${p[i]} against ${q[i]}`]);
    const [f, g] = [was, s].map((x) =>
      faultsOf(examine(E, x))
        .map((y) => y.name + ' ' + y.seen)
        .join('\n')
    );
    if (f !== g) bad.push(['result that moves with the time zone', s.label, zone]);
  }
  console.log(`  time zone ${zone}: ${again.length} states again, ${bad.length} differences`);
  return bad;
}
async function runApp(app) {
  const { scenes } = await import(`./scenes/${app}.mjs`),
    every = Object.keys(scenes),
    names = value('--scene') ? value('--scene').split(',') : every;
  for (const n of names) if (!every.includes(n)) stop('no scene ' + n);
  const whole = names.length === every.length,
    work = workFolder(),
    population = (n) => ({ eligible: every.length, checked: n, excluded: every.length - n });
  process.env.TMPDIR = work;
  if (has('--keep')) console.log('the work folder stays: ' + work);
  process.on('exit', () => has('--keep') || fs.rmSync(work, { recursive: true, force: true }));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(2));
  try {
    const o = { html: path.join(work, app + '.html'), input: path.join(work, 'in'), out: path.join(work, 'out'), work };
    const { got, moved } = await makeInput(app, o.input, work);
    if (has('--input-only')) {
      process.stdout.write(JSON.stringify({ moved }) + '\n');
      return moved.length ? 2 : 0;
    }
    const suggest = { hashes: { [app]: got } };
    const save = () => value('--suggest') && fs.writeFileSync(value('--suggest'), JSON.stringify(suggest, null, 2) + '\n');
    if (moved.length) {
      save();
      for (const m of moved.slice(0, 20)) console.log(`  moved input: ${m}: ${got[m] || 'absent'}`);
      stop(`${moved.length} made files of ${app} do not have the hash in inputs/hashes.json`);
    }
    console.log(`${app}: ${Object.keys(got).length} made files, page ${await build(app, o.html)}`);
    const E = await import(`./rules/${app}.mjs`),
      known = json(path.join(HERE, 'known', app + '.json')),
      states = await look(app, names, o),
      a = audit(E, states),
      { bad, old } = judge(a, known, whole),
      c = a.counts;
    console.log(
      `${app}: ${states.length} states, ${c.all} numbers: ${c.compared} compared, ${c.noExport} with no export, ${c.unmatched} unmatched, ${c.notAResult} no result. ${c.pairs} pairs of exports. ${a.faults.size} known or new differences`
    );
    if (whole) {
      const got = plants(E, states, known);
      for (const k in got) {
        console.log(`  plant ${k}: ${got[k] || 'NOT FOUND'}`);
        if (!got[k]) bad.push(['plant that adds no fault', k, '']);
      }
      const s = sweep(E, states),
        blind = new Set((known.blind || []).map((b) => b.rule));
      console.log(`  sweep: ${s.changed} rules with one changed digit, ${s.blind.length} with no fault`);
      for (const b of s.blind) if (!blind.has(b.split(':')[0])) bad.push(['rule that does not see a changed digit', b, '']);
      if (APPS[app].zones) bad.push(...(await zones(app, E, states, o)));
    }
    for (const b of bad) console.log('  FAULT ' + b.filter(Boolean).join(' :: '));
    for (const k of old) console.log('  note: a listed text did not come: ' + k);
    suggest.known = {
      differences: [...a.faults.values()].filter((f) => f.word !== 'unmatched').map((f) => ({ name: f.name, seen: f.seen, states: Object.fromEntries(f.states) })),
      texts: [...a.texts.keys()].sort()
    };
    save();
    const at = { result: { faults: bad.length, compared: c.compared }, evidence: [`tests/page-export/known/${app}.json`], population: population(names.length) };
    if (bad.length) return emit({ status: 'FAIL', reason: `${app}: ${bad.length} faults that known/${app}.json does not hold`, ...at });
    if (!whole) return emit({ status: 'UNKNOWN', reason: `${app}: ${names.length} of ${every.length} scenes ran, and a part is no result`, ...at });
    return emit({ status: 'PASS', reason: `${app}: ${c.compared} numbers agree with the exports, or a listed row holds the difference`, ...at });
  } catch (e) {
    return emit({
      status: 'UNKNOWN',
      reason: `${app}: could not look. ${e instanceof CannotLook ? e.message : e.stack}`,
      evidence: [`tests/page-export/scenes/${app}.mjs`],
      population: population(0)
    });
  }
}
/* The apps of this branch. The apps that it does not move stand beside them with the reason. */
function listApps() {
  const base = value('--base') || stop('--affected needs --base');
  const git = (...a) => execFileSync('git', ['-C', REPO, '-c', 'core.quotePath=false', ...a], { encoding: 'utf8' }).trim();
  const changed = git('diff', '--name-only', '--no-renames', git('merge-base', base, 'HEAD'), 'HEAD')
    .split('\n')
    .filter(Boolean);
  if (!changed.length) stop('the branch changes no file against ' + base);
  const list = affected(changed);
  for (const l of list) console.log(`${l.app}: ${l.why}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `apps=${JSON.stringify(list.map((l) => l.app))}\n`);
  if (list.length) return 0;
  return emit({ status: 'NOT_RUN', ...nothing('no changed file goes into a page of the ten apps') }) && 0;
}
const nothing = (why) => ({
  reason: 'the page and export test did not run: ' + why,
  evidence: [],
  population: { eligible: NAMES.length, checked: 0, excluded: NAMES.length }
});
/** The ten apps together. Each app that did not run stands in `excluded` with its reason. */
function collect(dir) {
  if (!process.env.PAGE_EXPORT_APPS) return emit({ status: 'NOT_RUN', ...nothing('the step that lists the apps gave no list') });
  const want = JSON.parse(process.env.PAGE_EXPORT_APPS),
    got = new Map((fs.existsSync(dir) ? walk(dir) : []).filter((f) => f.endsWith('.json')).map((f) => [path.basename(f, '.json'), json(path.join(dir, f))]));
  if (!want.length) return emit({ status: 'NOT_RUN', ...nothing('no changed file goes into a page of the ten apps') });
  const rows = NAMES.map((a) => ({
    app: a,
    status: got.get(a)?.status || 'NOT_RUN',
    reason: got.get(a)?.reason || (want.includes(a) ? 'its machine gave no result' : 'the branch does not change its page')
  }));
  for (const r of rows) console.log(`${r.app}: ${r.status}. ${r.reason}`);
  const ran = rows.filter((r) => ['PASS', 'FAIL'].includes(r.status)),
    fail = rows.filter((r) => r.status === 'FAIL'),
    lost = rows.filter((r) => want.includes(r.app) && !ran.includes(r)),
    left = rows.filter((r) => !ran.includes(r));
  const word = fail.length ? 'FAIL' : lost.length ? (ran.length ? 'UNKNOWN' : 'NOT_RUN') : 'PASS';
  return emit({
    status: word,
    reason: `${ran.length} of 10 apps ran: ${fail.length} with a fault${fail.length ? ' (' + fail.map((r) => r.app).join(', ') + ')' : ''}, ${lost.length} without a result${lost.length ? ' (' + lost.map((r) => r.app).join(', ') + ')' : ''}`,
    ...(ran.length ? { result: { faults: fail.length } } : {}),
    evidence: rows.map((r) => `${r.app}: ${r.status}. ${r.reason}`),
    population: { eligible: NAMES.length, checked: ran.length, excluded: left.length, excludedReasons: left.map((r) => ({ id: r.app, reason: r.reason })) }
  });
}
async function main() {
  refuseUnknownArgvOrExit(
    argv,
    { valued: ['--app', '--work', '--verdict', '--suggest', '--scene', '--base', '--collect'], boolean: ['--affected', '--self-test', '--keep', '--input-only'] },
    { tool: TOOL }
  );
  const modes = ['--app', '--affected', '--collect', '--self-test'].filter(has);
  if (modes.length !== 1) stop('give one of --app, --affected, --collect and --self-test');
  if (has('--self-test')) return (await import('./selftest.mjs')).selfTest();
  if (has('--affected')) return listApps();
  if (has('--collect')) return collect(value('--collect'));
  if (!Object.hasOwn(APPS, value('--app'))) stop('no app ' + value('--app') + '. The apps are ' + NAMES.join(', '));
  return runApp(value('--app'));
}
main().then(
  (code) => process.exit(code),
  (e) => {
    console.error('CANNOT LOOK: ' + (e instanceof CannotLook ? e.message : e.stack));
    process.exit(2);
  }
);
