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
     describe the same hours. Below it there is no verdict, and `concordanceNote` says why.
     THE SAME LIMIT HOLDS FOR EACH BORROWED VALUE, through `_peerSpan`. A T90 or an RMSSD of other
     hours is no value of this night, so the tiles, the ECG block and the export all refuse it. */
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
  /* THE WHOLE TEXT IS THE TIME. A search for the first time in any text read `window 01:00 to 02:30`
     as a surge at 01:00, and `11:05 PM` as five past eleven in the morning. The text is a clock time,
     or a year-first date and a clock time, and any other text has no time. */
  var CI_TIME_TEXT = /^(?:(\d{4})([-/])(\d{2})\2(\d{2})(?:T|\s+))?(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(\s*(?:Z|[+-]\d{2}:?\d{2}))?$/;
  function _hmsToMs(startMs, t, prevMs) {
    if (startMs == null || !t) return null;
    var m = CI_TIME_TEXT.exec(String(t).trim());
    if (!m) return null;
    if (m[9] && !m[1]) return null; // a zone with no date is no form of the contract
    var hh = +m[5],
      mm = +m[6],
      ss = +(m[7] || 0), // absence-ok: a time of HH:MM names the start of its minute
      frac = m[8] ? +(m[8] + '00').slice(0, 3) : 0; // absence-ok: a time with no fraction names the start of its second
    // Clock Contract §2.7 — `Date.UTC` rolls 25:00 or 23:75 onto a later time that nobody wrote. The one
    // legal overflow is 24:00:00, the next midnight, as in `clock.js`; so this is no bare `hh > 23` test.
    if (hh > 24 || mm > 59 || ss > 59 || (hh === 24 && (mm || ss || frac))) return null;
    if (m[1]) {
      // The text states its own date, so nothing is rolled. The components stand as written (§2.2).
      var day = new Date(Date.UTC(+m[1], +m[3] - 1, +m[4]));
      if (day.getUTCFullYear() !== +m[1] || day.getUTCMonth() !== +m[3] - 1 || day.getUTCDate() !== +m[4]) return null; // no such calendar day
      return day.getTime() + ((hh * 60 + mm) * 60 + ss) * 1000 + frac;
    }
    var d = new Date(startMs);
    var ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm, ss, frac);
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
          /* The ODI of this node counts falls of 3 %, and the AHI verdict compares with that index.
             ODI-4 counts fewer falls of the same night, so it keeps its own name and never stands in
             for the ODI. */
          odi: n.odi3 && n.odi3.rate != null ? n.odi3.rate : null,
          odiBasis: n.odi3 && n.odi3.rate != null ? 'ODI-3' : null,
          odi4: n.odi4 && n.odi4.rate != null ? n.odi4.rate : null,
          hypoxicBurden: n.hypoxicBurden && n.hypoxicBurden.rate != null ? n.hypoxicBurden.rate : null,
          meanHr: s.meanHr != null ? s.meanHr : null,
          /* The node-export writes the block as `composite` (oxydex-dsp.js, the export builder);
             `comp` is the IN-MEMORY night's own name for it, which only an internally rehydrated
             night carries. Reading `comp` alone nulled the NSI of every real OxyDex export file.
             Read the export's key first, and keep the in-memory one so a night handed over
             without a round-trip still answers. */
          nsi: n.composite && n.composite.nsi != null ? n.composite.nsi : n.comp && n.comp.nsi != null ? n.comp.nsi : null,
          date: n.date || null
        };
      })
      .filter(function (x) {
        return x.t0Ms != null;
      });
  }

  /* The `ganglior.node-export` measurement map: `measurement.<id>.value`. It is the 2.1 home of the
     whole-record HRV summaries that the 2.0 shape published under `hrv.time`, and a 2.1 file carries
     no `hrv` block at all unless the node also exported its rich sections. */
  function _mv(json, id) {
    var m = json && json.measurement && json.measurement[id];
    return m && m.value != null ? m.value : null;
  }
  /* §∅ THE REASON IS WRITTEN WHERE THE ABSENCE IS MADE. A block the export never carried is not a
     measurement that failed, and a block the NODE withheld states its own reason — so answer with
     the node's `suppressedReason` when there is one, and with `not-in-node-export` when the block
     itself is missing. A value that IS published answers `null`, so a reason that is present can
     never come to mean "this was published". */
  function _absenceReason(block, published) {
    if (published) return null;
    if (block == null) return 'not-in-node-export';
    return block.suppressedReason != null ? block.suppressedReason : 'the block is present and the value is not';
  }
  /* A count that a file states, or null. The card prints it into HTML, so a text in the field is absent. */
  function _fileCount(v) {
    return typeof v === 'number' && isFinite(v) && v >= 0 ? v : null;
  }

  /* The hours that an index rests on, or null. An index over 0 h does not exist, so 0 is no basis. */
  function _fileHours(v) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
  }

  /* ECGDex export = single node-export object, in either the 2.0 or the 2.1 shape. */
  function normalizeEcg(json) {
    if (!json || Array.isArray(json)) return [];
    var rec = json.recording || {},
      t = (json.hrv && json.hrv.time) || {},
      ap = json.apnea || {},
      cr = json.cardiorespiratory || {},
      freq = (json.hrv && json.hrv.frequency) || {};
    var t0 = rec.startEpochMs != null ? rec.startEpochMs : json.startEpochMs != null ? json.startEpochMs : null;
    if (t0 == null) return [];
    /* ∅ A DURATION THE FILE CARRIED UNDER ANOTHER KEY IS NOT AN ABSENT DURATION. The 2.1 export states
       the span as `recording.durSec` and `recording.endEpochMs`; this line read only the 2.0
       `durationMin` / `durationSec`, so EVERY 2.1 file answered `endMs: null`, `autonomicCorroboration`
       refused the apnea window, and the refusal sentence said the export carried no duration while the
       file stated both. Precedence: an END the file states beats a duration we derive from it, and both
       beat nothing. `durKeys` records what the file actually carried, so the refusal can name it. */
    var durKeys = [];
    if (rec.endEpochMs != null) durKeys.push('recording.endEpochMs');
    if (rec.durationMin != null) durKeys.push('recording.durationMin');
    if (rec.durationSec != null) durKeys.push('recording.durationSec');
    if (rec.durSec != null) durKeys.push('recording.durSec');
    var endMs =
      rec.endEpochMs != null && rec.endEpochMs > t0
        ? rec.endEpochMs
        : rec.durationMin > 0
          ? t0 + rec.durationMin * 60000
          : rec.durationSec > 0
            ? t0 + rec.durationSec * 1000
            : rec.durSec > 0
              ? t0 + rec.durSec * 1000
              : null;
    var dur = endMs != null ? (endMs - t0) / 60000 : null;
    // autonomic-surge event times (absolute floating ms)
    var surges = [],
      surgesUntimed = 0,
      prev = null;
    if (Array.isArray(json.ganglior_events)) {
      json.ganglior_events.forEach(function (ev) {
        if (!ev || ev.impulse !== 'autonomic_surge') return;
        // A `tMs` that is text is not a time. The clock string answers for it, or the surge has no time.
        var ms = _num(ev.tMs) ? ev.tMs : _hmsToMs(t0, ev.t, prev);
        if (ms != null) {
          surges.push(ms);
          prev = ms;
        } else surgesUntimed++;
      });
    }
    var rrStats = freq.respRateEpochStats || (json.hrv && json.hrv.respRateEpochStats) || null;
    /* ∅ A WITHHELD SCREEN IS NOT A SCREEN THAT FOUND NOTHING. An ambulatory recording publishes
       `apnea: { reportable: false, suppressedReason: … , cvhrIndex: null }` and emits no
       `autonomic_surge` event, and a lean 2.1 export carries no `apnea` block at all. Both arrived
       here as zero surges, which `autonomicCorroboration` divided by the night's scored apneas and
       published as "0 % of 6 scored apneas" — a confident corroboration failure for a screen that
       never ran. The screen DEMONSTRABLY ran only when the file shows it: an `apnea` block that does
       not say `reportable: false`, or at least one surge event. */
    var surgeScreenRan = surges.length > 0 || surgesUntimed > 0 || (json.apnea != null && ap.reportable !== false);
    var surgeScreenReason = surgeScreenRan ? null : ap.suppressedReason != null ? ap.suppressedReason : json.apnea == null ? 'not-in-node-export' : 'surge-screen-state-unknown';
    return [
      {
        node: 'ECGDex',
        t0Ms: t0,
        endMs: endMs,
        durMin: dur,
        durKeys: durKeys,
        /* 2.0 `hrv.time` first, then the 2.1 `measurement` map — one value, two homes, never two
           spellings of one fact in the record below. */
        rmssd: t.rmssd != null ? t.rmssd : _mv(json, 'rmssd'),
        sdnn: t.sdnn != null ? t.sdnn : _mv(json, 'sdnn'),
        hr: t.hr != null ? t.hr : _mv(json, 'hr'),
        cvhrIndex: ap.cvhrIndex != null ? ap.cvhrIndex : null,
        cvhrEvents: _fileCount(ap.cvhrEvents),
        cvhrReason: _absenceReason(json.apnea, ap.cvhrIndex != null),
        surgesUntimed: surgesUntimed,
        /* How many of those events rest mainly on corrected beats. The key exists only when the export
           states a count, so an absent mark never reads as 0. */
        ...(_fileCount(ap.cvhrEventsOnCorrected) !== null ? { cvhrEventsOnCorrected: ap.cvhrEventsOnCorrected } : {}),
        /* The hours in use behind the index: its denominator, and not the length of the night. The key
           exists only when the export states it and the index is there. */
        ...(ap.cvhrIndex != null && _fileHours(ap.cvhrHours) !== null ? { cvhrHours: ap.cvhrHours } : {}),
        surgeScreenRan: surgeScreenRan,
        surgeScreenReason: surgeScreenReason,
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
        respRateReason: _absenceReason(json.hrv, !!(rrStats && rrStats.sd != null)),
        respRateMedian: rrStats && rrStats.median != null ? rrStats.median : freq.respRate != null ? freq.respRate : null,
        crcLink: cr.crcLink != null ? cr.crcLink : null,
        crcLinkReason: cr.crcLinkReason != null ? cr.crcLinkReason : null,
        plvBaseline: cr.plvBaseline != null ? cr.plvBaseline : null,
        plvDuringSurges: cr.plvDuringSurges != null ? cr.plvDuringSurges : null,
        plvReason: _absenceReason(json.cardiorespiratory, cr.plvBaseline != null && cr.plvDuringSurges != null),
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
    return Math.min(1, overlap / span) * 100; // not rounded: the limit compares this share, and `_peerSpan` rounds it
  }
  /* How the peer record stands against this night, and whether its values may be read as values of the
     night. ONE rule for both peers. `refusal` is null when the overlap reaches the limit, and that test
     reads the share BEFORE the round step: 9.5 % is below 10 %. A refused share is cut to one decimal,
     never rounded up, so the card cannot print the limit as the share that failed it. The two
     distances name a refused record in time: `startOffsetMin` from start to start, and `gapMin` for
     two measured spans that share no time (positive when the peer comes after the night). */
  function _peerSpan(night, p) {
    var nw = _nightWindow(night),
      share = _overlapPct(nw, p),
      below = share != null && share < MIN_CONCORD_OVERLAP_PCT,
      gap = null;
    if (nw && p.endMs != null && nw.b > nw.a) gap = p.t0Ms >= nw.b ? p.t0Ms - nw.b : p.endMs <= nw.a ? p.endMs - nw.a : null;
    return {
      overlapPct: share == null ? null : below ? Math.floor(share * 10) / 10 : Math.round(share),
      refusal: share == null ? 'peer-overlap-not-measured' : below ? 'peer-overlap-below-' + MIN_CONCORD_OVERLAP_PCT + '-pct' : null,
      peerStartMs: p.t0Ms,
      startOffsetMin: nw ? +((p.t0Ms - nw.a) / 60000).toFixed(1) : null,
      gapMin: gap == null ? null : +(gap / 60000).toFixed(1)
    };
  }
  /* A copy of the peer with each value absent; only what names the record in time stays. */
  function _withoutValues(p) {
    var out = {};
    Object.keys(p).forEach(function (k) {
      out[k] = k === 'node' || k === 't0Ms' || k === 'endMs' || k === 'durMin' || k === 'durKeys' || k === 'date' ? p[k] : null;
    });
    return out;
  }
  function oxyForNight(night) {
    return _bestOverlap(_nightWindow(night), PEERS.oxy);
  }
  function ecgForNight(night) {
    return _bestOverlap(_nightWindow(night), PEERS.ecg);
  }

  /* ════════════════ BORROWED OXIMETRY (OxyDex) ════════════════ */
  function borrowedOximetry(night) {
    /* ∅ THREE REFUSALS ARE NOT ONE FACT. `oximetryLane` refuses with `no-spo2-channel` (the EDF
       carries no SpO₂ channel at all), `oximeter-not-connected` (the lane exists and not one sample
       is valid) or `low-coverage` (the lane fell under the coverage floor). All three collapsed into
       `nativeAvailable: false`, and the card then said the AirSense has no oximeter — which is true
       of the first reason and wrong about the other two. Carry the session's OWN token through.
       `nativeReasons` holds the distinct tokens in session order, because a two-session night can
       refuse twice for two different reasons and one of them is not the night's answer. */
    var nativeOxi = false,
      nativeReasons = [];
    (night.sessions || []).forEach(function (s) {
      if (!s || !s.oximetry) return;
      if (s.oximetry.available) {
        nativeOxi = true;
        return;
      }
      var why = s.oximetry.reason != null ? s.oximetry.reason : 'lane-refused-without-a-reason';
      if (nativeReasons.indexOf(why) < 0) nativeReasons.push(why);
    });
    var oxy = oxyForNight(night);
    if (!oxy) return null;
    var span = _peerSpan(night, oxy);
    if (span.refusal) oxy = _withoutValues(oxy);
    return {
      source: 'OxyDex',
      date: oxy.date,
      overlapPct: span.overlapPct,
      peerStartMs: span.peerStartMs,
      startOffsetMin: span.startOffsetMin,
      gapMin: span.gapMin,
      valuesReason: span.refusal, // each value below is null for this one reason, or null when they are read
      nativeAvailable: nativeOxi, // if true, native SA2 wins; this is corroboration
      nativeReasons: nativeOxi ? [] : nativeReasons,
      odi: oxy.odi,
      odiBasis: oxy.odiBasis,
      odiReason: oxy.odi != null ? null : span.refusal || (oxy.odi4 != null ? 'peer-states-odi4-only' : 'peer-states-no-odi'),
      odi4: oxy.odi4,
      t90: oxy.t90,
      nadir: oxy.nadir,
      mean: oxy.meanSpo2,
      hypoxicBurden: oxy.hypoxicBurden,
      meanHr: oxy.meanHr,
      nsi: oxy.nsi
    };
  }

  /* ════════════════ AUTONOMIC CORROBORATION (ECGDex) ════════════════ */
  function _num(v) {
    return typeof v === 'number' && isFinite(v);
  }
  /* DEEP-AUDIT-II §6.3 — each apnea is corroborated by a surge that is CONSUMED, so one surge can
     corroborate exactly one apnea. This was a bare existence test (`surges.some(...)`), and the
     window is 75 s wide ([-15, +60]), so a SINGLE surge satisfied every apnea inside it: five
     clustered apneas and one surge reported matched=5, corroboratedPct=100 — independent
     confirmation claimed from one piece of evidence counted five times.
     Nearest-first, mirroring the sibling oxydex-fusion.js. The apneas come sorted, so the
     assignment does not depend on their order in the file. The real surges and each shifted copy of
     them take THIS function, so the chance level scores the statistic that the card shows. */
  function _matchSurges(apneas, surges) {
    var matched = 0,
      used = {};
    apneas.forEach(function (aMs) {
      var bestI = -1,
        bestAbs = Infinity;
      for (var i = 0; i < surges.length; i++) {
        if (used[i]) continue;
        var d = (surges[i] - aMs) / 1000;
        if (d < -LEAD || d > TRAIL) continue;
        if (Math.abs(d) < bestAbs) {
          bestAbs = Math.abs(d);
          bestI = i;
        }
      }
      if (bestI >= 0) {
        used[bestI] = 1;
        matched++;
      }
    });
    return matched;
  }
  /* The time that both records cover, as sorted spans that do not touch: each session with a measured
     end, cut to the ECG record. With no such session the night window stands in for them. */
  function _sharedSegments(night, ecg) {
    if (ecg.endMs == null) return [];
    var raw = (night.sessions || [])
      .filter(function (s) {
        return s && _num(s.t0Ms) && _num(s.endMs);
      })
      .map(function (s) {
        return [s.t0Ms, s.endMs];
      });
    var nw = _nightWindow(night);
    if (!raw.length && nw) raw.push([nw.a, nw.b]);
    var out = [];
    raw
      .map(function (r) {
        return [Math.max(r[0], ecg.t0Ms), Math.min(r[1], ecg.endMs)];
      })
      .filter(function (r) {
        return r[1] > r[0];
      })
      .sort(function (a, b) {
        return a[0] - b[0];
      })
      .forEach(function (r) {
        var last = out[out.length - 1];
        if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
        else out.push(r);
      });
    return out;
  }
  /* CHANCE LEVEL FROM SHIFTED SURGES. A 75 s gate and many surges match many apneas by accident, so a
     share alone corroborates nothing. The surges move as one block round the shared time, which keeps
     their number and their spacing, and each copy goes through the same matching. The Integrator tests
     its desaturation pairs in the same way (`integrator-dsp.js`, the surrogate null), and its rule
     holds here: p = (1 + copies that match as many) / (1 + copies), above chance only below 0.05.
     The shifts are fixed prime seconds, forward and back, so the same files give the same p. A shift
     that comes out below 90 s round the shared time leaves the surges inside the gate of their own
     apnea, so it is no chance copy. It is left out, and so is a shift that repeats another one. */
  var SHIFT_PRIMES_SEC = [
    307, 317, 331, 349, 367, 383, 401, 421, 439, 457, 479, 491, 509, 523, 547, 563, 587, 601, 619, 641, 659, 677, 691, 709, 727, 743, 761, 787, 809, 827, 853, 877, 887, 907, 929, 947, 967, 983, 997,
    1013
  ];
  var MIN_SHIFT_MS = 90000,
    CHANCE_ALPHA = 0.05;
  function _chanceTest(apneasIn, surgesIn, segs) {
    var byTime = function (a, b) {
      return a - b;
    };
    var apneas = apneasIn.slice().sort(byTime),
      total = 0,
      at = segs.map(function (g) {
        var from = total;
        total += g[1] - g[0];
        return from;
      });
    // a surge as its place on the shared time alone; one outside it could not be shifted, so it is not matched
    var place = [];
    surgesIn.forEach(function (t) {
      for (var j = 0; j < segs.length; j++)
        if (t >= segs[j][0] && t <= segs[j][1]) {
          place.push(at[j] + (t - segs[j][0]));
          return;
        }
    });
    var shifted = function (byMs) {
      return place
        .map(function (c) {
          var d = (c + byMs) % total;
          for (var m = segs.length - 1; m > 0 && d < at[m]; m--);
          return segs[m][0] + (d - at[m]);
        })
        .sort(byTime);
    };
    var out = { matched: 0, expected: null, p: null, shifts: 0 };
    if (!(total > 0)) return out;
    out.matched = _matchSurges(apneas, shifted(0));
    if (!apneas.length) return out;
    var seen = {},
      sum = 0,
      asMany = 0;
    SHIFT_PRIMES_SEC.forEach(function (sec) {
      [sec * 1000, -sec * 1000].forEach(function (s) {
        var by = ((s % total) + total) % total;
        if (seen[by] || Math.min(by, total - by) < MIN_SHIFT_MS) return;
        seen[by] = 1;
        var n = _matchSurges(apneas, shifted(by));
        out.shifts++;
        sum += n;
        if (n >= out.matched) asMany++;
      });
    });
    if (out.shifts) {
      out.expected = +(sum / out.shifts).toFixed(2);
      out.p = +((1 + asMany) / (1 + out.shifts)).toFixed(4);
    }
    return out;
  }
  function autonomicCorroboration(night) {
    var ecg = ecgForNight(night);
    if (!ecg) return null;
    var span = _peerSpan(night, ecg);
    if (span.refusal) {
      ecg = _withoutValues(ecg);
      ecg.surges = [];
      ecg.surgeScreenRan = false;
      ecg.surgeScreenReason = ecg.cvhrReason = ecg.respRateReason = ecg.plvReason = span.refusal;
    }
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
    /* ∅ AN APNEA WITH NO TIME IS IN NO WINDOW. The sum here read an absent offset as 0, so an untimed
       apnea sat at the session start and a surge there could corroborate it. The two refusal names
       are those of `_stampAt` in `cpapdex-fusion.js`, for the same two absent terms. */
    var apneas = [];
    var unplaced = 0,
      unplacedReasons = {};
    (night.sessions || []).forEach(function (s) {
      (s.events || []).forEach(function (ev) {
        if (ev.type === 'RE') return; // AHI events only
        var tMs = _num(ev.tMs) ? ev.tMs : _num(s.t0Ms) && _num(ev.timeSec) ? s.t0Ms + ev.timeSec * 1000 : null;
        if (tMs == null) {
          var why = _num(s.t0Ms) ? 'no-event-offset' : 'no-session-anchor';
          unplaced++;
          unplacedReasons[why] = (unplacedReasons[why] || 0) + 1; // absence-ok: tally — a reason not seen yet has counted no apnea
          return;
        }
        if (!endUnmeasured && ecg.t0Ms != null && tMs >= ecg.t0Ms - 60000 && tMs <= ecg.endMs + 60000) apneas.push(tMs);
      });
    });
    var chance = _chanceTest(apneas, ecg.surges, _sharedSegments(night, ecg));
    var matched = chance.matched;
    /* ∅ A SHARE NEEDS A NUMERATOR THAT WAS MEASURED. `matched` counts surges, and a withheld or
       absent surge screen supplies none — so the share is refused, with the node's own reason,
       instead of being published as a zero. */
    var screenRan = ecg.surgeScreenRan !== false;
    /* ∅ A SURGE WITH NO READABLE TIME IS IN NO WINDOW. When no surge has one, the screen ran and found
       surges, but none can be placed, so a share of 0 % would be a claim that nobody measured. */
    var untimed = ecg.surgesUntimed || 0, // absence-ok: a count — a peer with no such field refused no time
      noTimes = screenRan && untimed > 0 && !ecg.surges.length;
    var counted = !endUnmeasured && screenRan && !noTimes;
    /* Below chance the counts go out and the share does not: a share reads as support. */
    var aboveChance = counted && apneas.length ? matched > 0 && chance.p != null && chance.p < CHANCE_ALPHA : null;
    var corroboratedPct = aboveChance ? +((matched / apneas.length) * 100).toFixed(0) : null;
    /* A fall says something only on a night whose ECG shows a link. An export of before the chance level names none. */
    var plvDrop = ecg.crcLink === 'shown' && ecg.plvBaseline != null && ecg.plvDuringSurges != null ? +(ecg.plvBaseline - ecg.plvDuringSurges).toFixed(3) : null;
    var out = {
      source: 'ECGDex',
      overlapPct: span.overlapPct,
      peerStartMs: span.peerStartMs,
      startOffsetMin: span.startOffsetMin,
      gapMin: span.gapMin,
      valuesReason: span.refusal, // each borrowed value is null for this one reason, or null when they are read
      apneasInWindow: endUnmeasured || span.refusal ? null : apneas.length,
      surges: screenRan && !noTimes ? ecg.surges.length : null,
      surgesReason: noTimes ? 'no-surge-has-a-readable-time' : screenRan ? null : ecg.surgeScreenReason,
      matched: counted ? matched : null,
      matchedExpected: aboveChance == null ? null : chance.expected, // mean count of the shifted copies
      matchedP: aboveChance == null ? null : chance.p,
      matchedShifts: aboveChance == null ? null : chance.shifts,
      corroborationAsserted: aboveChance,
      corroboratedPct: corroboratedPct,
      corroboratedPctReason:
        corroboratedPct != null
          ? null
          : span.refusal
            ? (span.overlapPct == null ? 'the time that the ECGDex record shares with this night is not measured' : 'the ECGDex record shares ' + span.overlapPct + ' % of this night') +
              ', so none of its values is a value of this night'
            : aboveChance === false
              ? (1 / (1 + chance.shifts) >= CHANCE_ALPHA ? 'the shared time is too short for a chance level' : 'the count is not above chance') + ', so no share is asserted'
              : !screenRan
                ? 'the ECGDex autonomic-surge screen did not run, or the export does not state that it ran (' + ecg.surgeScreenReason + '), so a corroboration share has no numerator'
                : noTimes
                  ? 'none of the ' + untimed + ' autonomic surges in the ECGDex export has a readable time, so a corroboration share has no numerator'
                  : endUnmeasured
                    ? 'the shared apnea window is not measurable, so no share can be rated over it'
                    : unplaced
                      ? 'no device-scored apnea with a time falls inside the shared window, and ' +
                        unplaced +
                        ' had no time (' +
                        Object.keys(unplacedReasons).sort().join(', ') +
                        '), so the share has no denominator'
                      : 'no device-scored apnea falls inside the shared window, so the share has no denominator',
      /* §∅ THE REASON IS WRITTEN WHERE THE ABSENCE IS MADE. `null` when the numbers above are
         published, so a key that is present can never come to mean "this failed". */
      apneasInWindowReason:
        span.refusal && !endUnmeasured
          ? span.refusal
          : endUnmeasured
            ? 'apnea window not measurable: the ECGDex export states no usable end for the recording — ' +
              (ecg.durKeys && ecg.durKeys.length
                ? 'the span keys it carried (' + ecg.durKeys.join(', ') + ') did not give one'
                : 'it carried none of recording.endEpochMs, recording.durSec, recording.durationSec or recording.durationMin') +
              ' — so the peer span has no measured end, and its overlap share is null for the same reason'
            : null,
      cvhrIndex: ecg.cvhrIndex,
      cvhrEvents: ecg.cvhrEvents,
      ...(ecg.cvhrEventsOnCorrected != null ? { cvhrEventsOnCorrected: ecg.cvhrEventsOnCorrected } : {}),
      ...(ecg.cvhrHours != null ? { cvhrHours: ecg.cvhrHours } : {}),
      cvhrReason: ecg.cvhrReason != null ? ecg.cvhrReason : null,
      estAHI: ecg.estAHI,
      estAHIband: ecg.estAHIband,
      riskCategory: ecg.riskCategory,
      rmssd: ecg.rmssd,
      sdnn: ecg.sdnn,
      hr: ecg.hr,
      ansAge: ecg.ansAge,
      respRateSd: ecg.respRateSd,
      respRateReason: ecg.respRateReason != null ? ecg.respRateReason : null,
      respRateMedian: ecg.respRateMedian,
      plvBaseline: ecg.plvBaseline,
      plvDuringSurges: ecg.plvDuringSurges,
      plvDrop: plvDrop,
      plvReason:
        plvDrop != null
          ? null
          : ecg.plvReason != null
            ? ecg.plvReason
            : ecg.crcLink === 'shown'
              ? null
              : ecg.crcLink === 'not shown'
                ? 'the ECG shows no link between breath and heart rate above chance'
                : ecg.crcLinkReason != null
                  ? 'the ECG gives no chance level for the phase lock: ' + ecg.crcLinkReason
                  : 'the ECG export has no chance level for the phase lock'
    };
    /* Present only when an apnea had no time, as `tMsReason` is in the fusion writer, so the bytes of
       a fully timed night do not move. */
    if (unplaced) {
      out.apneasUnplaced = unplaced;
      out.apneasUnplacedReasons = unplacedReasons;
    }
    if (untimed) out.surgesUntimed = untimed;
    return out;
  }

  /* combined cross-node summary for render + export (null if no peer paired). */
  function crossNode(night) {
    var oxi = borrowedOximetry(night),
      aut = autonomicCorroboration(night);
    if (!oxi && !aut) return null;
    // real AHI↔ODI concordance from borrowed oximetry (when native SA2 absent)
    var ahi = night.metrics ? night.metrics.residualAHI : null,
      concordance = null,
      concNote = null,
      concReason = null;
    if (oxi && ahi != null) {
      concReason = oxi.odiReason;
      if (!concReason) {
        // CPAP-L3 — one verdict for the native and the borrowed pair. The peer export states no count.
        var v = global.CpapFusion.ahiOdiVerdict(ahi, oxi.odi, null);
        concordance = v.verdict;
        var offMask = global.CpapFusion.offMaskText(night.metrics);
        concNote = v.note + ' (borrowed oximetry)' + (offMask ? ' — ' + offMask : '');
      } else if (oxi.valuesReason)
        /* §∅ — the two numbers are real and the comparison is not. Say which, and say how much of the
           night the borrowed record actually covers, so a reader can tell "nothing shared" from a
           thinning overlap that is still being reported. */
        concNote = 'the borrowed oximetry night shares ' + (oxi.overlapPct != null ? oxi.overlapPct + ' % of' : 'no measured span with') + ' this night — too little overlap for an AHI ↔ ODI verdict';
      else if (oxi.odi4 != null) concNote = 'the borrowed record states ODI-4 only, and the AHI ↔ ODI verdict needs an ODI of 3 % falls';
      else concNote = 'the borrowed record states no ODI, so there is no AHI ↔ ODI verdict';
    }
    return { oximetry: oxi, autonomic: aut, ahi: ahi, concordance: concordance, concordanceNote: concNote, concordanceReason: concReason };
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
