/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   CPAPDex · FUSION — Ganglior events + node-export + cross-metrics + table
   (cpapdex-fusion.js)   — loaded after cpapdex-render.js, before cpapdex-app.js
   ────────────────────────────────────────────────────────────────────────
   Clones oxydex-fusion.js's role for CPAP:
     • cpapEvents(night)        → ganglior_events[]  (apnea/hypopnea/periodic_
                                   breathing/desat/large_leak), device-scored
                                   EVE apneas are the TOP apnea tier (§6 #4).
     • cpapBuildExport(night)   → schema.name:"ganglior.node-export"
     • cpapCrossMetrics(night)  → AHI↔ODI concordance + leak↔AHI ("treat the leak")
     • cpapFullMetricsTable(n)  → 6-col METRIC·VALUE·UNIT·NORMAL·STATUS·NOTES
                                   with evidence badges (CpapRegistry.evBadge).

   CLOCK CONTRACT: event `t` is a wall-clock "HH:MM:SS" string with NO date
   (the cross-node currency), reconstructed from startEpochMs's date rolling
   past midnight; each event ALSO carries absolute floating `tMs`. All clock
   read-back is getUTC* only (viewer-timezone-independent).

   FUSION GATE (R4): the apnea↔desat match window LEAD=15 / TRAIL=60 s is
   duplicated in oxydex-fusion.js + integrator-dsp.js and MUST stay identical.
   CPAPDex adds a SOURCE CLASS (device-scored) to this gate; it does NOT change
   the numbers. R7: conf = severity, sqi = leak-quality, kept on a SEPARATE axis.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var LEAD = 15,
    TRAIL = 60; // R4 — identical to oxydex-fusion.js / integrator-dsp.js
  var LARGE_LEAK_LPM = 24; // ResMed large-leak validity threshold (L/min)

  function _p2(n) {
    return (n < 10 ? '0' : '') + n;
  }
  /* "HH:MM:SS" wall-clock (no date) from floating tMs — getUTC* only */
  function fmtClockHMS(ms) {
    if (ms == null || !isFinite(ms)) return null;
    var d = new Date(ms);
    return _p2(d.getUTCHours()) + ':' + _p2(d.getUTCMinutes()) + ':' + _p2(d.getUTCSeconds());
  }
  function _esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /* ── conf per device-scored event (R7 — likelihood/severity, NOT quality) ──
   Device firmware already decided it's an event (it's scored airflow), so the
   floor is high; longer apneas score harder. central > obstructive weighting
   for clinical attention. sqi is the SEPARATE quality axis (session leak). */
  function _eventConf(type, durSec) {
    // UA = device-scored apnea the firmware could not type — still airflow the device scored,
    // so it carries an apnea-tier floor (below OA/CA, above RERA), NOT the 0.55 RERA default.
    var base = type === 'CA' ? 0.9 : type === 'OA' ? 0.85 : type === 'UA' ? 0.8 : type === 'H' ? 0.7 : 0.55;
    /* An event that states no duration earns no boost, which is the floor for its type and not a
       claim that the event lasted 0 s. The read is explicit because `durSec` is now `null` when the
       device stated nothing (cpapdex-edf.js parseTAL). */
    var durBoost = durSec != null && isFinite(durSec) ? Math.min(0.1, durSec / 300) : 0; // +0.1 max at ≥30 s
    return +Math.min(0.98, base + durBoost).toFixed(2);
  }
  function _impulseFor(type) {
    // 'UA' (untyped device-scored apnea) falls through to the 'apnea' impulse, same as OA/CA.
    return type === 'H' ? 'hypopnea' : type === 'RE' ? 'rera' : 'apnea';
  }
  function _classFor(type) {
    // 'UA' → 'unclassified' (an apnea whose obstructive/central character the device did not score);
    // must be explicit so it does NOT fall through to the 'rera' default.
    return type === 'OA' ? 'obstructive' : type === 'CA' ? 'central' : type === 'H' ? 'hypopnea' : type === 'UA' ? 'unclassified' : 'rera';
  }

  /* ════════════════════════════════════════════════════════════════════════
   EVENT EMISSION — one ganglior event per device-scored EVE event, plus CSL
   periodic-breathing spans, self-gated SA2 desats, and large-leak excursions.
   ════════════════════════════════════════════════════════════════════════ */
  /* ∅ A STAMP NEEDS AN ANCHOR AND AN OFFSET (Tern batch 238 F1, unit CEX-1). The former sum of
     `s.t0Ms` and the event offset in ms read a `null` anchor as 0 and an absent offset as 0, so a scored apnea of a session with no parsed start
     left this writer stamped 1970-01-01 and sorted ahead of every real event. `cpapdex-dsp.js`
     `_cpEventsInSpans` already refuses the same sum. This returns the stamp, or `null` with the
     name of the term that was absent, and the event carries that name as `tMsReason`. */
  function _fin(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function _stampAt(t0Ms, offsetSec) {
    if (!_fin(t0Ms)) return { tMs: null, reason: 'no-session-anchor' };
    if (!_fin(offsetSec)) return { tMs: null, reason: 'no-event-offset' };
    return { tMs: t0Ms + offsetSec * 1000, reason: null };
  }
  /* An event this writer could not place carries `t: null`, `tMs: null` and the reason. A placed
     event carries no `tMsReason` key, so the bytes of a fully placed export do not move. */
  function _stamped(ev, st) {
    if (st.tMs == null) ev.tMsReason = st.reason;
    return ev;
  }
  /* `nEventsUnplaced` of a session row: the count of the events this writer emitted for that
     session with `tMs: null`. It is a census of the list, so it is a number for every session, and
     0 says each event of the session took a stamp. */
  function _sessionUnplaced(s) {
    var ev = _sessionEvents(s),
      n = 0;
    for (var i = 0; i < ev.length; i++) if (ev[i].tMs == null) n++;
    return n;
  }
  function cpapEvents(night) {
    if (!night || !night.sessions) return [];
    var out = [];
    night.sessions.forEach(function (s) {
      var ev = _sessionEvents(s);
      for (var i = 0; i < ev.length; i++) out.push(ev[i]);
    });
    /* ∅ §6 — the former `(a.tMs || 0)` key read an event whose night carries no start as 1970-01-01, so it sorted ahead of
       every stamped one. CPAPDex carries no `clock.js` by design (CLAUDE.md §✅), so this node cannot
       rebuild a `t`-only stamp from `recording.startEpochMs` the way `DexClock.sortEventsByClock`
       does. An unplaceable event sorts LAST in arrival order instead, which states the absence
       rather than fabricating a time for it. */
    out.sort(function (a, b) {
      var ka = a && typeof a.tMs === 'number' && isFinite(a.tMs) ? a.tMs : null;
      var kb = b && typeof b.tMs === 'number' && isFinite(b.tMs) ? b.tMs : null;
      if (ka === null || kb === null) return ka === null && kb === null ? 0 : ka === null ? 1 : -1;
      return ka - kb;
    });
    return out;
  }
  function _sessionEvents(s) {
    var out = [];
    if (!s) return out;
    /* ∅ An unmeasured leak quality rides along as NULL, not as 1. `docs/EVENT-LEXICON.md` § already
       documents `sqi null` as a legal value on an emitted event, and `integrator-dsp.js:139`
       already reads it (`e.sqi == null ... ? 1`) to weight such an event NEUTRALLY. That is the
       fusion layer choosing not to penalise unknown quality — a different thing from CPAPDex
       asserting it measured a perfect mask seal when it measured nothing. */
    var sqi = s.sqi != null ? s.sqi : null;
    var sqi2 = sqi == null ? null : +sqi.toFixed(2);
    // ── device-scored apnea / hypopnea / RERA (TOP apnea tier) ──
    (s.events || []).forEach(function (ev) {
      var st = _fin(ev.tMs) ? { tMs: ev.tMs, reason: null } : _stampAt(s.t0Ms, ev.timeSec);
      out.push(
        _stamped(
          {
            t: fmtClockHMS(st.tMs),
            tMs: st.tMs,
            impulse: _impulseFor(ev.type),
            node: 'CPAPDex',
            conf: _eventConf(ev.type, ev.durSec),
            sqi: sqi2,
            /* ∅ `durSec` rides out as the absence it is. `|| 0` published a 0-second apnea for every
           event whose TAL carried no duration field, and a consumer cannot tell that 0 from a real
           one. */
            meta: { class: _classFor(ev.type), durSec: ev.durSec != null ? ev.durSec : null, source: 'device-scored' }
          },
          st
        )
      );
    });
    /* ── periodic breathing (CSL) — CPAP-L5: ONE EVENT PER SPAN, STAMPED AT ITS ONSET. One event per
       session carried the session start, and a consumer compares nodes by that stamp. Seconds the
       device scored with no onset have a length and no place, so they leave as one unplaced event. */
    var pbList = (s.pbSpans || []).slice();
    var pbLoose = s.pbSpans ? s.pbSecUnplaced : s.pbSec;
    if (pbLoose > 0) pbList.push({ onsetSec: null, durSec: pbLoose });
    pbList.forEach(function (sp) {
      var stPb = _stampAt(s.t0Ms, sp.onsetSec);
      out.push(
        _stamped(
          {
            t: fmtClockHMS(stPb.tMs),
            tMs: stPb.tMs,
            impulse: 'periodic_breathing',
            node: 'CPAPDex',
            conf: 0.8,
            sqi: sqi2,
            meta: {
              durSec: Math.round(sp.durSec),
              pct: s.metrics ? s.metrics.periodicBreathingPct : null,
              source: 'device-scored',
              ...(s.pbClockReason && sp.onsetSec != null ? { clockReason: s.pbClockReason } : {})
            }
          },
          stPb
        )
      );
    });
    // ── SA2 desats (only the ones NOT self-gated as artifact) ──
    var oxi = s.oximetry;
    if (oxi && oxi.available && oxi.events) {
      oxi.events.forEach(function (d) {
        if (d.artifact) return; // §4.4 — never emit a squeeze
        /* CPAP-L7 — the oximeter file's own start, and the ELAPSED second of the nadir. With no clock
           in that file the session start stands in, and the lane's `t0Reason` says so. An event that
           carries no `nadirSec` key at all is a hand-built 1 Hz one, whose index is its second. */
        var stD = _stampAt(oxi.t0Ms != null ? oxi.t0Ms : s.t0Ms, d.nadirSec !== undefined ? d.nadirSec : d.nadirIdx != null ? d.nadirIdx : d.startIdx);
        out.push(
          _stamped(
            {
              t: fmtClockHMS(stD.tMs),
              tMs: stD.tMs,
              impulse: 'desat_event',
              node: 'CPAPDex', // EVENT-LEXICON §1 canonical (was 'desat'; OXYDEX-...-FOLLOWUPS-II §1)
              /* A desat that states no depth earns no depth boost, which is the 0.5 floor and not a
             claim that it fell 0 %. `meta.depthPct` below carries the depth as written. */
              conf: +Math.min(0.95, 0.5 + (_fin(d.depth) ? d.depth / 20 : 0)).toFixed(2),
              sqi: d.sqi != null ? +d.sqi.toFixed(2) : sqi2,
              meta: { depthPct: d.depth, durSec: d.duration, nadir: d.nadir, source: 'sa2-oximeter', selfGated: false }
            },
            stD
          )
        );
      });
    }
    // ── large-leak excursion (context for other nodes; not an apnea) ──
    var m = s.metrics || {};
    /* ∅ #23217 finding 1, ruling #23229 text 1 — ONE EVENT PER SESSION, AT THE LONGEST RUN. The event
       stood at the session start, so a leak from 04:00 read as one at the start of therapy. A leak near
       the limit makes very many short runs, so the count of events stays one per session over 1 %,
       and the runs travel in `meta`. A session whose runs are unknown keeps its event, with `tMs: null`
       and the DSP's reason. `meta.pctSession` is the share of THE SESSION; `pctNight` named it wrongly. */
    if (m.largeLeakPct != null && m.largeLeakPct > 1) {
      var lr = Array.isArray(s.leakRuns) ? s.leakRuns : null;
      var longest = null,
        runSec = 0;
      for (var li = 0; lr && li < lr.length; li++) {
        runSec += lr[li].durSec;
        if (!longest || lr[li].durSec > longest.durSec) longest = lr[li];
      }
      var stL = _stampAt(s.t0Ms, longest ? longest.onsetSec : null);
      if (stL.reason === 'no-event-offset') stL = { tMs: null, reason: lr ? 'no-leak-run' : s.leakRunsReason || 'no-leak-runs' };
      out.push(
        _stamped(
          {
            t: fmtClockHMS(stL.tMs),
            tMs: stL.tMs,
            impulse: 'large_leak',
            node: 'CPAPDex',
            conf: +Math.min(0.95, m.largeLeakPct / 100 + 0.3).toFixed(2),
            sqi: sqi2,
            meta: {
              pctSession: m.largeLeakPct,
              nRuns: lr ? lr.length : null,
              runSec: lr ? +runSec.toFixed(3) : null,
              longestSec: longest ? longest.durSec : null,
              p95Lpm: m.p95Leak,
              maxLpm: m.maxLeak,
              thresholdLpm: LARGE_LEAK_LPM,
              source: 'leak-channel'
            }
          },
          stL
        )
      );
    }
    return out;
  }

  /* CPAP-L3 — A RATIO OF TWO NEAR-ZERO RATES IS NOISE. One desaturation in 8 h over an AHI of 0 read
     `odi-led` and warned of hypoxaemia; no event at all read "coherent obstructive picture". Both
     rates under 5 per hour (the least AHI that is called abnormal) is `both-low`, and fewer than 10
     events in all is `too-few-events`; neither is a warning. The counts are null when the caller has
     only the rates. The ratio compares two RATES and no stamp, so the note says "agree in rate". */
  var CONCORD_MIN_RATE = 5,
    CONCORD_MIN_EVENTS = 10;
  function ahiOdiVerdict(ahi, odi, nEvents) {
    if (ahi < CONCORD_MIN_RATE && odi < CONCORD_MIN_RATE) return { verdict: 'both-low', note: 'both indices are low; no pattern to compare' };
    if (nEvents != null && nEvents < CONCORD_MIN_EVENTS) return { verdict: 'too-few-events', note: 'only ' + nEvents + ' scored events and desaturations together; too few to compare the two rates' };
    var ratio = odi > 0 ? ahi / odi : Infinity;
    if (ratio >= 0.7 && ratio <= 1.5) return { verdict: 'concordant', note: 'scored apneas and desaturations agree in rate' };
    if (ratio > 1.5) return { verdict: 'ahi-led', note: 'AHI exceeds ODI — events without deep desats (central / brief / well-oxygenated)' };
    return { verdict: 'odi-led', note: 'desats exceed scored apneas — possible flow-limit / non-apneic hypoxemia, or a leak masking scoring' };
  }
  /* ════════════════════════════════════════════════════════════════════════
   CROSS-METRICS — AHI↔ODI concordance + leak↔AHI ("treat the leak")
   ════════════════════════════════════════════════════════════════════════ */
  function cpapCrossMetrics(night) {
    if (!night) return null;
    var nm = night.metrics || {};
    var ahi = nm.residualAHI;
    // POOL oximetry across sessions that had a live lane — pool the NUMERATOR and the DENOMINATOR,
    // never the rates. An unweighted mean of per-session ODIs lets a 40-minute nap count as much as a
    // 6-hour sleep: a real 6.38 h + 0.68 h night reported ODI 5.97 where the pooled truth is 3.68
    // (×1.62 overstated). residualAHI (nA / totHours) already pools correctly — this is the same
    // arithmetic, and t90 pools on valid SAMPLES because that is what its own denominator is.
    // DEEP-AUDIT §20.
    var oxiSessions = (night.sessions || []).filter(function (s) {
      return s.oximetry && s.oximetry.available;
    });
    var odi = null,
      t90 = null,
      nDesat = 0,
      oxiAvailable = oxiSessions.length > 0;
    if (oxiAvailable) {
      var desats = 0,
        oxiHours = 0,
        below90 = 0,
        validSamp = 0;
      oxiSessions.forEach(function (s) {
        var o = s.oximetry;
        if (o.desatCount != null && o.analyzedHours) {
          desats += o.desatCount;
          oxiHours += o.analyzedHours;
        }
        if (o.validSamples) {
          below90 += o.below90Samples || 0;
          validSamp += o.validSamples;
        }
      });
      nDesat = desats;
      if (oxiHours > 0) odi = +(desats / oxiHours).toFixed(2);
      if (validSamp > 0) t90 = +((below90 / validSamp) * 100).toFixed(2);
    }
    // AHI↔ODI concordance: do scored apneas line up with desats?
    var concordance = null,
      concordanceNote = null;
    if (oxiAvailable && ahi != null && odi != null) {
      var nScored = null;
      (night.sessions || []).forEach(function (s) {
        if (s._pool && s._pool.eveObserved && s._pool.nApnea != null) nScored = nScored == null ? s._pool.nApnea : nScored + s._pool.nApnea;
      });
      var v = ahiOdiVerdict(ahi, odi, nScored == null ? null : nScored + nDesat);
      concordance = v.verdict;
      concordanceNote = v.note + (offMaskText(nm) ? ' — ' + offMaskText(nm) : '');
    } else if (!oxiAvailable) {
      concordanceNote = 'no oximeter this night — AHI stands on the airflow scoring alone';
    } else if (ahi == null) {
      /* ∅ A3 — the HALF-ABSENT pair read as a blank. An oximeter answered and the airflow
         scoring did not, and the frame published a null concordance with no word about which
         side was missing. A reader then cannot tell this night from a night with no oximeter.
         The node's own reason travels when it has one (`residualAHIReason`, CX-1). */
      concordanceNote = 'oximetry answered and the airflow scoring did not' + (nm.residualAHIReason ? ' (' + nm.residualAHIReason + ')' : '') + ' — the desaturation lane stands alone';
    } else if (odi == null) {
      concordanceNote = 'the oximeter carried no desaturation rate this night — AHI stands alone';
    }
    // leak↔AHI: does residual AHI rise when leak is high → "treat the leak"
    var leakImpact = null,
      leakNote = null;
    var largeLeak = nm.largeLeakPct;
    if (largeLeak != null && ahi != null) {
      if (largeLeak > 10 && ahi >= 5) {
        leakImpact = 'leak-confounded';
        leakNote = 'high leak + elevated residual AHI — the leak likely corrupts scoring; treat the seal before titrating pressure';
      } else if (largeLeak > 10) {
        leakImpact = 'leak-high-ahi-ok';
        leakNote = 'high leak, so the low residual AHI is also in doubt — a large leak can hide events from the device';
      } else {
        leakImpact = 'leak-ok';
        leakNote = 'leak within validity threshold — AHI is trustworthy';
      }
    }
    return {
      ahi: ahi,
      odi: odi,
      t90: t90,
      oximetryAvailable: oxiAvailable,
      concordance: concordance,
      concordanceNote: concordanceNote,
      leakImpact: leakImpact,
      leakNote: leakNote,
      largeLeakPct: largeLeak
    };
  }

  /* ════════════════════════════════════════════════════════════════════════
   NODE EXPORT — schema.name:"ganglior.node-export"
   ════════════════════════════════════════════════════════════════════════ */
  /* The same resolution `cpapdex-dsp.js buildLongitudinal`, `cpapdex-cross.js` and
     `cpapdex-render.js` use, so the export and the deep table never disagree with the KPI above
     them. A real night's usage is its POOLED MASK-ON figure, null when a session went unmeasured.
     A back-compat `{therapyHours}` stub holds no metrics block, and its figure comes from
     `buildSession`, where `durMin` is mask-on already. `night.therapyHours` on a real night sums
     WALL spans, so it is the recording envelope and belongs under a recording label only. Row
     `2026-11-07-the-cpap-usage-kpi-draws-the-recording-envelope-under-the-mask-on-label`. */
  function _usageH(n) {
    if (!n) return null;
    if (n.metrics) return n.metrics.usageHours != null ? n.metrics.usageHours : null;
    /* ∅ CQX-1 F2 — `buildNight` states which quantity `therapyHours` sums, and anything but
       mask-on leaves this reader. A stub states no basis and keeps the reading the note above
       defends. */
    if (n.therapyHoursBasis && n.therapyHoursBasis !== 'mask-on') return null;
    return n.therapyHours != null ? n.therapyHours : null;
  }

  /* A session read a record when its `recordsRead` is above 0. A session with no stated count
     (a back-compat stub) counts as read, because absence of the field is not a count of 0. */
  function _readSessionCount(night) {
    return (night.sessions || []).filter(function (s) {
      return !s || s.recordsRead == null || s.recordsRead > 0;
    }).length;
  }

  /* THE SESSIONS OF A NIGHT ARE ITS RECORDED STRETCHES. `durationMin` runs from the first start to the
     last end, so two hours between two sessions read as recorded, and the Integrator counted them as
     time that two records share. The block is there only when a night has a hole between sessions. A
     session with no end goes in as a start with no length, and one with no start as `nRefused`. */
  function _sessionCoverage(night) {
    if (typeof DexExport === 'undefined' || !DexExport || !DexExport.coverageFromSegments) return null;
    var segs = (night.sessions || []).map(function (s) {
      return { startMs: s.t0Ms, endMs: s.endMs };
    });
    return segs.length > 1 ? DexExport.coverageFromSegments(segs, { source: 'therapy-sessions' }) : null;
  }
  /* HOW THE NIGHT ENDED (`recording.ending`, #29209). The part that started last gives the state. The block
     moves no number. A part with no statement, such as a night that an older version stored, is unknown. */
  function _ending(s) {
    return (s && s.ending) || { state: 'unknown', reason: null, basis: null };
  }
  function _nightEnding(night) {
    var parts = night.sessions || [];
    // a part with no start can be the last one, so a night of more parts than one has no known end
    var placed = parts.every(function (s) {
      return typeof s.t0Ms === 'number' && isFinite(s.t0Ms);
    });
    if (parts.length > 1 && !placed) return _ending(null);
    return _ending(
      parts.reduce(function (last, s) {
        return !last || s.t0Ms > last.t0Ms ? s : last;
      }, null)
    );
  }
  function cpapBuildExport(night, opts) {
    if (!night) return null;
    // RICH ONLY: a caller that does not ask gets the same bytes as before the key existed.
    var rich = !!(opts && opts.rich);
    var sq = rich ? global.CpapDsp.signalQuality(night) : null;
    var events = cpapEvents(night);
    var cross = cpapCrossMetrics(night);
    var D = global.CpapDsp;
    var usageH = _usageH(night);
    var seal = D.nightSealScore(night);
    return {
      // P8/kernel: stamp THIS build's physiology-kernel hash so the Integrator's
      // kernel audit can detect a CPAPDex built against a different rulebook.
      kernel: global.DexKernel ? { version: global.DexKernel.VERSION, hash: global.DexKernel.HASH } : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'CPAPDex',
        nodeVersion: '1.0',
        generated: new Date().toISOString(),
        provenance: global.GangliorProvenance ? global.GangliorProvenance.stamp() : null, // R1
        doc: 'Single-signal PAP-therapy analyzer export. All metrics computed in-browser from the AirSense EDF set only (nothing leaves the device). Device-scored EVE/CSL events are the top apnea tier. SA2 oximetry is a self-gated QC lane — artifact desats are excluded and never emitted. null = not present/computed at this quality. Event `t` is wall-clock HH:MM:SS (no date); `tMs` is absolute floating ms.',
        units: { pressure: 'cmH2O', leak: 'L/min', ahi: '/hr', odi: '/hr', respRate: '/min', tidVol: 'L', minVent: 'L/min', spo2: '%', pulse: 'bpm', time: 'min', conf: '0..1', sqi: '0..1' }
      },
      recording: {
        source: 'ResMed AirSense 11 (EDF set)',
        // EXPORT-IDENTITY §2.1 / -FOLLOWUPS-II §1: identity-free contentId (signal-frame.js bundled into
        // CPAPDex). The raw 25 Hz flow is not retained on `night`, so this folds the per-session structural
        // signature (floating t0Ms / durations / usage / EDF record counts / mode) + the night anchor —
        // deterministic, identity-free (source is a generic device family, no serial), single-sourced here
        // (both cpapdex-app.js exportNight + headless CPAPDex.compute reach this builder; the multi-night
        // wrapper maps it per night, so each night element carries its own contentId).
        /* ∅ A frame is usable only when a session read a record. A session that read 0 records
           measured nothing, so a night of such sessions has no frame to identify, and
           `computeContentId` answers null over `usable: false`. A session that does not state its
           record count (a back-compat stub) keeps the old frame. Row
           `2026-12-02-cpapdex-export-claims-a-usable-frame-for-a-night-with-no-record`. */
        contentId:
          typeof SignalFrame !== 'undefined' && SignalFrame && SignalFrame.computeContentId && (night.sessions || []).length
            ? SignalFrame.computeContentId({
                signalType: 'flow',
                kind: 'samples',
                samples: (night.sessions || []).map(function (s) {
                  return { t: s.t0Ms, dur: s.durMin, usage: s.usageHours, rec: s.recordsRead, num: s.numRecords, mode: s.mode };
                }),
                t0Ms: night.t0Ms != null ? night.t0Ms : null,
                usable: _readSessionCount(night) > 0,
                reason: _readSessionCount(night) > 0 ? null : 'no session read a record'
              })
            : null,
        startEpochMs: night.t0Ms, // floating t0Ms (first session)
        /* CPAP-CLOCK-CONSUMER §4: which clock these stamps are on. Always written: a night with no
           companion states rung "none" and its reason, so a reader never takes the device clock for
           real time by default. Each tMs / t below stays on the device clock on every rung: this export
           declares the shift and does not apply it. On rung 1 or 2 the consumer adds `shiftMs` one time. */
        clockAlignment: night.clockAlignment || (D && D.nightClockAlignment ? D.nightClockAlignment(night.sessions) : null),
        // Declare the recording's WALL-CLOCK SPAN so the Integrator can place a window on this leg even
        // when the night scored ZERO events. NODE-EXPORT-RECORDING-DURATION brief: without a duration key,
        // integrator-dsp adaptEnvelopeNode derives endMs from the last event only, so an EVENT-SPARSE CPAP
        // night (e.g. a 2-min mask-on session with no scored apnea/leak) collapsed to a zero-length window
        // and was EXCLUDED from the fold — the machine's own therapy/AHI data silently dropped out. `durSec`
        // is the key the adapter already honors (as for ECGDex/MotionDex/OxyDex). Span = first session start
        // → LAST session end (max t0Ms + durMin), NOT therapyHours (mask-on usage understates the span).
        durSec: (function () {
          var ss = night.sessions || [];
          if (night.t0Ms == null || !ss.length) return null;
          var end = null;
          for (var i = 0; i < ss.length; i++) {
            if (ss[i].t0Ms != null && ss[i].durMin != null) {
              var e = ss[i].t0Ms + ss[i].durMin * 60000;
              if (end == null || e > end) end = e;
            }
          }
          return end != null ? (end - night.t0Ms) / 1000 : null;
        })(),
        dateAnchorMs: night.dateAnchorMs,
        offsetMin: null, // EDF carries no zone
        therapyHours: night.therapyHours,
        /* ∅ Counts the sessions that read a record. `sessions` below still lists every session,
           and an empty one shows `recordsRead: 0` there. */
        sessionCount: (night.sessions || []).length ? _readSessionCount(night) : night.nSessions,
        sessions: (night.sessions || []).map(function (s, i) {
          return {
            idx: i,
            startEpochMs: s.t0Ms,
            durMin: s.durMin,
            usageHours: s.usageHours,
            mode: s.mode,
            truncated: s.truncated,
            ending: _ending(s),
            recordsRead: s.recordsRead,
            numRecords: s.numRecords,
            // The two counts above are those of one file. A partial session names the file that is cut.
            ...(s.truncated && s.cutFile ? { cutFile: s.cutFile } : {}),
            /* ∅ CEX-1 — the count of this session's events that left with `tMs: null`. */
            nEventsUnplaced: _sessionUnplaced(s),
            oximeter: s.oximetry && s.oximetry.available ? 'connected' : s.oximetry ? s.oximetry.reason : 'absent'
          };
        }),
        ...(function (cov) {
          return cov ? { coverage: cov } : {};
        })(_sessionCoverage(night)),
        ending: _nightEnding(night),
        offMaskGaps: (night.offMaskGaps || []).map(function (g) {
          return { afterSession: g.afterIdx, gapMin: g.gapMin };
        }),
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────
           One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
           carries the field list and the null discipline). An AirSense EDF set carries the machine's own clock and no host
           stamp column, so this node reports `device-only` and no rate.
           Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
           nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
           load-order bug and the export-parity group reds on it rather than letting it pass. */
        timing: typeof DexExport !== 'undefined' && DexExport && DexExport.timingBlock ? DexExport.timingBlock({}) : null
      },
      metrics: night.metrics || null,
      /* INTEGRATOR-COMPARATORS A1 — the per-minute breathing rate of every session, on the device clock.
         An empty list means that no minute held a finite mask-on sample. */
      timeseries: {
        doc: 'respRate: one median per minute of mask-on time, from the breathing-rate lane that the device wrote. n of `of` samples.',
        respRateEpochSec: 60,
        respRate: [].concat.apply(
          [],
          (night.sessions || []).map(function (s) {
            return s.respRateSeries || [];
          })
        ),
        /* INTEGRATOR-COMPARATORS A2 — the pulse of the oximeter on the machine, minute by minute. An empty
           list means that no oximeter gave a pulse. */
        pulseDoc: 'pulse: one mean per minute, from the oximeter on the machine, over the samples in the pulse band. n of `of` samples.',
        pulseEpochSec: 60,
        pulseStat: 'mean-rate',
        pulse: [].concat.apply(
          [],
          (night.sessions || []).map(function (s) {
            return s.pulseSeries || [];
          })
        )
      },
      crossMetrics: cross,
      oximetry: (night.sessions || []).map(function (s, i) {
        var o = s.oximetry || {};
        return {
          session: i,
          available: !!o.available,
          reason: o.reason || null,
          coverage: o.coverage != null ? o.coverage : null,
          odi: o.odi != null ? o.odi : null,
          t90Pct: o.t90Pct != null ? o.t90Pct : null,
          spo2Nadir: o.spo2Nadir != null ? o.spo2Nadir : null,
          spo2Mean: o.spo2Mean != null ? o.spo2Mean : null,
          desatCount: o.desatCount != null ? o.desatCount : null,
          artifactCount: o.artifactCount != null ? o.artifactCount : null,
          // DESAT-SIDES — the events that the two-sides rule removed. `desatCount` is lower by this count.
          levelChangeCount: o.levelChangeCount != null ? o.levelChangeCount : null,
          /* ∅ A2 — `selfGate: 'active'` was a LITERAL here, so every exported session claimed a
             perfusion self-gate that ran, including a session with no oximetry at all and a
             session whose device wrote no Pulse channel. The node already measures the fact
             (`pulseLane`, cpapdex-dsp.js:1060), and that field never reached the frame. The
             consumer's own warning there — do not read `artifactCount: 0` as "no artifacts" when
             the lane is absent — needs exactly this token to be readable. */
          pulseLane: o.pulseLane || null,
          // CPAP-L7 — written only when a time fact did NOT come from the oximeter's own file.
          ...(o.t0Reason ? { t0Reason: o.t0Reason } : {}),
          ...(o.spanBasis === 'therapy-file' ? { spanBasis: o.spanBasis } : {}),
          // With no pulse the fall rate alone judged the events (Tern #24935). A lane that names no state is 'ungated'.
          selfGate: !o.available ? null : o.pulseLane === 'present' ? 'active' : o.pulseLane === 'absent' ? 'fall-rate-only' : 'ungated'
        };
      }),
      quality: {
        /* ∅ The night's quality is the mean over the sessions that were ASSESSED. Counting an
           unassessable session as 1 let a night with no leak channel at all report a perfect seal;
           it also silently diluted a genuinely leaky night toward 1. If nothing was assessable the
           night's sqi is null, and `sqiSessions` publishes the basis either way. */
        sqi: seal.value == null ? null : +seal.value.toFixed(3),
        sqiSessions: seal.sessions,
        sqiBasis:
          'leak-quality (1 − largeLeakFraction) — R7 separate from conf; mean over ASSESSED sessions only, ' +
          (seal.sessions > 1 && !seal.weighted ? 'not weighted: a session carries no leak sample count' : 'weighted by their mask-on leak samples'),
        /* §∅ · hunt-record R-8 — "usage" is the MASK-ON figure, so this flag graded the wrong
           quantity. `night.therapyHours` sums wall spans, so a night that recorded 6 h and wore the
           mask for 1.5 h answered `false`. The flag also answered `false` when the DSP measured no
           mask-on time at all, which manufactures a determinate answer out of an absence. It now
           reads the resolver above, and it answers `null` when that figure is absent. */
        lowUsage: usageH == null ? null : usageH < 2,
        // EDF-1: scored events of a set with no therapy record. Written only when the night has one.
        ...(night.eventOnlySets && night.eventOnlySets.sets > 0 ? { eventOnlySets: night.eventOnlySets } : {}),
        truncatedSessions: (night.sessions || []).filter(function (s) {
          return s.truncated;
        }).length
      },
      ...(rich ? { signalQuality: sq, ...(sq ? {} : { signalQualityReason: global.CpapDsp.SQ_NO_CENSUS }) } : {}),
      ganglior_events: events,
      crossNode: global.CpapCoimport
        ? (function () {
            var cn = global.CpapCoimport.crossNode(night);
            if (!cn) return null;
            // DESCRIPTIVE only — borrowed peer data is source-attributed and NEVER
            // re-emitted as CPAPDex ganglior_events, so the Integrator (which ingests
            // OxyDex/ECGDex directly) does not double-count.
            return {
              doc: 'Optional corroboration from peer node-exports the user dropped in. Source-attributed; not part of CPAPDex ganglior_events.',
              borrowedOximetry: cn.oximetry || null,
              autonomicCorroboration: cn.autonomic || null,
              ahiOdiConcordance: cn.concordance || null,
              ahiOdiNote: cn.concordanceNote || null,
              ahiOdiReason: cn.concordanceReason || null
            };
          })()
        : null,
      reserved: {
        doc: 'Slots awaiting Integrator fusion; null until paired.',
        ahiOdiConcordance: cross ? cross.concordance : null,
        oximetrySource: 'CPAPDex-SA2 (peer of O2Ring)',
        apneaAuthority: 'device-scored (top tier)'
      },
      fmtVersion: D ? 'CpapDsp' : null
    };
  }

  /* ════════════════════════════════════════════════════════════════════════
   MULTI-NIGHT NODE EXPORT — ≥3 nights wrapped in a ganglior.crossnight v1.0
   aggregate header (CPAPDEX-PHASE9-FOLLOWUPS-IV §2). cpapdex-app.js exportNight
   DELEGATES here so the gate exercises the SAME builder the app runs (retiring
   the -III in-test reconstruction + source-pin). Globals (DexKernel /
   GangliorProvenance / CPAPCross) read at CALL time, as exportNight did; the
   app guard (chrono.length>=3 && CPAPCross && CrossNightEnvelope) still fronts it.
   ════════════════════════════════════════════════════════════════════════ */
  /* The app gives `nowMs`, the floating computer time. A night dated after it stays in `nights` and leaves
     the cross-night means, as it leaves the 30-day tiles; `crossNight.futureNights` counts those nights.
     The key is there only where a night left, and a call with no `nowMs` compares nothing. */
  /* A realm with no `cpapdex-cross.js`, or fewer than 3 nights, gives `crossNight: null`. Where nights
     from the future leave fewer than 3, the block stays for its `futureNights` count, over no night, so
     each mean in it is null. `opts` goes to the export of each night. */
  function cpapBuildMultiNightExport(chrono, nowMs, opts) {
    if (!chrono || !chrono.length) return null;
    var D = global.CpapDsp,
      dated = D && D.withoutFutureNights ? D.withoutFutureNights(chrono, nowMs) : chrono,
      crossNight = global.CPAPCross && chrono.length >= 3 ? global.CPAPCross.crossNightBlock(dated.length >= 3 ? dated : []) : null;
    if (crossNight && dated.length < chrono.length) crossNight.futureNights = chrono.length - dated.length;
    return {
      kernel: global.DexKernel ? { version: global.DexKernel.VERSION, hash: global.DexKernel.HASH } : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'CPAPDex',
        nodeVersion: '1.0',
        multiNight: true,
        generated: new Date().toISOString(),
        provenance: global.GangliorProvenance ? global.GangliorProvenance.stamp() : null,
        doc: 'Array of per-night CPAPDex node-exports (each unchanged) + a ganglior.crossnight v1.0 aggregate header.'
      },
      generated: new Date().toISOString(),
      nightCount: chrono.length,
      crossNight: crossNight,
      nights: chrono.map(function (n) {
        return cpapBuildExport(n, opts);
      })
    };
  }

  // Which sessions gave a value of the night: k of n. No text for a night with one session.
  function sessionSpan(k, n) {
    return n < 2 || !k ? '' : k === n ? 'pooled over ' + n + ' sessions' : 'from ' + k + ' of ' + n + ' sessions';
  }

  /* The SpO₂ values of one night over each session with a live oximetry lane. Each value has the text
     that states its sessions: none for a night with one session, else "pooled over" or "from k of n". */
  function poolSpo2(sessions) {
    var lanes = (sessions || [])
      .filter(function (s) {
        return s.oximetry && s.oximetry.available;
      })
      .map(function (s) {
        return s.oximetry;
      });
    var n = lanes.length;
    function num(v) {
      return typeof v === 'number' && isFinite(v);
    }
    function out(v, k) {
      var t = sessionSpan(k, n);
      return { v: v, span: t ? ' · ' + t : '' };
    }
    function having(key) {
      return lanes.filter(function (o) {
        return num(o[key]);
      });
    }
    function total(key) {
      var have = having(key);
      return out(
        have.length
          ? have.reduce(function (a, o) {
              return a + o[key];
            }, 0)
          : null,
        have.length
      );
    }
    var nadirs = having('spo2Nadir').map(function (o) {
      return o.spo2Nadir;
    });
    // One mean needs no weight. Two or more need the count of valid samples of each session.
    var means = having('spo2Mean');
    if (means.length > 1)
      means = means.filter(function (o) {
        return num(o.validSamples) && o.validSamples > 0;
      });
    var mean = null;
    if (means.length === 1) mean = means[0].spo2Mean;
    else if (means.length) {
      var w = 0,
        ws = 0;
      means.forEach(function (o) {
        w += o.validSamples;
        ws += o.validSamples * o.spo2Mean;
      });
      mean = ws / w;
    }
    return {
      n: n,
      nadir: out(nadirs.length ? Math.min.apply(null, nadirs) : null, nadirs.length),
      mean: out(mean, means.length),
      artifacts: total('artifactCount'),
      levels: total('levelChangeCount')
    };
  }

  /* ════════════════════════════════════════════════════════════════════════
   FULL METRICS TABLE — 6 columns, evidence badge leads the metric-name cell
   ════════════════════════════════════════════════════════════════════════ */
  /* Board #26395 — the events off the mask, in words, for each place that prints the AHI. An index
     of 0 keeps its value when the device scored events off the mask, so the count stands beside it. A
     RERA is never in the AHI, so it has its own count. An older export carries the total alone. */
  function offMaskText(nm) {
    var tot = nm && nm.nEventsOffMaskOn;
    if (tot == null || !isFinite(tot) || !(tot > 0)) return '';
    var a = nm.nAhiOffMaskOn,
      r = nm.nReraOffMaskOn;
    if (a == null || r == null || a + r !== tot) return tot + ' scored event' + (tot === 1 ? '' : 's') + ' off the mask, not in the index';
    var parts = [];
    if (a > 0) parts.push(a + ' apnea or hypopnea event' + (a === 1 ? '' : 's'));
    if (r > 0) parts.push(r + ' RERA');
    return parts.join(' and ') + ' off the mask, not in the index';
  }

  /* The one band table lives in the registry: the same cut grades this table, the hero and the tiles. */
  function _band(id, val) {
    var R = global.CpapRegistry,
      b = R && R.bandOf ? R.bandOf(id, val) : 'neutral';
    return b === 'neutral' ? '' : b;
  }
  function _bandRange(id) {
    var R = global.CpapRegistry;
    return (R && R.normalOf && R.normalOf(id)) || '—';
  }
  function _bandFmt(id, v, dec) {
    var R = global.CpapRegistry;
    return R && R.fmtBand ? R.fmtBand(id, v, dec) : _fmt(v, dec);
  }
  function _fmt(v, dec) {
    if (v == null || v === '' || (typeof v === 'number' && !isFinite(v))) return '—';
    if (typeof v === 'number') return dec != null ? (+v).toFixed(dec) : String(v);
    return String(v);
  }
  /* The sentence of a reason token has one body, in cpapdex-render.js, which loads after this file. So
     it is read at the call. A page that carries no render module gets the token. */
  function _reasonText(token) {
    var R = global.CpapRender;
    return R && R.reasonText ? R.reasonText(token) : String(token);
  }
  function cpapFullMetricsTable(night) {
    if (!night) return '';
    var nm = night.metrics || {};
    var usageH = _usageH(night);
    var s0 = (night.sessions && night.sessions[0]) || {};
    var m = s0.metrics || {};
    var cross = cpapCrossMetrics(night);
    var rows = [];
    var sec = function (t) {
      rows.push({ sec: t });
    };
    // id is the registry id so evBadge resolves the evidence dot
    var r = function (id, label, v, unit, normal, st, note) {
      rows.push({ id: id, m: label, v: v, u: unit || '', nm: normal || '—', st: st || '', note: note || '' });
    };

    sec('Recording');
    r(null, 'Source', 'ResMed AirSense 11 (EDF)', '', '—', '', 'BRP 25 Hz · PLD 0.5 Hz · SA2 1 Hz · EVE/CSL annotations');
    r(null, 'Night start', global.CpapDsp ? global.CpapDsp.fmtDateTime(night.t0Ms) : night.t0Ms, '', '—', '', 'Floating wall-clock (viewer-tz-independent)');
    r(null, 'Sessions', night.nSessions, '', '—', '', night.offMaskGaps && night.offMaskGaps.length ? night.offMaskGaps.length + ' off-mask gap(s)' : 'single session');
    /* §∅ · hunt-record R-8 — this row wears the `usageHours` badge, whose registry citation reads
       "Total mask-on hours (pressure > 0)", and the row's own note repeated that claim. It drew
       `night.therapyHours`, which sums the sessions' WALL spans, so it published the recording
       ENVELOPE under a mask-on label. Mask-on time never exceeds that envelope, so an off-mask night
       read ok against the ≥ 4 h CMS adherence grade that only mask-on hours can earn. The row now
       draws and grades the resolver's figure, and the row below it states the envelope in every
       case. When no mask-on figure exists the value refuses, and the note carries the DSP's own
       reason token rather than a borrowed one. `cpapdex-render.js` ships this shape on the live KPI,
       and the `durSec` comment above states the same distinction. */
    r(
      'usageHours',
      'Usage Hours',
      _bandFmt('usageHours', usageH, 2),
      'hr',
      _bandRange('usageHours'),
      _band('usageHours', usageH),
      usageH != null ? 'Total mask-on time across sessions' : 'mask-on unmeasured · ' + (night.usageReason || nm.usageReason || 'unstated')
    );
    // The envelope is a second number, so it has its own row and its own badge (Tern #27232).
    r('recordedHours', 'Recorded Hours', _fmt(night.therapyHours, 2), 'hr', '—', '', 'Sum of the session spans, not mask-on time');

    sec('Residual Events (device-scored EVE — top tier)');
    /* Shrike 2059 A4 · the rate divides by the span the event lane scored, not by therapy time. The
       note names that span, as `_cpScoredSpan` does in the render, or says that it is unstated. */
    var _ahiSpan =
      nm.eveObservedHours != null && isFinite(nm.eveObservedHours) && nm.eveObservedHours > 0
        ? _fmt(nm.eveObservedHours, 2) + ' h the event lane scored'
        : nm.usageHours != null && isFinite(nm.usageHours)
          ? _fmt(nm.usageHours, 2) + ' h mask-on'
          : 'scored span unstated';
    r(
      'residualAHI',
      'Residual AHI',
      _bandFmt('residualAHI', nm.residualAHI, 2),
      '/hr',
      _bandRange('residualAHI'),
      _band('residualAHI', nm.residualAHI),
      'AirSense firmware-scored apneas+hypopneas / ' + _ahiSpan + (offMaskText(nm) ? ' · ' + offMaskText(nm) : '')
    );
    r('obstructiveIndex', 'Obstructive Index', _bandFmt('obstructiveIndex', nm.obstructiveIndex, 2), '/hr', _bandRange('obstructiveIndex'), _band('obstructiveIndex', nm.obstructiveIndex), 'OA / hr');
    r('centralIndex', 'Central Apnea Index', _bandFmt('centralIndex', nm.centralIndex, 2), '/hr', _bandRange('centralIndex'), _band('centralIndex', nm.centralIndex), 'CA / hr');
    r('hypopneaIndex', 'Hypopnea Index', _bandFmt('hypopneaIndex', nm.hypopneaIndex, 2), '/hr', _bandRange('hypopneaIndex'), _band('hypopneaIndex', nm.hypopneaIndex), 'H / hr');
    r('reraIndex', 'RERA Index', _fmt(nm.reraIndex, 2), '/hr', '—', '', nm.reraIndex == null && nm.reraIndexReason ? _reasonText(nm.reraIndexReason) : 'Respiratory-effort arousals / hr');
    r(
      'periodicBreathingPct',
      'Periodic Breathing',
      _bandFmt('periodicBreathingPct', nm.periodicBreathingPct, 2),
      '%',
      _bandRange('periodicBreathingPct'),
      _band('periodicBreathingPct', nm.periodicBreathingPct),
      '% therapy in CSL Cheyne-Stokes/PB spans'
    );

    sec('Pressure');
    // mode: the NIGHT-level, stability-guarded call (CPAP-REAL-CORPUS §F2) — null unless every
    // session agreed. Never `s0.mode`: that surfaced ONE session's label as the whole night's
    // device setting. 'unknown' is an honest answer; a guessed CPAP/APAP is an invented setting.
    // NO mode chip here any more (FOLLOWUPS §1). A device SETTING is not a per-night fact — judged
    // per-night the label flipped 7× across 182 real nights; judged on a rolling 7-night median, 0×.
    // The device did not change 7 times. The CPAP-vs-APAP call now lives ONLY in the longitudinal
    // block (buildLongitudinal), where it has the evidence to stand on. A single night reports what
    // it can honestly measure — the envelope spread — and does not name a device setting.
    r('medianPressure', 'Median Pressure', _fmt(nm.medianPressure, 1), 'cmH₂O', '—', '', 'P50 delivered (mask-on)');
    r('p95Pressure', '95th-%ile Pressure', _fmt(nm.p95Pressure, 1), 'cmH₂O', '—', '', 'P95 delivered');
    // NOT "(>1 ⇒ APAP)" any more — that bare-IQR rule is retired (§F2). The raw IQR is dominated
    // by EPR's per-breath dips, not by auto-titration, so it cannot call the mode; the
    // minutes-scale `pressureEnvIqr` does. This stays what it honestly is: a spread statistic.
    r('pressureRange', 'Pressure Range (IQR)', _fmt(nm.pressureRange, 1), 'cmH₂O', '—', '', 'Spread of delivered pressure (includes EPR breath-swing)');
    r('pressureEnvIqr', 'Pressure Envelope (IQR)', _fmt(nm.pressureEnvIqr, 1), 'cmH₂O', '—', '', 'Minutes-scale spread, EPR-immune — the mode call is made on this');
    r('eprDelta', 'EPR Delta', _fmt(m.eprDelta, 1), 'cmH₂O', '—', '', 'Median expiratory pressure relief (session 1)');

    sec('Leak');
    r('medianLeak', 'Median Leak', _bandFmt('medianLeak', nm.medianLeak, 1), 'L/min', _bandRange('medianLeak'), _band('medianLeak', nm.medianLeak), 'P50 mask leak (L/s→L/min)');
    r('p95Leak', '95th-%ile Leak', _bandFmt('p95Leak', nm.p95Leak, 1), 'L/min', _bandRange('p95Leak'), _band('p95Leak', nm.p95Leak), 'P95 mask leak');
    /* Shrike 2059 A3 · the share divides leak cells, so the note names the span they cover. */
    var _leakSpan =
      nm.leakMaskOnHours != null && isFinite(nm.leakMaskOnHours)
        ? ' over ' + _fmt(nm.leakMaskOnHours, 1) + ' h mask-on'
        : nm.leakMaskOnHoursReason
          ? ' · span unmeasured: ' + _fmt(nm.leakMaskOnHoursReason)
          : ' · span unstated';
    r(
      'largeLeakPct',
      'Large Leak %',
      _bandFmt('largeLeakPct', nm.largeLeakPct, 2),
      '%',
      _bandRange('largeLeakPct'),
      _band('largeLeakPct', nm.largeLeakPct),
      '% of the leak lane >24 L/min (ResMed validity)' + _leakSpan
    );
    r('leakCV', 'Leak CV', _fmt(nm.leakCV, 1), '%', '—', '', 'Seal stability (SD/mean)');

    // CF-1 — these rows read the pool of the night, as the pressure, leak and SpO₂ rows do.
    sec('Ventilation & Flow');
    r('respRateMedian', 'Resp Rate', _bandFmt('respRateMedian', nm.respRateMedian, 1), '/min', _bandRange('respRateMedian'), _band('respRateMedian', nm.respRateMedian), 'Device P50 respiratory rate');
    // The sign of the flow: an `opposite` session left the ratio and stayed in the rate.
    var _sg = nm.flowSignSessions || { expected: 0, opposite: 0, unknown: 0 },
      _sgN = _sg.opposite + ' of ' + (_sg.expected + _sg.opposite + _sg.unknown) + ' sessions',
      _sgWhy = 'the flow looks upside down, or the machine breaths are short',
      _sgRate = _sg.opposite ? '; in ' + _sgN + ' ' + _sgWhy : '',
      _sgRatio = _sg.opposite ? '; no ratio from ' + _sgN + ', ' + _sgWhy : '';
    r('breathRate', 'Breath Rate (flow-derived)', _fmt(nm.breathRate, 1), '/min', '12–20', '', 'Zero-crossing on 25 Hz flow — cross-checks device RR' + _sgRate);
    r('ieRatio', 'I:E Ratio', _fmt(nm.ieRatio, 2), '', '—', '', 'Inspiratory/expiratory flow-time ratio' + _sgRatio);
    r('tidVolMedian', 'Tidal Volume', _fmt(nm.tidVolMedian, 2), 'L', '0.3–0.6', '', 'Device P50 tidal volume');
    r('minVentMedian', 'Minute Ventilation', _fmt(nm.minVentMedian, 1), 'L/min', '4–8', '', 'Device P50 minute ventilation');
    /* Tern batch 191 S2 — the two lanes refuse a share they had no finite cell for, so the note
       carries the node's own token rather than repeating a claim the row did not measure. A
       measured share keeps the note that states its threshold. */
    r(
      'flowLimitedPct',
      'Flow-Limited %',
      _fmt(nm.flowLimitedPct, 1),
      '%',
      '—',
      '',
      nm.flowLimitedPct == null && nm.flowLimReason ? 'no share: ' + nm.flowLimReason : '% therapy with flow-limitation >0.3'
    );
    r('snorePct', 'Snore %', _fmt(nm.snorePct, 1), '%', '—', '', nm.snorePct == null && nm.snoreReason ? 'no share: ' + nm.snoreReason : '% therapy with snore index >0.2');

    // ── Oximetry QC lane (only when an oximeter was connected) ──
    if (cross && cross.oximetryAvailable) {
      sec('Oximetry QC Lane (SA2 · self-gated)');
      r('odi', 'ODI (3%)', _bandFmt('odi', cross.odi, 2), '/hr', _bandRange('odi'), _band('odi', cross.odi), 'Self-gated desaturation index — squeeze artifacts excluded');
      r('t90Pct', 'T90', _bandFmt('t90Pct', cross.t90, 2), '%', _bandRange('t90Pct'), _band('t90Pct', cross.t90), '% valid SpO₂ below 90%');
      /* The ODI and T90 rows above pool each session with oximetry, so these rows pool them too. They
         read the first session only, and a lower nadir in a later session was then not on the page.
         The mean is weighted by the valid samples, which are its own denominator. A session that does
         not carry a value is not a 0: it stays out, and the note states how many sessions answered. */
      var oxiP = poolSpo2(night.sessions);
      if (oxiP.n) {
        r('spo2Nadir', 'SpO₂ Nadir', _bandFmt('spo2Nadir', oxiP.nadir.v, 0), '%', _bandRange('spo2Nadir'), _band('spo2Nadir', oxiP.nadir.v), 'Lowest valid SpO₂' + oxiP.nadir.span);
        r('spo2Mean', 'Mean SpO₂', _bandFmt('spo2Mean', oxiP.mean.v, 1), '%', _bandRange('spo2Mean'), _band('spo2Mean', oxiP.mean.v), 'Mean valid SpO₂' + oxiP.mean.span);
        r(null, 'Artifact desats', _fmt(oxiP.artifacts.v), '', '—', '', 'Self-gated out of ODI (perfusion/kinetics)' + oxiP.artifacts.span);
        r(null, 'Level changes', _fmt(oxiP.levels.v), '', '—', '', 'Removed from ODI: SpO₂ did not fall into the event and come back out of it' + oxiP.levels.span);
      }
    } else {
      sec('Oximetry QC Lane (SA2)');
      r(null, 'Oximeter', 'not connected', '', '—', '', 'No SpO₂ accessory this night — ODI/T90 n/a (not fabricated)');
    }

    // ── render ──
    var pill = function (st) {
      if (st === 'ok') return '<span class="pill pill-green">OK</span>';
      if (st === 'warn') return '<span class="pill pill-yellow">WATCH</span>';
      if (st === 'bad') return '<span class="pill pill-red">FLAG</span>';
      return '<span style="color:var(--text4)">—</span>';
    };
    var evBadge =
      global.CpapRegistry && global.CpapRegistry.evBadge
        ? global.CpapRegistry.evBadge
        : function () {
            return '';
          };
    var body = '';
    rows.forEach(function (row) {
      if (row.sec) {
        body += '<tr class="fmt-sec"><td colspan="6">' + _esc(row.sec) + '</td></tr>';
        return;
      }
      body +=
        '<tr>' +
        '<td class="fmt-m">' +
        (row.id ? evBadge(row.id) : '') +
        _esc(String(row.m)) +
        '</td>' +
        '<td class="fmt-v">' +
        (typeof row.v === 'string' && row.v.indexOf('<') >= 0 ? row.v : _esc(String(row.v))) +
        '</td>' +
        '<td>' +
        _esc(String(row.u)) +
        '</td>' +
        '<td>' +
        _esc(String(row.nm)) +
        '</td>' +
        '<td>' +
        pill(row.st) +
        '</td>' +
        '<td class="fmt-note">' +
        _esc(String(row.note)) +
        '</td>' +
        '</tr>';
    });
    return (
      '<div class="table-wrap cpap-fulltable"><table><thead><tr>' +
      '<th>Metric</th><th>Value</th><th>Unit</th><th>Normal Range</th><th>Status</th><th>Notes</th>' +
      '</tr></thead><tbody>' +
      body +
      '</tbody></table></div>'
    );
  }

  /* ════════════════════════════════════════════════════════════════════════
   SELF-INGEST — reload CPAPDex's OWN export as a REVIEW-MODE clinical view
   (SELF-INGEST-FOLLOWUPS-2026-07-03-BRIEF · CPAPDex pass; pattern: OxyDex pilot)
   ────────────────────────────────────────────────────────────────────────
   Drop CPAPDex's own ganglior.node-export back into CPAPDex to get a faithful,
   print/PDF-able CLINICAL SUMMARY (findings · KPIs · badged event timeline ·
   provenance) to bring to a clinician WITHOUT the raw EDF set — showing what was
   computed AT EXPORT TIME, never recomputing, re-grading, or re-stamping.

   The CPAPDex export carries a RICH per-night derived layer (metrics · oximetry[]
   · quality · ganglior_events[]) but NOT the raw 25 Hz flow / 0.5 Hz pressure /
   leak waveforms — so the review renders the stored values verbatim and GREYS the
   per-session waveform panels (never fabricates a curve). No night reconstruction:
   the review reads each export element's stored fields directly (SELF-INGEST §1
   step 4 — no recompute).

   PURE + DOM-FREE: returns a structured result; the app glue (handleFileList →
   renderReview) sets window._cpapReview, paints the banner + clinical summary +
   greyed panels. This path must NEVER call GangliorProvenance.stamp() — a reload
   is a VIEW of a past computation, stamped with the build that MADE it (§3).

   Carrier: multi-night = json.nights[] (each a full cpapBuildExport element);
   single-night = the object itself (has recording + metrics, no nights[]). A
   FOREIGN export (schema.node !== CPAPDex) is REJECTED with a redirect message —
   the app routes OxyDex/ECGDex exports to CpapCoimport (corroboration) instead.
   ════════════════════════════════════════════════════════════════════════ */
  function cpapLoadOwnExport(json) {
    // 1 · detect — a ganglior.node-export at all?
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export \u2014 drop your AirSense .edf set, or CPAPDex\u2019s own .json export.' };
    // 2 · guard — a node only re-ingests its OWN kind. A foreign export is REJECTED with a redirect
    //     message (mirrors the pilot); the app sends OxyDex/ECGDex exports to CpapCoimport, not here.
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'CPAPDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message:
          'This is a ' +
          (node || 'non-CPAPDex') +
          ' export \u2014 open it in ' +
          (node || 'its own node') +
          ', or drop it into the Integrator to fuse. (In CPAPDex an OxyDex/ECGDex export is borrowed as corroboration alongside your .edf set.)'
      };
    // 3 · unwrap → per-night export elements (single-night = the object itself). Each element is an
    //     unchanged cpapBuildExport tree; the review renders its STORED values verbatim (no recompute).
    var carrier = Array.isArray(json.nights) ? json.nights.slice() : json.recording && (json.metrics || json.oximetry) ? [json] : [];
    // gather events across elements (single-night: json IS carrier[0], so its ganglior_events ride along),
    // chronological + monotonic by tMs (Clock Contract) for the clinical timeline.
    var events = [];
    carrier.forEach(function (el) {
      if (el && Array.isArray(el.ganglior_events)) events = events.concat(el.ganglior_events);
    });
    /* ∅ §6 — the former `(a.tMs || 0)` key read a reloaded `t`-only event as 1970-01-01, so it sorted ahead of
       every stamped one. CPAPDex carries no `clock.js` by design (CLAUDE.md §✅), so this node cannot
       rebuild a `t`-only stamp from `recording.startEpochMs` the way `DexClock.sortEventsByClock`
       does. An unplaceable event sorts LAST in arrival order instead, which states the absence
       rather than fabricating a time for it. */
    events.sort(function (a, b) {
      var ka = a && typeof a.tMs === 'number' && isFinite(a.tMs) ? a.tMs : null;
      var kb = b && typeof b.tMs === 'number' && isFinite(b.tMs) ? b.tMs : null;
      if (ka === null || kb === null) return ka === null && kb === null ? 0 : ka === null ? 1 : -1;
      return ka - kb;
    });
    // mark review-mode on each element (the renderer greys raw-only panels; nothing here recomputes).
    carrier.forEach(function (el) {
      if (el) {
        el._reviewMode = true;
        el._fromExport = true;
      }
    });
    // 4 · preserve provenance / kernel / events / crossNight VERBATIM — the view's provenance IS the
    //     export's; the current build's stamp must NOT be written over it (no GangliorProvenance.stamp()).
    return {
      ok: true,
      reviewMode: true,
      node: node,
      elements: carrier,
      events: events,
      provenance: (json.schema && json.schema.provenance) || null,
      generated: (json.schema && json.schema.generated) || null,
      derivedFrom: (json.schema && json.schema.derivedFrom) || null,
      kernel: json.kernel || null,
      crossNight: json.crossNight || null,
      multiNight: carrier.length > 1 || !!(json.schema && json.schema.multiNight),
      scrubbed: !!(json.schema && json.schema.scrubbed),
      raw: json
    };
  }

  global.CpapFusion = {
    LEAD: LEAD,
    TRAIL: TRAIL,
    LARGE_LEAK_LPM: LARGE_LEAK_LPM,
    fmtClockHMS: fmtClockHMS,
    cpapEvents: cpapEvents,
    ahiOdiVerdict: ahiOdiVerdict,
    offMaskText: offMaskText,
    cpapCrossMetrics: cpapCrossMetrics,
    cpapBuildExport: cpapBuildExport,
    cpapBuildMultiNightExport: cpapBuildMultiNightExport,
    cpapFullMetricsTable: cpapFullMetricsTable,
    poolSpo2: poolSpo2,
    sessionSpan: sessionSpan,
    // SELF-INGEST (SELF-INGEST-FOLLOWUPS-2026-07-03): the pure self-reload surface, exposed on the
    // namespace so BOTH the app (handleFileList routing) and the test runners reach the SAME function.
    cpapLoadOwnExport: cpapLoadOwnExport
  };
})(window);
