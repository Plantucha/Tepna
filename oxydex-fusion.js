/* ════ OxyDex · ECGDex FUSION + ANS-AGE PROJECTION + FULL METRICS TABLE ════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Loaded after oxydex-render.js, before oxydex-app.js. Shares page scope.

   Adds, without touching the oximetry pipeline:
   • A "Projected ANS Age" card beside the readiness hero (#heroTop).
       – native: a clearly-labelled PROXY from 1 Hz pulse-rate variability +
         nocturnal HR floor (OxyDex has no true RR-based HRV).
       – when an ECGDex JSON export for the same night is dropped in: the REAL
         ECG-derived ANS age + rMSSD/SDNN composite.
   • An "ECG Cross-Confirmation" section that fuses OxyDex desaturations with
     ECGDex autonomic-surge Ganglior events (confirmed-apnea story), cross-checks
     pulse-rate vs ECG heart-rate, and shows real HRV next to the proxy.
   • An ECGDex-style 6-column Full Metrics Table (replaces the old research dump).

   CLOCK CONTRACT: ECGDex event `t` ("HH:MM:SS", no date) is reconstructed to an
   absolute floating-wall-clock ms against the export's floating startEpochMs date
   using Date.UTC + getUTC* only (viewer-timezone-independent), rolling past
   midnight monotonically. OxyDex desat times come from t0Ms + sampleIdx·1000 (1 Hz).
   ════════════════════════════════════════════════════════════════════════ */

window._ecgByDate = window._ecgByDate || {};

/* ── floating-ms helpers (getUTC* only, per the clock contract) ── */
function _oxyEcgDate(startEpochMs) {
  /* ∅ A STAMP THIS READER CANNOT PLACE IS NULL, AND THE INGEST FALLBACK DEPENDS ON IT. `== null`
     admitted every other unusable value. A NaN gave `new Date(NaN)` and the string `"NaN-aN-aN"`,
     which is TRUTHY, so the `if (!date)` written one line below the call site for exactly this case
     never fired and `window._ecgByDate` was keyed by it. A STRING went to `new Date(str)`, the
     locale parse Clock Contract §2.4 bans, and answered a viewer-timezone date. The input is
     `obj.recording.startEpochMs` out of a `JSON.parse` of a dropped file, gated only by
     `/ecgdex/i` on `schema.node`, so its type is the file's choice and not ours — and the two call
     sites' `|| ''` and `|| 'ECG'` fallbacks never fired either, for the same truthiness. The
     sibling `_oxyHHMMSStoMs` below range-checks its components and says why. */
  if (typeof startEpochMs !== 'number' || !isFinite(startEpochMs)) return null;
  var d = new Date(startEpochMs);
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
}
// "HH:MM:SS" → absolute floating ms anchored on startEpochMs's civil date,
// rolled forward past midnight (monotonic relative to prevMs).
// DEEP-AUDIT-VI F9 — the chained roll used a 1 s tolerance, so ONE ≥2 s backwards step (a jittered/
// duplicated row, or a lexically-sorted legacy export) rolled that event AND every later one a day
// forward; surges shifted +24 h overlap zero desats and confPct read a confident 0. A genuine wrap is
// ~23 h backwards, so the threshold is a FRACTION OF A DAY, never a jitter allowance — the 12 h clock.js
// settled on as `CK_ROLL_SLACK_MS` (DEEP-AUDIT-III §1.2). Kept local so this file has no DexClock
// dependency (it is inlined into OxyDex and both orchestrators).
var OXY_ROLL_SLACK_MS = 43200000; // 12 h
function _oxyHHMMSStoMs(startEpochMs, hhmmss, prevMs) {
  if (startEpochMs == null || !hhmmss) return null;
  // ∅ components by regex and range-checked (Clock Contract §2.7): `+'xx' || 0` made an unreadable stamp a real
  // midnight time, and Date.UTC silently rolls an out-of-range one onto a wrong instant. Unreadable ⇒ null.
  var p = String(hhmmss).match(/^\s*(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*$/);
  if (!p) return null;
  var hh = +p[1],
    mm = +p[2],
    ss = p[3] != null ? +p[3] : 0;
  if (hh > 23 || mm > 59 || ss > 59) return null;
  var d = new Date(startEpochMs);
  var base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm, ss);
  // allow the first event to sit slightly before the anchor; otherwise roll forward
  while (base < startEpochMs - 3600000) base += 86400000;
  if (prevMs != null) {
    while (base < prevMs - OXY_ROLL_SLACK_MS) base += 86400000; // F9: 12 h, not 1 s
  }
  return base;
}

/* ── match an ECGDex export to an OxyDex night by TEMPORAL OVERLAP ──
   Date-string matching is unreliable: an overnight OxyDex night and a separate
   next-evening night can both anchor near the same civil date, and a single
   loaded ECG must NOT be smeared across every night. Instead we compare the two
   recordings' actual [start,end] windows on the shared floating wall-clock
   (per the clock contract both are floating ms, so this is viewer-tz-independent).
   An ECG pairs to the night whose window it overlaps most; if none truly overlap
   we allow a small gap (devices started a little apart) but never across a whole
   day. ── */
function _oxyNightWindow(n) {
  if (!n || n.t0Ms == null) return null;
  // pairing anchor; 0 = untimed night; never published (ABSENCE-SURVEY 4ca8bf4e4e5a, ruled not-a-defect: a point at
  // t0 IS start-proximity pairing, and coverage — the reader that would misread a 0 — refuses on no ECG duration)
  var dur = n.stats && n.stats.durationMin != null ? n.stats.durationMin : 0;
  return { a: n.t0Ms, b: n.t0Ms + dur * 60000 };
}
/* The start of an ECG export, or null. The file is input from outside: a start given as a text made `+` join it
   to the length, so the window ended far in the future. Only a finite number is a start. */
function _oxyEcgStart(ecg) {
  var v = ecg && ecg.recording ? ecg.recording.startEpochMs : null;
  return typeof v === 'number' && isFinite(v) ? v : null;
}
function _oxyEcgWindow(ecg) {
  var rec = ecg && ecg.recording,
    a = _oxyEcgStart(ecg);
  if (a == null) return null;
  // ∅ as for the night: no recorded duration ⇒ no window (never a 0-minute one)
  var durMin = rec.durationMin != null ? rec.durationMin : rec.durationSec != null ? rec.durationSec / 60 : null;
  if (typeof durMin !== 'number' || !isFinite(durMin)) return null;
  return { a: a, b: a + durMin * 60000 };
}
function oxyEcgForNight(n) {
  if (!n || !window._ecgByDate) return null;
  var keys = Object.keys(window._ecgByDate);
  if (!keys.length) return null;

  var nw = _oxyNightWindow(n);
  if (nw) {
    // pick the ECG with the greatest temporal overlap (or smallest gap) to THIS night
    var best = null,
      bestScore = -Infinity,
      MAXGAP = 4 * 3600000; // tolerate ≤4 h device-start offset
    keys.forEach(function (k) {
      var ecg = window._ecgByDate[k],
        ew = _oxyEcgWindow(ecg);
      // PAIRING needs only the start: an ECG with no recorded duration is matched by its start (a point), as it always
      // was. COVERAGE (oxyComputeFusion) is where the unknown end must refuse, so _oxyEcgWindow itself returns null.
      var st = _oxyEcgStart(ecg);
      if (!ew && st != null) ew = { a: st, b: st };
      if (!ew) {
        // ECG lacks a usable window → fall back to civil-date equality only
        if (k === n.date) {
          if (0 > bestScore) {
            bestScore = 0;
            best = ecg;
          }
        }
        return;
      }
      var overlap = Math.min(nw.b, ew.b) - Math.max(nw.a, ew.a); // >0 ⇒ windows intersect
      var score;
      if (overlap > 0) {
        score = overlap;
      } else {
        var gap = Math.max(nw.a, ew.a) - Math.min(nw.b, ew.b); // shortest distance between windows
        if (gap > MAXGAP) return; // different night entirely → skip
        score = -gap; // closer (smaller gap) ranks higher
      }
      if (score > bestScore) {
        bestScore = score;
        best = ecg;
      }
    });
    if (best) return best;
  }

  // no usable night window → exact civil-date match, else the lone ECG
  if (n.date && window._ecgByDate[n.date]) return window._ecgByDate[n.date];
  if (keys.length === 1 && !nw) return window._ecgByDate[keys[0]];
  return null;
}

/* ── ECG sleep-stage lookup at a given minute-from-recording-start (5-min bins) ── */
function _oxyStageAt(ecg, minFromStart) {
  var st = ecg && ecg.timeseries && ecg.timeseries.sleepStages;
  if (!st || !st.length || minFromStart == null || minFromStart < -2.5) return null;
  /* The 5-min epoch that HOLDS the minute. The grid opens at the settle floor or at a fusion window,
     so an epoch start is not a multiple of 5. */
  var exact = null,
    nearest = null,
    na = Infinity;
  for (var i = 0; i < st.length; i++) {
    if (minFromStart >= st[i].tMin && minFromStart < st[i].tMin + 5) {
      exact = st[i].stage;
      break;
    }
    var a = Math.abs(st[i].tMin - minFromStart);
    if (a < na) {
      na = a;
      nearest = st[i].stage;
    }
  }
  return exact != null ? exact : na <= 5 ? nearest : null;
}

/* THE NIGHT AS THE PAGE MAY SHOW IT (#29280). A limit of the person takes the meaning from some numbers of a
   night. This view is a copy: the stored night keeps its values, so a changed profile brings them back. The
   ECG screen of the same night goes first, and the answer in the profile counts where no ECG exists. */
function oxyLimitsFor(n) {
  if (!window.DexProfile || typeof window.DexProfile.limits !== 'function') return null;
  var ecg = oxyEcgForNight(n),
    scr = ecg && ecg.morphology && ecg.morphology.afScreen;
  try {
    return window.DexProfile.limits(null, { afScreen: scr && scr.verdict });
  } catch {
    return null;
  }
}
function oxyShownNight(n) {
  var L = n ? oxyLimitsFor(n) : null;
  if (!L) return n;
  var v = Object.assign({}, n, { shownLimits: L }),
    B = window.OxyDex && window.OxyDex._bare;
  if (!B || !B.oxyWithout) return v;
  var words = function (k) {
    return L[k].action === 'refuse' ? L[k].text : 'A limit of the profile left this out when the file was made.';
  };
  // The stored record holds a neutral reason, and the words are made here from the profile of today.
  v.vo2est = B.oxyLimitVo2(n.vo2est, L);
  if (v.vo2est && v.vo2est.absentReason) v.vo2est = Object.assign({}, v.vo2est, { refusedText: words('vo2') });
  v.karv = B.oxyLimitKarv(n.karv, L);
  if (v.karv && v.karv.zonesReason) v.karv = Object.assign({}, v.karv, { zonesRefusedText: words('zones') });
  if (v.karv && v.karv.readinessReason) v.karv = Object.assign({}, v.karv, { trainingNote: words('hrvScore'), readinessRefusedText: words('hrvScore') });
  else if (v.karv && L.hrvScore.action === 'note') v.karv = Object.assign({}, v.karv, { readinessNote: L.hrvScore.text });
  if (L.hrv.action === 'refuse') {
    // Each of these reads the change from one pulse sample to the next, or it counts the pulse spikes, and AF
    // makes both random.
    v = B.oxyWithout(v, 'hrv');
    if (v.hrAdv) v.hrAdv.refusedText = L.hrv.text;
    if (v.comp) v.comp.sfiReason = 'profile-limit';
    if (n.stageProxy) v.stageProxyReason = 'profile-limit';
    if (v.cross) v.cross.divergePctReason = 'profile-limit';
    v.absentReasons = Object.assign({}, n.absentReasons, { nsi: 'profile-limit' });
    v.summary = B.oxySummaryWithout(v, ['nsi', 'ssi', 'aai', 'hrnDip']);
    // `OK` says that each test ran and found nothing. The tests of the beats did not run here.
    v.flags = (n.flags || []).filter(function (f) {
      return f && !/^(HRV_LOW|HR_SPIKES|HIGH_AROUSAL_IDX|NOCTURNAL_STRESS|BLUNTED_AROUSAL|OK$)|~\d+min$/.test(f.code);
    });
    if (!v.flags.length) v.flags = [{ code: 'NOT_FULLY_ASSESSED', sev: 'info' }];
  }
  if (!L.oximetry.classOk) {
    var st = n.stats || {},
      cites = [],
      said = [];
    if (st.minSpo2 != null) {
      said.push('lowest SpO₂ ' + st.minSpo2 + '%');
      cites.push('Min SpO₂');
    }
    if (n.odi4 && n.odi4.rate != null) {
      said.push('ODI-4 ' + n.odi4.rate + '/hr');
      cites.push('ODI-4/hr');
    }
    // The order of the findings and the opening word both come from adult limits, so neither one is shown.
    if (n.summary)
      v.summary = Object.assign({}, n.summary, {
        ranked: [],
        top5: [],
        overallScore: null,
        impression: L.oximetry.text + (said.length ? ' Measured: ' + said.join(', ') + '.' : ''),
        impressionCites: cites
      });
    if (n.ahiEst) v.ahiEst = Object.assign({}, n.ahiEst, { ahiLapatA2a: null, ahiODI4: null, ahiKulkas: null, ahiLapatA2aReason: 'profile-limit', ahiLapatA2aText: L.lapat.text });
    if (n.stab) v.stab = Object.assign({}, n.stab, { grade: 'no class', gradeClass: 'neutral' });
    if (n.sbii) v.sbii = Object.assign({}, n.sbii, { sbiiQ: null });
    if (n.pred3p) v.pred3p = Object.assign({}, n.pred3p, { pred3pQ: null });
    // An `info` flag states a fact of the recording. The others say that a number passed an adult limit.
    v.flags = (v.flags || []).filter(function (f) {
      return f && f.sev === 'info' && !/^HRV_FLOOR_HIGH/.test(f.code);
    });
  }
  return v;
}
/* THE NIGHT AS THE BLOCK FOR MANY NIGHTS READS IT. The Integrator takes that block from the file and does not
   read `profileLimit`, so a refused number must not go in: `n` then counts the nights that stay. A night from a
   file has no live limit, and its own list says what was refused. */
function oxySeriesNight(n) {
  var v = oxyShownNight(n),
    was = (n && n.profileLimit && n.profileLimit.refused) || [];
  if (was.indexOf('composite.nsi') < 0 || !v.comp || v.comp.nsi == null) return v;
  return Object.assign({}, v, { comp: Object.assign({}, v.comp, { nsi: null }), absentReasons: Object.assign({}, v.absentReasons, { nsi: 'profile-limit' }) });
}
/* The notes of the profile on the numbers of one card, each sentence one time. The sentence for an age below
   18 stands one time at the top of the page, so it is not repeated here. */
function oxyLimitNote(n, keys) {
  var L = n && n.shownLimits,
    out = [];
  if (!L) return '';
  keys.forEach(function (k) {
    if (!L[k]) return;
    L[k].reasons.forEach(function (r) {
      if (r.why === 'below-18' || (L[k].action === 'refuse' && r.action !== 'refuse')) return;
      if (out.indexOf(r.text) < 0) out.push(r.text);
    });
  });
  return out.join(' ');
}

/* ── status helper ── */
function _oxySev(good, warn, val, lowerBetter) {
  if (val == null || !isFinite(val) || !_oxyAdult(true)) return '';
  if (lowerBetter) return val <= good ? 'ok' : val <= warn ? 'warn' : 'bad';
  return val >= good ? 'ok' : val >= warn ? 'warn' : 'bad';
}

/* ════════════════════════════════════════════════════════════════════════
   APNEA BENCH CARD — sits beside the readiness hero (replaces the former
   "Projected ANS Age" card, removed 2026-06-21 per external-review WP-A).
   Surfaces the node's apnea bench — the hypoxic-burden headline + ODI-4 / ODI-3
   (AASM) — instead of a heuristic age number.
   ROW W10896-C1: this card called itself VALIDATED and took credit it does not
   hold for the headline. The headline is the node's fixed-94% integral, which
   the registry tiers EXPERIMENTAL and whose cite says in so many words that it
   is not Azarbarzin's event-baseline method (hypoxicBurden, FINDING 8). The chip
   now reads the headline metric's own registry tier, and no surface here claims
   the paper. The ODI rows are the validated pair, and they say so themselves.
   ════════════════════════════════════════════════════════════════════════ */
function oxyHeroBenchCard(n, ecg) {
  if (!n) return '';
  var hb = n.hb || null,
    od4 = n.odi4 || null,
    od3 = n.odi3 || null;
  if ((!hb || hb.rate == null) && (!od4 || od4.rate == null) && (!od3 || od3.rate == null)) return '';
  var headVal, headUnit, headLbl, sev;
  if (hb && hb.rate != null) {
    headVal = hb.rate;
    headUnit = '%·min/h';
    headLbl = 'hypoxic burden';
    /* §∅ — `null < 5` is TRUE, so an unmeasured burden graded 'proj-good'. */
    sev = ''; // OXY-L6: no published band exists for the fixed-94 % area, so the headline carries no colour
  } else if (od4 && od4.rate != null) {
    headVal = od4.rate;
    headUnit = '/hr';
    headLbl = 'ODI-4';
    sev = 'proj-' + (_oxyAdult(_oxyOdiShownBand(od4)) || 'none');
  } else {
    headVal = od3.rate;
    headUnit = '/hr';
    headLbl = 'ODI-3';
    sev = 'proj-' + (_oxyAdult(_oxyOdiShownBand(od3)) || 'none');
  }
  var vc = sev === 'proj-good' ? 'var(--green)' : sev === 'proj-warn' ? 'var(--amber)' : sev === 'proj-bad' ? 'var(--red)' : 'var(--text)';
  var _ev = function (l) {
    return typeof evBadge === 'function' ? evBadge(l) : '';
  };
  /* The tier of ONE registered metric, read from the registry rather than written here. With no
     registry in the realm it returns null, and the chip below then claims nothing at all — an
     unknown tier is not a tier (CLAUDE.md §∅). */
  var _tier = function (id) {
    var R = typeof OXY_REGISTRY !== 'undefined' ? OXY_REGISTRY : null;
    return R && R[id] && R[id].evidence ? R[id].evidence : null;
  };
  var headId = hb && hb.rate != null ? 'hypoxicBurden' : od4 && od4.rate != null ? 'odi4' : 'odi3';
  var headTier = _tier(headId);
  var tierChip = headTier ? '<span class="opc-badge' + (headTier === 'validated' ? ' real' : '') + '">' + (headTier === 'heuristic' ? 'rule of thumb' : headTier) + '</span>' : '';
  var row = function (lbl, sub, v, unit) {
    return (
      '<div class="opc-row"><span>' + _ev(lbl) + lbl + ' <span style="opacity:.55">' + sub + '</span></span><span class="v">' + (v != null ? '→ ' + escHTML(v) + ' ' + unit : '—') + '</span></div>'
    );
  };
  var rows = '';
  if (hb && hb.rate != null) rows += row('Hypoxic burden', 'internal fixed-94% AUC · not Azarbarzin 2019', hb.rate, '%·min/h');
  var left = function (odi) {
    return oxyFallsLeftOut(odi)
      .map(function (t) {
        return ' · ' + t;
      })
      .join('');
  };
  if (od4 && od4.rate != null) rows += row('ODI-4', 'AASM 4% desat index' + left(od4), od4.rate, '/hr');
  if (od3 && od3.rate != null) rows += row('ODI-3', 'AASM 3% desat index' + left(od3), od3.rate, '/hr');
  // ── Measured oximetry KPIs — fill out the card with the raw severity
  // descriptors that sit alongside the indices on any apnea bench. All are
  // direct sensor statistics (measured tier), so they share the card's badge.
  var st = n.stats || {};
  var kpi = function (lbl, val, cls) {
    return '<div class="opc-kpi opc-' + _oxyAdult(cls) + '"><div class="opc-kpi-v">' + escHTML(val) + '</div><div class="opc-kpi-l">' + _ev(lbl) + lbl + '</div></div>';
  };
  var kpis = '';
  if (st.minSpo2 != null) kpis += kpi('Min SpO₂', st.minSpo2 + '%', oxySpo2Grade('min', st.minSpo2));
  if (st.meanSpo2 != null) kpis += kpi('Mean SpO₂', st.meanSpo2 + '%', oxySpo2Grade('mean', st.meanSpo2));
  if (st.t90pct != null) kpis += kpi('T90 time', st.t90pct + '%', '');
  return (
    '<div class="oxy-projcard ' +
    sev +
    '">' +
    '<div class="opc-head"><span class="opc-icon">🫁</span><span class="opc-title">Apnea Bench · Last Night</span>' +
    tierChip +
    '</div>' +
    '<div class="opc-main"><div class="opc-val" style="color:' +
    vc +
    '">' +
    escHTML(headVal) +
    '</div><div class="opc-unit">' +
    headUnit +
    ' · ' +
    _ev(headLbl) +
    headLbl +
    '</div></div>' +
    '<div class="opc-wf">' +
    rows +
    '</div>' +
    (kpis ? '<div class="opc-kpis">' + kpis + '</div>' : '') +
    '<div class="opc-cite">Apnea-severity bench — the AASM oxygen-desaturation indices (validated), the hypoxic burden as a fixed-94% integral of this node’s own (a rule of thumb, and not the Azarbarzin 2019 event-baseline method), and the measured SpO₂ severity descriptors. Each number carries its own tier; the chip above carries the headline’s.</div>' +
    '</div>'
  );
}

/* ════════════════════════════════════════════════════════════════════════
   PROXY ANS AGE + PROJECTED ANS-AGE CARD REMOVED 2026-06-21 (external-review WP-A)
   — a population age regression dressed as a personal metric. The readiness hero now
   shows oxyHeroBenchCard (validated apnea bench); node exports keep ansAge:null for
   back-compat. oxyAnsAgeProxy()/oxyProjAgeCard() deleted; no surface consumes them.
   ════════════════════════════════════════════════════════════════════════ */

/* ════════════════════════════════════════════════════════════════════════
   ECG CROSS-CONFIRMATION (fusion) — COMPUTE (data only; shared by render + export)
   ════════════════════════════════════════════════════════════════════════ */
/* The desat ↔ surge matching: each desat takes the nearest UNUSED surge inside the directionality gate
   (surge may lead by ≤ lead s and trail by ≤ trail s), greedy in desat order. Returns the latency in s of
   each matched pair. ONE function, so the chance level scores the statistic the card publishes
   (integrator-dsp.js `_matchDesatsToSurges` is the same rule). */
function _oxyMatchSurges(desatMs, surges, lead, trail) {
  var lats = [],
    used = {};
  if (!surges.length || !desatMs.length) return lats;
  desatMs.forEach(function (dm) {
    var best = null,
      bestAbs = Infinity,
      bestI = -1;
    for (var i = 0; i < surges.length; i++) {
      if (used[i]) continue;
      var d = surges[i] - dm;
      if (d / 1000 < -lead || d / 1000 > trail) continue; // directionality gate
      if (Math.abs(d) < bestAbs) {
        bestAbs = Math.abs(d);
        best = d;
        bestI = i;
      }
    }
    if (best != null) {
      used[bestI] = 1;
      lats.push(best / 1000);
    }
  });
  return lats;
}
/* The fixed shift set: the first 40 primes from 307 s, each in both directions — 80 shifts, so p can
   reach below 0.05 ((1 + 0) / 81). Prime seconds re-phase no round-periodic structure, as in
   event-coupling.js `_PRIME_SEC` (not carried by this bundle, so the set is local). */
var _OXY_SHIFT_SEC = (function () {
  var out = [];
  for (var v = 307; out.length < 40; v++) {
    var prime = true;
    for (var q = 2; q * q <= v; q++)
      if (v % q === 0) {
        prime = false;
        break;
      }
    if (prime) out.push(v);
  }
  return out;
})();
var _OXY_SHIFT_MIN_MS = 90000; // a shift that lands within 90 s of no shift leaves the train in place
/* The chance level of `observed` confirmations: shift the surges circularly INSIDE the shared window
   `win`, match each shifted train with the same rule, and read the mean count and the share at or above
   `observed`. p = (1 + k) / (1 + B) — a finite shift set cannot license p = 0. */
function _oxyShiftChance(desatMs, surges, win, lead, trail, observed) {
  if (!win || !(win.b > win.a)) return { expected: null, p: null, shifts: 0, reason: 'no-shared-window' };
  var L = win.b - win.a,
    inWin = surges.filter(function (t) {
      return t >= win.a && t < win.b;
    }),
    counts = [];
  _OXY_SHIFT_SEC.forEach(function (sec) {
    [sec, -sec].forEach(function (sh) {
      var d = (((sh * 1000) % L) + L) % L;
      if (Math.min(d, L - d) < _OXY_SHIFT_MIN_MS) return;
      var moved = inWin
        .map(function (t) {
          return win.a + ((t - win.a + d) % L);
        })
        .sort(function (x, y) {
          return x - y;
        });
      counts.push(_oxyMatchSurges(desatMs, moved, lead, trail).length);
    });
  });
  if (!counts.length) return { expected: null, p: null, shifts: 0, reason: 'no-usable-shift' };
  var sum = 0,
    ge = 0;
  counts.forEach(function (c) {
    sum += c;
    if (c >= observed) ge++;
  });
  return { expected: sum / counts.length, p: (1 + ge) / (1 + counts.length), shifts: counts.length, reason: null };
}
/* Why the latency tile names no apnea type, in words. Its pairs exist, so only the chance level can refuse. */
function _oxyNoTypeText(reason) {
  return reason === 'at-or-below-chance' ? 'the pairs are at or below chance' : 'the pairs have no chance level (' + reason + ')';
}
/* The chance clause a surface prints: the expected count and p, or the reason there is none. */
function _oxyChanceText(expected, p, reason, sep) {
  if (expected == null || p == null) return 'no chance level: ' + (reason || 'unknown');
  return 'expected ' + (sep ? '' : '≈') + expected + (sep ? '; p ' : ', p=') + p;
}
/* §∅ (Lark #26380 N2, Tern #26385) — ONE NUMBER TEST for each value of the dropped ECG file that the page
   prints or computes with. The file is input from outside: a text in `hrv.time.rmssd` went into the page as
   HTML, and a text in `plvBaseline` made `toFixed` throw. A value that is not a finite number is absent. */
function _oxyNum(v) {
  return typeof v === 'number' && isFinite(v) ? v : null;
}
/* Kestrel #33292, Tern #33291 — the ECG resting floor and, when there is none, why, for the card and the
   export. Only the night floor of the file counts. `restingHR` is never a floor: without a night floor,
   even a rate of this record (`restingHRBasis: 'record'`) is the mean of a short recording. The source
   that the file names picks the reason. The reasons are fixed texts, so no word of the file is printed. */
function _oxyEcgFloor(pz) {
  var p = pz || {},
    night = _oxyNum(p.restingHRNocturnalFloor),
    rest = _oxyNum(p.restingHR),
    why = {
      record: 'the ECG file gives the mean rate of its recording, not a floor',
      profile: 'the resting rate of the ECG file is a typed value',
      detected: 'the resting rate of the ECG file comes from an earlier recording',
      'floor-held': 'the ECG file gives its HR floor plus 8, not a resting rate',
      'session-mean': 'the ECG file gives the mean of its session, not a resting rate'
    };
  if (night > 0) return { floor: night, reason: null };
  if (!(rest > 0)) return { floor: null, reason: 'the ECG file gives no resting rate' };
  if (p.restingHRBasis == null) return { floor: null, reason: 'the ECG file does not name the source of its resting rate' };
  return {
    floor: null,
    reason: Object.prototype.hasOwnProperty.call(why, p.restingHRBasis) ? why[p.restingHRBasis] : 'OxyDex does not know the source that the ECG file names for its resting rate'
  };
}
/* §∅ (Lark #26380 F1 + F2, Tern #26385) — why the confirmed count is null, as ONE text for the tile, the
   story, the CSV cell and the reader of the export. No text holds a comma (the CSV cell is one cell). */
function _oxyConfirmReasonText(F) {
  if (!F || !F.confirmReason) return '';
  if (F.confirmReason === 'no-desat-time') return 'none of the ' + F.desScored + ' scored desaturations has a time';
  if (F.confirmReason === 'no-surge-list') return 'the paired ECG file has no event list';
  if (F.confirmReason === 'no-surge-time') return 'none of the ' + F.surgesSeen + ' surges of the paired ECG has a readable time';
  return String(F.confirmReason);
}
/* True when the night was read and holds no oxygen value. The card and the CSV cell both ask here. */
function _oxyNoOxygen(n) {
  return !!(n && n.stats && (n.stats.spo2MeasuredSec === 0 || n.stats.nSpo2 === 0));
}

function oxyComputeFusion(n, ecg) {
  if (!n || !ecg) return null;
  var s = n.stats || {},
    hrv = n.hrv || {};
  var rec = ecg.recording || {},
    t = (ecg.hrv && ecg.hrv.time) || {},
    ap = ecg.apnea || null;

  // ── apnea fusion + matched-pair latency (metric 1) ──
  // SHARED GATE with the Integrator (integrator-dsp.js fuseApneaEvents): an
  // obstructive arousal should coincide-or-trail the SpO₂ nadir, so the match
  // window is ASYMMETRIC in seconds — surge may lead by ≤LEAD, trail by ≤TRAIL.
  // Keep these two numbers identical in both files (R4 consistency).
  var LEAD = 15,
    TRAIL = 60;
  /* §∅ F1 — AN ABSENT SURGE LIST IS NOT AN EMPTY ONE. The block ran only for an array and said nothing
     otherwise, so a file with no `ganglior_events` read as 0 confirmed apnea in green, the same as a file
     whose list is empty. A surge with no readable time was dropped with no count, so a list of surges that
     all lack a time read the same way. `surgesSeen` counts the surges the file names, `surges` holds the
     placed ones, and the difference is published. An empty list stays a true 0. */
  var surges = [],
    surgeListed = Array.isArray(ecg.ganglior_events),
    surgesSeen = surgeListed ? 0 : null;
  if (surgeListed) {
    var prev = null;
    ecg.ganglior_events.forEach(function (ev) {
      if (!ev || ev.impulse !== 'autonomic_surge') return;
      surgesSeen++;
      // Clock §6 — a modern emitter writes absolute floating `tMs`; use it verbatim before any
      // reconstruction from the date-less `t` (F9: this site ignored it, cpapdex-coimport did not).
      var ms = typeof ev.tMs === 'number' && isFinite(ev.tMs) ? ev.tMs : _oxyHHMMSStoMs(_oxyEcgStart(ecg), ev.t, prev);
      if (ms != null) {
        surges.push(ms);
        prev = ms;
      }
    });
    surges.sort(function (a, b) {
      return a - b;
    });
  }
  var desatMs = [],
    desatDepth = [],
    desIdxTimed = 0; // OXF-1 · desats placed on the assumed 1 Hz row index, not on a stamp of their own
  /* §∅ F2 — SCORED IS NOT PLACED. `desN` counts the desaturations that have a TIME. A night with no `t0Ms`
     skipped this block, and an event with no stamp and no index was dropped, so 4 scored desaturations read
     as "no scored desaturations this night" and the export said 0. `desScored` is the count the night
     scored. An event's own stamp needs no `t0Ms`; only the index fallback does. */
  var desScored = n.desat && Array.isArray(n.desat.events) ? n.desat.events.length : null;
  if (n.desat && Array.isArray(n.desat.events)) {
    // §8 (DEEP-AUDIT-2026-07-11): use the event's OWN parsed row stamp. `t0Ms + idx*1000` hard-codes
    // 1 Hz and ignores the rows parseCSV dropped, so on a real lossy night a desat landed up to 849 s
    // from its true time — while the coincidence gate below is LEAD 15 s / TRAIL 60 s, making the
    // desat↔surge "confirmed %" pure noise. The index fallback survives only for a legacy stamp-less event.
    n.desat.events.forEach(function (e) {
      var idx = e.nadirIdx != null ? e.nadirIdx : e.startIdx;
      var tMs = e.tMs != null ? e.tMs : idx != null && n.t0Ms != null ? n.t0Ms + idx * 1000 : null;
      if (tMs != null && e.tMs == null) desIdxTimed++; // counted, so a confirmed % over them is never unflagged
      if (tMs != null) {
        desatMs.push(tMs);
        // ∅ an event with no recorded depth carries null — not a 0 % dip that drags its stage's mean toward "shallow"
        desatDepth.push(e.depth != null ? e.depth : e.baseline != null && e.nadir != null ? e.baseline - e.nadir : null);
      }
    });
  }
  // One matching (`_oxyMatchSurges`) scores the real surges here and every shifted copy in the chance level below.
  var latencies = _oxyMatchSurges(desatMs, surges, LEAD, TRAIL);
  var desN = desatMs.length;
  /* The confirmed count exists only if both lists could give one. With scored desaturations and none
     placed, with no surge list, or with surges and none placed, it is null with a named reason — never a 0
     that reads as "examined, none found". Each reader below takes null as "not asserted". */
  var confirmReason = desScored > 0 && desN === 0 ? 'no-desat-time' : !surgeListed ? 'no-surge-list' : surgesSeen > 0 && surges.length === 0 ? 'no-surge-time' : null;
  var confirmed = confirmReason ? null : latencies.length;
  // DEEP-AUDIT-II §11.1/§11.2 — coverage-aware. The paired ECG records only its OWN
  // window; desats outside it CANNOT be confirmed, so they must not be counted as misses.
  // confPct = confirmed / the desats the ECG could actually see. When the ECG does not
  // overlap any of the night's desats (coveredDesats 0 — e.g. a ≤4 h device-offset pairing
  // that never intersects), confPct is null → "no coverage", never a green 0 (the
  // fabricated-absence render). A surge only exists inside the ECG window so confirmed ⊆
  // coveredDesats by construction; Math.max guards a boundary-rounding edge.
  var _cov = _oxyEcgWindow(ecg);
  // ∅ with no usable ECG window the covered set is UNKNOWN — not every desat of the night (which divided the
  // confirmations by the whole night, the very understatement §11.1 removed). Unknown ⇒ null, no percentages.
  var coveredDesats = _cov
    ? Math.max(
        latencies.length,
        desatMs.reduce(function (c, m) {
          return c + (m >= _cov.a && m <= _cov.b ? 1 : 0);
        }, 0)
      )
    : null;
  var coveragePct = desN > 0 && coveredDesats != null ? Math.round((coveredDesats / desN) * 100) : null;
  var confPct = confirmed != null && coveredDesats != null && coveredDesats > 0 ? Math.round((confirmed / coveredDesats) * 100) : null;
  /* ── chance level (Tern #25970 §5, Lark #26004) ── The old model here (rate × window, capped at 1) was
     the Integrator's until 2026-09-02; at 50 surges/h it expected 40 matches of 40, so a true confirmation
     read "at/below chance". The chance level is now the Integrator's method: circular shifts of the real
     surge train inside the SHARED window, each scored by the same matching. With no shared window, or no
     usable shift, the chance level is unknown — null with a reason — and the count is not asserted. */
  var _nw = n.t0Ms != null && s.durationMin != null && isFinite(s.durationMin) ? { a: n.t0Ms, b: n.t0Ms + s.durationMin * 60000 } : null;
  var _shared = _cov && _nw ? { a: Math.max(_cov.a, _nw.a), b: Math.min(_cov.b, _nw.b) } : _cov;
  var _chance = confirmed > 0 ? _oxyShiftChance(desatMs, surges, _shared, LEAD, TRAIL, confirmed) : { expected: null, p: null, shifts: 0, reason: null };
  var expectedConfirmed = _chance.expected,
    pSpurious = _chance.p;
  var belowChance = !confirmed || pSpurious == null || pSpurious >= 0.05 || confirmed <= expectedConfirmed;
  // Why there is no type: null exactly when `apneaType` has one. The latency stays, with its count of pairs.
  var apneaTypeReason = confirmReason || (!latencies.length ? 'no-pair' : !belowChance ? null : pSpurious == null ? _chance.reason || 'no-chance-level' : 'at-or-below-chance');
  var medLat = null,
    apneaType = null,
    latType = null;
  if (latencies.length) {
    var ls = latencies.slice().sort(function (a, b) {
      return a - b;
    });
    medLat = ls[Math.floor(ls.length / 2)];
    // FU-3 (Tern #26462): a type is a claim about the pairs, so a count that is not asserted carries none
    if (apneaTypeReason) latType = 'blue';
    else if (medLat >= 5) {
      apneaType = 'obstructive-type';
      latType = 'bad';
    } else if (medLat <= -5) {
      apneaType = 'central-type';
      latType = 'warn';
    } else {
      apneaType = 'mixed / co-incident';
      latType = 'warn';
    }
  }

  // ── metric 2: hypoxic dose per confirmed CVHR event (%·min / event) ──
  var hbTotal = n.hb && n.hb.total != null ? n.hb.total : null;
  var cvhrEv = _cvhrNum(ap, 'cvhrEvents');
  // MSX-30 (Tern #17067) — an export with no `cvhrEvents` has no denominator: null, never a measured 0.
  // The dose guard below reads `doseDenom > 0`, which is false for null as it is for 0.
  // A null `confirmed` (no count, F1 + F2) takes the CVHR count as a 0 does, and `doseBasis` names that basis on the tile.
  var doseDenom = confirmed > 0 ? confirmed : cvhrEv;
  var doseBasis = confirmed > 0 ? 'confirmed desat' : cvhrEv ? 'ECG CVHR' : null;
  // DEEP-AUDIT-II §11.3 — the burden numerator is WHOLE-NIGHT while the event denominator
  // is ECG-window-only; dividing them inflates dose/event by 1/coverage (~3.7× on a
  // quarter-covered night). Scope the numerator to the covered fraction so both sides share
  // one time base. Hypoxic burden concentrates AT desats, so the desat-coverage fraction is
  // the apt proration; hbCov == hbTotal when the ECG spans the whole night.
  // ∅ the share of the burden under ECG coverage is known only when desats exist AND the window is known. With no
  // desats (or no window) the old `: 1` scoped the WHOLE-night burden to a window-only event count — the inflation
  // the note above exists to prevent. Unknown share ⇒ no scoped burden and no dose/event.
  var _covFrac = desN > 0 && coveredDesats != null ? coveredDesats / desN : null;
  var hbCov = hbTotal != null && _covFrac != null ? +(hbTotal * _covFrac).toFixed(1) : null;
  var dosePerEv = hbCov != null && doseDenom > 0 ? +(hbCov / doseDenom).toFixed(1) : null;

  // ── metric 4: SpO₂ nadir depth per ECG-staged sleep stage ──
  // ECG staging is precise but only covers its own recording window. Desats the
  // paired ECG didn't cover go into an explicit "Unstaged" bucket (choice a) so
  // the breakdown still populates — we do NOT fabricate a stage from the
  // aggregate OxyDex proxy. OxyDex's own REM/deep proxy is surfaced separately
  // as context (stageProxyCtx).
  var stageAgg = {}; // stage -> {sum,count,deepest}
  var hasEcgStaging = !!(ecg.timeseries && Array.isArray(ecg.timeseries.sleepStages) && ecg.timeseries.sleepStages.length && _oxyEcgStart(ecg) != null);
  for (var di = 0; di < desatMs.length; di++) {
    var stg = null;
    if (hasEcgStaging) {
      stg = _oxyStageAt(ecg, (desatMs[di] - rec.startEpochMs) / 60000);
    }
    var key = stg || 'Unstaged';
    // ∅ `count` is events; `measured` is events with a recorded depth, the only denominator for the depth mean
    if (!stageAgg[key]) stageAgg[key] = { sum: 0, count: 0, measured: 0, deepest: null, unstaged: !stg };
    var dp = desatDepth[di];
    stageAgg[key].count++;
    if (dp != null && isFinite(dp)) {
      stageAgg[key].sum += dp;
      stageAgg[key].measured++;
      if (stageAgg[key].deepest == null || dp > stageAgg[key].deepest) stageAgg[key].deepest = dp;
    }
  }
  // OxyDex's own (oximetry-derived) stage proxy — context only, not per-event
  var sp = n.stageProxy || null;
  var stageProxyCtx = sp ? { remProxyPct: sp.remProxyPct, nremDeepProxyPct: sp.nremDeepPct, remProxyMin: sp.remProxyMin, nremDeepMin: sp.nremDeepMin } : null;

  // ── chip 8: cardiorespiratory phase-locking drop during surges ──
  var cr = ecg.cardiorespiratory || {};
  var plvB = _oxyNum(cr.plvBaseline),
    plvS = _oxyNum(cr.plvDuringSurges);

  // ── HR cross-check ──
  var oxyMeanHr = s.meanHr,
    ecgMeanHr = _oxyNum(t.hr);
  var hrDelta = oxyMeanHr != null && ecgMeanHr != null ? +(oxyMeanHr - ecgMeanHr).toFixed(1) : null;
  var oxyFloor = hrv.hrFloor,
    ecgRest = _oxyEcgFloor(ecg.personalization),
    ecgFloor = ecgRest.floor;

  // ── resp-rate instability (metric 6) ──
  var rstat = (ecg.hrv && ecg.hrv.frequency && ecg.hrv.frequency.respRateEpochStats) || (ecg.hrv && ecg.hrv.respRateEpochStats) || null;

  return {
    rec: rec,
    t: t,
    ap: ap,
    cr: cr,
    surges: surges,
    confirmed: confirmed,
    confirmReason: confirmReason,
    desN: desN,
    desScored: desScored,
    surgesSeen: surgesSeen,
    surgesNoTime: surgesSeen == null ? null : surgesSeen - surges.length,
    desIdxTimed: desIdxTimed,
    noOxygen: _oxyNoOxygen(n),
    coveredDesats: coveredDesats,
    coveragePct: coveragePct,
    confPct: confPct,
    latencies: latencies,
    belowChance: belowChance,
    pSpurious: pSpurious == null ? null : +pSpurious.toFixed(3),
    expectedConfirmed: expectedConfirmed == null ? null : +expectedConfirmed.toFixed(2),
    chanceShifts: _chance.shifts,
    chanceReason: _chance.reason,
    gate: { leadMaxSec: LEAD, trailMaxSec: TRAIL },
    medLat: medLat,
    apneaType: apneaType,
    apneaTypeReason: apneaTypeReason,
    latType: latType,
    hbTotal: hbTotal,
    hbCov: hbCov,
    cvhrEv: cvhrEv,
    doseDenom: doseDenom,
    doseBasis: doseBasis,
    dosePerEv: dosePerEv,
    stageAgg: stageAgg,
    stageProxyCtx: stageProxyCtx,
    plvB: plvB,
    plvS: plvS,
    oxyMeanHr: oxyMeanHr,
    ecgMeanHr: ecgMeanHr,
    hrDelta: hrDelta,
    oxyFloor: oxyFloor,
    ecgFloor: ecgFloor,
    ecgFloorReason: ecgRest.reason,
    rstat: rstat
  };
}

/* ════════════════════════════════════════════════════════════════════════
   ECG CROSS-CONFIRMATION (fusion) — apnea confirm · HR cross-check · real HRV
   ════════════════════════════════════════════════════════════════════════ */
function oxyEcgFusionSection(n, ecg) {
  if (!n || !ecg) return '';
  var F = oxyComputeFusion(n, ecg);
  if (!F) return '';
  var hrv = n.hrv || {};
  var rec = F.rec,
    t = F.t,
    ap = F.ap,
    cr = F.cr,
    surges = F.surges;
  var confirmed = F.confirmed,
    desN = F.desN,
    desIdxTimed = F.desIdxTimed != null ? F.desIdxTimed : null,
    coveredDesats = F.coveredDesats,
    confPct = F.confPct,
    latencies = F.latencies;
  var belowChance = F.belowChance,
    pSpurious = F.pSpurious,
    expectedConfirmed = F.expectedConfirmed;
  var GATE = F.gate || { leadMaxSec: 15, trailMaxSec: 60 };
  var medLat = F.medLat,
    apneaType = F.apneaType,
    latType = F.latType;
  var hbTotal = F.hbTotal,
    hbCov = F.hbCov,
    coveragePct = F.coveragePct,
    doseDenom = F.doseDenom,
    doseBasis = F.doseBasis,
    dosePerEv = F.dosePerEv;
  var stageAgg = F.stageAgg,
    stageProxyCtx = F.stageProxyCtx,
    plvB = F.plvB,
    plvS = F.plvS;
  var oxyMeanHr = F.oxyMeanHr,
    ecgMeanHr = F.ecgMeanHr,
    hrDelta = F.hrDelta,
    oxyFloor = F.oxyFloor,
    ecgFloor = F.ecgFloor;
  var rstat = F.rstat;
  // §∅ N2 — the values of the dropped file that this section prints, each through the one number test
  var tRmssd = _oxyNum(t.rmssd),
    tSdnn = _oxyNum(t.sdnn),
    tHr = _oxyNum(t.hr),
    crPlv = _oxyNum(cr.crcPLV),
    rSd = rstat ? _oxyNum(rstat.sd) : null,
    rMed = rstat ? _oxyNum(rstat.median) : null;
  var desScored = F.desScored != null ? F.desScored : desN,
    noOx = _oxyNoOxygen(n),
    whyNull = _oxyConfirmReasonText(F);
  /* FU-1 (Tern #26448) — the coverage reason is ONE text for the tile and the story. The story said "desats
     here look non-apneic" for a night whose desaturations the ECG did not see. */
  var covWhy =
    !desN || whyNull
      ? ''
      : coveredDesats == null
        ? 'the paired ECG has no usable recording window — its coverage of the ' + desN + ' scored desats is unknown, so no cross-confirmation is asserted'
        : coveredDesats === 0
          ? 'the paired ECG did not overlap any of the ' + desN + ' scored desats — no cross-confirmation coverage this night'
          : '';

  /* ROW O-3: this helper took no badge, so all six tiles of the section surfaced a number with no
     tier — the severity CLAUDE.md §🎫 gives a wrong unit. The disc leads the label, which is the
     placement for dense text, and each of the six labels now has its own OXY_REGISTRY entry. */
  var _evT = function (l) {
    return typeof evBadge === 'function' ? evBadge(l) : '';
  };
  var tile = function (val, cls, lbl, sub) {
    return (
      '<div class="efz-tile"><div class="efz-val ' +
      (_oxyAdult(cls, 'blue') || '') +
      '">' +
      val +
      '</div>' +
      '<div class="efz-lbl">' +
      _evT(lbl) +
      lbl +
      '</div>' +
      (sub ? '<div class="efz-sub">' + sub + '</div>' : '') +
      '</div>'
    );
  };

  var html =
    '<div class="sec-label sec-label-lg" id="sec-ecgfusion">⚡ ECG Cross-Confirmation ' +
    '<span style="color:var(--text3);font-weight:var(--fw-regular);font-size:13px">· paired ECGDex export (' +
    (_oxyEcgDate(rec.startEpochMs) || 'ECG') +
    ')</span></div>';
  html += '<div class="ecg-fusion">';
  // chip 8 — CRC-PLV drop during surges (Cardiorespiratory coupling breakdown)
  if (plvB != null && plvS != null) {
    /* A fall of any size gave a green chip here, and no fall "looked non-respiratory". Two values with no link differ by
       chance, so the chip shows both and draws no conclusion on the surges (#29537). */
    html +=
      '<div class="efz-chiprow"><span class="efz-chip">CRC-PLV outside → in surges &nbsp;<b>' +
      plvB.toFixed(3) +
      ' → ' +
      plvS.toFixed(3) +
      '</b></span><span class="efz-chip-note">the two can differ by chance, so this says nothing about the cause of the surges' +
      (crPlv != null ? ' · whole-night CRC-PLV ' + crPlv : '') +
      '</span></div>';
  }
  html += '<div class="efz-grid">';

  // apnea confirmation tile
  if (desScored) {
    var gateTxt = '−' + GATE.leadMaxSec + 's…+' + GATE.trailMaxSec + 's';
    // the dropped items of the two lists are counted beside the fraction (Tern #26385 §2)
    var covTxt =
      coveredDesats +
      ' of ' +
      desN +
      ' desats within ECG coverage' +
      (desIdxTimed ? '; ' + desIdxTimed + ' placed on the 1 Hz row index, no stamp of their own' : '') +
      (desScored > desN ? '; ' + (desScored - desN) + ' more scored with no time, left out' : '') +
      (F.surgesNoTime ? '; ' + F.surgesNoTime + ' ECG surge' + (F.surgesNoTime > 1 ? 's' : '') + ' with no readable time, left out' : '');
    if (whyNull) {
      // ∅ F1 + F2 — one of the two lists gave nothing to match: no count, and the reason
      html += tile('—', 'blue', 'Confirmed apnea', whyNull + ' — no cross-confirmation is asserted');
    } else if (coveredDesats == null) {
      // ∅ no usable ECG window — what it covered is unknown, so no confirmed fraction is asserted
      html += tile('—', 'blue', 'Confirmed apnea', covWhy);
    } else if (coveredDesats === 0) {
      // §11.2 — the paired ECG (a device-offset/near-date pairing) did not overlap ANY of
      // the night's desats: report no coverage, NOT a green "0 confirmed" (fabricated absence).
      html += tile('—', 'blue', 'Confirmed apnea', covWhy);
    } else if (confirmed > 0 && !belowChance) {
      var apCls = _oxyAdult(confPct >= 50 ? 'bad' : confPct >= 25 ? 'warn' : 'ok', 'blue');
      html += tile(confirmed + '/' + coveredDesats, apCls, 'Confirmed apnea', confPct + '% of ECG-covered desats co-occur with a directionally-consistent surge (' + gateTxt + '; ' + covTxt + ')');
    } else if (confirmed > 0 && belowChance) {
      html += tile(confirmed + '/' + coveredDesats, 'warn', 'Confirmed apnea', 'at/below chance (' + _oxyChanceText(expectedConfirmed, pSpurious, F.chanceReason) + ') — not asserted');
    } else {
      html += tile('0/' + coveredDesats, 'ok', 'Confirmed apnea', 'no ECG-covered desat had a directionally-consistent surge (' + gateTxt + '; ' + covTxt + ')');
    }
  } else {
    html += tile('—', 'blue', 'Confirmed apnea', noOx ? 'the file has no oxygen value' : 'no scored desaturations this night');
  }
  /* ECG cyclic-variation tile. Was "ECG-estimated AHI", keyed on `ap.estimatedAHI` and coloured by
     its severity band — RETIRED (ECGDEX-CARDIOPULMONARY-COUPLING §10): that value was `cvhrIndex`
     under AHI's name and cut-points, measured at r = −0.151 (p = 0.36) against device-scored residual
     AHI. A LEGACY export still carries the field, so re-keying on `cvhrIndex` is what actually stops
     the old number reaching the screen. Uncoloured on purpose — a severity class needs a validated
     threshold and §9 found none. */
  var _lim = n.shownLimits,
    _apNote = oxyLimitNote(n, ['hrApnea']),
    _rvNote = oxyLimitNote(n, ['hrv']);
  if (_lim && _lim.hrApnea.action === 'refuse' && _cvhrNum(ap, 'cvhrIndex') !== null) html += tile('—', 'blue', 'CVHR index (ECG)', escHTML(_lim.hrApnea.text));
  else if (_cvhrNum(ap, 'cvhrIndex') !== null) {
    html += tile(
      ap.cvhrIndex + '<span style="font-size:13px;color:var(--text3)"> /h</span>',
      'blue',
      'CVHR index (ECG)',
      'cyclic HR variation — not an apnea count' + (_cvhrNum(ap, 'cvhrEvents') !== null ? ' · ' + ap.cvhrEvents + ' events' : '') + _cvhrMarkText(ap) + (_apNote ? ' · ' + escHTML(_apNote) : '')
    );
  }
  // HR cross-check
  if (hrDelta != null) {
    var hCls = Math.abs(hrDelta) <= 3 ? 'ok' : Math.abs(hrDelta) <= 6 ? 'warn' : 'bad';
    html += tile(
      (hrDelta > 0 ? '+' : '') + hrDelta + '<span style="font-size:13px;color:var(--text3)"> bpm</span>',
      hCls,
      'Pulse vs ECG HR',
      'OxyDex ' + oxyMeanHr + ' · ECG ' + ecgMeanHr + ' bpm mean'
    );
  }
  // real HRV vs proxy
  if (tRmssd != null) {
    var _rvNo = !!(_lim && _lim.hrv.action === 'refuse');
    html += tile(
      _rvNo ? '—' : tRmssd + '<span style="font-size:13px;color:var(--text3)"> ms</span>',
      'blue',
      'Real rMSSD (ECG)',
      (_rvNo ? '' : 'OxyDex carries only a pulse-rate proxy' + (_rvNote ? ' · ' : '')) + escHTML(_rvNote)
    );
  }
  // metric 1 — desat→arousal latency (apnea typing)
  if (medLat != null) {
    html += tile(
      (medLat > 0 ? '+' : '') + Math.round(medLat) + '<span style="font-size:13px;color:var(--text3)"> s</span>',
      latType,
      'Desat→arousal latency',
      (apneaType || 'no type: ' + _oxyNoTypeText(F.apneaTypeReason)) + ' · ' + latencies.length + ' paired event' + (latencies.length > 1 ? 's' : '') + ' (median surge−nadir)'
    );
  } else if (desN && !whyNull) {
    html += tile('—', 'blue', 'Desat→arousal latency', 'no desat aligned to a surge — typing needs a confirmed pair');
  }
  // metric 2 — hypoxic dose per confirmed CVHR event
  if (dosePerEv != null) {
    var dCls = _oxyAdult(dosePerEv <= 2 ? 'ok' : dosePerEv <= 5 ? 'warn' : 'bad', 'blue');
    html += tile(
      dosePerEv + '<span style="font-size:13px;color:var(--text3)"> %·min</span>',
      dCls,
      'Hypoxic dose / event',
      'per ' +
        doseBasis +
        ' event · ' +
        (hbCov != null ? hbCov + ' %·min' : '—') +
        ' ÷ ' +
        doseDenom +
        (coveragePct != null && coveragePct < 100 ? ' (burden scoped to the ' + coveragePct + '% of desats under ECG coverage; whole-night ' + hbTotal + ' %·min)' : '')
    );
  }
  html += '</div>'; // efz-grid

  // metric 4 — SpO₂ nadir depth by ECG sleep stage
  var stageKeys = Object.keys(stageAgg);
  if (stageKeys.length) {
    var STAGE_ORDER = ['Wake', 'REM', 'Light', 'Deep', 'N1', 'N2', 'N3', 'Unstaged'];
    stageKeys.sort(function (a, b) {
      var ia = STAGE_ORDER.indexOf(a),
        ib = STAGE_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    var maxDeep = 0;
    stageKeys.forEach(function (k) {
      if (stageAgg[k].deepest != null && stageAgg[k].deepest > maxDeep) maxDeep = stageAgg[k].deepest;
    });
    var bars = '';
    stageKeys.forEach(function (k) {
      var a = stageAgg[k],
        mean = a.measured ? +(a.sum / a.measured).toFixed(1) : null,
        w = maxDeep > 0 && a.deepest != null ? Math.round((a.deepest / maxDeep) * 100) : 0;
      var un = a.unstaged ? ' efz-stage-un' : '';
      var nm = a.unstaged ? 'Unstaged' : escHTML(k);
      bars +=
        '<div class="efz-stagerow' +
        un +
        '"><span class="efz-stagename">' +
        nm +
        '</span>' +
        '<span class="efz-stagebar">' +
        // no recorded depth ⇒ no fill: the 6 % floor is for a small MEASURED depth
        (a.deepest != null ? '<span class="efz-stagefill" style="width:' + Math.max(w, 6) + '%"></span>' : '') +
        '</span>' +
        '<span class="efz-stageval">' +
        (a.measured ? '−' + a.deepest.toFixed(0) + '% deepest · −' + mean + '% mean · ' : 'depth not recorded · ') +
        a.count +
        '×' +
        (a.measured && a.measured < a.count ? ' (depth on ' + a.measured + ')' : '') +
        (a.unstaged ? ' · no ECG coverage' : '') +
        '</span></div>';
    });
    var ctx = '';
    if (stageProxyCtx && stageProxyCtx.remProxyPct != null) {
      ctx =
        '<div class="efz-stagectx">OxyDex stage proxy (oximetry-derived, whole-night): REM ≈ ' +
        stageProxyCtx.remProxyPct +
        '% — used as context only; per-desat staging above is from the ECG hypnogram.</div>';
    }
    html += '<div class="efz-stagewrap"><div class="efz-stagehd">SpO₂ nadir depth by sleep stage</div>' + bars + ctx + '</div>';
  } else if (stageProxyCtx && stageProxyCtx.remProxyPct != null) {
    html +=
      '<div class="efz-stagewrap"><div class="efz-stagehd">Sleep-stage context</div>' +
      '<div class="efz-stagectx">' +
      (desScored
        ? 'None of the ' + desScored + ' scored desaturations has a time, so none is staged.'
        : noOx
          ? 'The file has no oxygen value, so there is no desaturation to stage.'
          : 'No scored desaturations to stage this night.') +
      ' OxyDex stage proxy: REM ≈ ' +
      stageProxyCtx.remProxyPct +
      '%.</div></div>';
  }

  // narrative
  var story = 'The fusion layer (Ganglior) correlates ECGDex <code>autonomic_surge</code> events against ' + 'OxyDex desaturations on the shared timeline — ';
  if (whyNull) {
    story += 'no cross-confirmation is asserted this night: ' + whyNull + '.';
  } else if (covWhy) {
    story += covWhy + '.';
  } else if (desN && surges.length) {
    story +=
      confirmed > 0
        ? belowChance
          ? '<b style="color:var(--text)">' +
            confirmed +
            ' of ' +
            desN +
            '</b> desaturation' +
            (confirmed > 1 ? 's' : '') +
            ' fell within the directional window of an ECG surge, ' +
            (expectedConfirmed == null
              ? 'but no chance level exists here (' + F.chanceReason + '), so it is <b>not asserted</b> as confirmed apnea.'
              : 'but that is at or below what chance alone would produce here (expected \u2248' + expectedConfirmed + ', p ' + pSpurious + '), so it is <b>not asserted</b> as confirmed apnea.')
          : '<b style="color:var(--text)">' +
            confirmed +
            ' of ' +
            desN +
            '</b> desaturations line up with a directionally-consistent ECG surge (\u2212' +
            GATE.leadMaxSec +
            's\u2026+' +
            GATE.trailMaxSec +
            's), ' +
            'the cardiac fingerprint of obstructive events. Neither node can claim apnea alone; together they confirm it.'
        : F.surgesNoTime
          ? 'none of this night\u2019s desaturations align with an ECG surge that has a time. ' +
            F.surgesNoTime +
            ' ECG surge' +
            (F.surgesNoTime > 1 ? 's have' : ' has') +
            ' no readable time, so the desaturations are not read as non-apneic.'
          : 'none of this night\u2019s desaturations align with an ECG surge in the directional window — desats here look non-apneic (e.g. positional / artefact).';
  } else {
    story += 'this pairing adds the ECG view (real HRV, CVHR, autonomic surges) to the oximetry record.';
  }
  /* N1 — the sentence "ECG apnea read: <riskCategory>" is REMOVED. ECGDex retired the field (§10), so only a
     legacy file carries it, and its text went into the page with no escape. */
  if (apneaType)
    story += ' The desat→arousal latency (<b style="color:var(--text)">' + (medLat > 0 ? '+' : '') + Math.round(medLat) + ' s</b>) reads <b style="color:var(--text)">' + apneaType + '</b>.';
  html += '<div class="efz-note">' + story + '</div>';

  // metric 6 — respiratory-rate instability cross-validation
  if (rSd != null) {
    var unstable = rSd >= 3;
    html +=
      '<div class="efz-note" style="margin-top:8px"><b style="color:var(--text)">Resp-rate instability (ECG-derived):</b> ' +
      'SD ' +
      rSd +
      ' br/min' +
      (rMed != null ? ' around ' + rMed + ' br/min' : '') +
      ' — ' +
      (unstable ? '<b style="color:var(--amber)">unstable</b>, consistent with periodic breathing' : 'stable') +
      (n.osc && n.osc.episodeCount != null
        ? '. OxyDex flagged ' +
          n.osc.episodeCount +
          ' oscillation window' +
          (n.osc.episodeCount === 1 ? '' : 's') +
          ' — ' +
          ((unstable && n.osc.episodeCount > 0) || (!unstable && n.osc.episodeCount === 0) ? 'the two nodes agree' : 'the two nodes diverge, worth a look') +
          '.'
        : '.') +
      '</div>';
  }

  // real-HRV strip
  html +=
    '<div class="efz-note" style="margin-top:8px"><b style="color:var(--text)">Real HRV (from ECG):</b> ' +
    'rMSSD ' +
    (tRmssd != null ? tRmssd : '—') +
    ' ms · SDNN ' +
    (tSdnn != null ? tSdnn : '—') +
    ' ms · ' +
    'mean HR ' +
    (tHr != null ? tHr : '—') +
    ' bpm' +
    (oxyFloor != null ? ' &nbsp;·&nbsp; resting floor: OxyDex ' + oxyFloor + ' vs ECG ' + (ecgFloor != null ? ecgFloor + ' bpm' : '— (' + F.ecgFloorReason + ')') : '') +
    '. OxyDex\u2019s own HRV (SD ' +
    (hrv.hrSdnn != null ? hrv.hrSdnn : '—') +
    ' bpm) is a 1 Hz pulse-rate proxy — use the ECG values for clinical HRV.</div>';

  html += '</div>'; // ecg-fusion
  return html;
}

/* ════════════════════════════════════════════════════════════════════════
   FULL METRICS TABLE — ECGDex-style 6 columns
   METRIC · VALUE · UNIT · NORMAL RANGE · STATUS · NOTES
   ════════════════════════════════════════════════════════════════════════ */
/* ── prettify a camelCase/underscore key for table display ── */
function _oxyPretty(k) {
  return String(k)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, function (c) {
      return c.toUpperCase();
    })
    .replace(/\bSpo2\b/g, 'SpO₂')
    .replace(/\bHr\b/g, 'HR')
    .replace(/\bHrv\b/g, 'HRV')
    .replace(/\bOdi\b/g, 'ODI')
    .replace(/\bAhi\b/g, 'AHI')
    .replace(/\bPb\b/g, 'PB')
    .replace(/\bRmssd\b/g, 'rMSSD')
    .replace(/\bSdnn\b/g, 'SDNN')
    .replace(/\bCv\b/g, 'CV');
}

/* ── every extended-metric family, grouped, for the COMPLETE table + JSON dump.
   Keys are read live off the night object so names can't drift out of sync. ── */
var OXY_RESEARCH_GROUPS = [
  [
    'SpO₂ — Extended Signal',
    [
      'spo2Drift',
      'odi2',
      'odiMeanBl',
      'odi1',
      'spo2Over',
      'spo2Ac1',
      'spo2Shape',
      'spo2Pct',
      'condSpo2',
      't88t85',
      'ct94',
      'slopes',
      'desatAsym',
      'nadirTrend',
      'iei',
      'recovCV',
      'spo2NadirT',
      'spo2Ceil',
      'odri',
      'o2hrEff',
      'hypLoad',
      'hypDose',
      'oxyCrash'
    ]
  ],
  ['Heart Rate / HRV — Extended', ['hrFreq', 'respRate', 'hrAsym', 'hrQuart', 'hrCV', 'circHR', 'hrEnt', 'poincare', 'rmssdArc', 'hrNadirT', 'hrnDip', 'ssi', 'dfa', 'hrFlat', 'spo2HRLag']],
  ['HR Spike Kinematics', ['spkDecay', 'spkUnder', 'spkRise', 'spk50Rec']],
  ['Periodic Breathing & Pattern Probability', ['pbMet', 'fft', 'spo2Ent', 'patScore']],
  ['Sleep Architecture — Extended', ['stageProxy', 'lcsp', 'recIdx', 'breathI', 'rolling']],
  ['Derived Indices & Recording QA', ['mos', 'ahiEst', 'extras', 'dataGaps', 'sbii', 'pred3p', 'desSev', 'ctPrec', 'tIdx', 'period', 'cross', 'spo2Adv', 'hrAdv', 'comp']]
];

/* The families whose numbers have no published limit for a night (#32948). Each word of such a row comes from a limit of
   the app, so the word gives no color and no status. The value and the word stay. */
var OXY_NO_LIMIT_KEYS = ['t88t85', 'ctPrec', 'rolling', 'oxyCrash', 'ssi', 'dfa', 'recIdx', 'sbii', 'pred3p', 'cross', 'spo2Adv', 'hrAdv'];
function oxyNoLimitKey(key) {
  return OXY_NO_LIMIT_KEYS.indexOf(key) >= 0;
}

/* A READER TABLE IS NOT A JSON DUMP (residue 2026-11-11). The research dump stringified every
   nested object, so `tIdx` and `nadirBins` — both threshold-keyed maps of scalars — printed their
   braces and quotes into a table cell. A map whose every value is a scalar now reads as
   `key value` pairs. Anything deeper keeps `JSON.stringify`, because this surface cannot flatten it
   honestly, and a null-valued entry is dropped rather than printed as the word null (∅). */
function _oxyFlatObj(o) {
  var keys = Object.keys(o),
    out = [];
  for (var i = 0; i < keys.length; i++) {
    var v = o[keys[i]];
    if (v == null || v === '') continue;
    if (typeof v === 'object') return JSON.stringify(o);
    out.push(keys[i] + ' ' + v);
  }
  return out.length ? out.join(' · ') : '—';
}
function _oxyFmt(v, dec) {
  if (v == null || v === '' || (typeof v === 'number' && !isFinite(v))) return '—';
  if (typeof v === 'number') return dec != null ? (+v).toFixed(dec) : String(v);
  return String(v);
}
function buildFullMetricsTable(n) {
  if (!n) return '';
  var s = n.stats || {},
    hrv = n.hrv || {},
    ecg = typeof oxyEcgForNight === 'function' ? oxyEcgForNight(n) : null;
  var rows = []; // [section] or [metric, value, unit, normal, status, notes]
  var sec = function (t) {
    rows.push({ sec: t });
  };
  var r = function (m, v, u, nm, st, note) {
    rows.push({ m: m, v: v, u: u || '', nm: _oxyAdult(nm, '—') || '—', st: st || '', note: note || '' });
  };

  // ── Recording ──
  sec('Recording');
  r('Source', n.fname || 'O2Ring CSV', '', '—', '', 'Raw 1 Hz SpO₂ · pulse · motion');
  r('Date', n.date || '—');
  r('Duration', _oxyFmt(s.durationMin, 1), 'min', '—', '', 'Recording span');
  r('Start', s.start || '—');
  r('End', s.end || '—');
  /* Residue 2026-09-29-oxydex-counts-rows-as-seconds, the surfaced half: this row published a
     CONSTANT 1 Hz beside the night's own numbers, and the ring does not run at 1 Hz — vigil's
     2026-09-28 night measures 0.9854 rows/s. The DSP now measures the cadence from the stamps and
     publishes it on the CT block, so the table reports what the stamps say. With no cadence it reads
     an em dash: a sample rate nobody measured is absent, not 1 (§∅). Lark #25664 F1: the same holds
     for the DSP's `assumed-1Hz` fallback, a synthesised 1000 ms that no stamp measured — it prints
     the em dash too, and the note names the fallback. */
  var _oxyCadAssumed = !!(n.ctPrec && n.ctPrec.ctSource === 'assumed-1Hz');
  var _oxyCadMs = n.ctPrec && n.ctPrec.ctCadenceMs != null && !_oxyCadAssumed ? n.ctPrec.ctCadenceMs : null;
  r('Sample rate', _oxyCadMs ? _oxyFmt(1000 / _oxyCadMs, 3) : '—', 'Hz', '≈1', '', _oxyCadAssumed ? 'no usable stamps — not measured (the counts assume 1 Hz)' : 'median step between sample stamps');

  // ── SpO₂ ──
  sec('Oxygen Saturation (SpO₂)');
  var spo2Row = function (label, kind, v, dec, note) {
    var lim = oxySpo2Limits(kind);
    r(label, _oxyFmt(v, dec), '%', lim ? '≥' + lim.good : '—', oxySpo2Grade(kind, v).replace('good', 'ok'), oxySpo2Note(kind, note));
  };
  spo2Row('Mean SpO₂', 'mean', s.meanSpo2, 1, 'Whole-night average');
  spo2Row('Min SpO₂', 'min', s.minSpo2, null, 'Lowest sample');
  r('Max SpO₂', _oxyFmt(s.maxSpo2), '%', '—');
  r('SpO₂ Std Dev', _oxyFmt(s.spo2Std, 2), '%', '≤1', _oxySev(1, 1.5, s.spo2Std, true), 'Signal stability');
  // The guide and the T95 cards start a warning at 5 and the bad band at 15, so the limits here are exclusive.
  var t95 = _oxyNum(s.t95pct);
  r('T95 (time <95%)', _oxyFmt(s.t95pct, 1), '%', '<5', t95 == null ? '' : t95 < 5 ? 'ok' : t95 < 15 ? 'warn' : 'bad', 'Share of measured SpO₂ time below 95%');
  r('T90 (time <90%)', _oxyFmt(s.t90pct, 2), '%', '—', '', 'Clinically watched threshold');

  // ── Desaturation index ──
  sec('Desaturation Index (ODI)');
  if (n.odi4) {
    r(
      'ODI-4',
      _oxyFmt(n.odi4.rate, 1),
      '/h',
      '<5',
      { good: 'ok', warn: 'warn', bad: 'bad' }[_oxyAdult(_oxyOdiShownBand(n.odi4), null)] || '',
      [n.odi4.count == null ? 'events ≥4% drop: not counted' : n.odi4.count + ' events ≥4% drop'].concat(oxyFallsLeftOut(n.odi4)).join(' · ')
    );
  }
  if (n.odi3) {
    r('ODI-3', _oxyFmt(n.odi3.rate, 1), '/h', '—', '', [n.odi3.count == null ? 'events ≥3% drop: not counted' : n.odi3.count + ' events ≥3% drop'].concat(oxyFallsLeftOut(n.odi3)).join(' · '));
  }
  if (n.hb) {
    /* A NOTE IS NOT A THRESHOLD (residue 2026-11-11). `n.hb` is the area under SpO₂ 94 %, which is
       what the DSP computes and what the single-night card prints as `%-min below 94%`. This note
       said 90 % for the same number, so two reader surfaces named two thresholds for one value. The
       cited method integrates under each event's own pre-event baseline rather than under a fixed
       level, so the note names the method and the level this code actually uses. */
    r('Hypoxic burden', _oxyFmt(n.hb.total, 1), '%·min', '—', '', 'Area under a flat 94% line — internal, not the Azarbarzin event-baseline method');
    r('Hypoxic burden rate', _oxyFmt(n.hb.rate, 2), '%·min/h', '—');
  }

  // ── Pulse / HRV proxy ──
  sec('Pulse & HRV (1 Hz proxy)');
  r('Mean HR', _oxyFmt(s.meanHr, 1), 'bpm', '—', '', ['Nocturnal pulse', oxyLimitNote(n, ['heartRate'])].filter(Boolean).join(' · '));
  r('Min HR', _oxyFmt(s.minHr), 'bpm', '—');
  r('Max HR', _oxyFmt(s.maxHr), 'bpm', '—');
  if (hrv.hrFloor != null) r('HR floor (p5)', _oxyFmt(hrv.hrFloor), 'bpm', '—', '', 'Resting nocturnal floor');
  var hrvNote = oxyLimitNote(n, ['hrv']);
  if (hrv.hrSdnn != null || (n.hrv && hrvNote)) r('HR-Var proxy', _oxyFmt(hrv.hrSdnn, 2), 'SD bpm', '—', '', ['Pulse-rate variability (proxy, not RR)', hrvNote].filter(Boolean).join(' · '));
  if (hrv.rsaProxy != null) r('RSA proxy', _oxyFmt(hrv.rsaProxy, 2), '', '—');
  if (!n.spikes && n.shownLimits && n.shownLimits.hrv.action === 'refuse') r('HR spikes', '—', '', '—', '', hrvNote);
  if (n.spikes) r('HR spikes', n.spikes.length, '', '—', '', 'Pulse rises of 20 bpm or more, read at 1 Hz');

  // ── Periodic breathing / oscillation ──
  if (n.osc) {
    sec('Periodic Breathing');
    r('Oscillation windows', _oxyFmt(n.osc.episodeCount), '5-min', '—', '', 'PB/CSR pattern windows');
    if (n.osc.totalCrossings != null) r('Total crossings', _oxyFmt(n.osc.totalCrossings), '', '—', '', 'PB burden');
  }

  // ── Movement / sleep ──
  sec('Movement & Sleep');
  r('Motion', _oxyFmt(s.motionPct, 1), '%', '—', '', 'Restless fraction');
  if (n.motion) {
    r('Arousal index', _oxyFmt(n.motion.arousalIndex), '%', '—', '', 'Share of the read motion time in restless windows');
  }
  if (n.motSleep) {
    r('Sleep efficiency', _oxyFmt(n.motSleep.sleepEff, 1), '%', '—', '', 'Motion-derived');
  }
  if (n.stab) {
    r('Sleep stability', _oxyFmt(n.stab.score), '/100', '≥80', _oxySev(80, 60, n.stab.score), n.stab.grade || '');
  }

  // ── Readiness / projections ──
  /* `bpProj` is HARD-NULL in oxydex-dsp.js (REMOVED 2026-06-21, external-review WP-A: cuffless BP from
     sleep oximetry is indefensible), so it could never open this block on its own and the row it guarded
     was unreachable. Dropped per DEX-METRIC-REMOVAL-FOLLOWUPS-II §2.2. The `bpProj: null` the EXPORT
     still writes STAYS — that is node-export back-compat and says nothing about this render surface. */
  if (n.karv || n.vo2est) {
    sec('Readiness & Projections');
    if (n.karv)
      r(
        'Recovery readiness',
        _oxyFmt(n.karv.readiness),
        '/100',
        '≥70',
        // §∅ F3 — an unscored night has the colour `neutral`: no status, as `_oxySev` gives for an absent value (it read FLAG)
        n.karv.readinessColor === 'good' ? 'ok' : n.karv.readinessColor === 'warn' ? 'warn' : n.karv.readinessColor === 'bad' ? 'bad' : '',
        (n.karv.readinessTier || n.karv.readinessRefusedText || 'Not scored') + (n.karv.readinessDriver ? ' · ' + n.karv.readinessDriver : '')
      );
    if (n.vo2est) r('VO₂max estimate', _oxyFmt(n.vo2est.vo2est, 1), 'ml/kg/min', '—', '', n.vo2est.refusedText || n.vo2est.vo2Category || 'Uth–Sørensen, HRV-adj');
  }

  // ── ECG-paired (real) ──
  if (ecg) {
    var t = (ecg.hrv && ecg.hrv.time) || {},
      aa = (ecg.personalization && ecg.personalization.ansAge) || {},
      ap = ecg.apnea || {};
    sec('Paired ECG (ECGDex · real RR-based)');
    r('ECG mean HR', _oxyFmt(t.hr, 1), 'bpm', '—', '', 'From R-peaks');
    var hrvNo = !!(n.shownLimits && n.shownLimits.hrv.action === 'refuse'),
      apNo = !!(n.shownLimits && n.shownLimits.hrApnea.action === 'refuse'),
      apNote = apNo ? n.shownLimits.hrApnea.text : oxyLimitNote(n, ['hrApnea']);
    r('rMSSD', _oxyFmt(hrvNo ? null : t.rmssd, 1), 'ms', '—', '', ['Parasympathetic tone', hrvNote].filter(Boolean).join(' · '));
    r('SDNN', _oxyFmt(hrvNo ? null : t.sdnn, 1), 'ms', '—', '', ['Total variability', hrvNote].filter(Boolean).join(' · '));
    if (t.pnn50 != null) r('pNN50', _oxyFmt(hrvNo ? null : t.pnn50, 1), '%', '—', '', hrvNote);
    if (aa.composite != null && !(n.shownLimits && n.shownLimits.hrvScore.action === 'refuse')) r('ANS age (ECG)', aa.composite, 'yr', '—', '', 'rMSSD·SDNN·restHR composite');
    // 'ECG-estimated AHI' row retired (§10) — it carried a `<5` clinical target, which is AHI's
    // cut-point applied to a CVHR index that does not track AHI (r = −0.151). The row below is the
    // measured quantity, and it has no target to miss.
    if (ap.cvhrIndex != null)
      r(
        'CVHR index',
        _oxyFmt(apNo ? null : ap.cvhrIndex, 1),
        '/h',
        '—',
        '',
        apNo ? apNote : (ap.cvhrEvents != null ? ap.cvhrEvents + ' cyclic events' : '') + _cvhrMarkText(ap) + (apNote ? ' · ' + apNote : '')
      );
  }

  // ── Flags ──
  if (n.flags && n.flags.length) {
    sec('Flags');
    r(
      'Active flags',
      n.flags
        .map(function (f) {
          return f.code;
        })
        .join(' · '),
      '',
      '—',
      '',
      n.flags.length + ' raised'
    );
  }

  // ── ALL remaining computed research metrics (auto-walked, nothing hidden) ──
  // Mirrors the old auto-dump: every extended-metric family not already shown
  // above is emitted here so the table is COMPLETE, not curated-only.
  OXY_RESEARCH_GROUPS.forEach(function (g) {
    var groupRows = [];
    g[1].forEach(function (key) {
      var obj = n[key];
      if (obj == null || typeof obj !== 'object') return;
      Object.keys(obj).forEach(function (f) {
        var v = obj[f];
        if (v == null || v === '') return;
        /* `ahiODI4` stays in the export for one release. Its successor `ahiLapatA2a` is the one AHI
           estimate from a dip rate that a reader sees, and it prints with one decimal here. */
        if (key === 'ahiEst' && f === 'ahiODI4') return;
        if (key === 'ahiEst' && f === 'ahiLapatA2a') v = +v.toFixed(1);
        /* No page shows an amount of deep sleep (#29889). The row stays with its reason, and the export keeps the field. */
        if (key === 'stageProxy' && /^nremDeep/.test(f)) {
          groupRows.push({ m: _oxyPretty(f), v: '—', u: '', nm: '—', st: '', note: 'not shown: this app gives no count of deep sleep' });
          return;
        }
        if (typeof v === 'object') {
          try {
            v = Array.isArray(v) ? v.slice(0, 12).join(' / ') : _oxyFlatObj(v);
          } catch {
            return;
          }
          if (v.length > 90) v = v.slice(0, 87) + '…';
        }
        if (typeof v === 'number' && !isFinite(v)) return;
        /* A WORD IS NOT A VERDICT (residue 2026-11-11). This grade tested word MEMBERSHIP, so
           `No significant difference` matched `significant` and a NULL RESULT reached the reader as
           a red flag. A negation now withholds the severe grade only: the benign words keep theirs,
           so a value of `None` still reads green and an ungraded row still prints its own text. */
        var st = '';
        if (typeof v === 'string' && !oxyNoLimitKey(key)) {
          var _neg = /\b(?:no|not|never|without|insufficient|non)\b/i.test(v);
          if (!_neg && /\b(high|severe|abrupt|worsening|critical|significant)\b/i.test(v)) st = 'bad';
          else if (/\b(low|normal|stable|mild|none|regular|symmetric)\b/i.test(v)) st = 'ok';
          else if (/\b(moderate|elevated|variable|mixed|early|blunted)\b/i.test(v)) st = 'warn';
        }
        /* Below 18 each `…Label` word is a class from an adult limit (#29280), so its row is left out. A
           text about the reliability of a reading is no class, so it stays. */
        if (!_oxyAdult(true) && typeof v === 'string' && /label$/i.test(f) && !/\b(implausible|unreliable|artifact)\b/i.test(v)) return;
        groupRows.push({ m: _oxyPretty(f), v: v, u: '', nm: '—', st: st, note: _oxyPretty(key) });
      });
    });
    if (groupRows.length) {
      sec(g[0]);
      rows = rows.concat(groupRows);
    }
  });

  // ── render ──
  var pill = function (st) {
    if (st === 'ok') return '<span class="pill pill-green">OK</span>';
    if (st === 'warn') return '<span class="pill pill-yellow">WATCH</span>';
    if (st === 'bad') return '<span class="pill pill-red">FLAG</span>';
    return '<span style="color:var(--text4)">—</span>';
  };
  var body = '';
  rows.forEach(function (row) {
    if (row.sec) {
      body += '<tr class="fmt-sec"><td colspan="6">' + escHTML(row.sec) + '</td></tr>';
    } else {
      body +=
        '<tr>' +
        '<td class="fmt-m">' +
        (typeof evBadge === 'function' ? evBadge(row.m) : '') +
        escHTML(String(row.m)) +
        '</td>' +
        '<td class="fmt-v">' +
        escHTML(String(row.v)) +
        '</td>' +
        '<td>' +
        escHTML(String(row.u)) +
        '</td>' +
        '<td>' +
        escHTML(String(row.nm)) +
        '</td>' +
        '<td>' +
        pill(_oxyAdult(row.st)) +
        '</td>' +
        '<td class="fmt-note">' +
        escHTML(String(row.note)) +
        '</td>' +
        '</tr>';
    }
  });
  return (
    '<div class="table-wrap oxy-fulltable"><table><thead><tr>' +
    '<th>Metric</th><th>Value</th><th>Unit</th><th>Normal Range</th><th>Status</th><th>Notes</th>' +
    '</tr></thead><tbody>' +
    body +
    '</tbody></table></div>'
  );
}

/* Front-page (all-modes) collapsible wrapper for the latest night's table */
function oxyFrontFullTable(n) {
  if (!n) return '';
  var tbl;
  try {
    tbl = buildFullMetricsTable(n);
  } catch {
    return '';
  }
  if (!tbl) return '';
  return (
    '<div class="sec-section" id="sec-fulltable">' +
    '<div class="research-accordion oxy-fulltable-acc">' +
    '<div class="research-accordion-header" data-act="toggleResearchAccordion">' +
    '<span>📋 Full Metrics Table</span>' +
    '<span class="research-accordion-header-line"></span>' +
    '<span class="research-accordion-chevron">▼</span></div>' +
    '<div class="research-accordion-body">' +
    tbl +
    '</div></div></div>'
  );
}

/* ════════════════════════════════════════════════════════════════════════
   ECGDex JSON UPLOADER — parse, store by date, re-render
   ════════════════════════════════════════════════════════════════════════ */
function handleEcgJson(file) {
  if (!file) return;
  var statusEl = document.getElementById('ecgJsonStatus');
  var setS = function (msg, ok) {
    if (statusEl) {
      statusEl.textContent = msg;
      statusEl.classList.toggle('ok', !!ok);
    }
  };
  var rd = new FileReader();
  rd.onload = function () {
    var obj;
    try {
      obj = JSON.parse(rd.result);
    } catch {
      setS('⚠ not valid JSON', false);
      return;
    }
    var isEcg = (obj && obj.schema && /ecgdex/i.test(obj.schema.node || '')) || (obj && obj.personalization && obj.personalization.ansAge);
    if (!isEcg) {
      setS('⚠ not an ECGDex export', false);
      return;
    }
    var date = _oxyEcgDate(obj.recording && obj.recording.startEpochMs);
    if (!date) {
      date = 'ecg-' + (Object.keys(window._ecgByDate).length + 1);
    }
    window._ecgByDate[date] = obj;
    // was: ' · AHI <estimatedAHI.value>/h'. Retired (§10) — the ingest confirmation labelled a CVHR
    // index as an AHI in the very first thing the user sees after loading an ECG export.
    var nApnea = obj.apnea && obj.apnea.cvhrIndex != null ? ' · CVHR ' + obj.apnea.cvhrIndex + '/h' : '';
    var aa = obj.personalization && obj.personalization.ansAge && obj.personalization.ansAge.composite;
    setS('✓ ' + date + (aa != null ? ' · ANS age ' + aa + ' yr' : '') + nApnea, true);
    var chip = document.getElementById('ecgJsonChip');
    if (chip) {
      chip.style.display = 'inline-flex';
      chip.textContent = '⚡ ECGDex ' + date + ' linked';
    }
    // re-render so the hero card + fusion section pick up the paired ECG
    try {
      if (typeof renderAll === 'function' && typeof allNights !== 'undefined' && Object.keys(allNights).length) renderAll();
    } catch {}
  };
  rd.onerror = function () {
    setS('⚠ could not read file', false);
  };
  rd.readAsText(file);
}

/* wire the uploader once the DOM is ready */
(function () {
  function wire() {
    var inp = document.getElementById('ecgJsonInput');
    if (inp && !inp._wired) {
      inp._wired = 1;
      inp.addEventListener('change', function () {
        if (this.files && this.files[0]) handleEcgJson(this.files[0]);
        this.value = '';
      });
    }
    var zone = document.getElementById('ecgXcheck');
    if (zone && !zone._wired) {
      zone._wired = 1;
      zone.addEventListener('dragover', function (e) {
        e.preventDefault();
        zone.classList.add('drag');
      });
      zone.addEventListener('dragleave', function () {
        zone.classList.remove('drag');
      });
      zone.addEventListener('drop', function (e) {
        e.preventDefault();
        zone.classList.remove('drag');
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) handleEcgJson(e.dataTransfer.files[0]);
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();

// ESM-MIGRATION deep-3: fusion is now an ES module — publish the surface render/app consume.
/* THE ecgFusion BLOCK of the node-export, mapped from oxyComputeFusion's result.
   It used to sit inline in oxydex-app.js, which put it out of reach of everything headless: no
   committed fixture could carry a non-null `ecgFusion`, so GATE C was blind to the whole fusion
   path and a fusion change moved `computeHash` while every golden moved only its code stamps
   (residue 2026-10-06-no-committed-fixture-pairs-an-ecg). It lives here, beside the computation it
   maps, so the app and the fixture regenerator build the SAME block from ONE source. The mapping is
   byte-for-byte the app's — moving it is not an occasion to change a field. */
/* One CVHR number of an ECGDex file, or null. The file is input from outside and the tile below goes into
   the page as HTML, so a text in one of these fields must never reach it. */
function _cvhrNum(ap, key) {
  var v = ap ? ap[key] : null;
  return typeof v === 'number' && isFinite(v) && v >= 0 ? v : null;
}
/* The mark in words, for the two places that print the index. An absent mark and a mark of 0 print nothing. */
function _cvhrMarkText(ap) {
  var v = _cvhrNum(ap, 'cvhrEventsOnCorrected');
  return v ? ' · ' + v + ' mainly on corrected beats' : '';
}
/* ECGDex's `estimatedAHI` and `riskCategory` are RETIRED (ECGDEX-CARDIOPULMONARY-COUPLING §10) and
   ECGDex REMOVES them rather than nulling them (`ecgdex-dsp.js`), so a CURRENT export carries neither
   key and reading them here dropped out of `JSON.stringify` by luck. A LEGACY export still carrying
   `estimatedAHI` folded it straight back into a node export — the resurrection `integrator-dsp.js`
   refuses by name. Only the CVHR screen travels, and the index's DENOMINATOR travels WITH it:
   `cvhrIndex` is events per hour of OBSERVED recording, so a reader who sees "N /h" can see which
   hours. `cvhrHours` is attached only where ECGDex attached it — a refusal carries no basis, and a
   null key invites someone to fill it. */
function _ecgApneaScreen(ap) {
  /* OF-1 (Tern #26476): each field passes the number test of the page. A field the file does not have stays
     absent; one that is present and not a number of 0 or more is null, and `cvhrHours` is then left out. */
  var out = {};
  if (ap.cvhrIndex !== undefined) out.cvhrIndex = _cvhrNum(ap, 'cvhrIndex');
  if (ap.cvhrEvents !== undefined) out.cvhrEvents = _cvhrNum(ap, 'cvhrEvents');
  if (_cvhrNum(ap, 'cvhrHours') !== null) out.cvhrHours = ap.cvhrHours;
  /* The count of events that rest mainly on corrected beats travels with the index, only where ECGDex
     stated it. */
  if (_cvhrNum(ap, 'cvhrEventsOnCorrected') !== null) out.cvhrEventsOnCorrected = ap.cvhrEventsOnCorrected;
  return out;
}

/* §∅ (Tern #23957, Lark #23953 A1) — THE CSV CELL FOLLOWS THE CARD. The cell divided the confirmed count
   by EVERY desaturation of the night and printed beside it a percent of the ECG-COVERED ones, so a pairing
   whose ECG overlapped no desaturation read `0 / 12`, the same as a covered night with no apnea, and a
   partial pairing read `3 / 12 (75%)`. The fraction now uses the covered count, as `confPct` and the card
   do. An unknown or empty coverage gives its reason and no fraction, and a count at or below chance says
   so, as the card does. Each count of the two denominators has its own line. No text holds a comma. */
function oxyConfirmedApneaCsv(F) {
  if (!F) return [];
  var desN = F.desN,
    scored = F.desScored != null ? F.desScored : desN,
    cov = F.coveredDesats,
    why = _oxyConfirmReasonText(F),
    cell;
  if (F.noOxygen) cell = 'not asserted: the file has no oxygen value';
  else if (!scored) cell = 'no scored desaturations this night';
  else if (why) cell = 'not asserted: ' + why;
  else if (cov == null) cell = 'not asserted: the paired ECG has no usable recording window';
  else if (cov === 0) cell = 'not asserted: the paired ECG overlaps none of the desaturations';
  else {
    cell = F.confirmed + ' / ' + cov + (F.confPct != null ? ' (' + F.confPct + '%)' : '');
    if (F.confirmed > 0 && F.belowChance) cell += ' at or below chance (' + _oxyChanceText(F.expectedConfirmed, F.pSpurious, F.chanceReason, true) + '): not asserted';
  }
  // F2: three counts, each on its own line — scored (whole night), with a time, and covered. F1: the surges left out.
  return [
    '  Confirmed Apnea,' + cell,
    '  ECG-Covered Desaturations,' + (cov != null ? cov : ''),
    '  Desaturations (whole night),' + (scored != null ? scored : ''),
    '  Desaturations With A Time,' + (desN != null ? desN : ''),
    '  ECG Surges With No Time,' + (F.surgesNoTime != null ? F.surgesNoTime : '')
  ];
}

function oxyEcgFusionBlock(F) {
  if (!F) return null;
  return {
    pairedEcgDate: typeof _oxyEcgDate === 'function' && F.rec ? _oxyEcgDate(F.rec.startEpochMs) : null,
    confirmedApnea: {
      confirmed: F.confirmed,
      // F1 + F2: null with its reason when one of the two lists gave nothing to match
      confirmReason: F.confirmReason != null ? F.confirmReason : null,
      // F2: `desaturations` is the count the night SCORED; `placedDesaturations` is the count with a time
      desaturations: F.desScored != null ? F.desScored : F.desN,
      placedDesaturations: F.desN,
      surgesWithNoTime: F.surgesNoTime != null ? F.surgesNoTime : null,
      coveredDesaturations: F.coveredDesats != null ? F.coveredDesats : null,
      pct: F.confPct,
      indexTimed: F.desIdxTimed != null ? F.desIdxTimed : null,
      // Tern #25970 §5: the chance level beside the count — null with its reason when none exists
      expectedByChance: F.expectedConfirmed != null ? F.expectedConfirmed : null,
      pChance: F.pSpurious != null ? F.pSpurious : null,
      chanceReason: F.chanceReason != null ? F.chanceReason : null
    },
    desatArousalLatencySec: F.medLat,
    apneaType: F.apneaType,
    apneaTypeReason: F.apneaTypeReason,
    pairedEvents: F.latencies.length,
    hypoxicDosePerEvent: F.dosePerEv,
    doseBasis: F.doseBasis,
    doseDenominator: F.doseDenom,
    nadirDepthByStage: Object.keys(F.stageAgg).reduce(function (o, k) {
      var a = F.stageAgg[k];
      // OXF-1 · the mean divides by the events that CARRY a depth (as the render arm does); none carried one ⇒ null, never a throw
      o[k] = {
        count: a.count,
        measured: a.measured,
        deepestPct: a.measured ? +a.deepest.toFixed(1) : null,
        meanPct: a.measured ? +(a.sum / a.measured).toFixed(1) : null,
        unstaged: !!a.unstaged
      };
      return o;
    }, {}),
    stageProxyContext: F.stageProxyCtx,
    crcPLV: { baseline: F.plvB, duringSurges: F.plvS, dropsDuringSurges: F.plvB != null && F.plvS != null ? F.plvS < F.plvB : null, wholeNight: F.cr ? F.cr.crcPLV : null },
    hrCrossCheck: { oxyMeanHr: F.oxyMeanHr, ecgMeanHr: F.ecgMeanHr, deltaBpm: F.hrDelta, oxyFloor: F.oxyFloor, ecgFloor: F.ecgFloor, ecgFloorReason: F.ecgFloorReason },
    realHRV: { rmssd: F.t.rmssd, sdnn: F.t.sdnn, pnn50: F.t.pnn50, meanHr: F.t.hr },
    ecgApnea: F.ap ? _ecgApneaScreen(F.ap) : null,
    respRateInstability: F.rstat
  };
}

Object.assign(window, {
  _oxyEcgDate,
  oxyEcgForNight,
  oxyLimitsFor,
  oxySeriesNight,
  oxyShownNight,
  oxyLimitNote,
  oxyNoLimitKey,
  oxyHeroBenchCard,
  oxyComputeFusion,
  oxyEcgFusionBlock,
  oxyConfirmedApneaCsv,
  oxyEcgFusionSection,
  buildFullMetricsTable,
  oxyFrontFullTable
});
