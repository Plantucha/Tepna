#!/usr/bin/env node
/*
 * tools/pat-dip-validate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * DOES THE ΔPAT DIP INDEX POINT AT THE EVENTS THE CPAP SAW? — the Katz test + the empirical null
 * (PAT-RELATIVE-REFRAME §3.2 / §5, wired 2026-08-17).
 *
 * Two questions, answered together because they share one machinery:
 *   1. EMPIRICAL NULL — the analytic chance line assumes independence, which autocorrelated lag
 *      series violate (true chance is HIGHER, so analytic lifts are upper bounds). Here the null is
 *      K circular foot-train shifts run through the IDENTICAL detector path (`shiftFeetMs` lives
 *      inside `patDipEvents`), giving each night its own measured chance index.
 *   2. KATZ FRACTION — what share of device-scored respiratory events is followed by a dip
 *      (their figure: 80-91 % for PTT arousals vs 43-55 % for EEG). Scored at event END against a
 *      [-10 s, +45 s] dip-onset window, and the SAME fraction under each foot shift is the chance.
 *
 * ⚠️ THE CPAP CLOCK IS NOT TRUSTED — it has run ~38-42 min slow in this corpus, which is exactly why
 * every earlier event-by-event comparison was void (`pb-agreement.mjs` header). The offset is
 * anchored PER NIGHT from an INDEPENDENT pair: CPAP events → OxyDex desats (a desaturation follows
 * an apnea physiologically). A δ sweep over ±70 min scores that coupling; the night is REFUSED when
 * the peak does not clearly beat the sweep's own background — an unanchorable clock must not be
 * "corrected" by the most flattering offset. Anchoring on desats rather than dips is what keeps the
 * Katz fraction out of its own anchor (no tuning-to-the-answer).
 *
 *   node tools/pat-dip-validate.mjs <captures-root> --cpap <cpap-exports.json> --trio <trio-root> [--json]
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { anklePair, seamsOf } from './pat-dip-index.mjs';
import { partialLine } from './pat-seams.mjs';
import { loadDsps, getDsps } from './pat-matchrate-strict.mjs';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { notANight, populationVerdict, snapshotNights, coverageIdentity } from './corpus-scope-core.mjs';
import { eraCoverage, eraCoverageLine, eraOfNights } from './fold-generation.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';

/* §∅ — the Verity ACC fragment's validity travels out of band in `<base>_ACCRUNS.txt`, TIME-keyed by
   the writer's own stamp, so a parser that drops implausible rows cannot slide it. An ABSENT sidecar
   is validity UNKNOWN, never "no blanking runs": the tally names all four states. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

/* ONE spec, read twice: the guard refuses an undeclared flag with it, and `positionalArgs`
   skips each valued flag's VALUE with it, so a flag written before the positional cannot be
   mistaken for the positional (residue `2026-10-21-a-dash-test-picker-takes-a-valued-flags-value`). */
const ARGV_SPEC = { valued: ['--cpap', '--trio'], boolean: ['--json', '--verdict-sample'], positional: true };

const require = createRequire(import.meta.url);
const PATAlign = require('../pat-align.js');

const argv = process.argv.slice(2);
/* `process.argv` BELONGS TO WHOEVER IS RUNNING: at module scope this refusal would read the
   IMPORTER's arguments, so it runs for the CLI only (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'pat-dip-validate' });
const opt = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const ROOT = positionalArgs(argv, ARGV_SPEC).find((a) => existsSync(a));
const CPAP = opt('--cpap', null);
const TRIO = opt('--trio', null);
const AS_JSON = argv.includes('--json');
const K_SHIFT = 10; // surrogates per night
const DIP_WIN = [-10000, 45000]; // dip onset relative to (clock-corrected) event END
const DESAT_WIN = [0, 90000]; // desat onset after event END, for the δ anchor
const SWEEP = { loMs: -70 * 60000, hiMs: 70 * 60000, stepMs: 30000 };

function respEvents(cpapNight) {
  /* Scored at event END, not start — Katz's construction is that events "TERMINATE in a PTT
     arousal": the dip follows the resumption of breathing, so a start-anchored window misses any
     event longer than the window. THE STAMP IS ALREADY THE END: the flow of the same card is low in
     the stretch before it (`tools/event-stamp-side.mjs`). Until 2026-12-19 this line added
     `meta.durSec` to the stamp, so each anchor sat one full event after the end. */
  return (cpapNight.ganglior_events || [])
    .filter((e) => /apnea|hypopnea/.test(e.impulse) && e.tMs != null)
    .map((e) => e.tMs)
    .sort((a, b) => a - b);
}
function frac(events, onsets, delta, win) {
  if (!events.length) return null;
  let hit = 0;
  for (const t of events) {
    const lo = t + delta + win[0],
      hi = t + delta + win[1];
    // binary-search-free: onsets sorted, events few
    if (onsets.some((o) => o >= lo && o <= hi)) hit++;
  }
  return hit / events.length;
}

/** The two counts behind a fraction. Several events can land on ONE dip, so the hit events and the
 *  distinct hit dips are different numbers, and the fraction alone hides it. PURE. */
function hitCounts(events, onsets, delta, win) {
  let nHit = 0;
  const dips = new Set();
  for (const t of events) {
    const inWin = onsets.filter((o) => o >= t + delta + win[0] && o <= t + delta + win[1]);
    if (inWin.length) nHit++;
    for (const o of inWin) dips.add(o);
  }
  return { nHit, nDips: dips.size };
}

function main() {
  loadDsps();
  if (!ROOT || !CPAP || !TRIO) {
    console.error('usage: node tools/pat-dip-validate.mjs <captures-root> --cpap <exports.json> --trio <trio-root>');
    process.exit(2);
  }
  const cpapAll = JSON.parse(readFileSync(CPAP, 'utf8'));
  const cpapByDay = new Map((cpapAll.exports || []).map((e) => [e._day, e]));
  /* THE SCORED SET IS THE SNAPSHOT THIS RUN REPORTS, never a second walk. The Katz fraction and the
     per-night chance index were published over a set this tool never named, so a night added or a
     night retiered mid-run moved the population and the output read the same. `snapshotNights` names
     the offer once; the re-snapshot below turns a moved population into a SHORTFALL verdict. The
     CPAP-export and desat-anchor filters inside the loop are COVERAGE rules over that offer, not
     night rules, so they ride `notANight` at the end rather than the walk's own `re`. */
  const popBefore = snapshotNights(ROOT);
  const rows = [];
  for (const night of popBefore.nights) {
    const day = night.replace(/-/g, '');
    const cp = cpapByDay.get(day);
    if (!cp) {
      rows.push({ night, skip: 'no CPAP export for this day' });
      continue;
    }
    const events = respEvents(cp);
    if (events.length < 5) {
      rows.push({ night, skip: 'only ' + events.length + ' CPAP respiratory events — too few to score a fraction' });
      continue;
    }
    // desat anchor
    const oxyPath = join(TRIO, night, `OxyDex_${night}.node-export.json`);
    if (!existsSync(oxyPath)) {
      rows.push({ night, skip: 'no OxyDex trio export (desat anchor unavailable)' });
      continue;
    }
    const desats = (JSON.parse(readFileSync(oxyPath, 'utf8')).ganglior_events || [])
      .filter((e) => e.impulse === 'desat_event' && e.tMs != null)
      .map((e) => e.tMs)
      .sort((a, b) => a - b);
    if (desats.length < 3) {
      rows.push({ night, skip: 'only ' + desats.length + ' desats — CPAP clock unanchorable' });
      continue;
    }
    /* ANCHOR DIRECTION MATTERS. Scoring "share of CPAP events followed by a desat" is structurally
       unreachable on a TREATED night — 3-4 desats against 17-23 events caps the fraction at ~20 %,
       so the bar could never pass: a criterion that cannot succeed, the mirror image of one that
       cannot fail (first run: three honest-looking "unanchorable" refusals that were really the
       scorer's own ceiling). Flipped: share of DESATS explained by a preceding event — a night where
       every desat lines up under one δ is anchored, however few desats CPAP therapy left. */
    let bestDelta = null,
      bestScore = -1;
    const scores = [];
    for (let d = SWEEP.loMs; d <= SWEEP.hiMs; d += SWEEP.stepMs) {
      const f = frac(desats, events, -d, [-DESAT_WIN[1], -DESAT_WIN[0]]) || 0; // event precedes desat under +δ
      scores.push(f);
      if (f > bestScore) {
        bestScore = f;
        bestDelta = d;
      }
    }
    const bg = scores.slice().sort((a, b) => a - b)[scores.length >> 1];
    if (!(bestScore >= 0.75 && bestScore >= 3 * Math.max(bg, 0.05))) {
      rows.push({
        night,
        nDesats: desats.length,
        skip: `CPAP clock unanchorable (best: ${(100 * bestScore).toFixed(0)} % of ${desats.length} desats explained at δ ${(bestDelta / 60000).toFixed(1)} min vs background ${(100 * bg).toFixed(0)} %)`
      });
      continue;
    }
    // dips, real + surrogates — identical path
    const pair = anklePair(join(ROOT, night))[0];
    if (!pair) {
      rows.push({ night, skip: 'no overlapping ECG+Verity pair' });
      continue;
    }
    const R = pair.ecg.rec.times,
      F = pair.ppg.rec.times;
    const seams = seamsOf(pair);
    const real = PATAlign.patDipEvents(R, F, { minDipMs: 10, minBeats: 4, ...(seams.tMs ? { seamsMs: seams.tMs } : {}) });
    if (!real.ok) {
      rows.push({ night, skip: 'dip detector refused: ' + real.reason });
      continue;
    }
    const onsets = real.events.map((e) => e.tMs);
    /* DENOMINATOR = COVERABLE EVENTS ONLY — the coupleRtoFoot lesson re-applied: a CPAP event whose
       corrected time falls outside the ECG∩PPG overlap cannot host a dip, and counting it measures
       RECORDING OVERLAP, not coupling (first run: a Katz 4 % that was mostly events outside the
       4.2 h dip-covered window of an 8 h CPAP session). */
    const spanLo = Math.max(R[0], F[0]),
      spanHi = Math.min(R[R.length - 1], F[F.length - 1]);
    const coverable = events.filter((t) => t + bestDelta >= spanLo - DIP_WIN[0] && t + bestDelta <= spanHi - DIP_WIN[1]);
    if (coverable.length < 5) {
      rows.push({ night, skip: `only ${coverable.length}/${events.length} CPAP events fall inside the dip-covered span` });
      continue;
    }
    /* MOTION GATE — the leading suspect for the first run's SUB-chance Katz (7 % vs 36 %): a dip
       coincident with movement is ambiguous between autonomic response and mechanical artifact, and
       CPAP-scored sleep is exactly the quiet part of the night. The SENSOR'S OWN ACC decides (the
       Verity wears the feet, so its motion is what corrupts them): per-second motion envelope, a
       second is MOVING above mean + 2σ, and a dip is QUIET only if no moving second touches
       [onset − 10 s, onset + dur + 5 s]. Both splits are reported — silently dropping the motion
       dips would hide the very confound being tested. */
    let quietOnsets = onsets,
      nQuiet = onsets.length,
      quietShare = null,
      quietCover = null;
    {
      const { PPGDSP } = getDsps();
      let acc = null;
      for (const f of readdirSync(join(ROOT, night)).filter((x) => /(?:VeritySense|Polar_Sense).*_ACC\.txt$/i.test(x))) {
        try {
          const accPath = join(ROOT, night, f);
          const raw = readFileSync(accPath, 'utf8');
          const runsText = runsOf(accPath, 'ACC');
          const sArr = runsText ? PPGDSP.parseSensorXYZ(raw, { runsText }) : PPGDSP.parseSensorXYZ(raw);
          if (!sArr || !sArr.length || sArr[0].tMs == null) continue;
          const ov = Math.min(spanHi, sArr[sArr.length - 1].tMs) - Math.max(spanLo, sArr[0].tMs);
          if (ov > (acc?.ov ?? 0)) acc = { ov, samples: sArr };
        } catch {}
      }
      if (acc && acc.ov > 0) {
        const grid = PATAlign.envelope(acc.samples, spanLo, spanHi, { dtMs: 1000 });
        if (grid) {
          /* ∅ `PATAlign.envelope` marks a bin NaN where the box's `_ACCRUNS.txt` recorded a held run,
             so every statistic here runs over the MEASURED bins alone. A second nobody measured is
             not a quiet second: it carries no claim either way. The threshold would be the first
             casualty otherwise — a NaN propagates through the mean and silences the whole night. */
          let m = 0,
            nMeas = 0;
          for (let i = 0; i < grid.length; i++) {
            if (!Number.isFinite(grid[i])) continue;
            m += grid[i];
            nMeas++;
          }
          if (nMeas) {
            m /= nMeas;
            let v = 0;
            for (let i = 0; i < grid.length; i++) {
              if (!Number.isFinite(grid[i])) continue;
              v += (grid[i] - m) * (grid[i] - m);
            }
            const thr = m + 2 * Math.sqrt(v / nMeas);
            /* TRI-STATE, and the third state is the point: `true` moving, `false` still, `null` for a
               second the box held or the grid does not reach. An out-of-range bin returned `false`
               here before this change, which read as stillness for the same reason a held run did —
               the same defect, through the other door, on the same published number. */
            const moving = (t) => {
              const b = Math.floor((t - spanLo) / 1000);
              if (b < 0 || b >= grid.length || !Number.isFinite(grid[b])) return null;
              return grid[b] > thr;
            };
            let movingSecs = 0;
            for (let i = 0; i < grid.length; i++) if (Number.isFinite(grid[i]) && grid[i] > thr) movingSecs++;
            quietShare = 1 - movingSecs / nMeas;
            quietCover = nMeas / grid.length;
            /* An onset is quiet only where every second of its window was MEASURED and still, so the
               filter demands `false` rather than a falsy value. */
            quietOnsets = real.events
              .filter((e) => {
                for (let t = e.tMs - 10000; t <= e.tMs + e.durMs + 5000; t += 1000) if (moving(t) !== false) return false;
                return true;
              })
              .map((e) => e.tMs);
            nQuiet = quietOnsets.length;
          }
        }
      }
    }
    const katz = frac(coverable, onsets, bestDelta, DIP_WIN);
    const hit = hitCounts(coverable, onsets, bestDelta, DIP_WIN);
    const katzQuiet = frac(coverable, quietOnsets, bestDelta, DIP_WIN);
    /* NULL = CIRCULAR SHIFTS OF THE DIP ONSETS within the covered span — not of the foot train. A
       foot shift destroys the R↔F alignment itself, so the surrogate night fails the readability
       gate and the null cannot run (measured: 10/10 surrogates refused — a null that cannot execute
       is not a null). Shifting the ONSETS preserves the dip count and rate exactly and destroys only
       their alignment with CPAP events, which is the thing under test — event-coupling.js's own
       construction. */
    const chanceK = [],
      chanceKq = [];
    const span = spanHi - spanLo;
    for (let k = 1; k <= K_SHIFT; k++) {
      const sh = (k * span) / (K_SHIFT + 1);
      chanceK.push(
        frac(
          coverable,
          onsets.map((t) => spanLo + ((t - spanLo + sh) % span)),
          bestDelta,
          DIP_WIN
        ) || 0
      );
      chanceKq.push(
        frac(
          coverable,
          quietOnsets.map((t) => spanLo + ((t - spanLo + sh) % span)),
          bestDelta,
          DIP_WIN
        ) || 0
      );
    }
    const med = (a) => (a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : null);
    rows.push({
      night,
      deltaMin: +(bestDelta / 60000).toFixed(1),
      anchorPct: +(100 * bestScore).toFixed(0),
      nDesats: desats.length,
      nCpapEvents: events.length,
      nCoverable: coverable.length,
      nDips: real.nEvents,
      dipIdx: +real.dipIndexPerHr.toFixed(1),
      nEventsHit: hit.nHit,
      nDipsHit: hit.nDips,
      seamsApplied: real.seams ? real.seams.applied : null,
      seamsUnknown: seams.unknown,
      seamsPartial: seams.partial,
      katzPct: +(100 * katz).toFixed(0),
      chanceKatzPct: chanceK.length ? +(100 * med(chanceK)).toFixed(0) : null,
      nQuiet,
      quietSharePct: quietShare == null ? null : +(100 * quietShare).toFixed(0),
      /* The share's own denominator, published beside it: §∅ annotates a reduced coverage rather
         than refusing it, and a quiet share over a third of a night is a different number from one
         over all of it. */
      quietCoverPct: quietCover == null ? null : +(100 * quietCover).toFixed(0),
      katzQuietPct: +(100 * katzQuiet).toFixed(0),
      chanceKatzQuietPct: chanceKq.length ? +(100 * med(chanceKq)).toFixed(0) : null,
      nSurrogates: chanceK.length
    });
  }
  /* THE POPULATION IS PUBLISHED ON BOTH PATHS, and in JSON mode it rides INSIDE the one document
     this tool writes to stdout — a second top-level object would break every `jq` reading it. */
  const population = populationVerdict(popBefore, snapshotNights(ROOT), {
    tool: 'tools/pat-dip-validate.mjs',
    evidence: ['tools/pat-dip-validate.mjs']
  });
  const coveredRows = rows.map((r) => ({ night: r.night, ok: !r.skip }));
  const unscored = notANight(popBefore, coveredRows);
  /* ONE ROW PER NIGHT is what makes this figure handable: the night loop pushes exactly one row on
     every path, so the count the line publishes IS a count of distinct scored nights. */
  const scored = rows.filter((r) => !r.skip).length;
  /* THE PRINTED FIGURE ANSWERS TO THE ARITHMETIC (#4506). The identity holds the scored count to the
     members this run actually read: a short difference, a night the offer never held or a printed
     figure that disagrees stops the run, where before the line printed and said nothing. */
  coverageIdentity(popBefore, coveredRows, unscored, { printedScored: scored });
  /* A PARTIAL-LEG READ CANNOT REACH THE THREE-LEG STAMP RULE, so it owes the era of ITS OWN nights
     (row 2026-10-27-partial-leg-consumers-read-exports-with-no-recorded-code-era). §∅: the data is
     present and the PROVENANCE is absent, so the number stands and the line names what is unrecorded. */
  const ERA = eraCoverage(
    eraOfNights(
      TRIO,
      rows.filter((r) => !r.skip).map((r) => r.night)
    )
  );
  const validity = validityLine(VALIDITY);
  if (validity) console.error('  ' + validity);
  if (AS_JSON) {
    console.log(JSON.stringify({ offered: popBefore.n, population, rows, era: ERA }, null, 1));
    return;
  }
  console.log('ΔPAT validation — CPAP clock anchored per night on desats; null = ' + K_SHIFT + ' circular shifts of the dip onsets\n');
  console.log('night        δ(min)  anchor%(desats)  events(cov)  hit events/dips  dips(quiet)  quietTime%  Katz%/chance  KatzQUIET%/chance');
  for (const r of rows) {
    if (r.skip) {
      console.log(`${r.night}  ⊘ ${r.skip}`);
      continue;
    }
    console.log(
      `${r.night}  ${String(r.deltaMin).padStart(6)}  ${String(r.anchorPct + '(' + r.nDesats + ')').padStart(15)}  ${String(r.nCpapEvents + '(' + r.nCoverable + ')').padStart(11)}  ${String(r.nEventsHit + '/' + r.nDipsHit).padStart(15)}  ${String(r.nDips + '(' + r.nQuiet + ')').padStart(11)}  ${String(r.quietSharePct == null ? '—' : r.quietSharePct).padStart(10)}  ${String(r.katzPct + '/' + (r.chanceKatzPct == null ? '—' : r.chanceKatzPct)).padStart(12)}  ${String(r.katzQuietPct + '/' + (r.chanceKatzQuietPct == null ? '—' : r.chanceKatzQuietPct)).padStart(17)}`
    );
  }
  const seamBlind = rows.filter((r) => !r.skip && r.seamsApplied === false).length;
  console.log(`\nclock seams: ${seamBlind} of ${scored} scored night(s) had no seam list, so their dip index can hold a seam.`);
  console.log(partialLine(rows.map((r) => r.seamsPartial)));
  /* THE TRIPLE IS ABOUT MOVEMENT, NOT ABOUT COVERAGE, so the status is labelled as such. `checked`
     is the intersection of the two snapshots — nights that were there throughout — and reading it
     as "scored" would publish 97 scored nights for a run that scored none. */
  console.log(`\npopulation: ${popBefore.n} night(s) offered under ${ROOT} · ${scored} scored · movement ${population.status}${population.reason ? ' — ' + population.reason : ''}`);
  console.log(`offered but not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
  console.log(eraCoverageLine(ERA));
  /* §🧾 NAMES THE OBJECT AS THE API and the prose as the explanation. This run published the
     sentence and kept the object to itself, so no reader could take the population machine-readably
     — the same defect the reference validator carried. */
  console.log('POPULATION ' + JSON.stringify(population));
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
  return populationVerdict(snap, snap, { tool: 'tools/pat-dip-validate.mjs', at, evidence: ['tools/pat-dip-validate.mjs'] });
}

/* The sample sits ABOVE `main`'s input refusal: the adoption gate reads it where no corpus is
   mounted, and `main` refuses without one (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). */
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI && argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample(), null, 2));
} else if (IS_CLI) main();
export { main, verdictSample, hitCounts };
