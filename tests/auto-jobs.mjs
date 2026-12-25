/*
 * auto-jobs.mjs — the shard count for run-tests --jobs=auto, from CPU count and free memory
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 */
/* autoJobs — the shard count for `run-tests --jobs=auto`.
   The count was CPU only (min(8, cpus-1)), never free memory. On 2026-12-02 14:21Z four full gates
   ran at once, available memory fell from 22 GB to 4 GB in 10 min, and systemd-oomd killed herdr.service
   with every bird in it. The count now also fits (MemAvailable - RESERVE_BYTES) / SHARD_BYTES,
   so the box keeps RESERVE_BYTES for the other birds. The floor stays MIN_JOBS: a low reading slows a
   gate and never stops it. An unreadable memory reading (null, NaN) falls back to the CPU rule.

   THE CAP OF THE UNIT IS A SECOND LIMIT. `freemem()` reads the box. On 2026-12-24 01:22Z a gate under
   `MemoryMax=8G`, on a box with 20 GB available, got 8 shards, and the kernel killed it at the cap. The same
   gate under 10G finished. RESERVE_BYTES is for the other birds, so it does not apply inside a unit. One
   SHARD_BYTES stays free there for the parent processes and for a child that a test starts.

   THE COST OF ONE SHARD IS MEASURED. It was 1 GB, from one gate of 8.0 GB with 8 shards. The kernel then
   stopped two gates in the test step: 3 shards under 5G at 2026-12-24 23:36Z, and 5 shards under 7G at
   23:48Z. A shard peaked at 1.4 to 1.6 GB with 3 shards and with 5, the parents used 0.3 to 0.7 GB, and the largest
   child of a test used 1.1 GB. A run with 3 shards under 8G finished with a peak of 6.1 GB. Those runs now
   get 2 shards under 5G, and 3 under 7G. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, freemem, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SHARD_BYTES = Math.round(1.6 * 1024 ** 3);
export const RESERVE_BYTES = 4 * 1024 ** 3;
export const MIN_JOBS = 2;
export const MAX_JOBS = 8;

export function autoJobs(nCpu, availBytes, unitBytes = null) {
  const byCpu = Math.min(MAX_JOBS, (Number.isFinite(nCpu) ? nCpu : MIN_JOBS + 1) - 1);
  const byMem = Number.isFinite(availBytes) ? Math.floor((availBytes - RESERVE_BYTES) / SHARD_BYTES) : Number.POSITIVE_INFINITY;
  const byUnit = Number.isFinite(unitBytes) ? Math.floor(unitBytes / SHARD_BYTES) - 1 : Number.POSITIVE_INFINITY;
  return Math.max(MIN_JOBS, Math.min(byCpu, byMem, byUnit));
}

/**
 * The bytes that this process can still use below the memory cap of its own cgroup (v2), or null with no cap.
 * A cap on a parent slice binds too, so each level up to the root is read and the smallest figure wins.
 * `memory.current` holds file cache that the kernel drops first, so `inactive_file` counts as free.
 * A cap with no readable use gives the cap itself: the cap is known, the use is not.
 */
export function unitAvailBytes(procCgroup = '/proc/self/cgroup', root = '/sys/fs/cgroup') {
  const read = (f) => {
    try {
      return readFileSync(f, 'utf8').trim();
    } catch {
      return null; // no such file on this box or at this level: it states no cap
    }
  };
  const bytes = (t) => (t !== null && /^\d+$/.test(t) ? Number(t) : null);
  const own = /^0::(\/.*)$/m.exec(read(procCgroup) ?? '');
  if (!own) return null;
  const parts = own[1].split('/').filter(Boolean);
  let least = null;
  for (let n = parts.length; n >= 0; n--) {
    const dir = path.join(root, ...parts.slice(0, n));
    const cap = bytes(read(path.join(dir, 'memory.max')));
    if (cap === null) continue;
    const cache = /^inactive_file (\d+)$/m.exec(read(path.join(dir, 'memory.stat')) ?? '');
    const used = bytes(read(path.join(dir, 'memory.current')));
    const free = used === null ? cap : Math.max(0, cap - Math.max(0, used - (cache ? Number(cache[1]) : 0)));
    if (least === null || free < least) least = free;
  }
  return least;
}

/** The two paths are for the selftest; each caller leaves them out. */
export function autoJobsHere(procCgroup, root) {
  return autoJobs(cpus().length, freemem(), unitAvailBytes(procCgroup, root));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href && process.argv.includes('--selftest')) {
  const G = 1024 ** 3;
  let n = 0;
  const eq = (a, b, m) => {
    if (a !== b) throw new Error(`${m}: ${a} !== ${b}`);
    n++;
  };
  eq(autoJobs(24, 30 * G), 8, 'a large box with free memory keeps 8');
  eq(autoJobs(4, 30 * G), 3, 'a small CPU count still decides');
  eq(autoJobs(24, 10 * G), 3, '10 GB free gives 3 shards after the 4 GB reserve');
  eq(autoJobs(24, 4.5 * G), 2, 'the floor holds when memory is low');
  eq(autoJobs(24, 0), 2, 'zero free memory gives the floor, never zero');
  eq(autoJobs(24, 12 * G), 5, 'the fleet floor of 12 GB gives 5');
  eq(autoJobs(24, 16.9 * G), 8, 'about 17 GB free gives 8');
  eq(autoJobs(24, 16.7 * G), 7, 'just under that gives 7');
  eq(autoJobs(24, null), 8, 'an unread memory figure falls back to the CPU rule');
  eq(autoJobs(24, Number.NaN), 8, 'NaN memory falls back to the CPU rule');
  eq(autoJobs(Number.NaN, 30 * G), 2, 'an unread CPU count gives the floor');
  eq(Number.isInteger(autoJobsHere()) && autoJobsHere() >= MIN_JOBS, true, 'this box reads an integer at or above the floor');

  eq(autoJobs(24, 20 * G, 4.8 * G), 2, 'the 5 GB unit that the kernel stopped with 3 shards gives 2');
  eq(autoJobs(24, 20 * G, 6.8 * G), 3, 'the 7 GB unit that the kernel stopped with 5 shards gives 3');
  eq(autoJobs(24, 20 * G, 7.8 * G), 3, 'an 8 GB unit gives the 3 shards that finished there');
  eq(autoJobs(24, 20 * G, 10 * G), 5, 'a unit cap of 10 GB gives 5');
  eq(autoJobs(24, 20 * G, 14.5 * G), 8, 'a unit cap of 14.5 GB gives 8');
  eq(autoJobs(24, 20 * G, 14.3 * G), 7, 'just under that gives 7');
  eq(autoJobs(24, 9 * G, 14 * G), 3, 'a box with less room than the unit still decides');
  eq(autoJobs(24, 20 * G, 0), 2, 'a unit at its cap gives the floor');
  eq(autoJobs(24, 20 * G, null), 8, 'no unit cap leaves the box rule');

  /* The reader, over made-up trees: a cap cannot be set on the test process itself. */
  const tmp = mkdtempSync(path.join(tmpdir(), 'auto-jobs-'));
  try {
    let k = 0;
    const avail = (own, levels) => {
      const root = path.join(tmp, `t${k++}`);
      mkdirSync(root);
      for (const [dir, files] of Object.entries(levels)) {
        mkdirSync(path.join(root, dir), { recursive: true });
        for (const [f, t] of Object.entries(files)) writeFileSync(path.join(root, dir, `memory.${f}`), `${t}\n`);
      }
      writeFileSync(path.join(root, 'self'), own);
      return unitAvailBytes(path.join(root, 'self'), root);
    };
    const own = '0::/user.slice/a.scope\n';
    const none = { max: 'max', current: 5 * G };
    eq(avail(own, { 'user.slice/a.scope': { max: 8 * G, current: G }, 'user.slice': none }), 7 * G, 'the own cap, less the use');
    eq(avail(own, { 'user.slice/a.scope': none, 'user.slice': { max: 6 * G, current: 2 * G } }), 4 * G, 'a cap on the parent slice binds');
    eq(avail(own, { 'user.slice/a.scope': { max: 3 * G, current: G }, 'user.slice': { max: 20 * G, current: G } }), 2 * G, 'the smallest figure wins, own below parent');
    eq(avail(own, { 'user.slice/a.scope': { max: 9 * G, current: G }, 'user.slice': { max: 6 * G, current: 5 * G } }), G, 'the smallest figure wins, parent below own');
    eq(
      avail(own, { 'user.slice/a.scope': { max: 8 * G, current: 5 * G, stat: `anon ${G}\ninactive_file ${3 * G}\nactive_file ${G}` } }),
      6 * G,
      'inactive file cache counts as free, active cache does not'
    );
    eq(avail(own, { 'user.slice/a.scope': { max: 8 * G } }), 8 * G, 'a cap with an unread use gives the cap');
    eq(avail(own, { 'user.slice/a.scope': { max: 2 * G, current: 3 * G } }), 0, 'a use above the cap gives 0, never less');
    eq(avail(own, { 'user.slice/a.scope': none, 'user.slice': none }), null, 'no cap at any level is null');
    eq(avail('4:memory:/a.scope\n', { 'a.scope': { max: G, current: 0 } }), null, 'a cgroup v1 line alone states no cap');
    /* The call site: without the unit figure this box gives its own count, which is above the floor on 4 CPUs and 7 GB. */
    writeFileSync(path.join(tmp, 'self'), '0::/full.scope\n');
    mkdirSync(path.join(tmp, 'full.scope'));
    writeFileSync(path.join(tmp, 'full.scope', 'memory.max'), '0\n');
    eq(autoJobsHere(path.join(tmp, 'self'), tmp), MIN_JOBS, 'the count of this process obeys the cap of its unit');
    eq(unitAvailBytes(path.join(tmp, 'absent'), tmp), null, 'a box with no cgroup file states no cap');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`auto-jobs: all ${n} selftests passed`);
}
