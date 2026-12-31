/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   GlucoDex · DSP  (glucodex-dsp.js)
   ────────────────────────────────────────────────────────────────────────
   One signal: continuous glucose (CGM). Robust CSV ingest + the full glycemic
   math: core metrics (mean/GMI/eA1c/SD/CV/TIR), variability suite
   (MAGE/CONGA/MODD/GVP/J-index/LBGI/HBGI), pattern detection (dawn / nocturnal
   hypo / unannotated excursions), AGP percentile aggregation, and a realistic
   synthetic CGM generator. 100% local — nothing leaves the browser.
   Math is ALWAYS on the full cleaned series; decimation is render-only.
   Exposes window.GLUDSP.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  const MGDL_PER_MMOL = 18.018;

  // ─── small stats helpers (avoid spread on large arrays) ───────────────────────
  /* §∅ (GX-1, G6) — the mean of no finite member is NOT 0. A caller that passed an empty list
     used to read a glucose of 0 mg/dL, which is a reading no sensor can report, and `isFinite(0)`
     cannot tell it from a measured one downstream. Every call site in this file guards on length
     before it spends the value (`std` tolerates the null: its own loop never runs over an empty
     list, so it returns 0 for a spread it could not measure, as before). */
  function mean(a) {
    let s = 0,
      n = 0;
    for (let i = 0; i < a.length; i++) {
      if (isFinite(a[i])) {
        s += a[i];
        n++;
      }
    }
    return n ? s / n : null;
  }
  /* The mean of a list the caller has already proved non-empty. Every call site below guards on
     `length` one line above, and `mean` now answers an empty list with null (G6), so this states
     the guard the type checker cannot see instead of spreading a cast over ten call sites. */
  function meanOf(a) {
    return /** @type {number} */ (mean(a));
  }
  function std(a, m) {
    if (m == null) m = mean(a);
    let s = 0,
      n = 0;
    for (let i = 0; i < a.length; i++) {
      if (isFinite(a[i])) {
        s += (a[i] - m) * (a[i] - m);
        n++;
      }
    }
    return n > 1 ? Math.sqrt(s / (n - 1)) : 0;
  }
  function quantile(sorted, q) {
    if (!sorted.length) return null;
    const i = (sorted.length - 1) * q,
      lo = Math.floor(i),
      hi = Math.ceil(i);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }
  /* §∅ — a percentile over a population that holds censored cells (Residue
     `2026-12-02-glucodex-p10-stays-numeric-under-censored-lows`). A `Low` cell lies below every
     numeric reading and a `High` cell above every one, so they rank at the two ends of the
     population even though they carry no value. The rank runs over all of them; a percentile
     whose interpolation touches a censored cell is unknowable and reads `null`. With no censored
     cell this is `quantile` exactly. */
  function censoredQuantile(sorted, nBelow, nAbove, q) {
    if (!nBelow && !nAbove) return quantile(sorted, q);
    if (!sorted.length) return null;
    const N = nBelow + sorted.length + nAbove;
    const i = (N - 1) * q,
      lo = Math.floor(i),
      hi = Math.ceil(i);
    if (lo < nBelow || hi > nBelow + sorted.length - 1) return null;
    const a = sorted[lo - nBelow],
      b = sorted[hi - nBelow];
    return lo === hi ? a : a + (b - a) * (i - lo);
  }
  /* The keys of a percentile set that the censored ends refused, each under the end that refused
     it. `qs` maps a key to its quantile. `null` when no censored cell exists or none reached a rank. */
  function _pctRefused(qs, nNum, nBelow, nAbove) {
    if ((!nBelow && !nAbove) || !nNum) return null;
    const N = nBelow + nNum + nAbove;
    const below = [],
      above = [];
    for (const k of Object.keys(qs)) {
      const i = (N - 1) * qs[k];
      if (Math.floor(i) < nBelow) below.push(k);
      else if (Math.ceil(i) > nBelow + nNum - 1) above.push(k);
    }
    return below.length || above.length ? { below, above, reason: 'censored-rank' } : null;
  }
  function median(a) {
    const s = [...a].filter(isFinite).sort((x, y) => x - y);
    return quantile(s, 0.5);
  }
  function round(v, d = 1) {
    return v == null || !isFinite(v) ? null : +v.toFixed(d);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  CSV PARSE — Lingo/Libre/Dexcom-style. Comma/semicolon/tab.
  //  First col = local timestamp (often with trailing ±HH:MM tz offset).
  //  A measurement column = mg/dL or mmol/L (auto). Returns raw rows.
  // ════════════════════════════════════════════════════════════════════════
  /* ════ CANONICAL CLOCK · CLOCK-UNIFY (duplicated locally per app) ═══════════
   tMs = floating wall-clock ms: the recording's LOCAL civil time encoded as if
   it were UTC. ALWAYS read back via getUTC* getters. Viewer-timezone-independent.
   parseTimestamp(s) returns a Number (tMs) here to keep GlucoDex's numeric callers;
   _ckParse exposes { tMs, offsetMin }. See CLOCK-UNIFY-BRIEF.md §1/§2d. */
  function tzOffset(instantMs) {
    return new Date(instantMs).getTimezoneOffset() * 60000;
  }
  /* The plausible floating-epoch window, 1973-03-03 to 2096-10-02. `_ckNumEpoch` carried the two
     numbers as bare literals, and CKE-1 gave them a name, because `_gluEvSortKey` now reads the same
     window. `clock.js` and `dex-export.js` hold their own copies of the pair (CLAUDE.md §✅). */
  var _GLU_EPOCH_MIN_MS = 1e11,
    _GLU_EPOCH_MAX_MS = 4e12;
  function _ckNumEpoch(n) {
    if (!isFinite(n)) return null;
    if (n < _GLU_EPOCH_MIN_MS) n = n * 1000; // 10-digit (or smaller) → seconds → ms
    if (n < _GLU_EPOCH_MIN_MS || n > _GLU_EPOCH_MAX_MS) return null;
    var off = tzOffset(n);
    /* §1: a numeric epoch states no zone, so it is granted no `offsetMin`. The node-local copy carried
       the same host-offset defect as `clock.js`, and the two sites move together. */
    return { tMs: n - off, offsetMin: null };
  }
  function _ckZoneMin(z) {
    var zs = z.replace(':', '');
    var sign = zs[0] === '-' ? -1 : 1;
    return sign * (parseInt(zs.slice(1, 3), 10) * 60 + parseInt(zs.slice(3, 5), 10));
  }
  /* Contract §3 — decide day vs month from the first two slash fields.
     `locked` (from _ckResolveDMY) means the ORDER WAS PROVEN FOR THIS FILE: apply it unconditionally so
     a single row can no longer flip the order mid-file; a row the lock cannot explain (its month field
     lands outside 1..12) is a contradiction → null, never a guess. Unlocked keeps the historical
     per-call behavior. Mirrors clock.js _ckDMY (GlucoDex is a deliberate node-local Clock variant). */
  function _ckDMY(a, b, preferDMY, locked) {
    if (locked) {
      var ld = preferDMY ? a : b,
        lmo = preferDMY ? b : a;
      return lmo >= 1 && lmo <= 12 && ld >= 1 && ld <= 31 ? { d: ld, mo: lmo } : null;
    }
    if (a > 12) return { d: a, mo: b };
    if (b > 12) return { d: b, mo: a };
    return preferDMY ? { d: a, mo: b } : { d: b, mo: a };
  }
  /* The two shapes whose first two fields are a day and a month in an order the file must prove: a date
     with a time, and a bare date. LibreView writes the date with hyphens or slashes and the time in 12 or
     24 hours, by the settings of the account, so the separator is either one, the same on both sides.
     `_ckResolveDMY`, `_ckParse`, `_ckDateOnly` and `_ckIsSlashOrder` all read these two, so a form that
     parses is always a form that votes on the order and that a contradictory file refuses. */
  var _CK_DAY_TIME_RE = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AP])M)?$/i;
  var _CK_DAY_RE = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})$/;
  /* A 12-hour clock: 12 AM is hour 0 and 12 PM is hour 12. An hour outside 1 to 12 beside AM or PM is no
     time, so it returns -1, which `_ckMk` refuses. With no AM or PM the hour passes as written. */
  function _ckHour(h, half) {
    if (!half) return h;
    if (h < 1 || h > 12) return -1;
    return (h % 12) + (half.toUpperCase() === 'P' ? 12 : 0);
  }
  /* Contract §3, the FILE-LEVEL lock: "Any row with day-component > 12 ⇒ file is unambiguous; lock that
     order for the whole file … Never switch order mid-file." Scan every stamp ONCE: a 1st field > 12
     PROVES DMY, a 2nd field > 12 PROVES MDY; both ⇒ the file contradicts itself ⇒ `contradictory`,
     and the caller passes that on as `dmyContradictory` so each slash stamp refuses (GQ-1 F1);
     neither ⇒ genuinely ambiguous ⇒ pref, unlocked. Only the two
     ambiguous CGM slash shapes carry DMY/MDY ambiguity. Local port of clock.js resolveDMY.
     `nOpen` is the count of stamps that the two orders read as two different dates. It is above 0 only
     when the file does not prove the order, so it is the count of dates that rest on the preference alone.

     THE MIDNIGHT RULE (Contract §3, owner 2026-12-26). When no day is above 12, two neighbour stamps on
     two dates can still prove the order: in one order they are minutes apart across midnight, and in the
     other they are a month apart. A file whose crossings prove both orders is `contradictory` too. A stamp
     with no time never votes, because it has no midnight to cross. */
  function _ckResolveDMY(rawStamps, preferDMY) {
    var pref = preferDMY !== false,
      sawDMY = false,
      sawMDY = false,
      crossDMY = false,
      crossMDY = false,
      prev = /** @type {{ s: string, a: number, b: number } | null} */ (null),
      nOpen = 0;
    var RE_A = /^(\d{1,2}):(\d{2}):(\d{2})\s+(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
    /* DEEP-AUDIT-II §5.5 — a BARE date carries the same day/month evidence as a stamped one, and the
       nutrition date column has no time at all (Cronometer's daily-summary export). Without this the
       resolver saw ZERO evidence on such a file and returned unlocked, leaving every row to guess its
       own order. Adding a pattern can only ADD evidence — it can never unlock a file the timed
       patterns already locked — and CGM stamps always carry a time, so that path is untouched. */
    var list = rawStamps || [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var before = prev;
      prev = null; // a cell that is no slash stamp breaks the pair: only neighbours may vote
      if (typeof s !== 'string') continue;
      s = s.trim().replace(/^["']|["']$/g, '');
      var a = null,
        b = null;
      var mA = s.match(RE_A);
      var mC = mA ? null : s.match(_CK_DAY_TIME_RE);
      var mD = mA || mC ? null : s.match(_CK_DAY_RE); // §5.5 — bare date (nutrition daily rows)
      if (mA) {
        a = +mA[4];
        b = +mA[5];
      } else if (mC) {
        a = +mC[1];
        b = +mC[3];
      } else if (mD) {
        a = +mD[1];
        b = +mD[3];
      } else continue;
      if (a > 12) sawDMY = true;
      if (b > 12) sawMDY = true;
      if (a !== b && a >= 1 && a <= 12 && b >= 1 && b <= 12) nOpen++;
      if (sawDMY && sawMDY) break;
      prev = { s: s, a: a, b: b };
      if (before && (before.a !== a || before.b !== b)) {
        if (_ckCrossesMidnight(before.s, s, true)) crossDMY = true;
        if (_ckCrossesMidnight(before.s, s, false)) crossMDY = true;
      }
    }
    if (sawDMY && sawMDY) return { dmy: pref, locked: false, contradictory: true, nOpen: 0 };
    if (sawDMY) return { dmy: true, locked: true, contradictory: false, nOpen: 0 };
    if (sawMDY) return { dmy: false, locked: true, contradictory: false, nOpen: 0 };
    if (crossDMY && crossMDY) return { dmy: pref, locked: false, contradictory: true, nOpen: 0 };
    if (crossDMY || crossMDY) return { dmy: crossDMY, locked: true, contradictory: false, nOpen: 0 };
    return { dmy: pref, locked: false, contradictory: false, nOpen };
  }
  /* Two neighbour stamps on two dates, read in ONE order: are they at most an hour apart? The export can
     be newest first, so the sign does not count. An hour is four steps of the slowest history a CGM app
     writes (15 min). A longer pause at midnight proves nothing, and the order stays an assumption. In the
     other order the same pair is about a month apart, so one pair can never prove both. */
  var _CK_MIDNIGHT_GAP_MS = 3600000;
  function _ckCrossesMidnight(s0, s1, dmy) {
    var o = { preferDMY: dmy, dmyLocked: true };
    var p0 = _ckParse(s0, o),
      p1 = _ckParse(s1, o);
    return !!p0 && !!p1 && Math.abs(p1.tMs - p0.tMs) <= _CK_MIDNIGHT_GAP_MS;
  }
  /* The order of a file that proves none is an ASSUMPTION, and the reader must see it: 10, 11 and 12 April
     in a day-first file read as 4 October, 4 November and 4 December (Tern #27550). `null` when a stamp
     or a midnight proved the order, when no stamp needs one, and when each date reads the same in both orders. */
  function _ckAssumedOrder(order) {
    return order.nOpen > 0 ? { order: order.dmy ? 'day/month' : 'month/day', assumed: true, nStamps: order.nOpen } : null;
  }
  // Clock Contract §2.7 (DEEP-AUDIT-II §12.3) — Date.UTC SILENTLY ROLLS out-of-range components onto a
  // plausible WRONG instant (month 13 → next January, day 45/Feb 30/Apr 31 → next month, 25:99 → +1 day
  // 1 h 39 m), so a corrupt CGM stamp used to land on a wrong instant instead of an honest null. `_ckMk`
  // builds the floating tMs ONLY if every component is in range: the date must round-trip (rejects
  // month>12, day>31, Feb 30, Apr 31…) and the time must be 0–23 : 0–59 : 0–59 . 0–999. The ONE
  // legitimate overflow is ISO-8601 `24:00:00` (end-of-day) → next-day 00:00 (do not add a bare `h>23`
  // guard). Returns a number, or null on any out-of-range component. Mirrors clock.js `_ckMk` (GlucoDex
  // is a deliberate node-local Clock variant — do not force onto DexClock).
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
  function _ckParse(raw, opts) {
    opts = opts || {};
    var preferDMY = opts.preferDMY !== false;
    var dmyLocked = opts.dmyLocked === true; // set by _ckResolveDMY — order proven for this file
    /* GQ-1 F1 · the file proved BOTH day orders. `_ckResolveDMY` reported that as `contradictory`, and
       both callers dropped the flag, so each ambiguous row fell to the MDY preference while a row with a
       day above 12 read as DMY: one file, two orders (Clock Contract §3, never switch mid-file). With
       the flag set, the slash shapes refuse, as `clock.js` `parseTimestamp` does. A shape that carries
       its own order (ISO, an epoch) still parses. */
    var dmyContradictory = opts.dmyContradictory === true;
    if (raw == null) return null;
    if (typeof raw === 'number') return _ckNumEpoch(raw);
    var s = String(raw)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (!s) return null;
    var m;
    if (/^(?:\d{10}|\d{13})$/.test(s)) return _ckNumEpoch(parseInt(s, 10));
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?\s*(Z|[+-]\d{2}:?\d{2})$/);
    if (m) {
      var of = m[8] === 'Z' ? 0 : _ckZoneMin(m[8]);
      var _tz = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, m[7] ? +(m[7] + '00').slice(0, 3) : 0);
      return _tz == null ? null : { tMs: _tz, offsetMin: of };
    }
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?$/);
    if (m) {
      var _ti = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, m[7] ? +(m[7] + '00').slice(0, 3) : 0);
      return _ti == null ? null : { tMs: _ti, offsetMin: null };
    }
    // year first with a 12-hour clock, either separator: one date order, so the file has none to prove
    m = s.match(/^(\d{4})([/-])(\d{1,2})\2(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP])M$/i);
    if (m) {
      var _th = _ckMk(+m[1], +m[3] - 1, +m[4], _ckHour(+m[5], m[8]), +m[6], m[7] ? +m[7] : 0);
      return _th == null ? null : { tMs: _th, offsetMin: null };
    }
    m = s.match(/^(\d{1,2}):(\d{2}):(\d{2})\s+(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) {
      if (dmyContradictory) return null; // GQ-1 F1 — the file's day order cannot be resolved
      var dm = _ckDMY(+m[4], +m[5], preferDMY, dmyLocked);
      if (!dm) return null; // row contradicts the file's proven order → honest null
      var _to = _ckMk(+m[6], dm.mo - 1, dm.d, +m[1], +m[2], +m[3]);
      return _to == null ? null : { tMs: _to, offsetMin: null };
    }
    m = s.match(_CK_DAY_TIME_RE);
    if (m) {
      if (dmyContradictory) return null; // GQ-1 F1 — the file's day order cannot be resolved
      var dm2 = _ckDMY(+m[1], +m[3], preferDMY, dmyLocked);
      if (!dm2) return null; // row contradicts the file's proven order → honest null
      var _tw = _ckMk(+m[4], dm2.mo - 1, dm2.d, _ckHour(+m[5], m[8]), +m[6], m[7] ? +m[7] : 0);
      return _tw == null ? null : { tMs: _tw, offsetMin: null };
    }
    m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      var _ty = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
      return _ty == null ? null : { tMs: _ty, offsetMin: null };
    }
    return null;
  }
  function parseTimestamp(s) {
    var r = _ckParse(s, { preferDMY: false }); // CGM exports (Libre/Dexcom) are commonly MDY
    return r ? r.tMs : NaN;
  }
  /* GQ-1 F1 · the reason a contradictory file's slash stamp is refused, and the test for the shapes it
     binds: the three whose first two fields are a day and a month in an order the file must prove. */
  var DAY_ORDER_CONTRADICTORY = 'day-order-contradictory';
  function _ckIsSlashOrder(raw) {
    if (typeof raw !== 'string') return false;
    var s = raw.trim().replace(/^["']|["']$/g, '');
    return _CK_DAY_TIME_RE.test(s) || _CK_DAY_RE.test(s) || /^\d{1,2}:\d{2}:\d{2}\s+\d{1,2}\/\d{1,2}\/\d{4}$/.test(s);
  }

  /* DATE-ONLY → midnight UTC. DEEP-AUDIT-II §5.5.
     Deliberately NOT a branch in `_ckParse`. For a CGM reading a stamp without a time is a MISSING
     instant, and resolving it to midnight would fabricate one — the Clock Contract's "a missing stamp
     must be visible (null), never fabricated". For a nutrition DAILY row the cell genuinely denotes a
     DAY, not an instant, so midnight UTC is its honest anchor rather than an invention. Keeping the
     two apart means a future CGM parser cannot pick this up by accident.
     Every `_ckParse` branch requires a time component, so before this a date-only export parsed to
     null → NaN → `continue`, and EVERY row was skipped. Cronometer's daily-summary export has a Date
     column and no Time column, so that was the whole file: an empty nutrition panel, never an error. */
  function _ckDateOnly(raw, opts) {
    if (typeof raw !== 'string') return NaN;
    var s = raw.trim().replace(/^["']|["']$/g, '');
    var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) {
      // SIGNAL-PATH-AUDIT F1: this was the ONE stamp path in the file that skipped _ckMk, so a corrupt
      // date (2026-13-45, Feb 30) silently ROLLED onto a plausible wrong day and fed the meal↔glucose
      // join (Clock Contract §2.7). Route through the same round-trip every other path uses.
      var mk = _ckMk(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0);
      return mk == null ? NaN : mk;
    }
    m = s.match(_CK_DAY_RE);
    if (m) {
      var o = opts || {};
      if (o.dmyContradictory === true) return NaN; // GQ-1 F1 — the file's day order cannot be resolved
      var dm = _ckDMY(+m[1], +m[3], o.preferDMY, o.dmyLocked);
      if (!dm) return NaN; // row contradicts the file's proven order → honest NaN, never a guess
      var mk2 = _ckMk(+m[4], dm.mo - 1, dm.d, 0, 0, 0, 0); // same §2.7 round-trip on the MDY/DMY branch
      return mk2 == null ? NaN : mk2;
    }
    return NaN;
  }

  /* ── ∅ `Low` AND `High` ARE READINGS ────────────────────────────────────────────────────────
     A CGM writes the word instead of a number when glucose sits outside its measuring range. The
     reading has a stamp and a direction and no value, so it is CENSORED, which is neither a number
     nor an absence. The row parser dropped it as "not a number", and the grid then drew a line across
     the hole: thirty minutes of `Low` became a gap, and the file read 0 % below range (residue U-5 of
     the Muse hunt record, measured 2026-11-25 on `synthetic_glucodex_clarity_low.csv`). */
  function _gCensorSide(cell) {
    const w = String(cell == null ? '' : cell)
      .trim()
      .toLowerCase();
    return w === 'low' || w === 'lo' ? 'low' : w === 'high' || w === 'hi' ? 'high' : null;
  }

  function detectDelimiter(headerLine) {
    const counts = { ',': 0, ';': 0, '\t': 0 };
    for (const ch of headerLine) {
      if (ch in counts) counts[ch]++;
    }
    let best = ',',
      bn = -1;
    for (const k in counts) {
      if (counts[k] > bn) {
        bn = counts[k];
        best = k;
      }
    }
    return best;
  }

  /* ONE definition of a numeric cell, read by BOTH the column detector and the row parser. The two
     used to disagree: the detector demanded this shape, and the row parser called bare parseFloat.
     parseFloat('2026-05-10T00:00:00') is 2026, so a cell the detector would never count as numeric
     still became a glucose value of 2026 mg/dL whenever the column pick landed on a timestamp column
     (measured 2026-11-17 on a Clarity-shaped export: mean 2026.00 mg/dL over 60 readings). A consumer
     that accepts a number the detector would reject re-opens every column-pick defect one layer down,
     so the predicate lives in one place. */
  function _gNumCell(cell) {
    const raw = String(cell == null ? '' : cell);
    if (!/^[\s+-]*[\d.,]+\s*$/.test(raw)) return NaN; // not a number at all - never 0, never a guess
    const n = parseFloat(raw.replace(',', '.'));
    return isFinite(n) ? n : NaN;
  }

  /* A vendor event row that states a new sensor went on (Dexcom Clarity `Sensor Change`, `Sensor Start`). */
  const _SENSOR_CHANGE_RE = /sensor[\s_-]*(change|start|insert|replac)/i;

  /* The row that names the columns: the last row above the first reading with a time word and a glucose word or
     a glucose unit in two different cells. A title row stood above it in some exports, and the parser read the
     title as the header, so no column had a name. With no such row the first row keeps that part. */
  const _HEAD_TIME_RE = /time|date|stamp/i;
  const _HEAD_GLUCOSE_RE = /gluco|mg\s*\/\s*dl|mmol\s*\/\s*l/i;
  // a column that the file names as another quantity is never glucose, however well its numbers fit
  const _HEAD_OTHER_RE = /insulin|carb|ketone|\brate\b|\btrend\b|duration/i;
  // "Glucose and Trend" holds both, and the number in it is the glucose
  const _HEAD_WITH_TREND_RE = /(\band\b|[&+])\s*trend\b|\btrend\s*(\band\b|[&+])/i;
  const _headOther = (cell) => _HEAD_OTHER_RE.test(cell.replace(_HEAD_WITH_TREND_RE, ' '));
  const _headGlucose = (cell) => _HEAD_GLUCOSE_RE.test(cell) && !_headOther(cell);
  function headerCells(rows, delim) {
    let found = null;
    for (const line of rows) {
      const cells = line.split(delim).map((x) => x.trim().replace(/^["']|["']$/g, ''));
      if (cells.some((x) => isFinite(_gNumCell(x)) || _gCensorSide(x)) && cells.some((x) => isFinite(parseTimestamp(x)))) break;
      const t = cells.findIndex((x) => _HEAD_TIME_RE.test(x));
      if (t >= 0 && cells.some((x, c) => c !== t && _headGlucose(x))) found = cells;
    }
    return found || (rows[0] || '').split(delim).map((x) => x.trim().replace(/^["']|["']$/g, ''));
  }

  /* A finger-stick value that a person typed in to calibrate the sensor. Dexcom Clarity writes it in the
     glucose column with the event type `Calibration`. Only a column whose header names a type or an event says
     what a row is: a note with the words "finger stick" stands beside a true sensor reading. */
  const _CALIBRATION_RE = /^(calibration|finger[\s-]?stick)$/i;
  const _typeColumns = (head) => head.map((x, c) => (/type|event/i.test(x) && !/note|comment/i.test(x) ? c : -1)).filter((c) => c >= 0);
  const _isCalibrationRow = (cells, typeCols) => typeCols.some((c) => _CALIBRATION_RE.test((cells[c] || '').trim().replace(/^["']|["']$/g, '')));

  // Find which column is the glucose value & which is the timestamp.
  function locateColumns(rows, delim) {
    // Scan up to ~40 rows; a glucose column is mostly numeric in a physiologic band,
    // a timestamp column parses as a date.
    const sample = rows.slice(0, Math.min(rows.length, 60));
    const ncol = Math.max(...sample.map((r) => r.split(delim).length));
    const headCells = headerCells(sample, delim);
    let tsCol = -1,
      gCol = -1,
      gScore = -1;
    for (let c = 0; c < ncol; c++) {
      let dateHits = 0,
        numHits = 0,
        intHits = 0,
        atFloor = 0,
        inBand = 0,
        censHits = 0,
        total = 0;
      /* SERIAL-INTEGER DETECTION (DEEP-AUDIT-VI F6). Dexcom Clarity's first column is a row
         counter (Index = 1, 2, 3, …) whose values sit inside the [2, 600] "physiologic" band for
         the whole 60-row sample — so it scored within ONE hit of the real glucose column, and a
         single non-numeric glucose cell (the "Low" Clarity writes for below-range readings)
         flipped the pick to it: every headline metric was then computed on ROW NUMBERS, silently.
         A column whose numeric cells are all integers advancing by exactly ±1 is a counter, not a
         measurement — it is disqualified from glucose candidacy outright rather than down-scored,
         because no amount of in-band coverage makes a serial index a glucose series. */
      let prevNum = null,
        stepSign = 0,
        serial = true;
      for (const line of sample) {
        const cells = line.split(delim);
        if (c >= cells.length) continue;
        const cell = (cells[c] || '').trim().replace(/^["']|["']$/g, '');
        if (!cell) continue;
        total++;
        if (isFinite(parseTimestamp(cell)) && /[:\-/]/.test(cell) && cell.length >= 8) dateHits++;
        if (_gCensorSide(cell)) censHits++;
        const num = _gNumCell(cell);
        if (isFinite(num)) {
          numHits++;
          if ((num >= 2 && num <= 30) || (num >= 30 && num <= 600)) inBand++;
          if (num >= 2) atFloor++;
          if (Number.isInteger(num)) intHits++;
          if (prevNum !== null) {
            const st = num - prevNum;
            if (Math.abs(st) !== 1 || (stepSign !== 0 && st !== stepSign)) serial = false;
            else stepSign = st;
          }
          prevNum = num;
        }
      }
      if (total < 3) continue;
      if (dateHits / total > 0.6 && tsCol < 0) tsCol = c;
      // A counter never reads `Low`: a column with a censored cell is a measurement, however even its steps.
      const serialCol = serial && numHits >= 5 && intHits === numHits && !censHits;
      if (serialCol) continue; // a row counter can be a fine tsCol tiebreak-loser, never the glucose
      /* Prefer the numeric column with the most physiologic in-band hits (not the date). A header
         cell naming glucose outranks band statistics (+1 exceeds the whole sc range): the vendor
         DECLARED the column, and the declaration cannot be outvoted by a lucky integer column —
         but only a column that is still mostly numeric may claim the bonus, so a text column
         with a glucose-ish header cannot win. */
      if (_headOther(headCells[c] || '')) continue;
      const gHead = _headGlucose(headCells[c] || '');
      /* A `Low` or `High` cell is a reading (`_gCensorSide`), so it counts toward the share that makes
         a column the glucose column: a file that opens on two hours of `Low` is still a CGM file, and
         the 60 % bar over numbers alone refused it whole. Three numbers stay a floor, so a column of
         alert words is never a series. */
      const readHits = numHits + censHits;
      const sc = (inBand + censHits) / total - dateHits / total + (gHead ? 1 : 0);
      /* A column with no cell at the band floor (2) and no censored cell holds no glucose reading. A Libre
         export with a blank glucose column left only the all-zero `Record Type` column, and it won on
         sc 0 > -1. The parser then refused each 0 and named zero readings, not the absent column (Tern
         batch 100 F3). The floor is the low edge of the band, not the band itself: the band ranks the
         columns and never vetoes one, so an all-high column stays a candidate. A glucose header still
         claims the column, because the vendor declared it. */
      const anyReading = atFloor + censHits > 0 || gHead;
      if (numHits >= 3 && readHits / total > 0.6 && anyReading && sc > gScore) {
        gScore = sc;
        gCol = c;
      }
    }
    /* ABSENCE IS NULL (CLAUDE.md §∅). These two lines used to read `if (tsCol < 0) tsCol = 0;` and
       `if (gCol < 0) gCol = 1;` - an absence answered with a column INDEX. When no column cleared the
       60 % bar the parser read column 1 as glucose. On a Clarity-shaped export whose glucose
       cells mostly held words (35 % numeric in the probe) column 1 is the TIMESTAMP, so every
       reading parsed to the year and the analysis published a mean of 2026 mg/dL over 60 readings
       (measured 2026-11-17). A column pick has no sensible default: either the file names the column
       or this parser cannot read the file. Name the absence and let the caller refuse.
       `sample.length < 3` is its own reason, because 'no glucose column' over two rows is a verdict
       about a population too small to decide - an examined-nothing answer wearing a finding's words. */
    const gName = gCol < 0 ? '' : headCells[gCol] || '';
    const typeCols = _typeColumns(headCells);
    if (sample.length < 3) return { tsCol, gCol, gName, typeCols, reason: 'too-few-rows-to-locate-columns' };
    const miss = (tsCol < 0 ? ['timestamp'] : []).concat(gCol < 0 ? ['glucose'] : []);
    return { tsCol, gCol, gName, typeCols, reason: miss.length ? miss.join('-and-') + '-column-not-found' : null };
  }

  function parseCSV(text) {
    const lines = text.split(/\r?\n/);
    // drop fully blank lines
    const nonEmpty = lines.filter((l) => l.trim().length);
    if (nonEmpty.length < 2) throw new Error('File has too few rows to be a CGM export.');
    // a title with no separator in it says nothing about the separator
    const delim = detectDelimiter(nonEmpty.find((l) => /[,;\t]/.test(l)) || nonEmpty[0]);
    const { tsCol, gCol, gName, typeCols, reason: colReason } = locateColumns(nonEmpty, delim);
    /* A named refusal, never a borrowed column (CLAUDE.md §∅ - a discontinuity refuses). The reason
       travels on the Error, so a caller reads it without parsing prose; the message is what the reader
       sees, and it names the pair this parser needs. */
    if (colReason) {
      const why =
        colReason === 'too-few-rows-to-locate-columns'
          ? 'GlucoDex needs at least 3 rows to decide which column is which'
          : colReason === 'glucose-column-not-found'
            ? 'no column holds mostly glucose readings'
            : colReason === 'timestamp-column-not-found'
              ? 'no column holds mostly readable timestamps'
              : 'no column holds mostly glucose readings, and none holds mostly readable timestamps';
      const err = /** @type {Error & { reason?: string }} */ (
        new Error(
          'This export names no timestamp + glucose column pair GlucoDex can read: ' + why + '. GlucoDex refuses the file rather than read another column as glucose (reason: ' + colReason + ').'
        )
      );
      err.reason = colReason;
      throw err;
    }

    // Contract §3 file-level DMY/MDY lock: pre-scan the timestamp column ONCE so a single day>12 row
    // fixes the order for the WHOLE file (a European DMY Libre export can no longer let ambiguous rows
    // silently flip to the MDY default mid-file). preferDMY:false = the CGM tiebreaker (Libre/Dexcom MDY).
    /* GZ-1 F1 · ONLY A LINE THE ROW LOOP KEEPS MAY PROVE THE ORDER (Tern batch 247). This scan read
       the stamp cell of every non-empty line. On an MDY file no reading can prove DMY, because a
       month never exceeds 12, so the one line that could was a line the loop below never reads as
       a sample: a note, a metadata cell, a text row. One such line with a first field above 12
       locked the file to DMY, moved every ambiguous reading by up to 11 months, and left all four
       `rowsDropped` counters at 0. The vote now belongs to the two row types the loop places: a
       reading (a number or Low/High) and a declared sensor change.
       A calibration row holds a number too, but the loop leaves it out, so it has no vote (Tern #29950).
       One such row past a midnight could turn the file to the other order, or make it contradict itself. */
    const tsStamps = [];
    for (const line of nonEmpty) {
      const cells = line.split(delim);
      if (gCol >= cells.length || tsCol >= cells.length) continue;
      const gRaw0 = (cells[gCol] || '').trim().replace(/^["']|["']$/g, '');
      const isReading = (isFinite(_gNumCell(gRaw0)) || !!_gCensorSide(gRaw0)) && !_isCalibrationRow(cells, typeCols);
      if (isReading || (!gRaw0 && _SENSOR_CHANGE_RE.test(line))) tsStamps.push((cells[tsCol] || '').trim());
    }
    const dmyOrder = _ckResolveDMY(tsStamps, false);
    // GQ-1 F1 · a file that proves both orders has no order: its slash stamps refuse, and `rowsDropped.dayOrder` counts them.
    const dmyContradictory = dmyOrder.contradictory === true;
    const tsOpts = { preferDMY: dmyOrder.dmy, dmyLocked: dmyOrder.locked, dmyContradictory };

    const T = [],
      V = [],
      censored = /** @type {{ tMs: number, side: string }[]} */ ([]);
    /* `rowsDropped` counts what this parser read and could not use: a glucose cell that holds text
       other than Low/High, and a reading whose stamp it cannot place. An EMPTY glucose cell is a
       different row type (a meal or insulin event), so it is not counted, and neither is the text
       above the first reading, which is the header block.
       GQ-1 · `dayOrder` counts a reading refused because the file proved both day orders (F1). It is not
       in `stamp`, because the stamp is well formed and the file is what failed. `change` counts a
       sensor-change row whose stamp did not parse, for either cause (F3): that row declared a wear
       boundary, and the wear pass never hears of it. */
    const rowsDropped = /** @type {{ value: number, stamp: number, dayOrder: number, change: number, calibration?: number }} */ ({ value: 0, stamp: 0, dayOrder: 0, change: 0 });
    /* GS-1 · a sensor-change row has an empty glucose cell, like a meal row, so it used to vanish with them.
       The file DECLARES that wear boundary, so the parser keeps its stamp and `detectSessions` splits there. */
    const declaredChanges = [];
    /* GZ-1 F2 · THE STATED ZONE OF EACH PLACED ROW (Tern batch 247, Kestrel #13323). `_ckParse` keeps
       the zone a stamp states in `offsetMin`, and this loop read `tMs` only. Across a daylight
       saving change the civil clock repeats or skips an hour, so two readings an hour apart share
       one `tMs`, or two readings 5 minutes apart sit 65 minutes apart. A change of stated offset
       inside one file is a CLOCK SEAM (owner ruling 2026-09-17: a discontinuity refuses). The rows
       keep their values and their floating stamps. The parser records the seam and counts the
       stamps that two readings share, and `perDay` refuses the day the seam sits in. */
    const stated = /** @type {{ tMs: number, offsetMin: number }[]} */ ([]);
    let started = false;
    for (const line of nonEmpty) {
      const cells = line.split(delim);
      if (gCol >= cells.length) continue;
      const gRaw = (cells[gCol] || '').trim().replace(/^["']|["']$/g, '');
      const g = _gNumCell(gRaw);
      const side = _gCensorSide(gRaw);
      if (!isFinite(g) && !side) {
        if (started && gRaw) rowsDropped.value++;
        if (!gRaw && _SENSOR_CHANGE_RE.test(line)) {
          const dp = _ckParse((cells[tsCol] || '').trim(), tsOpts);
          if (dp && isFinite(dp.tMs)) declaredChanges.push(dp.tMs);
          else rowsDropped.change++;
        }
        continue; // header / non-numeric / a cell that is not a number at all
      }
      // the field is there only in a file that holds such a row
      if (_isCalibrationRow(cells, typeCols)) {
        rowsDropped.calibration = (rowsDropped.calibration || 0) + 1; // absence-ok: a tally starts at 0
        continue;
      }
      const tRaw = (cells[tsCol] || '').trim();
      const tParsed = _ckParse(tRaw, tsOpts); // file-locked order (not the per-row parseTimestamp default)
      const ms = tParsed ? tParsed.tMs : NaN;
      if (!isFinite(ms)) {
        if (dmyContradictory && _ckIsSlashOrder(tRaw)) rowsDropped.dayOrder++;
        else rowsDropped.stamp++;
        continue; // need a timestamp to place the sample
      }
      started = true;
      if (tParsed && tParsed.offsetMin != null && isFinite(tParsed.offsetMin)) stated.push({ tMs: ms, offsetMin: tParsed.offsetMin });
      if (side) {
        censored.push({ tMs: ms, side });
        continue;
      }
      T.push(ms);
      V.push(g);
    }
    censored.sort((a, b) => a.tMs - b.tMs);
    /* GQ-1 F1 · the refusal names its cause. Without this arm a file whose every stamp is a slash stamp
       fell to the message below, which asks whether the file is a CGM export at all. */
    if (T.length < 10 && rowsDropped.dayOrder > 0) {
      const errOrder = /** @type {Error & { reason?: string, rowsDropped?: object }} */ (
        new Error(
          'This export proves both day orders: one part can only be day/month and another part can only be month/day. GlucoDex refused ' +
            rowsDropped.dayOrder +
            ' reading(s) whose date it cannot order, and ' +
            T.length +
            ' remain, which is under the 10 it needs (reason: ' +
            DAY_ORDER_CONTRADICTORY +
            ').'
        )
      );
      errOrder.reason = DAY_ORDER_CONTRADICTORY;
      errOrder.rowsDropped = rowsDropped;
      throw errOrder;
    }
    if (T.length < 10 && rowsDropped.calibration) {
      const errStick = /** @type {Error & { reason?: string, rowsDropped?: object }} */ (
        new Error(
          'This export holds ' +
            rowsDropped.calibration +
            ' finger-stick or calibration values, and GlucoDex does not read those as sensor readings. ' +
            T.length +
            ' sensor readings remain, which is under the 10 it needs (reason: finger-stick-only).'
        )
      );
      errStick.reason = 'finger-stick-only';
      errStick.rowsDropped = rowsDropped;
      throw errStick;
    }
    if (T.length < 10) throw new Error('Parsed only ' + T.length + ' valid readings — is this a CGM CSV with a timestamp + glucose column?');

    // sort by time (vendors sometimes export newest-first)
    const idx = T.map((_, i) => i).sort((a, b) => T[a] - T[b]);
    const Ts = idx.map((i) => T[i]),
      Vs = idx.map((i) => V[i]);

    /* GZ-1 F2 · the seams, read in the order of the real instants. The instant is used HERE ONLY, to
       find where the stated offset changes: the output stays on floating `tMs` (Clock Contract §1).
       `tMs` on a seam is the civil stamp of the first row under the new offset. `stepMin` is the
       jump of the civil clock: negative when an hour repeats, positive when the clock skips one. */
    const byInstant = stated.slice().sort((a, b) => a.tMs - a.offsetMin * 60000 - (b.tMs - b.offsetMin * 60000));
    const clockSeams = [];
    for (let q = 1; q < byInstant.length; q++) {
      const p0 = byInstant[q - 1],
        p1 = byInstant[q];
      if (p1.offsetMin !== p0.offsetMin) clockSeams.push({ tMs: p1.tMs, fromOffsetMin: p0.offsetMin, toOffsetMin: p1.offsetMin, stepMin: p1.offsetMin - p0.offsetMin, reason: 'clock-seam' });
    }
    /* The stamps two readings share. `total` counts each reading that repeats the stamp of an
       earlier one. `atSeam` counts those of them that sit inside the hour a seam repeats, and the
       rest carry no cause this parser can name. 0 says the parser looked and found none. */
    let dupTotal = 0,
      dupAtSeam = 0;
    for (let q = 1; q < Ts.length; q++) {
      if (Ts[q] !== Ts[q - 1]) continue;
      dupTotal++;
      for (const sm of clockSeams) {
        if (sm.stepMin < 0 && Ts[q] >= sm.tMs && Ts[q] < sm.tMs - sm.stepMin * 60000) {
          dupAtSeam++;
          break;
        }
      }
    }
    const duplicateStamps = { total: dupTotal, atSeam: dupAtSeam, unexplained: dupTotal - dupAtSeam };

    // unit auto-detect: physiologic mmol/L sit ~3–22; mg/dL ~50–400. Median<30 ⇒ mmol/L.
    const med = median(Vs);
    let unit = 'mg/dL',
      vals = Vs;
    /* The unit that the file declares for the column decides where the values allow both. A median of 32 is a
       very high glucose in mmol/L; as mg/dL it is under the range of each CGM, which starts at 40. */
    if (med < 30 || (med < 40 && /mmol/i.test(gName))) {
      unit = 'mmol/L';
      vals = Vs.map((v) => v * MGDL_PER_MMOL);
    } // normalise everything to mg/dL internally

    return {
      tMs: Ts,
      vMgdl: vals,
      unit,
      t0Ms: censored.length ? Math.min(Ts[0], censored[0].tMs) : Ts[0],
      censored,
      rowsDropped,
      // GQ-1 F1 · null unless the file proved both day orders; then the reason `rowsDropped.dayOrder` was refused under.
      dayOrderReason: dmyContradictory ? DAY_ORDER_CONTRADICTORY : null,
      // null = the file proved its day order or needs none; else the order this parser ASSUMED, and for how many stamps
      dayOrderAssumed: _ckAssumedOrder(dmyOrder),
      declaredChanges: declaredChanges.sort((a, b) => a - b),
      // GZ-1 F2 · [] when no stated offset changed; a file that states no offset can prove no seam.
      clockSeams,
      nStatedOffsets: stated.length,
      duplicateStamps
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  CLEAN — cadence detect · warm-up suppress · gap flag+interp · compression-low
  // ════════════════════════════════════════════════════════════════════════
  /* GAP vs GAP_LONG (DEEP-AUDIT-2026-07-11 §5). A SHORT gap is a physiologic bridge — interpolating across
   one missed 5-min reading is sound, and those cells stay analyzable. A LONG gap (a sensor change, a
   dropout) is hours of straight line the sensor never saw; it must NOT be counted as measured glucose.
   Both used to carry FLAG.GAP, and analyzableIndex filtered neither — so a routine 14 h sensor-change gap
   was interpolated straight into TIR/GMI/CV/MAGE, the validated-tier headline KPIs (TIR read 11 % where
   the truth was 0 %). The distinction is the fix; the code's own comment already claimed it existed.
   GX-1 · the class is decided by the WIDTH OF THE HOLE, the time between the two readings that bound
   it, and every cell of one hole takes one class. The bound is `gapThresh`: under 2.5 cadence steps,
   which is one missed reading at a cadence of 3 min or slower (a 10-min hole at 5 min). The `step + 3`
   floor admits a hole of up to 3 min at a 1-min cadence, which is two missed readings. The old test
   compared each cell's distance to each side against the same bound, so a 15-min hole was bridged
   whole and a 20-min hole kept ONE bridged cell in its middle between two `GAP_LONG` cells. */
  /* BELOW / ABOVE — the sensor reported, and the value is outside its range (`_gCensorSide`). The cell
     counts as sensor-active time and as time below / above range. It carries NO value: `gV` is NaN, so
     no mean, SD, percentile or trace can read one. */
  const FLAG = { OK: 0, WARMUP: 1, GAP: 2, COMPRESSION: 3, GAP_LONG: 4, BELOW: 5, ABOVE: 6 };

  // ── disambiguate a genuine sharp nocturnal hypo from a positional (compression) artifact ──
  // GLUCODEX-HYPO-DISAMBIG (June 2026): the compression-rejection pass used to eat true sharp
  // nocturnal hypos (sub-70 dive + Somogyi rebound) because a hypo's recovery shoulder is the exact
  // bracket it screens for. This pure predicate enforces the discriminator the existing comment
  // already names ("gradual, within an already-low trend"): a genuine insulin hypo sits SUSTAINED
  // < 70 mg/dL, reaches a REAL nadir (≤ ~60), and is entered/left GRADUALLY (descent & rebound span
  // multiple cells). A positional artifact is a near-vertical single-cell drop onto a low plateau
  // and a near-vertical single-cell recovery. Protect a sustained+deep run UNLESS BOTH edges are
  // near-vertical. Additive — no existing signature/return changes; the artifact rule below just
  // consults this before flagging f===COMPRESSION, so a true hypo survives into nocturnalHypo().
  function _looksLikeGenuineHypo(gV, gF, N, i, j, lo, cadence) {
    const sustainedCells = Math.max(3, Math.round(15 / cadence)); // ≥~15 min sustained sub-70
    let below70 = 0;
    for (let k = i; k < j; k++) {
      if (gF[k] === FLAG.OK && gV[k] < 70) below70++;
    }
    if (below70 < sustainedCells) return false; // too brief to be a clinical hypo
    // Nadir must fall inside the clinical hypoglycemia band (< 70 mg/dL). The former `lo > 60` gate
    // (DEEP-AUDIT-2026-07-22) denied protection to the shallow-but-real Level-1 band: a recurrent
    // GRADUAL basal dip to 61-69 (nadir above 60) short-circuited HERE, before the edge-steepness
    // test, and was handed to the compression rule — erasing true insulin hypos from TBR/LBGI/min/
    // nocturnalHypo. The boundary is the hypo threshold (70), not an arbitrary 60: a sustained
    // gradual dip anywhere in the 54-70 band is protected; only near-vertical single-cell artifact
    // edges (checked below) are still eaten.
    if (lo > 70) return false; // nadir not in the hypo band → ambiguous, leave to artifact rule
    // edge steepness: largest single-cell drop entering the dip & largest single-cell rise leaving it
    let maxDropStep = 0;
    for (let k = Math.max(1, i - 2); k <= Math.min(N - 1, i + 1); k++) {
      const d = gV[k - 1] - gV[k];
      if (d > maxDropStep) maxDropStep = d;
    }
    let maxRiseStep = 0;
    for (let k = Math.max(1, j - 1); k <= Math.min(N - 1, j + 1); k++) {
      const d = gV[k] - gV[k - 1];
      if (d > maxRiseStep) maxRiseStep = d;
    }
    const VERTICAL = 22; // a near-instant single-cell artifact edge (mg/dL)
    if (maxDropStep >= VERTICAL && maxRiseStep >= VERTICAL) return false; // both edges vertical ⇒ artifact
    return true; // sustained + deep + ≥1 gradual edge ⇒ genuine hypo
  }

  /* The first grid cell of every WEAR (GX-1, G1). A run of absent cells at or over
     `WEAR_BOUNDARY_MIN` is a sensor change, which is the same rule `detectSessions` applies
     (`boundaryGapMin`); only the run's LENGTH decides, never the gap's flag class, because a
     short-GAP run cannot reach 90 min by construction.
     This reads the gap flags alone and never `FLAG.WARMUP`. `detectSessions` also splits on a
     warm-up block, and the warm-up pass is what writes those flags, so a boundary scan that read
     them from inside that pass would be circular.
     No minimum wear length: a wear of two hours still opens with a warm-up hour, while
     `detectSessions` needs 6 h before it will PUBLISH a session row. The two counts answer
     different questions and are not meant to agree. */
  const WEAR_BOUNDARY_MIN = 90;
  /* B3 (Tern batch 116) — the warm-up pass reads TIME on the grid's own clock, never a cell count.
     WARMUP_DEFAULT_MIN is the block the pass tests when no producer declared the device's warm-up
     length (`warmupMin` on the frame or `opts.warmupMin`); an undeclared wear may extend one block at
     a time to WARMUP_MAX_MIN, the longest warm-up a current CGM declares (2 h). WARMUP_POST_MIN is
     the climb baseline after a block, and WARMUP_FLOOR_MIN the coverage a block needs before its
     mean means anything: the old `> 4` cells at a 5-min cadence, which a 15-min export (4 cells an
     hour) could never clear. */
  const WARMUP_DEFAULT_MIN = 60;
  const WARMUP_MAX_MIN = 120;
  const WARMUP_POST_MIN = 120;
  const WARMUP_FLOOR_MIN = 20;
  /* A slower stretch: six equal steps in a row are a step and not lost readings. The CGMs that this parser
     reads store a reading at least every 15 min, so a wider spacing is a set of spot checks. */
  const SLOW_RUN_MIN = 6;
  const SLOW_STEP_MAX_MIN = 20;
  /* GQ-1 (report 251 M1) · a wear opens at the first cell, after a gap of WEAR_BOUNDARY_MIN, and at each
     sensor change the file DECLARES. The declared arm was absent: `detectSessions` split the session at a
     declared change, and this pass did not hear of it, so a new sensor with no gap before it kept its
     warm-up hour in the time below range and in the hypo events. `declaredMs` holds floating wall-clock
     stamps on the clock of `gT`. A change that falls in a gap opens the wear at the first cell after it. */
  function _wearStarts(gF, N, stepMin, gT, declaredMs) {
    const starts = N ? [0] : [];
    const isGap = (k) => gF[k] === FLAG.GAP || gF[k] === FLAG.GAP_LONG;
    let i = 0;
    while (i < N) {
      if (isGap(i)) {
        let j = i;
        while (j < N && isGap(j)) j++;
        if ((j - i) * stepMin >= WEAR_BOUNDARY_MIN && j < N) starts.push(j);
        i = j;
      } else i++;
    }
    if (gT && Array.isArray(declaredMs)) {
      for (const dMs of declaredMs) {
        if (!isFinite(dMs)) continue;
        let d = 0;
        while (d < N && gT[d] < dMs) d++;
        while (d < N && isGap(d)) d++;
        if (d > 0 && d < N && starts.indexOf(d) < 0) starts.push(d);
      }
      starts.sort((a, b) => a - b);
    }
    return starts;
  }

  function clean(parsed, progress) {
    const { tMs, vMgdl, unit, t0Ms } = parsed;
    const cens = /** @type {{ tMs: number, side: string }[]} */ (Array.isArray(parsed.censored) ? parsed.censored : []);
    progress && progress(20, 'Detecting cadence & cleaning…');
    const n = tMs.length;
    // cadence = median dt (minutes)
    const dts = [];
    for (let i = 1; i < n; i++) {
      const d = (tMs[i] - tMs[i - 1]) / 60000;
      if (d > 0 && d < 240) dts.push(d);
    }
    dts.sort((a, b) => a - b);
    /* 🔴 §∅ — A CADENCE THAT WAS NEVER MEASURABLE IS `null`, NOT 5. `dts` collects only deltas in
       (0, 240) min, so a daily or spot export contributes NONE and the old `: 5` published a sample
       rate nothing in the file supports. Measured 2026-10-11 on a 10-reading daily export spanning 9
       days: `cadence: 5` and **`activeMin: 50`** — fifty minutes of "active" data claimed over 12,960,
       a figure derived entirely from the invented rate and indistinguishable from a real one.
       `cadenceAssumed` is the grid's step, named as an assumption because the uniform timeline that
       AGP/MODD/CONGA are defined on needs SOME step to exist; `cadence` is the measurement and reports
       the absence. Every quantity that is `cells × cadence` is null when the cadence is null, because
       minutes computed from an assumed rate describe nothing. */
    const cadenceMeasured = dts.length ? +quantile(dts, 0.5).toFixed(2) : null;
    const cadenceReason = cadenceMeasured == null ? 'cadence-unmeasurable: no inter-sample delta in (0,240) min' : null;
    const cadence = cadenceMeasured;
    /* `step` is ALWAYS a number — the grid cannot be built on a null — while `cadence` above is the
       measurement and may be null. Keeping them as two names is what stops an assumed rate from being
       read back as a measured one; the typechecker proves `step` non-null because the literal is here. */
    const step = cadenceMeasured == null ? 5 : cadenceMeasured;
    const cadenceAssumed = cadenceMeasured == null ? step : null;
    const gapThresh = Math.max(step * 2.5, step + 3); // minutes — the widest hole a bridge may cross

    // Build a uniform timeline at `cadence` so AGP/MODD/CONGA are well-defined.
    // We resample onto a regular grid by nearest-with-interpolation; flag interpolated cells.
    const stepMs = step * 60000;
    // A Low/High run at either end of the file is inside the record, so the grid spans it.
    const gridT0 = cens.length ? Math.min(tMs[0], cens[0].tMs) : tMs[0];
    const gridT1 = cens.length ? Math.max(tMs[n - 1], cens[cens.length - 1].tMs) : tMs[n - 1];
    const spanMs = gridT1 - gridT0;
    /* DEEP-AUDIT-II §5.1 — the CAP is a memory ceiling; the SILENCE was the defect.
       `Math.min(200000, …)` truncates the uniform grid, and the pointer walk below then fills only N
       cells — so every reading past `gridT0 + N·stepMs` is dropped, with no counter, no flag, no
       field and no throw. Downstream (AGP / MODD / CONGA / sessions / events) sees a shorter record
       and reports it as though complete. Latent on the 5-min corpus (200 000 × 5 min ≈ 694 days),
       live at 1-min cadence (≈139 days) or on a dense multi-sensor merge.
       The ceiling itself is a judgement about memory and is deliberately NOT changed here. What is
       fixed is that exceeding it is now REPORTED (`truncated`, below) rather than silently swallowed:
       an honestly short record beats a silently short one. */
    const GRID_MAX_CELLS = 200000;
    const wantN = Math.max(2, Math.round(spanMs / stepMs) + 1);
    const N = Math.min(GRID_MAX_CELLS, wantN);
    const truncated = wantN > N ? { cells: wantN - N, droppedMs: (wantN - N) * stepMs, capCells: GRID_MAX_CELLS } : null;
    const gT = new Float64Array(N),
      gV = new Float64Array(N),
      gF = new Int8Array(N);

    /* A STRETCH WITH A SLOWER STEP IS NOT A ROW OF GAPS. One median step serves the whole grid, so a 15-min
       stretch in a 5-min file kept one cell in three, and its hours had a third of their weight in the mean and
       the time in range. A run of SLOW_RUN_MIN or more equal steps, each wide enough to be a long gap here and
       none over SLOW_STEP_MAX_MIN, is the step of the sensor there: the cells between its readings are bridged
       and are no gap (`held`). A hole between two such runs is judged against their own step. */
    const slow = new Uint8Array(n); // by the reading that closes the hole: 1 = a slower step, 2 = a short gap in one
    const slowStepAt = new Float64Array(n);
    for (let a = 1; a < n; ) {
      const d0 = (tMs[a] - tMs[a - 1]) / 60000;
      let b = a + 1;
      if (d0 >= gapThresh && d0 <= SLOW_STEP_MAX_MIN) {
        while (b < n && Math.abs((tMs[b] - tMs[b - 1]) / 60000 - d0) <= d0 * 0.25) b++;
        if (b - a >= SLOW_RUN_MIN) {
          for (let k = a; k < b; k++) {
            slow[k] = 1;
            slowStepAt[k] = d0;
          }
        }
      }
      a = b;
    }
    for (let a = 2; a < n - 1; a++) {
      if (!slow[a] && slow[a - 1] === 1 && slow[a + 1] === 1 && (tMs[a] - tMs[a - 1]) / 60000 < 2.5 * Math.min(slowStepAt[a - 1], slowStepAt[a + 1])) slow[a] = 2;
    }
    const held = new Uint8Array(N);
    const owner = new Int32Array(N).fill(-1); // the raw reading that owns each cell

    // pointer walk through raw samples
    let j = 0,
      cj = 0;
    const censOwns = new Uint8Array(cens.length);
    for (let i = 0; i < N; i++) {
      const t = gridT0 + i * stepMs;
      gT[i] = t;
      while (j < n - 1 && tMs[j + 1] <= t) j++;
      // nearest raw on each side
      const tL = tMs[j],
        vL = vMgdl[j];
      const k = Math.min(n - 1, j + 1);
      const tR = tMs[k],
        vR = vMgdl[k];
      // |Δ|, because a cell in a Low/High run before the first or after the last reading has no
      // reading on one side, and a signed difference there is negative and reads as "nearest".
      const gapL = Math.abs(t - tL) / 60000,
        gapR = Math.abs(tR - t) / 60000;
      if (Math.min(gapL, gapR) <= step * 0.75) {
        gV[i] = gapL <= gapR ? vL : vR; // snap to the real reading
        owner[i] = gapL <= gapR ? j : k;
        gF[i] = FLAG.OK;
      } else if (t > tL && t < tR && ((tR - tL) / 60000 < gapThresh || slow[k])) {
        if (slow[k] === 1) held[i] = 1;
        const f = (t - tL) / (tR - tL);
        gV[i] = vL + (vR - vL) * f;
        gF[i] = FLAG.GAP; // short gap → interpolate
      } else {
        // long gap — carry the interpolation (the chart still needs a line) but mark it GAP_LONG so it is
        // excluded from every distribution metric. These cells are drawn, never measured.
        const f = tR > tL && t > tL ? (t - tL) / (tR - tL) : 0;
        gV[i] = tR > tL ? vL + (vR - vL) * f : vL;
        gF[i] = FLAG.GAP_LONG;
      }
      /* a censored reading at least as near to this cell as every numeric one owns the cell. B1 —
         the censor wins a TIE: a `Low` row at the same stamp as a numeric one owned nothing under
         the strict `<`, and the file's own `Low` vanished from the census and the share. */
      if (cens.length) {
        while (cj < cens.length - 1 && Math.abs(cens[cj + 1].tMs - t) <= Math.abs(cens[cj].tMs - t)) cj++;
        const dC = Math.abs(cens[cj].tMs - t) / 60000;
        if (dC <= step * 0.75 && dC <= Math.min(gapL, gapR)) {
          gV[i] = NaN;
          owner[i] = -1;
          held[i] = 0;
          gF[i] = cens[cj].side === 'low' ? FLAG.BELOW : FLAG.ABOVE;
          censOwns[cj] = 1;
        }
      }
    }
    /* B1 (Tern batch 116) — A CENSORED ROW THAT OWNS NO CELL STILL HOLDS OUT-OF-RANGE TIME. A `Low`
       row stamped between two grid cells loses both cells to the numeric readings stamped on them.
       The old pass then dropped the row: no flag, no count, and a file whose parser saw a `Low`
       published `outOfRange.below` 0 and TBR 0, the direction that hides hypoglycaemia. The row is a
       measurement (the sensor read under its range at that time), so it is not dropped, and it does
       not overwrite the measured value beside it either. It rides on its nearest cell as one
       censored span of one cell (`offBelow` / `offAbove`), and every count of censored time reads it
       there (`_censoredIn`, `belowCells`). A cell that already carries a censored flag holds that
       time already, so a second row on it adds nothing. A row past the truncation cap is part of
       `truncated`, as every other reading there is. */
    const offBelow = new Uint8Array(N),
      offAbove = new Uint8Array(N);
    const repeats = (Array.isArray(parsed.clockSeams) ? parsed.clockSeams : []).filter((sm) => sm.stepMin < 0).map((sm) => [sm.tMs, sm.tMs - sm.stepMin * 60000]);
    const inRepeat = (ms) => repeats.some((w) => ms >= w[0] && ms < w[1]);
    for (let q = 0; q < cens.length; q++) {
      if (censOwns[q]) continue;
      const k = Math.round((cens[q].tMs - gridT0) / stepMs);
      if (k < 0 || k >= N) continue;
      // in an hour that the clock repeats, the second row on a censored cell is a second hour, not the same one
      if ((gF[k] === FLAG.BELOW || gF[k] === FLAG.ABOVE) && !inRepeat(cens[q].tMs)) continue;
      if (cens[q].side === 'low') offBelow[k] = 1;
      else offAbove[k] = 1;
    }

    /* ── warm-up suppression, ONE PASS PER WEAR (GX-1: G1, A1, A2, I1) ─────────────────────
       A fresh sensor reads low or erratic for its first ~60 min. The pass is a heuristic and
       suppresses only an opening hour that is physiologically implausible: a low mean with a
       steep climb out of the weeds behind it.

       G1 — it used to read the FILE's first hour and nothing else, so the opening hour of every
       LATER wear was published as measured. It also read `FLAG.OK` cells only, so an opening
       hour the vendor censored as `Low` never met the test at all: `warmMean` was the mean of
       the numeric cells beside the censored ones, or the sentinel below.

       A1 — the bound IS the hypoglycaemia cut (`TIR_CUT.low`), not a second number. At 55 an
       opening hour of 60 mg/dL was published as a measured hypo (TBR1 and a `nocturnal_hypo`
       event) while the same hour at 54 was suppressed: one input, two bounds, no reader able to
       see which one fired. The steep-climb test is what separates a warm-up from a real low and
       is unchanged, so raising the bound widens the suppressed band only where the hour is also
       25 mg/dL under the two hours that follow it.

       Nothing is dropped silently. `warmupMin` publishes the suppressed minutes, `warmupWears`
       how many wears fired, and `warmedOver` the censored cells this flag overwrote (A2).

       B3 (Tern batch 116) — the window was `Math.round(60 / step)` cells with a `> 4` cell floor. A
       2-h warm-up therefore published its second hour (a `nocturnal_hypo` event at conf 0.97), and a
       15-min export could never fire at all. The window is now time from the wear start: the
       declared warm-up length when a producer knows the device, else the first hour plus each next
       hour that still reads as warm-up, to WARMUP_MAX_MIN. `warmupWindow` publishes which ran. */
    const _wd = parsed.warmupMin == null || parsed.warmupMin === '' ? null : +parsed.warmupMin;
    const warmupDeclared = _wd != null && isFinite(_wd) && _wd > 0 ? _wd : null;
    const hourMs = WARMUP_DEFAULT_MIN * 60000,
      postMs = WARMUP_POST_MIN * 60000;
    // first cell at or after `ms` from cell `s`, read on the grid's own clock
    const cellAt = (s, ms) => {
      let k = s;
      while (k < N && gT[k] - gT[s] < ms) k++;
      return k;
    };
    /* One block [a, b) is a warm-up block when it is implausible as glucose: censored `Low` over
       most of it, or a numeric mean under the hypoglycaemia cut and 25 mg/dL under the 2 h after
       it. Both floors are TIME (> WARMUP_FLOOR_MIN of cells), never a cell count. */
    const blockFires = (a, b) => {
      let sum = 0,
        wc = 0,
        censLow = 0;
      for (let i = a; i < b; i++) {
        if (gF[i] === FLAG.OK) {
          sum += gV[i];
          wc++;
        } else if (gF[i] === FLAG.BELOW) censLow++;
      }
      /* I1 — a block with no numeric cell has NO mean. The sentinel 999 was a fabricated glucose
         inside a cleaner that refuses fabrication everywhere else. */
      const warmMean = wc ? sum / wc : null;
      const post = [];
      for (let i = b; i < N && gT[i] - gT[b] < postMs; i++) if (gF[i] === FLAG.OK) post.push(gV[i]);
      const postMean = post.length ? mean(post) : warmMean;
      /* A censored opening block IS an implausible opening hour: the sensor reported under its own
         measuring range for most of the window, so there is no numeric mean to test and the climb
         test has nothing to read. The census keeps those cells (`warmedOver`). */
      const censoredOpening = wc === 0 && censLow * step > WARMUP_FLOOR_MIN && censLow * 2 > b - a;
      const numericOpening = wc * step > WARMUP_FLOOR_MIN && warmMean != null && postMean != null && warmMean < TIR_CUT.low && warmMean < postMean - 25;
      return censoredOpening || numericOpening;
    };
    /* GLU-L3 · a wear start that no row DECLARED is a guess: an export of a date range opens inside a wear,
       and a lost Bluetooth link is not a new sensor. The pass removed a measured hypoglycaemia at both. So
       only a declared sensor change, or a declared warm-up length, removes a block. At any other start the
       readings stay in every figure and the block is published in `warmupSuspect`, for the reader to judge.
       The warm-up runs from the change, so a change more than WARMUP_MAX_MIN before the first cell has
       nothing left to suppress there. */
    const _changes = Array.isArray(parsed.declaredChanges) ? parsed.declaredChanges.filter((d) => isFinite(d)) : [];
    const startDeclared = (s) => _changes.some((d) => d <= gT[s] && gT[s] - d < WARMUP_MAX_MIN * 60000);
    const warmupSuspect = [];
    let warmedOverBelow = 0,
      warmedOverAbove = 0,
      warmupWears = 0;
    for (const s of _wearStarts(gF, N, step, gT, parsed.declaredChanges)) {
      let end;
      if (warmupDeclared != null) {
        /* the device's own warm-up length. GD-1 D3: the device DECLARED this block, so it is warm-up whatever
           its mean. The old `blockFires` test let a 120-min block with 60 min at 50 and 60 min at 120 stay in
           `nTir`, because the block mean (85) cleared 70, and so its 50 mg/dL cells counted as time below range. */
        end = cellAt(s, warmupDeclared * 60000);
      } else {
        // undeclared: the first hour, then each next hour that still reads as warm-up, to the cap
        end = cellAt(s, hourMs);
        if (!blockFires(s, end)) continue;
        while (end < N && gT[end] - gT[s] < WARMUP_MAX_MIN * 60000) {
          const next = cellAt(s, Math.min(WARMUP_MAX_MIN * 60000, gT[end] - gT[s] + hourMs));
          if (next <= end || !blockFires(end, next)) break;
          end = next;
        }
        if (!startDeclared(s)) {
          let lowCells = 0;
          for (let i = s; i < end; i++) if (gF[i] === FLAG.BELOW || (gF[i] === FLAG.OK && gV[i] < cutsFor(unit).low)) lowCells++;
          warmupSuspect.push({ startMs: gT[s], min: Math.round((gT[end - 1] - gT[s]) / 60000 + step), lowMin: Math.round(lowCells * step), at: s === 0 ? 'file-start' : 'after-gap' });
          continue;
        }
      }
      for (let i = s; i < end; i++) {
        if (gF[i] === FLAG.BELOW) warmedOverBelow++;
        else if (gF[i] === FLAG.ABOVE) warmedOverAbove++;
        warmedOverBelow += offBelow[i];
        warmedOverAbove += offAbove[i];
        offBelow[i] = 0;
        offAbove[i] = 0;
        gF[i] = FLAG.WARMUP;
      }
      warmupWears++;
    }

    /* THE HOUR THAT THE CLOCK REPEATS HOLDS TWO PASSES IN ONE SET OF CELLS. The grid has one cell for each
       civil time, so one pass owned the cells and the other left every figure with no word. `second` keeps the
       readings that own no cell there, at most one for each cell. The mean, the spread, the percentiles and the
       time in range count them. The figures that read the order of the cells cannot. A cell that the warm-up
       or the compression pass takes out takes its second reading out too: `secondIn` below, after both. */
    const second = /** @type {{ i: number, v: number }[]} */ ([]);
    if (repeats.length) {
      const owns = new Uint8Array(n);
      for (let i = 0; i < N; i++) if (owner[i] >= 0) owns[owner[i]] = 1;
      const free = [];
      for (let q = 0; q < n; q++) if (!owns[q] && inRepeat(tMs[q])) free.push(q);
      for (let i = 0, p = 0; i < N && p < free.length; i++) {
        while (p < free.length && tMs[free[p]] < gT[i] - step * 0.75 * 60000) p++;
        if (p < free.length && Math.abs(tMs[free[p]] - gT[i]) <= step * 0.75 * 60000) {
          second.push({ i, v: vMgdl[free[p]] });
          p++;
        }
      }
    }

    // ── compression lows (positional artifact: sleeping on the sensor) ──
    // v1.1 span detector, per critique: a SUSTAINED non-physiologic nocturnal dip
    // (≥~25 min) during sleep hours that is inconsistent with its surrounding 2-h
    // context and recovers sharply on BOTH sides. Thresholds are RELATIVE to the
    // person's own baseline (a low-set-point runner shouldn't escape detection, nor a
    // high one over-trigger). That bracketing-recovery signature separates a positional
    // artifact from a genuine insulin nocturnal hypo (gradual, within an already-low trend).
    // Flagged, not deleted — but excluded from TBR / LBGI / hypo events so artifacts don't inflate them.
    /* GX-1 · the pass reads EVERY hour and rejects at night only (Residue
       `2026-12-02-glucodex-compression-artefact-is-detected-only-at-night`). A run that starts outside
       23:00-08:00 and meets the same signature is published as a daytime candidate: its start, length
       and nadir. Its cells keep `FLAG.OK`, so `min`, the time-below shares and the events still count
       it. A rejected real low is the worse error (Kestrel decision #11516), and the corpus cannot
       clear a daytime rejection: one 28.4-day wear holds 7 daytime dips of an eligible length, and
       none of them meets the shoulder test. A run is collected inside one class, night or day, as
       the night pass always did, so a dip that crosses 23:00 or 08:00 is judged as two parts. */
    const dayCandidates = [];
    let dayCandidateMin = 0;
    {
      const okv = [];
      for (let i = 0; i < N; i++) {
        if (gF[i] === FLAG.OK) okv.push(gV[i]);
      }
      const baseline = okv.length
        ? quantile(
            okv.slice().sort((a, b) => a - b),
            0.5
          )
        : 100;
      const dipCeil = Math.min(80, baseline * 0.78); // a dip must fall below this
      const shoulderFloor = Math.max(72, baseline * 0.86); // shoulders must sit near/above baseline
      const minRun = Math.max(3, Math.round(25 / step)); // ≥~25 min sustained
      const ctxW = Math.max(4, Math.round(120 / step)); // 2-h context shoulders
      const isNight = (ms) => {
        const h = new Date(ms).getUTCHours();
        return h >= 23 || h < 8;
      };
      const medOf = (a, b) => {
        const v = [];
        for (let k = Math.max(0, a); k < Math.min(N, b); k++) {
          if (gF[k] === FLAG.OK) v.push(gV[k]);
        }
        return v.length
          ? quantile(
              v.sort((x, y) => x - y),
              0.5
            )
          : null;
      };
      let i = 0;
      while (i < N) {
        if (gF[i] === FLAG.OK && gV[i] < dipCeil) {
          const night = isNight(gT[i]);
          let j = i,
            lo = gV[i],
            sawBelow = false;
          while (j < N && (gF[j] === FLAG.BELOW || gV[j] < shoulderFloor) && isNight(gT[j]) === night) {
            if (gF[j] === FLAG.BELOW) sawBelow = true;
            else lo = Math.min(lo, gV[j]);
            j++;
          }
          const runLen = j - i,
            runMin = runLen * step;
          // a dip that leaves the sensor range has no nadir, so this test cannot run on it
          if (!sawBelow && runLen >= minRun && runMin <= 150) {
            const before = medOf(i - ctxW, i),
              after = medOf(j, j + ctxW);
            // both shoulders solidly above baseline and the dip deep & fast-recovering on BOTH sides…
            // …but DON'T eat a genuine sharp insulin hypo (sustained sub-70, real nadir, gradual edges).
            if (before != null && after != null && before > shoulderFloor && after > shoulderFloor && before - lo > 30 && after - lo > 26 && !_looksLikeGenuineHypo(gV, gF, N, i, j, lo, cadence)) {
              /* A4 (GX-1) — the run is collected BY VALUE, so a cell the grid bridged
                 (`FLAG.GAP`) can be a member of it. The old test converted `FLAG.OK` alone, and
                 `_ana` admits `GAP`, so the rejected artefact's own nadir survived into `min`
                 and into the time-below share. A long-gap interpolation keeps its own class:
                 `_ana` already rejects it, and `GAP_LONG` names a hole the sensor never saw. */
              if (night) {
                for (let k = i; k < j; k++) if (gF[k] === FLAG.OK || gF[k] === FLAG.GAP) gF[k] = FLAG.COMPRESSION;
              } else {
                // §∅ — the length is null when the cadence was never measured, as `compMin` is
                dayCandidateMin += runMin;
                dayCandidates.push({ tMs: gT[i], min: cadence == null ? null : runMin, nadir: lo });
              }
            }
          }
          i = j;
        } else i++;
      }
    }

    const secondIn = second.filter((x) => gF[x.i] !== FLAG.WARMUP && gF[x.i] !== FLAG.COMPRESSION);

    /* count gaps — BOTH gap classes count as gap/inactive time, so pctActive / gapMin keep their
       previous meaning exactly (only analyzability changes below).
       G3 (GX-1): a run of ONE cell used to count in `gapMin` and not in `gaps`, so a record of
       twelve single-cell holes published `gaps: 0` beside an hour of gap minutes. Every run of one
       or more cells is one gap now, and the two fields answer the same population. */
    let nGaps = 0,
      gapCells = 0,
      run = 0;
    const _isGap = (f) => f === FLAG.GAP || f === FLAG.GAP_LONG;
    let heldCells = 0;
    for (let i = 0; i < N; i++) {
      if (gF[i] === FLAG.GAP && held[i]) heldCells++;
      if (_isGap(gF[i]) && !held[i]) {
        run++;
        gapCells++;
      } else {
        if (run >= 1) nGaps++;
        run = 0;
      }
    }
    if (run >= 1) nGaps++;

    let warmupCells = 0,
      compCells = 0,
      belowCells = 0,
      aboveCells = 0,
      offGridBelow = 0,
      offGridAbove = 0;
    for (let i = 0; i < N; i++) {
      if (gF[i] === FLAG.WARMUP) warmupCells++;
      else if (gF[i] === FLAG.COMPRESSION) compCells++;
      else if (gF[i] === FLAG.BELOW) belowCells++;
      else if (gF[i] === FLAG.ABOVE) aboveCells++;
      offGridBelow += offBelow[i];
      offGridAbove += offAbove[i];
    }

    const activeCells = N - gapCells - warmupCells;
    const pctActive = +((activeCells / N) * 100).toFixed(1);

    return {
      unit,
      t0Ms,
      // GS-1 · wear boundaries the file declared, as floating wall-clock ms; [] when it declared none.
      declaredChanges: Array.isArray(parsed.declaredChanges) ? parsed.declaredChanges : [],
      // GZ-1 F2 · the clock seams the parser recorded; [] when it recorded none or never looked.
      clockSeams: Array.isArray(parsed.clockSeams) ? parsed.clockSeams : [],
      cadence,
      // null unless the cadence was unmeasurable; then the step the grid used, named as an assumption.
      cadenceAssumed,
      cadenceReason,
      stepMs,
      gT,
      gV,
      gF,
      N,
      second: secondIn,
      secondOut: second.length - secondIn.length,
      // minutes filled between the readings of a stretch with a slower step; 0 = no such stretch
      slowStepMin: cadence == null ? null : Math.round(heldCells * cadence),
      // §5.1 — null when the record fitted; an object naming what was dropped when it did not.
      // Absence of the field is not evidence of completeness for a consumer written before this.
      truncated,
      spanMin: Math.round(spanMs / 60000),
      spanSec: spanMs / 1000,
      activeMin: cadence == null ? null : Math.round(activeCells * cadence),
      gapMin: cadence == null ? null : Math.round(gapCells * cadence),
      warmupMin: cadence == null ? null : Math.round(warmupCells * cadence),
      compMin: cadence == null ? null : Math.round(compCells * cadence),
      /* GX-1 · daytime runs that meet the compression signature. Annotated, never rejected: every
         figure still counts their cells. `count: 0` means the pass looked and found none. */
      compDayCandidates: {
        count: dayCandidates.length,
        min: cadence == null ? null : dayCandidateMin,
        spans: dayCandidates
      },
      // null when the producer of this frame never looked for Low/High cells; 0 when it looked and found none
      // B1 — the off-grid censored spans count here too; `offGridBelow` / `offGridAbove` name them
      belowCells: Array.isArray(parsed.censored) ? belowCells + offGridBelow : null,
      aboveCells: Array.isArray(parsed.censored) ? aboveCells + offGridAbove : null,
      offGridBelow: Array.isArray(parsed.censored) ? offGridBelow : null,
      offGridAbove: Array.isArray(parsed.censored) ? offGridAbove : null,
      offBelow,
      offAbove,
      // A2 — the censored cells the warm-up flag overwrote. null under the same condition as
      // `belowCells`: a producer that never looked for censored cells counted none of them either.
      warmedOverBelow: Array.isArray(parsed.censored) ? warmedOverBelow : null,
      warmedOverAbove: Array.isArray(parsed.censored) ? warmedOverAbove : null,
      warmupWears,
      warmupSuspect,
      // B3 — the warm-up block the pass tested: the device's declared length, or the 60-min default
      warmupWindow: {
        min: warmupDeclared != null ? warmupDeclared : WARMUP_DEFAULT_MIN,
        maxMin: warmupDeclared != null ? warmupDeclared : WARMUP_MAX_MIN,
        source: warmupDeclared != null ? 'declared' : 'default'
      },
      nGaps,
      pctActive,
      nRaw: n,
      FLAG
    };
  }

  // analysis mask: cells that count toward glycemic math (exclude warm-up & long gaps).
  // We KEEP short interpolated gaps (they're physiologic bridges) but exclude warm-up, compression lows,
  // and LONG gaps from distribution metrics. The long-gap exclusion is the point: those cells are a straight
  // line drawn across hours the sensor never saw, and admitting them into TIR/GMI/CV/MAGE reports
  // interpolation as measured glucose (DEEP-AUDIT-2026-07-11 §5 — this function's docstring already claimed
  // the exclusion; the code never did it).
  // A cell counts toward a distribution / variability / event metric only if it is a real MEASUREMENT — not
  // warm-up, not a compression drop, and NOT a long-gap interpolation (drawn for the chart, never measured).
  // DEEP-AUDIT-2026-07-11 §5 excluded GAP_LONG from analyzableIndex ONLY; DEEP-AUDIT-2026-07-14 §1 routes
  // EVERY distribution consumer (conga/modd/gvp/mag/adrr/postprandial/dawn/nocturnalHypo/daypart/excursions/
  // agp/perDay) through this one predicate, so the "excluded from every distribution metric" promise is real.
  function _ana(c, i) {
    const f = c.gF[i];
    return f !== c.FLAG.WARMUP && f !== c.FLAG.COMPRESSION && f !== c.FLAG.GAP_LONG && f !== c.FLAG.BELOW && f !== c.FLAG.ABOVE;
  }

  // The censored cells among `cells` (a list of grid indices, or the whole grid). They carry no value, so
  // they enter the time-in-range counts and nothing else.
  function _censoredIn(c, cells) {
    let below = 0,
      above = 0;
    const n = cells ? cells.length : c.N;
    for (let k = 0; k < n; k++) {
      const i = cells ? cells[k] : k;
      const f = c.gF[i];
      if (f === c.FLAG.BELOW) below++;
      else if (f === c.FLAG.ABOVE) above++;
      // B1 — an off-grid censored row rides beside its cell as one censored span
      if (c.offBelow) below += c.offBelow[i];
      if (c.offAbove) above += c.offAbove[i];
    }
    return { below, above };
  }

  function analyzableIndex(c) {
    const ok = [];
    const v = [];
    for (let i = 0; i < c.N; i++) {
      if (!_ana(c, i)) continue;
      ok.push(i);
      v.push(c.gV[i]);
    }
    return { idx: ok, vals: v };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SENSOR SESSIONS & DRIFT  (v1.2)
  //  A multi-week file usually spans several sensor wears. Each wear can sit at a
  //  slightly different bias (factory calibration varies) and can drift slowly
  //  across its life. We split the series into sessions on long gaps / warm-ups,
  //  report each session's level + intra-session drift slope, and offer two
  //  honest, reference-free corrections:
  //    · levelSessions — align each session's median to the global median
  //      (removes step-changes BETWEEN sensors; defensible, assumes your true
  //      long-run average is stable across wears)
  //    · deDrift — remove the slow linear trend WITHIN each session, re-centred on
  //      the session mean (flattens baseline wander; experimental — can shave real
  //      slow physiology, so it's off by default and labelled informational)
  // ════════════════════════════════════════════════════════════════════════
  // A cell where the sensor was ABSENT. DEEP-AUDIT-2026-07-14 §4: the boundary scan below used to test
  // FLAG.GAP, which it can NEVER see over a sensor-change hole — the FLAG.GAP branch requires the hole
  // itself to be narrower than gapThresh (≈12.5 min at 5-min cadence), so every cell of a ≥90-min hole is
  // FLAG.GAP_LONG. A run of short-GAP cells can never reach 90 min by construction, so a long gap was
  // unreachable: nSessions was ALWAYS 1, the drift fit ran across mixed sensor wears, and levelSessions
  // (which aligns each wear's median) was a silent no-op. Testing both classes keeps the boundary honest
  // if the thresholds ever move — only the ≥90-min length, not the flag, decides a sensor change.
  function _absent(c, i) {
    const f = c.gF[i];
    return f === c.FLAG.GAP || f === c.FLAG.GAP_LONG;
  }

  /* §∅ — A WEAR'S LENGTH IN DAYS IS `cells × cadence`, so it is null when the cadence was never
     measured. `(e - s) * null` is 0, and 0.0 days is a DIFFERENT claim from "not measured": a wear
     shorter than an hour. Measured 2026-11-17 on the 10-reading daily export the cadence gate uses:
     one session with `days: 0` beside an `endMs − startMs` of exactly nine days, and the de-drift
     request then re-centred on `days / 2 = 0` — the START of the wear — moving the published mean
     from 124 to 110 mg/dL under `deDrifted: true`.
     The span is not estimated here. `cadence` is the measurement; `step` (`cadenceAssumed`) is the
     grid's assumption, and `cells × step` would be a second assumption wearing a measurement's name. */
  function sessionDays(c, cells) {
    return c.cadence == null ? null : +((cells * c.cadence) / 1440).toFixed(1);
  }

  function detectSessions(c) {
    const boundaryGapMin = 90; // a ≥90-min gap ⇒ likely sensor change
    const minSessionCells = Math.round(360 / c.cadence); // ≥6 h to count
    const bounds = [];
    /* GS-1 · `boundarySource` is how the wear OPENED: `gap`, `warm-up` or `declared`. The first wear has no
       opening boundary, so it reads null. A declared change splits at its first cell even inside the 90-min floor. */
    const declared = [];
    for (const dMs of c.declaredChanges || []) {
      let d = 0;
      while (d < c.N && c.gT[d] < dMs) d++;
      if (d > 0 && d < c.N && declared[declared.length - 1] !== d) declared.push(d);
    }
    let nd = 0,
      start = 0,
      startSrc = null,
      i = 0;
    while (i < c.N) {
      while (nd < declared.length && declared[nd] <= i) {
        const d = declared[nd++];
        if (d > start) {
          if (d - start > minSessionCells) bounds.push([start, d, startSrc]);
          start = d;
          startSrc = 'declared';
        }
      }
      if (_absent(c, i)) {
        let j = i;
        while (j < c.N && _absent(c, j)) j++;
        if ((j - i) * c.cadence >= boundaryGapMin) {
          if (i - start > minSessionCells) bounds.push([start, i, startSrc]);
          start = j;
          startSrc = 'gap';
        }
        i = j;
      } else if (c.gF[i] === c.FLAG.WARMUP && i > start + minSessionCells) {
        // a warm-up block mid-stream also marks a new sensor
        bounds.push([start, i, startSrc]);
        start = i;
        startSrc = 'warm-up';
        i++;
      } else i++;
    }
    if (c.N - start > minSessionCells) bounds.push([start, c.N, startSrc]);
    if (!bounds.length) bounds.push([0, c.N, null]);
    // Per-session stats + drift slope (mg/dL per day) via least squares on MEASURED cells.
    // _ana, not a WARMUP/COMPRESSION-only mask (DEEP-AUDIT-2026-07-14 §4 — the residue §1 left here):
    // the drawn GAP_LONG line was feeding this fit, so a sensor-change hole bent the drift slope and
    // pulled the session mean/median toward hours the sensor never saw. Interpolation is not evidence.
    return bounds.map(([s, e, boundarySource], k) => {
      const xs = [],
        ys = [];
      const dayMs = 86400000;
      for (let p = s; p < e; p++) {
        if (!_ana(c, p)) continue;
        xs.push((c.gT[p] - c.gT[s]) / dayMs);
        ys.push(c.gV[p]);
      }
      if (ys.length < 10) return { idx: k + 1, s, e, startMs: c.gT[s], endMs: c.gT[e - 1], days: sessionDays(c, e - s), n: ys.length, mean: null, median: null, driftPerDay: null, boundarySource };
      const m = meanOf(ys),
        md = quantile(
          ys.slice().sort((a, b) => a - b),
          0.5
        );
      /* DEEP-AUDIT-II §5.2 — spread an unbounded array and V8 blows the stack (~64–125k args).
         `xs` grows one entry per analyzable cell, bounded only by the grid cap — up to 200 000 — and
         `detectSessions` runs twice per analyze, so two spreads of that size each. It has never
         fired only because the 5-min corpus never approached the cap.
         Coupled to §5.1 on purpose, and in this direction: raising or removing the cap without this
         converts a SILENT truncation into a hard crash. `xs` is pushed in ascending grid order and is
         therefore strictly increasing, so first/last is not an approximation of the extremes — it IS
         them, allocation-free and O(1). */
      const xRange = xs.length ? xs[xs.length - 1] - xs[0] : 0;
      let slope = null;
      if (xRange >= 0.5) {
        // need ≥½-day span before a per-day drift slope is meaningful
        const mx = meanOf(xs);
        let num = 0,
          den = 0;
        for (let q = 0; q < xs.length; q++) {
          num += (xs[q] - mx) * (ys[q] - m);
          den += (xs[q] - mx) * (xs[q] - mx);
        }
        if (den > 0) {
          slope = num / den;
          slope = Math.max(-40, Math.min(40, slope));
        } // clamp to physiologic drift
      }
      return {
        idx: k + 1,
        s,
        e,
        startMs: c.gT[s],
        endMs: c.gT[e - 1],
        days: sessionDays(c, e - s),
        n: ys.length,
        mean: Math.round(m),
        median: Math.round(md),
        driftPerDay: slope == null ? null : +slope.toFixed(1),
        boundarySource
      };
    });
  }

  // apply per-session corrections in place on c.gV; returns a summary of what changed
  function applySessionCorrections(c, sessions, levelSessions, deDrift) {
    if (!levelSessions && !deDrift) return { leveled: false, deDrifted: false, offsets: [] };
    const allMed = quantile(
      analyzableIndex(c)
        .vals.slice()
        .sort((a, b) => a - b),
      0.5
    );
    const offsets = [];
    /* Whether the correction ACTUALLY ran, not whether it was asked for: a wear with no measured span
       has no midpoint, so it is skipped below and the report must not claim the series de-drifted. */
    let didDrift = false;
    /* §∅ · the same rule for leveling. A wear with no median is not moved, so its offset is null and
       never a 0, which is the offset of a wear that already sits at the global median. `leveled` is
       true only when a wear had a median to align. */
    let nNoMedian = 0;
    for (const sess of sessions) {
      if (sess.median == null) {
        nNoMedian++;
        offsets.push(levelSessions ? null : 0); // absence-ok: with leveling off no wear is shifted, and that shift is 0
        continue;
      }
      let off = levelSessions ? allMed - sess.median : 0;
      offsets.push(Math.round(off));
      const dayMs = 86400000;
      for (let p = sess.s; p < sess.e; p++) {
        let v = c.gV[p];
        if (levelSessions) v += off;
        /* §∅ — de-drift re-centres each wear on its MIDPOINT, and that midpoint is `days / 2`. With an
           unmeasured span `days` is null, `null / 2` is 0, and the correction pivots on the wear's first
           cell instead: a constant `drift × span / 2` shift applied to every reading (measured
           2026-11-17: 124 → 110 mg/dL over a nine-day wear drifting 3/day). No midpoint, no de-drift —
           leveling still runs, because a session MEDIAN is measured either way. */
        if (deDrift && sess.driftPerDay != null && sess.days != null) {
          const dDay = (c.gT[p] - c.gT[sess.s]) / dayMs;
          const mid = sess.days / 2;
          v -= sess.driftPerDay * (dDay - mid);
          didDrift = true;
        }
        c.gV[p] = Math.max(20, v);
      }
    }
    const offsetsReason =
      levelSessions && nNoMedian ? 'no-median: ' + nNoMedian + ' of ' + sessions.length + ' wears hold under 10 usable readings, so each of them has no median and leveling did not move it' : null;
    return { leveled: !!levelSessions && nNoMedian < sessions.length, deDrifted: didDrift, offsets, offsetsReason, globalMedian: Math.round(allMed) };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  CORE GLYCEMIC METRICS
  // ════════════════════════════════════════════════════════════════════════
  const TIR_CUT = { vlow: 54, low: 70, high: 180, vhigh: 250 }; // mg/dL consensus 2019
  const TIGHT_HIGH = 140; // mg/dL, time in tight range
  /* GLU-L1 · the consensus states each edge in both units (3.0 / 3.9 / 7.8 / 10.0 / 13.9 mmol/L), and the
     pairs are not exact conversions: 10.0 mmol/L is 180.18 mg/dL. The grid holds mg/dL, so a mmol/L file
     was counted against edges that its own cells sit just above. A file in mmol/L reads its own edges.
     Each one is multiplied here, never typed: 13.9 x 18.018 is 250.4502 and a rounded 250.45 fails. */
  const CUTS_MGDL = { vlow: TIR_CUT.vlow, low: TIR_CUT.low, tight: TIGHT_HIGH, high: TIR_CUT.high, vhigh: TIR_CUT.vhigh };
  const CUTS_MMOL = { vlow: 3.0 * MGDL_PER_MMOL, low: 3.9 * MGDL_PER_MMOL, tight: 7.8 * MGDL_PER_MMOL, high: 10.0 * MGDL_PER_MMOL, vhigh: 13.9 * MGDL_PER_MMOL };
  const cutsFor = (unit) => (unit === 'mmol/L' ? CUTS_MMOL : CUTS_MGDL);

  /* ── ∅ ONE PREDICATE FOR "THIS IS A GLUCOSE READING" (A5) ─────────────────────────────────
     A CGM reports a concentration, so 0 and every negative number name no reading. The module asked
     that question in four spellings: `bgRisk` and `adrr` skipped `bg <= 0`, `grade` skipped its
     log-log domain floor, and the absence gate skipped a non-finite member alone. The panel held the
     one spelling that let 0 through, so a frame of 288 zero cells published mean 0, GMI 3.3 %, CV 0 %
     and 100 % time below 54, while `lbgi` and `grade` read null over the same readings. This is now
     the single spelling. The GRADE domain floor stays beside it, because 1 mmol/L is that formula's
     own limit and not an absence test. */
  function _gIsReading(v) {
    return typeof v === 'number' && Number.isFinite(v) && v > 0;
  }

  function coreMetrics(vals, outOfRange, unit) {
    const cut = cutsFor(unit);
    /* §∅ — the panel is computed over MEASURED readings only. The old body fed every entry to the
       TIR loop (`null < 54` is true, so ten nulls read as 100 % time below range) and divided by
       `vals.length || 1`, so zero readings published GMI 3.3 and eHbA1c 1.6 over n 1. A non-finite
       entry is now dropped and counted in `nAbsent`; zero readings return a null panel with its
       reason, and the spread needs two readings. */
    /* `outOfRange` = { below, above }: the cells where the sensor read Low / High. Each one is a known
       time below 54 or above 250 mg/dL, because no CGM's range ends inside those cuts, so the
       time-in-range split counts them. Every value statistic stays over the numeric readings, and the
       two that a censored cell makes unknowable read null: `min` under a Low, `max` under a High. */
    const oor = /** @type {any} */ (outOfRange);
    const nBelow = oor && oor.below > 0 ? oor.below : 0,
      nAbove = oor && oor.above > 0 ? oor.above : 0;
    const all = vals || [];
    const meas = [];
    /* ∅ A5 — a finite non-positive member is neither a reading nor an absence, so it rides its own
       count. `nAbsent` keeps its meaning: the members that carried no number at all. */
    let nNonPositive = 0;
    for (let i = 0; i < all.length; i++) {
      const v = all[i];
      if (_gIsReading(v)) meas.push(v);
      else if (typeof v === 'number' && Number.isFinite(v)) nNonPositive++;
    }
    const nAbsent = all.length - meas.length - nNonPositive;
    if (!meas.length) {
      return {
        mean: null,
        sd: null,
        cv: null,
        gmi: null,
        ea1c: null,
        titr: null,
        min: null,
        max: null,
        p10: null,
        p25: null,
        median: null,
        p75: null,
        p90: null,
        pctRefused: null,
        tir: { tbr2: null, tbr1: null, tir: null, tar1: null, tar2: null },
        tirN: { tbr2: 0, tbr1: 0, tir: 0, tar1: 0, tar2: 0 },
        n: 0,
        nTir: 0,
        nBelow,
        nAbove,
        nAbsent,
        nNonPositive,
        reason: nNonPositive ? 'no-positive-readings' : 'no-readings'
      };
    }
    vals = meas;
    const m = meanOf(vals),
      sd = vals.length >= 2 ? std(vals, m) : null;
    /* §∅ A5 — every member of `meas` is a positive concentration, so `m > 0` holds by construction
       and the old `m > 0 ? … : 0` fallback is gone with the zero readings that reached it. */
    const cv = sd == null ? null : (sd / m) * 100;
    const gmi = 3.31 + 0.02392 * m; // GMI % (an estimate, NOT a lab A1c)
    const ea1c = (m + 46.7) / 28.7; // ADAG eHbA1c %
    let tbr2 = 0,
      tbr1 = 0,
      tir = 0,
      tar1 = 0,
      tar2 = 0;
    for (const g of vals) {
      if (g < cut.vlow) tbr2++;
      else if (g < cut.low) tbr1++;
      else if (g <= cut.high) tir++;
      else if (g <= cut.vhigh) tar1++;
      else tar2++;
    }
    let tight = 0;
    for (const g of vals) {
      if (g >= cut.low && g <= cut.tight) tight++;
    } // Time in Tight Range (2023 consensus addition)
    tbr2 += nBelow;
    tar2 += nAbove;
    const n = vals.length,
      nTir = n + nBelow + nAbove;
    const pct = (x) => +((x / nTir) * 100).toFixed(1);
    const sorted = [...vals].sort((a, b) => a - b);
    const PQ = { p10: 0.1, p25: 0.25, median: 0.5, p75: 0.75, p90: 0.9 };
    const pcts = {};
    for (const k of Object.keys(PQ)) pcts[k] = round(censoredQuantile(sorted, nBelow, nAbove, PQ[k]), 0);
    return {
      mean: round(m, 0),
      sd: round(sd, 0),
      cv: round(cv, 1),
      gmi: round(gmi, 1),
      ea1c: round(ea1c, 1),
      titr: pct(tight),
      min: nBelow ? null : round(sorted[0], 0),
      max: nAbove ? null : round(sorted[sorted.length - 1], 0),
      ...pcts,
      pctRefused: _pctRefused(PQ, sorted.length, nBelow, nAbove),
      tir: { tbr2: pct(tbr2), tbr1: pct(tbr1), tir: pct(tir), tar1: pct(tar1), tar2: pct(tar2) },
      tirN: { tbr2, tbr1, tir, tar1, tar2 },
      n,
      nTir,
      nBelow,
      nAbove,
      nAbsent,
      nNonPositive,
      reason: null
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  VARIABILITY SUITE
  // ════════════════════════════════════════════════════════════════════════
  /* MAGE — mean amplitude of the glycemic excursions above 1 SD (Service 1970).

     A TURN NEEDS A REVERSAL ABOVE 1 SD. Every sign change of the raw series was a turn here before, so
     one wobble of 1 mg/dL cut a rise of 80 into pieces, and the pieces under 1 SD then left the mean.
     On 107 CGM recordings that read a median of 18 % under the reference implementation.

     The first turn is the earlier of the first high and low that lie more than 1 SD apart, so a series
     that starts in the middle of a swing does not count from its first sample. The last leg ends at its
     extreme. Both directions count. */
  function mage(series, sd) {
    const v = series;
    const n = v.length;
    if (n < 4) return null;
    const exc = [];
    let lo = v[0], // the running low and high before the first turn
      hi = v[0],
      dir = 0,
      pivot = null,
      ext = null;
    for (const x of v) {
      if (dir === 0) {
        if (x - lo > sd) [dir, pivot, ext] = [1, lo, x];
        else if (hi - x > sd) [dir, pivot, ext] = [-1, hi, x];
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      } else if (dir * (x - ext) >= 0) {
        ext = x;
      } else if (dir * (ext - x) > sd) {
        exc.push(Math.abs(ext - pivot));
        [dir, pivot, ext] = [-dir, ext, x];
      }
    }
    if (dir !== 0) exc.push(Math.abs(ext - pivot));
    // §∅ — MAGE is the mean of the qualifying excursions. With none above 1 SD there is no mean to
    // take, so the value is null; the old fallback published the SD itself under MAGE's name.
    return exc.length ? round(mean(exc), 0) : null;
  }

  /* CONGA(n hours): SD of (G(t) − G(t−n))

     MET-1 §∅ · A REFUSAL NAMES ITSELF. Two conditions return null here and a consumer could not
     tell them apart: a cadence coarser than the window leaves no lag to difference against, and a
     record can hold fewer than five usable pairs. `sink` carries the reason out, the same way
     `gvp(c, _gvpMeta)` already carries the path length's basis. The parameter is last and
     optional, so every existing call keeps its meaning. */
  function conga(c, hours, sink) {
    const why = function (reason) {
      if (sink) sink.reason = reason;
      return null;
    };
    // ∅ API sweep F093 — an unmeasured cadence gives no lag, so the refusal names the cadence.
    if (c.cadence == null) return why('cadence-unmeasured');
    const lag = Math.round((hours * 60) / c.cadence);
    if (lag < 1) return why('cadence-coarser-than-window');
    const diffs = [];
    for (let i = lag; i < c.N; i++) {
      if (!_ana(c, i) || !_ana(c, i - lag)) continue;
      diffs.push(c.gV[i] - c.gV[i - lag]);
    }
    if (diffs.length < 5) return why('pairs-under-5');
    return round(std(diffs), 0);
  }

  // MODD: mean of |G(t) − G(t−24h)|
  /* `meta` is an optional last parameter (as in `gvp`): it receives the pair count, because five pairs —
     25 minutes past the first day — already give a value. */
  function modd(c, meta) {
    const lag = Math.round((24 * 60) / c.cadence);
    if (lag < 1 || c.N <= lag) return null;
    const diffs = [];
    for (let i = lag; i < c.N; i++) {
      if (!_ana(c, i) || !_ana(c, i - lag)) continue;
      diffs.push(Math.abs(c.gV[i] - c.gV[i - lag]));
    }
    if (meta) meta.pairs = diffs.length;
    if (diffs.length < 5) return null;
    return round(meanOf(diffs), 0);
  }

  // GVP: glucose variability percentage = trace path length vs flat line, %
  /* ∅ GVP IS A PATH LENGTH, so an unguarded step DRAWS A LINE THROUGH TIME THE SENSOR NEVER SAW.
     `_ana(c, i)` alone admitted a step whose EARLIER endpoint was WARMUP, COMPRESSION or GAP_LONG:
     the straight segment across that hole was added to `L` as though the trace had travelled it,
     inflating the variability percentage with an artifact. (`TCH-FUSED-ROBUST-HAT-FOLLOWUPS` already
     records compression lows inflating CGM variability — this is that, in the path-length metric.)
     Its three siblings that difference against an earlier cell — `conga`, `modd`, `magRate` — all
     guard BOTH endpoints; gvp was the only one of the four that did not.
     `meta` is an optional LAST param (§🧪 back-compat): the scalar contract is unchanged, and a caller
     that wants the basis passes an object to receive the pair counts. */
  /* GLU-L2 · GVP and MAG are path lengths, so at a cadence under 5 min they measured the integer rounding
     of the file: a wearer flat at 110.5 mg/dL read GVP 22.4 at 1 min and 1.4 at 5 min. Both are defined
     on 5-min traces, so a denser grid is read as the mean of the analysable cells of each 5-min bin. A
     bin with under half of its cells is absent, so a hole stays a hole. `pathCadenceMin` states the basis. */
  const PATH_CADENCE_MIN = 5;
  function _pathView(c) {
    if (c.cadence == null || c.cadence >= PATH_CADENCE_MIN || !c.N) return c;
    const binMs = PATH_CADENCE_MIN * 60000;
    const nb = Math.floor((c.gT[c.N - 1] - c.gT[0]) / binMs) + 1;
    const sum = new Float64Array(nb),
      cnt = new Uint32Array(nb),
      gV = new Float64Array(nb),
      gF = new Uint8Array(nb);
    for (let i = 0; i < c.N; i++) {
      if (!_ana(c, i)) continue;
      const b = Math.floor((c.gT[i] - c.gT[0]) / binMs);
      sum[b] += c.gV[i];
      cnt[b]++;
    }
    const need = PATH_CADENCE_MIN / c.cadence / 2;
    for (let b = 0; b < nb; b++) {
      const ok = cnt[b] > 0 && cnt[b] >= need;
      gV[b] = ok ? sum[b] / cnt[b] : NaN;
      gF[b] = ok ? c.FLAG.OK : c.FLAG.GAP_LONG;
    }
    return { N: nb, gV, gF, cadence: PATH_CADENCE_MIN, FLAG: c.FLAG };
  }
  function gvp(rec, meta) {
    const c = _pathView(rec);
    let L = 0,
      L0 = 0,
      pairs = 0,
      comparable = 0;
    const dtMin = c.cadence;
    for (let i = 1; i < c.N; i++) {
      comparable++;
      if (!_ana(c, i) || !_ana(c, i - 1)) continue;
      const dg = c.gV[i] - c.gV[i - 1];
      L += Math.sqrt(dtMin * dtMin + dg * dg);
      L0 += dtMin;
      pairs++;
    }
    if (meta) {
      meta.pairs = pairs;
      meta.comparable = comparable;
    }
    return L0 > 0 ? round((L / L0 - 1) * 100, 1) : null;
  }

  // LBGI / HBGI (Kovatchev) — mg/dL symmetrization
  function bgRisk(vals) {
    let rl = 0,
      rh = 0,
      n = 0;
    for (const bg of vals) {
      if (!_gIsReading(bg)) continue;
      const f = 1.509 * (Math.pow(Math.log(bg), 1.084) - 5.381);
      const r = 10 * f * f;
      if (f < 0) rl += r;
      else rh += r;
      n++;
    }
    // §∅ — zero scorable readings carry no risk estimate; the old body published LBGI 0 and HBGI 0.
    return { lbgi: n ? round(rl / n, 1) : null, hbgi: n ? round(rh / n, 1) : null };
  }

  function variability(c, ana, core) {
    const sd = core.sd;
    const _gvpMeta = {};
    const _adrr = adrrStats(c);
    /* MET-1 §∅ — ONE REASON CHANNEL, READ BY BOTH EXPORT ROADS. Each refusing producer writes its
       own condition into its own sink, and `absentReasons` carries only the keys that refused. A
       computed statistic writes nothing, so a present key always means a refusal and never a
       default. Both `glucoBuildNodeExport` and `glucoBuildSummaryExport` publish from this one
       object, which is what keeps the two roads from disagreeing about one record. */
    // MSX-20 — the keys are the EXPORT field names, so a reader finds the reason under the field that is null.
    const _why = { conga1h: {}, conga2h: {}, conga4h: {}, mag: {}, grade: {} };
    const _reasons = {};
    const _conga1 = conga(c, 1, _why.conga1h);
    const _conga2 = conga(c, 2, _why.conga2h);
    const _conga4 = conga(c, 4, _why.conga4h);
    const _mag = magRate(c, _why.mag);
    const _grade = grade(ana.vals, _why.grade, c.unit);
    // null = no lag of one day exists in this record, so no pair was looked for
    const _moddMeta = { pairs: null };
    const _jIndex = round(0.001 * Math.pow(core.mean + sd, 2), 1);
    if (_jIndex == null) _reasons.jIndex = core.mean == null || sd == null ? 'mean-or-sd-absent' : 'not-finite';
    for (const k of Object.keys(_why)) if (_why[k].reason) _reasons[k] = _why[k].reason;
    return {
      mage: mage(ana.vals, sd),
      conga1: _conga1,
      conga2: _conga2,
      conga4: _conga4,
      modd: modd(c, _moddMeta),
      moddPairs: _moddMeta.pairs,
      gvp: gvp(c, _gvpMeta),
      // the path length means nothing without the steps it was drawn over
      // GLU-L2 · the step of the trace GVP and MAG were read on, and the step the file has
      pathCadenceMin: c.cadence == null ? null : Math.max(c.cadence, PATH_CADENCE_MIN),
      gvpPairs: _gvpMeta.pairs,
      gvpComparable: _gvpMeta.comparable,
      jIndex: _jIndex,
      magRate: _mag,
      grade: _grade,
      // the keys that REFUSED, each with the condition that fired. Absent key ⇒ the statistic has a value.
      absentReasons: _reasons,
      adrr: _adrr.score,
      // §∅ — the days the mean averaged, of the calendar days the record holds.
      adrrDays: _adrr.days,
      adrrDaysOf: _adrr.daysOf,
      ...bgRisk(ana.vals)
    };
  }

  // MAG — mean absolute glucose change per hour (rate of change magnitude)
  function magRate(rec, sink) {
    const c = _pathView(rec);
    let sum = 0,
      hrs = 0;
    for (let i = 1; i < c.N; i++) {
      if (!_ana(c, i) || !_ana(c, i - 1)) continue;
      sum += Math.abs(c.gV[i] - c.gV[i - 1]);
      hrs += c.cadence / 60;
    }
    // MET-1 §∅ — no adjacent pair of measured cells, so the rate has no span to divide by.
    if (!(hrs > 0)) {
      if (sink) sink.reason = 'no-adjacent-measured-pair';
      return null;
    }
    return round(sum / hrs, 1);
  }

  // GRADE — Glycaemic Risk Assessment Diabetes Equation (Hill 2007), + zone contributions
  function grade(vals, sink, unit) {
    const cut = cutsFor(unit);
    let sum = 0,
      n = 0,
      hypo = 0,
      eu = 0,
      hyper = 0;
    for (const bg of vals) {
      if (!_gIsReading(bg)) continue;
      const mmol = bg / MGDL_PER_MMOL;
      // the GRADE log-log domain floor, not an absence test: the formula has no value under 1 mmol/L
      if (mmol <= 1) continue;
      let g = 425 * Math.pow(Math.log10(Math.log10(mmol)) + 0.16, 2);
      if (!isFinite(g)) continue;
      g = Math.min(50, g);
      sum += g;
      n++;
      if (bg < cut.low) hypo += g;
      else if (bg <= cut.tight) eu += g;
      else hyper += g;
    }
    /* MET-1 §∅ — the GRADE domain floor is not an absence test (see above), so a record can hold
       readings and still contribute none. The reason separates that from a record with no reading. */
    if (!n) {
      if (sink) sink.reason = 'no-reading-in-grade-domain';
      return null;
    }
    const tot = sum || 1;
    return { score: round(sum / n, 1), hypoPct: round((hypo / tot) * 100, 0), euPct: round((eu / tot) * 100, 0), hyperPct: round((hyper / tot) * 100, 0) };
  }

  /* ADRR — Average Daily Risk Range (Kovatchev): mean over days of (LRmax + HRmax) in risk space.

     GC-1 §∅ · THE MEAN NAMES THE DAYS IT AVERAGED, AND THE DAYS IT HAD
     (Residue `2026-12-02-glucodex-a-day-row-publishes-tir-from-thirty-minutes`). The floor is 20
     readings in a day, which is under two hours at a 5-minute cadence, and each day that clears it
     counts as one full day in the mean. The figure stays — the alternative is a refusal over a
     defined measurement — and it now travels with `adrrDays` of `adrrDaysOf`, the same disclosure
     `gvpPairs` carries for the path length. A consumer reads a 2-of-7 mean for what it is. */
  function adrrStats(c) {
    const days = byDay(c);
    let sum = 0,
      nd = 0;
    for (const [, cells] of days) {
      let lrMax = 0,
        hrMax = 0,
        cnt = 0;
      for (const i of cells) {
        if (!_ana(c, i)) continue;
        const bg = c.gV[i];
        if (!_gIsReading(bg)) continue;
        const f = 1.509 * (Math.pow(Math.log(bg), 1.084) - 5.381);
        const r = 10 * f * f;
        if (f < 0) lrMax = Math.max(lrMax, r);
        else hrMax = Math.max(hrMax, r);
        cnt++;
      }
      if (cnt > 20) {
        sum += lrMax + hrMax;
        nd++;
      }
    }
    return { score: nd >= 2 ? round(sum / nd, 1) : null, days: nd, daysOf: days.size };
  }

  // ─── POSTPRANDIAL RESPONSE (leverages meal markers) ───
  //     per meal: pre-meal baseline, peak rise, time-to-peak, +2 h delta, % returned to baseline
  const PEAK_REASON_TEXT = {
    'peak-above-the-sensor-range': 'no peak: glucose went above the range of the sensor',
    'peak-beside-a-hole': 'no peak: the highest reading is beside a hole in the record',
    'record-ends-before-the-peak': 'no peak: the readings stop while glucose still rises'
  };
  /* The line that the meal card and the metrics table print about the peak, or null when each meal has one.
     The highest meals leave a mean when the sensor printed `HI`, so the figure that stays is too low. */
  function mealPeakNote(m) {
    if (m.peakReason) return PEAK_REASON_TEXT[m.peakReason];
    if (m.peakOf == null || !(m.peakOf < m.nDays)) return null;
    const of = 'peak on ' + m.peakOf + ' of ' + m.nDays + (m.basis === 'log' ? ' meals' : ' days');
    return m.peakAbove ? of + '; ' + m.peakAbove + ' went above the range of the sensor, so the true mean is higher' : of;
  }
  function postprandial(c, meals, sink) {
    /* MET-1 §∅ — TWO ABSENCES, ONE NULL. A record with no meal marker and a record whose every
       marker fell under the window floor both returned null, so a consumer could not tell "nothing
       to compute against" from "computed and refused". `sink.reason` separates them. */
    if (!meals || !meals.length) {
      if (sink) sink.reason = 'no-meal-markers';
      return null;
    }
    /* GLU-L4 / GLU-L6 · each meal is a STAMP, and its window walks the grid by time, so it crosses midnight.
       A marker from a food log carries `events`, the stamps it was eaten at, and is scored at those alone.
       A marker typed by hand has a time of day and no date, so it is assumed eaten on every day. */
    const acc = meals.map((m) => ({
      label: m.label,
      category: m.category,
      dated: Array.isArray(m.events),
      nEvents: 0,
      baselines: [],
      peaks: [],
      ttp: [],
      peakBeside: 0,
      peakAbove: 0,
      peakCut: 0,
      d2h: [],
      ret: []
    }));
    const minAt = (ms) => Math.floor(ms / 60000);
    const DAY_MIN = 1440;
    const firstDay = c.N ? Math.floor(minAt(c.gT[0]) / DAY_MIN) : 0,
      lastDay = c.N ? Math.floor(minAt(c.gT[c.N - 1]) / DAY_MIN) : -1;
    for (let mi = 0; mi < meals.length; mi++) {
      const stamps = [];
      if (acc[mi].dated) for (const e of meals[mi].events) stamps.push(minAt(e));
      else for (let d = firstDay; d <= lastDay; d++) stamps.push(d * DAY_MIN + meals[mi].minOfDay);
      acc[mi].nEvents = stamps.length;
      for (const at of stamps) {
        const base = [];
        const seq = [];
        let above = 0; // readings above the sensor range, inside the 3 h window
        // the first cell at or after 30 min before the meal, by bisection on the grid's own clock
        let lo = 0,
          hi = c.N;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (minAt(c.gT[mid]) < at - 30) lo = mid + 1;
          else hi = mid;
        }
        for (let i = lo; i < c.N; i++) {
          const rel = minAt(c.gT[i]) - at;
          if (rel > 180) break;
          if (rel >= 0 && c.gF[i] === c.FLAG.ABOVE) above++;
          if (!_ana(c, i)) continue;
          if (rel < 0) base.push(c.gV[i]);
          /* `edge` = the cell before or after this one, inside the window, could not be read: a hole wider
             than a bridge, or a cell that the grid took out. The curve may be higher there. */ else
            seq.push({ rel, v: c.gV[i], edge: (rel > 0 && i > 0 && minAt(c.gT[i - 1]) >= at && !_ana(c, i - 1)) || (i + 1 < c.N && minAt(c.gT[i + 1]) - at <= 180 && !_ana(c, i + 1)) });
        }
        /* A reading above the range is a reading, so it counts for the floor of 6. Without it the longest
           highs left the meal count, and nothing said that the mean had lost them. */
        if (seq.length + above < 6 || base.length < 2) continue;
        seq.sort((a, b) => a.rel - b.rel);
        const baseline = meanOf(base);
        let peak = -1,
          ttp = 0;
        for (const s of seq) {
          if (s.v > peak) {
            peak = s.v;
            ttp = s.rel;
          }
        }
        // §∅ — the +2 h value must sit near +2 h. Without the ±15 min bound a record that ends at
        // +30 min published its +30 min reading as the 2 h delta.
        let v2 = null,
          best = Infinity;
        for (const s of seq) {
          const dd = Math.abs(s.rel - 120);
          if (dd <= 15 && dd < best) {
            best = dd;
            v2 = s.v;
          }
        }
        const ret = seq.some((s) => s.rel > ttp && s.v <= baseline + 15);
        // a window whose last reading is before +165 min did not see 3 h, so it cannot say "never returned"
        // `seq` is empty when each reading of the window was above the range; `above` then decides below
        const reached = seq.length > 0 && seq[seq.length - 1].rel >= 165;
        const pm = acc[mi];
        pm.baselines.push(baseline);
        /* A maximum where the data stop is not a peak: on the last cell of a window that the record cuts,
           or on a cell beside a hole INSIDE the window. The end test alone let a hole from +20 to +100 min
           publish +30 at 15 min for a true +90 at 45. A hole away from the maximum keeps the peak. */
        const beside = seq.some((s) => s.v === peak && s.edge);
        if (above) pm.peakAbove++;
        else if (beside) pm.peakBeside++;
        else if (reached || ttp < seq[seq.length - 1].rel) {
          pm.peaks.push(peak - baseline);
          pm.ttp.push(ttp);
        } else pm.peakCut++;
        if (v2 != null) pm.d2h.push(v2 - baseline);
        // "returned" counts from the peak, so with the peak unread there is nothing to return from
        if (reached && !beside && !above) pm.ret.push(ret ? 1 : 0);
      }
    }
    const out = acc
      .map((pm) => ({
        label: pm.label,
        category: pm.category,
        nDays: pm.baselines.length,
        peakOf: pm.peaks.length,
        // meals whose peak was above the sensor range: over 0, the mean peak below is too low
        peakAbove: pm.peakAbove,
        // `log` = scored at the stamps of the food log; `assumed-daily` = a hand-typed time, scored on each day
        basis: pm.dated ? 'log' : 'assumed-daily',
        nEvents: pm.nEvents,
        returnedOf: pm.ret.length,
        baseline: pm.baselines.length ? round(meanOf(pm.baselines), 0) : null,
        peakDelta: pm.peaks.length ? round(meanOf(pm.peaks), 0) : null,
        peakReason: pm.peaks.length || !pm.baselines.length ? null : pm.peakAbove ? 'peak-above-the-sensor-range' : pm.peakBeside ? 'peak-beside-a-hole' : 'record-ends-before-the-peak',
        timeToPeakMin: pm.ttp.length ? round(meanOf(pm.ttp), 0) : null,
        delta2h: pm.d2h.length ? round(meanOf(pm.d2h), 0) : null,
        returnedPct: pm.ret.length ? round(meanOf(pm.ret) * 100, 0) : null
      }))
      .filter((s) => s.nDays > 0);
    if (!out.length) {
      if (sink) sink.reason = 'no-meal-cleared-the-window-floor';
      return null;
    }
    return out;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PATTERN DETECTION (event-level → Ganglior)
  // ════════════════════════════════════════════════════════════════════════
  function hourOf(ms) {
    const d = new Date(ms);
    return d.getUTCHours() + d.getUTCMinutes() / 60;
  }
  function dayKey(ms) {
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + (d.getUTCMonth() + 1) + '-' + d.getUTCDate();
  }
  function hhmm(ms) {
    const d = new Date(ms);
    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ':' + String(d.getUTCSeconds()).padStart(2, '0');
  }

  // group cells into calendar days
  function byDay(c) {
    const days = new Map();
    for (let i = 0; i < c.N; i++) {
      const k = dayKey(c.gT[i]);
      if (!days.has(k)) days.set(k, []);
      days.get(k).push(i);
    }
    return days;
  }

  // Dawn phenomenon: nadir 03:00–06:00 → pre-breakfast 06:00–08:00 rise, per day; flag ≥20 mg/dL
  function dawnPhenomenon(c) {
    const days = byDay(c);
    const deltas = [];
    for (const [k, cells] of days) {
      let nadir = Infinity,
        pre = [],
        sawLow = false,
        sawHigh = false;
      for (const i of cells) {
        const h = hourOf(c.gT[i]);
        // a Low in the nadir window or a High in the peak window makes `delta` a floor
        if (c.gF[i] === c.FLAG.BELOW && h >= 3 && h < 6) sawLow = true;
        if (c.gF[i] === c.FLAG.ABOVE && h >= 6 && h < 8) sawHigh = true;
        if (!_ana(c, i)) continue;
        if (h >= 3 && h < 6) nadir = Math.min(nadir, c.gV[i]);
        else if (h >= 6 && h < 8) pre.push(c.gV[i]);
      }
      if (isFinite(nadir) && pre.length >= 2) {
        const preMean = meanOf(pre);
        deltas.push({
          day: k,
          nadir: sawLow ? null : Math.round(nadir), // the nadir is below every reading when one was Low
          pre: sawHigh ? null : Math.round(preMean),
          delta: Math.round(preMean - nadir),
          atMs:
            cells.find((i) => {
              const h = hourOf(c.gT[i]);
              return h >= 6 && h < 8;
            }) != null
              ? c.gT[
                  cells.find((i) => {
                    const h = hourOf(c.gT[i]);
                    return h >= 6 && h < 8;
                  })
                ]
              : c.gT[cells[0]]
        });
      }
    }
    /* §∅ — A RECORD WITH NO 03–06h → 06–08h WINDOW HAS NO DAWN VERDICT. `deltas` is empty when no day
       carries a nadir in 03:00–06:00 beside at least two samples in 06:00–08:00 — a wear that starts
       after breakfast, a night whose whole span is warm-up or long gap, a trimmed export. The old line
       answered `present: false`, the SAME value a measured absence of a rise produces, so a record with
       zero windows claimed the negative clinical finding, and the export carried
       `patterns.dawnPhenomenon.present: false` where a reader sees a checked result.
       `tierOf` below already carries the sibling fix for an unmeasured span (§∅, task 32). `present`
       now reads null WITH its reason; `days` and `nDays` still say how many days contributed, so a
       consumer holding only the list renders "—" instead of "not flagged". */
    if (!deltas.length) return { present: null, medianDelta: null, days: [], nDays: 0, reason: 'no-day-with-both-windows' };
    const md = Math.round(median(deltas.map((d) => d.delta)));
    return { present: md >= 20, medianDelta: md, days: deltas, nDays: deltas.length };
  }

  // Nocturnal hypo: 00:00–06:00 runs ≥15 min < 70 mg/dL
  function nocturnalHypo(c) {
    // §∅ — an episode is ≥15 min. With no measured rate, 15/null was Infinity and no run qualified,
    // so the app published 0 episodes over a night that holds lows.
    if (c.cadence == null) return null;
    const minCells = Math.max(2, Math.round(15 / c.cadence));
    const eps = [];
    let run = /** @type {any} */ (null);
    // `min` is null when the episode left the sensor range: its nadir is below every reading it holds
    const flush = () => {
      if (!run || run.e - run.s + 1 < minCells) return;
      eps.push({ startMs: c.gT[run.s], endMs: c.gT[run.e], min: run.below ? null : Math.round(run.min), durMin: Math.round((run.e - run.s + 1) * c.cadence), belowRange: run.below });
    };
    for (let i = 0; i < c.N; i++) {
      const h = hourOf(c.gT[i]);
      const night = h < 6;
      // a Low cell is below the sensor range, so it is below 70 and it has no value to take a minimum over
      const below = c.gF[i] === c.FLAG.BELOW;
      const lo = below || (_ana(c, i) && c.gV[i] < cutsFor(c.unit).low);
      if (night && lo) {
        if (!run) run = { s: i, min: Infinity, below: false };
        if (below) run.below = true;
        else run.min = Math.min(run.min, c.gV[i]);
        run.e = i;
      } else {
        flush();
        run = null;
      }
    }
    flush();
    return eps;
  }

  /* GH-1 S3 (Tern batch 195) · the nights that hold a night reading. A night is a calendar date with at least
     `minCells` readings in 00:00–06:00 that are analyzable or below range. A record with no such night never
     looked for a nocturnal low, so its episode list reads null with a reason and never a measured `[]`. */
  /* ── MET-4 · GLYCEMIA RISK INDEX ──────────────────────────────────────────────────────────────
     Klonoff DC et al. 2023, J Diabetes Sci Technol 17(5):1226, doi:10.1177/19322968221085273,
     Equations 1-4: Hypo component = VLow + 0.8·Low; Hyper component = VHigh + 0.5·High;
     GRI = 3.0·Hypo + 1.6·Hyper, capped at 100. VLow <54, Low 54-<70, High >180-250, VHigh >250 mg/dL,
     each a percentage of the readings. Those four bands ARE coreMetrics' tbr2 / tbr1 / tar1 / tar2,
     so the index reads the raw band counts (not the 1-decimal display shares). A censored Low cell
     sits in tbr2 and a censored High cell in tar2 already, and a band count needs no value, so the
     index is exact under censoring. No band population → null with the reason, never a 0. */
  function glycemiaRisk(core) {
    const N = core && core.nTir;
    if (!N) return { gri: null, griHypo: null, griHyper: null, reason: 'no-readings' };
    const t = core.tirN;
    const pc = (x) => (x / N) * 100;
    const hypo = pc(t.tbr2) + 0.8 * pc(t.tbr1);
    const hyper = pc(t.tar2) + 0.5 * pc(t.tar1);
    return { gri: round(Math.min(100, 3.0 * hypo + 1.6 * hyper), 1), griHypo: round(hypo, 1), griHyper: round(hyper, 1), reason: null };
  }

  /* ── MET-4 · HYPO AND HYPER EPISODES OVER THE WHOLE RECORD ────────────────────────────────────
     Danne T et al. 2017, Diabetes Care 40(12):1631, doi:10.2337/dc17-1600: an event begins with
     readings beyond the threshold for at least 15 min and ends with readings for 15 min at
     ≥70 mg/dL; level 1 is <70, level 2 is <54, hyperglycemia level 1 >180 and level 2 >250, and
     an episode has a 15-min minimum. The paper states no end rule for a hyper event; this code
     uses the mirror of the hypo rule (15 min at or under the level's threshold) and says so in
     `endRule`. A Low cell counts as below and a High cell as above; neither carries a value, so
     an episode that holds one has a null nadir / peak. A non-analysable cell (warm-up, long gap,
     compression) is a discontinuity: it closes an open episode as `endedBy: 'gap'` and restarts
     the recovery count, because nothing says what the glucose did across it. */
  const EPISODE_DEFS = {
    hypoEpisodes: { side: 'low', enter: 70, exit: 70, enterCut: 'low', exitCut: 'low' },
    hypo2Episodes: { side: 'low', enter: 54, exit: 70, enterCut: 'vlow', exitCut: 'low' },
    hyperEpisodes: { side: 'high', enter: 180, exit: 180, enterCut: 'high', exitCut: 'high' },
    hyper2Episodes: { side: 'high', enter: 250, exit: 250, enterCut: 'vhigh', exitCut: 'vhigh' }
  };
  function glucoseEpisodes(c, def) {
    if (c.cadence == null) return { n: null, totalMin: null, episodes: null, reason: 'cadence-unmeasured' };
    const minCells = Math.max(1, Math.round(15 / c.cadence));
    const low = def.side === 'low';
    const cut = cutsFor(c.unit);
    const enter = def.enterCut ? cut[def.enterCut] : def.enter;
    const exit = def.exitCut ? cut[def.exitCut] : def.exit;
    const eps = [];
    let run = /** @type {any} */ (null); // candidate or open episode
    let rec = 0; // consecutive recovered cells inside an open episode
    let seen = 0; // analysable or censored cells — the cells this count examined (Shrike 2186 A5)
    const close = (endIdx, endedBy) => {
      if (run && run.open) {
        eps.push({
          startMs: c.gT[run.s],
          endMs: c.gT[endIdx],
          durMin: Math.round((endIdx - run.s + 1) * c.cadence),
          extreme: run.censored ? null : Math.round(run.x),
          censored: run.censored,
          endedBy
        });
      }
      run = null;
      rec = 0;
    };
    for (let i = 0; i < c.N; i++) {
      const f = c.gF[i];
      const cens = low ? f === c.FLAG.BELOW : f === c.FLAG.ABOVE;
      const otherCens = low ? f === c.FLAG.ABOVE : f === c.FLAG.BELOW;
      if (!cens && !otherCens && !_ana(c, i)) {
        if (run) close(run.last, 'gap');
        continue;
      }
      seen++;
      const v = c.gV[i];
      const beyond = cens || (!otherCens && (low ? v < enter : v > enter));
      const recovered = otherCens || (!cens && (low ? v >= exit : v <= exit));
      if (!run) {
        if (beyond) run = { s: i, last: i, x: cens ? null : v, censored: cens, open: minCells <= 1 };
        continue;
      }
      if (beyond || !recovered) {
        if (beyond) {
          run.last = i;
          if (cens) run.censored = true;
          else if (run.x == null || (low ? v < run.x : v > run.x)) run.x = v;
        }
        if (!run.open && beyond && i - run.s + 1 >= minCells) run.open = true;
        if (!run.open && !beyond) run = null; // the candidate broke before 15 min
        rec = 0;
        continue;
      }
      // recovered cell
      if (!run.open) {
        run = null;
        continue;
      }
      rec++;
      if (rec >= minCells) close(run.last, 'recovered');
    }
    if (run && run.open) close(run.last, 'record-end');
    // §∅ — a record with no analysable cell examined nothing, so it has no episode count. A 0 there
    // read as "no episode", over a record that never showed a reading.
    if (seen === 0) return { n: null, totalMin: null, episodes: null, reason: 'no-analysable-cell' };
    const totalMin = eps.reduce((a, e) => a + e.durMin, 0);
    return { n: eps.length, totalMin, episodes: eps, reason: null };
  }

  /* ── MET-4 · AREA BEYOND 70 AND 180 mg/dL, PER DAY OF MEASURED TIME ──────────────────────────
     Direct arithmetic, no literature constant: Σ max(0, 180 − g) or max(0, g − 180) × cadence over
     the analysable cells, in mg/dL·h, divided by the analysable hours / 24. A Low or High cell
     carries no value, so its area is unknown: the sum skips it, `censoredCells` counts it and
     `isFloor` says the published area is a lower bound. Fewer than one analysable hour → null. */
  function glucoseAuc(c) {
    if (c.cadence == null) return { aucBelow70: null, aucAbove180: null, measuredHours: null, censoredBelow: null, censoredAbove: null, reason: 'cadence-unmeasured' };
    const cut = cutsFor(c.unit);
    let below = 0,
      above = 0,
      cells = 0,
      cb = 0,
      ca = 0;
    for (let i = 0; i < c.N; i++) {
      if (c.gF[i] === c.FLAG.BELOW) cb++;
      else if (c.gF[i] === c.FLAG.ABOVE) ca++;
      if (!_ana(c, i)) continue;
      cells++;
      const v = c.gV[i];
      if (v < cut.low) below += cut.low - v;
      else if (v > cut.high) above += v - cut.high;
    }
    const hours = (cells * c.cadence) / 60;
    if (hours < 1) return { aucBelow70: null, aucAbove180: null, measuredHours: round(hours, 2), censoredBelow: cb, censoredAbove: ca, reason: 'under-1-measured-hour' };
    const perDay = (s) => round((s * c.cadence) / 60 / (hours / 24), 1);
    return { aucBelow70: perDay(below), aucAbove180: perDay(above), measuredHours: round(hours, 2), censoredBelow: cb, censoredAbove: ca, belowIsFloor: cb > 0, aboveIsFloor: ca > 0, reason: null };
  }

  function nocturnalNightsCovered(c) {
    if (c.cadence == null) return null;
    const minCells = Math.max(2, Math.round(15 / c.cadence));
    const per = {};
    for (let i = 0; i < c.N; i++) {
      if (!(hourOf(c.gT[i]) < 6)) continue;
      if (c.gF[i] === c.FLAG.BELOW || _ana(c, i)) {
        const k = dayKey(c.gT[i]);
        per[k] = per[k] === undefined ? 1 : per[k] + 1;
      }
    }
    return Object.keys(per)
      .filter((k) => per[k] >= minCells)
      .sort();
  }

  /* §∅ (Tern #24048) — HOW MUCH OF A SPAN THE CGM MEASURED. The first and the last cell of the file say
     nothing about the time between them: a sensor gap over the whole ECG night still "overlapped" it, and a
     night with no reading read as a night with no low. One count serves both questions. A cell counts when it
     is analyzable or outside the sensor range; a Low cell and a High cell were both measured. `night` is the
     00:00–06:00 part, the only part `nocturnalHypo` searches. `full` allows for the grid phase: a half-open
     span of L minutes holds at least floor(L / step) cells. */
  function spanCoverage(c, startMs, endMs) {
    if (startMs == null || endMs == null || !(endMs > startMs) || !c || !(c.N > 1)) return null;
    const stepMin = (c.gT[c.N - 1] - c.gT[0]) / (c.N - 1) / 60000;
    let cells = 0,
      nightCells = 0;
    for (let i = 0; i < c.N; i++) {
      if (c.gT[i] < startMs || c.gT[i] >= endMs) continue;
      if (!(_ana(c, i) || c.gF[i] === c.FLAG.BELOW || c.gF[i] === c.FLAG.ABOVE)) continue;
      cells++;
      if (hourOf(c.gT[i]) < 6) nightCells++;
    }
    // 00:00–06:00 time before an instant; the difference of two is the night time of the span, with no loop over days
    const nightBefore = (ms) => Math.floor(ms / 86400000) * 6 * 3600000 + Math.min(ms - Math.floor(ms / 86400000) * 86400000, 6 * 3600000);
    const nightMs = nightBefore(endMs) - nightBefore(startMs);
    const part = (n, ms) => {
      const spanMin = ms / 60000;
      return { measuredMin: Math.round(Math.min(n * stepMin, spanMin)), spanMin: Math.round(spanMin), cells: n, full: n > 0 && n >= Math.floor(spanMin / stepMin + 1e-9) };
    };
    return { all: part(cells, endMs - startMs), night: part(nightCells, nightMs) };
  }

  /* THE SPREAD OF GLUCOSE DURING ONE ECG NIGHT (Tern #24204). The app took 00:00–06:00 of EVERY night of
     the record, and its event then carried the start time of one night. The cells here are the measured
     ones inside the ECG span: a gap fill, a compression low and a censored cell carry no spread.
     The 3 h floor is a choice and no study supports it: it is half of the 6 h window used before. */
  const NIGHT_CV_MIN_MEASURED = 180;
  function ecgNightCV(c, startMs, endMs) {
    const none = (reason, measuredMin, spanMin) => ({ cv: null, reason, measuredMin, spanMin });
    if (startMs == null) return none('ecg-start-absent', null, null);
    if (endMs == null || !(endMs > startMs)) return none('ecg-span-unknown', null, null);
    if (!c || !(c.N > 1)) return none('no-glucose-in-ecg-span', null, null);
    const spanMs = Math.min(c.gT[c.N - 1], endMs) - Math.max(c.gT[0], startMs);
    if (!(spanMs > 0)) return none('no-ecg-cgm-overlap', null, null);
    const v = [];
    for (let i = 0; i < c.N; i++) if (c.gT[i] >= startMs && c.gT[i] < endMs && _ana(c, i) && isFinite(c.gV[i])) v.push(c.gV[i]);
    const ecgMin = Math.round((endMs - startMs) / 60000),
      min = Math.round(Math.min((v.length * (c.gT[c.N - 1] - c.gT[0])) / (c.N - 1), endMs - startMs) / 60000);
    if (!v.length) return none('no-glucose-in-ecg-span', 0, ecgMin);
    if (min < NIGHT_CV_MIN_MEASURED) return none('glucose-night-too-short', min, ecgMin);
    const m = /** @type {number} */ (mean(v)); // 3 h of cells, never empty
    return { cv: +((std(v, m) / m) * 100).toFixed(1), reason: null, measuredMin: min, spanMin: ecgMin };
  }

  // ─── hypo⟷QTc: the app reads a prolonged QTc beside the night's lows ───
  //     `hypos` is null when the rate was refused: no episode was looked for, so nothing is clear.
  /* §∅ (Tern batch 134 F2) — `scope` is optional and last, so a caller that passes nothing keeps the
     earlier text byte for byte. It carries WHY the caller holds no episode list, and whether the list
     it does hold was scoped to the ECG night. Without it every refusal printed the cadence reason, so
     an ECG export with no duration read as "no measured cadence" — a reason that was not the one. */
  function hypoQtcRead(hypos, qtc, qtcBorderline, qtcLong, sex, scope) {
    const scopeReason = (scope && scope.reason) || null;
    const noCount =
      scopeReason === 'ecg-span-unknown'
        ? 'the nocturnal hypos could not be scoped to the ECG night (the ECG export declares no duration)'
        : scopeReason === 'ecg-start-absent'
          ? 'the nocturnal hypos could not be scoped to the ECG night (the ECG export carries no start timestamp)'
          : scopeReason === 'no-night-covered'
            ? 'the nocturnal hypos could not be counted (the CGM record holds no night)'
            : scopeReason === 'no-glucose-on-ecg-night'
              ? 'the nocturnal hypos could not be counted (the CGM record holds no glucose reading on the ECG night)'
              : scopeReason === 'ecg-outside-night-hours'
                ? 'the nocturnal hypos could not be counted (the ECG recording holds no time between 00:00 and 06:00)'
                : scopeReason === 'ecg-night-glucose-under-15-min'
                  ? 'the nocturnal hypos could not be counted (the ECG night holds less than 15 min of glucose, and an episode needs 15 min)'
                  : 'the nocturnal hypos could not be counted (no measured cadence)';
    const scoped = !!scope && scopeReason == null;
    // a partly covered night: "none" holds for the covered part only, and each sentence says so
    const night = (scoped && scope.coverage && scope.coverage.night) || null;
    const partly = night && !night.full ? night.measuredMin + ' of ' + night.spanMin + ' min' : null;
    const window_ = partly ? 'in the covered part of the ECG night (' + partly + ' between 00:00 and 06:00)' : scoped ? 'on the ECG night' : 'this period';
    const partlyNote = partly ? ' Glucose covers ' + partly + ' of the ECG night between 00:00 and 06:00.' : '';
    const qtcProlonged = qtc != null && qtc > qtcBorderline;
    const nNocturnalHypo = hypos ? hypos.length : null;
    // an episode that left the sensor range has no nadir, so the night has no minimum either
    const minNightGlucose = hypos && hypos.length && hypos.every((h) => h.min != null) ? Math.min(...hypos.map((h) => h.min)) : null;
    /* §∅ · the risk word is null when the pair was not assessed, and `hypoQtcReason` says why. The old
       word was 'none', which a reader of the export takes for "no risk"; the true negative is 'clear'. */
    let hypoQtcRisk = /** @type {string|null} */ (null),
      hypoQtcReason = /** @type {string|null} */ (null),
      hypoQtcNote = /** @type {string|null} */ (null);
    if (qtc == null) {
      hypoQtcReason = 'qtc-absent';
      hypoQtcNote = 'The ECG export carries no QTc, so the hypo⟷QTc pattern is not assessed.';
    } else {
      if (nNocturnalHypo > 0 && qtcProlonged) {
        hypoQtcRisk = 'elevated';
        hypoQtcNote =
          'Nocturnal hypoglycemia (' +
          nNocturnalHypo +
          ' episode' +
          (nNocturnalHypo > 1 ? 's' : '') +
          (minNightGlucose == null ? ', nadir below the sensor range' : ', nadir ' + minNightGlucose + ' mg/dL') +
          ') coincides with a prolonged QTc (' +
          qtc +
          ' ms). Hypoglycemia is a recognised QTc-prolonging trigger — this same-night coincidence is the arrhythmic-risk pattern behind "dead-in-bed". Directional, single-lead — confirm with a clinician/12-lead.' +
          partlyNote;
      } else if (qtcProlonged) {
        hypoQtcRisk = 'qtc-only';
        hypoQtcNote =
          'QTc ' +
          qtc +
          ' ms is ' +
          (qtc > qtcLong ? 'prolonged' : 'borderline') +
          ' (threshold ' +
          qtcBorderline +
          ' ms for ' +
          (sex === 'F' ? 'F' : 'M') +
          (nNocturnalHypo == null ? ') and ' + noCount : ') but no nocturnal hypos were measured ' + window_) +
          ' — repolarisation watch, not a glucose-linked flag.';
      } else if (nNocturnalHypo > 0) {
        hypoQtcRisk = 'hypo-only';
        hypoQtcNote =
          'Nocturnal hypos present but QTc (' +
          qtc +
          ' ms) is within range — no repolarisation amplification seen ' +
          (scoped ? 'on the ECG night. The pair is watched on the same night.' : 'on this (possibly different) night. Keep aligned-night data to watch the pair.') +
          partlyNote;
      } else if (nNocturnalHypo == null) {
        hypoQtcReason = scopeReason || 'hypo-cadence-unmeasured';
        hypoQtcNote = 'QTc ' + qtc + ' ms within range. ' + noCount.charAt(0).toUpperCase() + noCount.slice(1) + ', so the hypo⟷QTc pattern is not assessed.';
      } else {
        hypoQtcRisk = 'clear';
        hypoQtcNote = 'QTc ' + qtc + ' ms within range and no nocturnal hypos ' + window_ + (partly ? ' — the rest of the night was not measured.' : ' — the hypo⟷QTc arrhythmic pattern is absent.');
      }
    }
    return { nNocturnalHypo, minNightGlucose, hypoQtcRisk, hypoQtcReason, hypoQtcNote };
  }

  // ─── daypart variability (CV by time-of-day) — mirrors Lingo's overnight/morning/
  //     afternoon/evening CV breakdown. Total CV is core.cv; these localise it. ───
  function daypartVariability(c, totalCV) {
    const parts = /** @type {{overnight:number[],morning:number[],afternoon:number[],evening:number[]}} */ ({ overnight: [], morning: [], afternoon: [], evening: [] });
    for (let i = 0; i < c.N; i++) {
      if (!_ana(c, i)) continue;
      const h = new Date(c.gT[i]).getUTCHours();
      const k = h < 6 ? 'overnight' : h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening';
      parts[k].push(c.gV[i]);
    }
    const stat = (a) => {
      if (a.length < 5) return { cv: null, mean: null, n: a.length };
      const m = meanOf(a);
      return { cv: round((std(a, m) / m) * 100, 1), mean: round(m, 0), n: a.length };
    };
    return {
      total: totalCV,
      overnight: stat(parts.overnight),
      morning: stat(parts.morning),
      afternoon: stat(parts.afternoon),
      evening: stat(parts.evening),
      windows: { overnight: '00:00–06:00', morning: '06:00–12:00', afternoon: '12:00–18:00', evening: '18:00–24:00' }
    };
  }

  // Unannotated excursions: rapid sustained rises (no meal markers in v1) → excursion events
  function excursions(c, meals) {
    // §∅ — a rise is judged per minute, so no measured rate means no verdict, not zero excursions
    if (c.cadence == null) return null;
    // slope over ~15 min; a rise of ≥ ~45 mg/dL peak-over-trough with rate ≥ 1.0 mg/dL/min
    const w = Math.max(1, Math.round(15 / c.cadence));
    const evs = [];
    let i = 0;
    // meal markers are time-of-day {minOfDay, category} recurring daily; match an excursion
    // start that falls within a window from -20 min to +75 min of a meal time.
    const matchMeal = (ms) => {
      if (!meals || !meals.length) return null;
      const d = new Date(ms);
      const mod = d.getUTCHours() * 60 + d.getUTCMinutes();
      let best = null,
        bd = 1e9;
      for (const m of meals) {
        let diff = mod - m.minOfDay;
        // the clock is a circle: a 23:30 meal and a 00:10 rise are 40 min apart, not -1400
        if (diff > 720) diff -= 1440;
        else if (diff < -720) diff += 1440;
        if (diff < -20 || diff > 75) continue;
        if (Math.abs(diff) < bd) {
          bd = Math.abs(diff);
          best = m;
        }
      }
      return best;
    };
    while (i < c.N - w) {
      if (!_ana(c, i)) {
        i++;
        continue;
      }
      const trough = c.gV[i];
      const maxAhead = Math.min(c.N - 1, i + Math.round(180 / c.cadence));
      let peak = trough,
        peakI = i,
        hitAbove = false;
      for (let k = i; k <= maxAhead; k++) {
        // §∅ — a non-analysable cell (a GAP_LONG interpolation, warm-up or compression) ends the
        // window: the old scan read the drawn line across a long gap and could publish its peak.
        if (!_ana(c, k)) {
          hitAbove = c.gF[k] === c.FLAG.ABOVE; // the rise left the sensor range, so `peak` is a floor
          break;
        }
        if (c.gV[k] > peak) {
          peak = c.gV[k];
          peakI = k;
        }
        if (c.gV[k] < trough - 10) break;
      }
      const rise = peak - trough;
      const durMin = (peakI - i) * c.cadence;
      const rate = durMin > 0 ? rise / durMin : 0;
      if (rise >= 45 && rate >= 1.0 && c.gV[i] < 160) {
        // ── THE ONSET IS THE LAST SAMPLE STILL AT THE TROUGH, NOT THE FIRST TROUGH THAT QUALIFIES ──
        // The scan above qualifies the EARLIEST trough whose rise over time-to-peak reaches the rate.
        // On a flat baseline that is a sample long before the rise: a 60 → 200 mg/dL step at 18:00
        // qualified from 15:40, because 140 mg/dL over 140 min is exactly 1.0 mg/dL/min (residue
        // 2026-11-08-glucodex-excursions-start-140-min-before-the-step). So the onset walks forward
        // to the last analysable sample before the peak that is still within the scan's own 10 mg/dL
        // trough band. Detection, rise and peak are unchanged: a later onset only shortens durMin, so
        // the rate it re-derives can only rise above the threshold that already passed.
        let s = i;
        for (let k = i + 1; k < peakI; k++) if (_ana(c, k) && c.gV[k] <= trough + 10) s = k;
        const onDurMin = (peakI - s) * c.cadence;
        const onRate = onDurMin > 0 ? rise / onDurMin : rate;
        const meal = matchMeal(c.gT[s]);
        evs.push({
          startMs: c.gT[s],
          peakMs: c.gT[peakI],
          trough: Math.round(trough),
          peak: Math.round(peak),
          rise: Math.round(rise),
          peakAboveRange: hitAbove,
          rateMgMin: +onRate.toFixed(2),
          durMin: Math.round(onDurMin),
          meal: meal ? meal.label : null,
          mealCat: meal ? meal.category : null,
          annotated: !!meal
        });
        i = peakI + w;
      } else i++;
    }
    return evs;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  AGP AGGREGATION — per-hour percentile bands + per-day rollups
  // ════════════════════════════════════════════════════════════════════════
  function agp(c) {
    // 48 half-hour bins across the 24h clock
    const NB = 48;
    const bins = /** @type {number[][]} */ (Array.from({ length: NB }, () => []));
    /* §∅ — the censored cells of each bin rank at its ends (`censoredQuantile`), so a `Low` run at
       03:00 nulls that bin's lower band instead of leaving the band on the numeric survivors. */
    const cBelow = new Array(NB).fill(0),
      cAbove = new Array(NB).fill(0);
    for (let i = 0; i < c.N; i++) {
      const h = hourOf(c.gT[i]);
      const b = Math.min(NB - 1, Math.floor(h * 2));
      const cen = _censoredIn(c, [i]);
      cBelow[b] += cen.below;
      cAbove[b] += cen.above;
      if (!_ana(c, i)) continue;
      bins[b].push(c.gV[i]);
    }
    const AQ = { p10: 0.1, p25: 0.25, p50: 0.5, p75: 0.75, p90: 0.9 };
    const hourly = bins.map((arr, b) => {
      const nB = cBelow[b],
        nA = cAbove[b];
      const cen = nB || nA ? { nBelow: nB, nAbove: nA } : {};
      if (arr.length < 2) return { h: b / 2, n: arr.length, ...cen, p10: null, p25: null, p50: null, p75: null, p90: null };
      const s = arr.sort((a, b) => a - b);
      const row = /** @type {Record<string, any>} */ ({ h: b / 2, n: arr.length, ...cen });
      for (const k of Object.keys(AQ)) row[k] = round(censoredQuantile(s, nB, nA, AQ[k]), 0);
      const ref = _pctRefused(AQ, s.length, nB, nA);
      if (ref) row.pctRefused = ref;
      return row;
    });
    return hourly;
  }

  /* §∅ — `refused` (optional) collects each day the floor drops, with its measured count and the
     reason (Residue `2026-12-03-glucodex-cross-window-has-no-count-of-refused-days`). Reduced
     coverage annotates: the window keeps the days it can describe, and names the ones it cannot. */
  function perDay(c, refused) {
    const days = byDay(c);
    const out = [];
    /* GXC-1 F2 (Shrike 308) · THE DAY ROW CARRIES THE RECORD'S DAYS OF WEAR.
       `glucodex-cross.js` reads `gmiDays` off each day row to raise the short-record GMI label
       (`GMI (under 14 d)`). No day row carried the field, so the label read a bare `GMI` on a
       6-hour record and the count of short rows counted 0. The wear length is a RECORD fact, so every
       row of one wear states the same number, which is what the label asks about. The record-level
       field keeps its own site; this is the same quantity, written where the cross layer reads it.
       §∅ — `null` when the cadence was never measured, because `activeMin` is `null` then. */
    const recordGmiDays = c.activeMin == null ? null : +(c.activeMin / 1440).toFixed(2);
    /* GZ-1 F2 · A DAY THAT HOLDS A CLOCK SEAM REFUSES (owner ruling 2026-09-17). On that day the
       civil clock repeated or skipped an hour, so its cells are not one continuous stretch: a
       repeated hour holds two passes in one set of cells, and a skipped hour reads as a gap no
       sensor made. The day takes no row and is named with the reason `clock-seam`. Every other
       day keeps its row and its values. */
    const seamDays = new Set((c.clockSeams || []).map((sm) => dayKey(sm.tMs)));
    for (const [k, cells] of days) {
      const vals = [];
      let nMeasured = 0;
      for (const i of cells) {
        if (_ana(c, i)) {
          vals.push(c.gV[i]);
          /* GD-1 D1 · a bridged `FLAG.GAP` cell is analysable (it carries an interpolated value) but it is not a
             reading. The day floor counts the readings the sensor made, so 4 measured readings plus 3 bridged
             cells take no row. `nMeasured` is published beside `n`. */
          if (c.gF[i] !== c.FLAG.GAP) nMeasured++;
        }
      }
      if (seamDays.has(k)) {
        if (refused) refused.push({ day: k, n: nMeasured, reason: 'clock-seam' });
        continue;
      }
      if (nMeasured < 6) {
        if (refused) refused.push({ day: k, n: nMeasured, reason: 'under-6-readings' });
        continue;
      }
      const cm = coreMetrics(vals, _censoredIn(c, cells), c.unit);
      // §∅ — the day's count is its MEASURED readings; a day of fewer than 6 is skipped as before.
      const { tbr1, tbr2, tar1, tar2 } = cm.tir;
      if (cm.n < 6 || tbr1 == null || tbr2 == null || tar1 == null || tar2 == null) {
        if (refused) refused.push({ day: k, n: cm.n, reason: cm.n < 6 ? 'under-6-readings' : 'no-tir' });
        continue;
      }
      /* GC-1 §∅ · THE SHARE OF THE DAY THE READINGS COVER, AND THE POPULATION IT COMES FROM
         (Residue `2026-12-02-glucodex-a-day-row-publishes-tir-from-thirty-minutes`). A day that
         holds 30 minutes of readings took a full row with `tir 100`, and the row stated `n` only.
         The owner rule says a reduced coverage annotates, so the row now carries the share.

         THE POPULATION IS THE FULL CALENDAR DAY, NEVER THE CELLS THE GRID HOLDS FOR THIS DAY.
         The grid spans the record, so a 30-minute day holds 6 cells, and `nMeasured / cellsHere`
         reads 100 % on exactly the day the figure exists for. The denominator is 1440 minutes at
         the MEASURED cadence. When the cadence is an assumption the share rests on it, so the
         share is `null` with a named reason — the same rule the record-level quantities follow. */
      const cellsFullDay = c.cadence == null ? null : Math.round(1440 / c.cadence);
      const coveragePct = cellsFullDay == null ? null : round((100 * nMeasured) / cellsFullDay, 1);
      out.push({
        day: k,
        startMs: c.gT[cells[0]],
        n: cm.n,
        gmiDays: recordGmiDays,
        nMeasured,
        cellsInDay: cells.length,
        coverageOf: cellsFullDay,
        coveragePct,
        ...(coveragePct == null ? { coverageReason: 'cadence-unmeasured' } : {}),
        nBelow: cm.nBelow,
        nAbove: cm.nAbove,
        mean: cm.mean,
        cv: cm.cv,
        tir: cm.tir.tir,
        gmi: cm.gmi,
        tbr: +(tbr1 + tbr2).toFixed(1),
        tar: +(tar1 + tar2).toFixed(1)
      });
    }
    return out.sort((a, b) => a.startMs - b.startMs);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  TIER GATING
  // ════════════════════════════════════════════════════════════════════════
  function tierOf(activeDays, pctActive) {
    // §∅ — an unmeasured span has no tier. `null < 1` is true, so the old first line graded it 'Partial day'.
    if (activeDays == null || !Number.isFinite(activeDays))
      return { tier: 'unknown', label: 'Unknown span', msg: 'The active duration was not measured, so no length tier applies — read each metric with its own n' };
    if (activeDays < 1)
      return { tier: 'partial', label: 'Partial day', msg: '< 24 h · mean glucose · SD · CV · basic TIR valid — GMI is a short-record estimate (read gmiDays); MODD & AGP bands need more days' };
    if (activeDays < 14)
      return {
        tier: 'multi-day',
        label: Math.round(activeDays) + '-day',
        msg: Math.round(activeDays) + ' days · full TIR/TAR/TBR · MAGE · CONGA · GVP · dawn valid — AGP percentile bands firm up at ≥14 d'
      };
    return { tier: 'agp', label: 'AGP-standard', msg: '≥14 days · AGP percentile envelope, MODD & robust GMI all valid (international consensus standard)' };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  GANGLIOR EVENTS
  // ════════════════════════════════════════════════════════════════════════
  function buildEvents(r) {
    const ev = [];
    const conf = +(0.55 + 0.4 * Math.min(1, r.pctActive / 100)).toFixed(2);
    // dawn surges (per day, if flagged)
    if (r.dawn.present) {
      for (const d of r.dawn.days) {
        if (d.delta >= 20) ev.push({ t: hhmm(d.atMs), tMs: d.atMs, impulse: 'dawn_surge', node: 'GlucoDex', conf, meta: { riseMgdl: d.delta, nadir: d.nadir } });
      }
    }
    // nocturnal hypos (high priority)
    for (const h of r.nocturnalHypo || [])
      ev.push({
        t: hhmm(h.startMs),
        tMs: h.startMs,
        impulse: 'nocturnal_hypo',
        node: 'GlucoDex',
        conf: +Math.min(0.97, conf + 0.1).toFixed(2),
        meta: h.belowRange ? { minMgdl: null, durMin: h.durMin, belowSensorRange: true } : { minMgdl: h.min, durMin: h.durMin }
      });
    // excursions
    for (const e of r.excursions || [])
      ev.push({
        t: hhmm(e.startMs),
        tMs: e.startMs,
        impulse: 'glucose_excursion',
        node: 'GlucoDex',
        conf,
        meta: Object.assign({ riseMgdl: e.rise, rateMgMin: e.rateMgMin, peak: e.peak, meal: e.meal || 'unannotated' }, e.peakAboveRange ? { peakAboveRange: true } : {})
      });
    // sort by absolute floating ms (Clock Contract §6); falls back to clock string
    ev.sort((a, b) => (a.tMs != null && b.tMs != null ? a.tMs - b.tMs : a.t < b.t ? -1 : 1));
    return ev;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  CLAMP / SATURATION DETECTION
  //  Some CGM exports clip readings to a fixed display band — notably Abbott
  //  Lingo, which exports only 55–200 mg/dL. Clipped values pile up as a hard
  //  spike at the bound, and everything beyond it is simply ABSENT from the file,
  //  so TBR / severe-low / TAR / LBGI / HBGI computed from such a file UNDER-count.
  //  We can't recover the lost readings, but we DETECT the clip and flag the
  //  affected metrics honestly. Full-range exports (Libre/Dexcom ~40–400) don't trip.
  //  Operates on the RAW exported readings (pre warm-up/gap/bias handling).
  // ════════════════════════════════════════════════════════════════════════
  function detectClampSaturation(vals) {
    /* ∅ UNJUDGED IS NOT CLEAN. `detected:false` is the answer for a record that WAS examined and
       holds no pile-up. Under 20 readings, or with every reading at one value, there is no distribution to
       test. The answer is then null with a reason, and the export publishes that, never `false`. */
    const unjudged = (reason, nRead) => ({ detected: null, reason, n: nRead, floor: null, ceiling: null, vendor: null, blindMetrics: [], note: null });
    const n = vals ? vals.length : 0;
    let lo = Infinity,
      hi = -Infinity,
      nRead = 0;
    for (let i = 0; i < n; i++) {
      const v = vals[i];
      if (!Number.isFinite(v)) continue;
      nRead++;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (nRead < 20) return unjudged('too-few-readings', nRead);
    if (hi <= lo) return unjudged('no-spread', nRead);
    /* A genuine distribution tail THINS toward its extreme; a hardware/software clip PILES UP at the bound.
     Compare LIKE FOR LIKE: the count AT the exact bound vs the MEAN PER-BIN count of the bins just inside
     it. The old test compared a ±1 (≈2-wide) bound window against a 5-wide inner slab — the slab was
     therefore almost always the thicker of the two, so `at >= 1.5*inner` could essentially never fire on
     real data. The real committed Abbott Lingo export — a hard rail at 54 mg/dL, with 46 readings AT the
     floor against 15 and 14 in the bins beside it, and zero readings below — went undetected and shipped
     37 unflagged `nocturnal_hypo` events at conf 0.97 (DEEP-AUDIT-2026-07-11 §6).
     vals are mg/dL integers, so a 1 mg/dL bin is the natural resolution.

     CLIP_RATIO: a genuine density near an extremum piles up only MILDLY — a glucose curve lingers at its
     nadir (an arcsine/turning-point effect), so some excess at the exact minimum is PHYSIOLOGICAL and must
     not be called a clip; flagging a real nadir as an artifact would HIDE true hypoglycemia, which is worse
     than the bug this fixes. A clip instead pins ALL the sub-bound mass onto one bin, which is a step
     change.

     ⚠️ A PILE-UP ALONE IS NOT ENOUGH, and an earlier cut of this fix got that wrong. A glucose curve
     lingers at its turning point, so its minimum genuinely accumulates mass (an arcsine effect) — and a
     SLOW sinusoid concentrates far harder than a busy one: measured, a two-component trace piles up 1.7×
     but the plain daily sinusoid of the committed synthetic input piles up 4.0× at a floor of 89 mg/dL
     that is NOT a rail at all. A bare ratio test therefore flags a healthy trough as a clip — which would
     SUPPRESS REAL HYPOGLYCEMIA, the exact harm this detector exists to prevent.
     So a clip is claimed only with CORROBORATION — the pile-up must sit either
       (a) in a KNOWN vendor clamp band (Abbott Lingo: floor 55, ceiling 200 mg/dL), or
       (b) at a ratio no smooth physiology produces (≥ HARD_RAIL_RATIO — a true rail pins every
           sub-bound reading onto one bin and measures 10×–180×).
     Measured anchors: real unclipped nocturnal hypo 1.7× · synthetic sinusoid trough 4.0× (floor 89, NOT
     a rail) · the real Lingo rail 3.2× (floor 54, IN band) · a hard synthetic rail 184×.
     The cost of this conservatism is that an UNKNOWN vendor's soft rail may go undetected. That is the
     right trade: a missed clip under-reports a hypo, whereas a fabricated clip HIDES one. */
    const INNER_BINS = 2;
    const CLIP_RATIO = 2.5; // a pile-up worth investigating
    const HARD_RAIL_RATIO = 10; // a pile-up no smooth density produces — a rail on its own evidence
    // Known vendor clamp band: Lingo exports only 55–200 mg/dL (≈54 if the file round-trips via mmol/L).
    const nearLingoFloor = lo >= 53 && lo <= 57,
      nearLingoCeil = hi >= 195 && hi <= 205;
    function spikeAt(bound, dir, inVendorBand) {
      // dir +1 = floor (inside is above) · −1 = ceiling
      let at = 0;
      const innerBin = new Array(INNER_BINS).fill(0);
      for (let i = 0; i < n; i++) {
        const v = vals[i];
        if (!isFinite(v)) continue;
        const d = (v - bound) * dir; // 0 at the bound, positive just inside it
        if (Math.abs(d) < 0.5) {
          at++;
          continue;
        }
        const b = Math.round(d) - 1; // d≈1 → bin 0 · d≈2 → bin 1
        if (b >= 0 && b < INNER_BINS) innerBin[b]++;
      }
      const innerMean = innerBin.reduce((s, x) => s + x, 0) / INNER_BINS;
      const ratio = at / Math.max(1, innerMean);
      const pct = +((at / n) * 100).toFixed(2);
      const pileUp = at >= 3 && pct >= 0.3 && ratio >= CLIP_RATIO;
      const saturated = pileUp && (inVendorBand || ratio >= HARD_RAIL_RATIO);
      return { value: Math.round(bound), count: at, pct, saturated, innerMean: +innerMean.toFixed(1), ratio: +ratio.toFixed(2) };
    }
    const floor = spikeAt(lo, +1, nearLingoFloor),
      ceiling = spikeAt(hi, -1, nearLingoCeil);
    let vendor = null;
    if (floor.saturated && ceiling.saturated && nearLingoFloor && nearLingoCeil) vendor = 'lingo';
    else if ((floor.saturated && nearLingoFloor) || (ceiling.saturated && nearLingoCeil)) vendor = 'lingo-like';
    const blindMetrics = /** @type {string[]} */ ([]).concat(floor.saturated ? ['tbr1', 'tbr2', 'lbgi', 'min', 'nocturnalHypo'] : []).concat(ceiling.saturated ? ['tar1', 'tar2', 'hbgi', 'max'] : []);
    const detected = floor.saturated || ceiling.saturated;
    let note = null;
    if (detected) {
      const lows = floor.saturated,
        highs = ceiling.saturated;
      note =
        'Readings are clipped' +
        (lows ? ' at a ' + floor.value + ' mg/dL floor' : '') +
        (lows && highs ? ' and' : '') +
        (highs ? ' at a ' + ceiling.value + ' mg/dL ceiling' : '') +
        (vendor === 'lingo' ? ' (Abbott Lingo exports only 55–200 mg/dL)' : '') +
        '. Values beyond the clip are absent from the file, so ' +
        (lows ? 'time-below-range & severe-low' : '') +
        (lows && highs ? ' and ' : '') +
        (highs ? 'time-above-range & severe-high' : '') +
        ' metrics under-count.';
    }
    return { detected, floor, ceiling, vendor, blindMetrics, note };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ANALYZE — orchestrate
  // ════════════════════════════════════════════════════════════════════════
  /* ── ∅ AN ABSENT CGM READING IS NOT A GLUCOSE VALUE ─────────────────────────────────────────
     Every caller of `analyze` handed its frame to the cleaner with no finiteness filter, so a
     `null`, a `NaN` or an `undefined` member arrived as a number: the cleaner's cadence and gap
     arithmetic turned it into a finite 0 and `coreMetrics` — which does reject a null (`nAbsent`)
     — never saw one. Measured 2026-11-17 with `tools/null-fuzz.mjs --target glucodex`: a series of
     288 absent readings published mean 0, sd 0, cv 0, GMI 3.3 % and eA1c 1.6 %, the best possible
     control computed over nothing, in 11 failing groups over 130 assertions. A partly absent series
     pulled every metric toward the fabricated zeros, so one wear disagreed with its own
     absence-free twin.
     The drop lives HERE, at the one choke point, not on `compute`'s two pre-parsed roads: `analyze`
     is published on `GLUDSP` and the app calls it directly, so a boundary fix one layer up would
     have left the fabrication reachable.
     A member is dropped WITH ITS PARTNER: a reading whose clock is absent cannot be placed on the
     axis, and a stamp whose reading is absent names no glucose. The count rides OUT OF BAND on
     `recording.nAbsentIn`, because §∅ says a DISCONTINUITY refuses and reduced COVERAGE annotates —
     each surviving reading is still a measured one, and the gap it leaves is already described by
     `coverage.segments`. `analyze` refuses below six analyzable readings, so an all-absent frame
     now throws where it used to publish a fabricated zero.
     `parseCSV` never carried the defect: it drops a non-numeric glucose cell and a stamp it cannot
     place, and counts both in `rowsDropped`. A CSV-fed `nAbsentIn` of 0 says this function found every
     member finite — never that the file held no absence.
     A5 (2026-12-03) adds the second arm: a FINITE non-positive reading leaves here too, because a
     concentration of 0 mg/dL names no glucose. `_gNumCell` accepts a `0` cell as a number, so the
     parser kept it with `rowsDropped.value` 0 and the panel computed over it. It rides its own count,
     `nNonPositiveIn`, and never `nAbsentIn`: the file did carry a cell there. */
  function _gdDropAbsent(frame) {
    const tIn = frame && Array.isArray(frame.tMs) ? frame.tMs : null;
    const vIn = frame && Array.isArray(frame.vMgdl) ? frame.vMgdl : null;
    // Not a parallel-array frame: this function examined nothing, so the count is null, never 0.
    if (!tIn || !vIn) return { frame: frame, nAbsentIn: null, nNonPositiveIn: null, nonPositiveDays: [] };
    const T = [],
      V = [];
    // Two arrays of different length have lost the pairing for the excess members. Those are absent
    // readings too, not a short record — count them rather than truncating in silence.
    let nAbsentIn = Math.abs(tIn.length - vIn.length);
    let nNonPositiveIn = 0;
    /* The days that held a non-positive cell, in file order. A day of such cells only never reaches
       `perDay`, so its refusal needs this list. */
    const npDays = new Set();
    const n = Math.min(tIn.length, vIn.length);
    for (let i = 0; i < n; i++) {
      const t = tIn[i],
        v = vIn[i];
      if (typeof t !== 'number' || !isFinite(t) || typeof v !== 'number' || !isFinite(v)) {
        nAbsentIn++;
        continue;
      }
      // A5 — a finite 0 or a negative concentration leaves here, under its own count
      if (!_gIsReading(v)) {
        nNonPositiveIn++;
        npDays.add(dayKey(t));
        continue;
      }
      T.push(t);
      V.push(v);
    }
    if (nAbsentIn === 0 && nNonPositiveIn === 0) return { frame: frame, nAbsentIn: 0, nNonPositiveIn: 0, nonPositiveDays: [] };
    return { frame: { ...frame, tMs: T, vMgdl: V }, nAbsentIn: nAbsentIn, nNonPositiveIn: nNonPositiveIn, nonPositiveDays: Array.from(npDays) };
  }

  function analyze(parsed, progress, opts) {
    opts = opts || {};
    const meals = opts.mealMarkers || null;
    /* ── ∅ AN ABSENT CALIBRATION IS NOT AN OFFSET OF 0 ────────────────────────────────────────
       `+opts.biasOffset || 0` collapsed three different states onto the same number: no calibration
       requested, a non-numeric offset, and a lab-derived offset that really is 0 mg/dL. The result
       returns this field at :1654, so a consumer read 0 and could not tell which it held. A finite
       number stays, 0 among them; everything else is null. The shift below still skips 0, which is
       right for both the measured zero and the absence, because neither moves the series. */
    const _bo = opts.biasOffset == null || opts.biasOffset === '' ? null : +opts.biasOffset;
    const biasOffset = _bo != null && isFinite(_bo) ? _bo : null;
    // §∅ — drop the absent members BEFORE the cleaner can arithmetise them into zeros (_gdDropAbsent
    // above). `frame` is the same object when nothing was absent, so a clean record is untouched.
    const _ab = _gdDropAbsent(parsed);
    const frame = _ab.frame;
    /* B3 — a caller that knows the device declares its warm-up length here; the frame's own value
       (an adapter's) stands when the caller passes none. */
    const _ow = opts.warmupMin == null || opts.warmupMin === '' ? null : +opts.warmupMin;
    const c = clean(_ow != null && isFinite(_ow) && _ow > 0 ? Object.assign({}, frame, { warmupMin: _ow }) : frame, progress);
    const gV0 = c.second.map((x) => c.gV[x.i]);
    // sensor-bias calibration: shift the whole series by a lab-A1c-derived offset (mg/dL)
    if (biasOffset) {
      for (let i = 0; i < c.N; i++) c.gV[i] = Math.max(20, c.gV[i] + biasOffset);
    }
    // sensor sessions + optional per-session level / de-drift corrections (v1.2)
    const sessions = detectSessions(c);
    const sessionCorr = applySessionCorrections(c, sessions, opts.levelSessions, opts.deDrift);
    // if corrections changed the series, recompute session stats for honest reporting
    const sessionsOut = sessionCorr.leveled || sessionCorr.deDrifted ? detectSessions(c) : sessions;
    progress && progress(45, 'Computing glycemic metrics…');
    const ana = analyzableIndex(c);
    if (ana.vals.length < 6) throw new Error('Too few analyzable readings after cleaning (warm-up/gaps removed).');
    // clip/saturation flag — read off the RAW exported readings (Lingo 55–200, etc.)
    // RAW means pre-CLEANING (warm-up, gaps, compression), not pre-absence: an absent reading is not
    // at the clip rail, and `Math.min` over a null reads 0, which is a floor no sensor reported.
    const clampSat = detectClampSaturation(frame.vMgdl);
    // the second pass of a repeated hour takes the same correction as the cell it shares
    const secondV = c.second.map((x, q) => {
      const d = c.gV[x.i] - gV0[q];
      return Math.max(20, x.v + (Number.isFinite(d) ? d : biasOffset || 0)); // absence-ok: no lab calibration is a shift of nothing, and the result states the null offset
    });
    const core = coreMetrics(ana.vals.concat(secondV), _censoredIn(c, null), c.unit);
    /* GD-2 · a bridged short-gap cell (`FLAG.GAP`) is interpolated, and `_ana` admits it, so it sits inside
       `n`, the mean, the GMI and the TIR share. The record states how many of its `n` cells the sensor read
       and how many the bridge drew. Reduced coverage annotates: no figure changes, and a consumer reads the
       split beside `n` (Residue `2026-12-02-glucodex-a-bridged-cell-counts-as-a-measured-reading`). */
    let nBridged = 0;
    for (const i of ana.idx) if (c.gF[i] === c.FLAG.GAP) nBridged++;
    const nMeasured = core.n - nBridged;
    progress && progress(60, 'Variability suite…');
    const vari = variability(c, ana, core);
    const daypart = daypartVariability(c, core.cv);
    progress && progress(72, 'Pattern detection…');
    const dawn = dawnPhenomenon(c);
    const noctNights = nocturnalNightsCovered(c);
    // ∅ API sweep F094 — an unmeasured cadence covers no night that we can count, so it names itself.
    const noctReason = c.cadence == null ? 'cadence-unmeasured' : noctNights != null && noctNights.length === 0 ? 'no-night-covered' : null;
    const noct = noctReason ? null : nocturnalHypo(c);
    // MET-4 — the risk index, the whole-record episodes and the area beyond 70 / 180 mg/dL
    const griR = glycemiaRisk(core);
    const episodes = /** @type {Record<string, any>} */ ({});
    for (const k of Object.keys(EPISODE_DEFS)) episodes[k] = glucoseEpisodes(c, EPISODE_DEFS[k]);
    const aucR = glucoseAuc(c);
    const _met4Why = /** @type {Record<string, string>} */ ({});
    if (griR.reason) for (const k of ['gri', 'griHypo', 'griHyper']) _met4Why[k] = griR.reason;
    for (const k of Object.keys(episodes)) if (episodes[k].reason) _met4Why[k] = episodes[k].reason;
    if (aucR.reason) for (const k of ['aucBelow70', 'aucAbove180']) _met4Why[k] = aucR.reason;
    const exc = excursions(c, meals);
    const _ppgrWhy = {};
    const ppgr = postprandial(c, meals, _ppgrWhy);
    // optional nutrition correlation (Cronometer daily summary date-matched to per-day glycemia)
    let nutrition = null;
    if (opts.nutrition && opts.nutrition.daily && opts.nutrition.daily.length) {
      nutrition = correlateNutrition(opts.nutrition, perDay(c));
    }
    progress && progress(84, 'AGP aggregation…');
    const hourly = agp(c);
    const dailyRefusedDays = [];
    const daily = perDay(c, dailyRefusedDays);
    /* A day whose every value is zero or below holds no reading. When it stands at an end of the record
       the grid never covers it, so `perDay` cannot name it. It takes its refusal here, with n 0. */
    for (const k of _ab.nonPositiveDays) {
      if (daily.some((d) => d.day === k)) continue;
      const seen = dailyRefusedDays.find((d) => d.day === k);
      if (!seen) dailyRefusedDays.push({ day: k, n: 0, reason: 'no-positive-readings' });
      else if (seen.n === 0 && seen.reason === 'under-6-readings') seen.reason = 'no-positive-readings';
    }
    const dailyRefused = { count: dailyRefusedDays.length, days: dailyRefusedDays };
    // §∅ — a rate we never measured yields no day count either; NaN would read as a number downstream.
    const activeDays = c.activeMin == null ? null : c.activeMin / 1440;
    const t = tierOf(activeDays, c.pctActive);

    const r = {
      source: frame.source || 'file',
      unit: c.unit,
      t0Ms: c.t0Ms,
      cadence: c.cadence,
      /* §∅ requires a null to arrive WITH its reason, so both ride out of `analyze` and not only
         out of `clean` — a consumer that sees `cadence: null` and no reason cannot tell an
         unmeasurable rate from a field this version does not populate. */
      cadenceAssumed: c.cadenceAssumed,
      cadenceReason: c.cadenceReason,
      durSec: c.spanSec,
      durMin: c.spanMin,
      // §∅ — null, not 0 and not NaN: the day count is `activeMin / 1440` and that minute total is
      // itself null when the cadence was never measured. `+null.toFixed()` is a THROW, which is how
      // the typechecker found this line before the runtime did.
      durDays: activeDays == null ? null : +activeDays.toFixed(2),
      /* GD-1 D2 · the days of wear behind `gmi`. Reduced coverage annotates (owner ruling 2026-09-17): the
         number stays, and a consumer reads the span beside it. Consensus ties a robust GMI to 14 d. */
      gmiDays: activeDays == null ? null : +activeDays.toFixed(2),
      spanMin: c.spanMin,
      activeMin: c.activeMin,
      gapMin: c.gapMin,
      warmupMin: c.warmupMin,
      compMin: c.compMin,
      compDayCandidates: c.compDayCandidates,
      nGaps: c.nGaps,
      pctActive: c.pctActive,
      nReadings: c.nRaw,
      /* §∅ — how many input members this function dropped because the reading or its stamp was
         absent. 0 means it looked and found every member finite; `null` means it could not look,
         which is a frame that is not two parallel arrays. See `_gdDropAbsent` for why a CSV-fed 0
         does not describe the file. */
      nAbsentIn: _ab.nAbsentIn,
      /* §∅ A5 — the finite non-positive readings this function dropped. 0 means it looked and found
         every reading positive; `null` means it could not look. Separate from `nAbsentIn`, because a
         0 cell is a cell the file held. */
      nNonPositiveIn: _ab.nNonPositiveIn,
      // null when the frame came from a producer that does not count rows (only `parseCSV` does)
      rowsDropped: frame.rowsDropped || null,
      /* GZ-1 F2 · the clock seams and the shared stamps `parseCSV` recorded. `null` when the frame
         came from a producer that does not look; `[]` and a 0 count say the parser looked. */
      clockSeams: Array.isArray(frame.clockSeams) ? frame.clockSeams : null,
      duplicateStamps: frame.duplicateStamps || null,
      // null when no hour repeats; else the readings that share a cell with the other pass
      repeatedHour:
        c.second.length || c.secondOut
          ? {
              readings: c.second.length,
              leftOut: c.secondOut,
              note: 'leftOut = readings on a cell that is a warm-up or a compression low. The compression detector reads one pass of the hour, so a compression low that is only in the other pass still counts.',
              countedIn: 'mean, SD, CV, GMI, percentiles and time in range',
              leftOutOf: 'variability, risk indices, events, day parts and the 24-h profile'
            }
          : null,
      slowStepMin: c.slowStepMin,
      dayOrderAssumed: frame.dayOrderAssumed || null,
      outOfRange:
        c.belowCells == null || c.aboveCells == null
          ? null
          : {
              below: c.belowCells,
              above: c.aboveCells,
              belowMin: c.cadence == null ? null : Math.round(c.belowCells * c.cadence),
              aboveMin: c.cadence == null ? null : Math.round(c.aboveCells * c.cadence),
              // B1 — of those, the censored rows that owned no cell and ride beside one as a span
              offGrid: { below: c.offGridBelow, above: c.offGridAbove }
            },
      /* A2 (GX-1) — the censored cells a warm-up suppression overwrote. `outOfRange` counts the
         flags the grid CARRIES, and dropping a suppressed hour out of the time-below share is the
         behaviour the panel wants; the file's own `Low` census then lived nowhere, and a reader
         asking "did the sensor report out-of-range readings" got a 0 over a file that held six.
         The two facts are two fields. `null` under the same condition as `outOfRange`. */
      warmedOver:
        c.warmedOverBelow == null || c.warmedOverAbove == null
          ? null
          : {
              below: c.warmedOverBelow,
              above: c.warmedOverAbove,
              belowMin: c.cadence == null ? null : Math.round(c.warmedOverBelow * c.cadence),
              aboveMin: c.cadence == null ? null : Math.round(c.warmedOverAbove * c.cadence)
            },
      // how many wears the warm-up pass fired on; 0 means it looked at every wear and suppressed none
      warmupWears: c.warmupWears,
      // GLU-L3 · opening blocks that read like a warm-up at a start no row declared; counted, not removed
      warmupSuspect: c.warmupSuspect,
      // B3 — the warm-up block the pass tested, and whether a producer declared it or the default ran
      warmupWindow: c.warmupWindow,
      clampSat,
      // SIGNAL-QUALITY-TABLE-2026-11-14 §7 — read by `glucoSignalQuality` alone, so no light export carries it.
      sqCensus: gdSqCensus(frame, c.cadence, clampSat),
      tier: t.tier,
      tierLabel: t.label,
      tierMsg: t.msg,
      // A record whose active duration is unknown is not "long" and is not "short" — it is unknown.
      // `null >= 1` is FALSE, which would have published a confident "not long" for an unmeasured span.
      longRec: activeDays == null ? null : activeDays >= 1,
      // series (cleaned, mg/dL) for render
      // §5.1 — `truncated` rides along: this subset is hand-picked, so a field added to the grid is
      // invisible to every consumer until it is named here. That is precisely how the truncation
      // stayed silent — the information existed nowhere, and the export shape never asked for it.
      series: { gT: c.gT, gV: c.gV, gF: c.gF, N: c.N, cadence: c.cadence, FLAG: c.FLAG, truncated: c.truncated || null },
      // metrics
      ...core,
      nBridged,
      nMeasured,
      ...vari,
      /* MET-1 §∅ — the postprandial refusal joins the one reason channel `variability` opened, so
         both export roads read every absence from one object. The spread above is unconditional and
         always writes `absentReasons`, so this reads a present map. */
      absentReasons: Object.assign({}, vari.absentReasons, _ppgrWhy.reason ? { postprandial: _ppgrWhy.reason } : null, _met4Why),
      daypart,
      mealMarkers: meals || [],
      postprandial: ppgr,
      biasOffset,
      nutrition,
      sessions: sessionsOut,
      sessionCorr,
      nSessions: sessionsOut.length,
      // ∅ API sweep F092 — no cadence, no session length, so no boundary test ran and the record is one session.
      sessionsReason: c.cadence == null ? 'cadence-unmeasured' : null,
      dawn,
      nocturnalHypo: noct,
      nocturnalHypoReason: noctReason,
      gri: griR.gri,
      griHypo: griR.griHypo,
      griHyper: griR.griHyper,
      episodes,
      episodeEndRule: { hypo: '15 min at >=70 mg/dL (Danne 2017)', hyper: '15 min at or under the level threshold (mirror of the hypo rule; no published end rule)' },
      auc: aucR,
      nocturnalNightsCovered: noctNights == null ? null : noctNights.length,
      nocturnalNightDates: noctNights,
      excursions: exc,
      hourly,
      daily,
      dailyRefused,
      TIR_CUT
    };
    /** @type {any} */ (r).events = buildEvents(r);
    progress && progress(96, 'Done');
    return r;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SYNTHETIC CGM GENERATOR — realistic demoable days
  // ════════════════════════════════════════════════════════════════════════
  function genSynthetic(opts) {
    opts = opts || {};
    const days = opts.days || 14;
    const profile = opts.profile || 'healthy'; // 'healthy' | 'predm'
    const cadenceMin = opts.cadence || 5;
    const t0 = Date.now() - days * 86400000;
    // align start to local-civil midnight, stored as floating wall-clock ms (CLOCK-UNIFY)
    const d0 = new Date(t0);
    const start = Date.UTC(d0.getFullYear(), d0.getMonth(), d0.getDate());
    const stepMs = cadenceMin * 60000;
    const N = Math.round((days * 1440) / cadenceMin);
    const tMs = new Array(N),
      vMgdl = new Array(N);

    const base = profile === 'predm' ? 112 : 92;
    const dawnAmp = profile === 'predm' ? 32 : 16;
    const mealPeak = profile === 'predm' ? { b: 78, l: 70, d: 88 } : { b: 42, l: 38, d: 50 };
    const mealDecay = profile === 'predm' ? 150 : 95; // min back toward base
    const noiseSd = 5;

    // meal times (h) with small per-day jitter
    function gaussian() {
      let u = 0,
        v = 0;
      while (u === 0) u = Math.random();
      while (v === 0) v = Math.random();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }

    // pre-roll gap schedule: drop a sensor gap on ~1/3 of days, plus one warm-up at very start
    const gapDays = new Set();
    for (let dd = 0; dd < days; dd++) {
      if (Math.random() < 0.3) gapDays.add(dd);
    }

    for (let i = 0; i < N; i++) {
      const t = start + i * stepMs;
      tMs[i] = t;
      const dt = new Date(t);
      const dayIdx = Math.floor((t - start) / 86400000);
      const h = dt.getUTCHours() + dt.getUTCMinutes() / 60;
      let g = base;

      // overnight gentle dip (00:00–04:00)
      g -= 6 * Math.exp(-Math.pow((h - 2.5) / 2.2, 2));
      // dawn phenomenon rise 3:00 → 7:00
      g += (dawnAmp / (1 + Math.exp(-(h - 4.5) * 1.6))) * Math.exp(-Math.pow(Math.max(0, h - 7) / 2, 2));

      // meals: breakfast ~7.8, lunch ~12.8, dinner ~19.3 (+ jitter via day seed)
      const meals = [
        { t: 7.8 + 0.4 * Math.sin(dayIdx * 1.7), amp: mealPeak.b },
        { t: 12.8 + 0.4 * Math.sin(dayIdx * 2.3), amp: mealPeak.l },
        { t: 19.3 + 0.5 * Math.sin(dayIdx * 1.1), amp: mealPeak.d }
      ];
      for (const m of meals) {
        if (h >= m.t) {
          const dm = (h - m.t) * 60; // minutes since meal
          // rapid rise (peak ~45min) then exp decay
          const rise = Math.exp(-Math.pow((dm - 45) / 30, 2));
          const decay = Math.exp(-dm / mealDecay);
          g += m.amp * Math.max(rise, decay * 0.9);
        }
      }
      // post-lunch dip / exercise occasionally
      if (profile === 'healthy' && h > 16.5 && h < 17.5 && Math.random() < 0.02) g -= 12;

      // noise + sensor wobble
      g += gaussian() * noiseSd;
      g = Math.max(45, Math.min(profile === 'predm' ? 260 : 210, g));

      // compression low: rare nocturnal dip
      if (h > 1 && h < 4 && Math.random() < 0.0008) g = Math.max(42, g - 55);

      vMgdl[i] = +g.toFixed(0);
    }

    // carve gaps: remove a 40–110 min stretch on gap days (sensor off / out of range)
    const removed = new Set();
    for (const dd of gapDays) {
      const gapStartH = 2 + Math.random() * 18;
      const gapLen = 40 + Math.random() * 70;
      const s = Math.round((dd * 1440 + gapStartH * 60) / cadenceMin);
      const e = Math.round((dd * 1440 + gapStartH * 60 + gapLen) / cadenceMin);
      for (let i = s; i < e && i < N; i++) removed.add(i);
    }
    // warm-up garbage at very start (first 55 min reads low/erratic)
    const warm = Math.round(55 / cadenceMin);
    for (let i = 0; i < warm; i++) vMgdl[i] = Math.max(40, 50 - i * 1.5 + gaussian() * 6 + i * 0.4);

    const fT = [],
      fV = [];
    for (let i = 0; i < N; i++) {
      if (removed.has(i)) continue;
      fT.push(tMs[i]);
      fV.push(vMgdl[i]);
    }

    return { tMs: fT, vMgdl: fV, unit: 'mg/dL', t0Ms: fT[0], source: 'synthetic' };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  NUTRITION LOG (Cronometer) — optional second input
  //  Two shapes accepted:
  //   · DAILY SUMMARY (one row/day; Date + nutrient totals): DATE-matched to
  //     GlucoDex per-day metrics → carbs-vs-glycemia correlation.
  //   · TIMESTAMPED SERVINGS (rows with a time): times → meal markers (carb g →
  //     light/medium/heavy) for excursion tagging.
  // ════════════════════════════════════════════════════════════════════════
  /* GLU-L5 · two-sided p of r = 0 over n independent pairs: Student t with n - 2 degrees of freedom, by the
     finite series that holds for a whole number of them, so no table and no approximation. */
  function pearsonP(r, n) {
    if (r == null || !(n >= 3)) return null;
    const df = n - 2;
    if (Math.abs(r) >= 1) return 0;
    const cos2 = 1 - r * r, // cos² of atan(t / √df)
      sin = Math.abs(r);
    let term = 1,
      sum = 0;
    if (df % 2 === 0) {
      for (let k = 0; k < df / 2; k++) {
        if (k) term *= (cos2 * (2 * k - 1)) / (2 * k);
        sum += term;
      }
      return Math.max(0, 1 - sin * sum);
    }
    for (let k = 0; k < (df - 1) / 2; k++) {
      if (k) term *= (cos2 * 2 * k) / (2 * k + 1);
      sum += term;
    }
    return Math.max(0, 1 - (2 / Math.PI) * (Math.asin(sin) + sin * Math.sqrt(cos2) * sum));
  }
  /* A strength word needs an r that chance gives in at most 5 % of records of this length. Of 3-day records
     with no relation in them, 59 % read "strong". Under 7 days a true r of 0.7 passes in fewer than half of
     the records, so the answer there is "too few days", which is not "no relation". */
  const CORR_MIN_DAYS = 7;
  function corrStrength(r, n, p) {
    if (r == null) return { word: null, reason: 'no-correlation' };
    if (n < CORR_MIN_DAYS) return { word: null, reason: 'too-few-days' };
    if (p == null || p > 0.05) return { word: null, reason: 'not-distinguishable-from-none' };
    const a = Math.abs(r);
    return { word: a < 0.4 ? 'weak' : a < 0.6 ? 'moderate' : 'strong', reason: null };
  }
  function pearson(xs, ys, meta) {
    if (meta) {
      meta.n = Math.min(xs.length, ys.length);
      meta.p = null;
    }
    const n = Math.min(xs.length, ys.length);
    if (n < 3) return null;
    let sx = 0,
      sy = 0;
    for (let i = 0; i < n; i++) {
      sx += xs[i];
      sy += ys[i];
    }
    const mx = sx / n,
      my = sy / n;
    let num = 0,
      dx = 0,
      dy = 0;
    for (let i = 0; i < n; i++) {
      const a = xs[i] - mx,
        b = ys[i] - my;
      num += a * b;
      dx += a * a;
      dy += b * b;
    }
    if (dx === 0 || dy === 0) return null;
    const rr = num / Math.sqrt(dx * dy);
    if (meta) meta.p = pearsonP(rr, n);
    return +rr.toFixed(2);
  }
  /* §∅ ABSENCE IS NULL — an unmeasured meal has no carbohydrate band. The old form read
     `g == null ? 'medium'`, so a meal with NO gram figure took the same grade as a measured 30-74 g
     meal, and no consumer could tell the two apart (residue
     `2026-11-28-glucodex-carb-category-grades-an-absent-gram-count-as-medium`). The grade of an
     absent, non-numeric or non-finite gram count is `null`, and the caller publishes `carbsAvg`
     beside the grade, so a reader always has the number the grade was read from.

     THE ABSENT ARM IS LATENT TODAY, and that is a property of the one caller rather than of this
     function: the serving push admits a serving only while `carbVal != null && carbVal >= 8`, so
     every bucket average reaching here is a finite number of at least 8. The guard sits here because
     the grade is this function's answer and not the caller's, and the function is published as
     `GLUDSP._carbCategory` so the §∅ group can reach the arm the real path cannot. */
  function carbCategory(g) {
    if (typeof g !== 'number' || !isFinite(g)) return null;
    return g < 30 ? 'light' : g < 75 ? 'medium' : 'heavy';
  }
  function dayKeyStr(ms) {
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + (d.getUTCMonth() + 1) + '-' + d.getUTCDate();
  }

  /* A clock time of the food log with AM or PM, as 24-hour text: 12 AM is 00, 12 PM is 12. An hour outside
     1 to 12 stays as written, and the shared clock then refuses the row. This form is for the food log only. */
  function _nutTime(raw) {
    const m = /^\s*(\d{1,2}):(\d{2})(:\d{2})?\s*([ap])\.?\s?m\.?\s*$/i.exec(raw);
    if (!m || +m[1] < 1 || +m[1] > 12) return raw;
    const h = (+m[1] % 12) + (m[4].toLowerCase() === 'p' ? 12 : 0);
    return String(h).padStart(2, '0') + ':' + m[2] + (m[3] || '');
  }
  /* The status line of a food log. `ok` is false when the file gave no row, or no day and no meal: the page then shows an error
     and no tick, and it keeps the log that it had. */
  function nutritionStatus(nut) {
    const d = nut.rowsDropped || {};
    const lost = [];
    if (d.dayOrder) lost.push(d.dayOrder + ' row(s) refused: the file proves both day orders');
    if (d.stamp) lost.push(d.stamp + ' row(s) refused: the date or the time could not be read');
    if (nut.servingsNoTime) lost.push(nut.servingsNoTime + (nut.servingsNoTime === 1 ? ' serving with no time is no meal marker' : ' servings with no time are no meal markers'));
    if (!nut.rowsRead) return { ok: false, text: ['No row of the nutrition log was read'].concat(lost).join(' · ') };
    // rows with a date and nothing to use: no day for the correlation and no meal for the markers
    if (!nut.nDays && !(nut.mealMarkers && nut.mealMarkers.length)) {
      return {
        ok: false,
        text: ['Nothing to use in the nutrition log: ' + nut.rowsRead + ' row(s) had a date, but no daily total and no meal of 8 g of carbohydrate or more'].concat(lost).join(' · ')
      };
    }
    const what = nut.shape === 'servings' ? 'servings → ' + nut.mealMarkers.length + ' meal markers' : 'daily summary';
    const assumed = nut.dayOrderAssumed ? ['dates assumed ' + nut.dayOrderAssumed.order + ': the file does not prove the order'] : [];
    // servings give meal markers with no "Total" row; then there is no day to count, and a 0 would read as an empty log
    const head = nut.nDays ? nut.nDays + '-day ' + what : 'no daily total · ' + what;
    return { ok: true, text: ['✅ ' + head].concat(lost, assumed).join(' · ') };
  }
  function parseNutrition(text) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length);
    if (lines.length < 2) throw new Error('Nutrition file has too few rows.');
    const delim = detectDelimiter(lines[0]);
    const splitRow = (line) => {
      const out = [];
      let cur = '',
        q = false;
      for (const ch of line) {
        if (ch === '"') {
          q = !q;
        } else if (ch === delim && !q) {
          out.push(cur);
          cur = '';
        } else cur += ch;
      }
      out.push(cur);
      return out.map((s) => s.trim().replace(/^"|"$/g, ''));
    };
    const header = splitRow(lines[0]).map((h) => h.toLowerCase());
    const find = (...names) => {
      for (const nm of names) {
        const i = header.findIndex((h) => h.includes(nm));
        if (i >= 0) return i;
      }
      return -1;
    };
    const ci = {
      date: find('date', 'day'),
      time: find('time'),
      group: find('group'),
      energy: find('energy', 'kcal', 'calorie'),
      netCarbs: header.findIndex((h) => h.includes('net carb')),
      carbs: header.findIndex((h) => h.startsWith('carbs') || h.includes('carbohydrate') || (h.includes('carb') && !h.includes('net'))),
      sugars: header.findIndex((h) => h.includes('sugar') && !h.includes('added')),
      added: header.findIndex((h) => h.includes('added sugar')),
      fiber: find('fiber', 'fibre'),
      protein: find('protein'),
      fat: header.findIndex((h) => h === 'fat (g)' || h.startsWith('fat ('))
    };
    if (ci.date < 0) throw new Error('No Date column — is this a Cronometer export?');
    const num = (cells, i) => {
      if (i < 0 || i >= cells.length) return null;
      const v = parseFloat((cells[i] || '').replace(/[, ]/g, ''));
      return isFinite(v) ? v : null;
    };
    const hasTime =
      ci.time >= 0 &&
      lines.slice(1, 12).some((l) => {
        const c = splitRow(l);
        return c[ci.time] && /\d{1,2}:\d{2}/.test(c[ci.time]);
      });

    /* DEEP-AUDIT-II §5.5 — resolve the DAY/MONTH order ONCE for the whole file, exactly as the CGM
       path does (`_ckResolveDMY(tsStamps, false)` → `tsOpts`). Nutrition was the one parser here that
       skipped the file-level proof: it called the bare per-row `parseTimestamp`, hardcoded to
       `preferDMY:false` with no lock, so a European export (13/07/2026) resolved PER ROW — rows with
       day ≤ 12 silently became MDY, rows with day > 12 became DMY, and a single file mixed both
       orders. Meals then landed on the wrong day, which is what the CGM correlation reads against.
       Clock Contract §3: prove the order once, lock it for the file, never switch mid-file. */
    const nutStamps = [];
    for (let r = 1; r < lines.length; r++) {
      const c = splitRow(lines[r]);
      if (c.length < 2 || !c[ci.date]) continue;
      nutStamps.push(hasTime && c[ci.time] ? c[ci.date] + ' ' + _nutTime(c[ci.time]) : c[ci.date]);
    }
    const nutOrder = _ckResolveDMY(nutStamps, false);
    /* GQ-1 F1 · the same gap as the CGM path: the flag was computed and dropped, so a file that proved
       both orders resolved each row alone. Its slash dates now refuse, and `rowsDropped.dayOrder` counts them. */
    const nutContradictory = nutOrder.contradictory === true;
    const nutOpts = { preferDMY: nutOrder.dmy, dmyLocked: nutOrder.locked, dmyContradictory: nutContradictory };
    let nutDayOrderDropped = 0,
      nutStampDropped = 0,
      nNoTime = 0,
      nutRowsRead = 0;

    const days = new Map();
    const servings = [];
    for (let r = 1; r < lines.length; r++) {
      const cells = splitRow(lines[r]);
      if (cells.length < 2) continue;
      const dateRaw = cells[ci.date];
      if (!dateRaw) continue;
      const grp = (ci.group >= 0 ? cells[ci.group] || '' : '').toLowerCase();
      const carbVal = num(cells, ci.netCarbs) != null ? num(cells, ci.netCarbs) : num(cells, ci.carbs);
      /* §5.5 — file-locked order (not the per-row parseTimestamp default), and a date-only cell is a
         DAY anchored at midnight UTC rather than an unparseable instant that silently drops the row. */
      const _hasT = hasTime && cells[ci.time];
      const stamp = _hasT ? dateRaw + ' ' + _nutTime(cells[ci.time]) : dateRaw;
      const _p = _hasT ? _ckParse(stamp, nutOpts) : null;
      const ms = _hasT ? (_p ? _p.tMs : NaN) : _ckDateOnly(dateRaw, nutOpts);
      if (!isFinite(ms)) {
        if (nutContradictory && _ckIsSlashOrder(stamp)) nutDayOrderDropped++;
        else nutStampDropped++;
        continue;
      }
      nutRowsRead++;
      // daily summary rows are usually Group=Total; skip per-food rows from totals aggregation
      const rec = {
        energy: num(cells, ci.energy),
        netCarbs: num(cells, ci.netCarbs),
        carbs: num(cells, ci.carbs),
        sugars: num(cells, ci.sugars),
        added: num(cells, ci.added),
        fiber: num(cells, ci.fiber),
        protein: num(cells, ci.protein),
        fat: num(cells, ci.fat)
      };
      const key = dayKeyStr(ms);
      const isTotal = grp.includes('total'); // the sum of the day: it feeds the daily totals and is no meal
      // `hasTime` is a fact of the file and `_hasT` of the row: a serving with no time is counted, and never placed at 00:00
      const isServing = hasTime && !isTotal && carbVal != null && carbVal > 0;
      if (isServing && !_hasT) nNoTime++;
      if (isServing && _hasT) {
        const d = new Date(ms);
        servings.push({ ms, minOfDay: d.getUTCHours() * 60 + d.getUTCMinutes(), carbs: carbVal, label: cells[ci.group] || 'Meal' });
      }
      if (!hasTime || isTotal || ci.group < 0) {
        // aggregate to the day (sum nutrients)
        /* ABSENCE F2 — the accumulator starts NULL, not 0, so a MEASURED 0 g total stays distinguishable
           from a day with no cell for that column. Starting at 0 made the two one state, and the map
           below then could not tell them apart: it OR-ed every field with null, so 0 g added sugar read
           as "not recorded" and the day left the correlation (§∅). */
        if (!days.has(key)) days.set(key, { key, ms, energy: null, netCarbs: null, carbs: null, sugars: null, added: null, fiber: null, protein: null, fat: null, _n: 0 });
        const D = days.get(key);
        for (const k of ['energy', 'netCarbs', 'carbs', 'sugars', 'added', 'fiber', 'protein', 'fat']) if (rec[k] != null) D[k] = D[k] == null ? rec[k] : D[k] + rec[k];
        D._n++;
      }
    }

    /* GLU-L6 · meal markers from the log. The old form kept a time-of-day bin and dropped the dates, so a cake
       eaten once was scored on every day, a dinner of three foods was graded by one food, and a dinner at 18:50
       or 19:10 became two meals. Now: servings within MEAL_JOIN_MIN of the first one are ONE meal event, with
       their carbohydrate summed; the 8 g floor reads the meal, not the food. A meal STARTS at a serving of 8 g
       or more: a coffee with 1 g at 12:00 took the pasta of 12:44 and stamped it 44 min early. A smaller
       serving adds its grams to the meal that holds it, or to one that starts up to 45 min after it. Small
       servings with no such meal join each other from the first one, so 4 g and 5 g are 9 g. Events then group into markers by
       time of day, on a gap and a width limit, never on a fixed bin. `events` holds each event's own stamp.
       `carbsAvg` is per meal, `carbsTotal` over all of them, and `occurrences` names the divisor. */
    const MEAL_JOIN_MIN = 45,
      MEAL_FLOOR_G = 8,
      DAY_MIN = 1440;
    let mealMarkers = null,
      nServings = 0;
    if (hasTime && servings.length) {
      servings.sort((x, y) => x.ms - y.ms);
      const joined = [];
      const joinMs = MEAL_JOIN_MIN * 60000;
      const joinTo = (list, sv) => {
        const ev = list[list.length - 1];
        if (ev && sv.ms - ev.ms <= joinMs) {
          ev.carbs += sv.carbs;
          ev.n++;
        } else list.push({ ms: sv.ms, at: sv.minOfDay, carbs: sv.carbs, n: 1, label: sv.label });
      };
      for (const sv of servings) if (sv.carbs >= MEAL_FLOOR_G) joinTo(joined, sv);
      const small = [];
      let k = 0;
      for (const sv of servings) {
        if (sv.carbs >= MEAL_FLOOR_G) continue;
        while (k < joined.length && joined[k].ms + joinMs < sv.ms) k++;
        const ev = joined[k]; // the first meal that has not ended; its window holds `sv`, or it starts later
        if (ev && ev.ms - sv.ms <= joinMs) {
          ev.carbs += sv.carbs;
          ev.n++;
        } else joinTo(small, sv);
      }
      joined.push(...small);
      const events = joined.filter((ev) => ev.carbs >= MEAL_FLOOR_G).sort((x, y) => x.at - y.at || x.ms - y.ms);
      for (const ev of events) nServings += ev.n;
      // the day is a circle: open it at its widest empty stretch, so a snack near midnight stays one marker
      let open = 0,
        widest = -1;
      for (let i = 0; i < events.length; i++) {
        const before = i ? events[i].at - events[i - 1].at : events[0].at + DAY_MIN - events[events.length - 1].at;
        if (before > widest) {
          widest = before;
          open = i;
        }
      }
      const groups = [];
      for (let i = 0; i < events.length; i++) {
        const ev = events[(open + i) % events.length];
        const at = ev.at + (open + i >= events.length ? DAY_MIN : 0);
        const g = groups[groups.length - 1];
        if (g && at - g.last <= MEAL_JOIN_MIN && at - g.first <= 2 * MEAL_JOIN_MIN) {
          g.last = at;
          g.sum += at;
          g.list.push(ev);
        } else groups.push({ first: at, last: at, sum: at, list: [ev] });
      }
      const markers = groups.map((g) => {
        const n = g.list.length;
        const carbs = g.list.reduce((t, ev) => t + ev.carbs, 0);
        const names = new Map();
        for (const ev of g.list) names.set(ev.label, (names.get(ev.label) || 0) + 1); // absence-ok: a tally of food names starts at a legal zero
        const label = [...names.entries()].sort((x, y) => y[1] - x[1])[0][0];
        const carbsAvg = Math.round(carbs / n);
        return {
          minOfDay: Math.round(g.sum / n) % DAY_MIN,
          category: carbCategory(carbsAvg),
          label,
          carbsAvg,
          carbsTotal: Math.round(carbs),
          occurrences: n,
          events: g.list.map((ev) => ev.ms).sort((x, y) => x - y)
        };
      });
      if (markers.length) mealMarkers = markers.sort((x, y) => x.minOfDay - y.minOfDay);
    }

    const daily = [...days.values()]
      .filter((d) => d._n > 0)
      .sort((a, b) => a.ms - b.ms)
      .map((d) => ({
        key: d.key,
        ms: d.ms,
        energy: d.energy == null ? null : Math.round(d.energy),
        netCarbs: d.netCarbs == null ? null : Math.round(d.netCarbs),
        carbs: d.carbs == null ? null : Math.round(d.carbs),
        sugars: d.sugars == null ? null : Math.round(d.sugars),
        added: d.added == null ? null : Math.round(d.added),
        fiber: d.fiber == null ? null : Math.round(d.fiber),
        protein: d.protein == null ? null : Math.round(d.protein),
        fat: d.fat == null ? null : Math.round(d.fat)
      }));

    return {
      shape: hasTime && mealMarkers && mealMarkers.length ? 'servings' : 'daily',
      hasTime,
      daily,
      mealMarkers,
      nDays: daily.length,
      nServings,
      servingsNoTime: nNoTime,
      rowsRead: nutRowsRead,
      // GQ-1 F1 · `dayOrder` = refused because the file proved both day orders (the reason is null when it did
      // not); `stamp` = refused because the date or the time could not be read.
      rowsDropped: { dayOrder: nutDayOrderDropped, stamp: nutStampDropped },
      dayOrderReason: nutContradictory ? DAY_ORDER_CONTRADICTORY : null,
      dayOrderAssumed: _ckAssumedOrder(nutOrder)
    };
  }

  // correlate a Cronometer daily summary against GlucoDex per-day metrics by shared date
  function correlateNutrition(nut, daily) {
    // index glycemia days by calendar key
    const gmap = new Map();
    for (const d of daily) {
      const k = dayKeyStr(d.startMs);
      gmap.set(k, d);
    }
    const matched = [];
    for (const nd of nut.daily) {
      const g = gmap.get(nd.key);
      if (g)
        matched.push({
          date: nd.key,
          ms: nd.ms,
          netCarbs: nd.netCarbs,
          carbs: nd.carbs,
          sugars: nd.sugars,
          added: nd.added,
          fiber: nd.fiber,
          energy: nd.energy,
          protein: nd.protein,
          mean: g.mean,
          tir: g.tir,
          cv: g.cv,
          tar: g.tar,
          gmi: g.gmi
        });
    }
    if (matched.length < 3) return { matchedDays: matched.length, note: 'Fewer than 3 shared days between the CGM and nutrition logs — need more overlap for a correlation.', overlap: matched.length };
    const col = (k) => matched.map((m) => m[k]);
    const carbsKey = matched.some((m) => m.netCarbs != null) ? 'netCarbs' : 'carbs';
    const carbs = col(carbsKey).map((v) => (v == null ? NaN : v));
    const stats = [];
    const pair = (a, b) => {
      const xs = [],
        ys = [];
      for (let i = 0; i < matched.length; i++) {
        if (isFinite(a[i]) && b[i] != null) {
          xs.push(a[i]);
          ys.push(b[i]);
        }
      }
      const meta = { n: 0, p: null };
      const rv = pearson(xs, ys, meta);
      stats.push(Object.assign({ n: meta.n, p: meta.p }, corrStrength(rv, meta.n, meta.p)));
      return rv;
    };
    const corr = {
      carbsVsMean: pair(carbs, col('mean')),
      carbsVsTIR: pair(carbs, col('tir')),
      carbsVsCV: pair(carbs, col('cv')),
      carbsVsTAR: pair(carbs, col('tar')),
      sugarsVsMean: pair(
        col('sugars').map((v) => (v == null ? NaN : v)),
        col('mean')
      ),
      fiberVsTIR: pair(
        col('fiber').map((v) => (v == null ? NaN : v)),
        col('tir')
      )
    };
    // one row for each pair: its own day count (a pair drops the days where its nutrient is absent), p and word
    const corrStats = /** @type {Record<string, any>} */ ({});
    Object.keys(corr).forEach((k, i) => (corrStats[k] = stats[i]));
    return { matchedDays: matched.length, carbsKey, matched, corr, corrStats, overlap: matched.length };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PHASE-9 SIGNAL-ADAPTER — namespaced node surface (GlucoDex.compute)
  //  Shared node-export builder: ONE event source (analyze→buildEvents→r.events)
  //  feeds BOTH the app's exportGanglior() and the headless compute(). DOM-free
  //  and self-contained — kernel/provenance arrive via opts (typeof-guarded by the
  //  caller), never reached off window here (CONTRIBUTING.md §6 / brief §1B).
  // ════════════════════════════════════════════════════════════════════════
  /* §F1.1 — the per-cell trace, SINGLE-SOURCED. `glucoBuildNodeExport` (the canonical compute() /
     "Export Ganglior" path) omitted `timeseries` entirely, so `integrator-dsp.js:1871 hasCells` was
     always false: the Integrator stamped the SAME whole-wear glucose CV on every overlapping night,
     `pearson` over that constant series returned null, and the `directional` fallback published a
     number computed from the ECG slope alone under a note claiming "Single overlapping night" (§3.6).
     `glucodex-app.js` already built this block — so the fix is to give both callers ONE builder rather
     than a second copy, which is the sibling-divergence class this audit exists to fix. */
  function glucoCells(series) {
    if (!series || !series.N) return [];
    var W = series.FLAG ? series.FLAG.WARMUP : 1;
    var out = [];
    for (var i = 0; i < series.N; i++) {
      if (series.gF[i] === W) continue; // warm-up garbage; keep OK/GAP/COMPRESSION/GAP_LONG
      // a Low/High cell has no value: NaN is its in-memory form and null its exported one (§∅)
      out.push({ tMs: series.gT[i], v: isFinite(series.gV[i]) ? Math.round(series.gV[i]) : null, f: series.gF[i] });
    }
    return out;
  }

  /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────────
     One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
     carries the field list and the null discipline). A CGM export carries the sensor's own stamp
     and no host stamp column, so there is no second clock here to measure a rate against.
     Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
     nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
     load-order bug and the export-parity group reds on it rather than letting it pass.
     Both export roads call this one function, so neither can drift from the other. */
  function glucoTimingBlock() {
    return typeof DexExport !== 'undefined' && DexExport && DexExport.timingBlock ? DexExport.timingBlock({}) : null;
  }

  /* THE SUMMARY-EXPORT PAYLOAD — the ⬇ JSON button's whole document, now a headless function.
     It built itself inline in `glucodex-app.js exportJSON`, so no committed fixture pinned it and
     no node runner reached it. Row
     `2026-11-24-four-nodes-summary-export-payload-has-no-known-answer` names that gap.
     The app realm owns three values a headless caller cannot read — the kernel stamp, the
     provenance stamp and the wall-clock generation time. The caller hands those in through
     `opts`, and a fixture run pins every other field.
     Publish a helper on the namespace, never only in lexical scope: the `glucoCells` comment at
     the export literal below records what one unpublished helper already cost this node. */
  /* MET-4 — ONE PROJECTION, BOTH EXPORT ROADS. The flat keys ARE the registry ids, so a consumer
     reads the grade of the field it holds; the detail carries each episode and the coverage the
     area stood on. A null statistic names its reason in `absentReasons`. */
  function _met4Export(r) {
    const ep = r.episodes || {};
    const n = (k) => (ep[k] && ep[k].n != null ? ep[k].n : null);
    const a = r.auc || {};
    return {
      gri: r.gri == null ? null : r.gri,
      griHypo: r.griHypo == null ? null : r.griHypo,
      griHyper: r.griHyper == null ? null : r.griHyper,
      hypoEpisodes: n('hypoEpisodes'),
      hypo2Episodes: n('hypo2Episodes'),
      hyperEpisodes: n('hyperEpisodes'),
      hyper2Episodes: n('hyper2Episodes'),
      aucBelow70: a.aucBelow70 == null ? null : a.aucBelow70,
      aucAbove180: a.aucAbove180 == null ? null : a.aucAbove180,
      episodeDetail: r.episodes || null,
      episodeEndRule: r.episodeEndRule || null,
      aucCoverage: r.auc
        ? {
            measuredHours: a.measuredHours,
            censoredBelow: a.censoredBelow,
            censoredAbove: a.censoredAbove,
            belowIsFloor: a.belowIsFloor == null ? null : a.belowIsFloor,
            aboveIsFloor: a.aboveIsFloor == null ? null : a.aboveIsFloor,
            unit: 'mg/dL·h per 24 h of measured time'
          }
        : null
    };
  }

  function glucoBuildSummaryExport(r, opts) {
    opts = opts || {};
    const p = r.profile || {},
      f = r.fusion;
    const out = {
      /* The caller may hand the DexKernel OBJECT itself ({K, VERSION, HASH}) or an already-lowercased
         pair. `glucoBuildNodeExport` normalises both, and a reader of the bus reads the lowercase
         keys, so this road normalises the same way rather than publishing whichever shape arrived. */
      kernel: opts.kernel
        ? { version: (opts.kernel.version != null ? opts.kernel.version : opts.kernel.VERSION) || null, hash: (opts.kernel.hash != null ? opts.kernel.hash : opts.kernel.HASH) || null }
        : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'GlucoDex',
        nodeVersion: '1.0',
        generated: opts.generated || new Date().toISOString(),
        provenance: opts.provenance || null, // R1: build + input fingerprints, stamped by the app realm
        doc: 'Single-signal CGM analyzer export. All metrics computed in-browser from the CGM file only (nothing leaves the device). null = not computed at this recording length/quality. `timeseries` per-hour/day aggregates are the cross-node currency; `fusion` carries BOTH the ECGDex-correlation results and the producer-side values GlucoDex feeds back to the bus.',
        units: { glucose: 'mg/dL', gmi: '%', a1c: '%', cv: '%', tir: '%', mage: 'mg/dL', conga: 'mg/dL', modd: 'mg/dL', gvp: '%', time: 'min', age: 'yr', slope: 'ln-units/h', conf: '0..1' }
      },
      recording: {
        source: r.source,
        unit: 'mg/dL (normalised internally)',
        sourceUnit: r.unit,
        cadenceMin: r.cadence,
        startEpochMs: r.t0Ms,
        durationDaysActive: r.durDays,
        spanMin: r.spanMin,
        activeMin: r.activeMin,
        tier: r.tier,
        tierNote: r.tierMsg,
        readings: r.nReadings,
        longRecording: r.longRec,
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────
           One shape on every node-export. `glucoBuildNodeExport` emits the same call, so the two
           roads out of this node cannot drift on the block's shape. */
        timing: glucoTimingBlock()
      },
      quality: {
        sensorActivePct: r.pctActive,
        gaps: r.nGaps,
        gapMin: r.gapMin,
        warmupMinSuppressed: r.warmupMin,
        compressionLowMin: r.compMin,
        /* GX-1 · daytime runs with the compression signature: annotated, and still inside every figure.
           null = this result came from a producer that never ran the daytime pass. */
        compressionDayCandidates: r.compDayCandidates || null,
        // the same two facts `glucoBuildNodeExport` carries on `recording`; null = the producer never looked
        outOfRange: r.outOfRange || null,
        warmedOver: r.warmedOver || null,
        warmupWears: r.warmupWears,
        warmupSuspect: r.warmupSuspect || null,
        warmupWindow: r.warmupWindow || null,
        // §∅ A5 — readings of 0 or less, dropped at the absence gate. null = the producer never looked.
        nNonPositiveIn: r.nNonPositiveIn != null ? r.nNonPositiveIn : null,
        rowsDropped: r.rowsDropped || null,
        // GZ-1 F2 · null = the producer never looked; [] = the parser found no change of stated offset
        clockSeams: r.clockSeams || null,
        duplicateStamps: r.duplicateStamps || null,
        ...(r.repeatedHour ? { repeatedHour: r.repeatedHour } : {}),
        ...(r.slowStepMin ? { slowStepMin: r.slowStepMin } : {}),
        // present only when `parseCSV` assumed the day order (`_ckAssumedOrder`). Absent = none assumed, or the producer never looked.
        ...(r.dayOrderAssumed ? { dayOrderAssumed: r.dayOrderAssumed } : {}),
        outOfRangeNote:
          'Low / High cells, where the sensor reported a glucose outside its measuring range. They count as active time and as time below 54 / above 250 mg/dL, and they carry no value: min is null under a Low and max is null under a High, and mean, SD, CV and GMI are over the numeric readings alone. LBGI, HBGI, ADRR and the dawn rise are floors when a Low or a High sits in their window. A cell inside a suppressed warm-up hour is counted in warmedOver instead of here: it is out of the time-below share on purpose, and the file still held it. A Low or High row that owns no grid cell (a numeric reading sits on it) rides beside its nearest cell as one censored cell of time and is named in outOfRange.offGrid.',
        dataQualityConfidence: r.dataQualityConf,
        dataQualityLabel: r.dqLabel,
        sensorSessions: (r.sessions || []).map((s) => ({
          idx: s.idx,
          startEpochMs: s.startMs,
          days: s.days,
          median: s.median,
          mean: s.mean,
          driftMgdlPerDay: s.driftPerDay,
          boundarySource: s.boundarySource == null ? null : s.boundarySource
        })),
        sessionCount: r.nSessions,
        ...(r.sessionsReason ? { sessionCountReason: r.sessionsReason } : {}),
        sessionCorrections: {
          leveled: r.sessionCorr && r.sessionCorr.leveled,
          deDrifted: r.sessionCorr && r.sessionCorr.deDrifted,
          offsetsMgdl: r.sessionCorr ? r.sessionCorr.offsets : [],
          // a null offset is a wear with no median; the reason ships only beside one
          ...(r.sessionCorr && r.sessionCorr.offsetsReason ? { offsetsReason: r.sessionCorr.offsetsReason } : {}),
          globalMedian: r.sessionCorr ? r.sessionCorr.globalMedian : null,
          note: 'leveling aligns each wear median to the global median (between-sensor step removal); de-drift removes the within-wear linear trend (experimental). Both reference-free, off unless enabled.'
        },
        note: 'sensorActivePct = cells that are neither a gap nor a suppressed warm-up ÷ timeline. It is NOT the analysable share: a compression low and a censored Low/High cell count as active time here, while the analysis mask drops them (G5). Warm-up suppressed per wear; gaps interpolated+greyed; compression lows (sustained nocturnal dip with bracketing recovery — positional artifact) flagged & held out of TBR/LBGI/hypo so they do not inflate them. AGP needs ≥70%. dataQualityConfidence scales the stability-score interpretation.',
        compressionDetector:
          'sustained low ≥25 min and ≤150 min, with a nadir under min(80, 0.78 × the record median) and both 2-h shoulder medians over a RELATIVE floor, max(72, 0.86 × that median); the nadir must sit 30 mg/dL under the shoulder before it and 26 mg/dL under the one after it, and a run that leaves the sensor range has no nadir and is never judged. The bounds follow the baseline of the record itself, so a low-set-point record does not escape the test and a high-set-point one does not over-trigger it. The pass reads every hour. A run that starts in 23:00-08:00 is flagged and held out of the figures (compressionLowMin). A run that starts outside those hours is listed in compressionDayCandidates and stays inside every figure, because a rejected real low is the worse error.',
        agpValid: r.pctActive >= 70
      },
      glycemic: {
        mean: r.mean,
        gmi: r.gmi,
        gmiDays: r.gmiDays == null ? null : r.gmiDays,
        /* §∅ — the count behind the mean and the GMI (Tern batch 116 B2). Without it a consumer
           that reads `gmi` alone cannot tell ten readings over 50 min from a 14-day wear.
           `nTir` is the TIR denominator: the analysable readings plus the censored Low/High rows. */
        n: r.n == null ? null : r.n,
        nMeasured: r.nMeasured == null ? null : r.nMeasured,
        nBridged: r.nBridged == null ? null : r.nBridged,
        nTir: r.nTir == null ? null : r.nTir,
        estA1c: r.ea1c,
        sd: r.sd,
        cv: r.cv,
        median: r.median,
        p10: r.p10,
        p25: r.p25,
        p75: r.p75,
        p90: r.p90,
        // §∅ — the percentiles a censored Low/High end refused (null when none), so a null p10 names its cause.
        pctRefused: r.pctRefused || null,
        min: r.min,
        max: r.max,
        timeInRanges: { tbr2_under54: r.tir.tbr2, tbr1_54to69: r.tir.tbr1, tir_70to180: r.tir.tir, tar1_181to250: r.tir.tar1, tar2_over250: r.tir.tar2 },
        timeInTightRange_70to140: r.titr,
        formulas: { gmi: '3.31 + 0.02392·meanMgdl', estA1c: '(meanMgdl + 46.7) / 28.7', cv: 'SD/mean·100' },
        thresholds: {
          veryLow: 54,
          low: 70,
          high: 180,
          veryHigh: 250,
          cvStablePct: 36,
          tirGoalPct: 70,
          tbrGoalPct: r.hypoGoal,
          tbrGoalInForcePct: r.hypoGoalInForce,
          note: 'mg/dL · consensus 2019. tbrGoalPct is the goal of the STATED therapy — null when no therapy was entered; tbrGoalInForcePct is the threshold the badges graded against (1% for a stated non-insulin therapy, 4% on insulin, and the stricter 1% when no therapy was stated).'
        },
        labels: { gmi: 'GMI is a lab-A1c PROXY, NOT your A1c. estA1c (ADAG) and GMI use different formulas and will differ.' }
      },
      variability: {
        mage: r.mage,
        conga1h: r.conga1,
        conga2h: r.conga2,
        conga4h: r.conga4,
        modd: r.modd,
        moddPairs: r.moddPairs == null ? null : r.moddPairs,
        gvp: r.gvp,
        jIndex: r.jIndex,
        lbgi: r.lbgi,
        hbgi: r.hbgi,
        mag: r.magRate,
        grade: r.grade ? { score: r.grade.score, hypoPct: r.grade.hypoPct, euPct: r.grade.euPct, hyperPct: r.grade.hyperPct } : null,
        /* MET-1 §∅ — A NULL CARRIES ITS OWN REASON. Keyed by the statistic that refused, with the
           condition that fired. A statistic with a value writes no key, so a reader never reads a
           reason beside a number. `glucoBuildNodeExport` publishes the same object. */
        absentReasons: r.absentReasons || null,
        ..._met4Export(r),
        adrr: r.adrr,
        // §∅ — the days the ADRR mean averaged, of the calendar days the record holds.
        adrrDays: r.adrrDays == null ? null : r.adrrDays,
        adrrDaysOf: r.adrrDaysOf == null ? null : r.adrrDaysOf,
        byDaypart: r.daypart
          ? {
              totalCV: r.daypart.total,
              overnightCV: r.daypart.overnight.cv,
              morningCV: r.daypart.morning.cv,
              afternoonCV: r.daypart.afternoon.cv,
              eveningCV: r.daypart.evening.cv,
              // GQ-1 (report 240 F2) · the analysed cells each CV and mean was taken over.
              n: { overnight: r.daypart.overnight.n, morning: r.daypart.morning.n, afternoon: r.daypart.afternoon.n, evening: r.daypart.evening.n },
              windows: r.daypart.windows,
              note: 'CV localised to time-of-day — where the swings live'
            }
          : null,
        formulas: {
          jIndex: '0.001·(mean+SD)²',
          lbgi: 'mean(10·f² for f<0), f=1.509·(ln(BG)^1.084 − 5.381)',
          hbgi: 'mean(10·f² for f>0)',
          gvp: '(traceLength/flatLength − 1)·100',
          // the sum means nothing without the step ΔBG was taken over (iglu takes 60 min, this takes the path step)
          mag: 'Σ|ΔBG| / hours' + (r.pathCadenceMin == null ? '' : ' · ' + r.pathCadenceMin + '-min steps'),
          grade: 'mean of 425·(log10(log10(BG_mmol))+0.16)², capped 50',
          adrr: 'mean over days of (LRmax+HRmax) in Kovatchev risk space'
        },
        note: 'MODD/ADRR null if <2 days. All on the full cleaned series — decimation is render-only.'
      },
      patterns: {
        dawnPhenomenon: {
          present: r.dawn.present,
          medianRiseMgdl: r.dawn.medianDelta ?? null,
          nDays: r.dawn.nDays ?? 0,
          perDay: r.dawn.days || [],
          flagThresholdMgdl: 20,
          note: 'nadir(03–06h)→pre-breakfast(06–08h)'
        },
        nocturnalHypos: r.nocturnalHypo,
        nocturnalHypoReason: r.nocturnalHypoReason == null ? null : r.nocturnalHypoReason,
        nocturnalNightsCovered: r.nocturnalNightsCovered == null ? null : r.nocturnalNightsCovered,
        excursions: r.excursions,
        mealMarkers:
          r.mealMarkers && r.mealMarkers.length
            ? r.mealMarkers.map((m) => ({ timeOfDay: ('0' + Math.floor(m.minOfDay / 60)).slice(-2) + ':' + ('0' + (m.minOfDay % 60)).slice(-2), category: m.category, label: m.label }))
            : null,
        postprandial: r.postprandial
          ? r.postprandial.map((m) => ({
              label: m.label,
              category: m.category,
              nDays: m.nDays,
              baselineMgdl: m.baseline,
              peakDeltaMgdl: m.peakDelta,
              timeToPeakMin: m.timeToPeakMin,
              peakReason: m.peakReason == null ? null : m.peakReason,
              peakOf: m.peakOf == null ? null : m.peakOf,
              peakAboveRange: m.peakAbove == null ? null : m.peakAbove,
              returnedOf: m.returnedOf == null ? null : m.returnedOf,
              delta2hMgdl: m.delta2h,
              returnedToBaselinePct: m.returnedPct
            }))
          : null,
        ppgrNote: 'per meal marker: 30-min pre-meal baseline, peak rise, time-to-peak, +2 h delta, % of days returned to baseline within 3 h',
        note:
          r.mealMarkers && r.mealMarkers.length
            ? 'Excursions tagged against user meal markers (−20→+75 min window); annotated=true carries the meal label/category.'
            : 'No meal markers set — excursions are slope-detected & labelled unannotated.'
      },
      // DEEP-AUDIT §19 — age/sex/diabetesStatus/therapy could never be null: the population default
      // (45 y · M · 'none' · 'none') shipped as though the user had stated it. Only what was actually
      // entered survives into `profile`; the priors COMPUTE used move to `assumedDefaults`, labelled.
      personalization: {
        profile: (function () {
          var o = p._origins || null;
          var ent = function (f, v) {
            return o && (o[f] === 'you' || o[f] === 'detected') ? v : null;
          };
          return {
            age: ent('age', p.age),
            sex: ent('sex', p.sex),
            diabetesStatus: ent('diabetes', p.diab),
            therapy: ent('dxTherapy', p.therapy),
            /* PFN-1 (Shrike 347 A3) · THE TARGET BAND IS NOT ALWAYS A STATEMENT BY THIS USER. It
               sat here raw, inside an object whose note says "null = default/auto", so the
               consensus 70-180 default read as a band the user chose. Each bound carries its own
               origin (`glucoseTargetLo` / `glucoseTargetHi`), so each bound answers for itself and
               the unentered one appears under `assumedDefaults` below (CLAUDE.md §∅). */
            targetRangeMgdl: [ent('glucoseTargetLo', r.tgtLo), ent('glucoseTargetHi', r.tgtHi)],
            labA1cGroundTruth: p.a1c && p.a1c > 0 ? p.a1c : null,
            note: 'fields the user set in the profile panel; null = default/auto'
          };
        })(),
        assumedDefaults: (function () {
          var o = p._origins || null;
          var asm = function (f, v) {
            return o && (o[f] === 'you' || o[f] === 'detected') ? null : v;
          };
          return {
            age: asm('age', p.age),
            sex: asm('sex', p.sex),
            diabetesStatus: asm('diabetes', p.diab),
            therapy: asm('dxTherapy', p.therapy),
            targetRangeMgdl: [asm('glucoseTargetLo', r.tgtLo), asm('glucoseTargetHi', r.tgtHi)],
            source: 'population norm / code default — the value the analysis ran on',
            note: 'NOT a statement by this user. A null diabetesStatus here means they did tell us.'
          };
        })(),
        glycemicStabilityScore: r.stabilityScore,
        dataQualityConfidence: r.dataQualityConf,
        stabilityScoreFormula:
          'clamp(0.55·TIR + 0.45·cvScore − min(28, hypoTBR·5)); cvScore=clamp(100−(CV−25)·3); hypoTBR excludes flagged compression artifacts. Read alongside dataQualityConfidence.',
        metabolicAge: null /* Metabolic Age REMOVED 2026-06-21 (external-review WP-A); key kept null for node-export back-compat. */,
        gmiVsLabA1c: r.gmiCheck ? { gmi: r.gmiCheck.gmi, labA1c: r.gmiCheck.lab, deltaPct: r.gmiCheck.delta, agree: r.gmiCheck.agree, note: 'compares the GMI with the user lab value' } : null,
        sensorBiasCalibration: r.calib
          ? {
              labImpliedEAG: r.calib.labEAG,
              sensorMean: r.calib.sensorMean,
              biasMgdl: r.calib.bias,
              applied: r.calib.applied,
              appliedOffsetMgdl: r.calib.appliedOffset,
              magnitude: r.calib.magnitude,
              formula: 'eAG = 28.7·labA1c − 46.7 (ADAG); bias = eAG − sensorMean; when applied, every reading is shifted by bias',
              note: 'optional. Corrects a systematically low/high sensor against lab ground truth. +bias ⇒ sensor reads low. Informational; all metrics here reflect the corrected trace when applied.'
            }
          : null
      },
      fusion: f
        ? {
            ecgInputs: {
              usedSlopeScalar: f.inputs.usedSlope && !f.slopeRecomputed,
              slopeRecomputedFromEpochs: f.slopeRecomputed,
              sigma_lnRMSSD_slope: f.slope,
              surgeEscalationPct: f.surgeEsc,
              cvhrIndex: f.cvhrIdx,
              nEpochsRegressed: f.inputs.nEpochs,
              // the points of the fit are windows of epochs; null when the slope came from the file or there is none
              nWindowsRegressed: f.slopeRecomputed ? f.slopeWindows : null
            },
            autonomicRiskVector: {
              score: f.autoRisk,
              slopeRisk: f.slopeRisk,
              surgeRisk: f.surgeRisk,
              weights: { slope: 0.6, surgeEscalation: 0.2 },
              note: 'slope weighted highest (Li & Kiyono 2026); others corroborate. Renormalised over available inputs.'
            },
            glycemicVariabilityScore: f.glyVar,
            morphology: f.morph
              ? {
                  qtcMs: f.morph.qtc,
                  qtcMethod: f.morph.qtcMethod,
                  qtcProlonged: f.morph.qtcProlonged,
                  qtcThresholds: {
                    borderline: f.morph.qtcBorderline,
                    prolonged: f.morph.qtcLong,
                    sexStated: !!(p && p._origins && (p._origins.sex === 'you' || p._origins.sex === 'detected')),
                    note: 'sex-specific consensus (450/460 borderline, 470/480 prolonged); an unstated sex uses the MALE bound — sexStated=false says so; single-lead median-beat estimate, directional'
                  },
                  prMs: f.morph.pr,
                  qrsDurMs: f.morph.qrsDur,
                  stLevelUv: f.morph.stLevel,
                  hypoQtcRisk: f.morph.hypoQtcRisk,
                  // null = assessed; otherwise the reason why the risk above is null
                  hypoQtcRiskReason: f.morph.hypoQtcReason == null ? null : f.morph.hypoQtcReason,
                  nocturnalHypos: f.morph.nNocturnalHypo,
                  nadirMgdl: f.morph.minNightGlucose,
                  /* §∅ F2 — `nocturnalHypos` above counts the ECG night only. The two lines below say what
                     the scoping dropped and what it scoped by, so a consumer never reads the count as
                     the whole record. A null is "not scoped", never "nothing dropped". */
                  nocturnalHyposOutsideEcgNight: f.morph.nHyposOutsideEcgNight,
                  nocturnalHyposUnstamped: f.morph.nHyposUnstamped,
                  hypoScope: f.morph.hypoScopeReason == null ? f.morph.hypoScopeBasis : f.morph.hypoScopeReason,
                  qtcGlucoseTrend: f.morph.qtcTrend ? { nEpochs: f.morph.qtcTrend.n, pearsonR: f.morph.qtcTrend.r, qtcRangeMs: f.morph.qtcTrend.qtcRange, note: f.morph.qtcTrend.note } : null,
                  tWaveAlternans: f.morph.twa
                    ? { uv: f.morph.twa.uv, controlUv: f.morph.twa.controlUv != null ? f.morph.twa.controlUv : null, abnormal: f.morph.twa.abnormal, note: f.morph.twa.note }
                    : null,
                  trendAvailable: !!f.morph.trendAvailable,
                  twaAvailable: !!f.morph.twaAvailable,
                  consumerNote: 'GlucoDex consumes morphology.qtcTrend[] / timeseries.epochs[].qtc / morphology.twa when ECGDex exports them; falls back to summary QTc otherwise.',
                  note: 'Consumes ECGDex 1.1 morphology.intervals. hypoQtcRisk=elevated when nocturnal hypoglycemia coincides with prolonged QTc (the dead-in-bed arrhythmic pattern). Directional, single-lead ≠ 12-lead.'
                }
              : null,
            concordance: f.concordance,
            /* §∅ F1 — `nightOverlap` is the intersection of the CGM window and the ECG span; it is
               `null`, with `alignmentReason`, when the ECG export declares no span to intersect. */
            nightOverlap: f.nightOverlap,
            overlapMin: f.overlapMs == null ? null : Math.round(f.overlapMs / 60000),
            /* the minutes of the ECG span that hold a measured glucose cell, and the same for its
               00:00–06:00 part; null = no span to count over */
            glucoseCoverage: f.glucoseCoverage
              ? {
                  measuredMin: f.glucoseCoverage.all.measuredMin,
                  ecgSpanMin: f.glucoseCoverage.all.spanMin,
                  nightMeasuredMin: f.glucoseCoverage.night.measuredMin,
                  nightSpanMin: f.glucoseCoverage.night.spanMin
                }
              : null,
            ecgSpan: { startEpochMs: f.ecgStartMs, endEpochMs: f.ecgEndMs, basis: f.ecgSpanBasis },
            alignment: f.alignNote,
            alignmentReason: f.alignReason,
            /* the spread over the measured glucose of the ECG night, and the minutes it rests on */
            nightCV: f.nightCV,
            nightCVReason: f.nightCVReason,
            nightCVMeasuredMin: f.nightCVMeasuredMin,
            producerSide: {
              nocturnalGlucoseRisk: f.nocturnalGlucoseRisk,
              glucoseAutonomicCorrelation: f.glucoseAutonomicCorrelation,
              glucoseAutonomicCorrelationReason: f.glucoseAutonomicCorrelationReason,
              note: 'GlucoDex states a risk and a concordance word for one ECG night. A correlation needs several nights, so that field is null and its reason stands beside it.'
            },
            refs: { dynamicHRVglucose: 'Li & Kiyono 2026 Sensors 26(4):1118 [CC BY 4.0]' }
          }
        : {
            available: false,
            note: 'No ECGDex export present at analysis time — single-node CGM run. Cross-signal autonomic⟷glycemic fusion (hypo-QTc) is computed by the Integrator when an overlapping ECGDex night is also loaded; this is not missing computation.'
          },
      timeseries: {
        doc: 'Per-hour AGP percentiles + per-day rollups + per-cell trace. cells[] makes this continuous node SLICEABLE: a consumer (the Integrator) recomputes glycemic metrics on any sub-window (e.g. a same-night ECG/Oxy overlap) without GlucoDex ever pre-segmenting into nights. One signal, one codex — windowing lives at the fusion layer.',
        cadenceMin: r.cadence,
        t0Ms: r.t0Ms,
        unit: 'mg/dL',
        // §F1.1 — ONE builder. This block and glucoBuildNodeExport's both emit the cell trace; they were
        // separate copies until the DSP gained `timeseries`, and two copies of a builder is the
        // sibling-divergence class the audit that added it exists to fix. Single-sourced in the DSP.
        cells: glucoCells(r.series),
        cellsNote:
          'ONE entry per cell in time order; WARMUP cells dropped. tMs = absolute floating wall-clock ms (NOT reconstructed from a string); v = mg/dL; f = clean flag (0 OK · 2 gap-interp SHORT · 3 compression-low · 4 gap-interp LONG · 5 Low, below the sensor range · 6 High, above it). A consumer computing glucose statistics MUST exclude 3 and 4: flag 4 is a long gap (sensor change / dropout) where the value is straight-line interpolation the sensor never saw, and counting it inflates TIR/CV and any coverage figure derived from the cell count. Flags 5 and 6 carry v null: the time is measured and the value is not. Native cadence — no downsampling.',
        agpHourly: r.hourly,
        perDay: r.daily,
        // §∅ — the days the per-day floor refused, with their count and reason; the window above omits them.
        perDayRefused: r.dailyRefused || null
      },
      nutrition: r.nutrition
        ? {
            matchedDays: r.nutrition.matchedDays,
            carbsField: r.nutrition.carbsKey,
            correlations: r.nutrition.corr || null,
            perDay: r.nutrition.matched
              ? r.nutrition.matched.map((m) => ({ date: m.date, netCarbs: m.netCarbs, carbs: m.carbs, sugars: m.sugars, fiber: m.fiber, energy: m.energy, glucoseMean: m.mean, tir: m.tir, cv: m.cv }))
              : null,
            source: 'Cronometer (date-matched)',
            note: r.nutrition.note || 'Pearson r across shared days; directional, n small, day-totals miss meal timing. Confounded by activity/sleep/stress.'
          }
        : null,
      ganglior_events: r.events,
      reserved: {
        doc: 'Fields awaiting other fleet nodes; null until available.',
        autonomicInstabilitySlope: f ? f.slope : null,
        autonomicSource: 'ECGDex',
        desatCorrelation: null,
        desatSource: 'OxyDex',
        mealMarkers: null,
        mealSource: 'Integrator (v1 has no food log)'
      }
    };
    return out;
  }

  // ═══ SIGNAL QUALITY — the shared table's sixth adopter (SIGNAL-QUALITY-TABLE-2026-11-14 §7) ══════
  /* THE SPINE, RESOLVED AT CALL TIME, as `ppgdex-dsp.js` does it: a module-scope alias would oblige
     every realm that merely LOADS this file to carry `sq-table.js`, and only a rich export and the
     page ask for the table. A realm without the file throws here, by name. */
  function _sqSpine() {
    const S = typeof SQTable !== 'undefined' ? SQTable : undefined;
    if (!S) throw new Error('sq-table.js is absent from this realm, so no signal-quality fact can be computed here (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4)');
    return S;
  }
  function _sqCell(value, unit, reason, extra) {
    return _sqSpine().sqCell(value, unit, reason, extra);
  }

  /* ONE PASS OVER THE READINGS AS THE FILE HELD THEM. It counts and it changes nothing.

     It reads the RAW frame and not the cleaned grid, for a reason the grid itself creates: the warm-up
     pass overwrites the gap flag of a cell it suppresses, so a hole inside a warm-up hour is invisible
     there. A stamp counts once, and a censored `Low` / `High` row counts as a reading: the sensor was
     on and it reported.

     · FLATLINE is a run of ONE unchanged value that lasts `GD_SQ_FLAT_MIN`. Basis, measured
       2026-12-19 on one real 28-day wear of 8,094 readings at 5 min: the longest steady run was 16
       readings, 80 min between its ends, and the number of runs fell by about half for each reading
       more. Two hours is past the last one seen. One wear and one sensor model is a thin basis, so
       the cell prints its limit beside the share.
     · A READING AT A SATURATED RAIL LEAVES THE FLATLINE COUNT. A long low clipped to the bound of the
       export is one unchanged value by construction, and the rail cell already counts it.
     · A cadence that fits fewer than `GD_SQ_FLAT_STEPS` steps into the limit cannot tell a stuck
       sensor from two equal readings, so the cell refuses there. */
  const GD_SQ_FLAT_MIN = 120;
  const GD_SQ_FLAT_STEPS = 4;
  function gdSqCensus(frame, cadence, clampSat) {
    const T = frame && Array.isArray(frame.tMs) ? frame.tMs : null;
    const V = frame && Array.isArray(frame.vMgdl) ? frame.vMgdl : null;
    if (!T || !V || !T.length) return null;
    const cens = Array.isArray(frame.censored) ? frame.censored : null;
    const all = (cens ? T.concat(cens.map((q) => q.tMs)) : T.slice()).sort((a, b) => a - b);
    let stamps = 1;
    for (let i = 1; i < all.length; i++) if (all[i] !== all[i - 1]) stamps++;
    const spanMin = (all[all.length - 1] - all[0]) / 60000;
    const cad = cadence != null && cadence > 0 ? cadence : null;

    const cs = clampSat || {};
    let lo = Infinity,
      hi = -Infinity;
    for (let i = 0; i < V.length; i++) {
      if (V[i] < lo) lo = V[i];
      if (V[i] > hi) hi = V[i];
    }
    const loSat = !!(cs.floor && cs.floor.saturated),
      hiSat = !!(cs.ceiling && cs.ceiling.saturated);
    // the same half-unit window `detectClampSaturation` counts a reading at its bound with
    const onRail = (v) => (loSat && v - lo < 0.5) || (hiSat && hi - v < 0.5);

    const flatJudged = cad != null && cad * GD_SQ_FLAT_STEPS <= GD_SQ_FLAT_MIN;
    const gapMin = cad == null ? 0 : Math.max(cad * 2.5, cad + 3); // the hole `clean` refuses to bridge; no run is read without a cadence
    let flatReadings = 0,
      flatRuns = 0,
      longestMin = 0,
      from = 0;
    // a check that did not run counted nothing: the two counts leave as null below, never as 0
    if (flatJudged)
      for (let i = 1; i <= T.length; i++) {
        if (i < T.length && V[i] === V[i - 1] && (T[i] - T[i - 1]) / 60000 <= gapMin) continue;
        const dur = (T[i - 1] - T[from]) / 60000;
        if (!onRail(V[from])) {
          if (dur > longestMin) longestMin = dur;
          if (dur >= GD_SQ_FLAT_MIN) {
            flatRuns++;
            flatReadings += i - from;
          }
        }
        from = i;
      }
    return {
      readings: T.length,
      censoredLow: cens ? cens.filter((q) => q.side === 'low').length : null,
      censoredHigh: cens ? cens.filter((q) => q.side !== 'low').length : null,
      stamps: stamps,
      spanMin: spanMin,
      cadenceMin: cad,
      expected: cad == null ? null : Math.round(spanMin / cad) + 1,
      flatJudged: flatJudged,
      flatReadings: flatJudged ? flatReadings : null,
      flatRuns: flatJudged ? flatRuns : null,
      longestSteadyMin: flatJudged ? Math.round(longestMin) : null,
      // `detected: null` is a record the clip test could not judge, and it carries the reason
      railReason: cs.detected == null ? cs.reason || 'clip-test-not-run' : null,
      railFloor: cs.detected == null ? null : loSat ? cs.floor.count : 0,
      railCeiling: cs.detected == null ? null : hiSat ? cs.ceiling.count : 0,
      floorMgdl: loSat ? cs.floor.value : null,
      ceilingMgdl: hiSat ? cs.ceiling.value : null
    };
  }

  /* A SESSION THAT CAME BACK FROM AN EXPORT HOLDS NO READING CENSUS, so no cell exists for it. The
     caller gets `null` and prints this sentence, never a table of invented absences. */
  const GLUCO_SQ_NO_CENSUS = 'no-census: this session carries no reading census, because it came from an export and not from a recording';

  /* ── THE TEN FACTS OF THE ONE STREAM THIS NODE READS (§3) ─────────────────────────────────────────
     Each cell that holds no number names its reason and its state (board #9467): `failed` draws with
     the reason, and `not-applicable` is a fact that cannot exist here. */
  function glucoSignalQuality(r) {
    const q = r && r.sqCensus;
    if (!q) return null;
    const NA = { state: 'not-applicable' };
    const FACTS = ['nodeSqi', 'coverage', 'epochs', 'timing', 'drift', 'reference', 'flatline', 'rail', 'snr', 'mains'];
    const seams = Array.isArray(r.clockSeams) ? r.clockSeams.length : null;
    const daily = Array.isArray(r.daily) ? r.daily.length : null;
    const refused = r.dailyRefused && r.dailyRefused.count != null ? r.dailyRefused.count : null;
    const nAll = q.readings + (q.censoredLow || 0) + (q.censoredHigh || 0); // absence-ok: the total is of the rows this frame holds, and `censoredChecked` below says whether a producer looked for censored ones
    const out = { epochSec: 86400, channels: {} };
    const covOk = !(seams > 0) && q.expected != null && q.expected > 1;
    out.channels.cgm = {
      stream: 'glucose:cgm',
      scopeNote: 'This column describes the readings as the file held them, over the whole wear, warm-up included.',
      inputNote: null,
      nodeSqi: _sqCell(
        NaN,
        'quality score of the whole stream, 0 to 1',
        'no-score: this node publishes no score of the stream itself; the data confidence of the page is read off the share of active time',
        NA
      ),
      coverage: _sqCell(
        covOk ? Math.min(100, (100 * q.stamps) / q.expected) : NaN,
        '% of the recorded envelope with a reading',
        seams > 0
          ? 'clock-seam: the stated zone offset of this file changes ' + seams + ' time(s), so its envelope is not one continuous stretch'
          : 'cadence-unmeasured: no reading interval was measured, so the envelope holds no known number of readings',
        { readings: nAll, stamps: q.stamps, expected: q.expected, cadenceMin: q.cadenceMin, spanMin: q.spanMin, seams: seams }
      ),
      epochs: _sqCell(daily == null ? NaN : daily, 'days', 'no-walk: this session holds no day table', { refused: refused }),
      timing: _sqCell(
        NaN,
        'ppm of the device rate against the host axis',
        'one-clock: a CGM export carries the stamp of the sensor and no host column, so there is no second clock to hold its rate against',
        NA
      ),
      drift: _sqCell(NaN, 'ppm of the night rate against a named reference', 'no-walk: one clock reaches this node, so no rate can walk against another', NA),
      reference: _sqCell(NaN, 'mg/dL against a second instrument', 'no-reference: no fingerstick and no second sensor reaches this node', NA),
      flatline: _sqCell(
        q.flatJudged ? (100 * q.flatReadings) / q.readings : NaN,
        '% of readings in a run of one unchanged value',
        q.cadenceMin == null
          ? 'cadence-unmeasured: no reading interval was measured, so a run has no length'
          : 'cadence-too-coarse: one reading in ' + q.cadenceMin + ' min puts too few readings inside the ' + GD_SQ_FLAT_MIN + ' min limit',
        { runs: q.flatRuns, readings: q.flatReadings, of: q.readings, runLimitMin: GD_SQ_FLAT_MIN, longestSteadyMin: q.longestSteadyMin }
      ),
      rail: _sqCell(
        q.railReason ? NaN : (100 * (q.railFloor + q.railCeiling + (q.censoredLow || 0) + (q.censoredHigh || 0))) / nAll, // absence-ok: `censoredChecked` beside the value says whether a producer looked for censored rows
        '% of readings at or past the sensor range',
        q.railReason + ': the clip test could not judge this record',
        {
          atFloor: q.railFloor,
          atCeiling: q.railCeiling,
          floorMgdl: q.floorMgdl,
          ceilingMgdl: q.ceilingMgdl,
          censoredLow: q.censoredLow,
          censoredHigh: q.censoredHigh,
          censoredChecked: q.censoredLow != null,
          of: nAll
        }
      ),
      snr: _sqCell(NaN, 'ratio of in-band to out-of-band power', 'not-measured: glucose carries no signal band, so there is no in-band power to hold against the rest', NA),
      mains: _sqCell(NaN, 'ratio of mains-band to in-band power', 'not-measured: one reading in minutes cannot hold a mains line', NA),
      sidecarEffect: {
        changed: [],
        unchanged: FACTS.slice(),
        how: 'no sidecar reaches this node, so the value of every cell before and after one is the same number',
        population: 'the sidecar registry of `tools/sidecar-census.mjs`, read row by row: no row names a glucose stream',
        measuredOn: null
      }
    };
    /* §3b — AN EMPTY LEDGER, AND THE REASON IT IS EMPTY. A glucose file comes from a vendor app, and
       the box writes no companion for it, so there is none to read and none to miss. */
    out.sidecars = [];
    out.sidecarsReason = 'The capture box records no glucose stream, so this node reads no sidecar and misses none.';
    return out;
  }

  function glucoBuildNodeExport(r, opts) {
    opts = opts || {};
    // RICH ONLY: a caller that does not ask gets the same bytes as before the key existed.
    const _sq = opts.rich ? glucoSignalQuality(r) : null;
    // CLAMP-SATURATION HONESTY (GLUCODEX-FOLLOWUPS §2). When the CGM export clipped at the floor (Abbott
    // Lingo 55 mg/dL, etc.) the nocturnal_hypo events fired off that clip floor may be clip ARTIFACTS, not
    // true hypos — surface the clamp fact on `recording.clamp` AND stamp those events `meta.clampFloor:true`
    // so a fusion consumer (the Integrator's adaptGlucoDex) can down-weight them. Additive + back-compat:
    // `recording.clamp` is always present: {detected:false} when CHECKED and clean, {detected:null, reason, n}
    // when the record could not be judged. A non-clamped file's event stream is byte-identical (the map is
    // a no-op when !floorSat).
    var cs = r.clampSat || null;
    var floorSat = !!(cs && cs.floor && cs.floor.saturated);
    /* DEEP-AUDIT-II §5.4 — the flag is PER EVENT, not per FILE.
       This stamped EVERY nocturnal hypo in a floor-saturated export without ever consulting the
       event's own nadir. On the committed real-corpus export the clip floor is 54 mg/dL and all 37
       hypos were stamped — but only 4 have a nadir at or below the rail; the rest sit at 55, 59, 60,
       61, 62 … So 33 genuine hypos reached the Integrator carrying `clampFloor`, where
       integrator-dsp.js halves their confidence — a LOAD-BEARING ×0.5 in the noisy-OR posterior.
       A clip artifact is a reading pinned AT the rail. A hypo that never touched it is just a hypo.
       `<= floor` with NO epsilon, deliberately: readings are integer mg/dL and the detected floor is
       one of them, so a clipped nadir equals the floor exactly. Any epsilon starts re-admitting the
       55s — precisely the events this stops down-weighting.
       Unknown nadir keeps the flag: the ×0.5 makes the fusion more cautious about asserting a hypo,
       and caution is the honest response to not knowing. */
    var _floorVal = cs && cs.floor && typeof cs.floor.value === 'number' ? cs.floor.value : null;
    var _onRail = function (e) {
      var nadir = e && e.meta ? e.meta.minMgdl : null;
      if (nadir == null || !isFinite(nadir) || _floorVal == null) return true; // unknown → stay cautious
      return nadir <= _floorVal;
    };
    var events = (r.events || []).map(function (e) {
      if (floorSat && e && e.impulse === 'nocturnal_hypo' && _onRail(e)) {
        var m = {};
        for (var k in e.meta) {
          if (Object.prototype.hasOwnProperty.call(e.meta, k)) m[k] = e.meta[k];
        }
        m.clampFloor = true; // this hypo's nadir sits ON the clip floor — possibly an artifact
        return { t: e.t, tMs: e.tMs, impulse: e.impulse, node: e.node, conf: e.conf, meta: m };
      }
      return e;
    });
    return {
      // DEEP-AUDIT-2026-07-11 §16: NORMALIZE the stamp to the contract shape {version, hash}. Passing
      // opts.kernel through raw exported the DexKernel object itself ({K, VERSION, HASH}), and the
      // Integrator reads the lowercase keys — so this node always audited as kernel 'missing'.
      kernel: opts.kernel
        ? { version: (opts.kernel.version != null ? opts.kernel.version : opts.kernel.VERSION) || null, hash: (opts.kernel.hash != null ? opts.kernel.hash : opts.kernel.HASH) || null }
        : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'GlucoDex',
        nodeVersion: '1.0',
        bus: 'ganglior',
        generated: opts.generated || new Date().toISOString(),
        provenance: opts.provenance || null,
        doc: 'GlucoDex glycemic events → Ganglior bus. t/tMs = floating wall-clock (UTC getters). null = unknown, never fabricated. `crossNight` carries a ganglior.crossnight v1.0 envelope over the per-day series; null when glucodex-cross.js is not in the realm.'
      },
      // EXPORT-IDENTITY §2.1 / -FOLLOWUPS-II §1: identity-free contentId, single-sourced in this
      // shared builder (both app exportGanglior + headless compute reach it). Folds the cleaned CGM series.
      recording: {
        source: r.source,
        contentId:
          typeof SignalFrame !== 'undefined' && SignalFrame && SignalFrame.computeContentId && r.series && r.series.gV && r.series.gV.length
            ? SignalFrame.computeContentId({ signalType: 'cgm', kind: 'samples', samples: r.series.gV, t0Ms: r.t0Ms != null ? r.t0Ms : null, usable: true })
            : null,
        startEpochMs: r.t0Ms != null ? r.t0Ms : null,
        events: events.length,
        // §∅ — the absence the input carried, beside the coverage below. `null` = not examined.
        nAbsentIn: r.nAbsentIn != null ? r.nAbsentIn : null,
        // §∅ A5 — the non-positive readings the absence gate dropped. null = not examined.
        nNonPositiveIn: r.nNonPositiveIn != null ? r.nNonPositiveIn : null,
        // rows the CSV parser read and could not use; null when this frame did not come from it
        rowsDropped: r.rowsDropped || null,
        // GZ-1 F2 · null = the producer never looked; [] = the parser found no change of stated offset
        clockSeams: r.clockSeams || null,
        duplicateStamps: r.duplicateStamps || null,
        ...(r.repeatedHour ? { repeatedHour: r.repeatedHour } : {}),
        ...(r.slowStepMin ? { slowStepMin: r.slowStepMin } : {}),
        // present only when `parseCSV` assumed the day order (`_ckAssumedOrder`). Absent = none assumed, or the producer never looked.
        ...(r.dayOrderAssumed ? { dayOrderAssumed: r.dayOrderAssumed } : {}),
        // Low / High cells: below / above the sensor range, with no value. null = the producer never looked.
        outOfRange: r.outOfRange || null,
        // the censored cells a warm-up suppression overwrote (A2); null = the producer never looked
        warmedOver: r.warmedOver || null,
        // B3 — the warm-up block the pass tested: { min, maxMin, source: 'declared' | 'default' }
        warmupWindow: r.warmupWindow || null,
        // GLU-L3 · opening blocks that read like a warm-up where no sensor change is declared; still counted
        warmupSuspect: r.warmupSuspect || null,
        /* §F1.1 — CONTINUOUS coverage, the sibling of HRVDex's sparse block (§6.2). GlucoDex declared no
           duration key `adaptEnvelopeNode` reads, so a well-controlled ZERO-EVENT CGM record collapsed to
           a point at t0Ms — the healthiest record was the one that dropped out of fusion.

           ⚠ NODE-EXPORT-DURATION-SEMANTICS-FOLLOWUPS-II §2 — the original of this block claimed `spanSec`
           and `recordedSec` "agree BY MEASUREMENT, which is precisely what the sparse case could not
           claim". They were the SAME EXPRESSION and could not disagree, so a wear with a 6 h sensor
           dropout reported 100 % coverage and the planted 21 600 s hole left no trace at all. The comment
           named HRVDex as its sibling and then did what HRVDex explicitly refuses ("the obvious fix —
           stamp `durSec = lastTMs − firstTMs` — would FABRICATE COVERAGE").

           Now MEASURED. The cleaner already flags every gap cell (`FLAG.GAP` short bridge / `GAP_LONG`)
           and already knows the cadence, so a segment is a maximal run of NON-gap cells and its duration
           is `cells × cadence` — the same arithmetic `activeMin` uses one function away, deliberately
           reusing that definition rather than inventing a second gap threshold. `recordedSec` is the sum
           of those segments and `spanSec` is untouched: the two now CAN disagree, which is the whole
           point. The segments also travel to `adaptEnvelopeNode`, so a CGM dropout stops counting as
           recorded time when the Integrator judges overlap.

           `kind` stays `'continuous'` deliberately. It names the SAMPLING MODALITY — a CGM is a
           continuous monitor whether or not a sensor dropped out — exactly as HRVDex's `'sparse'` names
           spot measurements. Completeness is what `segments`/`recordedSec` are for, and folding it into
           `kind` would re-create the very conflation this fix removes. Nothing switches on `kind`;
           `adaptEnvelopeNode` reads `segments`. */
        coverage: (function () {
          var _c = glucoCells(r.series);
          if (!_c.length || r.t0Ms == null) return null;
          var _sec = Math.max(0, Math.round((_c[_c.length - 1].tMs - r.t0Ms) / 1000));
          var _F = r.series && r.series.FLAG ? r.series.FLAG : null;
          var _cadS = r.series && isFinite(r.series.cadence) && r.series.cadence > 0 ? r.series.cadence * 60 : null;
          /* No cadence or no flags ⇒ the gaps cannot be located, so coverage is UNKNOWN — null, not the
             span. `nWithDuration: 0` says how much of it is actually known, as HRVDex's does. */
          if (_F == null || _cadS == null) return { kind: 'continuous', spanSec: _sec, segments: [{ startMs: r.t0Ms, durSec: null }], recordedSec: null, nWithDuration: 0, n: 1 };
          var _segs = [],
            _cur = null;
          for (var _i = 0; _i < _c.length; _i++) {
            if (_c[_i].f === _F.GAP || _c[_i].f === _F.GAP_LONG) {
              _cur = null;
              continue;
            }
            if (!_cur) {
              _cur = { startMs: _c[_i].tMs, cells: 0 };
              _segs.push(_cur);
            }
            _cur.cells++;
          }
          // `const` after the guard above, not the `var`: TS cannot keep a mutable binding's narrowing
          // across the callback boundary, so reading `_cadS` in there is `possibly null` to typecheck.
          const _cadSec = _cadS;
          var _out = _segs.map(function (s) {
            return { startMs: s.startMs, durSec: Math.round(s.cells * _cadSec) };
          });
          var _rec = 0;
          for (var _j = 0; _j < _out.length; _j++) _rec += _out[_j].durSec;
          return { kind: 'continuous', spanSec: _sec, segments: _out, recordedSec: _rec, nWithDuration: _out.length, n: _out.length };
        })(),
        clamp:
          cs && cs.detected
            ? {
                detected: true,
                vendor: cs.vendor || null,
                floor: cs.floor && cs.floor.saturated && cs.floor.value != null ? cs.floor.value : null,
                ceiling: cs.ceiling && cs.ceiling.saturated && cs.ceiling.value != null ? cs.ceiling.value : null,
                blindMetrics: cs.blindMetrics || []
              }
            : cs && cs.detected == null
              ? { detected: null, reason: cs.reason || null, n: cs.n != null ? cs.n : null }
              : { detected: false },
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────
           One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
           carries the field list and the null discipline). A CGM export carries the sensor's own stamp and no host stamp
           column, so there is no second clock here to measure a rate against.
           Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
           nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
           load-order bug and the export-parity group reds on it rather than letting it pass. */
        timing: glucoTimingBlock()
      },
      glucose: {
        mean: r.mean,
        gmi: r.gmi,
        gmiDays: r.gmiDays == null ? null : r.gmiDays,
        // §∅ — the count behind the mean and the GMI, as in the summary `glycemic` block (Tern batch 116 B2).
        n: r.n == null ? null : r.n,
        nMeasured: r.nMeasured == null ? null : r.nMeasured,
        nBridged: r.nBridged == null ? null : r.nBridged,
        // GX-1 · daytime runs with the compression signature; annotated, and still inside every figure
        compressionDayCandidates: r.compDayCandidates || null,
        nTir: r.nTir == null ? null : r.nTir,
        ea1c: r.ea1c,
        sd: r.sd,
        cv: r.cv,
        tir: r.tir,
        titr: r.titr,
        mage: r.mage == null ? null : r.mage,
        modd: r.modd == null ? null : r.modd,
        moddPairs: r.moddPairs == null ? null : r.moddPairs,
        adrr: r.adrr == null ? null : r.adrr,
        // the days the mean averaged, of the calendar days the record holds — a 2-of-7 mean is not a week
        adrrDays: r.adrrDays == null ? null : r.adrrDays,
        adrrDaysOf: r.adrrDaysOf == null ? null : r.adrrDaysOf,
        gvp: r.gvp == null ? null : r.gvp,
        // the path length's basis — steps actually traced, of steps in the grid. Without it a
        // consumer cannot tell a fully-observed night from one mostly reconstructed across gaps.
        pathCadenceMin: r.pathCadenceMin == null ? null : r.pathCadenceMin,
        gvpPairs: r.gvpPairs == null ? null : r.gvpPairs,
        gvpComparable: r.gvpComparable == null ? null : r.gvpComparable,
        /* MET-1 — COMPUTED, AND OFF THE BUS. `variability()` computes CONGA at 1 h, 2 h and 4 h,
           the J-index, GRADE and MAG on every record, and `glucoBuildSummaryExport` carries all
           six. This builder writes the `ganglior.node-export` the Integrator and every fusion
           consumer read, and it omitted them, so two roads of one node published different facts
           about one record — the class the `dawn` note below records being fixed once before.
           Each null travels with its reason in `absentReasons`. */
        conga1h: r.conga1 == null ? null : r.conga1,
        conga2h: r.conga2 == null ? null : r.conga2,
        conga4h: r.conga4 == null ? null : r.conga4,
        jIndex: r.jIndex == null ? null : r.jIndex,
        mag: r.magRate == null ? null : r.magRate,
        grade: r.grade ? { score: r.grade.score, hypoPct: r.grade.hypoPct, euPct: r.grade.euPct, hyperPct: r.grade.hyperPct } : null,
        // §∅ — keyed by the statistic that refused, with the condition that fired. Same object as the canonical road.
        absentReasons: r.absentReasons || null,
        ..._met4Export(r),
        lbgi: r.lbgi,
        hbgi: r.hbgi,
        stabilityScore: r.stabilityScore,
        pctActive: r.pctActive,
        tier: r.tier || null,
        /* §∅ — THREE STATES ON THE BUS. `dawnPhenomenon` answers `present: null` with a reason when no day
           carries a 03–06h nadir beside at least two samples in 06–08h. This ternary tested truthiness only,
           so null took the false arm: the canonical compute() export published a CHECKED negative and
           dropped `reason`, while `glucoBuildSummaryExport` published the same record's null — two roads of
           one node disagreeing about one fact. `false` now means only a measured rise below 20 mg/dL. */
        dawn: r.dawn
          ? r.dawn.present == null
            ? { present: null, medianDelta: null, reason: r.dawn.reason || null }
            : r.dawn.present
              ? { present: true, medianDelta: r.dawn.medianDelta }
              : { present: false }
          : { present: null, medianDelta: null, reason: null },
        daypart: r.daypart || null,
        /* MET-1 — the per-meal response and the half-hour AGP bands, both computed on every record
           and both carried by `glucoBuildSummaryExport` (`postprandial`, `agpHourly`). A consumer
           that reads the bus document saw neither. The projection copies that builder's, field for
           field, so the two roads publish one shape. `null` here means the refusal named in
           `absentReasons.postprandial`, never an empty response. */
        postprandial: r.postprandial
          ? r.postprandial.map((m) => ({
              label: m.label,
              category: m.category,
              nDays: m.nDays,
              baselineMgdl: m.baseline,
              peakDeltaMgdl: m.peakDelta,
              timeToPeakMin: m.timeToPeakMin,
              peakReason: m.peakReason == null ? null : m.peakReason,
              peakOf: m.peakOf == null ? null : m.peakOf,
              peakAboveRange: m.peakAbove == null ? null : m.peakAbove,
              returnedOf: m.returnedOf == null ? null : m.returnedOf,
              delta2hMgdl: m.delta2h,
              returnedToBaselinePct: m.returnedPct
            }))
          : null,
        ppgrNote: 'per meal marker: 30-min pre-meal baseline, peak rise, time-to-peak, +2 h delta, % of days returned to baseline within 3 h',
        // 48 half-hour bins; each bin carries its own `n`, and a bin under two readings nulls every band.
        agpHourly: r.hourly || null,
        /* MET-1 §🎫 — WHICH REGISTRY ROW GRADES WHICH BAND. The bins publish bare percentile keys,
           so a consumer reading `p50` had no way to find the grade of what it holds. These name the
           `glucodex-registry.js` ids, which is also the declaration the id-emission census reads. */
        agpBandMetricIds: { p50: 'agpMedian', p10: 'agpSpread', p90: 'agpSpread' }
      },
      /* §F1.1 / §3.6 — the SLICEABLE trace. Without it `integrator-dsp.js hasCells` was always false, so
         the Integrator stamped the SAME whole-wear glucose CV on every overlapping night, `pearson` over
         that constant series returned null, and the `directional` fallback published a number computed
         from the ECG slope ALONE under a note claiming "Single overlapping night". `glucodex-app.js`
         already emitted this block; both now call `glucoCells` so the two cannot drift. */
      timeseries: (function () {
        var _cells = glucoCells(r.series);
        if (!_cells.length) return null;
        return {
          doc: 'Per-cell trace. cells[] makes this continuous node SLICEABLE: a consumer (the Integrator) recomputes glycemic metrics on any sub-window without GlucoDex pre-segmenting into nights.',
          cadenceMin: r.cadence,
          t0Ms: r.t0Ms,
          unit: 'mg/dL',
          cells: _cells,
          cellsNote:
            'ONE entry per cell in time order; WARMUP cells dropped. tMs = absolute floating wall-clock ms; v = mg/dL; f = clean flag (0 OK · 2 gap-interp SHORT · 3 compression-low · 4 gap-interp LONG · 5 Low, below the sensor range · 6 High, above it). A consumer computing glucose statistics MUST exclude 3 and 4 — flag 4 is straight-line interpolation the sensor never saw, and counting it inflates TIR/CV and any coverage figure derived from the cell count. Flags 5 and 6 carry v null: the time is measured and the value is not.'
        };
      })(),
      /* ── CROSS-DAY TREND (ganglior.crossnight v1.0) ─────────────────────────────────────────
         Residue `2026-11-08-three-nodes-emit-no-crossnight-export`, the GlucoDex leg. The envelope
         is built by `glucodex-cross.js` over `r.daily`, the per-day series `perDay()` writes.

         §∅ — ABSENCE IS NULL. Three separate absences read `null` here and none of them reads 0 or
         an empty envelope. (1) No day row survived `perDay`'s 6-sample floor, so there is no series.
         (2) `glucodex-cross.js` is not in this realm. (3) `crossnight-envelope.js` is not either. A
         realm that carries the cross module without the envelope builder gets the module's own legacy
         shape, which is the fallback the other five cross modules carry.

         The reach is `global` at CALL time, never a module-evaluation alias: GlucoDex carries no
         `clock.js` and this file must not grow a second load-order dependency. A regenerator that
         builds its own vm realm therefore writes `null` honestly instead of throwing — and
         `tools/regen-glucodex-goldens.mjs` carries both files for that reason, because a truthful
         `null` in a committed fixture still reds GATE C against the suite realm, which has them. */
      crossNight: r.daily && r.daily.length && global && global.GluCross && global.CrossNightEnvelope ? global.GluCross.crossNightBlock(r.daily) : null,
      /* §∅ — reduced coverage annotates (owner ruling 2026-09-17). The envelope above sees only the
         days that passed `perDay`'s floor; this names each day it refused, with its count and reason. */
      crossNightRefused: r.dailyRefused || null,
      ...(opts.rich ? { signalQuality: _sq, ...(_sq ? {} : { signalQualityReason: GLUCO_SQ_NO_CENSUS }) } : {}),
      ganglior_events: events,
      reserved: { doc: 'Awaiting other fleet nodes; null until available.' }
    };
  }

  // Headless public surface — parse → analyze (REAL pipeline) → shared node-export.
  // Accepts a CSV string, {text}, or an already-parsed {tMs,vMgdl,unit,t0Ms} frame.
  /* A caller-supplied `source` is a machine TAG, never an input name. The export scrub decides
     `recording.source` by SHAPE (`export-schema.js` `_tagNotPath`), so a label with no path
     separator and no dotted extension survives a scrubbed export — row
     `2026-11-08-the-scrub-source-guard-keeps-an-extensionless-filename`. A name and a tag cannot be told
     apart by shape, so the WRITER decides: this node takes only its own kebab-case tag form and
     keeps its parser's tag otherwise. EXPORT-SOURCE-KEY-KINDS §3 — the boundary guard stays the
     tripwire and stops being the remedy. A caller holding a file NAME has no route here.
     The refused value is never copied anywhere. */
  const _SRC_TAG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  function _sourceTag(v) {
    return typeof v === 'string' && v.length <= 40 && _SRC_TAG_RE.test(v);
  }

  /* THE INPUT-SHAPE BRANCHES, and the session object they produce. `compute()` below wraps this
     in a node-export; `glucoBuildSummaryExport` consumes the same object. One function owns the
     branches, so the two export roads cannot drift on what they analysed. */
  function glucoComputeResult(input, opts) {
    opts = opts || {};
    let parsed;
    if (input && Array.isArray(input.tMs) && Array.isArray(input.vMgdl)) {
      parsed = input; // pre-parsed frame {tMs,vMgdl,unit,t0Ms} (genSynthetic / SignalSpec.cgm dsp-resolver leg)
    } else if (input && Array.isArray(input.samples) && input.samples.length && input.samples[0] && typeof input.samples[0] === 'object' && typeof input.samples[0].v === 'number') {
      // Canonical cgm SignalFrame (signal-frame.js): samples=[{tMs,v}] + parallel tsMs[], with unit/t0Ms
      // on the frame. signal-orchestrate.emitCgmNodeExport hands this shape STRAIGHT to compute(), so
      // reconstruct the parseCSV-shaped {tMs,vMgdl,unit,t0Ms} the pipeline consumes DIRECTLY from the
      // frame's own already-parsed samples (the libre-cgm adapter already ran GlucoDex.parseCSV — the
      // values are mg/dL-normalised + time-sorted; do NOT re-parse). Without this branch the orchestrate
      // CGM path throws (the {tMs,vMgdl} branch above + the {text} branch below both miss a samples frame).
      const sm = input.samples;
      /* The branch test above reads `samples[0].v` ONLY, so a frame that starts measured and goes
         absent later takes this road with its nulls intact. Map an absent member to NaN rather than
         reading `s.tMs` off it (a null sample threw here), and let `analyze`'s own absence drop
         remove it — one choke point, so this road cannot drift from the pre-parsed one. */
      const _tIn = sm.map(function (s) {
        return s && typeof s.tMs === 'number' ? s.tMs : NaN;
      });
      // the first PLACEABLE stamp: an absent first sample used to name the whole record's t0
      let _t0 = null;
      for (let _i = 0; _i < _tIn.length; _i++) {
        if (isFinite(_tIn[_i])) {
          _t0 = _tIn[_i];
          break;
        }
      }
      parsed = {
        tMs: _tIn,
        vMgdl: sm.map(function (s) {
          return s && typeof s.v === 'number' ? s.v : NaN;
        }),
        unit: input.unit || 'mg/dL',
        t0Ms: input.t0Ms != null ? input.t0Ms : _t0,
        // §∅ — the Low/High readings and the drop counts travel beside the samples (libre-cgm adapter)
        censored: Array.isArray(input.censored) ? input.censored : undefined,
        rowsDropped: input.rowsDropped || undefined,
        clockSeams: Array.isArray(input.clockSeams) ? input.clockSeams : undefined,
        duplicateStamps: input.duplicateStamps || undefined,
        /* The frame branch read no declared sensor change, so a wear that the file states had no
           warm-up on this road. The day-order reason and the count of stated offsets go with it. */
        declaredChanges: Array.isArray(input.declaredChanges) ? input.declaredChanges : undefined,
        dayOrderReason: input.dayOrderReason != null ? input.dayOrderReason : undefined,
        dayOrderAssumed: input.dayOrderAssumed != null ? input.dayOrderAssumed : undefined,
        nStatedOffsets: input.nStatedOffsets != null ? input.nStatedOffsets : undefined,
        // B3 — the device's declared warm-up length, when the producer knows it
        warmupMin: input.warmupMin != null ? input.warmupMin : undefined
      };
    } else {
      const text =
        typeof input === 'string' ? input : input && typeof input.text === 'string' ? input.text : input && input.samples && typeof input.samples.text === 'string' ? input.samples.text : null;
      if (text == null) throw new Error('GlucoDex.compute: need a CSV string, {text}, a parsed {tMs,vMgdl} frame, or a cgm SignalFrame {samples:[{tMs,v}]}.');
      parsed = parseCSV(text);
    }
    if (_sourceTag(opts.source)) parsed.source = opts.source;
    return analyze(parsed, null, opts);
  }

  /* `compute()` IS the node-export road, and nothing else. A caller that wants the session
     object takes `glucoComputeResult` instead. */
  function compute(input, opts) {
    return glucoBuildNodeExport(glucoComputeResult(input, opts), opts || {});
  }

  /* THE ANALYSIS WITH THE LAB A1c OF THE PROFILE. The first run reads the mean of the sensor. If the user asked
     for the calibration, a second run gets the offset from that mean to the lab value. It stood in
     `glucodex-app.js`, which the compute closure leaves out, so an edit moved an export and `computeHash` stayed. */
  function analyzeCalibrated(parsed, progress, opts, profile) {
    const base = opts || {};
    const switches = { levelSessions: !!base.levelSessions, deDrift: !!base.deDrift };
    // through the public name, so a caller that replaces `analyze` is served by its own one
    let r = global.GLUDSP.analyze(parsed, progress, base);
    if (profile && profile.calib && profile.a1c > 0) {
      // ∅ with no mean there is no bias to correct
      const bias = r.mean == null ? 0 : Math.round(28.7 * profile.a1c - 46.7 - r.mean);
      if (Math.abs(bias) >= 1) r = global.GLUDSP.analyze(parsed, null, Object.assign({}, base, { biasOffset: bias }));
    }
    r.switches = switches;
    return r;
  }

  /* WHAT CHANGED THE TRACE BEFORE THE FIGURES, one row for each switch that is on: the two of the sessions card and the
     shift to the lab A1c. The names are the names of the page. The offset is in mg/dL, as the values of the cleaned file are; `disp` gives it in the
     display unit. A switch that moved nothing says so: with one wear, leveling has an offset of 0. */
  function traceChanges(r, disp) {
    const c = r.sessionCorr || {},
      on = r.switches || {},
      moved = !!c.leveled && Array.isArray(c.offsets) && c.offsets.some((o) => o != null && o !== 0),
      out = [];
    if (on.levelSessions || c.leveled) out.push(['Level sessions', moved ? 'on' : 'on, no wear moved', c.offsetsReason || '']);
    if (on.deDrift || c.deDrifted) out.push(['De-drift', c.deDrifted ? 'on' : 'on, no wear moved', '']);
    if (r.calib && r.calib.applied)
      out.push(['Shift to lab A1c', (r.calib.appliedOffset > 0 ? '+' : '') + (disp ? disp.delta(r.calib.appliedOffset) + ' ' + disp.label() : r.calib.appliedOffset + ' mg/dL'), '']);
    return out;
  }
  /** The rows of the cleaned CSV, the header first: time, glucose in mg/dL, the word of the flag. */
  function cleanedRows(r) {
    const s = r.series;
    const fnames = { 0: 'ok', 1: 'warmup', 2: 'gap-interp', 3: 'compression', 4: 'gap-long-interp', 5: 'below-range', 6: 'above-range' };
    // with a switch on, a fourth column names it on each row; with none on, the file is the plain three columns
    const mark = traceChanges(r)
      .map((x) => x[0] + ': ' + x[1] + (x[2] ? ' (' + x[2] + ')' : ''))
      .join('; ');
    const tail = mark ? [mark] : [];
    const rows = [['timestamp', 'glucose_mgdl', 'flag'].concat(mark ? ['corrections'] : [])];
    // missing reading → blank, NOT Math.round(null)=0 (that would fabricate a real-looking value)
    for (let i = 0; i < s.N; i++) {
      const g = s.gV[i];
      rows.push([new Date(s.gT[i]).toISOString(), g == null || !isFinite(g) ? '' : Math.round(g), fnames[s.gF[i]] || 'unknown'].concat(tail));
    }
    return rows;
  }

  global.GLUDSP = {
    // THE SUMMARY-EXPORT ROAD. `glucodex-app.js exportJSON` reads this one; a node runner and
    // tools/regen-glucodex-goldens.mjs read it too, so one payload serves every caller.
    glucoBuildSummaryExport,
    glucoTimingBlock,
    glucoComputeResult,
    parseCSV,
    analyze,
    analyzeCalibrated,
    traceChanges,
    cleanedRows,
    genSynthetic,
    coreMetrics,
    // MET-4 — the Klonoff 2023 risk index over a band-count table, exposed for its fixed-point legs
    _glycemiaRisk: glycemiaRisk,
    _glucoseEpisodes: glucoseEpisodes,
    _EPISODE_DEFS: EPISODE_DEFS,
    detectClampSaturation,
    TIR_CUT,
    MGDL_PER_MMOL,
    _mean: mean,
    // exposed for the §∅ A5 group: the one predicate that decides whether a number is a reading
    _isReading: _gIsReading,
    _std: std,
    _median: median,
    _quantile: quantile,
    hhmm,
    parseNutrition,
    nutritionStatus,
    correlateNutrition,
    pearson,
    pearsonP,
    corrStrength,
    cutsFor,
    // exposed for the §∅ absence group: `carbCategory`'s absent arm is unreachable through
    // parseNutrition, because the serving push drops a serving with no carb figure before it can
    // reach a meal bucket. The grade is this function's contract, so the group asserts it here.
    _carbCategory: carbCategory,
    // EXPORT-PATH-UNREACHABLE §1: glucodex-app.js builds timeseries.cells with GLUDSP.glucoCells.
    // It was single-sourced here (71b89df) to stop the app's copy drifting from the DSP's, but never
    // PUBLISHED — so the app threw `GLUDSP.glucoCells is not a function` and ⬇ JSON downloaded
    // nothing, while glucoBuildNodeExport (which calls it in lexical scope) kept the gates green.
    glucoCells,
    // exposed for the §∅ null-panel regression group (tests/dex-tests.js, "GlucoDex absence")
    _mage: mage,
    _bgRisk: bgRisk,
    _tierOf: tierOf,
    _postprandial: postprandial,
    mealPeakNote,
    _excursions: excursions,
    hypoQtcRead: hypoQtcRead,
    spanCoverage: spanCoverage,
    ecgNightCV: ecgNightCV,
    _ckParse, // exposed for the Clock Contract §2.7 range-validation regression gate
    // Clock Contract §6 — the SELF-INGEST event order, read by the review view in glucodex-app.js so
    // the two surfaces cannot drift. `_evSortKeyMs` is the key the §∅ regression group drives directly.
    sortEventsByClock: _gluSortEvents,
    eventClockMs: _gluEvSortKey,
    _evSortKeyMs: _gluEvSortKey,
    signalQuality: glucoSignalQuality,
    sqCensus: gdSqCensus,
    SQ_NO_CENSUS: GLUCO_SQ_NO_CENSUS
  };
  // ONE namespaced global (brief §1A). GlucoDex leaks nothing bare (whole DSP is in
  // this IIFE) → no __DEX_NAMESPACED__ suppression gate needed; this is an explicit
  // named global, collision-free in the co-load realm. Standalone bundles still read GLUDSP.
  // ═══════════════════════════════════════════════════════════════════════════
  //  SELF-INGEST — reload GlucoDex's OWN ganglior.node-export as a review-mode
  //  clinical VIEW (SELF-INGEST-FOLLOWUPS · GlucoDex pass, enrich-first D2 path b).
  //  PURE + DOM-FREE: detect → own-node guard → mark reviewMode → return the
  //  provenance/kernel/glucose/events VERBATIM. Never recomputes, never re-stamps.
  //  The enriched export now carries the `glucose` summary block (mean/GMI/CV/TIR/
  //  MODD/ADRR/dawn/daypart), so the review view renders the glycemic dashboard
  //  from stored values; the full-resolution per-reading trace is greyed.
  // ═══════════════════════════════════════════════════════════════════════════
  /* ── SELF-INGEST event order — Clock Contract §6 + §∅ ─────────────────────────
     §6 lets an export carry `t` alone, and it makes the CONSUMER rebuild the absolute stamp from the
     date of `recording.startEpochMs` plus `t`, rolling past midnight. The former sort key read
     `(ev.tMs || 0)`, so a `t`-only event sorted as 1970-01-01, and a mixed export put every one of
     those events ahead of every stamped event (residue row
     2026-11-15-glucodex-review-sort-puts-timeless-events-at-1970). This key rebuilds the stamp, and
     it answers null for an event it cannot place: an absent stamp is never a position.
     The rebuild sits here and not in `_ckParse`, which holds no time-only shape by design — for a CGM
     READING a stamp with no date is a defect, and for a bus EVENT it is the contract's own shape. */
  /* CKE-1 (Tern batch 255, report 305 F1) · AN ABSOLUTE STAMP IS A PLAUSIBLE INSTANT, or it is no
     stamp. The first arm took ANY finite `tMs`, so a `0`, an epoch written in seconds, or a row id
     read as an absolute stamp and led the review timeline at 1970. The window is the one
     `dex-export.js` uses to decide `undated`, and this node names it `_GLU_EPOCH_MIN_MS` to
     `_GLU_EPOCH_MAX_MS`. Outside it the key falls through to the `t` rebuild, and it answers `null`
     when no `t` places it. `clock.js` carries its own copy of the pair, and this one cannot delegate
     to it: the GlucoDex bundle inlines no `clock.js` by design, so `DexClock` is undefined here
     (CLAUDE.md §✅). The suite holds the two copies in step. */
  var _GLU_EV_HHMM = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?$/;
  function _gluEvSortKey(ev, t0Ms) {
    // §6: an absolute stamp wins, and only inside the window (a NaN fails both tests and falls through)
    if (ev && typeof ev.tMs === 'number' && ev.tMs >= _GLU_EPOCH_MIN_MS && ev.tMs <= _GLU_EPOCH_MAX_MS) return ev.tMs;
    if (!ev || ev.t == null || typeof t0Ms !== 'number' || !isFinite(t0Ms)) return null;
    var m = String(ev.t).trim().match(_GLU_EV_HHMM);
    if (!m) return null;
    var a = new Date(t0Ms); // §5: a floating tMs reads back through getUTC* only
    var k = _ckMk(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate(), +m[1], +m[2], m[3] ? +m[3] : 0, m[4] ? +(m[4] + '00').slice(0, 3) : 0);
    if (k == null) return null;
    if (k < t0Ms - 60000) k += 86400000; // the event window is [t0 − 60 s, t0 + 24 h)
    return k;
  }
  /* Stable and absence-last over that key: two placeable events compare on the key, two unplaceable
     events keep their arrival order, and an unplaceable event never sorts ahead of a placeable one.
     The review view in `glucodex-app.js` reads this same function, so one order serves both. */
  function _gluSortEvents(evs, t0Ms) {
    var dec = (evs || []).map(function (e, i) {
      return { e: e, i: i, k: _gluEvSortKey(e, t0Ms) };
    });
    dec.sort(function (a, b) {
      if (a.k == null || b.k == null) return a.k == null && b.k == null ? a.i - b.i : a.k == null ? 1 : -1;
      return a.k - b.k || a.i - b.i;
    });
    return dec.map(function (d) {
      return d.e;
    });
  }
  function glucoLoadOwnExport(json) {
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export \u2014 drop a raw CGM CSV, or GlucoDex\u2019s own .json export.' };
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'GlucoDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message: 'This is a ' + (node || 'non-GlucoDex') + ' export \u2014 open it in ' + (node || 'its own node') + ', or drop it into the Integrator to fuse.'
      };
    var el = JSON.parse(JSON.stringify(json));
    el._fromExport = true;
    el._reviewMode = true;
    var evAll = Array.isArray(json.ganglior_events) ? json.ganglior_events.slice() : [];
    var _evT0 = json.recording && typeof json.recording.startEpochMs === 'number' && isFinite(json.recording.startEpochMs) ? json.recording.startEpochMs : null;
    evAll = _gluSortEvents(evAll, _evT0);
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
      glucose: json.glucose || null,
      scrubbed: !!(json.schema && json.schema.scrubbed),
      multiNight: false,
      raw: json
    };
  }

  global.GlucoDex = global.GlucoDex || { compute, parseCSV, analyze, genSynthetic, buildNodeExport: glucoBuildNodeExport, _build: glucoBuildNodeExport };
  global.GlucoDex.buildSummaryExport = glucoBuildSummaryExport; // the ⬇ JSON payload, headless
  global.GlucoDex.signalQuality = glucoSignalQuality; // the shared table of §7, for the page and a node runner
  global.GlucoDex.computeResult = glucoComputeResult; // the session object, before either export
  global.GlucoDex.loadOwnExport = glucoLoadOwnExport; // SELF-INGEST reload (review-mode clinical view)
  // scrub-for-sharing → the SHARED dexScrubExport (D1); lazy delegate, co-load order irrelevant.
  global.GlucoDex.scrubExport = function (env) {
    if (global.DexExport && typeof global.DexExport.scrubExport === 'function') return global.DexExport.scrubExport(env);
    if (typeof global.dexScrubExport === 'function') return global.dexScrubExport(env);
    // No scrub, no export: the full envelope must not leave under the name of a scrubbed one.
    throw new Error('GlucoDex export refused: the shared scrub did not load.');
  };
})(window);

// ESM-MIGRATION Phase 2: dsp is now a DUAL-MODE module. The IIFE above still attaches window.GLUDSP /
// window.GlucoDex (the external node API + every classic co-load consumer — the orchestrators and both
// test runners, which classic-load this file via tools/build-core.js `classicify`). These re-exports
// let the owned ESM bundle's glucodex-app.js `import { GLUDSP, GlucoDex }` instead of reading window.
export const GLUDSP = window.GLUDSP;
export const GlucoDex = window.GlucoDex;
