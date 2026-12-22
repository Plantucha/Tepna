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
   tiles: 2 green, 2 red, 3 amber, and `_kd` plus the explicit arms below return `neutral` for
   all seven. `_kc` rises, `_kd` falls; both take the null first. */
const _kc = (v, good, warn) => (v == null ? 'neutral' : v > good ? 'good' : v > warn ? 'warn' : 'bad');
const _kd = (v, good, warn) => (v == null ? 'neutral' : v < good ? 'good' : v < warn ? 'warn' : 'bad');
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
    iHrv = idx('HRV Score'),
    iSt = idx('Stress(HRV)'),
    iEn = idx('Energy(HRV)'),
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
        sdnn: parseFloat(r[iSd]),
        hrv: parseFloat(r[iHrv]),
        stress: parseFloat(r[iSt]),
        energy: parseFloat(r[iEn])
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
const pxMedian = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y),
    n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

/* PX-3 (Tern batch 197 M2) — THE MOMENTUM FITS lnRMSSD AGAINST THE STAMP. It fitted against the row
   index after a filter, so the index stood for neither the night nor the day, and several rows in one
   night counted as several days. The fit now reads each row's own `tMs` in days. A row with no stamp,
   or with no finite lnRMSSD, leaves the fit. Under 4 placed rows, or over a span of 0, there is no
   slope, so the answer is null. The chip prints the count and the span beside its arrow. */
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
  return { slopePerDay: nu / de, n: pts.length, spanDays: pxSpanDays(pts) };
};

// ── HERO: ANS Readiness ───────────────────────────────────────────────────────
function renderHeroPx(r) {
  const wrap = document.getElementById('heroWrap');
  if (!wrap || !r) return;
  const score = r.hrv;
  /* ∅ A refused whole record (`hrvReason`, `pulsedex-app.js`) leaves no HRV score, and the ladder
     below read a null as its bottom rung. "Strained · Prioritise rest" is a VERDICT, and absence
     earns none. */
  const _noScore = score == null || !isFinite(score);
  const hold = pdGradeHold(r);
  let color, tier;
  if (_noScore) {
    color = 'neutral';
    /* The tier NAMES the fault, and the faults are different (PU-1). `pdNotScored` owns both the tier
       and the sentence under it, so the two cannot name different causes (368 B1). */
    tier = pdNotScored(r.hrvReason).tier;
  } else if (hold) {
    color = 'neutral';
    tier = hold.tier;
  } else if (score >= 55) {
    color = 'good';
    tier = 'Primed · Peak readiness';
  } else if (score >= 45) {
    color = 'good';
    tier = 'Ready · Train as planned';
  } else if (score >= 33) {
    color = 'warn';
    tier = 'Moderate · Keep it easy';
  } else {
    color = 'bad';
    tier = 'Strained · Prioritise rest';
  }
  const cssColor = color === 'good' ? 'var(--status-ok)' : color === 'warn' ? 'var(--status-caution)' : color === 'neutral' ? 'var(--text3)' : 'var(--status-concern)';

  const hist = pxHistory();
  // recovery index = today's rMSSD vs the mean of the last 7 MEASUREMENTS, which need not span 7 days
  let ari = null;
  if (hist) {
    const last7 = hist.rows.slice(-7).map((x) => x.rmssd);
    if (last7.length >= 3 && r.dispRm != null) ari = +(r.dispRm / pxMean(last7)).toFixed(2);
  }

  let note;
  if (_noScore) note = pdNotScored(r.hrvReason).note;
  else if (hold) note = 'The numbers stand, but the bands do not apply to this reading: ' + hold.note + '.';
  else if (score >= 55) note = 'Strong parasympathetic recovery — a green light for higher-intensity training.';
  else if (score >= 45) note = 'Balanced autonomic state — proceed with your planned training load.';
  else if (score >= 33) note = 'HRV is around or below baseline — favour easy aerobic work and recovery today.';
  else note = 'Marked autonomic strain — prioritise rest, sleep and downregulation.';

  const subs = [
    { v: r.dispRm, fmt: (v) => v.toFixed(0), label: 'rMSSD', cls: (v) => (v > 35 ? 'ok' : v > 20 ? 'warn' : 'bad') },
    { v: r.dispSd, fmt: (v) => v.toFixed(0), label: 'SDNN', cls: (v) => (v > 50 ? 'ok' : v > 35 ? 'warn' : 'bad') },
    { v: r.stress, fmt: (v) => v.toFixed(0), label: 'Stress', cls: pdStressGrade },
    { v: ari, fmt: (v) => v.toFixed(2), label: 'Recovery', cls: (v) => (v > 1 ? 'ok' : v > 0.85 ? 'warn' : 'bad') }
  ];
  let subsHtml = '';
  subs.forEach((s) => {
    if (s.v == null || isNaN(s.v)) return;
    subsHtml += `<div class="readiness-subscore"><div class="rs-val ${hold ? 'neutral' : s.cls(s.v)}">${evBadge(s.label)}${s.fmt(s.v)}</div><div class="rs-label">${s.label}</div></div>`;
  });

  // trend chips from history
  let chips = '';
  if (hist && hist.rows.length >= 4) {
    const mo = pxMomentum(hist.rows.slice(-14));
    if (mo) {
      const mom = mo.slopePerDay;
      const c = mom > 0.002 ? 'ok' : mom > -0.01 ? 'warn' : 'bad';
      const a = mom > 0.002 ? '↗' : mom > -0.01 ? '→' : '↘';
      const t = mom > 0.002 ? 'HRV trending up' : mom > -0.01 ? 'HRV holding steady' : 'HRV trending down';
      chips += `<div class="readiness-zone-chip ${c}">${a} ${t} · ${mo.n} meas/${mo.spanDays}d</div>`;
    }
    // recovery debt: measurements in the last 14 rows under baseline, over the span those rows cover
    const last14 = hist.rows.slice(-14);
    const base = pxMean(hist.rows.map((x) => x.rmssd));
    const debt = last14.filter((x) => x.rmssd < base * 0.9).length;
    const dc = debt < 3 ? 'ok' : debt < 7 ? 'warn' : 'bad';
    chips += `<div class="readiness-zone-chip ${dc}">Recovery debt ${debt}/${pxSpanTxt(last14)}</div>`;
  }

  const dateStr = r.t0Ms != null ? new Date(r.t0Ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';

  wrap.classList.add('show');
  wrap.innerHTML =
    `<div class="readiness-hero" style="--readiness-color:${escapeHTML(cssColor)}">` +
    `<div class="readiness-hero-label">ANS Readiness</div>` +
    (dateStr ? `<div class="readiness-date-badge">${escapeHTML(dateStr)} · ${escapeHTML(r.modeLabel || '')}</div>` : '') +
    `<div class="readiness-score" style="color:${cssColor}">${score != null ? score.toFixed(0) : '—'}</div>` +
    `<div class="readiness-tier">${tier}</div>` +
    (subsHtml ? `<div class="readiness-scores-grid">${subsHtml}</div>` : '') +
    `<div class="readiness-note">${note}</div>` +
    /* PZ-1 (257 F3) — THE SCORE STATES THE SHARE OF BEATS THE CLEANER WROTE. A score over a night
       with a fifth of its beats corrected read exactly like a score over a clean night. The line
       is absent when no step measured the share (§∅), and the registry disc sits before its label. */
    (typeof r.artifactPct === 'number' && isFinite(r.artifactPct)
      ? `<div class="readiness-note" data-pz1="artifact-share">${evBadge('Artifacts')} Corrected beats: ${escapeHTML(String(r.artifactPct))} %` +
        (typeof r.nArtifact === 'number' ? ` (${escapeHTML(String(r.nArtifact))} of ${escapeHTML(String(r.N != null ? r.N : '—'))})` : '') +
        `</div>`
      : '') +
    /* JAY-PULSE-4 — a reduced coverage ANNOTATES the score (§∅), so the share that reached the analysis
       stands beside it whenever the Coverage row does not grade it ok. */
    (['warn', 'bad'].includes(pdKeptGrade(r)) ? `<div class="readiness-note" data-kept-share="1">${evBadge('Coverage')} Recording kept: ${pdKeptPct(r)} %</div>` : '') +
    (chips ? `<div class="readiness-zones">${chips}</div>` : '') +
    // DEEP-AUDIT §21 — the hero was the only unbadged number on the card (every subscore below it
    // carries its tier). It is the HRV composite: registry-graded `experimental`.
    `<span class="ev-corner">${evBadge('HRV Score')}</span>` +
    `</div>`;

  // sidebar badge mirror
  const srbScore = document.getElementById('srbScore'),
    srbNote = document.getElementById('srbNote'),
    srb = document.getElementById('sidebarReadinessBadge');
  if (srbScore) {
    srbScore.textContent = score != null ? score.toFixed(0) : '—';
    srbScore.style.setProperty('--srb-color', cssColor);
  }
  if (srbNote) srbNote.textContent = tier;
  if (srb) srb.style.display = 'flex';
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
  const sev = rm == null || hold ? '' : rm >= 35 ? 'proj-good' : rm >= 20 ? 'proj-warn' : 'proj-bad';
  const vc = rm == null || hold ? '' : rm >= 35 ? 'proj-val-good' : rm >= 20 ? 'proj-val-warn' : 'proj-val-bad';
  const f = (lbl, sub, val, unit, cls) =>
    `<div class="proj-factor"><span>${evBadge(lbl)}${lbl} <span style="opacity:.55">${sub}</span></span><span class="pf-val cv-${cls}">${val != null && !isNaN(val) ? val + ' ' + unit : '—'}</span></div>`;
  const sdC = sd == null || hold ? 'neutral' : sd > 50 ? 'good' : sd > 35 ? 'warn' : 'bad';
  const pnC = pn == null || hold ? 'neutral' : pn >= 15 ? 'good' : pn >= 3 ? 'warn' : 'bad';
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
    f('rMSSD', 'norm 20–50 ms', rm, 'ms', rm == null || hold ? 'neutral' : rm >= 35 ? 'good' : rm >= 20 ? 'warn' : 'bad') +
    f('SDNN', 'norm 50–100 ms', sd, 'ms', sdC) +
    f('pNN50', 'norm ≥ 3 %', pn, '%', pnC) +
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
  const hist = pxHistory();
  const prev = hist ? hist.prev : null;
  let ari = null,
    ariSub = '>1.05 = above base',
    sdz = null,
    sdzSub = 'vs rolling baseline';
  if (hist) {
    const r7 = hist.rows.slice(-7);
    if (r7.length >= 3) {
      const r7txt = pxSpanTxt(r7);
      /* ∅ A NIGHT THAT MEASURED NO rMSSD IS NOT A NIGHT OF 0 ms. `pulsedex-app.js` writes both
         columns through `_r1`, which answers `null` for a value the night refused (a clock seam) or
         never measured, and `pxMean` sums with `+`, where `null` is 0. ONE unmeasured night in the
         last seven therefore pulled the baseline down about 14 % and inflated the ratio against it;
         seven of them made the mean 0, and `dispRm / 0` is `Infinity`, which is not `null`, so the
         intra-recording fallback below was skipped and the card graded `good` on `ari > 1`.
         The baseline now counts only the nights that measured one, keeps the ≥ 3 floor it already
         had, and NAMES the covered count beside the value when it is short — §∅, a reduced
         COVERAGE annotates where a discontinuity refuses. */
      const rm7 = r7.map((x) => x.rmssd).filter(Number.isFinite);
      const rm7m = rm7.length >= 3 ? pxMean(rm7) : null;
      ari = r.dispRm == null || !(rm7m > 0) ? null : +(r.dispRm / rm7m).toFixed(2);
      ariSub = '>1.05 = above ' + r7txt + ' base' + (rm7.length < r7.length ? ' · n ' + rm7.length + ' of ' + r7.length : '');
      const sd7 = r7.map((x) => x.sdnn).filter(Number.isFinite);
      const sg = sd7.length >= 3 ? pxStd(sd7) : null;
      sdz = sg && r.dispSd != null ? +((r.dispSd - pxMean(sd7)) / sg).toFixed(2) : null;
      sdzSub = 'vs ' + r7txt + ' baseline' + (sd7.length < r7.length ? ' · n ' + sd7.length + ' of ' + r7.length : '');
    }
  }
  // Intra-recording fallbacks so both always generate (esp. overnight, no log loaded)
  if (ari == null && r.windows && r.windows.length >= 6) {
    const w = r.windows,
      t = Math.floor(w.length / 3);
    const early = pxMedian(w.slice(0, t).map((x) => x.rmssd)),
      late = pxMedian(w.slice(-t).map((x) => x.rmssd));
    if (early > 0) {
      ari = +(late / early).toFixed(2);
      ariSub = 'late/early rMSSD';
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
  /* ∅ `_kc`, `_kd` and `_kn` live at module scope — one grader pair and one formatter. */
  const _kpn = r.longRec ? r.dispPn : r.pnn50;
  // MSX-32 — on a long record these three tiles print window medians, and those read no run window.
  const _kcut = (l) => (r.longRec && (l === 'SDNN' || l === 'rMSSD' || l === 'pNN50') ? '' : pdCutNote(r, l));
  const K = [
    { l: 'HRV Score', v: r.hrv, s: 'vs prev', c: _kc(r.hrv, 45, 33), delta: D(r.hrv, 'hrv') },
    { l: 'SDNN', v: _kn(r.dispSd), s: 'ms · 5-min', c: _kc(r.dispSd, 50, 35), delta: D(r.dispSd, 'sdnn'), u: 'ms' },
    { l: 'rMSSD', v: _kn(r.dispRm), s: 'ms · parasymp.', c: _kc(r.dispRm, 35, 20), delta: D(r.dispRm, 'rmssd'), u: 'ms' },
    { l: 'Stress', v: r.stress, s: 'HRV score', c: _triCls(pdStressGrade(r.stress)), delta: D(r.stress, 'stress', 1) },
    { l: 'Energy', v: r.energy, s: 'HRV score', c: _kc(r.energy, 55, 35), delta: D(r.energy, 'energy') },
    { l: 'Baevsky SI', v: r.si, s: '<150 normal', c: _kd(r.si, 150, 250) },
    { l: 'LF/HF', v: r.lfhf, s: '0.5–2.0 optimal', c: r.lfhf == null ? 'neutral' : r.lfhf > 0.4 && r.lfhf < 2.5 ? 'good' : 'warn' },
    { l: 'Recov Index', v: ari != null ? ari : '—', s: ariSub, c: ari == null ? 'neutral' : ari > 1 ? 'good' : ari > 0.85 ? 'warn' : 'bad' },
    { l: 'Coherence', v: r.coherence, s: 'PulseDex-native', c: _kc(r.coherence, 60, 30) },
    { l: 'SDNN Z', v: sdz != null ? sdz : '—', s: sdzSub, c: sdz == null ? 'neutral' : sdz > -0.5 ? 'good' : sdz > -1.5 ? 'warn' : 'bad' },
    { l: 'SD1/SD2', v: r.sd1sd2, s: '0.25–0.5 typical', c: r.sd1sd2 == null ? 'neutral' : r.sd1sd2 > 0.2 && r.sd1sd2 < 0.5 ? 'good' : 'warn' },
    { l: 'HF n.u.', v: r.hfnu, s: 'parasympathetic %', c: _kc(r.hfnu, 35, 20) },
    { l: 'VO₂max Est', v: r.vo2adj, s: 'ml/kg/min', c: r.vo2adj == null ? 'neutral' : r.vo2adj >= 45 ? 'good' : r.vo2adj >= 40 ? 'warn' : 'bad' },
    /* SBP Est / DBP Est rows REMOVED 2026-06-21 (external-review WP-A) — cuffless BP from HRV. */
    { l: 'ABS', v: r.abs, s: '−1=SNS +1=PSNS', c: _kc(r.abs, 0, -0.3) },
    { l: 'Vagal Eff', v: vei, s: 'rMSSD/HR', c: _kc(vei, 0.55, 0.4) },
    { l: 'EFC Ready', v: r.efc, s: 'readiness 0–100', c: _kc(r.efc, 60, 40) },
    { l: 'DFA α1', v: r.dfa1 == null ? '—' : r.dfa1, s: 'fractal scaling', c: r.dfa1 == null ? 'neutral' : r.dfa1 >= 0.9 && r.dfa1 <= 1.2 ? 'good' : r.dfa1 < 0.75 || r.dfa1 > 1.5 ? 'bad' : 'warn' },
    { l: 'SampEn', v: r.sampen == null ? '—' : r.sampen, s: 'complexity', c: r.sampen == null ? 'neutral' : r.sampen >= 1 ? 'good' : r.sampen >= 0.6 ? 'warn' : 'bad' },
    { l: 'Tri Index', v: r.triIdx, s: r.triIdxNorm === true ? 'geometric HRV' : 'geometric HRV · span < 20 min, ungraded', c: _triCls(triIdxGrade(r.triIdx, r.triIdxSpanMin)) },
    { l: 'Decel Cap', v: r.dc == null ? '—' : r.dc, s: 'ms · vagal', c: r.dc == null ? 'neutral' : r.dc >= 4.5 ? 'good' : r.dc >= 2.5 ? 'warn' : 'bad', u: 'ms' },
    { l: 'Resp Rate', v: r.respRate, s: 'br/min (RSA)', c: r.respRate == null ? 'neutral' : _triCls(pdRespGrade(r)) },
    { l: 'pNN50', v: _kn(_kpn), s: 'beat-pair %', c: _kpn == null ? 'neutral' : _kpn >= 15 ? 'good' : _kpn >= 5 ? 'warn' : 'bad', u: '%' },
    { l: 'Coverage', v: _kn(r.coverage), s: 'data captured', c: r.coverage == null ? 'neutral' : r.coverage >= 95 ? 'good' : r.coverage >= 85 ? 'warn' : 'bad', u: '%' },
    { l: 'Artifacts', v: _kn(r.artifactPct), s: 'corrected', c: r.artifactPct == null ? 'neutral' : r.artifactPct < 2 ? 'good' : r.artifactPct < 8 ? 'warn' : 'bad', u: '%' }
  ];
  if (r.longRec && r.sdann != null) K.push({ l: 'SDANN', v: r.sdann, s: 'long-recording', c: r.sdann > 50 ? 'good' : r.sdann > 30 ? 'warn' : 'bad', u: 'ms' });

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
  PXKPI: { _kc, _kd, _kn, pxMomentum },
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
