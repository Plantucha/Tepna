/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   integrator-dsp.js — Ganglior Fusion Layer · parse / normalize / fuse
   NO DOM. Pure data. Loaded as a plain global script (shares page scope).

   THE CLOCK CONTRACT (CLAUDE.md §) is obeyed verbatim:
     tMs = UTC-normalized FLOATING wall-clock ms. Read back ONLY via getUTC*.
     parseTimestamp / tzOffset / fmtClock / fmtDate / fmtDateTime are
     duplicated locally (mirrored from pulsedex-dsp.js) — never a shared util.
   ════════════════════════════════════════════════════════════════════════ */

/* ── NSRR DATA ACKNOWLEDGEMENT (data access and use agreement §11, §16) ───────────────────────
   Where this file names an SHHS-measured number: the Sleep Heart Health Study data were obtained
   through the National Sleep Research Resource (NSRR) under its data access and use agreement.
   Publications and presentations of those numbers carry the line
   "NSRR R24 HL114473: NHLBI National Sleep Research Resource" and cite the SHHS references listed
   on its NSRR page. Results of the analysis may be published; no part or excerpt of the Data
   appears here.
     · Quan SF, Howard BV, Iber C, et al. The Sleep Heart Health Study: design, rationale, and
       methods. Sleep. 1997;20(12):1077–85. doi:10.1093/sleep/20.12.1077
     · Zhang GQ, Cui L, Mueller R, et al. The National Sleep Research Resource: towards a sleep
       data commons. J Am Med Inform Assoc. 2018;25(10):1351–1358. doi:10.1093/jamia/ocy064
   Clause source: the signed agreement, §11 and §16. Cohort page: `docs/SHHS-COHORT-REFERENCE.md`. */

/* Bus name lives in ONE constant — rename Ganglior→Fascia is a one-line change. */
const BUS = 'ganglior';
/* Bus values we accept on INPUT regardless of the active name (case-insensitive). */
const BUS_ALIASES = ['ganglior', 'fascia'];

/* ── §1 CLOCK CONTRACT — single-sourced in clock.js (A5, owner-ratified 2026-07-03;
   OWN-THE-BUILD-FOLLOWUPS §3). The former verbatim mirror block lived here; clock.js now
   carries THE canonical tzOffset + _ckP2/_ckNumEpoch/_ckZoneMin/_ckDMY + parseTimestamp and
   loads BEFORE this file in every
   host + bundle (dex-coload.js / *.src.html). Local aliases keep every internal call site
   and the back-compat re-export tail byte-compatible. ── */
var _tzOffset = DexClock.tzOffset,
  _ckP2 = DexClock._ckP2,
  _ckNumEpoch = DexClock._ckNumEpoch,
  _ckZoneMin = DexClock._ckZoneMin,
  _ckDMY = DexClock._ckDMY,
  parseTimestamp = DexClock.parseTimestamp;
function fmtClock(ms) {
  var d = new Date(ms);
  return _ckP2(d.getUTCHours()) + ':' + _ckP2(d.getUTCMinutes());
}
function fmtClockS(ms) {
  var d = new Date(ms);
  return _ckP2(d.getUTCHours()) + ':' + _ckP2(d.getUTCMinutes()) + ':' + _ckP2(d.getUTCSeconds());
}
function fmtDate(ms) {
  var d = new Date(ms);
  return d.getUTCFullYear() + '-' + _ckP2(d.getUTCMonth() + 1) + '-' + _ckP2(d.getUTCDate());
}
function fmtDateTime(ms) {
  return fmtDate(ms) + ' ' + fmtClock(ms);
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDayShort(ms) {
  var d = new Date(ms);
  return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate();
}

/* ── §3 Reconstruct an event's absolute floating tMs from t0Ms + "HH:MM:SS" ──
   SAME overnight rule as the parser: roll forward a day whenever the clock is
   earlier than the recording's start-of-day clock (handles 22:50 → 02:14).

   ⚠️ prevTMs is DELIBERATELY pinned to t0Ms — NOT threaded from the previously
   reconstructed event (DEEP-AUDIT-II #42). A fixed anchor keeps reconstruction
   ORDER-INDEPENDENT: every event resolves on its own, so the result never
   depends on iteration order or on which events were seen first. Do NOT "fix"
   this into a stateful prevTMs roll: it would trade a real invariant
   (order-independence) for nothing.

   ⚠ SIGNAL-PATH-AUDIT F3 (2026-08-20): this comment used to claim the pinned
   anchor was "EXACT for any recording ≤ 24 h". FALSE — the parser's day-roll
   slack is 12 h, so a t-only event whose true offset lay in [12 h, 24 h) got a
   same-date candidate 0–12 h BEFORE t0Ms (inside the slack), the roll was
   refused, and the event landed 24 h early — before the recording began.
   Executed reproduction: t0 = 20:00, t:"08:00:00" (+12 h) → −24.00 h. The
   post-correction below restores the true ≤ 24 h contract while staying a pure
   function of (ev.t, t0Ms): an event belongs to [t0Ms − grace, t0Ms + 24 h), so
   a candidate below that window is advanced exactly one day. The 60 s grace
   absorbs second-rounding jitter between an event stamp and t0 without
   re-admitting the bug (the failure band started at +12 h, far above it).

   Known limit (latent, out-of-contract): a t-ONLY event whose true offset from
   t0Ms exceeds 24 h can only roll one day, so its date is genuinely UNKNOWN.
   This does not bite in practice — per-recording envelopes are < 24 h, and
   modern emitters carry absolute `tMs` (§6), which the fast-path below returns
   verbatim before any roll. Disambiguating a >24 h t-only envelope would need
   the caller's span; it is flagged here rather than silently mis-dated. */
function reconstructEventTMs(ev, t0Ms) {
  if (ev && typeof ev.tMs === 'number' && isFinite(ev.tMs)) return ev.tMs; // already absolute
  if (t0Ms == null || ev == null || ev.t == null) return null;
  // D-1: a fractional stamp (`23:15:00.5`) is a legal §6 `t`; the clock spine places it. Anything it
  // declines (a full vendor stamp in `t`) still goes through parseTimestamp below.
  var _sk = DexClock.eventSortKeyMs(ev, t0Ms);
  if (_sk != null) return _sk;
  var p = parseTimestamp(ev.t, { dateAnchorMs: t0Ms, prevTMs: t0Ms });
  if (!p) return null;
  var t = p.tMs;
  if (t < t0Ms - 60000) t += 86400000; // F3: the event window is [t0 − 60 s, t0 + 24 h); see above
  return t;
}

/* ── confidence blend: 1 − Π(1 − cᵢ), capped 0.97 (never invent precision) ── */
function combineConf(confs) {
  var prod = 1,
    any = false;
  for (var i = 0; i < confs.length; i++) {
    var c = confs[i];
    if (c == null || !isFinite(c)) continue;
    any = true;
    prod *= 1 - Math.max(0, Math.min(1, c));
  }
  if (!any) return null;
  return Math.min(0.97, +(1 - prod).toFixed(3));
}
function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}
/* Merge a list of [startMs,endMs] intervals → total covered ms (union, no double-count). */
/* The merged form of `_mergeMs` — the same sweep, returning the intervals instead of their total,
   for a caller that needs the SHAPE of a union (how many separate stretches) and not just its length. */
function _mergeIvs(ivs) {
  if (!ivs || !ivs.length) return [];
  var a = ivs.slice().sort(function (x, y) {
    return x[0] - y[0];
  });
  var out = [[a[0][0], a[0][1]]];
  for (var i = 1; i < a.length; i++) {
    var last = out[out.length - 1];
    if (a[i][0] <= last[1]) last[1] = Math.max(last[1], a[i][1]);
    else out.push([a[i][0], a[i][1]]);
  }
  return out;
}
/* The minutes two MERGED, sorted interval lists both cover. A zero-length stretch is not coverage,
   so a point segment (`durSec` absent — the measurement happened, its length unknown) drops out. */
function _intersectIvs(a, b) {
  var out = [],
    i = 0,
    j = 0;
  while (i < a.length && j < b.length) {
    var s = Math.max(a[i][0], b[j][0]),
      e = Math.min(a[i][1], b[j][1]);
    if (e > s) out.push([s, e]);
    if (a[i][1] < b[j][1]) i++;
    else j++;
  }
  return out;
}
function _mergeMs(ivs) {
  if (!ivs || !ivs.length) return 0;
  var a = ivs.slice().sort(function (x, y) {
    return x[0] - y[0];
  });
  var total = 0,
    curS = a[0][0],
    curE = a[0][1];
  for (var i = 1; i < a.length; i++) {
    if (a[i][0] <= curE) {
      curE = Math.max(curE, a[i][1]);
    } else {
      total += curE - curS;
      curS = a[i][0];
      curE = a[i][1];
    }
  }
  total += curE - curS;
  return total;
}
/* Quality-weighted event likelihood for the noisy-OR (R7): a surge's CVHR-magnitude
   `conf` is attenuated by its local signal quality `sqi`. A weak/noisy surge thus
   contributes less evidence than a clean strong one. sqi==null ⇒ quality-neutral (×1).
   NOTE (SIGNAL-ADAPTER-FOLLOWUPS-III §2): event `meta.derived` / `meta.evidence`
   (stamped by the HRVDex/Welltory black-box-composite path) is **audit-only today —
   NOT consumed by fusion**. effConf attenuates by `sqi` ONLY; a derived vendor-composite
   event currently fuses with the SAME weight as a measured one. The tag is provenance-
   honest for the export trail, but down-weighting `meta.derived` here is a deliberate
   future Integrator pass (the cheaper doc-note option was taken now) — do NOT assume the
   tag is load-bearing in the posterior until that wire-up lands + a test asserts it. */
function effConf(e) {
  if (!e || e.conf == null || !isFinite(e.conf)) return null;
  var q = e.sqi == null || !isFinite(e.sqi) ? 1 : Math.max(0, Math.min(1, e.sqi));
  return Math.max(0, Math.min(1, e.conf)) * q;
}
/* PpgDex SQI FLOOR (NODE-RESIDUE-FOLLOWUPS-2026-06-30 §3): a fusion-layer CATEGORICAL
   quality floor for PpgDex events, MIRRORING the GlucoDex clamp-floor down-weight below.
   effConf() already tapers a PpgDex surge's likelihood PROPORTIONALLY by its per-event sqi
   (conf × sqi, fleet-generic) in the noisy-OR; this adds an EXTRA-distrust penalty for the
   UNUSABLE-quality tail — a PPG beat window whose local sqi is below PPG_SQI_FLOOR is too
   noisy to trust even proportionally, so adaptEnvelopeNode halves that event's conf and tags
   it sqiFloor at ingest, exactly as a clip-floor CGM hypo is (×0.5 + clampFloor). The two are
   COMPLEMENTARY (smooth proportional taper + hard categorical floor), NOT double-counting a
   single axis — sqi RIDES ALONGSIDE conf (R7), never folded in, and is preserved. Integrator-
   LOCAL (a fusion corroboration knob, NOT a node physiology threshold — do NOT kernel-source;
   the PB_CVHR_MIN precedent). sqi==null ⇒ no floor (quality-neutral, back-compat — mirrors
   effConf + the clean-CGM clamp path). */
var PPG_SQI_FLOOR = 0.3;
// FU §2 — a PpgDex HRV summary whose whole-record 3-LED agreement is below this optical-consensus
// floor is too single-LED-carried to trust in the cross-node HRV consensus (excluded like a
// sub-QFLOOR night). Whole-record analog of the per-event PPG_SQI_FLOOR.
var LED_CONSENSUS_FLOOR = 50;
function median(a) {
  if (!a.length) return null;
  var s = a.slice().sort(function (x, y) {
    return x - y;
  });
  var m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function pearson(xs, ys) {
  var n = xs.length;
  if (n < 3) return null;
  var mx =
      xs.reduce(function (s, v) {
        return s + v;
      }, 0) / n,
    my =
      ys.reduce(function (s, v) {
        return s + v;
      }, 0) / n;
  var sxy = 0,
    sxx = 0,
    syy = 0;
  for (var i = 0; i < n; i++) {
    var dx = xs[i] - mx,
      dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return +(sxy / Math.sqrt(sxx * syy)).toFixed(3);
}

/* ════════════════════════════════════════════════════════════════════════
   §2 NODE DETECTION + ADAPTERS → normalized recording records
   NodeRec = { uid, node, label, dateStr, t0Ms, endMs, offsetMin, dateUnknown,
               events:[{tMs,t,impulse,node,conf,meta}], series:{}, summary:{},
               nEvents, raw, _src }
   ════════════════════════════════════════════════════════════════════════ */
const NODE_COLORS = {
  ECGDex: '#FF6B7A',
  OxyDex: '#58A6FF',
  GlucoDex: '#FFB84D',
  PulseDex: '#3DE0D0',
  PpgDex: '#B98AFF',
  HRVDex: '#39D98A',
  CPAPDex: '#14B8A6',
  MotionDex: '#F0A860',
  Unknown: '#8C9DB3'
};
function nodeColor(n) {
  return NODE_COLORS[n] || NODE_COLORS.Unknown;
}

function busOK(v) {
  if (v == null) return true; // missing bus → tolerate, never reject
  return BUS_ALIASES.indexOf(String(v).toLowerCase()) >= 0;
}
function detectNode(json, filename) {
  var n = (json && json.schema && json.schema.node) || (json && json.node) || null;
  if (n) return n;
  var f = (filename || '').toLowerCase();
  if (/ecgdex|ganglior_ecg/.test(f)) return 'ECGDex';
  if (/oxydex|o2ring/.test(f)) return 'OxyDex';
  if (/glucodex|glucose|cgm|lingo/.test(f)) return 'GlucoDex';
  if (/ppgdex/.test(f)) return 'PpgDex';
  if (/pulsedex/.test(f)) return 'PulseDex';
  if (/hrvdex|welltory/.test(f)) return 'HRVDex';
  // shape sniffing
  if (Array.isArray(json) && json[0] && (json[0].desatProfile || json[0].hr_spikes || (json[0].t0Ms != null && json[0].stats))) return 'OxyDex';
  return 'Unknown';
}

/* Build the event list + window for a node-export envelope (ECGDex/GlucoDex/slim). */
function _eventsFromEnvelope(json, node) {
  // D-2: a legal startEpochMs of 0 is a measured instant, not an absence — finite-number test, never `||`.
  function _fin(v) {
    return typeof v === 'number' && isFinite(v) ? v : null;
  }
  var t0Ms = _fin(json.recording && json.recording.startEpochMs);
  if (t0Ms == null) t0Ms = _fin(json.startEpochMs);
  if (t0Ms == null) t0Ms = _fin(json.t0Ms);
  /* ∅ ID-2 A3 — WHICH CHANNEL THE ENVELOPE CARRIED, because an ABSENT channel and an EMPTY one are
     not one fact. The fallback below turned a missing key into `[]`, so a node-export with no
     `ganglior_events` key published `nEvents: 0` and a drop count of 0 — two numbers that read as
     measurements of a channel nobody wrote. `present` means the key exists and holds a row, `empty`
     means the node wrote the channel and recorded nothing in it, and `absent` means no channel
     reached this adapter. The record carries the word, and the counts refuse under it. */
  var rawCh = Array.isArray(json.ganglior_events) ? json.ganglior_events : Array.isArray(json.fascia_events) ? json.fascia_events : Array.isArray(json.events) ? json.events : null;
  var channel = rawCh == null ? 'absent' : rawCh.length ? 'present' : 'empty';
  var raw = rawCh || [];
  /* ── IZ-1 · A DERIVED ANCHOR DATES NO `t`-ONLY ROW (Tern batch 244, shape 1) ─────────────────────
     With no declared start, the earliest ABSOLUTE row becomes `t0Ms` below. That value is good as a
     window start. It is not a date anchor for a sibling row that carries only a wall-clock `t`:
     the roll in `reconstructEventTMs` reads `t0Ms` as the first instant of the recording, so a
     `t`-only row from BEFORE the earliest absolute row landed one day late, with no mark on it.
     The file never said which day that row belongs to. Such a row now refuses under its own reason,
     `no-date-anchor`, with its own count, and no sibling stamp dates it. A declared start keeps the
     old path byte for byte. */
  var anchorDerived = false;
  // If no t0Ms but events carry absolute tMs, derive t0Ms from earliest.
  if (t0Ms == null) {
    var abs = raw
      .map(function (e) {
        return e && typeof e.tMs === 'number' && isFinite(e.tMs) ? e.tMs : null;
      })
      .filter(function (v) {
        return v != null;
      });
    if (abs.length) {
      t0Ms = _minOf(abs);
      anchorDerived = true;
    }
  }
  var events = [];
  /* ∅ A3 (Tern batch 73) — a stampless event left this loop with no record of the drop, so a file
     carrying three desats read as a node with 0 events and no surface said why. Count the drops here
     and carry the count onto the record. The count is a MEASUREMENT: 0 says this path read every
     event in the envelope, and an ABSENT count says no adapter counted, which is not the same claim. */
  var nDropped = 0,
    nNoAnchor = 0;
  for (var i = 0; i < raw.length; i++) {
    var e = raw[i] || {};
    if (anchorDerived && !(typeof e.tMs === 'number' && isFinite(e.tMs)) && e.t != null) {
      nNoAnchor++;
      continue;
    }
    var tMs = reconstructEventTMs(e, t0Ms);
    if (tMs == null) {
      nDropped++;
      continue;
    }
    events.push({
      tMs: tMs,
      t: e.t || fmtClockS(tMs),
      impulse: e.impulse || 'event',
      node: e.node || node,
      conf: e.conf != null ? e.conf : null,
      sqi: e.sqi != null ? e.sqi : null,
      meta: e.meta || {}
    });
  }
  events.sort(function (a, b) {
    return a.tMs - b.tMs;
  });
  return { t0Ms: t0Ms, events: events, nDropped: nDropped, nNoAnchor: nNoAnchor, anchorDerived: anchorDerived, channel: channel };
}

/* ── THE NODE'S RECORDED-SEAM CHANNEL, READ AT THE FUSION BOUNDARY (board finding #3933, brief
   `SEAM-SIDECAR-CONSUMPTION-2026-11-03-BRIEF.md`) ──────────────────────────────────────────────
   Five nodes publish `recording.validity`: the box-recorded seam count, the population their scan
   examined, and the named reason a count is absent (`ecgdex-dsp.js`, `ppgdex-dsp.js`,
   `motiondex-dsp.js`, `pulsedex-dsp.js`, `oxydex-dsp.js`). The owner ruled on 2026-11-06 (D17) that
   a seam is MANDATORY: every consumer reads the channel and honours it, and a value across a seam
   refuses under the 2026-09-17 ruling. This adapter read the RTC-verification trio out of that same
   block and dropped the seam annotation, so every seam the box recorded stopped at this boundary and
   a fused night read as clean.

   THE READER CONTRACT IS HRVDex'S, VERBATIM (`hrvdex-dsp.js:579-586`), down to the reason word — one
   vocabulary across both consumers, because a second spelling for one fact makes a reader ask which
   observer refused.
   - An EMPTY block is not an annotation. `{}` reads as "looked, clean", so it takes the named-absence
     path rather than the measured one.
   - `seamsPlaced` is NOT consulted. An upstream that recorded a seam it could not place on its own
     axis still recorded a discontinuity inside this span, and a span that cannot say WHERE the seam
     falls cannot say its numbers avoid it.
   - A MEASURED `0` is a scan that ran and found nothing, and it keeps every number.
   - `null` is UNKNOWN, never seam-free (the owner's 2026-11-05 ruling). It carries the node's own
     reason, so a consumer separates a channel nobody examined from a node that published nothing. */
function _nodeSeamChannel(json) {
  var v = json && json.recording && json.recording.validity;
  var ok = v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length ? v : null;
  return {
    seams: ok && typeof ok.seams === 'number' && isFinite(ok.seams) ? ok.seams : null,
    seamsReason: ok ? (typeof ok.seamsReason === 'string' && ok.seamsReason ? ok.seamsReason : null) : 'upstream-emitted-no-validity'
  };
}

/* ONE READER FOR EVERY CLOCK FIELD A NODE DECLARES. Both adapters below call it. The envelope adapter
   read these fields inline, and `adaptOxyDex` read none of them, so a real OxyDex export (which always
   carries `nights`) lost its RTC reset, its declared offset and its seam reason here. `detectClockSkew`
   then moved the other sensors to agree with a ring that had declared a clock defect.
   These fields describe ONE recording. An export of several nights states them for none of its nights,
   so each night gets null and a reason. `rtcResetSuspect` is null there, not false: nobody looked.
   OxyDex writes `rtcResetSuspect` only when it is true, so an absent field alone does not say that
   somebody looked. A verified RTC read does: OxyDex tests for a reset first, and a reset blocks the
   verification. Thus an absent field is false beside `rtcVerifiedAtMs`, and null in all other cases. */
function _nodeClockFields(json, severalNights) {
  if (severalNights) return { timingSource: null, rtcOffsetS: null, rtcVerifiedAtMs: null, rtcResetSuspect: null, seams: null, seamsReason: 'multi-night-export-states-no-clock-fields' };
  var rec = (json && json.recording) || {},
    seam = _nodeSeamChannel(json);
  var fin = function (v) {
    return v != null && isFinite(v) ? v : null;
  };
  return {
    timingSource:
      json && json.timingSource != null ? json.timingSource : (json && json.quality && json.quality.timingSource) || (json && json.hostAxis && json.hostAxis.timingSource) || rec.timingSource || null,
    rtcOffsetS: fin(rec.rtcOffsetS),
    rtcVerifiedAtMs: fin(rec.rtcVerifiedAtMs),
    rtcResetSuspect: rec.rtcResetSuspect != null ? !!rec.rtcResetSuspect : fin(rec.rtcVerifiedAtMs) != null ? false : null,
    seams: seam.seams,
    seamsReason: seam.seamsReason
  };
}

/* ONE PREDICATE FOR BOTH ESTIMATORS BELOW. A positive count is the refusal; `0` and `null` are not,
   for the two different reasons `_nodeSeamChannel` states. Written once because a seam test that
   differs between the event estimator and the beat check would let a rec be refused by one observer
   and spent by the other. */
function _recHasRecordedSeam(r) {
  return !!(r && typeof r.seams === 'number' && isFinite(r.seams) && r.seams >= 1);
}

/* THE PAIR-LEVEL REFUSAL, FOR BOTH DECLARED CLOCK DEFECTS (board #3989). `detectClockSkew` vetoes a
   rec from the event-pair estimator on EITHER a recorded seam or a node-declared `rtcResetSuspect`,
   and `_beatSkewCheck` read only the first — so one declared defect refused the event-pair lag and
   was spent by the beat-level drift fit, the exact asymmetry the comment above warns about. A
   reset's own offset is unmeasured by definition, so a fit across it carries that unmeasured jump
   in BOTH the offset and the rate it reports.
   PRECEDENCE: a rec carrying both reports `clock-seam` in the pair's single `reason` field. Nothing
   is lost by the choice, because `detectClockSkew.vetoes` records one entry per rec PER SOURCE. */
function _pairRefusalReason(A, B) {
  if (_recHasRecordedSeam(A) || _recHasRecordedSeam(B)) return 'clock-seam';
  if ((A && A.rtcResetSuspect === true) || (B && B.rtcResetSuspect === true)) return 'rtc-reset-suspect';
  return null;
}

/* THE EPOCHS OF THE HAT, READ ONE WAY FOR BOTH ADAPTERS. The reader stood inside `adaptEnvelopeNode`, and
   `normalizeFile` sends each OxyDex export with `nights[]` to `adaptOxyDex`, which every export has. So the
   ring never held a corner of the heart-rate hat in the app, and the fixture did not see it because it
   calls `adaptEnvelopeNode` itself. Null when the export carries no epochs. */
function _hatEpochs(json, t0Ms) {
  var eps = json && json.timeseries && json.timeseries.epochs;
  if (!Array.isArray(eps) || !eps.length) return null;
  return eps
    .map(function (e) {
      if (!e) return null;
      var tMin = e.tMin != null ? e.tMin : e.t != null ? e.t : null;
      if (tMin == null || !isFinite(tMin)) return null;
      return {
        tMin: tMin,
        /* The node's own exact instant where it states one. `tMin` is rounded, and a rebuilt instant
             can put one leg on the other side of a grid boundary. */
        tMs: e.tMs != null && isFinite(e.tMs) ? e.tMs : t0Ms != null ? t0Ms + tMin * 60000 : null,
        rmssd: e.rmssd != null && isFinite(e.rmssd) ? e.rmssd : null,
        hr: e.hr != null && isFinite(e.hr) ? e.hr : null,
        /* This map is a WHITELIST — a key the node adds is dropped here unless named. `hrStat` says
             WHICH statistic the node's `hr` is (R5-HR-TRIPLET-FOLLOWUPS); without it the HR-hat
             differences three legs that do not agree on the question, which is how a 0.299 bpm
             estimator gap was read as a 0.36 bpm device bias. `null` on a node that has not declared
             one — absent, never assumed. */
        hrStat: typeof e.hrStat === 'string' && e.hrStat ? e.hrStat : null,
        motion: e.motionIndex != null && isFinite(e.motionIndex) ? e.motionIndex : null
      };
    })
    .filter(function (x) {
      return x;
    });
}

function adaptEnvelopeNode(json, node, filename) {
  /* The reads that held no number. `_gateRecord` moves them to `refusedValues` of this one record. */
  var refused = /** @type {any[]} */ ([]);
  var r = _eventsFromEnvelope(json, node);
  var t0Ms = r.t0Ms,
    events = r.events;
  var dateUnknown = t0Ms == null;
  /* ── ∅ M1 · AN UNDECLARED END IS NOT A ZERO-LENGTH RECORDING (Tern #11745) ──────────────────────
     This read `: t0Ms` — so an envelope with no events and no declared length collapsed to a POINT at
     its own start. `recWindow` then answered a 0 min window, `overlapInterval` found nothing, and the
     page asserted that the healthy 8 h partner on the bus "does not overlap" it. The input said one
     measured fact, a start; the end was unknown, and the fold published that absence as a duration.
     The end now stays null until the declared length, the summary fallback or the coverage segments
     below supply one, and `recWindow` refuses rather than inventing a span. Rejected: a default
     length, because a default is a manufactured duration. */
  var endMs = events.length ? events[events.length - 1].tMs : null;
  // honor the declared recording length when present — a node with sparse / early-
  // clustered events (e.g. a short PulseDex reading) otherwise collapses to a
  // ~zero-length window, overlaps nothing, and is wrongly dropped as 'excluded'.
  var _rec = json.recording || {};
  if (t0Ms != null) {
    var _declEnd = null;
    // honor declared length from the recording envelope OR, as a fallback, the flat
    // top-level fields a node's *summary* export carries (PulseDex lastResult →
    // json.durMin). Without this fallback a stray summary collapses to a zero-span
    // window, overlaps nothing, and is wrongly dropped as 'excluded' (the PulseDex bug).
    var _endEp = _rec.endEpochMs != null ? _rec.endEpochMs : json.endEpochMs != null ? json.endEpochMs : null;
    var _durMin = _rec.durationMin != null ? _rec.durationMin : json.durationMin != null ? json.durationMin : json.durMin != null ? json.durMin : null;
    var _durMs = _rec.durationMs != null ? _rec.durationMs : json.durationMs != null ? json.durationMs : null;
    // DEEP-AUDIT-II §7.6 — MotionDex's export writes recording.durSec (motiondex-dsp.js buildNodeExport),
    // which none of the keys above name, so a MotionDex envelope's declared length was ignored here and its
    // fusion-overlap window collapsed to the last posture_change event (all-node overlap read ~40 min for an
    // 8 h night). Honor `durSec` too — additive + back-compat (only consulted when durationSec is absent).
    var _durSec = _rec.durationSec != null ? _rec.durationSec : _rec.durSec != null ? _rec.durSec : json.durationSec != null ? json.durationSec : json.durSec != null ? json.durSec : null;
    if (_endEp != null) _declEnd = _endEp;
    else if (_durMin != null) _declEnd = t0Ms + _durMin * 60000;
    else if (_durMs != null) _declEnd = t0Ms + _durMs;
    else if (_durSec != null) _declEnd = t0Ms + _durSec * 1000;
    if (_declEnd != null) endMs = endMs != null ? Math.max(endMs, _declEnd) : _declEnd;
    /* §6.2 — SPARSE coverage extends the ENVELOPE (so the record is no longer a point and stops being
       "excluded — no temporal overlap") WITHOUT claiming the span was recorded. The segments travel
       separately and are what overlap is actually judged on; `spanSec` is never treated as a duration. */
    if (_rec.coverage && Array.isArray(_rec.coverage.segments) && _rec.coverage.segments.length) {
      var _cs = _rec.coverage.segments;
      var _last = _cs[_cs.length - 1];
      if (_last && _last.startMs != null && isFinite(_last.startMs)) {
        var _cEnd = _last.startMs + (_last.durSec != null && isFinite(_last.durSec) ? _last.durSec * 1000 : 0);
        endMs = endMs != null ? Math.max(endMs, _cEnd) : _cEnd;
      }
    }
  }
  // include series end if present
  var offsetMin = null;
  for (var i = 0; i < events.length; i++) {
    if (events[i].meta && events[i].meta.offsetMin != null) {
      offsetMin = events[i].meta.offsetMin;
      break;
    }
  }
  if (json.recording && json.recording.offsetMin != null) offsetMin = json.recording.offsetMin;
  // node-specific summary for fusion
  var summary = {};
  var seriesOut = {};
  if (node === 'ECGDex') {
    summary.autonomicInstabilitySlope =
      json.hrvStability && json.hrvStability.mean_lnRMSSD_slope != null
        ? json.hrvStability.mean_lnRMSSD_slope
        : json.reserved && json.reserved.autonomicInstabilitySlope != null
          ? json.reserved.autonomicInstabilitySlope
          : null;
    // AMBULATORY-MODE-BRIEF §3: a node may report mode:"ambulatory" and SUPPRESS its sleep /
    // apnea fields with a reason (reportable:false / suppressed:true). A suppressed-with-reason
    // field is ABSENT, not a zero — do NOT fold it into any confirmed finding or baseline.
    var _apneaSuppressed = !!(json.apnea && json.apnea.reportable === false);
    var _sleepSuppressed = !!(json.sleep && json.sleep.suppressed === true);
    /* ∅ THREE ANSWERS, NOT TWO. ECGDex writes `recording.ambulatory: null` when it cannot decide, for
       example with no accelerometer. `!!` made that null a `false`, which says "measured, and the
       person did not walk". Only a boolean is a decision here. A suppressed sleep or apnea block is one
       too, because the node suppresses on `ambulatory` alone. Any other value stays null, and the
       reason of the node travels beside it. */
    var _ambRec = json.recording && typeof json.recording.ambulatory === 'boolean' ? json.recording.ambulatory : null;
    summary.ambulatory = _apneaSuppressed || _sleepSuppressed ? true : _ambRec;
    if (summary.ambulatory == null)
      summary.ambulatoryReason = json.recording && json.recording.activityScoreReason ? String(json.recording.activityScoreReason) : 'the export states no ambulatory decision';
    summary.cvhrIndex = json.apnea && !_apneaSuppressed && json.apnea.cvhrIndex != null ? json.apnea.cvhrIndex : null;
    /* THE MARK THAT ECGDex PUTS BESIDE THE INDEX: how many of its events rest mainly on corrected beats.
       Early beats alone can give such events. The keys exist only when the export states the mark, so an
       older export keeps its bytes and an absent mark never reads as 0. */
    if (summary.cvhrIndex != null && _isCount(json.apnea.cvhrEventsOnCorrected)) {
      summary.cvhrEventsOnCorrected = json.apnea.cvhrEventsOnCorrected;
      if (_isCount(json.apnea.cvhrEvents)) summary.cvhrEvents = json.apnea.cvhrEvents;
    }
    /* ECGDex's `apnea.estimatedAHI` is RETIRED (ECGDEX-CARDIOPULMONARY-COUPLING §10) and is NOT read
       into `summary.estAHI` any more — not even when a LEGACY export still carries it.

       It was never an AHI: `value` was `Math.round(cvhrIndex)` with AHI's clinical bands stapled on,
       and §9 measured that index against device-scored residual AHI over 39 paired nights at
       r = −0.151, p = 0.36. Current exports omit the field, so this line only ever fired on a
       pre-2026-07-31 export — and precisely there it did the most damage, because `:555` overwrites
       `estAHI` from CPAP's device-scored `residualAHI` ONLY when a CPAP night is present. A NON-CPAP
       fusion of a legacy ECGDex export therefore surfaced the retired proxy as the night's AHI, with
       nothing downstream to correct it.

       Deliberately NOT deleting the tolerant read elsewhere: consumers must keep PARSING legacy
       exports (Clock-Contract §6's spirit — tolerate what old emitters wrote). What changes is that
       the value is no longer TRUSTED. `ahiSource` says so, so a reader can tell "no AHI known" from
       "AHI is zero". */
    summary.estAHI = null;
    summary.ahiSource = json.apnea && json.apnea.estimatedAHI ? 'none — legacy ECGDex estimatedAHI ignored (retired: r = −0.151 vs device AHI)' : 'none — ECGDex measures CVHR, not AHI';
    // R8: cross-node HRV must compare the SAME analysis window. ECGDex's bare
    // hrv.time.{sdnn,rmssd} is the DISPLAY value (epoch-median for overnight) —
    // NOT comparable to another node's whole-record SDNN. Normalize the consensus
    // axis to WHOLE-RECORD, and carry the epoch-scoped variants under explicit keys.
    var _ht = (json.hrv && json.hrv.time) || {},
      _hf = (json.hrv && json.hrv.frequency) || {};
    summary.rmssd = _ht.wholeRecordRMSSD != null ? _ht.wholeRecordRMSSD : _ht.rmssd != null ? _ht.rmssd : json.hrv ? json.hrv.rmssd : null;
    summary.sdnn = _ht.wholeRecordSDNN != null ? _ht.wholeRecordSDNN : _ht.sdnn != null ? _ht.sdnn : json.hrv ? json.hrv.sdnn : null;
    summary.lfhf = _hf.lfhf != null ? _hf.lfhf : json.hrv ? json.hrv.lfhf : null;
    // §2.2: ECGDex's RSA/EDR respiration estimate. It is ALREADY in the rich export
    // (hrv.frequency.respRate, method 'RSA (HF-peak of RR spectrum)') — the Integrator simply never
    // read it, so a respiration vital the suite computes reached no fusion. 0 means 'not estimated'
    // in the DSP's spectral path, so it is normalized to null here rather than published as 0 bpm.
    summary.respRateBrpm = _hf.respRate != null && _hf.respRate > 0 ? _hf.respRate : null;
    summary.respRateMethod = summary.respRateBrpm != null ? _hf.respRateMethod || 'RSA (ECG)' : null;
    if (summary.respRateBrpm == null) summary.respRateReason = _hf.respRateReason || null;
    /* An old file holds no whole-record value, so the value above is the one of `hrv.time`, and the file does not
       state its window. The page reads this list. `hrvWindow` stays, because the consensus groups the sources by it. */
    var _noWin = [];
    if (summary.rmssd != null && _ht.wholeRecordRMSSD == null) _noWin.push('rmssd');
    if (summary.sdnn != null && _ht.wholeRecordSDNN == null) _noWin.push('sdnn');
    if (_noWin.length) summary.hrvWindowNotStated = _noWin;
    summary.hrvWindow = 'wholeRecord';
    summary.hrvUnits = 'ms';
    summary.sdnnEpochMedian = _ht.sdnn != null ? _ht.sdnn : null; // the overnight display value (rep 5-min)
    summary.hrvQualityPct = _dig(json, ['quality', 'analyzablePct']); // gate motion/coverage-trashed HRV out of consensus
    summary.sdnnIndex = _ht.sdnnIndex != null ? _ht.sdnnIndex : null; // mean of per-5-min SDNN
    summary.rmssdEpochMedian = _ht.rmssd != null ? _ht.rmssd : null;
    // body-position / posture series (ACC) → array of {tMs, pos}
    summary.posture = _ecgPostureSeries(json, t0Ms);
    summary.postureGrid = _postureGrid(json, node, t0Ms);
    // T2: single-signal sleep-stage fractions for cross-node consistency checking.
    // (Absent when staging was suppressed for an ambulatory recording — never folded as 0.)
    if (!_sleepSuppressed && json.sleep && json.sleep.stageMinutes && json.sleep.totalSleepMin > 0) {
      var _sm = json.sleep.stageMinutes,
        _tot = json.sleep.totalSleepMin;
      summary.remFraction = _sm.REM != null ? +(_sm.REM / _tot).toFixed(3) : null;
      summary.deepFraction = _sm.Deep != null ? +(_sm.Deep / _tot).toFixed(3) : null;
      /* DEEP-AUDIT-FOLLOWUPS §C2 — this leg divides by TOTAL SLEEP; the OxyDex leg further down
         divides by RECORDING. Naming the basis is what lets fuseStagingConsensus refuse to compare
         across them instead of silently treating the two as commensurate. */
      summary.remFractionBasis = 'sleep';
      summary.stagingMethod = 'ECG stage network over the beat series, single-signal estimate';
      /* SWREC (residue 2026-11-11-sleep-wake-vs-efficiency-unreconciled) — the sleep/wake quantity
         this leg PUBLISHES, carried so the fusion layer can print it beside OxyDex's own. Wake
         minutes sit inside the STAGED span, which is not the recording span OxyDex divides by, so
         the basis travels WITH the value and fuseSleepWakeReconciliation refuses to difference the
         two. A leg that published no Wake adds no key — never a 0. */
      if (_sm.Wake != null) {
        summary.wakeMin = _sm.Wake;
        summary.stagedSleepMin = _tot;
        summary.unstagedMin = json.sleep.unstagedMin != null ? json.sleep.unstagedMin : null;
        summary.sleepWakeQuantity = 'wakeMinutes';
        summary.sleepWakeValue = _sm.Wake;
        summary.sleepWakeUnit = 'min';
        summary.sleepWakeBasis = 'staged-span';
        summary.sleepWakeMethod = 'ECG stage network over the beat series, single-signal estimate';
      }
    } else if (!_sleepSuppressed && json.sleep && json.sleep.stagesReason) {
      /* KL-4d-2 — a long recording that holds no stage answer says why (`sleep.stagesReason`). The
         leg above then adds no fraction, and until this line nothing downstream could tell that
         case from an export that predates staging. The reason travels as text; it is never a
         number and it enters no fusion. */
      summary.stagingAbsentReason = String(json.sleep.stagesReason);
    }
  }
  if (node === 'GlucoDex') {
    var f = json.fusion || {};
    // whole-wear CV — kept as a FALLBACK for legacy exports without timeseries.cells
    /* DEEP-AUDIT-2026-07-11 §13: GlucoDex's LIGHT ganglior export — the one users are told to drop into
       the Integrator — writes its metrics under `glucose{}` (the 2026-07-04 enrichment). This read-chain
       only knew the RICH summary's `glycemic{}`, so glucoseCV resolved to null on EVERY ganglior export,
       and fuseAutonomicGlycemic then published a glucose⟷autonomic coupling computed from the ECG slope
       ALONE — 0.44 with n=0 and no glucose value in it, surfaced as the "Autonomic⟷glycemic" KPI. */
    summary.glucoseCV = _digNum(
      json,
      [
        ['glucose', 'cv'],
        ['glycemic', 'cv'],
        ['variability', 'cv'],
        ['glycemia', 'cv'],
        ['summary', 'cv']
      ],
      'glucoseCV',
      refused
    );
    summary.dawnSurge =
      // GlucoDex's light export writes glucose.dawn.medianDelta (present ⇒ ≥20 mg/dL, dawnPhenomenon);
      // the older read chain pointed only at pre-enrichment keys (riseMgdl is per-EVENT meta, not the
      // summary) and so resolved null for EVERY GlucoDex export — the un-fixed sibling of the §13
      // glucose.cv read-drift. medianDelta first, then the legacy shapes.
      _digNum(
        json,
        [
          ['glucose', 'dawn', 'medianDelta'],
          ['glucose', 'dawn', 'riseMgdl'],
          ['fusion', 'dawnSurge'],
          ['dawn', 'surge'],
          ['patterns', 'dawnPhenomenon', 'medianRiseMgdl']
        ],
        'dawnSurge',
        refused
      );
    summary.glucoseAutonomicCorrelation = json.reserved && json.reserved.glucoseAutonomicCorrelation != null ? json.reserved.glucoseAutonomicCorrelation : f.r != null ? f.r : null;
    summary.autonomicInstabilitySlope = json.reserved && json.reserved.autonomicInstabilitySlope != null ? json.reserved.autonomicInstabilitySlope : null;
    // CLAMP-SATURATION (GLUCODEX-FOLLOWUPS §2): a clipped CGM (Abbott Lingo 55–200, etc.) under-counts
    // below/above-range, so its clip-floor nocturnal_hypo events may be artifacts. Surface the fact +
    // DOWN-WEIGHT those events (the emitter stamps meta.clampFloor on the affected ones) so fusion trusts
    // them less. Absent clamp field (legacy/clean export) → null, no down-weight (back-compat).
    var _clamp = json.recording && json.recording.clamp;
    summary.clampSat =
      _clamp && _clamp.detected
        ? { vendor: _clamp.vendor || null, floor: _clamp.floor != null ? _clamp.floor : null, ceiling: _clamp.ceiling != null ? _clamp.ceiling : null, blindMetrics: _clamp.blindMetrics || [] }
        : null;
    if (_clamp && _clamp.detected) {
      for (var _ei = 0; _ei < events.length; _ei++) {
        var _ev = /** @type {any} */ (events[_ei]);
        if (_ev && _ev.impulse === 'nocturnal_hypo' && _ev.meta && _ev.meta.clampFloor) {
          // AUDIT-ONLY tag (NODE-RESIDUE-FOLLOWUPS-II §2, decided 2026-07-02): the conf ×0.5 on the next line is
          // the LOAD-BEARING down-weight (it flows through effConf → the noisy-OR → the posterior). clampFloor
          // itself is a provenance breadcrumb — grep-confirmed NOT read by fusion/render/export today — exactly
          // like the meta.derived note above. Do NOT assume it gates anything in the posterior until a reader + test land.
          _ev.clampFloor = true;
          if (typeof _ev.conf === 'number') _ev.conf = +(_ev.conf * 0.5).toFixed(3); // clip-floor hypo: trusted less (LOAD-BEARING)
        }
      }
    }
    // ── §3.1 INGEST the sliceable cell trace onto the floating axis ──────────
    // GlucoDex is ONE continuous node; cells[] let the Integrator window it to
    // each session's exact overlap. Cells carry absolute floating tMs → trust + sort,
    // no reconstruction. (Index-only cells reconstructed from t0Ms + idx·cadence.)
    var ts = json.timeseries || {};
    var t0c = ts.t0Ms != null ? ts.t0Ms : t0Ms;
    var cadMin = ts.cadenceMin != null ? ts.cadenceMin : null;
    seriesOut.cadenceMin = cadMin;
    seriesOut.cells = (Array.isArray(ts.cells) ? ts.cells : [])
      .map(function (cl) {
        /* §∅ — A CELL THAT NEVER DECLARED A FLAG IS NOT A CLEAN ONE. `cl.f != null ? cl.f : 0` stamped a
           missing flag as 0, which is GFLAG.OK: the value a verified measured reading carries. Every
           consumer downstream branches on that number, so the adapter decided an export that stated
           nothing about a cell had certified it. Unknown travels as null and `glucoseMetricsInWindow`
           decides, because an unknown flag cannot show a reading is not an artifact.
           `isFinite(null)` is TRUE (null coerces to 0), so the type is checked before the value. */
        return {
          tMs: cl.tMs != null ? cl.tMs : t0c != null && cl.i != null && cadMin != null ? t0c + cl.i * cadMin * 60000 : null,
          v: cl.v,
          f: typeof cl.f === 'number' && isFinite(cl.f) ? cl.f : null
        };
      })
      .filter(function (cl) {
        // a Low/High cell (GlucoDex flags 5 and 6) has a stamp and no value, and it is measured time
        return cl.tMs != null && (cl.v != null || cl.f === 5 || cl.f === 6);
      })
      .sort(function (a, b) {
        return a.tMs - b.tMs;
      });
    // a continuous CGM's true end is its last cell — extend the window so overlaps
    // against same-night ECG/Oxy sessions are computed against the whole wear.
    if (seriesOut.cells.length) {
      var lastCell = seriesOut.cells[seriesOut.cells.length - 1].tMs;
      endMs = endMs != null ? Math.max(endMs, lastCell) : lastCell;
    }
  }
  if (node === 'PulseDex' || node === 'HRVDex' || node === 'PpgDex') {
    // These nodes' bare hrv.time.{sdnn,rmssd} ARE whole-record (single-window or
    // short readings), so they're directly comparable to ECGDex's wholeRecord axis.
    summary.rmssd = _digNum(json, [['hrv', 'time', 'rmssd'], ['hrv', 'rmssd'], ['metrics', 'rmssd'], ['rmssd']], 'rmssd', refused);
    summary.sdnn = _digNum(json, [['hrv', 'time', 'sdnn'], ['hrv', 'sdnn'], ['metrics', 'sdnn'], ['sdnn']], 'sdnn', refused);
    summary.lfhf = _digNum(json, [['hrv', 'frequency', 'lfhf'], ['hrv', 'lfhf'], ['lfhf']], 'lfhf', refused);
    summary.hrvWindow = 'wholeRecord';
    /* ── RESPIRATION FROM THE OPTICAL NODE (Heron's cross-family trace, verified 2026-09-02) ──
       PpgDex computes an RSA respiration rate and EXPORTS it at `hrv.frequency.respRate` with its
       method string — a third estimate, mechanistically independent of ECGDex's ECG-RSA and
       MotionDex's chest-ACC. It reached no fusion, because `summary.respRateBrpm` was assigned at
       exactly two sites: `:365` inside `if (node === 'ECGDex')` and `:617` inside
       `if (node === 'MotionDex')`. This block — the one PpgDex actually flows through — already read
       `hrv.frequency.lfhf` and simply never read the sibling key beside it.
       ⚠️ TWO COMMENTS ASSERT THIS WAS ALREADY WIRED, AND BOTH ARE WRONG IN THE SAME WAY.
       `ppgdex-dsp.js`'s export block says *"the field the Integrator already reads … has assigned
       `summary.respRateBrpm = _hf.respRate` all along (link 3 was never missing)"*, and a brief
       records the same. True of ECGDex, false of PpgDex: the assignment they name is inside the
       ECGDex branch, so adding the field to PpgDex's export could never have been enough. A claim
       that a link exists, written from the producer's side, is how this stayed shut with the value
       computed, exported, and one `if` away from its consumer.
       Normalisation mirrors ECGDex exactly (`> 0` ⇒ 'not estimated' becomes null, never 0 bpm), and
       the guard leaves PulseDex/HRVDex untouched — neither exports the key, so both stay null. */
    var _frq = (json.hrv && json.hrv.frequency) || {};
    if (summary.respRateBrpm == null) {
      summary.respRateBrpm = _frq.respRate != null && _frq.respRate > 0 ? _frq.respRate : null;
      summary.respRateMethod = summary.respRateBrpm != null ? _frq.respRateMethod || 'RSA (PPG)' : null;
      if (summary.respRateBrpm == null) summary.respRateReason = _frq.respRateReason || null;
    }
    /* DEEP-AUDIT-2026-07-11 §14: HRVDex — THE HRV node — could never join the HRV consensus. Its export
       writes per-reading HRV under `measurements[]` (the 2026-07-04 SELF-INGEST enrichment); this chain
       only knew `hrv.time.*`, so summary.rmssd/sdnn were null on 100 % of HRVDex exports and
       fuseHRVConsensus's source filter dropped it every time — SILENTLY, with its rMSSD values sitting
       right there unread.
       Read them. But label the window HONESTLY: a Welltory capture is a short spot reading, and an
       export spans many of them, so their median is NOT the same quantity as an overnight whole-record
       rMSSD. Calling it 'wholeRecord' would let R8's like-window guard compare a month of morning
       readings against one night's ECG — a false comparison dressed as a consensus. It is tagged
       'measurementMedian' instead, which the guard then reports as a REASONED, VISIBLE exclusion
       (crossWindowExcluded) rather than the silent null it used to be. */
    if (summary.rmssd == null && Array.isArray(json.measurements) && json.measurements.length) {
      // a reading that the number check refuses must not enter the median
      var _spot = function (f) {
        return json.measurements
          .map(function (m) {
            return m ? m[f] : null;
          })
          .filter(function (v) {
            var why = _numRefusal(v, SUMMARY_RANGE[f][0], SUMMARY_RANGE[f][1]);
            if (why) refused.push({ field: f, reason: why, v: v });
            return v != null && !why;
          });
      };
      var _msd = _spot('sdnn');
      var _mrm = _spot('rmssd');
      var _med = function (a) {
        if (!a.length) return null;
        var b = a.slice().sort(function (x, y) {
          return x - y;
        });
        var h = b.length >> 1;
        return +(b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2).toFixed(2);
      };
      if (_mrm.length) summary.rmssd = _med(_mrm);
      if (_msd.length) summary.sdnn = _med(_msd);
      if (summary.rmssd != null || summary.sdnn != null) {
        summary.hrvWindow = 'measurementMedian';
        summary.hrvWindowNote = 'median of ' + json.measurements.length + ' spot readings — NOT an overnight whole-record value; not directly comparable to a wholeRecord HRV axis.';
      }
    }
    var _hq = _dig(json, ['quality', 'analyzablePct']);
    if (_hq == null) _hq = _dig(json, ['quality', 'coveragePct']);
    if (_hq == null) _hq = _dig(json, ['recording', 'coveragePct']);
    summary.hrvQualityPct = _hq;
    summary.hrvUnits = 'ms';
    // FU §2: the node self-reports a coverage/SQI lowConfidence flag on its whole-record HRV
    // (PpgDex §3 gate; harmless null→false for PulseDex/HRVDex) — carried onto the summary so the
    // HRV-consensus can down-weight a sparse night even when its analyzablePct clears QFLOOR.
    summary.hrvLowConfidence = !!_dig(json, ['hrv', 'time', 'lowConfidence']);
    // PpgDex carries limb-worn ACC posture (lower reliability than a chest strap) —
    // expose it as a posture series so it can be a positional-apnea FALLBACK when no
    // ECGDex chest-ACC is present. Tagged via postureSource so the fusion down-weights it.
    if (node === 'PpgDex') {
      summary.posture = _ecgPostureSeries(json, t0Ms);
      summary.postureGrid = _postureGrid(json, node, t0Ms);
      summary.postureSource = 'limb-acc';
      // OXYDEX-PULSE-RESOURCING §Phase 2: the optical site + the WAVEFORM-derived pulse HR. Only a
      // `site:'finger'` PpgDex export is the O2Ring's own pleth — the honest leg fusePulseCrossCheck
      // compares against the ring's smoothed 1 Hz pulse.
      /* The `|| 'wrist'` default is load-bearing for the dedupe rule above (:1561 states why), so it
         stays. What it cannot do alone is tell a reader WHO said 'wrist': the export, or this line.
         `siteSource` answers that, and it never claims an observation the export did not carry.
         `'integrator-default'` means the export declared no site at all. The node's own
         `recording.siteSource` ('declared' when the wearer said so, 'device-default' when the
         optical layout implied it) rides through unchanged otherwise. */
      var _siteRaw = _dig(json, ['recording', 'site']);
      summary.site = _siteRaw || 'wrist';
      summary.siteSource = _siteRaw ? _dig(json, ['recording', 'siteSource']) || 'export' : 'integrator-default';
      summary.pulseHr = _dig(json, ['hrv', 'time', 'hr']);
      // OXYDEX-PULSE-RESOURCING §Phase 3: the finger-waveform WHOLE-RECORD HRV (ms — real RR-interval
      // RMSSD/SDNN). fuseHrvResource publishes these as the honest, ring-context HRV that SUPERSEDES the
      // O2Ring 1 Hz bpm-proxy when a finger capture exists. sdnnRobust is the cross-node-comparable SDNN
      // (quality-gated per-5-min median, ~+3.5% vs ECG truth per the PpgDex export's own sdnnNote).
      summary.rmssdMs = _dig(json, ['hrv', 'time', 'rmssd']);
      summary.sdnnRobustMs = _dig(json, ['hrv', 'time', 'sdnnRobust']);
      summary.sdnnMs = _dig(json, ['hrv', 'time', 'sdnn']);
      summary.hrvLowConfidence = _dig(json, ['hrv', 'time', 'lowConfidence']);
      // OXYDEX-PULSE-RESOURCING §Phase 4: the finger-PPI CVHR (events/h, autonomic apnea correlate).
      // DISTINCT field from ECGDex's `summary.cvhrIndex` on purpose — the PB-consensus _pbObserver reads
      // `cvhrIndex` (ECGDex/OxyDex/CPAPDex only), so a separate name keeps that consensus + its fixtures
      // byte-identical while fuseCvhrCorroboration corroborates this against the ECGDex cardiac CVHR.
      summary.cvhrIndexWave = _dig(json, ['apnea', 'cvhrIndex']);
      /* …and WHY, when there is no index. PpgDex names its CVHR refusal since #3220 (`beats 42 < 60`,
         `span 99 s < 120 s`, `tt/nn length mismatch …`, `clock-seam`, `implausible-span`) and attaches
         `apnea.cvhrReason` exactly when `apnea.cvhrIndex` is null. Without this line the fusion below
         cannot tell a refused finger leg from an absent one, because it would be reading a null with
         nothing beside it — the same shape #3220 removed one node upstream. */
      summary.cvhrWaveReason = _dig(json, ['apnea', 'cvhrReason']);
      // FU §2: 3-LED optical consensus (% of kept beats where ≥2/3 channels agree) — a whole-
      // record optical trust axis folded into the HRV-consensus gate alongside the per-event floor.
      summary.ledAgreementPct = _dig(json, ['quality', 'ledAgreementPct']);
      // SQI FLOOR (NODE-RESIDUE-FOLLOWUPS §3): categorically down-weight UNUSABLE-quality PpgDex
      // events (a noisy autonomic_surge / motion_artifact_segment is trusted less), MIRRORING the
      // GlucoDex clamp-floor loop above. effConf already tapers a surge PROPORTIONALLY by sqi in the
      // noisy-OR; this adds a hard floor for the noisy tail so a beat window too noisy to trust barely
      // corroborates. sqi PRESERVED (R7 — rides alongside conf); sqi==null / ≥floor → untouched.
      // NO SYMMETRIC ECGDex FLOOR — INTENTIONAL, not an oversight (NODE-RESIDUE-FOLLOWUPS-II §1, decided
      // 2026-07-02). ECGDex surges ALSO carry per-event sqi and effConf already tapers them proportionally,
      // but the categorical floor is PpgDex-ONLY on purpose: PpgDex is limb-worn OPTICAL (Polar Verity Sense),
      // motion-prone, its sqi legitimately dips into the unusable tail → the extra categorical distrust is
      // warranted; ECGDex is a CHEST STRAP (Polar H10) whose sqi rarely reaches < PPG_SQI_FLOOR on a real
      // recording, so a floor would almost never fire and effConf's smooth taper suffices. Different sensor
      // physics → different treatment; deliberately NOT a shared NODE_SQI_FLOOR table. See EVENT-LEXICON §6.10.
      for (var _pi = 0; _pi < events.length; _pi++) {
        var _pe = /** @type {any} */ (events[_pi]);
        if (_pe && _pe.sqi != null && isFinite(_pe.sqi) && _pe.sqi < PPG_SQI_FLOOR) {
          // AUDIT-ONLY tag (NODE-RESIDUE-FOLLOWUPS-II §2): the conf ×0.5 on the next line is the LOAD-BEARING
          // down-weight (flows through effConf → noisy-OR → posterior); sqiFloor is a provenance breadcrumb,
          // grep-confirmed NOT read by fusion/render/export today — mirrors the meta.derived note above.
          _pe.sqiFloor = true;
          if (typeof _pe.conf === 'number') _pe.conf = +(_pe.conf * 0.5).toFixed(3); // unusable-SQI PPG event: trusted less (LOAD-BEARING)
        }
      }
    }
  }
  if (node === 'CPAPDex') {
    // PAP therapy node-export. metrics = night-level pooled surface; the
    // device-scored apnea/hypopnea ganglior_events are the strongest AHI on the
    // bus, so estAHI is published as device-scored (not a CVHR/desat estimate).
    var cm = json.metrics || {};
    summary.residualAHI = cm.residualAHI != null ? cm.residualAHI : null;
    summary.centralIndex = cm.centralIndex != null ? cm.centralIndex : null;
    summary.obstructiveIndex = cm.obstructiveIndex != null ? cm.obstructiveIndex : null;
    summary.hypopneaIndex = cm.hypopneaIndex != null ? cm.hypopneaIndex : null;
    summary.periodicBreathingPct = cm.periodicBreathingPct != null ? cm.periodicBreathingPct : null;
    summary.largeLeakPct = cm.largeLeakPct != null ? cm.largeLeakPct : null;
    summary.medianPressure = cm.medianPressure != null ? cm.medianPressure : null;
    summary.therapyHours = json.recording && json.recording.therapyHours != null ? json.recording.therapyHours : null;
    // §6 (DEEP-AUDIT-2026-07-14): honor the NODE's night-level mode, never resurrect sessions[0].mode — the
    // per-session label CPAPDex deliberately retired (it flipped 7× across 182 real nights; the node forces
    // metrics.mode=null). Reading sessions[0].mode surfaced a value the node chose to null.
    summary.mode = json.metrics && json.metrics.mode != null ? json.metrics.mode : null;
    summary.estAHI = cm.residualAHI != null ? cm.residualAHI : null; // device-scored AHI — strongest apnea truth in the bus
    summary.ahiSource = 'device-scored';
    /* INTEGRATOR-COMPARATORS A1 — the breathing rate of the mask-on hours. The PAP device derives it
       from its own flow sensor, so it is the reference that the surrogates of the other nodes answer to.
       It is a rate the DEVICE states: this node counts no breath in the flow. */
    summary.respRateBrpm = cm.respRateMedian != null && cm.respRateMedian > 0 ? cm.respRateMedian : null;
    summary.respRateMethod = summary.respRateBrpm != null ? cm.respRateMethod || 'cpap-flow' : null;
    if (summary.respRateBrpm == null) summary.respRateReason = cm.respRateReason || null;
    // body-position passthrough if a future PAP firmware embeds it in event meta
    summary.posture = _ecgPostureSeries(json, t0Ms);
  }
  if (node === 'OxyDex') {
    // OXYDEX-PULSE-RESOURCING §Phase 2: surface the ring's SMOOTHED 1 Hz pulse HR (stats.meanHr) so
    // fusePulseCrossCheck can hold it up against a finger-PpgDex WAVEFORM HR. This is the DEVICE leg,
    // not the honest one — §5: the 1 Hz field is never ground truth, only the compared-against value.
    // ⚠️ ROUTING (corrected — INTEGRATOR-OXYDEX-ADAPTER-GAP §4.1, verified on the real corpus): this
    // branch is NOT the live OxyDex path. `normalizeFile` intercepts EVERY OxyDex shape at the
    // `json.nights || json.desatProfile || json.hr_spikes || Array.isArray(json)` test and routes it to
    // adaptOxyDex — the envelope always carries `nights` (oxydex-dsp.js:5604) and a bare single-night
    // object always carries `hr_spikes` (:5733), so the predicate cannot miss. All 7 corpus exports
    // (incl. the synthetic golden) take adaptOxyDex. Keep the two summaries RECONCILED anyway: this
    // branch is the fallback for any future OxyDex-shaped payload that fails that predicate.
    summary.pulseHr1Hz = _dig(json, ['stats', 'meanHr']);
    // OXYDEX-PULSE-RESOURCING §Phase 3: the ring's own 1 Hz HRV PROXIES (bpm-DOMAIN — RMSSD/SD of the
    // pulse RATE, NOT RR intervals). fuseHrvResource carries them ALONGSIDE the finger-waveform ms-HRV
    // for continuity; it never averages across the unit boundary (bpm ≠ ms). `hrv.hrSdnn` is hrVarSd.
    summary.rmssd1Hz = _dig(json, ['hrv', 'rmssd']);
    summary.hrVarSd1Hz = _dig(json, ['hrv', 'hrSdnn']);
  }
  if (node === 'MotionDex') {
    // Motion / IMU node-export (APNEA-TYPING-FUSION-2026-07-18 §1.1). The per-epoch respiratory-EFFORT
    // series is the apnea-typing input; the scalars are the night-level motion surface. Everything here is
    // additive + null-tolerant — a night with no MotionDex simply carries none of it and the typing
    // degrades to "not typed" (nodes are independent; MotionDex is OPTIONAL to the Integrator).
    var mo = json.motion || {};
    summary.supineFrac = mo.supineFrac != null ? mo.supineFrac : null;
    summary.dwellFrac = mo.dwellFrac || null;
    summary.immobileFrac = mo.immobileFrac != null ? mo.immobileFrac : null;
    summary.movementIndex = mo.movementIndex != null ? mo.movementIndex : null;
    summary.respRateBrpm = mo.respRateBrpm != null ? mo.respRateBrpm : null;
    /* READ WHAT THE NODE DECLARED, with the historical string as fallback (residue
       `2026-09-02-motiondex-respratemethod-unexported`). This hardcoded over whatever MotionDex said,
       so the fusion could never attribute a rate to the estimator that produced it — while the ECGDex
       leg at `:366` twelve lines up has always read `_hf.respRateMethod`. Two sibling call sites
       behaving differently was the tell; they now behave the same. */
    summary.respRateMethod = summary.respRateBrpm != null ? mo.respRateMethod || 'chest-ACC (thoraco-abdominal)' : null;
    if (summary.respRateBrpm == null) summary.respRateReason = mo.respRateReason || null;
    summary.motionSqi = mo.sqi != null ? mo.sqi : null;
    summary.effortSeries = _motionEffortSeries(json, t0Ms);
    summary.effortCadenceSec = mo.effortCadenceSec != null ? mo.effortCadenceSec : null;
    // per-epoch movement track (§2.4 HRV gate). `moving` is TRI-STATE — null = accelerometer not
    // recording, which must never be counted as "still" (a gap would otherwise buy a quiet night).
    summary.activitySeries = _motionActivitySeries(json, t0Ms);
    summary.activityCadenceSec = mo.activityCadenceSec != null ? mo.activityCadenceSec : null;
    // MotionDex publishes posture as run-length `posture_change` events — expand them into the SAME
    // { tMs, pos } series ECGDex/PpgDex use, so the existing positional-apnea path consumes it directly.
    // (§1.2. This previously called _ecgPostureSeries, which reads json.acc / json.timeseries.acc —
    // fields a MotionDex export does not carry — so it silently produced an empty series.)
    summary.posture = _motionPostureSeries(json, t0Ms);
    summary.postureGrid = _postureGrid(json, node, t0Ms);
    if (summary.posture && summary.posture.length) summary.postureSource = 'motion-acc';
  }
  // TCH (INTEGRATOR-THREE-CORNERED-HAT §1): carry the per-epoch HRV/HR SERIES so the
  // fusion layer can run a three-cornered-hat across nodes (TCH needs aligned series,
  // not the whole-record scalars above). motion = per-epoch motionIndex (the co-motion
  // proxy for the correlated-TCH rho, finding §1). Additive + null-tolerant; a node with
  // no epoch grid simply carries no series and TCH degrades to pairwise consensus.
  var _tchEps = _hatEpochs(json, t0Ms);
  if (_tchEps) seriesOut.hrvEpochs = _tchEps;
  /* THE OXIMETER'S PRIMARY SIGNAL, NOW THAT IT LEAVES THE NODE (OXYDEX-SPO2-SERIES).

     OxyDex exported SpO2 nowhere until 2026-07-31: the timeseries block was 89 five-minute epochs of
     {hr, motionIndex} for a night in which the device recorded ~26,500 samples. The series now ships
     at 1 Hz — and until this reader existed the fusion still could not see it, so the field benefited
     analysis scripts only. A producer with no consumer is half a change.

     CARRIED, NOT RESAMPLED. The grid is uniform from `startEpochMs` at `hz`, so a consumer derives an
     absolute stamp by index and nothing here needs to interpolate. `null` is preserved as `null`: a
     second the device never reported is not 0 — which reads as the most severe desaturation physically
     possible — and not the previous value, which reads as stable oxygen. Resampling onto some other
     grid HERE would have to invent a rule for those holes, and the honest rule is to hand the caller
     the holes.

     NULL-TOLERANT AND ADDITIVE, like every series above: a node without the block (an export predating
     the field, or a night with no usable SpO2) simply carries none. */
  var _sp = json.timeseries && json.timeseries.spo2;
  if (_sp && Array.isArray(_sp.values) && _sp.values.length && t0Ms != null) {
    // ∅ A rate the export did not declare is null, never the nominal 1 Hz: every stamp derived from this grid rests on it.
    var _hz = _sp.hz != null && isFinite(_sp.hz) && _sp.hz > 0 ? _sp.hz : null;
    seriesOut.spo2 = {
      hz: _hz,
      t0Ms: t0Ms,
      // Sanitised on the way in: a non-finite entry becomes an explicit hole rather than a NaN that
      // would propagate silently through whatever consumes it.
      values: _sp.values.map(function (v) {
        return v != null && isFinite(v) ? v : null;
      })
    };
  }
  var _resp = _respSeries(json, node);
  if (_resp) seriesOut.resp = _resp;
  var _hrs = _hrSeries(json, node);
  if (_hrs.ser) seriesOut.hr = _hrs.ser;
  else if (_hrs.reason) summary.hrSeriesReason = _hrs.reason;
  var _bis = _beatIntervalSeries(json, node);
  if (_bis.ser) seriesOut.beatDiff = _bis.ser;
  if (_bis.reason) summary.beatDiffReason = _bis.reason;
  if (_bis.night) summary.beatIntervals = _bis.night;
  var _clk = _nodeClockFields(json, false);
  var _sts = _stageSeries(json, node, t0Ms);
  ['stage', 'motionVote', 'posture'].forEach(function (key) {
    if (!_sts[key]) return;
    if (_sts[key].pts) seriesOut[key] = _sts[key];
    else (summary.stageSeriesReasons = summary.stageSeriesReasons || {})[key] = _sts[key].reason;
  });
  /* The settled span and the grid the node computed on. Null on an export that predates the floor. */
  var _jr = json.recording || {};
  var _span =
    Number.isFinite(_jr.computeStartMs) && Number.isFinite(_jr.computeEndMs)
      ? { startMs: _jr.computeStartMs, endMs: _jr.computeEndMs, gridStartMs: Number.isFinite(_jr.epochGridStartMs) ? _jr.epochGridStartMs : null, gridSource: _jr.epochGridSource || null }
      : null;
  var _tchMod = _span ? null : _tchEngine();
  var _spanLost = !!(_tchMod && _tchMod.windowLostInScrub(json));
  if (refused.length) summary.refusedReads = refused;
  var _envRecs = [
    {
      computeSpan: _span,
      /* Present only on an export whose scrub deleted the span: a lost window is not an old export. */
      computeSpanLost: _spanLost || undefined,
      node: node,
      label: node + (t0Ms != null ? ' · ' + fmtDayShort(t0Ms) : ' · date unknown'),
      dateStr: t0Ms != null ? fmtDate(t0Ms) : null,
      t0Ms: t0Ms,
      endMs: endMs,
      offsetMin: offsetMin,
      dateUnknown: dateUnknown,
      // WHERE THIS RECORDING'S TIMING CAME FROM — plumbed from the node export's top-level
      // `timingSource` (ppgdex-dsp.js:3333; also accepted under hostAxis for a raw export). WITHOUT
      // THIS the field never reaches the fusion recs, so every drawn-axis guard downstream — closure's
      // §F3 filter AND _tchHat — reads `undefined` and keeps a leg that carries NO timing (proven: a
      // `timingSource:'none'` PpgDex was spent as a full TCH corner). 'none' = drawn axis, no host
      // anchors; 'host'/'device+host'/'device'/null = usable. WEARABLE-HOST-AXIS-FOLLOWUPS §F1/§F3.
      /* `quality.timingSource` ADDED 2026-08-17 — WITHOUT IT THIS GUARD WAS INERT. The chain read the
         top level and `hostAxis`; PpgDex writes it under `quality` (verified on a real export:
         `quality.timingSource === 'device+host'`, top level ABSENT). So every node resolved to `null`
         and both drawn-axis guards downstream — closure's §F3 filter and `_tchHat` — excluded NOBODY
         on the whole trio corpus. The comment above cites `ppgdex-dsp.js:3333` for a top-level field;
         that line is `buildEpochs` today, so the reference drifted and the path was never re-checked
         against an actual export. */
      timingSource: _clk.timingSource,
      /* CPAP-CLOCK-CONSUMER §5: the clock alignment the node MEASURED and declared (CPAPDex, from the
         box's companion file). Carried verbatim; `runFusion` decides whether to apply it. An export
         without it reads null and takes rung 3, the fitted path, exactly as before. */
      clockAlignment: json.recording && json.recording.clockAlignment && typeof json.recording.clockAlignment === 'object' ? json.recording.clockAlignment : null,
      events: events,
      series: seriesOut,
      summary: summary,
      /* ∅ ID-2 A3 — `null` when no event channel reached this adapter. `0` is the count of an
         EMPTY channel, which the node wrote and left empty, and the word beside it says which case
         a reader holds. Every surface that prints this count reads `eventsChannel` first. */
      nEvents: r.channel === 'absent' ? null : events.length,
      eventsChannel: r.channel,
      /* ∅ A3 — the stampless drops this adapter MEASURED, with the only cause this path has.
         `total: 0` says the adapter read every event in the envelope. A record from an adapter that
         never counted publishes `null` here, and an unknown count is not a zero. ID-2: an absent
         channel holds no events to drop, so the count refuses under its own cause and never says
         that this path read every event of a channel that never existed. */
      nEventsDropped: r.channel === 'absent' ? { total: null, reason: 'no-event-channel' } : { total: r.nDropped, reason: 'no-stamp' },
      /* IZ-1 — the `t`-only rows this adapter REFUSED to date, in a field of their own. The row has
         a readable clock time, so `no-stamp` is not its cause: the file declared no start, and a
         sibling row's stamp is not a date for it. `total: 0` says no row took that refusal. */
      nEventsUndated: r.channel === 'absent' ? { total: null, reason: 'no-event-channel' } : { total: r.nNoAnchor, reason: 'no-date-anchor' },
      // P8/kernel: carry the source build's physiology-kernel stamp so the fusion can
      // detect a node built against a DIFFERENT rulebook (cross-deployment drift).
      kernelHash: _kernelHash(json.kernel),
      kernelVersion: _kernelVersion(json.kernel),
      // P9: retain ONLY the raw event array (the sole downstream consumer is _recSig's
      // stampless-dedup signature). Storing the whole `json` kept multi-MB timeseries /
      // morphology arrays alive per recording — and duplicated series.cells (already in
      // seriesOut) — bloating memory on large / multi-night batches. Slim it.
      // EXPORT-IDENTITY-FOLLOWUPS-II §1: carry the identity-free recording.contentId so dedupeRecs can
      // dedup on exact content identity (strongest signal) when the emitter stamped one; null = legacy export.
      contentId: (json.recording && json.recording.contentId) || null,
      // E5 — the instrument the export names (PpgDex writes it; null: the export names none)
      recDevice: (json.recording && typeof json.recording.device === 'string' && json.recording.device) || null,
      /* §6.2 — SPARSE coverage travels so overlap can be judged on RECORDED time (recSegments /
         segmentsOverlap). Null for every node that records continuously, which is all of them today
         except HRVDex — the envelope path is unchanged for those. */
      coverage: (json.recording && json.recording.coverage) || null,
      .../** @type {any} */ (_endingOf(json.recording) ? { ending: _endingOf(json.recording) } : {}),
      /* FINISHED-WORK-IMPROVEMENTS §A 2b — RTC verification fields the source node's export declares
         when a `*_rtclog.csv` sidecar was matched (see 2a in oxydex-dsp.js). Carried onto the rec so
         the clock-skew path can DECLARE (not silently correct) a large `|rtcOffsetS|` as a finding
         with `source:'rtc-readback'` and VETO a rec whose ring RTC reset mid-recording (a reset's
         offset is unmeasured by definition — the rec's placement is FLAGGED, never auto-shifted).
         Absent on every non-OxyDex node and on OxyDex nights that carried no sidecar — the rec keeps
         its historical shape and existing fixtures do not move. */
      rtcOffsetS: _clk.rtcOffsetS,
      rtcVerifiedAtMs: _clk.rtcVerifiedAtMs,
      rtcResetSuspect: _clk.rtcResetSuspect,
      /* THE RECORDED-SEAM CHANNEL (see `_nodeSeamChannel` above). BOTH keys ride on every rec,
         measured or not, so no consumer downstream can read an absent key as a clean night. */
      seams: _clk.seams,
      seamsReason: _clk.seamsReason,
      /* §F6 — a SLIM beat array, so beat-level timing is reachable inside the fusion.
         P9 above dropped the whole `json` because keeping multi-MB timeseries alive per recording
         bloated multi-night batches, and that decision stands: this carries beat INSTANTS only, as a
         packed Float64Array, and nothing else from `timeseries`. A 7 h night is ~30 k beats ≈ 240 kB,
         against the several MB the full block cost. Null for every node that emits no interval series. */
      beats: _beatTimes(json, t0Ms),
      /* ∅ ID-2 A2 — the comparable-content digest, computed here because the envelope does not
         survive this adapter. `_recSig` reads it when a stampless record carries no event and no
         HRV channel to sign with. */
      raw: { ganglior_events: json.ganglior_events || json.events || null, sig: _sigContent(json) },
      _src: filename
    }
  ];
  /* §8 / §12 — the SECOND emitter lands here: a recording-level `measurement` map (ECGDex today) is consumed
     exactly as adaptOxyDex consumes a night's, into REFS on the rec. The join is the export's
     recording.contentId; the scalars are the consensus-axis numbers this adapter already read
     (summary.rmssd/sdnn = wholeRecordRMSSD/SDNN — a light export has no hrv block, so the scalars are null
     and only the block's own legs are checked). Conditional: a node without the block adds no key. */
  if (json.measurement && typeof json.measurement === 'object') {
    var _measEnv = consumeMeasurements(
      { measurement: json.measurement, contentId: (json.recording && json.recording.contentId) || null },
      { rmssd: summary.rmssd != null ? summary.rmssd : null, sdnn: summary.sdnn != null ? summary.sdnn : null }
    );
    if (_measEnv) _envRecs[0].measurements = _measEnv;
  }
  return _envRecs;
}

/* INTEGRATOR-COMPARATORS A1 — THE BREATHING RATE OVER THE NIGHT, in one shape for the four nodes that
   state one. `tMs` is the START of a window of `winSec`, with one window each `epochSec`. A null `brpm`
   is a window that gave no rate, and it stays in the list, so a reader can count it (∅: never a 0).
   A point without an instant of its own is not dated here: it is left out. Null when the export carries
   no series, which is each export from before this field. */
var RESP_CELL_SEC = 300;
function _respSeries(json, node) {
  var src = null,
    epochSec = null,
    winSec = null,
    rateOf = null;
  var ts = json.timeseries || {};
  if (node === 'CPAPDex') {
    src = ts.respRate;
    epochSec = winSec = ts.respRateEpochSec;
  } else if (node === 'MotionDex') {
    var mo = json.motion || {};
    src = mo.respRateSeries;
    epochSec = mo.respRateEpochSec;
    winSec = mo.respRateWindowSec;
  } else if (node === 'ECGDex' || node === 'PpgDex') {
    // `resp` is the name in the envelope, `respRate` the name in the rich export of the ECGDex page.
    src = ts.epochs;
    epochSec = winSec = RESP_CELL_SEC;
    rateOf = function (e) {
      return e.resp !== undefined ? e.resp : e.respRate;
    };
  }
  if (!Array.isArray(src) || !(epochSec > 0) || !(winSec > 0)) return null;
  var pts = [];
  src.forEach(function (e) {
    if (!e || typeof e.tMs !== 'number' || !isFinite(e.tMs)) return;
    var v = rateOf ? rateOf(e) : e.brpm;
    pts.push({ tMs: e.tMs, brpm: typeof v === 'number' && isFinite(v) && v > 0 ? v : null });
  });
  pts.sort(function (a, b) {
    return a.tMs - b.tMs;
  });
  // A series with no rate at all is not a series: the node's own reason stands in its summary.
  return pts.some(function (p) {
    return p.brpm != null;
  })
    ? { epochSec: epochSec, winSec: winSec, pts: pts }
    : null;
}

/* INTEGRATOR-COMPARATORS A3 — THE BEAT INTERVALS OF THE CHEST STRAP, computed from the ECG against the
   ones its firmware wrote. ECGDex pairs them, because an export holds no firmware interval; this reads
   what ECGDex stated and derives no agreement of its own. A record with no comparison says why. */
function _beatIntervalSeries(json, node) {
  if (node !== 'ECGDex') return {};
  var v = json.validation;
  if (!v || v.source !== 'device-rr') return { reason: 'no-firmware-intervals' };
  var num = function (x) {
    return typeof x === 'number' && isFinite(x) ? x : null;
  };
  var al = v.alignment || {};
  var night = {
    nSelf: num(v.beatsCompared),
    nFirmware: num(v.nDevice),
    dMeanPct: num(v.dMeanPct),
    dRmssdPct: num(v.dRMSSDPct),
    dSdnnPct: num(v.dSDNNPct),
    sampleMs: num(al.sampleMs)
  };
  if (v.devReason) return { reason: 'no-finite-firmware-interval' };
  var ep = v.epochs;
  if (!ep || !Array.isArray(ep.pts) || !(ep.epochSec > 0)) return { night: night, reason: 'no-interval-series-in-export' };
  if (night.sampleMs == null) night.sampleMs = num(ep.sampleMs);
  var pts = ep.pts
    .filter(function (p) {
      return p && num(p.tMs) != null;
    })
    .map(function (p) {
      return {
        tMs: p.tMs,
        nSelf: num(p.nSelf),
        nDev: num(p.nDev),
        nPair: num(p.nPair),
        diffMs: num(p.diffMs),
        absMs: num(p.absMs),
        wrongAbsMs: num(p.wrongAbsMs),
        reason: p.reason || null
      };
    });
  if (!ep.pts.length) return { night: night, reason: ep.reason || 'no-window-in-export' };
  // A window with no date has no place on the graph, but it stays in the count of windows.
  return { night: night, ser: { epochSec: ep.epochSec, winSec: ep.epochSec, pts: pts, undated: ep.pts.length - pts.length } };
}

/* INTEGRATOR-COMPARATORS A4 — SLEEP AND POSTURE OVER THE NIGHT. Each reader gives `{ epochSec, pts }`, where a
   point holds one class, or null with a reason. A record that gives none holds the reason alone.
     stage       sleep stage of the node: `cls` is wake, nrem or rem; the ring knows only wake and sleep
     motionVote  the vote of the chest accelerometer, taken by ECGDex: wake, sleep, or null when it abstains
     posture     supine, prone, lateral or upright. No record gives the
                 sign of the side axis, so `left` and `right` of an older export read as lateral. */
var STAGE_CLS = { wake: 'wake', nrem: 'nrem', light: 'nrem', deep: 'nrem', rem: 'rem', asleep: 'sleep' };
var POSTURE_CLS = { supine: 'supine', prone: 'prone', lateral: 'lateral', left: 'lateral', right: 'lateral', upright: 'upright' };
/* ∅ A file with the old axis rule can exchange upright and side, so a window of these two has no class. Back and
   front read the Z axis alone, and keep theirs. `POSRATE_AXIS_RULE` stands below, and each call comes after it. */
function _postureCls(word, oldAxis) {
  var c = POSTURE_CLS[word] || null;
  return oldAxis && (c === 'lateral' || c === 'upright') ? null : c;
}
/* The reason of a source with no answer at all: the reason that most of its windows give, and the first
   one on a tie. One odd window at the start of a night does not speak for the night. */
function _topReason(pts) {
  var n = new Map(),
    top = null;
  pts.forEach(function (p) {
    var why = p.reason || 'no-window-with-a-class';
    n.set(why, (n.get(why) || 0) + 1); // absence-ok: a tally of windows per reason
  });
  n.forEach(function (count, why) {
    if (top == null || count > n.get(top)) top = why;
  });
  return top;
}
function _clsSeries(epochSec, pts, noneReason) {
  var dated = pts.filter(function (p) {
    return p.tMs != null && isFinite(p.tMs);
  });
  if (!dated.length) return { reason: pts.length ? 'no-dated-window' : noneReason };
  var any = dated.some(function (p) {
    return p.cls != null;
  });
  return any ? { epochSec: epochSec, pts: dated } : { reason: _topReason(dated) };
}
function _runPts(runs, stepMs) {
  var out = [];
  runs.forEach(function (r) {
    // Each point sits at the start of its step. A run is a whole number of steps long.
    for (var k = 0; k < Math.round((r.endMs - r.startMs) / stepMs); k++) out.push({ tMs: r.startMs + k * stepMs, cls: r.cls, reason: r.reason });
  });
  return out;
}
function _ringSleepSeries(night, t0Ms) {
  var sw = night && night.newMetrics && night.newMetrics.sleepWake;
  if (!sw || !Array.isArray(sw.segments) || !(sw.epochSec > 0) || !(sw.nEpochs > 0)) return { reason: 'no-stage-series-in-export' };
  if (t0Ms == null) return { reason: 'no-dated-window' };
  var runs = sw.segments.map(function (g, i) {
    var next = sw.segments[i + 1],
      cls = STAGE_CLS[String(g.stage).toLowerCase()] || null;
    return {
      startMs: t0Ms + g.tMin * 60000,
      endMs: t0Ms + (next ? next.tMin * 60000 : sw.nEpochs * sw.epochSec * 1000),
      cls: cls,
      reason: cls ? null : 'no-pulse-and-no-motion'
    };
  });
  return _clsSeries(sw.epochSec, _runPts(runs, sw.epochSec * 1000), 'no-stage-series-in-export');
}
function _stageSeries(json, node, t0Ms) {
  var ts = (json && json.timeseries) || {},
    out = /** @type {Record<string, any>} */ ({});
  if (node === 'EEGDex') {
    var hyp = json.sleep && json.sleep.hypnogram;
    out.stage = Array.isArray(hyp)
      ? _clsSeries(
          30,
          hyp.map(function (e) {
            var c = STAGE_CLS[String(e.stage).toLowerCase()] || null;
            return { tMs: e.tMs, cls: c, reason: c ? null : e.absentReason || 'no-stage' };
          }),
          'no-stage-series-in-export'
        )
      : { reason: 'no-stage-series-in-export' };
  }
  if (node === 'ECGDex') {
    var at = function (tMin) {
      return t0Ms == null || tMin == null ? null : t0Ms + tMin * 60000;
    };
    var stg = Array.isArray(ts.sleepStages) ? ts.sleepStages : null,
      eps = Array.isArray(ts.epochs) ? ts.epochs : [];
    out.stage = stg
      ? _clsSeries(
          300,
          stg.map(function (e) {
            var c = STAGE_CLS[String(e.stage).toLowerCase()] || null;
            return { tMs: at(e.tMin), cls: c, reason: c ? null : 'no-stage' };
          }),
          (json.sleep && json.sleep.stagesReason) || 'no-stage-series-in-export'
        )
      : { reason: (json.sleep && json.sleep.stagesReason) || 'no-stage-series-in-export' };
    var voted = eps.filter(function (e) {
      return e && e.motionVote !== undefined;
    });
    out.motionVote = _clsSeries(
      300,
      voted.map(function (e) {
        var c = e.motionVote === 'wake' || e.motionVote === 'sleep' ? e.motionVote : null;
        return { tMs: at(e.tMin), cls: c, reason: c ? null : e.motionVote === 'ambiguous' ? 'ambiguous-motion' : e.motionVoteReason || e.motionIndexReason || 'no-accelerometer' };
      }),
      'no-motion-vote-in-export'
    );
    var oldEcg = ts.postureRule !== POSRATE_AXIS_RULE;
    out.posture = _clsSeries(
      300,
      eps.map(function (e) {
        var c = _postureCls(e.position, oldEcg);
        return { tMs: at(e.tMin), cls: c, reason: c ? null : POSTURE_CLS[e.position] ? 'old-axis-rule' : e.positionReason || 'no-accelerometer' };
      }),
      'no-posture-series-in-export'
    );
    if (out.posture.pts && oldEcg) out.posture.oldAxis = true;
  }
  if (node === 'MotionDex') {
    var mo = json.motion || {},
      oldMotion = mo.postureRule !== POSRATE_AXIS_RULE,
      runs = Array.isArray(mo.postureRuns) ? mo.postureRuns : null;
    out.posture = runs
      ? _clsSeries(
          30,
          _runPts(
            runs.map(function (r) {
              var c = _postureCls(r.pos, oldMotion);
              return { startMs: r.startMs, endMs: r.endMs, cls: c, reason: !c && POSTURE_CLS[r.pos] ? 'old-axis-rule' : r.reason || null };
            }),
            30000
          ),
          'no-posture-series-in-export'
        )
      : { reason: 'no-posture-series-in-export' };
    if (out.posture.pts) out.posture.stream = mo.postureStream || null;
    if (out.posture.pts && oldMotion) out.posture.oldAxis = true;
  }
  return out;
}

/* INTEGRATOR-COMPARATORS A2 — THE HEART RATE OVER THE NIGHT, in the shape of `_respSeries`, for the four
   nodes that measure one. `stat` names the statistic of a window. The two interval nodes state the rate of
   the mean interval, and a node with a rate column states the mean of the rates (owner ruling D3), so the
   finer series here are averaged and never read as a median.
   A window that ends with the record can hold seconds of beats. It reads as a null, by the fragment rule
   of `hrAgreement`: under a quarter of the median beat count of its own source.
   Returns { ser } or { reason }. A node that states no heart rate gets neither. */
function _meanOf(v) {
  return (
    v.reduce(function (a, b) {
      return a + b;
    }, 0) / v.length
  );
}
var HR_SERIES_NODES = { ECGDex: 1, PpgDex: 1, OxyDex: 1, CPAPDex: 1 };
var HR_MIN_COVERED = 0.5; // of the samples that a minute can hold
function _hrSeries(json, node) {
  if (!HR_SERIES_NODES[node]) return {};
  var ts = json.timeseries || {},
    pts = /** @type {any[]} */ ([]),
    epochSec = 60,
    stat = 'mean-rate';
  var num = function (v) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
  };
  if (node === 'OxyDex') {
    var h = ts.hr,
      t0 = json.recording && json.recording.startEpochMs;
    if (!h || !Array.isArray(h.values)) return { reason: 'no-hr-series-in-export' };
    if (!(h.hz > 0) || typeof t0 !== 'number' || !isFinite(t0)) return { reason: 'hr-series-has-no-clock' };
    var per = Math.round(epochSec * h.hz);
    /* A cell must hold one sample. Below one sample in two cells `per` is 0, and the loop below never ends. */
    if (per < 1) return { reason: 'hr-series-slower-than-one-cell' };
    for (var i = 0; i < h.values.length; i += per) {
      var ok = h.values.slice(i, i + per).filter(function (v) {
        return num(v) != null;
      });
      pts.push({ tMs: t0 + (i / h.hz) * 1000, bpm: ok.length >= HR_MIN_COVERED * per ? +_meanOf(ok).toFixed(2) : null });
    }
  } else if (node === 'CPAPDex') {
    if (!Array.isArray(ts.pulse)) return { reason: 'no-hr-series-in-export' };
    if (!ts.pulse.length) return { reason: 'no-oximeter-pulse' };
    if (!(ts.pulseEpochSec > 0)) return { reason: 'hr-series-has-no-clock' };
    epochSec = ts.pulseEpochSec;
    ts.pulse.forEach(function (e) {
      pts.push({ tMs: e.tMs, bpm: e.n >= HR_MIN_COVERED * e.of ? num(e.bpm) : null });
    });
  } else {
    if (!Array.isArray(ts.epochs)) return { reason: 'no-hr-series-in-export' };
    epochSec = RESP_CELL_SEC;
    stat = 'rate-of-mean';
    var beats = ts.epochs
      .map(function (e) {
        return e ? num(e.beats) : null;
      })
      .filter(function (b) {
        return b != null;
      });
    var floor = beats.length ? HR_AGREE_MIN_BEAT_FRAC * median(beats) : 0;
    ts.epochs.forEach(function (e) {
      if (!e) return;
      if (typeof e.hrStat === 'string' && e.hrStat) stat = e.hrStat;
      var b = num(e.beats);
      pts.push({ tMs: e.tMs, bpm: b != null && b < floor ? null : num(e.hr) });
    });
  }
  pts = pts
    .filter(function (p) {
      return typeof p.tMs === 'number' && isFinite(p.tMs);
    })
    .sort(function (a, b) {
      return a.tMs - b.tMs;
    });
  if (
    !pts.some(function (p) {
      return p.bpm != null;
    })
  )
    return { reason: 'no-dated-hr-window' };
  return { ser: { epochSec: epochSec, winSec: epochSec, stat: stat, pts: pts } };
}

/* Absolute beat instants from the node-export's interval series (WEARABLE-HOST-AXIS-FOLLOWUPS §F6).
   `timeseries.rr.tSec` (ECGDex) and `timeseries.ppi.tSec` (PpgDex / PulseDex) are already in the export
   contract, so this needs no emitter change — it is the same reconstruction `tools/trio-batch.mjs` does
   to feed `fitClockDrift`, moved to where the fusion can reach it.

   CORRECTED BEATS ARE EXCLUDED. Both emitters mark interpolated / Malik-corrected intervals in a
   parallel `corrected[]`, and a corrected interval's endpoint is a beat nobody observed. Handing those
   to a timing estimator is the same class of error as reading a drawn axis as a clock — fabricated
   instants that a correspondence check will happily "agree" on, because both legs were smoothed toward
   the same place. */
function _beatTimes(json, t0Ms) {
  if (!json || t0Ms == null || !isFinite(t0Ms)) return null;
  var ts = json.timeseries || {};
  var ser = ts.rr || ts.ppi || null;
  if (!ser || !ser.tSec || !ser.tSec.length) return null;
  var src = ser.tSec,
    corr = ser.corrected,
    out = new Float64Array(src.length),
    n = 0;
  for (var i = 0; i < src.length; i++) {
    var s = src[i];
    if (s == null || !isFinite(s)) continue;
    if (corr && corr[i] != null && corr[i] !== 0) continue;
    out[n++] = t0Ms + s * 1000;
  }
  if (!n) return null;
  return { tMs: out.subarray(0, n), n: n, source: ts.rr ? 'rr' : 'ppi' };
}

function _dig(o, path) {
  var c = o;
  for (var i = 0; i < path.length; i++) {
    if (c == null) return null;
    c = c[path[i]];
  }
  return c == null ? null : c;
}

/* ── ∅ A READ CHAIN STOPS AT THE FIRST VALUE PRESENT, NEVER AT THE FIRST TRUTHY ONE ─────────────
   `_dig(a) || _dig(b)` skips a MEASURED 0 and reads the next key, so a real zero became either
   another basis's number or null. The adapter's numeric summary fields all have 0 inside their
   domain: a flat CGM trace has cv 0, a night with no dawn rise has medianDelta 0, and a drawn or
   constant RR series has rmssd 0. `_digNum` walks the same paths in the same order and stops at
   the first one holding a FINITE NUMBER, so a measured zero wins over every later alternative.
   A path holding a string, a boolean or NaN is NOT a number this adapter can publish, so the walk
   skips it and the field ends null — the §∅ answer, because nothing there was readable. When no path
   holds a number, `refused` gets the value that was there, so the null has a reason. */
function _digNum(o, paths, field, refused) {
  var bad;
  for (var i = 0; i < paths.length; i++) {
    var v = _dig(o, paths[i]);
    if (typeof v === 'number' && isFinite(v)) return v;
    if (v != null && bad === undefined) bad = v;
  }
  if (bad !== undefined) refused.push({ field: field, reason: 'not-a-number', v: bad });
  return null;
}

/* ECGDex body-position series from acc / sleepStages.posture / timeseries posture. */
/* MotionDex per-epoch respiratory-EFFORT track → [{ tMs, amp, present }] (APNEA-TYPING-FUSION §1.1).
   `present` is TRI-STATE and that is the whole point: true = effort detected, false = flat (no drive),
   NULL = the chest accelerometer was not recording that epoch. A null must NEVER be read as "no effort"
   — that is exactly how a coverage gap manufactures a central apnea (the ×0.72 artifact EVENT-COUPLING
   §2 found one modality over). tMs is reconstructed from t0Ms + i·cadence when the epoch omits it. */
function _motionEffortSeries(json, t0Ms) {
  var mo = (json && json.motion) || {};
  var src = mo.effortSeries;
  if (!Array.isArray(src) || !src.length) return null;
  // ∅ An undeclared cadence is unknown, never an assumed 10 s: an epoch with no own tMs then has no instant.
  var cadMs = mo.effortCadenceSec != null ? mo.effortCadenceSec * 1000 : null;
  var out = [];
  for (var i = 0; i < src.length; i++) {
    var e = src[i] || {};
    var tMs = e.tMs != null ? e.tMs : t0Ms != null && cadMs != null ? t0Ms + i * cadMs : null;
    out.push({ tMs: tMs, amp: e.amp != null ? e.amp : null, present: e.present == null ? null : !!e.present });
  }
  return out;
}
/* MotionDex body-position track → the SAME { tMs, pos } series shape ECGDex/PpgDex publish
   (MULTI-SENSOR-DERIVATIONS §1.2). MotionDex emits posture as `posture_change` ganglior_events — a
   RUN-LENGTH encoding (a position holds until the next change), which is why it must be expanded here
   rather than exported densely. `labelPositionalApnea` reads this series only to choose the source of the
   positions; the position of an event comes from the measured spans (`_postureGrid`).
   Hold-last-value from each change up to a bounded MAX-HOLD horizon (NOT to the recording end).

   TRI-STATE PARITY (audit B·3a — a sensor-off gap must not fabricate a posture). MotionDex exports
   posture as sparse run-length `posture_change` events and DELIBERATELY drops 'unknown'/gap epochs, so
   the bus carries NO gap marker — a position that genuinely held for hours and a sensor-off gap AFTER
   that position are INDISTINGUISHABLE here (both are just "no further posture_change"). The old code
   hold-last-value-expanded the final transition all the way to t0Ms+durSec*1000, so a single early
   snapshot fabricated a whole night's posture; a nearest-label lookup then always found that
   fabricated value and positionalApnea() counted the apnea as supine/nonsupine — a MANUFACTURED clinical
   finding. Cap the hold at _MOTION_POS_MAX_HOLD_MS and emit NO sample beyond it, so during an un-held span
   the lookup found nothing and the count took its unknown++ path (leaving the
   supine/nonsupine DENOMINATOR), matching how _motionEffortSeries.present / _motionActivitySeries.moving
   drop a null gap epoch from their consumers' denominators. This is the Integrator-side stopgap; the real
   fix (MotionDex emitting an explicit gap/'unknown' marker on the bus) lives in motiondex-dsp.js.

   MAX-HOLD = 60 min. It must be long enough to preserve a legitimate run-length hold between two real
   posture transitions (position shifts in sleep occur ~1–3×/h, i.e. a mean inter-shift interval of
   ~20–60 min, with the longest stable supine stretches reaching an hour) yet short enough that a single
   unrefreshed snapshot is never projected across a multi-hour span where a dropped-gap export is at least
   as consistent with sensor-off as with a genuine hold. One hour is the upper end of the normal inter-shift
   distribution: within it we still hold-last-value (as MotionDex's run-length encoding intends); beyond it
   the leg abstains rather than invent a posture. _ecgPostureSeries (chest strap, higher §1.2 priority) is
   unaffected — it pushes only REAL samples and so already returns null during gaps. */
var _MOTION_POS_CAD_MS = 60000; // expansion cadence
var _MOTION_POS_MAX = 5000; // hard cap so a pathological export can't blow up memory
var _MOTION_POS_MAX_HOLD_MS = 3600000; // 60 min — max span a single posture snapshot is trusted without a refresh
/* A `mount-unknown` epoch is a measurement: the body is neither supine nor prone, and the node cannot name
   the direction, because the file does not say how the sensor sat. So it keeps its place in the share as
   not supine, under a word that names no posture. A node that gives any other reason saw nothing. */
var _POS_NOT_NAMED = 'other';
function _postureWord(pos, reason) {
  var s = String(pos).toLowerCase();
  return s === 'unknown' && reason === 'mount-unknown' ? _POS_NOT_NAMED : s;
}
function _motionPostureSeries(json, t0Ms) {
  var evs = (json && (json.ganglior_events || json.events)) || [];
  var steps = [];
  for (var i = 0; i < evs.length; i++) {
    var e = evs[i];
    if (!e || e.impulse !== 'posture_change') continue;
    var tMs = e.tMs != null ? e.tMs : t0Ms != null && e.t ? reconstructEventTMs(e, t0Ms) : null;
    var pos = e.meta && e.meta.position ? _postureWord(e.meta.position, e.meta.positionReason) : null;
    if (tMs != null && pos && pos !== 'unknown') steps.push({ tMs: tMs, pos: pos });
  }
  if (!steps.length) return [];
  steps.sort(function (a, b) {
    return a.tMs - b.tMs;
  });
  var out = [];
  for (i = 0; i < steps.length && out.length < _MOTION_POS_MAX; i++) {
    var from = steps[i].tMs,
      next = i + 1 < steps.length ? steps[i + 1].tMs : Infinity,
      // Hold last value only up to the max-hold horizon — never across a longer gap (or to durSec end),
      // where the dropped-gap export can no longer be distinguished from the sensor being off.
      to = Math.min(next, from + _MOTION_POS_MAX_HOLD_MS);
    for (var t = from; t < to && out.length < _MOTION_POS_MAX; t += _MOTION_POS_CAD_MS) out.push({ tMs: t, pos: steps[i].pos });
  }
  return out;
}
/* MotionDex per-epoch MOVEMENT track → [{ tMs, count, moving }] (MULTI-SENSOR-DERIVATIONS §2.4).
   `moving` is TRI-STATE for the same reason `present` is on the effort series: null means the
   accelerometer was not recording that epoch, and a gap is NOT stillness. Reading null as "still"
   would hand a motion-gated HRV window a quality score it never earned. */
function _motionActivitySeries(json, t0Ms) {
  var mo = (json && json.motion) || {};
  var src = mo.activitySeries;
  if (!Array.isArray(src) || !src.length) return null;
  // ∅ An undeclared cadence is unknown, never an assumed 30 s: an epoch with no own tMs then has no instant.
  var cadMs = mo.activityCadenceSec != null ? mo.activityCadenceSec * 1000 : null;
  var out = [];
  for (var i = 0; i < src.length; i++) {
    var e = src[i] || {};
    var tMs = e.tMs != null ? e.tMs : t0Ms != null && cadMs != null ? t0Ms + i * cadMs : null;
    out.push({ tMs: tMs, count: e.count != null ? e.count : null, moving: e.moving == null ? null : !!e.moving });
  }
  return out;
}
function _ecgPostureSeries(json, t0Ms) {
  var out = [];
  var acc = json.acc || (json.timeseries && json.timeseries.acc) || null;
  function push(tMin, pos) {
    if (pos == null) return;
    if (tMin != null && !isFinite(tMin)) return; // IJ-1 F4: the same guard `hrvEpochs` applies to this fallback
    var tMs = t0Ms != null && tMin != null ? t0Ms + tMin * 60000 : null;
    out.push({ tMs: tMs, tMin: tMin, pos: String(pos).toLowerCase() });
  }
  if (Array.isArray(acc)) {
    acc.forEach(function (a) {
      push(a.tMin != null ? a.tMin : a.t, a.position || a.pos || a.bodyPosition);
    });
  }
  // PRIMARY source: the dense per-5-min epoch grid (ECGDex/PpgDex write
  // timeseries.epochs[].position). 'unknown' is skipped so it never outvotes a
  // real posture at the nearest-neighbour lookup.
  var eps = json.timeseries && json.timeseries.epochs;
  if (Array.isArray(eps)) {
    eps.forEach(function (e) {
      var w = e && e.position ? _postureWord(e.position, e.positionReason) : 'unknown';
      if (w !== 'unknown') push(e.tMin, w);
    });
  }
  // also accept position events embedded in ganglior_events meta
  if (Array.isArray(json.ganglior_events)) {
    json.ganglior_events.forEach(function (e) {
      var p = e.meta && (e.meta.position || e.meta.pos || e.meta.bodyPosition);
      if (p) {
        var tMs = reconstructEventTMs(e, t0Ms);
        if (tMs != null) out.push({ tMs: tMs, pos: _postureWord(p, e.meta.positionReason) });
      }
    });
  }
  /* Every element above was pushed under `tMs != null`, so no absence reaches this key and the
     former `|| 0` could not fire. It is dropped rather than kept as a defence that would read an
     absence as 1970-01-01 if that guard ever moved (∅ §6). */
  out.sort(function (a, b) {
    return a.tMs - b.tMs;
  });
  return out;
}

/* THE TIME IN EACH POSITION (#29778). `summary.posture` holds points, and it holds
   a label for up to 60 minutes, so no hours and no position of an event can come from it. This list holds only the spans that the node
   measured: the 5-minute epochs of ECGDex and PpgDex, and `motion.postureRuns` of MotionDex. A span with no
   label counts as no position. `mount` is what the node wrote, and null when it wrote nothing. `oldAxis` is
   true for a chest or motion export with no axis rule 2; PpgDex has its own rule and never had that fault. */
var _POSTURE_EPOCH_MS = 300000;
function _postureGrid(json, node, t0Ms) {
  var at = (node === 'MotionDex' ? json && json.motion : json && json.timeseries) || {};
  var out = {
    oldAxis: node !== 'PpgDex' && at.postureRule !== POSRATE_AXIS_RULE,
    mount: typeof at.postureMount === 'string' && at.postureMount ? at.postureMount : null,
    spans: /** @type {any[]} */ ([])
  };
  function add(startMs, endMs, pos, reason) {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(endMs > startMs)) return;
    out.spans.push({ startMs: startMs, endMs: endMs, pos: _postureWord(pos == null ? 'unknown' : pos, reason) });
  }
  if (node === 'MotionDex') {
    (Array.isArray(at.postureRuns) ? at.postureRuns : []).forEach(function (r) {
      if (r) add(r.startMs, r.endMs, r.pos, r.reason);
    });
  } else {
    (Array.isArray(at.epochs) ? at.epochs : []).forEach(function (e) {
      if (!e || !e.position) return;
      var start = Number.isFinite(e.tMs) ? e.tMs : t0Ms != null && Number.isFinite(e.tMin) ? t0Ms + e.tMin * 60000 : null;
      if (start != null) add(start, start + _POSTURE_EPOCH_MS, e.position, e.positionReason);
    });
  }
  return out.spans.length ? out : null;
}

/* OxyDex summary export = ARRAY of nights. Each night → its own NodeRec.
   v2.0 ENVELOPE (OXYDEX-NODE-EXPORT-ENVELOPE-2026-06-27): when the export carries a TOP-LEVEL
   ganglior_events[] (desat_event + periodic_breathing, the real node emission), that stream is
   AUTHORITATIVE — partition it by night window and use it verbatim (Clock-Contract round-trip:
   tMs is read back unchanged). LEGACY exports (bare per-night array, or a single night with no
   top-level events) fall through to per-night SYNTHESIS of desat_event (from desatProfile.events)
   + autonomic_arousal (from hr_spikes). The tolerant reader accepts BOTH Array.isArray(json) (legacy)
   and json.nights[] (envelope), normalizing to nights[] internally — old fixtures keep ingesting. */
/* ═══ MEASUREMENT-PROVENANCE-ROADMAP §8 — CONSUME the per-instance measurement block, don't rewrite it ═══
   A node export may carry `measurement.<metricId>` blocks (roadmap §1; OxyDex emits them since §3,
   2026-09-21). The Integrator READS them where present, tolerates their absence (a legacy export produces a
   rec with no `measurements` key, so every existing fixture stays byte-identical), and carries the consumed
   REFS forward in its own export — never a copy of the payload (§4: "references, never payloads").

   FAIL CLOSED (§4): a block whose refs do not resolve is marked `provenance:'unresolved'` with the reason
   named, LOUDLY — never silently accepted as a scalar, never silently dropped. "Resolve" here means what the
   Integrator can check without the node's registry or the raw file: the code identity is a 12-hex pair,
   the input hash is 12-hex AND equals the night's own contentId when the night carries one (a block that
   names a different input than the element it sits in is the fabricated-lineage case), the window is
   finite and positive, the value is finite, and the metricId names the key it sits under.

   The summary scalars every existing consumer reads (`summary.odi4`, `.meanSpo2`, `.hypoxicBurden`) stay
   sourced from the element — and a RESOLVED block whose value disagrees with that scalar is a defect the
   block reports on itself (`unresolved: value disagrees…`), because the roadmap's §3 invariant is that the
   block adds lineage and never a second number. A matching block is what lets a reader walk the scalar
   back (docs/MEASUREMENT-WALKTHROUGH-OXYDEX-2026-09-21.md). No fusion-engine work here — interface only. */
var _HEX12 = /^[0-9a-f]{12}$/;
function consumeMeasurements(n, scalars) {
  var m = n && n.measurement;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  var ids = Object.keys(m);
  if (!ids.length) return null;
  var out = { blocks: {}, resolved: 0, unresolved: 0 };
  ids.forEach(function (id) {
    var b = m[id];
    var why = [];
    if (!b || typeof b !== 'object') why.push('block is not an object');
    else {
      if (b.metricId !== id) why.push('metricId ' + b.metricId + ' does not name the key it sits under (' + id + ')');
      if (typeof b.value !== 'number' || !isFinite(b.value)) why.push('value is not a finite number');
      var c = b.code;
      if (!c || !_HEX12.test(String(c.manifestHash || '')) || !_HEX12.test(String(c.computeHash || '')))
        why.push('code identity missing or not a 12-hex pair' + (b.codeReason ? ' (' + b.codeReason + ')' : ''));
      var ev = b.evidence || {};
      if (ev.inputHash == null) why.push('evidence.inputHash absent' + (ev.inputReason ? ' (' + ev.inputReason + ')' : ''));
      else if (!_HEX12.test(String(ev.inputHash))) why.push('evidence.inputHash is not a 12-hex content address');
      else if (n.contentId != null && ev.inputHash !== n.contentId) why.push('evidence.inputHash ' + ev.inputHash + ' names a different input than the element\u2019s contentId ' + n.contentId);
      var w = b.window || {};
      if (!(typeof w.startTMs === 'number' && isFinite(w.startTMs) && typeof w.endTMs === 'number' && isFinite(w.endTMs) && w.endTMs > w.startTMs)) why.push('window is not a finite positive span');
      if (scalars && Object.prototype.hasOwnProperty.call(scalars, id) && scalars[id] != null && b.value !== scalars[id])
        why.push('value ' + b.value + ' disagrees with the element scalar ' + scalars[id] + ' — the block must add lineage, not a second number');
    }
    var ref = {
      metricId: id,
      value: b && typeof b.value === 'number' ? b.value : null,
      basis: b && b.basis != null ? b.basis : null,
      window: b && b.window ? { startTMs: b.window.startTMs, endTMs: b.window.endTMs, clockDomain: b.window.clockDomain != null ? b.window.clockDomain : null } : null,
      code: b && b.code ? { manifestHash: b.code.manifestHash != null ? b.code.manifestHash : null, computeHash: b.code.computeHash != null ? b.code.computeHash : null } : null,
      evidence: b && b.evidence ? { inputHash: b.evidence.inputHash != null ? b.evidence.inputHash : null, envelopeRef: b.evidence.envelopeRef != null ? b.evidence.envelopeRef : null } : null,
      provenance: why.length ? 'unresolved' : 'resolved'
    };
    if (why.length) ref.unresolvedReason = why.join('; ');
    out.blocks[id] = ref;
    if (why.length) out.unresolved++;
    else out.resolved++;
  });
  return out;
}

function adaptOxyDex(json, filename) {
  var _topKernel = json && !Array.isArray(json) && json.kernel ? json.kernel : null;
  var nights = Array.isArray(json) ? json : Array.isArray(json.nights) ? json.nights : [json];
  // v2.0: the top-level ganglior_events[] (if present) is the authoritative stream. Normalize it
  // ONCE, then bucket each event to exactly one night (the latest-starting night whose [t0Ms,endMs]
  // window contains its tMs) so a multi-night export can't double-count an event across nights.
  // IJ-1 F3: the same three-step anchor read as `_eventsFromEnvelope` — recording.startEpochMs, then a
  // top-level startEpochMs, then t0Ms — each taken only as a finite number.
  function _finAnchor(v) {
    return typeof v === 'number' && isFinite(v) ? v : null;
  }
  var _topT0 = null;
  if (json && !Array.isArray(json)) {
    _topT0 = _finAnchor(json.recording && json.recording.startEpochMs);
    if (_topT0 == null) _topT0 = _finAnchor(json.startEpochMs);
    if (_topT0 == null) _topT0 = _finAnchor(json.t0Ms);
  }
  /* ∅ A3 — keep the whole envelope read, not just its events. The drops on this path belong to the
     FILE, because the per-night buckets below slice an already-parsed list and no night owns them. */
  var _topEnv =
    json && !Array.isArray(json) && Array.isArray(json.ganglior_events) && json.ganglior_events.length
      ? _eventsFromEnvelope({ ganglior_events: json.ganglior_events, startEpochMs: _topT0 }, 'OxyDex')
      : null;
  var _topEvents = _topEnv ? _topEnv.events : null;
  var _topDropped = _topEnv ? _topEnv.nDropped : null;
  var _topNoAnchor = _topEnv ? _topEnv.nNoAnchor : null; // IZ-1: the file-level `no-date-anchor` refusals
  var _eventBuckets = null;
  var _topNoNight = null; // the stamped top-level events that no night's window or start can take
  if (_topEvents) {
    var _wins = nights.map(function (nn) {
      /* IJ-1 F1, the window half — the same finite chain as the per-night path below, so the two paths
         agree on a night's start. A text start failed every compare, and no bucket took the event. */
      var s = _finAnchor(nn && nn.t0Ms);
      if (s == null) s = _finAnchor(nn && nn.stats && nn.stats.t0Ms);
      if (s == null) s = _finAnchor(nn && nn.stats && nn.stats.startTs);
      var dm = nn && nn.stats && nn.stats.durationMin != null ? nn.stats.durationMin * 60000 : null;
      return { s: s, e: s != null && dm != null ? s + dm : null };
    });
    _eventBuckets = nights.map(function () {
      return [];
    });
    _topNoNight = 0;
    _topEvents.forEach(function (e) {
      if (e.tMs == null) return;
      var best = -1,
        bestS = -Infinity;
      for (var wi = 0; wi < _wins.length; wi++) {
        var w = _wins[wi];
        if (w.s == null || e.tMs < w.s) continue;
        if (w.e != null && e.tMs > w.e) continue;
        if (w.s > bestS) {
          bestS = w.s;
          best = wi;
        }
      }
      // no window strictly contains it → attach to the latest night starting at/before it
      if (best < 0) {
        for (var wj = 0; wj < _wins.length; wj++) {
          var w2 = _wins[wj];
          if (w2.s != null && e.tMs >= w2.s && w2.s > bestS) {
            bestS = w2.s;
            best = wj;
          }
        }
      }
      if (best >= 0) _eventBuckets[best].push(e);
      else _topNoNight++;
    });
  }
  var _clk = _nodeClockFields(json, nights.length > 1);
  var recs = [];
  nights.forEach(function (n, ni) {
    if (!n || typeof n !== 'object') return;
    /* IJ-1 F1 — the anchor is a finite number or it is absent. A string anchor reached `new Date(str)`
       in `fmtDate` and moved with the viewer zone, and `t0Ms + durMs` concatenated. `_eventsFromEnvelope`
       already refuses this input, so the night path reads it the same way. */
    var t0Ms = _finAnchor(n.t0Ms);
    if (t0Ms == null) t0Ms = _finAnchor(n.stats && n.stats.t0Ms);
    if (t0Ms == null) t0Ms = _finAnchor(n.stats && n.stats.startTs);
    var stats = n.stats || {};
    /* ∅ · A SAMPLE INDEX IS NOT A TIME UNTIL A STEP IS MEASURED ─────────────────────────────────
       The legacy synthesis below places a desat by `nadirIdx` and an arousal by `sp.idx` on the
       floating axis as `t0Ms + idx * dt`. `dt` was `durMs && nSamp ? durMs / nSamp : 1000`, so a
       night that did not publish `stats.n` fell back to 1 Hz — the O2Ring's NOMINAL rate, not this
       night's — and every synthesized event was stamped at a fabricated instant. Measured: a 480-min
       night whose real step is 30 s (n = 960) put the desat at index 900 at t0 + 15 min instead of
       t0 + 7 h 30 min, and that stamp then drove the desat⟷surge window, the union and the AHI.
       A step the export does not state is unknown: `dt` is null, the event is NOT placed, and the
       night reports how many it could not place rather than inventing a timestamp for them. */
    var nSamp = stats.n != null && isFinite(stats.n) && stats.n > 0 ? stats.n : null;
    var durMs = stats.durationMin != null ? stats.durationMin * 60000 : null;
    var dt = durMs && nSamp ? durMs / nSamp : null;
    var endMs = t0Ms != null && durMs != null ? t0Ms + durMs : null;
    var events = [];
    var _undated = 0;
    var _undatedNoAnchor = false;
    /* ∅ A3 — `null` until a path that counts runs. The bucketed top-level path below slices an
       already-parsed list, so this night cannot own that file's drops, and the honest answer there
       stays unknown. */
    var _nDropped = null;
    var _nNoAnchor = null; // IZ-1: counted beside the drops, on the same two paths
    // 0) v2.0 envelope: this night's slice of the authoritative top-level ganglior_events[]
    if (_topEvents) {
      events = (_eventBuckets[ni] || []).slice();
      // 1) native PER-NIGHT ganglior events (legacy emit-shim that wrote events into a night)
    } else if (Array.isArray(n.ganglior_events) && n.ganglior_events.length) {
      var rr = _eventsFromEnvelope({ ganglior_events: n.ganglior_events, startEpochMs: t0Ms }, 'OxyDex');
      events = rr.events;
      _nDropped = rr.nDropped;
      _nNoAnchor = rr.nNoAnchor;
    } else {
      // 2) synthesize desaturation events from the desat profile
      var dp = n.desatProfile || n.desat || null;
      var devs = dp && Array.isArray(dp.events) ? dp.events : [];
      devs.forEach(function (d) {
        if (d.artifact) return; // Part A: self-gated artifact desats are never emitted as ganglior_events
        var idx = d.nadirIdx != null ? d.nadirIdx : d.startIdx != null ? d.startIdx : null;
        if (idx == null) return;
        if (t0Ms == null) {
          _undated++;
          _undatedNoAnchor = true;
          return;
        }
        if (dt == null) {
          _undated++;
          return;
        }
        var tMs = t0Ms + idx * dt;
        var depth = d.depth != null ? d.depth : null;
        // ∅ an absent depth is NOT a 0.1 stand-in: no measured depth, no confidence (null).
        var conf = depth != null ? clamp(0.45 + Math.min(depth, 12) / 24, 0.4, 0.95) : null;
        // EVENT-LEXICON §1/§5: canonical desat impulse is `desat_event` (was `spo2_desaturation`).
        // The Integrator now surfaces ONE desat name for OxyDex whether it read a v2.0 stream or
        // synthesized one from a legacy bare array. Fusion still gathers both names (back-compat).
        events.push({
          tMs: tMs,
          t: fmtClockS(tMs),
          impulse: 'desat_event',
          node: 'OxyDex',
          conf: conf != null ? +conf.toFixed(2) : null,
          meta: { depth: depth, nadir: d.nadir, durSec: d.duration, recovery: d.recovery }
        });
      });
      // 3) synthesize autonomic arousals from HR spikes
      var hs = n.hr_spikes || null;
      var sevs = hs && Array.isArray(hs.events) ? hs.events : Array.isArray(n.spikes) ? n.spikes : [];
      // CLOCK CONTRACT §3 — resolve this stream's date order ONCE (DEEP-AUDIT-II §1.10). Most
      // node-export event times are bare `HH:MM:SS` (the §6 export contract), which carries no
      // ambiguity and leaves resolveDMY unlocked — harmless. But a legacy/foreign export CAN carry a
      // full vendor stamp, and there the per-row preference lets the order flip between events in one
      // stream. Resolving up front makes the whole stream agree by construction.
      var _spOrder =
        typeof DexClock !== 'undefined' && DexClock.resolveDMY
          ? DexClock.resolveDMY(
              sevs.map(function (x) {
                return x && x.time;
              }),
              true
            )
          : { dmy: true, locked: false };
      sevs.forEach(function (sp) {
        var p = parseTimestamp(sp.time, { dateAnchorMs: t0Ms, prevTMs: t0Ms, preferDMY: _spOrder.dmy, dmyLocked: _spOrder.locked });
        var tMs = p ? p.tMs : sp.idx != null && t0Ms != null && dt != null ? t0Ms + sp.idx * dt : null;
        /* IJ-1 F2 — a bare `HH:MM:SS` stamp carries no date, so it rolls at the midnight wrap exactly as
           `reconstructEventTMs` rolls an event: the window is [t0 − 60 s, t0 + 24 h). Without the roll a
           spike 13 h after the start landed 11 h before it, and `gather` dropped it with no count. */
        if (p && t0Ms != null && tMs < t0Ms - 60000 && typeof sp.time === 'string' && /^\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(sp.time.trim())) tMs += 86400000;
        if (tMs == null && p == null && (sp.idx != null || t0Ms == null)) {
          _undated++;
          if (t0Ms == null) _undatedNoAnchor = true;
        }
        if (tMs == null) return;
        var rise = sp.peak != null && sp.baseline != null ? sp.peak - sp.baseline : null;
        // ∅ an absent rise is NOT a 0.15 stand-in: no measured rise, no confidence (null).
        var conf = rise != null ? clamp(0.4 + Math.min(rise, 40) / 80, 0.4, 0.9) : null;
        events.push({
          tMs: tMs,
          t: fmtClockS(tMs),
          impulse: 'autonomic_arousal',
          node: 'OxyDex',
          conf: conf != null ? +conf.toFixed(2) : null,
          meta: { peak: sp.peak, baseline: sp.baseline, rise: rise, mfm: sp.mfm, spo2: sp.spo2 }
        });
      });
    }
    events.sort(function (a, b) {
      return a.tMs - b.tMs;
    });
    var summary = {
      odi4: n.odi4 ? n.odi4.rate : null,
      minSpo2: stats.minSpo2,
      meanSpo2: stats.meanSpo2,
      durationMin: stats.durationMin,
      // OXYDEX-PULSE-RESOURCING §Phase 2: the O2Ring's 1 Hz firmware pulse — the SMOOTHED leg, exposed
      // for the finger-waveform-vs-device cross-check (fusePulseCrossCheck), never as ground truth.
      pulseHr1Hz: stats.meanHr != null && isFinite(stats.meanHr) ? stats.meanHr : null,
      // OXYDEX-PULSE-RESOURCING §Phase 3 — RECONCILED here by INTEGRATOR-OXYDEX-ADAPTER-GAP §4.1. These
      // were set ONLY in the generic normalizer, which no real OxyDex export reaches, so fuseHrvResource's
      // `s.rmssd1Hz != null` guard could never pass and the ring's 1 Hz proxy leg was dead on all 7 corpus
      // exports. bpm-DOMAIN (RMSSD/SD of the pulse RATE, not RR intervals) — carried ALONGSIDE the finger
      // waveform ms-HRV, never averaged across the unit boundary. `hrv.hrSdnn` is hrVarSd.
      rmssd1Hz: _dig(n, ['hrv', 'rmssd']),
      hrVarSd1Hz: _dig(n, ['hrv', 'hrSdnn']),
      // The EXPORTED night renames OxyDex's internal `hb` to `hypoxicBurden` (oxydex-dsp.js:5712), so
      // reading `n.hb` here only ever matched OxyDex's in-process shape — every exported night yielded
      // null. Prefer the exported key; keep `hb` as the fallback for an in-process night object.
      hypoxicBurden: _dig(n, ['hypoxicBurden', 'rate']) != null ? _dig(n, ['hypoxicBurden', 'rate']) : _dig(n, ['hb', 'rate']),
      desatCount: events.filter(function (e) {
        return e.impulse === 'spo2_desaturation' || e.impulse === 'desat_event';
      }).length
    };
    /* The falls that the self-gate of OxyDex took out of ODI-4 and out of the events. Every count of falls
       here is without them, so the number travels (Tern #29221). The key is there only above 0. */
    var _leftOut = n.odi4 ? n.odi4.artifactExcluded : null;
    if (typeof _leftOut === 'number' && isFinite(_leftOut) && _leftOut > 0) summary.desatsLeftOut = _leftOut;
    // Additive and conditional: a night that placed every event adds no key (byte-identical exports).
    if (_undated) {
      summary.undatedEvents = _undated;
      if (_undatedNoAnchor) summary.undatedReason = 'no-anchor';
    }
    // T2: oximetry REM proxy for cross-node staging consistency (single-signal estimate).
    // DEEP-AUDIT-2026-07-11 §7: the node now self-reports `plausible:false` when its HR-stability REM
    // estimator over-fires on quiet sleep (>30 % of the recording — every real night in the corpus). An
    // implausible proxy is NOT a comparable single-signal estimate, so it must not be folded into the
    // staging consensus as one; feeding it in would manufacture a "staging_disagreement" out of a known
    // node-side failure. Absent (not 0) — the same rule the ambulatory-suppression path already follows.
    // The ceiling is re-checked HERE, not just trusted from the flag, so a LEGACY export (emitted before
    // the node self-reported plausibility) is judged on its own number rather than folded in blind.
    var _sp = (n.newMetrics && n.newMetrics.stageProxy) || n.stageProxy || null;
    var _remImplausible = !!_sp && (_sp.plausible === false || (_sp.remProxyPct != null && _sp.remProxyPct > 30));
    if (_sp && _sp.remProxyPct != null && !_remImplausible) {
      summary.remFraction = +(_sp.remProxyPct / 100).toFixed(3);
      summary.deepFraction = _sp.nremDeepPct != null ? +(_sp.nremDeepPct / 100).toFixed(3) : null;
      /* DEEP-AUDIT-FOLLOWUPS §C2 — RECORDING time, not sleep time (`oxydex-dsp computeSleepStageProxy`
         divides by the sample count). Measured over 76 real nights, converting this leg onto the
         ECGDex leg's sleep-time denominator is NOT available: OxyDex's own sleep estimate is
         motion-derived and reads 99.1–99.9 % on every night, so `sleepEff × recording` misses ECGDex's
         TST by a median 58 min (bias +47, worst 115) against a 335 min median — and on four nights the
         converted REM fraction exceeds 100 %, i.e. more REM than there is sleep. So the basis is
         DECLARED and the comparison refuses, rather than a denominator being fabricated. */
      summary.remFractionBasis = 'recording';
      summary.stagingMethod = 'SpO₂/PR oximetry proxy, single-signal estimate';
    } else if (_remImplausible) {
      summary.stagingSuppressed = _sp.plausibilityNote || 'oximetry REM proxy implausible (' + _sp.remProxyPct + '% of the recording)';
    }
    /* SWREC (residue 2026-11-11-sleep-wake-vs-efficiency-unreconciled) — OxyDex's OWN sleep/wake
       number already reached the bus and NOTHING here read it, so one night carried 99.7 % motion
       efficiency beside 95 ECGDex wake minutes with no reconciliation on any surface. The exported
       night renames `motSleep` to `sleepQuality` (oxydex-dsp.js:9052); keep `motSleep` as the
       fallback for an in-process night object — the same two-key shape as the hypoxicBurden read
       above. The quantity is the quiet SHARE OF THE RECORDING, so it is declared, never converted. */
    var _swEff = _dig(n, ['sleepQuality', 'sleepEff']);
    if (_swEff == null) _swEff = _dig(n, ['motSleep', 'sleepEff']);
    if (_swEff != null) {
      var _swWaso = _dig(n, ['sleepQuality', 'wasoPct']);
      if (_swWaso == null) _swWaso = _dig(n, ['motSleep', 'wasoPct']);
      summary.sleepEffPct = _swEff;
      summary.wasoPct = _swWaso != null ? _swWaso : null;
      summary.sleepWakeQuantity = 'quietShareOfRecording';
      summary.sleepWakeValue = _swEff;
      summary.sleepWakeUnit = '%';
      summary.sleepWakeBasis = 'motion-quiet-recording';
      summary.sleepWakeMethod = 'motion-derived quiet share of the recording (actigraphy-style), not a scored wake time';
    }
    // §8 — consume the per-instance lineage where the night carries it; a legacy night adds no key.
    var _meas = consumeMeasurements(n, { odi4: summary.odi4, meanSpo2: summary.meanSpo2, hypoxicBurden: summary.hypoxicBurden, t90: stats.t90pct != null ? stats.t90pct : null });
    var _end = _endingOf(n) || (nights.length === 1 && json && !Array.isArray(json) ? _endingOf(json.recording) : null);
    recs.push({
      uid: 'OxyDex@' + (t0Ms || 'n' + ni),
      node: 'OxyDex',
      label: 'OxyDex · ' + (t0Ms != null ? fmtDayShort(t0Ms) : n.date || 'night ' + (ni + 1)),
      dateStr: n.date || (t0Ms != null ? fmtDate(t0Ms) : null),
      t0Ms: t0Ms,
      endMs: endMs,
      offsetMin: null,
      dateUnknown: t0Ms == null,
      events: events,
      series: { sampleDt: dt },
      summary: summary,
      kernelHash: _kernelHash(n.kernel || _topKernel),
      kernelVersion: _kernelVersion(n.kernel || _topKernel),
      contentId: n.contentId != null ? n.contentId : null, // EXPORT-IDENTITY-FOLLOWUPS-II §1 (per-night identity-free handle)
      /* §6.2 SPARSE coverage — the OxyDex writer declares the night's dropout segments
         (oxydex-dsp.js `oxyCoverage`), on the night and, for a single-night export, on
         `recording.coverage`. This adapter dropped it, so `recSegments` read the whole envelope and
         a 2-segment night read as recordedFrac 1. A multi-night export declares no top-level block
         (oxydex-app.js `_aCov`), so the top-level read is single-night only. */
      coverage: n.coverage || (nights.length === 1 && json && !Array.isArray(json) && json.recording && json.recording.coverage) || null,
      ...(_end ? { ending: _end } : {}),
      // The declared clock fields, on the single-night rule that `coverage` above follows.
      timingSource: _clk.timingSource,
      rtcOffsetS: _clk.rtcOffsetS,
      rtcVerifiedAtMs: _clk.rtcVerifiedAtMs,
      rtcResetSuspect: _clk.rtcResetSuspect,
      seams: _clk.seams,
      seamsReason: _clk.seamsReason,
      nEvents: events.length,
      /* ∅ A3 — the per-night envelope count first, then the file-level count the bucketed path
         measured. `perFile: true` says the number describes the FILE, so a reader and the warning
         builder count it once. `null` says no path here counted, and branch 2 publishes its own
         `summary.undatedEvents` instead. */
      nEventsDropped: _nDropped != null ? { total: _nDropped, reason: 'no-stamp' } : _topDropped != null ? { total: _topDropped, reason: 'no-stamp', perFile: true } : null,
      // IZ-1 — the same two paths, the other refusal: a `t`-only row beside a start no one declared.
      nEventsUndated: _nNoAnchor != null ? { total: _nNoAnchor, reason: 'no-date-anchor' } : _topNoAnchor != null ? { total: _topNoAnchor, reason: 'no-date-anchor', perFile: true } : null,
      /* The third refusal: a stamped event that starts before every night with a measured start. It
         counts the FILE, as `_topDropped` does. `null` says that this path buckets no events. */
      nEventsNoNight: _topNoNight != null ? { total: _topNoNight, reason: 'no-night', perFile: true } : null,
      raw: n,
      _src: filename
    });
    /* INTEGRATOR-COMPARATORS A2 — the pulse series of the ring. It is a sibling of nights[] and describes
       one recording, so an export of several nights has none, and the record says so. */
    var _hrs = nights.length > 1 ? { reason: 'multi-night-export-has-no-series' } : _hrSeries({ timeseries: json.timeseries, recording: { startEpochMs: t0Ms } }, 'OxyDex');
    if (_hrs.ser) recs[recs.length - 1].series.hr = _hrs.ser;
    else summary.hrSeriesReason = _hrs.reason;
    /* The same rule for the epochs of the hat: `timeseries` describes one recording, so only an export of one
       night can give them. */
    var _hatEps = nights.length > 1 ? null : _hatEpochs(json, t0Ms);
    if (_hatEps) recs[recs.length - 1].series.hrvEpochs = _hatEps;
    // INTEGRATOR-COMPARATORS A4 — asleep or awake from the ring. It sits inside the night, so each night has its own.
    var _sw = _ringSleepSeries(n, t0Ms);
    if (_sw.pts) recs[recs.length - 1].series.stage = _sw;
    else summary.stageSeriesReasons = { stage: _sw.reason };
    if (_meas) recs[recs.length - 1].measurements = _meas; // conditional — absent on a legacy export, so nothing downstream moves
  });
  return recs;
}

/* Every spelling of a MULTI-RECORD wrapper the fleet emits (DEEP-AUDIT-II §8.1). A node that batches
   several recordings into one export wraps them in a carrier array and sets a corroborating schema
   flag — but the three raw-waveform nodes chose different words for it than OxyDex/CPAPDex did:

     nights[]     + schema.multiNight      OxyDex, CPAPDex
     recordings[] + schema.multiRecording  ECGDex, PulseDex
     sessions[]   + schema.multiSession    PpgDex

   Only the first pair was ever matched, so the other two silently lost every event they carried.
   This table is the ONE place that knowledge lives; adding a fourth spelling is a line here, not a
   new branch. Keep it in sync with the emitters (ecgdex-app / pulsedex-app / ppgdex-app buildV2). */
var MULTI_CARRIERS = [
  { key: 'nights', flag: 'multiNight' },
  { key: 'recordings', flag: 'multiRecording' },
  { key: 'sessions', flag: 'multiSession' }
];

/* ∅ A3 — ONE WARNING PER FILE, from the counts the adapters measured. A reader who sees a node with
   0 events must also see that the file HELD events this path could not place. A `null` count is an
   adapter that never counted, and it raises no warning: an unknown count is not a zero. */
function _dropTotal(recs, key) {
  var tot = 0,
    perFile = 0;
  for (var i = 0; i < (recs || []).length; i++) {
    var d = recs[i] && recs[i][key];
    if (!d || typeof d.total !== 'number' || !isFinite(d.total)) continue;
    // a perFile count describes the whole file and rides on every record of it, so take it once
    if (d.perFile) perFile = Math.max(perFile, d.total);
    else tot += d.total;
  }
  return tot + perFile;
}
function _dropWarnings(recs, filename) {
  var tot = _dropTotal(recs, 'nEventsDropped');
  /* IZ-1 — the second refusal gets its own line, because its cause and its remedy differ: the row
     has a clock time, and what the file lacks is a declared start. */
  var und = _dropTotal(recs, 'nEventsUndated');
  var undLine = und
    ? [
        '"' +
          (filename || 'file') +
          '" — ' +
          und +
          ' event' +
          (und === 1 ? '' : 's') +
          ' carried a clock time and no date, and the file declares no start, so the fusion placed ' +
          (und === 1 ? 'it' : 'them') +
          ' on no day (no-date-anchor)'
      ]
    : [];
  var noNight = _dropTotal(recs, 'nEventsNoNight');
  if (noNight)
    undLine.push(
      '"' +
        (filename || 'file') +
        '" — ' +
        noNight +
        ' stamped event' +
        (noNight === 1 ? '' : 's') +
        ' matched no night with a measured start, so the fusion never saw ' +
        (noNight === 1 ? 'it' : 'them') +
        ' (no-night)'
    );
  if (!tot) return undLine;
  return undLine.concat([
    '"' + (filename || 'file') + '" — ' + tot + ' event' + (tot === 1 ? '' : 's') + ' carried no usable stamp, so the fusion never saw ' + (tot === 1 ? 'it' : 'them') + ' (no-stamp)'
  ]);
}

/* ── Top-level normalize: returns { recs:[NodeRec], warnings:[] } ──────────── */
/* ── THE NUMBER CHECK AT THE FILE INTAKE (Tern #29186) ─────────────────────────────────────────────
   An RMSSD of "40" as text beside 42 gave a median of 2021 and a divergence of 0 %, and the note said
   "reliable". An AHI of -5 and a confidence of 2.5 or `true` went in with no warning. Each number that a
   record carries now has a type and a range. A value outside them is null, `refusedValues` keeps the
   field with the reason, a warning names it, and the rest of the file stays. The limits are wide: they
   refuse what no body and no device gives, and they do not judge an unusual night. */
var SUMMARY_RANGE = (function () {
  var t = {};
  var add = function (lo, hi, names) {
    names.split(' ').forEach(function (n) {
      t[n] = [lo, hi];
    });
  };
  add(0, 200, 'residualAHI estAHI centralIndex obstructiveIndex hypopneaIndex cvhrIndex cvhrIndexWave odi4'); // events/h
  add(0, 100, 'hrvQualityPct ledAgreementPct largeLeakPct periodicBreathingPct sleepEffPct wasoPct minSpo2 meanSpo2'); // %
  add(0, 1, 'deepFraction remFraction supineFrac immobileFrac');
  add(0, 2000, 'rmssd sdnn rmssdMs sdnnMs sdnnRobustMs sdnnIndex rmssdEpochMedian sdnnEpochMedian'); // ms
  add(0, 300, 'pulseHr pulseHr1Hz rmssd1Hz hrVarSd1Hz'); // bpm
  add(0, 100, 'respRateBrpm medianPressure'); // breaths/min, cmH2O
  add(0, 48, 'therapyHours');
  add(-1, 1, 'glucoseAutonomicCorrelation');
  add(-Infinity, Infinity, 'dawnSurge autonomicInstabilitySlope');
  add(0, Infinity, 'glucoseCV lfhf hypoxicBurden movementIndex cvhrEvents wakeMin stagedSleepMin unstagedMin');
  return t;
})();
/* HOW A RECORDING ENDED (Tern #29209, Kestrel #29211). A node may write `recording.ending` with `state`
   (complete, interrupted, unknown), `reason` and `basis`. It moves no number, no weight and no grade.
   Null when the envelope has no such block. A state that is not in the list reads as unknown, and
   `complete` needs a basis: a node says it only when the device or the capture host said it. */
function _endingOf(rec) {
  var e = rec && rec.ending;
  if (!e || typeof e !== 'object') return null;
  var word = function (v) {
    return typeof v === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(v) ? v : null;
  };
  var basis = word(e.basis),
    state = e.state === 'interrupted' || (e.state === 'complete' && basis) ? e.state : 'unknown';
  return { state: state, reason: state === 'interrupted' ? word(e.reason) : null, basis: basis };
}
/* The smallest and the largest number of a list of any length. `Math.min.apply` throws a RangeError at
   about 130,000 values, and a list of one item per event or per window can be longer (#29270). */
function _minOf(list) {
  var m = Infinity;
  for (var i = 0; i < list.length; i++) m = Math.min(m, list[i]);
  return m;
}
function _maxOf(list) {
  var m = -Infinity;
  for (var i = 0; i < list.length; i++) m = Math.max(m, list[i]);
  return m;
}
/* Why a value is not accepted, or null when it is. An absent value (null) is not a refusal. */
function _numRefusal(v, lo, hi) {
  if (v == null) return null;
  if (typeof v !== 'number' || !isFinite(v)) return 'not-a-number';
  return v < lo || v > hi ? 'out-of-range' : null;
}
function _gateRecord(r) {
  var out = {};
  var note = function (field, reason, v) {
    var k = field + '|' + reason;
    out[k] = out[k] || { field: field, reason: reason, n: 0, first: v };
    out[k].n++;
  };
  var s = r.summary || {};
  (s.refusedReads || []).forEach(function (x) {
    note(x.field, x.reason, x.v);
  });
  delete s.refusedReads;
  Object.keys(SUMMARY_RANGE).forEach(function (f) {
    var why = _numRefusal(s[f], SUMMARY_RANGE[f][0], SUMMARY_RANGE[f][1]);
    if (!why) return;
    note(f, why, s[f]);
    s[f] = null;
  });
  (r.events || []).forEach(function (e) {
    var c = _numRefusal(e.conf, 0, 1),
      q = _numRefusal(e.sqi, 0, 1);
    if (c) note('conf', c, e.conf);
    if (q) note('sqi', q, e.sqi);
    /* An absent quality reads as full quality (`effConf`), so an event whose quality is refused
       loses its confidence too. */
    if (c || q) e.conf = null;
    if (q) e.sqi = null;
  });
  var list = Object.keys(out).map(function (k) {
    return out[k];
  });
  if (list.length)
    r.refusedValues = list.map(function (x) {
      return { field: x.field, reason: x.reason, n: x.n };
    });
  return list;
}
function normalizeFile(json, filename) {
  var res = _normalizeFile(json, filename);
  res.recs.forEach(function (r) {
    _gateRecord(r).forEach(function (x) {
      var shown = typeof x.first === 'string' ? 'the text "' + x.first.slice(0, 20) + '"' : typeof x.first === 'object' ? 'an object' : String(x.first);
      res.warnings.push(
        '"' +
          (filename || 'file') +
          '" — ' +
          r.node +
          ' ' +
          x.field +
          ' ' +
          shown +
          (x.reason === 'not-a-number' ? ' is not a number' : ' is outside its range') +
          (x.n > 1 ? ' (' + x.n + ' values)' : '') +
          ', so it reads as absent. The rest of the file is used.'
      );
    });
  });
  return res;
}
function _normalizeFile(json, filename) {
  var warnings = [];
  if (json == null) {
    return { recs: [], warnings: ['Empty or unreadable JSON — skipped'] };
  }
  // bus check (input only — never reject on bus name)
  var busVal = json.bus || (json.schema && json.schema.bus) || null;
  if (!busOK(busVal)) {
    warnings.push('Unknown bus "' + busVal + '" — accepting anyway (case-insensitive)');
  }
  var node = detectNode(json, filename);
  // ── R2 GUARD: every recognized node must resolve to a registered color + a
  //    summary adapter, or it silently becomes grey "Unknown" and drops out of
  //    fusion (the PpgDex bug). Surface it loudly instead of failing quietly. ──
  // EEGDex has no summary adapter: it gives its sleep stages through `series.stage`, and two pages use them.
  var KNOWN_NODES = ['ECGDex', 'OxyDex', 'GlucoDex', 'PulseDex', 'PpgDex', 'HRVDex', 'CPAPDex', 'MotionDex', 'EEGDex'];
  if (node !== 'Unknown' && KNOWN_NODES.indexOf(node) < 0) {
    warnings.push('Node "' + node + '" is not registered in the Integrator (no color / summary adapter) — ' + 'it will load but be excluded from fusion. Add it to NODE_COLORS + the summary branch.');
  }
  // ── SUMMARY-SHAPE GUARD ──────────────────────────────────────────────────
  // A node's flat metrics "summary" export (e.g. PulseDex's Export-JSON button →
  // PulseDex_*_summary.json = the raw lastResult) carries top-level t0Ms +
  // windows/durMin but NO ganglior_events / recording / kernel envelope. With the
  // window fallback above it can still be placed on the clock + read for whole-
  // record HRV, but it has NO events to fuse — and silently loading it as an empty
  // node is exactly how PulseDex "vanished" from a night. Warn loudly and point at
  // the Ganglior export button. Non-destructive: the file is still adapted below.
  var _looksSummary =
    json &&
    !Array.isArray(json) &&
    !json.ganglior_events &&
    !json.fascia_events &&
    !json.events &&
    !json.recording &&
    json.t0Ms != null &&
    (Array.isArray(json.windows) || json.nWindows != null || json.durMin != null);
  if (_looksSummary && node !== 'Unknown') {
    warnings.push(
      '"' +
        (filename || node) +
        '" looks like a ' +
        node +
        ' SUMMARY export (flat metrics: ' +
        'has t0Ms + windows but no ganglior_events / recording envelope). It will load with a ' +
        "window + whole-record HRV but contributes NO events to fuse. Re-export via the node's " +
        '“Ganglior” button (→ *_ganglior.json) to fuse its events.'
    );
  }
  try {
    if (node === 'OxyDex' && (Array.isArray(json) || json.desatProfile || json.hr_spikes || json.nights)) {
      var _oxyRecs = adaptOxyDex(json, filename);
      return { recs: _oxyRecs, warnings: warnings.concat(_dropWarnings(_oxyRecs, filename)) };
    }
    // §2 (DEEP-AUDIT-2026-07-14): a MULTI-NIGHT wrapper carries its per-night node-exports under
    // nights[] and NO top-level recording / ganglior_events / metrics. Only OxyDex (above) unwrapped
    // nights[]; a CPAPDex ≥3-night Export fell through to the flat adaptEnvelopeNode below, which read
    // an empty envelope → one date-unknown rec, no events, null device-scored AHI, and NO warning — the
    // strongest apnea truth on the bus silently gone. Unwrap ANY schema.multiNight wrapper generically:
    // each night is itself a full single-night node-export, adapted like any other envelope, so every
    // multi-night emitter is handled like OxyDex (whose own nights[]-aware adapter runs above).
    // DEEP-AUDIT-II §8.1 — "generically" above meant any NODE, not any CARRIER KEY. The guard only
    // ever matched `nights[]` + `schema.multiNight`, but the three raw-waveform nodes wrap their
    // multi-record exports differently: ECGDex and PulseDex emit `multiRecording` + `recordings[]`,
    // PpgDex emits `multiSession` + `sessions[]`. None sets multiNight, none uses nights[]. All three
    // fell through to the flat adaptEnvelopeNode below, which then read the WRAPPER's own (empty)
    // envelope — so every event in a multi-record ECG / PPG / RR export was dropped, with ZERO
    // warnings, while the longitudinal trends still rendered and confirmed "the file loaded". The
    // `Unknown`-only skip notice on the next branch cannot fire for a recognized node, which is
    // precisely what made the loss silent.
    // Keyed off the CARRIER ARRAY (flag as corroboration) so a fourth wrapper spelling is a one-line
    // addition to MULTI_CARRIERS rather than another silent drop.
    var _carrier = null;
    for (var _ck = 0; _ck < MULTI_CARRIERS.length; _ck++) {
      var _c = MULTI_CARRIERS[_ck];
      if (Array.isArray(json[_c.key]) && json.schema && json.schema[_c.flag]) {
        _carrier = _c;
        break;
      }
    }
    if (node !== 'Unknown' && _carrier) {
      var _list = json[_carrier.key];
      var mnRecs = [];
      for (var _ni = 0; _ni < _list.length; _ni++) {
        var _nightRecs = adaptEnvelopeNode(_list[_ni], node, filename);
        if (_nightRecs && _nightRecs.length) mnRecs = mnRecs.concat(_nightRecs);
      }
      // A multi-record wrapper that yields NOTHING is the §8.1 failure mode itself. Say so — an empty
      // return is indistinguishable from "this file genuinely had no events", which is how the
      // original defect stayed invisible for so long.
      if (!mnRecs.length) {
        return {
          recs: [],
          warnings: warnings.concat(['"' + (filename || 'file') + '" — ' + node + ' multi-record export (' + _carrier.key + '[' + _list.length + ']) yielded no usable records'])
        };
      }
      return { recs: mnRecs, warnings: warnings.concat(_dropWarnings(mnRecs, filename)) };
    }
    if (node === 'Unknown' && !json.ganglior_events && !json.events && !json.fascia_events) {
      return { recs: [], warnings: warnings.concat(['"' + (filename || 'file') + '" — unrecognized format, no events found; skipped']) };
    }
    var _envOut = adaptEnvelopeNode(json, node, filename);
    return { recs: _envOut, warnings: warnings.concat(_dropWarnings(_envOut, filename)) };
  } catch (err) {
    return { recs: [], warnings: warnings.concat(['"' + (filename || 'file') + '" — parse error: ' + err.message]) };
  }
}

/* ── §2.4 de-dupe: dated → same node + startEpochMs within ±30 s; stampless →
   same node + identical content signature (event count + first/last event clock).
   The stampless path closes a silent bug: file / file (1) / file (2) copies of a
   DATE-UNKNOWN recording have t0Ms=null every time, slipped the ±30 s guard, and
   were counted N times — inflating node lists, event/burden totals, and exports. */
/* ── THE SENSOR SITE IS PART OF A RECORDING'S IDENTITY (owner ruling 2026-09-13) ─────────────────
   A finger PPG and a wrist PPG are two DIFFERENT sensors on two different parts of the body, and
   both export under `schema.node === 'PpgDex'`. The dedupe key was the node alone, so a night
   carrying both collapsed to one on the ±30 s rule — measured over the 41-night trio corpus,
   **15 of 41 nights lost one of the two**, and WHICH one it lost depended on load order: armband
   first drops the finger (so `fusePulseCrossCheck` and every finger path never fire), finger first
   drops the wrist HRV. That is not a double count being prevented, it is a whole recording being
   discarded — the node's own `site` field was sitting right there, unread by this function.
   Ruled against two alternatives: a first-class `PpgDexFinger` node (a MAJOR export-contract break)
   and a deviceKey (scrubbed from exports by privacy policy at `dex-export.js:46`, which stays).
   ⚠️ `summary.site` carries a `|| 'wrist'` default at its adapter, so a site-less export compares as
   wrist. That is the SAFE direction here: an unknown site never merges with a known 'finger', so the
   failure mode is keeping two recordings, never silently dropping one. */
function _recSite(r) {
  return (r && r.summary && r.summary.site) || null;
}
/* THE SITE AS A PUBLISHABLE NAME, which is NOT the same question as the site as a dedupe key.
   `_recSite` answers with the `|| 'wrist'` default above, because the dedupe rule needs every record
   to compare somewhere, and comparing an unknown site as wrist is the safe direction there (:1561).
   A LABEL cannot take that default: printing `wrist` for an export that declared no site states an
   observation nobody made (CLAUDE.md §∅ — a value that was not measured is null). So a site names a
   corner, a row, a chip or a lane only when the EXPORT carried one, which `siteSource` records. */
function _siteIdent(r) {
  var sm = r && r.summary;
  return sm && sm.site && sm.siteSource && sm.siteSource !== 'integrator-default' ? sm.site : null;
}
function _sameSite(a, b) {
  var sa = _recSite(a),
    sb = _recSite(b);
  // unknown on either side ⇒ do not let site BLOCK a dedupe that the other rules would make;
  // only a known-and-different pair is evidence of two distinct sensors.
  return sa == null || sb == null ? true : sa === sb;
}
/* ∅ ID-2 A2 — THE CONTENT A STAMPLESS SIGNATURE READS WHEN THE EVENT AND HRV CHANNELS ARE BOTH
   EMPTY. `_recSig` held the node, the site, the event count, the first and last event stamp and the
   RMSSD/SDNN pair, and nothing else. A metrics-only export carries none of those, so every such file
   of one node hashed alike: two ECGDex exports of 1000 and 9000 beats both signed
   `ECGDex@?|n0|→|`, the dedupe kept whichever loaded first, and the warning called the second a
   duplicate. No count reported the loss.
   So the signature now also reads the COMPARABLE CONTENT of the envelope — the summary blocks a node
   writes its numbers into, with the event channel and the `recording` envelope left out. Stamps and
   identifiers live in `recording`, and `dedupeRecs` already decides on those; folding them in here
   would make every re-loaded copy distinct.
   The digest is the canonical text, not a hash: the strings are short, the comparison is equality
   alone, and a hash would add a collision class for nothing. An envelope that carries no comparable
   scalar at all yields the empty digest on both sides, so identical content-less copies still
   collapse — which is the behaviour the stampless-duplicate legs pin. */
var SIG_BLOCKS = ['metrics', 'motion', 'hrv', 'glucose', 'oxygen', 'respiration', 'summary', 'quality', 'cpap', 'eeg', 'ecg', 'ppg'];
var SIG_MAX_SCALARS = 80;
function _sigScalars(o, prefix, out, depth) {
  if (!o || typeof o !== 'object' || depth > 3 || out.length >= SIG_MAX_SCALARS) return;
  var keys = Object.keys(o).sort();
  for (var i = 0; i < keys.length && out.length < SIG_MAX_SCALARS; i++) {
    var k = keys[i],
      v = o[k];
    if (v == null) continue;
    if (typeof v === 'number') {
      if (isFinite(v)) out.push(prefix + k + '=' + v);
    } else if (typeof v === 'boolean') out.push(prefix + k + '=' + (v ? 1 : 0));
    else if (typeof v === 'string') {
      if (v.length <= 40) out.push(prefix + k + '=' + v);
    } else if (Array.isArray(v)) out.push(prefix + k + '#' + v.length);
    else if (typeof v === 'object') _sigScalars(v, prefix + k + '.', out, depth + 1);
  }
}
/* The digest reads the ENVELOPE, and the adapter stores the result on the record. `raw` keeps the
   event array alone by decision (P9 dropped the whole `json`, because a multi-MB timeseries per
   recording bloated multi-night batches), so a digest computed at signature time would have nothing
   left to read. The string is a few dozen characters, which is why it can ride where the envelope
   cannot. */
function _sigContent(src) {
  var o = src || {};
  var out = [];
  for (var i = 0; i < SIG_BLOCKS.length; i++) _sigScalars(o[SIG_BLOCKS[i]], SIG_BLOCKS[i] + '.', out, 1);
  return out.join(',');
}
function _recSigContent(r) {
  var raw = r.raw || {};
  // the adapter's precomputed digest first; the OxyDex path keeps its whole night on `raw`, so the
  // same reader answers for both record builders.
  return typeof raw.sig === 'string' ? raw.sig : _sigContent(raw);
}
function _recSig(r) {
  // content fingerprint for a STAMPLESS recording (no clock to dedupe on).
  // Uses RAW events (which survive even when normalized events are dropped for
  // lacking a reconstructable tMs) + summary HRV, NOT the filename (_src) — file /
  // file (1) differ there but are the SAME recording. Two genuinely different
  // stampless recordings won't collide; re-loaded copies will.
  var raw = r.raw || {};
  var ev = raw.ganglior_events || raw.events || r.events || [];
  var first = ev.length ? ev[0].t || ev[0].tMs || '' : '';
  var last = ev.length ? ev[ev.length - 1].t || ev[ev.length - 1].tMs || '' : '';
  var rm = r.summary && r.summary.rmssd != null ? r.summary.rmssd : '';
  var sd = r.summary && r.summary.sdnn != null ? r.summary.sdnn : '';
  // site rides the signature too, so a stampless finger and a stampless wrist cannot collide on
  // matching event counts — the same identity rule as the dated path, stated in one more place.
  return r.node + '@' + (_recSite(r) || '?') + '|n' + ev.length + '|' + first + '→' + last + '|' + rm + '/' + sd + '|' + _recSigContent(r);
}
function dedupeRecs(existing, incoming) {
  var kept = [],
    warns = [],
    replaced = [];
  incoming.forEach(function (nr) {
    var nsig = nr.t0Ms == null ? _recSig(nr) : null;
    var dup = existing.concat(kept).find(function (e) {
      if (e.node !== nr.node) return false;
      // …and the same SITE. Two sensors on different parts of the body are two recordings, however
      // close their clocks are. Placed before the contentId branch deliberately: a site mismatch is
      // decisive evidence of distinctness, so nothing below should be able to overrule it.
      if (!_sameSite(e, nr)) return false;
      // EXPORT-IDENTITY-FOLLOWUPS-II §1: when BOTH carry an identity-free recording.contentId, that
      // content digest is the STRONGEST duplicate signal — same node + same contentId = the same
      // recording regardless of stamp (catches a re-load / cross-stamp dup the ±30 s and stampless-sig
      // heuristics can miss). Absent on either side → fall back to the stamp / sig rules (full back-compat).
      if (e.contentId && nr.contentId) return e.contentId === nr.contentId;
      if (e.t0Ms != null && nr.t0Ms != null) return Math.abs(e.t0Ms - nr.t0Ms) <= 30000; // dated: ±30 s
      if (e.t0Ms == null && nr.t0Ms == null) return _recSig(e) === nsig; // stampless: content sig
      return false;
    });
    if (dup) {
      warns.push(nr.label + ' looks like a duplicate of an already-loaded recording — skipped');
      return;
    }
    /* E5 (Tern #29119) — TWO EXPORTS OF ONE RECORDING ARE ONE VOTE. The id is a digest of the content,
       so an export from another version of the app has another id, and each of the two then voted for
       the same night. The start, the site and the device say that it is one recording. */
    var twins = existing.concat(kept).filter(function (e) {
      return replaced.indexOf(e) < 0 && _sameRecordingOtherContent(e, nr);
    });
    var better = twins.filter(function (e) {
      return !_exportWins(nr, e);
    })[0];
    if (better) {
      warns.push(_twinText(better, nr));
      return;
    }
    twins.forEach(function (e) {
      warns.push(_twinText(nr, e));
      var at = kept.indexOf(e);
      if (at >= 0) kept.splice(at, 1);
      else replaced.push(e);
    });
    kept.push(nr);
  });
  // `replaced` names records of `existing` that a better export of the same recording takes the place of.
  return { kept: kept, warns: warns, replaced: replaced };
}
function _recDevice(r) {
  return (r && r.recDevice) || null;
}
function _sameRecordingOtherContent(a, b) {
  if (a.node !== b.node || !_sameSite(a, b)) return false;
  if (!a.contentId || !b.contentId || a.contentId === b.contentId) return false;
  if (a.t0Ms == null || b.t0Ms == null || Math.abs(a.t0Ms - b.t0Ms) > 30000) return false;
  // two devices that each state a name are two recordings: one host can start both in one second
  var da = _recDevice(a),
    db = _recDevice(b);
  return da == null || db == null || da === db;
}
/* The longer export votes. An export with no known end loses to one with an end. The id decides a tie,
   so the order in which the files load decides nothing. */
function _exportWins(a, b) {
  var wa = recWindow(a),
    wb = recWindow(b);
  var la = wa ? wa.endMs - wa.startMs : -1,
    lb = wb ? wb.endMs - wb.startMs : -1;
  return la !== lb ? la > lb : String(a.contentId) < String(b.contentId);
}
function _twinText(used, out) {
  // two exports of one night have one label and can have one file name, so the id is there too
  var nm = function (r) {
    return '"' + (r._src || r.label) + '" (id ' + String(r.contentId).slice(0, 8) + ')';
  };
  return nm(out) + ' and ' + nm(used) + ' are two exports of one ' + used.node + ' recording with different content — ' + nm(used) + ' is used, ' + nm(out) + ' is left out';
}

/* ════════════════════════════════════════════════════════════════════════
   §4 OVERLAP DETECTION
   ════════════════════════════════════════════════════════════════════════ */
/* ∅ M1 — THE WINDOW IS NULL WHEN THE END IS UNKNOWN, never a point at the start. A record with a
   start and no end carries no span, and `Math.max(t0Ms, t0Ms)` published that absence as 0 min, which
   every overlap rule then read as a proven non-overlap. A caller that cannot handle null already had
   to: `r.t0Ms == null` returns null on the line above, and `_mayOverlap`, `overlapInterval`,
   `overlapIntervals` and the window accumulator in `runFusion` each test the result. The fusion names
   such a record under the reason `end-unknown`. */
function recWindow(r) {
  if (r.t0Ms == null) return null;
  var end = r.endMs != null ? r.endMs : r.events && r.events.length ? r.events[r.events.length - 1].tMs : null;
  if (end == null) return null;
  return { startMs: r.t0Ms, endMs: Math.max(end, r.t0Ms) };
}

/* SPARSE COVERAGE (DEEP-AUDIT-III §6.2). A node may declare `recording.coverage.segments` — the
   intervals it ACTUALLY recorded — instead of a single span. HRVDex's 29-day export is the motivating
   case: its envelope is 29 days, its coverage is a handful of spot measurements, and collapsing the two
   into one `durSec` would declare 29 continuous days of recording. Read the segments when they are
   there; fall back to the envelope when they are not, so nothing regresses for a continuous node. */
function recSegments(r) {
  var cov = r && r.coverage;
  if (!cov || !Array.isArray(cov.segments) || !cov.segments.length) return null;
  var out = [];
  for (var i = 0; i < cov.segments.length; i++) {
    var sg = cov.segments[i];
    /* §∅ — THE STRICT `Number.isFinite`, NEVER THE GLOBAL. `isFinite` coerces first, so it admits
       `''`, `true`, `[]` and `'1234'` as finite. The Integrator's input is `ganglior.node-export`
       JSON produced outside this process, so a non-numeric `startMs` is an input SHAPE and not a
       hypothesis — and `sg.startMs + dur` on a string CONCATENATES, which builds a segment bound
       out of text. Same family as the `isfinite-null-reads-as-a-measured-zero` lesson. */
    if (!sg || !Number.isFinite(sg.startMs)) continue;
    // durSec null ⇒ a POINT: the measurement happened, its length is unknown. A point cannot create
    // overlap on its own, which is the honest consequence of not knowing.
    var dur = Number.isFinite(sg.durSec) && sg.durSec > 0 ? sg.durSec * 1000 : 0;
    out.push([sg.startMs, sg.startMs + dur]);
  }
  return out.length ? out : null;
}

/* Do two records share any RECORDED time? Segment-aware: with sparse coverage on either side, the
   answer is whether any pair of segments intersects — not whether the envelopes do. Two 29-day HRVDex
   exports whose envelopes overlap entirely can still share no recorded minute. */
function segmentsOverlap(a, b) {
  var sa = recSegments(a),
    sb = recSegments(b);
  if (!sa && !sb) return null; // neither is sparse — caller uses the envelope
  var wa = recWindow(a),
    wb = recWindow(b);
  if (!sa) sa = wa ? [[wa.startMs, wa.endMs]] : null;
  if (!sb) sb = wb ? [[wb.startMs, wb.endMs]] : null;
  if (!sa || !sb) return null;
  /* ── IZ-1 · THE SAME ZONE RULE AS THE TWO SIBLINGS BELOW (Tern batch 244, shape 3) ────────────────
     This intersected the wall-clock segments as written. `overlapInterval` and `overlapIntervals`
     shift both records onto real instants when BOTH declare an `offsetMin` and the two differ. So
     for one pair of sparse records in two zones, `_mayOverlap` answered from one frame and the
     published intervals came from the other: two records one real hour apart could read as a full
     overlap here and as 60 fewer minutes there. The rule is now the one rule. With no declared
     offset on either side, or two equal ones, both shifts are 0 and the answer is the old answer. */
  var shA = 0,
    shB = 0;
  if (a.offsetMin != null && b.offsetMin != null && a.offsetMin !== b.offsetMin) {
    shA = a.offsetMin * 60000;
    shB = b.offsetMin * 60000;
  }
  var totalMs = 0;
  for (var i = 0; i < sa.length; i++) {
    for (var j = 0; j < sb.length; j++) {
      var s = Math.max(sa[i][0] - shA, sb[j][0] - shB),
        e = Math.min(sa[i][1] - shA, sb[j][1] - shB);
      if (e > s) totalMs += e - s;
    }
  }
  return { overlapMin: +(totalMs / 60000).toFixed(1), any: totalMs > 0 };
}
function overlapInterval(a, b) {
  var wa = recWindow(a),
    wb = recWindow(b);
  if (!wa || !wb) return null;
  // same-day different-timezone: align on real instants only when BOTH offsets present AND differ
  /* ── L2 · THE MINUTES AND THE BOUNDS COME FROM ONE FRAME (Tern #11745) ───────────────────────────
     `overlapMin` was measured in the ALIGNED frame while the returned bounds were the raw wall-clock
     intersection, so two 8 h records declaring `offsetMin` 0 and −60 printed 420 min beside bounds
     spanning 480 — one page, one pair, two numbers. The union, the apnea denominator and the timeline
     shading read the bounds; the pair card and `pairwiseSumMin` read the minutes. Intersect once, and
     report the result in `a`'s own wall-clock frame, which is what `overlapIntervals` already does.
     With no declared offsets, or two equal ones, both shifts are 0 and this returns exactly the old
     interval, so a corpus that declares no zone is byte-identical. */
  var shA = 0,
    shB = 0,
    basis = 'wall-clock';
  if (a.offsetMin != null && b.offsetMin != null && a.offsetMin !== b.offsetMin) {
    shA = a.offsetMin * 60000;
    shB = b.offsetMin * 60000;
    basis = 'utc-instant';
  }
  var s = Math.max(wa.startMs - shA, wb.startMs - shB),
    e = Math.min(wa.endMs - shA, wb.endMs - shB);
  if (e <= s) return null;
  return { startMs: s + shA, endMs: e + shA, overlapMin: +((e - s) / 60000).toFixed(1), basis: basis };
}

/* EVERY intersected RECORDED interval between two records — the quantity-bearing sibling of
   `segmentsOverlap`, which only ever answered the boolean "did they overlap at all".
   INTEGRATOR-GAP-AWARE-OVERLAP: §6.2 shipped the coverage MECHANISM but wired it to a boolean, so
   every published quantity — `apnea.overlapHours`, `confirmedAHI = nConf / totHrs`, and the Poisson
   null model's chance expectation — was still divided by ENVELOPE hours. On the real capture corpus a
   BLE drop opens a new segment and one night routinely spans 24-47 of them per stream, so the envelope
   is not a recording, it is a bracket around one. Measured on 2026-07-23: three-way recorded overlap
   2.1 h against an envelope 6.86 h, a factor of 3.3 — on the one night in eleven that was marked
   `confirmedAHIReportable`.
   BACK-COMPAT BY CONSTRUCTION: when NEITHER side declares segments this delegates to `overlapInterval`
   and returns exactly the interval the old code pushed, so a corpus that declares no coverage produces
   byte-identical unions, hours and indices. The gap-aware path engages only where a node has said, in
   its own export, that it has holes. */
function overlapIntervals(a, b) {
  var sa = recSegments(a),
    sb = recSegments(b);
  if (!sa && !sb) {
    var w = overlapInterval(a, b);
    return w ? [[w.startMs, w.endMs]] : [];
  }
  var wa = recWindow(a),
    wb = recWindow(b);
  if (!wa || !wb) return [];
  if (!sa) sa = [[wa.startMs, wa.endMs]];
  if (!sb) sb = [[wb.startMs, wb.endMs]];
  // Same alignment rule as overlapInterval: real instants only when BOTH offsets are present AND
  // differ. Intersect in the aligned frame, report back in a's own wall-clock frame.
  var shA = 0,
    shB = 0;
  if (a.offsetMin != null && b.offsetMin != null && a.offsetMin !== b.offsetMin) {
    shA = a.offsetMin * 60000;
    shB = b.offsetMin * 60000;
  }
  var out = [];
  for (var i = 0; i < sa.length; i++) {
    for (var j = 0; j < sb.length; j++) {
      var st = Math.max(sa[i][0] - shA, sb[j][0] - shB),
        en = Math.min(sa[i][1] - shA, sb[j][1] - shB);
      if (en > st) out.push([st + shA, en + shA]);
    }
  }
  return out;
}

/* A CONTINUOUS record whose recorded stretches nobody could find. GlucoDex writes one start with no
   length when it does not know the interval of its rows. That start stands for the whole record, and
   not for a short reading, so its window is time that MAY be recorded (Petrel #31128). */
function _gapsUnknown(r) {
  var segs = recSegments(r);
  return (
    !!segs &&
    r.coverage.kind === 'continuous' &&
    segs.every(function (g) {
      return g[1] <= g[0];
    })
  );
}

/* The shared time of ONE pair in the pair list, without the holes that a file names (Tern #31105).
   The list used `overlapInterval`, so a 20 min hole in the ECG stayed in the minutes of each pair, in
   the union and in the sum, while `intersectionMin` took it off: one page, two totals. With no named
   coverage on either side this returns the interval of before, unchanged.
   `segments` holds the recorded stretches, and the bounds are the first start and the last end.
   A POINT segment (`durSec` null) in the recorded time of the other file is shared time of unknown
   length: `overlapMin` is null then, never 0. A file with ONE point has a window of no length, so
   `overlapInterval` gives null for it; the points are examined all the same (Petrel #31120).
   A record with unknown gaps shares time of unknown length with each stretch its window crosses. */
function pairOverlap(a, b) {
  var sa = recSegments(a),
    sb = recSegments(b);
  if (!sa && !sb) return overlapInterval(a, b);
  if (!recWindow(a) || !recWindow(b)) return null;
  var utc = a.offsetMin != null && b.offsetMin != null && a.offsetMin !== b.offsetMin,
    basis = utc ? 'utc-instant' : 'wall-clock';
  var ivs = _mergeIvs(overlapIntervals(a, b));
  if (ivs.length) {
    return { startMs: ivs[0][0], endMs: ivs[ivs.length - 1][1], overlapMin: +(_mergeMs(ivs) / 60000).toFixed(1), basis: basis, segments: ivs };
  }
  var shift = function (segs, r, back) {
    return segs.map(function (g) {
      return utc ? [g[0] - r.offsetMin * 60000 + back, g[1] - r.offsetMin * 60000 + back] : [g[0], g[1]];
    });
  };
  var back = utc ? a.offsetMin * 60000 : 0,
    whole = function (r) {
      var w = recWindow(r);
      return w ? [[w.startMs, w.endMs]] : [];
    },
    pa = shift(sa && !_gapsUnknown(a) ? sa : whole(a), a, back),
    pb = shift(sb && !_gapsUnknown(b) ? sb : whole(b), b, back);
  // Any crossing left here has an open side: a crossing of two known stretches returned above.
  var may = _intersectIvs(_mergeIvs(pa), _mergeIvs(pb));
  if (may.length) return { startMs: may[0][0], endMs: may[may.length - 1][1], overlapMin: null, basis: basis, segments: [] };
  var hits = [],
    pointsIn = function (pts, spans) {
      pts.forEach(function (g) {
        if (g[1] > g[0]) return;
        for (const q of spans) {
          if (g[0] >= q[0] && g[0] <= q[1]) {
            hits.push(g[0]);
            return;
          }
        }
      });
    };
  pointsIn(pa, pb);
  pointsIn(pb, pa);
  if (!hits.length) return null;
  hits.sort(function (x, y) {
    return x - y;
  });
  return { startMs: hits[0], endMs: hits[hits.length - 1], overlapMin: null, basis: basis, segments: [] };
}

/* "Could these two have been recorded together?" — for the fusion rules that publish a ONE-SESSION
   claim (§3.4, §3.5). A proven-disjoint pair must never be fused. But a record whose WINDOW IS
   UNKNOWN is not a disjoint record: §6.2 of the same audit shows HRVDex and GlucoDex declare no
   duration key at all, so `recWindow` returns null for them. Rejecting those would trade a wrong
   number for a MISSING one and silently drop whole nodes out of fusion — the mirror-image defect.
   So: fuse when the windows overlap, or when at least one window is unknown; and publish whether
   the overlap was actually VERIFIED so the "one session" claim can be read for what it is. */
function _mayOverlap(a, b) {
  if (!recWindow(a) || !recWindow(b)) return true; // unknown ⇒ cannot disprove
  // §6.2 — when either side declares sparse coverage, "did they overlap" is a question about RECORDED
  // time, not about envelopes. An envelope overlap between two sparse records proves nothing.
  var seg = segmentsOverlap(a, b);
  if (seg) return seg.any;
  return !!overlapInterval(a, b);
}
function _overlapVerified(a, b) {
  return !!(recWindow(a) && recWindow(b) && overlapInterval(a, b));
}

/* ── M2 · ONE SESSION, AND THE LOAD ORDER DOES NOT CHOOSE IT (Tern #11745) ──────────────────────────
   `fuseHrvResource` and `fuseCvhrCorroboration` took the FIRST finger record and the FIRST partner
   record on the bus and published a one-session claim over them. A bus holding several nights is the
   normal upload shape, so that joined a waveform from one night to a ring night a week later and
   reported a bridge ratio and a CVHR gap as if one night produced both. Their sibling
   `fusePulseCrossCheck` already carried the window test; this is that test, shared.
   THE CHOICE IS DETERMINISTIC: the largest MEASURED overlap wins, so a second finger export cannot
   change the answer by arriving first. A pair whose window is unknown stays eligible as the last
   resort, because `_mayOverlap` cannot disprove it and refusing it would drop whole nodes out of
   fusion — the mirror-image defect. `overlapVerified` says which of the two happened.
   Returns null when every pair is proven disjoint. */
function _pickOverlappingPair(as, bs) {
  var best = null;
  for (var i = 0; i < as.length; i++) {
    for (var j = 0; j < bs.length; j++) {
      var ra = as[i].rec,
        rb = bs[j].rec;
      if (!_mayOverlap(ra, rb)) continue;
      var ov = _overlapVerified(ra, rb) ? overlapInterval(ra, rb) : null;
      var cand = { a: as[i], b: bs[j], overlapMin: ov ? ov.overlapMin : null, overlapVerified: !!ov };
      if (best == null) best = cand;
      else if (cand.overlapMin != null && (best.overlapMin == null || cand.overlapMin > best.overlapMin)) best = cand;
    }
  }
  return best;
}

/* ════════════════════════════════════════════════════════════════════════
   §5 FUSION RULES — each independently skippable; evidence-based.
   ════════════════════════════════════════════════════════════════════════ */
function _byNode(recs, node) {
  return recs.filter(function (r) {
    return r.node === node && !r.dateUnknown;
  });
}
function _eventsOfType(rec, types) {
  return rec.events.filter(function (e) {
    return types.indexOf(e.impulse) >= 0;
  });
}

/* ════ CONSEQUENCE-COROBORATION · Part B (oximeter self-gate brief) ══════════
   A real systemic desaturation FORCES a compensatory tachycardia / sympathetic
   surge on ANY live HR node (and usually an arousal). This is NOT a headcount
   vote — it is a capability + consequence filter:
     · capability — only sensors that can observe the event OR its obligate
       consequence vote. Green-LED PPG carries no SpO₂ value to corroborate WITH,
       but it can still REFUTE the event via the HR consequence.
     · lone truths are real — a genuine isolated desat (only an oximeter worn)
       is never discarded; with no live HR witness it reads 'unconfirmed-desat'.
   This is an ADDITIONAL gate on `desat` findings; the apnea match window
   (LEAD=15 / TRAIL=60, R4) is left untouched. R7: it affects the verdict/publish
   decision only and never retro-edits `conf` (down-weighting still flows through
   effConf = conf × (sqi ?? 1)). */
var CONSEQUENCE = { SURGE_WIN_SEC: 30, EXPECT_DEPTH_PCT: 4 };
// HR-source authority ladder (capability filter, §6): chest ECG is the most
// reliable HR/bpm source, then the pulse-oximeter pulse rate, then green-LED PPG.
// Used to pick the witness for consequence-corroboration AND for graceful HR/bpm
// degradation when a higher-authority source drops out (Part C).
var HR_AUTHORITY = { ECGDex: 1, PulseDex: 2, OxyDex: 2, PpgDex: 3 };
function pickHRAuthority(hrNodesLive) {
  if (!Array.isArray(hrNodesLive) || !hrNodesLive.length) return null;
  var ranked = hrNodesLive
    .filter(function (h) {
      return h && HR_AUTHORITY[h.node] != null;
    })
    .slice()
    .sort(function (a, b) {
      return HR_AUTHORITY[a.node] - HR_AUTHORITY[b.node];
    });
  return ranked.length ? ranked[0] : null;
}
/* The depth of a desaturation, under each name that a node writes. OxyDex writes `meta.depth` and
   CPAPDex writes `meta.depthPct`. A depth that no field states is null, and never 0 %. */
function _desatDepthPct(desat) {
  var m = desat.meta || {};
  var stated = [desat.depthPct, m.depthPct, m.depth, m.desatDepth, desat.depth];
  for (var i = 0; i < stated.length; i++) {
    if (typeof stated[i] === 'number' && isFinite(stated[i])) return stated[i];
  }
  return null;
}
function corroborateDesat(desat, hrNodesLive) {
  if (!desat) return desat;
  if (desat.artifact) {
    desat.verdict = 'artifact';
    return desat;
  } // already self-gated at the node
  var onset = desat.tMs != null ? desat.tMs : desat.onsetMs;
  var depth = _desatDepthPct(desat);
  var expectSurge = depth != null && depth >= CONSEQUENCE.EXPECT_DEPTH_PCT; // meaningful desats demand an HR response
  var hrNode = pickHRAuthority(hrNodesLive); // ECG > pulse-ox > PPG
  if (hrNode) {
    var w0 = onset,
      w1 = onset + CONSEQUENCE.SURGE_WIN_SEC * 1000;
    var surges = hrNode.surges || [];
    var surge =
      onset != null &&
      surges.some(function (s) {
        var t = s != null && s.tMs != null ? s.tMs : s;
        return t != null && t >= w0 && t <= w1;
      });
    if (expectSurge && !surge) {
      desat.verdict = 'artifact-no-consequence';
    } // depth demanded a surge; none came ⇒ drop
    else if (depth == null && !surge) {
      /* Nothing states how deep the fall was, so nothing says whether it owed a surge, and no surge
         came. That is neither a confirmation nor an artifact. */
      desat.verdict = 'unconfirmed-no-depth';
    } else {
      desat.verdict = 'confirmed';
    }
    desat.hrWitness = hrNode.node;
  } else {
    desat.verdict = 'unconfirmed-desat'; // real-or-not unknowable; never publish the nadir as truth
  }
  return desat;
}

/* 1 — desat ⟷ autonomic surge ⇒ confirmed_apnea_event (the headline). */
/* ── APNEA TYPING — TYPE WITHDRAWN (INTEGRATOR-APNEA-TYPING-REVIEW-2026-07-22 §4, option 1) ──────
   APNEA-TYPING-FUSION-2026-07-18 §1.1 typed each desaturation OBSTRUCTIVE vs CENTRAL from MotionDex's
   chest-ACC effort series (effort present ⇒ obstructive, flat ⇒ central). The PLUMBING was sound — it
   abstained on missing coverage and never guessed. **The FEATURE does not separate the two classes.**

   CORRECTED 2026-12-19. The first run (July 2026) read the chest for the seconds AFTER each event,
   because the stamp of a device-scored event is its END (`tools/event-stamp-side.mjs`). Its headline,
   effort at 0.99× of the night level in central apneas, describes that later stretch. In the event
   itself (`tools/effort-event-window.mjs`, 94 nights, 921 central and 35 obstructive apneas):

     effort during CENTRAL apnea, vs that night's own level ...... 0.23×  (0.21–0.24), it FALLS
     effort during OBSTRUCTIVE apnea ............................. 0.33×  (0.24–0.56), it falls too
     the same two, vs the 30 s before the event .................. 0.12× and 0.20× (0.10–0.33)
     separation of the two, vs the night level ................... AUC 0.69 (0.58–0.81)
     separation of the two, vs the 30 s before the event ......... AUC 0.64 (0.55–0.74)

   So the chest does follow a central apnea, and the typing rule still fails: effort falls in both classes,
   against either baseline, and the two separate weakly on 35 obstructive events. Two facts about the old rule
   stand on their own: (1) 0.004 g is Ryser 2022's PEAK threshold on a 3-axis vector magnitude at 50 Hz,
   applied here to the RMS of one differently-filtered axis — net 0.2×–3× and rate-dependent; (2) an
   absolute gate is the wrong SHAPE regardless of value, since AASM defines apnea relative to the
   patient's own recent baseline and tilt amplitude is posture- and coupling-dependent.

   So we ABSTAIN rather than re-base. This matches the published asymmetry (Nassi 2022: one effort
   channel recovers 84% of central but only 51% of obstructive — thoracoabdominal paradox is
   unobservable with a single sensor) and the most recent chest-accelerometer AHI system's own
   limitation: it "is not capable of distinguishing obstructive from central apnea events"
   (Schipper 2026, Front Sleep).

   WHAT REMAINS. The effort series is a real signal and MotionDex keeps emitting it unchanged; this
   function keeps walking it to report COVERAGE — how many desats the chest ACC actually witnessed —
   which is a measurement, not an inference. What it no longer does is name a TYPE from amplitude:
     every covered desat ⇒ UNTYPED, with `typingWithdrawn:true` + a reason
     no effort COVERAGE   ⇒ UNTYPED (unchanged — a coverage gap never manufactured a central)
     no MotionDex on bus  ⇒ null (unchanged graceful no-op)
   `obstructive`/`central` are NULL, not 0 — a zero would read as "measured none", which is precisely
   the false claim being withdrawn (Clock Contract §2.6's honesty rule, applied to a count).
   `usable:false` + `underpowered:true` are held so that EVERY pre-existing consumer gate closes.
   Re-opening this needs a second sensor (thorax+abdomen) or a second modality (PAT), not a new constant. */
var APNEA_TYPE_LEAD_MS = 15000; // look this far BEFORE the desat — SpO₂ lags the apnea (circulation + lung O₂ stores)
/* `APNEA_TYPE_OBSTRUCTIVE_FRAC` (0.5) and `APNEA_TYPE_MIN_TYPED` (5) were deleted with the rule they
   parameterised — a live constant for a withdrawn decision is an invitation to re-enable it by tuning. */
// Significance level for the desat⟷surge coupling verdict (§3.2). Also sets how many circular-shift
// surrogates the Integrator must request: p can never fall below 1/(shifts+1), so a verdict at 0.05
// needs ≥ 20 of them. Conventional α, stated once, read by both the request and the verdict.
var COUPLING_ALPHA = 0.05;

function typeApneaByEffort(recs) {
  var motion = _byNode(recs, 'MotionDex').filter(function (r) {
    return r.summary && Array.isArray(r.summary.effortSeries) && r.summary.effortSeries.length;
  });
  if (!motion.length) return null; // no MotionDex on the bus → no typing (graceful)

  var eps = [],
    cadMs = 10000;
  // (`motionSqi` was folded into each typed event's `conf`; with no typed event emitted there is
  // nothing to weight, and MotionDex already publishes it on the bus for anyone who wants it.)
  motion.forEach(function (r) {
    if (r.summary.effortCadenceSec != null) cadMs = r.summary.effortCadenceSec * 1000;
    r.summary.effortSeries.forEach(function (e) {
      if (e.tMs != null) eps.push(e);
    });
  });
  if (!eps.length) return null;
  eps.sort(function (a, b) {
    return a.tMs - b.tMs;
  });

  var DESAT_TYPES = APNEA_DESAT_TYPES;
  var desats = [];
  recs.forEach(function (r) {
    if (r.dateUnknown) return;
    _eventsOfType(r, DESAT_TYPES).forEach(function (e) {
      if (e.tMs != null) desats.push({ ev: e, node: r.node });
    });
  });
  if (!desats.length) return null;

  var out = {
    obstructive: null, // NULL, not 0 — see the header: a zero reads as "measured none"
    central: null,
    untyped: 0,
    total: desats.length,
    events: [], // no typed impulse is emitted onto the bus any more
    effortCovered: 0, // desats the chest ACC actually witnessed — a MEASUREMENT, retained
    coverageAssumed: false,
    typed: 0,
    typingWithdrawn: true,
    withdrawnReason:
      'effort amplitude does not separate central from obstructive apnea: over 94 nights of device-scored apneas the chest effort falls in both (0.23x the night’s own level in central, 0.33x in obstructive), and the best separation is weak (AUC 0.69, interval 0.58-0.81, 35 obstructive events). INTEGRATOR-APNEA-TYPING-REVIEW-2026-07-22 §8.',
    underpowered: true,
    usable: false
  };
  desats.forEach(function (d) {
    // OxyDex's export names the length `meta.duration`, the Integrator's own synth path `meta.durSec`.
    // ∅ No length = no window: the old 10 s default tested an unknown span and exported effortCovered.
    var _dm = d.ev.meta || {};
    var _dur = _dm.durSec != null ? _dm.durSec : _dm.duration != null ? _dm.duration : null;
    var durMs = typeof _dur === 'number' && isFinite(_dur) ? _dur * 1000 : null;
    var lo = d.ev.tMs - APNEA_TYPE_LEAD_MS,
      hi = durMs == null ? null : d.ev.tMs + durMs;
    var covered = 0;
    for (var i = 0; hi != null && i < eps.length; i++) {
      if (eps[i].tMs + cadMs <= lo) continue;
      if (eps[i].tMs >= hi) break;
      if (eps[i].present == null) continue; // chest ACC NOT recording — out of the denominator, never a "central"
      covered++;
    }
    // Every desat is UNTYPED now. `effortCovered` still distinguishes "the chest ACC was there and we
    // decline to type it" from "the chest ACC was not recording" — the same distinction the old
    // no-coverage branch protected, kept as a count instead of as a type.
    if (covered) out.effortCovered++;
    out.untyped++;
  });
  return out;
}

/* ── ONE OBSERVER OWNS THE DESAT SPINE (DEEP-AUDIT-III §3.1) ─────────────────
   `gather()` below dedupes the desat pool by `impulse@round(tMs/1000)`. That key
   only ever collapses events whose stamps round to the SAME SECOND — i.e. the
   same record loaded twice. Two DIFFERENT oximeters watching one night run on two
   clocks and never round together, so every apnea entered the pool twice and the
   surfaced index DOUBLED: 7.5/h (mild) became 15/h (moderate) by adding a device,
   not a symptom. DEEP-AUDIT-2026-07-11 §15 opened this door for a good reason
   (impulse-keyed pooling, so CPAPDex's desat_event can fuse) and the double-count
   rode in with it.

   Why an AUTHORITY SPINE and not a time-window merge: the only tolerance in scope
   is `dtMs`, which defaults to 120 s. Apneas recur every 20–60 s in severe OSA, so
   merging "desats within dtMs from different nodes" would collapse genuinely
   distinct events and UNDER-count exactly where the count matters most. Any
   tighter tolerance would be a guess about inter-device clock skew AND about
   device-specific nadir averaging. So we do what `pickHRAuthority` already does
   for the HR witness: ONE observer supplies the events, the rest are recorded as
   corroboration.

   The choice is COVERAGE-first — the observer that actually witnessed more of the
   night (its own union with the cardiac nodes) — because coverage is measured, not
   claimed, and counts hours rather than events, so it cannot bias toward a noisier
   device. Only ties fall through to a node ladder, which encodes one physical
   fact: a wired oximeter cannot drop a BLE link. Events AND the AHI denominator
   both come from the chosen observer, so the index stays self-consistent. */
var DESAT_OBSERVER_AUTHORITY = { CPAPDex: 1, OxyDex: 2, PpgDex: 3 };

/* Merged union of every (oxy × cardiac) overlap. A union — not the sum of pairwise
   overlaps — so one oximeter night overlapping two cardiac recordings is counted
   ONCE (no inflated AHI denominator). */
function _desatUnion(oxyRecs, cardiacRecs, opts) {
  // `envelopeOnly` reproduces the pre-gap-aware union deliberately — NOT as a fallback, but so the
  // export can publish the envelope figure BESIDE the recorded one. A reader who cannot see both
  // cannot tell 7 h-of-7 from 2 h-of-7, which is the whole complaint this brief opened with.
  var envelopeOnly = !!(opts && opts.envelopeOnly);
  var raw = [];
  oxyRecs.forEach(function (o) {
    cardiacRecs.forEach(function (g) {
      // GAP-AWARE: every intersected RECORDED interval, not one envelope intersection. Identical to
      // the old single-interval push whenever neither side declares coverage (see overlapIntervals).
      if (envelopeOnly) {
        var w = overlapInterval(o, g);
        if (w) raw.push([w.startMs, w.endMs]);
        return;
      }
      var ivs = overlapIntervals(o, g);
      for (var k = 0; k < ivs.length; k++) raw.push([ivs[k][0], ivs[k][1]]);
    });
  });
  if (!raw.length) return { merged: [], hours: 0 };
  raw.sort(function (a, b) {
    return a[0] - b[0];
  });
  var merged = [raw[0].slice()];
  for (var ri = 1; ri < raw.length; ri++) {
    var last = merged[merged.length - 1],
      cur = raw[ri];
    if (cur[0] <= last[1])
      last[1] = Math.max(last[1], cur[1]); // overlap → extend
    else merged.push(cur.slice()); // disjoint → new interval
  }
  var totHrs = 0;
  merged.forEach(function (iv) {
    totHrs += (iv[1] - iv[0]) / 3600000;
  });
  return { merged: merged, hours: totHrs };
}

/* Pick the observer whose own union with the cardiac nodes covers the most of the
   night; ties → the authority ladder; still tied → node name, so the choice is
   deterministic. Returns null when nothing observed a desaturation. */
function pickDesatObserver(oxyRecs, cardiacRecs) {
  var byNode = {};
  (oxyRecs || []).forEach(function (r) {
    var n = r.node || 'unknown';
    (byNode[n] = byNode[n] || []).push(r);
  });
  var names = Object.keys(byNode);
  if (!names.length) return null;
  var scored = names.map(function (n) {
    return { node: n, recs: byNode[n], hours: _desatUnion(byNode[n], cardiacRecs).hours };
  });
  scored.sort(function (a, b) {
    if (b.hours !== a.hours) return b.hours - a.hours; // more of the night witnessed wins
    var ra = DESAT_OBSERVER_AUTHORITY[a.node] != null ? DESAT_OBSERVER_AUTHORITY[a.node] : 99;
    var rb = DESAT_OBSERVER_AUTHORITY[b.node] != null ? DESAT_OBSERVER_AUTHORITY[b.node] : 99;
    if (ra !== rb) return ra - rb;
    return a.node < b.node ? -1 : a.node > b.node ? 1 : 0;
  });

  return {
    node: scored[0].node,
    recs: scored[0].recs,
    alsoObservedBy: scored.slice(1).map(function (s) {
      return s.node;
    }),
    candidates: scored.map(function (s) {
      return { node: s.node, overlapHours: +s.hours.toFixed(2) };
    })
  };
}

/* The audit trail for `apnea.overlapHours` — see its call site for why it exists. Pure; derives
   nothing the union did not already compute except the envelope comparison. */
function _overlapCoverage(oxyRecs, cardiacRecs, u, totHrs) {
  var declaredBy = [];
  (oxyRecs || []).concat(cardiacRecs || []).forEach(function (r) {
    if (r && recSegments(r) && declaredBy.indexOf(r.node) < 0) declaredBy.push(r.node || 'unknown');
  });
  var envHrs = declaredBy.length ? _desatUnion(oxyRecs, cardiacRecs, { envelopeOnly: true }).hours : totHrs;
  return {
    basis: declaredBy.length ? 'recorded' : 'envelope',
    recordedHours: totHrs == null ? null : +totHrs.toFixed(2), // null: shared time of unknown length
    // An envelope of 0 beside an unknown length is one reading alone: it has no length to state.
    envelopeHours: envHrs == null || (totHrs == null && !(envHrs > 0)) ? null : +envHrs.toFixed(2),
    // How much of the bracket was actually recorded. Null rather than 1 when the envelope is zero —
    // a ratio with no denominator is unknown, not complete.
    recordedFrac: totHrs != null && envHrs > 0 ? +(totHrs / envHrs).toFixed(3) : null,
    segments: u && u.merged ? u.merged.length : 0,
    declaredBy: declaredBy.sort()
  };
}

/* ── THE MATCHING, EXTRACTED (DEEP-AUDIT-VI-FOLLOWUPS §4.2) ────────────────────────────────
   Each desat takes the nearest UNUSED surge inside the directionality gate, greedy in desat-time
   order. Pulled out of fuseApneaEvents for ONE reason: the chance-null below must score the SAME
   statistic this produces. A null that models a different statistic than the one published is the
   defect §4.2 measured — the analytic lambda modelled independent per-desat trials while the code
   counts an exclusive matching, and overstated chance by 21%. Sharing this function makes that
   class of mismatch impossible by construction rather than by review.
   Returns the matched [desatIdx, surgeIdx] pairs in desat order; the caller builds findings. */
/* The surrogate shift set — EventCoupling's own, so the resonance work is not re-derived here.
   shiftsForAlpha(0.05) buys enough shifts that p < 0.05 is REACHABLE at all (its default 10 floor
   p at 1/11 = 0.091). Falls back to the module default if the primitive is absent from a lane. */
function _EC_SHIFTS() {
  var EC = (typeof EventCoupling !== 'undefined' && EventCoupling) || (typeof window !== 'undefined' && window.EventCoupling) || null;
  if (EC && typeof EC.shiftsForAlpha === 'function') return EC.shiftsForAlpha(0.05);
  return [];
}

function _matchDesatsToSurges(desats, surges, leadMaxSec, trailMaxSec) {
  var pairs = [],
    usedSurge = new Set();
  for (var di = 0; di < desats.length; di++) {
    var d = desats[di],
      best = null,
      bd = Infinity;
    for (var si = 0; si < surges.length; si++) {
      if (usedSurge.has(si)) continue;
      var lat = (surges[si].tMs - d.tMs) / 1000; // +ve = surge AFTER desat
      if (lat < -leadMaxSec || lat > trailMaxSec) continue; // directionality gate
      var dd = Math.abs(surges[si].tMs - d.tMs);
      if (dd < bd) {
        bd = dd;
        best = si;
      }
    }
    if (best != null) {
      usedSurge.add(best);
      pairs.push([di, best]);
    }
  }
  return pairs;
}

/* ── COVERED-TIME CIRCULAR SHIFT ───────────────────────────────────────────────────────────
   A surrogate surge that lands in a RECORDING GAP is unobservable, so counting it as a chance
   opportunity biases the null. Wrapping in wall time does exactly that on a gappy night. So the
   shift happens in COVERED-TIME coordinates: map each surge onto cumulative covered ms, displace
   circularly modulo the total covered duration, map back. The surge COUNT is preserved exactly and
   no surrogate is ever placed where nothing was observing. On a gapless night this reduces to a
   plain circular shift within the span. */
function _coveredShift(surges, merged, shiftMs) {
  if (!merged || !merged.length) return surges;
  var tot = 0,
    cum = [];
  for (var i = 0; i < merged.length; i++) {
    cum.push(tot);
    tot += merged[i][1] - merged[i][0];
  }
  if (!(tot > 0)) return surges;
  var out = [];
  for (var k = 0; k < surges.length; k++) {
    var t = surges[k].tMs,
      c = null;
    for (var j = 0; j < merged.length; j++) {
      if (t >= merged[j][0] && t < merged[j][1]) {
        c = cum[j] + (t - merged[j][0]);
        break;
      }
    }
    if (c == null) continue; // observed outside coverage — not an opportunity either
    var d2 = (c + shiftMs) % tot;
    if (d2 < 0) d2 += tot;
    for (var m = merged.length - 1; m >= 0; m--) {
      if (d2 >= cum[m]) {
        out.push({ tMs: merged[m][0] + (d2 - cum[m]) });
        break;
      }
    }
  }
  out.sort(function (a, b) {
    return a.tMs - b.tMs;
  });
  return out;
}

/* The desaturation impulses the apnea pool is keyed by — hoisted out of `fuseApneaEvents` so the
   attribution kernel below cannot drift from the pool it attributes. The §15 note inside the
   function is why this is keyed by EVENT and not by node. */
var APNEA_DESAT_TYPES = ['spo2_desaturation', 'desat_event'];

function fuseApneaEvents(recs, dtMs, gate) {
  // CARDIAC surge sources: ECGDex (primary) + PpgDex (PPG-derived). A desat is
  // confirmable by an autonomic surge from EITHER — PpgDex is a first-class node
  // here, not silently dropped (R2). OxyDex anchors the desaturation.
  /* DEEP-AUDIT-2026-07-11 §15: the desaturation pool was keyed by NODE (`_byNode(recs,'OxyDex')`), not by
     IMPULSE. EVENT-LEXICON.md is explicit that impulses are keyed by the EVENT, not the signal that
     observed it, and it lists CPAPDex as a first-class `desat_event` emitter (it was deliberately migrated
     desat → desat_event to join this very pool). It could not: a CPAP+ECG night produced fusion.apnea =
     null. Metamorphic proof: a byte-identical desat_event stream changes only its `node` label and the
     whole rule vanishes. Pool by the events a record actually CARRIES — any node that observes a
     desaturation can corroborate one. (The per-node confidence tiering downstream is unchanged.) */
  var DESAT_TYPES = APNEA_DESAT_TYPES;
  var oxyAll = recs.filter(function (r) {
    return !r.dateUnknown && _eventsOfType(r, DESAT_TYPES).length;
  });
  var ecg = _byNode(recs, 'ECGDex'),
    ppg = _byNode(recs, 'PpgDex');
  var cardiac = ecg.concat(ppg);
  if (!oxyAll.length || !cardiac.length) return null;
  // ONE observer supplies the desat spine (§3.1). With a single oximeter on the
  // bus — every night in the corpus today — this is a no-op.
  var observer = pickDesatObserver(oxyAll, cardiac);
  var oxy = observer ? observer.recs : oxyAll;
  var desatObserver = observer ? { node: observer.node, alsoObservedBy: observer.alsoObservedBy, candidates: observer.candidates } : null;
  // ── R5 DIRECTIONALITY GATE ───────────────────────────────────────────────
  // An obstructive event's autonomic surge should COINCIDE-OR-TRAIL the SpO₂
  // nadir (it may lead only slightly as effort ramps). Asymmetric window, in
  // SECONDS: latencySec = (surge − desat)/1000 must satisfy −lead ≤ lat ≤ +trail.
  gate = gate || {};
  var leadMaxSec = gate.leadMaxSec != null ? gate.leadMaxSec : 15;
  var trailMaxSec = gate.trailMaxSec != null ? gate.trailMaxSec : 60;

  // ── Build the MERGED UNION of every OxyDex × (ECGDex|PpgDex) overlap interval.
  //    Using a union (not the sum of pairwise overlaps) means a single OxyDex
  //    night overlapping two cardiac recordings is counted ONCE — no
  //    double-counting of events and no inflated AHI denominator. ────────────
  var _u = _desatUnion(oxy, cardiac);
  /* ∅ An oximeter file with one reading has no length. When that reading lies inside the heart recording, the
     two share time of unknown length (`pairOverlap` gives `overlapMin: null`). That is not "no overlap", so it
     has its own reason, and its hours are null and not 0. */
  var _lengthUnknown =
    !_u.merged.length &&
    oxy.some(function (o) {
      return cardiac.some(function (c) {
        var p = pairOverlap(o, c);
        return !!p && p.overlapMin == null;
      });
    });
  var _noHoursReason = _lengthUnknown ? 'overlap-length-unknown' : 'no-overlap';
  if (!_u.merged.length)
    return {
      findings: [],
      confirmedAHI: null,
      /* ∅ A1 (Tern batch 73) — a null index says WHY on every path, so the card and the KPI can
         explain the dash instead of printing a 0 or inventing a verdict. */
      confirmedAHIReason: _noHoursReason,
      confirmedAHIReportable: false,
      // Same key on this path as on the fused one, so a reader never branches on its presence.
      contributions: null,
      overlapHours: _lengthUnknown ? null : 0,
      // Same block on the no-overlap path so a reader never has to branch on its presence. A zero
      // recorded union with a NON-zero envelope is exactly the case worth seeing: the recordings
      // bracketed each other but never ran at the same time.
      overlapCoverage: _overlapCoverage(oxy, cardiac, _u, _lengthUnknown ? null : 0),
      apneaAuthority: _deviceScoredAuthority(recs, null, oxy),
      desatObserver: desatObserver,
      matched: { desat: 0, surge: 0 },
      total: { desat: 0, surge: 0 },
      unmatched: { desat: [], surge: [] },
      /* API sweep F030 — no surge was gathered, because surges are read inside the union only. A rate
         and an expectation over that empty population are absences, not measured zeros. */
      nullModel: {
        expectedConfirmed: null,
        /* ∅ AR-1 (Tern #26047 §3) — no surrogate ran over an empty pool, so there is no p-value.
           `belowChance` stays true, because other pages read it. */
        pAtLeastObserved: null,
        belowChance: true,
        surgeRatePerHr: null,
        directionalWindowSec: leadMaxSec + trailMaxSec,
        reason: _noHoursReason
      },
      coupling: null
    };
  var merged = _u.merged,
    totHrs = _u.hours;
  function inUnion(tMs, beforeMs, afterMs) {
    for (var i = 0; i < merged.length; i++) {
      if (tMs > merged[i][0] - beforeMs && tMs <= merged[i][1] + afterMs) return true;
    }
    return false;
  }
  /* D4 — THE INDEX COUNTS ONLY INSIDE THE HOURS THAT IT DIVIDES BY. Both pools took `dtMs` (120 s) of
     slack on each side of the union, so six desaturations after a shared hour gave that hour an index
     of 6. A desaturation now has to lie in the union. A surge keeps the slack for one purpose: it can
     answer a desaturation that lies just inside the edge. A surge out there that answers none is in no
     count and in no rate. `EVENT_STAMP_MS` is the cut of a date-less `HH:MM:SS` stamp: an event of the
     first second can read up to 1 s before a start that holds milliseconds. */
  var EVENT_STAMP_MS = 1000;
  function inHours(e) {
    return inUnion(e.tMs, EVENT_STAMP_MS, 0);
  }

  // ── Gather ALL desats / surges inside the union, then DEDUPE identical events
  //    (same impulse + tMs within 1 s) so the same night seen via two ECG
  //    recordings can't enter the pool twice. ────────────────────────────────
  function gather(recList, types, slackMs) {
    var pool = [],
      seen = {};
    recList.forEach(function (r) {
      _eventsOfType(r, types).forEach(function (e) {
        if (slackMs > 0 ? !inUnion(e.tMs, slackMs, slackMs) : !inHours(e)) return;
        var key = e.impulse + '@' + Math.round(e.tMs / 1000);
        if (seen[key]) return;
        seen[key] = 1;
        pool.push(e);
      });
    });
    pool.sort(function (a, b) {
      return a.tMs - b.tMs;
    });
    return pool;
  }
  var desats = gather(oxy, DESAT_TYPES, 0);
  // EVENT-LEXICON §4 (OXYDEX-NODE-EXPORT-ENVELOPE-FOLLOWUPS-II §3): cvhr_surge DROPPED — no node
  // emits it (ECGDex + PpgDex emit autonomic_surge for CVHR surges); autonomic_arousal stays for the
  // legacy OxyDex bare-array synthesis fallback. Canonical surge name is autonomic_surge.
  var surges = gather(cardiac, ['autonomic_surge', 'autonomic_arousal'], dtMs);

  // ── Single global matching pass: each desat → nearest UNUSED surge whose
  //    latency passes the DIRECTIONALITY GATE (−lead ≤ lat ≤ +trail). A surge
  //    that precedes the nadir by more than `lead` is rejected (it cannot be
  //    that desat's arousal response). Greedy in desat-time order. ────────────
  var findings = [],
    unmatchedDesat = [],
    usedSurge = new Set();
  /* §4.2 — the pairs come from _matchDesatsToSurges so the chance-null below scores THIS statistic
     through the same function. `usedSurge` is still populated because unmatchedSurge reads it. */
  var _pairs = _matchDesatsToSurges(desats, surges, leadMaxSec, trailMaxSec),
    _pairBy = new Map();
  for (var _pi = 0; _pi < _pairs.length; _pi++) _pairBy.set(_pairs[_pi][0], _pairs[_pi][1]);
  desats.forEach(function (d, _di) {
    var best = _pairBy.has(_di) ? _pairBy.get(_di) : null;
    if (best != null) {
      usedSurge.add(best);
      var s = surges[best];
      /* Hoisted so the null check NARROWS — calling effConf() twice leaves the second call unnarrowed
         (TS2531) and recomputes a value we already have. */
      var _ecD = effConf(d),
        _ecS = effConf(s);
      findings.push({
        tMs: d.tMs,
        durSec: (d.meta && d.meta.durSec) || null,
        type: 'confirmed_apnea_event',
        conf: combineConf([effConf(d), effConf(s)]),
        /* §3.3 — CARRY THE OBSERVING NODE. This hardcoded 'OxyDex' on the desat side, which was
           correct while the pool was `_byNode(recs,'OxyDex')`; DEEP-AUDIT-2026-07-11 §15 made the
           pool IMPULSE-keyed so any observer's desat_event can fuse, and the attribution was never
           updated with it. Result: every confirmed_apnea_event credited OxyDex even when OxyDex was
           not on the bus at all. The surge side was already done right (`s.node || 'ECGDex'`) — this
           is that, mirrored. */
        nodes: [d.node || 'OxyDex', s.node || 'ECGDex'],
        sources: [
          /* DEEP-AUDIT-IV §3-RESULT — `|| 0` wrote `effConf: 0` beside `conf: null` when conf was
             absent, contradicting this tool's own published formula (`effConf = conf × (sqi ?? 1)`,
             surfaced at the schema note below, which also tells the reader these fields are RETAINED
             here). The brief's own dismissal — "no evidence arguably IS 0" — is the same reasoning
             that produced a fabricated GREEN one bullet above it, so it is now a null. The posterior
             is untouched: `:1934` passes effConf() UNROUNDED to combineConf, which skips nulls. */
          { node: d.node || 'OxyDex', impulse: d.impulse, tMs: d.tMs, conf: d.conf, sqi: d.sqi != null ? d.sqi : null, effConf: _ecD == null ? null : +_ecD.toFixed(3) },
          { node: s.node || 'ECGDex', impulse: s.impulse, tMs: s.tMs, conf: s.conf, sqi: s.sqi != null ? s.sqi : null, effConf: _ecS == null ? null : +_ecS.toFixed(3) }
        ],
        meta: { desatDepth: _desatDepthPct(d), nadir: d.meta && d.meta.nadir, latencySec: +((s.tMs - d.tMs) / 1000).toFixed(0), desatNode: d.node || 'OxyDex', surgeNode: s.node || 'ECGDex' },
        note: 'O₂ desaturation confirmed by a directionally-consistent autonomic surge (' + '−' + leadMaxSec + 's…+' + trailMaxSec + 's). Neither node alone can assert this.'
      });
    } else unmatchedDesat.push(d);
  });
  // surges rejected purely on direction (a surge that LEADS a desat too far) are
  // still surfaced as unmatched, same as surges with no nearby desat.
  var unmatchedSurge = surges.filter(function (s, si) {
    return !usedSurge.has(si) && inHours(s);
  });
  var nSurges = usedSurge.size + unmatchedSurge.length; // D4 — the surges of the hours, and the edge ones that answered
  findings.sort(function (a, b) {
    return a.tMs - b.tMs;
  });

  // ── CONSEQUENCE-COROBORATION (Part B) ─────────────────────────────────────
  // The headline rule above already confirms desat⟷surge pairs by the R5
  // directional window. As an ADDITIONAL gate (it does NOT alter the matched /
  // AHI counts), classify EVERY desat by whether a real systemic desat's obligate
  // HR consequence is present on a live HR node, picked by authority (ECG >
  // pulse-ox > PPG). Confirmed pairs carry verdict 'confirmed'; unmatched desats
  // get 'artifact-no-consequence' (depth demanded a surge, none came),
  // 'unconfirmed-no-depth' (no stated depth and no surge) or
  // 'unconfirmed-desat' (no live HR witness). Witnesses are the cardiac surge
  // pool grouped by node — never the oximeter that reported the desat. ─────────
  var hrByNode = {};
  surges.forEach(function (s) {
    var k = s.node || 'ECGDex';
    (hrByNode[k] = hrByNode[k] || []).push(s.tMs);
  });
  var hrNodesLive = Object.keys(hrByNode).map(function (k) {
    return { node: k, surges: hrByNode[k] };
  });
  findings.forEach(function (f) {
    f.verdict = 'confirmed';
  });
  unmatchedDesat.forEach(function (d) {
    corroborateDesat(d, hrNodesLive);
  });
  var consequence = {
    hrWitness: (pickHRAuthority(hrNodesLive) || {}).node || null,
    confirmed: findings.length,
    noConsequence: unmatchedDesat.filter(function (d) {
      return d.verdict === 'artifact-no-consequence';
    }).length,
    unconfirmed: unmatchedDesat.filter(function (d) {
      return d.verdict === 'unconfirmed-desat' || d.verdict === 'unconfirmed-no-depth';
    }).length
  };

  // ── R5 NULL MODEL ─────────────────────────────────────────────────────────
  // How many confirmations would chance alone produce? Treat surges as a Poisson
  // process over the union; each desat exposes a directional window of width
  // (lead+trail). λ = nDesats · min(1, rate·window). Flag findings that don't
  // exceed chance (P(≥observed) not significant) so a coincidence can't pose as
  // a clinical event. Emit-but-flag — nothing is silently dropped. ────────────
  var unionSec = totHrs * 3600;
  /* SURGE RATE IS PER PERSON, NOT PER DEVICE (DEEP-AUDIT-III-FOLLOWUPS §1.2 — the surge-side twin of
     §3.1, found by mutation-checking §3.1's own fix). `gather()` dedupes with `impulse@round(tMs/1000)`,
     which only collapses stamps landing in the SAME second; two cardiac observers run two clocks and
     never round together, so the pooled surge count DOUBLED. That count feeds
     `surgeRate → pPerDesat → lambda`, and a doubled lambda pushes `belowChance` true — this defect
     SUPPRESSES real findings rather than inflating a count, which is the worse direction: a number that
     is too high eventually gets questioned, a missing one does not.
     The desat-side remedy (one observer owns the spine) must NOT be copied here. R2 above is a
     deliberate design decision — "a desat is confirmable by an autonomic surge from EITHER; PpgDex is a
     first-class node here, not silently dropped" — so MATCHING keeps the whole pool. What is per-person
     is the RATE: one body has one autonomic surge rate however many devices watch it. So the null model
     takes its rate from a SINGLE observer, chosen by the HR_AUTHORITY ladder that already exists for
     exactly this judgement, while every observer remains eligible to confirm. */
  var _surgeByNode = {},
    _surgesInHours = surges.filter(inHours); // D4 — the rate divides by the union, so it counts in the union
  _surgesInHours.forEach(function (sv) {
    var n = sv.node || 'ECGDex';
    _surgeByNode[n] = (_surgeByNode[n] || 0) + 1;
  });
  var _surgeNodes = Object.keys(_surgeByNode).sort(function (a, b) {
    var ra = HR_AUTHORITY[a] != null ? HR_AUTHORITY[a] : 99,
      rb = HR_AUTHORITY[b] != null ? HR_AUTHORITY[b] : 99;
    if (ra !== rb) return ra - rb;
    if (_surgeByNode[b] !== _surgeByNode[a]) return _surgeByNode[b] - _surgeByNode[a];
    return a < b ? -1 : 1;
  });
  var _rateNode = _surgeNodes.length ? _surgeNodes[0] : null;
  var _rateCount = _rateNode ? _surgeByNode[_rateNode] : _surgesInHours.length;
  var surgeRate = unionSec > 0 ? _rateCount / unionSec : 0; // surges per second, from ONE observer
  var winSec = leadMaxSec + trailMaxSec;
  /* §4.2 — EXACT per-desat probability. `min(1, rate*win)` is the linear approximation and
     overstates P(at least one surge in the window) by 6.6% at this corpus's rate/window
     (0.1292 vs 0.1212). Diagnostic only now, but a wrong diagnostic is still wrong. */
  var pPerDesat = 1 - Math.exp(-surgeRate * winSec);
  var lambda = desats.length * pPerDesat; // expected confirmations by chance
  var nConf = findings.length;
  /* ── THE CHANCE-NULL IS NOW A SURROGATE TEST, NOT A CLOSED FORM (§4.2, measured 2026-09-02) ──
     The analytic lambda above modelled INDEPENDENT PER-DESAT TRIALS. The statistic is an EXCLUSIVE
     greedy matching (_matchDesatsToSurges), so the two described different quantities and lambda
     overstated chance by 21% (8.28 vs E[nConf] 6.84 on 1500 simulated null nights). That is not a
     rounding error in a diagnostic: it gates `confirmedAHIReportable`, so it WITHHELD real findings
     — measured 0.95% published against its own nominal 5%.
     The null is now circular-shift surrogates of the real surge train scored through the SAME
     matching function. Three properties the closed form could not have:
       · it models the published statistic, because it calls the same code;
       · it keeps the surge train's real structure. Surges are over-dispersed (Fano 1.46, CV 1.40
         across the committed ECGDex nights), and a Poisson lambda assumes they are not — the
         assumption this block used to make;
       · it is DETERMINISTIC. Shifts are EventCoupling's fixed prime-second set, so there is no RNG
         and no seed: identical inputs reproduce identical fixture bytes.
     Prime shifts are load-bearing, not decoration: whole-minute shifts re-phase any round-periodic
     stream onto itself (event-coupling.js:120 — a 60s-periodic stream scored a PLANTED PERFECT
     coupling at lift 1.006 under them).
     ⚠️ TWO LIMITATIONS, both measured, neither fixed here.
     (1) Under real clustering the test is mildly CONSERVATIVE — 3.00% published against a 4.94%
         attainable size. That is the safe direction and a large improvement on the 0.00% the
         closed form gave under the same clustering, but it is not exact.
     (2) A circular shift preserves the surge train's own structure and DESTROYS structure SHARED
         with the desat train. Under a shared slow modulation — a REM-dense hour dense in both
         streams — the surrogates are less coupled than reality and the test is ANTI-conservative.
         The old homogeneous lambda had the same blind spot, so this is not a regression; it is
         written here because it is the assumption the next auditor should attack first.
     `belowChance`'s 0.05 threshold is unchanged. The analytic lambda rides along as a DIAGNOSTIC
     (nullModel.expectedConfirmedAnalytic) so a reader can see how far the closed form was off. */
  var _shifts = _EC_SHIFTS();
  var _surrN = [],
    _ge = 0;
  for (var _si2 = 0; _si2 < _shifts.length; _si2++) {
    var _sur = _coveredShift(surges, merged, _shifts[_si2]);
    var _n = _matchDesatsToSurges(desats, _sur, leadMaxSec, trailMaxSec).length;
    _surrN.push(_n);
    if (_n >= nConf) _ge++;
  }
  /* +1 in BOTH terms: a p of exactly 0 is not something a finite surrogate set can license, and
     the floor 1/(B+1) is the smallest claim these shifts can support (event-coupling.js:304). */
  var pAtLeast = _shifts.length ? (1 + _ge) / (1 + _shifts.length) : _poissonSf(nConf, lambda);
  var belowChance = nConf === 0 || pAtLeast >= 0.05;
  findings.forEach(function (f) {
    f.belowChance = belowChance;
    f.pSpurious = +pAtLeast.toFixed(3);
  });

  // ── EVENT-COUPLING (P7 — CPAP-REAL-CORPUS-FOLLOWUPS-II §P7) ───────────────────
  // The Poisson `nullModel` above answers "is desat⟷surge above chance?" with a memoryless
  // λ that ignores the surges' internal structure and has no explicit power/saturation guard.
  // EventCoupling.coupling() answers the same question with circular time-shift surrogates and
  // the four hard-won guards (wrapping · coverage · power floor · resonance — see
  // EVENT-COUPLING-2026-07-13-BRIEF.md). **Coverage is the recording OVERLAP (`merged`)**, so a
  // desat that fell outside the cardiac window is EXCLUDED, never counted as a miss (the ×0.72
  // anti-coupling artifact). Additive + guarded: the headline (findings/AHI/belowChance above) is
  // UNCHANGED; `coupling.real`/`.lift` are the rigorous verdict, and MUST be read only where
  // `usable` (not underpowered, not saturated, and no short pieces that can hide a link). On a single night few desats ⇒ usually
  // underpowered, and the block honestly says so instead of over-claiming. */
  var _EC = (typeof EventCoupling !== 'undefined' && EventCoupling) || (typeof window !== 'undefined' && window.EventCoupling) || null;
  var coupling = null;
  /* EVX-1 (Shrike 341 A2) · ONE NIGHT, ONE SEAM RULE. The event-pair estimator refuses a rec with a
     recorded seam (`_recHasRecordedSeam`, D17), and this block measured a lift over the same span. The
     node publishes a seam COUNT and no instant (`seamsPlaced` is not consulted), so no span can be cut
     at the seam here. The block refuses by name; `EventCoupling` takes `opts.seams` for a caller that
     holds the instants. */
  var _ecSeamRecs = oxy.concat(cardiac).filter(_recHasRecordedSeam);
  if (_ecSeamRecs.length) {
    coupling = {
      lift: null,
      usable: false,
      real: false,
      refused: 'clock-seam',
      seamNodes: _ecSeamRecs.map(function (r) {
        return r.node;
      })
    };
  } else if (_EC && typeof _EC.coupling === 'function' && desats.length && surges.length && merged.length) {
    // §3.2: buy enough surrogates that a p < ALPHA verdict is REACHABLE. The primitive's default
    // 10 shifts floor p at 1/11 = 0.091, so "significant at 0.05" would be arithmetically
    // impossible off them — the power has to be bought before the claim can be made.
    var _ecShifts = typeof _EC.shiftsForAlpha === 'function' ? _EC.shiftsForAlpha(COUPLING_ALPHA) : null;
    var _opts = { window: [-leadMaxSec * 1000, trailMaxSec * 1000], coverage: merged };
    if (_ecShifts) _opts.nullShifts = _ecShifts;
    var ec = _EC.coupling(desats, surges, _opts);
    /* In short pieces of coverage many shifts wrap back to near the real order, so a true link can get a
       high p (event-coupling.js, SHORT-PIECE CAVEAT). `nullHidesLink` is TRUE when these shifts alone can
       keep p at or above alpha. A p below alpha stays good there, because they can only make p larger. */
    var _ecSig = isFinite(ec.pPerm) && ec.pPerm < COUPLING_ALPHA;
    var nullHidesLink = !_ecSig && ec.nullPcts.length > 0 && (1 + ec.nullRealigned) / (1 + ec.nullPcts.length) >= COUPLING_ALPHA && ec.nullRealigned > 0;
    var usable = !ec.underpowered && !ec.saturated && !nullHidesLink;
    coupling = {
      lift: ec.lift,
      observedPct: ec.observedPct,
      chancePct: ec.chancePct,
      expectedHits: ec.expectedHits,
      underpowered: ec.underpowered,
      saturated: ec.saturated,
      maxLift: ec.maxLift,
      nullRealigned: ec.nullRealigned,
      nullHidesLink: nullHidesLink,
      n: ec.n,
      hits: ec.hits,
      excluded: ec.excluded,
      coverageAssumed: ec.coverageAssumed,
      window: ec.window,
      usable: usable,
      pPerm: ec.pPerm,
      pFloor: ec.pFloor,
      alpha: COUPLING_ALPHA,
      /* THE VERDICT (DEEP-AUDIT-III §3.2). This was `lift > 1 && observedPct > chancePct`, which is
         not a test: chancePct IS the surrogate distribution's mean, so under the null "observed >
         chance" is a fair coin — measured at a 54% false-positive rate over 300 independent-stream
         trials (162 fired, every one of them `usable`). It is now the exact one-sided permutation
         p-value against this window's own surrogates. `usable` still gates it, because a p-value on
         an underpowered or saturated window answers a question nobody should be asking. */
      real: usable && _ecSig
    };
  }

  // AHI over the *union* hours; keep 2 decimals so a real but low index isn't rounded to 0.
  /* ∅ A1 — a 0 over an EMPTY SURGE POOL is not a measured index. With no surge in the union nothing
     could confirm a desat, so the matcher examined no candidate pair at all, and the honest answer is
     `null` with the reason. A 0 over a REAL pool stays a measured zero: the pairs existed and none
     held. The desat side is deliberately NOT a refusal reason here, because a night with surges and
     no desat measured an index of 0 against a real population. */
  var _ahiReason = !(totHrs > 0) ? 'no-overlap' : nSurges === 0 ? 'no-surge-population' : null;
  var ahi = _ahiReason == null ? +(nConf / totHrs).toFixed(2) : null;
  /* ∅ A1 — one reportability answer, read by the return field below AND by the device
     reconciliation. An index that does not clear the chance null is not a figure to reconcile
     against a device, so the reconciliation takes `null` and its gap and verdict go with it. */
  var _ahiReportable = !belowChance && nConf > 0;
  /* VERDICT-CONTRIBUTIONS §1 — attribution rides WITH the figure rather than at one call site, so
     the golden builder, the suite and `runFusion` cannot drift on whether it was attached.
     `_noAttribution` is set only by the reduced runs below; it suppresses the recursion and nothing
     the figure is computed from. */
  var contributions = gate._noAttribution ? null : apneaIndexContributions(recs, dtMs, gate, ahi);
  var leftOut = oxy.reduce(function (s, o) {
    var meets = cardiac.some(function (c) {
      var w = recWindow(o),
        x = recWindow(c);
      return !!w && !!x && x.startMs < w.endMs && w.startMs < x.endMs;
    });
    return meets && o.summary && o.summary.desatsLeftOut ? s + o.summary.desatsLeftOut : s;
  }, 0);
  return {
    ...(leftOut > 0 ? { desatsLeftOut: leftOut } : {}),
    findings: findings,
    confirmedAHI: ahi,
    confirmedAHIReason: _ahiReason,
    confirmedAHIReportable: _ahiReportable,
    contributions: contributions,
    overlapHours: +totHrs.toFixed(2),
    /* WHAT THAT DENOMINATOR IS (INTEGRATOR-GAP-AWARE-OVERLAP §6 — "the fusion export publishes the
       coverage it used"). `overlapHours` alone cannot be audited: 2.1 and 6.86 look equally
       reasonable, and on 2026-07-23 the difference between them decided a reportability verdict.
       So publish the envelope figure beside the recorded one, name the nodes whose declared coverage
       moved it, and count the segments. `basis:'envelope'` means no node declared coverage — the two
       hours figures are then equal by construction, which is itself the honest statement. */
    overlapCoverage: _overlapCoverage(oxy, cardiac, _u, totHrs),
    apneaAuthority: _deviceScoredAuthority(recs, _ahiReportable ? ahi : null, oxy),
    desatObserver: desatObserver,
    matched: { desat: nConf, surge: nConf },
    total: { desat: desats.length, surge: nSurges },
    unmatched: { desat: unmatchedDesat, surge: unmatchedSurge },
    consequence: consequence,
    nullModel: {
      /* §4.2 — `expectedConfirmed` is the SURROGATE mean (the null the verdict actually uses).
         `expectedConfirmedAnalytic` is the closed form kept as a DIAGNOSTIC, now with the exact
         per-desat term 1-e^(-rate*win) instead of the linear min(1, rate*win) that overstated it
         by a further 6.6%. A reader comparing the two sees how far the closed form was off; nothing
         reads the analytic value for a verdict. */
      expectedConfirmed: _surrN.length
        ? +(
            _surrN.reduce(function (a, b) {
              return a + b;
            }, 0) / _surrN.length
          ).toFixed(2)
        : +lambda.toFixed(2),
      expectedConfirmedAnalytic: +lambda.toFixed(2),
      nullMethod: _surrN.length ? 'circular-shift surrogates, covered-time, scored by the published matching' : 'analytic Poisson (surrogate primitive unavailable in this lane)',
      nullDraws: _surrN.length,
      pFloor: _surrN.length ? +(1 / (1 + _surrN.length)).toFixed(4) : null,
      /* 4 dp, not 3: a surrogate p arrives in 1/(B+1) steps and the floor is 1/81 = 0.0123, which
         rounds to 0.012 at 3 dp — i.e. the exported p would sit BELOW the exported pFloor, which is
         incoherent on its face and exactly what the floor exists to rule out. Caught by this
         change's own test group, not by review. */
      /* ∅ AR-1 — a refused index (`no-overlap`, `no-surge-population`) tested nothing: its p is null.
         A night with surges and no confirmed event keeps its p. */
      pAtLeastObserved: _ahiReason == null ? +pAtLeast.toFixed(4) : null,
      belowChance: belowChance,
      surgeRatePerHr: +(surgeRate * 3600).toFixed(1),
      // which observer the rate came from, and who else saw surges — so a reader can tell a
      // one-device night from a corroborated one without the count silently changing the null.
      surgeRateObserver: _rateNode,
      surgeAlsoObservedBy: _surgeNodes.slice(1),
      directionalWindowSec: winSec
    },
    coupling: coupling
  };
}

/* ── ATTRIBUTION — WHICH NODE MOVED THE CONFIRMED INDEX ───────────────────────────────────────
   VERDICT-CONTRIBUTIONS-2026-10-04-BRIEF §2's Integrator row: `integrator-dsp.js`,
   `leave-one-out over nodes`. `confirmedAHI` is fused by construction — it needs a desaturation
   observer AND a cardiac node — so when it surprises a reader the question is always "which
   node's events made it that number", and until now the answer took a bird reading this file.

   WHAT COUNTS AS AN INPUT: the nodes the figure READS. That is every node carrying a
   desaturation impulse (pooled by EVENT, not by node — the §15 note above) plus every cardiac
   node. A node on the bus carrying neither is not an input: removing it returns the identical
   figure, and listing it at a delta of 0 would dilute every other share.

   ∅ (CLAUDE.md §∅, brief §1's "unknown" rule): on a TWO-node bus — all four committed apnea
   twins, and nearly every night in the corpus — removing either input leaves a population that
   CANNOT produce the figure at all. That is not a delta of 0 and not a delta with a sign: it is
   `null` with a named reason, and one null delta nulls every `share` and `dominant`. So the block
   is informative only from three contributing nodes up. It also costs nothing below three,
   because a reduced bus refuses on `fuseApneaEvents`'s first guard, before any surrogate draw.

   THE DELTAS DO NOT SUM TO THE FIGURE and are not meant to. Two nodes can both be necessary, so
   each one's removal can move the index by more than its own share of the events; `share` is the
   normalised |delta| over the inputs listed, nothing more. */
function _attributionGate(gate) {
  var g = {},
    k;
  for (k in gate) if (Object.prototype.hasOwnProperty.call(gate, k)) g[k] = gate[k];
  g._noAttribution = true; // a reduced run computes the figure, never its attribution
  return g;
}

function apneaIndexContributions(recs, dtMs, gate, confirmedIndex) {
  // No figure, nothing to attribute. The block belongs to a published number.
  if (confirmedIndex == null || !isFinite(confirmedIndex)) return null;
  var live = (recs || []).filter(function (r) {
    return r && !r.dateUnknown;
  });
  var keys = [],
    seen = {};
  live.forEach(function (r) {
    var n = r.node || 'unknown';
    if (seen[n]) return;
    if (!_eventsOfType(r, APNEA_DESAT_TYPES).length && n !== 'ECGDex' && n !== 'PpgDex') return;
    seen[n] = 1;
    keys.push(n);
  });
  keys.sort();
  if (keys.length < 2) return null; // brief §1: a figure with ONE input has no block
  var inputs = keys.map(function (n) {
    var without = live.filter(function (r) {
      return (r.node || 'unknown') !== n;
    });
    /* The same function, called with no flags: a leave-one-out delta is a delta of the PUBLISHED
       figure only while the reduced run takes the identical path. */
    var red = fuseApneaEvents(without, dtMs, _attributionGate(gate));
    var val = red ? red.confirmedAHI : null;
    if (val == null)
      return {
        key: 'node.' + n,
        share: null,
        delta: null,
        /* ∅ (IR-1) — THE REDUCED RUN SAYS WHY IT REFUSED, and this block may not borrow a reason
           it never measured. Until A1 the only null here came from a bus with no overlap, so the
           flat label read true by accident. A bus that still overlaps and holds no surge refuses
           too, and `reduced-bus-no-overlap` would have named the wrong cause for it. */
        reason: red ? 'reduced-bus-' + (red.confirmedAHIReason || 'refused') : 'reduced-bus-unfusable'
      };
    // Both operands carry 2 decimals, so this is the exact difference, not a display rounding.
    return { key: 'node.' + n, share: null, delta: +(confirmedIndex - val).toFixed(2) };
  });
  var sumAbs = 0,
    anyNull = false;
  inputs.forEach(function (i) {
    if (i.delta == null) anyNull = true;
    else sumAbs += Math.abs(i.delta);
  });
  var dominant = null;
  if (!anyNull && sumAbs > 0) {
    var best = inputs[0]; // keys are sorted, so a tie resolves deterministically on the node name
    inputs.forEach(function (i) {
      i.share = Math.abs(i.delta) / sumAbs; // the computed ratio, never a display rounding
      if (Math.abs(i.delta) > Math.abs(best.delta)) best = i;
    });
    dominant = best.key;
  }
  return { of: 'confirmedApneaIndex', unit: 'events/h', method: 'leave-one-out', inputs: inputs, dominant: dominant };
}

/* DEVICE-SCORED AHI (CPAPDex) — the strongest apnea truth on the bus. The
   confirmed index is OxyDex-desat ⟷ ECGDex-surge (obstructive-type, desaturating).
   A PAP device's firmware-scored AHI counts ALL scored events — including CENTRAL
   apneas, which produce no desat→surge signature — so the confirmed index is ≤
   device AHI by construction; the gap ≈ central / non-desaturating events. A
   confirmed index ABOVE device AHI flags a scoring conflict. */
/* THE TIME SELECTS THE CPAP NIGHT (Tern #29186). The card took the first CPAP file and tested no time, so
   a CPAP night one week later gave its AHI to the ring night, with the word "consistent". Only a CPAP night
   with recorded time in common with the ring night counts now. When none has, `ahi` is null and `reason`
   says why. When more than one has, `nights` names each, `ahi` is the one with the most common time, and no
   gap is given: the confirmed index then covers more than that one night. */
function _deviceScoredAuthority(recs, confirmedIndex, ringRecs) {
  var cpap = _byNode(recs, 'CPAPDex').filter(function (r) {
    return r.summary && r.summary.residualAHI != null;
  });
  if (!cpap.length) return null;
  var unknown = 0;
  var nights = cpap
    .map(function (r) {
      var ms = 0;
      (ringRecs || []).forEach(function (o) {
        overlapIntervals(o, r).forEach(function (iv) {
          ms += iv[1] - iv[0];
        });
      });
      if (!ms && !recWindow(r)) unknown++;
      return { rec: r, startMs: r.t0Ms, ahi: r.summary.residualAHI, overlapMin: +(ms / 60000).toFixed(1), ms: ms };
    })
    .filter(function (n) {
      return n.ms > 0;
    })
    .sort(function (a, b) {
      return b.ms - a.ms || a.startMs - b.startMs || a.ahi - b.ahi;
    });
  var cs = nights.length ? nights[0].rec.summary : {};
  var dev = nights.length ? nights[0].ahi : null;
  var ci = nights.length === 1 && confirmedIndex != null ? confirmedIndex : null;
  return {
    source: 'device-scored',
    node: 'CPAPDex',
    ahi: dev,
    reason: nights.length ? null : unknown ? 'cpap-window-unknown' : 'no-cpap-night-overlap',
    nights: nights.map(function (n) {
      var stop = n.rec.ending && n.rec.ending.state === 'interrupted' ? n.rec.ending : null;
      return { startMs: n.startMs, ahi: n.ahi, overlapMin: n.overlapMin, ...(stop ? { ending: stop } : {}) };
    }),
    components: {
      central: cs.centralIndex != null ? cs.centralIndex : null,
      obstructive: cs.obstructiveIndex != null ? cs.obstructiveIndex : null,
      hypopnea: cs.hypopneaIndex != null ? cs.hypopneaIndex : null
    },
    therapyHours: cs.therapyHours != null ? cs.therapyHours : null,
    confirmedIndex: ci,
    residualGap: ci != null ? +(dev - ci).toFixed(2) : null,
    agreement: ci != null ? (ci <= dev * 1.2 ? 'consistent' : 'confirmed-exceeds-device') : null
  };
}

/* Poisson survival P(X ≥ k) for mean `lam` — small λ, small k; pure + stable. */
function _poissonSf(k, lam) {
  if (lam <= 0) return k <= 0 ? 1 : 0;
  var cum = 0,
    term = Math.exp(-lam);
  for (var i = 0; i < k; i++) {
    cum += term;
    term *= lam / (i + 1);
  }
  return Math.max(0, Math.min(1, 1 - cum));
}

/* §∅ — AN UNMEASURED POSTURE IS NOT A NON-SUPINE POSTURE ────────────────────────
   A posture part carries the node's own posture LABEL, and that vocabulary carries `unknown` for an
   epoch the node LOOKED AT and would not name: MotionDex writes it when gravity magnitude falls
   outside 0.4–2.0 g (moving or off-body), ECGDex when the ACC window is blanked or too thin. The
   old test `/supine|back/.test(p)` sent every one of those to `nonsupine`, so nine refused epochs
   read as nine MEASURED non-supine postures: `supineRate` 0 over an empty population, with the note
   "No strong supine clustering of confirmed events" — a measured negative about a night where body
   position was never measured. It also inverted a real finding: six supine events beside three
   refused epochs scored 0.67 and missed the 0.70 cut, where the six measured events alone read 1.00
   and declare positional apnea. The Integrator already holds this rule one layer up —
   `_ecgPostureSeries` skips an `unknown` epoch so it never outvotes a real posture — and this
   consumer never got it. A label this layer cannot place is unmeasured for the same reason: nothing
   here read it as a posture. The three absences are counted apart, because "no sample within the
   window", "the node refused the epoch" and "a label we do not know" are different facts. */
var _POS_SUPINE_RE = /supine|back/; // the substring form this function has always used — narrowed by nothing
var _POS_NONSUPINE_RE = /prone|lateral|left|right|upright|sitting|standing|side|front/;
function _postureClass(pos) {
  if (typeof pos !== 'string') return 'no-sample';
  var s = pos.trim().toLowerCase();
  if (!s) return 'no-sample';
  if (s === 'unknown') return 'refused';
  if (s === _POS_NOT_NAMED) return 'nonsupine';
  if (_POS_SUPINE_RE.test(s)) return 'supine';
  if (_POS_NONSUPINE_RE.test(s)) return 'nonsupine';
  return 'unrecognised';
}

/* ── THE RATE IN EACH POSITION (#29778, limits #29804 and #29805) ───────────────────────────────────
   The share of the events that are supine cannot show a position effect: a person who lies on the back all
   night has a share of 1. So the finding compares events PER HOUR on the back with events per hour in the
   other lying positions, inside the hours that both sources of the events cover.
   Sources: 15 minutes in each group, PMC9435326 · 10 % of the time and the ratio of 2 (Cartwright),
   PMC4850175. The spread from 30-minute blocks and the 95 % range are choices of this suite. */
var POSRATE_MIN_GROUP_MS = 15 * 60000;
var POSRATE_MIN_SHARE = 0.1;
var POSRATE_RATIO = 2;
var POSRATE_BLOCK_MS = 30 * 60000;
var POSRATE_MIN_DF = 3;
var POSRATE_AXIS_RULE = 2;
var POSRATE_MOUNT = 'h10-strap';

function _lnGamma(x) {
  var c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.001208650973866179, -0.000005395239384953];
  var t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5),
    sum = 1.000000000190015;
  for (var i = 0; i < 6; i++) sum += c[i] / (x + 1 + i);
  return -t + Math.log((2.5066282746310005 * sum) / x);
}
/* The regularized incomplete beta function (Lentz continued fraction). */
function _betaCdf(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - _betaCdf(1 - x, b, a);
  var tiny = 1e-300,
    c = 1,
    d = 1 - ((a + b) * x) / (a + 1);
  d = 1 / (Math.abs(d) < tiny ? tiny : d);
  var h = d;
  for (var m = 1; m <= 500; m++) {
    var up = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m)),
      dn = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1)),
      step = 1;
    [up, dn].forEach(function (k) {
      d = 1 + k * d;
      d = 1 / (Math.abs(d) < tiny ? tiny : d);
      c = 1 + k / c;
      if (Math.abs(c) < tiny) c = tiny;
      step = d * c;
      h *= step;
    });
    if (Math.abs(step - 1) < 1e-13) break;
  }
  return (Math.exp(_lnGamma(a + b) - _lnGamma(a) - _lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) * h) / a;
}
function _betaQuantile(p, a, b) {
  var lo = 0,
    hi = 1;
  for (var i = 0; i < 100; i++) {
    var mid = (lo + hi) / 2;
    if (_betaCdf(mid, a, b) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
/* The exact 95 % range of rate 1 over rate 2, from the split of the events by time (Clopper-Pearson in the
   beta form, because a count divided by the spread is not a whole number). `hi` is Infinity with no event
   in group 2. */
function _rateRatioRange(x1, h1, x2, h2) {
  var pLo = x1 > 0 ? _betaQuantile(0.025, x1, x2 + 1) : 0,
    pHi = x2 > 0 ? _betaQuantile(0.975, x1 + 1, x2) : 1;
  return { lo: (pLo / (1 - pLo)) * (h2 / h1), hi: pHi < 1 ? (pHi / (1 - pHi)) * (h2 / h1) : Infinity };
}
/* `supine` · `other` (the lying positions that are not the back) · `upright` · `notNamed` (measured, and the
   node cannot say which direction) · null (no position). The first axis rule had upright and side the other
   way round, so its two labels name nothing here. */
function _posRateGroup(pos, oldAxis) {
  var cls = _postureClass(pos);
  if (cls === 'supine') return 'supine';
  if (cls !== 'nonsupine') return null;
  var s = String(pos).trim().toLowerCase();
  if (s === _POS_NOT_NAMED) return 'notNamed';
  if (/prone|front/.test(s)) return 'other';
  if (oldAxis) return 'notNamed';
  return /upright|sitting|standing/.test(s) ? 'upright' : 'other';
}
/* The measured parts of the night, cut to the intervals of `covered`. `spans` have a position and do not
   overlap: each measured minute counts one time, also when two records of one source hold it. */
function _positionSpans(grids, covered) {
  var cut = [];
  (grids || []).forEach(function (g) {
    if (!g) return;
    g.spans.forEach(function (sp) {
      covered.forEach(function (iv) {
        var a = Math.max(sp.startMs, iv[0]),
          b = Math.min(sp.endMs, iv[1]);
        if (b > a) cut.push({ a: a, b: b, grp: _posRateGroup(sp.pos, g.oldAxis), pos: sp.pos, grid: g });
      });
    });
  });
  var spans = [],
    end = -Infinity;
  cut
    .filter(function (c) {
      return c.grp != null;
    })
    .sort(function (x, y) {
      return x.a - y.a || x.b - y.b;
    })
    .forEach(function (c) {
      var a = Math.max(c.a, end);
      if (c.b > a) spans.push({ a: a, b: c.b, grp: c.grp, pos: c.pos, grid: c.grid });
      end = Math.max(end, c.b);
    });
  return { cut: cut, spans: spans };
}
function _spanAt(spans, tMs) {
  return (
    spans.filter(function (s) {
      return tMs >= s.a && tMs < s.b;
    })[0] || null
  );
}
/* `events` = confirmed events (tMs) · `grids` = the `postureGrid` of each record of ONE source ·
   `covered` = the merged intervals that the events come from. */
function positionalRates(events, grids, covered) {
  var KEYS = ['supine', 'other', 'upright', 'notNamed'];
  var out = {
    positional: /** @type {boolean|null} */ (null),
    reasonCode: /** @type {string|null} */ (null),
    reason: /** @type {string|null} */ (null),
    mount: /** @type {string|null} */ (null),
    groups: /** @type {any} */ (null),
    eventsNoPosition: /** @type {number|null} */ (null),
    hoursNoPosition: /** @type {number|null} */ (null),
    ratio: /** @type {number|null} */ (null),
    ratioLo: /** @type {number|null} */ (null),
    ratioHi: /** @type {number|null} */ (null),
    spread: /** @type {number|null} */ (null)
  };
  function refuse(code, text) {
    out.reasonCode = code;
    out.reason = text;
    return out;
  }
  if (!covered || !covered.length) return refuse('no-shared-hours', 'the oxygen record and the heart record share no time');
  var parts = _positionSpans(grids, covered),
    cut = parts.cut,
    spans = parts.spans;
  if (!cut.length) return refuse('no-position-hours', 'the file holds no list of the time in each position');
  var ms = { supine: 0, other: 0, upright: 0, notNamed: 0 },
    n = { supine: 0, other: 0, upright: 0, notNamed: 0 },
    nNone = 0,
    cells = {};
  function cell(grp, t) {
    var k = grp + '@' + Math.floor(t / POSRATE_BLOCK_MS);
    return (cells[k] = cells[k] || { grp: grp, ms: 0, n: 0 });
  }
  spans.forEach(function (s) {
    ms[s.grp] += s.b - s.a;
    for (var t = s.a; t < s.b; ) {
      var next = Math.min(s.b, (Math.floor(t / POSRATE_BLOCK_MS) + 1) * POSRATE_BLOCK_MS);
      cell(s.grp, t).ms += next - t;
      t = next;
    }
  });
  events.forEach(function (e) {
    var hit = _spanAt(spans, e.tMs);
    if (!hit) {
      nNone++;
      return;
    }
    n[hit.grp]++;
    cell(hit.grp, e.tMs).n++;
  });
  var coveredMs = covered.reduce(function (t, iv) {
    return t + (iv[1] - iv[0]);
  }, 0);
  var sumMs = ms.supine + ms.other + ms.upright + ms.notNamed;
  out.groups = {};
  KEYS.forEach(function (k) {
    var h = ms[k] / 3600000;
    out.groups[k] = { events: n[k], hours: +h.toFixed(2), perHour: ms[k] > 0 ? +(n[k] / h).toFixed(1) : null };
  });
  out.eventsNoPosition = nNone;
  out.hoursNoPosition = +((coveredMs - sumMs) / 3600000).toFixed(2);
  var used = cut
    .map(function (c) {
      return c.grid;
    })
    .filter(function (g, i, all) {
      return all.indexOf(g) === i;
    });
  /* ∅ The old axis rule exchanged the X and the Y axis, so it can exchange upright and side. Back and front read
     the Z axis alone, and the old files have them right. With only old files the back keeps its numbers.
     `upright` is null, and `other` is null because its side part is not known. The front, the one part of `other`
     that is known, goes to `notNamed`, so the groups still add up to the shared hours. */
  if (
    used.every(function (g) {
      return g.oldAxis;
    })
  ) {
    var openMs = ms.notNamed + ms.other,
      openN = n.notNamed + n.other;
    out.groups.notNamed = { events: openN, hours: +(openMs / 3600000).toFixed(2), perHour: openMs > 0 ? +(openN / (openMs / 3600000)).toFixed(1) : null };
    ['other', 'upright'].forEach(function (k) {
      out.groups[k] = { events: null, hours: null, perHour: null };
    });
  }
  var strap = used.every(function (g) {
    return g.mount === POSRATE_MOUNT;
  });
  out.mount = strap ? POSRATE_MOUNT : null;
  if (
    used.some(function (g) {
      return g.oldAxis;
    })
  )
    return refuse('old-axis-rule', 'the file has the old axis rule, which can exchange upright and side. Export the night again');
  if (!strap) return refuse('mount-not-chest-strap', 'the file does not say that the sensor was on an H10 chest strap, so its position is not the position of the body');
  var knownMs = ms.supine + ms.other + ms.upright,
    short = ['supine', 'other'].filter(function (k) {
      return ms[k] < POSRATE_MIN_GROUP_MS || ms[k] < POSRATE_MIN_SHARE * knownMs;
    });
  if (short.length)
    return refuse(
      'one-position-only',
      'too little time to compare: ' +
        short
          .map(function (k) {
            return Math.round(ms[k] / 60000) + ' min ' + (k === 'supine' ? 'on the back' : 'on the side or the front');
          })
          .join(' and ') +
        '. The limit is 15 min and 10 % of the time with a known position'
    );
  if (n.supine + n.other === 0) return refuse('no-events', 'no confirmed event has a lying position');
  var h1 = ms.supine / 3600000,
    h2 = ms.other / 3600000;
  if (n.other > 0) out.ratio = +(n.supine / h1 / (n.other / h2)).toFixed(2);
  // Events come in groups. The spread of the counts over the blocks makes the range wider, never narrower.
  var chi = 0,
    nCells = 0,
    nGroups = 0;
  ['supine', 'other'].forEach(function (k) {
    if (n[k] > 0) nGroups++;
  });
  Object.keys(cells).forEach(function (key) {
    var c = cells[key];
    if ((c.grp !== 'supine' && c.grp !== 'other') || n[c.grp] === 0) return;
    var expected = (n[c.grp] * c.ms) / ms[c.grp];
    nCells++;
    chi += ((c.n - expected) * (c.n - expected)) / expected;
  });
  var df = nCells - nGroups;
  if (df < POSRATE_MIN_DF) return refuse('too-few-blocks', 'too few 30-minute blocks to measure how the events come in groups');
  var spread = Math.max(1, chi / df),
    range = _rateRatioRange(n.supine / spread, h1, n.other / spread, h2);
  out.spread = +spread.toFixed(2);
  out.ratioLo = +range.lo.toFixed(2);
  out.ratioHi = isFinite(range.hi) ? +range.hi.toFixed(2) : null;
  // With no event in the other positions the ratio has no value, and the low end alone decides.
  var big = n.other === 0 || n.supine / h1 / (n.other / h2) >= POSRATE_RATIO;
  if (big && range.lo > 1) out.positional = true;
  else if (range.hi < POSRATE_RATIO) out.positional = false;
  else return refuse('not-decided', 'the events do not decide it (' + n.supine + ' on the back and ' + n.other + ' on the side or the front)');
  return out;
}

/* The events carry the clock of the oxygen record. Two records with two declared zones meet on real time. */
function _gridInFrameOf(r, ref) {
  var g = r.summary && r.summary.postureGrid;
  if (!g || !ref || r.offsetMin == null || ref.offsetMin == null || r.offsetMin === ref.offsetMin) return g || null;
  var shift = (ref.offsetMin - r.offsetMin) * 60000;
  return {
    oldAxis: g.oldAxis,
    mount: g.mount,
    spans: g.spans.map(function (s) {
      return { startMs: s.startMs + shift, endMs: s.endMs + shift, pos: s.pos };
    })
  };
}

/* 2 — positional apnea via ECGDex ACC body-position lookup at each confirmed event. */
function labelPositionalApnea(recs, apneaResult) {
  if (!apneaResult || !apneaResult.findings.length) return null;
  var ecg = _byNode(recs, 'ECGDex');
  var has = function (node) {
    return _byNode(recs, node).some(function (g) {
      return g.summary && g.summary.posture && g.summary.posture.length;
    });
  };
  // Posture-source precedence (§1.2): ECGDex chest strap → MotionDex IMU → PpgDex limb ACC.
  // MotionDex is a purpose-built IMU node and outranks a limb-worn optical device, but sits BELOW the
  // chest strap because its body frame is UNCALIBRATED (the posture label is experimental-tier in
  // motiondex-registry.js — Rocha'26 reaches its F1 only after a calibration step MotionDex doesn't do).
  var src = has('ECGDex') ? 'chest-acc' : has('MotionDex') ? 'motion-acc' : has('PpgDex') ? 'limb-acc' : null;
  if (!src) return { available: false, note: 'No ACC / body-position series in any node export — positional analysis unavailable.' };
  var supine = 0,
    nonsupine = 0,
    unknownNoSample = 0,
    unknownRefused = 0,
    unknownUnrecognised = 0;
  /* THE FINDING IS A COMPARISON OF RATES (`positionalRates`). The share below stays in the export under its
     old name, and it decides nothing. The grids come from the ONE source that has the positions. */
  var srcNode = src === 'chest-acc' ? 'ECGDex' : src === 'motion-acc' ? 'MotionDex' : 'PpgDex';
  var desatRecs = recs.filter(function (r) {
    return r && !r.dateUnknown && Array.isArray(r.events) && _eventsOfType(r, APNEA_DESAT_TYPES).length;
  });
  var cardiac = ecg.concat(_byNode(recs, 'PpgDex')),
    observer = desatRecs.length && cardiac.length ? pickDesatObserver(desatRecs, cardiac) : null,
    observerRecs = observer ? observer.recs : desatRecs;
  var grids = _byNode(recs, srcNode).map(function (r) {
      return _gridInFrameOf(r, observerRecs[0]);
    }),
    covered = _desatUnion(observerRecs, cardiac).merged,
    rates = positionalRates(apneaResult.findings, grids, covered);
  /* THE POSITION OF ONE EVENT (Tern #31863, point 4) comes from the measured part that holds it, and from the
     same parts as the rates, so the two counts agree. The nearest START of a 5-minute part gave an event in the
     second half of a part the position of the next part. No part there means null and a reason. A label that the
     rates cannot trust (`notNamed`: no known mount, or the old axis rule) says "not on the back" and no more, with the reason beside it. */
  var parts = _positionSpans(grids, covered && covered.length ? covered : [[-Infinity, Infinity]]);
  apneaResult.findings.forEach(function (f) {
    var hit = _spanAt(parts.spans, f.tMs) || _spanAt(parts.cut, f.tMs),
      cls = _postureClass(hit && hit.pos),
      known = cls === 'supine' || cls === 'nonsupine',
      wide = known && hit.grp === 'notNamed';
    f.meta = f.meta || {};
    f.meta.position = !known ? null : wide ? _POS_NOT_NAMED : hit.pos;
    f.meta.positionReason = wide
      ? hit.pos === _POS_NOT_NAMED
        ? 'mount-unknown'
        : 'old-axis-rule'
      : known
        ? null
        : cls === 'refused'
          ? 'position-refused'
          : cls === 'unrecognised'
            ? 'position-unrecognised'
            : 'no-position-sample';
    if (cls === 'supine') supine++;
    else if (cls === 'nonsupine') nonsupine++;
    else if (cls === 'refused') unknownRefused++;
    else if (cls === 'unrecognised') unknownUnrecognised++;
    else unknownNoSample++;
  });
  var unknown = unknownNoSample + unknownRefused + unknownUnrecognised;
  var measured = supine + nonsupine;
  var rate = measured > 0 ? supine / measured : null;
  var onBody = rates.mount === POSRATE_MOUNT;
  var positional = rates.positional,
    positionalReason = rates.reason;
  return {
    available: true,
    supine: supine,
    nonsupine: nonsupine,
    unknown: unknown,
    // the three absences apart — a reader cannot act on one total
    unknownRefused: unknownRefused,
    unknownNoSample: unknownNoSample,
    unknownUnrecognised: unknownUnrecognised,
    supineRate: rate != null ? +rate.toFixed(2) : null,
    positional: positional,
    positionalReason: positionalReason,
    positionalReasonCode: rates.reasonCode,
    // Events, hours and rate for each position: of the BODY on a chest strap, of the SENSOR on any other mount.
    byBodyPosition: onBody ? rates.groups : null,
    bySensorDirection: onBody ? null : rates.groups,
    eventsNoPosition: rates.eventsNoPosition,
    hoursNoPosition: rates.hoursNoPosition,
    rateRatio: rates.ratio,
    rateRatioLo: rates.ratioLo,
    rateRatioHi: rates.ratioHi, // null beside a `rateRatioLo` = no upper limit: no event in the other positions
    eventSpread: rates.spread,
    postureSource: src,
    note:
      'Provisional — body position is ' +
      (src === 'limb-acc'
        ? 'LIMB-worn ACC (Polar Sense; lower reliability — wrist/ankle orientation, not trunk)'
        : src === 'motion-acc'
          ? 'MotionDex IMU gravity-vector position (uncalibrated device frame — the posture label is a convention, experimental tier)'
          : 'chest-ACC-derived') +
      ', not PSG. ' +
      (positional == null
        ? 'No answer on positional apnea: ' + positionalReason + '.'
        : positional
          ? 'The rate on the back is at least 2 times the rate in the other lying positions (provisional positional apnea).'
          : 'The rate on the back is less than 2 times the rate in the other lying positions.') +
      (rates.groups ? ' Hours are hours of the recording, not hours of sleep.' : '') +
      (rates.ratioLo != null ? ' Events come in groups. The range allows for that by an estimate, so the true range can be wider.' : '')
  };
}

/* ── §3.2 glucoseMetricsInWindow — slice the continuous CGM cells to an exact
   [startMs,endMs] overlap window and compute the per-window glycemic metrics the
   fusion rule needs. PURE. Floating tMs throughout; getUTC* only (viewer-tz
   independent). Math ported from GlucoDex coreMetrics/mage/dawn/hypo. Compression
   cells (f===3) are held OUT of value stats (positional artifacts), mirroring the
   emitter. Returns null when coverage < minCoverage (never fabricate a thin window). */
function _mageWin(v, sd) {
  var n = v.length;
  if (n < 4) return Math.round(sd);
  var tp = [0],
    dir = 0,
    i;
  for (i = 1; i < n; i++) {
    var d = v[i] - v[tp[tp.length - 1]];
    if (dir === 0) {
      if (Math.abs(d) > 0) dir = d > 0 ? 1 : -1;
    } else {
      var s = v[i] - v[i - 1];
      var sg = s > 0 ? 1 : s < 0 ? -1 : 0;
      if (sg !== 0 && sg !== dir) {
        tp.push(i - 1);
        dir = sg;
      }
    }
  }
  tp.push(n - 1);
  var exc = [];
  for (i = 1; i < tp.length; i++) {
    var amp = Math.abs(v[tp[i]] - v[tp[i - 1]]);
    if (amp > sd) exc.push(amp);
  }
  if (!exc.length) return Math.round(sd);
  var sum = 0;
  for (i = 0; i < exc.length; i++) sum += exc[i];
  return Math.round(sum / exc.length);
}
/* ∅ · A CGM THAT DECLARES NO CADENCE IS NOT A FIVE-MINUTE CGM ─────────────────────────────────────
   `cadenceMin` was defaulted to 5 beside a null, so a GlucoDex wear that never stated its sampling
   interval (legal — the adapter carries `seriesOut.cadenceMin = null`, and GlucoDex's own audit found
   the key honestly null on such a file) was measured as a five-minute CGM. Two published figures then
   rested on the invented number, pulling in opposite directions: `expected = nMin / cadMin + 1` is the
   coverage DENOMINATOR, so a 15-min wear reads coverage 0.34 and the minCoverage gate DROPS a
   perfectly covered night, while a 1-min wear reads 5.0; and `timeBelow70Min = below * cadMin` turns
   the per-cell count into minutes, five times the truth at a 1-min cadence.
   The cells carry their own floating `tMs`, so the cadence is RECOVERABLE from the data rather than
   assumed: the median of consecutive positive deltas. When the cells cannot yield one (fewer than two
   stamps, or every stamp identical) this returns null and each cadence-derived figure goes null with
   it — unknown, not five. */
function _cellsCadenceMin(cells) {
  var d = [];
  for (var i = 1; i < cells.length; i++) {
    var step = (cells[i].tMs - cells[i - 1].tMs) / 60000;
    if (isFinite(step) && step > 0) d.push(step);
  }
  return d.length ? +median(d).toFixed(3) : null;
}
function glucoseMetricsInWindow(cgmRec, startMs, endMs, opts) {
  opts = opts || {};
  var minCov = opts.minCoverage != null ? opts.minCoverage : 0.5;
  var minMin = opts.minWindowMin != null ? opts.minWindowMin : 60; // reject thin slivers (a ~20-min overlap is not an overnight)
  var cells = (cgmRec && cgmRec.series && cgmRec.series.cells) || [];
  if (!cells.length || startMs == null || endMs == null || endMs <= startMs) return null;
  var cadMin = cgmRec.series.cadenceMin != null && cgmRec.series.cadenceMin > 0 ? cgmRec.series.cadenceMin : _cellsCadenceMin(cells);
  var nMin = (endMs - startMs) / 60000;
  if (nMin < minMin) return null; // honest: overlap too short to characterize
  var i,
    win = [];
  for (i = 0; i < cells.length; i++) {
    if (cells[i].tMs >= startMs && cells[i].tMs <= endMs) win.push(cells[i]);
  }
  /* DEEP-AUDIT-II §8.3 — a LONG gap is not measured glucose, and must not be counted as coverage.
     GlucoDex settled this in its own node (DEEP-AUDIT-2026-07-11 §5) and its comment states the
     contract: "A LONG gap (a sensor change, a dropout) is hours of straight line the sensor never
     saw; it must NOT be counted as measured glucose." The Integrator never got the same treatment —
     it excluded COMPRESSION (3) and KEPT GAP_LONG (4), so a 14 h sensor-change gap was interpolated
     straight into the fused mean/SD/CV. The node reported TIR 0 % on such a night; the Integrator
     reported 11.6 % from the same data.
     The Integrator reads these flags as bare NUMERIC LITERALS and never imports the name, which is
     why GlucoDex's fix could not propagate and why grepping for GAP_LONG finds nothing here. Named
     locally with the owning definition cited, so the coupling is visible to the next reader. */
  var GFLAG = { OK: 0, WARMUP: 1, GAP: 2, COMPRESSION: 3, GAP_LONG: 4, BELOW: 5, ABOVE: 6 }; // ← mirrors glucodex-dsp.js FLAG
  var vals = [],
    valsT = [],
    nFlagUnknown = 0,
    nBelowRange = 0, // Low cells: time below the sensor range, with no value
    nAboveRange = 0, // High cells
    dawnCensored = false; // a Low in the 03–06h nadir window or a High in the 06–08h peak window
  for (i = 0; i < win.length; i++) {
    /* §∅ — A CELL THAT NEVER DECLARED A FLAG IS NOT A MEASURED READING. The adapter above stamped a
       missing `f` as 0 (GFLAG.OK), so a cell from an export carrying no clean flags counted as measured
       glucose and this exclusion could not see it. Unknown is excluded, not trusted: a flag nobody
       stated cannot show a reading is not an artifact. The count rides out of band as `nFlagUnknown`,
       because a window of only-undeclared cells falls through the coverage gate and would otherwise
       read as "no glucose this night" instead of "glucose whose usability was never declared". */
    if (win[i].f == null) {
      nFlagUnknown++;
      continue;
    }
    if (win[i].f === GFLAG.COMPRESSION || win[i].f === GFLAG.GAP_LONG) continue;
    if (win[i].f === GFLAG.BELOW || win[i].f === GFLAG.ABOVE) {
      var hC = new Date(win[i].tMs).getUTCHours();
      if (win[i].f === GFLAG.BELOW) {
        nBelowRange++;
        if (hC >= 3 && hC < 6) dawnCensored = true;
      } else {
        nAboveRange++;
        if (hC >= 6 && hC < 8) dawnCensored = true;
      }
      continue;
    }
    if (win[i].v == null) continue;
    vals.push(win[i].v);
    valsT.push(win[i].tMs);
  }
  var expected = cadMin != null ? nMin / cadMin + 1 : null; // inclusive endpoints → +1 cell
  /* …and coverage must count the cells that actually CONTRIBUTED, not the raw slice. `win.length`
     counted every interpolated and artifact cell, so a fully-interpolated window self-reported
     coverage ≈ 1.00 and sailed through the `minCov` gate below — the one guard written to catch
     exactly this condition was blind to it. */
  var coverage = expected != null && expected > 0 ? vals.length / expected : null;
  if (vals.length < 3 || (coverage != null && coverage < minCov)) return null; // honest: too thin (an UNKNOWN coverage is not a thin one)
  // mean / SD / CV
  var m = 0;
  for (i = 0; i < vals.length; i++) m += vals[i];
  m /= vals.length;
  var ss = 0;
  for (i = 0; i < vals.length; i++) {
    var dv = vals[i] - m;
    ss += dv * dv;
  }
  var sd = vals.length > 1 ? Math.sqrt(ss / (vals.length - 1)) : 0;
  var cv = m > 0 ? (sd / m) * 100 : 0;
  // TIR 70–140 · nadir · time-below-70
  var tt = 0,
    below = 0,
    nadir = Infinity,
    nadirT = null;
  for (i = 0; i < vals.length; i++) {
    var g = vals[i];
    if (g >= 70 && g <= 140) tt++;
    if (g < 70) below++;
    if (g < nadir) {
      nadir = g;
      nadirT = valsT[i];
    }
  }
  // dawn rise: min(03:00–06:00) → max(06:00–08:00) by UTC hour
  var dawnNadir = Infinity,
    dawnMax = -Infinity,
    dawnT = null;
  for (i = 0; i < vals.length; i++) {
    var h = new Date(valsT[i]).getUTCHours();
    if (h >= 3 && h < 6) {
      if (vals[i] < dawnNadir) dawnNadir = vals[i];
    } else if (h >= 6 && h < 8) {
      if (vals[i] > dawnMax) {
        dawnMax = vals[i];
        dawnT = valsT[i];
      }
    }
  }
  // a nadir under a Low, or a peak under a High, is unknown, so the rise is unknown too
  var dawnRise = !dawnCensored && isFinite(dawnNadir) && isFinite(dawnMax) ? Math.round(dawnMax - dawnNadir) : null;
  return {
    nMin: +nMin.toFixed(1),
    coverage: coverage != null ? +coverage.toFixed(3) : null,
    nCells: win.length, // RAW cells in the slice, incl. artifact/long-gap. Do NOT re-derive coverage from this (§8.3) — `coverage` above counts only the cells that contributed.
    nFlagUnknown: nFlagUnknown, // §∅ — cells in the slice whose export declared no clean flag: not measurable glucose, and not coverage.
    nocturnalMean: Math.round(m),
    nocturnalCV: +cv.toFixed(1),
    nBelowRange: nBelowRange, // Low cells in the slice: in the time figures below, in no value figure
    nAboveRange: nAboveRange,
    nadirValue: nBelowRange ? null : Math.round(nadir), // the nadir is below every reading here
    nadirTimeMs: nBelowRange ? null : nadirT,
    dawnRise: dawnRise,
    dawnRiseTimeMs: dawnRise == null ? null : dawnT,
    tir70_140: +((tt / (vals.length + nBelowRange + nAboveRange)) * 100).toFixed(1),
    mage: _mageWin(vals, sd),
    timeBelow70Min: cadMin != null ? Math.round((below + nBelowRange) * cadMin) : null
  };
}

/* 3 — ECGDex autonomic instability ⟷ GlucoDex glycemic variability (closes the
   reserved handshake both nodes stub). Mirrors GlucoDex computeFusion intent. */
function fuseAutonomicGlycemic(recs, dtMs, opts2) {
  var ecg = _byNode(recs, 'ECGDex'),
    glu = _byNode(recs, 'GlucoDex');
  if (!ecg.length || !glu.length) return null;
  var pairs = [],
    nights = {}; // noon-to-noon day → its longest pair that carries both values
  ecg.forEach(function (g) {
    glu.forEach(function (c) {
      var win = overlapInterval(g, c);
      if (!win) return;
      var slope = g.summary && g.summary.autonomicInstabilitySlope;
      var hasCells = !!(c.series && c.series.cells && c.series.cells.length);
      var cv,
        dawn,
        coverage = null,
        windowed = false;
      if (hasCells) {
        // §3.3 window the continuous CGM to THIS night's exact overlap
        var gm = glucoseMetricsInWindow(c, win.startMs, win.endMs, { minCoverage: opts2 && opts2.minCoverage });
        if (!gm) return; // thin window → skip, honest (no fabricated CV)
        cv = gm.nocturnalCV;
        dawn = gm.dawnRise;
        coverage = gm.coverage;
        windowed = true;
      } else {
        // legacy export without timeseries.cells → fall back to whole-wear summary
        cv = c.summary && c.summary.glucoseCV;
        dawn = c.summary && c.summary.dawnSurge;
      }
      var day = Math.floor((win.startMs - 43200000) / 86400000),
        ms = win.endMs - win.startMs,
        best = nights[day];
      if (slope != null && cv != null && (!best || ms > best.ms || (ms === best.ms && win.startMs < best.startMs))) nights[day] = { ms: ms, startMs: win.startMs, slope: slope, cv: cv };
      pairs.push({ ecg: g.label, glu: c.label, startMs: win.startMs, overlapMin: win.overlapMin, slope: slope, glucoseCV: cv, dawnSurge: dawn, coverage: coverage, windowed: windowed });
    });
  });
  if (!pairs.length) return null;
  // r from paired (slope, CV), and only with three nights or more
  var xs = [],
    ys = [];
  Object.keys(nights)
    .sort(function (a, b) {
      return Number(a) - Number(b);
    })
    .forEach(function (k) {
      xs.push(nights[k].slope);
      ys.push(nights[k].cv);
    });
  /* FEWER THAN THREE NIGHTS GIVE NO VALUE (Tern #31849 §5). This arm once gave `0.5 + slope` for one
     night. No glucose value changed that number, so it was not a coupling. Now the value is null, and
     `reason` and `nNights` say why. Files are not nights: one long glucose file meets each ECG file of a
     night, so the nights are counted by the noon-to-noon day in which the shared time starts. */
  var nNights = Object.keys(nights).length;
  // equal values have no spread; the rounding of their mean can leave a tiny one, so compare the values
  var changes = function (v) {
    return v !== this[0];
  };
  var r = nNights >= 3 && xs.some(changes, xs) && ys.some(changes, ys) ? pearson(xs, ys) : null;
  var nGlucose = 0,
    nSlope = 0;
  pairs.forEach(function (p) {
    if (p.glucoseCV != null) nGlucose++;
    if (p.slope != null) nSlope++;
  });
  var anyGlucose = nGlucose > 0;
  /* IC-1b F1 (Tern batch 206, report 258) — THE CARD PRINTED A DASH AND THE WORD "directional", and
     nothing told a reader WHICH of the three absences it had met or over what population. The prose
     `note` carried the distinction, and prose is not machine-readable: a consumer of the export, and
     the KPI strip beside the card, both read the dash as one state. The token below names the state,
     and the counts name the populations. `n` is the Pearson denominator: one pair for each
     night that carried BOTH values, so it equals `nNights`. `nPairs` keeps the count of all pairs. */
  var reason = r != null ? 'pearson' : !anyGlucose ? 'no-glucose-cv' : nSlope === 0 ? 'no-autonomic-slope' : !xs.length ? 'no-paired-slope-and-cv' : nNights < 3 ? 'too-few-nights' : 'no-spread'; // three nights, and one of the two values never changes
  return {
    pairs: pairs,
    r: r,
    directional: null, // no night count gives a direction; the key stays for a reader of an older export
    glucoseAutonomicCorrelation: r,
    n: xs.length,
    nNights: nNights,
    nPairs: pairs.length,
    nSlope: nSlope,
    nGlucose: nGlucose,
    reason: reason,
    note:
      r != null
        ? 'Pearson r over ' + nNights + ' overlapping nights between ECG autonomic-instability slope and CGM glucose variability. Small n.'
        : reason === 'too-few-nights'
          ? nNights + (nNights === 1 ? ' night has' : ' nights have') + ' both values. A correlation needs 3.'
          : reason === 'no-glucose-cv'
            ? 'No glucose variability reached the fusion (the CGM export carried no CV on the overlapping window), so an autonomic⟷glycemic coupling CANNOT be estimated — a coupling needs both signals. Reported as unknown, not zero.'
            : reason === 'no-autonomic-slope'
              ? 'No overlapping night carried an autonomic-instability slope, so an autonomic⟷glycemic coupling CANNOT be estimated — a coupling needs both signals. Reported as unknown, not zero.'
              : reason === 'no-spread'
                ? nNights + ' nights have both values, but one of the two values is the same on each night. A correlation needs values that change.'
                : 'No single overlapping night carried BOTH an autonomic slope and a glucose CV, so no pair has the two values. Reported as unknown, not zero.'
  };
}

/* 4 — HRV consensus across PulseDex / HRVDex / ECGDex / PpgDex on shared windows.
   R8: only compares metrics from the SAME analysis window (all normalized to
   wholeRecord in adaptEnvelopeNode), so a definitional mismatch can't masquerade
   as a data-quality divergence. The window is stated in every block. */
/* ── TCH consensus helpers (INTEGRATOR-THREE-CORNERED-HAT-2026-07-02 §3) ────────
   Reference-free per-sensor error from the per-epoch rmssd SERIES carried on each rec
   (series.hrvEpochs, added in adaptEnvelopeNode). PURE; returns a reason-stamped null
   when <3 nodes carry an alignable series (→ pairwise consensus is used unchanged). */
function _tchEngine() {
  return (typeof IntegratorTCH !== 'undefined' && IntegratorTCH) || (typeof window !== 'undefined' && window.IntegratorTCH) || null;
}
// Cross-node epoch alignment MUST key on the SAME wall-clock instant, not the node-relative offset
// (FU-II §1 / Clock Contract): co-recorded devices start minutes apart, so a shared node-relative tMin
// is a DIFFERENT absolute time per node → inflated pairwise-difference variance + a mis-ranked culprit.
// Key on the absolute 5-min wall-clock grid (min) whenever the epoch carries a floating tMs (already
// stamped in adaptEnvelopeNode); fall back to node-relative tMin only when t0Ms is unknown (tMs null).
// Same-start nights are byte-identical: the same monotonic key-shift applies to every node, so the
// alignTriplet intersection membership + order (hence every σ²/weight/level) is unchanged.
// An epoch that `_gridView` put on a common window already states its index there (`gridMin`).
function _epKey(e) {
  if (e && e.gridMin != null) return e.gridMin;
  return e && e.tMs != null && isFinite(e.tMs) ? Math.round(e.tMs / 300000) * 5 : e ? e.tMin : null;
}
/* ONE GRID FOR THE THREE LEGS (EDGE-SETTLE-FLOOR-2026-10-18 §4.2). `TCH.commonWindow` gives the latest
   settled start and the earliest settled end of the legs in hand. Each leg comes back as a view whose
   epochs are the ones inside that window, keyed from its start. The records in hand are not changed.

   An export holds 5-min values and no beats to cut again, so a leg computed on its own start keeps its
   own windows, up to 150 s from the common ones. That is reduced alignment and not a discontinuity,
   so the hat keeps the leg and states the offset (`gridOffsetSec`). A fold hands every node the common
   window, and the offset is then 0. A leg that predates the settle floor states no computed span:
   there is no window, and the absolute 5-min key below is used as before. */
function _gridViews(TCH, legs) {
  var spans = legs.map(function (s) {
    return s.computeSpan;
  });
  var win = TCH.commonWindow(spans);
  if (!win) {
    var lost = legs.map(function (s) {
      return s.computeSpanLost === true;
    });
    return { win: null, reason: TCH.commonWindowReason(spans, lost), legs: legs, offsetSec: null };
  }
  var off = [];
  var views = legs.map(function (s) {
    var g = TCH.onCommonGrid((s.series && s.series.hrvEpochs) || [], win);
    off.push(g.offsetSec);
    return Object.assign({}, s, { series: Object.assign({}, s.series, { hrvEpochs: g.pts }) });
  });
  return { win: win, reason: null, legs: views, offsetSec: off };
}
function _rmssdPts(s) {
  return ((s.series && s.series.hrvEpochs) || [])
    .filter(function (e) {
      return e && e.tMin != null && e.rmssd != null;
    })
    .map(function (e) {
      return { tMin: _epKey(e), v: e.rmssd };
    });
}
// §2 HR-hat — per-epoch pulse-HR series (ECGDex/PpgDex/OxyDex all now emit timeseries.epochs[].hr).
function _hrPts(s) {
  return ((s.series && s.series.hrvEpochs) || [])
    .filter(function (e) {
      return e && e.tMin != null && e.hr != null;
    })
    .map(function (e) {
      return { tMin: _epKey(e), v: e.hr };
    });
}
function _meanMotion(s, keys) {
  var set = {};
  keys.forEach(function (k) {
    set[k] = 1;
  });
  var eps = (s.series && s.series.hrvEpochs) || [];
  var vs = eps
    .filter(function (e) {
      return e && set[_epKey(e)] && e.motion != null;
    })
    .map(function (e) {
      return e.motion;
    });
  if (!vs.length) return null;
  return +(
    vs.reduce(function (a, b) {
      return a + b;
    }, 0) / vs.length
  ).toFixed(3);
}
// §1 external-ρ — a per-node motion vector ALIGNED to the triplet's common epoch keys (null when a
// node carries no per-epoch motion). Feeds the common-mode correlation the classic TCH can't see.
function _tchAlignedMotion(s, keys) {
  var m = {};
  ((s.series && s.series.hrvEpochs) || []).forEach(function (e) {
    if (e && e.tMin != null && e.motion != null) m[_epKey(e)] = e.motion;
  });
  var v = keys.map(function (k) {
    return m[k] != null ? m[k] : null;
  });
  return v.some(function (x) {
    return x != null;
  })
    ? v
    : null;
}
function _tchPearson(a, b) {
  var xs = [],
    ys = [],
    i;
  for (i = 0; i < a.length; i++) {
    if (a[i] != null && b[i] != null && isFinite(a[i]) && isFinite(b[i])) {
      xs.push(a[i]);
      ys.push(b[i]);
    }
  }
  var n = xs.length;
  if (n < 4) return null;
  var mx = 0,
    my = 0;
  for (i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  var sxy = 0,
    sxx = 0,
    syy = 0;
  for (i = 0; i < n; i++) {
    var dx = xs[i] - mx,
      dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx < 1e-12 || syy < 1e-12) return null;
  return sxy / Math.sqrt(sxx * syy);
}
// Estimate the common-mode ρ for the correlated-TCH solve from CROSS-NODE per-epoch motion: the mean
// of the POSITIVE pairwise motion correlations across the triplet's nodes. Needs ≥2 motion-bearing
// nodes; null otherwise (→ classic). Clamped to [0, 0.9]. A proxy — co-motion correlation stands in
// for the shared motion-driven noise correlation the reference-free estimator cannot itself recover.
function _tchRhoFromMotion(triplet, keys) {
  var ms = triplet
    .map(function (s) {
      return { node: s.node, m: _tchAlignedMotion(s, keys) };
    })
    .filter(function (x) {
      return x.m;
    });
  if (ms.length < 2) return null;
  var rs = [],
    ns = [];
  for (var i = 0; i < ms.length; i++)
    for (var j = i + 1; j < ms.length; j++) {
      var r = _tchPearson(ms[i].m, ms[j].m);
      if (r == null) continue;
      rs.push(r);
      /* HOW MANY EPOCHS THAT PAIR ACTUALLY SHARED (FU-IV FOLLOWUPS §4). ρ was published with no
         indication of the evidence under it: on the real corpus 2026-07-11 supplies ρ = 0.72 from an
         overlap of TWENTY epochs, and a consumer could not tell that from one that used 90. Counting
         is free — it is the same finite-pair test `_tchPearson` already runs internally.
         Deliberately a DIAGNOSTIC, not a gate: a minimum-n rule would need a threshold, and picking
         one from a round number rather than from the corpus is the invented constant this suite
         refuses. Publish the evidence first; derive the rule from it later if one is warranted. */
      var nOv = 0;
      for (var k = 0; k < ms[i].m.length; k++) {
        var a = ms[i].m[k],
          b = ms[j].m[k];
        if (a != null && b != null && isFinite(a) && isFinite(b)) nOv++;
      }
      ns.push(nOv);
    }
  if (!rs.length) return null;
  var pos = rs.map(function (r) {
    return Math.max(r, 0);
  });
  var denom = pos.reduce(function (a, b) {
    return a + b;
  }, 0);
  var mean = denom / pos.length;
  /*      COUPLED-PAIR-WEIGHTED, not the plain mean (FU-IV §1, executed 2026-08-03). The mean was chosen
     when only two nodes carried motion, where it is the single pair and the choice is vacuous. With
     ECGDex's chest-ACC motion on the bus there are THREE pairs, and the quiet-order shape is one
     tightly-coupled pair against two loose ones — which the mean dilutes, exactly in the regime the
     external ρ exists to rescue. Weighting each pair by its own magnitude (Σr²/Σr) lets a dominant
     pair lead WITHOUT discarding the other two.

     Why not max(r), which rescues more: it is the maximum of three noisy estimates, so it is biased
     UPWARD by selection even when all three measure the same common mode. Σr²/Σr has neither problem —
     it equals the mean when the pairs are equal (so it is inert on nights with no coupled pair) and
     approaches the max only when one pair genuinely dominates. It is bounded above by max(r), so it
     cannot become the degenerate "always ≈0.9" that FU-IV §1.3 warns rescues everything and means
     nothing.

     Measured on the 25-night refolded trio corpus, changing only this aggregation:
        mean  ρ-rejected 12/25 · 3 nights excluded · median σ E/P/O 0.79/2.71/1.09
        Σr²/Σr           8/25  · 2 excluded        ·                0.87/2.54/1.14
        max(r)           5/25  · 2 excluded        ·                1.01/2.54/1.23
     FU-IV §5's invariant holds for all three: ρ lowered Σσ² on ZERO of 25 nights. */
  var weighted =
    denom > 0
      ? pos.reduce(function (a, b) {
          return a + b * b;
        }, 0) / denom
      : 0;
  var rho = Math.max(0, Math.min(0.9, weighted));
  /* `method` deliberately KEEPS its string: the aggregation is an implementation detail and consumers
     branch on this value. `meanPairR` is retained (it was the published aggregate) beside
     `weightedPairR`, the one actually used, so the change is inspectable without a contract break. */
  // `nOverlapMin` is the WEAKEST pair's evidence — the binding constraint on ρ, and the number a
  // consumer needs to judge it. `nOverlapMax` bounds the other end so a lopsided set is visible.
  return {
    value: +rho.toFixed(3),
    method: 'cross-node-motion',
    nMotionNodes: ms.length,
    meanPairR: +mean.toFixed(3),
    weightedPairR: +weighted.toFixed(3),
    nPairs: rs.length,
    nOverlapMin: ns.length ? Math.min.apply(null, ns) : null,
    nOverlapMax: ns.length ? Math.max.apply(null, ns) : null
  };
}
// Generic reference-free per-sensor hat for ONE metric ('rmssd' | 'hr'). PURE; {ok:false, reason}
// when <3 nodes carry that per-epoch series (→ caller degrades). Estimates ρ from cross-node motion
// (§1) and passes it to the estimator's external-ρ path; attaches per-node mean level for reconciling.
/* ── THE `timingSource` VOCABULARY — ENUMERATED, AND UNKNOWN IS FAIL-CLOSED ────────────────────
   🔴 THIS REPLACES A STRICT `!==` PAIR THAT WAS ALREADY WRONG IN PRODUCTION. The test here read
   `s.timingSource !== 'device' && s.timingSource !== 'device+host'` — a CLOSED vocabulary written
   as an open one. Any value outside those two literals marked the corner `pseudo`, i.e. "declares
   no per-sample device timing", and OxyDex has emitted **`'device+host-verified'`** since #1643
   (`oxydex-dsp.js` night.timingSource, RTC-verified against the `_rtclog.csv` sidecar). That is a
   STRONGER provenance than `device+host`, and it has been silently downgrading the three-cornered
   hat to a heuristic badge ever since — no red, no warning, because the failure direction is the
   conservative-looking one. Pinned as a live case by `tests/dex-tests.js` ("a VERIFIED ANCHOR …
   does NOT make the corner timed") and recorded in OXYDEX-PB-DETECTOR-FOLLOWUPS §3b.

   So the fix is the CLASS, not the instance: every value an emitter can produce carries an
   explicit `timed` decision here, and a value with no entry is `timed: false` — fail-closed, so an
   unknown string can never be spent as a clock. The accompanying gate (`timingsource-vocabulary`)
   scans the emitters for `timingSource` literals and REDS on any value missing from this table, so
   adding a value without deciding what it means becomes impossible rather than merely discouraged.

   ⚠️ `timed: true` means "this corner carries per-sample timing a σ solve may spend as a clock" —
   NOT "this axis is accurate". A drawn axis placed on the host timeline is `'host'`: real timing
   exists, but it came from the host and the device contributed sample ORDER only, so it is not an
   independent corner (CLAUDE.md §🔒 §7, "a drawn axis is PLACED, never SPENT"). */
const TIMING_SOURCE_VOCABULARY = {
  /* ⚠️ `timed: FALSE`, and this entry is the reason the table exists rather than a prefix match.
     A first draft of this vocabulary set it TRUE — "verified is strictly stronger than device+host"
     — and the gate that exists for exactly this caught it: `tests/dex-tests.js` asserts a VERIFIED
     ANCHOR does NOT make the corner timed. The assertion is right and the draft was wrong, because
     THE TWO VALUES ANSWER DIFFERENT QUESTIONS. OxyDex's `'device+host-verified'` is an RTC-ANCHOR
     verdict (the device's real-time clock agreed with a host-stamped `_rtclog.csv` sidecar at a
     point); `timed` asks CLAUDE.md §🔒 §7's PER-SAMPLE question — did the device report real
     per-sample stamps this σ solve may spend as an independent clock. An anchor agreeing once says
     nothing about per-sample timing, so this stays FALSE until someone MEASURES that OxyDex's
     per-sample axis is independent. Recorded in OXYDEX-PB-DETECTOR-FOLLOWUPS §3b; changing it is a
     measurement, not a rename. */
  'device+host-verified': { timed: false, why: 'an RTC-ANCHOR verdict, not a per-sample timing claim — see the note above; NOT the same question `timed` asks' },
  'device+host': { timed: true, why: 'device reported real per-sample stamps, host-disciplined — an independent clock' },
  device: { timed: true, why: 'device clock only, per-sample and real' },
  host: { timed: false, why: 'the device column was DRAWN; all real timing came from the host, so this is not an INDEPENDENT corner' },
  none: { timed: false, why: 'drawn AND no host anchors — no timing information exists in this recording' }
};
function timingSourceIsTimed(v) {
  const e = Object.prototype.hasOwnProperty.call(TIMING_SOURCE_VOCABULARY, v) ? TIMING_SOURCE_VOCABULARY[v] : null;
  return e ? e.timed === true : false; // unknown ⇒ NOT timed. Fail closed.
}

function _tchHat(like, ptsFn, metric) {
  var TCH = _tchEngine();
  if (!TCH) return null;
  /* A LEG WITH NO TIMING IS NOT A CLOCK — the same rule fitClockClosure applies (§F3), applied here
     because THIS is the hat the app actually runs (fitClockClosure is tool-only; fuseHRVConsensus →
     _tchHat is the shipped path). A drawn axis with no host anchors (`timingSource:'none'`) contributes
     a constant, not a clock; both its pairs then faithfully measure a fiction and the hat returns a
     confident number about nothing — CLOCK-CLOSURE-THREE-SOURCE's "all legs confident" failure. Proven
     shipped: a `timingSource:'none'` PpgDex was spent as a full TCH corner (2026-08-08). null/omitted
     stays usable, so every existing fixture is byte-unchanged. */
  var tchExcluded = [];
  var timed = like.filter(function (s) {
    if (s.timingSource === 'none') {
      tchExcluded.push(s.node);
      return false;
    }
    return true;
  });
  var ws = timed.filter(function (s) {
    return ptsFn(s).length >= 12;
  });
  if (ws.length < 3)
    return {
      ok: false,
      metric: metric,
      reason: 'need ≥3 nodes with a per-epoch ' + metric + ' series; have ' + ws.length + (tchExcluded.length ? ' (excluded drawn-axis: ' + tchExcluded.join(', ') + ')' : ''),
      excluded: tchExcluded,
      nodesWithSeries: ws.map(function (s) {
        return s.node;
      })
    };
  var best = null; // the triple with the most common aligned epochs
  for (var i = 0; i < ws.length; i++)
    for (var j = i + 1; j < ws.length; j++)
      for (var k = j + 1; k < ws.length; k++) {
        var gv = _gridViews(TCH, [ws[i], ws[j], ws[k]]);
        var al = TCH.alignTriplet(ptsFn(gv.legs[0]), ptsFn(gv.legs[1]), ptsFn(gv.legs[2]), { key: 'tMin', val: 'v' });
        if (!best || al.keys.length > best.al.keys.length) best = { A: gv.legs[0], B: gv.legs[1], C: gv.legs[2], al: al, grid: gv };
      }
  if (!best || best.al.keys.length < 12) return { ok: false, metric: metric, reason: metric + ' best triple overlap ' + (best ? best.al.keys.length : 0) + ' epochs < 12' };
  // Decorrelation quality gate (TRIO-METHODS-REUSE §Do 3): if one node's series decorrelates
  // from BOTH others (failed extraction / lost contact), a 3-way solve folds its garbage into
  // every per-sensor σ. Screen the chosen triplet first; if exactly one node is decorrelated
  // (and the surviving pair still agrees), DROP it and degrade to the trustworthy pair rather
  // than emit a falsely-confident hat. Zero drops → proceed unchanged (inert on good data).
  if (typeof TCH.screenTriplet === 'function') {
    var scr = TCH.screenTriplet(best.al.A, best.al.B, best.al.C, { labels: [best.A.node, best.B.node, best.C.node] });
    if (scr && scr.drop) {
      return {
        ok: false,
        metric: metric,
        reason: 'decorrelated node dropped — ' + scr.reason,
        dropped: scr.drop,
        keptPair: scr.keptPair,
        corr: scr.corr,
        nodesWithSeries: ws.map(function (s) {
          return s.node;
        })
      };
    }
    /* THE SCREEN HAS THREE OUTCOMES; THIS IMPLEMENTED TWO (DEEP-AUDIT-V §2.1 F4).
       `screenTriplet`'s own docstring: "Exactly-one → drop it and name the trustworthy pair; zero →
       proceed with the full triplet; two-or-more mutual decorrelations → AMBIGUOUS (can't tell which
       is truth) → don't drop, DON'T TRUST." Only the first two were handled — the branch above tests
       `scr.drop`, and every refusal that sets `drop: null` fell straight through to the solve.

       There are FOUR such refusals in `screenTriplet` (`need three series`, `insufficient overlap /
       degenerate series`, the AMBIGUOUS `N nodes mutually decorrelate`, and `the surviving pair also
       disagrees — not dropped`), and all four produced a confident per-sensor sigma card. Measured on
       three 96-epoch exports built to mutually decorrelate: the screen returned
       `{ok:false, drop:null, ambiguous:true}` and the block still published
       `sigma {ECGDex:19.99, PpgDex:0.51, HRVDex:30.77}` with the ambiguity surfaced NOWHERE —
       ranking pure noise as the QUIETEST sensor and handing it ~79 % of the inverse-variance fusion
       weight in the reconciled mean.

       Branch on the VERDICT, not on one of its fields. The block then degrades to the pairwise
       consensus with a stated reason — the same shape the drop branch above already returns — and the
       `ambiguous` / `corr` fields travel with it so a reader can see WHY rather than infer it. */
    if (scr && scr.ok === false) {
      return {
        ok: false,
        metric: metric,
        reason: scr.reason || 'correlation screen refused the triplet',
        ambiguous: !!scr.ambiguous,
        corr: scr.corr || null,
        nodesWithSeries: ws.map(function (s) {
          return s.node;
        })
      };
    }
  }
  var rho = _tchRhoFromMotion([best.A, best.B, best.C], best.al.keys); // §1
  /* CORNER IDENTITY != NODE LABEL (DEEP-AUDIT-V §2.1 F5). `labels` was `[A.node, B.node, C.node]`
     straight off `schema.node`, and the capture tree writes a Verity `_PPG` and an O2Ring `_PPG` on
     the same night — BOTH routed to PpgDex. Two corners then shared a key, `_bylabel` overwrote, and
     a "three-cornered hat" published TWO sigmas: measured, the Verity's 2.961 replaced by the
     O2Ring's 16.779, with the surviving PpgDex weight applied to BOTH rows of the reconciled mean.
     `integrator-tch.js` now REFUSES a non-distinct triple, so without this the same night would go
     from a wrong number to no number — the refusal is the safety net, not the fix. Disambiguate with
     the recording's own file/device label when a node repeats. The renderer already splits on ' '
     for its colour (`k.split(' ')[0]`), so a space-separated suffix renders correctly today. */
  var _cornerIds = (function (srcs) {
    var seen = {},
      out = [];
    srcs.forEach(function (s) {
      var base = s.node || 'node';
      seen[base] = (seen[base] || 0) + 1;
      out.push(base);
    });
    /* THE TAG NAMES THE SENSOR SITE, which is the identity this file already dedupes on (owner ruling
       2026-09-13, `_sameSite` above). The four keys the chain below read before this — `deviceKey`,
       `file`, `fname` and `recording.device` — are written on NO normalized record: `normalizeFile`
       carries the upload filename as `_src` (:918, :1417) and the site as `summary.site` (:673). So
       every one of the four resolved `undefined` and the tag was ALWAYS the ordinal, which is load
       order. Both optical corners of a night then read `PpgDex 1` and `PpgDex 2`, and a Muse headband
       recording (`PpgDex`, `site: 'forehead'` since #5238) was unnameable beside a wrist Verity.
       `_src` deliberately stays OUT of the tag: a filename is an identifier, the export scrub drops
       it by policy (`dex-export.js`), and `cornerIds` is published output.
       An unknown site, or two corners of one node at the SAME site, keep the ordinal — a repeated
       value identifies no corner, and the ordinal at least keeps the two distinct. */
    var siteSeen = {};
    srcs.forEach(function (s) {
      var k = (s.node || 'node') + '@' + (_siteIdent(s) || '?');
      siteSeen[k] = (siteSeen[k] || 0) + 1; // absence-ok: a tally of records seen, so an absent key is a count of zero
    });
    var used = {};
    return out.map(function (base, i) {
      if (seen[base] < 2) return base;
      used[base] = (used[base] || 0) + 1;
      var sv = srcs[i];
      var site = _siteIdent(sv);
      var tag = site != null && siteSeen[base + '@' + site] === 1 ? site : used[base];
      return base + ' ' + String(tag).replace(/\s+/g, '_');
    });
  })([best.A, best.B, best.C]);
  var opts = { labels: _cornerIds, minN: 12 };
  // The corner SOURCES, parallel to `_cornerIds`. A consumer cannot resolve a weight by node NAME:
  // `_cornerIds` disambiguates duplicates ("PpgDex 1"/"PpgDex 2"), so two corners of the same node
  // share a name and differ only by label. Published alongside so a lookup can match by IDENTITY,
  // which is the only key that is unique. DEEP-AUDIT-V-FOLLOWUPS F5 required this re-key; it was
  // stamped DONE with this half unbuilt, and the result was that BOTH PpgDex corners silently
  // dropped out of the inverse-variance mean and the published figure was the remaining corner
  // verbatim (measured 07-19: weights {0.0385, 0.4808, 0.4808}, values [45, 32.6, 31.7], published
  // 31.7 — ECGDex's own value — against an honest label-aligned mean of 32.64).
  var _cornerSrcs = [best.A, best.B, best.C];
  if (rho && rho.value > 0) opts.rho = rho.value;
  var r = TCH.threeCorneredHat(best.al.A, best.al.B, best.al.C, opts);
  if (!r.ok) {
    r.metric = metric;
    return r;
  }
  r.metric = metric;
  r.cornerIds = _cornerIds;
  // NON-ENUMERABLE for the same reason as `src` on a spread() value: these are the source RECORDS,
  // internal wiring for identity lookup, and a plain field serialises every one of them into the
  // published export. `cornerIds` stays enumerable — it is a list of strings and is readable output.
  Object.defineProperty(r, 'cornerSrcs', { value: _cornerSrcs, enumerable: false, configurable: true });
  /* PSEUDO THREE-CORNERED HAT — the corner's axis, not the corner's crystal (2026-08-17).
     The `timingSource === 'none'` filter above removes a leg that declares it has no timing. It cannot
     see the commoner case: a leg that declares NOTHING. OxyDex emits no `quality` block at all, so it
     resolves to `null`, which the filter deliberately keeps ("null/omitted stays usable").

     Keeping it is right — excluding it would leave two corners and no hat at all, so the choice is not
     "clean TCH vs contaminated TCH" but "contaminated TCH vs no estimate". What is wrong is quoting the
     result at the SAME tier as one whose corners are all timed.

     The mechanism, stated on instability rather than on clock-ness: the O2Ring HAS a crystal and a
     disciplined RTC (`capture-host/oxyii.py` SET_UTC_TIME 0xC0) — it genuinely measures HR. What its
     EXPORT lacks is per-sample clock readings; the axis is an anchor plus a nominal rate. An axis of
     `index × nominal_rate` has ZERO APPARENT INSTABILITY BY CONSTRUCTION — it cannot disagree with
     itself — while its real error reappears as a TIMING error that misplaces samples, contributing
     ≈ δ·dHR/dt at each shared epoch. That term is a function of the COMMON signal's derivative, so it
     is correlated with the other corners by construction and largest exactly where HR moves. TCH's
     uncorrelated-error premise is violated in the one way it cannot absorb.

     So: report the number, refuse the tier. `pseudo` drives a heuristic badge at the render layer.
     A corner counts as TIMED only on a positive declaration — `device` or `device+host`. `host`
     (a drawn axis) and `null` (nothing declared) both fail, because absence of evidence is not
     evidence of independence. This upgrades itself the day OxyDex publishes axis provenance. */
  r.axisProvenance = {};
  [best.A, best.B, best.C].forEach(function (s, i) {
    r.axisProvenance[_cornerIds[i]] = s.timingSource != null ? s.timingSource : null;
  });
  r.pseudo = [best.A, best.B, best.C].some(function (s) {
    return !timingSourceIsTimed(s.timingSource);
  });
  r.pseudoReason = r.pseudo ? 'a corner declares no per-sample device timing — σ is a ranking, not a calibrated instability' : null;
  /* Where the three grids open, and how far each leg's own windows stand from them. Both are null
     when a leg states no computed span, and `commonWindowReason` then says why. */
  r.commonWindow = best.grid.win;
  r.commonWindowReason = best.grid.reason;
  r.gridOffsetSec = null;
  if (best.grid.win) {
    r.gridOffsetSec = {};
    _cornerIds.forEach(function (id, i) {
      r.gridOffsetSec[id] = best.grid.offsetSec[i];
    });
  }
  r.coMotion = {};
  // Same corner ids as the solve — a map keyed differently from sigma2 cannot be joined to it.
  [best.A, best.B, best.C].forEach(function (s, i) {
    r.coMotion[_cornerIds[i]] = _meanMotion(s, best.al.keys);
  });
  r.rhoEstimate = rho || null; // §1 provenance: how ρ was derived (null → classic solve)
  r.levels = {};
  [best.A, best.B, best.C].forEach(function (s, _ci) {
    var mp = {};
    ptsFn(s).forEach(function (p) {
      mp[p.tMin] = p.v;
    });
    var vs = best.al.keys
      .map(function (kk) {
        return mp[kk];
      })
      .filter(function (v) {
        return v != null;
      });
    r.levels[_cornerIds[_ci]] = vs.length
      ? +(
          vs.reduce(function (a, b) {
            return a + b;
          }, 0) / vs.length
        ).toFixed(1)
      : null;
  });
  if (typeof TCH.allanTriplet === 'function') {
    var _al = TCH.allanTriplet(best.al.A, best.al.B, best.al.C, { labels: _cornerIds, taus: [1, 2, 4, 8] });
    if (_al) {
      var _keys = best.al.keys,
        _gaps = [];
      for (var _i = 1; _i < _keys.length; _i++) _gaps.push(_keys[_i] - _keys[_i - 1]);
      _gaps.sort(function (a, b) {
        return a - b;
      });
      var _epMin = _gaps.length ? _gaps[Math.floor(_gaps.length / 2)] : 5;
      _al.epochMin = _epMin;
      _al.tausMin = _al.taus.map(function (m) {
        return +(m * _epMin).toFixed(0);
      });
      r.allan = _al;
    }
  }
  // §5 (FU-II) — reference-free TCH determines the QUIET sensors poorly: their pairwise-difference
  // variance is small, so sampling noise dominates the split (the culprit + its σ² are trustworthy,
  // the two quieter sensors are "both low, order uncertain"). Flag when the two quietest σ² sit within
  // a ×2 factor — a caveat, NOT a change to the estimate. (documentation + a small flag)
  var _s2sorted = Object.keys(r.sigma2)
    .map(function (k) {
      return { k: k, v: r.sigma2[k] };
    })
    .sort(function (a, b) {
      return b.v - a.v;
    });
  // drop the culprit; with no culprit there is no "loud one and two quiet ones" to describe
  var _quiet = r.culprit != null ? _s2sorted.slice(1) : [];
  r.quietSensors = _quiet.map(function (x) {
    return x.k;
  });
  r.quietOrderUncertain = _quiet.length >= 2 && _quiet[0].v > 0 && _quiet[_quiet.length - 1].v > 0 ? _quiet[0].v / _quiet[_quiet.length - 1].v < 2 : false;
  if (tchExcluded.length) r.excluded = tchExcluded; // drawn-axis legs dropped before the hat (§F3)
  return r;
}
// Back-compat: the RMSSD hat IS the historical _tchConsensus return (block.tch).
function _tchConsensus(like) {
  return _tchHat(like, _rmssdPts, 'rmssd');
}
/* ── MOTION-GATED HRV (MULTI-SENSOR-DERIVATIONS §2.4) ────────────────────────────────────────────
   HRV read across a night full of movement is worth less than the same number off a still night —
   motion inflates artifact-driven RR/PPI variance. MotionDex's per-epoch movement track lets the
   Integrator SCORE that instead of asserting it: over the HRV sources' shared window, what fraction of
   RECORDED epochs were still?
     `quiet` ⇒ ≥ HRV_QUIET_FRAC of recorded epochs immobile — the HRV block is motion-clean
   Coverage-honest: epochs with `moving == null` (accelerometer not recording) are excluded from the
   denominator, never counted as still — otherwise a recording gap buys a spuriously "quiet" night.
   Returns null when the bus carries no MotionDex movement track or no HRV source: this ANNOTATES
   HRV, it never gates it away, and it is a silent no-op when MotionDex is absent (nodes stay
   independent; the Integrator is optional; MotionDex is optional to the Integrator).
   EMERGING tier — a confidence annotation, not a correction: no HRV value is altered. */
var HRV_QUIET_FRAC = 0.8; // ≥80% of recorded epochs immobile ⇒ motion-clean window
/* IM-1 (Tern batch 110 A2) — the COVERAGE floor under the class. `coveredEpochs` counts the epochs the
   accelerometer recorded, and `windowEpochs` counts the epochs the window HOLDS. One recorded epoch of
   240 described a two-hour night, and `coverageAssumed: false` then stated that the gate assumed
   nothing while it assumed exactly that. Half the window is the floor: it is the same half-coverage
   bar the window's own sources face (`DexKernel.K.QFLOOR` is 50 %), and the pinned gap leg sits ON it
   with 120 recorded epochs of 240. Below it the CLASS refuses and names the reason; the fraction, both
   counts and the window still publish, because reduced coverage annotates and a discontinuity refuses. */
var HRV_GATE_MIN_COV = 0.5;
var HRV_SOURCE_NODES = ['ECGDex', 'PulseDex', 'HRVDex', 'PpgDex'];

/* The MotionDex records that carry a movement track. Shared, because runFusion must know whether the
   bus holds one BEFORE it decides to attach a gate to each HRV block (a bus with no MotionDex keeps a
   byte-identical export). */
function _motionTracks(recs) {
  return _byNode(recs, 'MotionDex').filter(function (r) {
    return r.summary && Array.isArray(r.summary.activitySeries) && r.summary.activitySeries.length;
  });
}

/* IM-1 (A1) — the window the HRV sources SHARE, which is the quantity the header above names: the
   INTERSECTION of their windows, never the envelope of all of them. Two nights that do not overlap
   share nothing, and the old `lo = min(start), hi = max(end)` answered a 26 h union over which it then
   counted one night's epochs. A source whose window is unknown shares no window either (ID-1), so
   `recWindow` decides each bound and a null refuses the whole intersection. */
/* ∅ A2 (Tern batch 182, #12572) — AN INTERSECTION IS NOT A SHARED NIGHT. `_overlapComponents`
   groups on ANY overlap, so two 8 h whole-record summaries that shared 20 min were compared as a
   full co-recording: they published `divergencePct`, `qc agreement` and "reconciled autonomic state
   is reliable". Those two values describe DIFFERENT periods, so this is not one stretch with reduced
   coverage (owner ruling 2026-09-17) — it is a discontinuity, and a discontinuity refuses.

   THE DENOMINATOR IS THE SHORTER SPAN, AND THAT IS MEASURED, not chosen. Over the 82 overlapping
   HRV source pairs in the 139-night fold corpus the shared window covers at least 92.8 % of the
   SHORTER record, so a floor at 0.5 refuses none of them. The share of the LONGER record falls to
   14.9 %, because a node often records a short stretch wholly inside another node's night — a floor
   on the longer span would refuse those real pairs. Local to the fusion, never a kernel constant:
   the Integrator is the only consumer, and a spine constant would move nine manifest hashes. */
var HRV_SHARED_SHARE_MIN = 0.5;

/* The shared window as a share of the shortest span in the group, with the pieces the caller needs
   to explain itself. `share` is null when any source carries no window — absent, never a passing 1. */
function _hrvSharedShare(srcs) {
  var w = _hrvSharedWindow(srcs);
  var sharedMs = w ? w[1] - w[0] : null;
  var minSpanMs = null;
  for (var i = 0; i < srcs.length; i++) {
    var rw = recWindow(srcs[i]);
    if (!rw) return { share: null, sharedMs: sharedMs, minSpanMs: null, reason: 'no-window-on-every-source' };
    var span = rw.endMs - rw.startMs;
    if (minSpanMs == null || span < minSpanMs) minSpanMs = span;
  }
  if (sharedMs == null || !minSpanMs) return { share: null, sharedMs: sharedMs, minSpanMs: minSpanMs, reason: 'no-shared-window' };
  return { share: sharedMs / minSpanMs, sharedMs: sharedMs, minSpanMs: minSpanMs, reason: null };
}

/* D3 — the frame is the one of `overlapInterval`: real instants when every source declares an offset,
   the wall clock when one does not. The window goes back in the frame of the first source. */
function _hrvSharedWindow(srcs) {
  var lo = -Infinity,
    hi = Infinity,
    n = 0;
  var zoned = srcs.every(function (s) {
    return s.offsetMin != null;
  });
  for (var i = 0; i < srcs.length; i++) {
    var w = recWindow(srcs[i]);
    if (!w) return null;
    var toFirst = zoned ? (srcs[0].offsetMin - srcs[i].offsetMin) * 60000 : 0;
    lo = Math.max(lo, w.startMs + toFirst);
    hi = Math.min(hi, w.endMs + toFirst);
    n++;
  }
  return n && isFinite(lo) && isFinite(hi) && hi > lo ? [lo, hi] : null;
}

/* The epoch cadence, for the window's own epoch total. The declared `activityCadenceSec` is
   authoritative; without it the MEASURED median inter-epoch delta of the series stands in, and a
   series too short to hold one delta yields null — never a default, because a wrong cadence would
   manufacture a denominator and the floor would then rest on it. */
function _motionCadenceMs(motion) {
  for (var i = 0; i < motion.length; i++) {
    var c = motion[i].summary.activityCadenceSec;
    if (c != null && isFinite(c) && c > 0) return c * 1000;
  }
  var d = [];
  for (var j = 0; j < motion.length; j++) {
    var ser = motion[j].summary.activitySeries;
    for (var k = 1; k < ser.length; k++) {
      var a = ser[k - 1] && ser[k - 1].tMs,
        b = ser[k] && ser[k].tMs;
      if (a != null && b != null && b > a) d.push(b - a);
    }
  }
  if (!d.length) return null;
  d.sort(function (x, y) {
    return x - y;
  });
  return d[Math.floor(d.length / 2)];
}

/* `covered` is a COUNT, so only a refusal that looked at the epochs may state it. A window that holds
   240 epochs and none recorded counted 0. With no window there was nothing to count, and it is null. */
function _motionGateRefusal(reason, win, windowEpochs, covered) {
  return {
    immobileFrac: null,
    movingEpochs: null,
    coveredEpochs: covered != null ? covered : null,
    windowEpochs: windowEpochs != null ? windowEpochs : null,
    quiet: null,
    quietReason: reason,
    coverageAssumed: false,
    windowMs: win || null
  };
}

/* `winMs` scopes the gate to ONE window, which is how runFusion scores each HRV block against its own
   night. Called with no window the gate answers for the window every HRV source shares. */
function gateHRVByMotion(recs, winMs) {
  var motion = _motionTracks(recs);
  if (!motion.length) return null; // MotionDex absent — the silent no-op, unchanged
  var win = winMs || null;
  if (!win) {
    var hrvSrc = recs.filter(function (r) {
      return HRV_SOURCE_NODES.indexOf(r.node) >= 0 && !r.dateUnknown && r.summary && (r.summary.rmssd != null || r.summary.sdnn != null);
    });
    if (!hrvSrc.length) return null; // no HRV to annotate — unchanged
    win = _hrvSharedWindow(hrvSrc);
    /* The bus holds both halves and they overlap nowhere, so the answer is unmeasurable rather than
       absent. It refuses under its own name instead of borrowing the no-MotionDex null. */
    if (!win) return _motionGateRefusal('sources-share-no-window', null, null);
  }
  var lo = win[0],
    hi = win[1],
    covered = 0,
    moving = 0;
  motion.forEach(function (r) {
    r.summary.activitySeries.forEach(function (e) {
      if (e.tMs == null || e.tMs < lo || e.tMs >= hi) return;
      if (e.moving == null) return; // NOT RECORDING — out of the denominator, never "still"
      covered++;
      if (e.moving) moving++;
    });
  });
  var cadMs = _motionCadenceMs(motion);
  var windowEpochs = cadMs ? Math.round((hi - lo) / cadMs) : null;
  if (!covered) return _motionGateRefusal('no-recorded-epoch-in-window', win, windowEpochs, covered);
  var immobileFrac = (covered - moving) / covered;
  var quiet = /** @type {boolean|null} */ (immobileFrac >= HRV_QUIET_FRAC);
  var quietReason = /** @type {string|null} */ (null);
  if (windowEpochs == null) {
    quiet = null;
    quietReason = 'window-epochs-unknown'; // no cadence, so the floor has no denominator to test
  } else if (covered / windowEpochs < HRV_GATE_MIN_COV) {
    quiet = null;
    quietReason = 'coverage-below-floor';
  }
  return {
    immobileFrac: +immobileFrac.toFixed(2),
    movingEpochs: moving,
    coveredEpochs: covered,
    windowEpochs: windowEpochs,
    quiet: quiet,
    quietReason: quietReason,
    coverageAssumed: false,
    windowMs: [lo, hi]
  };
}

/* ── RESPIRATION-RATE FUSION (MULTI-SENSOR-DERIVATIONS §2.2) ─────────────────────────────────────
   Respiration is a vital the suite COMPUTES but never surfaced: ECGDex has carried an RSA/EDR estimate
   in `hrv.frequency.respRate` all along and nothing read it; MotionDex adds an independent chest-ACC
   estimate. Fusing them is a rare WITHIN-SUBJECT method comparison — two physiologically independent
   routes to the same number (cardiac RSA vs thoraco-abdominal movement), so their agreement is itself
   the evidence. This does NOT average a disagreement away: it publishes every source, the consensus AND
   the spread, and says plainly when they disagree.
   PpgDex's RIIV would be the third source; it currently exports `respRate: null` (a known DSP defect —
   `PPGDSP.lombScargle` never tracks the HF peak), so it simply does not appear. This is n-agnostic and
   will pick it up the day it emits, with no change here.
   Returns null below 2 sources — a "fusion" of one estimate is just that estimate.
   EMERGING tier. Agreement band from Ryser 2022 [R22]: chest-ACC RR validates to ~1.8 br/min vs RIP. */
var RR_AGREE_BRPM = 2.0;
/* The four nodes that can state a breathing rate (INTEGRATOR-COMPARATORS A1). */
var RESP_RATE_NODES = { CPAPDex: 1, ECGDex: 1, PpgDex: 1, MotionDex: 1 };
// OXYDEX-PULSE-RESOURCING §Phase 2 — the finger-waveform-vs-ring-1 Hz pulse-HR agreement band.
// Measured on the real tri-device corpus: the O2Ring waveform tracks the ring's own field to a
// median 0.4 bpm and the paired chest ECG to ~1 bpm (docs/O2RING-FINGER-ROUNDTRIP-2026-07-20.md),
// so 3 bpm is a generous agreement threshold, not a tight one.
var PULSE_AGREE_BPM = 3.0;
// OXYDEX-PULSE-RESOURCING §Phase 3 — the ring's 1 Hz RMSSD is a pulse-RATE (bpm) quantity; the finger
// waveform RMSSD is an RR-INTERVAL (ms) quantity. They are not the same unit, so fuseHrvResource never
// computes a numeric delta. It DOES run a first-order order-of-magnitude BRIDGE (δinterval ≈ 60000/HR²·δrate)
// purely to flag gross disagreement; "concordant" = the waveform ms-RMSSD lands within this multiplicative
// band of the bridged proxy. Wide on purpose (the 1 Hz stream is smoothed and under-states) — it catches a
// broken leg, not a calibration gap. The waveform is ALWAYS the reference.
var HRV_CONCORDANCE_FACTOR = 3.0;

// OXYDEX-PULSE-RESOURCING §Phase 2 — the O2Ring's own WAVEFORM pulse vs its SMOOTHED 1 Hz firmware
// pulse. This is the third application of CLAUDE.md §🎙️ (the H10 `_HR.txt` and the Verity `_HR.txt`
// already get it): the vendor's 1 Hz summary is smoothed and is NEVER the reference — the honest leg
// is the waveform-derived PPI. So the comparison is DIRECTIONAL: the finger PpgDex HR is the truth,
// the ring's 1 Hz field is what is being checked. READ-ONLY — it adds a cross-check block and changes
// no existing metric. The DISAGREEMENT is reported, never averaged away (integrator-dsp.js precedent:
// fuseRespirationRate / "report the SPREAD"). Returns null unless BOTH a `site:'finger'` PpgDex export
// and an O2Ring OxyDex export are on the bus (the ring's own waveform + its own summary, one session).
/* §3.5 — the doc comment states a contract the code did not enforce: "the ring's own waveform + its
   own summary, ONE SESSION". It took the FIRST candidate of each kind from the whole bus, so a finger
   PpgDex export and an O2Ring OxyDex export from nights apart were compared as if simultaneous,
   yielding a signed biasBpm and an `agree: true` verdict about vendor smoothing that measures nothing.
   Now the pair must TEMPORALLY OVERLAP; when several candidates exist, the overlapping pair is chosen
   rather than the first of each. No overlapping pair ⇒ null, which is the honest answer. */
function fusePulseCrossCheck(recs) {
  var waves = [],
    devs = [];
  recs.forEach(function (r) {
    if (!r || r.dateUnknown || !r.summary) return;
    if (r.node === 'PpgDex' && r.summary.site === 'finger' && r.summary.pulseHr != null && isFinite(r.summary.pulseHr) && r.summary.pulseHr > 0) {
      waves.push({ rec: r, node: r.node, hr: +Number(r.summary.pulseHr).toFixed(1) });
    }
    if (r.node === 'OxyDex' && r.summary.pulseHr1Hz != null && isFinite(r.summary.pulseHr1Hz) && r.summary.pulseHr1Hz > 0) {
      devs.push({ rec: r, node: r.node, hr: +Number(r.summary.pulseHr1Hz).toFixed(1) });
    }
  });
  var wave = null,
    dev = null;
  for (var wi = 0; wi < waves.length && !wave; wi++) {
    for (var di = 0; di < devs.length; di++) {
      if (_mayOverlap(waves[wi].rec, devs[di].rec)) {
        wave = waves[wi];
        dev = devs[di];
        break;
      }
    }
  }
  if (!wave || !dev) return null;
  // signed bias = device − waveform: > 0 means the ring's 1 Hz field reads HIGH vs the honest waveform.
  var biasBpm = +(dev.hr - wave.hr).toFixed(1);
  var absBpm = Math.abs(biasBpm);
  // percent relative to the WAVEFORM (the reference leg), not the device — the honest denominator.
  var pctOfWaveform = +((absBpm / wave.hr) * 100).toFixed(2);
  var agree = absBpm <= PULSE_AGREE_BPM;
  var ovVerified = _overlapVerified(wave.rec, dev.rec);
  return {
    waveformHr: wave.hr,
    deviceHr: dev.hr,
    // §3.5 — false ⇒ at least one record declares no window, so "one session" is UNVERIFIED, not proven.
    overlapVerified: ovVerified,
    reference: 'waveform', // the finger pleth is the honest leg; the 1 Hz field is the smoothed one
    biasBpm: biasBpm,
    absBpm: +absBpm.toFixed(1),
    pctOfWaveform: pctOfWaveform,
    agree: agree,
    agreeThresholdBpm: PULSE_AGREE_BPM,
    note:
      'O2Ring finger-waveform HR ' +
      wave.hr +
      " vs the ring's smoothed 1 Hz field " +
      dev.hr +
      ' bpm — device ' +
      (biasBpm === 0 ? 'matches' : (biasBpm > 0 ? 'reads +' : 'reads ') + biasBpm + ' bpm vs') +
      ' the waveform (the honest leg); ' +
      (agree
        ? 'within the ±' + PULSE_AGREE_BPM + ' bpm agreement band — vendor smoothing costs little here.'
        : 'BEYOND the ±' + PULSE_AGREE_BPM + ' bpm band; trust the waveform, not the 1 Hz field.') +
      ' The disagreement is reported, never averaged.'
  };
}

// OXYDEX-PULSE-RESOURCING §Phase 3 — RE-SOURCE the O2Ring's HRV. The ring's own `rmssd`/`hrVarSd` are
// derived from its SMOOTHED 1 Hz pulse RATE — the registry confesses it ("1 Hz pulse-rate RMSSD proxy —
// not RR-interval HRV"). When a finger PpgDex capture is on the bus (the ring's OWN single-channel pleth),
// its WHOLE-RECORD waveform HRV (ms, real RR intervals) is the honest measure. This publishes the waveform
// HRV as the resourced value that SUPERSEDES the 1 Hz proxy, and carries the proxy alongside for continuity —
// but the two are DIFFERENT UNITS (ms vs bpm) so they are NEVER averaged. Tier is `emerging`, NOT `validated`:
// the brief (§Phase 3) grants `validated` only once the finger path is shown to reproduce the audited PulseDex
// HRV path on the real corpus — release-time work this cannot run. READ-ONLY: no existing OxyDex metric moves;
// OxyDex keeps its 1 Hz proxies as the single-signal fallback for nights with no finger capture. Returns null
// unless BOTH a finger PpgDex ms-HRV and an O2Ring OxyDex proxy are present (both non-dateUnknown).
function fuseHrvResource(recs) {
  /* M2 — every candidate, then the pair that was recorded together (`_pickOverlappingPair`). This
     collected the first of each and compared them whatever their nights. */
  var waves = [],
    proxies = [];
  recs.forEach(function (r) {
    if (!r || r.dateUnknown || !r.summary) return;
    var s = r.summary;
    if (r.node === 'PpgDex' && s.site === 'finger' && s.rmssdMs != null && isFinite(s.rmssdMs) && s.rmssdMs > 0) {
      var robust = s.sdnnRobustMs != null && isFinite(s.sdnnRobustMs);
      waves.push({
        rec: r,
        node: r.node,
        rmssdMs: +Number(s.rmssdMs).toFixed(1),
        sdnnMs: robust ? +Number(s.sdnnRobustMs).toFixed(1) : s.sdnnMs != null && isFinite(s.sdnnMs) ? +Number(s.sdnnMs).toFixed(1) : null,
        sdnnMetric: robust ? 'sdnnRobust' : 'sdnn',
        lowConfidence: !!s.hrvLowConfidence
      });
    }
    if (r.node === 'OxyDex' && s.rmssd1Hz != null && isFinite(s.rmssd1Hz) && s.pulseHr1Hz != null && isFinite(s.pulseHr1Hz) && s.pulseHr1Hz > 0) {
      proxies.push({
        rec: r,
        node: r.node,
        rmssdBpm: +Number(s.rmssd1Hz).toFixed(2),
        hrVarSdBpm: s.hrVarSd1Hz != null && isFinite(s.hrVarSd1Hz) ? +Number(s.hrVarSd1Hz).toFixed(2) : null,
        meanHr: +Number(s.pulseHr1Hz).toFixed(1)
      });
    }
  });
  var _pair = _pickOverlappingPair(waves, proxies);
  if (!_pair) return null;
  var wave = _pair.a,
    proxy = _pair.b;
  // cross-unit BRIDGE (first-order, order-of-magnitude ONLY): interval(ms) = 60000/rate(bpm) ⇒
  // |δinterval| ≈ (60000/HR²)·|δrate|, so an approximate ms-equivalent of the ring's bpm rate-RMSSD is
  // rmssdBpm·60000/HR². The 1 Hz stream is SMOOTHED so it under-states — the waveform ms-RMSSD is expected
  // to run HIGHER. This is a sanity flag, never a conversion we publish as the value.
  var k = 60000 / (proxy.meanHr * proxy.meanHr);
  var proxyRmssdAsMs = +(proxy.rmssdBpm * k).toFixed(1);
  var ratio = proxyRmssdAsMs > 0 ? +(wave.rmssdMs / proxyRmssdAsMs).toFixed(2) : null;
  var concordance = ratio == null ? null : ratio >= 1 / HRV_CONCORDANCE_FACTOR && ratio <= HRV_CONCORDANCE_FACTOR ? 'concordant' : 'diverges';
  /* ∅ I1 — THE PROSE DOES NOT PRINT THE WORD "null". The structured `resourced.hrVarSd.value` is
     correctly null when the finger export carries neither SDNN field, and the note concatenated that
     same value beside " ms", so a reader saw "SDNN null ms". The clause leaves with the value. With an
     SDNN present the sentence is character-identical to the old one. */
  var _sdnnClause = wave.sdnnMs == null ? '' : ' / ' + (wave.sdnnMetric === 'sdnnRobust' ? 'SDNN(robust) ' : 'SDNN ') + wave.sdnnMs + ' ms';
  return {
    reference: 'waveform', // the finger PPI is the honest RR-interval leg; the 1 Hz rate proxy is superseded
    tier: 'emerging', // NOT validated — see the function header (real-corpus PulseDex-path reproduction owed)
    // the RESOURCED HRV — real RR-interval (ms) values from the finger waveform; these are the ones to trust
    resourced: {
      rmssd: { value: wave.rmssdMs, unit: 'ms', basis: 'RR-interval RMSSD (finger PPI, wholeRecord)' },
      hrVarSd: { value: wave.sdnnMs, unit: 'ms', basis: wave.sdnnMetric + ' (finger PPI, wholeRecord)' }
    },
    // carried for continuity — DIFFERENT units/construct (pulse RATE, not RR interval); NEVER averaged in
    proxy1Hz: {
      rmssd: { value: proxy.rmssdBpm, unit: 'bpm*', basis: '1 Hz pulse-rate RMSSD proxy' },
      hrVarSd: { value: proxy.hrVarSdBpm, unit: 'bpm', basis: 'SD of 1 Hz pulse rate' }
    },
    supersedes: 'OxyDex 1 Hz pulse-rate proxy (bpm) — a smoothed rate series cannot resolve beat-to-beat intervals',
    // an approximate cross-unit sanity bridge, not a published value (see the header + the constant)
    bridge: { meanHr: proxy.meanHr, proxyRmssdAsMs: proxyRmssdAsMs, ratio: ratio, factorBand: HRV_CONCORDANCE_FACTOR, concordance: concordance },
    lowConfidence: wave.lowConfidence,
    /* M2 — the pair this block compared, and whether their windows were measured to overlap. `null`
       minutes with `false` beside them say the two records could not be disproved, never that they
       were measured together. */
    overlapVerified: _pair.overlapVerified,
    overlapMin: _pair.overlapMin,
    note:
      'Finger-waveform HRV RMSSD ' +
      wave.rmssdMs +
      ' ms' +
      _sdnnClause +
      ' is the RE-SOURCED (real RR-interval) HRV and supersedes the ring’s 1 Hz proxy (RMSSD ' +
      proxy.rmssdBpm +
      ' bpm*, HR-Var SD ' +
      (proxy.hrVarSdBpm != null ? proxy.hrVarSdBpm : 'n/a') +
      ' bpm). Units differ (ms vs bpm) so the two are carried side-by-side, never averaged; ' +
      (concordance === 'concordant'
        ? 'a first-order bridge (≈' + proxyRmssdAsMs + ' ms) puts them within the same order of magnitude — the proxy tracks the waveform.'
        : concordance === 'diverges'
          ? 'a first-order bridge (≈' + proxyRmssdAsMs + ' ms) puts them well apart — trust the waveform, treat the proxy as unreliable here.'
          : 'no bridge available.') +
      (wave.lowConfidence ? ' ⚠ the finger HRV is flagged low-confidence.' : '') +
      ' Tier emerging — validated is owed a real-corpus reproduction of the audited PulseDex path.'
  };
}

// OXYDEX-PULSE-RESOURCING §Phase 4 — publish a CORROBORATED CVHR that NAMES its source (§3.1 owner
// decision (b)). CVHR (cyclic variation of HR, Hayano) is the autonomic cardiac correlate of apnea. The
// O2Ring's 1 Hz pulse cannot resolve it; a finger PpgDex (the ring's own pleth) computes a real one from
// its NN series (ppgdex-dsp cvhrFromNN, a port of ECGDex detectCVHR). When a finger PpgDex + an OxyDex
// (the O2Ring night) are both present, this publishes the finger-PPI CVHR, named + tier `emerging`, and
// corroborates it against any OTHER node's cardiac CVHR (ECGDex `summary.cvhrIndex`) — reporting
// agreement, never averaging. CRITICAL (§3.1 (b)): this is NOT an AHI and emits none — the ONLY published
// AHI stays OxyDex's own `ahiEst`. cvhrIndex 0 is a real reading (no CVHR detected), so it is accepted.
// Returns null unless a finger PpgDex cvhrIndexWave AND an OxyDex rec are present (both non-dateUnknown).
function _isCount(v) {
  return typeof v === 'number' && isFinite(v) && v >= 0;
}
/* The corrected-beat mark of one summary. Both values are undefined when the export stated none, so the
   keys that take them leave no trace in the JSON. */
function _cvhrMark(s) {
  if (!s || !_isCount(s.cvhrEventsOnCorrected)) return { cvhrEventsOnCorrected: undefined, cvhrEvents: undefined };
  return { cvhrEventsOnCorrected: s.cvhrEventsOnCorrected, cvhrEvents: _isCount(s.cvhrEvents) ? s.cvhrEvents : null };
}
/* The same mark in words, beside the index. A mark of 0 adds no words. */
function _cvhrMarkText(o) {
  if (!o || !(o.cvhrEventsOnCorrected > 0)) return '';
  return ', ' + o.cvhrEventsOnCorrected + (o.cvhrEvents != null ? ' of ' + o.cvhrEvents : '') + ' CVHR events mainly on corrected beats';
}
var CVHR_AGREE_PER_H = 5.0; // events/h — CVHR indices within this band corroborate (mirrors PB_CVHR_MIN scale)
function fuseCvhrCorroboration(recs) {
  /* M2 — candidates first, then the finger-and-ring pair that was recorded together, and a
     corroborator list held to the chosen finger record's own night. */
  var waves = [],
    refusedWaves = [],
    oxys = [];
  var cands = [];
  recs.forEach(function (r) {
    if (!r || r.dateUnknown || !r.summary) return;
    var s = r.summary;
    if (r.node === 'PpgDex' && s.site === 'finger' && s.cvhrIndexWave != null && isFinite(s.cvhrIndexWave) && s.cvhrIndexWave >= 0) {
      waves.push({ rec: r, node: r.node, cvhrIndex: +Number(s.cvhrIndexWave).toFixed(1) });
    }
    /* A finger leg that was PRESENT and produced no index, WITH a reason. `cvhrIndexWave == null` alone
       is not enough — an old export predating #3220 carries a null and no reason, and that is
       indistinguishable from absence, so it stays absence rather than becoming a refusal with an empty
       explanation. */
    if (r.node === 'PpgDex' && s.site === 'finger' && s.cvhrIndexWave == null && s.cvhrWaveReason) {
      refusedWaves.push({ rec: r, node: r.node, reason: String(s.cvhrWaveReason) });
    }
    if (r.node === 'OxyDex') oxys.push({ rec: r, node: r.node });
    // any OTHER node carrying a cardiac CVHR index (ECGDex today) is a corroborator — NOT the finger leg
    if (r.node !== 'PpgDex' && s.cvhrIndex != null && isFinite(s.cvhrIndex) && s.cvhrIndex >= 0) {
      cands.push({ rec: r, node: r.node, cvhrIndex: +Number(s.cvhrIndex).toFixed(1), channel: r.node === 'ECGDex' ? 'cardiac CVHR (ECG R-R)' : 'CVHR', mark: _cvhrMark(s) });
    }
  });
  var _pair = _pickOverlappingPair(waves, oxys);
  var wave = _pair ? _pair.a : null;
  /* The refusal branch below needs its own pair: a refused finger leg still has to have been recorded
     beside a ring night for this block to speak about one. */
  var _refPair = wave ? null : _pickOverlappingPair(refusedWaves, oxys);
  var refusedWave = _refPair ? _refPair.a : null;
  var hasOxy = !!(_pair || _refPair);
  /* M2 — a corroborator must be a witness of the SAME night. This list took any other node's cardiac
     CVHR, on any night, so a gap of 9.6/h could be published across a week. The reference record is
     the chosen finger leg, or the refused one; with neither, nothing is compared anyway. */
  var _ref = wave ? wave.rec : refusedWave ? refusedWave.rec : null;
  var corroborators = [],
    corroboratorsExcluded = [];
  cands.forEach(function (c) {
    if (_ref && !_mayOverlap(_ref, c.rec)) corroboratorsExcluded.push({ node: c.node, cvhrIndex: c.cvhrIndex, reason: 'no-overlap' });
    else corroborators.push({ node: c.node, cvhrIndex: c.cvhrIndex, channel: c.channel, mark: c.mark });
  });
  /* ── AN ABSENT NODE IS NOT A REFUSED METRIC ──────────────────────────────────────────────────────
     `return null` used to answer both "no finger PpgDex this night" and "a finger PpgDex that could not
     compute an index", and the export attaches the block only when non-null — so a refusal vanished from
     the bus exactly as an absence does, and no consumer could tell them apart. §∅: the absence was right,
     the NAMED REASON was missing, one layer above #3220.
     Only the second case gains a shape. A night with no PpgDex leg still returns null and still omits the
     key, which is what keeps every fixture without a finger leg byte-identical — the property the suite
     pins, now split into two tests rather than weakened. The refusal needs the reason to BE one: a null
     index with nothing beside it is indistinguishable from the absence and is left as null. */
  if (!wave && refusedWave && hasOxy) {
    return {
      reference: 'waveform',
      source: 'finger PPI (PpgDex) — the O2Ring’s own single-channel pleth, whole-record Hayano CVHR',
      cvhrIndex: null,
      reason: refusedWave.reason,
      unit: 'events/h',
      tier: 'emerging',
      corroborators: corroborators.map(function (c) {
        return { node: c.node, channel: c.channel, cvhrIndex: c.cvhrIndex, gapPerH: null, agree: null, cvhrEventsOnCorrected: c.mark.cvhrEventsOnCorrected, cvhrEvents: c.mark.cvhrEvents };
      }),
      agreeThresholdPerH: CVHR_AGREE_PER_H,
      ahiPublished: false,
      ahiOwner: 'OxyDex.ahiEst',
      overlapVerified: _refPair ? _refPair.overlapVerified : null,
      overlapMin: _refPair ? _refPair.overlapMin : null,
      corroboratorsExcluded: corroboratorsExcluded.length ? corroboratorsExcluded : null,
      /* The corroborators are carried WITHOUT a gap: there is no finger reading to measure them against,
         and a gap computed from a missing reference would be the fabrication this block exists to avoid.
         `agree: null` says "not assessed", never "disagrees". */
      note:
        'Finger-PPI CVHR was NOT measured this night — ' +
        refusedWave.reason +
        '. No index is published and none is inferred' +
        (corroborators.length ? '; ' + corroborators.length + ' other CVHR source(s) were recorded but cannot be corroborated against a reference that does not exist. ' : '. ') +
        'No AHI is published here — the only AHI is OxyDex’s ahiEst (§3.1 owner decision b).'
    };
  }
  /* `_pair` carries both legs, so a non-null pair IS "a finger index beside a ring night" — the test
     `hasOxy` used to make on its own, over any night. */
  if (!_pair || !wave) return null;
  // agreement vs each corroborator (events/h). The finger PPI is the reference; we report the gap.
  var checked = corroborators.map(function (c) {
    var gap = +Math.abs(c.cvhrIndex - wave.cvhrIndex).toFixed(1);
    return {
      node: c.node,
      channel: c.channel,
      cvhrIndex: c.cvhrIndex,
      gapPerH: gap,
      agree: gap <= CVHR_AGREE_PER_H,
      cvhrEventsOnCorrected: c.mark.cvhrEventsOnCorrected,
      cvhrEvents: c.mark.cvhrEvents
    };
  });
  var anyAgree = checked.some(function (c) {
    return c.agree;
  });
  var anyDisagree = checked.some(function (c) {
    return !c.agree;
  });
  return {
    reference: 'waveform', // the finger PPI CVHR is the honest measure; the ring's 1 Hz pulse cannot yield one
    source: 'finger PPI (PpgDex) — the O2Ring’s own single-channel pleth, whole-record Hayano CVHR',
    cvhrIndex: wave.cvhrIndex,
    unit: 'events/h',
    tier: 'emerging', // NOT validated — owed a real-corpus PSG/PulseDex comparison, same standing as verifiedUnder
    corroborators: checked, // OTHER nodes' cardiac CVHR, each with the gap vs the finger leg (never averaged)
    /* M2 — the nodes this block REFUSED to corroborate against, each with its reason, so a dropped
       witness is visible rather than silent. `null` when every candidate was eligible; the list is
       computed on every night, so a null here says "none excluded", never "not checked". */
    corroboratorsExcluded: corroboratorsExcluded.length ? corroboratorsExcluded : null,
    overlapVerified: _pair.overlapVerified,
    overlapMin: _pair.overlapMin,
    agreeThresholdPerH: CVHR_AGREE_PER_H,
    // §3.1 (b): this fusion publishes NO AHI — the only AHI on the bus stays OxyDex's ahiEst.
    ahiPublished: false,
    ahiOwner: 'OxyDex.ahiEst',
    note:
      'Finger-PPI CVHR ' +
      wave.cvhrIndex +
      ' events/h (the O2Ring’s own pleth, Hayano — the ring’s 1 Hz pulse cannot resolve it) is published at emerging' +
      (checked.length
        ? '; corroborated against ' +
          checked
            .map(function (c) {
              return c.node + ' ' + c.cvhrIndex + '/h (' + (c.agree ? 'agrees, Δ' + c.gapPerH : 'DIVERGES, Δ' + c.gapPerH) + _cvhrMarkText(c) + ')';
            })
            .join(', ') +
          '. '
        : ' (no other CVHR source this night to corroborate against). ') +
      (checked.length ? (anyDisagree && !anyAgree ? 'Divergence reported, never averaged — trust the finger waveform. ' : anyAgree ? 'Agreement supports the reading. ' : '') : '') +
      'No AHI is published here — the only AHI is OxyDex’s ahiEst (§3.1 owner decision b).'
  };
}

/* INTEGRATOR-COMPARATORS A1 — THE COMPARISON OVER THE NIGHT.
   Every rate is read on a cell of 5 minutes, because that is the window of the two RSA nodes. A node
   with a finer series gives the median of its windows whose MIDDLE falls in the cell, and only when at
   least half of the windows that the cell can hold gave a rate. A cell under that share is null.
   A 5-minute node keeps its own windows, and the reference is read on those same windows, so no rate
   is interpolated. */
var RESP_CELL_MIN_SHARE = 0.5;
/* An hour of cells. Under it the limits of agreement rest on too few differences, so the bias, the
   limits and the mean absolute error are refused with a reason. The count is published either way. */
var RESP_PAIR_MIN = 12;
/* The two metrics share the cell and pair code. `key` names the value of a point, and `agg` folds the
   windows of a finer series into one cell. */
var RESP_SPEC = { key: 'brpm', agg: median };
var HR_SPEC = { key: 'bpm', agg: _meanOf };
function _rateCell(ser, startMs, spec) {
  var endMs = startMs + RESP_CELL_SEC * 1000,
    half = (ser.winSec * 1000) / 2,
    v = [];
  ser.pts.forEach(function (p) {
    var mid = p.tMs + half;
    if (p[spec.key] != null && mid >= startMs && mid < endMs) v.push(p[spec.key]);
  });
  if (!v.length || v.length < RESP_CELL_MIN_SHARE * (RESP_CELL_SEC / ser.epochSec)) return null;
  return +Number(spec.agg(v)).toFixed(2);
}
function _rateCells(ser, spec) {
  var cell = function (tMs, v) {
    var c = /** @type {any} */ ({ tMs: tMs });
    c[spec.key] = v;
    return c;
  };
  if (ser.winSec >= RESP_CELL_SEC)
    return ser.pts.map(function (p) {
      return cell(p.tMs, p[spec.key]);
    });
  var w = RESP_CELL_SEC * 1000,
    half = (ser.winSec * 1000) / 2,
    s = Math.floor((ser.pts[0].tMs + half) / w) * w,
    last = ser.pts[ser.pts.length - 1].tMs + half,
    out = [];
  for (; s <= last; s += w) out.push(cell(s, _rateCell(ser, s, spec)));
  return out;
}
/* One source over the night, as cells with their covered count. */
function _rateNight(node, rec, ser, spec) {
  var cells = _rateCells(ser, spec),
    ok = cells.filter(function (c) {
      return c[spec.key] != null;
    }).length;
  return { node: node, clock: _respClock(rec), n: ok, of: cells.length, coveredMin: ok * (RESP_CELL_SEC / 60), cells: cells };
}
/* Bias, 95 % limits of agreement and mean absolute error over the differences of a pair. Each one is null
   under the floor, with the reason beside it. */
function _pairStats(pts) {
  if (pts.length < RESP_PAIR_MIN) return { bias: null, loaLow: null, loaHigh: null, mae: null, reason: pts.length ? 'too-few-pairs' : 'no-common-window' };
  var sum = 0,
    abs = 0,
    ss = 0;
  pts.forEach(function (p) {
    sum += p.diff;
    abs += Math.abs(p.diff);
  });
  var m = sum / pts.length;
  pts.forEach(function (p) {
    ss += (p.diff - m) * (p.diff - m);
  });
  var sd = Math.sqrt(ss / (pts.length - 1));
  return { bias: +m.toFixed(2), loaLow: +(m - 1.96 * sd).toFixed(2), loaHigh: +(m + 1.96 * sd).toFixed(2), mae: +(abs / pts.length).toFixed(2), reason: null };
}
/* Which clock the record stands on in this fusion. `as-recorded` says that nobody measured or fitted an
   offset, so two nodes can stand minutes apart and a pair of cells can be two different moments. */
function _respClock(rec) {
  return rec.clockAlignmentApplied ? 'measured' : rec.clockSkewApplied ? 'fitted' : 'as-recorded';
}
function respirationNight(sources, refSrc) {
  var series = [],
    noSeries = [],
    pairs = [];
  sources.forEach(function (s) {
    var ser = s.rec.series && s.rec.series.resp;
    if (!ser) {
      noSeries.push({ node: s.node, reason: 'no-rate-series-in-export' });
      return;
    }
    series.push(_rateNight(s.node, s.rec, ser, RESP_SPEC));
  });
  var ref = refSrc && refSrc.rec.series ? refSrc.rec.series.resp : null;
  if (ref)
    series.forEach(function (s) {
      if (s.node === refSrc.node) return;
      var pts = [];
      s.cells.forEach(function (c) {
        if (c.brpm == null) return;
        var r = _rateCell(ref, c.tMs, RESP_SPEC);
        if (r != null) pts.push({ tMs: c.tMs, ref: r, diff: +(c.brpm - r).toFixed(2) });
      });
      var st = _pairStats(pts);
      pairs.push({ node: s.node, reference: refSrc.node, n: pts.length, biasBrpm: st.bias, loaLowBrpm: st.loaLow, loaHighBrpm: st.loaHigh, maeBrpm: st.mae, reason: st.reason, pts: pts });
    });
  return {
    cellSec: RESP_CELL_SEC,
    pairMin: RESP_PAIR_MIN,
    series: series,
    noSeries: noSeries,
    pairs: pairs,
    /* Null when a reference carries a series. The rows above then hold no comparison, and this says why. */
    pairsReason: ref ? null : refSrc ? 'reference-has-no-series' : 'no-reference'
  };
}

/* §3.4 — "N INDEPENDENT ESTIMATES" MUST BE N INDEPENDENT OBSERVERS, ON ONE NIGHT.
   This collected every rec carrying a respRateBrpm with only a `dateUnknown` filter and gated on
   `sources.length < 2`, and runFusion is called with the WHOLE loaded bus. Two ECGDex exports from two
   DIFFERENT NIGHTS were therefore fused into one "consensus" and published as
   "2 independent estimates (ECGDex + ECGDex) … agreement within the ±2 br/min chest-ACC validation
   band" — same device, same RSA method, no chest-ACC leg present, no temporal overlap. That is
   AUDIT-PROMPT class 11 (a consensus statistic over inputs that are not independent) in its purest
   form. The sibling `fusePeriodicBreathing` already implements both missing guards; this ports them:
     (a) fuse only within a TEMPORALLY OVERLAPPING group, and
     (b) collapse to ONE observer per node before the <2 check, so `n` counts DISTINCT sources. */
function fuseRespirationRate(recs) {
  var cand = [];
  recs.forEach(function (r) {
    if (r.dateUnknown || !r.summary) return;
    var v = r.summary.respRateBrpm;
    if (v == null || !isFinite(v) || v <= 0) return;
    cand.push({ rec: r, node: r.node, method: r.summary.respRateMethod || null, brpm: +Number(v).toFixed(1) });
  });
  if (cand.length < 2) return null;
  // (a) Largest mutually-overlapping group: seed on each candidate and keep everything that overlaps
  // it, then take the biggest. Cheap (n is a handful) and deterministic.
  var best = /** @type {any[]} */ (cand.slice(0, 1)); // seeded non-null: cand.length >= 2 here
  for (var i = 0; i < cand.length; i++) {
    var grp = [cand[i]];
    for (var j = 0; j < cand.length; j++) {
      if (j === i) continue;
      if (_mayOverlap(cand[i].rec, cand[j].rec)) grp.push(cand[j]);
    }
    if (!best || grp.length > best.length) best = grp;
  }
  // (b) One observer per node — a second export from the same device is not a second opinion.
  var seenNode = {},
    sources = [];
  best.forEach(function (c) {
    if (seenNode[c.node]) return;
    seenNode[c.node] = 1;
    // ID-2 A1: the record rides along, so the verification fold below reads every source's own
    // window. `srcOut` drops it again before the block publishes.
    sources.push({ node: c.node, method: c.method, brpm: c.brpm, rec: c.rec });
  });
  if (sources.length < 2) return null;
  /* (c) ONE OBSERVER PER MECHANISM IS NOT THE SAME AS ONE PER NODE
     (TCH-REFERENCE-VALIDATION R3). §3.4 above stopped two exports from the same DEVICE being sold as
     "2 independent estimates"; two different devices deriving respiration the SAME WAY is the same
     overclaim one level up. ECGDex and PpgDex both report `RSA (HF-peak of RR spectrum)` — respiratory
     sinus arrhythmia read off the interval series — so they are two looks at one mechanism, not two
     looks at respiration. When RSA is wrong (Cheyne-Stokes, a paced or irregular rhythm, a sub-HF
     respiratory rate) it is wrong on both, and their agreement is partly tautological.
     Only MotionDex's `chest-ACC (thoraco-abdominal)` is mechanically independent of the RSA pair —
     which also matters because the ±RR_AGREE_BRPM band quoted below is Ryser 2022's CHEST-ACC
     validation band, derived against an independent comparator.
     R3 asked for "refuse, or loudly flag". Flag: the consensus is still the best available number and
     suppressing it would lose information — what is withdrawn is the claim of independence. */
  var famOf = function (m) {
    var t = String(m || '').toLowerCase();
    if (/cpap-flow/.test(t)) return 'cpap-flow';
    if (/rsa|hf[- ]peak/.test(t)) return 'RSA';
    if (/acc|thoraco/.test(t)) return 'chest-ACC';
    return 'other';
  };
  var mechs = sources.map(function (s) {
    return famOf(s.method);
  });
  var uniqMech = mechs.filter(function (m, i) {
    return mechs.indexOf(m) === i;
  });
  var mechIndependent = uniqMech.length > 1;

  var vals = sources.map(function (s) {
    return s.brpm;
  });
  var mn = Math.min.apply(null, vals),
    mx = Math.max.apply(null, vals),
    md = median(vals);
  var spread = +(mx - mn).toFixed(1);
  var agree = spread <= RR_AGREE_BRPM;
  /* ∅ ID-2 A1 — THE FLAG FOLDS OVER EVERY SOURCE IT PRINTS FOR. It used to ask `_overlapVerified`
     about `best[0]` and `best[1]` alone, so two records answered for three: three files published
     `n: 3` beside `overlapVerified: true` while nobody had measured the third window. The flag also
     moved with load order, because `_mayOverlap` admits an unknown window, every seed then grows a
     group of the same size, and the first seed survives — so the same three files read `true` or
     `false` by array position. Folding over every PAIR of the sources removes both: the claim now
     covers exactly the set the block names, and the answer no longer depends on which record seeded
     the group. `windowUnknownSources` names the records whose own window nobody measured, because a
     reader of a `false` could not see WHICH source was never checked. */
  var ovPairs = 0,
    ovVerified = 0;
  for (var oi = 0; oi < sources.length; oi++) {
    for (var oj = oi + 1; oj < sources.length; oj++) {
      ovPairs++;
      if (_overlapVerified(sources[oi].rec, sources[oj].rec)) ovVerified++;
    }
  }
  var ovAllVerified = ovPairs > 0 && ovVerified === ovPairs;
  var windowUnknown = sources
    .filter(function (s) {
      return recWindow(s.rec) == null;
    })
    .map(function (s) {
      return s.node;
    });
  /* INTEGRATOR-COMPARATORS A1 — THE REFERENCE. Every other corner is a surrogate for breathing, and the
     PAP device measures the airflow. When its rate is one of the sources, the block names it and gives
     each surrogate its difference from it. The consensus does not move: a reference on the same night
     says which corner is off, and a median that switched its rule by night would not compare. Without a
     PAP rate the reference is null, and no source carries a difference (∅: never a 0). */
  var refSrc =
    sources.filter(function (s) {
      return famOf(s.method) === 'cpap-flow';
    })[0] || null;
  /* ∅ A NODE THAT COULD HAVE ANSWERED AND DID NOT IS NAMED, with the reason its own export gives. Only
     a record that may share the time of a source counts, so another night is never listed here. */
  var absentSources = [];
  recs.forEach(function (r) {
    if (!RESP_RATE_NODES[r.node] || seenNode[r.node] || r.dateUnknown) return;
    var beside = sources.some(function (s) {
      return _mayOverlap(r, s.rec);
    });
    if (!beside) return;
    seenNode[r.node] = 1;
    absentSources.push({ node: r.node, reason: (r.summary && r.summary.respRateReason) || 'no-resp-rate-in-export' });
  });
  var srcOut = sources.map(function (s) {
    var o = /** @type {any} */ ({ node: s.node, method: s.method, brpm: s.brpm });
    if (refSrc && s !== refSrc) o.vsReferenceBrpm = +(s.brpm - refSrc.brpm).toFixed(1);
    return o;
  });
  return {
    sources: srcOut,
    n: srcOut.length,
    reference: refSrc ? { node: refSrc.node, method: refSrc.method, brpm: refSrc.brpm } : null,
    absentSources: absentSources,
    // INTEGRATOR-COMPARATORS A1 — the same sources over the night, and each one against the reference.
    night: respirationNight(sources, refSrc),
    // §3.4 — n is DISTINCT observers on one overlapping group; false ⇒ a window was unknown, so the
    // simultaneity is unverified rather than proven.
    overlapVerified: ovAllVerified,
    /* ID-2 A1 — the named cause behind a `false`, and `[]` when every window is known. The flag says
       the simultaneity is unverified; this says whose window left it that way. */
    windowUnknownSources: windowUnknown,
    overlapPairsVerified: ovVerified,
    overlapPairs: ovPairs,
    consensusBrpm: +Number(md).toFixed(1),
    minBrpm: mn,
    maxBrpm: mx,
    spreadBrpm: spread,
    agree: agree,
    agreeThresholdBrpm: RR_AGREE_BRPM,
    // R3: the mechanism behind each estimate, and whether the set spans more than one.
    mechanisms: mechs,
    mechanismsIndependent: mechIndependent,
    note:
      sources.length +
      (mechIndependent ? ' independent estimates (' : ' estimates sharing ONE mechanism (' + uniqMech.join('/') + ') (') +
      sources
        .map(function (s) {
          return s.node;
        })
        .join(' + ') +
      '); spread ' +
      spread +
      ' br/min — ' +
      (agree
        ? 'agreement within the ±' + RR_AGREE_BRPM + ' br/min chest-ACC validation band (Ryser 2022).'
        : 'DISAGREEMENT beyond the ±' + RR_AGREE_BRPM + ' br/min band; treat the consensus as provisional.') +
      (mechIndependent
        ? ''
        : ' ⚠ Not independent looks at respiration: every corner is ' +
          uniqMech.join('/') +
          ', so a mechanism-level failure (Cheyne-Stokes, irregular rhythm, a sub-HF rate) moves them together and the agreement above is partly tautological. The ±' +
          RR_AGREE_BRPM +
          " br/min band is Ryser 2022's CHEST-ACC band, derived against an independent comparator.") +
      /* ID-2 A1 — the prose rode the same block as the flag and said nothing about an unverified
         window, so a reader who checked only the sentence read "3 independent estimates" over a
         record whose simultaneity nobody measured. The sentence now names them. */
      (ovAllVerified
        ? ''
        : ' \u26a0 The simultaneity of these estimates is UNVERIFIED: ' +
          (windowUnknown.length ? windowUnknown.join(' + ') + ' declare no window' : 'a window pair could not be verified') +
          ', so ' +
          ovVerified +
          ' of ' +
          ovPairs +
          ' source pairs are proven to overlap. They may describe different stretches of the night.')
  };
}

/* INTEGRATOR-COMPARATORS A3 — one row for each ECG record. No reference: the firmware runs its own
   detector on the same lead, so a small difference is agreement and not accuracy. */
/* INTEGRATOR-COMPARATORS A4 — CLASS AGAINST CLASS, over 5-minute windows. The windows start where the windows of
   ECGDex start, because that node publishes 5-minute epochs and a shorter epoch fits any grid. A window of a
   30 s source holds the class of more than half of its epochs, and otherwise null with a reason. */
var CLS_CELL_MS = 300000;
function _clsCells(ser, phaseMs, classOf) {
  var need = CLS_CELL_MS / (ser.epochSec * 1000),
    by = /** @type {Record<string, any>} */ ({});
  ser.pts.forEach(function (p) {
    // A 5-minute epoch that a clock shift moved goes to the window that it covers most.
    var k = need > 1 ? Math.floor((p.tMs - phaseMs) / CLS_CELL_MS) : Math.round((p.tMs - phaseMs) / CLS_CELL_MS),
      c = by[k] || (by[k] = { n: {}, why: {} }),
      v = p.cls == null ? null : classOf(p.cls);
    if (v != null)
      c.n[v] = (c.n[v] || 0) + 1; // absence-ok: a tally of epochs per class
    else c.why[p.reason || 'no-reason'] = (c.why[p.reason || 'no-reason'] || 0) + 1; // absence-ok: a tally of refusals
  });
  var top = function (o) {
    return Object.keys(o).sort(function (a, b) {
      return o[b] - o[a];
    })[0];
  };
  return Object.keys(by)
    .map(Number)
    .sort(function (a, b) {
      return a - b;
    })
    .map(function (k) {
      var c = by[k],
        t = top(c.n);
      var ok = t != null && c.n[t] > need / 2;
      return { k: k, tMs: phaseMs + k * CLS_CELL_MS, cls: ok ? t : null, reason: ok ? null : top(c.why) || 'no-class-in-most-of-the-window' };
    });
}
/* Agreement beyond chance (Cohen's kappa) stands beside the plain share. A night is mostly sleep, so two sources
   that both say "asleep" all night agree often and show nothing. Kappa refuses when either source names one class.
   Below 48 shared windows (4 h) it stands with a flag, and the card says "few windows". Two made-up sources, each correct in 90 % of the windows of a night
   with 10 % wake, have a true kappa of 0.39. From 12 windows, 5 % to 95 % of the draws lie between -0.14 and 1.00, and
   from 48 windows between 0.08 and 0.65 (review of A4, 20,000 draws for each count). The share keeps the floor of 12. */
var CLS_KAPPA_FEW = 48;
function _clsPair(a, b) {
  var byK = {},
    n = 0,
    same = 0,
    ca = {},
    cb = {},
    table = {};
  b.forEach(function (c) {
    if (c.cls != null) byK[c.k] = c.cls;
  });
  a.forEach(function (c) {
    var y = byK[c.k];
    if (c.cls == null || y == null) return;
    n++;
    if (c.cls === y) same++;
    ca[c.cls] = (ca[c.cls] || 0) + 1; // absence-ok: a tally
    cb[y] = (cb[y] || 0) + 1; // absence-ok: a tally
    table[c.cls + '|' + y] = (table[c.cls + '|' + y] || 0) + 1; // absence-ok: a tally
  });
  var few = n < RESP_PAIR_MIN,
    one = Object.keys(ca).length < 2 || Object.keys(cb).length < 2,
    pe = 0;
  Object.keys(ca).forEach(function (c) {
    if (cb[c]) pe += (ca[c] / n) * (cb[c] / n);
  });
  return {
    n: n,
    agreePct: few ? null : +((100 * same) / n).toFixed(1),
    reason: few ? 'too-few-windows' : null,
    kappa: few || one ? null : +((same / n - pe) / (1 - pe)).toFixed(2),
    kappaReason: few ? 'too-few-windows' : one ? 'one-class-only' : null,
    kappaFew: few || one ? null : n < CLS_KAPPA_FEW,
    table: Object.keys(table).map(function (key) {
      var p = key.split('|');
      return { a: p[0], b: p[1], n: table[key] };
    })
  };
}
/* The records of one night: the largest set that overlaps one seed, as `fuseHeartRate` takes it. */
function _oneNight(cand) {
  var best = /** @type {any[]} */ ([]);
  cand.forEach(function (seed) {
    var grp = cand.filter(function (r) {
      return r === seed || _mayOverlap(seed, r);
    });
    if (grp.length > best.length) best = grp;
  });
  return best;
}
function _clsSources(recs, spec) {
  var has = function (r, key) {
    return !r.dateUnknown && r.series && r.series[key];
  };
  var night = _oneNight(
    recs.filter(function (r) {
      return spec.some(function (s) {
        return r.node === s.node && has(r, s.key);
      });
    })
  );
  var src = /** @type {any[]} */ ([]),
    absent = /** @type {any[]} */ ([]);
  spec.forEach(function (s) {
    var rec = night.filter(function (r) {
      return r.node === s.node && has(r, s.key);
    })[0];
    if (rec) {
      src.push({ id: s.id, node: s.node, rec: rec, ser: rec.series[s.key] });
      return;
    }
    // ∅ An absent source keeps its name. The reason is that of its own record, or that no record is loaded.
    var other = recs.filter(function (r) {
      return r.node === s.node;
    })[0];
    var why = other && other.summary && other.summary.stageSeriesReasons && other.summary.stageSeriesReasons[s.key];
    absent.push({ id: s.id, node: s.node, reason: !other ? 'node-not-loaded' : other.dateUnknown ? 'no-date' : has(other, s.key) ? 'another-night' : why || 'no-series-in-export' });
  });
  var ecg = src.filter(function (s) {
    return s.node === 'ECGDex';
  })[0];
  var phase = ecg ? ((ecg.ser.pts[0].tMs % CLS_CELL_MS) + CLS_CELL_MS) % CLS_CELL_MS : 0;
  src.forEach(function (s) {
    s.phase = phase;
  });
  return { src: src, absent: absent };
}
function _clsShares(cells) {
  var n = {},
    tot = 0;
  cells.forEach(function (c) {
    if (c.cls == null) return;
    tot++;
    n[c.cls] = (n[c.cls] || 0) + 1; // absence-ok: a tally
  });
  return { windows: cells.length, scored: tot, counts: n };
}
function _clsPairs(src, key) {
  var out = /** @type {any[]} */ ([]);
  src.forEach(function (a, i) {
    src.slice(i + 1).forEach(function (b) {
      if (!a[key] || !b[key]) return;
      out.push(Object.assign({ a: a.id, b: b.id, overlapVerified: _overlapVerified(a.rec, b.rec) }, _clsPair(a[key], b[key])));
    });
  });
  return out;
}
var SLEEP_SOURCES = [
  { id: 'ecg-network', node: 'ECGDex', key: 'stage' },
  { id: 'eeg-network', node: 'EEGDex', key: 'stage' },
  { id: 'ring', node: 'OxyDex', key: 'stage' },
  { id: 'chest-motion', node: 'ECGDex', key: 'motionVote' }
];
function _sleepOrWake(c) {
  return c === 'wake' ? 'wake' : 'sleep';
}
function compareSleepSources(recs) {
  var g = _clsSources(recs || [], SLEEP_SOURCES);
  if (!g.src.length) return null;
  g.src.forEach(function (s) {
    s.two = _clsCells(s.ser, s.phase, _sleepOrWake);
    // Only the two networks name REM, so only they meet on three classes.
    s.three =
      s.id === 'ecg-network' || s.id === 'eeg-network'
        ? _clsCells(s.ser, s.phase, function (c) {
            return c;
          })
        : null;
  });
  /* The windows that every present source scored, and the share of them where all sources say the same. The chest
     motion vote stays out: it ranks the windows of one night (accMotionVote in ecgdex-dsp.js), so its count of wake
     windows is not time awake, and it would set a ceiling on this share. Its pairs stay. */
  var states = g.src.filter(function (s) {
    return s.id !== 'chest-motion';
  });
  var seen = {};
  states.forEach(function (s) {
    s.two.forEach(function (c) {
      if (c.cls != null) (seen[c.k] = seen[c.k] || []).push(c.cls);
    });
  });
  var full = Object.keys(seen).filter(function (k) {
      return seen[k].length === states.length;
    }),
    one = full.filter(function (k) {
      return seen[k].every(function (c) {
        return c === seen[k][0];
      });
    }),
    enough = states.length > 1 && full.length >= RESP_PAIR_MIN;
  return {
    cellSec: CLS_CELL_MS / 1000,
    pairMin: RESP_PAIR_MIN,
    sources: g.src.map(function (s) {
      return Object.assign({ id: s.id, node: s.node, cells: s.two }, _clsShares(s.two));
    }),
    absentSources: g.absent,
    pairs: _clsPairs(g.src, 'two'),
    stagePairs: _clsPairs(g.src, 'three'),
    together: {
      sources: states.length,
      ids: states.map(function (s) {
        return s.id;
      }),
      n: full.length,
      same: one.length,
      pct: enough ? +((100 * one.length) / full.length).toFixed(1) : null,
      reason: enough ? null : states.length > 1 ? 'too-few-windows' : 'one-source'
    }
  };
}
var POSTURE_SOURCES = [
  { id: 'ecg-posture', node: 'ECGDex', key: 'posture' },
  { id: 'motion-posture', node: 'MotionDex', key: 'posture' }
];
function comparePosture(recs) {
  var g = _clsSources(recs || [], POSTURE_SOURCES);
  if (!g.src.length) return null;
  g.src.forEach(function (s) {
    s.cells = _clsCells(s.ser, s.phase, function (c) {
      return c;
    });
  });
  return {
    cellSec: CLS_CELL_MS / 1000,
    pairMin: RESP_PAIR_MIN,
    sources: g.src.map(function (s) {
      return Object.assign({ id: s.id, node: s.node, stream: s.ser.stream || null, cells: s.cells }, _clsShares(s.cells));
    }),
    absentSources: g.absent,
    /* ∅ With an old file the pair can compare back and front only, and that share looks too good. So it gives none. */
    pairs: _clsPairs(g.src, 'cells').map(function (p) {
      var old = g.src.some(function (s) {
        return s.ser.oldAxis && (s.id === p.a || s.id === p.b);
      });
      return old ? Object.assign(p, { agreePct: null, reason: 'old-axis-rule', kappa: null, kappaReason: 'old-axis-rule', kappaFew: null }) : p;
    })
  };
}

function compareBeatIntervals(recs) {
  var rows = (recs || [])
    .filter(function (r) {
      return r && r.node === 'ECGDex';
    })
    .map(function (r) {
      var sum = r.summary || {},
        ser = (r.series && r.series.beatDiff) || null,
        pts = ser ? ser.pts : [];
      var of = function (key) {
        return pts
          .map(function (p) {
            return p[key];
          })
          .filter(function (v) {
            return v != null;
          });
      };
      var abs = of('absMs'),
        diff = of('diffMs'),
        wrong = of('wrongAbsMs');
      var refused = /** @type {Record<string, number>} */ ({});
      pts.forEach(function (p) {
        if (p.absMs != null) return;
        var why = p.reason || 'no-reason';
        refused[why] = (refused[why] || 0) + 1; // absence-ok: a tally of refusals
      });
      if (ser && ser.undated) refused['no-dated-interval-window'] = ser.undated;
      // The record takes the reason of its windows only when they all give the same one.
      var whys = Object.keys(refused);
      var noValue = sum.beatDiffReason || (whys.length === 1 ? whys[0] : whys.length ? 'windows-refused-for-different-reasons' : 'no-reason');
      return {
        node: r.node,
        startMs: r.dateUnknown || r.t0Ms == null ? null : r.t0Ms,
        night: sum.beatIntervals || null,
        reason: abs.length ? null : noValue,
        windows: pts.length + (ser && ser.undated ? ser.undated : 0),
        scored: abs.length,
        refused: refused,
        medianDiffMs: diff.length ? +median(diff).toFixed(2) : null,
        medianAbsMs: abs.length ? +median(abs).toFixed(2) : null,
        worstAbsMs: abs.length ? _maxOf(abs) : null,
        // the same fit against other beats, with the count of windows that could give it
        wrongAbsMs: wrong.length ? +median(wrong).toFixed(2) : null,
        nWrong: wrong.length,
        cellSec: ser ? ser.epochSec : null,
        cells: pts
      };
    });
  return rows.length ? { records: rows } : null;
}

/* INTEGRATOR-COMPARATORS A2 — THE HEART RATE, SOURCE BY SOURCE. No source here is a reference: each one
   measures its own beats or pulses. So every pair is compared, and no source is called right. Four nodes at
   most, one record for each node, inside the largest group of records that may share a night (the rule of
   `fuseRespirationRate`). `n` counts the sources.
   A finer series is read on the windows of the coarser one, so its clock phase costs nothing. Two 5-minute
   nodes start their windows with their own records, so a window pairs with the nearest one, at most half a
   window away (`maxShiftSec` holds the largest shift used). Two different statistics of the same beats can
   differ by about 0.3 bpm with no fault in either sensor, and `sameStat: false` says that they do. */
var HR_NODE_ORDER = ['ECGDex', 'PpgDex', 'OxyDex', 'CPAPDex'];
function _hrPairPts(a, b, spec) {
  spec = spec || HR_SPEC;
  var out = [],
    maxShift = 0,
    half = (RESP_CELL_SEC * 1000) / 2,
    // The windows come from the coarser series. With two fine series they are the cells of `a`.
    bLeads = b.ser.winSec >= RESP_CELL_SEC && a.ser.winSec < RESP_CELL_SEC,
    lead = bLeads ? b : a,
    other = bLeads ? a : b,
    bothCoarse = a.ser.winSec >= RESP_CELL_SEC && b.ser.winSec >= RESP_CELL_SEC;
  lead.night.cells.forEach(function (c) {
    var cv = c[spec.key];
    if (cv == null) return;
    var v = null;
    if (!bothCoarse) v = other.at ? other.at(c.tMs) : _rateCell(other.ser, c.tMs, spec);
    else {
      // The half-open band gives each window of `other` to one window of `lead` at most.
      var hit = other.night.cells.filter(function (o) {
        return o.tMs - c.tMs > -half && o.tMs - c.tMs <= half;
      })[0];
      if (hit && hit[spec.key] != null) {
        v = hit[spec.key];
        maxShift = Math.max(maxShift, Math.abs(hit.tMs - c.tMs));
      }
    }
    if (v == null) return;
    var va = bLeads ? v : cv,
      vb = bLeads ? cv : v;
    out.push({ tMs: c.tMs, ref: vb, diff: +(va - vb).toFixed(2) });
  });
  return { pts: out, maxShiftSec: Math.round(maxShift / 1000) };
}
/* CLOCK-SHIFT VETO — A RATE THAT THE EVENT FIT NEVER READ TESTS ITS SHIFT. `detectClockSkew` fits an offset on
   event times alone. On nights where two heart rates agreed at no shift, that fit moved a correct ring by
   minutes. So the heart rate decides, and CPAPDex, which has no heart rate on most nights, uses the breathing
   rate. Every number here was fixed before the first run. */
var SHIFT_MIN_WINDOWS = 12;
var SHIFT_R_STEP = 0.1;
var SHIFT_R_FLOOR = 0.5;
var SHIFT_STEP_SEC = 300;
var SHIFT_SEARCH_SEC = 7200;
function _movedSeries(ser, shiftMs) {
  return Object.assign({}, ser, {
    pts: ser.pts.map(function (p) {
      return Object.assign({}, p, { tMs: p.tMs + shiftMs });
    })
  });
}
/* A series with its cells made one time. `at` keeps each cell that it reads, so a second read costs nothing. */
function _rateLeg(ser, spec) {
  var kept = /** @type {any} */ ({});
  return {
    ser: ser,
    night: { cells: _rateCells(ser, spec) },
    at: function (tMs) {
      if (!Object.prototype.hasOwnProperty.call(kept, tMs)) kept[tMs] = _rateCell(ser, tMs, spec);
      return kept[tMs];
    }
  };
}
/* The same leg on a moved clock. It moves the cells and not the points, so `shiftMs` must be a multiple of one
   cell: the grid of the cells is then the same grid. `_movedSeries` serves each other shift. */
function _movedLeg(leg, shiftMs) {
  return {
    ser: leg.ser,
    night: {
      cells: leg.night.cells.map(function (c) {
        return Object.assign({}, c, { tMs: c.tMs + shiftMs });
      })
    },
    at: function (tMs) {
      return leg.at(tMs - shiftMs);
    }
  };
}
function _rateCorr(serA, serB, spec) {
  return _legCorr(_rateLeg(serA, spec), _rateLeg(serB, spec), spec);
}
function _legCorr(legA, legB, spec) {
  var pts = _hrPairPts(legA, legB, spec).pts,
    n = pts.length;
  if (n < SHIFT_MIN_WINDOWS) return { n: n, r: null };
  var ma = 0,
    mb = 0;
  pts.forEach(function (p) {
    ma += (p.ref + p.diff) / n;
    mb += p.ref / n;
  });
  var sab = 0,
    saa = 0,
    sbb = 0;
  pts.forEach(function (p) {
    var a = p.ref + p.diff - ma,
      b = p.ref - mb;
    sab += a * b;
    saa += a * a;
    sbb += b * b;
  });
  // A flat series has no correlation. It is null, not 0.
  return { n: n, r: saa > 1e-9 && sbb > 1e-9 ? sab / Math.sqrt(saa * sbb) : null };
}
/* The shift that the rate itself likes best, in steps of one window. "Better than no shift" is not "right": a
   wrong shift of 54 min also improves a clock that is 40 min wrong. The true best can lie outside the steps that
   have a reading. The range ends at 120 min, and two records with a short overlap end it before that. So `edge`
   is true when a step beside the best has no reading, and it says that the search found no answer. A step with
   fewer than `minWindows` shared windows has no reading. */
function _ownBestShift(serA, serB, spec) {
  return _legBestShift(_rateLeg(serA, spec), _rateLeg(serB, spec), spec, SHIFT_MIN_WINDOWS);
}
function _legBestShift(legA, legB, spec, minWindows) {
  var best = /** @type {any} */ (null),
    read = /** @type {any} */ ({});
  for (var s = -SHIFT_SEARCH_SEC; s <= SHIFT_SEARCH_SEC; s += SHIFT_STEP_SEC) {
    var c = _legCorr(_movedLeg(legA, s * 1000), legB, spec),
      r = c.r;
    if (r == null || c.n < minWindows) continue;
    read[s] = true;
    if (!best || r > best.r || (r === best.r && Math.abs(s) < Math.abs(best.sec))) best = { sec: s, r: r };
  }
  return best ? { sec: best.sec, edge: !read[best.sec - SHIFT_STEP_SEC] || !read[best.sec + SHIFT_STEP_SEC] } : null;
}
/* The host read the clock of this record, so a comparison of signals does not move it. */
function _hasReadback(r) {
  return !!r && r.rtcResetSuspect !== true && r.rtcOffsetS != null && isFinite(r.rtcOffsetS);
}
/* Record `ri` against each partner record, before and after `offsetSec`. `skip` holds, by index, the records that
   have a proposed shift of their own, because two moving clocks cannot test each other. A partner with a clock
   reset or a recorded seam cannot judge either: `detectClockSkew` leaves the same records out of the fit. */
function testClockShift(recs, ri, offsetSec, skip) {
  var tests = /** @type {any[]} */ ([]);
  var usable = function (r) {
    return r && !r.dateUnknown && r.series;
  };
  [recs[ri]].forEach(function (r) {
    if (!usable(r) || _hasReadback(r)) return; // a read record does not move, so it tests no move
    recs.forEach(function (o, oi) {
      if (!usable(o) || o.node === r.node || (skip && skip[oi]) || o.rtcResetSuspect === true || _recHasRecordedSeam(o)) return;
      [
        { key: 'hr', spec: HR_SPEC },
        { key: 'resp', spec: RESP_SPEC }
      ].forEach(function (k) {
        var a = r.series[k.key],
          b = o.series[k.key];
        // The breathing rate speaks only for a node that has no heart rate.
        if (!a || !b || !a.pts || !b.pts || !a.pts.length || !b.pts.length || (k.key === 'resp' && r.series.hr)) return;
        var c0 = _rateCorr(a, b, k.spec),
          c1 = _rateCorr(_movedSeries(a, offsetSec * 1000), b, k.spec);
        if (c0.r == null || c1.r == null) return;
        var gain = c1.r - c0.r,
          says = 'cannot-tell',
          own = _ownBestShift(a, b, k.spec);
        if (-gain >= SHIFT_R_STEP && c0.r >= SHIFT_R_FLOOR) says = 'contradicts';
        else if (gain >= SHIFT_R_STEP && c1.r >= SHIFT_R_FLOOR && own && !own.edge) says = Math.abs(own.sec - offsetSec) <= SHIFT_STEP_SEC ? 'confirms' : 'finds-another-shift';
        tests.push({
          partner: o.node,
          rate: k.key === 'hr' ? 'heart' : 'breathing',
          windowsBefore: c0.n,
          windowsAfter: c1.n,
          rBefore: +c0.r.toFixed(2),
          rAfter: +c1.r.toFixed(2),
          ownBestSec: own ? own.sec : null,
          says: says
        });
      });
    });
  });
  var said = function (w) {
    return tests.filter(function (t) {
      return t.says === w;
    });
  };
  var heart = function (list) {
    return list.some(function (t) {
      return t.rate === 'heart';
    })
      ? 'heart-rate-'
      : 'breathing-rate-';
  };
  var no = said('contradicts'),
    other = said('finds-another-shift'),
    reason = null;
  if (no.length) reason = heart(no) + 'contradicts-the-shift';
  else if (!tests.length) reason = 'nothing-can-test-the-shift';
  // A best shift of 0 is also within one window of a small shift, so the rate cannot judge one.
  else if (Math.abs(offsetSec) <= SHIFT_STEP_SEC) reason = heart(tests) + 'cannot-tell';
  else if (other.length) reason = heart(other) + 'finds-another-shift';
  else if (!said('confirms').length) reason = heart(tests) + 'cannot-tell';
  return { confirmed: reason === null, contradicted: no.length > 0, reason: reason, tests: tests };
}
/* CLOCK-SHIFT SEARCH — THE EVENT FIT IS SILENT ON MOST CLOCK ERRORS. It made no proposal for most planted shifts of
   40 min, and a clock error then stayed in the fusion with no warning. So each pair of heart rates is searched
   too, with the limits of the veto on the correlation. A finding here MOVES NOTHING: it is one statistic of two
   series, and a pair cannot say which of its two clocks is wrong.
   A clock error belongs to a FILE, because a device can lose its clock between two sessions. So each pair of
   records has its own row, and a long file cannot hide a short one.
   `node` is named when the record disagrees by one shift with each other node, and those nodes agree with each
   other at no shift. It is also named when it disagrees with a record whose clock the box measured: the fusion moved
   that record before this search (`clockAlignmentApplied`), so it is a partner and not the suspect. The mark is on
   the record, because a second file of the same node can have no measurement. When two nodes or more disagree with
   the measured clock by one shift, two late devices and one wrong measurement look the same. The finding then
   names no culprit: `node` is null, and `offsetSec` is the shift of the first node in `nodes`. `skip` holds, by
   index, the records with a proposed shift, which the veto tests.
   The search reads the heart rate only. A CPAP with no heart rate gets no search. */
var SHIFT_SEARCH_MIN_WINDOWS = 48;
/* 48 windows is 4 h. The search takes the best of 49 steps, and the veto tests one shift, so the 12 windows of the
   veto are too few here. The number is our own choice from a model of two made-up heart rates with no clock error,
   not from a night, and it came after the one run of the search on nights. It can only remove a finding. A pair
   under it has no answer, which is not "the clock is correct". */
function searchClockShifts(recs, skip) {
  var usable = (recs || [])
    .filter(function (r, ri) {
      return r && !r.dateUnknown && r.series && r.series.hr && r.series.hr.pts && r.series.hr.pts.length && !(skip && skip[ri]);
    })
    .map(function (r) {
      return { rec: r, node: r.node, file: r.file || null, measured: !!r.clockAlignmentApplied || _hasReadback(r), leg: _rateLeg(r.series.hr, HR_SPEC) };
    });
  var rows = /** @type {any[]} */ ([]),
    twoNodes = false;
  usable.forEach(function (a, i) {
    usable.slice(i + 1).forEach(function (b) {
      if (a.node === b.node) return;
      twoNodes = true;
      var x = a.node < b.node ? a : b,
        y = x === a ? b : a,
        c0 = _legCorr(x.leg, y.leg, HR_SPEC);
      // Two records with no window in common are two nights, not a pair.
      if (!c0.n) return;
      var out = /** @type {any} */ ({
        nodes: [x.node, y.node],
        files: [x.file, y.file],
        offsetSec: null,
        windowsBefore: c0.n,
        windowsAfter: null,
        rBefore: c0.r == null ? null : +c0.r.toFixed(2),
        rAfter: null,
        edge: false,
        shifted: false,
        reason: null
      });
      rows.push({ x: x, y: y, out: out });
      if (c0.n < SHIFT_SEARCH_MIN_WINDOWS) {
        out.reason = 'overlap-too-short-to-search';
        return;
      }
      var own = _legBestShift(x.leg, y.leg, HR_SPEC, SHIFT_SEARCH_MIN_WINDOWS),
        c1 = own ? _legCorr(_movedLeg(x.leg, own.sec * 1000), y.leg, HR_SPEC) : null;
      if (c0.r == null || !own || !c1 || c1.r == null) {
        out.reason = 'a-heart-rate-is-flat';
        return;
      }
      out.offsetSec = own.sec;
      out.windowsAfter = c1.n;
      out.rAfter = +c1.r.toFixed(2);
      out.edge = own.edge;
      out.shifted = !own.edge && Math.abs(own.sec) > SHIFT_STEP_SEC && c1.r >= SHIFT_R_FLOOR && c1.r - c0.r >= SHIFT_R_STEP;
    });
  });
  var pairs = rows.map(function (w) {
    return w.out;
  });
  var read = rows.filter(function (w) {
    return w.out.reason === null;
  });
  if (!read.length) {
    var why0 = twoNodes ? 'no-common-window' : 'no-two-heart-rates-to-compare';
    if (pairs.length)
      why0 = pairs.every(function (p) {
        return p.reason === pairs[0].reason;
      })
        ? pairs[0].reason
        : 'no-pair-could-be-searched';
    return { findings: [], pairs: pairs, reason: why0 };
  }
  var nodes = /** @type {any[]} */ ([]);
  read.forEach(function (w) {
    w.out.nodes.forEach(function (n) {
      if (nodes.indexOf(n) < 0) nodes.push(n);
    });
  });
  // The shift that corrects `u`, and the record on the other side of the row.
  var shiftOf = function (w, u) {
    return w.x === u ? w.out.offsetSec : -w.out.offsetSec;
  };
  var otherOf = function (w, u) {
    return w.x === u ? w.y : w.x;
  };
  var oneShift = function (list, u) {
    var off = list.map(function (w) {
      return shiftOf(w, u);
    });
    return (
      list.every(function (w) {
        return w.out.shifted;
      }) && _maxOf(off) - _minOf(off) <= SHIFT_STEP_SEC
    );
  };
  // The rows that name `u` as the wrong clock, or null.
  var against = function (u) {
    if (u.measured) return null;
    var mine = read.filter(function (w) {
      return w.x === u || w.y === u;
    });
    var fixed = mine.filter(function (w) {
      return otherOf(w, u).measured;
    });
    if (fixed.length) return oneShift(fixed, u) ? fixed : null;
    // A node with no window in common with `u` has no evidence for or against this file.
    var others = nodes.filter(function (n) {
      return (
        n !== u.node &&
        rows.some(function (w) {
          return (w.x === u || w.y === u) && otherOf(w, u).node === n;
        })
      );
    });
    var partners = mine.map(function (w) {
      return otherOf(w, u);
    });
    if (others.length < 2 || !oneShift(mine, u)) return null;
    var rest = read.filter(function (w) {
      return partners.indexOf(w.x) >= 0 && partners.indexOf(w.y) >= 0;
    });
    // Each two of the other nodes need a reading of their own, and each reading must agree at no shift. A node with
    // too few windows against `u` is not a partner, so it fails here too.
    var agree = others.every(function (p, i) {
      return others.slice(i + 1).every(function (q) {
        return rest.some(function (w) {
          return w.out.nodes.indexOf(p) >= 0 && w.out.nodes.indexOf(q) >= 0;
        });
      });
    });
    return agree &&
      rest.every(function (w) {
        return !w.out.shifted && w.out.rBefore >= SHIFT_R_FLOOR;
      })
      ? mine
      : null;
  };
  var findings = /** @type {any[]} */ ([]),
    named = /** @type {any[]} */ ([]);
  // Two files with one shift are one clock error, so they share a finding.
  var add = function (f) {
    var same = findings.filter(function (g) {
      return g.node === f.node && g.nodes.join('|') === f.nodes.join('|') && Math.abs(g.offsetSec - f.offsetSec) <= SHIFT_STEP_SEC;
    })[0];
    if (!same) findings.push(f);
    else
      f.files.forEach(function (n) {
        if (same.files.indexOf(n) < 0) same.files.push(n);
      });
  };
  var suspects = usable
    .map(function (u) {
      var why = /** @type {any} */ (against(u));
      if (!why) return null;
      // The pair with the best agreement gives the size.
      var top = why.slice().sort(function (p, q) {
        return q.out.rAfter - p.out.rAfter;
      })[0];
      var by = why
        .map(function (w) {
          return otherOf(w, u);
        })
        .filter(function (o) {
          return o.measured;
        });
      return { u: u, why: why, sec: shiftOf(top, u), by: by };
    })
    .filter(Boolean);
  // Records of two nodes that disagree with one measured clock by one shift, and not with each other.
  var sameSide = function (p, q) {
    return (
      Math.abs(p.sec - q.sec) <= SHIFT_STEP_SEC &&
      p.by.some(function (o) {
        return q.by.indexOf(o) >= 0;
      }) &&
      !read.some(function (w) {
        return w.out.shifted && ((w.x === p.u && w.y === q.u) || (w.x === q.u && w.y === p.u));
      })
    );
  };
  suspects.forEach(function (sus) {
    var u = sus.u,
      why = sus.why;
    if (named.indexOf(u) >= 0) return;
    named.push(u);
    var side = suspects.filter(function (q) {
      return q === sus || sameSide(sus, q);
    });
    if (
      side.some(function (q) {
        return q.u.node !== u.node;
      })
    ) {
      var tied = /** @type {any} */ ({ node: null, nodes: [], files: [], offsetSec: -sus.sec });
      sus.by
        .concat(
          side.map(function (q) {
            return q.u;
          })
        )
        .forEach(function (o) {
          if (tied.nodes.indexOf(o.node) < 0) tied.nodes.push(o.node);
          if (tied.files.indexOf(o.file) < 0) tied.files.push(o.file);
        });
      side.forEach(function (q) {
        named.push(q.u);
      });
      add(tied);
      return;
    }
    var seenIn = nodes.filter(function (n) {
      return (
        n === u.node ||
        why.some(function (w) {
          return otherOf(w, u).node === n;
        })
      );
    });
    add({ node: u.node, nodes: seenIn, files: [u.file], offsetSec: sus.sec });
  });
  read.forEach(function (w) {
    // A named record explains its rows. Two measured clocks give no suspect, and their row stays in `pairs`.
    if (!w.out.shifted || named.indexOf(w.x) >= 0 || named.indexOf(w.y) >= 0 || (w.x.measured && w.y.measured)) return;
    add({ node: null, nodes: w.out.nodes, files: w.out.files.slice(), offsetSec: w.out.offsetSec });
  });
  return { findings: findings, pairs: pairs, reason: null };
}
function fuseHeartRate(recs) {
  /* THE FILE ORDER DECIDES NOTHING (Tern #29186). Two files of one node gave a bias of -1 or -30 bpm by
     load order. The order below comes from the records, one file of each node is compared, and
     `leftOut` names each other file. */
  var cand = recs
    .filter(function (r) {
      return !r.dateUnknown && r.series && r.series.hr;
    })
    .map(function (r) {
      return { rec: r, night: _rateNight(r.node, r, r.series.hr, HR_SPEC), key: [r.node, _recSite(r) || '', r.contentId || '', JSON.stringify(r.series.hr)].join('|') };
    })
    .sort(function (a, b) {
      return a.rec.t0Ms - b.rec.t0Ms || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
  if (cand.length < 2) return null;
  var best = /** @type {any[]} */ ([]);
  cand.forEach(function (seed) {
    var grp = cand.filter(function (r) {
      return r === seed || _mayOverlap(seed.rec, r.rec);
    });
    if (grp.length > best.length) best = grp;
  });
  var src = HR_NODE_ORDER.map(function (node) {
    // of two files of one node, the one with more windows is compared; the order above decides a tie
    return best
      .filter(function (r) {
        return r.rec.node === node;
      })
      .sort(function (a, b) {
        return b.night.n - a.night.n;
      })[0];
  })
    .filter(Boolean)
    .map(function (r) {
      return { node: r.rec.node, rec: r.rec, ser: r.rec.series.hr, night: r.night, from: r };
    });
  if (src.length < 2) return null;
  var leftOut = cand
    .filter(function (c) {
      return !src.some(function (s) {
        return s.from === c;
      });
    })
    .map(function (c) {
      return { node: c.rec.node, site: _recSite(c.rec), startMs: c.rec.t0Ms, reason: best.indexOf(c) >= 0 ? 'another-file-of-this-node' : 'another-night' };
    });
  // ∅ A node that is on this night and gives no series is named, with its reason.
  var absent = /** @type {any[]} */ ([]);
  recs.forEach(function (r) {
    if (!HR_SERIES_NODES[r.node] || r.dateUnknown || (r.series && r.series.hr)) return;
    var seen = src.concat(absent).some(function (s) {
      return s.node === r.node;
    });
    var beside = src.some(function (s) {
      return _mayOverlap(r, s.rec);
    });
    if (!seen && beside) absent.push({ node: r.node, reason: (r.summary && r.summary.hrSeriesReason) || 'no-hr-series-in-export' });
  });
  var pairs = /** @type {any[]} */ ([]);
  src.forEach(function (a, i) {
    src.slice(i + 1).forEach(function (b) {
      var p = _hrPairPts(a, b),
        st = _pairStats(p.pts);
      pairs.push({
        a: a.node,
        b: b.node,
        n: p.pts.length,
        biasBpm: st.bias,
        loaLowBpm: st.loaLow,
        loaHighBpm: st.loaHigh,
        maeBpm: st.mae,
        reason: st.reason,
        sameStat: a.ser.stat === b.ser.stat,
        maxShiftSec: p.maxShiftSec,
        overlapVerified: _overlapVerified(a.rec, b.rec)
      });
    });
  });
  return {
    n: src.length,
    sources: src.map(function (s) {
      var v = s.night.cells
        .filter(function (c) {
          return c.bpm != null;
        })
        .map(function (c) {
          return c.bpm;
        });
      return { node: s.node, stat: s.ser.stat, bpm: v.length ? +_meanOf(v).toFixed(1) : null };
    }),
    absentSources: absent,
    ...(leftOut.length ? { leftOut: leftOut } : {}),
    cellSec: RESP_CELL_SEC,
    pairMin: RESP_PAIR_MIN,
    series: src.map(function (s) {
      return s.night;
    }),
    pairs: pairs
  };
}

/* DEEP-AUDIT-VI F11 — temporal-overlap grouping is a CONNECTED COMPONENT, not a greedy first-fit.
   fuseHRVConsensus / fuseStagingConsensus / fusePeriodicBreathing used to place each record in the
   first existing group it overlapped and never merged groups, so a record that BRIDGES two groups (an
   HRVDex envelope spanning days, an oximeter night spanning an evening strap and a therapy session)
   left membership a function of file-drop order: the same three records in three orders produced
   three different consensus blocks (['HRVDex+PulseDex'] / ['ECGDex+HRVDex+PulseDex'] /
   ['ECGDex+HRVDex']) and a periodic-breathing corroboration of conf 0.885 · 0.697 · 0.752 for
   IDENTICAL data. Union-find over the overlap relation makes each block the transitive closure, and
   the canonical member order (earliest window start, then node name, then original index as the
   tiebreak) makes `g[0]` — which fuseHRVConsensus reads for the reference hrvWindow — a function of
   the data too. `ov(a, b)` is the caller's overlap test on its own element shape. */
function _overlapComponents(items, ov) {
  var n = items.length;
  var parent = new Array(n);
  for (var i = 0; i < n; i++) parent[i] = i;
  function find(x) {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }
  for (var a = 0; a < n; a++)
    for (var b = a + 1; b < n; b++) {
      if (!ov(items[a], items[b])) continue;
      var ra = find(a),
        rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    }
  var byRoot = {};
  for (var k = 0; k < n; k++) {
    var r = find(k);
    if (!byRoot[r]) byRoot[r] = [];
    byRoot[r].push(k);
  }
  function startOf(idx) {
    var w = recWindow(items[idx].rec || items[idx]);
    return w && isFinite(w.startMs) ? w.startMs : Infinity;
  }
  function nodeOf(idx) {
    var it = items[idx].rec || items[idx];
    return String((it && it.node) || '');
  }
  function cmp(x, y) {
    var sx = startOf(x),
      sy = startOf(y);
    if (sx !== sy) return sx < sy ? -1 : 1;
    var nx = nodeOf(x),
      ny = nodeOf(y);
    if (nx !== ny) return nx < ny ? -1 : 1;
    return x - y;
  }
  return Object.keys(byRoot)
    .map(function (root) {
      return byRoot[root].sort(cmp);
    })
    .sort(function (g, h) {
      return cmp(g[0], h[0]);
    })
    .map(function (g) {
      return g.map(function (idx) {
        return items[idx];
      });
    });
}

function _hrvWindowOf(s) {
  return (s.summary && s.summary.hrvWindow) || 'wholeRecord';
}
/* The window that most sources of the group share. On a tie the whole record wins, then the name, so
   the order of the sources decides nothing. */
function _majorityWindow(g) {
  var n = {};
  g.forEach(function (s) {
    var w = _hrvWindowOf(s);
    n[w] = (n[w] || 0) + 1; // absence-ok: a tally of sources per window
  });
  return Object.keys(n).sort(function (a, b) {
    if (n[a] !== n[b]) return n[b] - n[a];
    if ((a === 'wholeRecord') !== (b === 'wholeRecord')) return a === 'wholeRecord' ? -1 : 1;
    return a < b ? -1 : 1;
  })[0];
}
function fuseHRVConsensus(recs, dtMs) {
  var sources = recs.filter(function (r) {
    return ['ECGDex', 'PulseDex', 'HRVDex', 'PpgDex'].indexOf(r.node) >= 0 && !r.dateUnknown && r.summary && (r.summary.rmssd != null || r.summary.sdnn != null);
  });
  if (sources.length < 2) return null;
  // only compare sources whose windows overlap
  var groups = _overlapComponents(sources, function (a, b) {
    return !!overlapInterval(a, b);
  });
  var blocks = groups
    .filter(function (g) {
      return g.length >= 2;
    })
    .map(function (g) {
      // R8: compare only sources sharing the same HRV window (all wholeRecord today).
      /* E4 (Tern #29119) — THE LARGEST GROUP OF EQUAL WINDOWS WINS. The first source set the window, so
         one source with another window, sorted first, left two that agree with nothing to compare. */
      var win = _majorityWindow(g);
      var likeWin = g.filter(function (s) {
        return _hrvWindowOf(s) === win;
      });
      var crossWindow = likeWin.length < g.length;
      var crossWindowSources = g
        .filter(function (s) {
          return _hrvWindowOf(s) !== win;
        })
        .map(function (s) {
          return s.node + ' (' + _hrvWindowOf(s) + ')';
        });
      // R-quality: a grossly motion/coverage-compromised source (e.g. a trashed wrist-PPG
      // night) otherwise fabricates a false cross-device 'divergence'. Prune sources below
      // a quality floor — but only while ≥2 trustworthy sources remain.
      var QFLOOR = DexKernel.K.QFLOOR;
      // FU §2: a source is untrusted for HRV consensus if its coverage is below QFLOOR, OR it
      // self-reported hrv.time.lowConfidence (a sparse/heavily-corrected night that can clear the
      // analyzablePct floor yet stay jitter-inflated), OR (PpgDex) its whole-record 3-LED agreement
      // is below the optical-consensus floor. Reason strings stay human-readable (node + why).
      function _hrvUntrusted(s) {
        var sm = s.summary || {};
        if (sm.hrvQualityPct != null && sm.hrvQualityPct < QFLOOR) return s.node + ' (' + sm.hrvQualityPct + '%)';
        if (sm.hrvLowConfidence === true) return s.node + ' (lowConfidence)';
        if (sm.ledAgreementPct != null && sm.ledAgreementPct < LED_CONSENSUS_FLOOR) return s.node + ' (LED ' + sm.ledAgreementPct + '%)';
        return null;
      }
      var usable = likeWin.filter(function (s) {
        return !_hrvUntrusted(s);
      });
      var lowQ = likeWin.map(_hrvUntrusted).filter(Boolean);
      var like = usable.length >= 2 ? usable : likeWin;
      /* TWO NODES CAN READ ONE STRAP (Tern #29177). Their agreement then compares two calculations and
         not two measurements. A file can state its device, so the block says what the files state. */
      var _devs = like.map(_recDevice);
      var _devStated = _devs.every(Boolean);
      // one name at two sites is two devices of one model
      var _oneDevice =
        _devStated &&
        like.every(function (s, i) {
          return _devs[i] === _devs[0] && _sameSite(s, like[0]);
        });
      var _deviceText = _oneDevice
        ? ' All sources state one device (' + _devs[0] + '), so this compares the calculations and is no second measurement.'
        : _devStated
          ? ''
          : ' Not each file states its device, so one device can stand behind more than one source.';
      var lowQExcluded = usable.length >= 2 && lowQ.length ? lowQ : null;
      /* E4 — THE FLOOR APPLIES ONLY WHILE TWO GOOD SOURCES REMAIN, so a source below it can stay in the
         comparison. Its value is shown, and an agreement with it does not make the state reliable. */
      var lowQKept = usable.length < 2 && lowQ.length ? lowQ : null;
      /* DEEP-AUDIT 2026-07-22 finding A: PpgDex's bare hrv.time.sdnn (summary.sdnn) is a
         WHOLE-RECORD optical SDNN that runs baseline-wander-inflated (~+26% vs chest ECG per
         its own sdnnNote); summary.sdnnRobustMs (hrv.time.sdnnRobust, the quality-gated per-5-min
         median, ~+3.5% vs ECG truth) is the cross-node-comparable axis — the same one
         fuseHrvResource already uses (:2318). For the SDNN consensus, resolve PpgDex to its robust
         axis so the surfaced divergence/qc reflects real agreement, not the wander inflation.
         summary.sdnn is deliberately left untouched (it feeds the per-source display rows). */
      function _cmpVal(s, key) {
        if (key === 'sdnn' && s.node === 'PpgDex') {
          var rob = s.summary.sdnnRobustMs;
          if (rob != null && isFinite(rob)) return rob;
        }
        return s.summary[key];
      }
      function spread(key) {
        var vs = like
          .map(function (s) {
            return _cmpVal(s, key);
          })
          .filter(function (v) {
            return v != null;
          });
        if (vs.length < 2) return null;
        var mn = Math.min.apply(null, vs),
          mx = Math.max.apply(null, vs),
          md = median(vs);
        /* ── ∅ L1 · A MEASURED ZERO WAS COMPARED (Tern #11745) ─────────────────────────────────────
           This read `md ? … : null`, so two sources that both measured RMSSD 0 — a median of 0 — got
           `divergencePct: null`, which `_divs` dropped, `comparable` read false, and the note then
           explained the absence with a cause that was false: "No HRV metric is carried by ≥2 of these
           sources". Two sources carried it, and they agreed exactly.
           EQUAL VALUES PUBLISH 0 and name the metric, whatever the median. A SPREAD over a zero median
           has no percentage to publish — the denominator is 0 — so it stays null and says `zero-median`
           beside it, which is an absence with a reason rather than a borrowed one. */
        var divPct = null,
          divReason = null;
        if (mx === mn) divPct = 0;
        else if (md) divPct = +(((mx - mn) / md) * 100).toFixed(0);
        else divReason = 'zero-median';
        return {
          values: like
            .map(function (s) {
              // `src` is the SOURCE OBJECT, kept so a weight can be resolved by identity rather than
              // by `node` — which is not unique once two corners share a node name. NON-ENUMERABLE:
              // it is internal wiring, and a plain field would serialise the ENTIRE rec into the
              // published export (caught by the equivalence gate, which reported
              // `rmssd.values.0.src: {"node":"ECGDex","label":…}` against the committed golden).
              var _o = { node: s.node, v: _cmpVal(s, key) };
              /* THE ROW NAMES THE SITE when the record carries one. Two optical corners of one night
                 both read `node: 'PpgDex'`, so a reader of these rows could not tell a forehead
                 headband from a wrist strap — the same blindness the corner labels had. `site` is the
                 identity `_siteIdent` publishes, and `siteSource` beside it says how strong that
                 identity is. A record whose export declared no site gains neither key, so a row never
                 states a site that this layer inferred, and no committed fixture of such a night
                 moves. */
              var _site = _siteIdent(s);
              if (_site != null) {
                _o.site = _site;
                _o.siteSource = s.summary.siteSource;
              }
              Object.defineProperty(_o, 'src', { value: s, enumerable: false });
              return _o;
            })
            .filter(function (o) {
              return o.v != null;
            }),
          min: mn,
          max: mx,
          median: md,
          divergencePct: divPct,
          /* The reason the percentage is absent, `null` whenever one exists. Always present, because a
             consumer reading a null divergence has to be able to ask why without first testing whether
             the key is there. */
          divergenceReason: divReason
        };
      }
      var rm = spread('rmssd'),
        sd = spread('sdnn'),
        lf = spread('lfhf');
      /* Null, never an empty array, when nothing is caveated — and null too when SDNN was never
         compared, because an axis that resolved no value needs no caveat about its calibration. */
      var _axisCaveats = sd ? axisSiteCaveats(like) : [];
      var axisCaveats = _axisCaveats.length ? _axisCaveats : null;
      /* DEEP-AUDIT-2026-07-11 §12: spread() correctly returns NULL for a key no two sources share (each
       node honestly nulls what it lacks — legal under the node-export contract). `|| 0` converted that
       ABSENCE into a measured 0 % divergence, which then drove qc:'agreement' and the surfaced note
       "Sources agree within 0% … reconciled autonomic state is reliable." Nothing was compared, so
       nothing agreed. With no comparable metric the divergence is UNKNOWN — null — and the block says so. */
      var _divs = [rm && rm.divergencePct, sd && sd.divergencePct].filter(function (v) {
        return v != null;
      });
      var worst = _divs.length ? Math.max.apply(null, _divs) : null;
      /* ∅ A2 — the shared window has to be a real share of the shorter record before the spread
         of two summaries means anything. Below the floor the comparison REFUSES: no percentage, an
         `incomparable` qc and a named reason, with the shared minutes beside it so the reader can
         see how little the two recordings had in common. */
      var _shared = _hrvSharedShare(like);
      var _shortShared = _shared.share != null && _shared.share < HRV_SHARED_SHARE_MIN;
      /* D3 — NO COMMON TIME IS THE STRONGEST FORM OF THAT REFUSAL. `_overlapComponents` chains, so
         records at 0-4 h, 3-7 h and 6-10 h form one group while no instant lies in all three. The share
         is null there, a null did not refuse, and the block said that they agree. */
      var _noShared = _shared.share == null;
      /* Narrowed once, here, so the sentence below reads two numbers rather than two maybe-nulls.
         Both stay 0 unless the refusal fired, and only the refusal arm reads them. */
      var _sharedMinutes = 0,
        _sharedPct = 0;
      if (_shortShared && _shared.sharedMs != null && _shared.share != null) {
        _sharedMinutes = Math.round(_shared.sharedMs / 60000);
        _sharedPct = Math.round(_shared.share * 100);
      }
      var comparable = worst != null && !_shortShared && !_noShared;
      /* 2026-11-12 · residue `2026-11-11-hrv-divergence-note-names-no-metric`. The note quoted
         `worst` beside the literal "RMSSD/SDNN", so a reader could not tell WHICH metric diverged.
         On the 2026-11-04 night it read 60 % while RMSSD agreed (29.2 vs 30.5 ms) and SDNN carried
         the divergence. The DECISION is unchanged — `worst` still drives `qc` and the threshold —
         and only the reporting gains the metric's name plus both figures. A metric no two sources
         share stays `null` and reads "not compared", never 0 % (§∅). A tie keeps RMSSD, which is
         the order the pair is declared in and the metric the ladder ranks first. */
      var _divByMetric = [
        { name: 'RMSSD', pct: rm && rm.divergencePct != null ? rm.divergencePct : null },
        { name: 'SDNN', pct: sd && sd.divergencePct != null ? sd.divergencePct : null }
      ];
      var _worstMetric = null;
      _divByMetric.forEach(function (m) {
        if (_worstMetric === null && m.pct != null && m.pct === worst) _worstMetric = m.name;
      });
      /* L1 — a metric refused for a zero median is NOT "not compared": two sources carried it. */
      var _zeroMedian = [rm, sd].some(function (sp) {
        return !!(sp && sp.divergenceReason === 'zero-median');
      });
      var _reasonOf = function (sp) {
        return sp && sp.divergenceReason ? ' (' + sp.divergenceReason + ')' : '';
      };
      var _divReasons = [
        { name: 'RMSSD', why: _reasonOf(rm) },
        { name: 'SDNN', why: _reasonOf(sd) }
      ];
      var _perMetric = _divByMetric
        .map(function (m, i) {
          return m.name + ' ' + (m.pct == null ? 'not compared' + _divReasons[i].why : m.pct + '%');
        })
        .join(', ');
      // TCH (INTEGRATOR-THREE-CORNERED-HAT §3): reference-free per-sensor error across ≥3
      // series-bearing nodes. ADDITIVE — the pairwise spread/divergence above is unchanged;
      // degrades to a reason-stamped null (tchStatus) when <3 nodes carry an alignable series.
      var tch = _tchConsensus(like);
      if (tch && tch.ok && rm && rm.values) {
        // inverse-variance reconciled RMSSD (weight ∝ 1/σ²)
        var _ws = 0,
          _acc = 0;
        /* ∅ F1 (Tern batch 188, #12607) — THE RECONCILED MEAN NAMES WHAT IT LEFT OUT. The hat weighs
           only the series-bearing corners `_tchConsensus` accepted, while `rm.values` still lists
           every node in the group, so a reader saw one reconciled figure and a longer source list and
           could not tell that a node contributed nothing to it. Only the REFUSAL reason named
           `nodesWithSeries`; the ok path dropped the population. The value stays — this is the
           population beside it, not a floor on it. */
        var _wmExcluded = [];
        rm.values.forEach(function (o) {
          // BY IDENTITY, not by name. `tch.weights` is keyed by the disambiguated corner label, so
          // `tch.weights[o.node]` is undefined for every corner whose node name is shared — which is
          // exactly the finger/wrist PpgDex pair this fusion exists to combine.
          var _ci = tch.cornerSrcs ? tch.cornerSrcs.indexOf(o.src) : -1;
          var w = _ci >= 0 ? tch.weights[tch.cornerIds[_ci]] : null;
          if (w != null) {
            _acc += w * o.v;
            _ws += w;
          } else {
            /* A corner the hat did resolve but gave no weight is a different absence from a node the
               hat never saw, so the two carry different reasons. */
            /* `o.src` is the WHOLE adapted record, and `cornerSrcs` stays internal for exactly that
               reason (F5) — so the published row carries the node name and the reason, never the
               source object. */
            _wmExcluded.push({ node: o.node, reason: _ci >= 0 ? 'no-hat-weight' : 'no-per-epoch-series' });
          }
        });
        if (_ws > 0) {
          rm.weightedMean = +(_acc / _ws).toFixed(1);
          rm.weightedMeanN = rm.values.length - _wmExcluded.length;
          rm.weightedMeanOf = rm.values.length;
          /* Null, never an empty array, when every source carried a weight. */
          rm.weightedMeanExcluded = _wmExcluded.length ? _wmExcluded : null;
        }
      }
      // §2 HR-hat — reference-free per-sensor HR error across ECG+PPG+Oxy, INDEPENDENT of the rmssd hat
      // (which needs a 3rd rmssd node). The HR triplet may include NON-HRV nodes that carry a per-epoch
      // hr series (notably OxyDex, excluded from the rmssd/sdnn consensus above) — union `like` with any
      // overlapping hr-bearing rec. Fires the moment 3 nodes carry a per-epoch hr series; additive.
      var hrLike = like.slice();
      recs.forEach(function (rc) {
        if (hrLike.indexOf(rc) >= 0 || rc.dateUnknown || _hrPts(rc).length < 12) return;
        if (
          g.some(function (o) {
            return overlapInterval(o, rc);
          })
        )
          hrLike.push(rc);
      });
      /* THE RING HOLDS ONE CORNER. A `site:'finger'` PpgDex export is the waveform of the ring, and OxyDex
         exports the pulse that the same ring computed from it. Two corners from one sensor share their
         error, and the hat reads a shared error as a small one. The waveform keeps the corner, because the
         pulse of the ring is smoothed. A leg with no timing cannot hold a corner, so it bars nothing. */
      var _fingerLeg = hrLike.filter(function (rc) {
        return rc.node === 'PpgDex' && rc.summary && rc.summary.site === 'finger' && rc.timingSource !== 'none' && _hrPts(rc).length >= 12;
      });
      var _hrBarred = [];
      hrLike = hrLike.filter(function (rc) {
        if (rc.node !== 'OxyDex') return true;
        var same = _fingerLeg.some(function (f) {
          return overlapInterval(f, rc);
        });
        if (same) _hrBarred.push({ node: rc.node, reason: 'same-sensor-as-the-finger-waveform' });
        return !same;
      });
      var tchHR = _tchHat(hrLike, _hrPts, 'hr');
      /* ── DO THE THREE LEGS EVEN ANSWER THE SAME QUESTION? (R5-HR-TRIPLET-FOLLOWUPS) ──────────────
         The hat differences three nodes' epoch HR. That is only a comparison of SENSORS if all three
         summarise an epoch with the same statistic — and they do not: OxyDex publishes
         `median(1 Hz rate)` where ECGDex and PpgDex publish `60000/mean(RR)`, a 0.299 bpm gap on real
         RR. That gap is the entire "OxyDex under-reads by 0.36 bpm" finding this hat was used to
         support. So the hat must SAY when its legs disagree rather than quietly attributing the
         difference to a device. Reported, not refused: the σ effect is under 2 %, so suppressing an
         otherwise-good hat would lose more than it protects. A node that declares nothing is `null`
         and counts as unknown, never as agreeing. */
      var _hrStats = hrLike.map(function (rc) {
        var eps = (rc.series && rc.series.hrvEpochs) || [];
        for (var i = 0; i < eps.length; i++) if (eps[i] && eps[i].hrStat) return eps[i].hrStat;
        return null;
      });
      var _hrStatSet = _hrStats.filter(function (v, i) {
        return v != null && _hrStats.indexOf(v) === i;
      });
      /* The decision is a pure, exported function — `hrStatMixed` at script scope. It is out there
         rather than inline because this flag only publishes when the three-cornered hat resolves
         (three nodes with epoch data), which made the inline version effectively untestable while
         being the one part worth testing. */
      var _hrStatMixed = hrStatMixed(_hrStats);
      var hrReconciled = null;
      if (tchHR && tchHR.ok && tchHR.levels) {
        // inverse-variance reconciled HR (weight ∝ 1/σ²)
        var _hw = 0,
          _ha = 0;
        Object.keys(tchHR.levels).forEach(function (nd) {
          var v = tchHR.levels[nd],
            w = tchHR.weights[nd];
          if (v != null && w != null) {
            _ha += w * v;
            _hw += w;
          }
        });
        if (_hw > 0) hrReconciled = +(_ha / _hw).toFixed(1);
      }
      var _names = like
        .map(function (s) {
          return s.node;
        })
        .join(', ');
      var note =
        (_noShared
          ? 'These sources share no common time: each one overlaps another, and no moment lies in all of them. They describe DIFFERENT periods, so no divergence is published and agreement is neither confirmed nor denied. Sources: ' +
            _names +
            '.'
          : _shortShared
            ? 'These sources overlap for only ' +
              _sharedMinutes +
              ' min, which is ' +
              _sharedPct +
              '% of the shortest record here — they describe DIFFERENT periods, so no divergence is published and agreement is neither confirmed nor denied. Sources: ' +
              like
                .map(function (s) {
                  return s.node;
                })
                .join(', ') +
              '.'
            : !comparable && _zeroMedian
              ? 'A shared HRV metric has a median of 0, so its divergence has no denominator (zero-median) and no percentage is published — the values are compared, and the ratio is not. Per metric: ' +
                _perMetric +
                '.'
              : !comparable
                ? 'No HRV metric is carried by ≥2 of these sources (' +
                  like
                    .map(function (s) {
                      return s.node;
                    })
                    .join(', ') +
                  ') — nothing could be compared, so agreement is UNKNOWN, not confirmed.'
                : worst > 30
                  ? 'Cross-device divergence ' +
                    worst +
                    '% on ' +
                    _worstMetric +
                    ' (' +
                    win +
                    ') — flag as data-quality issue; reconcile before trusting a single value. Per metric: ' +
                    _perMetric +
                    '.'
                  : lowQKept
                    ? 'Sources agree within ' +
                      worst +
                      '% on ' +
                      win +
                      ' HRV, but fewer than two of them pass the quality floor, so this agreement does not make the autonomic state reliable. Per metric: ' +
                      _perMetric +
                      '.'
                    : 'Sources agree within ' + worst + '% on ' + win + ' HRV. The values match, and this does not show that they are correct. Per metric: ' + _perMetric + '.') +
        (comparable && worst <= 30 ? _deviceText : '') +
        (lowQExcluded ? ' Excluded low-quality source(s): ' + lowQExcluded.join(', ') + '.' : '') +
        (lowQKept ? ' Low-quality source(s) still in the comparison: ' + lowQKept.join(', ') + '.' : '') +
        (crossWindow ? ' Left out, because the HRV window is not ' + win + ': ' + crossWindowSources.join(', ') + '.' : '');
      if (axisCaveats)
        note +=
          ' \u26a0 ' +
          axisCaveats
            .map(function (c) {
              return c.node + ' (' + c.site + ')';
            })
            .join(', ') +
          ' is compared on the ' +
          SDNN_ROBUST_AXIS_SITE +
          '-calibrated SDNN axis (' +
          axisCaveats[0].axis +
          '), so part of any SDNN agreement or divergence here is the site, not the sensors. PpgDex measured the forehead beat-to-beat spread 1 to 18 % above a chest ECG over the same beats, on 7 recordings of one wearer.';
      if (tch && tch.ok)
        note +=
          tch.culprit != null
            ? ' TCH: ' +
              tch.culprit +
              ' carries the largest error variance (σ²≈' +
              (tch.sigma2[tch.culprit] >= 10 ? Math.round(tch.sigma2[tch.culprit]) : +tch.sigma2[tch.culprit].toPrecision(2)) +
              ' ms², ' +
              tch.method +
              ') — down-weight it in the reconciled value.'
            : (tch.culpritReason === 'separation-not-testable'
                ? ' TCH: the data cannot test if the three sensors are separable at n = ' + tch.n
                : ' TCH: the three sensors are not separable at n = ' + tch.n) + ', so it names no noisiest one.';
      if (tchHR && tchHR.ok)
        note +=
          ' HR-hat: ' +
          // one shared opening bracket: the surface gate counts the brackets inside strings and comments too
          (tchHR.culprit != null
            ? tchHR.culprit + ' is the noisiest HR estimator'
            : tchHR.culpritReason === 'separation-not-testable'
              ? 'the data cannot test if the three HR estimators are separable at n = ' + tchHR.n
              : 'the three HR estimators are not separable at n = ' + tchHR.n) +
          ' (' +
          (tchHR.culprit != null ? 'σ≈' + (tchHR.sigma[tchHR.culprit] != null ? tchHR.sigma[tchHR.culprit].toFixed(1) : '?') + ' bpm, ' : '') +
          tchHR.method +
          (tchHR.rho ? ', ρ=' + tchHR.rho : '') +
          ')' +
          (hrReconciled != null ? '; reconciled HR ' + hrReconciled + ' bpm.' : '.') +
          (_hrStatMixed
            ? ' ⚠ Its legs do NOT share one epoch statistic (' +
              hrLike
                .map(function (rc, i) {
                  return rc.node + '=' + (_hrStats[i] || 'undeclared');
                })
                .join(', ') +
              '), so part of this spread is the choice of statistic, not the sensors: median-rate sits ≈0.3 bpm below rate-of-mean on real RR. Do not read a per-device bias off it.'
            : '');
      return {
        // R5-HR-TRIPLET-FOLLOWUPS — machine-readable siblings of the ⚠ in `note`, so a consumer can
        // gate on the confound instead of parsing prose. Additive; null when there is no HR hat.
        hrStats: tchHR && tchHR.ok ? _hrStats : null,
        hrStatMixed: tchHR && tchHR.ok ? _hrStatMixed : null,
        nodes: like.map(function (s) {
          return s.node;
        }),
        window: fmtDayShort(g[0].t0Ms),
        /* IM-1 (Tern batch 110 A1) — the bounds behind the `window` LABEL above, which names a day and
           carries no span. A per-block gate needs the block's own stretch of wall clock, so the block
           publishes the window its own sources share. Null when they share none, and null when one
           source leaves a bound unknown (ID-1). */
        windowMs: _hrvSharedWindow(like),
        hrvWindow: win,
        units: 'ms',
        crossWindowExcluded: crossWindow,
        rmssd: rm,
        sdnn: sd,
        lfhf: lf,
        divergencePct: _shortShared || _noShared ? null : worst,
        /* ∅ A2 — the population behind the comparison: how long the sources actually overlapped, and
           that length as a share of the shortest record. Null with a reason when no window resolved. */
        sharedWindowMin: _shared.sharedMs == null ? null : Math.round(_shared.sharedMs / 60000),
        sharedWindowShare: _shared.share == null ? null : +_shared.share.toFixed(3),
        sharedWindowReason: _shared.reason,
        /* The metric that CARRIES `divergencePct`, so a consumer need not re-derive it from the
           per-metric blocks. A new field, so an older consumer reads the export unchanged. */
        divergenceMetric: _worstMetric,
        lowQualityExcluded: lowQExcluded,
        /* E4 — present only when they name a source: the sources with another HRV window, and the
           sources below the quality floor that stayed in the comparison. */
        ...(crossWindow ? { crossWindowSources: crossWindowSources } : {}),
        ...(lowQKept ? { lowQualityKept: lowQKept } : {}),
        /* Present only when each source states one and the same device. */
        ...(_oneDevice ? { oneDevice: _devs[0] } : {}),
        /* The machine-readable sibling of the \u26a0 above, and the selector the renderer reads to
           drop the card one tier. Additive: null on every block that compares one site. */
        axisCaveats: axisCaveats,
        tch: tch && tch.ok ? tch : null,
        tchStatus: tch ? (tch.ok ? 'ok' : tch.reason) : 'not-attempted',
        tchHR: tchHR && tchHR.ok ? tchHR : null,
        tchHRStatus: tchHR ? (tchHR.ok ? 'ok' : tchHR.reason) : 'not-attempted',
        /* The record that the one-corner rule of the ring held out, with its reason. Null when it held out none. */
        tchHRHeldOut: _hrBarred.length ? _hrBarred : null,
        hrReconciled: hrReconciled,
        qc: !comparable ? 'incomparable' : worst > 30 ? 'divergent' : lowQKept ? 'low-quality' : _oneDevice ? 'one-device' : 'agreement',
        /* L1 — why `divergencePct` is null, when it is. `zero-median` says the metric WAS carried by
           two sources; a null reason beside an `incomparable` qc says no metric was shared. */
        divergenceReason: _noShared ? _shared.reason : _shortShared ? 'shared-window-too-short' : _zeroMedian ? 'zero-median' : null,
        note: note
      };
    });
  return blocks.length ? { blocks: blocks } : null;
}

/* T2 — cross-node sleep-staging consistency. Single-signal stagers (ECG vs oximetry)
   often disagree wildly; surface that instead of letting two dashboards assert
   contradictory hypnograms. Compares REM fraction across overlapping nodes that
   report one; flags when the spread exceeds `remGapThresh` (default 20 pts). */
function fuseStagingConsensus(recs, remGapThresh) {
  remGapThresh = remGapThresh == null ? 0.2 : remGapThresh;
  var src = recs.filter(function (r) {
    return !r.dateUnknown && r.summary && r.summary.remFraction != null;
  });
  if (src.length < 2) return null;
  // group by temporal overlap (same night)
  var groups = _overlapComponents(src, function (a, b) {
    return !!overlapInterval(a, b);
  });
  /* DEEP-AUDIT-FOLLOWUPS §C2 — FAIL CLOSED across denominators.
     `remFraction` does not mean the same thing on every leg: ECGDex divides REM by TOTAL SLEEP,
     OxyDex by RECORDING span. Subtracting one from the other and calling the result a "REM gap" is a
     unit error, and it fabricates disagreement (or hides it) out of arithmetic rather than physiology.

     Measured over 76 real nights before writing this: the OxyDex proxy is suppressed by the §7
     plausibility ceiling on 75 of them, so the comparison almost never runs today — this is a latent
     defect, not a live one, and it is fixed now precisely because the REM estimator is being
     re-derived and the day it starts producing plausible numbers is the day this starts firing.

     Converting is not available: OxyDex's only sleep estimate is motion-derived and reads 99.1–99.9 %
     on every night of the corpus, missing ECGDex's TST by a median 58 min, and on four nights the
     converted fraction exceeds 100 % — more REM than sleep. So a group whose legs disagree about the
     denominator is NOT fused; it is reported as unfusable, naming the bases, which is the honest
     answer and the one that survives whatever the estimator becomes.

     Legs that predate the field (no `remFractionBasis`) are treated as commensurate with each other
     but not with a declared-different one — a legacy export must not silently acquire a basis it
     never had. */
  var _basisOf = function (s) {
    return (s.summary && s.summary.remFractionBasis) || null;
  };
  var _mixedBasis = function (g) {
    var seen = {};
    for (var i = 0; i < g.length; i++) seen[String(_basisOf(g[i]))] = true;
    return Object.keys(seen).length > 1;
  };
  var blocks = groups
    .filter(function (g) {
      return g.length >= 2;
    })
    .map(function (g) {
      if (_mixedBasis(g)) {
        return {
          window: fmtDayShort(g[0].t0Ms),
          nodes: g.map(function (s) {
            return s.node;
          }),
          remByNode: g.map(function (s) {
            return { node: s.node, remPct: +(s.summary.remFraction * 100).toFixed(1), basis: _basisOf(s), method: s.summary.stagingMethod || null };
          }),
          remGapPct: null, // §C2: not computed — the legs are not commensurate
          disagreement: null, // neither agreement nor disagreement is knowable here
          unfusable:
            'mixed remFraction denominators (' +
            g
              .map(function (s) {
                return s.node + '=' + (_basisOf(s) || 'undeclared');
              })
              .join(', ') +
            ') — REM fractions on different clocks are not comparable; no gap computed',
          note: 'Sleep-stage legs could not be fused: they denominate REM on different clocks. Reported separately rather than differenced.'
        };
      }
      var vals = g.map(function (s) {
        return { node: s.node, remPct: +(s.summary.remFraction * 100).toFixed(1), method: s.summary.stagingMethod || null };
      });
      /* D3 (Tern #28985) — ONE GAP NEEDS ONE STRETCH OF NIGHT. The group chains on any overlap, so three
         records with no common moment, and two 8 h records that share 20 min, both read as an agreement
         here. The test, the floor and the two reasons are those of the HRV block. */
      var _stShared = _hrvSharedShare(g);
      var _stReason = _stShared.share == null ? _stShared.reason : _stShared.share < HRV_SHARED_SHARE_MIN ? 'shared-window-too-short' : null;
      if (_stReason) {
        var _stMin = _stShared.sharedMs == null ? null : Math.round(_stShared.sharedMs / 60000);
        var _stWhy =
          _stShared.share == null || _stMin == null
            ? 'These sleep-stage sources share no common time: each one overlaps another, and no moment lies in all of them.'
            : 'These sleep-stage sources overlap for only ' + _stMin + ' min, which is ' + Math.round(_stShared.share * 100) + '% of the shortest record here.';
        return {
          window: fmtDayShort(g[0].t0Ms),
          nodes: g.map(function (s) {
            return s.node;
          }),
          remByNode: vals,
          remGapPct: null, // two parts of a night, not two readings of one part
          disagreement: null,
          unfusable: _stWhy,
          unfusableReason: _stReason,
          sharedWindowMin: _stMin,
          note: _stWhy + ' They describe DIFFERENT periods, so no REM gap is computed and agreement is neither confirmed nor denied.'
        };
      }
      var fr = g.map(function (s) {
        return s.summary.remFraction;
      });
      var gap = Math.max.apply(null, fr) - Math.min.apply(null, fr);
      var disagree = gap > remGapThresh;
      return {
        window: fmtDayShort(g[0].t0Ms),
        nodes: g.map(function (s) {
          return s.node;
        }),
        remByNode: vals,
        remGapPct: +(gap * 100).toFixed(1),
        disagreement: disagree,
        note: disagree
          ? 'Single-signal sleep stages disagree by ' +
            (gap * 100).toFixed(0) +
            ' pts of REM (' +
            vals
              .map(function (v) {
                return v.node + ' ' + v.remPct + '%';
              })
              .join(' vs ') +
            '). Neither is a validated hypnogram — treat both as low-confidence estimates; PSG needed to arbitrate.'
          : 'Single-signal REM estimates agree within ' + (gap * 100).toFixed(0) + ' pts.'
      };
    });
  return blocks.length ? { blocks: blocks } : null;
}

/* ════ SLEEP/WAKE RECONCILIATION (residue 2026-11-11-sleep-wake-vs-efficiency-unreconciled) ══
   Two nodes publish a sleep/wake number for the same night, and they do not denominate alike:
     · OxyDex  — the motion-quiet SHARE of the RECORDING (`sleepQuality.sleepEff`) ..... tier EMERGING
     · ECGDex  — WAKE MINUTES inside the STAGED span (`sleep.stageMinutes.Wake`) ....... tier EXPERIMENTAL
   A vigil audit of one night read 95 ECGDex wake minutes beside 99.7 % OxyDex efficiency, and no
   surface named the pair at all: the Integrator read neither quantity, though both arrived on the bus.
   This block names both and computes NO gap, NO difference and NO threshold. The §C2 measurement in
   the OxyDex staging leg above records why converting one basis onto the other is not available — the
   motion estimate reads 99.1–99.9 % on every corpus night and misses ECGDex TST by a median 58 min.
   Same contract as fuseStagingConsensus: group by temporal overlap, carry the DECLARED basis, and
   report an incomparable group while naming what each leg counted.
   Returns { blocks:[ {window,t0Ms,nodes,byNode,comparable,reason,note} ] } | null. */
function fuseSleepWakeReconciliation(recs) {
  var src = recs.filter(function (r) {
    return !r.dateUnknown && r.summary && r.summary.sleepWakeBasis && r.summary.sleepWakeValue != null;
  });
  if (src.length < 2) return null;
  var groups = _overlapComponents(src, function (a, b) {
    return !!overlapInterval(a, b);
  });
  var _leg = function (s) {
    var leg = /** @type {any} */ ({
      node: s.node,
      quantity: s.summary.sleepWakeQuantity || null,
      value: s.summary.sleepWakeValue,
      unit: s.summary.sleepWakeUnit || null,
      basis: s.summary.sleepWakeBasis,
      method: s.summary.sleepWakeMethod || null
    });
    // Context rides along only where the leg declared it, so a legacy export acquires no zero.
    if (s.summary.wakeMin != null) leg.wakeMin = s.summary.wakeMin;
    if (s.summary.stagedSleepMin != null) leg.stagedSleepMin = s.summary.stagedSleepMin;
    if (s.summary.unstagedMin != null) leg.unstagedMin = s.summary.unstagedMin;
    if (s.summary.wasoPct != null) leg.wasoPct = s.summary.wasoPct;
    return leg;
  };
  var _named = function (l) {
    return l.node + ' ' + l.value + (l.unit ? ' ' + l.unit : '') + ' (' + (l.quantity || 'undeclared') + ', basis ' + l.basis + ')';
  };
  var blocks = groups
    .filter(function (g) {
      return g.length >= 2;
    })
    .map(function (g) {
      var legs = g.map(_leg);
      var bases = {},
        quants = {};
      legs.forEach(function (l) {
        bases[String(l.basis)] = true;
        quants[String(l.quantity)] = true;
      });
      var commensurate = Object.keys(bases).length === 1 && Object.keys(quants).length === 1;
      var phrase = legs.map(_named).join(' vs ');
      return {
        window: fmtDayShort(g[0].t0Ms),
        t0Ms: g[0].t0Ms,
        nodes: legs.map(function (l) {
          return l.node;
        }),
        byNode: legs,
        comparable: commensurate,
        reason: commensurate
          ? null
          : 'sleep/wake legs denominate differently (' +
            legs
              .map(function (l) {
                return l.node + '=' + (l.quantity || 'undeclared') + ' on ' + l.basis;
              })
              .join(', ') +
            ') — reported side by side, no gap computed',
        note: commensurate
          ? 'Sleep/wake legs share one quantity and one basis: ' + phrase + '. Commensurate, and reported here rather than fused.'
          : 'Sleep and wake do not reconcile across nodes: ' +
            phrase +
            '. The two legs count on different clocks, so neither a gap nor an agreement is knowable — read each number against its own basis.'
      };
    });
  return blocks.length ? { blocks: blocks } : null;
}

/* ════ PERIODIC-BREATHING CROSS-NODE CORROBORATION (OXYDEX-NODE-EXPORT-ENVELOPE-FOLLOWUPS-II §2) ══
   Periodic breathing / Cheyne–Stokes is observable by several INDEPENDENT signals:
     · OxyDex  — SpO₂ oscillation (periodic_breathing events) ............ tier EXPERIMENTAL
     · CPAPDex — device flow (periodic_breathing events + metrics.periodicBreathingPct) · DEVICE-SCORED
     · ECGDex  — cardiac CVHR (cyclic variation of HR; summary.cvhrIndex), the autonomic
                 CORRELATE of the breathing cycle — NOT a direct PB read ... tier EMERGING
   A PB window seen by ≥2 of these is stronger than one — mirrors fuseStagingConsensus /
   fuseHRVConsensus: group observers by temporal overlap, surface only CORROBORATED windows.
   Honest about the source mix + DOWN-WEIGHTED by tier (device 1.0 · CVHR 0.8 · oximetry-proxy
   0.6); the fused finding is graded EXPERIMENTAL — a corroboration signal, NOT a scored CSR/PB
   index. No node is re-scored; this reads events/metrics already on the bus.
   Returns { blocks:[ {window,t0Ms,observerNodes,nObservers,corroborated,conf,sources,note} ] } | null. */
var PB_TIER_WEIGHT = { 'device-scored': 1.0, emerging: 0.8, experimental: 0.6 };
var PB_CVHR_MIN = 5; // ECGDex cvhrIndex (events/h) under this is too weak to count as a PB-consistent cardiac signature.
// -III §3 (decision): INTENTIONALLY Integrator-local — a FUSION-LAYER corroboration knob (how
// strong a cardiac CVHR train must be to COUNT as one PB observer), NOT a node physiology
// threshold, so it does NOT belong in DexKernel.K (the cross-fleet single source). Kernel-sourcing
// it would bump KERNEL_HASH + force the 8-app fleet rebuild for an UNVALIDATED rule-of-thumb —
// unwarranted (the DEX-EVENT-UNIFY C2 precedent: OxyDex's SpO₂-only detector params stay node-local).
// Promote to the kernel ONLY once validated against the corpus. (EVENT-LEXICON.md §6.4.)

function _pbObserver(rec) {
  // one node's PB evidence in its own window → observer | null
  if (rec.node === 'OxyDex' || rec.node === 'CPAPDex') {
    var pb = _eventsOfType(rec, ['periodic_breathing']);
    var pct = rec.summary && rec.summary.periodicBreathingPct != null ? rec.summary.periodicBreathingPct : null;
    if (!pb.length && !(pct != null && pct > 0)) return null;
    var cs = pb
      .map(function (e) {
        return e.conf;
      })
      .filter(function (c) {
        return c != null && isFinite(c);
      });
    /* ∅ · NO SOURCE OF A CONFIDENCE MEANS NULL, never 0.6. Two sources can state one here: the
       episodes' own `conf` values in `cs`, and `pct`, the device-scored share of the night. The
       guard above admits a record on either, so a record can arrive with episodes whose every
       `conf` is null and no `pct` — an imported `ganglior.node-export` may legally carry
       `conf: null` on each event, which `crossnight-envelope.js` validates as "0..1 or null", and
       the OxyDex branch never reads `pct` into its own observer. The 0.6 that stood here until
       2026-11-10 published that state as a measured mid-confidence. `combineConf` skips a null
       already, so the fused number moves only where NO observer states a confidence, and there it
       becomes null rather than 0. */
    var conf = cs.length ? median(cs) : pct != null ? clamp(0.5 + (Math.min(pct, 40) / 40) * 0.4, 0.5, 0.9) : null;
    var confOut = conf != null ? +conf.toFixed(2) : null;
    return rec.node === 'CPAPDex'
      ? { node: 'CPAPDex', channel: 'device flow', tier: 'device-scored', episodes: pb.length, pbPct: pct != null ? pct : null, cvhrIndex: null, conf: confOut }
      : { node: 'OxyDex', channel: 'SpO₂ oscillation', tier: 'experimental', episodes: pb.length, pbPct: null, cvhrIndex: null, conf: confOut };
  }
  if (rec.node === 'ECGDex') {
    var idx = rec.summary && rec.summary.cvhrIndex != null ? rec.summary.cvhrIndex : null;
    if (idx == null || idx < PB_CVHR_MIN) return null;
    var c = clamp(0.4 + (Math.min(idx, 30) / 30) * 0.4, 0.4, 0.8);
    return { node: 'ECGDex', channel: 'cardiac CVHR (autonomic correlate)', tier: 'emerging', episodes: null, pbPct: null, cvhrIndex: idx, conf: +c.toFixed(2), ..._cvhrMark(rec.summary) };
  }
  return null;
}
/* 2026-11-12 · residue `2026-11-11-pb-finding-ignores-device-scored`. A node that SCORED this
   phenomenon and found none of it is evidence, and `_pbObserver` returns null for it — so the fused
   note named "device-scored" first in its own tier ladder while the device that scored 0.0 % of the
   night went unmentioned. Measured on the 2026-11-04 night: OxyDex carried 1 PB episode at 20:39,
   ECGDex carried a CVHR train, and CPAPDex scored `periodicBreathingPct` 0.0 — the reader saw
   "corroborated across 2 independent signals" and no word about the device.
   A dissenter is NOT an observer: it corroborates nothing, so `nObservers`, `corroborated` and
   `conf` keep their exact former values, and only the REPORT gains the device. §∅ holds twice over:
   a `periodicBreathingPct` of null is "not scored" and never a dissent, and a 0 the device really
   wrote is a measurement rather than an absence. The CAUSE matters more than the number — a
   device's coverage may begin after the earliest episode, and on that night it did (CPAP start
   21:59 against the 20:39 episode), so its zero cannot refute the episode and the note says which
   of the two cases it is. */
function _pbDissenter(rec) {
  if (rec.node !== 'OxyDex' && rec.node !== 'CPAPDex') return null;
  if (_eventsOfType(rec, ['periodic_breathing']).length) return null;
  var pct = rec.summary && rec.summary.periodicBreathingPct != null ? rec.summary.periodicBreathingPct : null;
  if (pct == null || pct > 0) return null; // not scored at all, or the positive observer `_pbObserver` already took
  var w = recWindow(rec);
  return {
    node: rec.node,
    channel: rec.node === 'CPAPDex' ? 'device flow' : 'SpO₂ oscillation',
    tier: rec.node === 'CPAPDex' ? 'device-scored' : 'experimental',
    pbPct: pct,
    coverage: w ? { startMs: w.startMs, endMs: w.endMs } : null
  };
}
/* ∅ · WHICH OF TWO OBSERVERS OF ONE NODE HOLDS MORE EVIDENCE (row
   `2026-12-01-four-integrator-fusion-sites-weigh-an-absent-input-as-a-number`, site 4). The pick read
   an absent episode count as 0, so two ECGDex recordings (which carry `episodes: null` and a
   `cvhrIndex`) never compared on their evidence and the first one in file order won. A stated count
   beats an absent one; two counts compare as numbers; two absent counts compare on `cvhrIndex`.
   A tie, or no evidence on either side, keeps the one already held. */
function _pbRicher(cand, held) {
  var ce = typeof cand.episodes === 'number' && isFinite(cand.episodes) ? cand.episodes : null;
  var he = typeof held.episodes === 'number' && isFinite(held.episodes) ? held.episodes : null;
  if (ce != null || he != null) return he == null || (ce != null && ce > he);
  var ci = typeof cand.cvhrIndex === 'number' && isFinite(cand.cvhrIndex) ? cand.cvhrIndex : null;
  var hi = typeof held.cvhrIndex === 'number' && isFinite(held.cvhrIndex) ? held.cvhrIndex : null;
  return ci != null && (hi == null || ci > hi);
}
/* The PLACED periodic-breathing episodes of one record, and whether it holds one with no place.
   OxyDex stamps the start of an episode and writes its length in `meta.windowSec`; with no length the
   episode is its start alone. CPAPDex writes ONE event for the whole night: `meta.totalSec` is the
   total of the night and its stamp is the start of the record, so that stamp places no episode. */
function _pbEpisodes(rec) {
  var placed = /** @type {{ startMs: number, endMs: number }[]} */ ([]),
    unplaced = false;
  _eventsOfType(rec, ['periodic_breathing']).forEach(function (e) {
    var m = e.meta || {};
    if (e.tMs == null || !isFinite(e.tMs) || m.totalSec != null) {
      unplaced = true;
      return;
    }
    var len = typeof m.windowSec === 'number' && m.windowSec > 0 && isFinite(m.windowSec) ? m.windowSec * 1000 : 0;
    placed.push({ startMs: e.tMs, endMs: e.tMs + len });
  });
  return { placed: placed, unplaced: unplaced };
}
function fusePeriodicBreathing(recs) {
  var pool = (recs || []).filter(function (r) {
    return !r.dateUnknown;
  });
  var src = pool
    .map(function (r) {
      var o = _pbObserver(r);
      return o ? { rec: r, obs: o } : null;
    })
    .filter(function (x) {
      return x;
    });
  if (src.length < 2) return null;
  // the nodes that scored PB and found none of it — read per group below, never counted as observers
  var dissentPool = pool
    .map(function (r) {
      var d = _pbDissenter(r);
      return d ? { rec: r, dis: d } : null;
    })
    .filter(function (x) {
      return x;
    });
  // group by temporal overlap (same night) — identical pattern to staging / HRV consensus
  var groups = _overlapComponents(src, function (a, b) {
    return !!overlapInterval(a.rec, b.rec);
  });
  var blocks = groups
    .map(function (g) {
      // collapse to ONE observer per node (a node seen via two recordings in a night counts once;
      // keep the richer evidence) so nObservers is a DISTINCT-NODE count, never inflated.
      /* AN OBSERVER THAT AGREES MUST HAVE BEEN THERE (board #18914 F4) — the rule that the dissenters
         below already follow. A group needs only a common hour, so an ECG that started 4 h after the
         only episode corroborated it. A record with an episode of its own is its own witness. A record
         with none counts only when its span shares time with an episode of the group. An episode with
         no place means unknown, and unknown keeps the observer. A record with no end is in no group. */
      var episodes = /** @type {{ startMs: number, endMs: number }[]} */ ([]),
        unplaced = false;
      g.forEach(function (s) {
        var ep = _pbEpisodes(s.rec);
        episodes = episodes.concat(ep.placed);
        if (ep.unplaced) unplaced = true;
      });
      var wasThere = function (rec) {
        if (unplaced || !episodes.length || _eventsOfType(rec, ['periodic_breathing']).length) return true;
        return episodes.some(function (ep) {
          return ep.endMs >= rec.t0Ms && ep.startMs <= rec.endMs;
        });
      };
      var byNode = {},
        away = {};
      g.forEach(function (s) {
        if (!wasThere(s.rec)) {
          away[s.obs.node] = { node: s.obs.node, channel: s.obs.channel, coverage: { startMs: s.rec.t0Ms, endMs: s.rec.endMs } };
          return;
        }
        var ex = byNode[s.obs.node];
        if (!ex || _pbRicher(s.obs, ex)) byNode[s.obs.node] = s.obs;
      });
      var obs = Object.keys(byNode).map(function (k) {
        return byNode[k];
      });
      var notThere = Object.keys(away)
        .filter(function (k) {
          return !byNode[k];
        })
        .map(function (k) {
          return away[k];
        });
      var awayNote = notThere
        .map(function (o) {
          return ' ' + o.node + ' (' + o.channel + ') recorded ' + fmtClock(o.coverage.startMs) + '–' + fmtClock(o.coverage.endMs) + ', with no episode in that time, so it is not counted.';
        })
        .join('');
      var t0 = Math.min.apply(
        null,
        g.map(function (s) {
          return s.rec.t0Ms != null ? s.rec.t0Ms : Infinity;
        })
      );
      if (!isFinite(t0)) t0 = null;
      /* The earliest PB EPISODE in this group, which is the instant a dissenter has to cover for its
         zero to mean anything. An episode with no place leaves this null, and then the coverage
         relation reads null — unknown — never a silent true. */
      var firstEpisodeMs = null;
      g.forEach(function (s2) {
        _pbEpisodes(s2.rec).placed.forEach(function (ep) {
          if (firstEpisodeMs === null || ep.startMs < firstEpisodeMs) firstEpisodeMs = ep.startMs;
        });
      });
      var dissenters = dissentPool
        .filter(function (d) {
          return g.some(function (s2) {
            return !!overlapInterval(d.rec, s2.rec);
          });
        })
        .map(function (d) {
          var cov = d.dis.coverage;
          var covers = cov == null || firstEpisodeMs === null ? null : firstEpisodeMs >= cov.startMs && firstEpisodeMs <= cov.endMs;
          return {
            node: d.dis.node,
            channel: d.dis.channel,
            tier: d.dis.tier,
            pbPct: d.dis.pbPct,
            coverage: cov ? { startMs: cov.startMs, endMs: cov.endMs, clock: fmtClock(cov.startMs) + '–' + fmtClock(cov.endMs) } : null,
            coversFirstEpisode: covers,
            firstEpisodeMs: firstEpisodeMs
          };
        });
      var dissentNote = dissenters
        .map(function (d) {
          var head = ' ' + d.node + ' (' + d.channel + ', ' + d.tier + ') scored ' + d.pbPct + '% over its own coverage';
          if (d.coverage) head += ' (' + d.coverage.clock + ')';
          if (d.coversFirstEpisode === true) return head + ' and covered the first episode — the device DISSENTS; reconcile before trusting this corroboration.';
          if (d.coversFirstEpisode === false) return head + ', which begins after the first episode at ' + fmtClock(d.firstEpisodeMs) + ', so it cannot refute it.';
          return head + ', and no episode has a known place, so whether it covered them is unknown.';
        })
        .join('');
      var conf = combineConf(
        obs.map(function (o) {
          /* ∅ · an observer that states no confidence contributes NOTHING, and `combineConf`
             skips a null for us. The 0 that stood here read as a stated zero: it set that
             function's `any` flag, so a group where no observer stated a confidence published a
             fused `conf: 0` instead of null. */
          /* ∅ · AN UNGRADED TIER IS NOT `experimental` (Tern/Magpie row
             `2026-12-01-four-integrator-fusion-sites-weigh-an-absent-input-as-a-number`, site 1). The
             `|| 0.6` here graded a tier the table does not know as `experimental`, on a grade nobody
             stated. Dead today, because the three observer constructors write only the three tiers in
             `PB_TIER_WEIGHT`. A node or a renamed grade added later would have been weighed down
             silently. An observer whose tier has no weight contributes NOTHING, as one with no
             confidence does. */
          var tw = Object.prototype.hasOwnProperty.call(PB_TIER_WEIGHT, o.tier) ? PB_TIER_WEIGHT[o.tier] : null;
          return o.conf != null && tw != null ? o.conf * tw : null;
        })
      );
      var note =
        'Periodic breathing corroborated across ' +
        obs.length +
        ' independent signals — ' +
        obs
          .map(function (o) {
            return (
              o.node +
              ' (' +
              o.channel +
              (o.episodes != null ? ', ' + o.episodes + ' episode' + (o.episodes === 1 ? '' : 's') : '') +
              (o.pbPct != null ? ', ' + o.pbPct + '% of night' : '') +
              (o.cvhrIndex != null ? ', CVHR ' + o.cvhrIndex + '/h' + _cvhrMarkText(o) : '') +
              ')'
            );
          })
          .join('; ') +
        '. Tier-weighted (device-scored > cardiac CVHR > oximetry proxy); a cross-signal corroboration, not a scored Cheyne–Stokes index.' +
        awayNote +
        dissentNote;
      return {
        t0Ms: t0,
        window: t0 != null ? fmtDayShort(t0) : 'date unknown',
        observerNodes: obs.map(function (o) {
          return o.node;
        }),
        nObservers: obs.length,
        corroborated: obs.length >= 2,
        conf: conf,
        sources: obs,
        /* Additive, so an older consumer reads the block unchanged. Empty where every scoring node
           saw PB, which keeps every pre-2026-11-12 fixture note byte-identical. */
        dissenters: dissenters,
        nDissenters: dissenters.length,
        // written only when a record was left out, so every other export keeps its bytes
        ...(notThere.length ? { notCovering: notThere } : {}),
        note: note
      };
    })
    .filter(function (b) {
      return b.corroborated;
    });
  return blocks.length ? { blocks: blocks } : null;
}
/* Read a node's physiology-kernel stamp, WHICHEVER SHAPE it arrives in (DEEP-AUDIT-2026-07-11 §16).
   OxyDex / PulseDex / HRVDex / CPAPDex NORMALIZE the stamp to `{version, hash}` before exporting, but
   ECGDex / PpgDex / GlucoDex pass `opts.kernel` straight through — which is the RAW DexKernel object,
   `{K, VERSION, HASH}`. The Integrator only ever read the lowercase keys, so those three nodes always
   resolved to `hash: null` → status 'missing'. Two consequences, both bad:
     · On EVERY real multi-node night the user was told "Node ECGDex built against kernel (none),
       expected 118ebed5 — thresholds may differ." That is FALSE: the export carries exactly 118ebed5,
       under HASH. Three of seven nodes cried wolf on every fusion.
     · Worse, a GENUINE kernel drift in those nodes produced the IDENTICAL 'missing' verdict — so the
       audit could not distinguish real threshold drift from its own blindness. The one thing it exists
       to catch was the one thing it could not see.
   Read both spellings here rather than only fixing the emitters, so exports ALREADY IN THE WILD are
   audited correctly too. (The emitters are normalized as well — see the *-dsp.js kernel stamps.) */
function _kernelHash(k) {
  return (k && (k.hash != null ? k.hash : k.HASH)) || null;
}
function _kernelVersion(k) {
  return (k && (k.version != null ? k.version : k.VERSION)) || null;
}

/* ════════════════════════════════════════════════════════════════════════════
   CROSS-DEVICE-CLOCK-SKEW §3.1 — a node whose clock is wrong looks exactly like
   a node that observed nothing.

   `runFusion` pairs events within `toleranceSec` (default 120 s). A device whose
   internal clock is off by more than that never co-occurs with anything, and the
   fusion reports a quiet, confident nothing. Measured on the reference corpus:
   the CPAP's clock runs ~39 min slow, so NO CPAP event has ever co-occurred with
   any other node's — `alsoObservedBy`, the apnea-confirmation path and the
   redundancy accounting all ran on an empty intersection without a word.

   A fusion that finds ZERO overlap between two nodes that each reported plenty of
   events has learned something. These functions stop discarding it.

   The estimator needs no reference clock, which matters here: the machine is on
   its own cell network, so it cannot be disciplined by NTP and the skew is
   permanent. It recovers the offset from the DATA — the lag at which two nodes'
   events coincide most — and reports the peak-over-floor that justifies the
   claim, so a weak or absent peak declares nothing rather than inventing a shift.
   ════════════════════════════════════════════════════════════════════════════ */

/* COARSE GATE (stage 1 of 2). Lag (seconds) at which B's events best coincide with A's, by direct
   search over the full +/-90 min range.

   This is deliberately a COARSE instrument and is scoped as one. Measured on the reference corpus it
   is precise but sparse: 6 of 38 nights resolved, ZERO false positives, and every hit within
   37.5-40.0 min of the independently-established 39.5 min offset. Tightening it to that precision
   cost recall (a looser setting found 17 nights but also named a host-captured node as 29 min skewed
   on a night with no CPAP present at all) — and for a correction that gets APPLIED, a wrong 30-minute
   shift on good data is worse than a missed detection.

   Its job is therefore to NARROW THE SEARCH, not to be the final answer: it turns an unbounded
   +/-90 min hunt into a few-minute window that a precise estimator can resolve inside. The fine
   stage is the anchor-based cross-correlation already shipped in `pat-feasibility-worker.js`
   (`estimateDriftACC`), which locks onto strong isolated body movements — simultaneous in two
   devices by physics — instead of correlating whole noisy series. See
   `CROSS-DEVICE-CLOCK-SKEW-2026-07-29-BRIEF.md`.

   Lag (seconds) at which B's events best coincide with A's.
   Returns null when either side is too sparse to carry an opinion.
   `peakOverFloor` is the honesty term: the peak count divided by the MEAN count
   across all scanned lags — i.e. how much better the winner does than a random
   alignment of the same two event sets. A true skew produced 4.3–6.2x on the
   reference corpus; noise sits at ~1. */
function estimateEventLag(aTimes, bTimes, opts) {
  opts = opts || {};
  var maxSec = opts.maxLagSec != null ? opts.maxLagSec : 5400; // ±90 min
  var stepSec = opts.stepSec != null ? opts.stepSec : 30;
  var tolMs = (opts.matchSec != null ? opts.matchSec : 60) * 1000;
  var minEvents = opts.minEvents != null ? opts.minEvents : 5;
  var A = (aTimes || []).filter(function (t) {
    return t != null && isFinite(t);
  });
  var B = (bTimes || [])
    .filter(function (t) {
      return t != null && isFinite(t);
    })
    .sort(function (x, y) {
      return x - y;
    });
  if (A.length < minEvents || B.length < minEvents) return null;
  var best = null,
    total = 0,
    nLags = 0;
  for (var L = -maxSec; L <= maxSec; L += stepSec) {
    var shift = L * 1000,
      hits = 0;
    for (var i = 0; i < A.length; i++) {
      var t = A[i] + shift;
      // nearest-neighbour by binary search — O(n log m) per lag, not O(n·m)
      var lo = 0,
        hi = B.length - 1,
        near = Infinity;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1,
          d = Math.abs(B[mid] - t);
        if (d < near) near = d;
        if (B[mid] < t) lo = mid + 1;
        else hi = mid - 1;
      }
      if (near <= tolMs) hits++;
    }
    total += hits;
    nLags++;
    /* A hard match window makes the peak a PLATEAU about 2x`matchSec` wide, not a spike: every lag
       that puts each event within the window scores identically. Keeping the first, the last, or the
       one nearest zero all bias the estimate by up to the window. Collect the whole plateau and take
       its CENTRE, which is unbiased and — for a genuinely aligned pair — is exactly 0 by symmetry. */
    if (!best || hits > best.hits) best = { hits: hits, lags: [L] };
    else if (hits === best.hits) best.lags.push(L);
  }
  if (!best || !nLags) return null;
  var floor = total / nLags;
  var centre = Math.round((best.lags[0] + best.lags[best.lags.length - 1]) / 2 / stepSec) * stepSec;
  return {
    lagSec: centre,
    plateauSec: best.lags[best.lags.length - 1] - best.lags[0],
    hits: best.hits,
    floor: +floor.toFixed(2),
    peakOverFloor: floor > 0 ? +(best.hits / floor).toFixed(2) : null,
    nA: A.length,
    nB: B.length
  };
}

/* A DETERMINISTIC PRNG, seeded from the sample itself.

   The bootstrap below has to be reproducible: a confidence interval that moves on re-run is not a
   measurement, and it would make every fixture that carries one non-deterministic — the exact failure
   `PROVENANCE-NONDETERMINISM` was written to kill. `Math.random()` is therefore not an option. */
function _seededRng(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* The MODE of a delta distribution, at second resolution.

   `estimateEventLag` scans on a 30 s grid with a ±60 s match window, so it cannot report better than
   its own coarseness — quoting its peak as the offset states the INSTRUMENT's resolution as if it were
   the DATA's. Given the coarse peak, the deltas themselves locate far tighter: with hundreds of pairs
   the mode is pinnable to seconds, and four independent sensors on the real corpus agreed to 12 s.

   Smoothed by a ±`smoothSec` window rather than taken as a bare histogram argmax, because a raw argmax
   on 1 s bins ties constantly and the tie-break is arbitrary — which is precisely how a spurious −72.5
   min was once reported as a measurement when −17.5 tied it exactly. */
function deltaModeSec(deltasSec, opts) {
  opts = opts || {};
  var smooth = opts.smoothSec != null ? opts.smoothSec : 15;
  if (!deltasSec || !deltasSec.length) return null;
  var counts = Object.create(null);
  for (var i = 0; i < deltasSec.length; i++) {
    var k = Math.round(deltasSec[i]);
    for (var o = -smooth; o <= smooth; o++) {
      var key = k + o;
      counts[key] = (counts[key] || 0) + 1;
    }
  }
  var bestV = -1;
  for (var k0 in counts) if (counts[k0] > bestV) bestV = counts[k0];
  // Every bin holding the maximum. A smoothed histogram maximum is a PLATEAU, not a point, so taking
  // a bare argmax returns whichever EDGE the iterator happened to reach first — an arbitrary answer
  // that moves with key order.
  var tied = [];
  for (var k1 in counts) if (counts[k1] === bestV) tied.push(+k1);
  if (!tied.length) return null;
  tied.sort(function (x, y) {
    return x - y;
  });
  // Split into contiguous runs: one plateau is a single estimate, but two SEPARATED clusters are a
  // genuinely bimodal distribution, and averaging across them would invent a value that no cluster
  // supports (a mid-point between -600 and +600 is not "0 s of skew", it is a refusal dressed as a
  // measurement). Each run collapses to its own centre; the runs then compete.
  var runs = [[tied[0]]];
  for (var i2 = 1; i2 < tied.length; i2++) {
    if (tied[i2] - tied[i2 - 1] <= 1) runs[runs.length - 1].push(tied[i2]);
    else runs.push([tied[i2]]);
  }
  var centres = runs.map(function (r) {
    return Math.round((r[0] + r[r.length - 1]) / 2);
  });
  // Nearest-to-zero wins, and an exact |tie| resolves to the smaller value — deterministic either
  // way. Arbitrary tie-breaking is precisely how a tied rival was once promoted to a finding.
  var best = centres[0];
  for (var i3 = 1; i3 < centres.length; i3++) {
    var c = centres[i3];
    if (Math.abs(c) < Math.abs(best) || (Math.abs(c) === Math.abs(best) && c < best)) best = c;
  }
  return best;
}

/* Refine a coarse lag to seconds, with a bootstrap interval.

   Deltas are collected only within ±`windowSec` of the coarse peak: outside that they are unrelated
   event pairs, and letting them in would drag the mode toward the centre of whatever range was
   searched. Returns null when too few pairs survive — an interval computed from a handful of pairs is
   a number without a measurement behind it. */
function refineLagByDeltaMode(aTimes, bTimes, coarseLagSec, opts) {
  opts = opts || {};
  var windowSec = opts.windowSec != null ? opts.windowSec : 360;
  /* 10, not 25. A single night carries only ~15-50 scored apneas, so a threshold tuned for the
     POOLED corpus (hundreds of pairs) can never be met per night and every channel reports "too few
     pairs" — a gate that silently rejects the whole use case it was built for. Ten pairs gives a wide
     interval, which is the honest outcome and is published as such. */
  var minPairs = opts.minPairs != null ? opts.minPairs : 10;
  var iters = opts.bootstrapIters != null ? opts.bootstrapIters : 200;
  if (coarseLagSec == null || !isFinite(coarseLagSec)) return null;
  var B = (bTimes || [])
    .filter(function (t) {
      return t != null && isFinite(t);
    })
    .sort(function (x, y) {
      return x - y;
    });
  var A = (aTimes || []).filter(function (t) {
    return t != null && isFinite(t);
  });
  if (!A.length || !B.length) return null;
  var deltas = [];
  for (var i = 0; i < A.length; i++) {
    var best = null,
      bd = Infinity;
    for (var j = 0; j < B.length; j++) {
      var d = (B[j] - A[i]) / 1000;
      var off = Math.abs(d - coarseLagSec);
      if (off <= windowSec && off < bd) {
        bd = off;
        best = d;
      }
    }
    if (best != null) deltas.push(best);
  }
  if (deltas.length < minPairs) return null;
  var mode = deltaModeSec(deltas, opts);
  // Seed from the sample so the interval is reproducible run to run and machine to machine.
  var seed = deltas.length;
  for (var s = 0; s < deltas.length; s++) seed = (seed * 31 + Math.round(deltas[s])) >>> 0;
  var rnd = _seededRng(seed),
    modes = [];
  for (var b = 0; b < iters; b++) {
    var re = new Array(deltas.length);
    for (var r = 0; r < deltas.length; r++) re[r] = deltas[(rnd() * deltas.length) | 0];
    modes.push(deltaModeSec(re, opts));
  }
  // `deltaModeSec` is typed `number | null`; a resample can in principle be empty. Coerce before the
  // comparator rather than subtracting possibly-null operands.
  modes = modes.map(function (m) {
    return m == null ? 0 : m;
  });
  modes.sort(function (x, y) {
    return x - y;
  });
  return {
    offsetSec: mode,
    ciLoSec: modes[Math.floor(modes.length * 0.025)],
    ciHiSec: modes[Math.floor(modes.length * 0.975)],
    nPairs: deltas.length
  };
}

/* FIT THE CLOCK OFFSET OF ONE NODE FROM EVERY OTHER SENSOR AVAILABLE.

   `anchor` is the suspect (the CPAP, whose clock has no user-settable time); `channels` are every
   other event stream, each from some node and some impulse. Each channel is estimated INDEPENDENTLY
   and reported separately, because that is what makes the answer auditable: on the real corpus a
   finger oximeter, a chest ECG and an arm IMU agreed within 12 s through four unrelated mechanisms,
   and seeing the three numbers side by side is what establishes that — a single blended figure would
   not.

   DEGRADES BY DESIGN. Channels are independent, so any subset works: a night with only the oximeter
   still fits, one with no partner at all reports `confident:false` with a reason rather than a
   fabricated number. A channel that cannot be estimated is RETAINED in `channels` with `usable:false`
   and why — never dropped silently, because a missing contributor is itself information (that is the
   whole lesson of the silent-zero class this suite keeps finding).

   The combined estimate is the MEDIAN of the usable channel modes, not a mean: one bad channel must
   not drag the answer, and with 3+ channels the median is immune to a single outlier. `spreadSec` is
   published alongside because agreement across independent mechanisms IS the confidence — and where
   the channels disagree, the disagreement is physiological latency (movement fires at arousal,
   desaturation trails it by circulation transit), so a small spread is expected and a large one is a
   warning, not noise to average away. */
function fitClockOffset(anchorTimes, channels, opts) {
  opts = opts || {};
  var minPeakOverFloor = opts.minPeakOverFloor != null ? opts.minPeakOverFloor : 3;
  var out = [];
  var A = (anchorTimes || []).filter(function (t) {
    return t != null && isFinite(t);
  });
  for (var i = 0; i < (channels || []).length; i++) {
    var ch = channels[i] || {};
    /** @type {any} — progressively filled: the literal initialiser would otherwise pin these fields
        to `null` and reject every later assignment. */
    var rec = {
      node: ch.node || null,
      channel: ch.channel || null,
      nEvents: (ch.times || []).length,
      usable: false,
      offsetSec: null,
      ciLoSec: null,
      ciHiSec: null,
      nPairs: null,
      peakOverFloor: null,
      reason: null
    };
    if (!A.length) rec.reason = 'no anchor events';
    else if (rec.nEvents < (opts.minEvents != null ? opts.minEvents : 5)) rec.reason = 'too few events';
    else {
      var coarse = estimateEventLag(A, ch.times, opts);
      if (!coarse) rec.reason = 'no coarse peak';
      else {
        rec.peakOverFloor = coarse.peakOverFloor;
        if (coarse.peakOverFloor == null || coarse.peakOverFloor < minPeakOverFloor) rec.reason = 'peak does not clear the floor';
        else {
          var fine = refineLagByDeltaMode(A, ch.times, coarse.lagSec, opts);
          if (!fine) rec.reason = 'too few pairs to refine';
          else if (fine.ciHiSec - fine.ciLoSec > (opts.maxCiSec != null ? opts.maxCiSec : 300)) {
            /* A DATA-DRIVEN quality gate, deliberately not an allow-list of impulse names. Sleep-STATE
               impulses (`stage_light`, `stage_deep`, …) are long segments spread across the whole
               night, so on a 20-event night they clear a peak-over-floor test at essentially arbitrary
               lags — and blending them in produced per-night answers from -80 to +60 min. What
               separates them from a real arousal marker is not their NAME but their STABILITY: a
               genuine coincidence has a repeatable mode, so its bootstrap interval is tight, while a
               chance alignment moves under resampling. Gating on CI width therefore generalises to
               sensors and impulses this code has never seen — which is the whole point, since the
               offset must be measurable on someone else's hardware, not just this deployment's. */
            rec.offsetSec = fine.offsetSec;
            rec.ciLoSec = fine.ciLoSec;
            rec.ciHiSec = fine.ciHiSec;
            rec.nPairs = fine.nPairs;
            rec.reason = 'unstable under resampling (CI ' + Math.round(fine.ciHiSec - fine.ciLoSec) + ' s)';
          } else {
            rec.usable = true;
            rec.offsetSec = fine.offsetSec;
            rec.ciLoSec = fine.ciLoSec;
            rec.ciHiSec = fine.ciHiSec;
            rec.nPairs = fine.nPairs;
          }
        }
      }
    }
    out.push(rec);
  }
  var good = out.filter(function (r) {
    return r.usable;
  });
  if (!good.length) return { offsetSec: null, spreadSec: null, confident: false, reason: 'no channel could be estimated', channels: out };
  /* AGREEMENT, not an average. A plain median over every channel that clears the floor is wrong,
     and measurably so: sleep-STAGE impulses (`stage_light`, `stage_deep`, …) are long segments spread
     across the whole night, so on a 20-event night they clear a 3x floor by chance at arbitrary lags.
     Blending them in produced per-night answers from -45 to +60 min with 7000 s "spreads" — a number
     with no measurement behind it.

     So cluster the estimates and let the clusters compete on INDEPENDENT CORROBORATION: the winner is
     the one supported by the most distinct NODES. Two unrelated sensors agreeing to within a couple of
     minutes is evidence; five channels of one node scattering is not. Ties break on channel count,
     then on tightness — deterministically, never on iteration order. */
  var sorted = good.slice().sort(function (x, y) {
    return x.offsetSec - y.offsetSec;
  });
  var tolSec = opts.agreeSec != null ? opts.agreeSec : 180;
  var clusters = [[sorted[0]]];
  for (var q = 1; q < sorted.length; q++) {
    var cur = clusters[clusters.length - 1];
    if (sorted[q].offsetSec - cur[cur.length - 1].offsetSec <= tolSec) cur.push(sorted[q]);
    else clusters.push([sorted[q]]);
  }
  var scored = clusters.map(function (c) {
    var nodes = {};
    c.forEach(function (r) {
      if (r.node) nodes[r.node] = 1;
    });
    return { c: c, nodes: Object.keys(nodes).length, width: c[c.length - 1].offsetSec - c[0].offsetSec };
  });
  /* Rank on (distinct nodes, then channels, then tightness). The comparison is STRICT-improvement, so
     when nothing separates two clusters the incumbent keeps the win — and the incumbent is `scored[0]`,
     the cluster with the SMALLEST offset, because `sorted` is ascending. Deterministic, but ARBITRARY:
     on a real tie the answer is decided by which offset happens to be numerically lower.

     Not hypothetical. 2026-07-30 produced exactly two single-channel clusters — `ECGDex/movement_onset`
     at -21.82 min and `ECGDex/autonomic_surge` at +74.92 min — identical on all three criteria (1 node,
     1 channel, 0 s width). The fit reported -21.82 with nothing to say a rival 96 minutes away was
     equally supported. Had the surge landed at -80, it would have "won" instead.

     So a tie is now REPORTED, not broken. `confident` is forced false even when the winner carries two
     corroborating nodes: "two clusters, each corroborated" is an ambiguous night, not a measured one —
     and that is precisely the case where the old code returned an arbitrary pick wearing a confidence
     flag. */
  var cmp = function (z, y) {
    return z.nodes !== y.nodes ? z.nodes - y.nodes : z.c.length !== y.c.length ? z.c.length - y.c.length : y.width - z.width;
  };
  var win = scored[0];
  for (var w = 1; w < scored.length; w++) if (cmp(scored[w], win) > 0) win = scored[w];
  var tied = scored.filter(function (z) {
    return z !== win && cmp(z, win) === 0;
  });
  var medOf = function (c) {
    var v = c
      .map(function (r) {
        return r.offsetSec;
      })
      .sort(function (x, y) {
        return x - y;
      });
    var m = v.length >> 1;
    return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
  };
  var median = medOf(win.c);
  win.c.forEach(function (r) {
    r.agreed = true;
  });
  // The rivals the tie-break could equally have chosen. Surfaced so a reader sees the disagreement
  // rather than a single number that happens to have sorted first.
  var alternativesSec = tied.map(function (z) {
    return medOf(z.c);
  });
  var tieReason = null;
  if (tied.length) {
    var everyOffsetMin = [median]
      .concat(alternativesSec)
      .map(function (s) {
        return (s / 60).toFixed(2);
      })
      .join(' / ');
    tieReason = 'ambiguous — ' + (tied.length + 1) + ' equally-supported offsets (' + everyOffsetMin + ' min); the evidence does not choose between them';
  }
  return {
    offsetSec: median,
    spreadSec: win.width,
    nChannels: win.c.length,
    nNodes: win.nodes,
    // AMBIGUOUS beats corroborated. A tie means the evidence does not pick a winner, so no number of
    // agreeing nodes rescues it — reporting one side as confident would be the fabricated authority
    // this whole estimator exists to avoid.
    ambiguous: tied.length > 0,
    alternativesSec: alternativesSec,
    // One node is an estimate; two or more DISTINCT nodes agreeing through unrelated mechanisms is a
    // measurement. Channel count alone does not qualify — five channels of one device share its faults.
    confident: win.nodes >= 2 && !tied.length,
    reason: tieReason || (win.nodes >= 2 ? null : 'only one device agrees — corroboration unavailable'),
    channels: out
  };
}

/* COINCIDENCE COUNT PER CANDIDATE LAG, exactly — the kernel of the pooled fit.

   For every lag on the grid, how many ANCHORS have at least one partner event within +/-`matchSec`
   of `t + L`. Anchors, not pairs: a burst of ten partner events around one anchor is one piece of
   evidence, and counting it ten times is the same correlated-votes error the movement-onset isolation
   rule exists to prevent.

   Computed by STABBING rather than by scanning lags. For one anchor and one partner event the set of
   lags that match is the interval [d-matchSec, d+matchSec] around their delta; the lags that match the
   ANCHOR are the UNION of those intervals over its events. Union bounds go into a difference array and
   one prefix sum yields every lag at once — O(nA·nE) total instead of O(nLags·(nA+nE)), which is what
   makes a 30-iteration in-run null affordable rather than a minute of CPU. Because the partner list is
   sorted the deltas are too, so the union is a single forward merge with no sort. */
function _coincidenceCurve(A, E, nLags, maxSec, stepSec, matchSec) {
  var diff = new Float64Array(nLags + 1);
  var span = (maxSec + matchSec) * 1000;
  for (var i = 0; i < A.length; i++) {
    var a = A[i];
    // First event that can possibly match at the most negative lag.
    var lo = 0,
      hi = E.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (E[mid] < a - span) lo = mid + 1;
      else hi = mid;
    }
    var curLo = 0,
      curHi = -1; // empty run
    for (var j = lo; j < E.length; j++) {
      var d = (E[j] - a) / 1000;
      if (d > maxSec + matchSec) break;
      var iLo = Math.ceil((d - matchSec + maxSec) / stepSec);
      var iHi = Math.floor((d + matchSec + maxSec) / stepSec);
      if (iHi < 0 || iLo > nLags - 1) continue;
      if (iLo < 0) iLo = 0;
      if (iHi > nLags - 1) iHi = nLags - 1;
      if (curHi < curLo) {
        curLo = iLo;
        curHi = iHi;
      } else if (iLo <= curHi + 1) {
        if (iHi > curHi) curHi = iHi;
      } else {
        diff[curLo] += 1;
        diff[curHi + 1] -= 1;
        curLo = iLo;
        curHi = iHi;
      }
    }
    if (curHi >= curLo) {
      diff[curLo] += 1;
      diff[curHi + 1] -= 1;
    }
  }
  var out = new Float64Array(nLags),
    run = 0;
  for (var k = 0; k < nLags; k++) {
    run += diff[k];
    out[k] = run;
  }
  return out;
}

/* Z-SCORE A CHANNEL AGAINST ITS OWN CHANCE FLOOR. The load-bearing line of the whole pooled fit.

   Raw coincidence counts are not comparable across channels: a channel with 2000 movement onsets
   scores an order of magnitude more hits at EVERY lag than one with 30 desaturations, so summing raw
   counts lets event density masquerade as evidence. Dividing each channel's excess by its own Poisson
   noise (`sqrt(mean)`, the mean taken across all scanned lags — the same floor `estimateEventLag`
   already publishes as `peakOverFloor`) makes the statistic SCALE-FREE, so a sparse-but-sharp channel
   and a dense-but-vague one are weighed by information rather than by volume. */
function _zCurve(counts) {
  var n = counts.length,
    sum = 0;
  for (var i = 0; i < n; i++) sum += counts[i];
  var mean = sum / n;
  var z = new Float64Array(n);
  if (!(mean > 0)) return z;
  var sd = Math.sqrt(mean);
  for (var j = 0; j < n; j++) z[j] = (counts[j] - mean) / sd;
  return z;
}

/* The pooled statistic and its peak. Sum of per-channel z divided by `sqrt(nChannels)`, so that under
   the chance floor the pooled value keeps unit variance whatever the channel count — which is what
   lets "1 pooled unit" be used below as the noise scale for deciding what counts as a rival peak.
   The peak is the CENTRE of its plateau, for the same reason `estimateEventLag` centres its own: a
   hard match window makes equal-scoring neighbours, and keeping the first would bias by the window. */
function _pooledPeak(zs) {
  var m = zs.length,
    n = m ? zs[0].length : 0,
    denom = Math.sqrt(m || 1);
  var Z = new Float64Array(n);
  for (var i = 0; i < n; i++) {
    var s = 0;
    for (var c = 0; c < m; c++) s += zs[c][i];
    Z[i] = s / denom;
  }
  var bi = 0;
  for (var k = 1; k < n; k++) if (Z[k] > Z[bi]) bi = k;
  var lo = bi,
    hi = bi;
  while (lo > 0 && Z[lo - 1] === Z[bi]) lo--;
  while (hi < n - 1 && Z[hi + 1] === Z[bi]) hi++;
  return { Z: Z, idx: (lo + hi) >> 1, peak: Z[bi] };
}

/* THE NULL ANCHOR SET — the same events, rearranged so that any real alignment is destroyed.

   Shuffling the GAPS rather than scattering anchors uniformly is deliberate. It preserves the count,
   the first anchor, the total span AND the inter-event interval distribution, so the null differs from
   the truth in exactly one respect: the arrangement. Uniform scatter would additionally destroy the
   anchor process's burstiness and would therefore understate the chance floor for a bursty night.

   It also earns an honest failure mode for free. If the anchors are near-PERIODIC, a gap shuffle
   reproduces almost the same point set, the null scores almost as high as the truth, and the fit
   reports low confidence — which is correct, because a periodic anchor train only determines the
   offset modulo its period. A uniform null would have hidden that ambiguity behind a confident flag. */
function _shuffledAnchors(A, rnd) {
  var n = A.length;
  if (n < 3) return A.slice();
  var gaps = [];
  for (var i = 1; i < n; i++) gaps.push(A[i] - A[i - 1]);
  for (var j = gaps.length - 1; j > 0; j--) {
    var k = (rnd() * (j + 1)) | 0;
    var t = gaps[j];
    gaps[j] = gaps[k];
    gaps[k] = t;
  }
  var out = [A[0]];
  for (var q = 0; q < gaps.length; q++) out.push(out[q] + gaps[q]);
  return out;
}

/* FIT THE CLOCK OFFSET BY POOLING EVERY CHANNEL AT ONE CANDIDATE OFFSET.

   `fitClockOffset` above estimates each channel INDEPENDENTLY, keeps the ones that clear a floor,
   clusters them by proximity and lets the clusters compete on distinct-node count. Every failure it
   has is a symptom of that shape: it computes `peakOverFloor` and a confidence interval per channel,
   REPORTS both, and then picks the winner by counting nodes — so on 2026-06-15 three weak channels
   (peaks 3.40-4.46) outvoted one strong one (desaturation, peak 6.75, CI 22 s wide) and the night was
   published as a corroborated 1.53 min when the truth was near 40.

   Pooling asks the question the other way round: slide ONE candidate offset across the night and score
   EVERY channel at it. On the real corpus (31 nights, `POOLED-CLOCK-FIT-2026-07-31-BRIEF.md`) this put
   29/29 pre-correction nights inside the expected band against 22/25 for the vote, AND resolved four
   nights where no individual channel could be estimated at all — eight weak channels together carry
   what none carries alone. That is the argument for pooling in one sentence.

   IT NEEDS NO EXCLUSION LIST. A channel carrying no timing information contributes noise at EVERY lag,
   so it cannot move the peak; `stage_*` impulses are simply included and are harmless. The
   strongest-channel rule needed them excluded by name to reach 25/25. An estimator that needs an
   allow-list of trustworthy channels is wrong the first time a node ships a new impulse.

   CONFIDENCE IS MEASURED IN-RUN, NOT THRESHOLDED. The corpus null (93 random anchor sets) puts real
   nights at Z 6.2-17.2 and null nights at 3.4-9.6 — OVERLAPPING, so no fixed Z threshold is honest and
   12 of 31 real nights sit under the null's maximum. What separates truth from chance is concentration
   across nights, not height within one. So each night calibrates against ITS OWN null: shuffle this
   night's anchor gaps `nullIters` times, refit, and report where the real peak falls against that
   night's own chance distribution. Self-calibrating, no corpus constant, and it degrades honestly on
   exactly the nights that deserve it. */

/* ══ WEARABLE-TO-WEARABLE ALIGNMENT FROM RAW ACCELEROMETERS ═══════════════════
   Everything above measures a wearable against the CPAP. Nothing measured the
   wearables against EACH OTHER, and the estimator quietly assumed they agreed.
   They do not: on this corpus the H10 and the Verity sit **~3.3 s apart on every
   phone-captured night** (24 of 24, median 3.3 s, none inside 1 s) and ~0.2 s
   apart on every box-captured night. A systematic bias, invisible for months,
   because no code ever compared them.

   Two accelerometers strapped to one body see the same turn at the same instant —
   physics, with no physiology in between — which makes ACC-vs-ACC the only
   contrast able to check this on EVERY night, rather than on the 8 of 31 where a
   sparse event channel happened to clear its null.

   WINDOWED, NOT GLOBAL — published practice, not preference. SOURCES:
     · Brønd JC, Pedersen NH, Larsen KT, Grøntved A (2021) "Temporal Alignment of Dual
       Monitor Accelerometry Recordings." Sensors 21(14):4777.
       doi:10.3390/s21144777 — windowed cross-correlation of accelerometer NORMS;
       offset AND drift modelled as linear in time.
     · "BMAR: Barometric and Motion-based Alignment and Refinement for Offline
       Signal Synchronization across Devices." arXiv:2501.16015 (2025) — coarse
       pre-align, then refine by correlating ACC in patches; explicitly motivated
       by robustness to short-term misalignment.
     · Xiao R, Ding C, Hu X (2022) "Time Synchronization of Multimodal Physiological
       Signals through Alignment of Common Signal Types." J. Imaging 8(5):120.
       doi:10.3390/jimaging8050120 — align on a COMMON signal type shared by both
       devices, agnostic to which signal it is.
     · Knapp CH, Carter GC (1976) "The Generalized Correlation Method for
       Estimation of Time Delay." IEEE Trans. ASSP 24(4):320-327.
       doi:10.1109/TASSP.1976.1162830 — reference treatment of correlation-based
       TDOA. PHAT weighting is the documented next refinement for this code.
   One
   correlation over a whole night yields one number and hides everything: it cannot
   tell a constant offset from a drifting one, and a single restless hour dominates
   it. Correlating in windows and regressing lag against time yields BOTH terms —
   intercept = offset, slope = clock drift in ppm — plus residual scatter as the
   honest quality measure. Drift is the term this corpus could never reach before:
   regressing the CPAP offset across 48 days gave -12.8 +/- 6.3 ppm, marginal at
   2 sigma, because per-night precision (~50 s) was worse than the whole 48-day
   drift (~53 s). Measured WITHIN a night, drift no longer has to fight that noise. */

/* Gravity-removed activity envelope from tri-axial acceleration.

   The devices are on different limbs in different orientations, so no axis
   corresponds to any other; only the MAGNITUDE of change is comparable — the
   correlate-the-norms convention used whenever sensor frames are unknown.
   First-differencing is the high-pass: it removes the 1 g gravity vector AND
   posture, so lying still on one side cannot masquerade as motion. `log1p`
   compression stops one violent turn from owning the night — without it the
   correlation is decided by a single event, which is a sample size of one wearing
   the costume of an 8-hour recording. */
function activityEnvelope(x, y, z, dtSec) {
  var n = Math.min(x ? x.length : 0, y ? y.length : 0, z ? z.length : 0);
  if (n < 2 || !(dtSec > 0)) return new Float64Array(0);
  var out = new Float64Array(n);
  /* ── ∅ A SAMPLE WITH NO MEASURABLE CHANGE IS NOT A MOTIONLESS ONE ────────────────────
     `log1p(d)` is 0 for a finite delta of 0, so 0 is a LEGAL reading here: the limb held still
     between these two samples. A NON-finite delta landed on that same 0, so one absent axis, or a
     NaN from the writer, published perfect stillness and `_ncc` correlated it as signal. Index 0
     has no previous sample, so it owns no first difference at all, and it carried the same
     fabricated 0. Both write NaN now. NaN sits outside this envelope's value domain, which is the
     finite non-negative reals, so no reader can mistake it for a measurement. `_ncc` already skips
     a pair where either side reads non-finite, and it refuses below 8 of them, so an absence
     travels as a smaller overlap or as a refusal — never as a correlated zero. */
  out[0] = NaN;
  for (var i = 1; i < n; i++) {
    var d = Math.abs(x[i] - x[i - 1]) + Math.abs(y[i] - y[i - 1]) + Math.abs(z[i] - z[i - 1]);
    out[i] = isFinite(d) ? Math.log1p(d) : NaN;
  }
  return out;
}

/* Pearson correlation of `a` against `b` shifted by `k`, over the VALID OVERLAP ONLY.

   Mean and variance are recomputed on exactly the samples being compared. Not
   pedantry: normalising over a whole array and then correlating a subset produced
   r = 1.044 in the prototype for this code — an impossible correlation, and the
   tell that the two were different sample sets. A similarity score that can exceed
   1 cannot be compared against a threshold or against a null. */
function _ncc(a, b, k, step) {
  step = step || 1;
  var i0 = Math.max(0, -k),
    i1 = Math.min(a.length, b.length - k);
  var n = 0,
    sa = 0,
    sb = 0;
  for (var i = i0; i < i1; i += step) {
    var u = a[i],
      v = b[i + k];
    if (!isFinite(u) || !isFinite(v)) continue;
    sa += u;
    sb += v;
    n++;
  }
  if (n < 8) return null;
  var ma = sa / n,
    mb = sb / n,
    saa = 0,
    sbb = 0,
    sab = 0;
  for (var j = i0; j < i1; j += step) {
    var p = a[j],
      q = b[j + k];
    if (!isFinite(p) || !isFinite(q)) continue;
    var da = p - ma,
      db = q - mb;
    saa += da * da;
    sbb += db * db;
    sab += da * db;
  }
  var den = Math.sqrt(saa * sbb);
  return den > 0 ? sab / den : null;
}

/* Theil-Sen robust line fit. Theil H (1950) Proc. K. Ned. Akad. Wet. 53:386-392;
   Sen PK (1968) J. Am. Stat. Assoc. 63(324):1379-1389,
   doi:10.1080/01621459.1968.10480934.

   The median of all pairwise slopes. Chosen over least squares because a
   window containing no body movement produces a lag that is pure chance, and one
   such window is enough to tilt an OLS line into a fabricated drift. Theil-Sen
   tolerates ~29 % such windows before it breaks, and it is deterministic. */
function _theilSen(xs, ys) {
  var slopes = [];
  for (var i = 0; i < xs.length; i++)
    for (var j = i + 1; j < xs.length; j++) {
      var dx = xs[j] - xs[i];
      if (Math.abs(dx) > 1e-9) slopes.push((ys[j] - ys[i]) / dx);
    }
  if (!slopes.length) return null;
  slopes.sort(function (p, q) {
    return p - q;
  });
  var m = slopes[slopes.length >> 1];
  var res = xs.map(function (x, k) {
    return ys[k] - m * x;
  });
  res.sort(function (p, q) {
    return p - q;
  });
  /* ── THE SLOPE'S OWN INTERVAL, and whether the median is an ATOM ──────────────────────────────
     A point slope with no interval beside it is the failure `WEARABLE-HOST-AXIS-FOLLOWUPS` §F7
     documented: three fits of the SAME usable windows spanning 0 → 720 ppm, and 7 of 14 nights
     returning exactly 0.0. Both are now computable here rather than discoverable later.

     `loSlope`/`hiSlope` — the standard distribution-free interval for the Theil–Sen slope: an
     order statistic of the sorted pairwise slopes, with C = z·sqrt(n(n−1)(2n+5)/18) the Kendall-S
     standard deviation (Sen PK 1968, J. Am. Stat. Assoc. 63:1379, doi:10.1080/01621459.1968.10480934;
     interval per Hollander & Wolfe, Nonparametric Statistical Methods §9.4). z = 1.96 → 95 %.

     `tieFrac` — the fraction of pairwise slopes lying EXACTLY on the median. Window lags are
     quantised (`bestK / fsHz`, an integer sample lag), so every pair drawn from one plateau
     contributes an identical slope. When those ties are the majority the median is not a location
     estimate at all, it is the plateau's value — which is precisely how "exactly 0.00 ppm" is
     manufactured on a night with no measurable trend. */
  var n = xs.length,
    N = slopes.length;
  var C = 1.96 * Math.sqrt((n * (n - 1) * (2 * n + 5)) / 18);
  // Sen's interval is expressed over the sorted PAIRWISE slopes, so the ranks are taken over N.
  var kLo = Math.max(0, Math.min(N - 1, Math.floor((N - C) / 2)));
  var kHi = Math.max(0, Math.min(N - 1, Math.ceil((N + C) / 2)));
  var ties = 0;
  for (var t = 0; t < N; t++) if (Math.abs(slopes[t] - m) <= 1e-12) ties++;
  return { slope: m, intercept: res[res.length >> 1], loSlope: slopes[kLo], hiSlope: slopes[kHi], nSlopes: N, tieFrac: ties / N };
}

/* Exact binomial upper tail P(X >= k | n, p). Small n here, so summing terms is
   both cheaper and more transparent than a normal approximation — and it does not
   quietly break at the tiny p0 values this test uses (tol/maxLag ~ 0.007). */
function _binomUpperTail(k, n, p0) {
  if (k <= 0) return 1;
  if (k > n) return 0;
  if (p0 <= 0) return 0;
  if (p0 >= 1) return 1;
  var lp = Math.log(p0),
    lq = Math.log(1 - p0),
    logC = 0,
    tail = 0;
  for (var i = 0; i <= n; i++) {
    if (i >= k) tail += Math.exp(logC + i * lp + (n - i) * lq);
    if (i < n) logC += Math.log(n - i) - Math.log(i + 1);
  }
  return Math.min(1, tail);
}

/* ALIGN TWO ENVELOPES: constant offset + clock drift, from windowed correlation.
   Degrades in one direction only — too few usable windows to fit a slope reports
   the OFFSET with `driftPpm: null`, never a slope through two points. */
function alignEnvelopes(a, b, fsHz, opts) {
  opts = opts || {};
  var winSec = opts.windowSec != null ? opts.windowSec : 600;
  var hopSec = opts.hopSec != null ? opts.hopSec : 300;
  var maxLagSec = opts.maxLagSec != null ? opts.maxLagSec : 30;
  var minR = opts.minR != null ? opts.minR : 0.2;
  var nullIters = opts.nullIters != null ? opts.nullIters : 20;
  var minWindows = opts.minWindows != null ? opts.minWindows : 4;
  /* A COUNT of surviving windows is not evidence — it is a multiple-comparisons
     trap. Each window's null admits ~1/(nullIters+1) of chance windows, so across
     143 windows about 7 survive by luck alone; the first version of this code
     called two UNRELATED nights `confident` on exactly that basis (4 of 47).
     A FRACTION threshold was the first repair and it was also wrong: on a real
     sleeping night most windows contain no movement at all, so all six box nights
     scored 6-20 % usable while agreeing to within 0.2 s — obviously measured, and
     rejected by an arbitrary cutoff.
     What actually separates signal from chance is CONCENTRATION, the same argument
     the pooled fit makes at corpus level. A chance lag is ~uniform across the
     +/-maxLag search, so the probability it lands within +/-tol of any particular
     value is tol/maxLag; k of n agreeing that closely has an exact binomial tail.
     Real: 8 of 8 within 0.1 s over a +/-30 s search — p ~ 1e-15. Chance: scattered. */
  var concTolSec = opts.concTolSec != null ? opts.concTolSec : Math.max(0.5, maxLagSec / 20);
  /** @type {any} — progressively filled; the literal initialiser would otherwise pin every field to
      `null` (or `windows` to `never[]`) and reject each later assignment. Same annotation, for the
      same reason, as `fitClockOffsetPooled`'s per-channel record below. */
  var out = {
    offsetSec: null,
    driftPpm: null,
    windows: [],
    nUsable: 0,
    nWindows: 0,
    nConcentrated: 0,
    concP: null,
    madSec: null,
    // §F7 — the drift term's own interval + why it was (or was not) published. See the fit block below.
    driftCiPpm: null,
    driftIdentifiable: false,
    driftTieFrac: null,
    driftReason: null,
    // §F7 — the spread MAD cannot report when the median sits on a tie block.
    lagSpreadSec: null,
    madDegenerate: false,
    medR: null,
    rmsResidSec: null,
    confident: false,
    underpowered: false,
    pFloor: null,
    reason: null
  };
  if (!(fsHz > 0) || !a || !b || a.length < 2 || b.length < 2) {
    out.reason = 'no data';
    return out;
  }
  /* The same 1/(N+1) floor the pooled fit publishes: a permutation p-value cannot
     go below it, so an under-shuffled run says it is underpowered rather than
     reporting a negative result it was never able to reach. Surrogate practice
     follows Louis S, Borgelt C, Gruen S (2010) Front. Comput. Neurosci. 4:127,
     doi:10.3389/fncom.2010.00127. */
  var pFloor = 1 / (nullIters + 1);
  out.pFloor = +pFloor.toFixed(4);
  out.underpowered = pFloor > 0.05;
  var W = Math.round(winSec * fsHz),
    H = Math.round(hopSec * fsHz),
    L = Math.round(maxLagSec * fsHz);
  var N = Math.min(a.length, b.length);
  if (W < 4 * L) {
    out.reason = 'window shorter than 4x the search range — the correlation cannot localise';
    return out;
  }
  var rnd = _seededRng((N * 2654435761) >>> 0);
  for (var s = 0; s + W <= N; s += H) {
    out.nWindows++;
    var av = a.subarray(s, s + W);
    var lo = Math.max(0, s - L);
    var bv = b.subarray(lo, Math.min(N, s + W + L));
    var off = s - lo;
    var bestR = -2,
      bestK = 0;
    for (var k = -L; k <= L; k++) {
      var c = _ncc(av, bv, off + k);
      if (c != null && c > bestR) {
        bestR = c;
        bestK = k;
      }
    }
    /* The window's OWN null. A quiet stretch of night correlates two noise floors
       and will happily report a lag; only a window that beats its own surrogate
       maximum is allowed to vote. */
    var nullBest = -2;
    /* The null is searched on a STRIDED lag grid. What is wanted is the chance
       MAXIMUM over the range, and that surface is smooth on the scale of the
       envelope's own autocorrelation, so ~40 samples estimate it within noise at
       1/15th the cost. Without this the function is O(nullIters x lags x window)
       per window and a six-hour night does not finish. The stride applies ONLY to
       the null — the real peak is searched at full resolution, because that one is
       the answer. */
    var stride = Math.max(1, Math.round((2 * L + 1) / 40));
    /* The null's windows are also DECIMATED. Fewer effective samples raise the
       chance-max slightly, which makes the null harder to beat — the conservative
       direction, and the only one acceptable in a significance test. Together with
       the lag stride this is what lets a six-hour night finish. */
    var nStep = Math.max(1, Math.round(W / 600));
    for (var it = 0; it < nullIters; it++) {
      var sh = 1 + ((rnd() * (bv.length - 2)) | 0);
      var rot = new Float64Array(bv.length);
      for (var q = 0; q < bv.length; q++) rot[q] = bv[(q + sh) % bv.length];
      for (var k2 = -L; k2 <= L; k2 += stride) {
        var c2 = _ncc(av, rot, off + k2, nStep);
        if (c2 != null && c2 > nullBest) nullBest = c2;
      }
    }
    var usable = bestR >= minR && bestR > nullBest;
    out.windows.push({ tSec: (s + W / 2) / fsHz, lagSec: bestK / fsHz, r: +bestR.toFixed(3), nullR: +nullBest.toFixed(3), usable: usable });
    if (usable) out.nUsable++;
  }
  var good = out.windows.filter(function (w) {
    return w.usable;
  });
  if (!good.length) {
    out.reason = 'no window beat its own null — the two streams share no detectable motion';
    return out;
  }
  var lags = good
    .map(function (w) {
      return w.lagSec;
    })
    .sort(function (p, q) {
      return p - q;
    });
  out.offsetSec = lags[lags.length >> 1];
  var rs = good
    .map(function (w) {
      return w.r;
    })
    .sort(function (p, q) {
      return p - q;
    });
  out.medR = rs[rs.length >> 1];
  var med = lags[lags.length >> 1];
  var dev = good
    .map(function (w) {
      return Math.abs(w.lagSec - med);
    })
    .sort(function (p, q) {
      return p - q;
    });
  out.madSec = +dev[dev.length >> 1].toFixed(3);
  /* ── MAD IS PRESENTED AS PRECISION AND ON A PLATEAU IT IS NOT (§F7) ────────────────────────────
     On 2026-07-26, 15 of 28 usable windows sat EXACTLY on the median, so MAD reported `0.00` while
     two windows sat 1.2 s away. That is the same quantisation that manufactures the drift atom: a
     majority tie makes the median deviation zero no matter what the rest of the distribution does.
     `madSec` is kept (it is what it is, and callers read it), but it never travels alone now —
     `lagSpreadSec` is the FULL half-range and cannot report agreement that is not there, and
     `madDegenerate` says outright that MAD is resting on a tie block. */
  out.lagSpreadSec = +dev[dev.length - 1].toFixed(3);
  out.madDegenerate = out.madSec === 0 && out.lagSpreadSec > 0;
  var conc = 0;
  for (var w2 = 0; w2 < good.length; w2++) if (Math.abs(good[w2].lagSec - med) <= concTolSec) conc++;
  out.nConcentrated = conc;
  /* One window is within tolerance of the median BY CONSTRUCTION — the median is
     one of them. Counting it would be scoring a tautology, so the test is run on
     the remaining n-1. Conservative, and it keeps the p-value meaning what it says. */
  out.concP = +_binomUpperTail(conc - 1, good.length - 1, Math.min(1, concTolSec / maxLagSec)).toExponential(2);
  if (good.length >= minWindows) {
    var ts = good.map(function (w) {
        return w.tSec;
      }),
      ls = good.map(function (w) {
        return w.lagSec;
      });
    var fit = _theilSen(ts, ls);
    if (fit) {
      var mid = (ts[0] + ts[ts.length - 1]) / 2;
      /* ── THE DRIFT TERM REFUSES UNLESS IT IS IDENTIFIABLE (WEARABLE-HOST-AXIS-FOLLOWUPS §F7) ──
         This slope was published unconditionally, and on this corpus it is not a measurement:
         three estimators over the SAME usable windows spanned 0 → 720 ppm (2026-07-29: Theil–Sen
         0.0, OLS −485.5, endpoint −720.4), 7 of 14 nights returned exactly 0.0, and −181.8 ppm
         shipped as MEASURED on 2026-07-17. A point estimate cannot say any of that about itself,
         so the interval is computed and the point estimate is gated on it.

         THE TEST IS THE INTERVAL, and only the interval: if the 95 % interval spans zero then
         neither the magnitude nor the DIRECTION of the drift is established, so there is nothing to
         publish. `driftCiPpm` is published either way, because the interval is the honest result
         even when the point estimate is not. This says "not identifiable", NOT "no drift" — an
         unidentifiable slope and a true zero are indistinguishable here, and conflating them is the
         error the whole guard exists to stop making.

         ⚠️ A TIE-FRACTION REFUSAL WAS TRIED HERE AND IS WRONG — recorded so it is not re-added.
         The reasoning was that a majority of pairwise slopes sitting exactly on the median means the
         median is a quantised plateau's tie value rather than a location estimate. It refuses the
         atom at 0.00 correctly, but it ALSO refuses a strong, correctly-measured ramp: at a planted
         900 ppm the interval is [833, 926] ppm — bracketing the truth — while tieFrac is 0.59,
         because evenly-spaced windows climbing one lag quantum at a time produce many pairs with
         identical Δt AND identical Δlag. A high tie fraction is the signature of a CLEAN quantised
         ramp at least as often as a flat one. It was caught by a surviving mutant: disabling the tie
         branch changed no test, because the interval had already refused every case that mattered.
         `tieFrac` survives as a published diagnostic and as the reason wording below — never as a
         refusal. */
      var loPpm = fit.loSlope * 1e6,
        hiPpm = fit.hiSlope * 1e6;
      out.driftCiPpm = [+loPpm.toFixed(2), +hiPpm.toFixed(2)];
      out.driftTieFrac = +fit.tieFrac.toFixed(3);
      var tied = fit.tieFrac >= 0.5;
      var spansZero = loPpm <= 0 && hiPpm >= 0;
      out.driftIdentifiable = !spansZero;
      if (out.driftIdentifiable) {
        // A lag growing by `slope` seconds per second IS the fractional frequency error.
        out.driftPpm = +(fit.slope * 1e6).toFixed(2);
        out.offsetSec = +(fit.intercept + fit.slope * mid).toFixed(3);
      } else {
        /* THE OFFSET FALLS BACK TO THE PLAIN MEDIAN LAG, and this is not defensive padding — it is
           worth 0.107 s on the sub-resolution case in the gate below (2.143 fitted vs 2.250 median).
           `intercept + slope·mid` evaluates a line whose slope was just declared unidentifiable, so
           it carries that slope's error into the one quantity this corpus finds trustworthy (offset
           median 0.20 s; |offset| > 1 s on 0 of 13 nights). On a ZERO-slope plateau the two agree
           exactly, which is why a test written only against that case cannot see this. */
        out.offsetSec = med;
        /* The wording states the tie VALUE rather than asserting it is zero. The zero plateau is the
           case the corpus kept hitting, but a tie block at a non-zero slope is reachable in principle
           and "tied at exactly zero" would then be a false sentence — the precise defect class this
           work-unit exists to remove. Naming the value is true by construction and needs no guard. */
        out.driftReason = tied
          ? 'drift NOT identifiable — ' +
            (100 * fit.tieFrac).toFixed(0) +
            '% of pairwise slopes are tied at ' +
            (fit.slope * 1e6).toFixed(2) +
            ' ppm, so the median is a quantised tie value rather than a located slope'
          : 'drift NOT identifiable — the 95% interval [' + out.driftCiPpm[0] + ', ' + out.driftCiPpm[1] + '] ppm spans zero, so not even its sign is established';
      }
      var sr = 0;
      for (var g = 0; g < ts.length; g++) {
        var e = ls[g] - (fit.intercept + fit.slope * ts[g]);
        sr += e * e;
      }
      out.rmsResidSec = +Math.sqrt(sr / ts.length).toFixed(3);
    }
  } else {
    out.reason = good.length + ' usable window(s) — too few to separate drift from offset, so offset only';
  }
  out.confident = !out.underpowered && out.nUsable >= minWindows && out.medR >= minR && out.concP <= 0.01;
  if (!out.confident && !out.underpowered) {
    if (out.nUsable < minWindows) out.reason = 'only ' + out.nUsable + ' window(s) beat their own null';
    else if (out.concP > 0.01)
      out.reason = 'the ' + out.nUsable + ' usable windows do not agree (' + conc + ' within ' + concTolSec.toFixed(1) + ' s, p=' + out.concP + ') — a real offset is ONE number';
    else if (!out.reason) out.reason = 'correlation below the floor';
  } else if (out.underpowered) out.reason = 'UNDERPOWERED — raise nullIters to >=19';
  return out;
}

/* DESATURATION ONSETS AS A TIMING FIDUCIAL, from the carried SpO2 series.

   OxyDex already detects desaturations and it is right not to use those here. `desat_event` is the
   CLINICAL definition — artifact-gated, thresholded to the ODI drop, ~7-15 events a night — because
   ODI has to be a defensible index. A timing measurement wants the opposite trade: many
   well-localised edges, shallower ones accepted, no artifact gate that removes a real fall for being
   small. Forcing one definition to serve both is how a node ends up exporting a number nobody can use
   for the other purpose, which is exactly why `timeseries.spo2` was added.

   Measured on the corpus, the apnea->desaturation transit resolved 3 nights of 39 off `desat_event`
   and 10 off a rule like this one. That rule lived in an analysis script — ungated, unswept, and
   quoting a 29 s median on its authority. This is that rule, made inspectable.

   ONSET, NOT NADIR (DESAT-ONSET-FIDUCIAL): the fall begins where the timing information is. The
   returned instant is the last sample BEFORE the descent, which is the fiducial an anchor should be
   compared against.

   HOLES BREAK THE WINDOW rather than being interpolated across. A dropout spanning a recovery would
   otherwise manufacture a fall from the pre-gap value to the post-gap one — a desaturation that never
   happened, at an instant that never happened. */
function desatOnsetsFromSeries(spo2, opts) {
  opts = opts || {};
  var dropPct = opts.dropPct != null ? opts.dropPct : 3;
  var winSec = opts.windowSec != null ? opts.windowSec : 30;
  var out = [];
  if (!spo2 || !Array.isArray(spo2.values) || spo2.t0Ms == null) return out;
  // ∅ No usable rate ⇒ no instant can be placed on the grid. A rate of 0, below 0 or not finite is no rate, and never 1 Hz.
  var hz = spo2.hz;
  if (typeof hz !== 'number' || !isFinite(hz) || !(hz > 0)) return out;
  var v = spo2.values,
    W = Math.max(1, Math.round(winSec * hz));
  for (var i = 0; i + 1 < v.length; i++) {
    var a = v[i];
    if (a == null || !isFinite(a)) continue;
    var mn = a,
      mnAt = i,
      hole = false,
      lim = Math.min(v.length - 1, i + W);
    for (var j = i + 1; j <= lim; j++) {
      var b = v[j];
      if (b == null || !isFinite(b)) {
        hole = true;
        break;
      }
      if (b < mn) {
        mn = b;
        mnAt = j;
      }
    }
    if (hole) continue;
    if (a - mn >= dropPct) {
      /* WALK BACK TO THE TOP OF THE DESCENT. `i` is merely the first index whose forward window
         happens to reach the nadir, which can be a whole window EARLY — on the planted fixture it
         stamped 27 s before the fall began, i.e. a fiducial placed in flat signal. The onset is the
         last sample before the decline, so retreat from the nadir while the series is strictly
         falling and stop at the first non-decrease. Strict `>` is deliberate: `>=` would walk back
         through the flat pre-fall plateau to the start of the recording. */
      var on = mnAt;
      while (on > 0 && v[on - 1] != null && isFinite(v[on - 1]) && v[on - 1] > v[on]) on--;
      // `on` IS the last sample before the descent — v[on] still sits at the pre-fall level and
      // v[on+1] is the first lower one. Subtracting a further sample would step into flat signal.
      out.push(spo2.t0Ms + (on * 1000) / hz);
      /* Resume PAST the nadir, not one sample on. Every index inside a long fall satisfies the drop
         test, so scanning through one desaturation would emit it dozens of times and hand a
         correlation a burst that looks like dozens of independent coincidences. */
      i = mnAt;
    }
  }
  return out;
}

/* ── DRIFT-AWARE BEAT ALIGNMENT (WEARABLE-DRIFT-FIT) ────────────────────────────────────────────
   Two body-worn devices agree on ~90 % of heartbeats — and a CONSTANT-offset fit reports 16 %,
   because they do not share a timebase across a night. Measured on 2026-07-26:

     median local correspondence, 5-min blocks   90.6 %   (chance control, +1 h: 21.3 %)
     linear drift                                5.2 ms/min = 87 ppm  →  2,264 ms over 435 min

   Two seconds exceeds an RR interval, so one offset walks off the correct beat partway through the
   night and every later beat is matched to the wrong one. Fitting ONE number to a pair that needs TWO
   is what produced the retracted "beat trains cannot align these devices" conclusion.

   So: fit the offset LOCALLY in short blocks, then regress block offset against block time — the same
   shape `alignEnvelopes` uses for accelerometer envelopes, applied to beat times, which are already
   in the node-export (`timeseries.rr.tSec` / `timeseries.ppi.tSec`) and need no contract change.

   PURE: numbers in, numbers out. `chanceCorrespondence` runs the identical search on a deliberately
   wrong alignment, because the block fit maximises the very statistic it reports — without that
   control a flat, meaningless sweep still returns a confident-looking best block. */
/* CPAP CLOCK — STEP-AWARE LONGITUDINAL OFFSET MODEL (CPAP-CLOCK-LONGITUDINAL-SEGMENT-2026-08-21).
   The per-fusion path measures a night's CPAP offset when a co-recorded reference exists; this fills the
   OTHER nights (CPAP-only) by fitting the drift WITHIN step-bounded segments, and REFUSES across steps
   and on extrapolation rather than smearing one offset over the corpus (the CPAP clock drifts AND steps
   on travel — #1606). Pure + deterministic (no Date.now); the fit never overrides a real measurement.

   nightOffsets: [{ dateMs, offsetSec, confident }]  (unanchored nights carry offsetSec:null)
   → { nights:[{ dateMs, offsetSec, source:'measured'|'interpolated'|'refused', reason? }], segments:[…] } */
var CLK_SEG = {
  STEP_ABS_SEC: 600, // a >10 min jump between adjacent anchors is a step (travel), not crystal drift
  STEP_PPM_MAX: 200, // …or an implied rate over 200 ppm between anchors — beyond any crystal
  FIT_RES_SEC: 90, // a usable segment fit leaves ≤90 s RMS residual
  FIT_PPM_MAX: 200 // …and a plausible crystal rate (|ppm| ≤ 200); else the segment is refused wholesale
};
function fitClockOffsetSegments(nightOffsets, opts) {
  opts = opts || {};
  var C = {
    STEP_ABS_SEC: opts.stepAbsSec != null ? opts.stepAbsSec : CLK_SEG.STEP_ABS_SEC,
    STEP_PPM_MAX: opts.stepPpmMax != null ? opts.stepPpmMax : CLK_SEG.STEP_PPM_MAX,
    FIT_RES_SEC: opts.fitResSec != null ? opts.fitResSec : CLK_SEG.FIT_RES_SEC,
    FIT_PPM_MAX: opts.fitPpmMax != null ? opts.fitPpmMax : CLK_SEG.FIT_PPM_MAX
  };
  /* API sweep F031 — `isFinite(null)` is true, so a night with no date passed this filter, sorted as 0,
     and could become the first anchor: the first segment then began at 0. A night with no date has no
     place on the axis, so it leaves the fit and comes back as a refusal with that reason. */
  var _dated = function (n) {
    return typeof n.dateMs === 'number' && isFinite(n.dateMs);
  };
  var undated = (nightOffsets || [])
    .filter(function (n) {
      return n && !_dated(n);
    })
    .map(function () {
      return { dateMs: null, offsetSec: null, source: 'refused', reason: 'no date on this night, so no segment can place it' };
    });
  var nights = (nightOffsets || [])
    .filter(function (n) {
      return n && _dated(n);
    })
    .slice()
    .sort(function (x, y) {
      return x.dateMs - y.dateMs;
    });
  var anchors = nights.filter(function (n) {
    return n.confident && n.offsetSec != null && isFinite(n.offsetSec);
  });
  /** @type {{nights:any[], segments:any[]}} */
  var out = { nights: [], segments: [] };
  if (!anchors.length) {
    out.nights = nights
      .map(function (n) {
        return { dateMs: n.dateMs, offsetSec: null, source: 'refused', reason: 'no confident anchor in the corpus' };
      })
      .concat(undated);
    return out;
  }
  // segment the anchors at steps
  var PPM = function (dSec, dMs) {
    return dMs > 0 ? (dSec * 1000 * 1e6) / dMs : Infinity;
  };
  var segs = [];
  var cur = [anchors[0]];
  for (var i = 1; i < anchors.length; i++) {
    var a = anchors[i - 1],
      b = anchors[i];
    var dSec = b.offsetSec - a.offsetSec,
      dMs = b.dateMs - a.dateMs;
    var isStep = Math.abs(dSec) >= C.STEP_ABS_SEC || Math.abs(PPM(dSec, dMs)) > C.STEP_PPM_MAX;
    if (isStep) {
      segs.push(cur);
      cur = [b];
    } else cur.push(b);
  }
  segs.push(cur);
  // fit each segment (least squares offsetSec vs dateMs), validate
  /** @type {{lo:number,hi:number,anchors:number,slope?:number,intercept?:number,resRmsSec?:number,ppm?:number,ok:boolean,reason:(string|null)}[]} */
  var fitted = segs.map(function (s) {
    var lo = s[0].dateMs,
      hi = s[s.length - 1].dateMs;
    if (s.length < 2) return { lo: lo, hi: hi, anchors: s.length, ok: false, reason: 'single-anchor segment (drift not fittable)' };
    var n = s.length,
      mx = 0,
      my = 0;
    for (var j = 0; j < n; j++) {
      mx += s[j].dateMs;
      my += s[j].offsetSec;
    }
    mx /= n;
    my /= n;
    var sxx = 0,
      sxy = 0;
    for (j = 0; j < n; j++) {
      var dx = s[j].dateMs - mx;
      sxx += dx * dx;
      sxy += dx * (s[j].offsetSec - my);
    }
    var slope = sxx > 0 ? sxy / sxx : 0,
      icept = my - slope * mx;
    var ss = 0;
    for (j = 0; j < n; j++) {
      var e = s[j].offsetSec - (icept + slope * s[j].dateMs);
      ss += e * e;
    }
    var resRms = Math.sqrt(ss / n);
    var ppm = PPM(slope, 1); // slope is seconds of offset for each ms, so the unit is the one of the step test above
    var ok = resRms <= C.FIT_RES_SEC && Math.abs(ppm) <= C.FIT_PPM_MAX;
    return {
      lo: lo,
      hi: hi,
      anchors: n,
      slope: slope,
      intercept: icept,
      resRmsSec: Math.round(resRms * 100) / 100,
      ppm: Math.round(ppm * 100) / 100,
      ok: ok,
      reason: ok ? null : resRms > C.FIT_RES_SEC ? 'segment fit residual too large (' + resRms.toFixed(0) + ' s)' : 'implied rate implausible (' + ppm.toFixed(0) + ' ppm)'
    };
  });
  out.segments = fitted;
  var segFor = function (ms) {
    for (var k = 0; k < segs.length; k++) if (ms >= fitted[k].lo && ms <= fitted[k].hi) return fitted[k];
    return null;
  };
  var anchorAt = {};
  anchors.forEach(function (an) {
    anchorAt[an.dateMs] = an.offsetSec;
  });
  out.nights = nights.map(function (nn) {
    if (Object.prototype.hasOwnProperty.call(anchorAt, nn.dateMs)) {
      return { dateMs: nn.dateMs, offsetSec: anchorAt[nn.dateMs], source: 'measured', reason: null };
    }
    var sg = segFor(nn.dateMs); // only matches INSIDE a segment's anchor span (no extrapolation)
    if (!sg) return { dateMs: nn.dateMs, offsetSec: null, source: 'refused', reason: 'outside all fitted segments (extrapolation refused)' };
    if (!sg.ok || sg.intercept == null || sg.slope == null) return { dateMs: nn.dateMs, offsetSec: null, source: 'refused', reason: sg.reason };
    var off = sg.intercept + sg.slope * nn.dateMs;
    return { dateMs: nn.dateMs, offsetSec: Math.round(off * 100) / 100, source: 'interpolated', reason: null };
  });
  out.nights = out.nights.concat(undated);
  return out;
}

/* The k-th smallest of `a`, in place, by Hoare partitioning — identical to `a.slice().sort()[k]` for
   every input, because the k-th order statistic of a multiset is a property of the multiset and not of
   the algorithm that finds it. Used where only a few order statistics of a list are read, so paying
   O(n log n) to sort the whole thing is work thrown away. Deterministic: a MIDPOINT pivot, never a
   random one, because a fit that reads a different number on a re-run is not a fit. */
function _selectNth(a, k, n) {
  var lo = 0,
    hi = (n == null ? a.length : n) - 1;
  if (k < 0) k = 0;
  if (k > hi) k = hi;
  while (lo < hi) {
    var p = a[(lo + hi) >> 1],
      i = lo,
      j = hi;
    while (i <= j) {
      while (a[i] < p) i++;
      while (a[j] > p) j--;
      if (i <= j) {
        var t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return a[k];
  }
  return a[lo];
}

function fitClockDrift(aTimes, bTimes, opts) {
  opts = opts || {};
  var blockMs = opts.blockMs != null ? opts.blockMs : 300000;
  var searchMs = opts.searchMs != null ? opts.searchMs : 3000;
  var stepMs = opts.stepMs != null ? opts.stepMs : 20;
  var tolMs = opts.tolMs != null ? opts.tolMs : 80;
  var minBeats = opts.minBeats != null ? opts.minBeats : 30;
  var minBlocks = opts.minBlocks != null ? opts.minBlocks : 5;
  var A = (aTimes || [])
    .filter(function (t) {
      return t != null && isFinite(t);
    })
    .sort(function (x, y) {
      return x - y;
    });
  var B = (bTimes || [])
    .filter(function (t) {
      return t != null && isFinite(t);
    })
    .sort(function (x, y) {
      return x - y;
    });
  if (A.length < minBeats * 2 || B.length < minBeats * 2) return { offsetMs: null, driftPpm: null, confident: false, reason: 'too few beats' };

  /* Correspondence of one block at one offset: fraction of A-beats whose nearest B-beat sits within
     tolMs of the block's OWN median delta. Centring on the median rather than zero is what makes this
     measure agreement instead of the acceptance window's width. */
  var _ptr = null, // per-beat neighbour index, live only for the duration of one block's offset sweep
    _dl = null; // delta buffer, reused across the sweep instead of reallocated per offset

  function corrAt(bA, off) {
    if (bA.length < minBeats) return null;
    /* A PREALLOCATED BUFFER AND A MONOMORPHIC `bd`, which is where the time actually went. Measured by
       --cpu-prof: 93.7 % of the fit was corrAt's OWN body, not its callees — so neither the binary
       search nor the sort was the cost, and an op count that said otherwise was wrong by 5x. Two
       shapes in this loop defeat the optimiser: `dl` grew by `push` 314 times per offset (~25k arrays
       per block sweep), and `bd` held `null | number`, making every `bd == null` and `Math.abs(bd)`
       polymorphic. The buffer is allocated once per sweep and reused; `bd` is a number with a separate
       `found` flag. Values are unchanged — same deltas, same order, same count. */
    if (_dl === null || _dl.length < bA.length) _dl = new Float64Array(bA.length);
    var dl = _dl,
      dn = 0;
    for (var i = 0; i < bA.length; i++) {
      var x = bA[i] + off,
        bd = 0,
        found = false;
      /* THE NEIGHBOUR POINTER IS CARRIED ACROSS THE OFFSET SWEEP, not re-found per offset. `off` only
         ever INCREASES within a block's sweep and `B` is sorted, so `x = bA[i] + off` increases too and
         the first index with `B[lo] >= x` is monotone non-decreasing in `off`. The binary search ran
         ~15 steps for every (beat, offset) pair — 301 times per beat per block — to recompute something
         that advances about 7 places over the entire sweep (a 6 s window at ~900 ms between beats).
         `_ptr` holds each beat's index; it is seeded by one binary search at the sweep's first offset
         and advanced from there. The SET of indices examined, and therefore `bd`, is unchanged. */
      var lo;
      if (_ptr === null || _ptr[i] < 0) {
        lo = 0;
        var hi = B.length - 1;
        while (lo < hi) {
          var mid = (lo + hi) >> 1;
          if (B[mid] < x) lo = mid + 1;
          else hi = mid;
        }
      } else {
        /* Advance, then retreat — the retreat costs nothing on an ascending sweep and keeps the
           invariant exact for any call order, so a future caller that walks offsets DOWNWARD still
           gets the same `lo` the binary search would have returned. */
        lo = _ptr[i];
        while (lo < B.length - 1 && B[lo] < x) lo++;
        while (lo > 0 && B[lo - 1] >= x) lo--;
      }
      var kEnd = lo + 2 < B.length ? lo + 2 : B.length;
      for (var k = lo - 2 > 0 ? lo - 2 : 0; k < kEnd; k++) {
        var q = B[k] - x,
          aq = q < 0 ? -q : q;
        if (!found || aq < (bd < 0 ? -bd : bd)) {
          bd = q;
          found = true;
        }
      }
      if (found) dl[dn++] = bd;
      if (_ptr !== null) _ptr[i] = lo;
    }
    if (dn < minBeats) return null;
    /* ORDER STATISTICS, NOT A SORT. Only three elements of the sorted list are ever read — the median
       and the two quartiles — so selecting them is O(n) where sorting is O(n log n), and the VALUE is
       identical: the k-th order statistic of a multiset IS `sorted[k]`, whatever the algorithm. This
       was 29 % of the fit's cost, paid 301 times per block to read three numbers. */
    /* The buffer may be LONGER than the run just filled, so every order statistic and the hit count
       are taken over the filled prefix `dn` — exactly the length the old `dl` array had. */
    var med = _selectNth(dl, Math.floor(dn / 2), dn);
    var q75 = _selectNth(dl, Math.floor(dn * 0.75), dn);
    var q25 = _selectNth(dl, Math.floor(dn * 0.25), dn);
    var hit = 0;
    for (var j = 0; j < dn; j++) {
      var d0 = dl[j] - med;
      if ((d0 < 0 ? -d0 : d0) <= tolMs) hit++;
    }
    return { frac: hit / bA.length, med: med, iqr: q75 - q25 };
  }

  function runBlocks(bias) {
    var rows = [];
    /* A IS SORTED, so each block's beats are a CONTIGUOUS RUN and the scan never needs to restart. The
       full `for (i = 0; i < A.length; i++)` test per block made collection O(|A| x blocks) — 84 passes
       over 26k beats to pick out ~314 each time. `_from` carries the run's start forward, making the
       whole collection O(|A| + blocks). The beats collected are identical, in the same order. */
    var _from = 0;
    for (var s = A[0]; s + blockMs < A[A.length - 1]; s += blockMs) {
      var bA = [];
      while (_from < A.length && A[_from] < s) _from++;
      for (var i = _from; i < A.length && A[i] < s + blockMs; i++) bA.push(A[i]);
      /* SUPPORT CENTROID, not argmax. Correspondence is FLAT over a plateau roughly `tolMs` wide —
         every offset inside it keeps the same beats matched — so the argmax lands arbitrarily within
         it and a planted control shows the resulting bias (measured: ~330 ms on a 20 ms grid).
         Averaging the offsets that share the peak takes the plateau's centre instead. Same fix
         POOLED-CLOCK-FIT applied after its own planted-offset control caught a 37 s argmax bias. */
      var peak = -1,
        acc = 0,
        accN = 0,
        pIqr = null;
      /* ONE SWEEP, ONE POINTER SET. `null` makes the first `corrAt` of this block seed itself by binary
         search; the array then carries each beat's neighbour index across the block's own ascending
         offsets. It is cleared after the sweep so a later caller can never inherit indices measured
         against a different block's beats — that would be a silent wrong answer rather than a crash. */
      /* ONE SWEEP, ONE POINTER SET, seeded lazily per beat. `-1` means "not yet located", so the first
         `corrAt` of this block pays one binary search per beat and every later offset advances from
         there. Re-allocated per block so a pointer measured against one block's beats can never be
         inherited by another's — that would be a silent wrong answer rather than a crash. */
      _ptr = bA.length ? new Int32Array(bA.length).fill(-1) : null;
      _dl = null;
      for (var o = bias - searchMs; o <= bias + searchMs; o += stepMs) {
        var r = corrAt(bA, o);
        if (!r) continue;
        if (r.frac > peak + 1e-9) {
          peak = r.frac;
          acc = o;
          accN = 1;
          pIqr = r.iqr;
        } else if (Math.abs(r.frac - peak) <= 1e-9) {
          acc += o;
          accN++;
        }
      }
      /* The offset is fitted from the block's beats, so it describes the block's MIDPOINT, not its
         start — regressing it against the start would tilt the drift by half a block. */
      if (accN > 0) rows.push({ tMs: s + blockMs / 2, off: acc / accN, frac: peak, iqr: pIqr });
    }
    return rows;
  }

  var rows = runBlocks(0);
  if (rows.length < minBlocks) return { offsetMs: null, driftPpm: null, confident: false, reason: 'too few usable blocks', blocks: rows.length };
  /* NOT UNWRAPPED — a KNOWN LIMITATION, measured rather than assumed.
     CROSS-DEVICE-DRIFT-AND-CLOSURE §2.2 showed the per-block offset is a PHASE: two periodic beat
     trains give a coincidence comb one RR apart, so as the true offset drifts past a tooth the argmax
     falls back exactly one RR and the raw series saws. Confirmed here — 3 jumps of one-to-two RR
     across 87 blocks on 2026-07-27, where the drift reads 45.9 ppm unwrapped-not and 97.2 unwrapped.

     A naive per-pair unwrap was implemented and MEASURED TO BE WORSE: greedily stepping each block by
     whole RRs to minimise its jump degraded three-source closure from 101/101/58 ppm to
     -266/209/-202. A single wrong multiple on a weakly-locking pair propagates through the cumulative
     sum forever. That is §2.3's point — where a pair locks poorly the phase is undersampled and the
     unwrap picks the wrong tooth — and §5's open item: the unwrap must use the closure constraint
     across all three pairs JOINTLY, which is over-determined and can reject a bad multiple.

     So this returns a drift that may carry sawtooth, and `unwrapSteps` is NOT reported because no
     unwrap is performed. Per that brief's §6 guardrail, a ppm figure from this function is not
     evidence unless a closure residual is quoted beside it. */
  var fr = rows
    .map(function (r) {
      return r.frac;
    })
    .sort(function (x, y) {
      return x - y;
    });
  var medFrac = fr[Math.floor(fr.length / 2)];
  // CHANCE CONTROL — identical search on a deliberately wrong alignment.
  var ctlRows = runBlocks(opts.controlMs != null ? opts.controlMs : 3600000);
  var cf = ctlRows
    .map(function (r) {
      return r.frac;
    })
    .sort(function (x, y) {
      return x - y;
    });
  var chance = cf.length ? cf[Math.floor(cf.length / 2)] : null;

  // Linear regression of block offset on block time → offset at t0 + drift.
  var n = rows.length,
    mx = 0,
    my = 0;
  for (var i2 = 0; i2 < n; i2++) {
    mx += rows[i2].tMs;
    my += rows[i2].off;
  }
  mx /= n;
  my /= n;
  var num = 0,
    den = 0;
  for (var i3 = 0; i3 < n; i3++) {
    num += (rows[i3].tMs - mx) * (rows[i3].off - my);
    den += (rows[i3].tMs - mx) * (rows[i3].tMs - mx);
  }
  var slope = den ? num / den : 0; // ms of offset per ms of elapsed time
  /* `pIqr` starts null, so a block that scored no offset can carry one through. Collected with an
     explicit loop rather than map/filter/sort: a null reaching the comparator silently reorders the
     median, and the filter does not narrow the type for the checker either. */
  /** @type {number[]} */
  /* The wrapped-residual fit (see _wrappedSlopeFit) — reported BESIDE the raw regression rather than
     replacing it, so the two can be compared on real data and the raw one stays available for the
     nights where the phase is undersampled and wrapping buys nothing. */
  var _d2 = [];
  for (var u2 = 1; u2 < A.length; u2++) {
    var dd2 = A[u2] - A[u2 - 1];
    if (dd2 > 200 && dd2 < 3000) _d2.push(dd2);
  }
  _d2.sort(function (x, y) {
    return x - y;
  });
  var _rrMs = _d2.length ? _d2[Math.floor(_d2.length / 2)] : null;
  var _wrapped = _rrMs ? _wrappedSlopeFit(rows, _rrMs, opts) : null;

  var iq = [];
  for (var i4 = 0; i4 < rows.length; i4++) {
    var iv = rows[i4].iqr;
    if (iv != null && isFinite(iv)) iq.push(iv);
  }
  iq.sort(function (x, y) {
    return x - y;
  });
  var _h = (function () {
    if (rows.length < 6) return null;
    /* ONLY WHEN THERE IS A TREND TO BE LINEAR ABOUT. A slope-ratio test is meaningless on a fit whose
       true drift is ~0: the two halves then measure noise around zero, their ratio is random and their
       signs are a coin flip, so the test refuses the CLEANEST case there is — a perfectly aligned pair
       with a constant offset. (Caught by the existing planted-1.5 s-offset fixture, which is exactly
       that case and which this gate failed on its first draft.) Require the excursion the fit CLAIMS
       to clear the scatter it sits in before asking about its shape; below that, curvature is not
       measurable and the leg stays silent rather than convicting. */
    var _resid = _wrapped && _wrapped.residRmsMs != null ? _wrapped.residRmsMs : null;
    if (_resid == null) return null;
    var _span = rows[rows.length - 1].tMs - rows[0].tMs;
    if (!(Math.abs(slope) * _span > 3 * _resid)) return null;
    var mid = Math.floor(rows.length / 2);
    var fit = function (rs) {
      var n = rs.length;
      if (n < 3) return null;
      var sx = 0,
        sy = 0;
      rs.forEach(function (r) {
        sx += r.tMs;
        sy += r.off;
      });
      var mxx = sx / n,
        myy = sy / n,
        num = 0,
        den = 0;
      rs.forEach(function (r) {
        num += (r.tMs - mxx) * (r.off - myy);
        den += (r.tMs - mxx) * (r.tMs - mxx);
      });
      return den > 0 ? (num / den) * 1e6 : null;
    };
    var a = fit(rows.slice(0, mid)),
      b = fit(rows.slice(mid));
    if (a == null || b == null) return null;
    var lo = Math.min(Math.abs(a), Math.abs(b)),
      hi = Math.max(Math.abs(a), Math.abs(b));
    return { firstPpm: +a.toFixed(1), secondPpm: +b.toFixed(1), sameSign: a * b > 0, ratio: hi > 0 ? +(lo / hi).toFixed(3) : null };
  })();
  return {
    /* THE SERIES THE FIT WAS MADE FROM, which was being discarded. `off` at `tMs` is a PHASE series —
       the only input from which this leg's own rate uncertainty can be measured. Without it a consumer
       can see the slope but not how far to trust it, which is precisely what left `fitClockClosure`
       with a tolerance guessed from magnitude (`0.25 * maxleg`) rather than derived from precision.
       Measured: closure error is UNCORRELATED with leg magnitude (r = -0.24 over the corpus), so the
       proportional model has no support; and naive OLS on these blocks underestimates the observed
       closure noise 10x, because consecutive block offsets share the same wander and OLS assumes
       independent residuals. A correlation-safe uncertainty needs the series, not a summary of it. */
    /* CURVATURE — a linearity check the beat-match statistic structurally cannot make.
       `confident` used to certify a fit on correspondence alone: how often the blocks agree about
       WHICH beat pairs with which. That measures whether the pairing is real, not whether the offset
       walks in a straight line, so a smoothly DECELERATING clock walk certified as a linear drift
       (measured 2026-09-12: −137 ppm, confident:true, over a 0 → −2,030 ms decelerating walk; the
       same shape on 08-26). A line has the SAME slope in both halves of its own blocks; a walk that
       flattens does not. Split the fitted blocks, fit each half, and compare.
       The ratio bound is deliberately loose (1/3) and is NOT corpus-tuned — it is set to refuse the
       shape (a half that has flattened toward zero, or reversed) rather than to grade a fit. */
    _halves: _h,
    blocks_: rows.map(function (b) {
      return { tMs: b.tMs, off: b.off };
    }),
    offsetMs: my + slope * (A[0] - mx),
    driftPpm: slope * 1e6,
    medianCorrespondence: medFrac,
    chanceCorrespondence: chance,
    medianIqrMs: iq.length ? iq[Math.floor(iq.length / 2)] : null,
    blocks: n,
    rrMs: _rrMs,
    /* PHASE-AWARE alternative to `driftPpm`: same blocks, scored modulo one RR so a whole-RR argmax
       fallback costs nothing. `wrappedConcentration` near 1 means every block agrees on the phase;
       low values are the undersampled case where the number is not a measurement. */
    wrappedDriftPpm: _wrapped ? _wrapped.driftPpm : null,
    wrappedConcentration: _wrapped ? _wrapped.concentration : null,
    wrappedResidRmsMs: _wrapped ? _wrapped.residRmsMs : null,
    spanMin: Math.round((A[A.length - 1] - A[0]) / 60000),
    /* The search window BOUNDS what drift can be seen: a pair drifting faster than this walks out of
       range mid-night and the regression flattens toward zero (measured: a planted 250 ppm reads 49).
       Published so a caller can tell "no drift" from "drift beyond my reach" — the distinction a bare
       number hides. */
    /* Over the FITTED BLOCK span, not A's full span. Using A's span understates the reach of a fit
       that only spans part of the recording, and the error is in the dangerous direction: on
       2026-09-12 A spans 387 min while the fitted blocks span 270, so reach read 129 ppm against a
       true 185 and a −137 ppm walk was reported as "beyond my reach" while sitting well inside the
       search window. The bound belongs to the blocks that were actually fitted. */
    maxDriftPpm: (function () {
      var f = rows.length ? rows[0].tMs : null,
        l = rows.length ? rows[rows.length - 1].tMs : null;
      return f != null && l > f ? (searchMs / (l - f)) * 1e6 : null;
    })(),
    /* Correspondence must beat its OWN chance control by a clear margin — the block fit maximises the
       statistic it reports, so "high" alone means nothing. 2x is deliberately conservative: the
       measured pair sits at 90.6 % vs 21.3 %, a 4.3x margin. */
    /* BOTH legs, and they answer different questions. Correspondence says the PAIRING is real; the
       curvature says the walk is a LINE. A fit can pass the first and fail the second — that is
       exactly the decelerating walk this gate was added for — and certifying it as a drift rate
       publishes a ppm for something that is not a constant-rate clock. */
    confident: chance != null && medFrac >= 2 * chance && medFrac >= 0.5 && !(_h && (!_h.sameSign || (_h.ratio != null && _h.ratio < 1 / 3))),
    reason:
      chance == null
        ? 'no control blocks'
        : medFrac < 2 * chance
          ? 'correspondence does not clear its own chance control'
          : _h && !_h.sameSign
            ? 'the two halves of the fit drift in OPPOSITE directions — not a constant rate'
            : _h && _h.ratio != null && _h.ratio < 1 / 3
              ? 'the fit CURVES: half-slopes ' + _h.firstPpm + ' / ' + _h.secondPpm + ' ppm (ratio ' + _h.ratio + ') — a walk, not a drift'
              : null,
    perBlock: rows
  };
}

/* ── CLOSURE TEST over three or more beat sources (WEARABLE-DRIFT-FIT-FOLLOWUPS) ─────────────────
   For any three clocks the pairwise drifts must sum to zero identically:

       d(A,B) + d(B,C) + d(C,A) ≡ 0        because (dA−dB)+(dB−dC)+(dC−dA) = 0

   So a non-zero CLOSURE ERROR proves at least one pairwise fit is wrong — **with no reference clock
   and no ground truth**, which is precisely what a pairwise fit cannot do for itself. On the real
   2026-07-26 trio it reads 100.9 ppm against an identity of 0, and independently condemns the two
   O2Ring legs that a correspondence check also flags (47 % / 49 % against a ~20 % chance floor).

   THE BLIND SPOT, found by a planted control that REFUSED to fire. Closure tests the MEASUREMENTS,
   never the clocks. A device whose clock is genuinely wrong — stepped mid-night by a re-sync, say —
   is measured FAITHFULLY by both of its pairs, and the error cancels: the identity holds for any dC
   whatsoever. A planted 900 ms step left closure at −0.10 ppm. So closure catches a BAD FIT and is
   structurally incapable of catching a bad clock that both pairs agree about; only degrading a
   source until its fits became unreliable made it fire (−50.6 ppm, both weak legs named).

   It is a CONSISTENCY test, not an attribution: with three clocks a closure violation says "one of
   these MEASUREMENTS is wrong" and cannot say which. Pair it with each leg's own `confident` flag — the leg
   that fails both is the suspect. Attempting more (a three-cornered-hat variance decomposition) on
   legs this weak returns a NEGATIVE variance and a reconstruction that disagrees with its own input;
   that was tried and is not shipped. */
/* ── WRAPPED-RESIDUAL SLOPE FIT — the unwrap that cannot propagate ───────────────────────────────
   The per-block offset is a PHASE on a comb one RR wide (CROSS-DEVICE-DRIFT-AND-CLOSURE §2.2), so a
   raw slope measures the sawtooth. The obvious repair — walk the series and step each block by whole
   RRs to minimise its jump — was implemented and MEASURED TO BE WORSE: three-source closure went from
   101/101/58 ppm to −266/209/−202, because a single wrong multiple on a weakly-locking pair rides the
   cumulative sum for the rest of the night.

   The defect is sequential accumulation, so remove it. Do not unwrap at all: grid-search the SLOPE and
   score each candidate by its residuals taken MODULO one RR. A whole-RR fallback then costs nothing —
   it wraps to the same residual — while a wrong slope misaligns every block at once. No step can
   propagate because no step is ever taken.

   MEASURED, AND IT DOES NOT YET WORK ON THIS CORPUS — shipped as a DIAGNOSTIC, not as the answer.
   `concentration` is the falsifier: 1 means every block agrees on the phase, and on real nights it
   reads 0.15-0.59. Wrapped residuals that near-uniform have nothing to lock onto, so the wrapped slope
   is no better than the raw one (three-source closure across a 3x3 sweep of blockMs x tolMs came out
   77, -164, -44, -10, 268, 0, 70, -142, -451 ppm — one value lands on zero, and picking it from nine
   tries scattered +-450 would be cherry-picking). Concentration rises with block length (0.29 at 5 min
   to 0.59 at 15 min) exactly as more beats per block predicts, which locates the blocker: it is the
   PRECISION OF THE PER-BLOCK OFFSET relative to one RR, not the unwrap algorithm. Until a block offset
   is good to well under an RR, no unwrap — sequential or phase-regressed — has a signal to unwrap.

   So `driftPpm` remains the raw regression and `wrappedDriftPpm` rides beside it with its own
   concentration, so a caller can see both and trust neither without a closure residual.

   This is ordinary phase regression, and it leaves CLOSURE INTACT AS A FREE CHECK: each pair is fitted
   independently, so d(A,B)+d(B,C)+d(C,A) is still an over-determined constraint that the fit never
   used and therefore cannot have fabricated. (Enforcing closure inside the fit would make it exact by
   construction and destroy it as evidence — the reason the joint solve below is reported SEPARATELY.) */
function _wrappedSlopeFit(rows, rrMs, opts) {
  opts = opts || {};
  if (!rows || rows.length < 4 || !(rrMs > 0)) return null;
  var t0 = rows[0].tMs;
  var maxPpm = opts.maxSlopePpm != null ? opts.maxSlopePpm : 400;
  var stepPpm = opts.slopeStepPpm != null ? opts.slopeStepPpm : 0.5;
  var wrap = function (v) {
    var w = v - rrMs * Math.round(v / rrMs);
    return w;
  };
  var best = null;
  for (var ppm = -maxPpm; ppm <= maxPpm; ppm += stepPpm) {
    var sl = ppm / 1e6; // ms of offset per ms of elapsed time
    /* The intercept is itself only known modulo RR, so it must be fitted too — solved as a circular
       mean of the wrapped residuals rather than a second grid, which keeps this O(slopes × blocks). */
    var sx = 0,
      sy = 0;
    for (var i = 0; i < rows.length; i++) {
      var ang = (2 * Math.PI * (rows[i].off - sl * (rows[i].tMs - t0))) / rrMs;
      sx += Math.cos(ang);
      sy += Math.sin(ang);
    }
    var phase = (Math.atan2(sy, sx) / (2 * Math.PI)) * rrMs;
    var cost = 0;
    for (var j = 0; j < rows.length; j++) {
      var r = wrap(rows[j].off - sl * (rows[j].tMs - t0) - phase);
      cost += r * r;
    }
    /* Concentration of the wrapped residuals — 1 = every block agrees, 0 = uniform around the circle.
       Reported because a low-concentration "best" slope is the undersampled-phase case §2.3 warns
       about, where the answer is a broken unwrap wearing ppm units. */
    var R = Math.sqrt(sx * sx + sy * sy) / rows.length;
    if (!best || cost < best.cost) best = { ppm: ppm, cost: cost, phaseMs: phase, concentration: R };
  }
  if (!best) return null;
  var rms = Math.sqrt(best.cost / rows.length);
  return { driftPpm: best.ppm, offsetMs: best.phaseMs, residRmsMs: rms, concentration: best.concentration, blocks: rows.length };
}

/* ── CROSS-NODE HR AGREEMENT (2026-08-13) ────────────────────────────────────────────────────────
   THE CHECK THIS SUITE DID NOT HAVE, AND THE TWO BUGS THAT PROVED IT WAS MISSING. On 2026-08-13
   `ppgdex-dsp.js` was found to (a) resolve the WRONG OPTICAL POLARITY on 10 of 20 real nights and
   (b) LOCK `correctRR` to a stale reference and emit a constant interval series for 25 minutes at a
   time. Both shipped past five green PpgDex fixtures, and neither was findable inside the node: a
   polarity flip is COMMON-MODE across all three LEDs, and a locked reference is SELF-CONSISTENT.
   What found them was comparing PpgDex against the simultaneous ECG and the ring — which is this
   layer's whole reason to exist, and which nothing was doing.

   THE RULE IS THE ONE GNSS INTEGRITY MONITORING (RAIM) STATES: redundancy DETECTS a fault, but
   ISOLATING which source is at fault needs one more source than detecting it. Two sources that
   disagree name a PAIR, never a culprit — an error made by hand during that investigation and
   corrected only by bringing in the third sensor. So:

       2 sources → `detected` may be true, `adjudicated` is FALSE and `outlier` is null
       3+        → the outlier is the source furthest from the MEDIAN, and it is named

   Alignment is on ABSOLUTE time, never on an epoch index: each node carries its own
   `startEpochMs` and they differ by up to 24 minutes on this corpus, so comparing `tMin` across
   nodes compares different moments (also made by hand, also corrected). A source with no epoch
   inside `tolMs` of the reference instant does not vote — it is absent, not agreeing.

   Consistent with this file's existing stance on disagreement: it publishes every source and the
   spread and says plainly when they disagree. It does NOT average, and it does NOT repair a node. */
var HR_AGREE_TOL_BPM = 15; // a disagreement worth naming; sleep HR moves far less than this between sensors
var HR_AGREE_ALIGN_MS = 150000; // ±2.5 min — half a 5-minute epoch, so an epoch matches at most one
/* A TRUNCATED EPOCH IS NOT A MEASUREMENT, and every node emits them without saying so. At a recording
   boundary the last (or first) 5-minute epoch may hold seconds of data, yet it carries an `hr` that
   looks exactly like a full one — normal rmssd, normal sdnn, nothing marking it. Measured on this
   corpus: 15 of 2275 epochs hold under a quarter of their own night's median beat count, and ALL
   FIFTEEN are ECGDex, so this is a systematic edge effect rather than chance. The worst reports
   122.4 bpm from 24 beats where its neighbours hold 261-287 and read 56 — a strap coming off, scored
   as tachycardia.
   Such an epoch is DROPPED from the comparison rather than flagged: it is a fragment, and a
   disagreement with a fragment says nothing about either sensor. `beats` is already on every epoch,
   so this needs no new emitter field — only for someone to read it. */
var HR_AGREE_MIN_BEAT_FRAC = 0.25; // of that source's own median epoch beat count

function hrAgreement(sources, opts) {
  opts = opts || {};
  var tol = opts.tolBpm != null ? opts.tolBpm : HR_AGREE_TOL_BPM;
  var alignMs = opts.alignMs != null ? opts.alignMs : HR_AGREE_ALIGN_MS;
  var src = (sources || []).filter(function (s) {
    return s && s.node && s.epochs && s.epochs.length;
  });
  if (src.length < 2) return { ok: false, reason: 'need >=2 sources with epochs', sources: src.length };

  // index each source by absolute instant, dropping fragments (see HR_AGREE_MIN_BEAT_FRAC)
  var minFrac = opts.minBeatFrac != null ? opts.minBeatFrac : HR_AGREE_MIN_BEAT_FRAC;
  var dropped = 0;
  var idx = src.map(function (s) {
    var all = [];
    for (var i = 0; i < s.epochs.length; i++) {
      var e = s.epochs[i];
      // Number.isFinite, never the global: isFinite(null) is TRUE, so an unmeasured epoch (hr:null, or tMs:null
      // on a date-unknown record) voted as 0 bpm or at instant 0 (§∅).
      if (e && Number.isFinite(e.tMs) && Number.isFinite(e.hr)) all.push({ t: e.tMs, hr: e.hr, beats: Number.isFinite(e.beats) ? e.beats : null });
    }
    // Median beat count of THIS source — the yardstick has to be per-node, since the three sensors
    // have different pulse counts per epoch and a shared constant would mis-scale two of them.
    var bs = all
      .map(function (x) {
        return x.beats;
      })
      .filter(function (v) {
        return v != null && v > 0;
      })
      .sort(function (a, b) {
        return a - b;
      });
    var medB = bs.length ? bs[bs.length >> 1] : null;
    var m = all.filter(function (x) {
      if (medB == null || x.beats == null) return true; // no beat count ⇒ cannot judge ⇒ keep
      var ok = x.beats >= minFrac * medB;
      if (!ok) dropped++;
      return ok;
    });
    m.sort(function (a, b) {
      return a.t - b.t;
    });
    return { node: s.node, pts: m };
  });
  var near = function (pts, t) {
    var best = null;
    for (var i = 0; i < pts.length; i++) {
      var d = Math.abs(pts[i].t - t);
      if (d <= alignMs && (best === null || d < Math.abs(pts[best].t - t))) best = i;
    }
    return best === null ? null : pts[best];
  };

  var epochs = [],
    fault = {},
    compared = 0,
    flagged = 0,
    adjudicable = 0;
  for (var k = 0; k < idx.length; k++) fault[idx[k].node] = 0;

  /* THE TIMELINE IS THE UNION, NOT THE FIRST SOURCE'S. Using sources[0] as the reference makes the
     result depend on ARGUMENT ORDER: every instant the first source lacks is never compared, so if
     PpgDex stops early (trio passes it first) every later ECG/ring disagreement is invisible. Caught
     by testing the function against its own argument order rather than by reading it.
     Anchors are spaced at least `alignMs` apart so each real epoch is compared exactly once — without
     that, three sources a minute apart would raise three near-duplicate comparisons of one moment. */
  var anchors = [];
  for (var u = 0; u < idx.length; u++) {
    for (var v = 0; v < idx[u].pts.length; v++) anchors.push(idx[u].pts[v].t);
  }
  anchors.sort(function (a, b) {
    return a - b;
  });
  var picked = [];
  for (var w = 0; w < anchors.length; w++) {
    if (!picked.length || anchors[w] - picked[picked.length - 1] > alignMs) picked.push(anchors[w]);
  }

  for (var p = 0; p < picked.length; p++) {
    var t = picked[p];
    var vals = [];
    for (var q = 0; q < idx.length; q++) {
      var hit = near(idx[q].pts, t);
      if (hit) vals.push({ node: idx[q].node, hr: hit.hr });
    }
    if (vals.length < 2) continue;
    compared++;
    var hrs = vals
      .map(function (v) {
        return v.hr;
      })
      .slice()
      .sort(function (a, b) {
        return a - b;
      });
    var med = hrs.length % 2 ? hrs[(hrs.length - 1) / 2] : (hrs[hrs.length / 2 - 1] + hrs[hrs.length / 2]) / 2;
    var spread = hrs[hrs.length - 1] - hrs[0];
    /* DETECTION CRITERION DIFFERS BY SOURCE COUNT, and getting this wrong silently halves the
       sensitivity. With TWO sources the median is their midpoint, so each sits spread/2 from it and a
       26 bpm disagreement reads as 13 — under any sane tolerance. A pair is detected on its SPREAD.
       With three or more the median is a real consensus and distance-from-it is the right measure. */
    var out =
      vals.length === 2
        ? spread > tol
          ? vals.slice()
          : []
        : vals.filter(function (v) {
            return Math.abs(v.hr - med) > tol;
          });
    if (vals.length >= 3) adjudicable++;
    if (!out.length) continue;
    flagged++;
    /* WITH ONLY TWO SOURCES THE OUTLIER IS NOT KNOWABLE. Both sit `spread/2` from their own median,
       so "furthest from the median" is a coin toss dressed as an answer. Report the disagreement and
       decline to name anyone — that is the RAIM detect-vs-exclude boundary. */
    var adjudicated = vals.length >= 3;
    var culprit = null;
    if (adjudicated) {
      culprit = out[0].node;
      for (var r = 1; r < out.length; r++) if (Math.abs(out[r].hr - med) > Math.abs(out[0].hr - med)) culprit = out[r].node;
      fault[culprit]++;
    }
    epochs.push({
      tMs: t,
      sources: vals,
      median: med,
      spreadBpm: Math.round(spread * 10) / 10,
      adjudicated: adjudicated,
      outlier: culprit
    });
  }
  /* Shrike 2224 A2 · sources with epochs that never meet inside `alignMs` compared nothing, so they
     cannot be said to agree. The result names that absence, and keeps its counts for the reader. */
  return {
    ok: compared > 0,
    reason: compared > 0 ? null : 'no-compared-epoch',
    tolBpm: tol,
    nodes: idx.map(function (s) {
      return s.node;
    }),
    compared: compared,
    adjudicable: adjudicable,
    droppedFragments: dropped,
    flagged: flagged,
    flaggedPct: compared ? Math.round((1000 * flagged) / compared) / 10 : null, // ∅ no compared epoch = no share, never a measured 0 %
    fault: fault,
    /* WHAT A FAULT COUNT DOES NOT SAY. `fault` attributes disagreements to a node; it cannot say
       whether that node's detector is intrinsically noisy or was fine and met a real event. Where a
       source shipped its own detector-stability curve (PpgDex `validation.stability` — see
       `readDetectorStability`), it is carried through here UNCHANGED, keyed by node, so a reader
       weighing an attribution has the one fact that settles it. Deliberately not folded INTO `fault`:
       a stability slope is evidence about a detector, an epoch disagreement is evidence about a
       moment, and silently blending the two would produce a number that answers neither question.
       Empty object when no source carried one — never a fabricated default. */
    stability: (function () {
      var out = {};
      for (var i = 0; i < src.length; i++) {
        var st = src[i].stability || readDetectorStability(src[i].export || src[i]);
        if (st && Number.isFinite(st.slope)) out[src[i].node] = st;
      }
      return out;
    })(),
    epochs: epochs
  };
}

/* ── ARRIVAL-DERIVED INTER-DEVICE OFFSET (2026-08-13) ────────────────────────────────────────────
   The capture box writes a per-packet sidecar carrying the HOST arrival stamp beside the DEVICE
   counter. Two devices stamped by one host are therefore measurable against each other DIRECTLY —
   no beat matching, which is the method that can only ever pin an offset modulo one heartbeat.

   THIS PUBLISHES THE MEASUREMENT; IT DOES NOT APPLY IT. Measured on 2026-08-12, PAT's in-window yield
   goes 69 % -> 99 % once an offset is applied — and then SATURATES at 99.2 % from +50 ms all the way
   to +316 ms. So the gate cannot tell which offset is right: choosing one by maximising yield is
   selecting on the statistic being judged, the circular analysis this file already warns about
   elsewhere. An INDEPENDENT measurement is the only way out, and that is what this is.

   REFUSALS, because a number here is worse than a gap:
     · a device whose axis is DRAWN (`plausibleCrystal:false`) is not a clock. The O2Ring reports
       2730 ppm where a real crystal is +/-100, and it passes `independent` only because that flag
       compares two COLUMNS, not two clocks. It may be PLACED on the host timeline, never spent as an
       opinion about it.
     · a device whose host column is the device stamp ROUNDED (`independent:false`) has no second
       clock at all — a phone capture reads ~1.00 ms spread, one stamp quantum.
     · fewer than two survivors ⇒ there is no pair to offset. */

/* ── DETECTOR STABILITY, INGESTED FROM A NODE EXPORT (PpgDex `validation.stability`) ──────────────
   WHAT IT IS. A node that ships its own firmware beat detector can compare its waveform-derived beat
   times against that firmware's on the SAME axis. The shared physiology cancels in the difference, so
   the overlapping Allan deviation of that difference describes the NODE'S OWN DETECTOR NOISE versus
   averaging time — not the subject's heart, and not any clock offset between devices. Today only
   PpgDex emits it, and only for the O2Ring marker source where one axis genuinely carries both.

   WHY THE INTEGRATOR WANTS IT. `hrAgreement` names a FAULTY node when epochs disagree, and its verdict
   is a bare attribution — it cannot say whether the accused node's detector is intrinsically noisy or
   was fine and hit a real event. `slope` answers exactly that, and it is the only field here carrying
   a decision: at −1 the disagreement is jitter that averages away, so a SUSTAINED divergence is a
   genuine fault rather than accumulated noise; at 0 there is a FLOOR no averaging removes, and a fault
   attribution against that node is worth less. `optimalTauSec` is the averaging window this pairing
   actually supports — the principled replacement for an epoch length chosen by intuition.

   READ, NEVER DERIVE. This returns what the node measured, or null. It does not recompute the curve
   from an export (an export carries no beat times) and does not infer a slope from a single scalar.
   Absent, malformed or non-finite ⇒ null, so a consumer branches on presence rather than on a
   fabricated default. `node`/`source` travel with it because a wrist device's firmware estimate and a
   finger ring's are different detectors, and a reader that cannot tell them apart cannot weigh this. */
function readDetectorStability(nodeExport) {
  var v = nodeExport && nodeExport.validation;
  var s = v && v.stability;
  if (!s || typeof s !== 'object') return null;
  if (!Number.isFinite(s.slope)) return null; // the slope IS the verdict; without it there is nothing to say (Number.isFinite: the global reads null as 0)
  var num = function (x) {
    return isFinite(x) ? x : null;
  };
  return {
    node: (nodeExport && (nodeExport.node || (nodeExport.schema && nodeExport.schema.node))) || null,
    source: v.source || null,
    slope: s.slope,
    noise: s.noise || null,
    meaning: s.meaning || null,
    beatsPaired: num(s.beatsPaired),
    tau0Sec: num(s.tau0Sec),
    atShortestMs: num(s.atShortestMs),
    atLongestMs: num(s.atLongestMs),
    atShortestPpm: num(s.atShortestPpm),
    atLongestPpm: num(s.atLongestPpm),
    optimalTauSec: num(s.optimalTauSec),
    /* THE CURVE, carried through UNCHANGED when the source shipped one (2026-09-22). The block above
       forwards a detector's stability so a reader weighing an attribution has the fact that settles
       it — and the scalars alone cannot show a KNEE, which is the one shape that makes `slope`
       unreadable. Filtered to finite points so a malformed source cannot inject NaN into a consumer;
       `[]` when the source carried none, never a fabricated default. */
    curve: Array.isArray(s.curve)
      ? s.curve
          .filter(function (pt) {
            return pt && isFinite(pt.tauSec) && isFinite(pt.adevPpm);
          })
          .map(function (pt) {
            return { tauSec: pt.tauSec, adevPpm: pt.adevPpm, n: num(pt.n) };
          })
      : [],
    /* The one derived field, and it is a THRESHOLD RESTATEMENT rather than a fresh inference: a slope
       below the white/flicker-phase boundary (the same −0.75 midpoint `capture-host/allan.py` and
       `ppgdex-dsp.js` use) means averaging keeps paying, so a persistent divergence cannot be noise. */
    sustainedDivergenceIsFault: s.slope < -0.75
  };
}

/* ── THE DRAWN VERDICT IS READ, NOT ASSUMED ABSENT ─────────────────────────────────
   (residue 2026-10-25-the-committed-ring-folds-carry-no-drawn-axis-verdict)
   `deviceDrawn` is the name #3914 gave this verdict, and every artifact folded before it carries the
   same conclusion under two older names: `hostAxis.drawn` and `quality.axisDrawn`. Measured
   2026-10-27 over the 173 committed `uploads/trio` PpgDex exports — `deviceDrawn` is ABSENT in 173
   of 173, while `hostAxis.drawn` reads `true` in all 74 ring exports and `false` in all 99 Verity
   ones, and `quality.axisDrawn` agrees on every file. The refusal below therefore read one key that
   no committed artifact has ever carried.
   Two things follow, and the second is the ∅ half:
     · read the OLDER names when the current one is absent, which resolves every committed artifact
       without restamping a single one of them;
     · an axis whose provenance resolves NOWHERE is UNKNOWN, and never a clock. `deviceDrawn !== true`
       ADMITTED it, so an absent key defaulted to "not drawn" — the shape ∅ forbids. Admission now
       needs a NEGATIVE verdict, and an unresolved one is refused by name.
   `drawn` is `true`, `false` or `null`; `via` names the key that decided, so a reader sees WHICH
   publication answered rather than only the conclusion. */
function axisDrawnRead(d) {
  var order = d
    ? [
        ['deviceDrawn', d.deviceDrawn],
        ['hostAxis.drawn', d.drawn],
        ['quality.axisDrawn', d.axisDrawn]
      ]
    : [];
  for (var i = 0; i < order.length; i++) {
    if (order[i][1] === true) return { drawn: true, via: order[i][0] };
    if (order[i][1] === false) return { drawn: false, via: order[i][0] };
  }
  return { drawn: null, via: null };
}

function arrivalPairOffsets(devices, opts) {
  opts = opts || {};
  var list = (devices || []).filter(function (d) {
    /* `deviceDrawn !== true` is the PROVENANCE refusal; the two beside it are not substitutes for it.
       `independent` compares two COLUMNS, and a drawn counter's coarse quantisation makes its residual
       spread enormous, so it reads MORE independent the more fabricated it is. `plausibleCrystal` is a
       MAGNITUDE proxy (|ppm| ≤ 200) and catches a drawn axis only when its assumed rate happens to be
       badly wrong. Measured 2026-08-14 over 395 sidecars: one real O2Ring segment (1.72 h) reports
       −22.83 ppm at a 99.3 % drawn-delta share — a textbook-plausible crystal between the H10's −20
       and the Verity's −34 — and passes BOTH. It has no oscillator. Only the delta-concentration test
       separates it, and it does so with no overlap (real ≤ 56.00 %, drawn ≥ 79.04 % over 381 files). */
    var dv = axisDrawnRead(d);
    return d && d.ok === true && d.independent === true && dv.drawn === false && d.plausibleCrystal !== false && Number.isFinite(d.offsetMs); // Number.isFinite: the global reads an unmeasured null offset as 0
  });
  var refused = (devices || [])
    .filter(function (d) {
      return list.indexOf(d) < 0;
    })
    .map(function (d) {
      var rv = axisDrawnRead(d);
      return {
        device: d && d.device,
        reason:
          !d || d.ok !== true
            ? 'axis refused'
            : d.independent !== true
              ? 'host column is not an independent clock'
              : rv.drawn === true
                ? 'device axis is DRAWN (read from `' +
                  rv.via +
                  '`) — ' +
                  /* The spine has two shares, and its own reason names the one that fired. `drawnShare`
                     alone can read 24 % on an axis that the nanosecond grid proves drawn. */
                  (d.drawnReason
                    ? String(d.drawnReason).replace(/^device axis is DRAWN — /, '')
                    : (d.drawnShare == null ? 'delta concentration' : (d.drawnShare * 100).toFixed(1) + ' % of deltas share one value') +
                      '; a synthesised counter, not a clock, whatever ppm it reports')
                : rv.drawn == null
                  ? 'axis provenance is UNKNOWN — none of `deviceDrawn`, `hostAxis.drawn` or `quality.axisDrawn` is carried here, ' + 'so ∅ refuses rather than reading the absence as a clock'
                  : d.plausibleCrystal === false
                    ? 'drawn axis — ' + d.ppm + ' ppm is not a crystal'
                    : 'incomplete anchor'
      };
    });
  if (list.length < 2) return { ok: false, reason: 'need >=2 usable clocks', usable: list.length, refused: refused };

  var pairs = [];
  for (var i = 0; i < list.length; i++) {
    for (var j = i + 1; j < list.length; j++) {
      var a = list[i],
        b = list[j];
      /* Each device's (host - counter) constant. Two Polars share the PMD counter epoch, so the
         DIFFERENCE of those constants is their clock offset directly. Devices from different vendors
         do not share an epoch — the difference is then not an offset, and saying so is the point of
         `sameEpoch`. */
      /* The MEDIAN (host - counter) per device. A single anchor is not an estimate here: measured
         arrival spread is 3013-7005 ms, and the first packet put this 1355 ms off. */
      var ca = a.offsetMs;
      var cb = b.offsetMs;
      var sameEpoch = Math.abs(ca - cb) < 3600000; // within an hour ⇒ the same counter origin
      /* ── ∅ A PAIR'S WORST CASE NEEDS BOTH SIDES TO HAVE REPORTED ───────────────────────
         `Math.min(a.spanSec || 0, b.spanSec || 0)` answered 0 whenever EITHER device never reported
         its span, and 0 is a legal span: it is what a single-anchor clock measures. A span the pair
         never measured cannot bound the pair, so it reads null. `Math.max(a.offsetMadMs || 0,
         b.offsetMadMs || 0)` has the same shape one field up: with neither spread measured it
         answered 0, which states a perfectly precise pair, and with one measured it reported that
         one as the pair's worst case while the other side could be worse. Both fields need both
         sides. `maxTolerableDriftPpm` already refuses a span that does not read above 0. */
      var _madA = a.offsetMadMs,
        _madB = b.offsetMadMs,
        _spA = a.spanSec,
        _spB = b.spanSec;
      var _madBoth = _madA != null && isFinite(_madA) && _madB != null && isFinite(_madB);
      var _spBoth = _spA != null && isFinite(_spA) && _spB != null && isFinite(_spB);
      pairs.push({
        a: a.device,
        b: b.device,
        offsetMs: sameEpoch ? Math.round((ca - cb) * 10) / 10 : null,
        sameEpoch: sameEpoch,
        reason: sameEpoch ? undefined : 'different counter epochs — the difference is not an offset',
        madMs: _madBoth ? Math.max(_madA, _madB) : null,
        ppmA: a.ppm,
        ppmB: b.ppm,
        spanSec: _spBoth ? Math.min(_spA, _spB) : null
      });
    }
  }
  return { ok: true, usable: list.length, pairs: pairs, refused: refused };
}

function fitClockClosure(sources, opts) {
  opts = opts || {};
  var withBeats = (sources || []).filter(function (s) {
    return s && s.name && s.times && s.times.length;
  });
  /* ── A LEG WITH NO TIMING IS NOT A CLOCK (WEARABLE-HOST-AXIS-FOLLOWUPS §F3) ──────────────────
     Closure's whole claim is that three INDEPENDENT measurements over-determine each other. A source
     whose time axis was DRAWN — `sample_index x an assumed rate`, which is what every O2Ring session up
     to 2026-07-27 reports — contributes a constant, not a clock: its apparent drift is the error in
     that assumption. Fed in anyway, both of its pairs faithfully measure a fiction, and closure returns
     a confident number about nothing. That is exactly how six nights of CLOCK-CLOSURE-THREE-SOURCE
     failed with "all legs confident".

     A caller passes `timingSource` straight through from a node export's `quality.timingSource`:
       'device+host'  real device timestamps, host-disciplined  → usable
       'host'         axis drawn, but the capture host disciplined it → usable, and REPORTED, because
                      two such legs share one timebase and are correspondingly less independent
       'none'         drawn AND no host anchors → NO timing information exists → EXCLUDED
     OMITTED is treated as usable, so every existing caller is byte-unchanged (no fixture moves). This
     refuses by a COMPUTED provenance flag rather than asking anyone to remember which nights were bad. */
  var excluded = [];
  var src = withBeats.filter(function (s) {
    if (s.timingSource === 'none') {
      excluded.push(s.name);
      return false;
    }
    return true;
  });
  if (src.length < 3) {
    return {
      ok: false,
      reason: excluded.length
        ? 'need >=3 sources with a real time axis — excluded ' + excluded.join(', ') + ' (drawn axis, no host anchors: no timing information exists)'
        : 'need >=3 sources with beats',
      sources: src.length,
      excluded: excluded
    };
  }
  var hostOnly = src
    .filter(function (s) {
      return s.timingSource === 'host';
    })
    .map(function (s) {
      return s.name;
    });
  var pairs = [];
  for (var i = 0; i < src.length; i++)
    for (var j = i + 1; j < src.length; j++) {
      var r = fitClockDrift(src[i].times, src[j].times, opts);
      pairs.push({
        a: src[i].name,
        b: src[j].name,
        driftPpm: r.driftPpm,
        offsetMs: r.offsetMs,
        confident: !!r.confident,
        correspondence: r.medianCorrespondence,
        chance: r.chanceCorrespondence,
        reason: r.reason,
        wrappedDriftPpm: r.wrappedDriftPpm,
        wrappedConcentration: r.wrappedConcentration
      });
    }
  var byKey = {};
  pairs.forEach(function (p) {
    byKey[p.a + '|' + p.b] = p;
  });
  var dOf = function (a, b) {
    var p = byKey[a + '|' + b];
    if (p) return p.driftPpm;
    p = byKey[b + '|' + a];
    return p ? -p.driftPpm : null; // d(B,A) = -d(A,B)
  };
  var triples = [];
  for (var x = 0; x < src.length; x++)
    for (var y = x + 1; y < src.length; y++)
      for (var z = y + 1; z < src.length; z++) {
        var A = src[x].name,
          B = src[y].name,
          C = src[z].name;
        var d1 = dOf(A, B),
          d2 = dOf(B, C),
          d3 = dOf(C, A);
        if (d1 == null || d2 == null || d3 == null || !isFinite(d1) || !isFinite(d2) || !isFinite(d3)) continue;
        var err = d1 + d2 + d3;
        var conf = [byKey[A + '|' + B], byKey[B + '|' + C], byKey[A + '|' + C]].filter(Boolean);
        /* The tolerance is the LEGS' own scale, not a constant: a triple of weak fits is allowed a
           looser closure than a triple of sharp ones, and a fixed threshold would either excuse the
           first or condemn the second. */
        var _tol = opts.closureTolPpm != null ? opts.closureTolPpm : Math.max(5, 0.25 * Math.max(Math.abs(d1), Math.abs(d2), Math.abs(d3)));
        triples.push({
          nodes: [A, B, C],
          closurePpm: err,
          tolPpm: _tol,
          // Declared at construction, not assigned afterwards — a later `t.consistent = …` leaves the
          // checker with no such property on the object's inferred shape.
          consistent: Math.abs(err) <= _tol,
          allLegsConfident:
            conf.length === 3 &&
            conf.every(function (p) {
              return p.confident;
            }),
          weakLegs: conf
            .filter(function (p) {
              return !p.confident;
            })
            .map(function (p) {
              return p.a + '-' + p.b;
            })
        });
      }
  return {
    ok: true,
    pairs: pairs,
    triples: triples,
    anyInconsistent: triples.some(function (t) {
      return !t.consistent;
    }),
    // Legs dropped for having no time axis at all, and legs whose timing is the HOST's rather than the
    // device's. `sharedHostTimebase` is a caveat, not a failure: two host-disciplined legs still close,
    // but they are less independent than the identity's derivation assumes, so a reader should know.
    excluded: excluded,
    hostTimedLegs: hostOnly,
    sharedHostTimebase: hostOnly.length >= 2
  };
}

/* ── THE CONSTANT-OFFSET PRECONDITION (CROSS-DEVICE-DRIFT-AND-CLOSURE §3.1/§5) ───────────────────
   Every consumer of a per-night CONSTANT offset inherits an assumption nothing states: that the pair's
   relative drift, times the night, is small against that consumer's OWN resolution. The tolerance is
   therefore a property of the CONSUMER, not of the fit — which is why one number cannot be baked in:

     consumer                        resolution     max drift over a 7 h night   at the MEASURED 7 ppm
     runFusion event pairing         +-120 s        ~4,700 ppm     safe          safe
     desat<->apnea coupling          -15..+60 s     ~2,400 ppm     safe          safe
     fitClockOffsetPooled support     ~30 s         ~1,200 ppm     safe for CPAP safe
     fitClockDrift beat matching     +-80 ms        ~3 ppm         NOT safe      NOT safe over 7 h — but safe under 3.2 h
     pat-gate.js                     <=60 ms        ~2.4 ppm       NOT safe      NOT safe over 7 h — but safe under 2.4 h

   So the CPAP path is not safe by luck, as §3.1 supposed — it is safe by three orders of magnitude.
   What is unsafe is anything at BEAT resolution, which is exactly the two consumers that matter for PAT.

   ⚠ THE RATE IN THE OLD PARENTHETICAL WAS RETRACTED. This table used to justify the last two rows with
   "(wearables run 100+)". That figure came from the beat-derived stack — match beats, block, unwrap a
   comb, regress — which produced four retractions in two days. WEARABLE-DRIFT-DIRECT measured the rate
   DIRECTLY off the two clocks already in every capture file (host stamp vs device counter): Polar H10
   -20.3 ppm and Verity -27.0 ppm against the capture host, each stable to +-2-3 ppm across fragments
   AND across nights, so the INTER-DEVICE rate is ~7 ppm, not 100+. Over 7 h that is 202 ms, not 2.5 s.

   The two verdicts do NOT flip — 7 ppm still exceeds a 3 / 2.4 ppm budget — but the margin is 2-3x,
   not 30x, and that changes what is POSSIBLE: a constant offset is defensible at beat resolution over a
   SHORT ENOUGH window. `maxSafeSpanSec` below is that question asked the useful way round. Under
   "100+ ppm" the answer was ~10 minutes and nobody would bother; at the measured rate it is hours.
   Exported so a caller can ask rather than assume. */
function maxTolerableDriftPpm(spanSec, resolutionSec) {
  if (!(spanSec > 0) || !(resolutionSec > 0)) return null;
  return (resolutionSec / spanSec) * 1e6;
}

/* The same precondition asked the way a caller can ACT on: given my resolution and the pair's measured
   drift, how long may the window be before a constant offset stops being defensible? The other
   direction only ever answers "no"; this one answers "not longer than this".
   `driftPpm` defaults to WEARABLE-DRIFT-DIRECT's measured inter-device rate. It is a DEFAULT, not a
   constant of nature — a caller with its own measured pair rate should pass it, and a caller comparing
   against the CPAP (-9..-29 ppm vs a wearable) has a much larger figure to pass. Sign is irrelevant, so
   the magnitude is taken; a zero or non-finite rate has no bound to give and returns null rather than
   Infinity, because "no limit" is a claim and this function has not measured one. */
var MEASURED_WEARABLE_PAIR_PPM = 7;
function maxSafeSpanSec(resolutionSec, driftPpm) {
  var ppm = driftPpm == null ? MEASURED_WEARABLE_PAIR_PPM : Math.abs(driftPpm);
  if (!(resolutionSec > 0) || !isFinite(ppm) || !(ppm > 0)) return null;
  return resolutionSec / (ppm * 1e-6);
}

function fitClockOffsetPooled(anchorTimes, channels, opts) {
  opts = opts || {};
  var maxSec = opts.maxLagSec != null ? opts.maxLagSec : 5400; // +/-90 min
  var stepSec = opts.stepSec != null ? opts.stepSec : 5;
  /* matchSec 45 -> 30 (POOLED-CLOCK-FIT-FOLLOWUPS §5, swept 2026-08-01). Both numbers were
     INHERITED, never chosen; §5 asked for a sweep so they could be. Swept 6 windows x 5 grids
     against a planted control (truth known) and all 36 reproducible corpus nights:

       PLANTED: accuracy is FLAT — median |error| ~0 s at every combination, confirming the
       centroid removes the window's bias. What the window buys is RESOLUTION: the peak's support
       runs ~1.5x matchSec (0-1 s at 10, 16 at 20, 36 at 30, 67 at 45, 158 at 90). On planted data
       alone the answer would be "use 10".

       CORPUS: and that answer would be WRONG, which is why the planted leg cannot decide this.
       Real responder jitter exceeds a 10 s window and it loses SEVEN nights.

         matchSec   confident   support   cross-night MAD
             10        15          4 s        17 s     <- too narrow, drops nights
             20        21          8 s        10 s
             30        22         15 s        17 s     <- chosen
             45        22         20 s        22 s     <- inherited
             90        23         46 s        33 s

       30 strictly dominates 45: the same 22 confident nights, 25 % narrower support, and a 23 %
       better MAD across nights — which is the meaningful check, since the CPAP's offset is
       physically near-constant, so agreement BETWEEN nights is the only accuracy proxy available
       without a reference clock. Nothing gets worse.

     THE HONEST LIMIT: this is calibrated on 36 nights from ONE deployment, and §3 of the same brief
     warns against fitting the estimator to its own corpus. The defence is that matchSec is a
     PHYSICAL parameter — how far a responder may lag its anchor — so setting it from measured
     responder behaviour is calibration rather than curve-fitting. It is still one deployment's
     physiology. `stepSec` stays 5: 1 vs 5 vs 10 differ by under a second of accuracy, and 5 is
     5x cheaper than 1. */
  var matchSec = opts.matchSec != null ? opts.matchSec : 30;
  var minEvents = opts.minEvents != null ? opts.minEvents : 5;
  var nullIters = opts.nullIters != null ? opts.nullIters : 30;
  // Two peaks closer than this are the same answer seen twice, not a disagreement.
  var sepSec = opts.separateSec != null ? opts.separateSec : 180;
  var nLags = Math.floor((2 * maxSec) / stepSec) + 1;
  var lagOf = function (idx) {
    return -maxSec + idx * stepSec;
  };

  var A = (anchorTimes || [])
    .filter(function (t) {
      return t != null && isFinite(t);
    })
    .sort(function (x, y) {
      return x - y;
    });

  /* Every channel is RETAINED in the output, usable or not, with the reason — a contributor that went
     missing is itself information, which is the whole lesson of the silent-zero class. */
  var out = [],
    live = [];
  for (var i = 0; i < (channels || []).length; i++) {
    var ch = channels[i] || {};
    var E = (ch.times || [])
      .filter(function (t) {
        return t != null && isFinite(t);
      })
      .sort(function (x, y) {
        return x - y;
      });
    /** @type {any} — progressively filled; a literal initialiser would pin these fields to `null`. */
    var rec = {
      node: ch.node || null,
      channel: ch.channel || null,
      nEvents: E.length,
      usable: false,
      zAtPeak: null,
      ownOffsetSec: null,
      /* Present-and-null on the refusal paths too, so every record is one shape. */
      ownSpreadSec: null,
      agreed: false,
      reason: null
    };
    if (A.length < minEvents) rec.reason = 'too few anchor events';
    else if (E.length < minEvents) rec.reason = 'too few events';
    else {
      rec.usable = true;
      live.push({ rec: rec, times: E });
    }
    out.push(rec);
  }

  var fail = function (reason) {
    return {
      offsetSec: null,
      spreadSec: null,
      nChannels: 0,
      nNodes: 0,
      z: null,
      nullZ: null,
      nullMedianZ: null,
      nullExceeded: null,
      pValue: null,
      pFloor: null,
      underpowered: false,
      ambiguous: false,
      alternativesSec: [],
      confident: false,
      reason: reason,
      channels: out
    };
  };
  if (A.length < minEvents) return fail(A.length ? 'too few anchor events' : 'no anchor events');
  if (!live.length) return fail('no channel could be estimated');

  var zs = live.map(function (c) {
    return _zCurve(_coincidenceCurve(A, c.times, nLags, maxSec, stepSec, matchSec));
  });
  var pk = _pooledPeak(zs);
  var Z = pk.Z,
    bestIdx = pk.idx,
    bestLag = lagOf(bestIdx);

  /* §5.3 — the per-channel table survives pooling, and gets STRICTLY more informative. Under the vote
     it listed each channel's own argmax, which are not comparable to each other; here it lists each
     channel's z AT THE CHOSEN OFFSET, which are. Both are kept: `ownOffsetSec` is what makes a
     genuinely disagreeing sensor visible, the one thing the vote did better by leaving it out of the
     agreeing set. Pooling without this trades one blindness for another. */
  var nodes = {};
  for (var c2 = 0; c2 < live.length; c2++) {
    var zc = zs[c2],
      own = 0;
    for (var s2 = 1; s2 < zc.length; s2++) if (zc[s2] > zc[own]) own = s2;
    live[c2].rec.zAtPeak = +zc[bestIdx].toFixed(2);
    /* THE SAME CENTROID THE POOLED PATH USES, AND FOR THE SAME REASON — it was applied there and not
       here, in this one function. `ownOffsetSec` took the raw per-channel argmax, so it inherited the
       whole plateau bias the block above documents ("the argmax landed 37 s low; the centroid lands
       within a second"). Measured 2026-08-19 on planted data at +/-0.1 s jitter, single channel:

         matchSec   10    20    30    45    90
         own bias   -7   -17   -27   -42   -87      (pooled error: +0.5 s at every one)

       i.e. the bias is almost exactly -matchSec, so with the shipped default of 30 every per-channel
       offset read ~27 s low, at ANY true offset (checked at 0, 37, 137, 300, -137). That is not
       internal: `integrator-app.js` renders it to the user as "(own peak N min - does NOT support this
       offset)", so a channel that agreed could be shown disagreeing by ~0.45 min, and `trio-batch`
       prints it in the batch report.

       The pooled path computes this same centroid inline (with its own grid rounding and `spreadSec`);
       it is deliberately NOT refactored here, because touching it would move numbers this function has
       shipped for months to fix a defect that never existed on that side. */
    var ownLo = own,
      ownHi = own,
      ownPeak = zc[own];
    while (ownLo > 0 && zc[ownLo - 1] >= ownPeak - 1) ownLo--;
    while (ownHi < zc.length - 1 && zc[ownHi + 1] >= ownPeak - 1) ownHi++;
    var ownWSum = 0,
      ownWLag = 0;
    for (var p3 = ownLo; p3 <= ownHi; p3++) {
      var w3 = zc[p3] - (ownPeak - 1);
      if (w3 <= 0) continue;
      ownWSum += w3;
      ownWLag += w3 * lagOf(p3);
    }
    live[c2].rec.ownOffsetSec = ownWSum > 0 ? +(ownWLag / ownWSum).toFixed(3) : lagOf(own);
    /* THE WIDTH THE CENTROID WAS TAKEN OVER — published, because it was already computed and thrown
       away. `ownLo`/`ownHi` bound the lags this channel alone cannot distinguish from its own peak,
       by the same "within 1 unit of the peak" rule the pooled `spreadSec` uses, and on the same
       unit-noise footing (`zc` is a per-channel z; the pooled `Z` is those summed over sqrt(n), so
       both are unit-noise by construction and the rule transfers unchanged).

       ⚠️ THIS IS A RESOLUTION, NOT A sigma, AND THE DISTINCTION IS THE WHOLE VALUE OF THE FIELD.
       `CROSS-DEVICE-DRIFT-AND-CLOSURE` §3.4 wants a per-channel PRECISION so `inverseVarianceWeights`
       can replace the pooled fit's equal weighting. This is the raw material for that and is NOT
       itself the weight: mapping a support width to a variance needs an assumed peak shape, and
       asserting one here would manufacture exactly the precision the weighting is meant to measure.
       So the width ships under its own name and the mapping stays an open, deliberate step.
       Same discipline as the sigma_y ppm fields (#1587): publish the quantity in the unit it is
       actually in, rather than a converted one that implies more than was measured. */
    live[c2].rec.ownSpreadSec = +(lagOf(ownHi) - lagOf(ownLo)).toFixed(3);
    live[c2].rec.agreed = zc[bestIdx] >= 1;
    if (live[c2].rec.node) nodes[live[c2].rec.node] = 1;
  }

  /* RESOLUTION, not agreement-spread. The pooled statistic has unit noise by construction, so the
     lags that stay within 1 unit of the peak are the ones the data cannot distinguish from it — the
     honest width of the measurement. (The vote's `spreadSec` meant something else: how far apart the
     agreeing channels' separate estimates sat. There is no such quantity here, and reusing the name
     for a different thing is the point at which a consumer must read this comment.) */
  var supLo = bestIdx,
    supHi = bestIdx;
  while (supLo > 0 && Z[supLo - 1] >= pk.peak - 1) supLo--;
  while (supHi < nLags - 1 && Z[supHi + 1] >= pk.peak - 1) supHi++;

  /* THE POINT ESTIMATE IS THE SUPPORT'S CENTROID, NOT THE ARGMAX — measured, not cosmetic.

     A hard +/-`matchSec` match window makes the peak a PLATEAU about 2*matchSec wide: every lag that
     puts each partner inside the window scores identically, so on planted data the argmax is decided
     by whichever unrelated channel happens to tilt the plateau, not by the planted offset. Measured on
     the planted fixture the argmax landed 37 s low; the centroid lands within a second. Weighting by
     `Z - (peak - 1)` reduces to the plain midpoint on a flat plateau and to the peak on a sharp one,
     so it is the right estimator in both regimes. `spreadSec` publishes the width being centred, which
     is the honest resolution of the measurement — the centroid is a better point inside that interval,
     it does not make the interval smaller. */
  var wSum = 0,
    wLag = 0;
  for (var p2 = supLo; p2 <= supHi; p2++) {
    var w = Z[p2] - (pk.peak - 1);
    if (w <= 0) continue;
    wSum += w;
    wLag += w * lagOf(p2);
  }
  /* ROUNDED TO THE GRID, NOT TO WHOLE SECONDS. `Math.round(wLag / wSum)` quantised every answer this
     function has ever returned to 1 s — the value is in SECONDS, so rounding it to an integer throws
     away exactly the precision `stepSec` exists to provide. Invisible for the clock work it was built
     for (a +/-45 s match window makes a ~90 s plateau, so a 1 s quantum is far inside the noise) and
     fatal the first time it was pointed at a sub-second question: beat-train lags came back as 6000,
     -2000, 10000, 16000 ms — every one an exact multiple of 1000, which is a quantiser, not a
     measurement. The centroid legitimately interpolates BETWEEN grid points, so it is kept to
     millisecond resolution rather than snapped to `stepSec`; anything finer would be false precision
     against a 20 ms grid, and anything coarser discards a real interpolation. */
  var bestSec = wSum > 0 ? +(wLag / wSum).toFixed(3) : bestLag;

  /* RIVALS. Under a continuous statistic an exact tie is vanishingly unlikely, so the vote's tie rule
     does not port — but a NEAR tie is real and must still be reported rather than resolved. A rival is
     any peak more than `sepSec` from the winner that comes within one noise unit of it. */
  var alternativesSec = [],
    lastRival = -1,
    runBest = -1;
  var flush = function () {
    if (runBest >= 0) alternativesSec.push(lagOf(runBest));
    lastRival = -1;
    runBest = -1;
  };
  for (var r = 0; r < nLags; r++) {
    var isRival = Z[r] >= pk.peak - 1 && Math.abs(lagOf(r) - bestSec) > sepSec;
    if (!isRival) {
      // Rivals closer than `sepSec` to one another are one rival seen across its own plateau.
      if (lastRival >= 0 && lagOf(r) - lagOf(lastRival) > sepSec) flush();
      continue;
    }
    if (runBest < 0 || Z[r] > Z[runBest]) runBest = r;
    lastRival = r;
  }
  flush();

  /* THE IN-RUN NULL. Seeded from the data itself so the verdict is reproducible run to run and machine
     to machine — a confidence that moves on re-run is not a measurement, and it would make every
     fixture carrying one non-deterministic. */
  var seed = A.length * 2654435761;
  for (var sd2 = 0; sd2 < A.length; sd2++) seed = (seed * 31 + (A[sd2] % 1000000)) >>> 0;
  for (var sc = 0; sc < live.length; sc++) seed = (seed * 31 + live[sc].times.length) >>> 0;
  var rnd = _seededRng(seed);
  var nullPeaks = [];
  for (var it = 0; it < nullIters; it++) {
    var sh = _shuffledAnchors(A, rnd);
    var nzs = live.map(function (cc) {
      return _zCurve(_coincidenceCurve(sh, cc.times, nLags, maxSec, stepSec, matchSec));
    });
    nullPeaks.push(_pooledPeak(nzs).peak);
  }
  var exceeded = nullPeaks.filter(function (v) {
    return v >= pk.peak;
  }).length;
  nullPeaks.sort(function (x, y) {
    return x - y;
  });
  var nullMax = nullPeaks.length ? nullPeaks[nullPeaks.length - 1] : null;
  var nullMed = nullPeaks.length ? nullPeaks[nullPeaks.length >> 1] : null;
  // The standard permutation p-value, +1 on both sides: with 30 shuffles the best attainable is
  // 1/31 = 0.032, and claiming p=0 from 30 draws would be exactly the fabricated authority this
  // estimator exists to avoid.
  var pValue = nullPeaks.length ? (exceeded + 1) / (nullPeaks.length + 1) : null;

  var nNodes = Object.keys(nodes).length;
  var ambiguous = alternativesSec.length > 0;
  var reason = null;
  /* THE NULL MUST BE ABLE TO REACH THE THRESHOLD IT IS JUDGED AGAINST.
     A permutation p-value from N shuffles bottoms out at 1/(N+1), so with fewer than 19 shuffles
     `p <= 0.05` is UNREACHABLE and every night comes back "indistinguishable from its own null" —
     which reads as "no signal found" when the truth is "this run could not have found one". Caught
     the first time the estimator was pointed at a new question with `nullIters: 10`: 44 channel pairs,
     zero significant, entirely because of the setting. An underpowered run must say it is underpowered
     rather than report a negative result it was never able to contradict. */
  var pFloor = nullPeaks.length ? 1 / (nullPeaks.length + 1) : null;
  var underpowered = pFloor != null && pFloor > 0.05;
  /* The null verdict is reported FIRST when it fails. On a night that is indistinguishable from its own
     chance floor the peak is noise, and so are its rivals — leading with "3 equally-supported offsets"
     would dress a null result up as a close call between real candidates. */
  // `pFloor != null` is redundant with `underpowered` at runtime but not to the type-checker, which
  // narrows on the guard it can see rather than on a boolean computed three lines earlier.
  if (pFloor != null && underpowered) {
    reason =
      'UNDERPOWERED — ' + nullPeaks.length + ' null shuffles can only reach p=' + pFloor.toFixed(3) + ', so p<=0.05 is unreachable; raise nullIters to >=19 before reading this as a negative result';
  } else if (pValue != null && pValue > 0.05) {
    reason = 'indistinguishable from this night’s own null (p=' + pValue.toFixed(3) + ', Z ' + pk.peak.toFixed(1) + ' vs null max ' + (nullMax == null ? '?' : nullMax.toFixed(1)) + ')';
  } else if (ambiguous) {
    reason =
      'ambiguous — ' +
      (alternativesSec.length + 1) +
      ' offsets within one noise unit (' +
      [bestSec]
        .concat(alternativesSec)
        .map(function (v) {
          return (v / 60).toFixed(2);
        })
        .join(' / ') +
      ' min); the evidence does not choose between them';
  }
  return {
    offsetSec: bestSec,
    spreadSec: (supHi - supLo) * stepSec,
    nChannels: live.length,
    nNodes: nNodes,
    z: +pk.peak.toFixed(2),
    nullZ: nullMax == null ? null : +nullMax.toFixed(2),
    nullMedianZ: nullMed == null ? null : +nullMed.toFixed(2),
    nullExceeded: nullPeaks.length ? exceeded : null,
    pValue: pValue == null ? null : +pValue.toFixed(4),
    // The best p this run COULD have reported. A caller comparing `pValue` against a threshold below
    // `pFloor` is reading a verdict the run was incapable of returning.
    pFloor: pFloor == null ? null : +pFloor.toFixed(4),
    underpowered: underpowered,
    ambiguous: ambiguous,
    alternativesSec: alternativesSec,
    /* Corroboration is NOT a node count here. The vote needed `nNodes >= 2` because it had no measure
       of evidence strength; the in-run null is that measure, and it already accounts for how many
       channels contributed (they are pooled before the null sees them). A single-node night whose peak
       beats its own 30-shuffle null is a measurement; a two-node night that does not, is not. */
    confident: !underpowered && !ambiguous && pValue != null && pValue <= 0.05,
    reason: reason,
    channels: out
  };
}

/* Which node's clock is wrong, and by how much?
   Every dated pair is estimated. A pair counts as SKEWED when its best lag sits
   outside the fusion tolerance AND its peak clearly beats the floor. A node is
   then named as the offender when it is skewed against EVERY other node it was
   compared with, by a consistent sign — one device disagreeing with all the
   others is the one that is wrong, whereas two nodes disagreeing only with each
   other names nobody (reported, not attributed). */
/* CAN TWO RECORDS MEET? (T4, Tern #21252) The lag search looks `maxLagSec` to each side. Two records whose
   events lie further apart than that share no candidate lag, so nothing can compare their clocks: such a
   pair is NOT EXAMINED, and that is not agreement. */
function _recsCanMeet(a, b, opts) {
  var span = function (r) {
    return _stampSpan((r && r.events) || [], function (e) {
      return e.tMs;
    });
  };
  return _spansCanMeet(span(a), span(b), opts);
}
/* The first and the last finite stamp of a list. A list with none gives `lo > hi`. */
function _stampSpan(list, stampOf) {
  var lo = Infinity,
    hi = -Infinity;
  for (var i = 0; i < list.length; i++) {
    var t = stampOf(list[i]);
    if (t == null || !isFinite(t)) continue;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  return { lo: lo, hi: hi };
}
function _spansCanMeet(x, y, opts) {
  var maxMs = (opts && opts.maxLagSec != null ? opts.maxLagSec : 5400) * 1000;
  if (x.lo > x.hi || y.lo > y.hi) return false;
  return Math.max(x.lo, y.lo) - Math.min(x.hi, y.hi) <= maxMs;
}
function detectClockSkew(recs, opts) {
  opts = opts || {};
  var tolSec = opts.toleranceSec != null ? opts.toleranceSec : 120;
  // 4x, not 3x: on the reference corpus the true skew ran 3.5-7.2x and spurious peaks 3.0-3.8x,
  // so 3 sat inside the noise. The partner-agreement test below is what actually separates them;
  // this only keeps the weakest claims out of the running.
  var minPeak = opts.minPeakOverFloor != null ? opts.minPeakOverFloor : 4;
  /* FINISHED-WORK-IMPROVEMENTS §A 2b — a rec whose ring RTC RESET mid-recording is VETOED from the
     event-pair estimator. Its own placement is unmeasured by definition (a reset's offset is), so it
     can neither be shifted itself nor drag another node's pair estimate toward it. The veto is
     surfaced separately below so the fusion output records WHICH rec was excluded and WHY. */
  var vetoes = (recs || [])
    .filter(function (r) {
      return r && r.rtcResetSuspect === true;
    })
    .map(function (r) {
      return {
        node: r.node,
        source: 'rtc-reset-suspect',
        rtcVerifiedAtMs: r.rtcVerifiedAtMs != null && isFinite(r.rtcVerifiedAtMs) ? r.rtcVerifiedAtMs : null,
        note: r.node + ' RTC reset-suspect on this rec — placement UNMEASURED (excluded from anchor fits).'
      };
    });
  /* ── A RECORDED SEAM VETOES THE SAME ESTIMATOR, FOR THE SAME REASON (D17, owner 2026-11-06) ────
     `estimateEventLag` fits ONE lag for a whole recording, so it answers "how far is this node's
     clock out" with a single number. A seam the box recorded is a discontinuity INSIDE that span:
     the recording holds two stretches whose offsets need not agree, and one lag describes neither.
     The owner's 2026-09-17 ruling decides the shape — a discontinuity refuses, reduced coverage
     annotates — and a whole-recording offset across a seam is the discontinuity case, not a short
     window. VETOED rather than estimated-and-flagged, because a seamed rec left in the pairing also
     drags a PARTNER's estimate toward it; that is the reasoning the reset-suspect veto above carries.
     `seams === 0` is a measured clean scan and estimates normally. `null` is UNKNOWN and also
     estimates, because the 2026-11-05 ruling reads an unexamined channel as unknown rather than as a
     seam — and `seamCensus` below publishes that unknown, so it is never silent. */
  (recs || []).forEach(function (r) {
    if (!_recHasRecordedSeam(r)) return;
    vetoes.push({
      node: r.node,
      source: 'clock-seam',
      seams: r.seams,
      seamsReason: r.seamsReason != null ? String(r.seamsReason) : null,
      note: r.node + ' recorded ' + r.seams + ' clock seam(s) on this rec — one whole-recording offset describes neither side of a discontinuity (excluded from anchor fits).'
    });
  });
  /* ── THE CHANNEL IS STATED FOR EVERY REC, UNCONDITIONALLY (D17) ────────────────────────────────
     Always present, exactly like `findings` beside it, so a consumer tells "checked, clean" from
     "never checked" and from "this node published nothing". A census that appeared only when a seam
     was recorded would let a reader count absent entries as clean nights, which is the zero the
     2026-11-05 ruling exists to forbid. `seams` is the node's own count or an explicit `null`, never
     a 0 standing in for an absent scan (§∅). */
  var seamCensus = (recs || [])
    .filter(function (r) {
      return !!r;
    })
    .map(function (r) {
      return {
        node: r.node,
        seams: typeof r.seams === 'number' && isFinite(r.seams) ? r.seams : null,
        seamsReason: r.seamsReason != null ? String(r.seamsReason) : null,
        vetoed: _recHasRecordedSeam(r)
      };
    });
  var dated = (recs || []).filter(function (r) {
    return r && !r.dateUnknown && !r.rtcResetSuspect && !_recHasRecordedSeam(r) && r.events && r.events.length;
  });
  var times = function (r) {
    return r.events
      .map(function (e) {
        return e.tMs;
      })
      .filter(function (t) {
        return t != null && isFinite(t);
      });
  };
  var pairs = [];
  var pairsNotExamined = 0;
  for (var i = 0; i < dated.length; i++)
    for (var j = i + 1; j < dated.length; j++) {
      if (!_recsCanMeet(dated[i], dated[j], opts)) {
        if (dated[i].node !== dated[j].node) pairsNotExamined++;
        continue;
      }
      var est = estimateEventLag(times(dated[i]), times(dated[j]), opts);
      if (!est) continue;
      pairs.push({
        a: dated[i].node,
        b: dated[j].node,
        /* The place of each record in `recs`. A node can have two records, so its name does not say which
           one gave the lag (Tern #21181). */
        aRec: recs.indexOf(dated[i]),
        bRec: recs.indexOf(dated[j]),
        lagSec: est.lagSec,
        peakOverFloor: est.peakOverFloor,
        hits: est.hits,
        nA: est.nA,
        nB: est.nB,
        floor: est.floor,
        skewed: Math.abs(est.lagSec) > tolSec && est.peakOverFloor != null && est.peakOverFloor >= minPeak
      });
    }
  /* attribute: a RECORD skewed against EVERY partner it can meet, all with the same sign. The record is the
     unit (T4, Tern #21252). A node can have two records, of two nights or of two sides of a clock set, and
     the good one voted for the late one. */
  var byRec = {};
  pairs.forEach(function (p) {
    /* `estimateEventLag(A, B).lagSec` is the shift that must be ADDED TO A to line it up with B.
       So A's own correction is +lag and B's is its negation — getting this backwards inverts the
       sign of every reported skew, which is why the gate pins the direction and not just the size. */
    (byRec[p.aRec] = byRec[p.aRec] || []).push({ other: p.b, lagSec: p.lagSec, skewed: p.skewed, peakOverFloor: p.peakOverFloor });
    (byRec[p.bRec] = byRec[p.bRec] || []).push({ other: p.a, lagSec: -p.lagSec, skewed: p.skewed, peakOverFloor: p.peakOverFloor });
  });
  /* ONE PAIR NAMES NO CLOCK (board #20964, OV-1). A lag between two nodes is one number about BOTH
     clocks. With a single partner, the two sides each pass every test below with opposite signs, so
     both got a finding, both moved, and the delay came back inverted. A finding needs two DISTINCT
     partner nodes; a second record of the same node is not a second witness. */
  var _partners = function (ri) {
    var seen = {};
    (byRec[ri] || []).forEach(function (r) {
      if (r.other !== recs[ri].node) seen[r.other] = 1;
    });
    return Object.keys(seen).length;
  };
  var findings = [];
  Object.keys(byRec).forEach(function (key) {
    var ri = +key;
    var node = recs[ri].node;
    /* The pair of two records of this node is not a partner of it: both halves of a late node share its
       clock, so that pair shows no lag and `every` below refused the finding (Petrel #21029, P3). */
    var rel = byRec[ri].filter(function (r) {
      return r.other !== node;
    });
    if (
      _partners(ri) < 2 ||
      !rel.every(function (r) {
        return r.skewed;
      })
    )
      return;
    var signs = rel.map(function (r) {
      return r.lagSec > 0 ? 1 : -1;
    });
    if (
      !signs.every(function (s) {
        return s === signs[0];
      })
    )
      return;
    var lags = rel
      .map(function (r) {
        return r.lagSec;
      })
      .sort(function (x, y) {
        return x - y;
      });
    var medLag = lags[lags.length >> 1];
    /* AGREEMENT ACROSS PARTNERS — the discriminator that peak-over-floor alone does not give.
       A device whose CLOCK is wrong is wrong by the same amount against everything it is compared
       with; a spurious peak in one noisy pairing is not. Measured on the reference corpus, requiring
       consistent SIGN alone produced 7 false positives in 38 nights (a host-captured node named as
       29 min skewed, once on a night with no CPAP present at all) — enough to corrupt good data if
       applied. Requiring the per-partner estimates to AGREE removes them: the true CPAP skew held
       37.5-40.0 min across every partner, while the false ones scattered.
       Tolerance is 2x the match window, i.e. the width of the coincidence plateau itself — two
       honest estimates of the same offset cannot differ by more than that for a real reason. */
    var spread = lags[lags.length - 1] - lags[0];
    var agreeTol = 2 * (opts.matchSec != null ? opts.matchSec : 60);
    if (rel.length > 1 && spread > agreeTol) return;
    findings.push({
      node: node,
      rec: ri,
      // The correction to ADD to this node's timestamps to align it with the rest.
      offsetSec: medLag,
      againstNodes: rel
        .map(function (r) {
          return r.other;
        })
        .filter(function (n, k, all) {
          return all.indexOf(n) === k;
        }),
      peakOverFloor: Math.min.apply(
        null,
        rel.map(function (r) {
          return r.peakOverFloor;
        })
      ),
      method: 'event-coincidence cross-correlation vs the other nodes (no external reference)',
      note: node + ' timestamps appear ' + Math.abs(Math.round(medLag / 60)) + ' min ' + (medLag > 0 ? 'BEHIND' : 'AHEAD OF') + ' every other node — its internal clock is wrong, not its physiology.'
    });
  });
  /* A skewed pair that the rule above leaves without a node is STATED, never dropped: the clocks do
     disagree, and the reader must know that nothing says which one is wrong. `lagSec` is the shift to
     ADD to `a` to line it up with `b`. Read before the RTC pass below, which is other evidence.
     Two reasons, and a finding is the only thing that explains a pair away (Tern #21029, P4):
       one-pair-only    a node of the pair has no second partner, so nothing can name a clock;
       no-single-clock  both nodes have two or more partners, and those partners name neither node.
                        Three clocks that all disagree give three such pairs, and gave no word. */
  var _named = {};
  findings.forEach(function (f) {
    _named[f.rec] = 1;
  });
  var _onePair = function (p) {
    return _partners(p.aRec) < 2 || _partners(p.bRec) < 2;
  };
  var unattributed = pairs
    .filter(function (p) {
      return p.skewed && p.a !== p.b && (_onePair(p) || (!_named[p.aRec] && !_named[p.bRec]));
    })
    .map(function (p) {
      /* `fitAgrees` is the chance test of the pair, and `runFusion` sets it from a fit of the two records. With
         few events, two hits by chance pass the peak floor (Petrel #21029, P1), so the peak alone is
         no evidence of a fault. `null` here says that no fit has examined the pair. */
      return {
        a: p.a,
        b: p.b,
        aRec: p.aRec,
        bRec: p.bRec,
        lagSec: p.lagSec,
        peakOverFloor: p.peakOverFloor,
        hits: p.hits,
        nA: p.nA,
        nB: p.nB,
        fitAgrees: /** @type {boolean | null} */ (null),
        reason: _onePair(p) ? 'one-pair-only' : 'no-single-clock'
      };
    });
  /* FINISHED-WORK-IMPROVEMENTS §A 2b — declared RTC-readback findings. A rec that carries a
     `rtcOffsetS` above the same tolerance the pairwise estimator uses is a claim from a DEVICE+HOST
     RTC readback (the ring's crystal watched against the host, `_rtclog.csv` via
     `capture-host/writers.RingClockLogWriter`). It rides the existing applied/attributed pipeline
     with `source:'rtc-readback'` (distinct from `pairwise`/`pooled`) so a consumer can tell where the
     number came from. Reset-suspect recs are excluded above; their placement is unmeasured, not
     off by a knowable amount. */
  (recs || []).forEach(function (r, ri) {
    var o = _readbackShiftSec(r, tolSec);
    if (o == null) return;
    findings.push({
      node: r.node,
      rec: ri,
      offsetSec: o,
      againstNodes: [],
      peakOverFloor: null,
      method: RTC_READBACK_METHOD,
      source: 'rtc-readback',
      rtcVerifiedAtMs: r.rtcVerifiedAtMs != null && isFinite(r.rtcVerifiedAtMs) ? r.rtcVerifiedAtMs : null,
      note: r.node + ' RTC readback declares clock ' + Math.abs(Math.round(o)) + 's ' + (o > 0 ? 'BEHIND' : 'AHEAD OF') + ' host — declared, not silently corrected.'
    });
  });
  return { pairs: pairs, pairsNotExamined: pairsNotExamined, findings: findings, unattributed: unattributed, beatCheck: _beatSkewCheck(recs, pairs, opts), vetoes: vetoes, seamCensus: seamCensus };
}

var RTC_READBACK_METHOD = 'device+host RTC readback (`_rtclog.csv` via capture-host/writers.RingClockLogWriter, matched within \u00b112 h of the recording start)';

/* The seconds to ADD to a record so that it agrees with the host that read its clock, or null when
   nothing measured that, when the clock may have reset, or when the offset is inside the match
   tolerance. The detector declares this number and `runFusion` applies it, so both read it here. */
function _readbackShiftSec(r, tolSec) {
  if (!r || r.rtcResetSuspect === true) return null;
  var o = r.rtcOffsetS;
  return o != null && isFinite(o) && Math.abs(o) > tolSec ? o : null;
}

/* ── BEAT-LEVEL CORROBORATION OF THE EVENT-DERIVED SKEW (§F6) ──────────────────────────────────────
   Everything above is estimated from SPARSE EVENT times — a handful of desaturations and apneas per
   night, cross-correlated on a coarse grid, with a ±120 s fusion tolerance. That is the right
   instrument for "is a device 42 minutes out", and it is a blunt one for anything smaller.

   Two hr-bearing nodes carry tens of thousands of BEATS over the same night, and `fitClockDrift`
   already turns two beat trains into an offset with its own chance control. Now that the beats reach
   the fusion (§F6's carrier above), that far sharper estimate is computable here.

   IT CORROBORATES; IT DOES NOT DECIDE. `skewApplied` shifts real event times, and nothing in this
   function is allowed to influence which node gets shifted or by how much — the event path's decisions
   are unchanged, byte for byte. What this adds is a second observer that can DISAGREE, and a
   disagreement between a coarse and a sharp estimate of the same quantity is a finding either way.

   A beat offset is reported only when `fitClockDrift` says it is confident (correspondence clearing
   its own chance control), because an unconfident beat fit is exactly the "unwrap failure wearing the
   same units" the drift briefs' §6 guardrail is about. */
function _beatSkewCheck(recs, pairs, opts) {
  opts = opts || {};
  var minBeats = opts.minBeatsForCheck != null ? opts.minBeatsForCheck : 500;
  var withBeats = (recs || []).filter(function (r) {
    return r && r.beats && r.beats.n >= minBeats && !r.dateUnknown;
  });
  if (withBeats.length < 2) return { pairs: [], pairsNotExamined: 0, reason: 'fewer than two nodes carry a usable beat series' };
  /* A record can carry beats and no event, so its beats say when it ran. Each span is read ONE time: a night
     holds tens of thousands of beats, and a span for each pair cost 40 s over 60 nights (Tern #24618). */
  var spans = withBeats.map(function (r) {
    return _stampSpan(r.beats.tMs, function (t) {
      return t;
    });
  });
  var out = [];
  var notExamined = 0;
  for (var i = 0; i < withBeats.length; i++)
    for (var j = i + 1; j < withBeats.length; j++) {
      var A = withBeats[i],
        B = withBeats[j];
      /* Two nights share no beat, so a fit over them compares nothing (T4). The pair is counted, not dropped. */
      if (!_spansCanMeet(spans[i], spans[j], opts)) {
        if (A.node !== B.node) notExamined++;
        continue;
      }
      var aRec = recs.indexOf(A),
        bRec = recs.indexOf(B);
      /* A PAIR WHOSE EITHER SIDE CARRIES A DECLARED CLOCK DEFECT REFUSES BEFORE THE FIT (D17, #3989).
         `fitClockDrift` fits an offset AND a rate across the whole span, so a device-clock step
         inside it lands in both numbers — and `confident:true` over a stepped span is the shape
         §∅ and the 2026-09-17 ruling both refuse. Published on the SAME KEYS as the no-fit arm
         below rather than dropped from `out`: a pair silently missing is indistinguishable from a
         pair nobody could build, and `reason` is the field that carries that difference. */
      var refusal = _pairRefusalReason(A, B);
      if (refusal) {
        out.push({
          a: A.node,
          b: B.node,
          aRec: aRec,
          bRec: bRec,
          offsetSec: null,
          driftPpm: null,
          wrappedDriftPpm: null,
          wrappedConcentration: null,
          maxDriftPpm: null,
          spanMin: null,
          confident: false,
          reason: refusal
        });
        continue;
      }
      var fit = fitClockDrift(Array.prototype.slice.call(A.beats.tMs), Array.prototype.slice.call(B.beats.tMs), {});
      if (!fit || fit.offsetMs == null) {
        /* SAME KEYS ON THE REFUSAL ARM. A shape that changes with the outcome makes a consumer's
           `'driftPpm' in pair` mean "a fit happened", not "a rate exists" — so the rate keys are
           present and null here, exactly as §∅ requires absence to be represented. */
        out.push({
          a: A.node,
          b: B.node,
          aRec: aRec,
          bRec: bRec,
          offsetSec: null,
          driftPpm: null,
          wrappedDriftPpm: null,
          wrappedConcentration: null,
          maxDriftPpm: null,
          spanMin: null,
          confident: false,
          reason: fit ? fit.reason : 'no fit'
        });
        continue;
      }
      /* The event-derived lag for the SAME pair, if one was estimated, so the two observers can be
         compared directly. `estimateEventLag(A,B)` and `fitClockDrift(A,B)` share the a→b direction. */
      var ev = null;
      for (var k = 0; k < (pairs || []).length; k++) {
        /* By RECORD: a node has one record for each night, and each night has its own lag (T3). */
        if (pairs[k].aRec === aRec && pairs[k].bRec === bRec) ev = pairs[k].lagSec;
        else if (pairs[k].aRec === bRec && pairs[k].bRec === aRec) ev = -pairs[k].lagSec;
      }
      var beatSec = fit.offsetMs / 1000;
      out.push({
        a: A.node,
        b: B.node,
        aRec: aRec,
        bRec: bRec,
        offsetSec: +beatSec.toFixed(3),
        nBeats: Math.min(A.beats.n, B.beats.n),
        correspondence: fit.medianCorrespondence,
        chance: fit.chanceCorrespondence,
        confident: fit.confident === true,
        reason: fit.reason,
        /* THE RATE, AND THE FIELDS THAT SAY WHETHER IT IS ONE. This check reported an OFFSET and
           nothing else, so a constant inter-node offset and an offset that WALKS were the same value
           to it at every instant — it could not see the defect it reads as guarding against, and the
           −137 ppm walk `fitClockDrift` reported `confident:true` passed it untouched. The producer
           computed all of this and the seam dropped it, which is the same shape as `beatCheck` itself
           being computed by `detectClockSkew` and dropped by `runFusion` (#2462).
           ⚠️ A BARE `driftPpm` WOULD BE WORSE THAN NONE, and that is why four fields cross, not one.
           `fitClockDrift`'s own contract says a ppm from it "is not evidence unless a closure residual
           is quoted beside it" — it may carry whole-RR sawtooth, since no unwrap is performed. So the
           phase-aware pair travels with it (`wrappedConcentration` near 1 = every block agrees on the
           phase; low = undersampled, where the number is not a measurement), `maxDriftPpm` travels so
           "no drift" is distinguishable from "drift beyond my reach", and `spanMin` travels because
           §🔒.7 forbids quoting a ppm without its span. A consumer that wants the rate gets the means
           to judge it; none of these is a verdict this function invented. */
        driftPpm: fit.driftPpm != null ? +fit.driftPpm.toFixed(1) : null,
        wrappedDriftPpm: fit.wrappedDriftPpm,
        wrappedConcentration: fit.wrappedConcentration,
        maxDriftPpm: fit.maxDriftPpm != null ? +fit.maxDriftPpm.toFixed(1) : null,
        spanMin: fit.spanMin,
        eventLagSec: ev,
        /* DISAGREEMENT, against the coarse estimator's OWN resolution. The event lag is quoted off a
           30 s grid with a ±60 s match window, so anything inside that is agreement by construction;
           only a gap wider than the coarse instrument can explain is a real conflict. */
        disagrees: ev == null || fit.confident !== true ? null : Math.abs(beatSec - ev) > 2 * (opts.matchSec != null ? opts.matchSec : 60)
      });
    }
  return { pairs: out, pairsNotExamined: notExamined };
}

/* P8/kernel: compare each node's stamped physiology-kernel hash against THIS
   Integrator's own DexKernel.HASH. A node whose hash differs (or is missing) was
   built against a different rulebook — flag it so a cross-deployment threshold
   drift can't masquerade as agreement. Additive: legacy exports (no kernel stamp)
   are reported as 'missing', never crash. */
function auditNodeKernels(recs) {
  var expected = (typeof window !== 'undefined' && window.DexKernel && window.DexKernel.HASH) || null;
  var version = (typeof window !== 'undefined' && window.DexKernel && window.DexKernel.VERSION) || null;
  var nodes = [],
    mismatches = [],
    seen = {};
  (recs || []).forEach(function (r) {
    var key = r.node + '|' + (r.kernelHash || '');
    if (seen[key]) return;
    seen[key] = 1;
    var hash = r.kernelHash || null;
    var status = hash == null ? 'missing' : expected != null && hash === expected ? 'match' : 'mismatch';
    var entry = { node: r.node, hash: hash, version: r.kernelVersion || null, status: status };
    nodes.push(entry);
    if (status !== 'match') mismatches.push(entry);
  });
  return { expected: expected, version: version, nodes: nodes, mismatches: mismatches, ok: mismatches.length === 0 };
}
/* A copy of `r` with every instant it carries moved by `shift` ms: the events, the window, the
   coverage segments, the compute span, the beat times and each series. A part left on the old axis
   makes one record hold two clocks: `recSegments` read an unmoved segment beside a moved window.
   `seams` is a count and `rtcVerifiedAtMs` is an instant of the verifying host, so both stay.
   A FITTED shift that no rate confirmed passes `keepHeartRate`: the beats and the heart-rate and SpO2
   series stay, and `clockAxisKept` names each one that stayed. On the trio folds the heart rate
   contradicted most pairwise fits, so a fit alone may not move a correct heart rate. A measured shift
   (an RTC readback is one) and a fit that `testClockShift` confirmed move the whole record. */
function _shiftRec(r, shift, keepHeartRate) {
  var copy = {};
  for (var k in r) if (Object.prototype.hasOwnProperty.call(r, k)) copy[k] = r[k];
  copy.events = (r.events || []).map(function (e) {
    var e2 = {};
    for (var k2 in e) if (Object.prototype.hasOwnProperty.call(e, k2)) e2[k2] = e[k2];
    if (e2.tMs != null && isFinite(e2.tMs)) e2.tMs = e2.tMs + shift;
    return e2;
  });
  if (copy.t0Ms != null && isFinite(copy.t0Ms)) copy.t0Ms = copy.t0Ms + shift;
  if (copy.endMs != null && isFinite(copy.endMs)) copy.endMs = copy.endMs + shift;
  var _moved = function (o, keys) {
    if (!o || typeof o !== 'object') return o;
    var o2 = Object.assign({}, o);
    keys.forEach(function (k3) {
      if (Number.isFinite(o2[k3])) o2[k3] += shift;
    });
    return o2;
  };
  var _movedRows = function (rows, key) {
    return rows.map(function (row) {
      return _moved(row, [key]);
    });
  };
  if (copy.coverage && Array.isArray(copy.coverage.segments)) {
    copy.coverage = Object.assign({}, copy.coverage, { segments: _movedRows(copy.coverage.segments, 'startMs') });
  }
  if (copy.computeSpan) copy.computeSpan = _moved(copy.computeSpan, ['startMs', 'endMs', 'gridStartMs']);
  if (copy.series && copy.series.resp && Array.isArray(copy.series.resp.pts)) {
    /* INTEGRATOR-COMPARATORS A1 — the breathing series is compared window by window with the other
       nodes, so it moves with the events on each path or it pairs the wrong minutes. */
    copy.series = Object.assign({}, copy.series, { resp: Object.assign({}, copy.series.resp, { pts: _movedRows(copy.series.resp.pts, 'tMs') }) });
  }
  /* INTEGRATOR-COMPARATORS A3, A4 — these series ride the clock of the beats. A measured shift moves
     them. A fitted shift does not, by the rule for the heart rate. */
  var _comparatorSeries = ['beatDiff', 'motionVote', 'posture', 'stage'];
  var _summarySeries = ['activitySeries', 'effortSeries', 'posture'].filter(function (k5) {
    return copy.summary && Array.isArray(copy.summary[k5]) && copy.summary[k5].length;
  });
  if (keepHeartRate) {
    var kept = ['cells', 'hr', 'hrvEpochs', 'spo2'].concat(_comparatorSeries).filter(function (k4) {
      return copy.series && copy.series[k4] != null;
    });
    if (copy.beats && copy.beats.tMs) kept.unshift('beats');
    copy.clockAxisKept = kept.concat(
      _summarySeries.map(function (k6) {
        return 'summary.' + k6;
      })
    );
    return copy;
  }
  /* D4 — THE SUMMARY HOLDS INSTANTS TOO. #8472 moved `series` and left these, so the motion gate and the
     position split read the old axis beside moved events. */
  if (_summarySeries.length) {
    copy.summary = Object.assign({}, copy.summary);
    _summarySeries.forEach(function (k7) {
      copy.summary[k7] = _movedRows(copy.summary[k7], 'tMs');
    });
  }
  /* The spans of the positions ride the clock of their labels (Tern #31863, point 5). Left behind, they placed
     moved events in the position of another minute. */
  var grid = copy.summary && copy.summary.postureGrid;
  if (grid && Array.isArray(grid.spans)) {
    copy.summary = Object.assign({}, copy.summary, {
      postureGrid: Object.assign({}, grid, {
        spans: grid.spans.map(function (sp) {
          return _moved(sp, ['startMs', 'endMs']);
        })
      })
    });
  }
  if (copy.beats && copy.beats.tMs && typeof copy.beats.tMs.map === 'function') {
    copy.beats = Object.assign({}, copy.beats, {
      tMs: copy.beats.tMs.map(function (b) {
        return b + shift;
      })
    });
  }
  if (copy.series) {
    copy.series = Object.assign({}, copy.series);
    if (Array.isArray(copy.series.cells)) copy.series.cells = _movedRows(copy.series.cells, 'tMs');
    if (Array.isArray(copy.series.hrvEpochs)) copy.series.hrvEpochs = _movedRows(copy.series.hrvEpochs, 'tMs');
    if (copy.series.hr && Array.isArray(copy.series.hr.pts)) copy.series.hr = Object.assign({}, copy.series.hr, { pts: _movedRows(copy.series.hr.pts, 'tMs') });
    if (copy.series.spo2) copy.series.spo2 = _moved(copy.series.spo2, ['t0Ms']);
    _comparatorSeries.forEach(function (k5) {
      var ser = copy.series[k5];
      if (ser && Array.isArray(ser.pts)) copy.series[k5] = Object.assign({}, ser, { pts: _movedRows(ser.pts, 'tMs') });
    });
  }
  return copy;
}
/* CPAP-CLOCK-CONSUMER §5: a pooled residual larger than this on a measured rung flags. One scoreable
   event is 10 s (#9603 rule 3), so a larger residual can move an event across a match boundary. */
var CLOCK_ALIGN_FLAG_SEC = 10;
function runFusion(recs, opts) {
  opts = opts || {};
  var dtMs = (opts.toleranceSec != null ? opts.toleranceSec : 120) * 1000;
  // ── P8/kernel audit: every node carries the physiology-kernel stamp of the
  // build that produced it. If a node's hash ≠ THIS Integrator's own kernel
  // hash (or is missing), the two are running different threshold rulebooks —
  // they would "agree with themselves" while silently diverging. Surface it. ─
  var kernelAudit = auditNodeKernels(recs);

  /* CROSS-DEVICE-CLOCK-SKEW §3.1/§3.2 — measure the skew BEFORE fusing, declare it, and align on it.
     The ResMed sits on its own cell network, so it cannot be NTP-disciplined and the offset is
     permanent: refusing to fuse would mean permanently discarding a signal that is perfectly good
     apart from its timestamps. So the offset is FITTED from the data and APPLIED — but never
     silently. Everything it touches is stamped, `clockSkew` rides in the fusion output, and the
     render surfaces it as a warning banner, because a corrected number that does not say it was
     corrected is the failure this whole line of work exists to stop.

     Applied to a SHALLOW COPY: the caller's recs keep their original timestamps, so nothing
     downstream inherits a shifted clock by surprise. */
  /* CPAP-CLOCK-CONSUMER §5 — A MEASURED RUNG GOES FIRST, AND ONCE.
     A rec whose node declared `clockAlignment` rung 1 or 2 (the box measured the device clock against
     its own, `cpap_clock_companion.py`) moves by that `shiftMs` before any detector or fit sees it.
     That node then takes no fitted skew: the pooled fit still runs on it, on the SHIFTED events, and
     what it finds is the RESIDUAL — the check on the measurement, never a second correction.
     Refused, so the node takes rung 3 exactly as before, when:
       · a night's sessions disagree (`mixed`): one shift would be wrong for part of the night;
       · the rung names no finite `shiftMs`;
       · only part of a node's recs carry a measured rung: the node-level fit and the fitted skew
         would then mix two axes. */
  var alignApplied = [];
  var alignRefused = [];
  var _measuredNodes = {};
  if (opts.applyClockAlignment !== false) {
    var _alignOf = function (r) {
      var ca = r && r.clockAlignment;
      if (!ca || (ca.rungLevel !== 1 && ca.rungLevel !== 2)) return null;
      if (ca.mixed === true) return { refuse: 'sessions-disagree' };
      if (typeof ca.shiftMs !== 'number' || !isFinite(ca.shiftMs)) return { refuse: 'shift-absent' };
      return { ca: ca };
    };
    var _nodeOk = {};
    (recs || []).forEach(function (r) {
      if (!r || !r.events || !r.events.length) return;
      var a = _alignOf(r);
      var ok = !!(a && a.ca);
      _nodeOk[r.node] = _nodeOk[r.node] == null ? ok : _nodeOk[r.node] && ok;
    });
    recs = (recs || []).map(function (r, ri) {
      var a = _alignOf(r);
      if (!a) return r;
      if (a.refuse || !_nodeOk[r.node]) {
        alignRefused.push({ node: r.node, rung: r.clockAlignment.rung || null, reason: a.refuse || 'node-partly-measured' });
        return r;
      }
      var copy = _shiftRec(r, a.ca.shiftMs);
      copy.clockAlignmentApplied = { rung: a.ca.rung || null, rungLevel: a.ca.rungLevel, shiftMs: a.ca.shiftMs, offsetSec: a.ca.offsetSec != null ? a.ca.offsetSec : null };
      _measuredNodes[r.node] = true;
      alignApplied.push({
        node: r.node,
        rec: ri,
        rung: a.ca.rung || null,
        rungLevel: a.ca.rungLevel,
        shiftMs: a.ca.shiftMs,
        offsetSec: a.ca.offsetSec != null ? a.ca.offsetSec : null,
        night: a.ca.night != null ? a.ca.night : null
      });
      return copy;
    });
  }
  var _tolSec = opts.toleranceSec != null ? opts.toleranceSec : 120;
  var skewApplied = [];
  /* Each entry is a shift that was NOT made, with its reason. A held finding stays in `findings`. */
  var skewNotApplied = [];
  var _heldFindings = {};
  /* THE READBACK MOVES FIRST (board #21065, P2). A readback measures one clock, as a companion file does,
     so it moves its record before any detector or fit runs. Applied after them, it left the fits to read
     the unmoved events: the pooled fit then moved the correct partner by the same delay, the other way,
     and no event fused. What a fit finds after this step is the RESIDUAL.
     Each record moves by its OWN readback. A second record of the node can be of another night, or can
     follow a clock set, so the offset of its neighbour says nothing about it. */
  if (opts.applyClockSkew !== false) {
    recs = (recs || []).map(function (r, ri) {
      var o = _readbackShiftSec(r, _tolSec);
      if (o == null || !_movesByReadback(r)) return r;
      var copy = _shiftRec(r, o * 1000);
      copy.clockSkewApplied = { offsetSec: o, peakOverFloor: null, method: RTC_READBACK_METHOD, source: 'rtc-readback', z: null, pValue: null, spreadSec: null };
      skewApplied.push({ node: r.node, rec: ri, offsetSec: o, source: 'rtc-readback', spreadSec: null, rateTests: [], confirmed: null, notConfirmedReason: null });
      return copy;
    });
  }
  /* A record that has its own readback, with a value over the tolerance (it moved) or inside it (its
     clock is right). A comparison of events has no authority to move such a record, however many partners
     agree (V1, board #21125). It says nothing about another record of the same node (M1, #21159). */
  function _ownReadback(r) {
    return _hasReadback(r) && !_measuredNodes[r.node] && !!r.events && r.events.length > 0;
  }
  /* A quiet night has a heart rate and no event. Its readback moves it too: the search for a clock shift
     reads it as measured, and a late heart rate would then put the blame on the correct partner (#24627). */
  function _movesByReadback(r) {
    var hr = r && r.series && r.series.hr;
    return _ownReadback(r) || (_hasReadback(r) && !_measuredNodes[r.node] && !!(hr && hr.pts && hr.pts.length));
  }
  var skew = detectClockSkew(recs, { toleranceSec: _tolSec, minPeakOverFloor: opts.minPeakOverFloor });
  /* REFINE the coarse skew to seconds, and ATTRIBUTE it per contributing sensor.
     `detectClockSkew` scans a 30 s grid with a ±60 s match window, so its lag cannot honestly be
     quoted finer than that. Each partner node is split BY IMPULSE so every contribution is
     attributable to a sensor AND a mechanism — on the real corpus a finger oximeter (desaturation), a
     chest ECG (autonomic surge) and an arm IMU (movement) agreed to within 12 s through unrelated
     physiology, and it is seeing those three SEPARATELY that makes the number auditable rather than
     asserted. Channels that cannot be estimated are kept with a reason, so a sensor that was absent or
     too quiet is visible rather than silently missing. */
  var skewFits = {};
  /* POOLED-FIT-DECIDES (EXPORT-PATH-UNREACHABLE-FOLLOWUPS-V) — this loop used to be
     `skew.findings.forEach`, i.e. the pooled fit only ever ran for a node the COARSE detector had
     ALREADY declared skewed, and then only to REPORT a refinement. Two consequences, both measured on
     the 24 trio nights that also carry CPAP EDFs:

       coarse detectClockSkew produced a CPAPDex finding      1 / 24
       pooled fit confident                                  19 / 24
       pooled offset inside the documented 30-50 min band    24 / 24  (37.6-41.7 min, tight)

     So the Integrator corrected ONE night in twenty-four while the instrument it already shipped
     would correct nineteen. The veto is not the `minPeakOverFloor` threshold — on the corpus most
     nights score 5-12 against a bar of 4 — it is the ALL-PARTNERS-MUST-AGREE clause: ECGDex emits
     sleep stages and autonomic surges, cannot witness a respiratory event, and its noise lag then
     discards the whole night. A witness that could not see the event has no business casting a veto.

     `tools/trio-batch.mjs` already does the right thing — one unconditional
     `fitClockOffsetPooled(cpapApneaTimes, allWearableChannels, {})` per night. This runs the same
     way: EVERY dated node with events is fitted as the anchor against every OTHER node's channels.

     ATTRIBUTION falls out of the statistic rather than needing a rule. The pooled fit scores one
     candidate offset across all channels at once, so for the node whose clock is actually wrong every
     channel agrees at the same large offset (a sharp confident peak), while for a healthy node its
     channel set is split — the offender pulls one way, its peers sit at zero — and the peak lands at
     ~0. The offender is therefore simply the confident fit with the largest |offset|. */
  var _timesOf = function (r) {
    return r.events
      .map(function (e) {
        return e.tMs;
      })
      .filter(function (t) {
        return t != null && isFinite(t);
      });
  };
  var _chansOf = function (r) {
    var byImpulse = {};
    r.events.forEach(function (e) {
      if (e.tMs == null || !isFinite(e.tMs)) return;
      var k = e.impulse || 'event';
      (byImpulse[k] = byImpulse[k] || []).push(e.tMs);
    });
    return Object.keys(byImpulse)
      .sort()
      .map(function (imp) {
        return { node: r.node, channel: imp, times: byImpulse[imp] };
      });
  };
  /* ONE FIT FOR EACH RECORD (T3, Tern #21252). The anchor was the LAST record of the node, and its shift
     moved each record of the node: with two nights, the order of the files decided if a correct night
     moved. The partners are the records of other nodes that this record can meet. */
  var _fitFor = function (rec) {
    var anchor = _timesOf(rec);
    /** @type {any[]} */ var chans = [];
    (recs || []).forEach(function (r) {
      if (!r || r.dateUnknown || !r.events || !r.events.length || r.node === rec.node) return;
      if (_recsCanMeet(rec, r, opts)) chans = chans.concat(_chansOf(r));
    });
    /* POOLED, not voted (POOLED-CLOCK-FIT-2026-07-31-BRIEF §5.5). A REPORTED refinement only —
       `skewApplied` below shifts events by `skew.findings[].offsetSec` from `detectClockSkew`, never by
       anything computed here — so the cutover changes what a reader is TOLD, not what is done to the
       data. On the 31-night corpus it put 29/29 pre-correction nights in the expected band against
       22/25 for the vote, and resolved 4 nights no single channel could fit at all. */
    return anchor.length && chans.length ? fitClockOffsetPooled(anchor, chans, opts) : null;
  };
  /** @type {any[]} */ var recFits = (recs || []).map(function (r) {
    return r && !r.dateUnknown && r.events && r.events.length ? _fitFor(r) : null;
  });
  /* `clockSkew.fits` names ONE fit for each node, for the reader. With two records it is the confident one
     with the largest z, so the order of the files does not decide it. Nothing moves by this map. */
  recFits.forEach(function (fit, ri) {
    if (!fit) return;
    var cur = skewFits[recs[ri].node];
    var rank = function (f) {
      return [f.confident ? 1 : 0, f.z != null && isFinite(f.z) ? f.z : -Infinity, f.offsetSec != null && isFinite(f.offsetSec) ? f.offsetSec : -Infinity];
    };
    var a = rank(fit),
      b = cur ? rank(cur) : null;
    if (!b || a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2])))) skewFits[recs[ri].node] = fit;
  });

  /* THE CORRECTION THAT IS APPLIED (EXPORT-PATH-UNREACHABLE-FOLLOWUPS-V).
     Previously: `skew.findings[].offsetSec` — the coarse detector's number, quoted off a 30 s grid
     with a ±60 s match window, and only ever available on a night the coarse detector had already
     accepted. Now the POOLED fit decides and supplies the number, because it is both more available
     (19/24 vs 1/24) and finer (#624 took it sub-second; the coarse grid cannot resolve below 30 s).

     ONE node is corrected per fusion — the confident pooled fit with the largest |offset|, and only
     when that exceeds the match tolerance. That matches the physical model this corpus shows: the
     phone/host-captured devices share one clock, and it is the CPAP — on its own cell modem, with no
     user-settable clock and no NTP — that drifts away from them. Correcting two nodes at once from
     mutually-derived offsets would double-count the same relative shift.
     LIMITATION, stated rather than hidden: if two devices are independently skewed, only the larger
     is corrected here, and `clockSkew.fits` carries every node's fit so the second is visible.

     The coarse detector is KEPT — its `pairs` are the per-partner diagnostics a reader needs to see
     WHICH sensor corroborated, and its `findings` still ride in the output — it simply no longer
     holds a veto over the better instrument. */
  /* WHICH NODE IS THE ONE WITH THE WRONG CLOCK — decided by the physical asymmetry, not by the
     statistic, because the statistic cannot decide it. Fitting A-vs-rest and B-vs-rest recovers the
     SAME relative shift with opposite signs, and on the corpus `nNodes` is 3 for every node on almost
     every night, so corroboration breadth does not separate them either: ranking by it still blamed
     OxyDex for the CPAP's 39 min on 2026-06-25/28 and ECGDex on 07-11.

     What DOES separate them is documented in this file already and in tools/trio-batch.mjs: the
     wearables are captured through one host and share its disciplined clock (measured at 0.10-0.39 s
     apart on box-captured nights), while "the ResMed sits on its own cell network, so it cannot be
     NTP-disciplined and the offset is permanent". So the un-disciplined device is the one that moves,
     and on all 24 corpus nights carrying both it is the CPAP.

     Named as a PROPERTY with its reason rather than assumed silently: a node listed here is one whose
     clock no host can set. Anything not listed keeps the previous behaviour exactly — the pairwise
     detector's own attribution — so this widens what gets corrected without inventing a side for any
     node the evidence cannot place. */
  var UNDISCIPLINED_NODES = { CPAPDex: 'no user-settable clock, no NTP — its offset is permanent and must be measured' };
  /* P1 (Tern #21065) — A PAIR IS STATED AS A FAULT ONLY WHEN A FIT CONFIRMS IT. The pooled fit has its
     own null test, so a confident fit of either node whose shift agrees with the lag of the pair is
     the evidence that the lag is not chance. A fit states the shift to ADD to its own node: the lag
     itself for `a`, and the opposite sign for `b`.
     The fit reads the TWO RECORDS of the entry (R1, Petrel #21164), not `skewFits`. That one is for a
     node: with two records of one node it anchors on the last record and pools both as channels, so the
     order of the files decided if the lag of the other record was confirmed. */
  (skew.unattributed || []).forEach(function (p) {
    var two = [recs[p.aRec], recs[p.bRec]];
    var sides = [
      { fit: fitClockOffsetPooled(_timesOf(two[0]), _chansOf(two[1]), opts), want: p.lagSec },
      { fit: fitClockOffsetPooled(_timesOf(two[1]), _chansOf(two[0]), opts), want: -p.lagSec }
    ].filter(function (s) {
      return !!s.fit;
    });
    if (!sides.length) return;
    p.fitAgrees = sides.some(function (s) {
      return s.fit.confident === true && s.fit.offsetSec != null && isFinite(s.fit.offsetSec) && Math.abs(s.fit.offsetSec - s.want) <= _tolSec;
    });
  });
  /* A read record of the same node that is skewed against a partner of record `ri`: its good clock shows
     that the PARTNER is the late one, so `ri` takes no shift from that partner (M1, Tern #21181). A read
     record that met none of these partners says nothing about `ri` (T4). */
  var _readSaysPartnerIsLate = function (ri) {
    var mine = {};
    skew.pairs.forEach(function (p) {
      if (p.a === p.b) return;
      if (p.aRec === ri) mine[p.bRec] = 1;
      if (p.bRec === ri) mine[p.aRec] = 1;
    });
    return skew.pairs.some(function (p) {
      if (p.a === p.b || !p.skewed) return false;
      var sib = function (own, other) {
        return own !== ri && recs[own].node === recs[ri].node && _ownReadback(recs[own]) && mine[other] === 1;
      };
      return sib(p.aRec, p.bRec) || sib(p.bRec, p.aRec);
    });
  };
  var _cands = recFits
    .map(function (fit, ri) {
      return { node: recs[ri] ? recs[ri].node : null, rec: ri, fit: fit };
    })
    .filter(function (c) {
      return Object.prototype.hasOwnProperty.call(UNDISCIPLINED_NODES, c.node) && !_measuredNodes[c.node] && !_ownReadback(recs[c.rec]) && !_readSaysPartnerIsLate(c.rec);
    })
    .filter(function (c) {
      return c.fit && c.fit.confident && c.fit.offsetSec != null && isFinite(c.fit.offsetSec) && Math.abs(c.fit.offsetSec) > _tolSec;
    })
    /* ATTRIBUTION — rank on CORROBORATION BREADTH, not on magnitude. Ranking by |offset| alone
       mis-attributed 4 of 24 corpus nights (2026-06-15 and 07-11 blamed OxyDex/ECGDex for the CPAP's
       own ~39 min, with the sign flipped): a healthy node fitted against a skewed partner sees that
       partner's large offset too, so the shift is real but the side is wrong.
       `nNodes` separates them. It counts the DISTINCT partner nodes backing the winning cluster, so
       the node whose clock is actually wrong is corroborated by every peer (3 wearables agree the CPAP
       is late), while a healthy node's large-offset cluster is backed only by the offender itself.
       Magnitude breaks ties last, after corroboration and then significance. */
    .sort(function (x, y) {
      var xn = x.fit.nNodes || 0,
        yn = y.fit.nNodes || 0;
      if (xn !== yn) return yn - xn;
      var xz = x.fit.z || 0,
        yz = y.fit.z || 0;
      if (xz !== yz) return yz - xz;
      return Math.abs(y.fit.offsetSec) - Math.abs(x.fit.offsetSec);
    });
  var _pooledPick = _cands.length ? _cands[0] : null;
  /* A pairwise finding on a node that took a measured shift is a disagreement with the measurement,
     not a correction to apply. It leaves `clockSkew.findings` (the banner says "realigned" for each
     one) and rides in `clockAlignment.pairwiseFindings`; the 10 s flag below reports the size. */
  var _onMeasured = skew.findings.filter(function (f) {
    return _measuredNodes[f.node];
  });
  if (_onMeasured.length) {
    var _skew2 = /** @type {any} */ ({});
    for (var _sk in skew) if (Object.prototype.hasOwnProperty.call(skew, _sk)) _skew2[_sk] = skew[_sk];
    _skew2.findings = skew.findings.filter(function (f) {
      return !_measuredNodes[f.node];
    });
    skew = _skew2;
  }

  var skewRefused = /** @type {any[]} */ ([]);
  /* A readback moved its record before this point, so its finding proposes no shift. */
  var _searchSkip = {};
  skew.findings.forEach(function (f) {
    if (f.source !== 'rtc-readback') _searchSkip[f.rec] = true;
  });
  _cands.forEach(function (c) {
    if (c.node === _cands[0].node) _searchSkip[c.rec] = true;
  });
  var rateSearch = searchClockShifts(recs, _searchSkip);
  if ((skew.findings.length || _pooledPick) && opts.applyClockSkew !== false) {
    var byRec = {};
    var _listedRead = {};
    skew.findings.forEach(function (f) {
      /* The coarse finding's own number is superseded by the pooled one for the SAME node — same
         correction, measured better — so a night the coarse detector did accept is not shifted twice
         nor shifted by the blunter estimate. */
      /* ONE relative shift, ONE node moved (#20964, OV-1 rule 4). The pooled fit already lines its
         node up with the others, so a pairwise move of a SECOND node counts the same shift twice. An
         `rtc-readback` finding already moved its record, before the fits ran. A pairwise finding on
         that node is what is left over: it disagrees with a measurement, so it is listed, not applied. */
      if (f.source === 'rtc-readback') return;
      /* M1 (Tern #21181): a readback is a fact about ONE record. When a read record made a pair with a
         partner of the finding, its good clock shows that the partners are the late ones, so no record
         moves. When none did, the finding is about a record that nothing read, and that record moves. */
      var _listRead = function () {
        recs.forEach(function (r, ri) {
          if (!_ownReadback(r) || r.node !== f.node || _listedRead[ri]) return;
          _listedRead[ri] = true;
          skewNotApplied.push({ node: f.node, rec: ri, offsetSec: f.offsetSec, reason: Math.abs(r.rtcOffsetS) > _tolSec ? 'readback-moved-this-node' : 'readback-found-this-clock-right' });
        });
      };
      if (_ownReadback(recs[f.rec]) || _readSaysPartnerIsLate(f.rec)) {
        _listRead();
        _heldFindings[f.node] = true;
        return;
      }
      /* Held only when a record of the chosen node that MOVES can meet this one: a fit of another night
         says nothing about this record (T3). */
      var _heldBy =
        _pooledPick && f.node !== _pooledPick.node
          ? _cands.find(function (c) {
              return c.node === _cands[0].node && _recsCanMeet(recs[f.rec], recs[c.rec], opts);
            })
          : null;
      if (_heldBy) {
        skewNotApplied.push({ node: f.node, rec: f.rec, offsetSec: f.offsetSec, reason: 'pooled-fit-moved-another-node', movedNode: _heldBy.node });
        return;
      }
      _listRead();
      byRec[f.rec] = f;
    });
    /* Each record of the chosen node moves by its OWN confident fit (T3). A record with none stays. */
    _cands.forEach(function (c) {
      if (!_pooledPick || c.node !== _pooledPick.node) return;
      byRec[c.rec] = {
        node: c.node,
        rec: c.rec,
        /* `fitClockOffsetPooled` returns the shift that must be ADDED to the ANCHOR (this node) to
           line it up with the others — the same direction detectClockSkew's offsetSec carries, which
           is why it can be substituted here without a sign flip. The gate pins that direction. */
        offsetSec: c.fit.offsetSec,
        peakOverFloor: c.fit.z != null ? c.fit.z : null,
        method: 'pooled joint fit across every partner channel (POOLED-CLOCK-FIT §5.5)',
        source: 'pooled',
        z: c.fit.z,
        pValue: c.fit.pValue,
        spreadSec: c.fit.spreadSec,
        note: c.fit.reason || null
      };
    });
    /* THE VETO. A pairwise shift needs a rate that confirms it. A pooled shift reads many channels against its
       own null, so it applies until a rate contradicts it. Only a node of UNDISCIPLINED_NODES gets a pooled
       shift: the CPAP runs on its own clock and nothing sets it, so a real offset is likely there. No other
       device gets this exception. A pooled shift that no rate confirmed carries `confirmed: false` and why. An RTC readback is a measurement of the device
       clock, so no rate judges it. A refused shift leaves `findings`, because the banner says "realigned" for
       each one, and it stays in `refused` with its reason and its tests.
       Each record has its own shift, so each record has its own test (T3): the rates of one night do not judge another. */
    var _proposed = Object.assign({}, byRec);
    Object.keys(_proposed).forEach(function (key) {
      var ri = +key,
        f = _proposed[ri];
      var w = testClockShift(recs, ri, f.offsetSec, _proposed);
      f = byRec[ri] = Object.assign({}, f, { rateTests: w.tests, confirmed: w.confirmed, notConfirmedReason: w.reason });
      if (f.source === 'pooled' ? !w.contradicted : w.confirmed) return;
      delete byRec[ri];
      skewRefused.push({
        node: f.node,
        rec: ri,
        offsetSec: f.offsetSec,
        source: f.source || 'pairwise',
        reason: w.reason,
        rateTests: w.tests
      });
    });
    /* The rate refused the pooled shift, so the outranked finding was held back for a move that did not happen.
       Its reason says so: neither clock moved (Tern #22957). */
    skewNotApplied = skewNotApplied.map(function (m) {
      if (m.reason !== 'pooled-fit-moved-another-node') return m; // a readback held this one, and it still does
      /* Only the records of the chosen node that can meet this one held it. One of them still moves: the reason stands. */
      var stillHeld = _cands.some(function (c) {
        return byRec[c.rec] && c.node === _cands[0].node && _recsCanMeet(recs[m.rec], recs[c.rec], opts);
      });
      if (stillHeld) return m;
      return { node: m.node, rec: m.rec, offsetSec: m.offsetSec, reason: 'pooled-fit-refused', movedNode: null, refusedNode: m.movedNode };
    });
    if (skewRefused.length) {
      skew = Object.assign({}, skew, {
        /* A finding that the pooled fit outranks is in `notApplied`, and it stays in `findings` (OV-1). A readback
           already moved its record, so a refusal of a fit on that node does not remove its finding. */
        findings: skew.findings.filter(function (f) {
          return (
            f.source === 'rtc-readback' ||
            !skewRefused.some(function (x) {
              return x.rec === f.rec;
            })
          );
        })
      });
    }
    recs = recs.map(function (r, ri) {
      var f = r && byRec[ri];
      if (!f || !r.events || !r.events.length) return r;
      if (_ownReadback(r)) return r;
      var copy = _shiftRec(r, f.offsetSec * 1000, f.confirmed !== true);
      /* `source` says WHICH estimator produced the number that moved this node's timestamps — a
         corrected value that does not say how it was corrected is the failure this line of work
         exists to stop, and 'pooled' vs 'pairwise' is now a real distinction. */
      copy.clockSkewApplied = {
        offsetSec: f.offsetSec,
        peakOverFloor: f.peakOverFloor,
        method: f.method,
        source: f.source || 'pairwise',
        z: f.z != null ? f.z : null,
        pValue: f.pValue != null ? f.pValue : null,
        spreadSec: f.spreadSec != null ? f.spreadSec : null
      };
      skewApplied.push({
        node: r.node,
        rec: ri,
        offsetSec: f.offsetSec,
        source: f.source || 'pairwise',
        spreadSec: f.spreadSec != null ? f.spreadSec : null,
        rateTests: f.rateTests || [],
        confirmed: f.confirmed != null ? f.confirmed : null,
        notConfirmedReason: f.notConfirmedReason || null
      });
      return copy;
    });
  }
  /* A record that stayed beside a record of its node that moved, or that held a finding. It is listed with the
     reason, because the clock of its neighbour says nothing about it. A record whose own confident fit is
     inside the tolerance has a clock that agrees, so it is not listed. */
  (recs || []).forEach(function (r, ri) {
    if (!r || !r.events || !r.events.length || r.rtcResetSuspect === true || r.clockSkewApplied || _ownReadback(r)) return;
    // A refused shift is in `refused` with its own reason.
    if (
      skewRefused.some(function (x) {
        return x.rec === ri;
      })
    )
      return;
    var sib = skewApplied.filter(function (a) {
      return a.node === r.node;
    });
    var read = sib.some(function (a) {
      return a.source === 'rtc-readback';
    });
    if (read || _heldFindings[r.node]) {
      skewNotApplied.push({ node: r.node, rec: ri, offsetSec: null, reason: 'no-readback-on-this-record' });
      return;
    }
    var fit = recFits[ri];
    if (sib.length && !(fit && fit.confident)) skewNotApplied.push({ node: r.node, rec: ri, offsetSec: null, reason: 'no-confident-fit-on-this-record' });
  });
  /* THE CHECK ON THE MEASUREMENT (CPAP-CLOCK-CONSUMER §5). The pooled fit on a measured node ran on
     the shifted events, so its offset is the RESIDUAL. Both numbers are shown when the fit is
     confident; a residual over CLOCK_ALIGN_FLAG_SEC (one scoreable event, #9603 rule 3) flags. No
     confident fit ⇒ the residual is null and the flag is null: not checked, never "agreed" (§∅). */
  alignApplied.forEach(function (a) {
    var fit = recFits[a.rec] || null;
    var ok = !!(fit && fit.confident && fit.offsetSec != null && isFinite(fit.offsetSec));
    a.residualSec = ok ? fit.offsetSec : null;
    a.rung3EquivalentSec = ok ? a.shiftMs / 1000 + fit.offsetSec : null;
    a.disagreementFlag = ok ? Math.abs(fit.offsetSec) > CLOCK_ALIGN_FLAG_SEC : null;
    a.residualReason = ok ? null : fit ? 'no-confident-fit' : 'no-fit';
  });
  var _flags = alignApplied.filter(function (a) {
    return a.disagreementFlag != null;
  });
  // R5 directionality gate params (asymmetric, seconds). Surge may lead the
  // nadir by ≤leadMaxSec and trail by ≤trailMaxSec.
  var gate = { leadMaxSec: opts.leadMaxSec != null ? opts.leadMaxSec : 15, trailMaxSec: opts.trailMaxSec != null ? opts.trailMaxSec : 60 };
  var dated = recs.filter(function (r) {
    return !r.dateUnknown;
  });
  // overall window across dated recs + pairwise overlaps
  var startMs = null,
    endMs = null;
  dated.forEach(function (r) {
    var w = recWindow(r);
    if (!w) return;
    if (startMs == null || w.startMs < startMs) startMs = w.startMs;
    if (endMs == null || w.endMs > endMs) endMs = w.endMs;
  });
  var pairs = [];
  for (var i = 0; i < dated.length; i++)
    for (var j = i + 1; j < dated.length; j++) {
      var ov = pairOverlap(dated[i], dated[j]);
      pairs.push({
        a: dated[i].label,
        an: dated[i].node,
        b: dated[j].label,
        bn: dated[j].node,
        aWin: recWindow(dated[i]),
        bWin: recWindow(dated[j]),
        overlap: ov,
        sameNode: dated[i].node === dated[j].node
      });
    }
  /* NODE-LEVEL OVERLAP. Every name in `window` says NODE, so every figure counts NODES. One node
     drops TWO records on one night whenever a capture stops and restarts, or when the noon fold puts
     a next-morning fragment on the night before. The record-wise form read a pair of ONE node's own
     files as corroboration: measured 2026-11-12, two files of a single node published `anyOverlap`
     true with 10 min of shared timeline and no second witness on the bus. Cross-node pairs only.
     `pairs` keeps every pair, because one node's two files beside each other are evidence a reader
     wants; `sameNode` says which, and `samePairsExcluded` counts what the figures left out. */
  var crossPairs = pairs.filter(function (p) {
    return !p.sameNode;
  });
  var samePairsExcluded = pairs.length - crossPairs.length;
  var anyOverlap = crossPairs.some(function (p) {
    return p.overlap;
  });

  // ── R3: TRUE overlap geometry, not a sum of pairwise overlaps. ────────────
  //   overlapUnionMin      = minutes covered by ANY CROSS-NODE pair (merged union — no double count)
  //   intersectionMin      = minutes where every dated NODE has coverage (null below 2 dated nodes, when a dated record has no end, or when only readings with no length are shared)
  //   intersectionSegments = how many separate stretches those minutes are (1 = one continuous stretch)
  //   pairwiseSumMin       = the OLD (mislabeled) number, kept only for transparency
  //   nodesExcluded        = dated nodes that overlap no OTHER node (e.g. GlucoDex 66 days off)
  var ivs = [];
  crossPairs.forEach(function (p) {
    if (!p.overlap) return;
    (p.overlap.segments || [[p.overlap.startMs, p.overlap.endMs]]).forEach(function (g) {
      ivs.push(g);
    });
  });
  /* Pairs that share only points: the shared time is real and its length is unknown. With no known pair
     beside them the totals are null and never 0. With one, the totals count the known pairs only, and
     `pairsLengthUnknown` says how many pairs they leave out (Tern #31121). */
  var pairsLengthUnknown = crossPairs.filter(function (p) {
    return p.overlap && p.overlap.overlapMin == null;
  }).length;
  /* ∅ The totals are minutes that two different NODES share. With fewer than two nodes that have a date no
     pair was compared, and beside a dated record with no end a total of 0 is not measured. Both are null.
     Two dated nodes whose windows are known and do not meet keep their measured 0. */
  var datedNodes = {};
  dated.forEach(function (r) {
    datedNodes[r.node] = 1;
  });
  var overlapUnknown =
    Object.keys(datedNodes).length < 2 ||
    (!ivs.length &&
      (pairsLengthUnknown > 0 ||
        dated.some(function (r) {
          return !recWindow(r);
        })));
  var overlapUnionMs = _mergeMs(ivs);
  var pairwiseSumMin = crossPairs.reduce(function (s, p) {
    return s + (p.overlap && p.overlap.overlapMin != null ? p.overlap.overlapMin : 0);
  }, 0);
  /* Per-NODE coverage first, then the intersection ACROSS nodes. Intersecting the RECORDS published
     an all-node overlap of 0 for a whole night as soon as one node dropped a second, disjoint record,
     because the fragment's start sits past the other records' ends: measured 2026-11-12, three nodes
     that shared 270 min read 0 min all-node once a 31 min next-morning fragment joined two of them.
     A node's own records are a UNION; only the NODES intersect. Segment-aware through `recSegments`,
     so a node that declares holes contributes its recorded time (§6.2) and never its envelope.
     The minutes can be several stretches, so `intersectionSegments` travels beside them — a reader
     cannot take 301 min for one continuous stretch when it is 270 plus 31 either side of a gap.
     BOUND, carried over unchanged from the record-wise form: the intersection is taken in wall-clock
     with no `offsetMin` alignment, so a night whose nodes carry DIFFERENT real zones is outside it. */
  var byNodeIvs = {},
    byNodeMay = {}, // the same, with the window of a record whose gaps are unknown
    interPoints = [],
    nodeKeys = [],
    interIncomplete = false;
  dated.forEach(function (r) {
    var w = recWindow(r);
    if (!w) {
      interIncomplete = true;
      return;
    }
    var named = recSegments(r),
      open = _gapsUnknown(r),
      segs = named || [[w.startMs, w.endMs]],
      may = open ? [[w.startMs, w.endMs]] : segs;
    (named || []).forEach(function (g) {
      if (!open && g[1] <= g[0]) interPoints.push({ node: r.node, ms: g[0] });
    });
    if (!byNodeIvs[r.node]) {
      byNodeIvs[r.node] = [];
      byNodeMay[r.node] = [];
      nodeKeys.push(r.node);
    }
    for (var si = 0; si < segs.length; si++) byNodeIvs[r.node].push([segs[si][0], segs[si][1]]);
    for (var mi = 0; mi < may.length; mi++) byNodeMay[r.node].push([may[mi][0], may[mi][1]]);
  });
  var _allNodes = function (byNode) {
    var acc = _mergeIvs(byNode[nodeKeys[0]]);
    for (var nk = 1; nk < nodeKeys.length && acc.length; nk++) acc = _intersectIvs(acc, _mergeIvs(byNode[nodeKeys[nk]]));
    return acc;
  };
  var interIvs = !interIncomplete && nodeKeys.length >= 2 ? _allNodes(byNodeIvs) : null;
  var intersectionMs = 0;
  if (interIvs) for (var ii = 0; ii < interIvs.length; ii++) intersectionMs += interIvs[ii][1] - interIvs[ii][0];
  /* ∅ The intersection is computed only over two or more dated nodes that each declare their end. A dated
     record with no declared end, or fewer than two dated nodes, leaves it never computed: null, never a
     measured 0 minutes. `nodesEndUnknown` below names the end-unknown record. */
  /* ∅ A reading with no length, in time that every other node covers, is shared time of unknown length.
     So is a crossing that needs the window of a record whose gaps are unknown.
     With no measured stretch beside it the answer is null, as in the pair list, and never 0. */
  var interLengthUnknown =
    !!interIvs &&
    !interIvs.length &&
    (_allNodes(byNodeMay).length > 0 ||
      interPoints.some(function (pt) {
        return nodeKeys.every(function (k) {
          return (
            k === pt.node ||
            byNodeMay[k].some(function (g) {
              return pt.ms >= g[0] && pt.ms <= g[1];
            })
          );
        });
      }));
  var interKnown = !!interIvs && !interLengthUnknown;
  var intersectionMin = interKnown ? intersectionMs / 60000 : null;
  var intersectionSegments = interIvs && interKnown ? interIvs.length : null;
  /* ── ∅ M1 · "NO OVERLAP" IS A MEASUREMENT, AND AN UNKNOWN END IS NOT ONE (Tern #11745) ───────────
     `nodesExcluded` means "measured against every other node and shares no minute". A record whose end
     the input never declared was measured against nothing, so naming it here published an absence as a
     verdict. It rides its own list under the reason `end-unknown`, and the hero names that reason
     rather than saying the pair does not overlap. Inside `dated` a null window can mean only this:
     `t0Ms == null` is what `dateUnknown` already filtered out. */
  var _label = function (r) {
    return r.node + (r.dateStr ? ' · ' + r.dateStr : '');
  };
  var nodesEndUnknown = dated
    .filter(function (r) {
      return !recWindow(r);
    })
    .map(function (r) {
      return { node: _label(r), reason: 'end-unknown' };
    });
  /* M1, the other half: a record whose PARTNER has no declared end was not measured against it
     either, so it cannot be reported as overlapping nothing. The 8 h ECGDex beside an end-unknown
     MotionDex was marked "Excluded (no temporal overlap)" on exactly this line. A bus with no
     cross-node partner at all keeps its old answer, because nothing there is unknown. */
  var _unknownPartner = function (r) {
    return dated.some(function (o) {
      return o !== r && o.node !== r.node && !recWindow(o);
    });
  };
  // a dated node is "excluded" if it overlaps no OTHER node at all
  var nodesExcluded = dated
    .filter(function (r) {
      if (!recWindow(r) || _unknownPartner(r)) return false;
      return !crossPairs.some(function (p) {
        return p.overlap && (p.a === r.label || p.b === r.label);
      });
    })
    .map(_label);
  /* KL-4d-2 — ECG records with no stage answer, each with the reason the node kept. Always an array:
     an empty one says that no record declared such a reason. OverDex and the Data Unifier run
     `ecgdex-dsp.js` without the stage network (a 2.9 MB model file that only the ECGDex page
     inlines), so every long ECG night that they score arrives here. `hint` names the remedy for
     that one reason. */
  var nodesStagingAbsent = recs
    .filter(function (r) {
      return !!(r.summary && r.summary.stagingAbsentReason);
    })
    .map(function (r) {
      var why = String(r.summary.stagingAbsentReason);
      return { node: _label(r), reason: why, hint: /is not loaded in this realm/.test(why) ? 'open the recording on the ECGDex page, which holds the stage network' : null };
    });

  var apnea = anyOverlap ? fuseApneaEvents(recs, dtMs, gate) : null;
  var positional = apnea ? labelPositionalApnea(recs, apnea) : null;
  // APNEA-TYPING-FUSION §1.1 — now a chest-ACC COVERAGE report, not a type (the obstructive/central call
  // was withdrawn by INTEGRATOR-APNEA-TYPING-REVIEW §4; see the header on typeApneaByEffort). Independent
  // of `apnea` (it needs only desats + an effort series, not a cardiac corroborator), and null when
  // MotionDex is absent from the bus. Additive: it never touched confirmedAHI or its reportability.
  var apneaTyping = typeApneaByEffort(recs);
  var autoGly = anyOverlap ? fuseAutonomicGlycemic(recs, dtMs, opts) : null;
  var hrv = anyOverlap ? fuseHRVConsensus(recs, dtMs) : null;
  // §2.4 motion-gated HRV: SCORE each consensus block's window for stillness from MotionDex's movement
  // track. Purely additive — no HRV value is altered and nothing is excluded; null without MotionDex.
  var hrvMotionGate = gateHRVByMotion(recs);
  // §2.2 respiration-rate fusion — n-agnostic, null below 2 sources, alters nothing.
  var respiration = fuseRespirationRate(recs);
  // INTEGRATOR-COMPARATORS A2 — every pair of heart-rate sources, null below 2 sources.
  var heartRate = fuseHeartRate(recs);
  // INTEGRATOR-COMPARATORS A3 — the chest strap against its own firmware, null with no ECG record.
  var beatIntervals = compareBeatIntervals(recs);
  var sleepSources = compareSleepSources(recs);
  var posture = comparePosture(recs);
  // §Phase 2 — no overlap gate: a whole-record HR comparison between two summaries on the same bus.
  var pulseCrossCheck = fusePulseCrossCheck(recs);
  var hrvResource = fuseHrvResource(recs);
  var cvhrCorroboration = fuseCvhrCorroboration(recs);
  /* IM-1 (A1) — one gate PER BLOCK, over that block's own window. The single top-level gate used to
     ride on every block, so a second night read the first night's stillness: two nights a day apart
     produced one 26-hour window, and whichever night held the motion epochs decided `quiet` for both.
     The condition reads the bus for a motion track rather than that gate, so a bus with no MotionDex
     still attaches nothing and keeps a byte-identical export. */
  if (hrv && hrv.blocks && _motionTracks(recs).length)
    hrv.blocks.forEach(function (b) {
      /* A block whose sources share no window gets a refusal under its own name, never the gate of a
         window nobody measured. Cast because the block literal is inferred. */
      /** @type {any} */ (b).motionGate = b.windowMs ? gateHRVByMotion(recs, b.windowMs) : _motionGateRefusal('block-sources-share-no-window', null, null);
    });
  var staging = anyOverlap ? fuseStagingConsensus(recs) : null;
  var sleepWake = anyOverlap ? fuseSleepWakeReconciliation(recs) : null;
  var periodicBreathing = anyOverlap ? fusePeriodicBreathing(recs) : null;

  // ── Part C — GRACEFUL HR/bpm DEGRADATION (§6 authority matrix) ─────────────
  // Pick the authoritative LIVE HR/bpm source (ECG > pulse-ox > PPG). When the
  // chest ECG drops out mid-record the Integrator must fall back to the next
  // authority WITHOUT inheriting that backup's artifacts: a dropout on signal A
  // never opens the gate to a false event on signal B (desats stay independently
  // self-gated at the node + consequence-checked above). Additive — does not
  // change any fusion count. ─────────────────────────────────────────────────
  /* ── L3 · A QUIET CHEST STRAP IS STILL THE HR WITNESS (Tern #11745) ──────────────────────────────
     The filter asked whether the node detected an EVENT, not whether it measured HR. An ECGDex export
     that measured HRV and an epoch HR series but scored no event therefore dropped out, `hrSource`
     named the next authority, and the note said "Chest ECG unavailable" about a recording that was
     there and measuring. `nEvents` stays on each entry, and the fallback note still reads it; it no
     longer decides who is on the bus. A live-HR field is a finite mean HR in the summary or a non-empty
     per-epoch HR series — the same series the HR hat consumes. */
  var _liveHrOf = function (r) {
    var s = r.summary || {};
    if (s.pulseHr != null && isFinite(s.pulseHr) && s.pulseHr > 0) return 'summary.pulseHr';
    if (s.pulseHr1Hz != null && isFinite(s.pulseHr1Hz) && s.pulseHr1Hz > 0) return 'summary.pulseHr1Hz';
    if (_hrPts(r).length) return 'series.hrvEpochs[].hr';
    return null;
  };
  var hrLive = dated
    .filter(function (r) {
      return HR_AUTHORITY[r.node] != null && (r.nEvents > 0 || _liveHrOf(r) != null);
    })
    .map(function (r) {
      return { node: r.node, label: r.label, nEvents: r.nEvents, hrField: _liveHrOf(r) };
    });
  var hrPick = pickHRAuthority(hrLive);
  var hrSource = hrLive.length
    ? {
        node: hrPick ? hrPick.node : null,
        authority: hrPick ? HR_AUTHORITY[hrPick.node] : null,
        fellBack: !!(hrPick && hrPick.node !== 'ECGDex'),
        available: hrLive.map(function (h) {
          return h.node;
        }),
        note: hrPick
          ? hrPick.node === 'ECGDex'
            ? 'HR/bpm from chest ECG (primary authority).'
            : 'Chest ECG unavailable — HR/bpm sourced from ' + hrPick.node + ' (authority ' + HR_AUTHORITY[hrPick.node] + '). A fault on another signal does not open the gate to a false event here.'
          : 'No live HR/bpm source.'
      }
    : null;

  // flatten findings list
  var findings = apnea ? apnea.findings.slice() : [];
  if (autoGly && autoGly.glucoseAutonomicCorrelation != null) {
    findings.push({
      tMs: startMs ?? null,
      type: 'glucose_autonomic_correlation',
      /* The finding exists only with a Pearson r over three nights or more. PROVENANCE: the 0.6 is a
         heuristic constant, and no paper sets it. `meta.basis` names the method. */
      conf: 0.6,
      nodes: ['ECGDex', 'GlucoDex'],
      sources: [],
      meta: { r: autoGly.r, directional: null, n: autoGly.n, nNights: autoGly.nNights, basis: 'pearson' },
      note: autoGly.note
    });
  }
  // T2: surface single-signal staging disagreement as an explicit finding
  if (staging && staging.blocks) {
    staging.blocks.forEach(function (b) {
      if (!b.disagreement) return;
      findings.push({ tMs: startMs ?? null, type: 'staging_disagreement', conf: null, nodes: b.nodes, sources: [], meta: { remGapPct: b.remGapPct, remByNode: b.remByNode }, note: b.note });
    });
  }
  // SWREC: surface an UNRECONCILED sleep/wake pair as an explicit finding. `conf: null` — no
  // confidence was measured here, and the staging_disagreement sibling sets the same precedent.
  if (sleepWake && sleepWake.blocks) {
    sleepWake.blocks.forEach(function (b) {
      if (b.comparable) return;
      findings.push({
        tMs: b.t0Ms != null ? b.t0Ms : (startMs ?? null),
        type: 'sleep_wake_unreconciled',
        conf: null,
        nodes: b.nodes,
        sources: [],
        meta: { window: b.window, comparable: b.comparable, reason: b.reason, byNode: b.byNode },
        note: b.note
      });
    });
  }
  // §2: surface CORROBORATED periodic-breathing windows (≥2 independent signals) as findings
  if (periodicBreathing && periodicBreathing.blocks) {
    periodicBreathing.blocks.forEach(function (b) {
      findings.push({
        tMs: b.t0Ms != null ? b.t0Ms : (startMs ?? null),
        type: 'periodic_breathing',
        conf: b.conf,
        nodes: b.observerNodes,
        sources: b.sources,
        meta: {
          nObservers: b.nObservers,
          corroborated: b.corroborated,
          window: b.window,
          byNode: b.sources.map(function (o) {
            return { node: o.node, channel: o.channel, tier: o.tier, episodes: o.episodes, pbPct: o.pbPct, cvhrIndex: o.cvhrIndex, conf: o.conf };
          }),
          /* `meta` is a HAND-WRITTEN projection, so a new block field reaches no card until it is
             named here. The dissenting nodes travel beside the observers, never inside them. */
          nDissenters: b.nDissenters != null ? b.nDissenters : 0,
          dissenters: b.dissenters || []
        },
        note: b.note
      });
    });
  }
  // P2: one canonical chronological order shared by UI table, JSON and CSV (nulls last)
  findings.sort(function (a, b) {
    return (a.tMs == null ? Infinity : a.tMs) - (b.tMs == null ? Infinity : b.tMs);
  });

  /* ∅ A2 (Tern batch 73) — THE FINDINGS VIEW NEEDS THE DENOMINATOR IT EXAMINED. An empty
     findings list over hundreds of events means the rules found nothing. Over zero events it means
     nothing ever reached them, and the render called both "a clean night". The count runs over the
     SHIFTED and DATED recs, so a clock-corrected node is counted where the fusion scored it and an
     undated node adds nothing it never reached. It is `null` when the window carries no bounds,
     never 0, because 0 is a measured answer here. */
  /** @type {number|null} */
  var nEventsInWindow = null;
  if (startMs != null && endMs != null) {
    var _winA = +startMs;
    var _winB = +endMs;
    var _nInWin = 0;
    for (var _wri = 0; _wri < dated.length; _wri++) {
      var _wevs = dated[_wri].events || [];
      for (var _wei = 0; _wei < _wevs.length; _wei++) {
        var _wt = _wevs[_wei].tMs;
        if (_wt != null && isFinite(_wt) && _wt >= _winA && _wt <= _winB) _nInWin++;
      }
    }
    nEventsInWindow = _nInWin;
  }

  return {
    bus: BUS,
    kind: 'fusion',
    generated: new Date().toISOString(),
    window: {
      startMs: startMs,
      endMs: endMs,
      nEventsInWindow: nEventsInWindow,
      spanMin: startMs != null && endMs != null ? +(/** @type {any} */ ((endMs - /** @type {any} */ (startMs)) / 60000).toFixed(1)) : null,
      // overlapMin now = TRUE merged-union minutes (was: sum of pairwise — see R3)
      overlapMin: overlapUnknown ? null : +(overlapUnionMs / 60000).toFixed(1),
      overlapUnionMin: overlapUnknown ? null : +(overlapUnionMs / 60000).toFixed(1),
      intersectionMin: intersectionMin == null ? null : +intersectionMin.toFixed(1),
      intersectionSegments: intersectionSegments,
      pairwiseSumMin: overlapUnknown ? null : +pairwiseSumMin.toFixed(1),
      samePairsExcluded: samePairsExcluded,
      ...(pairsLengthUnknown > 0 ? { pairsLengthUnknown: pairsLengthUnknown } : {}),
      nodesExcluded: nodesExcluded,
      // M1 — dated records whose end the input never declared, each with its reason. Always an array:
      // an empty one says every dated record carried a window.
      nodesEndUnknown: nodesEndUnknown,
      // KL-4d-2 — ECG records with no stage answer, each with its reason. Always an array.
      nodesStagingAbsent: nodesStagingAbsent
    },
    matchWindow: { leadMaxSec: gate.leadMaxSec, trailMaxSec: gate.trailMaxSec, directionalWindowSec: gate.leadMaxSec + gate.trailMaxSec, unionPrefilterSec: dtMs / 1000 },
    anyOverlap: anyOverlap,
    kernelAudit: kernelAudit,
    /* CROSS-DEVICE-CLOCK-SKEW §3.1 — always present, so a consumer can tell "checked, clean" from
       "never checked". `findings` names the offending node and the fitted offset; `applied` names
       what was actually shifted before fusing; `pairs` is the raw per-pair evidence. */
    /* `beatCheck` rides here with its siblings. `detectClockSkew` computed it and `runFusion` then
       rebuilt `clockSkew` field-by-field WITHOUT it, so a beat-level cross-check on a verdict made
       by a coarse 30 s grid was computed on every fusion and discarded — no consumer anywhere.
       Wired rather than deleted because it joins a block that IS consumed (`fusion.clockSkew` is
       passed up at the end of runFusion); publishing it into an unread key would have recreated
       the defect one field over. */
    /* CPAP-CLOCK-CONSUMER §5. `applied` names each rec a MEASURED rung moved, with the pooled residual
       beside it; `refused` names each measured rung that was not applied, and why. `disagreementFlag`
       is null when nothing was checked, never false for "unchecked". */
    clockAlignment: {
      applied: alignApplied,
      refused: alignRefused,
      pairwiseFindings: _onMeasured,
      flagSec: CLOCK_ALIGN_FLAG_SEC,
      disagreementFlag: _flags.length
        ? _flags.some(function (a) {
            return a.disagreementFlag;
          })
        : null
    },
    clockSkew: {
      findings: skew.findings,
      applied: skewApplied,
      /* Always arrays (#20964, OV-1). An empty array does NOT say that the clocks agree: a night with
         too few events in each node has no pair to compare, and only an empty `pairs` shows that. */
      notApplied: skewNotApplied,
      unattributed: skew.unattributed || [],
      refused: skewRefused,
      rateSearch: rateSearch,
      pairs: skew.pairs,
      /* Pairs of two nodes whose records lie too far apart in time to compare. Not agreement (T4). */
      pairsNotExamined: skew.pairsNotExamined,
      fits: skewFits,
      beatCheck: skew.beatCheck || null,
      /* UNCONDITIONAL, unlike `vetoes` beside it (D17). `vetoes` is absent when nothing was refused,
         which is readable because a refusal names itself; the CENSUS is the opposite case — its
         absence is exactly the silence the owner's ruling forbids, so it ships even empty. */
      seamCensus: skew.seamCensus || [],
      vetoes: skew.vetoes && skew.vetoes.length ? skew.vetoes : undefined
    },
    hrSource: hrSource,
    pairs: pairs,
    apnea: apnea,
    apneaTyping: apneaTyping,
    positional: positional,
    autoGly: autoGly,
    hrv: hrv,
    hrvMotionGate: hrvMotionGate,
    respiration: respiration,
    heartRate: heartRate,
    beatIntervals: beatIntervals,
    sleepSources: sleepSources,
    posture: posture,
    pulseCrossCheck: pulseCrossCheck,
    hrvResource: hrvResource,
    cvhrCorroboration: cvhrCorroboration,
    staging: staging,
    sleepWake: sleepWake,
    periodicBreathing: periodicBreathing,
    findings: findings,
    unmatched: apnea ? apnea.unmatched : { desat: [], surge: [] },
    nodes: recs.map(function (r) {
      var card = { node: r.node, label: r.label, date: r.dateStr, window: recWindow(r), nEvents: r.nEvents, dateUnknown: r.dateUnknown };
      /* M1 — a dated card with no window says WHY it has none. Conditional, so every card that carries
         a window stays byte-identical. A card with `dateUnknown` already states its own absence. */
      if (!card.window && !r.dateUnknown) card.windowReason = 'end-unknown';
      /* ∅ ID-2 A3 — a card whose `nEvents` is null says which channel it lacked. Conditional, so
         every card from an envelope that carried a channel stays byte-identical. */
      if (r.nEvents == null) card.eventsReason = 'no-event-channel';
      /* ∅ The events that `nEvents` does not hold, each count with its reason. A card with 0 events and 8
         unstamped rows is not a card with no events. Conditional, so a count of 0 adds no key. */
      if (r.nEventsDropped && r.nEventsDropped.total > 0) card.nEventsDropped = r.nEventsDropped;
      if (r.nEventsUndated && r.nEventsUndated.total > 0) card.nEventsUndated = r.nEventsUndated;
      if (r.nEventsNoNight && r.nEventsNoNight.total > 0) card.nEventsNoNight = r.nEventsNoNight;
      /* §8/§4 — the consumed measurements' REFS ride forward on the node card (value + identity + join +
         provenance verdict), never the block's payload. Conditional: a node that emitted no blocks adds no key. */
      if (r.measurements) card.measurements = r.measurements;
      return card;
    })
  };
}

/* Build the slim export object (the cross-node currency written back to the bus). */
function buildFusionExport(recs, fusion) {
  var _exp = {
    kernel: window.DexKernel ? { version: DexKernel.VERSION, hash: DexKernel.HASH } : null,
    kernelAudit: fusion.kernelAudit || null,
    // §3.1 — the export carries it too: a fused number that was time-corrected must say so.
    clockSkew: fusion.clockSkew || null,
    schema: {
      name: BUS + '.fusion-export',
      version: '1.3',
      generated: fusion.generated,
      provenance: window.GangliorProvenance ? GangliorProvenance.stamp() : null, // R1: build + input fingerprints
      doc: 'Integrator (Ganglior fusion layer) cross-signal findings. Times are floating wall-clock ms (tMs); string fields via fmtDateTime (UTC getters).',
      method: {
        confidence:
          'Each finding conf = noisy-OR of its sources: conf = 1 − ∏(1 − cᵢ), capped at 0.97, rounded to 3 dp. Per source, cᵢ = effConf = conf × (sqi ?? 1): the event-likelihood (scaled to surge magnitude / desat depth) attenuated by local signal quality (R7). Raw conf, sqi and effConf are retained in each finding’s sources[].',
        apneaMatch:
          'confirmed_apnea_event = SpO₂ desaturation ⟷ nearest unused autonomic surge from ECGDex|PpgDex, within an asymmetric directional window (surge may lead the nadir by ≤leadMaxSec, trail by ≤trailMaxSec; R5). One surge confirms at most one desat.',
        nullModel:
          'confirmedApneaIndex is published (reportable=true) only when the confirmed count exceeds a per-night Poisson chance expectation; otherwise findings carry belowChance=true + pSpurious and the index is withheld (R5).',
        apneaCoupling:
          'apneaCoupling is the EventCoupling shuffled-null verdict for desat⟷surge: circular time-shift surrogates vs a coverage-aware baseline (coverage = the recording overlap, so a desat outside the cardiac window is excluded, not a miss). Read real/lift ONLY when usable (not underpowered=expectedHits<3, not saturated=maxLift<1.5, and not nullHidesLink=short coverage pieces put enough shifted copies back at the real order to hide a true link). Additive to the Poisson nullModel; does not change reportability (§P7). ⚠️ SCALE STATEMENT (docs/COUPLING-BOUT-FPR-2026-09-20.md, 400 SHHS1 records): the circular-shift null cannot see SHARED MODULATION — two independent streams whose rates are both driven by one process FINER than the ±5–17 min shifts read as coupled, at 30 % of nights at the 5-min bout scale (87.6 % at 90 s, 13 % at 10 min, 4.4 % with none), and real OSA streams are bouted (median Fano 3.73). For desat⟷surge this is mostly moot — both are driven by the same apneas — but a significant lift on a pair whose only link is a shared bout process is the inherited kind about a third of the time. No per-record flag ships: the diagnostic was measured and rejected (AUC ≤ 0.76 vs a pre-registered 0.8).',
        window:
          'window.overlapMin / overlapUnionMin = merged-union minutes where ≥2 nodes coincide (NOT a sum of pairwise overlaps); intersectionMin = minutes every dated NODE covers, over intersectionSegments separate stretches; pairwiseSumMin retained for transparency; nodesExcluded = dated nodes overlapping no OTHER node; every figure counts NODES, so samePairsExcluded pairs of one node\u2019s own files are left out (R3).',
        hrvConsensus: 'HRV consensus compares whole-record SDNN/RMSSD/LF-HF across nodes (window-normalized; epoch-scoped variants kept separately); same-window only (R8).',
        periodicBreathing:
          'periodic_breathing = a PB / Cheyne–Stokes window corroborated across ≥2 independent signals (OxyDex SpO₂ oscillation · CPAPDex device flow · ECGDex cardiac CVHR), grouped by night-overlap; conf is the tier-weighted noisy-OR (device 1.0 · CVHR 0.8 · oximetry proxy 0.6). Graded experimental — a corroboration signal, not a scored CSR index (§2). `dissenters` names every node that SCORED this phenomenon over the same night and found none of it (`periodicBreathingPct` 0, no episodes); a dissenter is never an observer, so it moves no confidence and no count, and `coversFirstEpisode` says whether its coverage even included the earliest episode — false means its zero cannot refute the finding.'
      }
    },
    bus: BUS,
    kind: 'fusion',
    generated: fusion.generated,
    window: {
      startMs: fusion.window.startMs,
      endMs: fusion.window.endMs,
      nEventsInWindow: fusion.window.nEventsInWindow,
      start: fusion.window.startMs != null ? fmtDateTime(fusion.window.startMs) : null,
      end: fusion.window.endMs != null ? fmtDateTime(fusion.window.endMs) : null,
      spanMin: fusion.window.spanMin,
      overlapMin: fusion.window.overlapMin,
      overlapUnionMin: fusion.window.overlapUnionMin,
      intersectionMin: fusion.window.intersectionMin,
      /* The projection is HAND-PICKED, so a figure the fusion computes reaches no consumer until it is
         named here. Both of these qualify the number beside them: a reader who sees 301 all-node
         minutes and cannot see `intersectionSegments: 2` takes a figure either side of a gap for one
         continuous stretch, and that is the misreading this block exists to stop. */
      intersectionSegments: fusion.window.intersectionSegments,
      pairwiseSumMin: fusion.window.pairwiseSumMin,
      samePairsExcluded: fusion.window.samePairsExcluded,
      // pairs that share only readings with no length: the reason beside a null total, and the count that
      // a known total leaves out. The key is absent when there is none.
      ...(fusion.window.pairsLengthUnknown > 0 ? { pairsLengthUnknown: fusion.window.pairsLengthUnknown } : {}),
      nodesExcluded: fusion.window.nodesExcluded,
      // M1 — the hand-picked projection reaches no consumer unless the key is named here.
      nodesEndUnknown: fusion.window.nodesEndUnknown,
      nodesStagingAbsent: fusion.window.nodesStagingAbsent
    },
    matchWindow: fusion.matchWindow,
    nodes: fusion.nodes,
    confirmedApneaIndex: fusion.apnea ? fusion.apnea.confirmedAHI : null,
    // The shared hours that the index divides by. ∅ null when the index has no hours, never 0.
    confirmedApneaIndexHours: fusion.apnea && fusion.apnea.overlapHours > 0 ? fusion.apnea.overlapHours : null,
    confirmedApneaIndexReportable: fusion.apnea ? !!fusion.apnea.confirmedAHIReportable : false,
    /* VERDICT-CONTRIBUTIONS §1 — which node moved the index, by leave-one-out over the nodes the
       index reads. `null` on a two-node bus, where no reduced bus can produce the figure. */
    confirmedApneaIndexContributions: fusion.apnea ? fusion.apnea.contributions || null : null,
    apneaNullModel: fusion.apnea ? fusion.apnea.nullModel : null,
    // P7: the EventCoupling shuffled-null verdict for desat⟷surge (coverage-aware; read `real`/`lift`
    // only where `usable`). Additive + null-tolerant; the Poisson apneaNullModel above is unchanged.
    apneaCoupling: fusion.apnea ? fusion.apnea.coupling || null : null,
    // APNEA-TYPING-FUSION §1.1, WITHDRAWN by INTEGRATOR-APNEA-TYPING-REVIEW-2026-07-22 §4 (option 1).
    // `obstructive`/`central` are now permanently NULL and `typingWithdrawn` is true with a machine-
    // readable `withdrawnReason` — a consumer that reads the split gets an explicit "not known", never a
    // zero it could mistake for "measured none". `untyped` therefore equals `total`; `effortCovered` is
    // the surviving MEASUREMENT (how many desats the chest ACC actually witnessed). Still null with no
    // MotionDex on the bus, and `usable` stays false so every pre-existing consumer gate closes.
    apneaTyping: fusion.apneaTyping
      ? {
          obstructive: fusion.apneaTyping.obstructive,
          central: fusion.apneaTyping.central,
          untyped: fusion.apneaTyping.untyped,
          typed: fusion.apneaTyping.typed,
          total: fusion.apneaTyping.total,
          effortCovered: fusion.apneaTyping.effortCovered,
          typingWithdrawn: fusion.apneaTyping.typingWithdrawn,
          withdrawnReason: fusion.apneaTyping.withdrawnReason,
          underpowered: fusion.apneaTyping.underpowered,
          usable: fusion.apneaTyping.usable,
          coverageAssumed: fusion.apneaTyping.coverageAssumed
        }
      : null,
    // P1: serialize the 3 computed-and-displayed results the export previously dropped (additive, null-tolerant)
    positional: fusion.positional || null,
    hrvConsensus: fusion.hrv || null,
    // §2.4: stillness score for the HRV window from MotionDex movement (EMERGING — a confidence
    // annotation, never a correction). `quiet` ⇒ ≥80% of RECORDED epochs immobile; uncovered epochs
    // are excluded, never counted as still. null when MotionDex is absent.
    hrvMotionGate: fusion.hrvMotionGate || null,
    // §2.2: independent respiration estimates + their agreement (EMERGING). Publishes every source
    // and the SPREAD — a disagreement is reported, never averaged away. null below 2 sources.
    respiration: fusion.respiration || null,
    // INTEGRATOR-COMPARATORS A2 — each heart-rate source over the night, and each pair with its limits.
    heartRate: fusion.heartRate || null,
    beatIntervals: fusion.beatIntervals || null,
    sleepSources: fusion.sleepSources || null,
    posture: fusion.posture || null,
    periodicBreathing: fusion.periodicBreathing || null,
    deviceScoredAHI: (fusion.apnea && fusion.apnea.apneaAuthority) || null,
    findings: fusion.findings.map(function (f) {
      return {
        tMs: f.tMs,
        time: f.tMs != null ? fmtDateTime(f.tMs) : null,
        type: f.type,
        conf: f.conf,
        belowChance: f.belowChance != null ? f.belowChance : undefined,
        pSpurious: f.pSpurious != null ? f.pSpurious : undefined,
        durSec: f.durSec || null,
        nodes: f.nodes,
        sources: f.sources,
        meta: f.meta,
        note: f.note
      };
    }),
    unmatched: {
      desat: fusion.unmatched.desat.map(function (e) {
        return { tMs: e.tMs, time: e.tMs != null ? fmtDateTime(e.tMs) : null, conf: e.conf, meta: e.meta };
      }),
      surge: fusion.unmatched.surge.map(function (e) {
        return { tMs: e.tMs, time: e.tMs != null ? fmtDateTime(e.tMs) : null, conf: e.conf };
      })
    },
    // §6 closed handshakes written back so nodes can ingest
    handshakes: {
      glucodex_ready: { glucose_autonomic_correlation: fusion.autoGly ? fusion.autoGly.glucoseAutonomicCorrelation : null },
      ecgdex_ready: { glucoseCorrelation: fusion.autoGly ? fusion.autoGly.glucoseAutonomicCorrelation : null }
    }
  };
  // §Phase 2 — the finger-waveform-vs-ring-1 Hz pulse cross-check. ATTACHED ONLY when it exists (a
  // `site:'finger'` PpgDex + an O2Ring OxyDex on the same bus), so every export without that pair —
  // which is every committed fixture — stays byte-identical (same rule as the motionGate attach above).
  if (fusion.pulseCrossCheck) _exp.pulseCrossCheck = fusion.pulseCrossCheck;
  if (fusion.hrvResource) _exp.hrvResource = fusion.hrvResource;
  if (fusion.cvhrCorroboration) _exp.cvhrCorroboration = fusion.cvhrCorroboration;
  return _exp;
}

/* ── Evidence-grade resolver — a metric's tier is a NODE fact from its
   <node>-registry.js (CLAUDE.md single-source rule). The Integrator bundle does NOT
   load the node registries, so GRADE_MIRROR carries the authoritative tiers and
   gradeFor() prefers the live registry object if one is present (auto-tracks).
   GRADE_SOURCES is the single (id ↔ node ↔ registry) map both the mirror and the
   test read; the shared suite's "Integrator evidence-grade mirror" group asserts
   GRADE_MIRROR ≡ each registry's evidence, so the mirror can never silently drift.
   Verified June 2026: minSpo2 + residualAHI are 'measured' (raw device readings),
   NOT 'validated' — the prior hardcoding mis-graded them. */
var GRADE_SOURCES = [
  { node: 'OxyDex', id: 'odi4', reg: 'OXY_REGISTRY', regId: 'odi4' },
  { node: 'OxyDex', id: 'minSpo2', reg: 'OXY_REGISTRY', regId: 'minSpo2' },
  { node: 'ECGDex', id: 'rmssd', reg: 'ECG_REGISTRY', regId: 'rmssd' },
  { node: 'ECGDex', id: 'sdnn', reg: 'ECG_REGISTRY', regId: 'sdnn' },
  { node: 'GlucoDex', id: 'glucoseCV', reg: 'GLU_REGISTRY', regId: 'cv' }, // envelope id → registry id
  { node: 'CPAPDex', id: 'residualAHI', reg: 'CPAP_REGISTRY', regId: 'residualAHI' }
];
var GRADE_MIRROR = { odi4: 'validated', minSpo2: 'measured', rmssd: 'validated', sdnn: 'validated', glucoseCV: 'validated', residualAHI: 'measured' };
function gradeFor(node, id) {
  try {
    for (var i = 0; i < GRADE_SOURCES.length; i++) {
      var s = GRADE_SOURCES[i];
      if (s.node === node && s.id === id) {
        var reg = typeof window !== 'undefined' ? window[s.reg] : null;
        if (reg && reg[s.regId] && reg[s.regId].evidence) return reg[s.regId].evidence; // live registry wins
        break;
      }
    }
  } catch (_) {}
  return GRADE_MIRROR[id] || 'experimental';
}

/* ── hrStatMixed(stats) — COMPARABILITY CLASSES, NOT NAME EQUALITY ───────────────────────────────
   Owner ruling 2026-09-17 (D3). Pure and EXPORTED on purpose: the flag it computes only publishes
   when the three-cornered hat resolves, which needs three nodes with epoch data, so the inline
   version it replaced was effectively untestable while being the one part worth testing. Same
   reasoning `capture-host/tools/mutate_diff.py` gives for keeping decision logic out of an IO layer —
   if it can give a WRONG ANSWER rather than failing loudly, it belongs where a test reaches it.

   It read `distinct(names).length > 1`, which was right for as long as the NAMES tracked the VALUES:
   OxyDex published `median-rate`, biased -0.244 bpm (5.7 sigma) against ECGDex's `rate-of-mean` over
   726 paired epochs, so a name difference WAS a real difference. D3 switched OxyDex to `mean-rate`
   (+0.013 bpm, 0.3 sigma) and left the names still different — so a name-keyed flag would fire on
   EVERY night while the bias it warns about is gone. A warning that always fires carries no information.

   MEMBERSHIP IS A MEASUREMENT, NOT A TAXONOMY. `mean-rate` sits with `rate-of-mean` because the two
   were MEASURED to agree to 0.3 sigma; `median-rate` is alone because it was measured NOT to. **Never
   add a name here because it "should" agree** — a new statistic is its own class until somebody pairs
   it against another on real epochs. That is why this is a named set and not a rule.

   FAILS CLOSED, TWICE. An UNRECOGNISED name becomes its own class, so it reads MIXED rather than being
   folded in with whatever it resembles; and a `null` or `undefined` is still mixed, because an absent
   statistic name is not evidence that the legs agree. */
var HR_STAT_CLASS = { 'rate-of-mean': 'mean-of-rr', 'mean-rate': 'mean-of-rr', 'median-rate': 'median-of-rate' };
/* ── THE SDNN AXIS WAS CALIBRATED AT ONE SITE, and the consensus applies it at every site ──────
   `_cmpVal` below resolves every PpgDex SDNN to `summary.sdnnRobustMs`, because the bare optical
   SDNN runs baseline-wander-inflated. That swap is right, and its agreement figure is not
   site-free: the ~+3.5 % against a chest ECG was measured on WRIST nights. A forehead headband
   record is a source in this consensus today (its optics export declares `site: 'forehead'`), and
   PpgDex states its own forehead bias on the page — rMSSD read 1 to 18 % above a chest ECG over the
   same beats, over 7 recordings of one wearer (`ppgdex-app.js` `siteControlHtml`).

   So the consensus must SAY that it resolved a record of one site on another site's axis. REPORTED,
   NOT REFUSED, for the same reason `hrStatMixed` reports a mixed HR statistic rather than
   suppressing the hat: dropping the source loses the only cross-node-comparable axis it has, while
   a silent comparison publishes an agreement the calibration does not support. The flag is also what
   drops the card one evidence tier, exactly as `tch.pseudo` does.

   A record that declares NO site gains NO caveat. `_siteIdent` answers null for an
   `integrator-default` site, so this layer never states a site it inferred itself, and no committed
   fixture of a site-less night moves. */
var SDNN_ROBUST_AXIS_SITE = 'wrist';
function axisSiteCaveats(sources) {
  return (sources || [])
    .filter(function (s) {
      if (!s || s.node !== 'PpgDex') return false;
      var sm = s.summary || {};
      /* The caveat tracks the SWAP, so it fires only where `_cmpVal` actually swaps: a record with
         no robust axis is compared on the field it published, and that is a different question. */
      if (!(sm.sdnnRobustMs != null && isFinite(sm.sdnnRobustMs))) return false;
      var site = _siteIdent(s);
      return site != null && site !== SDNN_ROBUST_AXIS_SITE;
    })
    .map(function (s) {
      return {
        node: s.node,
        site: _siteIdent(s),
        axis: 'sdnnRobustMs',
        calibratedAt: SDNN_ROBUST_AXIS_SITE,
        reason: 'axis-calibrated-at-another-site'
      };
    });
}
function hrStatMixed(stats) {
  var list = stats || [];
  if (list.indexOf(null) >= 0 || list.indexOf(undefined) >= 0) return true;
  var named = list.filter(function (v, i) {
    return v != null && list.indexOf(v) === i;
  });
  var classes = named.map(function (v, i) {
    return HR_STAT_CLASS[v] || 'unrecognised:' + i;
  });
  return (
    classes.filter(function (v, i) {
      return classes.indexOf(v) === i;
    }).length > 1
  );
}

/* expose to other page scripts (plain global scope, but be explicit) */
window.IntegratorDSP = {
  /* The rate in each position, and its two numeric parts, for the suite (#29778). */
  positionalRates: positionalRates,
  postureGrid: _postureGrid,
  rateRatioRange: _rateRatioRange,
  minOf: _minOf,
  maxOf: _maxOf,
  /* The order-statistic selector the clock fit reads its median and quartiles with — exported so the
     suite can assert the property the speed-up rests on: that it returns `sorted[k]` for every k,
     INCLUDING on heavy ties, where a selection that is merely "a median" would diverge. Without the
     export that equivalence could only be inferred from the fit's output, and two different selections
     can agree on one input by luck. */
  selectNth: _selectNth,
  /* D3 — exported so the comparability decision is testable without a full three-node fusion. */
  hrStatMixed: hrStatMixed,
  HR_STAT_CLASS: HR_STAT_CLASS,
  /* §timingSource vocabulary — exported so the gate can assert that every value ANY emitter
     produces has an explicit `timed` decision here. Without the export the table would be a
     private convention and the next value could be added without anyone deciding. */
  TIMING_SOURCE_VOCABULARY: TIMING_SOURCE_VOCABULARY,
  timingSourceIsTimed: timingSourceIsTimed,
  segmentsOverlap: segmentsOverlap, // §6.2 — recorded-time overlap (sparse-aware); gate-visible
  overlapIntervals: overlapIntervals, // gap-aware intersected intervals — the quantity-bearing sibling
  recSegments: recSegments,
  _shiftRec: _shiftRec,
  BUS: BUS,
  parseTimestamp,
  reconstructEventTMs,
  fmtClock,
  fmtClockS,
  fmtDate,
  fmtDateTime,
  fmtDayShort,
  nodeColor,
  NODE_COLORS,
  /* The publishable site name, shared with the renderer so the chips, the lanes, the corner labels
     and the consensus rows all answer the same question the same way. */
  siteIdent: _siteIdent,
  /* Exported for the suite and for any consumer that must know an axis crossed a site boundary
     without re-running a fusion. */
  axisSiteCaveats,
  normalizeFile,
  consumeMeasurements,
  dedupeRecs,
  SUMMARY_RANGE,
  recWindow,
  overlapInterval,
  pairOverlap,
  runFusion,
  buildFusionExport,
  /* VERDICT-CONTRIBUTIONS §2's Integrator figure — exported so the suite and the gate harness can
     drive the attribution on a planted bus without running a whole fusion. */
  apneaIndexContributions: apneaIndexContributions,
  // CROSS-DEVICE-CLOCK-SKEW §3.1 — exported so the gate can drive them without a whole fusion.
  estimateEventLag,
  deltaModeSec,
  refineLagByDeltaMode,
  /* DEPRECATED — superseded by `fitClockOffsetPooled` (POOLED-CLOCK-FIT-2026-07-31-BRIEF).
     Kept, not deleted: the two must stay comparable on the corpus for at least one cycle, and it is
     still the only estimator that publishes a per-channel bootstrap CI. New consumers use the pooled
     fit; do not add callers here. */
  fitClockOffset,
  fitClockOffsetPooled,
  fitClockOffsetSegments,
  maxTolerableDriftPpm,
  maxSafeSpanSec,
  MEASURED_WEARABLE_PAIR_PPM,
  fitClockDrift,
  fitClockClosure,
  /* arrival-sidecar offsets — published as a measurement, never applied here (see the block) */
  arrivalPairOffsets,
  /* the cross-node HR agreement gate — see the block above it for why this layer, not the nodes */
  hrAgreement,
  readDetectorStability,
  _wrappedSlopeFit,
  // Timing fiducial over timeseries.spo2 — deliberately NOT OxyDex's clinical desat_event.
  desatOnsetsFromSeries,
  // Wearable-to-wearable alignment (see the ACC block above): offset + drift in ppm.
  activityEnvelope,
  alignEnvelopes,
  detectClockSkew,
  combineConf,
  glucoseMetricsInWindow,
  corroborateDesat,
  typeApneaByEffort,
  gateHRVByMotion,
  fuseRespirationRate,
  respirationNight,
  fuseHeartRate,
  compareBeatIntervals,
  compareSleepSources,
  comparePosture,
  fusePulseCrossCheck,
  fuseHrvResource,
  fuseCvhrCorroboration,
  pickHRAuthority,
  gradeFor,
  GRADE_MIRROR,
  GRADE_SOURCES
};
