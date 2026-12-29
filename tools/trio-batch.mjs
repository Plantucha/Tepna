/*
 * tools/trio-batch.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * TRIO BATCH — raw Polar Sensor Logger + O2Ring capture folder → per-night trio node-exports,
 * in the exact shape `tools/tch-multinight.mjs --dir` ingests (one subdir per night, three
 * `ganglior.node-export` JSONs: ECGDex · PpgDex · OxyDex).
 *
 * Closes the DATA half of INTEGRATOR-THREE-CORNERED-HAT-FOLLOWUPS-III §1 ("the remaining owed
 * work is DATA, not code — commit ≥~5 more nights' three node-export JSONs and `--dir` prints
 * the real distribution").
 *
 * WHY A SEPARATE TOOL (not a DSP change): it only ORCHESTRATES the already-committed headless
 * compute() surfaces (ECGDex/PpgDex/OxyDex) — it adds no signal processing of its own, so it
 * moves no bundle and no manifestHash.
 *
 * PRIVACY (non-negotiable). The source capture folder is raw personal medical data and is
 * gitignored. This tool:
 *   - NEVER copies raw signal out of the source folder — it emits DERIVED summaries only;
 *   - runs every export through the SHARED `dexScrubExport` (dex-export.js) before writing, which
 *     drops `recording.device/serial/model` + input filenames/hashes and stamps `scrubbed:true`;
 *   - writes output filenames from the NIGHT + node only — never a device serial (dex-export.js §46:
 *     "NO device serial. The only sanctioned disambiguator is the short content digest").
 *
 * NIGHT BOUNDARY. Filename date ≠ night: a Verity PPG starting 2026-06-27T23:58 belongs to the
 * same night as an O2Ring stamped 2026-06-28T00:0x. A recording is assigned to the night of
 * (start − 12 h), so an evening start and the post-midnight hours of the same sleep both land on
 * the evening's date. Daytime (non-nocturnal) captures therefore land on the PREVIOUS night's key.
 *
 * WHAT MAKES A WINDOW A NIGHT — CLOCK TIME, NOT DURATION. This used to be a pure duration test
 * (`--min-hours`), resting on the comment below that "the O2Ring is always the sleep session". That
 * stopped being true the moment the capture box started recording continuously: on 2026-07-26 an
 * AWAKE 14:33→18:15 afternoon block cleared 3 h with all three sensors worn, entered the corpus as
 * night `2026-07-26`, and posted the worst sigma in it (PpgDex 8.31, OxyDex 5.16 bpm — sitting up
 * and moving is exactly what wrecks armband PPG and finger pulse-ox). Nothing was wrong with the
 * data; it simply was not a night, and it dragged the corpus median from 4.24 to 6.21 bpm.
 *
 * So a window must now be MOSTLY NOCTURNAL: more than half of the three-way overlap has to fall
 * inside `--night-band` (default 21:00–09:00 floating wall clock). A MAJORITY test, not an absolute
 * one — an absolute floor either rejects a genuine short night (2026-07-23 is 2.6 h at 03:00) or
 * admits a 19:00→22:30 evening block on the 1.5 h of it that happens to land after 21:00. The
 * fraction does not care how long the window is, only where it sits. `--keep-daytime` bypasses it,
 * which is what that flag always claimed to do and now actually does.
 *
 * USAGE
 *   node tools/trio-batch.mjs --src "<capture dir>" [options]
 *   (no --max-old-space-size needed — the dispatcher sizes each child's heap from the probed host)
 *
 *     --src <dir>        raw capture folder (required)
 *     --out <dir>        output root (default: uploads/trio) — one subdir per night
 *     --night <key>      only this night (YYYY-MM-DD); repeatable
 *     --limit <n>        process at most n nights — the n this run will DO, taken after the order below
 *     --deadline <spec>  stop before this moment instead of dying under a supervisor's kill: `90m`,
 *                        `2.5h`, `600s`, or epoch SECONDS. A night starts only while the time left
 *                        covers it; absent means NO deadline, never a default cap (§∅)
 *     --oldest-first     dispatch oldest night first (DEFAULT: newest first, so a run that is killed
 *                        at a time cap has folded the most recent captures, not re-folded a backlog)
 *     --min-hours <h>    skip a recording shorter than h hours (default 3)
 *     --min-overlap <h>  required three-way overlap (default 1 — tch-multinight needs ≥12 5-min epochs)
 *     --night-band <a-b> nocturnal hours, local wall clock (default 21-9); may wrap midnight
 *     --keep-daytime     do not filter non-nocturnal captures
 *     --skip-existing    skip a night already computed from the SAME inputs by the SAME code
 *     --force            recompute everything, stamp or no stamp (beats --skip-existing)
 *     --jobs <n>         nights to compute in parallel (default: AUTO — probed from the host)
 *     --dry-run          plan only: print the night/file plan, compute nothing, write nothing
 *     --json             also print the run-level tepna.verdict/1 object (the per-night ones are always
 *                        written to <out>/trio-batch-verdicts.json on a real run — VERDICT-CONTRACT §3b #7)
 *     --verdict-sample   emit one synthetic run-level verdict and exit (the adoption gate's corpus-free probe)
 *     --selftest         known-answer checks for the nocturnal gate (no corpus; one scratch dir for the content hash)
 *     --code-digest      print the digest of THE CURRENT TREE's compute closure (the `codeDigest` every .trio-stamp
 *                        records) as one line on stdout and exit — no --src, no corpus, nothing written
 *     --child            internal: compute ONE night and exit. It prints its own code version first
 *                        (`##trio-child-code`), and the parent STOPS the run when that differs from its
 *                        own — a deploy landing mid-backfill otherwise splits one fold across two trees.
 *                        Exit 3 is that stop; exit 1 is a child failure; exit 2 is a refusal to start.
 *     --check-markers    walk --src for `.superseded` markers, run the production resolver against the pair each
 *                        marker itself names, print one tepna.verdict/1 and exit — plans no night, writes nothing
 *
 * THE JUDGE READING (§6 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). The verdict judges the nights under
 * `--src`, which the caller names, with the compute modules beside this file. The one Git child asks for the
 * commit of those modules. The fold service of the capture box runs this file by its full path, and a refusal
 * there would stop the nightly fold. So this tool keeps its reach.
 *
 * PARALLELISM + MEMORY. Nights run as CHILD PROCESSES, pool-capped. The cap is PROBED, not assumed:
 * a night peaks at ~0.9 GB (a ~330 MB PPG text held while it parses into Float32 channels, plus a
 * ~180 MB ECG), so on a small machine RAM binds before CPU does. The tool takes min(cores−1, free
 * RAM ÷ ~1.2 GB) and prints what it picked and why — over-committing here does not merely slow the
 * run, it gets the process OOM-killed mid-corpus. Process-per-night (not threads) means each night's
 * memory is returned to the OS on exit, so nothing accumulates across the corpus, and no
 * --max-old-space-size is needed on the command line: the parent sizes each child's heap to the host.
 */
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  existsSync,
  mkdirSync,
  statSync,
  openSync,
  readSync,
  closeSync,
  fstatSync,
  realpathSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  createReadStream
} from 'node:fs';
import { Readable } from 'node:stream';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
/* t0 from the file's first data row — see tools/trio-anchor.mjs for the rule and why the name is not it. */
import { anchoredRec, concurrentWith, ivIntersect, ivSpan, mergeIv, splitStoredRing, startOf, storedRingStamp } from './trio-anchor.mjs';
import { join, dirname, resolve, relative, basename, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import os from 'node:os';
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { fitDatToSpo2Csv, readDat, readSpo2Csv, ringClockErrorS, ringSeconds, ringUnreadNote, timefitDisagrees } from './o2ring-dat-timefit.mjs';
import { buildRecord, appendFold, LEDGER_NAME } from './fold-provenance.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { joinRingText, ringRefusalText, stateUncutSettle, unreviewedDrops } from './trio-fold-export.mjs';
import { annotateNoStart, keptOverlapHours, mergeEcg, mergePpg, sessionsLeftOutBlock, unmeasuredLeftOutBlock } from './trio-fold-merge.mjs';
import { readLinesBounded } from './read-lines-bounded.mjs';

const __filename = fileURLToPath(import.meta.url); // re-spawned as the child (see DISPATCH)
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '..');
// ESM-MIGRATION: a co-loaded DSP (ecgdex-dsp.js …) may be a dual-mode ES module — shed its top-level
// export/import via the single classicify source before vm-loading (no-op on classic files).
const DexBuild = createRequire(import.meta.url)('./build-core.js');
// §F5 — the clock lines are formatted by a PURE module so their wording is gateable. Nothing inside
// this file is callable from a test (the night loop runs at import), which is why these had none.
const DriftReport = createRequire(import.meta.url)('./drift-report.js');

/* ── args ────────────────────────────────────────────────────────────────── */
const argv = process.argv.slice(2);
/* REFUSE A TOKEN NOBODY READS, before anything is planned or written — residue
   2026-09-28-trio-batch-ignores-an-unknown-flag-so-a-near-miss-writes-the-corpus. `--dry` for `--dry-run`
   was silently ignored and this tool then COMPUTED AND WROTE while its help promised neither. The two lists
   are what the code actually reads (`flag(`/`opt(`/`optAll(` below), not what the header documents: four of
   them — `--cpap`, `--only-node`, `--allow-partial`, `--child` — are undocumented, and `--child` is passed
   by this file's own dispatcher, so a guard built from the help would refuse its own children. */
/* `process.argv` BELONGS TO WHOEVER IS RUNNING. At module scope this refusal reads the IMPORTER's
   arguments, so an import of anything in this file judged flags it never passed (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). The guard runs for the CLI only. */
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  refuseUnknownArgvOrExit(
    argv,
    {
      valued: ['--src', '--out', '--night', '--limit', '--min-hours', '--min-overlap', '--night-band', '--jobs', '--cpap', '--only-node', '--deadline'],
      boolean: [
        '--keep-daytime',
        '--oldest-first',
        '--skip-existing',
        '--force',
        '--dry-run',
        '--json',
        '--verdict-sample',
        '--selftest',
        '--allow-partial',
        '--child',
        '--code-digest',
        '--check-markers'
      ]
    },
    { tool: 'trio-batch' }
  );
}
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const optAll = (n) => {
  const out = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === n && argv[i + 1]) out.push(argv[i + 1]);
  return out;
};

const SRC = opt('--src', null);
// resolve(), not join(): join(ROOT, '/abs/path') CONCATENATES and would write inside the repo.
const OUT_DEFAULT = 'uploads/trio';
const OUT = resolve(ROOT, opt('--out', OUT_DEFAULT));
/* The default output tree, resolved exactly as OUT is. `foldLedgerPathFor` compares RESOLVED paths, so
   an explicit `--out uploads/trio` — the form `tepna-trio-fold.service` passes — is the default here and
   not a redirect. */
const OUT_RESOLVED_DEFAULT = resolve(ROOT, OUT_DEFAULT);
/* The output tree as the verdict's evidence names it: repo-relative, because `OUT` is absolute and
   `trio-batch-verdicts.json` is committed, so the absolute form put a home path into every fold
   commit and secret-scan red it (#5960, #5975). A tree outside this checkout has no repo path, so
   the entry says so and prints no host path. Residue
   `2026-11-26-trio-batch-verdict-evidence-carries-an-absolute-path`. */
const evidenceOut = () => {
  const rel = relative(ROOT, OUT);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : `--out ${basename(OUT)} (outside this checkout)`;
};
const ONLY = optAll('--night');
const LIMIT = parseInt(opt('--limit', '0'), 10) || 0;
/* READ ONCE, so every later check measures against the SAME moment. A relative spec resolved per
   check would move the wall forward on each one, which is a wall that never arrives. */
const DEADLINE = parseDeadline(opt('--deadline', ''), Date.now());
if (IS_CLI && DEADLINE.bad) {
  console.error(`--deadline: cannot read ${JSON.stringify(DEADLINE.bad)} — use 90m, 2.5h, 600s, or epoch seconds`);
  process.exit(2);
}
const DEADLINE_MS = DEADLINE.at;
/* the QUALITY tolerance beside the 15 bpm fault gate — the value the residue measured with, above the
   ~0.44–1 bpm σ the corpus estimates and below any fault a device could produce */
const HR_QUALITY_TOL_BPM = 3;
const MIN_HOURS = parseFloat(opt('--min-hours', '3'));
// Three-way overlap floor. NOT invented: tch-multinight needs ≥12 five-min epochs (= 1 h) to solve a
// night, and sensor-trio-worker.js:307 floors at 1000 s. 1 h satisfies both. Do not raise it without
// reason — a stricter floor silently discards eligible nights.
const MIN_OVERLAP = parseFloat(opt('--min-overlap', '1'));
const KEEP_DAYTIME = flag('--keep-daytime');
/* Optional CPAP DATALOG root. When given, each night's offset is FITTED from the wearables and
   printed with per-sensor attribution. Optional on purpose: the trio fold must work for anyone
   without a CPAP, and a missing card is not an error, it is simply one fewer thing to report.

   ACCEPTS EITHER the card ROOT (the thing `cpap_harvest` mirrors — `SETTINGS/`, `STR.edf`, `DATALOG/`)
   OR `DATALOG` itself, because the lookup below is `join(CPAP_DIR, '20260730')` and pointing it one
   level too high fails as "no CPAP events for this night" — which reads like *the CPAP did not record*
   rather than *you gave me the wrong directory*. A silent wrong answer for a path typo is not worth
   defending; if `<dir>/DATALOG` exists, that is unambiguously what was meant. */
const CPAP_DIR = (() => {
  const raw = opt('--cpap', null);
  if (!raw) return null;
  const inner = join(raw, 'DATALOG');
  return existsSync(inner) && statSync(inner).isDirectory() ? inner : raw;
})();
/* §4 — admit nights that are not full trios. OFF by default: this tool feeds every other analysis
   in the repo, and a night that is not a fusion trio must not silently start appearing in one. */
const ALLOW_PARTIAL = flag('--allow-partial');
const SKIP_EXISTING = flag('--skip-existing');
// --force recomputes everything, stamp or no stamp. The engine is still being tuned, so "redo it all
// under today's code" has to be one flag away — and it must BEAT --skip-existing when both are given.
const FORCE = flag('--force');
/* 🔴 DISPATCH ORDER — NEWEST NIGHT FIRST, and the default is the fix. The box fold runs under a
   systemd `TimeoutStartSec` and REACHES it: measured 2026-12-01, 38 of 57 nights at 4.71 min/night,
   then SIGTERM. Three facts compose into a livelock. The plan was date-ASCENDING; the cap cuts the
   tail; and `CODE_DIGEST` covers 13 compute modules, one of which moved on 26 of 31 November days, so
   every `.trio-stamp` was void and `--skip-existing` skipped nothing. Every run therefore re-folded
   the same oldest nights, died in the same place, and never reached the newest — the 19 nights after
   2026-11-10 had NO export and no further run would have produced one. Newest-first delivers last
   night's capture on every run and leaves the backlog at the old end, where the inputs no longer
   change. `--oldest-first` restores the old order for a deliberate chronological backfill. */
const OLDEST_FIRST = flag('--oldest-first');
// Internal: a child told to compute exactly ONE node of one night (see the node-split dispatch).
const ONLY_NODE = opt('--only-node', null);
const TRIO_NODES = ['ECGDex', 'PpgDex', 'OxyDex'];
/* Which plan field feeds which trio node, and the closed vocabulary of reasons a night can carry no
   stamp. Declared HERE rather than beside `unstampedReason` because `--selftest` runs before anything
   below it initializes, so a const declared later is dead to it (see the note at --selftest). */
const NODE_INPUT_KEY = { ECGDex: 'ecg', PpgDex: 'ppg', OxyDex: 'oxy' };
const UNSTAMPED_REASONS = ['unmeasured', 'stamp-unreadable', 'not-attempted', 'input-absent', 'exports-missing', 'stamp-absent'];
/* THE MARKER KEYING FIELDS and their labels, in the order a report names them — declared up here for
   the same reason as the two above: `--selftest` runs during module evaluation and a const declared
   further down is in its temporal dead zone (measured: a ReferenceError at the first marker leg). */
const MARKER_KEYING = [
  ['target', 'target'],
  ['bytes', 'size'],
  ['keptBytes', "keeper's size"],
  ['keptHash', "keeper's first-MiB hash"]
];
/* WHICH PROBE OUTCOMES ARE EXCLUSIONS rather than findings — up here for the same reason, and measured:
   declared beside `markerProbePopulation` it was in the temporal dead zone of the selftest that calls it,
   and the first leg over a non-empty list threw a ReferenceError instead of asserting. */
const MARKER_PROBE_EXCLUDED = ['KEEPER-ABSENT', 'SMALL-ABSENT'];
const joinAnd = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/* COUNT THE TRIO, NOT EVERY .json IN THE FOLDER. Completeness used to be
   `readdirSync(dir).filter(f => f.endsWith('.json')).length === 3`, which silently made the trio test
   mean "exactly three JSON files exist" — so the moment a night gained a FOURTH export (the O2Ring
   finger site, below) every night would read incomplete, re-fold on every run, and never write its
   stamp. The test is about the three trio nodes; say that. */
const countTrioExports = (dir) => {
  try {
    return readdirSync(dir).filter((f) => TRIO_NODES.some((n) => f.startsWith(n + '_')) && f.endsWith('.node-export.json')).length;
  } catch {
    return 0;
  }
};
const wantNode = (n) => !ONLY_NODE || ONLY_NODE === n;
/* The `…RUNS.txt` validity sidecar beside a raw stream, or `undefined` when the box wrote none (every
   phone capture, and every box night before the writer). An unreadable sidecar is NAMED, never read as
   "no runs": a missing witness and a witness that saw nothing are two different facts. */
/* THE MODULE'S READER, not a hand-rolled one (Shrike 730 F1). `readRunsSidecar` names which of four
   states each read was in and fills `RUNS_TALLY`, so the fold prints the same validity line as every
   other fold of this corpus. A state other than `read` still hands the parse `undefined`, which selects
   the unguarded parse exactly as before. */
const RUNS_TALLY = {};
const readRuns = (full, stream) => {
  const sc = readRunsSidecar(full, stream, { tally: RUNS_TALLY });
  if (sc.state === 'unreadable') console.warn(`  ⚠ ${sc.reason} — this fragment folds without its validity sidecar`);
  return sc.state === 'read' ? sc.runsText : undefined;
};
// Nocturnal band, floating wall clock. Wraps midnight when start > end, which is the normal case.
const [BAND_A, BAND_B] = (() => {
  const raw = opt('--night-band', '21-9');
  const m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(String(raw).trim());
  if (!m || +m[1] > 23 || +m[2] > 23) {
    console.error(`trio-batch: --night-band must be H-H with both hours 0-23 (got ${raw})`);
    process.exit(2);
  }
  return [+m[1], +m[2]];
})();

/* Milliseconds of an interval set that fall inside the nocturnal band.
   Read with getUTC* on floating wall-clock ms per the Clock Contract §5: `tMs` already encodes the
   recording's LOCAL civil time, so a UTC getter returns the hour the sleeper actually saw, on any
   machine. Using getHours() here would make "is this a night" depend on the analyst's timezone.
   Bands are laid down per calendar day and, when the band wraps midnight, run into the next day —
   consecutive bands cannot overlap (21:00+12 h ends at 09:00, the next starts 12 h later), so a
   plain sum double-counts nothing. Iteration starts one day early because the band covering a
   00:30 sample opened at 21:00 the PREVIOUS day. */
const DAY = 86400e3;
const nocturnalMs = (A, a = BAND_A, b = BAND_B) => {
  if (!A.length) return 0;
  const span = b > a ? (b - a) * 3600e3 : (24 - a + b) * 3600e3;
  let total = 0;
  for (const [s, e] of A) {
    for (let d = Math.floor(s / DAY) * DAY - DAY; d < e; d += DAY) {
      const bs = d + a * 3600e3;
      const be = bs + span;
      const lo = Math.max(s, bs),
        hi = Math.min(e, be);
      if (hi > lo) total += hi - lo;
    }
  }
  return total;
};

/* THE GATE IS A TRIMMER, NOT A DOORMAN. Applying the majority-nocturnal test to a whole window can
   only ADMIT or REJECT it — and a window is a cluster of blocks, so a cluster that is 61 % nocturnal
   passes *carrying its daytime block inside it*. That is what happened on 2026-07-26: an awake
   14:31→20:01 block sat only 1.7 h from the 21:40→05:10 sleep, under SLEEP_GAP_H, so the two never
   split into separate clusters; the merged 11.8 h window scored 61 % and sailed through. The night
   folded as 14.3 h with the armband's SDNN divergence at 83 % — the same night folded from its sleep
   blocks alone is 7.0 h at 2 %. So apply the SAME majority test PER BLOCK and drop the ones that
   fail: a cluster now contributes exactly its nocturnal blocks instead of all-or-nothing.
   Still a fraction, never an absolute clip — a 19:00→02:00 sleep is 71 % nocturnal and survives
   WHOLE; we do not cut it at 21:00, because sleep onset is not a band edge. */
const nocturnalBlocks = (A, a = BAND_A, b = BAND_B) => A.filter(([s, e]) => e > s && nocturnalMs([[s, e]], a, b) / (e - s) > 0.5);

/* ── --skip-existing verdict, as a PURE function so it can be known-answer tested ─────────────────
 * Returns the reason a night must be RECOMPUTED, or null when skipping is provably safe. Pure and
 * I/O-free on purpose: the caller does the stat/read, this decides. A skip is a claim that recomputing
 * would change nothing, and an unchecked claim of that shape is how a stale artifact ships — so every
 * way the claim can be false gets its own branch, and every branch gets a case in --selftest.
 * `stamp` is the parsed sidecar, null when absent, the string 'BAD' when unparseable. */
/* Split a night's nodes across children ONLY with slots to spare. `jobs` is already the probed floor of
   (cores−1, free RAM ÷ ~1.2 GB, HARD_CAP), so on a 1-core or memory-tight host this is false and the
   run behaves exactly as before. Never split when the nights alone already fill the pool — the slots are
   busy either way and splitting would only add process startup. Pure, so --selftest can pin it. */
function shouldSplitNodes(jobs, nights) {
  return jobs > 1 && nights < jobs;
}

/* `inputsDigest` is a STALENESS KEY (name · bytes · mtime), never an identity: a `touch` or a copy moves it
   over byte-identical inputs (residue 2026-09-28-trio-inputs-digest-hashes-mtime-not-content). When the key
   moved, the stamp's `inputsContent` — a hash of the file BODIES — decides; `contentOf` is a thunk so the
   bodies are read only on that path. A stamp written before the field existed keeps today's verdict. */
function redoReason(stamp, nJson, inputsDigest, codeDigest, contentOf) {
  if (!stamp) return 'no stamp';
  if (stamp === 'BAD') return 'unreadable stamp';
  if (nJson !== 3) return `${nJson}/3 exports present`;
  if (stamp.inputsDigest !== inputsDigest) {
    const same = typeof stamp.inputsContent === 'string' && typeof contentOf === 'function' && stamp.inputsContent === contentOf();
    if (!same) return 'inputs changed';
  }
  if (stamp.codeDigest !== codeDigest) return 'code changed';
  return null;
}

/* HOW MANY NIGHTS CARRY TODAY'S CODE. `redoReason` voids a night the moment its stamp's `codeDigest`
   differs from today's, and one edit to any compute module moves the digest for every night at once
   (FOLD-DIGEST-SCOPING-2026-12-02). The fold stops at a deadline, so the nights it reached carry the new
   digest and the rest carry an older one. This counts the two, so a reader of a run sees the coverage
   and does not infer it. `stamps` holds one parsed sidecar per night: null when absent, the string
   'BAD' when unparseable. A night with no readable digest is `unrecorded` and is neither current nor
   stale, because nobody measured which code folded it. ∅ An empty population or no current digest reads
   null for every count, never 0. Pure, so `--selftest` pins it. */
function digestCoverage(stamps, currentDigest) {
  const none = { nights: null, stamped: null, current: null, stale: null, unrecorded: null, digest: null };
  if (!Array.isArray(stamps) || !stamps.length || typeof currentDigest !== 'string' || !currentDigest) return none;
  let current = 0;
  let stale = 0;
  let unrecorded = 0;
  for (const st of stamps) {
    const d = st && st !== 'BAD' && typeof st.codeDigest === 'string' && st.codeDigest ? st.codeDigest : null;
    if (d == null) unrecorded += 1;
    else if (d === currentDigest) current += 1;
    else stale += 1;
  }
  return { nights: stamps.length, stamped: current + stale, current, stale, unrecorded, digest: currentDigest };
}
const digestCoverageLine = (c) =>
  c == null || c.nights == null
    ? "digest cover  : not measured — no stamped night or no digest for today's code"
    : `digest cover  : ${c.current} of ${c.stamped} stamped night(s) carry today's code digest ${c.digest} · ${c.stale} stale · ${c.unrecorded} with no readable digest`;

/* ── --selftest ───────────────────────────────────────────────────────────────────────────────────
 * Known answers for the nocturnal gate, on hand-built windows — no corpus, no I/O, CI-safe. The gate
 * decides whether a window is a night, and it got that wrong on real data once (2026-07-26); every
 * case below is either that bug or a window it must NOT reject. */
/* ── 2b · GATE VERDICTS — tepna.verdict/1 for every night the plan DECIDES on (VERDICT-CONTRACT §3b #7) ──
   Every `⊘`/`✗`/`✓` line above is a decision about what enters the corpus, and until now it existed only as
   prose. One object per night, plus one run-level object over the night population, written to
   `<out>/trio-batch-verdicts.json` (never into a night directory — the committed exports are the DSPs'
   bytes, and the gate's opinion about a night is not part of the night). Statuses, mapped from the gate as
   it stands — nothing here changes which nights fold:
     PASS            the night entered the fold (three-way overlap ≥ MIN_OVERLAP h, majority-nocturnal)
     NOT_APPLICABLE  not a trio night — no O2Ring anchor, or fewer legs than the run requires (the rule
                     does not bind; nothing was judged)
     FAIL            judged and rejected — a leg had no concurrent recording, no block was majority-nocturnal,
                     or the three-way overlap fell under MIN_OVERLAP (reason names which, with the hours)
     NOT_RUN         no nights under --src (a dry run still runs the gate; it only skips the write)
   The population is LEGS for a night (ECG · PPG · SpO2 · H10 ACC · Verity ACC · GYRO · MAGN · O2Ring PPG:
   checked = legs judged against the anchor, excluded = legs the night did not offer) and NIGHTS for the
   run. `criterion` is the run's own gate: three-way overlap ≥ MIN_OVERLAP h, direction gte. */
const Verdict = createRequire(import.meta.url)('../verdict.js');
const GATE_LEGS = ['oxy', 'ecg', 'ppg', 'accH10', 'accVer', 'gyro', 'magn', 'o2ppg', 'muse'];
const nightVerdicts = [];
let _gitCommit = null;
try {
  _gitCommit =
    execSync('git rev-parse --short HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim() || null;
} catch (_e) {
  _gitCommit = null;
}
const gateCriterion = () => ({ name: 'three_way_nocturnal_overlap_h', threshold: MIN_OVERLAP, unit: 'h', direction: 'gte' });
const gateProducer = () => ({ tool: 'tools/trio-batch.mjs', commit: _gitCommit, ...(_gitCommit ? {} : { commitReason: 'not run inside a git tree' }) });
// The files a night's verdict was read from — every session of every judged leg, by name; the capture
// root is on the run-level object, so a reader can open each one. Capped per leg so an O2Ring night of
// 300 fragments does not make the verdict larger than the night's own export.
function legEvidence(pick) {
  const out = ['tools/trio-batch.mjs'];
  for (const l of GATE_LEGS) {
    const list = pick[l];
    if (!list || !list.length) continue;
    for (const f of list.slice(0, 6)) out.push(f.name);
    if (list.length > 6) out.push(`… +${list.length - 6} more ${l} session(s)`);
  }
  return out;
}
/* WHAT A FINISHED CHILD PRINTS — pure, so `--selftest` can pin the rule that was broken. The bug it
   exists to prevent: the failure tail used to be emitted only when `body` was EMPTY, so a child that
   died after printing its per-node results had its abort message discarded — the one case where it was
   the only evidence. The rule now: a non-zero exit ALWAYS contributes the child's last `tailLines`
   lines, whatever else it said. `body` is the filtered result lines, `out` the child's raw stdout+stderr. */
/* A HEAP DEATH IS NOT A FAILED NIGHT — it is a night that needs a bigger cap, and telling the two
   apart is what lets the remedy reach one night instead of all of them. Pure, so `--selftest` pins it.

   Measured 2026-09-22 on 2026-07-19, the one night of 139 that died in the clean re-fold (the #2860
   diagnostic named it: `Ineffective mark-compacts near heap limit`). Driving the child directly at
   descending caps, peak RSS beside each:

     cap 2048 -> OOM (2.34 GB)   cap 3200 -> OOM (3.83)   cap 3328 -> ok (4.07)   cap 4096 -> ok (4.35)

   so its abort edge is (3200, 3328] and RETRY_HEAP_MB is set a full notch above it, not one. The
   comment on CHILD_HEAP_MB warns that the old 1536 floor "sat one notch above the abort edge with no
   observed margin"; 3328 would repeat that.

   ⚠️ WHY THIS IS A RETRY AND NOT A RAISED CEILING. `childHeapMB` answers one constant for every
   caller — see its own note, corrected 2026-11-02 — so a raise hands the new cap to EVERY child. The
   conclusion here survives that correction; the mechanism it first named does not, because no per-job
   figure ever narrowed the cap. That is not free: a LIGHT night (2026-07-17) peaks 2.27 GB at cap 2048 and 3.03 GB at 4096 —
   +33 % for a night that never needed it. At --jobs 3 that is 9.1 GB of box residency for typical
   nights, over the owner's 8 GB standing rule, to serve 0.7 % of the corpus. The retry instead leaves
   138 of 139 nights at ~2.3 GB and gives the one night 4096 while NOTHING ELSE RUNS. */
const RETRY_HEAP_MB = 4096;
/* WHAT THAT RETRY NEEDS, and the fence it must fit inside. The sweep above is the only measurement
   at RETRY_HEAP_MB: 4.35 GB peak RSS for 2026-07-19 at cap 4096. The shipped `tepna-fold.service`
   fence is `MemoryMax=4G` with `MemorySwapMax=0` and `OOMPolicy=stop`, so on the capture box that
   retry is not a slower success: the kernel kills the child (SIGKILL, no V8 message), and the
   OOM policy then stops the whole unit. Measured on vigil 2026-11-30 (board #10458). A fence too
   small for the retry therefore SKIPS it with a named reason; the night stays failed and folds on a
   host without the fence. Clamping the cap to the fence does not help: ~3.5 GB minus the non-heap
   residency is ~2900 MB, under 07-19's abort edge of (3200, 3328]. No fence (NULL) is no limit. */
const RETRY_PEAK_GB = 4.4;
function retryFitsFence(cgGB) {
  if (cgGB == null) return true;
  return cgGB - CGROUP_RESERVE_GB >= RETRY_PEAK_GB;
}

function isHeapOom(code, text) {
  // V8 aborts on heap exhaustion, and the WORD is what convicts here. The `code === 134` arm is the
  // asymmetry: 134 is also an ordinary assert, so the arm DOES convict a non-heap abort. A wasted
  // retry costs one run of one night, while a heap death missed (a child killed before it could
  // print) costs the night entirely and leaves it unstamped. The selftest names that case as
  // ACCEPTED, not as rejected, so the trade stays visible to whoever narrows this later.
  //
  // ⚠️ MEASURED 2026-10-20 (`tools/probe-child-death-codes.mjs`, residue
  // `2026-09-22-heap-retry-would-misdiagnose-enospc`): in THIS tool's topology the 134 arm is
  // unreachable, so the word is doing all the work. Two independent halves say so.
  //   · The spawn below is shell-less and settles on `close` with the raw code, so a signalled death
  //     arrives as `code === null` and never as 134. Only a child that CATCHES an error and calls
  //     `process.exit(134)` reaches that arm, and nothing under `tools/` or `capture-host/` does.
  //   · Every ordinary full-disk death — `writeFileSync`, `createWriteStream`, `writeSync` on an fd,
  //     `fs/promises.writeFile` — exits 1 carrying `ENOSPC: no space left on device` and no heap
  //     word, so this predicate already rejects it. The row's misdiagnosis cannot happen here.
  // Narrowing the arm to exclude ENOSPC would therefore change no outcome. Do not re-derive this from
  // the comment: re-run the probe, which emits its own verdict object.
  const said = /(heap out of memory|Ineffective mark-compacts|Reached heap limit|FATAL ERROR: .*[Aa]llocation failed)/.test(String(text || ''));
  return said || code === 134;
}

function childReport(code, body, out, tailLines = 12) {
  const parts = [];
  if (body) parts.push(body);
  if (code !== 0) {
    const tail = String(out || '')
      .trim()
      .split('\n')
      .slice(-tailLines)
      .map((l) => '    ! ' + l)
      .join('\n');
    if (tail) parts.push(tail);
  }
  return parts.join('\n');
}

/* ── ZERO-BYTE INPUTS, NAMED ──────────────────────────────────────────────────────
   ∅ A FILE THAT HOLDS NO BYTES IS NOT A SHORT SESSION. A zero-byte capture still carries a filename
   stamp, so it used to enter the stream lists and take a window of [t0, t0] — zero width. The
   concurrency rule then dropped it and printed `skipped N non-concurrent`, which is the reason that
   belongs to a real recording outside the anchor. An empty file recorded nothing to overlap with, so
   the run was accounting for an absence under a BORROWED reason. The partition below removes those
   records before any window, size or session count reads them, and `emptyInputs` carries the count
   into the run verdict under its own name. */
let EMPTY_INPUTS = null;

/** PURE. Splits a stream list into the records that hold bytes and the records that hold none. A
 *  size that is not a number stays on the kept side: `dedupeStream` already names that case, and
 *  guessing here would hide it. */
function partitionEmpty(list) {
  const kept = [];
  const empty = [];
  for (const r of list) (Number(r.bytes) === 0 ? empty : kept).push(r);
  return { kept, empty };
}

/** PURE. The run-level summary of every empty input, or `null` when no input was empty — ∅ forbids a
 *  `0` here, because a run over a tree with no empty file measured nothing to report. */
function emptySummary(entries) {
  if (!entries.length) return null;
  const byRole = {};
  const nights = new Set();
  for (const e of entries) {
    /* A first sighting counts 1 — no `|| 0` default, so no line here publishes an absence as a zero. */
    byRole[e.role] = byRole[e.role] ? byRole[e.role] + 1 : 1;
    nights.add(e.night);
  }
  return { files: entries.length, nights: nights.size, byRole };
}

/** PURE. `ppg x6, acc_ver x4` — the ROLE and the count, never the filename. A capture name carries a
 *  device serial, and the role already answers which stream the night lost. */
function emptyRoleLine(entries) {
  const byRole = {};
  for (const e of entries) byRole[e.role] = byRole[e.role] ? byRole[e.role] + 1 : 1;
  return Object.keys(byRole)
    .sort((a, b) => byRole[b] - byRole[a] || a.localeCompare(b))
    .map((r) => `${r} x${byRole[r]}`)
    .join(', ');
}

function nightVerdict(key, status, { offered, judged, result, reason, evidence }) {
  const v = Verdict.make({
    gate: 'trio-batch-night',
    status,
    population: { checked: judged, eligible: offered, excluded: offered - judged },
    criterion: gateCriterion(),
    result: result === undefined ? null : result,
    evidence: evidence || [],
    reason: reason === undefined ? null : reason,
    producedBy: gateProducer()
  });
  v.night = key; // an extension field — the contract allows extras, the validator ignores them
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`trio-batch: night verdict for ${key} is invalid under verdict.js — ${chk.errors.join(' | ')}`);
  nightVerdicts.push(v);
  return v;
}
function runVerdict(list, opts) {
  /* `dry` rides in `opts` for every caller and this builder reads none of it: a dry run judges
     every night exactly as a real one does, and only the WRITE is skipped (see `writeVerdicts`). */
  /* The caller may state it (every known answer does, which keeps the builder pure); the real run
     leaves it out and takes what the walk measured. */
  const empty = opts.empty !== undefined ? opts.empty : EMPTY_INPUTS;
  const nights = list.length;
  const folded = list.filter((v) => v.status === 'PASS').length;
  const failed = list.filter((v) => v.status === 'FAIL').length;
  const na = list.filter((v) => v.status === 'NOT_APPLICABLE').length;
  const judged = folded + failed;
  let status, reason;
  // A dry run still RUNS the gate — the plan stage decides every night; only the fold is skipped — so
  // the verdict is the same as a real run's and simply is not written (see writeVerdicts).
  if (!nights) {
    status = 'NOT_RUN';
    reason = 'no nights under --src (no date-keyed capture directories found)';
  } else if (!judged) {
    status = 'NOT_APPLICABLE';
    reason = `${nights} night(s), none a trio night (no O2Ring anchor or too few legs) — the gate judged nothing`;
  } else if (failed) {
    status = 'SHORTFALL';
    reason = `${folded} of ${judged} judged night(s) entered the fold; ${failed} rejected (see per-night verdicts)`;
  } else {
    status = 'PASS';
    reason = null;
  }
  /* A null `result` carries no field, so the count rides the reason — the one place a run that judged
     nothing can still name what it left out of the lists (∅). */
  if (empty && (status === 'NOT_RUN' || status === 'NOT_APPLICABLE')) reason = `${reason}; ${empty.files} input file(s) across ${empty.nights} night(s) held zero bytes and are not sessions`;
  const v = Verdict.make({
    gate: 'trio-batch',
    status,
    population: { checked: judged, eligible: nights, excluded: nights - judged },
    criterion: gateCriterion(),
    // NOT_RUN examined nothing and NOT_APPLICABLE judged nothing — neither measured anything (validator rules);
    // the per-night list still travels in `reason` for the second, so the reader can see which nights were not trio
    result: status === 'NOT_RUN' || status === 'NOT_APPLICABLE' ? null : { folded, rejected: failed, notTrio: na, emptyInputs: empty, nights: list.map((n) => ({ night: n.night, status: n.status })) },
    evidence: ['tools/trio-batch.mjs', SRC ? `${SRC} (capture root)` : 'no --src'],
    reason,
    producedBy: gateProducer()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`trio-batch: run verdict is invalid under verdict.js — ${chk.errors.join(' | ')}`);
  return v;
}
/* WHO MAY WRITE THE RUN VERDICT — pure, so `--selftest` pins the rule that was broken. `writeVerdicts`
   sits ABOVE the `!CHILD` dispatch, and a child is this same script over ONE night, so every child
   reached this line with a one-night plan and rewrote the shared file. The last child to exit won: a
   106-night fold printed `106 folded` from the parent's own list and persisted `checked: 1` on disk, so
   the file the console line pointed at was the one that was wrong (residue
   `2026-10-12-trio-batch-verdicts-keeps-one-night-of-the-run`). The parent owns this file for the same
   reason it owns the fold ledger and the sidecars: one child owns one night and cannot describe a run.
   A dry run computes the object and prints it under `--json` without writing. */
function mayWriteVerdicts({ child, dry }) {
  return !child && !dry;
}
/* WHERE THE RUN LEDGER LANDS, PURE — so `--selftest` pins it and `--out` is tested rather than reasoned
   about. The record describes the OUTPUT TREE (§3a-bis), and the run's own verdicts already land at
   `<out>/trio-batch-verdicts.json`, so the ledger belongs beside the tree it describes. Keyed on the
   resolved path, never on whether the flag was typed.
   Residue 2026-10-27-the-fold-ledger-write-ignores-the-out-directory: this path was
   `join(ROOT, 'provenance', …)` unconditionally, so a probe that redirected `--out` to a scratch
   directory still dirtied one TRACKED path in a shared checkout. The flag looked like isolation and
   gave none. */
function foldLedgerPathFor({ out, defaultOut, root }) {
  return out === defaultOut ? join(root, 'provenance', `${LEDGER_NAME}.json`) : join(out, `${LEDGER_NAME}.json`);
}
/* WHETHER THE RUN LEDGER IS WRITTEN AT ALL, PURE. Three answers, because the two non-writing ones are
   different facts and the console line names which one it was.
   Residue 2026-10-27-a-fold-ledger-record-lands-for-a-run-that-folded-nothing: a run whose plan was
   empty still appended a record carrying `nightCount: 0` beside real folds, while the same run's own
   verdict read NOT_RUN with the reason `no nights under --src`. One run wrote two artifacts that
   disagreed, and a later reader counting fold generations counted runs that folded no night (§∅). */
function foldLedgerWrite({ dry, planCount }) {
  if (dry) return 'dry-run'; // what the operator typed outranks what the gate found
  return planCount > 0 ? 'write' : 'no-night-planned';
}
/* The two non-writing answers read differently, because one is the operator's instruction and the other
   is a measurement of the plan. */
const FOLD_NOT_WRITTEN = { 'dry-run': '--dry-run', 'no-night-planned': 'no night planned, so there is no fold generation to record' };
/* THE CONSOLE LINE, PURE — so `--selftest` pins the shape, and so the null case cannot be reasoned
   about instead of tested. `runVerdict` returns `result: null` for NOT_RUN (zero nights) and
   NOT_APPLICABLE (nights offered, none judged — a `--src` with no trio night), and the line read
   `gateRun.result.folded` unguarded, so either status crashed the run with a TypeError AFTER every
   night had folded. The null branch reports the ABSENCE with the gate's own reason beside it and
   invents no count, per §∅: a `0 folded` here would be a number nobody measured. */
function gateVerdictLine(run, path) {
  const head = `gate verdict  : ${run.status}`;
  if (!run.result) return `${head} — no night was judged (${run.reason || 'no reason given'}) → ${path}`;
  return `${head} — ${run.result.folded} admitted · ${run.result.rejected} rejected · ${run.result.notTrio} not trio → ${path}`;
}
function writeVerdicts(list, { dry }) {
  const run = runVerdict(list, { dry });
  if (mayWriteVerdicts({ child: CHILD, dry: dry || DRY })) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'trio-batch-verdicts.json'), JSON.stringify({ run, nights: list }, null, 1) + '\n');
  }
  if (flag('--json')) console.log(JSON.stringify(run));
  return run;
}
/* THE FOLD OUTCOME — a second object, because the gate above judges the PLAN and nothing judged the RESULT.
   A PASS night is a night the gate ADMITTED. Its nodes then run, and a node can still throw: `mergeEcg`
   refuses sessions whose fs disagree by more than 0.05 Hz. Measured 2026-10-20 on three admitted nights
   (residue `2026-10-20-three-accepted-trio-nights-lose-ecg-to-the-fs-merge-bound`): the run printed
   `gate verdict : PASS — 1 folded` beside `complete trios : 0`, and the verdicts file kept the PASS. The
   gate run is not wrong — it decided admission, and it decided it before any node ran. The defect was
   that the outcome had no verdict at all, so the one machine-readable object on disk read as success.
   One record per admitted night, `landed` = trio node-exports on disk after the run. Pure, so
   `--selftest` pins it. PASS only when every admitted night landed all three; SHORTFALL when some did;
   FAIL when none did; NOT_RUN when the gate admitted nothing (examined nothing, §∅: no 0 of 0). */
/* `opts.stopped` — the nights the run NEVER LOOKED AT, because the run stopped early: at a code split
   (see THE CODE SPLIT) or under a signal. They are EXCLUDED, never counted as landing nothing: a night nobody folded has 0 exports on
   disk and a plain count would have read that as 57 failures, which is the §4b shape — a verdict about
   something never examined. `checked + excluded = eligible` holds either way. An absent `stopped` leaves
   every number and every string below exactly as before. */
/* WHAT ENDED THE RUN, in one clause, from what the caller measured. Two different things stop a fold
   and they are NOT interchangeable: a code split is our own refusal, and a signal is someone else's —
   the on-box unit's `TimeoutStartSec` kill (board #10489), or an interactive Ctrl-C. This sentence
   named a code split unconditionally, so the verdict of a killed run would have published a cause
   that did not happen as its machine-readable reason. A stop the caller states in neither field says
   only that the run stopped: a cause fitted to whichever field happens to be present is the §∅ shape.
   A kill that lands on a run already stopped at a split reports both, because both are true and the
   operator needs the split to decide whether to resume. */
/* A DEADLINE IS A THIRD CAUSE, and it is neither of the two above: the run stopped itself, at a moment
   the caller set, with every night it started finished. Folding it into `stopReason` would publish "a
   code split" for a stop that had none — the fitted-cause shape this function exists to refuse. */
function stopSentence(o) {
  const killed = typeof o.stoppedBy === 'string' && o.stoppedBy ? `the run was killed by ${o.stoppedBy}` : null;
  const split = typeof o.stopReason === 'string' && o.stopReason ? `the run stopped at a code split (${o.stopReason})` : null;
  const timed = typeof o.deadlineReason === 'string' && o.deadlineReason ? `the run stopped at its deadline (${o.deadlineReason})` : null;
  if (killed && split) return `${killed} after it stopped at a code split (${o.stopReason})`;
  if (killed && timed) return `${killed} after it stopped at its deadline (${o.deadlineReason})`;
  if (split && timed) return `${split}, and it had already stopped at its deadline (${o.deadlineReason})`;
  return killed || split || timed || 'the run stopped before it reached every planned night';
}
/* THE EXIT CODE READS THE FOLD VERDICT (Shrike 725 S1). A child exits 0 when its node throws, so a
   count of child exit codes cannot see a night that lost a leg, and the one-night path set no exit code
   at all. Both paths then exited 0 beside a SHORTFALL they had just printed. The fold verdict counts
   the exports on disk: a SHORTFALL or a FAIL there is a night to look at, so the exit is 1, the code a
   child failure already uses. A code split stays 3 and outranks both. A stopped run (UNDERPOWERED,
   NOT_RUN) is a resume, so it keeps the exit that the stop chose. A hoisted declaration, because
   `--selftest` runs before module evaluation reaches a `const`. */
function foldExitCode(foldStatus, opts) {
  const o = opts || {};
  if (o.codeStop) return 3;
  if (o.failed) return 1;
  return foldStatus === 'SHORTFALL' || foldStatus === 'FAIL' ? 1 : 0;
}
function foldVerdict(landed, opts) {
  const o = opts || {};
  const stopSet = new Set(Array.isArray(o.stopped) ? o.stopped : []);
  const looked = landed.filter((r) => !stopSet.has(r.night));
  const excluded = landed.length - looked.length;
  const n = looked.length;
  const want = TRIO_NODES.length;
  const short = looked.filter((r) => r.landed < want);
  const complete = n - short.length;
  const shortList = `${short.length} of ${n} admitted night(s) landed fewer than ${want} node-exports: ${short.map((r) => `${r.night} (${r.landed}/${want})`).join(', ')}`;
  const stopWhy = stopSentence(o);
  let status, reason;
  if (!n && excluded) {
    /* The seam fell on the first night: nothing was examined, so there is nothing to report but the
       absence — NOT_RUN carries `result: null` by contract. */
    status = 'NOT_RUN';
    reason = `${stopWhy} before any of the ${landed.length} admitted night(s) was examined`;
  } else if (!n) {
    status = 'NOT_RUN';
    reason = 'the gate admitted no night, so no fold ran';
  } else if (excluded) {
    /* UNDERPOWERED, not PASS and not SHORTFALL: every night it DID examine may have landed, and the
       verdict still cannot speak for the population it was given. verdict.js requires the minimum and
       the count as NUMBERS in this reason, which the sentence below carries. */
    status = 'UNDERPOWERED';
    reason = `${stopWhy} after ${n} of ${landed.length} admitted night(s); ${excluded} never examined${short.length ? `; of those examined, ${shortList}` : ''}`;
  } else if (!short.length) {
    status = 'PASS';
    reason = null;
  } else {
    status = complete ? 'SHORTFALL' : 'FAIL';
    reason = shortList;
  }
  const v = Verdict.make({
    gate: 'trio-batch-fold',
    status,
    population: { checked: n, eligible: landed.length, excluded },
    criterion: { name: 'trio_node_exports_landed', threshold: want, unit: 'node-exports', direction: 'gte' },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            complete,
            short: short.length,
            notExamined: excluded || null,
            digestCoverage: o.digestCoverage || null,
            clearedBefore: Number.isInteger(o.clearedBefore) ? o.clearedBefore : null,
            nights: looked.map((r) => ({ night: r.night, landed: r.landed }))
          },
    evidence: ['tools/trio-batch.mjs', `${evidenceOut()} (node-exports on disk)`].concat(
      o.digestCoverage && o.digestCoverage.nights != null
        ? [`.trio-stamp codeDigest: ${o.digestCoverage.current} of ${o.digestCoverage.stamped} stamped night(s) carry ${o.digestCoverage.digest}`]
        : []
    ),
    reason,
    producedBy: gateProducer()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`trio-batch: fold verdict is invalid under verdict.js — ${chk.errors.join(' | ')}`);
  return v;
}
const foldVerdictLine = (v) =>
  v.result
    ? `fold verdict  : ${v.status} — ${v.result.complete} of ${v.result.nights.length} ${v.population.excluded ? 'examined' : 'admitted'} night(s) landed all ${TRIO_NODES.length} node-exports${v.population.excluded ? ` (${v.population.excluded} of ${v.population.eligible} never examined)` : ''}${v.reason ? ` · ${v.reason}` : ''}`
    : `fold verdict  : ${v.status} — ${v.reason}`;
const foldVerdictBlock = (v) => `${foldVerdictLine(v)}\n${digestCoverageLine(v.result && v.result.digestCoverage)}`;
// The parent re-writes the verdicts file with the outcome beside the plan verdict. Only where the plan
// verdict itself may be written (never a child, never a dry run — a dry run folds nothing).
function writeFoldVerdict(plans, run, opts) {
  /* The stamps are read AFTER the fold, so a night the run just folded counts as current. */
  const stampsOf = plans.map((p) => {
    const sf = join(OUT, p.key, STAMP);
    if (!existsSync(sf)) return null;
    try {
      return JSON.parse(readFileSync(sf, 'utf8'));
    } catch {
      return 'BAD';
    }
  });
  const v = foldVerdict(
    plans.map((p) => ({ night: p.key, landed: countTrioExports(join(OUT, p.key)) })),
    { ...(opts || {}), digestCoverage: digestCoverage(stampsOf, CODE_DIGEST) }
  );
  if (mayWriteVerdicts({ child: CHILD, dry: DRY })) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'trio-batch-verdicts.json'), JSON.stringify({ run, fold: v, nights: nightVerdicts }, null, 1) + '\n');
  }
  return v;
}
/* --verdict-sample: the manifest's corpus-free emission (VERDICT-CONTRACT §3, `emits.cmd`) — one PASS night
   and one FAIL night from synthetic decisions, through the same builder the real run uses, no --src. */
if (flag('--verdict-sample')) {
  nightVerdict('2026-01-01', 'PASS', { offered: 8, judged: 5, result: { overlapH: 7.2, nocturnalFrac: 0.98, legs: ['ECG', 'PPG', 'SpO2'] }, evidence: ['synthetic'] });
  nightVerdict('2026-01-02', 'FAIL', { offered: 8, judged: 3, result: { overlapH: 0.4 }, reason: 'three-way merged overlap 0.4 h < 1 h', evidence: ['synthetic'] });
  const run = runVerdict(nightVerdicts, { dry: false });
  run.producedBy.commit = null;
  run.producedBy.commitReason = 'synthetic sample for the adoption gate — no tree claimed';
  console.log(JSON.stringify(run));
  process.exit(0);
}

/* The probe, its measured constants and the cgroup fence sit ABOVE the known answers that pin them:
   `--selftest` exits before anything below it initializes, so a constant declared later is dead to it
   (a `const` in its temporal dead zone throws rather than reading as zero). */
/* ── HARDWARE PROBE + CONCURRENCY PLAN ────────────────────────────────────────────────────────────
 * A night is EXPENSIVE and the cost is dominated by memory, not CPU: a Verity `_PPG.txt` is ~330 MB of
 * text which V8 holds as a string WHILE parsing it into Float32 channels, and the paired H10 `_ECG.txt`
 * adds ~180 MB. Measured peak ≈ 0.9 GB RSS per night (0.7 GB steady + filter scratch).
 *
 * So concurrency is capped by whichever runs out first — cores or RAM — and on a small machine that is
 * RAM. Getting this wrong is not a slowdown, it is an OOM kill mid-corpus (which is exactly how a
 * previous run lost its last night). We therefore probe the host and take the MINIMUM of the two limits,
 * never a fixed guess, and we PRINT what we chose and why (CLAUDE.md: no silent caps).
 *
 * Free memory — not total — is the honest budget: the box may already be hosting a browser, an IDE, and
 * a concurrent agent. We leave a reserve so we degrade to slower-but-correct instead of being OOM-killed.
 */
const GB = 1024 ** 3;
/* Peak RSS of ONE child, measured — not the heap cap, and not a guess. `--max-old-space-size` bounds
   V8's old space; the PROCESS holds that plus the young generation, external buffers (a Verity
   `_PPG.txt` is ~330 MB of them) and the binary, so RSS runs above the cap wherever the workload
   saturates it. Measured 2026-09-22 at the shipped cap of 2048 MB: 2.27 GB on an ordinary night
   (2026-07-17), 2.34 GB on the heaviest (2026-07-19, at the moment it aborted).

   ⚠️ 1.2 was stale by ~1.9x and it is the constant that decides HOW MANY children start, so the
   error compounded: at --jobs 3 the fold held ~6.9 GB while the planner believed 3.6. It did not
   bite on a 59 GB dev rig, which is why it survived — the failure it is guarding against shows up
   on a small box, and the comment above (`the box may already be hosting a browser, an IDE, and a
   concurrent agent`) is describing THIS machine, rig-x870, not the capture box.

   ⚠️ Do NOT re-derive this from the sweep figures in RETRY_HEAP_MB's comment. Those are peaks at
   RAISED caps (3.7-4.8 GB) and are true about the sweep, not about the fold: a peak measured at a
   cap production never uses says nothing about production. Re-measure at the cap actually shipped. */
const PER_JOB_GB = 2.4;
const RESERVE_GB = 2.0; // never consume the host's last 2 GB
const HARD_CAP = 8; // beyond this the disk/parse becomes the bottleneck anyway
/* THE FENCE THE PLANNER CANNOT SEE — the cgroup memory ceiling (VIGIL-SELF-SUSTAINED-FOLDING §2).
   `os.freemem()` reports the HOST. Under a systemd unit carrying `MemoryMax=`, the fold runs inside a
   cgroup whose ceiling sits far below that, so a planner reading only the host starts children the
   fence then kills — and the fence reads as a broken fold rather than a bounded one. On the capture box
   that inverts the point of the unit: capture is the protected tenant, and a fold that over-commits has
   to be CONTAINED, not reaped half-way through.
   ⚠️ Reading the ceiling is NOT forcing `--jobs`. The rule that forbids forcing it guards against
   RAISING it past the probe (three OOMs, 2026-08-31); this corrects the probe's own input.
   cgroup v2 only — v1 spreads the ceiling over several files and every box here runs v2. An absent,
   unreadable or `max` ceiling yields NULL, never a number: an unmeasured fence must not become a
   budget (CLAUDE.md §∅). */
const CGROUP_RESERVE_GB = 0.5; // the coordinator's own residency inside the fence (loadDsps is a CHILD only)
/* Both pure over their reader, so `--selftest` pins them with no /sys and no /proc. */
function selfCgroupMemMaxPath(readText) {
  const raw = readText('/proc/self/cgroup');
  if (raw == null) return null;
  // v2 writes exactly one line, `0::<path>`. A v1 tree has numbered controller lines and no `0::`.
  const m = /^0::(\S*)$/m.exec(raw);
  if (!m) return null;
  return `/sys/fs/cgroup${m[1] === '/' ? '' : m[1]}/memory.max`;
}
function cgroupLimitGB(readText) {
  const path = selfCgroupMemMaxPath(readText);
  if (path == null) return null;
  const raw = readText(path);
  if (raw == null) return null;
  const t = raw.trim();
  // `max` is "no ceiling", which is the root cgroup's normal reading — not a budget of zero.
  if (!/^[0-9]+$/.test(t)) return null;
  const gb = Number(t) / GB;
  return gb > 0 ? gb : null;
}
/* The two arithmetic steps, pure: a fence narrows the budget, and the budget decides how many
   children start. Pure because this is the pair that decides whether `MemoryMax` bounds the fold or
   kills it, and a decision that cannot be pinned by a known answer is the one that drifts. */
/* The HOST half of the same pair. `os.freemem()` under-reports (it excludes reclaimable page cache)
   and `total - reserve` over-reports on a busy box, so the budget is the smaller of the two. Pure for
   the same reason the fence is: the 8-vs-15.4 GB box question (residue
   `2026-09-06-folding-brief-assumes-8gb`) is a question about THIS arithmetic, and the answer belongs
   in a known answer rather than in a paragraph. */
function hostBudgetFrom(freeGB, totalGB) {
  return Math.max(0, Math.min(freeGB, totalGB - RESERVE_GB));
}
function budgetFromFence(hostBudgetGB, cgGB) {
  if (cgGB == null) return hostBudgetGB;
  return Math.max(0, Math.min(hostBudgetGB, cgGB - CGROUP_RESERVE_GB));
}
function jobsFromBudget(budgetGB) {
  return Math.max(1, Math.floor(budgetGB / PER_JOB_GB));
}
const readTextOrNull = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch (_e) {
    return null;
  }
};
/* ── 🔴 ONE BACKFILL, TWO CODE VERSIONS — THE CODE SPLIT ──────────────────────────────────────────
   The parent loads its code ONCE, at start, then spawns one child per night from `__filename` ON DISK
   (see DISPATCH). A deploy that lands while a long backfill runs therefore hands every child that
   starts after it a DIFFERENT tree from the one the parent planned with. The parent decided
   `--skip-existing` against its own `CODE_DIGEST`, writes the fold ledger under its own, and stamps a
   split-node night with its own — while the nights after the deploy were computed by another tree.
   Measured 2026-11-30 on the capture box (#10452): a 3 h, 57-night fold took a `tepna-update` at
   15:15:06Z, 5 min in. That update touched neither this orchestrator nor any of its 8 closure modules,
   so THAT run escaped the split. The mechanism did not change, and nothing in the run would have said so.

   THE REMEDY IS A REFUSAL, not a correction: there is no honest way to relabel nights already folded
   under a code version the parent never saw. So every child STATES the version it ran, the parent holds
   it against its own, and the first mismatch STOPS the run — children already running finish and report,
   no new night starts, and the nights nobody looked at are named (§4b: a stop that does not name them
   reports success about them). It is resumable because a stopped night has no stamp: the same command
   re-plans exactly those nights and keeps every night this run did stamp.

   TWO facts make up a version, because two different things break:
     · `codeDigest` — the fold's COMPUTE CLOSURE (COMPUTE_MODULES). Moves the NUMBERS a night gets.
     · `selfDigest` — this orchestrator's own bytes. Deliberately OUTSIDE the closure (see its note:
                      hashing it re-staled all 82 stamped nights on every one of ~19 edits a month), so
                      it moves no number — but it decides planning, dispatch and which night is stamped,
                      so a run split across two of them records its provenance by two different rules.
   They are reported separately, so the operator learns WHICH one moved and what that costs.

   ∅ A NULL DIGEST IS NEVER AGREEMENT. An unreadable file, a mangled line and a child whose orchestrator
   prints no marker at all all read `code-version-unknown` — never "same". That is the one direction in
   which a default would lose the whole point of the check. */
const CHILD_CODE_MARK = '##trio-child-code ';
/** PURE. The one line a child prints to state the code version it ran. */
function childCodeLine(v) {
  return CHILD_CODE_MARK + JSON.stringify({ codeDigest: (v && v.codeDigest) || null, selfDigest: (v && v.selfDigest) || null });
}
/** PURE. The LAST such line in a child's captured stdout+stderr, or `null` when it printed none.
 *  LAST, not first: a heap retry re-runs the same night and the live answer is the one printed most
 *  recently. A line that will not parse leaves the previous GOOD answer standing rather than half of a
 *  new one — a truncated marker states nothing, and `null` for either field is not a digest. */
function readChildCode(text) {
  const pick = (x) => (typeof x === 'string' && x ? x : null);
  let found = null;
  for (const line of String(text == null ? '' : text).split('\n')) {
    const at = line.indexOf(CHILD_CODE_MARK);
    if (at < 0) continue;
    try {
      const o = JSON.parse(line.slice(at + CHILD_CODE_MARK.length));
      if (o && typeof o === 'object') found = { codeDigest: pick(o.codeDigest), selfDigest: pick(o.selfDigest) };
    } catch {
      /* interleaved or cut mid-line: keep the last good answer, never a partial one */
    }
  }
  return found;
}
const CODE_SPLIT_REASONS = ['code-split', 'orchestrator-split', 'code-version-unknown'];
/** PURE. Whether a child's SILENCE about its code version is a finding at all.
 *
 *  A child that printed a marker is always compared — it stated another version, and it may have
 *  written exports under it. A child that printed NONE is compared only if it got far enough to do
 *  work. A spawn failure (EAGAIN on a loaded box) and a death before module evaluation finished both
 *  state no version AND fold nothing, so there is no provenance to protect: they stay what they
 *  already were, one failed night, instead of costing the rest of a 57-night backfill.
 *
 *  The case a missing marker MUST still catch is the real one: a child that COMPLETED under an
 *  orchestrator predating this check — a downgrade, which is a split by definition and prints nothing
 *  to say so. Worst case a non-zero night delays the catch by one night, and that night wrote nothing. */
function codeSplitApplies(childCode, code, body) {
  return !!childCode || code === 0 || !!body;
}
/** PURE. `null` when the child ran the parent's code; otherwise the NAMED reason it did not. The
 *  cascade answers the most specific thing KNOWN: a closure that differs outranks an orchestrator that
 *  differs (it moved the numbers, not just the bookkeeping), and a digest missing on EITHER side is
 *  unknown rather than equal. */
function codeSplit(parent, child) {
  if (!child) return 'code-version-unknown';
  const cmp = (a, b) => (typeof a !== 'string' || !a || typeof b !== 'string' || !b ? 'unknown' : a === b ? 'same' : 'differs');
  const closure = cmp(parent && parent.codeDigest, child.codeDigest);
  if (closure === 'differs') return 'code-split';
  if (closure === 'unknown') return 'code-version-unknown';
  const self = cmp(parent && parent.selfDigest, child.selfDigest);
  if (self === 'differs') return 'orchestrator-split';
  if (self === 'unknown') return 'code-version-unknown';
  return null;
}
/** PURE. The operator-facing block for a stop, so `--selftest` can pin that it names the seam, both
 *  versions, the arithmetic and the resume. */
function codeSplitReport(stop, counts) {
  const WHAT = {
    'code-split': "the fold's compute closure changed under the run, so the nights after the seam got different numbers",
    'orchestrator-split': 'only the orchestrator changed: the numbers hold, the planning and stamping rules did not',
    'code-version-unknown': 'the child stated no readable code version, so it cannot be held against the parent'
  };
  const id = (v) => `code ${(v && v.codeDigest) || 'null'} · self ${(v && v.selfDigest) || 'null'}`;
  const nr = counts.notReached;
  return (
    `\n${'─'.repeat(64)}\n` +
    `⊘ STOPPED  : ${stop.reason} — ${WHAT[stop.reason]}\n` +
    `  seam     : ${stop.night}${stop.node ? ` · ${stop.node}` : ''}\n` +
    `  parent   : ${id(counts.parent)}\n` +
    `  child    : ${id(stop.child)}\n` +
    `  nights   : ${counts.attempted} of ${counts.planned} planned night(s) attempted · ${nr.length} never looked at\n` +
    `  unreached: ${nr.length ? nr.join(', ') : '(none — the seam fell on the last night of the plan)'}\n` +
    `  resume   : re-run the same command. A stopped night carries no stamp, so --skip-existing\n` +
    `             re-plans exactly the nights above and keeps every night this run did stamp.`
  );
}
/* ── 🔴 THE RUN'S OWN RECORD MUST SURVIVE A KILL ──────────────────────────────────────────────────
 * The per-night `.trio-stamp` is written as each night lands, so a killed run keeps every night it
 * folded. The RUN record — the file set it read, the volumes it read them from, the code digest it ran
 * under — is written by ONE statement at the end of the dispatch, so a run that never reaches that
 * statement records nothing about itself at all.
 *
 * MEASURED, board #10489: the first on-box fold ran 2026-11-30 15:09:55Z and was SIGTERMed at the
 * unit's 3 h `TimeoutStartSec` with 37 of 57 nights folded and stamped. `provenance/trio-fold.json`
 * still ended at the 2026-11-26 fold — 37 nights of folding with no run record, and no later reader
 * can rebuild one: the file set it read is gone the moment the box writes the next session.
 *
 * So the dispatch answers the signal: it writes the run record for the nights it reached, then DIES BY
 * THE SIGNAL rather than by an exit code of its own, because the unit's journal line (`Result=timeout`,
 * status 15) is the operator's only account of why the run ended and a handled exit would rewrite it.
 *
 * It covers the DISPATCH — the pooled, multi-night parent, which is every unattended fold. The
 * single-night in-process path below (§4) folds synchronously on this thread, so a signal handler
 * cannot run until the compute yields, and a kill there still loses the record. */
const FLUSH_SIGNALS = ['SIGTERM', 'SIGINT'];
/* WHICH SIGNALS THE FLUSH ANSWERS, and the phrase a flushed record is printed with. PURE, so
   `--selftest` pins it: a signal the run does not handle must return `null` and NOT a reason fitted to
   it, because the record's `stoppedBy` is read as the name of what killed the run. */
function signalStop(sig) {
  if (!FLUSH_SIGNALS.includes(sig)) return null;
  return { stoppedBy: sig, reason: `the run was killed by ${sig} before it reached every planned night` };
}
/* ONE RECORD PER RUN, whichever path reaches it first — the signal and the ordinary end of the dispatch
   write the same record, and two of them would read as two fold generations over one corpus (residue
   `2026-10-27-a-fold-ledger-record-lands-for-a-run-that-folded-nothing` is the same class of lie: a
   record that describes a fold which did not happen). A second call reports `already-done` rather than
   throwing, because the caller is a signal handler and a throw there would lose the exit. */
function onceOnly(fn) {
  let used = false;
  return (...args) => {
    if (used) return 'already-done';
    used = true;
    fn(...args);
    return 'done';
  };
}
/* ── ⏱ THE DEADLINE — STOP BEFORE A CAP, RATHER THAN DIE UNDER IT ────────────────────────────────
 * MEASURED on vigil, the two 3 h runs of 2026-11-30 and 2026-12-01 (`journalctl -u tepna-fold`): each
 * STARTED 37 of 57 planned nights, each was SIGTERMed at the unit's `TimeoutStartSec=10800`, and each
 * left ONE night in flight. The 2026-12-01 kill landed 2.23 min into 2026-11-11, whose folder then
 * held 1 of the 6 files a folded night carries, and no stamp. `clearNightOutputs` empties a night's
 * folder before recomputing it, so a kill inside that window is the one moment at which a night holds
 * FEWER exports than it did before the run.
 *
 * The signal flush above already saves the run record and the verdict, so a deadline adds three things
 * and not a fourth:
 *   1. no night is in flight at the end, so no folder is left part-written and unstamped;
 *   2. the run ENDS rather than dies, so the unit's own handoff step runs and the journal reads a
 *      success with a verdict beside it — not a daily `Result=timeout` no reader can tell from a break;
 *   3. the 2.23 min and 3.48 min those two runs spent on a night they could not finish are not spent.
 * It folds NO extra night. The cap is the owner's to raise, and the dispatch order decides WHICH
 * nights a capped run folds.
 *
 * ∅ ABSENT IS NULL: no `--deadline` means no deadline. A default cap invented here would be a wall
 * with no author, and a run that stopped at it would report a limit nobody set.
 */
/* THE TIME A FRESH NIGHT NEEDS, as a floor under whatever this run has measured. The box's own two
   runs give 73 night durations: p50 4.57 min, p90 5.90 min, max 7.35 min. 8 min is the max plus a
   margin, and the run raises it to its OWN slowest night as soon as it has one — a slower box
   corrects the floor upward by measuring, never by a constant edited for it. */
const FOLD_NIGHT_BUDGET_MS = 8 * 60e3;
/* `{ at, bad }`, pure: `at` is the moment in floating ms, `bad` is the spec this refuses. THREE
   outcomes, never two: absent (no deadline), a moment, and a spec that means nothing. A garbage spec
   read as "no deadline" is the §4b shape — a limit the operator set, silently not applied. */
function parseDeadline(spec, nowMs) {
  const s = String(spec == null ? '' : spec).trim();
  if (!s) return { at: null, bad: null };
  const rel = /^([0-9]+(?:\.[0-9]+)?)(s|m|h)$/.exec(s);
  if (rel) return { at: nowMs + Math.round(parseFloat(rel[1]) * { s: 1e3, m: 60e3, h: 3600e3 }[rel[2]]), bad: null };
  /* Epoch SECONDS, the form a supervisor with a wall passes (prior art: `AI_PROBE_DEADLINE` in
     `tools/ai-probe-overnight.sh`). 10 digits, so a 4-digit year or a minute count cannot read as one. */
  if (/^[0-9]{10,}$/.test(s)) return { at: Number(s) * 1000, bad: null };
  return { at: null, bad: s };
}
function nightBudgetMs(slowestMs) {
  return Math.max(FOLD_NIGHT_BUDGET_MS, Number.isFinite(slowestMs) && slowestMs > 0 ? slowestMs : 0);
}
/* THE STOP, or null — pure, so `--selftest` pins it. It answers one question: may the pool start
   ANOTHER night? A night already begun is never cut here (see the worker loop), because a half-folded
   night is the state this exists to avoid. */
function deadlineStopAt({ nowMs, deadlineMs, budgetMs }) {
  if (!Number.isFinite(deadlineMs)) return null;
  const leftMs = deadlineMs - nowMs;
  if (leftMs >= budgetMs) return null;
  return { leftMs, budgetMs, reason: `${Math.max(0, Math.round(leftMs / 1000))}s left of the deadline, under the ${Math.round(budgetMs / 1000)}s a night needs` };
}
if (flag('--selftest')) {
  const D = Date.UTC(2026, 6, 25); // floating wall-clock midnight, per the Clock Contract
  const at = (day, h, m = 0) => D + day * 86400e3 + h * 3600e3 + m * 60e3;
  const H = (ms) => +(ms / 3600e3).toFixed(3);
  const ivS = (A) => A.reduce((t, [a, b]) => t + (b - a), 0);
  const frac = (A) => (ivS(A) ? nocturnalMs(A) / ivS(A) : 0);
  let fail = 0;
  const ok = (name, got, want) => {
    const good = Math.abs(got - want) < 1e-6;
    if (!good) fail++;
    console.log(`  ${good ? '\u2713' : '\u2717'} ${name}  got=${got} want=${want}`);
  };

  /* The ring-clock cross-check. Only an explicit `true` is a finding: `timefitDisagrees` returns
     NULL when there is no readback to compare against, and counting that as agreement would report a
     clean night for a night nobody measured. The last two cases are the ones that matter. */
  const dis = (x) => (arrivalDisagrees(x) ? 1 : 0);
  ok('an explicit disagreement is a finding', dis({ datTimefit: { disagrees: true } }), 1);
  ok('an explicit agreement is not', dis({ datTimefit: { disagrees: false } }), 0);
  ok('NULL is not agreement — there was only one measurement', dis({ datTimefit: { disagrees: null } }), 0);
  ok('no time-fit block at all is not a finding', dis({ ringClock: { reads: 3 } }), 0);
  ok('a missing artefact is not a finding', dis(null), 0);
  /* Found by mutation: `!!disagrees` survives every case above, because the tri-state producer
     never yields a truthy non-true value TODAY. It would the day `timefitDisagrees` returns a
     reason string, and a loose read would then call any reason a finding. `=== true` is the
     contract — true, false or null — and this case is what holds it. */
  ok('a truthy NON-boolean is not a finding — the contract is true/false/null', dis({ datTimefit: { disagrees: 'maybe' } }), 0);

  // THE REGRESSION: 2026-07-26 14:33 -> 18:15, awake, all three sensors worn, 3.7 h.
  ok('afternoon block is 0 % nocturnal', frac([[at(1, 14, 33), at(1, 18, 15)]]), 0);
  // A full night, evening start through the small hours -> entirely in band.
  ok('22:34 -> 07:00 is 100 % nocturnal', frac([[at(0, 22, 34), at(1, 7)]]), 1);
  ok('...and counts every hour of it', H(nocturnalMs([[at(0, 22, 34), at(1, 7)]])), H(at(1, 7) - at(0, 22, 34)));
  // 2026-07-23 was a real 2.6 h night at 03:00. An ABSOLUTE floor of --min-hours would have killed
  // it; the majority test keeps it. This case is why the gate is a fraction.
  ok('short 03:00 night survives', frac([[at(1, 3), at(1, 5, 36)]]), 1);
  // The case an absolute floor would have WRONGLY admitted: awake evening, 1.5 h of it after 21:00.
  ok('19:00 -> 22:30 evening is a minority', frac([[at(0, 19), at(0, 22, 30)]]) <= 0.5 ? 1 : 0, 1);
  // Midnight wrap: the band covering 00:30 opened at 21:00 the PREVIOUS calendar day.
  ok('00:00 -> 02:00 is fully in band', frac([[at(1, 0), at(1, 2)]]), 1);
  // Straddling the 09:00 edge: 07:00-11:00 -> 2 h of 4 h. Exactly at the boundary, and `<= 0.5`
  // rejects it, which is the intended reading of "MORE than half".
  ok('07:00 -> 11:00 is exactly half', frac([[at(1, 7), at(1, 11)]]), 0.5);
  // Two nights of band in one interval must both count (multi-day sum, no double counting).
  ok('48 h window sees exactly 24 h of band', H(nocturnalMs([[at(0, 9), at(2, 9)]])), 24);
  // A non-wrapping band must work too (--night-band 1-5), or the wrap branch is load-bearing by luck.
  ok('non-wrapping band 1-5', H(nocturnalMs([[at(1, 0), at(1, 8)]], 1, 5)), 4);

  // ── THE TRIMMER (the 2026-07-26 cluster, to scale) ────────────────────────────────────────────
  // Awake 14:31→20:01 and sleep 21:40→05:10, 1.7 h apart — under SLEEP_GAP_H, so they arrive as ONE
  // cluster of two blocks. Whole-window: 11.8 h at 61 % nocturnal → ADMITTED with the daytime inside.
  // Per-block: the awake block is 0 % and goes, the sleep block is 100 % and stays.
  const awake = [at(1, 14, 31), at(1, 20, 1)];
  const sleep = [at(1, 21, 40), at(2, 5, 10)];
  const cluster = [awake, sleep];
  ok('the merged cluster WOULD have passed the whole-window test', frac(cluster) > 0.5 ? 1 : 0, 1);
  ok('...and it is 13.0 h of which 5.5 h is awake', H(ivS(cluster)), 13);
  ok('trimmer keeps exactly one block', nocturnalBlocks(cluster).length, 1);
  ok('trimmer keeps THE SLEEP block', H(ivS(nocturnalBlocks(cluster))), H(sleep[1] - sleep[0]));
  ok('trimmed cluster is 100 % nocturnal', frac(nocturnalBlocks(cluster)), 1);
  // A sleep that straddles the band edge must survive WHOLE — the trimmer drops blocks, never clips
  // them. 19:00→02:00 is 5 h of 7 h in band (71 %), so it is a night and stays intact.
  const straddle = [at(0, 19), at(1, 2)];
  ok('19:00 -> 02:00 sleep survives the trimmer whole', H(ivS(nocturnalBlocks([straddle]))), H(straddle[1] - straddle[0]));
  // An all-daytime cluster trims to nothing — the night is then rejected, not silently emptied.
  ok('all-daytime cluster trims to zero blocks', nocturnalBlocks([awake]).length, 0);
  // Boundary: exactly half is NOT a majority, matching the whole-window reading of `> 0.5`.
  ok('07:00 -> 11:00 (exactly half) is trimmed out', nocturnalBlocks([[at(1, 7), at(1, 11)]]).length, 0);

  /* --skip-existing. A skip is a CLAIM that recomputing changes nothing; each way that claim can be
     false gets a case. The `null` case is the dangerous one — it is the only branch that skips work,
     so the four beside it are what stop it from skipping a night it should redo. */
  const eq = (name, got, want) => {
    const good = got === want;
    if (!good) fail++;
    console.log(`  ${good ? '✓' : '✗'} ${name}  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
  };
  /* THE CGROUP FENCE. Every branch of the reader is here, and the NULL branches are the ones that
     matter: each of them would otherwise hand the planner a budget it never measured. */
  const reader = (map) => (path) => (path in map ? map[path] : null);
  const V2 = { '/proc/self/cgroup': '0::/system.slice/tepna-fold.service\n' };
  eq('v2 names the unit\u2019s own memory.max', selfCgroupMemMaxPath(reader(V2)), '/sys/fs/cgroup/system.slice/tepna-fold.service/memory.max');
  eq('the root cgroup needs no path segment', selfCgroupMemMaxPath(reader({ '/proc/self/cgroup': '0::/\n' })), '/sys/fs/cgroup/memory.max');
  eq('a cgroup v1 tree is not a shape this reads', selfCgroupMemMaxPath(reader({ '/proc/self/cgroup': '11:memory:/system.slice\n2:cpu:/\n' })), null);
  eq('an unreadable /proc/self/cgroup is NULL, never a path', selfCgroupMemMaxPath(reader({})), null);
  const fence = (bytes) => cgroupLimitGB(reader({ ...V2, '/sys/fs/cgroup/system.slice/tepna-fold.service/memory.max': bytes }));
  ok('a 4 GiB ceiling reads as 4 GB', fence('4294967296\n'), 4);
  eq('`max` is NO ceiling, not a zero budget', fence('max\n'), null);
  eq('an unreadable ceiling is NULL', cgroupLimitGB(reader(V2)), null);
  eq('a ceiling of 0 is not a budget', fence('0\n'), null);
  eq('a ceiling that is not a number is NULL', fence('4 GB\n'), null);
  /* The fence end to end: a 4 GB unit must start ONE child, because one child peaks ~2.3 GB at the
     shipped 2048 MB heap cap. Two would breach the fence and the kernel would kill them both. */
  ok('no fence leaves the host budget alone', budgetFromFence(11, null), 11);
  ok('a 4 GB fence budgets 3.5 GB', budgetFromFence(11, 4), 3.5);
  ok('the HOST still wins when it is the tighter of the two', budgetFromFence(1.5, 8), 1.5);
  ok('a fence under the reserve budgets nothing, never a negative', budgetFromFence(11, 0.25), 0);
  ok('a 4 GB fence starts ONE child', jobsFromBudget(budgetFromFence(11, 4)), 1);
  ok('an 8 GB fence starts three', jobsFromBudget(budgetFromFence(13, 8)), 3);
  ok('the floor is one child even with no budget left', jobsFromBudget(0), 1);
  ok('the box unfenced would start five', jobsFromBudget(budgetFromFence(13, null)), 5);
  /* The heap retry and the fence (board #10458): the shipped 4 G fence cannot hold a ~4.4 GB retry,
     so the retry is skipped there; an 8 G fence and no fence at all both allow it. */
  eq('a 4 GB fence cannot hold the heap retry', retryFitsFence(4), false);
  eq('an 8 GB fence holds the heap retry', retryFitsFence(8), true);
  eq('no fence is no limit on the retry', retryFitsFence(null), true);
  eq('the edge: the fence minus the reserve equal to the peak still fits', retryFitsFence(RETRY_PEAK_GB + CGROUP_RESERVE_GB), true);
  /* WHICH BOX the fold targets does not reach the plan. The brief designs against an 8 GB box and
     vigil measures 15.4 GB, which `VIGIL-SELF-SUSTAINED-FOLDING` §P0-box records as an open owner
     question. Under the shipped `tepna-fold.service` fence of 4 G the fence is the tighter number on
     BOTH hosts, so both plan ONE child, and one child peaks 1.61-2.68 GB over the four real box
     nights P0 measured. */
  ok('a free 8 GB box budgets 6 GB before any fence', hostBudgetFrom(7.4, 8), 6);
  ok('the measured box budgets 13 GB before any fence', hostBudgetFrom(13, 15.4), 13);
  ok('a box smaller than the reserve budgets nothing, never a negative', hostBudgetFrom(0.5, 1), 0);
  ok('the shipped 4 G fence starts ONE child on an 8 GB box', jobsFromBudget(budgetFromFence(hostBudgetFrom(7.4, 8), 4)), 1);
  ok('…and ONE on the measured box, so the box question changes no plan', jobsFromBudget(budgetFromFence(hostBudgetFrom(13, 15.4), 4)), 1);
  const S = { inputsDigest: 'IN', codeDigest: 'CODE' };
  eq('same inputs + same code + 3 exports ⇒ SKIP', redoReason(S, 3, 'IN', 'CODE'), null);
  eq('no stamp ⇒ redo', redoReason(null, 3, 'IN', 'CODE'), 'no stamp');
  eq('unreadable stamp ⇒ redo (never trust a corrupt claim)', redoReason('BAD', 3, 'IN', 'CODE'), 'unreadable stamp');
  // The OOM case: 2026-07-06 was left with only its ECGDex export by a killed run.
  eq('2 of 3 exports ⇒ redo (the half-written night)', redoReason(S, 2, 'IN', 'CODE'), '2/3 exports present');
  eq('4 json in the dir ⇒ redo (not a clean trio)', redoReason(S, 4, 'IN', 'CODE'), '4/3 exports present');
  eq('a new session appended ⇒ redo', redoReason(S, 3, 'IN-MOVED', 'CODE'), 'inputs changed');
  // The stale-artifact case this whole gate exists for: a DSP edit must invalidate every night.
  eq('a DSP edit ⇒ redo', redoReason(S, 3, 'IN', 'CODE-MOVED'), 'code changed');
  // FOLD-DIGEST-SCOPING · the count of stamped nights that carry today's code digest
  const DC = digestCoverage([{ codeDigest: 'NOW' }, { codeDigest: 'OLD' }], 'NOW');
  eq('one current stamp and one stale stamp count 1 of 2', JSON.stringify([DC.stamped, DC.current, DC.stale, DC.unrecorded]), JSON.stringify([2, 1, 1, 0]));
  eq('…and the count names the digest it compared', DC.digest, 'NOW');
  eq('CONTROL · every stamp current counts them all', digestCoverage([{ codeDigest: 'NOW' }, { codeDigest: 'NOW' }], 'NOW').current, 2);
  const DU = digestCoverage([{ codeDigest: 'NOW' }, null, 'BAD', {}, { codeDigest: '' }], 'NOW');
  eq('∅ an absent, unreadable or digest-less stamp is unrecorded, never current and never stale', JSON.stringify([DU.current, DU.stale, DU.unrecorded, DU.stamped]), JSON.stringify([1, 0, 4, 1]));
  eq(
    '∅ no night reads null for every count, never 0',
    JSON.stringify(digestCoverage([], 'NOW')),
    JSON.stringify({ nights: null, stamped: null, current: null, stale: null, unrecorded: null, digest: null })
  );
  eq('∅ no current digest reads null too', digestCoverage([{ codeDigest: 'NOW' }], null).current, null);
  eq('the console line carries both counts', digestCoverageLine(DC), "digest cover  : 1 of 2 stamped night(s) carry today's code digest NOW · 1 stale · 0 with no readable digest");
  eq('∅ the console line of an unmeasured coverage says so', /not measured/.test(digestCoverageLine(digestCoverage([], 'NOW'))), true);
  const FV = foldVerdict(
    [
      { night: 'a', landed: 3 },
      { night: 'b', landed: 3 }
    ],
    { digestCoverage: DC }
  );
  eq('the fold verdict carries the coverage in its result', JSON.stringify([FV.result.digestCoverage.current, FV.result.digestCoverage.stale]), JSON.stringify([1, 1]));
  eq(
    '…and names it in its evidence',
    FV.evidence.some((e) => /1 of 2 stamped night\(s\) carry NOW/.test(e)),
    true
  );
  eq(
    'CONTROL · a verdict given no coverage carries none and adds no evidence line',
    [foldVerdict([{ night: 'a', landed: 3 }]).result.digestCoverage, foldVerdict([{ night: 'a', landed: 3 }]).evidence.length].join('|'),
    '|2'
  );
  // The content hash decides only when the staleness key moved (residue
  // 2026-09-28-trio-inputs-digest-hashes-mtime-not-content).
  const SC = { inputsDigest: 'IN', inputsContent: 'BODY', codeDigest: 'CODE' };
  eq(
    'a touched input, same bodies, same code ⇒ SKIP',
    redoReason(SC, 3, 'IN-TOUCHED', 'CODE', () => 'BODY'),
    null
  );
  eq(
    'a touched input, same bodies, new code ⇒ the CODE is the cause',
    redoReason(SC, 3, 'IN-TOUCHED', 'CODE-MOVED', () => 'BODY'),
    'code changed'
  );
  eq(
    'a changed body ⇒ redo',
    redoReason(SC, 3, 'IN-TOUCHED', 'CODE', () => 'BODY-MOVED'),
    'inputs changed'
  );
  eq(
    'an unreadable body ⇒ redo',
    redoReason(SC, 3, 'IN-TOUCHED', 'CODE', () => null),
    'inputs changed'
  );
  eq(
    'a stamp without inputsContent keeps the old verdict',
    redoReason(S, 3, 'IN-MOVED', 'CODE', () => 'BODY'),
    'inputs changed'
  );
  let reads = 0;
  redoReason(SC, 3, 'IN', 'CODE', () => (reads++, 'BODY'));
  eq('an unmoved key reads no body', reads, 0);

  /* ── THE CODE SPLIT ───────────────────────────────────────────────────────────────────────────
     The whole check is three pure functions, so the seam is pinned here rather than reproduced by
     deploying over a running backfill. */
  const PV = { codeDigest: 'CODE', selfDigest: 'SELF' };
  eq('the same code on both sides is no split', codeSplit(PV, { codeDigest: 'CODE', selfDigest: 'SELF' }), null);
  eq('a moved closure is a code split — the NUMBERS changed', codeSplit(PV, { codeDigest: 'CODE2', selfDigest: 'SELF' }), 'code-split');
  eq('a moved orchestrator alone is named apart — the numbers hold', codeSplit(PV, { codeDigest: 'CODE', selfDigest: 'SELF2' }), 'orchestrator-split');
  eq('both moved reads as the closure, the more specific fact', codeSplit(PV, { codeDigest: 'CODE2', selfDigest: 'SELF2' }), 'code-split');
  /* ∅ EVERY ABSENCE IS UNKNOWN, NEVER AGREEMENT. A child that printed nothing, a null on either side
     and an empty string all read the same way: the comparison could not be made. */
  eq('a child that stated nothing is unknown, not same', codeSplit(PV, null), 'code-version-unknown');
  eq('a null closure on the child side is unknown', codeSplit(PV, { codeDigest: null, selfDigest: 'SELF' }), 'code-version-unknown');
  eq('a null closure on the PARENT side is unknown too', codeSplit({ codeDigest: null, selfDigest: 'SELF' }, { codeDigest: 'CODE', selfDigest: 'SELF' }), 'code-version-unknown');
  eq('two nulls are not a match', codeSplit({ codeDigest: null, selfDigest: null }, { codeDigest: null, selfDigest: null }), 'code-version-unknown');
  eq('an empty digest is not a digest', codeSplit(PV, { codeDigest: '', selfDigest: 'SELF' }), 'code-version-unknown');
  eq('a null self is unknown even with a matching closure', codeSplit(PV, { codeDigest: 'CODE', selfDigest: null }), 'code-version-unknown');
  /* …and a KNOWN closure difference still outranks an unknown orchestrator: the specific fact wins. */
  eq('a moved closure beside a null self is still the code split', codeSplit(PV, { codeDigest: 'CODE2', selfDigest: null }), 'code-split');
  eq('every reason the parent can print is in the declared vocabulary', CODE_SPLIT_REASONS.includes(codeSplit(PV, null)), true);

  /* WHEN SILENCE IS A FINDING. The asymmetry is the whole point: a child that never ran folded
     nothing, so stopping a backfill over it would trade one lost night for forty. */
  eq('a stated version is always compared, even on a failed night', codeSplitApplies(PV, 1, ''), true);
  eq('a child that COMPLETED and said nothing is the downgrade case — compared', codeSplitApplies(null, 0, ''), true);
  eq('…and so is one that said nothing but printed results', codeSplitApplies(null, 1, '    ✓ ECGDex'), true);
  eq('a spawn failure that ran nothing and said nothing is one failed night, not a stop', codeSplitApplies(null, 1, ''), false);
  eq('…and a death before module evaluation reads the same way', codeSplitApplies(null, 134, ''), false);

  /* The wire. The marker must survive being emitted beside a child's own output and must NOT be
     picked up by the parent's per-night body filter, which keeps lines indented 4+ and led by a
     result glyph. */
  const J = JSON.stringify;
  eq('a round trip reads back what was written', J(readChildCode(childCodeLine(PV))), J(PV));
  eq('the marker is not indented, so the body filter drops it', /^\s{4,}[✓✗⊘·⏱⚖]/.test(childCodeLine(PV)), false);
  eq('no marker at all is null — never an empty version', readChildCode('    ✓ 2026-07-19 folded\n'), null);
  eq('a child prints it among its own lines', J(readChildCode(`noise\n${childCodeLine(PV)}\n    ✓ done\n`)), J(PV));
  eq(
    'the LAST marker wins — a heap retry re-runs the night into the same buffer',
    J(readChildCode(`${childCodeLine(PV)}\n${childCodeLine({ codeDigest: 'C2', selfDigest: 'S2' })}\n`)),
    J({ codeDigest: 'C2', selfDigest: 'S2' })
  );
  eq('a cut line keeps the last GOOD answer, never half of a new one', J(readChildCode(`${childCodeLine(PV)}\n##trio-child-code {"codeDig`)), J(PV));
  eq('a marker that is not an object states nothing', readChildCode('##trio-child-code "CODE"\n'), null);
  eq('a non-string digest is not a digest', J(readChildCode('##trio-child-code {"codeDigest":7,"selfDigest":"SELF"}\n')), J({ codeDigest: null, selfDigest: 'SELF' }));

  /* The report. §4b: a stop that does not NAME the nights nobody looked at reports success about them. */
  const REP = codeSplitReport(
    { reason: 'code-split', night: '2026-07-19', node: 'ECGDex', child: { codeDigest: 'C2', selfDigest: 'S2' } },
    { parent: PV, planned: 57, attempted: 12, notReached: ['2026-07-20', '2026-07-21'] }
  );
  eq('the stop names its reason', REP.includes('code-split'), true);
  eq('…the seam', REP.includes('2026-07-19 · ECGDex'), true);
  eq('…both code versions', REP.includes('code CODE · self SELF') && REP.includes('code C2 · self S2'), true);
  eq('…the arithmetic', REP.includes('12 of 57 planned night(s) attempted · 2 never looked at'), true);
  eq('…every night nobody looked at, by name', REP.includes('2026-07-20, 2026-07-21'), true);
  eq('…and how to resume', REP.includes('--skip-existing'), true);

  /* DISPATCH ORDER. The pool consumes the plan in this order, and on the box the run is CAPPED and
     reaches the cap, so the order decides WHICH nights a killed run folded. Oldest-first under a cap
     with every stamp voided is a LIVELOCK — measured 2026-12-01: the same oldest nights re-folded
     every day and the 19 newest never got an export. The dispatch itself needs a corpus and a process
     pool, so the comparator is what a corpus-free gate can hold. */
  const oKeys = (ns) => ns.map((n) => n.key).join(',');
  const oPlan = (...ks) => ks.map((k) => ({ key: k }));
  eq('the dispatch order is NEWEST night first by default', oKeys(dispatchOrder(oPlan('2026-09-01', '2026-11-20', '2026-10-05'), false)), '2026-11-20,2026-10-05,2026-09-01');
  eq('…and --oldest-first restores the chronological order', oKeys(dispatchOrder(oPlan('2026-11-20', '2026-09-01'), true)), '2026-09-01,2026-11-20');
  eq(
    '…a key is YYYY-MM-DD, so the month boundary orders by DATE and not by the digit',
    oKeys(dispatchOrder(oPlan('2026-09-09', '2026-09-10', '2026-10-02'), false)),
    '2026-10-02,2026-09-10,2026-09-09'
  );
  eq(
    '…the PLAN it was handed is not reordered in place (the ledger and the verdicts are written from it)',
    (() => {
      const held = oPlan('2026-09-01', '2026-11-20');
      dispatchOrder(held, false);
      return oKeys(held);
    })(),
    '2026-09-01,2026-11-20'
  );
  eq('…one night is one night in either direction', oKeys(dispatchOrder(oPlan('2026-09-01'), false)) + '|' + oKeys(dispatchOrder(oPlan('2026-09-01'), true)), '2026-09-01|2026-09-01');
  eq('…and an empty plan orders to an empty plan, never a crash', oKeys(dispatchOrder([], false)) + '|' + oKeys(dispatchOrder([], true)), '|');
  eq(
    '--limit cuts the END of the dispatch order, so it names the nights that will RUN',
    oKeys(dispatchOrder(oPlan('2026-09-01', '2026-10-05', '2026-11-20'), false).slice(0, 2)),
    '2026-11-20,2026-10-05'
  );
  eq(
    'a seam on the last night says so instead of printing an empty list',
    codeSplitReport({ reason: 'orchestrator-split', night: '2026-07-19', node: null, child: PV }, { parent: PV, planned: 3, attempted: 3, notReached: [] }).includes('the seam fell on the last night'),
    true
  );

  /* The verdict over a stopped run. The nights nobody folded are EXCLUDED, so the gate never reports
     them as nights that landed nothing. */
  const L5 = ['a', 'b', 'c', 'd', 'e'].map((k) => ({ night: k, landed: k === 'a' || k === 'b' ? 3 : 0 }));
  const stopV = foldVerdict(L5, { stopped: ['c', 'd', 'e'], stopReason: 'code-split' });
  eq('a stopped run is UNDERPOWERED, not PASS', stopV.status, 'UNDERPOWERED');
  eq('…and its population excludes what it never examined', J([stopV.population.checked, stopV.population.excluded, stopV.population.eligible]), J([2, 3, 5]));
  eq('…checked + excluded = eligible', stopV.population.checked + stopV.population.excluded === stopV.population.eligible, true);
  eq('…the reason carries both counts as numbers', /after 2 of 5 admitted night\(s\); 3 never examined/.test(stopV.reason), true);
  eq('…and the result lists only the nights it looked at', J(stopV.result.nights.map((r) => r.night)), J(['a', 'b']));
  eq('…naming how many it did not', stopV.result.notExamined, 3);
  eq('…under a valid verdict', Verdict.validate(stopV).ok, true);
  const stopShort = foldVerdict(L5, { stopped: ['d', 'e'], stopReason: 'orchestrator-split' });
  eq('a shortfall among the examined nights is named beside the stop', /of those examined, 1 of 3 admitted night\(s\) landed fewer than 3/.test(stopShort.reason), true);
  eq('…and the stop still decides the status', stopShort.status, 'UNDERPOWERED');
  const stopFirst = foldVerdict(L5, { stopped: ['a', 'b', 'c', 'd', 'e'], stopReason: 'code-version-unknown' });
  eq('a seam on the FIRST night examined nothing, so it is NOT_RUN', stopFirst.status, 'NOT_RUN');
  eq('…carrying no result, because nothing was measured', stopFirst.result, null);
  eq('…and still a valid verdict', Verdict.validate(stopFirst).ok, true);
  eq('…which a PASS over zero could never be', stopFirst.population.checked, 0);
  /* The no-stop path is byte-identical to before — this is the leg that says so. */
  const plain = foldVerdict(L5);
  eq('with no stop every night is checked', J([plain.population.checked, plain.population.excluded]), J([5, 0]));
  eq('…and the status is the ordinary shortfall', plain.status, 'SHORTFALL');
  eq('…with the ordinary reason', plain.reason, '3 of 5 admitted night(s) landed fewer than 3 node-exports: c (0/3), d (0/3), e (0/3)');
  eq('…and no notExamined number where nothing was excluded (∅)', plain.result.notExamined, null);
  eq('the ordinary fold line is unchanged', foldVerdictLine(plain).includes('2 of 5 admitted night(s) landed all 3 node-exports'), true);
  eq('a stopped fold line says what it never examined', foldVerdictLine(stopV).includes('2 of 2 examined night(s) landed all 3 node-exports (3 of 5 never examined)'), true);
  /* THE VERDICT OF A KILLED RUN. The arithmetic is the code-split arithmetic; only the cause differs,
     and the cause is the part a reader acts on. */
  const killV = foldVerdict(L5, { stopped: ['c', 'd', 'e'], stoppedBy: 'SIGTERM' });
  eq('a killed run is UNDERPOWERED on the same arithmetic', J([killV.status, killV.population.checked, killV.population.excluded]), J(['UNDERPOWERED', 2, 3]));
  eq('…and its reason names the SIGNAL', /^the run was killed by SIGTERM after 2 of 5/.test(killV.reason), true);
  eq('…never borrowing the cause that did not happen', /code split/.test(killV.reason), false);
  eq('…under a valid verdict', Verdict.validate(killV).ok, true);
  const killFirst = foldVerdict(L5, { stopped: ['a', 'b', 'c', 'd', 'e'], stoppedBy: 'SIGINT' });
  eq('a kill before the first night examined nothing, so it is NOT_RUN', killFirst.status, 'NOT_RUN');
  eq('…and still says what killed it', /^the run was killed by SIGINT before any of the 5 admitted night\(s\)/.test(killFirst.reason), true);
  eq(
    'stop sentence · a kill on a run already split reports both',
    stopSentence({ stoppedBy: 'SIGTERM', stopReason: 'code-split' }),
    'the run was killed by SIGTERM after it stopped at a code split (code-split)'
  );
  eq('stop sentence · the code-split wording is unchanged', stopSentence({ stopReason: 'orchestrator-split' }), 'the run stopped at a code split (orchestrator-split)');
  eq('stop sentence · a cause stated in neither field claims neither (∅)', stopSentence({}), 'the run stopped before it reached every planned night');
  eq('stop sentence · a non-string signal is no signal, never the number 15', stopSentence({ stoppedBy: 15 }), 'the run stopped before it reached every planned night');
  /* ── ⏱ THE DEADLINE. Three outcomes from `parseDeadline`, the budget floor, and the one boundary
     the stop turns on. The ∅ cases come first: each of them would otherwise hand the pool a wall
     nobody set, or read a wall the operator did set as absent. */
  eq('stop sentence · a deadline is its OWN cause, never a code split', stopSentence({ deadlineReason: '143s left' }), 'the run stopped at its deadline (143s left)');
  eq(
    'stop sentence · a kill on a run already at its deadline reports both',
    stopSentence({ stoppedBy: 'SIGTERM', deadlineReason: '143s left' }),
    'the run was killed by SIGTERM after it stopped at its deadline (143s left)'
  );
  eq(
    'stop sentence · a split after a deadline stop reports both too',
    stopSentence({ stopReason: 'orchestrator-split', deadlineReason: '143s left' }),
    'the run stopped at a code split (orchestrator-split), and it had already stopped at its deadline (143s left)'
  );
  const DL_NOW = Date.UTC(2026, 11, 1, 15, 0, 0);
  eq('∅ deadline · an absent spec is NO deadline, never a cap of zero', JSON.stringify(parseDeadline('', DL_NOW)), JSON.stringify({ at: null, bad: null }));
  eq('∅ deadline · an undefined spec invents none either', parseDeadline(undefined, DL_NOW).at, null);
  eq('deadline · a spec it cannot read is REFUSED BY NAME, never read as absent', parseDeadline('90 minutes', DL_NOW).bad, '90 minutes');
  eq('deadline · a bare minute count is not epoch seconds', parseDeadline('90', DL_NOW).bad, '90');
  ok('deadline · 90m is ninety minutes from the moment it was read', parseDeadline('90m', DL_NOW).at - DL_NOW, 90 * 60e3);
  ok('deadline · 2.5h is two and a half hours', parseDeadline('2.5h', DL_NOW).at - DL_NOW, 2.5 * 3600e3);
  ok('deadline · 600s is ten minutes', parseDeadline('600s', DL_NOW).at - DL_NOW, 600e3);
  ok('deadline · ten digits are epoch SECONDS, an absolute moment', parseDeadline('1800000000', DL_NOW).at, 1800000000e3);
  ok('deadline · the budget floor is the measured 8 min', nightBudgetMs(0), 8 * 60e3);
  ok('deadline · a slower night of THIS run raises the floor', nightBudgetMs(11 * 60e3), 11 * 60e3);
  ok('∅ deadline · an unmeasured slowest night leaves the floor, never a NaN budget', nightBudgetMs(NaN), 8 * 60e3);
  eq('∅ deadline · no deadline never stops the pool', deadlineStopAt({ nowMs: DL_NOW, deadlineMs: null, budgetMs: 8 * 60e3 }), null);
  eq('deadline · a night that fits is started', deadlineStopAt({ nowMs: DL_NOW, deadlineMs: DL_NOW + 9 * 60e3, budgetMs: 8 * 60e3 }), null);
  eq('deadline · exactly enough for one night is enough', deadlineStopAt({ nowMs: DL_NOW, deadlineMs: DL_NOW + 8 * 60e3, budgetMs: 8 * 60e3 }), null);
  eq(
    'deadline · one second short stops the pool, and says both numbers',
    deadlineStopAt({ nowMs: DL_NOW, deadlineMs: DL_NOW + 8 * 60e3 - 1000, budgetMs: 8 * 60e3 }).reason,
    '479s left of the deadline, under the 480s a night needs'
  );
  eq(
    'deadline · a moment already past reports no negative time left',
    deadlineStopAt({ nowMs: DL_NOW, deadlineMs: DL_NOW - 60e3, budgetMs: 8 * 60e3 }).reason,
    '0s left of the deadline, under the 480s a night needs'
  );
  // inputContent reads real files: two synthetic inputs in a scratch dir, removed after.
  {
    const tmp = mkdtempSync(join(os.tmpdir(), 'trio-content-'));
    try {
      const mk = (name, body) => (writeFileSync(join(tmp, name), body), { name, full: join(tmp, name), bytes: body.length });
      const ecg = mk('a_ECG.txt', 'ecg-body-1');
      const ppg = mk('a_PPG.txt', 'ppg-body-1');
      const night = { ecg: [ecg], ppg: [ppg] };
      const c0 = inputContent(night);
      utimesSync(ecg.full, 1e9, 1e9);
      eq('a touch keeps the content identity', inputContent(night), c0);
      eq('array order does not move the identity', inputContent({ ppg: [ppg], ecg: [ecg] }), c0);
      writeFileSync(ecg.full, 'ecg-body-2');
      utimesSync(ecg.full, 1e9, 1e9);
      eq('one changed byte, same size and mtime, moves the identity', inputContent(night) !== c0, true);
      eq('a renamed file moves the identity', inputContent({ ecg: [{ ...ecg, name: 'b_ECG.txt' }], ppg: [ppg] }) !== inputContent(night), true);
      eq('a moved file moves the identity', inputContent({ ecg: [ppg], ppg: [ecg] }) !== inputContent(night), true);
      rmSync(ppg.full);
      eq('a missing input has no identity', inputContent(night), null);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /* Node split. The rule has to be safe on a SMALL machine first: the probe hands it jobs=1 there, and
     a 1-slot host must behave exactly as it did before. Splitting is only ever a use for slots that
     would otherwise idle. */
  eq('1 slot (small/busy host) ⇒ never split', shouldSplitNodes(1, 1), false);
  eq('1 slot, many nights ⇒ never split', shouldSplitNodes(1, 20), false);
  eq('1 night, 8 slots ⇒ split (7 would idle)', shouldSplitNodes(8, 1), true);
  eq('2 nights, 8 slots ⇒ split', shouldSplitNodes(8, 2), true);
  eq('nights already fill the pool ⇒ do not split', shouldSplitNodes(8, 8), false);
  eq('more nights than slots ⇒ do not split', shouldSplitNodes(8, 11), false);
  eq('2 slots, 1 night ⇒ split (the modest-host win)', shouldSplitNodes(2, 1), true);

  // ── gate verdicts (VERDICT-CONTRACT §3b #7) — the builder, pinned against verdict.js, corpus-free ──
  {
    const V = createRequire(import.meta.url)('../verdict.js');
    const eq = (name, got, want) => {
      const good = got === want;
      if (!good) fail++;
      console.log(`  ${good ? '✓' : '✗'} ${name}  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
    };
    const val = (v) => (V.validate(v).ok ? true : V.validate(v).errors.join(' | '));
    const before = nightVerdicts.length;
    const pass = nightVerdict('2026-01-01', 'PASS', { offered: 8, judged: 5, result: { overlapH: 7.2 }, evidence: ['synthetic'] });
    eq('PASS night validates', val(pass), true);
    eq('…population is an equality over legs', JSON.stringify(pass.population), '{"checked":5,"eligible":8,"excluded":3}');
    eq('…scope internal (P5)', pass.scope, 'internal');
    eq('…the night key rides as an extension field', pass.night, '2026-01-01');
    const f = nightVerdict('2026-01-02', 'FAIL', { offered: 8, judged: 3, result: { overlapH: 0.4 }, reason: 'three-way merged overlap 0.4 h < 1 h', evidence: ['synthetic'] });
    eq('FAIL night validates, reason names the hours', val(f) === true && /0\.4 h/.test(f.reason), true);
    // THE FAILURE TAIL IS NOT CONDITIONAL ON SILENCE (2026-09-22). `childReport` used to be an
    // `if (!body)` at the call site, so a child that died AFTER printing results said nothing about why.
    const withBoth = childReport(1, '    ✓ ECGDex 80 epochs', 'noise\nFATAL ERROR: Reached heap limit', 12);
    eq('a failed child that ALSO printed results still shows its tail', /Reached heap limit/.test(withBoth) && /✓ ECGDex/.test(withBoth), true);
    eq('…the tail is marked so it cannot be read as a result line', /^ {4}! /m.test(withBoth), true);
    eq('a failed child that said nothing else still shows its tail', /heap/.test(childReport(null, '', 'boom: heap', 12)), true);
    eq('a SUCCESSFUL child shows its results and no tail', childReport(0, '    ✓ ok', 'chatter\nmore chatter', 12), '    ✓ ok');
    eq('a successful silent child prints nothing at all', childReport(0, '', 'chatter', 12), '');
    eq('the tail is bounded to the requested number of lines', childReport(1, '', 'a\nb\nc\nd', 2).split('\n').length, 2);

    // A heap death must be distinguishable from every other failure, or the retry reaches the wrong
    // nights and the box-residency argument for retrying at all stops holding.
    eq('the real 07-19 message is recognised', isHeapOom(134, 'FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory'), true);
    eq('a heap death reported by signal, code null', isHeapOom(null, 'FATAL ERROR: Reached heap limit Allocation failed'), true);
    eq('a bare 134 with no heap message IS retried — a wasted retry beats a missed night', isHeapOom(134, 'Assertion failed: bad fixture'), true);
    eq('a plain non-zero exit is NOT a heap death', isHeapOom(1, 'TypeError: x is not a function'), false);
    /* ── A FULL DISK IS NOT A CAP (measured 2026-10-20, `tools/probe-child-death-codes.mjs`) ─────
       Residue `2026-09-22-heap-retry-would-misdiagnose-enospc` feared a disk-killed child aborting
       the way a heap death aborts, which would retry the night at RETRY_HEAP_MB — the wrong remedy
       for a cause the retry cannot touch. The probe wrote to `/dev/full`, which raises the kernel's
       own ENOSPC without filling anything. All four write paths gave the SAME line at exit 1. */
    const ENOSPC_LINE = 'Error: ENOSPC: no space left on device, write';
    eq('an uncaught writeFileSync to a full device is NOT a heap death', isHeapOom(1, ENOSPC_LINE), false);
    eq('…nor is the stream, the fd or the promise path — one message, one code', isHeapOom(1, 'noise\n' + ENOSPC_LINE), false);
    /* The abort side, in THIS topology: `spawn` is shell-less and settles on `close` with the raw
       code, so a signalled death arrives as code null. The 134 arm is therefore unreachable by any
       death the runtime produces, and the WORD is what convicts a real heap exhaustion. */
    eq('a signalled death arrives as code null, which the 134 arm cannot see', isHeapOom(null, 'Aborted'), false);
    eq('…and a real heap exhaustion is still caught at code null, by its word', isHeapOom(null, 'FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed'), true);
    eq('a SUCCESSFUL child is never a heap death', isHeapOom(0, 'all good'), false);
    eq('empty output does not throw or match', isHeapOom(2, ''), false);
    /* ── ONE RECORDING, INGESTED ONCE (2026-09-22) ──────────────────────────────────────────────
       The planted case is the real one: the same basename reached the walk from six roots. The
       property the separation depends on is stated so nobody relaxes it later — a capture basename
       carries device + stream + full start timestamp, so two files sharing one ARE one recording. */
    const six = ['uploads/Ecg nightly', '.mrr-full-hrn', '.mrr-10', '.mrr-eve-test', '.mrr-pilot-hrn', '.stage-respacc-papers'].map((d) => ({
      name: 'Polar_H10_02849638_20260606_220647_ACC.txt',
      full: d + '/Polar_H10_02849638_20260606_220647_ACC.txt',
      bytes: 341_312_512
    }));
    const d6 = dedupeStream(six);
    eq('six copies of one recording collapse to ONE (main ingests all 6)', JSON.stringify([six.length, d6.kept.length]), '[6,1]');
    eq('…and the dropped paths are a NAMED SET, not a count', d6.dropped.length === 5 && d6.dropped.every((p) => /^\./.test(p)), true);
    eq('…the copy kept is the CORPUS file, never a staging copy', d6.kept[0].full, 'uploads/Ecg nightly/Polar_H10_02849638_20260606_220647_ACC.txt');
    eq('…and no conflict is raised when the copies agree', d6.conflicts.length, 0);
    // The bytes a duplicate ingest would have claimed: 6 × 325.5 MB for 325.5 MB of data.
    eq('the inflation the drop removes', Math.round((six.reduce((t, r) => t + r.bytes, 0) / d6.kept[0].bytes) * 10) / 10, 6);
    /* ONE RECORDING UNDER TWO START STAMPS — the ring files of 2026-10-14. */
    const ring = (stamp, bytes = 687782) => ({ name: `Wellue_O2Ring-S_X_${stamp}_SPO2.csv`, full: `c/Wellue_O2Ring-S_X_${stamp}_SPO2.csv`, bytes, t0: Date.UTC(2026, 9, 14, 21, 42, 10) });
    const pairOf = [ring('20261014063118'), ring('20261014214118')];
    const tw = dropContentTwins(pairOf, () => 'same');
    eq('a copy under another start stamp leaves, and the name nearest the record start stays', JSON.stringify(tw.kept.map((r) => r.name)), '["Wellue_O2Ring-S_X_20261014214118_SPO2.csv"]');
    eq('…and it leaves by name, with its keeper', JSON.stringify(tw.twins), JSON.stringify([{ path: pairOf[0].full, keeper: pairOf[1].full }]));
    eq('…in the other order too', dropContentTwins([...pairOf].reverse(), () => 'same').kept[0].full, pairOf[1].full);
    eq('one size with DIFFERENT bytes is two recordings', dropContentTwins(pairOf, (f) => f).kept.length, 2);
    let reads = 0;
    const two = dropContentTwins([ring('20261014063118', 5), ring('20261014214118', 6)], () => String(reads++ * 0));
    eq('two sizes stay, and no byte is read', JSON.stringify([two.kept.length, reads]), '[2,0]');
    const unread = dropContentTwins(pairOf, () => {
      throw new Error('EIO');
    });
    eq('∅ a file that cannot be read is never called a copy', JSON.stringify([unread.kept.length, unread.twins.length]), '[2,0]');
    eq('a Polar stamp with an underscore reads as the same instant', nameStampMs('Polar_H10_02849638_20260606_220647_ACC.txt'), Date.UTC(2026, 5, 6, 22, 6, 47));
    // DIFFERENT sizes under one basename is an AMBIGUITY, not a copy — refuse, never guess (§∅).
    const clash = dedupeStream([
      { name: 'Polar_H10_x_20260606_220647_ECG.txt', full: 'a/Polar_H10_x_20260606_220647_ECG.txt', bytes: 100 },
      { name: 'Polar_H10_x_20260606_220647_ECG.txt', full: 'b/Polar_H10_x_20260606_220647_ECG.txt', bytes: 101 }
    ]);
    eq(
      'same basename, DIFFERENT size ⇒ a conflict naming both paths and both sizes',
      JSON.stringify([clash.conflicts.length, clash.conflicts[0].keptBytes, clash.conflicts[0].otherBytes]),
      '[1,100,101]'
    );
    eq(
      '…and the night is refused rather than folded from a guess',
      clash.conflicts[0].kept + '|' + clash.conflicts[0].other,
      'a/Polar_H10_x_20260606_220647_ECG.txt|b/Polar_H10_x_20260606_220647_ECG.txt'
    );
    // Distinct recordings are UNTOUCHED — the rule must not convict working behaviour.
    /* ── THE `.superseded` MARKER (owner ruling 2026-10-04) ────────────────────────────────────────
       An ambiguity somebody has already answered should not refuse a night. The readers are injected so
       these stay synthetic: `readMarker` returns marker text by path, `isPrefixOf` answers the
       byte-superset question. ⚠️ SYNTHETIC BY NECESSITY and stated as such — the three `.superseded`
       markers that exist today name keepers under roots a walk of any one `--src` does not reach, so no
       fold ever forms their pair (measured 2026-10-28; block ⑪ and `--check-markers` are what reads them).
       These assertions pin the DECISION TABLE and not any real pair.
       Block ⑨ pins what the fold says about markers shaped like those three. */
    const pair = () => [
      { name: 'Polar_VeritySense_x_20260815221142_PPG.txt', full: 'nas/Polar_VeritySense_x_20260815221142_PPG.txt', bytes: 100 },
      { name: 'Polar_VeritySense_x_20260815221142_PPG.txt', full: 'rig/Polar_VeritySense_x_20260815221142_PPG.txt', bytes: 300 }
    ];
    const marker = (kept, reason, date = '2026-10-04') => `date: ${date}\nkept: ${kept}\nreason: ${reason}\n`;
    const onSmall = (text) => (path) => (path === 'nas/Polar_VeritySense_x_20260815221142_PPG.txt.superseded' ? text : null);
    // ① resolved: marker names THIS keeper, and the small copy is a byte prefix of it
    const okRes = dedupeStream(pair(), {
      readMarker: onSmall(marker('rig/Polar_VeritySense_x_20260815221142_PPG.txt', 'mid-write NAS snapshot')),
      isPrefixOf: () => true
    });
    eq('a marker that names the keeper and verifies FOLDS the keeper', JSON.stringify([okRes.conflicts.length, okRes.kept.length, okRes.kept[0].bytes]), '[0,1,300]');
    eq(
      '…and EXCLUDES the other with the marker’s own reason and its keeper',
      JSON.stringify([okRes.excluded.length, okRes.excluded[0].reason, okRes.excluded[0].path]),
      JSON.stringify([1, 'mid-write NAS snapshot (marker dated 2026-10-04)', 'nas/Polar_VeritySense_x_20260815221142_PPG.txt'])
    );
    eq('…and an excluded file is NOT counted as a de-duplicated copy (different claims)', okRes.dropped.length, 0);
    // ② UNKNOWN: the small copy is not a prefix — two different recordings, not a snapshot
    const notPref = dedupeStream(pair(), {
      readMarker: onSmall(marker('rig/Polar_VeritySense_x_20260815221142_PPG.txt', 'mid-write NAS snapshot')),
      isPrefixOf: () => false
    });
    eq('a marker whose keeper is NOT a byte-superset refuses, and does not fold', JSON.stringify([notPref.conflicts.length, notPref.excluded.length]), '[1,0]');
    eq('…naming the superset failure, not the sizes', /NOT a prefix/.test(notPref.conflicts[0].markerUnknown || ''), true);
    // ③ UNKNOWN: the marker names a third file — a claim about something else
    const other = dedupeStream(pair(), { readMarker: onSmall(marker('rig/SOMETHING_ELSE_PPG.txt', 'x')), isPrefixOf: () => true });
    eq('a marker naming a file that is not the other copy is UNKNOWN, never a fold', JSON.stringify([other.conflicts.length, other.excluded.length]), '[1,0]');
    eq('…and says which file it named', /SOMETHING_ELSE_PPG/.test(other.conflicts[0].markerUnknown || ''), true);
    // ④ a marker missing its reason explains nothing, so it may not exclude anything
    const noWhy = dedupeStream(pair(), { readMarker: onSmall('date: 2026-10-04\nkept: rig/Polar_VeritySense_x_20260815221142_PPG.txt\n'), isPrefixOf: () => true });
    eq('a marker with no `reason` is UNUSABLE — an exclusion must carry its why', JSON.stringify([noWhy.conflicts.length, /no reason/.test(noWhy.conflicts[0].markerUnknown || '')]), '[1,true]');
    const noKept = dedupeStream(pair(), { readMarker: onSmall('date: 2026-10-04\nreason: x\n'), isPrefixOf: () => true });
    eq('…and one with no `kept` names nothing it could resolve', /no kept file/.test(noKept.conflicts[0].markerUnknown || ''), true);
    // ⑤ an UNREADABLE marker is not an ABSENT one (§∅)
    const boom = dedupeStream(pair(), {
      readMarker: () => {
        const e = new Error('EACCES: permission denied');
        throw e;
      },
      isPrefixOf: () => true
    });
    eq('a marker that exists and cannot be read is UNKNOWN, not absent', /could not be read/.test(boom.conflicts[0].markerUnknown || ''), true);
    // ⑥ NO marker at all: the refusal is exactly what it was, with nothing added
    const bare = dedupeStream(pair(), { readMarker: () => null, isPrefixOf: () => true });
    eq('ANTI-VACUITY · with NO marker the refusal stands and carries no UNKNOWN', JSON.stringify([bare.conflicts.length, bare.conflicts[0].markerUnknown]), '[1,null]');
    // ⑦ the marker is consulted on the SMALLER copy only — one beside the longer file resolves nothing
    const onBig = dedupeStream(pair(), {
      readMarker: (path) => (path === 'rig/Polar_VeritySense_x_20260815221142_PPG.txt.superseded' ? marker('nas/Polar_VeritySense_x_20260815221142_PPG.txt', 'wrong way round') : null),
      isPrefixOf: () => true
    });
    eq('a marker beside the LONGER copy is not consulted — it would claim a file was superseded by its own prefix', JSON.stringify([onBig.conflicts.length, onBig.excluded.length]), '[1,0]');
    // ⑧ A marker that RECORDED its target is held to it: a re-pointed link or a different size is UNKNOWN
    //    and named, never a fold; a marker with no target (every one written before 2026-10-05) is unchanged.
    const KEEP = 'rig/Polar_VeritySense_x_20260815221142_PPG.txt';
    const withTarget = (extra) => marker(KEEP, 'mid-write NAS snapshot') + extra;
    const tgt = (extra, resolvePath) => dedupeStream(pair(), { readMarker: onSmall(withTarget(extra)), isPrefixOf: () => true, resolvePath });
    const same = tgt('target: /mnt/nas/x_PPG.txt\nbytes: 100\n', () => '/mnt/nas/x_PPG.txt');
    eq('a marker whose recorded target and size still hold FOLDS exactly as before', JSON.stringify([same.conflicts.length, same.excluded.length]), '[0,1]');
    const moved = tgt('target: /mnt/nas/x_PPG.txt\n', () => '/mnt/nas/other_PPG.txt');
    eq(
      'a re-pointed link is UNKNOWN, names both paths, and does not fold',
      JSON.stringify([moved.conflicts.length, moved.excluded.length, /x_PPG\.txt.*other_PPG\.txt/.test(moved.conflicts[0].markerUnknown || '')]),
      '[1,0,true]'
    );
    const resized = tgt('bytes: 99\n');
    eq(
      'a different size than the marker recorded is UNKNOWN and names both sizes',
      JSON.stringify([resized.conflicts.length, resized.excluded.length, /99 B.*100 B/.test(resized.conflicts[0].markerUnknown || '')]),
      '[1,0,true]'
    );
    const junkSize = tgt('bytes: lots\n');
    eq('a `bytes` that is not a number is UNKNOWN, not silently ignored', JSON.stringify([junkSize.conflicts.length, junkSize.excluded.length]), '[1,0]');
    const gone = tgt('target: /mnt/nas/x_PPG.txt\n', () => {
      throw new Error('ENOENT: no such file');
    });
    eq('a recorded target that cannot be resolved now is UNKNOWN, not absent', /cannot be resolved now/.test(gone.conflicts[0].markerUnknown || ''), true);
    eq(
      '…and a marker with NO recorded target never consults the resolver (legacy markers unchanged)',
      (() => {
        const t = dedupeStream(pair(), {
          readMarker: onSmall(marker(KEEP, 'legacy')),
          isPrefixOf: () => true,
          resolvePath: () => {
            throw new Error('must not be called');
          }
        });
        return JSON.stringify([t.conflicts.length, t.excluded.length]);
      })(),
      '[0,1]'
    );
    // THE DEFAULT RESOLVER IS THE REAL realpath: this very file stands in for the small copy.
    const here = fileURLToPath(import.meta.url);
    const realPair = () => [
      { name: 'x_PPG.txt', full: here, bytes: 100 },
      { name: 'x_PPG.txt', full: 'rig/x_PPG.txt', bytes: 300 }
    ];
    const realMarker = (t) => `date: 2026-10-05\nkept: rig/x_PPG.txt\nreason: snapshot\ntarget: ${t}\n`;
    const realOk = dedupeStream(realPair(), { readMarker: () => realMarker(realpathSync(here)), isPrefixOf: () => true });
    eq('with no injected resolver the marker’s target is checked against the real realpath — a match folds', realOk.excluded.length, 1);
    const realBad = dedupeStream(realPair(), { readMarker: () => realMarker('/somewhere/else'), isPrefixOf: () => true });
    eq('…and a real mismatch is UNKNOWN', JSON.stringify([realBad.excluded.length, /now resolves to/.test(realBad.conflicts[0].markerUnknown || '')]), '[0,true]');

    /* ⑨ THE KEYING CENSUS — both keying fields are OPTIONAL, so a fold must say whether they bound.
       A marker carrying neither resolves on its basename alone, and today every marker in existence is
       that marker. These legs pin the sentence such an exclusion prints: the fold stands, and the check
       that examined nothing is NAMED rather than left to silence (§∅). */
    const keyedBoth = tgt('target: /mnt/nas/x_PPG.txt\nbytes: 100\n', () => '/mnt/nas/x_PPG.txt');
    eq('an exclusion records WHICH keying fields its marker offered', JSON.stringify(keyedBoth.excluded[0].keyed), '["target","bytes"]');
    eq('…and the fold says it was checked against both', markerKeyedPhrase(keyedBoth.excluded[0].keyed), "checked against the marker's recorded target and size");
    const legacy = dedupeStream(pair(), { readMarker: onSmall(marker(KEEP, 'legacy')), isPrefixOf: () => true });
    eq('a marker carrying NO keying field still folds, and records that', JSON.stringify([legacy.excluded.length, legacy.excluded[0].keyed]), '[1,[]]');
    eq('…and the fold NAMES the check that examined nothing, never a silent pass', /^UNKEYED: the marker records no keying field/.test(markerKeyedPhrase(legacy.excluded[0].keyed)), true);
    const sizeOnly = tgt('bytes: 100\n');
    eq('a marker carrying only `bytes` is keyed by SIZE alone, and says so', markerKeyedPhrase(sizeOnly.excluded[0].keyed), "checked against the marker's recorded size");
    const census = markerKeying([...keyedBoth.excluded, ...legacy.excluded]);
    eq(
      'the census counts keyed against unkeyed and NAMES every unkeyed path',
      JSON.stringify([census.total, census.keyed, census.unkeyed, census.unkeyedPaths]),
      JSON.stringify([2, 1, 1, ['nas/Polar_VeritySense_x_20260815221142_PPG.txt']])
    );
    eq('…and its line carries both counts', markerKeyingLine(census), 'keying: 1 of 2 exclusion(s) checked against at least one recorded field · 1 UNKEYED (named below)');
    eq('ANTI-VACUITY · a run that excluded nothing reports UNMEASURED, never `0 of 0`', markerKeyingLine(markerKeying([])), 'keying: UNMEASURED — this run excluded no file by a marker');
    eq('a REFUSED night records the keying of the marker that did not hold', JSON.stringify(resized.conflicts[0].markerKeyed), '["bytes"]');
    eq('…and carries NO keying when no marker was offered at all', bare.conflicts[0].markerKeyed, null);
    const printed = markerExclusionLines([
      { key: '2026-08-15', excluded: [...legacy.excluded, ...keyedBoth.excluded] },
      { key: '2026-08-16', excluded: [] }
    ]);
    eq('the printed block carries one entry per exclusion and skips a night with none', printed.length, 2);
    eq(
      '…the UNKEYED entry names the path, the keeper and the check that examined nothing',
      printed[0],
      '    2026-08-15: nas/Polar_VeritySense_x_20260815221142_PPG.txt (100 B) — legacy (marker dated 2026-10-04)\n      keeper: rig/Polar_VeritySense_x_20260815221142_PPG.txt\n      UNKEYED: the marker records no keying field, so no keying check examined anything — a re-pointed link, a replaced copy or a re-synced keeper would fold here unnoticed'
    );
    eq('…and the keyed entry says what it was held to', /checked against the marker's recorded target and size$/.test(printed[1]), true);
    /* ⑩ THE KEEPER SIDE — the two fields every marker in existence DOES carry. The three written on
       2026-10-05 record `kept_bytes` and `kept_sha256_first_1mib`, and neither `target` nor `bytes`, so a
       resolver reading only the latter pair holds today's markers to nothing at all. The old key class
       `[A-Za-z_]+` could not even match a key with digits in it, so the hash line never reached `kv`. */
    const keptMark = (extra) => marker(KEEP, 'mid-write NAS snapshot') + extra;
    const kp = (extra, hashFirstMib) => dedupeStream(pair(), { readMarker: onSmall(keptMark(extra)), isPrefixOf: () => true, hashFirstMib });
    eq('a key with DIGITS in it parses — the old class dropped `kept_sha256_first_1mib` whole', parseMarker(keptMark('kept_sha256_first_1mib: abc\n')).keptHash, 'abc');
    const keptOk = kp('kept_bytes: 300\n');
    eq('a marker whose recorded KEEPER size still holds folds, and records the field', JSON.stringify([keptOk.excluded.length, keptOk.excluded[0].keyed]), '[1,["keptBytes"]]');
    const keptBad = kp('kept_bytes: 299\n');
    eq(
      'a keeper that is not the size the marker recorded is UNKNOWN, and names both sizes',
      JSON.stringify([keptBad.excluded.length, /299 B.*300 B/.test(keptBad.conflicts[0].markerUnknown || '')]),
      '[0,true]'
    );
    eq('a `kept_bytes` that is not a number is UNKNOWN, not silently ignored', kp('kept_bytes: lots\n').excluded.length, 0);
    const hashOk = kp('kept_sha256_first_1mib: DEADBEEF\n', () => 'deadbeef');
    eq('a recorded first-MiB hash that still matches folds, case-insensitively', JSON.stringify([hashOk.excluded.length, hashOk.excluded[0].keyed]), '[1,["keptHash"]]');
    const hashBad = kp('kept_sha256_first_1mib: deadbeef\n', () => 'feedface');
    eq('a REPLACED keeper is UNKNOWN, and names both hashes', JSON.stringify([hashBad.excluded.length, /deadbeef.*feedface/.test(hashBad.conflicts[0].markerUnknown || '')]), '[0,true]');
    eq(
      'a keeper that cannot be hashed is UNKNOWN, not absent',
      /could not be hashed/.test(
        kp('kept_sha256_first_1mib: x\n', () => {
          throw new Error('EACCES: permission denied');
        }).conflicts[0].markerUnknown || ''
      ),
      true
    );
    eq(
      '…and a marker with NO recorded hash never hashes anything',
      kp('kept_bytes: 300\n', () => {
        throw new Error('must not be called');
      }).excluded.length,
      1
    );
    const realShape = kp('kept_bytes: 300\nkept_sha256_first_1mib: ABC\n', () => 'abc');
    eq(
      'the shape the three real markers carry is KEYED, and the fold says to what',
      markerKeyedPhrase(realShape.excluded[0].keyed),
      "checked against the marker's recorded keeper's size and keeper's first-MiB hash"
    );
    eq('…so such an exclusion is not counted UNKEYED', JSON.stringify(markerKeying(realShape.excluded)), '{"total":1,"keyed":1,"unkeyed":0,"unkeyedPaths":[]}');
    // THE DEFAULT HASHER reads the first MiB at offset 0 of the REAL file — pinned against the file in hand.
    eq(
      'the default first-MiB hasher is SHA-256 over the first MiB, read at offset 0',
      defaultHashFirstMib(here),
      createHash('sha256')
        .update(readFileSync(here).subarray(0, 1 << 20))
        .digest('hex')
    );

    {
      /* ⑪ THE PROBE THAT ACTUALLY READS A MARKER — `--check-markers`. The row this answers said the
         first batch run would settle the keeper-side checks; it cannot, because a fold reads a marker
         only where a walk found two copies of one basename, and no marker that exists has a twin under
         its own root. These legs pin the probe's decision table, its population arithmetic and the
         sentences it prints. Every read is injected: no corpus, no filesystem. */
      const MK = '/root/2026-08-15/Polar_VeritySense_x_20260815221142_PPG.txt.superseded';
      const KEEPER_P = '/keep/Polar_VeritySense_x_20260815221142_PPG.txt';
      const realMarker = 'date: 2026-10-05\nkept: ' + KEEPER_P + '\nreason: mid-write NAS snapshot\nkept_bytes: 300\nkept_sha256_first_1mib: ABC\n';
      const probe = (text, over = {}) =>
        markerProbeOne(MK, {
          readMarker: () => text,
          sizeOf: (p) => (p === KEEPER_P ? 300 : 100),
          isPrefixOf: () => true,
          hashFirstMib: () => 'abc',
          ...over
        });
      const r11 = probe(realMarker);
      eq('probe · the shape the real markers carry RESOLVES against the keeper they name', r11.outcome, 'RESOLVED');
      eq('…and the keeper-side fields are what it was keyed to', JSON.stringify(r11.keyed), '["keptBytes","keptHash"]');
      eq('…with the keeper read from the marker, not from a walked pair', r11.keeper + '|' + r11.keeperBytes, KEEPER_P + '|300');
      // THE TWO KEEPER-SIDE CHECKS BIND — the point of the probe. Each refuses on its own.
      eq(
        'probe · a keeper of the wrong SIZE is UNKNOWN, named',
        JSON.stringify([
          probe(realMarker.replace('kept_bytes: 300', 'kept_bytes: 301')).outcome,
          /records a keeper of 301 B/.test(probe(realMarker.replace('kept_bytes: 300', 'kept_bytes: 301')).detail || '')
        ]),
        '["UNKNOWN",true]'
      );
      eq(
        'probe · a keeper whose first MiB hashes differently is UNKNOWN, named',
        JSON.stringify([probe(realMarker.replace('1mib: ABC', '1mib: DEF')).outcome, /was replaced or re-synced/.test(probe(realMarker.replace('1mib: ABC', '1mib: DEF')).detail || '')]),
        '["UNKNOWN",true]'
      );
      /* THE VOCABULARY SPLIT, SYNTHETIC: this fixture spells its reason `why` and its keeper `by`. The
         parser reads neither, so the marker is UNUSABLE — and the report must name the words it used, or a
         reader sees "no reason" beside a file whose reason is right there in another spelling. ⚠️ No real
         marker spells it this way: censused 2026-11-02 over every root a reader can reach, the three
         written on 2026-10-05 all spell `kept` and `reason`, and the capture box holds none over 110 night
         directories. The key list below is this fixture's, so a report quoting it is quoting the suite. */
      const spelt = probe('superseded: true\nby: ' + KEEPER_P + '\nwhy: mid-write NAS snapshot\nkept: ' + KEEPER_P + '\n');
      eq('probe · a marker spelling its reason `why` is UNUSABLE, not resolved', spelt.outcome, 'UNUSABLE');
      eq('…and the report names the keys it DID carry, so the spelling is visible', JSON.stringify(spelt.keys), '["by","kept","superseded","why"]');
      eq('…and nothing was keyed, because nothing parsed', spelt.keyed, null);
      // AN ABSENT KEEPER IS AN EXCLUSION — the check examined nothing and must not read as a pass (§∅).
      const gone = probe(realMarker, {
        sizeOf: (p) => {
          if (p === KEEPER_P) throw new Error('ENOENT: no such file or directory');
          return 100;
        }
      });
      eq('probe · a keeper this box cannot reach is KEEPER-ABSENT', gone.outcome, 'KEEPER-ABSENT');
      eq('…and says the keeper-side checks bound on nothing', /bind on nothing/.test(gone.detail || ''), true);
      /* ── THE RECORDED KEEPER LEG, the only branch a probe run off the capture box ever takes ─────────
         Measured 2026-11-02: all three real markers name a keeper under that box's own root, so the
         keeper is unreadable everywhere else. The marker records its size and its first-MiB hash, and a
         prefix shares its first MiB — so a disagreement REFUTES the claim with no keeper read, while
         agreement leaves the marker excluded. These legs pin both directions and the sentences. */
      const MIB = 1 << 20;
      const absentKeeper = (smallBytes, hash) => ({
        sizeOf: (pth) => {
          if (pth === KEEPER_P) throw new Error('ENOENT: no such file or directory');
          return smallBytes;
        },
        hashFirstMib: () => hash
      });
      eq(
        'probe · the recorded hash covers more bytes than the sibling holds, so that leg examined nothing',
        JSON.stringify([gone.recordedOutcome, /under the one MiB the recorded hash covers/.test(gone.recordedDetail || '')]),
        '["unbound",true]'
      );
      const tooBig = probe(realMarker.replace('kept_bytes: 300', 'kept_bytes: 50'), absentKeeper(100, 'abc'));
      eq('probe · a sibling LONGER than the recorded keeper is REFUTED-RECORDED, with no keeper read', tooBig.outcome, 'REFUTED-RECORDED');
      eq('…and the sentence carries both numbers', /records a keeper of 50 B and the copy it sits beside is 100 B/.test(tooBig.detail || ''), true);
      const hashOff = probe(realMarker.replace('kept_bytes: 300', 'kept_bytes: 2097152'), absentKeeper(MIB, 'def'));
      eq('probe · a sibling whose first MiB disagrees with the recorded keeper hash is REFUTED-RECORDED', hashOff.outcome, 'REFUTED-RECORDED');
      eq('…because a prefix shares its first MiB', /a prefix shares its first MiB/.test(hashOff.detail || ''), true);
      const consistent = probe(realMarker.replace('kept_bytes: 300', 'kept_bytes: 2097152'), absentKeeper(MIB, 'abc'));
      eq(
        'probe · a sibling the recorded fields agree with stays an EXCLUSION — the keeper is still unread',
        JSON.stringify([consistent.outcome, consistent.recordedOutcome]),
        '["KEEPER-ABSENT","consistent"]'
      );
      eq('…and the sentence on the leg itself refuses to call that a resolution', /never a resolution/.test(consistent.recordedDetail || ''), true);
      eq(
        '…while the outcome sentence names the leg and does NOT repeat it',
        JSON.stringify([/recorded keeper fields read consistent/.test(consistent.detail || ''), /never a resolution/.test(consistent.detail || '')]),
        '[true,false]'
      );
      eq('…and it names the fields it bound on', JSON.stringify(consistent.recordedKeys), '["keptBytes","keptHash"]');
      const nanSize = probe(realMarker.replace('kept_bytes: 300', 'kept_bytes: later'), absentKeeper(MIB, 'abc'));
      eq('probe · a recorded keeper size that is not a number refutes nothing', JSON.stringify([nanSize.outcome, nanSize.recordedOutcome]), '["KEEPER-ABSENT","unbound"]');
      eq('…and says which field went unread', /is not a number/.test(nanSize.recordedDetail || ''), true);
      const bare = probe('date: 2026-10-05\nkept: ' + KEEPER_P + '\nreason: mid-write NAS snapshot\n', absentKeeper(MIB, 'abc'));
      eq(
        'probe · a marker recording no keeper field leaves that keeper wholly unexamined',
        JSON.stringify([bare.outcome, bare.recordedOutcome, bare.recordedKeys.length]),
        '["KEEPER-ABSENT","unbound",0]'
      );
      eq(
        'probe · an unreadable marker is not an absent one',
        probe(null, {
          readMarker: () => {
            throw new Error('EACCES: permission denied');
          }
        }).outcome,
        'MARKER-UNREADABLE'
      );
      eq('probe · a marker the walk named and the read did not find is MARKER-VANISHED', probe(null).outcome, 'MARKER-VANISHED');
      // ── the population arithmetic, pure over the records
      const POP = (rs) => markerProbePopulation(rs);
      eq('probe · NO marker is NOT_RUN — it examined nothing, and reports no number', JSON.stringify([POP([]).status, POP([]).checked, POP([]).eligible]), '["NOT_RUN",0,0]');
      eq('probe · every marker excluded is NOT_APPLICABLE, never PASS', POP([gone, gone]).status, 'NOT_APPLICABLE');
      eq('…and checked + excluded = eligible', JSON.stringify([POP([gone, gone]).checked, POP([gone, gone]).excluded, POP([gone, gone]).eligible]), '[0,2,2]');
      eq('probe · one resolved marker and nothing else is PASS', POP([r11]).status, 'PASS');
      eq(
        'probe · a mix of one unresolved and one excluded is SHORTFALL over the CHECKED one',
        JSON.stringify([POP([spelt, gone]).status, POP([spelt, gone]).checked, POP([spelt, gone]).excluded]),
        '["SHORTFALL",1,1]'
      );
      eq('…and the reason counts the checked population, not the found one', /0 of 1 checked marker/.test(POP([spelt, gone]).reason || ''), true);
      eq('probe · keeperSideChecksRun counts only a marker a keeper field actually bound on', JSON.stringify([POP([r11]).keeperSideChecksRun, POP([spelt, gone]).keeperSideChecksRun]), '[1,0]');
      // THE RECORDED LEG'S OWN POPULATION — it can refute without the keeper and never resolve.
      eq(
        'probe · a marker refuted by its own recorded fields is CHECKED and unresolved',
        JSON.stringify([POP([hashOff]).status, POP([hashOff]).checked, POP([hashOff]).excluded]),
        '["SHORTFALL",1,0]'
      );
      eq(
        'probe · a consistent recorded reading is counted and is still not a resolution',
        JSON.stringify([POP([consistent]).status, POP([consistent]).recordedBound, POP([consistent]).recordedConsistent, POP([consistent]).resolved]),
        '["NOT_APPLICABLE",1,1,0]'
      );
      eq('…and the NOT_APPLICABLE reason reports what the recorded leg DID examine', /recorded keeper fields bound on 1 of 1 and refuted none/.test(POP([consistent]).reason || ''), true);
      eq('…while a root whose markers record nothing says that instead', /nothing about a keeper was examined/.test(POP([bare]).reason || ''), true);
      eq(
        'probe verdict · a recorded refutation validates and carries the split',
        JSON.stringify([val(markerProbeVerdict([hashOff], '/root')), markerProbeVerdict([hashOff], '/root').result.recordedRefuted]),
        '[true,1]'
      );
      // ── the verdict object, validated against verdict.js for every status this probe can emit
      eq('probe verdict · PASS validates', val(markerProbeVerdict([r11], '/root')), true);
      eq('probe verdict · SHORTFALL validates and carries its reason', val(markerProbeVerdict([spelt, gone], '/root')) === true && markerProbeVerdict([spelt, gone], '/root').reason !== null, true);
      eq('probe verdict · NOT_APPLICABLE reports no result', JSON.stringify([val(markerProbeVerdict([gone], '/root')), markerProbeVerdict([gone], '/root').result]), '[true,null]');
      eq('probe verdict · NOT_RUN over no marker reports no result', JSON.stringify([val(markerProbeVerdict([], '/root')), markerProbeVerdict([], '/root').result]), '[true,null]');
      eq(
        'probe verdict · the criterion is pre-stated, not read off the markers',
        JSON.stringify(markerProbeVerdict([r11], '/root').criterion),
        '{"name":"unresolved_markers","threshold":0,"unit":"markers","direction":"lte"}'
      );
      // ── the walk, and the structural fact it alone can see
      const WALK = (names) =>
        markerProbeAll('/root', { listAll: () => names, readMarker: () => realMarker, sizeOf: (p) => (p === KEEPER_P ? 300 : 100), isPrefixOf: () => true, hashFirstMib: () => 'abc' });
      const lone = WALK(['2026-08-15/Polar_VeritySense_x_20260815221142_PPG.txt', '2026-08-15/Polar_VeritySense_x_20260815221142_PPG.txt.superseded']);
      eq('walk · one marker is found, and the marker itself is not counted as a copy', JSON.stringify([lone.length, lone[0].sameBasenameCopies]), '[1,1]');
      eq(
        '…and the report says a lone copy forms no pair, so no fold reaches this marker',
        /a fold forms a pair at two or more, so no walk reaches this marker/.test(markerProbeLines(lone).join('\n')),
        true
      );
      const twinned = WALK(['a/Polar_VeritySense_x_20260815221142_PPG.txt', 'b/Polar_VeritySense_x_20260815221142_PPG.txt', 'a/Polar_VeritySense_x_20260815221142_PPG.txt.superseded']);
      eq('walk · two copies of the basename DO form the ambiguity the marker answers', twinned[0].sameBasenameCopies, 2);
      eq('…and the report says so', /so a walk forms the ambiguity this marker answers/.test(markerProbeLines(twinned).join('\n')), true);
      eq('walk · a root with no marker returns nothing to probe', WALK(['a/x.txt']).length, 0);
      eq('probe lines · a RESOLVED marker names its keeper and what it was keyed to', /keeper named: \/keep\/.*\(300 B\)/.test(markerProbeLines([r11]).join('\n')), true);
      eq('probe lines · an UNUSABLE marker lists the keys it carried', /keys recorded: by, kept, superseded, why/.test(markerProbeLines([spelt]).join('\n')), true);
      eq('probe lines · the recorded leg is printed with its own verdict word', /recorded keeper leg: consistent — /.test(markerProbeLines([consistent]).join('\n')), true);
    }

    const distinct = dedupeStream([
      { name: 'Polar_H10_x_20260717213258_ECG.txt', full: 'a/Polar_H10_x_20260717213258_ECG.txt', bytes: 25 },
      { name: 'Polar_H10_x_20260717222753_ECG.txt', full: 'a/Polar_H10_x_20260717222753_ECG.txt', bytes: 1 }
    ]);
    eq('two DIFFERENT recordings of one night are both kept', JSON.stringify([distinct.kept.length, distinct.dropped.length, distinct.conflicts.length]), '[2,0,0]');
    eq('a single file is returned unchanged', dedupeStream([{ name: 'x.txt', full: 'a/x.txt', bytes: 1 }]).kept.length, 1);
    const na = nightVerdict('2026-01-03', 'NOT_APPLICABLE', { offered: 2, judged: 0, reason: 'not a trio night — no O2Ring anchor' });
    eq('NOT_APPLICABLE night: checked 0, result null, reason present', val(na) === true && na.population.checked === 0 && na.result === null, true);
    // …AND THE SHAPE THE REAL CALL SITE USED TO PASS IS REFUSED. It handed a `result` with the legs in
    // it, which the validator forbids for NOT_APPLICABLE, so every non-trio night threw — while the
    // assertion above passed, because it used a shape the caller never did.
    let naThrew = null;
    try {
      nightVerdict('2026-01-05', 'NOT_APPLICABLE', { offered: 2, judged: 0, result: { legs: ['ECG'] }, reason: 'not a trio night' });
    } catch (e) {
      naThrew = e.message;
    }
    eq('a NOT_APPLICABLE night carrying a result is REFUSED (the crash this tool shipped with)', /result: null/.test(naThrew || ''), true);
    let threw = null;
    try {
      nightVerdict('2026-01-04', 'PASS', { offered: 8, judged: 5, result: {} }); // no evidence
    } catch (e) {
      threw = e.message;
    }
    eq('PASS with no evidence is REFUSED by the builder (a claim with nothing to open)', /empty evidence/.test(threw), true);
    const run = runVerdict(nightVerdicts.slice(before, before + 3), { dry: false });
    eq('run: one rejected among judged ⇒ SHORTFALL, population = nights', run.status + ':' + JSON.stringify(run.population), 'SHORTFALL:{"checked":2,"eligible":3,"excluded":1}');
    eq('…valid', val(run), true);
    eq('…result counts folded/rejected/notTrio', JSON.stringify([run.result.folded, run.result.rejected, run.result.notTrio]), '[1,1,1]');
    const runNa = runVerdict([na], { dry: false });
    eq('run over nights the gate never judged ⇒ NOT_APPLICABLE, never PASS over checked 0', runNa.status + ':' + runNa.population.checked, 'NOT_APPLICABLE:0');
    const runNone = runVerdict([], { dry: false });
    eq('run over zero nights ⇒ NOT_RUN with result null', runNone.status + ':' + runNone.result, 'NOT_RUN:null');
    eq('…valid', val(runNone), true);
    const allPass = runVerdict([pass], { dry: false });
    eq('run with every judged night folded ⇒ PASS, reason null', allPass.status + ':' + allPass.reason, 'PASS:null');

    /* ZERO-BYTE INPUTS (∅). The run used to drop an empty file as `non-concurrent`, which is the
       reason of a real recording outside the anchor, so the absence travelled under a borrowed name. */
    const peIn = [
      { bytes: 0, full: '/a_PPG.txt' },
      { bytes: 310, full: '/b_PPG.txt' },
      { bytes: 0, full: '/c_PPG.txt' }
    ];
    const pe = partitionEmpty(peIn);
    eq('an empty record leaves the stream list and a sized one stays', JSON.stringify([pe.kept.length, pe.empty.length]), '[1,2]');
    eq('…and the kept record is the one that holds bytes', pe.kept[0].full, '/b_PPG.txt');
    eq('a size that is not a number STAYS — dedupeStream names that case, a guess here would hide it', partitionEmpty([{ bytes: NaN, full: '/x' }]).empty.length, 0);
    eq('an already-sized list is returned untouched', JSON.stringify(partitionEmpty([{ bytes: 1 }]).empty), '[]');
    eq('no empty input summarises to null, never to a 0 nobody measured (∅)', emptySummary([]), null);
    const es = emptySummary([
      { night: '2026-11-15', role: 'ppg' },
      { night: '2026-11-15', role: 'ppg' },
      { night: '2026-11-16', role: 'acc_ver' }
    ]);
    eq('the summary counts files, nights and roles', JSON.stringify([es.files, es.nights, es.byRole.ppg, es.byRole.acc_ver]), '[3,2,2,1]');
    eq('the per-night line names the ROLE and the count, never a filename', emptyRoleLine([{ role: 'ppg' }, { role: 'acc_ver' }, { role: 'ppg' }]), 'ppg x2, acc_ver x1');
    eq('…and equal counts order by role name, so the line is deterministic', emptyRoleLine([{ role: 'ppg' }, { role: 'acc_ver' }]), 'acc_ver x1, ppg x1');
    const runEmpty = runVerdict(nightVerdicts.slice(before, before + 3), { dry: false, empty: { files: 6, nights: 2, byRole: { ppg: 6 } } });
    eq('the run verdict carries the empty count under its own key', JSON.stringify(runEmpty.result.emptyInputs), '{"files":6,"nights":2,"byRole":{"ppg":6}}');
    eq('…and it stays valid under verdict.js', val(runEmpty), true);
    eq('a run over no empty input carries null there, not a 0', JSON.stringify(runVerdict([pass], { dry: false, empty: null }).result.emptyInputs), 'null');
    const naEmpty = runVerdict([na], { dry: false, empty: { files: 4, nights: 1, byRole: { ppg: 4 } } });
    eq('a NOT_APPLICABLE run has no result, so the count rides the reason', /4 input file\(s\) across 1 night\(s\) held zero bytes/.test(naEmpty.reason), true);
    eq('…and that run is still valid', val(naEmpty), true);

    /* WHO WRITES THE FILE. A child is this script over one night, so before 2026-10-13 every child
       rewrote the shared run verdict and the last one to exit won — `106 folded` on screen,
       `checked: 1` on disk (residue `2026-10-12-trio-batch-verdicts-keeps-one-night-of-the-run`). */
    eq('the parent writes the run verdict', mayWriteVerdicts({ child: false, dry: false }), true);
    eq('a CHILD never writes it — it owns one night and cannot describe a run', mayWriteVerdicts({ child: true, dry: false }), false);
    eq('a dry run computes it and writes nothing', mayWriteVerdicts({ child: false, dry: true }), false);
    eq('…and a dry CHILD writes nothing either', mayWriteVerdicts({ child: true, dry: true }), false);

    /* THE CONSOLE LINE over a run that judged nothing. `result` is null for NOT_RUN and
       NOT_APPLICABLE, and the line used to read `run.result.folded` unguarded. */
    eq('the line quotes the three counts when the run judged nights', gateVerdictLine(run, 'OUT/f.json'), 'gate verdict  : SHORTFALL — 1 admitted · 1 rejected · 1 not trio → OUT/f.json');
    eq('…and over ZERO nights it reports the absence instead of crashing', /^gate verdict  : NOT_RUN — no night was judged \(.+\) → OUT\/f\.json$/.test(gateVerdictLine(runNone, 'OUT/f.json')), true);
    eq('…and invents no count there (§∅: a 0 nobody measured)', /admitted/.test(gateVerdictLine(runNone, 'OUT/f.json')), false);
    eq('…same for a run that judged none of the nights it was offered', gateVerdictLine(runNa, 'OUT/f.json').startsWith('gate verdict  : NOT_APPLICABLE — no night was judged ('), true);

    /* THE FOLD OUTCOME (residue 2026-10-20-three-accepted-trio-nights-lose-ecg-to-the-fs-merge-bound):
       an admitted night whose ECG merge was refused landed 2 of 3 exports, and the run still read PASS. */
    const fv = (rows) => foldVerdict(rows.map(([night, landed]) => ({ night, landed })));
    const oneShort = fv([['2026-01-01', 2]]);
    eq('the one measured case — one admitted night, ECG refused — is FAIL, not PASS', oneShort.status, 'FAIL');
    eq('…it validates, and the reason names the night and the count', val(oneShort) === true && /2026-01-01 \(2\/3\)/.test(oneShort.reason), true);
    eq(
      'some nights short, some complete ⇒ SHORTFALL',
      fv([
        ['2026-01-01', 3],
        ['2026-01-02', 2]
      ]).status,
      'SHORTFALL'
    );
    eq(
      '…population is every admitted night',
      JSON.stringify(
        fv([
          ['2026-01-01', 3],
          ['2026-01-02', 2]
        ]).population
      ),
      '{"checked":2,"eligible":2,"excluded":0}'
    );
    eq(
      'every admitted night landed all three ⇒ PASS',
      fv([
        ['2026-01-01', 3],
        ['2026-01-02', 3]
      ]).status,
      'PASS'
    );
    const none = fv([]);
    eq('the gate admitted nothing ⇒ NOT_RUN with no result (§∅)', val(none) === true && none.status === 'NOT_RUN' && none.result === null, true);
    eq('the fold line quotes the count beside the status', foldVerdictLine(oneShort).startsWith('fold verdict  : FAIL — 0 of 1 admitted night(s) landed all 3 node-exports · '), true);
    eq('…and over no admitted night it states the absence', foldVerdictLine(none), 'fold verdict  : NOT_RUN — the gate admitted no night, so no fold ran');
    nightVerdicts.length = before;
  }

  /* THE SESSION-MERGE RULE, imported from trio-anchor.mjs so a second tool shares it (residue
     2026-09-29-fold-session-merge-rule-is-module-local-to-trio-batch). Known answers on [t0, tEnd]. */
  const hr = 3600e3;
  ok(
    'merged measure of two 1 h sessions 2 h apart is 2 h, not the 3 h outer span',
    H(
      ivSpan(
        mergeIv([
          [at(0, 22), at(0, 23)],
          [at(1, 1), at(1, 2)]
        ])
      )
    ),
    2
  );
  ok(
    'touching sessions merge into one block',
    mergeIv([
      [0, hr],
      [hr, 2 * hr]
    ]).length,
    1
  );
  ok(
    'intersection is per block',
    H(
      ivSpan(
        ivIntersect(
          [
            [0, 2 * hr],
            [3 * hr, 5 * hr]
          ],
          [[hr, 4 * hr]]
        )
      )
    ),
    2
  );
  const cw = concurrentWith(
    [
      [hr, 2.5 * hr],
      [10 * hr, 11 * hr],
      [5 * hr, 6 * hr]
    ],
    [
      [0, 2 * hr],
      [3 * hr, 5 * hr]
    ],
    (r) => r
  );
  ok('concurrent set keeps only records with positive overlap (endpoint-only and daytime dropped)', cw.kept.length, 1);
  ok('…and its overlap is the merged kept set ∩ anchor', H(cw.overlapMs), 1);
  ok('no records is null, never a zero overlap', concurrentWith([], [[0, hr]], (r) => r) === null ? 1 : 0, 1);
  /* ── WHY A NIGHT CARRIES NO STAMP. Every branch, and the two §∅ branches first: a plan that is not
     an object is an UNMEASURED population, and the empty node set is a real measurement of a night
     whose three devices all recorded nothing. Reading the first as the second is how a tool reports a
     structural refusal over a night it never looked at. */
  const PN = (o) => JSON.stringify(plannedNodes(o));
  eq('a night with all three inputs plans all three nodes', PN({ ecg: [1], ppg: [1], oxy: [1] }), '["ECGDex","OxyDex","PpgDex"]');
  eq('no H10 file plans two nodes', PN({ ppg: [1], oxy: [1] }), '["OxyDex","PpgDex"]');
  eq('an empty input array is not an input', PN({ ecg: [], ppg: [1], oxy: [1] }), '["OxyDex","PpgDex"]');
  eq('a non-trio key feeds no trio node', PN({ oxy: [1], gyro: [1, 1] }), '["OxyDex"]');
  eq('a night with no input at all measures an empty set', PN({}), '[]');
  eq('a plan that is not an object is NULL, never an empty set', PN(null), 'null');
  eq('an array is not a plan either', PN([1, 2]), 'null');
  const UR = (planned, n, st) => unstampedReason(planned, n, st);
  const THREE = ['ECGDex', 'OxyDex', 'PpgDex'];
  eq('a complete stamped trio has no reason', UR(THREE, 3, 'ok'), null);
  eq('an unreadable stamp outranks every other cause', UR(THREE, 3, 'bad'), 'stamp-unreadable');
  eq('an unreadable stamp outranks a missing input too', UR(['OxyDex', 'PpgDex'], 2, 'bad'), 'stamp-unreadable');
  eq('two planned nodes is INPUT-ABSENT, which re-folding cannot cure', UR(['OxyDex', 'PpgDex'], 2, 'absent'), 'input-absent');
  eq('the structural case outranks the exports it also explains', UR(['OxyDex', 'PpgDex'], 0, 'absent'), 'input-absent');
  eq('three planned and two exported is a half-written night', UR(THREE, 2, 'absent'), 'exports-missing');
  eq('three exported with no stamp is the split-night case', UR(THREE, 3, 'absent'), 'stamp-absent');
  eq('a null plan is UNMEASURED, never a classification', UR(null, 3, 'ok'), 'unmeasured');
  eq('an unmeasured export count is UNMEASURED too', UR(THREE, null, 'ok'), 'unmeasured');
  eq('every reason it can return is in the printed vocabulary', UNSTAMPED_REASONS.includes(UR(['OxyDex'], 1, 'absent')), true);
  /* The night a stopped run never reached. Without its own reason it reads as `exports-missing`,
     under a tally line claiming re-folding cannot cure it — and re-folding is the whole resume. */
  eq('a night the run never reached is NOT-ATTEMPTED, not a half-written one', unstampedReason(THREE, 0, 'absent', false), 'not-attempted');
  eq('…and it outranks the input-absent shape it would otherwise borrow', unstampedReason(['OxyDex'], 0, 'absent', false), 'not-attempted');
  eq('…but an unreadable stamp on disk still outranks it', unstampedReason(THREE, 0, 'bad', false), 'stamp-unreadable');
  eq('an attempted night is classified exactly as before', unstampedReason(THREE, 2, 'absent', true), 'exports-missing');
  eq('∅ a caller that cannot know passes undefined, and undefined is not false', unstampedReason(THREE, 2, 'absent', undefined), 'exports-missing');
  eq('…nor is any other falsy value a measurement of "no"', unstampedReason(THREE, 2, 'absent', 0), 'exports-missing');
  eq('the new reason is in the printed vocabulary too', UNSTAMPED_REASONS.includes(unstampedReason(THREE, 0, 'absent', false)), true);
  /* The tally. An absent line is the claim that every planned night stamped, so a run with no
     unstamped night must print NOTHING rather than a zero. */
  eq('no unstamped night prints no tally', foldReasonTally([{ key: 'a', notOkReason: null }]), '');
  eq('an absent night list prints no tally', foldReasonTally(null), '');
  eq(
    'the tally counts per reason in the vocabulary order',
    foldReasonTally([{ notOkReason: 'exports-missing' }, { notOkReason: 'input-absent' }, { notOkReason: 'input-absent' }]).split(': ')[1],
    '2 input-absent · 1 exports-missing  (input-absent cannot be cured by re-folding)'
  );
  eq(
    'the tally order follows the precedence cascade: not-attempted ahead of what it outranks',
    foldReasonTally([{ notOkReason: 'exports-missing' }, { notOkReason: 'not-attempted' }, { notOkReason: 'input-absent' }]).split(': ')[1],
    '1 not-attempted · 1 input-absent · 1 exports-missing  (input-absent cannot be cured by re-folding)'
  );
  eq(
    'a tally of nothing but unreached nights drops the gloss, which is about input-absent',
    foldReasonTally([{ notOkReason: 'not-attempted' }, { notOkReason: 'not-attempted' }]).split(': ')[1],
    '2 not-attempted'
  );

  /* ── THE FILENAME STAMP OWNER — `parse14` / `parse8_6` delegate to `DexClock.fileStamp` ────────
     Residue 2026-10-27-five-filename-stamp-time-readers-slice-the-digits-without-an-owner. The pair
     to assert per site is BOTH halves: the name the tool always accepted still resolves to the SAME
     instant, and the impossible twin now refuses instead of rolling onto a real one. A one-sided
     assertion cannot tell a delegation from a deletion. The two layouts must agree, because five
     call sites above route through these two and `nightKeyOf` buckets the corpus plan off the
     result — a rolled instant mis-plans a night rather than refusing one name. */
  const T0 = Date.UTC(2026, 6, 25, 22, 50, 58);
  eq('stamp · the PSL split layout resolves', parse8_6('20260725', '225058'), T0);
  eq('stamp · the capture-host contiguous layout resolves to the SAME instant', parse14('20260725225058'), T0);
  eq('stamp · month 13 → null (a bare Date.UTC read 2027-02-01T22:50:58)', parse14('20261332225058'), null);
  eq('stamp · Feb 30 → null', parse8_6('20260230', '120000'), null);
  eq('stamp · hour 23 is ACCEPTED — kills a `h >= 23` guard', parse8_6('20260725', '230000'), Date.UTC(2026, 6, 25, 23, 0, 0));
  eq('stamp · hour 25 → null (a bare Date.UTC read the next day 02:00)', parse8_6('20260725', '250000'), null);
  eq('stamp · minute 59 is ACCEPTED — kills a `mi >= 59` guard', parse8_6('20260725', '225900'), Date.UTC(2026, 6, 25, 22, 59, 0));
  eq('stamp · minute 60 → null', parse8_6('20260725', '226000'), null);
  eq('stamp · second 60 → null', parse8_6('20260725', '225060'), null);
  eq('stamp · a 15-digit run → null (an unbounded read took its first fourteen digits)', parse14('202607252250581'), null);
  eq('stamp · an all-nines date → null (a bare Date.UTC read year 10007)', parse14('99999999225058'), null);
  eq('stamp · a year below the plausible window → null, so a serial cannot pass as a capture date', parse14('19890725225058'), null);
  eq('stamp · the night key a valid stamp buckets to is unchanged', nightKeyOf(T0), '2026-07-25');

  /* ── WHERE THE FOLD LEDGER LANDS ───────────────────────────────────────────────────────────────
     Residue 2026-10-27-the-fold-ledger-write-ignores-the-out-directory. Assert BOTH halves: the
     default still lands on the tracked fragment that `provenance/index.json` and the fold timer
     expect, and a redirected `--out` lands beside the output tree the record describes. One half
     alone cannot tell a redirect from a move. */
  const FLP = (out) => foldLedgerPathFor({ out, defaultOut: '/r/uploads/trio', root: '/r' });
  eq('ledger path · the default lands on the tracked provenance fragment', FLP('/r/uploads/trio'), `/r/provenance/${LEDGER_NAME}.json`);
  eq('ledger path · a redirected --out lands beside the output tree', FLP('/tmp/scratch-9f3'), `/tmp/scratch-9f3/${LEDGER_NAME}.json`);
  eq('ledger path · a redirect names nothing under provenance/, so a probe dirties no tracked path', FLP('/tmp/scratch-9f3').includes('/provenance/'), false);
  eq('ledger path · a SIBLING of the default is a redirect, not the default', FLP('/r/uploads/trio-probe'), `/r/uploads/trio-probe/${LEDGER_NAME}.json`);

  /* ── WHETHER THE FOLD LEDGER IS WRITTEN AT ALL ─────────────────────────────────────────────────
     Residue 2026-10-27-a-fold-ledger-record-lands-for-a-run-that-folded-nothing. The empty plan is
     the leg that matters: the run already publishes NOT_RUN for it, so a record claiming a fold
     makes one run speak twice and disagree with itself. */
  const FLW = (dry, planCount) => foldLedgerWrite({ dry, planCount });
  eq('ledger write · a planned night is recorded', FLW(false, 1), 'write');
  eq('ledger write · an empty plan records nothing, because the run folded nothing', FLW(false, 0), 'no-night-planned');
  eq('ledger write · --dry-run records nothing', FLW(true, 1), 'dry-run');
  eq('ledger write · --dry-run over an empty plan names the flag, which the operator typed', FLW(true, 0), 'dry-run');
  eq('ledger write · every non-writing answer carries a printable phrase', Object.keys(FOLD_NOT_WRITTEN).sort().join(','), 'dry-run,no-night-planned');

  /* THE KILLED RUN'S RECORD — see 🔴 THE RUN'S OWN RECORD MUST SURVIVE A KILL. The subprocess that
     kills a real run mid-dispatch is `tests/trio-fold-flush-tests.mjs`; these pin the two pure rules
     it cannot see from outside. */
  eq(
    'signal flush · SIGTERM is answered, and the record carries the signal by name',
    JSON.stringify(signalStop('SIGTERM')),
    JSON.stringify({ stoppedBy: 'SIGTERM', reason: 'the run was killed by SIGTERM before it reached every planned night' })
  );
  eq('signal flush · SIGINT is answered too — an interactive Ctrl-C loses the same record', signalStop('SIGINT').stoppedBy, 'SIGINT');
  eq('∅ signal flush · a signal the run does not handle returns null, never a reason fitted to it', signalStop('SIGKILL'), null);
  eq('∅ signal flush · …and neither a missing nor an empty signal name invents one', [signalStop(undefined), signalStop('')].join(','), ',');
  eq('signal flush · every signal in the installed set is answered', FLUSH_SIGNALS.filter((g) => signalStop(g) == null).join(','), '');
  {
    const seen = [];
    const once = onceOnly((x) => seen.push(x));
    eq('one record per run · the first call writes', once('a'), 'done');
    eq('one record per run · the second does NOT — two records read as two folds of one corpus', once('b'), 'already-done');
    eq('one record per run · and the second call reaches the writer not at all', seen.join(','), 'a');
  }

  /* ── ONE RING READBACK MEASURES NO DRIFT (Tern batch 38 T-1, batch 46 F1) ────────────────────
     A planted sidecar with ONE offset read. Before the fix `driftS` read 0 (the read minus itself)
     and the .dat cross-check graded the fit at an allowance of 0. The reader runs on real files in a
     scratch dir, with a regex stamp parser standing in for DexClock. */
  {
    const tmp = mkdtempSync(join(os.tmpdir(), 'trio-rtclog-'));
    const stub = {
      parseTimestamp: (raw) => {
        const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(String(raw).trim());
        return m ? { tMs: Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]), offsetMin: null } : null;
      }
    };
    const all = () => true;
    const head = 'Phone timestamp;event;rtc_offset_s\n';
    try {
      const one = join(tmp, 'one');
      const two = join(tmp, 'two');
      const none = join(tmp, 'none');
      for (const d of [one, two, none]) mkdirSync(d);
      writeFileSync(join(one, 'X_RTCLOG.csv'), head + '2026-07-25 23:00:00;push;\n2026-07-26 01:00:00;read;-4.0\n');
      writeFileSync(join(two, 'X_RTCLOG.csv'), head + '2026-07-25 23:00:00;read;-4.0\n2026-07-26 05:00:00;read;-5.5\n');
      writeFileSync(join(none, 'X_RTCLOG.csv'), head + '2026-07-25 23:00:00;push;\n');
      const r1 = readRingClockLog([one], all, stub);
      eq('∅ ring clock · one offset read gives driftS null, never 0', r1.driftS, null);
      eq('∅ ring clock · …and names why, with the word nightqc uses', r1.driftSReason, 'single-read');
      eq('∅ ring clock · the span refuses for the same reason', `${r1.spanH}|${r1.spanHReason}`, 'null|single-read');
      eq('ring clock · the one read still reports its offset', r1.lastOffsetS, -4);
      const r0 = readRingClockLog([none], all, stub);
      eq('∅ ring clock · no offset read names its own reason, not a borrowed one', `${r0.driftS}|${r0.driftSReason}`, 'null|no-offset-read');
      const r2 = readRingClockLog([two], all, stub);
      eq('ring clock · two reads measure the free run', `${r2.driftS}|${r2.driftSReason}|${r2.spanH}|${r2.spanHReason}`, '-1.5|null|6|null');
      const c1 = ringCrossCheck(-30, r1);
      eq('∅ dat cross-check · an unmeasured drift gives no allowance, never 0', c1.driftAllowanceS, null);
      eq('∅ dat cross-check · …says so', c1.driftAllowanceReason, 'drift unmeasured (single-read)');
      eq('∅ dat cross-check · …and decides nothing, though the fit is 26 s off the readback', c1.disagrees, null);
      eq('dat cross-check · the delta still travels for a consumer to re-judge', c1.deltaS, -26);
      const c2 = ringCrossCheck(-30, r2);
      eq('dat cross-check · a measured drift widens the allowance', `${c2.driftAllowanceS}|${c2.driftAllowanceReason}`, '1.5|null');
      eq('dat cross-check · …and a 24.5 s gap beyond it still disagrees', c2.disagrees, true);
      eq('dat cross-check · within the allowance it agrees', ringCrossCheck(-6, r2).disagrees, false);
      const cn = ringCrossCheck(-30, null);
      eq(
        '∅ dat cross-check · no sidecar: no allowance, and the reason says so',
        `${cn.driftAllowanceS}|${cn.driftAllowanceReason}|${cn.disagrees}`,
        'null|drift unmeasured (no ring-clock sidecar)|null'
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /* ── THE CROSS-CHECK READS A CLOCK ERROR, NOT A START DELAY (Tern #23997) ─────────────────────
     The real reader on a made-up pair: the ring goes on 40 s before the host connects, and its clock runs
     45 s ahead. The lag is 40 s. The readback says 45 s, so the two agree; a comparison of the lag with a
     readback of 0 s could not see that this clock is wrong. */
  {
    const tmp = mkdtempSync(join(os.tmpdir(), 'trio-ringdat-'));
    try {
      const night = join(tmp, '2026-07-19');
      mkdirSync(night);
      mkdirSync(join(tmp, 'stored'));
      const on = Date.UTC(2026, 6, 19, 22, 0, 0);
      const p2 = (n) => String(n).padStart(2, '0');
      const digits = (ms) => new Date(ms).toISOString().slice(0, 19).replace(/\D/g, '');
      let seed = 1;
      const roll = () => {
        seed = (seed * 48271) % 2147483647;
        return seed / 2147483647;
      };
      let s = 96;
      let p = 60;
      const bytes = new Array(10).fill(0);
      const rows = ['Time,Oxygen Level,Pulse Rate,Motion'];
      for (let i = 0; i < 1200; i++) {
        if (roll() < 0.08) s = Math.max(90, Math.min(99, s + (roll() < 0.5 ? -1 : 1)));
        if (roll() < 0.3) p = Math.max(50, Math.min(80, p + (roll() < 0.5 ? -2 : 1)));
        bytes.push(s, p, 0);
        const t = new Date(on + i * 1000);
        if (i >= 40) rows.push(`${p2(t.getUTCHours())}:${p2(t.getUTCMinutes())}:${p2(t.getUTCSeconds())} 19/07/2026,${s},${p},0`);
      }
      writeFileSync(join(tmp, 'stored', `Wellue_O2Ring-S_${digits(on + 45000)}_STORED.dat`), Buffer.from([...bytes, 0xff, 0xff]));
      writeFileSync(join(night, `Wellue_O2Ring-S_S8AW_${digits(on + 40000)}_SPO2.csv`), rows.join('\n') + '\n');
      // A regex parser stands in for DexClock, as in the sidecar legs above.
      const stub = {
        fileStamp: (n) => {
          const m = /_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/.exec(n);
          return m ? { tMs: Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) } : null;
        }
      };
      const r = readDatTimefit([night], on, on + 1200000, { lastOffsetS: 45, driftS: 0 }, stub);
      eq('dat cross-check · the pair converges', r.converged, true);
      eq('dat cross-check · the clock error is the name stamp minus the fitted start, not the lag', `${r.offsetS}|${r.lagS}`, '45|40');
      eq('dat cross-check · …so a readback of the same error agrees', `${r.deltaS}|${r.disagrees}`, '0|false');
      const perfect = readDatTimefit([night], on, on + 1200000, { lastOffsetS: 0, driftS: 0 }, stub);
      eq('dat cross-check · …and a readback of a good clock does not', `${perfect.deltaS}|${perfect.disagrees}`, '45|true');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /* ── A SIDECAR WITH NO ROW IN THE NIGHT IS A REFUSAL, NOT AN ABSENCE (Tern batch 46 T-2) ──────
     Before the fix a matched sidecar whose rows all fell outside the window returned null, the same
     value as a night with no sidecar. The fold printed nothing either way. */
  {
    const tmp = mkdtempSync(join(os.tmpdir(), 'trio-rtclog2-'));
    const stub = {
      parseTimestamp: (raw) => {
        const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(String(raw).trim());
        return m ? { tMs: Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]), offsetMin: null } : null;
      }
    };
    const head = 'Phone timestamp;event;rtc_offset_s\n';
    const lo = Date.UTC(2026, 6, 25, 22),
      hi = Date.UTC(2026, 6, 26, 7);
    const night = (t) => t >= lo && t <= hi;
    try {
      const out = join(tmp, 'out');
      const hdr = join(tmp, 'hdr');
      const in2 = join(tmp, 'in2');
      const bare = join(tmp, 'bare');
      for (const d of [out, hdr, in2, bare]) mkdirSync(d);
      writeFileSync(join(out, 'X_RTCLOG.csv'), head + '2026-07-27 12:00:00;read;-4.0\n2026-07-27 13:00:00;read;-4.5\n');
      writeFileSync(join(hdr, 'X_RTCLOG.csv'), head);
      writeFileSync(join(in2, 'A_RTCLOG.csv'), head + '2026-07-25 23:00:00;read;-4.0\n2026-07-27 12:00:00;read;-9.0\n');
      writeFileSync(join(in2, 'b_rtclog.CSV'), head + '2026-07-26 05:00:00;read;-5.5\n');
      eq('ring clock · no sidecar file stays null — the phone night is unchanged', readRingClockLog([bare], night, stub), null);
      const ro = readRingClockLog([out], night, stub);
      eq('∅ ring clock · every row outside the night REFUSES, never null', ro && ro.refused, 'no-row-in-window');
      eq('∅ ring clock · …and says what it saw', `${ro.filesMatched}|${ro.filesRead}|${ro.rowsSeen}|${ro.rows.length}`, '1|1|2|0');
      eq('∅ ring clock · …with no drift and the refusal as the reason', `${ro.driftS}|${ro.driftSReason}|${ro.spanH}`, 'null|no-row-in-window|null');
      eq('∅ ring clock · a header-only sidecar names its own reason', readRingClockLog([hdr], night, stub).refused, 'no-stamped-row');
      const ri = readRingClockLog([in2], night, stub);
      eq('ring clock · filesRead travels beside filesMatched (nightqc `files`)', `${ri.refused}|${ri.filesMatched}|${ri.filesRead}|${ri.rowsSeen}`, 'null|2|2|3');
      eq('ring clock · the out-of-window row is seen but not rolled up', `${ri.reads}|${ri.driftS}`, '2|-1.5');
      eq('ring clock · the arrival fragment of a refusal names it', ringClockLine(ro), 'ring-rtc: refused (no-row-in-window, 2 row(s) seen in 1/1 file(s))');
      eq('ring clock · the arrival fragment of a roll-up is unchanged', ringClockLine(ri), 'ring-rtc: 2r/0p/0x  drift -1.5s');
      eq('ring-clock fold · nothing examined still prints a line', ringClockFoldLine([]), 'ring-clock     : 0 night(s) carried an RTC roll-up, 0 disagreement(s)');
      eq(
        'ring-clock fold · roll-ups, disagreements and refusals each count',
        ringClockFoldLine([{ ringClock: ri, datTimefit: { disagrees: true } }, { ringClock: ri, datTimefit: { disagrees: null } }, { ringClock: ro }, { packets: 3 }]),
        'ring-clock     : 2 night(s) carried an RTC roll-up, 1 disagreement(s); 1 sidecar(s) refused (no row in the night)'
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /* Shrike 725 S1: the exit code reads the fold verdict. */
  eq('exit · a SHORTFALL fold exits 1', foldExitCode('SHORTFALL'), 1);
  eq('exit · a FAIL fold exits 1', foldExitCode('FAIL'), 1);
  eq('exit · a PASS fold exits 0', foldExitCode('PASS'), 0);
  eq('exit · a stopped run keeps exit 0 (a resume re-plans it)', `${foldExitCode('UNDERPOWERED')}|${foldExitCode('NOT_RUN')}`, '0|0');
  eq('exit · a child failure exits 1 beside a PASS fold', foldExitCode('PASS', { failed: 1 }), 1);
  eq('exit · a code split exits 3 and outranks a SHORTFALL', foldExitCode('SHORTFALL', { codeStop: { reason: 'x' }, failed: 2 }), 3);
  eq('exit · the dispatch status before any record is not a failure', foldExitCode(null), 0);
  eq(
    'exit · a short night of the dispatch shape exits 1',
    foldExitCode(
      foldVerdict([
        { night: 'a', landed: 3 },
        { night: 'b', landed: 2 }
      ]).status,
      { failed: 0 }
    ),
    1
  );
  /* Shrike 725 F1: the refold counts what it removed. */
  {
    const tmpC = mkdtempSync(join(os.tmpdir(), 'trio-clear-'));
    try {
      for (const f of ['.trio-stamp', 'ECGDex_2026-01-01.node-export.json', 'arrival_2026-01-01.json', 'foreign.txt']) writeFileSync(join(tmpC, f), '{}');
      eq('clear · the fold outputs are counted, a foreign file stays', `${clearNightOutputs(tmpC)}|${readdirSync(tmpC).join(',')}`, '3|foreign.txt');
      eq('clear · an absent folder removes 0', clearNightOutputs(join(tmpC, 'none')), 0);
    } finally {
      rmSync(tmpC, { recursive: true, force: true });
    }
  }
  eq('clear · the line names the count', clearedLine(0), 'cleared       : 0 prior fold output(s) removed before the refold');
  eq('fold · the cleared count travels in the verdict', foldVerdict([{ night: 'a', landed: 3 }], { clearedBefore: 4 }).result.clearedBefore, 4);
  eq('fold · an uncounted clear is null, not 0', foldVerdict([{ night: 'a', landed: 3 }]).result.clearedBefore, null);

  console.log(fail ? `\n  ${fail} FAILED` : '\n  all green');
  process.exit(fail ? 1 : 0);
}
const DRY = flag('--dry-run');
const CHILD = flag('--child'); // internal: this process computes ONE night and exits

function planConcurrency() {
  const cores = Math.max(1, os.cpus().length);
  const freeGB = os.freemem() / GB,
    totalGB = os.totalmem() / GB;
  // `os.freemem()` excludes reclaimable page cache on Linux, so it UNDER-reports what is really
  // available. Trust the smaller of (free) and (total − reserve) — pessimistic on purpose.
  const hostBudgetGB = hostBudgetFrom(freeGB, totalGB);
  // The fence wins when one exists, because the host figure is the one the kernel will not honour.
  const cgGB = cgroupLimitGB(readTextOrNull);
  const budgetGB = budgetFromFence(hostBudgetGB, cgGB);
  const byCpu = Math.max(1, cores - 1); // leave one core for the OS/coordinator
  const byMem = jobsFromBudget(budgetGB);
  const auto = Math.max(1, Math.min(byCpu, byMem, HARD_CAP));
  const asked = parseInt(opt('--jobs', '0'), 10) || 0;
  const jobs = asked > 0 ? asked : auto;
  return { cores, totalGB, freeGB, hostBudgetGB, cgGB, budgetGB, byCpu, byMem, auto, jobs, forced: asked > 0 };
}
// Child heap: enough for one night with room for the filter scratch, but never more than the host has.
// The child heap cap is a MEASURED constant, not a share of free RAM, because peak RSS tracks the
// ceiling V8 is given rather than the live data — and the extra memory buys nothing. Swept on
// 2026-08-06 (103 files, one 260 MB `_ECG.txt`), each run in its own 8 GB cgroup with swap off:
//
//     heapMB   outcome  exports   peak GB     wall
//        384   ABORT      0 / 5      0.57   0:05.9
//       1024   ABORT      2 / 5      1.56   0:53
//       1536   ok         5 / 5      1.80   2:38
//       2048   ok         5 / 5      2.01   2:35
//       3072   ok         5 / 5      2.21   2:35
//       4096   ok         5 / 5      2.65   2:35
//       8192   ok         5 / 5      2.67   2:42
//
// Wall time is FLAT across every completing run while peak climbs 1.80 -> 2.67 GB for identical work
// (exports re-checked over the UNION of filenames against the 8192 reference: same five, none
// missing, content identical volatile-stripped). So the old 8192 ceiling cost ~0.66 GB per child and
// bought nothing — which matters on the 15.4 GB capture box, where several children run at once.
//
// ⚠️ The OLD 1536 floor sat one notch above the abort edge on the heaviest night measured (1024
// aborts, 1536 completes with no observed margin), so it is raised rather than kept: an abort wastes
// the whole fold and leaves partial exports behind. Both bounds are 2048 deliberately — if a night is
// ever found that needs more, raise the ceiling on THAT evidence; the failure is loud (the parent
// sees `code !== 0`, counts it failed and leaves the night unstamped for redo), so it will be seen.
const CHILD_HEAP_MB = 2048;

/* 🔴 THE PER-JOB BUDGET DOES NOT REACH THIS CAP, and until 2026-11-02 the code said it did. The body
   read `Math.max(CHILD_HEAP_MB, Math.min(CHILD_HEAP_MB, perJobMB))` over a `perJobMB` computed from
   `planned.budgetGB` and `planned.jobs`. ONE constant stands in both bounds, so that expression
   answers 2048 for every finite input: the computed figure reached no consumer, and the clamp held its
   shape and none of its effect.
   `NaN` was the one input that behaved differently — it propagates through `Math.min` and `Math.max`
   alike, and `const cap = opts.heapMB || heapMB` below treats it as falsy and keeps it, so a `plan`
   carrying a non-numeric `budgetGB` would hand a child `--max-old-space-size=NaN`. `planConcurrency`
   always sets a numeric `budgetGB`, so no live caller reached that; a hand-built plan in a test or a
   later caller does.
   THE BEHAVIOUR WAS RIGHT AND STAYS BYTE-IDENTICAL. The floor is deliberate, because an abort wastes
   the whole fold and leaves partial exports behind, so a tight per-job budget must NOT talk the cap
   below it — which is the same decision as writing both bounds at 2048, stated once instead of
   arithmetically. A reader raising `--jobs` to shrink the per-job budget gets this cap either way, and
   the raise the comment above asks for is an edit to the one constant. */
function childHeapMB() {
  return CHILD_HEAP_MB;
}

if (!flag('--code-digest') && (!SRC || !existsSync(SRC))) {
  console.error('trio-batch: --src <capture dir> is required and must exist');
  process.exit(2);
}

/* ── THE FOLD'S COMPUTE CLOSURE — ONE LIST, read by the realm loader AND by CODE_DIGEST ──────────────
   Every module whose text can change a fold's OUTPUT, and nothing else. It is defined once because the
   two sites had drifted: the realm loaded EIGHT modules and the digest hashed SEVEN, with
   `integrator-dsp.js` missing from the digest — so an edit to it changed fold output (the fold calls
   `IntegratorDSP.hrAgreement`, `fitClockDrift`, `fitClockClosure` and `fitClockOffsetPooled`, and writes
   the results into the fold) while every stamped night kept its stamp and was NOT re-folded. That is a
   FAIL-OPEN, and it is the opposite direction from residue
   2026-09-22-fold-code-digest-includes-the-orchestrator, which is about the digest being too
   conservative. It was both: too conservative about this file's own text, and not conservative enough
   about a module it loads.

   🔴 THE LIST IS THE CLOSURE, SO AN ADDITION FAILS SAFE. Adding a module to the realm now necessarily
   adds it to the digest — one array, so a forgotten entry over-flags (a spurious re-fold, costly and
   safe) and can never blind the stamp (a silent stale fold). That is `computeHash`'s denylist reasoning
   in manifest-gate.js carried across: an unknown asset lands INSIDE the closure. What is deliberately
   OUTSIDE is this orchestrator's own text — scheduling, logging, retries and diagnostics cannot alter a
   fold's numbers, and hashing `__filename` made all 48 edits to this file (21 in July, 15 in August, 12
   in September — ~19/month) re-stale all 82 stamped nights at ~78 min per whole-corpus re-fold. */
/* No comment goes INSIDE the array below: two gates parse it as a literal list of quoted names.
   `sq-table.js` — the signal-quality table. `ecgdex-dsp.js` and `ppgdex-dsp.js` THROW without it since the
   table moved to a spine module (#5711, #5719), so every ECGDex and PpgDex leg of a fold failed until it
   joined this list. It writes the export's signal-quality fact, so it sits inside the closure.
   `muse-frame.js` and `pat-align.js` — the forehead corner. `muse-frame.js` decodes the Muse S device
   frames, and `pat-align.js` holds the one decoder entry (`decodeMuseOptics`) and the two constants PpgDex
   measured for that site (`FOREHEAD`). Both change the `PpgDexForehead` export. Adding the three moves
   CODE_DIGEST once, so every stamped night reads as folded under older code: the safe direction. */
const COMPUTE_MODULES = [
  'clock.js',
  'clock-seam.js',
  'kernel-constants.js',
  'export-schema.js',
  'dex-export.js',
  'oxydex-util.js',
  'oxydex-dsp.js',
  'ecgdex-dsp.js',
  'sq-table.js',
  'ppgdex-dsp.js',
  'muse-frame.js',
  'pat-align.js',
  'integrator-tch.js',
  'integrator-dsp.js'
];
const sha16 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const CODE_DIGEST = (() => {
  /* The closure, and ONLY the closure — see COMPUTE_MODULES. `__filename` is deliberately absent: this
     file's own text cannot change a fold's output, and hashing it re-staled every stamped night on every
     edit. A module missing from COMPUTE_MODULES is the dangerous direction, which is why the realm loads
     from the same array. */
  const srcs = COMPUTE_MODULES.map((f) => join(ROOT, f));
  return sha16(srcs.map((f) => (existsSync(f) ? readFileSync(f, 'utf8') : '')).join('\0'));
})();
const inputDigest = (p) =>
  sha16(
    Object.keys(p)
      .sort()
      .flatMap((k) => {
        const v = p[k];
        return (Array.isArray(v) ? v : v && v.name ? [v] : []).map((f) => {
          let mt = 0;
          try {
            mt = statSync(f.full).mtimeMs;
          } catch {
            /* gone → digest changes → recompute */
          }
          return `${k}\0${f.name}\0${f.bytes}\0${mt}`;
        });
      })
      .sort()
      .join('\n')
  );
/* The identity `inputsDigest` cannot give: SHA-256 over each input's key, name and BODY, in the same order,
   streamed in 1 MiB reads so a night's ECG never sits in memory whole. An unreadable file returns null — no
   identity, never a partial one. */
function inputContent(p) {
  const h = createHash('sha256');
  const buf = Buffer.allocUnsafe(1 << 20);
  const files = Object.keys(p)
    .flatMap((k) => {
      const v = p[k];
      return (Array.isArray(v) ? v : v && v.name ? [v] : []).map((f) => ({ id: `${k}\0${f.name}\0`, f }));
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const { id, f } of files) {
    h.update(id);
    let fd;
    try {
      fd = openSync(f.full, 'r');
      for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0; ) h.update(buf.subarray(0, n));
    } catch {
      return null;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}
/* ── THE ORCHESTRATOR'S OWN IDENTITY, beside the closure's ────────────────────────────────────────
   `CODE_DIGEST` deliberately excludes this file, which is right for the STAMP and not enough to answer
   "did my child run my code" — the orchestrator decides the plan and writes the record. So the version
   a child states is the PAIR (see THE CODE SPLIT). `sha256File` is a hoisted `function` declaration, so
   it is callable from here even though it is written far below. An unreadable file is `null`, which
   `codeSplit` reads as unknown and never as agreement (§∅). */
const SELF_DIGEST = (() => {
  try {
    return sha256File(__filename).slice(0, 16);
  } catch {
    return null;
  }
})();
const CODE_VERSION = { codeDigest: CODE_DIGEST, selfDigest: SELF_DIGEST };
/* A CHILD STATES ITS VERSION BEFORE IT DOES ANY WORK. First, so a night that dies of heap exhaustion or
   throws inside a node has still told the parent what code it was running: the split is the parent's
   question, and a child that answered it only on success would hide the case where it matters most. The
   marker carries NO leading whitespace, so the parent's per-night body filter never prints it. */
if (CHILD) console.log(childCodeLine(CODE_VERSION));

/* `--code-digest` — the digest of the tree THIS process is running from, the one number a `.trio-stamp` records
   as `codeDigest` and no other mode printed (residue 2026-10-12-trio-batch-prints-no-current-tree-digest).
   It sits HERE, above the capture-root scan, so it needs no `--src` and touches nothing; it prints the same
   `CODE_DIGEST` the stamps are compared against, never a second computation of the closure. */
if (flag('--code-digest')) {
  console.log(CODE_DIGEST);
  process.exit(0);
}

/* `--check-markers` — the keeper-side marker checks, run against the markers that EXIST under `--src`
   (residue 2026-10-28-keeper-side-marker-keying-is-pinned-only-in-selftest). It plans no night, folds
   nothing and writes nothing: it walks for `*.superseded`, builds the pair each marker itself names and
   asks the production resolver. It sits HERE, above the realm and the capture scan, for the same reason
   `--code-digest` does — reading three markers must cost a walk and not a fold.

   THE EXIT CODE REPORTS WHETHER THE PROBE RAN, NOT WHAT IT FOUND; the verdict object is the finding
   (§🧾). A SHORTFALL here is a measurement of the corpus in hand, so wiring it as a gate would red on
   markers nobody has yet decided what to do about. */
if (flag('--check-markers')) {
  const recs = markerProbeAll(SRC);
  const pop = markerProbePopulation(recs);
  console.log(`marker probe over ${SRC}`);
  console.log(`  ${pop.eligible} marker(s) found · ${pop.checked} checked · ${pop.excluded} excluded (the file or the keeper is not readable here)`);
  for (const line of markerProbeLines(recs)) console.log(line);
  console.log(`  keeper-side checks that READ THE KEEPER: ${pop.keeperSideChecksRun} of ${pop.eligible}`);
  /* The recorded leg's own count, printed beside it: a refutation here needs no keeper, and the two
     numbers are different claims — one reads the keeper, the other reads what the marker said about it. */
  console.log(`  the markers' OWN recorded keeper fields: bound on ${pop.recordedBound} of ${pop.eligible}, refuted ${pop.recordedRefuted}, consistent ${pop.recordedConsistent}`);
  console.log(`  ${pop.status}${pop.reason ? ` — ${pop.reason}` : ''}`);
  console.log(JSON.stringify(markerProbeVerdict(recs, SRC), null, 2));
  process.exit(0);
}

/* ── 1 · headless DSP realm (mirrors tests/run-tests.mjs makeCtx/loadInto) ─── */
function makeCtx() {
  const noop = () => {};
  const el = () => ({
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    append: noop,
    removeChild: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop
  });
  // oxydex-dsp.js is grandfathered-impure: it reads document.documentElement.outerHTML at LOAD.
  // Mirror tests/run-tests.mjs makeSandbox() exactly, so the DSPs run in the same realm the gates use.
  const documentStub = {
    getElementById: () => null,
    createElement: el,
    createTextNode: () => ({}),
    querySelector: () => null,
    querySelectorAll: () => [],
    head: el(),
    body: el(),
    documentElement: el(),
    addEventListener: noop,
    readyState: 'complete'
  };
  const store = new Map();
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.document = documentStub;
  sandbox.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  // the namespaced co-load contract (each DSP hangs its node object off the realm global)
  sandbox.__DEX_NAMESPACED__ = true;
  return vm.createContext(sandbox);
}
function loadInto(ctx, file) {
  const p = join(ROOT, file);
  if (!existsSync(p)) throw new Error('module not found: ' + file);
  vm.runInContext(DexBuild.classicify(readFileSync(p, 'utf8')), ctx, { filename: file });
}

// The bounded lazy line reader is `tools/read-lines-bounded.mjs`; `ECGDSP.parseECGLines` is the
// parser side of it, so the working set is one chunk plus one line rather than the whole file.

// LAZY — the DSP realm is built only by a process that actually COMPUTES. A dispatching parent never
// loads it (it only plans + spawns), which keeps the coordinator at a few MB instead of carrying a full
// DSP realm for the whole run.
let ctx = null,
  ECGDex,
  PpgDex,
  PPGDSP,
  PATAlign,
  OxyDex,
  DexKernel,
  dexScrubExport,
  COMMON;
function loadDsps() {
  if (ctx) return;
  ctx = makeCtx();
  // clock.js FIRST — the delegating DSPs alias DexClock.parseTimestamp at load (CLAUDE.md §Clock Contract).
  // kernel-constants.js supplies DexKernel, which every builder stamps into the export envelope.
  /* `decodeMuseOptics` STREAMS a night of device frames when the realm has `TextDecoderStream`, and
     reads the whole file as one string when it has none. A Muse segment on the box reaches 415 MB, so
     the one-string road costs most of a child's heap. Node has the class, so the realm gets it. */
  ctx.TextDecoderStream = globalThis.TextDecoderStream;
  for (const f of COMPUTE_MODULES) loadInto(ctx, f);
  ({ ECGDex, PpgDex, PPGDSP, PATAlign, OxyDex, DexKernel, dexScrubExport } = ctx);
  for (const [n, v] of Object.entries({ ECGDex, PpgDex, PPGDSP, PATAlign, OxyDex, DexKernel, dexScrubExport })) if (!v) throw new Error('trio-batch: ' + n + ' did not load into the headless realm');
  // `rich: true` is what unlocks timeseries.epochs[] — the app's light stream omits it, and ONLY the
  // orchestrate emitter opts in (signal-orchestrate.emitEcg/PpgNodeExport). tch-multinight reads
  // timeseries.epochs[].{hr,motionIndex}, so without rich the export is epoch-less and useless here.
  COMMON = { kernel: DexKernel, rich: true };
}

/* ── 2 · scan + index the capture folder ─────────────────────────────────── */
// Polar Sensor Logger: Polar_<H10|Sense>_<SERIAL>_<YYYYMMDD>_<HHMMSS>_<STREAM>.txt
const RE_POLAR = /^Polar_(H10|Sense)_([0-9A-Fa-f]+)_(\d{8})_(\d{6})_([A-Z]+)\.txt$/;
// O2Ring: "O2Ring S 2100_<YYYYMMDDHHMMSS>.csv"
const RE_O2 = /^O2Ring[^_]*_(\d{14})\.csv$/;
// O2Ring NATIVE BINARY: "<YYYYMMDDHHMMSS>.dat" — the device's own file, written beside the vendor CSV.
// When the CSV export stops (app not opened, phone not synced) the .dat is all that survives, and a
// night with a perfectly good ECG+PPG pair used to be dropped for want of an anchor. See
// TRIO-BATCH-O2RING-DAT-2026-07-13-BRIEF.md.
const RE_O2_DAT = /^(\d{14})\.dat$/;

// capture-host (the BLE `capture.py` daemon) layout — the SAME vendor CONTENT under DIFFERENT names
// (CAPTURE-HOST-INTEGRATOR-FOLD §1): one 14-digit stamp instead of `<YYYYMMDD>_<HHMMSS>`, the device
// token `VeritySense` (not `Sense`), the stream `MAG` (not `MAGN`), and Wellue-prefixed O2Ring files.
// The file BYTES are identical to the Polar Sensor Logger / O2Ring exports the DSPs already parse, so
// matching these names lets a real capture-host night ingest with no rename shim.
const RE_POLAR_CH = /^Polar_(H10|VeritySense)_([0-9A-Fa-f]+)_(\d{14})_([A-Z0-9]+)\.txt$/;
const RE_O2_CH = /^Wellue_O2Ring-S_[^_]+_(\d{14})_SPO2\.csv$/;
// The onboard backup `Wellue_O2Ring-S_…_STORED.dat` is matched by `storedRingStamp` in trio-anchor.mjs.
/* THE O2RING'S OWN PLETHYSMOGRAM — ~125 Hz finger optical, live-BLE only.
   `dex-ingest` has always called this "PpgDex's legitimate finger PRIMARY" and routed it there; this
   fold never fed it, so every corpus run was Verity-only and PpgDex's finger site — the one whose
   morphology tier `ppgdex-registry` already grades separately — has never been computed at scale.
   Absent from the onboard `.dat` backup, which carries 1 Hz SpO2/HR/motion and no waveform, so this
   exists only on nights the capture host was listening. */
const RE_O2_PPG_CH = /^Wellue_O2Ring-S_[^_]+_(\d{14})_PPG\.txt$/;
/* THE MUSE S HEADBAND'S DEVICE FRAMES — the forehead optical corner (owner unit #8914, PR #5874).
   The capture host writes `Muse_<model>_<id>_<14-digit stamp>_RAW.txt`, one row per BLE frame, and
   the optical samples exist only inside the frames. `_RAWRUNS.txt` is its validity sidecar and never
   matches here, because the pattern ends at `_RAW.txt`. Same name rule as `sensor-trio-night.js`. */
const RE_MUSE_CH = /^Muse_.+_(\d{14})_RAW\.txt$/;

// Clock Contract: floating wall-clock ms — components verbatim through Date.UTC, never new Date(str).
const utc = (y, mo, d, h, mi, s) => Date.UTC(y, mo - 1, d, h, mi, s);

/* THE FILENAME STAMP HAS ONE OWNER — `DexClock.fileStamp` (clock.js:255; Clock Contract §4, anchor
   source 2). The two helpers below sliced the digits here and handed the components to a bare
   `Date.UTC`, which ROLLS an out-of-range component onto a real instant instead of refusing: a
   month-13 stamp `20261332225058` reads as 2027-02-01T22:50:58 (measured 2026-10-27) and an
   all-nines date as year 10007. The owner bounds each digit run, range-validates the components through `parseTimestamp`
   (`clock.js:_ckMk`) and requires a year in [1990, 2099], so it returns NULL exactly where the
   slices returned a number. Every regex above still decides WHICH field is the stamp — it must,
   because it carries the device and the stream with it — and the owner decides whether those digits
   are a time. A null reaches the walk below as a counted, named refusal (§∅: an unreadable anchor is
   null, never a rolled instant).
   The realm is clock-only and lazy: `loadDsps()` loads nine compute modules, and a directory walk
   must not pay for them. */
/* FUNCTION DECLARATIONS, NOT CONSTS — `--selftest` runs at line 625 and exits before anything
   declared below it initializes (the note at §--selftest says so), so a `const` here would be dead
   to the legs that pin these three. A `function` hoists. */
/* The cache hangs off the function, not off a module `let`: HOISTING MOVES THE NAME, NOT THE STATE,
   so a `let stampCtx` declared here is still in its temporal dead zone when a leg at line 625 calls
   this — measured as `ReferenceError: Cannot access 'stampCtx' before initialization`, 2026-10-27. */
function stampOwner() {
  if (!stampOwner._ctx) {
    const c = makeCtx();
    loadInto(c, 'clock.js');
    if (!c.DexClock || typeof c.DexClock.fileStamp !== 'function') throw new Error('trio-batch: DexClock.fileStamp did not load into the stamp realm');
    stampOwner._ctx = c;
  }
  return stampOwner._ctx.DexClock;
}
function parse14(s) {
  const got = stampOwner().fileStamp(s);
  return got ? got.tMs : null;
}
// PSL's split stamp: the owner reads an 8-digit run followed by a 6-digit run as one stamp.
function parse8_6(d, t) {
  return parse14(d + '_' + t);
}

// A recording belongs to the night of (start − 12 h): evening starts and post-midnight starts
// of the same sleep collapse onto one key. See NIGHT BOUNDARY above. A declaration, not a const, so
// the stamp legs at line 625 can pin that a valid stamp still buckets where it always did.
function nightKeyOf(tMs) {
  return new Date(tMs - 12 * 3600e3).toISOString().slice(0, 10);
}

/* ── ONE PHYSICAL RECORDING IS INGESTED ONCE (2026-09-22) ────────────────────────────────────────
   A capture basename carries device + stream + the full start timestamp, so TWO FILES SHARING A
   BASENAME ARE THE SAME RECORDING BY CONSTRUCTION. There is no legitimate second case, which is what
   makes this a detector rather than a heuristic: it cannot convict working behaviour.

   It was not theoretical. A fold pointed at the corpus ROOT ingested `Polar_H10_..._20260606_220647_
   ACC.txt` SIX times — once from `uploads/Ecg nightly/` and once from each of five staging copies
   (`.mrr-full-hrn` 4.0 GB / 284 capture files, `.stage-respacc-papers`, `.mrr-10`, `.mrr-eve-test`,
   `.mrr-pilot-hrn`) — reporting "6 session(s), 1952.8 MB" for 325.5 MB of unique data, and the night
   then needed 6 GB of heap it does not need. The scoping check that was supposed to catch a bad root
   compared NIGHT SETS and passed: a set comparison is insensitive to MULTIPLICITY, so "both roots
   agree on 140 nights" could never have seen a 6× ingest.

   The rule, per stream list:
     · same basename, same size  ⇒ keep ONE (first by sorted path — deterministic), report the drop
     · same basename, DIFFERENT size ⇒ REFUSE the night. That is not a copy; it is an ambiguity about
       which bytes are the recording, and §∅'s ruling applies — a discontinuity refuses, reduced
       coverage annotates. Guessing here would silently pick one night's data over another's.
   Drops are a NAMED SET on the night (`n.dropped`), never a count, so the offending paths are visible
   on the first run rather than on the sixth ingest; `n.conflicts` carries the refusing kind. */
/* ── THE `.superseded` MARKER: an ambiguity the OWNER has resolved, read rather than re-guessed ──────
   Two copies of one basename at DIFFERENT sizes is an ambiguity `dedupeStream` refuses on, and rightly:
   which bytes are the recording cannot be inferred from a length. But the ambiguity is sometimes already
   answered — a mid-write NAS snapshot beside the canonical rig file — and the owner's ruling (2026-10-04)
   is that the shorter copy carries a dated `<file>.superseded` marker naming the keeper. Then the night
   folds on the kept file and the other is EXCLUDED with the marker's own reason, instead of the whole
   night being refused over a question somebody has answered.

   ⚠️ THE SUPERSET CHECK READS BYTES, NOT SIZES, and that is the owner's earlier ruling rather than my
   caution: CORPUS-TIER-30-NIGHTS §4 records that "the same-size-different-bytes case is the reason the
   owner ruled full hashing. A size-only check passes it. It is also the shape of every rsync failure
   that leaves a file behind: right length, wrong content." A mid-write snapshot must be a PREFIX of the
   file that superseded it; if it is not, the two are different recordings and no marker may merge them.

   ∅ THREE OUTCOMES, AND ONLY ONE OF THEM FOLDS:
     · marker present, keeper exists, keeper is a byte-superset  → fold the keeper, EXCLUDE the other
       with the marker's reason;
     · marker present, keeper missing OR not a superset          → UNKNOWN, never a silent skip: a
       marker pointing at nothing is a claim that failed, which is a different finding from no claim;
     · no marker                                                 → the refusal stands, unchanged.

   The readers are INJECTED (`opts.readMarker`, `opts.isPrefixOf`) so this function stays pure over
   metadata and its selftest keeps constructing synthetic records with declared byte counts. Defaults do
   the real filesystem work. New params last and optional, per the back-compatibility rule. */
function parseMarker(text) {
  /* The marker's shape, as the owner described it: dated, naming the kept file, with a reason. Parsed
     tolerantly on the KEY=VALUE lines it must carry and strictly on their presence — a marker missing
     `kept` names nothing and cannot resolve anything. `reason` is required too: the whole point is that
     the exclusion is reported WITH why, so a marker that excludes a file silently is not usable. */
  const kv = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    // DIGITS BELONG IN THE CLASS: `kept_sha256_first_1mib` is a key every real marker carries, and
    // `[A-Za-z_]+` never matched it — the line was dropped before any check could read it.
    const m = /^\s*([A-Za-z0-9_]+)\s*[:=]\s*(.+?)\s*$/.exec(line);
    if (m) kv.set(m[1].toLowerCase(), m[2]);
  }
  const kept = kv.get('kept') || kv.get('superseded_by') || null;
  const reason = kv.get('reason') || null;
  const dated = kv.get('date') || kv.get('dated') || null;
  /* OPTIONAL, and absent from every marker written before 2026-10-05: the file this marker was written
     AGAINST — its resolved path and its size then. A marker that carries them can be checked against the
     file the walk now reaches; one that does not is read as it always was (no target is invented for it). */
  const target = kv.get('target') || null;
  const sizeRaw = kv.get('bytes');
  const bytes = sizeRaw !== undefined && /^\d+$/.test(sizeRaw) ? Number(sizeRaw) : sizeRaw !== undefined ? NaN : null;
  /* AND THE KEEPER SIDE, which the three markers written on 2026-10-05 DO carry: the keeper's size and
     the SHA-256 of its first MiB. `target`/`bytes` key the marker to the small copy's path; these key it
     to the file it named as the keeper, so a replaced or re-synced keeper is a named finding instead of a
     fold on bytes nobody compared. A value that is not a number is NaN — present and wrong, never null. */
  const keptSizeRaw = kv.get('kept_bytes');
  const keptBytes = keptSizeRaw !== undefined && /^\d+$/.test(keptSizeRaw) ? Number(keptSizeRaw) : keptSizeRaw !== undefined ? NaN : null;
  const keptHash = kv.get('kept_sha256_first_1mib') || null;
  /* THE RAW KEYS, on BOTH answers and parsed by the regex above rather than beside it — so a reader of a
     refusal learns which words the marker actually used. A report that said only "no reason" would hide
     the spelling that caused it. ⚠️ The `by`/`why` spelling this comment used to call real is the
     SELFTEST's own fixture below: censused 2026-11-02 over every root a reader can reach, the three
     markers written on 2026-10-05 all spell `kept` and `reason`, and the capture box holds none at all
     over 110 night directories. */
  const keys = [...kv.keys()].sort();
  if (!kept || !reason) return { ok: false, keys, reason: `the marker names ${!kept ? 'no kept file' : 'no reason'} — it cannot resolve an ambiguity it does not explain` };
  return { ok: true, keys, kept, reason, dated, target, bytes, keptBytes, keptHash };
}
/* Does the SMALLER copy carry a marker that resolves this ambiguity? Returns one of three states and
   never guesses between them. `resolved` folds; `unknown` is a sentence that travels INTO the refusal so
   a reader learns the marker was tried and why it did not hold; neither set means no marker was offered. */
function resolveSuperseded(small, big, opts = {}) {
  const readMarker = opts.readMarker || defaultReadMarker;
  const isPrefixOf = opts.isPrefixOf || defaultIsPrefixOf;
  const resolvePath = opts.resolvePath || realpathSync;
  const hashFirstMib = opts.hashFirstMib || defaultHashFirstMib;
  let raw = null;
  try {
    raw = readMarker(String(small.full) + '.superseded');
  } catch (e) {
    // A marker that EXISTS and cannot be read is not an absent marker, and must not read as one.
    return { resolved: false, unknown: `a \`.superseded\` marker beside ${small.full} could not be read (${(e && e.message) || e}) — the ambiguity is unresolved, not absent` };
  }
  if (raw == null) return { resolved: false };
  const m = parseMarker(raw);
  if (!m.ok) return { resolved: false, unknown: `the \`.superseded\` marker beside ${small.full} is UNUSABLE: ${m.reason}` };
  /* WHICH RECORDED FIELDS THIS MARKER OFFERED — so a fold can SAY what it was checked against. Both
     keying fields are optional, and every marker written before 2026-10-05 carries neither, so the two
     checks above bind on nothing for those markers. A check that examined nothing must be VISIBLE rather
     than implied (§∅ — reduced coverage annotates): the exclusion still stands, and the line beside it
     names the provenance nobody recorded. */
  const keyed = MARKER_KEYING.filter(([k]) => m[k] !== null).map(([k]) => k);
  /* The marker names its keeper, and it must be THIS keeper. A marker naming some third file is not a
     resolution of the pair in hand — it is a claim about something else, and acting on it would fold a
     night on a file nobody compared. */
  if (basename(m.kept) !== basename(String(big.full)) && m.kept !== String(big.full))
    return {
      resolved: false,
      keyed,
      unknown: `the marker beside ${small.full} names \`${m.kept}\` as the keeper, which is not the other copy in this pair (${big.full}) — UNKNOWN rather than a fold on an uncompared file`
    };
  /* THE MARKER IS KEYED TO THE PATH THE WALK REACHED, which a symlink re-point or another `--src` can
     change without moving the marker. A marker that recorded what it was written against (`target`, the
     resolved path; `bytes`, its size) is held to it: a mismatch is a NAMED finding — UNKNOWN — instead
     of a fold on bytes nobody compared, or a refusal that never says a resolution existed. */
  if (m.target !== null) {
    let now;
    try {
      now = resolvePath(String(small.full));
    } catch (e) {
      return {
        resolved: false,
        keyed,
        unknown: `the marker beside ${small.full} records target \`${m.target}\`, but this path cannot be resolved now (${(e && e.message) || e}) — UNKNOWN, the marker may have been orphaned by a moved link`
      };
    }
    if (now !== m.target)
      return {
        resolved: false,
        keyed,
        unknown: `the marker beside ${small.full} was written against \`${m.target}\`, but that path now resolves to \`${now}\` — the link was re-pointed or the file moved; UNKNOWN rather than a fold on a file the marker was not about`
      };
  }
  if (m.bytes !== null && m.bytes !== Number(small.bytes))
    return {
      resolved: false,
      keyed,
      unknown: `the marker beside ${small.full} was written against a copy of ${m.bytes} B, but the copy in hand is ${small.bytes} B — UNKNOWN rather than a fold on a file the marker was not about`
    };
  if (m.keptBytes !== null && m.keptBytes !== Number(big.bytes))
    return {
      resolved: false,
      keyed,
      unknown: `the marker beside ${small.full} records a keeper of ${m.keptBytes} B, but ${big.full} is ${big.bytes} B — UNKNOWN rather than a fold on a keeper the marker was not about`
    };
  if (m.keptHash !== null) {
    let got;
    try {
      got = hashFirstMib(String(big.full));
    } catch (e) {
      return {
        resolved: false,
        keyed,
        unknown: `the marker beside ${small.full} records the keeper's first-MiB hash, but ${big.full} could not be hashed (${(e && e.message) || e}) — a claim that cannot be checked is UNKNOWN`
      };
    }
    if (String(got).toLowerCase() !== String(m.keptHash).toLowerCase())
      return {
        resolved: false,
        keyed,
        unknown: `the marker beside ${small.full} records the keeper's first MiB as \`${m.keptHash}\`, but ${big.full} hashes to \`${got}\` now — the keeper was replaced or re-synced; UNKNOWN rather than a fold on a file the marker was not about`
      };
  }
  let pref;
  try {
    pref = isPrefixOf(String(small.full), String(big.full));
  } catch (e) {
    return { resolved: false, keyed, unknown: `the marker beside ${small.full} could not be verified (${(e && e.message) || e}) — a superset claim that cannot be checked is UNKNOWN` };
  }
  if (pref !== true)
    return {
      resolved: false,
      keyed,
      unknown: `the marker beside ${small.full} claims it was superseded by ${big.full}, but its bytes are NOT a prefix of that file — so these are two different recordings, not a snapshot and its completion (CORPUS-TIER-30-NIGHTS §4: a size-only check passes exactly this case)`
    };
  return { resolved: true, keyed, reason: m.reason + (m.dated ? ` (marker dated ${m.dated})` : '') };
}
/* ── THE KEYING CENSUS: what each marker exclusion was actually CHECKED against ──────────────────────
   The two keying fields (`target`, `bytes`) are optional, which means a marker that carries neither is
   resolved on its basename alone — the path-keying check examined nothing, and the fold prints a reason
   that reads exactly like a verified one. That is the §∅ shape: the exclusion is real and the PROVENANCE
   of the check is absent, so the absence is named rather than inferred from silence. Pure over the
   exclusion records, so the selftest asserts the sentences and not a corpus. */
function markerKeyedPhrase(keyed) {
  if (!keyed) return 'UNKEYED: no marker field was parsed, so no keying check examined anything';
  const labels = new Map(MARKER_KEYING);
  const have = keyed.map((k) => labels.get(k) || k);
  if (have.length) return `checked against the marker's recorded ${joinAnd(have)}`;
  return 'UNKEYED: the marker records no keying field, so no keying check examined anything — a re-pointed link, a replaced copy or a re-synced keeper would fold here unnoticed';
}
function markerKeying(excluded) {
  const rows = excluded || [];
  const un = rows.filter((x) => !x.keyed || !x.keyed.length);
  return { total: rows.length, keyed: rows.length - un.length, unkeyed: un.length, unkeyedPaths: un.map((x) => x.path) };
}
/* THE PRINTED BLOCK, PURE — so `--selftest` pins the sentences a reader will actually see. No FOLD ever
   reaches a marker: the markers that exist are readable, and each names a keeper under a root a walk of
   their own `--src` does not hold, so the walk forms no pair and the night they sit in is not a trio
   night (measured 2026-10-28 — `--check-markers` is the instrument that reads them). An end-to-end run
   can never be the proof; these two functions are, and they take the night records the fold builds. */
function markerExclusionLines(excludedNights) {
  const rows = [];
  for (const n of excludedNights || [])
    for (const x of n.excluded || []) rows.push(`    ${n.key}: ${x.path} (${x.bytes} B) — ${x.reason}\n      keeper: ${x.keeper}\n      ${markerKeyedPhrase(x.keyed)}`);
  return rows;
}
function markerKeyingLine(stats) {
  // UNMEASURED, never `0 of 0`: a run that excluded nothing has no keying to report (§∅).
  if (!stats || !stats.total) return 'keying: UNMEASURED — this run excluded no file by a marker';
  return `keying: ${stats.keyed} of ${stats.total} exclusion(s) checked against at least one recorded field · ${stats.unkeyed} UNKEYED${stats.unkeyed ? ' (named below)' : ''}`;
}
function defaultHashFirstMib(path) {
  /* The marker's own unit: SHA-256 over the first MiB, read at offset 0 and never the whole file — these
     are capture files of hundreds of MB and the 8 GB rule is the reason the prefix check streams too. */
  const CH = 1 << 20;
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.allocUnsafe(CH);
    const got = readSync(fd, buf, 0, CH, 0);
    return createHash('sha256')
      .update(buf.subarray(0, Math.max(got, 0)))
      .digest('hex');
  } finally {
    closeSync(fd);
  }
}
/* ── THE MARKER PROBE — the keeper-side checks, run against the markers that EXIST ───────────────────
   Residue 2026-10-28-keeper-side-marker-keying-is-pinned-only-in-selftest. The keeper-side checks above
   were pinned by `--selftest` alone, and the row said the first batch run on the capture-host would
   settle it. IT CANNOT. A fold reads a marker only where the WALK found two copies of one basename, and
   every marker that exists today names a keeper under a root that walk does not hold — so no pair is
   formed, no marker is read, and a batch run reports nothing about them however long it runs. The night
   they sit in is not a trio night either, so the per-night ingest never reaches `dedupeStream` at all.

   So the instrument builds the pair the MARKER ITSELF names — the file it sits beside, and the keeper its
   `kept` line points at — and hands that pair to the PRODUCTION resolver rather than to a copy of it.
   What it prints is therefore what a fold would decide. Every read is injected, so `--selftest` pins the
   decision table with no corpus, and the defaults do the real filesystem work. */
/* ── THE RECORDED KEEPER LEG — what a marker can still be held to with its keeper out of reach ───────
   Measured 2026-11-02: the keeper every real marker names lives under the capture box's own root, so a
   probe run anywhere else cannot size it and every marker is EXCLUDED before any keeper-side field is
   read. The marker records two facts about that keeper — its size and the SHA-256 of its first MiB —
   and the copy the marker sits beside IS readable, so one direction of the claim is checkable here.
   A prefix shares its first MiB, so a first-MiB disagreement REFUTES the claim; agreement confirms
   nothing, because the bytes past that MiB are the part nobody read. This leg therefore returns
   `refuted` or `consistent` and never a resolution, and `consistent` leaves the marker excluded.
   The recorded fields are the marker writer's own, so a `consistent` reading trusts that writer about
   the keeper; the refutation does not, because the bytes it contradicts are the sibling's own. */
function recordedKeeperLeg(m, smallPath, smallBytes, opts = {}) {
  const hashFirstMib = opts.hashFirstMib || defaultHashFirstMib;
  const CH = 1 << 20;
  const keys = [];
  if (m.keptBytes !== null) keys.push('keptBytes');
  if (m.keptHash !== null) keys.push('keptHash');
  if (!keys.length) return { keys, outcome: 'unbound', detail: "the marker records neither the keeper's size nor its first-MiB hash, so nothing about that keeper is checkable without reading it" };
  // NaN is the parser's "present and wrong" — it refutes nothing and must not read as a number.
  if (m.keptBytes !== null && !Number.isFinite(m.keptBytes)) return { keys, outcome: 'unbound', detail: 'the keeper size this marker records is not a number, so the size leg examined nothing' };
  if (m.keptBytes !== null && Number(smallBytes) > m.keptBytes)
    return {
      keys,
      outcome: 'refuted',
      detail: `the marker records a keeper of ${m.keptBytes} B and the copy it sits beside is ${smallBytes} B — a completed file is never shorter than the snapshot it completed, so these are two different recordings`
    };
  if (m.keptHash !== null) {
    if (Number(smallBytes) < CH)
      return { keys, outcome: 'unbound', detail: `the copy beside the marker is ${smallBytes} B, under the one MiB the recorded hash covers, so the two hashes are not comparable` };
    let got;
    try {
      got = hashFirstMib(String(smallPath));
    } catch (e) {
      return { keys, outcome: 'unbound', detail: `the copy beside the marker could not be hashed (${(e && e.message) || e}), so the hash leg examined nothing` };
    }
    if (String(got).toLowerCase() !== String(m.keptHash).toLowerCase())
      return {
        keys,
        outcome: 'refuted',
        detail: `the marker records the keeper's first MiB as \`${m.keptHash}\` and the copy it sits beside hashes to \`${got}\` — a prefix shares its first MiB, so these are two different recordings`
      };
  }
  return {
    keys,
    outcome: 'consistent',
    detail: `the marker's own recorded keeper field(s) agree with the copy it sits beside, and the keeper itself stays unread — so this is an exclusion with a checked claim, never a resolution`
  };
}
function markerProbeOne(markerPath, opts = {}) {
  const readMarker = opts.readMarker || defaultReadMarker;
  const sizeOf = opts.sizeOf || ((p) => statSync(p).size);
  const resolver = opts.resolver || resolveSuperseded;
  const small = String(markerPath).replace(/\.superseded$/, '');
  const rec = {
    marker: String(markerPath),
    small,
    keys: [],
    keeper: null,
    smallBytes: null,
    keeperBytes: null,
    keyed: null,
    recordedKeys: null,
    recordedOutcome: null,
    recordedDetail: null,
    outcome: null,
    detail: null
  };
  let raw;
  try {
    raw = readMarker(rec.marker);
  } catch (e) {
    rec.outcome = 'MARKER-UNREADABLE';
    rec.detail = `the walk named this marker and it could not be read (${(e && e.message) || e}) — unreadable is not absent`;
    return rec;
  }
  if (raw == null) {
    rec.outcome = 'MARKER-VANISHED';
    rec.detail = 'the walk named this marker and the read found nothing — it went away between the two';
    return rec;
  }
  const m = parseMarker(raw);
  rec.keys = m.keys || [];
  if (!m.ok) {
    rec.outcome = 'UNUSABLE';
    rec.detail = m.reason;
    return rec;
  }
  /* A relative `kept` is read against the MARKER's own directory, the only anchor a marker carries. An
     absolute one is taken as written, which is the form every real marker uses — they name other roots. */
  rec.keeper = isAbsolute(m.kept) ? m.kept : join(dirname(rec.marker), m.kept);
  try {
    rec.smallBytes = sizeOf(small);
  } catch (e) {
    rec.outcome = 'SMALL-ABSENT';
    rec.detail = `the file this marker sits beside cannot be sized (${(e && e.message) || e})`;
    return rec;
  }
  try {
    rec.keeperBytes = sizeOf(rec.keeper);
  } catch (e) {
    /* THE KEEPER IS OUT OF REACH, AND THE MARKER RECORDED TWO FACTS ABOUT IT. The branch used to stop
       here, so the keeper-side rule bound on nothing and the recorded fields the parser had already
       read went unused. A refutation needs no keeper; a resolution still does. */
    const leg = recordedKeeperLeg(m, small, rec.smallBytes, opts);
    rec.recordedKeys = leg.keys;
    rec.recordedOutcome = leg.outcome;
    rec.recordedDetail = leg.detail;
    const absent = `the keeper this marker names cannot be sized from here (${(e && e.message) || e})`;
    if (leg.outcome === 'refuted') {
      rec.outcome = 'REFUTED-RECORDED';
      rec.detail = `${absent}, and the marker's OWN recorded keeper fields refute it: ${leg.detail}`;
      return rec;
    }
    rec.outcome = 'KEEPER-ABSENT';
    rec.detail = `${absent} — the keeper-side checks bind on nothing, which is an EXCLUSION and never a pass. Its own recorded keeper fields read ${leg.outcome}, printed in full on the leg's own line`;
    return rec;
  }
  const r = resolver({ name: basename(small), full: small, bytes: rec.smallBytes }, { name: basename(rec.keeper), full: rec.keeper, bytes: rec.keeperBytes }, opts);
  rec.keyed = r.keyed || [];
  rec.outcome = r.resolved ? 'RESOLVED' : 'UNKNOWN';
  rec.detail = r.resolved ? r.reason : r.unknown || null;
  return rec;
}
/* THE WALK, and the one structural fact no per-marker check can see: how many copies of the small file's
   basename this root holds. `dedupeStream` forms a pair at two or more. At one there is no ambiguity for
   a marker to answer, so the marker is unreachable on this root however well it parses. */
function markerProbeAll(root, opts = {}) {
  const listAll = opts.listAll || ((r) => readdirSync(r, { recursive: true }).map(String));
  const copies = new Map();
  const markers = [];
  for (const rel of listAll(root)) {
    const b = basename(String(rel));
    if (b.endsWith('.superseded')) markers.push(join(root, String(rel)));
    else copies.set(b, (copies.get(b) || 0) + 1);
  }
  markers.sort();
  return markers.map((p) => {
    const rec = markerProbeOne(p, opts);
    rec.sameBasenameCopies = copies.get(basename(rec.small)) || 0;
    return rec;
  });
}
/* THE POPULATION, PURE — `checked + excluded = eligible`, and the two absences are EXCLUSIONS and not
   passes: a keeper this box cannot reach is a check that examined nothing (§∅). A probe that found no
   marker is NOT_RUN; one whose every marker was excluded is NOT_APPLICABLE — it examined them and the
   keeper-side rule could not bind. Neither reports a number. */
function markerProbePopulation(recs) {
  const rows = recs || [];
  const byOutcome = {};
  for (const r of rows) byOutcome[r.outcome] = (byOutcome[r.outcome] || 0) + 1;
  const excluded = rows.filter((r) => MARKER_PROBE_EXCLUDED.includes(r.outcome)).length;
  const checked = rows.length - excluded;
  const resolved = rows.filter((r) => r.outcome === 'RESOLVED').length;
  const keeperSideChecksRun = rows.filter((r) => (r.keyed || []).some((k) => k === 'keptBytes' || k === 'keptHash')).length;
  /* THE RECORDED LEG'S OWN POPULATION, separate because it answers a weaker question than the criterion:
     it can refute a claim without the keeper and it can never resolve one. */
  const recordedRefuted = rows.filter((r) => r.recordedOutcome === 'refuted').length;
  const recordedConsistent = rows.filter((r) => r.recordedOutcome === 'consistent').length;
  const recordedBound = recordedRefuted + recordedConsistent;
  const unresolved = checked - resolved;
  let status, reason;
  if (!rows.length) {
    status = 'NOT_RUN';
    reason = 'no `.superseded` marker under the root — the probe examined nothing';
  } else if (!checked) {
    status = 'NOT_APPLICABLE';
    /* The contract reserves `result` for a criterion that bound, so the recorded leg's numbers travel in
       the reason: the exclusion is unchanged and the reader learns what WAS examined (§∅). */
    reason =
      `${rows.length} marker(s) found and every one excluded — the file or the keeper it names is not readable here, so the keeper-side rule bound on nothing` +
      (recordedBound
        ? `; the markers' own recorded keeper fields bound on ${recordedBound} of ${rows.length} and refuted none`
        : `; no marker records a keeper field either, so nothing about a keeper was examined`);
  } else if (unresolved) {
    status = 'SHORTFALL';
    reason = `${resolved} of ${checked} checked marker(s) resolve the keeper they name; ${unresolved} do not (each named in the report)`;
  } else {
    status = 'PASS';
    reason = null;
  }
  return { eligible: rows.length, checked, excluded, resolved, unresolved, keeperSideChecksRun, recordedBound, recordedRefuted, recordedConsistent, byOutcome, status, reason };
}
/* THE PRINTED BLOCK, PURE — the sentences a reader will actually see, so `--selftest` pins them. */
function markerProbeLines(recs) {
  const out = [];
  for (const r of recs || []) {
    out.push(`  ${r.outcome} — ${r.marker}`);
    if (r.detail) out.push(`    ${r.detail}`);
    out.push(`    keys recorded: ${r.keys && r.keys.length ? r.keys.join(', ') : 'NONE — no KEY: VALUE line parsed'}`);
    if (r.keeper) out.push(`    keeper named: ${r.keeper}${r.keeperBytes === null ? ' (not sizeable here)' : ` (${r.keeperBytes} B)`}`);
    if (r.keyed) out.push(`    ${markerKeyedPhrase(r.keyed)}`);
    if (r.recordedOutcome) out.push(`    recorded keeper leg: ${r.recordedOutcome} — ${r.recordedDetail}`);
    out.push(
      r.sameBasenameCopies >= 2
        ? `    pair: this basename occurs ${r.sameBasenameCopies} times under the root, so a walk forms the ambiguity this marker answers`
        : `    pair: this basename occurs ${r.sameBasenameCopies} time(s) under the root — a fold forms a pair at two or more, so no walk reaches this marker`
    );
  }
  return out;
}
/* ONE verdict for the probe, built and validated here so an invalid object throws instead of printing
   (§🧾). The criterion is pre-stated and it is the row's own question: does every marker a reader can
   check resolve the keeper it names? */
function markerProbeVerdict(recs, root) {
  const p = markerProbePopulation(recs);
  const v = Verdict.make({
    gate: 'trio-batch-markers',
    status: p.status,
    population: { checked: p.checked, eligible: p.eligible, excluded: p.excluded },
    criterion: { name: 'unresolved_markers', threshold: 0, unit: 'markers', direction: 'lte' },
    result:
      p.status === 'NOT_RUN' || p.status === 'NOT_APPLICABLE'
        ? null
        : {
            resolved: p.resolved,
            unresolved: p.unresolved,
            keeperSideChecksRun: p.keeperSideChecksRun,
            recordedBound: p.recordedBound,
            recordedRefuted: p.recordedRefuted,
            recordedConsistent: p.recordedConsistent,
            byOutcome: p.byOutcome
          },
    evidence: ['tools/trio-batch.mjs', `${root} (marker root)`],
    reason: p.reason,
    producedBy: gateProducer()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`trio-batch: marker verdict is invalid under verdict.js — ${chk.errors.join(' | ')}`);
  return v;
}
function defaultReadMarker(path) {
  // ENOENT is "no marker" — every other error propagates, because an unreadable marker is not an absent
  // one and the caller distinguishes them.
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
}
function defaultIsPrefixOf(smallPath, bigPath) {
  /* The superset check the owner's full-hashing ruling implies, done streaming rather than by slurping:
     these are capture files of hundreds of MB and the fold already sizes its children off free RAM, so
     reading two whole files to compare them would be the greedy-script failure the 8 GB rule exists to
     prevent. 1 MiB at a time, stopping at the first difference. */
  const CH = 1 << 20;
  const a = openSync(smallPath, 'r');
  try {
    const b = openSync(bigPath, 'r');
    try {
      const sa = fstatSync(a).size;
      const sb = fstatSync(b).size;
      if (sa > sb) return false;
      const ba = Buffer.allocUnsafe(CH);
      const bb = Buffer.allocUnsafe(CH);
      let off = 0;
      while (off < sa) {
        const want = Math.min(CH, sa - off);
        const ra = readSync(a, ba, 0, want, off);
        const rb = readSync(b, bb, 0, want, off);
        if (ra !== want || rb !== want) return false;
        if (!ba.subarray(0, want).equals(bb.subarray(0, want))) return false;
        off += want;
      }
      return true;
    } finally {
      closeSync(b);
    }
  } finally {
    closeSync(a);
  }
}
function dedupeStream(recs, opts = {}) {
  const byName = new Map();
  /* Order decides WHICH copy is kept, so it is not arbitrary: a path with no hidden segment wins over
     one that has (a staging copy must never displace the corpus file), then lexicographic for
     determinism. The dot-skip in the walk usually removes hidden copies before they reach here; this
     is what makes the choice right when they do — e.g. a `--src` pointed INSIDE a staging tree. */
  const hiddenPath = (r) =>
    String(r.full)
      .split(sep)
      .some((seg) => seg.startsWith('.') && seg.length > 1)
      ? 1
      : 0;
  for (const r of [...recs].sort((a, b) => hiddenPath(a) - hiddenPath(b) || String(a.full).localeCompare(String(b.full)))) {
    const k = basename(r.name || r.full);
    const seen = byName.get(k);
    if (!seen) {
      byName.set(k, { keep: r, dropped: [], conflict: null, excluded: [] });
      continue;
    }
    if (Number(seen.keep.bytes) === Number(r.bytes)) seen.dropped.push(r.full);
    else {
      /* The ambiguity, offered to the marker before it becomes a refusal. The SMALLER copy is the one
         that may carry the marker — a mid-write snapshot is shorter than the file that replaced it — so
         that is the only side consulted; a marker beside the longer copy would be claiming the recording
         was superseded by its own prefix. */
      const big = Number(seen.keep.bytes) > Number(r.bytes) ? seen.keep : r;
      const small = big === seen.keep ? r : seen.keep;
      const res = resolveSuperseded(small, big, opts);
      if (res.resolved) {
        seen.keep = big;
        seen.excluded.push({ path: small.full, bytes: small.bytes, reason: res.reason, keeper: big.full, keyed: res.keyed || null });
        continue;
      }
      seen.conflict = {
        name: k,
        kept: seen.keep.full,
        keptBytes: seen.keep.bytes,
        other: r.full,
        otherBytes: r.bytes,
        // null when no marker was offered at all; a sentence when one was and could not be trusted.
        markerUnknown: res.unknown || null,
        // null when nothing was parsed; otherwise which recorded fields the marker offered to be held to.
        markerKeyed: res.keyed || null
      };
    }
  }
  const kept = [];
  const dropped = [];
  const conflicts = [];
  // EXCLUDED is its own channel, never folded into `dropped`: a dropped file was a byte-identical copy
  // of something kept, while an excluded one is a DIFFERENT, shorter file that an owner ruling set
  // aside. Reporting them together would lose the reason, which is the only thing that makes the
  // exclusion legitimate (§∅ — name the absence).
  const excluded = [];
  for (const v of byName.values()) {
    kept.push(v.keep);
    dropped.push(...v.dropped);
    excluded.push(...(v.excluded || []));
    if (v.conflict) conflicts.push(v.conflict);
  }
  return { kept, dropped, conflicts, excluded };
}

/* ONE RECORDING UNDER TWO NAMES. `dedupeStream` groups by basename, so a copy whose start stamp differs
   passes it. Measured 2026-12-19: the archive holds the ring files of 2026-10-14 under 06:31:18 and
   21:41:18, byte for byte. The fold read both, OxyDex counted 49,124 samples in place of 24,562, and it
   gave no epoch.
   Only files of ONE size are read, and only a full content hash calls them copies. The copy that stays
   is the one whose name stamp lies nearest the record's own start. A file that cannot be read stays. */
function nameStampMs(name) {
  const m = /(?:^|_)(\d{4})(\d{2})(\d{2})_?(\d{2})(\d{2})(\d{2})(?=_|\.)/.exec(basename(String(name)));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}
function dropContentTwins(recs, hash = sha256File) {
  const off = (r) => {
    const at = nameStampMs(r.name || r.full);
    return at === null || !Number.isFinite(r.t0) ? Infinity : Math.abs(at - r.t0);
  };
  const nearer = (a, b) => {
    const x = off(a);
    const y = off(b);
    if (x !== y) return x < y ? a : b;
    return String(a.full) <= String(b.full) ? a : b;
  };
  const bySize = new Map();
  for (const r of recs) bySize.set(Number(r.bytes), [...(bySize.get(Number(r.bytes)) || []), r]);
  const twins = [];
  const gone = new Set();
  for (const [bytes, same] of bySize) {
    if (same.length < 2 || !(bytes > 0)) continue;
    const byHash = new Map();
    for (const r of same) {
      let h;
      try {
        h = hash(r.full);
      } catch {
        continue;
      }
      const keep = byHash.get(h);
      if (!keep) {
        byHash.set(h, r);
        continue;
      }
      const k = nearer(keep, r);
      const d = k === keep ? r : keep;
      byHash.set(h, k);
      gone.add(d);
      twins.push({ path: d.full, keeper: k.full });
    }
  }
  return { kept: recs.filter((r) => !gone.has(r)), twins };
}

const nights = new Map();
const bump = (key) => {
  if (!nights.has(key)) nights.set(key, { key, ecg: [], acc_h10: [], ppg: [], acc_ver: [], gyro: [], magn: [], oxy: [], o2ppg: [], muse: [] });
  return nights.get(key);
};

// RECURSE: the Polar Sensor Logger corpus is one FLAT folder, but the capture-host daemon writes one
// SUBDIRECTORY PER NIGHT (plus a `stored/` dir of onboard .dat backups). Walk the tree so both layouts

// ingest from the same `--src` — the regexes match on the BASENAME, and `readdirSync(recursive:true)`
// on a flat folder still returns bare filenames, so this is back-compat for the Polar corpus.
/* HIDDEN DIRECTORIES ARE NOT CAPTURE TREES — and the skip SAYS SO, by name. Five staging copies at a
   corpus root (`.mrr-full-hrn`, `.stage-respacc-papers`, `.mrr-10`, `.mrr-eve-test`, `.mrr-pilot-hrn`)
   were silently ingested as extra sessions on 2026-09-22. This is HYGIENE, not the mechanism: a copy in
   `staging/` or `backup-2026-06/` carries no leading dot and is caught by the de-dup rule above, which
   is the actual guarantee. A SILENT skip would be the same defect one directory over, so every skipped
   directory is printed — an unprinted one would have hidden exactly the five dirs that caused this. */
const popBefore = snapshotNights(SRC);

/* THE POPULATION THE FOLD READ — the source root, not the output. `OUT` grows by design here, so a
   verdict over it would red on a healthy run; `SRC` must hold still, and a capture writing a new night
   into it mid-fold is the movement worth refusing. The status labels MOVEMENT, never coverage.
   EVERY EXIT THAT PLANNED A POPULATION REPORTS IT: `--dry-run` returns before the batch summary, so a
   plan printed its night list and said nothing about the population it planned over. */
const publishPopulation = (planned) => {
  const population = populationVerdict(popBefore, snapshotNights(SRC), { tool: 'tools/trio-batch.mjs', evidence: ['tools/trio-batch.mjs'] });
  console.log(
    `population    : ${popBefore.n} night(s) under the source root \u00b7 ${planned} planned \u00b7 movement ${population.status}` + (population.reason ? ` \u2014 ${population.reason}` : '')
  );
  const populationRule = ruleLine(population);
  if (populationRule) console.log(populationRule);
  console.log('POPULATION ' + JSON.stringify(population));
};
const skippedDirs = new Set();
// Files whose name carries a stamp field the owner refused — counted and named, never dropped silently.
const refusedStamps = [];
for (const rel of readdirSync(SRC, { recursive: true })) {
  const name = basename(rel);
  const full = join(SRC, rel);
  /* Only DIRECTORY segments are named: a hidden FILE (`.trio-stamp`, a `.…PPG.txt.Ll1fHj` temp) is
     never a capture, and listing it would make the line claim a directory that does not exist — the
     message must be as honest as the skip. Hidden files are dropped silently; directories are named. */
  const segs = String(rel).split(sep);
  const hiddenDir = segs.slice(0, -1).find((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..');
  if (hiddenDir) {
    skippedDirs.add(hiddenDir);
    continue;
  }
  if (segs[segs.length - 1].startsWith('.')) continue;
  let st;
  try {
    st = statSync(full);
  } catch {
    continue;
  }
  if (!st.isFile()) continue;

  // Polar streams — normalize BOTH the Polar Sensor Logger and capture-host layouts to {dev, stream, t0}
  // (dev ∈ {H10, Sense}, stream ∈ {ECG, ACC, PPG, GYRO, MAGN}) before the shared routing below.
  let dev = null;
  let stream = null;
  let t0 = null;
  let m = RE_POLAR.exec(name);
  if (m) {
    dev = m[1];
    t0 = parse8_6(m[3], m[4]);
    stream = m[5];
  } else if ((m = RE_POLAR_CH.exec(name))) {
    dev = m[1] === 'VeritySense' ? 'Sense' : m[1];
    t0 = parse14(m[3]);
    stream = m[4] === 'MAG' ? 'MAGN' : m[4];
  }
  if (dev && t0 === null) {
    refusedStamps.push(name);
    continue;
  }
  if (dev) {
    const rec = anchoredRec({ name, full, t0, bytes: st.size, dev, stream });
    const n = bump(nightKeyOf(rec.t0));
    if (dev === 'H10' && stream === 'ECG') n.ecg.push(rec);
    else if (dev === 'H10' && stream === 'ACC') n.acc_h10.push(rec);
    else if (dev === 'Sense' && stream === 'PPG') n.ppg.push(rec);
    else if (dev === 'Sense' && stream === 'ACC') n.acc_ver.push(rec);
    else if (dev === 'Sense' && stream === 'GYRO') n.gyro.push(rec);
    else if (dev === 'Sense' && stream === 'MAGN') n.magn.push(rec);
    continue;
  }
  // O2Ring vendor CSV — Polar-Sensor-Logger-style "O2Ring …_<14>.csv" OR capture-host "Wellue_O2Ring-S_…_SPO2.csv".
  m = RE_O2.exec(name) || RE_O2_CH.exec(name);
  if (m) {
    t0 = parse14(m[1]);
    if (t0 === null) {
      refusedStamps.push(name);
      continue;
    }
    const rec = anchoredRec({ name, full, t0, bytes: st.size, dev: 'O2Ring', stream: 'SPO2', kind: 'csv', stamp: m[1] });
    bump(nightKeyOf(rec.t0)).oxy.push(rec);
    continue;
  }
  // O2Ring finger plethysmogram → PpgDex's FINGER site (not OxyDex: it is an optical waveform, and
  // OxyDex consumes the 1 Hz SpO2 summary). Checked BEFORE the _SPO2/_STORED patterns cannot match it,
  // but kept adjacent so the three O2Ring streams read as one group.
  m = RE_O2_PPG_CH.exec(name);
  if (m) {
    t0 = parse14(m[1]);
    if (t0 === null) {
      refusedStamps.push(name);
      continue;
    }
    const rec = anchoredRec({ name, full, t0, bytes: st.size, dev: 'O2Ring', stream: 'PPG', kind: 'txt', stamp: m[1] });
    bump(nightKeyOf(rec.t0)).o2ppg.push(rec);
    continue;
  }
  // Muse S forehead optics → PpgDex's FOREHEAD site. Its rows carry ISO host stamps, so `startOf` and
  // `endOf` read its window from content exactly as they read a Polar stream.
  m = RE_MUSE_CH.exec(name);
  if (m) {
    t0 = parse14(m[1]);
    if (t0 === null) {
      refusedStamps.push(name);
      continue;
    }
    const rec = anchoredRec({ name, full, t0, bytes: st.size, dev: 'Muse', stream: 'RAW', kind: 'txt', stamp: m[1] });
    bump(nightKeyOf(rec.t0)).muse.push(rec);
    continue;
  }
  // O2Ring onboard binary — bare "<14>.dat" OR capture-host "Wellue_O2Ring-S_…_STORED.dat".
  const storedStamp = storedRingStamp(name);
  const datStamp = storedStamp ?? RE_O2_DAT.exec(name)?.[1];
  if (datStamp) {
    t0 = parse14(datStamp);
    if (t0 === null) {
      refusedStamps.push(name);
      continue;
    }
    // a .dat keeps the name: `startOf` returns null for it, and `endOf` derives its end FROM t0
    const rec = anchoredRec({ name, full, t0, bytes: st.size, dev: 'O2Ring', stream: 'SPO2', kind: 'dat', stamp: datStamp, stored: storedStamp !== null });
    bump(nightKeyOf(rec.t0)).oxy.push(rec);
  }
}

/* PREFER THE VENDOR CSV when the same session is present as BOTH files. The O2Ring writes the CSV and
   the .dat for one recording under the same 14-digit stamp, and they carry the same samples (the brief
   pins it: 24,040 rows, zero mismatches on SpO₂/pulse/motion). Keep the CSV — it is the corpus's
   established provenance — and drop its .dat twin, so one recording never appears as two anchors. */
if (skippedDirs.size) {
  console.log(`\n  skipped ${skippedDirs.size} hidden directory/ies under --src (not capture trees): ${[...skippedDirs].sort().join(', ')}`);
}
/* REFUSED, NOT DROPPED. `DexClock.fileStamp` returns null where the old slices returned a rolled
   instant, so this line is the whole visible difference between a stamp that cannot be read and a
   night silently anchored eighteen months from the recording. A capture whose name matches a stream
   regex but whose stamp field is not a time is a defect in the capture, and it is named. */
if (refusedStamps.length) {
  const shown = [...refusedStamps].sort().slice(0, 6);
  console.log(
    `\n  refused ${refusedStamps.length} file(s) whose filename stamp field is not a readable time (DexClock.fileStamp): ${shown.join(', ')}` +
      (refusedStamps.length > 6 ? ` … +${refusedStamps.length - 6} more` : '')
  );
}

/* THE STORED RING FILE JOINS A NIGHT ONLY WHERE NO RING CSV COVERS ITS TIME. It runs
   BEFORE the de-duplication: two copies of one stored file with different sizes would refuse the whole
   night there, also a night whose ring CSV makes both copies redundant. Each file left out is printed. */
{
  const ringCsvs = [...nights.values()].flatMap((n) => n.oxy.filter((r) => r.kind === 'csv'));
  for (const n of nights.values()) {
    if (!n.oxy.some((r) => r.stored)) continue;
    const s = splitStoredRing(n.oxy, ringCsvs, ivOfRec);
    n.oxy = s.kept;
    for (const w of s.out)
      console.log(
        `  stored ring file: ${n.key}: ${w.rec.name} left out — ` +
          (w.reason === 'ring-csv-overlaps' ? `a ring CSV covers ${(w.overlapMs / 3600e3).toFixed(1)} h of its ${(w.spanMs / 3600e3).toFixed(1)} h` : 'it holds no samples this fold can read')
      );
    // A night that held only such a file was never a night of this fold, so it gets no verdict row.
    if (Object.values(n).every((v) => !Array.isArray(v) || !v.length)) nights.delete(n.key);
  }
}

/* Applied once, after the walk, to every stream list of every night — before any planning reads a
   session count, an overlap or a byte total, all of which a duplicate inflates. */
const DEDUPE_LISTS = ['ecg', 'acc_h10', 'ppg', 'acc_ver', 'gyro', 'magn', 'oxy', 'o2ppg', 'muse'];
const emptyEntries = [];
for (const n of nights.values()) {
  n.dropped = [];
  n.conflicts = [];
  n.excluded = [];
  n.twins = [];
  n.empty = [];
  for (const list of DEDUPE_LISTS) {
    if (!Array.isArray(n[list])) continue;
    /* BEFORE the de-duplication, never after. `dedupeStream` compares sizes, and a zero sorts as the
       smallest real file, so an empty copy could win or lose a comparison it never belonged in — the
       lesson `tools/tch-four-corner-census.mjs` records for its own picker. */
    const pe = partitionEmpty(n[list]);
    if (pe.empty.length) {
      n[list] = pe.kept;
      for (const r of pe.empty) {
        n.empty.push({ path: r.full, role: list });
        emptyEntries.push({ night: n.key, role: list });
      }
    }
    if (n[list].length < 2) continue;
    const { kept, dropped, conflicts, excluded } = dedupeStream(n[list]);
    const tw = dropContentTwins(kept);
    n[list] = tw.kept;
    n.twins.push(...tw.twins);
    n.dropped.push(...dropped);
    n.conflicts.push(...conflicts);
    n.excluded.push(...(excluded || []));
  }
}
EMPTY_INPUTS = emptySummary(emptyEntries);
const dupNights = [...nights.values()].filter((n) => n.dropped.length);
const conflictNights = [...nights.values()].filter((n) => n.conflicts.length);
if (dupNights.length) {
  const files = dupNights.reduce((t, n) => t + n.dropped.length, 0);
  console.log(`\n  de-duplicated: ${files} file(s) across ${dupNights.length} night(s) were the SAME recording ingested twice — one copy kept per basename`);
  for (const n of dupNights.slice(0, 6)) console.log(`    ${n.key}: ${n.dropped.length} dropped, e.g. ${n.dropped[0]}`);
  if (dupNights.length > 6) console.log(`    … +${dupNights.length - 6} more night(s)`);
}
for (const n of nights.values())
  for (const w of n.twins) console.log(`  content copy: ${n.key}: ${basename(w.path)} holds the same bytes as ${basename(w.keeper)} under another start stamp — left out`);
/* EXCLUDED BY AN OWNER RULING, printed with its reason and its keeper. Separate from the de-duplicated
   line above because the two are different claims: a dropped file was byte-identical to what was kept, an
   excluded one is a shorter DIFFERENT file whose marker says it was superseded — and its exclusion is
   legitimate only because the reason travels with it (§∅). Counted, never silent. */
const excludedNights = [...nights.values()].filter((n) => (n.excluded || []).length);
if (excludedNights.length) {
  const files = excludedNights.reduce((t, n) => t + n.excluded.length, 0);
  console.log(`\n  superseded: ${files} file(s) across ${excludedNights.length} night(s) EXCLUDED by a \`.superseded\` marker — the keeper folds, the marker's reason is printed`);
  /* AND WHAT THE EXCLUSION WAS CHECKED AGAINST, per file and in aggregate. Without this the two keying
     checks are invisible: a marker carrying neither field prints the same successful-looking line as one
     held to a recorded path and size. */
  console.log(`    ${markerKeyingLine(markerKeying(excludedNights.flatMap((n) => n.excluded)))}`);
  for (const line of markerExclusionLines(excludedNights)) console.log(line);
}
/* EMPTY, UNDER ITS OWN NAME. Separate from the two lines above because the claim differs again: a
   dropped file was byte-identical to a keeper, an excluded one was superseded, and an empty one holds
   no samples at all. Printed per night by ROLE, so a reader sees WHICH stream the night lost. */
const emptyNights = [...nights.values()].filter((n) => (n.empty || []).length);
if (emptyNights.length) {
  const files = emptyNights.reduce((t, n) => t + n.empty.length, 0);
  console.log(
    `\n  empty: ${files} file(s) across ${emptyNights.length} night(s) hold ZERO BYTES — a file with no samples is not a short session, so it leaves the stream lists here under its own name and never as a non-concurrent drop (∅)`
  );
  for (const n of emptyNights.slice(0, 6)) console.log(`    ${n.key}: ${emptyRoleLine(n.empty)}`);
  if (emptyNights.length > 6) console.log(`    … +${emptyNights.length - 6} more night(s)`);
}
for (const n of conflictNights) {
  for (const c of n.conflicts)
    console.log(
      `  ✗ ${n.key}: ${c.name} exists twice with DIFFERENT sizes (${c.keptBytes} vs ${c.otherBytes}) — which bytes are the recording is ambiguous; night REFUSED\n      ${c.kept}\n      ${c.other}` +
        /* A marker that was TRIED and did not hold is part of this refusal, not a separate
           event: without it a reader sees "ambiguous" and writes another marker, which is the
           one that already failed. UNKNOWN per §🧾 — examined and undecided, not unexamined. */
        (c.markerUnknown ? `\n      ⚠️ UNKNOWN: ${c.markerUnknown}` : '')
    );
}

for (const n of nights.values()) {
  const csvStamps = new Set(n.oxy.filter((r) => r.kind === 'csv').map((r) => r.stamp));
  n.oxy = n.oxy.filter((r) => r.kind !== 'dat' || !csvStamps.has(r.stamp));
}

/* END-STAMP — the last wall-clock stamp in a stream file, read from a 64 KB TAIL (never the whole
   file: a PPG waveform is ~350 MB). Gives each recording a real [t0, tEnd] window. */
function endOf(rec) {
  /* O2Ring .dat: a binary with NO text stamps, so the tail-scan below finds nothing. It records at
     1 Hz, so tEnd = t0 + (records × 1000 ms). Read the whole file — a .dat is ~75 KB, not a waveform.
     FRAMING ONLY (`ringDataEnd` in o2ring-dat-timefit.mjs says where the samples end): the VALUE decode — SpO₂, pulse,
     the motion×2 scale, the timestamps — stays single-sourced in oxydex-dsp.js decodeO2RingBinToCSV,
     which is what actually parses this file downstream. The planner never loads the DSP realm (see
     LAZY above), so it counts records rather than decoding them. */
  if (rec.kind === 'dat') {
    try {
      const n = ringSeconds(readFileSync(rec.full));
      return n ? rec.t0 + n * 1000 : null;
    } catch {
      return null;
    }
  }
  const fd = openSync(rec.full, 'r');
  try {
    const size = statSync(rec.full).size;
    const n = Math.min(65536, size);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, size - n);
    const lines = buf
      .toString('utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      const first = lines[i].split(/[;,]/)[0].trim();
      // Polar: 2026-06-13T20:44:50.123 (ISO, no zone → components verbatim, Clock Contract rule 3)
      let m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(first);
      if (m) return utc(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
      // O2Ring: 21:09:52 03/05/2026 (HH:MM:SS DD/MM/YYYY → rule 4, preferDMY)
      m = /^(\d{2}):(\d{2}):(\d{2})\s+(\d{2})\/(\d{2})\/(\d{4})/.exec(first);
      if (m) return utc(+m[6], +m[5], +m[4], +m[1], +m[2], +m[3]);
    }
  } catch {
    /* unreadable tail → fall through to the size estimate */
  } finally {
    closeSync(fd);
  }
  return null;
}
function windowOf(rec) {
  if (rec._win) return rec._win;
  const tEnd = endOf(rec);
  rec._win = { t0: rec.t0, tEnd: tEnd != null && tEnd > rec.t0 ? tEnd : rec.t0 };
  return rec._win;
}

/* ── MERGED SESSION INTERVALS ────────────────────────────────────────────────────────────────
   A night is not one file per stream. This box reconnects constantly — 07-24 wrote 8 ECG, 164 PPG
   and 153 SpO2 session files for a single night — so asking "which ONE file overlaps the anchor"
   measures the wrong thing entirely. Measured over the 2026-07-16..25 corpus, the best single-file
   three-way overlap versus the union of merged sessions:

     07-16  0.66 h vs  1.76 h      07-21  2.35 h vs  3.92 h
     07-17  1.00 h vs  3.59 h      07-22  1.07 h vs  4.75 h
     07-18  1.47 h vs 11.38 h      07-23  0.58 h vs  2.57 h   <- rejected, had 2.6 h
     07-19  3.35 h vs  8.54 h      07-24  0.45 h vs  2.91 h   <- rejected, had 2.9 h
     07-20  1.06 h vs  5.53 h      07-25  0.58 h vs  2.71 h   <- rejected, had 2.7 h

   Three of ten nights were discarded despite having ~3 h of genuine simultaneous tri-device
   recording, and 07-18 folded 1.47 h of the 11.38 h it actually had. Worse than the waste: the
   single-file rule always keeps the LONGEST CONTINUOUS session, which is by construction the
   calmest, least-interrupted stretch of the night. Every statistic downstream — the sigma
   distributions, the three-cornered hat — was therefore computed on a subsample selected for being
   artifact-free. That is a bias, not a sampling choice, and it gets worse the churnier the box gets.
   */
/* The interval rule (`mergeIv` / `ivIntersect` / `ivSpan`) and the concurrent-set rule live in
   `trio-anchor.mjs`, so a second tool imports this fold's answer instead of re-deriving it. A record's
   window is `windowOf` here; `recIv` merges records through it. */
function ivOfRec(rec) {
  const w = windowOf(rec);
  return [w.t0, w.tEnd];
}
const recIv = (recs) => mergeIv(recs.map(ivOfRec));

/* Every record of a stream that touches the night's merged anchor window — not the single best one.
   A record contributing zero overlap is still dropped (a daytime capture is not this night's sleep),
   so the concurrency guarantee the original comment insists on is preserved: what changes is that
   concurrency is now judged against the whole anchor, and ALL concurrent sessions are kept. */
const concurrentSet = (arr, anchorIv, label, key, minOverlapH) => {
  const c = concurrentWith(arr, anchorIv, ivOfRec);
  if (!c) return null;
  const kept = c.kept;
  const ovMs = c.overlapMs;
  const H = (ms) => (ms / 3600e3).toFixed(1);
  if (ovMs < minOverlapH * 3600e3) {
    console.log(`    \u2717 ${key}: ${label} — NO concurrent recording (merged overlap ${H(ovMs)} h < ${minOverlapH} h) — night rejected`);
    return null;
  }
  const dropped = arr.length - kept.length;
  if (dropped) console.log(`    \u00b7 ${key}: ${label} — ${kept.length} concurrent session(s), ${H(ovMs)} h merged; skipped ${dropped} non-concurrent`);
  else console.log(`    \u00b7 ${key}: ${label} — ${kept.length} concurrent session(s), ${H(ovMs)} h merged`);
  return kept.sort((a, b) => windowOf(a).t0 - windowOf(b).t0);
};

/* ── 3 · plan ────────────────────────────────────────────────────────────── */
let plan = [...nights.values()].sort((a, b) => a.key.localeCompare(b.key));
// A night whose inputs are AMBIGUOUS never reaches the planner: printing the refusal and then folding
// it anyway would be the loudest possible way to ship a guess (§∅ — a discontinuity refuses).
plan = plan.filter((n) => !(n.conflicts && n.conflicts.length));
if (ONLY.length) plan = plan.filter((n) => ONLY.includes(n.key));

// The worker's hard floor is 1000 s of simultaneous coverage (sensor-trio-worker.js:307). Require
// MIN_HOURS of genuine three-way overlap here so a night that cannot make that floor never ships.
const trio = [];
for (const n of plan) {
  // Anchor on the O2Ring. It used to be true that the ring "is always the sleep session" — it is not
  // any more (the box records through the day and the ring is worn for it), which is why the
  // nocturnal gate below exists rather than relying on the anchor to mean night.
  // Rank by recorded DURATION, not bytes: bytes stopped being comparable once .dat joined CSV as an
  // oxy candidate (a binary .dat is ~10× denser than the same session's CSV, so a short daytime CSV
  // would outweigh a full night's .dat). Duration is what "the sleep session" actually means.
  // ANCHOR = every O2Ring session of the night, merged. The ring is still the anchor for the same
  // reason as before (it is always the sleep session, never a daytime capture) — but it is also the
  // most fragmented stream on this box (153-324 SpO2 files a night, longest single 0.57 h), so
  // anchoring on its longest SINGLE file capped the entire fold at that file's length. That is why
  // OxyDex contributed 14 epochs to a night where ECGDex contributed 78.
  const anchorIv = recIv(n.oxy);
  if (!anchorIv.length) {
    console.log(`  ⊘ ${n.key} — not a trio night (no O2Ring anchor)`);
    nightVerdict(n.key, 'NOT_APPLICABLE', {
      offered: GATE_LEGS.filter((l) => n[{ oxy: 'oxy', ecg: 'ecg', ppg: 'ppg', accH10: 'acc_h10', accVer: 'acc_ver', gyro: 'gyro', magn: 'magn', o2ppg: 'o2ppg', muse: 'muse' }[l]]?.length).length,
      judged: 0,
      reason: 'not a trio night — no O2Ring anchor; the gate judges nothing without one'
    });
    continue;
  }
  const pick = {
    key: n.key,
    oxy: n.oxy.slice().sort((a, b) => windowOf(a).t0 - windowOf(b).t0),
    ecg: concurrentSet(n.ecg, anchorIv, 'ECG', n.key, MIN_OVERLAP),
    accH10: concurrentSet(n.acc_h10, anchorIv, 'H10 ACC', n.key, 0),
    ppg: concurrentSet(n.ppg, anchorIv, 'PPG', n.key, MIN_OVERLAP),
    accVer: concurrentSet(n.acc_ver, anchorIv, 'Verity ACC', n.key, 0),
    gyro: concurrentSet(n.gyro, anchorIv, 'GYRO', n.key, 0),
    magn: concurrentSet(n.magn, anchorIv, 'MAGN', n.key, 0),
    /* The O2Ring's own pleth, held to the SAME concurrency rule as the Verity's — it has to overlap
       the ring's SpO2 anchor to be this night's sleep, or a 15:00 nap joins the record.
       MIN_OVERLAP 0, like the IMU companions: this stream is a SECOND optical opinion, not a
       precondition for the night, so a short finger session should contribute what it has rather than
       be dropped — and unlike ECG/PPG it gates nothing downstream. */
    o2ppg: concurrentSet(n.o2ppg, anchorIv, 'O2Ring PPG', n.key, 0),
    /* The forehead is a THIRD optical opinion under the same rule as the finger: it must overlap the
       ring's anchor to be this night's sleep, and MIN_OVERLAP 0 lets a short headband session give what
       it has. It gates nothing downstream, so a night with no Muse file plans exactly as before. */
    muse: concurrentSet(n.muse, anchorIv, 'Muse optics', n.key, 0)
  };
  const have = [pick.ecg && 'ECG', pick.ppg && 'PPG', pick.oxy.length && 'SpO2'].filter(Boolean);
  const offeredLegs = GATE_LEGS.filter(
    (l) => (l === 'oxy' ? n.oxy : n[{ ecg: 'ecg', ppg: 'ppg', accH10: 'acc_h10', accVer: 'acc_ver', gyro: 'gyro', magn: 'magn', o2ppg: 'o2ppg', muse: 'muse' }[l]])?.length
  ).length;
  const judgedLegs = GATE_LEGS.filter((l) => pick[l] && pick[l].length).length;
  /* THREE IS A FUSION PRECONDITION, NOT A DATA ONE (POOLED-CLOCK-FIT-FOLLOWUPS §4).
     `tch-multinight` needs a genuine three-way overlap, so this tool has always required one. The
     CLOCK FIT needs no such thing — it consumes CPAP anchors plus whatever wearable channels exist,
     and each node's export is full-length however little the three coincide. So a rule that exists
     for the fusion path was silently bounding the clock-fit corpus.
     Measured over the whole capture tree: 42 nights are dropped here, and every one of them HAS
     CPAP data. That is not the 4 the brief estimated — it is more than the 36-night corpus itself.
     `--allow-partial` admits them; default OFF, so every existing analysis is byte-unchanged. */
  if (have.length < (ALLOW_PARTIAL ? 1 : 3)) {
    console.log(`  ⊘ ${n.key} — not a concurrent trio night (have: ${have.join('+') || 'none'})`);
    // NO `result` — the validator refuses one on NOT_APPLICABLE (the criterion does not bind, so
    // nothing was measured). The legs ride in the reason, where they already were. ⚠️ This CRASHED the
    // tool on every non-trio night (measured 2026-09-22 re-folding 2026-08-24): the selftest above
    // builds a NOT_APPLICABLE with no result and passed, so the assertion covered a shape the real
    // call site never used — `the-named-suite-is-not-the-spec`, one line apart.
    nightVerdict(n.key, 'NOT_APPLICABLE', {
      offered: offeredLegs,
      judged: judgedLegs,
      reason: `not a concurrent trio night — have ${have.join('+') || 'none'}, the run requires ${ALLOW_PARTIAL ? 1 : 3}`
    });
    continue;
  }
  if (ALLOW_PARTIAL && have.length < 3) console.log(`    · ${n.key}: PARTIAL night — ${have.join('+')} only; fittable for the clock, NOT a fusion trio`);
  // The gate is the genuine THREE-WAY intersection of the merged sets, not the smaller of two
  // pairwise overlaps — the previous form could pass a night where ECG and PPG each overlapped the
  // ring but at different times.
  /* The sleep window is the intersection of the legs that EXIST with the ring anchor. With both
     ECG and PPG present this is byte-identical to the previous `ECG ∩ PPG ∩ anchor`; with one
     missing it degrades to the pair, and with both missing to the anchor's own nocturnal blocks —
     rather than intersecting with an empty set and silently losing the night. */
  const legIv = [pick.ecg, pick.ppg].filter((l) => l && l.length).map(recIv);
  const threeIvAll = legIv.reduce(function (acc, l) {
    return ivIntersect(acc, l);
  }, anchorIv);
  // ONE NIGHT IS ONE SLEEP, NOT EVERYTHING THAT SHARES A DATE KEY. Merging every session of the
  // night restored the data the single-file rule threw away — but it also let a DAYTIME ring
  // capture into the anchor, and the ECG/PPG sets are chosen against the anchor, so the daytime
  // hours came with it: OxyDex records came out 21.6 h and 14.6 h long, spanning an 8 h hole. That
  // is precisely the "12:14 daytime ECG paired with an overnight PPG" failure the original
  // single-file rule existed to prevent, reintroduced from the other side.
  //
  // So: cluster the three-way blocks, split wherever they are separated by more than SLEEP_GAP_H of
  // no concurrent recording, and keep the LONGEST cluster. Within it every session still merges —
  // reconnect churn is minutes, never hours, so this splits day from night without ever splitting a
  // night from itself.
  const SLEEP_GAP_H = 4;
  const clusters = [];
  for (const b of threeIvAll) {
    const last = clusters[clusters.length - 1];
    if (last && b[0] - last[last.length - 1][1] <= SLEEP_GAP_H * 3600e3) last.push(b);
    else clusters.push([b]);
  }
  // Rank by NOCTURNAL span first, total span only as the tie-break. "Longest" alone picks wrong the
  // day a 5 h awake stretch outlasts a 4 h sleep — and the whole point of clustering is to separate
  // day from night, so the ranking should be about time-of-day, not size.
  const chosen = clusters.sort((x, y) => (KEEP_DAYTIME ? ivSpan(y) - ivSpan(x) : nocturnalMs(y) - nocturnalMs(x) || ivSpan(y) - ivSpan(x)))[0] || [];
  // MOSTLY NOCTURNAL, or it is not this night's sleep — applied PER BLOCK, so the gate TRIMS the
  // daytime out of a mixed cluster instead of admitting or rejecting the whole thing. See
  // `nocturnalBlocks` for the 2026-07-26 cluster that motivated it.
  const threeIv = KEEP_DAYTIME ? chosen : nocturnalBlocks(chosen);
  const bh = (h) => `${String(h).padStart(2, '0')}:00`;
  const hhmm = (ms) => {
    const d = new Date(ms);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  };
  if (!threeIv.length) {
    // Nothing survived the trim: this date key holds daytime captures only. Report it as the whole
    // window it was, so the message still names what got rejected.
    const chosenH = ivSpan(chosen) / 3600e3;
    const chosenNoct = nocturnalMs(chosen) / 3600e3;
    const w = chosen.length ? [chosen[0][0], chosen[chosen.length - 1][1]] : null;
    console.log(
      `  ⊘ ${n.key} — NOT NOCTURNAL: ${w ? `${hhmm(w[0])}→${hhmm(w[1])}, ` : ''}only ${chosenNoct.toFixed(1)} h of ` +
        `${chosenH.toFixed(1)} h (${chosenH > 0 ? ((chosenNoct / chosenH) * 100).toFixed(0) : 0}%) inside ${bh(BAND_A)}–${bh(BAND_B)} — ` +
        `no block is majority-nocturnal (pass --keep-daytime to fold it anyway)`
    );
    nightVerdict(n.key, 'FAIL', {
      offered: offeredLegs,
      judged: judgedLegs,
      result: { spanH: +chosenH.toFixed(2), nocturnalH: +chosenNoct.toFixed(2), legs: have },
      reason: `NOT NOCTURNAL — only ${chosenNoct.toFixed(1)} h of ${chosenH.toFixed(1)} h inside ${bh(BAND_A)}–${bh(BAND_B)}; no block is majority-nocturnal`
    });
    continue;
  }
  const ov = ivSpan(threeIv) / 3600e3;
  const noctH = nocturnalMs(threeIv) / 3600e3;
  const noctFrac = ov > 0 ? noctH / ov : 0;
  // NO SILENT CAPS (CLAUDE.md): say what the trim dropped, block by block, before the overlap gate —
  // a night that fails MIN_OVERLAP *because* of the trim must show why, not just report a small number.
  const trimmed = chosen.filter((b) => !threeIv.includes(b));
  if (trimmed.length) {
    const shed = ivSpan(trimmed) / 3600e3;
    console.log(
      `    · ${n.key}: trimmed ${trimmed.length} non-nocturnal block(s), ${shed.toFixed(1)} h ` +
        `(${trimmed.map((b) => `${hhmm(b[0])}→${hhmm(b[1])}`).join(', ')}) — daytime is not this night's sleep`
    );
  }
  if (ov < MIN_OVERLAP) {
    console.log(`  ⊘ ${n.key} — three-way merged overlap ${ov.toFixed(1)} h < ${MIN_OVERLAP} h${trimmed.length ? ' (after the nocturnal trim above)' : ''}`);
    nightVerdict(n.key, 'FAIL', {
      offered: offeredLegs,
      judged: judgedLegs,
      result: { overlapH: +ov.toFixed(2), nocturnalFrac: +noctFrac.toFixed(3), legs: have },
      reason: `three-way merged overlap ${ov.toFixed(1)} h < ${MIN_OVERLAP} h${trimmed.length ? ' after the nocturnal trim' : ''}`
    });
    continue;
  }
  if (clusters.length > 1) {
    const shed = (ivSpan(threeIvAll) - ivSpan(chosen)) / 3600e3;
    console.log(`    · ${n.key}: ${clusters.length} concurrent blocks >${SLEEP_GAP_H} h apart — keeping the longest, shedding ${shed.toFixed(1)} h (daytime)`);
  }
  // Every stream is now clipped to the sleep window: a session that does not touch it is not part of
  // this night, whatever its date key says.
  const inSleep = (l) => (l ? l.filter((r) => ivSpan(ivIntersect(recIv([r]), threeIv)) > 0) : l);
  pick.oxy = inSleep(pick.oxy);
  pick.ecg = inSleep(pick.ecg);
  pick.ppg = inSleep(pick.ppg);
  pick.accH10 = inSleep(pick.accH10);
  pick.o2ppg = inSleep(pick.o2ppg);
  pick.muse = inSleep(pick.muse);
  pick.accVer = inSleep(pick.accVer);
  pick.gyro = inSleep(pick.gyro);
  pick.magn = inSleep(pick.magn);
  console.log(
    `  ✓ ${n.key} — ${have.length < 3 ? 'PARTIAL (' + have.join('+') + ')' : 'concurrent trio'}, ${ov.toFixed(1)} h ${have.length < 3 ? 'overlap' : 'three-way overlap'} (merged sessions)` +
      (KEEP_DAYTIME ? '' : `, ${(noctFrac * 100).toFixed(0)}% nocturnal`)
  );
  nightVerdict(n.key, 'PASS', {
    offered: offeredLegs,
    judged: judgedLegs,
    result: { overlapH: +ov.toFixed(2), nocturnalFrac: +noctFrac.toFixed(3), legs: have, partial: have.length < 3 },
    evidence: legEvidence(pick)
  });
  trio.push(pick);
}
// the run-level object; on a dry run it is computed and printed under --json but not written
const gateRun = writeVerdicts(nightVerdicts, { dry: DRY });
/* The line names the FILE, so only the process that owns the file may print it. A child's own line
   would read `1 folded` and point at a path it no longer writes, and a failing child's tail is exactly
   where a reader goes looking for the run (`childReport` quotes the last 12 lines on a non-zero exit). */
if (!DRY && !CHILD) console.log(gateVerdictLine(gateRun, join(OUT, 'trio-batch-verdicts.json')));

/* The order the POOL CONSUMES the plan in — see `OLDEST_FIRST`. A pure comparator over the night
   keys, because the dispatch that uses it needs a capture corpus and a process pool and is therefore
   unreachable from `--selftest`; a key is `YYYY-MM-DD`, so lexicographic IS chronological. It copies
   rather than sorting in place: `trio` is the PLAN, and the ledger and the per-night verdicts are
   written from it. */
function dispatchOrder(nights, oldestFirst) {
  const by = [...nights].sort((a, b) => String(a.key).localeCompare(String(b.key)));
  return oldestFirst ? by : by.reverse();
}
/* The nights this run PLANS TO DO: the dispatch order, then the cap. `--limit` cuts the END of the
   dispatch order rather than the end of the calendar, so it means the n nights that will actually
   run — under the old expression a capped newest-first run would have reported on nights it never
   dispatched. The record and the verdict below are handed the same set in KEY order, so both
   artifacts are byte-identical whichever direction the pool ran. */
const plannedRun = (() => {
  const ordered = dispatchOrder(trio, OLDEST_FIRST);
  return LIMIT ? ordered.slice(0, LIMIT) : ordered;
})();
const plannedByKey = dispatchOrder(plannedRun, true);
console.log(`\ntrio nights: ${trio.length}${LIMIT ? ` (limiting to ${LIMIT})` : ''}` + ` · dispatch ${OLDEST_FIRST ? 'oldest' : 'newest'}-first`);
let work = plannedRun;

/* ── 3a · --skip-existing — a night is DONE only if the SAME inputs AND the SAME code produced it ──
 * Re-running a corpus to add ONE night recomputes every night: measured 38.4 s for a night that was
 * already on disk, byte-identical. Over a 20-night corpus that is the whole run wasted to add an hour
 * of new sleep.
 *
 * But "the folder exists" is NOT a safe skip, and this repo has been burned by exactly that shape
 * before (a served bundle a day stale behind a green gate; a fixture re-stamped as reproducible under
 * code that no longer reproduced it). A skip is a CLAIM that recomputing would change nothing, so it
 * is only allowed when both halves of that claim are checked:
 *   · inputs — every planned file's basename + size + mtime. A new session appended to a night, or a
 *     re-pull that replaced a truncated file, moves this digest and the night recomputes.
 *   · code   — the DSP sources the child actually loads, plus THIS FILE (its merge/clip/gate logic
 *     shapes the output as much as the DSPs do). Edit a DSP and every night recomputes, which is the
 *     whole point: a stale export that no current code reproduces is the defect, not the saving.
 * Neither digest stores a filename or a serial — only a hash — so the privacy contract above holds.
 *
 * The stamp is written ONLY after all three exports land, so a night an OOM-kill left half-written
 * (which has happened: 2026-07-06 kept only its ECGDex export) has no stamp and is always redone. */
const STAMP = '.trio-stamp'; // NOT *.json — tch-multinight --dir globs /\.json$/i and must not see it
/* ── WHY A NIGHT CARRIES NO STAMP — a NAMED reason, never a bare "incomplete" ─────────────────────
 * Withholding the stamp from a half-written night is right: recomputing it changes the tree. It is
 * not the whole account. A night whose third device NEVER RECORDED reads identically here, and it
 * re-folds on every run forever while contributing its name and no attribution at all — residue
 * `2026-10-25-the-nine-unstamped-trio-nights-hold-two-of-three-exports`, nine nights of the committed
 * corpus, two of which hold no H10 file in the archive. Re-folding cannot add a node the capture
 * never held, so the two cases owe different answers and the run must say which one it saw.
 *
 * ⚠️ This NAMES the refusal; it does not relax it. No stamp is written for a 2-of-3 night here, and
 * `redoReason` is untouched, because a stamp is what `--skip-existing` trusts and a partial stamp
 * would have to carry its own node set for five readers to keep reading it correctly. That is a
 * change to the stamp contract and therefore the owner's, not a side effect of a reason field.
 *
 * Pure, so `--selftest` pins every branch. */
/* The trio nodes this night HAS INPUT FOR, sorted. A plan that is not an object is `null` — the
   population was not measured — never the empty set, which would claim three absent devices (§∅). */
function plannedNodes(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null;
  return TRIO_NODES.filter((n) => Array.isArray(plan[NODE_INPUT_KEY[n]]) && plan[NODE_INPUT_KEY[n]].length > 0).sort();
}
/* `planned` from plannedNodes, `exports` the trio exports COUNTED ON DISK, `stampState` one of
   'ok' | 'absent' | 'bad'. Returns null when the night is a complete, stamped trio, else one word
   from a closed vocabulary. A corrupt claim outranks everything, then the structural case, because a
   night missing an input is missing its exports BECAUSE of that and the deeper reason is the one
   worth recording. */
/* `attempted` is the one fact only the DISPATCH knows, so it arrives last and optional: every
   existing caller passes nothing, and `undefined` is NOT `false` (§∅ — a caller that cannot know
   must not be read as having measured "no"). Only an explicit `false` classifies.

   It outranks both shapes below it because both would describe the night as defective. A night the
   run stopped before reaching has 0 exports and no stamp, and `exports-missing` rides a tally line
   reading "input-absent cannot be cured by re-folding" — the opposite of true here, where re-folding
   is EXACTLY the cure. An unreadable stamp from an earlier run still outranks it: that is a fact
   about a file on disk, and it is the more actionable one. */
function unstampedReason(planned, exports, stampState, attempted) {
  if (!Array.isArray(planned) || !Number.isFinite(exports)) return 'unmeasured';
  if (stampState === 'bad') return 'stamp-unreadable';
  if (attempted === false) return 'not-attempted';
  if (planned.length < TRIO_NODES.length) return 'input-absent';
  if (exports < TRIO_NODES.length) return 'exports-missing';
  if (stampState !== 'ok') return 'stamp-absent';
  return null;
}
/* ── 3a-bis · THE RUN LEDGER — `provenance/trio-fold.json` ──────────────────────────────────────
 * The per-night `.trio-stamp` records that night's inputs + code. What no stamp can record is a
 * property of the RUN: which trees were walked, what they were mounted on, and the one file set the
 * whole fold read. `tools/fold-provenance.mjs` has carried that record's builder since 2026-09-24
 * with NO writer — a library with zero callers is a check nobody runs, so this is its first one.
 *
 * It is built from the PLAN plus the stamps on disk, never from the dispatch: a `--skip-existing` run
 * over an already-folded corpus then writes the same account as the `--force` run that folded it
 * (only `at` moves), because the ledger describes the OUTPUT TREE and not which nights this process
 * happened to recompute. A night carries its own stamped codeDigest, so a tree folded under two code
 * states says so instead of inheriting the running tree's digest.
 *
 * Not in a CHILD: one child owns one night and would append a record per night. The parent owns it,
 * for the same reason it owns the sidecars. */
function planFiles(plans) {
  const out = [];
  for (const p of plans)
    for (const k of Object.keys(p)) {
      const v = p[k];
      const list = Array.isArray(v) ? v : v && v.name ? [v] : [];
      for (const f of list) {
        let mt = null;
        try {
          mt = statSync(f.full).mtimeMs;
        } catch {
          /* gone since the scan → recorded as null, never as 0 (§∅) */
        }
        out.push({ full: f.full, bytes: f.bytes, mtimeMs: mt });
      }
    }
  return out;
}

function writeFoldLedger(plans, { dry, notAttempted, stoppedBy }) {
  /* A Set, not a list scan per night: the caller holds night KEYS and this runs once per planned
     night. An absent set means the run reached every night it planned, which is the ordinary case. */
  const unreached = new Set(Array.isArray(notAttempted) ? notAttempted : []);
  const nights = plans.map((p) => {
    const dir = join(OUT, p.key);
    let st = null;
    /* ABSENT and UNREADABLE are two different facts and the reason below separates them, so the
       catch-all that used to serve both now records which one it caught. */
    let stampState = 'absent';
    try {
      st = JSON.parse(readFileSync(join(dir, STAMP), 'utf8'));
      stampState = 'ok';
    } catch {
      stampState = existsSync(join(dir, STAMP)) ? 'bad' : 'absent';
    }
    const exports = countTrioExports(dir);
    const planned = plannedNodes(p);
    return {
      key: p.key,
      inputsDigest: st && typeof st.inputsDigest === 'string' ? st.inputsDigest : null,
      codeDigest: st && typeof st.codeDigest === 'string' ? st.codeDigest : null,
      nodes: st && Array.isArray(st.nodes) ? st.nodes : null,
      ok: !!st && exports === TRIO_NODES.length,
      plannedNodes: planned,
      exports,
      notOkReason: unstampedReason(planned, exports, stampState, !unreached.has(p.key))
    };
  });
  /* KEY ORDER, never the dispatch order. `fileSetDigest` sorts its own rows, so this is the one field
     of the record the pool's direction could move, and two records over one corpus must not differ by
     the direction the nights were handed out. */
  nights.sort((a, b) => a.key.localeCompare(b.key));
  const record = buildRecord({ at: new Date().toISOString(), codeDigest: CODE_DIGEST, srcRoots: [SRC], nights, files: planFiles(plans), stoppedBy: stoppedBy || null });
  const path = foldLedgerPathFor({ out: OUT, defaultOut: OUT_RESOLVED_DEFAULT, root: ROOT });
  const notWritten = foldLedgerWrite({ dry, planCount: plans.length });
  if (notWritten !== 'write') return { record, path, written: false, index: null, notWritten };
  let prior = null;
  try {
    prior = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    /* first fold on this checkout: the ledger is created, never silently skipped */
  }
  const ledger = appendFold(prior, record);
  /* Under a redirected `--out` the tree may not exist yet; `writeFoldVerdict` mkdirs OUT for the same
     reason. A no-op for the canonical fragment, whose directory the checkout already carries. */
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(ledger, null, 2) + '\n');
  return { record, path, written: true, index: ledger.folds.length - 1, notWritten: null };
}

/* The tally is the point of the reason field: a run that leaves nights unstamped says, in one line,
   how many of them re-folding could ever fix. A run with none prints no tally — an absent line means
   every planned night stamped, which the night count beside it already states. */
function foldReasonTally(nights) {
  const seen = new Map();
  for (const n of nights || []) if (n && n.notOkReason) seen.set(n.notOkReason, (seen.get(n.notOkReason) || 0) + 1);
  if (!seen.size) return '';
  const parts = UNSTAMPED_REASONS.filter((k) => seen.has(k)).map((k) => `${seen.get(k)} ${k}`);
  /* The gloss is ABOUT `input-absent`, so it is printed only when that reason is in the tally. A
     tally of nothing but `not-attempted` carried it until now, and it says the opposite of the truth
     there: a night the run never reached is cured by re-folding, which is what the resume does. */
  const gloss = seen.has('input-absent') ? '  (input-absent cannot be cured by re-folding)' : '';
  return `\nunstamped     : ${parts.join(' · ')}${gloss}`;
}
const foldLedgerLine = (r) =>
  `fold ledger   : ${r.record.nightCount} night(s) · ${r.record.fileCount} file(s) · fileSet ${r.record.fileSetDigest} · code ${r.record.codeDigest}` +
  (r.written ? ` → ${r.path} [fold #${r.index}]` : ` (not written: ${FOLD_NOT_WRITTEN[r.notWritten]})`) +
  foldReasonTally(r.record.nights);

if (SKIP_EXISTING && !FORCE && !DRY) {
  const keep = [];
  for (const p of work) {
    const dir = join(OUT, p.key);
    const sf = join(dir, STAMP);
    let st = null;
    if (existsSync(sf)) {
      try {
        st = JSON.parse(readFileSync(sf, 'utf8'));
      } catch {
        st = 'BAD';
      }
    }
    const nJson = countTrioExports(dir);
    const why = redoReason(st, nJson, inputDigest(p), CODE_DIGEST, () => inputContent(p));
    if (why) {
      // SAY WHY. "code changed" is the line that matters while the engine is being tuned: it is the
      // tool reporting that today's DSP bytes are not the ones that produced this night, which is the
      // version-awareness a hand-maintained version number would only approximate.
      keep.push(p);
      console.log(`  ↻ ${p.key} — recomputing: ${why}`);
    } else console.log(`  ⏭ ${p.key} — already computed from these inputs by this code (--skip-existing)`);
  }
  if (keep.length !== work.length) console.log(`  skipped ${work.length - keep.length} of ${work.length} night(s); ${keep.length} to compute`);
  work = keep;
}

if (DRY) {
  for (const p of work) {
    console.log(`\n  ${p.key}`);
    for (const [k, v] of Object.entries(p)) {
      const list = Array.isArray(v) ? v : v && v.name ? [v] : [];
      if (!list.length) continue;
      const mb = list.reduce((t, f) => t + f.bytes, 0) / 1e6;
      console.log(`    ${k.padEnd(7)} ${list.length} session(s), ${mb.toFixed(1)} MB total`);
      for (const f of list.slice(0, 3)) console.log(`            ${f.name}  (${(f.bytes / 1e6).toFixed(1)} MB)`);
      if (list.length > 3) console.log(`            … +${list.length - 3} more`);
    }
  }
  publishPopulation(work.length);
  console.log('\n--dry-run: nothing computed, nothing written.');
  process.exit(0);
}

/* ── 3b · DISPATCH — one CHILD PROCESS per night, pool-capped to the host ────────────────────────────
 * Process-per-night, not worker-threads: a night's ~0.9 GB peak is returned to the OS the moment the
 * child exits, so memory never accumulates across a 17-night corpus. Threads would share one heap and
 * the high-water mark would only ever climb. It also contains a crash — one bad night can't take the run
 * down, it just reports and the pool continues.
 * The parent NEVER loads a DSP realm (see loadDsps) — it plans, spawns, and streams the children's lines.
 */
if (!CHILD && work.length >= 1 && (work.length > 1 || planConcurrency().jobs > 1)) {
  const plan = planConcurrency();
  const heapMB = childHeapMB();
  console.log(
    `\nhost: ${plan.cores} core(s) · ${plan.totalGB.toFixed(1)} GB RAM (${plan.freeGB.toFixed(1)} GB free)` +
      `\nconcurrency: ${plan.jobs}${plan.forced ? ' (forced via --jobs)' : ''}` +
      ` — cpu allows ${plan.byCpu}, memory allows ${plan.byMem} @ ~${PER_JOB_GB} GB/night` +
      ` ⇒ ${plan.forced ? 'override' : 'min'} = ${plan.jobs} · child heap ${heapMB} MB`
  );
  if (plan.cgGB != null)
    console.log(`  cgroup fence: ${plan.cgGB.toFixed(1)} GB ceiling (memory.max) — the budget is the fence minus ${CGROUP_RESERVE_GB} GB, not the host's ${plan.hostBudgetGB.toFixed(1)} GB.`);
  if (!plan.forced && plan.byMem < plan.byCpu) console.log(`  note: MEMORY-bound on this host (${plan.budgetGB.toFixed(1)} GB usable) — more cores would not help.`);
  // Below one night's footprint we cannot honestly promise the run will survive. Say so LOUDLY rather
  // than letting the OS OOM-kill it half-way through and leave a truncated corpus behind (which has
  // happened: a killed run left 2026-07-06 with only its ECGDex export).
  if (plan.budgetGB < PER_JOB_GB)
    console.log(
      `  ⚠ LOW MEMORY: ~${plan.budgetGB.toFixed(1)} GB usable, but ONE night peaks at ~${PER_JOB_GB} GB` +
        ` (a ~330 MB PPG text is held while it parses into Float32 channels).\n` +
        `    Running anyway at 1×, but this host may swap or be OOM-killed. Close other apps, or process` +
        ` a night at a time with --night <YYYY-MM-DD>.`
    );

  /* ── NODE SPLIT — only ever with capacity to spare ──────────────────────────────────────────────
   * The pool parallelises across NIGHTS, so a run of one night used ONE core however many the host
   * has: measured 39.4 s at 104 % CPU on a 24-core box. The three nodes of a night are independent
   * (each reads its own streams and writes its own export), so with idle slots they can run as
   * separate children and the night's cost becomes max(node) instead of sum(node).
   *
   * ONLY with slots to spare. `plan.jobs` is already the probed floor of (cores−1, free RAM ÷ ~1.2 GB,
   * HARD_CAP) — on a small or busy machine it is 1, and then this is 1 too and nothing changes. Never
   * split when nights alone already fill the pool: the slots are full either way and splitting would
   * only add process startup and re-planning. So the split is strictly a use for capacity that would
   * otherwise idle, which is why it cannot make a modest host slower.
   *
   * A split child computes ONE node and does NOT write the night's stamp — it cannot know whether its
   * siblings succeeded. The PARENT writes it, once, after every node of that night has come back 0. */
  const splitNodes = shouldSplitNodes(plan.jobs, work.length);
  if (splitNodes) console.log(`  node-split: ON — ${work.length} night(s) < ${plan.jobs} slot(s), so each night's ${TRIO_NODES.length} nodes run as separate children`);

  const t0 = Date.now();
  const queue = splitNodes ? work.flatMap((p) => TRIO_NODES.map((n) => ({ p, node: n }))) : work.map((p) => ({ p, node: null }));
  const queue0 = queue.length; // immutable job count — `queue` is drained by the workers
  // How long to wait for a dead child's pipes to drain before reporting without them (see `settle`).
  const CHILD_STDIO_GRACE_MS = 5000;
  const nightOutcome = new Map(); // night key → { ok, total } so the parent can stamp a fully-green night
  const nightStart = new Map(); // night key → ms when its first split leg was dispatched
  const nightSplit = new Map(); // night key → the code-split reason a child of it reported (no stamp follows)
  const attempted = new Set(); // night keys at least one child of which settled — the honest denominator
  /* THE NIGHTS NOBODY LOOKED AT, read at the moment of asking rather than computed once: the signal
     flush below and the end of the dispatch ask at different times, and the answer is only true for
     the time it is read. A night with some legs attempted is not here — it is attempted, it stamped
     nothing, and the resume re-plans it on that. */
  const unreachedNights = () => work.map((p) => p.key).filter((k) => !attempted.has(k));

  /* THE RUN RECORD AND ITS VERDICT, written by exactly one of two paths: the signal below, or the end
     of the dispatch. See 🔴 THE RUN'S OWN RECORD MUST SURVIVE A KILL. `notAttempted` is the nights
     NOBODY LOOKED AT, so a killed run names them the same way a code-split stop does — the resume
     re-plans exactly those.
     THE VERDICT RIDES WITH THE RECORD rather than sitting at the end of the dispatch on its own. A
     kill between the two publishes one artifact and not the other, and the one it used to lose is the
     only machine-readable statement of the OUTCOME: `trio-batch-verdicts.json` then keeps the plan
     verdict alone, which decided admission before any node ran and reads as a run that went fine
     (the §4b shape residue `2026-10-20-three-accepted-trio-nights-lose-ecg-to-the-fs-merge-bound`
     logged). A night still folding when the signal lands is counted on the exports it has written by
     then — the verdict speaks for the tree as it is at the stop, which is what the resume reads. */
  const recordRun = onceOnly(({ stoppedBy }) => {
    const unreached = stoppedBy || codeStop || deadlineStop ? unreachedNights() : [];
    console.log(foldLedgerLine(writeFoldLedger(trio, { dry: DRY, notAttempted: unreached, stoppedBy })));
    const fv = writeFoldVerdict(plannedByKey, gateRun, {
      stopped: unreached,
      stopReason: codeStop && codeStop.reason,
      stoppedBy,
      deadlineReason: deadlineStop && deadlineStop.reason,
      clearedBefore: clearedPrior
    });
    foldStatus = fv.status;
    console.log(foldVerdictBlock(fv));
  });
  for (const sig of FLUSH_SIGNALS) {
    const onSignal = () => {
      const stop = signalStop(sig);
      console.log(`\n⊘ run stopped : ${stop.reason} — writing the run record and the fold verdict for the ${attempted.size} night(s) it reached`);
      /* A flush that throws must not swallow the death: the record is worth a line of its own either
         way, and the operator needs to know which of the two happened. */
      try {
        recordRun({ stoppedBy: stop.stoppedBy });
      } catch (e) {
        console.log(`fold ledger   : NOT WRITTEN — the flush itself threw: ${e && e.message}`);
        /* Whichever of the two threw, the operator is told that the stop has no complete account on
           disk. Naming the flush rather than guessing which half landed keeps this line true. */
      }
      /* DIE BY THE SIGNAL. With our listener gone the default disposition applies, so the exit stays
         "killed by ${sig}" and the unit's journal line keeps saying what ended the run. An exit code
         of our own would read as a run that decided to stop. */
      process.off(sig, onSignal);
      process.kill(process.pid, sig);
    };
    process.on(sig, onSignal);
  }
  let codeStop = null; // the LATCH: { reason, night, node, child } of the FIRST child that did not run our code
  let deadlineStop = null; // the LATCH: the deadline check that refused to START another night
  let slowestNightMs = 0; // this run's own slowest night, which raises the budget the check reserves
  let done = 0,
    failed = 0;
  let foldStatus = null; // the status recordRun wrote; the exit code reads it (Shrike 725 S1)
  let clearedPrior = 0; // fold outputs removed before a refold, counted (Shrike 725 F1)
  const oomRetry = []; // nights that died of heap exhaustion, retried ALONE after the pool drains
  const runOne = ({ p, node }, opts = {}) =>
    new Promise((res) => {
      /* `cap` is hoisted rather than inlined so the array below stays ONE line. That is not
         cosmetic: the `trio-batch forwards its night-selection flags to the child` gate anchors on
         the head of this array as a single string, and inlining `opts.heapMB || heapMB` pushed the
         line past Biome's width, which wrapped the array and blinded the gate. It said so rather
         than passing — "the dispatch shape changed — this gate is reading nothing". */
      const cap = opts.heapMB || heapMB;
      /* A split night's stamp is the PARENT's, so the parent invalidates it before the first leg of
         that night starts and records when that was. The stamp below binds only exports written after
         this instant: a child exits 0 when its node throws, so its exit code cannot say the leg landed. */
      if (node && !nightStart.has(p.key)) {
        nightStart.set(p.key, Date.now());
        clearedPrior += clearNightOutputs(join(OUT, p.key));
      }
      const args = [`--max-old-space-size=${cap}`, __filename, '--src', SRC, '--out', OUT, '--night', p.key, '--child', '--min-hours', String(MIN_HOURS), '--min-overlap', String(MIN_OVERLAP)];
      if (node) args.push('--only-node', node);
      if (KEEP_DAYTIME) args.push('--keep-daytime');
      if (ALLOW_PARTIAL) args.push('--allow-partial');
      // The CHILD computes the night, so the child is what needs the CPAP path. Forgetting to forward
      // a flag across this boundary is silent: the parent parses it, the child never sees it, and the
      // feature simply does not happen while every night still reports success.
      if (CPAP_DIR) args.push('--cpap', CPAP_DIR);
      const ch = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      ch.stdout.on('data', (d) => {
        out += d;
      });
      ch.stderr.on('data', (d) => {
        out += d;
      });
      /* ── THE RUN MUST NOT BE ABLE TO HANG AFTER THE WORK IS DONE (2026-08-13) ────────────────────
         `close` fires only once the child has exited AND every stdio pipe has reached EOF. Those are
         different events, and the second one can simply never arrive — a pipe held open leaves the
         parent waiting on a child that is already dead. Measured here: 17 nights computed, every
         `.trio-stamp` written, and the coordinator then sat for 32 minutes at 0 % CPU with a DEFUNCT
         child it had never reaped, because nothing but `close` could resolve this promise.

         That is the worst shape a hang can take: all the work is finished and none of it is reported,
         so it is indistinguishable from a slow night. `exit` is the event that actually means the
         process is gone, so it is the one that decides — `close` is still preferred when it arrives
         first (its stdio is complete), and `exit` arms a short grace period for the pipes to drain
         before resolving with what was captured.

         `error` is handled for the same reason: an unhandled `error` on a child emitter THROWS, so a
         spawn failure (EAGAIN under load, a bad interpreter path) would take down a run that has
         already computed most of its nights rather than failing that one job. */
      let settled = false;
      let graceT = null;
      const settle = (code, why) => {
        if (settled) return;
        settled = true;
        if (graceT) clearTimeout(graceT);
        if (why) out += `\n[trio-batch] child ${why}\n`;
        finish(code);
      };
      ch.on('error', (e) => settle(1, `spawn/runtime error: ${e && e.message ? e.message : e}`));
      ch.on('exit', (code, signal) => {
        // The process is GONE. Give the pipes a moment to flush, then report regardless.
        /* NOT unref'd, deliberately. An unref'd timer does not hold the event loop open, so if this
           grace period were the only pending work Node would EXIT — the promise never resolves, the
           worker loop never advances, and the remaining nights are dropped without a word. That is
           the same "finished but unreported" shape this whole block exists to prevent. Holding the
           loop for at most CHILD_STDIO_GRACE_MS is the cheaper failure. */
        graceT = setTimeout(() => settle(code == null ? (signal ? 1 : 0) : code, `exited (${signal || code}) but its stdio never closed — reporting anyway`), CHILD_STDIO_GRACE_MS);
      });
      ch.on('close', (code) => settle(code, null));
      function finish(code) {
        if (!opts.retry) done++;
        // Print each night's block whole, so interleaved children never shred each other's output.
        const body = out
          .split('\n')
          .filter((l) => /^\s{4,}[✓✗⊘·⏱⚖⚠]/.test(l)) // `{4,}`, ⏱, ⚖ and ⚠: deeper-indented fit/agreement lines — an exact-4 filter silently ate the first, and a missing ⚖ ate the second
          .join('\n');
        // A retry is not an (n+1)th job: counting it in the denominator printed `[4/3]`, which reads
        // as a miscount rather than as a second attempt at a job already counted.
        const tag = opts.retry ? 'heap retry' : `${done}/${queue0}`;
        console.log(`\n▸ ${p.key}${node ? ` · ${node}` : ''}  [${tag}]${code === 0 ? '' : `  ✗ child exit ${code}`}`);
        const report = childReport(code, body, out);
        if (report) console.log(report);
        attempted.add(p.key);
        /* THE CODE SPLIT, read per child. HERE is where the question is answerable: `out` is complete,
           so this child's identity line is in it whatever it did afterwards. The latch is set ONCE —
           the first mismatch is the seam, and every later child would only repeat it. The run is not
           torn down from here: the workers stop taking new jobs (see the pool below) and the children
           already running are allowed to finish and report, because killing them would waste computed
           nights and leave half-written folders behind. */
        const childCode = readChildCode(out);
        const split = codeSplitApplies(childCode, code, body) ? codeSplit(CODE_VERSION, childCode) : null;
        if (split) {
          nightSplit.set(p.key, split);
          if (!codeStop) {
            codeStop = { reason: split, night: p.key, node: node || null, child: childCode };
            console.log(`    ⊘ ${p.key}${node ? ` · ${node}` : ''}: ${split} — this child did not run the parent's code; no further night starts`);
          }
        }
        if (code !== 0) {
          failed++;
          /* A heap death is deferred to the retry phase rather than retried here. Retrying in place
             would put the big-cap child beside its siblings — which is the failure mode this whole
             design exists to avoid, and it would still LOOK fine on a run where the siblings
             happened to have finished. */
          if (!opts.retry && isHeapOom(code, out)) oomRetry.push({ p, node });
        }
        // A split night is only STAMPED once every one of its nodes has come back 0 — the same rule the
        // in-child path uses (all three exports landed), enforced here because no single child can see
        // its siblings. A night with one failed node stays unstamped and is redone next run.
        if (node) {
          const o = nightOutcome.get(p.key) || { ok: 0, total: TRIO_NODES.length };
          if (code === 0) o.ok++;
          nightOutcome.set(p.key, o);
          if (o.ok === o.total) {
            const dir = join(OUT, p.key);
            const nJson = countTrioExports(dir);
            const since = nightStart.get(p.key);
            const fresh = readdirSync(dir)
              .filter((f) => /\.node-export\.json$/.test(f) && since != null && statSync(join(dir, f)).mtimeMs >= since)
              .sort();
            const stale = TRIO_NODES.filter((n) => !fresh.includes(`${n}_${p.key}.node-export.json`));
            /* A SPLIT NIGHT GETS NO STAMP. In this path the PARENT writes the stamp, with its OWN
               `CODE_DIGEST` — the one record it is not entitled to make here, because another tree
               computed the legs. Withholding it is also what makes the stop resumable: the next run
               re-plans the night instead of trusting an era nobody measured. */
            if (nightSplit.has(p.key)) console.log(`    ⊘ ${p.key}: no stamp — ${nightSplit.get(p.key)}; the parent cannot attest a code version it did not run`);
            else if (nJson === TRIO_NODES.length && stale.length)
              console.log(`    ⊘ ${p.key}: no stamp — ${stale.join(', ')} export predates this fold (the leg did not land; an earlier fold's file is on disk)`);
            else if (nJson === TRIO_NODES.length)
              writeFileSync(
                join(dir, STAMP),
                JSON.stringify({ inputsDigest: inputDigest(p), inputsContent: inputContent(p), codeDigest: CODE_DIGEST, nodes: TRIO_NODES.slice().sort(), exports: bindExports(dir, fresh) }, null, 2) +
                  '\n'
              );
            // …and the clock fit, for the same reason the stamp is here: it reads all THREE exports,
            // so no --only-node child can compute it correctly. Printed under its own heading because
            // by now the per-node blocks above have already been flushed.
            /* §4: the fit needs CPAP anchors plus WHATEVER wearable channels exist, so gating it on
               a full trio is the same fusion-precondition confusion `--allow-partial` exists to
               undo. Without this the flag admits the night and the one thing it was admitted FOR
               never runs — a feature that reports success while doing nothing. */
            if (CPAP_DIR && (nJson === TRIO_NODES.length || (ALLOW_PARTIAL && nJson >= 1))) {
              console.log(`\n▸ ${p.key} · clock fit`);
              printClockFit(dir, p.key);
            }
            /* The wearable DRIFT fit is deliberately OUTSIDE the CPAP gate: it aligns the H10 against
               the Verity from beat times both already export, so it needs no CPAP anchors and no
               `--cpap` flag. Gating it on the CPAP would be the same fusion-precondition confusion
               `--allow-partial` exists to undo — a night that cannot be clock-fitted can still be
               drift-fitted, and on this corpus that is most of them. */
            if (nJson >= 1) printDriftFit(dir, p.key);
            // The agreement gate needs at least two nodes to compare; it refuses below that itself.
            if (nJson >= 2) writeAgreement(dir, p.key);
            // Only when the capture wrote one — absent is the ordinary case, not a failure.
            writeArrival(dir, p.key, p);
          }
        }
        res();
      }
    });
  /* THE DEADLINE IS CHECKED AT A NIGHT BOUNDARY, never inside one. A split night's legs share ONE
     stamp and ONE cleared folder, so a stop between them leaves exactly the part-written night the
     deadline exists to prevent: a leg of a night this run has ALREADY begun runs whatever the clock
     says. The peek and the shift below sit in one synchronous step, so two workers cannot both take
     the head. A night that overruns the budget still meets the supervisor's kill, as it does today —
     the budget narrows that window, it does not close it. */
  const workers = Array.from({ length: Math.min(plan.jobs, queue.length) }, async () => {
    while (queue.length && !codeStop && !deadlineStop) {
      if (!(queue[0].node && nightStart.has(queue[0].p.key))) {
        const stop = deadlineStopAt({ nowMs: Date.now(), deadlineMs: DEADLINE_MS, budgetMs: nightBudgetMs(slowestNightMs) });
        if (stop) {
          deadlineStop = stop;
          break;
        }
      }
      const startedMs = Date.now();
      await runOne(queue.shift());
      slowestNightMs = Math.max(slowestNightMs, Date.now() - startedMs);
    }
  });
  await Promise.all(workers);

  /* ── RETRY A HEAP DEATH, ALONE ─────────────────────────────────────────────────────────────────
     "Alone" is the entire argument for retrying rather than raising the ceiling (see RETRY_HEAP_MB),
     so it is ENFORCED here rather than hoped for. `Promise.all(workers)` resolves only once every
     worker loop has exited, which happens only when the queue is empty AND its last child has
     settled — so at this line nothing of ours is running, and the loop below awaits each retry in
     turn. A retry therefore holds RETRY_HEAP_MB while the box holds nothing else of this run's.

     ⚠️ Do NOT move this into the worker pool or run it with `Promise.all`. A big-cap child beside
     two ordinary ones is ~8.7 GB against today's ~6.9 — worse than not retrying at all, and on a
     run where the siblings happen to finish first it would look identical to this code. "It was
     alone" and "it is guaranteed alone" are indistinguishable on a passing run; only one of them
     survives a busy box. */
  /* A heap retry re-reads the tree, so launching one after a split would fold a night under the code
     the parent already refused to attest. The nights stay unstamped and the resume picks them up. */
  if (oomRetry.length && codeStop) console.log(`\nheap retry    : ${oomRetry.length} night(s) died of heap exhaustion and were NOT retried — the run stopped at a code split`);
  if (oomRetry.length && !codeStop) {
    console.log(`\n${'─'.repeat(64)}`);
    console.log(`heap retry    : ${oomRetry.length} night(s) died of heap exhaustion at ${heapMB} MB — retrying ALONE at ${RETRY_HEAP_MB} MB`);
    const fenceGB = planConcurrency().cgGB;
    for (const job of oomRetry) {
      if (!retryFitsFence(fenceGB)) {
        console.log(
          `    ✗ ${job.p.key} heap-retry-exceeds-fence — the retry needs ~${RETRY_PEAK_GB} GB and the cgroup fence leaves ` +
            `${(fenceGB - CGROUP_RESERVE_GB).toFixed(1)} GB; NOT retried here. Fold this night on a host without the fence.`
        );
        continue;
      }
      const before = failed;
      await runOne(job, { heapMB: RETRY_HEAP_MB, retry: true });
      if (failed === before)
        failed--; // it succeeded on retry: un-count the first death, don't double-count
      else console.log(`    ✗ ${job.p.key} failed again at ${RETRY_HEAP_MB} MB — this is not a cap problem`);
    }
  }

  const secs = (Date.now() - t0) / 1000;
  const complete = readdirSync(OUT, { withFileTypes: true }).filter((d) => d.isDirectory() && countTrioExports(join(OUT, d.name)) === TRIO_NODES.length).length;
  publishPopulation(work.length);
  console.log(`nights        : ${work.length} planned · ${complete} complete trio(s) on disk${failed ? ` · ${failed} child failure(s)` : ''}`);
  console.log(clearedLine(clearedPrior));
  console.log(`wall-clock    : ${secs.toFixed(0)}s  (${(secs / Math.max(1, work.length)).toFixed(0)}s/night at ${plan.jobs}×${splitNodes ? `, nodes split ${TRIO_NODES.length}-way` : ''})`);
  const notReached = unreachedNights();
  if (codeStop) console.log(codeSplitReport(codeStop, { parent: CODE_VERSION, planned: work.length, attempted: attempted.size, notReached }));
  /* The stop is reported BEFORE the record, in the operator's own units: which nights it reached, how
     much of the deadline was left, and that the unreached nights are a resume and not a failure. */
  if (deadlineStop)
    console.log(`\n⏱ deadline    : stopped after ${attempted.size} of ${work.length} planned night(s) — ${deadlineStop.reason}; ${notReached.length} never examined, which a resume re-plans`);
  recordRun({ stoppedBy: null });
  console.log(`\nnext: node tools/tch-multinight.mjs --dir ${opt('--out', 'uploads/trio')}`);
  /* EXIT 3 IS THE SPLIT, and it is distinct from 1 on purpose: a child failure is a night to look at,
     a split is a DEPLOY that landed on a running backfill, and the unit's journal line is the only place
     the operator sees either. It outranks `failed` because every failure after the seam is unattributable. */
  process.exit(foldExitCode(foldStatus, { codeStop, failed }));
}

/* ── 4 · compute + scrub + write ─────────────────────────────────────────── */
loadDsps(); // only reached by a CHILD, or a single-night / --jobs 1 run
const hoursOf = (ex) => {
  const d = ex && ex.recording && ex.recording.durationSec;
  return d != null ? d / 3600 : null;
};
// A scrubbed export must never carry the serial back out via a filename/device field.
/* ── THE STAMP BINDS BYTES, not presence (`tools/trio-cache-audit.mjs`) ─────────────────────────────
   `NIGHT_WROTE` lists every node-export THIS process wrote for the night it is folding, and the stamp
   records the sha256 of each one. A count of files on disk cannot tell a fresh export from the one an
   earlier fold left behind: a leg that throws leaves the old file in place, and a count then certifies
   it under the new code. The audit holds every stamped night against this record and reds on a moved
   byte, a missing file or an export the record does not bind. */
let NIGHT_WROTE = null;
/* HOISTED DECLARATIONS, not `const` arrows: the dispatching parent stamps a split night from a
   child-exit callback and exits before module evaluation reaches this line (see `cpapApneaTimes`). */
function sha256File(f) {
  return createHash('sha256').update(readFileSync(f)).digest('hex');
}
/* CLEAR BEFORE RECOMPUTE. Every file in a night folder is a fold output, so a refold owns all of them.
   A leg that refuses under the new code (a seam, a refused merge) writes nothing, and without this the
   old leg export survived beside the new ones: the fold summary counted it as landed, and every reader
   of the folder read the old answer as the current one. The pattern names the fold's own outputs, so a
   foreign file in the folder stays. The pattern lives inside the function: the parent's split path
   calls this before module evaluation reaches a top-level `const` this far down (TDZ). */
function clearNightOutputs(dir) {
  const FOLD_OUTPUT = /^(\.trio-stamp|[A-Za-z]+_\d{4}-\d{2}-\d{2}\.node-export\.json|(agreement|arrival)_\d{4}-\d{2}-\d{2}\.json)$/;
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  /* The count is returned, so the run can say what the refold removed (Shrike 725 F1). A fold that
     dies after this line leaves the night with fewer exports than it held; the inputs in `--src`
     restore it, and the count names the loss. */
  let removed = 0;
  for (const f of names)
    if (FOLD_OUTPUT.test(f)) {
      rmSync(join(dir, f), { force: true });
      removed++;
    }
  return removed;
}
function clearedLine(n) {
  return `cleared       : ${n} prior fold output(s) removed before the refold${n ? ' — a night that then fell short lost them; a re-run from --src restores it' : ''}`;
}
function bindExports(dir, files) {
  return Object.fromEntries(files.map((f) => [f, sha256File(join(dir, f))]));
}
const writeExport = (dir, node, key, ex) => {
  const scrubbed = dexScrubExport(ex);
  const lost = unreviewedDrops(scrubbed);
  if (lost.length)
    console.log(
      `    ⚠ ${node.padEnd(7)} the scrub dropped ${lost.length} key(s) that nobody decided to drop: ${lost.join(', ')} — declare each in export-schema.js, or give its reason in tools/trio-fold-export.mjs`
    );
  const f = join(dir, `${node}_${key}.node-export.json`);
  writeFileSync(f, JSON.stringify(scrubbed, null, 2) + '\n');
  if (NIGHT_WROTE) NIGHT_WROTE.push(basename(f));
  const eps = (scrubbed.timeseries && scrubbed.timeseries.epochs) || [];
  const withHr = eps.filter((e) => e.hr != null).length;
  const withMot = eps.filter((e) => e.motionIndex != null).length;
  console.log(
    `    ${withHr ? '✓' : '⚠'} ${node.padEnd(7)} ${eps.length} epochs · ${withHr} hr · ${withMot} motion${withHr ? '' : ' — NO EPOCH HOLDS A HEART RATE; every reader of this leg finds it absent'}`
  );
  return { node, epochs: eps.length, hr: withHr, motion: withMot };
};

/* Apnea/hypopnea onsets from a ResMed `_EVE.edf`, straight from the device's OWN scoring — no DSP in
   the path, so the fit cannot be an artifact of our own event detection. Time base is the EDF header
   start plus each TAL's onset offset. */
/* A hoisted DECLARATION, not a `const` arrow: the dispatching parent calls this (via printClockFit)
   from a child-exit callback and then `process.exit()`s, so module evaluation never reaches this line
   and a `const` would still be in its temporal dead zone — "Cannot access 'cpapApneaTimes' before
   initialization", thrown into the fit's own try/catch and printed as a clock-fit failure. */
function cpapApneaTimes(dayDir) {
  const out = [];
  let files = [];
  try {
    files = readdirSync(dayDir).filter((f) => /_EVE\.edf$/.test(f));
  } catch {
    return out;
  }
  for (const f of files) {
    const b = readFileSync(join(dayDir, f));
    const S = (o, n) => b.toString('latin1', o, o + n).trim();
    const [dd, mm, yy] = S(168, 8).split('.').map(Number);
    const [hh, mi, ss] = S(176, 8).split('.').map(Number);
    const t0 = Date.UTC(2000 + yy, mm - 1, dd, hh, mi, ss);
    for (const m of b.toString('latin1').matchAll(/([+-]\d+(?:\.\d+)?)\x15(\d+(?:\.\d+)?)\x14([^\x14\x00]*)/g))
      if (/apnea|apnoea|hypopnea|hypopnoea/i.test(m[3])) out.push(t0 + parseFloat(m[1]) * 1000);
  }
  return out.sort((a, b) => a - b);
}

/* ── CLOCK FIT vs the CPAP (optional: --cpap) ────────────────────────────────────────────────────
   A CPAP has no user-settable clock and cannot be NTP-disciplined, so its offset is permanent and
   must be MEASURED. One candidate offset is slid across the night and EVERY wearable channel is scored
   at it (`fitClockOffsetPooled`, POOLED-CLOCK-FIT-2026-07-31-BRIEF), because the channels are individually
   weak and jointly decisive: on this corpus the pooled fit resolved four nights — 2026-06-14, 06-19,
   07-05, 07-25 — where no single channel cleared its own floor. Each channel's z at that offset is
   still printed separately, so a sensor that does NOT support the answer stays visible rather than
   being absorbed into a blend.

   Degrades by design: whatever subset of nodes produced events is used, and a channel that cannot
   contribute is printed WITH ITS REASON rather than omitted. A night with no CPAP data, or none that
   fits, prints that plainly instead of a fabricated correction.

   A NIGHT-level product, not a node-level one — it consumes all three exports, so it runs exactly
   once per night, in whichever process can see all of them (see the !ONLY_NODE / parent call sites).
   `loadDsps()` is called here rather than at start-up so a dispatching parent stays a few-MB
   coordinator until there is actually a fit to compute. */
/* ── WEARABLE DRIFT, from beat times the exports already carry ───────────────────────────────────
   The H10 and the Verity do NOT share a timebase across a night: measured 87 ppm = 2.26 s over 7.4 h,
   which exceeds an RR interval, so a constant-offset match walks off the correct beat partway through
   and reports ~16 % correspondence for a pair that actually agrees on ~90 % of heartbeats.

   Needs no raw files and no contract change — `timeseries.rr.tSec` (ECGDex) and `timeseries.ppi.tSec`
   (PpgDex) are already in the node-export. Prints the chance control beside every number, because the
   block fit maximises the statistic it reports. */
/* ── THE PACKET-ARRIVAL SIDECAR, WHEN THERE IS ONE (2026-08-13) ──────────────────────────────────
   `capture.py` writes a `*_PMDARRIVAL.csv` per stream: the HOST arrival stamp beside the DEVICE
   sensor counter for every BLE packet. Until now nothing outside `capture-host/nightqc.py` read it —
   trio ingested it zero times, so the one artefact that can place two devices on a single timebase
   reached a QC log and stopped there.

   ⚠️ MOST RECORDINGS WILL NOT HAVE ONE, AND THAT IS THE NORMAL PATH, NOT AN ERROR. The sidecar is
   written only by the capture box; a phone capture has none, and even on the box it only began on
   2026-08-11 — 2 of the 49 nights in this corpus carry any rows at all. Absent ⇒ this returns null
   and the fold is byte-identical to before. Present-but-empty counts as absent: several files are
   header-only, and `presence of a file is not presence of data`.

   WHAT IT YIELDS. Each device's counter has its own arbitrary epoch, so `host − device` is not a
   quantity in itself; what matters is the MAPPING from each device's counter onto host time, because
   two devices mapped onto one host clock are then mutually comparable — which is exactly the term
   PAT needs and has never had. `DexClock.hostAxis` is the sanctioned estimator for it (Clock Contract
   §7 forbids hand-rolling a rate correction), and it publishes `independent`: a phone-style host
   column that is merely the device stamp rounded is NOT a second clock, and must not be spent as one. */
/* PURE — does one arrival artefact carry a ring-clock DISAGREEMENT? Separated from the file read so
   `--selftest` can pin it with no corpus and no I/O, the same reason `nocturnalMs` is pure.

   `disagrees` is deliberately tri-state in `o2ring-dat-timefit.timefitDisagrees`: true, false, or
   NULL when there is no readback to compare against — "the two measurements agree" and "there is only
   one measurement" are different facts. Only an explicit `true` is a finding here; null must never be
   counted as agreement, and `=== true` is what keeps that honest. */
/* THE EXAMINED COUNT, PRINTED EVERY RUN (Tern batch 46 F4). The ⚠ line below prints only on a
   disagreement, so a clean run and a run that examined nothing printed the same silence. PURE over
   the parsed artefacts: a roll-up is a `ringClock` that is not a refusal; a refusal is counted apart. */
function ringClockFoldLine(arts) {
  let rolled = 0,
    refused = 0,
    dis = 0;
  for (const a of arts) {
    const rc = a && a.ringClock;
    if (rc && rc.refused) refused++;
    else if (rc) rolled++;
    if (arrivalDisagrees(a)) dis++;
  }
  return `ring-clock     : ${rolled} night(s) carried an RTC roll-up, ${dis} disagreement(s)` + (refused ? `; ${refused} sidecar(s) refused (no row in the night)` : '');
}

function arrivalDisagrees(a) {
  return !!(a && a.datTimefit && a.datTimefit.disagrees === true);
}

function writeArrival(dir, key, p) {
  const dirs = new Set();
  for (const k of ['ecg', 'ppg', 'oxy', 'acc_h10', 'acc_ver', 'gyro', 'magn', 'o2ppg']) {
    for (const f of p[k] || []) if (f && f.full) dirs.add(dirname(f.full));
  }
  const files = [];
  for (const d of dirs) {
    try {
      for (const n of readdirSync(d)) if (n.endsWith('_PMDARRIVAL.csv')) files.push(join(d, n));
    } catch {
      /* unreadable dir → simply no sidecar from it */
    }
  }
  /* THE RING-CLOCK SIDECAR NEEDS NO PMD ARRIVAL FILE (Tern batch 46 F2). The roll-up reads only
     `dirs` and the window, but it sat below the two PMD gates, so a night with a ring sidecar and no
     PMD arrival row carried no `ringClock`. The gate now asks for either sidecar. */
  const rtcFiles = rtclogFilesIn(dirs);
  if (!files.length && !rtcFiles.length) return null; // NO BOX, NO SIDECAR — the ordinary case, silently unchanged
  loadDsps();
  const DexClock = ctx.DexClock;
  if (!DexClock || typeof DexClock.hostAxis !== 'function') return null;

  /* SCOPE THE ANCHORS TO THE NIGHT. The sidecars sit in the capture directory, which also holds the
     NEXT day's recordings — collecting every file in the directory fit one Verity axis across 89483 s
     (24.9 h), i.e. the night plus the following day, and called the result that night's clock. The
     window is taken from the exports this fold just wrote, padded an hour each side so a sidecar that
     starts slightly before the first analysable epoch still counts. */
  let winLo = Infinity,
    winHi = -Infinity;
  for (const node of ['PpgDex', 'ECGDex', 'OxyDex']) {
    const ef = join(dir, `${node}_${key}.node-export.json`);
    if (!existsSync(ef)) continue;
    try {
      const d = JSON.parse(readFileSync(ef, 'utf8'));
      const s0 = (d.recording || {}).startEpochMs;
      const eps = (d.timeseries || {}).epochs || [];
      if (!isFinite(s0) || !eps.length) continue;
      winLo = Math.min(winLo, s0);
      winHi = Math.max(winHi, s0 + (eps[eps.length - 1].tMin + 5) * 60000);
    } catch {
      /* unreadable export → contributes no window */
    }
  }
  const PAD_MS = 3600000;
  const inWindow = (t) => !isFinite(winLo) || (t >= winLo - PAD_MS && t <= winHi + PAD_MS);
  const ringClock = rtcFiles.length ? readRingClockLog(dirs, inWindow, DexClock) : null;

  const byDev = new Map();
  let rows = 0;
  for (const f of files) {
    let txt = '';
    try {
      txt = readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    const lines = txt.split('\n');
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(';');
      if (c.length < 5) continue;
      const t = DexClock.parseTimestamp(c[0], {});
      const devNs = Number(c[4]); // last_sensor_ns: the arrival stamp follows the LAST sample
      if (!t || !isFinite(devNs) || devNs <= 0) continue;
      if (!inWindow(t.tMs)) continue; // a packet from the NEXT day is not this night's clock
      const dev = c[1] || 'unknown';
      if (!byDev.has(dev)) byDev.set(dev, []);
      byDev.get(dev).push({ devMs: devNs / 1e6, hostMs: t.tMs });
      rows++;
    }
  }
  if (!rows) {
    // No PMD row: no device axis to fit. A ring sidecar still has its own roll-up to publish.
    if (!ringClock) return null; // header-only files ⇒ treated as absent
    const packetsReason = files.length ? 'no-pmd-row-in-window' : 'no-pmd-arrival-sidecar';
    console.log(`    ⇄ arrival sidecar: no PMD packet (${packetsReason})  ${ringClockLine(ringClock)}`);
    writeFileSync(join(dir, `arrival_${key}.json`), JSON.stringify({ night: key, packets: null, packetsReason, files: files.length, devices: [], ringClock }, null, 2) + '\n');
    return null;
  }

  const medOf = (a) => {
    const v = a.slice().sort((x, y) => x - y);
    return v.length ? v[v.length >> 1] : NaN;
  };
  // Median absolute deviation — the honest scatter of a median under heavy BLE delivery jitter.
  const madOf = (a) => {
    const m = medOf(a);
    return medOf(a.map((x) => Math.abs(x - m)));
  };
  const devices = [];
  for (const [dev, anchors] of byDev) {
    anchors.sort((a, b) => a.devMs - b.devMs);
    const ax = DexClock.hostAxis(anchors, {});
    devices.push({
      device: dev,
      anchors: anchors.length,
      ok: !!ax.ok,
      reason: ax.ok ? undefined : ax.reason,
      // `independent` is the field to branch on — NOT a small ppm. A host column that is the device
      // stamp rounded reports ~0 ppm and is the ABSENCE of a second clock wearing its shape.
      independent: ax.independent == null ? null : ax.independent,
      spreadMs: ax.spreadMs == null ? null : Math.round(ax.spreadMs * 100) / 100,
      ppm: ax.ppm == null ? null : Math.round(ax.ppm * 10) / 10,
      maxStepMs: ax.maxStepMs == null ? null : Math.round(ax.maxStepMs * 10) / 10,
      // The mapping anchor: device counter -> host instant at the first anchor. Two devices carrying
      // this are on ONE timebase, which is the whole point.
      /* `independent` IS NOT "USABLE AS A CLOCK", and the O2Ring is the case that proves it. That flag
         only asks whether the host column differs from the device column; it says nothing about
         whether the DEVICE column is a clock at all. The ring's axis is DRAWN — sample_index x an
         assumed rate — so it passes an independence test it should never have been asked, at 2730 ppm
         where a real crystal is +/-100. Flag the implausibility here so no consumer spends it: a
         drawn axis may be PLACED on the host timeline, never spent as a second opinion about it. */
      plausibleCrystal: ax.ppm == null ? null : Math.abs(ax.ppm) <= 200,
      /* …and `plausibleCrystal` is a MAGNITUDE proxy for the question above, not an answer to it. It
         catches the ring only because that particular drawn axis happens to report 2730 ppm. A drawn
         axis whose assumed rate is nearly right reports a SMALL ppm and passes: measured 2026-08-14
         over 395 sidecars, one real O2Ring segment (2026-08-13, 1.72 h) reports **−22.83 ppm** — a
         textbook-plausible crystal, sitting between the H10's −20 and the Verity's −34 — with a
         drawn-delta share of 99.3 %. It passes `independent` (huge spread) AND `plausibleCrystal`
         (|−22.83| ≤ 200) while having no oscillator at all.
         `deviceDrawn` is the STRUCTURAL test the comment above actually wanted: concentration of the
         device's own inter-sample deltas, which separates the populations with no overlap (real
         streams ≤ 56.00 %, drawn ≥ 79.04 % over 381 files). Carried through so consumers can refuse
         on provenance rather than on magnitude. */
      deviceDrawn: ax.deviceDrawn == null ? null : ax.deviceDrawn,
      drawnShare: ax.drawnShare == null ? null : Math.round(ax.drawnShare * 1000) / 1000,
      /* THE MAPPING CONSTANT, AS A MEDIAN — never a single anchor. Per-device arrival spread here is
         3013 ms (Verity) and 7005 ms (H10), so one packet is not an estimate: taking the first put
         this offset 1355 ms from the median-derived value, which is larger than PAT itself. `MAD` is
         published beside it because a 500 ms offset with 3000 ms scatter is not a measurement, and
         the number has to say so. */
      offsetMs: anchors.length ? Math.round(medOf(anchors.map((a) => a.hostMs - a.devMs)) * 10) / 10 : null,
      offsetMadMs: anchors.length ? Math.round(madOf(anchors.map((a) => a.hostMs - a.devMs)) * 10) / 10 : null,
      t0DevMs: anchors.length ? Math.round(anchors[0].devMs) : null,
      t0HostMs: anchors.length ? anchors[0].hostMs : null,
      spanSec: anchors.length > 1 ? Math.round((anchors[anchors.length - 1].hostMs - anchors[0].hostMs) / 1000) : 0
    });
  }
  devices.sort((a, b) => b.anchors - a.anchors);
  const indep = devices.filter((d) => d.independent === true && d.plausibleCrystal !== false && d.deviceDrawn !== true).length;
  /* RING-CLOCK sidecar — the O2Ring's RTC watched against the host (FINISHED-WORK-IMPROVEMENTS §A 2c,
     from `O2RING-TIME-CAPABILITY-WIRING`). The daemon writes `*_rtclog.csv` per session via
     `capture-host/writers.py:RingClockLogWriter`; nightqc rolls the same rows into a summary via
     `nightqc.rtc_drift_summary`. This surfaces the same verdict beside `arrival_${key}.json` so
     downstream fold consumers can read the ring's RTC history off disk instead of the box's live
     status. A push is a CLAIM until the next read confirms it; a reset-suspect ruins the stored
     .dat's timebase, and finding one after the fold is the point of persisting the rows. */
  const datTimefit = readDatTimefit(dirs, winLo, winHi, ringClock);
  console.log(
    `    ⇄ arrival sidecar: ${devices.length} device(s), ${rows} packet(s)` +
      `  usable-clock: ${indep}/${devices.length}` +
      devices.map((d) => `  ${d.device.split(' ')[1] || d.device}:${d.ppm == null ? '—' : d.ppm + 'ppm'}/${d.spreadMs == null ? '—' : d.spreadMs + 'ms'}`).join('') +
      (ringClock ? `  ${ringClockLine(ringClock)}` : '') +
      (datTimefit
        ? `  dat-timefit: ${datTimefit.converged ? datTimefit.offsetS + 's' : 'unconverged'}${datTimefit.disagrees ? ' ⚠DISAGREES' : ''}${datTimefit.driftAllowanceReason && datTimefit.reportedOffsetS != null ? ` ${datTimefit.driftAllowanceReason}` : ''}`
        : '')
  );
  const artefact = { night: key, packets: rows, files: files.length, devices };
  if (ringClock) artefact.ringClock = ringClock;
  if (datTimefit) artefact.datTimefit = datTimefit;
  writeFileSync(join(dir, `arrival_${key}.json`), JSON.stringify(artefact, null, 2) + '\n');
  return devices;
}

/* ── THE STORED .dat's CLOCK, FITTED TO HOST TIME (FINISHED-WORK §B4) ────────────────────────────
   `tools/o2ring-dat-timefit.mjs` cross-correlates the ring's onboard `.dat` against the live,
   host-stamped `_SPO2.csv` of the SAME 1 Hz session. Its header has claimed since it shipped that it
   "runs on every night on disk" and "VALIDATES the 0xC0 time-push, which nothing else measures" —
   and until now NOTHING INVOKED IT. This is that invocation.

   WHY HERE. `ringClock` above reads the RTC offset the ring REPORTS. The fit measures the offset the
   ring's stored data actually EXHIBITS. Two independent measurements of one quantity, so they can be
   checked against each other — which is the whole value, and neither alone can do it.

   🔴 BRANCH ON `converged`, NEVER ON `ok`. `ok` says a lag was chosen; `converged` says two
   independent columns, both strictly inside the search window, agreed on it. On a real pair the
   difference is not academic: at maxLag 600 the SpO2 leg survives at 400 s and at 3600 the pulse leg
   survives at 3581 s, both `ok`, disagreeing by 3181 s — the answer tracking the search width. Only
   a converged fit is recorded as a lag; an unconverged one is recorded as a REFUSAL with its reason,
   because "we looked and could not tell" is a different fact from "we did not look".

   ⚠️ maxLag is 4 h, and it is not generous. The observed lags across this corpus run to ±13509 s,
   so a narrow window does not merely miss a fit — it produces a boundary-pinned number that reads
   like one. `bestLag`'s `atBoundary` is what makes that visible; the width is what makes it rare. */
function readDatTimefit(dirs, winLo, winHi, ringClock, clock = null) {
  /* ⚠️ FUNCTION-SCOPED, NOT MODULE-SCOPED, AND THAT IS LOAD-BEARING. These began as module-level
     `const`s below `writeArrival` and crashed the first real run with `Cannot access
     'DAT_STAMP_SLOP_MS' before initialization`: this file starts spawning children during module
     evaluation, and a child's exit callback reaches `writeArrival` before evaluation has walked far
     enough down the file to leave the temporal dead zone. Nothing in a type-check or an import
     smoke-test sees that — only a real fold does. */
  const DAT_MAX_LAG_S = 14400;
  const DAT_STAMP_SLOP_MS = 12 * 3600 * 1000;
  if (!isFinite(winLo) || !isFinite(winHi)) return null; // no host window ⇒ nothing to fit against
  // `clock` is for `--selftest`, which runs before this file's realm exists.
  if (!clock) loadDsps();
  const _dc = clock || ctx.DexClock;
  // Fail LOUD, the way the shared-registry lookup in signal-orchestrate.js does. A missing spine
  // module must not degrade into "no file carries a stamp", which reads as a clean empty result.
  if (!_dc || typeof _dc.fileStamp !== 'function') throw new Error('trio-batch: DexClock.fileStamp not found in the headless realm — clock.js must load before this runs');
  // §4 anchor source (2) through its one owner. What stood here built the instant with a bare
  // `Date.UTC` over digit slices, so a filename whose month reads 13 produced a date instead of a
  // refusal (§2.7); and it read the FIRST underscore-delimited run, so a 14-digit device id beat the
  // session stamp beside it. `fileStamp` scans from the right and validates. It also accepts the
  // Polar-Sensor-Logger split form, which this call site never read — a widening in the same
  // direction as the 2026-08-18 fix, never a narrowing.
  const stampOf = (f) => {
    const r = _dc.fileStamp(f);
    return r ? r.tMs : null;
  };
  /* The stored sessions sit in a `stored/` SIBLING of the night dirs, not inside them. */
  const datFiles = [];
  for (const d of dirs) {
    const st = join(dirname(d), 'stored');
    try {
      for (const n of readdirSync(st)) if (n.endsWith('_STORED.dat')) datFiles.push({ f: join(st, n), t: stampOf(n) });
    } catch {
      /* no stored/ dir → the ordinary phone-captured case, silently unchanged */
    }
  }
  const csvFiles = [];
  for (const d of dirs) {
    try {
      for (const n of readdirSync(d)) if (n.endsWith('_SPO2.csv')) csvFiles.push({ f: join(d, n), t: stampOf(n) });
    } catch {
      /* unreadable dir → contributes no candidate */
    }
  }
  if (!datFiles.length || !csvFiles.length) return null;

  /* ⚠️ THE `.dat` STAMP IS THE RING'S UNVERIFIED RTC — the very thing being measured — so it can only
     SHORTLIST, never select. The slop is wide (±12 h) because a battery event resets that clock by an
     unbounded amount, and the fit is what confirms. Selecting on the stamp would be assuming the
     answer. */
  const cands = datFiles.filter((d) => d.t != null && d.t > winLo - DAT_STAMP_SLOP_MS && d.t < winHi + DAT_STAMP_SLOP_MS);
  const csvs = csvFiles.filter((c) => c.t != null && c.t > winLo - DAT_STAMP_SLOP_MS && c.t < winHi + DAT_STAMP_SLOP_MS);
  if (!cands.length || !csvs.length) return null;

  let best = null;
  let attempts = 0;
  for (const dd of cands) {
    let dat;
    try {
      dat = readDat(dd.f);
    } catch {
      continue;
    }
    if (dat.length < 300) continue; // under 5 min of session — not enough shared fingerprint
    for (const cc of csvs) {
      let csv;
      try {
        csv = readSpo2Csv(cc.f);
      } catch {
        continue;
      }
      if (csv.length < 300) continue;
      attempts++;
      const fit = fitDatToSpo2Csv({ dat, csv, maxLag: DAT_MAX_LAG_S });
      if (!fit.converged) continue;
      /* Among converged fits, the PULSE column's error ranks them — measured 2026-08-23 over 48
         corpus pairs, SpO2 error does not discriminate a real match (it admits a 13626 s
         disagreement even below 0.5, because SpO2 barely moves overnight) while pulse error caps
         the disagreement at 8 s. Same reasoning as `AGREE_TOL_S`. */
      const err = fit.pulse ? fit.pulse.meanAbsErr : Infinity;
      if (!best || err < best.err) best = { err, fit, dat: dd.f, datStampMs: dd.t, csv: cc.f };
    }
  }
  if (!best) return { converged: false, attempts, reason: 'no candidate .dat/_SPO2.csv pair produced a converged fit', dats: cands.length, csvs: csvs.length };

  const lagS = best.fit.chosen.lagS;
  /* THE CROSS-CHECK B4 ASKS FOR. `ringClock.lastOffsetS` is what the ring SAYS its clock is off by;
     `offsetS` is what its stored data SHOWS: the stamp in the `.dat` name, which that clock wrote, minus
     the host instant of sample 0. `lagS` is the start delay between the two files and says nothing about
     a clock; this line compared it until 2026-12-24 (Tern #23997). Beyond the fit's own tolerance and
     the drift between the readback and the session, a disagreement between two independent measurements
     of one quantity is the finding — not something to average. */
  const offsetS = ringClockErrorS(best.datStampMs, best.fit.datStartHostMs);
  const cross = ringCrossCheck(offsetS, ringClock);
  return {
    converged: true,
    attempts,
    lagS,
    offsetS,
    datStartHostMs: best.fit.datStartHostMs,
    spo2LagS: best.fit.spo2 ? best.fit.spo2.lagS : null,
    pulseLagS: best.fit.pulse ? best.fit.pulse.lagS : null,
    pulseErr: best.fit.pulse ? Math.round(best.fit.pulse.meanAbsErr * 1000) / 1000 : null,
    dat: basename(best.dat),
    csv: basename(best.csv),
    /* Both sides of the cross-check travel, so a consumer can re-judge it without re-fitting. */
    ...cross
  };
}

/* THE CROSS-CHECK'S ARITHMETIC, PURE, so `--selftest` pins it without a .dat or a fit.
   `timefitDisagrees` widens its floor of `AGREE_TOL_S` by the drift the readback observed. When the readback
   never measured that drift (no `ringClock`, or fewer than 2 offset reads, so `driftS` is null), the
   allowance is UNMEASURED, not 0: before Tern batch 46 this line wrote `driftAllowanceS: 0` and graded
   an unmeasured free run at that floor. So an absent drift gives `driftAllowanceS: null` with a
   reason, and `disagrees: null`, because a comparison with an unknown allowance decides nothing.
   `null`, not `false`, when there is nothing to compare against: a consumer must be able to tell
   "the two measurements agree" from "there is only one". */
function ringCrossCheck(offsetS, ringClock) {
  const reported = ringClock && ringClock.lastOffsetS != null ? ringClock.lastOffsetS : null;
  const delta = reported != null && Number.isFinite(offsetS) ? Math.round((offsetS - reported) * 10) / 10 : null;
  const driftS = ringClock && ringClock.driftS != null ? ringClock.driftS : null;
  if (driftS == null) {
    const why = ringClock && ringClock.driftSReason ? ` (${ringClock.driftSReason})` : ringClock ? '' : ' (no ring-clock sidecar)';
    return { reportedOffsetS: reported, deltaS: delta, driftAllowanceS: null, driftAllowanceReason: `drift unmeasured${why}`, disagrees: null };
  }
  return {
    reportedOffsetS: reported,
    deltaS: delta,
    driftAllowanceS: Math.abs(driftS),
    driftAllowanceReason: null,
    disagrees: timefitDisagrees(offsetS, reported, driftS)
  };
}

/* Roll every `*_RTCLOG.csv` in the arrival scope into ONE ring-clock verdict, or null when no sidecar
   is present or holds a readable row. Mirrors `nightqc.rtc_drift_summary` (Python) exactly:
     • reads / pushes / resets / batteries — per-event counts across every file, WINDOW-scoped.
     • firstOffsetS / lastOffsetS — the first and last periodic READ offset (push has no offset).
     • driftS — the free run between them; null with `driftSReason` when fewer than 2 reads carry an
       offset (`single-read` for one, `no-offset-read` for none), as `drift_s_reason` does.
     • firstReadMs / lastReadMs / spanH — clock-time bounds of the read events; `spanHReason` beside
       spanH under the same rule, as `span_h_reason` does.
     • rows — the raw window-scoped rows so the fold consumer can re-derive anything else without
       reaching back to the sidecar (the point of persisting them beside the arrival JSON). */
/* The arrival line's ring-clock fragment, PURE. A refusal prints its reason and what it saw. */
function ringClockLine(rc) {
  if (rc.refused) return `ring-rtc: refused (${rc.refused}, ${rc.rowsSeen} row(s) seen in ${rc.filesRead}/${rc.filesMatched} file(s))`;
  return `ring-rtc: ${rc.reads}r/${rc.pushes}p/${rc.resets}x  drift ${rc.driftS == null ? `— (${rc.driftSReason})` : rc.driftS + 's'}`;
}

/* The `*_RTCLOG.csv` sidecars in the arrival scope. Split out of `readRingClockLog` so `writeArrival`
   can ask whether a ring sidecar exists BEFORE its PMD-arrival gates (Tern batch 46 F2). */
function rtclogFilesIn(dirs) {
  const files = [];
  for (const d of dirs) {
    try {
      /* CASE-INSENSITIVE, and that is the fix. `capture_filename` upper-cases every stream tag, so the
         daemon writes `…_RTCLOG.csv`; this line read `endsWith('_rtclog.csv')` from 699bfc0e (#1635)
         until 2026-09-05 and matched NOTHING on any real night — 0 of 18 local arrival sidecars carried
         a `ringClock` while the box held 29 logs a day. The gate asserted the lowercase literal, so it
         encoded the defect. Same class as #2219 (nightqc) and #2215: writer and reader named the file
         differently and nothing compared them. Mirrors oxydex-dsp's `/_rtclog\.csv$/i`. */
      for (const n of readdirSync(d)) if (/_rtclog\.csv$/i.test(n)) files.push(join(d, n));
    } catch {
      /* unreadable dir → simply no sidecar from it */
    }
  }
  return files;
}

function readRingClockLog(dirs, inWindow, DexClock) {
  const files = rtclogFilesIn(dirs);
  if (!files.length) return null; // NO SIDECAR — the ordinary phone-captured case, silently unchanged
  const rows = [];
  let filesRead = 0,
    rowsSeen = 0;
  let reads = 0,
    pushes = 0,
    resets = 0,
    batteries = 0;
  let offsetReads = 0;
  let firstOffsetS = null,
    lastOffsetS = null,
    firstReadMs = null,
    lastReadMs = null;
  for (const f of files) {
    let txt = '';
    try {
      txt = readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    filesRead++;
    const lines = txt.split('\n');
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(';');
      if (c.length < 3) continue;
      const t = DexClock.parseTimestamp(c[0], {});
      if (!t || !isFinite(t.tMs)) continue;
      rowsSeen++;
      if (!inWindow(t.tMs)) continue; // a row from the next day is not this night's clock
      const event = c[1];
      const offRaw = c[2] === '' || c[2] == null ? null : Number(c[2]);
      const offS = offRaw != null && isFinite(offRaw) ? offRaw : null;
      if (event === 'push') pushes++;
      else if (event === 'reset-suspect') resets++;
      else if (event === 'battery') batteries++;
      else if (event === 'read') reads++;
      if (event === 'read' && offS != null) {
        offsetReads++;
        if (firstOffsetS == null) {
          firstOffsetS = offS;
          firstReadMs = t.tMs;
        }
        lastOffsetS = offS;
        lastReadMs = t.tMs;
      }
      rows.push({ tMs: t.tMs, event, offsetS: offS });
    }
  }
  /* A SIDECAR WITH NO ROW IN THE WINDOW IS NOT AN ABSENT SIDECAR (Tern batch 46 F2). This returned
     null here, so a sidecar whose every row fell outside the night read exactly like a phone night
     with no ring at all. Files matched, so the answer is a refusal that says what it saw: `rowsSeen`
     stamped rows, none of them in the window. `null` stays for the case with no sidecar file. */
  if (!rows.length) {
    const refused = filesRead === 0 ? 'no-file-read' : rowsSeen === 0 ? 'no-stamped-row' : 'no-row-in-window';
    return {
      refused,
      filesMatched: files.length,
      filesRead,
      rowsSeen,
      reads: 0,
      pushes: 0,
      resets: 0,
      batteries: 0,
      firstOffsetS: null,
      lastOffsetS: null,
      driftS: null,
      driftSReason: refused,
      firstReadMs: null,
      lastReadMs: null,
      spanH: null,
      spanHReason: refused,
      rows: []
    };
  }
  /* ONE READBACK MEASURES THE OFFSET, NEVER ITS CHANGE. `lastOffsetS - firstOffsetS` over one read
     subtracts the read from itself and gives 0, the same value two agreeing reads give, so a night
     that never measured the free run printed `drift 0s` (Tern batch 38 T-1). Fewer than 2 offset
     reads ⇒ null and a named reason. */
  const fewReason = offsetReads === 0 ? 'no-offset-read' : offsetReads === 1 ? 'single-read' : null;
  const driftS = fewReason ? null : Math.round((lastOffsetS - firstOffsetS) * 10) / 10;
  const spanH = !fewReason && lastReadMs > firstReadMs ? Math.round(((lastReadMs - firstReadMs) / 3.6e6) * 10) / 10 : null;
  return {
    refused: null,
    /* `filesMatched` names what the scan found and `filesRead` what it opened; the Python mirror
       `nightqc.rtc_drift_summary` counts the second as `files` (Tern batch 46 F3). */
    filesMatched: files.length,
    filesRead,
    rowsSeen,
    reads,
    pushes,
    resets,
    batteries,
    firstOffsetS,
    lastOffsetS,
    driftS,
    driftSReason: fewReason,
    firstReadMs,
    lastReadMs,
    spanH,
    spanHReason: fewReason,
    rows
  };
}

/* ── THE CROSS-NODE AGREEMENT GATE, AND THE FIRST ARTEFACT THIS FOLD PERSISTS (2026-08-13) ───────
   Two shipped `ppgdex-dsp.js` defects — a wrong optical polarity on 10 of 20 nights, and a
   `correctRR` reference lock-in emitting a constant HR for 25 minutes — both passed five green
   PpgDex fixtures. Neither was visible inside the node (a polarity flip is common-mode across the
   three LEDs; a locked reference is self-consistent). Both were obvious the moment PpgDex was put
   beside the simultaneous ECG and ring — which is exactly what this fold had all the data to do and
   never did.

   So the fold now runs `IntegratorDSP.hrAgreement` over the exports it just wrote, and WRITES the
   verdict next to them. Writing it is half the point: every clock fit this tool computes is printed
   and then lost with the scrollback, so nothing downstream can read, diff or gate on any of it. The
   sidecar makes the night's cross-sensor verdict an artefact rather than a log line. */
function writeAgreement(dir, key) {
  // The PARENT never loads a DSP realm (it plans and spawns), so pull one in here — the same thing
  // `printDriftFit` does for the clock fit, and for the same reason.
  loadDsps();
  const nodes = ['PpgDex', 'ECGDex', 'OxyDex'];
  const sources = [];
  for (const n of nodes) {
    const f = join(dir, `${n}_${key}.node-export.json`);
    if (!existsSync(f)) continue;
    try {
      const d = JSON.parse(readFileSync(f, 'utf8'));
      const s0 = (d.recording || {}).startEpochMs;
      const eps = ((d.timeseries || {}).epochs || [])
        .filter((e) => e && typeof e.hr === 'number' && isFinite(e.hr) && isFinite(e.tMin))
        // ABSOLUTE instant, never the epoch index: the nodes' starts differ by up to 24 min on this
        // corpus, so comparing tMin across them compares different moments.
        // `beats` is REQUIRED, not optional: hrAgreement drops truncated epochs by it, and omitting
        // the field makes that filter silently inert — the fix would be present and never applied.
        .map((e) => ({ tMs: s0 + e.tMin * 60000, hr: e.hr, beats: e.beats }));
      if (eps.length) sources.push({ node: n, epochs: eps });
    } catch {
      /* unreadable export → that node simply does not vote */
    }
  }
  const r = ctx.IntegratorDSP.hrAgreement(sources, {});
  if (!r || !r.ok) {
    console.log(`    ⚖ agreement: ${r && r.reason ? r.reason : 'not computed'}`);
    return null;
  }
  /* TWO STATISTICS, because one number was doing two jobs (residue
     `2026-09-16-agreement-gate-is-15x-coarser-than-sigma`). The 15 bpm default is a FAULT gate — the
     wrong device, a harmonic double — and at that tolerance 59 of 63 corpus nights flag 0.0 %, which
     then reads as "the nodes agree" while the σ the corpus actually estimates is ~0.44–1 bpm. The
     same primitive at HR_QUALITY_TOL_BPM answers the quality question and has spread to report
     (0–61 % over the same nights). Reported ALONGSIDE, never instead: the gate keeps its meaning. */
  const q = ctx.IntegratorDSP.hrAgreement(sources, { tolBpm: HR_QUALITY_TOL_BPM });
  const fine = q && q.ok ? { tolBpm: q.tolBpm, flagged: q.flagged, compared: q.compared, flaggedPct: q.flaggedPct } : null;
  const worst = Object.keys(r.fault).sort((a, b) => r.fault[b] - r.fault[a])[0];
  const named = r.fault[worst] > 0 ? `  worst=${worst} (${r.fault[worst]})` : '';
  const dropNote = r.droppedFragments ? `  dropped=${r.droppedFragments} fragment(s)` : '';
  const fineNote = fine ? `  · quality: ${fine.flagged}/${fine.compared} >${fine.tolBpm} bpm (${fine.flaggedPct} %)` : '';
  console.log(
    `    ⚖ HR agreement (fault gate): ${r.flagged}/${r.compared} epoch(s) disagree >${r.tolBpm} bpm (${r.flaggedPct} %)` +
      `  adjudicable=${r.adjudicable}${dropNote}${named}  nodes=${r.nodes.join(',')}${fineNote}`
  );
  // Only the SUMMARY plus the flagged epochs — a full per-epoch dump would be most of the night.
  const outPath = join(dir, `agreement_${key}.json`);
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        night: key,
        tolBpm: r.tolBpm,
        // the fine statistic beside the gate — same primitive at HR_QUALITY_TOL_BPM; its flagged epochs are not kept
        quality: fine,
        nodes: r.nodes,
        compared: r.compared,
        adjudicable: r.adjudicable,
        // What the gate DISCARDED, not just what it judged. A filter that silently drops epochs reads
        // as "covered everything" when it did not — the sidecar has to state its own coverage.
        droppedFragments: r.droppedFragments,
        flagged: r.flagged,
        flaggedPct: r.flaggedPct,
        fault: r.fault,
        epochs: r.epochs
      },
      null,
      2
    ) + '\n'
  );
  return r;
}

function printDriftFit(dir, key) {
  /* Timing PROVENANCE for a closure leg (WEARABLE-HOST-AXIS-FOLLOWUPS §F3). A drawn axis
     (`sample_index x an assumed rate`) is a constant, not a clock — passing one to fitClockClosure
     yields a confident number about nothing, which is how six nights failed with "all legs confident".
     Read straight from the node export the leg came from; absent ⇒ undefined ⇒ treated as usable. */
  const timingOf = (node) => {
    const f = join(dir, `${node}_${key}.node-export.json`);
    if (!existsSync(f)) return undefined;
    try {
      return (JSON.parse(readFileSync(f, 'utf8')).quality || {}).timingSource || undefined;
    } catch {
      return undefined;
    }
  };
  const rd = (node, path) => {
    const f = join(dir, `${node}_${key}.node-export.json`);
    if (!existsSync(f)) return null;
    const j = JSON.parse(readFileSync(f, 'utf8'));
    const ser = path.split('.').reduce((o, k) => (o == null ? o : o[k]), j.timeseries || {});
    const t0 = j.recording && j.recording.startEpochMs;
    if (!ser || !ser.tSec || t0 == null) return null;
    const out = [];
    for (let i = 0; i < ser.tSec.length; i++) if (!ser.corrected || ser.corrected[i] === 0) out.push(t0 + ser.tSec[i] * 1000);
    return out;
  };
  const A = rd('ECGDex', 'rr'),
    B = rd('PpgDex', 'ppi'),
    C = rd('PpgDexFinger', 'ppi');
  if (!A || !B || A.length < 500 || B.length < 500) {
    console.log('    ⏱ wearable drift: need ECGDex rr + PpgDex ppi beat series');
    return null;
  }
  loadDsps();
  const r = ctx.IntegratorDSP.fitClockDrift(A, B, {});
  if (r.offsetMs == null) {
    console.log(`    ⏱ wearable drift: unresolved — ${r.reason}`);
    return r;
  }
  /* CLOSURE FIRST — and the ordering IS the fix (§F5). d(A,B)+d(B,C)+d(C,A) is identically zero, so a
     non-zero result proves one of the three MEASUREMENTS is wrong — with no reference clock and no
     ground truth. Measured across six nights it is never zero, and on 2026-07-28 it misses by 58 ppm
     even though all three legs individually clear their own chance control: per-leg confidence is NOT
     sufficient. This used to be computed twenty lines BELOW the drift print, so the ppm and its
     seconds-over-the-night conversion were already on screen, stated as fact, by the time the number
     that voids them was known. `CROSS-DEVICE-DRIFT-AND-CLOSURE` §6 forbids exactly that. */
  let closure = null;
  let cl = null;
  if (C && C.length >= 500) {
    cl = ctx.IntegratorDSP.fitClockClosure(
      [
        { name: 'H10', times: A, timingSource: timingOf('ECGDex') },
        { name: 'VER', times: B, timingSource: timingOf('PpgDex') },
        { name: 'O2R', times: C, timingSource: timingOf('PpgDexFinger') }
      ],
      {}
    );
    if (cl.ok && cl.triples.length) {
      const tri = cl.triples[0];
      closure = { closurePpm: tri.closurePpm, consistent: tri.consistent, weakLegs: tri.weakLegs };
    } else if (!cl.ok) {
      // A refusal is a RESULT, and it is a DIFFERENT result from "no third sensor was worn". The third
      // source IS present here, so a refusal with an empty `excluded` list is a refusal too (Shrike 781 F1).
      closure = { refused: true, reason: cl.reason };
    }
  }
  console.log(DriftReport.driftFitLine(r, closure));
  // A refusal is printed too — saying nothing here is how a drawn leg stayed invisible for six nights.
  const clLine = DriftReport.closureLine(cl);
  if (clLine) console.log(clLine);
  return { driftPpm: r.driftPpm, offsetMs: r.offsetMs, corr: r.medianCorrespondence, chance: r.chanceCorrespondence, iqrMs: r.medianIqrMs, confident: r.confident, closure };
}

function printClockFit(dir, key) {
  if (!CPAP_DIR) return null;
  try {
    const ap = cpapApneaTimes(join(CPAP_DIR, key.replace(/-/g, '')));
    if (!ap.length) {
      console.log('    ⏱ clock-fit: no CPAP events for this night');
      return null;
    }
    loadDsps();
    const chans = [];
    for (const node of ['OxyDex', 'ECGDex', 'PpgDex']) {
      const f = join(dir, `${node}_${key}.node-export.json`);
      if (!existsSync(f)) continue;
      const ex = JSON.parse(readFileSync(f, 'utf8'));
      const t0 = ex.recording && ex.recording.startEpochMs;
      const by = {};
      for (const e of ex.ganglior_events || []) {
        let ms = e.tMs;
        if (ms == null && t0 != null && e.t) {
          const [h, m, sec] = e.t.split(':').map(Number);
          const d = new Date(t0);
          ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, sec);
          while (ms < t0 - 3600e3) ms += 86400e3;
        }
        if (ms != null && isFinite(ms)) (by[e.impulse || 'event'] ||= []).push(ms);
      }
      for (const k of Object.keys(by).sort()) chans.push({ node, channel: k, times: by[k] });
    }
    const fit = ctx.IntegratorDSP.fitClockOffsetPooled(ap, chans, {});
    console.log(DriftReport.clockFitLine(fit, ap.length));
    for (const c of fit.channels) {
      console.log(
        c.usable
          ? `        · ${(c.node + '/' + c.channel).padEnd(38)} z ${String(c.zAtPeak).padStart(6)}${c.agreed ? '' : `   (own peak ${(c.ownOffsetSec / 60).toFixed(2)} min — does NOT support this offset)`}`
          : `        · ${(c.node + '/' + c.channel).padEnd(38)} —      (${c.reason})`
      );
    }
    return fit;
  } catch (e) {
    console.log(`    ⏱ clock-fit failed: ${e.message}`);
    return null;
  }
}

mkdirSync(OUT, { recursive: true });
/* The common window of a planned night, over the sensors present. The floors are the kernel's, and the
   rule is the Integrator's own. Null when a leg has no readable end or the legs share no time. */
function fusionWindow(p) {
  const F = DexKernel.EDGE_SETTLE;
  const legs = [
    [p.ecg, F.ecg],
    [p.ppg, F.ppg],
    [p.oxy, F.oxy]
  ]
    .filter(([recs]) => recs && recs.length)
    .map(([recs, f]) => {
      const iv = recIv(recs);
      return { startMs: Math.min(...iv.map((v) => v[0])) + f.startSec * 1000, endMs: Math.max(...iv.map((v) => v[1])) - f.endSec * 1000 };
    });
  return ctx.IntegratorTCH.commonWindow(legs);
}

const summary = [];
let clearedInProcess = 0; // fold outputs removed before a refold, counted (Shrike 725 F1)

for (const p of work) {
  console.log(`\n▸ ${p.key}`);
  const dir = join(OUT, p.key);
  mkdirSync(dir, { recursive: true });
  const row = { key: p.key, nodes: [] };
  /* ONE WINDOW FOR EVERY LEG (EDGE-SETTLE-FLOOR-2026-10-18 §4.2). Each leg takes off its own settle
     floors, and all of them open their 5-min grid at the latest settled start. It comes from the PLAN,
     so a `--only-node` child gives the same answer as its siblings without reading their files. */
  const epochWindow = fusionWindow(p);
  console.log(
    `    · common window: ${epochWindow ? `${new Date(epochWindow.startMs).toISOString().slice(11, 19)} → ${new Date(epochWindow.endMs).toISOString().slice(11, 19)}` : 'none — each leg keeps its own grid'}`
  );
  /* INVALIDATE BEFORE RECOMPUTE. The old stamp described the old exports; once this fold starts to
     replace them it describes nothing. A night that dies half-way is then unstamped, which every reader
     already treats as not done. A `--only-node` child owns one leg and leaves the stamp to the parent. */
  NIGHT_WROTE = [];
  if (!ONLY_NODE) clearedInProcess += clearNightOutputs(dir);

  /* The two fragment merges are `tools/trio-fold-merge.mjs`: a night folds on PARSED records,
     because the worst per-stream union in this corpus is past V8’s maximum string and because
     the silence between two sessions is real and each parser already has a way to say so. */

  /* ECGDex — raw H10 _ECG is the HONEST H10 leg (device _HR.txt is smoothed; CLAUDE.md).
     Build the parsed rec, then attach the _ACC companion so posture/accExtras run. */
  /* `--allow-partial` admits nights that have no ECG or no PPG at all, so a node whose input is
     absent must be SKIPPED, not attempted. Without this the compute throws "Cannot read properties
     of null" twice per partial night — 80 times over the corpus — and prints a ✗ for a node that was
     never going to exist. A missing leg is a fact about the night, not a failure. */
  if (wantNode('ECGDex') && p.ecg && p.ecg.length)
    try {
      // STREAMED, not slurped — see readLinesBounded. `map` runs one file at a time, so peak is
      // one chunk plus the compact Int16Array the parser accumulates, not the whole text.
      const rec = mergeEcg(
        p.ecg.map((f) => ECGDex.parseECGLines(readLinesBounded(f.full), { runsText: readRuns(f.full, 'ECG') })),
        { leaveOutOddRate: true }
      );
      const leftOut = rec && rec.sessionsLeftOut;
      if (leftOut) {
        /* A result line, because the dispatching parent drops a child's plain warnings. */
        const lo = sessionsLeftOutBlock(rec).sessionsLeftOut;
        console.log(`    · ${p.key}: ECG — ${lo.sessions.length} session(s) LEFT OUT (${lo.reason}), ${lo.leftOutHours} h; ${lo.coveredHours} h folded on one time base`);
      }
      const cutBlock = unmeasuredLeftOutBlock(rec);
      if (cutBlock) {
        const c = cutBlock.unmeasuredLeftOut;
        console.log(`    · ${p.key}: ECG — ${c.stretches.length} stretch(es) LEFT OUT (${c.reason}), ${c.leftOutHours} h; ${c.coveredHours} h kept`);
      }
      if (leftOut || cutBlock) {
        /* The planner admitted the night on EVERY session. The kept ones must still meet its bound. */
        const legs = [p.ppg, p.oxy].filter((l) => l && l.length).map(recIv);
        const keptH = keptOverlapHours(rec.sessionsKept, legs);
        if (keptH < MIN_OVERLAP) throw new Error(`ecg-kept-overlap-short: the ECG that stays in the fold overlaps the other legs for ${keptH.toFixed(2)} h < ${MIN_OVERLAP} h`);
      }
      if (p.accH10 && p.accH10.length) {
        /* ALL concurrent ACC sessions, laid on ONE UNIFORM GRID with the silence between them padded.
           `[0]` was wrong (the earliest session is often a settling fragment: 2026-07-27 had 7 sessions
           with `[0]` = 0.2 MB against a real 60 MB one). Taking the LONGEST fixed that, but only that:
           accExtras/epochMotion index deviceACC as UNIFORMLY sampled from `[0].tsMs`, so a plain concat
           would time-shift every sample after the first gap — which is why the longest was taken alone.

           The premise that "the longest covers essentially the whole window" does not hold. Measured over
           2026-07-16..26, ECGDex motion coverage ran 39–98 % of epochs while PpgDex and OxyDex were 100 %
           on every night; 2026-07-25 lost a contiguous 26-epoch (~130 min) block at the START, with ECG
           and ACC spanning the same 7.7 h — four earlier ACC fragments (22:34→23:00) were simply
           discarded. The correlated-TCH's motion-ρ third corner therefore saw less of the night than the
           other two, which is the leg PR #483 exists to provide.

           So: place every session at its TRUE index on one grid at the first session's rate, and fill the
           never-written slots with non-finite samples. Alignment is preserved BY CONSTRUCTION (an index
           is a time), and the DSP's epoch accumulator treats a non-finite sample as a HOLE — lowering
           coverage, never entering the mean — so a gap epoch still reports `null`, not a fabricated
           stillness. Falls back to the longest single session if the grid would be implausibly large, so
           one wild stamp degrades to the old behaviour instead of allocating a night-sized array. */
        const accRecs = p.accH10
          .map((f) => {
            try {
              /* §∅ — `<base>_ACCRUNS.txt` is TIME-keyed (writer stamp + `dur_ms`), so a row the parser
                 drops cannot slide it, and an absent sidecar stays UNKNOWN rather than "no runs". */
              return ECGDex.parseDeviceACC(readFileSync(f.full, 'utf8'), { runsText: readRuns(f.full, 'ACC') });
            } catch {
              return null;
            }
          })
          .filter((a) => a && a.acc && a.acc.length && a.acc[0].tsMs != null)
          .sort((x, y) => x.acc[0].tsMs - y.acc[0].tsMs);
        if (accRecs.length) {
          /* The FINEST rate present, not the first session's. The grid index is a time, so mixed
             rates align by construction — but the RESOLUTION must be able to hold the fastest stream
             or two of its samples round to the same slot and one is silently overwritten. The Verity
             moved 52 -> 26 -> 416 Hz across 2026-08-02 when SDK mode was toggled; taking `[0]` there
             would have quantised the fastest sessions onto a coarse grid. A finer grid only costs
             holes, which the DSP already treats as missing rather than as stillness. */
          const fsAcc = accRecs.reduce((mx, r) => Math.max(mx, r.accFs || 0), 0) || 51;
          const t0Acc = accRecs[0].acc[0].tsMs;
          const tEnd = accRecs.reduce((mx, r) => Math.max(mx, r.acc[r.acc.length - 1].tsMs), t0Acc);
          const nGrid = Math.round(((tEnd - t0Acc) / 1000) * fsAcc) + 1;
          const CAP = 36 * 3600 * 200;
          if (accRecs.length > 1 && nGrid > 0 && nGrid <= CAP) {
            const grid = new Array(nGrid);
            for (const r of accRecs) {
              for (const smp of r.acc) {
                const i = Math.round(((smp.tsMs - t0Acc) / 1000) * fsAcc);
                if (i >= 0 && i < nGrid) grid[i] = smp;
              }
            }
            let filled = 0;
            for (let i = 0; i < nGrid; i++) {
              if (grid[i]) filled++;
              else grid[i] = { x: NaN, y: NaN, z: NaN, tsMs: t0Acc + (i / fsAcc) * 1000 };
            }
            grid._mount = 'h10-strap'; // `accH10` holds files of the H10 alone
            rec.deviceACC = grid;
            rec.accFs = fsAcc;
            const pct = ((filled / nGrid) * 100).toFixed(0);
            const hrs = ((tEnd - t0Acc) / 3600e3).toFixed(1);
            console.log(`    \u00b7 ${p.key}: H10 ACC \u2014 ${accRecs.length} session(s) on one grid, ${pct}% of ${hrs} h covered (rest padded as holes)`);
          } else {
            const best = accRecs.reduce((b, r) => (r.acc.length > b.acc.length ? r : b), accRecs[0]);
            best.acc._mount = 'h10-strap';
            rec.deviceACC = best.acc;
            rec.accFs = best.accFs;
          }
        }
      }
      const ex = ECGDex.compute(rec, { ...COMMON, epochWindow, source: 'polar-h10-ecg' });
      if (leftOut) {
        ex.recording.timing = { ...ex.recording.timing, ...sessionsLeftOutBlock(rec) };
      }
      if (cutBlock) ex.recording.timing = { ...ex.recording.timing, ...cutBlock };
      annotateNoStart(ex, rec, `${p.key}: ECG`);
      const h = hoursOf(ex);
      if (!KEEP_DAYTIME && h != null && h < MIN_HOURS) console.log(`    ⊘ ECGDex  ${h.toFixed(1)} h < --min-hours ${MIN_HOURS} (daytime/short) — skipped`);
      else {
        stateUncutSettle('ecg', ex, () => ctx.ECGDSP.analyze(rec, null));
        row.nodes.push(writeExport(dir, 'ECGDex', p.key, ex));
      }
    } catch (e) {
      console.log(`    ✗ ECGDex  ${e.message}`);
    }

  /* PpgDex — Verity HR MUST come from raw _PPG (device _HR.txt is all-zero; _PPI is header-only).
     ACC+GYRO drive the per-epoch motionIndex. */
  // Same as ECGDex above: a night with no PPG is a partial night, not a broken one.
  if (wantNode('PpgDex') && p.ppg && p.ppg.length)
    try {
      const rec = mergePpg(p.ppg.map((f) => PpgDex.parsePPG(readFileSync(f.full, 'utf8'), { runsText: readRuns(f.full, 'PPG') })));
      // The IMU companions stay single-session: they only drive the per-epoch motionIndex, and the
      // 775 MB ACC union is the one that would blow the string limit. Documented, not silent.
      /* EVERY concurrent session, not `[0]`.
         `[0]` discarded 99 % of the night. Measured on 2026-07-26: 50 Verity ACC fragments totalling
         229 MB, of which the first held 2.2 MB — so PpgDex's motionIndex, posture, every magnetometer
         feature and the movement_onset impulse were all computed from roughly the first two minutes of
         each night. The H10 ACC path already learned this ("`[0]` was wrong … the earliest session is
         often a settling fragment") and was fixed to a padded uniform grid; this path was never given
         the same treatment.

         A GRID is not needed here, and that is the whole reason the fix differs from the H10's.
         `accExtras` indexes deviceACC as UNIFORMLY sampled, so a plain concat there would time-shift
         every sample after a gap. PpgDex instead times each row through `relSecOf`, which reads an
         ABSOLUTE per-row stamp — so a time-ordered concat is already correctly placed, and silence
         between fragments is simply absent rather than mis-timed.

         `relNs` must be dropped, though: it is the DEVICE counter and restarts at 0 in every fragment,
         so `relSecOf` would fold all 50 sessions onto the first one's window. Clearing it makes the
         helper fall through to the absolute `tMs` path. Millisecond resolution is ample for a 0.25 s
         motion grid. */
      /* `stream` names the sidecar, and only the accelerometer has a writer: `runsSidecarPath` keys
         on the path's own `_<stream>.txt` tail, so handing a `_GYRO.txt` path the stream 'ACC' would
         name nothing and read as a missing witness. Each fragment is parsed on its own, BEFORE the
         rows merge, so a per-file sidecar's indices are still its own. */
      const xyz = (l, stream) => {
        if (!l || !l.length) return null;
        const rows = [];
        for (const f of l) {
          const raw = readFileSync(f.full, 'utf8');
          const runsText = stream ? readRuns(f.full, stream) : undefined;
          const parsed = runsText ? ctx.PPGDSP.parseSensorXYZ(raw, { runsText }) : ctx.PPGDSP.parseSensorXYZ(raw);
          for (const r of parsed || []) if (r.tMs != null && isFinite(r.tMs)) rows.push({ ...r, relNs: NaN });
        }
        rows.sort((a, b) => a.tMs - b.tMs);
        return rows.length ? rows : null;
      };
      rec.acc = xyz(p.accVer, 'ACC');
      rec.gyro = xyz(p.gyro, null);
      rec.magn = xyz(p.magn, null);
      const ex = PpgDex.compute(rec, { ...COMMON, epochWindow, source: 'polar-sense-ppg' });
      annotateNoStart(ex, rec, `${p.key}: PPG`);
      const h = hoursOf(ex);
      if (!KEEP_DAYTIME && h != null && h < MIN_HOURS) console.log(`    ⊘ PpgDex  ${h.toFixed(1)} h < --min-hours ${MIN_HOURS} (daytime/short) — skipped`);
      else {
        stateUncutSettle('ppg', ex, () => PPGDSP.analyze(rec, null));
        row.nodes.push(writeExport(dir, 'PpgDex', p.key, ex));
      }
    } catch (e) {
      console.log(`    ✗ PpgDex  ${e.message}`);
    }

  /* ── PpgDexFinger — the O2RING'S OWN plethysmogram through the SAME node ───────────────────────
     `dex-ingest` has always routed `Wellue_*_PPG.txt` to PpgDex as its "legitimate finger PRIMARY",
     and `ppgdex-registry` already grades finger morphology on its own tier — but this fold never fed
     it, so the finger site had never been computed at scale and every corpus run was Verity-only.

     SAME node, SAME code, different site: PpgDex detects the site from the column count (one
     reflectance path = O2Ring finger, three LED columns = Verity), so nothing here has to declare it
     — the export's `recording.site` is derived, not asserted.

     Written under a distinct name rather than as a fourth trio member: the trio is what
     `tch-multinight` and the clock fit consume, and a night without the capture host still has to be
     a complete trio. `countTrioExports` above exists so this file cannot be mistaken for one.

     THE POINT is the comparison it unlocks. The finger and the wrist see the SAME heart through two
     different optical paths, so their PPI series are two independent estimates of one truth — the
     only cross-device interval check this suite can make, since neither device publishes usable
     firmware intervals (the Verity's `_PPI.txt` is often header-only, its `_HR.txt` all-zero, and the
     O2Ring publishes none at all). */
  if (wantNode('PpgDex') && p.o2ppg && p.o2ppg.length)
    try {
      const frec = mergePpg(p.o2ppg.map((f) => PpgDex.parsePPG(readFileSync(f.full, 'utf8'), { runsText: readRuns(f.full, 'PPG') })));
      const fex = PpgDex.compute(frec, { ...COMMON, epochWindow, source: 'o2ring-finger-ppg' });
      annotateNoStart(fex, frec, `${p.key}: O2Ring PPG`);
      const fh = hoursOf(fex);
      if (!KEEP_DAYTIME && fh != null && fh < MIN_HOURS) console.log(`    ⊘ PpgDexFinger  ${fh.toFixed(1)} h < --min-hours ${MIN_HOURS} (daytime/short) — skipped`);
      else {
        writeExport(dir, 'PpgDexFinger', p.key, fex);
        const site = fex.recording && fex.recording.site;
        // The site is DERIVED from the waveform's column count. If it did not come out 'finger' the
        // file was not what this branch assumed, and saying so beats publishing it as one.
        if (site !== 'finger') console.log(`    ⚠ PpgDexFinger  site detected as '${site}', expected 'finger' — check the input layout`);
      }
    } catch (e) {
      console.log(`    ✗ PpgDexFinger  ${e.message}`);
    }

  /* THE MUSE S FOREHEAD — PpgDex's FOREHEAD site, through the road the app takes (PR #5874).
     `PATAlign.decodeMuseOptics` is the ONE decoder of the device frames; this fold calls it and never
     builds a second (`sensor-trio · four corners` scans for a direct `new MuseFrame.OpticsPpg(`). It
     streams each segment, and the decoded text goes through the same `parsePPG` and `mergePpg` as
     the wrist and the finger, with the `_RAWRUNS.txt` sidecar beside it.
     Two constants differ, and `ppgdex-app.js` measured both: the headband reports RECEIVED light, so
     every channel runs under the stated sign -1, and the foot is re-timed in 0.5-3 Hz. The app sets
     both on the parsed record and then `opticalDevice = 'Muse'` on the result, so the export names the
     headband and the `Muse:ppg` channel. This block does the same three steps in the same order.
     ∅ A segment the decoder refuses names its reason and folds nothing; a night whose every segment
     refuses writes no forehead export and prints why, never an empty one. */
  if (wantNode('PpgDex') && p.muse && p.muse.length)
    try {
      const FH = PATAlign.FOREHEAD;
      const recs = [];
      for (const f of p.muse) {
        const handle = { name: f.name, stream: () => Readable.toWeb(createReadStream(f.full)), text: () => Promise.resolve(readFileSync(f.full, 'utf8')) };
        const dec = await PATAlign.decodeMuseOptics(handle);
        if (!dec || !dec.text) {
          console.log(`    ⊘ PpgDexForehead  ${f.name}: ${(dec && dec.reason) || 'no-optical-record'}`);
          continue;
        }
        recs.push(PpgDex.parsePPG(dec.text, { runsText: readRuns(f.full, 'RAW') }));
      }
      const mrec = recs.length ? mergePpg(recs) : null;
      if (!mrec || !mrec.ch || !mrec.ch.length || !mrec.n) console.log('    ⊘ PpgDexForehead  no decoded optical record on this night');
      else {
        mrec._preChannels = mrec.ch.map((c) => PPGDSP.detectChannel(c, mrec.fs, FH.sign));
        mrec.footHiHz = FH.footHiHz;
        const mr = PpgDex.computeResult(mrec, { ...COMMON, epochWindow, source: 'muse-forehead-ppg' });
        mr.opticalDevice = 'Muse';
        const mex = PpgDex.buildNodeExport(mr, COMMON);
        annotateNoStart(mex, mrec, `${p.key}: forehead PPG`);
        const mh = hoursOf(mex);
        if (!KEEP_DAYTIME && mh != null && mh < MIN_HOURS) console.log(`    ⊘ PpgDexForehead  ${mh.toFixed(1)} h < --min-hours ${MIN_HOURS} (daytime/short) — skipped`);
        else writeExport(dir, 'PpgDexForehead', p.key, mex);
      }
    } catch (e) {
      console.log(`    ✗ PpgDexForehead  ${e.message}`);
    }

  /* OxyDex — O2Ring CSV (HH:MM:SS DD/MM/YYYY → Clock Contract rule 4, preferDMY). The Motion
     column supplies this corner's motionIndex. fileMeta name is already serial-free. */
  if (wantNode('OxyDex'))
    try {
      /* .dat → CSV text via OxyDex's OWN decoder (the same one the browser drop path uses), because
       compute() takes {samples|rows|text} and never bytes. Not a second implementation: the 3-byte
       layout, the 0xFF 0xFF trailer, the motion×2 scale and the filename→t0 rule live in exactly one
       place. Verified equivalent on 2026-07-06, the night that has both files. */
      // SpO2 merges as TEXT: the whole-night union is at most 1.4 MB in this corpus, nowhere near the
      // string limit, and every row carries its own absolute stamp so concatenation in time order is
      // exactly the same record the ring would have written had it never dropped. Header kept once.
      const oxyText = (f) => {
        if (f.kind === 'dat') {
          const bytes = new Uint8Array(readFileSync(f.full));
          if (!OxyDex.isO2RingBin(bytes)) throw new Error(`not an O2Ring native binary: ${f.name}`);
          const report = {};
          const csv = OxyDex.decodeO2RingBinToCSV(bytes, f.name, null, report);
          const note = ringUnreadNote(f.name, report.unread);
          if (note) console.log(`    ⚠ OxyDex  ${note}`);
          return csv;
        }
        return readFileSync(f.full, 'utf8');
      };
      const parts = p.oxy.map(oxyText).filter((t) => t && t.trim());
      if (!parts.length) throw new Error('no readable O2Ring session');
      const text = joinRingText(parts);
      const isDat = p.oxy.some((f) => f.kind === 'dat');
      const oxyIn = { text, fileMeta: { name: p.oxy[0].name } };
      const ex = OxyDex.compute(oxyIn, { ...COMMON, epochWindow, source: isDat ? 'o2ring-dat' : 'o2ring-csv' });
      if (!ex) throw new Error(ringRefusalText(OxyDex.computeRefusal(oxyIn), parts.length));
      const h = hoursOf(ex);
      if (!KEEP_DAYTIME && h != null && h < MIN_HOURS) console.log(`    ⊘ OxyDex  ${h.toFixed(1)} h < --min-hours ${MIN_HOURS} (daytime/short) — skipped`);
      else {
        stateUncutSettle('oxy', ex);
        row.nodes.push(writeExport(dir, 'OxyDex', p.key, ex));
      }
    } catch (e) {
      console.log(`    ✗ OxyDex  ${e.message}`);
    }

  // The stamp is the ONLY thing --skip-existing trusts, so it is written only when all three exports
  // actually landed. A partial night (a node threw, or the run was OOM-killed) stays unstamped and is
  // recomputed next time rather than being mistaken for done.
  if (row.nodes.length === 3) {
    writeFileSync(
      join(dir, STAMP),
      JSON.stringify(
        { inputsDigest: inputDigest(p), inputsContent: inputContent(p), codeDigest: CODE_DIGEST, nodes: row.nodes.map((n) => n.node).sort(), exports: bindExports(dir, NIGHT_WROTE.slice().sort()) },
        null,
        2
      ) + '\n'
    );
  }

  /* ── CLOCK FIT vs the CPAP (optional: --cpap <DATALOG>) ─────────────────────────────────────
     A CPAP has no user-settable clock and cannot be NTP-disciplined, so its offset is permanent and
     must be MEASURED. Each wearable channel is fitted independently and printed separately, because
     agreement between unrelated mechanisms — oxygen transport, autonomic tone, body movement — is
     what makes the number credible. One blended figure would hide the disagreement worth seeing.

     Degrades by design: whatever subset of nodes produced events is used, and a channel that cannot
     contribute is printed WITH ITS REASON rather than omitted. A night with no CPAP data, or none
     that fits, prints that plainly instead of a fabricated correction. */
  /* NOT in a --only-node child. The fit reads all THREE node-exports off disk, so a child that owns
     one node sees only whatever siblings happen to have finished — and under node-split the FIRST
     child sees none, reporting "no channel could be estimated" for a night that fits perfectly well.
     The same night then prints three different answers depending on which child you read.

     This is the exact hazard the stamp below already documents — "no single child can see its
     siblings" — solved the same way: the parent runs it once, after every node has landed. */
  if (!ONLY_NODE) row.clockFit = printClockFit(dir, p.key);
  if (!ONLY_NODE) row.driftFit = printDriftFit(dir, p.key);
  /* ⚠️ THESE TWO WERE ONLY ON THE OTHER PATH, AND THE OTHER PATH ALMOST NEVER RUNS.
     There are two completion paths for a night: this one, where a child owns the WHOLE night, and the
     parent's `if (node)` branch, which handles a night whose nodes were split across children. The
     sidecars were added to the parent branch alone. But node-split is enabled only when
     `work.length < plan.jobs` — FEWER nights than job slots — so every ordinary corpus fold takes THIS
     path and silently wrote neither sidecar. Measured: a 40-night fold produced 0 `agreement_*.json`
     and 0 `arrival_*.json`, while small batches (which do split) produced them for every night. The
     feature looked correct because the case it was developed against is the rare one.
     Guarded by `!ONLY_NODE` for the same reason as the fits directly above: a child that owns a single
     node cannot see its siblings' exports, so it would adjudicate a "disagreement" against files that
     have not been written yet. */
  if (!ONLY_NODE && row.nodes.length >= 2) writeAgreement(dir, p.key);
  if (!ONLY_NODE) writeArrival(dir, p.key, p);

  summary.push(row);
}

/* ── 5 · verdict ─────────────────────────────────────────────────────────── */
const complete = summary.filter((r) => r.nodes.length === 3);
console.log(`\n${'─'.repeat(64)}`);
console.log(`nights written : ${summary.length}`);
console.log(`complete trios : ${complete.length}  (all three node-exports)`);
/* ── THE RING-CLOCK CROSS-CHECK, SURFACED ─────────────────────────────────────────────────────────
   `datTimefit.disagrees` compares two INDEPENDENT measurements of one quantity — the .dat time-fit
   against the ring's own RTC readback — and the comment where it is computed calls the disagreement
   "the finding". It was computed, serialized into `arrival_<night>.json`, and read by NOTHING: that
   artefact had one writer and zero readers, so a verdict that reads as a check was never a check.
   This block is its first consumer, and it reads the file off disk exactly as that artefact's own
   comment says a downstream consumer should — which also makes the sidecar demonstrably readable
   rather than write-only.
   An UNREADABLE artefact is reported, never skipped: silently dropping it would reproduce the defect
   one layer down, since "no disagreements" and "nothing was examined" would print identically. */
const clockDisagree = [];
const arrivalUnreadable = [];
const arrivalRead = [];
for (const r of summary) {
  const ap = join(OUT, r.key, `arrival_${r.key}.json`);
  if (!existsSync(ap)) continue; // no ring sidecar that night — the ordinary phone-captured case
  try {
    const a = JSON.parse(readFileSync(ap, 'utf8'));
    arrivalRead.push(a);
    if (arrivalDisagrees(a)) clockDisagree.push(r.key);
  } catch {
    arrivalUnreadable.push(r.key);
  }
}
console.log(ringClockFoldLine(arrivalRead)); // printed EVERY run: "0 disagreements" alone cannot say what was examined
if (clockDisagree.length)
  console.log(
    `ring-clock ⚠   : ${clockDisagree.length} night(s) where the .dat time-fit DISAGREES with the RTC\n` +
      `                 readback by more than the observed drift allows — two measurements of one\n` +
      `                 offset that do not reconcile: ${clockDisagree.join(', ')}`
  );
if (arrivalUnreadable.length)
  console.log(`arrival sidecar: ${arrivalUnreadable.length} unreadable — the clock cross-check could NOT be read\n` + `                 for: ${arrivalUnreadable.join(', ')}`);
const noMotion = complete.filter((r) => r.nodes.some((n) => n.motion === 0)).length;
if (noMotion)
  console.log(
    `motion gaps    : ${noMotion} night(s) have a corner with 0 motion epochs\n` +
      `                 (ECGDex does not stamp motionIndex on its epochs today — see\n` +
      `                  ecgdex-dsp.js epoch push; PpgDex/OxyDex do. The motion-ρ leg of\n` +
      `                  TCH FU-III §1 needs that DSP change, not more data.)`
  );
if (!CHILD) publishPopulation(work.length);
if (!CHILD) console.log(foldLedgerLine(writeFoldLedger(trio, { dry: DRY })));
/* Printed by every process that folded, a child included: the parent reads no sidecar itself. */
const runsValidity = validityLine(RUNS_TALLY);
if (runsValidity) console.log(runsValidity);
if (!CHILD) {
  console.log(clearedLine(clearedInProcess));
  const fv = writeFoldVerdict(LIMIT ? trio.slice(0, LIMIT) : trio, gateRun, { clearedBefore: clearedInProcess });
  console.log(foldVerdictBlock(fv));
  /* The module ends without `process.exit`, so the exit code was 0 whatever the fold landed. */
  process.exitCode = foldExitCode(fv.status);
}
console.log(`\nnext: node tools/tch-multinight.mjs --dir ${opt('--out', 'uploads/trio')}`);
