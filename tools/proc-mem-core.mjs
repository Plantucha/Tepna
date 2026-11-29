// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// proc-mem-core.mjs — what a process HOLDS, read from `/proc/<pid>/status`, for any pid.
//
// ════════════════════════════════════════════════════════════════════════════════════════════════
// WHY THIS EXISTS, AND WHY IT IS NOT `MemoryPeak`
//
// systemd's `MemoryPeak` is the CGROUP's `memory.peak`. It charges reclaimable page cache to the
// unit, so it over-reads what a process's own footprint is by an amount that is NOT A RATIO:
// measured on vigil over 2 038 samples, cgroup-peak ÷ `VmHWM` ran 0.78x to 8.41x across six
// segments of ONE daemon (residue `2026-09-23-memorypeak-is-a-cgroup-figure`). So no arithmetic
// carries a cgroup figure to a held one, and the fleet's 8 GB per-consumer rule (owner standing
// rule 2026-09-15) cannot be judged against one at all.
//
// `VmHWM` is the kernel's high-water mark for one process's resident set. It NEEDS NO SAMPLER: the
// kernel keeps the maximum, so one read reports the whole run. `VmSwap` carries no high-water at
// all, so the only honest figure there is the largest value SAMPLED, and the sample count travels
// beside it — a maximum over three samples is not a peak.
//
// ⚠️ WHY THIS IS A CORE MODULE RATHER THAN A SECOND COPY. `corpus-tier.mjs` grew this reader first
// and hardcoded `/proc/self/status`. `mutate.mjs` needs the same reader for its WORKERS, which are
// other pids. A second copy of a memory threshold is the drift `CLAUDE.md` warns about for any
// two-copy figure, and `mutation-crawl.mjs:70` records the measured cost of exactly that mistake
// for the `--jobs` default. So the reader moved here and the pid became an argument.
//
// §∅ ABSENCE IS NULL. A field `/proc` did not name is `null` WITH A REASON, never 0: a memory
// figure of 0 reads as a measurement, and "I could not look" is not "it held nothing".
// ════════════════════════════════════════════════════════════════════════════════════════════════
import { readFileSync } from 'node:fs';

export const MEM_FIELDS = ['VmHWM', 'VmRSS', 'VmSwap'];

/* `self` rather than `process.pid` for the default: `/proc/self` is what the kernel resolves for
   the reader, so it stays correct inside a fork that has not yet re-read its own pid. */
export function statusPath(pid) {
  return pid === undefined || pid === null || pid === 'self' ? '/proc/self/status' : `/proc/${pid}/status`;
}

/* Pure. `source` only names the file in the reason, so a caller may parse captured text. */
export function parseProcMem(text, source = '/proc/self/status') {
  const kb = {};
  for (const f of MEM_FIELDS) {
    const m = new RegExp(`^${f}:[ \\t]+(\\d+) kB$`, 'm').exec(text);
    kb[f] = m ? Number(m[1]) : null;
  }
  const absent = MEM_FIELDS.filter((f) => kb[f] === null);
  return {
    hwmKb: kb.VmHWM,
    rssKb: kb.VmRSS,
    swapKb: kb.VmSwap,
    absent,
    reason: absent.length ? `${source} names no ${absent.join(', ')}` : null
  };
}

/* An exited process has no `/proc` entry, and that is the NORMAL end of sampling a child — the
   reason says so by code (`ENOENT`) rather than reading as a zero. */
export function readProcMem(pid) {
  const source = statusPath(pid);
  try {
    return parseProcMem(readFileSync(source, 'utf8'), source);
  } catch (e) {
    return { hwmKb: null, rssKb: null, swapKb: null, absent: MEM_FIELDS.slice(), reason: `${source} unreadable: ${e.code ?? e.message}` };
  }
}

export function newMemAcc() {
  return { samples: 0, vmHWMKb: null, vmRSSMaxKb: null, vmSwapMaxKb: null, reason: null };
}

/* The max over `VmHWM` is a belt: the kernel promises it is monotonic, and this does not depend on
   the promise. The max over `VmSwap` is the measurement itself. A sample that carried a reason
   keeps that reason on the accumulator, so a run that lost its instrument cannot read as a clean
   one. */
export function memFold(acc, s) {
  acc.samples++;
  const up = (cur, next) => (next === null ? cur : cur === null ? next : Math.max(cur, next));
  acc.vmHWMKb = up(acc.vmHWMKb, s.hwmKb);
  acc.vmRSSMaxKb = up(acc.vmRSSMaxKb, s.rssKb);
  acc.vmSwapMaxKb = up(acc.vmSwapMaxKb, s.swapKb);
  if (s.reason) acc.reason = s.reason;
  return acc;
}

export const memMiB = (kb) => (kb === null ? 'null' : (kb / 1024).toFixed(1));

/* ── THE POOL FIGURE, WHICH IS A DIFFERENT CLAIM FROM EVERY FIGURE ABOVE ────────────────────────
   A per-process `VmHWM` maximum answers "did ANY ONE worker breach the rule". It cannot answer
   "did the POOL", because the workers peak at different moments and a maximum never adds them.
   An INSTANTANEOUS SUM answers the pool question and is wrong in the other direction: it never
   sees the overlap between two workers that peaked between samples. `mutate.mjs:243` carries the
   measurement — 16 workers summed 7.88 GB by `ps` snapshot against a 16.57 GB cgroup peak.

   So this fold keeps the sum at the sample where the sum was LARGEST, and it keeps the sample
   count and the live-pid count of that sample beside it. Both figures ship, each labelled with
   what it is wrong about. Neither may be quoted alone. */
export function newPoolAcc() {
  return { samples: 0, peakSumRssKb: null, peakSumAtLive: null, maxWorkerHWMKb: null, reason: null };
}

/* `rows` is one `readProcMem` result per live pid, for ONE instant. A row whose `rssKb` is null
   contributes nothing to the sum and is not counted live: it is a pid that had already exited, or
   an instrument that failed, and either way it held nothing we can state. */
export function poolFold(acc, rows) {
  acc.samples++;
  let sum = null;
  let live = 0;
  for (const r of rows) {
    if (r.rssKb !== null) {
      sum = (sum ?? 0) + r.rssKb;
      live++;
    }
    if (r.hwmKb !== null) acc.maxWorkerHWMKb = acc.maxWorkerHWMKb === null ? r.hwmKb : Math.max(acc.maxWorkerHWMKb, r.hwmKb);
    /* An ENOENT on an exited child is the normal end of sampling, so it must NOT poison the
       accumulator's reason the way a real instrument failure does. */
    if (r.reason && !/unreadable: ENOENT$/.test(r.reason)) acc.reason = r.reason;
  }
  if (sum !== null && (acc.peakSumRssKb === null || sum > acc.peakSumRssKb)) {
    acc.peakSumRssKb = sum;
    acc.peakSumAtLive = live;
  }
  return acc;
}
