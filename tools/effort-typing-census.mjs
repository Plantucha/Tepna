#!/usr/bin/env node
/*
 * tools/effort-typing-census.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE EVENT CENSUS BEHIND `papers/effort-typing-null.html`, AND THE GAP IT MEASURES.
 *
 * The paper publishes 22 nights of Polar H10 chest accelerometry under CPAP, and 392 device-scored
 * apneas: 370 central and 31 obstructive "with usable context". Its stated analysis tool is
 * `resp-acc-analysis.html`, which computes NONE of those numbers. So the census had no producer, and
 * the paper sat in `tools/paper-claim-marker-baseline.json` under `unmarked`.
 *
 * WHAT THIS TOOL DECIDES — `effort-typing-census`, criterion `published_apneas_minus_reproduced`.
 * The pre-stated bar is 0 events: the census a reader can re-run must equal the census the paper
 * printed. It does not. Measured 2026-11-30 over the real corpus:
 *
 *   the paper                                   22 nights · 392 apneas · 370 central · 31 obstructive
 *   apneas inside an H10 ACC span               28 nights · 344 apneas · 319 central · 25 obstructive
 *   the 22 busiest paired nights, whole night   22 nights · 466 apneas · 427 central · 39 obstructive
 *   every paired night, whole night             32 nights · 562 apneas · 508 central · 54 obstructive
 *
 * The paper's trio sits BETWEEN the two bracketing cuts, and neither reaches it. The 22 busiest
 * ACC-covered nights sum to 322, under 392, so no subset of the covered events reaches it either. A
 * context margin of 30, 60 or 120 s either side of each event moves the covered count by 1 to 8.
 *
 * 🔴 SO THIS TOOL DOES NOT SEARCH FOR 392. A filter found by trying cuts until one prints the
 * published number is fitted to that number, and a census that matches by construction measures
 * nothing. The tool reports the reproducible census, the brackets around the published one, and a
 * SHORTFALL verdict that names the difference. The remedy is editorial: the paper states which
 * harness produced its trio. (Decision on board #10460, after PR #6334.)
 *
 * WHAT COVERAGE MEANS HERE, AND WHAT IT DOES NOT. An event is "covered" when its stamp sits inside
 * the first and last stamp of one H10 `_ACC.txt` fragment. That is the file's SPAN, never a promise
 * of signal: §∅ validity travels out of band in `<base>_ACCRUNS.txt`, and this corpus ships no such
 * sidecar for any H10 file. The record says `accValidity: "UNKNOWN"` and names the absent sidecar.
 * A blanking run inside a span would therefore read as covered, so the covered count is a CEILING.
 * Never read it as "effort was measurable here".
 *
 * WHY IT TAKES AN EXPORTS FILE RATHER THAN THE CARD. `tools/cpap-corpus.mjs` owns the ResMed tree:
 * the ±60 s session grouping, the second-file-opens-a-new-set rule and the filename-stamp owner all
 * live there, and `tools/pb-agreement.mjs` already consumes its `--out`. A second EDF reader in this
 * file would be a second place for that grouping to be wrong.
 *
 * USAGE
 *   node tools/cpap-corpus.mjs --root <paired-day-folders> --out /tmp/cpap-exports.json
 *   node tools/effort-typing-census.mjs --cpap /tmp/cpap-exports.json --acc-dir <dir> [--out <rec>]
 *   node tools/effort-typing-census.mjs [--json] [--selftest] [--verdict-sample]
 */
import { readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fragmentBounds } from './acc-select-compare.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { PRODUCER_COMMIT_NOTE } from './fold-generation.mjs';
import { populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { getDsps, loadDsps } from './pat-matchrate-strict.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

export const GATE = 'effort-typing-census';
export const ACC_RE = /H10.*_ACC\.txt$/i;
export const RUNS_SIDECAR_SUFFIX = '_ACCRUNS.txt';
export const MARGINS_MS = [30000, 60000, 120000];

/* THE PAPER'S OWN INCLUSION RULE, quoted from §2 Methods: "Only apneas of ≥8 s with ≥90 s of
   preceding context were retained: 370 central and 31 obstructive". Both numbers are the paper's,
   so this cut is its criterion applied literally, never a filter this tool chose. */
export const PAPER_RULE = { minDurSec: 8, preContextMs: 90000 };

/* The paper's own trio, quoted so the gap is computed and never typed. Source: the abstract of
   `papers/effort-typing-null.html`, "392 apneas: 370 central, 31 obstructive with usable context". */
export const PUBLISHED = { nights: 22, apneas: 392, central: 370, obstructive: 31 };

/* ── PURE CORE ───────────────────────────────────────────────────────────────────────────────────
   Everything below takes data and returns data, so the selftest reaches it with no corpus. */

/** Every device-scored apnea in a `cpap-corpus.mjs` export set, flattened, with its day. */
export function apneaEvents(exportSet) {
  const nights = (exportSet && exportSet.exports) || [];
  const out = [];
  for (const n of nights) {
    for (const e of n.ganglior_events || []) {
      if (e.impulse !== 'apnea') continue;
      const cls = (e.meta && e.meta.class) || null;
      /* §∅ — an apnea whose class the device did not state is counted and named, never folded into
         one of the two classes and never dropped from the total. */
      out.push({ tMs: e.tMs ?? null, cls, durSec: (e.meta && e.meta.durSec) ?? null, day: n._day ?? null });
    }
  }
  return out;
}

/** `{ central, obstructive, unclassified }` over a list from `apneaEvents`. */
export function classTally(events) {
  const t = { central: 0, obstructive: 0, unclassified: 0 };
  for (const e of events) {
    if (e.cls === 'central') t.central++;
    else if (e.cls === 'obstructive') t.obstructive++;
    else t.unclassified++;
  }
  return t;
}

/* The stamp of a device-scored event is its END (`tools/event-stamp-side.mjs`, 2026-12-19), so an event
   covers [stamp − duration, stamp]. The record of 2026-11-30 comes from a version that ran the event
   forward from the stamp. */
/** True when the event, grown by `marginMs` on each side, fits inside ONE fragment's span. */
export function coveredBy(event, bounds, marginMs = 0) {
  if (!Number.isFinite(event.tMs)) return false;
  const a = event.tMs - (Number.isFinite(event.durSec) ? event.durSec * 1000 : 0) - marginMs;
  const b = event.tMs + marginMs;
  return bounds.some((s) => a >= s.t0 && b <= s.t1);
}

/** The paper's §2 rule: the apnea lasts at least `minDurSec`, and its preceding context fits a span. */
export function meetsPaperRule(event, bounds, rule = PAPER_RULE) {
  if (!Number.isFinite(event.tMs)) return false;
  /* §∅ — an event whose duration the device did not state cannot be tested against a duration floor.
     It is excluded and counted as untestable, never assumed to pass and never read as 0 s. */
  if (!Number.isFinite(event.durSec)) return false;
  if (event.durSec < rule.minDurSec) return false;
  const a = event.tMs - event.durSec * 1000 - rule.preContextMs;
  const b = event.tMs;
  return bounds.some((s) => a >= s.t0 && b <= s.t1);
}

/** sha256[0:12] over the sorted night labels — it pins the population and names no night. */
export function nightSetDigest(nights) {
  const sorted = [...new Set(nights.filter(Boolean))].sort();
  if (!sorted.length) return null;
  return createRequire(import.meta.url)('node:crypto')
    .createHash('sha256')
    .update(sorted.join('|'))
    .digest('hex')
    .slice(0, 12);
}

/**
 * The census. Pooled counts only: a per-night row would publish one of the owner's own recordings
 * (owner ruling 2026-09-24, gate `tools/record-privacy.mjs`), so the night SET travels as a digest.
 */
export function census(events, bounds) {
  const covered = events.filter((e) => coveredBy(e, bounds, 0));
  const byMargin = {};
  for (const m of MARGINS_MS) {
    const c = events.filter((e) => coveredBy(e, bounds, m));
    byMargin[`${m / 1000}s`] = { apneas: c.length, ...classTally(c) };
  }
  const byRule = events.filter((e) => meetsPaperRule(e, bounds));
  const untestable = events.filter((e) => !Number.isFinite(e.durSec)).length;
  return {
    paperRule: {
      rule: { minDurSec: PAPER_RULE.minDurSec, preContextSec: PAPER_RULE.preContextMs / 1000, source: 'papers/effort-typing-null.html §2 Methods' },
      nights: new Set(byRule.map((e) => e.day).filter(Boolean)).size,
      apneas: byRule.length,
      ...classTally(byRule),
      untestableDuration: untestable,
      nightSetDigest: nightSetDigest(byRule.map((e) => e.day))
    },
    paired: {
      nights: new Set(events.map((e) => e.day).filter(Boolean)).size,
      apneas: events.length,
      ...classTally(events),
      nightSetDigest: nightSetDigest(events.map((e) => e.day))
    },
    covered: {
      nights: new Set(covered.map((e) => e.day).filter(Boolean)).size,
      apneas: covered.length,
      ...classTally(covered),
      nightSetDigest: nightSetDigest(covered.map((e) => e.day))
    },
    byMargin,
    accFragments: bounds.length,
    accHours: bounds.reduce((a, s) => a + (s.t1 - s.t0) / 3.6e6, 0)
  };
}

/**
 * The ONE enumeration rule for this unit, named so `snapshotEntries` can publish it. An inline
 * arrow passed as `list` reads `rule: null` there, and the population would then name no lister
 * (`tools/corpus-scope-core.mjs:381`).
 */
export function listAccFragments(dir, io = { readdirSync }) {
  return io.readdirSync(dir).filter((f) => ACC_RE.test(f));
}

/** The ACC spans of every H10 fragment in `dir`, plus whether a validity sidecar exists. */
export function accBounds(dir, parseTimestamp, io = { readdirSync }) {
  /* 🔴 THE SIDECAR SEARCH READS THE UNFILTERED LISTING. Held against the ACC-only list it could
     never hit: `_ACCRUNS.txt` does not end in `_ACC.txt`, so `ACC_RE` drops every sidecar before
     the question is asked, and the count then reads 0 over a tree that carries them. The answer
     for THIS corpus is 0 either way (§∅ — validity stays UNKNOWN), and a detector that cannot say
     otherwise is not evidence of it. */
  const all = io.readdirSync(dir);
  const names = listAccFragments(dir, io);
  /* The span reader is injectable for the same reason the listing is: a selftest that reached the
     real `fragmentBounds` would need a corpus to test the enumeration. */
  const readBounds = io.bounds || fragmentBounds;
  const bounds = [];
  const refusals = [];
  let sidecars = 0;
  for (const f of names.sort()) {
    if (all.includes(f.replace(/_ACC\.txt$/i, RUNS_SIDECAR_SUFFIX))) sidecars++;
    const b = readBounds(join(dir, f), parseTimestamp);
    /* §∅ — a fragment whose first or last stamp does not parse is a refusal of this run, reported
       by name. It is never silently skipped, and it never contributes a span of zero. */
    if (!b) refusals.push({ file: f, why: 'the first or last row carries no readable stamp (DexClock.parseTimestamp)' });
    else bounds.push(b);
  }
  return { bounds, refusals, files: names.length, sidecars };
}

export function verdictOf(c, commit, opts = {}) {
  const gap = PUBLISHED.apneas - c.paperRule.apneas;
  const eligible = c.paired.apneas;
  const checked = c.paperRule.apneas;
  const status = eligible === 0 ? 'NOT_RUN' : gap === 0 ? 'PASS' : 'SHORTFALL';
  const reason =
    status === 'PASS'
      ? null
      : status === 'NOT_RUN'
        ? 'the export set carries no device-scored apnea, so nothing was counted'
        : `the paper publishes ${PUBLISHED.apneas} apneas over ${PUBLISHED.nights} nights; its OWN §2 rule, applied to this corpus, retains ${c.paperRule.apneas} over ${c.paperRule.nights} nights, a gap of ${gap}. Every event inside an ACC span at all is ${c.covered.apneas}, and every event on a paired night is ${c.paired.apneas}, so even the ceiling is under the published count. No other filter was searched for`;
  const v = Verdict.make({
    gate: GATE,
    status,
    population: { checked, eligible, excluded: eligible - checked },
    criterion: { name: 'published_apneas_minus_reproduced', threshold: 0, unit: 'events', direction: 'lte' },
    /* NOT_RUN carries `result: null` by contract — nothing was examined, so nothing was measured. */
    result:
      status === 'NOT_RUN'
        ? null
        : {
            published: PUBLISHED,
            reproduced: c.paperRule,
            insideAnAccSpan: c.covered,
            wholeNightSuperset: c.paired,
            byMargin: c.byMargin,
            accFragments: c.accFragments,
            accHours: Number(c.accHours.toFixed(1)),
            accValidity: 'UNKNOWN',
            accValidityNote: `no \`${RUNS_SIDECAR_SUFFIX}\` sidecar ships beside any H10 fragment, so a span is a CEILING on coverage and never a promise of signal (§∅)`,
            ...(opts.result || {})
          },
    evidence: ['tools/effort-typing-census.mjs', 'tools/cpap-corpus.mjs', 'papers/effort-typing-null.html', 'papers/PAPERS-AUDIT.md'],
    reason,
    producedBy: {
      tool: 'tools/effort-typing-census.mjs',
      commit: commit || null,
      ...(commit ? {} : { commitReason: 'no commit was asked of this tree — the sample and the selftest read no corpus, so they claim no measurement' })
    }
  });
  /* `validate` returns `{ ok, errors, checked }` — an object, never an array (gate rule
     `no-verdict-validate-length`). */
  const ck = Verdict.validate(v);
  if (!ck.ok) throw new Error(`${GATE} emitted an invalid verdict: ${ck.errors.join('; ')}`);
  return v;
}

/** The published-number record. Pooled figures, a night digest, and no per-night key anywhere. */
export function recordOf(c, v, meta) {
  return {
    schema: 'tepna.published-number-record/1',
    producer: 'tools/effort-typing-census.mjs',
    producerCommit: v.producedBy.commit,
    producerCommitNote: PRODUCER_COMMIT_NOTE,
    /* §∅ — when git could not name HEAD the record says so in its own field, and the shared note above
       keeps its one wording for every producer. */
    producerCommitAbsentReason: v.producedBy.commit ? null : v.producedBy.commitReason,
    invocation: meta.invocation,
    generated: meta.generated,
    inputs: {
      /* NEITHER INPUT PATH IS PUBLISHED. The exports file is a scratch file, and a scratch path read
         as provenance sends a reader to a tree that does not exist (the defect #6314 fixed for
         `--figures`). The night-set digests under `result.census` pin the population instead. */
      cpapExports: 'the --out of tools/cpap-corpus.mjs over the paired day folders, a scratch file whose path this record does not publish',
      pairedNightSetDigest: meta.pairedNightSetDigest,
      accDir: meta.accDir,
      committed: false,
      note: 'the CPAP card and the H10 exports are real overnight recordings, never committed and never fetched by the suite; this record publishes pooled counts and a night-set digest, and names no night (owner ruling 2026-09-24)'
    },
    publishedIn: 'papers/effort-typing-null.html §1 (abstract) and §2 (corpus)',
    deterministic: 'the census counts device-scored events against file spans, so one export set and one ACC directory give one table',
    population: v.population,
    refusals: meta.refusals,
    claims: {
      note: "the census the paper's OWN §2 rule retains, which is not the census it printed — see `publishedTrio` and the verdict reason",
      ruleNights: c.paperRule.nights,
      ruleApneas: c.paperRule.apneas,
      ruleCentral: c.paperRule.central,
      ruleObstructive: c.paperRule.obstructive,
      pairedNights: c.paired.nights,
      pairedApneas: c.paired.apneas,
      pairedCentral: c.paired.central,
      pairedObstructive: c.paired.obstructive,
      coveredNights: c.covered.nights,
      coveredApneas: c.covered.apneas,
      coveredCentral: c.covered.central,
      coveredObstructive: c.covered.obstructive,
      accFragments: c.accFragments,
      publishedApneas: PUBLISHED.apneas,
      publishedGap: PUBLISHED.apneas - c.paperRule.apneas
    },
    publishedTrio: {
      ...PUBLISHED,
      source: 'the abstract of papers/effort-typing-null.html, from the original July 2026 harness',
      reproduces: false,
      note: 'no cut of this corpus reaches it, and this tool does not search for one (board #10460)'
    },
    result: { verdict: v, census: c }
  };
}

/* ── SELFTEST ─────────────────────────────────────────────────────────────────────────────────────
   `ok` counts, so a deleted assertion moves the printed number (`tools/selftest-all.mjs`). */
let PASSED = 0;
function ok(cond, what) {
  if (!cond) {
    console.error(`  ✗ ${what}`);
    process.exitCode = 1;
    return;
  }
  PASSED++;
}

function selftest() {
  const ev = (tMs, cls, durSec, day) => ({ tMs, impulse: 'apnea', meta: { class: cls, durSec }, _day: day });
  const set = {
    exports: [
      { _day: '20260101', ganglior_events: [ev(20000, 'central', 10, '20260101'), ev(50000, 'obstructive', 10, '20260101'), { impulse: 'hypopnea', tMs: 2000, meta: {} }] },
      /* The second night carries an apnea the device typed and one it did not, and the untyped one
         also states NO duration — the two §∅ cases a census must count without inventing either. */
      { _day: '20260102', ganglior_events: [ev(900000, 'central', 10, '20260102'), ev(910000, null, null, '20260102')] }
    ]
  };
  const ap = apneaEvents(set);
  ok(ap.length === 4, 'apneaEvents takes the apneas and leaves the hypopnea');
  const t = classTally(ap);
  ok(t.central === 2 && t.obstructive === 1 && t.unclassified === 1, 'an apnea with no device class is counted as unclassified, never folded into a class');

  /* One fragment covering the first night only. */
  const bounds = [{ file: 'a_ACC.txt', t0: 0, t1: 60000 }];
  const c = census(ap, bounds);
  ok(c.paired.apneas === 4 && c.paired.nights === 2, 'the paired cut counts every apnea on every night');
  ok(c.covered.apneas === 2 && c.covered.nights === 1, 'the covered cut keeps only the events inside a span');
  ok(c.covered.central === 1 && c.covered.obstructive === 1, 'the covered cut tallies its own classes');
  ok(c.paired.nightSetDigest !== c.covered.nightSetDigest, 'the two cuts carry different night digests, because they are different populations');
  ok(/^[0-9a-f]{12}$/.test(c.covered.nightSetDigest), 'a digest is 12 hex characters and names no night');
  ok(nightSetDigest([]) === null, 'an empty night set digests to null, never to the hash of an empty string');
  ok(nightSetDigest(['b', 'a']) === nightSetDigest(['a', 'b', 'a']), 'the digest reads a SET in sorted order, so file order cannot move it');

  /* The margin is what the paper's "usable context" would need, so it is measured, not assumed. */
  ok(c.byMargin['30s'].apneas === 0, 'a 30 s margin drops both covered events, because each sits inside 30 s of a span edge');
  ok(coveredBy({ tMs: 30000, durSec: 10 }, bounds, 0) === true, 'an event well inside the span is covered');
  ok(coveredBy({ tMs: 5000, durSec: 10 }, bounds, 0) === false, 'an event that STARTED before the span is not covered');
  ok(coveredBy({ tMs: 59000, durSec: 10 }, bounds, 0) === true, 'an event that ended just inside the span is covered: the stamp is its end');
  ok(
    meetsPaperRule({ tMs: 99000, durSec: 10 }, [{ t0: 0, t1: 200000 }]) === false && meetsPaperRule({ tMs: 101000, durSec: 10 }, [{ t0: 0, t1: 200000 }]) === true,
    'the 90 s of context count back from the START of the event'
  );
  ok(coveredBy({ tMs: null, durSec: 10 }, bounds, 0) === false, '§∅ an event with no stamp is not covered — an absent stamp is never treated as 0');
  ok(coveredBy({ tMs: 1000, durSec: null }, bounds, 0) === true, 'an event with no duration is a POINT, and the point is inside');
  ok(coveredBy({ tMs: 1000, durSec: 10 }, [], 0) === false, 'CONTROL · with no fragment nothing is covered, and the call does not throw');

  /* CONTROL · the verdict passes only when the published trio is reproduced. */
  const vShort = verdictOf(c, 'abc1234');
  ok(vShort.status === 'SHORTFALL', 'a census under the published count is a SHORTFALL, not a PASS and not a FAIL');
  ok(vShort.population.checked + vShort.population.excluded === vShort.population.eligible, 'the population arithmetic closes');
  ok(new RegExp(`gap of ${PUBLISHED.apneas - c.paperRule.apneas}`).test(vShort.reason), 'the reason states the gap in events, computed and not typed');
  ok(c.paperRule.apneas === 0, 'the paper rule keeps nothing in the fixture: a 10 s event needs 90 s of context, and the fixture span is 60 s');
  ok(c.paperRule.untestableDuration === 1, '§∅ an event with no stated duration is counted as untestable, never assumed to pass the 8 s floor');
  ok(vShort.result.accValidity === 'UNKNOWN', '§∅ ACC validity reports UNKNOWN, never "no blanking runs"');
  const synthetic = { ...c, paired: { ...c.paired, apneas: PUBLISHED.apneas }, paperRule: { ...c.paperRule, apneas: PUBLISHED.apneas } };
  ok(verdictOf(synthetic, 'abc1234').status === 'PASS', 'CONTROL · a census that DOES reach the published count passes, so the SHORTFALL above is a measurement');
  ok(
    verdictOf({ ...c, paired: { ...c.paired, apneas: 0 }, covered: { ...c.covered, apneas: 0 } }, null).status === 'NOT_RUN',
    'an empty export set is NOT_RUN — no apnea read is no result, never a clean census'
  );

  const rec = recordOf(c, vShort, { invocation: 'x', generated: '2026-11-30', pairedNightSetDigest: c.paired.nightSetDigest, accDir: 'd', refusals: [] });
  ok(!JSON.stringify(rec.inputs).includes('/tmp/'), 'the record publishes no scratch path for its inputs');
  ok(rec.claims.publishedGap === PUBLISHED.apneas - c.paperRule.apneas, 'the record publishes the gap, so a reader does not subtract by hand');
  ok(rec.claims.ruleApneas === c.paperRule.apneas && rec.claims.ruleNights === c.paperRule.nights, 'the record claims the paper-rule cut under its own keys, which is what a marker binds to');
  ok(rec.publishedTrio.reproduces === false, 'the record states in one field that the published trio does not reproduce');
  const bytes = JSON.stringify(rec, null, 2);
  ok(!/\d{8}_\d{6}/.test(bytes) && !/"night1"|20260101":/.test(bytes.replace(/nightSetDigest[^,]*/g, '')), 'the record carries no capture stamp and no per-night key (gate record-privacy)');
  ok(JSON.stringify(JSON.parse(bytes), null, 2) === bytes, 'the record is byte-idempotent under its own canonical rewrite (suite group 284)');

  /* THE ENUMERATION, over an injected listing — the one hazard a pure core cannot reach. */
  const listing = ['H10_a_ACC.txt', 'H10_a_ACCRUNS.txt', 'H10_b_ACC.txt', 'H10_b_ECG.txt', 'VERITY_c_ACC.txt'];
  const io = { readdirSync: () => listing, bounds: () => null };
  ok(listAccFragments('d', io).join() === 'H10_a_ACC.txt,H10_b_ACC.txt', 'the lister takes the H10 ACC fragments and leaves the sidecar, the ECG and the other device');
  const ab = accBounds('d', () => null, io);
  ok(ab.files === 2, 'accBounds counts the fragments the lister offered');
  ok(ab.sidecars === 1, 'a validity sidecar is FOUND — it is held against the unfiltered listing, which ACC_RE would have dropped it from');
  ok(ab.bounds.length === 0 && ab.refusals.length === 2, '§∅ a fragment with no readable stamp is refused by name, never given a span of zero');
  ok(listAccFragments('d', { readdirSync: () => [] }).length === 0, 'CONTROL · an empty directory offers nothing, and the lister does not throw');

  console.log(`effort-typing-census selftest: ${PASSED} assertions passed`);
}

function headCommit(root = ROOT) {
  try {
    return createRequire(import.meta.url)('node:child_process')
      .execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim();
  } catch {
    return null;
  }
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--json', '--selftest', '--verdict-sample'], valued: ['--cpap', '--acc-dir', '--out'] }, { tool: GATE });
  const opt = (k, d = null) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
  };
  if (argv.includes('--selftest')) {
    selftest();
  } else if (argv.includes('--verdict-sample')) {
    /* An illustrative object for `verify:verdict-adoption`, printed ALONE. It reads no corpus, so it
       claims no measurement: the commit is null with a reason. */
    const c = census([{ tMs: 1000, cls: 'central', durSec: 10, day: '20260101' }], [{ file: 'a', t0: 0, t1: 60000 }]);
    console.log(JSON.stringify(verdictOf(c, null)));
  } else {
    const cpap = opt('--cpap');
    const accDir = opt('--acc-dir');
    if (!cpap || !accDir) {
      console.error(
        `${GATE}: --cpap <cpap-exports.json> and --acc-dir <dir> are both required.\n` +
          '  node tools/cpap-corpus.mjs --root <paired-day-folders> --out /tmp/cpap-exports.json\n' +
          `  node tools/${GATE}.mjs --cpap /tmp/cpap-exports.json --acc-dir "<ACC dir>" [--out <record>]\n`
      );
      process.exit(2);
    }
    const root = judgeRootOrDie(import.meta.url);
    /* ONE PARSER. The stamps come through `DexClock.parseTimestamp` in the realm
       `pat-matchrate-strict.mjs` already builds, never through `new Date(str)` (Clock Contract §2). */
    loadDsps();
    const { DexClock } = getDsps();
    if (!DexClock || typeof DexClock.parseTimestamp !== 'function') {
      console.error(`${GATE}: the clock realm did not load, and this tool never parses a stamp by hand (Clock Contract §2).`);
      process.exit(2);
    }
    const parseTimestamp = (x) => DexClock.parseTimestamp(x);
    const exportSet = createRequire(import.meta.url)(cpap.startsWith('/') ? cpap : join(process.cwd(), cpap));
    /* THE POPULATION THIS RUN SCORED OVER, opened before the read and closed after it. The ACC
       directory is a path a flag supplies, so a fragment that arrives or leaves mid-run would move
       every count below with nothing to show it (row
       2026-10-21-forty-one-corpus-enumerators-report-no-population). The verdict goes to stdout and
       NOT into the record: its members are capture filenames, and the record publishes no night. */
    const before = snapshotEntries(accDir, { list: listAccFragments, unit: 'fragments' });
    const { bounds, refusals, files, sidecars } = accBounds(accDir, parseTimestamp);
    const population = populationVerdict(before, snapshotEntries(accDir, { list: listAccFragments, unit: 'fragments' }), {
      commit: headCommit(root),
      commitReason: headCommit(root) ? null : 'git could not name HEAD in this checkout',
      tool: `tools/${GATE}.mjs`,
      evidence: [`tools/${GATE}.mjs`]
    });
    const ap = apneaEvents(exportSet);
    const c = census(ap, bounds);
    const v = verdictOf(c, headCommit(root), { result: { accFiles: files, accSidecars: sidecars } });
    if (argv.includes('--json')) console.log(JSON.stringify(v, null, 2));
    for (const r of refusals) console.error(`  ✗ ${r.file}: ${r.why}`);
    console.log(
      `${GATE}: ${v.status} — the paper's own §2 rule retains ${c.paperRule.apneas} apnea(s) ` +
        `(${c.paperRule.central} central / ${c.paperRule.obstructive} obstructive) over ${c.paperRule.nights} night(s); ` +
        `inside an ACC span at all ${c.covered.apneas}; every paired night ${c.paired.apneas} over ${c.paired.nights}; ` +
        `${files} ACC fragment(s), ${sidecars} validity sidecar(s)`
    );
    if (v.reason) console.log(`  reason: ${v.reason}`);
    console.log(`  corpus-population: ${population.status} — ${population.population.checked} of ${population.population.eligible} fragment(s) stable across the run`);
    if (population.reason) console.log(`  population reason: ${population.reason}`);
    const rule = ruleLine(population);
    if (rule) console.log(rule);
    const out = opt('--out');
    if (out) {
      const wroot = writeRootOrDie(import.meta.url);
      const meta = {
        invocation: `node tools/${GATE}.mjs --cpap <cpap-exports.json> --acc-dir <the H10 export directory, which this record does not publish>`,
        generated: new Date().toISOString().slice(0, 10),
        pairedNightSetDigest: c.paired.nightSetDigest,
        accDir: '<the H10 export directory, which this record does not publish>',
        refusals
      };
      const rec = recordOf(c, v, meta);
      writeFileSync(join(wroot, out), `${JSON.stringify(rec, null, 2)}\n`);
      console.log(`▸ wrote ${out}`);
    }
    process.exit(0);
  }
}
