/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   PpgDex · PULSE-WAVE MORPHOLOGY  (ppgdex-morph.js)
   ────────────────────────────────────────────────────────────────────────
   The optical analog of ECGDex's QRS/QT morphology block — something neither
   OxyDex nor ECGDex can produce. From a clean median pulse (foot→peak→notch→
   diastolic) and per-window:
     · rise / crest time      (foot → systolic peak)
     · dicrotic-notch detect  (2nd-derivative inflection on the downslope)
     · augmentation index     (reflected/diastolic vs systolic amplitude)
     · reflection index       (diastolic peak ÷ systolic peak)
     · pulse width            (at half systolic amplitude)
     · perfusion index        (AC ÷ DC, %)
   Exposes window.PPGMorph.  Pure functions; no UI.  Operates on the band-
   passed signal `bp` (systolic peaks point UP after DSP orientation).
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';
  const median = (a) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y),
      n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  };
  const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
  const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);

  // ── build a foot-aligned median pulse from high-SQI beats ──────────────────
  function medianPulse(bp, det, fs, sqi, out) {
    const { peaks, feet } = det;
    const n = peaks.length;
    // Under four beats no template is possible, and the loop still counts what there was.
    // window: from a little before the foot to ~80% of a beat after the peak
    /* PPGDEX-ALGORITHM-DEEP-DIVE §4 item 8 (owner-approved 2026-09-06: PpgDex's exported values may
       move). `pre` was 0.15 s — SHORTER than the foot-to-peak rise it has to contain (~296 ms on this
       device), so `riseTimeMs` could never exceed ms(pre) and reported a 147.4 ms ceiling instead of a
       measurement. 0.50 s holds the rise with headroom.
       Widening ALONE would relocate the defect rather than remove it: the template-level foot used to
       be a global minimum over [0, sysI), and once RR < pre + rise (above ~80 bpm, which a sports
       armband reaches) the PREVIOUS beat's foot enters that window and wins the minimum — the same
       pinning, at a number physiologically plausible enough to hide. So the search is gone too, and
       `footOff` below carries the detector's own feet, which this function already trusts for the
       amplitude normalisation a few lines down. See the brief's precondition (2026-08-19) and its
       resolved design call (2026-08-20). */
    const pre = Math.round(fs * 0.5); // before systolic peak — must contain the foot-to-peak rise
    const post = Math.round(fs * 0.55); // capture notch + diastolic + decay
    const L = pre + post;
    // collect amplitude-normalised, peak-aligned beats (clean only)
    const cols = [];
    for (let j = 0; j < L; j++) cols.push([]);
    let used = 0;
    /* §∅ — THE COUNT OF WHAT WAS SKIPPED, AND WHY. A beat that leaves the template leaves a hole in
       the population `nUsed` describes, so each ground carries its own counter and the answer
       publishes all three. */
    let nAbsent = 0,
      nFlat = 0,
      nEligible = 0;
    /* A beat can leave before it is eligible on two grounds: its quality is below the limit, or its
       window runs off the record. Each ground has a counter, so the refusal names the larger group
       (Tern #25368, M1). The old code named the window for thirty beats of low quality. */
    let nLowQuality = 0,
      nOutside = 0;
    const footOffs = [];
    for (let k = 1; k < n - 1; k++) {
      if (sqi && sqi[k] < 0.5) {
        nLowQuality++;
        continue;
      }
      const p = peaks[k];
      if (p - pre < 0 || p + post >= bp.length) {
        nOutside++;
        continue;
      }
      nEligible++;
      // normalise this beat foot→peak so amplitude differences don't smear the template
      const fi = Math.round(feet[k]);
      const footV = bp[Math.max(0, fi)];
      const pkV = bp[p];
      /* §∅ — A BEAT OVER ABSENT SAMPLES IS NOT A CLEAN PULSE. The amplitude read `pkV - footV || 1`,
         and `NaN || 1` is 1, so a beat whose foot or peak sample never arrived normalised against a
         fabricated amplitude of one and still counted toward `nUsed`. Its column entered the
         template, `median` answered NaN, and `delineate` read fiducials off that NaN. The foot-offset
         arm below already refuses a non-finite offset, and this arm takes the same discipline.
         A ZERO amplitude is a second refusal, on its own ground: a flat foot-to-peak gives no scale,
         and the old `|| 1` printed such a beat at full template scale. */
      if (!Number.isFinite(footV) || !Number.isFinite(pkV)) {
        nAbsent++;
        continue;
      }
      const amp = pkV - footV;
      if (amp === 0) {
        nFlat++;
        continue;
      }
      let whole = true;
      for (let j = 0; j < L; j++) {
        if (!Number.isFinite(bp[p - pre + j])) {
          whole = false;
          break;
        }
      }
      if (!whole) {
        nAbsent++;
        continue;
      }
      for (let j = 0; j < L; j++) cols[j].push((bp[p - pre + j] - footV) / amp);
      /* This beat's own foot, in samples before its peak. A foot that is non-finite, at or after the
         peak, or outside the template window contributes NOTHING — never a clamp and never a default
         (CLAUDE.md §∅), because a fabricated offset here would read as a measured rise time. */
      const off = p - fi;
      if (Number.isFinite(off) && off >= 1 && off <= pre) footOffs.push(off);
      used++;
      if (used >= 600) break;
    }
    /* §∅ · A REFUSAL NAMES ITS OWN GROUND. The function answered a bare null here, so a caller
       learnt that no template exists and never why. The retired path reached a REASON by accident:
       it built a template of NaN, and `delineate` then refused with `foot-offset-absent` after
       reading fiducials off those NaN cells. Refusing earlier is the honest order, and the cause
       travels in `out` — a new trailing optional parameter, so no older caller changes. */
    if (out) {
      out.nEligible = nEligible;
      out.nUsed = used;
      out.nAbsentSkipped = nAbsent;
      out.nFlatSkipped = nFlat;
      out.nLowQualitySkipped = nLowQuality;
      out.reason = null;
    }
    if (used < 4) {
      if (out) {
        out.reason =
          n < 4
            ? 'under-four-beats'
            : !nEligible
              ? nLowQuality > nOutside
                ? 'no-beat-of-enough-quality'
                : 'no-beat-fits-the-template-window'
              : nAbsent >= nEligible
                ? 'every-eligible-beat-holds-an-absent-sample'
                : nFlat >= nEligible
                  ? 'every-eligible-beat-is-flat'
                  : 'under-four-clean-pulses';
      }
      return null;
    }
    /* The template's foot sits at the MEDIAN of those offsets, over the same beats the template is
       built from. Under four surviving offsets there is no foot to carry, so it travels as null and
       `delineate` refuses with a named reason rather than inventing one. */
    const footOff = footOffs.length >= 4 ? Math.round(median(footOffs)) : null;
    const beat = new Float64Array(L);
    for (let j = 0; j < L; j++) beat[j] = median(cols[j]);
    return { beat, pre, post, L, fs, nUsed: used, footOff, nEligible, nAbsentSkipped: nAbsent, nFlatSkipped: nFlat, nLowQualitySkipped: nLowQuality };
  }

  // ── delineate the median pulse → fiducials + indices ───────────────────────
  function delineate(mp) {
    if (!mp || !mp.beat) return { valid: false, reason: 'no-median-template' };
    const { beat, pre, fs, L } = mp;
    // systolic peak = global max (alignment put it near `pre`)
    let sysI = pre,
      sysV = beat[pre];
    for (let i = Math.max(0, pre - Math.round(fs * 0.05)); i < Math.min(L, pre + Math.round(fs * 0.05)); i++) {
      if (beat[i] > sysV) {
        sysV = beat[i];
        sysI = i;
      }
    }
    /* foot = the detector's own foot, mapped into template coordinates (§4 item 8). The minimum
       search this replaces could be won by the previous beat's foot at any RR shorter than the
       window; a derived offset cannot be, at any heart rate. */
    if (!Number.isFinite(mp.footOff)) return { valid: false, reason: 'foot-offset-absent' };
    const footI = pre - mp.footOff;
    if (footI < 0 || footI >= sysI) return { valid: false, reason: 'foot-outside-template' };
    const footV = beat[footI];
    const amp = sysV - footV || 1;
    /* ∅ A FLAT TEMPLATE HAS NO WIDTH (Tern #25393). With no amplitude the half level is not on the
       pulse, both edges sat on the peak, and the width went out as 0 ms. */
    const noAmp = !(Math.abs(sysV - footV) > 0);
    // first & second derivative
    const d1 = new Float64Array(L),
      d2 = new Float64Array(L);
    for (let i = 1; i < L; i++) d1[i] = beat[i] - beat[i - 1];
    for (let i = 1; i < L; i++) d2[i] = d1[i] - d1[i - 1];
    // dicrotic notch: on the downslope after the peak, the notch is the local minimum
    // of the slope's recovery — strongest positive 2nd-derivative peak (inflection).
    const ds = sysI + Math.round(fs * 0.06),
      de = Math.min(L - 2, sysI + Math.round(fs * 0.4));
    let notchI = -1,
      notchScore = -Infinity;
    for (let i = ds; i < de; i++) {
      // notch = a positive d2 bump where d1 swings from negative back toward 0
      if (d2[i] > notchScore && d1[i] < ((0.4 * Math.abs(amp)) / fs) * 5) {
        notchScore = d2[i];
        notchI = i;
      }
    }
    // diastolic (reflected) peak = local maximum after the notch
    let diaI = -1,
      diaV = -Infinity;
    if (notchI > 0) {
      for (let i = notchI; i < Math.min(L - 1, notchI + Math.round(fs * 0.3)); i++) {
        if (beat[i] > diaV) {
          diaV = beat[i];
          diaI = i;
        }
      }
    }
    const notchPresent = notchI > 0 && diaI > notchI && diaV - beat[notchI] > 0.015 * amp;
    // half-amplitude pulse width
    const halfV = footV + amp * 0.5;
    /* ∅ NO CROSSING AFTER THE PEAK IS NO WIDTH (Tern #25368, M5). `rgt` started at `sysI` and stayed
       there when the pulse did not fall to half amplitude inside the template. The width was then
       the left half only, and it went out as a measured number. The end of the template is no
       answer: it is a lower limit, and it would look measured. So the right edge is null, the width
       is null, and the result names the reason. */
    let l = sysI,
      rgt = /** @type {number | null} */ (null);
    for (let i = sysI; i >= footI; i--) {
      if (beat[i] <= halfV) {
        l = i;
        break;
      }
    }
    for (let i = sysI; i < L - 1; i++) {
      if (beat[i] <= halfV) {
        rgt = i;
        break;
      }
    }
    const ms = (s) => (s / fs) * 1000;
    const riseTimeMs = ms(sysI - footI);
    const pulseWidthMs = noAmp || rgt == null ? null : ms(rgt - l);
    // augmentation index = (P2 − P1)/PP  where P1=systolic, P2=reflected
    let aiPct = null,
      reflectionIndex = null;
    if (notchPresent) {
      const P1 = sysV - footV;
      const P2 = diaV - footV;
      aiPct = r1((100 * (P2 - P1)) / P1); // type-A/B AI (commonly negative at young, rises with stiffness)
      reflectionIndex = r2(P2 / P1);
    }
    // ── SDPPG / APG aging index (Takazawa 1998) — from the 2nd derivative ───────
    // The acceleration-PPG shows 5 waves a,b,c,d,e. a = early-systolic positive
    // spike; b = the following deep negative. The b/a ratio is the single most
    // age/stiffness-correlated SDPPG index: strongly negative in young compliant
    // arteries (~−0.8), rising toward 0 as arteries stiffen. The full aging index
    // AGI = (b−c−d−e)/a likewise rises with vascular age. Both are scale-free
    // because `beat` is already foot→peak amplitude-normalised. Reflective wrist
    // PPG makes the late waves (c,d,e) noisy → AGI is emitted only when all five
    // fiducials resolve in order; b/a needs just a and b.
    let sdppgBA = null,
      sdppgAGI = null;
    let aI = -1,
      aV = -Infinity,
      bI = -1,
      bV = Infinity,
      cI = -1,
      dI = -1,
      eI = -1;
    const aEnd = Math.min(L - 1, sysI + Math.round(fs * 0.03));
    for (let i = Math.max(1, footI); i <= aEnd; i++) {
      if (d2[i] > aV) {
        aV = d2[i];
        aI = i;
      }
    }
    if (aI > 0) {
      const bEnd = Math.min(L - 1, sysI + Math.round(fs * 0.22));
      for (let i = aI; i <= bEnd; i++) {
        if (d2[i] < bV) {
          bV = d2[i];
          bI = i;
        }
      }
    }
    if (aI > 0 && bI > aI && aV > 0) sdppgBA = r2(bV / aV); // negative; rises toward 0 with stiffness
    if (bI > aI) {
      let cV = -Infinity;
      const cEnd = Math.min(L - 1, bI + Math.round(fs * 0.12));
      for (let i = bI; i <= cEnd; i++) {
        if (d2[i] > cV) {
          cV = d2[i];
          cI = i;
        }
      }
      let dV = Infinity;
      const dEnd = cI > 0 ? Math.min(L - 1, cI + Math.round(fs * 0.12)) : -1;
      for (let i = cI > 0 ? cI : 0; i <= dEnd; i++) {
        if (d2[i] < dV) {
          dV = d2[i];
          dI = i;
        }
      }
      let eV = -Infinity;
      const eEnd = dI > 0 ? Math.min(L - 1, dI + Math.round(fs * 0.14)) : -1;
      for (let i = dI > 0 ? dI : 0; i <= eEnd; i++) {
        if (d2[i] > eV) {
          eV = d2[i];
          eI = i;
        }
      }
      if (aI > 0 && bI > aI && cI > bI && dI > cI && eI > dI && aV > 0) sdppgAGI = r2((bV - cV - dV - eV) / aV);
    }
    return {
      valid: true,
      beat: Array.from(beat),
      pre,
      fs,
      L,
      marks: { footI, sysI, notchI: notchPresent ? notchI : -1, diaI: notchPresent ? diaI : -1, halfL: noAmp ? null : l, halfR: noAmp ? null : rgt, footV, sysV, halfV, aI, bI, cI, dI, eI },
      riseTimeMs: r1(riseTimeMs),
      crestTimeMs: r1(riseTimeMs),
      pulseWidthMs: r1(pulseWidthMs),
      pulseWidthReason: noAmp ? 'no-pulse-amplitude' : rgt == null ? 'no-half-crossing-after-the-peak' : null,
      dicroticNotchPresent: notchPresent,
      augmentationIndexPct: aiPct,
      reflectionIndex,
      notchTimeMs: notchPresent ? r1(ms(notchI - footI)) : null,
      sdppgBA,
      sdppgAGI
    };
  }

  /* The AC ÷ DC of one window over samples [s0, s1). The comment inside is the one the
     sample-count loop carried; the clock loop reads the same arithmetic. */
  /* `skip` is OPTIONAL and LAST: the mask of `ppgdex-dsp.js` (1 = leave this sample out). Both indices
     then rest on the same samples. Without it each function reads the whole span, as before. */
  function _windowPI(bp, raw, amb, fs, s0, s1, skip) {
    let pi = null;
    /* ∅ THE SIBLING OF THIS BLOCK ALREADY CARRIED THE RULE, AND THIS ONE DID NOT.
       `ppgdex-dsp.js`'s `perfWindow` computes the same AC ÷ DC over a span. It bounds the span by
       `Math.min(raw.length, bp.length)`, it guards every `bp` read with `Number.isFinite`, it counts
       the covered samples, and it divides by that count — under its own comment, that a span with
       nothing finite in it reports nothing. This block bounded the span by `raw.length` alone and
       divided by the WHOLE span. So a `bp` shorter than `raw`, or one non-finite cell anywhere in
       the window, made `m` and `ac` NaN. `r2(NaN)` is NaN, the app's `w.pi != null` filter passes a
       NaN, and the surfaced trend then voided its path from that window on.
       Measured on the builder at `fs = 176.26` over 180 s, where every window reads 2.83: a `bp` 30 s
       shorter than `raw` gave NaN in window 2, and one NaN cell gave NaN in its own window.
       THE DIVISOR IS THE SECOND HALF OF THE DEFECT. Dividing a half-covered window by the whole span
       averages the absence into the cells the device did send, which reads the amplitude 1/√2 low.
       A guard alone would have left that, because under full coverage the two divisors are equal. */
    if (s1 - s0 > fs) {
      let acc = 0,
        c = 0;
      for (let i = s0; i < s1; i++) {
        if (skip && skip[i]) continue;
        // DC is referenced to the detector's zero-light (ambient) phase — see `perfusionIndex`
        const d = amb ? raw[i] - amb[i] : raw[i];
        if (!Number.isFinite(d)) continue;
        acc += d < 0 ? -d : d;
        c++;
      }
      let acSum = 0,
        acN = 0;
      for (let i = s0; i < s1; i++) {
        if (Number.isFinite(bp[i]) && !(skip && skip[i])) {
          acSum += bp[i];
          acN++;
        }
      }
      if (c && acN >= 2) {
        const dc = acc / c;
        const m = acSum / acN;
        let v = 0;
        for (let i = s0; i < s1; i++) {
          if (Number.isFinite(bp[i]) && !(skip && skip[i])) {
            const dd = bp[i] - m;
            v += dd * dd;
          }
        }
        const ac = Math.sqrt(v / acN);
        if (dc > 0) pi = r2((100 * ac) / dc);
      }
    }
    return pi;
  }

  /* The accepted pulses of a group whose start stays under the mask (Tern #30920, point 6): quality
     0.5 or more, as `medianPulse` reads it. Under four, the window has no perfusion index. */
  const PI_MIN_PULSES = 4;
  function _pulsesKept(det, sqi, idx, skip) {
    let n = 0;
    for (const k of idx) {
      const f = Math.round(det.feet[k]);
      if (Number.isFinite(f) && !(sqi && sqi[k] < 0.5) && !skip[f]) n++;
    }
    return n;
  }

  /* THE SPAN IS REFUSED BEFORE THE LOOP SIZES ITSELF ON IT (Tern #23026). The clock loop makes one
     row for each window of the CLOCK, so a device clock that jumps by days makes millions of rows and
     the page stops: `ppgdex-dsp.js` names one file whose clock moved 2,792 days. The limit is the
     DSP's own `PPG_MAX_SPAN_S` (48 h); the morph module loads apart from it and keeps the same number. */
  const MORPH_MAX_SPAN_S = 48 * 3600;

  function _perWindowOnClock(bp, raw, det, fs, sqi, winSec, amb, relSec, pop, skip) {
    const { peaks } = det;
    const n = relSec.length,
      base = relSec[0];
    const span = relSec[n - 1] - base;
    if (!Number.isFinite(span) || span > MORPH_MAX_SPAN_S) {
      if (pop) pop.reason = 'implausible-span';
      return [];
    }
    const tOf = (samp) => relSec[Math.max(0, Math.min(n - 1, Math.round(samp)))] - base;
    // The first sample at or after `t` seconds on the record's clock; `n` when none is.
    const firstAt = (t) => {
      let lo = 0,
        hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (relSec[mid] - base < t) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const nSpan = Math.min(raw.length, bp.length, n);
    const tEnd = tOf(peaks[peaks.length - 1]);
    /* ONE PASS OVER THE BEATS: each beat goes to the window that its clock time falls in. A scan of
       every beat for every window cost beats × windows. */
    const nWin = Math.max(0, Math.ceil(tEnd / winSec));
    const byWin = Array.from({ length: nWin }, () => []);
    for (let k = 0; k < peaks.length; k++) {
      const w = Math.floor(tOf(peaks[k]) / winSec);
      if (w >= 0 && w < nWin) byWin[w].push(k);
    }
    const out = [];
    for (let wi = 0; wi < nWin; wi++) {
      const t0 = wi * winSec,
        t1 = t0 + winSec;
      const idx = byWin[wi];
      const s0 = firstAt(t0),
        s1 = firstAt(t1);
      const coveredSec = r1((s1 - s0) / fs);
      if (idx.length < 4) {
        const reason = s1 === s0 ? 'window-in-a-hole' : 'under-four-beats';
        out.push({ tMin: r1(t0 / 60), beats: idx.length, riseTimeMs: null, ai: null, ri: null, pi: null, notch: null, notchReason: reason, coveredSec, reason });
        continue;
      }
      const sub = { peaks: idx.map((k) => peaks[k]), feet: idx.map((k) => det.feet[k]) };
      const subSqi = idx.map((k) => (sqi ? sqi[k] : 1));
      const mpPop = /** @type {any} */ ({});
      const mp = medianPulse(bp, sub, fs, subSqi, mpPop);
      const d = mp ? delineate(mp) : null;
      const why = (d && d.reason) || mpPop.reason || 'no-median-template'; // read only when no pulse is valid
      const few = !!skip && _pulsesKept(det, sqi, idx, skip) < PI_MIN_PULSES;
      const pi = few ? null : _windowPI(bp, raw, amb, fs, Math.min(nSpan, s0), Math.min(nSpan, s1), skip);
      const valid = !!(d && d.valid);
      out.push({
        tMin: r1(t0 / 60),
        beats: idx.length,
        riseTimeMs: valid ? d.riseTimeMs : null,
        ai: valid ? d.augmentationIndexPct : null,
        ri: valid ? d.reflectionIndex : null,
        pi,
        // The key is present only beside a refused index, so a window with a value keeps its shape.
        ...(few ? { piReason: 'too-few-pulses' } : {}),
        notch: valid ? d.dicroticNotchPresent : null,
        notchReason: valid ? null : why,
        coveredSec,
        // A perfusion index needs no template, so a row can have that value and this reason.
        reason: valid ? null : why
      });
    }
    return out;
  }

  // ── per-window AI/PI trend (stiffness/tone drift) ──────────────────────────
  function perWindowMorph(bp, raw, det, fs, sqi, winSec, amb, relSec, pop, skip) {
    winSec = winSec || 60;
    const { peaks } = det;
    if (peaks.length < 8) {
      if (pop) pop.reason = 'under-eight-beats';
      return [];
    }
    /* THE WINDOWS RIDE THE CLOCK, NOT THE SAMPLE COUNT (Tern #22992, Lark #22987). The loop below
       cuts each window at `w0 += winSec * fs` and stamps `tMin` from that count. That holds only while
       `relSec[i]` equals `i / fs`. A BLE loss adds no samples, so after a 120 s hole every later
       window read 2 min early, and the epochs and the LED ribbon of the same record read the true
       minute. A window with under four beats also left no row, so the drift chart drew a line across
       it. `relSec` is a NEW LAST OPTIONAL parameter: with it, the windows cut on `relSec`, a window
       that a hole takes part of keeps its value with `coveredSec` beside it (reduced coverage
       annotates, owner ruling 2026-09-17), and a window with no value keeps a row with null values
       and a `reason`. Without it, the result is the one of the sample-count loop. */
    if (relSec != null && relSec.length >= 2) return _perWindowOnClock(bp, raw, det, fs, sqi, winSec, amb, relSec, pop, skip);
    const out = [];
    const tEndSamp = peaks[peaks.length - 1];
    const winSamp = winSec * fs;
    for (let w0 = 0; w0 < tEndSamp; w0 += winSamp) {
      const idx = [];
      for (let k = 0; k < peaks.length; k++) {
        if (peaks[k] >= w0 && peaks[k] < w0 + winSamp) idx.push(k);
      }
      if (idx.length < 4) continue;
      const sub = { peaks: idx.map((k) => det.peaks[k]), feet: idx.map((k) => det.feet[k]) };
      const subSqi = idx.map((k) => (sqi ? sqi[k] : 1));
      const mpPop = /** @type {any} */ ({});
      const mp = medianPulse(bp, sub, fs, subSqi, mpPop);
      const d = mp ? delineate(mp) : null;
      const why = (d && d.reason) || mpPop.reason || 'no-median-template'; // read only when no pulse is valid
      // PI within this window: AC (std of bp) ÷ DC (|mean raw|)
      // s0/s1 MUST be integers: winSamp = winSec*fs and fs is the median sensor-ns delta, so on a real
      // Polar capture it is never integral (176.26 → winSamp 10575.6). Indexing a Float32Array at a
      // fractional index returns undefined, so from the 2nd window on dc/ac went NaN and pi silently
      // became null — the surfaced per-window PI trend was plotting only the windows where w0 happened
      // to land on an integer (2 of 18 on a real night). Round ONLY the sample bounds: w0 stays a float
      // for the peak-assignment comparisons above, so beat→window assignment (and ai/ri/beats) is
      // untouched and pi is the only value that moves. (EFFICIENCY-AUDIT-FINDINGS-2026-07-12 §C1.)
      const nSpan = Math.min(raw.length, bp.length);
      const few = !!skip && _pulsesKept(det, sqi, idx, skip) < PI_MIN_PULSES;
      const pi = few ? null : _windowPI(bp, raw, amb, fs, Math.min(nSpan, Math.round(w0)), Math.min(nSpan, Math.round(w0 + winSamp)), skip);
      out.push({
        tMin: r1(w0 / fs / 60),
        beats: idx.length,
        riseTimeMs: d && d.valid ? d.riseTimeMs : null,
        ai: d && d.valid ? d.augmentationIndexPct : null,
        ri: d && d.valid ? d.reflectionIndex : null,
        pi,
        // The key is present only beside a refused index, so a window with a value keeps its shape.
        ...(few ? { piReason: 'too-few-pulses' } : {}),
        /* §∅ — A REFUSED TEMPLATE DID NOT MEASURE THE NOTCH. `false` here reads "this window has no
           dicrotic notch", which is a finding, and `delineate` had refused to look. The tri-state
           carries the refusal as null, and the reason travels beside it. */
        notch: d && d.valid ? d.dicroticNotchPresent : null,
        notchReason: d && d.valid ? null : why
      });
    }
    return out;
  }

  /* ── perfusion index over the whole record ─────────────────────────────────
     `amb` is the detector's zero-light (ambient) phase, aligned sample-for-sample with `raw`, and the
     DC term is `mean|raw - amb|`. The ambient phase sits ~650,000 counts from zero on every Verity
     file (0.038 % spread over 27 real nights), so `mean|raw|` is a pedestal plus the light and divides
     the perfusion index down by the whole pedestal — 0.78x-3.90x on those nights, median 2.02x.
     `amb` is a NEW TRAILING OPTIONAL param: without it this keeps the pedestal denominator, which is
     the right answer for the one layout that carries no ambient column (the O2Ring finger site, whose
     ring already applies the subtraction on-device). */
  /* §∅ — THE DIVISOR IS THE SECOND HALF OF THE DEFECT, and this whole-record leg carried only the
     first half. The DC leg counted the finite samples it summed and refused an empty count. The AC
     leg summed `bp` across the WHOLE span and divided by `bp.length`, so a single absent sample made
     the mean NaN, the deviation NaN, and the answer `r2(NaN)` — a number-shaped absence on a card
     whose neighbours print `—`. The per-window leg above already counts its covered span, and this
     leg takes the same arithmetic rather than a second rule.
     `out` is a NEW TRAILING OPTIONAL param and never a changed return shape: a caller that wants the
     population passes an object, and every older caller reads the number it read before. */
  function perfusionIndex(bp, raw, amb, out, skip) {
    const nSpan = Math.min(raw.length, bp.length);
    let acc = 0,
      c = 0;
    // DC and AC read one span: a raw tail that `bp` does not cover has no pulse to divide.
    for (let i = 0; i < nSpan; i++) {
      if (skip && skip[i]) continue;
      const d = amb ? raw[i] - amb[i] : raw[i];
      if (!Number.isFinite(d)) continue;
      acc += d < 0 ? -d : d;
      c++;
    }
    let acSum = 0,
      acN = 0;
    for (let i = 0; i < nSpan; i++) {
      if (!Number.isFinite(bp[i]) || (skip && skip[i])) continue;
      acSum += bp[i];
      acN++;
    }
    if (out) {
      out.nSpan = nSpan;
      out.nCoveredDc = c;
      out.nCoveredAc = acN;
      out.reason = null;
    }
    if (!c) {
      if (out) out.reason = 'dc-span-holds-no-finite-sample';
      return null; // §∅ — nothing finite to divide by reports nothing, not a 0
    }
    /* TWO finite samples is the AC floor. A deviation over one sample is 0 by construction, so a
       one-sample span would print a perfectly flat pulse rather than an unmeasured one. */
    if (acN < 2) {
      if (out) out.reason = 'ac-span-under-two-finite-samples';
      return null;
    }
    const dc = acc / c;
    const m = acSum / acN;
    let v = 0;
    for (let i = 0; i < nSpan; i++) {
      if (!Number.isFinite(bp[i]) || (skip && skip[i])) continue;
      const d = bp[i] - m;
      v += d * d;
    }
    const ac = Math.sqrt(v / acN);
    if (!(dc > 0)) {
      if (out) out.reason = 'non-positive-dc';
      return null;
    }
    return r2((100 * ac) / dc);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ORCHESTRATOR
  // ════════════════════════════════════════════════════════════════════════
  function analyze(bp, raw, det, fs, sqi, amb, relSec, skip) {
    const mpPop = {};
    const mp = medianPulse(bp, det, fs, sqi, mpPop);
    const del = mp ? delineate(mp) : { valid: false, reason: mpPop.reason || 'no-median-template' };
    const pwPop = {};
    const perWindow = perWindowMorph(bp, raw, det, fs, sqi, 60, amb, relSec, pwPop, skip);
    const piPop = {};
    let pi = perfusionIndex(bp, raw, amb, piPop, skip);
    const allBeats = det.peaks.map((_, k) => k);
    if (skip && _pulsesKept(det, sqi, allBeats, skip) < PI_MIN_PULSES) {
      pi = null;
      piPop.reason = 'too-few-pulses';
    }
    return {
      medianBeat: mp
        ? {
            beat: Array.from(mp.beat),
            pre: mp.pre,
            fs: mp.fs,
            L: mp.L,
            nUsed: mp.nUsed,
            footOff: mp.footOff,
            nEligible: mp.nEligible,
            nAbsentSkipped: mp.nAbsentSkipped,
            nFlatSkipped: mp.nFlatSkipped,
            nLowQualitySkipped: mp.nLowQualitySkipped
          }
        : null,
      /* THE POPULATION SURVIVES THE REFUSAL. A null template carried nothing at all, so a reader
         could not tell four dirty beats from four absent ones. */
      medianBeatReason: mp ? null : mpPop.reason || 'no-median-template',
      medianBeatEligible: mpPop.nEligible != null ? mpPop.nEligible : null,
      medianBeatAbsentSkipped: mpPop.nAbsentSkipped != null ? mpPop.nAbsentSkipped : null,
      medianBeatFlatSkipped: mpPop.nFlatSkipped != null ? mpPop.nFlatSkipped : null,
      medianBeatLowQualitySkipped: mpPop.nLowQualitySkipped != null ? mpPop.nLowQualitySkipped : null,
      delin: del,
      riseTimeMs: del.valid ? del.riseTimeMs : null,
      crestTimeMs: del.valid ? del.crestTimeMs : null,
      dicroticNotchPresent: del.valid ? del.dicroticNotchPresent : null, // §∅ — a refusal is not "no notch"
      dicroticNotchReason: del.valid ? null : del.reason || 'no-median-template',
      augmentationIndexPct: del.valid ? del.augmentationIndexPct : null,
      reflectionIndex: del.valid ? del.reflectionIndex : null,
      notchTimeMs: del.valid ? del.notchTimeMs : null,
      sdppgBA: del.valid ? del.sdppgBA : null,
      sdppgAGI: del.valid ? del.sdppgAGI : null,
      pulseWidthMs: del.valid ? del.pulseWidthMs : null,
      // Why the width is null: the reason of the template or of the delineation, or the absent right edge.
      pulseWidthReason: del.valid ? del.pulseWidthReason : del.reason || 'no-median-template',
      perfusionIndexPct: pi,
      perfusionIndexSpan: piPop.nSpan,
      perfusionIndexCoveredAc: piPop.nCoveredAc,
      perfusionIndexCoveredDc: piPop.nCoveredDc,
      perfusionIndexReason: piPop.reason,
      perWindow,
      // Why `perWindow` is empty: `implausible-span` or `under-eight-beats`; null otherwise.
      perWindowReason: pwPop.reason || null
    };
  }

  global.PPGMorph = { analyze, medianPulse, delineate, perWindowMorph, perfusionIndex };
})(window);
