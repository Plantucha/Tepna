/* ════ OxyDex · UTIL (oxydex-util.js) ──────────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Small null-safe + export-safety helpers loaded FIRST so the profile init
   IIFE can reach them: csvSafe/csvNum, sanitizeFname, escHTML, gv, safeEl/
   safeSet/safeStyle, smoothVals, computeCeilingBaselineArr, and the lineChart
   cache + global trend-control state (gcWin/gcSmooth).
   Plain global script — shares page scope with the other oxydex-*.js files,
   exactly as in the original single-script monolith. No behavior change.

   WHY EVERY FUNCTION HERE CARRIES A biome-ignore: this file is the one OxyDex
   source the shell loads as a CLASSIC script (`<script src>`), ahead of the five
   ES modules that consume it (`<script type="module">`). Its top-level functions
   are therefore page globals, and their callers live in the sibling FILES. Biome
   lints one file at a time and has no option to declare a file a script rather
   than a module, so every global here reads as unused to it. The suppression
   names the caller, which keeps the rule at `error` for this file: a helper that
   genuinely loses its last caller, or a new dead local, still reds the gate.
   Three did lose their last caller and are gone (`getBaseline` and
   `computeBaselineArr`, both superseded by `computeCeilingBaselineArr`, and the
   form-field setter `sv`, whose only caller was the legacy `upToDOM`
   that this change removes).
   Load order: oxydex-util → oxydex-profile → oxydex-dsp → oxydex-render → oxydex-app.
   ════════════════════════════════════════════════════════════════════════ */

// ── csvSafe: prevent Excel formula injection in CSV exports ──
function csvSafe(v) {
  if (v === null || v === undefined) return '';
  var s = String(v);
  // Prefix a formula start with a tab, also behind blanks and in the full-width forms a sheet accepts
  if (/^(?:\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|[\t\r])/.test(s)) s = '\t' + s;
  // Wrap in quotes if it holds a comma, a line end or a quote
  if (/[,\n\r"]/.test(s)) {
    s = '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}
// ── csvNum: §∅ — an absent NUMBER is an EMPTY FIELD, never the text "null" ──
/* A CSV cell has no `null`, so absence is the empty field — the convention `exportCSV` already used for
   `Motion (%)` and `Post-Dip HR Response` while three quarters of its fields concatenated the value
   raw. Raw concatenation printed the literal text `null` for every honestly-absent metric, which reads
   as data to a spreadsheet and to anyone who opens one.
   ⚠️ NOT `csvSafe`, deliberately: that function exists to defuse Excel formula injection and prefixes
   anything starting with `-` with a TAB, so a legitimately negative metric would arrive as "\t-3.2".
   This one is for numbers: absent ⇒ '', otherwise the number unchanged. A real 0 is a number and
   prints as 0 — only an unmeasured value is blank. */
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-app.js calls it (the CSV export path)
function csvNum(v) {
  return v == null || typeof v !== 'number' || !isFinite(v) ? '' : v;
}
// ── csvCell / csvLine: every cell of the summary CSV passes here (Tern #29172) ──
/* A number of an imported export can arrive as text, and any text can arrive where a number stood. So the
   guard reads the VALUE: absent ⇒ empty, a plain number ⇒ unchanged (a negative one keeps its sign and
   gets no tab), other text ⇒ `csvSafe`.
   `csvLine` takes an array of cells, or one 'Label,value' string. The label is text of this program and
   holds no comma, so the FIRST comma ends it and everything behind it is ONE value. */
function csvCell(v) {
  if (v == null || (typeof v === 'number' && !isFinite(v))) return '';
  var s = String(v);
  if (/^(?:null|undefined|NaN|-?Infinity)$/.test(s)) return '';
  return /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s) ? s : csvSafe(s);
}
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-app.js calls it (the CSV export path)
function csvLine(entry) {
  if (Array.isArray(entry)) return entry.map(csvCell).join(',');
  var at = entry.indexOf(',');
  return at < 0 ? entry : entry.slice(0, at + 1) + csvCell(entry.slice(at + 1));
}
// ── sanitizeFname: strip HTML-dangerous chars from filenames ──
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-render.js calls it
function sanitizeFname(s) {
  if (!s) return '';
  return String(s).replace(/[<>&"'`]/g, function (c) {
    return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c];
  });
}

// ── lineChart cache — avoid rebuilding identical SVGs on re-render ──
var _lineChartCache = {};

// ── Global trend controls state (View Window + Smoothing) ──
var _gcWin = 999; // trend/list view window in nights (999 = All)
var _gcSmooth = 0; // moving-average radius for trend charts (0 = off)
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-render.js calls it
function smoothVals(arr, k) {
  if (!k || k < 1 || !arr || arr.length < 3) return arr;
  return arr.map(function (_v, i) {
    var sum = 0,
      cnt = 0;
    for (var j = Math.max(0, i - k); j <= Math.min(arr.length - 1, i + k); j++) {
      var v = arr[j];
      if (v != null && isFinite(v)) {
        sum += v;
        cnt++;
      }
    }
    return cnt ? +(sum / cnt).toFixed(4) : arr[i];
  });
}
// ── getBaseline: shared baseline computation (replaces 11x duplication) ──
// safeEl: safe getElementById wrapper injected by audit fix
// Escape any file-derived / user-controlled string before it enters innerHTML.
// (Filenames and CSV cell values can contain markup; a crafted shared export
// must never be able to execute script in the page that holds your health data.)
// Delegates to THE canonical suite escaper (dex-escape.js, loaded first in the
// OxyDex shell) — one implementation, no per-app copy (SECURITY-REMEDIATION F1/F3).
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-app.js, oxydex-dsp.js, oxydex-fusion.js, oxydex-render.js and OxyDex.src.html call it
function escHTML(s) {
  return escapeHTML(s);
}
function safeEl(id) {
  return document.getElementById(id);
}
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-app.js, oxydex-dsp.js and oxydex-render.js call it
function setIfPresent(id, prop, val) {
  var el = safeEl(id);
  if (el) el[prop] = val;
}
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-app.js, oxydex-dsp.js and oxydex-render.js call it
function safeStyle(id, prop, val) {
  var el = safeEl(id);
  if (el) el.style[prop] = val;
}
// gv/sv: null-safe value getter/setter for form inputs (guards all profile field access)
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-profile.js reads every profile field through it
function gv(id) {
  var el = document.getElementById(id);
  return el ? el.value : '';
}

// ── computeBaselineArr: O(n) sliding-window baseline precomputation ──────────
// Returns an array bl[] where bl[i] = mean(spo2[max(0,i-WIN)..i-1]).
// Replaces the O(n²) pattern: getBaseline(spo2.slice(0,i), WIN) inside loops.
// Usage: var blArr = computeBaselineArr(spo2, WIN); … var bl = blArr[i];

// ── computeCeilingBaselineArr: O(n) trailing high-percentile "ceiling" baseline ──
// Returns bl[] where bl[i] = pct-th percentile of spo2[max(0,i-WIN)..i-1] (the recent
// resting/stable SpO2). Unlike the trailing MEAN (computeBaselineArr), brief dips sit in
// the lower tail and barely move a high percentile, so the ceiling is NOT dragged down by
// closely-spaced desaturations. This is the AASM-style reference level a 4% desaturation
// is defined against, and it removes the trailing-mean self-suppression that made ODI
// under-count proportionally to OSA severity (severe OSA dips drag a mean baseline below
// `baseline−4%`, hiding later events of equal depth). See OXYDEX-ODI-CEILING-FIX-BRIEF.md.
//
// Implementation: incremental 101-bin histogram over integer SpO2 0..100, slid one sample
// per index (add spo2[i-1], drop spo2[i-WIN-1]); the percentile is read by walking the
// histogram low→high to the first value whose cumulative count reaches the target rank.
// Integer SpO2 makes the histogram exact; the per-index walk is over a fixed 101 bins → O(n).
// Window semantics mirror the retired computeBaselineArr (same coverage). The fallback does NOT:
// an index with no measured sample in its trailing window reports `null`, not 95 (§∅, see below).
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-dsp.js calls it (the ODI ceiling baseline)
function computeCeilingBaselineArr(spo2, WIN, pct) {
  WIN = WIN || 300;
  pct = pct == null ? 90 : pct; // p90 = the stable resting ceiling (default, brief §2a)
  var n = spo2.length;
  var bl = new Array(n);
  var NB = 101; // bins 0..100 (% SpO2, integer)
  var hist = new Int32Array(NB);
  var cnt = 0,
    nul = 0,
    underfilled = 0,
    refused = 0,
    i,
    b;
  /* B2 (Tern batch 56) — A STATED FILL AFTER A GAP. A FULL-LENGTH window that holds an absent sample
     and fewer than 60 measured ones is a window the gap emptied: its p90 comes only from the signal
     that returned, so a plateau at the gap end sets the ceiling and a dip is judged against a reference
     the night never held. Such an index has NO ceiling, and `underfilled` counts it so the span is
     named rather than silent. 60 is this file's own support floor for a published statistic over this
     column (`ODI_MIN_MEASURED`). A window shorter than WIN is a night's start, not a gap's aftermath,
     and a dropout that leaves 60 or more samples keeps its ceiling, so neither changes. */
  var MIN_FILL = 60;
  /* §∅ SPN-1 — A SAMPLE THE HISTOGRAM CANNOT HOLD IS ABSENT, NEVER A BIN. `Math.round` of a
     non-finite sample is NaN, so `hist[NaN]++` wrote nothing while `cnt++` still counted the sample as
     support: the percentile rank then came from a denominator the window never held. A sample below 0
     or above 100 was CLAMPED onto a legal bin, so this path manufactured support at 0 % or 100 % out of
     a reading the sensor cannot produce. The node holds the clinical range (`OX_SPO2_MIN` and
     `OX_SPO2_MAX` are module-local in oxydex-dsp.js, and the rows path nulls such a sample before any
     consumer); this module holds its own histogram domain. A refused sample counts as absent, and
     `refused` travels so the span is a number rather than a silence. */
  function binOf(v) {
    if (typeof v !== 'number' || !isFinite(v)) return -1;
    var b0 = Math.round(v);
    return b0 < 0 || b0 > 100 ? -1 : b0;
  }
  for (i = 0; i < n; i++) {
    if (i > 0) {
      // §∅: absences (null) are NOT measured 0 — they stay out of the histogram,
      // otherwise a dropout drags the p90 ceiling toward 0 and manufactures events.
      var prev = spo2[i - 1];
      var pb = prev == null ? -1 : binOf(prev);
      if (pb >= 0) {
        hist[pb]++;
        cnt++;
      } else {
        nul++;
        if (prev != null) refused++;
      }
    }
    /* The DROP arm mirrors the ADD arm sample for sample. A guard on one arm alone makes `cnt` drift
       by one per refused sample, and the rank then walks off the data. */
    if (i > WIN) {
      var old = spo2[i - WIN - 1];
      var ob = old == null ? -1 : binOf(old);
      if (ob >= 0) {
        hist[ob]--;
        cnt--;
      } else nul--;
    }
    if (cnt > 0 && nul > 0 && i > WIN && cnt < MIN_FILL) {
      bl[i] = null;
      underfilled++;
    } else if (cnt > 0) {
      var target = Math.ceil((pct / 100) * cnt);
      if (target < 1) target = 1;
      var acc = 0,
        v = 100;
      for (b = 0; b < NB; b++) {
        acc += hist[b];
        if (acc >= target) {
          v = b;
          break;
        }
      }
      bl[i] = v;
    } else {
      /* §∅ N1-12 · NOTHING WAS MEASURED IN THIS WINDOW, SO THERE IS NO CEILING — null, never 95.
         `cnt === 0` holds at index 0, which has no history at all, and at every index whose whole
         trailing WIN is absent. The old 95 was an in-range number no sample supported, and it is
         the reference a desaturation is scored against: measured on this module's own sources,
         a 900-sample series whose first 500 samples are absent reported a ceiling of 95 at all 500
         indices whose window held nothing, and
         `detectDesatEvents` published an event there with `baseline: 95, depth: 7` out of a window
         holding no sample. `minSec: 10` hid it from ODI-4, but `computeODI1` and `dip3Count` both
         call the primitive with `minSec: 0`, so the fabricated reference reached two published
         counts. A consumer reads null and refuses the index (oxydex-dsp.js `detectDesatEvents`). */
      bl[i] = null;
    }
  }
  /** @type {any} */ (bl).underfilled = underfilled;
  /** @type {any} */ (bl).refused = refused;
  return bl;
}

/* OX-6 S1 — the falls that the self-gate left out of an ODI, named beside the rate that lacks them.
   Empty when the gate left none out. The gate only assumes that such a fall is not real, so the words
   give the rule and no verdict. A night stored without the reasons names the signal check alone. */
// biome-ignore lint/correctness/noUnusedVariables: a page global — oxydex-app.js, oxydex-fusion.js, oxydex-render.js and OxyDex.src.html call it
function oxyFallsLeftOut(odi) {
  var k = odi ? odi.artifactExcluded : null;
  if (k == null || !isFinite(k) || k <= 0) return [];
  var one = function (c, why) {
    return c > 0 ? [c + (c === 1 ? ' fall' : ' falls') + ' left out: ' + why] : [];
  };
  var fast = odi.artifactFastFall;
  if (fast == null || !isFinite(fast)) return one(k, 'the signal check did not pass');
  return one(fast, 'faster than 1.5 % per second').concat(one(k - fast, 'weak or lost pulse signal'));
}

/* THE ONE GATE OF AN ADULT CLASS (#29280). Below 18 the page shows the number and no class, so each helper that
   writes a grade sends it through here. `none` is what the helper writes for "no class". */
function _oxyAdult(cls, none) {
  return typeof window !== 'undefined' && typeof window.upClassOk === 'function' && !window.upClassOk() ? none || '' : cls;
}
/* The one ODI-4 band of the hero, the sidebar badge and the phone header: under 5, 5 to 15, and 15
   events an hour or more. An absent index has no band. */
function _oxyOdiBand(rate) {
  return rate == null ? null : rate < 5 ? 'good' : rate < 15 ? 'warn' : 'bad';
}
/* The band of an ODI that the falls left out cannot make worse. `null` when the rate reads "good" and the
   rate with those falls does not, or when a stored night does not say what that rate is. */
function _oxyOdiShownBand(odi) {
  var rate = odi && typeof odi.rate === 'number' && isFinite(odi.rate) ? odi.rate : null;
  var band = _oxyOdiBand(rate);
  if (band !== 'good' || !(odi.artifactExcluded > 0)) return band;
  return typeof odi.rateUngated === 'number' && _oxyOdiBand(odi.rateUngated) === 'good' ? band : null;
}
