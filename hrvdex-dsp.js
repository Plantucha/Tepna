/* ════ HRVDex · DSP & METRICS (hrvdex-dsp.js) ───────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Shared data state, Welltory CSV parsing, the derived-metric engine
   (computeDerived), stats helpers, row filtering, and the cardiovascular
   research math (HTN pattern / CAMQ / MAP). No DOM mutation.
   Plain global script — shares page scope with the other hrvdex-*.js files,
   exactly as in the original single-script monolith. No behavior change.
   Load order: hrvdex-dsp → hrvdex-render → hrvdex-profile → hrvdex-app.
   ════════════════════════════════════════════════════════════════════════ */

/* ════ NAMESPACED BUILD (SIGNAL-ADAPTER-FOLLOWUPS §3) — see pulsedex-dsp.js head.
   IIFE-wrapped so the bare helpers (parseCSV, parseTimestamp, mean, std …) stay
   closure-local and don't collide when the Unifier/OverDex co-load all DSPs in one
   realm (root.__DEX_NAMESPACED__ set → no bare spray, only root.HRVDex). App
   back-compat: bare re-export below when the flag is unset; mutable cross-file
   state (allRows/windowDays/charts, written by hrvdex-app.js) is accessor-proxied. */
(function (root) {
  /* ===== GLOBALS ===== */
  let allRows = [];
  /* ∅ — the accumulated reader's drop count for the rows now in `allRows`, summed over every import
     that contributed. `_hrvParseSummaryRows` MEASURES the count per parse and the rider rides the
     array it returns (`:219`), so `commitRows` reads it and adds it here, and `hrvBuildNodeExport`
     publishes the sum. The app path previously reported `rowsDropped: null` — "no counter on this
     path" — for a count every contributing parse had already measured, so a 4-row file that lost one
     row exported as a clean 3-measurement recording.
     It goes to `null` for the rest of the session the moment a contribution arrives with no rider.
     A `localStorage` restore replays seeds whose original parse counts are gone, so the sum is
     genuinely unknown from there on; an unknown total is `null`, never the partial sum of the
     imports that happened to carry a counter. */
  /** @type {{ total: number, short: number, stamp: number, fields: number } | null} */
  let droppedAcc = { total: 0, short: 0, stamp: 0, fields: 0 };
  /* ∅ — the same accumulation for the metric columns a file does not carry (`_hrvColumnCensus`). */
  /** @type {{ files: number, columns: { [name: string]: number } } | null} */
  let columnsAcc = { files: 0, columns: {} };
  let windowDays = 7;
  let charts = {};
  // AGE is read dynamically inside computeDerived via _ui.getProfile().age

  /* ── DSP→UI hooks (ESM-MIGRATION-FOLLOWUPS-II item 3 — dependency injection) ────────────────────
     The DSP used to reach UP into its co-loaded UI siblings (hrvdex-app / -render / -profile) as bare
     page globals — setStatus/setProgress/rerender (side-effects) + getProfile/inferFromData/calcVo2Cat
     (profile inputs, used by commitRows/computeDerived). Those bare reach-ins are why hrvdex-globals.d.ts
     existed. Now the UI modules INJECT their implementations via HRVDex.setHooks({…}); the DSP calls
     `_ui.x(…)` only. The defaults are HEADLESS-SAFE and reproduce the pre-DI headless compute path
     EXACTLY — getProfile()→{} (so the profile-dependent columns fall to NaN, the honest headless
     answer; calcVo2Cat is then never reached, guarded by isNaN), the rest no-op — so compute() / the
     equivalence golden are byte-identical (verified, not asserted). */
  const _ui = {
    setStatus(_msg) {},
    setProgress(_pct) {},
    rerender() {},
    getProfile() {
      return {};
    },
    inferFromData() {},
    calcVo2Cat(_vo2, _age, _sex) {
      return null;
    }
  };
  function setHooks(h) {
    if (h) for (const k in _ui) if (typeof h[k] === 'function') _ui[k] = h[k];
  }
  /* THE COUNTERPART TO setHooks, so an installed hook can be UNDONE exactly.
     `_ui` is module state shared by everything co-loaded in a realm, and `setHooks` merges into it
     with no way to read it back — so a caller that installs a profile could not put back whatever
     was there before, only guess at it. In the Node lane the guess happens to be right (nothing
     there ever calls setHooks, so the defaults above are always what was there), but that is a
     property of today's lane rather than of the contract, and it is exactly the kind of thing that
     is true until it quietly isn't.
     Returns a SHALLOW COPY: handing back `_ui` itself would let a caller mutate the live hooks
     through the object it was given, which is the bug this exists to prevent, one level down.
     Additive — nothing else reads it (MUTATION-PROGRAM-FOLLOWUPS §9.4). */
  function getHooks() {
    const out = {};
    for (const k in _ui) out[k] = _ui[k];
    return out;
  }

  /* ════ CANONICAL CLOCK · CLOCK-UNIFY (duplicated locally per app) ═══════════
   tMs = floating wall-clock ms: the recording's LOCAL civil time encoded as if
   it were UTC — Date.UTC(y,mo-1,d,h,mi,s). ALWAYS read back via getUTC* getters
   (or toLocale*({timeZone:'UTC'})). Viewer-timezone-independent.
   parseTimestamp(raw,opts) → { tMs, offsetMin } | null. See CLOCK-UNIFY-BRIEF.md §1. */
  /* ── §1 CLOCK CONTRACT — single-sourced in clock.js (A5, owner-ratified 2026-07-03;
   OWN-THE-BUILD-FOLLOWUPS §3). The former verbatim mirror block lived here; clock.js now
   carries THE canonical tzOffset + _ckP2/_ckNumEpoch/_ckZoneMin/_ckDMY + parseTimestamp and
   loads BEFORE this file in every
   host + bundle (dex-coload.js / *.src.html). Local aliases keep every internal call site
   and the back-compat re-export tail byte-compatible. ── */
  var tzOffset = DexClock.tzOffset,
    _ckP2 = DexClock._ckP2,
    _ckNumEpoch = DexClock._ckNumEpoch,
    _ckZoneMin = DexClock._ckZoneMin,
    _ckDMY = DexClock._ckDMY,
    parseTimestamp = DexClock.parseTimestamp;
  // Display — ALWAYS UTC getters (tMs is floating wall-clock)
  function fmtClock(ms) {
    var d = new Date(ms);
    return _ckP2(d.getUTCHours()) + ':' + _ckP2(d.getUTCMinutes());
  }
  function fmtDate(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + '-' + _ckP2(d.getUTCMonth() + 1) + '-' + _ckP2(d.getUTCDate());
  }
  function fmtDateTime(ms) {
    return fmtDate(ms) + ' ' + fmtClock(ms);
  }
  function utcDayKey(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + '-' + (d.getUTCMonth() + 1) + '-' + d.getUTCDate();
  }

  /* ── _dayWindow: the LAST `days` CALENDAR DAYS ending on row `i`'s own day ──────────
     Row `2026-11-15-hrvdex-seven-day-window-has-no-span-bound`: the four rolling passes
     below each walked backwards collecting `days` DISTINCT day keys and stopped at that
     count, with no bound on how far back those days sat. A table holding three rows in
     January and four in November therefore gave November a "7-day" mean over 10 months,
     and `d_hrv_momentum` regressed ln(rMSSD) against `_tMs` over a year under a 14-day
     name. Every consumer reads the label, so the number described a span nobody asked for.

     CLAUDE.md §∅, owner ruling 2026-09-17: a DISCONTINUITY refuses, reduced COVERAGE
     annotates. Days inside the span that carry no row are coverage — the `.length >= N`
     guards at each call site already refuse or annotate those. Days OUTSIDE the span are a
     discontinuity, so they leave the window rather than stretch it.

     One row per calendar day, the latest at or before `i`, ascending — the shape the four
     inline walks produced. An undated row (`_tMs` not finite) can anchor no span, so its
     window is EMPTY and every rolling metric on that row reports absent. A dated row skips
     undated neighbours exactly as the day-key test did. The array is ascending by `_tMs`,
     so the first row older than the floor ends the walk.

     `carries` (optional) names the reading the caller will take from the window. A day with two
     sessions kept its LATEST row whatever that row measured, so a blank evening session removed
     the morning reading of the same day: the same two readings gave a different 7-day mean when
     only their time of day changed. With `carries`, a day keeps its latest row that carries the
     reading, and falls back to its latest row when none does. So the DAY count is the same with
     or without it, and a window read with no `carries` is unchanged.

     ONE CLASS OF ROW IN ONE WINDOW (#18900). SDNN grows with the record length (Task Force 1996,
     10.1161/01.CIR.93.5.1043), so an 8 h row and a 5-minute row are different measurement units.
     A window anchored on a spot row holds spot rows, and one anchored on an all-night row holds
     all-night rows. Each count beside a value then counts that class. The kind of the statistic is a
     part of the class (#24191 D1): a window median never joins a window of whole-record values. */
  function _dayWindow(arr, i, days, carries) {
    const out = [];
    const anchor = arr[i] && Number.isFinite(arr[i]._tMs) ? Math.floor(arr[i]._tMs / 86400000) : null;
    if (anchor == null) return out;
    const allNight = _hrvIsAllNight(arr[i]);
    const kind = _hrvStatKind(arr[i]);
    const kept = new Map();
    for (let j = i; j >= 0; j--) {
      const t = arr[j]._tMs;
      if (!Number.isFinite(t)) continue; // the global isFinite(null) is true, and a null stamp became 1970
      if (anchor - Math.floor(t / 86400000) > days - 1) break;
      if (_hrvIsAllNight(arr[j]) !== allNight || _hrvStatKind(arr[j]) !== kind) continue;
      const k = utcDayKey(t);
      const slot = kept.get(k);
      if (!slot) {
        const fresh = { row: arr[j], has: !carries || !!carries(arr[j]) };
        kept.set(k, fresh);
        out.unshift(fresh);
      } else if (!slot.has && carries(arr[j])) {
        slot.row = arr[j];
        slot.has = true;
      }
    }
    return out.map((slot) => slot.row);
  }
  /* The readings the rolling pass takes, each stated ONCE: the window's tie-break and the filter
     that follows it must agree on what "carries a reading" means. */
  /* The `days` calendar days BEFORE row `i`'s own day, each with a row that carries the reading. The
     row's own day stays out, so a value is never inside the baseline that it is compared with. */
  function _baselineDays(arr, i, days, carries) {
    const own = arr[i] && Number.isFinite(arr[i]._tMs) ? Math.floor(arr[i]._tMs / 86400000) : NaN;
    return _dayWindow(arr, i, days + 1, carries).filter((x) => Math.floor(x._tMs / 86400000) < own && carries(x));
  }
  // Calendar days from the first stamp to the last, both counted (#18899): 08:00 to 21:00 the next day is 2.
  function _calendarSpanDays(firstMs, lastMs) {
    return Math.floor(lastMs / 86400000) - Math.floor(firstMs / 86400000) + 1;
  }
  const _hasRmssd = (x) => x._rmssd > 0;
  const _hasSdnn = (x) => x._sdnn > 0;
  /* A DISPERSION OF 0 IS NO READING (board #19306, #27766). A vendor writes 0 for a value that it did not
     take. The rolling windows and the page already refuse such a cell through the two helpers above.
     The columns of one row accepted it, so one file gave two answers. The raw 0 stays in the row. This
     name says why the values that follow it are absent. `null` = neither cell is 0. */
  const HRV_DISPERSION_REASON = 'zero-dispersion';
  const _dispersionReason = (x) => (x._rmssd === 0 || x._sdnn === 0 ? HRV_DISPERSION_REASON : null);
  const _hasStress = (x) => Number.isFinite(x._stress);
  const _hasPnn50 = (x) => Number.isFinite(x._pnn50);
  const _hasAri = (x) => Number.isFinite(x.d_ari);
  const _hasVo2 = (x) => x.d_vo2_hrv > 0;

  // PURE summary-CSV parser (Phase-9, SIGNAL-ADAPTER-FOLLOWUPS §4): READING split from
  // COMMITTING. Returns the parsed per-measurement rows ({_tMs, _rmssd, _sdnn, …}) with
  // NO DOM / localStorage / global mutation, so the welltory-summary adapter + HRVDex.compute
  // run it in an isolation host. parseCSV() keeps its old behavior by committing the result.
  // DEEP-AUDIT 2026-07-01 Finding 1: an absent/blank TRANSPARENT cell is ABSENCE, not a value.
  // '' / undefined / non-finite → null (never a fabricated 0 — a guess in a number's clothes);
  // a real numeric string (incl. '0') parses to its number. Used for the objective HRV columns;
  // the subjective Welltory black-box columns deliberately keep ||0 (see _hasSubj presence gate).
  // DEEP-AUDIT-II §1.1-1.9 — the presence gate for DERIVED metrics. Every objective column parses
  // absent -> null (numOrNull, below), and JS coercion then makes absence look like a measurement:
  // `null >= 0` is TRUE, `null + 1` is 1, `null / x` is 0. So an expression that gates SOME of its
  // factors and consumes others ungated returns a CONFIDENT NUMBER for data never recorded.
  // Measured on a real export with no `hrv` block: d_welfare read 4200 (vs 91.3), d_otr saturated
  // at 500, d_abs returned +/-1, d_dfa_proxy returned 1. Those are fabrications, not defaults.
  // _all(...) is the missing half of every such gate: NaN unless EVERY factor is really present.
  // Note it rejects non-numbers too, so a stray string column cannot arithmetic its way to a value.
  function _all() {
    for (var i = 0; i < arguments.length; i++) {
      var v = arguments[i];
      if (v == null || typeof v !== 'number' || !isFinite(v)) return false;
    }
    return true;
  }

  function numOrNull(cell) {
    if (cell == null) return null;
    var s = String(cell).trim();
    if (!s) return null;
    /* ∅ — a cell that keeps a comma after the quote-aware split is a decimal comma (`12,5`) or a
       thousands mark (`1,234`). `parseFloat` read the integer part, 12 or 1. Neither reading is
       safe without the file's locale, so the cell refuses (Tern batch 139 F2, second arm). */
    if (s.indexOf(',') >= 0) return null;
    /* ∅ — ONE CELL HOLDS ONE NUMBER (Tern #24406, item 7). `parseFloat` stops at the first character it
       cannot read, so `3 245` with a space or a no-break space gave a total power of 3, and `60-70`
       gave 60. A cell with a digit after its first number refuses. A unit such as `60 ms` has none. */
    var m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(s);
    if (!m || /\d/.test(s.slice(m[0].length))) return null;
    var v = parseFloat(m[0]);
    return isFinite(v) ? v : null;
  }

  /* ∅ — A ZERO HEART RATE IS AN ABSENT HEART RATE, AND 0 bpm IS NOT A SAMPLE A WEARER CAN PRODUCE.
     §∅ warns against value-keyed absence because `0` is a legal sample on an amplitude channel — an
     ECG crosses zero, an ACC axis rests there. A RATE has no such reading: a heart rate of 0 is
     outside the physiologic domain, so it never competes with a real measurement for the same value.
     Both ingests below therefore null it, and the four columns that consume `_hr` then refuse under
     their own named reason rather than publishing arithmetic over a stand-in. Measured before this
     guard: a row carrying `_hr: 0` and a fully wearer-entered profile returned a finite seven-term
     Baevsky AP (d_bap) and a finite d_ortho, because `_all(0)` is TRUE — 0 is a finite number. Its
     two siblings over the same field (`d_vei`, `d_vo2_base`) already demanded `> 0`, so this makes
     the four agree about one absence instead of two columns disagreeing with the other two.
     Residue row 2026-11-28-hrvdex-baevsky-ap-from-population-defaults, second half. */
  function rateOrNull(v) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
  }
  /* ∅ — A ZERO MEAN INTERVAL IS AN ABSENT MEAN INTERVAL. A mean RR of 0 ms says the window held no
     beat, and a negative mean interval says nothing a clock can produce. Like a rate, an interval
     between consecutive beats has no legal reading at or below zero, so this guard never competes
     with a real measurement for the same value. SDNN and rMSSD keep their `0`, because a dispersion
     of 0 ms is a reachable reading on a perfectly regular record.
     Measured before this guard: a summary row whose `Mean RR` cell reads `0` kept that 0 as a
     measured mean at both ingests, and the export published `meanRR: 0` in `measurements[]`. Two such
     rows also took `crossNight.rmssd.central.mean` and `crossNight.sdnn.central.mean` to 0. Every
     derived column that reads `_meanRR` already gates on `> 0`, so no derived number went wrong —
     the absence reached the export, not the arithmetic. Tern batch 106 A1. */
  function intervalOrNull(v) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
  }
  /* ∅ — A LENGTH OF 0 OR LESS IS NO LENGTH (Tern #24406, item 3). A stated `durationMin` of 0 hid the epoch
     grid beside it, and one of -30 gave a recorded time of -1800 s. */
  function lengthOrNull(v) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
  }
  /* ∅ JAY-HRV-2 — A NEGATIVE SDNN, rMSSD OR SCORE IS NOT A READING. A dispersion is a root of squares
     and the vendor score starts at 0, so nothing below 0 can be measured. A row of −45 printed an
     SD1/SD2 of −0.258 and a VEI of −0.74. A `0` stays: a dispersion of 0 ms is reachable, and the
     render decides what it prints. pNN50, MxDMn and AMo50 are two shares and a range, so they read
     through the same rule: a pNN50 of −20 gave a d_nn50 of −60 at 60 bpm. Mode
     and the band powers too: a VLF of −1000 in a total of 3000 gave a VLF share of −33.3 % and
     halved HF n.u. and LF n.u. */
  function notNegativeOrNull(v) {
    return typeof v === 'number' && isFinite(v) && v >= 0 ? v : null;
  }
  /* First PRESENT alias wins; absent everywhere ⇒ null (never a real-looking 0). The `a || b || 0`
   idiom this replaces conflated three different things — "not in this file", "blank cell", and "the
   vendor really scored 0" — and stored the last one for all three. DEEP-AUDIT-FOLLOWUPS §B3. */
  function _firstNum() {
    for (var i = 0; i < arguments.length; i++) {
      var v = numOrNull(arguments[i]);
      if (v != null) return v;
    }
    return null;
  }
  /* ∅ — A QUOTED CELL KEEPS ITS COMMA (Tern batch 139 F2, HS-1). A bare `split(',')` cut a quoted
     note such as `"felt ok, tired"` in two, so every later cell moved one column right and a blank
     rMSSD cell read the SDNN value. This split keeps a comma inside double quotes in its cell,
     reads `""` as one quote, and drops the enclosing quotes. It is node-local on purpose: the
     shipped `splitCsvLine` lives in `nsrr-adapter.js`, which the HRVDex bundle does not carry, and a
     spine move would shift a shared hash for one reader (Kestrel #12191). */
  function _hrvSplitCsv(line) {
    const src = String(line),
      out = [];
    let cur = '',
      inQ = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQ) {
        if (ch !== '"') cur += ch;
        else if (src[i + 1] === '"') {
          cur += '"'; // `""` inside a quoted cell is one quote
          i++;
        } else inQ = false;
      } else if (ch === '"') inQ = true;
      else if (ch === ',') {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out;
  }
  /* The cell count a row declares against a header of `n` names. Empty cells past the header are a
     trailing comma, not a column, so they do not count. */
  function _hrvFieldCount(cells, n) {
    let k = cells.length;
    for (; k > n && !String(cells[k - 1]).trim(); k--);
    return k;
  }
  /* THE COLUMN NAMES THIS READER KNOWS. The first list holds the measured metrics, one entry per
     metric with its accepted names; the second holds the stamp, the vendor scores and their aliases. */
  const HRV_METRIC_COLUMNS = [
    ['Measurement HR', 'HR'],
    ['Mean RR'],
    ['SDNN'],
    ['rMSSD'],
    ['MxDMn'],
    ['pNN50'],
    ['AMo50'],
    ['Mode', 'Mode RR'],
    ['Total power', 'Total Power'],
    ['HF'],
    ['LF'],
    ['VLF']
  ];
  const HRV_OTHER_COLUMNS = [
    'Date',
    'Time',
    'Stress(HRV)',
    'Stress',
    'Energy(HRV)',
    'Energy',
    'Focus',
    'ANS balance(SNS)',
    'SNS',
    'ANS balance(PSNS)',
    'PSNS',
    'Coherence index',
    'Coherence',
    'HRV Score',
    'HRV',
    'CV',
    'Synthetic'
  ];
  /* A HEADER IS READ WITHOUT REGARD TO CASE. The reader found a column by its exact spelling, so a
     file with the header `RMSSD` lost the column and every rMSSD in it read as absent. An exact
     spelling wins: a second column that differs only in case keeps its own name. */
  function _hrvCanonicalHeaders(raw) {
    const known = /** @type {string[]} */ ([]).concat(...HRV_METRIC_COLUMNS, HRV_OTHER_COLUMNS);
    const taken = new Set(raw.filter((h) => known.includes(h)));
    return raw.map((h) => {
      if (known.includes(h)) return h;
      const name = known.find((k) => k.toLowerCase() === h.toLowerCase());
      if (!name || taken.has(name)) return h;
      taken.add(name);
      return name;
    });
  }
  /* ∅ — A FILE WITH NO SUCH COLUMN IS NOT A FILE OF BLANK CELLS. Both give a null metric, so the
     export names each metric column the file did not carry. */
  function _hrvColumnCensus(headers) {
    const columns = /** @type {{ [name: string]: number }} */ ({});
    HRV_METRIC_COLUMNS.forEach((names) => {
      if (!names.some((k) => headers.includes(k))) columns[names[0]] = 1;
    });
    return { files: Object.keys(columns).length ? 1 : 0, columns };
  }
  function _hrvParseSummaryRows(text) {
    const lines = text.trim().split('\n');
    const headers = _hrvCanonicalHeaders(_hrvSplitCsv(lines[0]).map((h) => h.trim().replace(/\r/g, '')));
    const rows = [];
    // CLOCK CONTRACT §3 — resolve the file's date order ONCE, up front (DEEP-AUDIT-II §1.10).
    // `{ preferDMY: true }` alone is a PREFERENCE, not the lock: it only breaks genuinely ambiguous
    // rows, so an unambiguous row (day > 12) still decides for itself and the order can FLIP
    // MID-FILE. Welltory ships both D/M/Y and M/D/Y, so a export spanning e.g. 06/12 → 06/13 reads
    // the ambiguous rows as December and the unambiguous ones as June — the clock runs BACKWARD.
    // Same defect and same fix as oxydex-dsp.js:552-556; `dmyLocked` is what actually pins it.
    const _dIdx = headers.indexOf('Date'),
      _tIdx = headers.indexOf('Time');
    const _stamps = [];
    for (let _si = 1; _si < lines.length; _si++) {
      const _sc = _hrvSplitCsv(lines[_si]);
      /* HQ-1 (Tern batch 230, 281 F1) — THE SCAN READS EVERY LINE THAT HOLDS A STAMP. It used the row
         parser's cell-count rule, so a line with a wrong cell count gave no proof. If that line held
         the only day over 12, the kept rows read in the default order and `06/12` became 6 December.
         A stamp cell is evidence of the file's order whatever the rest of its line holds. The row
         parser below still drops the line and counts it. */
      const _sd = _dIdx >= 0 && _sc[_dIdx] ? _sc[_dIdx].trim().replace(/\r/g, '') : '';
      const _st = _tIdx >= 0 && _sc[_tIdx] ? _sc[_tIdx].trim().replace(/\r/g, '') : '';
      if (!_sd && !_st) continue;
      _stamps.push(_st && !/\d{1,2}:\d{2}/.test(_sd) ? (_sd + ' ' + _st).trim() : _sd || _st);
    }
    const _order = typeof DexClock !== 'undefined' && DexClock.resolveDMY ? DexClock.resolveDMY(_stamps, true) : { dmy: true, locked: false };
    // §1.1 — pass the contradiction through so the ambiguous slash shapes refuse instead of guessing
    const _tsOpts = { preferDMY: _order.dmy, dmyLocked: _order.locked, dmyContradictory: _order.contradictory === true };
    /* ∅ — WHAT THE READER DROPPED TRAVELS WITH THE ROWS (row
       `2026-11-25-three-parsers-drop-rows-without-a-count`). This reader removes a row with too few
       cells and a row whose stamp will not parse, and nothing counted either, so a file that lost
       measurements published the same shape as a file that lost none.
       ⚠ A BLANK LINE IS NOT A DROPPED ROW, so the short arm reads the raw line first.
       The counter rides the ARRAY this function returns. A `map`, `filter` or spread returns a plain
       array and loses it, so `hrvBuildNodeExport` reads it before its own filter. */
    const _dropped = { total: 0, short: 0, stamp: 0, fields: 0 };
    for (let i = 1; i < lines.length; i++) {
      const cells = _hrvSplitCsv(lines[i]);
      if (cells.length < 5) {
        if (lines[i].trim()) {
          _dropped.total++;
          _dropped.short++;
        }
        continue;
      }
      /* ∅ — a row whose cell count differs from the header has lost its columns: an unquoted comma
         adds a cell, so every cell right of it reads its neighbour's column. Refuse the row and count
         it under `fields`, never shift it. Empty cells past the header do not count (a trailing comma). */
      if (_hrvFieldCount(cells, headers.length) !== headers.length) {
        _dropped.total++;
        _dropped.fields++;
        continue;
      }
      const r = {};
      headers.forEach((h, idx) => {
        r[h] = cells[idx] ? cells[idx].trim().replace(/\r/g, '') : '';
      });
      // CLOCK-UNIFY: floating wall-clock ms is the source of truth. _date is a derived
      // compat Date, ALWAYS read back with getUTC* / {timeZone:'UTC'}.
      var _rawD = (r['Date'] || '').trim();
      var _rawT = (r['Time'] || '').trim();
      var _combined = _rawT && !/\d{1,2}:\d{2}/.test(_rawD) ? (_rawD + ' ' + _rawT).trim() : _rawD || _rawT;
      var _ts = parseTimestamp(_combined, _tsOpts);
      r._tMs = _ts ? _ts.tMs : NaN;
      r._offsetMin = _ts ? _ts.offsetMin : null;
      r._date = isFinite(r._tMs) ? new Date(r._tMs) : null;
      // A vendor summary table carries no upstream validity block. Named, never an empty object:
      // `{}` on an export reads as "a node looked and found nothing wrong".
      r._upNode = null;
      r._upValidity = null;
      r._upReason = 'no-upstream-export';
      // TRANSPARENT (objective) HRV columns → numOrNull: a blank/absent core cell stays null, so a
      // partial Welltory row never fabricates a 0 that would pollute a rolling baseline (Finding 1).
      r._hr = rateOrNull(numOrNull(r['Measurement HR'] || r['HR'])); // §∅ — see rateOrNull: 0 bpm is absence
      r._meanRR = intervalOrNull(numOrNull(r['Mean RR'])); // §∅ — see intervalOrNull: 0 ms is absence
      r._sdnn = notNegativeOrNull(numOrNull(r['SDNN'])); // §∅ — see notNegativeOrNull
      r._rmssd = notNegativeOrNull(numOrNull(r['rMSSD']));
      r._mxdmn = notNegativeOrNull(numOrNull(r['MxDMn']));
      r._pnn50 = notNegativeOrNull(numOrNull(r['pNN50']));
      r._amo50 = notNegativeOrNull(numOrNull(r['AMo50']));
      r._mode = notNegativeOrNull(numOrNull(r['Mode'] || r['Mode RR']));
      r._totalPow = notNegativeOrNull(numOrNull(r['Total power'] || r['Total Power']));
      r._hf = notNegativeOrNull(numOrNull(r['HF']));
      r._lf = notNegativeOrNull(numOrNull(r['LF']));
      r._vlf = notNegativeOrNull(numOrNull(r['VLF']));
      // SUBJECTIVE Welltory black-box columns KEEP ||0: computeDerived's _hasSubj gate relies on the
      // six moving as an all-or-none 0-seed group (WELLTORY-COMPOSITES quarantine); migrating them to
      // null is a separate decision. _hrv = Welltory's proprietary black-box HRV Score (not transparent).
      // DEEP-AUDIT-FOLLOWUPS §B3 — the `||0` siblings of the HRV Score. Each of these turned an ABSENT
      // vendor column into a real-looking 0, exactly as `_hrv` did (§21). None is a hero today, so none
      // was proven to mis-state a surfaced number — which is why they were left rather than changed
      // blind. They are fixed now for the same reason `_hrv` was: absence is not zero, and the safety of
      // every downstream composite currently rests on the coincidence that a real subjective score is
      // never exactly 0. The `_hasSubj` / `> 0` presence gates read `null > 0` as false, so the honest
      // seed changes nothing about which composites fire — it just stops the LIE being stored.
      /* A NEGATIVE VENDOR SCORE IS NO SCORE (Tern #24406, item 6). The export left it out and the row kept
         it, so a stress of -1 gave a welfare index of Infinity on the page. */
      r._stress = notNegativeOrNull(_firstNum(r['Stress(HRV)'], r['Stress']));
      r._energy = notNegativeOrNull(_firstNum(r['Energy(HRV)'], r['Energy']));
      r._focus = notNegativeOrNull(_firstNum(r['Focus']));
      r._sns = notNegativeOrNull(_firstNum(r['ANS balance(SNS)'], r['SNS']));
      r._psns = notNegativeOrNull(_firstNum(r['ANS balance(PSNS)'], r['PSNS']));
      r._coherence = notNegativeOrNull(_firstNum(r['Coherence index'], r['Coherence']));
      // DEEP-AUDIT §21 — `||0` turned an ABSENT vendor score into a real-looking 0, which the hero
      // rendered as a genuine reading ("0 · Strained · Prioritize rest") for a file that simply never
      // carried the column. Absence is null; the renderer already prints '—' for null.
      r._hrv = notNegativeOrNull(numOrNull(r['HRV Score'] != null && String(r['HRV Score']).trim() !== '' ? r['HRV Score'] : r['HRV']));
      /* A PULSEDEX ROW IN A WELLTORY LOG (Tern #19940). PulseDex appends its own line to the user's log.
         Until 2026-12-22 it wrote its score and stress in the vendor's columns, and an old log still holds
         them. PulseDex alone fills `Recording mode` and
         `Duration min`, so a value in either one names the writer. The rule reads each row, because one
         log holds the rows of both. The measured columns stay. */
      if (r['Recording mode'] || r['Duration min']) {
        r._upNode = 'PulseDex';
        r._upReason = 'upstream-emitted-no-validity';
        if (r._hrv != null) r._scoreReason = HRV_SCORE_REASONS[0];
        /* THE ROW STATES ITS LENGTH (#24191 D1). Without it a night of 480 min from 23:00 read as an
           evening spot reading: the evening factor moved its rMSSD, and it left the resting HR trend. */
        const _durMin = numOrNull(r['Duration min']);
        r._spanMin = _durMin != null && _durMin > 0 ? _durMin : null;
        r._statKind = _hrvLogStatKind(r['Recording mode']);
        HRV_VENDOR_ONLY.concat('_hrv').forEach((k) => {
          r[k] = null;
        });
      }
      // The mark that a merge reads: this build read the row, and its score is the vendor's. Null is not known.
      r._vendorRead = r._upNode == null && r._hrv != null ? true : null;
      r._cv = numOrNull(r['CV']);
      // A generated row says so itself. A file with no such column does not state the opposite: null.
      r._synthetic = /^true$/i.test(String(r['Synthetic'] || '').trim()) ? true : null;
      if (isFinite(r._tMs)) {
        rows.push(r);
      } else {
        _dropped.total++;
        _dropped.stamp++;
      }
    }
    /** @type {any} */ (rows).rowsDropped = _dropped;
    /** @type {any} */ (rows).columnsAbsent = _hrvColumnCensus(headers);
    return rows;
  }
  function parseCSV(text, opts) {
    return commitRows(_hrvParseSummaryRows(text), opts || {});
  }

  /* ════ ADDITIVE INGEST · MERGE / DEDUP / PERSIST (additive-import) ════════════
   Imports are ADDITIVE: every CSV/JSON load APPENDS to allRows so HRVDex builds a
   multi-day table across many files (and multiple measurements per day). A row is
   skipped only when an identical measurement (same floating tMs AND same metric
   values) is already present — re-importing the same file is a clean no-op. Pass
   {replace:true} to wipe first (synthetic generator / restore). The merged table
   is mirrored to localStorage so the accumulated history survives reload; the
   Clear button wipes both memory and that mirror. */
  const HRV_STORE_KEY = 'hrvdex_rows_v1';
  // Canonical numeric payload of a measurement row (everything computeDerived/render reads).
  const HRV_SEED_FIELDS = [
    '_hr',
    '_meanRR',
    '_sdnn',
    '_rmssd',
    '_mxdmn',
    '_pnn50',
    '_amo50',
    '_mode',
    '_totalPow',
    '_hf',
    '_lf',
    '_vlf',
    '_stress',
    '_energy',
    '_focus',
    '_sns',
    '_psns',
    '_coherence',
    '_hrv',
    '_cv',
    // Recording SPAN in minutes (null when the source cannot report one — a Welltory spot reading
    // never does). This is what separates a POINT SAMPLE of the circadian curve from an INTEGRAL
    // across it, which changes how the row may legitimately be adjusted and compared. See
    // ALL_NIGHT_MIN_MIN / _hrvIsAllNight.
    '_spanMin',
    /* ∅ HI-1 follow-up HI-2 (Tern batch 184 F1): THE INTERVAL POPULATION. The upstream's beat count
       (`recording.beats`), null when the source states none. Without it a 12-beat night and a
       9 000-beat night wrote byte-identical rows and exports. */
    '_beats'
  ];

  /* ── A TRANSCRIBED SUMMARY OVER A SEAMED NIGHT REFUSES (owner ruling 2026-11-06, relayed to the
     fleet as board #3941; it reverses the annotate-only contract #4469 shipped the same day) ──
     §∅'s 2026-09-17 line decides the shape: a DISCONTINUITY refuses and reduced COVERAGE annotates.
     A vendor's whole-night summary covers one span, so a seam the upstream recorded sits INSIDE the
     window every number here describes. This node measured none of it — it transcribes — and the
     owner ruled that transcribing a number across a recorded discontinuity publishes a value no
     window supports. So the numbers read `null` under the reason `clock-seam`, the one spelling the
     fleet uses for this fact (`epochEngine`, the box sidecar header, the four stream nodes).
     THE LIST IS DERIVED, never retyped: every number this node transcribes, minus `_spanMin`, which
     is the envelope's LENGTH rather than a value measured over the signal (and which
     `_hrvIsAllNight` reads to classify the row). A metric added to the seed list above refuses with
     no second edit here. */
  /* `_beats` stays too (HI-2): it counts the record's intervals, so it describes the record that
     refused rather than a value measured over it. */
  const HRV_SEAM_KEEP_FIELDS = ['_spanMin', '_beats'];
  /* The four stage buckets an upstream export fills (`ecgdex-dsp.js` `stageMin`). */
  const HRV_STAGE_BUCKETS = ['Wake', 'REM', 'Light', 'Deep'];
  /* THE THREE-NUMBER FORM. ECGDex publishes light and deep sleep as one count, `NREM`, since
     2026-12-10 (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, unit KL-4c-2). Its `Light` and `Deep`
     keys stay and hold null on purpose, so the four-bucket sum can never form on that block. */
  const HRV_STAGE_BUCKETS_NREM = ['Wake', 'REM', 'NREM'];
  /* THE BEAT FLOOR (HI-2). ECGDex refuses an HRV window with fewer than 20 scorable beats
     (`ecgdex-dsp.js`, the epoch statistics), and its whole-record figure has no floor of its own. So
     an envelope that states fewer beats than this refuses every value under `too-few-beats`. */
  const HRV_MIN_BEATS = 20;
  const HRV_VALUE_FIELDS = HRV_SEED_FIELDS.filter(function (k) {
    return HRV_SEAM_KEEP_FIELDS.indexOf(k) < 0;
  });
  /* PRE-STATED AND CLOSED, like `HRV_PROV_REASONS` below. `null` is the other state and means the
     numbers stand. `clock-seam`: an upstream node recorded a seam inside the span. `zero-span`: the
     upstream says its beats span no time, so its whole statistic family refused (ECGDex
     `hrv.absentReason`). `upstream-refused`: the upstream named an absence in a term this node does
     not know, so the row refuses without borrowing one of the two names above. HI-1 (Tern batch
     173 F2): the import dropped `hrv.absentReason`, so a zero-span envelope and a night with no HRV
     block wrote byte-identical exports. `too-few-beats` (HI-2): the envelope states fewer beats than
     HRV_MIN_BEATS, or the upstream itself names that reason. `zero-variance` (HI-2, Kestrel #12605):
     PulseDex saw a train of one interval value, which was drawn and not measured, so it refused the
     variability family. PulseDex names that reason on `hrv.frequency.reason`, not `hrv.absentReason`. */
  const HRV_VALUE_REASONS = ['clock-seam', 'zero-span', 'too-few-beats', 'zero-variance', 'upstream-refused'];
  const HRV_UPSTREAM_KEPT_REASONS = ['zero-span', 'zero-variance'];

  /* ── PROVENANCE FIELDS — NOT NUMBERS, SO NOT IN HRV_SEED_FIELDS (residue row
     `2026-11-06-hrvdex-drops-the-upstream-recording-validity-and-emits-none`) ──
     `_seedFromRow` and `_rowFromSeed` copy HRV_SEED_FIELDS through a `typeof v === 'number'` filter.
     That is the right filter for a metric, and it silently deletes a string or an object. The
     upstream validity block and the node name that owns it are neither, so they need their own copy
     or persistence drops exactly the annotation the row travels to carry. */
  const HRV_PROV_FIELDS = ['_upNode', '_upValidity', '_upReason', '_valueReason', '_pnn50Reason', '_analyzablePct', '_spanReason', '_scoreReason', '_synthetic', '_vendorRead', '_statKind'];
  /* PRE-STATED AND CLOSED. One fact refuses a transcribed pNN50 on its own: the row holds the
     upstream's WHOLE-RECORD rMSSD, and the only pNN50 the upstream offers is the median of its
     5-minute epochs. `null` means the pNN50 stands, or that the upstream offered none. */
  const HRV_PNN50_REASONS = ['epoch-pnn50-beside-whole-record-rmssd'];
  /* PRE-STATED AND CLOSED. The source rule left out a score that the row or the export HELD, because
     nothing shows that the vendor gave it. The three refusal sites (the parser, the restore and the
     envelope import) write this reason where they null the score, and `hrvdex-cross.js` counts it. The
     null alone cannot be counted: a row that never held a score reads the same (#20370 S1). */
  const HRV_SCORE_REASONS = ['score-source-not-vendor'];
  /* PRE-STATED AND CLOSED, THE KIND OF THE STATISTIC (#24191 D1). An SDNN of a whole night and the median
     of its 5-minute windows are two different quantities, so one trend holds one kind. The PulseDex log
     writes window medians for `overnight` and `continuous`, and whole-record values for its other
     modes (`pulsedex-render.js` `wtRowObj`). `null` means that the source does not state the kind. */
  const HRV_STAT_KINDS = ['whole-record', 'window-median'];
  const HRV_LOG_MODE_KIND = { overnight: 'window-median', continuous: 'window-median', spot: 'whole-record', morning: 'whole-record', exercise: 'whole-record' };
  function _hrvLogStatKind(mode) {
    const k = String(mode || '')
      .trim()
      .toLowerCase();
    return Object.prototype.hasOwnProperty.call(HRV_LOG_MODE_KIND, k) ? HRV_LOG_MODE_KIND[k] : null;
  }
  // A vendor row gives one value over its whole reading, and a stored vendor row holds no mark for it.
  function _hrvStatKind(row) {
    if (!row) return null;
    if (HRV_STAT_KINDS.indexOf(row._statKind) >= 0) return row._statKind;
    return _hrvVendorRow(row) ? 'whole-record' : null;
  }
  /* A row persisted before provenance travelled cannot say whether its upstream annotated anything.
     `'no-upstream-export'` would assert it came from a summary table, which is a claim about a file
     nobody read; this fourth term claims nothing (§∅). */
  const HRV_PROV_UNKNOWN = 'upstream-unknown';
  /* PRE-STATED AND CLOSED, the way `pulsedex-dsp.js` states its seam vocabulary: every absence this
     node can publish is one of these three, and a reader can enumerate them without reading the
     code. `null` is the fourth state and the only one that means "an upstream block sits beside it".
       · `no-upstream-export`            — the row came from a vendor summary table, which has no block.
       · `upstream-emitted-no-validity`  — the row came from an envelope whose recording block had none.
       · `upstream-unknown`              — the row was persisted before provenance travelled. */
  const HRV_PROV_REASONS = ['no-upstream-export', 'upstream-emitted-no-validity', HRV_PROV_UNKNOWN];

  /* ════ ALL-NIGHT vs SPOT MEASUREMENT ══════════════════════════════════════════
   A Welltory-style reading is a ~5-minute POINT SAMPLE of a circadian curve, so comparing two of
   them requires a time-of-day correction. An overnight recording is an INTEGRAL over ~8 h of that
   same curve — the circadian confound is already averaged out by the recording itself, so applying
   the point-sample correction to it does not remove a bias, it INTRODUCES one.

   The trigger for this: on a real 28-night ECG corpus (2026-06-06 → 07-13) every night was a
   whole-night recording, but 27 started in the evening and ONE started at 01:06. The start-hour
   branch therefore graded that single night 12.7 % differently from its 27 identical neighbours —
   a difference that reflects when the file began, not the wearer's physiology.

   3 h is the floor: below it a recording no longer spans enough of the curve to self-average, and
   it matches the --min-hours convention tools/trio-batch.mjs already uses for "is this a night?".
   UNKNOWN span ⇒ NOT all-night: a row that cannot prove it spans the curve keeps the spot-sample
   treatment, so every pre-existing Welltory row behaves exactly as before. */
  const ALL_NIGHT_MIN_MIN = 180;
  function _hrvIsAllNight(row) {
    return !!(row && typeof row._spanMin === 'number' && isFinite(row._spanMin) && row._spanMin >= ALL_NIGHT_MIN_MIN);
  }
  /* A reading at rest: an all-night record, or a reading before 10:00 on the floating clock. The profile
     banner and the cross block both read this rule, so the two name one resting heart rate. A row with no
     stamp and no proof of a whole night is not provably at rest. */
  function _hrvAtRest(row) {
    if (_hrvIsAllNight(row)) return true;
    const t = row && typeof row._tMs === 'number' && isFinite(row._tMs) ? row._tMs : row && row._date ? +row._date : NaN;
    return isFinite(t) && new Date(t).getUTCHours() < 10;
  }
  function _hrvNum(v) {
    return typeof v === 'number' && isFinite(v) ? Math.round(v * 1000) / 1000 : '';
  }
  // Identity = the floating stamp TO THE MINUTE + the span + the core metric tuple. Only true
  // value-duplicates collapse ("skip if the values of the measurement are duplicate").
  // HS-2 (Tern batch 155 D1, D3): a re-encoded copy of one morning (`09:00` against `09:00:07`) keyed
  // on the full `_tMs` became a second row, and the baseline counted it twice. The minute key
  // collapses it. The span is not in the key: `_hrvSameSpan` compares it, so a spot row never hides a
  // whole-night row that shares its minute and its values.
  function _hrvMeasuredSig(r) {
    return [Math.floor(r._tMs / 60000), _hrvNum(r._hr), _hrvNum(r._meanRR), _hrvNum(r._sdnn), _hrvNum(r._rmssd), _hrvNum(r._pnn50), _hrvNum(r._hf), _hrvNum(r._lf), _hrvNum(r._vlf)].join('|');
  }
  function _hrvSig(r) {
    return _hrvMeasuredSig(r) + '|' + _hrvNum(r._stress);
  }
  /* An absent value makes an equal part in the key, so a key with few measured values shows little. Two rows
     of ONE source with an equal key are still one row: a second import of a short file adds nothing. Two rows
     of two KNOWN sources need this count of measured values, or a vendor row that holds only its minute and
     its rMSSD gives its score away. The span and the eight metrics count, and the minute does not. Three is our
     own choice: one or two values can be equal by chance. */
  const HRV_TWIN_MIN_VALUES = 3;
  function _hrvTwinEvidence(r, x) {
    return (
      [_hrvNum(r._spanMin) === _hrvNum(x._spanMin) ? r._spanMin : null, r._hr, r._meanRR, r._sdnn, r._rmssd, r._pnn50, r._hf, r._lf, r._vlf].filter((v) => _hrvNum(v) !== '').length >=
      HRV_TWIN_MIN_VALUES
    );
  }
  // The writer of a row, or null when the row was stored before provenance travelled.
  function _hrvSource(r) {
    if (r._upNode != null) return r._upNode;
    return r._upReason === 'no-upstream-export' ? 'vendor' : null;
  }
  /* Two rows of one measurement have one span. The one exception is a PulseDex log row that was stored
     before the parser read `Duration min`: it states no span, and the same line read again does. So an
     absent span matches a stated span when the row with the span is a PulseDex row and the other names
     PulseDex or no node. */
  function _hrvSameSpan(a, b) {
    const sa = _hrvNum(a._spanMin);
    const sb = _hrvNum(b._spanMin);
    if (sa === sb) return true;
    if (sa !== '' && sb !== '') return false;
    const stated = sa !== '' ? a : b;
    const silent = sa !== '' ? b : a;
    return stated._upNode === 'PulseDex' && (silent._upNode === 'PulseDex' || silent._upNode == null);
  }
  /* Merges `add` into `rows` in place, and skips a row that is already there. A PulseDex row of a
     Welltory log was once stored as a vendor row, with the PulseDex score and stress. The stress is in
     the key, so a new import of that log would keep the old row and add its twin. Thus a PulseDex row
     takes the place of a stored row that names no node and holds the same measured values. The two can
     also come in the other order: then the PulseDex row stays, and the row with no node is the duplicate.
     A vendor row with the mark `_vendorRead` is not such an old row, so its score is real. It and a node row
     both stay, in each order and in a later import (row
     2026-12-23-a-pulsedex-import-can-replace-a-real-vendor-row). A row stored before the mark keeps the old
     rule, because nothing in it shows its source. */
  function _hrvMergeRows(rows, add) {
    const groups = new Map();
    const groupOf = (r) => {
      const key = _hrvMeasuredSig(r);
      if (!groups.has(key)) groups.set(key, []);
      return groups.get(key);
    };
    rows.forEach((r) => groupOf(r).push(r));
    const out = { added: 0, dup: 0, replaced: 0 };
    add.forEach((r) => {
      const group = groupOf(r);
      const enough = (x) => _hrvTwinEvidence(r, x);
      const sig = _hrvSig(r);
      const from = _hrvSource(r);
      /* A marked vendor row is no old PulseDex row, so a row of a known node is not its duplicate. */
      const bothStay = (x) => (r._vendorRead === true && x._upNode != null) || (x._vendorRead === true && r._upNode != null);
      const isDup = (x) => {
        if (bothStay(x) || !_hrvSameSpan(x, r)) return false;
        if (enough(x) && r._upNode == null && x._upNode === 'PulseDex') return true;
        if (_hrvSig(x) !== sig) return false;
        const other = _hrvSource(x);
        return enough(x) || from == null || other == null || from === other;
      };
      if (r._upNode === 'PulseDex') {
        const old = group.find((x) => x._upNode == null && !bothStay(x) && _hrvSameSpan(x, r) && enough(x));
        if (old) {
          group.splice(group.indexOf(old), 1);
          const at = rows.indexOf(old);
          if (group.some((x) => x._upNode != null && _hrvSameSpan(x, r) && _hrvSig(x) === sig)) rows.splice(at, 1);
          else {
            rows[at] = r;
            group.push(r);
          }
          out.replaced++;
          return;
        }
      }
      const twin = group.find(isDup);
      if (twin) {
        // The vendor file shows again that a row stored before the mark holds the vendor's own score.
        if (r._vendorRead === true && twin._hrv === r._hrv && _hrvSig(twin) === sig) twin._vendorRead = true;
        // The same line read again gives a stored row the span and the kind that it did not hold.
        if (twin._upNode === 'PulseDex' && r._upNode === 'PulseDex') {
          if (twin._spanMin == null && r._spanMin != null) twin._spanMin = r._spanMin;
          if (twin._statKind == null && r._statKind != null) twin._statKind = r._statKind;
        }
        out.dup++;
        return;
      }
      group.push(r);
      rows.push(r);
      out.added++;
    });
    return out;
  }
  /* ONE FILE, ONE COUNT PER MEASUREMENT. The app merges each import through `_hrvMergeRows`. The
     headless road did not, so a row that a file repeats raised its events again and moved the
     cross-night mean. Both roads now read this list. `rowsRepeated` is the count of the rows the
     merge took out, and it adds to the count of an earlier pass over the same rows. */
  function _hrvDistinctRows(rows) {
    const from = /** @type {any} */ (rows);
    const out = /** @type {any} */ ([]);
    _hrvMergeRows(out, rows);
    out.rowsRepeated = rows.length - out.length + (typeof from.rowsRepeated === 'number' ? from.rowsRepeated : 0);
    out.rowsDropped = from.rowsDropped || null;
    out.columnsAbsent = from.columnsAbsent || null;
    if (from.undatedRows) out.undatedRows = from.undatedRows;
    return out;
  }
  function _hrvParseDistinctRows(text) {
    return _hrvDistinctRows(_hrvParseSummaryRows(text));
  }
  /* WHOSE SCORE IS IT? A row stored before the owner's ruling of 2026-12-23 can hold the readiness score
     of a node in `_hrv`. Only a vendor row keeps its score. A row stored before provenance travelled
     names no source, so the vendor's own columns decide. An import never brought one: the first
     builds wrote 0 in all six, and later builds wrote null. Thus only a value above 0 shows a vendor
     row. An old file row with no such value loses its score, because nothing shows whose it is. */
  const HRV_VENDOR_ONLY = ['_stress', '_energy', '_focus', '_sns', '_psns', '_coherence'];
  function _hrvVendorRow(r) {
    if (r._upNode != null) return false;
    if (r._upReason === 'no-upstream-export') return true;
    return r._upReason === HRV_PROV_UNKNOWN && HRV_VENDOR_ONLY.some((k) => r[k] > 0);
  }
  function _seedFromRow(r) {
    const s = { tMs: r._tMs, offsetMin: r._offsetMin == null ? null : r._offsetMin };
    // Preserve absence through persistence: a null transparent field round-trips as null, NOT a
    // fabricated 0 (Finding 1). Subjective fields are parsed ||0 so they stay finite (0) → unchanged.
    HRV_SEED_FIELDS.forEach((k) => {
      const v = r[k];
      s[k] = typeof v === 'number' && isFinite(v) ? v : null;
    });
    // The upstream's validity block rides through storage verbatim; see HRV_PROV_FIELDS.
    HRV_PROV_FIELDS.forEach((k) => {
      s[k] = r[k] == null ? null : r[k];
    });
    if (s._upValidity == null && s._upReason == null) s._upReason = HRV_PROV_UNKNOWN;
    return s;
  }
  function _rowFromSeed(s) {
    const r = {};
    /* ⚠️ `+s.tMs` COERCED AN ABSENT TIMESTAMP INTO THE EPOCH. `JSON.stringify(NaN)` writes **null**,
       so a row whose timestamp never parsed (`_tMs = NaN`, set above) persists as `tMs: null` — and
       `+null` is 0, which `isFinite` then accepts. Measured: the round trip produced
       `_date: 1970-01-01T00:00:00.000Z`, and both callers that do
       `.filter((r) => isFinite(r._tMs))` — written SPECIFICALLY to drop timeless rows — admitted it,
       because the coercion happens before the guard and the guard cannot see what it destroyed.
       NaN is this file's sentinel for an unparsed stamp, so absence is preserved by keeping it NaN
       rather than by inventing a new one. `_seedFromRow`'s comment already states this discipline
       ("Preserve absence through persistence … NOT a fabricated 0") and applies it to `offsetMin`
       and every seed field; `tMs` was the single field copied raw. Clock Contract §2.6. */
    r._tMs = s.tMs == null ? NaN : +s.tMs;
    r._offsetMin = s.offsetMin == null ? null : s.offsetMin;
    r._date = isFinite(r._tMs) ? new Date(r._tMs) : null;
    HRV_SEED_FIELDS.forEach((k) => {
      r[k] = typeof s[k] === 'number' && isFinite(s[k]) ? s[k] : null;
    });
    /* ∅ HI-1 (Tern batch 173 F1): THE ROW CONTRACT MEETS THE INGEST RULE. Both ingests run the rate
       through `rateOrNull` and the mean interval through `intervalOrNull`, but a seed stored before
       those guards came back with `_hr: 0`. Measured: the bench printed "Resting HR 0 bpm" in the
       good band, the export wrote `hr: 0`, and the `hrRest` baseline read a mean of 30 over [0, 60].
       Every producer now meets one rule here, where each row is rebuilt. */
    r._spanMin = lengthOrNull(r._spanMin);
    r._hr = rateOrNull(r._hr);
    r._meanRR = intervalOrNull(r._meanRR);
    r._sdnn = notNegativeOrNull(r._sdnn);
    r._rmssd = notNegativeOrNull(r._rmssd);
    r._hrv = notNegativeOrNull(r._hrv);
    r._mxdmn = notNegativeOrNull(r._mxdmn);
    r._pnn50 = notNegativeOrNull(r._pnn50);
    r._amo50 = notNegativeOrNull(r._amo50);
    r._mode = notNegativeOrNull(r._mode);
    r._totalPow = notNegativeOrNull(r._totalPow);
    r._hf = notNegativeOrNull(r._hf);
    r._lf = notNegativeOrNull(r._lf);
    r._vlf = notNegativeOrNull(r._vlf);
    HRV_VENDOR_ONLY.forEach((k) => {
      r[k] = notNegativeOrNull(r[k]);
    });
    HRV_PROV_FIELDS.forEach((k) => {
      r[k] = s[k] == null ? null : s[k];
    });
    if (r._upValidity == null && r._upReason == null) r._upReason = HRV_PROV_UNKNOWN;
    if (r._hrv != null && !_hrvVendorRow(r)) {
      r._hrv = null;
      r._scoreReason = HRV_SCORE_REASONS[0];
    }
    return r;
  }
  // → { ok:true } · { capped:<kept>, total:<n> } · { failed:true }
  //
  // RETURNS the outcome instead of painting it (DEEP-AUDIT-II §1.11). It used to call setStatus()
  // itself, and its ONE caller then unconditionally overwrote that line with
  // "✅ Added N measurements" two statements later — so a browser with full or disabled storage
  // told the user their history was saved when it was capped, or not written at all. The warning
  // existed, was correct, and was invisible. The caller now composes both facts into one line.
  function persistHRVRows() {
    if (!allRows || !allRows.length) {
      try {
        localStorage.removeItem(HRV_STORE_KEY);
      } catch {}
      return { ok: true };
    }
    const seeds = allRows.map(_seedFromRow);
    try {
      localStorage.setItem(HRV_STORE_KEY, JSON.stringify(seeds));
      return { ok: true };
    } catch {
      // Quota / storage disabled. Don't fail SILENTLY (FOLLOWUP-FINDINGS P5.2): the
      // "missing → visible, never fabricated" rule applies to the saved mirror too. Keep
      // the most-recent measurements that DO fit (halving the tail until it persists) and
      // tell the user the mirror was capped. In-memory accumulation this session is
      // unaffected either way.
      let kept = seeds;
      while (kept.length > 1) {
        kept = kept.slice(-Math.max(1, Math.floor(kept.length / 2))); // drop the oldest half
        try {
          localStorage.setItem(HRV_STORE_KEY, JSON.stringify(kept));
          return { capped: kept.length, total: seeds.length };
        } catch (_) {
          /* still too big — halve again */
        }
      }
      return { failed: true };
    }
  }
  // The one sentence a persist outcome is allowed to add to the status line. Empty when the mirror
  // was written in full — silence means saved, and it is the ONLY thing that may mean saved.
  function _persistNote(res) {
    if (!res || res.ok) return '';
    if (res.failed) return ' · ⚠ NOT saved to this browser (storage full or disabled) — kept for this session only.';
    return ' · ⚠ saved history capped to the most recent ' + res.capped + ' of ' + res.total + ' — browser storage is full; the full table is kept for this session only.';
  }
  /* ∅ JAY-HRV-1 — the import line named the rows that it added and not the rows that it lost, so a
     file of 30 rows read as a clean file of 20. The count is the rider of THIS contribution. A null
     or a foreign rider is an unknown count, and the line says so instead of staying silent. */
  function _dropNote(rider) {
    if (!rider || typeof rider.total !== 'number') return ' · drop count unknown for this session';
    return rider.total > 0 ? ' · ' + rider.total + ' row' + (rider.total === 1 ? '' : 's') + ' the reader could not use' : '';
  }
  function restoreHRVRows() {
    let seeds = null;
    try {
      const raw = localStorage.getItem(HRV_STORE_KEY);
      if (raw) seeds = JSON.parse(raw);
    } catch {
      seeds = null;
    }
    if (!Array.isArray(seeds) || !seeds.length) return false;
    const rows = seeds.map(_rowFromSeed).filter((r) => isFinite(r._tMs));
    if (!rows.length) return false;
    commitRows(rows, { replace: true, restored: true });
    return true;
  }

  // Shared commit: dedup-merge newRows into allRows, sort, recompute, persist, render.
  function commitRows(newRows, opts) {
    opts = opts || {};
    // ∅ — read the rider BEFORE the filter below: `.filter()` returns a plain array and loses it (:219).
    const _rider = newRows && /** @type {any} */ (newRows).rowsDropped;
    const _colRider = newRows && /** @type {any} */ (newRows).columnsAbsent;
    newRows = (newRows || []).filter((r) => isFinite(r._tMs));
    if (opts.replace) {
      allRows = [];
      droppedAcc = { total: 0, short: 0, stamp: 0, fields: 0 };
      columnsAcc = { files: 0, columns: {} };
    }
    /* A member that is not a NUMBER is not a zero: a contribution with no counter, or a foreign
       rider shape, makes the whole sum unknown. No `|| 0` here — that is the defect, not the fix. */
    if (droppedAcc) {
      if (_rider && typeof _rider.total === 'number' && typeof _rider.short === 'number' && typeof _rider.stamp === 'number' && typeof _rider.fields === 'number') {
        droppedAcc.total += _rider.total;
        droppedAcc.short += _rider.short;
        droppedAcc.stamp += _rider.stamp;
        droppedAcc.fields += _rider.fields;
      } else {
        droppedAcc = null;
      }
    }
    // A contribution with no column census makes the sum unknown, in the same way.
    if (columnsAcc && _colRider && typeof _colRider.files === 'number' && _colRider.columns) {
      columnsAcc.files += _colRider.files;
      for (const k of Object.keys(_colRider.columns)) {
        const held = columnsAcc.columns[k];
        columnsAcc.columns[k] = held === undefined ? _colRider.columns[k] : held + _colRider.columns[k];
      }
    } else columnsAcc = null;
    const { added, dup, replaced } = _hrvMergeRows(allRows, newRows);
    if (!allRows.length) {
      _ui.setStatus('⚠ No valid measurements found in that file.' + (_rider && _rider.total > 0 ? _dropNote(_rider) : ''));
      return;
    }
    allRows.sort((a, b) => a._tMs - b._tMs);
    // ∅ — publish the accumulated count on the array the app hands to `hrvBuildNodeExport`.
    /** @type {any} */ (allRows).rowsDropped = droppedAcc;
    /** @type {any} */ (allRows).columnsAbsent = columnsAcc;
    _ui.inferFromData(); // v2.9: infer profile first so computeDerived uses real age
    computeDerived();
    const _persisted = persistHRVRows(); // mirror the accumulated table so it survives reload
    _ui.setProgress(100);
    {
      const span = fmtDate(allRows[0]._tMs) + ' – ' + fmtDate(allRows[allRows.length - 1]._tMs);
      // §1.11: the persist outcome is APPENDED, not overwritten. This line used to unconditionally
      // replace whatever persistHRVRows had just painted, so a full/disabled store produced a clean
      // "✅ Added N measurements" and the user believed their history was saved.
      const note = (replaced ? ' ' + replaced + ' stored PulseDex row(s) lost the score that HRVDex does not take from a node.' : '') + _persistNote(_persisted);
      if (opts.restored) {
        _ui.setStatus('↻ Restored ' + allRows.length + ' measurements from your last session (' + span + '). Import more — they accumulate.' + _dropNote(_rider) + note);
      } else {
        const _cols = _colRider && _colRider.columns ? Object.keys(_colRider.columns) : [];
        const skip = (dup ? ' · ' + dup + ' duplicate' + (dup === 1 ? '' : 's') + ' skipped' : '') + (_cols.length ? ' · no column for ' + _cols.join(', ') : '');
        const lost = _dropNote(_rider) + (opts.noHrv ? ' (' + opts.noHrv + ' with no HRV values)' : '');
        _ui.setStatus('✅ Added ' + added + ' measurement' + (added === 1 ? '' : 's') + skip + lost + ' — ' + allRows.length + ' total · ' + span + note);
      }
    }
    /* A shell that lacks one of these panels skips that panel. An unguarded `.style` on a null
       threw HERE, after the rows were stored and the status line painted, so the export bar, the
       sidebar card and the re-render below never ran over a commit that had succeeded. */
    const _show = (id, display) => {
      const el = document.getElementById(id);
      if (el) el.style.display = display;
    };
    _show('uploadZone', 'none');
    _show('emptyState', 'none');
    _show('mainUI', 'block');
    _show('profilePanel', 'block');
    _hrvRefreshChrome();
    _ui.rerender();
  }

  // Export sticky bar + profile auto-pills + sidebar data card (shared by every commit).
  function _hrvRefreshChrome() {
    (function () {
      var eb = document.getElementById('exportBar');
      if (eb) {
        eb.innerHTML =
          '<span class="eb-label">Export</span>' +
          '<div class="eb-grp">' +
          '<button class="eb-btn eb-json" type="button" data-act="exportJSONL">⬇ JSON</button>' +
          '<button class="eb-btn eb-csv" type="button" data-act="exportCSV">⬇ CSV</button>' +
          '<button class="eb-btn eb-pdf" type="button" data-act="print">⬇ PDF</button>' +
          // EXPORT-PATH-UNREACHABLE §4 — the Integrator's own remediation text tells the user to
          // "re-export via the node's Ganglior button"; until now that button did not exist in HRVDex.
          // Distinct from ⬇ JSON on purpose: JSON is the human VIEW (last-7-days, per the hint below),
          // Ganglior is the machine BUS export and always covers the FULL ingested recording.
          '<span class="eb-div"></span>' +
          '<button class="eb-btn eb-extra" type="button" data-act="exportGanglior" title="ganglior.node-export — the full recording, for the Integrator">⬇ Ganglior</button>' +
          '</div>' +
          // SIGNAL-ADAPTER-FOLLOWUPS-X §2: visible scope hint (filled by _hrvUpdateExportHint).
          // Inline-styled so no .src.html <style> edit is needed → buildHash stays put.
          '<span class="eb-hint" id="ebScopeHint" style="font-size:10.5px;font-weight:600;color:var(--text4);align-self:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0"></span>' +
          '<span class="eb-spacer"></span>' +
          '<div class="eb-grp">' +
          '<button class="eb-btn eb-ghost" type="button" data-act="clickEl" data-target="fileInput">+ Add files</button>' +
          '<button class="eb-btn eb-danger" type="button" data-act="clearAll" title="Wipe every accumulated measurement and the saved history in this browser">✕ Clear saved history</button>' +
          '</div>';
        eb.classList.add('show');
        _hrvUpdateExportHint();
      }
      var pat = document.getElementById('profileAutoText');
      if (pat && allRows && allRows.length) {
        const fmt = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit', timeZone: 'UTC' });
        const pills = [
          allRows.length + ' measurements over ' + _calendarSpanDays(allRows[0]._tMs, allRows[allRows.length - 1]._tMs) + ' days',
          fmt(allRows[0]._tMs) + ' – ' + fmt(allRows[allRows.length - 1]._tMs)
        ];
        // ANS-age auto-pill REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴).
        pat.innerHTML = pills.map((p) => '<span class="auto-pill">' + p + '</span>').join('');
      }
    })();
    (function () {
      var sdc = document.getElementById('sidebarDataCard');
      var sdi = document.getElementById('sidebarDataInfo');
      if (sdc && sdi && allRows && allRows.length) {
        sdc.style.display = 'block';
        sdi.innerHTML = allRows.length + ' sessions &bull; 85 metrics<br>' + (allRows[0] && fmtDate(allRows[0]._tMs) + ' &rarr; ' + fmtDate(allRows[allRows.length - 1]._tMs));
      }
    })();
  }

  /* ════ ECGDex / Ganglior JSON INGEST (older ECGDex export → HRVDex rows) ═══════
   Accepts a ganglior.node-export envelope (node:"ECGDex") — single, the
   multiRecording {recordings:[…]} array, or a bare array of envelopes — and maps
   each recording's HRV summary to one additive HRVDex measurement row. Many days
   (and multiple sessions per day) land in one import; the dedup keeps re-imports
   idempotent. Welltory-app-only subjective metrics (Stress/Energy/Coherence) have
   no ECG equivalent → left NULL, so their derived cards read '—'. */
  /* THE START STAMP OF AN ENVELOPE (Tern #24406, item 8). `clock.js` owns the plausible window. A 0, an
     empty string and an epoch in seconds each gave a row in January 1970, and the page counted it. Only
     a number in the window is a stamp. */
  function _envStartMs(env) {
    const v = env && typeof env === 'object' && env.recording ? env.recording.startEpochMs : null;
    return typeof v === 'number' ? DexClock.eventSortKeyMs({ tMs: v }, null) : null;
  }
  function _envToSeed(env) {
    if (!env || typeof env !== 'object') return null;
    const rec = env.recording || {},
      hrv = env.hrv || {};
    const tm = hrv.time || {},
      fq = hrv.frequency || {};
    const _start = _envStartMs(env);
    const tMs = _start == null ? NaN : _start;
    if (!isFinite(tMs)) return null;
    /* DEEP-AUDIT-FOLLOWUPS §B2 — absence seeds to NULL, not 0. This used to map every missing field to
     `0`, which is what collapsed HRVDex's n.u. denominator to an epsilon in §3 (`_totalPow − _vlf`
     → `0 − 0` → the `|| 0.001` fallback → HF n.u. = 125,000,000 %). The §3 presence gates made that
     harmless — but only because a real band power is never EXACTLY 0, i.e. the safety rested on a
     coincidence of physiology rather than on the code being right. `null > 0` is false, so every
     existing gate reads identically; the difference is that an absent value is now stored as absent. */
    const n = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
    // Prefer whole-record SDNN/RMSSD for cross-node comparability (ECGDex's own guidance).
    const sdnn = notNegativeOrNull(n(tm.wholeRecordSDNN != null ? tm.wholeRecordSDNN : tm.sdnn));
    const rmssd = notNegativeOrNull(n(tm.wholeRecordRMSSD != null ? tm.wholeRecordRMSSD : tm.rmssd));
    // SPAN — how much of the circadian curve this row actually covers. Emitters differ in what they
    // publish, so read the strongest available evidence and fall through; NEVER guess. Absent ⇒ null,
    // which _hrvIsAllNight reads as "not provably all-night" (i.e. keep spot-sample treatment).
    const _epochs = (env.timeseries && env.timeseries.epochs) || null;
    const _stage = (env.sleep && env.sleep.stageMinutes) || null;
    let spanReason = null;
    let spanMin = lengthOrNull(n(rec.durationMin)); //  1 · an emitter that states it outright (PulseDex)
    if (spanMin == null && _epochs && _epochs.length) spanMin = _epochs.length * 5; //  2 · 5-min epoch grid (ECGDex rich)
    if (spanMin == null && _stage) {
      //  3 · time in bed = every stage bucket, wake included
      /* HQ-1 (S2) — A PARTIAL STAGE BLOCK GIVES NO SPAN. An absent bucket read as 0, so a block with
         three buckets summed to a short span, and the span decides the all-night class. The sum is
         time in bed only when each of the four buckets holds a number. */
      /* A block whose `NREM` holds a number is the three-number form, and time in bed is then
         Wake + REM + NREM. The rule is the same in both forms: every bucket of the form holds a
         number, or the block gives no span. */
      const _keys = n(_stage.NREM) != null ? HRV_STAGE_BUCKETS_NREM : HRV_STAGE_BUCKETS;
      const _buckets = _keys.map((k) => n(_stage[k]));
      if (_buckets.every((v) => v != null)) {
        const t = _buckets.reduce((a, v) => a + v, 0);
        if (t > 0) spanMin = t;
      } else spanReason = 'stage-block-partial';
    }
    /* ── THE UPSTREAM'S VALIDITY BLOCK TRAVELS WITH THE ROW (residue row
       `2026-11-06-hrvdex-drops-the-upstream-recording-validity-and-emits-none`) ──
       Four stream nodes publish `recording.validity`: the seam count, the population their scan
       examined, and the named reason a count is absent (`ecgdex-dsp.js`, `ppgdex-dsp.js`,
       `motiondex-dsp.js`, `pulsedex-dsp.js`). This function read `startEpochMs` and the HRV numbers
       out of the envelope and dropped that block. So a row built from an ECGDex night carried no
       trace of that night's clock verdict, and the export below published none — leaving a consumer
       unable to separate "the upstream annotated nothing" from "HRVDex threw the annotation away".
       Copied VERBATIM and never summarised here. HRVDex measured none of it, so it re-publishes the
       upstream's own words under the upstream's own node name. An empty block is not an annotation:
       it takes the named-absence path, because `{}` reads as "looked, clean". */
    const upNode = env.schema && typeof env.schema.node === 'string' && env.schema.node ? env.schema.node : null;
    const upV = rec.validity && typeof rec.validity === 'object' && !Array.isArray(rec.validity) && Object.keys(rec.validity).length ? rec.validity : null;
    /* THE SEAM REFUSAL, AT THE ONE INGEST BOUNDARY (see HRV_VALUE_FIELDS above). A positive count
       refuses; `0` is a MEASURED zero and keeps the numbers; `null` is a channel nobody examined and
       keeps them too, because the owner's 2026-11-05 ruling reads that state as UNKNOWN rather than
       as a seam. `seamsPlaced` is NOT consulted: an upstream that recorded a seam it could not place
       on its own axis still recorded a discontinuity inside this span, and a window that cannot say
       WHERE the seam falls cannot say the numbers avoid it. */
    const upSeams = upV && typeof upV.seams === 'number' && isFinite(upV.seams) ? upV.seams : null;
    const seamRefused = upSeams != null && upSeams >= 1;
    /* ∅ — ONE ROW, ONE POPULATION (Tern batch 54, B1). The rMSSD above is the whole-record figure
       when the envelope offers one. ECGDex publishes no whole-record pNN50: on an overnight record
       `hrv.time.pnn50` is the median of the 5-minute epochs (its own `windowNote`). The pair then
       gave `d_nn50` about one successive difference in five minutes beside an rMSSD of 42 ms, and
       `d_crs`, `d_pns_eff` and `d_otr` combined the two populations. So the pNN50 is taken only
       when it describes the rMSSD's population: the row uses the epoch rMSSD, or the upstream
       states a short record (`recording.longRecording === false`), where its display values ARE
       whole-record. An unstated length is not a short record. */
    const usesWholeRmssd = tm.wholeRecordRMSSD != null;
    /* WHICH KIND DO THE SDNN AND THE rMSSD OF THIS ROW HOLD (#24191 D1)? PulseDex publishes whole-record
       values in `hrv.time`. ECGDex publishes window medians there for a long record, and the whole-record
       values beside them. A record that says it is short has one window, so its values are whole-record.
       A row that takes one of each, or a long record of unknown length, does not state its kind. */
    const _wholeSd = tm.wholeRecordSDNN != null;
    const statKind =
      upNode === 'PulseDex' || rec.longRecording === false || (usesWholeRmssd && _wholeSd) ? 'whole-record' : rec.longRecording === true && !usesWholeRmssd && !_wholeSd ? 'window-median' : null;
    const upPnn50 = notNegativeOrNull(n(tm.pnn50));
    const pnn50Mixed = upPnn50 != null && usesWholeRmssd && rec.longRecording !== false;
    /* ∅ — THE ARTEFACT SHARE TRAVELS AS AN ANNOTATION (B2). `quality.analyzablePct` is the share of
       the record the upstream's artefact gate kept. Reduced coverage annotates (owner ruling
       2026-09-17), so no value moves: the row and the export carry the share, null when the
       upstream published none. A seam refusal keeps it, because it describes the record. */
    const upQ = env.quality && typeof env.quality === 'object' ? env.quality : null;
    const seed = {
      tMs,
      offsetMin: rec.offsetMin == null ? null : rec.offsetMin,
      _spanMin: spanMin,
      _spanReason: spanMin == null ? spanReason : null,
      _statKind: statKind,
      _upNode: upNode,
      _upValidity: upV,
      _upReason: upV ? null : 'upstream-emitted-no-validity',
      _hr: rateOrNull(n(tm.hr)), // §∅ — see rateOrNull: an upstream 0 bpm is absence, not a rate
      _meanRR: intervalOrNull(n(tm.meanRR)), // §∅ — see intervalOrNull: an upstream 0 ms is absence
      _sdnn: sdnn,
      _rmssd: rmssd,
      _mxdmn: notNegativeOrNull(n(tm.mxDMn)),
      _pnn50: pnn50Mixed ? null : upPnn50,
      _amo50: notNegativeOrNull(n(tm.amo50)),
      _mode: notNegativeOrNull(n(tm.mode)),
      _totalPow: notNegativeOrNull(n(fq.totalPower)),
      _hf: notNegativeOrNull(n(fq.hf)),
      _lf: notNegativeOrNull(n(fq.lf)),
      _vlf: notNegativeOrNull(n(fq.vlf)),
      // Welltory-app-only subjective scores have no ECG equivalent — they are ABSENT here, not zero (§B2).
      _stress: null,
      _energy: null,
      _focus: null,
      _sns: null,
      _psns: null,
      _coherence: null,
      /* The owner removed the readiness score of the nodes (2026-12-23). An old export still holds
         `personalization.ansReadinessScore`, on a scale that is not the vendor's, so no key of an
         envelope reaches `_hrv`. The reason states that the export held one. */
      _hrv: null,
      _scoreReason: /** @type {string | null} */ (n((env.personalization || {}).ansReadinessScore) == null ? null : HRV_SCORE_REASONS[0]),
      _cv: n(tm.cv),
      /* Beside the values, never inside them: `null` means the numbers stand. A row refused here
         carries the reason through storage (HRV_PROV_FIELDS) and onto the export, so a consumer
         reading a null never has to ask which absence it is. */
      _valueReason: /** @type {string | null} */ (null),
      _pnn50Reason: /** @type {string | null} */ (pnn50Mixed ? HRV_PNN50_REASONS[0] : null),
      _analyzablePct: upQ ? n(upQ.analyzablePct) : null,
      // HI-2: a count is a whole number from 0 up; anything else is an unstated count.
      _beats: typeof rec.beats === 'number' && isFinite(rec.beats) && rec.beats >= 0 && Math.floor(rec.beats) === rec.beats ? rec.beats : null
    };
    const fewBeats = seed._beats != null && seed._beats < HRV_MIN_BEATS;
    /* THE UPSTREAM'S NAMED REFUSAL. ECGDex names it on `hrv.absentReason`. PulseDex names it on
       `hrv.frequency.reason`, the one reason its time and frequency families share. That second key
       counts only when the time-domain rMSSD is absent, so a reason never nulls a published value. */
    const upAbsent = typeof hrv.absentReason === 'string' && hrv.absentReason ? hrv.absentReason : rmssd == null && typeof fq.reason === 'string' && fq.reason ? fq.reason : null;
    if (seamRefused) {
      HRV_VALUE_FIELDS.forEach(function (k) {
        seed[k] = null;
      });
      seed._valueReason = 'clock-seam';
      // The seam answers for every null on the row, the pNN50 included: one reason per absence.
      seed._pnn50Reason = null;
    } else if (fewBeats || upAbsent === 'too-few-beats') {
      /* ∅ HI-2 (Tern batch 184 F1): FEWER INTERVALS THAN THE PRODUCER'S OWN FLOOR. The whole-record
         rMSSD of a 12-beat night reached the row as a validated figure. The row now refuses under its
         own name, and the count stays beside the nulls. */
      HRV_VALUE_FIELDS.forEach(function (k) {
        seed[k] = null;
      });
      seed._valueReason = 'too-few-beats';
      seed._pnn50Reason = null;
    } else if (upAbsent) {
      /* ∅ HI-1 (Tern batch 173 F2): THE UPSTREAM NAMED WHY ITS STATISTICS ARE ABSENT. Keep that name
         beside the nulls, under the closed vocabulary. A term this node does not know refuses as
         `upstream-refused`, never as one of the two facts it can state. */
      HRV_VALUE_FIELDS.forEach(function (k) {
        seed[k] = null;
      });
      seed._valueReason = HRV_UPSTREAM_KEPT_REASONS.indexOf(upAbsent) >= 0 ? upAbsent : 'upstream-refused';
      seed._pnn50Reason = null;
    }
    /* ∅ — AN ENVELOPE WITH NO HRV IS NOT A MEASUREMENT (Tern #24406, item 1). An OxyDex night has a start
       and a length but no `hrv` block. It became an all-night row of nulls with no reason, and the page
       counted it. A block that names why its numbers are absent keeps its row and that reason. */
    const named = seed._valueReason != null || seed._pnn50Reason != null;
    if (!env.hrv || (!named && HRV_VALUE_FIELDS.every((k) => seed[k] == null))) return null;
    return seed;
  }
  function ingestGangliorJSON(text, opts) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      _ui.setStatus('⚠ Could not read that file as CSV or JSON.');
      return;
    }
    let envs = [];
    if (Array.isArray(data))
      envs = data; // bare array of envelopes
    else if (data && Array.isArray(data.recordings))
      envs = data.recordings; // multiRecording payload
    else if (data && (data.recording || data.hrv)) envs = [data]; // single envelope
    /* ∅ HS-2 (Tern batch 155 D2): an envelope that `_envToSeed` refuses leaves with a COUNT, in the
       shape the summary reader publishes. `.filter(Boolean)` dropped it silently, and the export
       then published `rowsDropped: null`. An envelope with no plausible start stamp counts under
       `stamp`; a member that is not an object, or one with no HRV value, counts in `total` only. */
    const _dropped = { total: 0, short: 0, stamp: 0, fields: 0 };
    const seeds = [];
    let noHrv = 0;
    envs.forEach((e) => {
      const sd = _envToSeed(e);
      if (sd) {
        seeds.push(sd);
        return;
      }
      _dropped.total++;
      if (!e || typeof e !== 'object') return;
      if (_envStartMs(e) == null) _dropped.stamp++;
      else noHrv++;
    });
    if (!seeds.length && noHrv) {
      _ui.setStatus('⚠ No measurement added. ' + noHrv + ' recording' + (noHrv === 1 ? ' holds' : 's hold') + ' no HRV values.');
      return;
    }
    if (!seeds.length) {
      _ui.setStatus('⚠ No ECGDex/Ganglior HRV recordings found in that JSON (need recording.startEpochMs + hrv.time).');
      return;
    }
    const rows = seeds.map(_rowFromSeed).filter((r) => isFinite(r._tMs));
    /** @type {any} */ (rows).rowsDropped = _dropped;
    commitRows(rows, Object.assign({}, opts, { noHrv: noHrv }));
  }

  /* computeDerived(rowsArg?) — derives every d_* column IN PLACE on `rowsArg`, defaulting to the module's
   allRows (so every existing caller is byte-unchanged). The optional argument makes the derivation a PURE,
   headless surface the test runners can drive on a synthetic row without touching app state — exposed as
   HRVDex.derive() below, which is how the §3/§4 presence-gate regression legs reach these columns.
   ⚠ "EVERY column" and "PURE" are load-bearing and were once false: the day-to-day and rolling-window
   passes iterated `allRows` outright, so ten columns were left UNDEFINED on caller-supplied rows and the
   windows were computed over app state. All three passes now read `_rows`. If you add a pass, use
   `_rows` — a pass that reaches for `allRows` re-opens exactly that hole. */
  function computeDerived(rowsArg) {
    // Cache profile ONCE before the loop — avoids 4× DOM reads per row.
    // getProfile() lives in hrvdex-profile.js (a UI module). Guard it so the derivation runs HEADLESS:
    // with no profile the profile-dependent columns (d_bap, d_vo2_*) fall to NaN — which is the honest
    // answer when age/sex/BP were never supplied — instead of throwing and taking the whole row with them.
    const _p = _ui.getProfile();
    /* ∅ — WHICH BAEVSKY TERMS THE WEARER ACTUALLY GAVE US. Five of the seven terms come from the
       profile, and `getProfile()` answers a population default for every one the wearer left empty.
       So `d_bap` below published a seven-term adaptation potential over age 42, SBP 120, DBP 80,
       weight 89.8 kg and height 176.5 cm as a finding about a wearer who entered no blood pressure
       and no body measurement, and the number was plausible and carried no marker. Residue row
       2026-11-28-hrvdex-baevsky-ap-from-population-defaults. The flags report the ORIGIN of each
       input (`hrvdex-profile.js` `_entered`), and one substituted term refuses the whole value, the
       same rule `dex-profile.js` `basisOf` applies to every derived body number. The names travel
       in the reason, so a reader learns WHICH term is absent and not merely that something is. */
    const _bapPop = ['age', 'sbp', 'dbp', 'weight', 'height'].filter((f) => _p[f + 'Known'] !== true);
    /* ∅ — THE SAME SUBSTITUTED AGE REACHES THE VO2 FAMILY, and the Baevsky census could not see
       it. `d_bap` refuses an unentered age above, while `d_vo2_base` read the same `_p.age` through
       Tanaka and published 15.3 x 178.6/62 = 44.07 ml/kg/min for a wearer who entered no age at
       all — then `d_vo2_hrv`, the 7-day mean, the GT delta, the fitness category and three charts
       carried that number on. `hrvdex-profile.js` already refuses the panel's own VO2 rows on
       `_dv.age`, and its inference road already withholds a VO2 prefill that rests on the default
       age (`_vo2RestsOnDefaultAge`). The per-night column had no such test, so one app answered the
       same question two ways. The refusal is the node's own established answer for a SUBSTITUTED
       input, and 2026-09-17 agrees: a substituted term is not reduced coverage, it is a different
       quantity. The reason names the term, as the Baevsky one does. */
    const _vo2AgeSub = _p.ageKnown !== true;
    const _rows = rowsArg || allRows;
    _rows.forEach((r, i, arr) => {
      // SIGNAL-ADAPTER-FOLLOWUPS-V §1: ONE predicate for "the Welltory black-box subjective
      // inputs are actually present (>0)". On a real summary file the six move as a group
      // (all present); on a raw / ECGDex-ingest recording they are all null together. Every
      // composite FED by a subjective score must gate on this so a raw recording renders —
      // (NaN), never a fabricated 0 (§8 #2 "a guess in the clothes of a number"). The already-
      // gated composites below (d_ans_load/d_incoherent_stress/d_abs/d_efc/d_crs/d_welfare) use
      // equivalent per-metric subsets — value-identical to _hasSubj since the six are all-or-none.
      const _hasSubj = r._stress > 0 && r._energy > 0 && r._focus > 0 && r._coherence > 0 && r._sns > 0 && r._psns > 0;
      // Time-domain
      /* Both operands go through the unit guard that the other readers of `_meanRR` use (#18898): a
         `Mean RR` in seconds gave a CV of 5682 %. An SDNN of 0 is absent here, as in
         `_hasSdnn`, so it gives no CV. */
      const _cvU = typeof DexUnits !== 'undefined' && DexUnits ? DexUnits : null;
      const _cvRRq = _cvU && _cvU.asSecondsRR ? _cvU.asSecondsRR(r._meanRR) : { valueS: r._meanRR / 1000, assumedMs: true };
      const _cvSdQ = _cvU && _cvU.asSecondsDispersion ? _cvU.asSecondsDispersion(r._sdnn) : { valueS: r._sdnn / 1000, assumedMs: true };
      const _hasCv = r._sdnn > 0 && r._meanRR > 0 && _cvRRq.valueS > 0;
      /* An SDNN that reads as seconds beside a mean RR in ms can be in either unit, and the two CV are
         1000 times apart. Such a row has no CV, and this field lets the page give the reason. */
      r._cvUnitDoubt = _hasCv && _cvRRq.assumedMs && !_cvSdQ.assumedMs;
      r.d_cv_calc = _hasCv && !r._cvUnitDoubt ? (_cvSdQ.valueS / _cvRRq.valueS) * 100 : NaN;
      r._dispersionReason = _dispersionReason(r);
      r.d_rmssd_sdnn = _hasRmssd(r) && _hasSdnn(r) ? r._rmssd / r._sdnn : NaN;
      r.d_se_div = _hasSubj ? Math.abs(r._stress - r._energy) : NaN;
      r.d_lnrmssd = r._rmssd > 0 ? Math.log(r._rmssd) : NaN;
      // Baevsky SI — Mode/MxDMn guarded to SECONDS via the SAME DexUnits.guardBaevsky /
      // RR_MS_THRESHOLD the welltory-summary adapter uses (single-source; do NOT fork the
      // threshold). A ms-unit vendor export silently mis-scaled d_si by up to 10⁶× here before
      // (divides by BOTH Mode·MxDMn) — SIGNAL-ADAPTER-AND-FRONTIER §6/§8 #1, -III §1. Falls back
      // to the original unguarded math ONLY if quantity.js isn't loaded (DexUnits is canonical).
      var _baev = typeof DexUnits !== 'undefined' && DexUnits && DexUnits.guardBaevsky ? DexUnits.guardBaevsky(r._mode, r._mxdmn, r._meanRR) : null;
      if (_baev) {
        var _si = r._amo50 && _baev.modeS && _baev.mxdmnS ? DexUnits.baevskySI(r._amo50, _baev.modeS, _baev.mxdmnS) : null;
        r.d_si = _si == null ? NaN : _si;
        r.d_si_ms = _baev.assumedMs; // ms-scale Mode/MxDMn detected → normalized to s
        /* SPN-1 — WHICH operand carried the ms scale. `d_si_ms` is an OR over two independent guards,
           so a file that sends Mode in ms and MxDMn in seconds set one flag and the render named both.
           The two flags carry a `_` prefix because they EXPLAIN `d_si_ms` rather than publishing a
           column: the derived-column contract stays at 73, and it stays the same 73 on every night.
           Each flag is written ONLY when its own guard converted, so a seconds-unit night keeps its
           export bytes byte-identical. */
        if (_baev.modeAssumedMs) r._siMsMode = true;
        if (_baev.mxdmnAssumedMs) r._siMsMxdmn = true;
        // A refusal names itself; written only when it fires, so every other night keeps its bytes.
        // With no Mode there is no index to refuse: the MxDMn ratio is what goes.
        if (_baev.refused && r._mode != null) r._siRefused = _baev.refused;
        else if (_baev.refused) r._ratioRefused = _baev.refused;
        if (_baev.settledBy) r._mxdmnSettledBy = _baev.settledBy; // which interval gave MxDMn its unit
        // Flag only a value that exists: an absent Mode or MxDMn is an absence, not an implausible reading (HR-3 F2).
        r.d_si_flagged = _baev.flagged && r._mode != null && r._mxdmn != null;
        r._baevskyS = { modeS: _baev.modeS, mxdmnS: _baev.mxdmnS }; // seconds-normalized, reused by d_mxdmn_meanrr
      } else {
        r.d_si = r._amo50 && r._mode && r._mxdmn ? r._amo50 / (2 * r._mode * r._mxdmn) : NaN;
        r.d_si_ms = false;
        r.d_si_flagged = false;
        r._baevskyS = null;
      }
      // MxDMn/MeanRR MUST divide the guard-normalized
      // (seconds) MxDMn by meanRR in seconds. Reading raw _mxdmn (SECONDS in a Welltory export) against raw
      // _meanRR (ms) made this ratio 1000× LOW — the un-guarded sibling of the very mixed-unit trap
      // DexUnits.guardBaevsky exists for (DEEP-AUDIT-2026-07-11 §4). Do not re-fork.
      // The raw fallback is for a realm with no guard only: a guard that refused the MxDMn unit leaves it absent.
      var _mxdmnS0 = r._baevskyS ? r._baevskyS.mxdmnS : r._mxdmn;
      // MeanRR routed through the SAME DexUnits.asSecondsRR detector the guard uses for Mode/MxDMn — so a
      // vendor exporting MeanRR in SECONDS no longer mis-scales this ratio by ~10³× via
      // the old hard /1000. The adaptive detector leaves a real-ms MeanRR at ms→s (the mixed-convention
      // ingest path stays correct) and normalizes a real-seconds MeanRR — one detector, both operands
      // unit-safe. Falls back to the hard /1000 ONLY if quantity.js isn't loaded (DexUnits is canonical).
      var _meanRRs0 = typeof DexUnits !== 'undefined' && DexUnits && DexUnits.asSecondsRR ? DexUnits.asSecondsRR(r._meanRR).valueS : r._meanRR / 1000;
      r.d_mxdmn_meanrr = _meanRRs0 > 0 && _mxdmnS0 != null ? _mxdmnS0 / _meanRRs0 : NaN;

      /* ── Frequency-domain — PRESENCE-gated (DEEP-AUDIT-2026-07-11 §3) ────────────────────────────────
       `x || 0.001` treats an ABSENT band as 0 and then substitutes a 1000×-too-small epsilon. ECGDex and
       PpgDex export lf/hf but NO totalPower/vlf, so on that (documented) ingest path the denominator
       collapsed to the epsilon and HF n.u. surfaced as 125,000,000 % — a quantity that is 0–100 BY
       DEFINITION — and went NEGATIVE when only vlf was present. An absent band must read (NaN), never a
       fabricated number. This is the spectral sibling of the _hasSubj gate above; same rule, same reason:
       gate on inputs being PRESENT, not on them being non-zero. */
      const _hasLfHf = r._lf > 0 && r._hf > 0;
      /* A VLF OF 0 IS NO BAND EITHER (Tern #24406, item 4), the rule that HQ-1 below sets for HF and LF.
         A 0 made n.u. a share of the whole total, and it published a VLF share of 0 %. */
      const _hasNu = r._totalPow > 0 && r._vlf > 0 && r._totalPow > r._vlf;
      const _hasBands = r._hf > 0 && r._lf > 0 && r._vlf > 0;
      r.d_lfhf = _hasLfHf ? r._lf / r._hf : NaN;
      /* HQ-1 (Tern batch 203, 252 F1) — A BAND POWER OF 0 IS NO READING. `_all` accepts a literal 0,
         so a vendor `HF` cell of 0 published an HF n.u. of 0 % and a row whose `d_lfhf` refused the
         same cell. A spectral band of a real recording holds power, so both shares ask the question
         `_hasLfHf` asks: is the band above zero. */
      r.d_hfnu = _hasNu && r._hf > 0 ? (r._hf / (r._totalPow - r._vlf)) * 100 : NaN;
      r.d_lfnu = _hasNu && r._lf > 0 ? (r._lf / (r._totalPow - r._vlf)) * 100 : NaN;
      r.d_vlf_pct = r._totalPow > 0 && r._vlf > 0 ? (r._vlf / r._totalPow) * 100 : NaN;
      /* A SHARE ABOVE 100 % IS NO SHARE (Tern #24406, item 5). One band is then larger than the total that
         holds it, so the four cells do not belong together and no share of the row is safe. All three
         refuse, and the field gives the page the reason. The margin is for float division only. The SUM
         of the bands has no limit here, because no source states how the vendor makes its total. */
      r._shareWhy = [r.d_hfnu, r.d_lfnu, r.d_vlf_pct].some((v) => v > 100 + 1e-9) ? 'band-above-total' : null;
      if (r._shareWhy) r.d_hfnu = r.d_lfnu = r.d_vlf_pct = NaN;
      r.d_svi = _hasLfHf ? Math.log(r._lf) - Math.log(r._hf) : NaN;
      // spectral entropy over normalized [hf,lf,vlf] — needs all THREE bands; the old `||0.0001` floor
      // fabricated a VLF share for an export that never carried one.
      if (_hasBands) {
        // Normalize to HF+LF+VLF (not TotalPow which may include DC) for correct entropy
        const bandSum = r._hf + r._lf + r._vlf;
        const bands = [r._hf, r._lf, r._vlf].map((v) => v / bandSum);
        r.d_spectral_ent = -bands.reduce((s, p) => s + p * Math.log(p), 0) / Math.log(3);
      } else r.d_spectral_ent = NaN;
      r.d_lfhf_totpow = r._totalPow > 0 && _hasLfHf ? (r._lf + r._hf) / r._totalPow : NaN;
      // Composite
      // The four vendor scores feed this composite. An absent score is null, so it gives NaN here. The
      // test `> 0` also refuses a real 0 of the vendor. Nobody knows if the vendor writes one, so the
      // test stays (Tern #25508).
      r.d_ans_load = r._sns > 0 && r._stress > 0 && r._psns > 0 && r._energy > 0 ? (r._sns * r._stress) / (r._psns * r._energy + 1) : NaN;
      r.d_coh_energy = _hasSubj ? (r._coherence * r._energy) / 100 : NaN;
      r.d_pti = _hasSubj && _hasRmssd(r) ? (r._psns * r._rmssd) / 100 : NaN;
      r.d_incoherent_stress = r._coherence > 0 && _all(r._stress) ? r._stress * (100 / r._coherence) : NaN;
      r.d_vei = r._hr > 0 && _hasRmssd(r) ? r._rmssd / r._hr : NaN;
      // §3: the old guard `(hf + psns*10 + 0.001)` is ALWAYS truthy (the +0.001 sees to that), so with the
      // spectrum absent this evaluated to a real-looking 0. Gate on the spectral inputs being present.
      r.d_sdi = _hasLfHf && _all(r._sns, r._psns) ? (r._lf + r._sns * 10) / (r._hf + r._psns * 10) : NaN;
      // ── Poincaré SD1 / SD2 ──
      r.d_sd1 = _hasRmssd(r) ? r._rmssd / Math.sqrt(2) : NaN;
      /* Brennan 2001 (10.1109/10.959330): SD2² = 2·SDNN² − SD1². ∅ No RR series gives a negative
         value here, so a pair that does is inconsistent input, and `Math.max(0, …)` published a
         measured SD2 of 0 for it. `Math.sqrt` of a negative is NaN, which is this node's absence. */
      const sd2sq = _hasSdnn(r) ? 2 * r._sdnn * r._sdnn - r.d_sd1 * r.d_sd1 : NaN;
      r.d_sd2 = Math.sqrt(sd2sq);
      r.d_sd1_sd2 = r.d_sd2 > 0 ? r.d_sd1 / r.d_sd2 : NaN;

      // ── Toichi CVI / CSI ──
      // MeanRR through the SAME asSecondsRR detector as Mode above (was a hard /1000 → ~10³× mis-scale
      // on a MeanRR-in-seconds vendor export; latent while both real ingest paths carried MeanRR in ms).
      const _mrrQ = typeof DexUnits !== 'undefined' && DexUnits && DexUnits.asSecondsRR ? DexUnits.asSecondsRR(r._meanRR) : null;
      const meanRR_s = _mrrQ ? _mrrQ.valueS : r._meanRR / 1000;
      /* Toichi 1997, from the Poincaré ellipse: L = 4 × SD2 and T = 4 × SD1. CVI = log10(L × T) with the
         axes in ms, and CSI = L / T. Until 2026-12-22 the two columns held log10(rMSSD × MeanRR) and
         MxDMn / MeanRR under these names. Two rows with one ellipse and two heart rates then read two
         different values, and the long axis moved neither (board #19172). The MxDMn / MeanRR ratio keeps
         its own column, `d_mxdmn_meanrr`.
         UNITS: CSI is a ratio, so it has none. CVI is a log of a product, so a file in seconds would read
         6 lower. rMSSD and SDNN each go through the dispersion guard, and a row whose two operands arrive
         in different units has no ellipse, so both columns are absent. An absent or zero axis gives an
         absent index. The guard verdict travels beside each value.
         THE MEAN RR OF THE ROW IS THE WITNESS. Two dispersions under 0.5 read as seconds, but a mean RR
         in ms contradicts that: 0.3 ms and 0.3 s are both possible, and the two CVI are 6 apart. So such
         a row has no CVI, and the flag says so. The CSI is the same in each unit, so it stays. */
      const _dispQ = (v) => (typeof DexUnits !== 'undefined' && DexUnits && DexUnits.asSecondsDispersion ? DexUnits.asSecondsDispersion(v) : { valueS: v / 1000, assumedMs: true, flagged: false });
      const _rmsQ = _dispQ(r._rmssd);
      const _sdnQ = _dispQ(r._sdnn);
      const _ellipse = r.d_sd1 > 0 && r.d_sd2 > 0 && !!_rmsQ && !!_sdnQ && _rmsQ.assumedMs === _sdnQ.assumedMs;
      const _toMs = _ellipse && !_rmsQ.assumedMs ? 1000 : 1;
      const _unitDoubt = _ellipse && !_rmsQ.assumedMs && !!_mrrQ && _mrrQ.assumedMs;
      r.d_cvi = _ellipse && !_unitDoubt ? Math.log10(16 * r.d_sd1 * _toMs * (r.d_sd2 * _toMs)) : NaN;
      r.d_csi = _ellipse ? r.d_sd2 / r.d_sd1 : NaN;
      // One verdict for the pair: the CVI and the CSI read the same two operands.
      r.d_cvi_flagged = !!((_rmsQ && _rmsQ.flagged) || (_sdnQ && _sdnQ.flagged) || _unitDoubt);

      // ── Autonomic Balance Score ──
      r.d_abs = _all(r._sns, r._psns) && r._sns + r._psns > 0 ? (r._psns - r._sns) / (r._psns + r._sns) : NaN;

      // ── Stress-Focus Dissociation ──
      r.d_sfd = _hasSubj ? r._stress - r._focus : NaN;

      // ── Focus Efficiency ──
      r.d_focus_eff = _hasSubj ? r._focus / (r._sns + 1) : NaN;

      // ── EFC Readiness Index ── (black-box composite — NaN unless its subjective inputs were
      //    actually measured (>0); a raw recording seeds Energy/Focus/Coherence=0 → fake EFC=0. §8 #2)
      r.d_efc = r._energy > 0 && r._focus > 0 && r._coherence > 0 ? (r._energy * 0.4 + r._focus * 0.3 + r._coherence * 0.3) / 100 : NaN;

      // ── Cardiac Resilience Score ──
      r.d_crs = r._stress > 0 && _hasRmssd(r) && _all(r._coherence, r._pnn50) ? (r._coherence * r._rmssd * r._pnn50) / (r._stress * 1000 + 0.001) : NaN;

      // ── RSA Power Proxy ── (§3: an absent HF divided into a real meanRR yielded a confident 0)
      r.d_rsa = meanRR_s > 0 && r._hf > 0 ? r._hf / (meanRR_s * meanRR_s) : NaN;

      // ── Spectral Asymmetry Index ── (§3: with only ONE band present this returned ±1, a fabricated extreme)
      r.d_sai = _hasLfHf ? (r._lf - r._hf) / (r._lf + r._hf) : NaN;

      // ── VLF/HF ratio ── (§3: an absent VLF over a real HF yielded a confident 0)
      r.d_vlf_hf = r._hf > 0 && r._vlf > 0 ? r._vlf / r._hf : NaN;

      // ── HRV Power Law Slope (3-band log-log) ──
      if (r._vlf > 0 && r._lf > 0 && r._hf > 0) {
        // Use geometric center frequencies of each band (not boundaries)
        // VLF: 0.003–0.04 Hz center ≈ 0.011; LF: 0.04–0.15 Hz center ≈ 0.075; HF: 0.15–0.4 Hz center ≈ 0.245
        const lf_arr = [Math.log10(0.011), Math.log10(0.075), Math.log10(0.245)];
        const lp_arr = [Math.log10(r._vlf), Math.log10(r._lf), Math.log10(r._hf)];
        const mxf = (lf_arr[0] + lf_arr[1] + lf_arr[2]) / 3,
          mxp = (lp_arr[0] + lp_arr[1] + lp_arr[2]) / 3;
        const num_s = lf_arr.reduce((s, v, i) => s + (v - mxf) * (lp_arr[i] - mxp), 0);
        const den_s = lf_arr.reduce((s, v) => s + (v - mxf) * (v - mxf), 0);
        r.d_plaw = den_s > 0 ? num_s / den_s : NaN;
      } else r.d_plaw = NaN;

      // Autonomic (ANS) Age Estimate REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴):
      // a population age-regression dressed as a personal "autonomic age" — indefensible
      // single-number framing, no validation. d_auto_age and its two trend charts are gone.

      // ── DFA α1 Proxy (SD1/SD2 based) ──
      r.d_dfa_proxy = !isNaN(r.d_sd1_sd2) ? 1 - r.d_sd1_sd2 * 0.5 : NaN;

      // ── PNS Efficiency Index ──
      // PNS Efficiency: NaN when pNN50 < 1% — low pNN50 collapses denominator toward ε,
      // producing paradoxically HIGH values on worst stress days (confirmed: 8 days in dataset).
      r.d_pns_eff = _hasRmssd(r) && _hasSdnn(r) && _all(r._pnn50) && r._pnn50 >= 1 ? r._rmssd / (r._sdnn * (r._pnn50 / 100)) : NaN; // Finding 4: gate the row's OWN rMSSD too — a null numerator coerces `null / positive === 0`, surfacing a fabricated green 0.00 for a metric never recorded (mirror d_otr's _all(...))

      // ── Overtraining Risk Index ──
      r.d_otr = r._psns > 0 && _all(r._sns, r._pnn50) && r._pnn50 >= 0 ? Math.min(500, (r._sns / (r._psns + 0.001)) * (100 / (r._pnn50 + 0.01))) : NaN;
      r.d_otr_sat = !isNaN(r.d_otr) && r.d_otr >= 499 ? true : false; // saturated flag

      // ── Circadian-Adjusted rMSSD ──
      // The ±8 %/−5 % factors normalise a ~5-min POINT SAMPLE for the hour it was taken. An
      // ALL-NIGHT row already integrates across that curve, and its start hour is an artefact of
      // when recording began — so it is passed through UNADJUSTED (factor 1.0) rather than graded
      // as an "evening" reading. Applying the point-sample factor here is what put one 01:06 night
      // 12.7 % away from 27 otherwise-identical evening-start nights. See _hrvIsAllNight.
      // API sweep F215 — a point sample with no stamp has no hour. A default of 08:00 graded it as a
      // morning reading; the factor is then absent, and the adjusted value with it.
      const mHour = r._date instanceof Date ? r._date.getUTCHours() : null;
      const circAdj = _hrvIsAllNight(r) ? 1.0 : mHour == null ? null : mHour < 10 ? 1.08 : mHour > 16 ? 0.95 : 1.0;
      r.d_rmssd_circ = circAdj != null && _hasRmssd(r) ? r._rmssd / circAdj : NaN;
      r.d_all_night = _hrvIsAllNight(r); // consumers (view filter, band gating) read THIS, not the hour

      // ── NN50 estimate ──
      // §2.1 — this hard `/1000` is the exact idiom the guard replaced 76 lines earlier in the same
      // function; on a MeanRR-in-seconds row it made the NN50 estimate 60 → 59 999. Reuse the guarded
      // value rather than re-deriving it (a second derivation is a second place to diverge).
      const beats5min = meanRR_s > 0 ? 300 / meanRR_s : NaN;
      r.d_nn50 = !isNaN(beats5min) && _all(r._pnn50) ? (r._pnn50 / 100) * beats5min : NaN;

      // ── VO2max Estimates ──────────────────────────────────────────
      const p_prof = _p;
      const AGE = _p.age;
      const _tanakaR = 208 - 0.7 * AGE;
      const _hrRestR = p_prof.hrrest_manual > 0 ? p_prof.hrrest_manual : r._hr;
      const hrmax_tanaka = p_prof.hrmax_manual > 0 && p_prof.hrmax_manual >= 140 && p_prof.hrmax_manual > _hrRestR + 45 ? p_prof.hrmax_manual : _tanakaR;
      /* §∅ — a NULL elevation is unmeasured, and an unmeasured altitude cannot correct anything: the
         factor is 1 (no adjustment), which is what <= 1500 m also yields, so no shipped number moves —
         but the two are now different states in the code rather than one coerced zero. */
      const _altFR = p_prof.elev == null || !isFinite(p_prof.elev) ? 1 : p_prof.elev <= 1500 ? 1 : Math.max(0.55, 1 - ((p_prof.elev - 1500) / 300) * 0.01);
      // Method 1: Uth-Sørensen (2004) — resting HR ratio, altitude-corrected
      /* ∅ WHY d_vo2_base IS ABSENT, when it is: no resting heart rate, or a Tanaka HRmax over a
         profile age we substituted. An ACCEPTED manual HRmax replaces Tanaka, and age then enters
         this estimate nowhere — so the test is on the HRmax that was USED and never on the profile
         alone. That is the same distinction `_vo2RestsOnDefaultAge` draws in `hrvdex-profile.js`,
         read per row here because the plausibility gate reads this row's own heart rate. */
      r._vo2Reason = !(r._hr > 0) ? 'no-hr' : _vo2AgeSub && hrmax_tanaka === _tanakaR ? 'profile-population-default:age' : null;
      r.d_vo2_base = r._vo2Reason ? NaN : 15.3 * (hrmax_tanaka / r._hr) * _altFR;
      // Method 2: HRV-adjusted — rMSSD modulation ±8% band
      const ln_rmssd_ref = 3.7;
      /* §∅ — AN ABSENT rMSSD CANNOT CARRY AN HRV MODULATION, AND 1 IS NOT "NO MODULATION" HERE.
         This factor is 1 exactly when `ln(rmssd) === ln_rmssd_ref`, i.e. at rMSSD = e^3.7 ≈ 40.45 ms,
         so the old `: 1` published `d_vo2_hrv` as the BASE estimate — a number byte-identical to a
         MEASURED 40.45 ms. It graded a fitness category, entered the 7-day mean and charted under the
         label "ml/kg/min HRV-adj", which asserts that a modulation was measured and came out neutral.
         `_rmssd` is null on ordinary paths (`numOrNull` stores a blank Welltory cell as null, `n()`
         stores a missing `hrv.time.rmssd` as null), so the refusal has to travel: NaN through the
         product, which `d_vo2_cat` already reads as absent and the roll7 filter already skips. The
         HR-only base estimate `d_vo2_base` still ships — it never needed an rMSSD. */
      const rmssd_adj = r._rmssd > 0 ? 1 + 0.08 * (Math.log(r._rmssd) - ln_rmssd_ref) : NaN;
      r.d_vo2_hrv = !isNaN(r.d_vo2_base) ? r.d_vo2_base * rmssd_adj : NaN;
      // 7-day rolling VO2max mean
      // v2.9 date-keyed, SPAN-BOUNDED since the row cited in `_dayWindow`
      /* L2 (Tern batch 119) — the one `_dayWindow` caller with no `carries` test. The window keeps
         the LATEST row of each day, so a blank later session on a day hid that day's measured VO2.
         `_hasVo2` makes the window keep the row that carries a reading, as every sibling does, and
         `d_vo2_roll7_n` publishes the count of readings behind the mean (null when none). */
      const _vo2win7 = _dayWindow(arr, i, 7, _hasVo2);
      const vo2_win = _vo2win7.map((x) => x.d_vo2_hrv).filter((v) => !isNaN(v) && v > 0);
      r.d_vo2_roll7 = vo2_win.length >= 3 ? vo2_win.reduce((a, b) => a + b, 0) / vo2_win.length : NaN;
      r.d_vo2_roll7_n = vo2_win.length ? vo2_win.length : null;
      // VO2max fitness category, from the age and sex band table in `calcVo2Cat` (hrvdex-profile.js).
      /* ∅ — the ACSM band is SELECTED BY age, so this column refuses a substituted age on every
         road, including the one where an entered HRmax keeps `d_vo2_base` publishable. It needs no
         reason field of its own: the column is a string whose absent form is null, and the
         VO2 reason beside it names the term. The band is also selected by sex, and an unset sex
         resolves to 'M', so the column refuses that too (board #23031, item 6). */
      r.d_vo2_cat = isNaN(r.d_vo2_hrv) || _vo2AgeSub || _p.sexKnown !== true ? null : _ui.calcVo2Cat(r.d_vo2_hrv, _p.age, _p.sex);
      // Delta from user-entered VO2max ground truth
      r.d_vo2_delta = !isNaN(r.d_vo2_hrv) && _p.vo2gt > 0 ? r.d_vo2_hrv - _p.vo2gt : NaN; // NaN when no GT entered

      // ── BP Autonomic Load Index REMOVED 2026-06-21 (external-review WP-A) ──
      // Cuffless SBP/DBP from HRV is indefensible; the charts, the correlation-explorer
      // entry, and this heuristic regression (d_sbp_est/d_dbp_est/d_bp_risk/d_delta_sbp/
      // d_sbp_roll7/d_bp_comp_*) were all removed. d_bap (Baevsky AP) below uses the
      // user-entered profile SBP/DBP, not an estimate, so it stays.

      // Clinical
      // Full Baevsky AP: 0.011×HR + 0.014×SBP + 0.008×DBP + 0.014×age + 0.009×weight - 0.009×height - 0.27
      // Formula and classes as printed in Konstantinova 2019, Yakut Medical Journal (1):24-27, doi:10.25789/YMJ.2019.65.07.
      // ∅ WHY d_bap IS ABSENT, when it is: no resting heart rate, or a profile term we substituted.
      r._bapReason = !(r._hr > 0) ? 'no-hr' : _bapPop.length ? 'profile-population-default:' + _bapPop.join('+') : null; // §∅ — `_all(0)` is true; a rate is not
      // Full Baevsky AP, all 7 terms, and only over inputs the wearer entered or we detected
      r.d_bap = r._bapReason ? NaN : 0.011 * r._hr + 0.014 * _p.sbp + 0.008 * _p.dbp + 0.014 * AGE + 0.009 * _p.weight - 0.009 * _p.height - 0.27;
      r.d_ortho = r._sdnn > 0 && r._hr > 0 ? r._hr * (1 / r._sdnn) : NaN; // §∅ — the same rate guard its three siblings use
      r.d_hile = _hasSubj ? (r._stress > 60 && r._energy < 40 ? 1 : 0) : NaN;

      // ── NEW v2.5 METRICS ──────────────────────────────────────────

      // Cardiac Autonomic Index: geometric mean of Poincaré axes (ms)
      // Captures combined short+long-term variability in a single value
      r.d_cai = !isNaN(r.d_sd1) && !isNaN(r.d_sd2) && r.d_sd1 > 0 && r.d_sd2 > 0 ? Math.sqrt(r.d_sd1 * r.d_sd2) : NaN;

      // Welfare Index: (Energy × Coherence) / (Stress + 1)
      // High = high energy AND coherence with low stress burden
      // Black-box composite — require the DRIVING subjective inputs PRESENT (>0), not just != null:
      // a raw recording seeds Energy/Coherence/Stress=0, and 0 != null produced a fake welfare=0
      // (SIGNAL-ADAPTER §8 #2 — "a guess in the clothes of a measurement").
      r.d_welfare = r._energy > 0 && r._coherence > 0 && _all(r._stress) ? (r._energy * r._coherence) / (r._stress + 1) : NaN;

      // Autonomic Reactivity: day-to-day rMSSD % change (filled in rolling pass)
      // Filled later after full-array pass (needs prev row)
    });

    // Day-to-day rMSSD % change (autonomic reactivity)
    // Only compute when gap is EXACTLY 1 calendar day:
    //   gap=0  → same-day intraday sessions (not day-to-day reactivity)
    //   gap>1  → multi-day gap (missing measurements)
    //   gap=1  → genuine consecutive day comparison ✓
    /* `_rows`, NOT `allRows` — this pass and the rolling-window pass below ignored the argument, so
       the header's promise above ("derives EVERY d_* column IN PLACE on rowsArg", "a PURE headless
       surface") held only for the first pass. `HRVDex.derive(rows)` returned d_rmssd_delta_pct,
       d_ari, d_rmssd_rolling_ln, d_stress_mean7, d_rmssd_cv7, d_sdnn_z, d_stress_ac, d_pnn50_slope,
       d_hrv_momentum and d_recovery_debt as UNDEFINED — a third state beside the NaN this file uses
       everywhere else for "absent", and one that renders blank rather than absent. Worse, with a
       populated `allRows` it derived the windows over APP STATE and wrote them onto rows the caller
       never passed.
       The no-argument call is unchanged BY CONSTRUCTION: `_rows` IS `allRows` there. Found
       2026-08-13 by a 14-day-window gate whose columns came back undefined. */
    _rows.forEach((r, i, arr) => {
      if (i === 0) {
        r.d_rmssd_delta_pct = NaN;
        return;
      }
      /* THE DAY BEFORE, NOT THE ROW BEFORE (#18896). A blank evening row hid the morning reading of
         its own day. `_dayWindow` keeps the latest row of each day that carries an rMSSD, in the
         class of row `i`. The first entry is the previous calendar day, or row `i`'s own day when
         the previous day has no row; the day gap below refuses that second case. */
      const prev = _dayWindow(arr, i, 2, _hasRmssd)[0] || arr[i - 1];
      /* §∅ — ONE LINE, TWO GUARDS, AND ONLY ONE OF THEM WORKED. `prev._rmssd > 0` correctly excludes
         an absent previous night (null > 0 is false). `!isNaN(r._rmssd)` does NOT exclude an absent
         CURRENT one: `isNaN(null)` is `isNaN(0)` — false — so null passed, and
         `((null - prev) / prev) * 100` is exactly **−100 %**. A night whose rMSSD was never recorded
         reported a total day-to-day collapse: the table renders "−100.0%" and the chart paints the
         bar RED. Absence manufacturing an alarming finding, rather than a flattering one.
         The current row now uses the SAME `> 0` test as the previous one — symmetric, and the
         symmetry is the point: an asymmetric pair of guards on one expression is what hid this.
         Both consumers already read NaN as absent (`isNaN(v) ? '—'`), so this needs no change
         downstream; it gives those guards back the absence they were written for.
         ⚠️ The day gap defaulted to 1 when either stamp was unparseable, so two undated rows were
         treated as CONSECUTIVE DAYS and got a day-to-day reactivity reading they had no basis for.
         An unknown gap is null, and `null === 1` is false, so the column refuses.
         ∅ — THE GAP COUNTS CALENDAR DAYS (Tern batch 139 F1, HS-1). `Math.round` of the elapsed
         time gave 1 to every pair 12 h to 36 h apart, so a morning and an evening reading of one
         date published a "day-to-day" delta that was the within-day difference. The gap now reads
         the day keys of the floating `tMs`, as `_dayWindow` does: one date gives 0 and refuses. */
      const dayGap = Number.isFinite(r._tMs) && Number.isFinite(prev._tMs) ? Math.floor(r._tMs / 86400000) - Math.floor(prev._tMs / 86400000) : null;
      r.d_rmssd_delta_pct = dayGap === 1 && prev._rmssd > 0 && r._rmssd > 0 ? ((r._rmssd - prev._rmssd) / prev._rmssd) * 100 : NaN;
    });

    // Rolling windows  (`_rows`, not `allRows` — see the note on the pass above)
    _rows.forEach((r, i, arr) => {
      // v2.9 date-keyed, SPAN-BOUNDED since the row cited in `_dayWindow`
      const _rmssd7rows = _dayWindow(arr, i, 7, _hasRmssd).filter((x) => !isNaN(x._rmssd) && x._rmssd > 0);
      const rmssd7 = _rmssd7rows.map((x) => x._rmssd);
      /* The days BEFORE the row (#18897): a value inside its own sample of n has a z never below
         -(n-1)/sqrt(n), so with 4 days the alert at -1.5 could not fire. */
      const sdnn7 = _baselineDays(arr, i, 7, _hasSdnn)
        .map((x) => x._sdnn)
        .filter((v) => !isNaN(v) && v > 0); // Finding 1: symmetric w/ rmssd7 — drop null/≤0 (absent SDNN) so a fabricated 0 never biases meanSDNN7/stdSDNN7
      /* §∅ — `!isNaN(null)` is TRUE (null coerces to 0), so an ABSENT subjective Stress survived this
         filter and entered the window as a real 0. The sibling one line below was repaired for
         exactly this and names the mechanism — "§2 (FOLLOWUPS): drop absent (null), KEEP a real 0 …
         `!isNaN(null)` was true → a blank pNN50 polluted the slope as 0". `rmssd7`/`sdnn7` above are
         safe only because `v > 0` happens to exclude null; this one was the sibling that pass did
         not reach.
         The visible cost is the all-absent window: `stress7.length` counted seven absent days, so
         `d_stress_auc` (a sum then) added them to **0** — "no stress" — for a week carrying no subjective data
         at all. Every ECGDex/Ganglior-ingested row lacks that column, so this is the COMMON case,
         not an edge. `Number.isFinite` drops absent and keeps a real 0, which is a legitimate
         Stress reading. */
      const stress7 = _dayWindow(arr, i, 7, _hasStress)
        .map((x) => x._stress)
        .filter((v) => Number.isFinite(v));
      const pnn50rows7 = _dayWindow(arr, i, 7, _hasPnn50).filter(_hasPnn50);
      const pnn507 = pnn50rows7.map((x) => x._pnn50); // §2 (FOLLOWUPS): drop absent (null), KEEP a real 0 (pNN50=0 is physiological); !isNaN(null) was true → a blank pNN50 polluted the slope as 0

      const mean7rmssd = rmssd7.length ? rmssd7.reduce((a, b) => a + b, 0) / rmssd7.length : NaN;
      const mean7lnrmssd = rmssd7.length ? rmssd7.map((v) => Math.log(v)).reduce((a, b) => a + b, 0) / rmssd7.length : NaN;
      /* ∅ — the coverage gate counts MEASURED READINGS. It counted day-rows (`window7.length`), so
         four rows with one reading passed it: the 7-day mean WAS that one reading, the ratio was
         exactly 1.00, and the hero read a green light from a baseline of one. `d_rmssd7_n` is the
         count behind the two rolling columns below; it is null when the
         window holds no reading, never a 0 that stands for a covered window. */
      r.d_rmssd7_n = rmssd7.length ? rmssd7.length : null;
      /* HQ-1 (252 F2) — the window holds no beat count, so each row weighs the same in the mean. This
         count states how many of the measured rows stated one. It annotates and sets no floor: a
         Welltory row states none, and its mean is still the mean of its readings. Null with no row. */
      r.d_rmssd7_beats_n = rmssd7.length ? _rmssd7rows.filter((x) => typeof x._beats === 'number' && isFinite(x._beats)).length : null;
      /* THE BASELINE IS THE DAYS BEFORE THE ROW (#18897). The row sat inside its own mean, so a drop
         of 15 % needed 19 % to reach the alert. The baseline is the 7 calendar days before the row's
         day. Three of them publish the index: with the row, that is the four measured days of the
         former gate. `d_ari_n` counts them; `d_rmssd7_n` still counts the window that ends today. */
      const rmssdBase = _baselineDays(arr, i, 7, _hasRmssd).map((x) => x._rmssd);
      const meanBaseRmssd = mean(rmssdBase);
      r.d_ari_n = rmssdBase.length ? rmssdBase.length : null;
      r.d_ari = r._rmssd > 0 && meanBaseRmssd > 0 && rmssdBase.length >= 3 ? r._rmssd / meanBaseRmssd : NaN; // Finding 5: guard the row's OWN rMSSD (mirror d_sdnn_z) — a null numerator coerces to 0, rendering d_ari=0 RED and firing a false d_ari<0.85 "recovery collapse" alert on a no-reading night
      /* THE ALERT LINE READS THE PERSON'S OWN SPREAD (row 2026-12-23-hrvdex-recovery-index-line-fires-on-stable-days).
         The fixed 0.85 line alone fired on about 25 % of unchanged days at a day-to-day spread of 20 %,
         and the 1.1 line on about 30 %. A line now needs BOTH the size limit and a one-sided prediction
         line from the baseline days: ln(today) − mean ln(base) beyond t(0.05, n−1) · SD ln(base) · √(1 + 1/n).
         On made-up independent days that holds a false line near 0.05 at each n and spread; with days
         that depend on the day before it can be higher (Tern, board #22377), so no surface states a rate.
         A baseline SD of 0 gives a prediction width of 0, and the size limit alone decides.
         `d_ari_line` is 'low', 'high' or null; null when `d_ari` is absent. `d_ari_lnsd` is NaN then too. */
      const lnBase = rmssdBase.map((v) => Math.log(v));
      r.d_ari_lnsd = Number.isFinite(r.d_ari) ? std(lnBase) : NaN;
      r.d_ari_line = _ariLine(r.d_ari, Number.isFinite(r.d_ari) ? Math.log(r._rmssd) - mean(lnBase) : NaN, r.d_ari_lnsd, rmssdBase.length);
      r.d_rmssd_rolling_ln = mean7lnrmssd;
      /* ∅ — A 7-DAY MEAN OVER A PARTIAL WINDOW IS REDUCED COVERAGE, NOT A DISCONTINUITY, so the
         owner ruling of 2026-09-17 annotates here instead of refusing: the value travels with the
         count that produced it (row hrvdex-dsp.js:886 of ABSENCE-SURVEY-2026-09-22, low).
         It was a sum, `d_stress_auc`, until 2026-12-25. A sum over a different number of days does
         not compare: 4 days at 50 gave 200 and 7 days at 30 gave 210, so the calmer week read
         higher. The mean gives 50 and 30 (board #25062 sheet 14, owner #25469). The key changed with
         the meaning, so an old export is not read as the new value. `_dayWindow` keeps one row for
         each calendar day, so the count is DAYS with a score. It is null exactly when the mean
         refuses, so no consumer can read a 0 as a covered window. */
      r.d_stress_mean7 = stress7.length ? stress7.reduce((a, b) => a + b, 0) / stress7.length : NaN;
      r.d_stress_mean7_n = stress7.length ? stress7.length : null;
      r.d_rmssd_cv7 = rmssd7.length > 1 ? (std(rmssd7) / mean7rmssd) * 100 : NaN;

      const meanSDNN7 = sdnn7.length ? sdnn7.reduce((a, b) => a + b, 0) / sdnn7.length : NaN;
      const stdSDNN7 = sdnn7.length > 1 ? std(sdnn7) : NaN;
      r.d_sdnn_z = r._sdnn > 0 && stdSDNN7 > 0 ? (r._sdnn - meanSDNN7) / stdSDNN7 : NaN; // Finding 1: an absent-SDNN row has no z (guard the row's OWN value, not just the baseline)
      // L3 (Tern batch 119) — the count of measured baseline SDNN days behind the z, in the shape of `d_rmssd7_n`
      r.d_sdnn7_n = sdnn7.length ? sdnn7.length : null;

      // Stress autocorrelation lag-1 (14-day window)
      // v2.9 date-keyed, SPAN-BOUNDED since the row cited in `_dayWindow`
      const _win14ac = _dayWindow(arr, i, 14, _hasStress);
      const ac_raw = _win14ac.map((x) => x._stress);
      /* L1 (Tern batch 119) — LAG-1 IS ONE CALENDAR DAY, NOT ONE LIST POSITION. `_dayWindow` keeps
         no placeholder for a day with no row, so a table with a gap paired Monday with Wednesday and
         published a lag-2 value under the lag-1 name. A pair now needs two rows whose UTC days are
         exactly one apart; `d_stress_ac_n` publishes the pairs behind the coefficient (null when none). */
      const ac_day = _win14ac.map((x) => (Number.isFinite(x._tMs) ? Math.floor(x._tMs / 86400000) : null));
      const ac_pairs = [];
      for (let j = 0; j < ac_raw.length - 1; j++) {
        /* §∅ — the same coercion in the 14-day autocorrelation: `!isNaN(null)` admitted absent days
           as 0, so a run of them correlated fabricated zeros against each other. A pair is used
           only when BOTH days actually carry a reading. */
        const d0 = ac_day[j];
        const d1 = ac_day[j + 1];
        if (d0 == null || d1 == null || d1 - d0 !== 1) continue;
        if (Number.isFinite(ac_raw[j]) && Number.isFinite(ac_raw[j + 1])) ac_pairs.push([ac_raw[j], ac_raw[j + 1]]);
      }
      r.d_stress_ac_n = ac_pairs.length ? ac_pairs.length : null;
      r.d_stress_ac =
        ac_pairs.length > 3
          ? pearsonCorr(
              ac_pairs.map((p) => p[0]),
              ac_pairs.map((p) => p[1])
            )
          : NaN;

      // pNN50 rolling slope (7d linear regression slope)
      if (pnn507.length > 2) {
        const win_dates = pnn50rows7.map((x) => x._tMs / 86400000);
        r.d_pnn50_slope = linRegSlope(win_dates, pnn507);
      } else r.d_pnn50_slope = NaN;
      // L3 (Tern batch 119) — the count of measured pNN50 days behind the slope
      r.d_pnn50_7_n = pnn507.length ? pnn507.length : null;

      // v2.9 date-keyed, SPAN-BOUNDED since the row cited in `_dayWindow`
      const rmssdRows14 = _dayWindow(arr, i, 14, _hasRmssd).filter(_hasRmssd);
      const lnrmssd14 = rmssdRows14.map((x) => Math.log(x._rmssd));
      if (lnrmssd14.length >= 5) {
        const dates14 = rmssdRows14.map((x) => x._tMs / 86400000);
        r.d_hrv_momentum = linRegSlope(dates14, lnrmssd14);
        r.d_hrv_momentum_dir = slopeDirection(dates14, lnrmssd14);
      } else {
        r.d_hrv_momentum = NaN;
        r.d_hrv_momentum_dir = null;
      }
      // HQ-1 (238 S2) — the count of measured rMSSD days behind the slope, null when the window holds none
      r.d_hrv_momentum_n = lnrmssd14.length ? lnrmssd14.length : null;

      /* Recovery debt: the measured days in the last 14 whose Recovery Index is under the person's own
         low line (`d_ari_line` 'low', the rule of the low alert). A fixed limit of 0.9 counted normal
         days: with a stable spread of 20 % about 5 days in 14 were under it (residue row
         2026-12-24-hrvdex-recovery-debt-counts-stable-days). */
      /* A window with NO measured ARI day is absent, not a debt of 0 (§∅). The old line published
         `.length` over an empty list, so a fortnight of unmeasured days read as a clean, green "0" —
         the same answer as a fully measured healthy fortnight. Same shape as `d_stress_mean7` above. */
      /* ∅ — and a window with ONE measured ARI day is reduced coverage, so the count travels with
         its denominator. A debt of 0 over 1 day and a debt of 0 over 14 days were the same green
         "0/14d"; `d_recovery_debt_n` is the number of measured ARI days the debt was counted over,
         null exactly when the debt refuses. */
      const ari14 = _dayWindow(arr, i, 14, _hasAri).filter((x) => Number.isFinite(x.d_ari));
      r.d_recovery_debt = ari14.length ? ari14.filter((x) => x.d_ari_line === 'low').length : NaN;
      r.d_recovery_debt_n = ari14.length ? ari14.length : null;
    });
  }

  /* ===== STATS HELPERS ===== */
  /* One-sided Student t at alpha 0.05, by degrees of freedom. The baseline holds 3 to 7 days, so df is
     2 to 6; a df outside the table returns null and the caller draws no line. */
  const ARI_T05 = { 2: 2.92, 3: 2.353, 4: 2.132, 5: 2.015, 6: 1.943 };
  /* The Recovery Index alert line: 'low', 'high' or null. `ari` is d_ari, `dLn` is ln(today) minus the
     mean ln of the baseline, `sdLn` the SD of that ln baseline, `n` its day count. */
  function _ariLine(ari, dLn, sdLn, n) {
    const t = ARI_T05[n - 1];
    if (!Number.isFinite(ari) || !Number.isFinite(dLn) || !Number.isFinite(sdLn) || t == null) return null;
    const k = t * sdLn * Math.sqrt(1 + 1 / n);
    if (ari < 0.85 && dLn < -k) return 'low';
    if (ari > 1.1 && dLn > k) return 'high';
    return null;
  }
  function mean(arr) {
    return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN;
  }
  /* §2.6 — the sample SD of fewer than two observations is UNDEFINED, not zero: the denominator is
     `n - 1 = 0`. Returning `0` claims "no variability" from data that cannot support the claim, and on
     an HRV surface an SDNN of 0 ms reads as a perfectly regular heart — the fabricated-defaults class
     (FABRICATED-DEFAULTS-FLEET-2026-08-16 §7).
     NaN, NOT null, and the choice is load-bearing. This file's own `mean` already returns NaN for an
     empty array, and every caller that can decline already tests with `isNaN` or an `|| fallback`.
     `null` would pass BOTH — `isFinite(null)` and `isNaN(null)` are `false` — so switching to null
     would convert a visible refusal into an invisible one. Match the file's existing honest answer.
     ⚠️ DEFENSIVE, and measured to be so: no current caller can reach it. */
  function std(arr) {
    if (arr.length < 2) return NaN;
    const m = mean(arr);
    return Math.sqrt(arr.reduce((s, v) => s + (v - m) * (v - m), 0) / (arr.length - 1));
  }
  function pearsonCorr(x, y) {
    const n = Math.min(x.length, y.length);
    if (n < 2) return NaN;
    const mx = mean(x.slice(0, n)),
      my = mean(y.slice(0, n));
    let num = 0,
      dx = 0,
      dy = 0;
    for (let i = 0; i < n; i++) {
      num += (x[i] - mx) * (y[i] - my);
      dx += (x[i] - mx) ** 2;
      dy += (y[i] - my) ** 2;
    }
    return dx * dy > 0 ? num / Math.sqrt(dx * dy) : NaN;
  }
  /* JAY-HRV-3 — A SLOPE IS A TREND ONLY AGAINST ITS OWN STANDARD ERROR. The band (> 0 up, > −0.01
     steady) had one side, so 14 days of noise printed a trend in 50 to 66 % of the records (Tern
     #19382). The answer is 1 or −1 when |slope| / SE passes the two-sided 5 % point of Student's t at
     n − 2 degrees of freedom, 0 when it does not, and null with fewer than 3 points, no spread in x,
     or more points than the table holds. `pxSlopeDirection` (pulsedex-overview.js) is the same rule. */
  const T_975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179];
  function slopeDirection(x, y) {
    const tCrit = T_975[x.length - 3];
    const slope = linRegSlope(x, y);
    if (tCrit === undefined || !Number.isFinite(slope)) return null;
    const mx = mean(x),
      my = mean(y);
    const sxx = x.reduce((s, xi) => s + (xi - mx) ** 2, 0);
    // Equal readings leave a slope of rounding size, over a standard error of the same size. The limit
    // is absolute, so it assumes values of size 1, such as ln(rMSSD). A series of size 1e-12 reads 0.
    if (Math.abs(slope) * Math.sqrt(sxx) < 1e-9) return 0;
    const sse = x.reduce((s, xi, i) => s + (y[i] - my - slope * (xi - mx)) ** 2, 0);
    const se = Math.sqrt(sse / (x.length - 2) / sxx);
    return Math.abs(slope) > tCrit * se ? Math.sign(slope) : 0;
  }
  function linRegSlope(x, y) {
    const mx = mean(x),
      my = mean(y);
    const num = x.reduce((s, xi, i) => s + (xi - mx) * (y[i] - my), 0);
    const den = x.reduce((s, xi) => s + (xi - mx) ** 2, 0);
    return den ? num / den : NaN;
  }
  function smooth(arr, k) {
    if (k === 0) return arr;
    return arr.map((v, i, a) => {
      /* HQ-1 (238 S3) — A DAY WITH NO VALUE STAYS A HOLE. The trailing mean was written at each index,
         so a day with no session plotted the mean of the days before it. Only an index that holds a
         reading gets a smoothed reading; an absent index answers the absence it came with. */
      if (!(typeof v === 'number' && isFinite(v))) return v;
      /* §∅ `isNaN(null)` is false, so the old `!isNaN` filter kept an absent reading and `mean` summed
         it as 0: a 60 beside an absent night plotted 30, and an all-absent window plotted 0, not a gap.
         Only a finite number is a reading. */
      const slice = a.slice(Math.max(0, i - k), i + 1).filter((x) => typeof x === 'number' && isFinite(x)); // v2.9: trailing MA only
      return slice.length ? mean(slice) : NaN;
    });
  }

  // SIGNAL-ADAPTER-FOLLOWUPS-X §2 (decision: human exports = the view you're looking at).
  // The JSON / CSV downloads are built from getFilteredRows() — the CURRENT dashboard window
  // (last windowDays + optional morning-only), NOT the full accumulated log. That is deliberate
  // ("export what I'm looking at"); only the machine Ganglior BUS export must be complete (it
  // carries the full allRows recording — IX §1). This hint makes the human-export truncation
  // VISIBLE so a >7-day file's older rows aren't silently dropped from a CSV/JSON without notice.
  function _hrvUpdateExportHint() {
    var el = document.getElementById('ebScopeHint');
    if (!el) return;
    var n = typeof windowDays !== 'undefined' ? windowDays : 7;
    var sc = _hrvScope();
    var mo = sc === 'morning' ? ', mornings only' : sc === 'allnight' ? ', all-night recordings only' : '';
    var scope = n >= 999 ? 'all measurements' : 'last ' + n + ' day' + (n === 1 ? '' : 's');
    el.textContent = 'JSON / CSV export the current view — ' + scope + mo;
    el.title =
      'The JSON and CSV downloads contain only the measurements currently in view (' + scope + mo + '); older rows are excluded. The Ganglior bus export and the PDF carry the full recording.';
  }

  /* Measurement-scope selector. `morning` and `allnight` are different MEASUREMENT UNITS, not two
     filters over one pool — a morning spot reading and an 8 h overnight recording answer different
     questions and carry different reference bands, so mixing them in one trend is the thing to
     avoid. Reads the legacy `morningOnly` checkbox when present so an older embedding still works. */
  function _hrvScope() {
    var sel = /** @type {HTMLSelectElement} */ (document.getElementById('measScope'));
    if (sel && sel.value) return sel.value;
    var legacy = document.getElementById('morningOnly');
    return legacy && /** @type {HTMLInputElement} */ (legacy).checked ? 'morning' : 'all';
  }

  /* ===== FILTER ROWS ===== */
  function getFilteredRows() {
    /* An empty log has no last row to anchor the window. The review of a loaded export leaves the log
       empty, and a click on a tab then stopped with a TypeError. */
    if (!allRows.length) return [];
    let rows = allRows;
    const scope = _hrvScope();
    if (scope === 'morning') {
      // Spot readings only. An all-night row starts whenever recording began (21:00–01:00 in the
      // real corpus), so this deliberately EXCLUDES them rather than judging them by start hour.
      rows = rows.filter((r) => !_hrvIsAllNight(r) && r._date && r._date.getUTCHours() < 10);
    } else if (scope === 'allnight') {
      rows = rows.filter(_hrvIsAllNight);
    }
    if (windowDays < 999) {
      // Always anchor window to the last measurement in allRows (not morning-filtered subset)
      // The floor is a CALENDAR DAY, as in `_dayWindow` (#18895). An elapsed floor dropped the first day
      // when the last reading came later in its day than the first one.
      const floorDay = Math.floor(allRows[allRows.length - 1]._tMs / 86400000) - (windowDays - 1);
      rows = rows.filter((r) => Math.floor(r._tMs / 86400000) >= floorDay);
    }
    return rows;
  }

  // ═══ Cardiovascular Research Pattern computations (v1.0.0) ═══
  // Reference values from published literature (see references in HTML section)
  // NOTE: computeHtnPatternScore + estimateMAP REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴):
  // HRV→hypertension-risk and HRV→MAP are cuffless-BP-from-HRV proxies with no individual
  // validity (medical-claim risk). CAMQ below is an autonomic-balance index (NOT blood
  // pressure) and stays. prof_sbp/prof_dbp remain USER-ENTERED cuff inputs elsewhere.
  /* ∅ companion to computeCAMQ: did this row measure the sympathetic leg at all? The penalty
     reads LF/HF, so both bands must be present. The answer is a fact about COVERAGE and never a
     stand-in for the penalty the row could not measure. The `> 0` test matches the producer above:
     a band at or below zero is how this node carries an absent power. */
  function camqSympMeasured(r) {
    return !!(r && r._hf > 0 && r._lf > 0);
  }

  /* ∅ the second companion: how many of the three parasympathetic indicators the score averages.
     The three use different scales, so one night reads 50 on rMSSD 20 ms alone, 8 on pNN50 2 %
     alone, 69 on HF 300 ms² alone and 42 on all three. A reduced set annotates (§∅, ruling #8826),
     and the tests here match the ones `computeCAMQ` applies. */
  function camqParaCount(r) {
    if (!r) return 0;
    return (r._rmssd > 0 ? 1 : 0) + (_all(r._pnn50) && r._pnn50 >= 0 ? 1 : 0) + (r._hf > 0 ? 1 : 0);
  }

  function computeCAMQ(r) {
    // Cardiac Autonomic Modulation Quality
    // Parasympathetic indicators (positive contribution): RMSSD, HF power, pNN50
    // Sympathetic indicator (negative contribution): LF/HF ratio
    // Output: 0-100 scale, higher = healthier
    if (!r) return null;
    var paraScore = 0,
      paraCount = 0;
    if (r._rmssd > 0) {
      paraScore += Math.min(100, r._rmssd * 2.5);
      paraCount++;
    }
    if (_all(r._pnn50) && r._pnn50 >= 0) {
      paraScore += Math.min(100, r._pnn50 * 4);
      paraCount++;
    }
    if (r._hf > 0) {
      paraScore += Math.min(100, Math.log10(r._hf + 1) * 28);
      paraCount++;
    }
    /* §∅ — NO PARASYMPATHETIC INDICATOR IS A REFUSAL, NOT A MIDPOINT. This read
       `paraCount ? paraScore / paraCount : 50`, and that 50 was not a conservative default: with
       paraCount === 0 the whole score is CONSTANT. `sympPenalty` requires `_hf > 0`, and an `_hf > 0`
       would itself have incremented paraCount — so the branch can only ever return exactly 50,
       whatever else the row carries (pinned by a leg that sets `_lf = 9999` and still gets 50 from
       the old code). A number that cannot vary with its input carries no information about the night,
       and 50 is mid-scale on a 0-100 axis, so it rendered as an average night on ch_camq.
       CAMQ is a parasympathetically-anchored composite: with nothing parasympathetic measured there
       is no score to report. The consumer already filters `v != null` (hrvdex-render.js:1467), so the
       point is dropped rather than drawn. Row hrvdex-dsp.js:1074 of ABSENCE-SURVEY-2026-09-22 (HIGH). */
    if (!paraCount) return null;
    var paraAvg = paraScore / paraCount;

    /* ∅ — AN UNMEASURED SYMPATHETIC LEG IS NOT A ZERO PENALTY. `sympPenalty` can only rise when
       the row measured BOTH bands, because the penalty reads LF/HF. So a night with no spectrum
       earned the kindest sympathetic verdict on the scale, and `ch_camq` could not tell it from a
       measured LF/HF of 1.0 — a default that reads as a measurement. The penalty has no honest
       substitute, so the score keeps its measured parasympathetic value and REPORTS the coverage:
       `camqSympMeasured` answers whether the leg was measured, and the consumer marks every point
       that carries no sympathetic correction (hrvdex-render.js renderCardiovascularResearch).
       An absent leg reduces COVERAGE and breaks no continuity, so the owner ruling of 2026-09-17
       annotates here. A refusal would drop a measured parasympathetic score from every
       spectrum-less night, which is the common Ganglior/ECGDex row.
       Row hrvdex-dsp.js:1076 of ABSENCE-SURVEY-2026-09-22 (medium). */
    var sympPenalty = 0;
    if (camqSympMeasured(r)) {
      var lfhf = r._lf / r._hf;
      sympPenalty = Math.max(0, (lfhf - 1.0) * 15); // penalty grows above LF/HF=1.0
    }
    var camq = Math.max(0, Math.min(100, paraAvg - sympPenalty));
    return Math.round(camq);
  }

  // ═════════════════════════════════════════════════════════════════
  //  HEADLESS PUBLIC COMPUTE SURFACE · HRVDex.compute (Phase 9)
  //  ─────────────────────────────────────────────────────────────────
  //  SIGNAL-ADAPTER-FOLLOWUPS §4 (the HRVDex leg). Split READING (the now-pure
  //  _hrvParseSummaryRows) from EMITTING (the ganglior.node-export builder) and
  //  expose a public entry the Data Unifier + OverDex call in an isolated HRVDex
  //  host: HRVDex.compute(SignalFrame(hrv) | rows[] | {text}) → ganglior.node-export.
  //  ONE shared event/export builder (hrvBuildNodeExport) that hrvdex-app.js's
  //  exportGanglior now delegates to — so a Unifier/OverDex export is byte-identical
  //  to HRVDex.html's own. hrv_low is a MEASURED time-domain drop (rMSSD); stress_high
  //  is derived from Welltory's BLACK-BOX composite Stress(HRV) score, so it is tagged
  //  meta.derived:true at the 'heuristic' tier (the Integrator never treats a vendor
  //  composite as a measured fact). The Baevsky SI/CSI ms-vs-s unit guard is applied
  //  at the summary INGEST boundary in adapters/welltory-summary.js.
  // ═════════════════════════════════════════════════════════════════

  function _hrvClockS(ms) {
    var d = new Date(ms),
      p = function (n) {
        return (n < 10 ? '0' : '') + n;
      };
    return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
  }

  /* EVC-1 (Shrike 288 F3) · THE ROWS THIS WRITER CANNOT PLACE ARE COUNTED.
     `hrvEventsFromRows` returns early on a row whose `_tMs` is not finite, and the caller filters
     the same rows out before it calls. Such a row can still carry a measured rMSSD or a Stress
     score, so the export's `measurements` list keeps the number while `ganglior_events` drops the
     impulse it would have raised. The counter below runs the SAME two tests on the undated rows, so
     the count is the impulses lost and not the rows skipped. */
  function hrvWithheldFromRows(rows) {
    var wh = { 'no-row-stamp': 0 };
    (rows || []).forEach(function (r) {
      if (!r || _hrvStamped(r)) return;
      if (Number.isFinite(r._rmssd) && r._rmssd > 0 && r._rmssd < 20) wh['no-row-stamp']++;
      if (Number.isFinite(r._stress) && r._stress >= 70) wh['no-row-stamp']++;
    });
    return { n: wh['no-row-stamp'], byReason: wh };
  }

  /* EVC-1 · ONE PREDICATE FOR "THIS ROW CARRIES A STAMP", read by the event road and by the
     withheld census beside it. `Number.isFinite`, never the global: this file's sentinel for an
     unparsed stamp is NaN (`_rowFromSeed`), which both spellings reject, but a row handed in by an
     outside caller of the published `HRVDex.eventsFromRows` carries `tMs: null`, and
     `isFinite(null)` is TRUE. Such a row used to raise its impulses at `tMs: null`, which
     `_hrvClockS` renders as 00:00:00 — a fabricated wall clock, against Clock Contract §2.6. The
     two readers must agree, or an impulse is counted twice or not at all. */
  function _hrvStamped(r) {
    return Number.isFinite(r._tMs);
  }

  // Shared event set — used by BOTH the app's exportGanglior AND HRVDex.compute.
  function hrvEventsFromRows(rows) {
    var ev = [];
    /* A generated row marks its event as it marks its measurement (Tern #24406, item 9). A reader of the
       bus sees events alone. The mark is a fact beside the grade, and the grade does not move. */
    function _mark(r, meta) {
      if (r._synthetic === true) meta.synthetic = true;
      return meta;
    }
    (rows || []).forEach(function (r) {
      if (!r || !_hrvStamped(r)) return;
      var tMs = r._tMs;
      if (isFinite(r._rmssd) && r._rmssd > 0 && r._rmssd < 20)
        // parasympathetic-low measurement (measured)
        ev.push({
          tMs: tMs,
          t: _hrvClockS(tMs),
          impulse: 'hrv_low',
          node: 'HRVDex',
          conf: +Math.max(0.4, Math.min(0.9, (20 - r._rmssd) / 20)).toFixed(2),
          meta: _mark(r, { rmssd: r._rmssd, sdnn: r._sdnn, hr: r._hr, evidence: 'measured' })
        });
      if (isFinite(r._stress) && r._stress >= 70)
        // high-stress: Welltory black-box composite (heuristic)
        ev.push({
          tMs: tMs,
          t: _hrvClockS(tMs),
          impulse: 'stress_high',
          node: 'HRVDex',
          conf: +Math.max(0.4, Math.min(0.9, (r._stress - 50) / 50)).toFixed(2),
          meta: _mark(r, { stress: r._stress, rmssd: r._rmssd, energy: r._energy, evidence: 'heuristic', derived: true, source: 'welltory-composite' })
        });
    });
    ev.sort(function (a, b) {
      return a.tMs - b.tMs;
    });
    return ev;
  }

  // Per-recording node-export — the single source of the export shape. opts:
  // { kernel (DexKernel obj|null), ingest, generated }. The app passes kernel only;
  // the orchestrator (unifier/OverDex) also passes ingest (adapter provenance).
  /* ── HRVDex'S OWN `recording.validity` ───────────────────────────────────────────────────────
     UNCONDITIONAL, like the four stream nodes: the owner's 2026-11-05 ruling is that a block which
     appears only when an annotation was read lets a reader count the absent blocks as clean nights.
     HRVDex is a SUMMARY node — it owns no sample axis, so it scans nothing and its own seam count is
     unknown rather than zero. What it does own is the rollup: how many of its measurements arrived
     with an upstream verdict, which nodes wrote them, and what the rest said instead.
     Every count has its own denominator. A sum over the rows whose upstream reported a NUMBER is a
     measurement; the same sum over every row would read a missing verdict as a quiet zero. */
  function _hrvValidityBlock(rows) {
    var all = rows || [];
    function _upV(r) {
      return r && r._upValidity && typeof r._upValidity === 'object' ? r._upValidity : null;
    }
    var annotated = all.filter(_upV);
    var counted = annotated.filter(function (r) {
      return typeof r._upValidity.seams === 'number' && isFinite(r._upValidity.seams);
    });
    function _tally(list, pick) {
      var out = {};
      list.forEach(function (r) {
        var k = pick(r);
        if (typeof k === 'string' && k) out[k] = (out[k] || 0) + 1;
      });
      return Object.keys(out).length ? out : null;
    }
    var nodes = _tally(annotated, function (r) {
      return r._upNode;
    });
    return {
      /* The key the four stream nodes publish, so one reader folds five nodes. `null` here is the
         absence of a scan, not the absence of seams — `0` is the one answer §∅ forbids for a
         channel nobody examined. */
      seams: null,
      seamsReason: 'summary-node-no-stream',
      n: all.length,
      upstreamAnnotated: annotated.length,
      upstreamMissing: all.length - annotated.length,
      upstreamNodes: nodes ? Object.keys(nodes).sort() : null,
      // The upstream seam total, over the rows that reported one. The two travel together or the
      // total is a rate without a denominator.
      upstreamSeams: counted.length
        ? counted.reduce(function (a, r) {
            return a + r._upValidity.seams;
          }, 0)
        : null,
      upstreamSeamsMeasurements: counted.length,
      /* …AND WHAT THIS NODE DID ABOUT THEM (owner ruling 2026-11-06). A count of its own refusals,
         so a reader sees the ruling act rather than inferring it from nulls across the table. `0`
         here is a MEASURED zero: this node always knows how many rows it refused. */
      seamRefusedMeasurements: all.filter(function (r) {
        return r && r._valueReason === 'clock-seam';
      }).length,
      // Why an annotated row still published no count — the upstream's own sentence, tallied.
      upstreamSeamsReasons: _tally(annotated, function (r) {
        return typeof r._upValidity.seams === 'number' && isFinite(r._upValidity.seams) ? null : r._upValidity.seamsReason;
      }),
      upstreamMissingReasons: _tally(
        all.filter(function (r) {
          return !_upV(r);
        }),
        function (r) {
          return r && typeof r._upReason === 'string' && r._upReason ? r._upReason : HRV_PROV_UNKNOWN;
        }
      )
    };
  }

  function hrvBuildNodeExport(rows, opts) {
    opts = opts || {};
    /* ∅ — the reader's drop count, read BEFORE the filter below builds a new array and loses the
       rider. The headless `HRVDex.compute({text})` path hands this builder the very array
       `_hrvParseSummaryRows` returned. The app path hands it `allRows`, which no single parse produced,
       so the count is `null` there and the export says so rather than claiming zero. */
    var _parseDropped = (rows && /** @type {any} */ (rows).rowsDropped) || null;
    // SIGNAL-ADAPTER-FOLLOWUPS-VII §1: sort ascending by floating tMs HERE — ONE ordering rule
    // for both callers. The app path passes the already-commitRows-sorted allRows (idempotent
    // re-sort); the headless HRVDex.compute({text}) path passed _hrvParseSummaryRows in FILE order,
    // which is newest-first for Welltory exports → dated[0] was the LAST day, giving a negative
    // spanDays and a startEpochMs that violated the Clock Contract (§4/§6: startEpochMs = the
    // EARLIEST valid sample). Sorting on a fresh filtered array; does not mutate the caller's rows.
    var dated = (rows || [])
      .filter(function (r) {
        return r && _hrvStamped(r); // Number.isFinite: a null stamp is no stamp (EVC-1, `_hrvStamped`)
      })
      .sort(function (a, b) {
        return a._tMs - b._tMs;
      });
    /* ∅ — the cross-night block COUNTS an undated measurement (`window.undatedCount`), so it must
       receive it. The dated list alone made that count 0 for each export. */
    var undatedRows = (rows || [])
      .filter(function (r) {
        return r && !_hrvStamped(r);
      })
      .concat((rows && /** @type {any} */ (rows).undatedRows) || []);
    var t0 = dated.length ? dated[0]._tMs : null;
    var last = dated.length ? dated[dated.length - 1] : null;
    var ev = hrvEventsFromRows(dated);
    /* EVC-1 · the census reads the WHOLE row list, never the dated subset, because the undated rows
       are exactly the loss it reports. Both fields are unconditional. */
    var evWh = hrvWithheldFromRows(undatedRows);
    var BUS = 'ganglior';
    var kfmt = opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : typeof DexKernel !== 'undefined' && DexKernel ? { version: DexKernel.VERSION, hash: DexKernel.HASH } : null;
    var schema = {
      name: BUS + '.node-export',
      version: '2.0',
      node: 'HRVDex',
      nodeVersion: '1.0',
      bus: BUS,
      generated: opts.generated || new Date().toISOString(),
      /* ∅ THE KEY IS ALWAYS PRESENT, AND A NULL IS AN EXPLICIT ABSENCE. Every sibling builder
         writes this key (`pulsedex-dsp.js`, `ppgdex-dsp.js`, `ecgdex-dsp.js`, `oxydex-dsp.js`,
         `glucodex-dsp.js`, `motiondex-dsp.js`); HRVDex wrote no key at all, so a consumer could
         not tell "this export names no build" from "this export predates the field". The reload
         path at `hrvReviewExport` already reads `json.schema.provenance`, so it expected the key.
         The orchestrator now passes the host's stamp (Tern batch 133 F1), and HRVDex.html passes
         none yet, so that page still writes the explicit null. */
      provenance: opts.provenance !== undefined ? opts.provenance : null,
      doc: 'HRVDex per-measurement HRV (Welltory-style) → Ganglior events. tMs = floating wall-clock ms (UTC getters). null = unknown, never fabricated. stress_high derives from a vendor black-box composite (meta.derived:true, heuristic tier). `crossNight` carries a ganglior.crossnight v1.0 envelope over the measurement series; null when hrvdex-cross.js is not in the realm.'
    };
    if (opts.ingest) schema.ingest = opts.ingest; // adapter provenance (unifier/OverDex path)
    return {
      kernel: kfmt,
      schema: schema,
      // EXPORT-IDENTITY §2.1 / -FOLLOWUPS-II §1: identity-free contentId, single-sourced in this
      // shared builder (both app exportGanglior + headless compute reach it). Folds the per-measurement series.
      recording: {
        source: 'welltory',
        contentId:
          typeof SignalFrame !== 'undefined' && SignalFrame && SignalFrame.computeContentId && dated.length
            ? SignalFrame.computeContentId({
                signalType: 'hrv',
                kind: 'samples',
                samples: dated.map(function (r) {
                  return { t: r._tMs, rmssd: r._rmssd, sdnn: r._sdnn, hr: r._hr };
                }),
                t0Ms: t0,
                usable: true
              })
            : null,
        startEpochMs: t0,
        offsetMin: dated[0] && dated[0]._offsetMin != null ? dated[0]._offsetMin : null,
        measurements: dated.length,
        /* What the reader could not read, clean case included (∅). A reader cannot tell "counted,
           nothing dropped" from "no counter on this path" unless the clean case says so, so a parse
           ships the object and a caller-supplied row array ships `null`. */
        rowsDropped: _parseDropped,
        /* The rows that the merge took out as repeats of a row it kept. `measurements` does not hold
           them. `null` when no merge of this list counted them, as in the app, whose table joins files. */
        rowsRepeated: rows && typeof (/** @type {any} */ (rows).rowsRepeated) === 'number' ? /** @type {any} */ (rows).rowsRepeated : null,
        /* ∅ — the metric columns the read files did not carry: `files` counts the files with one or
           more absent, `columns` counts the files per metric. `null` when no reader counted them. */
        columnsAbsent: (rows && /** @type {any} */ (rows).columnsAbsent) || null,
        firstTMs: t0,
        lastTMs: last ? last._tMs : null,
        spanDays: t0 != null && last ? _calendarSpanDays(t0, last._tMs) : null,
        /* SPARSE COVERAGE (DEEP-AUDIT-III §6.2). HRVDex declared no key `adaptEnvelopeNode` reads
           (`endEpochMs`/`durationMin`/`durationMs`/`durationSec`/`durSec`), so its window collapsed to a
           POINT at t0Ms: a 29-day export overlapped nothing, rendered "Excluded (no temporal overlap)",
           and dragged the fold's surfaced `intersectionMin` to 0 for every other node.
           The obvious fix — stamp `durSec = lastTMs − firstTMs` — would FABRICATE COVERAGE: it declares
           29 CONTINUOUS DAYS of recording for what is a handful of spot measurements. `spanSec` is the
           ENVELOPE and `recordedSec` is the COVERAGE; they are different fields with different names so
           nothing can read one as the other. A row whose own duration is unknown contributes `durSec:
           null` — a point, which is honest. */
        coverage: {
          kind: 'sparse',
          /* THE ENVELOPE ENDS AT THE LATEST END OF ALL ROWS (Tern #24406, item 2). It ended at the last
             START, so one night of 8 h had an envelope of 0 s beside 28,800 recorded seconds. The last
             row is not always the last to end: a spot row can start inside a night. A row with no
             length of its own ends where it starts. */
          spanSec:
            t0 != null && last && last._tMs != null
              ? dated.reduce(function (end, r) {
                  var len = r._spanMin != null && isFinite(r._spanMin) ? Math.round(r._spanMin * 60) : 0;
                  return Math.max(end, Math.round((r._tMs - t0) / 1000) + len);
                }, 0)
              : null,
          segments: dated.map(function (r) {
            var d = r._spanMin != null && isFinite(r._spanMin) ? Math.round(r._spanMin * 60) : null;
            return { startMs: r._tMs, durSec: d };
          }),
          /* recordedSec is NULL, not 0, when no row states its own length. Summing to zero would
             assert "nothing was recorded" from "no row said how long it recorded for" — the same
             absent-vs-zero confusion this audit is about. `nWithDuration` says how much of the
             coverage is actually known. */
          recordedSec: (function () {
            var known = dated.filter(function (r) {
              return r._spanMin != null && isFinite(r._spanMin);
            });
            return known.length
              ? Math.round(
                  known.reduce(function (a, r) {
                    return a + r._spanMin * 60;
                  }, 0)
                )
              : null;
          })(),
          nWithDuration: dated.filter(function (r) {
            return r._spanMin != null && isFinite(r._spanMin);
          }).length,
          n: dated.length
        },
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────
           One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
           carries the field list and the null discipline). A Welltory measurement row carries one vendor stamp and no host
           stamp column, so this node reports `device-only` rather than staying silent.
           Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
           nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
           load-order bug and the export-parity group reds on it rather than letting it pass. */
        /* Beside the timing block, never inside it: `timing` describes the axis this node reads
           (there is none), while `validity` carries what the upstreams said about theirs. */
        validity: _hrvValidityBlock(dated),
        timing: typeof DexExport !== 'undefined' && DexExport && DexExport.timingBlock ? DexExport.timingBlock({}) : null
      },
      // SELF-INGEST enrich (D2 path b, 2026-07-04): the per-measurement table — the whole HRVDex clinical
      // value — now travels so a reloaded export renders the HRV dashboard. Transparent fields stay null when
      // absent; SD1/SD2 derived from rMSSD/SDNN (same formula as computeDerived); vendor black-box composites
      // ride under composites.meta{derived,tier:'experimental'} ONLY when present (>0) — NO tier upgrade on reload.
      measurements: dated.map(function (r) {
        /* ∅ ONE ANSWER ON BOTH SURFACES (HI-2, then board #27766). The row refuses SD1 and SD2 over an
           rMSSD or SDNN of 0, so the export does the same, and `dispersionReason` names it. Report 194 D1
           called the 0 a legal reading. The later rule of board #19306 replaces that. */
        var sd1 = typeof r._rmssd === 'number' && isFinite(r._rmssd) && _hasRmssd(r) ? r._rmssd / Math.SQRT2 : null;
        /* §∅ — THE CLAMP IN THE OTHER HALF OF THIS NODE IS A REFUSAL. `computeDerived` derives the
           same Brennan 2001 quantity and lets `Math.sqrt` answer NaN for a negative radicand, because
           no RR series gives one: a pair that does is inconsistent input. `Math.max(0, …)` here
           published a measured SD2 of 0.00 for that pair, beside a real SD1 — the impossible pair
           (SD2 < SD1) the DSP refuses to print, on the bus the Integrator and a reloaded export
           read. A negative radicand is this road's absence, never a measured zero. */
        var sd2sq = sd1 != null && typeof r._sdnn === 'number' && isFinite(r._sdnn) && _hasSdnn(r) ? 2 * r._sdnn * r._sdnn - sd1 * sd1 : null;
        var sd2 = sd2sq != null && sd2sq >= 0 ? Math.sqrt(sd2sq) : null;
        var m = {
          tMs: r._tMs,
          offsetMin: r._offsetMin == null ? null : r._offsetMin,
          hr: r._hr,
          meanRR: r._meanRR,
          sdnn: r._sdnn,
          rmssd: r._rmssd,
          pnn50: r._pnn50,
          mxdmn: r._mxdmn,
          sd1: sd1 == null ? null : +sd1.toFixed(2),
          sd2: sd2 == null ? null : +sd2.toFixed(2),
          // HI-2: the interval population behind the numbers, null when the source stated none.
          beats: typeof r._beats === 'number' && isFinite(r._beats) ? r._beats : null,
          /* THE ROLLUP ABOVE CANNOT SAY WHICH NIGHT. One HRVDex export folds many recordings from
             many nodes, so the aggregate answers "how many" and this answers "which one" — the
             upstream's block verbatim, under the node that wrote it, or the named reason there is
             none. Both keys ride on every measurement, so a reader never reads an absent key as a
             clean one. */
          validity: r._upValidity && typeof r._upValidity === 'object' ? r._upValidity : null,
          validityNode: typeof r._upNode === 'string' && r._upNode ? r._upNode : null,
          validityReason: r._upValidity && typeof r._upValidity === 'object' ? null : typeof r._upReason === 'string' && r._upReason ? r._upReason : HRV_PROV_UNKNOWN,
          /* WHY THESE NUMBERS ARE NULL, when they are. `validityReason` says why no upstream BLOCK
             sits beside the row; this says why the row's VALUES do not stand. The two are different
             questions, and a reader that cannot tell them apart reads a refusal as a missing file. */
          valueReason: typeof r._valueReason === 'string' && r._valueReason ? r._valueReason : null,
          // Why SD1 or SD2 is null beside a raw rMSSD or SDNN of 0. Null when neither is 0.
          dispersionReason: _dispersionReason(r),
          /* Why the pNN50 alone is null beside a standing rMSSD (HRV_PNN50_REASONS), and the share
             of the record the upstream's artefact gate kept. Both ride on every measurement, null
             when there is nothing to state, so an absent key is never read as a clean one. */
          pnn50Reason: typeof r._pnn50Reason === 'string' && r._pnn50Reason ? r._pnn50Reason : null,
          /* Why the row holds no vendor score (HRV_SCORE_REASONS). `composites` leaves an absent score out,
             so without this key a refused score and a file with no score column read the same. A row that
             holds a score has no reason, and a row that never had one gives null. */
          scoreReason: r._hrv == null && typeof r._scoreReason === 'string' && r._scoreReason ? r._scoreReason : null,
          analyzablePct: typeof r._analyzablePct === 'number' && isFinite(r._analyzablePct) ? r._analyzablePct : null,
          // Why the row states no length (`stage-block-partial`), null when nothing refused one.
          spanReason: r._spanMin == null && typeof r._spanReason === 'string' && r._spanReason ? r._spanReason : null
        };
        if (r._synthetic === true) m.synthetic = true; // only a marked row carries the key
        /* ∅ — the parser keeps a vendor 0, so a score of 0 has its key and a blank cell has none. A
           negative score is no score. */
        var comp = {};
        if (notNegativeOrNull(r._stress) != null) comp.stress = r._stress;
        if (notNegativeOrNull(r._energy) != null) comp.energy = r._energy;
        if (notNegativeOrNull(r._focus) != null) comp.focus = r._focus;
        if (notNegativeOrNull(r._sns) != null) comp.sns = r._sns;
        if (notNegativeOrNull(r._psns) != null) comp.psns = r._psns;
        if (notNegativeOrNull(r._coherence) != null) comp.coherence = r._coherence;
        if (notNegativeOrNull(r._hrv) != null) comp.hrvScore = r._hrv;
        if (Object.keys(comp).length) {
          // The tier that `hrvdex-registry.js` gives the vendor scores; the suite holds the two equal.
          comp.meta = { derived: true, tier: 'experimental' };
          m.composites = comp;
        }
        return m;
      }),
      /* ganglior.crossnight v1.0 (docs/CROSSNIGHT-ENVELOPE-SPEC.md §7). HRVCross.crossNightBlock
         wraps this node's OWN crossNight engine in the shared envelope CONTAINER, so no number here
         is new math — only a shape the Integrator and the other emitters already read.
         §∅ — THE FLOOR IS PER FIELD, NOT PER BLOCK. The engine nulls each statistic at its own
         minimum (sd and slope below 2 items, Mann-Kendall tau below 3, the bootstrap delta below 7)
         and `window.count` carries n beside them, so a two-measurement export ships honest central
         stats with a null trend instead of a bare null that states no reason. OxyDex gates its own
         block at `nights.length >= 3` because that one feeds a UI card; this one is the bus export.
         A realm that co-loads this DSP without hrvdex-cross.js gets null — every bundle carrying
         the DSP loads the module, and tests/dex-tests.js holds that against the filesystem. */
      crossNight: dated.length && root && root.HRVCross && root.CrossNightEnvelope ? root.HRVCross.crossNightBlock(dated.concat(undatedRows)) : null,
      ganglior_events: ev,
      nEventsWithheld: evWh.n,
      eventsWithheldByReason: evWh.byReason,
      reserved: { doc: 'Awaiting other fleet nodes; null until available.', glucoseCorrelation: null, glucoseSource: 'GlucoDex' }
    };
  }

  // SignalFrame(hrv).samples | rows[] | {text} → the per-measurement row array.
  function _hrvRowsFromInput(input) {
    if (input == null) return null;
    if (Array.isArray(input)) {
      /* ∅ — the THIRD filter on this path that drops the count rider (`:303` names the first,
         `:232` the second). `.filter()` returns a plain array, so a caller that hands `compute()`
         the very array `commitRows` counted into got `rowsDropped: null` back, while the app's own
         export of the same rows published the measurement. Carry the rider, under the same
         condition the other two use: a filter that removed a row moved the population under the
         count, and a count that no longer describes its population is `null`, never a 0. */
      var _kept = input.filter(function (r) {
        return r && _hrvStamped(r); // Number.isFinite: a null stamp is no stamp, as at the dated set below
      });
      var _inRider = /** @type {any} */ (input).rowsDropped;
      /** @type {any} */ (_kept).rowsDropped = _kept.length === input.length && _inRider ? _inRider : null;
      // The rows this filter removes travel beside the rows it keeps, so the export can count them.
      /** @type {any} */ (_kept).undatedRows = input.filter(function (r) {
        return r && typeof r === 'object' && !_hrvStamped(r);
      });
      /** @type {any} */ (_kept).columnsAbsent = /** @type {any} */ (input).columnsAbsent || null;
      /** @type {any} */ (_kept).rowsRepeated = /** @type {any} */ (input).rowsRepeated;
      return _hrvDistinctRows(_kept);
    }
    if (input.samples != null) return _hrvRowsFromInput(input.samples);
    if (input.rows != null) return _hrvRowsFromInput(input.rows);
    if (typeof input.text === 'string') return _hrvParseDistinctRows(input.text);
    return null;
  }

  // ═══ SELF-INGEST — reload HRVDex's OWN ganglior.node-export as a review-mode clinical VIEW
  // (SELF-INGEST-FOLLOWUPS · HRVDex enrich-first D2 path b). PURE + DOM-FREE: detect → own-node guard →
  // mark reviewMode → return provenance/kernel/measurements/events VERBATIM. Never recomputes, never
  // re-stamps. The enriched export carries the per-measurement `measurements[]` table, so the review view
  // renders the HRV dashboard from stored values (no re-derive, no tier upgrade). ═══
  function hrvLoadOwnExport(json) {
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export \u2014 drop a Welltory CSV, or HRVDex\u2019s own .json export.' };
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'HRVDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message: 'This is a ' + (node || 'non-HRVDex') + ' export \u2014 open it in ' + (node || 'its own node') + ', or drop it into the Integrator to fuse.'
      };
    var el = JSON.parse(JSON.stringify(json));
    el._fromExport = true;
    el._reviewMode = true;
    /* ∅ §6 — the former `((a && a.tMs) || 0)` key read a `t`-only event as 1970-01-01, so an
       event this path cannot place LED the reloaded timeline. The shared key rebuilds the stamp from
       this export's own `recording.startEpochMs` and keeps an unplaceable event last. */
    var evAll = Array.isArray(json.ganglior_events) ? DexClock.sortEventsByClock(json.ganglior_events, json.recording ? json.recording.startEpochMs : null) : [];
    return {
      ok: true,
      reviewMode: true,
      node: node,
      elements: [el],
      events: evAll,
      provenance: (json.schema && json.schema.provenance) || null,
      generated: (json.schema && json.schema.generated) || null,
      derivedFrom: (json.schema && json.schema.derivedFrom) || null,
      kernel: json.kernel || null,
      recording: json.recording || null,
      measurements: Array.isArray(json.measurements) ? json.measurements : null,
      scrubbed: !!(json.schema && json.schema.scrubbed),
      multiNight: false,
      raw: json
    };
  }

  // Public namespace — the headless surface the orchestrator + app + adapter reach.
  // biome-ignore lint/correctness/noInvalidUseBeforeDeclaration: a hoisted `var` reads as `undefined` here, never a dead zone — the idiom adopts the namespace the bundle may already have defined
  var HRVDex = typeof HRVDex !== 'undefined' && HRVDex ? HRVDex : {};
  HRVDex.compute = function (input, opts) {
    opts = opts || {};
    var rows = _hrvRowsFromInput(input);
    if (!rows || !rows.length) return null;
    return hrvBuildNodeExport(rows, opts);
  };
  HRVDex.parseRows = _hrvParseDistinctRows;
  // Headless derivation surface (DEEP-AUDIT-2026-07-11 §3/§4): derive the d_* columns on caller-supplied
  // rows without touching app state, so both runners can gate the spectral presence-gates + the unit-guarded
  // MxDMn/MeanRR ratio directly. Also exposes the node-export→row seeding the ECGDex/Ganglior ingest uses.
  HRVDex.derive = function (rows) {
    computeDerived(rows);
    return rows;
  };
  HRVDex.rowFromNodeExport = function (env) {
    var s = _envToSeed(env);
    return s ? _rowFromSeed(s) : null;
  };
  HRVDex.eventsFromRows = hrvEventsFromRows;
  HRVDex.withheldFromRows = hrvWithheldFromRows;
  HRVDex.buildNodeExport = hrvBuildNodeExport;
  HRVDex.loadOwnExport = hrvLoadOwnExport; // SELF-INGEST reload (review-mode clinical view)
  // scrub-for-sharing → the SHARED dexScrubExport (D1); lazy delegate, co-load order irrelevant.
  HRVDex.scrubExport = function (env) {
    if (typeof DexExport !== 'undefined' && DexExport && typeof DexExport.scrubExport === 'function') return DexExport.scrubExport(env);
    if (typeof dexScrubExport === 'function') return dexScrubExport(env);
    // No scrub, no export: the full envelope must not leave under the name of a scrubbed one.
    throw new Error('HRVDex export refused: the shared scrub did not load.');
  };

  // ── public namespace (always) ──
  root.HRVDex = HRVDex;

  // ── app back-compat: re-export the bare DSP globals UNLESS co-loaded namespaced ──
  // ESM-MIGRATION Phase 4: the bare-helper surface, exposed ON the namespace so the ESM UI
  // modules destructure it explicitly (const { … } = window.HRVDex._bare) instead of depending
  // on the bare-global spray below — which now serves ONLY the non-namespaced classic realms
  // (the test suite + the six workers, a deliberate test-access surface, not debt).
  var BARE = {
    tzOffset,
    _ckP2,
    _ckNumEpoch,
    _ckZoneMin,
    _ckDMY,
    parseTimestamp,
    fmtClock,
    fmtDate,
    fmtDateTime,
    utcDayKey,
    _dayWindow,
    _hrvParseSummaryRows,
    parseCSV,
    HRV_STORE_KEY,
    HRV_SEED_FIELDS,
    HRV_PROV_FIELDS,
    HRV_VALUE_FIELDS,
    HRV_VALUE_REASONS,
    HRV_MIN_BEATS,
    HRV_PNN50_REASONS,
    HRV_PROV_REASONS,
    _hrvValidityBlock,
    _hrvNum,
    _hrvSig,
    _seedFromRow,
    _rowFromSeed,
    persistHRVRows,
    _persistNote,
    restoreHRVRows,
    commitRows,
    _hrvRefreshChrome,
    _envToSeed,
    _hrvMergeRows,
    ingestGangliorJSON,
    computeDerived,
    _hrvIsAllNight,
    _hrvStatKind,
    HRV_STAT_KINDS,
    _hrvAtRest,
    mean,
    std,
    pearsonCorr,
    linRegSlope,
    slopeDirection,
    smooth,
    getFilteredRows,
    _calendarSpanDays,
    computeCAMQ,
    camqSympMeasured,
    camqParaCount,
    _hrvClockS,
    hrvEventsFromRows,
    hrvWithheldFromRows,
    hrvBuildNodeExport,
    _hrvRowsFromInput,
    _hrvUpdateExportHint,
    hrvLoadOwnExport
  };
  HRVDex._bare = BARE;
  // DSP→UI hook injection (FOLLOWUPS-II item 3): the co-loaded UI modules register their
  // setStatus/rerender/setProgress/getProfile/inferFromData/calcVo2Cat here instead of the DSP
  // reaching them as bare page globals. Headless callers (compute/tests) never register, so the
  // no-op/{} defaults hold and the export is byte-identical.
  HRVDex.setHooks = setHooks;
  HRVDex.getHooks = getHooks;
  // mutable cross-file state, namespace-proxied — the DSP closure owns these; hrvdex-app
  // bridges the window properties on its own page (the guarded window proxies below keep
  // serving the non-namespaced classic realms).
  Object.defineProperty(HRVDex, 'allRows', {
    configurable: true,
    get: function () {
      return allRows;
    },
    set: function (v) {
      allRows = v;
      /* ∅ — an outside assignment replaces the population, so the accumulated drop count no longer
         describes it. A count that belongs to a different population is worse than no count. */
      droppedAcc = null;
      columnsAcc = null;
    }
  });
  Object.defineProperty(HRVDex, 'windowDays', {
    configurable: true,
    get: function () {
      return windowDays;
    },
    set: function (v) {
      windowDays = v;
    }
  });
  Object.defineProperty(HRVDex, 'charts', {
    configurable: true,
    get: function () {
      return charts;
    },
    set: function (v) {
      charts = v;
    }
  });

  // ESM-MIGRATION-FOLLOWUPS-II items 1-2: the bare-global back-compat spray was REMOVED. Every realm is
  // now namespaced — the app page sets __DEX_NAMESPACED__ and destructures `HRVDex._bare`, the test
  // runner co-loads namespaced, and the workers set __DEX_NAMESPACED__. Nothing consumes a bare `HRVDex`
  // helper or bare allRows/windowDays/charts any more, so neither the `Object.assign(root, BARE)` spray
  // nor its mutable-state proxies are emitted.
})(/** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this));

// ESM-MIGRATION (deep-3 fan-out): dsp is now a DUAL-MODE module. The IIFE above still attaches
// window.HRVDex (the external node API + every classic co-load consumer — the orchestrators and
// both test runners, which classic-load this file via tools/build-core.js `classicify`) and, when
// not namespaced, the bare-global back-compat spray for the classic UI. This re-export lets the
// owned ESM bundle's hrvdex-app.js import edge replace the script-tag-order convention.
export const HRVDex = window.HRVDex;
