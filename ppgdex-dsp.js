/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   PpgDex · DSP  (ppgdex-dsp.js)
   ────────────────────────────────────────────────────────────────────────
   Raw wrist-PPG → systolic feet/peaks → PP intervals (self-PPI) → HRV.
   PpgDex is ECGDex's optical twin: once the waveform becomes a beat-to-beat
   interval series, the downstream HRV is identical. NEW here vs ECGDex:
     · optical beat detection (soft upstroke — Pan-Tompkins does NOT apply)
     · ACC+GYRO motion gate (the signature feature)
     · pulse-wave morphology (see ppgdex-morph.js)
   Exposes window.PPGDSP. parseTimestamp duplicated locally (Clock Contract).
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  // ════════════════════════════════════════════════════════════════════════
  //  CLOCK CONTRACT — floating wall-clock parseTimestamp (mirror of ECGDex)
  // ════════════════════════════════════════════════════════════════════════
  function tzOffset(instantMs) {
    return new Date(instantMs).getTimezoneOffset() * 60000;
  }
  // Clock Contract §2.7 (DEEP-AUDIT-II §12.3) — Date.UTC SILENTLY ROLLS out-of-range components onto a
  // plausible WRONG instant (month 13 → next January, day 45/Feb 30/Apr 31 → next month, 25:99 → +1 day
  // 1 h 39 m). `_ckMk` builds the floating tMs ONLY if every component is in range: the date must
  // round-trip (rejects month>12, day>31, Feb 30, Apr 31…) and the time must be 0–23 : 0–59 : 0–59 .
  // 0–999. The ONE legitimate overflow is ISO-8601 `24:00:00` (end-of-day) → next-day 00:00 (do not add
  // a bare `h>23` guard). Returns a number, or null on any out-of-range component. Mirrors clock.js
  // `_ckMk` (PpgDex is a deliberate node-local Clock variant — do not force onto DexClock).
  function _ckMk(y, mo0, d, h, mi, se, ms) {
    se = se || 0;
    ms = ms || 0;
    const day0 = Date.UTC(y, mo0, d),
      dd = new Date(day0);
    if (dd.getUTCFullYear() !== y || dd.getUTCMonth() !== mo0 || dd.getUTCDate() !== d) return null; // date rolled ⇒ invalid
    if (h === 24 && mi === 0 && se === 0 && ms === 0) return day0 + 86400000; // ISO end-of-day → next 00:00:00
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || se < 0 || se > 59 || ms < 0 || ms > 999) return null;
    return Date.UTC(y, mo0, d, h, mi, se, ms);
  }
  function parseTimestamp(raw, opts) {
    opts = opts || {};
    if (raw == null) return null;
    const s = String(raw)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (!s) return null;
    let m;
    // 1 — numeric epoch
    if (/^(?:\d{10}|\d{13})$/.test(s)) {
      let x = parseInt(s, 10);
      if (x < 1e11) x *= 1000;
      if (x < 1e11 || x > 4e12) return null;
      /* Clock Contract §1 (Tern #26398, C1) — `offsetMin` is for an input that STATES a zone, and a
         numeric epoch states none. This line read the offset of the parsing computer, so one host stamp
         gave -240 in New York and 840 in Kiritimati, and `parsePPG` and `analyze` carried that number.
         `clock.js` `_ckNumEpoch` answers null for the same input. The floating `tMs` half stays (§2.1). */
      return { tMs: x - tzOffset(x), offsetMin: null };
    }
    // 2/3 — ISO-8601 (zone authoritative if present, else components verbatim)
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/);
    if (m) {
      /* §1.3 — TRUNCATE, never round. `Math.round(parseFloat('0.'+frac)*1000)` yields 1000 for any
         fraction >= .9995, and `_ckMk`'s `ms > 999` guard then returns null: a perfectly valid ISO
         stamp became an honest-null. The four sibling parsers (clock.js, glucodex-dsp, cpapdex-dsp,
         ecgdex-dsp) all do `+(m[7]+'00').slice(0,3)`, which cannot overflow. PpgDex is a sanctioned
         node-local variant, so this is a bug INSIDE the variant, not a call to unify it. */
      const ms = m[7] ? +(m[7] + '00').slice(0, 3) : 0;
      const tMs = _ckMk(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, ms);
      if (tMs == null) return null; // §2.7 — out-of-range component → honest null, never a rolled instant
      let offsetMin = null;
      if (m[8]) {
        if (m[8] === 'Z') offsetMin = 0;
        else {
          const z = m[8].replace(':', '');
          offsetMin = (z[0] === '-' ? -1 : 1) * (parseInt(z.slice(1, 3), 10) * 60 + parseInt(z.slice(3, 5), 10));
        }
      }
      return { tMs, offsetMin };
    }
    return null;
  }

  // ── small numeric helpers (duplicated locally, suite convention) ──
  function mean(a) {
    if (!a.length) return NaN;
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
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
  function std(a) {
    if (a.length < 2) return NaN;
    const m = mean(a);
    let s = 0;
    for (let i = 0; i < a.length; i++) {
      const d = a[i] - m;
      s += d * d;
    }
    return Math.sqrt(s / (a.length - 1));
  }
  function median(a) {
    if (!a.length) return NaN;
    const b = a.slice().sort((x, y) => x - y);
    const h = b.length >> 1;
    return b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2;
  }
  function quantile(a, q) {
    if (!a.length) return NaN;
    const b = a.slice().sort((x, y) => x - y);
    const p = (b.length - 1) * q,
      lo = Math.floor(p),
      hi = Math.ceil(p);
    return lo === hi ? b[lo] : b[lo] + (b[hi] - b[lo]) * (p - lo);
  }
  function r2(v) {
    return Math.round(v * 100) / 100;
  }
  function r1(v) {
    return Math.round(v * 10) / 10;
  }
  /* 🔴 §∅ — `r1(null)` IS `0`, NOT `null`: `Math.round(null * 10) / 10` reads 0, because `null`
     coerces to 0 in arithmetic. So a refusal that travels through `r1`/`r2` arrives at the export as
     a measured zero, and the refusal is erased by its own rounding. These two wrappers are what a
     nullable statistic rounds through. They also null a non-finite value, which is what `mean([])`
     and `std(<2 samples)` return by design (§2.6). Measured 2026-11-15, Muse N1-21. */
  function r1n(v) {
    return v == null || !isFinite(v) ? null : r1(v);
  }
  function r2n(v) {
    return v == null || !isFinite(v) ? null : r2(v);
  }
  /* ∅ AN UNMEASURED SURGE HAS NO CONFIDENCE (row
     `2026-12-01-three-ppgdex-and-ecgdex-sites-publish-a-floor-for-an-unmeasured-input`). Surge
     magnitude (HR jump, bpm) → likelihood, mirroring ECGDex's mapping so the two cardiac nodes are
     calibrated alike (R7); SQI rides alongside, not inside conf. The line read
     `Math.min(ampBpm || 0, 24)`, so an ABSENT amplitude published 0.45 — the floor of the mapping,
     a stated confidence for an event whose magnitude nobody measured, and indistinguishable from the
     0.45 a real 0 bpm surge earns. `conf` null is the shape an absent fusion input already has
     (#6530, the OxyDex depth and rise). The identical line in `ecgdex-dsp.js` takes the same refusal.
     ⚠️ LIVED INSIDE THE EVENT BUILDER, where no test could reach it; hoisted here and exported for the
     same reason `deriveSiteFromLayout` is — the only caller passes an amplitude computed from the
     beat series, so the refusal is a TRAP, and a trap nothing asserts is removed by the next
     refactor. Pure: the only capture is `r2`. */
  function surgeConf(ampBpm) {
    return ampBpm == null || !isFinite(ampBpm) ? null : r2(Math.max(0.45, Math.min(0.9, 0.45 + Math.min(ampBpm, 24) / 48)));
  }

  // ════════════════════════════════════════════════════════════════════════
  //  BIQUAD filtering (RBJ cookbook) + zero-phase filtfilt
  // ════════════════════════════════════════════════════════════════════════
  function biquad(type, f0, fs, Q) {
    const w0 = (2 * Math.PI * f0) / fs,
      c = Math.cos(w0),
      s = Math.sin(w0),
      alpha = s / (2 * Q);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'lp') {
      b0 = (1 - c) / 2;
      b1 = 1 - c;
      b2 = (1 - c) / 2;
      a0 = 1 + alpha;
      a1 = -2 * c;
      a2 = 1 - alpha;
    } else {
      b0 = (1 + c) / 2;
      b1 = -(1 + c);
      b2 = (1 + c) / 2;
      a0 = 1 + alpha;
      a1 = -2 * c;
      a2 = 1 - alpha;
    } // hp
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }
  function applyBiquad(x, c) {
    const y = new Float32Array(x.length);
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const xn = x[i];
      const yn = c.b0 * xn + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1;
      x1 = xn;
      y2 = y1;
      y1 = yn;
      y[i] = yn;
    }
    return y;
  }
  function reverse(x) {
    const y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) y[i] = x[x.length - 1 - i];
    return y;
  }
  /* ODD-REFLECTED PADDING — PPGDEX-ALGORITHM-DEEP-DIVE §4 #1.
     `applyBiquad` starts from zero state (x1=x2=y1=y2=0), so the first samples of a record whose
     baseline sits far from zero are filtered against a step the size of that baseline. filtfilt
     then runs the same filter BACKWARDS, so the transient appears at BOTH ends, and `bandpass`
     repeats the whole thing for the low-pass. Unpadded, that edge energy is what produced a
     spurious terminal beat, a 65x `orient` skew and a 6.18x `std(bp)`.

     ODD reflection — 2*x[0] - x[k] — continues the signal's slope through the boundary instead of
     mirroring it. A MIRROR (x[k]) creates an artificial peak at each end, which is the defect in a
     different costume; odd reflection is what SciPy's filtfilt uses for the same reason.

     `pad` is supplied by the caller because the length that matters is set by the SLOWEST corner
     the filter must settle, which `filtfilt` cannot see from `c` alone. It is clamped to the record
     so a short segment degrades to the old behaviour instead of reading past its own ends. */
  function filtfilt(x, c, pad) {
    const n = x.length;
    const p = Math.max(0, Math.min(pad | 0, n - 1));
    if (p === 0) return reverse(applyBiquad(reverse(applyBiquad(x, c)), c));
    const ext = new Float32Array(n + 2 * p);
    for (let i = 0; i < p; i++) ext[i] = 2 * x[0] - x[p - i];
    ext.set(x, p);
    for (let i = 0; i < p; i++) ext[p + n + i] = 2 * x[n - 1] - x[n - 2 - i];
    const y = reverse(applyBiquad(reverse(applyBiquad(ext, c)), c));
    return y.slice(p, p + n);
  }
  /* The band-pass edge that `perfWindow` leaves out beside an absent run: the same 3 periods of the
     0.5 Hz high-pass corner that `bandpass` pads for at the ends of a record. */
  const PI_EDGE_PERIODS = 3;
  const PI_EDGE_CORNER_HZ = 0.5;
  const PI_ABSENT_MIN_SEC = 2;
  /* The fewest accepted pulses a perfusion index can rest on (Tern #30920, point 6). */
  const PI_MIN_PULSES = 4;
  // The shortest left-out stretch that stops the perfusion line of the page: one window of that line.
  const PI_LEFT_OUT_SEC = 60;
  /* THE STRETCHES WITH LIGHT AND NO ACCEPTED PULSE (Tern #30920, points 2 and 3). `feet` holds the
     start sample of each accepted pulse, in order. A stretch starts one median interval after the
     last accepted pulse, and it ends at the start of the next one. The part before the first pulse
     and the part after the last pulse follow the same rule. Only a stretch longer than `maxSamp` is
     returned, as an inclusive pair, so one lost pulse gives nothing. The count is in SAMPLES: a hole
     in the stream holds no sample, so it is no light without a pulse. */
  function noPulseStretches(feet, n, maxSamp) {
    /** @type {Array<[number, number]>} */
    const out = [];
    if (!(n > 0) || !(maxSamp > 0)) return out;
    const add = (a, b) => {
      if (b - a > maxSamp) out.push([a, b - 1]);
    };
    if (!feet.length) {
      add(0, n);
      return out;
    }
    const gaps = [];
    for (let k = 1; k < feet.length; k++) gaps.push(feet[k] - feet[k - 1]);
    const step = gaps.length ? Math.round(median(gaps)) : 0;
    add(0, feet[0]);
    for (let k = 1; k < feet.length; k++) add(feet[k - 1] + step, feet[k]);
    add(feet[feet.length - 1] + step, n);
    return out;
  }
  function bandpass(x, fs, lo, hi) {
    if (!x.length) return new Float32Array(0);
    /* PAD = 3 * fs / lo — three periods of the high-pass corner, the slowest component the
       cascade has to settle. The low-pass settles far faster, so the same length covers both.

       ⚠ #1 ALSO PRESCRIBED "subtract record median". It was implemented, MEASURED, and DROPPED:
       padding alone already takes the edge/mid SD ratio from 12.07x to 1.00x on a synthetic raw
       channel (DC 120000, 1.1 Hz pulse, 0.02 Hz wander) — the median adds nothing on top — while it
       DID flip a gated behaviour, `cadenceSamples`'s 120 bpm + notch-1.2 case from ratio 1.040 to
       2.000 (reading the HR half). That is the sub-harmonic defect the gate exists to catch. The
       effect is deterministic and length-independent (identical at 60/120/180/300 s), so it is not
       a resolution artefact. Do not re-add it without re-running that group. */
    const pad = Math.round((3 * fs) / lo);
    let y = filtfilt(x, biquad('hp', lo, fs, 0.707), pad);
    y = filtfilt(y, biquad('lp', hi, fs, 0.707), pad);
    return y;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PARSE  — Polar Sense *_PPG.txt
  //  Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient
  // ════════════════════════════════════════════════════════════════════════
  // PPG channel columns from the header. Ours read `ppg0;ppg1;ppg2;ambient` before 2026-07-18 11:43
  // and `channel 0;channel 1;channel 2;ambient` after — which is what Polar Sensor Logger itself
  // emits. Same lesson as the XYZ streams: resolve by NAME, fall back to the tail, never to a fixed
  // index (the pre-11:43 files carry an extra `timestamp [ms]` column that shifts everything by one).
  //
  //  TWO OPTICAL LAYOUTS (PPGDEX-O2RING-FINGER-SITE §3). Resolution returns `chIdx` — an array of
  //  1 OR 3 optical column indices — and the caller reads `chIdx.length` as the real sensor count:
  //    • 3 columns → Polar Verity Sense / OH1 UPPER-ARM band. The three channels are three
  //      diametrically-opposed pairs of GREEN (~520 nm) LEDs, time-multiplexed onto ONE shared
  //      photodiode — NOT three photodiodes, and NOT three wavelengths. Settled from the manufacturer
  //      record (polar-ble-sdk #52 "The three separate values are LED pairs"; #188 "Opposite leds form
  //      a pair"; #445; #671 "All 3 PPG channels are using green light"; FCC INW4J internal photos show
  //      six LED packages in a hexagon around one central photodiode die). The 4th column is a raw
  //      LEDs-off AMBIENT slot and is NOT pre-subtracted on-chip (PPGDEX-ALGORITHM-DEEP-DIVE §1.3).
  //      Consequence: no wavelength-dependent method (SpO2, ratio-of-ratios, CHROM/POS/PBV,
  //      multi-wavelength ICA) is physically possible on this device, and the three channels are
  //      spatially-diverse views of ONE source, correlated 0.95-1.00 at zero lag.
  //    • 1 column  → Wellue O2Ring finger site (ONE reflectance path; no ambient column, because the
  //      ring AC-couples + gain-normalises on-device, so ambient subtraction is already applied and a
  //      committed 0 would be a fabricated measurement rather than a reading).
  //  A 2-column file resolves to null on purpose: no device we ingest emits one, and silently
  //  treating it as a 2-LED sensor would let a shifted/truncated 3-LED file vote with itself.
  function ppgColsFromHeader(headerLine) {
    const p = String(headerLine || '').split(';');
    const ch = [];
    let amb = -1,
      ns = -1,
      phone = -1,
      motion = -1;
    for (let i = 0; i < p.length; i++) {
      const h = p[i].trim().toLowerCase();
      if (/^(channel\s*\d|ppg\d)/.test(h)) ch.push(i);
      else if (/ambient/.test(h)) amb = i;
      // `motion` is the dual-wavelength layout's 5th column. It is NOT optical and must never be
      // read as a channel or mistaken for ambient — it is recorded here solely to identify the layout.
      else if (/^motion$/.test(h)) motion = i;
      else if (/sensor\s+timestamp/.test(h)) ns = i;
      else if (/phone\s+timestamp/.test(h)) phone = i;
    }
    if (ch.length >= 3) return { chIdx: [ch[0], ch[1], ch[2]], amb, ns, phone };
    if (ch.length === 1) return { chIdx: [ch[0]], amb, ns, phone };
    /* TWO channels are accepted ONLY as the O2Ring's raw dual-wavelength `_PPG2W.txt` (cmd 0x05), and
       only on a POSITIVE identification of that layout: a `motion` column present AND no ambient.
       The bare count stays refused, which is what the paragraph above requires — a shifted or
       truncated 3-LED file has an ambient column or lacks motion, so it cannot reach this branch and
       still cannot vote with itself. `capture-host/writers.py` emits exactly one header for this
       stream and has since it existed: measured over the whole corpus, 1066 non-empty files carry ONE
       distinct header line and a 5-field row, universally.
       `dual` is a PROVENANCE flag, not a channel count: only the O2Ring writes this format, so it
       carries the finger site the way `nCh === 1` does. Channel IDENTITY (which of the two is RED and
       which IR) is deliberately NOT claimed here — the brief leaves it open, so they stay ch0/ch1 and
       nothing downstream computes SpO2 from them. */
    if (ch.length === 2 && motion >= 0 && amb < 0) return { chIdx: [ch[0], ch[1]], amb, ns, phone, dual: true };
    return null;
  }
  function ppgColsByTail(p) {
    // Headerless fallback, resolved by TRAILING numeric columns (never a fixed index — the pre-2026-07-18
    // captures carry an extra `timestamp [ms]` column that shifts everything by one).
    //   ≥5 numeric → ...;ch0;ch1;ch2;ambient   (Verity)
    //    3 numeric → phone;ns;ch0              (O2Ring finger — no ambient to trail)
    const nums = [];
    for (let k = 0; k < p.length; k++) if (isFinite(parseFloat(p[k]))) nums.push(k);
    const n = nums.length;
    if (n >= 5) return { chIdx: [nums[n - 4], nums[n - 3], nums[n - 2]], amb: nums[n - 1], ns: 1, phone: 0 };
    if (n === 3) return { chIdx: [nums[n - 1]], amb: -1, ns: 1, phone: 0 };
    return null;
  }

  /* ── ONE LAYOUT PER FILE, VOTED (residue `2026-11-04-a-headerless-ppg-row-resolves-its-own-layout-and-swallows-the-junk`) ──
     `ppgColsByTail` ran INSIDE the row loop, so a row carrying a junk field resolved its own SHIFTED
     layout, and the row-atomic validation then checked the columns that shifted layout claims. The row
     passed rather than dropping, the `sensor timestamp [ns]` value entered a channel array, and `nCh`,
     `dual` and `ch0Col` were reassigned from it for every row that followed. Measured over a
     four-thousand-row synthetic: one junk field on one row read `ch0[100]=1818181760` where the clean
     input reads 1002, with every row kept and no NaN. The same input WITH a header drops the two dirty
     rows, and that is the behaviour this restores.

     A header names the layout once, so the headerless path owes one answer too. The lock is a VOTE over
     the file's own rows rather than the first row that resolves, because a single junk row at the head
     would otherwise fix the shifted layout for the whole file. Neither bound below is a threshold on the
     data: `PPG_TAIL_VOTE_ROWS` bounds the ballot and `PPG_TAIL_VOTE_SCAN` bounds the walk, so the cost
     stays flat whatever the file's length. A tie keeps the first signature seen. */
  const PPG_TAIL_VOTE_ROWS = 64;
  const PPG_TAIL_VOTE_SCAN = 512;
  function ppgTailSig(c) {
    return c.chIdx.join(',') + '|' + c.amb;
  }
  function ppgColsByTailVote(lines, fromLi, minFields) {
    const tally = [];
    let rows = 0;
    for (let li = fromLi; li < lines.length && li < fromLi + PPG_TAIL_VOTE_SCAN && rows < PPG_TAIL_VOTE_ROWS; li++) {
      const line = lines[li].trim();
      if (!line || line.charCodeAt(0) === 35) continue;
      const p = line.split(';');
      if (p.length < minFields) continue;
      const c = ppgColsByTail(p);
      if (!c) continue;
      rows++;
      const k = ppgTailSig(c);
      let e = null;
      for (let j = 0; j < tally.length; j++) if (tally[j].k === k) e = tally[j];
      if (e) e.votes++;
      else tally.push({ k, cols: c, votes: 1 });
    }
    if (!tally.length) return null;
    let best = tally[0];
    for (let j = 1; j < tally.length; j++) if (tally[j].votes > best.votes) best = tally[j];
    return { cols: best.cols, votes: best.votes, rows, dissent: rows - best.votes };
  }

  /* ── O2Ring `156` BEAT MARKER (DEVICE-RATE-TRUTH §2; was "PPG_INVALID sentinel", §2.4 / PR #212) ──
     156 (0x9C) is a row the firmware INSERTS once per detected beat — it is NOT a missing-sample
     sentinel, and the old name asserted the opposite. The distinction is not cosmetic: a sentinel
     means "data was lost here", a marker means "a beat happened here", and the second is a
     MEASUREMENT that was being discarded.

     What does NOT change: the marker row is still excluded from the waveform, because an inserted row
     is not an ADC sample. It is never median-filled or interpolated (the vendor interpolates; we do
     not — PR #212 declined that explicitly). On the device-crystal path it correctly advances no time.

     156 is **IN-BAND** — a legal amplitude — so it cannot be classified on value alone, and an
     isolation test against real neighbours splits the two populations. That test was built from
     amplitude statistics on a 90 s probe (156 occurs 61× where neighbours 152–160 occur 2–10×; split
     57 isolated / 4 trend-consistent). It is now corroborated by a criterion it was never tuned
     against — the regularity of the intervals it yields — on two full nights:

       subset      n        median interval        within 0.5–2× median
       ISOLATED    18 039   1152 ms = 52.1 bpm     97.7 %   ← the beat train
       TREND-OK       147   5296 ms = 11.3 bpm      3.4 %   ← real signal that happens to equal 156

     So the isolated set (99.2 % of all 156s) is a firmware beat fiducial, published below as `beats`.
     Its value is that it is SAME-DEVICE and SAME-STREAM: no inter-device clock offset, no
     cross-channel common mode — precisely the blind spot that let the optical polarity defect hide.
     ⚠️ It records the firmware's DETECTION instant, so it carries an unknown fixed latency: sound for
     intervals (PPI/HRV) and for detector timing VARIABILITY, never for absolute PAT. */
  const O2_BEAT_MARKER = 156;
  const O2_MARKER_ISOLATION = 25; // LSB from the local trend; measured separation, §2.4
  // The O2Ring's crystal ADC sample rate — 32 MHz ÷8 ÷32000 = 125.000 Hz exactly (TI AFE4403, no
  // internal RC). This is the DEVICE-CRYSTAL timebase (O2RING-ADAPTIVE-TIMEBASE §2, DEVICE-RATE-TRUTH
  // §2): the honest sample clock, distinct from the ~125.7 ROW rate the ns column carries (which is
  // 125.000 + one inserted `156` beat marker per beat). Used only on the opt-in device-crystal path.
  const O2_ADC_HZ = 125.0;
  function markO2BeatMarkers(x) {
    const gap = new Uint8Array(x.length);
    const beats = [];
    let rejected = 0,
      kept = 0;
    for (let i = 0; i < x.length; i++) {
      if (x[i] !== O2_BEAT_MARKER) continue;
      // Judge against REAL neighbours only — a marker run must not vote for its own legitimacy.
      let sum = 0,
        cnt = 0;
      for (let k = i - 2; k <= i + 2; k++) {
        if (k === i || k < 0 || k >= x.length) continue;
        if (x[k] === O2_BEAT_MARKER) continue;
        sum += x[k];
        cnt++;
      }
      // No real neighbour to judge against ⇒ a run of the marker value ⇒ inserted, not signal.
      if (!cnt || Math.abs(O2_BEAT_MARKER - sum / cnt) > O2_MARKER_ISOLATION) {
        gap[i] = 1;
        beats.push(i);
        rejected++;
      } else kept++;
    }
    // `rejected`/`kept` keep their names: they are a published contract (trio-batch, ppg-gap-bridge-scan,
    // the crystal-timebase gate). `beats` is additive — the same rows, as positions rather than a count.
    return { gap, rejected, kept, beats };
  }
  /* ── §∅ ABSENCE-AS-VALUE — PINNED SPANS ────────────────────────────────────────────────────
     A sample held at the stream's OBSERVED RANGE EXTREME carries no measurement. Both ends are one
     mechanism: on the O2Ring the floor (0) and the ceiling (199/200) are entered the same way, and
     on the Verity the 2,096,921 ceiling is the same shape. Detection is on the LEVEL, never on a
     value list — 0, 199 and 19600 are all facts about one device at one moment, and a rule that
     names them cannot see the next device.

     🔴 THE RULE IS NOT "CONSTANT RUN", AND THAT WAS MEASURED, NOT ASSUMED (2026-09-06, 04:53 file,
     843,032 samples). Legitimate plateaus reach 5-9 samples ROUTINELY (p50=1, p90=4, p99=14,
     p99.9=31, p99.99=48), and the damaging band is 10-40 — i.e. the two distributions OVERLAP, so
     no run-length threshold separates them. Nor is it a transition rule: the events RAMP in and out
     at ~7 LSB/sample (`75 68 62 55 48 41 34 27 21 14 8 3 | 0…0 | 1 7 16 27 36 46 55`), so there is
     no entry step to key on. An earlier "zero runs have mean boundary step 71.93" was an ARTIFACT —
     44.9 % of zero runs have a 156 beat marker adjacent, and the marker was the step.

     ⚠️ MARKER EXCLUSION IS LOAD-BEARING. An isolated 156 is a DOCUMENTED INSERTED ROW (capture-host
     `oxyii.py PPG_BEAT_MARKER`, one per ring-detected beat), not a sample. Left in, it sits INSIDE a
     span and splits it: recall 95.8 % → 100 % on the acceptance file once markers are transparent,
     and the sibling geometry test goes 60 % → 121/121. Removing it is DECODING the stream, not
     filtering data — which is why it is keyed on the documented marker rule and not on the value 156
     appearing anywhere. */
  const PIN_MIN_RUN = 5; // samples; below the 10-40 damage band, above nothing legitimate at an extreme
  /* A HELD RUN — one value for this many samples, at ANY value. The ring holds its idle value (100)
     when it finds no pulse, and 100 is the middle of its range, so the rail rule above cannot see it.
     200 is the cut the capture writer ships for this stream (`writers.py` `T_STUCK`). Measured over
     the archive to 2026-12-18 (`tools/stuck-run-lengths.mjs --stream ring-ppg`, 848 files with
     samples, 485 M samples): every run of 200 or longer sits at 99, 100 or 101, or at the ceiling,
     and the longest run at any other value is 191. The Verity holds no value for more than 72. */
  const PIN_HELD_RUN = 200;
  const PIN_RAIL_SCAN_VALUES = 8; // occupied values scanned inward from the edge (capture-host _RAIL_SCAN_VALUES)
  const PIN_RAIL_GAP_MAX = 4; // the scan stops at a value gap wider than this (_RAIL_GAP_MAX)
  const PIN_RAIL_SPIKE_MIN = 5; // a rail out-counts its nearest occupied neighbour by this (_RAIL_SPIKE_MIN)
  const PIN_MERGE = 8; // fragments this close are one event (23.8 % of zero runs are fragments)
  /* ⚠️ These are the RECOMPUTE defaults. When a `_PPGRUNS.txt` sidecar is present its comment line
     carries the parameters that actually produced the rows, and THE FILE WINS for what was observed
     — a later default change must not be able to rewrite history. Single-sourcing with the Python
     writer's defaults (kernel-constants.js + a parity gate reading both) lands with that writer;
     until it exists there is nothing to pair with, and moving a constant into the spine churns all
     8 bundles' manifestHash for no reader. */
  /* ── §∅ P5 clause 2: READ `_PPGRUNS.txt`, AND CROSS-CHECK IT — never one witness ──────────────
     Owner ruling (P5, 2026-09-12): read the sidecar AND cross-check it against the in-JS derivation,
     because "the writer saw the live stream; the samples are a second witness", and **a DISAGREEMENT
     IS ITSELF A FINDING** about one of the two that must surface rather than be silently resolved.
     Clause 1 (exclude a pinned span like a gap) landed in #2531; this is the second witness that PR
     was explicitly deferred from.

     🔴 "THE FILE WINS" IS SCOPED TO WHAT THE FILE COULD SEE, AND THE SCOPING IS LOAD-BEARING.
     `PIN_MIN_RUN`'s note above records that the sidecar's comment line carries the parameters that
     produced its rows and that THE FILE WINS for what was observed — correct, and it stops a later
     default change rewriting history. Applied without a scope it does the opposite of its purpose.
     Measured over all 186 `_PPGRUNS.txt` in the corpus: the writer gates emission at `min_run=200`
     (185 of 186 headers) while this file's recompute default is `PIN_MIN_RUN = 5`, and §∅ records the
     O2Ring blanking as 149 runs, 105 of them >= 10 samples, longest 78. 78 < 200, so the sidecar
     CANNOT observe the blanking P5 exists to exclude. One real file states it outright:
     `total_runs=122003 mean_run=1.88 examined=228954` with `runs=0` — 229k samples examined, 122k
     runs found, nothing emitted. Corpus-wide: 105,612,378 runs detected, 61 rows emitted.

     So a bare "the file wins" would read that emptiness as "no blanking" and delete the exclusion on
     147 of 186 files. A threshold-gated NON-OBSERVATION is not an observation of absence — §∅ one
     layer up, at the precedence rule instead of at the value. The scoping:

       - run length >= the FILE's own `min_run` -> the sidecar is authoritative (it looked, and what
         it recorded is what the live writer actually saw);
       - below the file's `min_run`             -> the sidecar is SILENT, not empty, so the in-JS
         derivation stands there;
       - header absent/unparseable              -> parameters UNKNOWN, so no cross-check is possible
         and none is claimed, never a default.

     ⚠️ THE CROSS-CHECK IS LIKE-FOR-LIKE OR IT IS NOISE. The in-JS side is re-derived at the FILE's
     parameters, never at ours; comparing a min_run=5 derivation against a min_run=200 sidecar would
     report a parameter difference as a disagreement on every file in the corpus — the
     same-name-two-populations error with a threshold in place of a denominator. */
  function parsePinnedRuns(text) {
    /* ∅ A PRESENT, EMPTY SIDECAR IS NOT AN ABSENT ONE (owner-deputy ruling 2026-11-26, board #9027).
       The writer stamps its own `# stream=… rule=…` header the moment it opens a new file
       (`capture-host/writers.py` `_RunSidecar` and `_SeamSidecar`), and that header sits in a 64 KB
       buffer. So a capture that stopped before the first flush leaves exactly 0 bytes, which the box
       side already names (`capture-host/solid_night_inputs.py` `_sidecar_unflushed`). A HEADER-ONLY
       file is the other fact — a rule stated and no run found — and it still parses below.
       An ABSENT text therefore answers `null`, and an EMPTY one answers a NAMED REFUSAL: the
       validity is absent here, and it is never zero runs. */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    const out = /** @type {any} */ ({
      params: null,
      minRun: null,
      mergeGapMax: null,
      rows: [],
      byChannel: Object.create(null),
      malformed: false,
      emitted: 0,
      runsDetected: null,
      examined: null,
      sawHeader: false,
      comparable: false
    });
    const lines = text.split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        /* The RULE line. `min_run` is the only field precedence depends on, so it is the only one
           whose absence makes the file uncomparable; the rest are carried for the report. */
        if (!out.params && /\bstream=/.test(line) && /\bmin_run=/.test(line)) {
          out.params = line.replace(/^#\s*/, '');
          const mr = /\bmin_run=(\d+)/.exec(line);
          const mg = /\bmerge_gap_max=(\d+)/.exec(line);
          if (mr) out.minRun = +mr[1];
          if (mg) out.mergeGapMax = +mg[1];
        }
        const fin = /\btotal_runs=(\d+)/.exec(line);
        if (fin) out.runsDetected = (out.runsDetected || 0) + +fin[1];
        const ex = /\bexamined=(\d+)/.exec(line);
        if (ex) out.examined = (out.examined || 0) + +ex[1];
        continue;
      }
      if (/^Phone timestamp;/.test(line)) {
        out.sawHeader = true;
        continue;
      }
      const c = line.split(';');
      if (c.length < 8) {
        out.malformed = true;
        continue;
      }
      /* ∅ — AN EMPTY FIELD IS NOT SAMPLE 0 (Tern #25055, D17). `+''` is 0, so a row with no start
         field became a run from the first sample, under rule `sidecar`, and it blanked live signal.
         The start is a whole number, 0 or more. The count is a whole number, 1 or more. A row that
         states anything else is malformed: a damaged sidecar blanks less, it never invents a run. */
      if (!/^\s*\d+\s*$/.test(c[3]) || !/^\s*\d+\s*$/.test(c[4]) || !(+c[4] >= 1)) {
        out.malformed = true;
        continue;
      }
      const first = +c[3];
      const n = +c[4];
      const ch = (c[1] || '').trim();
      /* ∅ An empty value field is a run whose value nobody recorded, not a run held at 0. The span comes
         from the start and the count, so the row stays good. */
      const value = c[2].trim() === '' || !Number.isFinite(+c[2]) ? null : +c[2];
      const row = { stream: ch, value: value, first: first, n: n };
      out.rows.push(row);
      if (!out.byChannel[ch]) out.byChannel[ch] = [];
      out.byChannel[ch].push(row);
      out.emitted++;
    }
    /* A sidecar with no rule line cannot be compared against anything; an EMPTY one that DOES carry
       its rule is a real observation at that rule — the writer looked and emitted nothing. Those are
       different facts and the flag keeps them apart. */
    /* ∅ TEXT THAT IS NOT A RUNS FILE IS NOT A RUNS FILE WITH NO RUNS (Tern #26958). With no rule line,
       no column header, no final line and no data row, nothing in the text came from the writer: a web
       page or a damaged file says nothing about the signal. It gets its own reason, because "empty" is
       false for it. One of the four is enough to read the file, so a bad row beside a header keeps
       the good rows. The twin in `oxydex-dsp.js` has the same rule. */
    if (!out.params && !out.sawHeader && out.runsDetected == null && out.examined == null && !out.rows.length) return { err: 'sidecar-unreadable' };
    /* ∅ A BAD ROW IS A RUN THAT NOBODY CAN READ (Tern #27024). When each data row is bad, "zero runs" has
       no support, so the answer is a refusal under the name ECGDex gives this state. The key exists on
       this road only. One good row is enough to keep the file, with the flag. */
    if (out.malformed && !out.rows.length) out.err = 'runs-rows-unplaced';
    out.comparable = out.minRun != null;
    return out;
  }

  /* ── §∅ P5 clause 2: TWO POPULATIONS, AND THEY ARE NOT COMPARABLE ─────────────────────────────
     🔴 THIS FUNCTION USED TO REPORT `agreed`/`disagreed`. THAT WAS WRONG AND THE CORPUS SAYS SO.
     The two producers do not apply the same rule:

       `_PPGRUNS.txt`   rule=stuck   — a constant run at ANY value
       `pinnedSpans`                 — a constant run at an observed RAIL (an extreme)

     Measured on `…_20260910210517_PPG.txt`, observed range lo=0 hi=200: the sidecar's 5919-sample
     (47 s) run sits at **value 100 — mid-range**, and the samples there read
     `100,100,100,100,100,100,100,100,100,100`. `pinnedSpans` cannot see it and is not
     malfunctioning; it is doing what it says. Across the 61 emitted rows in the corpus, **8 are at a
     rail and 53 are mid-range** — 87 % structurally invisible to the rail rule.

     So an `agreed`/`disagreed` axis would differ on 53 of 61 rows BY CONSTRUCTION and report a RULE
     difference as a finding. That is one name over two populations, which is the error this file
     keeps meeting; it does not become correct by being softened, so the words are gone rather than
     renamed. A reader who sees "agreed" will compare, and the comparison has no meaning here.

     ⚠️ AND THE GAP IS OURS, NOT THE SIDECAR'S. §∅: *"Key on RUN LENGTH, never on value
     membership"*, because *"a hardcoded != 0 fixes zero and misses the next sentinel — an in-range
     value can do the same thing."* `pinnedSpans` keys on being at an extreme, which IS value
     membership, and a 47-second frozen mid-range reading is the next sentinel, already in the
     corpus. On this evidence the sidecar's rule is the more §∅-conformant of the two. Widening the
     in-JS detector is a SEPARATE unit — a PR that both narrows a claim and widens a detector is two
     units wearing one number.

     What this therefore publishes: each population under its own name with its rule stated, one
     geometric overlap count that carries no epistemic claim, and the threshold question kept
     separate because it is real and independent. */
  function crossCheckPinned(sidecar, derivedAtFileParams) {
    const v = /** @type {any} */ ({
      /* NOT "comparable" — the rules differ, so the populations are never comparable in the sense
         that word invites. This says only whether the file declared parameters we could read. */
      sidecarReadable: false,
      reason: /** @type {string | null} */ (null),
      fileRule: 'stuck-any-value',
      derivedRule: 'rail-pinned',
      rulesComparable: false, // permanently false, and stated rather than implied
      fileMinRun: null,
      fileSpans: 0,
      derivedSpans: 0,
      /* Spans the two rules happened to cover the same samples for. GEOMETRIC ONLY — it says the
         intervals overlap, never that two detectors agreed about a measurement. Named so it cannot
         be read as corroboration. */
      coincidentSpans: 0,
      /* The threshold question, which IS real and independent of the rule difference: a derived span
         shorter than the file's own `min_run` is one the writer never examined. Not a conflict. */
      sidecarBlind: 0
    });
    if (!sidecar) {
      v.reason = 'no-sidecar';
      return v;
    }
    if (!sidecar.comparable) {
      /* Header absent or unparseable — 1 of 186 in the corpus, so this is a real branch. We know
         nothing about what the writer was looking for, so we assert nothing. */
      v.reason = 'sidecar-parameters-unknown';
      v.fileSpans = sidecar.emitted;
      return v;
    }
    v.sidecarReadable = true;
    v.fileMinRun = sidecar.minRun;
    v.fileSpans = sidecar.emitted;
    const fileRanges = sidecar.rows.map((r) => [r.first, r.first + r.n - 1]);
    const derived = derivedAtFileParams || [];
    v.derivedSpans = derived.length;
    const overlaps = (a, b) => a[0] <= b[1] && b[0] <= a[1];
    for (const d of derived) {
      const n = d[1] - d[0] + 1;
      if (n < sidecar.minRun) {
        v.sidecarBlind++;
        continue;
      }
      for (let i = 0; i < fileRanges.length; i++) {
        if (overlaps(d, fileRanges[i])) {
          v.coincidentSpans++;
          break;
        }
      }
    }
    return v;
  }

  function pinnedSpans(x, opts) {
    const o = opts || {};
    const n = x.length;
    if (!n) return { spans: [], lo: null, hi: null };
    const minRun = o.minRun != null ? o.minRun : PIN_MIN_RUN;
    const merge = o.merge != null ? o.merge : PIN_MERGE;
    let lo = Infinity,
      hi = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = x[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!(hi > lo)) return { spans: [], lo, hi };
    /* 🔴 AN EXTREME MUST BE HELD, NOT MERELY REACHED — or every peak is a span.
       Found by the clean-stream assertion in `ppgdex-dsp · absence-as-value`, which six real files
       could not have found: every real file tested carried anomalies, so its observed extremes were
       anomalous BY CONSTRUCTION. On a genuinely clean quantised pleth the min and max ARE the
       troughs and peaks, and a smooth signal LINGERS at its own peak (a 128-sample-period sine holds
       its quantised max ~14 samples, past any min_run), so the first draft flagged 16 spans on 2000
       clean samples.
       The discriminator is the histogram, and it states the physics directly: a clean signal PASSES
       THROUGH its extreme, so the extreme's count is comparable to its neighbours'; a pinned signal
       is HELD there, so the extreme is a spike against a sparse approach. A percentile test does NOT
       work here and was tried first — a planted anomaly large enough to matter contaminates the very
       percentile meant to exclude it (30 samples in 2000 put p1 inside the anomaly). */
    /* "Near" is the next few DISTINCT OCCUPIED values inward, never a fraction of the range. A
       fraction breaks exactly where it matters: on a Verity stream the range is dominated by the
       anomaly itself (−801,953 … 2,096,921), so 5 % of it is ~145,000 LSB and the approach window
       swallows ordinary signal, making a real 41-sample rail event fail to qualify. The distinct-
       value form is scale-free and works on an 8-bit ring and a 24-bit Verity unchanged. */
    const freq = new Map();
    for (let t = 0; t < n; t++) freq.set(x[t], (freq.get(x[t]) || 0) + 1);
    const vals = Array.from(freq.keys()).sort((a, b) => a - b);
    /* 🔴 THE RAIL IS NOT ALWAYS THE OBSERVED EXTREME. Measured on the 04:53 ring file: value 199
       carries 2,596 samples, 200 carries 304 and 198 carries 75 — so the rail is 199 and the
       observed MAXIMUM is a rare overshoot sitting one quantum above it. Keying on min/max would
       look for the ceiling at 200, find 304 samples against a 2,596-sample neighbour, and conclude
       the ceiling does not qualify — silently losing the entire ceiling class on every ring file.
       So the rail is the HISTOGRAM SPIKE NEAREST THE EDGE, not the edge: scan the outermost few
       occupied values and take the dominant one. On the floor that is the extreme itself (0); on
       the ceiling it is one in. */
    const steps = [];
    for (let k = 1; k < vals.length; k++) steps.push(vals[k] - vals[k - 1]);
    steps.sort((a, b) => a - b);
    const _quantum = steps.length ? steps[steps.length >> 1] || 1 : 1;
    const railAt = (end) => {
      const at = (k) => (end === 'lo' ? vals[k] : vals[vals.length - 1 - k]);
      const cnt = (k) => freq.get(at(k)) || 0;
      /* Scan inward from the edge, STOPPING at a value gap — so the window never reaches across an
         empty region into the bulk and picks a bulk value as the "rail" (it did, and flagged every
         clean peak). Then take the dominant value in the window. */
      let take = 1;
      while (take < Math.min(PIN_RAIL_SCAN_VALUES, vals.length) && Math.abs(at(take) - at(take - 1)) <= PIN_RAIL_GAP_MAX) take++;
      let best = null,
        bestC = -1;
      for (let k = 0; k < take; k++)
        if (cnt(k) > bestC) {
          bestC = cnt(k);
          best = at(k);
        }
      /* 🔴 AND IT MUST BE A SPIKE. Isolation alone is NOT sufficient, and the counter-example is
         real: a Verity stream's minimum is a single sample sitting 556 quanta from anything else —
         utterly isolated, and an outlier rather than a pin. Under "stands alone ⇒ rail" it invents
         a floor class on every Verity file. Measured spike ratios against the nearest occupied
         neighbour inward, over eight files: ring floor 34.3-43.0x · ring ceiling 16.4-38.4x ·
         Verity ceiling 41.0x and 9.0x · clean sine 2.3-2.4x · Verity floor 1.0x. The 5x bound
         clears clean signal by ~2x and sits ~1.8x below the weakest real rail — measured, not
         chosen, and matched to capture-host `_RAIL_SPIKE_MIN` so the two ports agree. */
      const neighbour = take < vals.length ? cnt(take) : 0;
      return bestC >= PIN_RAIL_SPIKE_MIN * Math.max(1, neighbour) ? best : null;
    };
    const railLo = railAt('lo'),
      railHi = railAt('hi');
    const loQualifies = railLo != null,
      hiQualifies = railHi != null;
    /* ANNOTATION ROWS ARE A PER-STREAM PARAMETER, not a value this rule knows. `opts.annotations`
       is the set of values the CAPTURE FORMAT inserts as rows rather than measures — the ring's
       beat marker {156}, empty for a Verity. Passing it in is what makes the merge portable without
       making it value-agnostic: a device that changes its marker changes the parameter, and a real
       sample never becomes mergeable. (Ruled 2026-09-06 over a value-agnostic merge: the sidecar
       asserts "not measured", and a real sample of value 1 inside a 0-run WAS measured, so merging
       across it fabricates absence — §∅'s own mirror. The only measured basis for merging is the
       22 % marker-split figure, taken with markers stripped, which this rule reproduces exactly.)
       An annotation counts only when ISOLATED, matching capture-host's own definition; a RUN of the
       marker value is signal that happens to sit there and must not be stepped over. */
    const eightBit = lo >= 0 && hi <= 255;
    const ann = o.annotations != null ? o.annotations : eightBit ? [O2_BEAT_MARKER] : [];
    const isAnn = (v) => {
      for (let k = 0; k < ann.length; k++) if (ann[k] === v) return true;
      return false;
    };
    const skip = new Uint8Array(n);
    if (ann.length) for (let t = 0; t < n; t++) if (isAnn(x[t]) && (t === 0 || !isAnn(x[t - 1])) && (t === n - 1 || !isAnn(x[t + 1]))) skip[t] = 1;
    const pinned = (v) => (loQualifies && v <= railLo) || (hiQualifies && v >= railHi);
    const spans = [];
    let i = 0;
    while (i < n) {
      if (skip[i] || !pinned(x[i])) {
        i++;
        continue;
      }
      /* MERGE STEPS OVER ANNOTATION ROWS ONLY — never over real samples. Matched to capture-host
         `nightqc.py _ANNOTATION_GAP_MAX = 8` so the two sidecars agree on span count, and it is the
         more defensible rule on its own: stepping over a marker is DECODING (the row is not a
         sample), while stepping over real samples is a judgement that the signal did not really
         return. Priced on the 04:53 file: annotation-only gives 170 spans / 5,650 samples, gap-over-
         any-non-pinned gives 166 / 5,968 — a 2.4 % span difference, so this is a semantic choice
         rather than a tuning one. Observed marker runs there are 99.6 % singletons, max 6, so 8
         clears the corpus and exists against a future burst. */
      let j = i,
        gap = 0;
      while (j < n) {
        if (pinned(x[j])) {
          gap = 0;
          j++;
        } else if (skip[j]) {
          gap++;
          if (gap > merge) break;
          j++;
        } else break;
      }
      while (j > i && !pinned(x[j - 1])) j--; // a span ends on a pinned sample, never on annotation
      if (j - i >= minRun) {
        /* The label follows WHICH EXTREME the span's own samples sit at — not a comparison against
           `lo`, which mislabels every ceiling span as 'hi' even when only the floor qualified. */
        let atLoN = 0,
          atHiN = 0;
        for (let t = i; t < j; t++) {
          if (loQualifies && x[t] <= railLo) atLoN++;
          else if (hiQualifies && x[t] >= railHi) atHiN++;
        }
        spans.push({ first: i, n: j - i, value: x[i], end: atLoN >= atHiN ? 'lo' : 'hi', rule: 'pinned' });
      }
      i = Math.max(j, i + 1);
    }
    /* `held` stays beside `spans` and never joins it: the spans are the RAIL census, and the sidecar
       cross-check and the export both count them as that. */
    return { spans, held: heldRuns(x, railHi), lo, hi, railLo, railHi, loQualifies, hiQualifies, eightBit, annotations: ann };
  }

  /* THE RUNS WHERE EVERY CHANNEL HOLDS ITS VALUE TOGETHER, longer than `minRun` samples. The caller
     gives the limit in TIME (`PI_ABSENT_MIN_SEC` × the rate of the record), so the limit is the same
     2 s at 55 Hz and at 125 Hz. `heldRuns` has a limit in samples (`PIN_HELD_RUN`), which is 3.6 s
     at 55 Hz, so a lost run of 2.6 s was in no census and stayed in the perfusion index (board
     #20164, ruling #20183). A sample that is not finite on a channel ends the run on that channel.
     Returns inclusive [first, last] pairs, as `envelopeAbsent` does. */
  function heldTogether(chs, minRun) {
    /** @type {Array<[number, number]>} */
    const out = [];
    if (!Array.isArray(chs) || !chs.length || !(minRun >= 1)) return out;
    const n = chs[0].length;
    for (const c of chs) if (!c || c.length !== n) return out;
    let first = 0;
    for (let i = 1; i <= n; i++) {
      let same = i < n;
      for (let c = 0; same && c < chs.length; c++) if (chs[c][i] !== chs[c][i - 1]) same = false;
      if (same) continue;
      if (i - first > minRun) out.push([first, i - 1]);
      first = i;
    }
    return out;
  }

  /* The runs of one value that are too long for a pulse, wherever the value sits. `ceiling` is the
     qualified top rail or null: a run there is a measurement at its bound (owner, 2026-09-18), so it
     is not reported here. */
  function heldRuns(x, ceiling) {
    const out = [];
    const n = x.length;
    let first = 0;
    for (let i = 1; i <= n; i++) {
      if (i < n && x[i] === x[first]) continue;
      if (i - first >= PIN_HELD_RUN && !(ceiling != null && x[first] >= ceiling)) out.push({ first, n: i - first, value: x[first] });
      first = i;
    }
    return out;
  }

  /* ── PG-4 · THE ENVELOPE SHARE IS A TIME SHARE, AND ITS DENOMINATOR IS THE RECORD ────────────
     `coveragePct` is defined by the bus contract as the ENVELOPE share — `dex-contracts.js`:
     "null = UNMEASURABLE (no envelope), never a defaulted 100". This node published a BEAT share
     under that name, and a span with no pulse places no beat, so it entered neither side of the
     division: a 600 s record whose last 300 s sat at the optical floor read 96 % coverage beside
     its own `flatline 50 % of samples`. The sibling node already computes the right quantity
     (`ecgdex-dsp.js`, `coveragePct = activeSec / spanSec`), so this is the twin of a shipped shape
     rather than a new definition.

     A SAMPLE IS UNMEASURED WHEN EVERY OPTICAL CHANNEL IS PINNED AT ITS FLOOR THERE, so the
     quantity is the INTERSECTION of the floor-pinned spans across channels, never a per-channel
     count: one live LED is enough for the envelope to hold signal, and summing per-channel counts
     would charge the same wall-clock second up to three times.

     THE CEILING STAYS OUT OF IT. The owner's 2026-09-18 ruling makes a saturated run a measurement
     at its bound — strictly more than "not measured" — so only `end === 'lo'` subtracts here.

     IT INHERITS ONE BLINDNESS, DELIBERATELY AND NAMED: `pinnedSpans` returns no span for a
     single-valued channel (`if (!(hi > lo))` above), so a WHOLLY dead record still reports a full
     envelope. That is C2 of the same source and the scope of PG-5, which answers `state: absent`
     for a constant channel as `ecgRails` does. This function reads the census it is given; it does
     not re-derive one, and it must not paper over a census that saw nothing.

     A channel whose span list cannot be read answers `null` for the whole record. An unreadable
     census decides nothing — it never reads as full coverage (§∅). */
  function envelopeAbsent(spanSets, n) {
    if (!Array.isArray(spanSets) || !spanSets.length || !(n > 0)) return null;
    /** @type {Array<[number, number]>|null} */
    let acc = null;
    for (const sp of spanSets) {
      if (!sp || !Array.isArray(sp.spans)) return null;
      /** @type {Array<[number, number]>} */
      const iv = [];
      /* A CONSTANT CHANNEL HELD NO SIGNAL, and its own extremes say so. `pinnedSpans` returns an
         EMPTY span list when `!(hi > lo)`, so a wholly dead channel reports nothing to subtract and
         a count-based reader calls the record fully covered — the second case C1 measured
         (`coveragePct 100` on a 300 s record at the ambient level). The set carries its own `lo` and
         `hi`, so the evidence is already here: one value over the whole channel is no envelope at
         all, and this charges the whole record against that channel.
         ⚠️ This does NOT discharge C2. The published `flatline` cell still reports a measured 0 % on
         such a channel, and answering `state: absent` there is PG-5's scope. This only stops the
         ENVELOPE share from reading a dead channel as a live one. */
      if (sp.lo != null && sp.hi != null && Number.isFinite(sp.lo) && Number.isFinite(sp.hi) && !(sp.hi > sp.lo)) {
        iv.push([0, n - 1]);
      }
      for (const sn of sp.spans) {
        if (sn.end !== 'lo' || !(sn.n > 0) || !Number.isFinite(sn.first)) continue;
        iv.push([sn.first, Math.min(n - 1, sn.first + sn.n - 1)]);
      }
      /* A CHANNEL THAT HOLDS ONE VALUE MEASURED NO PULSE THERE, at whatever value it holds. The ring
         idles at 100, the middle of its range, so a record whose second half was idle read a full
         envelope while the same record at 0 read half of one. */
      for (const h of sp.held || []) iv.push([h.first, Math.min(n - 1, h.first + h.n - 1)]);
      iv.sort((a, b) => a[0] - b[0]);
      /* ONE UNION PER CHANNEL. A run held at the floor is a rail span AND a held run, so the two
         lists overlap, and a sum over both would charge the same sample twice. */
      /** @type {Array<[number, number]>} */
      const own = [];
      for (const v of iv) {
        const last = own.length ? own[own.length - 1] : null;
        if (last && v[0] <= last[1]) last[1] = Math.max(last[1], v[1]);
        else own.push([v[0], v[1]]);
      }
      if (acc == null) {
        acc = own;
      } else {
        /** @type {Array<[number, number]>} */
        const out = [];
        let i = 0,
          j = 0;
        while (i < acc.length && j < own.length) {
          const lo = Math.max(acc[i][0], own[j][0]),
            hi = Math.min(acc[i][1], own[j][1]);
          if (lo <= hi) out.push([lo, hi]);
          if (acc[i][1] < own[j][1]) i++;
          else j++;
        }
        acc = out;
      }
      if (!acc.length) break;
    }
    if (acc == null) return null;
    let absent = 0;
    for (const sp of acc) absent += sp[1] - sp[0] + 1;
    // `spans` is the same intersection as closed index pairs, for a reader that must leave those samples out.
    return { absent: Math.max(0, Math.min(n, absent)), of: n, channels: spanSets.length, spans: acc };
  }

  /* ── SETTLING WIDENING — DERIVED, never a shipped constant ──────────────────────────────────
     A span's damage is not confined to the span: the filter rings on either side of it. How far is
     NOT a constant — it is LOGARITHMIC in the artifact's size, because settling to a FIXED threshold
     takes t = tau · ln(A0 / A_thresh). Measured against the derivation:
        ECG  derived 258 ms vs measured 320 ms (1.24x)   causal one-pole cascade, f_hp 5 Hz, 167 sd
        PPG  derived 3.98 s vs measured 2.79 s (0.70x)   filtfilt biquad,  f_hp 0.5 Hz,  26 sd
     A naive 3·tau understates ECG by 3.4x, which is exactly the unexplained factor an earlier note
     recorded: 3·tau settles to 5 % of the INITIAL amplitude, while the measurement threshold is 5 %
     of the SIGNAL's scale — for a 167-sd excursion that is 3340x down, i.e. 8.1·tau.

     ⚠️ `scale` MUST NOT be a statistic the artifact inflates. A span raises the local (and the
     whole-record) sd, so feeding that back in would RAISE the threshold and SHORTEN the widening
     exactly where the artifact is largest. Pass a robust scale computed with the spans excluded.
     ⚠️ `displacement` must be measured against the baseline OUTSIDE the marker-excluded window, or
     an adjacent 156 inflates A0 and the log term with it. */
  const PIN_WIDEN_MAX_TAU = 9; // ln(A0/A_thresh) stays in 6-9 for any plausible excursion — assert, don't tune
  function settlingWidenSec(displacement, scale, fHp, zeroPhase) {
    if (!(displacement > 0) || !(scale > 0) || !(fHp > 0)) return null;
    const tau = (zeroPhase ? 2 : 1) / (2 * Math.PI * fHp);
    const ratio = displacement / (0.05 * scale);
    if (!(ratio > 1)) return 0;
    return tau * Math.min(Math.log(ratio), PIN_WIDEN_MAX_TAU);
  }

  // Host-anchor spacing, in accepted rows. 500 ≈ 2.8 s at 176 Hz, giving ~2400 anchors on a 190 min
  // file — the geometry the running-median window was tuned against (clock.js CK_AXIS_WIN).
  const PPG_AXIS_EVERY = 500;
  /* Bounds for the mid-file device-counter resync discriminator in parsePPG / parseSensorXYZ below.
     The SAME numbers ECGDex uses (`ECG_RESYNC_BOUND_MS` / `ECG_GAP_CEIL_MS`) and MotionDex mirrors
     (`MOTION_RESYNC_BOUND_MS` / `MOTION_GAP_CEIL_MS`), because all three nodes are reading the same
     step in the same device's several files and a second constant would eventually disagree with the
     first. Gate-asserted equal to ECGDex's in the `ppgdex-clock-seam` group. */
  const PPG_RESYNC_BOUND_MS = 60000;
  /* ── THE HOST-SPAN ARM'S OWN BOUND (F2) ─────────────────────────────────────────────────────────
     A file whose counter is absent on every row has one clock left, the host stamp, and the rate can
     only be the span over the rows. That span averages over every hole in the file, so the arm
     publishes the holes it found: the largest single host gap, the row it sits at, and the share of
     the span it takes. The share also carries the one refusal, and the bound is not tuned to the
     data: at a half, one gap is larger than every other gap added together, so the rows are two
     recordings with a majority-length hole between them rather than one stretch (§∅: a
     DISCONTINUITY refuses, reduced COVERAGE annotates). MEASURED over the whole optical corpus on
     2026-12-03, 654 files of 5584 carry a dead counter on every row. Their median gap share is 0.097,
     so the median file keeps its rate with the hole published, and 35 of the 654 read over a half. */
  const PPG_HOST_GAP_SHARE = 0.5;
  const PPG_GAP_CEIL_MS = 86400000;
  /* ── THE OFFSET-STEP BOUND — A DIFFERENT EVENT, A DIFFERENT NUMBER ──────────────────────────────
     The two constants above find a step in the DEVICE COUNTER. This one finds a step in the OFFSET
     (`hostElapsed − devElapsed`), which is a different event and, measured, the common one: on
     2026-09-28 the ring's counter stepped once, and the offset stepped five times.

     WHAT THE SIGN SAYS THE EVENT IS. At three of that night's four dropout boundaries the offset
     steps by the full gap — the DEVICE column advances while the host clock stands still. A stall
     would look the opposite way round. What advances a device counter while the phone's clock does
     not is the ring DUMPING WHAT IT BUFFERED while the link was down: a REPLAY on reconnect, stamped
     by the phone as fast as it arrives. So the right correction is a STEP OF THE OFFSET, not a rate —
     and quoting one rate across it turns a 47-second replay into 3575 ppm of imaginary drift.
     (The fourth boundary, the LARGEST at +89.9 s, steps the offset by −0.01 s: both clocks advanced,
     so it is an ordinary dropout and is not a seam. A rule keyed on dropouts would re-anchor there on
     nothing; this one is keyed on the offset and does not.)

     🔴 PRE-STATED FROM NIGHTS THIS NUMBER DOES NOT JUDGE, which is the only way a threshold may be
     chosen (§🧾: a threshold derived from the data it judges is UNKNOWN). Measured over the four
     independent 2026-09-19 O2Ring recordings — 5195, 414, 327 and 6446 anchors — the anchor-level
     |Δoffset| p99.9 is 729.1, 1896.6, 1430.3 and 4133.5 ms. 10 000 ms clears the worst of them by
     2.4x.

     ⚠️ AND THE TIGHTER BOUND WAS REJECTED FOR THIS REASON, not overlooked. 1000 ms fits 2026-09-28
     better — seven segments, six at 30–53 ms residual RMS — but the same four nights show NO GAP to
     put it in: 09-19 224525 carries 125 jumps in an unbroken continuum from 203 ms to 5046 ms, and
     the largest ratio-gap below 10 s sits at a different magnitude on every night (2123, 522, 562,
     203 ms). A bound inside that continuum is fitted to whichever night chose it. The cost of
     choosing 10 000 is honest and is paid in the open: the sub-threshold replays stay INSIDE their
     segments, those segments are then not flat, and they report UNKNOWN for rate instead of a ppm. */
  const PPG_OFFSET_STEP_BOUND_MS = 10000;
  /* A host stamp that jumps by one hour on one row is a change of the zone, not an hour of silence
     (Tern #26806). The tolerance covers the delivery jitter of the two rows. */
  const PPG_ZONE_JUMP_MS = 3600000;
  const PPG_ZONE_JUMP_TOL_MS = 5000;
  /* A segment must span at least this to support a RATE. ECGDex's number, for ECGDex's reason — it
     gates its own `fs` correction at 2400 s — rather than a second one invented here. */
  const PPG_RATE_MIN_SPAN_S = 2400;
  /* Flat ENOUGH to quote a rate: the residual about the segment's flat offset, compared with that
     segment's OWN anchor-to-anchor jitter. Not a fitted millisecond count — a segment whose residual
     is several times its own jitter contains structure the flat model has not removed, whatever the
     absolute size of either. */
  const PPG_FLAT_RESIDUAL_K = 3;
  /* THE TWO CLOCKS MOVE APART. Over this, one step between two neighbour anchors refuses the rate of the
     whole file, because the step divided by the span is no rate of an oscillator. It is the bound of
     `motiondex-dsp.js:MOTION_AXIS_MAX_STEP_MS`, and it reads the SMOOTHED `maxStepMs` for the same
     reason: one wild anchor moves the raw step and leaves the rate alone. */
  const PPG_AXIS_MAX_STEP_MS = 1000;
  /* The largest divergence jump between two neighbour anchors. `at` is the anchor after the jump. */
  function _ppgLargestJump(anchors) {
    let best = null;
    for (let i = 1; i < anchors.length; i++) {
      const devGapMs = anchors[i].devMs - anchors[i - 1].devMs;
      const jumpMs = anchors[i].hostMs - anchors[i - 1].hostMs - devGapMs;
      if (isFinite(jumpMs) && (best === null || Math.abs(jumpMs) > Math.abs(best.jumpMs))) best = { at: i, jumpMs, devGapMs };
    }
    return best;
  }
  /* IS THE JUMP A PAUSE? Two honest clocks drift apart during a pause, by the rate times its length. So
     the rate of EACH side must predict the jump to within `limitMs`. A step that hides in a pause
     leaves a remainder and fails. A side that gives no clean rate of its own (too few anchors, or a
     second jump) decides nothing, and that answer is false too: an unknown does not keep a rate. */
  function _ppgIsPause(anchors, jump, limitMs) {
    if (!jump || typeof DexClock === 'undefined' || !DexClock.hostAxis) return false;
    return [anchors.slice(0, jump.at), anchors.slice(jump.at)].every((side) => {
      const ax = DexClock.hostAxis(side, {});
      if (!ax.ok || !Number.isFinite(ax.ppm) || ax.maxStepMs > limitMs) return false;
      return Math.abs(jump.jumpMs - (ax.ppm * jump.devGapMs) / 1e6) <= limitMs;
    });
  }
  /* The step that the axis carries, or null. */
  function _ppgAxisStep(ax) {
    return ax && ax.ok === true && Number.isFinite(ax.maxStepMs) && ax.maxStepMs > PPG_AXIS_MAX_STEP_MS ? ax.maxStepMs : null;
  }
  /* A step at an end is hidden by the running median, so `ppm` is right and the raw `spanPpm` is not. */
  function _ppgEndStep(ax) {
    return ax.ppm != null && ax.spanPpm != null && ax.spanMs != null && (Math.abs(ax.spanPpm - ax.ppm) * ax.spanMs) / 1e6 > PPG_AXIS_MAX_STEP_MS;
  }
  /* The reason names what was seen. It does not claim a step, because a pause can look the same. */
  function _ppgApartReason(stepMs) {
    return (
      'clock-apart — the two clocks move apart by ' +
      Math.round(stepMs) +
      ' ms between two neighbour anchors (limit ' +
      PPG_AXIS_MAX_STEP_MS +
      ' ms), and the rates on the two sides do not explain it as a pause, so there is no rate'
    );
  }
  function _ppgPauseReason(jump) {
    return (
      'clock-pause — the recording has a pause of ' +
      Math.round(jump.devGapMs / 1000) +
      ' s, and the two clocks move apart by ' +
      Math.round(Math.abs(jump.jumpMs)) +
      ' ms in it. The rates on the two sides explain this, so the rate holds'
    );
  }
  const PPG_END_STEP_REASON = 'clock-apart — the first or the last anchor stands more than ' + PPG_AXIS_MAX_STEP_MS + ' ms away from the rate, so the rate between the two ends is not given';

  const _ppgMedian = function (a) {
    if (!a.length) return null;
    const b = Array.prototype.slice.call(a).sort(function (x, y) {
      return x - y;
    });
    const m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  };

  /* ── THE RING'S OFFSET, AS SEGMENTS ─────────────────────────────────────────────────────────────
     `anchors` is the `{devMs, hostMs}` series parsePPG already collects. Split it where the OFFSET
     steps, take each segment's FLAT offset as the median of its own offsets, and report what each
     segment can and cannot support.

     THE MEDIAN, NOT THE MEAN OR THE ENDPOINTS, and that is the load-bearing choice. A replay does not
     land inside one anchor gap — it spreads over the anchors it covers, so the step has SHOULDERS
     (measured 2026-09-28: anchors 5930/5938, 2421/2429 and 3193/3200/3222 each cluster around one
     event). A mean or an endpoint difference takes those shoulders as signal; the median does not.
     The same shoulders are why the bound must sit above the event scale rather than inside it — a
     lower bound cuts a shoulder off as its own segment, which measured as two 8-anchor slivers with
     within-segment slopes of 12 057 and 15 060 ppm.

     WHAT IS PUBLISHED, AND WHAT IS REFUSED. `flatOffsetMs` describes the segment. `parsePPG` corrects
     with the segment's own `hostAxis` plus its own offset, and with this flat offset alone where that
     axis refused: removing a step is right whether or not a rate can be measured across what remains. The
     per-segment `ppm` is a DIAGNOSTIC and is published only when the segment can carry one —
     `PPG_RATE_MIN_SPAN_S` of span, three anchors, and a residual about the flat offset within
     `PPG_FLAT_RESIDUAL_K` times the segment's own jitter. Otherwise `ppm` is `null` and `rate` is
     'unknown' WITH the numbers that refused it, never a value with a caveat somewhere else. */
  function ppgOffsetSegments(anchors, boundMs) {
    const bound = boundMs == null ? PPG_OFFSET_STEP_BOUND_MS : boundMs;
    const a = (anchors || []).filter(function (x) {
      return x && isFinite(x.devMs) && isFinite(x.hostMs);
    });
    if (!a.length) return { ok: false, reason: 'no anchors', segments: [] };
    const off = a.map(function (x) {
      return x.hostMs - x.devMs;
    });
    const cuts = [0];
    for (let i = 1; i < a.length; i++) if (Math.abs(off[i] - off[i - 1]) > bound) cuts.push(i);
    cuts.push(a.length);
    const series = a.map(function (x, i) {
      return { devMs: x.devMs, off: off[i] };
    });
    const segments = [];
    for (let k = 0; k < cuts.length - 1; k++) {
      const lo = cuts[k],
        hi = cuts[k + 1];
      const o = off.slice(lo, hi);
      const flat = _ppgMedian(o);
      const spanS = (a[hi - 1].devMs - a[lo].devMs) / 1000;
      const jumps = [];
      for (let i = lo + 1; i < hi; i++) jumps.push(Math.abs(off[i] - off[i - 1]));
      const jitter = _ppgMedian(jumps);
      let sq = 0;
      for (let i = 0; i < o.length; i++) sq += (o[i] - flat) * (o[i] - flat);
      const rms = Math.sqrt(sq / o.length);
      const slopePpm = spanS > 0 ? ((o[o.length - 1] - o[0]) / 1000 / spanS) * 1e6 : null;
      const tooShort = spanS < PPG_RATE_MIN_SPAN_S;
      const tooFew = o.length < 3;
      const notFlat = jitter != null && rms > PPG_FLAT_RESIDUAL_K * jitter;
      const rated = !tooShort && !tooFew && !notFlat;
      segments.push({
        lo: lo,
        hi: hi,
        fromDevMs: a[lo].devMs,
        toDevMs: a[hi - 1].devMs,
        anchors: o.length,
        spanS: Math.round(spanS),
        flatOffsetMs: flat,
        residualRmsMs: rms,
        jitterMs: jitter,
        /* THE FLATNESS TEST AS ITS OWN TRI-STATE, not only as prose inside `rateReason`. The
           whole-file axis needs this one predicate too, and a second copy of
           `rms > PPG_FLAT_RESIDUAL_K * jitter` one layer up is how two layers drift apart. `null`
           where the segment carries no jitter scale to judge the residual against — §∅, an
           unmeasured test is never `false`. A segment of fewer than 2 anchors is the only such case,
           and `tooFew` has already refused it. */
        flat: jitter == null ? null : !notFlat,
        /* §7 — a ppm never travels without its anchor count and span, which are in this same object.
           🔴 F1 (item 311) · AND IT NEVER TRAVELS WITHOUT ITS ESTIMATOR EITHER. Clock Contract §🔒.7
           reads `ppmEstimator` first, and this number is the difference of the segment's two END
           offsets over its span — two anchors, whatever the other 5000 say. The axis correction does
           NOT come from here: the per-segment block below calls `DexClock.hostAxis` over the same
           anchors and `fs` takes its ppm, so the report's wider claim is refuted. What held is that
           a reader met this number as a bare `rate: 'measured'` and could not tell which instrument
           produced it. `endpoint-pair` names it, and `axisPpm` beside it carries the shared
           instrument's answer wherever the per-segment axis resolved one. */
        ppmEstimator: rated ? 'endpoint-pair' : null,
        ppm: rated ? slopePpm : null,
        rate: rated ? 'measured' : 'unknown',
        rateReason: rated
          ? null
          : tooFew
            ? o.length + ' anchor(s) — below the 3 a rate needs'
            : tooShort
              ? 'spans ' + Math.round(spanS) + ' s, under the ' + PPG_RATE_MIN_SPAN_S + ' s a rate needs'
              : 'residual ' +
                rms.toFixed(1) +
                ' ms about the flat offset is over ' +
                PPG_FLAT_RESIDUAL_K +
                "x this segment's own " +
                jitter.toFixed(1) +
                ' ms jitter — it holds structure the flat model has not removed (sub-bound replays)'
      });
    }
    return { ok: true, segments: segments, boundMs: bound, anchors: a.length, series: series };
  }

  /* ── THE ROW OF AN OFFSET STEP (PG-1) ───────────────────────────────────────────────────────────
     Two anchors stand `PPG_AXIS_EVERY` rows apart, so they say THAT the offset stepped and not where.
     Each row between them carries both stamps. This reads those rows and answers the one row on which
     host minus device jumps by more than the bound.

     `raws` are the host stamps as text, for the rows `from`, `from + 1`, … up to the row of the second
     anchor. `devMsAt(row)` is the device time of a row. The parse of the stamps is paid only here, at
     a step, so the hot loop keeps its one parse in `PPG_AXIS_EVERY` rows.

     Rows `lo` to `hi - 1` belong to no segment, and `row` is the first row of the new segment.
       · one jump that explains the step   → `lo` is the row after the last row read before the jump.
         A row between them had no readable stamp, so no one knows its side: `reason` names that.
       · no jump, more than one, or a rest that is over the bound → every row between the two anchors.
     ∅ An unplaced row gets no guess here. The caller marks it absent.

     `hostJumpMs` is the part of the step that belongs to the HOST clock alone, so no sample moves by it:
       · the host ran back at that row by more than the bound. Elapsed time cannot do that.
       · the host jumped forward by one hour, within `PPG_ZONE_JUMP_TOL_MS`: the start of summer time.
     Another forward jump is 0 here. A silence in which the counter stood still looks the same. */
  function ppgOffsetStepRow(raws, from, devMsAt, t0Ms, boundMs) {
    const end = from + raws.length - 1;
    const jumps = [];
    let first = null,
      prev = null;
    for (let k = 0; k < raws.length; k++) {
      const devMs = devMsAt(from + k);
      const at = isFinite(devMs) ? parseTimestamp(raws[k]) : null;
      if (!at) continue;
      const cur = { row: from + k, hostMs: at.tMs - t0Ms, off: at.tMs - t0Ms - devMs };
      if (prev && Math.abs(cur.off - prev.off) > boundMs) jumps.push({ before: prev, at: cur });
      if (!first) first = cur;
      prev = cur;
    }
    const j = jumps.length === 1 ? jumps[0] : null;
    if (!j || !first || !prev || Math.abs(prev.off - first.off - (j.at.off - j.before.off)) > boundMs)
      return { row: end, lo: from + 1, hi: end, reason: 'offset-step-on-no-single-row', hostJumpMs: 0 };
    const hostDelta = j.at.hostMs - j.before.hostMs;
    const offDelta = j.at.off - j.before.off;
    const zoneForward = hostDelta > boundMs && Math.abs(offDelta - PPG_ZONE_JUMP_MS) <= PPG_ZONE_JUMP_TOL_MS;
    return {
      row: j.at.row,
      lo: j.before.row + 1,
      hi: j.at.row,
      reason: j.at.row > j.before.row + 1 ? 'offset-step-row-unread' : null,
      hostJumpMs: hostDelta < -boundMs || zoneForward ? offDelta : 0
    };
  }

  /* opts.timebase (O2RING-ADAPTIVE-TIMEBASE Stage 2):
       undefined / 'host-disciplined'  the device ns axis disciplined to the capture host — the default
                                        again since 2026-11-02, on the 93-night ECG score in
                                        `RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md` §4.
       'device-crystal'                 O2Ring finger ONLY: real ADC samples on the 125.000 crystal grid,
                                        the inserted `156` beat markers NOT counted as samples, contiguous
                                        SEGMENTS re-anchored to the host so genuine losses are preserved.
     The choice is Stage 3's to make per stamped clock provenance: the capture host's `# timebase=` embed
     decides where it said anything, and `timebaseSource` reports which rule chose the axis. */
  /* ═══ THE BOX'S CLOCK-SEAM SIDECAR for the PPG stream (`…_PPGSEAMS.txt`, capture-host `writers.py`
     `_SeamSidecar`, built by every device-clocked writer). SEAM-SIDECAR-CONSUMPTION §4, owner ruling
     2026-11-05: a window spanning a recorded seam refuses, and a night with no sidecar reads seams
     UNKNOWN rather than zero.

     WHY A NODE THAT ALREADY DETECTS SEAMS STILL NEEDS THIS FILE. `parsePPG` above finds a seam in the
     DATA — a device counter that steps past `PPG_RESYNC_BOUND_MS` against its host column — and that
     is the only seam this node can see. The box sees a different one: it compares the two clocks AT
     THE NOTIFICATION, where they arrive, and it records the step even when the stream it then writes
     carries no visible step at all (a writer that re-anchors, or a reconnect whose first row lands
     inside the bound). So the two instruments disagree by construction, and the node that reads only
     its own is the node that computes an rMSSD across a discontinuity and reports nothing wrong.

     A NODE-LOCAL COPY of ECGDex's `parseEcgSeams`, deliberately — nodes never import each other
     (ARCHITECTURE-PRINCIPLES §2) and PpgDex does not inline `ecgdex-dsp.js`. The column contract is
     the writer's, so the two readers agree on the FILE, not on a shared body.

     🔴 THREE POSITION COLUMNS AND THIS READER KEEPS ONLY THE HOST STAMP, for the reason ECGDex's
     copy states: `at_rel_ms` is measured on the device axis the seam just broke and a resumed
     sidecar measures it from its seed, while `idx` is that writer session's `examined` counter and
     restarts at every reconnect. The host stamp is continuous by construction — `basis=
     device-minus-host` is about exactly that. A row this reader cannot place is counted and named
     (§∅), never dropped and never placed at a guessed second. */
  function parsePpgSeams(text) {
    /* ∅ An absent text is `null`; a PRESENT, EMPTY one is a named refusal, never zero rows — the
       writer stamps its header on open, so 0 bytes is a capture that stopped before the first flush
       (ruling 2026-11-26; the full reading sits on `parsePinnedRuns` in `ppgdex-dsp.js`). */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    const out = /** @type {any} */ ({
      params: null,
      rule: null,
      stream: null,
      boundMs: null,
      basis: null,
      // the header's own `device_axis=` token, or null when it carried none — see the lift below
      deviceAxis: null,
      sessions: [],
      seamsReported: null,
      examined: null,
      rows: [],
      dataRows: 0,
      malformed: 0,
      rejected: 0,
      rejectedReasons: [],
      sawHeader: false,
      comparable: false,
      /* Whether the sidecar's HEADER names a stream this node reads. See the assignment after the row
         loop for why the row-loop refusal cannot answer this. */
      streamKnown: true,
      placedNone: false
    });
    const lines = String(text).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        /* The parameter line is the one carrying BOTH `stream=` and `bound_ms=`. Keyed on the PAIR
           because the writer's `# pmd stream=…` and `# final stream=…` lines also carry a stream, and
           a first-comment-wins rule would read the negotiated PMD rate as the seam threshold. */
        if (!out.params && /\bstream=/.test(line) && /\bbound_ms=/.test(line)) {
          out.params = line.replace(/^#\s*/, '');
          const st = /\bstream=(\S+)/.exec(line);
          if (st) out.stream = st[1].trim().toLowerCase();
          const bm = /\bbound_ms=(\d+(?:\.\d+)?)/.exec(line);
          if (bm) out.boundMs = +bm[1];
          const rl = /\brule=(\S+)/.exec(line);
          if (rl) out.rule = rl[1].trim();
          const bs = /\bbasis=(\S+)/.exec(line);
          if (bs) out.basis = bs[1].trim();
          /* `device_axis=` NAMES WHAT THE DEVICE COLUMN IS, and the writer has emitted it on every
             parameter line since #4468 (`capture-host/writers.py` `DEVICE_AXES`). Four declared
             values: `device-clock`, `host-drawn`, `no-device-column` and `unknown`. A sidecar
             written before that commit carries NO such token, and that absence is `null` rather
             than the writer's own `unknown` — a declared `unknown` is the writer saying it looked,
             and collapsing the two is absence-as-value (§∅). The token travels VERBATIM: a value
             outside the declared set is the writer's programming error, and a reader that folded it
             into a default would hide it. */
          const da = /\bdevice_axis=(\S+)/.exec(line);
          if (da) out.deviceAxis = da[1].trim();
          continue;
        }
        /* `# final stream=<s> seams=<n> examined=<m>` — ONE per writer session, so a night that
           reconnected carries many. SUMMED, never replaced: the last line alone describes the last
           session only. */
        const fseams = /\bseams=(\d+)/.exec(line);
        const fexam = /\bexamined=(\d+)/.exec(line);
        if (fseams && fexam) {
          out.sessions.push({ seams: +fseams[1], examined: +fexam[1] });
          out.seamsReported = (out.seamsReported || 0) + +fseams[1];
          out.examined = (out.examined || 0) + +fexam[1];
        } else if (/^#\s*final\b/.test(line)) out.malformed++;
        continue;
      }
      if (/^phone_ts\s*;/.test(line)) {
        out.sawHeader = true;
        continue;
      }
      const c = line.split(';');
      if (c.length < 7) {
        out.malformed++;
        continue;
      }
      out.dataRows++;
      /* THE WRONG COMPANION IS REFUSED BY WHAT THE FILE SAYS IT IS, never by the name it arrived
         under: the pairing that hands this text in reads a filename, and a stamp-nearest pick can
         hand over another stream's sidecar on the same device. An `_ACCSEAMS.txt` declares
         `stream=acc` in its own header. A sidecar that names no stream is taken at the caller's
         word — discarding a real observation over a missing header is the worse error. */
      if (out.stream != null && !/^ppg/.test(out.stream)) {
        out.rejected++;
        if (out.rejectedReasons.indexOf('stream=' + out.stream) < 0) out.rejectedReasons.push('stream=' + out.stream);
        continue;
      }
      /* The host stamp goes through the ONE parser (§🔒.2) — the writer formats it as zone-free local
         civil time, which IS `tMs`, and `new Date(str)` would read it as an instant in the viewer's
         zone. */
      const ts = parseTimestamp(c[0]);
      if (!ts || ts.tMs == null || !isFinite(ts.tMs)) {
        out.rejected++;
        if (out.rejectedReasons.indexOf('unparsed host stamp') < 0) out.rejectedReasons.push('unparsed host stamp');
        continue;
      }
      const dev = +c[2],
        pd = +c[3],
        resid = +c[4],
        hoff = +c[5],
        arel = +c[6],
        idx = +c[1];
      out.rows.push({
        tMs: ts.tMs,
        offsetMin: ts.offsetMin != null ? ts.offsetMin : null,
        idx: isFinite(idx) ? idx : null,
        deviceStepMs: isFinite(dev) ? dev : null,
        phoneDeltaMs: isFinite(pd) ? pd : null,
        residualMs: isFinite(resid) ? resid : null,
        hostOffsetMs: isFinite(hoff) ? hoff : null,
        atRelMs: isFinite(arel) ? arel : null
      });
    }
    /* ∅ — ROWS PRESENT AND NONE PLACED IS NOT A SEAM-FREE STREAM: an empty row list and an
       unplaceable one read identically downstream unless this flag carries the difference. */
    out.placedNone = out.dataRows > 0 && out.rows.length === 0;
    /* A sidecar that states the bound its rows came from can be compared with anything; one that does
       not is a row list at an unknown threshold. */
    out.comparable = out.boundMs != null;
    /* ⚠ THE WRONG-COMPANION REFUSAL IN THE ROW LOOP ABOVE SITS AFTER `dataRows++`, so a foreign
       sidecar carrying no data row never reaches it. Measured 2026-11-07 over the box archive: 259
       of 263 real sidecars read `seams=0`, so that rail guards the rare file and passes the common
       one. The header names the stream before the loop opens, so the fact belongs here, and
       `_ppgSeamState` reads it. An unnamed stream stays the caller's word, exactly as the loop's own
       comment argues. PulseDex has carried the same header-level fact as `basisKnown` since its
       reader landed; that name also folds in whether the stream can hold a device clock, which is a
       PulseDex fact, so this one is named for the single thing it decides. */
    out.streamKnown = out.stream == null || /^ppg/.test(out.stream);

    return out;
  }

  /* The host stamps go back by 287 ms at most with no step of the clock, so 1 s back is a step.
     LIMIT: steps back that are each smaller are not counted, and their sum stays in the axis. */
  const PPG_HOST_BACK_MS = 1000;

  /* HOW FAR THE HOST IS BEHIND THE AXIS AT A DEVICE STEP, in ms, 0 or less. The axis goes on at the host stamp
     less this value. The host gives the place, because the counter before the step is another clock state.
     But a host clock that was set back reads less than the axis already holds, and the axis would run back
     over its own samples. Two values can show that, and the one nearer to 0 is right:
       · the stamp less the axis. A small forward step of the counter also makes it negative;
       · `hostBackMs`, the sum of the steps back of the host stamps. A later forward step does not end it.
     So a small forward device step alone gives 0, and the axis goes back to the host. */
  function _seamShiftMs(curMs, prevMs, prevRelMs, hostBackMs) {
    return Math.min(0, Math.max(prevMs - prevRelMs + Math.min(0, curMs - prevMs), hostBackMs));
  }

  /* One mark for one row: a counter step in the row of a host step takes the mark over. */
  function _markClock(marks, idx, tMs, dev, stepMs) {
    if (marks.length && marks[marks.length - 1].idx === idx) marks.pop();
    marks.push({ idx: idx, tMs: tMs, dev: dev, stepMs: stepMs });
  }

  /* THE PLACE OF EACH CLOCK MARK ON THE FINISHED AXIS. A mark is a row where the counter or the host stamp
     stepped. The box writes a row only for a step over 60 s, so a smaller host step is known here alone. */
  function _clockPlaces(marks, t0Ms, relMsAt) {
    const out = [];
    for (const m of marks) {
      const rel = relMsAt(m.idx);
      if (t0Ms != null && rel != null && isFinite(rel)) out.push({ idx: m.idx, tMs: m.tMs, axisMs: t0Ms + rel, dev: m.dev, stepMs: m.stepMs });
    }
    return out;
  }

  /* THE SEAM READER USES THE SHIFT OF THE AXIS. A sidecar row whose stamp and kind are those of a mark sits where
     the axis put that mark. Before a row with no mark, each small host step that came first gives its shift. */
  function _placeOnAxis(row, places, st) {
    const dev = row.deviceStepMs,
      pd = row.phoneDeltaMs;
    if (!places || typeof dev !== 'number' || typeof pd !== 'number') return null;
    const isDev = dev < -PPG_RESYNC_BOUND_MS || dev - Math.max(0, pd) > PPG_RESYNC_BOUND_MS;
    for (let j = st.next; j < places.length; j++) {
      const p = places[j];
      if (p.dev !== isDev || Math.abs(p.tMs - row.tMs) > 1) continue;
      st.next = j + 1;
      st.shift = row.tMs - p.axisMs;
      return p;
    }
    const before = row.tMs - Math.max(0, pd);
    while (st.next < places.length && places[st.next].tMs <= before && (places[st.next].dev || places[st.next].stepMs >= -PPG_RESYNC_BOUND_MS)) {
      st.shift = places[st.next].tMs - places[st.next].axisMs;
      st.next++;
    }
    return null;
  }

  /* A HOST STEP MOVES THE STAMP AND NOT THE AXIS. `relSec` follows the device counter through a backward
     step, and it follows the host through a forward step when both sides hold enough anchors. `row` holds both steps
     of its interval. When the device step is sane and the host step is not, the host clock was set, and
     the stamp of this row and of each later row is off the axis by the same amount. `shift` is that
     amount, summed in file order; the position is the stamp less the shift.
     A row whose stamp is before the record can also belong to an earlier stretch of the stream, and
     the stamps cannot tell the two apart. Then the row is moved only when `at_rel_ms`, its device time
     from the start of the stream, agrees. A row with a step missing keeps its stamp.
     At a device step the parser puts the axis back on the host, so the shift ends there. After a backward
     host step it does not: the axis goes on, and the shift stays (`_seamShiftMs`).
     This is the rule for a row that `_placeOnAxis` cannot place. */
  function _ppgSeamPos(row, shift, startMs, t0Ms, relSec, N) {
    const pos = row.tMs - shift,
      dev = row.deviceStepMs,
      pd = row.phoneDeltaMs;
    if (typeof dev !== 'number' || typeof pd !== 'number') return { pos: pos, shift: shift };
    if (dev < -PPG_RESYNC_BOUND_MS || dev - Math.max(0, pd) > PPG_RESYNC_BOUND_MS) {
      // as `_seamShiftMs` does: after a backward host step the axis did not go back to the host
      const after = shift < -PPG_RESYNC_BOUND_MS || pd < -PPG_RESYNC_BOUND_MS ? shift + Math.min(0, pd) : 0;
      return { pos: row.tMs - after, shift: after };
    }
    const step = pd - dev,
      moved = pos - step;
    if (Math.abs(step) <= PPG_RESYNC_BOUND_MS || startMs == null || !isFinite(startMs) || moved < startMs) return { pos: pos, shift: shift };
    if (step > 0) {
      // a forward host step that the axis took leaves a hole as long as the step, and the hole ends at this stamp
      let k = 0;
      while (k < N && t0Ms + relSec[k] * 1000 < pos) k++;
      if (k > 0 && k < N && t0Ms + relSec[k] * 1000 - pos <= PPG_RESYNC_BOUND_MS && (relSec[k] - relSec[k - 1]) * 1000 > step / 2) return { pos: pos, shift: shift };
    }
    if (pos < startMs && !(typeof row.atRelMs === 'number' && Math.abs(row.atRelMs - (moved - startMs)) <= PPG_RESYNC_BOUND_MS)) return { pos: pos, shift: shift };
    return { pos: moved, shift: shift + step };
  }

  /* PLACES THE SEAMS THE BOX RECORDED ON THIS NODE'S OWN SAMPLE AXIS. Pure and exported, so the
     placement is testable without a synthetic overnight recording: `t0Ms` + `relSec[i]` is the one
     axis a seam does not break (the host anchored it), and a seam lands on the FIRST SAMPLE AT OR
     AFTER its host stamp — the same rule `placeRecordedSeams` uses on ECGDex's beat axis.

     Three states are counted, never guessed:
       · no axis (no `t0Ms`, no samples) → every row unplaced
       · a non-finite stamp              → that row unplaced
       · a stamp after the last sample   → unplaced, NOT clamped to `n - 1`
     The last one is the trap: clamping would refuse the whole record over a seam that lies outside
     it, and an over-refusal reads exactly like a correct one.

     ONE MERGED PASS over the samples rather than a scan per row — the writer's own comment records a
     night whose `ECGSEAMS.txt` carried 178 rows, and a per-row scan over a 3 M-sample night is half a
     billion comparisons. The shared cursor assumes the axis is non-decreasing, which `parsePPG`
     guarantees (its gap branch advances by the host's observed gap precisely to keep it monotone); a
     non-monotone axis would place a seam LATE, never on the wrong side of the recording. */
  /* `edgeMs` is present on a record the edge-settle floor cut. A stamp the record holds outside the
     cut is LOCATED, so it counts as placed, and it contributes no index: no scored beat spans it. */
  function placeRecordedPpgSeams(recordedSeams, t0Ms, relSec, n, edgeMs, places) {
    const out = { seamIdx: /** @type {number[]} */ ([]), placed: 0, unplaced: 0, beforeStart: 0 };
    if (!Array.isArray(recordedSeams) || !recordedSeams.length) return out;
    const N = n > 0 && relSec && relSec.length ? Math.min(n, relSec.length) : 0;
    const stamps = [];
    const st = { shift: 0, next: 0 };
    for (let i = 0; i < recordedSeams.length; i++) {
      let tMs = recordedSeams[i] && recordedSeams[i].tMs;
      if (t0Ms == null || !isFinite(t0Ms) || tMs == null || !isFinite(tMs) || !(N > 0)) {
        out.unplaced++;
        continue;
      }
      /* A SEAM FROM BEFORE THE RECORD IS NOT A SEAM OF THE RECORD (Tern #25055, D18). The walk below
         puts each stamp on the first sample at or after it, so a stamp from 2 h before the file
         landed on sample 0 and refused a good record. Such a stamp is unplaced and has its own
         count. A stamp equal to the first sample is placed and gives no index: no sample is before
         it, so the record is one stretch. `startMs` is the first sample of the WHOLE record; an
         edge object of an older build has none and keeps its former reading. */
      const startMs = edgeMs ? (isFinite(edgeMs.startMs) ? edgeMs.startMs : null) : t0Ms + relSec[0] * 1000;
      const onAxis = _placeOnAxis(recordedSeams[i], places, st);
      if (onAxis) tMs = onAxis.axisMs;
      else {
        const at = _ppgSeamPos(recordedSeams[i], st.shift, startMs, t0Ms, relSec, N);
        tMs = at.pos;
        st.shift = at.shift;
      }
      if (startMs != null && tMs < startMs) {
        out.unplaced++;
        out.beforeStart++;
        continue;
      }
      if (edgeMs && (tMs <= edgeMs.fromMs || (tMs > edgeMs.toMs && tMs <= edgeMs.endMs))) {
        out.placed++;
        continue;
      }
      if (!edgeMs && tMs === startMs) {
        out.placed++;
        continue;
      }
      /* The row itself, when it is known. After a small forward counter step the axis goes back at the next
         device step, and the first sample at or after that place is then too early. */
      if (onAxis && onAxis.idx > 0 && onAxis.idx < N) {
        out.seamIdx.push(onAxis.idx);
        out.placed++;
        continue;
      }
      stamps.push(tMs);
    }
    stamps.sort(function (a, b) {
      return a - b;
    });
    let k = 0;
    for (let j = 0; j < stamps.length; j++) {
      while (k < N && t0Ms + relSec[k] * 1000 < stamps[j]) k++;
      if (k >= N) {
        out.unplaced += stamps.length - j;
        break;
      }
      out.seamIdx.push(k);
      out.placed++;
    }
    out.seamIdx.sort(function (a, b) {
      return a - b;
    });
    return out;
  }

  /* The seam channel's state for one recording, in the vocabulary the owner's ruling fixes — the same
     states and the same key names ECGDex publishes, so a reader of the folded corpus compares
     two nodes without a translation table:
       · no sidecar at all        → { seams: null,  reason: 'no-seam-sidecar' }   — UNKNOWN, never 0
       · read, rows placed        → { seams: n, examined: m, placed: p, reason: null }
       · read, rows unplaceable   → { seams: null, placed: 0, reason: 'seam-rows-unplaced' }
       · read, no row at all      → { seams: 0, examined: m, reason: null }       — a MEASURED zero
       · read, rows off the axis  → { seams: n, placed: p, reason: 'seams-unplaced-on-axis' }
       · foreign stream declared  → { seams: null, sidecarStream: s, reason: 'seam-foreign-stream' }
       · no mark of a sidecar     → { seams: null, reason: 'seam-sidecar-unreadable' } — see below
     `seams` counts every row this reader kept, placed or not, because the FILE recorded them either
     way; `placed` is what reached the refusal, and the two differing is itself the finding. */
  /* `deviceAxis` carries the sidecar header's own `device_axis=` token through every state above,
     so a consumer of a seam never has to assume the device column was a clock. 36 of 58 recorded
     seams corpus-wide sit on a stream whose device stamp is a HOST-DRAWN grid, so the dominant case
     is the one a `basis=device-minus-host` line cannot name (residue row
     2026-11-06-the-seam-sidecar-cannot-tell-a-drawn-device-axis-from-a-clock). It is published
     UNCONDITIONALLY, `null` included: a key present only when the header declared an axis cannot
     tell "the sidecar said nothing" from "this reader does not report the axis", which is the very
     confusion the row logs. A drawn axis still carries real discontinuities of the axis this node
     places samples on, so no refusal here changes — the provenance travels BESIDE the count. */
  /* SM-1 (Tern #26544) — A SIDECAR THAT NOBODY COULD READ IS NOT A MEASURED ZERO. The text `junk`,
     an HTML page and a cut first line all parse to an object with no row, and the last arm of the
     state function then published `seams: 0` about a file that said nothing. The rule has FOUR
     marks, and all four must be absent: no parameter line, no column header, no final line and no
     data row. `sawHeader` alone is not the rule, because an old file can have rows and no header.
     The stream, the bound and the examined count are read too: the parser fills them only from one
     of the four marks, but the frame road can hand over an object that an older build made, with
     those keys and without `params`. Such an object keeps the reading it has today.
     A sidecar with a header and no row keeps its measured 0. */
  function _ppgSeamSidecarUnreadable(sc) {
    return (
      !sc.params &&
      !sc.stream &&
      !sc.sawHeader &&
      !(sc.sessions && sc.sessions.length) &&
      sc.seamsReported == null &&
      sc.examined == null &&
      sc.boundMs == null &&
      !sc.dataRows &&
      !(sc.rows && sc.rows.length)
    );
  }
  function _ppgSeamState(rec, placed, unplaced, beforeStart) {
    const sc = rec && rec.seamsSidecar;
    if (!sc) return { deviceAxis: null, seams: null, examined: null, placed: null, unplaced: null, boundMs: null, reason: (rec && rec.seamsSidecarErr) || 'no-seam-sidecar' };
    if (_ppgSeamSidecarUnreadable(sc)) {
      /* `placed` and `unplaced` are null, as in the arm with no sidecar: nobody read a row in this
         file, so a 0 would be a count of rows that were never looked at (Tern #26615). */
      return { deviceAxis: null, seams: null, examined: null, placed: null, unplaced: null, boundMs: null, reason: 'seam-sidecar-unreadable' };
    }
    if (sc.placedNone) {
      return {
        seams: null,
        deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
        examined: sc.examined != null ? sc.examined : null,
        placed: 0,
        unplaced: sc.dataRows,
        boundMs: sc.boundMs != null ? sc.boundMs : null,
        reason: 'seam-rows-unplaced'
      };
    }
    /* A FOREIGN SIDECAR IS NOT A MEASURED ZERO ABOUT THIS STREAM (∅). The arm below publishes
       `seams: sc.rows.length` with `reason: null`, and over a sidecar that declares another stream
       and happens to carry no row that reads as a measured seam-free stream. `examined` would carry
       the OTHER stream's interval count beside it, which is the same absence-as-value one level up.
       `sidecarStream` names what the file said it was, so a reader sees the reason rather than
       inferring it from a count it cannot attribute.

       `=== false` RATHER THAN `!`: the frame road hands an already-parsed sidecar object across, and
       an object a previous build produced carries no `streamKnown` key at all. An absent key is not
       a foreign stream, so it keeps today's reading (∅ — absence is not a value). */
    if (sc.streamKnown === false) {
      return {
        seams: null,
        deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
        examined: null,
        placed: 0,
        unplaced: 0,
        boundMs: sc.boundMs != null ? sc.boundMs : null,
        sidecarStream: sc.stream || null,
        reason: 'seam-foreign-stream'
      };
    }
    return {
      seams: sc.rows.length,
      deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
      examined: sc.examined != null ? sc.examined : null,
      placed: placed,
      unplaced: unplaced,
      /* Of the unplaced rows, those whose stamp is before the first sample of the record (D18). They
         are seams of an earlier stretch of the stream. Null when the caller did not count them. */
      unplacedBeforeStart: beforeStart != null ? beforeStart : null,
      boundMs: sc.boundMs != null ? sc.boundMs : null,
      /* A ROW THAT REACHED NO SAMPLE IS NOT A SEAM THAT REFUSED ANYTHING, and `reason: null` beside a
         non-zero `seams` would read as "the refusal ran". Named rather than left to `placed`, because
         a consumer that reads the count and not the pair is the whole failure mode here. */
      reason: unplaced > 0 ? 'seams-unplaced-on-axis' : null
    };
  }

  /* THE SEAM FILE OF A HEADBAND, FOR ITS OPTICAL SAMPLES. The headband has one frame file, and the seam
     file beside it says `stream=muse`. `parsePpgSeams` refuses that name as another stream, which is
     correct for a file that a nearest-stamp pick hands over. The caller here paired the file with the
     frames that hold the optical samples. PpgDex and the PAT worker both load this file, so the change of
     name is in this one place.
     The name alone is not sufficient. `at_rel_ms` counts from the first PACKET, and the record starts at
     the first OPTICAL sample. `leadMs` is the device time between the two (`info.leadNs` of
     `MuseFrame.OpticsPpg`). `idx` counts packets, so it names no optical sample. A value that cannot be
     put on the optical axis is written `nan`, which the reader takes as absent: with no `leadMs`, and in
     a later session of the recorder, which counts from its own first packet. A `# final` line ends a
     session. The writer puts `rows=appended-at-resume` in the file when a session opens it again, so that
     line starts a later session also. Where it is absent, an `idx` that does not increase shows one. */
  function museSeamsText(text, leadMs) {
    if (text == null) return null;
    let known = typeof leadMs === 'number' && isFinite(leadMs),
      lastIdx = -Infinity;
    return String(text)
      .split(/\r?\n/)
      .map(function (line) {
        if (/^\s*#/.test(line)) {
          if (/^\s*#\s*final\b/.test(line) || /\brows=appended-at-resume\b/.test(line)) known = false;
          return line.replace(/\bstream=muse\b/i, 'stream=ppg');
        }
        const c = line.split(';');
        if (c.length < 7 || /^\s*phone_ts\s*$/.test(c[0])) return line;
        const at = c[6].trim() === '' ? NaN : +c[6];
        if (+c[1] <= lastIdx) known = false;
        lastIdx = +c[1];
        c[1] = 'nan';
        c[6] = known && isFinite(at) ? (at - /** @type {number} */ (leadMs)).toFixed(3) : 'nan';
        return c.join(';');
      })
      .join('\n');
  }

  /* Attaches the parsed seam sidecar to a record and returns the SAME record. One body, so the
     browser road, `compute()`'s text road and any streamed caller reach the same validity — the
     lesson #4413 paid for one node over, where a sidecar wired into the parser missed the app's
     worker road entirely. A call carrying no `seamsText` leaves the record byte-identical, which is
     why no existing fixture input moves. */
  function attachPpgSeams(rec, opts) {
    if (!rec) return rec;
    const _scPpg = parsePpgSeams(opts && opts.seamsText);
    /* ∅ A PRESENT, EMPTY sidecar says nothing about seams, so the validity is ABSENT and the reader
       is told why. Without this the refusal would read as a parsed sidecar carrying no row. */
    if (_scPpg && _scPpg.err) {
      /** @type {any} */ (rec).recordedSeams = null;
      /** @type {any} */ (rec).recordedSeamsReason =
        'seam sidecar present and empty (' + _scPpg.err + ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero seams';
      // API sweep F017 — the seam state reads this, so an arrived empty sidecar is not "no sidecar".
      /** @type {any} */ (rec).seamsSidecarErr = _scPpg.err;
      return rec;
    }
    const seams = _scPpg;
    if (seams) {
      /** @type {any} */ (rec).seamsSidecar = seams;
      /* §∅ — `[]` is the honest answer for a sidecar that examined intervals and recorded no seam, and
         the WRONG answer for one whose rows this reader could not place. `null` is the absence, and
         the reason names which rows went unplaced. */
      /** @type {any} */ (rec).recordedSeams = seams.placedNone ? null : seams.rows;
      if (seams.placedNone) /** @type {any} */ (rec).recordedSeamsReason = 'seam sidecar rows unplaced: ' + (seams.rejectedReasons.join(', ') || 'malformed rows only');
    }
    return rec;
  }

  /* THE RING'S RAW FILE (`_PPG2W.txt`) CARRIES NO DEVICE COUNTER, so its time is the arrival of each reply.
     The box asks the ring about twice a second and the ring answers about 100 rows. Only a reply's
     ARRIVAL was measured. Since 2026-12-21 every row of a reply takes that arrival; before it the writer
     spread the rows back from the arrival over a fixed 1 s.
     `hostMs` holds one stamp per row. The answer is seconds after `hostMs[0]`, one per row, or a refusal.

     A reply ends where the row spacing changes by `RAW_SPLIT_MS` or more. The spacing is compared with the
     spacing of the SAME reply, because a late answer is spread wider than a prompt one.
     The offset of each reply end from a constant-rate grid is smoothed by a running median, the rule of
     Clock Contract §7. A jump of that offset over `RAW_LOSS_MS` is a loss of rows: the axis steps at the
     reply boundary, so the gap stays a gap. The step keeps its own size.

     Measured 2026-11-23 on ten nights (2026-11-12 to 2026-11-22, 2026-11-21 excluded) against the same
     wearer's chest ECG, in matched 5-minute windows: the pulse intervals of this file read an rMSSD of
     -0.4 to +1.5 %. The 125 Hz pleth of the same ring reads +7 to +38 %. */
  const RAW_SPLIT_MS = 3;
  const RAW_LOSS_MS = 100;
  const RAW_SMOOTH = 30; // replies each side of the running median, about 30 s in total
  const RAW_MIN_REPLIES = 2 * RAW_SMOOTH + 1;
  /* A RING RAW FILE THAT READS UNDER `RAW_MIN_HZ` KEPT ONLY PART OF ITS REPLIES. The ring fills its
     buffer at about 200 Hz. The captures of August 2026 polled about once a second, so each reply kept
     about 102 rows of the 200, and a file reads about 102 Hz. The rows of two replies then join across
     a hole of about 0.5 s, and the stamps of that writer hid the hole. That is a DISCONTINUITY at every
     reply (CLAUDE.md §∅), so the parse refuses with `ring-reply-gapped` rather than read a pulse over
     joined rows (work thread of the fleet board, entries 18263 and 18265). */
  const RAW_MIN_HZ = 150;
  /** @typedef {{ ok: true, reason: null, relSec: Float64Array, fs: number, replies: number, losses: number, lostMs: number }} RingRawAxis */
  /** @param {number[]} hostMs @returns {RingRawAxis | { ok: false, reason: string }} */
  function ringRawAxis(hostMs) {
    const n = hostMs.length;
    const endI = [];
    let step = null;
    /* A row with no stamp (NaN) ends no reply and starts none (D19): the step is read between
       stamped rows, for each row between them. With every row stamped this is the former loop. */
    let last = -1;
    for (let i = 0; i < n; i++) {
      if (!isFinite(hostMs[i])) continue;
      if (last >= 0) {
        /* The WHOLE difference is compared, not the step for each row (Tern #25122). A division
           first halves an edge of 3 to 6 ms behind one unstamped row, and two replies become one. */
        const d = hostMs[i] - hostMs[last];
        if (step !== null && Math.abs(d - (i - last) * step) >= RAW_SPLIT_MS) {
          endI.push(last);
          step = null;
        } else step = d / (i - last);
      }
      last = i;
    }
    if (last >= 0) endI.push(last);
    const m = endI.length;
    if (m < RAW_MIN_REPLIES) return { ok: false, reason: m + ' replies, below the ' + RAW_MIN_REPLIES + ' a running median needs' };
    /* The rate is the rows over the time of the replies whose spacing is near the median spacing: the
       rows of each reply over the time since the reply before it, summed. Arrival jitter cancels over
       the sum. A spacing more than `RAW_LOSS_MS` from the median is a loss or a late answer, and only
       that reply leaves the sum. A rate over strides of 120 replies read low on a file that loses about
       one reply in a hundred, because most strides then spanned a loss: five files of September to
       December 2026 read 120 to 130 Hz that way and about 200 Hz this way (work thread of the fleet
       board, entry 18265). */
    const gaps = [];
    for (let k = 1; k < m; k++) gaps.push(hostMs[endI[k]] - hostMs[endI[k - 1]]);
    const midGap = median(gaps);
    let rows = 0,
      span = 0;
    for (let k = 1; k < m; k++) {
      if (Math.abs(gaps[k - 1] - midGap) > RAW_LOSS_MS) continue;
      rows += endI[k] - endI[k - 1];
      span += gaps[k - 1];
    }
    const fs = span > 0 ? (1000 * rows) / span : 0;
    if (!(fs > 0)) return { ok: false, reason: 'the reply arrivals span no time' };
    const off = endI.map((i) => hostMs[i] - hostMs[0] - (1000 * i) / fs);
    const smooth = (k, lo, hi) => median(off.slice(Math.max(lo, k - RAW_SMOOTH), Math.min(hi, k + RAW_SMOOTH + 1)));
    const pass = off.map((_, k) => smooth(k, 0, m));
    // Beside a loss the first pass reads the edge of the arrival spread, not its middle, so the second
    // pass smooths each stretch between two losses on its own.
    const cuts = [0];
    for (let c = 1; c < m; c++) if (pass[c] - pass[c - 1] > RAW_LOSS_MS) cuts.push(c);
    const isCut = new Uint8Array(m);
    for (let c = 1; c < cuts.length; c++) isCut[cuts[c]] = 1;
    const sm = [];
    cuts.forEach((lo, c) => {
      const hi = c + 1 < cuts.length ? cuts[c + 1] : m;
      for (let j = lo; j < hi; j++) sm.push(smooth(j, lo, hi));
    });
    const relSec = new Float64Array(n);
    let lost = 0,
      lostMs = 0,
      k = 0;
    for (let j = 0; j < n; j++) {
      while (k + 1 < m && endI[k] < j) k++;
      // reply `k` holds row j; its rows start after endI[k - 1]
      let o = sm[k];
      if (k > 0) {
        const jump = sm[k] - sm[k - 1];
        if (!isCut[k]) o = sm[k - 1] + (jump * (j - endI[k - 1])) / (endI[k] - endI[k - 1]);
        else if (j === endI[k - 1] + 1) {
          lost++;
          lostMs += jump;
        }
      }
      const t = ((1000 * j) / fs + o) / 1000;
      relSec[j] = j > 0 && t < relSec[j - 1] ? relSec[j - 1] : t;
    }
    return { ok: true, reason: null, relSec, fs: Math.round(fs * 100) / 100, replies: m, losses: lost, lostMs: Math.round(lostMs) };
  }

  function parsePPG(text, opts) {
    opts = opts || {};
    const lines = text.split(/\r?\n/);
    /* EMBEDDED TIMEBASE (O2RING-ADAPTIVE-TIMEBASE Stage 3b). The capture host stamps its per-capture
       timebase decision into the O2Ring PPG file as a `# timebase=…` header comment (host_clock
       .timebase_decision → device-crystal | host-disciplined), so the choice travels WITH the data and
       PpgDex needs no sidecar. A `#` line fails the row filter below, so it is invisible to parsing; this
       pre-scan is the only reader. Comments precede the `timestamp` header, so stop once that is seen. */
    let embeddedTimebase = null;
    for (let li = 0; li < lines.length && li < 12; li++) {
      const s = lines[li].trim();
      if (!s) continue;
      const m = /^#\s*timebase\s*=\s*(device-crystal|host-disciplined)\b/i.exec(s);
      if (m) {
        embeddedTimebase = m[1].toLowerCase();
        break;
      }
      if (/timestamp/i.test(s)) break;
    }
    const ch0 = [],
      ch1 = [],
      ch2 = [],
      amb = [];
    const nsArr = []; // BigInt deltas avoided — store as Number of (ns - ns0)/1 via BigInt math
    let rawHostNoStamp = 0; // rows of `rawHostMs` whose host stamp did not parse (D19)
    const rawHostMs = []; // one host stamp per row, kept for the ring's raw file alone (`ringRawAxis`)
    let rawSec = '',
      rawSecMs = NaN;
    /* ── F1 · A SUCCESSFUL PARSE SAID NOTHING ABOUT THE ROWS IT LOST ─────────────────────────────
       The refusal below publishes `rowsSeen`, `rowsShaped` and a named cause; a parse that SUCCEEDS
       published neither, and the validation above is row-atomic BY DESIGN. So a blank cell in one
       column removes that row from EVERY channel, and a 60 s blank on ch1 took 3300 rows out of a
       Verity night while the record still read `coveragePct 100`. These counters ride the record in
       the shape the refusal already builds, per cause and per column. A column THIS layout does not
       carry publishes `null`, never `0` (§∅): a `0` would claim a column was checked. */
    const drop = { short: 0, layout: 0, ch0: 0, ch1: 0, ch2: 0, ambient: 0 };
    /* The counter census is NOT a drop count — a row whose counter is absent keeps its sample and
       nulls its own `relNs`. `nsAbsentRows` counts an absent cell (or a layout with no counter
       column); `nsBadRows` counts a cell whose arithmetic failed. */
    let nsAbsentRows = 0,
      nsBadRows = 0;
    const NS_ABSENT = {}; // a pre-allocated throw target, so an absent counter costs no stack
    const axisAnchors = []; // { devMs, hostMs } — host-disciplined axis, see PPG_AXIS_EVERY
    /* The host stamps of the rows since the last anchor, as text, and the row of the first of them.
       `axisSteps` holds the row of each offset step, keyed by the anchor that comes after it. */
    let axisRaws = [],
      axisRawsFrom = 0,
      axisSteps = [];
    let axisAnchorsAbsent = 0; // HA-1: stride rows whose host or device stamp was absent
    let ns0 = null,
      t0Ms = null,
      /* THE DEVICE TIME OF THE ROW WHOSE HOST STAMP BECAME `t0Ms`, in the units the anchors carry.
         `relSec` counts host-elapsed seconds since `t0Ms`, so that row is the one point on the axis
         where the true divergence is 0 BY CONSTRUCTION. The host-axis correction below is taken
         DIFFERENTIALLY against it; see the `startCorrectionMs` block. Null while no row has supplied
         a stamp, and null when that row carried no readable device counter. */
      t0DevMs = null,
      firstTs = null; // lastTs is resolved lazily in the fs fallback (§P1)
    /* MID-FILE RESYNC state (BLE-TIMEBASE-AT-THE-EDGE §2). `ns0` alone anchors the WHOLE file, so a
       counter step mid-file is spanned rather than seen. The current clock SEGMENT re-anchors at a
       seam; `prevPhoneRaw` holds the previous row's raw host stamp UNPARSED so the discriminator can
       be evaluated without reintroducing the per-row parseTimestamp §P1 removed. */
    let prevNsB = null,
      prevPhoneRaw = null,
      segNs0 = null,
      segBaseNs = 0,
      prevRelNs = NaN,
      preResyncAnchorsDropped = 0,
      hostBackMs = 0; // how far the host stamps went back, see `_seamShiftMs`
    const clockMarks = [];
    const resyncs = [];
    let pcols = null;
    /* The headerless layout, locked ONCE by the vote above. `tailVoted` records that the ballot already
       ran, so a file whose head holds no resolvable row does not re-run it per row. */
    let tailCols = /** @type {any} */ (null);
    let lastKeptLi = -1; // line index of the last row that the main loop kept, for `_ppgLastTs`
    let tailLock = null,
      tailVoted = false,
      tailVoteRows = 0,
      tailDissent = 0;
    /* WHY THE SCAN COUNTS WHAT IT REJECTED (§∅, residue 2026-11-04-an-empty-ppg-stream-is-refused-as-a-wrong-column-layout). The `n < 10` refusal below carried ONE message for four different inputs, and the
       message named the two expected column layouts. A zero-byte stream therefore reported that its
       columns were wrong. Measured on the archive's 2026-11-01 night: 22 of 165 files hold zero bytes,
       four of them `_PPG.txt`, and the scan's four refusals are exactly those four files. §∅ asks a
       consumer to tell absence from a bad reading, and a shared message cannot. These two counters are
       what separates them, and they cost one increment per line — no parse, nothing on the hot path.
       `rowsSeen` counts BEFORE the field floor on purpose: a two-column junk file has rows, and counting
       after that floor would report it as an absence, which is the very confusion this fixes. */
    let headerRepeats = 0;
    let rowsSeen = 0,
      rowsShaped = 0;
    // Minimum data-row field count. 6 for the Verity layout; a single-optical-column file
    // (`phone;ns;ch0`) has only 3, so the floor drops once a 1-channel header resolves. Until
    // the layout is known the Verity floor applies, which keeps every existing file's row
    // filter byte-identical.
    let minFields = 6;
    let nCh = 3,
      dual = false,
      ch0Col = 2,
      ambCol = -1;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].trim();
      if (!line) continue;
      /* Leading `#` provenance comments (`# timebase=host-disciplined`) — the same convention as
         LINK.csv, whose real header is on line 2. Measured across the corpus: 906 of 1066 non-empty
         `_PPG2W.txt` carry one and 160 do not, so a parser that treats line 1 as the header mis-reads
         85 % of them. Skipped EXPLICITLY rather than incidentally: today's two variants happen not to
         contain the word "timestamp", so they fall through the header test by luck, and a future
         comment that did would silently become the header. */
      if (line.charCodeAt(0) === 35) continue;
      const p = line.split(';');
      if (/timestamp/i.test(line)) {
        const hc = ppgColsFromHeader(line);
        /* ∅ A REPEATED HEADER IS NOT A BAD ROW. It has no sample, so it is no row that the sensor lost.
           The columns must be the same: a header with other columns still counts as a dropped row. */
        if (pcols && hc && JSON.stringify(hc) === JSON.stringify(pcols)) {
          headerRepeats++;
          continue;
        }
        if (hc && !pcols) {
          pcols = hc;
          if (hc.chIdx.length === 1) minFields = 3;
          // The dual-wavelength row is FIVE fields (phone;ns;ch0;ch1;motion). The default of 6 is the
          // Verity layout's, and it is what actually refused these files before this branch existed —
          // the header check alone was not enough, which a read of the code did not show and a run did.
          else if (hc.dual) minFields = 5;
          continue;
        }
      }
      rowsSeen++;
      if (p.length < minFields) {
        drop.short++;
        continue;
      }
      /* ONE LAYOUT PER FILE. A header resolves `pcols` once; with no header the ballot locks `tailCols`
         once, and no later row re-resolves. A row that disagrees with the locked layout now fails the
         row-atomic validation below and drops, exactly as it does under a header. When the walk's bound
         finds no resolvable row at all, the first row that does resolve locks the layout by itself —
         still one layout for the file, which is the invariant this restores. */
      if (!pcols && !tailCols) {
        if (!tailVoted) {
          tailVoted = true;
          const vote = ppgColsByTailVote(lines, li, minFields);
          if (vote) {
            tailCols = vote.cols;
            tailLock = 'tail-vote';
            tailVoteRows = vote.rows;
            tailDissent = vote.dissent;
          }
        }
        if (!tailCols) {
          const one = ppgColsByTail(p);
          if (one) {
            tailCols = one;
            tailLock = 'tail-first';
            tailVoteRows = 1;
            tailDissent = 0;
          }
        }
      }
      const pc = pcols || tailCols;
      if (!pc) {
        drop.layout++;
        continue;
      }
      rowsShaped++;
      // The layout the ACCEPTED rows carry: a header names it once, a headerless file votes for it once.
      nCh = pc.chIdx.length;
      dual = !!pc.dual;
      ch0Col = pc.chIdx[0];
      ambCol = pc.amb;
      if (nCh === 1) minFields = 3;
      else if (dual) minFields = 5;
      const v0 = parseFloat(p[pc.chIdx[0]]);
      if (!isFinite(v0)) {
        drop.ch0++;
        continue;
      } // header / junk
      // ROW-ATOMIC COLUMN VALIDATION (PPGDEX-ALGORITHM-DEEP-DIVE §4 #4). Only ch0 was validated; ch1,
      // ch2 and ambient were pushed unchecked, so a row carrying a good ch0 beside a junk companion
      // column admitted NaN straight into the typed arrays. That failure is SILENT and DEGRADING, not
      // loud: filtfilt propagates NaN across the whole channel, the detector then finds zero peaks on
      // it, and the 3-LED vote silently becomes a 2-LED vote reporting a structurally impossible
      // `ledAgreementPct: 67` at `measured` tier with no warning anywhere — the same class of
      // fabricated-quality claim the §4 degenerate-channel guard exists to prevent. Validate every
      // column THIS layout claims to carry, and drop the whole row if any of them is unreadable;
      // never admit a partial row, because the channel arrays are positional and must stay in step.
      let v1 = 0,
        v2 = 0;
      // Generalised from `=== 3` to "every companion column THIS layout claims", so the dual-wavelength
      // layout gets the SAME row-atomic treatment rather than silently skipping validation and pushing
      // nothing. The 3-channel path is unchanged: both companions are still validated together and the
      // row is still dropped whole if either fails.
      if (pc.chIdx.length >= 2) {
        v1 = parseFloat(p[pc.chIdx[1]]);
        if (!isFinite(v1)) {
          drop.ch1++;
          continue;
        }
      }
      if (pc.chIdx.length === 3) {
        v2 = parseFloat(p[pc.chIdx[2]]);
        if (!isFinite(v2)) {
          drop.ch2++;
          continue;
        }
      }
      // Ambient is DELIBERATELY NaN when the layout carries no ambient column (the O2Ring finger site,
      // which AC-couples on-device). Only a column that EXISTS and fails to parse makes the row bad —
      // committing a 0 there would be a fabricated measurement, per the layout note above.
      const va = pc.amb >= 0 ? parseFloat(p[pc.amb]) : NaN;
      if (pc.amb >= 0 && !isFinite(va)) {
        drop.ambient++;
        continue;
      }
      lastKeptLi = li;
      ch0.push(v0);
      if (pc.chIdx.length >= 2) ch1.push(v1);
      if (pc.chIdx.length === 3) ch2.push(v2);
      amb.push(va);
      /* The stamp is kept for EVERY layout whose counter is absent, not the ring's raw file alone:
         an absent counter means the host stamps are the only clock this file carries, and the rate
         arm below measures them rather than spanning the first and last row blind (F2). The guard
         costs one comparison per row on a healthy file, where nothing is ever pushed. */
      if (rawHostMs.length === ch0.length - 1) {
        // an absent counter is an empty field, the 0 an older writer put there, or a layout that
        // names no counter column at all — see the F3 note at the counter read below
        const cell = pc.ns >= 0 ? (p[pc.ns] || '').trim() : '';
        const sec = p[0].slice(0, 19);
        if (sec !== rawSec) {
          const at = parseTimestamp(sec);
          rawSec = sec;
          rawSecMs = at ? at.tMs : NaN;
        }
        /* THE ZONE LEAVES BEFORE THE FRACTION IS READ (Tern #25275, Plover #25270). With a zone the
           text after second 19 is `.123+02:00`, and `Number` gave NaN, so the file kept no row stamp.
           The rate then came from the two end stamps, and that road looks for no gap: a recording
           with a hole of 310 s went out at half its rate. The stamp is floating wall-clock time, so
           the zone adds nothing to it here. */
        const tail = p[0].length === 19 ? '' : p[0].slice(19).replace(/(?:Z|[+-]\d\d:?\d\d)$/, '');
        const frac = tail === '' ? 0 : tail.charCodeAt(0) === 46 ? Number('0' + tail) * 1000 : NaN;
        /* ONE UNREADABLE STAMP DOES NOT END THE COLLECTION (Tern #25055, D19). The row keeps its
           place with no stamp, and the count is published. Before, the list stopped at that row, so
           the file lost the gap check of the host-span arm and the low-rate refusal of the ring. */
        if (cell === '' || cell === '0') {
          if (isFinite(rawSecMs + frac)) rawHostMs.push(rawSecMs + frac);
          else {
            rawHostMs.push(Number.NaN);
            rawHostNoStamp++;
          }
        }
      }
      // sensor ns → relative seconds (BigInt: values exceed Number safe range)
      let relNs = 0;
      /* A HOST CLOCK THAT WAS SET BACK. The text compare costs no parse, and it is right for ISO stamps; in another
         layout it can only miss a step or ask for one parse too many. */
      if (prevPhoneRaw != null && p[0] < prevPhoneRaw) {
        const a = parseTimestamp(prevPhoneRaw),
          b = parseTimestamp(p[0]);
        const back = a && b && a.tMs != null && b.tMs != null ? b.tMs - a.tMs : 0;
        if (b && back < -PPG_HOST_BACK_MS) {
          hostBackMs += back;
          _markClock(clockMarks, nsArr.length, b.tMs, false, back);
        }
      }
      try {
        /* ── F3 · A LAYOUT THAT NAMES NO COUNTER COLUMN HAS NO COUNTER ───────────────────────────
           This line read `pcols && pcols.ns >= 0 ? pcols.ns : 1`, so a header that matched no
           `sensor timestamp` cell fell back to field 1 — `channel 0`. Measured on a 60 s plant with
           a sixth column to clear the row floor: `fs 66666666.67`, `durSec 0.0000495`, `relSecSpan
           0`, and `recording.timing.rate 66666666.67` in the export, with `hostAxis` refusing beside
           the number rather than gating it. The file's own note twelve lines above `ppgColsFromHeader`
           forbids exactly this: resolve by NAME, fall back to the tail, never to a fixed index. The
           tail vote carries its own `ns`, so `pc.ns` is the locked layout's answer on both roads.
           AND AN EMPTY CELL IS THE SAME ABSENCE (F2): `BigInt('')` answers `0n`, the value a live
           counter would mean, so every `relNs` read 0 and the axis became a lattice. Both route to
           the catch below, which nulls `relNs` — the file's own unreadable-counter path. */
        const nsRaw = pc.ns >= 0 ? (p[pc.ns] || '').trim() : '';
        if (!nsRaw) {
          nsAbsentRows++;
          throw NS_ABSENT;
        }
        const b = BigInt(nsRaw);
        if (ns0 === null) ns0 = b;
        /* ── MID-FILE CLOCK RESYNC on the DEVICE counter (BLE-TIMEBASE-AT-THE-EDGE-2026-09-16) ──────
           `Number(b - ns0)` anchors every sample to the FIRST row of the file, so when the counter
           steps mid-file the step lands in `relNs`, then in `relSec`, then in every duration, epoch
           grid and export window downstream. Measured with the true F1 magnitude planted into a
           `_PPG.txt`: a 16-second recording published a `relSec` span of **2.4159e8 s — 7.66 years**,
           and `hostAxis` refused at ±50,000 ppm exactly as designed while doing so. That is Clock
           Contract §7's rule in the negative: **a refusal guards the RATE, not the AXIS.** ECGDex
           (`_clockResyncs`) and MotionDex (`parseSensorXYZ`) already split on this; PpgDex did not,
           and the same night's files carry the step.

           THE DISCRIMINATOR IS PHYSICAL, and it is the reason this cannot key on step size alone:
           through a real BLE dropout BOTH clocks keep ticking, so the device delta ≈ the host delta;
           only a clock step makes them disagree. MotionDex's census over 1278 ACC files found 137
           whose worst step is a genuine dropout — the counter is RIGHT about those and re-anchoring
           them would corrupt working recordings — against exactly 3 real resyncs. Identical
           discriminator here, deliberately.

           COST: the host stamp is parsed only when a CANDIDATE step fires (`devDeltaMs` over the
           bound), which is 0–3 rows in a real file, so EFFICIENCY-AUDIT §P1's removal of the per-row
           parseTimestamp stands — `prevPhoneRaw` carries the previous row's stamp as an unparsed
           string reference (O(1), no parse on the hot path). */
        if (prevNsB !== null) {
          const devDeltaMs = Number(b - prevNsB) / 1e6;
          /* ── A BACKWARD STEP IS A SEAM TOO, AND IT NEEDS NO DISCRIMINATOR ────────────────────────
             The test above was `devDeltaMs > BOUND` only, so a counter that RESTARTS never entered
             it. Measured on 2026-09-28's ring night: the ring reconnected at 04:23:30.872 and resumed
             into the SAME `_PPG.txt` with its counter reset, 24 449 332 942 372 ns → 0 — a step of
             −24 449.3 s that this branch could not see. `clockResyncs` stayed null, so no anchors were
             dropped, and `hostAxis` then measured the 84.6 s tail against the night's first minute:
             ok:true, 6040 anchors, ppm −3575.15, maxStepMs 24 398 420, fs 126.31. Downstream, 76 of
             23 659 feet landed more than 2 s from their own row stamp, the worst by 401.9 minutes,
             with 43 order inversions. A green axis over two different oscillator states.

             THE FORWARD TEST NEEDS THE HOST COLUMN BECAUSE A DROPOUT LOOKS LIKE A STEP — through a
             real gap BOTH clocks keep ticking, so only a disagreement between them separates the two,
             and MotionDex's census found 137 files whose worst forward step is a genuine dropout
             against 3 real resyncs. THAT CONFOUND DOES NOT EXIST BACKWARDS. A monotonic device
             counter cannot run backwards through a dropout, because the host advancing is exactly
             what a dropout consists of. So a backward step beyond the bound IS the seam, and
             requiring the host to corroborate it would be requiring evidence of something that
             cannot happen — which, on a night whose seam row happens to carry an unparseable stamp,
             would silently re-admit the whole defect.

             Wren's same measurement names the four forward steps in that file that are NOT seams —
             +19.2 s, +12.9 s, +47.6 s, +89.9 s, all with the host advancing in step — and the
             discriminator above correctly leaves every one of them alone. */
          const backward = devDeltaMs < -PPG_RESYNC_BOUND_MS;
          if (backward || devDeltaMs > PPG_RESYNC_BOUND_MS) {
            const curTs = parseTimestamp(p[0]);
            const prvTs = prevPhoneRaw != null ? parseTimestamp(prevPhoneRaw) : null;
            const phoneDeltaMs = curTs && curTs.tMs != null && prvTs && prvTs.tMs != null ? Math.max(0, curTs.tMs - prvTs.tMs) : null;
            if (backward || (phoneDeltaMs != null ? devDeltaMs - phoneDeltaMs > PPG_RESYNC_BOUND_MS : devDeltaMs > PPG_GAP_CEIL_MS)) {
              /* RE-ANCHOR ON THE HOST, NOT BY SUBTRACTING THE STEP — ONE DEVICE CLOCK PER AXIS
                 (Clock Contract §7). The counter before the sync is a different oscillator state,
                 not merely a shifted one, so imposing the host delta alone would carry the pre-seam
                 segment's error forward as a constant for the whole night.
                 BLIND SEAM: when the seam row's own stamp does not parse there is no host offset to
                 anchor on, and falling back to `Number(b - ns0)` would re-admit the very step being
                 removed. The honest anchor is then the PREVIOUS row's position — an unmeasured gap
                 contributes nothing rather than a fabricated duration (§∅ / Clock Contract §2.6) —
                 and the seam is recorded with `phoneDeltaMs: null` so the absence stays visible. */
              if (t0Ms != null && curTs && curTs.tMs != null) {
                if (prvTs && prvTs.tMs != null && isFinite(prevRelNs)) hostBackMs = _seamShiftMs(curTs.tMs - t0Ms, prvTs.tMs - t0Ms, prevRelNs / 1e6, hostBackMs);
                _markClock(clockMarks, nsArr.length, curTs.tMs, true, devDeltaMs);
              }
              segBaseNs = t0Ms != null && curTs && curTs.tMs != null ? (curTs.tMs - t0Ms - hostBackMs) * 1e6 : isFinite(prevRelNs) ? prevRelNs : Number(b - ns0);
              segNs0 = b;
              /* ONE DEVICE CLOCK PER AXIS (Clock Contract §7). Re-anchoring `relNs` makes the axis
                 CONTINUOUS; it does not make the pre-seam samples the same CLOCK. `hostAxis` measures
                 every divergence relative to its FIRST anchor, so leaving pre-seam anchors in the set
                 measures against a different oscillator state — and because the step is now gone from
                 the axis, hostAxis no longer REFUSES, so that bad rate would reach `fs` instead of
                 being rejected. ECGDex measured this exact path: anchor 0 inside the pre-seam segment,
                 484.7 ppm quoted, the span gate let it through, fs 129.968 → 129.903 — 500 ppm off the
                 same H10's sibling file. The pre-seam anchors are therefore DROPPED and COUNTED, never
                 silently discarded.
                 ⚠️ This half was NOT in the first draft of this fix, and the pre-existing
                 `THE GUARD THAT WORKS · hostAxis REFUSES a stepped counter` leg is what caught it: the
                 moment the axis was bounded, that refusal turned into `ok:true` — the refusal had been
                 doing this work all along. */
              preResyncAnchorsDropped += axisAnchors.length;
              axisAnchors.length = 0;
              axisSteps = [];
              axisRaws = [];
              resyncs.push({
                idx: nsArr.length,
                deviceStepMs: Math.round(devDeltaMs),
                phoneDeltaMs: phoneDeltaMs == null ? null : Math.round(phoneDeltaMs)
              });
            }
          }
        }
        prevNsB = b;
        relNs = segNs0 === null ? Number(b - ns0) : segBaseNs + Number(b - segNs0);
        prevRelNs = relNs;
      } catch (_e) {
        if (_e !== NS_ABSENT) nsBadRows++;
        relNs = NaN;
      }
      prevPhoneRaw = p[0];
      nsArr.push(relNs);
      // Clock Contract: the FIRST stamp is load-bearing (t0Ms + offsetMin). The LAST stamp is
      // read ONLY by the degenerate `deltas.length<=20` fs fallback below, which a real capture (190k
      // valid ns deltas) never takes — so resolve it lazily there instead of parsing every one of ~190k
      // rows for a value that is then discarded. parseTimestamp was ~half of parsePPG's entire cost.
      // (EFFICIENCY-AUDIT-FINDINGS-2026-07-12 §P1.)
      if (t0Ms === null) {
        const ts = parseTimestamp(p[0]);
        if (ts) {
          t0Ms = ts.tMs;
          firstTs = ts;
          // the same row's device time, for the differential correction below (null if unreadable)
          t0DevMs = isFinite(relNs) ? relNs / 1e6 : null;
        }
      }
      // HOST-DISCIPLINED AXIS (WEARABLE-HOST-AXIS-2026-08-02 §2) — sample the host clock as we go.
      // §P1 above removed the per-row parseTimestamp because it was ~half of parsePPG; this restores
      // it on 1 row in PPG_AXIS_EVERY (0.2 %), so that finding stands. Without these anchors the
      // exported axis is the DEVICE crystal alone: −0.34 s/night on a Verity and −18.49 s on an
      // O2Ring, whose error is non-linear and therefore not removable by any single rate.
      if (axisAnchors.length) axisRaws.push(p[0]); // text only, parsed at a step alone
      if (t0Ms !== null && (nsArr.length === 1 || nsArr.length % PPG_AXIS_EVERY === 0)) {
        const at = parseTimestamp(p[0]);
        if (at && isFinite(relNs)) {
          const last = axisAnchors.length ? axisAnchors[axisAnchors.length - 1] : null;
          const next = { devMs: relNs / 1e6, hostMs: at.tMs - t0Ms };
          // the same test, on the same two anchors, as the cut in `ppgOffsetSegments`
          if (last && Math.abs(next.hostMs - next.devMs - (last.hostMs - last.devMs)) > PPG_OFFSET_STEP_BOUND_MS)
            axisSteps.push(
              Object.assign(
                { anchor: axisAnchors.length },
                ppgOffsetStepRow(axisRaws, axisRawsFrom, (r) => nsArr[r] / 1e6, t0Ms, PPG_OFFSET_STEP_BOUND_MS)
              )
            );
          axisAnchors.push(next);
          axisRaws = [p[0]];
          axisRawsFrom = nsArr.length - 1;
        } else axisAnchorsAbsent++;
      }
    }
    const n = ch0.length;
    if (n < 10) {
      /* ── ABSENCE IS NOT A FORMAT ERROR (§∅) ────────────────────────────────────────
         Four inputs reach this floor, and they carry four different claims about the device:
           · nothing was written at all           → the device sent no sample. An ABSENCE.
           · rows exist, no layout matches        → a format error. The columns really are wrong.
           · the layout matches, the values do not → the columns are RIGHT and the file is junk.
           · fewer than 10 good samples           → a real stream, too short to analyse.
         The old message asserted the second for all four. The reason is published on the Error as well
         as in its text, because a caller cannot distinguish what it has to pattern-match out of prose. */
      let why, msg;
      if (rowsSeen === 0) {
        why = 'empty-stream';
        msg = 'No PPG data row in the stream (' + text.length + ' characters) — an ABSENCE, not a layout error. The file was created and never written, or it holds only a header and comments.';
      } else if (rowsShaped === 0) {
        why = 'layout';
        msg =
          'No PPG row matched a known column layout (' +
          rowsSeen +
          ' row(s) read) — expected Polar Sense `*_PPG.txt` (Phone timestamp;sensor ns;ch0;ch1;ch2;ambient) or an O2Ring finger `*_PPG.txt` (Phone timestamp;sensor ns;channel 0).';
      } else if (n === 0) {
        why = 'unreadable-columns';
        msg =
          rowsShaped + ' PPG row(s) carried a known column layout, and every one of them held an unreadable value in a column that layout claims — so the columns are right and the values are not.';
      } else {
        why = 'too-short';
        msg = 'Only ' + n + ' PPG sample(s) parsed, below the floor of 10 — a real stream, too short to analyse.';
      }
      /* The fields ride ON the Error because a caller cannot pattern-match a cause out of prose,
         and §∅ asks a consumer to tell absence from a bad reading. The cast is this file's idiom for
         a shape TypeScript does not model (see glucodex-dsp.js). */
      const err = /** @type {any} */ (new Error(msg));
      err.reason = why;
      err.bytes = text.length;
      err.rowsSeen = rowsSeen;
      err.rowsShaped = rowsShaped;
      err.samples = n;
      throw err;
    }
    // fs from median ns delta (precise) — fall back to phone-clock span
    /* §∅ — A RATE NOBODY MEASURED IS NULL, NEVER 176. The literal used to stand in for the rate and
       then answer for it: with 21 or fewer samples the `deltas.length > 20` gate below ignored the
       device deltas the file DID carry, so a 125 Hz file published 176 Hz (the Verity's nominal
       rate) and a duration 41 % short. 176 is not a floor here, it is a guess. Where NO rate can be
       measured this refuses, as the frame path in `compute` already does: the axis itself would be
       fabricated, and a fabricated axis cannot be annotated (owner ruling 2026-09-17). */
    let fs = /** @type {number|null} */ (null);
    const deltas = [];
    for (let i = 1; i < n; i++) {
      const d = nsArr[i] - nsArr[i - 1];
      if (isFinite(d) && d > 0) deltas.push(d);
    }
    /* ── IS THIS AXIS DRAWN OR MEASURED? (WEARABLE-HOST-AXIS-FOLLOWUPS §F1) ──────────────────────
       An O2Ring session up to 2026-07-27 does not report a clock: its `sensor timestamp [ns]` is
       `sample_index × 7,953,045 ns` — a CONSTANT increment standing in for an assumed 125.738 Hz. Such
       an axis has no timing information in it at all, so its apparent drift is the error in that
       assumption rather than anything about the device, and it must not be spent as a clock (a
       three-cornered hat fed a drawn leg is measuring a constant, not a third source).

       ⛔ THE PROPOSED TEST `first sensor timestamp == 0` DOES NOT WORK — measured, not assumed. Every
       O2Ring fragment starts at 0, including the post-2026-07-28 ones carrying 1574–1861 distinct
       deltas. It separates O2Ring from Polar (relative vs absolute epoch), NOT drawn from measured, so
       it would condemn the good nights too.

       What DOES separate them is how much of the delta distribution sits on ONE value:
         drawn (16 files, ≤07-27) …… 100.0 %      measured (07-28 →) …… 0.6 – 8.8 %
       Reported as a NUMBER, never a bare binary. The middle of that range is genuinely ambiguous on
       short fragments (a 15-min file has few deltas to be diverse with), and a binary that pretends
       otherwise would be the same over-claim this whole brief family exists to remove.

       ⚠️ THE CUT WAS 0.99 AND THAT WAS THE WRONG EDGE OF THIS GAP (2026-09-05). Any value from ~0.10
       to ~1.00 separates the two populations ABOVE, so this file's own corpus could not choose between
       them — and 0.99 is the one end that also demands near-perfection. Two independent measurements
       say it is too high:

         · `clock.js` CK_AXIS_DRAWN_SHARE, 381 box-tree sidecars: real streams reach **56.00 %**
           (Verity ppg; H10 ecg 40.79 %) and drawn streams fall to **79.04 %** when anything interrupts
           them. 0.67 sits in that gap, 0/25 missed with 0/356 false positives, and that comment ends
           "Do not raise this back toward 99 %" — which is exactly where this line stood.
         · residue `2026-09-04-drawn-rule-defeated-by-rounding`, 6 real `Polar_H10_*_ECG.txt`
           fragments: top-delta share **98.63–98.65 %** over 10–13 distinct deltas, ZERO flagged. That
           column IS `index × an assumed rate`; decimal rounding of 1000/130 = 7.6923 ms scatters it.
           The 0.35 pp margin was not a safety margin, it was the width of a rounding artifact.

       So a 0.99 cut measures the STAMP FORMAT and calls the answer provenance. Aligned to 0.67 below.
       Verdicts on this file's own corpus are unchanged — 0.6–8.8 % stays below and 100 % stays above —
       so the move costs nothing here and buys the rounded-rate and interrupted-drawn cases.

       ⚠️ NOT delegated to `DexClock.CK_AXIS_DRAWN_SHARE`, deliberately. Until 2026-10-29 PpgDex did not
       inline `clock.js`, so a bare reference was a ReferenceError. The bundle inlines it now, but a
       realm that loads `ppgdex-dsp.js` without `clock.js` still exists (a worker or a tool), so the
       constant stays duplicated ON PURPOSE and the two must be moved together. */
    let quantizedShare = null;
    /* WHICH ESTIMATOR PRODUCED `fs`. The app printed the note 'median ns delta' beside every rate,
       including rates no median of deltas produced — the report's own words, that the note names an
       estimator the number did not use. Four roads reach `fs`, so the record says which one. */
    let fsBasis = /** @type {string|null} */ (null);
    let hostSpan = /** @type {any} */ (null);
    /* Scan BACKWARD for the last row the main loop would have ACCEPTED and whose stamp parses —
       byte-identical to an eager `lastTs`, but paid for only where it is read. The row filter must
       mirror the main loop's exactly (>= minFields fields, finite ch0); both `minFields` and `ch0Col`
       are the values the main loop RESOLVED, so a single-column finger file is filtered on its own
       layout rather than the Verity's. §P1 removed the per-row parseTimestamp because it was ~half of
       parsePPG's cost; this keeps that win — one backward scan, ≤40 rows on a real file. */
    /* THE SCAN STARTS AT THE LAST ROW THAT THE MAIN LOOP KEPT, AND APPLIES EACH COLUMN TEST OF THAT
       LOOP (Tern #25259, L2). It tested the field count and channel 0 only, so a last row that the
       loop dropped for a bad companion column gave the end stamp. Made-up input: 60 s of rows, then
       one row 600 s later with `junk` in channel 1. `endEpochMs` was 660 s after `t0Ms`. */
    let _lastTsMemo;
    const _ppgLastTs = () => {
      if (_lastTsMemo !== undefined) return _lastTsMemo;
      let t = null;
      const lc = pcols || tailCols;
      for (let li = lastKeptLi; li >= 0 && !t; li--) {
        const line = lines[li].trim();
        if (!line) continue;
        const p = line.split(';');
        if (p.length < minFields) continue;
        if (!isFinite(parseFloat(p[ch0Col]))) continue;
        if (lc) {
          let bad = false;
          for (let k = 1; k < lc.chIdx.length; k++) if (!isFinite(parseFloat(p[lc.chIdx[k]]))) bad = true;
          if (lc.amb >= 0 && !isFinite(parseFloat(p[lc.amb]))) bad = true;
          if (bad) continue;
        }
        t = parseTimestamp(p[0]);
      }
      _lastTsMemo = t;
      return t;
    };
    const rawAx = dual && rawHostMs.length === n ? ringRawAxis(rawHostMs) : null;
    if (rawAx && rawAx.ok && rawAx.fs < RAW_MIN_HZ) {
      const err = /** @type {any} */ (
        new Error(
          'This ring raw file reads ' +
            rawAx.fs.toFixed(1) +
            ' Hz over ' +
            rawAx.replies +
            ' replies, under the ' +
            RAW_MIN_HZ +
            ' Hz floor. The ring fills its buffer at about 200 Hz, so each reply here kept only part of its rows, and the rows of two replies join across a hole that the stamps do not show. A pulse over joined rows would be drawn rather than measured (CLAUDE.md §∅: a DISCONTINUITY refuses).'
        )
      );
      err.reason = 'ring-reply-gapped';
      err.fs = rawAx.fs;
      err.replies = rawAx.replies;
      throw err;
    }
    if (rawAx && rawAx.ok) {
      fs = rawAx.fs;
      fsBasis = 'ring-reply-arrivals';
    } else if (deltas.length) {
      const md = median(deltas);
      if (md > 0) {
        fs = 1e9 / md;
        fsBasis = 'device-delta-median';
      }
      /* TWO QUESTIONS, TWO FLOORS. The RATE needs one delta; the delta CONCENTRATION is a share over a
         population and keeps its 20-delta floor — a 20-delta share is a sample of one, and the
         drawn-axis contract (and its group) publish `quantizedShare: null` rather than a share over
         it. One gate answered both before this split, so the rate had to wait for a population it
         never needed. */
      if (deltas.length > 20 && md > 0) {
        let same = 0;
        for (let i = 0; i < deltas.length; i++) if (deltas[i] === md) same++;
        quantizedShare = same / deltas.length;
      }
    } else if (rawHostMs.length === n && n - rawHostNoStamp > 1) {
      /* ── F2 · A DEAD COUNTER SENT THE RATE TO THE HOST SPAN, AND THE AXIS WAS DRAWN OVER A HOLE ──
         Every device delta is zero here, so that column is not a clock and the host stamps are the
         only timing this file carries. The arm below spanned the FIRST and LAST stamp and published
         `fs = (n-1)/span`; `relSec[i] = i/fs` then spread the samples evenly across that span.
         Measured on a 600 s plant whose rows are absent from 120 s to 240 s: `fs 44` against the
         true 55, `durSec 599.98` against 479.98, `dispHr 48` against 60, and no `recording.coverage`
         at all — a uniform axis over a span the device never covered, while the export's own
         `rateReason` quoted the host axis saying no rate exists.
         A SPAN CANNOT SAY WHETHER IT IS ONE STRETCH, so this arm measures that. `maxGapMs` is the
         largest step between two neighbouring host stamps, and `drawMaxMs` is the worst distance
         between where the uniform axis puts a sample and where that sample's own host stamp says it
         was. A file with a hole keeps its rate and PUBLISHES the hole; a file whose largest gap
         outweighs the rest of the span REFUSES, because the rows are then two stretches.
         The stamps are `rawHostMs`, collected in the row loop for exactly the rows this parse
         accepted, so the arm costs one pass and no second read of the file. */
      /* THE CHECK RUNS OVER THE STAMPED ROWS (Tern #25055, D19). `stamped` holds their row numbers.
         Between two stamped rows the rows with no stamp take the median step for each row, so a
         run of unstamped rows is not read as a hole and a real hole between them is. With every
         row stamped each figure below is the former one. */
      const stamped = [];
      for (let i = 0; i < n; i++) if (isFinite(rawHostMs[i])) stamped.push(i);
      const i0 = stamped[0],
        iL = stamped[stamped.length - 1];
      const spanMs = rawHostMs[iL] - rawHostMs[i0];
      if (spanMs > 0) {
        const cand = ((iL - i0) * 1000) / spanMs;
        const steps = [];
        for (let q = 1; q < stamped.length; q++) steps.push((rawHostMs[stamped[q]] - rawHostMs[stamped[q - 1]]) / (stamped[q] - stamped[q - 1]));
        const medStep = rawHostNoStamp > 0 ? median(steps) : 0;
        let drawMaxMs = 0,
          drawAtRow = 0,
          maxGapMs = 0,
          gapAtRow = 0;
        for (let q = 1; q < stamped.length; q++) {
          const i = stamped[q],
            pv = stamped[q - 1];
          const dev = Math.abs(rawHostMs[i] - rawHostMs[i0] - ((i - i0) * spanMs) / (iL - i0));
          if (dev > drawMaxMs) {
            drawMaxMs = dev;
            drawAtRow = i;
          }
          const gap = rawHostMs[i] - rawHostMs[pv] - (i - pv - 1) * medStep;
          if (gap > maxGapMs) {
            maxGapMs = gap;
            gapAtRow = i;
          }
        }
        const gapShare = maxGapMs / spanMs;
        if (gapShare > PPG_HOST_GAP_SHARE) {
          const err = /** @type {any} */ (
            new Error(
              'PpgDex.parsePPG: this stream carries no device counter (' +
                nsAbsentRows +
                ' of ' +
                rowsShaped +
                ' shaped row(s) read an absent cell), so a rate can only come from the host stamps — and one host gap of ' +
                Math.round(maxGapMs) +
                ' ms at row ' +
                gapAtRow +
                ' of ' +
                n +
                ' takes ' +
                Math.round(gapShare * 100) +
                ' % of the ' +
                Math.round(spanMs / 1000) +
                ' s span (bound ' +
                Math.round(PPG_HOST_GAP_SHARE * 100) +
                ' %). One gap outweighs every other gap added together, so these rows are two recordings rather than one stretch, and a rate over the whole span would be drawn rather than measured (CLAUDE.md §∅: a DISCONTINUITY refuses, reduced COVERAGE annotates).'
            )
          );
          err.reason = 'host-span-split';
          err.hostSpanSec = spanMs / 1000;
          err.maxGapMs = maxGapMs;
          err.gapAtRow = gapAtRow;
          err.samples = n;
          throw err;
        }
        fs = cand;
        fsBasis = 'host-span-rows';
        hostSpan = {
          rows: n,
          spanSec: spanMs / 1000,
          maxGapMs,
          gapAtRow,
          gapShare: Math.round(gapShare * 10000) / 10000,
          drawMaxMs: Math.round(drawMaxMs * 1000) / 1000,
          drawAtRow
        };
      }
    } else {
      /* Lazy `lastTs` (§P1): the backward scan is paid for only where it is needed — this degenerate fs
         fallback, and `endEpochMs` below. See `_ppgLastTs`. */
      const lastTs = _ppgLastTs();
      if (firstTs && lastTs && lastTs.tMs > firstTs.tMs) {
        fs = (n - 1) / ((lastTs.tMs - firstTs.tMs) / 1000);
        /* NAMED APART from the arm above on purpose: this road holds two stamps, so it cannot say
           whether the rows between them are one stretch. The arm above holds every row's stamp and
           measures that. */
        fsBasis = 'host-span-ends';
      }
    }
    if (fs == null || !(fs > 0)) {
      const err = /** @type {any} */ (
        new Error(
          'PpgDex.parsePPG: this stream carries no measurable sample rate — every device ns delta is zero or unreadable, and no row carries a parseable clock to span — so the time axis cannot be built. Refusing rather than assuming 176 Hz (CLAUDE.md §∅: a rate that was not measured is null, never a number).'
        )
      );
      err.reason = 'no-sample-rate';
      throw err;
    }
    // `fs` is derived from the DEVICE's ns deltas, so it is samples per DEVICE second. Once relSec is
    // host-disciplined, it must become samples per HOST second or `1/fs` no longer matches the spacing
    // of the very axis it indexes. ≤0.03 % on a Polar, 0.16 % on the O2Ring — small, but a self-
    // inconsistent rec is the kind of thing that is only ever found much later, in something else.
    /* ⚠️ THE SURVIVING SEGMENT MUST BE ABLE TO CARRY AN AXIS, AND PpgDex MUST SAY SO ITSELF.
       `DexClock.hostAxis` refuses below three anchors, but a realm without `clock.js` (the shipped app
       until 2026-10-29) has no such refusal, and the `{ ok: false }` fallback below says nothing about
       why. After a seam the pre-resync anchors are dropped, so what
       remains is one segment — and a segment of one or two anchors is not a short measurement, it is
       not a measurement. Naming the count here keeps the two cases apart in the export: "this bundle
       has no clock spine" and "this night's post-seam segment was too short to measure a rate over"
       are different facts and both used to read as a bare `ok:false`. */
    const CK_AXIS_MIN_ANCHORS = 3; // clock.js's own floor, restated because it is not inlined here
    /* Built from the SAME anchors the host axis uses, so the two describe one series and can be
       compared rather than merely coexisting. */
    const offSegs = ppgOffsetSegments(axisAnchors, PPG_OFFSET_STEP_BOUND_MS);
    /* ── ONE AXIS PER SEGMENT — piecewise-AXIS, not piecewise-flat ───────────────────────────────
       The segmentation belongs to the ANCHORS. Within a segment the correction stays exactly what it
       is today; the only thing a seam forbids is INTERPOLATING ACROSS IT, and that is all that needed
       forbidding. Two earlier spellings were wrong and the suite refused both, each for a reason that
       is now a test:
         · a FLAT offset per segment discards the host rather than smoothing it — `relSec` becomes the
           device axis plus a number, so a +2000 ppm host error measured 0 and a planted 400 ms
           host-stamp step vanished from the output. Tracking the host is what host-disciplined MEANS.
         · LINEAR between a segment's raw anchors re-admits the BLE stamp jitter that Clock Contract
           §7's running median of width 21 exists to remove — it moved four golden exports on
           synthetics that carry no step at all, which is how it was caught.
       ⚠️ A SINGLE SEGMENT TAKES TODAY'S PATH, BY CONSTRUCTION AND NOT BY COINCIDENCE. `multiSeg` is
       false for every stream without a step, so `hostAx` is used unchanged and such a night's export
       is byte-identical. That is the control, and it is structural: there is no arithmetic here that
       could drift it. */
    const multiSeg = offSegs.ok && offSegs.segments.length > 1;
    /* ── THE SEGMENT MODEL'S FLATNESS FLOOR, CARRIED UP TO THE WHOLE-FILE AXIS ──────────────────
       Row `2026-10-29-the-implied-single-segment-publishes-a-rate-with-no-floor-applied`: a recording
       the model never segmented contributes ONE IMPLIED segment, this node floors it, and
       `offsetSegments` is published only where `multiSeg` holds — so that verdict was computed and
       then dropped. `tools/ring-offset-census.mjs` synthesises the implied segment itself to count
       these nights, and its stand-in carries the whole-file `ppm` with `rateReason: null`, which
       reads as "no test refused this rate" over a segment nothing ever asked.
       The span half of the row's floor reached the export on 2026-10-31 and the drawn/independent
       half in #4218. FLATNESS is the one test `ppgOffsetSegments` applies that no published surface
       carried, and it is the §∅ question in the owner's own terms (2026-09-17): does the window still
       describe ONE continuous stretch of signal? A residual over `PPG_FLAT_RESIDUAL_K` times the
       segment's own jitter says it holds structure the flat model has not removed.
       A THREE-VALUED AND over the segments, never the first one: the whole-file axis SPANS the seams,
       so one unflat segment leaves the whole series unflat whatever its neighbours read. `false`
       wins, then `null` (§∅ — an unmeasured test may not certify a rate), and `true` only where every
       segment cleared it. The DECIDING segment's two numbers travel beside the verdict per §7, so a
       reader sees the residual and the jitter that refused rather than a bare `false`. */
    const flatSegs = offSegs.ok ? offSegs.segments : [];
    const flatDecider =
      flatSegs.find(function (s) {
        return s.flat === false;
      }) ||
      flatSegs.find(function (s) {
        return s.flat == null;
      }) ||
      flatSegs[0] ||
      null;
    const axisFlat = !flatSegs.length
      ? null
      : flatSegs.some(function (s) {
            return s.flat === false;
          })
        ? false
        : flatSegs.some(function (s) {
              return s.flat == null;
            })
          ? null
          : true;
    const segAxes =
      multiSeg && typeof DexClock !== 'undefined' && DexClock.hostAxis
        ? offSegs.segments.map(function (s) {
            return DexClock.hostAxis(axisAnchors.slice(s.lo, s.hi), {});
          })
        : null;
    /* ── EACH SEGMENT KEEPS ITS OWN OFFSET, AND A ROW FINDS ITS SEGMENT BY ITS ROW NUMBER (PG-1) ──
       `hostAxis` answers relative to the FIRST anchor of the list it gets, so one axis per segment
       alone loses the step between two segments. Every sample after a step of 30 s then sat 30 s
       wrong to the end of the file, and two steps added up. `baseMs` puts the step back: the median,
       over the segment's own anchors, of what the offset holds beyond the axis correction. All bases
       are relative to the first segment, whose base is 0, so its samples keep their former times.

       A segment whose own axis refused has no slope. It keeps its flat offset, measured on its own
       anchors, and borrows nothing from a neighbour (§7).

       THE ROW, NOT THE DEVICE TIME: after a negative step one device time occurs two times. A segment
       starts at the row `ppgOffsetStepRow` found. The first one starts at row 0 and the last one ends
       with the file.

       A HOST THAT RAN BACK IS NOT A DEVICE STEP. Its jump comes off every later base, so the samples
       go on in elapsed time as the device counted it. A jump of one hour forward goes the
       same way: it is the start of summer time. Any other host jump FORWARD does move the samples: a
       silence in which the counter stood still looks the same, and there the host is right. So after a
       backward host step this node and a node that follows the host differ by that step. ECGDex follows
       a host step of -30 s, and it stays on elapsed time at a host step of one hour, as this node does. */
    const segPlan = multiSeg
      ? offSegs.segments.map(function (s, k) {
          const ax = segAxes && segAxes[k] && segAxes[k].ok ? segAxes[k] : null;
          const base = ax ? _ppgMedian(axisAnchors.slice(s.lo, s.hi).map((x) => x.hostMs - x.devMs - ax.correctionAt(x.devMs))) : s.flatOffsetMs;
          const step = k ? axisSteps.find((x) => x.anchor === s.lo) : null;
          return { ax, baseMs: base, step, fromRow: step ? step.row : 0, absentRows: 0, absentReason: /** @type {string|null} */ (null) };
        })
      : null;
    if (segPlan) {
      const base0 = segPlan[0].baseMs;
      let hostJump = 0;
      for (const s of segPlan) {
        if (s.step) hostJump += s.step.hostJumpMs;
        s.baseMs -= base0 + hostJump;
      }
    }
    const hostAx =
      axisAnchors.length < CK_AXIS_MIN_ANCHORS
        ? /* The reason names a resync only where the parse dropped anchors at one (Tern #25259, L1).
             A short clean record has no resync, so the text names the record. */
          { ok: false, reason: `${preResyncAnchorsDropped > 0 ? 'post-resync segment' : 'the record'} carries ${axisAnchors.length} anchor(s), below the ${CK_AXIS_MIN_ANCHORS} an axis needs` }
        : typeof DexClock !== 'undefined' && DexClock.hostAxis
          ? DexClock.hostAxis(axisAnchors, {})
          : { ok: false, reason: 'no clock spine in this bundle' };
    /* NOT span-gated, on purpose — the export's `rate`/`rateReason` say what span this rate rests on
       instead of refusing it (owner, board #2180). The flag records whether the division REACHED `fs`,
       because the `device-crystal` branch below overwrites `fs` with the ADC constant and a consumer
       cannot otherwise tell a measured `ppm` that moved the rate from one that moved nothing. */
    let rateAppliedToFs = false;
    /* THE SENTENCE BESIDE THE FLAG, because `rateApplied:false` names no cause on its own. Three
       different things stop a measured `ppm` from reaching the published rate here, and each has its
       own remedy: a refused axis, a non-finite rate, and the 0.01 Hz quantisation below. The shared
       timing block quotes this where the node wrote one and invents nothing where it did not. */
    let fsRateReason = null;
    /* ⚠️ THE FLAG READS THE PUBLISHED `fs`, NOT THE DIVISION — a rate quantised back to its old value
       reached nothing, exactly like the crystal overwrite this field was written for. The line below
       rounds to 0.01 Hz, which is 80 ppm at the ring's 125 Hz, so any `|ppm|` under 40 leaves `fs`
       where it was. Measured on the committed finger twin: `ppm` is -6.87, `fs` does not move, and
       this flag published `true` (row
       2026-10-29-ppgdex-rounds-its-corrected-rate-into-eighty-ppm-steps). Over the 288
       host-disciplined ring fragments that build an axis, 154 carry `abs(ppm) < 40` and the median is
       32.8 ppm, so the median fragment claimed a correction it did not keep.
       `fs` ITSELF IS UNCHANGED HERE, deliberately: whether to stop quantising the corrected rate is
       an `fs` change, and `PPGDEX-SUBFLOOR-RATE-TEST-2026-10-29-BRIEF.md` item 1 records the owner's
       order that no `fs` change lands while the ECG cannot referee one. This makes the erasure
       VISIBLE; it does not decide it. */
    const fsBeforeCorrection = Math.round(fs * 100) / 100;
    /* A FALSE RATE DIVIDES NOTHING (Kestrel #33195, Tern #33196). One clock step makes a `ppm` of its size
       over the span, and the division then moved `durSec` by the whole step. That is a discontinuity,
       so it refuses; a short span stays annotated (board #2180). It holds on a DRAWN column too,
       because the division runs there as well. */
    const axisStepMs = _ppgAxisStep(hostAx);
    const axisJump = axisStepMs === null ? null : _ppgLargestJump(axisAnchors);
    const axisPause = axisStepMs !== null && _ppgIsPause(axisAnchors, axisJump, PPG_AXIS_MAX_STEP_MS);
    const axisApart = axisStepMs !== null && !axisPause;
    let fsDivided = false;
    if (hostAx.ok && isFinite(hostAx.ppm) && !axisApart) {
      fs = fs / (1 + hostAx.ppm / 1e6);
      fsDivided = true;
    }
    fs = Math.round(fs * 100) / 100;
    rateAppliedToFs = fsDivided && fs !== fsBeforeCorrection;
    if (!hostAx.ok) fsRateReason = hostAx.reason || 'the host axis refused and named no reason';
    else if (axisApart) fsRateReason = _ppgApartReason(axisStepMs);
    else if (!fsDivided) fsRateReason = 'the host axis measured no finite rate to divide by';
    else if (!rateAppliedToFs)
      fsRateReason =
        'the correction rounded out at the 0.01 Hz step the published rate carries — ' +
        Math.round(hostAx.ppm * 100) / 100 +
        ' ppm is under the ~' +
        Math.round((1e6 * 0.01) / fs) +
        ' ppm that step spans at ' +
        fs +
        ' Hz';
    /* `timingSource` is the field a consumer should actually branch on, and the reason this is computed
       rather than assumed. DRAWN + host anchors ⇒ every bit of real timing came from the host, and the
       device contributed only sample ORDER. DRAWN + no anchors ⇒ `'none'`: the recording carries no
       timing information whatsoever and must never be spent as a clock leg — closure, three-cornered hat
       and PAT all silently accept such a leg today and measure a constant. */
    /* 0.67 — the same cut as `clock.js` CK_AXIS_DRAWN_SHARE, on that file's 381-sidecar measurement.
       Kept as a literal because a realm without `clock.js` has no `DexClock`; see the block above. */
    /* ⚠️ TRI-STATE, and §∅ is why. `quantizedShare` stays `null` whenever fewer than 21 ns deltas
       resolved (the `deltas.length > 20` guard above), and this line used to read
       `quantizedShare != null && quantizedShare >= 0.67` — so an UNMEASURED concentration published a
       definite `false`, and `false` here means "this column IS a clock". The three states are the
       three the data has: concentrated, spread, and never counted. */
    const axisDrawn = quantizedShare == null ? null : quantizedShare >= 0.67;
    // relSec per sample from ns, DISCIPLINED to the host clock (WEARABLE-HOST-AXIS §2); else index/fs.
    // The device crystal keeps the fine structure (the correction's own slope is ~30 ppm, i.e. 30 µs
    // per second, so RR/PPI intervals are untouched) while its RATE error is removed. If too few
    // anchors resolved, `ok:false` and the raw device axis is kept — an uncorrected axis is honest,
    // a fabricated correction is not.
    /* ── §🔒.7 · THE CORRECTION IS DIFFERENTIAL, AGAINST THE ROW THAT SUPPLIED `t0Ms` ──────────
       `relSec` counts HOST-elapsed seconds since `t0Ms`, and `t0Ms` is the host stamp of one real
       row. At that row the divergence between the two columns is 0 by construction, so the axis must
       answer 0 there. It does not: `correctionAt` is a running median of width `CK_AXIS_WIN` over the
       divergence series, and at the first anchor that median is a SAMPLE OF THE HOST JITTER. The
       whole sample then lands on every `relSec` as a constant, and the export places sample 0 at two
       different times at once — `t0Ms`, and `t0Ms + relSec[0] * 1000`.
       MEASURED (board #9329, 20 Verity segments of 0.05 h to 8.26 h, every one building an axis of
       59 to 6054 anchors): `|relSec[0]|` median 19.6 ms, max 234.8 ms, 14 of 20 over 10 ms. It
       carries either sign and does not track duration — the 8.26 h segment reads +12.9 ms while the
       1.92 h one reads -234.8 ms. On synthetic anchors at the same geometry a clean host column
       answers exactly 0, drift alone answers -1.4 ms at -30 ppm, and 200 ms of jitter answers
       -67 ms. So the term is the jitter and not the drift.
       Subtracting the correction AT THAT ROW pins the estimate through the one point the stream
       states, and keeps the slope that removes the rate error. A step of the segment model survives
       too, because one constant comes off every segment alike.
       ⚠️ IT DOES NOT REDUCE THE ABSOLUTE HOST ERROR, and the field below must not be read as if it
       did: the series is re-anchored on that row's OWN stamp, which carries that row's own jitter.
       What it removes is the DISAGREEMENT with the published `t0Ms`.
       ∅ · A BASELINE THAT CANNOT BE TAKEN IS NAMED, NEVER ASSUMED. Where the start row carried no
       readable device counter there is no point to pin through, so the samples keep the raw device
       axis and `startCorrectionReason` says which test refused. A 0 baseline here would be the
       absolute form again, wearing a corrected name. */
    /* `k` is the segment of the row. The start row is in the first one. */
    const corrAt = function (devMs, k) {
      if (segPlan) return segPlan[k].baseMs + (segPlan[k].ax ? segPlan[k].ax.correctionAt(devMs) : 0);
      return hostAx.ok ? hostAx.correctionAt(devMs) : 0;
    };
    const corrApplies = multiSeg || hostAx.ok;
    let startCorrectionMs = null,
      startCorrectionReason = null;
    if (!corrApplies) startCorrectionReason = hostAx.ok ? null : hostAx.reason || 'no host-disciplined axis';
    else if (t0DevMs == null) startCorrectionReason = 'the row that supplied t0Ms carried no readable device counter, so the axis has no point of zero divergence to pin through';
    else {
      const c0 = corrAt(t0DevMs, 0);
      if (!isFinite(c0)) startCorrectionReason = 'the host axis answered a non-finite correction at the start row';
      else startCorrectionMs = c0;
    }
    /* The subtrahend, and the one place it is decided: a refused baseline contributes NOTHING rather
       than a 0 that reads as a measurement. The guard above is why this cannot be `?? 0` (§∅). */
    const startCorrApplied = startCorrectionMs != null;
    let relSec = new Float64Array(n);
    let relSecFilledRows = 0;
    /* ∅ THE ROWS WHOSE TIME NOBODY KNOWS, one flag per sample (PG-1). Null when there is none, so a
       record without a step allocates nothing. `relSec` still holds an ordered number there, because
       each reader of it needs one. The flag is what says that the number is a place and not a time. */
    let stepAbsent = /** @type {Uint8Array|null} */ (null);
    if (rawAx && rawAx.ok) relSec = rawAx.relSec;
    else if (deltas.length > 20) {
      let seg = 0;
      for (let i = 0; i < n; i++) {
        while (segPlan && seg + 1 < segPlan.length && i >= segPlan[seg + 1].fromRow) seg++;
        if (!isFinite(nsArr[i])) {
          relSec[i] = NaN; // filled below from its device-timed neighbours (API sweep F012)
          continue;
        }
        const devMs = nsArr[i] / 1e6;
        /* THE OFFSET SEGMENTS ARE THE CORRECTION when the stream has any (owner ruling 2026-09-29,
           option (c)). A step of the offset is removed by a step of the correction; `hostAxis`'s
           single rate cannot represent one, and on the 2026-09-28 ring night it turned a 47-second
           replay into 3575 ppm of drift that never happened. Where there is no step the segment model
           is ONE segment whose flat offset is the median — which is what the host axis was already
           approximating — so nothing here depends on a stream misbehaving.
           `hostAx` remains the fallback for the case this model declines: no anchors at all. */
        /* A REFUSED BASELINE DROPS THE CORRECTION, it does not apply it whole. An absolute
           correction over an unknown origin is the defect this block removes, so the honest
           degradation is the uncorrected device axis with `startCorrectionReason` beside it. */
        relSec[i] = startCorrApplied ? (devMs + corrAt(devMs, seg) - startCorrectionMs) / 1000 : devMs / 1000;
      }
      /* THE TWO KINDS OF ABSENT ROW AT A STEP. The first is a row that `ppgOffsetStepRow` could not
         give to a segment. The second is a row of the new segment whose time is not after the last
         row of the old one: the offsets carry the jitter of the host stamps, and time does not run
         back. Both lose their time here, and the fill below gives them an ordered place. */
      if (segPlan && startCorrApplied) {
        const mark = (s, i, reason) => {
          if (!stepAbsent) stepAbsent = new Uint8Array(n);
          stepAbsent[i] = 1;
          relSec[i] = NaN;
          s.absentRows++;
          if (!s.absentReason) s.absentReason = reason;
        };
        for (const s of segPlan) {
          if (!s.step) continue;
          for (let i = s.step.lo; i < s.step.hi; i++) mark(s, i, s.step.reason);
          let last = s.step.lo - 1;
          while (last >= 0 && !Number.isFinite(relSec[last])) last--;
          for (let i = s.fromRow; last >= 0 && i < n && !(relSec[i] > relSec[last]); i++) mark(s, i, 'offset-step-overlap');
        }
      }
      /* API sweep F012 — a row with no readable counter took `i / fs`, an index-grid second, while its
         neighbours sat on accumulated device seconds. After a drop the device axis runs ahead of the
         grid, so the spliced row stepped backwards. The row keeps its sample, so it needs a place on
         the axis: interpolate between the nearest counted rows, or step 1/fs from the one counted
         side. `relSecFilledRows` counts the placed rows, so the estimate stays visible. */
      let _prev = -1;
      for (let i = 0; i <= n; i++) {
        if (i < n && !Number.isFinite(relSec[i])) continue;
        if (i - _prev > 1) {
          for (let k = _prev + 1; k < i; k++) {
            if (_prev >= 0 && i < n) relSec[k] = relSec[_prev] + ((relSec[i] - relSec[_prev]) * (k - _prev)) / (i - _prev);
            else if (_prev >= 0) relSec[k] = relSec[_prev] + (k - _prev) / fs;
            else if (i < n) relSec[k] = relSec[i] - (i - k) / fs;
            else relSec[k] = k / fs;
            relSecFilledRows++;
          }
        }
        _prev = i;
      }
    } else {
      /* ∅ This road places EVERY row by its index, and a row with no counter has no other place. It is
         an estimate here as it is above, so the count says so (row `rows-placed-by-index-…`, 2026-12-25). */
      for (let i = 0; i < n; i++) {
        relSec[i] = i / fs;
        if (!Number.isFinite(nsArr[i])) relSecFilledRows++;
      }
    }
    const chArr = nCh === 1 ? [Float32Array.from(ch0)] : nCh === 2 ? [Float32Array.from(ch0), Float32Array.from(ch1)] : [Float32Array.from(ch0), Float32Array.from(ch1), Float32Array.from(ch2)];
    /* §∅ P5 clause 2 — the `_PPGRUNS.txt` companion, when the ingest attached one. Parsed ONCE
       here rather than per channel, and keyed by the writer's own channel LABEL (`channel 0`),
       which is the same label `_PPG.txt`'s header uses — so the two sides are joined on a name
       both files actually carry, not on an index one of them merely implies. */
    const _runsParsed = parsePinnedRuns(opts && opts.runsText);
    /* ∅ A PRESENT sidecar that is empty, unreadable or without one good row takes the NO-SIDECAR road below, because that road publishes the
       absence (`pinnedCrossCheck: null`) rather than a zero. The reason travels on the record. */
    const _runsEmptyReason = _runsParsed && _runsParsed.err ? _runsParsed.err : null;
    const _runs = _runsEmptyReason ? null : _runsParsed;
    const _chanKey = function (ci) {
      return 'channel ' + ci;
    };
    // SITE is a layout fact, not a guess — but COLUMN COUNT ALONE IS NOT THE LAYOUT. The O2Ring emits
    // BOTH a 1-column pleth and a 3-column file whose three columns are the SAME reading replicated
    // (`124;124;124;0`), and column-count-only classification therefore called the ring a Verity on
    // every 3-column night. Measured over the 2026-07-16..25 corpus, with channels read BY HEADER NAME
    // (two namings exist: `channel 0..2` and `ppg0..2`):
    //
    //     O2Ring   526 three-column files   100.0 % of rows identical across channels   (min = max)
    //     Verity   261 three-column files     0.0 % of rows identical across channels   (min = max)
    //
    // Perfect separation, no overlap. Replication is therefore the discriminator, and it is decided on
    // the DATA rather than the header, so a future vendor renaming its columns changes nothing.
    //
    // Why it matters: site drives the morphology evidence tier (PPGDEX-O2RING-FINGER-SITE §5) and the
    // O2Ring sentinel pass below. Three of five audited nights were graded under the wrong site, and
    // the ring's 156-sentinel handling was skipped on every 3-column file it ever wrote.
    //
    // The scan is exact and stops at the first mismatch — with 0 % of Verity rows identical that is
    // the first sample, so the common case costs one comparison.
    /* The scan itself now lives in `deriveSiteFromLayout` (just below this function) so the
       SignalFrame ingest path can apply the IDENTICAL rule. It used to sit inline here, and a
       frame-routed recording therefore carried no `site` at all — it fell through to
       `rec.site || 'wrist'` in the export. That was invisible while only the 3-LED Verity could
       route (wrist is right for it, by luck) and became wrong the moment the O2Ring finger pleth
       got an adapter (ENGINE-VERIFICATION-FINDINGS §1.4). One rule, two callers. */
    /* THE LAYOUT NAMES THE DEVICE, NOT THE LIMB. A one-channel replicated stream is an O2Ring and a
       three-LED stream is a Verity — that much IS decided on the data and is reliable. What follows
       from it does not: this value is then spent as an ANATOMICAL fact. It selects the morphology
       evidence tier (dicrotic notch, augmentation index, reflection index, Takazawa b/a — every one
       of them site-sensitive and graded against WRIST-validated literature) and it gates three
       Integrator fusion paths.

       A strap goes where the wearer puts it. On this deployment the Verity is worn on the LEFT ANKLE
       and has been labelled 'wrist' throughout — so its pulse-wave morphology has been carrying a tier
       justified by wrist studies, at a site much further from the heart with an entirely different
       reflection profile. That is a metric holding a grade it never earned, which is the one thing
       this suite's evidence ladder exists to prevent.

       The site cannot be recovered from the waveform, so it is not guessed. `site` keeps its derived
       value (consumers gate on it and the sentinel pass genuinely is a device property), and
       `siteSource` now says where that value came from — so a reader can tell a DECLARED limb from a
       device default, and a grader can decline to award a site-validated tier to a default. */
    const site = deriveSiteFromLayout(chArr, n, dual);
    // Sentinel pass runs ONLY on the finger layout — 156 is the O2Ring's marker and carries no meaning
    // in a Verity count stream (where it would be an ordinary, and astronomically rare, raw ADC value).
    // Keyed on SITE, not on nCh: a replicated 3-column O2Ring file is still an O2Ring, and keying on
    // the column count skipped the sentinel pass on 526 of its files in this corpus alone.
    const sent = site === 'finger' ? markO2BeatMarkers(chArr[0]) : null;
    /* See the hostAxis block below (DA-V §2.7 F17). `axisDrawn` is the STATISTICAL signature; this is
       the PROVENANCE fact — an O2Ring finger layout carries a host-synthesised axis whether or not the
       writer's rate estimator happens to have left it quantized. Named separately from `axisDrawn` so
       the two stay distinguishable: `quantizedShare` is still published raw, and a reader can still
       see that the fingerprint is absent while the verdict is drawn. */
    /* `site === 'finger'` FIRST, so the layout rule still settles the O2Ring on provenance whatever
       the statistic did. Otherwise the statistic's own verdict carries, INCLUDING its `null`: an OR
       would collapse an unknown into `false` again, one line after the fix above. */
    const axisSynthetic = site === 'finger' ? true : axisDrawn;
    /* THE SAME FACT UNDER THE FLEET'S NAME, because a consumer refuses on the NAME. `clock.js`
       publishes `deviceDrawn`/`drawnShare`/`drawnReason`, and every migrated consumer tests
       `deviceDrawn === true` — `pat-drift-attribution.ppmContribution` and `pat-host-offset` by name.
       This node spelled its verdict `drawn` alone, so those refusals read a key that is never present
       and a drawn ring axis was spent as a crystal.
       ⚠️ THE ALIAS IS `axisSynthetic`, NOT `hostAx.deviceDrawn`, AND THE CORPUS DECIDES THAT. The
       spine's statistic is computed over the ANCHORS; segment re-anchoring leaves the ring's
       inter-anchor deltas unconcentrated, so it reads NOT drawn on the nights that matter most.
       Measured 2026-10-25 over the 74 committed `PpgDexFinger_*` exports: all 74 are drawn, 63 carry
       `quantizedShare < 0.67`, and ALL 35 of the exports publishing an impossible |ppm| > 50 sit in
       that 63 at a share near 0.0001. Forwarding the spine's verdict would therefore publish
       `deviceDrawn:false` on every one of them and leave the refusal exactly as dead as it is now.
       `axisSynthetic` is the broader and the CORRECT answer to the question a consumer asks — is the
       device column a clock — because the finger layout settles it on provenance when the statistic
       cannot see it. */
    const axisDrawnReason =
      axisSynthetic === false
        ? null
        : axisSynthetic == null
          ? /* The absence has its own sentence, because `drawn: null` with no reason reads as a missing
               field rather than an unmeasured one. */
            'device inter-sample delta concentration is UNMEASURED — fewer than 21 ns deltas resolved, so whether this column is a counter or a clock is unknown, not false'
          : axisDrawn && quantizedShare != null
            ? 'device inter-sample deltas concentrate on one value (' + (quantizedShare * 100).toFixed(2) + ' % share) — a synthesised counter, not a clock, whatever ppm it reports'
            : 'O2Ring finger layout — the device column is host-synthesised by construction (DA-V §2.7 F17), whatever the ' +
              (quantizedShare == null ? 'absent' : (quantizedShare * 100).toFixed(2) + ' %') +
              ' delta share says';
    /* ── DEVICE-CRYSTAL TIMEBASE (O2RING-ADAPTIVE-TIMEBASE Stage 2) ─────────────────────────────────
       O2Ring finger only, opt-in. Rebuild relSec on the 125.000 crystal grid instead of the
       host-disciplined ROW-rate axis: real ADC samples advance by 1/125.000, the inserted `156` beat
       markers (the sentinel `gap` rows) advance NOTHING, and each contiguous SEGMENT is re-anchored to
       the host-disciplined axis at every genuine loss (a `relSec` jump beyond TIME_GAP_STEPS/fs). So:
         · on a clean night this is exactly "cumulative-real-samples / 125.000 from the host t0" — the
           construction validated against H10 chest ECG (crystal +0.17 bpm / −0.4 ms rMSSD vs ECG);
         · genuine losses are PRESERVED (the segment anchors keep the host's honest gap timing), so
           intervalsSpanningTimeGap / coverage still see every discontinuity;
         · the RATE that accumulates error across a night is the crystal, never a possibly-untrusted host
           clock — which is the whole point (safe when the host is good, protective when it is not).
       host t0 is unchanged (t0Ms already the host anchor); only the intra-segment RATE and the marker
       deflation change. fs becomes 125.000 so 1/fs matches the real-sample spacing it indexes. */
    /* THE EFFECTIVE TIMEBASE for an O2Ring FINGER recording, by precedence (Stage 3b):
         1. opts.timebase — an explicit caller override (tests, signal-orchestrate)
         2. embeddedTimebase — the `# timebase=…` the capture host stamped into the file (Stage 3a decision)
         3. DEFAULT 'host-disciplined' — the axis the corpus rates better. The crystal held this slot
            from Stage 3b until 2026-11-02, on the ONE-night ECG validation in
            `O2RING-ADAPTIVE-TIMEBASE-2026-08-08-BRIEF.md` §3.
            `RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md` §4 then scored 93 nights against the same H10
            ECG: over the 22 box-QC-PASS nights the crystal reads 0.24 bpm high where the host axis reads
            0.00, crystal worse on 18 nights and better on NONE, worst night +2.66 bpm. That brief's
            §5.4 calls the crystal default unsupported, and 33 of the 93 nights carry no embed, so the
            default is what they ride. A Verity ignores all of this (not a finger either/or) → null.
         THE DEFAULT IS NOT A MEASUREMENT (∅). An unstamped file now rides the host axis WITHOUT the host
         having earned discipline, which is the same silent assumption the crystal default made in the
         other direction. So `timebaseSource` names which of the three rules chose it — 'caller',
         'embedded' or 'default' — on the `site`/`siteSource` pattern above: a consumer can tell a
         stratum-1 embed from this fallback instead of inheriting a verdict neither clock earned. */
    const explicitTimebase = opts.timebase === 'device-crystal' || opts.timebase === 'host-disciplined';
    const wantTimebase = explicitTimebase ? opts.timebase : embeddedTimebase || 'host-disciplined';
    // the 125 Hz crystal grid is the pleth's; the raw file runs at 200 rows a second
    let timebase = site === 'finger' ? (dual ? 'host-disciplined' : wantTimebase) : null;
    const timebaseSource = site === 'finger' ? (explicitTimebase ? 'caller' : embeddedTimebase ? 'embedded' : 'default') : null;
    if (timebase === 'device-crystal' && site === 'finger' && n > 0) {
      const gapMask = sent ? sent.gap : null;
      const maxStep = TIME_GAP_STEPS / (fs > 0 ? fs : O2_ADC_HZ); // gap detector, on the host axis just built
      const rc = new Float64Array(n);
      let realCount = 0;
      let segAnchorSec = relSec.length ? relSec[0] : 0; // host t0 for segment 0
      for (let i = 0; i < n; i++) {
        if (i > 0 && relSec[i] - relSec[i - 1] > maxStep) {
          /* RE-ANCHOR, BUT NEVER BACKWARD (2026-08-14). Snapping to the host value assumed the host is
             ahead — at a genuine loss it is. It is not always, and the shortfall is systematic rather
             than noise: this file's ns axis is DRAWN at ~127.51 rows/s while the true row rate is
             125.000 + HR/60 ≈ 125.9, so host time under-counts by ~1.3 %. The crystal, counting real
             samples at the ADC rate, therefore gains ~64 ms over a 5 s segment — and every re-anchor
             dragged the axis back by whatever it had gained.
             Measured on one 5.9 h night: 1548 backward steps, median −4.73 ms, worst −336.62 ms,
             −20.4 s of backward time in total, on the DEFAULT path for every O2Ring finger recording.
             Invisible to every gate: `intervalsSpanningTimeGap` tests `relSec[i] − relSec[i−1] > maxStep`,
             strictly greater, so a NEGATIVE difference is never counted at any magnitude — and the
             fast-path `if (run === 0) return out;` then returns all-false through the branch documented
             as the clean case.
             The guard keeps the loss-preserving intent exactly: where the host really did jump ahead,
             `relSec[i]` still wins and the genuine gap survives. It only binds where the host is BEHIND,
             which is the case that was fabricating negative time. One ADC tick, not zero, so two
             consecutive samples never share an instant. */
          /* ADVANCE BY THE HOST'S GAP, DO NOT SNAP TO ITS ABSOLUTE VALUE. Both preserve the loss;
             only this one preserves its DURATION. Snapping (`max(relSec[i], …)`) silently shortened
             every genuine gap by however much the crystal had gained over the preceding segment —
             measured, two real losses on one night fell from 455→281 ms and 337→233 ms, i.e. below the
             314 ms detector and out of the gap count entirely. Trading fabricated backward time for
             undetected dropouts is not a fix.
             `relSec[i] − relSec[i−1]` is what the host actually observed elapsing across the loss, and
             adding it to the crystal's own position keeps the axis monotone (the difference exceeds
             `maxStep` by construction) while reproducing the gap exactly. */
          segAnchorSec = rc[i - 1] + (relSec[i] - relSec[i - 1]);
          realCount = 0;
        }
        rc[i] = segAnchorSec + realCount / O2_ADC_HZ;
        if (!gapMask || gapMask[i] === 0) realCount++; // a `156` marker row consumes no ADC time
      }
      relSec = rc;
      fs = O2_ADC_HZ;
      /* The host-axis division above is DISCARDED here, so the export must not claim it was applied. */
      rateAppliedToFs = false;
      fsRateReason = 'the device-crystal branch overwrote the rate with the ADC constant, so the host correction reached nothing';
      timebase = 'device-crystal';
    }
    /* THE RECORD IS NAMED so the seam sidecar can ride in through ONE body (`attachPpgSeams`) at the
       return below, which is how every road into this parser reaches the same validity. */
    const _rec = {
      ch: chArr,
      amb: Float32Array.from(amb),
      relSec,
      fs,
      timebase,
      /* WHICH RULE CHOSE THAT AXIS — 'caller' | 'embedded' | 'default', null for a Verity. 'default'
         is the ∅ disclosure: nobody said, so the host axis here is this build's floor and not a
         clock the capture host earned. */
      timebaseSource,
      /* THE LAYOUT PROVENANCE, present only when no header named the columns, so every header-carrying
         file keeps today's bytes. `layoutSource` is 'tail-vote' when the ballot decided and
         'tail-first' when no row in the walk's bound resolved and a single later row locked it.
         `layoutDissent` counts the ballot's rows that resolved a DIFFERENT signature, so a reader sees
         that the file disagreed with itself rather than inferring agreement from silence. */
      layoutSource: tailLock || undefined,
      layoutVoteRows: tailLock ? tailVoteRows : undefined,
      layoutDissent: tailLock ? tailDissent : undefined,
      /* THE RATE THE HOST CORRECTION IS ABOUT (residue row
         `2026-10-29-the-timing-block-publishes-every-fact-about-the-rate-except-the-rate`). `fs`
         above is what every consumer spends; these three say where it came from. `fsRaw` is the rate
         this parse read before the division, `fsRateApplied` whether the division reached `fs`, and
         `fsRateReason` the gate that stopped it. The shared timing block publishes all three, so a
         reader of the export no longer has to infer the rate from the correction's diagnostics. */
      fsRaw: fsBeforeCorrection,
      fsRateApplied: rateAppliedToFs,
      fsRateReason,
      // the ring's raw file only: how its reply-arrival axis was built, and what it lost
      rawAxis: rawAx ? (rawAx.ok ? { ok: true, reason: null, replies: rawAx.replies, losses: rawAx.losses, lostMs: rawAx.lostMs } : { ok: false, reason: rawAx.reason }) : undefined,
      n,
      /* PRESENT ONLY WHEN IT HAPPENED, so every clean stream keeps today's bytes and no clean fixture
         moves (the `anchorsDroppedPreResync` discipline ECGDex uses, and MotionDex's `_clockResyncs`).
         Each entry: { idx, deviceStepMs, phoneDeltaMs } — `phoneDeltaMs` null when the seam row's own
         stamp did not parse, so an unmeasured gap reads as unmeasured rather than as zero. A consumer
         that wants to refuse a duration spanning a seam has the seam; one that ignores the field gets
         an axis that no longer silently spans it, which is the half that cannot be opted out of. */
      clockResyncs: resyncs.length ? resyncs : undefined,
      // for `placeRecordedPpgSeams`
      clockPlaces: clockMarks.length ? _clockPlaces(clockMarks, t0Ms, (i) => relSec[i] * 1000) : undefined,
      /* THE OFFSET SEGMENTS, and they are published whether or not any rate could be measured —
         a reader who cannot see the segmentation cannot tell a corrected night from an uncorrected
         one. Present only when the stream produced more than one, so a clean single-segment night's
         export stays byte-identical (the `anchorsDroppedPreResync` discipline one field up).
         Each segment carries its own `ppm` ONLY where the segment can support one; otherwise `ppm`
         is null, `rate` is 'unknown', and `rateReason` says which test refused it and with what
         numbers. §7: a ppm never travels without its anchor count and span, and both are in the
         object beside it. */
      offsetSegments:
        offSegs.ok && offSegs.segments.length > 1
          ? offSegs.segments.map(function (s, i) {
              /* `lo`/`hi` are indices into the anchor series and are plumbing, not a finding — the
                 export carries what a reader needs, not what the implementation happens to hold. */
              /* 🔴 F1 (item 311) · TWO INSTRUMENTS, TWO NAMES, ONE OBJECT. `ppm` above is this file's
                 endpoint-pair difference, and `segAxes[i]` is `DexClock.hostAxis` over the SAME
                 anchors — a running median of width 21 per §🔒.7. The axis already governs `fs`, so
                 nothing here changes a correction; what changes is that a reader can tell the two
                 apart and compare them. `axisPpm` is `null` with a named reason wherever the shared
                 instrument answered none: a realm without `clock.js`, or a segment the axis refused
                 after the split. An absent spine and a refused segment are different facts. */
              var _ax = segAxes ? segAxes[i] : null;
              return {
                fromDevMs: s.fromDevMs,
                toDevMs: s.toDevMs,
                anchors: s.anchors,
                spanS: s.spanS,
                flatOffsetMs: s.flatOffsetMs,
                residualRmsMs: s.residualRmsMs,
                jitterMs: s.jitterMs,
                ppmEstimator: s.ppmEstimator,
                ppm: s.ppm,
                axisPpm: _ax && _ax.ok === true && isFinite(_ax.ppm) ? Math.round(_ax.ppm * 100) / 100 : null,
                axisPpmEstimator: _ax && _ax.ok === true ? _ax.ppmEstimator || null : null,
                axisAnchors: _ax && _ax.n != null ? _ax.n : null,
                axisPpmReason: !segAxes
                  ? 'no clock.js in this realm, so the shared instrument was not callable'
                  : _ax && _ax.ok === true
                    ? null
                    : (_ax && _ax.reason) || 'the per-segment axis refused',
                rate: s.rate,
                rateReason: s.rateReason,
                /* What the axis did with this segment (PG-1): the offset its samples carry relative
                   to the first segment, and the rows at its start whose time is absent, with why. */
                offsetAppliedMs: segPlan && startCorrApplied ? segPlan[i].baseMs : null,
                absentRows: segPlan ? segPlan[i].absentRows : null,
                absentReason: segPlan ? segPlan[i].absentReason : null
              };
            })
          : undefined,
      // PRESENT ONLY WHEN IT HAPPENED, as `clockResyncs`: one flag per sample whose time is absent.
      ...(stepAbsent ? { stepAbsent } : {}),
      t0Ms: t0Ms != null ? t0Ms : null,
      offsetMin: firstTs ? firstTs.offsetMin : null,
      /* NODE-EXPORT-DURATION-SEMANTICS §3 — the CLOCK position of the last sample, READ from the file,
         never derived. Null when no row carries a parseable stamp (Clock Contract §2.6: a value we do
         not have is null, never fabricated). Kept ALONGSIDE durSec, not instead of it: durSec answers
         "how much signal do I have", endEpochMs answers "where does this recording end on the clock" —
         two questions one scalar cannot both answer.

         The brief's §1 table lists PpgDex's durSec as "effectively wall span", on the reasoning that the
         grid is gap-filled. Measured on the capture corpus that is not quite true: `t0Ms + durSec` lands
         SHORT of the last stamp by up to 6.6 min on the gappiest O2Ring night (nGapSpanIntervals 6317),
         1.0 min on the next, and ~0 on contiguous nights — the gap-fill does not recover all lost time,
         so the shortfall scales with gap burden. Small next to ECGDex's measured +8…+326 min, but the
         same defect class, and the reason this field is read rather than computed. */
      endEpochMs: (function () {
        const lt = _ppgLastTs();
        return lt && lt.tMs != null ? lt.tMs : null;
      })(),
      durSec: (n - 1) / fs,
      /* ── F1 · WHAT THE PARSE LOST, ON THE ROAD THAT SUCCEEDED ───────────────────────────────────
         `rowsSeen` and `rowsShaped` rode the refusal alone. A reader could not tell a whole night
         from one that dropped a quarter of its rows, because the channel arrays are positional and a
         dropped row leaves no hole in them. Published per cause and per column; a column this layout
         does not carry reads `null`, never `0`, because a `0` would claim the column was checked. */
      rowsSeen,
      headerRepeats, // header lines after the first, with the same columns: they are not rows
      rowsShaped,
      rowsDropped: drop.short + drop.layout + drop.ch0 + drop.ch1 + drop.ch2 + drop.ambient,
      rowsDroppedBy: {
        short: drop.short,
        layout: drop.layout,
        ch0: drop.ch0,
        ch1: nCh >= 2 ? drop.ch1 : null,
        ch2: nCh === 3 ? drop.ch2 : null,
        ambient: ambCol >= 0 ? drop.ambient : null
      },
      /* The counter census is not a drop count: these rows kept their sample and nulled their own
         `relNs`. `counterAbsentRows` counts an absent cell or a layout with no counter column (F2
         and F3), `counterBadRows` a cell whose arithmetic failed. */
      counterAbsentRows: nsAbsentRows,
      counterBadRows: nsBadRows,
      /* Rows whose host stamp did not parse, of the rows that had to give one (D19). Null where the
         stamps were not collected: a file with a live counter needs none, so nobody counted. */
      hostStampAbsentRows: rawHostMs.length === n ? rawHostNoStamp : null,
      // API sweep F012 — rows placed on the device axis from their counted neighbours, not read.
      relSecFilledRows,
      // WHICH ESTIMATOR PRODUCED `fs`, and the host-span arm's own measurement where it ran.
      fsBasis,
      hostSpan,
      site,
      /* PROVENANCE, published so the frame-routed path can reach the same site verdict as this one.
         `deriveSiteFromLayout` cannot re-derive it from the samples — two real wavelengths are not
         replicated — so an adapter that drops this flag would silently get 'wrist' for a finger file. */
      dual,
      // 'device-default' until someone declares otherwise — see the block above.
      siteSource: 'device-default',
      // Per-sample missing mask (1 = rejected sentinel). Null for the wrist layout. Never filled.
      gap: sent ? sent.gap : null,
      /* §∅ ABSENCE-AS-VALUE — spans where the stream was PINNED at a rail and therefore measured
         nothing. Out of band beside the samples, never written into them: `parsePPG` rejects a row
         row-atomically on a non-finite value (`:429` and siblings), so a NaN would delete the ROW
         and turn an absence of VALUE into an absence of TIME, shifting every index after it. One
         entry per optical channel, in channel order; `null` when the stream carries no qualifying
         rail, which is the honest answer for a clean recording. */
      spans: chArr.map(function (c, ci) {
        /* §∅ P5 clause 2 — the sidecar is the FIRST witness where it could see, the recompute is
           the second everywhere. `_runs` is null unless a `_PPGRUNS.txt` companion was ingested, so
           the no-sidecar path is byte-identical to #2531's and needs no fixture to move. */
        const derived = pinnedSpans(c);
        if (!_runs || !_runs.comparable || _runs.minRun == null) return derived;
        const _fileMinRun = _runs.minRun;
        /* API sweep F018 — a file span names no rail, and `envelopeAbsent` keeps only `end: 'lo'`
           spans. The end is read off this channel's own samples over the span: the rail they hold,
           or the nearer extreme when neither rail qualified. */
        const fileSpans = (_runs.byChannel[_chanKey(ci)] || []).map(function (r) {
          let atLo = 0,
            atHi = 0,
            sum = 0,
            cnt = 0;
          for (let t = Math.max(0, r.first); t < Math.min(c.length, r.first + r.n); t++) {
            const v = c[t];
            if (!Number.isFinite(v)) continue;
            if (derived.loQualifies && v <= derived.railLo) atLo++;
            else if (derived.hiQualifies && v >= derived.railHi) atHi++;
            sum += v;
            cnt++;
          }
          let end = null;
          if (atLo || atHi) end = atLo >= atHi ? 'lo' : 'hi';
          else {
            const dlo = derived.lo,
              dhi = derived.hi;
            if (cnt && typeof dlo === 'number' && typeof dhi === 'number' && Number.isFinite(dlo) && Number.isFinite(dhi)) end = sum / cnt - dlo <= dhi - sum / cnt ? 'lo' : 'hi';
          }
          return { first: r.first, n: r.n, end, rule: 'sidecar' };
        });
        /* THE FILE WINS WHERE THE FILE COULD SEE. Its rows replace the recompute's for runs at or
           above its own `min_run`; below that threshold it never looked, so the recompute's shorter
           spans are KEPT rather than deleted. Dropping them would read a threshold-gated
           NON-observation as an observation of absence — §∅ at the precedence layer. */
        const kept = /** @type {any[]} */ (derived.spans || []).filter(function (sp) {
          return sp.n < _fileMinRun;
        });
        // API sweep F018 — the merged set keeps the recompute's rails and flags beside the spans.
        return Object.assign({}, derived, { spans: fileSpans.concat(kept) });
      }),
      /* §∅ P5 clause 2 — the cross-check VERDICT, published so a consumer sees which witness said
         what instead of inferring it from a span count. Three states plus `comparable:false`;
         `sidecarBlind` is NOT a disagreement and must never be folded into one — see
         `crossCheckPinned`. The in-JS side is re-derived at the FILE's own `min_run`/`merge`, never
         at `PIN_MIN_RUN`, so a parameter difference cannot masquerade as a finding. */
      pinnedCrossCheck: (function () {
        if (!_runs) return null;
        const perCh = [];
        for (let ci = 0; ci < chArr.length; ci++) {
          const at = _runs.comparable ? pinnedSpans(chArr[ci], { minRun: _runs.minRun, merge: _runs.mergeGapMax }) : { spans: [] };
          const ranges = (at.spans || []).map(function (sp) {
            return [sp.first, sp.first + sp.n - 1];
          });
          perCh.push(
            crossCheckPinned(
              {
                comparable: _runs.comparable,
                minRun: _runs.minRun,
                emitted: (_runs.byChannel[_chanKey(ci)] || []).length,
                rows: _runs.byChannel[_chanKey(ci)] || []
              },
              ranges
            )
          );
        }
        /* Sidecar channels the stream has no column for. Reported, never dropped: a label the two
           files disagree on is a finding about the pair, not a reason to ignore rows. */
        const known = {};
        for (let ci = 0; ci < chArr.length; ci++) known[_chanKey(ci)] = 1;
        const unmatched = Object.keys(_runs.byChannel).filter(function (k) {
          return !known[k];
        });
        return {
          params: _runs.params,
          fileMinRun: _runs.minRun,
          comparable: _runs.comparable,
          malformedRows: _runs.malformed,
          emitted: _runs.emitted,
          runsDetected: _runs.runsDetected,
          examined: _runs.examined,
          unmatchedChannels: unmatched,
          perChannel: perCh
        };
      })(),
      /* ∅ NO SENTINEL PASS IS NOT A PASS THAT REJECTED NOTHING. These read `sent ? … : 0`, so
         every WRIST record — where there is no O2Ring `156` marker class to judge and the scan never
         runs — published "0 rejected, 0 kept" as a tally. That is the common case, not a foreign
         one, and it made an unjudged record indistinguishable from a judged one that kept every row.
         `beatMarkerSec` just below already nulls for exactly this layout, and the export projection
         (`:7735`) now carries the null out rather than re-reading it as 0. */
      sentinelRejected: sent ? sent.rejected : null,
      sentinelKept: sent ? sent.kept : null,
      /* The firmware's own beat fiducials, as TIMES on the published axis. Positions, not a count —
         the same rows `sentinelRejected` tallies. Seconds rather than row indices deliberately: the
         crystal path rebuilds `relSec` underneath, so an index would not survive the rebuild, and a
         consumer wants an instant anyway. Null for the wrist layout (no O2Ring, no markers). */
      // a marker on a row whose time is absent has no time to publish (PG-1)
      beatMarkerSec:
        sent && sent.beats.length
          ? Float64Array.from(
              sent.beats.filter((i) => !(stepAbsent && stepAbsent[i])),
              (i) => relSec[i]
            )
          : null,
      /* What the host discipline actually did, so a consumer can SEE it rather than infer it.
         `maxStepMs` is the one to read: a large value is a real clock STEP smeared across one anchor
         gap, not a rate — the 2026-07-26 corpus carries a 1.90 s O2Ring step and a 3.22 s H10 one. */
      /* THE O2RING AXIS IS DRAWN BY CONSTRUCTION, WHATEVER `quantizedShare` SAYS (DA-V §2.7 F17).
         `axisDrawn` infers synthesis from ONE signature — ≥99 % of inter-sample deltas identical —
         which is what a `sample_index × assumed_rate` grid looks like. On 2026-07-27 capture-host
         gained a rate-SLEW estimator (`capture.py` `_O2PPG_EST_SLEW`): `step_s` now moves as the
         measured rate drifts, so the accumulated column stopped being a singleton delta set and
         `quantizedShare` collapsed from ~1.0 to **0.00083** on a real night. The axis became MORE
         synthetic and the detector went blind, so every O2Ring night since has certified itself
         `timingSource:'device+host'` — the TOP provenance tier, the one that says a real second clock
         disciplined this recording.

         There is no second clock. `capture.py`'s `_O2PpgGrid` accumulates `self.ns += step_ns` from a
         step it ESTIMATES against host arrival times (`arr`); the ring contributes sample ORDER and
         nothing else. That is `CLAUDE.md` §7's "a device whose axis was DRAWN is not a clock", and it
         is true of the O2Ring layout unconditionally — so key on the LAYOUT, which is observable in
         the file, rather than on a statistical fingerprint the writer can erase.

         `site === 'finger'` is exactly the O2Ring layout here (`deriveSiteFromLayout`: one channel, or
         several carrying byte-identical samples). Kept as an OR with `axisDrawn` so a genuinely
         quantized axis from any other source is still caught. Both branches covered — the `ok:false`
         branch matters more, not less: with no host anchors an O2Ring has NO timing at all, and it
         used to report `'device'`. */
      /* …AND THE HOST COLUMN MUST BE A SECOND CLOCK BEFORE WE CLAIM ONE (DA-V §2.4 F13).
         `DexClock.hostAxis` already answers this — it publishes `independent` (residual spread beyond
         one stamp quantum), `spreadMs` and an `inertReason` naming the verdict — and all three were
         DROPPED here, so `timingSource` was decided by `axisSynthetic` alone. On a phone-captured
         Verity night DexClock returned `independent:false` with *"host ≡ device — residual spread
         0.94 ms ≤ 2 ms (one stamp quantum); this host column is not an independent clock"*, and the
         export said `device+host` — both clocks contributed. That is `CLAUDE.md` §7's explicit
         instruction ("read `independent`, never a ~0 ppm") discarded one line after it was computed.

         The split is bimodal and real, not a tuned threshold: box captures measure 621–5930 ms of
         residual spread (BLE delivery jitter), phone captures 0.94 ms — one stamp quantum, because the
         phone's host column IS the device time rounded. So only phone-captured nights change.

         The lattice, stated once:
           synthetic + anchors  → 'host'         all timing came from the host clock
           synthetic + none     → 'none'         no timing information exists at all
           real axis + independent host → 'device+host'   genuinely two clocks
           real axis + inert host       → 'device'        the host column added NOTHING
         Note `independent` is about the two COLUMNS, not about whether the host clock is any good —
         which is why a DRAWN axis with an inert host column is still `'host'`: the device contributed
         nothing, so whatever the host column is, it is all the timing there is. */
      hostAxis: hostAx.ok
        ? {
            ok: true,
            anchors: hostAx.n,
            totalMs: hostAx.totalMs,
            /* ⚠️ A RATE MEASURED AGAINST A DRAWN COLUMN IS PUBLISHED AS `null`, NEVER AS A NUMBER.
               Decision 2026-11-03 (Osprey, CLAUDE.md §7): row
               2026-10-29-per-segment-model-leaves-fifty-of-sixty-five-ring-nights-impossible measured
               that 50 of 65 folded ring nights keep a segment rate outside the ±50 ppm crystal bound,
               worst 30 681 ppm, and left the remedy open between publishing `null` and publishing the
               number labelled. §∅ settles it rather than taste: the input a RATE needs is a second
               clock, a drawn column is not one, so the output reports the absence with a named reason.
               ECGDex is the precedent in this repo — `stability` is null on a drawn axis because a
               σ_y(τ) curve over an assumed rate describes the writer's arithmetic and not a crystal,
               and a `ppm` over the same column is the same quantity one derivative down.
               ⚠️ NULLED WHENEVER `drawn` IS NOT `false`, because an UNMEASURED verdict must not
               collapse into "it is a clock" — the same absence the `axisDrawnReason` block above keeps
               distinguishable. ⚠️ THE ARITHMETIC IS NOT DESTROYED: both figures stay under
               `drawnColumn`, a name no consumer can mistake for a rate, so the census and
               `tools/ring-rate-cause.mjs` still read what the old single axis said.
               ⚠️ THE `fs` CORRECTION ABOVE IS UNCHANGED, deliberately. The Clock Contract allows a
               drawn column to be placed on the host timeline and forbids SPENDING it as a second
               clock; refusing the division would leave every sample on the assumed rate, which
               `RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md` rates worse on 18 of 22 QC-PASS nights.
               This stops the QUOTE, not the correction. */
            ppm: axisSynthetic === false && !axisApart ? hostAx.ppm : null,
            /* On a real column this is present in two cases: the clocks move apart and there is no rate,
               or a pause explains the jump and the rate beside it stands. */
            ppmReason:
              axisSynthetic === false
                ? axisApart
                  ? _ppgApartReason(axisStepMs)
                  : axisPause
                    ? _ppgPauseReason(axisJump)
                    : undefined
                : axisSynthetic == null
                  ? 'whether the device column is a clock is UNMEASURED, so no rate is published against it'
                  : 'drawn-column — the device column is host-synthesised, so a rate against it describes a counter with no oscillator',
            /* Present only on a drawn or unmeasured column, so a real-axis export stays byte-identical
               (the `anchorsDroppedPreResync` discipline below). These are DIAGNOSTICS and the only
               place the old single-axis figures survive; a consumer that applies one as a rate has
               undone the decision above. */
            drawnColumn: axisSynthetic === false ? undefined : { ppm: hostAx.ppm, spanPpm: hostAx.spanPpm === undefined ? null : hostAx.spanPpm },
            /* §7's two companions for the `ppm` above, forwarded from the spine. THIS BLOCK RENAMES, so a
               field the spine adds and this list omits is dropped — the trap that already ate `stability`
               here once, and the reason 173 committed exports of this node quote a rate with an anchor
               count and no span anywhere in the block. `spanPpm` is the same divergence ratio before the
               width-21 running median; read `ppm` WITH it, and apply neither as a rate. */
            /* WHICH ARM MEASURED THE `ppm` ABOVE (row
               `2026-11-16-the-host-axis-estimator-name-reaches-no-consumer`). The spine names the arm
               on all three of its returns, and this hand-written intermediate dropped it, so
               `dex-export.js timingBlock` read `undefined` and published a null over every PpgDex
               export. The two arms do not carry the same bias, so the name belongs to the rate.
               ⚠ NULLED WITH THE RATE, never beside a null one: a drawn column quotes no `ppm`, so
               there is no measurement here to attribute to an arm. The export block at the bottom of
               this file is a SEPARATE list and keeps its declared key set — this field travels to the
               shared timing block, which is the consumer the row names. */
            ppmEstimator: axisSynthetic === false && !axisApart ? hostAx.ppmEstimator || null : null,
            spanMs: hostAx.spanMs,
            spanPpm: axisSynthetic === false && !axisApart && !_ppgEndStep(hostAx) ? hostAx.spanPpm : null,
            spanPpmReason: axisSynthetic === false && !axisApart && _ppgEndStep(hostAx) ? PPG_END_STEP_REASON : undefined,
            /* THE SEGMENT MODEL'S FLATNESS, forwarded so the export's `rate` can apply this node's own
               last floor; `axisFlat` above carries the reduction and the row. `segments` is the count
               the verdict was reduced over, which is how a reader tells an IMPLIED single segment from
               a seamed recording — `offsetSegments` is absent for the first and that absence used to
               be the only signal. */
            flat: axisFlat,
            flatResidualMs: flatDecider ? flatDecider.residualRmsMs : null,
            flatJitterMs: flatDecider && flatDecider.jitterMs != null ? flatDecider.jitterMs : null,
            segments: flatSegs.length || null,
            /* ⚠️ `rateApplied` IS NOT `rate`, and that asymmetry is deliberate (owner, board #2180).
               `rate`, published beside this field in the export, says whether the SPAN supports a rate.
               This field says whether the correction REACHED the published `fs`, which only this layer
               knows, and there are two ways it does not: the `device-crystal` branch overwrites `fs`
               with the ADC constant afterwards, and the 0.01 Hz quantisation of `fs` — 80 ppm at the
               ring's 125 Hz — rounds any smaller correction back out. Either way the recording carries
               a measured `ppm` that reached nothing, and that is what this flag is for. The division is NOT
               span-gated, because refusing it leaves `fs` on the DEVICE rate, which
               `RING-TIMEBASE-ECG-TEST-2026-10-29-BRIEF.md` rates worse than the host axis on 18 of 22
               QC-PASS nights. So the pair annotates and never refuses. Measured in
               `PPGDEX-SUBFLOOR-RATE-TEST-2026-10-29-BRIEF.md`: gating the division moves `fs` on 134
               of 288 sub-floor fragments, and the H10 ECG separates the two arms by 0.013 bpm over the
               26 bins it can score — it cannot referee them, so nothing about `fs` moved. */
            rateApplied: rateAppliedToFs,
            maxStepMs: hostAx.maxStepMs,
            drawn: axisSynthetic,
            quantizedShare,
            /* The fleet spelling of `drawn`, ALONGSIDE it rather than instead of it: `drawn` is this
               node's own long-standing key and `axisQuantizedShare`/`axisDrawn` project off it, while
               `deviceDrawn` is the name every migrated consumer refuses on. `drawnShare` carries the
               SPINE's share so it means on this node exactly what it means on ECGDex, and the reason
               above says which of the two rules fired — so a reader who sees `deviceDrawn:true` beside
               a 0.01 % share is told why, instead of reading a contradiction. */
            deviceDrawn: axisSynthetic,
            drawnShare: hostAx.drawnShare != null ? hostAx.drawnShare : null,
            drawnReason: axisDrawnReason,
            /* Present ONLY when a seam dropped anchors, so a clean stream's export stays byte-identical
               (ECGDex's discipline, and deliberately ECGDex's key NAME — a consumer should not have to
               learn two spellings of one fact). */
            anchorsDroppedPreResync: preResyncAnchorsDropped > 0 ? preResyncAnchorsDropped : undefined,
            /* HA-1 (row `2026-12-04-the-new-hostaxis-anchor-counts-reach-no-node-surface`): the anchors this axis lost. This node drops an anchor with an absent
               stamp BEFORE the spine sees it, so the spine's own `nAnchorsAbsent` reads 0 by construction;
               the absent count is this node's. Repeats and contradictions are the spine's. Present only
               when non-zero, the `anchorsDroppedPreResync` discipline, so a clean export keeps its bytes. */
            nAnchorsAbsent: axisAnchorsAbsent > 0 ? axisAnchorsAbsent : undefined,
            nDeviceRepeats: hostAx.nDeviceRepeats > 0 ? hostAx.nDeviceRepeats : undefined,
            nDeviceContradictions: hostAx.nDeviceContradictions > 0 ? hostAx.nDeviceContradictions : undefined,
            /* ⚠️ APPLIED IS OWNED BY THE DSP THAT APPLIES THE AXIS, and this one does — see the
               `relSec[i] = (devMs + hostAx.correctionAt(devMs))` line above. Emitting it is not
               cosmetic: `pat-drift-attribution.mjs effectivePpm` reads
               `hostAxis.applied === true ? 0 : hostAxis.ppm`, so a MISSING key silently took the
               ppm branch and credited this node's drift as an outstanding error the axis had
               already absorbed — a double-count. ECGDex has always written it; PpgDex never did,
               so the reader was correct by accident on one node and wrong on the other.
               ⚠️ LIVE IN THE SHIPPED BUNDLE SINCE 2026-10-29, and this comment said the opposite
               until 2026-11-01. `PpgDex.html` now inlines `clock.js` for `DexClock.hostAxis`
               (CLAUDE.md §✅ lists ppgdex among the bundles that carry it; `PpgDex.src.html` loads
               it), so `hostAx.ok` resolves in the browser too and this block builds there. It was
               written when the spine reached this node only through the analysis tools in Node,
               which is where the defect was found — so read a claim of inertness here as dated,
               never as a reason to leave the block unverified.
               ⚠️ The `fs` correction two lines up IS erased by the 2 dp rounding at `:557` (181.8 ppm
               per step at 55 Hz), and that is NOT a reason to call this key false: the beat times the
               PAT tools measure ride `relSec`, not `idx / fs`. Measured 2026-09-05 through
               `pat-matchrate-strict.mjs`'s interpolating `timeAt`, over the three largest Verity
               nights — 72514 of 72514 consensus feet resolve through `relSec`, 0 fall back.
               ⚠️ `pat-feasibility-worker.js` is a DIFFERENT consumer and still reads `rel[idx] ??
               idx / fs`, a raw subscript no fractional index can hit (PAT-FORENSICS-AXIS-LEG-
               ASYMMETRY, 0/8948 feet — live, and about that file, not this path). This key does not
               fix it and must not be read as saying it is fixed. */
            applied: true,
            // Forwarded so a consumer can SEE the verdict instead of inferring it from a ~0 ppm.
            independent: hostAx.independent === undefined ? null : hostAx.independent,
            spreadMs: hostAx.spreadMs === undefined ? null : hostAx.spreadMs,
            inertReason: hostAx.inertReason || null,
            /* FORWARDED, because this block is a RESHAPE and anything not named here is dropped. That
               is not hypothetical: `stability` was computed in `clock.js` and vanished exactly here on
               the first real-data run — the same shape as the `buildV2` defect, one layer down. A node
               summary that renames fields must forward the ones it does not rename.
               Null on a DRAWN axis even when `clock.js` produced a curve: the ns column is then
               synthesised from the host, so its "divergence" is the writer's own arithmetic and a
               stability figure over it would describe capture-host code, not a clock. */
            /* `!== false`, not truthiness: an UNKNOWN drawn verdict must suppress this too. A
               stability curve over a column that may be the writer's own arithmetic describes
               capture-host code, and "we never measured whether it is a clock" is not a licence to
               publish one. */
            stability: axisSynthetic !== false || axisApart ? null : hostAx.stability || null,
            /* THE TOP TIER IS A CLAIM, SO AN UNKNOWN MAY NOT REACH IT. `axisSynthetic` is now
               tri-state and `null` is falsy, so the old ternary routed an unmeasured column straight
               to `'device+host'` — the tier that says a real second clock disciplined this recording.
               `'host'` is the floor instead: the host carried the timing and the device contributed
               sample ORDER, which under-claims rather than fabricating. The actual absence rides on
               `drawn`/`deviceDrawn` + `drawnReason`, so no consumer has to read a null tier. */
            timingSource: axisSynthetic !== false ? 'host' : hostAx.independent === false ? 'device' : 'device+host',
            /* WHICH ARITHMETIC PLACED THE SAMPLES, and the constant it took off. `startCorrectionMs`
               is the correction the axis answered at the row that supplied `t0Ms`, which the samples
               no longer carry; it is the measured size of the old disagreement on THIS recording.
               Null with a reason beside it where no baseline could be taken, and a reader must not
               read a null as a 0 (§∅). The field says the series agrees with `t0Ms`; it does not
               claim a smaller absolute host error, because the anchor row carries its own jitter. */
            startCorrectionMs: startCorrectionMs,
            startCorrectionReason: startCorrectionReason
          }
        : {
            ok: false,
            reason: rawAx && rawAx.ok ? 'the raw ring file carries no device counter; its axis is the reply arrivals on the host clock' : hostAx.reason || 'no host anchors',
            drawn: axisSynthetic,
            deviceDrawn: axisSynthetic,
            quantizedShare,
            drawnReason: axisDrawnReason,
            /* Same rule, and here the floor really is `'none'`: no host anchors resolved AND the
               device concentration was never measured, so there is no timing to spend. `pat-gate.js`
               refuses on exactly this value. */
            timingSource: rawAx && rawAx.ok ? 'host' : axisSynthetic !== false ? 'none' : 'device',
            nAnchorsAbsent: axisAnchorsAbsent > 0 ? axisAnchorsAbsent : undefined,
            nDeviceRepeats: hostAx.nDeviceRepeats > 0 ? hostAx.nDeviceRepeats : undefined,
            nDeviceContradictions: hostAx.nDeviceContradictions > 0 ? hostAx.nDeviceContradictions : undefined
          }
    };
    /* `opts.seamsText` is the `…_PPGSEAMS.txt` companion's bytes when the caller paired one. LAST and
       OPTIONAL per §🧪: a call without it leaves `_rec` byte-identical, so no existing fixture moves. */
    /* ∅ `pinnedCrossCheck` is null on both roads, and a reader cannot tell "no sidecar was paired"
       from "the paired sidecar was empty or unreadable". This key names the second, and it exists on no other
       road, so no record that carries a sidecar or none moves. */
    if (_runsEmptyReason)
      /** @type {any} */ (_rec).pinnedSidecarReason =
        _runsEmptyReason === 'sidecar-unreadable'
          ? 'pinned-runs sidecar present, and it could not be read (sidecar-unreadable) — no rule line, no column header, no final line and no data row: validity ABSENT, never zero runs'
          : _runsEmptyReason === 'runs-rows-unplaced'
            ? 'pinned-runs sidecar present, and none of its rows could be read (runs-rows-unplaced) — each data row is malformed, and a bad row is a run that nobody can read: validity ABSENT, never zero runs'
            : 'pinned-runs sidecar present and empty (' +
              _runsEmptyReason +
              ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero runs';
    return attachPpgSeams(_rec, { seamsText: opts && opts.seamsText });
  }

  /* THE LAYOUT→SITE RULE, SINGLE-SOURCED (ENGINE-VERIFICATION-FINDINGS §1.4).
     `parsePPG` (text ingest) and `compute`'s SignalFrame branch (adapter ingest) must agree, because
     `site` is spent as an evidence-tier decision: it selects the morphology tier and gates three
     Integrator fusion paths. It lived only inside `parsePPG`, so a frame-routed recording arrived at
     `ppgBuildNodeExport` with no `site` and took the `|| 'wrist'` default. Nothing caught it — the
     only adapter that could produce a ppg frame was `polar-sense-ppg`, whose recordings really are
     3-LED, so the default agreed with the truth for the wrong reason. Adding `o2ring-ppg.js` made a
     FINGER layout reachable through that branch, where the same default would have stamped a
     wrist-validated tier onto a fingertip pleth.

     One channel, or several carrying byte-identical samples, is the O2Ring (its 3-column files
     replicate one reading — measured 100 % identical across 526 O2Ring files vs 0 % across 261
     Verity files, perfect separation). Decided on the DATA, never the header, so a vendor renaming
     its columns changes nothing. Exact scan, stops at the first mismatch. */
  function deriveSiteFromLayout(chArr, n, dual) {
    const nCh = chArr ? chArr.length : 0;
    /* NO LAYOUT, NO SITE (§∅, row `2026-11-29-an-unread-optical-layout-exports-as-a-real-wrist`).
       This read 'wrist' until 2026-11-29, so a summary-only input and a real 3-LED Verity produced the
       same limb from two different facts, and `siteSource` could not carry the distinction it exists
       for. The caller's own display block already called that state `siteState: 'failed'`, so the page
       and the export disagreed over one record. Every consumer of this value tests `=== 'finger'` or
       guards the null, so a null keeps each of them on the branch 'wrist' takes today. */
    if (!nCh) return null;
    /* The raw dual-wavelength layout is an O2Ring FINGER file by provenance: only the ring's cmd 0x05
       writes `channel 0;channel 1;motion`, so the site is a fact about the format, exactly as it is
       for the 1-column case below. It must NOT be left to the replication scan — two genuinely
       different wavelengths are not byte-identical, so the scan would return 'wrist' and then the
       sentinel pass would be skipped and a wrist-validated tier stamped onto a fingertip pleth, which
       is the failure the comment above this function exists to prevent. */
    if (dual) return 'finger';
    /* ∅ NO SAMPLE COUNT, NO REPLICATION VERDICT (row
       `2026-12-01-ppgdex-site-label-defaults-to-finger-when-the-sample-count-is-absent`). The scan
       below read `Math.min(n || 0, …)`, so an ABSENT sample count ran the comparison zero times,
       left `replicated` true, and returned 'finger' for any multi-channel record — stamping the
       finger morphology tier on a 3-LED WRIST pleth, which is the mis-tier the block above says this
       function exists to prevent. The scan decides on the DATA, and with no count there is no data to
       decide on: that is an absence, so the site is null, exactly as it is for an unread layout at
       `:2577`. A measured 0 samples is also no evidence of replication and takes the same refusal.
       The single-channel and dual-wavelength arms are facts about the FORMAT, not scan results, so
       neither is affected. */
    if (nCh > 1 && !(typeof n === 'number' && isFinite(n) && n > 0)) return null;
    let replicated = nCh > 1;
    for (let c = 1; replicated && c < nCh; c++) {
      const a = chArr[0],
        b = chArr[c];
      const len = Math.min(n, a ? a.length : 0, b ? b.length : 0);
      for (let i = 0; i < len; i++) {
        if (a[i] !== b[i]) {
          replicated = false;
          break;
        }
      }
    }
    return nCh === 1 || replicated ? 'finger' : 'wrist';
  }

  /* ONE ANSWER to "where was this signal taken from", for every surface that publishes it. The three
     export builders each carried `r.site || 'wrist'` and `r.siteSource || 'device-default'`, which is
     the sibling-divergence class this file names at its third builder: a site nobody established read
     as a measured wrist, and a morphology tier justified by wrist literature rode on it.
     The reason rides beside the null, because a consumer cannot tell a site nobody established from
     one this builder forgot. `deviceReason` carries the same shape, two fields along. */
  function ppgSiteFields(r) {
    const site = (r && r.site) || null;
    return {
      site: site,
      siteSource: site ? r.siteSource || 'device-default' : null,
      siteReason: site ? null : 'the parser read no optical layout, so it derived no site'
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  CHANNEL RANKING — best-SNR optical path (REFERENCE-channel selection)
  //  pulsatility = power in 0.7–3 Hz band ÷ power in 4–8 Hz band (after BP).
  //  Under §1 all three channels are now DETECTED on (3-LED consensus), so this is only a
  //  RANKING to pick the reference waveform for the scope/morphology/SQI — never a discard.
  //
  //  WHOLE-NIGHT SCORING (PPGDEX-ALGORITHM-DEEP-DIVE §4 #6, 2026-10-19). Score EVERY 20 s
  //  window across the record and rank on the 25th percentile. A channel then wins by
  //  holding up through the night, not by being clean at its midpoint.
  //
  //  What it replaces: ONE ~90 s window taken from the middle of the record. On a 7.7 h
  //  night that is 1 part in 300, so a single stretch of motion inside that window chose
  //  the reference waveform for every surfaced morphology value, the scope trace and the
  //  SQI. PPGDEX-BEAT-DETECTION-PERF §2 made that trade for speed and wrote the premise
  //  down: "a representative 60–120 s window ranks the 3 LEDs identically to the whole
  //  night", with a Done-when clause that verified it on ONE reference night.
  //  MEASURED 2026-10-19 over 27 real Verity nights (2.4–7.7 h, ~176 Hz): the mid-window pick
  //  differs from the whole-night p25 pick on 8 of them, so the premise is false as written.
  //  The magnitude is small on this corpus — the mid-window pick's own whole-night p25 sits a
  //  median 1.0 % and at most 2.5 % below the best channel's, because the three LEDs are
  //  near-identical (§1.2; channel spread median 3.5 %, max 12.2 %). What changes is that the
  //  bound now exists by construction: nothing bounded how wrong one 90 s window could be.
  //  Cost of reading the whole night: 0.60 s for three channels and both bands on a 7.7 h
  //  night, 3.6 % of what parsing the same file costs. The shortcut bought under a second.
  //  p25 and not the mean or the median: a bad hour has to cost a channel the pick, and
  //  the median forgives any defect that holds for less than half the night.
  //  Each window is filtered on its own, so each carries its own edge transient inside the
  //  odd-reflected pad. Filtering the record once per band and taking a windowed std would
  //  avoid that, at the cost of two whole-record copies in memory for the same sample count.
  //  Every channel and every window take the identical treatment, so the ranking stays fair.
  // ════════════════════════════════════════════════════════════════════════
  const CH_SCORE_WIN_SEC = 20; // one scoring window — ≥ 20 pulse cycles at 60 bpm
  function snrOfSlice(slice, fs) {
    const pulse = bandpass(slice, fs, 0.7, 3.0);
    const noise = bandpass(slice, fs, 4.0, 8.0);
    const ps = std(pulse),
      ns = std(noise);
    /* §∅ — A FLAT NOISE BAND HAS NO SNR. `std(noise) || 1e-6` floored the denominator of an undefined
       ratio. A dark, disconnected or unpopulated LED is a real corpus case and carries 0 in BOTH
       bands, so the floor published `snr: 0` — a MEASURED absence of pulse — on the very number
       `channelSNR` → `pickChannel` RANKS channels by. (The other arm, a nonzero `ps` over a zero
       `ns`, is not reachable through this filter: the 4–8 Hz bandpass of a pure 1 Hz sine leaks a
       real stopband residue, measured ratio 208, so `ns` is never exactly 0 while `ps` is not.)
       An undefined ratio answers null, which every consumer above already reads: the window loop
       skips a non-finite snr, the one-window arm maps it to null, and `pickChannel` tests finiteness
       before the pick. `amp` stays measured — a flat channel really does have that amplitude. */
    return { snr: ns > 0 ? ps / ns : null, amp: ps };
  }
  function channelSNR(sig, fs) {
    const win = Math.round(fs * CH_SCORE_WIN_SEC);
    // Shorter than two windows: score the record as ONE window, and say so in nWindows
    // rather than reporting a percentile over a sample of one.
    if (!(win > 1) || sig.length < win * 2) {
      const one = snrOfSlice(sig, fs);
      return {
        snr: Number.isFinite(one.snr) ? one.snr : null,
        amp: Number.isFinite(one.amp) ? one.amp : null,
        nWindows: 1,
        winSec: r1(sig.length / fs)
      };
    }
    const snrs = [],
      amps = [];
    for (let s = 0; s + win <= sig.length; s += win) {
      // subarray on a typed array, slice on the plain Array a caller or a test may hand in
      const slice = sig.subarray ? sig.subarray(s, s + win) : sig.slice(s, s + win);
      let finite = true;
      for (let i = 0; i < slice.length; i++)
        if (!Number.isFinite(slice[i])) {
          finite = false;
          break;
        }
      if (!finite) continue; // a window holding an absent sample is not scored low, it is not scored
      const w = snrOfSlice(slice, fs);
      if (!Number.isFinite(w.snr)) continue;
      snrs.push(w.snr);
      amps.push(w.amp);
    }
    // §∅ — no window survived, so this channel carries NO score. Never 0: a 0 here would
    // rank an unscorable channel above nothing and below everything, which is a measurement.
    if (!snrs.length) return { snr: null, amp: null, nWindows: 0, winSec: CH_SCORE_WIN_SEC };
    return { snr: quantile(snrs, 0.25), amp: quantile(amps, 0.25), nWindows: snrs.length, winSec: CH_SCORE_WIN_SEC };
  }
  // ── DEGENERATE-CHANNEL GUARD (PPGDEX-MULTICHANNEL-FUSION §4, ENGINE-VERIFICATION §1.3) ──
  //  Two analog LED channels CANNOT produce bit-identical streams over a recording — even the
  //  same LED sampled twice differs by ADC noise — so an identical pair is ONE sensor reported
  //  twice. Returns the indices of the DISTINCT channels; the caller treats that count as the
  //  real sensor count, so a replicated channel can never manufacture optical agreement.
  //
  //  Why "distinct count" and not "3 bit-identical": the capture host replicates the O2Ring's
  //  single ~125.7 Hz finger pleth across ppg0/1/2 so it routes through the Polar PSL layout
  //  with no new parser branch (capture.py). That is (v,v,v) → 1 distinct. But a pre-2026-07-18
  //  capture also carried an extra `timestamp [ms]` column, shifting every index by one, so the
  //  SAME ring reads as (ms-ramp, v, v) → 2 distinct. A 3-of-3 test would miss that second shape
  //  and pass it as a legitimate 2-LED sensor — fabricating exactly the quality claim this guard
  //  exists to prevent. Counting distinct channels fires on both, and on shapes nobody has met yet.
  //    → array of indices into ch[], length 1..n, holding the FIRST occurrence of each distinct
  //      stream (so a caller's reference index maps onto a channel that really exists).
  function sameChannel(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function distinctChannelIdx(chans) {
    const keep = [];
    for (let c = 0; c < chans.length; c++) {
      if (!keep.some((k) => sameChannel(chans[c], chans[k]))) keep.push(c);
    }
    return keep;
  }

  function pickChannel(rec) {
    let best = 0,
      bestScore = -Infinity,
      scores = [];
    for (let c = 0; c < rec.ch.length; c++) {
      const s = channelSNR(rec.ch[c], rec.fs);
      scores.push(s);
      // An unscored channel must never win the pick, and the test cannot be an ordering:
      // `null > -Infinity` reads TRUE in JS, because null coerces to 0. So read finiteness.
      if (s.snr != null && Number.isFinite(s.snr) && s.snr > bestScore) {
        bestScore = s.snr;
        best = c;
      }
    }
    /* `scored` is the absence channel: `idx` must stay a real position so the detector has a
       waveform, but a record where every channel returned `snr: null` never chose a reference. */
    return { idx: best, scores, scored: bestScore !== -Infinity };
  }

  // ── HARMONIC-OUTLIER REFERENCE GUARD (PPGDEX-OPTICAL-DETECTOR-AND-SIGMA-REDERIVE §1 residual) ──
  // pickChannel ranks by pulse-band SNR, which is BLIND to harmonic counting — a channel counting the
  // dicrotic notch at 2× the true rate keeps full pulse-band energy (a doubled 48 bpm = 1.6 Hz is still
  // in-band) and can WIN the pick, making a corrupted LED the reference the PPI spine measures. The
  // adaptive refractory (§1) de-doubles detection at the source, so on the real trio corpus every
  // channel already reads the true cadence and this guard NEVER fires (verified inert on all 17 nights,
  // including the four all-LED-double ones — where it correctly does nothing, there being no clean
  // majority to fall back to). It is a belt-and-suspenders guard for a LONE channel that still doubles
  // where a clean majority does not: it moves the reference ONTO the coherent majority, never off it, so
  // it cannot regress a night whose channels agree. Given `rates` (per-channel detected bpm, null =
  // undetectable) and `snr` (per-channel pulse-band SNR, for the re-pick), it returns the reference idx.
  function harmonicOutlierRefIdx(refIdx, rates, snr) {
    const refRate = rates[refIdx];
    if (refRate == null || !isFinite(refRate) || refRate <= 0) return refIdx;
    const others = [];
    for (let i = 0; i < rates.length; i++) if (i !== refIdx && rates[i] != null && isFinite(rates[i]) && rates[i] > 0) others.push(rates[i]);
    if (others.length < 2) return refIdx; // need a majority of OTHER channels to trust a re-pick
    const medOther = median(others);
    if (!(medOther > 0)) return refIdx;
    const spread = (Math.max.apply(null, others) - Math.min.apply(null, others)) / medOther;
    // the OTHER channels must COHERE (a real shared cadence) AND the reference must sit at a near-integer
    // multiple (≥1.5×) of them — the harmonic-counting signature. Anything else: leave the SNR pick.
    if (!(spread < 0.15 && refRate / medOther >= 1.5)) return refIdx;
    // re-pick the best-SNR channel whose rate MATCHES the clean majority (within 15%).
    let pick = -1,
      bestSnr = -Infinity;
    for (let i = 0; i < rates.length; i++) {
      if (rates[i] == null || Math.abs(rates[i] / medOther - 1) >= 0.15) continue;
      const s = snr && snr[i] != null ? snr[i] : 0;
      if (s > bestSnr) {
        bestSnr = s;
        pick = i;
      }
    }
    return pick >= 0 ? pick : refIdx;
  }

  // ── VOTER-HELD REFERENCE (Tern batch 132 F1) ──────────────────────────────────────────────────
  // `pickChannel` ranks by pulse-band SNR, and the vote judges a column on the CADENCE its own
  // detector placed. The two rules disagreed, and a stuck column won the pick: a constant column
  // bandpasses to its own filter transient, which carries pulse-band energy and little 4-8 Hz
  // noise, so it scored `snr 2.26` and became the reference. `_consVoterOk` then refused the same
  // column, so the scope drew it at full scale beside an empty beat spine.
  // ∅ A COLUMN THAT CERTIFIES NOTHING IS NO REFERENCE. This guard holds the pick to the voter
  // test. The reference moves onto the highest-SNR column whose own detector placed a plausible
  // cadence, and a record where no column placed one says so, because the rank then rests on
  // nothing. The guard is INERT where the two rules already agree: a record whose picked column
  // votes keeps that column and publishes no reason.
  function voterRefIdx(refIdx, perChannel, fs, snr) {
    const okAt = (i) => !!(perChannel && perChannel[i]) && _consVoterOk(perChannel[i].peaks, fs);
    if (okAt(refIdx)) return { idx: refIdx, reason: null };
    let pick = -1,
      bestSnr = -Infinity;
    for (let i = 0; i < perChannel.length; i++) {
      if (!okAt(i)) continue;
      const s = snr && Number.isFinite(snr[i]) ? snr[i] : -Infinity;
      if (pick < 0 || s > bestSnr) {
        bestSnr = s;
        pick = i;
      }
    }
    if (pick < 0)
      return {
        idx: refIdx,
        reason: 'no channel placed a plausible cadence, so the rank names a position rather than a measured reference'
      };
    return {
      idx: pick,
      reason: 'the best-SNR channel placed no plausible cadence, so the reference moved onto the highest-SNR channel that did'
    };
  }

  /* ── POLARITY BY UPSTROKE DURATION (PPG-FOOT-PLACEMENT §0, 2026-08-13) ────────────────────────
     `orient` below decides polarity from the SKEWNESS OF THE FIRST DERIVATIVE. The reasoning is right
     — a fast upstroke and slow decay do give positive derivative skew — but it is a THIRD MOMENT on a
     noisy derivative, and it flips under low-frequency contamination. Measured on the box corpus it is
     WRONG ON 10 OF 20 NIGHTS (0 of 22 phone nights).

     When it flips, the pulse is processed upside down and every downstream number is silently wrong:
     the ensemble minimum lands AFTER the peak (t = +290 ms rather than −300 ms), the "systolic
     upstroke" becomes a ~1000 ms near-linear ramp instead of a 160 ms rise, and the foot is placed
     ~900 ms early. Inter-LED scatter goes 1.7 ms → 25–42 ms.

     ⚠️ THE CONSENSUS-POLARITY PASS CANNOT CATCH THIS, BY CONSTRUCTION. It acts only on a DISSENTER —
     a strict majority with at least one channel disagreeing — and returns 0 when the channels are
     unanimous, deliberately, to stay export-inert. On every affected night all three channels agree on
     the WRONG sign, and unanimously-wrong is indistinguishable from unanimously-right to that rule.
     That is also why the error is COMMON-MODE across the three LEDs, and so invisible to any
     inter-channel agreement metric.

     THE RULE HERE IS PHYSIOLOGICAL RATHER THAN STATISTICAL, and has no threshold, no moment and no
     amplitude term:

         the correct polarity is the one whose median foot→peak rise is a SMALLER FRACTION of the
         beat interval, because systole is faster than diastole in every cardiac waveform.

     Measured, it returns −1 on all 31 nights across both corpora, takes good nights from 6/20 to 18/20
     and the worst night from 204.80 ms (70 beats paired) to 3.48 ms (22 335 paired).

     Polarity is a property of the DEVICE and constant for a recording, so it is decided from a bounded
     sample rather than the whole night — two extra `detectBeats` calls over ~2 minutes, not two over
     eight hours. The sample is taken from the MIDDLE: the start of a recording is where the sensor is
     being put on, and donning artefact is exactly the low-frequency contamination that breaks `orient`.

     Falls back to `orient` when the sample carries too few beats to decide, so a channel that cannot be
     measured keeps the previous behaviour instead of guessing. */
  /* ⚠️ DECLARE THESE WITH `const`, NOT `var`. They are shipped to the Web-Worker realm through the
     `consts` map in `_buildWorkerURL`, and dex-tests.js rebuilds that realm by regex-matching
     `^const NAME = …` out of this file's own text. A `var` is found by neither, so the worker throws
     `ReferenceError` at RUNTIME while every static check still passes — which is exactly how this
     was caught, and exactly the drift the `consts` comment below already records once. */
  const ORIENT_SAMPLE_SEC = 120; // ~100 beats at 50 bpm — enough for a stable median, cheap to detect
  const ORIENT_MIN_BEATS = 5; // below this a median rise means nothing; defer to `orient`

  function riseFraction(bp, fs) {
    // median (peak − foot) as a fraction of the beat interval, for ONE already-oriented waveform.
    var det = detectBeats(bp, fs);
    var n = Math.min(det.peaks.length, det.feet.length);
    if (n < ORIENT_MIN_BEATS || !(det.T > 0)) return null;
    var r = [];
    for (var k = 0; k < n; k++) {
      var d = det.peaks[k] - det.feet[k];
      if (isFinite(d) && d > 0) r.push(d);
    }
    if (r.length < ORIENT_MIN_BEATS) return null;
    return median(r) / det.T;
  }

  function orientByRise(bp, fs) {
    var n = bp.length;
    var want = Math.round(fs * ORIENT_SAMPLE_SEC);
    var seg;
    if (!(want > 0) || n <= want) {
      seg = bp;
    } else {
      var lo = Math.floor((n - want) / 2); // the MIDDLE — the start is donning artefact
      seg = bp.subarray ? bp.subarray(lo, lo + want) : bp.slice(lo, lo + want);
    }
    var up = riseFraction(seg, fs);
    var dn = riseFraction(negate(seg), fs);
    if (up == null && dn == null) return orient(bp); // undecidable → previous behaviour
    if (up == null) return -1;
    if (dn == null) return 1;
    return dn < up ? -1 : 1;
  }

  // ── orientation: systolic upstroke should be the steep, sharp deflection ──
  // ⚠️ SUPERSEDED as the default by `orientByRise` above — kept as its fallback for the
  //    undecidable case, and because it is still the right idea when beats cannot be found.
  function orient(bp) {
    // PPG upstroke (systole→peak) is steeper than the diastolic decay.
    // skewness of the derivative is positive when peaks point "up" correctly.
    const d = new Float32Array(bp.length);
    for (let i = 1; i < bp.length; i++) d[i] = bp[i] - bp[i - 1];
    let s = 0,
      n = 0;
    const m = mean(d),
      sd = std(d) || 1e-9;
    for (let i = 1; i < d.length; i++) {
      const z = (d[i] - m) / sd;
      s += z * z * z;
      n++;
    }
    const skew = s / n;
    // positive derivative-skew → sharp rises dominate → peaks already "up"
    return skew >= 0 ? 1 : -1;
  }

  /* The device-wide polarity a set of per-channel `orient` guesses implies — the rule behind the
     consensus-polarity pass in `analyze` (PPGDEX-ALGORITHM-DEEP-DIVE §6.2 / E-5). Extracted so the
     rule is directly testable rather than buried in a 300-line function.
       → +1 / −1  a STRICT majority of channels agrees on that polarity AND at least one dissents
       →  0       nothing to do: already unanimous, no strict majority (a 1-1 split), or < 2 channels
     Returning 0 for "unanimous" is what keeps the pass export-inert on every record that is already
     consistent — the caller does no work at all, so no re-detection and no fixture movement. A 1-1
     split also returns 0 on purpose: there is nothing to prefer between two equally-confident
     channels, and inventing a winner would be worse than the condition being corrected. */
  /* Apply the consensus polarity to a channel set. Split out from `analyze` for the same reason
     `consensusSign` was: the WIRING is where a fix silently stops being applied. `redetect(i, sign)`
     returns a replacement channel for dissenter `i`; injecting it keeps this function free of the
     record/gap plumbing and lets a test assert that EXACTLY the dissenters are re-detected, with the
     majority sign, and that a unanimous set is touched not at all.
     → the number of channels replaced (0 whenever there is no strict majority to adopt). */
  function applyConsensusPolarity(perChannel, redetect, fs) {
    if (!perChannel || !perChannel.length) return 0;
    const maj = polarityVote(perChannel, fs).maj;
    if (maj === 0) return 0;
    let changed = 0;
    for (let i = 0; i < perChannel.length; i++) {
      const sign = perChannel[i] ? perChannel[i].sign : null;
      if (sign !== maj) {
        perChannel[i] = redetect(i, maj);
        changed++;
      }
    }
    return changed;
  }
  /* THE SHARE OF BEATS TWO CHANNELS HAVE IN COMMON. Each beat of `a` takes the nearest beat of `b`. The
     median of those lags is the lag of the pair, and the share is the part of the beats that is within
     `POL_LAG_TOL_SEC` of it. The answer is the smaller share of the two directions.
     Two channels of one polarity mark the same beats, so their lag is small and constant. Noise marks its
     own places. Made-up signals at 55 and 176 Hz: noise against a pulse, or against noise, gives 0.22 or
     less. LIMIT: for two channels of OPPOSITE polarity the lag can be near half a beat, and then the
     share can fall below the limit. No majority depends on that: it has two voters of one sign. */
  const POL_LAG_TOL_SEC = 0.06;
  const POL_SHARE_MIN = 0.5;
  const POL_MIN_BEATS = 5; // a few beats always agree with their own median lag
  function _sharedBeats(a, b, fs) {
    if (!a || !b || !(fs > 0) || a.length < POL_MIN_BEATS || b.length < POL_MIN_BEATS) return 0;
    const oneWay = (x, y) => {
      const lags = [];
      let j = 0;
      for (const at of x) {
        while (j + 1 < y.length && Math.abs(y[j + 1] - at) <= Math.abs(y[j] - at)) j++;
        lags.push(y[j] - at);
      }
      const mid = median(lags);
      return lags.filter((l) => Math.abs(l - mid) <= POL_LAG_TOL_SEC * fs).length / lags.length;
    };
    return Math.min(oneWay(a, b), oneWay(b, a));
  }
  /* WHO VOTES ON THE POLARITY. A channel that passes the voter test of the beat consensus
     (`_consVoterOk`) and that shares its beats with another such channel. A channel with no pulse still
     gets a sign from `orient`, and that sign says nothing. Two such channels were a strict majority
     against one good channel, and the pass then inverted the only channel that carried the pulse. The
     voter test reads the rate only, and filtered noise has a plausible rate, so the beats decide.
       · fewer than two voters with a sign, or a tie between them: `maj` is 0, and nothing moves;
       · a strict majority of the voters: `maj` is its sign when any channel disagrees, voter or not.
         A channel that was detected upside down can fail the test for that reason, so the
         re-detection must still reach it.
     `signs` is what a dissent stamp reads. A channel with no vote is `null` there, unless the pass
     re-detects it. Read it BEFORE the pass.
     Without `fs` no beat can be judged, and each channel votes. */
  function polarityVote(perChannel, fs) {
    const all = Array.from(perChannel || [], (pc) => (pc && pc.sign != null ? pc.sign : null));
    if (!(fs > 0)) return { signs: all, maj: consensusSign(all) };
    const able = all.map((sign, i) => sign != null && _consVoterOk(perChannel[i].peaks, fs));
    const votes = all.map(() => null);
    for (let i = 0; i < all.length; i++)
      for (let k = i + 1; k < all.length; k++)
        if (able[i] && able[k] && _sharedBeats(perChannel[i].peaks, perChannel[k].peaks, fs) >= POL_SHARE_MIN) {
          votes[i] = all[i];
          votes[k] = all[k];
        }
    const neg = votes.filter((v) => v === -1).length;
    const pos = votes.filter((v) => v === 1).length;
    if (neg + pos < 2 || neg === pos) return { signs: votes, maj: 0 };
    const sign = neg > pos ? -1 : 1;
    const signs = votes.map((v, i) => (v == null && all[i] === -sign ? all[i] : v));
    return { signs, maj: signs.includes(-sign) ? sign : 0 };
  }
  function consensusSign(signs) {
    if (!signs || signs.length < 2) return 0;
    let neg = 0,
      pos = 0;
    for (let i = 0; i < signs.length; i++) {
      if (signs[i] === -1) neg++;
      else if (signs[i] === 1) pos++;
    }
    if (neg === 0 || pos === 0) return 0; // unanimous (or no usable signs) — nothing dissents
    if (neg === pos) return 0; // no strict majority
    return neg > pos ? -1 : 1;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  OPTICAL BEAT DETECTION — O(N) TERMA (Elgendi 2013, "the Pan-Tompkins of PPG")
  //  PPGDEX-BEAT-DETECTION-PERF §1. Two event-related moving averages + a beat-
  //  adaptive offset threshold → systolic peaks in ONE forward pass. NO whole-record
  //  autocorrelation and NO global period. The old detector swept ~235 lags × N
  //  (~1.07e9 mul-adds on a 4.6 M-sample night) to estimate ONE scalar period T, then
  //  used that single period + a fixed 0.30 threshold to segment a whole drifting-HR
  //  night — which both janked the main thread AND dropped beats where amplitude/shape
  //  wandered (the ~19 % missed-beat root cause). TERMA's threshold is LOCAL (tracks
  //  MA_beat), adapting beat-to-beat with no tuned period. Strictly O(N) (running-sum
  //  moving averages + a single block scan). Feet stay the intersecting-tangent
  //  refinement (PPI = foot-to-foot), fed from the new peaks.
  // ════════════════════════════════════════════════════════════════════════
  /* ── CADENCE PRIOR — windowed autocorrelation of the pulse band ────────────────────────────────
   * Local beat period in SAMPLES for every sample index (Float32Array), or null if the record is too
   * short to window.
   *
   * WHY (the dicrotic-notch double-count — PPGDEX-OPTICAL-DETECTOR §1): TERMA calls a beat wherever the
   * short upstroke-energy average exceeds the long one — a bare `maPeak > maBeat`, with no amplitude
   * discrimination. A prominent DIASTOLIC (reflected) wave is a genuine positive-slope event, so it
   * raises its own block and is detected as a second "beat" about half a cycle after systole. At the
   * sleeping ~48 bpm of the real corpus that is ~625 ms — far outside the fixed 0.30 s refractory, so
   * nothing suppressed it and the optical HR read exactly 2× true. On 2026-06-29 / 07-02 / 07-05 ALL
   * THREE LEDs doubled together, so the 3-LED vote ratified it (2-of-3 agreement on a harmonic is still
   * 2-of-3) and no cross-channel check could see it either.
   *
   * The fundamental is immune to this: a dicrotic notch is a HARMONIC (it sits at T/2), while the
   * autocorrelation still peaks at the true beat T. Against paired chest-ECG on the whole trio corpus the
   * ACF cadence is right on EVERY night — including the four where peak-counting doubles (07-01 47.9 vs
   * ECG 48.0 · 06-29 49.2 vs 49.7 · 07-02 47.9 vs 48.4 · 07-05 56.6 vs 57.8); worst error 1.2 bpm.
   *
   * ⚠️ NOT a return to the retired global-period detector. THAT one used a WHOLE-RECORD autocorrelation
   * period to GATE detection, and was the missed-beat root cause (see the note below). Here the cadence is
   * (a) WINDOWED — it tracks HR drift across a night, arousals included — and (b) used ONLY to size the
   * refractory. TERMA still finds every peak; the cadence only says how close two peaks may legitimately be.
   */
  // How strong a sub-multiple lag must be, relative to the winning lag, before the cadence is divided
  // down to it (§3.2). MEASURED on synthetic ground truth, both directions — but ONLY on the sine model
  // (sin + a notch sine), where the two populations separate by SIGN as much as by size:
  //
  //   pulsus alternans   corr[T]/corr[2T]   15% → 0.95 · 25% → 0.88 · 35% → 0.78 · 50% → 0.60 · 60% → 0.47
  //   dicrotic notch     corr[T/2]/corr[T]  0.3 → −0.83 · 0.45 → −0.66 · 0.6 → −0.47 · 0.9 → −0.10 · 1.2 → +0.18
  //
  // A notch harmonic is ANTI-correlated at T/2 (the notch sits in antiphase with systole), so it does
  // not merely score lower — it usually scores NEGATIVE. 0.40 catches alternans out to ~62 % while
  // keeping better than 2× margin above the worst (most extreme-notch) false-positive case.
  // Raise it and the halving comes back; lower it toward 0.18 and a monstrous notch could DOUBLE the
  // HR, which is the worse error — that is the failure PPGDEX-OPTICAL-DETECTOR §1 was written about.
  //
  // ⚠️ THE SEPARATION IS A PROPERTY OF THE SINE MODEL, NOT OF A PULSE (triage #22734). A diastolic
  // wave on a Gaussian pulse is NOT in antiphase: at 48 bpm a wave of 0.25–0.42 × systole at phase
  // 0.7 scores 0.41–0.93 at T/2, the division passes, and the HR reads 2× (94–96 for 48) with every
  // quality row at 100 %. Alternans of 50 % scores 0.49–0.74. No fraction separates the two, so no
  // value of SUBH_FRAC is right; the windows where both rates are possible are COUNTED instead
  // (SUBH_DOUBT_HI below, `cadenceDoubtPct`), and the rate keeps its value.
  const SUBH_FRAC = 0.4;
  // THE REPEATED DIVISION (triage #22763). A clean pulse at 120–180 bpm fits 4–6 periods under lagMax,
  // and the ACF can win at any of them; one division left 4T at 2T and 5T at 2.5T/1.67T (no division
  // at all). So the division repeats, and 5 joins the divisors after 3 and 2 (largest-first over 2–6
  // lands on lags that are no period). A pass AFTER the first is held to SUBH_REPEAT_FRAC of the same
  // winning correlation: at 60 bpm a diastolic wave of 0.42–0.53 scores 0.4–0.6 at T/2, so the old bar
  // took 2T → T → T/2 and doubled a rate main read right. Made-up pulses, 350 cases + clean 40–180 bpm
  // at 55/125/176 Hz + jitter: every bar from 0.65 to 0.9 broke nothing and fixed the same 16; 0.6
  // doubled one wave, 0.95 lost one fix. 0.8 sits mid-plateau.
  // ⚠️ KNOWN FAULT OF THE REPEAT (triage #22786, 1,467 made-up cases: 268 repaired, 4 broken). The 4 have
  // one shape: 70 or 80 bpm, a diastolic wave of 0.5 × systole, width 0.2. The first pass scores
  // 0.96–1.00 and the second 0.81–0.83, so the second pass divides onto the wave and the rate reads 2×.
  // The doubt count below names those windows; a higher bar (0.85, 0.9) lost fixes and was rejected.
  const SUBH_REPEAT_FRAC = 0.8;
  const SUBH_DIVISORS = [3, 2, 5];
  // CADENCE DOUBT (residue `2026-12-22-ppgdex-half-rate-with-a-perfect-quality-row`, triages #22734,
  // #22763, #22786). A window is COUNTED when any division by 2 that ran, on any pass, scored a ratio of
  // SUBH_DOUBT_HI or less. The low edge is the bar of that pass (SUBH_FRAC, then SUBH_REPEAT_FRAC): under
  // it the division does not run, so the rate cannot be a doubled one. Above 0.95 the two lags are
  // equal, which is a clean pulse whose ACF peaked at 2T by a rounding margin, and the division is sure.
  // The doubt names a DOUBLED rate only; a half rate that the division missed is not counted. The window
  // keeps its rate.
  const SUBH_DOUBT_HI = 0.95;
  function cadenceSamples(bp, fs) {
    const n = bp.length;
    const WIN = Math.round(fs * 30),
      HOP = Math.round(fs * 15);
    if (n < WIN + HOP) return null;
    // Pulse band only (0.5–3.0 Hz = 30–180 bpm) — drops the harmonics the notch lives in, so the ACF is
    // dominated by the fundamental. Decimate to ~25 Hz first: the ACF is O(win × lags) and needs no more
    // resolution than that (a 25 Hz lag step is 40 ms, and the period is smoothed across windows anyway).
    const lp = bandpass(bp, fs, 0.5, 3.0);
    const D = Math.max(1, Math.round(fs / 25)),
      fsd = fs / D;
    const m = Math.floor(n / D),
      x = new Float32Array(m);
    for (let i = 0; i < m; i++) x[i] = lp[i * D];
    const lagMin = Math.max(2, Math.round(fsd * 0.33)); // 180 bpm ceiling
    const lagMax = Math.round(fsd * 2.0); //  30 bpm floor
    const wd = Math.round(WIN / D),
      hd = Math.round(HOP / D);
    const ts = [],
      ws = [];
    let nDoubt = 0;
    for (let s = 0; s + wd <= m; s += hd) {
      let mu = 0;
      for (let i = s; i < s + wd; i++) mu += x[i];
      mu /= wd;
      // MEAN product per lag, not the raw sum (DEEP-AUDIT-II §3.2). A longer lag sums FEWER terms, so
      // raw sums are not comparable across lags — and the sub-harmonic test below is a comparison
      // between lags, so it would be meaningless on unnormalised sums.
      let best = -Infinity,
        bl = 0;
      const corr = new Float64Array(lagMax + 1);
      for (let L = lagMin; L <= lagMax; L++) {
        let c = 0,
          cnt = 0;
        for (let i = s; i + L < s + wd; i++) {
          c += (x[i] - mu) * (x[i + L] - mu);
          cnt++;
        }
        const r = cnt ? c / cnt : 0;
        corr[L] = r;
        if (r > best) {
          best = r;
          bl = L;
        }
      }
      // ── SUB-HARMONIC REJECTION (DEEP-AUDIT-II §3.2) ──────────────────────────────────────────
      // An ACF peaks at the true period T *and* at every multiple 2T, 3T… When consecutive beats
      // differ in amplitude — pulsus alternans, or plain perfusion/motion variation making every
      // other beat weaker — the 2T peak can EXCEED the T peak, because at 2T like-sized beats line
      // up. The window then reports 2T, the refractory is sized from a doubled period, and the HR
      // reads exactly HALF. Measured before this fix: 75 bpm → 37.5, 100 bpm → 50.0.
      //
      // Why it was invisible: the search ceiling is lagMax = 2.0 s, so 2T only FITS inside the
      // window when T ≤ 1.0 s — i.e. HR ≥ 60. The whole trio corpus sleeps at ~48 bpm (2T = 2.5 s,
      // out of range), so every validated night sat below the threshold where this can happen.
      //
      // The test is deliberately asymmetric. Dividing is only allowed when the shorter lag is
      // NEARLY AS STRONG (≥ SUBH_FRAC), because the opposite error is the one this whole ACF exists
      // to prevent: a dicrotic notch is a harmonic at T/2, and dividing onto it would DOUBLE the HR
      // — the failure that doubled whole nights (PPGDEX-OPTICAL-DETECTOR §1). A sine-model notch
      // scores far below its fundamental, and the gate pins both directions on that model. A real
      // diastolic wave can score as high as alternans does (see SUBH_FRAC), so the fraction does NOT
      // separate them; the doubt count (SUBH_DOUBT_HI) reports the windows where it cannot.
      // REPEAT the division until no shorter lag passes (see SUBH_REPEAT_FRAC). On main one division
      // took 4T to 2T and stopped, so a clean 120 bpm read 60, 140 read 70 and 160 read 32.
      let divided = bl > 0 && best > 0;
      let pass = 0;
      let doubtful = false;
      while (divided) {
        divided = false;
        const bar = pass === 0 ? SUBH_FRAC : SUBH_REPEAT_FRAC;
        pass++;
        for (const k of SUBH_DIVISORS) {
          const cand = Math.round(bl / k);
          if (cand < lagMin) continue;
          // Search a ±1-lag neighbourhood, not the exact quotient. The ACF runs on a ~25 Hz decimated
          // signal, so one lag step is 40 ms and bl/k lands OFF the true period whenever T is not a
          // whole number of steps — at 120 bpm (T = 12.5 steps) the quotient misses by 4 %, the
          // correlation there is degraded, the test fails, and the cadence stays doubled. Measured:
          // without this, 120 bpm still read 60.
          let bc = cand,
            bv = corr[cand];
          for (let d = -1; d <= 1; d++) {
            const c2 = cand + d;
            if (c2 >= lagMin && c2 <= lagMax && corr[c2] > bv) {
              bv = corr[c2];
              bc = c2;
            }
          }
          // `bc < bl`: the ±1 search may not land back on the lag it divides, or the loop never ends.
          if (bc < bl && bv >= bar * best) {
            if (k === 2 && bv <= SUBH_DOUBT_HI * best) doubtful = true;
            bl = bc;
            divided = true;
            break; // first passing divisor in SUBH_DIVISORS order wins: 3T→T directly, never 3T→1.5T (not a period)
          }
        }
      }
      if (doubtful) nDoubt++;
      if (bl) {
        ts.push(bl * D);
        ws.push(s * D + WIN / 2);
      } // period in ORIGINAL samples, at the window centre
    }
    if (!ts.length) return null;
    // Piecewise-linear across window centres (HR drifts smoothly); flat outside the first/last centre.
    const out = /** @type {Float32Array & { cadWindows: number, cadDoubt: number }} */ (new Float32Array(n));
    let k = 0;
    for (let i = 0; i < n; i++) {
      while (k < ws.length - 2 && i > ws[k + 1]) k++;
      if (i <= ws[0]) out[i] = ts[0];
      else if (i >= ws[ws.length - 1]) out[i] = ts[ts.length - 1];
      else {
        const f = (i - ws[k]) / Math.max(1, ws[k + 1] - ws[k]);
        out[i] = ts[k] * (1 - f) + ts[k + 1] * f;
      }
    }
    // The census of the doubt, carried on the array so every caller keeps its Float32Array contract.
    out.cadWindows = ts.length;
    out.cadDoubt = nDoubt;
    return out;
  }
  // A systolic peak cannot follow the previous one sooner than this fraction of a beat — an interval
  // below it is the reflected/diastolic wave, not a heartbeat. 0.60 clears the observed intruder (~0.5 × T:
  // a 600–700 ms mode against a 1250 ms beat) while still admitting a genuine beat-to-beat acceleration of
  // up to ~1.67×, which no real sinus rhythm exceeds between ADJACENT beats.
  const REFR_CADENCE_FRAC = 0.6;
  function detectBeats(bp, fs) {
    const n = bp.length;
    const peaks = [];
    if (n < 3) return { peaks, feet: [], T: Math.round(fs * 0.85), cadWindows: 0, cadDoubt: 0 };
    // FEATURE = positive-slope (systolic-upstroke) energy. The derivative removes any DC
    // offset AND slow baseline wander (≈0 slope), so — unlike a clipped-amplitude square —
    // it is robust to the large baseline drift + supra-physiologic transients real optical
    // channels carry (a transient inflates only the LOCAL long average, suppressing just its
    // own neighbourhood, not the whole record). Fed into TERMA's dual moving-average block
    // logic, which replaces the old autocorrelation-derived GLOBAL period (the missed-beat
    // root cause) with a LOCAL adaptive threshold.
    const z = new Float32Array(n);
    for (let i = 1; i < n; i++) {
      const dv = bp[i] - bp[i - 1];
      z[i] = dv > 0 ? dv * dv : 0;
    }
    const W1 = Math.max(3, Math.round(fs * 0.111)); // systolic-upstroke window (~111 ms)
    const W2 = Math.max(W1 + 2, Math.round(fs * 0.667)); // one-beat window (~667 ms)
    const maPeak = movavg(z, W1);
    const maBeat = movavg(z, W2);
    const minW = Math.max(2, Math.round(fs * 0.05)); // min systolic-block width (noise reject)
    const refrFloor = Math.round(fs * 0.3); // 200 bpm ceiling — absolute physiologic floor
    // ADAPTIVE refractory: 0.60 × the LOCAL beat (windowed-ACF cadence), floored at the 0.30 s physiologic
    // ceiling. A fixed 0.30 s cannot reject a diastolic wave at a sleeping 48 bpm (it lands ~625 ms out,
    // twice the refractory) — which is exactly how the optical HR came to read 2× true. Null cadence (a
    // clip too short to window) ⇒ the floor, i.e. the old behaviour.
    const cad = cadenceSamples(bp, fs);
    // blocks of interest where the short upstroke-energy average exceeds the LOCAL long
    // average — LOCAL threshold, so no global period and no outlier-inflated global offset;
    // it adapts beat-to-beat as HR/amplitude drift. Kept only if wider than minW.
    let i = 1;
    while (i < n) {
      if (maPeak[i] > maBeat[i]) {
        let j = i;
        while (j < n && maPeak[j] > maBeat[j]) j++;
        if (j - i >= minW) {
          // valid systolic block
          // systolic peak = max of the ORIGINAL waveform across the upstroke block + a short tail
          let sp = i,
            sv = -Infinity;
          const hi = Math.min(n, j + Math.round(fs * 0.12));
          for (let k = i; k < hi; k++) {
            const v = bp[k];
            if (v > sv) {
              sv = v;
              sp = k;
            }
          }
          // Refractory sized by the LOCAL cadence. On a conflict the TALLER peak wins (unchanged) — and
          // that is what separates systole from its reflection: the diastolic wave is the smaller of the
          // two, so it loses the arbitration instead of being counted as an extra beat.
          const refr = cad ? Math.max(refrFloor, Math.round(REFR_CADENCE_FRAC * cad[sp])) : refrFloor;
          if (peaks.length === 0 || sp - peaks[peaks.length - 1] >= refr) peaks.push(sp);
          else if (bp[sp] > bp[peaks[peaks.length - 1]]) peaks[peaks.length - 1] = sp;
        }
        i = j;
      } else i++;
    }
    // nominal period (samples) from the DETECTED cadence — back-compat scalar for callers
    // + the first-foot lower bound. NOT used to gate detection any more.
    let T = Math.round(fs * 0.85);
    if (peaks.length > 2) {
      const dd = [];
      for (let k = 1; k < peaks.length; k++) dd.push(peaks[k] - peaks[k - 1]);
      const md = median(dd);
      if (md > 0) T = Math.round(md);
    }
    const feet = refineFeet(bp, peaks, T);
    return { peaks, feet, T, cadWindows: cad ? cad.cadWindows : 0, cadDoubt: cad ? cad.cadDoubt : 0 };
  }
  /* PF-1 — A PULSE-LESS SPAN IS FOUND IN THE RAW CHANNEL, WHERE NO FILTER HAS TOUCHED IT
     (residue `2026-12-03-ppg-bandpass-recovery-displaces-feet`). A sample is quiet when the raw range
     over the one-beat window centred on it stays below `floor`. A held gap sample is never quiet: the
     gap path drops those beats and counts them itself. Each quiet run widens by the half window that
     the centring cost it, and a span shorter than `minLen` samples is no span. Monotone deques keep
     the window range O(n). */
  function pulseLessSpans(x, h, floor, gap, minLen) {
    const n = x.length;
    const spans = [];
    if (!(h > 0) || n < 2 * h + 1) return spans;
    const qMax = new Int32Array(n);
    const qMin = new Int32Array(n);
    let aH = 0,
      aT = 0,
      bH = 0,
      bT = 0,
      s0 = -1;
    const close = (end) => {
      if (s0 < 0) return;
      const a = Math.max(0, s0 - h),
        b = Math.min(n - 1, end + h);
      if (b - a + 1 >= minLen) spans.push([a, b]);
      s0 = -1;
    };
    for (let j = 0; j < n; j++) {
      while (aT > aH && x[qMax[aT - 1]] <= x[j]) aT--;
      qMax[aT++] = j;
      while (bT > bH && x[qMin[bT - 1]] >= x[j]) bT--;
      qMin[bT++] = j;
      const i = j - h;
      if (i < h) continue;
      while (qMax[aH] < i - h) aH++;
      while (qMin[bH] < i - h) bH++;
      const quiet = x[qMax[aH]] - x[qMin[bH]] < floor && !(gap && gap[i]);
      if (quiet) {
        if (s0 < 0) s0 = i;
      } else close(i - 1);
    }
    close(n - 1 - h);
    return spans;
  }
  /* A NEARLY FLAT STRETCH OF THE RING WAVE IS A GAP. After a gain switch the finished 8-bit wave can
     stop for a second or more. `heldRuns` asks for 200 equal samples and the reference check asks for
     three flat beats, so a stretch of one to three beats passed both, and so did each stretch that
     moves by one count. The detector then placed beats in it.
     THE LIMIT IS ONE BEAT. A stretch as long as one beat, with no rise in it, holds no beat. The limit
     is the longest of the record's median beat and the medians of the five beats on each side, so a slow
     part of a fast record keeps its long rests. On clean made-up waves (33 to 100 beats a minute,
     pulse height 5 to 60 counts) the longest such stretch was 0.88 of a beat.
     WHAT STAYS OPEN: a stop that is shorter than one beat looks like the rest between two beats, and
     no limit on length can part the two.
     `FLAT_RANGE` is two counts, and never more than a quarter of the median pulse, so a pulse of a few
     counts is not flat. The caller asks for an 8-bit wave: two counts mean nothing on another scale.
     A row that is no sample (`gap`) adds no length, and more than `PIN_MERGE` of them end the stretch.
     Returns inclusive [first, last] pairs. */
  const REF_FLAT_FRAC = 0.15; // of the record's own median beat amplitude (the reference check reads it too)
  const FLAT_RANGE = 2;
  const FLAT_PULSE_SHARE = 0.25;
  const FLAT_SIDE_BEATS = 5;
  function flatStretches(x, gap, peaks, beat, pulse) {
    /** @type {Array<[number, number]>} */
    const out = [];
    const n = x.length;
    if (!(beat > 1) || !(pulse > 0)) return out;
    const tol = Math.min(FLAT_RANGE, Math.floor(FLAT_PULSE_SHARE * pulse));
    const localBeat = (a, b) => {
      let i = 0;
      while (i < peaks.length && peaks[i] < a) i++;
      let j = i;
      while (j < peaks.length && peaks[j] <= b) j++;
      const before = [],
        after = [];
      for (let k = Math.max(1, i - FLAT_SIDE_BEATS); k < i; k++) before.push(peaks[k] - peaks[k - 1]);
      for (let k = j + 1; k < Math.min(peaks.length, j + 1 + FLAT_SIDE_BEATS); k++) after.push(peaks[k] - peaks[k - 1]);
      return Math.max(before.length ? median(before) : 0, after.length ? median(after) : 0);
    };
    /* The longest stretch that ends at each sample, with a monotone queue for each extreme. */
    const qMax = new Int32Array(n),
      qMin = new Int32Array(n);
    let aH = 0,
      aT = 0,
      bH = 0,
      bT = 0,
      from = 0,
      real = 0,
      off = 0;
    const close = (last) => {
      let e = last;
      while (e > from && gap && gap[e]) e--;
      if (real < beat || real < localBeat(from, e)) return;
      const prev = out.length ? out[out.length - 1] : null;
      if (prev && from <= prev[1] + 1) prev[1] = Math.max(prev[1], e);
      else out.push([from, e]);
    };
    for (let i = 0; i < n; i++) {
      if (gap && gap[i]) {
        off++;
        if (off === PIN_MERGE + 1) {
          close(i);
          real = 0;
        }
        if (off > PIN_MERGE) {
          from = i + 1;
          aH = aT;
          bH = bT;
        }
        continue;
      }
      off = 0;
      const hi = aT > aH ? Math.max(x[qMax[aH]], x[i]) : x[i],
        lo = bT > bH ? Math.min(x[qMin[bH]], x[i]) : x[i];
      if (hi - lo > tol) close(i - 1);
      while (aT > aH && x[qMax[aT - 1]] <= x[i]) aT--;
      qMax[aT++] = i;
      while (bT > bH && x[qMin[bT - 1]] >= x[i]) bT--;
      qMin[bT++] = i;
      real++;
      while (x[qMax[aH]] - x[qMin[bH]] > tol) {
        if (!(gap && gap[from])) real--;
        from++;
        while (qMax[aH] < from) aH++;
        while (qMin[bH] < from) bH++;
      }
    }
    close(n - 1);
    return out;
  }
  /* DOES THE WAVE COME BACK WITH A JUMP? A stop holds a value while the pulse goes on, so the wave jumps
     when it returns, and the jump moves the next foot. A true pause of the heart ends in the slow start
     of a beat, and that beat is real. The jump is read over two samples and must pass the noise of an
     8-bit wave and the flat share of the pulse. The end of the record counts as a jump. */
  const FLAT_JUMP_MIN = 3;
  const FLAT_FOOT_SEC = 0.1;
  function flatEndsInJump(x, last, pulse) {
    if (last + 2 >= x.length) return true;
    return Math.abs(x[last + 2] - x[last]) > Math.max(FLAT_JUMP_MIN, REF_FLAT_FRAC * pulse);
  }
  /* `jumps` counts the stretches after which the wave was SEEN to come back with a jump, as it does after
     a stop. It parts nothing for sure: a stop can also end without one. */
  function flatGapSummary(spans, beats, intervals, fs, jumps) {
    const samples = spans.reduce((m, [a, b]) => m + b - a + 1, 0);
    return {
      count: spans.length,
      seconds: fs > 0 ? r2(samples / fs) : null,
      beatsRemoved: beats,
      intervalsExcluded: intervals,
      endInJump: jumps,
      reason:
        'the ring wave was flat for one beat or longer (it moved by no more than ' +
        FLAT_RANGE +
        ' counts) in ' +
        spans.length +
        ' place(s); no beat and no interval is read there, and nothing is filled in. A stop of the wave and a true pause of the heart look alike here. The interval over a true pause leaves too, and rMSSD then reads too low'
    };
  }
  /* PF-1 — THE TRANSIENT A SPAN INJECTS, BY LINEARITY. `bandpass` is linear, so the band-passed
     record equals the band-passed clean record plus the band-passed difference. Inside the span the
     difference is the raw value minus the level the record held either side of it (the mean over
     `lead` samples, joined by a straight line). Outside it the difference is zero. The pulse the span
     lost is left out: the beats inside the span already leave the list as pulse-less. Returns the
     transient over the span plus the filter's own pad each side, or null when no level is readable. */
  function stepTransient(x, s0, s1, lead, fs, lo, hi) {
    const mean = (a, b) => {
      let t = 0,
        c = 0;
      for (let i = Math.max(0, a); i < Math.min(x.length, b); i++) {
        t += x[i];
        c++;
      }
      return c > 0 ? t / c : null;
    };
    const before = mean(s0 - lead, s0),
      after = mean(s1 + 1, s1 + 1 + lead);
    const lb = before != null ? before : after,
      la = after != null ? after : before;
    if (lb == null || la == null) return null;
    const pad = Math.round((3 * fs) / lo);
    const g0 = Math.max(0, s0 - pad),
      g1 = Math.min(x.length - 1, s1 + pad);
    const d = new Float32Array(g1 - g0 + 1);
    const span = Math.max(1, s1 - s0);
    for (let i = s0; i <= s1; i++) d[i - g0] = x[i] - (lb + ((la - lb) * (i - s0)) / span);
    return { g0, y: bandpass(d, fs, lo, hi) };
  }
  // intersecting-tangent systolic foot per peak (PPI timing point). Extracted so BOTH
  // the single-channel detectBeats and the 3-LED consensus (feet re-derived on the
  // reference channel) share ONE implementation.
  function refineFeet(bp, peaks, T) {
    const feet = [];
    for (let k = 0; k < peaks.length; k++) {
      const p = peaks[k];
      const lo = k > 0 ? peaks[k - 1] : Math.max(0, p - T);
      let mi = p,
        mv = bp[p];
      for (let j = p; j > lo; j--) {
        if (bp[j] < mv) {
          mv = bp[j];
          mi = j;
        }
      }
      let ms = mi,
        msv = -Infinity;
      for (let j = mi; j < p; j++) {
        const dv = bp[j + 1] - bp[j];
        if (dv > msv) {
          msv = dv;
          ms = j;
        }
      }
      let foot = mi;
      if (msv > 1e-9) {
        const cross = ms - (bp[ms] - mv) / msv;
        foot = Math.max(lo, Math.min(p, cross));
      }
      feet.push(foot);
    }
    return feet;
  }
  /* Beat timing in a NARROWER band than beat detection. `detectChannel` keeps 0.5-8 Hz, and the
     peaks it votes on, the SQI and the pulse shape stay on that waveform. A forehead band's 8 Hz foot
     rides high-frequency noise, and rMSSD carries that jitter as variability. Each voted peak moves
     FORWARD to the low-passed maximum (within `TIMING_SNAP_SEC`), and the foot is the same tangent foot
     on that waveform. Forward only: a peak that sits late has the same trough and the same steepest
     rise before it, so it gives the same foot. The reach is below the detector's 0.3 s refractory
     floor, so a moved peak cannot reach the next one and the feet stay in order. */
  const TIMING_SNAP_SEC = 0.2;
  function timingFeet(chan, sign, peaks, fs, hiHz) {
    const lp0 = bandpass(chan, fs, 0.5, hiHz);
    const lp = sign === -1 ? negate(lp0) : lp0;
    const h = Math.round(TIMING_SNAP_SEC * fs);
    const snapped = peaks.map((p) => {
      let m = p;
      for (let j = p + 1; j <= p + h && j < lp.length; j++) if (lp[j] > lp[m]) m = j;
      return m;
    });
    return refineFeet(lp, snapped, Math.round(fs * 0.85));
  }
  function negate(x) {
    const y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) y[i] = -x[i];
    return y;
  }
  // bandpass + orient + O(N) detect for ONE optical channel. PURE + self-contained
  // (closes over nothing but the module's pure helpers) so the §2b Web-Worker pool can
  // run it verbatim off its own .toString() — serial + worker paths are then byte-
  // identical by construction. Returns the reference-usable band-passed waveform too.
  /* `forceSign` (OPTIONAL, added LAST per CLAUDE.md §🧪) replaces `orient`'s per-channel guess with a
     polarity decided across the WHOLE device — see the consensus-polarity pass in `analyze`. Omitted or
     not ±1 ⇒ byte-identical to before, so every existing caller is unaffected, INCLUDING the worker:
     `_buildWorkerURL` serialises this function's own `.toString()` and calls it with two arguments, so
     the serial and worker paths stay identical by construction (the property the comment above pins). */
  function detectChannel(chan, fs, forceSign) {
    const bp0 = bandpass(chan, fs, 0.5, 8.0);
    const sign = forceSign === 1 || forceSign === -1 ? forceSign : orientByRise(bp0, fs);
    const bp = sign === 1 ? bp0 : negate(bp0);
    const det = detectBeats(bp, fs);
    return { bp, sign, peaks: det.peaks, feet: det.feet, T: det.T, cadWindows: det.cadWindows, cadDoubt: det.cadDoubt };
  }
  // ════════════════════════════════════════════════════════════════════════
  //  3-LED CONSENSUS (PPGDEX-BEAT-DETECTION-PERF §1/§5) — optical bSQI
  //  The Polar Sense streams THREE co-located optical paths (ch0/ch1/ch2). Detect
  //  independently on each (detectChannel), then keep a beat only where ≥ 2 of 3
  //  channels place a systolic peak within ±50 ms — the optical analog of ECGDex's
  //  two-detector agreement. A 1/3 beat is almost always motion / poor perfusion:
  //  it is DROPPED (a gap), NEVER median-filled — median-fill fabricates regularity
  //  and was a prime reason the old whole-record RMSSD read implausibly high. Feet are
  //  re-derived on the reference channel so PPI stays foot-to-foot on the best waveform.
  //    perChannel : [{ bp, peaks, feet }, …]  (1..3 channels)
  //    refIdx     : reference channel index (best windowed SNR, §2)
  //  → { peaks, feet, agree:[nAgree/nVoters per kept beat|null], clusters:[{s,nAgree}],
  //      nDropped (CLUSTERS, not beats), kept33, kept22, singleChannel, nVoters }
  //    `nVoters` counts the channels whose own detector placed beats at a plausible cadence (A1).
  //    Fewer than two voters takes the single-channel path, whatever `nCh` says.
  // ════════════════════════════════════════════════════════════════════════
  /* A1 — A DEAD COLUMN IS NOT A VOTER (Tern batch 64, `ext:shrike-outbox/ABS-ppgdex-consensus.md`).
     `nCh` counted every distinct waveform, so one live LED beside two flat columns still needed
     `nAgree >= 2`. Every beat fell to the 1-of-3 drop, and the record then reported no pulse
     population at all. A channel votes only when its OWN detector placed beats at a plausible
     CADENCE. The test reads the MEDIAN inter-peak interval, never a count over the record: a channel
     that carries half a dropout-heavy night keeps its vote, where a count-over-duration test strikes
     it off for the dropout alone. `PPGDEX-MULTICHANNEL-FUSION-2026-07-18-BRIEF.md` names this test as
     absent in its middle-case residue; a monotonic ramp places its peaks at no cadence, so it fails
     here.
     §∅ — THE TEST REFUSES A MEASURED CADENCE, NEVER AN UNMEASURABLE ONE. Three states, not two:
     a column with NO peak places nothing and certifies nothing, so it never votes; a column with ONE
     peak placed a beat and carries no interval, so no cadence exists to judge and the column stays in
     the vote UNJUDGED; a column with two or more peaks is judged on its median interval. A record
     shorter than two beat periods lands in the middle state, and an earlier draft of this test read
     its one honest beat as a dead column and emptied the spine. */
  const CONS_VOTER_MIN_PEAKS = 2; // one interval is the smallest cadence a column can carry
  const CONS_VOTER_BPM_MIN = 30;
  const CONS_VOTER_BPM_MAX = 220;
  function _consVoterOk(pks, fs) {
    if (!pks || pks.length === 0) return false; // placed nothing ⇒ certifies nothing
    if (pks.length < CONS_VOTER_MIN_PEAKS || !(fs > 0)) return true; // no interval ⇒ no cadence to refuse
    const dd = [];
    for (let k = 1; k < pks.length; k++) dd.push(pks[k] - pks[k - 1]);
    const md = median(dd);
    if (!(md > 0)) return false;
    const bpm = (60 * fs) / md;
    return bpm >= CONS_VOTER_BPM_MIN && bpm <= CONS_VOTER_BPM_MAX;
  }
  function consensusBeats(perChannel, refIdx, fs) {
    const nCh = perChannel.length;
    const refBp = perChannel[refIdx].bp;
    const voter = perChannel.map((pc) => _consVoterOk(pc && pc.peaks, fs));
    let nVoters = 0,
      lastVoter = -1;
    for (let c = 0; c < voter.length; c++)
      if (voter[c]) {
        nVoters++;
        lastVoter = c;
      }
    /* NO VOTER AT ALL ⇒ NO BEAT POPULATION. An all-zero or railed record places a few spurious
       peaks on every column, and the old code reached the honest answer the long way: each cluster
       carried one channel, so the 1-of-N drop emptied the spine. Passing the reference channel's
       own peaks through here would publish beats that record never had, so this path answers with
       the same empty spine and says no vote ran. */
    if (nVoters === 0) return { peaks: [], feet: [], agree: [], clusters: [], nDropped: 0, kept33: 0, kept22: 0, singleChannel: true, nVoters: 0 };
    // single channel (companion LEDs unavailable), or one voter → no consensus possible: pass that
    // channel's own beats through, agreement unknown (null ⇒ ribbon hidden). The reference is the
    // best-SNR pick, which on a record with ONE plausible column can be a column that placed no
    // cadence at all, so the voter is the only honest source here.
    if (nCh < 2 || nVoters < 2) {
      const src = voter[refIdx] ? refIdx : lastVoter;
      const pk = perChannel[src].peaks.slice();
      return {
        peaks: pk,
        feet: perChannel[src].feet.slice(),
        agree: pk.map(() => null),
        clusters: pk.map((s) => ({ s, nAgree: 1 })),
        nDropped: 0,
        kept33: 0,
        kept22: 0,
        singleChannel: true,
        nVoters
      };
    }
    const tol = Math.max(1, Math.round(0.05 * fs)); // ±50 ms agreement window
    const ev = [];
    for (let c = 0; c < nCh; c++) {
      if (!voter[c]) continue; // a non-voter certifies nothing, so its peaks raise no agreement
      const pks = perChannel[c].peaks;
      for (let k = 0; k < pks.length; k++) ev.push({ s: pks[k], c });
    }
    ev.sort((a, b) => a.s - b.s);
    // cluster events within ±tol — one heartbeat's peaks across channels fall inside tol;
    // the next beat is ≥ refr(0.3 s) away, so a tol(50 ms) window cleanly splits heartbeats.
    const rawPeaks = [],
      rawAgree = [],
      rawN = [],
      clusters = [];
    let nDropped = 0;
    let i = 0;
    while (i < ev.length) {
      const chans = {};
      const ss = [];
      let j = i;
      chans[ev[j].c] = 1;
      ss.push(ev[j].s);
      j++;
      // CHAIN by gap: extend while consecutive events are within tol. One heartbeat's peaks
      // across channels form a chain ≤ tol wide; the next beat is ≥ refr(0.3 s) away, so a beat
      // whose 3 channel-peaks spread slightly (localisation noise) stays ONE cluster instead of
      // boundary-splitting into a spurious 1/3 drop.
      while (j < ev.length && ev[j].s - ev[j - 1].s <= tol) {
        chans[ev[j].c] = 1;
        ss.push(ev[j].s);
        j++;
      }
      const nAgree = Object.keys(chans).length;
      const cs = Math.round(median(ss));
      clusters.push({ s: cs, nAgree });
      if (nAgree >= 2) {
        rawPeaks.push(cs);
        /* A3 — THE DENOMINATOR IS THE VOTER COUNT, NOT THE COLUMN COUNT. `nAgree / nCh` published
           2/3 = 67 for a beat both live LEDs certified beside one dead column, and 67 EQUALS the
           epoch gate's floor, so a unanimous pair sat on the pass/fail line. Over the voters the
           same beat reads 2/2 = 100, and the tie is gone. */
        rawAgree.push(nAgree / nVoters);
        rawN.push(nAgree);
      } else nDropped++;
      i = j;
    }
    // enforce refractory on the merged spine (a boundary split could double a beat)
    const refr = Math.round(fs * 0.3);
    const peaks = [],
      agree = [],
      nAgreeKept = [];
    for (let k = 0; k < rawPeaks.length; k++) {
      if (peaks.length && rawPeaks[k] - peaks[peaks.length - 1] < refr) {
        if (refBp[rawPeaks[k]] > refBp[peaks[peaks.length - 1]]) {
          peaks[peaks.length - 1] = rawPeaks[k];
          agree[agree.length - 1] = rawAgree[k];
          nAgreeKept[nAgreeKept.length - 1] = rawN[k];
        }
      } else {
        peaks.push(rawPeaks[k]);
        agree.push(rawAgree[k]);
        nAgreeKept.push(rawN[k]);
      }
    }
    /* A7 — COUNT THE KEPT BEATS AFTER THE MERGE. The counters ran inside the cluster loop, so a
       boundary split that this merge then folded into ONE beat was counted TWICE, and
       `ledAgree3of3Pct` read a share over a population no field publishes. The merge is also where a
       2-of-3 cluster can replace a 3-of-3 one, which the old order could not see. */
    let kept33 = 0,
      kept22 = 0;
    for (let k = 0; k < nAgreeKept.length; k++) {
      if (nAgreeKept[k] >= 3) kept33++;
      else kept22++;
    }
    let T = Math.round(fs * 0.85);
    if (peaks.length > 2) {
      const dd = [];
      for (let k = 1; k < peaks.length; k++) dd.push(peaks[k] - peaks[k - 1]);
      const md = median(dd);
      if (md > 0) T = Math.round(md);
    }
    const feet = refineFeet(refBp, peaks, T);
    return { peaks, feet, agree, clusters, nDropped, kept33, kept22, singleChannel: false, nVoters };
  }
  /* §∅ — AN ABSENCE REACHES ITS OWN WINDOW, NEVER THE WHOLE TAIL. NaN is the fleet's absence form
     inside a typed array (`new Float64Array(M).fill(NaN)`), so a non-finite sample is reachable
     here. A single running sum cannot recover from one: once `s` is NaN, `s -= x[i - w]` keeps it
     NaN for every later sample, so one absent sample erased every average after it. Count the
     absent samples in the window and keep the sum over the finite ones. A window that holds an
     absence reports NaN — the honest refusal, and the one the §∅ ruling asks for, because such a
     window no longer describes one continuous stretch. Every later window recovers. Over input
     with no absence the arithmetic is unchanged, sample for sample. */
  function movavg(x, w) {
    const y = new Float32Array(x.length);
    let s = 0,
      gaps = 0;
    for (let i = 0; i < x.length; i++) {
      if (Number.isFinite(x[i])) s += x[i];
      else gaps++;
      if (i >= w) {
        if (Number.isFinite(x[i - w])) s -= x[i - w];
        else gaps--;
      }
      y[i] = gaps > 0 ? NaN : s / Math.min(i + 1, w);
    }
    return y;
  }
  function _localMax(a, i0, i1) {
    let m = -Infinity;
    for (let i = i0; i < i1; i++) if (a[i] > m) m = a[i];
    return m;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PER-BEAT SQI  — template correlation × amplitude × motion gate
  // ════════════════════════════════════════════════════════════════════════
  // `regular` (OPTIONAL, added LAST for back-compat per CLAUDE.md §🧪) is the single-channel
  // cadence axis — consulted ONLY where the LED agreement axis is unavailable, never in addition
  // to it, so a 3-LED session's SQI is byte-unchanged.
  /* ∅ A BEAT NO INERTIAL SAMPLE REACHED IS NOT A STILL BEAT (PQ-1, Tern batch 176 S1). `motionAt`
     answers a numeric 0 for a cell the gyro and the accelerometer never covered, and `motFactor`
     then reads that 0 as PERFECT STILLNESS: a 600 s inertial blank gave every beat inside it the
     full motion credit, so the record published `meanSQI 1`, `motionRejectedPct 0` and
     `analyzablePct 100` — the same three numbers as full coverage. The motion axis is one of three
     multiplicative axes of this score, so a beat whose axis was never measured HAS NO SCORE: it
     answers `null`, and the record counts it. `motionCoveredAt` is OPTIONAL and comes last, so a
     caller with no inertial stream (the O2Ring finger site) keeps today's numbers byte-for-byte —
     the whole-record absence already refuses with its own reason at `motionRejectedPctReason`. */
  function beatSQI(bp, peaks, fs, motionAt, agree, regular, motionCoveredAt) {
    const n = peaks.length;
    if (!n) return [];
    const pre = Math.round(fs * 0.2),
      post = Math.round(fs * 0.45),
      L = pre + post;
    // build amplitude-normalised beats around peaks
    const beats = [];
    for (let k = 0; k < n; k++) {
      const p = peaks[k];
      const seg = new Float32Array(L);
      let ok = true;
      for (let j = 0; j < L; j++) {
        const idx = p - pre + j;
        if (idx < 0 || idx >= bp.length) {
          ok = false;
          break;
        }
        seg[j] = bp[idx];
      }
      beats.push(ok ? seg : null);
    }
    // template = median across valid beats (normalised)
    const norm = (b) => {
      if (!b) return null;
      const mn = Math.min.apply(null, b),
        mx = Math.max.apply(null, b);
      const r = mx - mn || 1;
      const o = new Float32Array(b.length);
      for (let j = 0; j < b.length; j++) o[j] = (b[j] - mn) / r;
      return o;
    };
    const nb = /** @type {Float32Array[]} */ (beats.map(norm).filter(Boolean));
    const tmpl = new Float32Array(L);
    if (nb.length) {
      for (let j = 0; j < L; j++) {
        const col = [];
        for (const b of nb) col.push(b[j]);
        tmpl[j] = median(col);
      }
    }
    const sqi = [];
    for (let k = 0; k < n; k++) {
      const b = norm(beats[k]);
      let corr = 0;
      if (b) {
        corr = pearson(b, tmpl);
      }
      // The coverage question comes FIRST: `motionAt` cannot tell a measured 0 from an unreached cell.
      if (motionCoveredAt && !motionCoveredAt(peaks[k])) {
        sqi.push(null);
        continue;
      }
      const mot = motionAt ? motionAt(peaks[k]) : 0; // 0..1 motion index at beat
      const motFactor = 1 - Math.min(1, mot); // high motion → low conf
      let q = Math.max(0, corr) * (0.4 + 0.6 * motFactor);
      // §5: fold the 3-LED consensus agreement as a multiplicative axis — a 2/3 beat is
      // down-weighted vs a 3/3 beat (1/3 beats were already dropped in consensus). A
      // single-channel session has agree[k]==null → no LED axis (unchanged, back-compat).
      if (agree && agree[k] != null) {
        q *= 0.5 + 0.5 * agree[k];
      } // 2/3→0.83×, 3/3→1.0×
      else if (regular && regular[k] != null) {
        q *= regular[k];
      } // single-channel: cadence corroboration stands in for the absent vote (§4)
      sqi.push(Math.max(0, Math.min(1, q)));
    }
    return sqi;
  }
  // ════════════════════════════════════════════════════════════════════════
  //  SINGLE-CHANNEL CONFIDENCE AXIS (PPGDEX-O2RING-FINGER-SITE §4)
  //  With ONE LED there is no 2-of-3 vote, so beatSQI's multiplicative agreement axis has nothing
  //  to carry. Do NOT fabricate a second detector. The honest substitute is the beat's own
  //  INTER-BEAT REGULARITY: a beat whose flanking intervals sit near the local median PPI is
  //  corroborated by cadence, while a halved or doubled interval is exactly where a single-channel
  //  optical detector fails (a missed beat, or a dicrotic notch double-counted as a second systole
  //  — the failure mode PPGDEX-OPTICAL-DETECTOR-AND-SIGMA-REDERIVE §1 found doubling whole nights).
  //  The MIN of the two flanking deviations is deliberate: a spurious beat splits one interval into
  //  two short ones, so BOTH its flanks deviate and it is penalised, while the genuine beats either
  //  side keep one good flank each and are not punished for their neighbour's error.
  //  This axis is strictly weaker than a real vote and is scored as such — it floors at 0.6 and is
  //  never a free 1.0 — which is why finger morphology enters at `experimental` (§5) rather than
  //  inheriting the wrist site's `emerging`.
  //  → per-beat multiplier in [0.6, 1], or null where cadence is unknowable (too few beats).
  function beatRegularity(peaks, fs) {
    const n = peaks.length;
    if (n < 4) return peaks.map(() => null); // no local cadence to judge against — unknown, NOT perfect
    const iv = [];
    for (let k = 1; k < n; k++) iv.push(peaks[k] - peaks[k - 1]);
    const med = median(iv);
    if (!(med > 0)) return peaks.map(() => null);
    const out = [];
    for (let k = 0; k < n; k++) {
      const devs = [];
      if (k > 0) devs.push(Math.abs(iv[k - 1] - med) / med);
      if (k < n - 1) devs.push(Math.abs(iv[k] - med) / med);
      const d = devs.length ? Math.min.apply(null, devs) : 1;
      // 0 % deviation → 1.0 · ≥50 % (a halved/doubled interval) → the 0.6 floor
      out.push(Math.max(0.6, 1 - Math.min(1, d / 0.5) * 0.4));
    }
    return out;
  }

  // ── SENTINEL GAPS vs THE FILTER (PPGDEX-O2RING-FINGER-SITE §3) ──
  //  A rejected sentinel is known-invalid, so it must not reach the biquad AS AN AMPLITUDE — left in,
  //  156 is a step away from the local trend and rings the filter around every gap. But a biquad has
  //  no concept of "missing": some number must occupy the slot. We hold the last good sample (a
  //  zero-order hold — the least inventive choice available; explicitly NOT a median filter and NOT
  //  interpolation, both of which invent a trajectory the device never reported).
  //  The honesty guarantee is NOT in this substitution — it is that no REPORTED measurement rests on
  //  it: `gapBeats` below drops every beat whose foot→peak span touches a gap, so a held sample can
  //  shape a filter tail but can never produce a PPI, an HRV interval, or a morphology fiducial.
  //  The held values are never surfaced and never exported.
  function holdOverGaps(x, gap) {
    const y = Float32Array.from(x);
    let last = null;
    for (let i = 0; i < y.length; i++) {
      if (!gap[i]) {
        last = y[i];
        continue;
      }
      if (last !== null) y[i] = last;
    }
    // leading gaps have no prior good sample — backfill from the first good one so the array is
    // finite; those beats are dropped by gapBeats anyway.
    if (gap[0]) {
      let first = null;
      for (let i = 0; i < y.length && first === null; i++) if (!gap[i]) first = y[i];
      for (let i = 0; i < y.length && gap[i]; i++) y[i] = first !== null ? first : 0;
    }
    return y;
  }
  // Indices of beats whose defining span [foot−2, peak+2] overlaps ANY rejected sentinel sample.
  // Those beats' timing rests on held values, so they are dropped rather than reported.
  // ── TIME-DISCONTINUITY INTERVALS (O2RING-PPG-GAP §2) ────────────────────────────────────────────
  //  `rec.gap` above is the SENTINEL mask — samples the device marked invalid. It says nothing about
  //  MISSING TIME, and until the capture host learned to record honest gaps there was none to find:
  //  the O2Ring's synthesized grid was contiguous by construction, so a lost BLE frame silently
  //  COMPRESSED the record instead of leaving a hole.
  //
  //  Now that the host advances the grid across a loss, `relSec` can genuinely jump — and an interval
  //  spanning that jump is NOT a measurement. Real time passed with no signal, so one or more beats
  //  may simply be absent; the foot-to-foot difference across the hole is the sum of an unknown number
  //  of true intervals. Left in, it reads as a large beat-to-beat excursion and INFLATES rMSSD — the
  //  exact fabrication the honest gap exists to prevent (measured: correcting a night's gaps without
  //  this exclusion moved rMSSD 59.9 → 70.9 ms, i.e. the wrong way).
  //
  //  So: drop the interval, never fill it — the same discipline as a 1-of-3 beat and a sentinel beat.
  //  Returns a boolean per INTERVAL i (between feet[i] and feet[i+1]), true when it straddles a jump.
  //  A step is a jump when it exceeds TIME_GAP_STEPS sample periods. Two is deliberately loose: a real
  //  loss is ≥ 5 samples (the host's 40 ms floor), while a healthy stream's steps are uniform to well
  //  under one period (Verity sensor-ns spread is ±370 ns on a 5.67 ms step), so nothing legitimate
  //  lands in between. O(n + beats) via a prefix count — no per-interval rescan.
  /* MULTINIGHT-CORPUS-FINDINGS §2 — the successive-difference dispersion of an interval series
     exceeds its overall dispersion. rMSSD measures the beat-to-beat change, sdnnRobust the spread
     those beats live in, so rMSSD > sdnnRobust means that consecutive intervals swing further than
     the distribution they are drawn from.
     #19018 (Tern #19037, #19776) — TWO CAUSES GIVE THIS ORDER, AND THE TEST CANNOT TELL WHICH. A
     detector that emits short/long pairs (intermittent dicrotic-notch locking) gives it. Fast
     breathing at a slow heart rate gives it too: clean synthetic records at 45 to 60 bpm with 15 to
     20 breaths per minute read rMSSD above sdnnRobust with no detector error. The comment here said
     that the order is impossible for a heart; that was wrong. The flag thus means "the short-term
     value is not certain", and never "an artifact". A second LED does not decide it: noise that the
     LEDs share reads as agreement (measured on synthetic records, #19776).

     Compared against `sdnnRobust` rather than `sdnn` on purpose: whole-record `sdnn` runs high on
     optical through SDANN/baseline-wander inflation, which would mask the very violation this
     looks for. Returns FALSE when either input is absent — a record too short for the robust
     median gets no verdict, because an absent comparand is not evidence of good shape. Pure, so
     the gate is testable without driving the whole analyze pipeline. */
  function hrvShapeViolates(rmssdMs, sdnnRobustMs) {
    if (rmssdMs == null || sdnnRobustMs == null) return false;
    if (!isFinite(rmssdMs) || !isFinite(sdnnRobustMs) || sdnnRobustMs <= 0) return false;
    return rmssdMs > sdnnRobustMs;
  }

  const TIME_GAP_STEPS = 2;
  function intervalsSpanningTimeGap(relSec, fs, feet, nIntervals) {
    const out = new Array(nIntervals).fill(false);
    if (!relSec || !feet || feet.length < 2 || !(fs > 0)) return out;
    const n = relSec.length;
    const maxStep = (TIME_GAP_STEPS * 1) / fs;
    // prefix[i] = number of discontinuities at or before sample i
    const prefix = new Int32Array(n);
    let run = 0;
    for (let i = 1; i < n; i++) {
      if (relSec[i] - relSec[i - 1] > maxStep) run++;
      prefix[i] = run;
    }
    if (run === 0) return out; // fast path: no jumps anywhere (every pre-fix file, and every Verity file)
    for (let k = 0; k < nIntervals; k++) {
      const a = feet[k],
        b = feet[k + 1];
      if (a == null || b == null) continue;
      const i0 = Math.max(0, Math.min(n - 1, Math.floor(a)));
      const i1 = Math.max(0, Math.min(n - 1, Math.ceil(b)));
      if (i1 > i0 && prefix[i1] > prefix[i0]) out[k] = true;
    }
    return out;
  }

  /* recording.coverage for a PPG recording — INTEGRATOR-GAP-AWARE-OVERLAP part 2.
     The SAME discontinuities `intervalsSpanningTimeGap` drops intervals across are the recording's
     session boundaries — a `relSec` jump is real time in which no signal arrived. That function
     answers "is THIS beat interval untrustworthy"; this one answers "where was this node actually
     recording", which is what a fusion denominator needs. One threshold (`TIME_GAP_STEPS`) governs
     both, deliberately: a hole big enough to invalidate an interval is a hole big enough to leave out
     of the recorded time, and two constants would eventually disagree.

     Verity is the worst offender in the corpus — 24 segments in a single night against the H10's 3 —
     and PpgDex declared none of them. Null when the stream is contiguous (every pre-capture-host file
     and every clean Verity file), so a clean export stays byte-identical. */
  function ppgCoverage(rec) {
    if (!rec || rec.t0Ms == null || !isFinite(rec.t0Ms)) return null;
    const relSec = rec.relSec,
      fs = rec.fs;
    if (!relSec || !relSec.length || !(fs > 0)) return null;
    const n = relSec.length,
      maxStep = TIME_GAP_STEPS / fs,
      base = relSec[0];
    const segs = [];
    let segStart = 0; // rel seconds from the first sample
    for (let i = 1; i < n; i++) {
      if (relSec[i] - relSec[i - 1] > maxStep) {
        segs.push([rec.t0Ms + segStart * 1000, rec.t0Ms + (relSec[i - 1] - base) * 1000]);
        segStart = relSec[i] - base;
      }
    }
    if (!segs.length) return null; // fast path: contiguous ⇒ no claim to make
    segs.push([rec.t0Ms + segStart * 1000, rec.t0Ms + (relSec[n - 1] - base) * 1000]);
    return typeof DexExport !== 'undefined' && DexExport && DexExport.coverageFromSegments ? DexExport.coverageFromSegments(segs, { source: 'ble-dropout' }) : null;
  }

  // FOOT-ANCHORED, not foot→peak-spanning (O2RING-PPG-GAP §3). The old window ran the WHOLE upstroke,
  // `[min(foot,peak)−2, max(foot,peak)+2]` — 12–25 samples at 125.7 Hz — so a sentinel ANYWHERE in the
  // systolic rise condemned the beat. On a real O2Ring night (2026-07-20, finger, paired H10 ECG) the
  // wide window deleted 727 of ~3350 detected beats over 63 min and drove a 34.2 % correctRR fill rate;
  // the foot-anchored window below dropped that to 12 % with ZERO beats lost — validated against paired
  // chest ECG (see the brief). What actually rests on held samples is the TIMING POINT, and for PPI that
  // is the foot alone: the intersecting-tangent crossing is built from the trough and the steepest rise
  // around it and reads nothing near the peak. A sentinel by the peak can spoil MORPHOLOGY (graded
  // separately, per-site) but cannot move the foot. So gate on a tight window about the foot.
  // ±3 samples (~24 ms) is deliberate: it covers the tangent's own support without reaching the peak.
  // Do NOT widen past ±5 — retention falls off a cliff (≈77 % at ±10) for no honesty gain.
  const GAP_FOOT_SPAN = 3;
  function gapBeats(peaks, feet, gap) {
    const bad = new Set();
    for (let k = 0; k < peaks.length; k++) {
      const p = peaks[k];
      const f = feet && feet[k] != null ? Math.floor(feet[k]) : p;
      const lo = Math.max(0, f - GAP_FOOT_SPAN),
        hi = Math.min(gap.length - 1, f + GAP_FOOT_SPAN);
      for (let i = lo; i <= hi; i++)
        if (gap[i]) {
          bad.add(k);
          break;
        }
    }
    return bad;
  }
  /* The same question for `rec.stepAbsent` (PG-1). A gap spoils the foot alone, because the foot is
     read from the values. An absent time spoils each point that takes a time from `relSec`, so the
     peak is asked too. */
  function stepAbsentBeats(peaks, feet, mask) {
    const bad = gapBeats(peaks, feet, mask);
    for (const k of gapBeats(peaks, null, mask)) bad.add(k);
    return bad;
  }

  function pearson(a, b) {
    const n = Math.min(a.length, b.length);
    const ma = mean(a),
      mb = mean(b);
    let sa = 0,
      sb = 0,
      sab = 0;
    for (let i = 0; i < n; i++) {
      const da = a[i] - ma,
        db = b[i] - mb;
      sa += da * da;
      sb += db * db;
      sab += da * db;
    }
    const den = Math.sqrt(sa * sb) || 1e-9;
    return sab / den;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PER-SECOND ARTIFACT CONFIDENCE  (TCH-FUSED-ROBUST-HAT-2026-07-14)
  //  CODE-IDENTICAL MIRROR of ECGDSP.beatConfidence — identical once comments are stripped (2135
  //  chars each, measured 2026-09-17), NOT byte-for-byte: the comment blocks differ, so the raw
  //  bodies are 2708 here against 3122 there. The old wording said "byte-for-byte", which a reader
  //  can check and find false. Gated by `beatConfidence mirror` in tests/dex-tests.js.
  //  ⚠️ THE TWO COPIES ARE DELIBERATE AND NEITHER IS REDUNDANT — see that gate's message.
  //  signal-agnostic (feet/beats + per-beat SQI →
  //  per-second trust c = density_trust × quality_trust, AND-ed via min for AF-safety). For the
  //  Verity corner it catches any residual PPG over-detection (e.g. diastolic-notch doubling the
  //  optical-refractory fix leaves) exactly as it catches the ECG spurious-QRS burst: a window that
  //  is BOTH a beat-density upper-outlier (vs the record's own median) AND SQI-depressed (below the
  //  record's own median SQI) → c→0; high rate with clean beats (real tachycardia) keeps SQI high →
  //  c=1. Self-calibrating; only universal constants. peaks: foot/beat sample indices · sqi: beatSQI.
  // ════════════════════════════════════════════════════════════════════════
  function beatConfidence(peaks, sqi, fs, t0Ms, winSec, beatMs) {
    winSec = winSec || 60;
    const n = peaks.length;
    /* The out-of-band marks the §∅ note below describes are OWN PROPERTIES on the returned Map, so
       the per-second weights and the calibration verdict travel together without a wrapper object
       that every caller would have to unpack. The cast states them; the Map itself is unchanged. */
    const out =
      /** @type {Map<number, any> & { nBeats: number, nSqi: number, nQBelow: number, sqiMedian: number|null, sqiSource: string|null, calibrated: boolean, axis: string|null, axisReason: string|null, reason: string|null }} */ (
        new Map()
      );
    /* ∅ AN ABSENT RECORDING START IS NOT SECOND ZERO. The old spelling read an absent `t0Ms` as
       the epoch, so every key became an OFFSET from the first sample while the contract above calls
       these keys absolute seconds (residue
       2026-11-26-ecgdex-beat-confidence-start-absent-reads-as-zero). The keys keep that base,
       because 0 is the only base available and the node's own join already uses it — CLAUDE.md §∅
       annotates reduced coverage and refuses only a discontinuity. The difference travels OUT OF
       BAND instead: `axis` reads `device-offset`, and `axisReason` names it, so a consumer that
       joins these keys to an absolute per-second series can refuse. A handed-in `beatMs` carries
       absolute times of its own, so it reports `host` whatever the start says. */
    const _t0OK = Number.isFinite(t0Ms);
    const t0 = _t0OK ? t0Ms : 0;
    /* ∅ ONE AXIS, OR A REFUSAL — NEVER A SILENT PER-BEAT FALLBACK. `beatMs` carries the caller's
       absolute wall-clock ms for every beat, so a consumer that keys its own per-second series on
       the host-disciplined axis (CLAUDE.md §🔒.7, `DexClock.hostAxis`) hands that axis in and
       these keys match it. Omit it and the keys ride the device clock, which is what every earlier
       caller already received. A `beatMs` of the wrong length, or one carrying a single non-finite
       entry, REFUSES with an empty map: a per-beat fallback to `peaks[k] / fs` would mix two clocks
       inside one key set, and a consumer cannot tell a mixed key set from a matching one. `axis`
       reports which clock the keys ride, out of band, beside the other marks. */
    let _bmOK = beatMs != null && beatMs.length === n;
    if (_bmOK) {
      for (let k = 0; k < n; k++) {
        if (!Number.isFinite(beatMs[k])) _bmOK = false;
      }
    }
    const _bm = _bmOK ? beatMs : null;
    const _axisName = _bm ? 'host' : _t0OK ? 'device' : 'device-offset';
    const _axisWhy = _axisName === 'device-offset' ? 'the recording start is absent — these keys are offsets from the first sample, not absolute seconds' : null;
    if (beatMs != null && !_bmOK) {
      out.nBeats = n;
      out.nSqi = 0;
      out.sqiMedian = null;
      out.sqiSource = null;
      out.calibrated = false;
      out.axis = 'refused';
      out.axisReason = null;
      out.reason = 'the per-beat time axis is absent or non-finite — these keys would mix two clocks, so the map refuses';
      return out;
    }
    const secAbs = (k) => Math.floor((_bm ? _bm[k] : t0 + (peaks[k] / fs) * 1000) / 1000);
    /* ∅ A TRUST OF 1 IS A MEASUREMENT, AND THESE THREE ARMS NEVER MEASURED IT. The statistic
       calibrates against the RECORD'S OWN medians, so it reports perfect trust in three cases that
       look identical to a clean record from the outside: under 20 beats (no calibration at all), no
       per-beat SQI (the quality cue reads a substituted 1 for every beat), and an SQI with no spread
       (every window sits AT the median, so `sQ` is 0 — a uniformly ZERO SQI reads as uniformly
       fine). The returned values stay as they are, because 1 is the only safe weight for a beat
       nobody examined. Validity travels OUT OF BAND instead — CLAUDE.md §∅, "a consumer cannot null
       what it cannot distinguish" — as own properties on the Map. The ECGDex copy carries the same
       code byte-for-byte, and the suite compares the two bodies. */
    if (n < 20) {
      for (let k = 0; k < n; k++) out.set(secAbs(k), 1);
      out.nBeats = n;
      out.nSqi = 0;
      out.sqiMedian = null;
      out.sqiSource = null;
      out.calibrated = false;
      out.axis = _axisName;
      out.axisReason = _axisWhy;
      out.reason = 'fewer than 20 beats — the trust statistic was never calibrated, so every second reads 1 by default';
      return out;
    } // too short to calibrate
    const s0 = secAbs(0),
      s1 = secAbs(n - 1),
      S = s1 - s0 + 1;
    if (S < 1) {
      out.nBeats = n;
      out.nSqi = 0;
      out.sqiMedian = null;
      out.sqiSource = null;
      out.calibrated = false;
      out.axis = _axisName;
      out.axisReason = _axisWhy;
      out.reason = 'the peak series spans under one second — there is no window to calibrate over';
      return out;
    }
    const cnt = new Float64Array(S),
      qsum = new Float64Array(S);
    let nSqi = 0;
    for (let k = 0; k < n; k++) {
      const s = secAbs(k) - s0;
      if (s >= 0 && s < S) {
        cnt[s]++;
        /* The `: 1` substitutes a PERFECT quality for a beat that reported none. It stays, because
           the window mean needs a number, and `nSqi` counts how many of them were real. */
        const _hasQ = !!sqi && Number.isFinite(sqi[k]);
        if (_hasQ) nSqi++;
        qsum[s] += _hasQ ? sqi[k] : 1;
      }
    }
    const half = Math.max(1, Math.round(winSec / 2));
    const winCnt = new Float64Array(S),
      winSqi = new Float64Array(S);
    let cAcc = 0,
      qAcc = 0,
      lo = 0,
      hi = -1;
    for (let i = 0; i < S; i++) {
      const a = Math.max(0, i - half),
        b = Math.min(S - 1, i + half);
      while (hi < b) {
        hi++;
        cAcc += cnt[hi];
        qAcc += qsum[hi];
      }
      while (lo < a) {
        cAcc -= cnt[lo];
        qAcc -= qsum[lo];
        lo++;
      }
      winCnt[i] = cAcc;
      winSqi[i] = cAcc > 0 ? qAcc / cAcc : 0;
    }
    const active = [];
    for (let i = 0; i < S; i++) if (winCnt[i] > 0) active.push(i);
    const medOf = (idx) => {
      const a = idx.map((i) => winCnt[i]).sort((x, y) => x - y),
        m = a.length;
      return m ? (m % 2 ? a[(m - 1) / 2] : (a[m / 2 - 1] + a[m / 2]) / 2) : 0;
    };
    const medQ = (idx) => {
      const a = idx.map((i) => winSqi[i]).sort((x, y) => x - y),
        m = a.length;
      return m ? (m % 2 ? a[(m - 1) / 2] : (a[m / 2 - 1] + a[m / 2]) / 2) : 0;
    };
    const cMed = medOf(active),
      qMed = medQ(active);
    const cAbs = active.map((i) => Math.abs(winCnt[i] - cMed)).sort((x, y) => x - y);
    const qAbs = active.map((i) => Math.abs(winSqi[i] - qMed)).sort((x, y) => x - y);
    const madC = 1.4826 * (cAbs.length ? cAbs[cAbs.length >> 1] : 0) || 1;
    const madQ = 1.4826 * (qAbs.length ? qAbs[qAbs.length >> 1] : 0) || 1e-6;
    const C = 6; // universal redescending cut (Tukey-style)
    const trust = (z) => (z <= 0 ? 1 : z >= C ? 0 : (1 - (z / C) * (z / C)) * (1 - (z / C) * (z / C)));
    for (let i = 0; i < S; i++) {
      if (winCnt[i] <= 0) continue;
      const sD = Math.max(0, (winCnt[i] - cMed) / madC); // density upper-outlier suspicion
      const sQ = Math.max(0, (qMed - winSqi[i]) / madQ); // SQI-depressed-below-median suspicion
      out.set(s0 + i, trust(Math.min(sD, sQ))); // AF-safe AND: both cues must fire
    }
    /* The out-of-band verdict on the quality cue. `sQ` rises only where a window's mean SQI sits
       BELOW the record's own median, so the cue's whole reach is the windows under `qMed`. With none
       of them the AND holds `min(sD, sQ)` at 0 and every second reads 1, whatever the density cue
       saw. Counting them IS that reach — a MAD proxy is not: a 15 min burst in an 8 h night leaves
       the MEDIAN deviation at 0 while the cue fires hard on the burst windows (measured
       2026-11-15 against the differential HRV group's injected-burst night). */
    /* ∅ AND A FLAT SQI MUST NOT READ AS SPREAD. The window mean is a RUNNING add/subtract, so a
       record whose per-beat SQI never varies still lands windows a few ulps apart: a flat 0.7 over
       120 beats measures nQBelow 58 of 120 with qMed 0.7000000000000004 (measured 2026-11-16), and
       `calibrated` then reads TRUE over a cue that has nothing it can suspect. The margin is
       pre-stated: nine orders below any SQI difference a sensor resolves, and far above the residue
       of a few hundred accumulations. It moves no trust value — `sQ` is already ~0 here — only the
       verdict that says whether the cue was calibrated at all. */
    const _Q_EPS = 1e-9;
    let nQBelow = 0;
    for (const _qi of active) if (winSqi[_qi] < qMed - _Q_EPS) nQBelow++;
    out.nBeats = n;
    out.nSqi = nSqi;
    out.nQBelow = nQBelow;
    out.sqiMedian = nSqi ? qMed : null;
    out.sqiSource = nSqi === 0 ? 'absent' : nSqi < n ? 'partial' : 'per-beat';
    out.calibrated = nSqi > 0 && nQBelow > 0;
    out.axis = _axisName;
    out.axisReason = _axisWhy;
    out.reason = out.calibrated
      ? null
      : nSqi === 0
        ? 'no per-beat SQI reached the trust statistic — the quality cue never fired, so every second reads 1'
        : 'no window sits below the median SQI in this record — the quality cue has nothing it can suspect';
    return out;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PPI + correction (Malik-style) and HRV suite
  // ════════════════════════════════════════════════════════════════════════
  // Foot-spine displacement margin, in PERCENTAGE POINTS of correctRR() correction rate. The peak spine
  // replaces the (preferred) foot spine ONLY when it needs at least this much LESS Malik repair.
  //
  // Why the correction rate and not a "do the two medians agree" threshold: an agreement test detects
  // only THAT the halves disagree, never WHICH one is right — and both directions occur in the real
  // corpus (2026-06-30 needs peaks, 2026-06-15 needs feet, and both look like "disagreement"). An
  // agreement cutoff therefore has to be wrong on one of them; a 0.90 cutoff duly regressed 2026-06-15
  // (correct feet at 49.1 bpm → wrong peaks at 57.5). The correction rate is a PHYSIOLOGICAL arbiter
  // instead: correctRR rejects impossible/outlier intervals, so a coherent beat series needs few repairs
  // while a doubled/corrupted one needs many. Measured on the real trio corpus the separation is stark —
  // the good half needs 1–29% correction, the corrupted half 43–98%.
  //
  // The MARGIN (not a bare `<`) protects clean records: there both spines need the SAME repair (3.6% vs
  // 3.6%), and a hair's-width float difference must not flip the spine and churn the committed fixture.
  // 10 pp is far below the observed corrupted-vs-good gap (≥ 35 pp) and far above clean-record noise (0 pp).
  const PPI_SPINE_MARGIN_PP = 10;
  function buildPPI(footSec) {
    const rr = [],
      tt = [];
    for (let i = 1; i < footSec.length; i++) {
      const d = (footSec[i] - footSec[i - 1]) * 1000;
      rr.push(d);
      tt.push(footSec[i]);
    }
    return { rr, tt };
  }
  function correctRR(rr, tt) {
    // reject physiologically impossible + local-median outliers; interpolate.
    // Gate against a robust running median of ACCEPTED intervals (not the
    // immediately-previous value, which can itself be a false detection and
    // cascade the whole series to a constant).
    const out = [],
      ot = [],
      flags = [],
      keptIdx = []; // input index of each kept element — the bridge from `flags`'s frame to `nn`'s
    let nCorr = 0;
    // robust global baseline from in-range intervals
    const inRange = rr.filter((v) => v >= 300 && v <= 2000);
    const globalMed = inRange.length ? median(inRange) : 800;
    const accepted = []; // recent accepted intervals (window)
    const localRef = () => (accepted.length ? median(accepted.slice(-7)) : globalMed);
    // PPI artifact threshold, deliberately looser than the 0.20 Malik rule ECGDex/
    // PulseDex apply to ECG/RR: optical pulse-arrival-time jitter is larger than
    // R-peak jitter, so 0.20 would over-reject clean PPG beats. Per-signal by
    // design (WP-D audit / DEX-DSP-AUDIT-BEATS-ARTIFACT.md), not accidental drift.
    const PPI_ECTOPY_THR = 0.3;
    /* ── THE REFERENCE MUST BE ABLE TO RE-LOCK (PPGDEX-CORRECTRR-LOCKIN, 2026-08-13) ──────────────
       Only an ACCEPTED interval updates `accepted`, and a rejected one is replaced by the reference
       itself. That is a FEEDBACK LOOP: if `ref` ever drifts — one motion burst is enough — every
       CORRECT interval can sit outside the 30 % band, so it is rejected, replaced by the stale ref,
       and `accepted` never gains a true value. The reference then cannot recover and the series
       emits a CONSTANT for as long as the condition holds.

       Measured on the real corpus: a 25-minute run locked at 786 ms while the true interval was
       1143 ms — 1143/786 = 1.454, and the epochs reported 76 bpm against ECG's 52.4 and the ring's
       52, with rmssd and sdnn rounding to 0 because every value was the same substitute. It affects
       ~2.6 % of epochs across 29 of 49 nights, and PpgDex is the outlier in 98 % of three-way
       adjudicated disagreements.

       THE FIX IS TO NOTICE THE LOOP, NOT TO WIDEN THE BAND. A long run of consecutive rejections is
       evidence about the REFERENCE, not about the data: real ectopy is sporadic, and an interval
       series does not legitimately go 30 % off its own median for minutes at a time. After
       `RESEED_AFTER` consecutive rejections the reference is re-seeded from the RAW local intervals
       — the same robust median, computed over what actually arrived rather than over what the old
       reference was willing to accept — and `accepted` is re-primed so the normal path resumes.
       Widening PPI_ECTOPY_THR instead would let genuine ectopy through everywhere to fix a fault
       that only occurs after the reference is already wrong. */
    /* 8 is a middle value, NOT a tuned one: sweeping it 4 / 8 / 16 / 32 on a real night moves the
       mean absolute error against the simultaneous ECG by 2.30 / 2.31 / 2.34 / 2.37 bpm, with zero
       epochs made worse at any setting. An 8x span that changes the answer by 3 % is not a knife
       edge, so this does not need calibrating per corpus. */
    const RESEED_AFTER = 8; // consecutive rejections that indict the REFERENCE rather than the data
    /* ── THE SMOOTH-SWING EXCEPTION (row 2026-12-22-the-optical-jump-limit-drops-the-beats-of-deep-
       breathing) ──────────────────────────────────────────────────────────────────────────────────
       The reference is the median of the last 7 ACCEPTED intervals, so it follows a breath LATE. At
       6 breaths/min with a 200-300 ms swing, beats on the steep part of a breath fall outside the 30 %
       band of that late reference, and direct calls kept 483, 418 and 375 of 600 made-up beats.
       An interval that the rule above rejects is still KEPT when all four hold:
         1. it is in range (300-2000 ms);
         2. the interval before it is in the output;
         3. it is within PPI_ECTOPY_THR of the CENTRED median of the in-range rr[i-2..i+2] without
            itself (this median sits on the breath at the beat itself, so it does not lag);
         4. it changes by at most PPI_ECTOPY_THR from rr[i-1] (a missed foot doubles the interval,
            a change of 100 %; condition 2 then stops the inside of a run).
       Such an interval goes into nn/tt/keptIdx with flag 0, and NOT into `accepted`: the reference,
       and so the usual test, stay exactly as before, and the rule can only turn a flag of 1 into 0.
       It does not count in nCorr/nDropped; `runBad` counts it as a rejection, as before, so the
       re-seed timing is unchanged. `nSmoothKept` counts these intervals (additive field).
       Made-up beats only, seeds 1-20 design, 101-120 deciding (PLAN-jump-limit draft 3); noise above
       10 ms SD starts to keep plants (Tern #22227: 0.16 % at 60 ms), and no real night has read it. */
    const PPI_SMOOTH_W = 2; // half-width of the centred window
    const inR = (x) => x >= 300 && x <= 2000;
    const centredMed = (i) => {
      const w = [];
      for (let k = Math.max(0, i - PPI_SMOOTH_W); k <= Math.min(rr.length - 1, i + PPI_SMOOTH_W); k++) if (k !== i && inR(rr[k])) w.push(rr[k]);
      return w.length ? median(w) : null;
    };
    let nSmoothKept = 0;
    let prevKept = false;
    let runBad = 0;
    for (let i = 0; i < rr.length; i++) {
      let v = rr[i];
      let ref = localRef();
      if (runBad >= RESEED_AFTER) {
        // Re-seed from the RAW neighbourhood, the values the old reference kept refusing.
        const lo = Math.max(0, i - 6);
        const raw = [];
        for (let k = lo; k <= i && k < rr.length; k++) if (rr[k] >= 300 && rr[k] <= 2000) raw.push(rr[k]);
        if (raw.length) {
          ref = median(raw);
          accepted.length = 0;
          accepted.push(ref); // re-prime so localRef() returns the recovered value, not the stale one
        }
        runBad = 0;
      }
      let bad = false;
      /* ∅ A value that is not a finite number is no interval (Tern #24935 D1). `NaN < 300` and
         `NaN > 2000` are both false, and so is the ectopy test, so it passed as a kept beat and went
         into the reference: the next real jump then compared against `NaN` and was kept too. It is
         dropped with flag 1, and it never reaches `accepted`. */
      if (!Number.isFinite(v)) bad = true;
      else if (v < 300 || v > 2000) bad = true;
      else if (Math.abs(v - ref) / ref > PPI_ECTOPY_THR) bad = true; // >30% off the local median
      if (bad && prevKept && inR(v)) {
        const c = centredMed(i),
          p = rr[i - 1];
        if (c !== null && Math.abs(v - c) / c <= PPI_ECTOPY_THR && Math.abs(v - p) / p <= PPI_ECTOPY_THR) {
          nSmoothKept++;
          runBad++;
          flags.push(0);
          out.push(v);
          ot.push(tt[i]);
          keptIdx.push(i);
          continue;
        }
      }
      if (bad) {
        prevKept = false;
        /* 🔴 EXCLUDE, NEVER FILL (punch list #2, owner-approved 2026-09-06). This used to do
           `v = ref` — replace the rejected interval with the running median of the last 7 accepted —
           and push it, so a FABRICATED value entered `nn` and flowed into SDNN, LF/HF, DFA-α1,
           SampEn, CVHR, the epochs and `contentId`. At the file's own 28.8 % correction rate that is
           roughly 29 % of the exported series being a filled constant presented as measurement.
           A rejected interval is now DROPPED. The series gets shorter and honest; `tt` carries the
           real times of what survived, so the tachogram stays correctly placed in time rather than
           uniformly spaced by construction. */
        nCorr++;
        runBad++;
        flags.push(1);
        continue;
      }
      accepted.push(v);
      runBad = 0;
      prevKept = true;
      flags.push(0);
      out.push(v);
      ot.push(tt[i]);
      keptIdx.push(i);
    }
    /* ⚠️ DELIBERATE ASYMMETRY, and it is a footgun if you do not read it: `flags` is INPUT-aligned
       (one entry per interval handed in, 1 = rejected) while `nn`/`tt` are the KEPT SUBSET. So
       `flags[i]` does NOT index `nn[i]` — zipping them silently misaligns, which is exactly what
       `sensor-trio-worker.js` did before this change and why it was migrated in the same commit.
       flags stays input-aligned because `tools/beat-error-recovery.mjs` scores it against per-input
       labels (precision/recall); an output-aligned flags would be all zeros and useless there.
       `nDropped` is additive so a consumer can see the exclusion without recomputing it.
       `keptIdx[j]` is the input index of `nn[j]` — the one honest way to carry any per-INPUT
       property (SQI at the endpoints, a gap-straddle, `flags` itself) into `nn`'s frame. `analyze`
       built its clean-interval mask by reading those input-frame arrays at `nn`'s index for the
       whole of #2333's life: correct up to the first rejection, shifted by one per rejection after
       it, so on a real night ~29 % of the pairs feeding rMSSD/SD1/LF:HF were judged by a neighbour's
       quality. It also says which kept neighbours are NOT adjacent in the input — a dropped interval
       between them makes their successive difference a non-measurement, exactly the pair the old
       in-place fill used to exclude via its own `flags`. */
    return { nn: out, tt: ot, nCorr, flags, nDropped: nCorr, keptIdx, nSmoothKept };
  }
  /* ── A SECOND WAY TO TIME EACH PULSE (plan `ppg-idea7`, step A) ─────────────────────────────────────
     A COMPARISON, FOR A FINGER RECORD ONLY. No number of the main program reads it, and it reads the
     beats, the wave and the spine of the main program without a change to any of them.
     `alignBeats` gives one place in samples for each detected beat, or null. Each beat starts at half the
     height of its rise. A window of the wave from 0.2 s before this place to 0.35 s after it then moves
     until it fits the mean shape of the 30 beats on each side, without the beat itself. That repeats
     five times, each time from the start place, with the windows of the neighbors cut again.
     THE LIMITS ARE IN SECONDS. The test ran at one rate, and this app runs at the rate of the file.
     `w`       the band-passed wave with the pulse upward.
     `peaks`   EACH detected peak, also of a beat that the main program took out: the peak before limits
               the rise, and the neighbor count runs over all of them.
     `on`      false for a beat that the main program took out. It gets no place and no window.
     `touches` (a, b) → true where the samples a to b hold a hole in the time or a flat stretch. */
  const ALIGN_FROM_SEC = -0.2;
  const ALIGN_TO_SEC = 0.35;
  const ALIGN_TOP_SEC = 0.1; // the top of the wave is this near to the detected peak
  const ALIGN_SIDE = 30; // beats on each side that give the mean shape
  const ALIGN_LEAST = 20; // fewer neighbors than this give no mean shape
  const ALIGN_AGAIN = 5;
  const ALIGN_ROUNDS = 6; // steps of the fit for one beat
  const ALIGN_FIT = 0.8; // correlation of the window with the mean shape
  const ALIGN_FAR_SEC = 0.05; // a beat that moves more than this is no match
  function alignBeats(w, peaks, on, fs, touches) {
    const lead = Math.round(ALIGN_FROM_SEC * fs),
      len = Math.round((ALIGN_TO_SEC - ALIGN_FROM_SEC) * fs) + 1,
      reach = Math.round(ALIGN_TOP_SEC * fs),
      far = ALIGN_FAR_SEC * fs,
      nB = peaks.length,
      floor = Math.floor; // one lookup, because `at` runs for each sample of each window
    // Catmull-Rom between the samples. A place over the edge of the record reads `undefined`, so the sum is NaN and the window is refused.
    const at = (x) => {
      const i = floor(x),
        u = x - i,
        a = w[i - 1],
        b = w[i],
        c = w[i + 1],
        d = w[i + 2];
      return b + 0.5 * u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (3 * (b - c) + d - a)));
    };
    const start = new Array(nB).fill(null);
    for (let k = 1; k < nB; k++) {
      const p = Math.round(peaks[k]),
        q = Math.round(peaks[k - 1]);
      if (!on[k] || p + reach + 1 >= w.length || touches(q, p + reach)) continue;
      let top = p;
      for (let i = Math.max(q + 1, p - reach); i <= p + reach; i++) if (w[i] > w[top]) top = i;
      let low = p;
      for (let i = top; i > q; i--) if (w[i] < w[low]) low = i;
      const h = w[top] - w[low];
      if (!(h > 0) || low >= top) continue;
      const v = w[low] + 0.5 * h;
      let i = low;
      while (i < top && w[i + 1] < v) i++;
      if (i >= top) continue;
      const x = i + (v - w[i]) / (w[i + 1] - w[i]);
      if (!touches(x + lead - 1, x + lead + len + 1)) start[k] = x;
    }
    /** One window with mean 0 and scatter 1, or null over the edge and on a flat wave. */
    const cut = (x) => {
      const v = new Float64Array(len);
      let m = 0,
        s = 0;
      for (let i = 0; i < len; i++) m += v[i] = at(x + lead + i);
      m /= len;
      for (let i = 0; i < len; i++) s += (v[i] - m) ** 2;
      s = Math.sqrt(s / len);
      if (!(s > 0)) return null;
      for (let i = 0; i < len; i++) v[i] = (v[i] - m) / s;
      return v;
    };
    const mean = new Float64Array(len),
      slope = new Float64Array(len),
      y = new Float64Array(len);
    /** The shift of the beat at `x` against `mean`, or null. A window over the edge is NaN, and the last test refuses it. */
    const shift = (x) => {
      let mm = 0,
        mg = 0;
      for (let i = 0; i < len; i++) {
        const a = Math.max(0, i - 1),
          b = Math.min(len - 1, i + 1);
        slope[i] = (mean[b] - mean[a]) / (b - a);
        mm += mean[i] / len;
        mg += slope[i] / len;
      }
      let tt = 0,
        gg = 0,
        tg = 0;
      for (let i = 0; i < len; i++) {
        const a = mean[i] - mm,
          b = slope[i] - mg;
        tt += a * a;
        gg += b * b;
        tg += a * b;
      }
      const det = tt * gg - tg * tg;
      let d = 0,
        fit = 0;
      for (let r = 0; r < ALIGN_ROUNDS; r++) {
        let my = 0,
          ty = 0,
          gy = 0,
          yy = 0;
        for (let i = 0; i < len; i++) my += y[i] = at(x + lead + i + d);
        my /= len;
        for (let i = 0; i < len; i++) {
          const c = y[i] - my;
          ty += (mean[i] - mm) * c;
          gy += (slope[i] - mg) * c;
          yy += c * c;
        }
        d -= (gy * tt - ty * tg) / (ty * gg - gy * tg); // det stands in both parts, so it leaves
        fit = ty / Math.sqrt(tt * yy);
      }
      return det > 0 && fit >= ALIGN_FIT && Math.abs(d) <= far ? d : null;
    };
    let now = start;
    for (let r = 0; r < ALIGN_AGAIN; r++) {
      const wins = now.map((x) => (x == null ? null : cut(x)));
      // A running sum of the windows around `k`: a night has 30,000 beats, and a sum from zero for each is slow.
      const sum = new Float64Array(len);
      let count = 0;
      const add = (j, by) => {
        const v = wins[j];
        if (!v) return;
        count += by;
        for (let i = 0; i < len; i++) sum[i] += by * v[i];
      };
      for (let j = 0; j < ALIGN_SIDE; j++) add(j, 1);
      now = start.map((x, k) => {
        add(k + ALIGN_SIDE, 1);
        add(k - ALIGN_SIDE - 1, -1);
        const own = wins[k];
        if (x == null || !own || count - 1 < ALIGN_LEAST) return null;
        for (let i = 0; i < len; i++) mean[i] = (sum[i] - own[i]) / (count - 1);
        const d = shift(x);
        return d == null ? null : x + d;
      });
    }
    return now;
  }
  /* The two rMSSD values over the SAME pairs of intervals in the same 5 min windows, so their difference
     comes from the timing only. An interval is the raw time from beat to beat. `correctRR` runs on each of
     the two timings, and it only marks the intervals to keep: no value here is a repaired one.
     THE RULES, IN THE ORDER OF THE REASON. When two rules fail, `reason` names the first one.
       1 no pulse contact, or no beat: the word of the main program      2 `clock-seam`
       3 `fewer-than-6-windows`: full windows of 5 min                   4 `few-pairs`: 6 with 100 pairs
       5 `pulse-too-fast`: 6 of those with a median interval of 700 ms or more
       6 `intervals-vary-too-much`: the median `rmssdSpine` is over 100 ms, or `correctRR` takes out more
         than 5 % of the intervals of the spine
     Rules 3, 4 and 6 come from the test. There rule 6 read an ECG; here it reads the pulse, so it cannot
     tell an irregular rhythm from a noisy pulse or from large natural changes.
     RULE 5 IS NOT FROM THE TEST. Its limit comes from made-up waves: at a fast pulse the window of 0.55 s
     holds a part of the next beat, and the value reads too low. */
  const TC_WINDOW_SEC = 300;
  const TC_WINDOWS = 6;
  const TC_PAIRS = 100;
  const TC_MIN_MEDIAN_MS = 700;
  const TC_MAX_RMSSD_MS = 100;
  const TC_MAX_LEFT = 0.05;
  const TC_TESTED_ON = 'older adults, quiet sleep, wired finger sensor; not a ring';
  /** @param {any} o `w`, `peaks`, `on`, `fs` and `blocked` (1 for a sample in a hole or a flat stretch) as `alignBeats` has them · `relSec` · `spine` 'foot' or 'peak' · `spineSec` one time for each of `peaks`, null for a beat that left · `refusal` a word of the main program or null · `clockSeam` */
  function timingCompare(o) {
    /** @type {any} */
    const out = {
      method: 'each pulse moves until it fits the mean shape of the 30 pulses on each side',
      rmssdAligned: null,
      rmssdSpine: null,
      spine: o.spine || null,
      windows: null,
      windowsFull: null,
      windowsFastPulse: null,
      pairs: null,
      beatsAligned: null,
      beatsLeft: null,
      reason: null,
      tier: 'experimental',
      testedOn: TC_TESTED_ON
    };
    const no = (why) => {
      out.reason = why;
      return out;
    };
    if (o.refusal) return no(o.refusal);
    if (o.clockSeam) return no('clock-seam');
    const n = o.relSec ? o.relSec.length : 0,
      t0 = n ? o.relSec[0] : 0;
    // The last sample also lasts one step, so a record of exactly 30 min has six full windows.
    const full = n ? Math.floor((o.relSec[n - 1] - t0 + 1 / o.fs) / TC_WINDOW_SEC + 1e-6) : 0;
    out.windowsFull = full;
    if (full < TC_WINDOWS) return no('fewer-than-6-windows');

    const before = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) before[i + 1] = before[i] + (o.blocked && o.blocked[i] ? 1 : 0);
    const edge = (i) => Math.max(0, Math.min(n, i));
    const touches = (a, b) => before[edge(Math.ceil(b) + 1)] > before[edge(Math.floor(a))];
    const secAt = (x) => {
      const i = Math.floor(x),
        j = Math.min(n - 1, i + 1);
      return o.relSec[i] + (x - i) * (o.relSec[j] - o.relSec[i]);
    };
    const al = alignBeats(o.w, o.peaks, o.on, o.fs, touches).map((x) => (x == null ? null : secAt(x)));
    const nOn = o.on.filter(Boolean).length;
    out.beatsAligned = al.filter((t) => t != null).length;
    out.beatsLeft = nOn - out.beatsAligned;

    /** The intervals of one timing: index = the later beat. A beat with no time breaks the train, and so does a hole between two peaks. */
    const intervals = (t) => {
      const at = [],
        rr = [],
        tt = [];
      for (let k = 1; k < t.length; k++) {
        if (t[k] == null || t[k - 1] == null || touches(o.peaks[k - 1], o.peaks[k])) continue;
        at.push(k);
        rr.push(1000 * (t[k] - t[k - 1]));
        tt.push(t[k]);
      }
      const keep = new Map();
      for (const j of correctRR(rr, tt).keptIdx) keep.set(at[j], rr[j]);
      return { keep, n: rr.length };
    };
    const A = intervals(al),
      S = intervals(o.spineSec);
    /** @type {Array<{ a: number, s: number, n: number, rr: number[] }>} */
    const wins = Array.from({ length: full }, () => ({ a: 0, s: 0, n: 0, rr: [] }));
    for (const [k, rr] of S.keep) {
      if (!S.keep.has(k - 1) || !A.keep.has(k) || !A.keep.has(k - 1)) continue;
      const g = wins[Math.floor((o.spineSec[k] - t0) / TC_WINDOW_SEC)];
      if (!g) continue; // the rest after the last full window
      g.n++;
      g.a += (A.keep.get(k) - A.keep.get(k - 1)) ** 2;
      g.s += (rr - S.keep.get(k - 1)) ** 2;
      g.rr.push(rr);
    }
    const many = wins.filter((g) => g.n >= TC_PAIRS);
    /* Rule 5 reads the median of `g.rr`: the intervals of the spine that are the later one of a pair of
       this window. So it reads the same beats as the two values. */
    const used = many.filter((g) => median(g.rr) >= TC_MIN_MEDIAN_MS);
    out.windows = used.length;
    out.windowsFastPulse = many.length - used.length;
    if (many.length < TC_WINDOWS) return no('few-pairs');
    if (used.length < TC_WINDOWS) return no('pulse-too-fast');
    const spineMs = median(used.map((g) => Math.sqrt(g.s / g.n)));
    /* THE 5 % COUNTS OVER THE WHOLE RECORD, as in the test: each interval of the spine, before any window
       left for few pairs or for a fast pulse. The 100 ms reads the windows that stayed. */
    if (!(spineMs <= TC_MAX_RMSSD_MS) || 1 - S.keep.size / S.n > TC_MAX_LEFT) return no('intervals-vary-too-much');
    out.pairs = used.reduce((m, g) => m + g.n, 0);
    out.rmssdAligned = +median(used.map((g) => Math.sqrt(g.a / g.n))).toFixed(1);
    out.rmssdSpine = +spineMs.toFixed(1);
    return out;
  }
  // CVHR — Cyclic Variation of Heart Rate (Hayano), the autonomic cardiac correlate of
  // apnea/hypopnea recovery. OXYDEX-PULSE-RESOURCING §Phase 4: a FINGER PPG capture is the O2Ring's
  // own single-channel pleth, so its whole-record NN series can carry a real CVHR the ring's 1 Hz
  // pulse cannot. This is a FAITHFUL port of the audited ECGDex `detectCVHR(nn, tt)` (ecgdex-dsp.js) —
  // SAME apnea-band (~20–45 s ≈ 0.022–0.05 Hz) moving-average band-pass, SAME envelope gate + dip→rebound
  // detector + events-per-hour index. Reusing the ECGDex algorithm (not re-deriving one) is deliberate:
  // the Integrator corroborates finger CVHR against ECGDex cardiac CVHR, so they MUST share a method.
  // `nn` in ms, `tt` cumulative times in SECONDS (buildPPI/correctRR units). Returns { index, events }.
  /* ── §2.6: NOT MEASURABLE IS NOT ZERO ────────────────────────────────────────────────────────
     Both guards below used to return `index: 0`, and `0` is not free to mean "could not measure"
     here — this file spends it explicitly at the export site (§"cvhrIndex=0 = none detected"), and
     the suite asserts that meaning on a flat-HR record that DID resolve. One value cannot carry
     both "the detector looked and found no cyclic variation" and "the detector could not look",
     and the second silently reads as the first: a reassuring finding on a record too short to have
     produced one.
     Measured 2026-08-18: latent on real data (0 of 44 corpus nights trip it, because cvhrFromNN
     runs once per RECORD, not per epoch) but ACTIVE in the committed fixtures —
     `synthetic_ppgdex_inverted_golden.node-export.json` is 39.99 s and its `cvhrIndex` is this
     guard's fabricated value, byte-pinned and enforced by GATE-B.
     ⚠️ CORRECTED 2026-09-29: this said "so `M = 39 < 120`", naming the SPAN guard. It is not that one —
     the record yields 42 beats, so the BEAT-COUNT guard fires first and the span check is never
     reached. Now measurable rather than inferred: the regenerated golden reads
     `apnea.cvhrReason: "beats 42 < 60"`. That a comment written about these guards misattributed which
     one fired is the plainest argument for naming them, and it is why the reason is now forwarded to
     the export block the Integrator reads.
     `events` stays `[]`: the event list genuinely is empty, and a list's absence is not a number
     awaiting measurement. Only the INDEX becomes null. */
  // DEEP-AUDIT-VI F10 — upper bound on a beat-time span before a consumer sizes arrays from it. TWO
  // consumers: `cvhrFromNN` below (the port of ECGDex detectCVHR that shipped WITHOUT the #1800 guard)
  // and the `beatConfidence` call in analyze(), which is fed TIME-derived pseudo-indices
  // (`round(footSec·fs)`) — so unlike the ECG original it is NOT bounded by beat count. `tt`/`footSec`
  // are gap-ACCUMULATED, so one mid-file sensor-clock rebase (+2792 days, the real H10 shape ECGDex
  // measured) survives parsePPG into relSec — hostAxis refuses at ±50000 ppm, so the raw jump stays —
  // and analyze() died allocating span-sized arrays (RangeError at 7.7 GB; >50 GB before OOM in
  // #1800), killing the whole night's export. 48 h, as ECGDex `CVHR_MAX_SPAN_S`: over twice any real
  // recording, so a gappy night still fits. Refusal ⇒ null with a reason, never a fabricated 0.
  const PPG_MAX_SPAN_S = 48 * 3600;
  /* `activeSec` (OPTIONAL, added LAST for back-compat per CLAUDE.md §🧪) is the beat-COVERED time the
     caller measured — inter-beat deltas ≤ PPG_CVHR_GAP_S summed. When it is > 0 it is the index's
     denominator; absent or 0 falls back to the wall span, which is exact for a gap-free series.
     Ports the ECGDex fix of the same defect (DEEP-AUDIT-VI F3/F10): both nodes now count events per
     hour OF OBSERVED RECORDING, so the two `apnea.cvhrIndex` values the Integrator corroborates
     against each other are on the same basis. Divide one by wall span and the other by covered time
     and the corroboration measures the dropouts, not the physiology. */
  /* `spansGap` (OPTIONAL, added LAST for back-compat per CLAUDE.md §🧪) is the nn-aligned mask of
     intervals that STRADDLE a time discontinuity, and it completes the port: ECGDex's `detectCVHR`
     has carried it since the F3 work and this side did not, so until now the two nodes could return
     different event counts for the same beats. Measured on planted records by
     `tools/cvhr-gap-edge.mjs`: 3 of 51 cases disagreed by one event — a 20-25 s hole with a rate
     step across it stamps an event on a second the hole itself spans, which ECGDex dropped and this
     node kept. Absent, nothing is excluded and the function behaves exactly as before. */
  /* ── §∅ · THE MASK OF THE KEPT INTERVALS THAT SPAN A GAP, PUBLISHED AS RUN LENGTHS ─────────────
     Residue `2026-10-19-the-cvhr-gap-mask-does-not-leave-the-node`. The surge search ran on this mask
     until 2026-12-28. It reads `surgeHoles` now, and the statistics still read this one. `analyze` published a COUNT (`quality.nGapSpanIntervals`) and kept the mask
     internal, so an outside recomputation rebuilt the time-gap half from the BEAT axis with a
     `> GAP_S` rule and could not recover the bridged half at all. Measured 2026-10-19 by
     `tools/cvhr-edge-widen.mjs`: 68 of 418 eligible streams refused, because the recomputed event
     count differed from the published one by 1 to 8 events.

     RUN LENGTHS, as `[first, n]` pairs over the SAME index space as `nn` and `tt` — the kept series,
     never the input intervals. That is the distinction `quality.nInputIntervals` exists to make:
     `nGapSpanIntervals` counts over EVERY input interval, this mask describes the kept subset, and
     dividing one by the other mixes two populations (the measured symptom was a per-file "800 %").

     §∅ — an absent mask is `null`, never `[]`. `[]` says "computed, and no interval spans a gap",
     which is the common and the informative case. `null` says the node had no kept series to
     describe. A zero-filled array says neither, which is the failure this rule exists to stop. */
  function runsFromMask(mask) {
    if (!mask || mask.length == null) return null;
    const runs = [];
    let first = -1;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i]) {
        if (first < 0) first = i;
      } else if (first >= 0) {
        runs.push([first, i - first]);
        first = -1;
      }
    }
    if (first >= 0) runs.push([first, mask.length - first]);
    return runs;
  }
  /* The decoder ships beside the encoder, so a consumer reads the mask instead of reimplementing the
     encoding. `len` is the length of the series the mask described (`nn.length`): the runs alone
     cannot say where the series ends, and a consumer that guessed would mask the wrong tail. An
     absent `runs` decodes to `null` — absence travels through, it does not become an empty mask. */
  function maskFromRuns(runs, len) {
    if (runs == null || !(len >= 0)) return null;
    const mask = new Uint8Array(len);
    for (const r of runs) {
      if (!r || !(r[1] > 0)) continue;
      const a = Math.max(0, r[0] | 0),
        b = Math.min(len, (r[0] | 0) + (r[1] | 0));
      for (let i = a; i < b; i++) mask[i] = 1;
    }
    return mask;
  }
  /* ── WHICH STRETCH IS A HOLE FOR THE SURGE SEARCH (board #30138, #30139) ────────────────────────
     The search walks the KEPT intervals. `correctRR` drops the interval that spans a hole, so a mask
     projected from the input intervals lost the mark of each such hole, and the search counted surges
     beside it. The rule is the rule of ECGDex `surgeHoles`: a stretch of more than PPG_CVHR_GAP_S with
     no kept beat is a hole, whatever the cause was. The search holds one interval through it, so it
     cannot see a surge there. Entry 0 is the stretch before the first kept beat. A shorter gap is no
     hole here. It stays in `spansGapRuns`, which the beat-to-beat statistics read.
     A consumer that runs the detector again takes this mask from `tt`. */
  const PPG_CVHR_GAP_S = 10; // the `GAP_S` of ECGDex; `analyze` counts the observed seconds with it too
  function surgeHoles(tt) {
    const mask = new Uint8Array(tt.length);
    for (let k = 0; k < tt.length; k++) if (tt[k] - (k ? tt[k - 1] : 0) > PPG_CVHR_GAP_S) mask[k] = 1;
    return mask;
  }
  const PPG_CVHR_MIN_REC_S = 90 * 60; // the overnight tier of `analyze`, the length the app note and the guide state
  function cvhrFromNN(nn, tt, activeSec, spansGap) {
    const N = nn.length;
    /* ── EVERY REFUSAL NAMES ITSELF, WITH THE QUANTITY AND THE BOUND (§∅, residue
       2026-09-29-ppgdex-cvhr-nulls-without-naming-which-guard-fired) ─────────────────────────────────
       Two of these three guards used to return a bare `{ events: [], index: null }`, so a consumer
       reading `cvhrIndex: null` could not tell a short recording from an internal inconsistency — and
       `cvhrReason` is exported only when it exists, so all of them arrived as the same silent null.
       Measured 2026-09-29: three of the six committed PpgDex fixtures carry exactly that unnamed null,
       and a 23-night CVHR re-score hit it on 1 of 45 Verity fragments with nothing to report.

       ⚠️ THE STRUCTURAL CHECKS COME FIRST, and that is a deliberate reordering. The old condition was
       `N < 60 || !tt || tt.length !== N`, so "too few beats" won whenever both held. But a missing `tt`
       or a `tt`/`nn` length mismatch is an INTERNAL INCONSISTENCY — a bug signal from this file's own
       callers — while fewer than 60 beats is an ordinary short recording. When both are true the
       inconsistency is the more important fact, so it is the one reported. The refusal itself is
       unchanged in every case: `index: null` and `events: []`, exactly as before. */
    if (!tt) return { events: [], index: null, reason: 'no beat-time series — tt absent' };
    if (tt.length !== N) return { events: [], index: null, reason: 'tt/nn length mismatch ' + tt.length + ' ≠ ' + N };
    if (N < 60) return { events: [], index: null, reason: 'beats ' + N + ' < 60' };
    /* ∅ An interval that is not a number spreads through each average below and removes events with no
       trace. `correctRR` drops such an interval first, so this is for a direct caller. */
    if (!nn.every(Number.isFinite)) return { events: [], index: null, reason: 'non-finite-interval' };
    const tEnd = tt[N - 1];
    // F10 — refuse an implausible SPAN before `M` sizes six arrays from it (see PPG_MAX_SPAN_S).
    if (!isFinite(tEnd) || tEnd > PPG_MAX_SPAN_S) return { events: [], index: null, reason: 'implausible-span' };
    const M = Math.floor(tEnd);
    // < 2 min → no apnea-band train can be RESOLVED, so no index exists
    if (M < 120) return { events: [], index: null, reason: 'span ' + M + ' s < 120 s' };
    const hr = new Float64Array(M);
    /* `covered[s]` is 0 where the interval serving second `s` straddles a dropout. `hr` KEEPS the
       held value: the band-pass below is a chain of moving averages and a null there would poison
       every window it touches, which is a worse answer than a flat stretch that produces no event.
       The fabrication is CONTAINED instead — excluded from the event count, with `coveredSec`
       returned so a consumer can see the basis rather than infer it. Same shape and same reasoning
       as the ECGDex original, because this is its port.
       `spansGap` is nn-ALIGNED and marks the interval ENDING at beat k: `buildPPI` sets
       nn[k] = footSec[k+1] − footSec[k] and tt[k] = footSec[k+1], and the caller's mask comes from
       `surgeHoles`, which indexes that same interval. Second `s` sits between beats j
       and j+1, so the entry that describes it is `spansGap[j + 1]`, not `spansGap[j]` — indexing the
       pre-gap beat would mark the dropout COVERED and leave this port inert, which is the trap the
       ECGDex comment names. Both indexings were run against the planted battery. */
    const covered = new Uint8Array(M);
    let j = 0;
    for (let s = 0; s < M; s++) {
      while (j < N - 1 && tt[j + 1] < s) j++;
      hr[s] = 60000 / nn[Math.min(j, N - 1)];
      covered[s] = spansGap && (spansGap[Math.min(j + 1, N - 1)] || (spansGap[0] && s <= tt[0])) ? 0 : 1;
    }
    let coveredSec = 0;
    for (let s = 0; s < M; s++) coveredSec += covered[s];
    /* ── §∅ · THE EXCLUSION IS THE MIRROR OF THE DECISION WINDOW ─────────────────────────────────
       `briefs/CVHR-HOLE-EDGE-EXCLUSION-2026-10-19-BRIEF.md`. Testing `covered[s]` alone excluded a
       hole's OWN seconds, and the decision at `s` reads far outside `s`:

         `sm[s]`  mean of `hr[s-2 … s+2]`                                 ±2
         `lo`     `ma(sm, 23)` reads `sm[s-23 … s+23]`                     ±25
         `hiCut`  `ma(sm, 4)`                                              ±6
         `env[s]` mean of `|res[s-12 … s+12]|`                             ±37
         rebound  reads `res[u]`, u = s+8 … s+47, and `res[s+47]` reaches  s+72

       So the decision at `s` rests on `hr[s - 37 … s + 72]`, and a hole `[h0, h1]` contaminates
       every `s` with `s >= h0 - 72 && s <= h1 + 37`. ⚠️ THE WIDEN REACHES 72 s BEFORE A HOLE AND
       37 s AFTER IT, which is the MIRROR of the support window. Writing it the other way round is a
       real error: `tools/cvhr-edge-widen.mjs` had it that way first, and its planted battery could
       not catch it, because every planted hole sits mid-record.
       Measured by that tool over 42 phase-matched planted cases and both nodes: the shipped rule
       still let a hole ADD 2 events, the residual's support and the envelope's support each left 1,
       and only the whole decision window read 0. The cost over 350 real streams is 0.008 events per
       hole, against a ceiling of 2 that the detector's structure states in advance. */
    const CVHR_SUPPORT_BACK_S = 37; // the envelope gate's backward reach over the residual
    const CVHR_SUPPORT_FWD_S = 72; // the rebound search, through the residual's own support
    /* Prefix sums over the holes keep the window test O(1) per second instead of O(109). */
    const holeAt = new Int32Array(M + 1);
    for (let s = 0; s < M; s++) holeAt[s + 1] = holeAt[s] + (covered[s] ? 0 : 1);
    const contam = new Uint8Array(M);
    for (let s = 0; s < M; s++) {
      const a = Math.max(0, s - CVHR_SUPPORT_BACK_S);
      const b = Math.min(M, s + CVHR_SUPPORT_FWD_S + 1);
      contam[s] = holeAt[b] - holeAt[a] > 0 ? 1 : 0;
    }
    let contamSec = 0;
    for (let s = 0; s < M; s++) contamSec += contam[s];
    const sm = new Float64Array(M); // 5 s smoothing
    for (let s = 0; s < M; s++) {
      let a = 0,
        c = 0;
      for (let k = -2; k <= 2; k++) {
        const u = s + k;
        if (u >= 0 && u < M) {
          a += hr[u];
          c++;
        }
      }
      sm[s] = a / c;
    }
    // apnea-band band-pass: wide MA (45 s) removes LF/circadian trend, narrow (9 s) removes RSA/HF.
    const ma = (src, half) => {
      const o2 = new Float64Array(M);
      for (let s = 0; s < M; s++) {
        let a = 0,
          n = 0;
        for (let k = -half; k <= half; k++) {
          const u = s + k;
          if (u >= 0 && u < M) {
            a += src[u];
            n++;
          }
        }
        o2[s] = a / n;
      }
      return o2;
    };
    const lo = ma(sm, 23),
      hiCut = ma(sm, 4);
    const res = new Float64Array(M);
    for (let s = 0; s < M; s++) res[s] = hiCut[s] - lo[s];
    const env = new Float64Array(M); // envelope → only sustained oscillation trains count
    for (let s = 0; s < M; s++) {
      let a = 0,
        n = 0;
      for (let k = -12; k <= 12; k++) {
        const u = s + k;
        if (u >= 0 && u < M) {
          a += Math.abs(res[u]);
          n++;
        }
      }
      env[s] = a / n;
    }
    const ENV_ON = 2.6; // bpm — sustained-oscillation gate (matches ECGDex)
    const events = [];
    /* A CYCLE IS MEASURED FROM TROUGH TO TROUGH, SO A FAST RISE IS A CYCLE TOO. The old test asked for
       14 to 46 s from the trough to the peak. The rise at the end of an apnoea takes 4 to 8 s, so 60
       such cycles in an hour gave an index of 0. A slow rise passes as before. A rise under 14 s passes
       only inside a TRAIN: CVHR_TRAIN troughs or more, each 25 to 120 s from the next one (the cycle
       lengths of Hayano 2011), and no cycle more than 1.5 times its neighbour. One arousal also has a fast rise, and it makes no train.
       The 4 troughs and the ratio of 1.5 are our own choice. No source gives them. */
    const CVHR_TRAIN = 4,
      CVHR_CYCLE_MIN_S = 25,
      CVHR_CYCLE_MAX_S = 120,
      CVHR_CYCLE_RATIO = 1.5,
      CVHR_RISE_BPM = 5;
    const dips = [];
    for (let s = 8; s < M - 8; s++) {
      if (contam[s]) continue; // §∅ — the DECISION window touches a dropout, so no surge was measured here
      if (env[s] < ENV_ON) continue; // not a sustained oscillation → skip (rejects sporadic LF)
      if (!(res[s] < res[s - 1] && res[s] <= res[s + 1] && res[s] < -2.4)) continue;
      const rise = (from) => {
        let pkAt = -1;
        /* THE PEAK BELONGS TO THIS DIP (Tern #33061). The search read 48 s, so with surges 31 to 33 s
           apart it could take the peak of the next one. The time to that peak was then too long, and
           the surge left the count. A rise of 5 bpm is a surge, so a fall of the same size after it
           ends the search. */
        for (let u = s + from; u < Math.min(M, s + 48); u++) {
          if (pkAt < 0 || res[u] > res[pkAt]) pkAt = u;
          else if (res[pkAt] - res[u] >= CVHR_RISE_BPM && res[pkAt] - res[s] >= CVHR_RISE_BPM) break;
        }
        const period = pkAt - s;
        return { amp: pkAt < 0 ? -Infinity : res[pkAt] - res[s], period };
      };
      const slow = rise(8);
      if (slow.amp >= CVHR_RISE_BPM && slow.period >= 14 && slow.period <= 46) {
        dips.push({ s, amp: slow.amp, period: slow.period, fast: false });
        continue;
      }
      let lowest = true; // one trough for each cycle: a slow fall has small minima on its way down
      for (let u = Math.max(0, s - 14); u <= Math.min(M - 1, s + 14); u++) if (res[u] < res[s]) lowest = false;
      const quick = rise(1);
      if (lowest && quick.amp >= CVHR_RISE_BPM && quick.period < 14) dips.push({ s, amp: quick.amp, period: quick.period, fast: true });
    }
    /* The slow dips keep their own 14 s spacing, so each event of the old test stays. */
    let lastT = -100;
    const kept = [];
    for (const d of dips) {
      if (d.fast) continue;
      if (d.s - lastT > 14) {
        kept.push(d);
        lastT = d.s;
      }
    }
    for (const d of dips) if (d.fast && !kept.some((k) => Math.abs(k.s - d.s) <= 14)) kept.push(d);
    kept.sort((a, b) => a.s - b.s);
    for (let a = 0; a < kept.length; ) {
      let b = a + 1,
        prev = 0; // the length of the cycle before
      for (; b < kept.length; b++) {
        const len = kept[b].s - kept[b - 1].s;
        if (len < CVHR_CYCLE_MIN_S || len > CVHR_CYCLE_MAX_S) break;
        if (prev && Math.max(len, prev) > CVHR_CYCLE_RATIO * Math.min(len, prev)) break;
        prev = len;
      }
      for (let k = a; k < b; k++) if (!kept[k].fast || b - a >= CVHR_TRAIN) events.push({ sec: kept[k].s, ampBpm: +kept[k].amp.toFixed(1), periodSec: kept[k].period });
      a = b;
    }
    /* SURGES LESS THAN 25 s APART ARE OUTSIDE THE TRAIN, SO THE COUNT DROPS THEM (Tern #33061). The
       search still sees their dips: CVHR_TRAIN or more in sequence, each less than CVHR_CYCLE_MIN_S from
       the next one, with the same ratio. Where such dips outnumber the counted surges, the index would
       state a low rate for a fast one, so it is absent with its own reason. It does not catch each fast
       train: made-up surges 14 to 18 s apart can still give a low index or 0, and the guide says so. */
    let fastDips = 0;
    for (let a = 0; a < kept.length; ) {
      let b = a + 1,
        prev = 0;
      for (; b < kept.length; b++) {
        const len = kept[b].s - kept[b - 1].s;
        if (len >= CVHR_CYCLE_MIN_S) break;
        if (prev && Math.max(len, prev) > CVHR_CYCLE_RATIO * Math.min(len, prev)) break;
        prev = len;
      }
      if (b - a >= CVHR_TRAIN) fastDips += b - a;
      a = b;
    }
    const tooFast = fastDips > events.length;
    /* CVHR index = events per hour OF OBSERVED RECORDING (DEEP-AUDIT-VI F3, ported from ECGDex).
       This divided by the wall span `tEnd`, so sensor DEAD TIME sat in the denominator of a metric
       the Integrator corroborates against ECGDex's — and the Verity is the fleet's worst offender for
       dropouts (24 segments in one corpus night against the H10's 3), so the PPG leg carried the
       larger error of the two. Events can only arise in covered seconds: the 1 Hz resample above
       holds the last beat's HR flat across a hole, so `res` decays to 0 there and the ENV_ON gate
       stays shut. `denomSec` is returned so a consumer can see the basis instead of inferring it. */
    /* §∅ — THE DENOMINATOR LOSES THE SAME SECONDS. `index` counts events per hour of OBSERVED
       recording, and a second whose decision the mask excludes is not a second this metric
       observed. Dropping the events while keeping the whole denominator biases the index DOWN, and
       hardest on the records where the exclusion is widest. `activeSec` is beat-covered time, and
       the seconds this widen adds to the holes are beat-covered seconds beside them, so the two are
       one population and the subtraction is sound. */
    const excludedSec = Math.max(0, contamSec - (M - coveredSec));
    const baseSec = activeSec > 0 ? activeSec : tEnd;
    const denomSec = Math.max(0, baseSec - excludedSec);
    /* A RECORD THE EXCLUSION SWALLOWS OWES A NAMED REFUSAL, NOT A LOW NUMBER. Measured over 350
       real streams: 194 lose nothing and the median loses 0 %, while 35 lose at least half their
       events and 27 lose all of them, each carrying one or two events over spans of 500 s to
       3500 s. A record that short does not survive the widen, so an index over what is left would
       read as a physiological rate. The EVENTS stay: each one was decided on seconds the mask kept,
       and an empty list would state that no CVHR cycle occurred. */
    const CVHR_MIN_DECIDABLE_FRAC = 0.5;
    const swallowed = !(baseSec > 0) || denomSec / baseSec < CVHR_MIN_DECIDABLE_FRAC;
    const hours = denomSec / 3600;
    const index = swallowed || tooFast ? null : hours > 0 ? +(events.length / hours).toFixed(1) : 0;
    /* `reason` is a REQUIRED key, never a conditional spread. Measured 2026-11-19 with the gate's
       own tsc pin: an OPTIONAL property on this return blocks TypeScript's subtype reduction, so
       every refusal return above becomes a live union member and `.denomSec` stops existing. The
       export publishes the key only when it is non-null, so a `null` here moves no fixture. */
    return { events, index, denomSec, coveredSec, excludedSec, reason: swallowed ? 'cvhr-exclusion-covers-most-of-span' : tooFast ? 'surges-less-than-25-s-apart' : null };
  }
  // `omit` (OPTIONAL, added LAST for back-compat per CLAUDE.md §🧪) marks intervals that are NOT
  // MEASUREMENTS AT ALL — currently only those straddling a time discontinuity (O2RING-PPG-GAP §2).
  // That is a stronger statement than `cleanMask`, which merely says an interval is too noisy to
  // trust for beat-to-beat work: a NN measured across lost time spans an unknown number of absent
  // beats, so it must leave the whole-record dispersion too, not just rMSSD. Omitting it is not a
  // quality judgement, it is declining to invent a number. Absent/empty ⇒ byte-identical behaviour.
  /* `adj` (optional, LAST): `adj[i] === false` says `nn[i]` was NOT the input neighbour of `nn[i-1]`
     — `correctRR` dropped an interval between them — so their successive difference spans a beat
     that was never accepted and is not a beat-to-beat quantity. Since punch list #2 a rejection
     REMOVES the interval instead of filling it in place, so the two survivors sit side by side in
     `nn` with nothing in the array to say they were not side by side in the heart. Absent ⇒ every
     pair is adjacent (legacy callers, and the epoch path's within-epoch slices). */
  function timeDomain(nn, cleanMask, omit, adj) {
    if (nn.length < 2) return null;
    const keep = omit ? nn.filter((_, i) => !omit[i]) : nn;
    /* 🔴 §∅ — THE OMITTED INTERVALS ARE NOT MEASUREMENTS, SO THIS ARM REFUSES RATHER THAN RESTORING
       THEM. Until 2026-11-15 this line read `keep.length >= 2 ? keep : nn`, under the comment "never
       let the omission empty the record": when omission emptied the record, every interval the caller
       had declined to invent came back into `meanRR`, `sdnn`, `hr` and `triIdx`. An omitted interval
       straddles a time discontinuity, which is the DISCONTINUITY case of the owner's 2026-09-17
       ruling — a discontinuity refuses, and only reduced coverage annotates. The refusal is PER ARM:
       the beat-to-beat arm below holds its own population and its own reason. (Muse N1-21.) */
    const dispersionReason = keep.length < 2 ? 'omit-leaves-under-2-intervals' : keep.every(Number.isFinite) ? null : 'non-finite-interval';
    const base = keep;
    const meanRR = dispersionReason ? null : mean(base),
      sdnn = dispersionReason ? null : std(base); // dispersion: over ALL accepted NN, minus non-measurements
    // §4 (PPGDEX-BEAT-DETECTION-PERF): the beat-to-beat metrics (rMSSD/pNN50) are computed
    // over adjacent HIGH-SQI CLEAN pairs only, so sub-ectopy-threshold optical PAT jitter +
    // gap boundaries don't inflate them (the whole-record 137 ms → truth). The ectopy/gap
    // band (correctRR PPI_ECTOPY_THR) stays loose to avoid over-rejecting; this is the SEPARATE
    // robust jitter pass the brief asks for. No mask (epoch/back-compat) → all adjacent pairs.
    let sumSq = 0,
      cnt = 0,
      nn50 = 0,
      badPairs = 0,
      omittedPairs = 0;
    for (let i = 1; i < nn.length; i++) {
      if (cleanMask && !(cleanMask[i - 1] && cleanMask[i])) continue;
      if (adj && adj[i] === false) continue; // a dropped interval sits between them — not a pair
      /* 🔴 §∅ — A PAIR THAT TOUCHES AN OMITTED INTERVAL IS NOT A BEAT-TO-BEAT MEASUREMENT. Until
         2026-11-15 this arm consulted `cleanMask` and `adj` and never `omit`, so an interval the caller
         had declined still entered rMSSD and pNN50 through its own pairs, and one return mixed two
         populations. An omitted interval straddles lost time, so neither difference beside it is a
         difference between two adjacent beats — the rule `adj` already states one line above. The
         count of skipped pairs travels in `nBeatPairsOmitted`, beside the pairs that were measured.
         (Muse N1-23.) */
      if (omit && (omit[i] || omit[i - 1])) {
        omittedPairs++;
        continue;
      }
      const d = nn[i] - nn[i - 1];
      if (!Number.isFinite(d)) {
        badPairs++;
        continue;
      }
      sumSq += d * d;
      cnt++;
      if (Math.abs(d) > 50) nn50++;
    }
    /* 🔴 §∅ — NO CLEAN ADJACENT PAIR MEANS NO BEAT-TO-BEAT MEASUREMENT. Until 2026-11-15 a `cnt < 1`
       fallback recomputed rMSSD and pNN50 over EVERY pair in `nn`, which is exactly the population
       `cleanMask` and `adj` had excluded: the published number was the one the caller refused. The
       caller cannot tell that from the numbers, because the old return carried no population and no
       reason. `nBeatPairs` now travels beside them. (Muse N1-21.) */
    const beatPairReason = badPairs ? 'non-finite-interval' : cnt >= 1 ? null : 'no-clean-adjacent-pair';
    const rmssd = beatPairReason ? null : Math.sqrt(sumSq / cnt),
      pnn50 = beatPairReason ? null : (100 * nn50) / cnt;
    const hr = meanRR == null ? null : 60000 / meanRR;
    /* ── F4 · THE RATE DID NOT SAY WHICH POPULATION IT RESTS ON ──────────────────────────────────
       `hr` is `60000/meanRR` over `keep` — the intervals that survived `omit` — and never over
       `cleanMask`, the ACCEPTED set. That is the deliberate rule of the dispersion arm above, and
       the suite pins it (`sdnn 265.9` beside `no-clean-adjacent-pair`, "the dispersion arm keeps its
       own population and says so"), so the count travels here rather than the rule changing.
       Measured: a five-minute ACC motion window caps every beat at `sqi <= 0.4` by construction, so
       that epoch holds NO accepted beat and still published `hr 60`, `beats 300` and `sdnn 0` with
       `rmssd` and `pnn50` null beside them. A consumer reading the rate could not see that.
       `nAcceptedIntervals` is `null` with no mask, because nothing was scored then and a `0` would
       claim the scoring ran and found none (§∅). */
    let nAcceptedIntervals = /** @type {number|null} */ (null);
    if (cleanMask) {
      nAcceptedIntervals = 0;
      for (let i = 0; i < nn.length; i++) if (cleanMask[i] && !(omit && omit[i])) nAcceptedIntervals++;
    }
    const hrBasis = hr == null ? null : nAcceptedIntervals === 0 ? 'kept-intervals-no-accepted-beat' : 'kept-intervals';
    // triangular index
    const bins = {};
    for (const v of keep) {
      const b = Math.round(v / 7.8125);
      bins[b] = (bins[b] || 0) + 1;
    }
    let mx = 0;
    for (const k in bins) if (bins[k] > mx) mx = bins[k];
    /* 🔴 §∅ — THE INDEX BINS THE KEPT POPULATION, NEVER `nn`. Until 2026-11-15 this loop binned every
       interval and divided `nn.length`, so an interval the caller had omitted moved BOTH sides of the
       quotient: it added a sample to the histogram and a beat to the numerator. The bins and the count
       now come from the same set, and `nDispersionIntervals` already names that set beside the value.
       (Muse N1-24.) */
    const triIdx = dispersionReason ? null : mx ? keep.length / mx : null;
    return {
      meanRR: meanRR == null ? null : Math.round(meanRR),
      sdnn: r1n(sdnn),
      rmssd: r1n(rmssd),
      pnn50: r1n(pnn50),
      hr: hr == null ? null : Math.round(hr),
      lnRMSSD: rmssd == null ? null : r2n(Math.log(rmssd)),
      triIdx: triIdx ? r1(triIdx) : null,
      nDispersionIntervals: keep.length,
      nAcceptedIntervals,
      hrBasis,
      nBeatPairs: cnt,
      nBeatPairsOmitted: omittedPairs,
      dispersionReason,
      beatPairReason
    };
  }
  /* Half of `r1`'s last published decimal place: an `sd2` below this prints as `0.0`. */
  const PPG_SD2_MIN_MS = 0.05;
  function poincare(nn, cleanMask, adj, omit) {
    if (nn.length < 3) return null;
    // §4: SD1 (≈ short-term beat-to-beat) from the clean adjacent-pair successive
    // differences; SD2 keeps the whole-record SDNN identity. Mask absent → all pairs.
    // `adj` as in `timeDomain`: a pair with a dropped interval between it is not a pair.
    /* `omit` as in `timeDomain` too (Swift F19). SD2 is √(2·SDNN² − SD1²), so its SDNN must be the SDNN
       that the same screen prints. Without `omit`, 10 gap-spanning intervals of 1.8 s in 3000 beats read
       SD2 87 ms beside SDNN 43 ms, which no series can have: SD2 is never above √2·SDNN. */
    const d = [];
    for (let i = 1; i < nn.length; i++) {
      if (cleanMask && !(cleanMask[i - 1] && cleanMask[i])) continue;
      if (adj && adj[i] === false) continue;
      if (omit && (omit[i - 1] || omit[i])) continue;
      d.push(nn[i] - nn[i - 1]);
    }
    /* 🔴 §∅ — the same refusal as `timeDomain`'s beat-to-beat arm, and for the same reason. Until
       2026-11-15 a `d.length < 2` fallback refilled `d` with every pair in `nn`, so SD1 and SD2 were
       published over the population `cleanMask` and `adj` had excluded. (Muse N1-22.) */
    const pairReason = d.length >= 2 ? null : 'no-clean-adjacent-pair';
    if (pairReason) return { sd1: null, sd2: null, sd1sd2: null, ellArea: null, nPairs: d.length, reason: pairReason };
    const sd1 = Math.sqrt(0.5) * std(d);
    const sdnn = std(omit ? nn.filter((_, i) => !omit[i]) : nn);
    const sd2 = Math.sqrt(Math.max(0, 2 * sdnn * sdnn - 0.5 * std(d) * std(d)));
    /* 🔴 THE RATIO NEEDS A DENOMINATOR THIS NODE CAN PUBLISH. Until 2026-11-15 the ratio read
       `sd1 / (sd2 || 1)`, which substitutes 1 ms for an EXACT zero and nothing for a floating-point
       residue: `sd2` is a difference of two squares, so it lands at 1e-8 rather than at 0, survives
       the `||` guard, and the ratio reads ~75,000,000 (Muse N1-22, measured). The bound is the
       PUBLISHED precision rather than a chosen epsilon: `r1` prints one decimal, so any `sd2` under
       half of that last place publishes as `0.0`, and a ratio over a denominator the reader sees as
       zero cannot be read. The substituted 1 was never a measurement either. */
    const pcReason = sd2 >= PPG_SD2_MIN_MS ? null : 'sd2-below-published-precision';
    /* 🔴 THE BOUND BELONGS TO THE VALUE, NOT ONLY TO THE QUOTIENT. Until 2026-11-27 it was spent on
       `sd1sd2` alone and `sd2` shipped regardless, so one object stated a measured SD2 of `0.0 ms`
       beside a ratio refused because SD2 sits below the PUBLISHED precision — and `ellArea`
       (π·SD1·SD2) collapsed to a measured `0 ms²` with it, which `ppgdex-render.js` drew as a
       zero-width ellipse. A value this node cannot print is not a measurement; it is absent, and the
       reason above travels on the object. SD1 is untouched: it is a measurement the pair did make.
       (Residue: PpgDex Poincaré published a measured SD2 for the pair its own bound refuses.) */
    return {
      sd1: r1n(sd1),
      sd2: pcReason ? null : r1n(sd2),
      sd1sd2: pcReason ? null : r2n(sd1 / sd2),
      ellArea: pcReason ? null : Math.round(Math.PI * sd1 * sd2),
      nPairs: d.length,
      reason: pcReason
    };
  }
  // Lomb–Scargle on irregular RR for frequency-domain HRV
  /* ∅ A series with no variation has no spectrum. The detrend leaves a floating-point residue of about
     1e-24 ms² when every interval is equal and not a short binary fraction, and `hf > 0` read that
     residue as power: 300 intervals of 807.6923 ms published LF/HF 4.03 and a breath rate of 9.18 beside
     LF 0 and HF 0. The floor is 1 µs of SD, about a thousandth of the 1/1024 s interval step. */
  const RR_VAR_MIN_MS2 = 1e-6;
  /* F1 · A BEATLESS STRETCH IS NOT SUPPORT. A series span is last-minus-first, which counts every
     second between two beats as covered: a 300 s epoch holding 180 s of beatless rows published a
     295 s span, and `respRate` plus the five band figures rest on that number. The threshold is a
     RATE floor rather than a chosen epsilon — 5 s between two beats is 12 bpm, under any pulse this
     node can detect, so no measured interval reaches it and no gap below it can hide a dropout. The
     covered span subtracts those stretches and the largest one travels beside it, because a reader
     cannot tell one 180 s gap from thirty 6 s gaps from the covered span alone. The value KEEPS its
     bands: reduced coverage annotates, a discontinuity refuses (owner ruling 2026-09-17). */
  const PPG_BEAT_GAP_SEC = 5;
  function ppgSpanSupport(t) {
    if (!t || t.length < 2) return { spanSec: null, coveredSpanSec: null, maxBeatGapSec: null, nBeatGaps: null };
    const spanSec = t[t.length - 1] - t[0];
    let gapSum = 0,
      nBeatGaps = 0,
      maxGap = 0;
    for (let i = 1; i < t.length; i++) {
      const d = t[i] - t[i - 1];
      if (d > maxGap) maxGap = d;
      if (d > PPG_BEAT_GAP_SEC) {
        gapSum += d;
        nBeatGaps++;
      }
    }
    return { spanSec, coveredSpanSec: Math.max(0, spanSec - gapSum), maxBeatGapSec: maxGap, nBeatGaps };
  }
  /* PQ-1 · A SUB-1 ms² BAND IS A MEASUREMENT, AND `Math.round` PUBLISHED IT AS 0 (Heron, #12618).
     A 0.498 ms² HF band reached every surface as `0`, and on this scale 0 reads as a band holding no
     power: a reader cannot tell it from an absent band. PulseDex answers this under Tern batch 179 S2
     with the rule below and the two peers take the same one — three significant figures under 1 ms²,
     the nearest integer at or above it, and a refusal on exactly a non-finite input, which is the one
     case where no number exists. An EXACT 0 stays 0, because the `RR_VAR_MIN_MS2` floor sets the three
     bands to zero deliberately: a series with no variance carries no power, and that is a measurement.
     Rejected: a `null` under 1 ms², which throws a real measurement away (#12616 decision 2). */
  /* ── PULSE-AMPLITUDE VARIABILITY (PPGV) — briefs/PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28 ──
     Source: Kiselev AR, Posnenkova OM, Karavaev AS, Shvartz VA, Novikov MY, Gridnev VI. Frequency-
     Domain Features and Low-Frequency Synchronization of Photoplethysmographic Waveform Variability
     and Heart Rate Variability with Increasing Severity of Cardiovascular Diseases. Biomedicines
     2024;12(9):2088. doi:10.3390/biomedicines12092088 (CC BY 4.0).
     WHAT IS TAKEN: the bands (LF 0.04–0.15 Hz, HF 0.15–0.4 Hz, TP to 0.4 Hz, no VLF), the 120 s
     window with a 60 s shift, and the rule that only the three DIMENSIONLESS figures are reported
     (LF%, HF%, LF/HF) — the optical gain is an unknown coefficient, so an absolute power means
     nothing across records.
     TWO DECLARED DEPARTURES. (1) The paper takes its spectrum from the whole waveform. This takes it
     from a PER-BEAT amplitude series, `bp[peak] − bp[foot]`, because a beat carries a validity and a
     baseline sample does not. (2) The series is non-equidistant and a rejected beat stays ABSENT, so
     the spectrum is a Lomb–Scargle periodogram on the accepted beats. A spline onto a 4 Hz grid
     would put a value where the gates refused one.
     A BAND IS READ ONLY WHERE A WAVE STANDS ABOVE THE NOISE. The shares of a periodogram have a value for
     any input: a flat amplitude read LF/HF 0.35, the ratio of the band widths. The source tests each
     spectral component against band-limited noise at p = 0.05, and `pavWaves` holds that test. The rule
     and its lines were frozen before one run on made-up beats (21 of 21 cells).
     §∅: a discontinuity refuses the window with its own named reason; reduced coverage annotates it
     with `n`, `nRejected` and `coveredSpanSec` (owner ruling 2026-09-17).
     `PAV_MIN_BEATS` was stated before any amplitude series was read: 60 beats in 120 s is a mean
     beat rate of 0.5 Hz, which puts the mean Nyquist at 0.25 Hz, above the whole LF band. */
  const PAV_WIN_SEC = 120;
  const PAV_STEP_SEC = 60;
  const PAV_MIN_BEATS = 60;
  const PAV_LF_HZ = [0.04, 0.15];
  const PAV_HF_HZ = [0.15, 0.4];
  const PAV_ALPHA = 0.05; // the chance of one false wave in a window of noise
  const PAV_MAX_WAVES = 12;
  const PAV_OVERSAMPLE = 4; // search bins in each 1 / span
  /* One wave near 0.15 Hz that is not a perfect sine needs two fitted waves, and they can fall on the two
     sides of the border. So the strongest wave of each band must stand this far apart. The value has no
     source: it is the only one that was tried. */
  const PAV_MIN_SEP_HZ = 0.05;
  const PAV_MIN_WINDOWS = 5;
  const PAV_MIN_SHARE = 0.9; // of the readable windows, that hold a wave in both bands
  /* The caution prints beside the metric on every surface (brief §4, condition 7). */
  const PAV_CAUTION =
    'Pulse-amplitude variability is not heart-rate variability. The LF, HF and LF/HF of the amplitude and of the interval carry the same names and measure different things, and in the source study the same-named pairs were not correlated. A healthy LF/HF of the amplitude sits near 5, while a healthy LF/HF of the interval sits near 1.';
  const PAV_VAR_MIN = 1e-12; // on the median-normalised scale, where a beat reads about 1
  /* Solves the symmetric system `A x = b` in place, with row exchange. `null` when it is singular. */
  function pavSolve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]];
      [b[i], b[p]] = [b[p], b[i]];
      if (Math.abs(A[i][i]) < 1e-9) return null;
      for (let r = i + 1; r < n; r++) {
        const f = A[r][i] / A[i][i];
        for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
        b[r] -= f * b[i];
      }
    }
    for (let i = n - 1; i >= 0; i--) {
      for (let c = i + 1; c < n; c++) b[i] -= A[i][c] * b[c];
      b[i] /= A[i][i];
    }
    return b;
  }
  const pavDot = (a, b) => {
    let q = 0;
    for (let i = 0; i < a.length; i++) q += a[i] * b[i];
    return q;
  };
  /* The waves of one window. A constant, a trend and the waves found so far are fitted TOGETHER, so each
     wave takes its own leakage with it. The strongest wave of the residual joins while its power is above
     ln(M / alpha) times the variance that stays without it, and M counts the independent frequencies.
     The search goes to 0.4 Hz, or to the mean Nyquist when that is higher: a wave above HF must be found,
     or its leakage reads as HF. Returns the power of each band after its noise part, its share of the
     variance about the trend, and the reason that a band has no value. `null` when the series has no variance
     or span, or when `pavAxisReason` refuses its time axis. */
  /* The search goes to half the median beat rate, so its cost grows without a limit as the median step goes
     to 0. The step must thus increase, and its median must be an interval that a heart can have: 300 ms is
     the lower limit that `correctRR` uses. */
  const PAV_MIN_STEP_SEC = 0.3;
  function pavAxisReason(t) {
    const steps = [];
    for (let i = 1; i < t.length; i++) {
      const d = t[i] - t[i - 1];
      if (!(d > 0) || !Number.isFinite(d)) return 'time-axis-not-increasing';
      steps.push(d);
    }
    return steps.length && median(steps) < PAV_MIN_STEP_SEC ? 'beat-step-under-300-ms' : null;
  }
  function pavWaves(t, y) {
    const N = y.length;
    if (N < 3 || pavAxisReason(t)) return null;
    const span = t[N - 1] - t[0];
    if (!(span > 0)) return null;
    const steps = [];
    for (let i = 1; i < N; i++) steps.push(t[i] - t[i - 1]);
    const fMax = Math.max(PAV_HF_HZ[1], 0.5 / median(steps));
    const df = 1 / (PAV_OVERSAMPLE * span);
    const zMin = Math.log((fMax * span) / PAV_ALPHA);
    const bins = [];
    for (let k = PAV_OVERSAMPLE / 2; k <= Math.floor(fMax / df); k++) {
      const c = new Float64Array(N),
        s = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        const w = 2 * Math.PI * k * df * (t[i] - t[0]);
        c[i] = Math.cos(w);
        s[i] = Math.sin(w);
      }
      bins.push({ f: k * df, c, s, used: false });
    }
    const cols = [new Float64Array(N).fill(1), Float64Array.from(t, (x) => (x - t[0]) / span - 0.5)];
    const gram = /** @type {number[][]} */ ([]);
    const fit = () => {
      const m = cols.length;
      for (let a = gram.length; a < m; a++) gram.push(cols.slice(0, a + 1).map((q) => pavDot(cols[a], q)));
      const A = cols.map((_, a) => cols.map((_q, b) => (b <= a ? gram[a][b] : gram[b][a])));
      const beta = pavSolve(
        A,
        cols.map((q) => pavDot(q, y))
      );
      if (!beta) return null;
      const res = Float64Array.from(y);
      for (let a = 0; a < m; a++) for (let i = 0; i < N; i++) res[i] -= beta[a] * cols[a][i];
      return { beta, res, s2: pavDot(res, res) / (N - m) };
    };
    let now = fit();
    if (!now || !(now.s2 >= PAV_VAR_MIN)) return null;
    const variance = now.s2;
    const waves = /** @type {number[]} */ ([]);
    while (waves.length < PAV_MAX_WAVES) {
      let z = 0,
        at = -1;
      for (let k = 0; k < bins.length; k++) {
        if (bins[k].used) continue;
        const a = pavDot(now.res, bins[k].c),
          b = pavDot(now.res, bins[k].s),
          p = (a * a + b * b) / N;
        if (p > z) {
          z = p;
          at = k;
        }
      }
      // the variance WITHOUT the candidate, so a strong wave does not hide itself
      const dof = N - cols.length;
      const rest = Math.max(1e-300, (now.s2 * dof - 2 * z) / (dof - 2));
      if (at < 0 || !(z / rest >= zMin)) break;
      cols.push(bins[at].c, bins[at].s);
      const next = fit();
      if (!next) {
        cols.length -= 2;
        gram.length = cols.length;
        bins[at].used = true;
        continue;
      }
      now = next;
      for (let k = Math.max(0, at - 1); k <= Math.min(bins.length - 1, at + 1); k++) bins[k].used = true;
      waves.push(bins[at].f);
    }
    const band = (lo, hi) => {
      let sum = 0,
        top = 0,
        topHz = NaN;
      for (let j = 0; j < waves.length; j++) {
        if (!(waves[j] >= lo && waves[j] < hi)) continue;
        const a = now.beta[2 + 2 * j],
          b = now.beta[3 + 2 * j],
          p = Math.max(0, (a * a + b * b) / 2 - (2 * now.s2) / N);
        sum += p;
        if (p > top) {
          top = p;
          topHz = waves[j];
        }
      }
      return { sum, topHz };
    };
    const lf = band(PAV_LF_HZ[0], PAV_LF_HZ[1]),
      hf = band(PAV_HF_HZ[0], PAV_HF_HZ[1] + 1e-12);
    let reason = /** @type {string|null} */ (null);
    if (!(lf.sum > 0) && !(hf.sum > 0)) reason = 'no-band-wave';
    else if (!(lf.sum > 0)) reason = 'no-lf-wave';
    else if (!(hf.sum > 0)) reason = 'no-hf-wave';
    else if (!(hf.topHz - lf.topHz >= PAV_MIN_SEP_HZ - 1e-9)) reason = 'one-wave-at-the-band-border';
    /* THE SHARES DIVIDE THE VARIANCE THAT THE WHOLE FIT EXPLAINS. Two waves near each other are not
       independent, so their powers can add up to more than the variance: a sum of 149 % was seen in a window
       with a dropout. The waves share the explained part in proportion, and the ratio does not move. */
    const all = band(0, Infinity).sum,
      explained = all > 0 ? Math.max(0, 1 - now.s2 / variance) / all : 0;
    return { lf: lf.sum, hf: hf.sum, lfShare: lf.sum * explained, hfShare: hf.sum * explained, reason };
  }
  const PAV_WAVE_REASONS = ['no-band-wave', 'no-lf-wave', 'no-hf-wave', 'one-wave-at-the-band-border'];
  /* `beatSec[k]`, `amp[k]`, `ok[k]` describe beat k of the record's accepted fiducial list. `amp` is
     `null` where the beat has no amplitude; `ok` is the per-beat quality gate. `opts.t0Sec`/`t1Sec`
     bound the record's axis, `opts.seamSec` lists clock seams, and `opts.gapSpans` lists `[a, b]`
     holes in the sample axis. Pure: it reads nothing but its arguments. */
  function pulseAmpVariability(beatSec, amp, ok, opts) {
    const o = opts || {};
    const out = {
      method: 'waves above the noise in the per-beat amplitude, joint least squares, median-normalised (after Kiselev 2024)',
      windowSec: PAV_WIN_SEC,
      stepSec: PAV_STEP_SEC,
      minBeats: PAV_MIN_BEATS,
      lfPct: /** @type {number|null} */ (null),
      hfPct: /** @type {number|null} */ (null),
      lfhf: /** @type {number|null} */ (null),
      nWindows: /** @type {number|null} */ (null),
      nWindowsReadable: /** @type {number|null} */ (null),
      nWindowsValid: /** @type {number|null} */ (null),
      nBeats: /** @type {number|null} */ (null),
      nBeatsRejected: /** @type {number|null} */ (null),
      refusals: /** @type {Record<string, number>|null} */ (null),
      windows: /** @type {any[]|null} */ (null),
      reason: /** @type {string|null} */ (null),
      caution: PAV_CAUTION
    };
    const nAll = beatSec ? beatSec.length : 0;
    const accT = [],
      accA = [];
    let nFinite = 0;
    for (let k = 0; k < nAll; k++) {
      const t = beatSec[k];
      if (typeof t !== 'number' || !isFinite(t)) continue;
      nFinite++;
      const a = amp ? amp[k] : null;
      if (!(ok && ok[k]) || typeof a !== 'number' || !isFinite(a) || !(a > 0)) continue;
      accT.push(t);
      accA.push(a);
    }
    out.nBeats = accT.length;
    out.nBeatsRejected = nFinite - accT.length;
    /* The record's own median is the only scale an ADC count has. Absent, the record reports no
       PPGV at all — never a 1.0 scale, never a 0. */
    const med = accA.length ? median(accA) : NaN;
    if (!(med > 0) || !isFinite(med)) {
      out.reason = 'no-amplitude-scale';
      return out;
    }
    const t0 = typeof o.t0Sec === 'number' && isFinite(o.t0Sec) ? o.t0Sec : null,
      t1 = typeof o.t1Sec === 'number' && isFinite(o.t1Sec) ? o.t1Sec : null;
    if (t0 == null || t1 == null) {
      out.reason = 'no-time-axis';
      return out;
    }
    const seams = (o.seamSec || []).filter((s) => typeof s === 'number' && isFinite(s));
    const gaps = (o.gapSpans || []).filter((g) => g && isFinite(g[0]) && isFinite(g[1]));
    const windows = [];
    const refusals = /** @type {Record<string, number>} */ ({});
    let iAll = 0,
      iAcc = 0;
    const allT = [];
    for (let k = 0; k < nAll; k++) if (typeof beatSec[k] === 'number' && isFinite(beatSec[k])) allT.push(beatSec[k]);
    for (let w0 = t0; w0 + PAV_WIN_SEC <= t1 + 1e-9; w0 += PAV_STEP_SEC) {
      const w1 = w0 + PAV_WIN_SEC;
      while (iAll < allT.length && allT[iAll] < w0) iAll++;
      while (iAcc < accT.length && accT[iAcc] < w0) iAcc++;
      let jAll = iAll,
        jAcc = iAcc;
      while (jAll < allT.length && allT[jAll] < w1) jAll++;
      while (jAcc < accT.length && accT[jAcc] < w1) jAcc++;
      const n = jAcc - iAcc,
        nRejected = jAll - iAll - n;
      const wt = accT.slice(iAcc, jAcc);
      const sup = ppgSpanSupport(wt);
      const rec = {
        tSec: r2(w0 - t0),
        lfPct: /** @type {number|null} */ (null),
        hfPct: /** @type {number|null} */ (null),
        lfhf: /** @type {number|null} */ (null),
        n,
        nRejected,
        coveredSpanSec: sup.coveredSpanSec == null ? null : r2(sup.coveredSpanSec),
        reason: /** @type {string|null} */ (null)
      };
      let why = null;
      if (seams.some((s) => s >= w0 && s < w1)) why = 'clock-seam';
      else if (gaps.some((g) => g[0] < w1 && g[1] > w0)) why = 'time-gap';
      else if (n < PAV_MIN_BEATS) why = 'underpowered';
      else why = pavAxisReason(wt);
      let sp = null;
      if (!why) {
        const y = new Array(n);
        for (let i = 0; i < n; i++) y[i] = accA[iAcc + i] / med;
        sp = pavWaves(wt, y);
        why = sp ? sp.reason : 'no-amplitude-variance';
      }
      if (why || !sp) {
        rec.reason = why;
        const key = /** @type {string} */ (why);
        refusals[key] = key in refusals ? refusals[key] + 1 : 1;
      } else {
        rec.lfPct = r1(100 * sp.lfShare);
        rec.hfPct = r1(100 * sp.hfShare);
        rec.lfhf = r2(sp.lf / sp.hf);
      }
      windows.push(rec);
    }
    out.windows = windows;
    out.nWindows = windows.length;
    out.refusals = refusals;
    const valid = windows.filter((w) => w.reason == null);
    out.nWindowsValid = valid.length;
    if (!windows.length) {
      out.reason = 'record-shorter-than-window';
      return out;
    }
    /* A readable window has a usable signal. It is valid when it also holds a wave in both bands. */
    const lacking = PAV_WAVE_REASONS.filter((k) => k in refusals);
    out.nWindowsReadable = lacking.reduce((q, k) => q + refusals[k], valid.length);
    if (!out.nWindowsReadable) {
      out.reason = 'no-valid-window';
      return out;
    }
    if (out.nWindowsReadable < PAV_MIN_WINDOWS) {
      out.reason = 'too-few-windows';
      return out;
    }
    /* THE RECORD HAS A RATIO ONLY WHEN NEARLY EVERY READABLE WINDOW HAS ONE. A median over the few windows
       that passed is a median of the lucky ones: a weak HF wave then reads 2 for a true 4. Where a value
       is refused, the most frequent cause names it. No test against chance is added, because this share
       over 5 or more windows already puts chance below 0.0002. */
    if (valid.length / out.nWindowsReadable < PAV_MIN_SHARE) {
      out.reason = lacking.reduce((q, k) => (refusals[k] > refusals[q] ? k : q));
      return out;
    }
    out.lfPct = r1(median(valid.map((w) => w.lfPct)));
    out.hfPct = r1(median(valid.map((w) => w.hfPct)));
    out.lfhf = r2(median(valid.map((w) => w.lfhf)));
    return out;
  }
  /* A band below 100 ms² keeps three significant figures, as in PulseDex and ECGDex. The limit was 1 ms²
     once, and a band of 1.5 ms² then moved by a third
     (row 2026-12-26-ecgdex-and-ppgdex-round-a-small-band-power-to-a-whole-number). */
  function ppgBandMs2(v) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    if (v === 0) return 0;
    return Math.abs(v) >= 100 ? Math.round(v) : Number(v.toPrecision(3));
  }
  /* The bands of an epoch, and their medians over the epochs, print one decimal. Below 10 ms² they keep
     three significant figures, because one decimal gave a true 0.034 ms² as 0 (Tern #28471). */
  function ppgEpochBandMs2(v) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    return Math.abs(v) < 10 ? Number(v.toPrecision(3)) : r1(v);
  }
  /* The median of one band over at least three epochs that hold it, or null. */
  function ppgEpochBandMedian(rows, band) {
    const vals = rows.map((e) => e[band]).filter((v) => v != null && isFinite(v));
    return vals.length >= 3 ? ppgEpochBandMs2(median(vals)) : null;
  }
  /* The three robust bands and their total. DEEP-AUDIT §10: the total is DEFINED as the sum of the
     reported bands. Twelve figures drop only the floating-point dust of that sum. */
  function ppgRobustBands(rows) {
    const vlf = ppgEpochBandMedian(rows, 'vlf'),
      lf = ppgEpochBandMedian(rows, 'lf'),
      hf = ppgEpochBandMedian(rows, 'hf');
    return { vlf, lf, hf, tp: vlf != null && lf != null && hf != null ? Number((vlf + lf + hf).toPrecision(12)) : null };
  }
  /* THE LARGEST BIN OF THE HF BAND IS NOT YET A BREATH (audit 4 point 5, Tern #29119 E7). A rhythm at
     0.10 Hz with no breath in it leaves power above 0.15 Hz, and the page read that as a breath rate
     of 9.9 to 12.1. The rule, its margin and its text are those of ECGDex and PulseDex: a slope test at
     the band edge, and a test against the leakage of a stronger rhythm outside the band. The three
     copies must stay equal, and a leg compares them. The band power itself does not change.
     NOT COVERED: the second harmonic of a strong rhythm. A 40 ms rhythm at 0.10 Hz over 300 s still gives
     12, from its harmonic at 0.20 Hz, here and in ECGDex. */
  const LEAK_MARGIN = 4;
  /** @param {number[]} P power per bin @param {number} fLo first bin, Hz @param {number} df bin step, Hz
      @param {number} lo band start @param {number} hi band end @param {number} spanS record span, s
      @returns {string|null} why the band holds no peak, or null when it holds one */
  function _bandPeakRefusal(P, fLo, df, lo, hi, spanS) {
    let j = -1,
      o = -1;
    for (let k = 0; k < P.length; k++) {
      const f = fLo + k * df;
      if (f >= lo && f < hi) {
        if (j < 0 || P[k] > P[j]) j = k;
      } else if (o < 0 || P[k] > P[o]) o = k;
    }
    if (j < 0 || o < 0) return null;
    const name = 'the ' + lo + '–' + hi + ' Hz band';
    const below = j > 0 && fLo + (j - 1) * df < lo && P[j - 1] > P[j];
    const above = j + 1 < P.length && fLo + (j + 1) * df >= hi && P[j + 1] > P[j];
    if (below || above) return 'the power in ' + name + ' only rises toward a rhythm outside it, so the band holds no peak';
    const cycles = Math.abs(j - o) * df * spanS;
    if (cycles >= 1 && P[j] <= (LEAK_MARGIN * P[o]) / Math.pow(Math.PI * cycles, 2)) return 'the power in ' + name + ' is no more than a stronger rhythm outside it leaks, so the band holds no peak';
    return null;
  }
  /** The Lomb-Scargle power of the detrended series at one frequency.
      @param {number[]} t beat times, s @param {number[]} y detrended intervals, ms @param {number} f Hz
      @returns {number} */
  function _lsPower(t, y, f) {
    const w = 2 * Math.PI * f;
    /* ONE PASS PER BIN. `sin(2wt)` and `cos(2wt)` come from the double-angle identities on the
       same `sin(wt)`/`cos(wt)` this loop already needs, and the tau-shifted sums come back from the
       angle-difference identities after the loop. So the bin costs two trig calls per sample
       instead of four, over one pass instead of two. The algebra is exact, so only the last bits of
       the sums move. Residue 2026-11-08-lomb-scargle-makes-two-trig-passes-per-bin-and-sample. */
    let ss = 0,
      sc = 0,
      yC = 0,
      yS = 0,
      ccSum = 0,
      ssSum = 0,
      scSum = 0;
    for (let i = 0; i < t.length; i++) {
      const wt0 = w * t[i],
        cw0 = Math.cos(wt0),
        sw0 = Math.sin(wt0);
      ss += 2 * sw0 * cw0; // sin(2wt)
      sc += cw0 * cw0 - sw0 * sw0; // cos(2wt)
      yC += y[i] * cw0;
      yS += y[i] * sw0;
      ccSum += cw0 * cw0;
      ssSum += sw0 * sw0;
      scSum += sw0 * cw0;
    }
    const tau = Math.atan2(ss, sc) / (2 * w);
    /* cos(w(t - tau)) = cos(wt)*ct + sin(wt)*st and sin(w(t - tau)) = sin(wt)*ct - cos(wt)*st,
       which turns the four shifted sums into products of the unshifted ones. */
    const ct = Math.cos(w * tau),
      st = Math.sin(w * tau);
    const c1 = ct * yC + st * yS,
      s1 = ct * yS - st * yC,
      c2 = ct * ct * ccSum + 2 * ct * st * scSum + st * st * ssSum,
      s2 = ct * ct * ssSum - 2 * ct * st * scSum + st * st * ccSum;
    return 0.5 * ((c1 * c1) / (c2 || 1e-9) + (s1 * s1) / (s2 || 1e-9));
  }
  function lombScargle(tt, nn) {
    if (nn.length < 8) return null;
    const t = tt.map((x) => x);
    const y = nn.slice();
    // Linear detrend (Task Force) — parity with ECGDex/PulseDex; stops slow drift
    // leaking into VLF/LF. Was mean-only before 2026-06-21 (external-review WP-C).
    const N = y.length;
    let st = 0,
      sy = 0,
      stt = 0,
      sty = 0;
    for (let i = 0; i < N; i++) {
      st += t[i];
      sy += y[i];
      stt += t[i] * t[i];
      sty += t[i] * y[i];
    }
    const den = N * stt - st * st || 1e-9;
    const slope = (N * sty - st * sy) / den,
      icpt = (sy - slope * st) / N;
    for (let i = 0; i < N; i++) y[i] -= slope * t[i] + icpt;
    const bands = { vlf: [0.003, 0.04], lf: [0.04, 0.15], hf: [0.15, 0.4] };
    /* PUNCH LIST #11 — the span the beats COVER decides which bands this series can carry, not the
       window they sit in. `buildEpochs` cuts 300 s windows by the clock and gates on a beat COUNT
       (`idx.length < 5`), and the guard above gates on another (`nn.length < 8`), so an epoch holding
       8 beats across 20 s used to report a VLF whose lowest RESOLVABLE frequency (1/span = 0.05 Hz)
       sits above that band's upper edge: a number over a band with no resolvable bin in it at all.
       Such a band is `null` with a named reason, never 0 (CLAUDE.md §∅).
       A band whose LOWER edge alone is unresolvable is TRUNCATED, not absent, and reduced coverage
       ANNOTATES (owner 2026-09-17) — so `spanSec` travels with the result and the band keeps its
       value. That is the VLF case at this window: 1/300 s = 0.0033 Hz against a 0.003 Hz lower edge,
       measured on 1098 of 1098 band-reporting epochs over the nine reference nights. */
    const _support = ppgSpanSupport(t);
    const spanSec = t.length > 1 ? t[t.length - 1] - t[0] : 0;
    const resFloorHz = spanSec > 0 ? 1 / spanSec : Infinity;
    const bandRefused = (b) => resFloorHz >= bands[b][1];
    // ∅ An input that is not a number makes each band NaN, and the span is then not the cause.
    const spanReason = !nn.every(Number.isFinite) ? 'non-finite-interval' : !t.every(Number.isFinite) ? 'non-finite-beat-time' : 'span-below-band-resolution';
    const fmin = 0.003,
      fmax = 0.4,
      df = 0.002;
    /* DEEP-AUDIT-II §3.1 — Parseval calibrates against the FULL spectral support, not the band.
       `variance / total` with `total` summed over [fmin, fmax] only asserts that the in-band integral
       equals the WHOLE signal variance — true only when no power sits outside the band. When it does,
       the bands absorb it one-directionally. PpgDex inherited this from the same audit doc that
       prescribed it for ECGDex/PulseDex and then recommended PpgDex adopt it, which is how one defect
       reached three nodes.
       The calibration grid now runs to the beat series' mean-Nyquist, 1/(2·meanPPI), while the
       REPORTED bands keep their Task-Force ranges. `df` here is a fixed 0.002 Hz, so extending the
       ceiling leaves spectral resolution untouched by construction. */
    const _meanPPIs = (function () {
      let s2 = 0;
      for (let i2 = 0; i2 < N; i2++) s2 += nn[i2];
      return N ? s2 / N / 1000 : 0;
    })();
    const fNyq = _meanPPIs > 0 ? 1 / (2 * _meanPPIs) : fmax;
    const fCal = Math.max(fmax, Math.min(fNyq, 2));
    let vlf = 0,
      hfPeakP = 0,
      hfPeakF = null,
      lf = 0,
      hf = 0,
      totalFull = 0; // full-support total — the Parseval denominator
    const _pw = []; // the power of every bin, for the peak test
    for (let f = fmin; f <= fCal; f += df) {
      const P = _lsPower(t, y, f);
      const pw = P * df;
      _pw.push(P);
      totalFull += pw; // every evaluated bin — the Parseval denominator
      // The band arms are explicit ranges, so they stay bounded without further guarding.
      if (f >= bands.vlf[0] && f < bands.vlf[1]) vlf += pw;
      else if (f >= bands.lf[0] && f < bands.lf[1]) lf += pw;
      else if (f >= bands.hf[0] && f < bands.hf[1]) {
        hf += pw;
        /* ENGINE-VERIFICATION §1.6 link 1 — RETAIN THE HF ARGMAX, not just its power.
           This loop accumulated band power and threw the frequency away, so `respRate` was null on
           every PpgDex export while the modulation was demonstrably present: executed on synthetic
           135 Hz PPG with RSA planted at 0.25 Hz, respRate came back null on all 3 epochs with
           hf = 5758 / 5729 / 5657 ms². The information was measured and discarded at the last step.
           Argmax on the RAW periodogram bin `P` — deliberately not on `pw = P * df`, nor on the
           Parseval-scaled band. `df` is constant across bins and `scF` is a single scalar applied
           afterwards, so neither can change WHICH bin is largest; comparing pre-scaling keeps the peak
           independent of a calibration whose job is to make POWERS comparable, not to rank bins. */
        if (P > hfPeakP) {
          hfPeakP = P;
          hfPeakF = f;
        }
      }
    }
    let _total = vlf + lf + hf;
    // Parseval calibration — ∫PSD = signal variance, so band powers land in ms²
    // and are comparable to ECGDex/PulseDex (external-review WP-C). Ratios
    // (lfhf/lfnu/hfnu) are scale-invariant, so they are unchanged by this.
    let variance = 0;
    for (let i = 0; i < N; i++) variance += y[i] * y[i];
    variance /= N;
    if (variance < RR_VAR_MIN_MS2) {
      vlf = lf = hf = 0; // residue is not power
      hfPeakF = null;
    }
    /* THE LEAKAGE TEST NEEDS THE TRUE HEIGHT OF THE STRONGER RHYTHM (Tern #29445). The step is 0.002 Hz.
       On a record longer than 1/step, 500 s, a narrow rhythm can stand between two bins. Its bin then
       reads too low, and its own leakage passes for a breath: 0.10 Hz over 1200 s gave 9.2. So the
       search looks again around the largest bin outside the band, at a quarter of the resolution of the
       record. Only this test reads the result: the band powers and the breath peak keep their bins. */
    if (hfPeakF != null && df * spanSec > 1) {
      let o = -1;
      const outside = (f) => f < bands.hf[0] || f >= bands.hf[1];
      for (let k = 0; k < _pw.length; k++) if (outside(fmin + k * df) && (o < 0 || _pw[k] > _pw[o])) o = k;
      const f0 = fmin + o * df,
        n = Math.ceil(4 * df * spanSec);
      for (let k = -n; o >= 0 && k <= n; k++) {
        const f = f0 + (k * df) / n;
        if (f > 0 && outside(f)) _pw[o] = Math.max(_pw[o], _lsPower(t, y, f));
      }
    }
    const hfPeakNo = hfPeakF != null ? _bandPeakRefusal(_pw, fmin, df, bands.hf[0], bands.hf[1], spanSec) : null;
    if (hfPeakNo != null) hfPeakF = null;
    const scF = totalFull > 0 ? variance / totalFull : 1; // §3.1 — full support, not the band
    vlf *= scF;
    lf *= scF;
    hf *= scF;
    _total *= scF;
    const lfhf = hf > 0 ? lf / hf : null;
    const lfnu = lf + hf > 0 ? (100 * lf) / (lf + hf) : null,
      hfnu = lf + hf > 0 ? (100 * hf) / (lf + hf) : null;
    /* Task-Force identity: round the BANDS first and define totalPower as their sum, so
       vlf+lf+hf == totalPower holds EXACTLY rather than to within rounding — the same treatment
       ecgdex-dsp.js and pulsedex-dsp.js already apply. Rounding a separately-accumulated `total`
       could differ by 1 from the sum of the rounded parts, which is what it just did. */
    const _v = bandRefused('vlf') ? null : ppgBandMs2(vlf),
      _l = bandRefused('lf') ? null : ppgBandMs2(lf),
      _h = bandRefused('hf') ? null : ppgBandMs2(hf);
    /* #11 — the Task-Force identity vlf+lf+hf == totalPower is what totalPower MEANS here, so a total
       over a subset of the bands would under-report by exactly the refused band. A refused band nulls
       the total with it, and every derived figure dies with its own inputs: lfhf/lfnu/hfnu need lf AND
       hf, and respRate is the HF argmax. */
    const _anyRefused = _v == null || _l == null || _h == null;
    const _hfOK = _h != null,
      _ratioOK = _l != null && _hfOK;
    return {
      vlf: _v,
      lf: _l,
      hf: _h,
      /* The Task-Force identity still holds on the PUBLISHED parts, and the sum is cleaned of the
         binary residue three decimal addends carry (0.498 + 0.231 + 12 lands at 12.728999…). */
      totalPower: _anyRefused ? null : Number((_v + _l + _h).toPrecision(12)),
      lfhf: _ratioOK && lfhf != null ? r2(lfhf) : null,
      lfnu: _ratioOK && lfnu != null ? Math.round(lfnu) : null,
      hfnu: _ratioOK && hfnu != null ? Math.round(hfnu) : null,
      /* The support behind every band above, in seconds — present always, so a consumer never has to
         infer it from the window. The reason rides along only when a band actually refused, so a
         series with full support keeps a byte-stable shape. */
      spanSec: r2(spanSec),
      /* F1 · the support the beats actually cover, and the largest beatless stretch inside the span.
         `spanSec` keeps its meaning for every existing consumer; these two say how much of it holds
         beats. The resolution floor above still reads `spanSec`, because a band's lowest resolvable
         frequency is set by the observed baseline, not by its filling. */
      coveredSpanSec: _support.coveredSpanSec == null ? null : r2(_support.coveredSpanSec),
      maxBeatGapSec: _support.maxBeatGapSec == null ? null : r2(_support.maxBeatGapSec),
      ...(_anyRefused ? { bandReason: spanReason } : {}),
      /* §1.6 link 1 — the HF peak as a RESPIRATION RATE, breaths/min. Same method and same name as
         ECGDex's (`RSA (HF-peak of RR spectrum)`), so the Integrator's existing
         `summary.respRateBrpm = _hf.respRate` branch picks PpgDex up with no consumer change — link 3
         was already in place and had nothing to read. null when the HF band held no bin at all. */
      respRate: _hfOK && hfPeakF != null ? r2(hfPeakF * 60) : null,
      respRateMethod: _hfOK && hfPeakF != null ? 'RSA (HF-peak of RR spectrum)' : null,
      /* MET-2 · AN ABSENT RATE NAMES ITS CAUSE (§∅). Three arms reach a null here: the HF band refused
         on span, the series held no power above the variance floor, or no HF bin held any power. The
         key rides only beside a null, so every export with a rate keeps its bytes. */
      ...(_hfOK && hfPeakF != null ? {} : { respRateReason: !_hfOK ? spanReason : variance < RR_VAR_MIN_MS2 ? 'variance-below-floor' : hfPeakNo || 'no-hf-peak' })
    };
  }
  /* The contiguous runs of n kept intervals, as [start, end). A run ends where `adj[j] === false` says an
     interval was dropped, and on each side of an interval that `omit` declines. */
  function sequenceRuns(n, adj, omit) {
    const runs = [];
    let start = 0;
    for (let j = 0; j <= n; j++) {
      const out = j < n && !!(omit && omit[j]);
      if (j < n && !out && !(adj && adj[j] === false)) continue;
      if (j > start) runs.push([start, j]);
      start = out ? j + 1 : j;
    }
    return runs;
  }
  /* ── #2 treatment (2): the sequence-structure metrics SEGMENT, they do not splice ────────────────
     `dfaAlpha1` and `sampEn` read ADJACENCY, not values. Dropping a rejected interval from the series
     they see would splice two beats that were never neighbours and manufacture a pattern the record
     never held — a fabricated adjacency traded for a fabricated value, which is harder to see and no
     more honest. So the series is cut at every drop and each metric is pooled over the contiguous
     RUNS, never computed across a cut.

     Pooling happens inside the estimator, not over its outputs. DFA accumulates the squared residuals
     and the window count per SCALE across every run and fits ONE slope; SampEn sums the template
     counts A and B across every run and takes ONE log ratio. Averaging per-run α1 or per-run SampEn
     would be a different and worse estimator: a log of a ratio is not the mean of logs, and a 50-beat
     run only ever sees the small scales.

     Measured over the 27 Verity nights of this corpus: every night carries a drop (10 to 673 of them,
     median 93), so the refusal this replaces nulled BOTH metrics on 27 of 27 nights while a median
     97.7 % of each night's intervals sat in runs long enough to score.

     Splicing instead of segmenting was measured on the same nights, same estimator on both sides and
     uncapped, so the only difference was whether a window or a template may cross a cut. SampEn comes
     out HIGHER spliced on 27 of 27 nights (median 0.08, up to 0.18): a cut joins two templates that
     match nothing, the lost m+1 matches shrink A against B, and −ln(A/B) rises. α1 has no consistent
     sign — lower on 16 nights, higher on 9, unchanged on 2, |Δ| at most 0.13. ⚠️ The first draft of
     this note claimed the OPPOSITE SampEn direction, read off a per-run AVERAGE of α1 and SampEn used
     as a cheap proxy while this code was being written. The pooled estimator refuted it. An estimator
     is not a stand-in for itself.

     A run shorter than the whole-record floor (50 for DFA, 60 for SampEn) contributes nothing, and a
     night with no qualifying run reports `null` with a reason, never a number over nothing. Reduced
     coverage ANNOTATES (`CLAUDE.md` §∅): the kept share and the run count travel beside the value. */
  function dfaAlpha1Segmented(nn, runs) {
    const scales = [];
    for (let s = 4; s <= 16; s++) scales.push(s);
    /* One mean for the whole kept series. Every window below is linearly detrended, so a constant
       offset in the walk cannot reach F — which mean is used is immaterial at these scales, and the
       global one keeps a single-run call identical to the whole-record form it replaces. */
    const m = mean(nn);
    const Esum = new Float64Array(scales.length); // Σ squared residuals, pooled across runs
    const Wsum = new Float64Array(scales.length); // Σ windows, pooled across runs
    let covered = 0,
      used = 0;
    for (const run of runs) {
      const a = run[0],
        N = run[1] - run[0];
      if (N < 50) continue;
      covered += N;
      used++;
      const y = new Float64Array(N);
      let acc = 0;
      for (let i = 0; i < N; i++) {
        acc += nn[a + i] - m;
        y[i] = acc;
      }
      for (let si = 0; si < scales.length; si++) {
        const s = scales[si];
        const nWin = Math.floor(N / s);
        if (nWin < 1) continue;
        let F = 0;
        for (let w = 0; w < nWin; w++) {
          const o = w * s;
          let sx = 0,
            sy = 0,
            sxx = 0,
            sxy = 0;
          for (let i = 0; i < s; i++) {
            sx += i;
            sy += y[o + i];
            sxx += i * i;
            sxy += i * y[o + i];
          }
          const den = s * sxx - sx * sx || 1e-9;
          const b = (s * sxy - sx * sy) / den,
            aa = (sy - b * sx) / s;
          let e = 0;
          for (let i = 0; i < s; i++) {
            const r = y[o + i] - (aa + b * i);
            e += r * r;
          }
          F += e;
        }
        Esum[si] += F;
        Wsum[si] += nWin;
      }
    }
    if (!used) return null;
    const xs = [],
      ys = [];
    for (let si = 0; si < scales.length; si++) {
      if (!Wsum[si]) continue;
      const F = Math.sqrt(Esum[si] / (Wsum[si] * scales[si]));
      /* ∅ A scale with no fluctuation gives no point. `Math.log(F || 1e-9)` gave every such scale one
         floor value, so a flat series fitted a constant and published α1 = 0, and one 30 ms step in
         300 equal intervals published 3.95 where ECGDex reads 0.604. Same floor and same three-scale
         minimum as ECGDex and PulseDex. */
      if (F * F < RR_VAR_MIN_MS2) continue;
      xs.push(Math.log(scales[si]));
      ys.push(Math.log(F));
    }
    if (xs.length < 3) return { value: null, reason: 'no-fluctuation', segments: used, covered };
    const mx = mean(xs),
      myy = mean(ys);
    let num = 0,
      den = 0;
    for (let i = 0; i < xs.length; i++) {
      num += (xs[i] - mx) * (ys[i] - myy);
      den += (xs[i] - mx) * (xs[i] - mx);
    }
    return den ? { value: r2(num / den), segments: used, covered } : null;
  }
  function dfaAlpha1(nn) {
    if (nn.length < 50) return null;
    const seg = dfaAlpha1Segmented(nn, [[0, nn.length]]);
    return seg ? seg.value : null;
  }
  /* countPairs — B = phi(m) and A = phi(m+1) in ONE pass, with an EXACT prune. Not an approximation:
     it returns the same integers the nested-loop form did, verified against it on 18 966 real H10 RR
     intervals at N = 2 000 / 6 000 / 12 000 / 18 966 (identical B and A at every size, 7.8–8.7× faster).

     (1) SORT-PRUNE. A Chebyshev match needs EVERY k within tol, so |nn[i]−nn[j]| <= tol at k=0 is a
         NECESSARY condition for a match. Walking the indices ordered by nn[index] makes the only
         possible partners of i a CONTIGUOUS run, so the scan can `break` at the first j beyond tol —
         every pair skipped provably fails. On a physiological interval series with tol = 0.2·SD the
         overwhelming majority of pairs fail exactly there, which is where the speedup comes from.
     (2) ONE PASS FOR BOTH. A pair matching at m+1 necessarily matches at m, and both lengths read the
         same templates, so A is counted as a refinement of B instead of walking every pair a second time.

     THE POPULATION IS THE SAME FOR BOTH. Richman & Moorman 2000 (doi:10.1152/ajpheart.2000.278.6.H2039)
     take the first N−m templates at each length, because each of them has a follower at m. The former
     counts here were N−m for B and N−m−1 for A, so a short run read a little too high.
     `tools/oracle-beat-statistics.mjs` holds the figure against a separate count. `off` and `N` confine
     every template to ONE run. */
  function countPairsIn(nn, off, N, m, tol) {
    const n = N - m;
    let A = 0,
      B = 0;
    if (n < 2) return { A: A, B: B };
    const ord = new Array(n);
    for (let i = 0; i < n; i++) ord[i] = i;
    ord.sort(function (x, y) {
      return nn[off + x] - nn[off + y];
    });
    for (let a = 0; a < n; a++) {
      const i = ord[a];
      for (let b = a + 1; b < n; b++) {
        const j = ord[b];
        if (nn[off + j] - nn[off + i] > tol) break; // ordered ⇒ every later j is further still
        let ok = true;
        for (let k = 1; k < m; k++) {
          if (Math.abs(nn[off + i + k] - nn[off + j + k]) > tol) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        B++;
        if (Math.abs(nn[off + i + m] - nn[off + j + m]) <= tol) A++;
      }
    }
    return { A: A, B: B };
  }
  /* `tol` is ABSOLUTE here, not a multiple of SD: the whole-record caller scales it to the series it
     was handed BEFORE decimating, and passing a multiple would rescale it to the decimated SD. */
  function sampEnSegmented(nn, runs, m, tol) {
    m = m || 2;
    let A = 0,
      B = 0,
      covered = 0,
      used = 0;
    for (const run of runs) {
      const a = run[0],
        N = run[1] - run[0];
      if (N < 60) continue;
      covered += N;
      used++;
      const p = countPairsIn(nn, a, N, m, tol);
      A += p.A;
      B += p.B;
    }
    /* ∅ Three causes give no value, and each has its name. `-log(A / B)` needs a pair at each length. */
    const reason = !used ? 'no-run-over-floor' : !B ? 'no-template-pair' : !A ? 'no-longer-template-pair' : null;
    if (reason) return { value: null, reason, segments: used, covered };
    return { value: r2(-Math.log(A / B)), segments: used, covered };
  }
  function sampEn(nn, m, r) {
    m = m || 2;
    let N = nn.length;
    if (N < 60) return null;
    const sd = std(nn);
    const tol = (r || 0.2) * sd;
    // O(N²) pair-counting CAP — mirror pulsedex-dsp.js MAXN (PPGDEX-FOLLOWUPS §4 / SYNTH-TEXTURE-FOLLOWUPS §2).
    // The WHOLE-RECORD form still gets the cap: it is one run of up to the full night. Deterministic
    // uniform decimation to MAXN preserves the interval distribution; tol stays scaled to the ORIGINAL
    // SD (computed above, pre-decimation), matching PulseDex.
    //
    // The "FUTURE caller that hands SampEn a full overnight *_PPG.txt" this cap was written for has
    // ARRIVED: tools/trio-batch.mjs runs analyze() over whole nights. A CPU profile of one real night
    // (2026-07-27, 2.86 M samples) put **76.7 % of the entire PpgDex runtime inside this one function**
    // — 45.8 s of 59.7 s — because the cap still leaves N = 20 000, i.e. ~10⁹ comparisons.
    //
    // The SEGMENTED caller needs no cap, and is cheaper than this one rather than more expensive:
    // its cost is Σ nᵢ² over the runs, bounded above by (longest run)·(intervals kept). Over the 27
    // Verity nights that bound peaks at 1.2e8 against the 4e8 this cap still permits.
    const MAXN = 20000;
    if (N > MAXN) {
      const stride = Math.ceil(N / MAXN),
        dec = [];
      for (let i = 0; i < N; i += stride) dec.push(nn[i]);
      nn = dec;
      N = nn.length;
    }
    const seg = sampEnSegmented(nn, [[0, N]], m, tol);
    return seg ? seg.value : null;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  MOTION GATE  — ACC + GYRO → per-time motion index (0..1)
  // ════════════════════════════════════════════════════════════════════════
  // ── Column indices come from the HEADER, never from fixed positions ──────────────────────────────
  // Layouts legitimately vary and will keep varying. Our capture host emitted an extra
  // `timestamp [ms]` column before 2026-07-18 11:43 and not after; Polar Sensor Logger's own PPG
  // header reads `channel 0..2` where ours once read `ppg0..2`; and per-stream RATE SELECTION means
  // more variants are expected, not exceptional. A fixed index silently SHIFTS when a column appears:
  // measured on 478 real pre-11:43 files, `x` received the millisecond value, `y` received true X,
  // `z` received true Y, and true Z was discarded — with no error anywhere.
  function xyzColsFromHeader(headerLine) {
    var p = String(headerLine || '').split(';');
    var idx = { x: -1, y: -1, z: -1, ns: -1, phone: -1 };
    for (var i = 0; i < p.length; i++) {
      var h = p[i].trim().toLowerCase();
      if (/^x(\s|\[|$)/.test(h)) idx.x = i;
      else if (/^y(\s|\[|$)/.test(h)) idx.y = i;
      else if (/^z(\s|\[|$)/.test(h)) idx.z = i;
      else if (/sensor\s+timestamp/.test(h)) idx.ns = i;
      else if (/phone\s+timestamp/.test(h)) idx.phone = i;
    }
    return idx.x >= 0 && idx.y >= 0 && idx.z >= 0 ? idx : null;
  }
  /* ∅ THE TAIL MAP KNOWS THE AXES, NOT THE STAMPS. XYZ is always the tail, so a leading column cannot move
     the axes, but it moves both stamp fields, and the map used to name them `phone: 0` and `ns: 1`
     regardless. Row `2026-12-04-the-xyz-tail-map-pins-the-axes-and-guesses-both-stamp-columns` owns it:
     a leading index column read `relNs NaN` and `tMs null`, and a leading host epoch read a `tMs` 4 h
     before the row's own stamp. The device counter is an unsigned integer in every layout this reader
     knows (the consumer reads it with `BigInt`), so a pinned row whose field 1 is not one has its stamps
     elsewhere. The map then refuses the layout and the caller counts the rows, in place of a guess. */
  function tailStampsFit(p) {
    return /^\s*\d+\s*$/.test(p.length > 1 ? p[1] : '');
  }
  // Fallback for a headerless/unknown file: the LAST THREE numeric columns. The AXES are right for BOTH
  // the 5- and 6-column layouts and for any future LEADING column, because XYZ is always the tail. The
  // STAMPS are not: they sit at 0 and 1 only in the layouts this reader knows, so `tailStampsFit` refuses
  // any other layout and the caller counts the rows.
  function xyzColsByTail(p) {
    var nums = [];
    for (var k = 0; k < p.length; k++) {
      if (isFinite(parseFloat(p[k]))) nums.push(k);
    }
    if (nums.length < 3 || !tailStampsFit(p)) return null;
    return { x: nums[nums.length - 3], y: nums[nums.length - 2], z: nums[nums.length - 1], ns: 1, phone: 0 };
  }
  /* THE TAIL COLUMN MAP PINS ONCE, FROM A BOUNDED PREFIX — never per row.
     `xyzColsByTail` reads the last three NUMERIC fields of the row it gets. On a HEADERLESS file the
     caller used to re-run it for every row, so one non-numeric axis field left two numeric axis fields
     and the map SHIFTED by one column: the device timestamp became `x`. Every value stayed finite, so
     no finite check could see it. Row `2026-11-08-a-headerless-acc-row-with-a-junk-axis-shifts-the-axes`
     owns that defect. Measured on the 6-column layout, the shifted triple is also PLAUSIBLE
     (`[20, -206, 756]` mg from a `timestamp [ms]` column), so a range test cannot see it either.
     The pin reads at most 32 data rows and takes the FIRST row with the MOST numeric fields. A row
     with a junk axis field has one fewer, so it can never pin the map. A strict "every field numeric"
     test would be wrong instead: a phone stamp that `parseFloat` refuses would then pin nothing and
     lose the whole file. After the pin, a junk field yields NaN at the RIGHT column, and the finite
     check drops the row and counts it. */
  var XYZ_TAIL_PIN_ROWS = 32;
  function xyzColsPinnedFromPrefix(lines) {
    var best = null,
      bestNums = -1,
      seen = 0;
    for (var i = 0; i < lines.length && seen < XYZ_TAIL_PIN_ROWS; i++) {
      var t = String(lines[i]).trim();
      if (!t || /timestamp/i.test(t)) continue;
      var p = t.split(';');
      if (p.length < 5) continue;
      seen++;
      var n = 0;
      for (var k = 0; k < p.length; k++) {
        if (isFinite(parseFloat(p[k]))) n++;
      }
      if (n > bestNums) {
        bestNums = n;
        best = p;
      }
    }
    return best ? xyzColsByTail(best) : null;
  }
  /* §3.2 — the `…_ACCRUNS.txt` validity sidecar as wall-clock spans, one per recorded blanking run.
     A node-local copy of ECGDex's `parseAccRunsTimed`: nodes never import each other (ARCHITECTURE
     -PRINCIPLES §2). Column 0 is the run's first-sample stamp, column 5 its duration in ms. A row that
     does not parse adds no span, so a damaged sidecar can only blank LESS, never invent a run. `malformed`
     counts each such row: the gap that it stood for stays in the signal, so a reader must be told. */
  function parseAccRunsTimed(text) {
    /* ∅ A PRESENT, EMPTY SIDECAR IS NOT AN ABSENT ONE (owner-deputy ruling 2026-11-26, board
       #9027; the full reading sits on `parsePinnedRuns` in `ppgdex-dsp.js`). The writer stamps its
       own `# stream=… rule=…` header the moment it opens a new file, and that header sits in a
       64 KB buffer, so a capture that stopped before the first flush leaves exactly 0 bytes. The box
       side already names that state (`capture-host/solid_night_inputs.py` `_sidecar_unflushed`), and
       a HEADER-ONLY file is the other fact — a rule stated and no run found — which still parses
       below. So an ABSENT text answers `null`, and an EMPTY one answers a NAMED REFUSAL: the
       validity is absent here, and it is never zero runs. */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    const out = /** @type {any} */ ({ minRun: null, spans: [], emitted: 0, malformed: 0, noDuration: 0, comparable: false });
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        const mr = /\bstream=/.test(line) ? /\bmin_run=(\d+)/.exec(line) : null;
        if (out.minRun == null && mr) out.minRun = +mr[1];
        continue;
      }
      if (/^Phone timestamp;/.test(line)) continue;
      const c = line.split(';');
      if (c.length < 8) {
        out.malformed++;
        continue;
      }
      const st = parseTimestamp((c[0] || '').trim());
      /* ∅ An empty duration field is absent (Tern #24935 D8). `+''` is 0, so the row gave a span of
         0 ms and counted as an emitted run. The row adds no span; `malformed` counts it, and `noDuration` names it. */
      const durRaw = (c[5] || '').trim();
      if (!durRaw) {
        out.malformed++;
        out.noDuration++;
        continue;
      }
      const dur = +durRaw;
      if (!st || !isFinite(dur) || dur < 0) {
        out.malformed++;
        continue;
      }
      out.spans.push({ t0Ms: st.tMs, t1Ms: st.tMs + dur });
      out.emitted++;
    }
    out.comparable = out.minRun != null;
    return out;
  }
  /* `opts.runsText` is the matching `…_ACCRUNS.txt` when the caller paired one (SAMPLE-VALIDITY-ENVELOPE
     §3.2). LAST and OPTIONAL: every 1-arg call keeps its bytes, and the spans ride on the row array as
     `_blankSpans`, the idiom ECGDex's `parseDeviceACC` and MotionDex's parser of this name already use.
     The parsed sidecar itself rides as `_runsSidecar`, so a reader can tell a cleared stream from an
     unread one. */
  function parseSensorXYZ(text, opts) {
    const lines = text.split(/\r?\n/);
    const out = [];
    let ns0 = null;
    let cols = null;
    const tailCols = xyzColsPinnedFromPrefix(lines);
    let nUnmapped = 0;
    /* Same mid-file resync split as parsePPG above and as MotionDex's function OF THE SAME NAME.
       ⚠️ This is a node-local copy, not shared code — nodes never import each other (ARCHITECTURE
       -PRINCIPLES §2) and PpgDex does not inline motiondex-dsp.js. It is deliberately NOT held
       byte-equal to MotionDex's by an assertion: a parity assertion over two copies read as evidence
       of redundancy once before and cost a whole PR (#1232). The shared CONSTANTS are asserted equal
       instead, which is the part that would actually drift into disagreement. */
    let prevNsB = null,
      prevRowTMs = null,
      firstRowTMs = null,
      segNs0 = null,
      segBaseNs = 0,
      hostBackMs = 0,
      prevRelNs = NaN;
    const resyncs = [];
    let nNonFinite = 0;
    let nShort = 0;
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      if (/timestamp/i.test(t) && !cols) {
        cols = xyzColsFromHeader(t);
        if (cols) continue;
      }
      const p = t.split(';');
      /* ∅ A dropped row has a count (Tern #24935 D7). A short row and a row with a bad `x` left
         with no count, so `_nonFiniteDropped: 0` said "all rows kept" for a file that lost rows. A
         header line is no data row: a second header in a joined file gets no count. */
      const isHeaderLine = /timestamp/i.test(t);
      if (p.length < 5) {
        if (!isHeaderLine) nShort++;
        continue;
      }
      const c = cols || tailCols;
      if (!c) {
        nUnmapped++;
        continue;
      }
      const x = parseFloat(p[c.x]);
      if (!isFinite(x)) {
        if (!isHeaderLine) nNonFinite++;
        continue;
      }
      const y = parseFloat(p[c.y]),
        z = parseFloat(p[c.z]);
      /* §∅ — DROP AND COUNT, NEVER CLAMP, AND NEVER PUSH A NaN. `x` was finite-checked
         one line up since this parser was written; `y` and `z` were not, so a non-numeric or empty
         field entered the series as NaN and every consumer saw a sample the device never sent. Row
         `2026-11-08-parsesensorxyz-pushes-y-and-z-without-a-finite-check` owns that defect. The
         remedy is MotionDex's in `parseSensorXYZ` of the same name: drop the row and count it, because
         a clamped sample is a fabricated reading at the bound.
         ⚠️ THE COUNT IS A DIFFERENT COUNT FROM THE TWIN'S. MotionDex publishes
         `_implausibleDropped`, which also holds rows a plausibility test rejected. This node runs no
         plausibility test, so it publishes `_nonFiniteDropped` and claims only what it checked.
         ⚠️ THE GUARD SITS AHEAD OF THE CLOCK BOOKKEEPING, as the twin's does. A row we
         refuse must not inform resync detection or `firstRowTMs`. */
      if (!isFinite(y) || !isFinite(z)) {
        nNonFinite++;
        continue;
      }
      let relNs = NaN;
      const ts = parseTimestamp(p[c.phone >= 0 ? c.phone : 0]);
      if (ts && ts.tMs != null && prevRowTMs != null && ts.tMs - prevRowTMs < -PPG_HOST_BACK_MS) hostBackMs += ts.tMs - prevRowTMs;
      try {
        const b = BigInt(p[c.ns >= 0 ? c.ns : 1].trim());
        if (ns0 === null) ns0 = b;
        if (prevNsB !== null) {
          const devDeltaMs = Number(b - prevNsB) / 1e6;
          /* Backward steps here too, for the reason spelled out at the PPG site: a monotonic counter
             cannot run backwards through a dropout, so the host discriminator the forward test needs
             is not merely unnecessary backwards, it is unsatisfiable. Both parsers read the same
             device column of the same reconnecting device; a seam visible in one is visible in both,
             and fixing only the one the night happened to expose is how the next night finds the
             other. This parser keeps no axis, so the seam is RECORDED and `relNs` re-anchored; there
             are no anchors to drop. */
          const backward = devDeltaMs < -PPG_RESYNC_BOUND_MS;
          if (backward || devDeltaMs > PPG_RESYNC_BOUND_MS) {
            const phoneDeltaMs = ts && ts.tMs != null && prevRowTMs != null ? Math.max(0, ts.tMs - prevRowTMs) : null;
            if (backward || (phoneDeltaMs != null ? devDeltaMs - phoneDeltaMs > PPG_RESYNC_BOUND_MS : devDeltaMs > PPG_GAP_CEIL_MS)) {
              if (firstRowTMs != null && ts && ts.tMs != null && prevRowTMs != null && isFinite(prevRelNs))
                hostBackMs = _seamShiftMs(ts.tMs - firstRowTMs, prevRowTMs - firstRowTMs, prevRelNs / 1e6, hostBackMs);
              segBaseNs = firstRowTMs != null && ts && ts.tMs != null ? (ts.tMs - firstRowTMs - hostBackMs) * 1e6 : isFinite(prevRelNs) ? prevRelNs : Number(b - ns0);
              segNs0 = b;
              resyncs.push({
                idx: out.length,
                deviceStepMs: Math.round(devDeltaMs),
                phoneDeltaMs: phoneDeltaMs == null ? null : Math.round(phoneDeltaMs)
              });
            }
          }
        }
        prevNsB = b;
        relNs = segNs0 === null ? Number(b - ns0) : segBaseNs + Number(b - segNs0);
        prevRelNs = relNs;
      } catch (_e) {}
      if (ts && ts.tMs != null) {
        if (firstRowTMs === null) firstRowTMs = ts.tMs;
        prevRowTMs = ts.tMs;
      }
      out.push({ relNs, tMs: ts ? ts.tMs : null, x, y, z });
    }
    if (resyncs.length) /** @type {any} */ (out)._clockResyncs = resyncs;
    /* Unconditional, like the twin's `_implausibleDropped`: a reader must tell "nothing was dropped"
       from "this parser does not count", and a key that appears only when non-zero cannot. */
    /** @type {any} */ (out)._nonFiniteDropped = nNonFinite;
    /* Unconditional, like `_nonFiniteDropped`: a reader must tell "every row had a column map" from
       "nobody counted". A row counted here reached the parser with no usable column map at all. */
    /** @type {any} */ (out)._unmappedDropped = nUnmapped;
    /* Unconditional also: a data row with fewer than 5 fields, which is a row the write cut short. */
    /** @type {any} */ (out)._shortDropped = nShort;
    const _accRuns = parseAccRunsTimed(opts && opts.runsText);
    /* §∅ — A SIDECAR THAT FOUND NO RUN IS A MEASUREMENT, AND ITS ABSENCE IS NOT. Spans alone
       cannot carry that difference, so `_runsSidecar` rides beside them and is present exactly when a
       sidecar parsed. Absent means nobody looked, which is validity UNKNOWN. Same field and same
       reason as MotionDex's parser of this name and as ECGDex's `parseDeviceACC`. A PRESENT, EMPTY
       sidecar is a third state, and it answers the named refusal of the ruling of 2026-11-26; the
       reason below attributes that absence rather than borrowing the one that means nobody looked. */
    if (_accRuns && _accRuns.err) {
      /** @type {any} */ (out)._runsSidecarReason =
        'run sidecar present and empty (' + _accRuns.err + ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero runs';
    } else if (_accRuns) {
      /** @type {any} */ (out)._runsSidecar = _accRuns;
      if (_accRuns.spans.length) /** @type {any} */ (out)._blankSpans = _accRuns.spans;
      else if (_accRuns.malformed) /** @type {any} */ (out)._runsSidecarReason = 'the reader ran and placed no row: ' + _accRuns.malformed + ' malformed row(s)';
    }
    return out;
  }
  /* DISCRETE MOVEMENT ONSETS from a motion grid — the fiducial an apnea's terminating arousal leaves
     on an accelerometer.

     WHY THIS EXISTS SEPARATELY FROM `motion_artifact_segment`. That impulse is emitted per BEAT, so it
     requires the PPG to still be detectable — and it is precisely a large movement that destroys the
     optical signal. The quality flag therefore thins out exactly where the movement was biggest. This
     reads the inertial grid directly, so a movement that blinds the PPG still produces an onset.

     WHY ONSETS AND NOT THE INDEX. A cross-device clock fit needs INSTANTS to correlate, not a
     continuous level: `motionIndex` is already exported per epoch and cannot locate anything to better
     than the epoch. Measured on the real corpus, onsets derived this way from four inertial streams
     (chest ACC, arm ACC/GYRO/MAG) independently agreed on the same clock offset to within 12 s.

     Three conditions, all necessary — the same shape `PATAlign.findAnchors` uses and for the same
     reason: a bare threshold fires repeatedly across one long turn, and every extra hit on the SAME
     movement is a correlated vote, not an independent one. Amplitude alone is not an event. */
  /* The movement-onset threshold (rule and lines posted before the runs, board #20220 and #21476). */
  const ONSET_TRIM_PASSES = 3;
  const ONSET_MEDIAN_FACTOR = 8;
  const ONSET_FLOOR_MG = 8;
  function movementOnsets(grid, dtSec, opts) {
    opts = opts || {};
    const kSigma = opts.sigma != null ? opts.sigma : 3;
    const localBins = opts.localBins != null ? opts.localBins : Math.max(1, Math.round(5 / dtSec));
    const minGapSec = opts.minGapSec != null ? opts.minGapSec : 30;
    /* An unusable grid returns before the detector looks at anything, so the diagnostics below are
       ABSENT here rather than null: this call reached no population at all. */
    if (!grid || !grid.length || !(dtSec > 0)) return [];
    const n = grid.length;
    /* ∅ A CELL NOTHING MEASURED IS NOT A QUIET CELL, AND THIS DETECTOR READ IT AS ONE. `opts.covered`
       carries one flag per grid cell, and the owner's 2026-09-17 ruling splits the two harms it
       repairs. A gap INSIDE a candidate's local window is a DISCONTINUITY, so the candidate refuses:
       the local-maximum test compared it against cells nobody recorded. A gap elsewhere is reduced
       COVERAGE, so it annotates: the threshold statistics read the covered cells only.
       Measured 2026-11-18 on a 600 s synthetic gyro stream with five planted bursts. A 1.8 s gap over
       one burst's peak moved that onset from 300.50 s to 303.50 s, which is a 3.00 s shift of a
       fiducial whose cross-device agreement is 12 s, and the count stayed 5 with nothing marking the
       move. A 90 s quiet gap over 15 % of the cells depressed the all-cell threshold from 1.20364 to
       1.10771, so it lowers the bar for every onset in the night.
       Coverage stays OPTIONAL and LAST, so the twin in the other node and the parity gate keep their
       contract. An uncovered CANDIDATE needs no test of its own, because a structural 0 never reaches
       a positive threshold. A coverage array of the wrong length reads as UNKNOWN coverage, and the
       null diagnostics below say so.
       A cell that is not a finite number is not known either. One NaN made the threshold NaN, and each
       cell then passed it, one onset for each 30 s. Such a cell stays out of the statistics and refuses
       a candidate beside it. With no coverage array, the refusal count shows only when one occurred. */
    const cov = opts.covered && opts.covered.length === n ? opts.covered : null;
    const known = (i) => (!cov || !!cov[i]) && Number.isFinite(grid[i]);
    const cells = new Float64Array(n);
    let nStat = 0;
    for (let i = 0; i < n; i++) if (known(i)) cells[nStat++] = grid[i];
    const seen = cells.subarray(0, nStat);
    /* mean + k·SD, and never the MAD. A MAD-based threshold was tried and REJECTED: MAD tracks the
       quiet baseline, which on a differenced (jerk) grid is almost zero, so the threshold collapses and
       the detector fired 713 times in one night instead of 29. The tail this distribution carries is
       the SIGNAL, and a threshold that ignores it is not robust, it is blind.
       One strong movement must not own that tail. On made-up nights of 8 h, one get-up 20 times as
       strong as the others lifted a single mean + 3·SD above 80 of 81 planted movements. So the sum runs
       again with each cell cut at the last threshold. One hour of strong movement still hides the rest.
       A still night has no tail, and noise crosses its own mean + 3·SD: 229 to 572 onsets with no
       movement at all. Two floors stop that. One is a multiple of the median cell. The other is
       `opts.floor` in the unit of the grid, for a still sensor whose median cell is 0. */
    let thr = Infinity;
    for (let pass = 0; pass <= ONSET_TRIM_PASSES; pass++) {
      let m = 0;
      for (const x of seen) m += Math.min(x, thr);
      m /= nStat || 1;
      let v = 0;
      for (const x of seen) {
        const d = Math.min(x, thr) - m;
        v += d * d;
      }
      thr = m + kSigma * (Math.sqrt(v / (nStat || 1)) || 1);
    }
    seen.sort();
    if (nStat) thr = Math.max(thr, ONSET_MEDIAN_FACTOR * seen[nStat >> 1]);
    if (opts.floor != null) thr = Math.max(thr, opts.floor);
    const out = [];
    let last = -Infinity;
    let nRefused = 0;
    for (let c = 0; c < n; c++) {
      if (!(grid[c] >= thr) || !Number.isFinite(grid[c])) continue;
      let isMax = true;
      let windowKnown = true;
      for (let k = c - localBins; k <= c + localBins; k++) {
        if (k >= 0 && k < n && known(k) && grid[k] > grid[c]) {
          isMax = false;
          break;
        }
        if (k >= 0 && k < n && !known(k)) windowKnown = false;
      }
      if (!isMax) continue;
      /* A refusal must never SUPPRESS, so it runs before the 30 s gap test and leaves `last` alone.
         A candidate nobody can prove is not an onset, and it must not hide the next real one. */
      if (!windowKnown) {
        nRefused++;
        continue;
      }
      const sec = c * dtSec;
      if (sec - last < minGapSec) continue;
      out.push(sec);
      last = sec;
    }
    /* Unconditional, and `null` when nobody looked — the same rule and the same reason as
       `_nonFiniteDropped` in this file. A reader must tell "no candidate was refused" from "this call
       carried no coverage", and a key that appears only when non-zero cannot. */
    /** @type {any} */ (out)._refusedUncovered = cov || nRefused ? nRefused : null;
    /** @type {any} */ (out)._coveredCells = cov ? nStat : null;
    return out;
  }

  /* Full-scale points for the 0-1 motion index. NAMED because the gyro's zero-rate floor is capped at
     a fraction of GY_FULL: as two bare literals the cap and the normaliser could drift apart, and the
     failure would be silent — a cap that no longer matches the scale it is a fraction of. */
  const ACC_FULL = 120; // mg of DYNAMIC (de-gravitated) acceleration = full motion
  const GY_FULL = 40; // dps = full motion

  function analyzeMotion(accRows, gyroRows, t0Ms, durSec, magRows) {
    // magRows is LAST + optional so the historical 4-arg contract analyzeMotion(acc,gyro,t0,dur)
    // (and the shared regression suite) keeps working unchanged.
    const has = (accRows && accRows.length > 5) || (gyroRows && gyroRows.length > 5);
    if (!has) return { hasData: false };
    // build a uniform 4 Hz motion-index grid over [0, durSec]
    const dt = 0.25,
      nG = Math.max(1, Math.ceil(durSec / dt));
    const grid = new Float32Array(nG);
    /* `relNs` is the DEVICE counter and it RESTARTS AT 0 in every capture fragment. Preferring it
       blindly is a trap: hand this function a night assembled from several sessions and every fragment
       folds onto the first one's window, silently. That is not hypothetical — `trio-batch` did exactly
       this, and 99 % of a night's inertial data (229 MB of Verity ACC, of which 2.2 MB was used) was
       discarded on every fold, taking motionIndex, posture, the magnetometer features and
       movement_onset with it. Nothing errored; the numbers simply described the first two minutes.

       So the CALLER is no longer trusted to have re-based it. If `relNs` ever steps BACKWARDS across
       the input, it is per-fragment and unusable as a night-relative clock, and the absolute per-row
       stamp is used instead. Checked once, on the rows actually passed. */
    const _relNsUsable = (rows) => {
      if (!rows || rows.length < 2) return true;
      let prev = -Infinity;
      for (let i = 0; i < rows.length; i++) {
        const v = rows[i] && rows[i].relNs;
        if (!isFinite(v)) continue;
        if (v < prev) return false;
        prev = v;
      }
      return true;
    };
    const _useRelNs = _relNsUsable(accRows) && _relNsUsable(gyroRows) && _relNsUsable(magRows);
    /* §7.2 THE ANCHOR. `relNs` is the DEVICE counter and `parseSensorXYZ` rebases it to THIS stream's
       own first kept sample, so `relNs / 1e9` reads as seconds-from-the-stream-start while every
       consumer below reads it as seconds-from-the-global-`t0Ms`. The two differ by the offset between
       the inertial file's start and the PPG `t0Ms`, and that offset is not small: over the canonical
       corpus 1104 of 1413 paired ACC and PPG files start more than one 0.25 s grid cell apart, median
       0.675 s, p95 1.66 s, worst 3.5 h. So the whole motion grid slid, and a non-overlapping inertial
       file reported SATURATED coverage with no reason at all — a fabricated stillness of the §∅ class.
       Anchor the counter on the stream's own wall-clock base before measuring it against `t0Ms`, which
       is what `motiondex-dsp.js relSecOf` already does (DEEP-AUDIT-II §7.2). The counter still sets the
       SPACING, because it is the precise axis; only its ORIGIN now comes from the host stamp.
       An inertial file that does not overlap the PPG span now covers no cell, so `meanMotionIndex`
       refuses with the `no-inertial-coverage` reason it already publishes. */
    const _streamBaseMs = (rows) => {
      if (rows) for (let i = 0; i < rows.length; i++) if (rows[i] && rows[i].tMs != null) return rows[i].tMs;
      return null;
    };
    const _accBaseMs = _streamBaseMs(accRows),
      _gyroBaseMs = _streamBaseMs(gyroRows),
      _magBaseMs = _streamBaseMs(magRows);
    // ACC dynamic magnitude (de-gravitated)
    function relSecOf(r, baseMs) {
      if (_useRelNs && isFinite(r.relNs) && baseMs != null && t0Ms != null) return (baseMs - t0Ms) / 1000 + r.relNs / 1e9;
      if (r.tMs != null && t0Ms != null) return (r.tMs - t0Ms) / 1000;
      // No wall-clock anchor exists on this stream, so the counter is the only axis there is.
      if (_useRelNs && isFinite(r.relNs)) return r.relNs / 1e9;
      return null;
    }
    /* NATIVE sample rate = MEDIAN inter-sample interval, never count ÷ span (DEEP-AUDIT-III §4.1,
       re-found here as DEEP-AUDIT-V F19). `count / durSec` divides by the PPG duration, so it is the
       AVERAGE over a span the stream may not cover: a dropout stretches the span without adding
       samples, and packet loss on this hardware is routine. On one real file MotionDex read 52.00 Hz
       and PpgDex read 19 Hz for THE SAME accelerometer; a corpus scan found 103 of 386 pairs below
       0.9 of native, 68 below 0.7, worst ~12 Hz.
       Two consequences, and the second is the one that moves numbers: the surfaced KPI is labelled
       plainly "ACC Hz" and the node-export field is plain `accFs` — neither says "effective", so both
       are read as the native rate. And the rate SIZES the ~1 s gravity window below, so an
       under-stated rate makes that window too SHORT in real time and shifts the de-gravitated
       magnitude every motion metric is built on. */
    function _nativeHz(rows, baseMs) {
      if (!rows || rows.length < 3) return null;
      const d = [];
      let prev = null;
      for (let i = 0; i < Math.min(rows.length, 4000); i++) {
        const t = relSecOf(rows[i], baseMs);
        if (t == null) continue;
        if (prev != null && t > prev) d.push(t - prev);
        prev = t;
      }
      if (!d.length) return null;
      d.sort((a, b) => a - b);
      const dm = d[d.length >> 1];
      return isFinite(dm) && dm > 0 ? 1 / dm : null;
    }
    const _accHz = _nativeHz(accRows, _accBaseMs),
      _gyroHz = _nativeHz(gyroRows, _gyroBaseMs),
      _magHz = _nativeHz(magRows, _magBaseMs);
    let accMag = [];
    /** @type {number|null} */
    let nAccUnplaced = null;
    if (accRows && accRows.length > 5) {
      // gravity baseline via slow moving average — sized off the NATIVE rate (see _nativeHz above);
      // count/durSec under-states it under packet loss, which shortens this window in real time.
      const w = Math.max(3, Math.round(_accHz != null ? _accHz : accRows.length / durSec)); // ~1s
      /* THE GATE READS THE VECTOR, NOT ITS SIZE (residue
         `2026-12-22-the-optical-motion-gate-does-not-see-a-shake-across-gravity`, board #19528 L2). The
         dynamic part was |‖a‖ − movavg(‖a‖)|. A shake across gravity hardly moves the size: 300 mg on X
         with 1000 mg on Z moves ‖a‖ by about 44 mg at the peak, and the gate rejected 0 % of the beats.
         So each axis keeps its own slow baseline, and the dynamic part is the size of the three-axis
         difference from it. A shake along gravity reads the same as before.
         This is the candidate that Swift read on three still nights before it went in the node (#20605,
         word KEEPS in #20699): on each night `motionRejectedPct` stayed inside the line that the test set
         before the read. That test bounds no other output. The motion index of an epoch and the
         confidence of a beat also move, because sensor noise on three axes now adds where one size
         difference cancelled part of it. So `hfRobustLowMotion` (epoch motion ≤ `MOT_STRICT`) closes at
         a lower noise on a still wrist; the limit is unchanged (Tern #22941, LOG low). */
      const _bx = movavg(Float32Array.from(accRows.map((r) => r.x)), w),
        _by = movavg(Float32Array.from(accRows.map((r) => r.y)), w),
        _bz = movavg(Float32Array.from(accRows.map((r) => r.z)), w);
      /* §∅ — A HELD ACC READS AS STILLNESS. A recorded blanking run repeats one value, so its dynamic
         magnitude is ~0 and every cell it lands in would score "not moving", which is a reading nobody
         took. A sample inside a span from the box's `_ACCRUNS.txt` therefore reaches no cell: the cell
         stays uncovered unless the gyro measured it, and `motionCoveredAtSec` says so. */
      const _blank = Array.isArray(/** @type {any} */ (accRows)._blankSpans) ? /** @type {any} */ (accRows)._blankSpans : [];
      /* ∅ A ROW WITH NO HOST STAMP HAS NO PLACE AGAINST A SPAN (Tern #24935 D10). The spans are on
         the host clock. A row with no host stamp answered "not in a span", so a held sample in a
         blanking run gave cover. When the record has a blanking run, such a row gives no cover and
         `nAccUnplacedByBlanking` counts it. Without a blanking run the row stays valid, and the
         count is null because no row was held against a span. */
      let _unplaced = 0;
      const _inBlank = (tMs) => {
        if (tMs == null) {
          _unplaced++;
          return true;
        }
        for (const sp of _blank) if (tMs >= sp.t0Ms && tMs < sp.t1Ms) return true;
        return false;
      };
      accMag = accRows.map((r, i) => ({ s: _blank.length && _inBlank(r.tMs) ? null : relSecOf(r, _accBaseMs), v: Math.hypot(r.x - _bx[i], r.y - _by[i], r.z - _bz[i]) }));
      if (_blank.length) nAccUnplaced = _unplaced;
    }
    /* ── THE GYRO'S ZERO-RATE BIAS IS NOT MOTION ──────────────────────────────────────────────────
       ACC is de-gravitated above — `‖a − movavg(a, ~1s)‖`, each axis against its own baseline — because a raw accelerometer
       magnitude is dominated by a constant it must not be credited for. The gyroscope had no such
       treatment and has exactly the same problem: a MEMS gyro at rest does not read zero.

       MEASURED on a real 4.19 h night (Verity `0C301E3F`, 2026-08-09, 780k samples):

           gyroMag [dps]   p1 3.469   p50 3.854   p90 3.983   p99 12.405   max 353.9

       p1→p90 spans half a dps. That is not a distribution of movement, it is a FLOOR — the arm is
       still and the sensor reads ~3.85 dps regardless. Against `gyNorm`'s 40 dps full scale that
       normalises to 0.096 while de-gravitated ACC's median is 0.012, so `max(accNorm, gyNorm)` picked
       the gyro in **99.18 %** of cells and every quiet epoch carried ~0.1 of motion it had not earned.
       Mean motion index over that night: 0.110 with the pedestal, 0.044 without.

       Not cosmetic: the index gates per-pulse SQI, which becomes the `conf` on every Ganglior beat
       event — so a stationary gyroscope was quietly discounting beat confidence all night.

       WHY A FLOOR AND NOT A MOVING AVERAGE. Gravity is slowly-varying (posture), so ACC subtracts a
       ~1 s baseline. A gyro's zero-rate bias is a STATIC offset, and high-passing it the same way
       would erase sustained rotation — which is real motion and must survive. So: one robust floor per
       recording, subtracted, clamped at zero.

       ⚠️ THE FLOOR IS CAPPED, because the estimator can be wrong in the direction that hurts. On a
       recording that is mostly movement a low percentile is no longer the bias, and subtracting it
       would erase the very thing being measured. Past `GY_FULL / 4` the "floor" is motion, so it stops
       being treated as bias — the cap can only ever let MORE motion through, never less.

       NO `Math.max(0, …)` HERE, DELIBERATELY. Subtracting a 10th-percentile floor leaves ~10 % of
       samples negative, and clamping them looks prudent — but `gyroMag` has exactly ONE consumer, the
       grid accumulation below, which does `Math.max(gyCell[g], v)` into a ZERO-INITIALISED array. A
       negative can never win that comparison, so the clamp is unreachable by construction: it was
       written, the mutation check could not kill it, and dead defensive code is worse than none.
       ⚠️ That invariant is what makes this safe — a SECOND consumer of `gyroMag` must re-establish it
       or clamp for itself. */
    let gyroMag = [];
    let gyroBias = 0;
    if (gyroRows && gyroRows.length > 5) {
      const rawGy = gyroRows.map((r) => Math.sqrt(r.x * r.x + r.y * r.y + r.z * r.z));
      const sortedGy = rawGy.filter(Number.isFinite).sort((a, b) => a - b);
      const p10 = sortedGy[Math.floor(sortedGy.length * 0.1)];
      gyroBias = Math.min(isFinite(p10) && p10 > 0 ? p10 : 0, GY_FULL / 4);
      gyroMag = gyroRows.map((r, i) => ({ s: relSecOf(r, _gyroBaseMs), v: rawGy[i] - gyroBias }));
    }
    // accumulate into grid (max within each 0.25s cell)
    const accCell = new Float32Array(nG),
      gyCell = new Float32Array(nG);
    /* WHICH CELLS ACTUALLY RECEIVED A SAMPLE (bug class 3a — MULTI-SENSOR-DERIVATIONS-FOLLOWUPS §1).
       `accCell`/`gyCell` are zero-initialised, so a cell no sample ever landed in is indistinguishable
       from a cell whose sensor said "not moving" — and `motionAtSec` then reports a hard 0, which is a
       real reading. Measured before fixing: a 60-min session whose ACC stops at 30 min reads a
       saturated 1.0000 up to the cut and exactly 0.0000 after it, with the subject moving identically
       throughout; 359 of 360 post-cut samples score as low-motion. That is the MotionDex `actigraphy()`
       defect (a recording gap fabricating stillness, which then inflated a motion-gated HRV confidence)
       reproduced here. Coverage is tracked separately so absence can be reported AS absence. */
    const covCell = new Uint8Array(nG);
    for (const a of accMag) {
      if (a.s == null || !Number.isFinite(a.v)) continue;
      const g = Math.floor(a.s / dt);
      if (g >= 0 && g < nG) {
        accCell[g] = Math.max(accCell[g], a.v);
        covCell[g] = 1; // ∅ only a finite value reaches a cell, so a NaN gives no cover
      }
    }
    for (const a of gyroMag) {
      if (a.s == null || !Number.isFinite(a.v)) continue;
      const g = Math.floor(a.s / dt);
      if (g >= 0 && g < nG) {
        gyCell[g] = Math.max(gyCell[g], a.v);
        covCell[g] = 1;
      }
    }
    // normalise: accel in mg (dynamic), gyro in dps. Scale so "still" ≈ 0.
    const accNorm = (v) => Math.min(1, v / ACC_FULL); // ~120 mg dynamic = full motion
    const gyNorm = (v) => Math.min(1, v / GY_FULL); // ~40 dps = full motion
    /* `onsetGrid` is the SAME quantity WITHOUT the clip. `grid` saturates at 1.0 by design — it is a
       0-1 motion INDEX for epoch reporting and quality gating, where "moving hard" and "moving very
       hard" are usefully the same. For ONSET detection that clip is fatal: on a normal night many
       movements peg at 1.0, the peaks flatten into an indistinguishable plateau, and a sigma-threshold
       local-maximum test loses them. Measured: the clipped grid yielded 4 onsets on a night where the
       chest ACC found 29, which is below the fit's own minimum and would have made the Verity's three
       inertial streams useless to it. Unclipped, the peak structure survives. */
    const onsetGrid = new Float32Array(nG);
    for (let i = 0; i < nG; i++) {
      grid[i] = Math.max(accNorm(accCell[i]), gyNorm(gyCell[i]));
      onsetGrid[i] = Math.max(accCell[i] / ACC_FULL, gyCell[i] / GY_FULL);
    }
    /* ∅ A GAP IS NOT STILLNESS, AND A TRAILING AVERAGE SPREADS IT. `grid[i]` holds 0 for a cell no
       inertial sample reached, so `movavg(grid, 3)` divided a COVERED cell's motion by three and
       reported the gap as calm on a second the device DID measure. The window now averages the
       covered cells it holds, which leaves every value identical under full coverage. A window with
       no covered cell stays 0, and `motionCoveredAtSec` reports that absence beside it. */
    const sm = new Float32Array(nG);
    for (let i = 0; i < nG; i++) {
      let _smS = 0;
      let _smN = 0;
      for (let k = i > 2 ? i - 2 : 0; k <= i; k++) {
        if (covCell[k] !== 1) continue;
        _smS += grid[k];
        _smN++;
      }
      sm[i] = _smN ? _smS / _smN : 0;
    }
    const motionAtSec = (sec) => {
      const g = Math.floor(sec / dt);
      return g >= 0 && g < nG ? sm[g] : 0;
    };
    /* The tri-state companion `motionAtSec` cannot be (§3a). `motionAtSec` keeps its numeric contract —
       it is called on every beat in two hot loops and several callers compare it against a threshold —
       so the honesty is added ALONGSIDE it rather than by changing its return type: ask this first, and
       treat a `false` as "no evidence", never as "no motion". */
    const motionCoveredAtSec = (sec) => {
      const g = Math.floor(sec / dt);
      return g >= 0 && g < nG && covCell[g] === 1;
    };
    let _nCov = 0;
    for (let i = 0; i < nG; i++) if (covCell[i]) _nCov++;
    const motionCoveredFrac = nG ? _nCov / nG : 0;
    /* ∅ The mean over the WHOLE grid enters every uncovered cell as stillness, so an inertial
       gap reads as the BEST value on a lower-is-better scale. That is the `actigraphy()` defect
       named above, reproduced in the summary. Average the COVERED cells only, and refuse when no
       cell carries inertial data. The 3-cell smoother averages covered cells only, so every member
       of that population is honest too. */
    const _miCov = [];
    for (let i = 0; i < nG; i++) if (covCell[i]) _miCov.push(sm[i]);
    const meanMIReason = _miCov.length ? null : 'no-inertial-coverage';
    const meanMI = meanMIReason ? null : mean(_miCov);
    // display series (downsampled, per ~minute or per cell)
    const series = [];
    const stride = Math.max(1, Math.floor(nG / 600));
    /* ∅ A CELL NOTHING MEASURED IS NOT A CELL AT REST. `sm[i]` holds a structural 0 wherever the
       3-cell window held no covered cell, and it holds the NEIGHBOURS' motion wherever that window
       straddled a gap's edge. Either number drew the ribbon across a span the inertial stream never
       covered, and the scale reads lower-is-better, so an inertial gap painted the calmest stretch of
       the night. `meanMotionIndex` two lines above already refuses with `no-inertial-coverage`, so
       this file states the rule and only the display series broke it. The series now publishes `null`
       for an uncovered cell. `lineChart` in `ppgdex-render.js` drops a non-finite point AND BREAKS
       THE PATH, so the gap draws nothing rather than a line ruled across absent signal.
       Row `2026-11-18-the-ppgdex-motion-ribbon-publishes-a-zero-for-an-uncovered-cell`. */
    for (let i = 0; i < nG; i += stride) series.push({ x: (i * dt) / 60, y: covCell[i] === 1 ? r2(sm[i]) : null });
    // ── posture (LIMB orientation) — gravity vector per axis via slow moving average.
    //    NOTE: Polar Sense is worn on the WRIST or the ANKLE (ankle is common for the
    //    arterial-stiffness proxy). The wear site is NOT auto-detected, so this is the
    //    limb's orientation — an approximate, lower-reliability proxy for true body
    //    position (a chest strap / ECGDex is far better). Exposed for cross-node parity
    //    but tagged positionSource:'limb-acc' so the Integrator down-weights it heavily.
    //    null when no ACC (gyro-only sessions).
    let postureAtSec = null,
      postureDetailAtSec = null,
      _gAxis = null;
    // ── MAGNETOMETER (optional, additive) — Polar Sense 3-axis mag, Gauss, ~10 Hz, ±50 G
    //    range, ~0.0015 G (0.15 µT) LSB. EARTH-FIELD-SCALE ONLY: heading + left/right-lateral
    //    disambiguation + a calibration-free interference flag. NEVER biomagnetic HR — the
    //    cardiac field (~50 pT) is ~3000× below one LSB (see project assessment), and any
    //    pulse-rate peak in MAGN is limb micro-motion aliased through Earth's field, which the
    //    ACC/GYRO gate already captures better. magInterference is exposed as an informational
    //    SQI channel; it does NOT alter beat SQI / conf here (left to the Integrator to weight).
    const magHas = !!(magRows && magRows.length > 5);
    let magState = { has: magHas };
    if (magHas) {
      magState.ss = magRows.map((r) => relSecOf(r, _magBaseMs));
      magState.mx = magRows.map((r) => r.x);
      magState.my = magRows.map((r) => r.y);
      magState.mz = magRows.map((r) => r.z);
      magState.mag = magRows.map((r) => Math.hypot(r.x, r.y, r.z));
      /* ∅ `median([])` is NaN, and `|| 0` turned that into a 0 G session baseline — a field
         strength nothing measured. Keep the median. The two readers below refuse a baseline that
         is not finite, so no reader has to distinguish 0 G from "never measured". */
      magState.base = median(magState.mag.filter(isFinite)); // session |B| baseline (Gauss)
    }
    // tilt-compensated heading (deg) from a window-median mag vector + gravity vector (Gauss/mg)
    function tiltHeading(Mx, My, Mz, g) {
      if (g) {
        const gn = Math.hypot(g.x, g.y, g.z) || 1,
          ux = g.x / gn,
          uy = g.y / gn,
          uz = g.z / gn;
        const dot = Mx * ux + My * uy + Mz * uz; // remove field component along gravity
        const hx = Mx - dot * ux,
          hy = My - dot * uy,
          hz = Mz - dot * uz; // → horizontal field
        let ax = 0,
          ay = 0,
          az = 0;
        if (Math.abs(ux) < 0.9) ax = 1;
        else ay = 1; // ref axis ∦ gravity
        let e1x = uy * az - uz * ay,
          e1y = uz * ax - ux * az,
          e1z = ux * ay - uy * ax;
        const e1n = Math.hypot(e1x, e1y, e1z) || 1;
        e1x /= e1n;
        e1y /= e1n;
        e1z /= e1n;
        const e2x = uy * e1z - uz * e1y,
          e2y = uz * e1x - ux * e1z,
          e2z = ux * e1y - uy * e1x; // e2 = ĝ × e1
        return (Math.atan2(hx * e2x + hy * e2y + hz * e2z, hx * e1x + hy * e1y + hz * e1z) * 180) / Math.PI;
      }
      return (Math.atan2(My, Mx) * 180) / Math.PI;
    }
    if (accRows && accRows.length > 5) {
      // Sized off the NATIVE rate, as the ~1 s window above is. `count / durSec` is the session
      // average, and packet loss depresses it, which shortens this window in real time.
      const w = Math.max(3, Math.round((_accHz != null ? _accHz : accRows.length / durSec) * 2.0)); // ~2s low-pass → gravity
      const gx = movavg(Float32Array.from(accRows.map((r) => r.x)), w);
      const gy = movavg(Float32Array.from(accRows.map((r) => r.y)), w);
      const gz = movavg(Float32Array.from(accRows.map((r) => r.z)), w);
      const ss = accRows.map((r) => relSecOf(r, _accBaseMs));
      _gAxis = { gx, gy, gz, ss };
      const gStride = Math.max(1, Math.floor(ss.length / 5000));
      function gravMed(s0, s1) {
        const ex = [],
          ey = [],
          ez = [];
        for (let i = 0; i < ss.length; i += gStride) {
          if (ss[i] != null && ss[i] >= s0 && ss[i] < s1) {
            ex.push(gx[i]);
            ey.push(gy[i]);
            ez.push(gz[i]);
          }
        }
        return ex.length ? { x: median(ex), y: median(ey), z: median(ez), n: ex.length } : null;
      }
      // window-median heading (relative, uncalibrated for absolute north)
      function headingAtSec(s0, s1) {
        if (!magState.has) return null;
        const sx = [],
          sy = [],
          sz = [];
        for (let i = 0; i < magState.ss.length; i++) {
          const s = magState.ss[i];
          if (s != null && s >= s0 && s < s1) {
            sx.push(magState.mx[i]);
            sy.push(magState.my[i]);
            sz.push(magState.mz[i]);
          }
        }
        if (sx.length < 3) return null;
        const g = gravMed(s0, s1);
        return tiltHeading(median(sx), median(sy), median(sz), g);
      }
      // calibration-free interference: field wobble within a (still) window, or |B| off baseline
      /* ∅ BOTH REFUSALS HERE USED TO RETURN `false`, which this node publishes as "the
         magnetometer saw a clean field". No magnetometer and a window holding under three samples
         are not clean fields; they are windows nothing examined. `null` leaves them out of
         `magInterferencePct`'s denominator, which `:6251` already keys on `!= null`. A null cannot
         reach the lateral L/R confidence bonus below, because `headingAtSec` refuses the same
         window on the same sample floor, so `base` never carries the L/R split there. */
      function magInterfAtSec(s0, s1) {
        if (!magState.has) return null;
        const v = [];
        for (let i = 0; i < magState.ss.length; i++) {
          const s = magState.ss[i];
          if (s != null && s >= s0 && s < s1) v.push(magState.mag[i]);
        }
        /* ∅ A NON-FINITE SAMPLE IS NOT A CLEAN FIELD. The baseline used to fall back to 1 G, so a
           window of non-finite magnetometer samples reported a CLEAN field — the cleanest
           reading of a field nothing examined, which is the defect the comment above names. Hold
           the documented three-sample floor over the FINITE samples, and refuse an unexaminable
           baseline on the same line. */
        const vf = v.filter((x) => Number.isFinite(x));
        if (vf.length < 3 || !Number.isFinite(magState.base)) return null;
        const sd = std(vf),
          md = median(vf),
          bg = magState.base;
        return !!(sd > Math.max(0.03, 0.04 * bg) || Math.abs(md - bg) / bg > 0.25); // ~>4 µT wobble or >25% off baseline
      }
      // reference heading from the longest non-lateral (supine/prone/upright) spans → L/R datum.
      // Relative datum: the L/R *labels* may be mirrored without a calibration gesture (tagged).
      let refHeading = null;
      if (magState.has) {
        let sumS = 0,
          sumC = 0,
          cnt = 0;
        for (let s = 0; s < durSec; s += 30) {
          const g = gravMed(s, s + 30);
          if (!g) continue;
          const base = _posturePPG(g.x, g.y, g.z);
          if (base === 'supine' || base === 'prone' || base === 'upright') {
            const h = headingAtSec(s, s + 30);
            if (h != null) {
              const rad = (h * Math.PI) / 180;
              sumS += Math.sin(rad);
              sumC += Math.cos(rad);
              cnt++;
            }
          }
        }
        if (cnt > 0) refHeading = (Math.atan2(sumS, sumC) * 180) / Math.PI;
      }
      magState.refHeading = refHeading;
      // Rich per-window posture: { position, conf, heading, magInterf }. postureAtSec (below)
      // returns just the position STRING — the stable contract consumed by the test suite.
      postureDetailAtSec = (s0, s1) => {
        const g = gravMed(s0, s1);
        /* THE FULL-COVERAGE EXPECTATION, and a pre-stated fraction of it as the refusal line.
           `need` was `accRows.length / durSec * 30`, the session average rate. That average falls
           with the packet loss this test exists to catch, so the window only had to be as covered
           as the session: a night that lost 80 % of its ACC accepted a 30 s window holding 6 s of
           gravity, and the coverage factor below then saturated at 1. A threshold the data moves
           decides nothing (§🧾). The native rate states what full coverage IS, and
           GRAV_MIN_COVER states how much of it a window must hold. Below that line the window
           describes no continuous stretch of gravity and refuses; above it, reduced coverage
           annotates through the confidence factor (owner ruling 2026-09-17, §∅).
           MEASURED, so 0.5 is not a taste: over 2228 thirty-second windows in the first hour of 19
           corpus ACC files, window coverage is bimodal — median 0.9998, p05 0.9975, 4.08 % below
           0.5 and 4.22 % below 0.9. Almost nothing lies between. The old floor equalled a COMPLETE
           window whenever the ACC spanned the session, so it cut through the dense mass and refused
           46.6 % of those windows over a packet or two. 0.5 lands in the empty region instead. */
        const GRAV_MIN_COVER = 0.5;
        const need = (_accHz != null ? _accHz : accRows.length / durSec) * 30; // a FULLY covered 30 s window
        /* ∅ A WINDOW WITH TOO LITTLE GRAVITY COVERAGE WAS NEVER SCORED. The `conf: 0` this
           returned read as a measurement, and `:4778`'s clamp reaches a real 0 whenever no axis
           dominates, so no value test could separate the two. The interference member carried this
           node's own word for a clean field about a window nothing examined, which is the reading the
           §3a note below the epoch export already called a bug. This leg quotes no removed line,
           because a suite check reads the source for it. The refusal names itself instead. */
        if (!g || g.n * gStride < need * GRAV_MIN_COVER) return { position: 'unknown', conf: null, heading: null, magInterf: null, reason: 'low-gravity-coverage' };
        if (!(Math.hypot(g.x, g.y, g.z) > 0)) return { position: 'unknown', conf: null, heading: null, magInterf: null, reason: 'no-gravity-vector' };
        let base = _normPositionPPG(_posturePPG(g.x, g.y, g.z));
        const heading = magState.has ? headingAtSec(s0, s1) : null;
        const magInterf = magState.has ? magInterfAtSec(s0, s1) : null; // ∅ no magnetometer is not a clean field
        // split merged 'lateral' into L/R using heading offset from the supine/upright datum
        if (base === 'lateral' && heading != null && refHeading != null && !magInterf) {
          let d = heading - refHeading;
          while (d > 180) d -= 360;
          while (d < -180) d += 360;
          if (Math.abs(d) >= 30) base = d >= 0 ? 'lateral_R' : 'lateral_L';
        }
        // confidence: axis dominance × coverage × mag bonus / interference penalty
        const gn = Math.hypot(g.x, g.y, g.z) || 1,
          dom = Math.max(Math.abs(g.x / gn), Math.abs(g.y / gn), Math.abs(g.z / gn));
        let conf = Math.max(0, Math.min(1, (dom - 0.577) / (1 - 0.577)));
        conf *= Math.max(0.3, Math.min(1, (g.n * gStride) / need));
        if (magState.has && !magInterf && (base === 'lateral_L' || base === 'lateral_R')) conf = Math.min(1, conf * 1.05 + 0.05);
        if (magInterf) conf *= 0.6;
        return { position: base, conf: r2(conf), heading: heading != null ? Math.round(((heading % 360) + 360) % 360) : null, magInterf, reason: null };
      };
      postureAtSec = (s0, s1) => postureDetailAtSec(s0, s1).position; // string contract (back-compat)
    }
    return {
      hasData: true,
      grid: sm,
      onsetGrid,
      dt,
      motionAtSec,
      motionCoveredAtSec,
      motionCoveredFrac: r2(motionCoveredFrac),
      postureAtSec,
      postureDetailAtSec,
      meanMotionIndex: r2n(meanMI),
      meanMotionIndexReason: meanMIReason,
      series,
      accFs: _accHz != null ? Math.round(_accHz) : null,
      gyroFs: _gyroHz != null ? Math.round(_gyroHz) : null,
      // The zero-rate floor subtracted from this recording's gyro, in dps. Reported because a silent
      // correction cannot be checked: ~3.9 on the measured night, and a value at the GY_FULL/4 cap
      // means the estimator hit its guard rail and the recording is mostly movement.
      gyroBiasDps: gyroRows && gyroRows.length > 5 ? r2(gyroBias) : null,
      /* ∅ AN ABSENT STREAM HAS NO COUNT. A gyro-only session carries no accelerometer, and `0`
         published that as a stream the device wrote nothing for — `ppgdex-app.js` printed "0
         samples" under an em-dash rate. `accFs` already refuses the same absence (suite group
         `PPGDex F19`), so the rate and the count now agree. */
      nAcc: accRows ? accRows.length : null,
      nAccUnplacedByBlanking: nAccUnplaced,
      nGyro: gyroRows ? gyroRows.length : null,
      hasMag: magState.has,
      nMag: magRows ? magRows.length : null,
      magFs: _magHz != null ? Math.round(_magHz) : null,
      magBaseG: magState.has && Number.isFinite(magState.base) ? r2(magState.base) : null,
      refHeadingDeg: magState.has && magState.refHeading != null ? Math.round(((magState.refHeading % 360) + 360) % 360) : null
    };
  }
  // classify body position from a gravity vector (mg). Mount-independent tilt is the robust
  // axis (supine/prone ≈ flat, upright ≈ vertical). Left/right fold into 'lateral'. Mirrors
  // ECGDex's _posture/_normPosition (duplicated locally — these nodes don't share modules).
  function _posturePPG(gx, gy, gz) {
    /* ∅ — A VECTOR OF SIZE 0 HAS NO DIRECTION (Tern `v348`, D12). With `|| 1` both tests below
       failed and the last line gave 'lateral' for a filled buffer. An accelerometer at rest reads
       about 1000 mg, so a size of 0 is not a body position. */
    if (!(Math.hypot(gx, gy, gz) > 0)) return 'unknown';
    const g = Math.hypot(gx, gy, gz),
      _ux = gx / g,
      uy = gy / g,
      uz = gz / g;
    if (Math.abs(uz) >= 0.7) return uz > 0 ? 'supine' : 'prone';
    if (Math.abs(uy) >= 0.55) return 'upright';
    return 'lateral';
  }
  function _normPositionPPG(p) {
    return ['supine', 'prone', 'lateral', 'upright'].indexOf(p) >= 0 ? p : 'unknown';
  }

  /* ── SELF-PPI INTEROP TEXT — the Polar *_PPI.txt column layout, filled only where WE MEASURED ──
     PpgDex derives its PPI optically; it does not have a Polar device's telemetry. Four of the seven
     columns are that telemetry — `error estimate [ms]`, `blocker`, and the two `contact` flags — and
     this writer used to emit a literal `0;0;1;1` for them on every single row. Read back through
     `parseDevicePPI` that is `err:0, blocker:0, contact:1`: zero uncertainty, nothing blocked, skin
     contact confirmed, asserted beat by beat about four quantities this node never measured. §∅ — a
     value that was not measured is null, and in this format the null is an EMPTY FIELD, which
     `parseDevicePPI` already maps back to `null` (`isFinite(err) ? err : null`, and the same for the
     other two). The reader was ready for the honest answer before the writer gave it.

     ⚠️ Deliberately NOT substituting a PpgDex quantity that looks similar. `ppiConf` is a 0–1 weight
     and the column is MILLISECONDS — writing it there is a unit error wearing the shape of a fix. The
     clean-interval mask is close in spirit to `blocker` but means something different (our SQI/gap
     judgement, not the device flagging a beat), and quietly redefining another vendor's field is how
     a consumer ends up comparing two things that share a name. Blank says what is true: we did not
     measure this. And `contact` is the one to be most careful with — a fabricated 1 is a positive
     claim about skin contact, and even the Verity's OWN contact bit reports worn in its charger.

     Kept as a pure function so it is gate-able: the app owns the download, this owns the format. */
  const SELF_PPI_HEADER = 'Phone Data RX timestamp;PP-interval [ms];error estimate [ms];blocker;contact;contact;hr [bpm]';
  function buildSelfPPIText(r) {
    let out = SELF_PPI_HEADER + '\n';
    if (!r || !r.nn || !r.tt) return out;
    for (let i = 0; i < r.nn.length; i++) {
      const nn = r.nn[i];
      if (!isFinite(nn) || nn <= 0) continue; // no interval ⇒ no row, rather than a row of zeros
      const tMs = r.t0Ms != null && isFinite(r.tt[i]) ? r.t0Ms + Math.round(r.tt[i] * 1000) : null;
      // §5 — floating tMs must be read back with the UTC family, and fmtDateTime is second-resolution,
      // so the ISO form is built here to keep the milliseconds the device format carries.
      const ts = tMs != null ? new Date(tMs).toISOString().replace('Z', '') : '';
      // columns 3-6 are the device's telemetry: absent, therefore empty.
      out += ts + ';' + Math.round(nn) + ';;;;;' + Math.round(60000 / nn) + '\n';
    }
    return out;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  DEVICE-PPI VALIDATION  — self-PPI vs Polar *_PPI.txt (validation lane only)
  // ════════════════════════════════════════════════════════════════════════
  /* COLUMNS BY NAME, never by position when a header says otherwise (Clock Contract §2.4's rule for
     vendor stamps, applied to vendor COLUMNS). Two layouts exist and both are first-class inputs:

       SELF / PSL    Phone Data RX timestamp;PP-interval [ms];error estimate [ms];blocker;contact;…
       BOX (Verity)  Phone timestamp;sensor timestamp [ns];HR [bpm];PP-interval [ms];error estimate [ms];blocker;skin contact;…

     Reading position 1 as the interval is right for the first and reads the box's NANOSECOND SENSOR
     STAMP for the second. Measured on a real box night
     (`…/2026-08-04/Polar_VeritySense_0C301E3F_20260804225118_PPI.txt`): 194 rows, ZERO intervals in
     band, every `ppi` 0 — while the real 365 ms interval sat unread in `blocker`. `validatePPI` then
     said `usable:false, nDevice:0`, which is why it never surfaced: nothing was fabricated, so no
     gate could fire. That is a PRESENT MEASUREMENT REPORTED AS ABSENT — the mirror of §∅ — and it
     made device-PPI cross-validation impossible on every box-captured Verity night.
     The writer is NOT the thing to change: captured bytes are immutable and the corpus already
     carries this layout, so rewriting it would orphan evidence. */
  function ppiColsFromHeader(headerLine) {
    const p = String(headerLine || '').split(';');
    let ppi = -1,
      err = -1,
      blocker = -1,
      contact = -1,
      contactSupported = -1,
      hr = -1;
    for (let i = 0; i < p.length; i++) {
      const h = p[i].trim().toLowerCase();
      if (/^pp-?\s*interval/.test(h)) ppi = i;
      else if (/error\s*estimate/.test(h)) err = i;
      else if (/^blocker$/.test(h)) blocker = i;
      /* ∅ THE TWO `contact` COLUMNS ARE DIFFERENT QUANTITIES, and a last-match-wins loop stored the
         WRONG ONE. The Polar PPI flag byte is `bit0 blocker, bit1 skinContact, bit2
         skinContactSupported` (`capture-host/telemetry.py:84`, `capture-host/polar_pmd.py:743`), and
         PSL spells both of the last two `contact`, so the SELF/PSL header reads
         `…;blocker;contact;contact;hr [bpm]`. The old `else if (/contact/)` branch overwrote the
         first index with the second, so every header-read file stored CONTACT SUPPORTED — a
         capability flag the device sets once — under the name `contact`. The box layout writes one
         `skin contact` column and was always read correctly, which is why no number moved: the
         capture-host contract test pins every real row at `0;1;1`
         (`capture-host/tests/test_rec_to_psl.py:276`), so a capability of 1 and a contact of 1 are
         the same byte in this corpus. A detached sensor is where they differ, and that is exactly
         the row C6 is about. */ else if (/contact/.test(h)) {
        if (/support/.test(h) || contact >= 0) contactSupported = i;
        else contact = i;
      } else if (/^hr\b|heart\s*rate/.test(h)) hr = i;
    }
    // A header that names NO interval column is not this file; saying so beats guessing a position.
    return ppi >= 0 ? { ppi, err, blocker, contact, contactSupported, hr } : null;
  }
  function parseDevicePPI(text) {
    const lines = text.split(/\r?\n/);
    const out = [];
    let cols = null,
      headerSeen = false;
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      const p = t.split(';');
      if (p.length < 2) continue;
      if (!headerSeen && /[a-z]/i.test(p[1])) {
        // a non-numeric second field is a header row, whichever layout it announces
        headerSeen = true;
        cols = ppiColsFromHeader(t);
        /* A header that exists and names no interval column REFUSES rather than falling through to
           positional — a silent positional read of an unknown layout is how this defect happened. */
        if (!cols) return { rows: [], reason: 'ppi-header-names-no-interval-column' };
        continue;
      }
      const at = (idx) => (idx >= 0 && idx < p.length ? parseFloat(p[idx]) : NaN);
      const ppi = cols ? at(cols.ppi) : parseFloat(p[1]);
      if (!isFinite(ppi)) continue;
      const ts = parseTimestamp(p[0]);
      const err = cols ? at(cols.err) : parseFloat(p[2]);
      const blocker = cols ? at(cols.blocker) : parseFloat(p[3]);
      const contact = cols ? at(cols.contact) : parseFloat(p[4]);
      /* ∅ A DEVICE THAT DOES NOT OFFER THE BIT MEASURED NO CONTACT. `skinContactSupported = 0` is
         the device saying it cannot report contact, so the status byte beside it carries no reading
         and enters as `null`, never as a 0 that reads like "no skin". `capture-host/telemetry.py:109`
         takes the same road for the same byte, and returns `None` there. */
      const contactSupported = cols && cols.contactSupported >= 0 ? at(cols.contactSupported) : NaN;
      const _contactMeasured = isFinite(contactSupported) && contactSupported === 0 ? null : isFinite(contact) ? contact : null;
      /* ∅ AND THE HR COLUMN IS A SCALAR LIKE ANY OTHER. Reading the box layout correctly surfaces a
         column this parser never saw before, and the Verity writes 0 into it for whole nights — the
         documented all-zero device HR. 0 bpm is not a measurement, so it takes the same
         physiological band the sibling parsers apply (`ecgdex-dsp parseDeviceHR` at 20–260) and
         becomes null rather than entering as a rate. Fixing the columns must not import the defect
         the column audit was about. */
      /* WITH NO HEADER THE RATE IS FIELD 6 OF THE FIXED 7-FIELD FORM, NOT THE LAST FIELD (Tern `v348`,
         D13). The last field of a short row is another quantity: an error estimate of 45 ms read as
         45 bpm, inside the band below. A shorter row gives a null rate. */
      const _hrRaw = cols && cols.hr >= 0 ? at(cols.hr) : p.length >= 7 ? parseFloat(p[6]) : Number.NaN;
      const hr = isFinite(_hrRaw) && _hrRaw >= 20 && _hrRaw <= 260 ? _hrRaw : null;
      out.push({
        tMs: ts ? ts.tMs : null,
        ppi,
        err: isFinite(err) ? err : null,
        blocker: isFinite(blocker) ? blocker : null,
        contact: _contactMeasured,
        contactSupported: isFinite(contactSupported) ? contactSupported : null,
        hr
      });
    }
    return out;
  }
  /* ABSENT AND EMPTY ARE DIFFERENT SITUATIONS, and the caller could not tell them apart.
     `hasData:false` covered both "no *_PPI.txt was loaded" and "one was loaded and the device wrote
     nothing into it", so the UI said "load the device PPI file to cross-validate" — advice that is
     actionable in the first case and misleading in the second, because the user already did.

     It WAS the second case, categorically, and that is no longer true — the claim is corrected here
     rather than deleted, because the reason it changed is the useful part. Re-measured 2026-08-13 over
     132 `_PPI.txt` in the capture corpus: 108 are header-only and 17 carry real intervals, up to
     29 329 unblocked in one night. The split is not random and it is not firmware version — it is
     CAPTURE MODE. Every header-only file is phone-captured; every file with data is a box capture from
     2026-08-05 onward. (Consistent with the Verity's known SDK-mode behaviour, where PPI reports
     permanently invalid.) So `filePresent` still distinguishes "you have nothing to compare" from
     "your device produced nothing to compare", and the second is now a statement about HOW the night
     was captured, not about the hardware. Do not re-derive "the Verity never emits PPI" from an
     all-phone sample — that inference was made once already and this paragraph is its correction. */

  /* THE COMPARISON MUST CORRECT BOTH SIDES, or it measures our artifact rejection instead of the two
     detectors (mirrors ECGDex `validateRR`, which Malik-corrects self AND device before comparing).
     The asymmetry is large and it points the WRONG WAY, which is what makes it worth a comment rather
     than a line of code. Measured through the real pipeline on 2026-08-08: `nn` reaching this function
     is already corrected (rMSSD 59.3), while the raw firmware series reads 103.6 — so an uncorrected
     comparison shows the device 75 % HIGHER and invites exactly one conclusion, that our detector is
     over-smoothing. Correcting the device the same way costs 306 beats and brings it to 53.6, i.e.
     dRMSSD 10.7 %: the firmware series carried MORE artifact, not less. The uncorrected reading does
     not merely exaggerate the disagreement, it inverts its direction.
     rMSSD is a first-difference statistic, which is precisely where unequal artifact handling lands;
     the MEANS agreed to 8 ms (0.74 %) the whole time. Correction uses PpgDex's own optical threshold
     on both sides, not ECGDex's 0.20 Malik rule — pulse-arrival jitter is larger than R-peak jitter
     (see `correctRR`). Note SDNN stays looser than rMSSD (14.8 / 22.5 % on two nights): it is a
     whole-record spread, so it also absorbs genuine coverage differences between the two series. */
  function _ppiCorrect(vals) {
    // correctRR wants a time axis; the intervals ARE the axis, so accumulate them.
    const tt = [];
    let acc = 0;
    for (let i = 0; i < vals.length; i++) {
      acc += vals[i] / 1000;
      tt.push(acc);
    }
    const c = correctRR(vals, tt);
    return { out: c.nn, nc: c.nCorr };
  }

  /* ── DETECTOR STABILITY vs AVERAGING TIME (overlapping Allan deviation) ────────────────────────
     WHAT THIS IS, because the method is borrowed and the application is not obvious. Allan deviation
     is clock metrology's standard answer to "does this error shrink if I average longer?" — a single
     SD cannot answer it, because for several common noise types SD DIVERGES as N grows (NIST/Riley
     SP 1065). Here it is applied not to a clock but to the DISAGREEMENT between two beat detectors
     watching the same heart: our optical foot detector and the device's own firmware detector. The
     physiology is common to both, so it cancels in the difference, and what remains is detector noise
     alone. That difference series is a genuine two-oscillator comparison, which is ADEV's native case.

     ⚠️ The input must be PHASE (a time-error series), not intervals. RR/PPI intervals are a FREQUENCY
     series, and a heart is not an oscillator with stationary noise — run raw intervals through this
     and the curve is dominated by respiratory sinus arrhythmia and sleep-stage drift, i.e. it measures
     HRV with an instrument built to make HRV disappear. Measured on 2026-08-08: the detector
     difference gives slope −1.007 (pure jitter, 45.8 ms/beat → 0.02 ms at 40 min), while the same
     night's beat times against a uniform grid give −0.307 and stall at 27 ms. Different questions.

     WHY THE SLOPE IS THE ANSWER and the magnitude is not: −1 jitter that averages away · −½ benign ·
     0 A FLOOR that averaging cannot remove · +½ wander · +1 deterministic drift. A −1 slope with no
     floor is what licenses treating a SUSTAINED divergence as a real fault rather than accumulated
     noise — without it that inference is an assumption.

     THREE IMPLEMENTATIONS, DELIBERATELY, AND GATED AGAINST EACH OTHER. `capture-host/allan.py` works
     in the phase domain via the second difference; `integrator-tch.js allanDeviation` works in the
     frequency domain via overlapping averages; this is the frequency form again because PpgDex cannot
     reach either (Python is a different lane, and inlining the Integrator's TCH module into this
     bundle for one function is not worth it — while promoting it to the shared spine would re-stamp
     all 8 provenance fragments, §👥.3, for that same one function). The two formulations are
     algebraically equivalent and were verified to agree to every reported digit across all 12 τ on a
     real night; `tests/dex-tests.js` pins this against BOTH siblings so a third variant cannot drift. */
  const ALLAN_MIN_PAIRS = 64; // below this the octave ladder has too few τ to fit a slope at all
  function allanFromPhase(phaseMs, tau0Sec) {
    // PHASE → FRACTIONAL FREQUENCY: y[i] = (x[i+1] − x[i]) / tau0. This is the change of variable that
    // makes the overlapping-average form apply; it is why this matches the phase-domain sibling.
    const y = [];
    for (let i = 1; i < phaseMs.length; i++) {
      const v = (phaseMs[i] - phaseMs[i - 1]) / tau0Sec;
      if (!isFinite(v)) return [];
      y.push(v);
    }
    const N = y.length;
    if (N < 3) return [];
    const pre = new Float64Array(N + 1);
    for (let j = 0; j < N; j++) pre[j + 1] = pre[j] + y[j];
    const out = [];
    for (let m = 1; 2 * m + 1 <= N; m *= 2) {
      let sum = 0,
        cnt = 0;
      for (let i = 0; i + 2 * m <= N; i++) {
        const d = (pre[i + 2 * m] - pre[i + m]) / m - (pre[i + m] - pre[i]) / m;
        sum += d * d;
        cnt++;
      }
      if (cnt < 8) break; // an estimate from a handful of terms is wider than the answer it gives
      out.push({ tau: m * tau0Sec, adev: Math.sqrt(sum / (2 * cnt)), n: cnt });
    }
    return out;
  }
  /* Slope midpoints between the canonical exponents, and the SAME vocabulary as capture-host/allan.py
     `_NOISE`. Kept verbatim on purpose: two lanes naming the same curve differently is a defect a
     reader cannot see. Drift is the open-ended top, so it is the fall-through rather than a table edge
     — an edge no slope can fail makes the fall-through unreachable. */
  const ALLAN_NOISE = [
    [-0.75, 'white/flicker-phase', 'jitter — averages away fast'],
    [-0.25, 'white-frequency', 'benign; averaging helps as √N'],
    [0.25, 'flicker-frequency', 'A FLOOR — more averaging buys nothing'],
    [0.75, 'random-walk-frequency', 'wanders; a longer fit is worse than a short one']
  ];
  /* The OLS fit WITH its uncertainty. Mirrors `clock.js _ckAllanSlope` term for term — this node
     did not delegate to it because `PpgDex.html` inlined no `clock.js` until 2026-10-29, and a realm
     without the module still runs this code. The duplication is structural, which is why the parity gate pins the two lanes'
     ANSWERS rather than trusting them to stay equal by inspection.
     ⚠️ The SE is a LOWER BOUND — overlapping ADEV points are correlated (adjacent taus reuse most of
     the same samples) while OLS assumes independent residuals. Do not tighten 1.96 to 1 SE believing
     that is the more rigorous choice; it is the less rigorous one. */
  function allanSlopeFit(points) {
    const pts = (points || []).filter((p) => p.adev > 0 && p.tau > 0);
    if (pts.length < 3) return null; // two points fit any line and cannot be checked
    const xs = pts.map((p) => Math.log10(p.tau)),
      ys = pts.map((p) => Math.log10(p.adev));
    const k = xs.length;
    const mx = mean(xs),
      my = mean(ys);
    let sxy = 0,
      sxx = 0;
    for (let i = 0; i < k; i++) {
      sxy += (xs[i] - mx) * (ys[i] - my);
      sxx += (xs[i] - mx) * (xs[i] - mx);
    }
    if (!(sxx > 0)) return null;
    const b = sxy / sxx,
      a = my - b * mx;
    let ss = 0;
    for (let i = 0; i < k; i++) {
      const e = ys[i] - (a + b * xs[i]);
      ss += e * e;
    }
    return { slope: b, se: Math.sqrt(ss / (k - 2) / sxx), nTau: k };
  }
  /* The scalar form, KEPT: `channelStability` consumes a bare slope and rounds at its own call site,
     and that output sits in a committed fixture. New data arrives through `allanSlopeFit`, per the
     back-compat rule — never by changing an existing return shape. */
  function allanSlope(points) {
    const f = allanSlopeFit(points);
    return f ? f.slope : null;
  }
  /* NAME THE NOISE TYPE — OR REFUSE TO. Resolved 2026-08-16; this was the THIRD copy of the rule and
     the one the joint fix missed (it landed in `clock.js` and `capture-host/allan.py` as #1227).

     The old form tested a strict `<` against a POINT ESTIMATE and ROUNDED the slope in the returned
     record, so the digit that decided the answer was not even in the output: -0.7501 classified as
     white/flicker-phase and -0.7500 as white-frequency, both reporting slope -0.75, with `meaning`
     flipping between "averages away" and "helps as √N" — the field a consumer branches on. Our own
     ECGDex pair sits exactly there (slope -0.7500, OLS SE 0.0204, so the -0.75 edge is INSIDE the CI).

     Now: given `se`, an edge within 1.96·SE leaves `noise` as **null** and names the candidates
     instead. `null`, never a string like 'ambiguous' — a truthy sentinel passes the guard callers
     actually write (`if (cls.noise)`), which would reintroduce the bug inside its own fix. `slope` is
     returned UNROUNDED; round at display.

     `se`/`nTau` are optional and LAST, so every pre-existing caller keeps the pre-SE contract by
     construction rather than by promise.

     WHY 1.96·SE AND NOT RILEY EDF: equivalent degrees of freedom is a function of THE NOISE TYPE, so
     computing a confidence interval in order to DECIDE the noise type is circular exactly at a
     boundary. See the brief for the lag-1 autocorrelation route, which removes the circle rather than
     bounding it — and note that adopting it moves all three lanes or none. */
  function classifyAllan(sl, se, nTau) {
    if (sl == null || !isFinite(sl)) return null; // an unknown is not a noise type
    /* Number(): the table rows are mixed tuples `[edge, name, meaning]`, so TS reads `r[0]` as
       `string | number`. The old signature took an untyped `sl` and the comparison went unchecked;
       narrowing `sl` to a number is what surfaced it. Coerce at the boundary, once. */
    const edges = ALLAN_NOISE.map((r) => Number(r[0]));
    /* `se > 0` alone: null/undefined/NaN all compare false. se === 0 and se == null both skip the
       refusal, and that is a DECISION — no SE means the pre-SE contract, while an SE of exactly 0
       means the log-log points fall exactly on a line, the one case where the exponent IS known
       exactly. Do not read 0 as "measured and perfectly certain" on real data. */
    const half = se > 0 ? 1.96 * se : 0;
    const straddled = edges.filter((e) => sl - half < e && e < sl + half);
    let name = null,
      meaning = null;
    for (let i = 0; i < ALLAN_NOISE.length; i++) {
      if (sl < Number(ALLAN_NOISE[i][0])) {
        name = ALLAN_NOISE[i][1];
        meaning = ALLAN_NOISE[i][2];
        break;
      }
    }
    if (name == null) {
      name = 'drift';
      meaning = 'deterministic — fit and remove it, never average through it';
    }
    if (straddled.length) {
      const cands = [];
      for (let i = 0; i < ALLAN_NOISE.length; i++) {
        const lo = i === 0 ? -Infinity : Number(ALLAN_NOISE[i - 1][0]);
        if (sl - half < Number(ALLAN_NOISE[i][0]) && sl + half > lo) cands.push(ALLAN_NOISE[i][1]);
      }
      if (sl + half > Number(ALLAN_NOISE[ALLAN_NOISE.length - 1][0])) cands.push('drift');
      return {
        slope: sl,
        slopeSE: se == null ? null : se,
        nTau: nTau == null ? null : nTau,
        noise: null,
        candidates: cands,
        meaning: 'the slope sits within 1.96 SE of a category boundary — the noise TYPE is not supported by this fit; branch on `slope`, not on a label'
      };
    }
    return { slope: sl, slopeSE: se == null ? null : se, nTau: nTau == null ? null : nTau, noise: name, candidates: null, meaning: meaning };
  }
  /* ══ THE DEVICE'S OWN BEATS AS A REFEREE FOR OURS (owner order 2026-10-04) ══════════════════════
     The firmware inserts one `156` row per detected beat (`markO2BeatMarkers`, published as
     `beatMarkerSec`). Wren settled what they ARE by the device's own word rather than by inference:
     across three nights, **304/304 PLETHA `156`s carry `beat=1` and every `beat=1` sits on a `156`**,
     at 48–53/min against a PR of 48–60. Cross-stream alignment was tried first and is NOT identifiable
     (PLETHA is a separately beat-marked waveform with its own `156`s and no device clock, so it is not
     a subsequence of `_PPG.txt`) — the flag is what decides it.

     ⚠️ WHAT THIS MEASURES IS A LATENCY, NOT AN ERROR, AND READING IT AS AGREEMENT IS THE TRAP.
     The marker records the firmware's DETECTION instant, so it sits a fixed lag after our own foot:
     measured ~184–200 ms with a MAD of 8 ms (`tests/dex-tests.js`, real corpus). A comparator that
     published that ~190 ms as "disagreement" would report a working detector as broken. So the median
     is published as `latencyMedianMs` — named for what it is — and **the agreement is its DISPERSION**.

     WHY THIS PAIRS BY TIME WHERE `ecgdex-dsp.js alignFirmwareRR` PAIRS BY INDEX, which is the one place
     this twin deliberately departs from its model. The H10's `_RR.txt` carries ARRIVAL stamps, so
     differencing against them measures BLE batching (median −79 ms, SD 299 ms) and ECGDex must ignore
     the axis and align interval-to-interval. Here both series are positions in the SAME FILE on the
     SAME device-crystal grid, so the axis is shared by construction and time pairing is identifiable —
     and it is the only pairing that can see the latency at all, because an index pairing is invariant
     to it. Everything else is ECGDex's discipline kept: re-fit per window, REPORT the fan instead of
     averaging over it, and an absolute floor of one sample period.

     THE FLOOR IS THE INSTRUMENT, NOT THE DATA (§🧾). One ADC sample at `O2_ADC_HZ` is 8.000 ms, and a
     disagreement below one sample is not a detectable disagreement — a beat lands on a sample. That
     the measured MAD IS 8 ms means this detector already sits at the sampling floor; the criterion is
     pre-stated from the crystal rate rather than fitted to the night it judges.

     NOT A SECOND SENSOR (`R5-HR-TRIPLET-REFERENCE` §4). This is a second ESTIMATOR on one sensor and
     one stream — no inter-device clock offset and no cross-channel common mode, which is its whole
     value as a detector check, and exactly why it is not a fourth corner for the σ work. Sound for
     intervals and for detector timing VARIABILITY; never for absolute PAT. */
  const BEAT_PAIR_TOL_SEC = 0.3; // same tolerance `detectorStability` uses — one beat, not one night
  const BEAT_ALIGN_MIN_PAIRS = 300; // mirrors ecgdex RR_ALIGN_MIN_PAIRS: for a median to mean anything
  const BEAT_ALIGN_WINDOWS = 10; // deciles — enough to see a trend, few enough to stay populated
  function _medianOf(a) {
    if (!a.length) return null;
    const b = Array.prototype.slice.call(a).sort((x, y) => x - y);
    const m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }
  /* Pairs our feet to the device's markers by TIME and returns the lag and its dispersion, or a
     REFUSAL carrying its reason. Never a number over too few pairs: §∅ — an unmeasured dispersion is
     null, and `{ ok: false, reason }` says which floor was not met rather than publishing a 0. */
  function alignDeviceBeats(selfSec, deviceSec, opts) {
    const tol = (opts && opts.maxPairSec > 0 ? opts.maxPairSec : BEAT_PAIR_TOL_SEC) || BEAT_PAIR_TOL_SEC;
    const fs = opts && opts.fs > 0 ? opts.fs : O2_ADC_HZ;
    const sampleMs = 1000 / fs;
    const nSelf = selfSec ? selfSec.length : 0,
      nDev = deviceSec ? deviceSec.length : 0;
    if (!nSelf || !nDev) return { ok: false, reason: 'no-series', nSelf, nDevice: nDev };
    const dev = Array.prototype.slice.call(deviceSec).sort((a, b) => a - b);
    /* TWO PASSES (Tern #25230, D14). The first pass gives each foot its nearest free marker, and it
       serves only for the median lag. With one pass, the first foot in the tolerance took the marker:
       a false foot 80 ms before the true one added its lead to the latency (272 ms for a lag of
       192 ms), and the true foot counted as unmatched. The second pass gives each marker to the free
       foot whose lag is nearest to that median, inside the same tolerance.
       THE LIMIT: the rule cannot repair a record with false feet on more than half of its beats.
       The first median is then the lag of the false feet, and the second pass follows it. */
    const firstLagMs = [],
      usedDev = new Uint8Array(dev.length);
    for (let k = 0; k < nSelf; k++) {
      const t = selfSec[k];
      let lo = 0,
        hi = dev.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (dev[mid] < t) lo = mid + 1;
        else hi = mid;
      }
      let bi = lo,
        best = Math.abs(dev[lo] - t);
      if (lo > 0 && Math.abs(dev[lo - 1] - t) < best) {
        bi = lo - 1;
        best = Math.abs(dev[lo - 1] - t);
      }
      // ONE device marker per foot: a marker already claimed cannot match a second foot, or a dropout
      // in our own train pairs two feet to one marker and the lag spread reads as detector jitter.
      if (best < tol && !usedDev[bi]) {
        usedDev[bi] = 1;
        firstLagMs.push((dev[bi] - t) * 1000);
      }
    }
    if (firstLagMs.length < BEAT_ALIGN_MIN_PAIRS) {
      return { ok: false, reason: 'under-min-pairs', nSelf, nDevice: nDev, matched: firstLagMs.length, minPairs: BEAT_ALIGN_MIN_PAIRS };
    }
    const firstMedMs = _medianOf(firstLagMs);
    // The feet in time order, so that the second pass reads a window of them for each marker.
    const order = [];
    for (let k = 0; k < nSelf; k++) order.push(k);
    order.sort((a, b) => selfSec[a] - selfSec[b]);
    const usedSelf = new Uint8Array(nSelf),
      pairs = [];
    let from = 0;
    for (const [bi, d] of dev.entries()) {
      while (from < nSelf && selfSec[order[from]] <= d - tol) from++;
      let pick = -1,
        pickOff = Infinity;
      for (let q = from; q < nSelf; q++) {
        const k = order[q];
        const t = selfSec[k];
        if (t >= d + tol) break;
        if (usedSelf[k]) continue;
        const off = Math.abs((d - t) * 1000 - firstMedMs);
        if (off < pickOff) {
          pickOff = off;
          pick = k;
        }
      }
      if (pick >= 0) {
        usedSelf[pick] = 1;
        pairs.push([pick, bi]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const lagMs = [],
      atSec = [],
      pairIdx = [];
    for (const [k, bi] of pairs) {
      lagMs.push((dev[bi] - selfSec[k]) * 1000); // POSITIVE = the device detected LATER, which is the expectation
      atSec.push(selfSec[k]);
      // Both indices, so the interval view can require a pair to be CONSECUTIVE in both trains.
      pairIdx.push([k, bi]);
    }
    const matched = lagMs.length;
    if (matched < BEAT_ALIGN_MIN_PAIRS) {
      return { ok: false, reason: 'under-min-pairs', nSelf, nDevice: nDev, matched, minPairs: BEAT_ALIGN_MIN_PAIRS };
    }
    const med = _medianOf(lagMs);
    const mad = _medianOf(lagMs.map((v) => Math.abs(v - med)));
    /* THE FAN, per decile, for ECGDex's reason: a single median hides a pairing that decays with beat
       index, and a comparison whose pairing silently degrades produces a number rather than an error. */
    const step = Math.floor(matched / BEAT_ALIGN_WINDOWS),
      byWindow = [];
    for (let w = 0; w < BEAT_ALIGN_WINDOWS; w++) {
      const slice = lagMs.slice(w * step, w === BEAT_ALIGN_WINDOWS - 1 ? matched : (w + 1) * step);
      /* ∅ AN EMPTY DECILE IS null, NEVER 0. My first version wrote `+(_medianOf(slice) || 0)`, which
         the `|| 0` fleet gate caught at this line — and it was right twice over: the coalesce turns an
         UNMEASURED decile into a plausible 0 ms lag, and it is dead today only because the
         `slice.length` guard happens to precede it. A dead `|| 0` beside a live absence is how the next
         refactor ships a zero for a missing measurement. */
      const m = slice.length ? _medianOf(slice) : null;
      byWindow.push(m == null || !Number.isFinite(m) ? null : +m.toFixed(2));
    }
    const seen = byWindow.filter((v) => v != null);
    const spreadMs = seen.length ? Math.max.apply(null, seen) - Math.min.apply(null, seen) : null;
    return {
      ok: true,
      reason: null,
      nSelf,
      nDevice: nDev,
      matched,
      unmatchedSelf: nSelf - matched,
      unmatchedDevice: nDev - matched,
      latencyMedianMs: +med.toFixed(2),
      latencyMadMs: +mad.toFixed(2),
      sampleMs: +sampleMs.toFixed(3),
      // The criterion, pre-stated from the crystal rate: a disagreement under one ADC sample is not a
      // detectable disagreement. NOT a pass/fail on the latency itself, which is a device property.
      madWithinOneSample: mad <= sampleMs,
      byWindow,
      // The fan across deciles. A stable lag is the licence to read one median as the whole night's.
      latencySpreadMs: spreadMs == null ? null : +spreadMs.toFixed(2),
      pairTolSec: tol,
      // The matched pairs themselves, for the interval view below. Not exported in the node-export —
      // `validateBeats` consumes them and publishes only statistics.
      _pairSelf: atSec,
      _pairDev: atSec.map((t, i) => t + lagMs[i] / 1000),
      _pairSelfIdx: pairIdx,
      spanSec: atSec.length ? +(atSec[atSec.length - 1] - atSec[0]).toFixed(1) : null
    };
  }
  /* The published summary — `alignDeviceBeats` plus the interval view, which is the latency-invariant
     half and the one directly comparable to ECGDex's `rr_delta_median <= 8 ms`. Differencing both
     trains removes any constant lag, so a disagreement here is a disagreement about RHYTHM rather than
     about when a beat is called. */
  function validateBeats(selfSec, deviceSec, opts) {
    const al = alignDeviceBeats(selfSec, deviceSec, opts);
    if (!al.ok) return al;
    // Recomputed from `opts` rather than read off `al`: the refusal and the success shapes are a union
    // and `checkJs` cannot narrow `al.sampleMs` through the early return above. Deriving it from the
    // same inputs keeps ONE definition of the floor instead of casting the narrowing away.
    const sampleMs = 1000 / (opts && opts.fs > 0 ? opts.fs : O2_ADC_HZ);
    /* ⚠️ THE INTERVALS ARE DIFFERENCED OVER THE MATCHED PAIRS, NOT OVER THE RAW TRAINS, and my first
       version did the latter. Index-aligning `selfPPI[i]` against `devPPI[i]` from zero assumes the two
       trains start on the same beat and never diverge — so one missed foot shifts every later pair by
       one beat and the delta reads as rhythm disagreement. The oracle caught it on the real corpus:
       `ppiDeltaMedianMs` tracked the MATCH RATE rather than the detectors (5.26 ms at 99.81 % matched,
       85.34 ms at 79.74 %), which is a measurement of the pairing, not of what the pairing exists to
       compare. The time alignment above already establishes which beat is which, so the honest
       interval view differences CONSECUTIVE matched pairs — and requires them to be consecutive in BOTH
       trains, because a pair straddling a beat either side skipped would span two intervals on one
       side and one on the other. ECGDex re-fits an offset per window for the same reason; here the
       per-beat pairing supersedes an offset, which is what sharing the axis buys. */
    // Defaulted rather than cast: the union of the refusal and success shapes leaves these optional to
    // `checkJs`, and an empty array makes the loop below a no-op instead of a throw if the shape ever
    // changes — which is the direction a comparator should fail in.
    const ps = al._pairSelf || [],
      pd = al._pairDev || [],
      pi = al._pairSelfIdx || [],
      d = [];
    let straddled = 0;
    for (let i = 1; i < ps.length; i++) {
      const consecutive = pi[i][0] === pi[i - 1][0] + 1 && pi[i][1] === pi[i - 1][1] + 1;
      if (!consecutive) {
        straddled++;
        continue;
      }
      d.push(Math.abs((ps[i] - ps[i - 1]) * 1000 - (pd[i] - pd[i - 1]) * 1000));
    }
    const selfPPI = { length: Math.max(0, selfSec.length - 1) },
      devPPI = { length: Math.max(0, deviceSec.length - 1) };
    const ppiDeltaMedian = d.length ? _medianOf(d) : null;
    const pub = Object.assign({}, al);
    // The pair arrays are working state, not an export field: they are per-beat and would multiply the
    // node-export's size by the beat count for no reader.
    pub._pairSelf = undefined;
    pub._pairDev = undefined;
    pub._pairSelfIdx = undefined;
    delete pub._pairSelf;
    delete pub._pairDev;
    delete pub._pairSelfIdx;
    return Object.assign(pub, {
      nSelfPPI: selfPPI.length,
      nDevicePPI: devPPI.length,
      // The population the interval statistic was actually computed over, and what it had to skip.
      // Published because a median over 40 % of the beats is a different claim from one over 99 %.
      nPpiPairs: d.length,
      nPpiStraddled: straddled,
      // THE latency-invariant statistic. Compare this with ECGDex's 8 ms, never `latencyMedianMs`.
      ppiDeltaMedianMs: ppiDeltaMedian == null ? null : +ppiDeltaMedian.toFixed(2),
      ppiDeltaWithinOneSample: ppiDeltaMedian == null ? null : ppiDeltaMedian <= sampleMs
    });
  }
  /* Pairs two beat-time series (SECONDS, on the same axis) and returns the stability of their
     disagreement. `maxPairSec` rejects a beat with no counterpart rather than pairing it across a
     dropout — a fabricated pair injects a step the curve would read as wander. */
  /* A REFUSAL HAS A NAME. Six causes gave one bare null, so a reader could not tell a short record from
     a device that wrote no usable marker. The return value stays null, because each caller tests it.
     The optional `diag` object takes the cause and its counts: `too-few-feet`, `too-few-markers`,
     `too-few-pairs`, `no-time-span`, `short-curve` or `no-slope`. On success `diag.reason` is null.
     With finite times, 64 pairs always give a time span and a curve, so `no-time-span` and
     `short-curve` are guards that no made-up input has reached. */
  function detectorStability(selfSec, fwSec, maxPairSec, diag) {
    const nSelf = selfSec ? selfSec.length : 0,
      nDevice = fwSec ? fwSec.length : 0;
    const refuse = (reason, matched) => {
      if (diag) Object.assign(diag, { reason, nSelf, nDevice, matched: matched == null ? null : matched, minPairs: ALLAN_MIN_PAIRS });
      return null;
    };
    if (!selfSec || nSelf < ALLAN_MIN_PAIRS) return refuse('too-few-feet');
    if (!fwSec || nDevice < 3) return refuse('too-few-markers');
    const tol = maxPairSec || 0.3;
    /* ONE MARKER PAIRS WITH ONE FOOT (Tern `v349`, D14). The search below had no such guard, so a
       false foot inside the tolerance took the marker of its true neighbour a second time: 660 feet
       paired with 600 markers, the share read 100 %, and the curve read the false feet as detector
       noise. Which foot keeps a marker that two feet reach? Not the first: a false foot can come
       before the true one. Not the nearest to the marker: the marker comes after its foot by the
       latency of the device, so a false foot after the true one is nearer. The foot whose lag is
       nearest to the median lag of the record keeps it. That median is read over the markers that
       only one foot reaches. With no such marker the nearest foot keeps it. The markers are sorted
       first, as `alignDeviceBeats` does: the search needs that order. */
    const fw = Array.prototype.slice.call(fwSec).sort((a, b) => a - b);
    const footMark = new Int32Array(selfSec.length).fill(-1),
      reach = new Int32Array(fw.length);
    for (let k = 0; k < selfSec.length; k++) {
      const t = selfSec[k];
      let lo = 0,
        hi = fw.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (fw[mid] < t) lo = mid + 1;
        else hi = mid;
      }
      let bi = lo,
        best = Math.abs(fw[lo] - t);
      if (lo > 0 && Math.abs(fw[lo - 1] - t) < best) {
        bi = lo - 1;
        best = Math.abs(fw[lo - 1] - t);
      }
      if (best < tol) {
        footMark[k] = bi;
        reach[bi]++;
      }
    }
    const lone = [];
    for (let k = 0; k < selfSec.length; k++) if (footMark[k] >= 0 && reach[footMark[k]] === 1) lone.push(selfSec[k] - fw[footMark[k]]);
    const midLag = lone.length ? median(lone) : 0;
    const claimFoot = new Int32Array(fw.length).fill(-1),
      claimDist = new Float64Array(fw.length);
    for (let k = 0; k < selfSec.length; k++) {
      const m = footMark[k];
      if (m < 0) continue;
      const d = Math.abs(selfSec[k] - fw[m] - midLag);
      if (claimFoot[m] < 0 || d < claimDist[m]) {
        claimFoot[m] = k;
        claimDist[m] = d;
      }
    }
    const pairs = [];
    for (let m = 0; m < fw.length; m++) if (claimFoot[m] >= 0) pairs.push([claimFoot[m], m]);
    pairs.sort((a, b) => a[0] - b[0]);
    const ph = [],
      bt = [];
    for (let q = 0; q < pairs.length; q++) {
      const t = selfSec[pairs[q][0]];
      ph.push((t - fw[pairs[q][1]]) * 1000);
      bt.push(t);
    }
    if (ph.length < ALLAN_MIN_PAIRS) return refuse('too-few-pairs', ph.length);
    const tau0 = (bt[bt.length - 1] - bt[0]) / (bt.length - 1);
    if (!(tau0 > 0)) return refuse('no-time-span', ph.length);
    const curve = allanFromPhase(ph, tau0);
    if (curve.length < 3) return refuse('short-curve', ph.length);
    const fit = allanSlopeFit(curve);
    const cls = classifyAllan(fit && fit.slope, fit && fit.se, fit && fit.nTau);
    if (!cls) return refuse('no-slope', ph.length);
    if (diag) diag.reason = null;
    let best = curve[0];
    for (const p of curve) if (p.adev < best.adev) best = p;
    return {
      nPaired: ph.length,
      pairedPct: r1((100 * ph.length) / selfSec.length),
      tau0Sec: r2(tau0),
      taus: curve.length,
      /* UNROUNDED — rounding the slope in the DATA is what made the boundary case invisible: two
         records printing -0.75 with opposite noise types. Round at display. */
      slope: cls.slope,
      slopeSE: cls.slopeSE,
      nTau: cls.nTau,
      noise: cls.noise,
      /* Present and null on the success path too, matching the two sibling lanes. A key that appears
         only on failure forces every consumer into a defensive read and makes the three records
         differently shaped for no reason — parity is the property the cross-lane gate protects. */
      candidates: cls.candidates,
      meaning: cls.meaning,
      /* ⚠️ `…Ms` IS A MISNOMER, kept for back-compat — see the same note in `clock.js`. Phase is fed
         in ms and τ in seconds, so `adev` is ms/s: a RATE. PpgDex keeps its own copy of this because
         it ran without `clock.js` until 2026-10-29 and some realms still do, so the two must stay in step by hand. */
      atShortestMs: r2(curve[0].adev),
      atLongestMs: curve[curve.length - 1].adev,
      atShortestPpm: r2(curve[0].adev * 1000),
      atLongestPpm: curve[curve.length - 1].adev * 1000,
      tauMaxSec: Math.round(curve[curve.length - 1].tau),
      /* The averaging window a measurement built on this pair should actually use — the principled
         replacement for a window length chosen by intuition. On a pure-jitter pair it is simply the
         longest τ measured, and saying so is more honest than implying a minimum was found. */
      optimalTauSec: Math.round(best.tau),
      curve: curve.map((p) => ({ tau: r2(p.tau), adev: p.adev, n: p.n }))
    };
  }
  /* ── PER-CHANNEL DETECTOR AGREEMENT, REFERENCE-FREE (three-cornered hat) ─────────────────────────
     The Verity streams THREE optical channels in the SAME ROWS. Detect independently on each and you
     have three observers of one pulse on one axis, so the shared physiology cancels in every pairwise
     difference and what remains is detector disagreement. Allan deviation of each pairwise difference
     gives the SUM of two channels' noise; the classic three-cornered-hat split then separates them:

         sigma_i(tau)^2 = 1/2 ( AVAR(i-j,tau) + AVAR(i-k,tau) - AVAR(j-k,tau) )

     That is per-channel noise WITH NO REFERENCE — nothing here is assumed to be correct, which is the
     whole point and why it works where no gold standard exists. (Same identity `integrator-tch.js`
     applies across NODES; this applies it across CHANNELS of one sensor.)

     ⚠️ NOISE, NOT CORRECTNESS — AND THIS SUITE HAS ALREADY BEEN BITTEN BY THE DIFFERENCE.
     A three-cornered hat is blind to anything that moves all three corners together. The concrete
     case is not hypothetical: PPGDEX-OPTICAL-POLARITY (#1200) shipped for three weeks with `orient()`
     choosing the wrong sign, and ALL THREE CHANNELS AGREED ON THE WRONG SIGN — feet ~900 ms early on
     every channel simultaneously. Under that failure the mutual differences stay small, the noise
     stays independent, the non-negativity check stays clean, and this function reports three healthy
     channels at slope -1. It would have been green on every night the polarity was wrong.
     So: a clean result says the three observers disagree with each other by very little. It says
     NOTHING about whether all three are looking at the right feature of the waveform. `polarity` is
     carried in the return for exactly that reason — never publish the agreement without it.

     ⚠️ AND THE CHANNELS ARE NOT INDEPENDENT OPTICS — THE HARDWARE SAYS SO. The Verity Sense carries
     SIX LEDs of ONE wavelength (green) in a symmetric ring around a central detector. So the three
     exported channels do not differ in wavelength, and they are not three separate sensors: they
     differ in ILLUMINATION GEOMETRY over largely the same tissue volume, read through a shared
     optical front end. (Consistent with VIGIL-DEEP-ANALYSIS §6, which refuted multi-wavelength motion
     fusion for this device on the "near-identical green channels" ground — the ring geometry is why.)
     Everything common to that front end therefore CANCELS in the pairwise differences: motion at the
     site, contact pressure, ambient leakage, perfusion change. The per-channel sigma below is the
     INDEPENDENT RESIDUAL — a LOWER BOUND on a channel's true timing noise, never an estimate of it,
     and the bound is loose in exactly the conditions that matter most (a moving or poorly-coupled
     wrist). Do not read a small sigma as a quiet channel; read it as "this channel adds little of its
     OWN noise on top of whatever all three share".
     This is NOT the refuted fusion idea re-proposed: that combined channels to cancel motion, which
     the shared wavelength makes impossible. This decomposes noise, and is explicit that it cannot see
     the motion term at all.

     Validity is COMPUTED, not assumed: a negative split variance means the sources are not independent
     enough for the identity to hold, so `negativeVarianceTaus` is published and a tau that goes
     negative yields null for that channel rather than a clamped zero pretending to be a measurement. */
  const TCH_MIN_TRIPLES = 200; // below this the octave ladder cannot support a slope fit
  const TCH_PAIR_TOL_SEC = 0.15; // a beat with no counterpart within this is not a triple
  function detectorAgreementTriplet(trains, opts) {
    if (!trains || trains.length !== 3) return null;
    for (const t of trains) if (!t || t.length < TCH_MIN_TRIPLES) return null;
    const tol = (opts && opts.tolSec) || TCH_PAIR_TOL_SEC;
    const near = (arr, t) => {
      let lo = 0,
        hi = arr.length - 1;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (arr[m] < t) lo = m + 1;
        else hi = m;
      }
      let bi = lo,
        b = Math.abs(arr[lo] - t);
      if (lo > 0 && Math.abs(arr[lo - 1] - t) < b) {
        bi = lo - 1;
        b = Math.abs(arr[lo - 1] - t);
      }
      return { t: arr[bi], d: b };
    };
    /* Roll-call on channel 0. Legitimate ONLY because all three are in the same rows: correspondence
       is exact, not an alignment estimate, so there is no offset to fit and none to decay. (The ECGDex
       attempt paired 63.6 % against 99.8 % here for precisely that reason.) A beat missing from either
       other channel is DROPPED, never matched across a gap. */
    const A = [],
      B = [],
      C = [];
    for (const t of trains[0]) {
      const b = near(trains[1], t),
        c = near(trains[2], t);
      if (b.d < tol && c.d < tol) {
        A.push(t);
        B.push(b.t);
        C.push(c.t);
      }
    }
    if (A.length < TCH_MIN_TRIPLES) return null;
    const tau0 = (A[A.length - 1] - A[0]) / (A.length - 1);
    if (!(tau0 > 0)) return null;
    const ph = (X, Y) => X.map((v, i) => (v - Y[i]) * 1000);
    const ab = allanFromPhase(ph(A, B), tau0),
      ac = allanFromPhase(ph(A, C), tau0),
      bc = allanFromPhase(ph(B, C), tau0);
    const nT = Math.min(ab.length, ac.length, bc.length);
    if (nT < 3) return null;
    /** @type {{tau:number, adev:number|null}[][]} — an empty literal infers as never[][] under checkJs */
    const per = [[], [], []];
    let neg = 0;
    for (let i = 0; i < nT; i++) {
      const v = [ab[i].adev * ab[i].adev, ac[i].adev * ac[i].adev, bc[i].adev * bc[i].adev];
      const split = [0.5 * (v[0] + v[1] - v[2]), 0.5 * (v[0] + v[2] - v[1]), 0.5 * (v[1] + v[2] - v[0])];
      let bad = false;
      for (let c = 0; c < 3; c++) if (split[c] < 0) bad = true;
      if (bad) neg++;
      for (let c = 0; c < 3; c++) per[c].push({ tau: ab[i].tau, adev: split[c] >= 0 ? Math.sqrt(split[c]) : null });
    }
    const chans = per.map((curve) => {
      /* Built explicitly rather than filtered: `.filter(p => p.adev > 0)` does not NARROW the type
         (a filter is not a type predicate), so the nulls a refused tau legitimately produces stay in
         the signature and every downstream read is "possibly null". */
      const pts = [];
      for (const q of curve) if (q.adev != null && q.adev > 0) pts.push({ tau: q.tau, adev: q.adev });
      const sl = allanSlope(pts);
      return {
        sigmaShortestMs: pts.length ? r2(pts[0].adev) : null,
        sigmaLongestMs: pts.length ? pts[pts.length - 1].adev : null,
        slope: sl == null ? null : r2(sl),
        curve: curve.map((p) => ({ tau: r2(p.tau), adev: p.adev }))
      };
    });
    return {
      /* The PAIRWISE curves the split was derived from. Published for two reasons: a reader can see
         the input to the identity rather than only its output, and it makes the reconstruction
         checkable — sigma_i^2 + sigma_j^2 must equal AVAR(i-j) EXACTLY, which holds only when the
         split coefficients are exactly 1/2. That is the one assertion able to catch a wrong
         coefficient: scaling all three sigma equally leaves the ORDERING intact and log-log SLOPE is
         scale-invariant, so every other property survives a mis-scaled split unchanged. */
      pairwise: { AB: ab.map((p) => p.adev), AC: ac.map((p) => p.adev), BC: bc.map((p) => p.adev) },
      nTriples: A.length,
      triplePct: r1((100 * A.length) / trains[0].length),
      tau0Sec: r2(tau0),
      taus: nT,
      negativeVarianceTaus: neg,
      /* The identity's own independence check. Non-zero ⇒ the three channels are not independent
         enough at those tau and the split there is not a measurement. Published, never hidden. */
      independent: neg === 0,
      channels: chans,
      /* Carried so the agreement can never be read without it — see the polarity warning above. */
      polarity: (opts && opts.signs) || null,
      polarityUnanimous: opts && opts.signs ? opts.signs.every((s) => s === opts.signs[0]) : null,
      scope: 'per-channel detector NOISE (independent residual only); says nothing about whether all three channels are reading the correct waveform feature'
    };
  }
  function sdnnOf(rr) {
    if (!rr || rr.length < 2) return 0;
    const m = mean(rr);
    let s = 0;
    for (let i = 0; i < rr.length; i++) s += (rr[i] - m) * (rr[i] - m);
    return Math.sqrt(s / (rr.length - 1));
  }
  function validatePPI(selfNN, devicePPI, opts) {
    if (!devicePPI) return { hasData: false, filePresent: false };
    /* API sweep F013 — `parseDevicePPI` refuses with `{ rows: [], reason }`, and `.length` on that
       object is undefined. The refusal reached the caller as an empty file; now its reason does. */
    if (!Array.isArray(devicePPI) && devicePPI.reason) return { hasData: false, filePresent: true, reason: devicePPI.reason };
    if (!devicePPI.length) return { hasData: false, filePresent: true };
    /* `source` names WHICH firmware produced the comparison series, because PpgDex now has two and
       they are not interchangeable: the Verity `_PPI.txt` is a wrist device's own interval estimate,
       while `o2ring-marker` is the finger ring's inserted `156` beat rows. A reader who cannot tell
       them apart cannot judge the result — different sensor, different site, different detector. */
    const source = (opts && opts.source) || 'device-ppi';
    /* ∅ THE STORED `contact` BIT NOW REACHES THE FILTER (C6). The parser kept it and nothing read it,
       so a row the device wrote while it touched no skin entered the comparison as a measurement, and
       a `contact 0` series published the same device rMSSD, SDNN and agreement as a worn one. A 0 here
       is the device reporting NO skin contact, which is absence of a reading and not a reading of
       zero, so those rows leave the series the way a blocker-flagged row already does.
       `contact == null` STAYS: the O2Ring marker road writes no contact field at all, and the PSL
       writer leaves the column empty where it measured nothing (`buildSelfPPIText` above), so an
       absent bit is no accusation. `nDeviceContactZero` publishes the count whenever it fires, and
       stays off the object otherwise, which keeps every clean fixture's bytes. */
    /* 🔴 F1 (item 319) · THE BIT GOVERNS THE DEVICE'S OWN INTERVALS AND NOTHING ELSE, and the shape
       below says so rather than leaving one count to answer for two arms. Report 319 asks for the
       contact-0 stamps as a mask over the beat axis, applied to `nn`. Decision 2026-12-06 (board
       #13539, CLAUDE.md §7) declines that mask on two measurements already in hand:
         · the bit is a VOTE, never a verdict — memory `verity-contact-bit-lies` measured it asserting
           skin contact in the charging dock, and for ten hours on a desk. It outranks the optics in
           one direction only, which is "contact says worn, optics say not". A beat the waveform
           found inside a contact-0 span is the INVERSE case, where the bit carries no authority.
         · the two stamps sit on different clocks — the stability leg below states it: a `_PPI.txt`
           carries the host's ARRIVAL stamps, so a difference against our `relSec` feet measures BLE
           transport jitter. A mask built from those stamps places the span by the wrong clock.
       So the remedy is a NAMED SCOPE, not an invented placement. `contactFilterScope` says which arm
       the filter reached, and `selfContactFilterReason` says why the other one takes none. Both ride
       the `_contactZero > 0` condition, so a night with a worn sensor throughout keeps its bytes. */
    const PPG_SELF_CONTACT_REASON = 'device-stamps-are-host-arrivals-off-the-beat-axis';
    const _devKept = devicePPI.filter((d) => d.ppi > 300 && d.ppi < 2000 && (d.blocker == null || d.blocker === 0));
    const _contactZero = _devKept.reduce((n, d) => n + (d.contact === 0 ? 1 : 0), 0);
    /* ∅ AND THE ROWS THAT CARRY NO READING AT ALL ARE COUNTED TOO (Shrike ABS-gate 935 S2).
       `nDeviceContactZero` counts the `0` cells alone, so a `_PPI.txt` whose contact column the
       writer left empty on every row published no count and read as a worn night. Those rows STAY in
       the series — an absent bit is no accusation, as the banner above sets out — but a clean device
       arm now has to be EARNED rather than assumed: the pair below gives the filter's own population,
       so a reader can see that it examined nothing. The O2Ring marker road takes no count, because it
       writes no contact field at all: there the absence is a property of the SOURCE and not of the
       night, and one count per row would read as a finding about the recording. */
    const _contactAbsent = source === 'o2ring-marker' ? 0 : _devKept.reduce((n, d) => n + (d.contact == null ? 1 : 0), 0);
    const dev = _devKept.filter((d) => d.contact !== 0).map((d) => d.ppi);
    /* A window the device says it never touched refuses with ITS OWN reason, because "too sparse"
       and "the sensor was off the skin" ask the reader for different actions. The app's unusable
       branch reads this field (§∅: a new refusal reason makes every explaining surface wrong). */
    if (dev.length < 3 || selfNN.length < 3) {
      const _out = { hasData: true, filePresent: true, usable: false, source, nDevice: dev.length };
      if (_contactZero > 0) {
        _out.nDeviceContactZero = _contactZero;
        _out.contactFilterScope = 'device-arm';
        _out.selfContactFilterReason = PPG_SELF_CONTACT_REASON;
        if (dev.length < 3) _out.reason = 'device-reports-no-skin-contact';
      }
      if (_contactAbsent > 0) {
        _out.nDeviceContactAbsent = _contactAbsent;
        _out.nDeviceContactRead = _devKept.length - _contactAbsent;
      }
      if (_contactZero > 0 && dev.length < 3) _out.reason = 'device-reports-no-skin-contact';
      return _out;
    }
    const devRaw = rmssdOf(dev);
    /* `selfNN` arrives ALREADY Malik-corrected — it is the export's `nn`. Passing it through
       `_ppiCorrect` again was a SECOND pass, and correctRR is not idempotent: measured 2026-09-21 on a
       real 24,898-interval H10 night, pass 1 corrected 19, pass 2 another 11, pass 3 one more. So
       `selfEctopyCorrected` reported the second pass's count as the self side's artifact load (11 where
       the real pass found 19), and `selfRMSSD`/`selfSDNN`/`nSelf` were computed on a twice-corrected
       series against a once-corrected device series — an asymmetric comparison presented as symmetric.
       Residue 2026-09-13-ppgdex-correctrr-not-idempotent. The self side is taken as-is; its correction
       count is the caller's one real pass, or null when a caller cannot say (never a re-run's count). */
    const sC = { out: selfNN, nc: opts && opts.selfCorrected != null ? opts.selfCorrected : null },
      dC = _ppiCorrect(dev);
    const self = sC.out,
      devc = dC.out;
    if (self.length < 3 || devc.length < 3)
      return {
        hasData: true,
        filePresent: true,
        usable: false,
        source,
        nDevice: dev.length,
        ...(_contactZero > 0 ? { nDeviceContactZero: _contactZero, contactFilterScope: 'device-arm', selfContactFilterReason: PPG_SELF_CONTACT_REASON } : {}),
        ...(_contactAbsent > 0 ? { nDeviceContactAbsent: _contactAbsent, nDeviceContactRead: _devKept.length - _contactAbsent } : {})
      };
    const sM = mean(self),
      dM = mean(devc);
    const sR = rmssdOf(self),
      dR = rmssdOf(devc);
    const sS = sdnnOf(self),
      dS = sdnnOf(devc);
    const pct = (a, b) => (b ? r1((100 * Math.abs(a - b)) / b) : null);
    const agree = 100 * (1 - Math.min(1, Math.abs(sM - dM) / dM));
    return {
      hasData: true,
      filePresent: true,
      usable: true,
      source,
      nSelf: self.length,
      nDevice: devc.length,
      selfMean: Math.round(sM),
      devMean: Math.round(dM),
      meanAbsDevMs: Math.round(Math.abs(sM - dM)),
      selfRMSSD: r1(sR),
      devRMSSD: r1(dR),
      selfSDNN: r1(sS),
      devSDNN: r1(dS),
      // Δ as a PERCENT of the device value, the shape ECGDex's verdict pills read.
      dMean: r2(dM ? (100 * Math.abs(sM - dM)) / dM : 0),
      dRMSSD: pct(sR, dR),
      dSDNN: pct(sS, dS),
      // How much artifact each side carried, so a reader can see the correction rather than trust it.
      selfEctopyCorrected: sC.nc,
      devEctopyCorrected: dC.nc,
      devRawRMSSD: r1(devRaw),
      deviceAgreementPct: r1(agree),
      /* The denominator a reader needs beside `nDevice`: how many device rows the contact bit took
         out. Conditional, so a night with a worn sensor the whole time keeps its export bytes.
         🔴 F1 (item 319) · `nSelf`, `selfRMSSD` and `selfSDNN` beside this count read the waveform's
         own beats, which no contact filter reached. The two fields below name that, so the count
         stops reading as the record's answer. */
      ...(_contactZero > 0 ? { nDeviceContactZero: _contactZero, contactFilterScope: 'device-arm', selfContactFilterReason: PPG_SELF_CONTACT_REASON } : {}),
      ...(_contactAbsent > 0 ? { nDeviceContactAbsent: _contactAbsent, nDeviceContactRead: _devKept.length - _contactAbsent } : {})
    };
  }
  function rmssdOf(rr) {
    let s = 0,
      c = 0;
    for (let i = 1; i < rr.length; i++) {
      const d = rr[i] - rr[i - 1];
      s += d * d;
      c++;
    }
    return Math.sqrt(s / c);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  EPOCHS — 5-min windows over the corrected interval series
  // ════════════════════════════════════════════════════════════════════════
  /* THE EPOCH OF THIS NODE, held in one place. The walk below and the signal-quality table are two
     readers of one grid, and a reader who compares a refused epoch against a quality row compares two
     grids the moment the two numbers drift apart. */
  const _PPG_EPOCH_SEC = 300;

  /* `omit` is OPTIONAL and LAST (CLAUDE.md §🧪 back-compat): it marks kept intervals that are NOT
     measurements, in the same frame as `nn`. Without it the epoch path passed a hardcoded `null`
     to `timeDomain` and could not drop what the record path drops, so one blanked or gap-straddling
     interval sat inside an epoch's `sdnn`, `meanRR` and `hr` while the record's own numbers excluded
     it. Two grids, one record, and the pair never agreed (C9). */
  function buildEpochs(nn, tt, motion, perfWindow, cleanMask, agreeI, adj, omit, grid) {
    const epochs = [];
    if (nn.length < 2) return epochs;
    const epLen = _PPG_EPOCH_SEC; // sec
    const tEnd = tt[tt.length - 1];
    /* WHERE THE GRID OPENS (EDGE-SETTLE-FLOOR-2026-10-18 §4.2). LAST and optional: absent, the grid
       opens at second 0. `endSec` is the common end of a fusion window, and no window runs past it. */
    const g0 = grid && Number.isFinite(grid.startSec) ? grid.startSec : 0;
    const gEnd = grid && Number.isFinite(grid.endSec) ? grid.endSec : Infinity;
    for (let e0 = g0; e0 < tEnd && e0 + epLen <= gEnd; e0 += epLen) {
      const idx = [];
      for (let i = 0; i < tt.length; i++) {
        if (tt[i] >= e0 && tt[i] < e0 + epLen) idx.push(i);
      }
      if (idx.length < 5) continue;
      const seg = idx.map((i) => nn[i]);
      const segMask = cleanMask ? idx.map((i) => cleanMask[i]) : null; // §4: per-epoch clean adjacency
      // `idx` is a contiguous run of `nn` (tt is monotone), so the record-level adjacency slices 1:1
      const segAdj = adj ? idx.map((i) => adj[i]) : null;
      const segOmit = omit ? idx.map((i) => omit[i]) : null;
      /* ∅ THE SHARE THIS WINDOW LOST (row 2026-12-02-ppgdex-no-epoch-carries-its-excluded-share).
         `pinnedCoverage` published the rail census once per CHANNEL for the whole record, so a
         saturated run left no trace at the scale of the statistic it moved: 180 s at the ceiling in
         epoch 0 of a 600 s record gave that epoch `sdnn 19.8` against a clean 0.9, and nothing on
         the epoch said which of its intervals the omission took. The count travels with the
         population it came from, because a share with no denominator is not a measurement. An
         absent mask is `null` and names itself — never 0, which is the measured "nothing omitted". */
      const nOmitHere = segOmit ? segOmit.reduce((n, o) => n + (o ? 1 : 0), 0) : null;
      const td = timeDomain(seg, segMask, segOmit, segAdj);
      if (!td) continue;
      const ls = lombScargle(
        idx.map((i) => tt[i]),
        seg
      );
      /* #11 — the span this epoch's beats RUN ACROSS. Measured here rather than read off `ls`,
         because an epoch of 5 to 7 beats has a span too and `lombScargle` refuses below 8.
         F1 · this comment used to read "actually cover", and that is the one thing the number does
         not say: it is last-minus-first, so a beatless stretch inside the epoch counts as support.
         `epCoveredSec` and `epMaxGapSec` beside it hold the covered part and the largest gap. */
      const _epSupport = ppgSpanSupport(idx.map((i) => tt[i]));
      const epSpanSec = r2(tt[idx[idx.length - 1]] - tt[idx[0]]);
      const epCoveredSec = _epSupport.coveredSpanSec == null ? null : r2(_epSupport.coveredSpanSec);
      const epMaxGapSec = _epSupport.maxBeatGapSec == null ? null : r2(_epSupport.maxBeatGapSec);
      /* §3a: average only over beats the inertial stream actually COVERED. `motion.hasData` is a
         SESSION-level fact, so without this an epoch past the end of a short ACC stream averaged a
         run of fabricated zeros into a confident "still" reading. No coverage in this epoch ⇒ null
         (the sensor was off), which then leaves the confidence denominators below. */
      let mi = null;
      if (motion && motion.hasData) {
        const covT = motion.motionCoveredAtSec ? idx.filter((i) => motion.motionCoveredAtSec(tt[i])) : idx;
        if (covT.length) mi = r2(mean(covT.map((i) => motion.motionAtSec(tt[i]))));
      }
      // the epoch's own span, not its midpoint — the midpoint was passed and discarded
      const piOut = /** @type {{ reason?: string }} */ ({});
      const pi = perfWindow ? perfWindow(e0, e0 + epLen, piOut) : null;
      const post = motion && motion.postureDetailAtSec ? motion.postureDetailAtSec(e0, e0 + epLen) : null;
      const position = post ? post.position : 'unknown';
      const positionReason = post ? post.reason : 'no-posture-datum';
      // §5: mean 3-LED agreement across this epoch's beats (null when single-channel session)
      let ledAgreementPct = null;
      if (agreeI) {
        const av = idx.map((i) => agreeI[i]).filter((v) => v != null);
        if (av.length) ledAgreementPct = Math.round(100 * mean(av));
      }
      epochs.push({
        tMin: +(e0 / 60).toFixed(4),
        startSec: e0,
        beats: idx.length,
        hr: td.hr,
        /* Same STATISTIC as ECGDex (60000/mean(RR)) but a different PRECISION: `td.hr` is
           `Math.round(hr)`, so every MEASURED epoch here is an integer where ECGDex keeps a decimal.
           A ±0.5 uniform rounding is SD 0.289 bpm on a hat leg resolving σ≈1.5. Labelled, not
           changed — un-rounding moves every epoch and the fleet has not chosen a precision
           (R5-FOLLOWUPS).
           ⚠️ THIS COMMENT ONCE CLAIMED A GATE THE CODE DID NOT HAVE: "an epoch whose clean
           population falls under two intervals is `null`" describes `dispersionReason`, which keys
           on `omit`, and this builder was CALLED with `omit = null`. The caller passes `spansOmit`
           now, so the refusal does reach an epoch — and `omittedPct` below states the share that
           reached it, which is the half the refusal alone never told. `acceptedBeats` and `hrBasis`
           disclose the clean population the rate rests on (F4). */
        hrStat: 'rate-of-mean',
        /* F4 · THE POPULATION BEHIND THE RATE. `acceptedBeats` is this epoch's own accepted-mask
           count, `null` on a single-channel session that scored nothing, and `hrBasis` names the set
           `hr` rests on — `kept-intervals-no-accepted-beat` where the accepted count is 0 and the
           rate is still a number. */
        acceptedBeats: td.nAcceptedIntervals,
        hrBasis: td.hrBasis,
        meanRR: td.meanRR,
        rmssd: td.rmssd,
        sdnn: td.sdnn,
        pnn50: td.pnn50,
        lf: ls ? ls.lf : null,
        hf: ls ? ls.hf : null,
        vlf: ls ? ls.vlf : null,
        tp: ls ? ls.totalPower : null,
        lfhf: ls ? ls.lfhf : null,
        /* #11 — the support behind the five band figures above. A consumer reading an epoch's `lfhf`
           can see the span it rests on instead of assuming the 300 s window. The reason rides along
           only when a band refused, so a full-support epoch keeps a byte-stable shape. */
        spanSec: epSpanSec,
        /* F1 · the covered part of that span, and the largest beatless stretch in it. `respRate` and
           the five band figures above keep their values: reduced coverage annotates. */
        coveredSpanSec: epCoveredSec,
        maxBeatGapSec: epMaxGapSec,
        ...(ls && ls.bandReason ? { bandReason: ls.bandReason } : {}),
        /* ∅ `omit` opens a new null path on this epoch: an epoch whose kept intervals are mostly
           blanking leaves under two measurements, and `meanRR`, `sdnn`, `hr` and `triIdx` refuse.
           A null needs its reason, so the reason rides along — present only on a refusal, like
           `bandReason` above, so a fully measured epoch keeps a byte-stable shape. */
        ...(td.dispersionReason ? { dispersionReason: td.dispersionReason } : {}),
        /* ∅ The excluded share of THIS window, with its own population beside it. `omittedOf` is
           this window's ELIGIBLE interval count, which is what `beats` above counts, stated again
           here so the share never has to borrow a denominator from another field.
           🔴 F2 (item 319) · this comment used to call `omittedOf` the KEPT count, and it never was:
           `idx` holds every interval in the window, and `omit` declares some of them
           non-measurements. `beats` publishes the same total under a beat label, beside an `hr` that
           `timeDomain` measured over the kept set alone (`:4660`). So no field named the population
           behind the rate. `keptIntervals` below is that set — `timeDomain` had computed it as
           `nDispersionIntervals` since 2026-11-15 and no surface published it — and
           `keptIntervals + omittedIntervals = omittedOf` closes the §🧾 arithmetic on the epoch. */
        omittedIntervals: nOmitHere,
        omittedOf: nOmitHere == null ? null : idx.length,
        omittedPct: nOmitHere == null ? null : r1((100 * nOmitHere) / idx.length),
        ...(nOmitHere == null ? { omittedPctReason: 'no-omit-mask' } : {}),
        keptIntervals: td.nDispersionIntervals,
        // §1.6 link 2 — was a hardcoded `null` sitting among computed siblings, which is why the
        // modulation showed up as hf power on every epoch and never as a rate.
        respRate: ls ? ls.respRate : null,
        pi,
        // Present only beside a refused index, so an epoch with a value keeps its shape.
        ...(piOut.reason ? { piReason: piOut.reason } : {}),
        motionIndex: mi,
        ledAgreementPct,
        position,
        positionConf: post ? post.conf : null,
        /* ∅ 'unknown' covers three states, and only a token separates them: no posture datum at
           all, a window refused for gravity coverage, and a vector this node DID score against every
           posture class and matched to none. The third stays silent, because it is a measurement.
           The key follows `bandReason` above and ECGDex's own `positionReason`: present only on a
           refusal, so a fully measured epoch keeps a byte-stable shape. */
        ...(positionReason ? { positionReason: positionReason } : {}),
        headingDeg: post ? post.heading : null,
        /* §3a tri-state: `false` used to mean BOTH "the magnetometer saw a clean field" and "there is
           no posture datum for this epoch", and the second reading sat in `magInterferencePct`'s
           denominator as evidence of cleanliness. null = not measured. */
        magInterference: post && post.magInterf != null ? !!post.magInterf : null
      });
    }
    return epochs;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  fmt helpers (Clock Contract — always getUTC*)
  // ════════════════════════════════════════════════════════════════════════
  function pad2(x) {
    return (x < 10 ? '0' : '') + x;
  }
  function fmtClock(ms) {
    if (ms == null) return '—';
    const d = new Date(ms);
    return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
  }
  function fmtClockSec(ms) {
    if (ms == null) return '—';
    const d = new Date(ms);
    return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds());
  }
  function fmtDate(ms) {
    if (ms == null) return '—';
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }
  function fmtDateTime(ms) {
    if (ms == null) return '—';
    return fmtDate(ms) + ' ' + fmtClock(ms);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  MAIN PIPELINE
  // ════════════════════════════════════════════════════════════════════════
  /* ── THE EDGE-SETTLE FLOOR (EDGE-SETTLE-FLOOR-2026-10-18, items 2 and 3) ─────────────────────────
     The LED autogain steps while the strap settles, so a metric reads `t0 + start floor` to
     `end − end floor`. This cuts the parsed record BEFORE channel detection, so an artefact inside the
     floor reaches no filter, no channel rank and no template.

     `relSec` keeps its values: it holds each sample's own seconds from `t0Ms`, so every beat time
     stays on the file's clock and a consumer still rebuilds a beat as `startEpochMs + tSec`.

     The floor was measured on the Verity Sense alone. A finger pleth and a forehead band are other
     sensors, so they keep the whole record under their own named reason. The band parses as a
     multi-LED wrist file, so its own foot band (`footHiHz`, set per device before this call) names it.

     Returns the SAME record, marked, when no floor applies, and a cut copy when one does. */
  /** @param {any} rec @param {any} [win] @returns {any} */
  function settleRecord(rec, win) {
    const settled = _settleCut(rec);
    if (settled && !settled.epochGrid) settled.epochGrid = _settleGrid(settled, win);
    return settled;
  }
  /** @param {any} rec @returns {any} */
  function _settleCut(rec) {
    const ES = typeof DexKernel !== 'undefined' && DexKernel.EDGE_SETTLE ? DexKernel.EDGE_SETTLE : null;
    if (!ES || !rec || rec.settle || !rec.relSec || !(rec.n > 1)) return rec;
    const F = ES.ppg,
      first = rec.relSec[0],
      endSec = rec.relSec[rec.n - 1],
      from = first + F.startSec,
      to = endSec - F.endSec;
    const plan = { applied: false, reason: /** @type {string|null} */ (null), sensor: F.sensor, startFloorSec: F.startSec, endFloorSec: F.endSec, startSec: first, endSec, recordedDurSec: rec.durSec };
    if (rec.site === 'finger' || rec.footHiHz > 0) plan.reason = 'sensor-floor-not-measured';
    else if (!(to - from >= ES.MIN_SPAN_SEC)) plan.reason = 'recording-shorter-than-floors';
    if (plan.reason) {
      rec.settle = plan;
      return rec;
    }
    let a = 0,
      b = rec.n;
    while (a < rec.n && rec.relSec[a] < from) a++;
    while (b > a && rec.relSec[b - 1] > to) b--;
    const cut = (x) => (x && x.length === rec.n ? (x.subarray ? x.subarray(a, b) : x.slice(a, b)) : x);
    /** One rule for a run of samples under the cut: clip it to [a, b) and count from the new first sample. @param {any} s */
    const moved = (s) => Object.assign({}, s, { first: Math.max(s.first, a) - a, n: Math.min(s.first + s.n, b) - Math.max(s.first, a) });
    plan.applied = true;
    plan.startSec = from;
    plan.endSec = to;
    return Object.assign({}, rec, {
      ch: rec.ch.map(cut),
      amb: cut(rec.amb),
      relSec: cut(rec.relSec),
      gap: cut(rec.gap),
      ...(rec.stepAbsent ? { stepAbsent: cut(rec.stepAbsent) } : {}),
      n: b - a,
      durSec: (b - a - 1) / rec.fs,
      spans: Array.isArray(rec.spans)
        ? rec.spans.map((set) =>
            set && Array.isArray(set.spans)
              ? Object.assign(
                  {},
                  set,
                  { spans: set.spans.map(moved).filter((s) => s.n > 0) },
                  /* THE HELD RUNS MOVE WITH THE RAIL SPANS (Heron, board #20138). `envelopeAbsent` reads
                     both lists by sample number. Only `spans` moved, so after a cut of 270 s each held
                     run sat 270 s too late: the coverage and the perfusion skip left out live samples
                     and kept the idle ones. */
                  Array.isArray(set.held) ? { held: set.held.map(moved).filter((s) => s.n > 0) } : {}
                )
              : set
          )
        : rec.spans,
      clockResyncs: Array.isArray(rec.clockResyncs) ? rec.clockResyncs.filter((c) => c && c.idx > a && c.idx < b).map((c) => Object.assign({}, c, { idx: c.idx - a })) : rec.clockResyncs,
      clockPlaces: rec.clockPlaces ? rec.clockPlaces.map((c) => Object.assign({}, c, { idx: c.idx - a })) : rec.clockPlaces,
      _preChannels: undefined,
      settleEdgeMs:
        rec.t0Ms != null ? { startMs: rec.t0Ms + rec.relSec[0] * 1000, fromMs: rec.t0Ms + rec.relSec[a] * 1000, toMs: rec.t0Ms + rec.relSec[b - 1] * 1000, endMs: rec.t0Ms + endSec * 1000 } : null,
      settle: plan,
      settleWhole: rec
    });
  }

  /* The floating ms at which an epoch opens. EXACT, where `tMin` is rounded: the fusion aligns the
     three legs on this instant. Null when the record has no start stamp. */
  /** @param {any} r @param {any} e @returns {number|null} */
  function ppgEpochMs(r, e) {
    return r.t0Ms != null && Number.isFinite(e.startSec) ? Math.round(r.t0Ms + e.startSec * 1000) : null;
  }

  /* THE 5-MIN GRID OPENS WHERE THE COMPUTE OPENS (§4.2). A node on its own opens it at its start floor.
     A fusion run hands over one window for every leg (`{ startMs, endMs }`, floating ms), and the grid
     then opens at that common start, whatever this recorder's own start was. */
  function _settleGrid(rec, win) {
    if (win && Number.isFinite(win.startMs) && rec.t0Ms != null)
      return { startSec: (win.startMs - rec.t0Ms) / 1000, endSec: Number.isFinite(win.endMs) ? (win.endMs - rec.t0Ms) / 1000 : null, source: 'common-window' };
    const p = rec.settle;
    return { startSec: p && p.applied ? p.startSec : 0, endSec: null, source: 'own-start' };
  }

  /** @param {any} r @returns {any} */
  function settleExportKeys(r) {
    const p = r && r.settle;
    if (!p) return {};
    const at = (sec) => (r.t0Ms != null ? Math.round(r.t0Ms + sec * 1000) : null);
    return {
      computeStartMs: at(p.startSec),
      computeEndMs: at(p.endSec),
      edgeSettle: { applied: p.applied, reason: p.reason, sensor: p.sensor, startFloorSec: p.startFloorSec, endFloorSec: p.endFloorSec },
      epochGridStartMs: r.epochGrid ? at(r.epochGrid.startSec) : null,
      epochGridSource: r.epochGrid ? r.epochGrid.source : null
    };
  }
  /* The RECORDED span, which the floor does not shorten (§4.3). */
  const _recordedDurSec = (r) => (r.settle && r.settle.applied ? r.settle.recordedDurSec : r.durSec);

  function analyze(rec, progress) {
    const P = progress || function () {};
    P(45, 'Ranking optical channels…');
    const sel = pickChannel(rec);
    const raw = rec.ch[sel.idx];

    // §1/§2b: detect on ALL channels (3-LED consensus). rec._preChannels lets the app hand
    // in results already computed in the Web-Worker pool — byte-identical to this serial path
    // (the workers run detectChannel's own source). compute()/tests never set it, so this
    // in-thread detect is the numeric source of truth the gates verify.
    P(55, 'Optical beat detection · 3-LED (systolic feet)…');
    // Sentinel gaps (finger site only) are held over BEFORE the biquad — see holdOverGaps: a
    // known-invalid 156 left in as an amplitude rings the filter around every gap. Beats that
    // actually touch a gap are dropped below, so nothing reported rests on a held sample.
    const chIn = rec.gap ? rec.ch.map((c) => holdOverGaps(c, rec.gap)) : rec.ch;
    const perChannelAll = rec._preChannels && rec._preChannels.length === rec.ch.length ? rec._preChannels : chIn.map((c) => detectChannel(c, rec.fs));
    // Degenerate-channel guard: collapse bit-identical duplicates BEFORE the consensus vote, so a
    // replicated single-sensor stream (the O2Ring finger pleth) takes consensusBeats' honest
    // `nCh < 2` path — beats pass through, agreement reports null — instead of voting with itself
    // and scoring a structurally-guaranteed 100%. Genuine 3-LED Verity captures are untouched
    // (three real LED channels are never bit-identical), so this is export-inert for them.
    const keepIdx = distinctChannelIdx(rec.ch);
    const perChannel = keepIdx.map((c) => perChannelAll[c]);
    /* ── CONSENSUS POLARITY (PPGDEX-ALGORITHM-DEEP-DIVE §6.2 / E-5) ────────────────────────────────
       `orient` decides each channel's polarity ALONE, from the sign of its derivative-skewness with a
       hard threshold at zero. The three LED pairs of one device feed one photodiode and share a polarity convention,
       so a channel whose skew sits near zero can flip against two confident siblings on noise.

       When that happens the consequence is silent and total: the inverted channel's "systolic peaks"
       land on the opposite phase of the pulse — measured at a fixed ~236 ms, 4.7x the ±50 ms vote
       window — so it joins NO cluster. `kept3/3` is 0 for the entire night, every surviving beat is
       2-of-3, and the 3-LED vote runs as a 2-LED vote with no third opinion left to outvote a later
       failure. Measured on 3 of 18 real Verity nights (16.7 %); the exports stayed CORRECT throughout,
       because the two agreeing channels carry the record — what was lost was the redundancy, plus the
       honesty of two statistics (a ~51 % "drop rate" that is a phase offset, not a detection failure,
       and a 2/3 agreement ribbon on a healthy 3-LED capture).

       So a STRICT majority of channels decides the sign for all of them, and dissenters are re-detected
       under it. Deliberately conservative in three ways:
         · only a STRICT majority acts — a 1-1 split on two channels has no majority and is left alone,
           because there is nothing to prefer and inventing a winner would be worse than the symptom;
         · unanimous records (the overwhelming majority, and ALL four committed fixtures) take the
           `size > 1` early-out and are byte-identical — no re-detection, no export movement;
         · it re-runs the SHIPPED detector on the corrected orientation rather than shifting timestamps,
           so nothing is compensated after the fact.
       Measured effect on the three affected nights: kept3/3 0 → 21818 / 15486 / 7925 and 1-of-3 drops
       23202 → 795, 15662 → 67, 8305 → 187, with every inter-channel peak offset collapsing to 0.0 ms. */
    /* The RETURN VALUE matters and was being discarded. It is the number of channels whose polarity
       disagreed with the majority and were re-detected — the only record that the three observers did
       not originally agree, since after this call the signs are unanimous BY CONSTRUCTION. A
       post-consensus unanimity check is therefore vacuous; this count is not. It travels into the
       detector-agreement result below, where it is the one field that can hint at the failure that
       tool is structurally blind to. */
    const polarityFlipped = applyConsensusPolarity(perChannel, (i, sgn) => detectChannel(chIn[keepIdx[i]], rec.fs, sgn), rec.fs);
    // remap the reference channel onto the deduped set; if the best-SNR channel was itself a
    // duplicate, its first occurrence carries the identical waveform, so the reference is preserved.
    const refIdx = Math.max(
      0,
      keepIdx.findIndex((c) => sameChannel(rec.ch[c], rec.ch[sel.idx]))
    );
    // §1 residual: the SNR pick is blind to harmonic counting. If the picked reference doubles where a
    // clean channel majority does not, move the reference onto the majority (inert unless that happens —
    // the adaptive refractory de-doubles every channel on the real corpus, so this is defense-in-depth).
    const _chRates = perChannel.map((pc) => (pc && pc.peaks && pc.peaks.length > 10 && rec.durSec > 0 ? (pc.peaks.length / rec.durSec) * 60 : null));
    const _chSnr = keepIdx.map((c) => (sel.scores && sel.scores[c] ? sel.scores[c].snr : 0));
    const refIdxSnr = harmonicOutlierRefIdx(refIdx, _chRates, _chSnr);
    /* F1 — the rank and the vote must name one reference. `voterRefIdx` is inert on every record
       whose picked column places a cadence, and on a record where the rank picked a column the vote
       refuses it moves the reference onto a column that voted, or names the refusal. */
    const _voted = voterRefIdx(refIdxSnr, perChannel, rec.fs, _chSnr);
    const refIdxUsed = _voted.idx;
    const bp = perChannel[refIdxUsed].bp; // reference-channel band-passed waveform
    /* CADENCE DOUBT (residue `2026-12-22-ppgdex-half-rate-with-a-perfect-quality-row`, triage #22734) —
       the share of the reference channel's cadence windows whose ACF permits two rates. The rate keeps
       its value: the share only says that the ACF could not choose. No window ran ⇒ null, never 0. */
    const _cadW = perChannel[refIdxUsed].cadWindows > 0 ? perChannel[refIdxUsed].cadWindows : 0;
    const cadenceDoubtWindows = _cadW > 0 ? _cadW : null;
    // A count that did not arrive (a worker path that lost the field) is absent, never a zero share.
    const _cadD = perChannel[refIdxUsed].cadDoubt;
    const cadenceDoubtPct = _cadW > 0 && Number.isFinite(_cadD) ? Math.round((100 * _cadD) / _cadW) : null;
    const cons = consensusBeats(perChannel, refIdxUsed, rec.fs);
    // A source whose 8 Hz foot is noisy (`rec.footHiHz`, set by the app per device) re-times the same
    // voted beats in a narrower band. Absent ⇒ the consensus feet stand, byte-identical.
    if (rec.footHiHz > 0) cons.feet = timingFeet(chIn[keepIdx[refIdxUsed]], perChannel[refIdxUsed].sign, cons.peaks, rec.fs, rec.footHiHz);
    /* PER-CHANNEL DETECTOR AGREEMENT (three-cornered hat). Only meaningful with three genuinely
       distinct channels in the same rows — a deduped 1- or 2-channel record, or a replicated one, has
       no third corner and gets null rather than a two-corner approximation. Runs on the CONSENSUS-
       CORRECTED per-channel feet, i.e. the beats the node actually uses. */
    let channelStability = null;
    if (perChannel.length === 3) {
      const toSec = (pc) => Array.from(pc.feet, (i) => rec.relSec[Math.max(0, Math.min(rec.n - 1, Math.round(i)))]).filter(Number.isFinite);
      channelStability = detectorAgreementTriplet([toSec(perChannel[0]), toSec(perChannel[1]), toSec(perChannel[2])], {
        signs: perChannel.map((pc) => pc.sign),
        polarityFlipped: polarityFlipped
      });
      if (channelStability) channelStability.polarityFlipped = polarityFlipped;
    }
    /* A2 — THE INTERVAL'S TIME IS ONE CHANNEL'S FOOT, AND THE VOTE THAT CERTIFIED THE BEAT NEVER
       CHECKED IT (Tern batch 64 A2, `ext:shrike-outbox/ABS-ppgdex-consensus.md` section A2).
       `cons.peaks` carries a channel vote. `cons.feet` is `refineFeet` on the ONE reference channel,
       so a reference LED that loses its pulse moves foot times while every voted peak holds, and the
       spine arbiter downstream sees nothing: both spines still repair almost nothing over such a run.
       Measured on a 300-beat synthetic (`tests/dex-tests.js`, plant P7): a flat 6 s run on the
       reference LED moved no voted peak, left `ppiSpine` at 'foot', and displaced 3 feet by up to
       1.9 s. The same plant on a non-reference LED moved nothing (plant P8).
       §∅ — A BEAT WITH NO PULSE ON THE CHANNEL THAT TIMES IT IS NOT A MEASUREMENT. It leaves the
       fiducial list by the SAME path §3's gap beat takes, so §4's `bridged` marks the interval that
       spans it and the clean-interval mask excludes it. The record then carries `refFlatBeats`,
       `refFlatPct` and `refFlatReason`, so a shorter beat train states its own cause.
       WHAT A2 ALONE DOES NOT REPAIR, and it is measured: rMSSD read 6.3 ms on plant P7 either side
       of this exclusion, because `correctRR` already rejected the wild intervals those feet produced.
       The residual belongs to a SECOND mechanism — the band-pass ringing at each edge of a
       pulse-less stretch displaces the next feet by ~40 ms with normal amplitude. PF-1 below answers
       it from the raw channel, under the floor this block already carries, and plant P7 now publishes
       0.6 ms. A foot rebuilt from the voted peak and a median foot-to-peak offset was measured too:
       it also published 6.3 ms, and it invents an offset the record never carried.
       A RUN DECIDES, NEVER A VALUE: the floor is a fraction of the record's own median beat
       amplitude, so a dim LED is not a flat one, and one low beat is not a dropout. */
    const REF_FLAT_MIN_RUN = 3; // consecutive beats — one low beat is a beat
    const refFlatSet = new Set();
    const flatSet = new Set(); // beats in a stretch where the ring wave was flat (`flatStretches`)
    /** @type {Array<[number, number]>} */
    let flatSpans = [];
    const _pulseLess = []; // the pulse-less spans, for `timingCompare` only
    let nFlatJumps = 0;
    const refSettleSet = new Set(); // PF-1: beats whose foot search window carries the edge ringing
    let refFlatReason = null;
    {
      const nB = cons.peaks.length;
      const amp = [];
      for (let k = 0; k < nB; k++) {
        const ip = Math.round(cons.peaks[k]),
          ifo = Math.round(cons.feet[k]);
        const a = ip >= 0 && ip < bp.length && ifo >= 0 && ifo < bp.length ? Math.abs(bp[ip] - bp[ifo]) : null;
        amp.push(Number.isFinite(a) ? a : null);
      }
      const aMed = median(amp.filter((a) => a != null && a > 0));
      const aFloor = aMed > 0 ? REF_FLAT_FRAC * aMed : null;
      const flat = amp.map((a) => (aFloor == null ? false : a == null || a < aFloor));
      for (let k = 0; k < nB; ) {
        if (!flat[k]) {
          k++;
          continue;
        }
        let j = k;
        while (j < nB && flat[j]) j++;
        if (j - k >= REF_FLAT_MIN_RUN) for (let m = k; m < j; m++) refFlatSet.add(m);
        k = j;
      }
      /* PF-1 — THE STEP AT EACH EDGE OF A PULSE-LESS RUN RINGS THE BAND-PASS, AND THE RINGING READS AS
         A LOUD BEAT (residue `2026-12-03-ppg-bandpass-recovery-displaces-feet`, Heron #12075).
         Measured on plant P7 (a 6 s run on the reference LED): the beats beside the run read 4 to 21
         times the median amplitude, so the floor above flagged only 3 of them. Beat 128 sits 2 s past
         the run, reads 1.2 times the median, and its foot moved 42.8 ms. A 3 s run flagged no beat at
         all and published rMSSD 6.3 ms against 0.1 ms clean. Two steps answer it, and neither adds a
         constant:
         1. The pulse-less span is found in the RAW reference channel by `pulseLessSpans`, with the same
            fraction and the same run length as the floor above. Each beat whose peak sits in a span is
            pulse-less.
         2. `stepTransient` computes the ringing that span injects. A beat whose foot search window
            (`refineFeet` searches from the previous peak to this one) carries ringing above the same
            floor joins `refSettleSet`. It leaves the list by the same path, with its own count. */
      const raw = chIn[keepIdx[refIdxUsed]];
      const gapMask = rec.gap || null;
      const dPk = [];
      for (let k = 1; k < nB; k++) dPk.push(Math.round(cons.peaks[k]) - Math.round(cons.peaks[k - 1]));
      const Tb = dPk.length ? Math.round(median(dPk)) : 0;
      const rr = [];
      for (let k = 1; k < nB; k++) {
        let lo = Infinity,
          hi = -Infinity;
        for (let i = Math.max(0, Math.round(cons.peaks[k - 1])); i < Math.min(raw.length, Math.round(cons.peaks[k])); i++) {
          if (gapMask && gapMask[i]) continue;
          if (raw[i] < lo) lo = raw[i];
          if (raw[i] > hi) hi = raw[i];
        }
        if (hi > lo) rr.push(hi - lo);
      }
      const rawFloor = rr.length ? REF_FLAT_FRAC * median(rr) : null;
      if (Tb > 1 && rawFloor != null && rawFloor > 0 && aFloor != null) {
        const hiHz = rec.footHiHz > 0 ? rec.footHiHz : 8.0;
        const markRinging = (s0, s1) => {
          const tr = stepTransient(raw, s0, s1, Tb, rec.fs, 0.5, hiHz);
          if (!tr) return;
          const g1 = tr.g0 + tr.y.length - 1;
          for (let k = 0; k < nB; k++) {
            const b = Math.round(cons.peaks[k]);
            const a = k > 0 ? Math.round(cons.peaks[k - 1]) + 1 : Math.max(0, b - Tb);
            if (b < tr.g0 || a > g1) continue;
            let m = 0;
            for (let i = Math.max(a, tr.g0); i <= Math.min(b, g1); i++) {
              const v = Math.abs(tr.y[i - tr.g0]);
              if (v > m) m = v;
            }
            if (m > aFloor) refSettleSet.add(k);
          }
        };
        for (const [s0, s1] of pulseLessSpans(raw, Tb >> 1, rawFloor, gapMask, REF_FLAT_MIN_RUN * Tb)) {
          for (let k = 0; k < nB; k++) {
            const p = Math.round(cons.peaks[k]);
            if (p >= s0 && p <= s1) refFlatSet.add(k);
          }
          markRinging(s0, s1);
          _pulseLess.push([s0, s1]);
        }
        const isRing8 = !!(rec.spans && rec.spans[keepIdx[refIdxUsed]] && rec.spans[keepIdx[refIdxUsed]].eightBit);
        if (isRing8) flatSpans = flatStretches(raw, gapMask, cons.peaks, Tb, median(rr));
        if (flatSpans.length) {
          const mask = new Uint8Array(raw.length);
          for (const sp of flatSpans) {
            /* With no jump the last 0.1 s belongs to the beat that starts there, and nothing rings. */
            if (!flatEndsInJump(raw, sp[1], median(rr))) sp[1] = Math.max(sp[0], sp[1] - Math.round(FLAT_FOOT_SEC * rec.fs));
            else {
              markRinging(sp[0], sp[1]);
              if (sp[1] + 2 < raw.length) nFlatJumps++; // the end of the record shows no jump
            }
            mask.fill(1, sp[0], sp[1] + 1);
          }
          for (const k of stepAbsentBeats(cons.peaks, cons.feet, mask)) if (!refFlatSet.has(k)) flatSet.add(k);
          for (const k of flatSet) refSettleSet.delete(k);
        }
        for (const k of refFlatSet) refSettleSet.delete(k);
      }
    }
    const refFlatBeats = refFlatSet.size;
    const refSettleBeats = refSettleSet.size;
    const nFlatBeats = flatSet.size;

    const refFlatPct = cons.peaks.length > 0 ? (100 * refFlatBeats) / cons.peaks.length : null;
    if (refFlatBeats > 0)
      refFlatReason =
        'the reference channel lost its pulse over ' + refFlatBeats + ' beat(s), so those beats left the fiducial list, and every interval that bridges them is excluded from the clean mask';
    // PF-1: the clause is present only when the edge ringing moved a beat, so an A2-only record keeps its reason byte for byte.
    if (refSettleBeats > 0)
      refFlatReason =
        (refFlatReason || 'the reference channel lost its pulse') +
        '; the band-pass ringing at the edges of that run reached the foot search window of ' +
        refSettleBeats +
        ' more beat(s), so they left the list the same way';
    // A beat whose foot→peak span touches a rejected sentinel is a GAP, not a measurement — its
    // timing would rest on held values. Drop it. This is the same discipline the 3-LED path applies
    // to a 1-of-3 beat: dropped, never median-filled, never interpolated.
    let nGapBeats = 0;
    /* What the three removals below took, of how many (Tern #25230). A record whose every beat left
       the list here is not a record with an empty detection, and `noBeatCause` must say so. */
    const nBeatsBeforeRemoval = cons.peaks.length;
    let nBeatsRemoved = 0;
    /* §4 — per-INTERVAL: true where the interval BRIDGES one or more beats §3 removed. Null until a
       drop actually happens, so a file with no gap allocates nothing and behaves exactly as before. */
    let bridged = null;
    // The list before the removal, for `timingCompare` only: `keep` below makes new arrays.
    const _found = cons.peaks;
    let _removed = null;
    /* A beat on a sample whose TIME is absent has no time (PG-1). It leaves the same way, with its
       own count, and `bridged` keeps the interval over it out of the clean mask. */
    let nStepBeats = 0;
    if (rec.gap || rec.stepAbsent || refFlatBeats > 0 || refSettleBeats > 0 || nFlatBeats > 0) {
      const bad = rec.gap ? gapBeats(cons.peaks, cons.feet, rec.gap) : new Set();
      nGapBeats = bad.size; // GAP beats only — A2's pulse-less beats carry their own count
      if (rec.stepAbsent) {
        const st = stepAbsentBeats(cons.peaks, cons.feet, rec.stepAbsent);
        nStepBeats = st.size;
        for (const k of st) bad.add(k);
      }
      for (const k of refFlatSet) bad.add(k);
      for (const k of refSettleSet) bad.add(k);
      for (const k of flatSet) bad.add(k);
      nBeatsRemoved = bad.size;
      _removed = bad;
      if (bad.size) {
        /* A dropped beat leaves its two surviving NEIGHBOURS adjacent in the array but NOT adjacent in
           TIME — the interval between them silently spans the removed beat and reads ~2x true. That
           bridge is a fabrication: `correctRR` sees a doubled interval, flags it, and median-fills, so a
           guard meant to protect the record ends up inventing a value for every beat it removes.
           Recorded here so the interval can be EXCLUDED downstream rather than corrected into a
           plausible lie — the same discipline the 3-LED path applies to a 1-of-3 beat (§3).

           Note `bridged` is indexed by INTERVAL over the SURVIVING beats: one entry per adjacent pair
           of kept beats, which is exactly `nn`'s indexing after the filter below. */
        bridged = [];
        for (let k = 0, prevKept = -1; k < cons.peaks.length; k++) {
          if (bad.has(k)) continue;
          if (prevKept >= 0) bridged.push(k - prevKept > 1); // >= 1 beat removed between them
          prevKept = k;
        }
        const keep = (arr) => (arr ? arr.filter((_, k) => !bad.has(k)) : arr);
        cons.peaks = keep(cons.peaks);
        cons.feet = keep(cons.feet);
        cons.agree = keep(cons.agree);
      }
    }
    const det = { peaks: cons.peaks, feet: cons.feet, T: 0 };

    P(62, 'Motion gate (ACC + GYRO)…');
    /* The movement grid starts at `t0Ms` and ends at the time of the last analysed sample. `rec.durSec`
       counts the kept samples, so after a cut start or lost signal it ends too early, and the last pulses
       then read a movement of 0 (Kestrel #31006, Tern #31011). A clock jump of years would make a grid
       that takes all memory, so the end has the limit of one record. */
    const _lastSec = rec.relSec && rec.n > 0 ? rec.relSec[rec.n - 1] : NaN;
    const _gridEndSec = Number.isFinite(_lastSec) && _lastSec > 0 ? Math.min(_lastSec, PPG_MAX_SPAN_S) : rec.durSec;
    const motion = analyzeMotion(rec.acc, rec.gyro, rec.t0Ms, _gridEndSec, rec.magn);
    const motionAt = motion.hasData ? (samp) => /** @type {any} */ (motion).motionAtSec(rec.relSec[Math.max(0, Math.min(rec.n - 1, Math.round(samp)))]) : null;

    P(68, 'Per-beat SQI (× 3-LED agreement)…');
    // Single channel ⇒ no vote to fold in; cadence corroboration stands in for it (§4), and only
    // there — a 3-LED session passes `regular = null` and its SQI is byte-unchanged.
    const regular = cons.singleChannel ? beatRegularity(det.peaks, rec.fs) : null;
    /* The tri-state companion of `motionAt` (§3a): ask whether the cell was covered BEFORE reading
       its value, and pass it only when an inertial stream exists at all. */
    const motionCoveredAt = motion.hasData ? (samp) => /** @type {any} */ (motion).motionCoveredAtSec(rec.relSec[Math.max(0, Math.min(rec.n - 1, Math.round(samp)))]) : null;
    const sqi = beatSQI(bp, det.peaks, rec.fs, motionAt, cons.agree, regular, motionCoveredAt);

    // foot times (sec, absolute rel) — interpolate relSec at fractional foot index
    const footSec = det.feet.map((f) => {
      const i0 = Math.floor(f),
        i1 = Math.min(rec.n - 1, i0 + 1),
        fr = f - i0;
      return rec.relSec[i0] * (1 - fr) + rec.relSec[i1] * fr;
    });
    const peakSec = det.peaks.map((p) => rec.relSec[Math.max(0, Math.min(rec.n - 1, p))]);

    P(74, 'PPI + HRV…');
    // ── PPI SPINE — foot-to-foot by default, 3-LED-VOTED peak-to-peak as the fallback ──────────
    // Foot-to-foot is the PREFERRED interval (systolic feet are amplitude-invariant, so PPI does not
    // ride pulse-amplitude drift) and stays the default. But the two halves of a beat are NOT equally
    // trustworthy: `cons.peaks` is the 3-LED CONSENSUS spine (a beat survives only where ≥2 of 3
    // channels agree within ±50 ms — reference-INDEPENDENT), while `cons.feet` is `refineFeet(refBp…)`
    // re-derived on the SINGLE reference channel that pickChannel scored highest. pickChannel ranks by
    // pulse-band SNR (0.7–3.0 Hz) over ONE 90 s mid-record window — and a channel counting HARMONICS
    // still lands in that band (a doubled 48 bpm = 96 bpm = 1.6 Hz), so a corrupted LED can be chosen
    // as the reference. When that happens the vote's robustness is thrown away exactly where it counts:
    // the peak spine stays correct while the feet collapse, and foot-to-foot PPI reads 2–3× the true HR.
    // Observed on the real trio corpus (2026-06-30): consensus peaks → 50.6 bpm (chest ECG: 50.0) while
    // every reference channel's feet → 80–132 bpm.
    // So: measure BOTH off the same spine and cross-check. Agreement ⇒ keep feet (clean records are
    // byte-identical to before — no fixture churn). Disagreement ⇒ the SINGLE-channel half is the
    // unreliable one; fall back to the VOTED peak spine. `ppiAgreementPct` is surfaced either way, so a
    // record where BOTH halves are broken (all 3 LEDs mis-detecting) is visibly flagged rather than
    // silently shipping a plausible-looking wrong HR.
    // Build BOTH spines off the same consensus beats, Malik-correct each, and let the CORRECTION RATE
    // arbitrate (see PPI_SPINE_MARGIN_PP): the spine that needs less repair is the physiologically
    // coherent one. Feet stay the default and are displaced only by a clear margin, so a clean record —
    // where both halves need identical repair — keeps its foot spine and its export stays byte-identical.
    // `ppiAgreementPct` is reported alongside: it does not DECIDE the spine, but a low value means the two
    // halves disagree, and when the WINNING spine still needs heavy correction the optical HR is not
    // trustworthy at all (both halves broken — all 3 LEDs mis-detecting). That is the honest flag.
    const _ppiFoot = buildPPI(footSec),
      _ppiPeak = buildPPI(peakSec);
    const _corrFoot = correctRR(_ppiFoot.rr, _ppiFoot.tt),
      _corrPeak = correctRR(_ppiPeak.rr, _ppiPeak.tt);
    /* §∅ — TWO NUMBERS, TWO JOBS. `buildPPI` answers `{ rr: [], tt: [] }` for a run with fewer than
       two detected beats and never `null`, so an empty spine arrives here as an ABSENCE that the
       arithmetic below cannot see. The ARBITER keeps the `100` sentinel: an unmeasured spine has to
       LOSE the comparison on the next line, and a `null` there coerces to 0 — which would make it
       win. The EXPORTED rate answers `null`, because a repair rate over no intervals is not "0 %
       repaired" but unmeasured, and 0 % is the best grade on this scale. Measured on a 0.5 s
       synthetic before this change: ppiCorrFootPct 100, ppiCorrPeakPct 100, ppiAgreementPct 0 over
       ZERO intervals. The same split, for the same reason, as `ecgdex-dsp.js:1292-1293`. */
    const _rateFootArb = _ppiFoot.rr.length ? (100 * _corrFoot.nCorr) / _ppiFoot.rr.length : 100;
    const _ratePeakArb = _ppiPeak.rr.length ? (100 * _corrPeak.nCorr) / _ppiPeak.rr.length : 100;
    const footSpineOK = !(_ratePeakArb < _rateFootArb - PPI_SPINE_MARGIN_PP);
    const _rateFoot = _ppiFoot.rr.length ? _rateFootArb : null;
    const _ratePeak = _ppiPeak.rr.length ? _ratePeakArb : null;
    const _mFoot = median(_corrFoot.nn),
      _mPeak = median(_corrPeak.nn);
    /* `median([])` is NaN, so a spine with no corrected interval fails both comparisons below and
       landed on the old `: 0` — published as MAXIMAL DISAGREEMENT between two fiducials that were
       never both measured. Absent here, not zero. */
    const ppiAgreement = _mFoot > 0 && _mPeak > 0 ? Math.min(_mFoot, _mPeak) / Math.max(_mFoot, _mPeak) : null;
    const ppiSpine = footSpineOK ? 'foot' : 'peak';
    const { rr } = footSpineOK ? _ppiFoot : _ppiPeak;
    const corr = footSpineOK ? _corrFoot : _corrPeak;
    const nn = corr.nn;
    /* PER-BEAT FUSED-HAT CONFIDENCE for the emitted spine (TRIO-ARTIFACT-GATE — the `ms;hr;c` corpus).
       `beatConfidence` keys by ABSOLUTE second via `peaks[k]/fs`, so beat TIMES are handed back as
       pseudo-sample indices (`round(sec*fs)`) — the same conversion `sensor-trio-worker.js` does, and
       necessary because `rec.relSec` is not a uniform i/fs grid once a stream has gaps.
       ⚠ ONE DELIBERATE DIVERGENCE FROM THE WORKER, stated because it moves published numbers slightly:
       the worker re-derived its own SQI at FEET with no motion gate (`beatSQI(bp, cons.feet, fs, null,
       agree)`) because the export gave it nothing to read. This uses the node's OWN authoritative
       per-beat `sqi` — motion-gated, cadence-corroborated on single-channel — which is the number this
       node stands behind. `beatConfidence` normalises against the record's own median SQI, so a
       constant offset between the two largely cancels; the residual difference is real and is why the
       re-fitted σ is not expected to reproduce the old figure to the last decimal. */
    const _confSpine = footSpineOK ? footSec : peakSec;
    /* DEEP-AUDIT-VI F10 — `beatConfidence` sizes four Float64Array(S) from the SPAN of what it is
       handed, and here it is handed time-derived pseudo-indices (`round(footSec·fs)`), not sample
       indices — so the ECGDex note "beatConfidence is safe by construction" is true for ECG and false
       at this call. One in-file sensor-clock rebase stretches footSec by years and the allocation
       killed the whole night's export. Refuse the span here rather than inside the mirror (which is
       genuinely count-bounded on ECG): ppiConf becomes null, which the export site already tolerates
       (`conf: … : null`), and the rest of the record survives. */
    /* ⚠️ THE SEAM MUST STILL REFUSE, AND THIS IS WHY — BLE-TIMEBASE-AT-THE-EDGE, 2026-09-17.
       F10's guard above keyed on the SPAN, and a clock rebase was detectable only BECAUSE it made the
       span implausible. Re-anchoring the axis at the seam removes that symptom — so keying on span
       alone would have SILENTLY REMOVED this guard: measured on F10's own plant, `ppiConf` came back
       `[1,1,1,…]` (perfect confidence) and `cvhrIndex` `0` across a recording with an 86-second clock
       discontinuity in it. A metric computed across a seam and reporting no problem is the §∅ failure
       one layer up: a number that is computable from discontinuous input and carries no information.
       So the refusal now keys on the SEAM ITSELF, which is what the Done-when actually asks for — "a
       node consuming the stream cannot construct a duration across a seam without seeing it" — and the
       reason NAMES the real state. `implausible-span` would be a fabricated explanation for a 249 s
       span; the span is fine, the CLOCK is not. */
    /* …AND THE SEAMS THE BOX RECORDED, which this node's own detector CANNOT SEE (SEAM-SIDECAR-
       CONSUMPTION §4, owner ruling 2026-11-05). `clockResyncs` is a data finding: a counter step the
       parse read off the stream. The sidecar is an arrival finding: the two clocks compared where
       they arrive, recorded even when the written stream carries no visible step. A seam placed
       inside this recording refuses exactly as a detected one does — the metric would otherwise be
       computed across a discontinuity and report nothing wrong, which is the §∅ failure the whole
       seam channel exists to prevent. Row
       2026-11-05-four-clock-carrying-nodes-still-read-no-seam-sidecar, PpgDex leg. */
    const _rsPlaced = placeRecordedPpgSeams(rec.recordedSeams, rec.t0Ms, rec.relSec, rec.n, rec.settleEdgeMs, rec.clockPlaces);
    const _seamState = _ppgSeamState(rec, _rsPlaced.placed, _rsPlaced.unplaced, _rsPlaced.beforeStart);
    const _clockSeam = !!(rec.clockResyncs && rec.clockResyncs.length) || _rsPlaced.seamIdx.length > 0;
    /* PPGV — the per-beat amplitude of the beats the node already accepts: the consensus spine after
       the gap and the pulse-less drops above, on the reference band-passed waveform. NOT the window
       `amp` of `channelSNR` and NOT the perfusion index. The quality gate is the one the PPI clean
       mask applies: SQI of 0.5 or more, and a beat the inertial lane never covered reads as covered,
       because reduced coverage annotates. A seam is a sample index on both channels that record one;
       a hole is a step in the sample axis longer than a beat can be. */
    const _pavAmp = det.peaks.map((p, k) => {
      const ip = Math.round(p),
        ifo = Math.round(det.feet[k]);
      const a = ip >= 0 && ip < bp.length && ifo >= 0 && ifo < bp.length ? bp[ip] - bp[ifo] : null;
      return a != null && Number.isFinite(a) ? a : null;
    });
    const _pavOk = det.peaks.map((_, k) => {
      const q = sqi[k];
      return (q != null ? q : 1) >= 0.5;
    });
    const _pavSeams = [];
    if (rec.clockResyncs) for (const c of rec.clockResyncs) if (c && c.idx >= 0 && c.idx < rec.n) _pavSeams.push(rec.relSec[c.idx]);
    for (const i of _rsPlaced.seamIdx) if (i >= 0 && i < rec.n) _pavSeams.push(rec.relSec[i]);
    const _pavGaps = [];
    for (let i = 1; i < rec.n; i++) if (rec.relSec[i] - rec.relSec[i - 1] > PPG_BEAT_GAP_SEC) _pavGaps.push([rec.relSec[i - 1], rec.relSec[i]]);
    const pav = pulseAmpVariability(peakSec, _pavAmp, _pavOk, {
      t0Sec: rec.n > 0 ? rec.relSec[0] : null,
      t1Sec: rec.n > 0 ? rec.relSec[rec.n - 1] : null,
      seamSec: _pavSeams,
      gapSpans: _pavGaps
    });
    const _confSpanS = _confSpine.length > 1 ? _confSpine[_confSpine.length - 1] - _confSpine[0] : 0;
    const _confSpanOK = isFinite(_confSpanS) && _confSpanS <= PPG_MAX_SPAN_S && !_clockSeam;
    const _pConfMap = _confSpanOK
      ? beatConfidence(
          _confSpine.map((s) => Math.round(s * rec.fs)),
          sqi,
          rec.fs,
          /* ∅ The start travels as it was measured — see the mirror's own note. A fabricated 0
             would hide the `device-offset` axis mark. */
          rec.t0Ms
        )
      : null;
    /* ∅ THE CHANNEL HAS A THIRD STATE, AND IT USED TO LOOK LIKE THE FIRST. `ppiConf` was null under
       a seam or an implausible span, and otherwise a measured weight — but `beatConfidence` also
       returns a map of flat 1s when it could not calibrate, and that read as "every beat examined
       and trusted". The mirror now marks the map out of band, so the reason key carries the state
       on. The values stay, because 1 is the only safe weight for a beat nobody examined. */
    const _pConfWhy = _pConfMap ? null : _clockSeam ? 'clock-seam' : 'implausible-span';
    /* The two states travel in two fields. `ppiConfReason` stays the REFUSAL channel — it answers
       why there is no series at all. The cue state is reduced COVERAGE of a series that exists, and
       the owner's 2026-09-17 ruling separates the two: a discontinuity refuses, reduced coverage
       annotates. One field for both would have put a cue note on every clean night's refusal key. */
    const _pConfCue =
      !_pConfMap || _pConfMap.calibrated
        ? null
        : _pConfMap.sqiSource == null
          ? _pConfMap.nBeats < 20
            ? 'too-few-beats'
            : 'span-under-one-second'
          : _pConfMap.sqiSource === 'absent'
            ? 'sqi-absent'
            : 'sqi-flat';
    /* ∅ The base MIRRORS the map's. `beatConfidence` falls back to 0 for an absent start too, so the
       two key sets meet whichever way the start reads, and the absence is marked on the map as
       `axis: 'device-offset'` rather than here. */
    const _t0 = rec.t0Ms || 0;
    /* ∅ ONE SECOND, SPELLED ONE WAY. `beatConfidence` keys every beat through `secAbs` —
       `floor((t0 + (round(sec·fs)/fs)·1000) / 1000)` over the pseudo-sample indices this call hands
       it — and this reader spelled the same second from the UNROUNDED `sec`. The two spellings
       differ by up to `500/fs` ms, so a beat within half a sample of a second boundary reads the
       NEIGHBOURING second's trust, and a beat whose key rounds past the map's own span reads no
       entry at all. That miss used to publish `1`, the top of the scale, for a beat the statistic
       never weighed — and `ppiConfReason` / `ppiConfCue` cover the WHOLE map, so no field beside it
       recorded the per-beat state. The reader now derives the key the way the map wrote it, and a
       key the map does not carry answers `null`. `parsePPG` throws `no-sample-rate` on a
       non-positive `fs` (:1735), so the rounding here always divides by a measured rate.
       `integrator-dsp.js:181` already refuses a non-finite `conf`, and the rich export copies the
       array verbatim (:8895). */
    const _confKey = (sec) => Math.floor((_t0 + (Math.round(sec * rec.fs) / rec.fs) * 1000) / 1000);
    const ppiConf = _pConfMap
      ? corr.tt.map((s) => {
          const c = _pConfMap.get(_confKey(s));
          return Number.isFinite(c) ? +c.toFixed(3) : null;
        })
      : null;
    // §4: per-interval CLEAN-adjacency mask — interval i (between beat i & i+1) is clean when it
    // was NOT correction-flagged AND both endpoint beats cleared SQI≥0.5 (SQI folds the 3-LED
    // agreement, §5). rMSSD/pNN50/SD1 are computed over clean adjacent pairs so sub-ectopy optical
    // jitter + gap boundaries can't inflate them; SDNN stays whole-record dispersion.
    // …and an interval that STRADDLES A TIME DISCONTINUITY is not a measurement at all (§2 above):
    // real time passed with no signal, so the foot-to-foot difference across the hole may span one or
    // more absent beats. Excluded here rather than corrected, because there is nothing to correct to.
    // Fires on nothing without an honest gap in the source — every legacy file's grid is contiguous.
    /* ── TWO FRAMES, and every per-interval property below is born in the INPUT one ──────────────
       `rr`/`flags`/`sqi`/`bridged`/the foot grid are indexed by the interval HANDED TO `correctRR`
       (one per adjacent pair of detected beats). `nn`/`tt` are its KEPT SUBSET (punch list #2 drops a
       rejection instead of filling it). The mask, the gap-straddle and the LED agreement are all
       computed here in the input frame and then PROJECTED onto `nn` through `corr.keptIdx`. Reading
       an input-frame array at a kept index — which is what this block did from #2333 until now — is
       exact up to the first rejection and one-off per rejection after it: on a real night at a 29 %
       correction rate, most of the record's rMSSD/SD1/LF:HF pairs were being judged by a neighbour's
       SQI and flag, and the gap-straddle test was run on the first `nn.length` input intervals only. */
    const nIn = rr.length;
    const spansTime = intervalsSpanningTimeGap(rec.relSec, rec.fs, footSpineOK ? det.feet : det.peaks, nIn);
    /* §4 — an interval that BRIDGES a beat §3 removed is the same kind of non-measurement, arrived at a
       different way: the beat between its endpoints was deleted, so the difference spans ~2 true
       intervals. It is invisible to `intervalsSpanningTimeGap`, which reads the SOURCE grid — and a
       dropped beat leaves no discontinuity in `relSec`, every sample is still present. (That blindness
       is by design, and is why §4 sat deferred behind `nGapSpanIntervals: 0 -> 0`: the counter watched
       to decide whether §4 fires is the one quantity guaranteed not to respond. §4a.) */
    /* ── §∅: A PINNED SPAN IS AN ABSENCE, SO AN INTERVAL CROSSING ONE IS NOT A MEASUREMENT ───────
       `pinnedSpans` has detected in-band blanking since #2317 and the export has REPORTED it as
       `quality.pinnedCoverage` — but nothing ever SUBTRACTED it, so every rMSSD/SD1/LF:HF was
       computed as though the blanked samples were signal. The detector and the reporting were built;
       the consumption was not, which is the §∅ failure one layer up: a number that describes absence,
       sitting beside numbers computed as if there were none.

       Owner ruling (P5, 2026-09-12): a pinned span is an ABSENCE and is excluded LIKE A GAP. So this
       is deliberately the same term in the same conjunction as `spansGapIn`, not a new mechanism —
       an interval that crosses blanking is the identical kind of non-measurement as one that crosses
       a delivery hole, and `BLE-TRANSPORT-REDESIGN` §1.2's Done-when is exactly that a planted
       blanking run must reach a null-or-coverage-annotated metric and nothing else.

       UNION ACROSS CHANNELS, and that choice is conservative on purpose. The beat train is a
       consensus over the optical channels, so if ANY contributing channel was blanked across the
       interval the consensus had nothing to agree about there. Taking the intersection would let a
       single surviving channel launder a blanked consensus into a measurement — the same shape as a
       fabricated value, arrived at by voting. The cost is over-exclusion where one channel blanks
       alone, and the corpus figure for that is in the PR rather than assumed.

       SAMPLE INDICES THROUGHOUT — no time conversion. A span is `{first, n}` over the raw channel
       array and the fiducials are indices into that same array, so the overlap test is exact; going
       via `relSec` would introduce a rounding question where there is not one. */
    const pinFid = footSpineOK ? det.feet : det.peaks;
    const pinRanges = [];
    for (const sp of rec.spans || []) {
      for (const r of (sp && sp.spans) || []) {
        if (r && r.n > 0) pinRanges.push([r.first, r.first + r.n - 1]);
      }
    }
    pinRanges.sort((a, b) => a[0] - b[0]);
    const spansPinIn = new Array(nIn);
    let nPinSpanIntervals = 0;
    for (let i = 0; i < nIn; i++) {
      let hit = false;
      if (pinRanges.length && pinFid && pinFid[i] != null && pinFid[i + 1] != null) {
        /* ── §∅ C4: THE TWO SIDES OF THIS TEST LIVE ON DIFFERENT GRIDS ───────────────────────────
           A pin range is a pair of INTEGER sample indices, and `hi0` names the LAST HELD sample. A
           foot is FRACTIONAL — `det.feet` interpolates between samples — so an interval that starts
           inside the last held sample has `a` in `(hi0, hi0 + 1)`, and the bare `hi0 >= a` read
           false. That interval crosses blanking at one end and stayed in SDNN: 12.4 ms against a
           clean 0.6 ms on the planted run below.

           So each endpoint snaps OUTWARD onto the sample grid the ranges already use: the interval
           `[a, b]` touches samples `floor(a)` through `ceil(b)`. The direction is deliberate. A
           sample index covers a span of time, not an instant, so a foot anywhere inside sample
           `hi0` read that sample, and the union rule above is conservative on purpose. */
        const a = Math.floor(pinFid[i]),
          b = Math.ceil(pinFid[i + 1]);
        for (const [lo0, hi0] of pinRanges) {
          if (lo0 > b) break; // sorted ⇒ nothing later can overlap
          if (hi0 >= a) {
            hit = true;
            break;
          }
        }
      }
      spansPinIn[i] = hit;
      if (hit) nPinSpanIntervals++;
    }

    const spansGapIn = new Array(nIn);
    const cleanIn = new Array(nIn);
    /* An interval that touches a flat stretch of the ring wave is no measurement, also when both of
       its beats stay. It joins the gap term, so both statistics channels and the chart leave it out. */
    let nFlatSpanIntervals = 0;
    const touchesFlat = (i) => {
      if (!flatSpans.length || !pinFid || pinFid[i] == null || pinFid[i + 1] == null) return false;
      const a = Math.floor(pinFid[i]),
        b = Math.ceil(pinFid[i + 1]);
      return flatSpans.some(([s0, s1]) => s0 <= b && s1 >= a);
    };
    let nGapSpanIntervals = 0; // over EVERY input interval — a straddle correctRR also rejected still straddled
    for (let i = 0; i < nIn; i++) {
      const onFlat = touchesFlat(i);
      if (onFlat) nFlatSpanIntervals++;
      spansGapIn[i] = !!spansTime[i] || !!(bridged && bridged[i]) || onFlat;
      if (spansGapIn[i]) nGapSpanIntervals++;
      /* PQ-1 · THE SUBSTITUTION STAYS, DELIBERATELY. `sqi` now holds `null` for a beat the inertial
         lane never covered, and this mask decides which INTERVALS feed rMSSD and pNN50. Dropping an
         interval because the motion axis of one of its two beats went unmeasured would subtract time
         from a continuous stretch of pulse, and reduced coverage ANNOTATES rather than refusing
         (owner ruling 2026-09-17): the beat is still a beat, and `nBeatsMotionUncovered` beside the
         scores is what names the reduced coverage. The locals exist so the narrowing is visible to
         the typechecker, which an element access on a variable index does not carry. */
      const _q0 = sqi[i],
        _q1 = sqi[i + 1];
      const q0 = _q0 != null ? _q0 : 1,
        q1 = _q1 != null ? _q1 : 1;
      cleanIn[i] = corr.flags[i] === 0 && q0 >= 0.5 && q1 >= 0.5 && !spansGapIn[i] && !spansPinIn[i];
    }
    // …projected onto the kept series: cleanMask[j] / spansGap[j] describe nn[j], not input interval j.
    const kIdx = corr.keptIdx;
    const _spansGap = kIdx.map((i) => spansGapIn[i]);
    /* §∅ — `null` when there is no kept series at all, because `[]` over an empty series would
       claim "no interval spans a gap" about a series that does not exist. */
    const _spansGapRuns = kIdx && kIdx.length ? runsFromMask(_spansGap) : null;
    /* THE MARK OF A DROPPED INTERVAL SURVIVES FOR THE CHART (Tern #23058, Lark #23053). The projection
       above keeps the mark of a KEPT interval only. `correctRR` drops an interval that spans a hole of
       1 s or more, so its mark went with it, and the tachogram drew one line across the hole. Kept
       interval `j` is marked when any input interval from `keptIdx[j-1] + 1` to `keptIdx[j]` spans a
       gap. Interval 0 has no line before it, so it takes no mark. A dropped artefact with no gap marks
       nothing. The field rides on `r` for the page only; the export does not carry it. */
    const _gapBefore = kIdx.map((ki, j) => {
      if (j === 0) return false;
      for (let i = kIdx[j - 1] + 1; i <= ki; i++) if (spansGapIn[i]) return true;
      return false;
    });
    const _gapBeforeRuns = kIdx && kIdx.length ? runsFromMask(_gapBefore) : null;
    const _spansPin = kIdx.map((i) => spansPinIn[i]);
    /* ⚠️ BOTH CONSUMERS, because `timeDomain` excludes through TWO separate channels and they feed
       different metrics: `omit` filters the base that SDNN/meanRR/HR are computed over, while
       `cleanMask` gates the successive-difference loop behind rMSSD/pNN50. Adding the pinned term to
       `cleanIn` alone — which is where this change started — excluded blanking from rMSSD and left it
       IN SDNN, a half-fix that would have read as done: the planted run would have moved one metric
       and not the other, and no assertion watched the pair. `spansOmit` is the union, so an absence
       is absent from both. */
    const spansOmit = kIdx.map((i) => spansGapIn[i] || spansPinIn[i]);
    const cleanMask = kIdx.map((i) => cleanIn[i]);
    /* The surge search takes its mask from the kept beats, never `_spansGap`: see `surgeHoles`. */
    // OXYDEX-PULSE-RESOURCING §Phase 4: whole-record CVHR from the corrected NN series (autonomic
    // apnea correlate). Emitted for every PPG record; the Integrator only corroborates the FINGER one
    // (the O2Ring's own pleth) against ECGDex cardiac CVHR. index = events/hour (0 = none detected).
    /* OBSERVED seconds for the index's denominator (DEEP-AUDIT-VI F3 port). Measured here with the
       SAME rule ECGDex applies to its own beat series — inter-beat deltas over the gap cut are dead
       time, not a long interval — rather than reusing `ppgCoverage`, which answers the neighbouring
       question about the SAMPLE stream: a hole in the samples and a hole in the accepted beat series
       are not the same set, and the denominator has to match the series the events came from. */
    /* ── THE SHARED CUT BUYS A DEFINITION, NEVER AN AGREEMENT ────────────────────────────────────
       This mirrors ECGDex's `GAP_S`, so both nodes count an apnea-band event against the same dead-time
       rule. That is definitional alignment, and it is the whole of what the shared value buys. It does
       NOT make the two indices interchangeable night to night. The GAP_S sweep moved both constants
       together over 3-60 s: neither index moves with the cut, and at EVERY value the ECGDex and PpgDex
       indices rank-correlate across 23 paired nights at Spearman 0.03-0.05, with a median absolute gap
       of 1.0-1.1 events/h against medians of 6.2 and 5.9 (`audits/GAP-S-SWEEP-2026-09-22.json`,
       `report.perValue.<v>.cross`). So the cut is not what decides agreement, and a reader who takes one
       index for the other has no support from this constant.
       POPULATION: those 23 nights pair the H10 against the Verity, which `deriveSiteFromLayout` reads as
       `site: 'wrist'`. The Integrator's `fuseCvhrCorroboration` reads `site: 'finger'`, the ring's own
       pleth, so the sweep measures none of the nights that fusion sees. Neither direction transfers. */
    let _cvhrActiveSec = 0;
    for (let k = 1; k < corr.tt.length; k++) {
      const _d = corr.tt[k] - corr.tt[k - 1];
      if (_d > 0 && _d <= PPG_CVHR_GAP_S) _cvhrActiveSec += _d;
    }
    /* Same seam refusal as F10's above. `cvhrFromNN` takes no record, so it cannot see the seam and
       the gate belongs at the caller — it counts apnea-band events per hour of observed recording, and
       an hour that spans a clock discontinuity is not an hour it observed. */
    const _cvhr = _clockSeam ? { events: [], index: null, reason: 'clock-seam' } : cvhrFromNN(corr.nn, corr.tt, _cvhrActiveSec, surgeHoles(corr.tt));
    /* Pair adjacency in the kept frame: `adj[j]` is false when nn[j-1] and nn[j] were NOT input
       neighbours, i.e. correctRR dropped ≥1 interval between them. Their successive difference then
       spans an unaccepted beat — the very pair the pre-#2333 in-place fill excluded through its own
       flag — and rMSSD/pNN50/SD1 must not count it. adj[0] is vacuous. */
    const adj = kIdx.map((i, j) => j === 0 || i === kIdx[j - 1] + 1);
    // §5: per-interval mean LED agreement (null when single-channel) for the per-epoch ribbon
    const agreeI = cons.singleChannel
      ? null
      : kIdx.map((i) => {
          const a0 = cons.agree[i],
            a1 = cons.agree[i + 1];
          return a0 != null && a1 != null ? (a0 + a1) / 2 : a0 != null ? a0 : a1 != null ? a1 : null;
        });
    /* A6 — `|| {}` PUBLISHED `undefined`, AND `JSON.stringify` DROPS THE KEY (Tern batch 64 A6).
       `timeDomain` returns null under two intervals, so the result object read `hr: td.hr` off an
       empty object: the key existed with the value `undefined`. An in-realm reader testing
       `r.hr === null` saw false, and a serializer that copies keys emitted no key at all. §∅ asks
       for null, so the absent twin below carries one null per field the function would have
       measured, and it names its own reason. The twin is NOT `timeDomain`'s return: the per-epoch
       call at the epoch loop above tests `if (!td) continue`, and an object there would publish an
       epoch the function refused. */
    const TD_ABSENT = {
      meanRR: null,
      sdnn: null,
      rmssd: null,
      pnn50: null,
      hr: null,
      lnRMSSD: null,
      triIdx: null,
      nDispersionIntervals: null,
      /* S3 · the record publishes the population behind its rate, and this stand-in is the arm where
         no interval series exists at all: `null` with the basis the two reasons below already name. */
      nAcceptedIntervals: null,
      hrBasis: null,
      nBeatPairs: null,
      nBeatPairsOmitted: null,
      dispersionReason: 'no-interval-series',
      beatPairReason: 'no-interval-series'
    };
    const td = /** @type {any} */ (timeDomain(nn, cleanMask, spansOmit, adj) || TD_ABSENT);
    const poin = poincare(nn, cleanMask, adj, spansOmit);
    /* ── #2 treatment (1): the frequency domain must not see correctRR's substitutes ──────────────
       A rejected interval is replaced by the local-median reference and pushed into `nn`, so at this
       file's own correction rates a real share of the series is a repeated constant. `timeDomain`
       and `poincare` already refuse those via `cleanMask`; `lombScargle` did not, and a constant run
       is not spectrally neutral — it is power at DC that the detrend spreads across the band.

       Dropping is the RIGHT treatment here and only here. Lomb-Scargle exists to analyse
       IRREGULARLY sampled series: it consumes (time, value) pairs and has no notion of adjacency, so
       removing a sample removes exactly that sample. `dfaAlpha1` and `sampEn` below read SEQUENCE
       STRUCTURE, where the same removal would splice two non-adjacent beats together and fabricate a
       pattern — a fabricated ADJACENCY in place of a fabricated value. So they do not drop and they
       do not splice: they SEGMENT at every gap and pool inside the estimator, which is treatment (2)
       of the brief's "#2 RE-SCOPED" block and lands below.

       Sparse-clean records degrade HONESTLY rather than silently: `lombScargle` already refuses
       under 8 samples (`return null`), and every frequency consumer already handles a null block. */
    const _fqT = [],
      _fqV = [];
    for (let i = 0; i < nn.length; i++) {
      if (cleanMask[i]) {
        _fqT.push(corr.tt[i]);
        _fqV.push(nn[i]);
      }
    }
    const freq = lombScargle(_fqT, _fqV);
    /* The CONTIGUOUS RUNS of the kept series. `adj[j] === false` says a dropped interval sits between
       nn[j-1] and nn[j], so that is where the sequence is cut. A record with nothing dropped yields
       one run spanning everything, which both estimators treat exactly as the whole-record form did —
       so a gapless input keeps its old numbers and gains no annotation key.
       An interval that spans lost time is in no run (Swift F19): it is not a beat-to-beat interval. */
    const _seqRuns = sequenceRuns(nn.length, adj, spansOmit);
    const _dfaSeg = nn.length ? dfaAlpha1Segmented(nn, _seqRuns) : null;
    const _seSeg = nn.length ? sampEnSegmented(nn, _seqRuns, 2, 0.2 * std(nn.filter((_, i) => !spansOmit[i]))) : null;
    const dfa1 = _dfaSeg ? _dfaSeg.value : null;
    const se = _seSeg ? _seSeg.value : null;
    /* Reduced coverage ANNOTATES (§∅). The keys appear only once the series was actually cut, so no
       committed gapless fixture moves for a key that would describe nothing. */
    const _segAnno = (seg, cut) => {
      if (seg && seg.reason) return { reason: seg.reason }; // the estimator refused, cut or not
      if (!cut) return {};
      if (!seg) return { reason: 'no-run-over-floor' };
      return { segments: seg.segments, coveragePct: nn.length ? r1((100 * seg.covered) / nn.length) : null };
    };
    // One run can still be cut: a declined interval at an end shortens it.
    const _seqCut = _seqRuns.reduce((n, [a, b]) => n + b - a, 0) < nn.length || _seqRuns.length > 1;
    const _dfaAnno = _segAnno(_dfaSeg, _seqCut);
    const _seAnno = _segAnno(_seSeg, _seqCut);

    /* ── perfusion index: AC over the LED-attributable DC, across an arbitrary span ─────────────
       DC is `mean|ch - ambient|`, never `mean|ch|`. The Verity's ambient phase is the detector's
       zero-light reading, and it sits ~650,000 counts away from zero on every file: measured over 27
       real nights (103.2 M rows, 162.7 h) its mean runs 650,473-650,720 counts, a 0.038 % spread. So
       `|ch|` is a pedestal plus the light, and dividing by it under-reports the perfusion index by the
       whole pedestal. Measured on those nights, the correction is 0.78x-3.90x (median 2.02x) between
       nights, and 1.14x-177x WITHIN one night, so the trend's SHAPE was wrong and not only its scale.
       Ambient has no overnight dynamic range of its own (DEEP-DIVE 3.2 refuted it as an SQI on this
       same corpus), so this REFERENCES the denominator to zero light; it does not subtract ambient
       from the signal.
       A layout with no ambient column keeps `mean|ch|`. That is the O2Ring finger site, whose ring
       AC-couples and gain-normalises on-device, so the subtraction already sits in the bytes;
       `parsePPG` writes NaN there deliberately. Reading the fallback is the measurement here, and it
       is not an absence standing in as a value.
       GENUINELY PER-SPAN. This read `() => ...` over two whole-record constants, so every epoch's
       `pi` carried the same number and the per-epoch series drew a flat line that `buildEpochs`
       believed it had measured: it passed the epoch midpoint and the closure discarded the argument. */
    /* An ambient array with NO finite sample in it is an ABSENT COLUMN, not a dropout: `parsePPG`
       drops any row whose ambient fails `isFinite` while the column exists, so every retained row of
       a Verity file carries a finite ambient, and an all-NaN array can only be the layout that writes
       NaN deliberately. That is what makes the pedestal fallback safe rather than an absence read as a
       value — and it is why this reads finiteness instead of trusting the array's presence. */
    let _ambRef = null;
    if (rec.amb && rec.amb.length === raw.length) {
      for (let i = 0; i < rec.amb.length; i++) {
        if (Number.isFinite(rec.amb[i])) {
          _ambRef = rec.amb;
          break;
        }
      }
    }
    /* API sweep F019 — epoch bounds are device seconds, and a dropped or spliced row moves the device
       axis off the i/fs grid. Where `relSec` is a monotonic axis over these samples, the bound maps
       through it; otherwise the uniform grid stays, as before. */
    const _rs = rec.relSec && rec.relSec.length === raw.length ? rec.relSec : null;
    let _rsMono = !!_rs;
    for (let i = 1; _rsMono && i < _rs.length; i++) if (!(_rs[i] >= _rs[i - 1])) _rsMono = false;
    const _secToIdx = (t) => {
      if (!_rsMono) return Math.round(t * rec.fs);
      let lo = 0,
        hi = _rs.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (_rs[mid] < t) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    /* AN ABSENT RUN IS NOT A PULSE AMPLITUDE. Where every optical channel sat at its floor
       (`envelopeAbsent`, the census `coveragePct` reads), the band-passed waveform holds the step into
       and out of the run, and the mean level halves. A 10 min record whose last 5 min were zero read
       2.28 % for a pulse that reads 0.22 % alone. Those samples leave both sums, with the filter edge
       on each side of the run: `bandpass` pads 3 periods of its 0.5 Hz high-pass corner for the same
       transient, and that is the margin here. No sidecar is needed; the census is of the samples. */
    const _envPI = raw.length === rec.n ? envelopeAbsent(rec.spans, rec.n) : null;
    /* THREE NAMES FOR TWO MASKS. `_piLost` is the mask of the runs with no light signal, and the
       contact verdict of the ring reads that one, so a record with no accepted pulse keeps its
       `no-pulse-contact`. `_piSkip` adds each stretch with no accepted pulse, and each published
       index reads it, here and in `ppgdex-morph.js`. */
    let _piLost = null;
    let _piSkip = null;
    const _piFeet = det.feet
      .filter((f, k) => _pavOk[k] && Number.isFinite(f))
      .map((f) => Math.round(f))
      .sort((a, b) => a - b);
    {
      const edge = Math.round((PI_EDGE_PERIODS * rec.fs) / PI_EDGE_CORNER_HZ);
      /* Only a run longer than the longest interval this node accepts as a pulse (`correctRR` keeps
         300 to 2000 ms) is a run with no pulse in it. A shorter run at the floor is the low part of
         one pulse wave, and it stays in the sums. */
      const minRun = Math.round(PI_ABSENT_MIN_SEC * rec.fs);
      /** @type {Array<[number, number]>} */
      const lost = [];
      if (_envPI && _envPI.spans) for (const sp of _envPI.spans) if (sp[1] - sp[0] + 1 > minRun) lost.push(sp);
      /* THE WINDOW ALSO FINDS ITS OWN LOST RUNS. The census above takes a held run at 200 samples,
         and the coverage of the export reads that census, so it stays as it is. Here the limit is
         2 s in time, on all channels together: where no channel moved for longer than one pulse
         interval can last, no pulse amplitude was measured. */
      if (Array.isArray(rec.ch) && rec.ch.length && rec.ch[0].length === raw.length && minRun >= 1) for (const sp of heldTogether(rec.ch, minRun)) lost.push(sp);
      if (lost.length) {
        _piLost = new Uint8Array(raw.length);
        for (const sp of lost) _piLost.fill(1, Math.max(0, sp[0] - edge), Math.min(raw.length, sp[1] + 1 + edge));
      }
      _piSkip = _piLost ? _piLost.slice() : new Uint8Array(raw.length);
      for (const sp of noPulseStretches(_piFeet, raw.length, PPG_BEAT_GAP_SEC * rec.fs)) _piSkip.fill(1, Math.max(0, sp[0] - edge), Math.min(raw.length, sp[1] + 1 + edge));
    }
    /* The stretches of 60 s or longer that the index leaves out, in seconds of the file. The page stops its
       perfusion line at each one (Tern #31062). The list is not in the export. */
    /** @type {Array<{a: number, b: number}>} */
    const perfusionLeftOut = [];
    if (_piSkip && rec.relSec) {
      let from = -1;
      for (const [i, v] of _piSkip.entries()) {
        if (v && from < 0) from = i;
        const end = v ? (i === _piSkip.length - 1 ? i : -1) : i - 1;
        if (from < 0 || end < 0) continue;
        const a = rec.relSec[from],
          b = rec.relSec[Math.min(end, rec.n - 1)];
        if (b - a >= PI_LEFT_OUT_SEC) perfusionLeftOut.push({ a, b });
        from = -1;
      }
    }
    /* The index of one span over the published mask. `out.reason` names a refusal for too few pulses:
       a noise floor has a deviation too, and it is not a pulse. */
    const perfWindow = (t0Sec, t1Sec, out) => {
      const s0 = t0Sec == null ? 0 : Math.max(0, _secToIdx(t0Sec));
      const s1 = t1Sec == null ? raw.length : _secToIdx(t1Sec);
      let nPulse = 0;
      for (const f of _piFeet) if (f >= s0 && f < s1 && !_piSkip[f]) nPulse++;
      if (nPulse < PI_MIN_PULSES) {
        if (out) out.reason = 'too-few-pulses';
        return null;
      }
      return perfOver(_piSkip, t0Sec, t1Sec);
    };
    const perfOver = (skip, t0Sec, t1Sec) => {
      const nSpan = Math.min(raw.length, bp.length);
      const s0 = t0Sec == null ? 0 : Math.max(0, _secToIdx(t0Sec));
      const s1 = t1Sec == null ? nSpan : Math.min(nSpan, _secToIdx(t1Sec));
      if (s1 - s0 < 2) return null;
      let dcSum = 0,
        dcN = 0;
      for (let i = s0; i < s1; i++) {
        if (skip && skip[i]) continue;
        const d = _ambRef ? raw[i] - _ambRef[i] : raw[i];
        if (!Number.isFinite(d)) continue;
        dcSum += d < 0 ? -d : d;
        dcN++;
      }
      let acSum = 0,
        acN = 0;
      for (let i = s0; i < s1; i++) {
        if (Number.isFinite(bp[i]) && !(skip && skip[i])) {
          acSum += bp[i];
          acN++;
        }
      }
      // §∅ — a span with nothing finite in it reports nothing, never a 0 perfusion index
      if (!dcN || acN < 2) return null;
      const m = acSum / acN;
      let v = 0;
      for (let i = s0; i < s1; i++) {
        if (Number.isFinite(bp[i]) && !(skip && skip[i])) {
          const dd = bp[i] - m;
          v += dd * dd;
        }
      }
      const dc = dcSum / dcN;
      return dc > 0 ? r2((100 * Math.sqrt(v / acN)) / dc) : null;
    };

    /* THE COVERED SPAN OF THE INDEX (board #20346, Tern #20370). The index leaves out each lost run
       and the filter edge beside it, and no other field showed that loss: with 300 of 600 s lost,
       `analyzablePct` read 100. `spanSec` is the length the window read, and `coveredSec` is the
       part that stayed in the sums. Reduced coverage annotates: the value stays, and the two
       numbers are beside it, also beside a null. */
    const perfCover = () => {
      const nSpan = Math.min(raw.length, bp.length);
      if (!(rec.fs > 0) || nSpan < 2) return { spanSec: null, coveredSec: null };
      let n = 0;
      for (let i = 0; i < nSpan; i++) if (Number.isFinite(bp[i]) && !_piSkip[i]) n++;
      return { spanSec: Math.round((10 * nSpan) / rec.fs) / 10, coveredSec: Math.round((10 * n) / rec.fs) / 10 };
    };
    const _piCover = perfCover();
    const _piRecOut = /** @type {{ reason?: string }} */ ({});
    const _piRec = perfWindow(null, null, _piRecOut);

    P(80, 'Epochs…');
    const epochs = buildEpochs(nn, corr.tt, motion, perfWindow, cleanMask, agreeI, adj, spansOmit, rec.epochGrid);
    /* MET-10a · THE NIGHT'S PERFUSION-INDEX DISTRIBUTION. The 5th, 50th and 95th percentiles of the
       per-epoch perfusion index, over the epochs whose own span gave a finite index (`perfWindow`
       returns null over a span with no finite sample, and that epoch leaves the population). The
       percentile interpolates linearly between order statistics at rank (n − 1)·q, the numpy default,
       so a comparator that reads the same epoch series reads the same value. `piEpochs` is the
       population. No floor: a short night keeps its percentiles and its small `piEpochs` beside them
       (reduced coverage annotates). A night with no epoch, or none with a finite index, is null under
       `piPercentileReason`. */
    const _piEp = [];
    for (let k = 0; k < epochs.length; k++) if (Number.isFinite(epochs[k].pi)) _piEp.push(epochs[k].pi);
    _piEp.sort((x, y) => x - y);
    const _piQ = (q) => {
      const rk = (_piEp.length - 1) * q,
        lo = Math.floor(rk);
      return lo + 1 < _piEp.length ? _piEp[lo] + (rk - lo) * (_piEp[lo + 1] - _piEp[lo]) : _piEp[lo];
    };
    const piPercentileReason = !epochs.length ? 'no-epochs' : !_piEp.length ? 'no-finite-pi' : null;

    // quality
    /* §∅ — A MEAN OVER AN EMPTY BEAT POPULATION IS UNMEASURED, NEVER 0. `sqi` carries one entry per
       detected beat, so an empty array means the detector placed NO beats: no pulse population to score.
       The old `: 0` published the WORST value on this 0..1 scale, and `meanSQI` feeds the Ganglior
       confidence, so every consumer read a measured worst score over nothing. The page already draws a
       dash, because it reads the POPULATION (`sqiAbsent` in `ppgdex-app.js`, #5272) rather than the
       number — and the export and every cross-node consumer still read the 0 the page hides. The
       clean-beat share two lines below refuses with its own cause; the mean now answers the same way.
       A record whose beats ALL scored zero keeps its measured 0 and its grade. */
    /* ∅ PQ-1 · THE POPULATION IS THE SCORED BEATS, and `sqi` now holds a `null` for every beat whose
       motion axis was never measured. A mean over the raw array would read those nulls as 0 through
       `mean`, which is the opposite error of the one above, so the scored subset IS the population and
       its size travels beside the value. `nBeatsScored` plus `nBeatsMotionUncovered` equals the
       detected beat count, which is how a reader checks the arithmetic. */
    const _sqiScored = sqi.filter((q) => q != null);
    const nBeatsMotionUncovered = sqi.length - _sqiScored.length;
    const nBeatsScored = _sqiScored.length;
    const meanSQI = _sqiScored.length ? r2(mean(_sqiScored)) : null;
    /* A1 — TWO ABSENCES, TWO CAUSES. A record whose channels placed beats that the vote then
       dropped is NOT a record with no pulse population, and the old single reason said it was. The
       voter test above keeps a live LED beside dead columns, so the remaining case is a genuine
       disagreement between voters, which the count of dropped clusters measures. */
    /* S2 · THREE STATES REACHED ONE SENTENCE. A record arrives at `nBeats 0` three ways: no
       optical column was usable, so no vote ran (`cons.nVoters === 0`); the usable columns placed
       no beat; or the vote dropped every cluster. The consensus already carries the voter count and
       the dropped-cluster count, so the cause is named ONCE here and every refusal below reads it.
       The old sentence told a reader the DETECTOR found nothing on a record whose columns the
       voter test had already declared unreadable, which is a different defect with a different fix.
       The CAUSE is the phrase; each refusal below appends its own consequence, so the detector case
       reproduces the sentence every consumer already reads and only the two new states differ. */
    /* A FOURTH STATE (Tern #25230). The detector placed beats, and the gap test or the flat test of
       the reference channel then removed each one. The cause names each test with its count. The
       counts can overlap, because one beat can fail two tests. */
    const _removalParts = [];
    if (nGapBeats > 0) _removalParts.push(nGapBeats + ' at a rejected sample of the stream (gap test)');
    if (nStepBeats > 0) _removalParts.push(nStepBeats + ' at a clock step where no row carries a time (step test)');
    if (refFlatBeats > 0) _removalParts.push(refFlatBeats + ' where the reference channel lost its pulse (flat test)');
    if (nFlatBeats > 0) _removalParts.push(nFlatBeats + ' in a stretch where the ring wave was flat for a beat or longer (stop test)');
    if (refSettleBeats > 0) _removalParts.push(refSettleBeats + ' at the edge of such a run (settle test)');
    const noBeatCause = sqi.length
      ? null
      : nBeatsBeforeRemoval > 0 && nBeatsRemoved >= nBeatsBeforeRemoval
        ? 'every detected beat left the list — ' + nBeatsBeforeRemoval + ' detected, ' + _removalParts.join(', ')
        : cons.nVoters === 0
          ? 'no optical channel was usable — no column carried a plausible pulse cadence, so no vote ran'
          : cons.nDropped > 0
            ? 'no beat survived the 3-LED vote — ' + cons.nDropped + ' cluster(s) carried one voter only'
            : 'no beats were detected';
    const meanSQIReason = _sqiScored.length
      ? null
      : sqi.length
        ? 'every detected beat sits outside the inertial coverage — the motion axis of this score was never measured'
        : noBeatCause + ' — no pulse population to score';
    const cleanBeats = _sqiScored.filter((s) => s >= 0.5).length;
    /* §∅ — A SHARE OF NO BEATS IS UNMEASURED, NOT 0 %. `sqi` holds one entry per detected beat, so an
       empty array means the detector placed NO beats: a record with no pulse population, not a record
       that scored 0 % clean. The old `: 0` published a measured-looking zero, and `analyzablePct`
       inherited it as a product of it, so a reader saw "0 % clean / 0 % analyzable" — the worst possible
       night — when nothing had been scored at all. ECGDex answers the identical pair at
       `ecgdex-dsp.js:1276-1281` with `null` plus a cause of its own; this follows that shape. The product
       refuses with its OWN reason rather than borrowing the clean-beat one: `cleanBeatPct × …` coerces
       `null` to 0, so a nulled clean-beat share alone would republish a fabricated 0 % analyzable. */
    const cleanBeatPct = _sqiScored.length ? Math.round((100 * cleanBeats) / _sqiScored.length) : null;
    const cleanBeatPctReason = _sqiScored.length
      ? null
      : sqi.length
        ? 'every detected beat sits outside the inertial coverage — no beat carries a motion axis to score'
        : noBeatCause + ' — no pulse population to score';
    /* PG-4 · THE ENVELOPE SHARE, AND THE PRODUCT THAT READS IT. `coveragePct` is now the share of
       the record's own samples that any optical channel measured (`envelopeAbsent` above), not an
       alias of the beat share. `analyzablePct` folds it in the way the sibling node does
       (`analyzablePct = cleanBeatPct × min(1, coveragePct / 100)`), with this node's motion
       discount kept beside it. Each absent input names ITSELF: a product of three factors that
       borrows one neighbour's reason sends a reader to the wrong place. */
    const _env = envelopeAbsent(rec.spans, rec.n);
    const coveragePct = _env == null ? null : r1(100 * (1 - _env.absent / _env.of));
    const coveragePctReason =
      _env != null
        ? null
        : !(rec.n > 0)
          ? 'no sample count — this recording carries no samples to divide by, so no envelope share exists'
          : 'no rail census — no optical channel carried a readable pinned-span set, so the measured share of the envelope is unknown (never a defaulted 100 %)';
    const _covFactor = coveragePct == null ? null : Math.max(0, Math.min(1, coveragePct / 100));
    /* ∅ PQ-1 · THE DENOMINATOR IS THE COVERED BEATS. The filter below asks `motionAt(p) > 0.5`, and
       an unreached cell answers 0, so every beat inside an inertial blank counted as EXAMINED AND
       CLEAN: the 600 s blank of P1-A published `motionRejectedPct 0` over a gate that saw none of
       those beats. The share is now the share of the beats the gate could read. */
    const _motionExamined = motion.hasData ? det.peaks.filter((p) => /** @type {any} */ (motionCoveredAt)(p)) : null;
    const motionRejected = _motionExamined ? _motionExamined.filter((p) => /** @type {any} */ (motionAt)(p) > 0.5).length : null;
    const nBeatsMotionExamined = _motionExamined ? _motionExamined.length : null;
    /* §∅ — `0` is the BEST value on this scale, so a recording with no inertial stream
       published a perfect "no beat was rejected" over a gate that never ran. Four of the seven
       committed PpgDex goldens carried that fabricated 0. The rate refuses WITH A REASON instead.
       The reduced coverage it stands for ANNOTATES the analyzable share below, and does not refuse
       it (owner ruling 2026-09-17: a discontinuity refuses, reduced coverage annotates). */
    const motionRejectedPct = motionRejected == null || !nBeatsMotionExamined ? null : r1((100 * motionRejected) / nBeatsMotionExamined);
    const motionRejectedPctReason = !motion.hasData
      ? 'no inertial stream was loaded — no beat was examined for motion'
      : !det.peaks.length
        ? noBeatCause + ' — no pulse population to gate for motion'
        : nBeatsMotionExamined
          ? null
          : 'every detected beat sits outside the inertial coverage — the motion gate examined none of them';
    /* §∅ — the refusal ECGDex published at `ecgdex-dsp.js:1292-1293`: an interval series with
       nothing in it has no population to repair, so the rate is `null` WITH A REASON, never `0`.
       `0` is the BEST value on this scale — `correctionRate > 20` is one of the `hrvLowConfidence`
       tests — so a fabricated 0 reads as "nothing needed repair". */
    const correctionRate = rr.length ? r1((100 * corr.nCorr) / rr.length) : null;
    const correctionRateReason = rr.length ? null : 'no interval series — no population to correct';
    /* §∅ — the discount is EXPLICIT, because `1 - null / 100` is 1 and that arithmetic
       would read as a deliberate "nothing was rejected" on a refused rate. An unmeasured gate
       discounts nothing, so the share stays the clean-beat share and the refusal above says why. */
    const motionDiscount = motionRejectedPct == null ? 0 : motionRejectedPct / 100;
    const analyzablePct = cleanBeatPct == null || _covFactor == null ? null : Math.round(cleanBeatPct * _covFactor * (1 - motionDiscount));
    const analyzablePctReason =
      analyzablePct != null
        ? null
        : cleanBeatPct == null
          ? 'the clean-beat share is unmeasured, so the motion gate has nothing to discount — no analyzable share exists'
          : 'the envelope share is unmeasured, so the clean-beat share cannot be discounted by the time the capture held signal — no analyzable share exists';
    // magnetometer interference coverage (informational — does not alter SQI/conf)
    // §3a: epochs with no posture datum leave the DENOMINATOR — they are not evidence of a clean field.
    const magKnown = epochs.filter((e) => e.magInterference != null);
    const magEpochs = magKnown.filter((e) => e.magInterference).length;
    const magInterferencePct = motion.hasMag && magKnown.length ? Math.round((100 * magEpochs) / magKnown.length) : null;

    // ── Segment-wise SDNN (SDNN-VS-ECG-GROUND-TRUTH, validated on the 2026-07-07 paired night) ──
    // Whole-record SDNN folds in SDANN (drift BETWEEN 5-min means) + a few motion/artifact epochs,
    // which optical baseline-wander/PTT inflates most → +26% vs chest ECG. Segment-wise aggregation
    // removes both: sdnnIndex (mean per-5-min SDNN, Task-Force); the QUALITY-GATED MEDIAN of per-5-min
    // SDNN removes the most. These are additive; whole-record `sdnn` is unchanged.
    //
    // THE BIAS MAGNITUDES ARE NOT QUOTED, deliberately (PPGDEX-JITTER-AND-REFERENCE-FOLLOWUPS §1,
    // owner-ratified 2026-08-04). The former +26/+18/+3.5% came from ONE paired night (2026-07-07).
    // Re-derived with the committed apparatus on the multi-night corpus, sdnnRobust reads +10.8%
    // (finger) and +18.7% (Verity) against ECGDex's dispSd — so +3.5% does not reproduce, and it was
    // shipping to users inside `sdnnNote` as an accuracy claim. The gap is NOT attributable (corpus,
    // method and the original figure are indistinguishable with no committed original), so the number
    // is withdrawn rather than replaced: swapping one unverifiable constant for another repeats the
    // defect in fresher paint. The ORDERING — whole > index > robust — is what was actually observed
    // and is what the note now states.
    // Same gate extends to the long-term-dominated metrics that inherit the SDANN inflation:
    // SD2 (whole +54% → robust +4%), LF/HF band power (whole totalPower +89% → gated-median LF+HF +7%).
    // VLF is deliberately NOT robust-corrected — a 5-min epoch can't resolve <0.04 Hz — it stays
    // flagged. Residual HF (+17%) is genuine respiratory PTT — but its excess is MOTION-DRIVEN
    // (+43% high-motion vs +12% low-motion on the paired night), so a low-motion HF + a GRADED
    // per-metric confidence (below) turn the blanket flag into an earned, continuous score.
    let sdnnIndex = null,
      sdnnRobust = null,
      sdnnRobustNEpochs = 0,
      sdnnRobustBasis = null,
      sd2Robust = null,
      lfRobust = null,
      hfRobust = null,
      vlfRobust = null,
      tpRobust = null,
      lfhfRobust = null,
      hfRobustLowMotion = null,
      hrvConfidence = null;
    if (epochs.length) {
      const segAll = epochs.map((e) => e.sdnn).filter((v) => v != null && isFinite(v));
      if (segAll.length) {
        sdnnIndex = r1(mean(segAll));
        /* THE QUALITY GATE MUST NOT ADMIT AN EPOCH IT NEVER MEASURED (DEEP-AUDIT-IV §1 — bug class 3a).
           This read `e.motionIndex == null || e.motionIndex <= 0.5`, and `motionIndex` is null for
           exactly one reason: the inertial stream was NOT RECORDING during that epoch (:2536-2539
           averages only beats the ACC actually covered). So a night whose ACC ends early fed
           UNOBSERVED epochs into every robust HRV metric as if they had been verified still — while
           genuinely-moving VERIFIED epochs were correctly excluded. Measured on a 40-min synthetic
           whose ACC covers the first 25 min:
               shipped gate → 6 epochs → sdnnRobust 39.0 ms
               honest  gate → 3 epochs → sdnnRobust 15.8 ms   (2.5x)
           and the same run split `hfRobust` 932 vs `hfRobustLowMotion` 115 — the fixed sibling 25
           lines below (:2902 `motKnown`) and this unfixed one disagreeing 8x on identical input.

           WHY FOUR PRIOR PASSES MISSED IT, including the §3a fix that shipped in this very file:
           MULTI-SENSOR-DERIVATIONS-FOLLOWUPS §1 measured on the committed twins, NEITHER OF WHICH
           CARRIES ACC — and with zero coverage the buggy and honest gates return the IDENTICAL number
           (every epoch null → `<3` → the ungated fallback). The defect exists only under PARTIAL
           coverage, which no committed fixture could express.

           The LED half's `== null` exemption stays: it is deliberate and documented (a single-channel
           session has no agreement to report). Only the motion half was never meant to be there. */
        const gatedEp = epochs.filter((e) => e.sdnn != null && isFinite(e.sdnn) && e.motionIndex != null && e.motionIndex <= 0.5 && (e.ledAgreementPct == null || e.ledAgreementPct >= 67));
        const usable = gatedEp.length >= 3 ? gatedEp : epochs.filter((e) => e.sdnn != null && isFinite(e.sdnn));
        /* NAME THE FALLBACK, or the fix trades a wrong number for an unattributable one. With the
           null epochs excluded a partial-ACC night lands under the `<3` threshold more often and
           silently falls back to the UNGATED median — a different quantity wearing the same field
           name. Publish which one produced it, exactly as `apnea.overlapCoverage.basis`
           ('recorded'/'envelope') already does for the Integrator's overlapHours. */
        sdnnRobustBasis = gatedEp.length >= 3 ? 'gated' : 'ungated-fallback';
        const pool = usable.map((e) => e.sdnn);
        sdnnRobust = r1(median(pool));
        sdnnRobustNEpochs = pool.length;
        // SD2 from the robust dispersion + whole-record clean SD1 (beat-to-beat, already un-inflated)
        const sd1 = poin ? poin.sd1 : null;
        if (sd1 != null && sdnnRobust != null) sd2Robust = r1(Math.sqrt(Math.max(0, 2 * sdnnRobust * sdnnRobust - sd1 * sd1)));
        // robust frequency = gated-median of per-epoch bands (per-epoch spectrum drops the SDANN/VLF drift)
        const lhA = usable.map((e) => e.lfhf).filter((v) => v != null && isFinite(v));
        if (lhA.length >= 3) lfhfRobust = r2(median(lhA));
        ({ vlf: vlfRobust, lf: lfRobust, hf: hfRobust, tp: tpRobust } = ppgRobustBands(usable));
      }
      // (a) MOTION-GATED HF — HF excess is motion-driven, so a low-motion-only median approaches the
      // clean floor (~+12% vs ECG) rather than the mixed +17%. Stricter gate than the shared 0.5.
      const MOT_STRICT = 0.15;
      /* §3a — THE DENOMINATOR. `motionIndex == null` used to be admitted here as low motion, so a
         session with no accelerometer scored `lowMotionFrac: 1` ("perfectly still all night") off a
         sensor that never recorded, and `hfRobustLowMotion` — a metric whose NAME is its gate —
         was the median over every epoch, unfiltered. Measured on both committed twins, neither of
         which carries ACC: lowMotionFrac 1, postureStableFrac 1, hf confidence 0.97 / 0.56 with the
         motion term contributing a phantom 1.0. Unmeasured epochs now leave the pool AND the count.  */
      const motKnown = epochs.filter((e) => e.motionIndex != null);
      const lowMot = motKnown.filter((e) => e.motionIndex <= MOT_STRICT);
      hfRobustLowMotion = ppgEpochBandMedian(lowMot, 'hf');
      // (b) GRADED per-metric confidence (0..1) from measured drivers — replaces the binary flag.
      // Each metric family is scored by the cause that predicts ITS error (validated on paired night):
      // motion→hf, posture/baseline drift→vlf/sdnn, coverage+correction→beat-to-beat.
      /* §∅ — `Math.min(1, null / 100)` answers 0, so an unmeasured analyzable share entered every
         product below as the WORST possible coverage. The block's own note already states the rule: a
         confidence whose driver was never measured is `null`. */
      const qCov = analyzablePct == null ? null : Math.max(0, Math.min(1, analyzablePct / 100));
      /* §∅ — `null` coerces to 0 in arithmetic, so `1 - null / 25` answers 1.0: an unmeasured
         correction rate would publish the PERFECT driver, and `c()` would round the product into a
         confident grade. A driver that was never measured makes its metrics unknown — the rule this
         block's own comment states for motion and posture. */
      const qCorr = correctionRate == null ? null : Math.max(0, 1 - correctionRate / 25);
      // §3a: the rate among epochs that HAVE motion evidence — null when none do.
      const qLowMotion = motKnown.length ? lowMot.length / motKnown.length : null;
      /* Posture stability over ADJACENT PAIRS THAT ARE BOTH KNOWN. Counting `'unknown'` as a position
         was wrong in both directions at once: a session with no posture data at all had zero
         transitions and scored a perfect 1.0 ("never shifted"), while a session that merely LOST the
         sensor mid-night scored two spurious shifts on the way out of and back into `'unknown'`. */
      let posShift = 0,
        posPairs = 0;
      for (let i = 1; i < epochs.length; i++) {
        if (epochs[i].position === 'unknown' || epochs[i - 1].position === 'unknown') continue;
        posPairs++;
        if (epochs[i].position !== epochs[i - 1].position) posShift++;
      }
      const qPosture = posPairs ? 1 - posShift / posPairs : null;
      const durFactor = Math.max(0, Math.min(1, rec.durSec / 60 / 60)); // VLF needs a long record
      const c = (v) => r2(Math.max(0, Math.min(1, v)));
      /* A CONFIDENCE WHOSE DRIVER WAS NEVER MEASURED IS `null`, NOT A NUMBER (§3a, top severity).
         These are documented as "graded per-metric confidence from MEASURED drivers"; letting an
         absent driver multiply in as 1.0 published exactly the manufactured grade that phrase denies —
         0.97 HF confidence, "motion-graded", on a recording with no accelerometer. `null` = unknown,
         the same currency the rest of this module uses, and `evidence` below says which driver is
         missing so the null is diagnosable rather than merely blank. Note this is deliberately NOT a
         re-calibration: no weight was retuned and no constant invented — a term that cannot be
         evaluated makes its metric unknown. */
      const evidence = {
        motion: motKnown.length === 0 ? 'none' : motKnown.length < epochs.length ? 'partial' : 'full',
        posture: posPairs === 0 ? 'none' : posPairs < epochs.length - 1 ? 'partial' : 'full',
        motionEpochs: motKnown.length,
        posturePairs: posPairs,
        epochs: epochs.length
      };
      hrvConfidence = {
        beatToBeat: qCov == null || qCorr == null ? null : c(qCov * qCorr), // rmssd, sd1, pnn50 — already ECG-accurate; no inertial driver
        // + sd2 (robust); posture-drift aware
        sdnn: qPosture == null || qCov == null || qCorr == null ? null : c(qCov * qCorr * (0.6 + 0.4 * qPosture)),
        lf: qCov == null || qCorr == null ? null : c(qCov * qCorr),
        hf: qLowMotion == null || qCov == null ? null : c(qLowMotion * qCov), // motion-graded (the earned part)
        // capped: single-site optical VLF inherently baseline-limited
        vlf: qPosture == null ? null : c(Math.min(0.7, qPosture * durFactor)),
        evidence,
        drivers: {
          analyzableFrac: qCov == null ? null : r2(qCov),
          correctionOK: qCorr == null ? null : r2(qCorr),
          lowMotionFrac: qLowMotion == null ? null : r2(qLowMotion),
          postureStableFrac: qPosture == null ? null : r2(qPosture),
          motionCoveredFrac: motion.hasData && motion.motionCoveredFrac != null ? motion.motionCoveredFrac : null
        },
        note: '0..1 per-metric confidence from measured drivers (motion\u2192hf, posture/baseline\u2192vlf/sdnn, coverage+correction\u2192beat-to-beat). vlf capped 0.7 — single-site optical VLF stays baseline-wander-limited even when clean; not a defect to "fix". A metric is null when its driver was NOT MEASURED (see `evidence`): a session with no accelerometer has no motion-graded hf, and publishing one would be a grade resting on nothing.'
      };
    }

    // §5: whole-record 3-LED agreement + the per-5-min ribbon series (all clusters incl dropped 1/3)
    let ledAgreementPct = null,
      ledAgree3of3Pct = null,
      ledSeries = null;
    if (!cons.singleChannel) {
      const kept = cons.agree.filter((a) => a != null);
      ledAgreementPct = kept.length ? Math.round(100 * mean(kept)) : null;
      /* ∅ A SHARE OVER A POPULATION THE RECORD CANNOT HAVE IS ABSENT, NEVER 0 %. `kept33` counts
         the kept beats that THREE channels placed, so a two-voter record raises none of them and the
         share read a flat 0 %, which the cards printed as `0% all-3 LEDs`. Fewer than three voters
         carry no all-3 population, so the share is null and the card labels the agreement by the
         voter count instead. */
      ledAgree3of3Pct = cons.nVoters >= 3 && cons.kept33 + cons.kept22 > 0 ? Math.round((100 * cons.kept33) / (cons.kept33 + cons.kept22)) : null;
      const epLen = 300,
        bins = {},
        relOf = (s) => rec.relSec[Math.max(0, Math.min(rec.n - 1, Math.round(s)))];
      cons.clusters.forEach((c) => {
        const e = Math.floor(relOf(c.s) / epLen);
        if (!bins[e]) bins[e] = { c1: 0, c2: 0, c3: 0 };
        if (c.nAgree >= 3) bins[e].c3++;
        else if (c.nAgree === 2) bins[e].c2++;
        else bins[e].c1++;
      });
      ledSeries = Object.keys(bins)
        .map((e) => {
          const b = bins[e],
            tot = b.c1 + b.c2 + b.c3 || 1;
          return { tMin: +e * 5, f3: r2(b.c3 / tot), f2: r2(b.c2 / tot), f1: r2(b.c1 / tot), n: tot };
        })
        .sort((a, b) => a.tMin - b.tMin);
    }
    /* §3: coverage/SQI gate — a sparse / heavily-corrected record must not publish an
       unqualified whole-record short-term HRV (it would feed the Integrator consensus axis a
       jitter-inflated number). Keep the values but STAMP low-confidence + reason (option b),
       applied consistently to hrv.time/poincare/frequency in the exports. Inert on good data.

       MULTINIGHT-CORPUS-FINDINGS §2 — the coverage test alone CANNOT see the failure it most
       needs to. Six of 37 corpus nights published whole-record rMSSD of 91–188 ms against a chest
       ECG reading 26–42 ms on the same night, all six with `lowConfidence: false`, because every
       coverage field was healthy: analyzable 96–100 %, correction 2.5–13 %, LED agreement 96–100,
       motion-rejected ≤ 1.7. The contamination is not missing data, it is a SHAPE — an alternating
       short/long interval sequence (epoch lf/hf collapses to 0.1–0.6 against 0.4–5.4 on a clean
       night: energy piled at the RR-series Nyquist), most likely intermittent dicrotic-notch
       locking in the foot detector. No threshold on coverage reaches it without also rejecting
       good nights.

       The shape test is free and needs no new statistic: over a whole night, successive-difference
       dispersion cannot exceed overall dispersion, so `rmssd > sdnnRobust` is not a physiological
       state — it is a detector artifact. It holds on all six and on none of the other 31, and the
       two next-most-divergent nights (2026-07-01 61.7 vs 64.1, 07-02 52.0 vs 57.9) sit just under
       the line, so the ordering is real rather than a coincidence of six.

       `sdnnRobust` is the right comparand rather than `sdnn`: whole-record `sdnn` runs high on
       optical through SDANN/baseline-wander inflation (see sdnnNote below), which would mask the
       violation. Both are already computed above; nothing new is measured. Guarded on presence —
       a record too short for the robust median (`sdnnRobust` null) simply does not get the test,
       because an absent comparand is not evidence of good shape. */
    const hrvShapeViolation = hrvShapeViolates(td.rmssd, sdnnRobust);
    /* A SHORT RECORD GETS THIS TEST TOO (#18394). `buildEpochs` keeps a partial last epoch with 5
       or more intervals, so a fragment of a few minutes still has a `sdnnRobust`. The owner's fragment was
       flagged here; the defect was that no surface read the flag. A record with fewer intervals
       has no comparand and no test. Measured on synthetic finger twins: a flat 175 s noise trace
       still gives the detector about 190 peaks, so that case did not occur. */
    /* NO PULSE CONTACT REFUSES (#18394, decisions #18401/#18403). A finger record whose whole-record
       perfusion index sits under the "poor contact" band of `perfusionBand` (ppgdex-profile.js) has
       no pulse under the sensor: the beats the detector found there are noise, so the whole-record
       HRV and rate are a DISCONTINUITY of signal, not reduced coverage — `null` + a named reason.
       ONE limit for the chip and the verdict, so they cannot disagree. FINGER SITE ONLY: on the rig
       every finger-off O2Ring fragment read under the band and every worn finger record far above
       it, while worn wrist records read under it with real beats — the two indices have different
       scales, so the wrist keeps its annotation. An unmeasured index (`null`) is no evidence of
       absent contact and refuses nothing. */
    const PPG_NO_CONTACT_PI = 0.4;
    const _recPI = perfOver(_piLost);
    const hrvRefusal = rec.site === 'finger' && _recPI != null && _recPI < PPG_NO_CONTACT_PI ? 'no-pulse-contact' : null;
    /* §∅ — BOTH ABSENCES HAVE THEIR OWN ARM. `null < 60` and `null > 20` coerce to `0 < 60` and
       `0 > 20`: the first answered `true` by accident over a record that scored nothing, the second
       CLEARED a record whose interval series was never built. Neither verdict rested on a measurement,
       and the sentence below printed "analyzable 0 %" for a share that was never computed. The arms
       state the intent; they are behaviour-identical to the coercions they replace. The shape
       violation keeps the first arm, so a real finding still wins over an absence. */
    /* A4 — A REFUSAL GRADED AS CONFIDENCE (Tern batch 64 A4). Saturation is a pinned RUN, not a
       value, so every interval that touches one joins `spansOmit`, and `timeDomain` refuses the
       whole-record base when the omission empties it. Nothing above could see that: `analyzablePct`
       reads the epoch pool, and `correctionRate` divides by the INPUT interval count, so a clipped
       LED published `analyzable 100 %` and `correction 0 %` beside `hr: null`. Shrike measured P9
       clipping one LED and omitting all 299 intervals, with `lowConfidence: false` on the export.
       The arm reads `td`'s OWN refusal reason rather than a share I choose, so no threshold enters:
       either the base survived or it did not. The exclusion set itself does not move — whether
       saturation should be excluded from a NARROWER set of statistics than absence went to the
       owner and is DEFERRED (2026-09-18; the note at the `samplesUnmeasured` label below). */
    const nOmitKept = spansOmit.reduce((n, o) => n + (o ? 1 : 0), 0);
    const nPinKept = _spansPin.reduce((n, o) => n + (o ? 1 : 0), 0);
    const nGapKept = _spansGap.reduce((n, o) => n + (o ? 1 : 0), 0);
    /* NARROWED TO THE OMISSION, and a red assertion is why. `td.dispersionReason != null` also
       covered the absent twin above, so a record with NO interval series took this arm and lost its
       own sentence — the group `PpgDex answers an empty interval series with null` pins that the
       reason names the unmeasured correction rate. A4 is the case where a base EXISTED and the
       omission emptied it, so the arm reads that one reason by name. */
    const hrvOmitRefusal = td.dispersionReason === 'omit-leaves-under-2-intervals';
    /* ∅ THE SHARE THE OMISSION TOOK FROM THE WHOLE-RECORD BASE, and the population it came from.
       Row 2026-12-02-ppgdex-no-epoch-carries-its-excluded-share: the rail census published once per
       CHANNEL, so no figure carried what the exclusion took from ITS OWN base. The count travels
       with its population, because a share with no denominator is not a measurement — and here the
       denominator is the load-bearing half, measured on a true twin (one carrier, one seed, the rail
       the only difference; a 180 s ceiling run inside epoch 0 of a 600 s record):

         epoch 0, rail   omittedIntervals 1 of  60  (1.7 %)   sdnn 165.5
         epoch 0, clean  omittedIntervals 2 of 160  (1.3 %)   sdnn 163.7
         epoch 1, both   omittedIntervals 2 of 176  (1.1 %)   sdnn 188.7   ← untouched control

       PF-1 moved the rail row: it drops the beats the rail's edge ringing displaced, so the rail
       epoch keeps 60 intervals with 1 flagged, where it kept 58 with 2 before.
       A saturated span REMOVES BEATS, so there are no intervals inside it to flag: the flagged
       share barely moves while the population falls 62 %. That is why NO GATE ARM READS THIS SHARE.
       A floor on `omittedPct` — at `correctionRate`'s 20 %, or anywhere else — would have been an
       arm that cannot fire on the one case it was written for, which is worse than no arm, and the
       threshold would have looked principled while measuring the wrong population. The disclosure
       is `omittedOf` beside every share, and a consumer compares it against a clean window. The
       population is the kept series, so an empty one is `null`, never 0 % — nothing reports an
       absence it could not measure. */
    const hrvOmittedOf = spansOmit.length || null;
    const hrvOmittedIntervals = hrvOmittedOf == null ? null : nOmitKept;
    const hrvOmittedPct = hrvOmittedOf == null ? null : r1((100 * nOmitKept) / hrvOmittedOf);
    const hrvLowConfidence = !!hrvRefusal || hrvOmitRefusal || analyzablePct == null || analyzablePct < 60 || correctionRate == null || correctionRate > 20 || hrvShapeViolation;
    /* #18394 — the refusal outranks the chain below, as the shape arm does there. It sits in its
       own declaration so the chain stays the one block its suite drives from source. */
    const hrvVerdictReason = hrvRefusal
      ? 'no pulse contact — the finger perfusion index sits under the poor-contact band (' +
        PPG_NO_CONTACT_PI +
        ' %). The pulse signal is too weak to trust. The sensor can be off the finger, or the finger can be cold. → whole-record HRV and rate refused (null)'
      : null;
    const hrvLowConfidenceReason = hrvShapeViolation
      ? 'interval-shape violation — rMSSD ' +
        r1(td.rmssd) +
        ' ms exceeds sdnnRobust ' +
        r1(sdnnRobust) +
        ' ms. Two causes give this order: detector errors that alternate short and long intervals, or fast breathing at a slow heart rate. This test cannot tell which one → the whole-record short-term HRV is not certain; use per-5-min epochs[] and prefer a chest-ECG leg'
      : analyzablePct == null
        ? cleanBeatPct == null
          ? (noBeatCause || 'no beats were detected') +
            ' — analyzable and clean-beat shares are unmeasured, not 0 %, so the whole-record short-term HRV has no population to rest on; use per-5-min epochs[] where any exist'
          : /* API sweep F020 — beats exist; the envelope share is what is missing. */
            analyzablePctReason + ', so the whole-record short-term HRV has no population to rest on; use per-5-min epochs[] where any exist'
        : /* PG-4 · C7 · NAME THE EMPTY POPULATION BEFORE THE REPAIR ARM. `correctionRate` divides the
             rejected intervals by the intervals the detector handed it, and a record with no pulse
             still hands it some: the detector places feet on noise, every one is rejected, and the
             rate reads 100 %. The arm below then told the reader "heavy correction", which invites
             distrust of the REPAIR rather than of the CAPTURE — and on the measured 300 s blanked
             record it sat beside a `coveragePct 100` that said the opposite. When correction leaves
             NO interval standing, the fact is that nothing usable arrived, and the rate describes a
             population of noise. This arm states that and keeps the rate beside it, so the number a
             reader already saw is explained rather than hidden. */
          nn.length === 0 && rr.length > 0
          ? 'no usable interval — all ' +
            rr.length +
            ' interval(s) the detector placed were rejected, so the whole-record short-term HRV rests on an EMPTY population; the ' +
            (correctionRate == null ? 'correction rate' : correctionRate + '% correction rate') +
            ' describes intervals placed on noise, not the repair of real beats; check the capture (coverage ' +
            (coveragePct == null ? 'unmeasured' : coveragePct + '%') +
            ') before the detector'
          : analyzablePct < 60
            ? 'low coverage — analyzable ' +
              analyzablePct +
              '%' +
              (correctionRate == null ? '' : ' / correction ' + correctionRate + '%') +
              ' → whole-record short-term HRV down-weighted; use per-5-min epochs[] + ledAgreementPct'
            : hrvOmitRefusal
              ? 'omitted intervals — ' +
                nOmitKept +
                ' of ' +
                spansOmit.length +
                ' kept intervals sit inside a pinned or blanked span (' +
                nPinKept +
                ' pinned, ' +
                nGapKept +
                ' gap), so the whole-record meanRR, hr, sdnn, rmssd and pnn50 refuse; analyzable ' +
                analyzablePct +
                '% describes the epoch pool rather than this base; use per-5-min epochs[], sdnnRobust and ledAgreementPct'
              : correctionRate == null
                ? 'no interval series — the correction rate is unmeasured, so nothing clears the whole-record short-term HRV on that axis; use per-5-min epochs[] and prefer a chest-ECG leg'
                : hrvLowConfidence
                  ? 'heavy correction — ' + correctionRate + '% of intervals repaired → whole-record short-term HRV down-weighted; use per-5-min epochs[] + ledAgreementPct'
                  : null;

    // tier (mirror ECGDex)
    const durMin = rec.durSec / 60;
    let tier = 'short',
      tierMsg = '';
    if (durMin < 1) {
      tier = 'ultra-short';
    } else if (durMin < 5) {
      tier = 'ultra-short';
    } else if (durMin < 90) {
      tier = 'short';
    } else tier = 'overnight';
    const longRec = durMin >= 90;
    tierMsg = {
      'ultra-short': 'Ultra-short — rMSSD/pNN50/SD1/HF valid; SDNN/LF/VLF withheld',
      short: '5-min standard window — full short-term suite valid',
      overnight: 'Overnight — CVHR & per-epoch medians unlocked'
    }[tier];

    // morphology (ppgdex-morph.js)
    /* §∅ — AN ABSENT MORPHOLOGY BLOCK MUST NAME ITS CAUSE. `morph` read `null` on two unrelated
       grounds and no consumer could separate them: `ppgdex-morph.js` is not co-loaded in this realm
       (only `PpgDex.html` and its `docs/` copy inline it, so an orchestrator realm carries no
       builder), or `PPGMorph.analyze` threw and this catch bound the error and dropped it. The
       builder always returns an object, so those two ARE the whole population — there is no third
       "it returned nothing" state, and a guard for one would be an unreachable branch. The reason
       travels beside the value, the way `cleanBeatPctReason` and `analyzablePctReason` do above, and
       `ppgdex-app.js` carries it into the export. */
    let morph = null,
      morphReason = /** @type {string | null} */ ('ppgdex-morph.js is not co-loaded in this realm — no morphology builder ran');
    if (global.PPGMorph) {
      try {
        morph = global.PPGMorph.analyze(bp, raw, det, rec.fs, sqi, _ambRef, rec.relSec, _piSkip);
        morphReason = null;
      } catch (_e) {
        morph = null;
        morphReason = 'the morphology builder threw: ' + ((_e && (_e.message || _e.name)) || 'no message');
      }
    }

    /* Per-channel detector agreement (three-cornered hat). Null unless the record has three distinct
       channels — see `detectorAgreementTriplet`, and read its `scope` before drawing a conclusion:
       this is per-channel NOISE, not per-channel correctness. */
    // PPI validation lane
    /* TWO firmware sources, and the O2Ring one needs no companion file. A Verity night brings its own
       `_PPI.txt` (when box-captured); an O2Ring finger night brings nothing — but its `156` beat rows
       ARE a firmware interval series, carried in-band in the PPG file itself. Preferring the explicit
       `_PPI.txt` keeps existing behaviour byte-identical wherever one exists; the markers fill the case
       that previously rendered "no device PPI loaded" on every single O2Ring recording.
       Shaped as parseDevicePPI's output so ONE comparison path serves both — a second path would be a
       second place for the two sides to be corrected differently, which is the defect above. */
    let ppiSource = 'device-ppi',
      ppiSeries = rec.devicePPI;
    // API sweep F013 — a refused file keeps its reason, even when the marker series replaces it.
    const _ppiRefused = ppiSeries && !Array.isArray(ppiSeries) && ppiSeries.reason ? ppiSeries.reason : null;
    if ((!ppiSeries || !ppiSeries.length) && rec.beatMarkerSec && rec.beatMarkerSec.length > 3) {
      const mk = [];
      for (let i = 1; i < rec.beatMarkerSec.length; i++) {
        // blocker:0 — the ring publishes no quality flag per marker, and inventing one would be a
        // fabricated field. The range gate inside validatePPI is the only filter these get.
        mk.push({ ppi: (rec.beatMarkerSec[i] - rec.beatMarkerSec[i - 1]) * 1000, blocker: 0 });
      }
      ppiSeries = mk;
      ppiSource = 'o2ring-marker';
    }
    const validation = validatePPI(nn, ppiSeries, { source: ppiSource, selfCorrected: corr.nCorr });
    if (validation && _ppiRefused) validation.devicePpiReason = _ppiRefused;
    /* The stability leg needs BOTH detectors' beat TIMES on ONE axis, which is true only for the
       marker source: those rows sit in the same file, on the same `relSec`, as the feet we detected.
       A `_PPI.txt` carries intervals plus the host's ARRIVAL stamps, so differencing against it would
       measure BLE transport jitter on top of detector jitter and report the sum as detector noise —
       a worse answer than none. Null there, and the card says why rather than showing a number that
       does not mean what it appears to. */
    if (validation && validation.usable) {
      if (ppiSource === 'o2ring-marker' && rec.beatMarkerSec) {
        const diag = { reason: null };
        validation.stability = detectorStability(footSec, Array.from(rec.beatMarkerSec), undefined, diag);
        validation.stabilityReason = diag.reason;
        validation.stabilityCounts = diag.reason ? { nSelf: diag.nSelf, nDevice: diag.nDevice, matched: diag.matched, minPairs: diag.minPairs } : null;
      } else {
        validation.stability = null;
        validation.stabilityReason = 'no-shared-time-axis';
        validation.stabilityCounts = null;
      }
    }
    /* ── THE DEVICE-BEAT REFEREE, published whenever BOTH trains exist ───────────────────────────────
       Deliberately NOT gated on `ppiSource === 'o2ring-marker'` the way the stability leg above is, and
       the difference is the point: that gate asks "did the markers REPLACE our detector", and this asks
       "do the markers CHECK it". A recording that also ships a `_PPI.txt` takes the explicit source for
       its PPI comparison and still carries markers in-band, so it is exactly the case where both
       questions have different answers — and under the old gate the check was skipped on every one of
       them. The axis condition the comment above states still holds and is the real precondition:
       markers and feet are rows of the SAME file on the SAME `relSec`.

       ⚠️ PER SEGMENT, NOT PER NIGHT, when the axis is seamed. #3232 made the ring's host axis
       piecewise because a reconnect replay is a seam, not drift; on 2026-09-21 one seam spanned 7.37 h.
       `relSec` is the device-crystal grid here, which the seam does not move — but a night whose
       markers and feet were rebuilt across a resync would pair across it, so the fan (`byWindow`,
       `latencySpreadMs`) is published rather than averaged away and a seamed night shows as spread
       instead of as a plausible median. */
    const deviceBeats = rec.beatMarkerSec && rec.beatMarkerSec.length && footSec && footSec.length ? validateBeats(footSec, Array.from(rec.beatMarkerSec), { fs: O2_ADC_HZ }) : null;

    // markers
    const markers = (rec.markers || []).map((mk) => ({ relSec: mk.relSec, type: mk.type }));

    // events (Stage scaffold — autonomic_surge / perfusion_drop / motion_artifact)
    const events = buildEvents({ epochs, nn, tt: corr.tt, t0Ms: rec.t0Ms, motion, det, sqi, peakSec, morph });

    P(92, 'Finalising…');
    /* PPGDEX-HR-WINDOW (residue 2026-11-22-ppgdex-publishes-an-epoch-median-hr-in-a-wholerecord-block):
       ONE predicate feeds the value AND its window name, so the two can never disagree. `dispHr` is the
       DISPLAY rate — the 5-min epoch median on a record over 90 min, the whole-record rate below that.
       ECGDex spells the same pair as hrv.time.hr plus hrv.time.wholeRecordHR, and this node publishes
       `hrWindow` beside them because its own hrv.time block carries a `window: 'wholeRecord'` label that
       the rate does not obey. The vocabulary is the repo's: 'epochMedian5min' and 'wholeRecord'. */
    const hrIsEpochMedian = longRec && epochs.length > 0;
    /* ∅ AN EPOCH WITH NO RATE HAS NO VOTE (metric audit D6). A null sorts as 0 in `median`, so a record
       of 60 bpm with half of its epochs null read 30 bpm, and one with no epoch rate read 0 bpm. The
       median takes the epochs that `hrEpochs` counts. With none of them the rate is null. */
    const _rated = epochs.filter((e) => Number.isFinite(e.hr));
    const dispHr = hrIsEpochMedian ? median(_rated.map((e) => e.hr)) || null : td.hr;
    const dispHrWindow = hrIsEpochMedian ? 'epochMedian5min' : 'wholeRecord';
    /* S3 · THE POPULATION BEHIND THE DISPLAY RATE. Every epoch already discloses `acceptedBeats` and
       `hrBasis` (F4), and the record dropped both, so a whole-record `dispHr` over an accepted
       population of 0 read exactly like a rate over every beat of the night. The two arms hold two
       populations: the epoch-median arm rests on the epochs that carried a rate, and the count is
       the accepted beats those epochs summed. `null` where nothing scored, never 0 (§∅). */
    const _hrEpochs = hrIsEpochMedian ? _rated : null;
    const dispHrEpochs = _hrEpochs ? _hrEpochs.length : null;
    const dispHrAcceptedBeats = _hrEpochs
      ? _hrEpochs.some((e) => e.acceptedBeats != null)
        ? _hrEpochs.reduce((n, e) => (e.acceptedBeats == null ? n : n + e.acceptedBeats), 0)
        : null
      : td.nAcceptedIntervals != null
        ? td.nAcceptedIntervals
        : null;
    const dispHrBasis = dispHr == null ? null : hrIsEpochMedian ? 'median-of-epoch-rates' : td.hrBasis;
    const _siteFields = ppgSiteFields(rec);
    /* The second timing runs last and for a finger record only. Everything of today is final here, and
       the call changes none of it. `footHiHz` marks a source whose feet need their own band. */
    const _timingCompare =
      rec.site === 'finger' && !(rec.footHiHz > 0)
        ? (function () {
            const blocked = new Uint8Array(rec.n);
            const maxStep = TIME_GAP_STEPS / rec.fs;
            for (let i = 1; i < rec.n; i++) if (rec.relSec[i] - rec.relSec[i - 1] > maxStep) blocked[i - 1] = blocked[i] = 1;
            // One held sample alone is the beat marker of a ring file, and it is no hole. Two or more are.
            if (rec.gap) for (let i = 1; i < rec.n; i++) if (rec.gap[i] && rec.gap[i - 1]) blocked[i - 1] = blocked[i] = 1;
            if (rec.stepAbsent) for (let i = 0; i < rec.n; i++) if (rec.stepAbsent[i]) blocked[i] = 1;
            for (const [a, b] of [...flatSpans, ..._pulseLess, ...pinRanges]) blocked.fill(1, Math.max(0, a), b + 1);
            const on = _found.map((_, k) => !(_removed && _removed.has(k)));
            const spineKept = footSpineOK ? footSec : peakSec;
            let j = 0;
            return timingCompare({
              w: bp,
              peaks: _found,
              on,
              fs: rec.fs,
              blocked,
              relSec: rec.relSec,
              spine: ppiSpine,
              spineSec: on.map((v) => (v ? spineKept[j++] : null)),
              refusal: hrvRefusal || noBeatCause,
              clockSeam: _clockSeam
            });
          })()
        : null;

    return {
      // Present for a finger record only, so the result of each other record keeps its shape.
      ...(_timingCompare ? { timingCompare: _timingCompare } : {}),
      source: rec.source || 'file',
      fname: rec.fname || '',
      /* NODE-EXPORT-DURATION-SEMANTICS §3 — carried through analyze because it is a property of the
         RECORDING, not of the analysis (the same reasoning ECGDex applies to `offsetMin`). Read from
         parsePPG; null propagates as null and is never back-filled from durSec. */
      endEpochMs: rec.endEpochMs != null ? rec.endEpochMs : null,
      fs: rec.fs,
      /* THE RATE BEFORE THE HOST DIVISION, AND WHAT HAPPENED TO IT (residue row
         `2026-10-29-the-timing-block-publishes-every-fact-about-the-rate-except-the-rate`). This
         literal is a reshape and drops whatever it does not name — the `hostAxis` and
         `offsetSegments` comments below record what that already cost. `fsRaw` is the rate parsePPG
         read before dividing by the host rate, `fsRateApplied` says whether the division reached
         `fs`, and `fsRateReason` names the gate that stopped it. A frame-routed recording never ran
         the correction, so all three stay null rather than echoing `fs` as if it had. */
      fsRaw: rec.fsRaw != null ? rec.fsRaw : null,
      fsRateApplied: rec.fsRateApplied == null ? null : rec.fsRateApplied,
      fsRateReason: rec.fsRateReason || null,
      n: rec.n,
      t0Ms: rec.t0Ms,
      offsetMin: rec.offsetMin,
      durSec: rec.durSec,
      // The SEGMENTS inside that span (INTEGRATOR-GAP-AWARE-OVERLAP part 2) — a property of the
      // recording, not of the analysis, so analyze carries it rather than re-deriving it downstream.
      /* Facts about the file come from the whole record; the computed span states itself in `settle`. */
      settle: rec.settle || null,
      epochGrid: rec.epochGrid || null,
      coverage: ppgCoverage(rec.settleWhole || rec),
      durMin: r1(durMin),
      tier,
      tierMsg,
      longRec,
      relSec: rec.relSec,
      /* §∅ — A RANK NOBODY SCORED IS NULL, NEVER ch0. `pickChannel` keeps `idx = 0` so the detector
         still has a waveform; a record whose every channel scored null never picked a reference, and
         the banner's "ch0 (best SNR)" was a rank with no measurement behind it. */
      channel: sel.scored ? sel.idx : null,
      /* A2 — THE EXPORT NAMES THE CHANNEL THE FEET CAME FROM. `channel` is the SCORER's pick, and
         `harmonicOutlierRefIdx` may move the reference off it, so the two answer different questions.
         A consumer that reads an interval needs the second one. */
      footChannel: keepIdx[refIdxUsed] != null ? keepIdx[refIdxUsed] : null,
      footChannelReason: sel.scored ? null : 'no channel carried a scoreable window, so the feet rode the layout’s first channel',
      channelScores: sel.scores,
      channelReason: sel.scored ? _voted.reason : 'no channel carried a scoreable window — the analysis ran on the layout’s first channel, which is a position, not a measured best',
      disp: bp,
      peakSamp: det.peaks,
      footSamp: det.feet,
      beatTimes: peakSec,
      footSec,
      sqi,
      nPulses: det.peaks.length,
      nBeats: det.peaks.length,
      /* S2 · the cause rides beside the count, so a consumer that reads `nBeats 0` can tell the
         three states apart without the reason ladders above. It rides only where the count is 0. */
      ...(noBeatCause ? { nBeatsReason: noBeatCause } : {}),
      /* #18394 — a finger record with no pulse contact refuses its whole-record HRV and rate: every
         field below that rests on the noise beats is `null`, and `hrvRefusal` names why (§∅). The
         per-epoch series keeps its own verdicts. */
      hrvRefusal,
      hr: hrvRefusal ? null : td.hr,
      dispHr: hrvRefusal ? null : dispHr,
      dispHrWindow,
      dispHrBasis,
      dispHrAcceptedBeats,
      dispHrEpochs,
      dispRm: hrvRefusal ? null : td.rmssd,
      dispSd: hrvRefusal ? null : td.sdnn,
      dispPn: hrvRefusal ? null : td.pnn50,
      meanRR: hrvRefusal ? null : td.meanRR,
      sdnn: hrvRefusal ? null : td.sdnn,
      rmssd: hrvRefusal ? null : td.rmssd,
      pnn50: hrvRefusal ? null : td.pnn50,
      lnRMSSD: hrvRefusal ? null : td.lnRMSSD,
      triIdx: hrvRefusal ? null : td.triIdx,
      sdnnIndex,
      sdnnRobust: hrvRefusal ? null : sdnnRobust,
      sdnnRobustNEpochs,
      // DA-IV §1 — which pool produced sdnnRobust: the quality gate, or the ungated fallback.
      sdnnRobustBasis,
      cvhrIndex: _cvhr.index, // §Phase 4 — CVHR events/hour from the finger PPI NN series (autonomic apnea correlate)
      cvhrEvents: _cvhr.events.length,
      /* The kept intervals that span a gap, as `[first, n]` runs over the `nn` index space. The surge
         search does not run on it: `PPGDSP.surgeHoles(tt)` gives that mask.
         `PPGDSP.maskFromRuns(runs, nn.length)` is the decoder. Published on the refusal paths too: the
         mask describes the series, and `cvhrReason` names a refusal on its own. */
      spansGapRuns: _spansGapRuns,
      /* For the page only, not the export: the kept-frame mark of a gap that a DROPPED interval spanned
         (see `_gapBefore`), and the epoch length, so the charts break their lines at a hole. */
      gapBeforeRuns: _gapBeforeRuns,
      epochSec: _PPG_EPOCH_SEC,
      /* The O2Ring's two-channel raw file, not its 125 Hz pleth. The app set this flag on the
         session AFTER `analyze`, and `ppgBuildSummaryExport` reads it for the device string. It
         belongs to the session, so `analyze` declares it once and both roads read one value. A
         road that set it for itself could name the wrong instrument. */
      ringRaw: !!rec.rawAxis,
      // The index's BASIS travels with it (F3 port) — present only when one was computed, so a
      // refusal path stays byte-stable and no committed fixture moves for an inert key.
      ...(_cvhr.denomSec != null && _cvhr.denomSec > 0 ? { cvhrDenomSec: _cvhr.denomSec } : {}),
      // F10 — present ONLY when the span refusal fired, so a refused null is told apart from a
      // too-short one; absent otherwise (no committed fixture moves for an inert key).
      ...(_cvhr.reason ? { cvhrReason: _cvhr.reason } : {}),
      sd2Robust: hrvRefusal ? null : sd2Robust,
      lfRobust,
      hfRobust,
      vlfRobust,
      tpRobust,
      lfhfRobust,
      hfRobustLowMotion,
      hrvConfidence,
      nn,
      tt: corr.tt,
      // ⚠️ INPUT-aligned, NOT nn/tt-aligned (see correctRR's return note): one entry per interval
      // handed in, so `ppiFlags.length === nn.length + nDropped`. `ppiKeptIdx[j]` is nn[j]'s index
      // into it. (This line claimed alignment with nn from #2333 until the mask fix — it was wrong.)
      ppiFlags: corr.flags,
      ppiKeptIdx: corr.keptIdx,
      // nn-aligned: interval j is clean (unflagged, both endpoint SQI ≥ 0.5, no gap straddle)
      ppiClean: cleanMask,
      // Aligned with nn/tt the same way — the fused-hat per-beat weight (see the block above).
      ppiConf,
      ...(_pConfWhy ? { ppiConfReason: _pConfWhy } : {}), // F10 + seam — see the beatConfidence call
      ...(_pConfCue ? { ppiConfCue: _pConfCue } : {}), // the trust map exists and its quality cue could not calibrate
      // The cloud SD1/SD2 describe: an interval that spans lost time is null, and its pairs are not drawn.
      poincareNN: nn.map((v, i) => (spansOmit[i] ? null : v)),
      sd1: hrvRefusal ? null : poin ? poin.sd1 : null,
      sd2: hrvRefusal ? null : poin ? poin.sd2 : null,
      sd1sd2: hrvRefusal ? null : poin ? poin.sd1sd2 : null,
      ellArea: hrvRefusal ? null : poin ? poin.ellArea : null,
      freq,
      pav,
      /* The three registry ids, flat, as every other KPI of this object is. `null` travels as it is. */
      pavLfPct: pav.lfPct,
      pavHfPct: pav.hfPct,
      pavLfhf: pav.lfhf,
      dfa1,
      ...(_dfaAnno.segments != null ? { dfa1Segments: _dfaAnno.segments, dfa1CoveragePct: _dfaAnno.coveragePct } : {}),
      ...(_dfaAnno.reason ? { dfa1Reason: _dfaAnno.reason } : {}),
      sampen: se,
      ...(_seAnno.segments != null ? { sampenSegments: _seAnno.segments, sampenCoveragePct: _seAnno.coveragePct } : {}),
      ...(_seAnno.reason ? { sampenReason: _seAnno.reason } : {}),
      epochs,
      meanSQI,
      meanSQIReason,
      /* The three scores above share ONE population, and it is no longer the detected beat count.
         A reader checks the arithmetic as `nBeatsScored + nBeatsMotionUncovered = nBeats`, and
         `nBeatsMotionExamined` is the denominator of `motionRejectedPct` below. The keys ride only
         when an inertial stream existed, so a finger-site record keeps its bytes. */
      ...(motion.hasData ? { nBeatsScored, nBeatsMotionUncovered } : {}),
      cleanBeatPct,
      cleanBeatPctReason,
      /* #18394 · finding 5 — `analyzablePct` multiplies the clean-beat share by the SAMPLE coverage and
         reads no perfusion, so a finger-off fragment of clean-looking noise beats read a high
         "% analyzable" beside "poor contact". Under the no-contact refusal no share of the record is
         analyzable: `null` with the refusal's reason, never a number over noise beats (§∅). */
      analyzablePct: hrvRefusal ? null : analyzablePct,
      analyzablePctReason: hrvRefusal ? 'no pulse contact — the finger perfusion index sits under the poor-contact band, so no beat of the record is analyzable' : analyzablePctReason,
      // §∅ raw span sets, per optical channel — projected into the export's `quality.pinnedCoverage`.
      pinnedSpanSets: rec.spans || null,
      /* THE PINNED-RUNS CROSS-CHECK VERDICT, carried through because this reshape drops whatever it
         does not name and the signal-quality ledger reads it (§3b of
         SIGNAL-QUALITY-TABLE-2026-11-14). `null` means no `_PPGRUNS.txt` companion reached the
         parse at all, which is validity UNKNOWN rather than a clean stream. */
      pinnedCrossCheck: rec.pinnedCrossCheck || null,
      /* THE MOTION COMPANION'S OWN SIDECAR, as two facts rather than one: whether a motion stream
         reached this node, and whether the `_ACCRUNS.txt` beside it parsed. A reader of one cannot
         derive the other, and the ledger row needs both to tell "no companion" from "no sidecar". */
      accSidecar: {
        loaded: !!(rec.acc && rec.acc.length),
        runsRead: !!(rec.acc && rec.acc._runsSidecar),
        runsReason: (rec.acc && rec.acc._runsSidecarReason) || null,
        runsMalformed: rec.acc && rec.acc._runsSidecar ? rec.acc._runsSidecar.malformed : null
      },
      /* The device-beat referee, carried HERE because this is the object the emitter reads as `r`.
         ⚠️ My first attempt put it beside `sentinelRejected` in the quality object below, which is
         exactly the mistake `pinnedCoverage`'s note in the emitter already records: that block never
         reaches the export, so the field was INERT and every golden stayed byte-identical — which
         reads as "export-inert" when it is "not wired at all". The goldens exposed it the same way,
         by NOT moving. Two authors, one wrong assumption, one note that was already there to be read. */
      deviceBeats,
      /* 🔴 PG-4 · `coveragePct` IS NO LONGER AN ALIAS OF `cleanBeatPct`. It was one measurement under
         two names, and the second name belongs to the bus contract's ENVELOPE share
         (`dex-contracts.js`: "null = UNMEASURABLE (no envelope), never a defaulted 100"), which a
         beat share cannot state: a span with no pulse places no beat, so it entered neither side of
         the division and a half-dead record published 96 %. The beat share keeps its own name above,
         and `coveragePct` now carries the time share from `envelopeAbsent`, with a reason of its
         own. A consumer that wants the beat share reads `cleanBeatPct`; the two are no longer equal,
         and a reader must not assume they are. ECGDex publishes the same pair under the same
         meanings from `buildNN`. */
      coveragePct,
      coveragePctReason,
      /* THE CENSUS BEHIND THE SHARE, so a reader can check the division rather than trust it: the
         samples no optical channel measured, the record's own sample count, and the number of
         channels the intersection ran over. */
      coverageAbsentSamples: _env == null ? null : _env.absent,
      coverageOfSamples: _env == null ? null : _env.of,
      coverageChannels: _env == null ? null : _env.channels,
      correctionRate,
      correctionRateReason,
      nCorrected: corr.nCorr,
      // PPI-spine cross-check (see the PPI SPINE note in analyze()). Export BOTH spines' correction rates,
      // not just the winner's: the loser's rate is the most discriminating number the node has, and a
      // consumer that throws it away cannot re-derive it. `correctionRate` above is the WINNING spine's.
      //   ppiSpine            'foot' (default) | 'peak' (single-channel feet displaced by the voted spine)
      //   refFlatBeats        beats whose reference-channel pulse went flat (A2), with refFlatPct
      //                       and refFlatReason — they left the fiducial list, so nBeats excludes them
      //   ppiAgreementPct     how closely the two corrected medians agree (100 = the halves concur)
      //   ppiCorrFootPct      correctRR repair rate on the foot spine   ┐ the arbiter's own evidence —
      //   ppiCorrPeakPct      correctRR repair rate on the peak spine   ┘ a coherent series needs few
      // NOTE the WINNING rate alone does NOT cleanly separate good records from bad (2026-06-25 is
      // CORRECT at 28.8% while 2026-06-29 is WRONG at 30.5% — they overlap), so do not gate on it in
      // isolation. The decisive test is CROSS-NODE: compare this HR against a paired chest-ECG corner
      // (Integrator / ECGDex). On the real trio corpus that ratio is 0.99–1.01 on good nights vs 1.6–2.9
      // on records where all 3 LEDs mis-detect — bimodal, with nothing in between. These four fields are
      // what let that consumer make the call with evidence instead of a guess.
      ppiSpine,
      refFlatBeats,
      refFlatPct: refFlatPct == null ? null : Math.round(refFlatPct * 10) / 10,
      refFlatReason,
      refSettleBeats,
      // The stretches where the ring wave was flat for one beat or more. Present only when there is one.
      ...(flatSpans.length ? { flatGaps: flatGapSummary(flatSpans, nFlatBeats, nFlatSpanIntervals, rec.fs, nFlatJumps) } : {}),
      ppiAgreementPct: ppiAgreement == null ? null : Math.round(100 * ppiAgreement),
      cadenceDoubtPct,
      cadenceDoubtWindows,
      ppiCorrFootPct: r1n(_rateFoot),
      ppiCorrPeakPct: r1n(_ratePeak),
      ledAgreementPct,
      ledAgree3of3Pct,
      ledSeries,
      ledSingleChannel: cons.singleChannel,
      // WHICH confidence axis produced `sqi`. Surfaced because the two are not interchangeable and a
      // silent swap is invisible in the number itself: 'led' is a real 2-of-3 optical vote, 'cadence'
      // is the weaker single-channel regularity stand-in (§4). A consumer comparing SQI across sites
      // must know which one it is holding — and a gate can pin it, which a bare SQI cannot.
      // (Added after mutation-testing this brief's own gate: faking a vote on the single-channel path
      // left every other assertion green, because ledAgreementPct is gated on `singleChannel` and
      // never consults the vector, while beatSQI silently swapped axes.)
      beatConfidenceAxis: cons.singleChannel ? 'cadence' : 'led',
      /* A8 — `led` WITHOUT THE VOTER COUNT IS HALF AN ANSWER. The axis says a vote ran; it never
         said how many channels stood in it, and a 2-voter vote is weaker than a 3-voter one at the
         same `ledAgreementPct`. Published beside the axis, so one read gives both. */
      ledVoterCount: cons.nVoters != null ? cons.nVoters : null,
      nDroppedBeats: cons.nDropped,
      // ── FINGER SITE (PPGDEX-O2RING-FINGER-SITE) ──
      // `site` is a layout fact from the parser ('wrist' 3-LED Verity | 'finger' 1-channel O2Ring),
      // NOT an inference. Consumers grade morphology by site (§5) instead of inheriting the wrist's.
      site: _siteFields.site,
      /* WHERE THAT VALUE CAME FROM. The layout identifies the DEVICE reliably; it cannot identify the
         LIMB, and a strap goes where the wearer puts it. 'device-default' means nobody has said, so a
         grader must not award a site-validated morphology tier on the strength of it. Both fields are
         null together where no layout was read, and `siteReason` says so. */
      siteSource: _siteFields.siteSource,
      siteReason: _siteFields.siteReason,
      /* ── WHERE THIS RECORDING'S TIMING CAME FROM (WEARABLE-HOST-AXIS-FOLLOWUPS §F1) ──
         Additive, so no consumer breaks; but a consumer that spends this export as a CLOCK LEG —
         three-cornered hat, three-source closure, PAT — must read `timingSource` first:
           'device+host'  the device reported real timestamps, host-disciplined. Usable as a clock.
           'host'         the device's column was DRAWN (a constant increment standing in for an
                          assumed rate); ALL timing here came from the capture host, and the device
                          contributed sample ORDER only.
           'none'         drawn AND no host anchors — the recording carries no timing information at
                          all. Never use it as a clock leg: TCH assumes three INDEPENDENT sources and
                          a drawn axis is a constant, so it would be measuring its own assumption.
         `axisQuantizedShare` is the evidence (fraction of inter-sample deltas on one value: ~1.0 drawn,
         0.001-0.088 measured), reported as a number so a reader can judge the borderline rather than
         inherit a verdict. */
      timingSource: (rec.hostAxis && rec.hostAxis.timingSource) || null,
      /* The seam flag itself, so a consumer of `r` (the measurement emitter below) can refuse over a
         discontinuity without re-deriving it from `ppiConfReason` — §∅ owner ruling 2026-09-17: a
         DISCONTINUITY refuses, reduced coverage annotates. `clockResyncs` rides beside it so the
         refusal can name the seam(s). */
      clockSeam: _clockSeam,
      clockResyncs: (rec.settleWhole || rec).clockResyncs || null,
      /* ∅ Why the count above is unknown, where the record came from a frame with no parsed record.
         The key is present only there, so no other result moves. */
      ...((rec.settleWhole || rec).clockScanReason ? { clockResyncsReason: (rec.settleWhole || rec).clockScanReason } : null),
      /* THE SEAM CHANNEL'S OWN STATE, carried whether or not a sidecar arrived — the export publishes
         it unconditionally, because an export silent about the channel reads as a night with no seams
         (owner ruling 2026-11-05). `recordedSeamSamples` are the sample indices the box's rows landed
         on, so a consumer can see WHERE the refusal came from and not only that it fired. */
      seams: _seamState,
      recordedSeamSamples: _rsPlaced.seamIdx.length ? _rsPlaced.seamIdx : null,
      /* ── AND THE SEGMENTATION, THE OTHER HALF OF THAT LOSS ──────────────────────────────────────
         `offsetSegments` has sat on parsePPG's result since the per-segment axis landed, and the whole
         source tree held ONE occurrence of the name: the write. `analyze` dropped it, so no export, no
         gate and no analysis tool could read it — while the comment beside the write promises a reader
         who can tell a night corrected PER SEGMENT from one corrected by a single rate. That reader
         could not exist, which is the `hostAxis` loss above repeated on the field that says whether
         the axis was segmented at all. Row 2026-10-03-verity-ppg-moves-in-a-ring-seam-refold had to
         reason about that difference from `hostAxis.maxStepMs`, a step of the DEVICE COUNTER, which is
         a different event from a step of the OFFSET and does not imply one. */
      offsetSegments: rec.offsetSegments || null,
      /* ── THE AXIS OBJECT ITSELF, and why one scalar was not enough ──────────────────────────────
         `ppgBuildNodeExport` has a whole `recording.hostAxis` block gated on `r.hostAxis && .ok`,
         mirroring ECGDex field for field — and `analyze` never forwarded the object, so `r.hostAxis`
         was `undefined` on every compute() and the block has never once emitted. The three scalars
         above (`timingSource`, `axisDrawn`, `axisQuantizedShare`) were projected out one at a time as
         each was needed, which is exactly how the object came to be dropped: each projection looked
         like the fix for the field it added and none of them restored the source.
         What was lost is everything the block names and no scalar carries: `ppm`, `anchors`,
         `spreadMs`, `independent`, `inertReason`, `maxStepMs`, `stability`. `independent` is §7's
         discriminator for whether a second clock exists at all, and `inertReason` is the sentence
         DexClock wrote when it said no — a consumer reading `timingSource: 'host'` alone cannot tell
         a measured refusal from a missing measurement.
         The block is CONDITIONAL on `.ok`, so a recording without an axis still omits it and stays
         byte-identical; this makes the condition reachable, it does not widen it. */
      hostAxis: rec.hostAxis || null,
      // Which RATE reference governed this recording (O2RING-ADAPTIVE-TIMEBASE): 'device-crystal' (the
      // 125.000 ADC clock, markers deflated) or 'host-disciplined' (the host-referenced row axis) for an
      // O2Ring finger recording; null for a Verity (a real multi-oscillator device, not an either/or).
      timebase: rec.timebase || null,
      /* AND WHICH RULE CHOSE IT — 'caller' | 'embedded' | 'default', null for a Verity. The same
         ∅ disclosure `siteSource` makes above: 'default' means nobody stamped a decision, so the
         host axis is this build's floor rather than a clock the capture host earned. */
      timebaseSource: rec.timebaseSource || null,
      /* `=== true` COLLAPSED THE UNKNOWN. `drawn` is tri-state at the emitter, and this projection
         turned `null` into `false` — the same §∅ defect one layer out, on the field `quality` readers
         branch on. `:6928` below already nulls correctly; this line was the only loss. */
      axisDrawn: rec.hostAxis ? (rec.hostAxis.drawn == null ? null : rec.hostAxis.drawn === true) : null,
      axisQuantizedShare: rec.hostAxis && rec.hostAxis.quantizedShare != null ? +rec.hostAxis.quantizedShare.toFixed(4) : null,
      // Sentinel bookkeeping — BOTH classes surfaced, because rejecting every 156 would punch ~7 %
      // of holes into valid signal and reporting only rejections would hide that judgement call.
      // ∅ `|| 0` published "rejected none, kept none" for a record that never CARRIED the
      // counters — a reloaded or foreign record, where a measured 0 and an unreported count then
      // read alike. The live producer always writes both, so a present 0 still exports as 0.
      sentinelRejected: rec.sentinelRejected != null ? rec.sentinelRejected : null,
      sentinelKept: rec.sentinelKept != null ? rec.sentinelKept : null,
      // Beats dropped because their foot→peak span touched a gap (never filled, never interpolated).
      nGapBeats,
      ...(nStepBeats > 0 ? { nStepBeats } : {}),
      // Intervals excluded because they STRADDLE a time discontinuity — real time the capture lost, so
      // the foot-to-foot difference may span absent beats (O2RING-PPG-GAP §2). Surfaced rather than
      // silently dropped: a night with many of these had a lossy link, and the reader should know.
      /* ⚠️ THE DENOMINATOR, published because without it neither counter above is a rate.
         `nGapSpanIntervals` has shipped since #2333 as a bare count and `nPinSpanIntervals` was
         about to join it. Both are counted over EVERY INPUT interval while the export's series is
         the KEPT subset, so dividing by `nn.length` mixes two populations — measured while writing
         this, it produced a per-file "800 %", which is the only reason the mismatch was caught
         before it reached a changeset. This is §1.5 of BLE-TRANSPORT-REDESIGN ("instrument the
         DENOMINATOR, not the failures") applied to the two counters that needed it. */
      nInputIntervals: nIn,
      nGapSpanIntervals,
      /* Published beside its gap twin so the exclusion is VISIBLE. A silent exclusion and a silent
         inclusion are the same defect facing opposite ways: this number is how a reader tells
         "no blanking" from "blanking nobody subtracted", which is the distinction that did not
         exist before this change. */
      nPinSpanIntervals,
      hrvLowConfidence,
      hrvLowConfidenceReason: hrvVerdictReason || hrvLowConfidenceReason,
      /* ∅ The excluded share of the kept interval series, with the population it came from. A
         reader tells "no span was excluded" (0 over a real series) from "there was no series to
         exclude from" (null) without reading another field. */
      hrvOmittedIntervals,
      hrvOmittedOf,
      /* 🔴 F2 (item 319) · the record's twin of the epoch field. `hrvOmittedOf` is the eligible
         series and `hrvOmittedIntervals` the excluded part, so the checked part was the one number
         no key carried. `timeDomain` measured it as `nDispersionIntervals`, and `TD_ABSENT` answers
         `null` where no interval series exists at all. */
      hrvKeptIntervals: hrvOmittedOf == null ? null : td.nDispersionIntervals,
      hrvOmittedPct,
      // §2 — WHY the confidence dropped, as a field rather than a substring of the reason. Coverage
      // and shape call for different consumer responses: a sparse night can still be down-weighted
      // and pooled, an alternating one must be discarded outright.
      // ∅ On a refused record the intervals are noise, so their shape says nothing: null, not judged.
      hrvShapeViolation: hrvRefusal ? null : hrvShapeViolation,
      motion,
      motionRejectedPct,
      motionRejectedPctReason,
      ...(nBeatsMotionExamined != null ? { nBeatsMotionExamined } : {}),
      magHasData: motion.hasMag,
      magInterferencePct,
      validation,
      /* Per-channel detector agreement, three-cornered hat over the 3 optical channels. Null unless
         the record carries three distinct channels. ⚠️ Read `scope` before concluding anything: this
         is per-channel NOISE (the independent residual), not per-channel correctness — it is blind to
         any error that moves all three channels together, which is the failure that actually shipped
         (#1200, wrong polarity, all three agreeing). `polarity` and `polarityFlipped` travel with it
         so the agreement is never read without the orientation it was computed under. */
      channelStability,
      markers,
      morph,
      morphReason,
      perfusionIndex: _piRec,
      perfusionIndexReason: _piRec == null ? _piRecOut.reason || 'no-finite-sample' : null,
      perfusionIndexSpanSec: _piCover.spanSec,
      perfusionIndexCoveredSec: _piCover.coveredSec,
      perfusionLeftOut,
      // MET-10a · the per-epoch perfusion-index percentiles, their population and the null's cause
      piP5Pct: piPercentileReason ? null : _piQ(0.05),
      piP50Pct: piPercentileReason ? null : _piQ(0.5),
      piP95Pct: piPercentileReason ? null : _piQ(0.95),
      piEpochs: _piEp.length,
      piPercentileReason,
      events,
      // clock fmt helpers exposed for render/export
      _fmt: { fmtClock, fmtClockSec, fmtDate, fmtDateTime }
    };
  }

  function buildEvents(ctx) {
    const ev = [];
    const { epochs, t0Ms, motion, det, sqi, peakSec } = ctx;
    const node = 'PpgDex';
    const _relOf = new Map();
    // local PPG signal quality near a time (mean SQI of beats within ±5 s)
    function sqiAt(relSec) {
      if (!sqi || !sqi.length || !peakSec) return null;
      let a = 0,
        c = 0;
      for (let k = 0; k < peakSec.length; k++) {
        // API sweep F014 — an unscored beat is outside the population, as at the record-level mean.
        if (peakSec[k] != null && Math.abs(peakSec[k] - relSec) < 5 && typeof sqi[k] === 'number' && isFinite(sqi[k])) {
          a += sqi[k];
          c++;
        }
      }
      return c ? r2(a / c) : null;
    }
    function evt(relSec, impulse, conf, meta, sqiVal) {
      const tMs = t0Ms != null ? t0Ms + Math.round(relSec * 1000) : null;
      // ∅ `r2(null)` IS 0 (see `r2n` at :133), so a refused `conf` arrived here as a measured
      // 0 confidence and the refusal was erased by its own rounding. `r2n` carries the null out.
      /* API sweep F015 — a stampless record has no wall clock. `t` is null, as ECGDex writes it, and
         the sort keeps the relative second beside each event so the order still holds. */
      const e = { t: tMs != null ? fmtClockSec(tMs) : null, tMs, _sec: relSec, impulse, node, conf: r2n(conf), sqi: sqiVal !== undefined ? sqiVal : null, meta: meta || undefined };
      _relOf.set(e, relSec);
      ev.push(e);
    }
    // hrv_drop / autonomic_surge between consecutive epochs
    for (let i = 1; i < epochs.length; i++) {
      const a = epochs[i - 1],
        b = epochs[i];
      if (a.rmssd && b.rmssd) {
        const drop = (a.rmssd - b.rmssd) / a.rmssd;
        if (drop > 0.35)
          evt(
            b.tMin * 60,
            'hrv_drop',
            0.7,
            {
              rmssdFrom: a.rmssd,
              rmssdTo: b.rmssd,
              position: b.position && b.position !== 'unknown' ? b.position : null,
              positionConf: b.positionConf != null ? b.positionConf : undefined,
              magInterference: b.magInterference ? true : undefined
            },
            sqiAt(b.tMin * 60)
          );
      }
      if (a.hr && b.hr && b.hr - a.hr > 8) {
        const amp = Math.round(b.hr - a.hr);
        evt(
          b.tMin * 60,
          'autonomic_surge',
          surgeConf(amp),
          {
            ampBpm: amp,
            position: b.position && b.position !== 'unknown' ? b.position : null,
            positionConf: b.positionConf != null ? b.positionConf : undefined,
            magInterference: b.magInterference ? true : undefined
          },
          sqiAt(b.tMin * 60)
        );
      }
    }
    // motion_artifact_segment — contiguous high-motion beats (quality flag; conf is its own low prior)
    if (motion && motion.hasData) {
      let runStart = null;
      for (let k = 0; k < det.peaks.length; k++) {
        const hi = peakSec[k] != null && motion.motionAtSec(peakSec[k]) > 0.5;
        if (hi && runStart === null) runStart = peakSec[k];
        if ((!hi || k === det.peaks.length - 1) && runStart !== null) {
          evt(runStart, 'motion_artifact_segment', 0.3, {}, sqiAt(runStart));
          runStart = null;
        }
      }
    }
    /* movement_onset — the AROUSAL fiducial, straight off the inertial grid.

       WHICH INSTANT THIS STAMPS (POOLED-CLOCK-FIT-FOLLOWUPS §6.2): a local MAXIMUM of the jerk grid
       above its threshold, i.e. the PEAK of the movement, not the moment it began. The name is
       historical. `movementOnsets` suppresses within ±5 s and enforces a 30 s minimum gap, so the
       stamp is the strongest sample of a movement burst — which for a burst with a fast rise is
       close to its start, and for a slow roll can trail it by seconds. Any cross-channel latency
       quoted against this channel inherits that, and should say so.

       Independent of beat detection on purpose (see movementOnsets): a movement large enough to matter
       is a movement large enough to blind the PPG, so anything gated on beats thins out exactly where
       the signal is strongest. Carries which inertial streams contributed, because a cross-device fit
       that cannot say WHICH sensor found an offset cannot be audited. */
    if (motion && motion.hasData && motion.grid && motion.dt) {
      /* ∅ COVERAGE REACHES THE DETECTOR, because `onsetGrid` holds a structural 0 for every cell no
         inertial sample reached and the local-maximum test read those as quiet. Built from the
         published accessor rather than a new field, so `analyzeMotion`'s contract does not move. */
      const _onsCov = new Uint8Array((motion.onsetGrid || motion.grid).length);
      for (let _i = 0; _i < _onsCov.length; _i++) _onsCov[_i] = motion.motionCoveredAtSec(_i * motion.dt) ? 1 : 0;
      const onsets = movementOnsets(motion.onsetGrid || motion.grid, motion.dt, { covered: _onsCov, floor: ONSET_FLOOR_MG / ACC_FULL });
      const streams = [];
      if (motion.nAcc) streams.push('acc');
      if (motion.nGyro) streams.push('gyro');
      if (motion.hasMag) streams.push('mag');
      for (const sec of onsets) evt(sec, 'movement_onset', 0.6, { streams: streams.length ? streams : undefined, motionIndex: r2(motion.motionAtSec(sec)) }, sqiAt(sec));
    }
    // CHRONOLOGICAL ORDER IS PART OF THE EXPORT CONTRACT — sort before returning.
    // The blocks above are each internally ordered but are appended per KIND, so the
    // motion_artifact_segment run (which restarts at t0) landed AFTER the last hrv_drop.
    // Clock Contract §6 has a `t`-only consumer rebuild absolute tMs by rolling the
    // wall-clock string forward past midnight, MONOTONICALLY: one backwards step makes it
    // roll a whole day, and every event after it inherits the +24 h. Measured on the real
    // capture corpus that was 393 of 404 events on 2026-07-17. Our own exports carry tMs so
    // the Integrator is unaffected, but §6 says the t-only path must stay tolerable.
    // Stable sort, nulls last (a stampless export keeps its emission order).
    ev.sort((a, b) => {
      if (a.tMs != null && b.tMs != null) return a.tMs - b.tMs;
      const ra = _relOf.get(a),
        rb = _relOf.get(b);
      if (typeof ra === 'number' && typeof rb === 'number') return ra - rb;
      return a.tMs == null ? (b.tMs == null ? 0 : 1) : -1;
    });
    return ev;
  }

  // ── multi-part split files (Polar Sensor Logger) ───────────────────────────
  // Polar writes long streams as `…_PPG_part01of15.txt` … `of15`; each part
  // repeats the header. Group by the part-stripped base and concatenate in numeric
  // part order (header from part 1 only) so a split capture becomes ONE stream
  // instead of N fragmentary sessions. Pure + DOM-free → unit-tested in BOTH
  // runners; the PpgDex app (and ECGDex's companion text path) delegate here.
  function partKey(name) {
    const m = String(name || '').match(/^(.*)_part(\d+)of(\d+)(\.[^.]*)?$/i);
    return m ? { base: m[1] + (m[4] || ''), part: +m[2], total: +m[3] } : null;
  }
  /* A LATER PART LOSES ITS FIRST LINE ONLY WHEN THAT LINE IS A HEADER. Each data row of these streams
     starts with a number (a stamp, an epoch or an interval), so a first line that does not is a
     header. The merge took the line out without a look, and a part with no header lost one row. */
  function _isPartHeader(line) {
    return !/^[\s"\uFEFF]*[-+.]?\d/.test(line);
  }
  /* THE PARTS THAT THE NAMES PROMISE AND THE DROP DOES NOT HOLD. `_part02of05` states the total, so
     an absent part is a fact of the file names. The merged text shows only a hole, or nothing at all
     when the last part is the absent one. One entry for each incomplete recording. The limit of
     9999 is there because the total is text from a file name, and a huge one would stop the page. */
  function partsAbsent(names) {
    var groups = new Map();
    (names || []).forEach(function (n) {
      var pk = partKey(n);
      if (!pk) return;
      var g = groups.get(pk.base) || { base: pk.base, total: 0, have: new Set() };
      g.total = Math.max(g.total, pk.total);
      g.have.add(pk.part);
      groups.set(pk.base, g);
    });
    var out = [];
    groups.forEach(function (g) {
      var absent = [];
      for (var i = 1; i <= Math.min(g.total, 9999); i++) if (!g.have.has(i)) absent.push(i);
      if (absent.length) out.push({ base: g.base, total: g.total, absent: absent });
    });
    return out;
  }
  /* The sentence for the page, or '' when each recording is complete. */
  function partsAbsentText(names) {
    return partsAbsent(names)
      .map(function (g) {
        var n = g.absent.length;
        var list = g.absent.slice(0, 10).join(', ') + (n > 10 ? ' and ' + (n - 10) + ' more' : '');
        return g.base + ' is not complete: ' + (n > 1 ? 'parts ' : 'part ') + list + ' of ' + g.total + (n > 1 ? ' are' : ' is') + ' not in this drop. The results leave out that time.';
      })
      .join(' ');
  }
  /* THE PART NUMBERS THAT ONE RECORDING HOLDS MORE THAN ONCE, as `{ base, part }`. */
  function partsDoubled(names) {
    var seen = new Map();
    (names || []).forEach(function (n) {
      var pk = partKey(n);
      if (!pk) return;
      var k = JSON.stringify([pk.base, pk.part]);
      var g = seen.get(k) || { base: pk.base, part: pk.part, n: 0 };
      g.n++;
      seen.set(k, g);
    });
    return Array.from(seen.values())
      .filter(function (g) {
        return g.n > 1;
      })
      .map(function (g) {
        return { base: g.base, part: g.part };
      });
  }
  /* WHAT ONE SPLIT RECORDING HOLDS, for the page and the export: the parts that the text holds, the
     total that the names state, the parts that the drop does not hold, and the parts that it holds
     in two copies that differ. `names` are the names of ONE recording. `refused` are part numbers.
     A file that is not a part gives null: it states no total, so nothing is known about a part. */
  function filePartsOf(names, refused) {
    var total = 0,
      have = new Set();
    (names || []).forEach(function (n) {
      var pk = partKey(n);
      if (!pk) return;
      total = Math.max(total, pk.total);
      have.add(pk.part);
    });
    if (!have.size) return null;
    var no = refused || [];
    return {
      got: have.size - no.length,
      total: total,
      absent: (partsAbsent(names)[0] || { absent: [] }).absent,
      refused: no.map(function (part) {
        return { part: part, reason: 'part-conflict' };
      })
    };
  }
  /* The export field. A recording that is not split has no such field, so its export does not change. */
  function filePartsKeys(r) {
    return r && r.fileParts ? { fileParts: r.fileParts } : {};
  }
  /* The sentence for the parts that `mergeMultipart` refused, or '' when it refused none. */
  function partsRefusedText(items) {
    return (items || [])
      .filter(function (it) {
        return it && it.fileParts && it.fileParts.refused.length;
      })
      .map(function (it) {
        var no = it.fileParts.refused.map(function (x) {
          return x.part;
        });
        var n = no.length;
        var list = no.slice(0, 10).join(', ') + (n > 10 ? ' and ' + (n - 10) + ' more' : '');
        return it.name + ' holds ' + (n > 1 ? 'parts ' : 'part ') + list + ' more than once, and the copies differ. The results use no copy and leave out that time.';
      })
      .join(' ');
  }
  function mergeMultipart(parsed) {
    // parsed = [{name,text,kind?,stampMs?}]
    const groups = new Map(),
      singles = [];
    for (const f of parsed) {
      const pk = partKey(f.name);
      if (!pk) {
        singles.push(f);
        continue;
      }
      if (!groups.has(pk.base)) groups.set(pk.base, []);
      groups.get(pk.base).push(Object.assign({}, f, { _part: pk.part }));
    }
    const merged = [];
    groups.forEach(function (arr, base) {
      arr.sort(function (a, b) {
        return a._part - b._part;
      }); // numeric → part2 before part10
      /* ONE COPY OF EACH PART. Two copies with the same text are one part. Two copies that differ do
         not say which one is correct, so the text takes neither and the number goes in `refused`. */
      var byPart = new Map();
      arr.forEach(function (f) {
        var same = byPart.get(f._part);
        if (!same) byPart.set(f._part, { f: f, differ: false });
        else if (same.f.text !== f.text) same.differ = true;
      });
      var refused = [],
        text = null;
      byPart.forEach(function (one, part) {
        if (one.differ) {
          refused.push(part);
          return;
        }
        if (text === null) {
          text = one.f.text;
          return;
        }
        var lines = one.f.text.split(/\r?\n/);
        if (_isPartHeader(lines[0])) lines.shift(); // drop repeated header
        text += (text.endsWith('\n') ? '' : '\n') + lines.join('\n');
      });
      var held = /** @type {{got:number,total:number,absent:number[],refused:object[]}} */ (
        filePartsOf(
          arr.map(function (f) {
            return f.name;
          }),
          refused
        )
      ); // never null here: each file of a group has a part name
      merged.push({
        name: base,
        text: text === null ? '' : text, // each part refused: a file with no rows, and `fileParts` says why
        kind: arr[0].kind,
        stampMs: arr[0].stampMs,
        parts: held.got,
        partsAbsent: held.absent,
        fileParts: held
      });
    });
    return singles.concat(merged);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  §2b — WEB-WORKER per-channel detection pool (SCHEDULING optimisation ONLY)
  //  The three LEDs are independent until the consensus merge, so bandpass+orient+
  //  detect on ch0/ch1/ch2 run concurrently in a small pool (one Worker per channel,
  //  ≤3), each channel transferred via a transferable ArrayBuffer (no copy). The
  //  worker runs detectChannel's OWN source (+ its pure deps) rebuilt from
  //  Function.toString(), so the result is BYTE-IDENTICAL to the serial detectChannel
  //  path — workers change WHEN the work runs, never WHAT it computes. 100% offline:
  //  the worker is a blob: URL minted from an INLINED source string (no external
  //  script, honours the no-CDN rule). analyze()/compute() stay SYNCHRONOUS + serial
  //  (the gated numeric truth); only the live APP awaits this, stashes rec._preChannels,
  //  then calls the same analyze(). ANY Worker failure/absence (the headless test/equiv
  //  path) → resolve via the serial detectChannel path → identical numbers.
  // ════════════════════════════════════════════════════════════════════════
  var _ppgWorkerURL = null,
    _ppgWorkerTriedURL = false;
  function _buildWorkerURL() {
    if (_ppgWorkerTriedURL) return _ppgWorkerURL;
    _ppgWorkerTriedURL = true;
    if (typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return null;
    // ONE source of truth: the worker re-declares the SAME pure functions from their own
    // .toString() — no algorithm is duplicated as a string literal, so it can't drift.
    // ⚠️ This list is the worker realm's ENTIRE universe — it starts empty, so a function called by
    // anything here but NOT listed is a ReferenceError the moment that path runs. It is hand-maintained,
    // and it DRIFTED: the optical-detector fix gave detectBeats an adaptive refractory sourced from
    // cadenceSamples(), which was never added — so every PPG detection threw
    // `ReferenceError: cadenceSamples is not defined` in the worker, fell back to the serial path via
    // w.onerror, and the numbers stayed right while the worker pool sat dead and the console filled up.
    // The drift is now gate-backed: dex-tests.js's `PpgDex worker source is CLOSED` group re-derives the
    // call graph from this file's own text and reds if any callee is missing. ADD A FUNCTION HERE
    // whenever a worker-reachable path starts calling it.
    var deps = [biquad, applyBiquad, reverse, filtfilt, bandpass, mean, std, median, movavg, orient, riseFraction, orientByRise, negate, cadenceSamples, refineFeet, detectBeats, detectChannel];
    // Module-level CONSTANTS the shipped functions close over. Functions carry their own source via
    // .toString(), but a `const` at module scope does NOT travel with them — detectBeats reads
    // REFR_CADENCE_FRAC, so without this the worker throws `REFR_CADENCE_FRAC is not defined` even once
    // every FUNCTION it calls is shipped. (That is the second half of the same drift, and the static
    // call-graph check alone did not see it — only running the worker realm did.) Still single-sourced:
    // the VALUE is read from the live module here, never retyped.
    var consts = {
      REFR_CADENCE_FRAC: REFR_CADENCE_FRAC,
      SUBH_FRAC: SUBH_FRAC,
      SUBH_REPEAT_FRAC: SUBH_REPEAT_FRAC,
      SUBH_DIVISORS: SUBH_DIVISORS,
      SUBH_DOUBT_HI: SUBH_DOUBT_HI,
      ORIENT_SAMPLE_SEC: ORIENT_SAMPLE_SEC,
      ORIENT_MIN_BEATS: ORIENT_MIN_BEATS
    };
    var constSrc = Object.keys(consts)
      .map(function (k) {
        return 'const ' + k + '=' + JSON.stringify(consts[k]) + ';';
      })
      .join('\n');
    var src =
      constSrc +
      '\n' +
      deps
        .map(function (f) {
          return f.toString();
        })
        .join('\n') +
      '\nself.onmessage=function(e){var d=e.data;var chan=new Float32Array(d.buf);' +
      'var r=detectChannel(chan,d.fs);' +
      'self.postMessage({idx:d.idx,peaks:r.peaks,feet:r.feet,sign:r.sign,T:r.T,cadWindows:r.cadWindows,cadDoubt:r.cadDoubt,bp:r.bp.buffer},[r.bp.buffer]);};';
    try {
      _ppgWorkerURL = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    } catch (_e) {
      _ppgWorkerURL = null;
    }
    return _ppgWorkerURL;
  }
  function _detectSerial(rec) {
    return rec.ch.map(function (c) {
      return detectChannel(c, rec.fs);
    });
  }
  function detectChannelsAsync(rec) {
    return new Promise(function (resolve) {
      var chans = rec.ch,
        nCh = chans.length;
      var url = typeof Worker !== 'undefined' ? _buildWorkerURL() : null;
      if (!url || !nCh) {
        resolve(_detectSerial(rec));
        return;
      }
      var out = new Array(nCh),
        done = 0,
        settled = false,
        workers = [];
      function serialFallback() {
        if (settled) return;
        settled = true;
        workers.forEach(function (w) {
          try {
            w.terminate();
          } catch (_e) {}
        });
        resolve(_detectSerial(rec));
      }
      try {
        for (var c = 0; c < nCh; c++) {
          (function (ci) {
            var w = new Worker(url);
            workers.push(w);
            w.onmessage = function (e) {
              var m = e.data;
              out[m.idx] = { bp: new Float32Array(m.bp), sign: m.sign, peaks: m.peaks, feet: m.feet, T: m.T, cadWindows: m.cadWindows, cadDoubt: m.cadDoubt };
              try {
                w.terminate();
              } catch (_) {}
              if (++done === nCh && !settled) {
                settled = true;
                resolve(out);
              }
            };
            w.onerror = function () {
              serialFallback();
            };
            var buf = new Float32Array(chans[ci]).buffer; // COPY → transfer (leaves rec.ch intact for the serial raw/dc path)
            w.postMessage({ idx: ci, buf: buf, fs: rec.fs }, [buf]);
          })(c);
        }
      } catch (_e) {
        serialFallback();
      }
      setTimeout(function () {
        if (!settled) serialFallback();
      }, 20000); // stall guard
    });
  }

  /* ── THE ONE DEVICE ANSWER (#9465/#9466, under the card ruling of #9467) ──────────────────────
     🔴 FOUR SURFACES NAMED THE DEVICE FOUR WAYS, AND THREE OF THEM MANUFACTURED THE NAME.
     The session switcher held the only device name on the page and hid itself for a single session,
     so a one-file drop named no device anywhere. The sidebar printed `Wrist PPG` for every
     non-Muse recording, so an O2Ring FINGER file read as a wrist and a DECLARED ankle read as a
     wrist too. The page title said `Wrist PPG Analyzer` whatever the drop held. And the summary
     export's measurement channel fell through to `Verity:ppg` for any non-Muse non-finger input —
     a provenance string naming an instrument nothing in the file had evidenced (§∅: an unnamed
     device is UNKNOWN, never a default name).

     This is the single place any surface may ask who recorded a session. It invents nothing: every
     branch below names the evidence it read, and where no evidence names the instrument it returns
     `device: null` with the reason beside it. Pure and local, so tests/dex-tests.js can slice it
     out of this source and run it.

     THE STATE OF EACH FIELD follows the owner ruling of #9467: a fact the node attempted on a
     PRESENT input is `measured` or `failed` (and a surface draws it, with its reason when it
     failed); a fact that is not defined for this input at all is `not-applicable`, and a surface
     draws nothing for it. `fileSource` is the only one that can be not-applicable: the demo and the
     frame route carry no file, so there is no file to name. */
  function deviceIdentity(r) {
    r = r || {};
    const fname = typeof r.fname === 'string' ? r.fname : '';
    let device = null,
      deviceKey = 'unknown',
      deviceReason = null;
    if (r.opticalDevice === 'Muse') {
      device = 'Muse S Athena headband (3 of 4 optical channels)';
      deviceKey = 'Muse';
    } else if (r.ringRaw) {
      /* The ring's own two-wavelength raw file. `analyze` declares the flag once from `rec.rawAxis`
         so both roads read one value — see the `ringRaw` note on the session object. */
      device = 'O2Ring raw two-wavelength finger PPG';
      deviceKey = 'O2Ring';
    } else if (r.site === 'finger') {
      /* A one-column pleth IS a ring: `deriveSiteFromLayout` read it off the optical layout, and
         the sentinel pass keys on the same fact. The CLASS is evidenced, the model is not. */
      device = 'O2Ring-class single-channel finger pleth';
      deviceKey = 'O2Ring';
    } else if (/verity/i.test(fname)) {
      /* The file name is the only thing in a Verity export that names the strap. It is weaker than a
         layout, and it is still evidence a reader can check against the file they dropped. */
      device = 'Polar Verity Sense (3-LED)';
      deviceKey = 'Verity';
    } else {
      deviceReason = 'nothing in this input names the instrument — a wrist-class single-site optical layout is written by several devices, and the file name names none';
    }
    const _sf = ppgSiteFields(r);
    const site = _sf.site;
    const siteSource = _sf.siteSource;
    const siteWord = !site ? null : siteSource === 'declared' ? 'declared' : siteSource === 'embedded' ? 'embedded in the file' : 'assumed from the optical layout';
    /* A declaration beats a default, and nothing here guesses: with no declaration the word says
       `assumed`, which is what `ppgdex-registry.js` already grades a site-sensitive metric on. */
    const siteLabel = site ? site.replace(/-/g, ' ') + ' (' + siteWord + ')' : null;
    const siteReason = _sf.siteReason;
    let fileSource = null,
      fileSourceReason = null,
      fileSourceState = 'measured';
    if (r.timebaseSource === 'embedded') {
      /* The capture host stamps `# timebase=…` into the file it writes, so this one branch names a
         WRITER on the file's own word. Everything else names the FILE, which a reader can check,
         rather than guessing between the writers that share the `Phone timestamp;` header shape. */
      fileSource = 'the Tepna capture host — the stream carries its own `# timebase=` header';
    } else if (fname) {
      fileSource = fname;
    } else {
      fileSourceState = 'not-applicable';
      fileSourceReason = 'no file reached this session — the samples arrived through the frame route or the demo';
    }
    return {
      device: device,
      deviceKey: deviceKey,
      deviceReason: deviceReason,
      deviceState: device ? 'measured' : 'failed',
      site: site,
      siteSource: siteSource,
      siteLabel: siteLabel,
      siteReason: siteReason,
      siteState: site ? 'measured' : 'failed',
      fileSource: fileSource,
      fileSourceReason: fileSourceReason,
      fileSourceState: fileSourceState,
      /* The plain-text line, so one assertion can read what a reader reads. The HTML surfaces build
         their own markup over the same fields and never re-derive a word of it. */
      line: [device || 'device unknown', siteLabel || 'site unknown', fileSource]
        .filter(function (x) {
          return !!x;
        })
        .join(' · ')
    };
  }

  global.PPGDSP = {
    settleRecord,
    heldTogether,
    noPulseStretches,
    flatStretches,
    flatEndsInJump,
    parsePPG,
    /* ∅ Exported so the surge-confidence refusal is pinnable without a synthetic overnight run: its
       one caller cannot produce an absent amplitude. Additive; nothing else consumes it. */
    surgeConf,
    deviceIdentity,
    /* The site pair's two halves, exposed so a test can read them without a recording: one derives a
       site from the optical layout, the other publishes it for all three export builders. */
    deriveSiteFromLayout,
    ppgSiteFields,
    /* The seam channel, exported so the reader and the PLACEMENT are testable without a synthetic
       overnight recording — the reason `parsePinnedRuns`'s neighbours are exported too. */
    parsePpgSeams,
    museSeamsText,
    ringRawAxis, // exported for its own legs (Tern #25122)
    placeRecordedPpgSeams,
    attachPpgSeams,
    /* ADDITIVE EXPORT (API sweep F014/F015) — the event builder, so the SQI population and the
       stampless `t` are assertable on a hand-built context. Not part of any node contract. */
    buildEvents,
    ppgOffsetSegments,
    parseSensorXYZ,
    parseDevicePPI,
    buildSelfPPIText,
    analyze,
    analyzeMotion,
    movementOnsets,
    validatePPI,
    // Exposed for the cross-implementation parity gate (allan.py / integrator-tch.js) — see the
    // DETECTOR STABILITY block above. Not part of any node contract.
    allanFromPhase,
    allanSlopeFit,
    classifyAllan,
    detectorStability,
    detectorAgreementTriplet,
    bandpass,
    /* §∅ — exported so the running-mean absence rule is testable on one array, for the same reason
       `consensusSign` and `orientByRise` are exported: reaching it through a full detection run
       hides WHICH window refused. Not part of any node contract. */
    movavg,
    detectBeats,
    detectChannel,
    timingFeet,
    consensusBeats,
    consensusSign,
    /* PPG-FOOT-PLACEMENT §0 — exported so the polarity RULE is directly testable rather than reachable
       only through a full `detectChannel` run, the same reason `consensusSign` is exported. */
    orientByRise,
    riseFraction,
    applyConsensusPolarity,
    polarityVote,
    distinctChannelIdx,
    intervalsSpanningTimeGap,
    surgeHoles,
    hrvShapeViolates,
    gapBeats,
    stepAbsentBeats,
    ppgOffsetStepRow,
    pickChannel,
    harmonicOutlierRefIdx,
    voterRefIdx,
    cadenceSamples,
    beatRegularity,
    markO2BeatMarkers,
    // The device's own beats as a referee for ours (owner order 2026-10-04). `validateBeats` is the
    // published one; `alignDeviceBeats` is exported too because the oracle drives it directly.
    alignDeviceBeats,
    validateBeats,
    // §∅ absence-as-value: span detection + the DERIVED settling widening (never a constant).
    pinnedSpans,
    parsePinnedRuns,
    crossCheckPinned,
    settlingWidenSec,
    markO2Sentinels: markO2BeatMarkers, // back-compat alias — the old name asserted the wrong semantics
    refineFeet,
    detectChannelsAsync,
    buildPPI,
    correctRR,
    alignBeats,
    timingCompare,
    beatSQI,
    beatConfidence,
    /* ADDITIVE EXPORT (DEEP-AUDIT-VI F3 port), mirroring ECGDex, which exports `detectCVHR` for the
       same reason: the denominator and the refusal guards become directly assertable, and — the part
       only an export makes possible — the two nodes' implementations can be run on IDENTICAL input in
       one assertion. The Integrator corroborates `apnea.cvhrIndex` across them, so "same quantity" is
       a contract between the nodes, not an internal detail of either. No existing caller reaches it
       through this surface; `analyze` still calls it directly. */
    cvhrFromNN,
    /* ADDITIVE EXPORT — the published encoding's own pair. A consumer decoding `spansGapRuns` by
       hand would fork the contract; `analyze` calls the encoder, and the decoder exists so the
       reader of an export does not have to write one. */
    runsFromMask,
    maskFromRuns,
    timeDomain,
    /* ADDITIVE EXPORTS (PQ-1) — the span-support rule and the band precision rule become directly
       assertable, which is the only way a test can pin "a beatless stretch is not support" and
       "a 0.498 ms² band is not 0" without reconstructing a whole recording around them. */
    ppgSpanSupport,
    ppgBandMs2,
    ppgEpochBandMs2,
    ppgRobustBands,
    poincare,
    lombScargle,
    pavWaves,
    pulseAmpVariability,
    PAV_CAUTION,
    dfaAlpha1,
    dfaAlpha1Segmented,
    sequenceRuns,
    /* Additive export. DEEP-SCOUT-HOLLOW-GATES-FOLLOWUPS §EP-rest could not reach this function's
       DEFAULT tolerance (`r = 0.2·SD`, Richman–Moorman): the only call site is `sampEn(nn)` deep inside
       `analyze`, and the brief looked for "a tolerance-sensitive synthetic" — a series whose SampEn moves
       enough under a 0.2→0.15 slip to surface — and did not find one.
       That search was unnecessary. A DEFAULT is pinned by EQUALITY against the explicit argument
       (`sampEn(nn)` ≡ `sampEn(nn, 2, 0.2)`, and ≠ `sampEn(nn, 2, 0.15)`), which holds on ANY series with
       enough texture — no sensitivity hunt required. The ECGDSP sibling is already exported for the same
       reason. Export-only: no call site changes, so this is compute-inert. */
    sampEn,
    sampEnSegmented,
    parseTimestamp,
    fmtClock,
    fmtClockSec,
    fmtDate,
    fmtDateTime,
    mean,
    std,
    median,
    quantile,
    partKey,
    partsAbsent,
    partsAbsentText,
    partsDoubled,
    partsRefusedText,
    filePartsOf,
    mergeMultipart
  };

  // ════════════════════════════════════════════════════════════════════════
  //  PHASE-9 SIGNAL-ADAPTER — namespaced node surface (PpgDex.compute)
  //  Shared node-export builder: ONE event source (analyze→buildEvents→r.events)
  //  feeds BOTH the app's exportGanglior() and the headless compute(). DOM-free
  //  and self-contained — kernel/provenance arrive via opts (typeof-guarded by the
  //  caller), never reached off window here (CONTRIBUTING.md §6 / brief §1B).
  // ════════════════════════════════════════════════════════════════════════
  // ═══════════════════════════════════════════════════════════════════════════
  //  MEASUREMENT BLOCKS — the THIRD emitter of the roadmap §1 `measurement` block (roadmap §12, PpgDex
  //  row; OxyDex first, ECGDex second — `ecgBuildMeasurementBlocks` is the recipe this mirrors). Two
  //  headline metrics, one block each, keyed by the PPG registry id (`hr` = Pulse HR · `rmssd`), values =
  //  the WHOLE-RECORD numbers `r.hr` / `r.rmssd` — `timeDomain(nn, cleanMask, spansOmit, adj)` over the
  //  entire Malik-corrected NN train, the numbers the rich export publishes as hrv.time.{wholeRecordHR,rmssd}
  //  and the Integrator reads as its consensus axis. The block adds LINEAGE, never a second computation.
  //
  //  ⚠️ THE RULE THIS ROW EXISTS FOR (§12 PpgDex row; §∅ owner ruling 2026-09-17): a `clock-seam` refusal
  //  ⇒ NO BLOCK. A capture-side resync (`rec.clockResyncs`) means the NN train spans two clocks; the
  //  whole-record rMSSD/HR are still COMPUTED over it (the display path has always shown them), but a
  //  number over a discontinuity describes no single stretch of signal, so it gets no lineage-bearing
  //  measurement block — `measurement: null` with `measurementReason` naming the seam(s). Reduced
  //  coverage (dropouts, pinned spans) is NOT a seam: it annotates through `quality`, never refuses.
  //
  //  basis: 'derived' (LEXICON §4b) — a statistic over a detected, corrected beat train.
  //  window: [t0Ms, endEpochMs] (the parser's last stamped row); when absent the beat span stands in and
  //  is named. clockDomain 'device'. spreadMs: the bundle inlines clock.js since 2026-10-29, so the app
  //  measures the spread the fixtures and the fold measure. A realm without clock.js gets `{ok:false}`
  //  and a null spread WITH that reason — the block reports whichever axis the realm actually produced.
  //  evidence: inputHash = the export's recording.contentId (SignalFrame content address of the NN train),
  //  computed ONCE in ppgBuildNodeExport and shared. No acquisition envelope joins the PPG path today
  //  (the capture-host envelope keys on the O2Ring .dat session_id; PpgDex reads the _PPG.txt) — null
  //  with that reason. code: `opts.code` ONLY — this DSP is born-clean (no `document`). `hostCode` in
  //  signal-orchestrate.js (Data Unifier, OverDex) and the regen tool pass the page stamp in.
  // ═══════════════════════════════════════════════════════════════════════════
  function ppgBuildMeasurementBlocks(r, opts) {
    opts = opts || {};
    if (!r || typeof r !== 'object') return null;
    if (r.clockSeam === true) return null; // a discontinuity refuses — the caller names the seam (§∅ 2026-09-17)
    var t0 = r.t0Ms != null && isFinite(r.t0Ms) ? r.t0Ms : null;
    var tEnd = r.endEpochMs != null && isFinite(r.endEpochMs) ? r.endEpochMs : null;
    var windowNote = null;
    if (tEnd == null && t0 != null && r.durSec != null && isFinite(r.durSec) && r.durSec > 0) {
      tEnd = t0 + Math.round(r.durSec * 1000);
      windowNote = 'no parsed clock end on this input — endTMs is t0Ms + durSec (the sample span)';
    }
    if (t0 == null || tEnd == null || tEnd <= t0) return null; // no placeable window → no block (never fabricate one)
    var code = opts.code && typeof opts.code === 'object' ? { manifestHash: opts.code.manifestHash, computeHash: opts.code.computeHash } : null;
    var contentId = opts.contentId != null ? opts.contentId : null;
    var evidence = {
      envelopeRef: null,
      envelopeReason: 'no acquisition envelope joins the PPG path — the capture-host envelope keys on the O2Ring .dat session_id; PpgDex reads the _PPG.txt stream',
      inputHash: contentId
    };
    if (evidence.inputHash == null) evidence.inputReason = 'contentId unavailable (SignalFrame not co-loaded, or no NN train)';
    var ha = r.hostAxis && r.hostAxis.ok ? r.hostAxis : null;
    var window = {
      startTMs: t0,
      endTMs: tEnd,
      clockDomain: 'device',
      /* API sweep F016 — the window names the record's own tier, as the export does elsewhere. No
         tier is null with a reason, never a borrowed 'device'. */
      timingSource: (r.hostAxis && r.hostAxis.timingSource) || null,
      spreadMs: ha && ha.spreadMs != null && isFinite(ha.spreadMs) ? ha.spreadMs : null
    };
    if (window.spreadMs == null)
      window.spreadReason = ha
        ? 'host axis present but published no spread'
        : typeof DexClock === 'undefined'
          ? 'no DexClock in this realm (clock.js not loaded) — the node-local axis measures no host spread'
          : 'no host axis on this input (single device clock, or hostAxis refused) — nothing to measure spread against';
    if (window.timingSource == null) window.timingSourceReason = 'no host axis on this input, so no timing tier was decided';
    if (windowNote) window.windowReason = windowNote;
    var quality = {
      n: r.nBeats != null ? r.nBeats : null,
      durationMin: r.durMin != null ? r.durMin : null,
      analyzablePct: r.analyzablePct != null ? r.analyzablePct : null,
      coveragePct: r.coveragePct != null ? r.coveragePct : null
    };
    /* #9465 defect 4 — this fell through to `Verity:ppg` for ANY non-Muse non-finger input, so a
       measurement block carried a provenance string naming an instrument nothing in the file had
       evidenced. `deviceIdentity` returns `unknown` where no evidence names one, and
       measurement-block.js only asks for the `device:stream` shape, which `unknown:ppg` keeps. */
    var channel = deviceIdentity(r).deviceKey + ':ppg';
    var mk = function (metricId, value) {
      if (value == null || typeof value !== 'number' || !isFinite(value)) return null; // unmeasured ⇒ no block
      var b = {
        metricId: metricId,
        value: value,
        window: window,
        sourceChannel: channel,
        code: code,
        evidence: evidence,
        basis: 'derived',
        quality: quality,
        uncertainty: null,
        uncertaintyReason: 'not estimated — this node carries no uncertainty model for whole-record HRV summaries (the device-PPI cross-check in `validation` is a comparison, not an interval)'
      };
      if (code == null)
        b.codeReason = 'no bundle identity: the caller passed no opts.code — a built page gives its data-manifest-hash and data-compute-hash, and the regen tool gives those of the shipped bundle';
      return b;
    };
    var out = {};
    var blocks = [
      ['hr', r.hr],
      ['rmssd', r.rmssd]
    ];
    var any = false;
    for (var i = 0; i < blocks.length; i++) {
      var b = mk(blocks[i][0], blocks[i][1]);
      if (b) {
        out[blocks[i][0]] = b;
        any = true;
      }
    }
    return any ? out : null;
  }

  // ═══ SIGNAL QUALITY — the shared table's second adopter (SIGNAL-QUALITY-TABLE-2026-11-14 §7) ═════
  /* THE SPINE, RESOLVED AT CALL TIME. Same discipline as `ecgdex-dsp.js`: a module-scope alias would
     oblige every realm that merely LOADS this file to carry `sq-table.js`, and the only caller is
     `ppgBuildNodeExport` below. A realm without the file throws here, by name, rather than
     disabling a published fact in silence. */
  function _sqSpine() {
    var S = typeof SQTable !== 'undefined' ? SQTable : undefined;
    if (!S) throw new Error('sq-table.js is absent from this realm, so no signal-quality fact can be computed here (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4)');
    return S;
  }
  function _sqCell(value, unit, reason, extra) {
    return _sqSpine().sqCell(value, unit, reason, extra);
  }
  function _sqLedgerRow(row, r, lanes) {
    return _sqSpine().sqLedgerRow(row, r, lanes);
  }
  function _ppgCaptureOrigin(name) {
    return _sqSpine().sqCaptureOrigin(name);
  }

  /* ── THIS NODE'S SIDECAR LANES (§3b) ─────────────────────────────────────────────────────────────
     One resolver per companion this node actually reads, because only this node knows which field of
     its own record carries the verdict. The spine holds what every node shares: the four states, the
     two absence reasons and the capture-origin override. */
  var _PPG_LANES = {
    ppgRuns: function (r, h) {
      var cc = r && r.pinnedCrossCheck;
      if (!cc)
        return h.vendor
          ? { state: 'not-applicable', reason: h.naWhy('_PPGRUNS.txt') }
          : {
              state: 'absent',
              reason: h.absentWhy('_PPGRUNS.txt', 'no held-value run of the optical stream is known — this is not a clean stream')
            };
      if (!cc.comparable)
        return {
          state: 'not-read',
          reason: 'the reader ran and the companion declared no parameters, so its rows cannot be held against this node’s own derivation'
        };
      return { state: 'read', reason: null };
    },
    ppgSeams: function (r, h) {
      var ss = r && r.seams;
      if (!ss || ss.reason === 'no-seam-sidecar')
        return h.vendor
          ? { state: 'not-applicable', reason: h.naWhy('_PPGSEAMS.txt') }
          : {
              state: 'absent',
              reason: h.absentWhy('_PPGSEAMS.txt', 'the seam count is unknown rather than zero')
            };
      if (ss.reason === 'seam-sidecar-unreadable')
        return {
          state: 'not-read',
          reason: 'the reader ran and could not read the file (no parameter line, no column header, no final line and no data row), so the seam count is unknown rather than zero: ' + ss.reason
        };
      if (ss.reason) return { state: 'not-read', reason: 'the reader ran and placed no row: ' + ss.reason };
      return { state: 'read', reason: null };
    },
    accRuns: function (r, h) {
      var acc = (r && r.accSidecar) || null;
      if (!acc || !acc.loaded)
        return {
          state: 'not-applicable',
          reason: 'this recording carries no motion companion, so no motion sidecar can apply to it'
        };
      if (acc.runsReason) return { state: 'not-read', reason: acc.runsReason };
      if (acc.runsRead) return { state: 'read', reason: null };
      if (h.vendor) return { state: 'not-applicable', reason: h.naWhy('_ACCRUNS.txt') };
      return {
        state: 'absent',
        reason: h.absentWhy('_ACCRUNS.txt', 'the held-value runs of the loaded motion companion are unknown')
      };
    }
  };

  /* THE SIDECAR LEDGER'S ROWS (§3b). The NAMES are a projection of the registry in
     `tools/sidecar-census.mjs`, never a second declaration of the set, and the `sidecar-census` gate
     reds when this list drops a name that registry carries. A row this node does not read says which
     of the two it is: `not-read` means the box writes the file for a capture of this kind and no
     reader stands here, and `not-applicable` means another device's capture writes it. */
  var _PPG_SIDECAR_LEDGER = [
    { key: 'PPGRUNS', file: '_PPGRUNS.txt', label: 'Signal gaps — optical', lane: 'ppgRuns' },
    { key: 'PPGSEAMS', file: '_PPGSEAMS.txt', label: 'Clock jumps — optical', lane: 'ppgSeams' },
    { key: 'ACCRUNS', file: '_ACCRUNS.txt', label: 'Signal gaps — motion', lane: 'accRuns' },
    {
      key: 'PPG2WRUNS',
      file: '_PPG2WRUNS.txt',
      label: 'Signal gaps — optical, 2nd stream',
      state: 'not-read',
      reason: 'the box writes it beside a second-wavelength optical stream, and this node ingests the 3-channel `_PPG.txt` only'
    },
    {
      key: 'ACCRAWRUNS',
      file: '_ACCRAWRUNS.txt',
      label: 'Signal gaps — motion, raw stream',
      state: 'not-read',
      reason: 'the box derives this spelling beside a raw motion stream, and this node’s picker pairs `_ACCRUNS.txt` with the motion companion it loads'
    },
    {
      key: 'ACCSEAMS',
      file: '_ACCSEAMS.txt',
      label: 'Clock jumps — motion',
      state: 'not-read',
      reason: 'the box writes it beside the motion stream and MotionDex reads it; this node has no motion-seam reader'
    },
    {
      key: 'ECGRUNS',
      file: '_ECGRUNS.txt',
      label: 'Signal gaps — ECG',
      state: 'not-applicable',
      reason: 'a chest ECG stream, which this node does not ingest'
    },
    {
      key: 'ECGSEAMS',
      file: '_ECGSEAMS.txt',
      label: 'Clock jumps — ECG',
      state: 'not-applicable',
      reason: 'a chest ECG stream, which this node does not ingest'
    },
    {
      key: 'HRSEAMS',
      file: '_HRSEAMS.txt',
      label: 'Clock jumps — heart rate',
      state: 'not-read',
      reason: 'this node ignores the device `_HR.txt` rows with a note on the page, so no seam reader stands for them'
    },
    {
      key: 'PPISEAMS',
      file: '_PPISEAMS.txt',
      label: 'Clock jumps — beat intervals',
      state: 'not-read',
      reason: 'this node reads the device interval rows for the referee and has no seam reader for them'
    },
    {
      key: 'RADIOCLOCK',
      file: '_RADIOCLOCK.csv',
      label: 'Radio clock log',
      state: 'not-read',
      reason: 'a parser stands in radio-clock.js, which this bundle does not inline, so no reader here reads this file'
    },
    {
      key: 'LINK',
      file: '_LINK.csv',
      label: 'Bluetooth link log',
      state: 'not-read',
      reason: 'one file per night, tied to no stream, and no node reads it'
    },
    {
      key: 'RTCLOG',
      file: '_RTCLOG.csv',
      label: 'Ring clock log',
      state: 'not-read',
      reason: 'the ring writes this clock journal beside the optical stream this node can ingest, and no reader stands here'
    },
    {
      key: 'OXYFRAME',
      file: '_OXYFRAME.txt',
      label: 'Ring contact log',
      state: 'not-read',
      reason: 'the ring writes this contact journal beside the optical stream this node can ingest, and no reader stands here'
    },
    {
      key: 'CLOCK',
      file: '_CLOCK.csv',
      label: 'Host clock log',
      state: 'not-read',
      reason: 'a night journal of what disciplined the host clock, and this node reads the host stamps of its own stream instead'
    },
    {
      key: 'PMDARRIVAL',
      file: '_PMDARRIVAL.csv',
      label: 'Packet arrival log',
      state: 'not-read',
      reason: 'a per-session log of the host arrival stamp of every packet of the streams this node ingests, and no reader stands here'
    },
    {
      key: 'CLOCKSYNC',
      file: 'CLOCKSYNC.csv',
      label: 'Device clock sync log',
      state: 'not-read',
      reason: 'a per-device log of each clock-sync event and its skew, and no reader stands here'
    },
    {
      key: 'PMDNEG',
      file: 'PMDNEG.csv',
      label: 'Stream rate agreement log',
      state: 'not-read',
      reason: 'the per-stream record of the rate the device agreed to, which this node could hold against the rate it measures, and no reader stands here'
    },
    {
      key: 'STARTS',
      file: 'STARTS.csv',
      label: 'Daemon start log',
      state: 'not-read',
      reason: 'a night journal of each daemon start, which binds to no stream'
    },
    {
      key: 'WORN',
      file: 'WORN.csv',
      label: 'Wear state log',
      state: 'not-read',
      reason: 'a per-device journal of the wear state, which binds to no stream'
    },
    {
      key: 'WEDGEFIRE',
      file: 'WEDGEFIRE.csv',
      label: 'Device wedge log',
      state: 'not-read',
      reason: 'a journal of each device the box found wedged, which binds to no stream'
    },
    {
      key: 'ADAPTERHCI',
      file: 'ADAPTERHCI.csv',
      label: 'Radio health log',
      state: 'not-read',
      reason: 'a per-radio health report, which binds to no stream'
    },
    {
      key: 'OXYLIFE',
      file: 'OXYLIFE.csv',
      label: 'Ring lifecycle log',
      state: 'not-read',
      reason: 'the ring writes this lifecycle journal beside the optical stream this node can ingest, and no reader stands here'
    },
    {
      key: 'SESSIONDETECT',
      file: 'SESSIONDETECT.csv',
      label: 'CPAP session detector log',
      state: 'not-applicable',
      reason: 'the CPAP shadow runner writes it, and this node ingests no CPAP stream'
    },
    {
      key: 'AS11CLOCK',
      file: 'AS11CLOCK.csv',
      label: 'CPAP device clock log',
      state: 'not-applicable',
      reason: 'the CPAP clock discipline writes it, and this node ingests no CPAP stream'
    }
  ];

  /* ── THE TEN FACTS, PER CHANNEL (§3) ─────────────────────────────────────────────────────────────
     One cell per fact per channel, and every cell that holds no number names the reason (§∅). The
     two channels are the two streams this node ingests: the optical waveform it analyses, and the
     motion companion it loads beside it. A fact this node does not compute for a channel says
     WHICH of the two it is — structural (this node scores quality through the optical beat series,
     so the motion stream has no score of its own) or absent input (no companion arrived). */
  function ppgSignalQuality(r) {
    var org = (r && r.captureOrigin) || _ppgCaptureOrigin((r && r.fname) || '');
    var rr = r && r.captureOrigin ? r : Object.assign({}, r, { captureOrigin: org });
    var ch = typeof r.channel === 'number' ? r.channel : null;
    var sets = Array.isArray(r.pinnedSpanSets) ? r.pinnedSpanSets : null;
    var set = sets && ch != null ? sets[ch] || null : null;
    var n = typeof r.n === 'number' && r.n > 0 ? r.n : null;
    var score = r.channelScores && ch != null ? r.channelScores[ch] || null : null;
    var va = r.validation || null;
    var ha = r.hostAxis && r.hostAxis.ok ? r.hostAxis : null;
    var haDrawn = ha ? (ha.drawn != null ? ha.drawn : ha.deviceDrawn) : null;
    var mo = r.motion && r.motion.hasData ? r.motion : null;
    var moEv = r.hrvConfidence && r.hrvConfidence.evidence ? r.hrvConfidence.evidence : null;
    var NO_DRIFT = 'no-walk: this node builds no per-window rate walk over the night, so it measures no drift against a §3d reference — the axis rate beside it is the whole-record figure';
    var NO_MAINS = 'not-measured: this node notches the mains rate out of the waveform and measures no mains-against-in-band ratio';
    var NO_MOTION = 'no-input: no motion companion reached this node with this recording';

    /* ── WHICH ABSENCES DRAW A CARD (owner ruling 2026-11-27, in chat; board #9467) ────────────────
       The spine draws a `failed` cell with its reason and drops a `not-applicable` one, while the
       export keeps `null`, the reason and the state for both (§∅). `NA` marks a fact that cannot
       exist on this node whatever the drop carried: the two facts this node computes for no channel
       (the night-drift walk and the mains ratio) and the motion stream's own score, rate, reference
       and spectral measures, which stay absent when a companion DOES arrive. `moNa` marks the two
       motion cells whose input IS the companion — no companion, no fact; a companion with no epoch
       walk placed over it is a measurement that failed, and that card still draws.

       ⚠ IT IS KEYED ON THE SAME GUARD AS THE VALUE, never on the companion alone. The motion share is
       a ratio of the OPTICAL epochs, so it reads a finite 0 with no companion in the drop, and
       `sqCell` throws on a finite value declared not-applicable. A number that exists is measured.
       Whether that 0 should be a 0 at all is a §∅ question about the share itself, and this unit
       does not decide it. */
    var NA = { state: 'not-applicable' };
    var moNa = function (v) {
      return typeof v === 'number' && isFinite(v) ? null : mo ? null : 'not-applicable';
    };

    /* THE HELD RUNS, SPLIT BY RULE. `rule: 'pinned'` is a run sitting on a detected rail and
       `'stuck'` is a constant run at any other value, so the flat share counts BOTH and the rail
       census counts the first alone. A span set with no spans is a measured zero; no span set at
       all is unknown, and the two take different cells below. */
    var flatN = null,
      pinN = null,
      stuckN = null;
    if (set && Array.isArray(set.spans)) {
      flatN = 0;
      pinN = 0;
      stuckN = 0;
      for (var i = 0; i < set.spans.length; i++) {
        var sp = set.spans[i];
        var sn = sp && typeof sp.n === 'number' && isFinite(sp.n) ? sp.n : 0;
        flatN += sn;
        if (sp && sp.rule === 'pinned') pinN += sn;
        else stuckN += sn;
      }
    }
    var NO_SPANS = 'no-census: this node derived no held-run span set for the reference channel, so the share is unknown rather than zero';
    var ppgFlat = _sqCell(flatN != null && n ? (100 * flatN) / n : NaN, '% of samples', flatN == null ? NO_SPANS : 'the record published no sample count, so a share of it cannot be formed', {
      samples: flatN,
      pinnedSamples: pinN,
      stuckSamples: stuckN,
      spans: set && Array.isArray(set.spans) ? set.spans.length : null,
      of: n,
      channel: ch
    });
    var ppgRail = _sqCell(pinN != null ? pinN : NaN, 'samples at the rail', NO_SPANS, {
      railLo: set ? (set.lo != null ? set.lo : null) : null,
      railHi: set ? (set.hi != null ? set.hi : null) : null,
      railUnit: 'the rail VALUES of the reference channel, in the stream’s own counts — the census beside them counts samples, not values',
      of: n,
      channel: ch
    });

    /* THE AXIS RATE (Clock Contract §7). A rate exists only when the host column is a SECOND clock:
       a drawn column cannot disagree with the device about a rate, so that case is an absence with
       its own reason rather than a 0 ppm. */
    var ppgTiming = _sqCell(
      ha && haDrawn === false && typeof ha.ppm === 'number' ? ha.ppm : NaN,
      'ppm of the device rate against the host axis',
      !ha
        ? 'no-axis: no host-disciplined axis was built for this recording, so the two clocks were never held against each other'
        : haDrawn !== false
          ? ha.inertReason || 'not-independent: the host column is not a second clock, so no device-against-host rate exists to measure'
          : ha.ppmReason || 'the axis published no rate and named no reason',
      {
        anchors: ha && ha.anchors != null ? ha.anchors : null,
        spanMs: ha && typeof ha.spanMs === 'number' ? ha.spanMs : null,
        independent: ha && ha.independent != null ? ha.independent === true : null,
        drawn: haDrawn,
        maxStepMs: ha && typeof ha.maxStepMs === 'number' ? ha.maxStepMs : null
      }
    );

    /* THE REFERENCE Δ. The referee is the device's own interval series, when one arrived: the
       Verity's `_PPI.txt` or the ring's in-band beat markers. Each failing state names itself —
       no file, an empty file, and too few intervals are three different absences. */
    var ppgRef = _sqCell(
      va && va.usable && typeof va.meanAbsDevMs === 'number' ? va.meanAbsDevMs : NaN,
      'ms between the mean self interval and the mean device interval',
      !va || !va.hasData
        ? va && va.filePresent
          ? 'empty-reference: a device interval file reached this node and carried no interval row'
          : 'no-reference: no device interval series reached this node, so no second instrument can be held against its own'
        : va.usable
          ? 'the referee ran and published no offset'
          : 'under-powered: the two interval trains are too short to compare (' + (va.source || 'unnamed source') + ')',
      {
        source: va ? va.source || null : null,
        nSelf: va && va.nSelf != null ? va.nSelf : null,
        nDevice: va && va.nDevice != null ? va.nDevice : null,
        selfMean: va && va.selfMean != null ? va.selfMean : null,
        devMean: va && va.devMean != null ? va.devMean : null
      }
    );

    /* WHAT THE COMPANION CHANGES, declared from this node's own call graph rather than measured
       here: `crossCheckPinned` merges the companion's rows into the pinned span sets, which the two
       census cells above read. The pilot's four-way run measured ECGDex's own facts and says
       nothing about these, so the undetermined list stays named instead of being written as
       `unchanged` (§∅ — a fact nobody measured is not a fact). */
    var ppgSidecarEffect = {
      changed: ['flatline', 'rail'],
      unchanged: ['timing', 'drift', 'mains', 'epochs'],
      undetermined: ['coverage', 'nodeSqi', 'snr', 'reference'],
      how: 'the companion’s rows merge into the pinned span sets, so both census cells count the writer’s held runs beside this node’s own; the four unchanged facts are computed from the stream or its clocks before any companion is read',
      undeterminedReason:
        'the span sets also reach the beat rejection, so a companion can move the beat population these four read; no four-way run of one recording has measured which of them moves here',
      population:
        'the call graph of this node, read fact by fact: the ECGDex pilot measured ITS own facts over one synthetic recording run four times (2026-11-15), and no run of this node has been diffed before and after its companion yet',
      measuredOn: null
    };

    return {
      epochSec: _PPG_EPOCH_SEC,
      channels: {
        ppg: {
          stream: 'optical:ppg',
          scopeNote: 'Every cell of this column describes the reference channel this node picked for the analysis, named beside it — not the three-channel consensus and not the whole file.',
          inputNote: null,
          nodeSqi: _sqCell(typeof r.meanSQI === 'number' ? r.meanSQI : NaN, 'mean per-beat score, 0 to 1', r.meanSQIReason || 'this node published no mean score and named no reason', {
            beats: typeof r.nBeats === 'number' ? r.nBeats : null,
            // S2 · the cause beside the count, where the count is 0 and a reader needs the state.
            ...(r.nBeatsReason ? { beatsReason: r.nBeatsReason } : {}),
            channel: ch
          }),
          /* PG-4 · THIS CELL HAD TWO CENSUSES BESIDE IT AND READ NEITHER. Its unit is the envelope,
             and it read `coverage.coveragePct` alone — the SEGMENT census, which segments on `relSec`
             steps and so refuses whenever rows are present through a loss. On the record C1 measured,
             this cell said `no-census` while the rail census in the next cell reported 16500 of 33000
             samples absent. The rail-census envelope share (`r.coveragePct`) is now computed for every
             record, so the cell falls back to it and NAMES WHICH BASIS it used. The segment census
             stays first: it measures a real wall-clock gap, which the rail census cannot see. */
          coverage: (function () {
            var segPct = r.coverage && typeof r.coverage.coveragePct === 'number' ? r.coverage.coveragePct : null;
            var envPct = typeof r.coveragePct === 'number' ? r.coveragePct : null;
            return _sqCell(
              segPct != null ? segPct : envPct != null ? envPct : NaN,
              /* The census runs over the samples that were analysed. After an edge-settle cut that is
                 not the recorded envelope, so the unit names the span it measured. */
              r.settle && r.settle.applied ? '% of the analysed span (the edge-settle cut is outside it)' : '% of the recorded envelope',
              r.coveragePctReason || 'no-census: this recording carries neither a segment census nor a rail census, so the covered share of its envelope is unknown',
              {
                basis: segPct != null ? 'segment-census' : envPct != null ? 'rail-census' : null,
                segments: r.coverage && Array.isArray(r.coverage.segments) ? r.coverage.segments.length : null,
                durSec: typeof r.durSec === 'number' ? r.durSec : null,
                samplesAbsent: typeof r.coverageAbsentSamples === 'number' ? r.coverageAbsentSamples : null,
                ofSamples: typeof r.coverageOfSamples === 'number' ? r.coverageOfSamples : null
              }
            );
          })(),
          epochs: _sqCell(Array.isArray(r.epochs) ? r.epochs.length : NaN, 'windows', 'no-walk: this analysis placed no epoch walk over the record', { longRecord: r.longRec === true }),
          timing: ppgTiming,
          drift: _sqCell(NaN, 'ppm of the night rate against a named reference', NO_DRIFT, NA),
          reference: ppgRef,
          flatline: ppgFlat,
          rail: ppgRail,
          snr: _sqCell(
            score && typeof score.snr === 'number' ? score.snr : NaN,
            'ratio of in-band to out-of-band power',
            score ? 'the channel scorer placed no ratio for the reference channel' : r.channelReason || 'no-score: no channel carried a scoreable window, so no channel was ranked',
            {
              windows: score && score.nWindows != null ? score.nWindows : null,
              winSec: score && score.winSec != null ? score.winSec : null,
              channel: ch,
              scale: 'a power RATIO, not dB — this node never converts it'
            }
          ),
          mains: _sqCell(NaN, 'ratio of mains-band to in-band power', NO_MAINS, NA),
          sidecarEffect: ppgSidecarEffect
        },
        acc: {
          stream: 'optical:acc',
          /* THE MOTION STREAM IS NOT A SECOND WAVEFORM, and seven of its ten cells would read as if
             it were. This node places the motion samples against the optical start and scores
             quality through the optical beat series, so the stream has no score, no rate, no
             reference and no spectral measure OF ITS OWN — and each stays absent when a companion
             DOES arrive. The structural reason therefore stands whatever the drop carried, and only
             the two cells a companion really fills carry the input-dependent one. */
          scopeNote:
            'This node reads the motion companion to grade the optical beats, so the column carries the population it placed and the rate it read — never a quality score of the motion stream itself.',
          inputNote: mo ? null : NO_MOTION,
          nodeSqi: _sqCell(NaN, 'mean per-beat score, 0 to 1', 'no-score: this node scores quality through the optical beat series, so it computes none for the motion stream', NA),
          coverage: _sqCell(
            moEv && typeof moEv.motionEpochs === 'number' && typeof moEv.epochs === 'number' && moEv.epochs > 0 ? (100 * moEv.motionEpochs) / moEv.epochs : NaN,
            '% of the placed epochs with a known motion value',
            mo ? 'no-walk: no epoch walk was placed, so there is no population to measure the motion against' : NO_MOTION,
            {
              epochsWithMotion: moEv ? moEv.motionEpochs : null,
              epochs: moEv ? moEv.epochs : null,
              rows: mo && mo.nAcc != null ? mo.nAcc : null,
              state: moNa(moEv && typeof moEv.motionEpochs === 'number' && typeof moEv.epochs === 'number' && moEv.epochs > 0 ? (100 * moEv.motionEpochs) / moEv.epochs : null)
            }
          ),
          epochs: _sqCell(mo && Array.isArray(mo.perWindow) ? mo.perWindow.length : NaN, 'windows', mo ? 'no-walk: the motion analysis placed no window' : NO_MOTION, {
            rateHz: mo && mo.accFs != null ? mo.accFs : null,
            state: moNa(mo && Array.isArray(mo.perWindow) ? mo.perWindow.length : null)
          }),
          timing: _sqCell(
            NaN,
            'ppm of the device rate against the host axis',
            'no-axis: this node builds no host-disciplined axis for the motion companion, so no device-against-host rate exists for it',
            { rateHz: mo && mo.accFs != null ? mo.accFs : null, state: 'not-applicable' }
          ),
          drift: _sqCell(NaN, 'ppm of the night rate against a named reference', NO_DRIFT, NA),
          reference: _sqCell(NaN, 'ms against a second instrument', 'no-reference: no second motion instrument reaches this node, so nothing can be held against this stream', NA),
          flatline: _sqCell(
            NaN,
            '% of samples',
            'no-census: the motion companion’s held runs reach this node as the sidecar state in the ledger below, and this node counts no flat share over the samples themselves',
            NA
          ),
          rail: _sqCell(NaN, 'samples at the rail', 'no-census: this node runs no rail detection over the motion stream, and no declared full-scale range reaches it', NA),
          snr: _sqCell(NaN, 'ratio of in-band to out-of-band power', 'not-measured: this node computes no in-band ratio for the motion stream', NA),
          mains: _sqCell(NaN, 'ratio of mains-band to in-band power', NO_MAINS, NA),
          sidecarEffect: {
            changed: [],
            unchanged: ['coverage', 'epochs', 'timing', 'drift', 'reference', 'flatline', 'rail', 'snr', 'mains', 'nodeSqi'],
            how: 'the motion companion’s own run census reaches the ledger row below and no cell of this column, so every cell’s before value and after value are one number',
            population:
              'the call graph of this column, read cell by cell: the claim is structural rather than measured, because no cell here reads `accSidecar` and the ledger row below reads it instead',
            measuredOn: null
          }
        }
      },
      sidecars: _PPG_SIDECAR_LEDGER.map(function (row) {
        const led = _sqLedgerRow(row, rr, _PPG_LANES);
        /* A `read` row carries no reason, and the page draws its label. So the count of the rows that
           named no span goes in the label. */
        const bad = row.lane === 'accRuns' && led.state === 'read' ? rr.accSidecar.runsMalformed : null;
        if (bad) led.label += ' (' + bad + ' malformed row(s) skipped, so their gaps are not removed)';
        return led;
      })
    };
  }

  /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────
     One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
     carries the field list and the null discipline). PpgDex owns the lattice this builder's derivation was taken from
     (`:1709`), so it passes its own `timingSource` and the builder validates it. `|| []` keeps
     "looked, found no resync" apart from "does not look" — the key is written only when non-empty.
     Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
     nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
     load-order bug and the export-parity group reds on it rather than letting it pass. */
  function ppgTimingBlock(r) {
    const block =
      typeof DexExport !== 'undefined' && DexExport && DexExport.timingBlock
        ? // This node's seam instrument IS its counter-step detector (`clockResyncs` entries
          // carry `deviceStepMs`), so one array answers both counts — asserted here, not assumed
          // by the shared builder.
          DexExport.timingBlock({
            hostAxis: r.hostAxis,
            timingSource: r.timingSource,
            drawn: r.axisDrawn,
            /* ∅ A result with `clockResyncsReason` did not scan, so both counts are null and the
             reason travels. The shared builder has no reason field for `resyncs`, and it names
             'device-only' for a result with no axis. Both limits are in the unit report. */
            resyncs: r.clockResyncsReason ? null : r.clockResyncs || [],
            seams: r.clockResyncsReason ? null : r.clockResyncs || [],
            seamsReason: r.clockResyncsReason || undefined,
            /* The rate, from the node that owns it. `fsRateApplied` is this node's own flag
             rather than `hostAxis.rateApplied`, because the refusal branch of that projection
             never carried the field and a missing key would read as "nobody said". */
            rate: r.fs,
            rateRaw: r.fsRaw,
            rateApplied: r.fsRateApplied,
            rateReason: r.fsRateReason
          })
        : null;
    /* The shared block states why an axis REFUSED, and a stepped axis holds, so its empty `ppm` had no
       reason there. This node made it empty, and this node names the cause. Skipped where the rate
       clause already carries the same sentence. */
    const ax = r.hostAxis;
    const why = ax && ax.deviceDrawn === false ? ax.ppmReason || ax.spanPpmReason : null;
    if (block && why && !(block.reason && block.reason.includes(why))) block.reason = block.reason ? block.reason + '; ' + why : why;
    return block;
  }
  function ppgBuildNodeExport(r, opts) {
    opts = opts || {};
    const _siteFields = ppgSiteFields(r);
    /* Row `2026-11-29-the-ppgdex-node-export-names-no-device-while-its-sibling-does`: the summary
       builder named the instrument through this helper and THIS builder named nothing, so a
       node-export consumer could learn the device only from the `fname` the scrub drops. One call per
       export, as the summary builder does it — two calls can be handed two records. */
    const _devIdent = deviceIdentity(r);
    // EXPORT-IDENTITY §2.1: computed ONCE here and shared by recording.contentId and the measurement
    // blocks' evidence.inputHash — one content address, two readers, no drift between them.
    var _contentId =
      typeof SignalFrame !== 'undefined' && SignalFrame && SignalFrame.computeContentId && r.nn && r.nn.length
        ? SignalFrame.computeContentId({ signalType: 'ppg', kind: 'intervals', intervals: r.nn, t0Ms: r.t0Ms != null ? r.t0Ms : null, usable: true })
        : null;
    // PPGDEX-FOLLOWUPS §3: preserve the per-event sqi axis (R7 — "SQI rides ALONGSIDE conf", a SEPARATE
    // quality axis, not folded into conf). buildEvents stamps sqi on EVERY event (a number for the per-beat-
    // quality impulses e.g. motion_artifact_segment via sqiAt(); null where it doesn't apply). The old
    // explicit field-list here DROPPED sqi, so the PpgDex node-export silently diverged from ECGDex (whose
    // ecgBuildNodeExport copies all keys → its export carries sqi). Carry it through so the sqi round-trip is
    // REAL and fleet-consistent. 0-event exports (e.g. the equiv fixture) are byte-identical (empty array).
    var events = (r.events || []).map(function (e) {
      return { t: e.t, tMs: e.tMs, impulse: e.impulse, node: e.node, conf: e.conf, sqi: e.sqi !== undefined ? e.sqi : null, meta: e.meta };
    });
    // Chronological order is part of the export contract, enforced at the boundary where the
    // contract applies — buildEvents already sorts, but an app-supplied r.events reaches here too.
    // Clock Contract §6: a `t`-only consumer rebuilds tMs by rolling the wall-clock string forward
    // MONOTONICALLY, so one backwards step costs a full day for that event and every one after it.
    // Stable, nulls last (a stampless export keeps its emission order).
    events.sort(function (a, b) {
      return a.tMs == null ? 1 : b.tMs == null ? -1 : a.tMs - b.tMs;
    });
    var out = {
      // DEEP-AUDIT-2026-07-11 §16: NORMALIZE the stamp to the contract shape {version, hash}. Passing
      // opts.kernel through raw exported the DexKernel object itself ({K, VERSION, HASH}), and the
      // Integrator reads the lowercase keys — so this node always audited as kernel 'missing'.
      kernel: opts.kernel
        ? { version: (opts.kernel.version != null ? opts.kernel.version : opts.kernel.VERSION) || null, hash: (opts.kernel.hash != null ? opts.kernel.hash : opts.kernel.HASH) || null }
        : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.1', // 2.1 — the MINOR bump lands with the `measurement` block (docs/EXPORT-SHAPES.md); OxyDex and ECGDex bumped first.
        node: 'PpgDex',
        nodeVersion: '1.0',
        bus: 'ganglior',
        generated: opts.generated || new Date().toISOString(),
        provenance: opts.provenance || null,
        doc: 'PpgDex PPG-derived events → Ganglior bus. t/tMs = floating wall-clock ms (UTC getters). null = unknown, never fabricated.'
      },
      // EXPORT-IDENTITY §2.1 / -FOLLOWUPS-II §1: identity-free contentId, single-sourced in this
      // shared builder (both app exportGanglior + headless compute reach it). Folds the NN beat series.
      recording: {
        source: 'ppg',
        contentId: _contentId,
        startEpochMs: r.t0Ms != null ? r.t0Ms : null,
        ...settleExportKeys(r),
        ...filePartsKeys(r),
        /* NODE-EXPORT-DURATION-SEMANTICS §3 — where the recording ENDS on the clock, beside how much
           signal it holds. `integrator-dsp normalizeFile` already prefers `endEpochMs` over every
           duration key, so this is additive: a node that gains it is honoured immediately, a node that
           has not gained it behaves exactly as today. Measured reason it is not redundant with
           `t0 + durSec` here: on the gappiest O2Ring night in the capture corpus that sum lands 6.6 min
           SHORT of the last stamp (1.0 min on the next, ~0 on contiguous nights) — PpgDex's gap-filled
           grid does not recover all lost time, so the shortfall scales with gap burden. */
        endEpochMs: r.endEpochMs != null ? r.endEpochMs : null,
        // Declare the recording LENGTH so the Integrator can place a real window on this leg. The
        // identical key and the identical reason already sit in ecgdex-dsp.js — the fix was applied
        // to ECG and never to PPG, and the two build their `recording` block the same way.
        // Without a duration key, integrator-dsp adaptEnvelopeNode derives endMs from the LAST EVENT
        // only, so an event-sparse PPG segment collapses to a zero-length window at t0Ms and is
        // excluded from the fold's overlap intersection — the leg is dropped even though its raw PPG
        // genuinely overlapped the other nodes. Measured over the 2026-07-16..24 fold, PpgDex was the
        // one node of three carrying NO duration at all (ECGDex durSec, OxyDex durationMin, PpgDex
        // neither), so its window depended entirely on having events to bound it.
        // `durSec` is the key the adapter already honors generically (DEEP-AUDIT-II §7.6) — additive
        // and back-compat, exactly as it was for ECGDex.
        durSec: _recordedDurSec(r) != null && isFinite(_recordedDurSec(r)) ? _recordedDurSec(r) : null,
        sessions: 1,
        events: events.length,
        /* The instrument, on the SAME evidence the site rides on: the optical layout the DSP read,
           the ring's own raw file, or a file name that names the strap. `deviceIdentity` answers null
           with a reason where no branch holds evidence, so an unnamed device exports as UNKNOWN and
           never as a default name (§∅). `deviceKey` stays OUT: the privacy policy scrubs an
           identifier from an export (`dex-export.js`), and this key is published output. */
        device: _devIdent.device,
        deviceReason: _devIdent.deviceReason,
        // Optical site (OXYDEX-PULSE-RESOURCING §Phase 2): 'finger' = O2Ring single-channel pleth,
        // 'wrist' = Polar Verity. The Integrator needs it to identify the O2Ring's OWN waveform leg
        // for the finger-waveform-vs-ring-1 Hz-pulse cross-check (a self-check, not cross-device).
        site: _siteFields.site,
        /* 'device-default' = inferred from the optical layout, NOT observed. On this deployment the
           Verity is ankle-worn and defaults to 'wrist', so a morphology tier justified by wrist
           literature is unearned wherever this reads 'device-default'. A null site carries a null
           source and a reason: nothing was read, so nothing is asserted. */
        siteSource: _siteFields.siteSource,
        siteReason: _siteFields.siteReason,
        timing: ppgTimingBlock(r)
      },
      ganglior_events: events,
      reserved: { doc: 'Awaiting other fleet nodes; null until available.' },
      // MEASUREMENT-PROVENANCE-ROADMAP §12 — the third emitter. On BOTH light and rich (the block adds
      // lineage, not a rich payload). null ⇒ either no placeable window/metric, or a clock seam — the
      // seam case is NAMED below, never silent (§∅ 2026-09-17: a discontinuity refuses).
      measurement: ppgBuildMeasurementBlocks(r, { code: opts.code, contentId: _contentId })
    };
    if (out.measurement == null && r.clockSeam === true)
      /* BOTH INSTRUMENTS ARE NAMED, because either can be the one that fired. A seam the box recorded
         and this parse did not see left `clockResyncs` empty, and the old text then read
         '0 capture-side resync(s)' — a refusal whose stated cause is zero events (§∅: a reason names
         the real state). */
      out.measurementReason =
        'clock-seam: ' +
        (r.clockResyncs ? r.clockResyncs.length : 0) +
        ' capture-side resync(s) and ' +
        (r.recordedSeamSamples ? r.recordedSeamSamples.length : 0) +
        ' box-recorded seam(s) placed in this recording — the NN train spans two clocks, so no whole-record number describes one continuous stretch of signal; no measurement block is emitted over a discontinuity (§∅ owner ruling 2026-09-17)';
    /* SPARSE COVERAGE — INTEGRATOR-GAP-AWARE-OVERLAP part 2. `durSec` above is the ENVELOPE this node
       records over; it does not say where inside that envelope the signal is. The Verity is the
       fleet's most fragmented stream — 24 segments in one night against the H10's 3 — and its envelope
       was feeding `apnea.overlapHours` as if it were continuous. Assigned conditionally so a clean
       export stays byte-identical (see the identical note in ecgdex-dsp). */
    if (r.coverage) out.recording.coverage = r.coverage;
    /* WHETHER THE SEAM SIDECAR WAS READ AT ALL — UNCONDITIONALLY, the one annotation every PPG
       recording now carries. Owner ruling 2026-11-05: a night with no seam sidecar reads seams
       UNKNOWN, never zero seams. `coverage` above and `clockResyncs` below are assigned
       conditionally precisely so a clean export's bytes do not move; this key moves them BY ORDER,
       because an export silent about the channel is exactly what the ruling refuses. The six PpgDex
       fixtures were regenerated with it. A measured zero carries NO reason and an absence carries
       `no-seam-sidecar`: the consumer that cannot tell them apart reads an unread sidecar as a clean
       night. Key names mirror `ecgdex-dsp.js` so the folded corpus needs no translation table. */
    var seamAnn = r && r.seams && typeof r.seams === 'object' ? r.seams : { deviceAxis: null, seams: null, examined: null, placed: null, unplaced: null, boundMs: null, reason: 'no-seam-sidecar' };
    out.recording.validity = Object.assign({}, out.recording.validity, {
      seams: seamAnn.seams,
      seamsExamined: seamAnn.examined,
      seamsPlaced: seamAnn.placed,
      seamsUnplaced: seamAnn.unplaced,
      seamsBoundMs: seamAnn.boundMs,
      seamsDeviceAxis: seamAnn.deviceAxis,
      seamsReason: seamAnn.reason
    });
    /* …AND WHICH STREAM THE FILE ITSELF DECLARED, when that is not this one. Assigned
       CONDITIONALLY, like `coverage` and `clockResyncs` above, so a clean export's bytes do not
       move: the owner's ruling asks that the CHANNEL be stated unconditionally, which `seams` and
       `seamsReason` already do. This key is the diagnostic beside the reason — without it a reader
       of `seam-foreign-stream` cannot tell WHICH companion arrived, and the count it would have
       inferred belongs to another stream (∅). */
    if (seamAnn.sidecarStream != null) out.recording.validity.seamsSidecarStream = seamAnn.sidecarStream;

    /* THE CLOCK SEAM, WHERE THE CORPUS COULD NOT SEE IT. `clockSeam` and `clockResyncs` have sat on
       the internal result since the §∅ ruling of 2026-09-17, and this builder published neither — so a
       reader of the folded nights can bound the step count from `recording.hostAxis.maxStepMs` and can
       never MEASURE it. Both clocks tick through a dropout and only a real step makes them disagree,
       which is why MotionDex's census over 1278 `_ACC` files read 137 dropouts against 3 resyncs.
       Scanned 2026-10-25 over `uploads/trio`: the field appears in 0 of 173 PPG exports and 5 of 5
       ECGDex ones, the rail that carries `clock.js`. Field set and the no-null-key discipline mirror
       `ecgdex-dsp.js`, so a night without a seam keeps today's bytes and no clean fixture moves.
       Entries are `{ idx, deviceStepMs, phoneDeltaMs }`: PpgDex anchors nothing past a seam, so it
       publishes no `atRelMs` or `hostOffsetMs`, and a null `phoneDeltaMs` reads as an unmeasured gap
       rather than as zero. NO SEPARATE BOOLEAN — the node's own verdict is
       `!!(clockResyncs && clockResyncs.length)`, so the array carries it and a second key would be a
       second source of truth. Row `2026-10-25-the-ring-seam-verdict-never-reaches-a-folded-artifact`. */
    if (Array.isArray(r.clockResyncs) && r.clockResyncs.length)
      out.recording.clockResyncs = r.clockResyncs.map(function (c) {
        return {
          idx: c.idx,
          deviceStepMs: c.deviceStepMs,
          phoneDeltaMs: c.phoneDeltaMs == null ? null : c.phoneDeltaMs
        };
      });
    /* THE SEGMENTATION, WHERE THE CORPUS COULD NOT SEE IT EITHER. Scanned 2026-10-28 over
       `uploads/trio`: `offsetSegments` appears in 0 of 173 committed PPG exports, on both rails, and
       the folded corpus therefore cannot distinguish a per-segment axis from a single-rate one. It is
       not that no night segmented, and the two ends of that blindness DISAGREE. 2026-08-24's Verity
       rail re-folds byte-identically at the parent of the per-segment commit and MOVES at it. That
       commit removes ONE code line, and its replacement differs only where `multiSeg` is true, so the
       gate was open on that night. Re-folding the same night from the same corpus root today publishes
       NO `offsetSegments` — nor does any of the eight moved nights, on either rail (measured
       2026-10-28). Something after that commit changed the anchor series or the merged input, and no
       artifact of either state can say which. That is the loss this field repairs.
       Present only when the stream produced more than one segment, so a single-segment night keeps
       today's bytes and no clean fixture moves (the `clockResyncs` discipline one block up). Each entry carries its own anchor
       count and span beside its `ppm`, per Clock Contract §7, and `rateReason` names the test that
       refused a rate rather than leaving a caveat somewhere else. */
    if (Array.isArray(r.offsetSegments) && r.offsetSegments.length)
      out.recording.offsetSegments = r.offsetSegments.map(function (s) {
        return {
          fromDevMs: s.fromDevMs,
          toDevMs: s.toDevMs,
          anchors: s.anchors,
          spanS: s.spanS,
          flatOffsetMs: s.flatOffsetMs,
          residualRmsMs: s.residualRmsMs,
          jitterMs: s.jitterMs,
          /* 🔴 F1 (item 311) · the whitelist drops what it does not name, so the estimator names and
             the shared instrument's own answer leave the node only because they sit here. A `ppm`
             with no estimator beside it is the shape §🔒.7 forbids. */
          ppmEstimator: s.ppmEstimator == null ? null : s.ppmEstimator,
          ppm: s.ppm == null ? null : s.ppm,
          axisPpm: s.axisPpm == null ? null : s.axisPpm,
          axisPpmEstimator: s.axisPpmEstimator == null ? null : s.axisPpmEstimator,
          axisAnchors: s.axisAnchors == null ? null : s.axisAnchors,
          axisPpmReason: s.axisPpmReason == null ? null : s.axisPpmReason,
          rate: s.rate,
          rateReason: s.rateReason == null ? null : s.rateReason,
          offsetAppliedMs: s.offsetAppliedMs == null ? null : s.offsetAppliedMs,
          absentRows: s.absentRows == null ? null : s.absentRows,
          absentReason: s.absentReason == null ? null : s.absentReason
        };
      });
    /* SELF vs FIRMWARE — ON THE INTEGRATOR-FACING SURFACE. This is a DEFECT FIX, not a new feature:
       `validation` (with its `stability` leg) was added to `ppgdex-app.js buildV2` and the Integrator's
       `readDetectorStability()` was written to read `nodeExport.validation.stability` — but `buildV2` is
       the AI-readable export, NOT what `buildNodeExport` emits. A real `ganglior.node-export` carries
       apnea · ganglior_events · hrv · kernel · quality · recording · reserved · schema · timeseries and
       nothing else, so the reader returned null on every genuine export. Its unit tests passed because
       they construct the export shape BY HAND — they proved the reader worked, never that anything fed
       it. The gate could not catch it either: the equivalence legs re-run `buildNodeExport`, so a field
       added to `buildV2` is outside what they examine.
       Attached only when usable, for the same reason as the sibling above — a `validation: null` key is
       still a changed export shape, and no committed fixture reaches `usable`. */
    if (r.validation && r.validation.usable) {
      const _v = r.validation;
      out.validation = {
        source: _v.source,
        beatsCompared: _v.nSelf,
        nDevice: _v.nDevice,
        dMeanPct: _v.dMean,
        dRMSSDPct: _v.dRMSSD,
        dSDNNPct: _v.dSDNN,
        devEctopyCorrected: _v.devEctopyCorrected,
        devRawRMSSD: _v.devRawRMSSD,
        deviceAgreementPct: _v.deviceAgreementPct,
        /* The field `readDetectorStability()` actually consumes. `slope` is load-bearing: -1 means the
           disagreement is jitter that averages away, so a SUSTAINED divergence is a real fault; 0 would
           be a floor no averaging removes. Present only for the marker source, where both detectors sit
           on one axis — see the DSP note on why a `_PPI.txt` cannot supply this. */
        stability: _v.stability
          ? {
              slope: _v.stability.slope,
              slopeSE: _v.stability.slopeSE,
              nTau: _v.stability.nTau,
              noise: _v.stability.noise,
              candidates: _v.stability.candidates,
              meaning: _v.stability.meaning,
              beatsPaired: _v.stability.nPaired,
              tau0Sec: _v.stability.tau0Sec,
              atShortestMs: _v.stability.atShortestMs,
              atLongestMs: _v.stability.atLongestMs,
              atShortestPpm: _v.stability.atShortestPpm,
              atLongestPpm: _v.stability.atLongestPpm,
              tauMaxSec: _v.stability.tauMaxSec,
              optimalTauSec: _v.stability.optimalTauSec,
              /* THE CURVE (residue 2026-09-21-adev-curve-not-exported-by-either-node). The DSP has
                 computed it all along; the EXPORT dropped it, so every reader got projections —
                 `optimalTauSec` and `atLongest*` cannot show WHERE the floor sits or whether the
                 slope was fitted across a KNEE, and §7's point is that the slope names the mechanism.
                 Republished as `{tauSec, adevPpm, n}`: `adev` here is ms/s (phase in ms over τ in
                 seconds), so ×1000 is ppm — the same unit as `atShortestPpm`, and never the `…Ms`
                 misnomer the block above is stuck with. `n` is the term count at that τ, so a reader
                 can see the estimate widen as τ grows. Octave ladder ⇒ ≤ ~20 points. */
              curve: (_v.stability.curve || []).map((pt) => ({ tauSec: pt.tau, adevPpm: pt.adev * 1000, n: pt.n })),
              /* KEPT, with corrected text rather than deleted: a consumer may key on its presence, and
                 removing a published field is a contract change for a string that only needed to stop
                 lying. Before 2026-08-16 it warned that the label was unreliable near a boundary;
                 `noise` is now null there instead, so the warning has become a description. */
              knownLimitation:
                'noise is null when a category boundary (±0.75, ±0.25) lies within 1.96·slopeSE — `candidates` then names what the fit cannot separate. slope is unrounded; the SE is a LOWER bound (overlapping ADEV points are correlated), so branch on slope when noise is null'
            }
          : null,
        note: 'self-PPI vs firmware PPI; both sides artifact-corrected. Validation lane only — PPI is never handed to PulseDex'
      };
    }
    // Per-channel three-cornered-hat noise, same surface and same reason. ⚠️ Read `scope`: NOISE, not
    // correctness — it is blind to any error common to all three channels (#1200 polarity).
    if (r.channelStability) {
      out.validation = out.validation || { source: 'channel-tch' };
      out.validation.channelStability = {
        channels: r.channelStability.channels.map((c) => ({ sigmaShortestMs: c.sigmaShortestMs, slope: c.slope })),
        beatsTripled: r.channelStability.nTriples,
        negativeVarianceTaus: r.channelStability.negativeVarianceTaus,
        independent: r.channelStability.independent,
        polarity: r.channelStability.polarity,
        polarityFlipped: r.channelStability.polarityFlipped,
        scope: r.channelStability.scope
      };
    }
    /* `nz` is hoisted out of the rich block below, because the host-axis block that reads it now
       sits on the light path. `var`, as it was: the rich block keeps its one reference set. */
    var nz = function (v) {
      return v == null || (typeof v === 'number' && !isFinite(v)) ? null : v;
    };
    /* ── THE AXIS MEASUREMENTS, NOT ONLY ITS VERDICT (Heron's cross-family trace, 2026-09-02) ──
       The rich `quality` block publishes the CONCLUSION — `timingSource`, `axisDrawn`,
       `axisQuantizedShare` — and dropped every number that produced it. A consumer could read `'device+host'` and had
       no way to check whether the host column was actually a second clock, which is precisely what
       CLAUDE.md §7 instructs it to read ("read `independent`, never a ~0 ppm"). ECGDex has emitted
       the full block at `ecgdex-dsp.js:5210+` all along; PpgDex computed the same values (`:760`)
       and this reshape named none of them.
       ⚠️ The comment at `:740` predicted this exact failure — `independent`/`spreadMs`/`inertReason`
       "DROPPED here … discarded one line after it was computed" — and the block one layer down warns
       that a reshape drops anything it does not name, citing `stability` vanishing at this very seam
       on the first real-data run. The file documented the defect and nothing read the file.
       Field set mirrors ECGDex so the two are comparable by construction; CONDITIONAL on an axis
       existing, so a night without one omits the block and every committed export stays
       byte-identical rather than gaining a wall of nulls.
       ── AND ON THE LIGHT PATH, WHERE A CONSUMER ACTUALLY READS IT (row
       `2026-10-31-ppgdex-publishes-the-host-axis-only-under-rich`). This block sat inside `opts.rich`
       from the day it was written, so only a Unifier/OverDex-routed file carried an axis and a plain
       PpgDex export said nothing about the clock it rides. ECGDex publishes its own axis BEFORE its
       rich gate for exactly this reason (`ecgdex-dsp.js`, "THE HOST AXIS, ON THE INTEGRATOR-FACING
       SURFACE"), and the no-divergence handoff keeps the two builders aligned. The rich block inserts
       no `out.recording` key ahead of this one, so a RICH export keeps today's bytes; a LIGHT export
       over a host-stamped recording gains the block. */
    if (r.hostAxis && r.hostAxis.ok) {
      /* Read BEFORE `nz()` for the rate verdict below: `nz` maps a non-number to null and
         `isFinite(null)` is TRUE, so an absent span would have read as a measured one. */
      const haSpanMs = typeof r.hostAxis.spanMs === 'number' && isFinite(r.hostAxis.spanMs) ? r.hostAxis.spanMs : null;
      /* ── THE TWO FLOORS THIS NODE ALREADY OWNS, AND §7's FIRST QUESTION ───────────────────────────
         This verdict read `spanMs` and nothing else, so a fragment spanning eight hours over a device
         column the node had itself classified DRAWN published `rate:'measured'`. Row
         `2026-10-29-the-implied-single-segment-publishes-a-rate-with-no-floor-applied` measured the
         population it matters over: `analysis/ring_rate_cause.json` rates 523 ring fragments and puts
         444 outside the node's own two floors, of which 12 clear the span floor while the device
         column is drawn. A recording the offset model never segmented publishes NO `offsetSegments`
         at all — that block appears only above one segment — so THIS is the only surface such a
         recording's rate reaches, and the per-segment floors never see it.
         THE ORDER IS §7's: ask whether there IS a second clock before quoting a rate measured between
         two. `drawn` says the device column is a counter the writer accumulated; `independent` says
         the host column is the device time rounded. Either one leaves no pair of clocks for a rate to
         be measured ACROSS, whatever the span, so both precede the span test — which keeps its own
         sentence, byte for byte, because it refuses for its own reason.
         ⚠️ BOTH SPELLINGS, because this block is a RESHAPE and the two layers name the fact
         differently: the parse layer writes `drawn`, a raw spine axis carries only `deviceDrawn`, and
         reading one of them would have scored the other layer's axis as unmeasured.
         ⚠️ TRI-STATE, and §∅ is why. `drawn !== false` and `independent !== true` both refuse, so an
         UNMEASURED verdict publishes 'unknown' rather than certifying a rate — the rule this file
         already applies to `timingSource` ("we never measured whether it is a clock" is no licence to
         publish one) and to `quality.axisDrawn`. A real spine axis is never null in either
         (`clock.js` computes `independent` for every `ok` axis), so a null here means this reshape
         dropped the key, which is the state this one block has eaten three times.
         ⚠️ IT ANNOTATES AND NEVER REFUSES (owner, board #2180, quoted at `rateApplied` in the parse
         layer). `ppm` is still published beside this verdict, the `fs` division upstream is untouched
         and no value becomes null. Whether a rate like this should be `null` or merely labelled is
         the owner's open choice under row
         `2026-10-29-per-segment-model-leaves-fifty-of-sixty-five-ring-nights-impossible`; this makes
         the label say what the node already knew, and decides nothing. */
      const haDrawnKey = r.hostAxis.drawn != null ? r.hostAxis.drawn : r.hostAxis.deviceDrawn;
      const haDrawn = haDrawnKey == null ? null : haDrawnKey === true;
      const haIndep = r.hostAxis.independent == null ? null : r.hostAxis.independent === true;
      /* THE SPAN TEST NOW INVERTS RATHER THAN BRANCHING LAST, so its sentence stays byte for byte and
         every pre-existing assertion on it stays green; flatness is the new LAST test. Last on
         purpose: it only ever bites a rate this chain would otherwise publish as `measured`, which is
         the population the row is about, and no fragment's existing refusal changes its reason. */
      const haFlat = r.hostAxis.flat == null ? null : r.hostAxis.flat === true;
      /* ⚠️ THE FLOOR BINDS ONLY WHERE THE SEGMENT MODEL ACTUALLY RAN, and `segments` is how this block
         can tell. `flat` is NOT a spine field — `clock.js` never computes it — so unlike `drawn` and
         `independent` a `null` here does NOT mean this reshape dropped a key. `buildNodeExport` is
         called with a RAW `DexClock.hostAxis` by this node's own suite and by any caller holding an
         axis rather than a parse, and such an axis carries no segmentation at all. Refusing those
         would be a false refusal over a test that never ran, so the absence is published in its own
         key (`flat: null`, `segments: null`) where a reader sees it, rather than hidden inside `rate`.
         Where the model DID run, a `null` flatness fails closed, because then the test ran and
         declined — §∅, and an unmeasured floor may not certify a rate. On a parsed recording the
         state is unreachable: an `ok` axis holds 3 anchors, so its one segment holds 2 jumps and a
         jitter scale. It is pinned by the group below all the same. */
      const haSegs = Number.isFinite(r.hostAxis.segments) ? r.hostAxis.segments : null;
      const haResid = Number.isFinite(r.hostAxis.flatResidualMs) ? r.hostAxis.flatResidualMs : null;
      const haJit = Number.isFinite(r.hostAxis.flatJitterMs) ? r.hostAxis.flatJitterMs : null;
      /* A parse has judged the step already and says so in `ppmReason`. A RAW spine axis has no anchors
         here to tell a pause from a step, so over the limit its rate is not known and goes. */
      const haStep = haDrawn === false && !r.hostAxis.ppmReason ? _ppgAxisStep(r.hostAxis) : null;
      const haPpm = haDrawn === false && haStep === null ? nz(r.hostAxis.ppm) : null;
      const haPpmReason = haStep === null ? r.hostAxis.ppmReason : _ppgApartReason(haStep);
      const haEnd = haPpm !== null && _ppgEndStep(r.hostAxis);
      const haRate =
        haDrawn !== false
          ? {
              rate: 'unknown',
              reason:
                haDrawn === true
                  ? 'the device column is drawn' +
                    (r.hostAxis.quantizedShare != null ? ' (' + Math.round(r.hostAxis.quantizedShare * 1000) / 10 + ' % of its deltas are one value)' : '') +
                    ' — a rate over it measures a counter with no oscillator, whatever the span'
                  : 'the device delta concentration was never measured, so whether that column is a clock is unknown'
            }
          : haIndep !== true
            ? {
                rate: 'unknown',
                reason:
                  haIndep === false
                    ? r.hostAxis.inertReason || 'the host column is not an independent clock, so no second clock exists to measure a rate against'
                    : 'the host column was never tested for independence, so whether a second clock exists is unknown'
              }
            : haSpanMs == null
              ? { rate: 'unknown', reason: 'no span — the axis published none' }
              : haSpanMs < PPG_RATE_MIN_SPAN_S * 1000
                ? { rate: 'unknown', reason: 'spans ' + Math.round(haSpanMs / 1000) + ' s, under the ' + PPG_RATE_MIN_SPAN_S + ' s a rate needs' }
                : haPpm === null && haPpmReason
                  ? { rate: 'unknown', reason: haPpmReason }
                  : haSegs == null
                    ? { rate: 'measured', reason: null }
                    : haFlat === true
                      ? { rate: 'measured', reason: null }
                      : {
                          rate: 'unknown',
                          reason:
                            haFlat === false
                              ? 'residual ' +
                                (haResid == null ? '?' : haResid.toFixed(1)) +
                                ' ms about the flat offset is over ' +
                                PPG_FLAT_RESIDUAL_K +
                                'x the ' +
                                (haJit == null ? '?' : haJit.toFixed(1)) +
                                ' ms jitter of the segment that refused — it holds structure the flat model has not removed (sub-bound replays)'
                              : 'the segment model ran and could not judge flatness, so whether this span describes one continuous stretch of signal is unknown'
                        };
      out.recording.hostAxis = {
        /* ── THE GATE'S OWN VERDICT, WHICH THIS RESHAPE DROPPED UNTIL 2026-11-01 ──────────────────
           The `if` one line up tests `r.hostAxis.ok`, and this list never named `ok`, so over an
           artifact the key read `undefined`, which is falsy. Row
           `2026-11-01-the-exported-host-axis-block-drops-the-ok-it-was-gated-on`, and the harm has two
           measured faces. A reader FILTERING the 452 committed exports on `hostAxis.ok` matched ONE
           file and read clean. `tools/pat-drift-attribution.mjs:126` fails closed, so handed an
           artifact's block it answers `ppm: null, reason: 'axis refused'` over a good axis.
           THE SHAPES ALSO DISAGREED ACROSS PUBLISHERS, which is why documenting "the block's presence
           is the verdict" was not the fix. `motiondex-dsp.js:_mdExportAxis` is a field list exactly
           like this one and it NAMES the key (`ok: ax.ok === true`), so a MotionDex artifact always
           carried `ok` while this node and ECGDex dropped it. Three publishers, two shapes.
           FORWARDED, never a literal `true` — the value states what the gate read, so a later change
           that emits this block on a REFUSAL (`ok: false` plus the spine's own `reason`, row
           `2026-11-01-no-artifact-carries-the-host-axis-refusal-the-spine-published`) travels through
           this same line. `== null ? null` per §∅, because a source object without the key is unknown
           and never false. `anchors` below already carries the spine's `n`. */
        ok: r.hostAxis.ok == null ? null : r.hostAxis.ok === true,
        anchors: r.hostAxis.anchors != null ? r.hostAxis.anchors : null,
        /* ⚠️ THE SAME DECISION AS THE PARSE LAYER, APPLIED HERE TOO, because this list is handed a RAW
           `DexClock.hostAxis` by this node's own suite and by any caller holding an axis rather than
           a parse — and a raw spine axis carries the number with no parse-layer rule in front of it.
           `rate` one block down already reads 'unknown' over a drawn column; until now the block
           published a figure beside that verdict, so the two disagreed in one object. `haDrawn` is
           the tri-state read over BOTH spellings above, so an unmeasured verdict nulls as well
           (§∅: never answer an unknown with a rate). */
        ppm: haPpm,
        ppmReason:
          haDrawn === false
            ? haPpmReason || undefined
            : r.hostAxis.ppmReason ||
              (haDrawn === true
                ? 'drawn-column — the device column is host-synthesised, so a rate against it describes a counter with no oscillator'
                : 'whether the device column is a clock is UNMEASURED, so no rate is published against it'),
        /* The old single-axis figures, under a name no consumer can apply as a rate. Forwarded when
           the parse layer wrote them and reconstructed from the raw spine object when it did not, so
           the diagnostic survives both callers. */
        drawnColumn: haDrawn === false ? undefined : r.hostAxis.drawnColumn || { ppm: nz(r.hostAxis.ppm), spanPpm: nz(r.hostAxis.spanPpm) },
        /* §7's two companions for a quoted rate, and this block published neither. `spanMs` is the
           span the ppm was measured over — 173 committed exports of this node quote a ppm with
           `anchors` and no span. `spanPpm` is the same ratio before the running median, so the pair
           says how much of the quote the smoother's last window set. Both come from the spine; see
           `clock.js` beside `spanPpm:` for why neither is the rate to apply. */
        spanMs: nz(r.hostAxis.spanMs),
        spanPpm: haPpm !== null && !haEnd ? nz(r.hostAxis.spanPpm) : null,
        spanPpmReason: haEnd ? PPG_END_STEP_REASON : r.hostAxis.spanPpmReason || undefined,
        /* THE SEGMENT MODEL'S LAST FLOOR, and the two numbers that decided it (§7: a verdict travels
           with the figures behind it). `flat` is a three-valued AND over the segments, computed at the
           parse layer where the segmentation lives; `segments` is the count it was reduced over, so an
           IMPLIED single segment is legible here even though `offsetSegments` is absent for it. */
        flat: r.hostAxis.flat == null ? null : r.hostAxis.flat === true,
        flatResidualMs: nz(r.hostAxis.flatResidualMs),
        flatJitterMs: nz(r.hostAxis.flatJitterMs),
        segments: r.hostAxis.segments != null ? r.hostAxis.segments : null,
        /* THE RATE'S OWN VERDICT, in `ppgOffsetSegments`'s vocabulary rather than a second spelling
           of one refusal: `rate` reads 'unknown' under `PPG_RATE_MIN_SPAN_S`, the floor this node
           already applies to a SEGMENT's ppm, and `rateReason` names the span that refused it. The
           whole-file axis named nothing until now, so a consumer could not tell a rate measured over
           eight hours from one measured over forty seconds. Computed HERE because it is a pure
           function of the span one line up; `rateApplied` is not, so it travels from the parse layer
           that owns it. ⚠️ THIS IS THE SECOND RESHAPE OF ONE BLOCK — the parse layer builds
           `hostAxis` at `:1641` and this list renames it field by field, so a key the parse layer
           adds and this list omits is DROPPED. That seam already ate `applied` below and both of
           `stability`'s names, and it ate these three too — green at the parse layer, absent over an
           artifact — until the group `ppgdex-dsp · hostaxis-rate · subfloor-annotation` read them
           through `buildNodeExport`. `== null ? null` on the forward, because a source object
           without the key is unknown and §∅ forbids answering an unknown with `false`. */
        rate: haRate.rate,
        rateReason: haRate.reason,
        rateApplied: r.hostAxis.rateApplied == null ? null : r.hostAxis.rateApplied === true,
        maxStepMs: nz(r.hostAxis.maxStepMs),
        totalMs: nz(r.hostAxis.totalMs),
        /* The three §7 discriminators. `independent` is the verdict on whether the host column is a
           SECOND CLOCK at all; `spreadMs` is the residual it was decided on; `inertReason` is the
           sentence DexClock wrote when it said no. Publishing the reason means a reader sees WHY,
           not just false. */
        independent: r.hostAxis.independent == null ? null : r.hostAxis.independent,
        spreadMs: nz(r.hostAxis.spreadMs),
        inertReason: r.hostAxis.inertReason || null,
        drawn: r.hostAxis.drawn == null ? null : r.hostAxis.drawn,
        quantizedShare: nz(r.hostAxis.quantizedShare),
        /* ── `applied`, WHICH THIS RESHAPE NEVER FORWARDED ────────────────────────────────────────
           `:1650` already records the cost: `pat-drift-attribution.effectivePpm` reads
           `hostAxis.applied === true ? 0 : hostAxis.ppm`, so an ABSENT key credits this node's
           already-absorbed rate correction as outstanding error. That fix landed at the parse layer
           and stopped at this seam, so over an ARTIFACT the double-count is still live — the three
           drawn keys below do travel (conditionally, since #3914), and this one does not travel at
           all. Unconditional, because the arithmetic needs it on every axis and not only on a drawn
           one; `== null ? null` rather than `=== true`, because a key the source object lacks is
           unknown and §∅ forbids answering an unknown with `false`. */
        applied: r.hostAxis.applied == null ? null : r.hostAxis.applied === true,
        timingSource: r.timingSource || null,
        // HA-1: the anchor losses, each present only when non-zero (see the parse block).
        nAnchorsAbsent: r.hostAxis.nAnchorsAbsent > 0 ? r.hostAxis.nAnchorsAbsent : undefined,
        nDeviceRepeats: r.hostAxis.nDeviceRepeats > 0 ? r.hostAxis.nDeviceRepeats : undefined,
        nDeviceContradictions: r.hostAxis.nDeviceContradictions > 0 ? r.hostAxis.nDeviceContradictions : undefined,
        /* ── THE DIFFERENTIAL START CORRECTION, FORWARDED (2026-11-26) ────────────────────────────
           `recording.startEpochMs` is `t0Ms`, and the sample times a consumer rebuilds are
           host-elapsed seconds from it, so the parse layer pins the axis to 0 at the row that
           supplied `t0Ms` and takes every correction DIFFERENTIALLY against that point.
           `startCorrectionMs` is the constant it removed: the correction the axis answered at the
           start row, which is the measured size of the disagreement these samples used to carry
           between `startEpochMs` and sample 0. It does NOT claim a smaller absolute host error,
           because the anchor row carries its own delivery jitter.
           This reshape drops anything it does not name, which is the defect that ate `stability`
           twice, so BOTH keys travel. `nz` per §∅: null is "no baseline could be taken" and
           `startCorrectionReason` says which refusal it was — a reader must never read the null
           as a measured 0. Unconditional, because a consumer rebuilding sample times needs to know
           which arithmetic placed them on every axis and not only on a corrected one. */
        startCorrectionMs: nz(r.hostAxis.startCorrectionMs),
        startCorrectionReason: r.hostAxis.startCorrectionReason || null,
        /* ⚠️ THE SOURCE KEYS ARE `tau0Sec` AND `noise`, NOT `tau0`/`noiseType`
           (ALLAN-STABILITY-GAPS §2.1). This block read the EXPORTED names back off the spine object,
           which never carried them, so `tau0` and `noiseType` were exported as PERMANENT null on
           every recording — a fabricated absence rather than a measurement, and one that reads
           exactly like "this pair has no second clock". The exported NAMES are kept for the
           consumers that already read them; only the source keys are corrected.
           `nTau` IS exported as of the spine forward (residue `2026-09-07-hostaxis-stability-
           ntau-not-forwarded`) — it was withheld here only while `hostAxis.stability` dropped it,
           because reading an absent key would have re-created this very defect one field over. It
           is the n behind `slopeSE` and is NOT `taus`: the fit drops any τ whose `adev` is exactly
           zero, so `taus` overstates the SE's sample. */
        stability:
          r.hostAxis.stability && haStep === null
            ? {
                tau0: nz(r.hostAxis.stability.tau0Sec),
                noiseType: r.hostAxis.stability.noise || null,
                slope: nz(r.hostAxis.stability.slope),
                slopeSE: nz(r.hostAxis.stability.slopeSE),
                nTau: nz(r.hostAxis.stability.nTau),
                candidates: r.hostAxis.stability.candidates || null,
                optimalTauSec: nz(r.hostAxis.stability.optimalTauSec),
                atLongestPpm: nz(r.hostAxis.stability.atLongestPpm),
                ppmUncertainty: nz(r.hostAxis.stability.ppmUncertainty),
                /* THE CURVE (residue 2026-09-21-adev-curve-not-exported-by-either-node) — every field
                 above is a projection of exactly these points, and none of them can show a KNEE,
                 which is the shape that makes `slope` unreadable (§7: the slope names the
                 mechanism). Straight from the spine as `{tauSec, adevPpm, n}`; `[]` only if a spine
                 older than the curve ever reaches here. */
                curve: r.hostAxis.stability.curve || []
              }
            : null
      };
      /* THE PROVENANCE KEYS, CONDITIONAL — ECGDex's discipline and deliberately ECGDex's key names
         (`ppgdex-dsp.js` already says the field set "mirrors ECGDex so the two are comparable by
         construction", and then omitted the one key a consumer refuses on). Emitted only when the
         axis IS drawn, so the 99 committed Verity exports stay byte-identical and only the rail
         that is drawn gains a field.
         A reader who finds `deviceDrawn:true` here must not spend `ppm` or this recording as a
         second clock: `drawn` has always said the same thing, under a name no consumer reads. */
      /* `!== false`, NOT `=== true` — §∅ at the one seam this condition still had. The verdict is
         tri-state at the emitter (`drawn` above is published `null` when fewer than 21 ns deltas
         resolved), and `=== true` omitted the keys for BOTH the measured-not-drawn axis and the
         never-measured one. So an export carried one absence for two different facts, and a reader
         could not tell "this column is a clock" from "nobody counted". A measured `false` still
         omits all three, which is what keeps the clean Verity rail byte-identical. */
      if (r.hostAxis.deviceDrawn !== false) {
        out.recording.hostAxis.deviceDrawn = r.hostAxis.deviceDrawn == null ? null : r.hostAxis.deviceDrawn === true;
        out.recording.hostAxis.drawnShare = nz(r.hostAxis.drawnShare);
        out.recording.hostAxis.drawnReason = r.hostAxis.drawnReason || null;
      }
    }
    // ── RICH export (gated: opts.rich) — ECG-PPG-FOLLOWUPS-HANDOFF §1 option (a) / PPGDEX-FOLLOWUPS §1 ──
    // By DEFAULT this builder emits the LIGHT export above and the app's exportGanglior() calls WITHOUT
    // opts.rich → the app's Ganglior stream stays BYTE-IDENTICAL. Only the orchestrate emitter
    // (signal-orchestrate.emitPpgNodeExport) passes opts.rich, so a Unifier/OverDex-routed PPG file
    // additionally carries the slice the Integrator's adaptEnvelopeNode('PpgDex') consumes: hrv.time
    // .{rmssd,sdnn} (single-site PPG → these ARE whole-record, the consensus axis directly), hrv.frequency
    // .lfhf, quality.analyzablePct, and the per-5-min timeseries.epochs[].position grid (limb-acc posture —
    // populated once companions land, §1b). Field math MIRRORS ppgdex-app.js buildV2 (same `r`, same numbers).
    // SHARED SHAPE with ecgBuildNodeExport (ECGDEX-FOLLOWUPS-II §2) — keep the two aligned (handoff no-divergence).
    if (opts.rich) {
      /* THE SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7), inside the rich gate exactly
         as the ECGDex pilot places it: the app's own Ganglior stream calls this builder WITHOUT
         `rich`, so the file a user downloads does not move a byte and no committed fixture output
         changes. This builder is also the node's ONE caller of the spine module, which keeps every
         analysis realm that merely loads this file free of `sq-table.js`. */
      out.signalQuality = ppgSignalQuality(r);
      var fq = r.freq || {};
      out.quality = {
        analyzablePct: nz(r.analyzablePct),
        cleanBeatPct: nz(r.cleanBeatPct),
        coveragePct: nz(r.coveragePct),
        /* §∅ — a cause the producer computes and the export drops reaches no reader, so the three
           refusals travel beside the three fields they explain. CONDITIONAL, for the reason the
           correction rate below already records: an unconditional key would restamp every fixture
           to say nothing, and a fixture with beats carries no cause to publish. */
        ...(r.cleanBeatPctReason ? { cleanBeatPctReason: r.cleanBeatPctReason } : {}),
        ...(r.analyzablePctReason ? { analyzablePctReason: r.analyzablePctReason } : {}),
        ...(r.coveragePctReason ? { coveragePctReason: r.coveragePctReason } : {}),
        motionRejectedPct: nz(r.motionRejectedPct),
        /* Published only when the rate is ABSENT, for the reason the correction rate below
           records: an unconditional key would restamp every golden to say nothing. */
        ...(r.motionRejectedPctReason ? { motionRejectedPctReason: r.motionRejectedPctReason } : {}),
        /* PQ-1 · the populations, on this road too. CONDITIONAL on an uncovered beat existing, so a
           fully covered night and a finger-site night both keep their bytes. */
        ...(r.nBeatsMotionUncovered ? { beatsScored: r.nBeatsScored, beatsMotionUncovered: r.nBeatsMotionUncovered, beatsMotionExamined: r.nBeatsMotionExamined } : {}),
        // S2 · the no-beat cause, conditional: a record with beats carries none to publish.
        ...(r.nBeatsReason ? { beatsReason: r.nBeatsReason } : {}),
        correctionRatePct: nz(r.correctionRate),
        /* Published only when the rate is ABSENT: the refusal is the part a reader cannot
           reconstruct, and an unconditional `null` key would restamp every golden to say nothing. */
        ...(r.correctionRateReason ? { correctionRateReason: r.correctionRateReason } : {}),
        ledAgreementPct: nz(r.ledAgreementPct),
        /* A8 — THE SHARE TRAVELS WITH ITS DENOMINATOR. `ledAgreementPct` is a share of the VOTERS,
           so a 67 % over two voters and a 67 % over three are different facts, and the export carried
           no way to tell them apart. The count rides beside the share for the same reason the drop
           count does below: the Integrator reads THIS export, not `analyze`. */
        ledVoterCount: nz(r.ledVoterCount),
        /* A5 — THE DROP COUNT NEVER REACHED THE EXPORT THE INTEGRATOR READS. `analyze` holds
           `nDroppedBeats` and the summary export publishes it; this one did not, so a consumer
           weighing `ledAgreementPct` could not see how much the vote threw away. NAMED FOR ITS
           UNIT: it counts the CLUSTERS the vote refused. One cluster is one candidate beat that
           fewer than two voters placed, so the number is not a beat count and must not be
           subtracted from one. */
        droppedBeatClusters: nz(r.nDroppedBeats),
        ppiSpine: r.ppiSpine || null,
        /* A2 — THE SPINE'S MIXED STATE TRAVELS WITH ITS COUNT AND ITS CAUSE. `mixed` without the
           count tells a consumer nothing about how much of the record moved. */
        refFlatReason: r.refFlatReason || null,
        refFlatBeats: nz(r.refFlatBeats),
        refFlatPct: nz(r.refFlatPct),
        // PF-1: present only when the edge ringing excluded a beat, so a clean export keeps its bytes.
        refSettleBeats: r.refSettleBeats > 0 ? r.refSettleBeats : undefined,
        flatGaps: r.flatGaps || undefined,
        footChannel: nz(r.footChannel),
        ppiAgreementPct: nz(r.ppiAgreementPct),
        // The share travels with its window count: 100 % of 2 windows is not 100 % of a night.
        cadenceDoubtPct: nz(r.cadenceDoubtPct),
        cadenceDoubtWindows: nz(r.cadenceDoubtWindows),
        ppiCorrFootPct: nz(r.ppiCorrFootPct),
        ppiCorrPeakPct: nz(r.ppiCorrPeakPct),
        /* §∅ PINNED COVERAGE — how much of each optical channel was a rail reporting NOTHING.
           ⚠️ NAMED `pinnedCoverage`, NOT `coverage`: this export already publishes
           `recording.coverage` (INTEGRATOR-GAP-AWARE-OVERLAP — TIME segments), and a first draft
           called itself `coverage`, shadowed it, and reddened 14 assertions including the twin whose
           whole purpose is declaring segment coverage. Two different absences — time not recorded vs
           value not measured — must not share a name.
           ⚠️ AND IT IS PUBLISHED HERE, in the EMITTER, not in `analyze`'s internal quality object.
           The first attempt added it beside `sentinelRejected` on the assumption that block was the
           exported one. It is not — `sentinelRejected` never reaches the export either — so the
           field was INERT and every golden stayed byte-identical, which read as "export-inert" when
           it was "not wired at all". The goldens passing is what exposed it.
           Per CHANNEL because a hold is a property of a signal path: pooling lets one live channel
           mask two pinned ones. `rail: null` is a clean stream, and is DISTINCT from a rail existing
           with zero spans. Errs low — a consumer can filter `n` upward but can never recover a span
           that was never emitted. */
        /* ── THE DEVICE'S OWN BEATS AS A REFEREE FOR OURS (owner order 2026-10-04) ─────────────────
           A NEW FIELD and an ANNOTATION: never a sample value, never a gap. The `156` rows are the
           ring's own beat detections — Wren 2026-10-04, 304/304 PLETHA `156`s carry `beat=1` and every
           `beat=1` sits on a `156` across three nights, 48–53/min against a PR of 48–60 — so they
           belong beside the waveform as a judgement ABOUT it. The old name `O2_PPG_INVALID` asserted
           they marked ABSENT data, and that reading is what the O2RING-PROTOCOL §156 banner retires.
           `latencyMedianMs` is the firmware's DETECTION LAG (~184–200 ms), a DEVICE PROPERTY and not an
           error; the AGREEMENT is `latencyMadMs` and `ppiDeltaMedianMs`, the latter latency-invariant
           and the one comparable to ECGDex's `rr_delta_median <= 8 ms`. A recording with no markers or
           too few pairs publishes `{ ok: false, reason }` — never a 0, and never a silent null (§∅). */
        deviceBeats: r.deviceBeats || null,
        pinnedCoverage: (r.pinnedSpanSets || []).map(function (sp, ci) {
          /* ── §∅ SATURATION IS ITS OWN STATE (owner ruling 2026-09-18) ──────────────────────────
             P5 ruled that a pinned span is an ABSENCE excluded like a gap. That ruling is now SCOPED
             TO THE ZERO RAIL. A run at the TOP rail is a measurement AT ITS BOUND: the true value was
             at-or-above the rail, which is strictly more than "not measured". Excluding it as absence
             discards that; publishing it as data fabricates precision. So it is excluded exactly as
             before AND labelled distinctly.

             The detector has always known which rail — `pinnedSpans` stamps `end: 'lo' | 'hi'` per
             span at its emit site — and this projection threw it away, pooling both into one
             `samplesUnmeasured`. That is the §∅ shape one layer up, and the same one #2531 fixed for
             absence while leaving it standing here: detected, reported, then collapsed at the point a
             consumer would read it.

             ⚠️ `samplesUnmeasured` IS KEPT AND STILL MEANS THE TOTAL. An existing consumer sees no
             change, and the two new fields are additive. The name is now imprecise for the saturated
             half — a saturated sample WAS measured — and it is deliberately NOT renamed, because
             renaming a shipped field to improve a word breaks every reader of it.

             🔴 THE LABEL IS DELIBERATELY INERT, AND THAT IS THE OWNER'S CALL, NOT AN OVERSIGHT.
             Whether saturation should be excluded from a NARROWER set of statistics than absence was
             put to the owner and DEFERRED (2026-09-18) until a controlled finger-off capture, so that
             all three populations — floor, ceiling, and the non-rail run — are classified in ONE pass
             rather than two. So `spansOmit` still excludes both rails identically to before, NOTHING
             reads this label yet, and no computed statistic moves.

             What the unit buys is that the decision becomes IMPLEMENTABLE. Today the exclusion set
             cannot be narrowed for saturation at all: by the time `spansOmit` exists the rail is
             already gone. After this, narrowing is a change at one site the moment the owner decides.

             ⚠️ DO NOT "FINISH" THIS BY WIRING THE LABEL TO A DIFFERENT EXCLUSION. That is the deferred
             decision, and taking it because the label now exists would be inferring an answer from the
             shape of the enabling step.

             NO THRESHOLD IS CHOSEN either: this re-labels what the shipped `PIN_MIN_RUN = 5` rail
             detector already finds. The value-agnostic rule has its cut (`PIN_HELD_RUN`), and the
             envelope share reads it; this field stays the RAIL census its name states. */
          var lost = 0,
            absent = 0,
            saturated = 0;
          for (var k = 0; k < sp.spans.length; k++) {
            var sn = sp.spans[k].n;
            lost += sn;
            if (sp.spans[k].end === 'hi') saturated += sn;
            else absent += sn;
          }
          return {
            channel: ci,
            rail: sp.railLo != null || sp.railHi != null ? { lo: sp.railLo, hi: sp.railHi } : null,
            spans: sp.spans.length,
            samplesUnmeasured: lost,
            /* ABSENT — pinned at the FLOOR. Nothing was measured; §∅'s original case. */
            samplesAbsent: absent,
            /* SATURATED — pinned at the CEILING. A measurement at its bound: the true value was
               at-or-above `rail.hi`, so a consumer needing a lower bound has one. */
            samplesSaturated: saturated
          };
        }),
        /* ── TIMING PROVENANCE (WEARABLE-HOST-AXIS-FOLLOWUPS §F1) — additive, contract-safe ──
           A consumer that spends this export as a CLOCK LEG (three-cornered hat, three-source closure,
           PAT) must branch on `timingSource` BEFORE using ppi.tSec as a time base:
             'device+host'  device reported real timestamps, host-disciplined — usable as a clock.
             'host'         the device column was DRAWN (a constant increment standing in for an
                            assumed rate); all real timing came from the capture host and the device
                            contributed sample ORDER only.
             'none'         drawn AND no host anchors — NO timing information exists in this recording.
           TCH assumes three INDEPENDENT sources; a drawn axis is a constant, so feeding one in measures
           the assumption rather than a third clock. That is exactly how six nights of closure failed.
           `axisQuantizedShare` is the evidence (deltas on one value: ~1.0 drawn, 0.001-0.088 measured),
           reported as a NUMBER so a reader judges the borderline instead of inheriting a verdict. */
        timingSource: r.timingSource || null,
        axisDrawn: r.axisDrawn == null ? null : r.axisDrawn,
        axisQuantizedShare: nz(r.axisQuantizedShare),
        /* MET-10a · the 5th, 50th and 95th percentiles of the per-epoch perfusion index, rounded to
           0.01 % as the epoch series is, the epoch population beside them, and
           `piPercentileReason` unconditional, null on a measured night. */
        piP5Pct: r.piP5Pct != null ? +r.piP5Pct.toFixed(2) : null,
        piP50Pct: r.piP50Pct != null ? +r.piP50Pct.toFixed(2) : null,
        piP95Pct: r.piP95Pct != null ? +r.piP95Pct.toFixed(2) : null,
        piEpochs: r.piEpochs != null ? r.piEpochs : null,
        piPercentileReason: r.piPercentileReason != null ? r.piPercentileReason : null,
        // Which RATE reference governed an O2Ring finger recording ('device-crystal' = the 125.000 ADC
        // clock with the `156` beat markers deflated; 'host-disciplined' = the host-referenced row axis).
        // O2RING-ADAPTIVE-TIMEBASE. Additive + CONDITIONAL: a Verity (r.timebase == null) omits the key,
        // so every committed Verity export stays byte-identical; only a finger export carries it.
        ...(r.timebase ? { timebase: r.timebase, timebaseSource: r.timebaseSource || null } : {})
      };
      out.hrv = {
        ...(r.timingCompare ? { timingCompare: { ...r.timingCompare } } : {}),
        time: {
          meanRR: nz(r.meanRR),
          hr: nz(r.dispHr),
          sdnn: nz(r.sdnn),
          rmssd: nz(r.rmssd),
          pnn50: nz(r.pnn50),
          sdnnIndex: nz(r.sdnnIndex),
          sdnnRobust: nz(r.sdnnRobust),
          sd2Robust: nz(r.sd2Robust),
          /* Additive, so no existing key moves. `wholeRecordHR` is the rate this block's `window`
             label describes, under ECGDex's own name; `hrWindow` names the window that governs `hr`
             itself. §∅ — an absent window reads null, never a borrowed label. */
          wholeRecordHR: nz(r.hr),
          hrWindow: r.dispHrWindow == null ? null : r.dispHrWindow,
          /* S3 · the rate travels with the set it rests on: `hrBasis` names the arm and
             `hrAcceptedBeats` counts the accepted intervals behind it, summed over the epochs that
             carried a rate on the epoch-median arm. `hrEpochs` is that epoch count. */
          hrBasis: r.dispHrBasis == null ? null : r.dispHrBasis,
          hrAcceptedBeats: r.dispHrAcceptedBeats == null ? null : r.dispHrAcceptedBeats,
          ...(r.dispHrEpochs != null ? { hrEpochs: r.dispHrEpochs } : {}),
          window: 'wholeRecord',
          units: 'ms',
          lowConfidence: !!r.hrvLowConfidence,
          lowConfidenceReason: r.hrvLowConfidenceReason || null,
          /* ∅ The exclusion the figures above already applied, stated where a reader reads them. The
             rail census travels per CHANNEL, so nothing here said what the omission took from THIS
             base, and a saturated run moved `sdnnRobust` with nothing beside it. */
          omittedIntervals: nz(r.hrvOmittedIntervals),
          omittedOf: nz(r.hrvOmittedOf),
          keptIntervals: nz(r.hrvKeptIntervals),
          omittedPct: nz(r.hrvOmittedPct),
          // \u00a72 \u2014 additive: absent on every clean night, so no existing export moves.
          // On a record with no pulse contact the key is null: nobody judged the shape of noise.
          ...(r.hrvRefusal ? { shapeViolation: null } : r.hrvShapeViolation ? { shapeViolation: true } : {}),
          windowNote:
            'sdnn/rmssd are whole-record (single-site PPG); per-5-min values live in epochs[]. Directly comparable to another node\u2019s wholeRecord SDNN/RMSSD. hr is the DISPLAY rate instead: the 5-min epoch median on a record over 90 min, the whole-record rate below that. hrWindow names which one this export carries, and wholeRecordHR is the cross-node HR axis.',
          sdnnNote:
            'whole-record sdnn runs high on optical — SDANN/baseline-wander inflation the chest ECG does not carry. sdnnIndex (mean of per-5-min SDNN) and sdnnRobust (quality-gated MEDIAN of per-5-min SDNN) both remove it, sdnnRobust the most; use sdnnRobust for cross-node SDNN comparison. Bias magnitudes are deliberately not quoted here: the earlier figures came from a single paired night and did not reproduce on the multi-night corpus.'
        },
        /* DEEP-AUDIT-2026-07-11 §10/§11: export the 5-MIN EPOCH-MEDIAN spectrum as the primary band set —
         PpgDex already computed it (the *Robust twins) but shipped the WHOLE-RECORD Lomb–Scargle instead.
         Two problems, both gone with one change:
           §11 the whole-record band split is a GRID LOTTERY. df is hard-coded at 0.002 Hz regardless of
               record length, while a night's intrinsic resolution is 1/T ≈ 3.8e-5 Hz — ~50× finer — so
               the Riemann sum samples a spiky periodogram at arbitrary points and the split does not
               converge. (Parseval pins the TOTAL to the variance, which is why it looked fine.)
           §10 it also put PpgDex on a DIFFERENT time scale from ECGDex's epoch-median lfhf, so the
               Integrator's cross-node HRV divergence was inflated by a pure definition mismatch.
         At the 5-min scale df = 0.002 Hz is finer than the epoch's own 1/300 s = 0.0033 Hz resolution, so
         the grid is adequate by construction. totalPower is the SUM of the reported bands, so the
         Task-Force identity vlf+lf+hf == totalPower holds exactly. `window` names the scale so a consumer
         can refuse to compare it against a whole-record value. The whole-record numbers are kept under
         explicit wholeRecord* keys — labelled, not silently mixed in. */
        frequency: (function () {
          const epochScale = r.lfRobust != null && r.hfRobust != null;
          return {
            vlf: epochScale ? nz(r.vlfRobust) : nz(fq.vlf),
            lf: epochScale ? nz(r.lfRobust) : nz(fq.lf),
            hf: epochScale ? nz(r.hfRobust) : nz(fq.hf),
            totalPower: epochScale ? nz(r.tpRobust) : nz(fq.totalPower),
            lfhf: epochScale ? nz(r.lfhfRobust) : nz(fq.lfhf),
            window: epochScale ? 'epochMedian5min' : 'wholeRecord',
            method: 'Lomb-Scargle',
            lowConfidence: !!r.hrvLowConfidence,
            hfRobustLowMotion: nz(r.hfRobustLowMotion),
            wholeRecordLf: nz(fq.lf),
            wholeRecordHf: nz(fq.hf),
            wholeRecordLfhf: nz(fq.lfhf),
            /* §1.6 link 2 — the field the Integrator already reads. `integrator-dsp` has assigned
               `summary.respRateBrpm = _hf.respRate` all along (link 3 was never missing); it simply had
               nothing to read, because this block carried no frequency-valued key at any level.
               🔴 CORRECTED 2026-09-02 — the two sentences above are WRONG and this key alone was never
               enough. The Integrator's assignment they name lives inside `if (node === 'ECGDex')`
               (`integrator-dsp.js:365`); the whole file assigns that field at exactly two sites, the
               other being MotionDex's. The branch PpgDex actually flows through never read it, so this
               export published a respiration rate that reached no fusion for a month. Wired on the
               consumer side 2026-09-02 and gated. Left standing rather than deleted because a producer
               asserting its consumer is wired is the failure worth seeing: nothing here could have
               detected it, since the claim is about a file this one does not read.
               WHOLE-RECORD deliberately, not the epoch median: respiration is being reported as ONE
               number for the recording, and `fq` is the whole-record spectrum — the same scale ECGDex
               reports its `respRate` on, which is what makes the two comparable in the fusion. The
               epoch-scale values ride on `timeseries.epochs[].resp`, the name ECGDex uses there. */
            respRate: nz(fq.respRate),
            respRateMethod: fq && fq.respRate != null ? 'RSA (HF-peak of RR spectrum)' : null,
            /* MET-2 · the cause beside a null rate. `r.freq` is null when `lombScargle` refused under 8
               kept intervals, so the record had no spectrum to take a peak from. */
            ...(fq.respRate == null ? { respRateReason: r.freq ? fq.respRateReason || null : 'fewer-than-8-intervals' } : {}),
            /* F1 · THE SUPPORT BEHIND THE WHOLE-RECORD RATE. `spanSec` runs first beat to last, so a
               night whose beats stop for an hour published that hour as support. The covered span and
               the largest beatless stretch travel beside the rate, which keeps its value because
               reduced coverage annotates (owner ruling 2026-09-17). */
            spanSec: nz(fq.spanSec),
            coveredSpanSec: nz(fq.coveredSpanSec),
            maxBeatGapSec: nz(fq.maxBeatGapSec)
          };
        })(),
        confidence: r.hrvConfidence || null
      };
      // OXYDEX-PULSE-RESOURCING §Phase 4 — CVHR (autonomic apnea correlate) from the finger PPI NN
      // series, same block name the Integrator already reads for ECGDex (`json.apnea.cvhrIndex`). This
      // is NOT an AHI and never becomes one: the Integrator corroborates it and NAMES the source; the
      // ONLY published AHI stays OxyDex's ahiEst (§3.1 (b) owner decision). cvhrIndex=0 = none detected
      // (a real reading, not "absent"), so it is emitted verbatim, never nulled to a sentinel.
      /* #19488 item 4 — THE SCREEN NEEDS THE OVERNIGHT TIER, AND THE EXPORT NOW SAYS SO. The app note
         and the guide state that the CVHR screen needs 90 min. The only floor was 120 s, so a
         4-minute record sent `cvhrIndex: 0` to the Integrator, and 0 reads as "none found". Below
         the tier the published index is null with the reason. `cvhrEvents` stays: it is a count
         over the record and makes no claim per hour. `analyze` keeps its own index for the app. */
      const _cvTier = r.durSec >= PPG_CVHR_MIN_REC_S;
      const _cvIdx = _cvTier && r.cvhrIndex != null ? r.cvhrIndex : null;
      const _cvWhy =
        !_cvTier && r.cvhrIndex != null ? 'record ' + Math.floor(r.durSec / 6) / 10 + ' min < ' + PPG_CVHR_MIN_REC_S / 60 + ' min — the CVHR screen needs the overnight tier' : r.cvhrReason;
      out.apnea = {
        cvhrIndex: _cvIdx,
        cvhrEvents: r.cvhrEvents != null ? r.cvhrEvents : null,
        /* WHICH HOURS the index divided by (F3 port) — attached only when the index was computed, so
           a refusal carries no basis it does not have. The Integrator reads this block from BOTH
           nodes; without the denominator a consumer cannot tell a 5 /h from a 40 % covered night
           apart from a 5 /h from a clean one. */
        ...(_cvIdx != null && r.cvhrDenomSec > 0 ? { cvhrHours: +(r.cvhrDenomSec / 3600).toFixed(2) } : {}),
        /* 🔴 AND WHY, WHEN THERE IS NO INDEX. Naming the guards is inert without this line: `analyze`
           carries `cvhrReason`, and this block — the one the Integrator actually reads
           (`json.apnea.cvhrIndex`) — did not forward it, so every refusal reached a consumer as a bare
           null no matter which guard fired. Measured 2026-09-29: all three committed PpgDex goldens whose
           index is null carried NO reason for that reason, not because the guard was silent. Same
           condition as `cvhrHours` above and for the same reason — attached only when it applies, so a
           night with an index carries no field it does not need. */
        ...(_cvIdx == null && _cvWhy ? { cvhrReason: _cvWhy } : {}),
        cvhrMethod: 'CVHR events/h from finger PPI NN (rise of 14–46 s, or a faster rise in a train of 4 or more troughs 25–120 s apart; ports ECGDex detectCVHR)',
        cvhrTier: 'emerging'
      };
      /* PER-BEAT INTERVALS ON THE BUS (INTERVAL-SERIES-EXPORT).
         PpgDex computed PPI twice — once from pulse FEET, once from PEAKS — voted a spine between
         them, Malik-corrected it, and exported neither. Unlike ECGDex there was not even an app
         button: the only interval series this sensor has was unreachable except by re-running the DSP.
         That is worse than it sounds, because the device's own `_PPI.txt` is often header-only and its
         `_HR.txt` is all-zero, so the computed series is not a second opinion — it is the ONLY one.

         Same motivation as ECGDex's block: the published joint clock-skew framework — Abdessalem K.
         (2026), "A software-only framework for synchronization of independently clocked cardiac-linked
         biomedical signals", Meas Sci Technol
         (doi:10.1088/1361-6501/ae6a09) — reduces the CLOCK-ONLY term of its synchronisation error to
         0.2-0.4 ms between independently-clocked sensors from IBI sequences alone (the clock-only
         residual, NOT end-to-end accuracy: total IBI RMSE after correction is 3.254-4.219 ms), and this suite exported none of its three. */
      out.timeseries = {
        doc: '5-min epochs — primary cross-node feed (posture rides on epochs[].position).',
        epochs: (r.epochs || []).map(function (e) {
          return {
            tMin: e.tMin,
            tMs: ppgEpochMs(r, e),
            hr: nz(e.hr),
            /* Repeated at the EXPORT seam, not only on the internal epoch — this projection is a
               whitelist, so a label added upstream never leaves the node. That is exactly how the
               first attempt shipped inert: the bundle carried the string, every golden read
               `hrStat: undefined`. `rate-of-mean`, same statistic as ECGDex — but note this leg is
               integer-rounded where ECGDex keeps a decimal (R5-HR-TRIPLET-FOLLOWUPS). */
            hrStat: 'rate-of-mean',
            rmssd: nz(e.rmssd),
            sdnn: nz(e.sdnn),
            lfhf: nz(e.lfhf),
            /* INTEGRATOR-COMPARATORS A1 — the epoch rate (HF peak, RSA), under the name of ECGDex. */
            resp: nz(e.respRate),
            /* #11 — `lfhf` leaves the node with the span it was computed over, so a consumer never
               has to read the 5-min window as the support. A band with no resolvable bin in it is
               null and names why. */
            spanSec: nz(e.spanSec),
            /* F1 · `spanSec` is last-minus-first, so these two say how much of it carries beats.
               A consumer comparing two epochs' `lfhf` can now see which rests on a filled span. */
            coveredSpanSec: nz(e.coveredSpanSec),
            maxBeatGapSec: nz(e.maxBeatGapSec),
            ...(e.bandReason ? { bandReason: e.bandReason } : {}),
            /* The seam is a whitelist, so the share leaves the node only because it is named here.
               `omittedOf` travels with it: a share with no population is not a measurement. */
            omittedIntervals: nz(e.omittedIntervals),
            omittedOf: nz(e.omittedOf),
            omittedPct: nz(e.omittedPct),
            ...(e.omittedPctReason ? { omittedPctReason: e.omittedPctReason } : {}),
            /* 🔴 F2 (item 319) · the whitelist drops what it does not name, so the checked set
               leaves the node only because it sits here. `beats` beside it counts the eligible
               intervals, and the rate rests on this one. */
            keptIntervals: nz(e.keptIntervals),
            motionIndex: nz(e.motionIndex),
            ledAgreementPct: nz(e.ledAgreementPct),
            position: e.position || 'unknown',
            positionConf: nz(e.positionConf),
            /* The seam above says it: this projection is a whitelist, so the refusal token the epoch
               now carries leaves the node only because it is named here. Present only on a refusal,
               which keeps a fully measured epoch byte-stable. */
            ...(e.positionReason ? { positionReason: e.positionReason } : {}),
            headingDeg: nz(e.headingDeg),
            // §3a: `!!` collapsed "no posture datum" into "clean field". Tri-state survives the export.
            magInterference: e.magInterference == null ? null : !!e.magInterference
          };
        })
      };
      /* ATTACHED ONLY WHEN NON-EMPTY, so a record without beats carries no field rather than an empty
         array a consumer would read as "measured, and flat" — and so existing fixtures stay inert. */
      if (r.nn && r.nn.length && r.tt && r.tt.length === r.nn.length) {
        out.timeseries.ppi = {
          doc: 'Per-beat PPI from the SELF-COMPUTED optical spine (3-LED consensus → buildPPI → Malik correctRR) — the device _PPI.txt is often header-only and its _HR.txt all-zero, so this is the ONLY interval series for this sensor, not a second opinion. `spine` names which fiducial won (foot or peak). tSec[i] is the beat time in seconds from startEpochMs; ms[i] is the interval ENDING at that beat. Beat times are EXPLICIT, never reconstructed by cumulative sum — a dropout would otherwise be closed silently and every later beat shifted.',
          spine: r.ppiSpine || null,
          n: r.nn.length,
          tSec: r.tt.map(function (v) {
            return +v.toFixed(3);
          }),
          ms: r.nn.map(function (v) {
            return Math.round(v);
          }),
          /* WHICH INTERVALS ARE MEASUREMENTS. 1 = interpolated, not observed.
             ↻ SINCE PUNCH LIST #2 THIS IS INVARIANTLY ZERO, and that is the fix rather than a
             regression. `correctRR` no longer interpolates a rejected interval — it EXCLUDES it — so
             the emitted series contains no fabricated beat and the mask's original job ("tell the two
             apart, because rMSSD over interpolated beats is not a measurement of anything") is now
             done BY CONSTRUCTION. The example that motivated it was real: the first four PPI of a
             real night read 1190, 1190, 1190, 1190 — the running median, not four identical
             heartbeats. Those intervals are simply absent now.
             The field is KEPT rather than dropped: it is a published contract, a consumer that
             branches on it still gets a correct and aligned answer, and a future path that
             reintroduces interpolation would have somewhere honest to say so. How many were refused
             is reported separately by `quality.correctionRatePct` / `correctRR().nDropped`.
             ⚠️ It is built from `nn`, NOT from `ppiFlags`: flags stay INPUT-aligned (see correctRR's
             return note) so `ppiFlags.length !== nn.length` after any rejection, and the old
             length-guard here — correctly — refused to emit a misaligned mask and returned `null`.
             That guard is what caught this change in `verify-fixtures` rather than in the corpus-less
             suite, which cannot see it. */
          corrected: r.nn.map(function () {
            return 0;
          }),
          /* HOW MUCH TO TRUST EACH BEAT — the fused-weight hat's `c` (TCH-FUSED-ROBUST-HAT).
             density × SQI vs the record's own medians, AF-safe; low only where beat-density is an
             upper outlier AND SQI is depressed — i.e. residual optical over-detection (the dicrotic
             notch counted as a second beat), which on this corpus is the dominant Verity failure.
             Distinct from `corrected` (an interpolation FLAG) and from epochs[].sqi (a 5-min mean):
             this is the per-beat weight `analysis-stats.js tchSigmasFused` multiplies in. Unlike
             ECGDex's twin, NO beat is dropped on this value here — the full spine ships and the
             consumer weights it, so a low-c stretch stays visible rather than becoming a silent gap. */
          conf: r.ppiConf && r.ppiConf.length === r.nn.length ? r.ppiConf.slice() : null,
          /* WHICH INTERVALS STRADDLE A GAP — as `[first, n]` runs over THIS series' index
             space. The surge search takes its own mask from `tSec` (`PPGDSP.surgeHoles`) since 2026-12-28, decoded by `PPGDSP.maskFromRuns(runs, n)`. It travels here, in
             the block that carries the series it indexes, rather than beside `apnea.cvhrEvents`:
             the runs are meaningless without `tSec`/`ms`, and two homes for one index space is how
             an off-by-one gets published.
             Residue `2026-10-19-the-cvhr-gap-mask-does-not-leave-the-node`. `quality.nGapSpanIntervals`
             shipped a COUNT and the mask stayed inside `analyze`, so a consumer recomputing CVHR
             rebuilt the time-gap half from this `tSec` axis with a `> 10 s` rule and could not
             recover the bridged half at all. That rebuild cannot see a SHORT hole either: the node's
             rule is two samples (16 ms at 125.7 Hz), so a 95 ms dropout invalidates an interval and
             leaves `tSec` looking contiguous — measured in the suite as one CVHR event of
             disagreement on a planted twin, and measured on the corpus as 68 of 418 eligible streams
             refusing a recomputation by 1 to 8 events.
             §∅ — `[]` is "computed, and no interval straddles a gap", which is the common case. The
             key is absent only where this whole block is (no kept series), so an absent key is never
             a zero. */
          spansGapRuns: r.spansGapRuns || null
        };
      }
    }
    return out;
  }

  // Headless public surface — parse → analyze (REAL pipeline) → shared node-export.
  // Accepts a Polar Sense `*_PPG.txt` string, {text}, an already-parsed rec {ch:[…]},
  // or the canonical ppg SignalFrame (samples PACKS the multi-channel optical waveform).
  /* A caller-supplied `source` is a machine TAG, never an input name. The export scrub decides
     `recording.source` by SHAPE (`export-schema.js` `_tagNotPath`), so a label with no path
     separator and no dotted extension survives a scrubbed export — row
     `2026-11-08-the-scrub-source-guard-keeps-an-extensionless-filename`. A name and a tag cannot be told
     apart by shape, so the WRITER decides: this node takes only its own kebab-case tag form and
     keeps its parser's tag otherwise. EXPORT-SOURCE-KEY-KINDS §3 — the boundary guard stays the
     tripwire and stops being the remedy. A caller holding a file NAME has no route here.
     The refused value is never copied anywhere. */
  var _SRC_TAG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  function _sourceTag(v) {
    return typeof v === 'string' && v.length <= 40 && _SRC_TAG_RE.test(v);
  }

  function ppgComputeResult(input, opts) {
    opts = opts || {};
    var rec;
    if (input && input.samples && input.samples.ch && Array.isArray(input.samples.ch)) {
      // Canonical ppg SignalFrame (signal-frame.js): samples PACKS the parsed optical waveform
      // ({ch:[F32×3], amb, relSec, n, durSec, length:n}). PPG is 100+ Hz, so per-sample row
      // objects would be millions — the typed-array channels ride through `samples` instead, with
      // fs/t0Ms/offsetMin on the frame (ECG-like). signal-orchestrate.emitPpgNodeExport hands this
      // shape STRAIGHT to compute(), so rebuild the parsePPG-shaped rec DIRECTLY from the frame's
      // own already-parsed channels (the polar-sense-ppg adapter already ran PpgDex.parsePPG — do
      // NOT re-parse). Without this branch the orchestrate PPG path throws (the {text}/rec branches
      // below both miss a samples frame — the §1 compute()-shape gap that bit GlucoDex).
      var s = input.samples;
      var n = s.n != null ? s.n : s.ch[0] ? s.ch[0].length : 0;
      var fs = input.fs != null ? input.fs : s.fs;
      var relSec = s.relSec;
      /* §∅ — A SAMPLE RATE THAT WAS NOT MEASURED IS NULL, NEVER 1. Both arms below used to read
         `fs || 1`, so a frame carrying neither `input.fs` nor `samples.fs` silently got a 1 Hz axis:
         measured on the synthetic Verity frame, a 540-second recording became 95,039 seconds — 176× —
         and every beat time rode that axis through `rec.relSec` → `footSec`. An absent rate is not
         reduced coverage, it is the absence of the time axis itself, so this REFUSES rather than
         annotating (the 2026-09-17 ruling: a discontinuity refuses, reduced coverage annotates).
         NARROW BY CONSTRUCTION: fs is only needed to BUILD an axis, so a frame that already carries
         `relSec` and `durSec` never reaches this and is not convicted — pinned by two legs of the
         `PpgDex §∅` group. Rows ppgdex-dsp.js:6193 / :6203 of ABSENCE-SURVEY-2026-09-22. */
      var fsUsable = typeof fs === 'number' && isFinite(fs) && fs > 0;
      var needFs = !relSec || (s.durSec == null && n > 1);
      if (needFs && !fsUsable) {
        throw new Error(
          'PpgDex.compute: this ppg SignalFrame carries no usable sample rate (neither input.fs nor samples.fs) and ' +
            (!relSec ? 'no relSec to read one from' : 'no durSec') +
            ', so the time axis cannot be built — refusing rather than assuming 1 Hz (CLAUDE.md §∅: a rate that was not measured is null, never a number)'
        );
      }
      if (!relSec) {
        relSec = new Float64Array(n);
        for (var i = 0; i < n; i++) relSec[i] = i / fs;
      }
      /* ── THE PARSED RECORD CROSSES THE FRAME BOUNDARY WHOLE (Tern #25259, Swift #25232) ───────────
         The two adapters ran `parsePPG`, and this arm then built the record again from a fixed key
         list. Each key outside the list was lost: `clockResyncs`, `hostAxis`, `spans`, `gap`,
         `endEpochMs`, the rate fields and the row counts. Made-up input: 300 s at 55 Hz with a
         counter step of -100 s. The text road refused the measurement with `clock-seam`. The frame
         road gave a measurement block, 0 resyncs and `device-only`.
         The adapter now sends the record beside `samples` (`parsedRec`), and this arm uses it.
         A second key list was the cause, so a longer list is not the repair.
         THE RECORD WINS ONLY WHILE IT STILL DESCRIBES THE FRAME: the channel list and the time axis
         are the same objects, and the rate and the start are the same values. A step that replaces
         one of them makes the record a description of other samples, and the key list below runs.
         The fields that the orchestrator adds to the frame still reach the result. */
      var pr = input.parsedRec;
      var prSame = !!pr && pr.ch === s.ch && (s.relSec == null || pr.relSec === s.relSec) && (input.fs == null || pr.fs === input.fs) && (input.t0Ms == null || pr.t0Ms === input.t0Ms);
      if (prSame) {
        rec = Object.assign({}, pr);
        if (input.acc) rec.acc = input.acc;
        if (input.gyro) rec.gyro = input.gyro;
        if (input.magn) rec.magn = input.magn;
        if (input.devicePPI) rec.devicePPI = input.devicePPI;
        if (input.markers) rec.markers = input.markers;
        if (s.site) {
          rec.site = s.site;
          rec.siteSource = s.siteSource || 'declared';
        }
      } else {
        rec = {
          ch: s.ch,
          amb: s.amb || null,
          relSec: relSec,
          n: n,
          fs: fs,
          t0Ms: input.t0Ms != null ? input.t0Ms : s.t0Ms != null ? s.t0Ms : null,
          offsetMin: input.offsetMin != null ? input.offsetMin : null,
          durSec: s.durSec != null ? s.durSec : n > 1 ? (n - 1) / fs : 0,
          /* §1.4 — derive site here too, by the SAME rule as the text path. Omitting it let the export's
             `rec.site || 'wrist'` fallback stamp every frame-routed recording 'wrist'. A declared site
             (`s.site`) wins if an adapter ever carries one; otherwise it is the layout fact, and
             `siteSource` stays 'device-default' so a grader can still tell a default from a declaration. */
          site: s.site || deriveSiteFromLayout(s.ch, n, s.dual),
          /* A site that the frame gives is a declared site (Tern #25259, L3). The line gave
             'device-default' for it, which is the word for a site read from the optical layout. */
          siteSource: s.siteSource || (s.site ? 'declared' : 'device-default'),
          acc: input.acc || null,
          gyro: input.gyro || null,
          magn: input.magn || null,
          devicePPI: input.devicePPI || null,
          markers: input.markers || null,
          /* THE SEAM SIDECAR, carried across the frame boundary by `polar-sense-ppg` / `o2ring-ppg`
             (SEAM-SIDECAR-CONSUMPTION §4). This branch rebuilds the rec from the frame, so a key the
             adapter carried and this rebuild omitted would be a sidecar read and then discarded. `null`
             when the drop carried none, which `_ppgSeamState` reads as 'no-seam-sidecar' — UNKNOWN,
             never a clean night. */
          seamsSidecar: input.seamsSidecar || null,
          recordedSeams: input.recordedSeams || null,
          recordedSeamsReason: input.recordedSeamsReason || null,
          /* ∅ THIS RECORD COMES FROM A KEY LIST, SO IT DOES NOT CARRY THE COUNTER-STEP SCAN. The count
             of resyncs is unknown here, and the timing block must not publish 0 for it. */
          clockScanReason: 'this frame carries no parsed record, so the counter-step scan of the parse did not reach this result'
        };
      }
    } else if (input && Array.isArray(input.ch)) {
      rec = input; // already a parsed rec (app / test path)
    } else {
      var text =
        typeof input === 'string' ? input : input && typeof input.text === 'string' ? input.text : input && input.samples && typeof input.samples.text === 'string' ? input.samples.text : null;
      if (text == null) throw new Error('PpgDex.compute: need a Polar Sense *_PPG.txt string, {text}, a parsed rec {ch:[…]}, or a ppg SignalFrame {samples:{ch:[…]}}.');
      /* §∅ P5 clause 2 — `runsText` is the `_PPGRUNS.txt` companion's bytes when the caller
         attached one. Added LAST and OPTIONAL: every existing caller keeps its exact behaviour and
         `parsePinnedRuns(undefined)` returns null, so the no-sidecar path is unchanged. */
      /* `seamsText` joins on the same footing (SEAM-SIDECAR-CONSUMPTION §4): the orchestrated road
         pairs `…_PPGSEAMS.txt` as its 'seams' companion and `polar-sense-ppg` / `o2ring-ppg` hand the
         bytes here, so a Unifier-routed night reads the channel the browser road reads. */
      rec = parsePPG(text, { timebase: opts.timebase, runsText: opts.runsText, seamsText: opts.seamsText });
    }
    if (_sourceTag(opts.source)) rec.source = opts.source;
    if (opts.fname && !rec.fname) rec.fname = opts.fname;
    return analyze(settleRecord(rec, opts.epochWindow), null);
  }

  /* `compute()` IS the node-export road, and nothing else. The session it builds is now reachable on
     its own through `ppgComputeResult`, which is the road a committed fixture and a headless test
     take to the SUMMARY payload. The split carries the sidecar discipline with it: every caller
     still reaches `parsePPG` through one function that passes `runsText` and `seamsText`, so no new
     caller reads bytes off a file without the validity companion beside them. */
  function compute(input, opts) {
    return ppgBuildNodeExport(ppgComputeResult(input, opts), opts || {});
  }

  /* ── THE SUMMARY EXPORT, HEADLESS ──────────────────────────────────────────────────────────────
     Row 2026-11-24-four-nodes-summary-export-payload-has-no-known-answer. This payload is the file
     the app's JSON button downloads, and it lived inline in `ppgdex-app.js buildV2`, where no
     committed fixture could reach it. A fabricated value in it reded nothing: the source pins in
     `tests/dex-tests.js` read named keys and never the bytes. It moves here beside
     `ppgBuildNodeExport`, so the app road and a committed fixture read ONE builder.
       r               — the recording `analyze()` returns, which is the app's session object
       opts.kernel     — the DexKernel namespace | null
       opts.provenance — GangliorProvenance.stamp() | null   (the key is always present)
       opts.generated  — ISO string, defaulting to now at call time
     Those three app-realm reads were the only ones this body carried. Everything else is arithmetic
     over `r`. Field ORDER matches the app's historical payload byte-for-byte. */
  function ppgBuildSummaryExport(r, opts) {
    opts = opts || {};
    /* Verbatim from `ppgdex-app.js`, where the same helper still serves its render-path callers. The
       body is copied and never re-derived: a different rounding rule would move the bytes of every
       epoch field below, and the fixture would then pin the new rule instead of the old payload. */
    const _round = (v, d = 2) => (v == null || typeof v !== 'number' || !isFinite(v) ? (v == null ? null : v) : +v.toFixed(d));
    const fq = r.freq || {};
    const m = r.morph;
    // ONE device answer per export, from the one place any surface may ask (#9465).
    const _devIdent = deviceIdentity(r);
    const _siteFields = ppgSiteFields(r);
    const epochs = r.epochs.map((e) => ({
      tMin: e.tMin,
      tMs: ppgEpochMs(r, e),
      beats: e.beats,
      hr: _round(e.hr, 1),
      meanRR: _round(e.meanRR, 1),
      rmssd: _round(e.rmssd, 2),
      sdnn: _round(e.sdnn, 2),
      pnn50: _round(e.pnn50, 1),
      lf: ppgEpochBandMs2(e.lf),
      hf: ppgEpochBandMs2(e.hf),
      lfhf: _round(e.lfhf, 3),
      respRate: _round(e.respRate, 1),
      pi: _round(e.pi, 2),
      // The key is present only beside a refused index, so an epoch with a value keeps its shape.
      ...(e.piReason ? { piReason: e.piReason } : {}),
      motionIndex: _round(e.motionIndex, 3),
      ledAgreementPct: _round(e.ledAgreementPct, 0),
      position: e.position || 'unknown',
      positionConf: _round(e.positionConf, 2),
      headingDeg: _round(e.headingDeg, 1),
      // §3a: null = no posture datum for this epoch, NOT "the field was clean".
      magInterference: e.magInterference == null ? null : !!e.magInterference
    }));
    return {
      kernel: opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'PpgDex',
        nodeVersion: '1.0',
        generated: opts.generated || new Date().toISOString(),
        provenance: opts.provenance !== undefined ? opts.provenance : null, // R1: build + input fingerprints
        doc: 'Single-signal wrist-PPG node. Floating wall-clock tMs (Clock Contract). Single-site → no SpO₂/PTT/BP; 2-site fusion lives in the Integrator.',
        units: { ppi: 'ms', rmssd: 'ms', sdnn: 'ms', hr: 'bpm', power: 'ms^2', pi: '%', riseTime: 'ms', ai: '%', motionIndex: '0..1', headingDeg: 'deg', positionConf: '0..1' }
      },
      recording: {
        /* EXPORT-SOURCE-KEY-KINDS — this key held the upload filename, while every other node writes a
           semantic tag here, and so does this node's OWN DSP builder. A consumer cannot tell the two
           kinds apart: `signal-orchestrate.js` dispatches on `recording.source === 'welltory'`. So a
           filename here was a value no consumer reads, sitting in a key one consumer routes on.
           Measured over the committed corpus: 441 of 442 values are tag-shaped, and the single
           path-shaped value is this builder's. The tag now matches the DSP sibling. The upload
           filename rides a key that MEANS a filename, and `recording.fname` is undeclared in the
           export allow-list, so the scrub drops it and names it in the drop report — what the
           contract already does with every identifier route. */
        source: 'ppg',
        fname: r.fname || null,
        /* EXPORT-PATH-UNREACHABLE-FOLLOWUPS-IV — the device string was HARDCODED to "Polar Sense", so an
           O2Ring finger recording exported a file claiming it came from a Polar Verity worn on the
           wrist. Observed on a real night: source "Wellue_O2Ring-S_..._PPG.txt", device "Polar Sense".
           A provenance field that names the wrong instrument is worse than an absent one.
           The device now follows the SAME evidence as the site — the optical layout the DSP already
           read — and `siteSource` beside it says how strong that evidence is ('device-default' =
           inferred from the layout, 'declared' = the wearer said so). No new inference is invented
           here; the lie is simply removed. */
        /* #9465 defect 4, second half — the last arm of that ternary still named a Verity for any
           non-Muse non-finger input. `deviceIdentity` holds the same four branches and returns null
           with a reason where none of them has evidence, so an unnamed device exports as UNKNOWN
           and never as a default name (§∅). The reason rides beside it, because a consumer cannot
           tell a device nobody named from one this builder forgot. */
        device: _devIdent.device,
        deviceReason: _devIdent.deviceReason,
        /* Emitted by the DSP's builder since #626 and missing from this one — the sibling-divergence
           class again: two builders for one export, and only one of them told you where the signal
           was taken from. Verbatim from hrvBuildNodeExport's siblings so the app and compute() agree. */
        site: _siteFields.site,
        siteSource: _siteFields.siteSource,
        siteReason: _siteFields.siteReason,
        sampleRateHz: r.fs,
        durationSec: Math.round(_recordedDurSec(r)),
        durationMin: r.durMin,
        startEpochMs: r.t0Ms,
        ...settleExportKeys(r),
        ...filePartsKeys(r),
        offsetMin: r.offsetMin,
        beats: r.nPulses,
        channel: r.channel,
        epochs5min: r.epochs.length,
        tier: r.tier,
        cpapInUse: r.cpapInUse != null ? r.cpapInUse : r.profile && r.profile.cpap != null ? r.profile.cpap : null,
        /* THE SHARED TIMING BLOCK, ON THIS ROAD TOO (DEVICE-TIME-HANDLING-2026-10-29 U5). This
           payload declares `schema.name: ganglior.node-export`, and that schema obliges the block on
           every `recording` object. The app's inline builder never reached it, so the summary a
           reader downloads declared the contract and omitted the block, while both node-export
           fixtures carried it. The suite found it the moment this payload gained a committed fixture:
           `equiv:ppgdex_summary_export carries recording.timing - absent`. One function now serves
           both builders, so the two roads cannot disagree about the timebase. */
        timing: ppgTimingBlock(r)
      },
      quality: {
        analyzablePct: r.analyzablePct,
        cleanBeatPct: r.cleanBeatPct,
        coveragePct: r.coveragePct,
        meanSQI: r.meanSQI,
        meanSQIReason: r.meanSQIReason != null ? r.meanSQIReason : null,
        /* PQ-1 · the population of the three scores above, and the denominator of the share below.
           A consumer that reads `meanSQI` without them cannot tell a scored night from one whose
           inertial lane went blank under the beats. They ride only where they exist. */
        ...(r.nBeatsScored != null ? { beatsScored: r.nBeatsScored, beatsMotionUncovered: r.nBeatsMotionUncovered } : {}),
        // S2 · one of three states reaches a 0 beat count; the cause names which, where it is 0.
        ...(r.nBeatsReason ? { beatsReason: r.nBeatsReason } : {}),
        motionRejectedPct: r.motionRejectedPct,
        motionRejectedPctReason: r.motionRejectedPctReason,
        ...(r.nBeatsMotionExamined != null ? { beatsMotionExamined: r.nBeatsMotionExamined } : {}),
        correctionRatePct: r.correctionRate,
        ledAgreementPct: r.ledAgreementPct != null ? r.ledAgreementPct : null,
        ledAgree3of3Pct: r.ledAgree3of3Pct != null ? r.ledAgree3of3Pct : null,
        droppedBeats: r.nDroppedBeats != null ? r.nDroppedBeats : null,
        magInterferencePct: r.magInterferencePct != null ? r.magInterferencePct : null,
        deviceAgreementPct: r.validation && r.validation.usable ? r.validation.deviceAgreementPct : null
      },
      hrv: {
        ...(r.timingCompare ? { timingCompare: { ...r.timingCompare } } : {}),
        time: {
          meanRR: r.meanRR,
          hr: r.dispHr,
          // S3 · the population behind the rate, on this road too (the keys the record now carries).
          hrBasis: r.dispHrBasis == null ? null : r.dispHrBasis,
          hrAcceptedBeats: r.dispHrAcceptedBeats == null ? null : r.dispHrAcceptedBeats,
          sdnn: r.sdnn,
          rmssd: r.rmssd,
          pnn50: r.pnn50,
          lnRMSSD: r.lnRMSSD,
          triIdx: r.triIdx,
          sdnnIndex: r.sdnnIndex != null ? r.sdnnIndex : null,
          sdnnRobust: r.sdnnRobust != null ? r.sdnnRobust : null,
          sd2Robust: r.sd2Robust != null ? r.sd2Robust : null,
          window: 'wholeRecord',
          units: 'ms',
          lowConfidence: !!r.hrvLowConfidence,
          lowConfidenceReason: r.hrvLowConfidenceReason || null,
          windowNote: 'sdnn/rmssd are whole-record (single-site PPG); per-5-min values live in epochs[]. Directly comparable to another node\u2019s wholeRecord SDNN/RMSSD.',
          sdnnNote:
            'whole-record sdnn runs high on optical (SDANN/baseline-wander inflation, ~+26% vs chest ECG). sdnnIndex = mean of per-5-min SDNN (~+18%); sdnnRobust = quality-gated MEDIAN of per-5-min SDNN (~+3.5% vs ECG truth) \u2014 use sdnnRobust for cross-node SDNN comparison.'
        },
        poincare: { sd1: r.sd1, sd2: r.sd2, sd1sd2: r.sd1sd2, ellipseArea: r.ellArea },
        frequency: {
          vlf: fq.vlf,
          lf: fq.lf,
          hf: fq.hf,
          lfhf: fq.lfhf,
          lfnu: fq.lfnu,
          hfnu: fq.hfnu,
          totalPower: fq.totalPower,
          method: 'Lomb-Scargle',
          /* F1 · the span the five figures above rest on, and how much of it carries beats. */
          spanSec: fq.spanSec != null ? fq.spanSec : null,
          coveredSpanSec: fq.coveredSpanSec != null ? fq.coveredSpanSec : null,
          maxBeatGapSec: fq.maxBeatGapSec != null ? fq.maxBeatGapSec : null,
          lowConfidence: !!r.hrvLowConfidence,
          lfRobust: r.lfRobust != null ? r.lfRobust : null,
          hfRobust: r.hfRobust != null ? r.hfRobust : null,
          lfhfRobust: r.lfhfRobust != null ? r.lfhfRobust : null,
          hfRobustLowMotion: r.hfRobustLowMotion != null ? r.hfRobustLowMotion : null
        },
        nonlinear: { dfaAlpha1: r.dfa1, sampEn: r.sampen, ...(r.sampen == null && r.sampenReason ? { sampEnReason: r.sampenReason } : {}) },
        confidence: r.hrvConfidence || null
      },
      /* PPGV (Kiselev 2024, doi:10.3390/biomedicines12092088) — the three dimensionless figures only.
         No absolute power leaves the node: the optical gain is unknown, so it compares across nothing.
         `null` with `reason` when the record carries no amplitude scale or no valid window. */
      pulseAmplitudeVariability: r.pav
        ? {
            lfPct: r.pav.lfPct,
            hfPct: r.pav.hfPct,
            lfhf: r.pav.lfhf,
            reason: r.pav.reason,
            method: r.pav.method,
            windowSec: r.pav.windowSec,
            stepSec: r.pav.stepSec,
            minBeats: r.pav.minBeats,
            nWindows: r.pav.nWindows,
            nWindowsReadable: r.pav.nWindowsReadable,
            nWindowsValid: r.pav.nWindowsValid,
            nBeats: r.pav.nBeats,
            nBeatsRejected: r.pav.nBeatsRejected,
            refusals: r.pav.refusals,
            windows: r.pav.windows,
            caution: r.pav.caution
          }
        : null,
      // DEEP-AUDIT §19 — the raw profile shipped the POPULATION DEFAULT (42 y · M · 80 kg · 178 cm) as
      // though the user had entered it. Split it: `profile` = only what was actually entered/detected,
      // `assumedDefaults` = the priors COMPUTE ran on. Tolerates a profile with no _origins (legacy).
      personalization: {
        profile: (function () {
          var pr = r.profile || null;
          if (!pr || typeof pr !== 'object') return pr || null;
          var o = pr._origins || null;
          var ent = function (f, v) {
            return o && (o[f] === 'you' || o[f] === 'detected') ? v : null;
          };
          return {
            age: ent('age', pr.age),
            sex: ent('sex', pr.sex),
            weight: ent('weight', pr.weight),
            height: ent('height', pr.height),
            elev: ent('elevation', pr.elev),
            cpap: ent('cpap', pr.cpap),
            hrmax: pr.hrmax > 0 ? pr.hrmax : null,
            rhr: pr.rhr > 0 ? pr.rhr : null,
            vo2gt: pr.vo2gt > 0 ? pr.vo2gt : null,
            note: 'Only what the user entered/selected, or a node detected. null = left on auto/default.'
          };
        })(),
        assumedDefaults: (function () {
          var pr = r.profile || null;
          if (!pr || typeof pr !== 'object') return null;
          var o = pr._origins || null;
          var asm = function (f, v) {
            return o && (o[f] === 'you' || o[f] === 'detected') ? null : v;
          };
          return {
            age: asm('age', pr.age),
            sex: asm('sex', pr.sex),
            weight: asm('weight', pr.weight),
            height: asm('height', pr.height),
            elev: asm('elevation', pr.elev),
            source: 'population norm (NHANES age×sex) — the value the analysis ran on',
            note: 'NOT a measurement of this person.'
          };
        })(),
        /* `ansReadinessScore` REMOVED 2026-12-23 (owner ruling, board #19919): a linear map of rMSSD with
           no external source. The key is absent, not null, so no reader takes a default from it. */
        ansAge: null /* ANS Age REMOVED 2026-06-21 (external-review WP-A); null for node-export back-compat. */,
        restingHR: r.rhrEff,
        /* The source of `restingHR`: 'profile' (entered), 'record', 'detected' (an earlier record) or
           'session-mean' (not a resting rate). `restingHRHoldReason` says why this record gave none. */
        restingHRBasis: r.rhrBasis ?? null,
        restingHRHoldReason: r.rhrHoldReason ?? null,
        vo2maxEst: r.vo2adj,
        expectedRmssd: r.expRmssd
      },
      apnea: r.longRec ? { screen: 'CVHR (PPI-derived bradycardia-rebound)', note: 'screen not diagnosis', index: null } : null,
      /* §∅ — NO MORPHOLOGY IS NOT MORPHOLOGY OF ZERO. This block read its fields off
         `r.morph || {}`, so a record with no builder shipped `dicroticNotchPresent: false` — a
         measured-looking "no notch" — beside an empty `perWindow` array. The block now refuses as
         one, and `morphologyReason` carries the DSP's named cause, so a consumer can separate an
         absent builder from a pulse that carried no notch. `apnea` above refuses the same way. */
      morphology: m
        ? {
            riseTimeMs: m.riseTimeMs,
            crestTimeMs: m.crestTimeMs,
            /* §∅ — AND THE SAME RULE ONE STATE DEEPER. The `!!` read a REFUSED template as a
               measured "no notch", which is the shape the block comment above names for an absent
               builder. Three states travel now: true, false, and null with the refusal's reason. */
            dicroticNotchPresent: m.dicroticNotchPresent == null ? null : !!m.dicroticNotchPresent,
            dicroticNotchReason: m.dicroticNotchReason != null ? m.dicroticNotchReason : null,
            augmentationIndexPct: m.augmentationIndexPct,
            reflectionIndex: m.reflectionIndex,
            pulseWidthMs: m.pulseWidthMs,
            pulseWidthReason: m.pulseWidthReason != null ? m.pulseWidthReason : null,
            notchTimeMs: m.notchTimeMs,
            sdppgBA: m.sdppgBA,
            sdppgAGI: m.sdppgAGI,
            perfusionIndexPct: m.perfusionIndexPct,
            /* THE POPULATION BEHIND THE INDEX, and behind the template. A reader cannot weigh either
               number without the span it covered and the beats it dropped. */
            perfusionIndexSpan: m.perfusionIndexSpan != null ? m.perfusionIndexSpan : null,
            perfusionIndexCoveredAc: m.perfusionIndexCoveredAc != null ? m.perfusionIndexCoveredAc : null,
            perfusionIndexCoveredDc: m.perfusionIndexCoveredDc != null ? m.perfusionIndexCoveredDc : null,
            perfusionIndexReason: m.perfusionIndexReason != null ? m.perfusionIndexReason : null,
            medianBeat: m.medianBeat
              ? {
                  fs: m.medianBeat.fs,
                  pre: m.medianBeat.pre,
                  nUsed: m.medianBeat.nUsed,
                  nEligible: m.medianBeat.nEligible != null ? m.medianBeat.nEligible : null,
                  nAbsentSkipped: m.medianBeat.nAbsentSkipped != null ? m.medianBeat.nAbsentSkipped : null,
                  nFlatSkipped: m.medianBeat.nFlatSkipped != null ? m.medianBeat.nFlatSkipped : null,
                  nLowQualitySkipped: m.medianBeat.nLowQualitySkipped != null ? m.medianBeat.nLowQualitySkipped : null,
                  samples: Array.from(m.medianBeat.beat).map((v) => +v.toFixed(4))
                }
              : null,
            perWindow: m.perWindow || [],
            perWindowReason: m.perWindowReason != null ? m.perWindowReason : null,
            /* `tMin` of a window counts from the first analysed sample, and `tMin` of an epoch counts from
               `startEpochMs`. This is the second of the file at minute 0 of the windows (Tern #31011). */
            perWindowStartSec: m.perWindow && m.perWindow.length && r.relSec && Number.isFinite(r.relSec[0]) ? +r.relSec[0].toFixed(3) : null
          }
        : null,
      morphologyReason: r.morphReason != null ? r.morphReason : null,
      /* PER-CHANNEL DETECTOR AGREEMENT (three-cornered hat over the 3 optical channels). Exported so
         the Integrator can weigh a node's beat timing without a reference, the way it does
         `validation.stability`. ⚠️ `scope` is part of the payload, not decoration: this is per-channel
         NOISE and it is structurally blind to any error common to all three channels. The Verity's six
         LEDs are one wavelength in a ring around a shared front end, so motion, contact and perfusion
         cancel — and a wrong polarity is agreed by all three (#1200). `polarity`/`polarityFlipped`
         ship with it so a consumer cannot read the agreement without the orientation behind it. */
      channelStability: r.channelStability
        ? {
            channels: r.channelStability.channels.map((c) => ({ sigmaShortestMs: c.sigmaShortestMs, sigmaLongestMs: c.sigmaLongestMs, slope: c.slope })),
            beatsTripled: r.channelStability.nTriples,
            triplePct: r.channelStability.triplePct,
            tau0Sec: r.channelStability.tau0Sec,
            negativeVarianceTaus: r.channelStability.negativeVarianceTaus,
            independent: r.channelStability.independent,
            polarity: r.channelStability.polarity,
            polarityFlipped: r.channelStability.polarityFlipped,
            scope: r.channelStability.scope,
            method:
              'three-cornered hat: sigma_i(tau)^2 = 1/2(AVAR(i-j)+AVAR(i-k)-AVAR(j-k)) over the pairwise beat-time differences; reference-free, and a negative split means the channels are not independent at that tau'
          }
        : null,
      validation:
        r.validation && r.validation.usable
          ? {
              deviceAgreementPct: r.validation.deviceAgreementPct,
              meanAbsDevMs: r.validation.meanAbsDevMs,
              beatsCompared: r.validation.nSelf,
              correctedPct: r.correctionRate,
              // WHICH firmware produced the comparison. A consumer that cannot tell a wrist device's
              // interval estimate from a finger ring's cannot weigh the result — different sensor,
              // different site, different detector.
              source: r.validation.source,
              // Per-metric deltas, so a reader is not left with a mean-only blend that structurally
              // cannot see the variability rows.
              dMeanPct: r.validation.dMean,
              dRMSSDPct: r.validation.dRMSSD,
              dSDNNPct: r.validation.dSDNN,
              /* DETECTOR STABILITY vs AVERAGING TIME — the Allan-deviation leg. Present only for the
                 marker source, where both detectors sit on ONE axis (see the DSP note). `slope` is the
                 load-bearing field: −1 means the disagreement is pure jitter that averages away, so a
                 SUSTAINED divergence is a real fault; 0 would mean a floor averaging cannot remove.
                 `optimalTauSec` is the averaging window a consumer should actually use for this pair. */
              stability: r.validation.stability
                ? {
                    slope: r.validation.stability.slope,
                    noise: r.validation.stability.noise,
                    meaning: r.validation.stability.meaning,
                    beatsPaired: r.validation.stability.nPaired,
                    tau0Sec: r.validation.stability.tau0Sec,
                    atShortestMs: r.validation.stability.atShortestMs,
                    atLongestMs: r.validation.stability.atLongestMs,
                    atShortestPpm: r.validation.stability.atShortestPpm,
                    atLongestPpm: r.validation.stability.atLongestPpm,
                    tauMaxSec: r.validation.stability.tauMaxSec,
                    optimalTauSec: r.validation.stability.optimalTauSec,
                    method: 'overlapping Allan deviation of the two detectors’ beat-time difference (phase); the shared physiology cancels, so the curve is detector noise alone',
                    /* Recorded rather than discovered later: `noise`/`meaning` come from a strict
                       threshold on a point estimate, so a slope landing on a category boundary is
                       named with confidence the fit does not support. `slope` is the trustworthy
                       field. Today's marker pair is ~90 SEs clear of the nearest boundary; a joint
                       fix across this and capture-host/allan.py is queued. */
                    knownLimitation: 'noise/meaning are unreliable when slope sits on a category boundary (±0.75, ±0.25); branch on slope, not on the label'
                  }
                : null,
              stabilityReason: r.validation.stabilityReason || null,
              note: 'self-PPI vs firmware PPI; both sides artifact-corrected. Validation lane only — PPI not handed to PulseDex'
            }
          : { note: 'no usable firmware PPI' },
      motion:
        r.motion && r.motion.hasData
          ? {
              meanMotionIndex: r.motion.meanMotionIndex,
              meanMotionIndexReason: r.motion.meanMotionIndexReason,
              motionRejectedPct: r.motionRejectedPct,
              motionRejectedPctReason: r.motionRejectedPctReason,
              source: 'ACC+GYRO',
              accFs: r.motion.accFs,
              gyroFs: r.motion.gyroFs,
              perEpochMotion: r.epochs.map((e) => e.motionIndex),
              position: r.motion.postureAtSec
                ? {
                    source: r.motion.hasMag ? 'limb-acc+mag' : 'limb-acc',
                    reliability: 'low',
                    note: 'Per-epoch body position is in epochs[].position (+positionConf, +headingDeg, +magInterference). Derived from the limb-worn ACC gravity vector — Polar Sense sits on the WRIST or ANKLE (site not auto-detected), so this is limb orientation, an approximate body-position proxy. Integrator MUST down-weight vs ECGDex chest-strap posture.',
                    magnetometer: r.motion.hasMag
                      ? {
                          present: true,
                          headingRef: 'relative',
                          magFs: r.motion.magFs,
                          magBaseG: r.motion.magBaseG,
                          refHeadingDeg: r.motion.refHeadingDeg,
                          magInterferencePct: r.magInterferencePct,
                          note: 'Earth-field-scale only (~0.15 µT LSB). Splits merged lateral into lateral_L/lateral_R via tilt-compensated heading offset from a supine/upright datum — L/R labels are RELATIVE (may be mirrored without a calibration gesture). magInterference is an informational artifact flag; it does NOT modify beat SQI/conf here. NOT biomagnetic HR (cardiac field ~3000× below one LSB).'
                        }
                      : { present: false },
                    breakdown: (() => {
                      const t = {};
                      r.epochs.forEach((e) => {
                        if (e.position) {
                          t[e.position] = (t[e.position] || 0) + 1; // absence-ok: tally — an unseen position counted no epochs
                        }
                      });
                      const tot = r.epochs.length || 1;
                      return Object.entries(t)
                        .map(([p, n]) => ({ position: p, pct: Math.round((n / tot) * 100) }))
                        .sort((a, b) => b.pct - a.pct);
                    })()
                  }
                : { source: 'none', note: 'no ACC — position unavailable' }
            }
          : { source: 'none', note: 'no ACC/GYRO loaded' },
      timeseries: { doc: '5-min epochs — primary cross-node feed', epochs, markers: (r.markers || []).map((mk) => ({ relSec: +mk.relSec.toFixed(2), type: mk.type })) },
      ganglior_events: r.events.map((e) => ({ t: e.t, tMs: e.tMs, impulse: e.impulse, node: e.node, conf: e.conf, meta: e.meta })),
      reserved: {
        doc: 'hooks for the Integrator 2-site fusion',
        ptt: null,
        pttSource: 'Integrator',
        deltaSBP: null,
        deltaSBPSource: 'Integrator (wrist⟷fingertip PTT)',
        spo2Correlation: null,
        spo2Source: 'OxyDex'
      }
    };
  }

  /* ONE `generated` stamp for the series envelope. The app read `new Date().toISOString()` TWICE on
     this road, once inside `schema` and once at the top level, so a call that crossed a millisecond
     boundary published two different stamps for one file. One read cannot disagree with itself.
     `crossNight` arrives from the caller, computed over the SAME sorted list, and an absent block
     stays null rather than a fabricated aggregate (§∅). */
  function ppgBuildSeriesExport(list, opts) {
    opts = opts || {};
    const recs = Array.isArray(list) ? list : [];
    if (recs.length === 0) return null;
    const generated = opts.generated || new Date().toISOString();
    return {
      kernel: opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'PpgDex',
        multiSession: true,
        generated,
        provenance: opts.provenance !== undefined ? opts.provenance : null
      },
      generated,
      sessionCount: recs.length,
      crossNight: opts.crossNight !== undefined ? opts.crossNight : null,
      sessions: recs.map((x) => ppgBuildSummaryExport(x, opts))
    };
  }

  global.PPGDSP.compute = compute;
  global.PPGDSP.buildNodeExport = ppgBuildNodeExport;
  global.PPGDSP.computeResult = ppgComputeResult; // the session `compute()` builds, before the node-export wraps it
  global.PPGDSP.buildSummaryExport = ppgBuildSummaryExport; // the app's old `buildV2`, headless and fixture-backed
  global.PPGDSP.buildSeriesExport = ppgBuildSeriesExport; // the app's old multi-session wrapper
  // ONE namespaced global (brief §1A). PpgDex leaks nothing bare (the whole DSP is in this
  // IIFE) → no __DEX_NAMESPACED__ suppression gate needed; this is an explicit named global,
  // collision-free in the co-load realm. Standalone bundles still read PPGDSP.
  // ═══ SELF-INGEST — reload PpgDex's OWN ganglior.node-export as a review-mode clinical VIEW
  // (SELF-INGEST-FOLLOWUPS · PpgDex pass, EXPORT-INERT). PpgDex already emits a RICH node-export
  // (buildV2/exportSummary: recording + hrv{time,frequency,nonlinear} + personalization + apnea) AND a
  // light one (exportGanglior). This reader accepts EITHER, single or a sessions[] multi wrapper, and
  // returns whatever derived layer is present VERBATIM. PURE + DOM-FREE; never recomputes, never re-stamps. ═══
  function ppgLoadOwnExport(json) {
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export \u2014 drop a raw Polar Verity *_PPG.txt, or PpgDex\u2019s own .json export.' };
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'PpgDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message: 'This is a ' + (node || 'non-PpgDex') + ' export \u2014 open it in ' + (node || 'its own node') + ', or drop it into the Integrator to fuse.'
      };
    var carrier = Array.isArray(json.sessions) ? json.sessions : [json];
    var elements = carrier.map(function (el) {
      var e = JSON.parse(JSON.stringify(el));
      e._fromExport = true;
      e._reviewMode = true;
      return e;
    });
    /* ∅ §6 — the former `((a && a.tMs) || 0)` key read a `t`-only event as 1970-01-01, so an
       event this path cannot place LED the reloaded timeline. The shared key rebuilds the stamp from
       the element's own `recording.startEpochMs`, rolling past midnight, and keeps an unplaceable
       event last. Each element sorts under ITS OWN anchor, and the elements arrive chronological, so
       no anchor stands in for another. */
    var _evAnchor = function (el) {
      return el && el.recording ? el.recording.startEpochMs : null;
    };
    /* API sweep F021 — guarded like every other reach for DexClock here. A realm without clock.js
       keeps the file's own event order rather than throwing. */
    var _sortEv = function (list, anchor) {
      return typeof DexClock !== 'undefined' && DexClock.sortEventsByClock ? DexClock.sortEventsByClock(list, anchor) : list.slice();
    };
    var evAll = Array.isArray(json.ganglior_events) ? _sortEv(json.ganglior_events, _evAnchor(json)) : [];
    if (!evAll.length)
      carrier.forEach(function (el) {
        if (Array.isArray(el.ganglior_events)) evAll = evAll.concat(_sortEv(el.ganglior_events, _evAnchor(el)));
      });
    return {
      ok: true,
      reviewMode: true,
      node: node,
      elements: elements,
      events: evAll,
      provenance: (json.schema && json.schema.provenance) || null,
      generated: (json.schema && json.schema.generated) || null,
      derivedFrom: (json.schema && json.schema.derivedFrom) || null,
      kernel: json.kernel || null,
      recording: (carrier[0] && carrier[0].recording) || json.recording || null,
      hrv: (carrier[0] && carrier[0].hrv) || json.hrv || null,
      quality: (carrier[0] && carrier[0].quality) || json.quality || null,
      personalization: (carrier[0] && carrier[0].personalization) || json.personalization || null,
      crossNight: json.crossNight || null,
      scrubbed: !!(json.schema && json.schema.scrubbed),
      multiNight: elements.length > 1,
      raw: json
    };
  }

  global.PpgDex = global.PpgDex || {
    compute: compute,
    parsePPG: parsePPG,
    analyze: analyze,
    buildNodeExport: ppgBuildNodeExport,
    computeResult: ppgComputeResult,
    buildSummaryExport: ppgBuildSummaryExport,
    buildSeriesExport: ppgBuildSeriesExport,
    _build: ppgBuildNodeExport,
    coverage: ppgCoverage,
    buildMeasurementBlocks: ppgBuildMeasurementBlocks
  };
  global.PpgDex.loadOwnExport = ppgLoadOwnExport; // SELF-INGEST reload (review-mode clinical view)
  // scrub-for-sharing → the SHARED dexScrubExport (D1); lazy delegate, co-load order irrelevant.
  global.PpgDex.scrubExport = function (env) {
    if (global.DexExport && typeof global.DexExport.scrubExport === 'function') return global.DexExport.scrubExport(env);
    if (typeof global.dexScrubExport === 'function') return global.dexScrubExport(env);
    // No scrub, no export: the full envelope must not leave under the name of a scrubbed one.
    throw new Error('PpgDex export refused: the shared scrub did not load.');
  };
})(window);

// ESM-MIGRATION: ppgdex-dsp is now a DUAL-MODE module. The IIFE above still attaches window.PPGDSP /
// window.PpgDex — the headless node API AND every classic co-load consumer (the orchestrators, both
// test runners, and the raw analysis workers, which classic-load this file via tools/build-core.js
// `classicify`). These re-exports let the owned ESM bundle's ppgdex-app.js `import { PPGDSP }` instead
// of reading window. IMPORTANT: only these two module-scope exports are added — the worker `deps`
// functions + REFR_CADENCE_FRAC const stay classic declarations INSIDE the IIFE, so _buildWorkerURL's
// `f.toString()` serialization (and the "worker source is CLOSED" gate) is byte-unchanged.
export const PPGDSP = window.PPGDSP;
export const PpgDex = window.PpgDex;
