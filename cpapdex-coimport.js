/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   CPAPDex · CROSS-NODE CO-IMPORT  (cpapdex-coimport.js)
   Loaded after cpapdex-fusion.js, before cpapdex-app.js. Shares page scope.
   ────────────────────────────────────────────────────────────────────────
   Optional ingest of a peer node's `ganglior.node-export` JSON to UPGRADE the
   CPAP read — the same drop-in-JSON pattern OxyDex uses for ECGDex:

     • OxyDex export  → BORROWED OXIMETRY. CPAPDex's own SA2 oximeter is often
       not connected; a paired O2Ring night supplies real ODI / T90 / SpO₂
       nadir + self-gated desats, turning "no oximeter" into a real AHI↔ODI
       concordance. Clearly labelled as external.
     • ECGDex export  → AUTONOMIC CORROBORATION. Device-scored apneas are
       cross-checked against ECG autonomic-surge events (the SHARED LEAD=15/
       TRAIL=60 gate), plus real RR-based HRV, the CVHR apnea screen, ECG
       resp-rate instability (respRateEpochStats — ECGDex emits this FOR us),
       and the cardiorespiratory phase-locking drop during surges.

   Pairing is by TEMPORAL OVERLAP on the shared floating wall-clock (Clock
   Contract) — never date strings — so a peer attaches to the night it actually
   overlaps. Nothing here changes a CPAP metric; it ADDS a corroboration layer.
   Exposes window.CpapCoimport.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var LEAD = 15,
    TRAIL = 60; // R4 — identical to cpapdex-fusion.js / the suite gate
  var MAXGAP_MS = 4 * 3600000; // tolerate ≤4 h device-start offset when no overlap
  /* §∅ — AN AHI↔ODI VERDICT NEEDS THE TWO RECORDS TO SHARE TIME. `MAXGAP_MS` deliberately pairs a peer
     whose clock is offset by up to 4 h, and that pairing can carry ZERO overlap: a peer that starts
     3.5 h after this night ends, or a CPAP night whose own span was never measured (`_nightWindow`
     then collapses to a point). Both records are real, the ratio between them is still computable, and
     it is meaningless — it compares an AHI scored on one night against an ODI measured on another, and
     it was published as 'concordant' / 'ahi-led' / 'odi-led' with a mechanism note attached.
     A tenth of the night is the smallest span on which a night-level AHI and a night-level ODI
     describe the same hours. Below it there is no verdict, and `concordanceNote` says why. */
  var MIN_CONCORD_OVERLAP_PCT = 10;

  var PEERS = { oxy: [], ecg: [] }; // accumulated, normalized peer recordings

  /* ── floating-ms helpers (getUTC* only) ── */
  // DEEP-AUDIT-VI F9 — the chained midnight roll used a 1 s tolerance, so ONE ≥2 s backwards step (a
  // jittered/duplicated row, or a lexically-sorted legacy export) rolled that event AND every later one
  // a day forward; surges shifted +24 h overlap zero apneas and corroboratedPct read a confident 0. A
  // genuine wrap is ~23 h backwards, so the threshold is a FRACTION OF A DAY, never a jitter allowance —
  // the 12 h clock.js settled on as `CK_ROLL_SLACK_MS` (DEEP-AUDIT-III §1.2). A local constant, because
  // this bundle does not inline clock.js and `DexClock` is undefined here.
  var CI_ROLL_SLACK_MS = 43200000; // 12 h
  function _hmsToMs(startMs, t, prevMs) {
    if (startMs == null || !t) return null;
    var m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(t));
    if (!m) return null;
    var d = new Date(startMs);
    var ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +m[1], +m[2], +(m[3] || 0));
    // DEEP-AUDIT-II §6.4 — anchor to the RECORDING START before chaining. Event `t` is a wall-clock
    // time with no date (the export contract), so an overnight study starting 22:00 with a first
    // surge at 01:05 built 01:05 on the START date — 20.9 h EARLY — and every later surge inherited
    // that anchor through prevMs. The series then had zero overlap with the apneas and the co-import
    // reported a confident corroboratedPct: 0. The 1 h slack lets an event sit just before the anchor
    // (device clock skew) without being thrown a whole day forward.
    // The sibling oxydex-fusion.js `_oxyHHMMSStoMs` already carried this line; it was all that was missing.
    while (ms < startMs - 3600000) ms += 86400000;
    while (prevMs != null && ms < prevMs - CI_ROLL_SLACK_MS) ms += 86400000; // roll past midnight (F9: 12 h, not 1 s)
    return ms;
  }

  /* ════════════════ DETECT + NORMALIZE ════════════════ */
  function detectNodeExport(json, filename) {
    if (!json) return null;
    var node = (json.schema && json.schema.node) || json.node || (Array.isArray(json) && json[0] && json[0].stats ? 'OxyDex' : null);
    if (node) return node;
    var f = (filename || '').toLowerCase();
    if (/oxy|o2ring|spo2|oximet/.test(f)) return 'OxyDex';
    if (/ecg|hrv|cardio/.test(f)) return 'ECGDex';
    return null;
  }

  /* OxyDex export = ARRAY of nights, OR a {nights:[…]} crossnight wrapper. */
  function normalizeOxy(json) {
    var nights = Array.isArray(json) ? json : json && Array.isArray(json.nights) ? json.nights : json && json.stats ? [json] : [];
    return nights
      .map(function (n) {
        var s = n.stats || {};
        var t0 = n.t0Ms != null ? n.t0Ms : s.startTs != null ? s.startTs : null;
        var dur = s.durationMin != null ? s.durationMin : null;
        return {
          node: 'OxyDex',
          t0Ms: t0,
          endMs: t0 != null && dur != null ? t0 + dur * 60000 : null,
          durMin: dur,
          meanSpo2: s.meanSpo2 != null ? s.meanSpo2 : null,
          nadir: s.minSpo2 != null ? s.minSpo2 : null,
          t90: s.t90pct != null ? s.t90pct : null,
          odi: n.odi4 && n.odi4.rate != null ? n.odi4.rate : n.odi3 && n.odi3.rate != null ? n.odi3.rate : null,
          odiBasis: n.odi4 && n.odi4.rate != null ? 'ODI-4' : n.odi3 && n.odi3.rate != null ? 'ODI-3' : null,
          hypoxicBurden: n.hypoxicBurden && n.hypoxicBurden.rate != null ? n.hypoxicBurden.rate : null,
          meanHr: s.meanHr != null ? s.meanHr : null,
          nsi: n.comp && n.comp.nsi != null ? n.comp.nsi : null,
          date: n.date || null
        };
      })
      .filter(function (x) {
        return x.t0Ms != null;
      });
  }

  /* ECGDex export = single node-export object. */
  function normalizeEcg(json) {
    if (!json || Array.isArray(json)) return [];
    var rec = json.recording || {},
      t = (json.hrv && json.hrv.time) || {},
      ap = json.apnea || {},
      cr = json.cardiorespiratory || {},
      freq = (json.hrv && json.hrv.frequency) || {};
    var t0 = rec.startEpochMs != null ? rec.startEpochMs : json.startEpochMs != null ? json.startEpochMs : null;
    if (t0 == null) return [];
    var dur = rec.durationMin != null ? rec.durationMin : rec.durationSec != null ? rec.durationSec / 60 : null;
    // autonomic-surge event times (absolute floating ms)
    var surges = [],
      prev = null;
    if (Array.isArray(json.ganglior_events)) {
      json.ganglior_events.forEach(function (ev) {
        if (!ev || ev.impulse !== 'autonomic_surge') return;
        var ms = ev.tMs != null ? ev.tMs : _hmsToMs(t0, ev.t, prev);
        if (ms != null) {
          surges.push(ms);
          prev = ms;
        }
      });
    }
    var rrStats = freq.respRateEpochStats || (json.hrv && json.hrv.respRateEpochStats) || null;
    return [
      {
        node: 'ECGDex',
        t0Ms: t0,
        endMs: dur != null ? t0 + dur * 60000 : null,
        durMin: dur,
        rmssd: t.rmssd != null ? t.rmssd : null,
        sdnn: t.sdnn != null ? t.sdnn : null,
        hr: t.hr != null ? t.hr : null,
        cvhrIndex: ap.cvhrIndex != null ? ap.cvhrIndex : null,
        cvhrEvents: ap.cvhrEvents != null ? ap.cvhrEvents : null,
        /* estAHI / estAHIband / riskCategory are pinned null: ECGDex's `estimatedAHI` + `riskCategory`
           are RETIRED (ECGDEX-CARDIOPULMONARY-COUPLING §10) — they were `cvhrIndex` under AHI's name
           and clinical bands, measured at r = −0.151 (p = 0.36) against device-scored residual AHI.
           A legacy export still carries them; this co-import deliberately does not propagate them,
           because CPAPDex is the one node that HAS a real device-scored AHI and showing an ECG-derived
           "independent estimate" beside it invites a comparison that means nothing. `cvhrIndex` above
           still rides through, under its own name. */
        estAHI: null,
        estAHIband: null,
        riskCategory: null,
        ansAge: json.personalization && json.personalization.ansAge && json.personalization.ansAge.composite != null ? json.personalization.ansAge.composite : null,
        respRateSd: rrStats && rrStats.sd != null ? rrStats.sd : null,
        respRateMedian: rrStats && rrStats.median != null ? rrStats.median : freq.respRate != null ? freq.respRate : null,
        plvBaseline: cr.plvBaseline != null ? cr.plvBaseline : null,
        plvDuringSurges: cr.plvDuringSurges != null ? cr.plvDuringSurges : null,
        surges: surges
      }
    ];
  }

  /* ingest a parsed JSON → store normalized peer(s). Returns { node, count } or null. */
  function ingest(json, filename) {
    var node = detectNodeExport(json, filename);
    if (node === 'OxyDex') {
      var o = normalizeOxy(json);
      o.forEach(function (x) {
        PEERS.oxy.push(x);
      });
      return { node: 'OxyDex', count: o.length };
    }
    if (node === 'ECGDex') {
      var e = normalizeEcg(json);
      e.forEach(function (x) {
        PEERS.ecg.push(x);
      });
      return { node: 'ECGDex', count: e.length };
    }
    return null;
  }
  function reset() {
    PEERS = { oxy: [], ecg: [] };
  }
  function peers() {
    return PEERS;
  }

  /* ════════════════ TEMPORAL-OVERLAP PAIRING ════════════════ */
  function _nightWindow(night) {
    if (!night || night.t0Ms == null) return null;
    var end = night.t0Ms;
    (night.sessions || []).forEach(function (s) {
      if (s.endMs != null && s.endMs > end) end = s.endMs;
    });
    if (end === night.t0Ms && night.therapyHours) end = night.t0Ms + night.therapyHours * 3600000;
    return { a: night.t0Ms, b: end };
  }
  function _bestOverlap(nw, list) {
    if (!nw || !list.length) return null;
    var best = null,
      bestScore = -Infinity;
    list.forEach(function (p) {
      if (p.t0Ms == null) return;
      /* ∅ accepted here: an absent `endMs` makes this candidate a point, so it can never score
         positive overlap and falls to the gap branch, where the gap IS its true start distance. A
         peer with a measured overlapping span always outscores it, and this score never leaves the
         function — the published span comes from `_overlapPct`, which refuses an unmeasured end. */
      var pb = p.endMs != null ? p.endMs : p.t0Ms;
      var overlap = Math.min(nw.b, pb) - Math.max(nw.a, p.t0Ms);
      var score;
      if (overlap > 0) score = overlap;
      else {
        var gap = Math.max(nw.a, p.t0Ms) - Math.min(nw.b, pb);
        if (gap > MAXGAP_MS) return;
        score = -gap;
      }
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    });
    return best;
  }
  function _overlapPct(nw, p) {
    if (!nw || !p || p.t0Ms == null) return null;
    /* ∅ A PEER WHOSE END WAS NEVER MEASURED HAS NO OVERLAP TO REPORT. `endMs` is null whenever the
       peer export carried no duration — `normalizeOxy` and `normalizeEcg` both write it that way — and
       substituting `t0Ms` turns that peer into a zero-length point. The ratio then rounds to a
       measured-looking `0`, which `crossNode` words as "shares 0 % of this night" and
       `cpapdex-render.js` prints as "0% overlap". That is a measurement of a span nobody measured.
       Both consumers already carry the honest null branch ("no measured span with", "paired"), and
       the concordance gate refuses on either value. Report the absence, never a zero. */
    if (p.endMs == null) return null;
    /* ∅ THE SAME SUBSTITUTION, ON THIS SIDE OF THE PAIR. `_nightWindow` answers
       `{ a: t0Ms, b: t0Ms }` when no session carries an `endMs` and `therapyHours` reads absent or
       zero, so THIS night becomes the point. Every intersection with a peer is then empty, so
       `overlap` reads 0, and the old `Math.max(nw.b - nw.a, 1)` divisor hid the degenerate span
       behind a 1 ms stand-in. The share therefore published a measured-looking `0`, which
       `crossNode` words as "shares 0 % of this night" — the wording the peer branch above refuses
       for the mirror case. A night whose own span nobody measured carries no denominator, so it
       reports the absence instead. Row
       2026-11-24-cpapdex-overlap-share-divides-by-a-point-night. */
    if (!(nw.b > nw.a)) return null;
    var overlap = Math.max(0, Math.min(nw.b, p.endMs) - Math.max(nw.a, p.t0Ms));
    var span = nw.b - nw.a;
    return +(Math.min(1, overlap / span) * 100).toFixed(0);
  }
  function oxyForNight(night) {
    return _bestOverlap(_nightWindow(night), PEERS.oxy);
  }
  function ecgForNight(night) {
    return _bestOverlap(_nightWindow(night), PEERS.ecg);
  }

  /* ════════════════ BORROWED OXIMETRY (OxyDex) ════════════════ */
  function borrowedOximetry(night) {
    var nativeOxi = (night.sessions || []).some(function (s) {
      return s.oximetry && s.oximetry.available;
    });
    var oxy = oxyForNight(night);
    if (!oxy) return null;
    return {
      source: 'OxyDex',
      date: oxy.date,
      overlapPct: _overlapPct(_nightWindow(night), oxy),
      nativeAvailable: nativeOxi, // if true, native SA2 wins; this is corroboration
      odi: oxy.odi,
      odiBasis: oxy.odiBasis,
      t90: oxy.t90,
      nadir: oxy.nadir,
      mean: oxy.meanSpo2,
      hypoxicBurden: oxy.hypoxicBurden,
      meanHr: oxy.meanHr,
      nsi: oxy.nsi
    };
  }

  /* ════════════════ AUTONOMIC CORROBORATION (ECGDex) ════════════════ */
  function autonomicCorroboration(night) {
    var ecg = ecgForNight(night);
    if (!ecg) return null;
    /* §∅ A PEER WHOSE END WAS NEVER MEASURED HAS NO WINDOW TO PLACE AN APNEA IN. `normalizeEcg` writes
       `endMs: null` when the export states neither `durationMin` nor `durationSec` (:138/:119), which
       is the absence `_overlapPct` refuses for this same peer (:227) and `_bestOverlap` calls a point
       (:201). The membership test below used to read that absence as an OPEN window, so every scored
       apnea of the night entered `apneas` and `corroboratedPct` was published over the whole night
       while the same peer's overlap share correctly read null — one peer, two answers to one question.
       A count over a window nobody measured is not a count, so the three fields below publish null
       with the reason beside them. The render already gates its sentence on `corroboratedPct != null`,
       so the refusal can never reach a card as a zero. */
    var endUnmeasured = ecg.endMs == null;
    // scored apneas (from all sessions) with absolute tMs that fall inside the ECG window
    var apneas = [];
    (night.sessions || []).forEach(function (s) {
      (s.events || []).forEach(function (ev) {
        if (ev.type === 'RE') return; // AHI events only
        var tMs = ev.tMs != null ? ev.tMs : s.t0Ms + (ev.timeSec || 0) * 1000;
        if (!endUnmeasured && ecg.t0Ms != null && tMs >= ecg.t0Ms - 60000 && tMs <= ecg.endMs + 60000) apneas.push(tMs);
      });
    });
    // DEEP-AUDIT-II §6.3 — each apnea is corroborated by a surge that is CONSUMED, so one surge can
    // corroborate exactly one apnea. This was a bare existence test (`surges.some(...)`), and the
    // window is 75 s wide ([-15, +60]), so a SINGLE surge satisfied every apnea inside it: five
    // clustered apneas and one surge reported matched=5, corroboratedPct=100 — independent
    // confirmation claimed from one piece of evidence counted five times.
    // Nearest-first, mirroring the sibling oxydex-fusion.js which already solves exactly this with a
    // usedSurge{} map. Sorting the apneas keeps the assignment order-independent.
    var matched = 0;
    var usedSurge = {};
    apneas
      .slice()
      .sort(function (a, b) {
        return a - b;
      })
      .forEach(function (aMs) {
        var bestI = -1,
          bestAbs = Infinity;
        for (var i = 0; i < ecg.surges.length; i++) {
          if (usedSurge[i]) continue;
          var d = (ecg.surges[i] - aMs) / 1000;
          if (d < -LEAD || d > TRAIL) continue;
          var a = Math.abs(d);
          if (a < bestAbs) {
            bestAbs = a;
            bestI = i;
          }
        }
        if (bestI >= 0) {
          usedSurge[bestI] = 1;
          matched++;
        }
      });
    var corroboratedPct = apneas.length ? +((matched / apneas.length) * 100).toFixed(0) : null;
    var plvDrop = ecg.plvBaseline != null && ecg.plvDuringSurges != null ? +(ecg.plvBaseline - ecg.plvDuringSurges).toFixed(3) : null;
    return {
      source: 'ECGDex',
      overlapPct: _overlapPct(_nightWindow(night), ecg),
      apneasInWindow: endUnmeasured ? null : apneas.length,
      surges: ecg.surges.length,
      matched: endUnmeasured ? null : matched,
      corroboratedPct: corroboratedPct,
      /* §∅ THE REASON IS WRITTEN WHERE THE ABSENCE IS MADE. `null` when the numbers above are
         published, so a key that is present can never come to mean "this failed". */
      apneasInWindowReason: endUnmeasured
        ? 'apnea window not measurable: the ECGDex export carried no duration, so the peer span has no measured end — its overlap share is null for the same reason'
        : null,
      cvhrIndex: ecg.cvhrIndex,
      cvhrEvents: ecg.cvhrEvents,
      estAHI: ecg.estAHI,
      estAHIband: ecg.estAHIband,
      riskCategory: ecg.riskCategory,
      rmssd: ecg.rmssd,
      sdnn: ecg.sdnn,
      hr: ecg.hr,
      ansAge: ecg.ansAge,
      respRateSd: ecg.respRateSd,
      respRateMedian: ecg.respRateMedian,
      plvBaseline: ecg.plvBaseline,
      plvDuringSurges: ecg.plvDuringSurges,
      plvDrop: plvDrop
    };
  }

  /* combined cross-node summary for render + export (null if no peer paired). */
  function crossNode(night) {
    var oxi = borrowedOximetry(night),
      aut = autonomicCorroboration(night);
    if (!oxi && !aut) return null;
    // real AHI↔ODI concordance from borrowed oximetry (when native SA2 absent)
    var ahi = night.metrics ? night.metrics.residualAHI : null,
      concordance = null,
      concNote = null;
    if (oxi && oxi.odi != null && ahi != null && oxi.overlapPct != null && oxi.overlapPct >= MIN_CONCORD_OVERLAP_PCT) {
      var ratio = oxi.odi > 0 ? ahi / oxi.odi : ahi > 0 ? Infinity : 1;
      if (ratio >= 0.7 && ratio <= 1.5) {
        concordance = 'concordant';
        concNote = 'scored apneas track the borrowed desaturations — coherent obstructive picture';
      } else if (ratio > 1.5) {
        concordance = 'ahi-led';
        concNote = 'AHI exceeds external ODI — events without deep desats (central / brief / well-oxygenated)';
      } else {
        concordance = 'odi-led';
        concNote = 'external desats exceed scored apneas — non-apneic hypoxemia or leak-masked scoring';
      }
    } else if (oxi && oxi.odi != null && ahi != null) {
      /* §∅ — the two numbers are real and the comparison is not. Say which, and say how much of the
         night the borrowed record actually covers, so a reader can tell "nothing shared" from a
         thinning overlap that is still being reported. */
      concNote = 'the borrowed oximetry night shares ' + (oxi.overlapPct != null ? oxi.overlapPct + ' % of' : 'no measured span with') + ' this night — too little overlap for an AHI ↔ ODI verdict';
    }
    return { oximetry: oxi, autonomic: aut, ahi: ahi, concordance: concordance, concordanceNote: concNote };
  }

  global.CpapCoimport = {
    LEAD: LEAD,
    TRAIL: TRAIL,
    detectNodeExport: detectNodeExport,
    normalizeOxy: normalizeOxy,
    normalizeEcg: normalizeEcg,
    ingest: ingest,
    reset: reset,
    peers: peers,
    oxyForNight: oxyForNight,
    ecgForNight: ecgForNight,
    borrowedOximetry: borrowedOximetry,
    autonomicCorroboration: autonomicCorroboration,
    crossNode: crossNode
  };
})(window);
