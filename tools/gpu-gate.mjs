#!/usr/bin/env node
/*
 * tools/gpu-gate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * MAY A LOCAL MODEL USE THE CARD NOW? One answer for every unattended qwen job.
 *
 * `qwen3-coder:30b` runs at about 107 tok/s on a free card and at 2 to 28 tok/s when a GPU job holds
 * 8 GB of it, because the weights spill to the CPU (measured 2026-11-24, beside `finch-p75g`). Such a
 * job also slows the GPU job. So a model that does not fit waits.
 *
 * A LOADED model is not proof: the server reports a spilled load as loaded. The test is how much of
 * the model file sits on the card (`size_vram` against the file size), never the bare name.
 *
 * A REGISTERED GPU JOB ALWAYS WINS. `~/bin/gpu-run.sh` (owner, 2026-11-07) keeps qwen off for the
 * length of the job and writes one `<pid>.pid` file for each running job. It pauses the qwen-idle
 * timer and knows no other qwen job, so the gate reads the same files. Without this a spilled model
 * ran on 6 CPU cores beside a GPU job for an hour (2026-11-24).
 *
 * USAGE
 *   node tools/gpu-gate.mjs --model qwen3-coder:30b [--wait-min 0]
 *        # exit 0 fits · 2 a refused argument · 4 busy, or the card could not be read · 5 no server
 *   node tools/gpu-gate.mjs --selftest
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { boundedFetch } from './net-bound.mjs';

const VRAM = '/sys/class/drm/card1/device';
export const HEADROOM_B = 0.5e9;
/** The share of the model file that must sit on the card before a loaded model counts as whole. */
export const WHOLE_SHARE = 0.9;
/** The exit code of a job that stopped because the card is busy. Its work is not finished. */
export const EXIT_BUSY = 4;
/** The exit code of a job that stopped because the model server does not answer. */
export const EXIT_NO_SERVER = 5;

/** Where `gpu-run.sh` registers its jobs. */
export const holdDir = (env = process.env) => join(env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, 'gpu-run.d');

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/**
 * The PIDs of the running GPU jobs. A file of a dead PID is not a holder, and no directory is no holder:
 * `gpu-run.sh` makes it on its first job. A directory that EXISTS and cannot be read is a different
 * fact, so it throws: an empty list there would answer "no job" over a job that holds the card.
 */
export function gpuHolders(dir = holdDir(), alive = pidAlive) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  return names
    .map((n) => /^(\d+)\.pid$/.exec(n)?.[1])
    .filter(Boolean)
    .map(Number)
    .filter((pid) => alive(pid));
}

/** Pure: a registered GPU job overrides a card that has room, and takes a loaded model off it. */
export function yieldsTo(holders, loaded, verdict) {
  if (!holders.length) return verdict;
  return { ok: false, unload: Boolean(loaded), why: `a gpu-run job holds the card (pid ${holders.join(', ')})` };
}

/** The verdict after the job registry was read. A registry that cannot be read refuses by name and unloads nothing. */
export function afterRegistry(readHolders, loaded, verdict) {
  let holders;
  try {
    holders = readHolders();
  } catch (e) {
    return { ok: false, unload: false, why: `the GPU job registry cannot be read (${e.code || e.message})` };
  }
  return yieldsTo(holders, loaded, verdict);
}

/** Pure: the bytes one counter file holds, or null. An empty file is not a card of zero bytes. */
export const counterBytes = (text) => (/^\d+$/.test(text.trim()) ? Number(text) : null);

/** Pure: a wait in minutes, or null for text that is not one. A NaN wait never ends, because no clock passes it. */
export const parseWaitMin = (raw) => (/^\d+(\.\d+)?$/.test(String(raw)) ? Number(raw) : null);

/**
 * Pure: may the model run now? A loaded model may when the server says that most of it sits on the
 * card; that placement is the proof, so the card counters are not needed. A loaded model with no
 * placement or no file size is unproven and refuses. Else the card needs the size plus headroom.
 */
export function vramAllows({ loaded, sizeB, sizeVram = null, total, used }) {
  if (!sizeB) return { ok: false, why: loaded ? 'the model is loaded and its file size is unknown, so a spill cannot be ruled out' : 'model size unknown (not pulled?)' };
  if (loaded && sizeVram == null) return { ok: false, why: 'the model is loaded and the server does not say how much of it is on the card' };
  if (loaded && sizeVram < WHOLE_SHARE * sizeB)
    return { ok: false, unload: true, why: `the model is loaded but spilled: ${(sizeVram / 1e9).toFixed(1)} of ${(sizeB / 1e9).toFixed(1)} GB on the card` };
  if (loaded) return { ok: true, why: 'model already loaded' };
  if (total == null || used == null) return { ok: false, why: 'VRAM counters unreadable' };
  const free = total - used;
  return free >= sizeB + HEADROOM_B
    ? { ok: true, why: `free ${(free / 1e9).toFixed(1)} GB ≥ ${(sizeB / 1e9).toFixed(1)} + 0.5` }
    : { ok: false, why: `free ${(free / 1e9).toFixed(1)} GB < ${(sizeB / 1e9).toFixed(1)} + 0.5 GB (a GPU job holds the card)` };
}

/** The live answer for one model. An unreachable server is not a busy card, so it throws. */
export async function gpuState(model, host) {
  const get = async (p) => (await boundedFetch(host + p, {}, { cls: 'model', ms: 10_000, label: `gpu-gate ${p}` })).json();
  const [tags, ps] = [await get('/api/tags'), await get('/api/ps')];
  const row = (ps.models || []).find((m) => m.name === model);
  let v = null;
  try {
    v = { total: counterBytes(readFileSync(`${VRAM}/mem_info_vram_total`, 'utf8')), used: counterBytes(readFileSync(`${VRAM}/mem_info_vram_used`, 'utf8')) };
  } catch {
    // unreadable counters refuse in vramAllows
  }
  const sizeB = (tags.models || []).find((m) => m.name === model)?.size ?? null;
  const fit = vramAllows({ loaded: Boolean(row), sizeB, sizeVram: row?.size_vram ?? null, total: v?.total ?? null, used: v?.used ?? null });
  return afterRegistry(gpuHolders, Boolean(row), fit);
}

/** Asks the server to unload the model after its current request, so the card goes back to the GPU job. */
export async function unload(model, host) {
  await boundedFetch(`${host}/api/generate`, { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }) }, { cls: 'model', ms: 60_000, label: 'gpu-gate unload' });
}

/** Waits until `state()` allows the model, at most `waitMin` minutes. A spilled model is unloaded first. */
export async function waitForGpu({ state, drop, waitMin, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, everyMs = 60_000 }) {
  if (!Number.isFinite(waitMin)) throw new TypeError(`gpu-gate: the wait is not a number of minutes (${waitMin})`);
  const end = now() + waitMin * 60_000;
  let said = null;
  for (;;) {
    const g = await state();
    if (g.ok) return g;
    if (g.unload) await drop();
    if (now() >= end) return g;
    if (said === null) log(`  ⏸ GPU gate: ${g.why}; waiting at most ${waitMin} min`);
    said = g.why;
    await sleep(Math.min(everyMs, Math.max(end - now(), 1)));
  }
}

async function selftest() {
  let bad = 0;
  let n = 0;
  const ck = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    n++;
    if (!ok) bad++;
    console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  };
  const m = { sizeB: 18.6e9, total: 21.4e9 };
  ck('a whole loaded model passes', vramAllows({ ...m, loaded: true, sizeVram: 19.1e9, used: 20e9 }).ok, true);
  const sp = vramAllows({ ...m, loaded: true, sizeVram: 10.1e9, used: 19.4e9 });
  ck('a spilled loaded model is refused and unloaded (2026-11-24 figures)', [sp.ok, sp.unload], [false, true]);
  ck('the whole-share bound is inclusive', vramAllows({ ...m, sizeB: 10e9, loaded: true, sizeVram: 9e9, used: 0 }).ok, true);
  ck('a loaded model with no file size refuses', vramAllows({ loaded: true, sizeB: 0, sizeVram: 3e9, total: null, used: 0 }).ok, false);
  const unplaced = vramAllows({ ...m, loaded: true, sizeVram: null, used: 0 });
  ck('a loaded model with no placement refuses and is not unloaded', [unplaced.ok, Boolean(unplaced.unload)], [false, false]);
  ck('a placement of zero bytes is a spill, not an absent placement', vramAllows({ ...m, loaded: true, sizeVram: 0, used: 0 }).unload, true);
  ck('CONTROL: a whole placement needs no counters', vramAllows({ loaded: true, sizeB: 10e9, sizeVram: 10e9, total: null, used: null }).ok, true);
  ck('a GPU job refuses the load', vramAllows({ ...m, loaded: false, used: 8e9 }).ok, false);
  ck('a free card allows the load', vramAllows({ ...m, loaded: false, used: 1.5e9 }).ok, true);
  ck('unreadable counters refuse', vramAllows({ loaded: false, sizeB: 1e9, total: null, used: null }).ok, false);
  ck('one unreadable counter refuses', vramAllows({ loaded: false, sizeB: 1e9, total: 21e9, used: null }).ok, false);
  ck('a counter file reads as bytes, an empty or damaged one as null', [counterBytes('123\n'), counterBytes('0\n'), counterBytes('\n'), counterBytes('x')], [123, 0, null, null]);
  ck('a wait is a number of minutes', [parseWaitMin('0'), parseWaitMin('45'), parseWaitMin('1.5')], [0, 45, 1.5]);
  ck('other text is not a wait', [parseWaitMin('abc'), parseWaitMin(''), parseWaitMin('-1'), parseWaitMin('Infinity')], [null, null, null, null]);
  const d = mkdtempSync(join(tmpdir(), 'gpu-gate-'));
  try {
    for (const f of ['11.pid', '12.pid', '.lock', 'timer-was-on', 'x.pid']) writeFileSync(join(d, f), '');
    ck(
      'a live registered job is a holder, a dead one is not',
      gpuHolders(d, (pid) => pid === 11),
      [11]
    );
    ck('the lock and the marker are not jobs', gpuHolders(d, () => true).sort(), [11, 12]);
    ck('no directory is no holder', gpuHolders(join(d, 'absent')), []);
    /* A path THROUGH a file fails with ENOTDIR for every user. A mode-000 directory stays readable to
       root, so it would pass on a runner that is root and prove nothing. */
    const blocked = afterRegistry(() => gpuHolders(join(d, '11.pid', 'under')), true, { ok: true, why: 'x' });
    ck('a registry that cannot be read refuses and unloads nothing', [blocked.ok, blocked.unload], [false, false]);
    ck('and the reason names the cause', blocked.why.includes('ENOTDIR'), true);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
  ck('this process reads as alive', pidAlive(process.pid), true);
  const fits = { ok: true, why: 'model already loaded' };
  const held = yieldsTo([11], true, fits);
  ck('a registered job refuses a whole loaded model and unloads it', [held.ok, held.unload], [false, true]);
  ck('a registered job has nothing to unload from an empty card', yieldsTo([11], false, fits).unload, false);
  ck('CONTROL: no job leaves the verdict as it was', yieldsTo([], true, fits), fits);
  ck('the registration directory follows the session', holdDir({ XDG_RUNTIME_DIR: '/run/x' }), '/run/x/gpu-run.d');
  const run = async (answers, waitMin) => {
    let t = 0;
    let i = 0;
    let drops = 0;
    const g = await waitForGpu({
      state: async () => answers[Math.min(i++, answers.length - 1)],
      drop: async () => {
        drops++;
      },
      waitMin,
      sleep: async (ms) => {
        t += ms;
      },
      now: () => t
    });
    return [g.ok, i, drops];
  };
  ck('wait 0 asks once and returns busy', await run([{ ok: false, why: 'x' }], 0), [false, 1, 0]);
  ck(
    'a card that frees ends the wait',
    await run(
      [
        { ok: false, why: 'x' },
        { ok: false, why: 'x' },
        { ok: true, why: 'y' }
      ],
      60
    ),
    [true, 3, 0]
  );
  ck(
    'a spilled model is dropped, then waited for',
    await run(
      [
        { ok: false, unload: true, why: 'x' },
        { ok: true, why: 'y' }
      ],
      60
    ),
    [true, 2, 1]
  );
  ck(
    'a wait that is not a number is refused before the first look',
    await waitForGpu({ state: async () => ({ ok: true }), drop: async () => {}, waitMin: NaN }).then(
      () => 'answered',
      (e) => e.name
    ),
    'TypeError'
  );
  ck('the wait ends', (await run([{ ok: false, why: 'x' }], 3)).slice(0, 2), [false, 4]);
  console.log(bad ? `gpu-gate selftest: ${bad} FAILED` : `all ${n} selftests passed`);
  return bad ? 1 : 0;
}

const SPEC = { valued: ['--model', '--wait-min'], boolean: ['--selftest'] };
if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, SPEC, { tool: 'gpu-gate' });
  const val = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
  if (argv.includes('--selftest')) process.exit(await selftest());
  const model = val('--model', '');
  if (!model) {
    console.error('usage: node tools/gpu-gate.mjs --model <name> [--wait-min N]');
    process.exit(2);
  }
  const host = process.env.QWEN_FEEDER_OLLAMA || 'http://127.0.0.1:11434';
  const waitMin = parseWaitMin(val('--wait-min', '0'));
  if (waitMin === null) {
    console.error(`gpu-gate: --wait-min takes a number of minutes, got ${JSON.stringify(val('--wait-min', '0'))}`);
    process.exit(2);
  }
  let g;
  try {
    g = await waitForGpu({ state: () => gpuState(model, host), drop: () => unload(model, host), waitMin, log: (s) => console.error(s) });
  } catch (e) {
    console.error(`gpu-gate ${model}: the model server does not answer (${e.message})`);
    process.exit(EXIT_NO_SERVER);
  }
  console.log(`gpu-gate ${model}: ${g.ok ? 'fits' : 'BUSY'}; ${g.why}`);
  process.exit(g.ok ? 0 : EXIT_BUSY);
}
