/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * acc-shared-movement.mjs — EXTERNAL-METHODS-SURVEY §3's question, in our own units.
 *
 * §3: Brønd et al. (2021) align two accelerometers with no human interaction, validated on
 * wrist/hip and thigh/hip and applied to 2513 free-living recordings. Ours is CHEST vs UPPER ARM.
 * The brief's own instruction is to answer ONE question before implementing anything:
 *
 *   > their pairs simply share more signal, in which case it does not transfer at all
 *
 * We cannot run their data. What we CAN measure is how much movement our pair actually shares, and
 * `alignByAnchors` already separates the two halves of that:
 *
 *   candidates — peaks found in the CHEST envelope at all
 *   anchors    — those the ARM corroborated well enough to yield a lag
 *
 * THE SHARE COUNTS MOVEMENTS, NOT PEAKS (board #27289, #27304, #27310). An accepted anchor closes the
 * next 3 s, so a shared movement gives one anchor for all its peaks, but a movement that is not shared
 * gives one failed candidate for each peak. `anchors / candidates` is thus below 1 for an exact copy,
 * and it falls when the movements have more peaks. `movementsOf` groups the candidates into movements,
 * and `movementShare` = confirmed movements / measured movements.
 *
 * A SHARE IS READ BESIDE ITS FALSE SHARE (board #27340). An arm that shares nothing still matches by
 * chance, and slow arm noise gave up to 0.42 on made-up pairs. `falseShareOf` moves the arm in time and
 * counts again. The tool prints the two and does not subtract one from the other.
 *
 * That share is the discriminator §3 needs:
 *
 *   many movements, few confirmed ⇒ the chest moves and the arm does not corroborate. The PAIR is
 *                                   signal-poor, their trunk pairs are not, and no algorithm closes
 *                                   that gap — the method does not transfer.
 *   few movements                 ⇒ the subject did not move. A COVERAGE limit, equally immune to
 *                                   a better algorithm.
 *   many of both on failing nights ⇒ neither; the method question stays open and §3 should proceed.
 *
 * ⚠️ THIS TOOL CANNOT SAY BRØND'S METHOD WOULD FAIL. It measures the input their method would get.
 * A shared-movement floor is a property of the wear sites, so it bounds ANY alignment method
 * including theirs — but "our pair is poorer" is an inference from their reported wear locations,
 * not a measurement of their data, and the brief must not record it as one.
 *
 * ACC ONLY — no beat pipeline, so this is cheap next to `pat-fiducial-compare.mjs`.
 *
 * Usage:  node tools/acc-shared-movement.mjs --dir <corpus> [--only YYYY-MM-DD]
 *         node tools/acc-shared-movement.mjs --selftest
 * ══════════════════════════════════════════════════════════════════════════════════════════════ */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { bestPairOver, fragmentBounds } from './acc-select-compare.mjs';
import { getDsps, loadDsps, median, quantile } from './pat-matchrate-strict.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { coverageIdentity, notANight, populationVerdict, snapshotNights } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { exitFor } from './verdict-exit.mjs';

const argv = process.argv.slice(2);
const av = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};

/* The filename's YYYYMMDDHHMMSS, so candidate ACC files are shortlisted without parsing 339 MB to
   find out they do not overlap — `pat-matchrate-strict.mjs`'s lesson, same reason. */

/* 🔴 NO SHORTLIST. Every fragment is bounded from its first and last LINE — a few KB per file, no
   parsing — and the pair is chosen over the complete set. Measured 2026-08-23 by
   `acc-select-compare.mjs`: bounding all 39 nights' fragments takes **0.77 s** total, against ~20
   minutes to parse them, so the shortlist that both PAT tools carried was buying nothing and
   costing correctness. It cost it on 2026-07-30, where a size-ranked top-3 picked a 0.08 h overlap
   against a true 0.39 h.
   Nights here run to 162 Verity fragments; a top-3 over 162 is a lottery that happens to win. */
function boundedAcc(dir, re, parseTimestamp) {
  return readdirSync(dir)
    .filter((f) => re.test(f))
    .map((f) => fragmentBounds(join(dir, f), parseTimestamp))
    .filter(Boolean);
}

/* §∅ — an ACC fragment's validity travels out of band in `<base>_ACCRUNS.txt`, which is TIME-keyed
   (writer stamp + `dur_ms`), so a parser that drops implausible rows cannot slide it. An ABSENT
   sidecar is validity UNKNOWN, never "no blanking runs": the tally names all four states. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

function loadAll(cand, PPGDSP) {
  const out = [];
  for (const c of cand) {
    let s;
    try {
      const raw = readFileSync(c.f, 'utf8');
      const runsText = runsOf(c.f, 'ACC');
      s = runsText ? PPGDSP.parseSensorXYZ(raw, { runsText }) : PPGDSP.parseSensorXYZ(raw);
    } catch {
      continue;
    }
    if (s?.length && s[0].tMs != null) out.push(s);
  }
  return out;
}

export function nightSharedMovement(dir, sigmas) {
  const { PPGDSP, PATAlign, DexClock } = getDsps();
  const pt = (x) => DexClock.parseTimestamp(x);
  const frA = boundedAcc(dir, /H10.*_ACC\.txt$/i, pt); // chest
  const frB = boundedAcc(dir, /verity.*_ACC\.txt$/i, pt); // arm
  if (!frA.length || !frB.length) return { skipped: `no bounded ACC on ${!frA.length ? 'H10' : 'Verity'}` };
  const pick = bestPairOver(frA, frB);
  if (!pick || pick.ov <= 0) return { skipped: 'no ACC fragment pair overlaps at all' };
  /* Only the CHOSEN pair is parsed — the economy that makes enumerating everything affordable. */
  const As = loadAll([{ f: pick.a.file }], PPGDSP);
  const Bs = loadAll([{ f: pick.b.file }], PPGDSP);
  if (!As.length || !Bs.length) return { skipped: `chosen fragment unparseable on ${!As.length ? 'H10' : 'Verity'}` };
  const A = As[0];
  const B = Bs[0];
  const t0 = Math.max(A[0].tMs, B[0].tMs);
  const t1 = Math.min(A[A.length - 1].tMs, B[B.length - 1].tMs);
  if (!(t1 > t0)) return { skipped: 'the two ACC recordings do not overlap' };
  const eA = PATAlign.envelope(A, t0, t1, {});
  const eB = PATAlign.envelope(B, t0, t1, {});
  if (!eA || !eB) return { skipped: 'envelope failed' };
  /* The sweep reuses ONE parse and ONE envelope pair across every sigma — the parse is the whole
     cost here (a night's Verity ACC is ~339 MB), and re-parsing per step would also risk the two
     steps disagreeing about which fragments the night has, which is FOLLOWUPS §2's open defect. */
  if (sigmas) return { overlapH: +((t1 - t0) / 3600000).toFixed(2), sweep: sigmas.map((k) => ({ sigma: k, ...score(PATAlign, eA, eB, t0, { anchorSigma: k }) })) };
  return {
    overlapH: +((t1 - t0) / 3600000).toFixed(2),
    ...score(PATAlign, eA, eB, t0, {})
  };
}

/* CAN THIS CANDIDATE GIVE AN ANSWER? The chest window must have no hole, and the arm must have enough
   bins at EVERY lag of the search. With some lags not scored, the true match can be at one of them, so
   a failure there says nothing about the arm. */
function measurable(envA, envB, c, o) {
  const half = Math.round(o.windowHalfMs / o.dtMs);
  const maxLag = Math.round(o.maxLagMs / o.dtMs);
  const s = c - half;
  const e = c + half;
  if (s < 0 || e > envA.length) return false;
  for (let i = s; i < e; i++) if (!Number.isFinite(envA[i])) return false;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let n = 0;
    for (let j = s + lag; j < e + lag; j++) if (j >= 0 && j < envB.length && Number.isFinite(envB[j])) n++;
    if (n < (e - s) * o.minOverlapFrac) return false;
  }
  return true;
}

/* Candidates → movements. `cand` = [{ c, anchor, measured }] in time order, `gap` in bins.
   A movement starts at a candidate and holds those less than `gap` after ITS START, never after the
   last one, so a long restless period is not one movement. An anchor also closes `gap` after itself in
   the aligner. A candidate in that window was never tried, so it stays with the movement of the anchor
   and does not start one that failed. A movement has thus at most one anchor.
   MEASURED = one candidate or more could give an answer. The same test applies to a confirmed movement:
   with a test for the failed ones only, a hole in the arm would remove failures and raise the share. */
export function movementsOf(cand, gap) {
  const out = [];
  let m = null;
  let skipped = 0;
  for (const x of cand) {
    const closed = !!m && m.anchor != null && x.c - m.anchor < gap;
    if (closed) skipped++;
    if (!closed && !(m && x.c - m.start < gap)) {
      m = { start: x.c, anchor: null, measured: false };
      out.push(m);
    }
    if (x.anchor) m.anchor = x.c;
    if (x.measured) m.measured = true;
  }
  const measured = out.filter((k) => k.measured);
  const confirmed = measured.filter((k) => k.anchor != null).length;
  return {
    movements: out.length,
    movementsNotMeasured: out.length - measured.length,
    movementsConfirmed: confirmed,
    movementShare: measured.length ? +(confirmed / measured.length).toFixed(3) : null,
    candidatesSkipped: skipped
  };
}

/* The movements of one pair of envelopes, on the scan of the aligner. */
function countShared(PATAlign, envA, envB, t0, opts, o) {
  const r = PATAlign.alignByAnchors(envA, envB, t0, opts);
  const anchors = r.anchors || [];
  /* The same scan that the aligner makes, because it returns the count of its candidates and not their
     places. The two checks below refuse a scan that is no longer the same. */
  const bins = PATAlign.findAnchors(envA, { ...opts, anchorMinGapMs: 0 });
  const at = new Set(anchors.map((a) => Math.round((a.tMs - t0) / o.dtMs)));
  if (bins.length !== r.candidates || bins.filter((c) => at.has(c)).length !== anchors.length) throw new Error('the candidate scan is not the scan of the aligner');
  const mv = movementsOf(
    bins.map((c) => ({ c, anchor: at.has(c), measured: measurable(envA, envB, c, o) })),
    o.anchorMinGapMs / o.dtMs
  );
  return { r, anchors, bins, mv };
}

/* THE MOVES OF THE ARM, in seconds, each used in the two directions. Each is longer than the lag search
   plus the window (4.8 s), so no true match stays, and below 30 min, because the quantity of movement
   changes in the night. They are primes, so movements at a constant interval meet few of them. */
export const FALSE_MOVES_S = Object.freeze([61, 127, 211, 307, 401, 503, 601, 727, 853, 977, 1103, 1301, 1499, 1709].flatMap((s) => [-s, s]));
export const FALSE_MIN_MOVES = 20;

/* ∅ An envelope moved by `n` bins. The end never wraps to the start: a bin with no data is NaN. */
export function movedBy(env, n) {
  const out = new Float32Array(env.length).fill(Number.NaN);
  for (let i = Math.max(0, n); i < env.length + Math.min(0, n); i++) out[i] = env[i - n];
  return out;
}

/* THE FALSE SHARE: the share again, with the arm moved. A move gives a value when half or more of the
   measured movements can still be measured, so a share of one or two movements does not set the range. */
function falseShareOf(PATAlign, envA, envB, t0, opts, o, mv) {
  const nMeasured = mv.movements - mv.movementsNotMeasured;
  const none = (n, reason) => ({ falseShareMedian: null, falseShareMin: null, falseShareMax: null, falseShareMoves: n, falseShareReason: reason });
  if (!nMeasured) return none(0, 'no measured movement');
  const v = [];
  for (const s of FALSE_MOVES_S) {
    const m = countShared(PATAlign, envA, movedBy(envB, Math.round((s * 1000) / o.dtMs)), t0, opts, o).mv;
    if (m.movementShare != null && m.movements - m.movementsNotMeasured >= nMeasured / 2) v.push(m.movementShare);
  }
  if (v.length < FALSE_MIN_MOVES) return none(v.length, `only ${v.length} of ${FALSE_MOVES_S.length} moves gave a value, and ${FALSE_MIN_MOVES} are necessary`);
  return { falseShareMedian: +median(v).toFixed(3), falseShareMin: Math.min(...v), falseShareMax: Math.max(...v), falseShareMoves: v.length, falseShareReason: null };
}

const falseText = (x) =>
  x.falseShareMedian == null ? `false share null (${x.falseShareReason})` : `false share ${x.falseShareMedian} [${x.falseShareMin} to ${x.falseShareMax}, ${x.falseShareMoves} moves]`;

/* `moves` false leaves the false share out. Only the selftest uses it, for the pairs that do not read it. */
export function score(PATAlign, envA, envB, t0, opts, moves = true) {
  const o = { ...PATAlign.DEFAULTS, ...opts };
  const { r, anchors, bins, mv } = countShared(PATAlign, envA, envB, t0, opts, o);
  /* ∅ THE RATE DIVIDES BY THE TIME THE CHEST WAS MEASURED, not by the overlap: a hole holds no
     candidate. Zero candidates over measured time is a rate of 0. `null` = no measured time. */
  let nBins = 0;
  for (const v of envA) if (Number.isFinite(v)) nBins++;
  const chestH = (nBins * o.dtMs) / 3600000;
  const corrs = anchors.map((a) => a.corr).filter(Number.isFinite);
  return {
    candidates: bins.length,
    anchors: anchors.length,
    ...mv,
    ...(moves ? falseShareOf(PATAlign, envA, envB, t0, opts, o, mv) : {}),
    chestMeasuredH: +chestH.toFixed(3),
    candidatesPerHour: nBins ? +(bins.length / chestH).toFixed(1) : null,
    ok: !!r.ok,
    reason: r.ok ? null : r.reason,
    medianCorr: corrs.length ? +median(corrs).toFixed(3) : null,
    offsetRangeMs: r.offsetRangeMs ?? null
  };
}

/* `--sigmas 3,4,6` → [3, 4, 6], or null when one entry is not a number above 0. */
export function parseSigmas(raw) {
  const v = String(raw)
    .split(',')
    .map((x) => (x.trim() === '' ? Number.NaN : Number(x)));
  return v.every((x) => Number.isFinite(x) && x > 0) ? v : null;
}

/* THE EXIT FOLLOWS THE STATUS, and a run that scored no night is not a pass: exit 2, it could not look.
   SHORTFALL fails here: the medians are a claim about one set of nights, and that set moved in the run. */
export const exitOfRun = (status, nScored) => (nScored > 0 ? exitFor(status, { couldNotLook: true, failOn: ['SHORTFALL'] }) : 2);

function selftest() {
  let fail = 0;
  const ok = (n, c, d) => {
    console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
    if (!c) fail++;
  };
  loadDsps();
  const { PATAlign } = getDsps();

  /* Two synthetic ACC streams sharing planted movement bursts. The point of the control is that the
     tool must DISTINGUISH the two failure modes it exists to distinguish — so one leg shares the
     bursts and one has bursts on A only, and they must not report the same thing. A run where both
     legs agree would be the "examined nothing" failure, dressed as a passing test. */
  const mk = (tms, bursts, jitterSeed) => {
    const out = [];
    for (let i = 0; i < 12000; i++) {
      const t = tms + i * 20;
      let a = 0;
      for (const b of bursts) if (Math.abs(i - b) < 12) a = 400 * (1 - Math.abs(i - b) / 12);
      const n = (((i * 2654435761 + jitterSeed) >>> 0) % 17) - 8;
      out.push({ tMs: t, x: a + n, y: n, z: 1000 + n });
    }
    return out;
  };
  const T0 = Date.UTC(2026, 7, 20, 23, 0, 0);
  const bursts = [500, 1400, 2600, 3900, 5200, 6800, 8100, 9500, 10800];
  const shared = (() => {
    const A = mk(T0, bursts, 1);
    const B = mk(T0, bursts, 99);
    const t1 = T0 + 12000 * 20;
    return PATAlign.alignByAnchors(PATAlign.envelope(A, T0, t1, {}), PATAlign.envelope(B, T0, t1, {}), T0, {});
  })();
  const unshared = (() => {
    const A = mk(T0, bursts, 1);
    const B = mk(T0, [], 99); // arm perfectly still while the chest moves
    const t1 = T0 + 12000 * 20;
    return PATAlign.alignByAnchors(PATAlign.envelope(A, T0, t1, {}), PATAlign.envelope(B, T0, t1, {}), T0, {});
  })();
  const sA = shared.anchors ? shared.anchors.length : 0;
  const uA = unshared.anchors ? unshared.anchors.length : 0;
  ok('a SHARED-movement pair yields anchors', sA > 0, `anchors=${sA} candidates=${shared.candidates}`);
  ok('an UNCORROBORATED pair yields strictly fewer', uA < sA, `shared=${sA} unshared=${uA}`);
  /* The discriminator itself: candidates must be present in BOTH legs, or "few anchors" could not
     be told apart from "the chest never moved" — which is the distinction §3 turns on. */
  ok('…while both legs report the SAME chest candidates', shared.candidates === unshared.candidates && shared.candidates > 0, `${shared.candidates} vs ${unshared.candidates}`);

  /* ── THE SHARE, ON PAIRS WITH A KNOWN SHARE (board #27304, #27310) ── one hour, 30 movements, each with
     1 to 4 peaks 0.9 s apart. `keep(i)` says if the arm has movement i. */
  const HZ = 50;
  const SEC = 3600;
  const noise = (seed, amp) => {
    let x = seed;
    return Array.from({ length: SEC * HZ }, () => {
      x = (x * 1664525 + 1013904223) >>> 0;
      return (x / 4294967296 - 0.5) * amp;
    });
  };
  const trace = (starts, peaks, base, hole) => {
    const v = base.slice();
    for (const s of starts)
      for (let p = 0; p < peaks; p++) {
        const c = Math.round((s + p * 0.9) * HZ);
        for (let i = -12; i <= 12; i++) v[c + i] += 400 * (1 - Math.abs(i) / 13);
      }
    return v.map((x, i) => ({ tMs: T0 + i * 20, x, y: 0, z: 1000 + x })).filter((_, i) => !hole || i < hole[0] * HZ || i >= hole[1] * HZ);
  };
  const starts = Array.from({ length: 30 }, (_, i) => 60 + i * 115);
  const nA = noise(1, 10);
  const nB = noise(2, 10);
  const run = (A, B, moves = false, sec = SEC) => {
    const t1 = T0 + sec * 1000;
    return score(PATAlign, PATAlign.envelope(A, T0, t1, {}), PATAlign.envelope(B, T0, t1, {}), T0, {}, moves);
  };
  const forPeaks = (f) => [1, 2, 3, 4].map(f);
  const say = (rs) => rs.map((q) => `${q.movementsConfirmed}/${q.movements - q.movementsNotMeasured}=${q.movementShare}`).join('  ');
  const pair = (keep, base = nB) =>
    forPeaks((k) =>
      run(
        trace(starts, k, nA),
        trace(
          starts.filter((_, i) => keep(i)),
          k,
          base
        )
      )
    );
  const copy = pair(() => true);
  ok(
    'an exact copy has a share of 1 for 1 to 4 peaks',
    copy.every((q) => q.movements === 30 && q.movementShare === 1),
    say(copy)
  );
  const half = pair((i) => i % 2 === 0);
  ok(
    'a pair with half of the movements shared has a share of 0.5 for 1 to 4 peaks',
    half.every((q) => q.movements === 30 && q.movementShare === 0.5),
    say(half)
  );
  const other = forPeaks((k) =>
    run(
      trace(starts, k, nA),
      trace(
        starts.map((s) => s + 40),
        k,
        nB
      )
    )
  );
  ok(
    'an arm that moves at other times has a share of 0',
    other.every((q) => q.movements === 30 && q.movementShare === 0),
    say(other)
  );
  /* MORE PEAKS GIVE MORE CHANCES OF A FALSE MATCH, so a real share is read against this line and not
     against 0. The arm shares nothing: it has slow noise (mean of 0.24 s), or 300 movements of its own at
     random times. White noise gives 0 here and would examine nothing, so the leg also asks for a false
     share above 0. */
  const slow = (seed) => {
    const v = noise(seed, 2400);
    let q = 0;
    return v.map((x, i) => {
      q += x - (i >= 12 ? v[i - 12] : 0);
      return q / 12;
    });
  };
  const times = noise(88, 1)
    .slice(0, 300)
    .map((u) => 5 + (u + 0.5) * (SEC - 15));
  const falseShare = { 'slow noise': forPeaks((k) => run(trace(starts, k, nA), trace([], 1, slow(3)))), '300 own movements': forPeaks((k) => run(trace(starts, k, nA), trace(times, 1, nB))) };
  for (const [name, rs] of Object.entries(falseShare))
    ok(`an arm with ${name} and nothing shared: the false share is above 0 and below 0.5`, rs.every((q) => q.movementShare < 0.5) && rs.some((q) => q.movementShare > 0), `1 to 4 peaks: ${say(rs)}`);

  /* AS-4: THE FALSE SHARE BESIDE THE SHARE. */
  ok(
    'there are 20 or more moves, half in each direction, longer than the lag search plus the window and below 30 min',
    FALSE_MOVES_S.length >= 20 &&
      FALSE_MOVES_S.filter((s) => s > 0).length * 2 === FALSE_MOVES_S.length &&
      FALSE_MOVES_S.every((s) => Math.abs(s) * 1000 > PATAlign.DEFAULTS.maxLagMs + 2 * PATAlign.DEFAULTS.windowHalfMs && Math.abs(s) < 1800)
  );
  const later = [...movedBy(Float32Array.of(1, 2, 3), 1)];
  const earlier = [...movedBy(Float32Array.of(1, 2, 3), -1)];
  ok('a moved arm does not wrap, and a bin with no data is not a number', String(later) === 'NaN,1,2' && String(earlier) === '2,3,NaN', `${later} | ${earlier}`);
  const jitter = noise(5, 60);
  const irregular = starts.map((s, i) => s + 30 + jitter[i]);
  const same = run(trace(irregular, 2, nA), trace(irregular, 2, nB), true);
  ok('an exact copy has a share of 1 and a low false share', same.movementShare === 1 && same.falseShareMedian != null && same.falseShareMedian < 0.1, falseText(same));
  const own = run(trace(irregular, 2, nA), trace(times, 1, nB), true);
  ok(
    'an arm with only its own movements has a share in the range of its false shares',
    own.falseShareMedian > 0 && own.movementShare >= own.falseShareMin && own.movementShare <= own.falseShareMax,
    `share ${own.movementShare}, ${falseText(own)}`
  );
  /* A move of 127 s puts each movement on the next one. The range shows it and the median does not. */
  const steady = Array.from({ length: 27 }, (_, i) => 60 + i * 127);
  const beat = run(trace(steady, 1, nA), trace(steady, 1, nB), true);
  ok('movements at a constant interval: the move by that interval gives a false match, in the range only', beat.falseShareMax === 1 && beat.falseShareMedian < 0.1, falseText(beat));
  const brief = run(trace(starts, 1, nA), trace(starts, 1, nB), true, 1200);
  ok(
    'with too few moves that gave a value, the false share is null with a reason',
    brief.movementShare === 1 && brief.falseShareMedian === null && brief.falseShareMoves < FALSE_MIN_MOVES && /moves gave a value/.test(brief.falseShareReason),
    falseText(brief)
  );

  /* Condition 1: the length of a movement has a limit. Candidates each 1 s for 12 s, gap 60 bins. */
  const row = (cs, anchors = [], bad = []) =>
    movementsOf(
      cs.map((c) => ({ c, anchor: anchors.includes(c), measured: !bad.includes(c) })),
      60
    );
  const long = row(Array.from({ length: 12 }, (_, i) => i * 20));
  ok('a restless period of 12 s is 4 movements of 3 s, not one', long.movements === 4, `movements=${long.movements}`);
  /* Condition 2: anchor on the second peak (20), a candidate at 70 is after the 60 of the start. */
  const late = row([0, 20, 70], [20]);
  ok('a candidate that the anchor closed stays with the movement of the anchor', late.movements === 1 && late.movementShare === 1 && late.candidatesSkipped === 1, JSON.stringify(late));
  const next = row([0, 20, 80], [20]);
  ok('…and the first candidate after that window starts a new movement', next.movements === 2 && next.movementShare === 0.5, JSON.stringify(next));
  const part = row([0, 200, 400], [0, 200], [200, 400]);
  ok('a movement that cannot be measured is not in the share, confirmed or not', part.movementsNotMeasured === 2 && part.movementShare === 1, JSON.stringify(part));

  /* Holes: 1000 s without the arm, then without the chest. */
  const armHole = run(trace(starts, 2, nA), trace(starts, 2, nB, [1000, 2000]));
  const inHole = starts.filter((s) => s > 1000 && s < 2000).length;
  ok(
    'movements in a hole of the arm are "not measured", and the share stays 1',
    armHole.movementsNotMeasured === inHole && armHole.movementShare === 1,
    `not measured ${armHole.movementsNotMeasured} of ${armHole.movements}`
  );
  /* 2 s before the hole: the arm is complete at lag 0 and not at the late lags, where the match can be. */
  const edge = run(trace([998], 1, nA), trace([], 1, nB, [1000, 2000]));
  ok('a movement with some lags not scored is "not measured", not a failure', edge.movements === 1 && edge.movementsNotMeasured === 1 && edge.movementShare === null, JSON.stringify(edge));
  const chestHole = run(trace(starts, 1, nA, [1000, 2000]), trace(starts, 1, nB));
  ok(
    'the rate divides by the time the chest was measured',
    Math.abs(chestHole.chestMeasuredH - 2600 / 3600) < 0.002 && chestHole.candidatesPerHour === +(chestHole.candidates / (2600 / 3600)).toFixed(1),
    `${chestHole.candidates} in ${chestHole.chestMeasuredH} h = ${chestHole.candidatesPerHour}/h`
  );
  const still = run(trace([], 1, nA), trace([], 1, nB));
  ok('a still chest has a rate of 0 and no share', still.candidates === 0 && still.candidatesPerHour === 0 && still.movementShare === null, JSON.stringify(still));

  ok('--sigmas refuses an entry that is not a number above 0', ['x', '3,,4', '3,x', '0', '-1', ''].every((x) => parseSigmas(x) === null) && String(parseSigmas('3,4.5')) === '3,4.5');
  ok(
    'the exit follows the status, and a run with no scored night exits 2',
    exitOfRun('PASS', 1) === 0 && exitOfRun('PASS', 0) === 2 && exitOfRun('FAIL', 1) === 1 && exitOfRun('SHORTFALL', 1) === 1 && exitOfRun('NOT_RUN', 1) === 2
  );

  console.log(`\n${fail ? `FAIL — ${fail}` : 'PASS — the two failure modes are distinguishable'}`);
  return fail ? 1 : 0;
}

/* One synthetic pair of snapshots, so the shape `verify:verdict-adoption` parses needs no corpus.
   The two lists are identical: a sample can state the STABLE case honestly and nothing else. */
function verdictSample() {
  const at = '2026-10-22T00:00:00Z';
  const nights = ['2026-06-10', '2026-06-11'];
  const snap = {
    ok: true,
    root: 'uploads/trio',
    reason: null,
    n: nights.length,
    nights,
    digest: null,
    maxCtimeMs: null,
    at,
    rule: String(/^\d{4}-\d{2}-\d{2}$/),
    ruleIsDefault: true,
    rejectedNightShaped: [],
    admittedNonNight: []
  };
  return populationVerdict(snap, snap, { tool: 'tools/acc-shared-movement.mjs', at, evidence: ['tools/acc-shared-movement.mjs'] });
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  refuseUnknownArgvOrExit(argv, { valued: ['--dir', '--only', '--sigmas'], boolean: ['--selftest', '--verdict-sample'] }, { tool: 'acc-shared-movement' });
  if (argv.includes('--selftest')) process.exit(selftest());
  /* The sample sits ABOVE the `--dir` refusal: `verify:verdict-adoption` reads it where the corpus
     is gitignored and absent, and the refusal below is the guard for the RUN (residue
     `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). */
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample(), null, 2));
    process.exit(0);
  }
  const DIR = av('--dir');
  const ONLY = av('--only');
  const SIGMAS = av('--sigmas') != null ? parseSigmas(av('--sigmas')) : null;
  if (av('--sigmas') != null && !SIGMAS) {
    console.error(`acc-shared-movement: --sigmas ${JSON.stringify(av('--sigmas'))} must be numbers above 0 with commas between them, for example 3,4,6.`);
    process.exit(2);
  }
  if (!DIR || !existsSync(DIR)) {
    console.error('acc-shared-movement: pass --dir <corpus>. The raw corpus is gitignored and is not in the repo.');
    process.exit(2);
  }
  loadDsps();
  /* THE SCORED SET IS THE SNAPSHOT THIS RUN REPORTS, never a second walk. The sigma sweep's
     pre-stated band is a MEDIAN over nights, so the set it was taken over is part of the claim: a
     night added between two sweeps moves every median and the JSON said only `nights: <count>`.
     `--only` is a SELECTION over the offer, so it stays beside the walk rather than inside it. */
  const popBefore = snapshotNights(DIR);
  const nights = popBefore.nights.filter((n) => !ONLY || n === ONLY);
  /* A selection that is not in the offer examines nothing, so it is a refusal and prints no verdict. */
  if (ONLY && popBefore.ok && !nights.length) {
    console.error(`acc-shared-movement: --only ${ONLY} is not one of the ${popBefore.n} offered night(s). Nothing was examined.`);
    process.exit(2);
  }
  const rows = [];
  for (const n of nights) {
    let r;
    try {
      r = { night: n, ...nightSharedMovement(join(DIR, n), SIGMAS) };
    } catch (e) {
      r = { night: n, skipped: 'threw: ' + e.message };
    }
    rows.push(r);
    if (r.sweep) {
      console.error(
        `  ${n}  ` + r.sweep.map((x) => `s${x.sigma}:${x.movementsConfirmed}/${x.movements - x.movementsNotMeasured}=${x.movementShare} (${falseText(x)})${x.ok ? '' : '\u2717'}`).join('  ')
      );
      continue;
    }
    console.error(
      r.skipped
        ? `  ${n}  SKIP  ${r.skipped}`
        : `  ${n}  ${r.ok ? 'ALIGNS ' : 'REFUSES'}  cand ${String(r.candidates).padStart(4)}  anchors ${String(r.anchors).padStart(4)}  movements ${r.movementsConfirmed}/${r.movements - r.movementsNotMeasured} = ${r.movementShare}  ${falseText(r)}  not measured ${r.movementsNotMeasured}  skipped ${r.candidatesSkipped}  ${r.candidatesPerHour}/h over ${r.chestMeasuredH} h of chest  medCorr ${r.medianCorr}`
    );
  }
  const used = rows.filter((r) => !r.skipped);
  /* COMPUTED ONCE, ABOVE BOTH EXITS. The sweep branch below ends in `process.exit`, so a
     population built after it would be absent from exactly the run that varies the threshold. */
  const population = populationVerdict(popBefore, snapshotNights(DIR), {
    tool: 'tools/acc-shared-movement.mjs',
    evidence: ['tools/acc-shared-movement.mjs']
  });
  const exit = exitOfRun(population.status, used.length);
  /* The removals are named against the SELECTED set, not the whole offer: under `--only` the offer's
     other 96 nights were never a candidate for this run, and the clause above already states how
     many the selection left unread. Naming them here would bury the one fact a reader can chase —
     which SELECTED night was offered and scored nothing. */
  const scoredRows = rows.map((r) => ({ night: r.night, ok: !r.skipped }));
  const unscored = notANight({ n: nights.length, nights }, scoredRows);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The line below prints
     `${used.length} measured`, which is the scored figure, NOT the movement status beside it. */
  coverageIdentity({ n: nights.length, nights }, scoredRows, unscored, { printedScored: used.length });
  /* The status labels MOVEMENT, not coverage: `checked` is the intersection of the two snapshots,
     and reading it as a measured count would publish the whole offer as measured. */
  console.error(
    `  population: ${popBefore.n} offered · ${nights.length} selected · ${used.length} measured · movement ${population.status}${ONLY ? ` · --only left ${popBefore.n - nights.length} offered night(s) unread` : ''}${population.reason ? ' — ' + population.reason : ''}`
  );
  console.error(`  selected but not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
  if (SIGMAS) {
    /* ⚠️ THE BAND BELOW IS ON THE OLD RATIO, `anchors / candidates`. Its 0.20 and 0.064 do not apply to
       `movementShare`, so this sweep does not decide the band until it is stated again on movements. */
    /* ┌─ DECISION BAND, PRE-STATED (FOLLOWUPS §1) ────────────────────────────────────────────────┐
       │ Written before the sweep ran, and derived from what the detector is SUPPOSED to catch —   │
       │ gross postural change, which sleep-posture work puts at roughly 10-40 position changes a  │
       │ night (order 1-6/h) — NOT from which value comes out looking best. A threshold chosen to  │
       │ maximise alignments on 36 nights is fitted to those 36 nights.                            │
       │                                                                                           │
       │   TARGET    median candidate rate <= 60/h (one a minute) — tens, not hundreds             │
       │   CONFIRMS  median corroboration >= 0.20, i.e. about 3x the sigma-4 baseline of 0.064     │
       │   GUARD     refusals must not exceed the sigma-4 baseline of 5, and no aligning night may │
       │             drop below minAnchors = 2                                                    │
       │   REFUTES   corroboration flat while anchors fall in step with candidates — that would    │
       │             mean the discarded candidates were NOT the uncorroborated ones, and the       │
       │             "the detector admits non-postural activity" story is wrong                   │
       └───────────────────────────────────────────────────────────────────────────────────────────┘ */
    const bySigma = SIGMAS.map((k, i) => {
      const col = used.map((r) => r.sweep[i]).filter(Boolean);
      const vals = (key) => col.map((c) => c[key]).filter(Number.isFinite);
      const f = (key) => {
        const v = vals(key);
        return v.length ? +median(v).toFixed(3) : null;
      };
      return {
        sigma: k,
        nights: col.length,
        medCandidatesPerHour: f('candidatesPerHour'),
        medAnchors: f('anchors'),
        medMovementShare: f('movementShare'),
        nMovementShare: vals('movementShare').length,
        medFalseShare: f('falseShareMedian'),
        nFalseShare: vals('falseShareMedian').length,
        refusals: col.filter((c) => !c.ok).length,
        totalAnchors: col.reduce((a, c) => a + c.anchors, 0),
        totalCandidates: col.reduce((a, c) => a + (c.candidates || 0), 0)
      };
    });
    console.error('');
    for (const b of bySigma)
      console.error(
        `  sigma=${String(b.sigma).padStart(4)}  cand/h ${String(b.medCandidatesPerHour).padStart(6)}  anchors ${String(b.medAnchors).padStart(5)}  share ${String(b.medMovementShare).padStart(6)} (n=${b.nMovementShare})  false share ${String(b.medFalseShare).padStart(6)} (n=${b.nFalseShare})  refusals ${b.refusals}/${b.nights}`
      );
    const validitySweep = validityLine(VALIDITY);
    if (validitySweep) console.error('  ' + validitySweep);
    console.log(JSON.stringify({ sigmas: SIGMAS, offered: popBefore.n, population, nights: rows.length, measured: used.length, bySigma, rows }, null, 2));
    process.exit(exit);
  }
  const validity = validityLine(VALIDITY);
  if (validity) console.error('  ' + validity);
  const pass = used.filter((r) => r.ok);
  const failn = used.filter((r) => !r.ok);
  const st = (rs, k) => {
    const v = rs.map((r) => r[k]).filter(Number.isFinite);
    return v.length ? { median: median(v), min: Math.min(...v), max: Math.max(...v), q1: quantile(v, 0.25), q3: quantile(v, 0.75), n: v.length } : null;
  };
  console.log(
    JSON.stringify(
      {
        offered: popBefore.n,
        population,
        nights: rows.length,
        measured: used.length,
        aligns: pass.length,
        refuses: failn.length,
        all: {
          candidates: st(used, 'candidates'),
          anchors: st(used, 'anchors'),
          movementShare: st(used, 'movementShare'),
          falseShareMedian: st(used, 'falseShareMedian'),
          candidatesPerHour: st(used, 'candidatesPerHour')
        },
        aligning: { candidates: st(pass, 'candidates'), anchors: st(pass, 'anchors'), movementShare: st(pass, 'movementShare'), falseShareMedian: st(pass, 'falseShareMedian') },
        refusing: { candidates: st(failn, 'candidates'), anchors: st(failn, 'anchors'), movementShare: st(failn, 'movementShare'), falseShareMedian: st(failn, 'falseShareMedian') },
        rows
      },
      null,
      2
    )
  );
  process.exitCode = exit;
}
