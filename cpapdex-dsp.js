/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   CPAPDex · DSP / METRICS  (cpapdex-dsp.js)   — SCAFFOLD / STARTING POINT
   ────────────────────────────────────────────────────────────────────────
   Consumes decoded EDF records from cpapdex-edf.js and produces per-session +
   per-night therapy metrics. Ports the compute specs from
   codegen/manifests/cpapdex.manifest.json onto FLOATING-tMs time (CLAUDE.md
   THE CLOCK CONTRACT) — NOT the Unix-seconds the codegen assumed.

   What this scaffold does:
     • prepare(raw)        — maskOn = pressure>0, precompute filtered arrays
     • computeMetrics(s)   — the 14 manifest metrics, real math (no stubs except
                             compliancePct which is longitudinal by definition)
     • buildSession(files) — merge one timestamp-prefix file-set → one session
     • buildNight(sessions)— sort by t0Ms, off-mask gaps, night anchor (§2:
                             ONE night, N sessions, gaps — not N nights)
     • fmt* display helpers — getUTC* only (viewer-timezone-independent)
     • parseTimestamp      — LOCAL mirror (Clock Contract): filename prefix /
                             14-digit fallback; EDF header clock comes from
                             cpapdex-edf.parseEdfClock. Do NOT extract a shared util.

   What it deliberately leaves to the next coder (see CPAPDEX-BUILD-BRIEF.md):
     • flow-derived breath detection (§3), CSL periodic-breathing %, EPR delta,
       CPAP/APAP mode detection, ventilation stability
     • the SA2 oximeter self-gate (§4.4) — gate desats before ODI
     • cpapdex-fusion.js events/export, cpapdex-registry.js + render cohesion
   Load AFTER cpapdex-edf.js.   Self-test: run by the gated suite via CpapDsp.selfTest()
   (a top-level `export` below makes this an ES module, so `node cpapdex-dsp.js` no longer parses).
   Exposes: window.CpapDsp  +  ESM `export { CpapDsp, CPAPDex }` (dual-mode)
   ════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  /* §∅ AN ABSENT STAMP IS NOT 1970. Every sort below keyed on an or-zero stamp, so a session
     with no parsed stamp took the FIRST place and read as the oldest one the user owns. A record with no
     finite stamp now sorts AFTER every dated one and keeps its insertion order; a measured stamp of 0 is
     still a stamp. `desc` flips the order of the DATED records only — absence stays last either way,
     because a list that reads newest-first still does not know when an unstamped session happened.
     The helper stays LOCAL and pure: tests/dex-tests.js slices it out of this source and runs it, and a
     shared spine module would move `manifestHash` on all nine app bundles for a ten-line comparator.
     Twin of `_byStamp` in ecgdex-app.js and the five sibling sites of #5574. */
  function _cdByStamp(key, desc) {
    return function (a, b) {
      const x = a ? a[key] : undefined,
        y = b ? b[key] : undefined;
      const fx = typeof x === 'number' && isFinite(x),
        fy = typeof y === 'number' && isFinite(y);
      if (fx && fy) return desc ? y - x : x - y;
      if (fx) return -1;
      if (fy) return 1;
      return 0;
    };
  }

  // Side-effect load only — the reader is reached via CpapEdf/`set.*`, never through this
  // binding, so it is underscore-prefixed to say "intentionally unused" (Biome lint floor).
  var _EDF = typeof require !== 'undefined' ? /** @type {any} */ (require)('./cpapdex-edf.js') : root && root.CpapEdf;

  /* ── DISPLAY — always getUTC* (tMs is floating)  (Clock Contract §5) ───────── */
  function _p2(n) {
    return (n < 10 ? '0' : '') + n;
  }
  /* ∅ AN ABSENT ANCHOR IS NOT 1970. A night's anchor is nullable BY DESIGN — `buildLongitudinal`
     writes `t0Ms: s.length ? s[0].t0Ms : null` with "an anchor is never fabricated" beside it, and
     `new Date(null)` is a VALID date: epoch 0, which these formatters published as `1970-01-01` and
     `00:00` on a user-facing header. Two call sites already guarded (cpapdex-render.js:1392,
     cpapdex-app.js:254) and six did not, so one node showed one absence two ways. The guard belongs
     in the formatter, where every consumer inherits it. `\u2014` is the em dash the guarded call
     sites already print, so the surfaces agree. `ms == null` first: `isFinite(null)` is TRUE. */
  var NO_TIME = '\u2014';
  function _noT(ms) {
    return ms == null || typeof ms !== 'number' || !isFinite(ms);
  }
  function fmtClock(ms) {
    if (_noT(ms)) return NO_TIME;
    var d = new Date(ms);
    return _p2(d.getUTCHours()) + ':' + _p2(d.getUTCMinutes());
  }
  function fmtDate(ms) {
    if (_noT(ms)) return NO_TIME;
    var d = new Date(ms);
    return d.getUTCFullYear() + '-' + _p2(d.getUTCMonth() + 1) + '-' + _p2(d.getUTCDate());
  }
  function fmtDateTime(ms) {
    if (_noT(ms)) return NO_TIME;
    return fmtDate(ms) + ' ' + fmtClock(ms);
  }

  /* ── LOCAL parseTimestamp (Clock Contract §2/§3) — mirror, do not share ─────
   CPAPDex's primary clock is the EDF header (cpapdex-edf.parseEdfClock). This
   local mirror covers the filename anchors — file-set prefix "YYYYMMDD_HHMMSS_"
   and the 14-digit "YYYYMMDDHHMMSS" — AND an ISO-8601 stamp, with or without a
   zone (∅ Tern batch 214 O1: the header said "the filename anchors only", and
   the ISO arm below has read a dated stamp since the mirror was written).
   Returns { tMs, offsetMin } | null. NEVER new Date()/now() on a miss. ─────── */
  // Clock Contract §2.7 (DEEP-AUDIT-II §12.3) — Date.UTC SILENTLY ROLLS out-of-range components onto a
  // plausible WRONG instant. The old `Mo<=12 && D<=31 && H<=23…` guard caught month 13 and hour 25 but
  // LEAKED calendar-invalid days (Feb 30 → Mar 2, Apr 31 → May 1). `_ckMk` builds tMs ONLY if the date
  // round-trips (rejects Feb 30 / Apr 31…) and the time is 0–23 : 0–59 : 0–59 . 0–999; the ONE legitimate
  // overflow is ISO-8601 `24:00:00` (end-of-day) → next-day 00:00 (do not add a bare `h>23` guard).
  // Returns a number, or null. Mirrors clock.js `_ckMk` (CPAPDex is a deliberate node-local Clock variant).
  /* ∅ Tern batch 214 (265 S1) — minutes EAST of UTC from an ISO zone field, mirroring
     `clock.js:_ckZoneMin`. Contract §1 grants `offsetMin` only when the INPUT stated a zone, so an
     absent zone stays `null` here and never becomes a 0 that reads as UTC. */
  function _ckZoneMin(z) {
    var zs = z.replace(':', '');
    var sign = zs[0] === '-' ? -1 : 1;
    return sign * (parseInt(zs.slice(1, 3), 10) * 60 + parseInt(zs.slice(3, 5), 10));
  }
  function _ckMk(y, mo0, d, h, mi, se, ms) {
    se = se || 0;
    ms = ms || 0;
    var day0 = Date.UTC(y, mo0, d),
      dd = new Date(day0);
    if (dd.getUTCFullYear() !== y || dd.getUTCMonth() !== mo0 || dd.getUTCDate() !== d) return null; // date rolled ⇒ invalid
    if (h === 24 && mi === 0 && se === 0 && ms === 0) return day0 + 86400000; // ISO end-of-day → next 00:00:00
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || se < 0 || se > 59 || ms < 0 || ms > 999) return null;
    return Date.UTC(y, mo0, d, h, mi, se, ms);
  }
  function parseTimestamp(raw) {
    var s = String(raw == null ? '' : raw).trim();
    // ISO / "YYYY-MM-DD[ T]HH:MM[:SS[.mmm]]" — capture fractional seconds (Clock Contract §2 step 3).
    // No zone ⇒ components verbatim → Date.UTC (floating), offsetMin null.
    /* BOUND THIS ARM TOO (Clock Contract §2 step 4 — the same rule the compact arm below states for
       its 14-digit run). Unbounded, the optional tail stopped wherever it had a legal match and left
       the rest of a longer run on the floor: `2026-06-12T22:301` read 22:30 and dropped the `1`, and
       `…T22:30:451` read 22:30 and dropped `:451`. §2.7 cannot see either — every component of the
       window it took is legal. `(?![\d:.])` forbids a continuation of the time field in EVERY
       backtracked shape, and `\d*` absorbs sub-millisecond digits so a 6-digit fraction still parses
       to its first three. A malformed stamp now returns null: ABSENT, never a plausible wrong clock. */
    /* ∅ Tern batch 214 (265 S1) — THE ZONE WAS DROPPED. The arm read a `+02:00` stamp and answered
       `offsetMin: null`, which states "the input carried no zone" about an input that carried one, so
       the consumer could no longer compute `utcMs = tMs − offsetMin*60000`. Contract §2 step 2 keeps
       `tMs` at the components AS WRITTEN and reports the zone beside it; the floating wall clock is
       the canonical unit either way, so no tMs moves. The zone group is optional, so an unzoned stamp
       keeps the step-3 answer. */
    var iso = /(?:^|\D)(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(Z|[+-]\d{2}:?\d{2})?(?![\d:.])/.exec(s);
    if (iso) {
      var _ti = _ckMk(+iso[1], +iso[2] - 1, +iso[3], +iso[4], +iso[5], +(iso[6] || 0), iso[7] ? +(iso[7] + '00').slice(0, 3) : 0);
      if (_ti != null) return { tMs: _ti, offsetMin: iso[8] ? (iso[8] === 'Z' ? 0 : _ckZoneMin(iso[8])) : null };
    }
    /* BOUND THE DIGIT RUN (Clock Contract §2 step 4; the same rule clock.js states at its
       `fileStamp`). An unbounded arm takes a 14-digit WINDOW out of a longer run, and §2.7
       cannot see it: every component of the window is legal. Measured here —
       `9920260612_222830_BRP.edf`, `202606122228301234` and `20260612_2228301` all read
       2026-06-12 22:28:30. The run must START the string or follow a non-digit, and must END
       the run. `(?:^|\D)` captures nothing, so the group indices are unchanged, and every
       name an SD card or a capture host writes still parses. */
    var m = /(?:^|\D)(\d{4})(\d{2})(\d{2})[_\-]?(\d{2})(\d{2})(\d{2})(?!\d)/.exec(s); // YYYYMMDD(_)HHMMSS
    if (m) {
      var _tf = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      if (_tf != null) return { tMs: _tf, offsetMin: null }; // floating, EDF has no zone
    }
    return null;
  }

  /* ════════════════════════════════════════════════════════════════════════
   STATS KERNEL (ported from dex-analysis-gen.js, pure)
   ════════════════════════════════════════════════════════════════════════ */
  function _finite(a) {
    var o = [];
    for (var i = 0; i < a.length; i++) {
      var v = a[i];
      if (v != null && isFinite(v)) o.push(v);
    }
    return o;
  }
  function _mean(a) {
    var f = _finite(a);
    if (!f.length) return NaN;
    var s = 0;
    for (var i = 0; i < f.length; i++) s += f[i];
    return s / f.length;
  }
  function _sd(a) {
    var f = _finite(a);
    if (f.length < 2) return NaN;
    var m = _mean(f),
      s = 0;
    for (var i = 0; i < f.length; i++) s += (f[i] - m) * (f[i] - m);
    return Math.sqrt(s / (f.length - 1));
  }
  /* ∅ ONE BODY FOR THE WEIGHTED RATE MEAN AND ITS DISPERSION (Tern batch 180, 219 T1). Each datum
     is `{ v, w }`: a rate and the exposure it was measured over. The caller filters the absent
     weights out and hands over their sum, so neither body decides what an absent weight means. */
  function _wmean(d, wSum) {
    var s = 0;
    for (var i = 0; i < d.length; i++) s += d[i].v * d[i].w;
    return s / wSum;
  }
  /* The frequency-weight dispersion, with the same n-1 correction `_sd` applies: the effective
     count is the weighed night count, so one night still answers NaN and the caller refuses. */
  function _wsd(d, wSum, m) {
    if (d.length < 2) return NaN;
    var s = 0;
    for (var i = 0; i < d.length; i++) s += d[i].w * (d[i].v - m) * (d[i].v - m);
    return Math.sqrt((s / wSum) * (d.length / (d.length - 1)));
  }
  function _cov(a) {
    var m = _mean(a);
    return m === 0 || isNaN(m) ? NaN : (_sd(a) / Math.abs(m)) * 100;
  }
  /* ∅ ONE BODY FOR A POOLED REFUSAL TOKEN (Tern batch 161 F1). A night reports the set of session
     tokens it met: one token when every refusing session gave the same one, `mixed-absences` when
     they gave several, and `unstated` when a session refused and named nothing. The usage road and
     the leak road read this one function, so neither keeps a second spelling of the rule. */
  function _cpTokenPick(tokens) {
    var t = tokens || [];
    return t.length === 1 ? t[0] : t.length > 1 ? 'mixed-absences' : 'unstated';
  }
  function _p(a, q) {
    var f = _finite(a).sort(function (x, y) {
      return x - y;
    });
    if (!f.length) return NaN;
    var idx = (q / 100) * (f.length - 1);
    var lo = Math.floor(idx),
      hi = Math.ceil(idx);
    if (lo === hi) return f[lo];
    return f[lo] + (f[hi] - f[lo]) * (idx - lo);
  }
  function _iqr(a) {
    return _p(a, 75) - _p(a, 25);
  }
  function _countWhere(a, pred) {
    var c = 0;
    for (var i = 0; i < a.length; i++) if (pred(a[i])) c++;
    return c;
  }
  /* The largest value of a list of any length. `Math.max.apply` gives each value to the call as an
     argument, and a long lane goes over the limit of the engine and throws. */
  function _cpMaxOf(a) {
    var m = -Infinity;
    for (var i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
    return m;
  }
  function _filterBy(a, mask) {
    var o = [];
    for (var i = 0; i < a.length; i++) if (mask[i]) o.push(a[i]);
    return o;
  }
  /* ∅ A MASK IS A TIME WINDOW, NOT AN INDEX SET (Tern batch 118 L1). The mask is built from the
     PRESSURE lane, and `_filterBy` pairs it to another lane by raw index. EDF gives every signal its
     own samples per record, so a leak lane at a different cadence read the wrong span of its own
     recording: a session whose mask-on half leaked 4.8 L/min published `medianLeak 0` and the
     perfect `sqi 1`, because the indices the pressure mask marked fell in the lane's mask-off half.
     This pairs the two lanes by TIME: lane sample j sits at j / laneFs seconds, which is mask sample
     floor(j * maskFs / laneFs). Equal lengths need no rate and keep the exact index pairing. Without
     both rates and without equal lengths no pairing holds, and the caller gets the refusal rather
     than a wrong span. */
  function _maskByTime(lane, laneFs, mask, maskFs, why) {
    if (!lane || !mask) return { values: [], reason: null };
    var o = [],
      i;
    if (lane.length === mask.length) {
      for (i = 0; i < lane.length; i++) if (mask[i]) o.push(lane[i]);
      return { values: o, reason: null };
    }
    var ok = laneFs > 0 && isFinite(laneFs) && maskFs > 0 && isFinite(maskFs);
    if (!ok) return { values: [], reason: why || 'leak-cadence-unpaired' };
    for (i = 0; i < lane.length; i++) {
      var mi = Math.floor((i * maskFs) / laneFs);
      if (mi < mask.length && mask[mi]) o.push(lane[i]);
    }
    return { values: o, reason: null };
  }
  /* ∅ #23217 finding 1, ruling #23229 text 1 — WHERE THE LARGE LEAK WAS. `largeLeakPct` is a share,
     and the event writer stamped it at the session start, so every consumer that compares stamps
     read a leak at the start of therapy. This finds each run of mask-on leak cells above
     CP_LARGE_LEAK_LPM, with the pairing `_maskByTime` uses. A cell with no finite value ends a run,
     and so does a mask-off cell. A cell is timed by the lane's OWN cadence; a lane that states none
     gives no runs under a named reason, never runs timed by the mask's rate.
     `placed` is the answer of `_laneParts`: a time gap in the file ends a run too, and each part is
     timed from its own record onset. Without it the lane is one part that starts at 0. */
  var CP_LARGE_LEAK_LPM = 24;
  function _leakRuns(lane, laneFs, mask, maskFs, placed) {
    if (!lane || !lane.length || !mask) return { runs: null, reason: 'no-leak-lane' };
    var same = lane.length === mask.length;
    if (!(laneFs > 0 && isFinite(laneFs))) return { runs: null, reason: 'leak-cadence-unstated' };
    if (!same && !(maskFs > 0 && isFinite(maskFs))) return { runs: null, reason: 'leak-cadence-unpaired' };
    if (placed && placed.reason) return { runs: null, reason: placed.reason };
    var parts = placed ? placed.parts : [{ at: 0, sec: 0 }];
    var runs = [],
      p = 0,
      start = -1;
    var close = function (end) {
      if (start < 0) return;
      runs.push({ onsetSec: +(parts[p].sec + (start - parts[p].at) / laneFs).toFixed(3), durSec: +((end - start) / laneFs).toFixed(3) });
      start = -1;
    };
    for (var i = 0; i <= lane.length; i++) {
      if (p + 1 < parts.length && i === parts[p + 1].at) {
        close(i);
        p++;
      }
      var mi = same ? i : Math.floor((i * maskFs) / laneFs);
      var on = i < lane.length && mi < mask.length && !!mask[mi] && isFinite(lane[i]) && lane[i] > CP_LARGE_LEAK_LPM;
      if (!on) close(i);
      else if (start < 0) start = i;
    }
    return { runs: runs, reason: null };
  }
  /* The parts of one lane of `rec` with no time gap inside → `{ parts: [{ at, sec }], reason }`. `at`
     is the first cell of the part and `sec` its time after the header stamp. An `EDF+D` file lets
     time pass between two records, so the cell index is not a time there: each record states its own
     onset. Onsets that are absent, that go back or that do not agree with the cell count place
     nothing, and the caller gets the reason. A step of less than half a cell is not a gap. */
  function _laneParts(rec, fs, nCells) {
    if (!rec || rec.continuity !== 'D') return { parts: [{ at: 0, sec: 0 }], reason: null };
    var refused = { parts: [], reason: 'record-time-unreadable' };
    var on = rec.recordOnsets,
      per = fs * rec.recDurSec;
    if (!Array.isArray(on) || !on.length || !(per > 0) || !on.every(Number.isFinite) || Math.round(per * on.length) !== nCells) return refused;
    var parts = [{ at: 0, sec: on[0] }];
    for (var r = 1; r < on.length; r++) {
      var step = on[r] - on[r - 1] - rec.recDurSec;
      if (step < -0.5 / fs) return refused;
      if (step > 0.5 / fs) parts.push({ at: Math.round(r * per), sec: on[r] });
    }
    return { parts: parts, reason: null };
  }
  /* Do the parts of two lanes stand at the same times, to half a cell of the first lane? A lane that
     `_laneParts` could not place has no part, so it agrees with none. */
  function _samePlaces(a, aFs, b, bFs) {
    if (a.reason || a.parts.length !== b.parts.length) return false;
    return a.parts.every(function (q, i) {
      var w = b.parts[i];
      return !(Math.abs(q.sec - w.sec) > 0.5 / aFs) && !(Math.abs(q.at / aFs - w.at / bFs) > 0.5 / aFs);
    });
  }
  /* F8 — block-mean decimation of a high-rate channel down to `targetFs`. Used to stand the BRP
     `Press.40ms` lane (25 Hz) in for a missing PLD `Press` (0.5 Hz): the fallback must arrive at
     the PLD cadence, because nightMetrics CONCATENATES `pressureMaskOn` across sessions and a
     25 Hz session would out-vote a 0.5 Hz one 50:1 in every pooled percentile. Shape-identical
     output (`{ fs, data }`) so every downstream site is rate-agnostic. */
  function _decimateMean(ch, targetFs) {
    /* ∅ A DECIMATION WITHOUT THE SOURCE RATE IS A FABRICATED RATE. `ch.fs || targetFs` assumed the
       source was already at the target cadence, so `block` fell to 1 and the output CLAIMED
       `fs: targetFs` over samples that were never decimated: a 25 Hz BRP `Press.40ms` lane with an
       unreadable record duration became a 0.5 Hz lane, and `usageHours` counted each 40 ms sample as
       2 s — 10 s of mask-on read as 0.139 h (50×). Measured. The honest answer is a refusal: a block
       factor needs a numerator. */
    var srcFs = ch && ch.fs;
    if (!(srcFs > 0) || !isFinite(srcFs)) return null;
    var block = Math.max(1, Math.round(srcFs / targetFs));
    var n = Math.floor(ch.data.length / block);
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var acc = 0;
      for (var k = 0; k < block; k++) acc += ch.data[i * block + k];
      out[i] = acc / block;
    }
    return { fs: srcFs / block, data: out };
  }

  /* ── CPAP-vs-APAP mode (CPAP-REAL-CORPUS §F2) ─────────────────────────────────────────────
   The OLD rule was `mode = _iqr(pressureMaskOn) > 1.0 ? 'APAP' : 'CPAP'`, and on ~180 real
   nights it was NOISE: the label flipped 57 times and 27% of nights sat within ±0.2 cmH₂O of
   the cut — the threshold landed INSIDE the distribution, not outside it. It read as a device
   setting and was not one.

   WHY it failed (the confound the synthetic fixtures could never show): the raw IQR of the
   delivered-pressure samples is dominated by **EPR**, not by auto-titration. EPR drops pressure
   on every EXPIRATION by 1–3 cmH₂O — and PLD samples at 0.5 Hz, fast enough to catch those dips
   (see the `epapCh` note: with EPR on, delivered pressure swings every breath even on a FIXED
   machine). So a fixed-pressure CPAP with EPR=3 shows a raw IQR > 1.0 and is labelled "APAP".
   The old cut was measuring the EPR setting.

   The FIX separates the two by TIMESCALE, which is what actually distinguishes them:
     · EPR modulates within a BREATH   (~4 s)
     · auto-titration drifts over MINUTES
   So take a per-window P90 of mask-on pressure (P90 ≈ the inspiratory / set pressure — it steps
   OVER the expiratory dips rather than averaging through them), then the IQR across windows. A
   fixed machine's envelope is flat however aggressive its EPR; an APAP's tracks its titration.

   And it now REFUSES to guess. Between the two thresholds the answer is `null`, not a coin-flip
   — per §F2, "do not surface a per-night mode label without a stability guard". A null mode is a
   visible "don't know"; a wrong label is an invented device setting.                          */
  var MODE_WIN_SEC = 300; // 5 min — long vs a breath, short vs a titration ramp
  var MODE_MIN_WINDOWS = 4; // < 20 min of mask-on time: no defensible call
  var MODE_CPAP_MAX = 0.5; // envelope IQR ≤ this ⇒ fixed pressure
  var MODE_APAP_MIN = 1.0; // envelope IQR ≥ this ⇒ auto-titrating
  // strictly between ⇒ null (indeterminate — never guessed)
  // ⚠️ NOT YET CALIBRATED AGAINST THE FULL CORPUS. These thresholds are set from physiology (a fixed
  // machine's minute-scale envelope is FLAT — IQR ≈ 0 — while an auto-titrating one wanders by
  // cmH₂O), and the fixtures agree: the two real nights score 1.2 and 2.2, the synthetic EDF 1.08,
  // a fixed machine ~0. But the ~180-night corpus that diagnosed §F2 is not in this repo, so the
  // exact cut points have NOT been fitted to it. The dead-band is what makes that safe: a night the
  // thresholds cannot separate returns `null`, not a coin-flip label — the failure mode is "we don't
  // know", never a wrong device setting. Calibrating these two numbers on the real corpus (and
  // reporting how many nights land indeterminate) is the follow-up.

  /* Minutes-scale pressure envelope: per-window P90, which is immune to EPR's expiratory dips. */
  function pressureEnvelope(pressureMaskOn, fs) {
    /* ∅ A WINDOW COUNTED IN SAMPLES IS NOT A MINUTE WINDOW WITHOUT A RATE. `(fs || 0.5)` made 150
       samples into 5 min at a guessed cadence, so `classifyMode` pooled P90s over windows of the wrong
       length and still reported `nWindows` as if the scale were measured. No rate ⇒ no window ⇒ the
       mode call answers its existing `null` ("don't know") instead of a device setting. */
    if (!(fs > 0) || !isFinite(fs)) return [];
    var n = Math.max(1, Math.round(fs * MODE_WIN_SEC));
    var out = [];
    for (var i = 0; i + n <= pressureMaskOn.length; i += n) out.push(_p(pressureMaskOn.slice(i, i + n), 90));
    return out;
  }

  // The device setting is ONE fact about a machine, not N facts about N nights, so the call is made
  // over a WINDOW OF NIGHTS. 7 is the smallest window that was flip-free on the real corpus (0 flips
  // over 182 nights, vs 7 flips for the same statistic judged per-night).
  var MODE_MIN_NIGHTS = 7;

  /**
   * classifyModeLongitudinal(nights) → { mode, envIqr, nights } — the ONLY honest home for the
   * CPAP-vs-APAP call (CPAP-REAL-CORPUS-FOLLOWUPS §1). Takes the MEDIAN of the per-night
   * `pressureEnvIqr` (each of which is itself an EPR-immune, minutes-scale envelope spread) and
   * applies the same dead-band — refusing to guess in the middle rather than coin-flipping.
   *
   * ⚠️ THE THRESHOLDS REMAIN UNVALIDATED, and the corpus is why — not for want of trying. Driving all
   * 182 real nights through it showed the `pressureEnvIqr` distribution is **UNIMODAL** (one hump,
   * median 1.33, continuous 0.11–3.83): there is **no valley** for a cut point to sit in, because the
   * corpus contains **no fixed-CPAP nights at all** — it is one machine in one mode. A boundary
   * between two classes cannot be fitted to data containing only one of them, so any CPAP/APAP cut is
   * currently **unfalsifiable**. What IS measured is that the call is now STABLE (0 flips) and that it
   * no longer reads EPR. Treat the label as a stable inference from the pressure envelope, NOT as a
   * device readout — and if a fixed-CPAP corpus ever appears, fit the cut to the valley between them.
   */
  function classifyModeLongitudinal(nights) {
    var q = (nights || [])
      .map(function (n) {
        return n && n.metrics ? n.metrics.pressureEnvIqr : null;
      })
      .filter(function (v) {
        return v != null && isFinite(v);
      });
    if (q.length < MODE_MIN_NIGHTS) return { mode: null, envIqr: null, nights: q.length };
    var med = _p(q, 50);
    if (!isFinite(med)) return { mode: null, envIqr: null, nights: q.length };
    return {
      mode: med <= MODE_CPAP_MAX ? 'CPAP' : med >= MODE_APAP_MIN ? 'APAP' : null,
      envIqr: +med.toFixed(2),
      nights: q.length
    };
  }

  /* → { mode: 'CPAP'|'APAP'|null, envIqr, nWindows }. null mode = not enough evidence.
   PER-SESSION estimate — the raw input the longitudinal call pools. NOT a device-setting claim on
   its own (see classifyModeLongitudinal + the retirement note in nightMetrics). */
  function classifyMode(pressureMaskOn, fs) {
    var env = pressureEnvelope(pressureMaskOn || [], fs);
    if (env.length < MODE_MIN_WINDOWS) return { mode: null, envIqr: null, nWindows: env.length };
    var q = _iqr(env);
    if (!isFinite(q)) return { mode: null, envIqr: null, nWindows: env.length };
    return {
      mode: q <= MODE_CPAP_MAX ? 'CPAP' : q >= MODE_APAP_MIN ? 'APAP' : null,
      envIqr: +q.toFixed(2),
      nWindows: env.length
    };
  }
  /* Leak CV is only meaningful when there IS appreciable leak. A well-sealed mask
   sits at ~0 L/min unintentional leak, where SD/mean blows up (÷ near-zero) into
   a nonsense % — so below LEAK_CV_FLOOR (mean L/min) we report null, not 6000%.
   (Generic _cov is left untouched — minVentStability et al. have healthy means.) */
  var LEAK_CV_FLOOR = 2;
  function _leakCV(a) {
    var m = _mean(a);
    if (isNaN(m) || m < LEAK_CV_FLOOR) return null;
    var c = _cov(a);
    return isNaN(c) ? null : +c.toFixed(1);
  }

  /* ════════════════════════════════════════════════════════════════════════
   prepare(raw) — raw = { t0Ms, fs, pressure:Float32Array, leak:Float32Array,
                          events:[{type,timeSec,durSec}], mode? }
   Builds maskOn (pressure>0) + filtered arrays. Mirrors the codegen prepare,
   but on floating tMs and tolerant of missing leak.
   ════════════════════════════════════════════════════════════════════════ */
  function prepare(raw) {
    /* ∅ THE `!raw` ARMS BELOW WERE UNREACHABLE FOR A NULLISH ARGUMENT. `raw.pressure` on the next
       line threw a TypeError for `null`/`undefined`, so only a falsy NON-object (the pinned
       `prepare(0)`) ever reached the legacy shape this function documents. A nullish argument now
       takes the SAME arm as every other absent one — one function, one answer for one absence.
       The sibling `buildSessionFromEdf(null)` refuses with null; this one keeps its pinned shape,
       because callers read `.pressureMaskOn` off it. Every `raw.*` read below is guarded. */
    var n = raw && raw.pressure ? raw.pressure.length : 0;
    /* ∅ `Infinity > 0` IS NOT A MASK THAT CAME ON (Tern batch 172 F1). A header whose declared
       physical maximum scales the lane out of range fills it with `Infinity`, and every cell passed
       this criterion. `_p` then dropped all of them and answered `NaN`, so the three pressure fields
       published a number-typed absence from behind a length guard that read the lane as measured.
       Mask-on now needs a FINITE sample above zero. The cells this criterion drops are counted, so
       the reason below names the LANE and never blames the mask. */
    var maskOn = new Uint8Array(n);
    var nPressNonFinite = 0;
    for (var i = 0; i < n; i++) {
      var pCell = raw.pressure[i];
      if (isFinite(pCell)) {
        if (pCell > 0) maskOn[i] = 1;
      } else nPressNonFinite++;
    }
    /* ∅ AN ABSENT LEAK LANE IS NOT A SEALED MASK. This line read `raw.leak || new Float32Array(n)`,
       so a session with no leak channel carried one ZERO per sample into `leakMaskOn`, and
       `computeMetrics` then published `medianLeak: 0`, `p95Leak: 0` and `largeLeakPct: 0` with
       `leakReason: null` beside them — the panel of a perfectly sealed mask over a lane the device
       never reported. `0` is a legal leak sample, so no consumer could tell the two apart. The EDF
       sibling `buildSessionFromEdf` keeps `leak` null and answers `leakReason: 'no-leak-lane'`, so
       one node published two readings of one absence. The lane's PRESENCE now travels out of band
       in `leak`, exactly as the sibling carries it. */
    var leak = (raw && raw.leak) || null;
    /* ∅ A SAMPLE COUNT IS NOT A DURATION WITHOUT A RATE. `raw.fs || 1` treated every raw sample as one
       second, so a 0.5 Hz hour of 1800 samples published `usageHours: 0.5` (half the therapy time) and
       `fs: 1` — an in-band cadence that no consumer can question. A present `raw` with no rate now
       publishes null and names it; a caller that passes nothing at all keeps the pinned legacy shape. */
    var hasRate = !!(raw && raw.fs > 0 && isFinite(raw.fs));
    /* ∅ A MASK-ON COUNT OVER AN ABSENT PRESSURE LANE IS NOT ZERO THERAPY TIME. The denominator above
       was guarded; the NUMERATOR was not. `_countWhere(raw.pressure || [], …)` counts 0 over an absent
       lane, so a rate-carrying `raw` with no pressure channel published `usageHours: 0.000` beside
       `usageReason: null` — a legal therapy-time reading of a lane the device never reported. `0` is a
       legal mask-on count (a lane that never rose IS zero therapy time), so no consumer could tell the
       two apart. The EDF sibling `buildSessionFromEdf` refuses the same absence with null and names it,
       over the same criterion: ONE SAMPLE is what a mask-on count needs (`hasPressureSample`, :1374).
       The arm order names the upstream fact first, exactly as the sibling's does (:1388) — an absent
       LANE, then a lane with no sample in it, then an absent RATE. A caller that passes nothing at all
       keeps the pinned legacy shape. */
    var hasPressureLane = !!(raw && raw.pressure);
    /* ∅ Tern batch 172 F1 — a lane of cells with no number in it measured no therapy time. The
       count is the criterion, as the EDF sibling's `nFinitePress` is (:1506), and the token is the
       sibling's own so one node keeps one spelling of this absence. */
    var laneNoFinite = hasPressureLane && n > 0 && nPressNonFinite === n;
    var hasPressureSample = hasPressureLane && n > 0 && !laneNoFinite;
    var usageReason = !raw ? null : !hasPressureLane ? 'no-pressure-channel' : n === 0 ? 'empty-pressure-lane' : laneNoFinite ? 'pressure-lane-no-finite-sample' : !hasRate ? 'no-sample-rate' : null;
    // ∅ L1 — one declared rate covers both lanes here, so equal lengths pair and a mismatch does not.
    var leakPair = _maskByTime(leak, raw && raw.fs, maskOn, raw && raw.fs);
    return {
      t0Ms: raw ? raw.t0Ms : null,
      fs: hasRate ? raw.fs : raw ? null : 1,
      mode: (raw && raw.mode) || null,
      pressure: (raw && raw.pressure) || new Float32Array(0),
      leak: leak,
      events: (raw && raw.events) || [],
      maskOn: maskOn,
      pressureMaskOn: _filterBy((raw && raw.pressure) || [], maskOn),
      leakMaskOn: leakPair.values,
      leakPairReason: leakPair.reason,
      /* ∅ CLH-1 F1 — this road samples every lane at ONE rate (`_maskByTime` pairs the leak
         cells against the mask at `raw.fs` two lines up), so the leak lane's cadence is that rate
         and `computeMetrics` can time its mask-on cells. A `raw` that states no rate states none
         for this lane either, and the metric refuses by name rather than counting cells as
         seconds. */
      leakFs: hasRate ? raw.fs : null,
      usageHours: !raw
        ? 0
        : hasPressureSample && hasRate
          ? _countWhere(raw.pressure, function (v) {
              return isFinite(v) && v > 0;
            }) /
            (raw.fs * 3600)
          : null,
      usageReason: usageReason,
      // ∅ Tern batch 172 F1 — out of band, so the reader below names the lane and not the mask.
      pressureNonFiniteCells: nPressNonFinite
    };
  }

  /* event rate over a denominator (events/hr) */
  function _eventRate(events, types, denomHours) {
    /* ∅ AN EVENT RATE OVER NO THERAPY HOUR WAS NEVER MEASURED. `NaN` is a number-typed
       sentinel: it passes a `!= null` guard, it survives arithmetic, and `JSON.stringify` writes it
       as `null`, so the absence became visible only at the export boundary and never inside the
       node. The EDF sibling `buildSessionFromEdf` answers `null` for the same case, so one node
       published two spellings of one absence. Row
       `2026-11-15-cpapdex-computemetrics-nan-panel-on-empty-lanes`. */
    if (!(denomHours > 0)) return null;
    var set = {};
    types.forEach(function (t) {
      set[t] = 1;
    });
    var c = 0;
    for (var i = 0; i < events.length; i++) if (set[events[i].type]) c++;
    return c / denomHours;
  }

  /* ════════════════════════════════════════════════════════════════════════
   computeMetrics(session) → { id: value } for the 14 manifest metrics.
   Source of truth for labels/ranges/tiers/evidence = the manifest + (to build)
   cpapdex-registry.js. This returns raw numbers only.
   ════════════════════════════════════════════════════════════════════════ */
  function computeMetrics(d) {
    var uh = d.usageHours,
      fs = d.fs;
    /* ∅ AN EMPTY MASK-ON LANE IS NOT A MEASUREMENT. `_p` answers `NaN` over an empty array and
       `_iqr` subtracts two of them, and this path published that `NaN` as the metric while the EDF
       sibling answered `null` for the same session. Each lane now refuses, and the two reason
       fields below name the cause so a consumer reports the absence instead of inferring it from a
       field of nulls. Row `2026-11-15-cpapdex-computemetrics-nan-panel-on-empty-lanes`. */
    var fsOk = !!(fs > 0) && isFinite(fs);
    var nPress = d.pressure ? d.pressure.length : 0;
    var nMaskOn = d.pressureMaskOn ? d.pressureMaskOn.length : 0;
    var nLeakOn = d.leakMaskOn ? d.leakMaskOn.length : 0;
    var onset = -1;
    for (var i = 0; i < nPress; i++)
      if (d.pressure[i] > 0) {
        onset = i;
        break;
      }
    var num = function (v) {
      return v != null && isFinite(v) ? v : null;
    };
    /* ∅ Tern batch 214 (256 F1) — THE INDEX READS THE EVENTS THE MASK WAS ON FOR. The denominator
       on this road has been mask-on hours since the rate landed, and the numerator stayed every
       event the device scored, so an event the mask was off for raised a rate over a window it sat
       outside. The EDF sibling `buildSessionFromEdf` has partitioned on the mask-on runs since
       Tern batch 191 S3, so one node answered one question two ways. The partition body, the two
       counts below are the sibling's, so the two roads keep one spelling of the rule.

       An event outside the runs stays in `events` and `nEvents`: it is an observation, and it
       leaves only the denominator it does not belong to. A set that lies ENTIRELY outside the runs
       keeps its index of 0, because the minutes on the mask had a scorer and it found no event there
       (board #26395, which replaces batch 191 S3). The counts beside it carry the events that the
       index does not hold, split into AHI events and RERA. The keys are unconditional, unlike the
       reason keys below them, because a consumer that moves between the two roads must read one
       shape. */
    var maskOnSpans = _cpMaskOnSpans(d.maskOn, fs, d.t0Ms);
    var evePart = _cpEventsInSpans(d.events, maskOnSpans, d.t0Ms, fs);
    var eventsOnMask = evePart.known ? evePart.inside : d.events;
    var offSplit = _cpOffMaskSplit(evePart);
    return {
      // ── Usage & Adherence ──
      usageHours: uh,
      compliancePct: null, // longitudinal (≥4h nights / 30d) — needs night history; computed in buildLongitudinal()
      /* ∅ A SAMPLE INDEX IS NOT A LATENCY WITHOUT A RATE. This line divided by `null * 60` whenever
         the lane carried no rate, so an onset at sample 0 published `NaN` and a later onset published
         `Infinity` — both number-typed, both beside `maskOnLatencyReason: null`, and
         `JSON.stringify` writes each one as a bare `null` at the export boundary. A consumer read an
         absence with no cause named, and a `!= null` guard let the sentinel through. The rate now
         joins the two absences the reason already carried, under the token `prepare` gives the same
         cause. */
      maskOnLatency: onset === -1 || !fsOk ? null : onset / (fs * 60),
      /* The three absences are DIFFERENT FACTS and the node says which: an absent pressure lane is
         unknown, a lane that never rose is a session where therapy never started, and a lane with no
         rate carries no time axis. None of the three is a latency, so none publishes a number. */
      maskOnLatencyReason: onset === -1 ? (nPress ? 'therapy-never-started' : 'no-pressure-lane') : fsOk ? null : 'no-sample-rate',
      // ── Pressure Profile ──
      medianPressure: num(_p(d.pressureMaskOn, 50)),
      p95Pressure: num(_p(d.pressureMaskOn, 95)),
      /* ∅ A SPREAD NEEDS TWO SAMPLES (Tern batch 118 L2). `_iqr` subtracts two percentiles of one
         sample and answers exactly 0, so a single mask-on sample published a measured zero spread.
         The three sites that publish this metric now refuse below two samples and name it. */
      pressureRange: d.pressureMaskOn.length > 1 ? num(_iqr(d.pressureMaskOn)) : null,
      ...(d.pressureMaskOn.length > 1
        ? {}
        : {
            pressureRangeReason: d.pressureMaskOn.length ? 'too-few-pressure-samples' : d.pressureNonFiniteCells ? 'pressure-lane-no-finite-sample' : 'no-mask-on-pressure-sample'
          }),
      // ── Residual Events ──
      residualAHI: _eventRate(eventsOnMask, ['OA', 'CA', 'H', 'UA'], uh),
      centralIndex: _eventRate(eventsOnMask, ['CA'], uh),
      obstructiveIndex: _eventRate(eventsOnMask, ['OA'], uh),
      hypopneaIndex: _eventRate(eventsOnMask, ['H'], uh),
      /* ∅ 256 F1 — the two counts the partition dropped, in the sibling's spelling. Both read
         `null` when the runs are unknown, because 0 outside an unknown set of runs is not "none". */
      nEventsOffMaskOn: evePart.known ? evePart.outside.length : null,
      nAhiOffMaskOn: offSplit.ahi,
      nReraOffMaskOn: offSplit.rera,
      nEventsUnplaced: evePart.known ? evePart.unplaced.length : null,
      /* ∅ 256 F1 — the reason beside the four nulls above. This road carries no lane-presence
         fact, so it cannot claim `no-eve-lane`; the one absence it can state is the unmeasured
         denominator. */
      residualAHIReason: !(uh > 0) ? 'no-usage-hours' : null,
      // ── Leak Dynamics ──
      medianLeak: num(_p(d.leakMaskOn, 50)),
      p95Leak: num(_p(d.leakMaskOn, 95)),
      largeLeakPct: nLeakOn
        ? (_countWhere(d.leakMaskOn, function (v) {
            return v > 24;
          }) /
            nLeakOn) *
          100
        : null,
      /* ∅ CLH-1 F1 — the span behind the share on the detail road too. A caller states the leak
         lane's cadence as `d.leakFs`; with no cadence the cells cannot be timed, so the hours
         refuse by name instead of borrowing `d.fs`, which times the mask and not this lane. */
      leakMaskOnSec: nLeakOn && d.leakFs > 0 && isFinite(d.leakFs) ? +((nLeakOn * (1000 / d.leakFs)) / 1000).toFixed(3) : null,
      leakMaskOnHours: nLeakOn && d.leakFs > 0 && isFinite(d.leakFs) ? +(nLeakOn / d.leakFs / 3600).toFixed(3) : null,
      leakMaskOnHoursReason: nLeakOn && !(d.leakFs > 0 && isFinite(d.leakFs)) ? 'leak-cadence-unstated' : null,
      leakCV: _leakCV(d.leakMaskOn), // floor-guarded like the real paths (§ near-zero-leak); raw _cov blows up on a well-sealed mask
      /* One condition empties the pressure percentiles and the event denominator together, and a
         second empties the leak lane. Named here, they leave the node with the nulls they explain. */
      /* ∅ Tern batch 172 F1 — a lane of cells with no number in it is not a mask that stayed
         off. The lane fact comes first, because the mask cannot be read through a lane that
         measured nothing. */
      maskOnReason: nMaskOn ? null : d.pressureNonFiniteCells ? 'pressure-lane-no-finite-sample' : 'no-mask-on-pressure-sample',
      /* ∅ `prepare` already decided WHY the therapy time is absent, and this road published the null
         without it. The key is conditional, so a measured session adds no field and every golden
         holds; a caller that hands over a hand-built `d` carries no token and reads none. */
      ...(d.usageReason ? { usageReason: d.usageReason } : {}),
      /* An absent LANE and a lane whose mask never came on are different facts, and the sibling
         names both. A mask-on sample proves a lane, so a caller that hands this function a
         hand-built `leakMaskOn` without the channel still reads the mask reason. */
      /* ∅ (Tern batch 111 A3) — a lane the caller hands over EMPTY takes its own token, so the
         mask is not blamed for the lane. A caller with no array-like lane keeps the mask reason. */
      leakReason: nLeakOn ? null : d.leak == null ? 'no-leak-lane' : d.leak.length === 0 ? 'leak-lane-empty' : d.leakPairReason || 'no-mask-on-leak-sample'
    };
  }

  /* sqi from leak quality (§4.3): high large-leak fraction corrupts AHI → lowers sqi */
  function leakSqi(metrics) {
    var ll = metrics.largeLeakPct;
    /* ∅ AN UNASSESSABLE MASK SEAL IS NOT A PERFECT ONE. `largeLeakPct` is null when there is no
       leak channel or the mask was never on (all three producers give null; the `isNaN` guard
       stays for a hand-built caller that still passes NaN), and returning 1 for that case published the BEST
       POSSIBLE quality for a session whose quality was never measured — the one direction that
       suppresses the warning this index exists to raise. A measured zero-leak session still
       returns 1, which is the clean case the selftest pins; only the UNMEASURED one is now null. */
    if (ll == null || isNaN(ll)) return null;
    return Math.max(0, Math.min(1, 1 - ll / 100));
  }

  /* CF-2 — the seal score of a NIGHT. Each assessed session counts by its mask-on leak samples, as
     `largeLeakPct` of the night does. A plain mean gave a 12-minute session the weight of a 7-hour
     one. A night with one assessed session keeps the score of that session. A session without the
     sample count cannot be weighted, so the night then takes the plain mean and `weighted` is false. */
  function nightSealScore(night) {
    var got = ((night && night.sessions) || []).filter(function (s) {
      return s && s.sqi != null && isFinite(s.sqi);
    });
    var cells = got.map(function (s) {
      return s._pool && s._pool.leakMaskOn ? s._pool.leakMaskOn.length : 0;
    });
    var weighted =
      got.length > 0 &&
      cells.every(function (n) {
        return n > 0;
      });
    if (got.length < 2) return { value: got.length ? got[0].sqi : null, sessions: got.length, weighted: weighted };
    var sum = 0,
      of = 0;
    got.forEach(function (s, i) {
      var w = weighted ? cells[i] : 1;
      sum += w * s.sqi;
      of += w;
    });
    return { value: sum / of, sessions: got.length, weighted: weighted };
  }

  /* ∅ Tern batch 180 (189 A2) — ONE BODY FOR THE MASK-ON RUNS OF A SESSION. The EDF road's
     `durMin` is the WALL span of the record, so a mask-off stretch INSIDE one session sat inside a
     covered span: `offMaskGaps` models only the gaps BETWEEN sessions, and every consumer that
     read the span read that stretch as therapy. The runs below are the mask-on sample runs of the
     same `maskOn` series the metrics pool, carried as wall-clock ms so a consumer needs no rate.

     A run is CLOSED at the last mask-on sample, so a session that ends with the mask on gives a
     run that ends one sample short of its own `endMs`; that is the measurement, not a rounding
     choice. An absent anchor or an unusable rate yields `null`, never a run over a fabricated
     stamp (Clock Contract §4). */
  function _cpMaskOnSpans(maskOn, fs, t0Ms) {
    if (!maskOn || !maskOn.length || !(fs > 0) || !(typeof t0Ms === 'number' && isFinite(t0Ms))) return null;
    var out = [],
      run = -1;
    for (var i = 0; i < maskOn.length; i++) {
      if (maskOn[i]) {
        if (run === -1) run = i;
      } else if (run !== -1) {
        out.push({ a: t0Ms + (run / fs) * 1000, b: t0Ms + ((i - 1) / fs) * 1000 });
        run = -1;
      }
    }
    if (run !== -1) out.push({ a: t0Ms + (run / fs) * 1000, b: t0Ms + ((maskOn.length - 1) / fs) * 1000 });
    return out;
  }

  /* ∅ AN EVENT THE MASK WAS OFF FOR IS NOT AN EVENT PER MASK-ON HOUR (Tern batch 191 S3). The
     four event indices divide a count of EVERY scored event by the mask-on hours, so a device that
     keeps scoring after the mask comes off put those events over a denominator that excludes their
     own minutes. This partition answers three states, and each one is a different fact:

       inside   — the event's stamp falls in a mask-on run, so it belongs over `idxHours`
       outside  — it falls in no run; the count travels so the reader sees what was dropped
       unplaced — it carries no stamp this reader can place, which is neither of the two

     `known: false` says the runs themselves are unknown (no anchor, or no sample rate), and then
     this refuses to partition at all and hands back every event. A caller must read `known` before
     it treats `outside` as a measurement: 0 outside of an unknown set of runs is not "none". */
  /* ∅ Tern batch 200 (244 M2) — THE SECONDS THE MASK WAS ON FOR. One body for the clip, beside
     the event partition it mirrors: a PB span carries session-relative seconds and a mask-on run
     carries wall-clock ms, so the span is placed on the session anchor and then intersected run by
     run. `known` is false when the runs are unknown, and then no share over them is honest.
     `offSec` is the measured remainder, so a reader sees how much of the scored PB the mask was
     off for instead of inferring it from two numbers.

     A RUN MARKS SAMPLES AND THE SHARE NEEDS CELLS. `_cpMaskOnSpans` closes a run AT its last
     mask-on sample, which is the right report of where the samples are, while the denominator
     counts mask-on CELLS — each sample stands for one sample period of therapy. Clipping against
     the bare runs therefore lost one period per run: on the 0.25 Hz PLD lane that is four seconds a
     run, and a 2 h session read 98.56 % where its own denominator says 98.61. Each run is extended
     by one period here, so the clip set and the denominator describe exactly the same cells. */
  /* The end of a run in CELLS. One body for the PB clip and the event partition, so an event in the
     last cell of a run is on the mask in the numerator, as that cell is in the denominator. */
  function _cpRunEndMs(span, fs) {
    return span.b + (fs > 0 && isFinite(fs) ? 1000 / fs : 0);
  }
  /* The union of intervals in seconds, in order: a second that two marks name is one second. */
  function _cpUnion(intervals) {
    var out = /** @type {{ a: number, b: number }[]} */ ([]);
    intervals
      .slice()
      .sort(function (x, y) {
        return x.a - y.a;
      })
      .forEach(function (v) {
        var last = out[out.length - 1];
        if (last && v.a < last.b) last.b = Math.max(last.b, v.b);
        else out.push({ a: v.a, b: v.b });
      });
    return out;
  }
  /* The mask-on hours that two or more sessions hold together, each counted one time less than it was
     given. One night has each second once. Sessions that do not overlap give exactly 0. */
  function _cpSharedHours(sessions) {
    var runs = [],
      end = -Infinity,
      ms = 0;
    sessions.forEach(function (s) {
      (s.maskOnSpans || []).forEach(function (v) {
        runs.push({ a: v.a, b: v.b + (s.maskOnCellMs > 0 ? s.maskOnCellMs : 0) });
      });
    });
    runs.sort(function (x, y) {
      return x.a - y.a;
    });
    runs.forEach(function (v) {
      if (v.a < end) ms += Math.min(end, v.b) - v.a;
      if (v.b > end) end = v.b;
    });
    return ms / 3600000;
  }
  /* The events that a second session gives again: one type at one moment. The moment is the one that
     places an event on the mask (`_cpEventMs`), so an event file with no clock has twins too. Two equal
     rows in ONE session stay two, because that file wrote both. A session with no runs shares no hours
     (`_cpSharedHours`), so it shares no events. */
  function _cpRepeatedEvents(sessions) {
    var most = {},
      extra = {};
    sessions.forEach(function (s) {
      if (!s.maskOnSpans) return;
      var here = {};
      ((s._pool && s._pool.eventsOnMask) || []).forEach(function (e) {
        var at = _cpEventMs(e, s.t0Ms);
        if (at == null) return;
        var k = e.type + '|' + Math.round(at);
        here[k] = (here[k] || 0) + 1; // absence-ok: a tally, and a key not yet seen has 0
      });
      Object.keys(here).forEach(function (k) {
        var t = k.split('|')[0],
          before = most[k] || 0; // absence-ok: a tally, and no earlier session gave this event
        extra[t] = (extra[t] || 0) + Math.min(before, here[k]); // absence-ok: a tally of repeats for one type
        most[k] = Math.max(before, here[k]);
      });
    });
    return function (t) {
      return extra[t] || 0; // absence-ok: a tally, and a type with no repeat has 0
    };
  }
  /* What the off-mask counts of the sessions hold too much. The count of the night is the events that no
     index holds, so an event that another copy has on its mask leaves the count: the AHI holds it. A
     moment inside the mask time of another copy is not enough, because that copy can lack the event, and
     then no count would show it. An event that two copies have off the mask counts one time. */
  function _cpRepeatedOffMask(sessions) {
    var on = /** @type {Record<string, number>} */ ({}),
      off = /** @type {Record<string, number>} */ ({}),
      cut = { all: 0, ahi: 0, rera: 0 };
    function tally(list, t0Ms, most, sum) {
      var here = /** @type {Record<string, number>} */ ({});
      (list || []).forEach(function (e) {
        var at = _cpEventMs(e, t0Ms);
        if (at == null) return;
        var k = e.type + '|' + Math.round(at);
        here[k] = (here[k] || 0) + 1; // absence-ok: a tally, and a key not yet seen has 0
      });
      Object.keys(here).forEach(function (k) {
        most[k] = Math.max(most[k] || 0, here[k]); // absence-ok: a tally, and no earlier session gave this event
        if (sum) sum[k] = (sum[k] || 0) + here[k]; // absence-ok: a tally, and no earlier session gave this event
      });
    }
    var given = /** @type {Record<string, number>} */ ({});
    sessions.forEach(function (s) {
      if (!s.maskOnSpans || !s._pool) return;
      tally(s._pool.eventsOnMask, s.t0Ms, on, null);
      tally(s._pool.eventsOffMask, s.t0Ms, off, given);
    });
    Object.keys(given).forEach(function (k) {
      var inIndex = on[k] || 0, // absence-ok: a tally, and no session has this event on its mask
        n = given[k] - Math.max(0, off[k] - inIndex),
        type = k.split('|')[0];
      cut.all += n;
      if (type === 'RE') cut.rera += n;
      else if (type === 'OA' || type === 'CA' || type === 'H' || type === 'UA') cut.ahi += n;
    });
    return cut;
  }
  function _cpPbOnMaskSec(intervals, spans, t0Ms, fs) {
    if (!spans || !(typeof t0Ms === 'number' && isFinite(t0Ms))) return { sec: null, offSec: null, known: false };
    var iv = _cpUnion(intervals || []),
      on = 0,
      tot = 0;
    for (var i = 0; i < iv.length; i++) {
      var a = t0Ms + iv[i].a * 1000,
        b = t0Ms + iv[i].b * 1000;
      if (!(b > a)) continue;
      tot += (b - a) / 1000;
      for (var j = 0; j < spans.length; j++) {
        var lo = Math.max(a, spans[j].a),
          hi = Math.min(b, _cpRunEndMs(spans[j], fs));
        if (hi > lo) on += (hi - lo) / 1000;
      }
    }
    return { sec: +on.toFixed(3), offSec: +Math.max(0, tot - on).toFixed(3), known: true };
  }

  function _cpEventMs(e, t0Ms) {
    if (e && e.tMs != null && isFinite(e.tMs)) return e.tMs;
    return e && typeof t0Ms === 'number' && isFinite(t0Ms) && e.timeSec != null && isFinite(e.timeSec) ? t0Ms + e.timeSec * 1000 : null;
  }
  function _cpEventsInSpans(events, spans, t0Ms, fs) {
    var all = events || [];
    if (!spans) return { inside: all, outside: [], unplaced: [], known: false };
    var inside = [],
      outside = [],
      unplaced = [];
    for (var i = 0; i < all.length; i++) {
      var e = all[i],
        tMs = _cpEventMs(e, t0Ms);
      if (tMs == null) {
        unplaced.push(e);
        continue;
      }
      var hit = false;
      for (var j = 0; j < spans.length; j++) {
        if (tMs >= spans[j].a && tMs < _cpRunEndMs(spans[j], fs)) {
          hit = true;
          break;
        }
      }
      (hit ? inside : outside).push(e);
    }
    return { inside: inside, outside: outside, unplaced: unplaced, known: true };
  }

  /* The events off the mask, split: an apnea or hypopnea that the AHI does not hold, and a RERA,
     which no AHI holds. One word for both reads a RERA as a lost apnea. */
  function _cpOffMaskSplit(part) {
    if (!part || !part.known) return { ahi: null, rera: null };
    var ahi = 0,
      rera = 0;
    part.outside.forEach(function (e) {
      if (e.type === 'RE') rera++;
      else if (e.type === 'OA' || e.type === 'CA' || e.type === 'H' || e.type === 'UA') ahi++;
    });
    return { ahi: ahi, rera: rera };
  }

  /* ════════════════════════════════════════════════════════════════════════
   SESSION + NIGHT  (Clock Contract §2/§4)
   A "session" is one mask-on file-set (its own t0Ms). A "night" is N sessions
   with off-mask gaps between them — NOT N nights.
   ════════════════════════════════════════════════════════════════════════ */
  /* INTEGRATOR-COMPARATORS A1 — THE BREATHING RATE OVER THE NIGHT, as one median per clock minute of the
     session. `metrics.respRateMedian` pairs its lane to the mask by raw index; this pairs them by time,
     so a lane at another cadence still lands on its own minute. `n` is the count of finite mask-on
     samples and `of` the count that a full minute holds, so a reader sees the coverage. A minute with no
     such sample has no row (∅), and an undated session has no series. The stamps stay on the device
     clock, as every other stamp of this node. */
  var RESP_EPOCH_SEC = 60;
  /* One value per clock minute, `agg`, over the samples that `keep` accepts, under the name `key`. Both rate
     series of this node are built here, so the two cannot differ in their minutes. */
  function _minuteSeries(ch, t0Ms, keep, key, agg) {
    if (!ch || !ch.data || !(ch.fs > 0) || typeof t0Ms !== 'number' || !isFinite(t0Ms)) return [];
    var bins = [];
    ch.data.forEach(function (v, i) {
      if (!isFinite(v) || !keep(v, i)) return;
      var k = Math.floor(i / ch.fs / RESP_EPOCH_SEC);
      (bins[k] = bins[k] || []).push(v);
    });
    var out = [];
    bins.forEach(function (b, k) {
      var row = /** @type {any} */ ({ tMs: t0Ms + k * RESP_EPOCH_SEC * 1000 });
      row[key] = +agg(b).toFixed(1);
      row.n = b.length;
      row.of = Math.round(RESP_EPOCH_SEC * ch.fs);
      out.push(row);
    });
    return out;
  }
  function _respRateSeries(ch, mask, maskFs, t0Ms) {
    if (!(maskFs > 0)) return [];
    return _minuteSeries(
      ch,
      t0Ms,
      function (v, i) {
        return !!mask[Math.floor((i * maskFs) / ch.fs)];
      },
      'brpm',
      function (b) {
        return _p(b, 50);
      }
    );
  }
  /* INTEGRATOR-COMPARATORS A2 — the pulse of the oximeter on the machine, in the same minutes. A sample
     outside the pulse band of the self-gate is not a pulse: the device writes -1 with no oximeter
     (∅). The mask plays no part, because the finger probe reads with the mask off too. The stamps are
     those of the oximetry file itself. The minute states the MEAN of the rates, as OxyDex does (owner
     ruling D3): a median of rates reads about 0.24 bpm under the rate of the mean interval. */
  function _pulseSeries(ch, t0Ms) {
    return _minuteSeries(
      ch,
      t0Ms,
      function (v) {
        return v >= SELFGATE.PULSE_MIN && v <= SELFGATE.PULSE_MAX;
      },
      'bpm',
      function (b) {
        return (
          b.reduce(function (x, y) {
            return x + y;
          }, 0) / b.length
        );
      }
    );
  }

  function buildSession(prepared, meta) {
    meta = meta || {};
    var m = computeMetrics(prepared);
    /* ∅ AN ABSENT USAGE IS NOT A ZERO-MINUTE SESSION. This line read `prepared.usageHours * 60`, and
       `null * 60` is 0 — so a session whose mask-on time was never measured published `durMin: 0.0`
       and an `endMs` equal to its own `t0Ms`: a session that reads as recorded and instantaneous. The
       EDF sibling publishes `durMin: null` for the same absence (:1606), and both consumers already
       read that null — `buildNight` marks the night's span unknown (:515) and `cpapdex-app.js:335`
       falls back to `t0Ms` for an absent end. */
    var durMin = prepared.usageHours == null ? null : prepared.usageHours * 60;
    return {
      t0Ms: prepared.t0Ms,
      /* ∅ AN END IS A STAMP, AND IT NEEDS AN ANCHOR. `prepared.t0Ms + durMin * 60000` reads an absent
         anchor as 0, so an UNDATED session of 60 measured minutes published `endMs: 3600000` beside
         its own `t0Ms: null` — 1970-01-01 01:00, the fabricated stamp Clock Contract §4 refuses. The
         same night's `dateAnchorMs` already answered null for that session (§∅ board #8298), so the
         end was the one stamp left. `buildNight` (:537) and `cpapdex-app.js:335` read the null. */
      endMs: durMin == null || !(typeof prepared.t0Ms === 'number' && isFinite(prepared.t0Ms)) ? null : prepared.t0Ms + durMin * 60000,
      durMin: durMin == null ? null : +durMin.toFixed(1),
      mode: prepared.mode,
      fname: meta.fname || null,
      metrics: m,
      sqi: leakSqi(m),
      nEvents: prepared.events.length,
      ...(function (lr) {
        return { leakRuns: lr.runs, leakRunsReason: lr.reason };
      })(_leakRuns(prepared.leak, prepared.leakFs, prepared.maskOn, prepared.fs))
    };
  }

  /* ONE DEVICE STARTS ONE SESSION AT ONE MOMENT. Two sessions with one start are two copies of one
     recording, and a copy taken before the end is only shorter. The longest stays. A copy that holds a
     fact the longest does not have stays too, and the overlap beside it is named as before. */
  /* The lanes of a decoded set that hold at least one finite value, as `PLD:Leak`. */
  function _cpLanesHeld(set) {
    var out = [];
    ['PLD', 'BRP', 'SA2'].forEach(function (f) {
      var sigs = (set[f] && set[f].signals) || {};
      Object.keys(sigs).forEach(function (k) {
        var d = sigs[k] && sigs[k].data;
        for (var i = 0; d && i < d.length; i++)
          if (isFinite(d[i])) {
            out.push(f + ':' + k.split('.')[0]);
            return;
          }
      });
    });
    return out;
  }
  function _cpNoRepeats(sessions) {
    var has = function (x, k) {
      return !!(x._pool && x._pool[k]);
    };
    var holds = function (a, b) {
      return (
        typeof a.t0Ms === 'number' &&
        isFinite(a.t0Ms) &&
        a.t0Ms === b.t0Ms &&
        a.durMin != null &&
        b.durMin != null &&
        a.durMin >= b.durMin &&
        ['eveObserved', 'pbObserved', 'usageHours'].every(function (k) {
          return has(a, k) || !has(b, k);
        }) &&
        ((b._pool && b._pool.lanesHeld) || []).every(function (l) {
          return ((a._pool && a._pool.lanesHeld) || []).indexOf(l) >= 0;
        })
      );
    };
    return sessions.filter(function (x, i) {
      return !sessions.some(function (y, j) {
        return i !== j && holds(y, x) && (!holds(x, y) || j < i);
      });
    });
  }
  function buildNight(sessions) {
    var s = _cpNoRepeats(sessions).sort(_cdByStamp('t0Ms'));
    var nRepeated = sessions.length - s.length;
    var gaps = /** @type {any[]} */ ([]);
    for (var i = 1; i < s.length; i++) {
      // ∅ a session with no wall span has no end, so the gap after it is absent, never t0Ms − 0
      /* §∅ board #8298. An undated session makes `s[i].t0Ms - endMs` a large NEGATIVE number, so the
         gap before it needs the same refusal the absent end already gets. */
      var _st = typeof s[i].t0Ms === 'number' && isFinite(s[i].t0Ms);
      var gapMs = s[i - 1].endMs == null || !_st ? null : s[i].t0Ms - s[i - 1].endMs; // off-mask gap (monotonic; no 24h jump)
      /* ∅ Tern batch 214 (256 F3) — A NEGATIVE GAP IS NOT A GAP. Two sessions whose wall spans
         overlap published `gapMin: -14.0`, and `offMaskGaps` is read as the time the mask was off,
         so a consumer summing the list subtracted fourteen minutes of mask-off time. An overlap is
         its own fact: the gap that does not exist reads `null`, the magnitude travels in
         `overlapMin`, and the reason sits beside it, as every other refusal on this node carries
         one. The night still publishes — an overlap is a seam in the SOURCE, and refusing the whole
         night over it would throw away every session's measurement. */
      var overlapMs = gapMs == null || gapMs >= 0 ? null : -gapMs;
      gaps.push({
        afterIdx: i - 1,
        afterSession: i - 1,
        gapMin: gapMs == null || gapMs < 0 ? null : +(gapMs / 60000).toFixed(1),
        overlapMin: overlapMs == null ? null : +(overlapMs / 60000).toFixed(1),
        ...(overlapMs == null ? {} : { gapReason: 'sessions-overlap' })
      });
    }
    // night-level metrics = therapy-hour-weighted recompute over pooled mask-on time
    // ∅ one session with no duration makes the night's wall total unknown: null, never a short sum
    /* ∅ CQX-1 F2 — WHICH QUANTITY `therapyHours` SUMS IS A FACT OF THE CONSTRUCTOR, and no field
       stated it. `buildSessionFromEdf` sets `durMin` from the record envelope (:2185) and always
       attaches a `_pool`, so its nights carry a metrics block and every usage reader takes the
       pooled mask-on branch. `buildSession` sets `durMin` from `prepared.usageHours`, which is
       mask-on, and attaches no pool, so its nights carry no metrics block and every reader falls
       back to this sum. The fallback is therefore right today by CONSTRUCTION alone, and a future
       wall-span constructor that attaches no pool reopens row
       `2026-11-07-the-cpap-usage-kpi-draws-the-recording-envelope-under-the-mask-on-label` in
       silence. The basis says itself here, and the four usage readers refuse any basis that is not
       mask-on. A back-compat `{therapyHours}` stub states no basis and keeps the old reading. */
    var poolCount = 0;
    for (var bi = 0; bi < s.length; bi++) if (s[bi] && s[bi]._pool) poolCount++;
    var therapyHoursBasis = !s.length ? null : poolCount === s.length ? 'recording-envelope' : poolCount ? 'mixed' : 'mask-on';
    var spanUnknown = s.some(function (x) {
      return x.durMin == null;
    });
    var totalHours = spanUnknown
      ? null
      : s.reduce(function (a, x) {
          return a + x.durMin / 60;
        }, 0);
    /* ∅ Tern batch 214 (256 F3) — `therapyHours` SUMS the session spans, so an overlapping pair is
       counted twice and the night reads longer than the wall time it covers. The sum stays, because
       it is what every consumer of this field has always read, and the seam that makes it an
       over-count is now stated beside it with the minutes it over-counts by. The population travels
       too: a pair whose gap could not be judged is neither an overlap nor a clean seam. */
    var overlapPairs = 0,
      gapsJudged = 0,
      overlapMinTotal = 0;
    for (var g = 0; g < gaps.length; g++) {
      if (gaps[g].overlapMin != null) {
        overlapPairs++;
        gapsJudged++;
        overlapMinTotal += gaps[g].overlapMin;
      } else if (gaps[g].gapMin != null) gapsJudged++;
    }
    var night = {
      t0Ms: s.length ? s[0].t0Ms : null, // night anchor = first session
      /* §∅ board #8298. `new Date(null)` is 1970-01-01, so a night built from undated sessions reported
         `dateAnchorMs: 0` beside its own `t0Ms: null`. Clock Contract §4: an anchor is never fabricated. */
      dateAnchorMs:
        s.length && typeof s[0].t0Ms === 'number' && isFinite(s[0].t0Ms) ? Date.UTC(new Date(s[0].t0Ms).getUTCFullYear(), new Date(s[0].t0Ms).getUTCMonth(), new Date(s[0].t0Ms).getUTCDate()) : null,
      offsetMin: null,
      sessions: s,
      offMaskGaps: gaps,
      nSessions: s.length,
      therapyHours: totalHours == null ? null : +totalHours.toFixed(2),
      // ∅ CQX-1 F2 — the quantity that sum covers, so no reader has to infer it from the pools.
      therapyHoursBasis: therapyHoursBasis,
      // ∅ 256 F3 — the seam, its size and the pairs it was judged over. `null` where no pair exists.
      therapyHoursSeam: overlapPairs ? 'sessions-overlap' : null,
      sessionOverlapMin: gapsJudged ? +overlapMinTotal.toFixed(1) : null,
      sessionOverlapPairs: gaps.length ? overlapPairs : null,
      sessionGapsJudged: gaps.length ? gapsJudged : null,
      sessionGapPairs: gaps.length,
      metrics: nightMetrics(s) // pooled per-night surface (null for synthetic sessions w/o _pool)
    };
    if (nRepeated) night.repeatedSessions = nRepeated;
    return night;
  }

  /* OLS slope of values against a per-night x the caller supplies. `xs` carries the CALENDAR night of
   each value, so a run with gaps reads the value per calendar night and never the value per position
   in the list. The index axis this replaces did two things to a spaced run: 7 nights four days apart
   read 0.400 h per night over a true 0.100, and a night with no usage left the list and RENUMBERED
   the rest, which closed the gap it had left (0.126 over 0.100). Row
   `2026-11-25-cpap-usage-slope-counts-nights-by-ordinal`. `xs` stays optional and last, so a caller
   with no stamp to offer keeps the index axis. null if <2 points carry both a value and an x. */
  function _olsSlope(arr, xs) {
    var pts = [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] == null || !isFinite(arr[i])) continue;
      /* ∅ A night with no stamp carries no calendar position, so it leaves the fit rather than
       borrowing the position of its neighbour. The caller publishes the count that stayed. */
      var xi = xs ? xs[i] : pts.length;
      if (xi == null || !isFinite(xi)) continue;
      pts.push([xi, arr[i]]);
    }
    var n = pts.length;
    if (n < 2) return null;
    var sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0;
    for (var k = 0; k < n; k++) {
      sx += pts[k][0];
      sy += pts[k][1];
      sxx += pts[k][0] * pts[k][0];
      sxy += pts[k][0] * pts[k][1];
    }
    var den = n * sxx - sx * sx;
    if (Math.abs(den) < 1e-12) return null;
    return +((n * sxy - sx * sy) / den).toFixed(3);
  }

  /* CPAP-L2 — the nights of the last 30 CALENDAR nights, ending at the last loaded one. A night runs
     noon to noon, so a start at 23:50 and one at 00:10 the next evening are two nights and not three.
     A night with no stamp has no place in a window: it is left out where any night is dated, and a
     list with no dated night is returned whole with a null calendar span. */
  var COMPLIANCE_WINDOW_D = 30;
  /* ONE STAMP FROM THE FUTURE MUST NOT OWN A WINDOW THAT ENDS AT THE LAST NIGHT. A device whose clock
     was wrong wrote one night in 2036, and that night was then the whole month. This file reads no
     computer time: the app gives `nowMs` (floating), and without it nothing leaves. One day of room
     covers a device that is set to another zone. A night with no stamp makes no claim, so it stays. */
  var FUTURE_SLACK_MS = 86400000;
  function withoutFutureNights(nights, nowMs) {
    if (typeof nowMs !== 'number' || !isFinite(nowMs)) return nights;
    return nights.filter(function (n) {
      return !(n && typeof n.t0Ms === 'number' && isFinite(n.t0Ms) && n.t0Ms > nowMs + FUTURE_SLACK_MS);
    });
  }
  function complianceWindow(nights, nowMs) {
    nights = withoutFutureNights(nights, nowMs);
    var day = function (n) {
      return n ? nightKey(n.t0Ms) : null;
    };
    var lastD = null,
      firstD = null;
    nights.forEach(function (n) {
      var d = day(n);
      if (d == null) return;
      if (lastD == null || d > lastD) lastD = d;
      if (firstD == null || d < firstD) firstD = d;
    });
    if (lastD == null || firstD == null) return { nights: nights, calendarNights: null, recordedNights: null };
    var from = Math.max(firstD, lastD - COMPLIANCE_WINDOW_D + 1),
      seen = {};
    var inWin = nights.filter(function (n) {
      var d = day(n);
      if (d == null || d < from) return false;
      seen[d] = true;
      return true;
    });
    return { nights: inWin, calendarNights: lastD - from + 1, recordedNights: Object.keys(seen).length };
  }
  /* Multi-night longitudinal roll-up (OxyDex-style). Accepts an array of night
   objects (buildNight outputs) OR lightweight {therapyHours} stubs (back-compat).
   Returns:
     • compliancePct   — % of nights with ≥4 h usage (CMS-style adherence)
     • usageTrend7d     — OLS slope of usage hours over the trailing 7 nights (hr/night)
     • ahiTrend30d      — residual-AHI mean ± SD over the trailing 30 nights
     • crossNight       — ganglior.crossnight v1.0 block (CPAPCross, robust trends)
   crossNight math is CPAPCross.crossNightBlock (shared envelope shape + local
   crossNight engine) — null if that module isn't bundled (DSP stays standalone). */
  function buildLongitudinal(nights, nowMs) {
    if (!nights || !nights.length)
      return {
        compliancePct: null,
        complianceNights: 0,
        complianceReason: 'no-nights',
        nights: 0,
        usageTrend7d: null,
        usageTrend7dNights: 0,
        usageTrend7dSpanDays: null,
        usageTrend7dReason: 'no-nights',
        ahiTrend30d: null,
        crossNight: null,
        mode: null,
        modeEnvIqr: null,
        modeNights: 0
      };
    /* Every reader below takes the LAST nights or their order, so a future stamp leaves them all.
       `nights` keeps the loaded count and `futureNights` says how many of those left. */
    var nLoaded = nights.length;
    nights = withoutFutureNights(nights, nowMs);
    var nFuture = nLoaded - nights.length;
    /* §∅ — MASK-ON HOURS AND THE RECORDING ENVELOPE ARE TWO QUANTITIES, and adherence scores the
     first. `therapyHours` sums each session's `durMin`, and the full-set constructor sets `durMin`
     from the WALL span (see the "WALL duration (for off-mask gap math)" comment below). So a night
     whose mask came off for three hours scored compliant on its envelope. A real night carries its
     pooled mask-on figure in `metrics.usageHours`, which is null when any session went unmeasured,
     so such a night leaves the denominator instead of counting against adherence. A back-compat
     `{therapyHours}` stub holds no metrics block, and its only figure comes from `buildSession`,
     where `durMin = prepared.usageHours * 60` — mask-on already. Row
     `2026-11-07-the-cpap-usage-kpi-draws-the-recording-envelope-under-the-mask-on-label`. */
    var usageH = function (n) {
      if (n.metrics) return n.metrics.usageHours != null ? n.metrics.usageHours : null;
      // ∅ CQX-1 F2 — a stated basis that is not mask-on is the recording envelope, which this
      // reader must never grade, weigh or count. An absent basis is a back-compat stub.
      if (n.therapyHoursBasis && n.therapyHoursBasis !== 'mask-on') return null;
      return n.therapyHours != null ? n.therapyHours : null;
    };
    var ahiOf = function (n) {
      return n.metrics ? n.metrics.residualAHI : n.residualAHI != null ? n.residualAHI : null;
    };
    /* ∅ A NIGHT WITH NO USAGE DATUM WAS NEVER SCORED, so it leaves the DENOMINATOR
     instead of counting against adherence. `usageH` already yields nothing for such a night,
     but the old ratio still divided by every loaded night, so one unmeasured night read as
     one night below the 4 h line. Reduced coverage ANNOTATES (CLAUDE.md §∅): the percentage
     publishes the population it scored, and it refuses with its own token when it scored
     nothing. `cpapdex-cross.js compliancePct` carries the same shape. */
    /* CPAP-L2 — THE 30-DAY FIGURE READS 30 DAYS. It read every loaded night, so a good first month and
       a good last month gave one number. A night with no file is not a night of zero hours, and this
       node cannot tell it from a night nobody exported, so the ratio stays over the recorded nights
       and the calendar span travels beside it. */
    var cw = complianceWindow(nights);
    var scored = cw.nights.filter(function (n) {
      return usageH(n) != null;
    }).length;
    var qualifying = cw.nights.filter(function (n) {
      var h = usageH(n);
      return h != null && h >= 4;
    }).length;
    var compliancePct = scored ? +((qualifying / scored) * 100).toFixed(1) : null;
    // chronological ascending by floating t0Ms (null t0 keeps input order, sorted last)
    var chrono = nights
      .slice()
      .map(function (n, i) {
        return { n: n, t0: n.t0Ms, i: i };
      })
      .sort(function (a, b) {
        return /** @type {any} */ (a.t0 == null) - /** @type {any} */ (b.t0 == null) || (a.t0 || 0) - (b.t0 || 0) || a.i - b.i;
      })
      .map(function (x) {
        return x.n;
      });
    /* ∅ THE X AXIS IS `nightKey(t0Ms)`, never the position in the list and never the midnight day. A
     mask put on at 00:20 belongs to the evening before, so the midnight day moved that night by one
     and changed the slope. Two records of one night share an x, which OLS carries. A night with no
     stamp or no usage datum leaves the fit, and `usageTrend7dNights` publishes how many stayed.
     `usageTrend7dSpanDays` names the calendar span those nights cover, because a slope per night
     over 7 nights four days apart is not the claim a reader takes from "7d". */
    var win = chrono.slice(-7);
    var winUsage = win.map(usageH);
    var winDays = win.map(function (n) {
      return n ? nightKey(n.t0Ms) : null;
    });
    var fitDays = [];
    for (var wi = 0; wi < win.length; wi++) {
      if (winUsage[wi] != null && isFinite(winUsage[wi]) && winDays[wi] != null) fitDays.push(winDays[wi]);
    }
    var usageTrend7d = _olsSlope(winUsage, winDays);
    var usageTrend7dSpanDays = fitDays.length ? Math.max.apply(null, fitDays) - Math.min.apply(null, fitDays) + 1 : null;
    var usageTrend7dReason = usageTrend7d != null ? null : fitDays.length < 2 ? 'fewer-than-two-fitted-nights' : 'one-calendar-night';
    /* ∅ Tern batch 180 (219 T1) — THE MONTH'S AHI IS A RATE, SO ITS MEAN CARRIES THE EXPOSURE.
       Each night's `residualAHI` is already events per mask-on hour, and the trailing-30 block gave
       every night the weight 1. One 3-min night therefore moved the mean from 2.00 to 4.60 and the
       SD from 0.00 to 14.24: a reading the subject never lived. The weight is the mask-on hours
       themselves, so the mean below equals the pooled events over the pooled hours — the figure
       "the month's AHI" names. `nightWeight` in `cpapdex-cross.js` caps its own weight at six hours
       on purpose, because a regression slope must not let one long night carry the fit; a rate mean
       has the opposite need, and the two weights answer different questions.

       A night that states no mask-on hours carries no exposure, so it leaves the weighted mean, as
       it already leaves the adherence denominator. `usageH` above is the one reader of that figure
       on both roads, and `nAbsentWeight` publishes how many nights it could not weigh. */
    var last30 = chrono
      .slice(-30)
      .map(function (n) {
        return { v: ahiOf(n), w: usageH(n) };
      })
      .filter(function (d) {
        return d.v != null && isFinite(d.v);
      });
    var weighed = last30.filter(function (d) {
      return d.w != null && isFinite(d.w) && d.w > 0;
    });
    var wSum = 0;
    for (var wi2 = 0; wi2 < weighed.length; wi2++) wSum += weighed[wi2].w;
    var wMean = wSum > 0 ? _wmean(weighed, wSum) : null;
    var wSd = weighed.length > 1 && wSum > 0 ? _wsd(weighed, wSum, wMean) : null;
    /* ∅ A DISPERSION OVER ONE NIGHT WAS NEVER MEASURED. The SD read `0` at `n: 1`, which is the
       value a perfectly stable month earns, so a single loaded night reported ideal night-to-night
       consistency. Reduced coverage ANNOTATES (CLAUDE.md §∅): the mean and `n` still publish over
       what they cover, and the SD alone refuses with its own token. Row
       `2026-11-15-cpapdex-longitudinal-sd-zero-over-one-night`. */
    var ahiTrend30d = last30.length
      ? {
          mean: wMean == null ? null : +wMean.toFixed(2),
          /* ∅ The mean refuses when NO night of the window states its mask-on hours: an
             equal-weight mean over rates is not the month's AHI, and this file may not publish one
             number under the name of another. */
          meanReason: wMean == null ? 'no-mask-on-hours' : null,
          sd: wSd == null ? null : +wSd.toFixed(2),
          /* ∅ A DISPERSION OVER ONE WEIGHED NIGHT WAS NEVER MEASURED (the row below), and a window
             with no weight at all cannot disperse either. Each absence keeps its own token. */
          sdReason: wSd != null ? null : wSum > 0 ? 'single-night' : 'no-mask-on-hours',
          n: last30.length,
          /* The basis every consumer must print beside the mean, and the population it covers. */
          basis: wMean == null ? null : 'mask-on-hours',
          weightHours: wSum > 0 ? +wSum.toFixed(2) : null,
          nWeighed: weighed.length,
          nAbsentWeight: last30.length - weighed.length
        }
      : null;
    // CPAPCross resolution mirrors the EDF dep at the top of this file: browser global
    // FIRST (the bundled realm has no require), CommonJS fallback SECOND. Before this it
    // was browser-global ONLY, so a plain `require()` consumer got crossNight:null with no
    // error — a silently degraded longitudinal block (brief §F5). Resolved lazily, at the
    // call site, to stay clear of load-order/circularity.
    var CROSS =
      (root && root.CPAPCross) ||
      (function () {
        try {
          return typeof require !== 'undefined' ? /** @type {any} */ (require)('./cpapdex-cross.js') : null;
        } catch (_e) {
          return null;
        }
      })();
    var crossNight = CROSS && CROSS.crossNightBlock ? CROSS.crossNightBlock(chrono) : null;
    // THE device-setting call lives HERE and nowhere else (FOLLOWUPS §1). A night cannot establish a
    // setting; a run of nights can. Pooled over the chronological run, so it is the same answer no
    // matter which night you happen to be looking at — which is the whole point of a *setting*.
    var lm = classifyModeLongitudinal(chrono);
    return {
      compliancePct: compliancePct,
      complianceNights: scored,
      complianceQualifyingNights: qualifying,
      complianceCalendarNights: cw.calendarNights,
      complianceRecordedNights: cw.recordedNights,
      complianceReason: scored ? null : nFuture && !nights.length ? 'future-stamp' : 'no-usage-datum',
      nights: nLoaded,
      futureNights: nFuture,
      usageTrend7d: usageTrend7d,
      usageTrend7dNights: fitDays.length,
      usageTrend7dSpanDays: usageTrend7dSpanDays,
      usageTrend7dReason: usageTrend7dReason,
      ahiTrend30d: ahiTrend30d,
      crossNight: crossNight,
      mode: lm.mode,
      modeEnvIqr: lm.envIqr,
      modeNights: lm.nights
    };
  }

  /* ════════════════════════════════════════════════════════════════════════
   REAL-SIGNAL ADAPTER  (CPAPDEX-BUILD-BRIEF §1 output → DSP)
   ────────────────────────────────────────────────────────────────────────
   The EDF reader hands us per-file decoded records with VENDOR labels
   ("Press.40ms", "Leak.2s", "Pulse.1s", …) plus a junk "Crc16" checksum lane.
   chan(rec, base) strips the ".<rate><unit>" suffix and returns the channel
   for a canonical base name, ignoring Crc16. leakToLpm honours the header dim
   ("L/s" → ×60 L/min) — AirSense writes leak in L/s but the 24 L/min large-leak
   threshold (§3) is in L/min, so we convert before any leak metric.
   ════════════════════════════════════════════════════════════════════════ */
  function chan(rec, base) {
    if (!rec || !rec.signals) return null;
    var keys = Object.keys(rec.signals);
    for (var i = 0; i < keys.length; i++) {
      if (/crc/i.test(keys[i])) continue;
      var b = keys[i].replace(/\.[0-9].*$/, ''); // "Leak.2s"→"Leak", "Press.40ms"→"Press"
      if (b.toLowerCase() === base.toLowerCase()) return rec.signals[keys[i]];
    }
    return null;
  }
  /* ∅ A PRESSURE NO THERAPY REACHES IS A WRONG SCALE, NOT A PRESSURE. The reader scales each sample
     by the range the header declares, and a finite wrong range gives finite wrong samples: a lane of
     900 cmH2O published a median pressure. The test reads the SAMPLES and never the declared range,
     because some writers declare the range as a scale, wider than any sample, and that calibration
     is correct. 100 cmH2O is a ceiling chosen here: two times the widest range in the 25-file EDF
     corpus (0 to 50). It separates a wrong factor from a therapy pressure and it is not a clinical
     limit, so a wrong factor of two can stay under it.
     One sample past the ceiling refuses the whole lane, because one factor scaled every sample. The
     refused lane is a copy of NaN cells, the shape the reader gives an uncalibrated lane, so each
     reader below already refuses it; `refused` carries the reason. The caller's record keeps its data. */
  var _CP_PRESS_CEIL_CMH2O = 100;
  function _pressureLane(ch) {
    if (!ch || !ch.data) return ch;
    for (var i = 0; i < ch.data.length; i++) {
      if (isFinite(ch.data[i]) && Math.abs(ch.data[i]) > _CP_PRESS_CEIL_CMH2O) {
        var out = Object.assign({}, ch);
        out.data = new Float32Array(ch.data.length).fill(NaN);
        out.calibrated = false;
        out._scale = null;
        out.refused = 'pressure-out-of-range';
        return out;
      }
    }
    return ch;
  }
  /* ∅ A BLANK UNIT IS NOT L/min (Tern batch 111 A2). `ch.dim || ''` failed the `/\/s/` test for an
     ABSENT unit, so the lane fell through to the L/min arm: a 0.5 L/s lane published `medianLeak
     0.5` where the stated lane publishes `30`, `largeLeakPct 0` where it publishes `100`, and the
     fusion sentence read "leak within validity threshold — AHI is trustworthy" over a leak of 30
     L/min. The unit is the whole conversion, so an unstated or unrecognised one refuses and names
     which it was. The caller publishes that token, so the lane's own refusal never borrows the
     mask's. The reader already marks such a channel `calibrated:false`; it states no unit, and this
     guesses none. */
  var _CP_LEAK_PER_S = /^l\s*\/\s*s(ec(ond)?s?)?$/i;
  var _CP_LEAK_PER_MIN = /^l\s*\/\s*m(in(ute)?s?)?$/i;
  function leakUnitReason(ch) {
    if (!ch || !ch.data) return null; // no lane at all — the caller names that itself
    var dim = String(ch.dim == null ? '' : ch.dim).trim();
    if (!dim) return 'leak-unit-unstated';
    if (_CP_LEAK_PER_S.test(dim) || _CP_LEAK_PER_MIN.test(dim)) return null;
    return 'leak-unit-unrecognised';
  }
  /* The volume lanes, on the rule of the leak lane: the header states the unit, and an absent or an
     unknown one gives no value. A lane in mL was read as litres, so a breath of 500 mL showed 500 L. */
  var _CP_VOLUME_UNIT = {
    'tidal-volume': { l: 1, ml: 0.001 },
    'minute-vent': { 'l/min': 1, 'ml/min': 0.001 }
  };
  function volumeUnit(ch, lane) {
    if (!ch || !ch.data) return { k: 1, reason: null }; // no lane: the caller has no value to convert
    var dim = String(ch.dim == null ? '' : ch.dim)
      .replace(/\s+/g, '')
      .toLowerCase();
    if (!dim) return { k: 1, reason: lane + '-unit-unstated' };
    var k = _CP_VOLUME_UNIT[lane][dim];
    return k ? { k: k, reason: null } : { k: 1, reason: lane + '-unit-unrecognised' };
  }
  function leakToLpm(ch) {
    if (!ch || !ch.data) return null;
    if (leakUnitReason(ch)) return null;
    var k = _CP_LEAK_PER_S.test(String(ch.dim).trim()) ? 60 : 1; // L/s → L/min (dim is authoritative)
    if (k === 1) return ch.data;
    var out = new Float32Array(ch.data.length);
    for (var i = 0; i < ch.data.length; i++) out[i] = ch.data[i] * k;
    return out;
  }
  /* `_pearson` refuses below this many PAIRS. `_snPressCorr` reads the same constant, so the
     refusal and the reason beside it can never disagree. */
  var _PEARSON_MIN_N = 3;
  function _pearson(a, b) {
    var n = Math.min(a.length, b.length);
    if (n < _PEARSON_MIN_N) return NaN;
    var sa = 0,
      sb = 0;
    for (var i = 0; i < n; i++) {
      sa += a[i];
      sb += b[i];
    }
    var ma = sa / n,
      mb = sb / n,
      num = 0,
      da = 0,
      db = 0;
    for (var j = 0; j < n; j++) {
      var x = a[j] - ma,
        y = b[j] - mb;
      num += x * y;
      da += x * x;
      db += y * y;
    }
    return da > 0 && db > 0 ? num / Math.sqrt(da * db) : NaN;
  }

  /* ∅ ONE NULL CARRIED FOUR DIFFERENT FACTS, and a bare null let a reader read any of them as a
     measured zero correlation. The arms, in the order a scan meets them:
       · `no-mask-on-sample`     — a lane produced no mask-on sample, so nothing was paired.
       · `unpaired-lane-pool`    — the pooled lanes differ in length, so the pairing is unknown.
                                   This is a POOLING fault and not an absence, which is why it
                                   carries its own token (§∅ forbids a borrowed reason).
       · `too-few-paired-samples`— fewer pairs than `_PEARSON_MIN_N`, so r is not estimable.
       · `no-lane-variance`      — a lane is constant, so r is undefined and never zero.
     `pairStrict` is the pooled site's rule: a session that carried Snore and no Pressure would
     shift the pairing, so the pool refuses rather than truncate. The per-session site filters both
     lanes from one mask-on index set, so it pairs by construction and takes the shorter overlap.
     Row `2026-11-16-cpapdex-nulls-the-snore-pressure-correlation-with-no-reason`. */
  function _snPressCorr(sn, press, pairStrict) {
    var SN = sn || [],
      PR = press || [];
    if (!SN.length || !PR.length) return { r: null, reason: 'no-mask-on-sample' };
    if (pairStrict && SN.length !== PR.length) return { r: null, reason: 'unpaired-lane-pool' };
    if (Math.min(SN.length, PR.length) < _PEARSON_MIN_N) return { r: null, reason: 'too-few-paired-samples' };
    var r = _pearson(SN, PR);
    if (r == null || !isFinite(r)) return { r: null, reason: 'no-lane-variance' };
    return { r: +r.toFixed(2), reason: null };
  }

  /* ════════════════════════════════════════════════════════════════════════
   OXIMETER SELF-GATE · Part A  (mirrored from oxydex-dsp.js; here -1 is absent too)
   ────────────────────────────────────────────────────────────────────────
   A desat coincident with the oximeter's OWN perfusion/pulse-signal collapse,
   or with non-physiologic fall kinetics, is an optical/mechanical artifact —
   not blood. Decided LOCALLY on one device (no network, no headcount vote).
   Mirror — like parseTimestamp, do NOT extract a shared util; CPAPDex's SA2 is
   as displacement-prone as a finger ring and must stand alone. See
   OXIMETER-SELFGATE-AND-CONSEQUENCE-COROBORATION.md Part A. Artifact desats are
   EXCLUDED from ODI and NOT emitted as ganglior_events.
   ════════════════════════════════════════════════════════════════════════ */
  var SELFGATE = {
    WIN_SEC: 10, // ± window (s) around the desat onset at 1 Hz
    PULSE_MIN: 30,
    PULSE_MAX: 220, // physiologic pulse-rate band (bpm)
    PULSE_VALID_FLOOR: 0.5, // <50% valid pulse in the window ⇒ perfusion collapse
    FALL_RATE_MAX: 1.5, // %/s — a real systemic desat falls over tens of s
    EDGE_PULSE_DROP: 40 // bpm step at the SpO2 edge that mirrors it (occlusion)
  };
  /* SA2 writes -1 for "no oximeter", and the EDF reader writes NaN for a signal with no calibration.
     Both are absent. A measured 0, or a value above PULSE_MAX, is a reading and stays a dead pulse. */
  function _pulseMeasured(p) {
    return p != null && isFinite(p) && p >= 0;
  }
  function selfGateDesat(desat, pulseSeries, spo2Series) {
    if (!desat) return desat;
    var onset = desat.onset != null ? desat.onset : desat.startIdx;
    var nadir = desat.nadirIdx != null ? desat.nadirIdx : onset;
    var endIdx = desat.endIdx != null ? desat.endIdx : nadir;
    desat.artifact = false;
    if (onset == null) return desat;
    /* No pulse series leaves the two pulse tests with no verdict. The fall-rate test reads SpO2 only,
       so it still runs (Tern #24884). */
    if (!pulseSeries) pulseSeries = [];
    var W = SELFGATE.WIN_SEC,
      N = pulseSeries.length;
    var lo = Math.max(0, onset - W),
      hi = Math.min(N - 1, (endIdx != null ? endIdx : nadir) + W);
    // (1) perfusion: fraction of the window's MEASURED pulse rows that sit in the band
    /* ∅ (Tern #24852, the OX-3 and A2 rules of oxydex-dsp.js) — an absent pulse is not a dead pulse.
       An absent cell used to enter `tot` and fail the band test, so each true desaturation read
       `perfusion-collapse` and the lane published ODI 0. Only a row with a measured pulse counts now,
       and a row with no valid SpO2 takes no part. With no measured row there is no verdict:
       `pulseValid` is null and the perfusion test does not fire. */
    var valid = 0,
      tot = 0;
    var haveS = !!(spo2Series && spo2Series.length);
    for (var i = lo; i <= hi; i++) {
      if (haveS && !_spo2Valid(spo2Series[i])) continue;
      var p = pulseSeries[i];
      if (!_pulseMeasured(p)) continue;
      tot++;
      if (p >= SELFGATE.PULSE_MIN && p <= SELFGATE.PULSE_MAX) valid++;
    }
    var pulseValid = tot > 0 ? valid / tot : null;
    // (2) kinetics: steepest fall over two seconds, halved, on the leading edge (%/s, 1 Hz)
    /* ODI-K (2026-12-21-oxydex-kinetics-gate-below-spo2-resolution) — an oximeter writes whole
       percent. A true 1 %/s glide therefore reads a single 2 % step now and then, which the old
       one-second difference read as 2 %/s and dropped as `nonphysiologic-kinetics`. Over two
       seconds a true rate r reads at most ceil(2r), so a rate of 1.5 %/s or less reads 1.5 or
       less and passes. A clean 3 % cliff in one second also reads 1.5 and passes: that boundary
       is chosen and pinned by a named test. A 4 % cliff reads 2 and is still dropped. */
    var fallRate = null; // stays null when no pair of samples was measured: no verdict, not a rate of 0
    if (spo2Series && spo2Series.length) {
      var a = Math.max(2, onset - 3),
        b = Math.min(spo2Series.length - 1, nadir);
      for (var k = a; k <= b; k++) {
        /* A1 (Tern #11983) — a pair with an absent END has no fall. `97 - null` is 97 and read as a
           97 %/s cliff, which dropped a real desaturation. The middle sample is not read, so an
           absent middle row does not stop a fall between two present ends. */
        var s0 = spo2Series[k - 2],
          s1 = spo2Series[k];
        if (!_spo2Valid(s0) || !_spo2Valid(s1)) continue; // the device's -1 is absent too
        var d = (s0 - s1) / 2;
        fallRate = fallRate === null ? Math.max(0, d) : Math.max(fallRate, d);
      }
    } else if (desat.depth != null && desat.duration) {
      fallRate = desat.depth / Math.max(1, desat.duration);
    }
    // (3) edge collapse: pulse craters / goes invalid EXACTLY at the SpO2 edge
    var edgeCollapse = false;
    if (nadir != null && nadir < N) {
      var pBefore = pulseSeries[Math.max(0, onset - 2)];
      var pAt = pulseSeries[Math.min(N - 1, nadir)];
      var beforeOk = _pulseMeasured(pBefore) && pBefore >= SELFGATE.PULSE_MIN && pBefore <= SELFGATE.PULSE_MAX;
      // An absent pulse at the nadir is no verdict, so it is not the bad half of a collapse.
      var atBad = _pulseMeasured(pAt) && (pAt < SELFGATE.PULSE_MIN || pAt > SELFGATE.PULSE_MAX || (beforeOk && pBefore - pAt >= SELFGATE.EDGE_PULSE_DROP));
      edgeCollapse = beforeOk && atBad;
    }
    if (fallRate != null && fallRate > SELFGATE.FALL_RATE_MAX) {
      desat.artifact = true;
      desat.reason = 'nonphysiologic-kinetics';
      desat.sqi = 0.2;
    } else if ((pulseValid != null && pulseValid < SELFGATE.PULSE_VALID_FLOOR) || edgeCollapse) {
      desat.artifact = true;
      desat.reason = 'perfusion-collapse';
      desat.sqi = 0.2;
    }
    desat.fallRate = fallRate != null ? +fallRate.toFixed(3) : null;
    desat.pulseValid = pulseValid != null ? +pulseValid.toFixed(2) : null;
    return desat;
  }

  /* ════════════════════════════════════════════════════════════════════════
   SA2 OXIMETRY QC LANE  (§3 oximetry · §4.4 self-gate)
   1 Hz Pulse + SpO2. Device writes -1 (and any out-of-band value) as a "no
   oximeter connected" sentinel → treated as MISSING. If valid coverage is too
   low the lane reports { available:false } and ODI/T90/nadir are null (the real
   AirSense night ships NO oximeter — this must not crash or fabricate). Desats
   are detected with a trailing-baseline ODI-3 detector, then SELF-GATED before
   ODI: artifact desats are excluded and never emitted downstream.
   ════════════════════════════════════════════════════════════════════════ */
  var OXI = { SPO2_MIN: 50, SPO2_MAX: 100, DROP: 3, MIN_DUR: 10, BASE_WIN: 300, BASE_PCT: 0.9, MIN_FILL: 60, COVERAGE_FLOOR: 0.5 };
  function _spo2Valid(v) {
    return v != null && isFinite(v) && v >= OXI.SPO2_MIN && v <= OXI.SPO2_MAX;
  }
  /* CPAP-L1 — THE REFERENCE IS A ROBUST CEILING, NOT THE HIGHEST SAMPLE. The maximum of the trailing
     window let ONE sample above the level set the reference for the whole window, and each later
     sample at the normal level then read as a 3 % fall: 96 % with ±1 jitter and one 99 each 30 min
     published ODI 11.75 over a night where nothing fell. The trailing p90 of 300 s is the ceiling
     OxyDex already uses (`oxydex-util.js` computeCeilingBaselineArr). A dip sits in the low tail and
     a short upward blip in the top tenth, so neither moves it. Missing samples take no part.
     Returns one ceiling per index over the samples BEFORE it, `null` where the window holds too few. */
  function _spo2Ceiling(spo2) {
    var n = spo2.length,
      W = OXI.BASE_WIN,
      out = new Array(n),
      win = []; // the valid samples of the window, ascending
    function at(v) {
      var a = 0,
        b = win.length;
      while (a < b) {
        var m = (a + b) >> 1;
        if (win[m] < v) a = m + 1;
        else b = m;
      }
      return a;
    }
    for (var i = 0; i < n; i++) {
      if (i > 0 && _spo2Valid(spo2[i - 1])) win.splice(at(spo2[i - 1]), 0, spo2[i - 1]);
      if (i > W && _spo2Valid(spo2[i - W - 1])) win.splice(at(spo2[i - W - 1]), 1);
      /* After a gap the window is long and nearly empty, so it has no ceiling until it holds 60 samples: the floor
         of `computeCeilingBaselineArr`. The window at the start of the record is short and keeps its ceiling. */
      out[i] = win.length && (i <= W || win.length >= OXI.MIN_FILL) ? win[Math.ceil(OXI.BASE_PCT * win.length) - 1] : null;
    }
    return out;
  }
  /* DESAT-SIDES (row 2026-12-23-the-cpapdex-spo2-baseline-follows-a-rise-longer-than-30-s) — A
     DESATURATION HAS TWO SIDES. This is a COPY of oxydex-dsp.js `desatHasTwoSides`: CPAPDex
     carries neither oxydex-util.js nor oxydex-dsp.js. It has two changes only. A sample counts
     when `_spo2Valid` (50..100) holds, and the event field `terminal` marks a record that ended
     in the event. A shared test leg runs both copies on the same made-up nights.
     The trailing p90 ceiling stays high for minutes after a rise of SpO2,
     so the usual level after a rise of 31 s or more read as a 3 % fall: 24 events on a night with a
     rise to 99 for 31 s each 10 min. The oximeter self-gate does not see them (pulse and fall rate are
     normal). A true dip falls into its nadir and comes back out of it; such an event does not. The
     rule examines each event and keeps the baseline as it is. m = median of 5 samples, L = the lowest
     m in the event. An event counts only when
       1. fall  — the highest m from PRE_SEC before the start to the nadir is L + RISE or more, or the
                  sample directly before the start is absent (the record start, or a gap that hides
                  the fall);
       2. rise  — the highest m from the nadir to POST_SEC after the close is L + RISE or more, or the
                  record ended in the event;
       3. held  — for an event of HELD_SEC or more: the median SpO2 before the start (a window as long
                  as the event, HELD_WIN or less) or the median of the HELD_LONG_WIN before the start is
                  L + RISE or more. A window with fewer than HELD_SEC samples cannot show a held level,
                  so it removes nothing.
     Made-up nights, design board #22091 + Tern #22096: false events 753 → 37 at 3 %, 39 → 0 at 4 %,
     with no missed dip more at 3 % and 3 more at 4 %. HELD_LONG_WIN (60 min) is a chosen number with
     no source. The removed events are counted (`levelChangeCount`), never dropped unseen.
     PRE_SEC is 60 s, equal to POST_SEC (Tern #22236 D1): a true dip that falls in 60 s opens at the
     threshold with its last step held for more than 15 s, and a 15 s look back saw 1 point of fall
     there, so it removed 24 of 24 such dips. Conditions 2 and 3 still remove the rises of 31–600 s. */
  var DESAT_SIDES = { MED_W: 5, RISE: 2, PRE_SEC: 60, POST_SEC: 60, HELD_SEC: 150, HELD_WIN: 300, HELD_LONG_WIN: 3600 };
  function _sidesMedian(vals) {
    if (!vals.length) return null;
    vals.sort(function (a, b) {
      return a - b;
    });
    return vals[vals.length >> 1];
  }
  function _sidesMedAt(spo2, i) {
    var h = DESAT_SIDES.MED_W >> 1,
      a = [];
    for (var j = i - h; j <= i + h; j++) if (j >= 0 && j < spo2.length && _spo2Valid(spo2[j])) a.push(spo2[j]);
    return _sidesMedian(a);
  }
  function _sidesHeld(spo2, start, win, low) {
    var a = [];
    for (var j = Math.max(0, start - win); j < start; j++) if (_spo2Valid(spo2[j])) a.push(spo2[j]);
    if (a.length < DESAT_SIDES.HELD_SEC) return null; // cannot show a held level
    return _sidesMedian(a) - low >= DESAT_SIDES.RISE;
  }
  function desatHasTwoSides(spo2, ev) {
    var C = DESAT_SIDES,
      n = spo2.length,
      low = Infinity,
      v,
      i;
    for (i = ev.startIdx; i <= Math.min(n - 1, ev.endIdx); i++) {
      v = _sidesMedAt(spo2, i);
      if (v != null && v < low) low = v;
    }
    if (low === Infinity) return true; // nothing measured to judge: the rule removes nothing
    var dur = ev.endIdx - ev.startIdx;
    /* The sample directly before the start is absent: the record began in the event, or a gap hides
       the fall (Tern #22236 D2). No sample there can show the fall, as no sample after a record-ended
       event can show the rise. The rule removes nothing that it cannot see. It does not look back
       across the gap to the last measured sample, because a gap can hide a change of level. */
    var before = ev.startIdx > 0 ? spo2[ev.startIdx - 1] : null;
    if (_spo2Valid(before)) {
      var pre = -Infinity;
      for (i = Math.max(0, ev.startIdx - C.PRE_SEC); i <= ev.nadirIdx; i++) {
        v = _sidesMedAt(spo2, i);
        if (v != null && v > pre) pre = v;
      }
      if (pre - low < C.RISE) return false;
    }
    if (!ev.terminal) {
      /* A long event can close while SpO2 is still low (the ceiling of a long plateau falls to it).
         For an event of HELD_SEC or more the rise may come at any later time, and rule 3 below judges
         the level before it. A short event keeps the POST_SEC limit. */
      var postEnd = dur >= C.HELD_SEC ? n - 1 : Math.min(n - 1, ev.endIdx + C.POST_SEC);
      var post = -Infinity;
      for (i = ev.nadirIdx; i <= postEnd && post - low < C.RISE; i++) {
        v = _sidesMedAt(spo2, i);
        if (v != null && v > post) post = v;
      }
      if (post - low < C.RISE) return false;
    }
    if (dur < C.HELD_SEC) return true;
    var shortHeld = _sidesHeld(spo2, ev.startIdx, Math.min(dur, C.HELD_WIN), low);
    var longHeld = _sidesHeld(spo2, ev.startIdx, C.HELD_LONG_WIN, low);
    return !(shortHeld === false && longHeld === false);
  }
  function detectDesats(spo2, drop, spanSec) {
    drop = drop || OXI.DROP;
    var n = spo2.length,
      ceil = _spo2Ceiling(spo2),
      events = [];
    var inEv = false,
      evStart = 0,
      evNadir = 100,
      evNadirIdx = 0,
      evBaseline = 100,
      evMissing = 0;
    /* NADIR CLOCK RULE (2026-10-15): a nadir timestamp is ELAPSED CLOCK TIME, not sample position.
       On a gappy night, sample index i did not occur at i seconds — the H10 night of 2026-10-12
       has sample 14,676 at 16,005 s elapsed (22 min divergence from 22 genuine gaps). `spanSec` is
       the true elapsed span; without it the elapsed time is unknowable and nadirSec is null
       (missing → null, never fabricated). */
    var secPerSample = spanSec != null && n > 0 ? spanSec / n : null;
    function toSec(idx) {
      return secPerSample != null ? +(idx * secPerSample).toFixed(2) : null;
    }
    /* 🔴 `endIdx` IS A SAMPLE INDEX, so it is clamped; `duration` is a COUNT, so it is not.
       The end-of-record flush gives `end === n`, and it used to publish `endIdx: end` with
       `end === n` — one past the last sample. Measured on main 2026-10-11 with a desat running to the
       end of a 230-sample series: `endIdx: 230`, `spo2[230]` is `undefined`, and `undefined - 1` is
       `NaN`. A mid-series event is unaffected because its `end` is the re-rise sample, a real index —
       which is precisely what made the asymmetry invisible: the common path always looked right.
       ⚠️ CLAMPING ALONE WOULD DESTROY INFORMATION, which is why `terminal` ships with it. After the
       clamp, an event that ran past the end and an event that genuinely ended on the last sample both
       read `endIdx === n - 1`, and nothing distinguishes "no resaturation was observed" from "it
       resaturated at the last sample". `terminal` is that distinction, and it is the same field
       OxyDex's twin publishes for the same reason (`oxydex-dsp.js:3523`).
       `duration` keeps the UNCLAMPED span (`end - evStart`, less the absent seconds): the event really did last that many samples,
       and shortening it by one to match a clamped index would corrupt a correct number to tidy a
       different field. CPAPDex has no recovery-slope term, so unlike OxyDex there is nothing here that
       measures a dip against itself. */
    function eventTo(end) {
      /** @type {any} */
      var ev = {
        startIdx: evStart,
        onset: evStart,
        nadirIdx: evNadirIdx,
        endIdx: Math.min(n - 1, end),
        terminal: end >= n,
        depth: +(evBaseline - evNadir).toFixed(1),
        duration: end - evStart - evMissing,
        nadir: evNadir,
        startSec: toSec(evStart),
        nadirSec: toSec(evNadirIdx),
        endSec: toSec(Math.min(n - 1, end))
      };
      if (evMissing > 0) ev.missingSec = evMissing; // the seconds with no reading, not in `duration`
      return ev;
    }
    // ∅ an absent sample, or one with no ceiling, is neither low nor a recovery
    function seen(k) {
      return k >= 0 && k < n && _spo2Valid(spo2[k]) && ceil[k] != null;
    }
    /* THE EVENT CLOSES ON THE LEVEL, NOT ON ONE SAMPLE (Tern #29119 E1, #29288). This is a COPY of
       `walkLevels` in oxydex-dsp.js, where the six rules and their sources stand. CPAPDex does not carry
       that file. The suite gives both the same nights and compares each event. Two rules were wrong here:
       the first sample above `ceiling - drop` ended the event, so one second at 93 inside a fall to 90
       made two events; and one absent sample ended it too.
       `heldUntil` (OXY-L3) keeps the length of an event that fills half of the ceiling window. */
    function heldUntil(from) {
      if (from - evStart < OXI.BASE_WIN / 2) return -1;
      var gap = 0;
      for (var j = from; j < n; j++) {
        if (!seen(j)) {
          if (++gap > OXI.BASE_WIN) return -1;
          continue;
        }
        gap = 0;
        if (spo2[j] > evBaseline - drop) return j;
        if (spo2[j] <= ceil[j] - drop) return -1;
      }
      return -1;
    }
    var LEVEL_BACK = 1,
      LEVEL_RISE = 3,
      LEVEL_PAUSE = 10;
    /* The stretches of rule 6 in evStart..end, as [start, end) pairs. */
    function lowStretches(end) {
      var all = [],
        cur = null,
        run = 0,
        pause = 0;
      for (var k = evStart; k < Math.min(end, n); k++) {
        if (!seen(k)) continue;
        if (_sidesMedAt(spo2, k) > ceil[k] - drop) {
          run = 0;
          pause++;
          continue;
        }
        if (!cur || pause >= LEVEL_PAUSE) all.push((cur = { from: k, last: k, best: 0 }));
        pause = 0;
        cur.last = k;
        if (++run > cur.best) cur.best = run;
      }
      var isLow = function (k) {
        return seen(k) && spo2[k] <= ceil[k] - drop;
      };
      return all
        .map(function (c, at) {
          var from = c.from,
            to = c.last + 1;
          if (at === 0) from = evStart;
          else {
            while (from < c.last && !isLow(from)) from++;
            while (isLow(from - 1)) from--;
          }
          if (at === all.length - 1) to = end;
          else while (to < end && (!seen(to) || isLow(to))) to++;
          return { from: from, to: to, best: c.best };
        })
        .filter(function (c) {
          return c.best >= OXI.MIN_DUR;
        });
    }
    /* `out` holds the stretches that set no lowest point. */
    function scan(from, to, out) {
      evStart = from;
      evBaseline = ceil[from];
      evMissing = 0;
      evNadir = Infinity;
      var inside = function (c) {
        return k >= c.from && k < c.to;
      };
      for (var k = from; k < to; k++) {
        if (!seen(k)) evMissing++;
        else if (spo2[k] < evNadir && !(out && out.some(inside))) {
          evNadir = spo2[k];
          evNadirIdx = k;
        }
      }
    }
    function scoreEvent(end) {
      var parts = lowStretches(end);
      if (!parts.length) return;
      var to = parts[parts.length - 1].to,
        each = null;
      /* The self-gate judges each stretch, and `eventOf` gives the event of those that pass. One stretch is
         the whole event and carries nothing. */
      if (parts.length > 1)
        each = {
          list: parts.map(function (c) {
            scan(c.from, c.to);
            return { startIdx: c.from, nadirIdx: evNadirIdx, endIdx: Math.min(n - 1, c.to) };
          }),
          eventOf: function (passes) {
            var yes = parts.filter(function (_c, i) {
                return passes[i];
              }),
              no = parts.filter(function (_c, i) {
                return !passes[i];
              }),
              last = yes[yes.length - 1].to;
            scan(yes[0].from, last, no);
            return eventTo(last);
          }
        };
      scan(parts[0].from, to);
      var ev = eventTo(to);
      if (ev.duration < OXI.MIN_DUR) return;
      if (each) /** @type {any} */ (ev).stretches = each;
      events.push(ev);
    }
    function walkLevels() {
      var endAt = null, // the end of rule 4, null while L is low
        seenLow = false,
        floor = 0,
        high = null, // the highest L of the pause of rule 3, null until L has risen
        highEnd = 0,
        absent = 0;
      function open(k, L) {
        inEv = true;
        evStart = k;
        evBaseline = ceil[k];
        endAt = null;
        high = null;
        floor = L;
        seenLow = L <= ceil[k] - drop;
      }
      /* The end when the samples stop at `stop`: rule 4, else the first sample of the last stretch that
         is not low (L can still be low there, from the samples before). Null when the last one is low. */
      function endBefore(stop) {
        if (endAt != null) return endAt;
        var k = stop;
        while (k - 1 > evStart && spo2[k - 1] > ceil[k - 1] - drop) k--;
        return k < stop ? k : null;
      }
      function close(k) {
        var end = endAt == null ? k : endAt;
        end = Math.max(end, heldUntil(end));
        scoreEvent(end);
        inEv = false;
        return Math.max(k, end);
      }
      for (var i = 0; i < n; i++) {
        var bl = ceil[i];
        // §∅: an absent sample, or one with no baseline, is neither low nor a recovery
        if (!seen(i)) {
          absent++;
          if (!inEv || absent !== DESAT_SIDES.MED_W + 1) continue;
          endAt = endBefore(i - absent + 1);
          if (endAt != null) i = close(i);
          continue;
        }
        absent = 0;
        var L = _sidesMedAt(spo2, i),
          low = spo2[i] <= bl - drop; // inclusive: a dip of EXACTLY drop counts (ODI-4 = ≥4 %)
        if (!inEv) {
          if (low) open(i, L);
          continue;
        }
        if (L <= bl - drop) {
          seenLow = true;
          endAt = null;
        } else if (!low) {
          if (!seenLow) {
            inEv = false;
            continue;
          }
          if (endAt == null) endAt = i;
        }
        if (high == null && L < floor) floor = L;
        if (high == null ? L >= floor + LEVEL_RISE : L > high) {
          high = L;
          highEnd = endAt == null ? i : endAt;
        }
        if (high != null && low && L <= high - drop) {
          scoreEvent(highEnd);
          open(i, L);
          continue;
        }
        if (L >= bl - LEVEL_BACK) i = close(i);
      }
      if (inEv) {
        endAt = endBefore(n - absent);
        if (endAt == null) scoreEvent(n);
        else close(n);
      }
      inEv = false;
    }
    walkLevels();
    // DESAT-SIDES — keep the events with two sides; count the others as a change of level.
    var kept = [],
      levelChange = 0;
    for (var ki = 0; ki < events.length; ki++) {
      if (desatHasTwoSides(spo2, events[ki])) kept.push(events[ki]);
      else levelChange++;
    }
    /** @type {any} */ (kept).levelChangeCount = levelChange;
    return kept;
  }
  /* THE GATE JUDGES EACH STRETCH, NOT THE FIRST EDGE OF THE EVENT. A copy of `gateStretches` in oxydex-dsp.js
     (Tern #29220, #29255): an event is an artifact only when no stretch passes. Else it goes from the start
     of the first stretch that passes to the end of the last one. Writes the verdict on `e`. */
  function gateStretches(e, pulse, spo2) {
    var each = e.stretches;
    delete e.stretches;
    var verdicts = (each ? each.list : [e]).map(function (c) {
      return selfGateDesat({ onset: c.startIdx, nadirIdx: c.nadirIdx, endIdx: c.endIdx }, pulse, spo2);
    });
    var passes = verdicts.map(function (v) {
      return !v.artifact;
    });
    var first = passes.indexOf(true),
      out = verdicts[Math.max(0, first)];
    if (each && first >= 0 && passes.indexOf(false) >= 0) {
      delete e.missingSec;
      Object.assign(e, each.eventOf(passes));
    }
    ['artifact', 'reason', 'sqi', 'fallRate', 'pulseValid'].forEach(function (k) {
      if (k in out) e[k] = out[k];
    });
    return e;
  }
  /* EACH LENGTH OF THE DETECTOR AND OF THE GATE IS IN SECONDS, and each one counts samples. The two agree
     at 1 Hz only: at 0.5 Hz a fall had to last 20 s. The header of the file states the rate, so a channel at
     another rate is read once per second: the value in effect at that second. A channel that states no
     rate stays as it is. */
  function _perSecond(ch) {
    var fs = ch.fs,
      d = ch.data;
    if (!(fs > 0) || !isFinite(fs) || Math.abs(fs - 1) < 0.001) return d;
    var out = new Array(Math.round(d.length / fs));
    for (var s = 0; s < out.length; s++) out[s] = d[Math.min(d.length - 1, Math.floor(s * fs + 1e-6))];
    return out;
  }
  /* CPAP-L7 — THE LANE READS ITS OWN FILE'S CLOCK AND LENGTH. `durSec` is the THERAPY file's length:
     a 2 h SA2 file beside a 4 h therapy file halved its ODI, and a desaturation was stamped from the
     therapy start although the oximeter file states its own. `durSec` stays as the fallback for a
     file that states no length, and `spanBasis` then says so. */
  function _sa2SpanSec(sa2) {
    var rec = sa2 && sa2.recDurSec,
      nRec = sa2 && sa2.recordsRead;
    return rec > 0 && isFinite(rec) && nRec > 0 && isFinite(nRec) ? rec * nRec : null;
  }
  function oximetryLane(sa2, durSec) {
    var ownSpan = _sa2SpanSec(sa2);
    if (ownSpan != null) durSec = ownSpan;
    var ownT0 = sa2 && sa2.clock && typeof sa2.clock.t0Ms === 'number' && isFinite(sa2.clock.t0Ms) ? sa2.clock.t0Ms : null;
    var spo2Ch = chan(sa2, 'SpO2'),
      pulseCh = chan(sa2, 'Pulse');
    /* API sweep F053 — no channel examined nothing, so its coverage is null. A channel that exists and
       holds no valid sample keeps its measured 0 below, and the two states no longer share a number. */
    if (!spo2Ch || !spo2Ch.data || !spo2Ch.data.length) return { available: false, reason: 'no-spo2-channel', coverage: null };
    /* DEEP-AUDIT-VI F7 — a missing Pulse channel is an ABSENT lane, not an all-zero one. This line
       used to substitute `new Float32Array(spo2.length)` (every sample 0 bpm) for a file that carries
       SpO2 but no Pulse, so selfGateDesat read pulseValid = 0 on EVERY event, stamped every genuine
       desat 'perfusion-collapse', and the lane published ODI 0.00 / desatCount 0 — a fabricated clean
       oximetry night (executed: five clean 5 % desats → odi 7.5 with pulse, odi 0 without). The
       mirror source, oxydex-dsp.js detectODI, treats pulseSeries as OPTIONAL and degrades to
       ungated detection; selfGateDesat already returns unflagged on a null series. Pass null, and
       say so (`pulseLane`) so the consumer can see the self-gate did not run. */
    var spo2 = spo2Ch.data,
      // A channel with no measured cell is the same absence as no channel.
      pulse = pulseCh && pulseCh.data && Array.prototype.some.call(pulseCh.data, _pulseMeasured) ? pulseCh.data : null;
    var n = spo2.length,
      valid = 0;
    for (var i = 0; i < n; i++) if (_spo2Valid(spo2[i])) valid++;
    var coverage = n ? valid / n : 0;
    if (valid === 0 || coverage < OXI.COVERAGE_FLOOR)
      return { available: false, reason: valid === 0 ? 'oximeter-not-connected' : 'low-coverage', coverage: +coverage.toFixed(3), validSamples: valid, totalSamples: n };

    /* DEEP-AUDIT-II §6.2 — ODI must be rated over the time the OXIMETER could actually see, not the
       whole therapy span. `valid` and `coverage` are computed six lines above and were then not used
       for the rate: `hours` was the full session duration, so every invalid sample (finger off, probe
       off, dropout) still bought denominator. With COVERAGE_FLOOR at 0.5 a night is admitted with half
       its samples unusable, so the understatement reaches exactly 2×.
       The field was literally named `analyzedHours` while carrying the UNanalyzed total, and the same
       object was internally inconsistent: `t90Pct` below already divides by `vArr.length` — valid
       samples only — so T90 and ODI on one lane sat on different denominators.
       Scale the span by the valid fraction: under a uniform sample period `valid × (span/n)` IS the
       analyzable time. The same correction OxyDex §5 already ratified for the ODI family. It carries
       correctly into the pooled indices (cpapdex-cross / cpapdex-fusion sum `analyzedHours` as the
       pooled denominator — you pool a numerator and a denominator, never rates). */
    /* ∅ SAMPLES ARE NOT SECONDS WITHOUT A SESSION DURATION. `durSec || n` made one sample one second
       whenever the envelope was absent, which is the 1 Hz assumption again — and this value is the
       denominator of the published ODI. With no measured span the rate is refused, naming the fact. */
    var spanOk = durSec > 0 && isFinite(durSec);
    var spanSec = spanOk ? durSec : n;
    var hours = spanOk && n > 0 ? (valid * (spanSec / n)) / 3600 : 0;
    var spo2Sec = _perSecond(spo2Ch),
      pulseSec = pulse ? _perSecond(pulseCh) : null;
    var events = detectDesats(spo2Sec, OXI.DROP, durSec);
    events.forEach(function (ev) {
      gateStretches(ev, pulseSec, spo2Sec);
    });
    var real = events.filter(function (e) {
      return !e.artifact;
    });
    var artifactCount = events.length - real.length;
    // distributional stats over VALID samples only
    var vArr = [],
      below90 = 0,
      nadir = 100,
      sum = 0;
    for (var k = 0; k < n; k++) {
      var s = spo2[k];
      if (_spo2Valid(s)) {
        vArr.push(s);
        sum += s;
        if (s < 90) below90++;
        if (s < nadir) nadir = s;
      }
    }
    var pv = [];
    for (var m = 0; pulse && m < pulse.length; m++) {
      var p = pulse[m];
      if (p >= SELFGATE.PULSE_MIN && p <= SELFGATE.PULSE_MAX) pv.push(p);
    }
    return {
      available: true,
      // 'present' ⇒ the perfusion/edge self-gate ran; 'absent' ⇒ no measured pulse, desats are
      // judged by the fall rate alone (#24884). A consumer must not read artifactCount 0 as "no artifacts" when absent.
      pulseLane: pulse ? 'present' : 'absent',
      coverage: +coverage.toFixed(3),
      odi: hours > 0 ? +(real.length / hours).toFixed(2) : null,
      odiReason: spanOk ? null : 'no-session-duration',
      // Which file each of the lane's two time facts came from; `t0Ms` is null when SA2 states none.
      spanBasis: ownSpan != null ? 'sa2-file' : spanOk ? 'therapy-file' : null,
      t0Ms: ownT0,
      t0Reason: ownT0 == null ? 'sa2-clock-absent-session-start-used' : null,
      desatCount: real.length,
      artifactCount: artifactCount,
      levelChangeCount: /** @type {any} */ (events).levelChangeCount, // DESAT-SIDES — removed as a change of level
      // The lane's OWN denominators, so a night that pools several sessions can weight them
      // (an index is a rate — you pool the numerator and the denominator, never the rates).
      // DEEP-AUDIT §20.
      analyzedHours: hours > 0 ? +hours.toFixed(4) : null,
      validSamples: vArr.length,
      below90Samples: below90,
      t90Pct: vArr.length ? +((below90 / vArr.length) * 100).toFixed(2) : null,
      spo2Nadir: vArr.length ? nadir : null,
      spo2Mean: vArr.length ? +(sum / vArr.length).toFixed(1) : null,
      pulseMedian: pv.length ? +_p(pv, 50).toFixed(0) : null,
      pulseRange: pv.length ? +(_p(pv, 95) - _p(pv, 5)).toFixed(0) : null,
      events: events
    };
  }

  /* ════════════════════════════════════════════════════════════════════════
   THE SIGN OF THE FLOW — read from the shape of the breaths, never corrected
   Zero-crossing counting takes a rise as the start of inspiration. A flow of the opposite sign
   swaps the two halves of each breath, and noise can then double the count while I:E reads normal,
   so neither figure can show the fault. Two tests of the shape must agree:
     A · the PAUSE at the end of expiration. The flow rests, then RISES. Turned over, it then falls.
     B · the DECAY. Expiration peaks early and falls slowly, so the slow fall is in the negative lobe.
   A pressure-support breath whose flow ends before the machine cycles, with a round expiration, has the
   same shape as a turned flow. It reads `opposite` with a correct sign (Tern #28771), so `opposite`
   names two causes and is no proof. All else is `unknown` with one reason. `spans` holds [onset, next onset] of each uncut breath, `ps`
   and `pc` are the sums and the counts of the finite cells. Nothing here turns the signal over.
   ════════════════════════════════════════════════════════════════════════ */
  var CP_SIGN = { minFs: 10, minBreaths: 30, minPauseShare: 0.5, voteShare: 0.9, minLobeDiff: 0.1 };
  function flowSign(ps, pc, fs, spans) {
    var out = function (sign, reason) {
      return { sign: sign, reason: reason };
    };
    if (!(fs >= CP_SIGN.minFs)) return out('unknown', 'flow-sign-slow-samples');
    if (spans.length < CP_SIGN.minBreaths) return out('unknown', 'flow-sign-few-breaths');
    var N = ps.length - 1,
      h = Math.round(fs * 0.08), // half width of the 0.2 s mean
      gap = Math.round(fs * 0.2), // how far beside the pause its two sides are read
      rises = 0,
      falls = 0,
      diffs = [];
    function at(i) {
      var lo = Math.max(0, i - h),
        hi = Math.min(N, i + h + 1);
      return (ps[hi] - ps[lo]) / (pc[hi] - pc[lo]); // 0/0 is NaN when the window has no finite cell
    }
    // The share of a lobe's time over 20 % of its peak that comes after the peak.
    function lobe(v, from, to, zero, dir) {
      var pk = from;
      for (var i = from; i < to; i++) if (dir * v[i] > dir * v[pk]) pk = i;
      var cut = 0.2 * dir * (v[pk] - zero);
      if (!(cut > 0)) return null;
      var l = pk,
        r = pk;
      while (l > 0 && dir * (v[l - 1] - zero) > cut) l--;
      while (r + 1 < v.length && dir * (v[r + 1] - zero) > cut) r++;
      return r > l ? (r - pk) / (r - l) : null;
    }
    spans.forEach(function (sp) {
      var len = sp[1] - sp[0],
        v = [],
        lo = Infinity,
        hi = -Infinity,
        head = sp[0],
        i;
      /* A quarter of a breath on each side, so both sides of a pause are in view: a long pause can sit
         above the running mean, and the onset is then the start of the pause and not its end. */
      while (head > 0 && sp[0] - head < len >> 2 && pc[head] > pc[head - 1]) head--;
      var a = sp[0] - head,
        b = a + len;
      for (i = head; i < Math.min(N, sp[1] + (len >> 2)); i++) {
        if (pc[i + 1] === pc[i]) break; // a NaN fails no comparison below, so an empty cell would read as a pause
        v.push(at(i));
      }
      if (v.length < b) return;
      for (i = a; i < b; i++) {
        lo = Math.min(lo, v[i]);
        hi = Math.max(hi, v[i]);
      }
      var range = hi - lo;
      if (!(range > 0)) return;
      /* The level where the breath rests, looked for in the middle half of its range: a plateau at the
         top is a flow limit, not a pause. The level comes from the breath, so an offset moves nothing. */
      var level = null,
        most = 0;
      for (var q = 0; q <= 40; q++) {
        var lv = lo + range * (0.25 + q / 80),
          c = 0;
        for (i = a; i < b; i++) if (Math.abs(v[i] - lv) <= 0.05 * range) c++;
        if (c > most) {
          most = c;
          level = lv;
        }
      }
      var from = -1,
        best = 0,
        bestAt = 0;
      v.forEach(function (x, j) {
        if (level == null || Math.abs(x - level) > 0.06 * range) {
          from = -1;
          return;
        }
        if (from < 0) from = j;
        if (j - from + 1 > best) {
          best = j - from + 1;
          bestAt = from;
        }
      });
      var zero = (ps[sp[1]] - ps[sp[0]]) / len,
        before = v[bestAt - gap],
        after = v[bestAt + best - 1 + gap];
      if (level != null && best >= 0.12 * len && best >= 0.4 * fs) {
        // A side that is out of view is `undefined`, and each comparison with it is false: no vote.
        if (before < level && after > level) {
          rises++;
          zero = level;
        } else if (before > level && after < level) {
          falls++;
          zero = level;
        }
      }
      var up = lobe(v, a, b, zero, 1),
        down = lobe(v, a, b, zero, -1);
      if (up != null && down != null) diffs.push(down - up);
    });
    var votes = rises + falls;
    if (votes < CP_SIGN.minPauseShare * spans.length) return out('unknown', 'flow-sign-no-pause');
    var pause = rises >= CP_SIGN.voteShare * votes ? 'expected' : falls >= CP_SIGN.voteShare * votes ? 'opposite' : null;
    if (!pause) return out('unknown', 'flow-sign-mixed-pauses');
    var d = diffs.length ? _p(diffs, 50) : 0;
    if (Math.abs(d) < CP_SIGN.minLobeDiff) return out('unknown', 'flow-sign-lobes-alike');
    if ((d > 0 ? 'expected' : 'opposite') !== pause) return out('unknown', 'flow-sign-tests-disagree');
    return out(pause, pause === 'opposite' ? 'flow-sign-opposite' : null);
  }

  /* ════════════════════════════════════════════════════════════════════════
   FLOW-DERIVED BREATH DETECTION  (§3 — 25 Hz BRP Flow)
   Detrend (subtract a ~4 s running mean) then count negative→positive zero
   crossings of the detrended flow as inspiratory onsets (hysteresis on a noise
   floor). I:E = inspiratory-flow time / expiratory-flow time. Cross-checks the
   device-reported RespRate. O(n) single pass.
   ════════════════════════════════════════════════════════════════════════ */
  /* ⚠️ `opts.maskOn` / `opts.maskFs` are REQUIRED for a rate (FOLLOWUPS §1.9). Without them this
     returns the count and I:E but `breathRate: null` — see the denominator note below. */
  function detectBreaths(flowCh, durSec, opts) {
    if (!flowCh || !flowCh.data || !flowCh.data.length) return null;
    var flow = flowCh.data,
      fs = flowCh.fs,
      n = flow.length;
    /* ∅ A BREATH COUNT AT A GUESSED 25 Hz IS NOT A COUNT. The detrend window (`4 s`), the minimum
       breath spacing (`1.2 s`) and the mask-on time map are all sample indices scaled by `fs`, so
       `|| 25` silently fixed every one of them to the BRP cadence when the header carried none.
       A count without a rate is absent, and the caller already reads `breathCount: null`. */
    if (!(fs > 0) || !isFinite(fs)) {
      return { breathCount: null, breathRate: null, ieRatio: null, breathMaskOnSec: null, breathRateReason: 'signal carries no sample rate' };
    }
    var W = Math.max(1, Math.round(fs * 4)); // running-mean window for detrend
    // running mean via prefix sums
    var breaths = 0,
      lastSign = 0,
      prevOnset = -1, // the last onset with no mask-off or non-finite sample since
      spans = [], // [onset, next onset] of each uncut breath, for the sign
      ieRatios = [];
    /* CPAP-L4 — I:E IS TIMED PER BREATH. The former ratio counted samples above +noise over samples
       below −noise, so the slow end of an expiration sat inside the band and in NEITHER count: a true
       0.50 read 0.68 to 0.89. One breath is one onset to the next. Its zero is its OWN mean flow,
       because the ±4 s baseline does not span a whole number of breaths. Inspiration is the run above
       that zero that holds the breath's peak, expiration is the rest, and the figure is the median. */
    function timeBreath(from, to) {
      var zero = (ps[to] - ps[from]) / (to - from) + noise / 10,
        pk = from;
      for (var q = from; q < to; q++) if (flow[q] > flow[pk]) pk = q;
      if (!(flow[pk] > zero)) return;
      var a0 = pk,
        b0 = pk;
      while (a0 > 0 && flow[a0 - 1] > zero) a0--;
      while (b0 < to && flow[b0] > zero) b0++;
      var ti = b0 - a0,
        te = to - from - ti;
      if (ti > 0 && te > 0) ieRatios.push(ti / te);
    }
    /* ∅ A LANE'S LENGTH IS NOT A SAMPLE (Tern batch 111 A1). The guard above tests `data.length`,
       and the floor below averaged EVERY cell, so a lane whose cells are all NaN — what `readEDF`
       writes for an uncalibrated signal — gave a NaN floor, every comparison read false, and the
       night published `breathCount 0` at `breathRate 0.0` with `sqi 1`: a measured zero over a lane
       that measured nothing. One non-finite cell in 15000 did the same, because the floor and the
       detrend baseline both carried the NaN through. The floor and the baseline now read the finite
       cells, a non-finite cell takes part in no crossing, and a lane with no finite cell refuses. */
    var nFinite = 0;
    for (var fi = 0; fi < n; fi++) if (isFinite(flow[fi])) nFinite++;
    if (!nFinite) {
      // The covered share is 0 here and MEASURED — zero finite cells out of n, not a stand-in.
      return { breathCount: null, breathRate: null, ieRatio: null, breathMaskOnSec: null, breathFiniteShare: 0, breathRateReason: 'flow lane holds no finite sample' };
    }
    var noise = 0;
    for (var s = 0; s < n; s++) if (isFinite(flow[s])) noise += Math.abs(flow[s]);
    noise = (noise / nFinite) * 0.15; // 15% of mean |flow| over the finite cells
    // prefix sum for O(n) centered-ish trailing mean, with the parallel COUNT of finite cells: a
    // sum over a window that holds one NaN is a NaN baseline for every sample in that window.
    var ps = new Float64Array(n + 1);
    var pc = new Float64Array(n + 1);
    for (var a = 0; a < n; a++) {
      var aFin = isFinite(flow[a]);
      ps[a + 1] = ps[a] + (aFin ? flow[a] : 0);
      pc[a + 1] = pc[a] + (aFin ? 1 : 0);
    }
    var lastCrossIdx = -1,
      minBreathSamp = Math.round(fs * 1.2); // ≥1.2 s/breath (≤50 brpm ceiling)
    // mask index for sample i: the flow grid (25 Hz) and the pressure grid (0.5 Hz) differ, so map
    // by time rather than by index — off-mask samples take part in neither the count nor I:E.
    /* A mask-on lane that cannot be timed cannot gate the count either: without `maskFs` the map
       below would be skipped and off-mask crossings would be counted as breaths. */
    var wantsMask = !!(opts && opts.maskOn && opts.maskOn.length);
    if (wantsMask && !(opts.maskFs > 0 && isFinite(opts.maskFs))) {
      return { breathCount: null, breathRate: null, ieRatio: null, breathMaskOnSec: null, breathRateReason: 'mask-on lane carries no sample rate' };
    }
    var mOn = wantsMask ? opts.maskOn : null;
    /* The seconds under the rate are the seconds this loop READS: a flow sample over a mask-on cell.
       The count came from the flow lane and the seconds from the pressure lane alone, so a flow lane
       of half the night gave half the rate. A flow sample past the last pressure cell has no mask
       state, so it is not on the mask; the last state stood for all of them before. */
    var nRead = 0;
    for (var i = 0; i < n; i++) {
      if (mOn) {
        var mi = Math.floor((i * opts.maskFs) / fs);
        if (mi >= mOn.length || !mOn[mi]) {
          lastSign = 0;
          prevOnset = -1; // a cut breath has no measured length
          continue;
        }
      }
      if (!isFinite(flow[i])) {
        lastSign = 0;
        prevOnset = -1;
        continue;
      }
      var lo = Math.max(0, i - W),
        hi = Math.min(n, i + W);
      var nBase = pc[hi] - pc[lo];
      if (!nBase) {
        lastSign = 0;
        prevOnset = -1;
        continue;
      }
      nRead++;
      var base = (ps[hi] - ps[lo]) / nBase;
      var d = flow[i] - base;
      if (d > noise) {
        if (lastSign <= 0 && (lastCrossIdx < 0 || i - lastCrossIdx >= minBreathSamp)) {
          breaths++;
          if (prevOnset >= 0) {
            timeBreath(prevOnset, i);
            spans.push([prevOnset, i]);
          }
          prevOnset = i;
          lastCrossIdx = i;
        }
        lastSign = 1;
      } else if (d < -noise) {
        lastSign = -1;
      }
    }
    /* 🔴 THE DENOMINATOR IS MASK-ON SECONDS, NOT WALL SECONDS (FOLLOWUPS §1.9). This divided by
       `durSec` — the whole recording — while EVERY sibling ventilation figure computed beside it
       (`rrMaskOn`, `tvMaskOn`, `mvMaskOn`, `snMaskOn`, `flMaskOn`) is `onMask(...)`, the cells whose time has the mask on. A
       surfaced breaths/min was therefore diluted by however long the mask was off, by a different
       factor every night — the same shape as F8's `usageHours` and §1.6's `therapyHours`.
       Found by trying to USE this number as the reference for §1.5's grade adjudication and having
       to reject it on that ground, which is why the fix is here and not in a grading unit.
       ⚠️ The corpus CANNOT show the error's size: mask-on was 1.000 on all 24 nights measured, so
       those nights are silent about this by construction — a committed mask-off twin is the only
       thing that can red the old form, and that is what pins it.
       The numerator is gated too: breaths "detected" while the mask is off are noise crossings, and
       counting them against a smaller denominator would over-correct rather than correct. */
    var onSec = mOn ? +(nRead / fs).toFixed(3) : null;
    var maskEverOn = false;
    if (mOn) for (var q = 0; q < mOn.length && !maskEverOn; q++) maskEverOn = !!mOn[q];
    var breathRate = onSec != null && onSec > 0 ? +(breaths / (onSec / 60)).toFixed(1) : null;
    var breathRateReason =
      onSec == null
        ? 'no mask-on window (no pressure channel) — a breaths/min needs a measured denominator, not the recording length'
        : onSec > 0
          ? null
          : maskEverOn
            ? 'no flow sample while the mask was on — no measured time to divide by'
            : 'mask never on — no measured time to divide by';
    var ieRatio = ieRatios.length ? +_p(ieRatios, 50).toFixed(2) : null;
    /* A flow that looks turned over gives no ratio, because its two halves can be swapped. The count
       and the rate stay, and the page puts a note on them. The flow is not turned back. */
    var sign = flowSign(ps, pc, fs, spans);
    if (sign.sign === 'opposite') {
      ieRatio = null;
    }
    /* ∅ A DROPOUT ANNOTATES, IT DOES NOT REFUSE (the coverage ruling). A lane that holds finite
       cells still describes one stretch of flow, so the count stands and the covered share travels
       beside it. A fully finite lane carries no share, so its export does not move. */
    return {
      breathCount: breaths,
      breathRate: breathRate,
      ieRatio: ieRatio,
      breathMaskOnSec: onSec,
      flowSign: sign.sign,
      flowSignReason: sign.reason,
      ...(breathRateReason ? { breathRateReason: breathRateReason } : {}),
      ...(nFinite < n ? { breathFiniteShare: +(nFinite / n).toFixed(3) } : {})
    };
  }

  /* ════════════════════════════════════════════════════════════════════════
   EVENT MAPPING — EDF EVE/CSL annotations → typed events / PB spans  (§3, §6)
   ════════════════════════════════════════════════════════════════════════ */
  function eveClassToType(cls) {
    switch (cls) {
      case 'Obstructive Apnea':
        return 'OA';
      case 'Central Apnea':
        return 'CA';
      case 'Mixed Apnea':
        return 'OA'; // obstructive component scored toward AHI
      case 'Hypopnea':
        return 'H';
      case 'RERA':
        return 'RE';
      case 'Apnea':
        return 'UA'; // device-scored apnea the firmware could not type (ResMed 'Apnea'):
      // counts toward AHI/nApnea like any apnea, but stays OUT of the obstructive/central split.
      // (DEEP-AUDIT-2026-07-22 §CPAPDex — before this it fell through `default → null` and vanished,
      // understating residualAHI vs the device's own AHI, which counts these.)
      default:
        return null; // Unclassified / timekeeping (leak / mask-off / clock TALs)
    }
  }
  /* ∅ JAY-CPAP-1 — A TEXT THAT THE CLASSIFIER DOES NOT KNOW IS COUNTED. It fell out of the events with
     no trace, so a new device label read as a quiet night. "Recording starts" is the device's own
     timekeeping text and is on each normal night, so it is not counted. No lane gives `null`. */
  function unknownAnnotations(lanes) {
    var seen = false,
      n = 0,
      texts = [];
    lanes.forEach(function (list) {
      if (!list) return;
      seen = true;
      list.forEach(function (a) {
        var t = String((a && a.text) || '').trim();
        if (!t || a.class !== 'Unclassified' || /^recording starts$/i.test(t)) return;
        n++;
        if (texts.indexOf(t) < 0) texts.push(t);
      });
    });
    return { n: seen ? n : null, texts: texts.sort() };
  }
  /* EDF-1 (board #26741) — A SET WITH SCORED EVENTS AND NO THERAPY RECORD BUILDS NO SESSION, AND THE
     NIGHT SAYS SO. `buildSessionFromEdf` answers null for it, because no file states a span, and the
     events then left the night with no word. Each night takes the count of such sets and of their
     events. EDF-5 (board #26755): a set goes only to the night that has the same `nightKey`. With no
     such night, or no readable start in the event file, no night takes it, because its events belong
     to none of them. The return value counts these sets, and the page states them for the drop. */
  function attachEventOnlySets(nights, sets) {
    var ns = nights || [],
      unplaced = { sets: 0, events: 0 };
    ns.forEach(function (n) {
      n.eventOnlySets = { sets: 0, events: 0 };
    });
    (sets || []).forEach(function (set) {
      var th = set && (set.PLD || set.BRP || set.SA2);
      if (!set || (th && th.clock)) return;
      var nEv = eveEvents(set.EVE && set.EVE.annotations, null).length;
      if (!nEv) return;
      var key = nightKey(set.EVE.clock ? set.EVE.clock.t0Ms : null);
      var home = ns.filter(function (n) {
        return (
          key != null &&
          (n.sessions || []).some(function (s) {
            return nightKey(s.t0Ms) === key;
          })
        );
      })[0];
      var to = home ? home.eventOnlySets : unplaced;
      to.sets++;
      to.events += nEv;
    });
    return unplaced;
  }
  // EVE annotations (absolute tMs) → session-relative events {type,timeSec,durSec,class}
  function eveEvents(annotations, sessionT0Ms) {
    if (!annotations) return [];
    var out = [];
    for (var i = 0; i < annotations.length; i++) {
      var a = annotations[i],
        type = eveClassToType(a.class);
      if (!type) continue;
      /* ∅ The tMs arm needs a finite session anchor: `tMs - null` reads the anchor as 0 and gives the
         absolute epoch in seconds. Without one, a finite onset is the offset, else null. */
      var anchorOk = typeof sessionT0Ms === 'number' && isFinite(sessionT0Ms);
      var timeSec = a.tMs != null && anchorOk ? (a.tMs - sessionT0Ms) / 1000 : typeof a.onsetSec === 'number' && isFinite(a.onsetSec) ? a.onsetSec : null;
      /* ∅ The parser answers `null` when the TAL carried no duration field (cpapdex-edf.js parseTAL),
         so `|| 0` here would put the manufactured 0 back and publish a 0-second apnea. Carry the
         absence. A written 0 stays 0. */
      var durSec = a.durSec != null && isFinite(a.durSec) ? a.durSec : null;
      out.push({ type: type, timeSec: timeSec, durSec: durSec, class: a.class, tMs: a.tMs });
    }
    return out;
  }
  /* CSL spans (Cheyne-Stokes / PeriodicBreathing) → periodic-breathing seconds + span bookkeeping.

     MULTINIGHT-CORPUS-FINDINGS §1. This summed `durSec` and nothing else, which is right for ONE
     encoding and blind to the other. A real AirSense 11 writes a PB span as a **marker pair** —
     "CSR Start" … "CSR End", `durSec` **0** on both — so every real night summed to exactly 0 and
     `periodicBreathingPct` published a measured-looking 0.00 across the whole 197-night corpus. The
     committed synthetic twin used the duration-carrying form, so the golden asserted a working
     metric while the device's own encoding had never once been measured.

     BOTH forms are handled, because both are real: a TAL that carries a duration is its own span
     (the vendor form the golden pins), and a zero-duration marker opens or closes one (the form this
     device writes). They can coexist in one file; a duration-carrying TAL never opens a pair.

     Unpaired edges are RESOLVED, not silently dropped, and both counts are surfaced so a caller can
     see that it happened: a Start still open at end-of-file closes at `sessionDurSec` (the recording
     ended mid-episode — real time in PB, and discarding it would under-report exactly the worst
     nights), while an End with no Start is discarded rather than back-dated to zero, which would
     fabricate an episode reaching back to lights-out. Overlapping/repeated Starts do not nest: the
     first one owns the span, matching a device that cannot be in two episodes at once.

     ∅ AND AN ONSET WE DO NOT HAVE IS NOT SECOND ZERO. Both pairing arms read the onset through
     `pbOnsetSec`, so a marker with no usable onset sits nowhere on the session clock: it opens no
     span, it closes none, and `onsetAbsent` counts it out of band. The old `|| 0` spelling
     back-dated exactly what the paragraph above refuses. An End with no onset published a
     zero-second span that `spans` counted, and a Start with no onset opened at lights-out and then
     charged the night for seconds nobody measured (residue
     2026-11-26-cpapdex-annotation-onset-absent-reads-as-lights-out). A TAL that carries its own
     duration keeps its seconds whatever its onset says, because that arm reads no clock at all.

     WHAT REACHES THIS. No producer in the tree writes a PB marker with an absent onset:
     `cpapdex-edf.js` pushes a TAL only when its onset parses, and it copies that onset into the
     annotation. The parser's guard is `!isNaN`, which ADMITS a non-finite onset from a corrupt
     record, and this read refuses that too — the sibling `durSec` read two lines below has guarded
     `isFinite` since the duration fix. `periodicBreathingSpans` is also an exported surface, so a
     hand-built annotation from any caller lands here. */
  /* An onset this reader can place, or `null`. A written 0 is a real onset at lights-out and stays 0. */
  /* AN ONSET COUNTS FROM THE START OF ITS OWN FILE, and the CSL file does not start with the therapy
     file. With `sessionT0Ms` the stamp of the annotation gives the place on the therapy clock, as in
     `eveEvents`. The index, the event and the open-marker end then read one clock. With no stamp the
     onset stands as written, and the caller names that. An absent onset stays absent on both roads. */
  function pbOnsetSec(a, sessionT0Ms) {
    if (!a || a.onsetSec == null || !isFinite(a.onsetSec)) return null;
    if (typeof sessionT0Ms === 'number' && isFinite(sessionT0Ms) && typeof a.tMs === 'number' && isFinite(a.tMs)) return (a.tMs - sessionT0Ms) / 1000;
    return a.onsetSec;
  }
  function periodicBreathingSpans(annotations, sessionDurSec, sessionT0Ms) {
    /* ∅ Tern batch 200 (244 M2) — `intervals` and `secUnplaced` are NEW FIELDS beside the five
       this reader always answered, so every caller that reads `sec` is unmoved. A share of the
       mask-on time needs the PLACE of each span and not only its length: a span the mask was off
       for belongs in neither half of that share. A span-carrying TAL with no onset states a length
       and no place, so its seconds can be counted and never clipped — they leave the share and
       travel in `secUnplaced`, as an event with no stamp leaves the index in `nEventsUnplaced`. */
    var out = { sec: 0, spans: 0, unpairedStart: 0, unpairedEnd: 0, onsetAbsent: 0, intervals: /** @type {{ a: number, b: number }[]} */ ([]), secUnplaced: 0 };
    if (!annotations || !annotations.length) return out;
    var pb = [];
    for (var i = 0; i < annotations.length; i++) {
      var c = annotations[i].class;
      if (c === 'Cheyne-Stokes' || c === 'PeriodicBreathing') pb.push(annotations[i]);
    }
    // Onset order is what makes pairing meaningful; EDF records are written in time order, but a
    // multi-record CSL is concatenated per data record and a caller may hand us a merged array.
    pb.sort(function (a, b) {
      var ao = pbOnsetSec(a, sessionT0Ms),
        bo = pbOnsetSec(b, sessionT0Ms);
      // An onset we lack claims no place BEFORE one we have, and above all not ahead of a real Start.
      if (ao == null) return bo == null ? 0 : 1;
      if (bo == null) return -1;
      return ao - bo;
    });
    var open = null;
    for (var j = 0; j < pb.length; j++) {
      var a = pb[j],
        /* Both marker forms land on 0 here, and that is correct for THIS reader: a span-carrying TAL
           owns its own span, while a TAL that states no duration (a written 0, or no duration field at
           all, which the parser answers as `null`) opens or closes a pair instead. A `null` never
           opens a span on its own. The read is explicit, so a later reader does not have to infer
           which of the two the 0 was. */
        dur = a.durSec != null && isFinite(a.durSec) ? a.durSec : 0;
      if (dur > 0) {
        out.sec += dur;
        out.spans++;
        var o0 = pbOnsetSec(a, sessionT0Ms);
        if (o0 == null) out.secUnplaced += dur;
        else out.intervals.push({ a: o0, b: o0 + dur });
        continue;
      }
      var onset = pbOnsetSec(a, sessionT0Ms);
      if (onset == null) {
        out.onsetAbsent++; // placed nowhere on the session clock, so it pairs with nothing
        continue;
      }
      if (a.boundary === 'end') {
        if (open == null) {
          out.unpairedEnd++;
          continue;
        }
        out.sec += Math.max(0, onset - open);
        out.spans++;
        if (onset > open) out.intervals.push({ a: open, b: onset });
        open = null;
      } else if (a.boundary === 'start') {
        if (open == null) open = onset;
        // else: already inside an episode — the first Start owns it, no nesting.
      }
      // boundary null + durSec 0 → a zero-length PB annotation carries no span; ignore it.
    }
    if (open != null) {
      out.unpairedStart++;
      if (sessionDurSec > 0 && sessionDurSec > open) {
        out.sec += sessionDurSec - open;
        out.spans++;
        out.intervals.push({ a: open, b: sessionDurSec });
      }
    }
    /* One stretch that the file names two times is one stretch. Two spans that only touch stay two. */
    var placed = _cpUnion(out.intervals);
    if (placed.length < out.intervals.length) {
      var length = function (l) {
        return l.reduce(function (t, v) {
          return t + v.b - v.a;
        }, 0);
      };
      out.sec -= length(out.intervals) - length(placed);
      out.spans -= out.intervals.length - placed.length;
      out.intervals = placed;
    }
    return out;
  }
  // Back-compat scalar surface — unchanged signature, `sessionDurSec` added LAST and optional.
  function periodicBreathingSec(annotations, sessionDurSec) {
    return periodicBreathingSpans(annotations, sessionDurSec).sec;
  }

  /* ════════════════════════════════════════════════════════════════════════
   SESSION FROM REAL EDF FILE-SET  (§2 §3 §4)
   set = { BRP, PLD, SA2, EVE, CSL } — each a readEDF() result or null. Produces
   one session: core therapy clock + the full metric surface + the SA2 QC lane.
   The night anchor / off-mask gaps come from buildNight() over these.
   ════════════════════════════════════════════════════════════════════════ */
  /* HOW A SESSION ENDED (#29600). The numbers of a session come from up to three files, so one cut file is
     a cut in the session, and the session is whole only when each of its files says so. */
  function _setEnding(set) {
    var ends = [set.PLD, set.BRP, set.SA2].filter(Boolean).map(function (f) {
      return f.ending || { state: 'unknown', reason: null, basis: null };
    });
    var cut = ends.filter(function (e) {
      return e.state === 'interrupted';
    })[0];
    if (cut) return cut;
    var open = ends.filter(function (e) {
      return e.state !== 'complete';
    })[0];
    return open || ends[0] || null;
  }
  /* The first file of the set that is cut short, with its own record counts, or null. The counts of the
     session come from one file, so they cannot show a cut in another one. A cut file with no count in its
     header has a total that nobody knows: the reader puts the records present there, and here it is null. */
  function _setCutFile(set) {
    var kind = ['PLD', 'BRP', 'SA2'].filter(function (k) {
      return set[k] && set[k].truncated;
    })[0];
    if (!kind) return null;
    var f = set[kind];
    return { file: kind, recordsRead: f.recordsRead == null ? null : f.recordsRead, numRecords: f.numRecords > f.recordsRead ? f.numRecords : null };
  }
  function buildSessionFromEdf(set, meta) {
    meta = meta || {};
    set = set || {};
    var therapy = set.PLD || set.BRP || set.SA2; // therapy clock source
    if (!therapy || !therapy.clock) return null;
    var t0Ms = therapy.clock.t0Ms;
    /* ∅ AN UNREADABLE RECORD DURATION IS NOT 60 SECONDS. `cpapdex-edf.js` exports `recDurSec: null`
       when the header field does not parse, and `|| 60` turned it into a full envelope: 120 records
       published `durSec: 7200` that no byte in the file supports, and a CSL span opened at 100 s was
       then scored as 98.61 % periodic breathing against it. `durSec` is the envelope that closes an
       unpaired PB span and scales the ODI lane, so a guess here is a guess in two published numbers.
       `therapy.recDurSec > 0` is false for null, 0 and NaN alike. */
    var recDur = therapy.recDurSec > 0 && isFinite(therapy.recDurSec) ? therapy.recDurSec : null;
    var durSec = recDur != null && therapy.recordsRead > 0 ? therapy.recordsRead * recDur : null;
    /* ∅ A FILE THAT CARRIED NO RECORD IS NOT A NIGHT THE MASK STAYED OFF. `recordsRead` reads 0
       for a header-only or power-loss file, because `cpapdex-edf.js:277` computes it from the bytes
       actually present. The record count explains an empty lane, and it does not detect one: the
       same parser allocates `spr * recordsRead` samples at `cpapdex-edf.js:295`, so a header with a
       zero `spr` gives an empty lane while this count stays positive. The guard below therefore
       reads the SAMPLE count, and this count only names which upstream fact is absent. */
    var nRecords = therapy.recordsRead;
    var hasRecords = nRecords != null && isFinite(nRecords) && nRecords > 0;

    // ── PLD detail channels (0.5 Hz) ──
    var pressCh = _pressureLane(chan(set.PLD, 'Press') || chan(set.PLD, 'MaskPress'));
    var eprCh = _pressureLane(chan(set.PLD, 'EprPress'));
    // Expiratory pressure channel for EPAP95: a dedicated EPAP lane (true bilevel/BiPAP)
    // if the device writes one, else the AirSense EPR-relieved expiratory pressure.
    // On a fixed-CPAP machine with no EPR this equals delivered pressure (epap95≈p95).
    var epapCh = _pressureLane(chan(set.PLD, 'EPAP')) || eprCh;
    var leakCh = chan(set.PLD, 'Leak');
    var leak = leakToLpm(leakCh);
    var leakUnitWhy = leakUnitReason(leakCh);
    var rrCh = chan(set.PLD, 'RespRate');
    var tvCh = chan(set.PLD, 'TidVol');
    var mvCh = chan(set.PLD, 'MinVent');
    var snCh = chan(set.PLD, 'Snore');
    var flCh = chan(set.PLD, 'FlowLim');
    /* DEEP-AUDIT-VI F8 — the pressure lane FALLS BACK like the therapy clock does. `therapy` above
       already reads PLD || BRP || SA2, but every pressure-derived number read PLD alone, so a set
       that lost its PLD file (the grouping note records real nights that did) published
       `usageHours 0.000` — a measured-looking ZERO on the session table and in the node export, and
       the denominator every event index divides by — plus `maskOnLatency NaN`, `medianPressure NaN`,
       `residualAHI null`, while the same set's BRP
       `Press.40ms` carried the whole mask-on trace (real night 20260613_045505: full set 0.683 h,
       PLD removed 0.000 h, BRP mask-on fraction 1.000 ≈ 0.683 h).
       The BRP lane is DECIMATED to the PLD cadence (block mean of `round(25 / 0.5)` = 50 samples)
       and used for the MASK-ON MASK ONLY — usage hours and mask-on latency. It does NOT feed the
       pressure statistics: `Press.40ms` is the instantaneous MASK pressure (EPR modulation and all),
       not PLD's delivered set pressure, and on that same night its median reads 4.57 against PLD's
       6.71 — a different quantity under the same label, which is exactly the fabrication the badge
       mandate forbids. So with BRP as the source `pressureMaskOn` stays EMPTY and medianPressure /
       p95 / mode / EPR stay unmeasured, marked by `pressureSource: 'BRP'` on the metrics. When
       NEITHER file carries pressure there is no measurement at all: usage is `null` with a named
       reason — never 0.000. */
    var pressureSource = pressCh ? 'PLD' : null;
    var brpRateAbsent = false;
    if (!pressCh) {
      var brpPress = _pressureLane(chan(set.BRP, 'Press') || chan(set.BRP, 'MaskPress'));
      if (brpPress && brpPress.data && brpPress.data.length) {
        pressCh = _decimateMean(brpPress, 0.5);
        // a decimation that could not name its source rate is not a usable lane, and not a 0.5 Hz one
        if (pressCh) {
          pressureSource = 'BRP';
          pressCh.refused = brpPress.refused;
        } else brpRateAbsent = true;
      }
    }
    /* ∅ THE RATE IS A PRECONDITION, NOT A DEFAULT. `pressCh.fs` is `null` whenever the header's
       record duration is 0 (`cpapdex-edf.js:296`), and both this line and the `usageHours`
       denominator below used to substitute 0.5 Hz — a legal PLD cadence, so nothing downstream
       could tell a guess from a measurement. Measured: a PLD of 15 samples/record with no record
       duration published 1.0 h where a 60 s record says 2.0 h. */
    var fs = pressCh ? pressCh.fs : null;
    var fsOk = !!(fs > 0) && isFinite(fs);
    var pressure = pressCh ? pressCh.data : new Float32Array(0);
    /* ∅ THE TWO SOURCE ARMS DISAGREED ON WHAT A LANE IS. The BRP arm above requires
       `brpPress.data.length`, and the PLD arm requires only that the channel exists, so a PLD lane
       that carries no sample set `pressureSource` and then counted zero mask-on samples over a
       denominator. One sample is what a mask-on count needs, so the count is the criterion here. */
    /* ∅ A CELL IS NOT A SAMPLE (Tern batch 137 F1). A header whose `digMin` equals its `digMax`
       makes the reader's scale 0/0, so `readEDF` writes NaN into every cell and marks the channel
       `calibrated:false`. The count above read the CELL count, so the lane passed as present, the
       mask-on scan found no sample over 0, and the session published `usageHours 0.000` beside
       `usageReason: null` and `maskOnLatencyReason: 'therapy-never-started'` — a therapy time of
       zero and a named cause, over a lane that measured nothing. A `0` is a legal pressure sample,
       so the criterion is finiteness and it is counted here once for every reader below. */
    var nFinitePress = 0;
    for (var pf = 0; pf < pressure.length; pf++) if (isFinite(pressure[pf])) nFinitePress++;
    var hasPressureSample = !!pressureSource && nFinitePress > 0;
    var pressureLaneUnusable = !!pressureSource && pressure.length > 0 && nFinitePress === 0;
    // which fact made it unusable: samples past the ceiling, or a lane that held no number at all
    var pressureLaneWhy = !pressureLaneUnusable ? null : pressCh.refused || 'pressure-lane-no-finite-sample';

    /* mask-on = a FINITE delivered pressure above 0 (Tern batch 172 F1). `Infinity > 0` passed the
       bare criterion, so a lane scaled out of range by its own header read as mask-on for every
       cell and the three pressure fields answered `NaN` from behind a length guard. */
    var maskOn = new Uint8Array(pressure.length);
    for (var i = 0; i < pressure.length; i++) maskOn[i] = isFinite(pressure[i]) && pressure[i] > 0 ? 1 : 0;
    var pressureMaskOn = pressureSource === 'BRP' ? [] : _filterBy(pressure, maskOn); // F8 — mask pressure is not set pressure
    /* ∅ A NaN IS NOT A SEALED MASK (Tern batch 137 F2). The same degenerate header on the leak
       lane filled it with NaN, and every reader below guarded on LENGTH: `largeLeakPct` divided a
       count of 0 by the cell count and published `0`, `leakSqi(0)` answered the perfect `1`, and the
       fusion sentence read that the leak was within the validity threshold. The mask-on filter now
       keeps the FINITE cells only, so a lane with no finite cell reaches every reader as empty and
       takes its own reason. A lane with some finite cells keeps its values, and the covered share
       travels beside them. */
    var leakPlaced = leakCh ? _laneParts(set.PLD, leakCh.fs, leakCh.data.length) : null;
    /* ∅ Tern #27447 — A MASK FROM THE BRP FILE PAIRS WITH THE LEAK BY CELL INDEX, so the pairing holds
       only while the parts of the two files stand at the same times. A gap in one file alone moves
       each later cell onto the wrong mask cell, and the share, the percentiles and the runs then all
       count the wrong cells. The test reads the parts, not the `EDF+D` flag: records that touch
       have no gap, and the same gap in the two files keeps the pairs. */
    var leakGap = leakPlaced && pressureSource === 'BRP' && !_samePlaces(leakPlaced, leakCh.fs, _laneParts(set.BRP, brpPress.fs, brpPress.data.length), brpPress.fs);
    var leakPair = _maskByTime(leak, leakCh ? leakCh.fs : null, maskOn, fs);
    if (leakGap) {
      leakPlaced = { parts: [], reason: 'leak-mask-gap-unpaired' };
      leakPair = { values: [], reason: leakPlaced.reason };
    }
    var leakRuns = _leakRuns(leak, leakCh ? leakCh.fs : null, maskOn, fs, leakPlaced);
    var leakMaskOnAll = leakPair.values;
    var leakMaskOn = leakMaskOnAll.filter(function (v) {
      return isFinite(v);
    });
    var leakLaneUnusable = !!(leak && leak.length > 0 && leakMaskOnAll.length > 0 && leakMaskOn.length === 0);
    /* ∅ CLH-1 F1 — THE SHARE'S DENOMINATOR IS A SPAN, AND A SESSION COUNT IS NOT ONE.
       `largeLeakPct` divides the finite mask-on leak CELLS above, and the only population that
       travelled beside it was `leakObservedSessions`, a count of sessions. 10 min of leak lane and
       7 h of leak lane therefore reached every surface as the same `1 of 1 session`, while the
       pressure and PB siblings beside them publish hours (`eveObservedHours`, `pbMaskOnHours`).
       A cell stands for one leak sample period, so the covered span is the cell count over the
       leak lane's OWN cadence — the `_cpPbOnMaskSec` rule: a run marks samples, a share needs
       cells. A lane that pairs sample for sample with the mask states no cadence of its own, so
       that case publishes null under its own token rather than borrowing the mask's rate. */
    var leakCellMs = leakCh && leakCh.fs > 0 && isFinite(leakCh.fs) ? 1000 / leakCh.fs : null;
    var leakMaskOnSec = leakMaskOn.length && leakCellMs != null ? +((leakMaskOn.length * leakCellMs) / 1000).toFixed(3) : null;
    var leakMaskOnSecReason = leakMaskOn.length && leakCellMs == null ? 'leak-cadence-unstated' : null;
    var usageHours =
      hasPressureSample && fsOk
        ? _countWhere(pressure, function (v) {
            return isFinite(v) && v > 0;
          }) /
          (fs * 3600)
        : null;
    /* The arm order names the upstream fact first: an absent LANE, then an empty FILE, then a lane
       the file carried with no sample in it. A reason token is a claim, and these three are the
       only claims this file supports. */
    var usageReason = !pressureSource
      ? brpRateAbsent
        ? 'no-sample-rate'
        : 'no-pressure-channel'
      : !fsOk
        ? 'no-sample-rate'
        : hasPressureSample
          ? null
          : pressureLaneUnusable
            ? pressureLaneWhy
            : hasRecords
              ? 'empty-pressure-lane'
              : 'no-records';
    // the index denominator: measured hours, or 0 when there is no measurement (every index → null)
    var idxHours = usageHours == null ? 0 : usageHours;

    // ── events from EVE; PB span from CSL ──
    var eveAll = eveEvents(set.EVE && set.EVE.annotations, t0Ms);
    var unknownAnn = unknownAnnotations([set.EVE && set.EVE.annotations, set.CSL && set.CSL.annotations]);
    /* The mask-on runs in wall-clock ms, hoisted here because the event partition below reads them
       and the session object republishes the same array. */
    var maskOnSpans = _cpMaskOnSpans(maskOn, fs, t0Ms);
    var evePart = _cpEventsInSpans(eveAll, maskOnSpans, t0Ms, fs);
    /* Tern batch 191 S3 — the INDEX reads the events the mask was on for, and the EXPORT keeps
       every event the device scored. An event outside the mask-on runs is still an observation: it
       leaves the denominator it does not belong to, and it stays in `events` and `nEvents`. The two
       other buckets travel as counts, so a reader can tell a quiet night from a night whose events
       the partition moved out of the index. */
    var events = eveAll;
    var eventsOnMask = evePart.known ? evePart.inside : eveAll;
    var nEventsOffMaskOn = evePart.known ? evePart.outside.length : null;
    var nEventsUnplaced = evePart.known ? evePart.unplaced.length : null;
    // `durSec` (line above) is the session envelope — it closes a PB span the recording cut short.
    var pbParts = periodicBreathingSpans(set.CSL && set.CSL.annotations, durSec, t0Ms);
    /* A CSL span with no stamp of its own is read as if its file started with the therapy file. */
    var pbClockReason =
      pbParts.intervals.length &&
      set.CSL.annotations.some(function (a) {
        return (a.class === 'Cheyne-Stokes' || a.class === 'PeriodicBreathing') && pbOnsetSec(a) != null && !(typeof a.tMs === 'number' && isFinite(a.tMs));
      })
        ? 'csl-clock-absent-session-start-used'
        : null;
    var pbSec = pbParts.sec;
    /* ∅ Tern batch 200 (244 M2) — the scored seconds the mask was actually on for. `maskOnSpans`
       above is this session's mask-on runs, so the clip and the event partition read one set. */
    var pbOn = _cpPbOnMaskSec(pbParts.intervals, maskOnSpans, t0Ms, fs);
    /* The measured mask-on seconds: `usageHours` counts the cells where pressure rose, and
       `maskOn` is that same test, so numerator and denominator describe one population. The runs
       runs mark the samples and the clip above covers the CELLS those samples stand for, so the
       two sides count one population exactly — see the note on `_cpPbOnMaskSec`. */
    var pbMaskOnSec = usageHours == null ? null : usageHours * 3600;
    // Did this session's device write a CSL lane AT ALL? (§3a — see periodicBreathingPct below.)
    /* A file that stopped before its first record scored nothing, so it is no scorer. A real file that
       found nothing still holds the record of its start. */
    var pbNoRecord = !!set.CSL && set.CSL.recordsRead === 0;
    var pbObserved = !!set.CSL && !pbNoRecord;
    /* ∅ AND DID IT WRITE AN EVE LANE AT ALL? Without this token a session that lost its EVE file
       scored `events: []`, so `nApnea` read 0 and the four indices below published `0.00` over a
       real `idxHours` — a measured-looking "no residual events tonight" for a night nobody scored.
       That is the strongest claim in the wrong direction this file can make.

       The discriminator is FILE PRESENCE, exactly as `pbObserved` above argues: whether the device
       wrote an EVE lane IS knowable from one session, so an EVE file that scored nothing keeps its
       real 0, and only the absent file answers `null`. `reraIndex` below stays on its own `nRE > 0`
       proxy, because RERA CAPABILITY is not knowable from one session. */
    var eveNoRecord = !!set.EVE && set.EVE.recordsRead === 0;
    var eveObserved = !!(set.EVE && set.EVE.annotations) && !eveNoRecord;
    var eveWhy = eveObserved ? null : eveNoRecord ? 'event-file-no-record' : 'no-eve-lane';
    /* Board #26395, which replaces batch 191 S3 — an event off the mask says nothing about the
       minutes on it. Those minutes had a scorer, and it found no event, so 0 is a measurement and
       the index keeps it. The count of the events off the mask stands beside the value on every
       surface, because a 0 alone reads as a quiet night. */
    var offSplit = _cpOffMaskSplit(evePart);
    var eveIndexable = eveObserved && idxHours > 0;

    // ── EPR delta + mode (CPAP fixed vs APAP variable) ──
    var eprDelta = null;
    if (eprCh && pressCh) {
      var diffs = [],
        // the pressure cell at the time of expiratory cell e; no pair without both rates
        step = eprCh.data.length === pressCh.data.length ? 1 : pressCh.fs / eprCh.fs;
      // ∅ an expiratory lane with no number in it gives no difference, and not a NaN median
      for (var e = 0; e < eprCh.data.length; e++) {
        var pAt = pressCh.data[Math.floor(e * step)];
        if (pAt > 0 && isFinite(eprCh.data[e])) diffs.push(pAt - eprCh.data[e]);
      }
      eprDelta = diffs.length ? +_p(diffs, 50).toFixed(1) : null;
    }
    var pressIqr = _iqr(pressureMaskOn); // still the reported `pressureRange` — an honest spread stat
    // mode is NO LONGER a bare-IQR cut (§F2 — it was measuring EPR, and flipped 57× on real data).
    // Minutes-scale envelope + a dead-band that returns null rather than guessing.
    var modeCls = classifyMode(pressureMaskOn, fs);
    var mode = modeCls.mode;
    /* Each lane pairs with the mask by TIME, as the leak lane does. A row number is a time only when
       both lanes have one rate: a flow-limitation lane at 1 Hz read 0 % over a mask at 0.5 Hz. */
    var onMask = function (ch, why) {
      return ch && ch.data ? _maskByTime(ch.data, ch.fs, maskOn, fs, why) : { values: [], reason: null };
    };
    var epapMaskOn = _finite(onMask(epapCh, 'epap-cadence-unpaired').values);
    var epap95 = epapMaskOn.length ? +_p(epapMaskOn, 95).toFixed(2) : null; // bilevel EPAP / EPR expiratory P95

    // ── ventilation, flow-limitation, snore ──
    /* ∅ The ventilation lanes keep their FINITE cells only, like the snore and flow-limitation lanes
       below: an all-NaN lane passed the `.length` guard and `_p`/`_iqr`/`_cov` published NaN. */
    var _finiteOnly = function (v) {
      return isFinite(v);
    };
    var rrPair = onMask(rrCh, 'resp-rate-cadence-unpaired');
    var tvUnit = volumeUnit(tvCh, 'tidal-volume');
    var tvPair = tvUnit.reason ? { values: [], reason: tvUnit.reason } : onMask(tvCh, 'tidal-volume-cadence-unpaired');
    var mvUnit = volumeUnit(mvCh, 'minute-vent');
    var mvPair = mvUnit.reason ? { values: [], reason: mvUnit.reason } : onMask(mvCh, 'minute-vent-cadence-unpaired');
    var rrMaskOnAll = rrPair.values;
    var tvMaskOnAll = tvPair.values.map(function (v) {
      return v * tvUnit.k;
    });
    var mvMaskOnAll = mvPair.values.map(function (v) {
      return v * mvUnit.k;
    });
    var rrMaskOn = rrMaskOnAll.filter(_finiteOnly);
    var tvMaskOn = tvMaskOnAll.filter(_finiteOnly);
    var mvMaskOn = mvMaskOnAll.filter(_finiteOnly);
    /* ∅ A NON-FINITE CELL IS NOT A LOW SNORE OR AN OPEN AIRWAY (Tern batch 191 S2). `onMask`
       keeps every mask-on cell, and an uncalibrated PLD lane writes cells that are all NaN. The
       guard below this read `.length` alone, so `_countWhere(v > 0.3)` counted none of them and
       `flowLimitedPct` published a measured-looking `0.00` over a lane that measured nothing. The
       leak lane already keeps the FINITE cells only (see `leakMaskOn` above), and these two lanes
       now do the same: a lane with no finite cell reaches every reader as empty and takes its own
       reason, and a lane with some finite cells keeps its values. */
    var snPair = onMask(snCh, 'snore-cadence-unpaired');
    var snMaskOnAll = snPair.values;
    var snMaskOn = snMaskOnAll.filter(function (v) {
      return isFinite(v);
    });
    var flPair = onMask(flCh, 'flow-limitation-cadence-unpaired');
    var flMaskOnAll = flPair.values;
    var flMaskOn = flMaskOnAll.filter(function (v) {
      return isFinite(v);
    });
    var snLaneUnusable = !!(snCh && snMaskOnAll.length > 0 && snMaskOn.length === 0);
    var flLaneUnusable = !!(flCh && flMaskOnAll.length > 0 && flMaskOn.length === 0);

    // ── breath detection from 25 Hz BRP Flow ──
    // §1.9: the rate needs the MEASURED window, so mask-on rides in with its own cadence.
    var flowCh = chan(set.BRP, 'Flow');
    var breath = detectBreaths(flowCh, durSec, { maskOn: maskOn, maskFs: fs });
    /* ∅ Tern batch 214 (256 F2) — AN ABSENT FLOW LANE NAMED NOTHING. `detectBreaths` answers a bare
       `null` for the one case it cannot describe from inside — the lane it was never handed — so the
       four breath numbers below read `null` beside no reason at all, which is the same em dash a
       reader sees for a refusal the detector DID name. The lane fact is knowable only here, where
       the channel set is in scope, so this road names it, as `leakReason` and `flowLimReason` name
       theirs. The detector keeps its `null` return, because every caller reads it for truthiness.
       An absent CHANNEL and a channel that carried an empty lane are different facts. */
    var flowLaneReason = breath ? null : !flowCh || !flowCh.data ? 'no flow channel' : 'flow lane is empty';

    // ── SA2 oximetry QC lane (self-gated) ──
    var oxi = oximetryLane(set.SA2, durSec);

    // ── assemble metric surface ──
    var aCount = function (t) {
      return eventsOnMask.filter(function (x) {
        return x.type === t;
      }).length;
    };
    var nApnea = aCount('OA') + aCount('CA') + aCount('H') + aCount('UA'); // UA = device-scored untyped apnea, counted toward AHI (kept out of the OA/CA split)
    /* F8 — no pressure lane at all is unknown, not "never". The onset index is computed here so
       that both the latency and its reason read the same scan. */
    /* ∅ A CORRELATION OVER A CONSTANT LANE IS UNDEFINED, NOT ZERO. `_pearson` divides by
       the product of the two spreads, so a fixed-pressure night — every CPAP-mode night — made
       `da` zero and published `NaN`, which `JSON.stringify` writes as `null`. The lane was already
       guarded for LENGTH and never for VARIANCE. Row
       `2026-11-15-cpapdex-computemetrics-nan-panel-on-empty-lanes`.
       The scan now sits in `_snPressCorr`, which the POOLED site reads too, so one absence cannot
       wear two different reasons at the two layers. It also splits the n < 3 refusal out of
       `no-lane-variance`, which this site borrowed for it. Row
       `2026-11-16-cpapdex-nulls-the-snore-pressure-correlation-with-no-reason`. */
    var pressOnset = -1;
    if (pressureSource) {
      for (var oi = 0; oi < pressure.length; oi++)
        if (pressure[oi] > 0) {
          pressOnset = oi;
          break;
        }
    }
    /* Each pair is one instant. The two lists above drop their absent cells separately, so position k
       of one list is position k of the other only when no cell is absent and both rates are equal. */
    var snAt = [],
      prAt = [];
    if (snCh && snMaskOn.length && pressureMaskOn.length)
      for (var si = 0; si < snCh.data.length; si++) {
        var pi = snCh.data.length === maskOn.length ? si : Math.floor((si * fs) / snCh.fs);
        if (pi < maskOn.length && maskOn[pi] && isFinite(snCh.data[si])) {
          snAt.push(snCh.data[si]);
          prAt.push(pressure[pi]);
        }
      }
    var snPress = _snPressCorr(snAt, prAt, false);
    var metrics = {
      // Usage & Adherence
      usageHours: usageHours == null ? null : +usageHours.toFixed(3),
      compliancePct: null, // longitudinal (buildLongitudinal)
      /* ∅ A LATENCY OVER A LANE THAT NEVER ROSE WAS NEVER MEASURED. The old arm answered
         `NaN`, and `JSON.stringify` writes `NaN` as `null`, so the absence became visible only at
         the export boundary and never inside the node. The F8 note above already named this lane
         (`maskOnLatency NaN`, `medianPressure NaN`) for a set that lost its PLD file, and the
         note records real nights that did. The reason now leaves the node, as `usageReason` and
         `pbObserved` do. Row `2026-11-15-cpapdex-computemetrics-nan-panel-on-empty-lanes`. */
      maskOnLatency: pressOnset === -1 || !fsOk ? null : +(pressOnset / (fs * 60)).toFixed(2),
      /* ∅ `therapy-never-started` IS A HUMAN FACT, so only a lane with a sample in it may carry
         that reason. An empty lane and a file with no record each name themselves instead. */
      /* ∅ (Tern batch 137 F1) — a lane the file carried with no finite cell never started and never
         failed to start: the question is unanswerable, and it takes its own token. */
      maskOnLatencyReason:
        pressOnset !== -1
          ? null
          : !pressureSource
            ? 'no-pressure-lane'
            : hasPressureSample
              ? 'therapy-never-started'
              : pressureLaneUnusable
                ? pressureLaneWhy
                : hasRecords
                  ? 'empty-pressure-lane'
                  : 'no-records',
      // Pressure
      /* ∅ A PERCENTILE OVER AN EMPTY LANE IS NOT A PRESSURE. `_p` answers `NaN` over no
         sample and `_iqr` subtracts two of them. The F8 note above leaves `pressureMaskOn` EMPTY
         BY DESIGN for a BRP-sourced set, so those three lanes published a NaN panel that reads as
         `null` only after `JSON.stringify`. Every other lane of this object already guards on its
         own length. Row `2026-11-15-cpapdex-computemetrics-nan-panel-on-empty-lanes`. */
      medianPressure: pressureMaskOn.length ? +_p(pressureMaskOn, 50).toFixed(2) : null,
      p95Pressure: pressureMaskOn.length ? +_p(pressureMaskOn, 95).toFixed(2) : null,
      // ∅ L2 — one sample gives an IQR of exactly 0, which reads as a measured spread.
      pressureRange: pressureMaskOn.length > 1 ? +pressIqr.toFixed(2) : null,
      maskOnReason: pressureMaskOn.length
        ? null
        : pressureSource === 'BRP'
          ? 'pressure-source-brp'
          : // ∅ Tern batch 172 F1 — the lane fact before the mask, as `usageReason` above orders them.
            pressureLaneUnusable
            ? pressureLaneWhy
            : 'no-mask-on-pressure-sample',
      // the EPR-immune, minutes-scale spread the mode call is actually made on (§F2). Surfaced so a
      // consumer can see WHY mode is CPAP/APAP/null instead of trusting a bare label.
      pressureEnvIqr: modeCls.envIqr,
      eprDelta: eprDelta,
      epap95: epap95,
      mode: mode,
      // Residual events (device-scored EVE — top tier). `eveObserved` guards all four: see its
      // definition above for why file presence, and not an event count, is the discriminator.
      residualAHI: eveIndexable ? +(nApnea / idxHours).toFixed(2) : null,
      obstructiveIndex: eveIndexable ? +(aCount('OA') / idxHours).toFixed(2) : null,
      centralIndex: eveIndexable ? +(aCount('CA') / idxHours).toFixed(2) : null,
      hypopneaIndex: eveIndexable ? +(aCount('H') / idxHours).toFixed(2) : null,
      eveObserved: eveObserved,
      /* Tern batch 191 S3 — the two counts the partition dropped, so a reader can tell a quiet
         night from a night whose events all fell outside the mask-on runs. Both read `null` when
         the runs are unknown, because 0 outside an unknown set of runs is not "none". */
      nEventsOffMaskOn: nEventsOffMaskOn,
      nAhiOffMaskOn: offSplit.ahi,
      nReraOffMaskOn: offSplit.rera,
      nEventsUnplaced: nEventsUnplaced,
      nAnnotationsUnknown: unknownAnn.n,
      annotationsUnknownTexts: unknownAnn.texts,
      /* ∅ The reason a consumer reads beside the four nulls above. An absent lane and
         an unmeasured denominator are two different absences, so each names itself. */
      residualAHIReason: !eveObserved ? eveWhy : !(idxHours > 0) ? 'no-usage-hours' : null,
      /* MULTINIGHT-CORPUS-FINDINGS-FOLLOWUPS §3, CORRECTED by board #13986. The AirSense EVE
         vocabulary is `Central Apnea · Hypopnea · Obstructive Apnea · Arousal · Recording starts`.
         This comment once read that list as "the device does not score RERA at all". That was wrong:
         `Arousal` IS the device's RERA. Its own daily summary counts those events as the RERA index
         (STR.edf `RIN`), and CPAP Clarity and OSCAR both show them as RERA. The reader dropped the
         text as 'Unclassified', so `aCount('RE')` never saw one, and the old `0.00` was a count of a
         lost label, not a measurement. `CpapEdf.classifyAnnotation` now maps `Arousal` to 'RERA'.

         The `nRE > 0` guard stays. A session with no RERA annotation still reads `null`, because one
         session's annotations cannot show that its device scores RERA. That loses a true zero on a
         night where the device scored none; whether the STR day record may restore that zero is a
         separate, open question. The multi-night sibling below pools sessions and can say more. */
      reraIndex: idxHours > 0 && aCount('RE') > 0 ? +(aCount('RE') / idxHours).toFixed(2) : null,
      /* §7 (DEEP-AUDIT-2026-07-14) intended "null on absence" — but the guard it shipped was
         `durSec > 0`, which is the DENOMINATOR, not the channel. So a night whose CSL file never
         existed still published a measured-looking `0.00`, indistinguishable from a night the
         device scored and found clean. Measured on the synthetic set: CSL present with a 120 s
         episode → 20; CSL present, no episode → 0; **CSL file deleted → 0**. Periodic breathing is
         a heart-failure signal, so that is a manufactured NEGATIVE finding — bug class 3a, and the
         `reraIndex` comment directly above cites this very metric as the precedent for the
         discipline it was not itself following.

         The discriminator is FILE PRESENCE, deliberately not `pbSec > 0`. Unlike RERA capability —
         unknowable from one session, hence its `nRE > 0` proxy — whether the device wrote a CSL
         lane IS knowable, so a genuine scored zero stays a real 0 and only true absence goes null.
         A CSL file with an empty annotation list is a MEASUREMENT (the device scored, found
         nothing); only the missing file is absence of evidence. */
      /* ∅ Tern batch 200 (244 M2) — THE SHARE DIVIDED BY THE RECORD, NOT BY THE THERAPY. `durSec`
         is the session's wall envelope, so a night with four mask-on hours inside a nine-hour
         record reported its periodic breathing over nine, and every sibling lane share beside it
         (leak, flow limitation, snore) already divides by the mask-on cells. CQ-1 #7053 moved
         those and left this one.

         The numerator moves with the denominator. Dividing the whole scored span by the mask-on
         seconds would publish over 100 % for a session whose PB sat after the mask came off, so
         the span is clipped to the same runs the denominator counts, and the remainder travels in
         `pbSecOffMaskOn` rather than being dropped in silence.

         The three absences are different facts: a device that wrote no CSL lane scored nothing,
         an unknown set of mask-on runs cannot place a span, and a session with no mask-on second
         has no denominator. None of the three is a share. */
      periodicBreathingPct: pbObserved && pbOn.known && pbOn.sec != null && pbMaskOnSec != null && pbMaskOnSec > 0 ? +((pbOn.sec / pbMaskOnSec) * 100).toFixed(2) : null,
      periodicBreathingPctReason: !pbObserved
        ? pbNoRecord
          ? 'csl-file-no-record'
          : 'no-csl-lane'
        : !pbOn.known
          ? 'mask-on-runs-unknown'
          : pbMaskOnSec == null
            ? 'no-usage-hours'
            : !(pbMaskOnSec > 0)
              ? 'no-mask-on-second'
              : null,
      /* The numerator, its remainder and its denominator, so a reader can recompute the share and
         see what left it. `pbSecUnplaced` holds the scored seconds that state a length and no
         place, which belong to neither side. */
      pbMaskOnSec: pbOn.known ? pbOn.sec : null,
      pbSecOffMaskOn: pbOn.known ? pbOn.offSec : null,
      pbSecUnplaced: pbParts.secUnplaced,
      pbClockReason: pbClockReason,
      pbDenomSec: pbMaskOnSec == null ? null : +pbMaskOnSec.toFixed(3),
      pbObserved: pbObserved,
      // Leak (converted to L/min)
      /* ∅ The lane's PRESENCE is not a sample: `leak` alone passed an empty `leakMaskOn`
         into `_p`, which answers `NaN`. The `maxLeak` sibling below guards on the length.
         Row `2026-11-15-cpapdex-computemetrics-nan-panel-on-empty-lanes`. */
      medianLeak: leak && leakMaskOn.length ? +_p(leakMaskOn, 50).toFixed(2) : null,
      p95Leak: leak && leakMaskOn.length ? +_p(leakMaskOn, 95).toFixed(2) : null,
      /* ∅ A MAXIMUM OVER NO SAMPLE IS NOT A ZERO LEAK. `Math.max` over the planted `[0]`
         published a measured peak of `0.00` L/min for a session whose mask was never on, which
         reads as the best seal the device can record. The pooled sibling below already answers
         `L.length ? … : null`. Row
         `2026-11-15-cpapdex-session-maxleak-zero-from-no-mask-on-sample`. */
      maxLeak: leak && leakMaskOn.length ? +_cpMaxOf(leakMaskOn).toFixed(2) : null,
      largeLeakPct: leakMaskOn.length
        ? +(
            (_countWhere(leakMaskOn, function (v) {
              return v > 24;
            }) /
              leakMaskOn.length) *
            100
          ).toFixed(2)
        : null,
      leakCV: leak ? _leakCV(leakMaskOn) : null,
      /* ∅ CLH-1 F1 — the share's own window, in the spelling of `pbMaskOnHours`. The seconds
         stay beside the hours so a reader can recompute the span the cells cover. */
      leakMaskOnSec: leakMaskOnSec,
      leakMaskOnHours: leakMaskOnSec == null ? null : +(leakMaskOnSec / 3600).toFixed(3),
      /* The span's own absence, which is NOT the share's: a lane with cells and no stated cadence
         publishes a share and no hours, so it cannot borrow `leakReason` (which reads `null`
         there). A lane with no cell at all leaves this null and `leakReason` states why. */
      leakMaskOnHoursReason: leakMaskOnSecReason,
      /* ∅ FOUR FACTS, FOUR TOKENS (Tern batch 111 A2, A3). A refused unit is not an absent lane,
         and a lane that holds no sample is not a mask that never came on — 300 mask-on pressure
         samples beside an empty leak lane read `no-mask-on-leak-sample`, which blames the mask for
         the lane's absence. */
      leakReason: !leak
        ? leakUnitWhy || 'no-leak-lane'
        : !leak.length
          ? 'leak-lane-empty'
          : leakMaskOn.length
            ? null
            : leakPair.reason
              ? leakPair.reason
              : leakLaneUnusable
                ? 'leak-lane-no-finite-sample'
                : 'no-mask-on-leak-sample',
      // Ventilation
      respRateMedian: rrMaskOn.length ? +_p(rrMaskOn, 50).toFixed(1) : null,
      respRateRange: rrMaskOn.length ? +_iqr(rrMaskOn).toFixed(1) : null,
      tidVolMedian: tvMaskOn.length ? +_p(tvMaskOn, 50).toFixed(2) : null,
      minVentMedian: mvMaskOn.length ? +_p(mvMaskOn, 50).toFixed(2) : null,
      minVentStability: mvMaskOn.length ? +_cov(mvMaskOn).toFixed(1) : null,
      // Flow limitation
      flowLimMean: flMaskOn.length ? +_mean(flMaskOn).toFixed(3) : null,
      flowLimitedPct: flMaskOn.length
        ? +(
            (_countWhere(flMaskOn, function (v) {
              return v > 0.3;
            }) /
              flMaskOn.length) *
            100
          ).toFixed(2)
        : null,
      /* The lane's absence, its emptiness, a lane of only non-finite cells and a mask that was
         never on while it ran are four different facts, so each takes its own token. */
      flowLimReason: !flCh
        ? 'no-flow-limitation-lane'
        : !flCh.data || !flCh.data.length
          ? 'flow-limitation-lane-empty'
          : flMaskOn.length
            ? null
            : flPair.reason
              ? flPair.reason
              : flLaneUnusable
                ? 'flow-limitation-lane-no-finite-sample'
                : 'no-mask-on-flow-limitation-sample',
      // Snore
      snorePct: snMaskOn.length
        ? +(
            (_countWhere(snMaskOn, function (v) {
              return v > 0.2;
            }) /
              snMaskOn.length) *
            100
          ).toFixed(2)
        : null,
      snoreReason: !snCh
        ? 'no-snore-lane'
        : !snCh.data || !snCh.data.length
          ? 'snore-lane-empty'
          : snMaskOn.length
            ? null
            : snPair.reason
              ? snPair.reason
              : snLaneUnusable
                ? 'snore-lane-no-finite-sample'
                : 'no-mask-on-snore-sample',
      snorePressureCorr: snPress.r,
      snorePressureCorrReason: snPress.reason,
      // Breath detection (flow-derived — validates device RespRate)
      breathCount: breath ? breath.breathCount : null,
      breathRate: breath ? breath.breathRate : null,
      // §1.9 — the MEASURED window this session's rate was divided by, so the night-level pool can
      // sum mask-on seconds instead of re-deriving a wall duration.
      breathMaskOnSec: breath ? breath.breathMaskOnSec : null,
      ieRatio: breath ? breath.ieRatio : null
    };
    /* ∅ THE DETECTOR'S REASON REACHED NO READER (Tern batch 111 A1). `detectBreaths` has written
       `breathRateReason` since the rate guard landed, and this block copied the four numbers and
       dropped it, so the tile that reads `metrics.breathRateReason` drew the same em dash for a
       refusal and for a session with no flow channel. Both keys are conditional, like `usageReason`
       above, so a measured session's export does not move. */
    /* A dropout annotates: the share of the mask-on leak cells that carried a number, written only
       when it is not all of them, so a measured session's export does not move. */
    if (leakMaskOnAll.length && leakMaskOn.length < leakMaskOnAll.length) metrics.leakFiniteShare = +(leakMaskOn.length / leakMaskOnAll.length).toFixed(3);
    if (breath && breath.breathRateReason) metrics.breathRateReason = breath.breathRateReason;
    // ∅ 256 F2 — the detector's own reason wins, and the lane reason covers the call it refused to take.
    else if (flowLaneReason) metrics.breathRateReason = flowLaneReason;
    /* The sign travels in each session, `expected` included, so an export without the key is an older
       export and not a session that passed. A session the detector refused has no sign to state. */
    var signed = breath && 'flowSign' in breath ? breath : null; // an early return of the detector carries no sign
    metrics.flowSign = signed ? signed.flowSign : null;
    metrics.flowSignReason = signed ? signed.flowSignReason : metrics.breathRateReason || 'flow-sign-no-breaths';
    if (breath && breath.breathFiniteShare != null) metrics.breathFiniteShare = breath.breathFiniteShare;
    // F8 — say WHERE the pressure lane came from only when it is not the usual one, and WHY usage is
    // unknown only when it is: a PLD-backed session's export is byte-identical to before.
    if (pressureSource === 'BRP') metrics.pressureSource = 'BRP';
    if (usageReason) metrics.usageReason = usageReason;
    /* ∅ A SPREAD NEEDS TWO SAMPLES (Tern batch 118 L2) — conditional, like the keys above, so a
       session that measured a spread keeps its export bytes. */
    if (pressureMaskOn.length === 1) metrics.pressureRangeReason = 'too-few-pressure-samples';
    /* ∅ Tern batch 172 F1 — the three pressure fields are null here, so the panel carries the lane
       token beside them rather than leaving `maskOnReason` to explain a pressure it never read. */
    if (!pressureMaskOn.length && pressureLaneUnusable) metrics.pressureRangeReason = pressureLaneWhy;
    /* ∅ A ventilation lane of mask-on cells with no finite value names itself. Conditional, so a
       measured session's export does not move. */
    if (rrMaskOnAll.length && !rrMaskOn.length) metrics.respRateReason = 'resp-rate-lane-no-finite-sample';
    if (rrPair.reason) metrics.respRateReason = rrPair.reason;
    if (tvPair.reason) metrics.tidVolReason = tvPair.reason;
    if (mvPair.reason) metrics.minVentReason = mvPair.reason;
    if (tvMaskOnAll.length && !tvMaskOn.length) metrics.tidVolReason = 'tidal-volume-lane-no-finite-sample';
    if (mvMaskOnAll.length && !mvMaskOn.length) metrics.minVentReason = 'minute-vent-lane-no-finite-sample';

    var sqi = leakSqi(metrics);
    return {
      t0Ms: t0Ms,
      /* ∅ An unreadable record duration leaves the WALL span absent. `t0Ms + null * 1000` is `t0Ms`
         and `+(null / 60).toFixed(1)` is `0`, so both fields would publish a zero-length session. */
      endMs: durSec == null ? null : t0Ms + durSec * 1000, // WALL duration (for off-mask gap math)
      durMin: durSec == null ? null : +(durSec / 60).toFixed(1),
      /* ∅ Tern batch 180 (189 A2) — THE MASK-ON RUNS INSIDE THE WALL SPAN, and the minutes of that
         span the mask was off. Every consumer that drew coverage from `endMs − t0Ms` painted an
         in-session mask-off stretch as therapy. `maskOffMin` is the span minus the pooled mask-on
         time, so it is a measured figure and it is null whenever either side is absent. */
      maskOnSpans: maskOnSpans,
      // a run ends AT its last sample, and that sample stands for one cell of this length
      maskOnCellMs: maskOnSpans ? 1000 / fs : null,
      maskOffMin: durSec == null || usageHours == null ? null : +Math.max(0, durSec / 60 - usageHours * 60).toFixed(1),
      usageHours: usageHours == null ? null : +usageHours.toFixed(3),
      mode: mode,
      fname: meta.fname || null,
      /* ∅ A file that carried no record has no tail to call partial or whole, so the flag is null. */
      truncated: hasRecords ? !!_setCutFile(set) : null,
      cutFile: hasRecords ? _setCutFile(set) : null,
      // how this part ended, from the headers of its files; a file with no record says nothing
      ending: hasRecords ? _setEnding(set) : null,
      recordsRead: therapy.recordsRead,
      numRecords: therapy.numRecords,
      metrics: metrics,
      respRateSeries: _respRateSeries(rrCh, maskOn, fs, t0Ms),
      pulseSeries: _pulseSeries(chan(set.SA2, 'Pulse'), set.SA2 && set.SA2.clock ? set.SA2.clock.t0Ms : null),
      oximetry: oxi,
      events: events,
      pbSec: pbSec,
      // CPAP-L5 — WHERE each span sits, so the event writer stamps the span and not the session.
      pbSpans: pbParts.intervals.map(function (iv) {
        return { onsetSec: iv.a, durSec: iv.b - iv.a };
      }),
      pbClockReason: pbClockReason,
      pbSecUnplaced: pbParts.secUnplaced,
      // #23229 text 1 — WHERE each large-leak run sits, so the event writer stamps the leak.
      leakRuns: leakRuns.runs,
      leakRunsReason: leakRuns.reason,
      sqi: sqi,
      /* ∅ Shrike 1920 A1 — a session with no EVE lane scored nothing, so it has no count. `events`
         reads [] there, and the row printed "0 events" for a night nobody scored. An EVE file
         that scored nothing keeps its real 0. */
      nEvents: eveObserved ? events.length : null,
      // pooled raw for night-level recompute (kept lightweight: mask-on slices only).
      // The ventilation / flow-limitation / snore lanes ride here too so nightMetrics()
      // can pool them exactly the way it pools pressure and leak — before this they were
      // computed per session and then DROPPED, so no ventilation variable ever reached
      // the ganglior bus (CPAP-REAL-CORPUS-2026-07-11-BRIEF §F1).
      _pool: {
        lanesHeld: _cpLanesHeld(set),
        pressureMaskOn: pressureMaskOn,
        epapMaskOn: epapMaskOn,
        leakMaskOn: leakMaskOn,
        usageHours: usageHours,
        /* ∅ The night pools these counts, so the token travels with them: without it a session
           that lost its EVE file contributed 0 events and its full hours, and the night's indices
           read a diluted rate as a measurement (#11412 row 3). */
        eveObserved: eveObserved,
        eveReason: eveWhy,
        // the events behind the counts below, so the night can see one event that two sessions hold
        eventsOnMask: eventsOnMask,
        eventsOffMask: evePart.outside,
        nApnea: nApnea,
        nOA: aCount('OA'),
        nCA: aCount('CA'),
        nH: aCount('H'),
        nUA: aCount('UA'), // untyped device-scored apnea — already folded into nApnea, kept out of the OA/CA split
        nRE: aCount('RE'),
        // Tern batch 191 S3 — the dropped count travels, so the night can state it too.
        nEventsOffMaskOn: nEventsOffMaskOn,
        nAhiOffMaskOn: offSplit.ahi,
        nReraOffMaskOn: offSplit.rera,
        nAnnotationsUnknown: unknownAnn.n,
        annotationsUnknownTexts: unknownAnn.texts,
        pbSec: pbSec,
        /* ∅ Tern batch 200 (244 M2) — the night recomputes the share, so both halves travel: the
           clipped numerator and the mask-on denominator the session divided by. `null` on either
           side leaves the night's share, as the session's does. */
        pbMaskOnSec: pbOn.known ? pbOn.sec : null,
        pbDenomSec: pbMaskOnSec == null ? null : pbMaskOnSec,
        pbSecOffMaskOn: pbOn.known ? pbOn.offSec : null,
        pbClockReason: pbClockReason,
        // The session's own token, so the night names the set it met instead of guessing one.
        pbPctReason: !pbObserved
          ? pbNoRecord
            ? 'csl-file-no-record'
            : 'no-csl-lane'
          : !pbOn.known
            ? 'mask-on-runs-unknown'
            : pbMaskOnSec == null
              ? 'no-usage-hours'
              : !(pbMaskOnSec > 0)
                ? 'no-mask-on-second'
                : null,
        pbObserved: pbObserved,
        /* ∅ CX-2 C1 — the LANE facts, which the mask-on slices beside them cannot answer: an
           empty slice reads the same whether the device wrote no leak channel at all or wrote one
           the mask was never on for. The night's reasons below distinguish the two, and they can
           only do that if the fact travels here. */
        leakLane: !!leak,
        /* ∅ CLH-1 F1 — the span travels on the POOL, because a field on `metrics` alone never
           reaches `nightMetrics` (the `breathMaskOnSec` note below states the same mechanism).
           The night sums these, so the level the UI draws answers in hours too. */
        leakMaskOnSec: leakMaskOnSec,
        leakMaskOnSecReason: leakMaskOnSecReason,
        pressureLane: pressureSource,
        durSec: durSec,
        rrMaskOn: rrMaskOn,
        tvMaskOn: tvMaskOn,
        mvMaskOn: mvMaskOn,
        snMaskOn: snMaskOn,
        flMaskOn: flMaskOn,
        /* The night names the SESSION's own token, so the token has to travel on the pool. A pool
           a caller hands over carries neither, and the night then reads `unstated`. */
        snoreReason: metrics.snoreReason,
        flowLimReason: metrics.flowLimReason,
        breathCount: breath ? breath.breathCount : null,
        /* ∅ 256 F2 — and the reason travels with them, for the reason the note below states: a
           field on `metrics` alone never reaches `nightMetrics`, so the night read `unstated` for
           an absence every session in it had named. */
        breathRateReason: metrics.breathRateReason != null ? metrics.breathRateReason : null,
        /* §1.9 — the pool is a SEPARATE lightweight object from `metrics`, so a per-session field
           added to `metrics` alone never reaches `nightMetrics`. The night-level breathRate reads
           HERE, so the measured denominator has to travel here too; adding it to `metrics` and not
           to `_pool` is what made the mask-off twin report null with maskOnSec 0. */
        breathMaskOnSec: breath ? breath.breathMaskOnSec : null,
        ieRatio: breath ? breath.ieRatio : null,
        flowSign: metrics.flowSign,
        flowSignReason: metrics.flowSignReason,
        eprDelta: eprDelta,
        maskOnLatency: metrics.maskOnLatency,
        mode: mode,
        pressureEnvIqr: modeCls.envIqr,
        /* ∅ THE NIGHT LAYER NAMED ONE CAUSE FOR EVERY ABSENT USAGE. `nightMetrics` wrote a
           literal `no-pressure-channel` whenever any session's usage read null, so a file that
           carries a pressure lane and no record published a sentence about a lane it holds. The
           comment above states the mechanism: a field on `metrics` alone never reaches the night.
           The token travels here, and the night reports the set it actually met. */
        usageReason: usageReason,
        /* ∅ Tern batch 161 F1 — the SESSION's own leak token, on the same argument the usage token
           above makes. The night picked from two pooled booleans, so a session whose lane stated no
           unit (`leak-unit-unstated`) reported `no-leak-lane`, and a mask-on session with no lane
           reported `no-mask-on-leak-sample`. Both are facts the file does not support. */
        leakReason: metrics.leakReason,
        /* ∅ Tern batch 172 F1 — the pressure LANE fault, which an empty pooled slice cannot answer:
           a lane of cells with no number reads the same as a mask that never came on. */
        pressureLaneNoFinite: pressureLaneUnusable,
        pressureLaneWhy: pressureLaneWhy,
        // SIGNAL-QUALITY-TABLE-2026-11-14 §7 — read by `cpapSignalQuality` alone, so no light export carries it.
        sq: cpSqCensus(set, durSec)
      }
    };
  }

  /* ════════════════════════════════════════════════════════════════════════
   SIGNAL QUALITY — the shared table's seventh adopter
   (SIGNAL-QUALITY-TABLE-2026-11-14 §7)
   ════════════════════════════════════════════════════════════════════════ */
  /* THE SPINE, RESOLVED AT CALL TIME, as `ppgdex-dsp.js` does it: a module-scope alias would oblige
     every realm that merely LOADS this file to carry `sq-table.js`, and only a rich export and the
     page ask for the table. A realm without the file throws here, by name. */
  function _sqSpine() {
    var S = typeof SQTable !== 'undefined' ? SQTable : undefined;
    if (!S) throw new Error('sq-table.js is absent from this realm, so no signal-quality fact can be computed here (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4)');
    return S;
  }
  function _sqCell(value, unit, reason, extra) {
    return _sqSpine().sqCell(value, unit, reason, extra);
  }

  /* THE FLATLINE LIMITS, one for each lane that has a right one. Basis, measured 2026-12-19 on 79
     real sessions of one AirSense 11 (37.8 M flow samples, zeros included): the longest run of one
     unchanged value was 0.8 s in the flow and 2.3 s in the mask pressure. Each limit is about twice
     the longest run seen. One machine and one user is a thin basis, so the cell prints its limit and
     the longest run beside the share.
     The set pressure and the leak carry NO limit, because a constant lane is a legal one there: the
     same sessions held one set pressure for up to 2,400 s, and 81 % of the leak samples read 0. */
  var CP_SQ_LANES = [
    { key: 'flow', set: 'BRP', names: ['Flow'], stream: 'airflow:flow', what: 'mask airflow', flatSec: 2, rail: 'both' },
    { key: 'maskPressure', set: 'BRP', names: ['Press', 'MaskPress'], stream: 'pressure:mask', what: 'mask pressure, sampled with the airflow', flatSec: 5, rail: 'high' },
    { key: 'pressure', set: 'PLD', names: ['Press', 'MaskPress'], stream: 'pressure:delivered', what: 'delivered pressure', flatSec: null, rail: 'high' },
    { key: 'leak', set: 'PLD', names: ['Leak'], stream: 'airflow:leak', what: 'mask leak', flatSec: null, rail: 'high' },
    { key: 'spo2', set: 'SA2', names: ['SpO2'], stream: 'oximetry:spo2', what: 'blood oxygen of the oximeter on the machine', flatSec: null, rail: null },
    { key: 'pulse', set: 'SA2', names: ['Pulse'], stream: 'oximetry:pulse', what: 'pulse rate of the oximeter on the machine', flatSec: null, rail: null }
  ];
  /* ONE PASS OVER THE SAMPLES AS THE FILE HELD THEM, for each lane of one session. It counts and it
     changes nothing. The raw lanes live in `buildSessionFromEdf` alone, so the counts travel on the
     pool and the night adds them up.

     `heldSec` is the time that carried a reading: a finite sample, and for the two oximeter lanes a
     reading inside the range this node accepts. The machine writes −1 while no oximeter is plugged
     in, so that lane exists, runs for the whole session and holds no reading at all.

     `declaredSec` is the record count the header declares, so a file the power loss cut short covers
     less than its envelope. A count of −1 declares nothing, and the records read stand in for it. */
  function cpSqCensus(set, sessionSec) {
    var lanes = {};
    CP_SQ_LANES.forEach(function (L) {
      var rec = set && set[L.set],
        ch = null;
      for (var i = 0; i < L.names.length && !ch; i++) ch = chan(rec, L.names[i]);
      var data = ch && ch.data;
      if (!data || !data.length) {
        lanes[L.key] = null;
        return;
      }
      var fs = ch.fs > 0 && isFinite(ch.fs) ? ch.fs : null;
      var nRec = rec.numRecords > 0 ? Math.max(rec.numRecords, rec.recordsRead || 0) : rec.recordsRead; // absence-ok: the larger of two counts, and an absent one cannot be it
      var half = ch._scale != null && isFinite(ch._scale) ? Math.abs(ch._scale) / 2 : null;
      var top = half != null && ch.physMax != null && isFinite(ch.physMax) ? ch.physMax - half : null;
      var bottom = half != null && ch.physMin != null && isFinite(ch.physMin) ? ch.physMin + half : null;
      var valid =
        L.key === 'spo2'
          ? _spo2Valid
          : L.key === 'pulse'
            ? function (v) {
                return isFinite(v) && v >= SELFGATE.PULSE_MIN && v <= SELFGATE.PULSE_MAX;
              }
            : isFinite;
      var c = /** @type {any} */ ({ samples: data.length, finite: 0, held: 0, atTop: 0, atBottom: 0, flatSamples: 0, flatRuns: 0, longestSteadySec: null });
      var need = L.flatSec != null && fs != null ? L.flatSec * fs : null;
      var run = 0,
        longest = 0;
      for (var j = 0; j <= data.length; j++) {
        var v = j < data.length ? data[j] : NaN;
        if (run && v === data[j - 1]) run++;
        else {
          if (run > longest) longest = run;
          if (need != null && run >= need) {
            c.flatRuns++;
            c.flatSamples += run;
          }
          run = isFinite(v) ? 1 : 0;
        }
        if (!isFinite(v)) continue;
        c.finite++;
        if (valid(v)) c.held++;
        if (top != null && v >= top) c.atTop++;
        if (bottom != null && v <= bottom) c.atBottom++;
      }
      c.fs = fs;
      c.longestSteadySec = fs != null && c.finite ? longest / fs : null;
      c.heldSec = fs != null ? c.held / fs : null;
      c.declaredSec = rec.recDurSec > 0 && isFinite(rec.recDurSec) && nRec > 0 ? nRec * rec.recDurSec : null;
      c.top = top != null ? ch.physMax : null;
      c.bottom = bottom != null ? ch.physMin : null;
      c.dim = ch.dim || null;
      // `EDF+D` lets time pass between two records, and the record count cannot see how much
      c.discontinuous = rec.continuity === 'D';
      lanes[L.key] = c;
    });
    return { sessionSec: sessionSec != null && isFinite(sessionSec) ? sessionSec : null, lanes: lanes };
  }

  /* A NIGHT THAT CAME BACK FROM AN EXPORT HOLDS NO SAMPLE CENSUS, so no cell exists for it. The caller
     gets `null` and prints this sentence, never a table of invented absences. */
  var CPAP_SQ_NO_CENSUS = 'no-census: this night carries no sample census, because it came from an export and not from the files of the machine';

  /* §3b — THE ONE COMPANION THIS NODE READS. The box also keeps two therapy logs, and the box alone
     reads them: what they settle reaches this node inside the clock companion. */
  var CP_SQ_SIDECARS = [{ key: 'CPAPCLOCK', file: 'Tepna_CPAPCLOCK.json', label: 'Clock offset of the machine', lane: 'clock' }];
  var _CP_SQ_LANES_READ = {
    clock: function (r) {
      var al = r.clockAlignment;
      if (al && al.source) return { state: 'read', reason: null };
      return {
        state: 'absent',
        reason:
          al && al.reason === 'no-companion-covers-session'
            ? 'a clock companion reached this node and its window covers no session of this night, so the times stay on the clock of the machine'
            : 'no clock companion reached this node with this night, so the times stay on the clock of the machine'
      };
    }
  };

  /* ── THE TEN FACTS OF EACH CHANNEL (§3) ───────────────────────────────────────────────────────────
     Each cell that holds no number names its reason and its state (board #9467): `failed` draws with
     the reason, and `not-applicable` is a fact that cannot exist here. */
  function cpapSignalQuality(night) {
    var ses = ((night && night.sessions) || [])
      .map(function (s) {
        return s && s._pool && s._pool.sq;
      })
      .filter(Boolean);
    if (!ses.length) return null;
    var NA = { state: 'not-applicable' };
    var U = {
      nodeSqi: 'quality score of the whole channel, 0 to 1',
      coverage: '% of the recorded sessions with a reading',
      epochs: 'sessions',
      timing: 'ppm of the device rate against the host axis',
      drift: 'ppm of the night rate against a named reference',
      reference: 'difference against a second instrument',
      flatline: '% of samples in a run of one unchanged value',
      rail: '% of samples at the bound the file declares',
      snr: 'ratio of in-band to out-of-band power',
      mains: 'ratio of mains-band to in-band power'
    };
    var FACTS = Object.keys(U);
    function sum(list, k) {
      return list.reduce(function (a, c) {
        return a + c[k];
      }, 0);
    }
    function coverage(L, cs) {
      var held = 0,
        of = 0,
        why = null;
      ses.forEach(function (q) {
        var c = q.lanes[L.key];
        if (c && c.discontinuous) why = why || 'record-seam: a file of this night allows time between two records, so its envelope is not one continuous stretch';
        else if (c ? c.heldSec == null || c.declaredSec == null : q.sessionSec == null)
          why = why || 'rate-unstated: a file of this night states no sample rate or no record length, so its samples span no known time';
        if (why) return;
        // a session without the lane adds its time to the envelope and no reading to the count
        held += c ? c.heldSec : 0; // absence-ok: an absent lane held no reading, and its envelope still counts
        of += c ? c.declaredSec : q.sessionSec;
      });
      return _sqCell(why || !(of > 0) ? NaN : Math.min(100, (100 * held) / of), U.coverage, why || 'empty-envelope: the sessions of this night declare no recorded time', {
        heldSec: why ? null : +held.toFixed(1),
        ofSec: why ? null : +of.toFixed(1),
        sessionsWithLane: cs.length,
        sessions: ses.length
      });
    }
    function flatline(L, cs) {
      if (L.flatSec == null)
        return _sqCell(
          NaN,
          U.flatline,
          L.set === 'SA2'
            ? 'no-limit: an oximeter reading steps by one whole unit, and no corpus here gives the longest steady run of a worn one'
            : 'no-limit: a constant value is a legal one on this channel, so a long run says nothing about the sensor',
          NA
        );
      var unrated = cs.some(function (c) {
        return c.fs == null;
      });
      var n = sum(cs, 'finite');
      var longest = cs.reduce(function (a, c) {
        return c.longestSteadySec != null && c.longestSteadySec > a ? c.longestSteadySec : a;
      }, 0);
      return _sqCell(
        unrated || !n ? NaN : (100 * sum(cs, 'flatSamples')) / n,
        U.flatline,
        unrated ? 'rate-unstated: a file of this night states no sample rate, so a run has no length' : 'no-finite-sample: this channel holds no number',
        {
          runs: sum(cs, 'flatRuns'),
          samples: sum(cs, 'flatSamples'),
          of: n,
          runLimitSec: L.flatSec,
          longestSteadySec: unrated || !n ? null : +longest.toFixed(2)
        }
      );
    }
    function rail(L, cs) {
      if (!L.rail) return _sqCell(NaN, U.rail, 'no-bound: the upper bound of this channel is a legal reading, so a sample on it is no clip', NA);
      var unbound = cs.some(function (c) {
        return c.top == null || (L.rail === 'both' && c.bottom == null);
      });
      var n = sum(cs, 'finite'),
        hi = sum(cs, 'atTop'),
        lo = L.rail === 'both' ? sum(cs, 'atBottom') : null;
      return _sqCell(
        unbound || !n ? NaN : (100 * (hi + (lo || 0))) / n, // absence-ok: a one-sided channel has no lower count to add
        U.rail,
        unbound ? 'bound-unstated: a file of this night declares no physical range for this channel' : 'no-finite-sample: this channel holds no number',
        // a lower bound of 0 is a legal reading on a pressure and a leak, so only the flow counts one
        { atTop: hi, atBottom: lo, top: cs[0].top, bottom: L.rail === 'both' ? cs[0].bottom : null, dim: cs[0].dim, of: n }
      );
    }
    function leakScore() {
      // the same score over ASSESSED sessions that `quality.sqi` of the export publishes
      var seal = nightSealScore(night);
      return _sqCell(seal.value == null ? NaN : seal.value, 'seal score of the mask, 0 to 1', 'no-score: no session of this night measured its leak while the mask was on', {
        assessedSessions: seal.sessions,
        sessions: ses.length
      });
    }
    function column(L) {
      var cs = ses
        .map(function (q) {
          return q.lanes[L.key];
        })
        .filter(Boolean);
      var absent = 'no-input: no file of this night carries the channel of the ' + L.what;
      var out = {
        stream: L.stream,
        scopeNote: cs.length ? 'This column describes the ' + L.what + ', over every session of the night. The time between two sessions counts nowhere.' : null,
        inputNote: cs.length ? null : absent
      };
      FACTS.forEach(function (k) {
        out[k] = _sqCell(NaN, U[k], absent, NA);
      });
      if (cs.length) {
        out.nodeSqi = L.key === 'leak' ? leakScore() : _sqCell(NaN, U.nodeSqi, 'no-score: the one score of this node judges the seal of the mask, and it stands on the leak channel', NA);
        out.coverage = coverage(L, cs);
        out.epochs = _sqCell(cs.length, U.epochs, null, { of: ses.length });
        out.timing = _sqCell(NaN, U.timing, 'one-clock: each file of the machine carries one start time and a fixed rate, and the clock companion states an offset and no rate', NA);
        out.drift = _sqCell(NaN, U.drift, 'no-walk: one clock reaches this node, so no rate can walk against another', NA);
        out.reference = _sqCell(NaN, U.reference, 'no-reference: no second instrument measures this channel inside the files of this night', NA);
        out.flatline = flatline(L, cs);
        out.rail = rail(L, cs);
        out.snr = _sqCell(NaN, U.snr, 'not-measured: this node computes no in-band ratio for a therapy channel', NA);
        out.mains = _sqCell(NaN, U.mains, 'not-measured: the fastest channel holds 25 samples per second, so no mains line fits under half that rate', NA);
      }
      out.sidecarEffect = {
        changed: [],
        unchanged: FACTS.slice(),
        how: 'the clock companion moves the place of the night on the time axis, and no cell of this table reads a place',
        population: 'the one companion this node reads, `' + CPAP_CLOCK_FILENAME + '`',
        measuredOn: null
      };
      return out;
    }
    // No fixed grid: every cell is one number over the sessions of the night, and the epoch row counts them.
    var out = { epochSec: null, channels: {} };
    CP_SQ_LANES.forEach(function (L) {
      out.channels[L.key] = column(L);
    });
    var row = { clockAlignment: night.clockAlignment || null, captureOrigin: null };
    out.sidecars = CP_SQ_SIDECARS.map(function (s) {
      return _sqSpine().sqLedgerRow(s, row, _CP_SQ_LANES_READ);
    });
    return out;
  }

  /* Night-level pooled metrics over all sessions' mask-on samples + total therapy
   hours (§3 "per-night AND per-session"). Pools events for AHI; recomputes
   distributional pressure/leak from concatenated mask-on slices. */
  function nightMetrics(sessions) {
    var pools = sessions
      .map(function (s) {
        return s._pool;
      })
      .filter(Boolean);
    if (!pools.length) return null;
    var P = [],
      E = [],
      L = [],
      totHours = 0,
      nA = 0,
      nOA = 0,
      nCA = 0,
      nH = 0,
      nRE = 0,
      pbSec = 0,
      // ∅ Tern batch 200 (244 M2) — the mask-on numerator, denominator and remainder of the share.
      pbOnSec = 0,
      pbDenomSec = 0,
      pbOffSec = 0,
      pbOnSessions = 0,
      pbDurSec = 0,
      pbSessions = 0;
    // ventilation / flow-limitation / snore lanes, pooled the same way (brief §F1)
    var RR = [],
      TV = [],
      MV = [],
      SN = [],
      FL = [],
      eprs = [],
      breaths = 0,
      haveBreaths = false,
      breathOnSec = 0,
      breathsRated = 0,
      breathPaired = 0,
      breathUnpaired = 0,
      ieW = 0,
      ieWsum = 0;
    var usageUnknown = 0; // F8 — sessions whose usage is null (no pressure lane), not zero
    var usageTokens = {}; // the DISTINCT reasons those sessions gave, so the night borrows none
    // ∅ Tern batch 161 F1 / 172 F1 — the same shape for the leak and the pressure lane.
    var leakTokens = {};
    // ∅ Tern batch 200 (244 M2) — the same token pool for the periodic-breathing share.
    var pbTokens = {};
    /** @type {string | null} */
    var pbClockReason = null;
    var pressNoFiniteSessions = 0;
    var pressLaneTokens = {};
    /* ∅ The EVE-scored denominator, separate from `totHours`, exactly as `pbDurSec` is separate
       from the night's duration. `totHours` stays the night's USAGE, which every session carries
       whether or not a scorer looked at it. */
    var eveHours = 0,
      eveSessions = 0,
      eveLanes = 0,
      eveTokens = {};
    // ∅ CX-2 C1 — the population behind the pooled leak and pressure percentiles below.
    var leakSessions = 0,
      /* ∅ CLH-1 F1 — the pooled leak span and the sessions that could state one. */
      leakOnSec = 0,
      leakHourSessions = 0,
      leakHourTokens = {},
      pressSessions = 0,
      pressLanes = 0,
      brpLanes = 0;
    /* Tern batch 191 S2 — the population behind the pooled flow-limitation and snore shares. The
       session pools hold FINITE cells only, so the night pools them as they are and states how many
       sessions contributed one. */
    var flSessions = 0,
      snSessions = 0,
      flTokens = {},
      snTokens = {};
    // ∅ Tern batch 214 (256 F2) — the same token pool for the flow lane the breath detector reads.
    var breathTokens = {};
    var signs = { expected: 0, opposite: 0, unknown: 0 },
      signTokens = {};
    /* Tern batch 191 S3 — the night sums what the sessions dropped, and only over the sessions that
       could answer. No session with a known set of runs leaves the sum `null`, never 0. */
    var annUnknown = 0,
      annKnown = 0,
      annTexts = [];
    var offMaskEvents = 0,
      offMaskAhi = 0,
      offMaskRera = 0,
      offMaskSplit = 0,
      offMaskKnown = 0;
    pools.forEach(function (p) {
      for (var i = 0; i < p.pressureMaskOn.length; i++) P.push(p.pressureMaskOn[i]);
      if (p.epapMaskOn) for (var k = 0; k < p.epapMaskOn.length; k++) E.push(p.epapMaskOn[k]);
      for (var j = 0; j < p.leakMaskOn.length; j++) L.push(p.leakMaskOn[j]);
      /* F8 — a session with no usage measurement leaves the event INDICES entirely: its events
         happened over hours nobody measured, so counting them over the OTHER sessions' hours
         doubles the rate (measured on the synthetic pair: 24 → 48 events/h). Numerator and
         denominator move together, the same way the §3a PB lane below handles an unscored session. */
      if (p.usageHours == null) {
        usageUnknown++;
        if (p.usageReason) usageTokens[p.usageReason] = 1;
      } else {
        totHours += p.usageHours;
        /* ∅ A session with no EVE lane leaves the EVENT INDICES on the same argument F8 makes
           for unmeasured usage: its events were never scored, so its hours are not a denominator
           for the sessions that were. Before this the unscored hours stayed in and the counts did
           not, so a two-session night with one EVE file halved every index (#11412 row 3). */
        /* ∅ Tern batch 191 S3 — AND ITS HOURS HAVE TO BE A DENOMINATOR. The guard above this
           block skips `usageHours == null` only, so a session that measured EXACTLY 0 mask-on hours
           still added its event counts and `eveSessions++` while adding no hours. Its events then
           divided by the other sessions' hours, which is the same inflation #11412 row 3 fixed for
           an unscored session. A session of 0 measured hours adds neither side. */
        if (p.eveObserved && p.usageHours > 0) {
          eveHours += p.usageHours;
          eveSessions++;
          nA += p.nApnea;
          nOA += p.nOA;
          nCA += p.nCA;
          nH += p.nH;
          nRE += p.nRE;
        }
      }
      if (p.eveObserved) eveLanes++;
      else eveTokens[p.eveReason || 'no-eve-lane'] = 1;
      if (p.nAnnotationsUnknown != null && isFinite(p.nAnnotationsUnknown)) {
        annUnknown += p.nAnnotationsUnknown;
        annKnown++;
        (p.annotationsUnknownTexts || []).forEach(function (t) {
          if (annTexts.indexOf(t) < 0) annTexts.push(t);
        });
      }
      if (p.nEventsOffMaskOn != null && isFinite(p.nEventsOffMaskOn)) {
        offMaskEvents += p.nEventsOffMaskOn;
        offMaskKnown++;
        if (p.nAhiOffMaskOn != null && p.nReraOffMaskOn != null) {
          offMaskAhi += p.nAhiOffMaskOn;
          offMaskRera += p.nReraOffMaskOn;
          offMaskSplit++;
        }
      }
      if (p.leakMaskOn && p.leakMaskOn.length) {
        leakSessions++;
        if (p.leakMaskOnSec != null && isFinite(p.leakMaskOnSec)) {
          leakOnSec += p.leakMaskOnSec;
          leakHourSessions++;
        } else if (p.leakMaskOnSecReason) {
          leakHourTokens[p.leakMaskOnSecReason] = 1;
        }
      } else {
        /* A pool this node built always carries the session's own token. A pool a CALLER hands
           over carries the lane boolean only, so the night names THAT fact rather than claiming
           the session refused and said nothing. The lane count this replaced could state one of
           the two absences, never both. */
        leakTokens[p.leakReason || (p.leakLane ? 'no-mask-on-leak-sample' : 'no-leak-lane')] = 1;
      }
      if (p.pressureMaskOn && p.pressureMaskOn.length) pressSessions++;
      if (p.pressureLaneNoFinite) {
        pressNoFiniteSessions++;
        pressLaneTokens[p.pressureLaneWhy || 'pressure-lane-no-finite-sample'] = 1;
      }
      if (p.pressureLane) pressLanes++;
      if (p.pressureLane === 'BRP') brpLanes++;
      /* §3a — a session with no CSL lane leaves the PB DENOMINATOR, it does not merely add
         zero to the numerator. Dividing PB seconds by the whole night's duration when only
         one of three sessions was scored dilutes the percentage threefold.

         ∅ CX-2 C2 — the numerator moved INSIDE this guard, and a session whose envelope is
         unknown now leaves both sides. `pbSec += p.pbSec` outside the guard put an unscored
         session's seconds over the scored sessions' duration, and `pbDurSec += null` coerces to
         `+0`, so one `durSec:null` session published a 500 % share (#11412 row 2). */
      var pbPoolable = !!(p.pbObserved && p.durSec != null);
      if (pbPoolable) {
        pbSec += p.pbSec;
        pbDurSec += p.durSec;
        pbSessions++;
      }
      /* ∅ Tern batch 200 (244 M2) — the night's share pools the MASK-ON halves, and a session that
         could not place its spans or measure its mask-on time leaves BOTH sides, exactly as CX-2 C2
         made an unknown envelope leave both sides of the wall-span share. One session with an
         unknown numerator over the others' denominator is the 500 % defect again. The token arm
         sits OUTSIDE the scored guard, so a session with no CSL lane states that and the night does
         not read `unstated` for the one absence every session in it named. */
      if (pbPoolable && p.pbMaskOnSec != null && p.pbDenomSec != null && p.pbDenomSec > 0) {
        pbOnSec += p.pbMaskOnSec;
        pbDenomSec += p.pbDenomSec;
        pbOnSessions++;
        if (p.pbSecOffMaskOn != null) pbOffSec += p.pbSecOffMaskOn;
        if (p.pbClockReason) pbClockReason = p.pbClockReason;
      } else pbTokens[p.pbPctReason || (p.pbObserved ? 'mask-on-runs-unknown' : 'no-csl-lane')] = 1;
      if (p.rrMaskOn) for (var a = 0; a < p.rrMaskOn.length; a++) RR.push(p.rrMaskOn[a]);
      if (p.tvMaskOn) for (var b = 0; b < p.tvMaskOn.length; b++) TV.push(p.tvMaskOn[b]);
      if (p.mvMaskOn) for (var c = 0; c < p.mvMaskOn.length; c++) MV.push(p.mvMaskOn[c]);
      if (p.snMaskOn) for (var d = 0; d < p.snMaskOn.length; d++) SN.push(p.snMaskOn[d]);
      if (p.flMaskOn) for (var e = 0; e < p.flMaskOn.length; e++) FL.push(p.flMaskOn[e]);
      if (p.snMaskOn && p.snMaskOn.length) snSessions++;
      else snTokens[p.snoreReason || 'unstated'] = 1;
      if (p.flMaskOn && p.flMaskOn.length) flSessions++;
      else flTokens[p.flowLimReason || 'unstated'] = 1;
      if (p.eprDelta != null && isFinite(p.eprDelta)) eprs.push(p.eprDelta);
      if (p.breathCount != null && isFinite(p.breathCount)) {
        breaths += p.breathCount;
        haveBreaths = true;
      } else breathTokens[p.breathRateReason || 'unstated'] = 1;
      /* §1.9 — pool the MEASURED denominator alongside the numerator (see the breathRate note below).
         API sweep F052 — the rate pools a session's count and seconds TOGETHER or not at all. A count
         beside no mask-on seconds divided by other sessions' minutes; it now stays out of the rate
         and is counted in `breathRateUnpairedSessions`. */
      var _bc = p.breathCount != null && isFinite(p.breathCount),
        _bs = p.breathMaskOnSec != null && isFinite(p.breathMaskOnSec);
      if (_bc && _bs) {
        breathOnSec += p.breathMaskOnSec;
        breathsRated += p.breathCount;
        breathPaired++;
      } else if (_bc) breathUnpaired++;
      if (p.flowSign && signs[p.flowSign] != null) {
        signs[p.flowSign]++;
        if (p.flowSign === 'unknown') signTokens[p.flowSignReason || 'unstated'] = 1;
      }
      // I:E is a ratio, so it pools as a usage-weighted mean, not a sum
      if (p.ieRatio != null && isFinite(p.ieRatio) && p.usageHours != null) {
        ieWsum += p.ieRatio * p.usageHours;
        ieW += p.usageHours;
      }
    });
    /* Row `2026-12-27-two-copies-of-one-cpap-night-add-their-hours`. Two sessions that overlap share
       hours AND events. Both leave together: hours alone would double the AHI of a night that has
       two copies. The pooled shares and medians still read each cell of both copies. */
    var scored = sessions.filter(function (s) {
      return s._pool && s._pool.eveObserved && s._pool.usageHours > 0;
    });
    var again = _cpRepeatedEvents(scored);
    totHours -= _cpSharedHours(
      sessions.filter(function (s) {
        return s._pool && s._pool.usageHours != null;
      })
    );
    eveHours -= _cpSharedHours(scored);
    nOA -= again('OA');
    nCA -= again('CA');
    nH -= again('H');
    nRE -= again('RE');
    nA -= again('OA') + again('CA') + again('H') + again('UA');
    var offAgain = _cpRepeatedOffMask(sessions);
    offMaskEvents -= offAgain.all;
    offMaskAhi -= offAgain.ahi;
    offMaskRera -= offAgain.rera;
    /* F8 — a night is only as known as its sessions. If ANY session's usage is unknown, the sum of
       the others is a LOWER BOUND, and publishing a lower bound as the usage lets a ≥ 4 h night read
       as non-compliant. The night's usage is then null, with the session count that made it so;
       the event INDICES still divide by the hours that were measured (a rate over known time is a
       rate), and every pooled distribution is unaffected. */
    // Every pressure lane this night came from BRP, so an empty mask-on pool is the design, not a gap.
    var brpOnly = pressLanes > 0 && brpLanes === pressLanes;
    var nightSnPress = _snPressCorr(SN, P, true);
    /* Board #26395 — the night twin of the session arm: the events off the mask are a count beside
       the four indices, and they remove no index. */
    var nightIndexable = eveHours > 0;
    var night = {
      usageHours: usageUnknown ? null : +totHours.toFixed(3),
      // maskOnLatency is a NIGHT-onset fact: how long until therapy started. Sessions are
      // sorted chronologically by buildNight(), so the first pool owns it — averaging it
      // across a fragmented night would be meaningless.
      maskOnLatency: pools[0].maskOnLatency != null && isFinite(pools[0].maskOnLatency) ? +pools[0].maskOnLatency.toFixed(2) : null,
      /* ∅ The denominator is the EVE-SCORED usage, not the night's. A night where no session
         carried an EVE lane answers `null` with a reason, rather than `0.00` over hours that no
         scorer read, and a partly scored night divides by the hours that were (#11412 row 3).
         `eveObservedHours` and `eveObservedSessions` publish that population, as the PB pair
         below already does. */
      residualAHI: nightIndexable ? +(nA / eveHours).toFixed(2) : null,
      obstructiveIndex: nightIndexable ? +(nOA / eveHours).toFixed(2) : null,
      centralIndex: nightIndexable ? +(nCA / eveHours).toFixed(2) : null,
      hypopneaIndex: nightIndexable ? +(nH / eveHours).toFixed(2) : null,
      eveObservedHours: +eveHours.toFixed(3),
      eveObservedSessions: eveSessions,
      /* Tern batch 191 S3 — the events the sessions scored outside their own mask-on runs, with the
         population that could place them. A night where no session knew its runs says so. */
      nEventsOffMaskOn: offMaskKnown ? offMaskEvents : null,
      nEventsOffMaskOnSessions: offMaskKnown,
      // a session that cannot split its count leaves the split of the night unknown
      nAhiOffMaskOn: offMaskKnown && offMaskSplit === offMaskKnown ? offMaskAhi : null,
      nReraOffMaskOn: offMaskKnown && offMaskSplit === offMaskKnown ? offMaskRera : null,
      nAnnotationsUnknown: annKnown ? annUnknown : null,
      annotationsUnknownTexts: annTexts.sort(),
      /* ∅ Two different absences, each named. `eveLanes` counts the sessions that carried the
         lane at all, so a night that was scored over hours nobody measured never borrows the
         absent-lane reason. */
      residualAHIReason: !(eveHours > 0) ? (eveLanes ? 'no-usage-hours' : _cpTokenPick(Object.keys(eveTokens))) : null,
      // §3 sibling: the night pools its sessions, so a device that scored a RERA in ANY session of
      // this night is demonstrably capable of it — and a zero across the others is then a real
      // measurement, not an absent one. Same rule, more evidence to apply it to.
      reraIndex: eveHours > 0 && nRE > 0 ? +(nRE / eveHours).toFixed(2) : null,
      /* ∅ Row `2026-12-08-cpapdex-a-device-scored-zero-rera-night-publishes-null`. The `null` above
         covers two different states, and a reader cannot tell them apart: a night the device scored
         and found no RERA, and a night nothing can say either way. The reason names which one, and
         the source names where a published number came from. `attachStrSummary` resolves the third
         reason below, because only the device's own daily summary can witness that it scores RERA
         at all — and that witness is a property of the RECORD, never of one day. */
      reraIndexReason: !(eveHours > 0) ? (eveLanes ? 'no-usage-hours' : _cpTokenPick(Object.keys(eveTokens))) : nRE > 0 ? null : 'rera-capability-unwitnessed',
      reraIndexSource: eveHours > 0 && nRE > 0 ? 'annotations' : null,
      /* §3a — see the session-level twin. The denominator is the duration ACTUALLY SCORED for
         periodic breathing, not the night's total: null when no session carried a CSL lane,
         and correctly scaled when only some did. `pbObservedHours` is published so a partial
         night is visible rather than silently averaged. */
      /* ∅ Tern batch 200 (244 M2) — the night divides by the same thing the session does. This
         read `pbSec / pbDurSec`, the night's SCORED WALL span, so the dilution the session twin
         carried reached the level the UI draws — the mistake `breathRate` beside it already
         records: fixing only the per-session site leaves this one wrong. The scored envelope stays
         published as `pbObservedHours`, because a partial night is still a fact a reader needs. */
      periodicBreathingPct: pbOnSessions > 0 && pbDenomSec > 0 ? +((pbOnSec / pbDenomSec) * 100).toFixed(2) : null,
      periodicBreathingPctReason: pbOnSessions > 0 && pbDenomSec > 0 ? null : _cpTokenPick(Object.keys(pbTokens)),
      periodicBreathingPctReasonSet: pbOnSessions > 0 && pbDenomSec > 0 ? null : Object.keys(pbTokens).sort(),
      pbMaskOnHours: pbOnSessions ? +(pbDenomSec / 3600).toFixed(3) : null,
      pbSecOffMaskOn: pbOnSessions ? +pbOffSec.toFixed(3) : null,
      // A share over spans whose file states no start time, placed as if it started with the therapy file.
      pbClockReason: pbClockReason,
      pbMaskOnSessions: pbOnSessions,
      pbObservedHours: +(pbDurSec / 3600).toFixed(3),
      pbObservedSessions: pbSessions,
      /* The wall seconds that PB scored across the night — the numerator the retired wall-span
         share divided, kept beside the mask-on numerator so a reader can see how much of the
         scored PB fell off the mask (`pbSecOffMaskOn` states the clipped part of the pooled
         sessions; this states the scored total, including a session the mask-on pool refused). */
      pbScoredSec: +pbSec.toFixed(3),
      /* ∅ The night pools the sessions' mask-on pressure, so an empty pool is the same
         absence as the session twin above and the same three lanes were the only unguarded ones
         here. This is the level the UI draws. Row
         `2026-11-15-cpapdex-computemetrics-nan-panel-on-empty-lanes`. */
      medianPressure: P.length ? +_p(P, 50).toFixed(2) : null,
      p95Pressure: P.length ? +_p(P, 95).toFixed(2) : null,
      // ∅ L2 — the pooled twin of the session refusal above.
      pressureRange: P.length > 1 ? +_iqr(P).toFixed(2) : null,
      // ∅ CX-2 C1 — the twin of `leakObservedSessions` above, for the same reason.
      pressureObservedSessions: pressSessions,
      /* ∅ CX-2 C1 — `no-mask-on-pressure-sample` was a LITERAL here, so a night whose sessions
         carried no pressure channel at all, and a night sourced from BRP where the mask-on slice
         is empty BY DESIGN (`:1411`), both read as a mask that never came on. The three tokens are
         the session twin's (`:1534`). */
      maskOnReason: P.length ? null : pressLanes ? (brpOnly ? 'pressure-source-brp' : 'no-mask-on-pressure-sample') : 'no-pressure-lane',
      // ⛔ THE PER-NIGHT MODE LABEL IS RETIRED — always null. (CPAP-REAL-CORPUS-FOLLOWUPS §1,
      // measured on the real 182-night corpus 2026-07-12.)
      //
      // `mode` describes a DEVICE SETTING. A setting does not change from night to night, so a
      // per-night estimator has no per-night signal to estimate — it can only measure nightly NOISE
      // in a quantity that is constant by construction. The corpus says exactly that:
      //
      //   · the same envelope statistic, judged PER NIGHT   → 7 label flips across 182 nights
      //   · the same statistic, judged on a ROLLING 7-NIGHT median → 0 flips
      //
      // The device did not change 7 times. The per-night label was the artifact, not the finding —
      // and the earlier stability guard (all sessions must agree) could not fix it, because it
      // guarded the wrong axis: it pooled SESSIONS within a night, when the quantity is stable
      // ACROSS nights.
      //
      // So the CPAP-vs-APAP call now lives ONLY in buildLongitudinal(), where it has the evidence to
      // stand on. A single night cannot establish a device setting, and no longer pretends to.
      // The field is KEPT (removing it would break the export contract) and is honestly `null`.
      // What a night CAN honestly report is `pressureEnvIqr` — a measurement, not a classification.
      mode: null,
      pressureEnvIqr: (function () {
        var q = pools
          .map(function (p) {
            return p.pressureEnvIqr;
          })
          .filter(function (v) {
            return v != null && isFinite(v);
          });
        return q.length ? +_p(q, 50).toFixed(2) : null;
      })(),
      // EPR is a device SETTING, constant within a night in practice — median over the
      // sessions that reported one (not a sample-pooled percentile).
      eprDelta: eprs.length ? +_p(eprs, 50).toFixed(1) : null,
      epap95: E.length ? +_p(E, 95).toFixed(2) : null,
      /* ∅ CX-2 C1 — the pooled leak percentiles answered from WHICHEVER sessions carried a leak
         lane, with no population beside them, so a three-session night with one leak lane read
         exactly like a night where every session had one (#11412 row 1). The count travels with
         the value, as `pbObservedSessions` above does, and a night with no lane at all names the
         absence instead of leaving the reader to infer it from a `null`. */
      medianLeak: L.length ? +_p(L, 50).toFixed(2) : null,
      p95Leak: L.length ? +_p(L, 95).toFixed(2) : null,
      leakObservedSessions: leakSessions,
      /* ∅ CLH-1 F1 — the span the pooled leak percentiles and `largeLeakPct` below cover, which
         `leakObservedSessions` above cannot state: the share divides cells, and a session count
         holds no length. A night where ONE of its leak sessions could not be timed publishes no
         hours at all, on the argument the usage road above makes — a sum over the sessions that
         could answer is a LOWER BOUND, and a lower bound printed as the covered time reads as the
         whole of it. The session count that could answer travels beside it. */
      leakMaskOnHours: leakSessions > 0 && leakHourSessions === leakSessions ? +(leakOnSec / 3600).toFixed(3) : null,
      leakMaskOnHoursReason: leakSessions > 0 && leakHourSessions === leakSessions ? null : leakSessions > 0 ? _cpTokenPick(Object.keys(leakHourTokens)) : _cpTokenPick(Object.keys(leakTokens)),
      leakMaskOnHoursReasonSet: leakSessions > 0 && leakHourSessions === leakSessions ? null : (leakSessions > 0 ? Object.keys(leakHourTokens) : Object.keys(leakTokens)).sort(),
      leakMaskOnSessions: leakHourSessions,
      /* ∅ Tern batch 161 F1 — the tokens are the session twin's own, and the night reports the SET
         it met, exactly as `usageReasonSet` does below. Two pooled booleans could not express a
         refused unit or a mixture, so this line stated a fact the file does not support. A session
         that nulled its leak and named nothing reads `unstated`, and several tokens read
         `mixed-absences`. */
      leakReason: L.length ? null : _cpTokenPick(Object.keys(leakTokens)),
      leakReasonSet: L.length ? null : Object.keys(leakTokens).sort(),
      maxLeak: L.length ? +_cpMaxOf(L).toFixed(2) : null,
      largeLeakPct: L.length
        ? +(
            (_countWhere(L, function (v) {
              return v > 24;
            }) /
              L.length) *
            100
          ).toFixed(2)
        : null,
      leakCV: L.length ? _leakCV(L) : null,
      // ── Ventilation (thresholds + rounding mirror buildSessionFromEdf exactly, so a
      //    single-session night reads identically at both levels) ──
      respRateMedian: RR.length ? +_p(RR, 50).toFixed(1) : null,
      respRateRange: RR.length ? +_iqr(RR).toFixed(1) : null,
      tidVolMedian: TV.length ? +_p(TV, 50).toFixed(2) : null,
      minVentMedian: MV.length ? +_p(MV, 50).toFixed(2) : null,
      minVentStability: MV.length ? +_cov(MV).toFixed(1) : null,
      // ── Flow limitation ──
      flowLimMean: FL.length ? +_mean(FL).toFixed(3) : null,
      flowLimitedPct: FL.length
        ? +(
            (_countWhere(FL, function (v) {
              return v > 0.3;
            }) /
              FL.length) *
            100
          ).toFixed(2)
        : null,
      /* Tern batch 191 S2 — the population travels with the value, as `leakObservedSessions`
         above does, and a night whose lanes held no number names the set it met instead of
         leaving the reader to read a `null` as "no flow limitation tonight". */
      flowLimObservedSessions: flSessions,
      flowLimReason: FL.length ? null : _cpTokenPick(Object.keys(flTokens)),
      flowLimReasonSet: FL.length ? null : Object.keys(flTokens).sort(),
      // ── Snore ──
      snorePct: SN.length
        ? +(
            (_countWhere(SN, function (v) {
              return v > 0.2;
            }) /
              SN.length) *
            100
          ).toFixed(2)
        : null,
      snoreObservedSessions: snSessions,
      snoreReason: SN.length ? null : _cpTokenPick(Object.keys(snTokens)),
      snoreReasonSet: SN.length ? null : Object.keys(snTokens).sort(),
      /* Pearson needs paired samples: only valid when every session contributed BOTH lanes, i.e.
         the pooled arrays line up 1:1. A session carrying no Snore would shift the pairing, so the
         pool refuses and NAMES which of the four facts it met — the value and the reason come from
         one scan, so they cannot disagree. */
      snorePressureCorr: nightSnPress.r,
      snorePressureCorrReason: nightSnPress.reason,
      // ── Breath detection (flow-derived) ──
      breathCount: haveBreaths ? breaths : null,
      /* Rate over the MEASURED (mask-on) time — not a mean of per-session rates, and NOT over wall
         duration (§1.9). This divided by `durSec`, the pooled wall span, exactly as the per-session
         site did; the sibling ventilation figures beside it (RR/TV/MV/SN/FL) are all mask-on pools,
         so this one number was diluted by mask-off time while its neighbours were not. Fixing only
         the per-session site would have left THIS one wrong — the night-level export reads here. */
      breathRate: haveBreaths && breathOnSec > 0 ? +(breathsRated / (breathOnSec / 60)).toFixed(1) : null,
      // API sweep F052 — no paired session measured no mask-on time for the rate, so the sum is null.
      breathMaskOnSec: haveBreaths && breathPaired ? breathOnSec : null,
      // API sweep F052 — sessions whose count had no mask-on seconds, so the rate left them out.
      breathRateUnpairedSessions: haveBreaths ? breathUnpaired : null,
      /* ∅ Tern batch 214 (256 F2) — the session reason reaches the NIGHT too, as the leak and
         flow-limitation lanes carry theirs. A night pooled from sessions that held no flow lane
         published three nulls and named nothing, so a reader could not tell a night nobody flowed
         from a detector that looked and refused. */
      breathRateReason: haveBreaths ? (breathPaired ? null : 'no session carried a breath count beside its mask-on seconds') : _cpTokenPick(Object.keys(breathTokens)),
      breathRateReasonSet: haveBreaths ? null : Object.keys(breathTokens).sort(),
      ieRatio: ieW > 0 ? +(ieWsum / ieW).toFixed(2) : null,
      /* How many sessions gave each answer on the sign of the flow. An `opposite` session is not
         in the I:E ratio above, and this count is where the night says so. */
      flowSignSessions: signs,
      flowSignUnknownReasons: Object.keys(signTokens).sort()
    };
    if (usageUnknown) {
      /* One token when every unmeasured session gave the same one, `mixed-absences` when they gave
         several, and `unstated` when a session nulled its usage and named nothing. */
      var uTok = Object.keys(usageTokens);
      night.usageReason = _cpTokenPick(uTok);
      night.usageUnknownSessions = usageUnknown;
      night.usageReasonSet = uTok.length ? uTok.slice().sort() : null;
    }
    // ∅ The night twin of the session key above, and conditional for the same reason.
    if (P.length === 1) night.pressureRangeReason = 'too-few-pressure-samples';
    /* ∅ Tern batch 172 F1 — the pooled twin: the three pressure fields are null, so the panel
       carries the lane token and the count of sessions that met it. */
    if (!P.length && pressNoFiniteSessions) {
      night.pressureRangeReason = _cpTokenPick(Object.keys(pressLaneTokens));
      night.pressureNoFiniteSessions = pressNoFiniteSessions;
    }
    return night;
  }

  /* ════════════════════════════════════════════════════════════════════════
   SELF-TEST — synthetic session with known truth, asserts every metric.
   Mirrors the codegen test expectations (usage 7.5h, AHI 0.625, etc.) but on
   floating tMs + the real session/gap logic.
   ════════════════════════════════════════════════════════════════════════ */
  function _synthRaw(opts) {
    opts = opts || {};
    var hours = opts.hours || 7.5,
      fs = 1,
      n = Math.round(hours * 3600 * fs);
    var startBlank = opts.maskOnLatencySec || 30; // 30s of pressure=0 before therapy
    var pressure = new Float32Array(n),
      leak = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      pressure[i] = i < startBlank ? 0 : 10 + Math.sin(i / 500) * 0.05; // ~10 cmH2O, tiny noise
      leak[i] = 5 + Math.sin(i / 300) * 0.5; // ~5 L/min
    }
    // events: AHI target 0.625/hr over 7.5h ⇒ ~4.69 ≈ 5 events. Use 3 H + 1 OA + 1 CA = 5.
    var events = [
      { type: 'H', timeSec: 1000, durSec: 12 },
      { type: 'H', timeSec: 5000, durSec: 11 },
      { type: 'H', timeSec: 9000, durSec: 14 },
      { type: 'OA', timeSec: 14000, durSec: 18 },
      { type: 'CA', timeSec: 20000, durSec: 16 }
    ];
    return { t0Ms: Date.UTC(2026, 5, 13, 23, 14, 33), fs: fs, pressure: pressure, leak: leak, events: events, mode: 'CPAP' };
  }

  /* Synthetic EDF file-set shaped like readEDF() outputs, for buildSessionFromEdf
   tests. opts: { oxi } valid oximeter w/ a gentle real desat, { squeeze } adds a
   perfusion-collapse artifact desat, { cs } adds a CSL Cheyne-Stokes span. */
  /* ∅ A SYNTHETIC CHANNEL MUST CARRY THE SAME SHAPE AS A DECODED ONE. `readEDF` writes
     `calibrated` on every non-annotation signal (`cpapdex-edf.js`, the per-signal loop), and this
     builder wrote `data`, `fs`, `dim` and `_spr` alone. So the field read `undefined` over the whole
     synthetic set, and the one consumer repo-wide reads it as `fl.calibrated === false`. An absent
     field therefore passed, which left the refusal of #5623 unreachable from here. A later consumer
     written `=== true` would refuse every synthetic night instead, and that is the direction that
     hides a fault: the synthetic gates would red while real files pass.

     A synthetic channel carries physical units already, so `true` is the truthful value. `cal` lets
     a caller build an uncalibrated channel and reach the refusal path.
     Row 2026-11-24-synthetic-edf-channels-carry-no-calibrated-field.

     ∅ THE REST OF THE SAME SHAPE DRIFT — `_scale`, `physMin` and `physMax`. `readEDF` writes all
     three in the same object literal that writes `calibrated`, and this builder wrote none, so each
     read `undefined` over the whole synthetic set. A reader after the physical range of a synthetic
     channel would get `undefined` and could scale by a fabricated denominator, which is the fault
     `readEDF` already refuses with a null `_scale`.

     `_scale` is the digital-to-physical factor, and a synthetic channel never passed through int16,
     so the truthful factor is the identity 1. The decoder couples the two fields — a calibrated
     signal carries a number and an uncalibrated one carries null — so this builder keeps that pair,
     and `opts.uncal` below moves both.

     A synthetic channel declares no EDF header, so it has no declared physical range. An undeclared
     range is therefore `null`, never 0 and never the extremes of the data: the data extremes are a
     different quantity, and a constant channel such as Crc16 would give them a zero width — the zero
     denominator this row warns about. The declared form sits on the SpO2 channel below, where a
     percent range is definitional.
     Row 2026-11-24-synthetic-edf-channels-carry-no-scale-or-physical-range. */
  function _mkSig(n, fn, fs, dim, cal) {
    var a = new Float32Array(n);
    for (var i = 0; i < n; i++) a[i] = fn(i);
    var c = cal !== false;
    return {
      data: a,
      fs: fs,
      dim: dim,
      calibrated: c,
      _scale: c ? 1 : null,
      physMin: null,
      physMax: null,
      _spr: Math.round(fs * 60)
    };
  }
  function _synthEdfSet(opts) {
    opts = opts || {};
    var R = 10,
      recDur = 60,
      durSec = R * recDur,
      t0 = Date.UTC(2026, 5, 12, 22, 28, 30);
    var nH = Math.round(durSec * 0.5),
      n1 = durSec,
      n25 = durSec * 25;
    var PLD = {
      clock: { t0Ms: t0 },
      recordsRead: R,
      recDurSec: recDur,
      numRecords: R,
      truncated: false,
      signals: {
        'Press.2s': _mkSig(
          nH,
          function (i) {
            return 10 + Math.sin(i / 50) * 0.1;
          },
          0.5,
          'cmH2O'
        ),
        'EprPress.2s': _mkSig(
          nH,
          function () {
            return 7;
          },
          0.5,
          'cmH2O'
        ),
        'Leak.2s': _mkSig(
          nH,
          function () {
            return 0.08;
          },
          0.5,
          'L/s'
        ), // 4.8 L/min
        'RespRate.2s': _mkSig(
          nH,
          function () {
            return 14;
          },
          0.5,
          'bpm'
        ),
        'TidVol.2s': _mkSig(
          nH,
          function () {
            return 0.5;
          },
          0.5,
          'L'
        ),
        'MinVent.2s': _mkSig(
          nH,
          function () {
            return 7;
          },
          0.5,
          'L/min'
        ),
        'Snore.2s': _mkSig(
          nH,
          function () {
            return 0.05;
          },
          0.5,
          ''
        ),
        'FlowLim.2s': _mkSig(
          nH,
          function () {
            return 0.1;
          },
          0.5,
          ''
        ),
        Crc16: _mkSig(
          R,
          function () {
            return 1;
          },
          1 / 60,
          ''
        )
      }
    };
    var BRP = {
      clock: { t0Ms: t0 },
      recordsRead: R,
      recDurSec: recDur,
      numRecords: R,
      truncated: false,
      signals: {
        'Flow.40ms': _mkSig(
          n25,
          function (i) {
            return Math.sin((2 * Math.PI * 0.25 * i) / 25);
          },
          25,
          'L/s'
        ), // 0.25 Hz = 15 brpm
        'Press.40ms': _mkSig(
          n25,
          function () {
            return 10;
          },
          25,
          'cmH2O'
        )
      }
    };
    /* ∅ `opts.uncal` names the channels a test wants uncalibrated, so the #5623 Flow refusal
       becomes reachable from the synthetic set rather than from a hand-built frame. An unknown
       label changes nothing, because a test that names a channel this set does not build has
       already failed its own premise. */
    if (opts.uncal) {
      for (var u = 0; u < opts.uncal.length; u++) {
        var usets = [PLD.signals, BRP.signals];
        for (var us = 0; us < usets.length; us++) {
          var usig = usets[us][opts.uncal[u]];
          /* ∅ `readEDF` writes a null `_scale` on exactly the signals it marks uncalibrated, so the
             two fields move together here as well. A `calibrated:false` channel that kept a numeric
             scale would be a pair the decoder never produces. */
          if (usig) {
            usig.calibrated = false;
            usig._scale = null;
          }
        }
      }
    }
    var spo2 = new Float32Array(n1),
      pulse = new Float32Array(n1);
    if (opts.oxi) {
      for (var i = 0; i < n1; i++) {
        spo2[i] = 96;
        pulse[i] = 60;
      }
      for (var k = 200; k < 220; k++) spo2[k] = 96 - (k - 200) * 0.35; // gentle real desat → ~89
      for (var k2 = 220; k2 < 240; k2++) spo2[k2] = 89 + (k2 - 220) * 0.35;
      if (opts.squeeze) {
        // perfusion-collapse artifact
        for (var s = 400; s < 404; s++) spo2[s] = 96 - (s - 399) * 7; // ~28%/s cliff → 68
        for (var s2 = 404; s2 < 420; s2++) {
          spo2[s2] = 68;
          pulse[s2] = -1;
        } // pulse craters with it
        pulse[400] = -1;
        pulse[401] = -1;
        pulse[402] = -1;
        pulse[403] = -1;
      }
    } else {
      for (var z = 0; z < n1; z++) {
        spo2[z] = -1;
        pulse[z] = -1;
      } // oximeter not connected
    }
    var SA2 = {
      clock: { t0Ms: t0 },
      recordsRead: R,
      recDurSec: recDur,
      signals: {
        /* ∅ The same shape parity as `_mkSig` above. `readEDF` writes `calibrated`, `_scale`,
           `physMin` and `physMax` on every non-annotation signal, and an oximeter channel is one.
           A saturation in percent has the range 0 to 100 by definition, so SpO2 declares it. The
           pulse channel has no range the vendor header gives us, so it declares null. */
        'SpO2.1s': { data: spo2, fs: 1, dim: '%', calibrated: true, _scale: 1, physMin: 0, physMax: 100, _spr: 60 },
        'Pulse.1s': { data: pulse, fs: 1, dim: 'bpm', calibrated: true, _scale: 1, physMin: null, physMax: null, _spr: 60 }
      }
    };
    var EVE = {
      clock: { t0Ms: t0 },
      recordsRead: 1,
      recDurSec: 0,
      signals: {},
      annotations: [
        { class: 'Obstructive Apnea', durSec: 15, onsetSec: 100, tMs: t0 + 100000 },
        { class: 'Obstructive Apnea', durSec: 18, onsetSec: 200, tMs: t0 + 200000 },
        { class: 'Central Apnea', durSec: 12, onsetSec: 300, tMs: t0 + 300000 },
        { class: 'Hypopnea', durSec: 20, onsetSec: 400, tMs: t0 + 400000 }
      ]
        // §3: `noRera` models a session in which the device scored no RERA (no "Arousal" TAL), the
        // shape that must read null, never 0.00 (board #13986 corrected the older premise here).
        .concat(opts.noRera ? [] : [{ class: 'RERA', durSec: 8, onsetSec: 500, tMs: t0 + 500000 }])
    };
    /* Two PB encodings, both real (MULTINIGHT-CORPUS-FINDINGS §1):
         opts.cs        — one TAL carrying a duration (the form the committed golden pins)
         opts.csMarkers — "CSR Start" … "CSR End", durSec 0 on both, which is what a real
                          AirSense 11 writes. Same 120 s span as `cs`, so the two encodings are
                          directly comparable and a fixture can assert they agree. */
    var csAnn = opts.csMarkers
      ? [
          { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 50, text: 'CSR Start', boundary: 'start', tMs: t0 + 50000 },
          { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 170, text: 'CSR End', boundary: 'end', tMs: t0 + 170000 }
        ]
      : opts.cs
        ? [{ class: 'Cheyne-Stokes', durSec: 120, onsetSec: 50, tMs: t0 + 50000 }]
        : [{ class: 'Unclassified', durSec: 0, onsetSec: 0, tMs: t0 }];
    var CSL = { clock: { t0Ms: t0 }, annotations: csAnn };
    return { PLD: PLD, BRP: BRP, SA2: SA2, EVE: EVE, CSL: CSL };
  }

  function selfTest() {
    var pass = 0,
      fail = 0,
      log = [];
    function near(a, b, tol) {
      return a != null && isFinite(a) && Math.abs(a - b) <= tol;
    }
    function ok(name, cond, got) {
      cond ? pass++ : fail++;
      log.push((cond ? '✓ ' : '✗ ') + name + (cond ? '' : ' — got ' + got));
    }

    /* ── near() IS THE COMPARATOR EVERY OTHER ASSERTION BELOW RUNS THROUGH ─────────────────────
       Every `ok(…)` here asks `near(actual, expected, tol)`, so a `near` that has quietly become
       more permissive weakens all 70-odd of them at once — and NOTHING downstream notices, because
       every value it is asked about is comfortably inside its tolerance. Mutation-sweeping this file
       proved the point: `a != null && isFinite(a) && …` mutated to `||` — which makes `near` return
       true for null and for NaN — SURVIVED the full gated suite, as did `<= tol` weakened to `< tol`.
       122 of this file's 488 survivors are inside `selfTest`, and they are mutants of the checking
       apparatus rather than of the code it checks.

       A comparator can only be caught being too permissive by asking it something it must REFUSE.
       These are that negative control, and they are the reason the cluster is killable at all. */
    /* ⚠ THE BOUNDARY VALUE MUST BE EXACTLY REPRESENTABLE IN BINARY, or this proves nothing. The first
       version of this line used `near(10, 10.2, 0.2)` — and 10.2 − 10 is 0.19999999999999929, which is
       STRICTLY LESS than 0.2, so `<=` and `<` agree and the mutant survived a test written to catch
       it. Halves are exact: 10.5 − 10 is 0.5 to the bit. */
    ok('near() accepts a value exactly ON the tolerance', near(10, 10.5, 0.5), '10 vs 10.5 ±0.5');
    ok('near() REJECTS a value just outside the tolerance', !near(10, 10.75, 0.5), '10 vs 10.75 ±0.5');
    ok('near() REJECTS null — a missing metric is not a passing one', !near(null, 0, 1), 'near(null,0,1)');
    ok('near() REJECTS undefined', !near(undefined, 0, 1), 'near(undefined,0,1)');
    ok('near() REJECTS NaN', !near(NaN, 0, 1), 'near(NaN,0,1)');
    ok('near() REJECTS Infinity', !near(Infinity, 0, 1), 'near(Infinity,0,1)');

    var prep = prepare(_synthRaw());
    var m = computeMetrics(prep);
    ok('usageHours ≈ 7.5', near(m.usageHours, 7.5, 0.02), m.usageHours);
    ok('maskOnLatency ≈ 0.5 min (30s)', near(m.maskOnLatency, 0.5, 0.05), m.maskOnLatency);
    ok('medianPressure ≈ 10', near(m.medianPressure, 10, 0.2), m.medianPressure);
    ok('p95Pressure ≈ 10', near(m.p95Pressure, 10, 0.2), m.p95Pressure);
    ok('pressureRange (IQR) small', near(m.pressureRange, 0, 0.2), m.pressureRange);
    ok('residualAHI ≈ 0.667 (5 ev / 7.5h)', near(m.residualAHI, 5 / 7.5, 0.02), m.residualAHI);
    ok('centralIndex ≈ 0.133', near(m.centralIndex, 1 / 7.5, 0.02), m.centralIndex);
    ok('obstructiveIndex ≈ 0.133', near(m.obstructiveIndex, 1 / 7.5, 0.02), m.obstructiveIndex);
    ok('hypopneaIndex ≈ 0.4', near(m.hypopneaIndex, 3 / 7.5, 0.02), m.hypopneaIndex);
    ok('medianLeak ≈ 5', near(m.medianLeak, 5, 0.6), m.medianLeak);
    ok('largeLeakPct = 0 (no >24)', near(m.largeLeakPct, 0, 0.01), m.largeLeakPct);
    ok('leakSqi = 1 (clean)', near(leakSqi(m), 1, 1e-9), leakSqi(m));

    // session + night + off-mask gap (two sessions, one night)
    var s1 = buildSession(prepare(_synthRaw({ hours: 4 })), { fname: 'a' });
    var raw2 = _synthRaw({ hours: 3 });
    raw2.t0Ms = s1.endMs + 20 * 60000; // 20-min off-mask gap
    var s2 = buildSession(prepare(raw2), { fname: 'b' });
    var night = buildNight([s2, s1]); // intentionally out of order
    ok('night anchor = earliest session', night.t0Ms === s1.t0Ms, fmtDateTime(night.t0Ms));
    var fnameOrder = night.sessions
      .map(function (x) {
        return x.fname;
      })
      .join(',');
    ok('sessions sorted by t0Ms — first is "a"', night.sessions[0].fname === 'a', fnameOrder);
    ok('sessions sorted by t0Ms — second is "b"', night.sessions[1].fname === 'b', fnameOrder);
    ok('exactly one off-mask gap', night.offMaskGaps.length === 1, JSON.stringify(night.offMaskGaps));
    ok('that off-mask gap ≈ 20 min', near((night.offMaskGaps[0] || {}).gapMin, 20, 0.2), JSON.stringify(night.offMaskGaps));
    ok('off-mask gap carries afterIdx (render/fusion contract)', night.offMaskGaps[0].afterIdx === 0, JSON.stringify(night.offMaskGaps[0]));
    ok('therapyHours ≈ 7 (4+3, no 24h jump)', near(night.therapyHours, 7, 0.05), night.therapyHours);
    ok('overnight stays monotonic (gap > 0)', (night.offMaskGaps[0].gapMin ?? -1) > 0, night.offMaskGaps[0].gapMin);

    // longitudinal compliance
    var lng = buildLongitudinal([{ therapyHours: 7 }, { therapyHours: 3.5 }, { therapyHours: 6 }, { therapyHours: 5 }]);
    ok('compliancePct = 75 (3/4 nights ≥4h)', near(lng.compliancePct, 75, 0.01), lng.compliancePct);

    // multi-night longitudinal trends (OxyDex-style)
    var mkN = function (day, hrs, ahi) {
      return { t0Ms: Date.UTC(2026, 5, day, 22, 30, 0), therapyHours: hrs, metrics: { usageHours: hrs, residualAHI: ahi, centralIndex: 0, largeLeakPct: 0 }, sessions: [] };
    };
    var hist = [mkN(1, 5, 8), mkN(2, 5.5, 7), mkN(3, 6, 6), mkN(4, 6.5, 5), mkN(5, 7, 4), mkN(6, 7, 3), mkN(7, 7.5, 2)];
    var lng2 = /** @type {any} */ (buildLongitudinal(hist));
    ok('longitudinal: usageTrend7d > 0 (usage rising)', lng2.usageTrend7d > 0, lng2.usageTrend7d);
    ok('longitudinal: ahiTrend30d block present', !!lng2.ahiTrend30d, JSON.stringify(lng2.ahiTrend30d));
    ok('longitudinal: ahiTrend30d mean ≈ 5 over 7 nights', near((lng2.ahiTrend30d || {}).mean, 5, 0.6), JSON.stringify(lng2.ahiTrend30d));
    ok('longitudinal: chronological order independent of input order', buildLongitudinal(hist.slice().reverse()).usageTrend7d === lng2.usageTrend7d, 'reversed == forward');
    // Was `if (root.CPAPCross)` — an UNGUARDED read that threw outright under CommonJS
    // (root is null there), so `node cpapdex-dsp.js --selftest` had never reached this
    // point. Since §F5 makes CPAPCross resolve in BOTH realms, the block is now always
    // expected and the assertion is unconditional — which is what makes the fix gated.
    var xn = lng2.crossNight || {},
      xnMetrics = xn.metrics || {};
    ok('longitudinal: crossNight block present (CPAPCross resolved in this realm)', !!lng2.crossNight, JSON.stringify(xn.schema || xn.doc || null));
    ok('longitudinal: crossNight carries a metrics block', !!xn.metrics, JSON.stringify(Object.keys(xn)));
    ok('longitudinal: crossNight metrics carry residualAHI', !!xnMetrics.residualAHI, JSON.stringify(xnMetrics));

    // parseTimestamp mirror — floating + fractional seconds (Clock Contract §2)
    var pt1 = parseTimestamp('20260612_222830');
    var pt1v = /** @type {any} */ (pt1 || {});
    ok('parseTimestamp: filename prefix parses at all', !!pt1, JSON.stringify(pt1));
    ok('parseTimestamp: filename prefix → floating tMs', pt1v.tMs === Date.UTC(2026, 5, 12, 22, 28, 30), JSON.stringify(pt1));
    ok('parseTimestamp: a filename prefix carries no zone (offsetMin null)', pt1v.offsetMin === null, JSON.stringify(pt1));
    var pt2 = parseTimestamp('2026-06-12 22:28:30.250');
    var pt2v = /** @type {any} */ (pt2 || {});
    ok('parseTimestamp: ISO parses at all', !!pt2, JSON.stringify(pt2));
    ok('parseTimestamp: ISO captures fractional seconds (ms)', pt2v.tMs === Date.UTC(2026, 5, 12, 22, 28, 30, 250), JSON.stringify(pt2));
    ok('parseTimestamp: stamp-less → null (never now())', parseTimestamp('no clock here') === null);

    /* The digit run is BOUNDED (§2 step 4). Each accept below sits beside the reject it differs
       from by one leading or trailing digit, so dropping `(?:^|\D)` or `(?!\d)` turns a PAIR red
       rather than leaving a far-out case green. §2.7 cannot reach any of these: the window the
       unbounded pattern took spells a legal date and a legal time. */
    var _ptMs = function (raw) {
      var r = parseTimestamp(raw);
      return r ? r.tMs : null;
    };
    var _real = Date.UTC(2026, 5, 12, 22, 28, 30);
    ok('parseTimestamp: a real SD-card name is unchanged by the bound', _ptMs('20260612_222830_BRP.edf') === _real, JSON.stringify(_ptMs('20260612_222830_BRP.edf')));
    ok('parseTimestamp: a bare 14-digit stamp is unchanged by the bound', _ptMs('20260612222830') === _real, JSON.stringify(_ptMs('20260612222830')));
    ok('parseTimestamp: a stamp after a NON-digit still parses', _ptMs('SN20260612222830_BRP.edf') === _real, JSON.stringify(_ptMs('SN20260612222830_BRP.edf')));
    ok('parseTimestamp: a leading digit before the run → null (was 2026-06-12 22:28:30)', _ptMs('9920260612_222830_BRP.edf') === null, JSON.stringify(_ptMs('9920260612_222830_BRP.edf')));
    ok('parseTimestamp: a trailing digit after the run → null (was 2026-06-12 22:28:30)', _ptMs('20260612_2228301') === null, JSON.stringify(_ptMs('20260612_2228301')));
    ok('parseTimestamp: an 18-digit serial → null (was 2026-06-12 22:28:30)', _ptMs('202606122228301234') === null, JSON.stringify(_ptMs('202606122228301234')));
    ok('parseTimestamp: a five-digit ISO year → null (was 2026-06-12 22:28:30)', _ptMs('12026-06-12 22:28:30') === null, JSON.stringify(_ptMs('12026-06-12 22:28:30')));
    ok('parseTimestamp: an ISO stamp after a NON-digit still parses', _ptMs('x2026-06-12 22:28:30') === _real, JSON.stringify(_ptMs('x2026-06-12 22:28:30')));
    ok(
      'parseTimestamp: a four-digit ISO fraction keeps its first three (no right bound on the ISO arm)',
      _ptMs('2026-06-12 22:28:30.1234') === Date.UTC(2026, 5, 12, 22, 28, 30, 123),
      JSON.stringify(_ptMs('2026-06-12 22:28:30.1234'))
    );

    // ════════ STEP 2 ADDITIONS — real-signal adapter, self-gate, QC lane ════════

    // ── oximeter self-gate (Part A, mirrored) ──
    var spA = [],
      puA = []; // 1.5 s cliff 98→67 w/ pulse flatline
    for (var i = 0; i < 30; i++) {
      spA.push(98);
      puA.push(60);
    }
    spA.push(82);
    puA.push(NaN);
    spA.push(67);
    puA.push(NaN);
    for (var i = 32; i < 50; i++) {
      spA.push(67);
      puA.push(NaN);
    }
    var evA = { onset: 30, startIdx: 30, nadirIdx: 31, endIdx: 49, depth: 31, duration: 19 };
    selfGateDesat(evA, puA, spA);
    ok('self-gate: 1.5 s cliff ⇒ artifact', evA.artifact === true, evA.artifact);
    ok('self-gate: 1.5 s cliff reason is nonphysiologic-kinetics', evA.reason === 'nonphysiologic-kinetics', evA.reason);

    var spB = [],
      puB = []; // gentle 30 s desat, valid pulse
    for (var i = 0; i < 20; i++) {
      spB.push(96);
      puB.push(60);
    }
    for (var i = 0; i < 30; i++) {
      spB.push(96 - i * 0.27);
      puB.push(60);
    }
    for (var i = 0; i < 20; i++) {
      spB.push(88 + i * 0.4);
      puB.push(60);
    }
    var evB = { onset: 20, startIdx: 20, nadirIdx: 49, endIdx: 50, depth: 8, duration: 30 };
    selfGateDesat(evB, puB, spB);
    ok('self-gate: gentle 30 s desat w/ valid pulse ⇒ kept', evB.artifact === false, evB.reason);

    var puC = puB.map(function () {
      return 0;
    }); // perfusion collapse (pulse all out-of-band)
    var evC = { onset: 20, startIdx: 20, nadirIdx: 49, endIdx: 50, depth: 8, duration: 30 };
    selfGateDesat(evC, puC, spB);
    ok('self-gate: <50% valid pulse ⇒ artifact', evC.artifact === true, evC.artifact);
    ok('self-gate: <50% valid pulse reason is perfusion-collapse', evC.reason === 'perfusion-collapse', evC.reason);

    // ── leak L/s → L/min conversion (dim-driven) ──
    ok('leakToLpm: L/s ×60', leakToLpm({ data: Float32Array.from([0.5]), dim: 'L/s' })[0] === 30);
    ok('leakToLpm: L/min unchanged', leakToLpm({ data: Float32Array.from([12]), dim: 'L/min' })[0] === 12);
    /* One assertion, one claim — a compound `ok` here asserts less than it reads as. */
    var _lkBlank = { data: Float32Array.from([0.5]), dim: '' };
    var _lkOdd = { data: Float32Array.from([0.5]), dim: 'kg' };
    ok('leakToLpm: a blank unit converts nothing', leakToLpm(_lkBlank) === null);
    ok('leakUnitReason: a blank unit is unstated', leakUnitReason(_lkBlank) === 'leak-unit-unstated');
    ok('leakToLpm: an unrecognised unit converts nothing', leakToLpm(_lkOdd) === null);
    ok('leakUnitReason: an unrecognised unit says so', leakUnitReason(_lkOdd) === 'leak-unit-unrecognised');
    /* A lane of only non-finite cells counted 0 breaths at rate 0 before batch 111 A1. */
    var _brNaN = detectBreaths({ data: Float64Array.from([NaN, NaN, NaN, NaN]), fs: 25 }, 1, {}) || { breathCount: 0, breathRateReason: 'the detector refused the call itself' };
    ok('detectBreaths: an all-NaN lane counts no breath', _brNaN.breathCount === null);
    ok('detectBreaths: an all-NaN lane names the empty lane', _brNaN.breathRateReason === 'flow lane holds no finite sample');

    // ── EVE/CSL mapping ──
    var evMap = eveEvents(
      [
        { class: 'Obstructive Apnea', durSec: 10, tMs: 1000, onsetSec: 1 },
        { class: 'Cheyne-Stokes', durSec: 60, tMs: 2000, onsetSec: 2 }
      ],
      0
    );
    ok('eveEvents drops Cheyne-Stokes — exactly one event survives', evMap.length === 1, JSON.stringify(evMap));
    ok('eveEvents maps the survivor to OA', (evMap[0] || {}).type === 'OA', JSON.stringify(evMap));
    ok(
      'periodicBreathingSec sums CS/PB spans',
      periodicBreathingSec([
        { class: 'Cheyne-Stokes', durSec: 60 },
        { class: 'Hypopnea', durSec: 10 }
      ]) === 60
    );
    /* MULTINIGHT-CORPUS-FINDINGS §1 — the encoding a REAL AirSense 11 writes. Every case below
       returned 0 before the fix, which is why 197 real nights reported no periodic breathing. */
    ok(
      'periodicBreathingSec pairs CSR Start/End markers (durSec 0 — the real device encoding)',
      periodicBreathingSec([
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 13049, boundary: 'start' },
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 14918, boundary: 'end' }
      ]) === 1869
    );
    ok(
      'periodicBreathingSec: marker pairs and duration TALs coexist in one file',
      periodicBreathingSec([
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 100, boundary: 'start' },
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 160, boundary: 'end' },
        { class: 'PeriodicBreathing', durSec: 40, onsetSec: 300 }
      ]) === 100
    );
    ok(
      'periodicBreathingSec: annotations are paired in ONSET order, not array order',
      periodicBreathingSec([
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 160, boundary: 'end' },
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 100, boundary: 'start' }
      ]) === 60
    );
    var pbOpen = periodicBreathingSpans([{ class: 'Cheyne-Stokes', durSec: 0, onsetSec: 200, boundary: 'start' }], 500);
    ok('periodicBreathingSpans: a Start still open at EOF closes at the session end', pbOpen.sec === 300, JSON.stringify(pbOpen));
    ok('periodicBreathingSpans: …and that Start is counted as unpaired', pbOpen.unpairedStart === 1, JSON.stringify(pbOpen));
    var pbNoDur = periodicBreathingSpans([{ class: 'Cheyne-Stokes', durSec: 0, onsetSec: 200, boundary: 'start' }]);
    ok('periodicBreathingSpans: an open Start with NO session length contributes nothing (never guessed)', pbNoDur.sec === 0, JSON.stringify(pbNoDur));
    ok('periodicBreathingSpans: …and it is still counted as unpaired', pbNoDur.unpairedStart === 1, JSON.stringify(pbNoDur));
    var pbOrphan = periodicBreathingSpans([{ class: 'Cheyne-Stokes', durSec: 0, onsetSec: 200, boundary: 'end' }], 500);
    ok('periodicBreathingSpans: an End with no Start is discarded, never back-dated to zero', pbOrphan.sec === 0, JSON.stringify(pbOrphan));
    ok('periodicBreathingSpans: …and that End is counted as unpaired', pbOrphan.unpairedEnd === 1, JSON.stringify(pbOrphan));
    var pbNest = periodicBreathingSpans(
      [
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 100, boundary: 'start' },
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 150, boundary: 'start' },
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 200, boundary: 'end' }
      ],
      500
    );
    ok('periodicBreathingSpans: repeated Starts do not nest — the first owns the span', pbNest.sec === 100, JSON.stringify(pbNest));
    ok('periodicBreathingSpans: …and the repeat yields ONE span, not two', pbNest.spans === 1, JSON.stringify(pbNest));
    var pbNoOnsetEnd = periodicBreathingSpans(
      [
        { class: 'Cheyne-Stokes', durSec: 0, onsetSec: 0, boundary: 'start' },
        { class: 'Cheyne-Stokes', durSec: 0, boundary: 'end' }
      ],
      500
    );
    ok('periodicBreathingSpans: an End with NO onset closes nothing, never a zero-second span', pbNoOnsetEnd.onsetAbsent === 1 && pbNoOnsetEnd.sec === 500, JSON.stringify(pbNoOnsetEnd));
    var pbNoOnsetStart = periodicBreathingSpans([{ class: 'Cheyne-Stokes', durSec: 0, boundary: 'start' }], 500);
    ok('periodicBreathingSpans: a Start with NO onset opens nothing, never at lights-out', pbNoOnsetStart.onsetAbsent === 1 && pbNoOnsetStart.sec === 0, JSON.stringify(pbNoOnsetStart));
    var sessMk = /** @type {any} */ (buildSessionFromEdf(_synthEdfSet({ csMarkers: true }), { fname: 'sM' }));
    var sessDur = /** @type {any} */ (buildSessionFromEdf(_synthEdfSet({ cs: true }), { fname: 'sD' }));
    ok('buildSessionFromEdf: the CSR Start/End marker encoding yields 120 s', sessMk.pbSec === 120, String(sessMk.pbSec));
    ok('buildSessionFromEdf: the durSec encoding of the SAME span also yields 120 s', sessDur.pbSec === 120, String(sessDur.pbSec));

    // ── full EDF-set integration: buildSessionFromEdf on a synthetic file-set ──
    var sess = /** @type {any} */ (buildSessionFromEdf(_synthEdfSet({ cs: true }), { fname: 's1' }));
    var uh = 600 / 3600;
    ok('EDF session: usageHours ≈ 0.167', near(sess.usageHours, uh, 0.01), sess.usageHours);
    // The synthetic EDF set is a 10-MINUTE clip (2 × 5-min windows). You cannot tell a fixed machine
    // from an auto-titrating one in ten minutes, so the honest answer is "don't know" — and §F2's
    // whole point is that the old rule answered anyway (it called this "CPAP" off a bare IQR).
    ok('EDF session: mode = null on a 10-min clip (too short to judge — never a default label)', sess.mode === null, sess.mode);

    /* ── §F2: the mode heuristic. The OLD rule was `rawIQR > 1.0 ⇒ APAP`, which on ~180 real nights
     flipped 57× because it was measuring EPR, not auto-titration. These are the metamorphic cases
     that distinguish the two — and the FIRST one FAILS under the old rule by construction. ── */
    var FS = 0.5,
      WIN = FS * 300; // 0.5 Hz PLD; 150 samples per 5-min window
    function press(n, fn) {
      var a = [];
      for (var i = 0; i < n; i++) a.push(fn(i));
      return a;
    }
    // a minimal session _pool carrying just what nightMetrics needs to pool a mode
    function mkPool(m) {
      return {
        pressureMaskOn: [10, 10, 10],
        epapMaskOn: [],
        leakMaskOn: [],
        usageHours: 4,
        nApnea: 0,
        nOA: 0,
        nCA: 0,
        nH: 0,
        nRE: 0,
        pbSec: 0,
        durSec: 14400,
        maskOnLatency: 0.5,
        mode: m,
        pressureEnvIqr: 0.1
      };
    }

    // (1) THE CONFOUND — a FIXED-pressure machine with aggressive EPR (3 cmH₂O expiratory dip).
    //     Raw IQR ≈ 3 ⇒ the old rule calls this "APAP". It is a fixed CPAP.
    var eprFixed = press(WIN * 8, function (i) {
      return i % 2 === 0 ? 10 : 7;
    });
    ok('§F2 the OLD bare-IQR rule misfires on EPR (raw IQR > 1 on a FIXED machine)', _iqr(eprFixed) > 1.0, _iqr(eprFixed));
    ok('§F2 fixed pressure + strong EPR ⇒ CPAP (envelope is EPR-immune)', classifyMode(eprFixed, FS).mode === 'CPAP', classifyMode(eprFixed, FS).mode);
    ok('§F2   … and its envelope IQR is ~0 despite a raw IQR of 3', /** @type {any} */ (classifyMode(eprFixed, FS)).envIqr <= MODE_CPAP_MAX, /** @type {any} */ (classifyMode(eprFixed, FS)).envIqr);

    // (2) a genuinely auto-titrating machine: pressure ramps 8 → 14 over the night, EPR on top.
    var apap = press(WIN * 8, function (i) {
      var base = 8 + 6 * (i / (WIN * 8));
      return i % 2 === 0 ? base : base - 3;
    });
    ok('§F2 auto-titrating pressure ⇒ APAP', classifyMode(apap, FS).mode === 'APAP', classifyMode(apap, FS).mode);

    // (3) the dead-band: an envelope spread BETWEEN the thresholds is `null`, not a coin-flip.
    //     27% of real nights sat within ±0.2 of the old 1.0 cut — those are exactly these.
    // an 8-window ramp of total range R has envelope IQR ≈ R/2 → R = 1.5 lands IQR ≈ 0.75,
    // i.e. squarely between MODE_CPAP_MAX (0.5) and MODE_APAP_MIN (1.0).
    var borderline = press(WIN * 8, function (i) {
      return 10 + (1.5 * Math.floor(i / WIN)) / 7;
    });
    var bMode = /** @type {any} */ (classifyMode(borderline, FS));
    ok('§F2 an indeterminate envelope ⇒ mode null (REFUSES to guess)', bMode.mode === null, bMode.mode + ' @ ' + bMode.envIqr);
    ok('§F2 …and that envelope really is above the CPAP ceiling', bMode.envIqr > MODE_CPAP_MAX, bMode.envIqr + ' vs ' + MODE_CPAP_MAX);
    ok('§F2 …and below the APAP floor — i.e. genuinely in the dead band', bMode.envIqr < MODE_APAP_MIN, bMode.envIqr + ' vs ' + MODE_APAP_MIN);

    // (4) too little mask-on time to judge ⇒ null (never a default label)
    ok(
      '§F2 < 20 min of therapy ⇒ mode null (not "CPAP" by default)',
      classifyMode(
        press(WIN * 2, function () {
          return 10;
        }),
        FS
      ).mode === null
    );
    ok('§F2 no pressure at all ⇒ mode null, no throw', classifyMode([], FS).mode === null);

    // (5) THE STABILITY GUARD — a night is labelled only if every session AGREES.
    /* ── FOLLOWUPS §1: the PER-NIGHT mode label is RETIRED ─────────────────────────────────────
     Measured on the real 182-night corpus: the same envelope statistic judged PER NIGHT flipped
     the label 7× ; judged on a rolling 7-night median it flipped 0×. The device did not change 7
     times — a DEVICE SETTING is not a per-night fact, so no per-night guard can rescue it (the
     old guard pooled SESSIONS within a night; the quantity is stable ACROSS nights). The call now
     lives ONLY in buildLongitudinal. A night reports `pressureEnvIqr` — a measurement — and names
     no device setting. ── */
    var nmAgree = nightMetrics([{ _pool: mkPool('CPAP') }, { _pool: mkPool('CPAP') }]);
    var nmSplit = nightMetrics([{ _pool: mkPool('CPAP') }, { _pool: mkPool('APAP') }]);
    ok('§1 the agreeing-sessions night was built at all', !!nmAgree, JSON.stringify(nmAgree));
    ok('§1 night mode is ALWAYS null — even when every session agrees (a night cannot name a device setting)', (nmAgree || {}).mode === null, (nmAgree || {}).mode);
    ok('§1 the disagreeing-sessions night was built at all', !!nmSplit, JSON.stringify(nmSplit));
    ok('§1 night mode is null when sessions disagree too', (nmSplit || {}).mode === null, (nmSplit || {}).mode);
    ok(
      '§1 a night still reports pressureEnvIqr (the measurement survives; only the CLAIM is retired)',
      nmAgree && nmAgree.pressureEnvIqr != null && isFinite(nmAgree.pressureEnvIqr),
      nmAgree && nmAgree.pressureEnvIqr
    );

    /* ── the LONGITUDINAL call — where the evidence actually lives ── */
    var mkNight = function (envIqr) {
      return { metrics: { pressureEnvIqr: envIqr, usageHours: 7, residualAHI: 2 }, t0Ms: null };
    };
    var runOf = function (v, n) {
      var a = [];
      for (var z = 0; z < n; z++) a.push(mkNight(v));
      return a;
    };

    ok('§1 longitudinal: < 7 nights ⇒ null (not enough evidence for a SETTING)', classifyModeLongitudinal(runOf(1.4, 6)).mode === null, classifyModeLongitudinal(runOf(1.4, 6)).mode);
    ok('§1 longitudinal: a run of auto-titrating nights ⇒ APAP', classifyModeLongitudinal(runOf(1.4, 10)).mode === 'APAP', classifyModeLongitudinal(runOf(1.4, 10)).mode);
    ok('§1 longitudinal: a run of flat-envelope nights ⇒ CPAP', classifyModeLongitudinal(runOf(0.2, 10)).mode === 'CPAP', classifyModeLongitudinal(runOf(0.2, 10)).mode);
    ok('§1 longitudinal: a run in the dead-band ⇒ null (still refuses to guess)', classifyModeLongitudinal(runOf(0.75, 10)).mode === null, classifyModeLongitudinal(runOf(0.75, 10)).mode);

    // THE POINT: a MEDIAN over nights is robust to the nightly scatter that made the per-night label
    // flip. Two outlier nights inside a run of ten do not move the setting — which is exactly what a
    // "setting" must mean. (Per-night, those two outliers WOULD each have flipped the label.)
    var noisy = runOf(1.4, 8).concat([mkNight(0.2), mkNight(0.3)]); // 2 of 10 nights look "fixed"
    ok('§1 longitudinal: outlier nights do NOT flip the setting (the per-night label would have)', classifyModeLongitudinal(noisy).mode === 'APAP', classifyModeLongitudinal(noisy).mode);

    var lb = buildLongitudinal(runOf(1.4, 10));
    ok('§1 buildLongitudinal surfaces mode', lb.mode === 'APAP', String(lb.mode));
    ok('§1 buildLongitudinal surfaces modeEnvIqr', lb.modeEnvIqr != null, String(lb.modeEnvIqr));
    ok('§1 buildLongitudinal surfaces modeNights', lb.modeNights === 10, String(lb.modeNights));
    ok('§1 buildLongitudinal on ONE night ⇒ mode null (a night is not a setting)', buildLongitudinal(runOf(1.4, 1)).mode === null);
    ok('EDF session: EPR delta ≈ 3', near(sess.metrics.eprDelta, 3, 0.3), sess.metrics.eprDelta);
    ok('EDF session: epap95 present (expiratory P95 ≈ 7)', near(sess.metrics.epap95, 7, 0.5), sess.metrics.epap95);
    ok('EDF session: medianLeak ≈ 4.8 L/min (L/s×60)', near(sess.metrics.medianLeak, 4.8, 0.4), sess.metrics.medianLeak);
    ok('EDF session: AHI = 4 apneas+hypopnea / hr', near(sess.metrics.residualAHI, 4 / uh, 0.5), sess.metrics.residualAHI);
    ok('EDF session: obstructiveIndex from 2 OA', near(sess.metrics.obstructiveIndex, 2 / uh, 0.5), sess.metrics.obstructiveIndex);
    ok('EDF session: reraIndex from 1 RERA', near(sess.metrics.reraIndex, 1 / uh, 0.5), sess.metrics.reraIndex);
    /* MULTINIGHT-CORPUS-FINDINGS-FOLLOWUPS §3 — the control the assertion above needs: a session with
       NO RERA annotation must report ABSENCE, not a measured-looking 0. (The device DOES score RERA,
       as the text "Arousal"; a session that carries none still cannot prove that, board #13986.) */
    var _noRera = /** @type {any} */ (buildSessionFromEdf(_synthEdfSet({ noRera: true }), { fname: 'nr' }));
    ok('EDF session: no RERA annotation ⇒ reraIndex null, never 0 (absence is not a zero)', _noRera.metrics.reraIndex === null, _noRera.metrics.reraIndex);
    ok(
      '…while its sibling apnea indices still report real numbers (the null is scoped, not blanket)',
      _noRera.metrics.residualAHI != null && _noRera.metrics.centralIndex != null,
      JSON.stringify({ ahi: _noRera.metrics.residualAHI, cai: _noRera.metrics.centralIndex })
    );
    ok('EDF session: periodicBreathingPct = 20% (120/600 s)', near(sess.metrics.periodicBreathingPct, 20, 0.5), sess.metrics.periodicBreathingPct);
    ok('EDF session: breathRate ≈ 15 brpm (flow-derived)', near(sess.metrics.breathRate, 15, 3), sess.metrics.breathRate);
    ok('EDF session: SA2 sentinel ⇒ oximetry lane unavailable', sess.oximetry.available === false, JSON.stringify(sess.oximetry));
    ok('EDF session: …and the reason names the disconnected oximeter', sess.oximetry.reason === 'oximeter-not-connected', JSON.stringify(sess.oximetry));

    // ── oximetry lane WHEN a valid oximeter + a real desat is present ──
    var sessO = /** @type {any} */ (buildSessionFromEdf(_synthEdfSet({ oxi: true }), {}));
    ok('EDF session: valid oximeter ⇒ lane available', sessO.oximetry.available === true, JSON.stringify(sessO.oximetry));
    ok('EDF session: real desat detected', sessO.oximetry.desatCount >= 1, JSON.stringify(sessO.oximetry));
    ok('EDF session: …and it was NOT self-gated as an artifact', sessO.oximetry.artifactCount === 0, JSON.stringify(sessO.oximetry));
    ok('EDF session: spo2Nadir ≈ 89', near(sessO.oximetry.spo2Nadir, 89, 1.5), sessO.oximetry.spo2Nadir);

    // ── injected squeeze: a real-looking desat with a perfusion collapse is gated out of ODI ──
    var sessSq = /** @type {any} */ (buildSessionFromEdf(_synthEdfSet({ oxi: true, squeeze: true }), {}));
    ok('EDF session: injected squeeze flagged artifact + excluded from ODI', sessSq.oximetry.artifactCount >= 1, JSON.stringify(sessSq.oximetry));

    // ── night-level pooled metrics from real sessions ──
    var nightR = buildNight([buildSessionFromEdf(_synthEdfSet({}), { fname: 'n1' })]);
    ok('night carries a pooled metrics block', !!nightR.metrics, JSON.stringify(nightR.metrics));
    ok('night metrics pooled from sessions (AHI present)', (nightR.metrics || {}).residualAHI != null, JSON.stringify(nightR.metrics));

    return { pass: pass, fail: fail, log: log };
  }

  /* ════════════════════════════════════════════════════════════════════════
   PHASE-9 SIGNAL-ADAPTER — namespaced node surface (CPAPDex.compute)
   (SIGNAL-ADAPTER-PHASE9-REMAINING-NODES, node 4/4 — the CPAPDex leg.)
   ────────────────────────────────────────────────────────────────────────
   FRAME-SHAPE DECISION (owned by GENERIC-EMIT-GATE-FOLLOWUPS-I §1 — recorded
   here + in cpapdex-registry.js + the export `doc`): a `SignalFrame` has NO
   event carrier, but CPAPDex's headline value is the device-scored EVE/CSL
   events (AHI/OA/CA/H/RERA/PB) the firmware writes into the EDF ANNOTATIONS —
   graded `measured`, NOT derivable from the flow waveform. So:
     • A NEW `cpap` SignalSpec entry (kind:'samples', unit 'L/s') makes the 25 Hz
       BRP FLOW waveform the canonical sample payload (so validateFrame passes:
       a samples frame needs samples + fs>0). This is option (b)+(c) of the §1
       fork: the device-scored events + the rest of the decoded multi-signal set
       ride as a STRUCTURED SIDECAR on the frame (`frame.edfSets` = the decoded
       {BRP,PLD,SA2,EVE,CSL} set(s)) — exactly how ECG carries deviceRR/deviceACC
       companions (PPGDEX-FOLLOWUPS §8 pattern). No validateFrame change needed
       (extra frame fields are allowed; the flow `samples` satisfies the contract).
     • CPAPDex goes emittable via SignalOrchestrate.canEmit('cpap') + the
       emitCpapNodeExport dispatch + a generic-gate provider — WITHOUT a classic
       text-stream adapter. The Data Unifier / OverDex ingest boundary is
       readAsText (data-unifier-app.js), which CANNOT round-trip a BINARY EDF
       file, so a registered text adapter would receive mangled bytes and have to
       fabricate — dishonest. EDF binary ingest stays the CPAPDex APP's job (it
       reads ArrayBuffers). The generic-emit gate's DRIVER 2 (canEmit-bound) still
       FORCES a schema-valid orchestrate emit path here, so the shape can't drift.
   compute() is SELF-CONTAINED (CONTRIBUTING §6): it runs the node's REAL pipeline
   (buildSessionFromEdf → buildNight) and hands the night to the SAME shared
   builder the app uses (CpapFusion.cpapBuildExport — ONE event source, byte-
   identical to the app's exportNight), resolved lazily + typeof-guarded.
   ════════════════════════════════════════════════════════════════════════ */
  // Resolve a `night` (buildNight output) from any accepted compute() input:
  //   · a canonical cpap SignalFrame carrying `edfSets` (decoded {BRP,PLD,SA2,EVE,CSL} set(s));
  //   · a single already-decoded EDF set ({BRP|PLD|SA2…});
  //   · an array of decoded sets;
  //   · an already-built night (has sessions[].metrics) or { night }.
  /* The one night of an input. Sets of several nights make no one night, so this refuses them and
     names the reader that takes them. */
  function _nightFromInput(input) {
    var nights = _nightsFromInput(input);
    if (!nights) return null;
    if (nights.length > 1) throw new Error('CPAPDex: these sets hold ' + nights.length + ' nights, and one night was asked for. CPAPDex.compute gives each night its own export');
    return nights[0];
  }
  /* The nights of an input, in time order. The sessions go into nights by `groupByNight`, as on the
     page, so two evenings never pool into one AHI. */
  function _nightsFromInput(input) {
    if (!input || typeof input !== 'object') return null;
    // already a night (a session carries a computed metric surface)?
    if (Array.isArray(input.sessions) && input.sessions.length && input.sessions[0] && input.sessions[0].metrics) return [input];
    if (input.night && Array.isArray(input.night.sessions)) return [input.night];
    // canonical cpap frame sidecar, or an explicit decoded-set array
    var sets = input.edfSets || input.sets || null;
    // a single decoded EDF set handed straight in
    if (!sets && (input.PLD || input.BRP || input.SA2 || input.EVE)) sets = [input];
    if (!Array.isArray(sets) || !sets.length) return null;
    /* CPAP-CLOCK-CONSUMER §4 — the headless path (OverDex, the Unifier) takes the same companions the
       app does, as `clockCompanions` beside the sets, and DECLARES each session's alignment by the same
       function. It never moves a tMs: device time stays verbatim (INV3/INV4 of
       CPAPDEX-STR-SUMMARY-INGEST), and a consumer that wants the host axis adds `shiftMs` (board #9704).
       A caller that passes no companion gets rung none, and the export says so. */
    var comps = Array.isArray(input.clockCompanions) ? input.clockCompanions : null;
    var sessions = [];
    for (var i = 0; i < sets.length; i++) {
      var al = null;
      if (comps) {
        var th = sets[i] && (sets[i].PLD || sets[i].BRP || sets[i].SA2);
        al = clockAlignment(comps, th && th.clock ? th.clock.t0Ms : null);
      }
      var s = buildSessionFromEdf(sets[i], { fname: (sets[i] && sets[i]._fname) || 'set' + i });
      if (s) {
        if (al) s.clockAlignment = al;
        sessions.push(s);
      }
    }
    if (!sessions.length) return null;
    var nights = groupByNight(sessions).map(buildNight).sort(_cdByStamp('t0Ms'));
    attachEventOnlySets(nights, sets);
    if (comps)
      nights.forEach(function (n) {
        n.clockAlignment = nightClockAlignment(n.sessions);
      });
    return nights;
  }
  // Headless public surface — decoded EDF → night → shared node-export builder.
  // Accepts the canonical cpap SignalFrame (edfSets sidecar), a decoded set, or a night.
  function compute(input, opts) {
    opts = opts || {};
    var nights = _nightsFromInput(input);
    if (!nights) throw new Error('CPAPDex.compute: need a cpap SignalFrame (with edfSets), a decoded EDF set {BRP,PLD,SA2,EVE,CSL}, or a night object');
    // ONE event source: the SAME builder cpapdex-app.js exportNight uses → the
    // Unifier/OverDex export is byte-identical to the app's (brief §1B parity).
    var fusion = root && root.CpapFusion,
      build = fusion && fusion.cpapBuildExport;
    if (typeof build !== 'function') throw new Error('CPAPDex.compute: CpapFusion.cpapBuildExport unavailable — co-load cpapdex-fusion.js in this realm (it carries the shared node-export builder)');
    if (nights.length > 1) return fusion.cpapBuildMultiNightExport(nights, null, opts);
    return build(nights[0], opts);
  }

  /* ── STR.edf DAILY SUMMARY (CPAPDEX-STR-SUMMARY-INGEST-2026-08-21) ───────────────────────────────
   CPAPDex ingests only the per-session waveform EDFs (BRP/PLD/SA2/EVE) and computes everything from
   them; the device's own daily-summary STR.edf carries three things the waveforms CANNOT give — the
   device-DECLARED therapy mode (vs our inferred `classifyMode`), the device-scored RERA index (RIN;
   we cannot compute RERA from flow), and the PRESCRIPTION (S.* settings). This is a PURE parse over
   CpapEdf.readEDF's signal map. It attaches as NEW fields and never touches the validated inference.

   Encodings (decoded from a real STR.edf 2026-08-21): Date = days since 1970 (one/record); MaskOn/Off
   = minutes since NOON (≤20 session slots/record, -1 = unused); settings/mode/RIN/CSR = one/record.
   readEDF already returns physical-unit values, so no re-scaling here. */
  var STR_NOON_MS = 12 * 3600 * 1000;
  // ResMed AirSense OPERATING_MODE (airbreak 0x020D) — map ONLY the known codes; an unmapped code
  // yields deviceMode:null (never a fabricated label — mirrors classifyMode's null-not-a-coin-flip).
  var STR_MODE = { 0: 'CPAP', 1: 'APAP' };
  function _strSig(edf, label) {
    return edf && edf.signals && edf.signals[label] ? edf.signals[label] : null;
  }
  function _strAt(sig, rec, spr, k) {
    // physical value of signal `sig` at record `rec`, sample `k` (spr = samples/record); null if absent
    if (!sig || !sig.data) return null;
    var idx = rec * spr + (k || 0);
    return idx < sig.data.length ? sig.data[idx] : null;
  }
  function parseStrSummary(edf) {
    var dateSig = _strSig(edf, 'Date');
    if (!dateSig || !dateSig.data || !dateSig.data.length) return [];
    var nRec = dateSig.data.length; // Date is 1 sample/record → record count
    var onSig = _strSig(edf, 'MaskOn'),
      offSig = _strSig(edf, 'MaskOff');
    var onSpr = onSig ? onSig._spr || 1 : 1,
      offSpr = offSig ? offSig._spr || 1 : 1;
    var modeSig = _strSig(edf, 'Mode'),
      rinSig = _strSig(edf, 'RIN'),
      csrSig = _strSig(edf, 'CSR'),
      durSig = _strSig(edf, 'Duration');
    // prescription signals — label → output key (present-or-null, never fabricated)
    var RX = {
      eprEnable: 'S.EPR.EPREnable',
      eprType: 'S.EPR.EPRType',
      eprLevel: 'S.EPR.Level',
      rampMin: 'S.RampTime',
      pressMax: 'S.A.MaxPress',
      pressMin: 'S.A.MinPress',
      pressSet: 'S.C.Press',
      mask: 'S.Mask',
      tube: 'S.Tube',
      humLevel: 'S.HumLevel'
    };
    var out = [];
    for (var r = 0; r < nRec; r++) {
      var days = dateSig.data[r];
      if (!(days >= 0) || days > 24836) continue; // out-of-range Date ⇒ drop (never fabricate a day)
      var dateMs = Date.UTC(1970, 0, 1) + Math.round(days) * 86400000;
      // sessions: noon-anchored MaskOn/MaskOff pairs, -1 fill dropped
      var sessions = [];
      var nSlot = Math.min(onSpr, offSpr);
      for (var k = 0; k < nSlot; k++) {
        var on = _strAt(onSig, r, onSpr, k),
          off = _strAt(offSig, r, offSpr, k);
        if (on == null || off == null || on < 0 || off < 0) continue;
        sessions.push({ onMs: dateMs + STR_NOON_MS + Math.round(on) * 60000, offMs: dateMs + STR_NOON_MS + Math.round(off) * 60000 });
      }
      /* ∅ `Math.round(null)` is 0, and STR_MODE[0] is 'CPAP' — so a day whose Mode sample is past
         the end of the signal used to render a badged device-mode chip reading CPAP for a device
         that reported no mode at all. The comment below already states the intent ("unknown →
         null"); rounding an absent sample defeated it before the check could run. The two sibling
         reads on the next lines (`rin`, `csr`) never round, and the session loop above null-checks
         BEFORE it rounds — this was the only one of the three that did not. */
      var _mode = modeSig ? _strAt(modeSig, r, 1, 0) : null;
      var modeCode = _mode != null && isFinite(_mode) ? Math.round(_mode) : null;
      var rin = rinSig ? _strAt(rinSig, r, 1, 0) : null;
      /* `CSR` is MINUTES of the day's therapy (physical range 0–1440, no unit label), never a percent.
         MULTINIGHT-CORPUS-FINDINGS §1.1 held it against the CSL markers. `Duration` of the SAME record is
         its denominator. ∅ No positive Duration, or more CSR than therapy ⇒ no percent; the minutes stay. */
      var csr = csrSig ? _strAt(csrSig, r, 1, 0) : null;
      var csrMin = csr != null && isFinite(csr) && csr >= 0 ? csr : null;
      var durMin = durSig ? _strAt(durSig, r, 1, 0) : null;
      var csrPct = csrMin != null && durMin != null && durMin > 0 && csrMin <= durMin ? (csrMin / durMin) * 100 : null;
      var prescription = {};
      for (var key in RX) {
        var s = _strSig(edf, RX[key]);
        prescription[key] = s ? _strAt(s, r, s._spr || 1, 0) : null;
      }
      out.push({
        dateMs: dateMs,
        deviceModeCode: modeCode,
        // known code → label; unknown → null (deviceModeCode is preserved for the caller either way)
        deviceMode: modeCode != null && Object.prototype.hasOwnProperty.call(STR_MODE, modeCode) ? STR_MODE[modeCode] : null,
        deviceRera: rin != null && isFinite(rin) ? +rin.toFixed(2) : null,
        deviceCsr: csrPct != null ? +csrPct.toFixed(2) : null, // % of therapy time
        deviceCsrMin: csrMin != null ? +csrMin.toFixed(2) : null, // the minutes the device wrote
        prescription: prescription,
        sessions: sessions
      });
    }
    return out;
  }
  /* ONE NIGHT KEY FOR THE WHOLE NODE. A therapy night runs from noon to noon, and it takes the date of
     its evening: a start at 12:00 or later belongs to that date, and a start before 12:00 belongs to
     the date before. STR.edf counts its days in the same way, so the settings of an evening join the
     night of that evening also when the mask goes on after midnight. Three readers use this function:
     the grouping of the sessions, the STR summary and the acquisition evidence. `null` for a start that
     has no finite time, so such a record joins no night. */
  function nightKey(tMs) {
    return typeof tMs === 'number' && isFinite(tMs) ? Math.floor((tMs - 43200000) / 86400000) : null;
  }
  /* Sessions in time order → the lists of sessions that make one night each. A session that has no time
     belongs to no dated night, so it stays alone. */
  function groupByNight(sessions) {
    var out = [],
      byKey = {};
    (sessions || []).forEach(function (s) {
      var k = nightKey(s && s.t0Ms);
      if (k == null) out.push([s]);
      else if (byKey[k]) byKey[k].push(s);
      else out.push((byKey[k] = [s]));
    });
    return out;
  }
  /* Attach a STR summary to already-built nights by the night key. Mutates + returns `nights`.
   The inferred `mode` is left untouched; device fields land as NEW keys so a consumer can prefer the
   declaration and fall back to the inference. A night with no STR match keeps its fields absent. */
  /* APPLY the independently-measured clock offset to STR's device-time session boundaries
     (CPAPDEX-STR-SUMMARY-INGEST, the last "still owed" box; chain link 4).

     🔒 ADDITIVE, NEVER IN PLACE (ratified 2026-08-25). `sessions[].onMs/offMs` stay VERBATIM as the
     device wrote them (INV3); the corrected values land BESIDE them as `sessionsCorrected`, with the
     offset's provenance on `strClockCorrection` (INV4's shape — the reference axis beside the device
     clock, never substituting). This is declare-never-correct, the same posture `deviceCsrCheck` takes
     in this brief. Correcting in place would silently move the ~17 existing `.sessions` consumers that
     read device time today, which is the class of change the invariants exist to prevent.

     SIGN, spelled out because a 50/50 guess here doubles the error instead of removing it:
     `offset_sec` is POSITIVE when the DEVICE clock reads LATER than the reference. A device stamp T
     therefore denotes reference time `T − offset`. The AS11 in this corpus runs BEHIND (offset
     negative, ~−2520 s), so its stamps UNDER-read and correction moves them LATER — which is the
     direction the 42-minute skew finding predicts.

     Applied ONLY from a MEASURED offset (`offset_sec != null`). An UNKNOWN offset produces no
     corrected sessions at all rather than a copy of the raw ones: a `sessionsCorrected` that silently
     equals `sessions` would assert that a correction was applied when none was. */
  // ∅ a session with no STR boundary has no corrected one: null, never NaN
  function _ccShift(tMs, byMs) {
    return typeof tMs === 'number' && isFinite(tMs) ? tMs + byMs : null;
  }
  function applyStrClockOffset(nights) {
    if (!nights || !nights.length) return nights;
    for (var n = 0; n < nights.length; n++) {
      var night = nights[n];
      if (!night || !night.sessions || !night.sessions.length) continue;
      /* CPAP-CLOCK-CONSUMER §4: a night that the companion aligned has ONE measured shift, zone term
         included. Its STR boundaries take that shift, additively as below, and the envelope path does
         not run on top of it, so no boundary moves twice. */
      var ca = night.clockAlignment;
      if (ca && ca.shiftMs != null && isFinite(ca.shiftMs)) {
        night.sessionsCorrected = night.sessions.map(function (ses) {
          return { onMs: _ccShift(ses.onMs, ca.shiftMs), offMs: _ccShift(ses.offMs, ca.shiftMs) };
        });
        night.strClockCorrection = { offsetSec: ca.offsetSec, appliedMs: ca.shiftMs, reference: ca.rung, method: 'companion', measuredAtMs: ca.measuredAtMs, source: 'cpap-clock-companion' };
        continue;
      }
      var ev = night.acquisitionEvidence;
      var off = ev && ev.clock_offset;
      var sec = off && off.offset_sec;
      if (sec == null || !isFinite(sec)) continue; // UNKNOWN ⇒ no corrected view, never a raw copy
      var ms = sec * 1000;
      var out = [];
      for (var i = 0; i < night.sessions.length; i++) {
        var ses = night.sessions[i];
        out.push({ onMs: _ccShift(ses.onMs, -ms), offMs: _ccShift(ses.offMs, -ms) });
      }
      night.sessionsCorrected = out;
      night.strClockCorrection = {
        offsetSec: sec,
        appliedMs: -ms, // what was ADDED to each device stamp, so a reader need not re-derive the sign
        reference: off.reference || null,
        method: off.method || null,
        measuredAtMs: off.measured_at_ms != null ? off.measured_at_ms : null,
        source: 'acquisition-evidence'
      };
    }
    return nights;
  }
  /* ── CPAP CLOCK CONSUMER (CPAP-CLOCK-CONSUMER-2026-11-28-BRIEF §2–§4, unit 2) ──────────────────────
     The box measures the AS11 clock against its own PPS-disciplined clock on EVERY night and writes
     the result beside that night's EDFs: `Tepna_CPAPCLOCK.json`, schema `tepna.cpap-clock/1`
     (`capture-host/cpap_clock_companion.py` is the contract). This reads it.

     🔴 PER NIGHT, NEVER A CONSTANT. The offset drifts (≈21 → 22 min across the corpus) and the box
     zone steps (−240 → −300 on 2026-11-01). A session takes the companion whose anchor window covers
     its OWN device start; no value is carried from one night to another, and a session that no
     companion covers is not aligned (rung `none`), never given a neighbour's offset.

     🔴 THE SIGN. `offsetSec` is DEVICE − HOST, positive when the AS11 reads later. It is SUBTRACTED.
     🔴 THE ZONE TERM. The SD stamps sit at a fixed `deviceZoneMin`; the other nodes stamp in host civil
     time at `hostZoneMin`. Both terms enter, or every event after 2026-11-01 lands one hour off:
        shiftMs = (hostZoneMin − deviceZoneMin)·60 000 − offsetSec·1000

     The ladder (§3): `measured-disciplined` (offset + host held on its reference) → `measured-host-
     relative` (offset, host sync absent or not held) → `none`. Rung 3 (`estimated-xcorr`) needs partner
     nodes, so only the Integrator reaches it. A companion with `offsetSec: null` is NOT a measurement:
     the session stays on the device clock and carries the companion's reason. §∅: every number of
     rung `none` is null, never 0 — a zero would say the two clocks agreed. CPAPDex carries no
     `clock.js`, so nothing here touches `DexClock`. */
  var CPAP_CLOCK_SCHEMA = 'tepna.cpap-clock/1';
  var CPAP_CLOCK_FILENAME = 'Tepna_CPAPCLOCK.json';
  function _ccNum(v) {
    return typeof v === 'number' && isFinite(v) ? v : null;
  }
  /* A parsed JSON object → the companion, or null when it is not one. Strict on the fields the shift
     reads: a companion whose zones or window are not numbers cannot be placed, so it is refused, never
     guessed. `offsetSec: null` is legal (a night without anchors) and is kept with its reason.
     CZJ-1 · `hostZoneMin: null` is legal too, since CC-ZONE (#7240). THE WRITER NAMES WHICH ABSENCE
     IT IS, AND ALL THREE OF ITS NAMES ARE LISTED HERE, in the writer's own precedence order
     (`cpap_clock_companion.night_companion`): the box states no zone at all (`host-zone-unstated`,
     added by TZ-4 on 2026-12-04, and it answers FIRST because it is why both ends read null), else the
     therapy end goes unread (`edf-span-unread`), else the box zone changed inside the therapy
     (`clock-seam`). A companion that names nothing gets this parser's own `host-zone-absent`, which no
     writer emits. The companion is kept with `hostZoneReason`, and `clockAlignment` refuses it under
     that name. A MISSING or
     non-numeric `hostZoneMin` is still malformed: only an explicit null is a measured absence. */
  function parseClockCompanion(obj, name) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    var named = typeof name === 'string' && /(^|[\\/])Tepna_CPAPCLOCK\.json$/i.test(name);
    if (obj.schema !== CPAP_CLOCK_SCHEMA && !(named && obj.schema == null)) return null;
    var w = obj.windowDeviceEpochS;
    var lo = Array.isArray(w) ? _ccNum(w[0]) : null,
      hi = Array.isArray(w) ? _ccNum(w[1]) : null;
    var dz = _ccNum(obj.deviceZoneMin),
      hz = _ccNum(obj.hostZoneMin);
    if (lo == null || hi == null || hi < lo || dz == null) return null;
    if (hz == null && obj.hostZoneMin !== null) return null; // absent or non-numeric: malformed, never a seam
    var off = _ccNum(obj.offsetSec);
    if (obj.offsetSec != null && off == null) return null; // a present, non-numeric offset is malformed
    var hs = obj.hostSync && typeof obj.hostSync === 'object' ? obj.hostSync : null;
    return {
      night: typeof obj.night === 'string' ? obj.night : null,
      offsetSec: off,
      reason: typeof obj.reason === 'string' ? obj.reason : off == null ? 'offset-absent' : null,
      deviceZoneMin: dz,
      hostZoneMin: hz,
      hostZoneReason: hz != null ? null : typeof obj.hostZoneReason === 'string' ? obj.hostZoneReason : 'host-zone-absent',
      hostZoneStartMin: _ccNum(obj.hostZoneStartMin),
      hostZoneEndMin: _ccNum(obj.hostZoneEndMin),
      crossesZoneChange: typeof obj.crossesZoneChange === 'boolean' ? obj.crossesZoneChange : null,
      windowDeviceEpochS: [lo, hi],
      anchors: _ccNum(obj.anchors),
      spanS: _ccNum(obj.spanS),
      measuredAtMs: _ccNum(obj.measuredAtMs),
      hostSync: hs,
      hostSyncReason: typeof obj.hostSyncReason === 'string' ? obj.hostSyncReason : null
    };
  }
  function _ccNone(reason, comp) {
    return {
      rung: 'none',
      rungLevel: 4,
      offsetSec: null,
      zoneShiftMin: null,
      shiftMs: null,
      source: comp ? CPAP_CLOCK_FILENAME : null,
      night: comp ? comp.night : null,
      anchors: comp ? comp.anchors : null,
      spanS: comp ? comp.spanS : null,
      measuredAtMs: comp ? comp.measuredAtMs : null,
      hostSync: comp ? comp.hostSync : null,
      reason: reason
    };
  }
  /* (companions, the session's device start as floating device-civil ms) → the alignment of that
     session. PURE. Coverage is by the companion's own anchor window on the device-epoch axis, never by
     folder name, so a multi-night drop matches each session to its own night. */
  function clockAlignment(companions, sessionDeviceStartMs) {
    var t = _ccNum(sessionDeviceStartMs);
    if (t == null) return _ccNone('no-device-start', null);
    var list = (Array.isArray(companions) ? companions : []).filter(function (c) {
      return c && c.windowDeviceEpochS;
    });
    if (!list.length) return _ccNone('no-companion', null);
    var cover = [];
    for (var i = 0; i < list.length; i++) {
      var s = (t - list[i].deviceZoneMin * 60000) / 1000;
      if (s >= list[i].windowDeviceEpochS[0] && s <= list[i].windowDeviceEpochS[1]) cover.push(list[i]);
    }
    if (!cover.length) return _ccNone('no-companion-covers-session', null);
    var meas = cover.filter(function (c) {
      return c.offsetSec != null;
    });
    if (!meas.length) return _ccNone(cover[0].reason || 'offset-absent', cover[0]);
    /* Two companions with an offset over one session would be two answers to one question. The windows
       open 6 h before the first start of a night. They close 6 h after its last start, or 1 h after its
       last end where that is later (`_window_end`, capture-host/cpap_clock_companion.py). A long
       session can thus reach the window of the next night; where both hold the start, refuse. */
    if (meas.length > 1) return _ccNone('companions-overlap', meas[0]);
    var c = meas[0];
    /* CZJ-1 · a measured offset without ONE box zone cannot be placed, and the refusal travels under
       the name the companion carries, never a borrowed one (owner ruling 2026-09-17). The writer emits
       three: `host-zone-unstated` (the box states no zone), `edf-span-unread` (the therapy end goes
       unread) and `clock-seam` (the box zone changed inside the therapy). `host-zone-absent` is this
       node's own name for a companion that carried none — see `parseClockCompanion` for the order. */
    if (c.hostZoneMin == null) return _ccNone(c.hostZoneReason || 'host-zone-absent', c);
    var held = !!(c.hostSync && c.hostSync.held === true);
    var zoneShiftMin = c.hostZoneMin - c.deviceZoneMin;
    return {
      rung: held ? 'measured-disciplined' : 'measured-host-relative',
      rungLevel: held ? 1 : 2,
      offsetSec: c.offsetSec,
      zoneShiftMin: zoneShiftMin,
      shiftMs: zoneShiftMin * 60000 - c.offsetSec * 1000,
      source: CPAP_CLOCK_FILENAME,
      night: c.night,
      anchors: c.anchors,
      spanS: c.spanS,
      measuredAtMs: c.measuredAtMs,
      hostSync: c.hostSync,
      reason: held ? null : c.hostSyncReason || 'host-sync-not-held'
    };
  }
  /* The night's alignment from its sessions'. One answer when they agree; when they do not, the first
     session's answer with `mixed: true`, so a page never shows one rung for a night it only half
     covers. */
  function nightClockAlignment(sessions) {
    var al = (sessions || [])
      .map(function (s) {
        return s && s.clockAlignment;
      })
      .filter(Boolean);
    if (!al.length) return _ccNone('no-companion', null);
    var first = al[0];
    var mixed = al.some(function (a) {
      return a.rung !== first.rung || a.shiftMs !== first.shiftMs;
    });
    var out = {};
    Object.keys(first).forEach(function (k) {
      out[k] = first[k];
    });
    if (mixed) out.mixed = true;
    return out;
  }
  /* ACQUISITION EVIDENCE — the CPAP-side READ (ACQ-EVIDENCE-CONTRACT Phase C, the CPAP half).
     READ-ONLY SURFACING: this changes NO metric, gates nothing, and a night with no envelope behaves
     exactly as before (contract §4 acquisition ⟂ science, §19 back-compat). It only lets a night SAY
     what the capture layer already knew about how it was acquired, instead of a Dex re-deriving it.

     THE JOIN IS BY DAY, NOT BY FILENAME, and that is forced by the topology rather than chosen:
     OxyDex matches an envelope to a night by finding the session_id INSIDE the .dat filename (#1752),
     but a CPAP night is built from SD EDFs whose names carry no host session id at all. The only
     shared coordinate is TIME, so both sides take `nightKey`, as `attachStrSummary` does. An envelope
     of the night before is no candidate: a night without its own envelope keeps none.

     An envelope with NO start (`start_time_ms` null) is UNJOINABLE and is skipped rather than matched
     to the nearest night — attaching the wrong acquisition's evidence to a night is worse than
     attaching none, and a null start is exactly the case that would fall into "nearest". */
  function attachAcqEvidence(nights, bag) {
    if (!nights || !nights.length || !bag) return nights;
    var byDay = {};
    // the earliest envelope of a night joins it, so the order of the drops decides nothing
    var envs = Object.keys(bag)
      .sort()
      .map(function (sid) {
        return bag[sid];
      })
      .filter(function (e) {
        return e && e.start_time_ms != null && isFinite(e.start_time_ms); // unjoinable — never guessed into a night
      })
      .sort(function (a, b) {
        return a.start_time_ms - b.start_time_ms;
      });
    for (var i = 0; i < envs.length; i++) {
      var ev = envs[i],
        t = ev.start_time_ms;
      var d = nightKey(t);
      if (d != null && !Object.prototype.hasOwnProperty.call(byDay, d)) byDay[d] = ev;
    }
    for (var n = 0; n < nights.length; n++) {
      var night = nights[n];
      var t0 = night && (night.t0Ms != null ? night.t0Ms : night.stats && night.stats.t0Ms);
      var day = nightKey(t0);
      if (day != null && Object.prototype.hasOwnProperty.call(byDay, day)) night.acquisitionEvidence = byDay[day];
    }
    return nights;
  }
  /* STR deviceCsr × CSL periodic-breathing CROSS-VALIDATION (CPAPDEX-STR-SUMMARY-INGEST item 1).
     The device's STR session-summary Cheyne-Stokes % (`deviceCsr`) and OUR CSL-annotation-derived
     periodic-breathing % (`periodicBreathingPct`) are both device-origin but arrive on DIFFERENT
     channels (the STR summary vs the CSL span annotations) and are never otherwise compared. This is a
     DECLARE-never-correct corroboration read — it changes NO metric, it only surfaces agreement.

     THE BAND IS ASYMMETRIC BY PHYSIOLOGY, PRE-STATED BEFORE ANY REAL NIGHT (lead-ratified 2026-08-25):
     Cheyne-Stokes is a SUBSET of periodic breathing, so our PB% (broader) is EXPECTED to be ≥ the
     device CSR% (CS-specific). Therefore the two DIRECTIONS mean different things and must not be
     collapsed into one |delta| verdict:
       delta = deviceCsr − pbPct  (POSITIVE = the device saw MORE Cheyne-Stokes than our PB found)
       • both < FLOOR            → 'both-negligible'  (the common night; trivial agreement)
       • delta >  BAND           → 'discrepancy'      (device CSR substantially EXCEEDS our PB — we
                                                       under-detected the device's CS finding: THE finding)
       • delta < −BAND           → 'pb-broader'       (our PB substantially EXCEEDS device CSR — BENIGN,
                                                       non-CS periodic breathing; reported, not flagged)
       • otherwise               → 'agree'            (corroborate within the band)
     BAND = max(2 pp absolute, 50% of the larger value) — corroboration, never identity; the absolute
     floor absorbs summary-vs-span rounding, the relative arm scales with the magnitude. The magnitude
     of BAND may be refined against real nights; the ASYMMETRY (which side is the finding) is fixed. */
  var CSR_PB_FLOOR = 0.5;
  function csrPbCrossCheck(deviceCsr, pbPct) {
    if (deviceCsr == null || !isFinite(deviceCsr) || pbPct == null || !isFinite(pbPct)) return null;
    var delta = +(deviceCsr - pbPct).toFixed(2);
    var band = Math.max(2, 0.5 * Math.max(deviceCsr, pbPct));
    var verdict;
    if (deviceCsr < CSR_PB_FLOOR && pbPct < CSR_PB_FLOOR) verdict = 'both-negligible';
    else if (delta > band) verdict = 'discrepancy';
    else if (delta < -band) verdict = 'pb-broader';
    else verdict = 'agree';
    return { device_csr: deviceCsr, our_pb: pbPct, delta: delta, band: +band.toFixed(2), verdict: verdict };
  }

  /* ── THE DEVICE SCORES RERA, OR NOTHING HERE DOES ──────────────────────────────────────────
     Row `2026-12-08-cpapdex-a-device-scored-zero-rera-night-publishes-null`. One day of `RIN` at 0
     cannot tell a scored zero from a card that scores no RERA at all, so the witness is the whole
     record: any day above 0 proves the channel moves. Measured 2026-12-08 on the card's own daily
     summary — 53 of 130 day(s) read above 0, range 0.0 to 3.5 — so `RIN` is no constant floor.
     A reader of a false `0` would call a night clean of an event class nobody scored. */
  function reraWitnessOf(summary) {
    if (!summary || !summary.length) return false;
    for (var i = 0; i < summary.length; i++) {
      var r = summary[i] && summary[i].deviceRera;
      if (r != null && isFinite(r) && r > 0) return true;
    }
    return false;
  }

  /* ONE RESOLVER, so the rule cannot drift from the reason the metric published. An
     annotation-derived number stands, and a night that was never scored keeps its own absence.
     The witness proves that the card scores RERA at all. It says nothing about ONE night, so the
     zero also needs the `RIN` of that night to be 0. Before, a night with `RIN` 2.0 and no
     annotation published 0 beside its own device value.
       · `RIN` 0            → 0, source `device-witnessed-zero`
       · `RIN` above 0      → null, `device-rera-above-zero`: the device counted events that the
                              annotations on the mask do not hold. `RIN` itself is not published
                              as `reraIndex`, because its denominator is the device's own.
       · no `RIN` that day  → null, `device-rera-absent`
     A later summary can answer again, because a second drop can bring a newer card file. A summary
     with no `RIN` for the night takes no earlier answer away. */
  var RERA_DEVICE_REASONS = ['rera-capability-unwitnessed', 'device-rera-absent', 'device-rera-above-zero'];
  function resolveDeviceRera(night, witnessed, rin) {
    var m = night && night.metrics;
    if (!m || !witnessed) return false;
    var owned = m.reraIndex == null ? RERA_DEVICE_REASONS.indexOf(m.reraIndexReason) >= 0 : m.reraIndexSource === 'device-witnessed-zero';
    if (!owned) return false;
    if (rin == null || !isFinite(rin) || rin < 0) {
      if (m.reraIndexReason === 'rera-capability-unwitnessed') m.reraIndexReason = 'device-rera-absent';
      return false;
    }
    var zero = rin === 0;
    m.reraIndex = zero ? 0 : null;
    m.reraIndexReason = zero ? null : 'device-rera-above-zero';
    m.reraIndexSource = zero ? 'device-witnessed-zero' : null;
    return zero;
  }

  function attachStrSummary(nights, summary) {
    if (!nights || !nights.length || !summary || !summary.length) return nights;
    var reraWitness = reraWitnessOf(summary);
    var byDay = {};
    for (var i = 0; i < summary.length; i++) byDay[Math.floor(summary[i].dateMs / 86400000)] = summary[i];
    for (var n = 0; n < nights.length; n++) {
      var night = nights[n];
      var t0 = night && (night.t0Ms != null ? night.t0Ms : night.stats && night.stats.t0Ms);
      // the STR `Date` is the date of the evening, which is what the night key gives (never the day before)
      var rec = byDay[nightKey(t0)];
      resolveDeviceRera(night, reraWitness, rec ? rec.deviceRera : null);
      if (!rec) continue;
      night.deviceMode = rec.deviceMode;
      night.deviceModeCode = rec.deviceModeCode;
      night.deviceRera = rec.deviceRera;
      night.deviceReraWitnessed = reraWitness;
      night.deviceCsr = rec.deviceCsr;
      night.deviceCsrMin = rec.deviceCsrMin;
      // item 1 — cross-validate the device's CSR summary against our CSL periodic-breathing %.
      night.deviceCsrCheck = csrPbCrossCheck(night.deviceCsr, night.metrics ? night.metrics.periodicBreathingPct : null);
      night.prescription = rec.prescription;
    }
    return nights;
  }

  /* ── exports + CLI ──────────────────────────────────────────────────────── */
  var api = {
    fmtClock: fmtClock,
    fmtDate: fmtDate,
    fmtDateTime: fmtDateTime,
    parseTimestamp: parseTimestamp,
    prepare: prepare,
    computeMetrics: computeMetrics,
    leakSqi: leakSqi,
    nightSealScore: nightSealScore,
    buildSession: buildSession,
    buildNight: buildNight,
    buildLongitudinal: buildLongitudinal,
    // Step 2 — real-signal adapter + flow/oximetry DSP
    chan: chan,
    leakToLpm: leakToLpm,
    leakUnitReason: leakUnitReason,
    volumeUnit: volumeUnit,
    classifyMode: classifyMode,
    pressureEnvelope: pressureEnvelope, // §F2 — gated in dex-tests.js
    classifyModeLongitudinal: classifyModeLongitudinal, // FOLLOWUPS §1 — the ONLY mode call
    selfGateDesat: selfGateDesat,
    desatHasTwoSides: desatHasTwoSides,
    detectDesats: detectDesats,
    gateStretches: gateStretches,
    oximetryLane: oximetryLane,
    detectBreaths: detectBreaths,
    CP_SIGN: CP_SIGN,
    complianceWindow: complianceWindow,
    withoutFutureNights: withoutFutureNights,
    eveEvents: eveEvents,
    attachEventOnlySets: attachEventOnlySets,
    eveClassToType: eveClassToType,
    periodicBreathingSec: periodicBreathingSec,
    periodicBreathingSpans: periodicBreathingSpans,
    buildSessionFromEdf: buildSessionFromEdf,
    parseStrSummary: parseStrSummary,
    nightKey: nightKey,
    groupByNight: groupByNight,
    attachStrSummary: attachStrSummary,
    reraWitnessOf: reraWitnessOf,
    resolveDeviceRera: resolveDeviceRera,
    attachAcqEvidence: attachAcqEvidence,
    applyStrClockOffset: applyStrClockOffset,
    parseClockCompanion: parseClockCompanion,
    clockAlignment: clockAlignment,
    nightClockAlignment: nightClockAlignment,
    CPAP_CLOCK_SCHEMA: CPAP_CLOCK_SCHEMA,
    csrPbCrossCheck: csrPbCrossCheck,
    nightMetrics: nightMetrics,
    signalQuality: cpapSignalQuality,
    sqCensus: cpSqCensus,
    SQ_NO_CENSUS: CPAP_SQ_NO_CENSUS,
    compute: compute,
    _nightFromInput: _nightFromInput,
    SELFGATE: SELFGATE,
    OXI: OXI,
    _synthRaw: _synthRaw,
    _synthEdfSet: _synthEdfSet,
    selfTest: selfTest,
    _kernel: { _mean: _mean, _sd: _sd, _cov: _cov, _p: _p, _iqr: _iqr, _pearson: _pearson, _snPressCorr: _snPressCorr }
  };
  // ESM-MIGRATION: the former `module.exports = api` (CJS dual-mode) is dropped — a top-level ESM
  // `export` below makes this a module, and nothing `require()`s it; the api reaches Node/vm/browser
  // consumers via `root.CpapDsp` (classic attach) and the ESM re-export.
  if (root) {
    root.CpapDsp = api;
    // ONE namespaced global (brief §1A) — signal-orchestrate.cpapHost() resolves root.CPAPDex.
    // The whole DSP is inside this IIFE (leaks nothing bare), so no __DEX_NAMESPACED__
    // suppression gate is needed; standalone bundles still read CpapDsp. compute() is the
    // Phase-9 emit entry; buildNightFromSets is exposed for harness convenience.
    root.CPAPDex = root.CPAPDex || { compute: compute, buildNightFromSets: _nightFromInput, _synthEdfSet: _synthEdfSet };
  }
})(typeof window !== 'undefined' ? window : null);

// ESM-MIGRATION: cpapdex-dsp is now a DUAL-MODE module. The IIFE above still attaches window.CpapDsp /
// window.CPAPDex — the headless node API AND every classic co-load consumer (the edf self-test pages,
// tools/regen-cpap-goldens.mjs · cpap-corpus.mjs · tch-reference-validation.mjs, cohort-worker.js, and
// both test runners, which classic-load this file via tools/build-core.js `classicify`). These
// re-exports let the owned ESM bundle's cpapdex-app.js / -render.js `import { CpapDsp }` instead of
// reading window. The former `--selftest` CLI runner was dropped (a top-level `export` makes this an
// ES module that Node's CJS loader cannot parse); selfTest() still runs in the gated suite
// (tests/dex-tests.js "Leaf-module coverage — CPAPDex DSP/EDF self-tests").
export const CpapDsp = window.CpapDsp;
export const CPAPDex = window.CPAPDex;
