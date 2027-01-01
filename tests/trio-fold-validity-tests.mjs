// Tepna — tests/trio-fold-validity-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* `tools/trio-fold-validity.mjs` — a folded night keeps the validity of its fragments
   (residue 2026-10-17-sample-parsers-called-without-their-sidecar, the `tools/trio-batch.mjs` slice).

   `trio-batch.mjs` runs its night loop at import, so nothing inside it is callable from a test — the
   reason `tools/trio-fold-clock.mjs` was extracted, and these are this rule's plants. The cases that
   matter are the AXIS ones: a span is a sample index into ONE fragment, so a second fragment's span
   means nothing until the fold moves it by the samples before it. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VALIDITY_STATES,
  mergeBlankingSpans,
  mergePinnedSpans,
  mergeRunsTexts,
  readRunsSidecar,
  runsSidecarPath,
  runsTextPlaceable,
  runsTextSpans,
  validityLine
} from '../tools/trio-fold-validity.mjs';
import { connectionSpans } from '../tools/pat-connection-stability.mjs';
import { axisOpts, ecgRpeakTimes, getDsps, loadDsps, ppgFootTimes } from '../tools/pat-matchrate-strict.mjs';
import { loadDsps as loadBc, ppgFootTimes as bcPpgFootTimes } from '../tools/beat-correspondence.mjs';

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};
const same = (got, want, what) => ok(JSON.stringify(got) === JSON.stringify(want), `${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

/* ── THE SIDECAR PATH ── */
same(runsSidecarPath('/n/Polar_H10_X_20261025205205_ECG.txt', 'ECG'), '/n/Polar_H10_X_20261025205205_ECGRUNS.txt', 'ECG → ECGRUNS');
same(runsSidecarPath('/n/Wellue_O2Ring-S_S_20261025205206_PPG.txt', 'PPG'), '/n/Wellue_O2Ring-S_S_20261025205206_PPGRUNS.txt', 'ring PPG → PPGRUNS');
same(runsSidecarPath('/n/x_PPG2W.txt', 'PPG'), null, 'a path that is not `_PPG.txt` gets no guessed name');
same(runsSidecarPath('/n/x_ECG.txt', 'PPG'), null, 'a stream mismatch gets no guessed name');
same(runsSidecarPath(undefined, 'ECG'), null, 'no path → null');

/* ── THE ECG BLANKING SPANS ── */
const ecg = (len, spans) => ({ int16: new Int16Array(len), ...(spans ? { blankingSpans: spans } : {}) });
same(mergeBlankingSpans([ecg(10), ecg(20)]), undefined, 'no fragment carried a sidecar → undefined, today’s record shape');
same(mergeBlankingSpans([ecg(10, []), ecg(20, [])]), { spans: [], unplaced: 0, refused: 0, absent: 0, reason: null }, 'a sidecar that recorded no run is an empty list, not an absence');
/* Shrike 730 S2: one fragment read and one never read was `spans: []` with no reason — a clean night. */
same(
  mergeBlankingSpans([ecg(10, []), ecg(20)]),
  { spans: [], unplaced: 0, refused: 0, absent: 1, reason: '1 of 2 fragment(s) carried no sidecar, so their samples were not checked for blanking' },
  'a fragment never read beside one read keeps the spans and names the unread part'
);
ok(mergeBlankingSpans([ecg(10, []), ecg(20)]).reason !== null, 'a part-read night never reads as a clean night');
same(
  mergeBlankingSpans([ecg(100, [{ first: 5, n: 30, value: 7 }]), ecg(50), ecg(40, [{ first: 2, n: 30, value: 9 }])]),
  {
    spans: [
      { first: 5, n: 30, value: 7 },
      { first: 152, n: 30, value: 9 }
    ],
    unplaced: 0,
    refused: 0,
    absent: 1,
    reason: '1 of 3 fragment(s) carried no sidecar, so their samples were not checked for blanking'
  },
  'the third fragment’s span moves by the 150 samples before it; the value rides through'
);
same(
  mergeBlankingSpans([{ blankingSpans: [{ first: 1, n: 30 }] }, ecg(10, [{ first: 2, n: 30 }])]),
  { spans: [{ first: 1, n: 30 }], unplaced: 1, refused: 0, absent: 0, reason: null },
  'after a fragment of unknown length a span is dropped and counted, never placed'
);

/* ── ∅ AN UNREAD SIDECAR AND AN ABSENT ONE MUST NOT FOLD ALIKE ──
   Row `2026-11-01-the-ecg-fold-cannot-tell-an-absent-sidecar-from-an-unreadable-one`. `ecgdex-dsp.js`
   spells a sidecar it could not place as `null` plus a `blankingSpansReason`, and this merge read that
   refusal as the one-argument parse that states nothing. The direction was the harmful one: a night the
   parse could not place looked like a night the box never wrote a sidecar for. */
const refus = (len, why) => ({ int16: new Int16Array(len), blankingSpans: null, ...(why ? { blankingSpansReason: why } : {}) });
same(
  mergeBlankingSpans([refus(10, 'sidecar rows unplaced: channel 0'), ecg(20)]),
  {
    spans: null,
    unplaced: 0,
    refused: 1,
    absent: 1,
    reason: '1 of 1 fragment(s) with a sidecar went unread: sidecar rows unplaced: channel 0; 1 of 2 fragment(s) carried no sidecar, so their samples were not checked for blanking'
  },
  'the only sidecar placed no row → null and the fragment’s own reason, never an empty list'
);
ok(
  JSON.stringify(mergeBlankingSpans([refus(10, 'sidecar rows unplaced: channel 0'), ecg(20)])) !== JSON.stringify(mergeBlankingSpans([ecg(10), ecg(20)])),
  'the unread sidecar and the absent one do not fold alike'
);
same(mergeBlankingSpans([ecg(10), ecg(20)]), undefined, 'and the absent one still reads undefined, so a sidecar-less night keeps its record shape');
same(
  mergeBlankingSpans([refus(10)]),
  { spans: null, unplaced: 0, refused: 1, absent: 0, reason: '1 of 1 fragment(s) with a sidecar went unread: no reason stated' },
  'a refusal carrying no reason still says a sidecar went unread'
);
same(
  mergeBlankingSpans([refus(100, 'sidecar rows unplaced: channel 0'), ecg(40, [{ first: 2, n: 30 }])]),
  { spans: [{ first: 102, n: 30 }], unplaced: 0, refused: 1, absent: 0, reason: '1 of 2 fragment(s) with a sidecar went unread: sidecar rows unplaced: channel 0' },
  'a part-read night keeps the spans it placed, rebased past the refusing fragment, and says the rest went unread'
);

/* ── THE PPG PINNED SPANS ── */
const ppg = (n, spans) => ({ n, spans });
same(mergePinnedSpans([ppg(10, undefined), ppg(10, undefined)], 2), { spans: [null, null], unplaced: 0 }, 'no fragment measured a channel → null per channel');
same(
  mergePinnedSpans(
    [
      ppg(100, [{ spans: [{ first: 10, n: 40 }], lo: 1, hi: 9 }, null]),
      ppg(60, [
        { spans: [{ first: 0, n: 30 }], lo: 2, hi: 8 },
        { spans: [], lo: 0, hi: 5 }
      ])
    ],
    2
  ),
  {
    spans: [
      {
        spans: [
          { first: 10, n: 40 },
          { first: 100, n: 30 }
        ],
        lo: null,
        hi: null
      },
      { spans: [], lo: null, hi: null }
    ],
    unplaced: 0
  },
  'channel 0 rebases the second fragment by 100; one fragment’s rail threshold is never published as the night’s'
);
same(
  mergePinnedSpans([{ spans: [{ spans: [{ first: 3, n: 30 }] }] }, ppg(10, [{ spans: [{ first: 4, n: 30 }] }])], 1),
  { spans: [{ spans: [{ first: 3, n: 30 }], lo: null, hi: null }], unplaced: 1 },
  'after a fragment of unknown length a pinned span is dropped and counted'
);

/* ── THE SIDECAR READ, AND WHICH OF FOUR THINGS HAPPENED ──────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar. The states are not interchangeable: an
   ABSENT sidecar is validity UNKNOWN for that stream, while an EMPTY one is informative, because its
   header states what was looked for. A reader that answered `''` for both would hand every consumer
   a clean stream for a night nothing was measured on. `opts.io` plants all four with no disk. */
const planted = (map) => ({
  readFileSync(path) {
    if (!(path in map)) {
      const e = new Error(`ENOENT: ${path}`);
      e.code = 'ENOENT';
      throw e;
    }
    const v = map[path];
    if (typeof v !== 'string') {
      const e = new Error('permission denied');
      e.code = 'EACCES';
      throw e;
    }
    return v;
  }
});
const PPG_PATH = '/n/Polar_VeritySense_0C301E3F_20261006190137_PPG.txt';
const PPG_RUNS = '/n/Polar_VeritySense_0C301E3F_20261006190137_PPGRUNS.txt';

let v = readRunsSidecar(PPG_PATH, 'PPG', { io: planted({ [PPG_RUNS]: '# stream=ppg min_run=200\nPhone timestamp;stream\n' }) });
same([v.state, v.path, v.stream, typeof v.runsText, v.reason], ['read', PPG_RUNS, 'PPG', 'string', null], 'a readable sidecar reads, and names no reason');
v = readRunsSidecar(PPG_PATH, 'PPG', { io: planted({ [PPG_RUNS]: '' }) });
same([v.state, v.runsText], ['read', ''], 'an EMPTY sidecar is READ — its header states what was looked for');
v = readRunsSidecar(PPG_PATH, 'PPG', { io: planted({}) });
same([v.state, v.runsText], ['absent', null], 'a missing sidecar is ABSENT with NO text — an empty string would read as a clean stream');
ok(v.reason.includes(PPG_RUNS) && /UNKNOWN/.test(v.reason), `the absent reason names the path and says UNKNOWN: ${v.reason}`);
v = readRunsSidecar(PPG_PATH, 'PPG', { io: planted({ [PPG_RUNS]: 7 }) });
same([v.state, v.runsText], ['unreadable', null], 'a sidecar that will not open is UNREADABLE, never absent');
ok(/EACCES/.test(v.reason), `the unreadable reason carries the error code: ${v.reason}`);
v = readRunsSidecar('/n/x_PPG2W.txt', 'PPG', { io: planted({}) });
same([v.state, v.path, v.runsText], ['unnamed', null, null], 'a path that yields no sidecar name reads nothing and says so');
let reads = 0;
readRunsSidecar('/n/x_PPG2W.txt', 'PPG', {
  io: {
    readFileSync() {
      reads++;
      return '';
    }
  }
});
same(reads, 0, 'an unnamed path is never read — a guessed name is worse than no answer');
same(readRunsSidecar('/nonexistent-tepna-test-dir/x_PPG.txt', 'PPG').state, 'absent', 'with no planted io the default node reader answers');

/* ── THE TALLY A TOOL PRINTS BESIDE ITS NUMBERS ── */
const tally = {};
readRunsSidecar(PPG_PATH, 'PPG', { io: planted({}), tally });
readRunsSidecar(PPG_PATH, 'PPG', { io: planted({}), tally });
readRunsSidecar(PPG_PATH, 'PPG', { io: planted({ [PPG_RUNS]: 'x' }), tally });
same([tally.read, tally.absent, tally.unreadable, tally.unnamed], [1, 2, undefined, undefined], 'the tally counts each state by its own name');
same(VALIDITY_STATES.slice(), ['read', 'absent', 'unreadable', 'unnamed'], 'the four states are stated in print order');
ok(validityLine(tally).startsWith('validity sidecars: 1 read \u00b7 2 absent \u00b7 0 unreadable \u00b7 0 unnamed'), `the line prints every state: ${validityLine(tally)}`);
ok(/UNKNOWN/.test(validityLine(tally)), 'the line says what an absent sidecar means for the numbers beside it');
same(validityLine({}), null, 'an empty tally prints nothing — four zeros read exactly like a sweep where every sidecar was there');
same(validityLine(null), null, 'no tally prints nothing');
same(validityLine({ absent: 'two' }), null, 'a non-numeric count is no count');

/* ── THE FOLD CALLS IT ── */
const here = dirname(fileURLToPath(import.meta.url));
const tb = readFileSync(join(here, '..', 'tools', 'trio-batch.mjs'), 'utf8');
/* The CALLER moved: both merges are `tools/trio-fold-merge.mjs` since 2026-11-06, extracted so a
   second tool could fold a night the same way. The pin follows the import. */
const tfmSrc = readFileSync(join(here, '..', 'tools', 'trio-fold-merge.mjs'), 'utf8');
ok(/import\s*\{[^}]*\bmergeBlankingSpans\b[^}]*\}\s*from\s*'\.\/trio-fold-validity\.mjs'/.test(tfmSrc), 'trio-fold-merge.mjs imports mergeBlankingSpans');
ok(/import\s*\{[^}]*\bmergePinnedSpans\b[^}]*\}\s*from\s*'\.\/trio-fold-validity\.mjs'/.test(tfmSrc), 'trio-fold-merge.mjs imports mergePinnedSpans');
ok(/mergeBlankingSpans\(recs\)/.test(tfmSrc) && /mergePinnedSpans\(recs, nch\)/.test(tfmSrc), 'and calls both on the fragments it folds');
ok(/blankingSpans: blank \? blank\.spans : undefined/.test(tfmSrc), 'the merged ECG record publishes blankingSpans');
ok(/blankingSpansReason: blank\.reason/.test(tfmSrc), 'the merged ECG record publishes the refusal reason beside the spans');
ok(/spans: pinned\.spans,/.test(tfmSrc), 'the merged PPG record publishes spans');
ok(/ECGDex\.parseECGLines\(readLinesBounded\(f\.full\), \{ runsText: readRuns\(f\.full, 'ECG'\) \}\)/.test(tb), 'the fold hands _ECGRUNS.txt to the ECG parser');
ok(
  (tb.match(/PpgDex\.parsePPG\(readFileSync\(f\.full, 'utf8'\), \{ runsText: readRuns\(f\.full, 'PPG'\) \}\)/g) || []).length === 2,
  'the fold hands _PPGRUNS.txt to both PPG parses (Verity and ring)'
);

ok(
  ownSidecarPaths(`    pinnedSource: rec.pinnedCrossCheck ? '_PPGRUNS.txt' : recomputeRan ? 'recompute' : null`).length === 0,
  'CONTROL · a provenance LABEL naming the sidecar is not a path this tool built'
);
ok(ownSidecarPaths("const p = base + '_PPGRUNS.txt';").length === 1, 'and a hand-built sidecar path still reads as one');

function stripComments(src, keepStrings) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      /* A STRING IS NOT A COMMENT, and `keepStrings` is which of the two readers below is asking.
         The arity reader must not see a call spelled inside a string; the sidecar-path reader must
         still see the label `'_PPGRUNS.txt'`, because that label is the thing it judges. */
      const q = c;
      const start = i;
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      out += keepStrings ? src.slice(start, i) : ' ';
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Every INVOCATION of `name` in `src`, as its top-level argument count. A definition is not an
 *  invocation, so `function name(` is skipped; a call with no argument reads 0. */
function callArity(src, name) {
  const bare = stripComments(src);
  const out = [];
  const re = new RegExp(`(function\\s+)?\\b${name}\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(bare)) !== null) {
    if (m[1]) continue;
    let i = re.lastIndex;
    let depth = 1;
    let args = 0;
    let seen = false;
    while (i < bare.length && depth > 0) {
      const c = bare[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === ',' && depth === 1) args++;
      if (depth > 0 && !/\s/.test(c)) seen = true;
      i++;
    }
    out.push(seen ? args + 1 : 0);
  }
  return out;
}

/** The sidecar NAME is derived in one place. A line that merely REPORTS which source a pinned span
 *  came from (`pinnedSource: rec.pinnedCrossCheck ? '_PPGRUNS.txt' : …`) spells a label, not a path,
 *  and two tools publish exactly that field — so this reader asks whether the spelling is being
 *  BUILT INTO a path, never whether the characters appear. */
function ownSidecarPaths(src) {
  return stripComments(src, true)
    .split('\n')
    .filter((l) => /RUNS\.txt|SEAMS\.txt/.test(l))
    .filter((l) => /join\(|replace\(|existsSync|readFileSync|`|\+/.test(l));
}

/* ── AND THE EIGHT PAT TOOLS CALL IT ───────────────────────────────────────────────────────────────
   The per-call arithmetic lives in `tests/dex-tests.js` ("SAMPLE-VALIDITY-ENVELOPE done-when 4"),
   which pins how many call sites under `tools/` still pass no sidecar. These legs pin the OTHER half
   for the eight tools this slice migrated: each reads through the shared reader rather than a
   hand-rolled path, counts what it read, and prints the tally beside its own numbers. A tool that
   passes the sidecar and reports nothing leaves a reader unable to tell a measured night from an
   unmeasured one. */
for (const f of [
  'pat-axis-leg-audit.mjs',
  'pat-fiducial-jitter.mjs',
  'pat-host-offset.mjs',
  'pat-hrv-windows.mjs',
  'pat-per-led.mjs',
  'pat-ppg-ppg-control.mjs',
  'pat-three-corner.mjs',
  'pat-window-scaling.mjs'
]) {
  const src = readFileSync(join(here, '..', 'tools', f), 'utf8');
  /* The SEAM reader joined the same import for `beat-correspondence.mjs` (report 431 A2, verified
     2026-12-08), so the middle name is OPTIONAL in all four legs below. Each leg still pins that both
     readers arrive from ONE module, which is what stops a caller deriving a sidecar name of its own. */
  ok(/import \{ readRunsSidecar(, readSeamsSidecar)?, validityLine \} from '\.\/trio-fold-validity\.mjs';/.test(src), `${f} imports the shared reader`);
  ok(/const runsOf = \(streamPath, stream\) => readRunsSidecar\(streamPath, stream, \{ tally: VALIDITY \}\)\.runsText;/.test(src), `${f} reads every sidecar through one tallying helper`);
  ok(/validityLine\(VALIDITY\)/.test(src), `${f} prints the tally beside its own numbers`);
  ok(
    /runsText(?: \|\| seamsText)? \? [\w$.]+\(\w+, \{ runsText(?:, seamsText)? \}\) :/.test(src) || /\{ runsText: \w+ \}\) :/.test(src),
    `${f} parses through the guarded ternary, so a stream with no sidecar parses as it did`
  );
  ok(ownSidecarPaths(src).length === 0, `${f} builds no sidecar path of its own (${ownSidecarPaths(src).join(' | ').slice(0, 90)})`);
}

/* ── AND THE FOOT CALLERS HAND IT OVER ─────────────────────────────────────────────────────────────
   Row 2026-11-02-no-caller-hands-the-shared-pat-foot-extractor-its-sidecar: the shared extractor has
   taken a `runsText` sidecar since the PAT foot ports landed, and every call site handed it none, so
   the guarded ternary inside the extractor ran its sidecar-less arm every time. The done-when 4
   ratchet cannot see this: it counts calls to the six sample parsers BY NAME, and a tool reaching a
   parser through this helper leaves no mark in that population.

   ⚠ A LEG THAT GREPS FOR `ppgFootTimes(` MISSES THE CALLS THIS ROW WAS FILED FROM. The row's own
   evidence was built that way and found ten sites; a callback (`parse(list, ppgFootTimes)`) and a
   parenthesised indirection (`(opts.ppgFootTimes || ppgFootTimes)(text)`) both call the extractor
   with the name never followed by `(`. So this block counts ARGUMENTS at each invocation instead,
   over a source with its comments and string literals removed, and names the indirection on its
   own. */
/* The arity reader is itself read by a planted source, because a reader that matched nothing would
   hand every leg below an empty population, and every answer over an empty population reads clean. */
const PLANT = `
/* a comment naming ppgFootTimes(text) and nothing else */
function ppgFootTimes(text, runsText) { return [text, runsText]; }
const a = ppgFootTimes(readFileSync(pF, 'utf8'));
const b = ppgFootTimes(readFileSync(pF, 'utf8'), runsOf(pF, 'PPG'));
const c = "a string with ppgFootTimes(x, y, z) inside it";
const d = ppgFootTimes(text, runsOf(p, 'PPG'), { pinnedFromRecompute: true });
`;
ok(JSON.stringify(callArity(PLANT, 'ppgFootTimes')) === '[1,2,3]', 'the arity reader counts calls, skips the definition, and reads neither comments nor strings');
ok(callArity('const x = 1;', 'ppgFootTimes').length === 0, 'CONTROL · a source that never calls it yields no invocation, so an empty population is visible as empty');

/* The twelve files this slice migrated. `calls` is the callee each one reaches the parser through:
   the shared extractor, a local port of it, or a local re-derivation. Every invocation of it must
   carry the sidecar, which is the second argument. */
for (const [f, callees] of [
  ['beat-correspondence.mjs', ['ppgFootTimes']],
  ['oracle-ppg-device-beats.mjs', []],
  ['pat-connection-stability.mjs', ['ppgFootTimes']],
  ['pat-dip-index.mjs', ['ppgFootTimes']],
  ['pat-drift-attribution.mjs', ['ppgFootTimes']],
  ['pat-ecg-axis-residual.mjs', ['ppgFootTimes']],
  ['pat-finger-coupler.mjs', ['ppgFootTimes', 'ppgFiducialTimes']],
  ['pat-literature-spec.mjs', ['ppgFootTimes']],
  ['pat-matchrate-strict.mjs', ['ppgFootTimes']],
  ['pat-mode-posture.mjs', ['ppgFootTimes']],
  ['pat-residual-structure.mjs', ['ppgFootTimes']],
  ['pat-window-oracle.mjs', ['ppgFootTimes']]
]) {
  const src = readFileSync(join(here, '..', 'tools', f), 'utf8');
  ok(/import \{ readRunsSidecar(, readSeamsSidecar)?, validityLine \} from '\.\/trio-fold-validity\.mjs';/.test(src), `${f} imports the shared reader`);
  ok(/const runsOf = \(streamPath, stream\) => readRunsSidecar\(streamPath, stream, \{ tally: VALIDITY \}\)\.runsText;/.test(src), `${f} reads every sidecar through one tallying helper`);
  ok(/validityLine\(VALIDITY\)/.test(src), `${f} prints the tally beside its own numbers`);
  ok(ownSidecarPaths(src).length === 0, `${f} builds no sidecar path of its own (${ownSidecarPaths(src).join(' | ').slice(0, 90)})`);
  for (const callee of callees) {
    const arity = callArity(src, callee);
    ok(arity.length > 0, `${f} calls ${callee}, so this leg judges something`);
    ok(
      arity.every((n) => n >= 2),
      `${f} hands ${callee} its sidecar at every call site (arity ${JSON.stringify(arity)})`
    );
  }
}

/* THE INDIRECTION, NAMED. `oracle-ppg-device-beats.mjs` reaches the extractor as
   `(opts.ppgFootTimes || ppgFootTimes)(ppgText, …)`, where the name is never followed by `(`, so the
   arity reader above sees no invocation at all and the row's grep saw none either. Its sidecar
   rides `opts`, because `scoreNight` takes the TEXT and cannot name a sidecar from a path. */
{
  const src = readFileSync(join(here, '..', 'tools', 'oracle-ppg-device-beats.mjs'), 'utf8');
  ok(callArity(src, 'ppgFootTimes').length === 0, 'CONTROL · the arity reader finds no `ppgFootTimes(` invocation here, which is why this leg exists');
  ok(/\(opts\.ppgFootTimes \|\| ppgFootTimes\)\(ppgText, opts\.runsText\)/.test(src), 'the indirection hands the extractor the sidecar that rode in on `opts`');
  ok(/opts\.runsText \? PPGDSP\.parsePPG\(ppgText, \{ runsText: opts\.runsText \}\) : PPGDSP\.parsePPG\(ppgText\)/.test(src), 'and its own parse takes the guarded ternary');
  ok(/scoreNight\(PPGDSP, readFileSync\(fp, 'utf8'\), \{ runsText: runsOf\(fp, 'PPG'\) \}\)/.test(src), 'the caller that holds the path is the one that reads the sidecar');
}

/* ── AND THE ECG LEG TAKES ITS SIDECAR TOO ──────────────────────────────────────
   Row 2026-11-03-the-ecg-leg-of-the-shared-pat-extractor-takes-no-sidecar. `ppgFootTimes` has taken
   the `_PPGRUNS.txt` bytes since #4069 and `ecgRpeakTimes` took none, so every R peak inside a
   blanking run the box recorded reached the matcher as a beat. The `_ECGRUNS.txt` companion exists
   beside every `_ECG.txt` file this corpus holds, so this is the stream where the omission costs a
   number.
   Position two is TYPED rather than re-ordered, because `opts` already held that slot: a STRING is
   the sidecar and an OBJECT is `opts`. The executed legs below judge both arms, since a typed slot
   that silently ignored one type would read here exactly like a wired one. */
for (const f of [
  'beat-correspondence.mjs',
  'pat-connection-stability.mjs',
  'pat-dip-index.mjs',
  'pat-drift-attribution.mjs',
  'pat-ecg-axis-residual.mjs',
  'pat-finger-coupler.mjs',
  'pat-literature-spec.mjs',
  'pat-matchrate-strict.mjs',
  'pat-mode-posture.mjs',
  'pat-residual-structure.mjs',
  'pat-window-oracle.mjs'
]) {
  const src = readFileSync(join(here, '..', 'tools', f), 'utf8');
  const arity = callArity(src, 'ecgRpeakTimes');
  ok(arity.length > 0, `${f} calls ecgRpeakTimes, so this leg judges something`);
  ok(
    arity.every((n) => n >= 2),
    `${f} hands ecgRpeakTimes its sidecar at every call site (arity ${JSON.stringify(arity)})`
  );
  ok(/runsOf\([^;]{0,60}'ECG'\)/.test(stripComments(src, true)), `${f} names the ECG sidecar through the shared reader`);
}

/* ── ∅ THE THREE SIDECAR STATES, EXECUTED ─────────────────────────────────────────
   A source scan cannot tell a parameter that is READ from one that is accepted and dropped, and it
   cannot tell `null` from `0`. The legs below run the shared extractor over a synthetic H10 stream
   at 130 Hz: no sidecar, a sidecar naming no run, a sidecar naming one run, and a sidecar whose rows
   belong to another stream. ∅ the four answers must differ, because an absent sidecar is validity
   UNKNOWN and a sidecar that looked and found nothing is a measured zero. */
const ECG_FS = 130;
function synthEcg(nSamples) {
  const rows = ['Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]'];
  for (let i = 0; i < nSamples; i++) {
    const ph = (i % ECG_FS) / ECG_FS;
    let v = 40 * Math.sin(2 * Math.PI * ph);
    if (ph > 0.2 && ph < 0.3) v += 900 * Math.exp(-(((ph - 0.2537) / 0.012) ** 2));
    rows.push(`2026-06-17T01:06:17.723;${Math.round((i * 1e9) / ECG_FS)};${Math.round((i * 1000) / ECG_FS)};${Math.round(v)}`);
  }
  return rows.join('\n');
}
/* The writer's own shape: a rule line, a `# stream=… channel=… class=…` declaration, then one
   semicolon row per run whose columns 3 and 4 are the SAMPLE index and the run length. */
function ecgRuns(spans, { stream = 'ecg', channel = 'ecg [uV]' } = {}) {
  const out = [`# stream=${stream} min_run=30 merge_gap_max=2`, `# stream=${stream} channel=${channel} class=variable unit=uV`];
  for (const sp of spans) out.push(['2026-06-17T01:06:17.723', channel, '0', String(sp.first), String(sp.n), '0', '0', '0'].join(';'));
  return out.join('\n');
}
{
  loadDsps();
  const txt = synthEcg(4000);
  const base = ecgRpeakTimes(txt);
  ok(base.n > 20, `ANTI-VACUITY · the synthetic stream yields R peaks at all (n=${base.n})`);
  ok(
    base.blanking.sidecar === 'absent' && base.blanking.nDropped === null && base.blanking.nRanges === null,
    `∅ no sidecar reads ABSENT with null counts, never a clean zero (${JSON.stringify(base.blanking)})`
  );

  const empty = ecgRpeakTimes(txt, ecgRuns([]));
  ok(empty.blanking.sidecar === 'read' && empty.blanking.nDropped === 0 && empty.blanking.nRanges === 0, `∅ a sidecar that names no run reads a MEASURED zero (${JSON.stringify(empty.blanking)})`);
  same(Array.from(empty.times), Array.from(base.times), 'and it moves no beat, so no published number walks on the empty-sidecar path');

  const RUN = { first: 1000, n: 400 };
  const cut = ecgRpeakTimes(txt, ecgRuns([RUN]));
  const loMs = base.t0Ms + (RUN.first / base.fs) * 1000;
  const hiMs = base.t0Ms + ((RUN.first + RUN.n) / base.fs) * 1000;
  const insideBase = Array.from(base.times).filter((t) => t >= loMs && t < hiMs).length;
  ok(insideBase > 0, `CONTROL · the sidecar-less run DID report beats inside that span (${insideBase}), so the legs below are not vacuous`);
  ok(cut.blanking.sidecar === 'read' && cut.blanking.nRanges === 1, `one recorded run reads as one range (${JSON.stringify(cut.blanking)})`);
  ok(cut.blanking.nDropped === insideBase, `and it drops exactly the beats the baseline reported there (${cut.blanking.nDropped} of ${insideBase})`);
  ok(Array.from(cut.times).filter((t) => t >= loMs && t < hiMs).length === 0, 'no kept beat sits inside the run the box recorded as measuring nothing');
  ok(cut.n === base.n - insideBase, `the kept train is the detected train less the dropped peaks (${cut.n})`);
  ok(cut.nDetected === base.n, `nDetected keeps naming the DETECTOR's own count, so the "of N detected" line stays true (${cut.nDetected})`);

  /* A sidecar whose rows belong to another stream places none, and `parseECG` nulls the spans with a
     reason rather than publishing an empty set — the one state a count cannot carry. */
  const foreign = ecgRpeakTimes(txt, ecgRuns([RUN], { stream: 'ppg', channel: 'channel 0' }));
  ok(
    foreign.blanking.sidecar === 'unplaced' && foreign.blanking.nDropped === null && typeof foreign.blanking.reason === 'string',
    `∅ a sidecar whose rows went unplaced reads UNPLACED with its own reason (${JSON.stringify(foreign.blanking)})`
  );
  same(Array.from(foreign.times), Array.from(base.times), 'and it drops nothing, because an unread sidecar refuses rather than blanking a guess');

  /* ── POSITION TWO IS TYPED ── */
  const asOpts = ecgRpeakTimes(txt, { refine: true });
  ok(asOpts.refined === true, 'an OBJECT at position two is still `opts`, so no existing caller moved');
  ok(asOpts.blanking.sidecar === 'absent', '…and it carries no sidecar');
  const viaField = ecgRpeakTimes(txt, { runsText: ecgRuns([RUN]) });
  ok(viaField.blanking.nDropped === insideBase, '`opts.runsText` carries the same bytes to the same drop');
  let threw = null;
  try {
    ecgRpeakTimes(txt, 42);
  } catch (e) {
    threw = e.message;
  }
  ok(!!threw && /position two/.test(threw), `a number at position two refuses by name (${threw})`);
  let twice = null;
  try {
    ecgRpeakTimes(txt, { refine: true }, { refine: true });
  } catch (e) {
    twice = e.message;
  }
  ok(!!twice && /position two and position three/.test(twice), `opts in both slots refuses (${twice})`);

  /* ── AN AXIS KNOB CANNOT SPELL THE DEFAULT ── */
  ok(axisOpts('linear').axis === 'linear', 'axisOpts carries the name its caller asked for');
  ok(axisOpts('counter', { refine: true }).refine === true, 'and it keeps the other opts beside that name');
  ok(axisOpts('counter', { axis: 'linear' }).axis === 'counter', 'the named axis wins over an axis inside extra');
  let nameless = null;
  try {
    axisOpts(undefined);
  } catch (e) {
    nameless = e.message;
  }
  ok(!!nameless && /never undefined/.test(nameless), `a nameless axis refuses by value (${nameless})`);
  let viaOpts = null;
  try {
    ecgRpeakTimes(txt, { axis: undefined });
  } catch (e) {
    viaOpts = e.message;
  }
  ok(!!viaOpts && /never undefined/.test(viaOpts), `a hand-built {axis: undefined} refuses too (${viaOpts})`);
  const onAxis = ecgRpeakTimes(txt, axisOpts('linear', { refine: true }));
  ok(onAxis.refined === true, 'and axisOpts output is an opts object the extractor accepts');
}

/* ── A WIDE PVC KEEPS ITS MARK ON ITS MAIN WAVE, EXECUTED ─────────────────────────
   Row 2026-12-29-the-strict-pat-tool-refines-r-peaks-by-the-old-rule. The extractor refined with no
   samples, and the worker refines with them. Each made-up record below has one wide PVC in ten beats.
   Its second wave is deep, and the band-pass makes that wave the larger one. The true place of each beat
   is known. The leg runs both directions of the lead. */
{
  const wide = (sign) => {
    const truth = [];
    let t = 3 * ECG_FS;
    for (let k = 0; k < 120; k++) {
      const pvc = k % 10 === 5;
      t += (pvc ? 0.5 : k % 10 === 6 ? 1.1 : 0.8) * ECG_FS;
      truth.push({ at: t, pvc });
    }
    const x = new Float64Array(Math.ceil(t + 3 * ECG_FS));
    const bump = (c, a, ms) => {
      const w = (ms / 1000) * ECG_FS;
      for (let i = Math.max(0, Math.floor(c - 5 * w)); i < Math.min(x.length, c + 5 * w); i++) x[i] += sign * a * Math.exp(-(((i - c) / w) ** 2) / 2);
    };
    for (const { at, pvc } of truth) {
      if (pvc) {
        bump(at, 1500, 45);
        bump(at + 0.09 * ECG_FS, -900, 45);
      } else {
        bump(at - 0.025 * ECG_FS, -100, 8);
        bump(at, 1000, 10);
        bump(at + 0.03 * ECG_FS, -200, 10);
        bump(at + 0.26 * ECG_FS, 220, 55);
      }
    }
    const rows = ['Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]'];
    x.forEach((v, i) => {
      rows.push(`2026-06-17T01:06:17.723;${Math.round((i * 1e9) / ECG_FS)};${Math.round((i * 1000) / ECG_FS)};${Math.round(v)}`);
    });
    return { truth, text: rows.join('\n') };
  };
  /* The distance in ms from each true beat to the nearest mark, the largest of the PVCs and of the others. */
  const worst = (r, truth, pvc) =>
    Math.max(...truth.filter((b) => b.pvc === pvc).map((b) => Math.min(...Array.from(r.times, (v) => Math.abs(v - r.times[0] - ((b.at - truth[0].at) * 1000) / ECG_FS)))));
  for (const [name, sign] of [
    ['an upright lead', 1],
    ['an inverted lead', -1]
  ]) {
    const { truth, text } = wide(sign),
      r = ecgRpeakTimes(text, axisOpts('linear', { refine: true }));
    const p = worst(r, truth, true),
      n = worst(r, truth, false);
    ok(r.refined === true && r.n >= 118, `${name}: the refined train holds the beats (n=${r.n})`);
    ok(p <= 25, `${name}: each wide PVC has its mark within 25 ms of its main wave (worst ${p.toFixed(1)} ms)`);
    ok(n <= 15, `${name}: each usual beat has its mark within 15 ms of its R wave (worst ${n.toFixed(1)} ms)`);
  }
}

/* ── ∅ AN UNCONFIRMED SPAN SET STILL HAS A SIZE, EXECUTED ─────────────────────────
   Row 2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. `parsePPG` publishes per-channel
   pinned spans on every path, and only a `_PPGRUNS.txt` companion sets `pinnedCrossCheck`. So the
   default path held a span set it never sized, and published `null` counts beside a `null` source.
   A reader could not tell "the recompute would refuse nothing here" from "nobody looked" (§∅).
   The annotate path walks the same feet, keeps every one, and reports the magnitude as
   `wouldDropAllPinned` / `wouldPartialPinned`. The legs below need all three states to differ.

   THE RAIL WINDOW IS A MEASURED ONE, never a guessed one. A rail reshapes the upstroke, so it MOVES
   the detected foot — three earlier constructions clipped the trough and the foot walked out ahead of
   the run every time. A sweep over clip windows found the one that walks the foot INTO the rail. The
   clean twin's own feet sit at phase 47, outside this window, which is why it reads a zero. */
const PPG_FS = 55;
function synthPpg(nSamples, clipFrom, clipTo) {
  const rows = ['Phone timestamp;sensor timestamp [ns];channel 0'];
  for (let i = 0; i < nSamples; i++) {
    const ph = (i % PPG_FS) / PPG_FS;
    let v = 200000 + Math.round(9000 * Math.sin(2 * Math.PI * ph) + 2500 * Math.sin(4 * Math.PI * ph + 0.7));
    /* The rail starts at beat 4, so the histogram sees a stream that is clean first. */
    if (clipFrom >= 0 && Math.floor(i / PPG_FS) >= 4) {
      const k = i % PPG_FS;
      if (k >= clipFrom && k < clipTo) v = 188000;
    }
    const ms = Math.round((i * 1000) / PPG_FS);
    const stamp = new Date(Date.UTC(2026, 5, 17, 1, 6, 17, 723) + ms).toISOString().slice(0, 23);
    rows.push(`${stamp};${Math.round((i * 1e9) / PPG_FS)};${v}`);
  }
  return rows.join('\n');
}
{
  loadDsps();

  /* ── THE MEASURED ZERO ── a stream with no rail run. `parsePPG` publishes an empty span set, the
     scan walks every foot, and it refuses none. That answer is 0, and 0 is not an absence. */
  const clean = ppgFootTimes(synthPpg(3300, -1, -1));
  ok(clean.n > 20, `ANTI-VACUITY · the synthetic stream yields feet at all (n=${clean.n})`);
  ok(
    clean.wouldDropAllPinned === 0 && clean.wouldPartialPinned === 0,
    `∅ a span set that refused nothing reads a MEASURED zero (${JSON.stringify([clean.wouldDropAllPinned, clean.wouldPartialPinned])})`
  );
  ok(clean.pinnedSource === null, 'and the source stays null, so no reader takes the annotation for a confirmed sidecar');
  ok(
    clean.droppedAllPinned === null && clean.partialPinned === null,
    `∅ the consuming fields stay null on this path, because no leg dropped a foot (${JSON.stringify([clean.droppedAllPinned, clean.partialPinned])})`
  );
  ok(JSON.stringify(clean.wouldDropAllPinned) !== JSON.stringify(clean.droppedAllPinned), '∅ the measured zero and the null do not serialise alike');

  /* ── THE COUNT ── the rail covers the clean stream's measured foot phase, so a consensus foot lands
     inside a qualifying run and the counterfactual has something to refuse. */
  const phases = (rec) => Array.from(rec.times, (t) => Math.floor((((t - rec.t0Ms) / 1000) * PPG_FS) % PPG_FS));
  const inRail = (rec) => phases(rec).filter((k) => k >= 18 && k < 24).length;
  ok(inRail(clean) === 0, `CONTROL · the clean twin places no foot in the window this test rails (phases ${phases(clean).slice(0, 4).join(' ')})`);
  const railed = synthPpg(3300, 18, 24);
  const annot = ppgFootTimes(railed);
  ok(inRail(annot) > 0, `CONTROL · the railed twin places feet inside the rail run, which is the thing the count sizes (${inRail(annot)})`);
  ok(annot.wouldDropAllPinned >= 1, `∅ the unconfirmed span set reports what it WOULD refuse (${annot.wouldDropAllPinned})`);
  ok(annot.wouldPartialPinned >= annot.wouldDropAllPinned, `and the partial count covers the whole-channel count (${annot.wouldPartialPinned})`);
  ok(annot.droppedAllPinned === null && annot.partialPinned === null, '∅ it refused no foot, so the consuming fields stay null');
  ok(annot.pinnedSource === null, 'the source is still null — nothing confirmed these spans');

  /* ── AND THE COUNT IS THE MOVE ── the same bytes through the counterfactual switch drop exactly the
     feet the annotation sized. That equality is what makes `wouldDropAllPinned` a measurement. */
  const cut = ppgFootTimes(railed, null, { pinnedFromRecompute: true });
  ok(cut.pinnedSource === 'recompute', `the switch names the recompute as the source (${cut.pinnedSource})`);
  ok(cut.droppedAllPinned === annot.wouldDropAllPinned, `the recompute drops exactly the sized feet (${cut.droppedAllPinned} of ${annot.wouldDropAllPinned})`);
  ok(cut.n === annot.n - annot.wouldDropAllPinned, `so the kept train is the annotated train less that count (${cut.n} = ${annot.n} - ${annot.wouldDropAllPinned})`);
  ok(cut.wouldDropAllPinned === null && cut.wouldPartialPinned === null, '∅ and the would-fields null out where a leg really dropped, so one figure never reads twice');
  ok(annot.n === clean.n || annot.n !== cut.n, `CONTROL · the annotate path published its own feet unchanged (n=${annot.n})`);
}

/* ── ∅ THE THIRD COPY REPORTS WHAT THE SIDECAR PLACED, EXECUTED ───────────────────
   Rows 2026-11-03-a-third-foot-detector-copy-carries-no-port-declaration and
   2026-10-17-sample-parsers-called-without-their-sidecar. `tools/beat-correspondence.mjs` holds its
   own `ppgFootTimes`. It handed the sidecar bytes to `parsePPG` and returned a bare `Float64Array`,
   so the arity leg above read it as wired while no reader ever saw a pinned span. The source scan
   cannot catch that shape, which is why these legs EXECUTE the copy over the same synthetic stream.
   The companion rows carry the pinned class, and `parsePPG` sets `pinnedCrossCheck` from them: the
   recompute's own spans still win where the file could not see, so the counts below come from the
   stream and the companion only confirms them. */
const ppgRuns = (spans) => ecgRuns(spans, { stream: 'ppg', channel: 'channel 0' });
{
  loadBc();
  const clean = bcPpgFootTimes(synthPpg(3300, -1, -1));
  ok(clean.n > 20, `ANTI-VACUITY · the copy yields feet at all (n=${clean.n})`);
  ok(
    clean.wouldDropAllPinned === 0 && clean.wouldPartialPinned === 0,
    `∅ a span set that refused nothing reads a MEASURED zero (${JSON.stringify([clean.wouldDropAllPinned, clean.wouldPartialPinned])})`
  );
  ok(clean.droppedAllPinned === null && clean.partialPinned === null, '∅ the consuming fields stay null where nothing confirmed the spans');
  ok(clean.pinnedSource === null, 'and the source stays null, so no reader takes the annotation for a confirmed sidecar');
  ok(JSON.stringify(clean.wouldDropAllPinned) !== JSON.stringify(clean.droppedAllPinned), '∅ the measured zero and the null do not serialise alike');

  const railed = synthPpg(3300, 18, 24);
  const annot = bcPpgFootTimes(railed);
  ok(annot.wouldDropAllPinned >= 1, `∅ the unconfirmed span set reports what it WOULD refuse (${annot.wouldDropAllPinned})`);
  ok(annot.n === annot.nDetected, `the annotate path keeps every foot, so no published number moves there (${annot.n})`);

  const cut = bcPpgFootTimes(railed, ppgRuns([{ first: 18 + 4 * PPG_FS, n: 60 }]));
  ok(cut.pinnedSource === '_PPGRUNS.txt', `a companion CONFIRMS the spans, and the record names it (${cut.pinnedSource})`);
  ok(cut.droppedAllPinned === annot.wouldDropAllPinned, `the confirmed path drops exactly the feet the annotation sized (${cut.droppedAllPinned} of ${annot.wouldDropAllPinned})`);
  ok(cut.n === annot.n - annot.wouldDropAllPinned, `so the kept train is the annotated train less that count (${cut.n} = ${annot.n} - ${annot.wouldDropAllPinned})`);
  ok(cut.wouldDropAllPinned === null && cut.wouldPartialPinned === null, '∅ the would-fields null out where a leg really dropped, so one figure never reads twice');
  ok(cut.nDetected === annot.nDetected, `nDetected keeps naming the consensus train, so the "of N" line stays true (${cut.nDetected})`);
  ok(cut.channelsScanned === 1, `the record names the channel set it scanned (${cut.channelsScanned})`);

  const bcSrc = readFileSync(join(here, '..', 'tools', 'beat-correspondence.mjs'), 'utf8');
  ok(/@port-from pat-feasibility-worker\.js#ppgFootTimes/.test(bcSrc), 'the copy declares its source, so `port-parity` reads a later source move as drift');
  ok(ownSidecarPaths(bcSrc).length === 0, `and the pinnedSource label builds no sidecar path of its own (${ownSidecarPaths(bcSrc).join(' | ').slice(0, 90)})`);
}

/* ── PG-1: A FOOT ON A ROW WITH NO TIME LEAVES EACH COPY ─────────────────────────────
   The device column steps by 30 s, spread over 300 rows, so no single row shows the step and the parse
   marks the rows between the two anchors. The same record without the marks keeps those feet. */
{
  const lines = synthPpg(6600, -1, -1).split('\n');
  const text = lines
    .map((l, i) => {
      if (!i) return l;
      const c = l.split(';');
      c[1] = String(Number(c[1]) + 1e8 * Math.min(300, Math.max(0, i - 3300)));
      return c.join(';');
    })
    .join('\n');
  const { PPGDSP } = getDsps();
  const mask = PPGDSP.parsePPG(text).stepAbsent;
  const nAbsent = mask ? mask.reduce((t, v) => t + v, 0) : 0;
  ok(nAbsent >= 300, `ANTI-VACUITY · the parse marks the rows of the step (${nAbsent})`);
  for (const [name, read] of [
    ['pat-matchrate-strict', ppgFootTimes],
    ['beat-correspondence', bcPpgFootTimes]
  ]) {
    for (const holdGaps of [true, false]) {
      const kept = read(text, null, { holdGaps }).n;
      const all = read(synthPpg(6600, -1, -1), null, { holdGaps }).n;
      ok(
        all - kept >= Math.floor(nAbsent / PPG_FS) && all - kept <= Math.ceil(nAbsent / PPG_FS) + 2,
        `${name}, hold ${holdGaps}: the feet of the absent rows leave (${all} > ${kept}, ${nAbsent} rows)`
      );
    }
  }
  const lit = readFileSync(join(here, '..', 'tools', 'pat-literature-spec.mjs'), 'utf8');
  ok(/dropGapFeet\(gapDrop\.cons, rec\.stepAbsent, PPGDSP\.stepAbsentBeats\)/.test(lit), 'pat-literature-spec exports no reader, so its source is read for the same cut');
}

/* ── ∅ SLICE 1: THE NIGHT READERS THAT ALREADY HELD A PATH ─────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar. Fourteen `tools/` files read a PPG or
   ECG stream FROM A PATH and parsed it with no `runsText`, so every sample inside a run the box
   recorded reached the numbers as a reading. Thirteen of them take the shared reader here;
   `pat-drift-attribution.mjs` already imported it for its foot legs and its two bare `hostAxis`
   parses now reuse the hoisted consts, so the tally counts each stream once rather than twice.
   `resp-cardiac-suppression-e8.mjs` is wired on both of its sidecars, because its own night-key probe
   already held the ACC shape; the other ACC readers are slice 2, where `_ACCRUNS.txt`'s time-keyed
   spans are a different verification from a sample-index run.

   Passing the sidecar is not reporting its absence (§∅), so each of the ten also prints
   `validityLine`'s tally beside its own numbers: most of this corpus predates the writer, so most
   streams read `absent`, and an absent sidecar is validity UNKNOWN for that stream, never a clean one. */
for (const f of [
  'beat-leg-closure.mjs',
  'cvhr-fold-rescore.mjs',
  'ecg-rate-transfer.mjs',
  'gap-s-sweep.mjs',
  'geometry-scan.mjs',
  'o2ring-finger-roundtrip.mjs',
  'o2ring-finger-validate-batch.mjs',
  'oracle-ecg-firmware-rr.mjs',
  'pin-coverage.mjs',
  'resp-cardiac-suppression-e8.mjs',
  'ring-offset-census.mjs',
  'tch-firmware-reference.mjs',
  'tch-reference-validation.mjs'
]) {
  const src = readFileSync(join(here, '..', 'tools', f), 'utf8');
  ok(/import \{ readRunsSidecar(, readSeamsSidecar)?, validityLine \} from '\.\/trio-fold-validity\.mjs';/.test(src), `${f} imports the shared reader`);
  ok(/const runsOf = \(streamPath, stream\) => readRunsSidecar\(streamPath, stream, \{ tally: VALIDITY \}\)\.runsText;/.test(src), `${f} reads every sidecar through one tallying helper`);
  ok(/validityLine\(VALIDITY\)/.test(src), `${f} prints the tally beside its own numbers`);
  ok(ownSidecarPaths(src).length === 0, `${f} builds no sidecar path of its own (${ownSidecarPaths(src).join(' | ').slice(0, 90)})`);
}

/* ── ∅ A REWRITTEN TEXT INVALIDATES THE SIDECAR'S INDICES, AND THAT IS NOT AN ABSENCE ──
   `gap-s-sweep.mjs` is the one slice-1 reader that REWRITES the bytes it scores: `--restrict-overlap`
   cuts both streams to their shared host window and `--ppg-keep-hz` drops PPG rows to a coarser grid.
   A sidecar's rows are SAMPLE INDICES into the text as written, so under either switch the indices
   address samples that are no longer there — passing it would place a blanking run over clean signal.
   The sidecar is therefore WITHHELD from that leg, and the row says so in its own words, because a
   silent drop reads exactly like a night that never had a sidecar. The four cases below are EXECUTED:
   a source scan cannot tell a withheld sidecar from a dropped one. */
{
  const { scoreNight } = await import('../tools/gap-s-sweep.mjs');
  let sawEcg = null;
  let sawPpg = null;
  const realms = {
    ecg: {
      ECGDSP: {
        parseECG: (_t, o) => {
          sawEcg = o && o.runsText ? o.runsText : null;
          return { int16: new Int16Array(8), fs: 130 };
        },
        analyze: () => ({ cvhr: { index: 1.5, denomSec: 100, events: [] }, nBeats: 10 })
      }
    },
    ppg: {
      PPGDSP: {
        parsePPG: (_t, o) => {
          sawPpg = o && o.runsText ? o.runsText : null;
          return { ch: [new Float32Array(8)], fs: 135 };
        },
        analyze: () => ({ cvhrIndex: 2.5, cvhrEvents: 1, nBeats: 11, cvhrReason: null })
      }
    }
  };
  const mk = (from, to) => `Phone timestamp;sensor timestamp [ns];value\n2026-06-15T${from}:00:00.000;1000000000;11\n2026-06-15T${to}:00:00.000;2000000000;12\n`;
  const eText = mk('20', '23');
  const pText = mk('20', '23');
  const runs = { ecgRunsText: 'E-RUNS', ppgRunsText: 'P-RUNS' };

  sawEcg = sawPpg = null;
  const plain = scoreNight(realms, eText, pText, { ...runs });
  ok(sawEcg === 'E-RUNS' && sawPpg === 'P-RUNS', `an untouched text takes both sidecars (ecg ${sawEcg}, ppg ${sawPpg})`);
  ok(plain.ecg.validity === 'sidecar read' && plain.ppg.validity === 'sidecar read', `and each leg says which it holds (${plain.ecg.validity})`);

  sawEcg = sawPpg = null;
  const cut = scoreNight(realms, eText, pText, { ...runs, restrictOverlap: true });
  ok(cut.overlap && cut.overlap.bothHours >= 2, `CONTROL · the overlap cut really ran (${cut.overlap && cut.overlap.bothHours} h)`);
  ok(sawEcg === null && sawPpg === null, '∅ a text cut to the overlap takes neither sidecar, because the indices no longer address it');
  ok(/withheld/.test(cut.ecg.validity) && /cut to the overlap/.test(cut.ecg.validity), `and the ECG row names the withholding (${cut.ecg.validity})`);
  ok(/withheld/.test(cut.ppg.validity) && /cut to the overlap/.test(cut.ppg.validity), `and so does the PPG row (${cut.ppg.validity})`);

  sawEcg = sawPpg = null;
  const thin = scoreNight(realms, eText, pText, { ...runs, ppgKeepHz: 10 });
  ok(sawEcg === 'E-RUNS', `the keep grid touches the PPG alone, so the ECG keeps its sidecar (${sawEcg})`);
  ok(sawPpg === null && /keep grid/.test(thin.ppg.validity), `and the decimated PPG names its own withholding (${thin.ppg.validity})`);

  sawEcg = sawPpg = null;
  const none = scoreNight(realms, eText, pText, {});
  ok(sawEcg === null && sawPpg === null, 'CONTROL · with no sidecar read there is nothing to pass');
  ok(/absent/.test(none.ecg.validity) && !/withheld/.test(none.ecg.validity), `and an absence reads as UNKNOWN rather than as a withholding (${none.ecg.validity})`);
}

/* ── ∅ AND THE TEXT-TAKING ORACLE TAKES ITS SIDECAR ON `opts` ──────────────────────
   `oracle-ecg-firmware-rr.mjs`'s `scoreNight` takes the ECG TEXT, so it cannot name a sidecar from a
   path: the caller that holds the path reads it and the bytes ride `opts.runsText`, the shape
   `oracle-ppg-device-beats.mjs` already uses. Executed on both arms, because a typed slot that
   accepted the bytes and dropped them would read here exactly like a wired one. */
{
  const { scoreNight } = await import('../tools/oracle-ecg-firmware-rr.mjs');
  let saw = null;
  const ECGDSP = {
    parseECG: (_t, o) => {
      saw = o && o.runsText ? o.runsText : null;
      return { int16: new Int16Array(8), fs: 130 };
    },
    parseDeviceRR: () => [],
    analyze: () => ({ nn: [] })
  };
  saw = null;
  const withRuns = scoreNight(ECGDSP, 'ecg', 'rr', { runsText: 'E-RUNS' });
  ok(saw === 'E-RUNS', `the sidecar that rode in on \`opts\` reaches the parse (${saw})`);
  saw = null;
  const bare = scoreNight(ECGDSP, 'ecg', 'rr', {});
  ok(saw === null, 'CONTROL · no sidecar on `opts` means none is invented');
  ok(withRuns.ok === false && bare.ok === false && withRuns.reason === bare.reason, `and both arms refuse on the same stubbed RR file (${bare.reason})`);
}

/* ── ∅ SLICE 2: THE ACC READERS, AGAINST A TIME-KEYED SIDECAR ──────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar. Four `tools/` files read an
   accelerometer stream FROM A PATH and parsed it bare, so a span the box recorded as one held value
   reached a motion grid as a stillness it never measured — and a held run is the shape that matters
   most here, because the PAT quiet split reads stillness as evidence.

   `_ACCRUNS.txt` is a DIFFERENT sidecar from the stream ones above. Its rows carry the writer's own
   host stamp and a `dur_ms`, so `parseAccRunsTimed` places TIME spans; the index-keyed intersection
   the PPG and ECG sidecars use would slide here, because these parsers drop an implausible row.
   All four take the shared reader. `trio-batch.mjs` wraps it in its own `readRuns`, which it uses for
   both of its other streams too (Shrike 730 F1: that wrapper used to open the file by hand). */
for (const f of ['acc-shared-movement.mjs', 'pat-dip-validate.mjs', 'pat-matchrate-strict.mjs']) {
  const src = readFileSync(join(here, '..', 'tools', f), 'utf8');
  ok(/import \{ readRunsSidecar(, readSeamsSidecar)?, validityLine \} from '\.\/trio-fold-validity\.mjs';/.test(src), `${f} imports the shared reader`);
  ok(/const runsOf = \(streamPath, stream\) => readRunsSidecar\(streamPath, stream, \{ tally: VALIDITY \}\)\.runsText;/.test(src), `${f} reads every sidecar through one tallying helper`);
  ok(/runsOf\([^)]*, 'ACC'\)/.test(src), `${f} asks for the ACC sidecar by its own stream name`);
  ok(/validityLine\(VALIDITY\)/.test(src), `${f} prints the tally beside its own numbers`);
  ok(ownSidecarPaths(src).length === 0, `${f} builds no sidecar path of its own (${ownSidecarPaths(src).join(' | ').slice(0, 90)})`);
}
{
  const src = readFileSync(join(here, '..', 'tools', 'trio-batch.mjs'), 'utf8');
  ok(
    /parseDeviceACC\(readFileSync\(f\.full, 'utf8'\), \{ runsText: readRuns\(f\.full, 'ACC'\) \}\)/.test(src),
    'trio-batch hands the H10 ACC its sidecar through the reader its other two streams use'
  );
  ok(/readRunsSidecar\(full, stream, \{ tally: RUNS_TALLY \}\)/.test(src), 'trio-batch reads every sidecar through the shared tallying reader');
  ok(/validityLine\(RUNS_TALLY\)/.test(src), 'and prints the tally beside its own numbers');
  ok(ownSidecarPaths(src).length === 0, `trio-batch builds no sidecar path of its own (${ownSidecarPaths(src).join(' | ').slice(0, 90)})`);
  ok(/const xyz = \(l, stream\) =>/.test(src), 'the Verity XYZ helper takes the stream NAME, because only the accelerometer has a writer');
  ok(
    /rec\.acc = xyz\(p\.accVer, 'ACC'\);/.test(src) && /rec\.gyro = xyz\(p\.gyro, null\);/.test(src) && /rec\.magn = xyz\(p\.magn, null\);/.test(src),
    'and gyro and magn ask for NO sidecar, because no writer wrote one beside them'
  );
}
/* Why that `null` is not a convenience: the name is derived from the path's own `_<stream>.txt` tail,
   so a gyro path handed the ACC stream names nothing at all — and a reader that guessed would read a
   DIFFERENT stream's validity onto this one. */
{
  let gyroReads = 0;
  const g = readRunsSidecar('/n/Polar_VeritySense_0C301E3F_20261006190137_GYRO.txt', 'ACC', {
    io: {
      readFileSync() {
        gyroReads++;
        return '';
      }
    }
  });
  same([g.state, g.path, g.runsText, gyroReads], ['unnamed', null, null, 0], 'a GYRO path handed the ACC stream names nothing and reads nothing');
}

/* ── ∅ AND THE TIME SPANS ARRIVE, EXECUTED, IN BOTH WRITER GENERATIONS ──────────────
   A source scan cannot tell a sidecar that is READ from one accepted and dropped, and it cannot tell
   a sidecar that found no run from no sidecar at all. Both ACC parsers are run over a synthetic
   26 Hz stream: no sidecar, a sidecar naming no run, and a sidecar naming one. The writer's own
   column header is used verbatim, and the per-channel declaration is planted in BOTH generations the
   corpus holds — `class=held` beside `class=variable` — because a reader keying on that word would
   pass one night and silently skip the other. */
const ACC_FS = 26;
const ACC_T0 = Date.UTC(2026, 5, 17, 1, 6, 17, 723);
const accStamp = (ms) => new Date(ms).toISOString().replace('Z', '');
function synthAcc(nRows) {
  const rows = ['Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]'];
  for (let i = 0; i < nRows; i++) {
    const ms = ACC_T0 + Math.round((i * 1000) / ACC_FS);
    const w = Math.sin((2 * Math.PI * i) / 70);
    rows.push(`${accStamp(ms)};${Math.round((i * 1e9) / ACC_FS)};${Math.round(60 * w)};${Math.round(-40 * w)};${990 + Math.round(20 * w)}`);
  }
  return rows.join('\n');
}
/* `writers.py` `_RunSidecar.HEADER`, verbatim: the stamp is column 0 and `dur_ms` is column 5. */
const ACC_RUNS_HEADER = 'Phone timestamp;stream;value;first_index;n_samples;dur_ms;closed;rule;bracket;contact';
function accRuns(spans, { cls = 'variable' } = {}) {
  const out = ['# stream=acc rule=stuck min_run=30 t_stuck=3 merge_gap_max=2 annotations=none unit=unknown contact_source=none', `# stream=acc channel=X [mg] class=${cls} unit=mg`, ACC_RUNS_HEADER];
  for (const sp of spans) out.push([accStamp(sp.t0Ms), 'acc', '0', String(sp.first), String(sp.n), String(sp.durMs), '1', 'stuck', 'varied/varied', 'none'].join(';'));
  return out.join('\n');
}
{
  const { PPGDSP, ECGDSP, PATAlign } = getDsps();
  const txt = synthAcc(600);
  const SPAN = { t0Ms: ACC_T0 + 4000, first: 104, n: 130, durMs: 5000 };

  for (const [name, parse] of [
    ['parseSensorXYZ', (t, o) => (o ? PPGDSP.parseSensorXYZ(t, o) : PPGDSP.parseSensorXYZ(t))],
    ['parseDeviceACC', (t, o) => (o ? ECGDSP.parseDeviceACC(t, o) : ECGDSP.parseDeviceACC(t)).acc]
  ]) {
    const bare = parse(txt);
    ok(bare.length > 500, `ANTI-VACUITY · ${name} reads the synthetic stream at all (${bare.length} rows)`);
    same([bare._runsSidecar === undefined, bare._blankSpans === undefined], [true, true], `∅ ${name} with no sidecar carries NO parsed sidecar — validity UNKNOWN, never a clean zero`);

    const empty = parse(txt, { runsText: accRuns([]) });
    ok(empty._runsSidecar && empty._runsSidecar.spans.length === 0 && empty._blankSpans === undefined, `∅ ${name}: a sidecar naming no run is a MEASURED zero, and it blanks nothing`);
    same([empty._runsSidecar.minRun, empty._runsSidecar.comparable], [30, true], `${name} reads the writer's own \`min_run\`, which is what makes two nights comparable`);

    const cut = parse(txt, { runsText: accRuns([SPAN]) });
    same(cut._blankSpans, [{ t0Ms: SPAN.t0Ms, t1Ms: SPAN.t0Ms + SPAN.durMs }], `${name} places the span by TIME, from the stamp and \`dur_ms\``);
    ok(cut.length === bare.length, `and it drops no row (${cut.length}), because the spans ride BESIDE the samples`);

    const held = parse(txt, { runsText: accRuns([SPAN], { cls: 'held' }) });
    same(held._blankSpans, cut._blankSpans, `${name} reads the 2026-09-08 \`class=held\` generation identically — the span and \`min_run\` are the keys, never the class word`);
  }

  /* ── THE CARRIER IS WIRED AND THE PAT GRID NOW READS IT ──────────────────────────
     This leg asserted the two grids EQUAL until 2026-11-05, to pin the gap where a reader would find
     it. Row 2026-11-05-the-pat-motion-envelope-ignores-the-acc-blanking-spans-it-is-handed closed it:
     a held run repeats one value, so its deviation from the EMA is ~0 and the bin read as the quietest
     in the night. The bin now holds NaN, because a bin of genuine stillness is a legal zero and `0`
     cannot carry an absence. The span is the key, so the two grids differ EXACTLY over it. */
  const rowsBare = PPGDSP.parseSensorXYZ(txt);
  const rowsCut = PPGDSP.parseSensorXYZ(txt, { runsText: accRuns([SPAN]) });
  const t1 = rowsBare[rowsBare.length - 1].tMs;
  const envBare = PATAlign.envelope(rowsBare, ACC_T0, t1, {});
  const envCut = PATAlign.envelope(rowsCut, ACC_T0, t1, {});
  const DT_DEF = 50;
  ok(envBare && envBare.length > 20, `ANTI-VACUITY · the envelope has bins to compare (${envBare && envBare.length})`);
  ok(
    Array.from(envBare).every((x) => Number.isFinite(x)),
    'the bare grid carries NO unmeasured bin — the sidecar is the only thing that marks one'
  );
  const unmeas = [];
  for (let i = 0; i < envCut.length; i++) if (!Number.isFinite(envCut[i])) unmeas.push(i);
  ok(unmeas.length > 0, `the sidecar-fed grid marks the held run UNMEASURED (${unmeas.length} bin(s) of ${envCut.length})`);
  const spanHi = SPAN.t0Ms + SPAN.durMs;
  ok(
    unmeas.every((i) => ACC_T0 + (i + 1) * DT_DEF > SPAN.t0Ms && ACC_T0 + i * DT_DEF < spanHi),
    'every unmeasured bin overlaps the recorded span, and no other bin is touched'
  );
  const outside = [];
  for (let i = 0; i < envCut.length; i++) if (Number.isFinite(envCut[i])) outside.push(envCut[i] === envBare[i]);
  ok(outside.length > 20 && outside.every((x) => x === true), `outside the span the two grids agree bin for bin (${outside.length} measured bin(s))`);
  /* WHAT THIS FILE CAN AND CANNOT SAY. Its stream VARIES across the span — the sidecar names the run,
     the synthetic bytes do not repeat a value — so the numbers over those bins are ordinary signal
     here, and no claim about stillness is available. What IS available is the defect's essential
     property: every one of those bins carried a finite number into each statistic downstream, from a
     stretch the box had already reported as unmeasured. The mechanism itself — the EMA converging on
     a repeated value, and the step at the run's onset — is planted and measured in `dex-tests.js`,
     over bytes that actually hold. */
  ok(
    unmeas.every((i) => Number.isFinite(envBare[i])),
    `ANTI-VACUITY · the bare grid carried a finite number over all ${unmeas.length} of those bins, into every statistic downstream`
  );
}

/* ── THE SAME AXIS RULE ON THE SIDECAR TEXT ───────────────────────────────────────────────────────
   This rule rebases a night's sidecar BYTES, for a caller that hands the detectors one concatenation
   of the night's parts rather than one record per part. ⚠ NO PRODUCTION CALLER AS OF 2026-11-06:
   `tools/derive-sigma-window.mjs` was that caller, and it now parses each part on its own and folds
   the records through `tools/trio-fold-merge.mjs`, so each sidecar addresses its own part's frame and
   nothing needs rebasing. The rule and its plants stay because they are correct and because a text
   join is the shape a future importer of a pre-split capture lands in; its disposition is a residue
   row rather than a deletion inside a PR about something else. These plants are built from the
   writer's real shape: column 1 holds the CHANNEL whatever the
   header calls it (`ecg [uV]`), which is why ownership is keyed on the file's own
   `# stream=<s> channel=<c>` pairing and not on a literal. */
const RULE = '# stream=ecg rule=stuck min_run=30 t_stuck=200 merge_gap_max=8';
const RUNHEAD = 'Phone timestamp;stream;value;first_index;n_samples;dur_ms;closed;rule;bracket;contact';
const DECL_ECG = '# stream=ecg channel=ecg [uV] class=variable';
const runRow = (first, n, value, channel) => `2026-10-06T21:20:46.291;${channel || 'ecg [uV]'};${value};${first};${n};${Math.round((n / 130) * 1000)};1;stuck;mid;1`;
const sidecar = (...body) => ({ state: 'read', runsText: [RULE, RUNHEAD, DECL_ECG].concat(body).join('\n') + '\n' });
const absent = { state: 'absent', runsText: null, reason: 'the sidecar is not there' };

const two = mergeRunsTexts([sidecar(runRow(0, 315, 0)), sidecar(runRow(497, 401, 0))], [20000, 19000]);
same({ read: two.read, rows: two.rows, dropped: two.dropped, notices: two.notices }, { read: 2, rows: 2, dropped: 0, notices: [] }, 'two parts read, both rows kept');
same(
  runsTextSpans(two.text, 'ecg').spans,
  [
    { first: 0, n: 315, value: 0 },
    { first: 20497, n: 401, value: 0 }
  ],
  'part 2’s part-local index is rebased by part 1’s data rows — the round trip through the reader'
);
ok(two.text.indexOf(DECL_ECG) < two.text.indexOf(runRow(0, 315, 0)), 'every `#` declaration is hoisted ahead of the rows, so no row arrives before its own channel line');
same((two.text.match(/channel=ecg \[uV\]/g) || []).length, 1, 'a declaration repeated by every part appears once');

/* A part whose sidecar is absent contributes no row and STILL advances the offset: the samples it
   holds are real either way, and the next part's indices count from after them. */
const withGap = mergeRunsTexts([sidecar(runRow(10, 40, 0)), absent, sidecar(runRow(5, 60, 0))], [100, 50, 40]);
same(
  runsTextSpans(withGap.text, 'ecg').spans,
  [
    { first: 10, n: 40, value: 0 },
    { first: 155, n: 60, value: 0 }
  ],
  'an unread part advances the offset by its own rows'
);
same(withGap.read, 2, 'and is not counted as read');

/* §∅: no part read is `null`, never the empty text a reader would take for a stream the box looked at
   and recorded no run in. */
same(mergeRunsTexts([absent, absent], [100, 50]).text, null, 'no part read → null, not an empty sidecar');
same(mergeRunsTexts([], []).text, null, 'no part at all → null');
same(mergeRunsTexts([sidecar()], [100]).text.trim().split('\n').length, 3, 'a sidecar the box wrote with no run keeps its rule, header and declaration');

const bad = mergeRunsTexts([sidecar(runRow(0, 315, 0), 'x;y', '2026-10-06T21:20:46.291;ecg [uV];0;notanumber;30;231;1;stuck;mid;1')], [20000]);
same({ rows: bad.rows, dropped: bad.dropped }, { rows: 1, dropped: 2 }, 'a row with no placeable first_index is dropped and COUNTED, never placed at a guessed index');

const other = mergeRunsTexts(
  [sidecar(runRow(0, 315, 0)), { state: 'read', runsText: ['# stream=ecg rule=stuck min_run=60 t_stuck=200 merge_gap_max=8', RUNHEAD, runRow(0, 315, 0)].join('\n') }],
  [100, 100]
);
same(other.notices, ["part 2's sidecar states different run parameters — the merged text keeps part 1's"], 'a later part stating different run parameters is NAMED, not reconciled');
ok(other.text.indexOf('min_run=30') >= 0 && other.text.indexOf('min_run=60') < 0, 'and part 1’s rule line is what the merged text carries');

/* The channel rule: a row whose channel is declared on another stream belongs to that stream, and
   rows present with NONE placed is not a clean stream. */
const accDecl = { state: 'read', runsText: [RULE, '# stream=acc channel=channel 0 class=variable', RUNHEAD, runRow(0, 315, 0, 'channel 0')].join('\n') };
const rejected = runsTextSpans(mergeRunsTexts([accDecl], [100]).text, 'ecg');
same(
  { spans: rejected.spans, dataRows: rejected.dataRows, rejected: rejected.rejected, placedNone: rejected.placedNone },
  { spans: [], dataRows: 1, rejected: ['channel 0'], placedNone: true },
  'a row the file declares on another stream is rejected BY NAME, and rows-present-none-placed is marked'
);
same(runsTextSpans(two.text, 'ecg').placedNone, false, 'a stream whose rows did place is not marked');
same(runsTextSpans('', 'ecg'), null, 'no sidecar text → null, which is not an empty span list');
same(runsTextSpans(mergeRunsTexts([sidecar()], [100]).text, 'ecg').placedNone, false, 'a sidecar with no row at all is zero spans and NOT unplaced — the box looked and recorded none');

/* The rebase is only exact while the parse counted every row the merge counted. */
ok(runsTextPlaceable([20000], 19999), 'one part needs no rebase, so its indices address the parse whatever the count');
ok(runsTextPlaceable([1000, 19000], 20000), 'two parts whose rows sum to the parsed samples are placeable');
ok(!runsTextPlaceable([1000, 19000], 19999), 'a parse that dropped a row shifts every later index — NOT placeable');
ok(!runsTextPlaceable([1000, 19000], undefined), 'and an unknown sample count is not a licence to place them');

/* ── AND THE SEAM SIDECAR TRAVELS THE SAME ROAD ──────────────────────────────────────────────────
   Report 431 A2, verified on `origin/main` 2026-12-08: `tools/beat-correspondence.mjs` held the
   validity sidecar alone, so a clock step inside the night reached `vpAlign` as drift. One median
   offset and a 48-beat band absorb a step that never walks the band edge, and the printed indel rate
   then describes a night on two clocks.

   These legs pin the SOURCE contract, because the tool's own selftest already plants the four states
   of `seamBlock`. A seam reader that derived its own `<base>SEAMS.txt` name would read here exactly
   like one that calls the shared reader, which is the trap `ownSidecarPaths` above was written for. */
{
  const src = readFileSync(join(here, '..', 'tools', 'beat-correspondence.mjs'), 'utf8');
  const bare = stripComments(src, true);
  ok(/readSeamsSidecar\(streamPath, stream, \{ tally: SEAM_VALIDITY \}\)\.seamsText/.test(bare), 'the seam channel reads through one tallying helper, as the runs channel does');
  ok(/validityLine\(SEAM_VALIDITY\)/.test(bare), 'and it prints its own tally, so an absent seam sidecar is stated rather than assumed clean');
  ok(/seamsText: seamsOf\(ePath, 'ECG'\)/.test(bare) && /seamsText: seamsOf\(pPath, 'PPG'\)/.test(bare), 'both streams are handed their seam sidecar at the call site that holds the path');
  ok(/ECGDSP\.parseECG\(text, \{ runsText, seamsText \}\)/.test(bare), 'the ECG parse carries both companions in the call’s own argument list');
  ok(/PPGDSP\.parsePPG\(text, \{ runsText, seamsText \}\)/.test(bare), 'and the PPG parse does too');
  /* The validity ratchet (`dex-tests.js`, SAMPLE-VALIDITY-ENVELOPE done-when 4) reads the guarded
     ternary as the wired shape, and its regex allows ONE `)` before the `:`. A nested ternary
     therefore counts as a bare call and moves TOOLS_PIN. So the else-arm names `seamsText` as well,
     and the ternary stays flat. */
  ok(/ECGDSP\.parseECG\(text, \{ seamsText \}\)/.test(bare), 'the sidecar-less ECG arm still hands the seam text over, so the ternary stays flat');
  ok(/PPGDSP\.parsePPG\(text, \{ seamsText \}\)/.test(bare), 'and the sidecar-less PPG arm does too');
  ok(!/\?\s*\(seamsText \?/.test(bare), 'and no nested ternary reaches either parser, which the validity ratchet would read as bare');
  ok(/refusal: 'clock-seam: '/.test(bare), 'a seam inside the covered stretch REFUSES under its own name, per the ruling of 2026-09-17');
  ok(/t > covLo && t < covHi/.test(bare), 'the bound is the stretch BOTH trains cover, because a match pairs beats they share');
  ok(ownSidecarPaths(src).length === 0, `beat-correspondence.mjs builds no seam path of its own (${ownSidecarPaths(src).join(' | ').slice(0, 90)})`);
}

/* A LINK ROW THAT MARKS A CONNECT OR A DISCONNECT IS NO PERIODIC ROW (Tern, board #26047). `connectionSpans` would
   start a span at the connect, and a Verity span that begins before the H10 span is dropped: a night with those
   rows and a night without them would not compare. */
{
  const dir = mkdtempSync(join(tmpdir(), 'pat-spans-'));
  const spansOf = (rows) => {
    const head = 'Phone timestamp;device;connected;rssi_dbm;battery_pct;link_epoch;address;battery_mv;event';
    writeFileSync(join(dir, 'x_LINK.csv'), [head, ...rows].join('\n') + '\n');
    return ['V', 'H'].map((d) => connectionSpans(dir, d).map((x) => [x.epoch, x.t0 % 60000, x.t1 % 60000]));
  };
  const row = (sec, dev, on, ep, event = '') => `2026-12-26T01:00:${String(sec).padStart(2, '0')}.000;${dev};${on};;;${ep};${dev}${dev};;${event}`;
  const timed = [row(25, 'V', 1, 1), row(25, 'H', 1, 1), row(50, 'V', 1, 2), row(50, 'H', 1, 1)];
  const events = [row(3, 'V', 1, 1, 'connect'), row(12, 'H', 1, 1, 'connect')];
  const later = [row(30, 'V', 0, 1, 'disconnect'), row(33, 'V', 1, 2, 'connect')];
  const want = JSON.stringify([
    [
      ['1', 25000, 25000],
      ['2', 50000, 50000]
    ],
    [['1', 25000, 50000]]
  ]);
  ok(JSON.stringify(spansOf(timed)) === want, 'CONTROL · the periodic rows give the spans');
  ok(JSON.stringify(spansOf([...events, ...timed.slice(0, 2), ...later, ...timed.slice(2)])) === want, 'the connect and disconnect rows move no span');
  rmSync(dir, { recursive: true, force: true });
}

if (fails.length) {
  console.error(`trio-fold-validity: ${fails.length} FAILED of ${pass + fails.length}`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`trio-fold-validity: ✓ ${pass} assertions — a folded night keeps its validity spans, on the merged axis`);
