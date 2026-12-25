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
const { parseTimestamp, triIdxGrade, pdCutNote } = window.PulseDex._bare;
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
/* The stamp of each log row, in row order: `{ tMs, dayOnly }`, or null when no date reads. `Time` joins
   `Date` when `Date` holds no clock time, the rule of `_hrvParseSummaryRows`. `dayOnly` marks a row
   whose text gives a day and no time. */
function pxRowStamps(log) {
  const iD = log.header.indexOf('Date'),
    iT = log.header.indexOf('Time');
  const hasClock = (s) => /\d{1,2}:\d{2}|^\d{10,}$/.test(s);
  const txt = log.rows.map((r) => {
    const d = String((iD >= 0 && r[iD]) || '').trim(),
      t = String((iT >= 0 && r[iT]) || '').trim();
    if (!d || !t || hasClock(d)) return d || t;
    return /^\d{1,2}:\d{2}/.test(t) ? d + ' ' + t : hasClock(t) ? t : d;
  });
  // CLOCK CONTRACT §3 — resolve the file's date order ONCE, before parsing any row (DEEP-AUDIT-II
  // §1.10). `{ preferDMY: true }` is a PREFERENCE, not the lock: it only breaks GENUINELY ambiguous
  // rows, so an unambiguous row (day > 12) still decides for itself and the order can FLIP MID-FILE.
  // Welltory ships both D/M/Y and M/D/Y. Same defect + same fix as oxydex-dsp.js:552-556.
  const _order = typeof DexClock !== 'undefined' && DexClock.resolveDMY ? DexClock.resolveDMY(txt, true) : { dmy: true, locked: false };
  // §1.1 — pass the contradiction through so the ambiguous slash shapes refuse instead of guessing
  const _tsOpts = { preferDMY: _order.dmy, dmyLocked: _order.locked, dmyContradictory: _order.contradictory === true };
  return txt.map((s) => {
    const dayOnly = !hasClock(s); // the shared parser refuses a bare day, so the day reads at its midnight
    const p = s ? parseTimestamp(dayOnly ? s + ' 00:00' : s, _tsOpts) : null; // CLOCK-UNIFY floating wall-clock
    return p ? { tMs: p.tMs, dayOnly } : null;
  });
}

/* ∅ ONE CELL HOLDS ONE NUMBER, the rule of `numOrNull` in hrvdex-dsp.js. A quoted `45,9` is a decimal
   comma or a thousands mark, and `parseFloat` read 45. The file does not say which, so the cell refuses. */
const pxCellNum = (cell) => {
  const s = String(cell == null ? '' : cell).trim();
  const m = s.includes(',') ? null : /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(s);
  return m && !/\d/.test(s.slice(m[0].length)) ? parseFloat(m[0]) : NaN;
};

function pxHistory() {
  if (!welltoryData || !welltoryData.header || !welltoryData.rows.length) return null;
  const idx = (n) => welltoryData.header.indexOf(n);
  const iRm = idx('rMSSD'),
    iSd = idx('SDNN'),
    iEn = idx('Energy(HRV)');
  const stamps = pxRowStamps(welltoryData);
  const _rowsParsed = welltoryData.rows
    .map((r, i) => {
      const p = stamps[i];
      return {
        tMs: p ? p.tMs : NaN,
        dayOnly: !!p && p.dayOnly,
        rmssd: pxCellNum(r[iRm]),
        sdnn: pxCellNum(r[iSd]),
        energy: pxCellNum(r[iEn])
      };
    })
    .filter((r) => isFinite(r.rmssd));
  /* ∅ §6 — the map above writes `tMs: p ? p.tMs : NaN`, so the absence is explicit, and `NaN || 0`
     then read it as 1970-01-01. A row whose Welltory stamp never parsed therefore LED this
     oldest-first series and became the earliest point on every overview chart. The shared key sorts
     an unplaceable row last and leaves the placeable order unchanged. */
  const rows = DexClock.sortEventsByClock(_rowsParsed, null); // oldest→newest
  return rows.length ? { rows } : null;
}

/* ONE SET OF ROWS FOR EVERY COMPARISON (Tern #24799). The ratio, "vs prev", the SDNN Z, the trend chip and
   the count chip compare this recording with the log. They read the last rows of the log, at any date, so
   an old recording was compared with later days, and a recording that the log already holds with itself.
   Only a dated row before this recording counts. `exportCSV` writes the stamp to the minute, so the limit
   is the START OF THE MINUTE of `t0Ms`. A row with a day and no time counts only when its whole day is
   before that. ∅ With no such row there is no comparison, and `reason` names why. */
const pxEarlier = (r, hist) => {
  if (!hist) return { rows: [], prev: null, reason: null };
  if (r.t0Ms == null || !isFinite(r.t0Ms)) return { rows: [], prev: null, reason: 'this recording has no date' };
  const lim = Math.floor(r.t0Ms / 60000) * 60000;
  const rows = hist.rows.filter((x) => (x.dayOnly ? x.tMs + 86400000 <= lim : x.tMs < lim));
  return { rows, prev: rows.length ? rows[rows.length - 1] : null, reason: rows.length ? null : 'the log has no dated row before this recording' };
};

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
   last 7 log rows before this recording (`pxEarlier`). With no log there is no baseline, so there is no value. The late/early
   ratio of one recording is a different quantity, and it no longer stands under this name.
   ∅ A row that measured no rMSSD is not a row of 0 ms: only the measured rows count, at least 3 of them,
   and `short` names the count when a row dropped out. */
const pxVsBaseline = (r, earlier) => {
  const r7 = earlier.rows.slice(-7);
  const rm7 = r7.map((x) => x.rmssd).filter(Number.isFinite);
  const rm7m = rm7.length >= 3 ? pxMean(rm7) : null;
  if (r.dispRm == null || !(rm7m > 0)) return { rmssdVsBaseline: null, sub: earlier.reason || 'needs 3 earlier measurements in the log' };
  return { rmssdVsBaseline: +(r.dispRm / rm7m).toFixed(2), sub: '>1.05 = above ' + pxSpanTxt(r7) + ' base' + (rm7.length < r7.length ? ' · n ' + rm7.length + ' of ' + r7.length : '') };
};
const pxVsBaselineBand = (v) => (v == null ? 'neutral' : v > 1 ? 'ok' : v > 0.85 ? 'warn' : 'bad');

// ── HERO: rMSSD ───────────────────────────────────────────────────────────────
/* The hero showed the HRV Score and a training advice that read that score alone. The owner removed the
   score (2026-12-23, #19919), so the advice has no input. The card shows the measured rMSSD, its badge and
   its band, and it gives no advice. */
function renderHeroPx(r) {
  const wrap = document.getElementById('heroWrap');
  if (!wrap || !r) return;
  const rm = r.dispRm;
  /* ∅ A refused whole record (`hrvReason`, `pulsedex-app.js`) has no rMSSD, and absence earns no band. */
  const _noValue = rm == null || !isFinite(rm);
  const hold = pdGradeHold(r);
  const band = _noValue || hold ? 'neutral' : pdBand('rmssd', rm);
  const color = band === 'ok' ? 'good' : band;
  /* The tier NAMES the fault, and the faults are different (PU-1). `pdNotScored` owns both the tier
     and the sentence under it, so the two cannot name different causes (368 B1). */
  const refusal = _noValue ? pdNotScored(r.hrvReason) : null;
  const tier = refusal ? refusal.tier : hold ? hold.tier : 'Reference band ' + pdNorm('rmssd') + ' ms';
  const cssColor = color === 'good' ? 'var(--status-ok)' : color === 'warn' ? 'var(--status-caution)' : color === 'neutral' ? 'var(--text3)' : 'var(--status-concern)';

  const earlier = pxEarlier(r, pxHistory());
  const vsBase = pxVsBaseline(r, earlier);

  const note = refusal
    ? refusal.note
    : hold
      ? 'The numbers stand, but the bands do not apply to this reading: ' + hold.note + '.'
      : 'Beat-to-beat variability of this reading. Compare it with your own earlier readings, taken at the same time of day.';

  const subs = [
    { v: r.dispSd, fmt: (v) => v.toFixed(0), label: 'SDNN', cls: (v) => pdBand('sdnn', v) },
    { v: vsBase.rmssdVsBaseline, fmt: (v) => v.toFixed(2), label: 'rMSSD vs baseline', cls: pxVsBaselineBand }
  ];
  let subsHtml = '';
  subs.forEach((s) => {
    if (s.v == null || isNaN(s.v)) return;
    subsHtml += `<div class="readiness-subscore"><div class="rs-val ${hold ? 'neutral' : s.cls(s.v)}">${evBadge(s.label)}${s.fmt(s.v)}</div><div class="rs-label">${s.label}</div></div>`;
  });

  // trend chips from history
  let chips = '';
  if (earlier.reason) chips += `<div class="readiness-zone-chip neutral">No comparison with the log: ${escapeHTML(earlier.reason)}</div>`;
  if (earlier.rows.length >= 4) {
    const mo = pxMomentum(earlier.rows.slice(-14));
    if (mo) {
      const c = mo.dir === 1 ? 'ok' : mo.dir === -1 ? 'bad' : 'neutral';
      const a = mo.dir === 1 ? '↗' : mo.dir === -1 ? '↘' : '→';
      const t = mo.dir === 1 ? 'HRV trending up' : mo.dir === -1 ? 'HRV trending down' : 'No clear HRV trend';
      chips += `<div class="readiness-zone-chip ${c}">${a} ${t} · ${mo.n} meas/${mo.spanDays}d</div>`;
    }
    /* Measurements in the last 14 earlier rows under 90 % of the mean of all earlier rows. Both figures
       count ROWS, and the covered span stands beside them: rows over days gave "3/1d" for four rows on one
       day. The chip was "Recovery debt", a state that nobody measured (#20029 F6). */
    const last14 = earlier.rows.slice(-14);
    const base = pxMean(earlier.rows.map((x) => x.rmssd));
    const debt = last14.filter((x) => x.rmssd < base * 0.9).length;
    const dc = debt < 3 ? 'ok' : debt < 7 ? 'warn' : 'bad';
    chips += `<div class="readiness-zone-chip ${dc}">rMSSD under 90 % of the mean of ${earlier.rows.length} earlier rows: ${debt} of ${last14.length} · ${pxSpanTxt(last14)}</div>`;
  }

  const dateStr = r.t0Ms != null ? new Date(r.t0Ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';

  wrap.classList.add('show');
  wrap.innerHTML =
    `<div class="readiness-hero" style="--readiness-color:${escapeHTML(cssColor)}">` +
    `<div class="readiness-hero-label">rMSSD</div>` +
    (dateStr ? `<div class="readiness-date-badge">${escapeHTML(dateStr)} · ${escapeHTML(r.modeLabel || '')}</div>` : '') +
    `<div class="readiness-score" style="color:${cssColor}">${_noValue ? '—' : rm.toFixed(0) + ' ms'}</div>` +
    `<div class="readiness-tier">${tier}</div>` +
    (subsHtml ? `<div class="readiness-scores-grid">${subsHtml}</div>` : '') +
    `<div class="readiness-note">${note}</div>` +
    /* PZ-1 (257 F3) — THE HERO STATES THE SHARE OF BEATS THE CLEANER WROTE. A value over a night
       with a fifth of its beats corrected read exactly like a value over a clean night. The line
       is absent when no step measured the share (§∅), and the registry disc sits before its label. */
    (typeof r.artifactPct === 'number' && isFinite(r.artifactPct)
      ? `<div class="readiness-note" data-pz1="artifact-share">${evBadge('Artifacts')} Corrected beats: ${escapeHTML(String(r.artifactPct))} %` +
        (typeof r.nArtifact === 'number' ? ` (${escapeHTML(String(r.nArtifact))} of ${escapeHTML(String(r.N != null ? r.N : '—'))})` : '') +
        `</div>`
      : '') +
    /* JAY-PULSE-4 — a reduced coverage ANNOTATES the value (§∅), so the share that reached the analysis
       stands beside it whenever the Coverage row does not grade it ok. */
    (['warn', 'bad'].includes(pdKeptGrade(r)) ? `<div class="readiness-note" data-kept-share="1">${evBadge('Coverage')} Recording kept: ${pdKeptPct(r)} %</div>` : '') +
    (chips ? `<div class="readiness-zones">${chips}</div>` : '') +
    // DEEP-AUDIT §21 — the hero number carries the disc of the metric it prints.
    `<span class="ev-corner">${evBadge('rMSSD')}</span>` +
    `</div>`;
}

// ── PROJECTED ANS AGE + projected-BP card REMOVED 2026-06-21 (external-review WP-A):
//    a population age regression + cuffless BP from HRV. VO₂ remains at research depth
//    in the KPI grid. ⚠️ This line used to claim pxAnsAge() was "still used for the KPI delta". It
//    is NOT: pxAnsAge has no call site anywhere in the tree, and line 70 of this same file already
//    says the tile and its composite are deleted. Two comments in one file asserting opposite
//    things about the same removed function is a trap for the next reader (FOLLOWUPS-II §2.3).

// ── SECONDARY HERO: VALIDATED HRV BENCH (time-domain) ─────────────────────────
//    Replaces the removed ANS-age card in the #heroTop secondary slot with the
//    node's validated bench — RMSSD/SDNN/pNN50 (Task Force 1996) against their
//    population reference ranges. Reuses the .proj-card heroTop styling.
function renderHrvBenchPx(r) {
  const top = document.getElementById('heroTop');
  if (!top || !r) return;
  let host = document.getElementById('heroBenchPx');
  if (!host) {
    host = document.createElement('div');
    host.id = 'heroBenchPx';
    host.className = 'proj-grid';
    top.appendChild(host);
  }
  const rm = r.dispRm,
    sd = r.dispSd,
    pn = r.longRec ? r.dispPn : r.pnn50,
    hr = r.dispHr,
    tri = r.triIdx;
  /* ∅ A refused rMSSD graded the whole card red. An ungraded card carries no status class at all,
     which is what absence looks like here — the `cv-neutral` value class does the same below. */
  const hold = pdGradeHold(r);
  const rmC = hold ? 'neutral' : _triCls(pdBand('rmssd', rm));
  const sev = rmC === 'neutral' ? '' : 'proj-' + rmC;
  const vc = rmC === 'neutral' ? '' : 'proj-val-' + rmC;
  const f = (lbl, sub, val, unit, cls) =>
    `<div class="proj-factor"><span>${evBadge(lbl)}${lbl} <span style="opacity:.55">${sub}</span></span><span class="pf-val cv-${cls}">${val != null && !isNaN(val) ? val + ' ' + unit : '—'}</span></div>`;
  const sdC = hold ? 'neutral' : _triCls(pdBand('sdnn', sd));
  const pnC = hold ? 'neutral' : _triCls(pdBand('pnn50', pn));
  const st = (lbl, val, unit, cls) =>
    `<div class="proj-stat ps-${cls}"><span class="ps-label">${evBadge(lbl)}${lbl}</span><span class="ps-val">${val != null && !isNaN(val) ? val : '—'}<span class="ps-unit">${unit}</span></span></div>`;
  host.innerHTML =
    `<div class="proj-card ${sev}">` +
    // DEEP-AUDIT §21 — the same counterfeit ladder pill HRVDex carried: the word "validated" typed
    // as markup into a status-HUE pill. The ladder is never a hue and never hand-written; every
    // metric on this card already carries its real registry badge via evBadge(...).
    `<div class="proj-header"><span class="proj-icon">💓</span><span class="proj-title">HRV Bench · Time-Domain</span></div>` +
    `<div class="proj-main"><div class="proj-value ${vc}">${rm != null && !isNaN(rm) ? rm : '—'}</div><div class="proj-unit">ms · ${evBadge('rMSSD')}rMSSD (vagal tone)</div></div>` +
    `<div class="proj-waterfall">` +
    f('rMSSD', 'norm ' + pdNorm('rmssd') + ' ms', rm, 'ms', rmC) +
    f('SDNN', 'norm ' + pdNorm('sdnn') + ' ms', sd, 'ms', sdC) +
    f('pNN50', 'norm ' + pdNorm('pnn50') + ' %', pn, '%', pnC) +
    `</div>` +
    `<div class="proj-extra">` +
    st('Mean HR', hr != null && !isNaN(hr) ? Math.round(hr) : null, 'bpm', 'good') +
    st('Tri Index', tri, '', hold ? 'neutral' : _triCls(triIdxGrade(tri, r.triIdxSpanMin))) +
    `</div>` +
    `<div class="proj-subline" style="margin-top:auto;opacity:.8">Validated time-domain HRV — RMSSD · SDNN · pNN50 (Task Force 1996). The reference-grade autonomic summary for this reading.${hold ? ' Not graded: ' + hold.note + '.' : ''}${pdCutNote(r, 'Tri Index') && (r.longRec ? ' Tri Index' : ' HRV') + pdCutNote(r, 'Tri Index')}</div>` +
    `</div>`;
}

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

// ── KEY METRICS grid (HRVDex-style, fed by PulseDex metrics) ───────────────────
function renderKpiGridPx(r) {
  const g = document.getElementById('kpiGrid');
  if (!g || !r) return;
  const earlier = pxEarlier(r, pxHistory());
  const prev = earlier.prev;
  const vsBase = pxVsBaseline(r, earlier);
  let sdz = null,
    sdzSub = 'vs rolling baseline';
  const r7 = earlier.rows.slice(-7);
  if (r7.length >= 3) {
    const r7txt = pxSpanTxt(r7);
    /* ∅ Only the rows that measured an SDNN count, at least 3, and the tile names the covered count
       when a row dropped out (§∅: reduced COVERAGE annotates). `pxVsBaseline` does the same. */
    const sd7 = r7.map((x) => x.sdnn).filter(Number.isFinite);
    const sg = sd7.length >= 3 ? pxStd(sd7) : null;
    sdz = sg && r.dispSd != null ? +((r.dispSd - pxMean(sd7)) / sg).toFixed(2) : null;
    sdzSub = 'vs ' + r7txt + ' baseline' + (sd7.length < r7.length ? ' · n ' + sd7.length + ' of ' + r7.length : '');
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
  const K = [
    { l: 'SDNN', v: _kn(r.dispSd), s: 'ms · 5-min', c: _triCls(pdBand('sdnn', r.dispSd)), delta: D(r.dispSd, 'sdnn'), u: 'ms' },
    { l: 'rMSSD', v: _kn(r.dispRm), s: 'ms · parasymp.', c: _triCls(pdBand('rmssd', r.dispRm)), delta: D(r.dispRm, 'rmssd'), u: 'ms' },
    { l: 'Energy', v: r.energy, s: 'HRV score', c: _triCls(pdBand('energy', r.energy)), delta: D(r.energy, 'energy') },
    { l: 'Baevsky SI', v: r.si, s: pdNorm('si') + ' normal', c: _triCls(pdBand('si', r.si)) },
    { l: 'LF/HF', v: r.lfhf, s: pdNorm('lfhf') + ' optimal', c: r.lfhf == null ? 'neutral' : _triCls(pdBand('lfhf', r.lfhf)) },
    { l: 'rMSSD vs baseline', v: vsBase.rmssdVsBaseline != null ? vsBase.rmssdVsBaseline : '—', s: vsBase.sub, c: _triCls(pxVsBaselineBand(vsBase.rmssdVsBaseline)) },
    { l: 'Coherence', v: r.coherence, s: 'PulseDex-native', c: _triCls(pdBand('coherence', r.coherence)) },
    { l: 'SDNN Z', v: sdz != null ? sdz : '—', s: sdzSub, c: sdz == null ? 'neutral' : sdz > -0.5 ? 'good' : sdz > -1.5 ? 'warn' : 'bad' },
    { l: 'SD1/SD2', v: r.sd1sd2, s: pdNorm('sd1sd2') + ' typical', c: r.sd1sd2 == null ? 'neutral' : _triCls(pdBand('sd1sd2', r.sd1sd2)) },
    { l: 'HF n.u.', v: r.hfnu, s: 'parasympathetic %', c: _kc(r.hfnu, 35, 20) },
    { l: 'VO₂max Est', v: r.vo2adj, s: 'ml/kg/min', c: r.vo2adj == null ? 'neutral' : r.vo2adj >= 45 ? 'good' : r.vo2adj >= 40 ? 'warn' : 'bad' },
    /* SBP Est / DBP Est rows REMOVED 2026-06-21 (external-review WP-A) — cuffless BP from HRV. */
    { l: 'ABS', v: r.abs, s: '−1=SNS +1=PSNS', c: _triCls(pdAbsGrade(r.abs)) },
    { l: 'Vagal Eff', v: vei, s: 'rMSSD/HR', c: _kc(vei, 0.55, 0.4) },
    { l: 'EFC Ready', v: r.efc, s: 'readiness 0–100', c: _triCls(pdBand('efc', r.efc)) },
    { l: 'DFA α1', v: r.dfa1 == null ? '—' : r.dfa1, s: 'fractal scaling', c: r.dfa1 == null ? 'neutral' : r.dfa1 >= 0.9 && r.dfa1 <= 1.2 ? 'good' : r.dfa1 < 0.75 || r.dfa1 > 1.5 ? 'bad' : 'warn' },
    { l: 'SampEn', v: r.sampen == null ? '—' : r.sampen, s: 'complexity', c: r.sampen == null ? 'neutral' : r.sampen >= 1 ? 'good' : r.sampen >= 0.6 ? 'warn' : 'bad' },
    { l: 'Tri Index', v: r.triIdx, s: r.triIdxNorm === true ? 'geometric HRV' : 'geometric HRV · span < 20 min, ungraded', c: _triCls(triIdxGrade(r.triIdx, r.triIdxSpanMin)) },
    { l: 'Decel Cap', v: r.dc == null ? '—' : r.dc, s: 'ms · vagal', c: r.dc == null ? 'neutral' : r.dc >= 4.5 ? 'good' : r.dc >= 2.5 ? 'warn' : 'bad', u: 'ms' },
    { l: 'Resp Rate', v: r.respRate, s: 'br/min (RSA)', c: r.respRate == null ? 'neutral' : _triCls(pdRespGrade(r)) },
    { l: 'pNN50', v: _kn(_kpn), s: 'beat-pair %', c: _triCls(pdBand('pnn50', _kpn)), u: '%' },
    { l: 'Coverage', v: _kn(r.coverage), s: 'data captured', c: r.coverage == null ? 'neutral' : r.coverage >= 95 ? 'good' : r.coverage >= 85 ? 'warn' : 'bad', u: '%' },
    { l: 'Artifacts', v: _kn(r.artifactPct), s: 'corrected', c: r.artifactPct == null ? 'neutral' : r.artifactPct < 2 ? 'good' : r.artifactPct < 8 ? 'warn' : 'bad', u: '%' }
  ];
  if (r.longRec && r.sdann != null) K.push({ l: 'SDANN', v: r.sdann, s: 'long-recording', c: _triCls(pdBand('sdann', r.sdann)), u: 'ms' });

  // One pass over the built tiles, so a tile a later unit adds inherits the hold (the table's shape).
  const hold = pdGradeHold(r);
  if (hold)
    for (const k of K) {
      if (k.l === 'Coverage' || k.l === 'Artifacts') continue;
      if (k.c !== 'neutral') k.s += ' · ' + hold.note;
      k.c = 'neutral';
    }

  g.innerHTML = K.map((k) => {
    let dH = '';
    if (k.delta) {
      const v = k.delta.d;
      const good = k.delta.inv ? v < 0 : v > 0;
      const cls = hold || Math.abs(v) < 0.05 ? 'neutral' : good ? 'up' : 'down';
      const ar = Math.abs(v) < 0.05 ? '→' : v > 0 ? '↑' : '↓';
      dH = `<div class="kpi-delta ${cls}">${ar} ${Math.abs(v).toFixed(1)}${k.u || ''} vs prev</div>`;
    }
    const col = k.c === 'good' ? 'green' : k.c === 'warn' ? 'yellow' : k.c === 'bad' ? 'red' : 'blue';
    const val = k.v === undefined || k.v === null || k.v === '' || k.v === 'NaN' || (typeof k.v === 'number' && isNaN(k.v)) ? '—' : k.v;
    return `<div class="kpi ${k.c}"><div class="kpi-label">${evBadge(k.l)}${k.l}</div><div class="kpi-val" style="color:var(--${col})">${val}</div>${dH}<div class="kpi-sub">${k.s}${val === '—' ? '' : _kcut(k.l)}</div></div>`;
  }).join('');
  g.classList.add('show');
  document.getElementById('slKPI').style.display = 'flex';
}

// ── orchestrator (called from calculate) ──────────────────────────────────────
function renderOverviewPx(r) {
  document.getElementById('heroTop').style.display = 'grid';
  document.getElementById('sec-profile').style.display = 'block';
  document.getElementById('profilePanel').style.display = 'block';
  renderHeroPx(r);
  renderHrvBenchPx(r);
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
  PXKPI: { _kc, _kn, pdBand, pxMomentum, pxRowStamps },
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
