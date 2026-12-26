#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * ppg-fusion-e3.mjs — PPGDEX-ALGORITHM-DEEP-DIVE §6 experiment E-3
 * ------------------------------------------------------------------------------------------------
 * §3.1 REFUTED waveform-level fusion of the three optical channels: out-of-sample it scored 0.95x
 * (mean-of-3), 0.95x (PCA-1) and 0.97x (GEV beamformer) against simply selecting the best single
 * channel, and on foot-to-foot PPI sd it lost outright. One residual kept it open:
 *
 *     "One dossier measurement scoring *timing* on a much weaker detector favoured fusion; it may only
 *      show that fusion rescues a weak detector. If ever revisited, score on PPI jitter with the
 *      SHIPPED detector, nothing else."
 *
 * That is this tool, and the wording is a constraint rather than a preference: fusion "winning" on a
 * weak detector is not evidence about the pipeline that ships. So every variant here is detected with
 * the shipped `detectBeats`, and scored against paired H10 chest ECG on the endpoint the suite
 * actually cares about — PPI-jitter sd — with PPV and recall beside it so a variant cannot buy jitter
 * by dropping the beats it finds hard.
 *
 * VARIANTS
 *   consensus   the shipped 3-LED vote (`consensusBeats`) — what actually ships, the real baseline
 *   single      the best single channel alone (`pickChannel`'s reference) — §3.1's comparator
 *   mean3       per-channel z-normalised mean of the three band-passed waveforms
 *   pca1        first principal component across the three channels (power iteration on the 3x3
 *               covariance), which is §3.1's PCA-1
 *
 * POLARITY IS A PREREQUISITE, NOT A DETAIL. Averaging or projecting channels that disagree in sign
 * CANCELS the pulse — on the three real nights where one LED's polarity was inferred opposite (E-5),
 * a naive mean-of-3 destroys the very signal it is meant to strengthen. The shipped
 * `applyConsensusPolarity` pass is therefore applied before any fusion, so this measures fusion rather
 * than measuring the polarity bug. Nights are flagged where it acted.
 *
 * WHY √3 WAS NEVER AVAILABLE (§3.1): the noise-band inter-channel correlation is rho = 0.942-0.987, so
 * the coherent-averaging gain is 10*log10(3/(1+2*rho)) = 0.16 dB, not 4.77 dB. Three co-located
 * photodiodes see the same noise.
 *
 * MEASURED 2026-08-04 — §3.1's refutation STANDS, and one of its expectations does not. On SLEEP
 * nights (the regime the promotion bar is about) fusion is a wash: mean-of-3 +0.03 ms and PCA-1
 * +0.02 ms against the shipped consensus, i.e. 1.003x. Across ALL nights fusion appears to win by
 * 0.94 ms (0.956x) — but that gain lives entirely in daytime/motion segments where PPV is 60-90 % and
 * nothing could promote anyway. That is the same shape as §3.2's ambient result, whose apparent gains
 * also came only from daytime files, and it is precisely the "fusion rescues a weak signal" artifact
 * the residual warned about. The residual is CLOSED.
 *
 * The expectation that does NOT hold: §3.1 found the GEV beamformer collapsing to
 * [0.0006, 0.0397, -0.9992] — "it rediscovers channel selection". PCA-1 does not do that here. Its
 * weights are [0.577, 0.577, 0.577] = 1/sqrt(3) on EVERY night, so PCA-1 rediscovers the equal-weight
 * MEAN, and mean-of-3 and PCA-1 produce identical beat trains. That is itself a confirmation of the
 * rho = 0.94-0.99 figure: when channels are near-collinear the leading eigenvector is their average.
 * GEVD collapsing onto one channel is a property of that estimator, not of the geometry.
 *
 * SHIPPED CODE ONLY for parsing, detection, feet and the reference; the ONLY new code is the fusion
 * itself, exercised corpus-free by `--selftest`.
 *
 * USAGE
 *   node tools/ppg-fusion-e3.mjs --dir <captures> [--device verity] [--max-nights 20]
 *   node tools/ppg-fusion-e3.mjs --selftest
 *   node tools/ppg-fusion-e3.mjs --verdict-sample   # the population verdict the adoption gate reads
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */
import vm from 'node:vm';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { EPOCH_MS, MAX_LAG_MS, median, quantile, hrEnvelope, envelopeLagMs, refineLagByMatch, matchBeats, refinePeaks, ppiJitterMs } from './ppi-match.mjs';
import { coverageIdentity, dedupeByIdentity, gitCommitOf, notCovered, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { dissentStampOf, dissentTallyLine } from './consensus-dissent-core.mjs';
import { rPeakTimesOnAxis } from './pat-matchrate-strict.mjs';
/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the detectors
   below as signal — a flat rail is a plausible diastole, and no reader can tell it from one.
   `readRunsSidecar` names which of four things happened per stream, and the tally prints beside the
   numbers: §∅, reduced coverage annotates, and an ABSENT sidecar is validity UNKNOWN for that
   stream, never a clean one. Most of this corpus predates the writer, so most streams read `absent`
   and parse exactly as they did before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d;
};
const SELFTEST = has('--selftest');
const DIR = opt('--dir', null);
const DEVICE = String(opt('--device', 'verity')).toLowerCase();
const PPG_UNIT = `${DEVICE} PPG files`;
const MAX_NIGHTS = +opt('--max-nights', 20);
/* Sleep filter, same crude rule as the sibling tools: starts 20:00-04:00 and runs >=4 h, from the
   filename stamp and duration — not a stage call. It matters here because the promotion bar (§3) and
   the deep-dive's own figures are about SLEEP; an all-nights median is dominated by daytime segments
   whose jitter is 30-40 ms and which no metric could promote on anyway. */
const SLEEP_ONLY = has('--sleep-only');
const isSleepNight = (t0Ms, durSec) => {
  /* The HOUR comes from the recording's FIRST ROW (`rec.t0Ms`, the phone stamp of the first landed
     row), not from the filename. The filename stamp is the capture SESSION's start, taken before the
     link is up, and the row `2026-09-22-filename-stamp-still-wrong-for-other-consumers` measured
     captures whose name sits up to 18.7 h before their first row. This hour decides whether
     `--sleep-only` KEEPS a night, so a session stamped at 21:00 whose stream opened at 09:00 kept a
     daytime recording, and one stamped at 18:00 whose stream opened at 23:00 dropped a night. Both
     clocks are floating wall-clock ms (Clock Contract §1), so the hour reads the same either way. */
  if (!Number.isFinite(t0Ms) || !(durSec >= 4 * 3600)) return false;
  const hh = new Date(t0Ms).getUTCHours();
  return hh >= 20 || hh < 4;
};

/* ════════════════════════════════════════ THE FUSIONS ══════════════════════════════════════════ */

/* z-normalise in place-safe fashion: fusion must not be dominated by whichever channel happens to
   carry the largest counts. Returns a plain Float32Array. */
/* 🔴 A FLAT CHANNEL IS NOT A Z-NORMALISED CHANNEL (Shrike report 473, read 2026-12-09). A channel
   carrying no signal is constant, so `v === 0`, and `|| 1e-9` turned its standard deviation into a
   floor: every sample came out exactly 0 and the dead channel joined the mean as a full member. A
   three-channel record with one dead channel then published `(live1 + live2 + 0) / 3` under the
   label "mean-of-3". The absence now answers `null`, and the fusion below counts its members. */
export function znorm(x) {
  const n = x.length;
  let s = 0;
  for (let i = 0; i < n; i++) s += x[i];
  const m = s / n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (x[i] - m) * (x[i] - m);
  const sd = Math.sqrt(v / Math.max(1, n - 1));
  if (!(sd > 0)) return null;
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = (x[i] - m) / sd;
  return y;
}

/* THE FUSION NAMES ITS MEMBERS. `meanFuse` keeps its array return for every caller that only wants
   the waveform; a caller that publishes the label "mean-of-3" reads the census instead, because the
   count of channels that carried signal is the only thing that makes the label true. */
export function meanFuseCensus(chans) {
  const z = chans.map(znorm);
  const live = z.filter((c) => c != null);
  if (!live.length) return { fused: null, members: 0, dropped: z.length, reason: 'every channel is flat, so no channel can be z-normalised' };
  const n = live[0].length;
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < live.length; c++) s += live[c][i];
    y[i] = s / live.length;
  }
  return { fused: y, members: live.length, dropped: z.length - live.length, reason: null };
}

export function meanFuse(chans) {
  return meanFuseCensus(chans).fused;
}

/* PCA-1 by power iteration on the k x k covariance of the z-normalised channels. k is 2 or 3, so the
   covariance is tiny and 64 iterations is far past convergence; no linear-algebra dependency is worth
   pulling in for a 3x3. Returns { fused, weights } — the weights are reported because §3.1's finding
   was that the beamformer "rediscovers channel selection", and a weight vector that collapses onto one
   channel says the same thing about PCA-1. */
export function pca1Fuse(chans) {
  /* A FLAT CHANNEL CARRIES NO COVARIANCE COLUMN, so it cannot sit in the eigenproblem at all —
     `znorm` now answers null for it (report 473). The fusion runs over the channels that carried
     signal and names how many it dropped; under two it refuses rather than publish a single
     channel as a beamformer output. */
  const all = chans.map(znorm);
  const z = all.filter((c) => c != null);
  const droppedFlat = all.length - z.length;
  if (z.length < 2)
    return {
      fused: null,
      weights: null,
      members: z.length,
      dropped: droppedFlat,
      reason: droppedFlat ? `${droppedFlat} of ${all.length} channel(s) are flat, so fewer than two channels can be fused` : `only ${z.length} channel(s) were offered`
    };
  const k = z.length,
    n = z[0].length;
  const cov = [];
  for (let a = 0; a < k; a++) {
    cov.push(new Float64Array(k));
    for (let b = 0; b < k; b++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += z[a][i] * z[b][i];
      cov[a][b] = s / Math.max(1, n - 1);
    }
  }
  let w = new Float64Array(k).fill(1 / Math.sqrt(k));
  for (let it = 0; it < 64; it++) {
    const nw = new Float64Array(k);
    for (let a = 0; a < k; a++) {
      let s = 0;
      for (let b = 0; b < k; b++) s += cov[a][b] * w[b];
      nw[a] = s;
    }
    let nrm = 0;
    for (let a = 0; a < k; a++) nrm += nw[a] * nw[a];
    nrm = Math.sqrt(nrm) || 1e-12;
    for (let a = 0; a < k; a++) nw[a] = nw[a] / nrm;
    w = nw;
  }
  // sign convention: make the dominant weight positive so the fused pulse keeps the channels' polarity
  let dom = 0;
  for (let a = 1; a < k; a++) if (Math.abs(w[a]) > Math.abs(w[dom])) dom = a;
  if (w[dom] < 0) for (let a = 0; a < k; a++) w[a] = -w[a];
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let a = 0; a < k; a++) s += w[a] * z[a][i];
    y[i] = s;
  }
  return { fused: y, weights: Array.from(w), members: k, dropped: droppedFlat, reason: null };
}

/* 🔴 A REFUSED EPOCH IS NOT A FUSED EPOCH (Shrike report 473, read 2026-12-09). `score` dropped a
   thin epoch and an epoch with no coarse lag with a bare `continue`, and returned three medians with
   no denominator. A file whose 39 of 40 epochs refused was scorable and printed as a fused variant.
   The census travels with the medians, so every published median names the epochs behind it. */
export function scoreCensus(parts, mid) {
  const { ppv, rec, jit, epochs, thin, noLag } = parts;
  if (!ppv.length) return null;
  return {
    ppv: mid(ppv),
    rec: rec.length ? mid(rec) : null,
    jit: jit.length ? mid(jit) : null,
    ppvN: ppv.length,
    recN: rec.length,
    jitN: jit.length,
    epochs,
    epochsScored: ppv.length,
    epochsThin: thin,
    epochsNoLag: noLag
  };
}

/* 🔴 A MEDIAN WITH NO n IS NOT A MEASUREMENT (Shrike report 473). The old printer reduced an array
   and printed the file count above it as though it were every column's n, while the recall column
   is mapped null on purpose whenever the reference epoch was empty. */
export function statLine(a, mid, qnt) {
  if (!a.length) return 'n/a (no file carried this column)';
  return `median ${mid(a).toFixed(2)}  IQR ${qnt(a, 0.25).toFixed(2)}\u2013${qnt(a, 0.75).toFixed(2)}  (n ${a.length})`;
}

/* 🔴 A PER-FILE JITTER NAMES ITS EPOCHS (Shrike report 885 S3). `scoreCensus` counted the epochs
   behind each median and the per-file line dropped the count, so one epoch of forty printed like
   forty of forty. One cell per file: the scored epochs over the epochs in the window, as a range when
   the four variants differ. */
function epochCell(s) {
  const v = Object.values(s);
  const scored = v.map((x) => x.epochsScored);
  const lo = Math.min(...scored),
    hi = Math.max(...scored);
  return `ep ${lo === hi ? lo : `${lo}-${hi}`}/${v[0].epochs}`;
}

/* 🔴 THE REFUSAL TALLY REACHES THE PAGE (Shrike report 885 F1). The tally counted every cause and no
   human line printed it, so thirty removals came out as thirty names and no cause. `null` over an
   empty tally: no line is the honest print of no removal. */
function causeLine(skips) {
  const e = Object.entries(skips).sort((a, b) => b[1] - a[1]);
  if (!e.length) return null;
  return `  removed by cause: ${e.map(([why, n]) => `${n} \u00d7 ${why}`).join(' · ')}`;
}

/* 🔴 THE LABEL NAMES THE MEMBERS THE FILES HELD (Shrike report 885 F2). The dead-channel guard reads
   flat channels only, so a record with two distinct channels fused two and printed under
   "mean-of-3". The label states the member counts the scored files carried. */
function meanLabel(members) {
  const ks = [...new Set(members)].sort((a, b) => a - b);
  if (!ks.length) return 'mean fusion (no file scored)';
  if (ks.length === 1) return `mean-of-${ks[0]} fusion`;
  return `mean fusion (${ks.map((k) => `${members.filter((m) => m === k).length} of ${k}`).join(', ')})`;
}

/* The headline difference and ratio are what E-3 is decided on, so each names its own n, and the
   ratio refuses rather than divide by a consensus median of zero or by nothing at all. */
/* ── E-3'S OWN DECISION AS A tepna.verdict/1 (Shrike 612 F1) ─────────────────────────────────────
   The question §3.1 left open, stated before the data: does mean-of-3 fusion lower the median PPI
   jitter below the SHIPPED consensus on the same files? The criterion states the refutation of
   §6.4: PASS while the fused median sits at or above the shipped one, FAIL when fusion beats it and
   the refutation falls. PCA-1 rides in the result, because the brief found it equal to the mean.
   A run that scored nothing is NOT_RUN, never a movement PASS alone. */
const Verdict = createRequire(import.meta.url)(join(dirname(fileURLToPath(import.meta.url)), '..', 'verdict.js'));
export function exitFor(status) {
  return status === 'PASS' ? 0 : status === 'FAIL' ? 1 : 2;
}
export function e3Verdict(rows, skips, producedBy) {
  const jit = (k) => rows.map((r) => r.s[k].jit).filter((v) => v != null);
  const removed = Object.values(skips).reduce((a, b) => a + b, 0);
  const n = rows.length;
  const base = {
    gate: 'experiment-e3-waveform-fusion',
    population: { eligible: n + removed, checked: n, excluded: removed },
    criterion: { name: 'mean3_jitter_delta_vs_shipped', threshold: 0, unit: 'ms', direction: 'gte' },
    evidence: ['tools/ppg-fusion-e3.mjs', 'briefs/PPGDEX-ALGORITHM-DEEP-DIVE-2026-07-21-BRIEF.md'],
    producedBy
  };
  const causes = Object.entries(skips)
    .map(([c, k]) => `${c} ${k}`)
    .join('; ');
  if (!n) return Verdict.make({ ...base, status: 'NOT_RUN', result: null, reason: `no file scored, so E-3 is not decided${causes ? ` (${causes})` : ''}` });
  const cons = jit('cons'),
    mean = jit('mean'),
    pca = jit('pca');
  const dMean = median(mean) - median(cons);
  const dPca = median(pca) - median(cons);
  const result = { mean3DeltaMs: +dMean.toFixed(3), pca1DeltaMs: +dPca.toFixed(3), consensusMedianMs: +median(cons).toFixed(3), n, removedByCause: { ...skips } };
  const stands = dMean >= 0;
  return Verdict.make({
    ...base,
    status: stands ? 'PASS' : 'FAIL',
    result,
    reason: stands ? null : 'mean-of-3 fusion lowered the median jitter below the shipped consensus, so the §6.4 refutation falls'
  });
}
/* Print the object, after `validate` passes. */
function emitE3(v) {
  const ck = Verdict.validate(v);
  if (!ck.ok) {
    console.error('E-3 verdict does not validate: ' + ck.errors.join('; '));
    process.exit(2);
  }
  console.log(JSON.stringify(v));
  return v;
}

export function deltaLine(label, jits, consJits, mid) {
  if (!jits.length || !consJits.length) return `    ${label.padEnd(5)} n/a   (this variant carried ${jits.length} file(s) and the consensus ${consJits.length})`;
  const d = mid(jits) - mid(consJits);
  const mc = mid(consJits);
  const ratio = mc > 0 ? `${(mid(jits) / mc).toFixed(3)}x` : 'refused — the consensus median is not above zero';
  return `    ${label.padEnd(5)} ${(d >= 0 ? '+' : '') + d.toFixed(2)} ms   (ratio ${ratio}, n ${jits.length} vs ${consJits.length})`;
}

/* The filename pre-filter's bound, hoisted above the selftest so a leg can read it. The block
   beside `plausiblyOverlaps` carries the derivation. */
const OVERLAP_MAX_GAP_MS = 24 * 3600 * 1000;

/* ════════════════════════════════════════════ SELFTEST ═════════════════════════════════════════ */
function selftest() {
  let fail = 0;
  const ok = (c, m) => {
    console.log((c ? '  ok   ' : '  FAIL ') + m);
    if (!c) fail++;
  };
  const n = 4096;
  const sig = new Float32Array(n),
    noise = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    sig[i] = Math.sin((2 * Math.PI * i) / 55);
    noise[i] = ((i * 2654435761) % 1000) / 500 - 1; // deterministic pseudo-noise, no Math.random
  }
  const scaled = new Float32Array(n);
  for (let i = 0; i < n; i++) scaled[i] = sig[i] * 1000; // a channel with far larger counts

  const zm = znorm(scaled);
  let mx = 0;
  for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(zm[i]));
  ok(mx < 3, 'z-normalisation removes scale, so a large-count channel cannot dominate a fusion');

  const m3 = meanFuse([sig, scaled, sig]);
  let corr = 0,
    a2 = 0,
    b2 = 0;
  for (let i = 0; i < n; i++) {
    corr += m3[i] * sig[i];
    a2 += m3[i] * m3[i];
    b2 += sig[i] * sig[i];
  }
  ok(corr / Math.sqrt(a2 * b2) > 0.99, 'mean-of-3 over the same pulse reproduces it');

  /* THE POLARITY PREREQUISITE — the reason the shipped pass runs before any fusion here. */
  const inv = new Float32Array(n);
  for (let i = 0; i < n; i++) inv[i] = -sig[i];
  const cancelled = meanFuse([sig, sig, inv]);
  let amp = 0,
    ref = 0;
  for (let i = 0; i < n; i++) {
    amp = Math.max(amp, Math.abs(cancelled[i]));
    ref = Math.max(ref, Math.abs(m3[i]));
  }
  ok(amp < ref * 0.5, `an opposite-polarity channel CANCELS the fused pulse (${amp.toFixed(2)} vs ${ref.toFixed(2)}) — polarity must be settled first`);

  const p = pca1Fuse([sig, sig, noise]);
  ok(Math.abs(p.weights[2]) < Math.abs(p.weights[0]), 'PCA-1 down-weights the noise-only channel');
  let wn = 0;
  for (const w of p.weights) wn += w * w;
  ok(Math.abs(wn - 1) < 1e-6, 'the PCA-1 weight vector is unit-norm');

  /* §3.1's actual finding: on correlated channels the projection collapses onto essentially one
     direction — "it rediscovers channel selection". Pinned so the corpus result is interpretable. */
  const nearDup = new Float32Array(n);
  for (let i = 0; i < n; i++) nearDup[i] = sig[i] + 0.01 * noise[i];
  const q = pca1Fuse([sig, nearDup, noise]);
  ok(Math.abs(q.weights[2]) < 0.2, `with two correlated channels + one noisy, PCA-1 puts ${Math.abs(q.weights[2]).toFixed(3)} on the noisy one`);

  ok(pca1Fuse([sig, sig]).weights.length === 2, 'PCA-1 works for 2 channels as well as 3');

  /* The pre-filter rejects an ECG whose NAME stamp sits past this bound from the PPG start, and the
     name-to-content error is measured rather than assumed: up to 18.7 h in the row that enumerated
     these consumers. A bound inside that error drops a true pair while claiming it cannot. */
  const MEASURED_NAME_ERROR_MS = 18.7 * 3600 * 1000;
  ok(OVERLAP_MAX_GAP_MS > MEASURED_NAME_ERROR_MS, `the pre-filter bound ${(OVERLAP_MAX_GAP_MS / 3600000).toFixed(0)} h exceeds the measured name error 18.7 h`);

  /* A WALK THAT COULD NOT READ A DIRECTORY HANDS THE REASON BACK (§∅). The old form caught every
     error and returned `[]`, which reads exactly like a directory that holds nothing. */
  const wErrs = [];
  const wOut = walk(join(ROOT, 'tools/.no-such-dir-for-the-selftest'), [], wErrs);
  ok(wOut.length === 0 && wErrs.length === 1 && !!wErrs[0].reason, `an unreadable directory leaves a named reason (${wErrs.length} collected: ${wErrs[0] ? wErrs[0].reason : 'none'})`);

  /* THE CAP RANKS FILES BY SIZE, AND THE SELFTEST PINS THAT IT IS SIZE, NOT ORDER. The flag reads
     `--max-nights`, so the one thing the reader must be able to check is what it really cuts. */
  const capIn = [
    { p: 'a', size: 10 },
    { p: 'b', size: 300 },
    { p: 'c', size: 200 }
  ];
  const capped = capIn
    .slice()
    .sort((x, y) => y.size - x.size)
    .slice(0, 2);
  ok(capped.map((f) => f.p).join('') === 'bc', `the --max-nights cap keeps the largest FILES first (${capped.map((f) => f.p).join(',')}), so two files can be one night`);

  /* ── report 473 · an absence is not a member, and a median owes its n ───────────────────── */
  const flat = new Float32Array(n); // a channel carrying no signal at all
  ok(znorm(flat) === null, 'a flat channel cannot be z-normalised, so it answers null rather than a zero vector');
  ok(znorm(sig) !== null, 'a channel that carries signal still z-normalises');

  const withDead = meanFuseCensus([sig, scaled, flat]);
  ok(withDead.members === 2 && withDead.dropped === 1, `the mean fusion names its members (${withDead.members}) and the channel it dropped (${withDead.dropped})`);
  let diluted = 0;
  const live2 = meanFuseCensus([sig, scaled]);
  for (let i = 0; i < n; i++) diluted = Math.max(diluted, Math.abs(withDead.fused[i] - live2.fused[i]));
  ok(diluted < 1e-6, `a dead channel no longer scales the fused waveform by 2/3 (max difference ${diluted.toExponential(1)})`);
  const allFlat = meanFuseCensus([flat, flat]);
  ok(allFlat.fused === null && !!allFlat.reason, `a fusion with no live channel refuses and says why (${allFlat.reason})`);

  const pcaDead = pca1Fuse([sig, scaled, flat]);
  ok(pcaDead.fused !== null && pcaDead.members === 2 && pcaDead.dropped === 1, `PCA-1 fuses the live channels and names the dropped one (${pcaDead.members}/${pcaDead.dropped})`);
  const pcaRefuse = pca1Fuse([sig, flat, flat]);
  ok(pcaRefuse.fused === null && pcaRefuse.weights === null && !!pcaRefuse.reason, `PCA-1 refuses under two live channels (${pcaRefuse.reason})`);

  const mid = (a) => {
    const s2 = [...a].sort((x, y) => x - y);
    return s2.length % 2 ? s2[s2.length >> 1] : (s2[s2.length / 2 - 1] + s2[s2.length / 2]) / 2;
  };
  const cen = scoreCensus({ ppv: [0.9], rec: [], jit: [3, 5], epochs: 40, thin: 38, noLag: 1 }, mid);
  ok(cen.epochs === 40 && cen.epochsScored === 1, `a file scored on one epoch of forty says so (${cen.epochsScored} of ${cen.epochs})`);
  ok(cen.epochsThin === 38 && cen.epochsNoLag === 1, 'the refused epochs are counted by their reason');
  ok(cen.rec === null && cen.recN === 0, 'a recall column no file carried reads null with a zero n, never a zero recall');
  ok(cen.jit === 4 && cen.jitN === 2, `the jitter median names the epochs behind it (n ${cen.jitN})`);
  ok(scoreCensus({ ppv: [], rec: [], jit: [], epochs: 40, thin: 40, noLag: 0 }, mid) === null, 'a file with no scored epoch is no row at all');

  const qnt = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))];
  ok(/\(n 3\)/.test(statLine([1, 2, 3], mid, qnt)), `a printed median carries its own n (${statLine([1, 2, 3], mid, qnt)})`);
  ok(/no file carried this column/.test(statLine([], mid, qnt)), 'an empty column says no file carried it rather than printing n/a alone');
  ok(/n 2 vs 3/.test(deltaLine('mean', [1, 2], [1, 2, 3], mid)), `the headline difference names both n (${deltaLine('mean', [1, 2], [1, 2, 3], mid)})`);
  ok(/refused/.test(deltaLine('mean', [1], [0], mid)), 'a ratio against a zero consensus median refuses rather than printing Infinity');
  ok(/n\/a/.test(deltaLine('mean', [], [1], mid)), 'a variant no file carried prints no difference at all');

  /* E-3'S OWN VERDICT (Shrike 612 F1). */
  const pb = { tool: 'tools/ppg-fusion-e3.mjs', commit: 'abcdef1' };
  const row = (cons, mean, pca) => ({ s: { cons: { jit: cons }, sing: { jit: cons }, mean: { jit: mean }, pca: { jit: pca } } });
  const v0 = e3Verdict([], { 'a parse failed': 3 }, pb);
  ok(v0.status === 'NOT_RUN' && v0.population.eligible === 3 && v0.population.excluded === 3 && Verdict.validate(v0).ok, `a run that scored nothing is NOT_RUN over the 3 it removed (${v0.status})`);
  ok(/a parse failed 3/.test(v0.reason), 'and its reason names the removals by cause');
  const wins = e3Verdict([row(10, 9, 9), row(12, 11, 11)], { x: 1 }, pb);
  ok(
    wins.status === 'FAIL' && wins.population.checked === 2 && wins.population.eligible === 3 && Verdict.validate(wins).ok,
    `a lower fused median jitter is FAIL: the refutation falls (${wins.status})`
  );
  const tie = e3Verdict([row(10, 10, 9)], {}, pb);
  ok(tie.status === 'PASS' && Verdict.validate(tie).ok, 'an equal median is PASS: fusion did not beat the shipped consensus');
  ok(tie.result.pca1DeltaMs === -1, 'and PCA-1 rides in the result without deciding');
  ok(exitFor('PASS') === 0 && exitFor('FAIL') === 1 && exitFor('NOT_RUN') === 2, 'the exit status follows the E-3 status');
  const cell = { cons: { epochsScored: 38, epochs: 40 }, sing: { epochsScored: 38, epochs: 40 }, mean: { epochsScored: 1, epochs: 40 }, pca: { epochsScored: 38, epochs: 40 } };
  ok(epochCell(cell) === 'ep 1-38/40', `a file names the epochs behind its jitter, as a range when the variants differ (${epochCell(cell)})`);
  ok(epochCell({ cons: { epochsScored: 40, epochs: 40 } }) === 'ep 40/40', 'one count when every variant scored the same epochs');
  const cl = causeLine({ 'a parse failed': 2, 'no ECG overlaps': 5 });
  ok(cl === '  removed by cause: 5 \u00d7 no ECG overlaps · 2 \u00d7 a parse failed', `the refusal tally prints, largest cause first (${cl})`);
  ok(causeLine({}) === null, 'no removal prints no cause line');
  ok(ecgDropCause({ t0Ms: null }, { peaks: [1] }) === 'the ECG file carries no start stamp', 'an ECG with no start stamp names its drop (2202 A5)');
  ok(ecgDropCause({ t0Ms: 0 }, { peaks: null }) === 'the ECG file gave no R-peaks', 'an ECG with no R-peaks names its drop (2202 A5)');
  ok(ecgDropCause({ t0Ms: 0 }, { peaks: [1] }) === null, 'CONTROL · a stamped ECG with R-peaks is kept');
  ok(meanLabel([3, 3]) === 'mean-of-3 fusion', 'three members on every file keeps the mean-of-3 label');
  ok(meanLabel([3, 2, 3]) === 'mean fusion (1 of 2, 2 of 3)', `a two-channel file changes the label (${meanLabel([3, 2, 3])})`);
  console.log(fail ? `\nselftest: ${fail} FAILURE(S)` : '\nselftest: all green');
  return fail;
}

if (SELFTEST) process.exit(selftest() ? 1 : 0);

/* THE SAMPLE THE ADOPTION GATE READS (§🧾, `tools/verdict-adoption.json`): this tool's population
   verdict over ONE FABRICATED population, listed by a closure, so the object is complete, the corpus
   is never touched and the shape cannot drift from `snapshotEntries`. */
function verdictSample() {
  const at = '2026-10-30T00:00:00Z';
  const snap = snapshotEntries('uploads/sample', { list: () => ['sample-a', 'sample-b'], unit: PPG_UNIT, at });
  return populationVerdict(snap, snap, { tool: 'tools/ppg-fusion-e3.mjs', at, evidence: ['tools/ppg-fusion-e3.mjs'] });
}
export { verdictSample };
if (has('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}
if (!DIR) {
  console.error('need --dir <captures>  (or --selftest)');
  process.exit(2);
}

/* ═══════════════════════════════════════════ CORPUS RUN ════════════════════════════════════════ */
const B = await import(join(ROOT, 'tools/build-core.js'));
const classicify = B.classicify || B.default?.classicify;
function realm(files) {
  const sb = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} };
  sb.window = sb;
  sb.globalThis = sb;
  sb.self = sb;
  sb.document = {
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ style: {}, appendChild() {} }),
    head: { appendChild() {} },
    addEventListener() {},
    documentElement: { outerHTML: '' }
  };
  sb.navigator = { userAgent: 'v' };
  sb.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = vm.createContext(sb);
  for (const f of files) vm.runInContext(classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return sb;
}
const _ppgRealm = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-registry.js', 'ppgdex-morph.js', 'ppgdex-dsp.js']);
const P = _ppgRealm.PPGDSP;
// The Clock Contract's filename parser, out of the same realm — so this tool never hand-rolls
// a stamp regex (it did, and the one it rolled skipped the range check §2.7 requires).
const DexClock = _ppgRealm.DexClock;
const E = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ecgdex-registry.js', 'ecgdex-morph.js', 'ecgdex-dsp.js']).ECGDSP;

/* A SWALLOWED EIO IS NOT AN EMPTY DIRECTORY (§∅). The catch stays, because one unreadable share must
   not throw away a corpus the rest of the tree holds, but the reason now leaves with the caller:
   reduced coverage annotates, and an empty result over nothing-read refuses below. */
function walk(d, o = [], errs = []) {
  try {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = statSync(p);
      if (st.isDirectory()) walk(p, o, errs);
      else o.push({ p, size: st.size });
    }
  } catch (e) {
    errs.push({ dir: d, reason: (e && e.code) || (e && e.message) || 'unknown' });
  }
  return o;
}
const PPG_RE = DEVICE === 'verity' ? /(?:VeritySense|Polar_Sense).*_PPG\.txt$/i : /O2Ring.*_PPG\.txt$/i;
/* THE LISTER IS THE POPULATION RULE, AND IT CARRIES A NAME ON PURPOSE. `snapshotEntries` publishes
   `rule: null` for an inline arrow (`corpus-scope.mjs:329`), which would state that nobody chose the
   rule this run applied. The unit is a FILE, not a night: `--dir` is a capture tree and not the
   `YYYY-MM-DD` root `snapshotNights` reads, so a night snapshot here would manufacture a population.
   🔴 IT MUST NOT SWALLOW AN UNREADABLE ROOT. `walk` catches every error, so a root nobody can open
   returns `[]`, and the snapshot would then publish `n: 0` — a MEASUREMENT of zero over a directory
   nothing read (§∅). The root's own readdir runs outside that catch, so the snapshot reports
   `ok: false` with the reason instead. */
function listDevicePpg(root) {
  readdirSync(root);
  const errs = [];
  const files = walk(root, [], errs);
  if (!files.length && errs.length) throw new Error(`the walk under ${root} read no file and ${errs.length} directory(ies) refused it, first: ${errs[0].dir} (${errs[0].reason})`);
  return dedupeByIdentity(files.filter((f) => PPG_RE.test(f.p))).kept.map((f) => relative(root, f.p));
}

const snap = snapshotEntries(DIR, { list: listDevicePpg, unit: PPG_UNIT });
/* 🔴 STAMP THE CODE THAT RAN, NOT THE CODE AT THE END OF THE RUN. Reading a night of PPG takes long
   enough for a commit to land in this worktree, and Node loaded this module at the start. */
const commitOf = gitCommitOf(ROOT);
const _walkErrs = [];
const all = walk(DIR, [], _walkErrs);
/* THE SAME RECORDING IS OFFERED TWICE (row 2026-11-04-a-per-file-corpus-walk-has-no-capture-identity-rule):
   two capture trees under one uploads root hold the same captures as separate files on separate
   shares, so a per-file pool gave half the corpus double weight. The rule is the shared one. */
const _ppgOffer = dedupeByIdentity(all.filter((f) => PPG_RE.test(f.p)));
const _ecgOffer = dedupeByIdentity(all.filter((f) => /H10.*_ECG\.txt$/i.test(f.p)));
/* PRINT THE DENOMINATOR. A pattern that matches nothing and a corpus that holds nothing produce the
   same silence, and only one of them is a fact about the data. */
console.log(`corpus: ${all.length} file(s) walked · ${_ppgOffer.kept.length} matched ${DEVICE} PPG · ${_ecgOffer.kept.length} paired H10 ECG`);
if (_ppgOffer.dropped.length || _ecgOffer.dropped.length)
  console.log(
    `  identity rule (basename, byte size): dropped ${_ppgOffer.dropped.length} duplicate PPG path(s) and ${_ecgOffer.dropped.length} duplicate ECG path(s); the lexicographically first path wins`
  );
if (_ppgOffer.conflicts.length) console.log(`  ∅ ${_ppgOffer.conflicts.length} basename(s) offered at DIFFERENT sizes, kept as separate recordings: ${_ppgOffer.conflicts.slice(0, 6).join(' · ')}`);
/* REDUCED COVERAGE ANNOTATES (§∅). A walk that gathered files past an unreadable subdirectory still
   describes a corpus, and the directories it could not read go out by name rather than as a count. */
if (_walkErrs.length && all.length)
  console.log(
    `  ∅ ${_walkErrs.length} directory(ies) the walk could not read, by name: ${_walkErrs
      .slice(0, 4)
      .map((e) => `${e.dir} (${e.reason})`)
      .join(' · ')}${_walkErrs.length > 4 ? ` · … (+${_walkErrs.length - 4})` : ''}`
  );
if (!_ppgOffer.kept.length) {
  /* A DISCONTINUITY REFUSES UNDER ITS OWN REASON (row 2026-11-04-a-stalled-corpus-walk-blames-the-vendor-naming).
     A walk that read nothing examined no filename, so the absence is a fact about the STORAGE. */
  console.error(`\n⊘ NO ${DEVICE.toUpperCase()} PPG FILE MATCHED under ${DIR}.`);
  if (!all.length) {
    if (_walkErrs.length) console.error(`  THE WALK READ NOTHING: ${_walkErrs.length} directory(ies) refused it, first: ${_walkErrs[0].dir} (${_walkErrs[0].reason}).`);
    else console.error('  The root is readable and holds no file at all, so no pattern could have matched.');
    console.error('  This says nothing about the corpus or the pattern. Re-run once the root reads.');
  } else {
    console.error(`  The walk read ${all.length} file(s), so this IS a statement about the PATTERN.`);
  }
  process.exit(2);
}
/* 🔴 THIS CAP COUNTS FILES, NOT NIGHTS, AND SAYS SO (row 2026-11-04-max-nights-caps-the-largest-files-not-the-nights).
   `--max-nights` ranks by byte size and cuts the file list, so one night split across two captures
   spends two of the budget and a 20-file cap can cover far fewer than 20 nights. The flag name is
   kept because seven other tools share it; the rule it applies is stated in the population line. */
const ppgs = _ppgOffer.kept
  .slice()
  .sort((a, b) => b.size - a.size)
  .slice(0, MAX_NIGHTS);
const ecgs = _ecgOffer.kept;

/* Cheap filename pre-filter: an ECG whose name stamp sits further than OVERLAP_MAX_GAP_MS from the
   PPG start cannot overlap it. A file without a parseable stamp is NOT rejected — it falls through to
   the full parse, so the filter can only save work there, never silently drop a pair.

   THE BOUND HAS TO EXCEED THE MEASURED NAME ERROR, and a 12 h bound did not. §4 ranks the filename
   as anchor source (2), and the row `2026-09-22-filename-stamp-still-wrong-for-other-consumers`
   measured captures whose name sits up to 18.7 h from their own first data row. A name that wrong
   read as a different night here, so the pair was dropped — which is the one case the old comment
   promised could not happen. 24 h is the bound `dex-ingest.js` already applies to the same question
   (`PICK_MAX_GAP_MS`), and over the 591 ECG files that carry a name stamp in this corpus the worst
   error measures 2.41 h (median 36.7 s, 2 files over 5 min, none at 12 h). So the widening costs no
   work today and removes the case the promise could not cover. */
const stampOf = (p) => {
  /* Both stamp layouts, and the validation this used to skip, come from `DexClock.fileStamp` — §4's
     anchor source (2), with one owner. The `Date.UTC` over digit slices that stood here built an
     instant out of components nothing had range-checked, which §2.7 forbids: a filename run of
     `20261332999999` rolls to 2027-02-01 rather than refusing. */
  const r = DexClock.fileStamp(p);
  return r ? r.tMs : null;
};
const plausiblyOverlaps = (p, t0) => {
  const t = stampOf(p);
  return t == null || Math.abs(t - t0) < OVERLAP_MAX_GAP_MS;
};
const _ecgMemo = new Map();
/* ∅ Shrike report 885 S2: an ECG file with no duration has no span, never a zero-length one. */
const ecgNoDuration = new Set();
/* Shrike 2202 A5: an ECG file dropped before the overlap test keeps its cause, so a recording whose
   only nearby ECG would not read is not reported as one that no ECG overlaps. */
const ecgDropped = new Map();
function ecgDropCause(er, eres) {
  if (!er || er.t0Ms == null) return 'the ECG file carries no start stamp';
  if (!eres || !eres.peaks) return 'the ECG file gave no R-peaks';
  return null;
}
function ecgCache(p) {
  if (_ecgMemo.has(p)) return _ecgMemo.get(p);
  let v = null;
  try {
    const eTxt = readFileSync(p, 'utf8');
    const eRuns = runsOf(p, 'ECG');
    const er = eRuns ? E.parseECG(eTxt, { runsText: eRuns }) : E.parseECG(eTxt);
    const eres = E.analyze(er);
    const drop = ecgDropCause(er, eres);
    if (drop) ecgDropped.set(p, drop);
    else if (!Number.isFinite(er.durSec)) ecgNoDuration.add(p);
    else {
      const bp = E.bandpass(er.int16, er.fs);
      /* The R-peak times come from the one shared function, and the axis stays `linear`, which is
     byte-identical to the private index form this tool held. The module reserves each
     tool's DEFAULT for an owner and PAT-program decision, because a flip moves every number that
     tool published, and the deep-dive brief quotes these. So the route lands and the flip waits for
     that word, with the axis now requestable through the one copy. */
      v = {
        lo: er.t0Ms,
        hi: er.t0Ms + er.durSec * 1000,
        /* AXIS, DECLARED 2026-11-25 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
           This fusion run pins the axis at the call site and offers no `--ecg-axis` front door.
           The axis is `linear`, pinned here, so a flip of the program default leaves every number
              this tool published where it is. */
        beats: Array.from(rPeakTimesOnAxis(er, Float64Array.from(refinePeaks(bp, eres.peaks)), { axis: 'linear' }))
      };
    }
  } catch (_x) {
    v = null;
    ecgDropped.set(p, 'the ECG file would not read or parse');
  }
  _ecgMemo.set(p, v);
  return v;
}

function score(beatMs, eBeats, lo, hi) {
  const ppv = [],
    rec = [],
    jit = [];
  let epochs = 0,
    thin = 0,
    noLag = 0;
  for (let t = lo; t + EPOCH_MS <= hi; t += EPOCH_MS) {
    epochs++;
    const fe = beatMs.filter((x) => x >= t && x < t + EPOCH_MS);
    const eeIn = eBeats.filter((x) => x >= t && x < t + EPOCH_MS);
    const ee = eBeats.filter((x) => x >= t - MAX_LAG_MS && x < t + EPOCH_MS + MAX_LAG_MS);
    if (fe.length < 60 || ee.length < 60) {
      thin++;
      continue;
    }
    const coarse = envelopeLagMs(hrEnvelope(fe, t, t + EPOCH_MS), hrEnvelope(ee, t, t + EPOCH_MS));
    if (!coarse) {
      noLag++;
      continue;
    }
    const lag = refineLagByMatch(fe, ee, coarse.lagMs);
    const pairs = matchBeats(fe, ee, lag.lagMs);
    ppv.push(pairs.length / fe.length);
    if (eeIn.length) rec.push(pairs.length / eeIn.length);
    const j = ppiJitterMs(fe, ee, pairs);
    if (j) jit.push(j.sd);
  }
  return scoreCensus({ ppv, rec, jit, epochs, thin, noLag }, median);
}

console.log('PPGDEX-ALGORITHM-DEEP-DIVE §6 · E-3 — waveform fusion re-scored on PPI jitter, shipped detector');
console.log(`device: ${DEVICE}   ${SLEEP_ONLY ? '(only recordings inside a sleep window)' : '(all recordings)'}\n`);
console.log('file                                    pol  shape      jit_cons  jit_sing  jit_mean  jit_pca   ppv_cons  ppv_mean  ppv_pca   pca weights');

const rows = [];
/* 🔴 A NAMED FILE IS NOT A NAMED REASON (Shrike report 473, extra). Every per-file refusal below
   was a bare `continue`, so a parse failure and a night with too few beats reached `notCovered`
   alike. The tally carries the reason beside the count, and `printPopulation` prints it. */
const skips = {};
const skip = (why) => {
  skips[why] = (skips[why] || 0) + 1; // absence-ok: a tally of refusal reasons starts at zero for a reason not yet seen
};
for (const f of ppgs) {
  let rec0;
  try {
    const pTxt = readFileSync(f.p, 'utf8');
    const pRuns = runsOf(f.p, 'PPG');
    rec0 = pRuns ? P.parsePPG(pTxt, { runsText: pRuns }) : P.parsePPG(pTxt);
  } catch (e) {
    skip(
      `the PPG file could not be parsed: ${String((e && e.message) || e)
        .split('\n')[0]
        .slice(0, 60)}`
    );
    continue;
  }
  if (rec0.t0Ms == null) {
    skip('the record carries no first stamp');
    continue;
  }
  if (!rec0.ch || !rec0.ch.length) {
    skip('the record carries no channel');
    continue;
  }
  const keepIdx = P.distinctChannelIdx(rec0.ch);
  if (SLEEP_ONLY) {
    /* ∅ AN ABSENT DURATION IS NOT A SHORT NIGHT. `durSec || 0` made the four-hour test false, so a
       record with no duration was dropped as if it were short (report 473, extra). */
    if (rec0.durSec == null) {
      skip('the record carries no duration, so the sleep window cannot be decided');
      continue;
    }
    if (!isSleepNight(rec0.t0Ms, rec0.durSec)) {
      skip('the recording sits outside the sleep window');
      continue;
    }
  }
  if (keepIdx.length < 2) {
    skip('fewer than two distinct channels, so there is nothing to fuse');
    continue;
  }
  if (rec0.gap) {
    skip("the record carries a gap, which needs analyze()'s hold-over");
    continue;
  }
  const perChannel = keepIdx.map((c) => P.detectChannel(rec0.ch[c], rec0.fs));
  /* ∅ A ZERO FROM THIS PASS IS FIVE DIFFERENT FACTS — a unanimous set, a 1-1 tie, channels carrying
     no sign and a single-channel stream all return 0, and only the first means the channels agreed.
     This leg recorded the count alone, so its own "nights where the pass acted first" line reported
     every tie as agreement (row 2026-11-05-two-consensus-legs-record-a-count-with-no-shape). The
     signs are read BEFORE the pass: after it the dissenter carries the majority sign and every
     stream reads unanimous. */
  const vote = P.polarityVote(perChannel, rec0.fs);
  const polaritySigns = vote.signs;
  const polarityCorrected = P.applyConsensusPolarity(perChannel, (i, sgn) => P.detectChannel(rec0.ch[keepIdx[i]], rec0.fs, sgn), rec0.fs);
  const polarity = dissentStampOf(polaritySigns, polarityCorrected, vote.maj);
  const sel = P.pickChannel(rec0);
  /* 🔴 CHANNEL 0 IS NOT "THE BEST CHANNEL" (Shrike report 473, extra). `pickChannel` reports
     `scored: false` for a record where every channel returned a null signal-to-noise, and
     `Math.max(0, -1)` turned both that refusal and an index outside the kept set into channel 0 —
     scored as the best single channel and as the consensus reference. */
  if (!sel.scored) {
    skip('no channel scored, so the record chose no reference');
    continue;
  }
  const refIdx = keepIdx.indexOf(sel.idx);
  if (refIdx < 0) {
    skip('the chosen reference channel is not in the distinct set');
    continue;
  }

  const bps = perChannel.map((pc) => pc.bp);
  const toMs = (fi) => {
    const i0 = Math.floor(fi),
      i1 = Math.min(rec0.n - 1, i0 + 1),
      fr = fi - i0;
    if (!(i0 >= 0 && i0 < rec0.n)) return null;
    return rec0.t0Ms + (rec0.relSec[i0] * (1 - fr) + rec0.relSec[i1] * fr) * 1000;
  };
  const feetToMs = (feet) => feet.map(toMs).filter((x) => x != null);

  const consensus = P.consensusBeats(perChannel, refIdx, rec0.fs);
  const pca = pca1Fuse(bps);
  const mean3 = meanFuseCensus(bps);
  if (mean3.fused == null || pca.fused == null) {
    skip(`a fusion refused: ${mean3.reason || pca.reason}`);
    continue;
  }
  if (mean3.dropped || pca.dropped) {
    skip(`${Math.max(mean3.dropped, pca.dropped)} channel(s) carry no signal, so the fused label would name members the record does not hold`);
    continue;
  }
  const variants = {
    cons: feetToMs(consensus.feet),
    sing: feetToMs(perChannel[refIdx].feet),
    mean: feetToMs(P.detectBeats(mean3.fused, rec0.fs).feet),
    pca: feetToMs(P.detectBeats(pca.fused, rec0.fs).feet)
  };
  if (Object.values(variants).some((v) => v.length < 100)) {
    skip('a variant found fewer than 100 feet');
    continue;
  }

  /* ∅ Shrike report 885 S2: `durSec || 0` drew a zero-length window, so the file left as if no ECG
     overlapped it. An absent duration now leaves under its own cause. */
  if (!Number.isFinite(rec0.durSec)) {
    skip('the record carries no duration, so its ECG window cannot be drawn');
    continue;
  }
  const fw = [rec0.t0Ms, rec0.t0Ms + rec0.durSec * 1000];
  let best = null;
  let dropped = 0;
  for (const e of ecgs) {
    if (!plausiblyOverlaps(e.p, fw[0])) continue;
    const c = ecgCache(e.p);
    if (!c) {
      if (ecgDropped.has(e.p)) dropped++;
      continue;
    }
    const ov = Math.min(fw[1], c.hi) - Math.max(fw[0], c.lo);
    if (ov > EPOCH_MS && (!best || ov > best.ov)) best = { ov, c };
  }
  if (!best) {
    skip(dropped ? 'no readable H10 ECG overlaps this recording; an ECG file near it would not read or gave no R-peaks' : 'no H10 ECG overlaps this recording by more than one epoch');
    continue;
  }
  const lo = Math.max(fw[0], best.c.lo),
    hi = Math.min(fw[1], best.c.hi);
  const s = {};
  for (const k of Object.keys(variants)) s[k] = score(variants[k], best.c.beats, lo, hi);
  if (Object.values(s).some((v) => !v || v.jit == null)) {
    skip('a variant scored no jitter against the ECG');
    continue;
  }

  const row = { rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), pol: polarityCorrected, polarity, s, w: pca.weights, members: mean3.members };
  rows.push(row);
  const n2 = (v) => (v == null ? '  n/a' : v.toFixed(2));
  console.log(
    `${row.name.padEnd(40)} ${String(polarityCorrected).padStart(2)}  ${polarity.shape.padEnd(9)}  ${n2(s.cons.jit).padStart(7)}  ${n2(s.sing.jit).padStart(8)}  ${n2(s.mean.jit).padStart(8)}  ${n2(s.pca.jit).padStart(7)}  ${n2(s.cons.ppv * 100).padStart(8)}  ${n2(s.mean.ppv * 100).padStart(8)}  ${n2(s.pca.ppv * 100).padStart(7)}  [${pca.weights.map((w) => w.toFixed(3)).join(' ')}]  ${epochCell(s)}`
  );
}

/* THE SET MAY HAVE MOVED WHILE THIS RAN, and the closing walk is what says so. Without it a result
   that moved because the tree gained a capture is indistinguishable from one that moved because a
   file changed. */
const population = populationVerdict(snap, snapshotEntries(DIR, { list: listDevicePpg, unit: PPG_UNIT }), {
  commit: commitOf.commit,
  commitReason: commitOf.reason,
  tool: 'tools/ppg-fusion-e3.mjs',
  evidence: ['tools/ppg-fusion-e3.mjs', 'tools/corpus-scope.mjs']
});

/* THE OTHER HALF OF THE POPULATION. The verdict above is about MOVEMENT — what arrived or left while
   the run read. It says nothing about the offered files this run did not score, and a COUNT of them
   names nothing to chase, so the removals go out by name. Both causes land here: the `--max-nights`
   cap and the per-file skips. */
function printPopulation() {
  console.log(
    `\n  population: ${population.status} — ${population.population.checked} offered ${snap.unit} the run can report over, of ${population.population.eligible} it saw${population.reason ? ` · ${population.reason}` : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`  the read scored ${rows.length} of the ${snap.n} offered under ${DIR}${snap.ok ? '' : ` · ${snap.reason}`}`);
  const missed = notCovered(snap, rows, { key: 'rec' });
  const causes = causeLine(skips);
  if (causes) console.log(causes);
  if (ecgNoDuration.size) console.log(`  ${ecgNoDuration.size} H10 ECG file(s) carried no duration, so none of them could overlap a recording`);
  if (ecgDropped.size) {
    const by = {};
    for (const w of ecgDropped.values()) by[w] = w in by ? by[w] + 1 : 1;
    console.log(
      `  ${ecgDropped.size} H10 ECG file(s) were dropped before any overlap test: ${Object.entries(by)
        .map(([w, k]) => `${k} × ${w}`)
        .join(' · ')}`
    );
  }
  if (missed.length) console.log(`  it removed ${missed.length}, by name: ${missed.slice(0, 8).join(' · ')}${missed.length > 8 ? ` · … (+${missed.length - 8})` : ''}`);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The unit here is a RECORDING, not a night,
     and the printed count is what a reader takes away, so it is handed over. A second path keyed to
     one recording would make that length exceed the distinct count, and this is where it says so. */
  coverageIdentity(snap, rows, missed, { key: 'rec', printedScored: rows.length });
  if (ppgs.length < snap.n)
    console.log(`  ${snap.n - ppgs.length} of those left under the --max-nights ${MAX_NIGHTS} cap, which ranks FILES by byte size and keeps ${MAX_NIGHTS} of them — not ${MAX_NIGHTS} nights`);
  /* PASSING THE SIDECAR IS NOT REPORTING ITS ABSENCE (§∅). `null` over an empty tally, because four
     zeros read exactly like a sweep where every sidecar was there. */
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
}

/* 🔴 A RUN THAT SCORED NOTHING STILL OWES ITS POPULATION. The early exit below used to be the only
   line such a run printed, so the one case where the population is the whole story was the one case
   that reported none. */
/* 🔴 AND IT IS NOT A SUCCESS EITHER (Shrike report 473, extra). The sentence was honest and the exit
   code was not, so an unattended invocation read a total non-result as a pass. */
if (!rows.length) {
  console.log(`\nno ${PPG_UNIT} scored — E-3 cannot be adjudicated on this corpus.`);
  printPopulation();
  const e3 = emitE3(e3Verdict(rows, skips, { tool: 'tools/ppg-fusion-e3.mjs', commit: commitOf.commit, ...(commitOf.commit ? {} : { commitReason: commitOf.reason }) }));
  process.exit(exitFor(e3.status));
}
const col = (k, m) => rows.map((r) => (m === 'ppv' ? r.s[k].ppv * 100 : m === 'rec' ? (r.s[k].rec == null ? null : r.s[k].rec * 100) : r.s[k].jit)).filter((v) => v != null);
const fmt = (a) => statLine(a, median, quantile);
const MEAN_LABEL = meanLabel(rows.map((r) => r.members));
console.log(`\n${rows.length} ${PPG_UNIT} scored\n`);
for (const [k, label] of [
  ['cons', 'consensus (SHIPPED)'],
  ['sing', 'best single channel'],
  ['mean', MEAN_LABEL.padEnd(19)],
  ['pca', 'PCA-1 fusion       ']
]) {
  console.log(`  ${label}   jitter ${fmt(col(k, 'jit'))} ms`);
}
console.log('');
for (const [k, label] of [
  ['cons', 'consensus (SHIPPED)'],
  ['sing', 'best single channel'],
  ['mean', MEAN_LABEL.padEnd(19)],
  ['pca', 'PCA-1 fusion       ']
]) {
  console.log(`  ${label}   PPV ${fmt(col(k, 'ppv'))} %   recall ${fmt(col(k, 'rec'))} %`);
}
console.log(`\n  Δ jitter vs the SHIPPED consensus (negative = fusion better):`);
for (const k of ['sing', 'mean', 'pca']) console.log(deltaLine(k, col(k, 'jit'), col('cons', 'jit'), median));
const wAbs = rows.map((r) => r.w.map(Math.abs).sort((a, b) => b - a));
console.log(`\n  PCA-1 dominant-weight median ${median(wAbs.map((w) => w[0])).toFixed(3)}  ·  smallest-weight median ${median(wAbs.map((w) => w[w.length - 1])).toFixed(3)}`);
console.log('  ^ §3.1 found the GEV beamformer collapsing to [0.0006, 0.0397, -0.9992] — "it rediscovers');
console.log('    channel selection". PCA-1 does NOT: ~0.577 each = 1/sqrt(3), the equal-weight mean.');
console.log('    With rho = 0.94-0.99 the leading eigenvector IS the average, so mean-of-3 and PCA-1');
console.log('    return identical beat trains. Collapse is a property of GEVD, not of the geometry.');
console.log(`\n  ${PPG_UNIT} where the shipped polarity pass acted first: ${rows.filter((r) => r.polarity.corrected > 0).length} of ${rows.length}`);
/* ∅ THE COMPLEMENT OF THAT COUNT IS NOT AGREEMENT. The tally names every class, so a reader can see
   how many nights the pass abstained on for a reason other than unanimity. */
console.log(dissentTallyLine(rows.map((r) => r.polarity)));
console.log('  (without it a mean-of-3 on those files CANCELS the pulse — fusion cannot be measured');
console.log('   until polarity is settled, which is why E-5 was a prerequisite for this experiment.)');

printPopulation();
const e3 = emitE3(e3Verdict(rows, skips, { tool: 'tools/ppg-fusion-e3.mjs', commit: commitOf.commit, ...(commitOf.commit ? {} : { commitReason: commitOf.reason }) }));
process.exitCode = exitFor(e3.status);
