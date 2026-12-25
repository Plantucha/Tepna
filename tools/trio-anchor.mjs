// Tepna — tools/trio-anchor.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
import { closeSync, openSync, readSync, statSync } from 'node:fs';

/* ── t0 COMES FROM THE FILE'S FIRST DATA ROW, NOT ITS NAME (residue 2026-09-22-capture-filename-stamp-
   disagrees-with-content) ──────────────────────────────────────────────────────────────────────────
   The filename stamp is the capture SESSION's start (`capture.py` takes `started = _now()` before the
   connect and every stream of the session shares it). It is honest about the session and is NOT the
   start of the data: a Polar connection can stream HR from the morning while its PMD streams (PPG /
   ACC / PPI) only begin that night. Measured 2026-09-22 over 5660 ingestable box files: 67 disagree by
   more than 5 min, ZERO in the other direction (the name is never later than the data — so this is not
   a clock error), and 10 files across 4 sessions land in the WRONG NIGHT under `nightKeyOf`, which
   shifts by 12 h. One of those is a whole night: 2026-08-24's Verity session is named 05:23 and holds
   6.1 h of PPG from 22:22 — the fold for that night was committed with no PpgDex leg at all, because
   its only wrist recording was filed under 08-23.

   This tool was already ASYMMETRIC about it: `t0` came from the name while `endOf` reads the file's
   TAIL. So it opens the file anyway and the fix costs one head read — the mirror of `endOf`.

   ⚠️ THE `.dat` EXCEPTION IS NOT AN OVERSIGHT. The O2Ring's onboard binary carries NO per-row stamps:
   `endOf` derives its end as `t0 + n × 1000` FROM the name, so the name is the only time that file has.
   A `.dat` therefore keeps the filename stamp, and so does any file whose head cannot be read or whose
   rows carry no parsable stamp — the name is the fallback, never a fabricated instant (§∅).
   Captured bytes stay immutable: nothing here renames a file. */
export const startOf = (rec) => {
  if (rec.kind === 'dat') return null; // no per-row stamps: the name is all this format has
  let fd;
  try {
    fd = openSync(rec.full, 'r');
    const size = statSync(rec.full).size;
    const n = Math.min(65536, size);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, 0); // the HEAD — endOf reads the same window at the tail
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (const line of lines) {
      const l = line.trim();
      if (!l || l.startsWith('#')) continue; // `# timebase=…` and the column header are not rows
      const first = l.split(/[;,]/)[0].trim();
      // the same two stamp shapes `endOf` reads, in the same order (Clock Contract rules 3 and 4)
      let m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(first);
      if (m) return utc(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
      m = /^(\d{2}):(\d{2}):(\d{2})\s+(\d{2})\/(\d{2})\/(\d{4})/.exec(first);
      if (m) return utc(+m[6], +m[5], +m[4], +m[1], +m[2], +m[3]);
    }
  } catch {
    /* unreadable head → the filename stamp stands */
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return null;
};

/* The record's t0 and its night key, from content where the format has it. `named` is kept so a
   consumer can see the disagreement rather than having it silently resolved (§∅ P5 clause 2 — a
   disagreement is itself a finding), and `contentT0` says which of the two this record is keyed on. */
export const anchoredRec = (rec) => {
  const content = startOf(rec);
  if (content == null || Math.abs(content - rec.t0) <= 0) return { ...rec, named: rec.t0, contentT0: false };
  return { ...rec, t0: content, named: rec.t0, contentT0: true };
};
/* The Clock Contract instant for the components AS WRITTEN — the same floating-UTC rule trio-batch's
   own `utc` applies (§1: a no-zone vendor stamp is encoded with Date.UTC, never a local Date). */
export function utc(y, mo, d, h, mi, s) {
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/* ── THE NIGHT IS THE MERGED MEASURE OF ITS SESSIONS (residue
   2026-09-29-fold-session-merge-rule-is-module-local-to-trio-batch) ─────────────────────────────────
   Moved here from `trio-batch.mjs`, which runs its night loop at import and so cannot export anything a
   second tool can load. `cvhr-fold-rescore.mjs` re-derived these and proved equivalence against 23
   committed rows; it now imports the fold's own rule. Windows are `[t0, tEnd]` floating-ms pairs; an
   absent window (null) is dropped, never merged as a zero (§∅). Pure: no I/O. */
export function mergeIv(windows) {
  const out = [];
  for (const [s, e] of windows.filter(Boolean).sort((a, b) => a[0] - b[0])) {
    if (out.length && s <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], e);
    else out.push([s, e]);
  }
  return out;
}
export function ivIntersect(A, B) {
  const out = [];
  let i = 0,
    j = 0;
  while (i < A.length && j < B.length) {
    const s = Math.max(A[i][0], B[j][0]),
      e = Math.min(A[i][1], B[j][1]);
    if (e > s) out.push([s, e]);
    if (A[i][1] < B[j][1]) i++;
    else j++;
  }
  return out;
}
export const ivSpan = (A) => A.reduce((t, [s, e]) => t + (e - s), 0);

/* Every record of a stream that touches the night's merged anchor — not the single best one. A record
   contributing zero overlap is dropped (a daytime capture is not this night's sleep). `ivOf(rec)` gives
   the record's `[t0, tEnd]`. Returns null when there are no records or no anchor, else the kept records
   (the caller's own objects, input order) and the merged kept set's overlap with the anchor in ms. */
export function concurrentWith(arr, anchorIv, ivOf) {
  if (!arr.length || !anchorIv.length) return null;
  const kept = arr.filter((r) => ivSpan(ivIntersect(mergeIv([ivOf(r)]), anchorIv)) > 0);
  return { kept, overlapMs: ivSpan(ivIntersect(mergeIv(kept.map(ivOf)), anchorIv)) };
}

/* ── THE STORED RING FILE OF `capture-host` (residue 2026-12-24-trio-batch-does-not-read-the-stored-
   ring-file-of-the-capture-host) ───────────────────────────────────────────────────────────────────
   `capture-host/pull_session.py` writes `Wellue_O2Ring-S_<stamp>_STORED.dat`, with no device id. The id
   is therefore optional here. The stamp is the ring's OWN session start. */
const RE_STORED_RING = /^Wellue_O2Ring-S_(?:[^_]+_)?(\d{14})_STORED\.dat$/;
export const storedRingStamp = (name) => {
  const m = RE_STORED_RING.exec(name);
  return m ? m[1] : null;
};

/* The 10-byte head of the ring's native binary, the same rule as `OxyDex.isO2RingBin` (the planner loads
   no DSP). `capture-host` keeps a pull of another format under the same name, and the compute step throws
   on one, so one such file beside a good CSV would cost the night its OxyDex leg. */
const RING_HEAD = [0x01, 0x03, 0, 0, 0, 0, 0, 0, 0x04, 0];
export const isRingBinary = (full) => {
  let fd;
  try {
    fd = openSync(full, 'r');
    const buf = Buffer.alloc(40);
    return readSync(fd, buf, 0, 40, 0) === 40 && RING_HEAD.every((b, i) => buf[i] === b);
  } catch {
    return false; // an unreadable file is not a recording this fold can use
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};

/* ONE RECORDING IS ONE ANCHOR. The live CSV carries the CONNECT time in its name and the stored file
   carries the ring's session start, so equal stamps cannot pair the two. Time can: a finger wears one
   ring, so a stored file that overlaps a ring CSV holds a recording the night has already. The CSV
   stays, as it does for the vendor pair, because its clock is the host's and the stored file's clock is
   the ring's own. `csvs` holds the ring CSVs of EVERY night: a pair can straddle the noon night key.
   Only records with `stored: true` are judged. Returns the kept records in input order, and one entry
   per left-out file with its reason, so the caller prints each one. */
export function splitStoredRing(recs, csvs, ivOf, readable = (r) => isRingBinary(r.full)) {
  const csvIv = mergeIv(csvs.map(ivOf));
  const kept = [];
  const out = [];
  for (const rec of recs) {
    if (!rec.stored) {
      kept.push(rec);
      continue;
    }
    const iv = mergeIv([ivOf(rec)]);
    const spanMs = ivSpan(iv);
    if (!(spanMs > 0) || !readable(rec)) {
      out.push({ rec, reason: 'no-readable-samples', spanMs: null, overlapMs: null });
      continue;
    }
    const overlapMs = ivSpan(ivIntersect(iv, csvIv));
    if (overlapMs > 0) out.push({ rec, reason: 'ring-csv-overlaps', spanMs, overlapMs });
    else kept.push(rec);
  }
  return { kept, out };
}
