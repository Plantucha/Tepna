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
   with every bird in it. One `npm run check` measured 8.0 GB peak in its own scope with 8 shards, so a
   shard costs about SHARD_BYTES. The count now also fits (MemAvailable - RESERVE_BYTES) / SHARD_BYTES,
   so the box keeps RESERVE_BYTES for the other birds. The floor stays MIN_JOBS: a low reading slows a
   gate and never stops it. An unreadable memory reading (null, NaN) falls back to the CPU rule. */
import { cpus, freemem } from 'node:os';
import { pathToFileURL } from 'node:url';

export const SHARD_BYTES = 1024 ** 3;
export const RESERVE_BYTES = 4 * 1024 ** 3;
export const MIN_JOBS = 2;
export const MAX_JOBS = 8;

export function autoJobs(nCpu, availBytes) {
  const byCpu = Math.min(MAX_JOBS, (Number.isFinite(nCpu) ? nCpu : MIN_JOBS + 1) - 1);
  const byMem = Number.isFinite(availBytes) ? Math.floor((availBytes - RESERVE_BYTES) / SHARD_BYTES) : Number.POSITIVE_INFINITY;
  return Math.max(MIN_JOBS, Math.min(byCpu, byMem));
}

export function autoJobsHere() {
  return autoJobs(cpus().length, freemem());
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
  eq(autoJobs(24, 10 * G), 6, '10 GB free gives 6 shards after the 4 GB reserve');
  eq(autoJobs(24, 4.5 * G), 2, 'the floor holds when memory is low');
  eq(autoJobs(24, 0), 2, 'zero free memory gives the floor, never zero');
  eq(autoJobs(24, 12 * G), 8, 'the fleet floor of 12 GB still gives 8');
  eq(autoJobs(24, 11.99 * G), 7, 'just under 12 GB gives 7');
  eq(autoJobs(24, null), 8, 'an unread memory figure falls back to the CPU rule');
  eq(autoJobs(24, Number.NaN), 8, 'NaN memory falls back to the CPU rule');
  eq(autoJobs(Number.NaN, 30 * G), 2, 'an unread CPU count gives the floor');
  eq(Number.isInteger(autoJobsHere()) && autoJobsHere() >= MIN_JOBS, true, 'this box reads an integer at or above the floor');
  console.log(`auto-jobs: all ${n} selftests passed`);
}
