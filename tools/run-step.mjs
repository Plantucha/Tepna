#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/*
 * tools/run-step.mjs — runs ONE step of `tools/run-check.mjs` in its own process group, and stops that
 * group when the step ends or when the runner ends.
 *
 * WHY. The runner starts a step with `spawnSync`, which blocks its event loop. So a signal handler in the
 * runner never runs while a step does: SIGTERM ends the runner at once and the programs of the step go on
 * with no owner. A closed output pipe has a second shape: `npm` ends, and a silent worker that it started
 * goes on. Residue `2026-12-25-run-check-leaves-its-child-step-running-when-it-ends`.
 *
 * THE RUNNER CANNOT HELP, SO THIS PROCESS WATCHES IT. It compares its parent with the pid that the runner
 * gave it. A changed parent means that the runner is gone, by SIGKILL too, which no handler can see.
 *
 * A GROUP OF ITS OWN CUTS BOTH WAYS. It lets this process stop every descendant, and it also takes the step
 * out of the group that a terminal or a CI runner signals. So SIGTERM, SIGINT and SIGHUP are handed down.
 *
 * NOT COVERED: a program that a step puts in yet another group, and a SIGKILL of this process itself.
 *
 *   node tools/run-step.mjs <pid of the runner> <step>      # only the runner calls this
 *   node tools/run-step.mjs --selftest
 *
 * The exit code is the one of `npm run <step>`; 1 when a signal ended it, as the runner had it before.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const SELF = fileURLToPath(import.meta.url);
const GRACE_MS = 3000; // from SIGTERM to SIGKILL
const KILLED_MS = 1000; // from SIGKILL to the end of the wait: a zombie that nobody reaps stays in the group
const PARENT_POLL_MS = 250;
const GROUP_POLL_MS = 25;
const HANDED_DOWN = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

const USAGE = 'usage: node tools/run-step.mjs <pid of the runner> <step> | --selftest';

/* Pure: the two operands, or null. A step name never starts with a dash, so no flag reaches `npm run`. */
export function parseStepArgv(argv) {
  if (argv.length !== 2 || !/^[1-9]\d*$/.test(argv[0]) || !/^[^-\s]\S*$/.test(argv[1])) return null;
  return { runner: Number(argv[0]), step: argv[1] };
}

/* false when the group holds no process, or none that we may signal. */
function signalGroup(pgid, sig) {
  try {
    process.kill(-pgid, sig);
    return true;
  } catch {
    return false;
  }
}

/* SIGTERM, then SIGKILL after the grace. Calls `done` when the group is empty, or at the last deadline. */
function stopGroup(pgid, done) {
  if (!signalGroup(pgid, 'SIGTERM')) return done();
  const start = Date.now();
  let killed = false;
  const timer = setInterval(() => {
    const gone = !signalGroup(pgid, 0);
    const age = Date.now() - start;
    if (gone || age >= GRACE_MS + KILLED_MS) {
      clearInterval(timer);
      done();
    } else if (age >= GRACE_MS && !killed) {
      killed = true;
      signalGroup(pgid, 'SIGKILL');
    }
  }, GROUP_POLL_MS);
}

function main({ runner, step }) {
  if (process.ppid !== runner) process.exit(1); // the runner ended before this process looked
  let child;
  let ending = false;
  const end = (code) => {
    if (ending) return;
    ending = true;
    if (child.pid === undefined) process.exit(code);
    stopGroup(child.pid, () => process.exit(code));
  };
  for (const [sig, n] of Object.entries(HANDED_DOWN)) process.on(sig, () => end(128 + n));
  // After the handlers: a signal between the two would end this process and leave the step alone.
  child = spawn('npm', ['run', step], { stdio: 'inherit', detached: true });
  child.on('error', () => end(1));
  child.on('exit', (code) => end(code === null ? 1 : code));
  setInterval(() => {
    if (process.ppid !== runner) end(1);
  }, PARENT_POLL_MS);
}

/* ── selftest: the REAL runner, with a made-up `npm` on PATH. No real step starts. ───────────────── */
async function selftest() {
  let fail = 0;
  let n = 0;
  const ok = (name, cond, detail = '') => {
    n++;
    if (!cond) fail++;
    console.log(`${cond ? '✓' : '✗'} ${name}${cond || !detail ? '' : ` — ${detail}`}`);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(25)) if (f()) return true;
    return f();
  };
  /* A zombie answers `kill -0`, and it uses no memory: read the state, not the signal. */
  const alive = (pid) => {
    const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
    return r.status === 0 && !r.stdout.trim().startsWith('Z');
  };

  for (const argv of [[], ['1'], ['x', 'lint'], ['0', 'lint'], ['12', '--flag'], ['12', ''], ['12', 'lint', 'more']]) ok(`argv refuses ${JSON.stringify(argv)}`, parseStepArgv(argv) === null);
  ok('argv CONTROL · a pid and a step stand', parseStepArgv(['12', 'verify:x'])?.step === 'verify:x');

  const dir = mkdtempSync(join(tmpdir(), 'run-step-'));
  const left = new Set();
  let k = 0;
  /* `body` is the made-up `npm`; `$W` is where it writes the pid of its worker. */
  const start = (body, { stdio = 'ignore', direct = false, preload = null } = {}) => {
    const bin = join(dir, `bin${++k}`);
    const w = join(dir, `worker${k}`);
    spawnSync('mkdir', ['-p', bin]);
    writeFileSync(join(bin, 'npm'), `#!/bin/bash\nW='${w}'\n${body}\n`);
    chmodSync(join(bin, 'npm'), 0o755);
    const args = direct ? [...(preload ? ['--require', preload] : []), SELF, String(process.pid), 'typecheck'] : [join(dirname(SELF), 'run-check.mjs'), '--steps=typecheck'];
    const p = spawn(process.execPath, args, {
      cwd: join(dirname(SELF), '..'),
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdio
    });
    const ended = new Promise((r) => p.on('exit', (code, sig) => r({ code, sig })));
    const worker = async () => {
      await until(() => existsSync(w) && /\n$/.test(readFileSync(w, 'utf8')), 15000);
      const pid = Number(readFileSync(w, 'utf8'));
      left.add(pid);
      return pid;
    };
    return { p, ended, worker };
  };
  const WORKER = 'sleep 60 >/dev/null 2>&1 & echo $! > "$W.t"; mv "$W.t" "$W"';
  const STUBBORN = `bash -c 'trap "" TERM; echo $$ > "$0.t"; mv "$0.t" "$0"; while :; do sleep 0.2; done' "$W" >/dev/null 2>&1 &`;
  try {
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL']) {
      const s = start(`${WORKER}\nwait`);
      const pid = await s.worker();
      ok(`${sig} CONTROL · the worker of the step runs first`, alive(pid));
      s.p.kill(sig);
      ok(`${sig} to the runner ends the runner`, (await s.ended).sig === sig);
      ok(`${sig} to the runner stops the worker of its step`, await until(() => !alive(pid), 2500));
    }
    /* A terminal signals the runner and this process together, and a supervisor may signal this one alone. */
    for (const [sig, num] of Object.entries(HANDED_DOWN)) {
      const s = start(`${WORKER}\nwait`, { direct: true });
      const pid = await s.worker();
      s.p.kill(sig);
      const r = await s.ended;
      ok(`${sig} to the step process is handed down to the group`, r.code === 128 + num && !alive(pid), JSON.stringify(r));
    }
    {
      /* A signal can land right after the start of the step. The preload holds the process there for 300 ms,
         and the step sends the signal at its first line. Without handlers by then, the step stays alone. */
      const hold = join(dir, 'hold.cjs');
      writeFileSync(
        hold,
        "const cp = require('node:child_process'); const real = cp.spawn;\n" +
          'cp.spawn = (...a) => { const c = real(...a); const t = Date.now(); while (Date.now() - t < 300); return c; };\n' +
          "require('node:module').syncBuiltinESMExports();\n"
      );
      const s = start('echo $$ > "$W.t"; mv "$W.t" "$W"; kill -TERM $PPID; exec sleep 60', { direct: true, preload: hold });
      const pid = await s.worker();
      const r = await s.ended;
      ok('a signal right after the start of the step still stops the step', r.code === 143 && !alive(pid), JSON.stringify(r));
    }
    {
      /* `npm` as ONE process: it ends on the signal at once, so its own exit arrives while the stop runs. */
      const s = start('echo $$ > "$W.t"; mv "$W.t" "$W"; exec sleep 60', { direct: true });
      const pid = await s.worker();
      s.p.kill('SIGTERM');
      const r = await s.ended;
      ok('the first end wins: a step of one process keeps the code of the signal', r.code === 143 && !alive(pid), JSON.stringify(r));
    }
    {
      const s = start(`${STUBBORN}\nwait`);
      const pid = await s.worker();
      s.p.kill('SIGTERM');
      await s.ended;
      ok('a worker that ignores SIGTERM is killed after the grace', await until(() => !alive(pid), GRACE_MS + 2500));
    }
    {
      const s = start(`${WORKER}\nwhile echo line; do sleep 0.05; done 2>/dev/null\nexit 1`, { stdio: ['ignore', 'pipe', 'ignore'] });
      const pid = await s.worker();
      s.p.stdout.destroy();
      await s.ended;
      ok('a closed output pipe leaves no silent worker', await until(() => !alive(pid), 2500));
    }
    {
      const s = start(`${WORKER}\nexit 7`);
      const pid = await s.worker();
      const r = await s.ended;
      ok('a step that ends by itself leaves no worker', !alive(pid));
      /* A subset run exits 2 only when it is green, so 7 is the code of the step. */
      ok('the exit code of the step reaches the runner', r.code === 7, JSON.stringify(r));
    }
    {
      const s = start('exit 0');
      const t0 = Date.now();
      ok('CONTROL · a green step stays green (a subset run exits 2)', (await s.ended).code === 2);
      ok('CONTROL · an empty group costs no grace', Date.now() - t0 < GRACE_MS, `${Date.now() - t0} ms`);
    }
    {
      const r = spawnSync(process.execPath, [SELF, '1', 'typecheck'], { encoding: 'utf8', env: { ...process.env, PATH: join(dir, 'bin1') } });
      ok('a wrong runner pid starts nothing', r.status === 1 && r.stdout === '', JSON.stringify(r.stdout));
    }
  } finally {
    for (const pid of left) {
      try {
        if (alive(pid)) process.kill(pid, 'SIGKILL');
      } catch {
        /* it ended between the two calls */
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(fail ? `✗ ${fail} of ${n} selftests FAILED` : `✓ all ${n} selftests passed`);
  process.exit(fail ? 1 : 0);
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--selftest') await selftest();
  else {
    refuseUnknownArgvOrExit(argv, { positional: true }, { tool: 'tools/run-step.mjs', modes: USAGE });
    const o = parseStepArgv(argv);
    if (!o) {
      console.error(USAGE);
      process.exit(2);
    }
    main(o);
  }
}
