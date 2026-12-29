/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   PulseDex — Overview module (HRVDex-matched)
   Hero · Projected ANS Age (+VO₂max/BP) · Profile body-composition · Key Metrics
   Reads the global `lastResult` (r) + `welltoryData` history + profile inputs.
   ════════════════════════════════════════════════════════════════════════ */
// ESM-MIGRATION Phase 4: explicit DSP-helper imports — destructured from the namespace's
// _bare surface (the app shell sets __DEX_NAMESPACED__, so the bare-global spray no longer
// runs on this page; every DSP helper this module uses is named here, import-style).
const { parseTimestamp, triIdxGrade, pdCutNote, pdMedianShare } = window.PulseDex._bare;
// This surface spells the OK band 'good'; the shared owner returns the fleet 'ok'. Adapt the
// vocabulary here rather than re-deriving the cut-points, so there is still exactly one decision.
const _triCls = (g) => (g === 'ok' ? 'good' : g);

/* ∅ KPI GRADERS AND FORMATTER — module scope, so the suite can call them directly.
   The emitter in `renderKpiGridPx` already prints an em-dash for a null, but a string
   concatenation hands it the STRING "null", which its own null test cannot catch. And a grade written as a bare
   comparison reads an absence as a BAND: `null < 150` is true, so a refused Baevsky SI graded
   GOOD, and an absent artifact share came out green as well. Measured over the seven unguarded
   tiles: 2 green, 2 red, 3 amber, and `pdBand`, `_kc` and the explicit arms below return
   `neutral` for all seven. `pdBand` holds the limits; `_kc` is for a tile with none there. */
const _kc = (v, good, warn) => (v == null ? 'neutral' : v > good ? 'good' : v > warn ? 'warn' : 'bad');
const _kn = (v) => (v == null ? null : v + '');

// ── profile inputs ───────────────────────────────────────────────────────────
function pxProfile() {
  const DP = window.DexProfile;
  if (DP) {
    const p = DP.get(),
      man = DP.getRecord().manual || {};
    const n = (val, d) => {
      const x = parseFloat(val);
      return isFinite(x) ? x : d;
    };
    /* §∅ — THE `null` DEFAULT ABOVE IS DEAD ON THIS ARM, SO THE GATE READS THE ORIGIN.
       `DP.get()` resolves EVERY field through the three-tier cascade, and the population tier
       answers last. Measured on an empty record: age 42, weight 89.8 kg, height 176.5 cm,
       sbp 120 and dbp 80, each with `_origins` 'pop'. So `n(p.age, null)` never saw an absent
       value to default — it got the NHANES mean, and the reader read a BMI, a BSA, an IBW, a BMR,
       a Tanaka HRmax, a Cooper percentile, a MAP and a pulse pressure as their own measurement.
       The Resting BP row captioned 120/80 'your entry'. The consumers below already refuse on
       null; this predicate is the half that was missing. `elevation` needed none, because its
       population tier is itself null. The same shape HRVDex measured in `hrvdex-profile.js`:
       'you' and 'detected' are the reader's own, 'pop' and 'none' are ours, and the positive
       test stays because `n()` keeps a typed 0 and a 0 height renders `75 / 0` as Infinity. */
    const _entered = (field) => {
      let r;
      try {
        r = DP.resolve(field);
      } catch {
        return false;
      }
      return (r.origin === 'you' || r.origin === 'detected') && n(r.v, 0) > 0;
    };
    // Detected handoff into COMPUTE (PROFILE-HANDOFF-BRIEF §1): manual wins; else a value
    // DETECTED from a loaded recording (origin==='detected'); else 0 ⇒ node auto.
    const detOr0 = (field) => {
      const mv = n(man[field], 0);
      if (mv > 0) return mv;
      const r = DP.resolve(field);
      return r.origin === 'detected' && r.v > 0 ? r.v : 0;
    };
    return {
      /* §∅ — AN UNENTERED BODY TERM IS NULL, NEVER A POPULATION MEAN. An age default of 40 published a
         40-year-old's Tanaka HRmax, and 78 kg / 176 cm published a BMI, a BSA and a BMR, for a
         reader who entered nothing. Each figure then read as that reader's own measurement, and
         no surface said which term was assumed. The consumers refuse instead. */
      age: _entered('age') ? n(p.age, null) : null,
      sex: p.sex === 'F' ? 'F' : 'M',
      weight: _entered('weight') ? n(p.weight, null) : null,
      height: _entered('height') ? n(p.height, null) : null,
      sbp: _entered('sbp') ? n(p.sbp, null) : null,
      dbp: _entered('dbp') ? n(p.dbp, null) : null,
      vo2gt: detOr0('vo2'),
      hrmax: n(man.hrMax, 0) > 0 ? n(man.hrMax, 0) : 0,
      rhr: detOr0('hrRest'),
      /* §∅ — absent ≠ sea level. `n(p.elevation, 0)` published a coast night for an empty profile:
         0 m is a LEGAL elevation, so no reader could tell the two apart. Null, always. */
      elev: n(p.elevation, null)
    };
  }
  const v = (id, d) => {
    const e = document.getElementById(id);
    const n = e ? parseFloat(e.value) : NaN;
    return isFinite(n) ? n : d;
  };
  const sx = document.getElementById('profSex');
  return {
    age: v('profAge', null), // §∅ — absent ≠ a population mean, the same rule as the path above
    sex: sx ? sx.value : 'M',
    weight: v('profWeight', null),
    height: v('profHeight', null),
    sbp: v('profSBP', null), // §∅ — absent ≠ a population mean, the same rule as the path above
    dbp: v('profDBP', null), // §∅ — absent ≠ a population mean, the same rule as the path above
    vo2gt: v('profVO2', 0),
    hrmax: v('profHRmax', 0),
    rhr: v('profRHR', 0),
    elev: v('profElev', null) // §∅ — absent ≠ sea level, the same rule as the DexProfile path above
  };
}

// ── ANS age REMOVED 2026-06-23 (BADGE-COVERAGE-AUDIT-FOLLOWUPS R1, external-review WP-A):
//    a population age-regression dressed as a personal age — no external validation, needs a
//    "not a real age" disclaimer to surface, so it does not earn a card or a KPI tile. The KPI
//    tile + its pxAnsAge() composite are deleted; VO₂ remains at research depth. Do not reinstate.

// ── Welltory history (the loaded CSV) → arrays + previous measurement ─────────
function pxHistory() {
  if (!welltoryData || !welltoryData.header || !welltoryData.rows.length) return null;
  const H = welltoryData.header;
  const idx = (n) => H.indexOf(n);
  const iRm = idx('rMSSD'),
    iSd = idx('SDNN'),
    iDt = idx('Date') >= 0 ? idx('Date') : idx('Time');
  // CLOCK CONTRACT §3 — resolve the file's date order ONCE, before parsing any row (DEEP-AUDIT-II
  // §1.10). `{ preferDMY: true }` is a PREFERENCE, not the lock: it only breaks GENUINELY ambiguous
  // rows, so an unambiguous row (day > 12) still decides for itself and the order can FLIP MID-FILE.
  // Welltory ships both D/M/Y and M/D/Y. Same defect + same fix as oxydex-dsp.js:552-556.
  const _order =
    typeof DexClock !== 'undefined' && DexClock.resolveDMY
      ? DexClock.resolveDMY(
          welltoryData.rows.map((r) => r[iDt] || ''),
          true
        )
      : { dmy: true, locked: false };
  // §1.1 — pass the contradiction through so the ambiguous slash shapes refuse instead of guessing
  const _tsOpts = { preferDMY: _order.dmy, dmyLocked: _order.locked, dmyContradictory: _order.contradictory === true };
  const _rowsParsed = welltoryData.rows
    .map((r) => {
      const p = parseTimestamp(r[iDt] || '', _tsOpts); // CLOCK-UNIFY floating wall-clock
      return {
        tMs: p ? p.tMs : NaN,
        date: p ? new Date(p.tMs) : null,
        rmssd: parseFloat(r[iRm]),
        sdnn: parseFloat(r[iSd])
      };
    })
    .filter((r) => isFinite(r.rmssd));
  /* ∅ §6 — the map above writes `tMs: p ? p.tMs : NaN`, so the absence is explicit, and `NaN || 0`
     then read it as 1970-01-01. A row whose Welltory stamp never parsed therefore LED this
     oldest-first series and became the earliest point on every overview chart. The shared key sorts
     an unplaceable row last and leaves the placeable order unchanged. */
  const rows = DexClock.sortEventsByClock(_rowsParsed, null); // oldest→newest
  if (!rows.length) return null;
  return { rows, prev: rows[rows.length - 1] };
}

const pxMean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const pxStd = (a) => {
  const m = pxMean(a);
  return Math.sqrt(pxMean(a.map((v) => (v - m) ** 2)));
};

/* 🔴 §∅ (ABSENCE-SURVEY rows `fdecb819a9f7` and `b380fa8a306c`) — A NOMINAL WINDOW IS NOT A COVERED
   ONE. Both surfaces below slice the last N ROWS of the Welltory history, and `pxHistory` returns a
   file with as few as one row, so "Recovery debt 3/14d" stood over four measurements and "vs 7d
   baseline" stood over a slice that can span a month. §∅ reduced COVERAGE annotates, so each surface
   now states the span its own stamps cover. A row whose Welltory stamp never parsed holds `tMs: NaN`
   and still counts as a measurement, so it can never widen a span it cannot place. */
const pxSpanDays = (rws) => {
  let n = 0,
    lo = Infinity,
    hi = -Infinity;
  for (const r of rws) {
    const t = r && r.tMs;
    if (!isFinite(t)) continue;
    n++;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  if (n < 2) return null;
  return Math.floor((hi - lo) / 86400000) + 1;
};
const pxSpanTxt = (rws) => {
  const d = pxSpanDays(rws);
  return d == null ? rws.length + ' meas' : d + 'd';
};

/* PX-3 (Tern batch 197 M2) — THE MOMENTUM FITS lnRMSSD AGAINST THE STAMP. It fitted against the row
   index after a filter, so the index stood for neither the night nor the day, and several rows in one
   night counted as several days. The fit now reads each row's own `tMs` in days. A row with no stamp,
   or with no finite lnRMSSD, leaves the fit. Under 4 placed rows, or over a span of 0, there is no
   slope, so the answer is null. The chip prints the count and the span beside its arrow. */
/* JAY-HRV-3 — the rule of `slopeDirection` in hrvdex-dsp.js: 1 or −1 when |slope| / SE passes the
   two-sided 5 % point of Student's t at n − 2 degrees of freedom, 0 when it does not, and null when
   the table holds no point for the count. The window holds 14 rows at most. */
const PX_T_975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179];
const pxSlopeDirection = (pts, slope, mx, my, sxx) => {
  const tCrit = PX_T_975[pts.length - 3];
  if (tCrit === undefined || !Number.isFinite(slope)) return null;
  // An absolute limit: it assumes values of size 1, such as ln(rMSSD).
  if (Math.abs(slope) * Math.sqrt(sxx) < 1e-9) return 0;
  const sse = pts.reduce((s, p) => s + (p.y - my - slope * (p.x - mx)) ** 2, 0);
  const se = Math.sqrt(sse / (pts.length - 2) / sxx);
  return Math.abs(slope) > tCrit * se ? Math.sign(slope) : 0;
};
const pxMomentum = (rws) => {
  const pts = [];
  for (const r of rws || []) {
    const y = r && r.rmssd > 0 ? Math.log(r.rmssd) : NaN;
    if (r && isFinite(r.tMs) && isFinite(y)) pts.push({ x: r.tMs / 86400000, y, tMs: r.tMs });
  }
  if (pts.length < 4) return null;
  const mx = pxMean(pts.map((p) => p.x)),
    my = pxMean(pts.map((p) => p.y));
  let nu = 0,
    de = 0;
  for (const p of pts) {
    nu += (p.x - mx) * (p.y - my);
    de += (p.x - mx) ** 2;
  }
  if (!(de > 0)) return null;
  return { slopePerDay: nu / de, dir: pxSlopeDirection(pts, nu / de, mx, my, de), n: pts.length, spanDays: pxSpanDays(pts) };
};

/* ONE RATIO, ONE NAME (owner 2026-12-23, #19919). The hero called it "Recovery" and the tile "Recov
   Index", over two copies of the arithmetic. It is the rMSSD of this reading over the mean rMSSD of the
   last 7 rows of the loaded log. With no log there is no baseline, so there is no value. The late/early
   ratio of one recording is a different quantity, and it no longer stands under this name.
   ∅ A row that measured no rMSSD is not a row of 0 ms: only the measured rows count, at least 3 of them,
   and `short` names the count when a row dropped out. */
const pxVsBaseline = (r, hist) => {
  const r7 = hist ? hist.rows.slice(-7) : [];
  const rm7 = r7.map((x) => x.rmssd).filter(Number.isFinite);
  const rm7m = rm7.length >= 3 ? pxMean(rm7) : null;
  if (r.dispRm == null) return { rmssdVsBaseline: null, sub: 'no rMSSD in this recording' };
  if (!(rm7m > 0)) return { rmssdVsBaseline: null, sub: 'needs 3 measurements in the log' };
  return { rmssdVsBaseline: +(r.dispRm / rm7m).toFixed(2), sub: '>1.05 = above ' + pxSpanTxt(r7) + ' base' + (rm7.length < r7.length ? ' · n ' + rm7.length + ' of ' + r7.length : '') };
};
const pxVsBaselineBand = (v) => (v == null ? 'neutral' : v > 1 ? 'ok' : v > 0.85 ? 'warn' : 'bad');

// ── WHAT NO CARD HOLDS (it stands above the summary) ────────────────────────────────
/* This block was a large card of its own (the hero). Its values stand on the cards now, with their grades, so
   it keeps the parts that no card holds: why a value is absent or has no grade, the share that was kept, and
   two trends of the log. It gives no advice and no score (#19919). An empty block stays hidden. */
function renderHeroPx(r) {
  const wrap = document.getElementById('heroWrap');
  if (!wrap || !r) return;
  /* ∅ A refused whole record (`hrvReason`, `pulsedex-app.js`) has no rMSSD, and absence earns no band. */
  const _noValue = r.dispRm == null || !isFinite(r.dispRm);
  const hold = pdGradeHold(r);
  /* The tier NAMES the fault, and the faults are different (PU-1). `pdNotScored` owns both the tier
     and the sentence under it, so the two cannot name different causes (368 B1). */
  const refusal = _noValue ? pdNotScored(r.hrvReason || r.diffReason) : null;
  const tier = refusal ? refusal.tier : hold ? hold.tier : '';
  const note = refusal ? refusal.note : hold ? 'The numbers stand, but the ranges do not apply to this reading: ' + hold.note + '.' : '';
  let html = tier ? `<p><b>${escapeHTML(tier)}</b></p><p>${escapeHTML(note)}</p>` : '';
  /* JAY-PULSE-4 — a reduced coverage ANNOTATES the value (§∅), so the share that reached the analysis
     stands beside it whenever the Coverage row does not grade it ok. */
  if (['warn', 'bad'].includes(pdKeptGrade(r))) html += `<p data-kept-share="1">${evBadge('Coverage')} Recording kept: ${pdKeptPct(r)} %</p>`;

  // trend chips from history
  const hist = pxHistory();
  if (hist && hist.rows.length >= 4) {
    let chips = '';
    const mo = pxMomentum(hist.rows.slice(-14));
    if (mo) {
      const t = mo.dir === 1 ? '↗ The rMSSD of your log goes up' : mo.dir === -1 ? '↘ The rMSSD of your log goes down' : '→ No clear trend in the rMSSD of your log';
      chips += `<span>${evBadge('rMSSD')}${t} · ${mo.n} readings in ${mo.spanDays} days</span>`;
    }
    /* Measurements in the last 14 rows under 90 % of the mean of the whole log, over the span those rows
       cover. The chip was "Recovery debt", a state that nobody measured (#20029 F6). */
    const last14 = hist.rows.slice(-14);
    const base = pxMean(hist.rows.map((x) => x.rmssd));
    const low = last14.filter((x) => x.rmssd < base * 0.9).length;
    chips += `<span>${evBadge('rMSSD')}rMSSD under 90 % of the log mean ${low}/${pxSpanTxt(last14)}</span>`;
    html += `<p class="px-chips">${chips}</p>`;
  }
  wrap.innerHTML = html;
  wrap.classList.toggle('show', !!html);
}

// ── PROJECTED ANS AGE + projected-BP card REMOVED 2026-06-21 (external-review WP-A):
//    a population age regression + cuffless BP from HRV. VO₂ remains at research depth
//    in the KPI grid. ⚠️ This line used to claim pxAnsAge() was "still used for the KPI delta". It
//    is NOT: pxAnsAge has no call site anywhere in the tree, and line 70 of this same file already
//    says the tile and its composite are deleted. Two comments in one file asserting opposite
//    things about the same removed function is a trap for the next reader (FOLLOWUPS-II §2.3).

// ── PROFILE body-composition derivations ───────────────────────────────────────
function renderProfileDerivedPx() {
  if (window._pxPanel) {
    window._pxPanel.refresh();
    return;
  } // unified panel owns derived now
  const d = document.getElementById('profileDerived');
  if (!d) return;
  const p = pxProfile();
  // §∅ — every tile below refuses while a term it needs is absent; none of them falls back to a mean.
  const hasWH = p.weight != null && p.height != null;
  const bmi = hasWH ? p.weight / (p.height / 100) ** 2 : null;
  const bsa = hasWH ? Math.sqrt((p.height * p.weight) / 3600) : null;
  const ibwRaw = p.sex === 'M' ? 50 + 2.3 * (p.height / 2.54 - 60) : 45.5 + 2.3 * (p.height / 2.54 - 60);
  const ibw = p.height == null ? null : ibwRaw;
  // entered HRmax, else Tanaka (matches VO₂ calc); with no age entered there is no Tanaka to give
  const hrmax = p.hrmax > 0 ? Math.round(p.hrmax) : p.age == null ? null : Math.round(208 - 0.7 * p.age);
  // §∅ — no entered pair, no MAP and no pulse pressure; a default pair would publish both
  const hasBP = p.sbp != null && p.dbp != null;
  const map_ = hasBP ? Math.round(p.dbp + (p.sbp - p.dbp) / 3) : null;
  const pp = hasBP ? p.sbp - p.dbp : null;
  const bmrRaw = p.sex === 'M' ? Math.round(10 * p.weight + 6.25 * p.height - 5 * p.age + 5) : Math.round(10 * p.weight + 6.25 * p.height - 5 * p.age - 161);
  const bmr = hasWH && p.age != null ? bmrRaw : null;
  const vo2abs = p.vo2gt > 0 && p.weight != null ? ((p.vo2gt * p.weight) / 1000).toFixed(2) : '—';
  const bmiCat = bmi == null ? null : bmi < 18.5 ? 'Underweight' : bmi < 25 ? 'Normal' : bmi < 30 ? 'Overweight' : 'Obese';
  // VO₂ percentile (Cooper Institute bands)
  function vo2Perc(vo2, age, sex) {
    if (!(vo2 > 0) || age == null || !isFinite(age)) return null; // §∅ — no age, no Cooper band
    const m = {
      20: [
        [31, 5],
        [37, 20],
        [42, 40],
        [49, 60],
        [55, 80],
        [62, 95]
      ],
      30: [
        [29, 5],
        [35, 20],
        [40, 40],
        [46, 60],
        [52, 80],
        [59, 95]
      ],
      40: [
        [25, 5],
        [31, 20],
        [36, 40],
        [42, 60],
        [49, 80],
        [56, 95]
      ],
      50: [
        [22, 5],
        [27, 20],
        [31, 40],
        [37, 60],
        [44, 80],
        [51, 95]
      ],
      60: [
        [18, 5],
        [23, 20],
        [27, 40],
        [32, 60],
        [38, 80],
        [45, 95]
      ]
    };
    const f = {
      20: [
        [26, 5],
        [31, 20],
        [36, 40],
        [41, 60],
        [48, 80],
        [55, 95]
      ],
      30: [
        [24, 5],
        [29, 20],
        [33, 40],
        [39, 60],
        [45, 80],
        [52, 95]
      ],
      40: [
        [21, 5],
        [25, 20],
        [29, 40],
        [34, 60],
        [40, 80],
        [47, 95]
      ],
      50: [
        [18, 5],
        [22, 20],
        [26, 40],
        [30, 60],
        [37, 80],
        [44, 95]
      ],
      60: [
        [15, 5],
        [19, 20],
        [22, 40],
        [27, 60],
        [34, 80],
        [40, 95]
      ]
    };
    const bin = age < 30 ? '20' : age < 40 ? '30' : age < 50 ? '40' : age < 60 ? '50' : '60';
    const pts = (sex === 'M' ? m : f)[bin];
    for (let j = 0; j < pts.length - 1; j++) {
      if (vo2 >= pts[j][0] && vo2 < pts[j + 1][0]) {
        const fr = (vo2 - pts[j][0]) / (pts[j + 1][0] - pts[j][0]);
        return Math.round(pts[j][1] + fr * (pts[j + 1][1] - pts[j][1]));
      }
    }
    return vo2 >= pts[pts.length - 1][0] ? 99 : 1;
  }
  const vp = vo2Perc(p.vo2gt, p.age, p.sex);
  // §∅ — a null percentile is not the bottom of the scale; `vp >= 20` is false for null, so the
  // old expression read an absent age as the verdict 'Poor'.
  const vCat = p.vo2gt > 0 ? (vp == null ? '(enter age)' : vp >= 80 ? 'Excellent' : vp >= 60 ? 'Good' : vp >= 40 ? 'Average' : vp >= 20 ? 'Fair' : 'Poor') : '(enter VO₂)';
  const inch = p.height == null ? null : (p.height / 2.54).toFixed(0);
  const di = (l, v, f) => `<div class="prof-derived-item"><b>${l}</b> ${v}${f ? `<span class="pdi-formula">${f}</span>` : ''}</div>`;
  // §∅ — a refused tile shows a dash and names the absent term, never a figure from a mean.
  const bmiTxt = bmi == null ? '—' : bmi.toFixed(1) + ' (' + bmiCat + ')';
  const bmiFml = bmi == null ? 'enter weight and height' : 'kg ÷ m² = ' + p.weight + ' ÷ ' + (p.height / 100).toFixed(2) + '²';
  const ibwTxt = ibw == null ? '—' : ibw.toFixed(1) + ' kg';
  const ibwFml = ibw == null ? 'enter height' : 'Devine: ' + (p.sex === 'M' ? '50' : '45.5') + ' + 2.3·(' + inch + 'in−60)';
  const bsaTxt = bsa == null ? '—' : bsa.toFixed(2) + ' m²';
  const bsaFml = bsa == null ? 'enter weight and height' : 'Mosteller: √(' + p.height + '·' + p.weight + '/3600)';
  const bmrTxt = bmr == null ? '—' : bmr + ' kcal';
  const bmrFml = bmr == null ? 'enter age, weight and height' : 'Mifflin: 10·w+6.25·h−5·a' + (p.sex === 'M' ? '+5' : '−161');
  const hrmaxTxt = hrmax == null ? '—' : hrmax + ' bpm';
  // §∅ — one absent-reason line serves all three BP rows, so no row captions a figure nobody entered
  const bpFml = hasBP ? null : 'enter your resting blood pressure';
  const mapTxt = map_ == null ? '—' : map_ + ' mmHg';
  const ppTxt = pp == null ? '—' : pp + ' mmHg';
  const bpTxt = hasBP ? p.sbp + '/' + p.dbp : '—';
  const hrmaxFml = p.hrmax > 0 ? 'your entry' : p.age == null ? 'enter age, or your own HRmax' : 'Tanaka: 208−0.7·' + p.age;
  const vo2absFml = p.vo2gt > 0 ? (p.weight == null ? 'enter weight' : 'VO₂·weight/1000 = ' + p.vo2gt + '·' + p.weight + '/1000') : 'enter VO₂max ground truth';
  const bandFml =
    p.age == null
      ? 'Cooper bands (enter age)'
      : 'Cooper bands (' + (p.age < 30 ? '20s' : p.age < 40 ? '30s' : p.age < 50 ? '40s' : p.age < 60 ? '50s' : '60+') + ' ' + (p.sex === 'M' ? 'M' : 'F') + ')';
  const grp = (l, items) => `<div class="pd-group"><span class="pd-group-label">${l}</span><div class="pd-group-grid">${items}</div></div>`;
  d.innerHTML =
    grp('Body composition', di('BMI', bmiTxt, bmiFml) + di('IBW', ibwTxt, ibwFml) + di('BSA', bsaTxt, bsaFml) + di('BMR', bmrTxt, bmrFml)) +
    grp(
      'Cardiovascular',
      di('HRmax', hrmaxTxt, hrmaxFml) +
        di('MAP', mapTxt, bpFml || 'DBP + ⅓(SBP−DBP)') +
        di('Pulse pressure', ppTxt, bpFml || 'SBP − DBP = ' + p.sbp + '−' + p.dbp) +
        di('Resting BP', bpTxt, bpFml || 'your entry')
    ) +
    grp(
      'Respiratory / fitness',
      di('VO₂ absolute', vo2abs + (vo2abs !== '—' ? ' L/min' : ''), vo2absFml) + di('VO₂ category', vCat, 'Cooper Institute norms') + di('VO₂ percentile', vp != null ? '~' + vp + 'th' : '—', bandFml)
    );
}

// ── THE NUMBER CARDS ───────────────────────────────────────────────────────────
/* One list holds each card with its grade, and the pages of the menu draw their cards from it. `l` is the
   registry label, which gives the badge. `ref` is the range that the grade reads, `w` replaces the words of a
   grade, `why` is the reason code of an absent value. */
function pxKpiList(r) {
  const hist = pxHistory();
  const prev = hist ? hist.prev : null;
  const vsBase = pxVsBaseline(r, hist);
  let sdz = null,
    sdzSub = 'vs rolling baseline';
  if (hist) {
    const r7 = hist.rows.slice(-7);
    if (r7.length >= 3) {
      const r7txt = pxSpanTxt(r7);
      /* ∅ Only the rows that measured an SDNN count, at least 3, and the tile names the covered count
         when a row dropped out (§∅: reduced COVERAGE annotates). `pxVsBaseline` does the same. */
      const sd7 = r7.map((x) => x.sdnn).filter(Number.isFinite);
      const sg = sd7.length >= 3 ? pxStd(sd7) : null;
      sdz = sg && r.dispSd != null ? +((r.dispSd - pxMean(sd7)) / sg).toFixed(2) : null;
      sdzSub = 'vs ' + r7txt + ' baseline' + (sd7.length < r7.length ? ' · n ' + sd7.length + ' of ' + r7.length : '');
    }
  }
  if (sdz == null) {
    // population z-score: adult SDNN norm ≈ 50 ms, SD ≈ 16 (Task Force / Nunan 2010)
    sdz = r.dispSd == null ? null : +((r.dispSd - 50) / 16).toFixed(2);
    sdzSub = 'vs population norm';
  }
  const vei = r.dispRm == null ? null : +(r.dispRm / r.dispHr).toFixed(2);
  /* ∅ `isFinite(null)` is TRUE — the global coerces, and `null`, `''` and `false` all become 0.
     The previous row's metrics come from `pulsedex-app.js` `_r1`, which writes `null` for a value
     the night did not measure, so this guard admitted that `null` and published `cur - null`: a
     "vs prev" delta equal to the WHOLE current value, as if the earlier night had measured 0.
     `Number.isFinite` does not coerce. `cur` carries the same test for the same reason. */
  const D = (cur, key, inv) => (Number.isFinite(cur) && prev && Number.isFinite(prev[key]) ? { d: cur - prev[key], inv: !!inv } : null);
  /* ∅ `_kc` and `_kn` live at module scope — one grader and one formatter. */
  const _kpn = r.longRec ? r.dispPn : r.pnn50;
  // MSX-32 — on a long record these three tiles print window medians, and those read no run window.
  const _kcut = (l) => (r.longRec && (l === 'SDNN' || l === 'rMSSD' || l === 'pNN50') ? '' : pdCutNote(r, l));
  const pair = r.diffReason || r.hrvReason || (r.pairs === 0 ? 'no-pairs' : null),
    spec = r.freqReason || r.hrvReason,
    rep = r.repReason || r.hrvReason,
    whole = r.researchReason || r.hrvReason;
  const nWin = Array.isArray(r.windows) ? r.windows.length : 0; // absence-ok: a count of windows that exist
  const mid = r.longRec && nWin ? 'middle value of ' + nWin + ' windows' : 'whole reading';
  const share = pdMedianShare(r).replace(' · ', '');
  const left = ['clockSeamWindows', 'ectopicRunWindows', 'shortWindows'].reduce((n, q) => n + (Array.isArray(r[q]) ? r[q].length : 0), 0);
  const pbStrong = !!(r.pb && r.pb.strong);
  const K = [
    { l: 'SDNN', v: _kn(r.dispSd), s: mid, ref: pxRef('sdnn', 'ms'), c: _triCls(pdBand('sdnn', r.dispSd)), why: r.hrvReason, delta: D(r.dispSd, 'sdnn'), u: 'ms' },
    { l: 'rMSSD', v: _kn(r.dispRm), s: share || mid, ref: pxRef('rmssd', 'ms'), c: _triCls(pdBand('rmssd', r.dispRm)), why: pair, delta: D(r.dispRm, 'rmssd'), u: 'ms' },
    { l: 'Baevsky SI', v: r.si, s: '', ref: pxRef('si'), c: _triCls(pdBand('si', r.si)), why: rep },
    { l: 'LF/HF', v: r.lfhf, s: '', ref: pxRef('lfhf'), c: r.lfhf == null ? 'neutral' : _triCls(pdBand('lfhf', r.lfhf)), why: spec },
    { l: 'rMSSD vs baseline', v: vsBase.rmssdVsBaseline != null ? vsBase.rmssdVsBaseline : '—', s: vsBase.sub, ref: 'above 1', c: _triCls(pxVsBaselineBand(vsBase.rmssdVsBaseline)) },
    {
      l: 'Coherence',
      v: r.coherence,
      s: '0 to 100, called “Coherence” in the export' + (share ? ' · ' + share : ''),
      ref: pxRef('coherence'),
      c: _triCls(pdBand('coherence', r.coherence)),
      why: r.scoreReason || pair
    },
    { l: 'SDNN Z', v: sdz != null ? sdz : '—', s: sdzSub, ref: 'above −0.5', c: sdz == null ? 'neutral' : sdz > -0.5 ? 'good' : sdz > -1.5 ? 'warn' : 'bad', why: r.hrvReason },
    {
      l: 'SD1/SD2',
      v: r.sd1sd2,
      s: 'whole reading' + (r.sd1 != null && r.sd2 != null ? ': ' + r.sd1 + ' ms ÷ ' + r.sd2 + ' ms' : ''),
      ref: pxRef('sd1sd2'),
      c: r.sd1sd2 == null ? 'neutral' : _triCls(pdBand('sd1sd2', r.sd1sd2)),
      why: pair
    },
    { l: 'HF n.u.', v: r.hfnu, s: r.lfnu == null ? '' : 'LF share ' + r.lfnu + ' %', ref: 'above 35 %', c: _kc(r.hfnu, 35, 20), why: spec, u: '%' },
    {
      l: 'VO₂max Est',
      v: r.vo2adj,
      s: 'from the heart rates of the profile',
      ref: 'from 45',
      c: r.vo2adj == null ? 'neutral' : r.vo2adj >= 45 ? 'good' : r.vo2adj >= 40 ? 'warn' : 'bad',
      why: r.vo2base == null ? 'no-profile' : pair,
      u: 'ml/kg/min'
    },
    /* SBP Est / DBP Est rows REMOVED 2026-06-21 (external-review WP-A) — cuffless BP from HRV. */
    { l: 'ABS', v: r.abs, s: '−1 sympathetic, +1 parasympathetic', ref: '−0.3 to 0.3', c: _triCls(pdAbsGrade(r.abs)), why: spec },
    { l: 'Vagal Eff', v: vei, s: '', ref: 'above 0.55', c: _kc(vei, 0.55, 0.4), why: pair, u: 'ms per bpm' },
    {
      l: 'DFA α1',
      v: r.dfa1 == null ? '—' : r.dfa1,
      s: 'fractal scaling',
      ref: '0.9–1.2',
      c: r.dfa1 == null ? 'neutral' : r.dfa1 >= 0.9 && r.dfa1 <= 1.2 ? 'good' : r.dfa1 < 0.75 || r.dfa1 > 1.5 ? 'bad' : 'warn',
      why: r.dfa1Reason || spec || rep
    },
    {
      l: 'SampEn',
      v: r.sampen == null ? '—' : r.sampen,
      s: 'how irregular the beat intervals are',
      ref: 'from 1',
      c: r.sampen == null ? 'neutral' : r.sampen >= 1 ? 'good' : r.sampen >= 0.6 ? 'warn' : 'bad',
      why: spec || rep
    },
    {
      l: 'Tri Index',
      v: r.triIdx,
      s: r.triIdxNorm === true ? 'from the shape of the distribution' : 'from the shape of the distribution · under 20 min, so not graded',
      ref: r.triIdxNorm === true ? 'from 15' : '',
      c: _triCls(triIdxGrade(r.triIdx, r.triIdxSpanMin)),
      why: whole
    },
    { l: 'Decel Cap', v: r.dc == null ? '—' : r.dc, s: '', ref: 'from 4.5 ms', c: r.dc == null ? 'neutral' : r.dc >= 4.5 ? 'good' : r.dc >= 2.5 ? 'warn' : 'bad', why: whole, u: 'ms' },
    {
      l: 'Resp Rate',
      v: r.respRate,
      s: 'from the beat intervals',
      ref: pxRef('resp'),
      c: r.respRate == null ? 'neutral' : _triCls(pdRespGrade(r)),
      w: pbStrong ? 'not reliable: the heart rate shows a sign of periodic breathing' : '',
      why: spec || 'no-breath-peak',
      u: '/min'
    },
    { l: 'pNN50', v: _kn(_kpn), s: mid, ref: pxRef('pnn50', '%'), c: _triCls(pdBand('pnn50', _kpn)), why: pair, u: '%' },
    {
      l: 'Coverage',
      v: _kn(r.coverage),
      s: nWin ? left + ' of ' + (nWin + left) + ' windows left out' : '',
      ref: 'from 95 %',
      c: r.coverage == null ? 'neutral' : r.coverage >= 95 ? 'good' : r.coverage >= 85 ? 'warn' : 'bad',
      why: 'no-span',
      u: '%'
    },
    {
      l: 'Artifacts',
      v: _kn(r.artifactPct),
      s: r.nArtifact != null && r.N != null ? Number(r.nArtifact).toLocaleString('en-US') + ' of ' + Number(r.N).toLocaleString('en-US') + ' beats' : '',
      ref: 'below 2 %',
      c: r.artifactPct == null ? 'neutral' : r.artifactPct < 2 ? 'good' : r.artifactPct < 8 ? 'warn' : 'bad',
      u: '%'
    },
    /* These carry no grade on a card. The table of all numbers holds the range of each one that has a range. */
    { l: 'Mean HR', v: r.dispHr, s: mid, c: 'neutral', u: 'bpm' },
    { l: 'HF Power', v: r.hf, s: mid, c: 'neutral', why: spec, u: 'ms²' },
    { l: 'LF Power', v: r.lf, s: mid, c: 'neutral', why: spec, u: 'ms²' },
    { l: 'Total Power', v: r.tp == null ? null : _tpTxt(r.tp), s: 'VLF, LF and HF together', c: 'neutral', why: spec, u: 'ms²' },
    { l: 'ANS SNS', v: r.sns, s: 'from LF/HF, 0 to 100', c: 'neutral', why: spec },
    { l: 'ANS PSNS', v: r.psns, s: 'from LF/HF, 0 to 100' + (r.satP ? ' · at the top of its scale' : ''), c: 'neutral', why: spec },
    { l: 'N (beats)', v: r.N == null ? null : Number(r.N).toLocaleString('en-US'), s: 'after the cleaning', c: 'neutral' },
    { l: 'Clean signal', v: r.health, s: 'from the corrected beats only, not from the gaps. About the data, not your health.', c: 'neutral', u: '/100' }
  ];
  if (r.longRec && r.sdann != null) K.push({ l: 'SDANN', v: r.sdann, s: 'spread of the 5-minute means', ref: pxRef('sdann', 'ms'), c: _triCls(pdBand('sdann', r.sdann)), u: 'ms' });

  // One pass over the built cards, so a card that a later unit adds inherits the hold (the table's shape).
  const hold = pdGradeHold(r);
  for (const k of K) {
    k.none = k.v === undefined || k.v === null || k.v === '' || k.v === '—' || k.v === 'NaN' || (typeof k.v === 'number' && isNaN(k.v));
    if (hold && k.l !== 'Coverage' && k.l !== 'Artifacts') {
      if (k.c !== 'neutral') k.held = hold.note;
      k.c = 'neutral';
    }
    k.cut = k.none ? '' : _kcut(k.l);
  }
  return K;
}
/** The range of a band in words: "from 35 ms", "to 150", "0.5–2". */
function pxRef(id, unit) {
  return pdNorm(id).replace('≥', 'from ').replace('≤', 'to ') + (unit ? ' ' + unit : '');
}
/** Why a card shows no value. A code with no words here is read as it stands. */
const PX_WHY = {
  'clock-seam': 'a break in the clock splits the recording',
  'clock-gap': 'a break in the clock splits the recording',
  'record-discontinuous': 'a long hole in the beats splits the recording',
  'ectopic-run': 'the app could not correct runs of beats',
  'irregular-rhythm': 'the rhythm is too irregular',
  'premature-beats': 'an early beat stands beside each pair',
  'no-pairs': 'no two kept beats stand side by side',
  'zero-variance': 'each beat interval is the same number',
  'constant-train': 'each beat interval is the same number',
  'no-span': 'the first or the last beat has no usable clock time',
  'no-breath-peak': 'the frequency result has no clear breathing peak',
  'no-profile': 'the profile holds no heart rates'
};
function pxWhy(code) {
  if (!code) return '';
  const k = String(code);
  return Object.prototype.hasOwnProperty.call(PX_WHY, k) ? PX_WHY[k] : escapeHTML(k.replace(/-/g, ' '));
}
/** The line below the value: the grade in words with its range, then what the value is, then the limits. */
function pxCardSub(k) {
  if (k.none) return [k.why ? 'no value: ' + pxWhy(k.why) : 'no value', k.why ? '' : k.s].filter(Boolean).join(' · ');
  const words = { good: 'in range', warn: 'outside the range', bad: 'far outside the range' }[k.c];
  const grade = k.w || (words ? words + ' (' + k.ref + ')' : k.ref ? 'reference range ' + k.ref : '');
  return [grade, k.held ? 'not graded: ' + k.held : '', k.s].filter(Boolean).join(' · ') + k.cut;
}
/* Icon and name of each card. The registry, the export and the CSV files keep their own names. */
const PX_CARD = {
  rMSSD: ['pulse', 'rMSSD'],
  SDNN: ['wave', 'SDNN'],
  pNN50: ['bars', 'pNN50'],
  'Mean HR': ['pulse', 'Mean heart rate'],
  'LF/HF': ['bars', 'LF/HF'],
  'Baevsky SI': ['list', 'Baevsky stress index'],
  'Resp Rate': ['wave', 'Breathing rate'],
  Coverage: ['shield', 'Coverage'],
  Artifacts: ['check', 'Corrected beats'],
  'rMSSD vs baseline': ['arrow', 'rMSSD vs baseline'],
  SDANN: ['clock', 'SDANN'],
  'Tri Index': ['bars', 'Triangular index'],
  'SDNN Z': ['arrow', 'SDNN z-score'],
  'SD1/SD2': ['wave', 'SD1/SD2'],
  'DFA α1': ['list', 'Short-term scaling, DFA α1'],
  SampEn: ['bars', 'Sample entropy'],
  'Decel Cap': ['pulse', 'Deceleration capacity'],
  'HF Power': ['bars', 'HF power'],
  'LF Power': ['bars', 'LF power'],
  'Total Power': ['list', 'Total power'],
  'HF n.u.': ['bars', 'HF share of LF + HF'],
  'ANS SNS': ['arrow', 'Sympathetic score'],
  'ANS PSNS': ['arrow', 'Parasympathetic score'],
  ABS: ['arrow', 'Autonomic balance score'],
  'Vagal Eff': ['pulse', 'rMSSD ÷ heart rate'],
  Coherence: ['list', 'rMSSD to SDNN score'],
  'N (beats)': ['pulse', 'Beats'],
  'Clean signal': ['check', 'Clean signal'],
  'VO₂max Est': ['pulse', 'VO₂max, estimated']
};
/* The names of the full table that no card has. */
const PX_OTHER = {
  HR: 'Heart rate',
  'Mean RR': 'Mean beat interval',
  'Median RR': 'Median beat interval',
  'Min RR': 'Shortest beat interval',
  'Max RR': 'Longest beat interval',
  'VLF Power': 'VLF power',
  'HF nu': 'HF share of LF + HF',
  'LF nu': 'LF share of LF + HF',
  'VO₂ base': 'VO₂max, estimated from the heart rate',
  'VO₂ adj': 'VO₂max, estimated',
  'VO₂ GT': 'VO₂max from a laboratory',
  'Accel Cap': 'Acceleration capacity',
  'DFA α1': 'Short-term scaling, DFA α1',
  'DFA α2': 'Long-term scaling, DFA α2',
  'SDNN index': 'SDNN index',
  DateTime: 'Date and time',
  'SNS bal': 'SNS balance, LF ÷ HF',
  'PSNS bal': 'PSNS balance, HF ÷ LF',
  'Pulse HR': 'Mean heart rate'
};
/** The name that a reader sees for a registry label. The exports keep the label. */
const pxName = (label) => (Object.hasOwn(PX_CARD, label) ? PX_CARD[label][1] : Object.hasOwn(PX_OTHER, label) ? PX_OTHER[label] : label);
/* The cards of each page, in the order of the approved pictures. */
const PX_PAGES = {
  kpiGrid: ['rMSSD', 'SDNN', 'pNN50', 'Mean HR', 'LF/HF', 'Baevsky SI', 'Resp Rate', 'Coverage', 'Artifacts', 'rMSSD vs baseline'],
  hrvTiles: ['rMSSD', 'SDNN', 'SDANN', 'pNN50', 'Tri Index', 'SDNN Z', 'SD1/SD2', 'DFA α1', 'SampEn', 'Decel Cap'],
  freqTiles: ['HF Power', 'LF Power', 'Total Power', 'LF/HF', 'HF n.u.', 'ANS SNS', 'ANS PSNS', 'ABS', 'Vagal Eff', 'Coherence'],
  qualTiles: ['Coverage', 'Artifacts', 'N (beats)', 'Clean signal'],
  numTiles: ['VO₂max Est']
};
function pxCard(k) {
  const [icon, name] = PX_CARD[k.l];
  let more = '';
  if (k.delta && !k.none) {
    const v = k.delta.d;
    more = ` · ${Math.abs(v) < 0.05 ? '→' : v > 0 ? '↑' : '↓'} ${Math.abs(v).toFixed(1)}${k.u ? ' ' + k.u : ''} from the last entry in the log`;
  }
  const v = k.none ? '—' : typeof k.v === 'number' || /^-/.test(String(k.v)) ? String(k.v).replace('-', '−') : k.v;
  return window.DexParts.tile(icon, name, k.l, v, k.u, pxCardSub(k) + more).replace('class="ov-tile"', `class="ov-tile" data-k="${k.l}" data-grade="${k.c}"`);
}
function renderKpiGridPx(r) {
  const g = document.getElementById('kpiGrid');
  if (!g || !r) return;
  const K = pxKpiList(r);
  for (const id in PX_PAGES) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.innerHTML = PX_PAGES[id]
      .map((l) => K.find((k) => k.l === l))
      .filter(Boolean)
      .map(pxCard)
      .join('');
  }
  g.classList.add('show');
  renderSummaryPx(r, K);
}

// ── MEASUREMENT SUMMARY ────────────────────────────────────────────────────────
/* Nine values against the ranges of `PD_BANDS`. The words come from the grade of the card, so the summary and
   the card cannot differ. A value that is absent, held or not reliable goes to the third part with its cause. */
const PX_SUM = ['rMSSD', 'SDNN', 'pNN50', 'SDANN', 'LF/HF', 'Baevsky SI', 'Resp Rate', 'SD1/SD2', 'Coherence'];
const PX_LEFT = { 'no-beats': 'no beats', 'short-window': 'too few beats', 'clock-seam': 'a break in the clock', 'ectopic-run': 'runs of beats that the app could not correct' };
/** Why a window has no values, in words that follow "with". */
const pxLeft = (c) => PX_LEFT[c] || pxWhy(c);
/** Why the list holds no SDANN card. A split recording comes first: its reason also stands on the other cards. */
function pxNoSdann(r) {
  if (r.hrvReason) return ': ' + pxWhy(r.hrvReason);
  return r.longRec ? '' : ': it needs a long recording';
}
function renderSummaryPx(r, K) {
  const el = document.getElementById('pxSummary');
  if (!el) return;
  const part = { ok: [], out: [], lim: [] };
  const none = new Map(); // the names that share one cause stand in one sentence
  const hold = pdGradeHold(r);
  for (const l of PX_SUM) {
    const k = K.find((x) => x.l === l),
      name = PX_CARD[l][1];
    if (!k || k.none) {
      const why = k && k.why ? ': ' + pxWhy(k.why) : !k && l === 'SDANN' ? pxNoSdann(r) : '';
      if (!none.has(why)) none.set(why, []);
      none.get(why).push(name);
    } else if (k.w) part.lim.push(`${name}: not compared. The heart rate shows a sign of periodic breathing, so this rate is not reliable.`);
    else if (k.c === 'neutral') continue;
    else {
      const far = k.c === 'bad' ? 'far outside, ' : '';
      part[k.c === 'good' ? 'ok' : 'out'].push(`<div class="px-row"><span>${name} ${evBadge(l)}<small>${far}range ${k.ref}</small></span><b>${k.v}${k.u ? ' ' + k.u : ''}</b></div>`);
    }
  }
  // Each lost window gives its reason, and equal reasons stand together.
  const lost = [];
  for (const q of ['clockSeamWindows', 'ectopicRunWindows', 'shortWindows']) for (const w of Array.isArray(r[q]) ? r[q] : []) lost.push(w.reason);
  const nLost = lost.length;
  const lim = [];
  if (hold) lim.push(`The app compares no value with a range: ${hold.note}.`);
  if (nLost) {
    const why = [...new Set(lost)].map((c) => lost.filter((x) => x === c).length + ' with ' + pxLeft(c));
    lim.push(`${nLost} of ${nLost + r.windows.length} windows ${nLost === 1 ? 'has' : 'have'} no values: ${why.join(', ')}.`);
  }
  if (Number.isFinite(r.artifactPct)) lim.push(`${evBadge('Artifacts')} The app corrected ${r.artifactPct} % of the beats.`);
  for (const [why, names] of none) lim.push(`No value for ${names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' : ''}${names[names.length - 1]}${why}.`);
  lim.push(...part.lim, 'The ranges are general limits of the app. They do not use your age or sex.', 'Other numbers also have a range. See <a href="#slTbl">All Numbers</a>.');
  const html =
    `<div class="card-h">Measurement Summary</div><div class="px-sum">` +
    `<div><h4>In the reference range</h4>${part.ok.join('') || '<p>None.</p>'}</div>` +
    `<div><h4>Outside the reference range</h4>${part.out.join('') || '<p>None.</p>'}</div>` +
    `<div><h4>Limits of this reading</h4>${lim.map((t) => `<p>${t}</p>`).join('')}</div></div>`;
  el.innerHTML = html;
}

// ── orchestrator (called from calculate) ──────────────────────────────────────
function renderOverviewPx(r) {
  document.getElementById('heroTop').style.display = 'grid';
  document.getElementById('sec-profile').style.display = 'block';
  document.getElementById('profilePanel').style.display = 'block';
  renderHeroPx(r);
  renderProfileDerivedPx();
  renderKpiGridPx(r);
}

// ════════════════════════════════════════════════════════════════════════════
//  PROFILE — persistence · predictive hints · population/ideal norms
// ════════════════════════════════════════════════════════════════════════════
const PX_PROFILE_KEYS = ['profAge', 'profSex', 'profWeight', 'profHeight', 'profSBP', 'profDBP', 'profVO2', 'profHRmax', 'profRHR', 'profElev'];

function loadProfile() {
  // Storage unified onto the shared DexProfile engine (key `tepna_profile`,
  // PROFILE-UNIFY-BRIEF). DOM stays the runtime source of truth (pxProfile reads it);
  // only the persistence backend changes. Pristine guard keeps PulseDex's own HTML
  // defaults until the shared record holds real identity data.
  if (window.DexProfile) {
    try {
      DexProfile.migrate();
      if (window.DexProfile.renderPanel && !window._pxPanel) {
        window._pxPanel = window.DexProfile.renderPanel({
          node: 'pulsedex',
          mount: 'dexProfilePanel',
          onChange: function () {
            if (typeof reRender === 'function') reRender();
          }
        });
      }
      if (!DexProfile.isPristine()) {
        const p = DexProfile.get(),
          man = DexProfile.getRecord().manual || {};
        const set = (id, v) => {
          const el = document.getElementById(id);
          if (el != null && v != null && v !== '') el.value = v;
        };
        set('profAge', p.age);
        const sx = document.getElementById('profSex');
        if (sx) sx.value = p.sex === 'F' ? 'F' : 'M';
        set('profWeight', p.weight);
        set('profHeight', p.height);
        set('profSBP', p.sbp);
        set('profDBP', p.dbp);
        set('profVO2', man.vo2 != null ? man.vo2 : '');
        set('profHRmax', man.hrMax != null ? man.hrMax : '');
        set('profRHR', man.hrRest != null ? man.hrRest : '');
        set('profElev', p.elevation != null ? p.elevation : '');
      }
    } catch {}
    renderProfileDerivedPx();
    return;
  }
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem('pulsedex_profile') || 'null');
  } catch {}
  if (saved) {
    PX_PROFILE_KEYS.forEach((k) => {
      const el = document.getElementById(k);
      if (el && saved[k] != null && saved[k] !== '') el.value = saved[k];
    });
  }
  renderProfileDerivedPx();
}
function saveProfile() {
  if (window.DexProfile) {
    try {
      const g = (id) => {
        const e = document.getElementById(id);
        return e ? e.value : '';
      };
      const num = (v) => {
        const n = parseFloat(v);
        return isFinite(n) ? n : null;
      };
      // Guard on element existence — post panel-swap the legacy inputs are gone and the
      // unified panel owns persistence; this prevents a stray save from clobbering manual.
      if (document.getElementById('profAge')) {
        DexProfile.setManual('age', num(g('profAge')));
        if (document.getElementById('profSex')) DexProfile.setManual('sex', g('profSex'));
        if (document.getElementById('profWeight')) DexProfile.setManual('weight', num(g('profWeight')));
        if (document.getElementById('profHeight')) DexProfile.setManual('height', num(g('profHeight')));
        if (document.getElementById('profSBP')) DexProfile.setManual('sbp', num(g('profSBP')));
        if (document.getElementById('profDBP')) DexProfile.setManual('dbp', num(g('profDBP')));
        if (document.getElementById('profVO2')) DexProfile.setManual('vo2', num(g('profVO2')) > 0 ? num(g('profVO2')) : null);
        if (document.getElementById('profHRmax')) DexProfile.setManual('hrMax', num(g('profHRmax')) > 0 ? num(g('profHRmax')) : null);
        if (document.getElementById('profRHR')) DexProfile.setManual('hrRest', num(g('profRHR')) > 0 ? num(g('profRHR')) : null);
        if (document.getElementById('profElev')) DexProfile.setManual('elevation', num(g('profElev')));
      }
    } catch {}
    return;
  }
  const o = {};
  PX_PROFILE_KEYS.forEach((k) => {
    const el = document.getElementById(k);
    if (el) o[k] = el.value;
  });
  try {
    localStorage.setItem('pulsedex_profile', JSON.stringify(o));
  } catch {}
}

// user edited a field → persist + mark it as a manual override + re-derive
function onProfileInput(id, lblId) {
  saveProfile();
  if (lblId) {
    const l = document.getElementById(lblId);
    if (l) {
      l.textContent = '✓ your value';
      l.classList.remove('est');
    }
  }
  reRender();
}

function toggleProfilePanel() {
  const body = document.getElementById('profileBody'),
    btn = document.getElementById('profileToggleBtn');
  const open = body.style.display !== 'none';
  body.style.display = open ? 'none' : 'block';
  if (btn) btn.textContent = open ? '▼ expand' : '▲ collapse';
}

// expose for inline handlers + the cross-file surface (ESM-MIGRATION deep-3: overview is now an
// ES module, so pulsedex-render / -app resolve these as bare globals through window at call time)
Object.assign(window, {
  pxName,
  pxWhy,
  pxLeft,
  pxKpiList,
  PXKPI: { _kc, _kn, pdBand, pxMomentum },
  onProfileInput,
  toggleProfilePanel,
  loadProfile,
  saveProfile,
  renderOverviewPx,
  pxProfile,
  renderHeroPx,
  renderProfileDerivedPx,
  renderKpiGridPx,
  reRender: typeof reRender !== 'undefined' ? reRender : undefined
});
