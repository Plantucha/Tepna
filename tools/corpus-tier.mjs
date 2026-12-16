/*
 * corpus-tier.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * KEEP THE LAST 30 NIGHTS LOCAL; EVERYTHING OLDER BECOMES A SYMLINK INTO THE NAS. Owner-ruled
 * 2026-09-20, in eight parts, each of which shapes a line below: the window is the 30 most recent
 * NIGHTS by count (a capture gap does not drain the local set — the same rule `keep_nights` applies on
 * vigil), not 30 calendar days; a file that ages out is REPLACED BY A SYMLINK into the NAS copy, never
 * deleted, so every reader that resolves through `/srv/data/tepna-corpus/` keeps working over NFS;
 * undated files (synthetic/, workshop-imports/, `.trio-stamp`, loose exports) STAY LOCAL ALWAYS as the
 * fixed reference set; ZERO-BYTE files stay local too (a marker's existence is its signal — `.archived` —
 * and a symlink into an unmounted NAS reads as absent, silently flipping it; there is nothing to save);
 * the NAS twin is verified by SIZE AND SHA-256 before the local copy is touched;
 * it runs at 14:30 daily, an hour after the vigil pull, so the newest night is counted first.
 *
 * WHY THIS EXISTS. `/srv/data` reached 96 % on 2026-09-20 with the canonical corpus at 174 GB and the
 * TrueNAS holding a verified full duplicate (60,380 files, path+size parity both directions). The
 * corpus grows ~0.6 GB per 12 h; without a tier the disk fills in days and the vigil pull writes into
 * a full volume. Deleting is not an option: 391 symlinks in the primary checkout, `verify-fixtures`,
 * every `regen-*-goldens` and `trio-batch` resolve into this tree, and the reference sets the fixtures
 * are built on are all older than 30 nights.
 *
 * WHAT "A NIGHT" IS. A file's night is, in order: a `YYYY-MM-DD` directory component in its path; a
 * `YYYYMMDD` stamp in its filename (year 2025–2027, month 01–12, day 01–31); otherwise NONE, and a
 * file with no night is never tiered. Distinct nights sort descending; the top `--keep` stay local.
 *
 * SYNC BEFORE TIER (added 2026-09-21 after the first real run refused 29 files). The migration copied a
 * SNAPSHOT; nothing carried new arrivals forward — the rig's daily vigil pull lands nights on
 * `/srv/data` that the NAS never sees (vigil's own push goes to a different NAS dataset), and the
 * `.archived` markers the pull writes exist only here. So a regular file with no NAS twin is first
 * COPIED to the NAS (`fs.copyFile`, additive, never overwrites, never deletes), and only then is it a
 * tier candidate. Symlinks are never synced — they already point into the NAS. The copy count is
 * printed; a copy that fails leaves the file local and counts as refused.
 *
 * WHAT IT REFUSES. A gate that cannot see must not report green: if the NAS root is not a mountpoint,
 * or holds fewer than `--nas-min-files`, it exits 2 having changed nothing. A file whose NAS twin is
 * missing, or differs in size or hash, is LEFT LOCAL and counted as `refused` — the exit is 3 if any
 * were, so a timer failure is visible in `systemctl --user status`. A symlink already pointing into
 * the NAS is skipped (idempotent). Replacement is atomic: symlink to a temp name, then rename over.
 *
 * ⚠️ THE HASH IS THE COST. The first run hashes ~110 GB over NFS (~45 min at the measured 48 MB/s);
 * every later run hashes one night's worth. `--fast` compares size only and exists for a dry-run
 * preview, never for the real replacement — the owner ruled full hashing, and a size match is what
 * every rsync failure mode looks like from outside.
 *
 * WHAT IT REPORTS ABOUT ITSELF. The run prints its own resident high-water (`VmHWM`) and the largest
 * `VmSwap` it sampled, because systemd's "memory peak" cannot answer what the job HOLDS: that figure is
 * the cgroup's `memory.peak` and it charges reclaimable page cache, so a run that copies 52 GB and
 * hashes both sides pins it at the cap whatever the heap does (residue
 * `2026-09-23-memorypeak-is-a-cgroup-figure`, `2026-10-20-corpus-tier-swap-can-hide-an-over-cap-heap`).
 * The two figures are this PROCESS's, they are not comparable to `MemoryPeak`, and the report says so.
 *
 * Usage:
 *   node tools/corpus-tier.mjs --dry-run              # print the plan, change nothing
 *   node tools/corpus-tier.mjs                        # replace, with full verification
 *   node tools/corpus-tier.mjs --keep 30 --src /srv/data/tepna-corpus --nas /mnt/nas/tepna-corpus
 * `--skip-mount-check` exists for the plant test only — never in the timer unit.
 *   node tools/corpus-tier.mjs --selftest --json     # the refusal plant on a scratch pair, as ONE verdict (CI, no corpus)
 * Exit: 0 clean · 2 NAS unavailable (nothing changed) · 3 some files refused (rest replaced)
 *
 * VERDICT (wave-2 adopter, VERDICT-CONTRACT §1): `--json` prints ONE tepna.verdict/1 object on stdout
 * (the human report moves to stderr). The decision is "every tiered file had a byte-identical NAS twin":
 * PASS = 0 refused and 0 sync failures; FAIL names the refusals; NOT_RUN when the NAS is not there.
 * `--selftest` runs the tool on a scratch src/nas pair — a control twin, a same-size twin with ONE byte
 * flipped, a zero-byte marker — and its verdict is whether the plant was REFUSED by sha256, the control
 * tiered and the marker kept local: the run #2784's byte audit did by hand, as the tool's own check.
 */
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* ── THE CHECKOUT ROOT, WHICH IS NOT ALWAYS ONE LEVEL ABOVE THIS FILE ───────────────────────────
   `import.meta.url` is this file's path when the tool is run as a file, and the CWD when it is run
   from stdin — `git show origin/main:tools/corpus-tier.mjs | node --input-type=module -`, which is
   how a caller pins the tool to a REF rather than to the working tree. In that case
   `dirname(import.meta.url)` is wherever the caller happened to stand, so `../verdict.js` resolved
   against it points at a sibling of the CWD and the tool dies before doing anything:

     Error: Cannot find module '/tmp/<wherever-the-caller-stood>/verdict.js'

   Resolution is therefore by SEARCH, not by arithmetic on this file's location, and it refuses
   rather than guessing:
     1. `TEPNA_ROOT`, for a caller that knows (a unit, a harness, a worktree-aware script);
     2. else walk UP from this file's parent and then from the CWD, to the first directory holding
        `verdict.js` AND `package.json` — BOTH, because either alone matches too much;
     3. else REFUSE, naming everything that was tried. A tool that cannot find its own spine must not
        fall back to a path that might exist and belong to a different checkout. */
const HERE = path.dirname(fileURLToPath(import.meta.url));
function findCheckoutRoot() {
  const tried = [];
  const holdsSpine = (d) => {
    try {
      return statSync(path.join(d, 'verdict.js')).isFile() && statSync(path.join(d, 'package.json')).isFile();
    } catch {
      return false;
    }
  };
  if (process.env.TEPNA_ROOT) {
    const r = path.resolve(process.env.TEPNA_ROOT);
    if (holdsSpine(r)) return r;
    tried.push('TEPNA_ROOT=' + r);
  } else {
    tried.push('TEPNA_ROOT (unset)');
  }
  /* This file's own parent FIRST, so the ordinary invocation stays independent of where the caller
     stands; the CWD only matters under a pipe, where the first is meaningless. */
  for (const start of [path.join(HERE, '..'), process.cwd()]) {
    let d = path.resolve(start);
    for (;;) {
      if (holdsSpine(d)) return d;
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
    tried.push('walked up from ' + path.resolve(start));
  }
  console.error('✕ corpus-tier: cannot find the checkout root — no directory holds BOTH verdict.js and package.json.');
  console.error('  tried: ' + tried.join(' · '));
  console.error('  Set TEPNA_ROOT=<checkout>, or run from inside one. Nothing was read and nothing was written.');
  process.exit(2);
}
const ROOT = findCheckoutRoot();
const Verdict = createRequire(path.join(ROOT, 'package.json'))(path.join(ROOT, 'verdict.js'));
/* THE POPULATION SPINE IS LOADED THROUGH `ROOT`, NEVER BY A RELATIVE SPECIFIER — the same reason
   `verdict.js` is. A static `./corpus-scope-core.mjs` reads correct by inspection and dies under the
   piped invocation this file's selftest pins, because `import.meta.url` is the CWD there. Measured
   2026-11-02: the static form reds `pipedRunResolvesItsSpine` and `pipedWithNoRootRefusesNamingBoth`
   with `Cannot find module`, which is the bug the header above exists to prevent. */
const { gitCommitOf, populationVerdict, ruleLine, snapshotEntries } = await import(pathToFileURL(path.join(ROOT, 'tools', 'corpus-scope-core.mjs')).href);
/* The held-memory reader rides the SAME path, for the same reason — and the selftest proved it:
   the static `./proc-mem-core.mjs` form reds `pipedRunResolvesItsSpine` and
   `pipedWithNoRootRefusesNamingBoth`, exactly as the comment above predicts. */
const { memFold, memMiB, newMemAcc, parseProcMem, readProcMem } = await import(pathToFileURL(path.join(ROOT, 'tools', 'proc-mem-core.mjs')).href);

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const flag = (k) => args.includes(k);
const SRC = path.resolve(opt('--src', '/srv/data/tepna-corpus'));
const NAS = path.resolve(opt('--nas', '/mnt/nas/tepna-corpus'));
/* ── A WINDOW THAT IS NOT A NUMBER TIERS THE WHOLE CORPUS OUT ────────────────────
   `Number(opt('--keep', '30'))` read `--keep abc` as NaN, and `sorted.slice(0, NaN)` keeps NOTHING:
   every night went to the NAS, at exit 0, with no line naming the value. The same shape on
   `--nas-min-files` is worse. `++nasCount >= NaN` never breaks, so the mount check walks the WHOLE
   NAS, and `nasCount < NaN` is then false, so it never refuses either. Both guards name the flag and
   the value, and both run BEFORE the walk.
   ZERO STAYS LEGAL ON `--keep`. This tool's own selftest passes `--keep 0` to tier its one night
   out, so a guard that refused zero would refuse the only plant the file has. Zero on
   `--nas-min-files` is refused by name, because a floor of zero disables the mount check that
   `--skip-mount-check` already turns off on purpose. */
function wholeOpt(key, dflt, min, noun) {
  const i = args.indexOf(key);
  /* Shrike 2127 A1: a STATED flag must carry a whole number. `--keep " "` read Number(" ") = 0, which
     is legal, so a blank value tiered the whole corpus out; a stated flag with no value fell back to
     the default and said nothing. Only an unstated flag takes the default. */
  const raw = i >= 0 ? args[i + 1] : dflt;
  const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(n) || n < min) {
    console.error(`${key} must be a whole number of ${noun}, ${min} or more, and it reads ${raw === undefined ? 'no value' : JSON.stringify(raw)}`);
    console.error('  nothing was walked, tiered or deleted: a window this tool cannot read would tier the whole corpus out at exit 0');
    process.exit(2);
  }
  return n;
}
const KEEP = wholeOpt('--keep', '30', 0, 'nights');
const NAS_MIN_FILES = wholeOpt('--nas-min-files', '1000', 1, 'files');
const DRY = flag('--dry-run');
const FAST = flag('--fast');
const SKIP_MOUNT = flag('--skip-mount-check'); // TEST ONLY: plants run on a tmpdir, not a mount
const JSON_OUT = flag('--json');
const SELFTEST = flag('--selftest');
// under --json the human report goes to stderr so stdout is one parseable document
const out = (line) => (JSON_OUT ? console.error(line) : console.log(line));
const POP_UNIT = 'files';
const POP_EV = ['tools/corpus-tier.mjs', 'tools/corpus-scope-core.mjs'];

/* ── WHAT THE JOB HOLDS, WHICH `MemoryPeak` CANNOT SAY ──────────────────────────────────
   The reader itself now lives in `tools/proc-mem-core.mjs`, because `mutate.mjs` needs the same
   figures for its WORKERS and a second copy of a memory threshold is the drift CLAUDE.md warns
   about. The core file carries the full reasoning: `VmHWM` needs no sampler, `VmSwap` has no
   high-water so only a sampled maximum is honest, and an absent field is null with a reason. */
const memHeld = newMemAcc();

const MEM_EVERY = 500; // one 4 KiB read per 500 files, so the sampler is not the cost it measures
const memSample = () => memFold(memHeld, readProcMem());

function emitVerdict({ status, eligible, checked, result, reason, gate }) {
  let commit = null;
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: path.join(HERE, '..'), encoding: 'utf8' }).trim();
  } catch {
    /* no git */
  }
  const v = Verdict.make({
    gate: gate || 'corpus-tier',
    status,
    population: { checked, eligible, excluded: eligible - checked },
    criterion: { name: 'every-tiered-file-has-a-byte-identical-nas-twin', threshold: 0, unit: 'refused files', direction: 'eq' },
    result: status === 'NOT_RUN' ? null : result,
    evidence: ['tools/corpus-tier.mjs'].concat(SELFTEST ? [] : [SRC, NAS]),
    reason: reason === undefined ? null : reason,
    producedBy: commit ? { tool: 'tools/corpus-tier.mjs', commit } : { tool: 'tools/corpus-tier.mjs', commit: null, commitReason: 'git rev-parse unavailable' }
  });
  const check = Verdict.validate(v);
  if (!check.ok) throw new Error(`corpus-tier produced an invalid verdict: ${check.errors.join('; ')}`);
  process.stdout.write(JSON.stringify(v, null, 1) + '\n');
}

/* The refusal plant as a selftest: a scratch pair with a control (byte-identical twin ⇒ tiered), a
   plant (same size, byte 4000 flipped ⇒ REFUSED by sha256, NAS twin left untouched) and a zero-byte
   marker (kept local). Runs this tool as a child so the judged path is the real CLI path. */
async function selftest() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'corpus-tier-selftest-'));
  const src = path.join(root, 'src'),
    nas = path.join(root, 'nas');
  const night = 'uploads/trio/2026-01-01';
  await fs.mkdir(path.join(src, night), { recursive: true });
  await fs.mkdir(path.join(nas, night), { recursive: true });
  const body = Buffer.alloc(8192, 7);
  await fs.writeFile(path.join(src, night, 'control.dat'), body);
  await fs.writeFile(path.join(nas, night, 'control.dat'), body);
  const planted = Buffer.from(body);
  planted[4000] ^= 0x01;
  await fs.writeFile(path.join(src, night, 'plant.dat'), body);
  await fs.writeFile(path.join(nas, night, 'plant.dat'), planted);
  await fs.writeFile(path.join(src, night, 'marker.done'), Buffer.alloc(0));
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--src', src, '--nas', nas, '--keep', '0', '--nas-min-files', '1', '--skip-mount-check', '--json'], { encoding: 'utf8' });
  /* Shrike 2127 A1: a blank `--keep`, and a `--keep` with no value, refuse by name before any walk. */
  const blankSrc = path.join(root, 'blank-src'),
    blankNas = path.join(root, 'blank-nas');
  await fs.mkdir(blankSrc, { recursive: true });
  await fs.mkdir(blankNas, { recursive: true });
  const keepRun = (tail) =>
    spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--src', blankSrc, '--nas', blankNas, '--nas-min-files', '1', '--skip-mount-check', '--json', ...tail], { encoding: 'utf8' });
  const blankKeep = keepRun(['--keep', ' ']);
  const noValueKeep = keepRun(['--keep']);
  let child = null;
  try {
    child = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
  } catch {
    /* judged below */
  }
  const control = await fs.lstat(path.join(src, night, 'control.dat')).then(
    (st) => st.isSymbolicLink(),
    () => false
  );
  const plantLocal = await fs.lstat(path.join(src, night, 'plant.dat')).then(
    (st) => st.isFile(),
    () => false
  );
  const nasPlant = await fs.readFile(path.join(nas, night, 'plant.dat')).then(
    (b) => Buffer.compare(b, planted) === 0,
    () => false
  );
  const markerLocal = await fs.lstat(path.join(src, night, 'marker.done')).then(
    (st) => st.isFile() && st.size === 0,
    () => false
  );
  /* ── THE PIPED INVOCATION, WHICH IS HOW A CALLER PINS THIS TOOL TO A REF ────────────────────────
     `git show origin/main:tools/corpus-tier.mjs | node --input-type=module -` used to die before
     doing anything, because `import.meta.url` is the CWD under a pipe. Driven as REAL child
     processes from a temp cwd, because that is the only place the bug lives — the resolution reads
     correct by inspection and was wrong in practice.

     The tool's own arguments are deliberately invalid: what is under test is whether the module
     LOADS, and reaching its own "not an NFS mountpoint" refusal proves it did. `Cannot find module`
     means it did not. */
  const srcText = await fs.readFile(fileURLToPath(import.meta.url), 'utf8');
  const foreign = await fs.mkdtemp(path.join(os.tmpdir(), 'corpus-tier-foreign-'));
  const pipeRun = (env) =>
    spawnSync(process.execPath, ['--input-type=module', '-', '--src', path.join(foreign, 'nope'), '--nas', path.join(foreign, 'nope2'), '--json'], {
      input: srcText,
      cwd: foreign,
      encoding: 'utf8',
      env: { ...process.env, ...env }
    });
  const piped = pipeRun({ TEPNA_ROOT: ROOT });
  const pipedNoRoot = pipeRun({ TEPNA_ROOT: '' });
  await fs.rm(foreign, { recursive: true, force: true });
  const loadedUnderPipe = !/Cannot find module/.test(String(piped.stderr) + String(piped.stdout));
  const refusedNamingBoth = /cannot find the checkout root/.test(String(pipedNoRoot.stderr)) && /TEPNA_ROOT/.test(String(pipedNoRoot.stderr)) && /walked up from/.test(String(pipedNoRoot.stderr));

  /* ── THE FIGURE THE PARENT ROW ASKED FOR, PROVEN AGAINST A KNOWN ALLOCATION ───────────────
     A reader that returns a plausible number for every input proves nothing, so the ballast leg moves
     the figure by a known amount, and the three parser legs feed it text whose answer is known. The
     allocation is touched: an untouched `Buffer.alloc` need never become resident. */
  const memReal = readProcMem();
  const BALLAST_MIB = 96;
  let ballast = Buffer.alloc(BALLAST_MIB * 1024 * 1024);
  ballast.fill(1);
  const ballastBytes = ballast.length;
  const memAfterBallast = readProcMem().hwmKb;
  ballast = null;
  const memGrewMiB = memReal.hwmKb === null || memAfterBallast === null ? null : (memAfterBallast - memReal.hwmKb) / 1024;
  const memShaped = parseProcMem('Name:\tnode\nVmHWM:\t 1234 kB\nVmRSS:\t  567 kB\nVmSwap:\t    8 kB\n');
  const memPartial = parseProcMem('VmHWM:\t 1234 kB\nVmRSS:\t 1000 kB\n');
  const memEmpty = parseProcMem('');
  const memFolded = memFold({ samples: 0, vmHWMKb: null, vmRSSMaxKb: null, vmSwapMaxKb: null, reason: null }, { hwmKb: 100, rssKb: 90, swapKb: 10, reason: null });
  memFold(memFolded, { hwmKb: 100, rssKb: 40, swapKb: 3, reason: null });
  memFold(memFolded, { hwmKb: null, rssKb: null, swapKb: null, reason: 'absent' });

  /* ── THE SOURCE MUST NOT BE THE DESTINATION ────────────────────────────────────
     The plant builds the rig's own shape: the source root is a symlink into the NAS. The control is
     the planted file's KIND after the run. A run that proceeded would have found a byte-identical
     twin of every file — itself — and replaced it with a symlink to itself, reporting PASS. */
  const sameRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'corpus-tier-sametree-'));
  const sameNas = path.join(sameRoot, 'nas'),
    sameLink = path.join(sameRoot, 'src');
  await fs.mkdir(path.join(sameNas, night), { recursive: true });
  await fs.writeFile(path.join(sameNas, night, 'control.dat'), body);
  await fs.symlink(sameNas, sameLink);
  const sameRun = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--src', sameLink, '--nas', sameNas, '--keep', '0', '--nas-min-files', '1', '--skip-mount-check', '--json'], {
    encoding: 'utf8'
  });
  let sameVerdict = null;
  try {
    sameVerdict = JSON.parse(sameRun.stdout.slice(sameRun.stdout.indexOf('{')));
  } catch {
    /* judged below */
  }
  const sameFileSurvived = await fs.lstat(path.join(sameNas, night, 'control.dat')).then(
    (st) => st.isFile() && st.size === body.length,
    () => false
  );
  await fs.rm(sameRoot, { recursive: true, force: true });

  /* ── AN EMPTY SOURCE IS NOT A ZERO ─────────────────────────────────────────────
     The NAS side holds a night, so the mount tests pass and the source alone is bare. Every count a
     run prints there reads 0, which stands for an unreachable corpus as readily as an empty one. */
  const emptyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'corpus-tier-emptysrc-'));
  const emptySrc = path.join(emptyRoot, 'src'),
    emptyNas = path.join(emptyRoot, 'nas');
  await fs.mkdir(emptySrc, { recursive: true });
  await fs.mkdir(path.join(emptyNas, night), { recursive: true });
  await fs.writeFile(path.join(emptyNas, night, 'control.dat'), body);
  const emptyRun = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--src', emptySrc, '--nas', emptyNas, '--keep', '0', '--nas-min-files', '1', '--skip-mount-check', '--json'], {
    encoding: 'utf8'
  });
  let emptyVerdict = null;
  try {
    emptyVerdict = JSON.parse(emptyRun.stdout.slice(emptyRun.stdout.indexOf('{')));
  } catch {
    /* judged below */
  }
  await fs.rm(emptyRoot, { recursive: true, force: true });

  /* ── THE WINDOW GUARD, PLANTED AS A RUN (report 447 A3) ──────────────────────────
     Every leg runs the real CLI over a tree whose one night HAS a byte-identical twin on the NAS
     side, so a run that proceeded would tier it. That is the control: a refusal must leave the file
     regular. `--keep 0` is the counter-control, because zero is a supported window and the arms
     above rely on it, so these legs refuse for the VALUE rather than because every run refuses. */
  const gRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'corpus-tier-window-'));
  const gSrc = path.join(gRoot, 'src'),
    gNas = path.join(gRoot, 'nas');
  await fs.mkdir(path.join(gSrc, night), { recursive: true });
  await fs.mkdir(path.join(gNas, night), { recursive: true });
  await fs.writeFile(path.join(gSrc, night, 'control.dat'), body);
  await fs.writeFile(path.join(gNas, night, 'control.dat'), body);
  const gRun = (extra) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--src', gSrc, '--nas', gNas, '--skip-mount-check', '--json', ...extra], { encoding: 'utf8' });
  const keepNaN = gRun(['--keep', 'abc', '--nas-min-files', '1']);
  const keepNeg = gRun(['--keep', '-1', '--nas-min-files', '1']);
  const keepFrac = gRun(['--keep', '1.5', '--nas-min-files', '1']);
  const floorZero = gRun(['--keep', '0', '--nas-min-files', '0']);
  const refusedLeftRegular = await fs.lstat(path.join(gSrc, night, 'control.dat')).then(
    (st) => st.isFile() && !st.isSymbolicLink(),
    () => false
  );
  const keepZero = gRun(['--keep', '0', '--nas-min-files', '1']);
  const keepZeroTiered = await fs.lstat(path.join(gSrc, night, 'control.dat')).then(
    (st) => st.isSymbolicLink(),
    () => false
  );
  await fs.rm(gRoot, { recursive: true, force: true });

  const res = child && child.result ? child.result : {};
  const checks = {
    /* ANTI-VACUITY: an empty stdout AND stderr would make both checks below pass by examining
       nothing — the examined-nothing shape, in a plant. */
    pipedChildActuallyRan: !!(String(piped.stdout) + String(piped.stderr)).trim(),
    pipedRunResolvesItsSpine: loadedUnderPipe,
    pipedWithNoRootRefusesNamingBoth: refusedNamingBoth,
    childVerdictFAILNamingThePlant: !!(child && child.status === 'FAIL' && /plant\.dat: sha256 differs/.test(child.reason || '')),
    controlTiered: control && res.replaced === 1,
    plantRefusedAndLeftLocal: plantLocal && res.refused === 1,
    corruptNasTwinNotOverwritten: nasPlant,
    zeroByteMarkerKeptLocal: markerLocal && res.zeroByte === 1,
    aBlankKeepRefusesByName: blankKeep.status === 2 && /--keep must be a whole number/.test(String(blankKeep.stderr)),
    aKeepWithNoValueRefusesByName: noValueKeep.status === 2 && /--keep must be a whole number/.test(String(noValueKeep.stderr)),
    childExit3: r.status === 3,
    /* ── ROW 2026-11-18-the-corpus-root-is-one-nfs-symlink-so-nothing-stays-local ──────────
       ANTI-VACUITY first: an empty stdout AND stderr would pass each refusal leg by examining
       nothing — the examined-nothing shape, in a plant. */
    sameTreeChildActuallyRan: !!(String(sameRun.stdout) + String(sameRun.stderr)).trim(),
    aSourceResolvingIntoTheNasRefuses: !!(sameVerdict && sameVerdict.status === 'NOT_RUN' && /source IS the destination/.test(sameVerdict.reason || '') && sameRun.status === 2),
    theRefusedRunLeftEveryFileRegular: sameFileSurvived,
    emptySourceChildActuallyRan: !!(String(emptyRun.stdout) + String(emptyRun.stderr)).trim(),
    anEmptySourceRefusesRatherThanPassOverZero: !!(emptyVerdict && emptyVerdict.status === 'NOT_RUN' && /offers no entry/.test(emptyVerdict.reason || '') && emptyRun.status === 2),
    /* ANTI-VACUITY: a 96 MiB allocation that did not happen would make the growth leg pass by
       examining nothing. */
    ballastWasActuallyAllocated: ballastBytes === BALLAST_MIB * 1024 * 1024,
    procMemAnswersOrNamesWhyNot: (memReal.hwmKb !== null && memReal.rssKb !== null) || !!memReal.reason,
    vmHWMRisesWithAKnownAllocation: memGrewMiB === null ? !!memReal.reason : memGrewMiB >= BALLAST_MIB * 0.75,
    procMemReadsTheThreeFieldsExactly: memShaped.hwmKb === 1234 && memShaped.rssKb === 567 && memShaped.swapKb === 8 && memShaped.reason === null,
    procMemNullsAnAbsentFieldAndNamesIt: memPartial.swapKb === null && memPartial.hwmKb === 1234 && /names no VmSwap/.test(memPartial.reason || ''),
    procMemOverEmptyTextNamesAllThree: memEmpty.hwmKb === null && memEmpty.rssKb === null && memEmpty.swapKb === null && /VmHWM, VmRSS, VmSwap/.test(memEmpty.reason || ''),
    theFoldKeepsTheMaxAndCountsEverySample: memFolded.vmSwapMaxKb === 10 && memFolded.vmRSSMaxKb === 90 && memFolded.samples === 3 && memFolded.reason === 'absent',
    theRealRunReportsItsOwnHighWater: !!(res.memory && Number.isFinite(res.memory.vmHWMKb) && res.memory.samples >= 3),
    /* ── THE POPULATION, ROW 2026-10-21-forty-one-corpus-enumerators-report-no-population ──────
       The denominator is the tree's, and the three legs are the three ways a population lies: it is
       absent, it does not add up, or it moves because the run itself moved it. */
    theRealRunPublishesItsPopulation: !!(res.population && res.population.schema === 'tepna.verdict/1' && res.population.result && res.population.result.rule === 'listTierEntries'),
    /* ONE RULE, TWO VIEWS: the snapshot's denominator IS the tier walk's own offered count, so a
       lister that had drifted from the walk could not read equal here. */
    thePopulationArithmeticCloses: !!(
      res.population &&
      res.population.population.eligible === res.files + res.alreadyLinked &&
      res.files === 3 &&
      res.tierOut === 3 &&
      res.replaced + res.refused + res.zeroByte + res.vanished === res.tierOut &&
      res.undated === 0 &&
      res.keepLocal === 0
    ),
    /* THE CONTROL ON THE SYMLINK ARM: this run replaced one regular file with a symlink, and the
       member set must be unchanged — a lister yielding regular files alone would read that work as
       a population that shrank. */
    tieringAFileDoesNotMoveThePopulation: !!(
      res.population &&
      res.replaced === 1 &&
      res.population.status === 'PASS' &&
      res.population.result.added.length === 0 &&
      res.population.result.removed.length === 0
    ),
    /* ── REPORT 447 A3: A WINDOW THE TOOL CANNOT READ ────────────────────────────
       ANTI-VACUITY first: a child that wrote nothing to either stream would pass every refusal leg
       below by examining nothing — the examined-nothing shape, in a plant. */
    aWindowGuardChildActuallyRan: !!(String(keepNaN.stdout) + String(keepNaN.stderr)).trim(),
    anUnreadableKeepRefusesNamingTheFlag: keepNaN.status === 2 && /--keep must be a whole number of nights/.test(String(keepNaN.stderr)) && /"abc"/.test(String(keepNaN.stderr)),
    aNegativeKeepRefusesNamingTheValue: keepNeg.status === 2 && /"-1"/.test(String(keepNeg.stderr)),
    aFractionalKeepRefusesNamingTheValue: keepFrac.status === 2 && /"1\.5"/.test(String(keepFrac.stderr)),
    aZeroNasFloorRefusesNamingTheFlag: floorZero.status === 2 && /--nas-min-files must be a whole number of files, 1 or more/.test(String(floorZero.stderr)),
    /* THE CONTROL: the tree is the same tree the counter-control tiers, so a guard that refused by
       doing nothing at all would still have to leave this file regular. */
    theRefusedWindowLeftTheTreeUntouched: refusedLeftRegular,
    /* THE COUNTER-CONTROL: zero nights is a supported window, and every arm above passes it. */
    aZeroKeepStaysLegalAndTiers: keepZero.status === 0 && keepZeroTiered,
    /* REPORT 447 A1: the offered total prints before the loop decides, so it says `offered`. */
    theOfferedTotalSaysItIsOffered: /tier out: +\d+ nights, \d+ files offered/.test(String(r.stderr))
  };
  await fs.rm(root, { recursive: true, force: true });
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  const names = Object.keys(checks);
  for (const k of names) out(`  ${checks[k] ? '✓' : '✗'} ${k}`);
  // the prose line selftest-all.mjs parses; the OBJECT is the API under --json
  out(failed.length ? `${failed.length} failed of ${names.length}` : `all ${names.length} selftests passed`);
  if (JSON_OUT)
    emitVerdict({
      status: failed.length ? 'FAIL' : 'PASS',
      eligible: names.length,
      checked: names.length,
      result: { checks, child: child && { status: child.status, reason: child.reason, result: child.result } },
      reason: failed.length ? `selftest plants not seen: ${failed.join(', ')}` : null
    });
  process.exit(failed.length ? 1 : 0);
}

const DIR_NIGHT = /^(\d{4})-(\d{2})-(\d{2})$/;
const FILE_NIGHT = /(?<!\d)(202[5-7])(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/;

function nightOf(rel) {
  const parts = rel.split(path.sep);
  for (const p of parts.slice(0, -1)) {
    const m = DIR_NIGHT.exec(p);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  const m = FILE_NIGHT.exec(parts[parts.length - 1]);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/* ── ONE TRAVERSAL RULE, TWO VIEWS ─────────────────────────────────────────────────────────────
   `entriesOf` yields the entry AND its kind, because the tier phase must tell a symlink an earlier
   run left from a regular file it may still tier. `listTierEntries` yields the same names and
   nothing else, because that is the shape `snapshotEntries` takes. The second is DERIVED from the
   first, so the population this file publishes is the same rule the run acts on — a second walk
   written to its own rule is the drift this job refused to carry while it sat in
   `corpus-reads.mjs` `UNWIRED_BACKLOG` (row
   2026-10-21-forty-one-corpus-enumerators-report-no-population).
   SYNC, because the snapshot primitive takes a sync lister and this is a sequential batch job with
   nothing to interleave: the walk reads directory ENTRIES, never file bytes. */
function* entriesOf(dir, base = dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) {
      yield { rel: path.relative(base, p), link: true };
      continue;
    }
    if (e.isDirectory()) yield* entriesOf(p, base);
    else if (e.isFile()) yield { rel: path.relative(base, p), link: false };
  }
}

function* listTierEntries(root) {
  for (const e of entriesOf(root)) yield e.rel;
}

function sha256(file) {
  return new Promise((res, rej) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', () => res(h.digest('hex')))
      .on('error', rej);
  });
}

/** Why this run cannot see a corpus to tier, or `null` when it can. The order is forced: the two
 *  overlap tests below cannot run until both roots resolve. */
function whyUnseeable() {
  let realSrc, realNas;
  try {
    realSrc = realpathSync(SRC);
  } catch (e) {
    return `${SRC} does not resolve to a directory (${e.code ?? 'unresolved'})`;
  }
  try {
    realNas = realpathSync(NAS);
  } catch (e) {
    return `${NAS} does not resolve to a directory (${e.code ?? 'unresolved'})`;
  }
  if (realSrc === realNas) return `--src and --nas both resolve to ${realSrc}, so the source IS the destination`;
  if (realSrc.startsWith(realNas + path.sep)) return `--src resolves to ${realSrc}, inside --nas at ${realNas}, so the source IS the destination`;
  if (realNas.startsWith(realSrc + path.sep)) return `--nas resolves to ${realNas}, inside --src at ${realSrc}, so the destination IS the source`;
  let seen = 0;
  try {
    for (const _ of entriesOf(SRC)) {
      seen++;
      break;
    }
  } catch (e) {
    return `${SRC} cannot be walked (${e.code ?? e.message})`;
  }
  if (seen === 0) return `${SRC} offers no entry, so this run cannot distinguish an empty corpus from an unreachable one`;
  return null;
}

function nasMounted() {
  try {
    execFileSync('findmnt', ['-n', '-t', 'nfs,nfs4', NAS], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (SELFTEST) return selftest();
  // §refuse — a gate that cannot see must not report green
  if (!SKIP_MOUNT && !nasMounted()) {
    console.error(`REFUSING: ${NAS} is not an NFS mountpoint — nothing changed`);
    if (JSON_OUT) emitVerdict({ status: 'NOT_RUN', eligible: 0, checked: 0, reason: `${NAS} is not an NFS mountpoint — nothing examined, nothing changed` });
    process.exit(2);
  }
  let nasCount = 0;
  for (const _ of entriesOf(NAS)) {
    if (++nasCount >= NAS_MIN_FILES) break;
  }
  if (nasCount < NAS_MIN_FILES) {
    console.error(`REFUSING: ${NAS} holds ${nasCount} files (< ${NAS_MIN_FILES}) — looks unmounted or empty; nothing changed`);
    if (JSON_OUT) emitVerdict({ status: 'NOT_RUN', eligible: 0, checked: 0, reason: `${NAS} holds ${nasCount} files (< ${NAS_MIN_FILES}) — looks unmounted or empty; nothing examined` });
    process.exit(2);
  }

  /* §refuse — THE SOURCE MUST NOT BE THE DESTINATION, AND AN EMPTY SOURCE IS NOT A ZERO.
     `path.resolve` is LEXICAL, so `--src` and `--nas` stay textually different while naming ONE
     tree. That is the rig's state: `/srv/data/tepna-corpus` became a symlink into
     `/mnt/nas/tepna-corpus` on 2026-10-21, which row
     2026-11-18-the-corpus-root-is-one-nfs-symlink-so-nothing-stays-local measured. Under it every
     test in the tier loop reads one inode twice and agrees with itself: `fs.access(remote)` answers
     `twin exists`, the sizes match, the sha256 matches, and the loop then replaces each real file
     with a symlink to ITSELF. Nothing reaches `refused` or `syncFailed`, so the verdict reads PASS
     over the loss. An absent or empty source is the same blindness: the walk offers nothing, every
     count reads 0, and `PASS` over `checked: 0` claims a corpus this run never saw (§∅, §🧾). */
  const unseeable = whyUnseeable();
  if (unseeable) {
    console.error(`REFUSING: ${unseeable} — nothing changed`);
    if (JSON_OUT) emitVerdict({ status: 'NOT_RUN', eligible: 0, checked: 0, reason: `${unseeable} — nothing examined, nothing changed` });
    process.exit(2);
  }

  memSample(); // the baseline, before the walk builds the one structure that grows with the corpus
  /* THE POPULATION, SNAPSHOT BEFORE THE RUN TOUCHES ANYTHING. The unit is the ENTRY and not the
     night, because this job decides per file. A tiered file keeps its path, so a symlink an earlier
     run left is still the same member and this comparison reads the tree MOVING UNDER the run
     rather than the run's own work. */
  const commitOf = gitCommitOf(ROOT);
  const popBefore = snapshotEntries(SRC, { list: listTierEntries, unit: POP_UNIT });
  const files = [];
  let alreadyLinked = 0;
  for (const f of entriesOf(SRC)) {
    if (f.link) alreadyLinked++;
    else files.push(f.rel);
  }
  memSample(); // the path list is the heap the parent row predicted; this is it, before any I/O
  const nights = new Map();
  let undated = 0;
  for (const rel of files) {
    const n = nightOf(rel);
    if (!n) {
      undated++;
      continue;
    }
    (nights.get(n) ?? nights.set(n, []).get(n)).push(rel);
  }
  const sorted = [...nights.keys()].sort().reverse();
  const keepSet = new Set(sorted.slice(0, KEEP));
  const tierOut = sorted.slice(KEEP).flatMap((n) => nights.get(n));

  // §sync — every regular local file with no NAS twin is copied there first (additive; never overwrites)
  let synced = 0;
  let memSyncSeen = 0;
  const syncFailed = [];
  for (const rel of files) {
    if (++memSyncSeen % MEM_EVERY === 0) memSample();
    const remote = path.join(NAS, rel);
    try {
      await fs.access(remote);
      continue; // twin exists
    } catch {
      /* missing — copy it */
    }
    if (DRY) {
      synced++;
      continue;
    }
    try {
      await fs.mkdir(path.dirname(remote), { recursive: true });
      await fs.copyFile(path.join(SRC, rel), remote, fs.constants.COPYFILE_EXCL);
      synced++;
    } catch (e) {
      syncFailed.push(`${rel}: ${e.code ?? e.message}`);
    }
  }

  out(`corpus-tier ${DRY ? '(DRY RUN) ' : ''}src=${SRC} nas=${NAS} keep=${KEEP}`);
  out(`  regular files ${files.length} · already symlinked ${alreadyLinked} · undated (stay local) ${undated} · nights ${sorted.length}`);
  const keepLocal = [...keepSet].reduce((a, n) => a + nights.get(n).length, 0);
  out(`  keep local: ${sorted.slice(0, KEEP).length} nights, ${keepLocal} files (${sorted[Math.min(KEEP, sorted.length) - 1] ?? '—'} … ${sorted[0] ?? '—'})`);
  /* OFFERED, NOT TIERED (report 447 A1). This line prints before the loop decides anything, so a
     reader who stops here reads an intent as an outcome. The `decided:` line below names the four
     outcomes, `vanished` among them, and `population.excluded` carries that same count. */
  out(`  tier out:   ${sorted.length - keepSet.size} nights, ${tierOut.length} files offered`);
  out(`  ${DRY ? 'would sync' : 'synced'} to NAS: ${synced} new file(s) · sync failed ${syncFailed.length}`);
  for (const r of syncFailed.slice(0, 10)) out(`    ! ${r}`);

  let replaced = 0,
    refused = 0,
    zeroByte = 0,
    vanished = 0,
    bytes = 0;
  const refusals = [];
  let memTierSeen = 0;
  for (const rel of tierOut) {
    if (++memTierSeen % MEM_EVERY === 0) memSample();
    const local = path.join(SRC, rel),
      remote = path.join(NAS, rel);
    let ls, rs;
    try {
      ls = await fs.stat(local);
    } catch {
      // vanished between walk and tier — COUNTED, because an uncounted drop leaves the arithmetic below unable to close (§∅)
      vanished++;
      continue;
    }
    if (ls.size === 0) {
      zeroByte++; // a marker: its EXISTENCE is the signal, a symlink into an unmounted NAS reads as absent, and there is nothing to save
      continue;
    }
    try {
      rs = await fs.stat(remote);
    } catch {
      refused++;
      refusals.push(`${rel}: NAS twin missing`);
      continue;
    }
    if (ls.size !== rs.size) {
      refused++;
      refusals.push(`${rel}: size ${ls.size} ≠ ${rs.size}`);
      continue;
    }
    if (!FAST && !DRY) {
      const [a, b] = await Promise.all([sha256(local), sha256(remote)]);
      if (a !== b) {
        refused++;
        refusals.push(`${rel}: sha256 differs`);
        continue;
      }
    }
    bytes += ls.size;
    if (DRY) {
      replaced++;
      continue;
    }
    const tmp = `${local}.tier-${process.pid}`;
    await fs.symlink(remote, tmp);
    await fs.rename(tmp, local); // atomic over the regular file
    replaced++;
  }
  out(`  ${DRY ? 'would replace' : 'replaced'} ${replaced} files (${(bytes / 2 ** 30).toFixed(1)} GB) · refused ${refused} · zero-byte kept local ${zeroByte}`);
  for (const r of refusals.slice(0, 20)) out(`    ! ${r}`);
  if (refusals.length > 20) out(`    … and ${refusals.length - 20} more`);

  /* ── THE POPULATION, PUBLISHED BEFORE THE ONE EXIT ─────────────────────────────────────────────
     The run already knew every count below; nothing held them against the denominator the tree
     offered, so a night the walk never reached scored zero and said nothing. The added cost is one
     more `readdirSync` pass over the entries, beside a run that stats every file and hashes every
     tiered one. */
  const population = populationVerdict(popBefore, snapshotEntries(SRC, { list: listTierEntries, unit: POP_UNIT }), {
    commit: commitOf.commit,
    commitReason: commitOf.reason,
    tool: 'tools/corpus-tier.mjs',
    evidence: POP_EV
  });
  const walkOffered = files.length + alreadyLinked;
  const tierDecided = replaced + refused + zeroByte + vanished;
  /* THE ARITHMETIC IS A CONTROL, NOT A REPORT: every entry the walk offered lands in exactly one
     class, so a coverage line can never contradict its own headline. */
  if (undated + keepLocal + tierOut.length !== files.length)
    throw new Error(`population arithmetic: ${files.length} regular file(s) ≠ ${undated} undated + ${keepLocal} kept + ${tierOut.length} tiered out`);
  if (tierDecided !== tierOut.length) throw new Error(`population arithmetic: ${tierOut.length} tiered out ≠ ${replaced} replaced + ${refused} refused + ${zeroByte} zero-byte + ${vanished} vanished`);
  out(`  population: ${popBefore.n} ${POP_UNIT} offered under ${SRC} · ${walkOffered} seen by the tier walk · movement ${population.status}${population.reason ? ` — ${population.reason}` : ''}`);
  const popRule = ruleLine(population);
  if (popRule) out(popRule);
  if (popBefore.n !== walkOffered)
    out(`    the snapshot and the tier walk disagree by ${Math.abs(popBefore.n - walkOffered)}: the tree moved between the two passes, so every figure here covers the walk's own set`);
  out(
    `    decided: ${alreadyLinked} already tiered · ${undated} undated kept local · ${keepLocal} kept by recency · ${tierOut.length} tiered out (${replaced} replaced, ${refused} refused, ${zeroByte} zero-byte, ${vanished} vanished)`
  );
  out('POPULATION ' + JSON.stringify(population));
  memSample();
  out(
    `  memory held: VmHWM ${memMiB(memHeld.vmHWMKb)} MiB · VmRSS max ${memMiB(memHeld.vmRSSMaxKb)} MiB · VmSwap max ${memMiB(memHeld.vmSwapMaxKb)} MiB over ${memHeld.samples} sample(s)${memHeld.reason ? ` · ${memHeld.reason}` : ''}`
  );
  out("    both figures are this process's own; the unit's MemoryPeak is the cgroup's and charges page cache, so the two never match");
  if (JSON_OUT) {
    const bad = refused + syncFailed.length;
    const checkedN = replaced + refused + zeroByte;
    /* PASS over checked 0 is refused by the contract (VRD-corpus-tier-1): when every tier-out file
       vanished, or none was offered, nothing was examined, and a failure still outranks that. */
    const status = bad ? 'FAIL' : checkedN === 0 ? 'NOT_RUN' : 'PASS';
    emitVerdict({
      status,
      eligible: tierOut.length,
      checked: checkedN,
      result: {
        dryRun: DRY,
        files: files.length,
        nights: sorted.length,
        tierOut: tierOut.length,
        replaced,
        refused,
        zeroByte,
        vanished,
        alreadyLinked,
        undated,
        keepLocal,
        synced,
        syncFailed: syncFailed.length,
        bytes,
        memory: {
          vmHWMKb: memHeld.vmHWMKb,
          vmRSSMaxKb: memHeld.vmRSSMaxKb,
          vmSwapMaxKb: memHeld.vmSwapMaxKb,
          samples: memHeld.samples,
          reason: memHeld.reason,
          note: 'this process, not the cgroup: MemoryPeak charges reclaimable page cache and is not comparable'
        },
        refusals: refusals.slice(0, 50),
        /* The population travels the machine path too, NESTED so stdout still carries exactly ONE
           `tepna.verdict/1` — the shape `verdict-adoption` parses. */
        population
      },
      reason: bad
        ? `${refused} file(s) refused (no byte-identical NAS twin)${syncFailed.length ? `, ${syncFailed.length} sync failure(s)` : ''}: ${refusals.concat(syncFailed).slice(0, 5).join('; ')}`
        : status === 'NOT_RUN'
          ? tierOut.length === 0
            ? 'no file was offered for tier-out — nothing examined'
            : `all ${vanished} tier-out file(s) vanished between walk and tier — nothing examined`
          : null
    });
  }
  process.exit(refused || syncFailed.length ? 3 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
