/*
 * clock.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * THE Clock Contract parser — single-sourced (A5, owner-ratified 2026-07-03;
 * OWN-THE-BUILD-FOLLOWUPS-2026-07-03-BRIEF §3). Extracted VERBATIM from the canonical
 * per-node mirror (the byte-identical block pulsedex/ecgdex/integrator carried; hrvdex's
 * commented copy; oxydex's was the same minus the unused _ckP2). The owned bundler inlines
 * this ONE file into every bundle, so it stays bundled-local AND single-source — the
 * copy-paste mirror + its drift risk are retired.
 *
 * Contract (CLAUDE.md §🔒): floating wall-clock tMs via Date.UTC on components-as-written;
 * zoned ISO authoritative; explicit vendor regexes (never locale Date.parse); DMY/MDY §3;
 * time-only rows anchor+roll; NEVER fabricate now() — miss ⇒ null.
 *
 * Adopters delegate via local aliases (var parseTimestamp = DexClock.parseTimestamp; …)
 * inside their IIFE — public surfaces (ECGDSP.parseTimestamp, bare re-export tails) are
 * unchanged. NODE-LOCAL VARIANTS THAT STAY (deliberate, do not force onto DexClock):
 * ppgdex-dsp.js (strict ISO/epoch subset + quote-stripping), glucodex-dsp.js (_ckParse +
 * numeric-returning MDY wrapper), cpapdex-dsp.js (EDF-subset). Load clock.js BEFORE any
 * delegating *-dsp.js (dex-coload.js enforces host membership).
 */
(function (root) {
  'use strict';

  function tzOffset(instantMs) {
    return new Date(instantMs).getTimezoneOffset() * 60000;
  }
  function _ckP2(n) {
    return n < 10 ? '0' + n : '' + n;
  }
  /* THE PLAUSIBLE FLOATING-EPOCH WINDOW, in ms: 1e11 is 1973-03-03 and 4e12 is 2096-10-02. A stamp
     outside it is a serial, an id or a 1970 sentinel, and never a capture date. ONE source, read by
     `_ckNumEpoch` below and by `_ckAnchorMs`, so the two readers cannot drift apart. */
  var CK_EPOCH_MIN_MS = 1e11,
    CK_EPOCH_MAX_MS = 4e12;
  function _ckNumEpoch(n) {
    if (!isFinite(n)) return null;
    if (n < CK_EPOCH_MIN_MS) n = n * 1000; // 10-digit (or smaller) → seconds → ms
    if (n < CK_EPOCH_MIN_MS || n > CK_EPOCH_MAX_MS) return null; // implausible epoch range
    var off = tzOffset(n);
    /* §1 grants `offsetMin` only when the INPUT states a zone, and a numeric epoch states none. Reading
       the parsing machine's own offset here made one stamp carry 840 in Kiritimati and -240 in New York,
       and that number reached the export. The floating conversion stays, because §2.1 names the local
       zone at parse time for the `tMs` half alone. */
    return { tMs: n - off, offsetMin: null };
  }
  /* ∅ A3 (Tern batch 123 · row `2026-12-03-clock-parsetimestamp-accepts-a-zero-date-anchor`) —
     THE ANCHOR GUARD USED TO READ `!= null` PLUS `isFinite`, and 0, `false` and `new Date(0)` all
     pass that pair. A time-only stamp then returned 1970-01-01T23:45, so a caller that writes 0 for
     "no anchor" got a confident date where §4 promises null. The bound is the SAME plausibility
     window a numeric epoch already answers null outside, so one rule covers both readers. A Date
     object stays accepted, which `tests/dex-tests.js` pins as documented leniency; a 1970 Date does
     not, because the leniency is about the UNIT and never about the instant. */
  function _ckAnchorMs(v) {
    /* A DATE IS READ BY ITS `getTime`, NEVER BY `instanceof`. The suite evaluates this module in a
       `vm` realm, so a `Date` built by the caller fails `v instanceof Date` across the realm
       boundary and the documented leniency would silently become a refusal. The old `isFinite(v)`
       coerced through `valueOf` and was realm-blind for the same reason. */
    var ms = v && typeof v === 'object' && typeof v.getTime === 'function' ? v.getTime() : v;
    if (typeof ms !== 'number' || !isFinite(ms)) return null;
    if (ms < CK_EPOCH_MIN_MS || ms > CK_EPOCH_MAX_MS) return null;
    return ms;
  }
  function _ckZoneMin(z) {
    var zs = z.replace(':', '');
    var sign = zs[0] === '-' ? -1 : 1;
    return sign * (parseInt(zs.slice(1, 3), 10) * 60 + parseInt(zs.slice(3, 5), 10));
  }
  /* Contract §3 — decide day vs month from the first two slash fields.
   `locked` (from resolveDMY) means the ORDER WAS PROVEN FOR THIS FILE: apply it unconditionally, so a
   single row can no longer flip the order mid-file. A row the lock cannot explain (its month field lands
   outside 1..12) is a contradiction, and a contradiction is null — never a guess.
   Unlocked (no pre-scan) keeps the historical per-call behavior for back-compat. */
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

  /* Contract §3, the FILE-LEVEL lock: "Any row with day-component > 12 ⇒ file is unambiguous; lock that
   order for the whole file … Never switch order mid-file."  Scan every stamp ONCE up front:
     a row whose 1st slash field > 12 PROVES DMY · a row whose 2nd field > 12 PROVES MDY.
   Both proofs present ⇒ the file contradicts itself ⇒ refuse (contradictory:true) rather than guess.
   Neither ⇒ genuinely ambiguous ⇒ fall back to the caller's preferDMY, unlocked.
   Pass the result into parseTimestamp as { preferDMY: r.dmy, dmyLocked: r.locked }.
   Only the two ambiguous vendor shapes are scanned (4a "HH:MM:SS D/M/Y" and 4c "D/M/Y HH:MM"); ISO and
   YYYY/MM/DD carry no ambiguity. */
  function resolveDMY(rawStamps, preferDMY) {
    var pref = preferDMY !== false,
      sawDMY = false,
      sawMDY = false;
    var RE_A = /^(\d{1,2}):(\d{2}):(\d{2})\s+(\d{1,2})\/(\d{1,2})\/(\d{4})$/; // 4a — O2Ring
    var RE_C = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/; // 4c — Welltory etc.
    var list = rawStamps || [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (typeof s !== 'string') continue;
      s = s.trim().replace(/^["']|["']$/g, '');
      var a = null,
        b = null;
      var mA = s.match(RE_A);
      var mC = mA ? null : s.match(RE_C);
      if (mA) {
        a = +mA[4];
        b = +mA[5];
      } else if (mC) {
        a = +mC[1];
        b = +mC[2];
      } else continue;
      if (a > 12) sawDMY = true;
      if (b > 12) sawMDY = true;
      if (sawDMY && sawMDY) break; // contradiction proven — no need to scan further
    }
    if (sawDMY && sawMDY) return { dmy: pref, locked: false, contradictory: true };
    if (sawDMY) return { dmy: true, locked: true, contradictory: false };
    if (sawMDY) return { dmy: false, locked: true, contradictory: false };
    return { dmy: pref, locked: false, contradictory: false };
  }

  // DEEP-AUDIT-II §12.3 — Clock Contract amendment. Date.UTC SILENTLY ROLLS out-of-range components
  // (month 13 → next January, day 45 → next month, 25:99 → +1 day 1 h 39 m), so a corrupt stamp used to
  // land on a plausible WRONG instant instead of an honest null. `_ckMk` builds the floating tMs ONLY if
  // every component is in range: the date must round-trip (rejects month>12, day>31, Feb 30, Apr 31…) and
  // the time must be 0–23 : 0–59 : 0–59 . 0–999. The ONE legitimate overflow is ISO-8601 `24:00:00`
  // (end-of-day) — normalized to next-day 00:00, NOT rejected (do not add a bare `h>23` guard). Returns
  // a number, or null on any out-of-range component (Clock §2.6 — a bad stamp is visible, never fabricated).
  // §1.2 — a backwards step smaller than this is DISORDER (duplicate/jittered row), not a midnight
  // wrap; a genuine wrap is ~23 h backwards. See the roll site in step 5 for why 1 s is not enough.
  var CK_ROLL_SLACK_MS = 43200000; // 12 h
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

  function parseTimestamp(raw, opts) {
    opts = opts || {};
    var preferDMY = opts.preferDMY !== false; // default true (O2Ring/Welltory exports are DMY)
    var dmyLocked = opts.dmyLocked === true; // set by resolveDMY — the order is proven for this file
    /* §1.1 — THE FILE CONTRADICTS ITSELF. `resolveDMY` detects this and returns `contradictory:true`,
       and the doc-comment above has always said "refuse rather than guess" — but the flag was computed
       and thrown away by every caller, so the file silently fell back to the caller's PREFERENCE. One
       anomalous row moved a proven-MDY O2Ring night 2026-06-12 → 2026-12-06, with the date, t0Ms,
       exportName(), the crossnight axis and the Integrator's date join all confidently wrong.
       We refuse the ROW, not the FILE: only the two AMBIGUOUS slash shapes (4a/4c) return null, because
       only they depend on the unresolvable order. An ISO, epoch, 14-digit or time-only stamp in the same
       file is not ambiguous and still parses. Punishing unambiguous rows for their neighbours' sins
       would be its own kind of dishonesty. */
    var dmyContradictory = opts.dmyContradictory === true;
    var anchor = _ckAnchorMs(opts.dateAnchorMs);
    if (raw == null) return null;
    if (typeof raw === 'number') return _ckNumEpoch(raw);
    var s = String(raw)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (!s) return null;
    var m;
    // 1. all-digits epoch: 10 digits of seconds or 13 of milliseconds. A run of 12 digits is a compact
    // stamp with no seconds: as an epoch, `202603010730` gives 1976. A run of 11 fits neither unit.
    if (/^(?:\d{10}|\d{13})$/.test(s)) return _ckNumEpoch(parseInt(s, 10));
    // 2. ISO-8601 WITH explicit zone (Z or ±HH:MM): zone authoritative, re-express as local wall clock
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?\s*(Z|[+-]\d{2}:?\d{2})$/);
    if (m) {
      var off = m[8] === 'Z' ? 0 : _ckZoneMin(m[8]);
      var _tz = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, m[7] ? +(m[7] + '00').slice(0, 3) : 0);
      return _tz == null ? null : { tMs: _tz, offsetMin: off };
    }
    // 3. ISO / "YYYY-MM-DD[ T]HH:MM[:SS][.sss]" NO zone → components verbatim (ms preserved)
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?$/);
    if (m) {
      var _ti = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, m[7] ? +(m[7] + '00').slice(0, 3) : 0);
      return _ti == null ? null : { tMs: _ti, offsetMin: null };
    }
    // 4a. "HH:MM:SS DD/MM/YYYY" | "HH:MM:SS MM/DD/YYYY" (O2Ring)
    m = s.match(/^(\d{1,2}):(\d{2}):(\d{2})\s+(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) {
      if (dmyContradictory) return null; // §1.1 — the file's day/month order is unresolvable; this SHAPE cannot be read
      var dm = _ckDMY(+m[4], +m[5], preferDMY, dmyLocked);
      if (!dm) return null; // row contradicts the file's proven order → honest null
      var _to = _ckMk(+m[6], dm.mo - 1, dm.d, +m[1], +m[2], +m[3]);
      return _to == null ? null : { tMs: _to, offsetMin: null };
    }
    // 4b. compact "YYYYMMDDHHMMSS" (14-digit, O2Ring filename embed)
    m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
    if (m) {
      var _tc = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      return _tc == null ? null : { tMs: _tc, offsetMin: null };
    }
    // 4c. "DD/MM/YYYY HH:MM[:SS]" | "MM/DD/YYYY HH:MM[:SS]" (Welltory etc.)
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      if (dmyContradictory) return null; // §1.1 — the file's day/month order is unresolvable; this SHAPE cannot be read
      var dm2 = _ckDMY(+m[1], +m[2], preferDMY, dmyLocked);
      if (!dm2) return null; // row contradicts the file's proven order → honest null
      var _tw = _ckMk(+m[3], dm2.mo - 1, dm2.d, +m[4], +m[5], m[6] ? +m[6] : 0);
      return _tw == null ? null : { tMs: _tw, offsetMin: null };
    }
    // 4d. "YYYY/MM/DD HH:MM[:SS]"
    m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      var _ty = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
      return _ty == null ? null : { tMs: _ty, offsetMin: null };
    }
    // 5. Time-only "HH:MM[:SS]" → combine with dateAnchorMs, monotonic roll-forward
    m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      if (anchor == null) return null; // never fabricate Jan-1-2000
      var d0 = new Date(anchor);
      var t = _ckMk(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate(), +m[1], +m[2], m[3] ? +m[3] : 0);
      if (t == null) return null; // §12.3 — an out-of-range time-only stamp (e.g. 25:99) → honest null
      if (opts.prevTMs != null && isFinite(opts.prevTMs)) {
        /* MIDNIGHT ROLL NEEDS REAL SLACK (DEEP-AUDIT-III §1.2). A bare `t < prevTMs` treats ANY
           backwards step as a midnight wrap, so ONE duplicated row turned a 120-minute night into a
           claimed 1560 minutes and collapsed SBII 13× — while start/end still read correctly and
           `clockNonMonotonic` stayed false, because OxyDex's guard only catches a NEGATIVE span.
           The two in-repo siblings (`oxydex-fusion.js:42`, `cpapdex-coimport.js:49`) use a 1-second
           tolerance, and the audit's own fix sketch proposed the same — but executing it disproved
           it: with −1 s only a 1-second blip is absorbed, and 2 s, 5 s, 60 s and 3600 s all still
           rolled a whole day. A real wrap is ~23 h backwards. The threshold therefore has to be a
           FRACTION OF A DAY, not a jitter allowance: roll only when the step back is larger than any
           plausible clock disorder within one recording. 12 h is the natural split — it is the
           largest backwards step that cannot be a wrap (a wrap is ≥ ~23 h) and the smallest that no
           duplicated/jittered row can reach. */
        while (t < opts.prevTMs - CK_ROLL_SLACK_MS) t += 86400000;
      }
      return { tMs: t, offsetMin: null };
    }
    // 6. Fallback — NEVER now(). A missing stamp stays visible (null).
    return null;
  }

  // ══════════════════════════════════════════════════════════════════════════════════════
  //  FILENAME STAMP — fileStamp()            (Clock Contract §4, anchor source (2))
  // ══════════════════════════════════════════════════════════════════════════════════════
  //  `YYYYMMDDHHMMSS` — or the Polar-Sensor-Logger split `YYYYMMDD_HHMMSS` — lifted out of a capture
  //  filename as floating wall-clock ms. §4 names the filename as anchor source (2), and until now no
  //  one owned it: six call sites had each grown a regex, and four of the six built the instant with a
  //  bare `Date.UTC` over digit slices. §2.7 forbids that, for the reason `oxydex-dsp.js` measured
  //  before it fixed its own two: `20261332999999` (month 13, day 32) rolls to a night dated
  //  2027-02-01, and `99999999999999` to 10007-06-07 — a fabricated date, read off a filename, with
  //  nothing flagged.
  //
  //  THREE rules, each one a defect the fleet already paid for:
  //   · SCAN FROM THE RIGHT. The stamp is the token before the stream tag. A device id can itself be
  //     14 digits (`Polar_H10_20250101000000_20260725225058_ECG.txt`), and a left-to-right search
  //     keys that file to a session eighteen months away instead of falling back to mtime
  //     (`capture-host/writers.py file_stamp`, audit F5). The JS twin of that bug ate an 8-digit
  //     serial as year 0292 (DEEP-AUDIT-II §10.5).
  //   · BOUND THE DIGIT RUN. A bare `/(\d{14})/` takes the first fourteen digits of a LONGER run, so
  //     a 15-digit id yields a stamp that is wrong by a decade and parses cleanly. Splitting the name
  //     on non-digits makes every candidate a MAXIMAL run, which is the rule stated directly: a stamp
  //     is fourteen digits with a non-digit on each side, never a window inside a longer number.
  //   · VALIDATE, then require a plausible year. The candidate goes through `parseTimestamp`'s 14-digit
  //     branch, so `_ckMk` refuses a date that does not round-trip; the year window then refuses the
  //     in-range-but-absurd ones, because `_ckMk` is perfectly happy with year 0292.
  //
  //  TWO LAYOUTS, one device, and the split one is load-bearing: the capture host writes the 14 digits
  //  contiguously (`..._20260610211539_PPG.txt`) and Polar Sensor Logger separates them
  //  (`..._20260610_211539_PPG.txt`). Reading only the contiguous form made every PSL file parse to
  //  `null` while its name still matched the device pattern, so the file was found and then dropped one
  //  line later — quieter than not matching at all, and worth 0 usable PSL nights (found 2026-08-18).
  //
  //  Returns `{ tMs, stamp }`, or `null` when the name carries no readable stamp. `null` means the
  //  filename cannot supply the anchor; the caller falls through to its own next source (§4) and never
  //  fabricates one.
  var CK_FSTAMP_MIN_YEAR = 1990, // below this a "stamp" is a serial or an id, not a capture date
    CK_FSTAMP_MAX_YEAR = 2099;
  function fileStamp(name) {
    var s = String(name == null ? '' : name);
    s = s.slice(s.lastIndexOf('/') + 1); // basename — a directory in the path may carry its own digits
    var parts = s.split(/\D+/); // maximal digit runs; the extension and every separator fall out with it
    for (var i = parts.length - 1; i >= 0; i--) {
      var cand = null;
      if (/^\d{14}$/.test(parts[i])) cand = parts[i];
      else if (/^\d{6}$/.test(parts[i]) && i > 0 && /^\d{8}$/.test(parts[i - 1])) cand = parts[i - 1] + parts[i];
      if (cand === null) continue;
      var y = +cand.slice(0, 4);
      if (y < CK_FSTAMP_MIN_YEAR || y > CK_FSTAMP_MAX_YEAR) continue; // keep scanning left, do not abort
      var p = parseTimestamp(cand);
      if (p) return { tMs: p.tMs, stamp: cand };
    }
    return null;
  }

  // ══════════════════════════════════════════════════════════════════════════════════════
  //  HOST-DISCIPLINED TIME AXIS — hostAxis()      (WEARABLE-HOST-AXIS-2026-08-02-BRIEF)
  // ══════════════════════════════════════════════════════════════════════════════════════
  //  Every Polar-Sensor-Logger / capture-host stream carries TWO clocks on EVERY row:
  //      col 0  "Phone timestamp"        — the capture HOST (vigil box: chrony local-stratum-1, 0.008 ppm)
  //      col 1  "sensor timestamp [ns]"  — the DEVICE's own crystal
  //  The nodes historically read the host stamp ONCE (to anchor t0Ms) and then rode the DEVICE
  //  crystal for the rest of the night — ppgdex `relSec = ns/1e9`, ecgdex `t0 + i/fs` with fs from
  //  the device's own ms column. That puts an uncorrected crystal on the EXPORTED axis while a
  //  disciplined clock sat unused in column 0 of every row.
  //
  //  Measured on 2026-07-26 by deciles of (host − device), with NO fitting of any kind:
  //      H10 ECG       −0.70 s over 434 min   −27 ppm, smooth
  //      Verity PPG    −0.34 s over 189 min   −30 ppm, smooth
  //      O2Ring PPG   −18.49 s over 190 min   NON-LINEAR — −3035 ppm decaying to −1622 ppm
  //  A counter reset was ruled out first (it would fake any global slope): the O2Ring ramp is
  //  smooth, so it is a genuine rate error — and because it is non-linear, NO single ppm and no
  //  linear fit describes it. That is why this interpolates a measured curve instead of fitting.
  //
  //  TWO properties of the correction, neither optional:
  //    • SLOW.   Its own slope is ~30 ppm (30 µs per second), so RR/PPI intervals keep the device's
  //      fine structure. The crystal is excellent at short scales; only its RATE is wrong. Correcting
  //      the rate must not disturb the intervals HRV is computed from.
  //    • ROBUST. Host stamps carry BLE delivery jitter (~0.1 s here — visible as the Verity's
  //      −0.15/−0.08/−0.26 wobble). Interpolating RAW anchors would inject that jitter straight into
  //      beat times, which for HRV is worse than the drift it fixes. A running median rejects it.
  //
  //  NO SPAN GATE HERE — and that is deliberate, because the sibling tool needed one. A ppm QUOTED
  //  from a short fragment is unreliable (dual-clock-rate.mjs measured the same H10 at −20.3 ppm over
  //  373 min and −65.8 ppm over 10.9 min), so that tool gates on span. This function is not quoting a
  //  rate: it INTERPOLATES the measured divergence, so the correction it applies is bounded by what it
  //  actually observed over that fragment. On a short H10 fragment the noise is ~12 ms; on a short
  //  O2Ring one the real error is ~3 s and very much worth removing. Gating on span would refuse
  //  exactly the case that needs it most. `ppm` is REPORTED for diagnosis — do not quote it from a
  //  short fragment without the span beside it.
  //
  //  ⚠ This does NOT claim the host is absolutely right. It places every device on ONE timebase, so
  //  they become mutually consistent; whether that timebase is itself correct is the host's business
  //  (0.008 ppm on the capture box — UNVERIFIED on phone captures, where the column is a real phone).
  //  Reported, never assumed: `maxStepMs` surfaces a genuine clock STEP smeared across one anchor gap
  //  (2026-07-26 carries a 1.90 s O2Ring step and a 3.22 s H10 one) rather than hiding it in a slope.
  //  Window CHOSEN BY MEASUREMENT, not taste — planted recovery against ±100 ms jitter over the real
  //  190 min / 2873-anchor O2Ring geometry (worst / rms residual, ms):
  //      win  9 → 77 / 36.3      win 21 → 57 / 18.7      win 41 → 168 / 16.5      win 81 → 245 / 24.8
  //  21 halves the jitter without over-smoothing; 41+ starts flattening the O2Ring's real curvature,
  //  which is the one thing this must follow. Step recovery is unaffected across the whole range.
  /* ── ALLAN DEVIATION, THE SPINE COPY (HOSTAXIS-STABILITY-2026-08-13-BRIEF) ─────────────────────────
     WHY IT LIVES HERE. `hostAxis` publishes a `ppm` with no statement of how far to trust it, and §7's
     rule "never quote a ppm without the span beside it" was enforced by prose plus one hand-picked
     threshold. Allan deviation is the standard answer — it says whether an error shrinks when you
     average longer, which a standard deviation CANNOT, because SD diverges for several of these noise
     types as N grows (NIST/Riley SP 1065).
     Promoted rather than copied: `ppgdex-dsp.js` had the only JS core and `ecgdex-dsp.js` had none, so
     giving each node its own would have made a fourth implementation. It sits in the spine for the same
     reason `parseTimestamp` does (§✅) — one definition, inlined everywhere, delegated to by name.
     `integrator-tch.js` deliberately keeps its own: different domain (frequency series, per-node
     three-cornered hat) and a different API. `capture-host/allan.py` is a different LANGUAGE lane and
     cannot be called from a bundle. All three are pinned to each other by cross-implementation tests.

     INPUT IS PHASE — a time-error series. For a physiological signal the only legitimate phase series
     is the DIFFERENCE between two observers of the same thing; intervals are a FREQUENCY series and a
     heart is not an oscillator with stationary noise. Here the input is the host-minus-device
     divergence, which is a phase series by construction. */
  var CK_ALLAN_MIN_TERMS = 8; // an estimate from a handful of terms is wider than the answer it gives
  /* Slope midpoints between the canonical exponents, and the SAME vocabulary as capture-host/allan.py
     `_NOISE`. Verbatim on purpose: two lanes naming one curve differently is a defect a reader cannot
     see. Drift is the open-ended top, so it is the fall-through — an edge no slope can fail would make
     that arm unreachable. */
  var CK_ALLAN_NOISE = [
    [-0.75, 'white/flicker-phase', 'jitter — averages away fast'],
    [-0.25, 'white-frequency', 'benign; averaging helps as √N'],
    [0.25, 'flicker-frequency', 'A FLOOR — more averaging buys nothing'],
    [0.75, 'random-walk-frequency', 'wanders; a longer fit is worse than a short one']
  ];
  function _ckAllanFromPhase(phaseMs, tau0Sec) {
    // PHASE → FRACTIONAL FREQUENCY: y[i] = (x[i+1] − x[i]) / tau0. The change of variable that makes
    // the overlapping-average form apply, and why this matches allan.py's second-difference form.
    var y = [],
      i;
    for (i = 1; i < phaseMs.length; i++) {
      var v = (phaseMs[i] - phaseMs[i - 1]) / tau0Sec;
      if (!isFinite(v)) return [];
      y.push(v);
    }
    var N = y.length;
    if (N < 3) return [];
    var pre = new Float64Array(N + 1);
    for (var j = 0; j < N; j++) pre[j + 1] = pre[j] + y[j];
    var out = [];
    for (var m = 1; 2 * m + 1 <= N; m *= 2) {
      var sum = 0,
        cnt = 0;
      for (i = 0; i + 2 * m <= N; i++) {
        var d = (pre[i + 2 * m] - pre[i + m]) / m - (pre[i + m] - pre[i]) / m;
        sum += d * d;
        cnt++;
      }
      if (cnt < CK_ALLAN_MIN_TERMS) break;
      out.push({ tau: m * tau0Sec, adev: Math.sqrt(sum / (2 * cnt)), n: cnt });
    }
    return out;
  }
  /* Log-log least squares, returning the slope AND ITS STANDARD ERROR.
     ⚠️ THE SE IS A LOWER BOUND, NOT AN ESTIMATE. Overlapping ADEV points are CORRELATED — adjacent τ
     are computed from largely the same samples — while OLS assumes independent residuals. So the true
     uncertainty is wider than this. Do NOT tighten the 1.96 multiplier below to 1 SE believing that is
     the more rigorous choice; it is the less rigorous one. */
  function _ckAllanSlope(points) {
    var pts = [],
      i;
    for (i = 0; i < (points || []).length; i++) if (points[i].adev > 0 && points[i].tau > 0) pts.push(points[i]);
    if (pts.length < 3) return null; // two points fit any line and cannot be checked
    var xs = [],
      ys = [];
    for (i = 0; i < pts.length; i++) {
      xs.push(Math.log(pts[i].tau) / Math.LN10);
      ys.push(Math.log(pts[i].adev) / Math.LN10);
    }
    var k = xs.length,
      mx = 0,
      my = 0;
    for (i = 0; i < k; i++) {
      mx += xs[i];
      my += ys[i];
    }
    mx /= k;
    my /= k;
    var sxx = 0,
      sxy = 0;
    for (i = 0; i < k; i++) {
      sxx += (xs[i] - mx) * (xs[i] - mx);
      sxy += (xs[i] - mx) * (ys[i] - my);
    }
    if (!(sxx > 0) || k < 3) return null;
    var b = sxy / sxx,
      a = my - b * mx,
      ss = 0;
    for (i = 0; i < k; i++) {
      var e = ys[i] - (a + b * xs[i]);
      ss += e * e;
    }
    return { slope: b, se: Math.sqrt(ss / (k - 2) / sxx), nTau: k };
  }
  /* NAME THE NOISE TYPE — OR REFUSE TO. A strict `<` against a POINT ESTIMATE assigns a type the data
     may not support: −0.7501 and −0.7500 sit either side of a boundary while printing identically, and
     the `meaning` string flips between "averages away" and "helps as √N" — the field a consumer
     branches on. So when a boundary lies within 1.96 SE the type is NOT named.
     `noise: null`, never a string like 'ambiguous': a truthy sentinel passes the guard everyone writes
     (`if (noise) …`), which would reintroduce the bug inside its own fix.
     ⚠️ 1.96 SE IS A DELIBERATE STAND-IN, AND THE REASON IS WORTH KEEPING. The textbook treatment is
     Riley/SP-1065 equivalent degrees of freedom, but EDF is a function of THE NOISE TYPE — so computing
     a confidence interval in order to DECIDE the noise type is circular exactly at a boundary. The
     honest forms are to iterate (assume a type → EDF → re-classify) or to test under each candidate;
     near a boundary the iteration is least likely to settle, and a classification that does not
     converge is the same finding as a CI that straddles. So this reaches the same verdict where it
     matters. Anyone implementing EDF properly must handle that circularity before claiming more. */
  /* `nTau` travels WITH the classification, not only beside it. A perfect fit on 3 taus and one on 12
     both yield se 0 and are very different evidence — the SE divides by k−2, so three points lie on a
     line far more easily than twelve. `stability` publishes `taus` at its own level, but a consumer
     holding only this dict could not tell them apart, which is the rename problem one FIELD short
     rather than one LAYER short. */
  function _ckClassifyAllan(sl, se, nTau) {
    if (sl == null || !isFinite(sl)) return null; // an unknown is not a noise type
    var i,
      edges = [];
    for (i = 0; i < CK_ALLAN_NOISE.length; i++) edges.push(CK_ALLAN_NOISE[i][0]);
    /* se === 0 and se == null both skip the refusal — a DECISION, not a fall-through, and the record
       keeps them apart (`slopeSE` is 0 vs null/undefined). No SE supplied ⇒ the pre-SE contract, since
       refusing would break every existing caller over a distinction it never asked about. An SE of
       exactly 0 ⇒ the log-log points fall exactly on a line (reachable: a noiseless τ⁻¹ series returns
       exactly 0), and a perfect fit is the one case where the exponent IS known exactly.
       ⚠️ Do not read 0 as "measured and perfectly certain" on real data: residuals are never exactly
       zero for a capture, so 0 means a degenerate or synthetic input — and the SE is a LOWER bound
       regardless. Published so a reader can tell which they got. */
    // `se > 0` alone: null/undefined/NaN all compare false, so the isFinite guard was redundant — and
    // its `> 0` → `>= 0` mutant is EQUIVALENT (at se === 0 the product is 0 either way), i.e. a guard
    // nothing could observe being wrong. Kept identical to the Python twin.
    var half = se > 0 ? 1.96 * se : 0;
    var straddled = [];
    for (i = 0; i < edges.length; i++) if (sl - half < edges[i] && edges[i] < sl + half) straddled.push(edges[i]);
    var name = null,
      meaning = null;
    for (i = 0; i < CK_ALLAN_NOISE.length; i++) {
      if (sl < CK_ALLAN_NOISE[i][0]) {
        name = CK_ALLAN_NOISE[i][1];
        meaning = CK_ALLAN_NOISE[i][2];
        break;
      }
    }
    if (name == null) {
      name = 'drift';
      meaning = 'deterministic — fit and remove it, never average through it';
    }
    if (straddled.length) {
      // The two types the data cannot separate, so a reader sees WHAT is undecided rather than a blank.
      var cands = [];
      for (i = 0; i < CK_ALLAN_NOISE.length; i++) {
        var lo = i === 0 ? -Infinity : CK_ALLAN_NOISE[i - 1][0];
        if (sl - half < CK_ALLAN_NOISE[i][0] && sl + half > lo) cands.push(CK_ALLAN_NOISE[i][1]);
      }
      if (sl + half > 0.75) cands.push('drift');
      return {
        slope: sl, // UNROUNDED — rounding in the DATA is what made the boundary case invisible
        slopeSE: se,
        nTau: nTau == null ? null : nTau,
        noise: null,
        candidates: cands,
        meaning: 'the slope sits within 1.96 SE of a category boundary — the noise TYPE is not supported by this fit; branch on `slope`, not on a label'
      };
    }
    return { slope: sl, slopeSE: se, nTau: nTau == null ? null : nTau, noise: name, candidates: null, meaning: meaning };
  }

  var CK_AXIS_WIN = 21; // running-median width in anchors; odd so the median is a real sample
  var CK_AXIS_MAX_PPM = 50000; // 5 % — refusal bound, see the plausibility check in hostAxis()
  /* Twice the 1 ms phone-stamp quantum. A residual spread at or below this means the host column is
     the device column rounded, not a second clock — see the measurement in hostAxis(). */
  var CK_AXIS_INERT_MS = 2;
  /* A DEVICE WHOSE AXIS WAS DRAWN IS NOT A SECOND CLOCK — and `spreadMs` alone cannot see it.
     `independent` was `spreadMs > CK_AXIS_INERT_MS`, which detects the OPPOSITE of what it must for a
     drawn axis: a counter synthesised as `index × an assumed rate` at 1 s granularity produces a HUGE
     residual spread (22,335 ms measured on a real O2Ring segment), so the coarser the fabrication the
     more "independent" it read. Measured 2026-08-14 on the O2Ring's monotonic run: `ok:true`,
     `ppm = 2765.5`, `independent:true` — a confident rate for a device with no oscillator, consumed
     downstream by pat-gate.js, ecgdex-dsp.js's fs correction and integrator-dsp.js's skew decision.
     The discriminator that DOES separate them is the concentration of the device's inter-sample
     deltas. Measured over 381 arrival sidecars on the box tree:
         real clock streams (356)  modal-delta share  max  56.00 %   (Verity ppg; H10 ecg 40.79 %)
         DRAWN streams      (25)   modal-delta share  min  79.04 %   (O2Ring counter, Verity ppi)
     Nothing lands between. 0.67 sits in that gap — ~1.2× above the highest real and ~1.2× below the
     lowest drawn — and gives 0/25 missed with 0/356 false positives. It is a property of the DATA,
     like CK_AXIS_INERT_MS, not a tuned knob.
     ⚠ The pre-existing ≥99 % drawn test (ppgdex-dsp) MISSES 5 of those 25 — a drawn axis is only
     ~100 % concentrated when nothing interrupts it; one counter reset, a repeated stamp or a doubled
     delta drops a genuinely fabricated stream to 79 %. Do not raise this back toward 99 %. */
  var CK_AXIS_DRAWN_SHARE = 0.67;
  /* A COUNTER WHOSE PERIOD IS NO WHOLE NUMBER OF NANOSECONDS has no single delta. `round(i × 1e9/130)`
     gives two values 1 ns apart, and the subtraction in float milliseconds splits each of them again:
     a pure counter at 130 Hz then reads a share as low as 0.24. So a second share counts the deltas on the
     nanosecond grid, with the larger of the two adjacent values added to the top one. It has its own
     limit, because the grid also joins values that a real clock keeps apart.
     THE SOURCE: two runs of 2026-12-22 on the archive of the capture box, nights to 2026-08-24. One gave
     each ECG, PPG and ACC export of 0.5 to 30 MB (1911 files) to `parseECG`, `parsePPG` and
     `parseSensorXYZ` and read the anchors that reached `hostAxis`. The other read the arrival sidecars
     (streams with 50 deltas or more). The two scripts were scratch files and are not in the repository.
     Measured over 1898 anchor axes of the parsers (20 deltas or more; the other 13 files gave no such axis):
         chest strap and wrist optical (1771)  grid share  max  0.607
         ring finger-optical            (127)  25 at 0.882 or more, 4 at 0.517 to 0.786, 98 below 0.50
     and over 1284 streams of 1270 arrival sidecars with a real clock: max 0.714. The first share finds
     6 of those 25.
     0.85 lies between 0.786 and 0.882. The 4 ring axes in the middle hold 28 to 62 deltas and stay
     unjudged: too few deltas to tell a counter with resets from a clock.
     THE LIMIT OF THE GRID: it needs a float step far below 1 ns. An axis with a small origin has one. At
     8.5e11 ms (device time counted from the year 2000) the step is 122 ns, so each delta moves by up to
     that much and the count on the grid spreads. Pure counters there read 0.54 to 0.846, by their
     period, and stay unjudged. That is a counter not found, and never a clock called drawn. */
  var CK_AXIS_DRAWN_GRID_SHARE = 0.85;
  /* The table above holds axes with 20 deltas or more, so the grid share judges no shorter one. */
  var CK_AXIS_DRAWN_GRID_MIN = 20;

  function _ckMedian(v) {
    var s = v.slice().sort(function (a, b) {
      return a - b;
    });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /* DEVICE TIME AT A FRACTIONAL ANCHOR INDEX, by linear interpolation between the two anchors it
     falls between. `hostAxis` needs it because a running median's CLAMPED end window has its centre
     between two anchors, and the anchors are not evenly spaced. It reads the real `pts[].d` rather
     than assuming a spacing. Out of range it clamps, which is what an end window needs. */
  function _ckDevAtIdx(pts, c) {
    var n = pts.length;
    if (!(c > 0)) return pts[0].d;
    if (c >= n - 1) return pts[n - 1].d;
    var i = Math.floor(c);
    return pts[i].d + (pts[i + 1].d - pts[i].d) * (c - i);
  }

  /* anchors: [{ devMs, hostMs }, …] — BOTH relative to the same first row, in device order.
     Returns { ok, correctionAt(devMs) → ms to ADD to the device axis (null for a NaN query), n, maxStepMs, rawMaxStepMs,
     totalMs, ppm }.
     ok:false ⇒ caller keeps the raw device axis (honest: no correction beats a fabricated one).
     A refusal on a device epoch change also carries { epochStepMs, epochAtDevMs, epochHostStepMs,
     ppmExEpoch }, so the caller can re-anchor on the seam. */
  /* ∅ A1 (Tern batch 123 · row `2026-12-03-clock-hostaxis-casts-a-blank-host-stamp-to-zero`) —
     THE LOOP BELOW READ BOTH ANCHOR FIELDS WITH `Number`, and `Number(null)`, `Number('')` and
     `Number(false)` are each 0 and finite. A blank host cell therefore became an anchor at host
     zero: over 11 anchors with the first host stamp blank the axis published `ppm:25000` and a
     1000 ms correction at the origin, under the ±CK_AXIS_MAX_PPM refusal. `undefined` already
     skipped the row, because `Number(undefined)` is NaN, so this gives every other spelling of
     absence the one treatment. A numeric string still reads: a filled cell is a measurement, and
     only an empty one is an absence. */
  function _ckAxisMs(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    var t = v.trim();
    if (!t) return null;
    var num = Number(t);
    return isFinite(num) ? num : null;
  }
  function hostAxis(anchors, opts) {
    opts = opts || {};
    var win = opts.window > 0 ? opts.window | 0 : CK_AXIS_WIN;
    var pts = [];
    var nAbsent = 0;
    for (var i = 0; i < (anchors ? anchors.length : 0); i++) {
      var a = anchors[i];
      if (!a) {
        nAbsent++;
        continue;
      }
      var d = _ckAxisMs(a.devMs),
        h = _ckAxisMs(a.hostMs);
      if (d == null || h == null) {
        nAbsent++;
        continue;
      }
      pts.push({ d: d, r: h - d });
    }
    /* ∅ This refusal sits ABOVE the fold scan, so nothing counted a repeat or a contradiction. Both
       counts are null here: a 0 states that the scan ran and found none. */
    if (pts.length < 3) return { ok: false, reason: 'need ≥3 host anchors, got ' + pts.length, n: pts.length, nAnchorsAbsent: nAbsent, nDeviceRepeats: null, nDeviceContradictions: null };
    pts.sort(function (x, y) {
      return x.d - y.d;
    });
    /* ∅ A2 (Tern batch 123 · row `2026-12-03-clock-hostaxis-reads-a-zero-device-stamp-as-time`) —
       A PLACEHOLDER IN THE DEVICE COLUMN IS INDISTINGUISHABLE FROM A DEVICE TIME BY VALUE, and the
       first anchor of a relative axis legitimately carries 0, so no value test belongs here. The
       tell is a REPEATED device stamp: one stray 0 among 120 real stamps sorts to the front, takes
       the origin from the true first row, and moved the published rate from −61.005 to −93.607 ppm
       — a 53 % move. Two rows that name ONE device instant with TWO host instants contradict each
       other, and nothing here can say which one is the clock, so both go and the count travels out.
       A repeated row that AGREES with itself loses only its copy.

       ⚠ THIS SCAN READS A ROW, AND THE ZERO-SPAN REFUSAL BELOW READS THE WHOLE COLUMN. A device
       column that never ticks is one repeated stamp from end to end, and collapsing it here would
       leave an anchor shortfall where the caller is owed `device axis has zero span` — the stuck
       clock, named. So the scan steps aside when the sorted column holds ONE value, and the refusal
       three blocks down keeps its own reason. Measured: without this guard 7 legs of the suite read
       a borrowed reason, and `§∅ a column that never ticks` reported a `device` timebase. */
    var nRepeat = 0,
      nContradict = 0;
    var oneValueColumn = pts[0].d === pts[pts.length - 1].d;
    for (var g0 = 0; !oneValueColumn && g0 < pts.length; ) {
      var g1 = g0 + 1;
      while (g1 < pts.length && pts[g1].d === pts[g0].d) g1++;
      if (g1 - g0 === 1) {
        g0 = g1;
        continue;
      }
      var agree = true;
      for (var q = g0 + 1; q < g1; q++) {
        if (pts[q].r !== pts[g0].r) agree = false;
      }
      if (agree) {
        nRepeat += g1 - g0 - 1;
        pts.splice(g0 + 1, g1 - g0 - 1);
        g0++;
        continue;
      }
      nContradict += g1 - g0;
      pts.splice(g0, g1 - g0);
    }
    if (pts.length < 3) {
      return {
        ok: false,
        reason:
          'need ≥3 host anchors on distinct device stamps, got ' +
          pts.length +
          ' (' +
          nAbsent +
          ' row(s) with an absent field, ' +
          nRepeat +
          ' repeated row(s), ' +
          nContradict +
          ' contradicting row(s))',
        n: pts.length,
        nAnchorsAbsent: nAbsent,
        nDeviceRepeats: nRepeat,
        nDeviceContradictions: nContradict
      };
    }
    /* Divergence is measured RELATIVE to the first anchor: the node has already anchored t0Ms there,
       and an absolute offset here would double-count it.
       ⚠ This comment used to add "so the correction must be 0 at the start and grow". IT IS NOT 0 —
       measured, and now stated in CLAUDE.md §7. The running median's clamped window pulls each end
       INWARD by exactly ⌊win/2⌋/2 = 5 anchors' worth of drift, so `correctionAt(firstAnchor)` is that
       bias and `ppm` under-read by 1 − 5/(n−1): 12.5 % at n=41, 0.17 % on the real 2873-anchor
       O2Ring geometry. ⚠ Past tense since 2026-11-16: the `ppm` block below divides the END-TO-END
       median read by the distance between the two end windows' centres, which removes that factor
       exactly wherever n > win. It still binds `correctionAt(firstAnchor)`, which is not 0, and it
       still binds `ppm` in the `'single-window'` arm. Read `ppmEstimator` to know which. Subtracting r0 sets the ORIGIN of the measurement, which is what this line does; it
       does not make the smoothed series start at zero. (Found by `tools/guarantees.mjs` — the promise
       was both ungated and false.) */
    var r0 = pts[0].r;
    var n = pts.length;
    var sm = new Array(n);
    for (var k = 0; k < n; k++) {
      var lo = k - (win >> 1),
        hi = k + (win >> 1);
      if (lo < 0) lo = 0;
      if (hi > n - 1) hi = n - 1;
      var w = [];
      for (var j = lo; j <= hi; j++) w.push(pts[j].r - r0);
      sm[k] = _ckMedian(w);
    }
    var maxStep = 0;
    /* THE SAME MAXIMUM OVER THE RAW DIVERGENCE, carried beside the smoothed one. Measured
       2026-11-03 by `tools/wild-anchor-census.mjs` over the consolidated corpus: of 1547 distinct
       ACCEPTED axes, 331 carry a raw adjacent step over 1000 ms, and 287 of those publish a
       `maxStepMs` under a tenth of it; 248 publish exactly 0. The worst reads a raw step of 50368 ms
       against a published 99.94 ms. The mechanism is the width-21 running median doing its job. On a
       FLAT divergence carrying ONE wild +3000 ms anchor, `maxStepMs` reads exactly 0 at n = 3, 5, 10,
       20, 21, 22, 30, 41 and 60, and `stackJitterMs` (a half-IQR) reads 0 from n = 10 up. Add a drift
       ramp and the two published numbers do not reach the anchor either: a 1000 ms/190 min ramp at
       n = 41 reads `maxStepMs` 50 ms against a raw step of 3025 ms, where the clean ramp reads 25 ms.
       So the smoothed step sizes the DRIFT and never the anchor, both published statistics are blind
       to a lone wild anchor BY CONSTRUCTION, and a consumer had nothing to read instead. */
    var rawMaxStep = 0,
      rawStepAt = null,
      rawStepIdx = null;
    for (var s = 1; s < n; s++) {
      var st = Math.abs(sm[s] - sm[s - 1]);
      if (st > maxStep) maxStep = st;
      var rst = Math.abs(pts[s].r - pts[s - 1].r);
      if (rst > rawMaxStep) {
        rawMaxStep = rst;
        rawStepAt = pts[s].d;
        rawStepIdx = s;
      }
    }
    var span = pts[n - 1].d - pts[0].d;
    /* A ZERO DEVICE SPAN IS NOT A CLOCK, AND A RATE OVER IT IS NOT 0 — refuse. This line used to read
       `span > 0 ? … : 0`, which is the fabricated zero of CLAUDE.md §∅ at the rate: every anchor's
       device stamp identical (the 50 `inapplicable` streams of `known-clock-recovery blindScore`, a
       device column that was never a counter) came back `ok:true, ppm:0, independent:true` — the
       spread gate is inert here because the HOST wanders, so the axis read as two agreeing clocks
       and a caller reading `hostAxis` alone spent it as a second clock (residue
       2026-09-02-hostaxis-accepts-drawn-axis). Same shape as the ±CK_AXIS_MAX_PPM refusal below and
       the ≥3-anchor one above: when the input cannot be a rate, the answer is no rate, never 0.
       ⚠ Deliberately NARROW. The general drawn case (a uniform counter with span > 0) is still
       admitted and published as `deviceDrawn` — gating on it was tried and reverted (a synthetic
       fixture's `devMs = i * 1000` is a legitimate uniform axis), and consumer migration is its own
       row. Zero span has no such legitimate reading: no fixture, synthetic or real, is a clock that
       never ticks. */
    if (!(span > 0)) {
      return { ok: false, reason: 'device axis has zero span across ' + n + ' anchors — the device column is not a clock, so there is no rate to measure', n: n, spanMs: span };
    }
    /* THE RATE IS READ END TO END OVER THE MEDIANS, OVER THE DISTANCE THOSE MEDIANS ACTUALLY SPAN.
       This line used to read `sm[n - 1] / span`, and that form carried a DETERMINISTIC SCALE ERROR.
       Every `sm[k]` is a median of `r_j − r0`, so the old numerator measured drift from the raw first
       anchor out to the centre of the clamped LAST window, which sits ⌊win/2⌋/2 = 5 anchors short of
       the end, while the denominator was the full `span` of n−1 anchors. The block at `r0` above
       states that under-read as 1 − 5/(n−1) and nothing corrected it.
       MEASURED 2026-11-16 THROUGH THIS FUNCTION, zero jitter, a PLANTED 50 ppm at 4 s spacing, so the
       only term left is the clamp geometry:
         n      16      22      31      41     101     451
         old 33.333  38.095  41.667  43.750  47.500  49.444   ← exactly 50·(n−1−5)/(n−1)
         new 33.333  50.000  50.000  50.000  50.000  50.000
       The old column reproduces the documented factor to three decimals at every n, and the new
       column recovers the plant EXACTLY wherever the end-to-end arm runs. Two changes do that
       together, and neither works alone. The numerator becomes `sm[n-1] − sm[0]`, which cancels `r0`
       and spends two medians instead of one median and one raw sample. The denominator becomes
       `effSpan`, the device time between the two end windows' CENTRES, read off the real anchor times
       by `_ckDevAtIdx` and never an assumed spacing. ⚠ Cancelling `r0` ALONE makes the near end
       suffer the clamp too, so the drift then spans n−1−10 anchors against a span of n−1 and the
       under-read DOUBLES: dividing the new numerator by `span` reads 31.90 at n=31, 44.46 at n=101
       and 48.77 at n=451 against the same plant, worse than the form it replaces.
       WHAT IT COSTS. Measured the same day, 400 draws of uniform ±5 ms jitter at 4 s spacing against
       a planted 2000 ppm, which is large enough against the jitter for the drift to be resolvable:
         span     n     old mean ± SE      old sd    new mean ± SE     new sd
          120 s   31    1687.2 ± 1.20       24.0     2000.2 ± 2.50      49.9
          400 s  101    1906.2 ± 0.36        7.2     2000.1 ± 0.56      11.3
         1800 s  451    1979.2 ± 0.08        1.6     2000.0 ± 0.12       2.3
       The new form sits on the plant at every span and the old sits 1.0 % to 16 % below it. The new
       form also carries 1.4× to 2.1× the standard deviation, because the baseline shrinks from n−1
       to n−1−10 anchors and a second median brings its own noise. By root-mean-square error against
       the plant the new form still wins by 6× to 9× (49.9 against 313.7 at n=31, 11.3 against 94.1 at
       n=101, 2.3 against 20.9 at n=451), so this trades a small amount of spread for a bias that no
       averaging removes. ⚠ A READER SIZING THE SPREAD MUST NOT USE A 50 ppm PLANT: over 60 s at 4 s
       spacing a 50 ppm drift is 3 ms against ±5 ms of jitter, so neither form measures anything there
       and both read noise. That is a separate defect — `ok` is true over an unresolvable rate — and
       this block does not touch it.
       ⚠ RESIDUE ROW `2026-11-16-host-axis-rate-reads-against-the-first-raw-anchor` names `r0` as the
       mechanism and says a short recording reads HIGH. The bias is real and the row found it. The
       mechanism is the clamp geometry rather than `r0`'s jitter, which is zero-mean and cannot lean,
       and the lean is LOW rather than high. Cancelling `r0` is still the right first half, because it
       is what lets the denominator shrink to match.
       ∅ AND THE REPAIR CANNOT RUN ON ITS OWN AT SMALL n. When the window covers the whole series
       (n ≤ win), every `sm[k]` is the median of the SAME set, `sm[n-1] − sm[0]` is exactly 0, and
       both end windows share one centre so `effSpan` is 0 too. Measured at 4 s spacing: the bare
       end-to-end form reads 0.00 ppm at n = 3, 5 and 10. That is the fabricated zero of CLAUDE.md §∅,
       and it is not harmless here, because `ppm` feeds the ±CK_AXIS_MAX_PPM refusal below: a ns
       column read as ms reads 5.0e11 ppm today at n = 3 and n = 10 and is REFUSED, and under the bare
       repair it reads 0 and is ACCEPTED — residue `2026-09-02-hostaxis-accepts-drawn-axis` rebuilt.
       So the end-to-end read runs only where the two end windows differ, and below that the function
       keeps the estimator it has always published, unchanged. Verified through this function after
       the guard: the refusal fires at n = 3, 5, 10, 21, 22 and 60 on that ns column, and no arm
       publishes a 0. `ppmEstimator` names which arm ran, because the number alone cannot say and the
       two arms carry neither the same bias nor the same spread. */
    var _ckWinC0 = Math.min(n - 1, win >> 1) / 2;
    var _ckWinC1 = (Math.max(0, n - 1 - (win >> 1)) + (n - 1)) / 2;
    var effSpan = _ckDevAtIdx(pts, _ckWinC1) - _ckDevAtIdx(pts, _ckWinC0);
    var ppmEstimator = n > win && effSpan > 0 ? 'end-to-end-median' : 'single-window';
    var ppm = (ppmEstimator === 'end-to-end-median' ? (sm[n - 1] - sm[0]) / effSpan : sm[n - 1] / span) * 1e6;
    /* IS THERE ACTUALLY A SECOND CLOCK HERE? (PAT-NO-VALID-ANCHOR §10, last item.)
       A ppm of ~0 has two completely different meanings and this function used to report them
       identically: (a) two INDEPENDENT clocks that happen to agree — the good case, and (b) the host
       column is not an independent clock at all, because the capture app derived it from the device
       stamp. Under (b) a ~0 ppm is not a measurement of agreement; it is the absence of a measurement,
       and a consumer that reads `ok: true, ppm: 0` cannot tell which it got.

       The discriminator is the SPREAD of the residual, not its slope. Measured over both capture trees:

         box / capture-host   82 files   spread  min 101.89 ms · median 425 ms · max 5124 ms
         phone tree          104 files   spread  min   0.13 ms · median   1.00 ms · max    1.00 ms

       The phone tree's MAXIMUM is exactly 1.00 ms — the resolution of the phone's own timestamp. Its
       host column is the device time rounded to the millisecond, so the residual cannot exceed one
       quantum, and no file in either tree lands between 1.00 and 101.89 ms. The bound below is set at
       twice the stamp quantum: 2× the largest inert spread observed, and 50× below the smallest real
       one. It is a property of the DATA (a host that adds nothing beyond rounding), not a tuned
       threshold, which is why it is stated as a multiple of the quantum rather than a bare number.

       Reported ADDITIVELY: `ok` and `ppm` are untouched, so every existing consumer behaves exactly as
       before. A node that wants to know whether its axis was disciplined by a real second clock now
       has something to read instead of inferring it from a number that cannot carry the distinction. */
    var rMin = Infinity,
      rMax = -Infinity;
    for (var q = 0; q < n; q++) {
      var rv = pts[q].r - r0;
      if (rv < rMin) rMin = rv;
      if (rv > rMax) rMax = rv;
    }
    var spreadMs = rMax - rMin;
    /* Is the DEVICE column a clock at all? (See CK_AXIS_DRAWN_SHARE.) Concentration of the device's
       own inter-sample deltas — computed from the anchors already in hand, no extra input. */
    var _dTally = Object.create(null),
      _nsTally = Object.create(null),
      _dTotal = 0,
      _dTop = 0;
    for (var dq = 1; dq < n; dq++) {
      var dk = String(pts[dq].d - pts[dq - 1].d);
      var dc = (_dTally[dk] = (_dTally[dk] || 0) + 1);
      _dTotal++;
      if (dc > _dTop) _dTop = dc;
      var nk = Math.round((pts[dq].d - pts[dq - 1].d) * 1e6);
      _nsTally[nk] = (_nsTally[nk] || 0) + 1; // absence-ok: a count starts at zero
    }
    var _nsTop = 0;
    for (var gk in _nsTally) {
      var gc = _nsTally[gk] + Math.max(_nsTally[+gk - 1] || 0, _nsTally[+gk + 1] || 0); // absence-ok: an unseen delta has the count zero
      if (gc > _nsTop) _nsTop = gc;
    }
    var drawnShare = _dTotal > 0 ? _dTop / _dTotal : 0;
    var drawnGridShare = _dTotal > 0 ? _nsTop / _dTotal : 0;
    var _drawnByShare = drawnShare >= CK_AXIS_DRAWN_SHARE;
    var deviceDrawn = _dTotal > 0 && (_drawnByShare || (_dTotal >= CK_AXIS_DRAWN_GRID_MIN && drawnGridShare >= CK_AXIS_DRAWN_GRID_SHARE));
    /* `deviceDrawn` is published ADDITIVELY and does NOT gate `independent` — the same discipline the
       spread flag itself shipped under ("ok and ppm are untouched, so every existing consumer behaves
       exactly as before"). Folding it in was tried and reverted: a SYNTHETIC fixture legitimately uses
       a uniform device axis (`devMs = i * 1000`), which is by construction indistinguishable from a
       fabricated one, so gating on it reds 11 assertions including ECGDex's planted-drift recovery —
       a real feature, not a fixture nit. The detector is right about real data (381 files, perfect
       separation) and wrong to be load-bearing here, because a test fixture is not a recording.
       ⚠ CONSEQUENCE, split because its two halves no longer agree: `independent` is STILL true
       for a drawn O2Ring axis, and that half is the additive discipline above rather than a hole.
       The CONSUMER half has MOVED, each node to the remedy its own §7 position allows — measured
       2026-10-18 on 16a5a96f5: `ecgdex-dsp.js` RELABELS (`ecgAxisDrawn` → `timingSource:'host'`,
       8 `deviceDrawn` sites), because §7 lets a drawn axis be PLACED on a host timeline and a
       refusal would leave every sample on the assumed rate — strictly worse (residue
       2026-09-05-drawn-remedy-is-relabel-not-refuse); `integrator-dsp.js` REFUSES on it
       (`deviceDrawn !== true`, 3 sites); `pat-gate.js` carries no `deviceDrawn` site and refuses earlier, on
       `timingSource === 'none'`. A node adopting `deviceDrawn` re-cuts its own fixtures to a
       realistic device axis first. The migration table is KNOWN-CLOCK-ADVERSARIAL-CAPTURE
       §Findings (corrected 2026-09-27, #3172); the suite's `clock · drawn-axis · source-scan`
       group keeps the TOOL spenders honest, and residue
       2026-10-12-clock-js-names-two-migrated-drawn-consumers-as-live records what this sentence
       used to overstate. */
    var independent = spreadMs > CK_AXIS_INERT_MS;
    /* PLAUSIBILITY BOUND — refuse, never "correct", an implausible rate. Caught by the ECGDex §4.3
       fixture, whose synthetic ms column advances at 2× its host stamps: unbounded, that is a −500000
       ppm "correction" that doubled fs from 130 to 259.9. A device crystal is wrong by ppm; the worst
       REAL one in this corpus is the O2Ring at −3035 ppm, which this admits with 16× headroom. Beyond
       5 % the two columns are not the two clocks we think they are — a misparse, a unit mismatch, a
       shifted column, or a device epoch change INSIDE one stream — and applying it would fabricate a
       timebase. §2.6's rule, one level up: when the input cannot be trusted the answer is "no
       correction", not a confident wrong one. */
    if (!(Math.abs(ppm) <= CK_AXIS_MAX_PPM)) {
      /* WHICH OF THE FOUR CAUSES? The first three are properties of the COLUMNS and the fourth is a
         property of the RECORDING, and until now this branch named the columns for all four. Measured
         2026-11-04 on one archived ECG stream: its first 45260 rows carry a device counter 7.84 years
         below the rest of the same file, the counter never steps BACKWARD so every monotonic check
         passes, and this refusal read -999914 ppm and reported that the columns are probably not host
         and device. They are exactly host and device. §7 already names the shape — "a resync is a
         change of clock" — so the diagnosis existed and the refusal could not reach it.

         THE DISCRIMINATOR IS CONCENTRATION, and it needs no new threshold. A rate error is UNIFORM:
         it spreads divergence across every interval, so dropping any one interval leaves the rest of
         it behind. An epoch change is ONE interval. So drop the single worst adjacent step from the
         raw divergence and re-measure against this function's OWN bound — a misparse or a unit
         mismatch is still implausible without that step, and a seam is not. `CK_AXIS_MAX_PPM` is
         therefore the criterion on both sides of the test, pre-stated (§🧾) rather than fitted here.
         Worked: a ns column read as ms diverges 1e6 ppm across EVERY interval, so dropping one of
         (n-1) of them still reads 1e6 * (1 - 1/(n-1)) ppm, over the bound for every n this function
         admits. The seam case drops to the night's real drift.

         The second condition states the MECHANISM, also without a tuned number: through a real
         interval both clocks advance together, so a dropout keeps the device step near the host step.
         An epoch change is a device advance the host does not corroborate, and the unaccounted part
         exceeds the host's own elapsed time over that interval. No crystal inside ±5 % can do that.

         ⚠ STILL A REFUSAL. The rate is unusable either way and `ok` stays false, exactly as §7
         requires: the bound "guards the RATE, not the AXIS". What changes is that the caller now
         learns WHERE the seam sits (`epochAtDevMs`) and how large it is, which is what a node needs
         to re-anchor — §7 puts step detection and re-anchoring on the axis, not in here.
         ⚠ TWO seams defeat it: dropping one leaves the other, the residual stays implausible, and
         this falls back to the column reason. That is today's answer, so the branch is no worse
         there, and a multi-seam split belongs with the node that owns the re-anchoring. */
      var epPpm = null,
        epStep = null,
        epHostStep = null;
      if (rawStepIdx != null) {
        var epPrev = pts[rawStepIdx - 1],
          epHere = pts[rawStepIdx];
        epHostStep = epHere.d + epHere.r - (epPrev.d + epPrev.r);
        epStep = epHere.d - epPrev.d - epHostStep;
        epPpm = ((pts[n - 1].r - r0 - (epHere.r - epPrev.r)) / span) * 1e6;
      }
      if (epPpm != null && Math.abs(epStep) > Math.abs(epHostStep) && Math.abs(epPpm) <= CK_AXIS_MAX_PPM) {
        return {
          ok: false,
          reason:
            'device epoch change of ' +
            Math.round(epStep) +
            ' ms at device stamp ' +
            pts[rawStepIdx].d +
            ', where the host advanced ' +
            Math.round(epHostStep) +
            ' ms — without that one step the rate reads ' +
            Math.round(epPpm) +
            ' ppm, inside ±' +
            CK_AXIS_MAX_PPM +
            ', so the columns ARE host+device and the axis carries a resync',
          n: n,
          ppm: ppm,
          ppmEstimator: ppmEstimator,
          spanMs: span,
          epochStepMs: epStep,
          epochAtDevMs: pts[rawStepIdx].d,
          epochHostStepMs: epHostStep,
          ppmExEpoch: epPpm
        };
      }
      return {
        ok: false,
        reason: 'implausible host/device rate ' + Math.round(ppm) + ' ppm (bound ±' + CK_AXIS_MAX_PPM + ') — columns are probably not host+device',
        n: n,
        ppm: ppm,
        ppmEstimator: ppmEstimator
      };
    }
    return {
      ok: true,
      n: n,
      /* WHAT THE READER ABOVE REFUSED, so a consumer can see that the axis is thinner than the rows
         it was handed. `nAnchorsAbsent` counts the rows with an absent or non-numeric field;
         `nDeviceRepeats` the copies of a row that agreed with itself; `nDeviceContradictions` the
         rows of a device stamp that carried two host instants. Three zeros mean every row counted.
         The short-anchor refusal above the fold scan carries null for the two fold counts.
         Additive — no existing field moves. */
      nAnchorsAbsent: nAbsent,
      nDeviceRepeats: nRepeat,
      nDeviceContradictions: nContradict,
      maxStepMs: maxStep,
      totalMs: sm[n - 1],
      ppm: ppm,
      /* WHICH ARM PRODUCED `ppm`. `'end-to-end-median'` is `(sm[n-1] − sm[0]) / span`, the form
         with about 39 % less spread. `'single-window'` is the older `sm[n-1] / span`, which runs
         where the width-`win` median covers the whole series (n ≤ win) and the end-to-end
         difference is identically 0. The number alone cannot say which arm ran, and the two do
         not carry the same spread, so a consumer comparing fragments reads this first.
         Additive — no existing field moves. */
      ppmEstimator: ppmEstimator,
      /* THE SPAN THE `ppm` ABOVE WAS MEASURED OVER. §7 says a ppm never travels without its anchor
         count and its span, and until now this function published `n` and left the span to the
         caller: the refusal path three blocks up returns `spanMs`, the SUCCESS path did not. Measured
         2026-10-29 over the tracked corpus: 173 committed PpgDex node-exports carry a `ppm` and an
         `anchors` with no span anywhere in the block, because the node had nothing to forward.
         ECGDex computes its own (`ecgdex-dsp.js:5656`) and keeps it. Additive — no existing field
         moves, and a consumer that ignores this reads exactly what it read before. */
      spanMs: span,
      /* THE SAME RATE WITHOUT THE SMOOTHER, so a reader can size what the smoother did HERE.
         `ppm` above reads the median-smoothed divergence end to end, `(sm[n-1] − sm[0]) / span`, and
         not a fit across the anchors. `spanPpm` is the same ratio over the RAW divergence,
         `(pts[n-1].r − r0) / span`.
         ⚠ READ THE DIFFERENCE WITH CARE, BECAUSE IT CHANGED ON 2026-11-16. This block used to say the
         difference is EXACTLY what the width-21 running median did to the final window. That held
         while `ppm` was `sm[n-1] / span`, where both numbers took their origin from `r0` and only the
         far end differed. `ppm` now cancels `r0`, so the difference carries the smoother at BOTH ends
         and the near-end term is no longer shared. It still sizes the smoother, and it is no longer
         the one-window reading the older sentence promised. In the `'single-window'` arm
         (`ppmEstimator`, n ≤ win) the older identity still holds exactly.
         ⚠ NEITHER NUMBER IS THE BETTER ONE, and `spanPpm` is NOT a rate to apply. The median is here
         on purpose: one 470 ms host-stamp slip (VIGIL-OBSERVED-ERRORS E8) moves an end-point ratio by
         470 ms / span and leaves the median alone, which is why the correction reads `sm`. Over an
         11-minute fragment that single slip is 712 ppm. Read `spanPpm` to size the smoothing, and
         read `stability.ppmUncertainty` below to size the rate itself.
         WHY IT IS WORTH A FIELD (tools/ring-rate-cause.mjs, 708 ring fragments / 223 788 544 rows,
         2026-10-29): the published `ppm` decomposes into five terms, this smoothing difference is one
         of them, and the DOMINANT term carries a median 4.16 times the quote. A number that is the
         residual of terms larger than itself cannot be read while only the residual is published. */
      spanPpm: ((pts[n - 1].r - r0) / span) * 1e6,
      /* THE LARGEST SINGLE-GAP JUMP THE SMOOTHER DID NOT KEEP (see the loop above for the corpus
         figure). `maxStepMs` is a step in `sm`, so it reports what SURVIVED the running median;
         `rawMaxStepMs` is the same maximum over the raw residual `r_i − r_{i−1}`, which is what the
         host and device columns actually did. The DIFFERENCE between them is the part of the arrival
         record the correction discards.
         ⚠ NEITHER NUMBER IS A REFUSAL, and this one gates nothing. The remedy here is annotation on
         purpose: 287 real accepted axes sit on today's answer, so a bound over `rawMaxStepMs` would
         move 287 recordings' corrections at once, and that call is the owner's rather than this
         function's. Read it to size the arrival record, never to decide the rate.
         ⚠ `rawStepAtDevMs` is the LATER anchor's device stamp, so a reader can find the gap. */
      rawMaxStepMs: rawMaxStep,
      rawStepAtDevMs: rawStepAt,
      /* The step as a fraction of the recording's own device span — the scale-free form, since a
         50 s step means one thing over a 7-hour night and another over a 2-minute fragment. */
      rawStepOverSpan: rawMaxStep / span,
      /* HOW MUCH OF THAT STEP THE SMOOTHER HID, as a ratio. NULL rather than Infinity when the
         smoothed series carries no step at all (CLAUDE.md §∅ — a ratio with no denominator is not a
         large number), with the reason named beside it. That null is the COMMON blind case, not an
         edge: 248 of the 1547 accepted corpus axes read it. */
      stepHiddenRatio: maxStep > 0 ? rawMaxStep / maxStep : null,
      stepHiddenReason:
        maxStep > 0
          ? null
          : 'the smoothed series carries no step at all (maxStepMs 0 over ' + n + ' anchors), so there is no denominator for a ratio — read rawMaxStepMs ' + rawMaxStep.toFixed(2) + ' ms directly',
      /* See the spread block above. `independent: false` means the host column carried no information
         the device column did not already have — read this, never a ~0 ppm, to decide whether the axis
         was actually disciplined. `spreadMs` is published so the call is checkable rather than trusted. */
      spreadMs: spreadMs,
      independent: independent,
      /* THE STACK-JITTER COMPONENT, ISOLATED (ZEPHYR-INSTRUMENT §Task 2, layer 3). `spreadMs` above
         is the RAW min-max of the divergence, so it carries the whole night's drift; this is the
         residual the running median REMOVED — r_i − sm[i] — which is precisely the BLE/host-stack
         delivery jitter the smoother exists to keep out of the correction. Same estimator as the
         sibling instruments (tools/ble-jitter-probe.py, capture-host/jitterfloor.py): HALF-IQR, not
         MAD — alternating ±J residuals (delivery jitter's common shape) are bimodal and the median
         lands ON a cluster; MAD read 1.2 ms against a 5.5 ms plant (measured 2026-08-23). Measured
         context for a reader of the number: HCI-layer floor ≈4.5–6 ms, production sidecar floor
         14 ms, H10 streams ≈23 ms = half the 45 ms connection interval (2026-08-21 night).
         NULL when `independent` is false, same reasoning as `stability`: a host column that is the
         device stamp rounded would report its quantisation as jitter. Additive and gated by
         nothing downstream — a diagnostic, not a knob.
         ⚠ A LOWER BOUND, not the whole jitter: this measures what the smoother removed, and a
         running median TRACKS structured jitter instead of removing it — a strictly alternating
         ±J plant reads ~0 because the window's parity-majority follows the plant (measured), and
         a period-9 plant reads ~half. Real BLE delivery jitter is aperiodic, where recovery is
         honest (uniform ±4.5 plant → 2.51 against the ideal 2.25). Read it as "at least this
         much stack noise", never as "only this much". */
      stackJitterMs: (function () {
        if (!independent) return null;
        var res = [];
        for (var z = 0; z < n; z++) res.push(pts[z].r - r0 - sm[z]);
        res.sort(function (a, b) {
          return a - b;
        });
        var half = n >> 1;
        var q1 = _ckMedian(res.slice(0, half));
        var q3 = _ckMedian(res.slice(n - half));
        return (q3 - q1) / 2;
      })(),
      /* HOW FAR TO TRUST THE `ppm` ABOVE — σ_y(τ) for the host-vs-device divergence, plus the noise
         type its slope names. §7 has always said "never quote a `ppm` without the span beside it";
         this is that rule computed rather than asserted.
         ⚠️ RAW divergence, NOT the running-median `sm`. The median exists to keep BLE delivery jitter
         out of the correction, which is exactly the noise this measures — running ADEV on the smoothed
         series would report how well the smoother worked and call it clock stability.
         ⚠️ NULL WHEN THERE IS NO SECOND CLOCK. `independent:false` means the host column is the device
         stamp rounded, so its "divergence" is quantisation; a curve over it would report the rounding
         as physics. That is the COMMON case, not an edge — the whole phone-captured tree reads
         false — so the refusal path is the one most consumers will see.
         Deliberately gated by nothing: this is a diagnostic. The last two arrival diagnostics that
         shipped with thresholds both fired on every stream of the first real night
         (ALLAN-DEVIATION §4); a bar comes after a τ-curve from several nights, not before. */
      stability: (function () {
        if (!independent) return null;
        var spanSec = (pts[n - 1].d - pts[0].d) / 1000;
        if (!(spanSec > 0)) return null;
        var ph = [];
        for (var q = 0; q < n; q++) ph.push(pts[q].r - r0);
        var curve = _ckAllanFromPhase(ph, spanSec / (n - 1));
        if (curve.length < 3) return null;
        var fit = _ckAllanSlope(curve);
        if (!fit) return null;
        var cls = _ckClassifyAllan(fit.slope, fit.se, fit.nTau);
        var bestI = 0;
        for (var b = 1; b < curve.length; b++) if (curve[b].adev < curve[bestI].adev) bestI = b;
        return {
          taus: curve.length,
          tau0Sec: spanSec / (n - 1),
          slope: cls.slope,
          /* Published UNCONDITIONALLY, including when the type IS named — a caller with a wider
             tolerance can then decide for itself instead of being forced to accept this default. */
          slopeSE: cls.slopeSE,
          /* ⚠️ THE SE'S OWN n — and it is NOT `taus`. `slopeSE` is a standard error, so it is
             uninterpretable without the number of points it was fitted over: a tight SE from 3 τ
             points and one from 12 are different claims. `_ckAllanSlope` fits only the points with
             `adev > 0 && tau > 0`, so an exactly-flat τ (a frequency series periodic in that τ —
             reachable, and gate-pinned) is dropped from the fit while still being counted in `taus`.
             Reading `taus` as the SE's n therefore OVERSTATES it. Published because a consumer that
             quotes the SE owes this beside it, the same way `ppm` owes its span. */
          nTau: cls.nTau,
          noise: cls.noise,
          candidates: cls.candidates,
          meaning: cls.meaning,
          /* ⚠️ `…Ms` IS A MISNOMER AND IS KEPT ONLY FOR BACK-COMPAT — these are a RATE, not a duration.
             `_ckAllanFromPhase` is handed phase in MILLISECONDS and τ in SECONDS, so `adev` is a
             fractional frequency in ms/s. `ppmUncertainty` below multiplies the same number by 1000,
             which is only correct because of that: ms/s ÷ 1000 is dimensionless, × 1e6 is ppm.
             Read as milliseconds these two understate themselves by 1000×, and CLAUDE.md §📏 rates a
             wrong unit at the severity of a wrong number. Prefer the `…Ppm` pair below. Renaming in
             place is NOT available — `integrator-dsp.js` and `ppgdex-*` read these names. */
          atShortestMs: curve[0].adev,
          atLongestMs: curve[curve.length - 1].adev,
          /* The same two values in the unit they are actually in. */
          atShortestPpm: curve[0].adev * 1000,
          atLongestPpm: curve[curve.length - 1].adev * 1000,
          tauMaxSec: curve[curve.length - 1].tau,
          /* The averaging time minimising σ_y — the window a measurement on this pair should use, in
             place of one chosen by intuition. On a pure-jitter clock it is simply the longest τ
             measured, and saying so is more honest than implying a minimum was found. */
          optimalTauSec: curve[bestI].tau,
          /* THE CURVE ITSELF (residue 2026-09-21-adev-curve-not-exported-by-either-node). Every scalar
             above is a projection of it, and the projections cannot show WHERE the floor sits or
             whether the slope was fitted over a straight run or across a KNEE — which is §7's whole
             point: the slope names the mechanism, and one number cannot show a slope that changes.
             `adevPpm` deliberately, NOT the `…Ms` misnomer above: the estimator is handed phase in ms
             and τ in seconds, so `adev` is ms/s = 1e-3 dimensionless, and ×1000 is ppm. `n` is the
             term count at that τ — a reader needs it to see the estimate widening as τ grows. The
             ladder is octave-spaced and ends where `CK_ALLAN_MIN_TERMS` bites, so this is short
             (≤ ~20 points) and bounded by construction. */
          curve: curve.map(function (pt) {
            return { tauSec: pt.tau, adevPpm: pt.adev * 1000, n: pt.n };
          }),
          /* THE POINT OF THE EXERCISE: how much of the `ppm` above is real. σ_y at the recording's own
             span, expressed in ppm — quote the ppm WITH this or not at all. */
          ppmUncertainty: curve[curve.length - 1].adev * 1000,
          note: 'σ_y(τ) of the RAW host−device divergence; slope names the noise type. The SE is a LOWER bound — overlapping ADEV points are correlated while OLS assumes independence.'
        };
      })(),
      /* Published so the `independent` call is checkable rather than trusted — the same reason
         `spreadMs` is published beside it. */
      drawnShare: drawnShare,
      drawnGridShare: drawnGridShare,
      deviceDrawn: deviceDrawn,
      inertReason: independent
        ? null
        : 'host ≡ device — residual spread ' + spreadMs.toFixed(2) + ' ms ≤ ' + CK_AXIS_INERT_MS + ' ms (one stamp quantum); this host column is not an independent clock',
      /* Separate from `inertReason` on purpose: that field answers "is the HOST column real", this one
         answers "is the DEVICE column a clock". Both can be non-null; neither implies the other. */
      drawnReason: deviceDrawn
        ? 'device axis is DRAWN — ' +
          ((_drawnByShare ? drawnShare : drawnGridShare) * 100).toFixed(2) +
          (_drawnByShare ? ' % of inter-sample deltas share one value (≥ ' : ' % of inter-sample deltas share one value or its 1 ns neighbour (≥ ') +
          ((_drawnByShare ? CK_AXIS_DRAWN_SHARE : CK_AXIS_DRAWN_GRID_SHARE) * 100).toFixed(0) +
          ' %); this column is a synthesised counter, not a clock, so there is no second timebase to discipline against'
        : null,
      /* Linear between anchors; FLAT outside them. Flat, not extrapolated: past the last anchor there
         is no measurement, and extending a slope there would fabricate one — the same rule as §2.6. */
      correctionAt: function (devMs) {
        var x = Number(devMs);
        /* A query with no position (NaN — an unparsed stamp, `Number(undefined)`) has no place on the
           axis, so it gets NO correction: null, never a 0 that reads as a measured zero (§∅;
           ABS-clock-1). ±Infinity IS ordered — it lies past the last / before the first anchor — so
           it falls through to the FLAT clamp below, the same answer as ±1e9. */
        if (Number.isNaN(x)) return null;
        if (x <= pts[0].d) return sm[0];
        if (x >= pts[n - 1].d) return sm[n - 1];
        var lo2 = 0,
          hi2 = n - 1;
        while (hi2 - lo2 > 1) {
          var mid = (lo2 + hi2) >> 1;
          if (pts[mid].d <= x) lo2 = mid;
          else hi2 = mid;
        }
        var dx = pts[hi2].d - pts[lo2].d;
        if (!(dx > 0)) return sm[lo2];
        return sm[lo2] + ((sm[hi2] - sm[lo2]) * (x - pts[lo2].d)) / dx;
      }
    };
  }

  /* ── §6 · the consumer rebuild of a date-less event stamp ────────────────────────────
     `ganglior_events[]` carries `t` as a date-less wall-clock string, and §6 tells a consumer to rebuild
     `tMs` from the recording's own `startEpochMs` date, rolling past midnight. Six review timelines keyed
     their sort on `(a.tMs || 0)` instead, so an event the node could not place sorted to 1970-01-01 and
     led the list — §∅, an absent value read as a number.
     Promoted from `glucodex-dsp.js`, where this pair shipped first and still carries its own suite legs.
     GlucoDex keeps that node-local copy, because the GlucoDex bundle inlines no `clock.js` by design
     (CLAUDE.md §✅). That is the one duplicate of this pair which stays, and it is deliberate. */
  /* CKE-1 (Tern batch 255, report 305 F1) · AN ABSOLUTE STAMP IS A PLAUSIBLE INSTANT, or it is no
     stamp. The first arm took ANY finite `tMs`, so a `0`, an epoch written in seconds, or a row id
     read as an absolute stamp and led a review timeline at 1970 — §∅, a number standing in for an
     absence. The window below is the one `dex-export.js` already uses to decide `undated`, so a
     recording whose own export name reads `undated` places no event by `tMs` either. Outside the
     window the key falls through to the `t` rebuild, and it answers `null` when no `t` places it.
     The window is `CK_EPOCH_MIN_MS` to `CK_EPOCH_MAX_MS`, which `_ckNumEpoch` and `_ckAnchorMs`
     already read: 1973-03-03 to 2096-10-02. Below the floor a stamp is a count, an index or a zero.
     `dex-export.js` and `glucodex-dsp.js` hold the same pair as literals of their own, and no copy
     can delegate to another: GlucoDex and CPAPDex carry no `clock.js`, so `DexClock` is undefined
     there, and a delegating alias throws at module evaluation (CLAUDE.md §👥.3). The suite holds the
     three copies against one another at the window edges. */
  var _CK_EV_HHMM = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?$/;
  function eventSortKeyMs(ev, t0Ms) {
    // §6: an absolute stamp wins, and only inside the window (a NaN fails both tests and falls through)
    if (ev && typeof ev.tMs === 'number' && ev.tMs >= CK_EPOCH_MIN_MS && ev.tMs <= CK_EPOCH_MAX_MS) return ev.tMs;
    if (!ev || ev.t == null || typeof t0Ms !== 'number' || !isFinite(t0Ms)) return null;
    var m = String(ev.t).trim().match(_CK_EV_HHMM);
    if (!m) return null;
    var a = new Date(t0Ms); // §5: a floating tMs reads back through getUTC* only
    var k = _ckMk(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate(), +m[1], +m[2], m[3] ? +m[3] : 0, m[4] ? +(m[4] + '00').slice(0, 3) : 0);
    if (k == null) return null;
    if (k < t0Ms - 60000) k += 86400000; // the event window is [t0 − 60 s, t0 + 24 h)
    return k;
  }
  /* Stable and absence-last over that key, in BOTH directions: two placeable events compare on the key,
     two unplaceable events keep their arrival order, and an unplaceable event never sorts ahead of a
     placeable one. `opts.desc` reverses only the placeable comparison, so a newest-first table still
     reads its unplaceable rows at the end rather than at the top. A caller with no anchor passes `null`
     and reads its arrival order back unchanged. */
  function sortEventsByClock(evs, t0Ms, opts) {
    var desc = !!(opts && opts.desc);
    var dec = (evs || []).map(function (e, i) {
      return { e: e, i: i, k: eventSortKeyMs(e, t0Ms) };
    });
    dec.sort(function (a, b) {
      if (a.k == null || b.k == null) return a.k == null && b.k == null ? a.i - b.i : a.k == null ? 1 : -1;
      return (desc ? b.k - a.k : a.k - b.k) || a.i - b.i;
    });
    return dec.map(function (d) {
      return d.e;
    });
  }

  root.DexClock = {
    tzOffset: tzOffset,
    _ckP2: _ckP2,
    _ckNumEpoch: _ckNumEpoch,
    _ckZoneMin: _ckZoneMin,
    _ckDMY: _ckDMY,
    resolveDMY: resolveDMY,
    parseTimestamp: parseTimestamp,
    fileStamp: fileStamp,
    hostAxis: hostAxis,
    eventSortKeyMs: eventSortKeyMs,
    sortEventsByClock: sortEventsByClock,
    // Promoted from ppgdex-dsp.js so the fleet has ONE JS core (HOSTAXIS-STABILITY §4.3). Nodes
    // delegate by name, the way they already do for parseTimestamp.
    allanFromPhase: _ckAllanFromPhase,
    allanSlope: _ckAllanSlope,
    classifyAllan: _ckClassifyAllan,
    _ckMedian: _ckMedian
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.DexClock;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
