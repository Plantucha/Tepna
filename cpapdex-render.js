/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   CPAPDex · RENDER — cohesion-native views (cpapdex-render.js)
   Loaded after cpapdex-dsp.js + cpapdex-registry.js, before cpapdex-fusion.js.
   Shares page scope (no module system).
   ────────────────────────────────────────────────────────────────────────
   Pure HTML-string builders driven by a night object (CpapDsp.buildNight):
     • renderKPIs        headline therapy read
     • residual / pressure / leak / ventilation / oximetry-QC / sessions cards
     • canvas charts (AHI-by-hour, pressure distribution) — dependency-free
     • Ganglior event stream
   Cohesion: every metric tile resolves its evidence dot from CpapRegistry
   (corner badge) and its disclosure tier from [data-tier] (depth axis), so the
   shared depth selector (Core/Advanced/Research) shows/hides advanced+research
   tiles with zero per-call churn. Clock read-back via CpapDsp.fmt* (getUTC*).
   ════════════════════════════════════════════════════════════════════════ */
// ESM-MIGRATION: import the DSP so its module factory runs (attaching window.CpapDsp) BEFORE this
// module's IIFE captures `var D` below — the classic-load-order hazard that forced whole-UI conversion.
import { CpapDsp } from './cpapdex-dsp.js';
(function (global) {
  'use strict';

  /* §∅ AN ABSENT STAMP IS NOT 1970. Every sort below keyed on an or-zero stamp, so a night
     with no parsed stamp took the FIRST place and read as the oldest one the user owns. A record with no
     finite stamp now sorts AFTER every dated one and keeps its insertion order; a measured stamp of 0 is
     still a stamp. `desc` flips the order of the DATED records only — absence stays last either way,
     because a list that reads newest-first still does not know when an unstamped night happened.
     The helper stays LOCAL and pure: tests/dex-tests.js slices it out of this source and runs it, and a
     shared spine module would move `manifestHash` on all nine app bundles for a ten-line comparator.
     Twin of `_byStamp` in ecgdex-app.js and the five sibling sites of #5574. */
  function _crByStamp(key, desc) {
    return function (a, b) {
      const x = a ? a[key] : undefined,
        y = b ? b[key] : undefined;
      const fx = typeof x === 'number' && isFinite(x),
        fy = typeof y === 'number' && isFinite(y);
      if (fx && fy) return desc ? y - x : x - y;
      if (fx) return -1;
      if (fy) return 1;
      return 0;
    };
  }

  var D = CpapDsp;
  var REG = global.CpapRegistry;
  var MR = global.MetricRegistry;

  /* Delegates to THE canonical suite escaper (dex-escape.js, loaded before this file in
     CPAPDex.src.html and inlined before it in the bundle). The local body escaped `& < >` and
     left `"` and `'` alone, so a value carrying a double quote closed the attribute it sat in.
     One quoted-attribute sink exists in this file (`data-cmp-chan="` + esc(lab) + `"`), and the
     keys it renders come from the two-entry `COMPARE_CHANNELS` allowlist in cpapdex-cross.js,
     so the escape was LATENT rather than reachable today. A delegation covers all 60 call sites
     at once and stops a second escaper drifting from the first. */
  function esc(s) {
    return escapeHTML(s);
  }
  function fnum(v, dec) {
    if (v == null || !isFinite(v)) return '—';
    return dec != null ? (+v).toFixed(dec) : String(v);
  }
  function evBadge(id) {
    return REG && REG.evBadge ? REG.evBadge(id) : '';
  }
  function tierAttr(id) {
    if (!REG || !MR || !REG.REGISTRY[id]) return '';
    var attr = MR.depthToTier(REG.REGISTRY[id].depth);
    return attr ? ' data-tier="' + attr + '"' : '';
  }
  function lbl(id, fb) {
    return REG && REG.REGISTRY[id] ? REG.REGISTRY[id].label : fb || id;
  }
  function unit(id, fb) {
    return REG && REG.REGISTRY[id] && REG.REGISTRY[id].unit != null ? REG.REGISTRY[id].unit : fb || '';
  }
  /* The one band table lives in the registry. With no registry there is no grade. */
  function bandOf(id, v) {
    return REG && REG.bandOf ? REG.bandOf(id, v) : 'neutral';
  }
  function fband(id, v, dec) {
    return REG && REG.fmtBand ? REG.fmtBand(id, v, dec) : fnum(v, dec);
  }
  // CPAP-L3 — only the two one-sided verdicts warn; a low or thin pair compares nothing.
  function concordOk(v) {
    return v !== 'ahi-led' && v !== 'odi-led';
  }
  var KPI_CLS = { ok: 'good', warn: 'warn', bad: 'bad', neutral: 'neutral' };

  /* ── tiles ──────────────────────────────────────────────────────────────── */
  /* `sub` is escaped, so a badge cannot go inside it. A second number there takes its own id: `tailId`
     places that badge, and `tail` is the escaped text that follows it. The review page does the same. */
  function kpiTile(id, valHtml, statusSev, sub, tailId, tail) {
    return (
      '<div class="kpi ' +
      (KPI_CLS[statusSev] || 'neutral') +
      '"' +
      tierAttr(id) +
      '>' +
      evBadge(id) +
      '<div class="kpi-val ' +
      (statusSev || 'neutral') +
      '">' +
      valHtml +
      '</div>' +
      '<div class="kpi-label">' +
      esc(lbl(id)) +
      '</div>' +
      (sub || tail ? '<div class="kpi-sub">' + esc(sub || '') + (tail ? evBadge(tailId) + esc(tail) : '') + '</div>' : '') +
      '</div>'
    );
  }
  function metricTile(id, valHtml, statusSev, sub) {
    var u = unit(id);
    return (
      '<div class="metric"' +
      tierAttr(id) +
      '>' +
      evBadge(id) +
      '<div class="m-val ' +
      (statusSev && statusSev !== 'neutral' ? statusSev : '') +
      '">' +
      valHtml +
      (u ? '<span class="m-unit">' + esc(u) + '</span>' : '') +
      '</div>' +
      '<div class="m-label">' +
      esc(lbl(id)) +
      '</div>' +
      (sub ? '<div class="m-sub">' + esc(sub) + '</div>' : '') +
      '</div>'
    );
  }

  /* ── §∅ refusal vocabulary ───────────────────────────────────────────────
     A refusal reaches the reader as the DSP wrote it. This map adds words to a
     token, never a cause: an unknown token prints verbatim rather than borrowing
     the nearest story. Returns plain text — every call site escapes it. */
  var CP_REASON_TEXT = {
    'no-spo2-channel': 'the recording carries no SpO\u2082 channel',
    'oximeter-not-connected': 'the SA2 channel read the device\u2019s not-connected sentinel',
    'low-coverage': 'too few valid SpO\u2082 samples to rate',
    'oximeter-pulse-absent': 'the oximeter wrote no pulse channel',
    'no-pressure-channel': 'the recording carries no pressure channel',
    /* The three tokens a lane the file CARRIES can write. A reason that reaches no reader is the
       same defect one layer out, so each one carries prose beside the token. */
    'no-records': 'the file holds a pressure lane and no data record, so nothing was measured',
    'empty-pressure-lane': 'the pressure lane holds no sample, so no mask-on time was measured',
    'mixed-absences': 'the night\u2019s unmeasured sessions gave different reasons',
    /* The four snore-pressure refusals. A reason that reaches no reader is the same defect one
       layer out, so each token the DSP can write carries prose here. */
    'no-mask-on-sample': 'a lane produced no mask-on sample, so nothing was paired',
    'unpaired-lane-pool': 'the pooled lanes differ in length, so the pairing is unknown',
    'too-few-paired-samples': 'fewer than three paired samples, so r is not estimable',
    'no-lane-variance': 'a lane holds one value, so r is undefined and never zero',
    /* The five tokens the leak lane can write (Tern batch 111 A2, A3). The lane's absence, its
       emptiness, its unit and the mask are four different facts, and each one printed as a bare
       token before this. */
    'no-leak-lane': 'the recording carries no leak channel',
    'leak-lane-empty': 'the leak channel holds no sample, so no leak was measured',
    'leak-unit-unstated': 'the leak channel states no unit, so L/min and L/s cannot be told apart',
    'leak-unit-unrecognised': 'the leak channel states a unit this reader does not convert',
    'leak-cadence-unstated': 'the leak channel states no sample rate, so the span its cells cover is unknown',
    'no-mask-on-leak-sample': 'the mask was never on while the leak channel ran',
    /* The four tokens the degenerate header and the unpaired cadence can write (Tern batch 118 L1,
       L2, batch 137 F1, F2). A lane of only non-finite cells is not an empty lane, and a lane this
       reader cannot pair to the mask is neither. */
    'pressure-lane-no-finite-sample': 'the pressure lane holds cells and no number, so no mask-on time was measured',
    'pressure-out-of-range': 'the pressure lane holds values that no therapy reaches, so its scale is wrong and nothing was read from it',
    'leak-lane-no-finite-sample': 'the leak channel holds cells and no number, so no leak was measured',
    'flow-limitation-cadence-unpaired': 'the flow-limitation channel runs at an unstated cadence, so no sample pairs with the mask',
    'snore-cadence-unpaired': 'the snore channel runs at an unstated cadence, so no sample pairs with the mask',
    'resp-rate-cadence-unpaired': 'the breathing-rate channel runs at an unstated cadence, so no sample pairs with the mask',
    'tidal-volume-cadence-unpaired': 'the tidal-volume channel runs at an unstated cadence, so no sample pairs with the mask',
    'minute-vent-cadence-unpaired': 'the ventilation channel runs at an unstated cadence, so no sample pairs with the mask',
    'tidal-volume-unit-unstated': 'the tidal-volume channel states no unit, so mL and L cannot be told apart',
    'tidal-volume-unit-unrecognised': 'the tidal-volume channel states a unit that this page does not know',
    'minute-vent-unit-unstated': 'the ventilation channel states no unit, so mL/min and L/min cannot be told apart',
    'minute-vent-unit-unrecognised': 'the ventilation channel states a unit that this page does not know',
    'leak-cadence-unpaired': 'the leak channel runs at an unstated cadence, so no sample pairs with the mask',
    'leak-mask-gap-unpaired': 'the leak and the mask come from two files with different time gaps, so no sample pairs with the mask',
    'too-few-pressure-samples': 'one mask-on sample, so the spread is not estimable',
    /* The nine tokens the flow-limitation lane, the snore lane and the event partition can write
       (Tern batch 191 S2 and S3). A lane's absence, its emptiness, a lane of only non-finite cells
       and a mask that was never on while it ran are four facts, and an event the mask was off for
       is a fifth. */
    'no-flow-limitation-lane': 'the recording carries no flow-limitation channel',
    'flow-limitation-lane-empty': 'the flow-limitation channel holds no sample, so no flow limitation was measured',
    'flow-limitation-lane-no-finite-sample': 'the flow-limitation channel holds cells and no number, so no flow limitation was measured',
    'no-mask-on-flow-limitation-sample': 'the mask was never on while the flow-limitation channel ran',
    'no-snore-lane': 'the recording carries no snore channel',
    'snore-lane-empty': 'the snore channel holds no sample, so no snore was measured',
    'snore-lane-no-finite-sample': 'the snore channel holds cells and no number, so no snore was measured',
    'no-mask-on-snore-sample': 'the mask was never on while the snore channel ran',
    /* ∅ Tern batch 200 (244 M2, 256 F1, 256 F3) — the six tokens the mask-on denominator and the
       session seam can write. Each one printed as a BARE KEY before this, and `_cpReason` has no
       sentence to fall back on: a reader saw `mask-on-runs-unknown` and could not tell it from a
       night that carried no lane. The absence of a lane, a set of runs this reader cannot place, a
       denominator that was never measured and a mask that was never on are four different facts. */
    'event-file-no-record': 'the event file stopped before its first record, so no event was scored',
    'no-eve-lane': 'the recording carries no event channel, so no event was scored',
    /* The three refusals of the RERA index. No RERA mark is not a zero: the device must show that it
       scores RERA, and its own daily value for the night must be 0. */
    'rera-capability-unwitnessed': 'no RERA was marked, and no daily summary shows that this device scores RERA',
    'device-rera-absent': 'no RERA was marked, and the daily summary holds no RERA value for this night',
    'device-rera-above-zero': 'the daily summary counts RERA events that the event file does not hold for the time on the mask',
    'no-usage-hours': 'no mask-on hour was measured, so the rate has no denominator',
    'csl-clock-absent-session-start-used': 'the Cheyne-Stokes file states no start time, so its spans are placed as if it started with the therapy file',
    'csl-file-no-record': 'the Cheyne-Stokes file stopped before its first record, so no periodic breathing was scored',
    'no-csl-lane': 'the recording carries no Cheyne-Stokes channel, so no periodic breathing was scored',
    'mask-on-runs-unknown': 'the mask-on runs carry no wall clock, so a scored span cannot be placed inside them',
    'no-mask-on-second': 'the pressure lane was measured and the mask was never on, so the share has no denominator',
    'sessions-overlap': 'two sessions of this night overlap, so the recorded hours count the shared time twice',
    unstated: 'the lane refused and stated no reason'
  };
  /* The line under a periodic-breathing share: why there is none, or that its spans stand on a file with no
     start time. The second is a fact about a share that WAS measured, so the null test alone hid it. */
  function pbSub(nm, plain) {
    if (nm.periodicBreathingPct == null) return nm.periodicBreathingPctReason ? _cpReason(nm.periodicBreathingPctReason) : plain;
    return nm.pbClockReason ? _cpReason(nm.pbClockReason) : plain;
  }
  function _cpReason(token) {
    if (token == null) return '';
    var t = String(token);
    return CP_REASON_TEXT[t] ? CP_REASON_TEXT[t] + ' (' + t + ')' : t;
  }
  /* The night's oximetry state, read from the sessions' own blocks. A lane that
     produced a value is not a refusal and returns null, so a measured night says
     nothing. Three refusal shapes stay apart: a session that refused and named a
     token, a session carrying no oximetry block at all (the lane never ran, which
     is not a lane that ran and found nothing), and a night with no session to ask. */
  function _cpOximetryState(night) {
    var ss = (night && night.sessions) || [];
    if (!ss.length) return { kind: 'no-sessions', tokens: [], missing: 0, n: 0 };
    for (var i = 0; i < ss.length; i++) if (ss[i] && ss[i].oximetry && ss[i].oximetry.available) return null;
    var tokens = [],
      missing = 0;
    ss.forEach(function (s) {
      if (!s || !s.oximetry) {
        missing++;
        return;
      }
      var t = s.oximetry.reason == null ? 'unstated' : String(s.oximetry.reason);
      if (tokens.indexOf(t) < 0) tokens.push(t);
    });
    return { kind: tokens.length ? 'refused' : 'unexamined', tokens: tokens, missing: missing, n: ss.length };
  }
  /* ∅ Tern batch 161 F1 — one body for the leak refusal sentence. A single token reads as itself.
     A mixture names every token the night met, because `mixed-absences` alone states no fact a
     reader can act on. */
  function _cpLeakReasonText(nm) {
    var set = (nm && nm.leakReasonSet) || [];
    if (set.length > 1)
      return (
        _cpReason(nm.leakReason) +
        ' · ' +
        set
          .map(function (t) {
            return _cpReason(t);
          })
          .join('; ')
      );
    return _cpReason(nm.leakReason);
  }
  function _cpTokenList(st) {
    return st.tokens
      .map(function (t) {
        return _cpReason(t);
      })
      .join('; ');
  }
  /* The ODI tile's sub when the fusion lane published no ODI. It states which of the
     three absences this is, so `n/a` never reads as one cause it may not have. */
  function _cpOdiSub(night) {
    var st = _cpOximetryState(night);
    if (!st) return 'oximetry present \u00b7 no ODI from the fusion lane';
    if (st.kind === 'no-sessions') return 'no session recorded';
    if (st.kind === 'unexamined') return 'no oximetry block \u00b7 lane never ran';
    return st.tokens.join(' \u00b7 ') + (st.missing ? ' \u00b7 ' + st.missing + ' without an oximetry block' : '');
  }

  /* ════════════════════════════════════════════════════════════════════════
   KPI GRID
   ════════════════════════════════════════════════════════════════════════ */
  /* STR deviceCsr × CSL PB cross-check — a compact DECLARE-never-correct corroboration read. The
     asymmetry is surfaced in the words: a device CSR that exceeds our PB is the FINDING (we
     under-detected the device's Cheyne-Stokes); our PB exceeding device CSR is benign (PB is broader). */
  function _csrCheckLabel(c) {
    if (!c) return '';
    if (c.verdict === 'discrepancy')
      return (
        '<b style="color:var(--amber)">CSR↔PB discrepancy</b>: device CSR ' +
        fnum(c.device_csr, 1) +
        '% &gt; our PB ' +
        fnum(c.our_pb, 1) +
        '% (Δ+' +
        fnum(c.delta, 1) +
        'pp — device flagged more Cheyne-Stokes than we detected)'
      );
    if (c.verdict === 'pb-broader')
      return 'CSR↔PB: our PB ' + fnum(c.our_pb, 1) + '% &gt; device CSR ' + fnum(c.device_csr, 1) + '% (Δ' + fnum(c.delta, 1) + 'pp — broader periodic breathing, benign)';
    if (c.verdict === 'both-negligible') return 'CSR↔PB both &lt;0.5% (agree)';
    return 'CSR↔PB corroborate (Δ' + fnum(c.delta, 1) + 'pp)';
  }

  /* ∅ Tern batch 180 (189 A1 = 219 S1) — THE TILE NAMES THE SPAN THE RATE WAS MEASURED OVER. Four
   events over ten mask-on minutes publish `residualAHI 24`, and over eight hours the same four
   events publish 0.5. The tile printed only "device-scored", so the two reads were indistinguishable
   on the card that leads with the number. The owner's 2026-09-17 ruling makes reduced coverage
   ANNOTATE rather than refuse, so the value stays and the span travels beside it. When the node
   refused the rate it already states its own token, and that token is the honest sub. */
  /* ∅ Tern batch 200 (236 S1) — the UNMEASURED SESSIONS of the night the rate was pooled over.
     The pooled denominator holds only the sessions that measured a mask-on hour, so a night with one
     measured session of three published a rate over a third of itself and the tile said nothing. The
     count annotates; the owner's ruling of 2026-09-17 keeps the value, because reduced coverage is
     not a discontinuity. The clause is silent when every session measured one, and when the night
     states no count at all (an export written before the DSP published it). */
  function _cpUnmeasuredClause(night) {
    var n = night && night.nSessions;
    var unk = night && night.usageUnknownSessions;
    if (!(typeof n === 'number' && n > 0) || !(typeof unk === 'number' && unk > 0)) return '';
    return ' \u00b7 ' + unk + ' of ' + n + ' session' + (n === 1 ? '' : 's') + ' with no measured mask-on time';
  }
  /* ∅ CLH-1 F2 — THE SPAN THE RATE DIVIDED BY, which is not always the mask-on span. A night
     divides its event counts by `eveObservedHours`, the span of the sessions that carried the event
     lane, and the two surfaces below printed `usageHours`, the mask-on span of every session. A
     night that scored one session of three therefore read as scored over the whole night. A session
     road publishes no `eveObservedHours` and divides by its own mask-on hours, so that arm stays
     and keeps its own wording. */
  function _cpScoredSpan(nm) {
    if (nm && nm.eveObservedHours != null && isFinite(nm.eveObservedHours) && nm.eveObservedHours > 0) return { h: nm.eveObservedHours, word: ' h the event lane scored' };
    if (nm && nm.usageHours != null && isFinite(nm.usageHours)) return { h: nm.usageHours, word: ' h mask-on' };
    return null;
  }
  /* EDF-1 (board #26741) — the scored events of a set with no therapy file stand in no index. */
  function _cpEventOnlyClause(night) {
    var x = night && night.eventOnlySets;
    if (!x || !(x.sets > 0)) return '';
    return ' \u00b7 ' + x.events + ' scored event' + (x.events === 1 ? '' : 's') + ' not counted: ' + (x.sets === 1 ? 'a session' : x.sets + ' sessions') + ' with no therapy file';
  }
  /* Board #26395 — the events off the mask stand beside the AHI on each surface that prints it. An
     index of 0 with no such count reads as a quiet night. `CpapFusion.offMaskText` holds the words. */
  function _cpOffMask(nm, lead) {
    var t = nm && global.CpapFusion && global.CpapFusion.offMaskText ? global.CpapFusion.offMaskText(nm) : '';
    return t ? lead + t : '';
  }
  function _cpAhiSub(nm, night) {
    if (nm.residualAHI == null || !isFinite(nm.residualAHI)) return (nm.residualAHIReason ? _cpReason(nm.residualAHIReason) : 'device-scored') + _cpEventOnlyClause(night);
    var span = _cpScoredSpan(nm);
    return (
      (span == null ? 'device-scored \u00b7 scored span unstated' : 'device-scored over ' + fnum(span.h, 2) + span.word) +
      // The colour uses the limits for adults. Children have lower limits, and the app asks for no age.
      (bandOf('residualAHI', nm.residualAHI) === 'neutral' ? '' : ' \u00b7 limits for adults') +
      _cpOffMask(nm, ' \u00b7 ') +
      _cpUnmeasuredClause(night) +
      _cpEventOnlyClause(night)
    );
  }

  function renderKPIs(night) {
    var nm = night.metrics || {};
    var s0 = (night.sessions && night.sessions[0]) || {};
    var cross = global.CpapFusion ? global.CpapFusion.cpapCrossMetrics(night) : null;
    var out = '';
    var ahiS = bandOf('residualAHI', nm.residualAHI);
    out += kpiTile('residualAHI', fband('residualAHI', nm.residualAHI, 1) + '<span class="kpi-u">/hr</span>', ahiS, _cpAhiSub(nm, night));
    /* §∅ — `usageHours` is mask-on hours (pressure > 0). When the DSP could not measure
       them it publishes `usageReason` and nulls the pooled figure; drawing the recording
       envelope under this label would answer the refused question with a different one.
       The value refuses, the sub names the node's token, and the envelope is labelled. */
    if (nm.usageReason)
      out += kpiTile(
        'usageHours',
        '<span style="color:var(--text4)">\u2014</span>',
        'neutral',
        _cpReason(nm.usageReason) +
          ' \u00b7 ' +
          (nm.usageUnknownSessions || night.nSessions) +
          ' of ' +
          night.nSessions +
          ' session' +
          (night.nSessions === 1 ? '' : 's') +
          ' unmeasured' +
          (night.therapyHours != null ? ' \u00b7 ' : ''),
        'recordedHours',
        night.therapyHours != null ? fnum(night.therapyHours, 1) + ' h recorded' : ''
      );
    /* The measured arm draws the POOLED MASK-ON figure and grades the 4 h adherence line on it.
       `night.therapyHours` sums the sessions' WALL spans, so it answered this label with the
       recording envelope: a night whose mask came off for three hours read as compliant. The
       envelope is still a fact, so it keeps its own place in the sub. */ else
      out += kpiTile(
        'usageHours',
        fband('usageHours', nm.usageHours, 1) + '<span class="kpi-u">hr</span>',
        bandOf('usageHours', nm.usageHours),
        night.nSessions + ' session' + (night.nSessions === 1 ? '' : 's') + (night.therapyHours != null ? ' \u00b7 ' : ''),
        'recordedHours',
        night.therapyHours != null ? fnum(night.therapyHours, 1) + ' h recorded' : ''
      );
    out += kpiTile('medianPressure', fnum(nm.medianPressure, 1) + '<span class="kpi-u">cmH₂O</span>', 'neutral', (s0.mode || '—') + ' · p95 ' + fnum(nm.p95Pressure, 1));
    /* ∅ The KPI carries the same gap as the card below it (Tern batch 130 F2): the pooled figure
       with no population, and an em dash with no reason. Both now travel with the number. */
    out +=
      nm.largeLeakPct == null && nm.leakReason
        ? kpiTile('largeLeakPct', '—', 'neutral', _cpReason(nm.leakReason))
        : kpiTile(
            'largeLeakPct',
            fband('largeLeakPct', nm.largeLeakPct, 1) + '<span class="kpi-u">%</span>',
            bandOf('largeLeakPct', nm.largeLeakPct),
            'median ' + fband('medianLeak', nm.medianLeak, 1) + ' L/min' + (_cpLeakPopulation(night) ? ' · ' + _cpLeakPopulation(night) : '')
          );
    if (cross && cross.oximetryAvailable) out += kpiTile('odi', fband('odi', cross.odi, 1) + '<span class="kpi-u">/hr</span>', bandOf('odi', cross.odi), 'SA2 · self-gated');
    else
      out +=
        '<div class="kpi neutral"' +
        tierAttr('odi') +
        '>' +
        evBadge('odi') +
        '<div class="kpi-val" style="color:var(--text4)">' +
        'n/a</div><div class="kpi-label">' +
        esc(lbl('odi')) +
        '</div><div class="kpi-sub">' +
        esc(_cpOdiSub(night)) +
        '</div></div>';
    /* ∅ Tern batch 200 (244 M2) — the share now divides by the mask-on seconds and names the
       absence it met, so the tile states the token instead of drawing the em-dash every absence
       draws. A measured share carries no reason and keeps the original sub. */
    out += kpiTile(
      'periodicBreathingPct',
      fband('periodicBreathingPct', nm.periodicBreathingPct, 1) + '<span class="kpi-u">%</span>',
      bandOf('periodicBreathingPct', nm.periodicBreathingPct),
      pbSub(nm, 'Cheyne-Stokes / PB')
    );
    // DEVICE SUMMARY (STR.edf) — device-DECLARED mode + prescription + device-scored RERA/CSR. Only
    // shown when a STR.edf was loaded; every value badged; the device declaration sits beside (never
    // replaces) the inferred `mode` above. A cross-check line pairs device CSR with CPAPDex's own PB%.
    if (night.deviceMode != null || (night.prescription && night.prescription.eprLevel != null) || night.deviceRera != null || night.deviceCsr != null) {
      var rx = night.prescription || {};
      var rxBits = [];
      if (rx.pressMin != null && rx.pressMax != null) rxBits.push('range ' + fnum(rx.pressMin, 0) + '–' + fnum(rx.pressMax, 0) + ' cmH₂O');
      else if (rx.pressSet != null) rxBits.push('set ' + fnum(rx.pressSet, 1) + ' cmH₂O');
      if (rx.eprLevel != null) rxBits.push('EPR ' + fnum(rx.eprLevel, 0));
      if (rx.rampMin != null) rxBits.push('ramp ' + fnum(rx.rampMin, 0) + ' min');
      out +=
        '<div class="device-summary" style="grid-column:1/-1;margin-top:6px;font-size:.85em;opacity:.9">' +
        evBadge('deviceMode') +
        '<b>Device:</b> ' +
        esc(night.deviceMode || (night.deviceModeCode != null ? 'mode ' + night.deviceModeCode : '—')) +
        (rxBits.length ? ' · ' + esc(rxBits.join(' · ')) : '') +
        (night.deviceRera != null ? ' · ' + evBadge('deviceRera') + 'RERA ' + fnum(night.deviceRera, 1) + '/hr' : '') +
        (night.deviceCsr != null
          ? ' · ' + evBadge('deviceCsr') + 'CSR ' + fnum(night.deviceCsr, 1) + '% (device)'
          : night.deviceCsrMin != null
            ? ' · ' + evBadge('deviceCsrMin') + 'CSR ' + fnum(night.deviceCsrMin, 0) + ' min (device)'
            : '') +
        (night.deviceCsrCheck ? ' · ' + evBadge('csrPbDelta') + _csrCheckLabel(night.deviceCsrCheck) : '') +
        '</div>';
    }
    return out;
  }

  /* ════════════════════════════════════════════════════════════════════════
   CANVAS CHARTS
   ════════════════════════════════════════════════════════════════════════ */
  function _dpr() {
    return Math.min(global.devicePixelRatio || 1, 2);
  }
  function _prep(cv, cssW, cssH) {
    var r = _dpr();
    cv.width = cssW * r;
    cv.height = cssH * r;
    cv.style.width = cssW + 'px';
    cv.style.height = cssH + 'px';
    var ctx = cv.getContext('2d');
    ctx.setTransform(r, 0, 0, r, 0, 0);
    return ctx;
  }
  function _css(v) {
    try {
      return getComputedStyle(document.body).getPropertyValue(v).trim() || null;
    } catch {
      return null;
    }
  }

  /* AHI-by-clock-hour bars (device-scored apneas+hypopneas, RERA excluded) */
  /* §∅ — AN EVENT WITH NO TIME HAS NO HOUR. Until 2026-11-15 a timeless event was placed at
     `s.t0Ms`, because `(ev.timeSec || 0)` turned an absent offset into zero, so a first session's
     untimed apnoea drew in the h1 bar as a measured event (row
     2026-11-15-cpapdex-ahi-by-hour-puts-timeless-event-in-hour-0). A time is measured only when it
     is FINITE and PRESENT: `isFinite(null)` is TRUE in JavaScript, so each read names null first.
     The untimed count travels beside the buckets, so the chart can state it. A TIMED event outside
     the bars is a different case: it has a time and falls past the window, so it counts as `outside`.
     Pure and exported, because the bars need a canvas and this decision does not. */
  /* ∅ THE AXIS IS A SPAN, AND `therapyHours` IS A SUM. The bar count read
     `ceil(therapyHours)`, which sums each session's own mask-on minutes
     (`cpapdex-dsp.js:553`), while the bucket index below is a CLOCK OFFSET from `t0Ms`. On a night
     of two sessions with a mask-off gap between them, the two numbers differ by exactly the gap: the
     gap hours drew inside the axis as quiet bars, and the last hours of therapy fell past the end
     and counted as `outside`. Measured on a 22:00–00:00 + 02:00–06:00 night: 6 bars for an 8 h
     span, two of them over no therapy at all, and two real therapy hours with no bar.
     The axis is now the SPAN from `t0Ms` to the last session end, whenever a session states an end.
     `therapyHours` stays the fallback, because a night with no stated end has no span to read, and
     `axisBasis` names which of the two answered. The one-hour floor stays for both arms.
     Each bucket also carries its COVERED minutes, so the drawer can tell an hour that carried
     therapy and no event from an hour that carried no therapy. `coverageKnown` is false when no
     session states both an anchor and an end — then `coveredMin` is null and the drawer keeps its
     old glyph, rather than painting every hour as unmeasured. Tern batch 130 F1. */
  /* ∅ CRR-2 — a session states a null event count, or `eveObserved: false`, when its files carry no
     event lane. A session that states neither (the codegen road) is not such a session. */
  function _cpEventLane(s) {
    return !(s && (s.nEvents === null || (s.metrics && s.metrics.eveObserved === false)));
  }
  function _cpNoEventLane(night) {
    var ss = (night && night.sessions) || [];
    return ss.length > 0 && !ss.some(_cpEventLane);
  }
  /* A count of one hour is a rate per hour only over a full hour of scored mask-on time. */
  var CP_FULL_HOUR_MIN = 59.5;
  var CP_BAR_UNGRADED = 'rgba(125,133,144,.55)';
  function ahiByHourBuckets(night) {
    var t0 = night && night.t0Ms;
    var hasT0 = t0 != null && isFinite(t0);
    var spans = ((night && night.sessions) || [])
      .map(function (s) {
        var a = s && s.t0Ms,
          b = s && s.endMs;
        if (a == null || !isFinite(a) || b == null || !isFinite(b) || b <= a) return null;
        return { a: a, b: b };
      })
      .filter(function (x) {
        return !!x;
      });
    var lastEnd = spans.length
      ? spans.reduce(function (m, x) {
          return x.b > m ? x.b : m;
        }, spans[0].b)
      : null;
    var coverageKnown = hasT0 && lastEnd != null;
    var hours = coverageKnown ? Math.max(1, Math.ceil((lastEnd - t0) / 3600000)) : Math.max(1, Math.ceil((night && night.therapyHours) || 1));
    var axisBasis = coverageKnown ? 'session-span' : 'therapy-hours';
    /* ∅ Tern batch 180 (189 A2) — COVERAGE IS THE MASK-ON TIME, NOT THE RECORD'S WALL SPAN. The
       overlap below ran over the session spans, and the EDF road's span is the record length. A
       mask-off stretch INSIDE one session therefore drew as a covered hour, and only the gaps
       BETWEEN sessions ever read as off-mask. The session now states its own mask-on runs, so the
       same overlap body answers over them whenever it has them.

       The AXIS keeps the wall span: the night did extend that far, and an hour with no therapy must
       still exist to be drawn as unmeasured. The codegen road's span IS its mask-on time (its
       `durMin` comes from `usageHours`), so the fallback below is that road's own measurement and
       not a guess. `coverageBasis` names which of the two answered. */
    var covSpans = [];
    var sessionsWithRuns = 0;
    ((night && night.sessions) || []).forEach(function (sn) {
      var runs = sn && sn.maskOnSpans;
      var scored = _cpEventLane(sn);
      // An empty list is a mask that was never on, and it covers nothing. Unknown runs are `null`.
      if (Array.isArray(runs)) {
        sessionsWithRuns++;
        runs.forEach(function (r) {
          if (r && isFinite(r.a) && isFinite(r.b) && r.b > r.a) covSpans.push({ a: r.a, b: r.b, scored: scored });
        });
        return;
      }
      var a = sn && sn.t0Ms,
        b = sn && sn.endMs;
      if (a != null && isFinite(a) && b != null && isFinite(b) && b > a) covSpans.push({ a: a, b: b, scored: scored });
    });
    var coverageBasis = coverageKnown ? (sessionsWithRuns ? 'mask-on-runs' : 'session-span') : null;
    var minutesPerHour = function (list) {
      return new Array(hours).fill(0).map(function (_z, i) {
        var lo = t0 + i * 3600000,
          hi = lo + 3600000;
        return +list
          .reduce(function (m, x) {
            return m + Math.max(0, Math.min(hi, x.b) - Math.max(lo, x.a)) / 60000;
          }, 0)
          .toFixed(1);
      });
    };
    var coveredMin = coverageKnown ? minutesPerHour(covSpans) : null;
    /* ∅ CRR-2 — the minutes that a session WITH an event lane covers. An hour that only sessions
       with no event lane cover has no event count, and 0 there is not a quiet hour. */
    var scoredMin = coverageKnown
      ? minutesPerHour(
          covSpans.filter(function (x) {
            return x.scored;
          })
        )
      : null;
    var buckets = new Array(hours).fill(0),
      untimed = 0,
      outside = 0,
      offMask = 0;
    ((night && night.sessions) || []).forEach(function (s) {
      (s.events || []).forEach(function (ev) {
        if (ev.type === 'RE') return;
        var tMs = null;
        if (ev.tMs != null && isFinite(ev.tMs)) tMs = ev.tMs;
        else if (ev.timeSec != null && isFinite(ev.timeSec) && s.t0Ms != null && isFinite(s.t0Ms)) tMs = s.t0Ms + ev.timeSec * 1000;
        if (tMs == null || !hasT0) {
          untimed++;
          return;
        }
        var hi = Math.floor((tMs - t0) / 3600000);
        if (hi >= 0 && hi < hours) buckets[hi]++;
        else outside++;
        /* CRR-3 — the test of `_cpEventsInSpans`, which decides what the index counts. An absent
           list of runs partitions nothing, there and here. */
        if (
          Array.isArray(s.maskOnSpans) &&
          !s.maskOnSpans.some(function (r) {
            // the last sample of a run stands for one cell, as `_cpRunEndMs` counts it
            return r && tMs >= r.a && (s.maskOnCellMs > 0 ? tMs < r.b + s.maskOnCellMs : tMs <= r.b);
          })
        )
          offMask++;
      });
    });
    return {
      hours: hours,
      buckets: buckets,
      untimed: untimed,
      outside: outside,
      offMask: offMask,
      coveredMin: coveredMin,
      scoredMin: scoredMin,
      coverageKnown: coverageKnown,
      axisBasis: axisBasis,
      coverageBasis: coverageBasis
    };
  }
  function drawAhiByHour(cv, night) {
    if (!cv) return;
    var B = ahiByHourBuckets(night),
      hours = B.hours,
      buckets = B.buckets;
    var W = cv.clientWidth || 600,
      H = 150,
      ctx = _prep(cv, W, H);
    ctx.clearRect(0, 0, W, H);
    // The card states the absence in words; a bar here would state a count nobody made.
    if (_cpNoEventLane(night)) return;
    var padL = 30,
      padB = 22,
      padT = 10,
      gw = W - padL - 8,
      gh = H - padB - padT;
    var max = Math.max(2, Math.max.apply(null, buckets));
    var green = _css('--green') || '#3fb950',
      amber = _css('--amber') || '#d29922',
      red = _css('--red') || '#f85149',
      grid = 'rgba(255,255,255,.07)',
      txt = _css('--text4') || '#7d8590';
    // gridlines
    ctx.strokeStyle = grid;
    ctx.fillStyle = txt;
    ctx.font = '10px ui-monospace,monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (var g = 0; g <= max; g += Math.ceil(max / 4)) {
      var y = padT + gh - (g / max) * gh;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - 8, y);
      ctx.stroke();
      ctx.fillText(String(g), padL - 5, y);
    }
    var bw = gw / hours;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    /* ∅ AN HOUR THAT CARRIED NO THERAPY IS NOT A QUIET HOUR. The 2 px grey bar said “this hour
       held no event”, and an hour with the mask off drew the SAME glyph — so a mask-off gap read as
       two hours of event-free sleep. An unmeasured hour now draws as an outline over the whole plot
       height, and the note below counts them. `coveredMin` is null when no session states an anchor
       and an end: the chart then cannot tell the two apart, and keeps the old bar rather than
       claiming either. Tern batch 130 F1. */
    var unmeasuredHours = 0,
      unscoredHours = 0;
    for (var i = 0; i < hours; i++) {
      var v = buckets[i],
        bh = (v / max) * gh,
        x = padL + i * bw;
      var rw = bw * 0.62,
        rx = x + (bw - rw) / 2,
        ry = padT + gh - Math.max(bh, 2);
      var unmeasured = B.coveredMin != null && B.coveredMin[i] === 0;
      var unscored = !unmeasured && B.scoredMin != null && B.scoredMin[i] === 0;
      if (unmeasured || unscored) {
        /* A SHADED SLOT, not a bar: the glyph spans the whole plot height at a tenth of the bars'
           opacity, so it reads as a band with no value rather than as a tall measurement. A fill is
           also the only op every lane records, so the suite can assert the glyph. */
        if (unmeasured) unmeasuredHours++;
        else unscoredHours++;
        ctx.fillStyle = 'rgba(125,133,144,.10)';
        ctx.fillRect(rx, padT, rw, gh);
      } else {
        /* CRR-4 — the bands are per hour. A part hour, or an hour of unknown coverage, holds a count
           and no rate, so it takes no band colour. */
        var fullHour = B.scoredMin != null && B.scoredMin[i] >= CP_FULL_HOUR_MIN;
        ctx.fillStyle = v === 0 ? 'rgba(125,133,144,.22)' : (fullHour && { ok: green, warn: amber, bad: red }[bandOf('residualAHI', v)]) || CP_BAR_UNGRADED;
        ctx.fillRect(rx, ry, rw, Math.max(bh, 2));
      }
      ctx.fillStyle = txt;
      ctx.fillText('h' + (i + 1), x + bw / 2, padT + gh + 5);
    }
    var slotNotes = [];
    if (unmeasuredHours) slotNotes.push(unmeasuredHours + ' hour' + (unmeasuredHours === 1 ? '' : 's') + ' off mask');
    if (unscoredHours) slotNotes.push(unscoredHours + ' hour' + (unscoredHours === 1 ? '' : 's') + ' with no event lane');
    if (slotNotes.length) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = txt;
      ctx.fillText(slotNotes.join(' · '), padL + 2, padT);
    }
    /* The bars say where events fell. This says how many carried no time, so an untimed event is
       a stated absence rather than a bar. */
    if (B.untimed) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = amber;
      ctx.fillText(B.untimed + ' untimed', W - 8, padT);
    }
  }

  /* Pressure distribution: P50/P95 markers over a 4–20 cmH₂O ramp */
  function drawPressure(cv, nm) {
    if (!cv) return;
    var W = cv.clientWidth || 600,
      H = 70,
      ctx = _prep(cv, W, H);
    ctx.clearRect(0, 0, W, H);
    var lo = 4,
      hi = 20,
      padX = 8,
      gw = W - padX * 2,
      barY = 26,
      barH = 11;
    var pos = function (v) {
      return padX + Math.max(0, Math.min(1, (v - lo) / (hi - lo))) * gw;
    };
    var grad = ctx.createLinearGradient(padX, 0, padX + gw, 0);
    grad.addColorStop(0, 'rgba(88,166,255,.30)');
    grad.addColorStop(0.5, 'rgba(61,224,208,.40)');
    grad.addColorStop(1, 'rgba(255,184,77,.32)');
    ctx.fillStyle = grad;
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(padX, barY, gw, barH, 6);
      ctx.fill();
    } else ctx.fillRect(padX, barY, gw, barH);
    var teal = _css('--teal') || '#3de0d0',
      blue = _css('--blue') || '#58a6ff',
      txt = _css('--text3') || '#9aa4b2';
    function marker(v, col, label) {
      if (v == null || !isFinite(v)) return;
      var x = pos(v);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, barY - 8);
      ctx.lineTo(x, barY + barH + 8);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.font = '600 11px ui-monospace,monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label + ' ' + (+v).toFixed(1), x, barY - 12);
    }
    marker(nm.medianPressure, teal, 'P50');
    marker(nm.p95Pressure, blue, 'P95');
    ctx.fillStyle = txt;
    ctx.font = '10px ui-monospace,monospace';
    ctx.textAlign = 'left';
    ctx.fillText('4 cmH₂O', padX, barY + barH + 20);
    ctx.textAlign = 'right';
    ctx.fillText('20 cmH₂O', padX + gw, barY + barH + 20);
  }

  /* ════════════════════════════════════════════════════════════════════════
   SECTION CARDS  (return HTML; charts hydrate after insert via hydrate())
   ════════════════════════════════════════════════════════════════════════ */
  /* `tail` ends the note and holds a second number, and `tailId` is the registry id of that number. */
  function cardHead(title, note, id, tail, tailId) {
    var sub = (note ? esc(note) : '') + (tail ? (tailId ? evBadge(tailId) : '') + esc(tail) : '');
    return '<div class="card-h">' + (id ? evBadge(id) : '') + esc(title) + (sub ? ' <span class="card-sub">' + sub + '</span>' : '') + '</div>';
  }

  /* JAY-CPAP-1 — the texts that the event classifier does not know, so a reader can see that the
     indices above do not hold them. Nothing prints at 0 or when no lane was read. */
  function _cpUnknownAnnotations(nm) {
    var n = nm.nAnnotationsUnknown;
    if (!(n > 0)) return '';
    return (
      '<div class="legend-row">⚠ ' +
      evBadge('unknownMarks') +
      n +
      (n === 1 ? ' annotation has' : ' annotations have') +
      ' a text that CPAPDex does not know, and no index counts ' +
      (n === 1 ? 'it' : 'them') +
      ': ' +
      esc((nm.annotationsUnknownTexts || []).join(' · ')) +
      '</div>'
    );
  }

  /* CRR-3 — why the bars and the index differ. The index counts the events of the mask-on runs only. */
  function _cpOffMaskNote(night) {
    var B = ahiByHourBuckets(night),
      out = [];
    var one = function (n) {
      return n + (n === 1 ? ' event' : ' events');
    };
    if (B.offMask)
      out.push(
        evBadge('offMaskEvents') +
          esc(one(B.offMask) + ' fell outside the mask-on time. The index does not count ' + (B.offMask === 1 ? 'it' : 'them') + '; an hour with some mask-on time shows all its events.')
      );
    if (B.outside) out.push(esc(one(B.outside) + ' fell outside the hours of this chart, so no bar shows ' + (B.outside === 1 ? 'it' : 'them') + '.'));
    return out.length ? '<div class="legend-row">' + out.join(' ') + '</div>' : '';
  }
  function residualCard(night) {
    var nm = night.metrics || {};
    var chart = _cpNoEventLane(night)
      ? '<div class="legend-row">No hourly bars: ' + esc(_cpReason('no-eve-lane')) + '.</div>'
      : '<canvas class="chart" data-chart="ahi" style="width:100%;height:150px;display:block;margin:4px 0 8px"></canvas>' +
        '<div class="legend-row">' +
        evBadge('residualAHI') +
        'events in each hour from the start of the night · <span style="color:var(--green)">green &lt;5</span> · <span style="color:var(--amber)">amber 5–15</span> · <span style="color:var(--red)">red ≥15</span> · limits for adults · gray: no full hour of scored mask-on time, so no band</div>' +
        _cpOffMaskNote(night);
    return (
      '<div class="card">' +
      cardHead('Residual Events', 'device-scored EVE/CSL', 'residualAHI') +
      chart +
      _cpUnknownAnnotations(nm) +
      '<div class="metric-grid" style="margin-top:14px">' +
      metricTile('residualAHI', fband('residualAHI', nm.residualAHI, 2), bandOf('residualAHI', nm.residualAHI)) +
      metricTile('obstructiveIndex', fband('obstructiveIndex', nm.obstructiveIndex, 2), bandOf('obstructiveIndex', nm.obstructiveIndex)) +
      metricTile('centralIndex', fband('centralIndex', nm.centralIndex, 2), bandOf('centralIndex', nm.centralIndex)) +
      metricTile('hypopneaIndex', fband('hypopneaIndex', nm.hypopneaIndex, 2), bandOf('hypopneaIndex', nm.hypopneaIndex)) +
      metricTile('reraIndex', fnum(nm.reraIndex, 2), 'neutral', nm.reraIndex == null ? _cpReason(nm.reraIndexReason) || null : null) +
      metricTile(
        'periodicBreathingPct',
        fband('periodicBreathingPct', nm.periodicBreathingPct, 2),
        bandOf('periodicBreathingPct', nm.periodicBreathingPct),
        // ∅ Tern batch 200 (244 M2) — the twin of the KPI above; the sub is the only line that can say why.
        pbSub(nm, null)
      ) +
      '</div></div>'
    );
  }

  /* Night cards read the POOLED `night.metrics` (cpapdex-dsp.js `nightMetrics`). They used to read
     `night.sessions[0].metrics`, so a multi-session night drew session 1 under a night label beside
     pooled sibling tiles (residue 2026-11-08-cpapdex-night-cards-draw-session-one-metrics). */
  function pressureCard(night) {
    var nm = night.metrics || {};
    return (
      '<div class="card">' +
      cardHead('Pressure & EPR', 'delivered therapy (mask-on)', 'medianPressure') +
      /* ∅ Tern batch 172 F1 — the median and the p95 refuse with the spread, and only the spread
         tile carried a reason. A lane of cells with no number drew three em dashes that read as a
         night nobody wore the mask on. The card states the lane fact once, above the tiles. */
      (nm.medianPressure == null && nm.pressureRangeReason
        ? '<div class="legend-row">pressure unmeasured · ' +
          esc(_cpReason(nm.pressureRangeReason)) +
          (nm.pressureNoFiniteSessions ? ' · ' + nm.pressureNoFiniteSessions + ' session' + (nm.pressureNoFiniteSessions === 1 ? '' : 's') : '') +
          '</div>'
        : '') +
      '<canvas class="chart" data-chart="pressure" style="width:100%;height:70px;display:block;margin:8px 0"></canvas>' +
      '<div class="metric-grid" style="margin-top:10px">' +
      metricTile('medianPressure', fnum(nm.medianPressure, 1)) +
      metricTile('p95Pressure', fnum(nm.p95Pressure, 1)) +
      /* §∅ L2 — the DSP refuses a spread over one sample and names it. Without the reason the tile
         drew the same em dash a night with no pressure channel draws. */
      metricTile('pressureRange', fnum(nm.pressureRange, 1), null, nm.pressureRange == null ? _cpReason(pressureReason(nm)) || null : null) +
      metricTile('eprDelta', fnum(nm.eprDelta, 1)) +
      metricTile('epap95', fnum(nm.epap95, 1)) +
      '</div></div>'
    );
  }

  /* ∅ THE DSP SHIPS THE DENOMINATOR AND THE REASON, AND THIS CARD DROPPED BOTH. Four tiles read
     four numbers, so a night whose mask came off for the whole recording
     (`leakReason: 'no-mask-on-leak-sample'`) rendered byte-identical to a device that carries no
     leak lane at all (`'no-leak-lane'`): 488 B, four em dashes, no sentence. A pooled percentile
     from one of three sessions (`leakObservedSessions`) read as a whole-night figure, which is the
     defect `CX-2 C1` fixed one layer in (`cpapdex-dsp.js:1925`) and this layer then hid again.
     `_cpReason` already prints both tokens, so the sentence needs no new vocabulary.
     Tern batch 130 F2. */
  /* The pair of sessions around one entry of `offMaskGaps`. */
  function _overlapPair(night, gap) {
    var ss = (night && night.sessions) || [];
    return gap && gap.overlapMin > 0 ? [ss[gap.afterIdx], ss[gap.afterIdx + 1]] : [];
  }
  /* The leak hours count the cells of each session. When two sessions share a time and both hold leak
     cells, that time stands in the hours twice, so the hours are no mask-on time (Tern, board #30924). */
  function _leakSharedTwice(night) {
    return ((night && night.offMaskGaps) || []).some(function (gap) {
      var pair = _overlapPair(night, gap);
      return (
        pair.length === 2 &&
        pair.every(function (s) {
          var v = s && (s._pool || s).leakMaskOn;
          return !!v && v.length > 0;
        })
      );
    });
  }
  /* The recorded hours are a sum over the sessions. The usage hours are a union, and only of sessions
     that hold their mask-on runs. So the second sentence needs the runs of both (Tern, board #30924). */
  function overlapText(night, gap) {
    var pair = _overlapPair(night, gap);
    var both =
      pair.length === 2 &&
      pair.every(function (s) {
        return s && Array.isArray(s.maskOnSpans);
      });
    return CP_REASON_TEXT['sessions-overlap'] + '.' + (both ? ' The usage hours count it one time.' : '');
  }
  function _cpLeakPopulation(night) {
    var nm = (night && night.metrics) || {};
    var obs = nm.leakObservedSessions,
      tot = night && night.nSessions;
    if (obs == null || !isFinite(obs) || tot == null || !isFinite(tot) || tot < 1) return null;
    var txt = obs + ' of ' + tot + ' session' + (tot === 1 ? '' : 's') + ' carried a leak lane';
    /* ∅ CLH-1 F1 — A SESSION COUNT HOLDS NO LENGTH. The share divides leak CELLS, so ten minutes
       of leak lane and seven hours of it reached this sentence as the same `1 of 1 session`. The
       span the cells cover travels beside the count, and a lane that states no cadence of its own
       names that token rather than printing nothing. */
    if (nm.leakMaskOnHours != null && isFinite(nm.leakMaskOnHours))
      return txt + ' \u00b7 ' + fnum(nm.leakMaskOnHours, 1) + (_leakSharedTwice(night) ? ' h of leak data, shared time counted twice' : ' h mask-on');
    if (obs > 0 && nm.leakMaskOnHoursReason) return txt + ' \u00b7 span unmeasured: ' + _cpReason(nm.leakMaskOnHoursReason);
    return txt;
  }
  function leakCard(night) {
    var nm = night.metrics || {};
    var pop = _cpLeakPopulation(night);
    return (
      '<div class="card">' +
      cardHead('Leak Dynamics', 'mask seal · drives signal-quality (sqi)', 'medianLeak') +
      /* ∅ Tern batch 161 F1 — the night now carries the SET of session tokens, so `mixed-absences`
         has a reader. Without the list the legend named a mixture and not one fact in it. */
      (nm.leakReason ? '<div class="legend-row">leak unmeasured · ' + esc(_cpLeakReasonText(nm)) + '</div>' : '') +
      '<div class="metric-grid">' +
      metricTile('medianLeak', fband('medianLeak', nm.medianLeak, 1), bandOf('medianLeak', nm.medianLeak), pop) +
      metricTile('p95Leak', fband('p95Leak', nm.p95Leak, 1), bandOf('p95Leak', nm.p95Leak), pop) +
      metricTile('largeLeakPct', fband('largeLeakPct', nm.largeLeakPct, 1), bandOf('largeLeakPct', nm.largeLeakPct), pop) +
      metricTile('leakCV', fnum(nm.leakCV, 1), 'neutral', pop) +
      '</div></div>'
    );
  }

  /* ∅ Tern batch 214 (256 F2) — THE POOLED NIGHT NOW CARRIES `breathRateReason`, and this comment
     said it does not. The fallback below stays, because an export written before that change carries
     the session reasons only: when the pooled rate is null, every session lacked a rate (the pool
     divides whenever any session measured one), so each session's own reason is a true statement
     about this night. Distinct reasons join; none ⇒ the tile stays silent. */
  function _cpSessionReasons(night, key) {
    var seen = [];
    (night.sessions || []).forEach(function (s) {
      var r = s && s.metrics && s.metrics[key];
      if (r && seen.indexOf(r) < 0) seen.push(r);
    });
    return seen.length ? seen.join(' · ') : null;
  }

  /* The rate covers the minutes that the flow lane and the mask share. When they are fewer than the
     mask-on minutes, the tile states both. A full cover stays silent. */
  function _cpBreathSpan(m) {
    if (m.breathMaskOnSec == null || !isFinite(m.breathMaskOnSec) || m.usageHours == null || !isFinite(m.usageHours)) return null;
    var got = Math.round(m.breathMaskOnSec / 60),
      of = Math.round(m.usageHours * 60);
    return got < of ? 'over ' + got + ' of ' + of + ' min mask-on' : null;
  }

  /* Only an `opposite` session gives a note, on the ratio it left and on the rate it stayed in. The
     count of `unknown` sessions is in the export and not here: it would stand on most nights and say
     nothing about them. An export from before the check has no counts, and nothing is said for it. */
  function _cpFlowSignNote(m, ratio) {
    var c = m.flowSignSessions;
    if (!c || !c.opposite) return null;
    var n = c.opposite + ' of ' + (c.expected + c.opposite + c.unknown) + ' sessions',
      cause = 'the flow looks upside down, or the machine gives short breaths with an even expiration';
    return ratio ? 'No ratio from ' + n + ': ' + cause + '. CPAPDex did not turn the flow over' : 'In ' + n + ' ' + cause + '. If it is upside down, this rate can be too high';
  }

  function ventCard(night) {
    var m = night.metrics || {};
    /* The lane reasons are prose in the detector's own words, and the pooled tokens
       (`mixed-absences`, `unstated`) are keys. `_cpReason` prints a key's sentence and leaves prose
       as written, so one call states both. */
    var brReason =
      m.breathRate == null
        ? _cpReason(m.breathRateReason || _cpSessionReasons(night, 'breathRateReason')) || null
        : [_cpBreathSpan(m), _cpFlowSignNote(m, false)].filter(Boolean).join(' \u00b7 ') || null;
    var ieReason = _cpFlowSignNote(m, true);
    /* Tern batch 191 S2 — the two lanes now null a share they had no finite cell for and name the
       lane beside it. Without these the tiles drew the same em-dash a recording with no PLD file
       draws, and before the DSP fix they drew a measured-looking `0.0`. A measured share carries no
       reason and stays silent. */
    var flReason = m.flowLimitedPct == null ? _cpReason(m.flowLimReason || _cpSessionReasons(night, 'flowLimReason')) || null : null;
    var snReason = m.snorePct == null ? _cpReason(m.snoreReason || _cpSessionReasons(night, 'snoreReason')) || null : null;
    return (
      '<div class="card">' +
      cardHead('Ventilation & Flow', '25 Hz flow + 0.5 Hz detail', 'respRateMedian') +
      '<div class="metric-grid">' +
      metricTile('respRateMedian', fnum(m.respRateMedian, 1)) +
      /* §∅ — the DSP nulls a breaths/min it had no measured denominator for and writes
         `breathRateReason` beside the null. Without it the tile drew the em-dash a session
         with no flow channel draws. A measured rate carries no reason and stays silent. */
      metricTile('breathRate', fnum(m.breathRate, 1), null, brReason) +
      metricTile('ieRatio', fnum(m.ieRatio, 2), null, ieReason) +
      metricTile('tidVolMedian', fnum(m.tidVolMedian, 2)) +
      metricTile('minVentMedian', fnum(m.minVentMedian, 1)) +
      metricTile('flowLimitedPct', fnum(m.flowLimitedPct, 1), 'neutral', flReason) +
      metricTile('snorePct', fnum(m.snorePct, 1), 'neutral', snReason) +
      '</div></div>'
    );
  }

  /* One oximetry value of a night, for the card and for the clinical summary. One session prints its
     own value. More sessions print the night value `night` (pooled by `cpapdex-fusion.js`, never here)
     and state how many sessions gave it. With no night value each session prints its own number and
     no grade, so the first session never stands for the night. */
  function oxiNightVal(lanes, key, dec, night) {
    if (lanes.length === 1) return { val: fband(key, lanes[0][key], dec), sev: bandOf(key, lanes[0][key]), sub: '' };
    var k = lanes.filter(function (o) {
      return o[key] != null;
    }).length;
    if (night != null) return { val: fband(key, night, dec), sev: bandOf(key, night), sub: global.CpapFusion.sessionSpan(k, lanes.length) };
    if (!k) return { val: '—', sev: '', sub: '' };
    return {
      val: lanes
        .map(function (o) {
          return fband(key, o[key], dec);
        })
        .join(' / '),
      sev: '',
      sub: 'each session · no night value'
    };
  }

  function oximetryCard(night) {
    var oxiLanes = (night.sessions || [])
      .filter(function (s) {
        return s.oximetry && s.oximetry.available;
      })
      .map(function (s) {
        return s.oximetry;
      });
    var oxiS = oxiLanes[0];
    if (!oxiS) {
      /* §∅ — this branch told ONE story ("the SA2 read its not-connected sentinel") for every
         absence. The lane writes four: no SpO₂ channel in the file, the device's not-connected read,
         coverage under the floor, and no oximetry block at all. A night refused for low coverage
         read as a night with the accessory unplugged, which is a cause the data never stated. */
      var st = _cpOximetryState(night);
      var body;
      if (!st || st.kind === 'no-sessions')
        body = '<b>No session to read.</b> This night carries no CPAP session, so the oximetry lane never ran. ODI / T90 / SpO\u2082 are unexamined \u2014 not fabricated.';
      else if (st.kind === 'unexamined')
        body =
          '<b>The oximetry lane did not run.</b> ' +
          st.n +
          ' session' +
          (st.n === 1 ? '' : 's') +
          ' carry no oximetry block at all, so ODI / T90 / SpO\u2082 are <b>unexamined</b> \u2014 not measured and found clean, and not fabricated.';
      else
        body =
          '<b>No usable oximetry this night.</b> Each session states its own refusal: ' +
          esc(_cpTokenList(st)) +
          (st.missing ? '; ' + st.missing + ' session' + (st.missing === 1 ? '' : 's') + ' carry no oximetry block at all' : '') +
          '. ODI / T90 / SpO\u2082 are <b>n/a</b> \u2014 not fabricated.';
      return '<div class="card">' + cardHead('Oximetry QC Lane', 'SA2 · self-gated peer of O2Ring', 'odi') + '<div class="qc-empty"><div class="qc-shield">🛡</div><div>' + body + '</div></div></div>';
    }
    var many = oxiLanes.length > 1,
      F = global.CpapFusion,
      cross = many && F ? F.cpapCrossMetrics(night) : null,
      pool = many && F ? F.poolSpo2(night.sessions) : null,
      nArt = pool ? pool.artifacts.v : oxiS.artifactCount,
      nLev = pool ? pool.levels.v : oxiS.levelChangeCount;
    /* A session with no measured pulse (`pulseLane: 'absent'`) had no pulse check, so an artifact count
       of 0 there is not "every desat had a valid pulse". */
    var nNoPulse = oxiLanes.filter(function (o) {
      return o.pulseLane === 'absent';
    }).length;
    var allNoPulse = nNoPulse === oxiLanes.length;
    var noPulseTxt = !nNoPulse
      ? ''
      : many && !allNoPulse
        ? 'The pulse check did not run in ' + nNoPulse + ' of ' + oxiLanes.length + ' sessions: no measured pulse.'
        : 'The pulse check did not run: no measured pulse. Only the fall rate was tested.';
    // A counted event with no measured pulse near it was not tested, although its session has a pulse.
    var nUntested = 0;
    oxiLanes.forEach(function (o) {
      if (o.pulseLane === 'absent') return;
      (o.events || []).forEach(function (ev) {
        if (!ev.artifact && ev.pulseValid === null) nUntested++;
      });
    });
    var tile = function (key, dec, nightVal) {
      var t = oxiNightVal(oxiLanes, key, dec, nightVal);
      return metricTile(key, t.val, t.sev, t.sub);
    };
    // A mean of percentages hides the poor session, so more than one session prints each coverage.
    var covOf = function (o) {
      return o.coverage == null ? '—' : Math.round(o.coverage * 100) + '%';
    };
    var cov = many ? oxiLanes.map(covOf).join(' / ') + ' coverage by session' : covOf(oxiS) + ' coverage';
    // One badge grades the list. A list of dashes only has no number to grade.
    var covId = (many ? oxiLanes : [oxiS]).some(function (o) {
      return o.coverage != null;
    })
      ? 'oxiCoverage'
      : null;
    return (
      '<div class="card">' +
      cardHead('Oximetry QC Lane', 'SA2 · ', 'odi', cov + (allNoPulse ? ' · no pulse check' : ' · self-gated'), covId) +
      '<div class="metric-grid">' +
      tile('odi', 2, cross && cross.odi) +
      tile('t90Pct', 2, cross && cross.t90) +
      tile('spo2Nadir', 0, pool && pool.nadir.v) +
      tile('spo2Mean', 1, pool && pool.mean.v) +
      // The median of a night does not come from the medians of its sessions.
      (many ? metricTile('pulseMedian', '—', '', 'no night median from ' + oxiLanes.length + ' session medians') : metricTile('pulseMedian', fnum(oxiS.pulseMedian))) +
      '</div>' +
      '<div class="qc-note">🛡 ' +
      (nArt > 0
        ? evBadge('artifactDips') +
          '<b>' +
          nArt +
          ' desaturation' +
          (nArt === 1 ? '' : 's') +
          ' self-gated as artifact</b> — coincident perfusion/pulse collapse or non-physiologic kinetics. Excluded from ODI and never emitted to the bus (the squeeze-artifact lesson).'
        : many && nArt == null
          ? 'No session states a count of artifacts.'
          : nNoPulse
            ? allNoPulse
              ? ''
              : 'No artifact in the sessions with a pulse. '
            : 'Self-gate active · no perfusion-collapse artifacts this night' + (nUntested ? '.' : ' — every counted desat had a valid pulse.')) +
      (noPulseTxt ? (nArt > 0 ? ' · ' : '') + noPulseTxt : '') +
      (nUntested ? ' · <b>' + nUntested + ' counted desaturation' + (nUntested === 1 ? '' : 's') + ' had no pulse check</b>: no measured pulse near the event.' : '') +
      /* DESAT-SIDES — a reader must see that the two-sides rule removed events; 0 prints nothing. */
      (nLev > 0 ? ' · ' + evBadge('levelChangeDips') + '<b>' + nLev + ' removed as a change of level</b> — SpO2 did not fall into the event and come back out of it.' : '') +
      '</div></div>'
    );
  }

  function crossCard(night) {
    var cross = global.CpapFusion ? global.CpapFusion.cpapCrossMetrics(night) : null;
    if (!cross) return '';
    function row(icon, title, body, tone) {
      var col = tone === 'ok' ? 'var(--green)' : tone === 'warn' ? 'var(--amber)' : tone === 'bad' ? 'var(--red)' : tone === 'none' ? 'inherit' : 'var(--blue)';
      return (
        '<div class="cross-row"><span class="cross-ic">' +
        icon +
        '</span><div>' +
        '<div class="cross-t" style="color:' +
        col +
        '">' +
        esc(title) +
        '</div>' +
        '<div class="cross-b">' +
        body +
        '</div></div></div>'
      );
    }
    var rows = '';
    if (cross.oximetryAvailable && cross.concordance) {
      rows += row(
        '🔗',
        'AHI ↔ ODI: ' + cross.concordance,
        /* ∅ Tern batch 215 (266 S1) — three graded numbers, no disc. Every number a reader sees
           carries the grade of the metric it belongs to, and these are the registry's own ids. */
        'Residual AHI <b>' +
          evBadge('residualAHI') +
          fband('residualAHI', cross.ahi, 1) +
          '/hr</b> vs ODI <b>' +
          evBadge('odi') +
          fband('odi', cross.odi, 1) +
          '/hr</b> — ' +
          esc(cross.concordanceNote) +
          '.',
        concordOk(cross.concordance) ? 'ok' : 'warn'
      );
    } else {
      rows += row('🔗', 'AHI ↔ ODI', esc(pairNote(cross)), 'blue');
    }
    if (cross.leakImpact === 'leak-ok') {
      /* This state is a share of the night up to 10 %. The limit of the machine is a leak of 24 L/min,
         and above it the machine can miss events. So a small share does not make the AHI trustworthy,
         and the row gives the share with no colour of approval. The export keeps its own sentence. */
      var leakShare = fband('largeLeakPct', cross.largeLeakPct, 1);
      if (cross.largeLeakPct > 0 && !(parseFloat(leakShare) > 0)) leakShare = 'less than 0.1';
      rows += row(
        '💨',
        'Leak and AHI',
        cross.largeLeakPct > 0
          ? 'Large leak in ' + evBadge('largeLeakPct') + leakShare + ' % of the time with a leak value. The machine can miss events in that time.'
          : evBadge('largeLeakPct') + 'No large leak on this night.',
        'none'
      );
    } else if (cross.leakImpact) {
      rows += row(
        '💨',
        'Leak ↔ AHI: ' + (cross.leakImpact === 'leak-confounded' ? 'treat the leak first' : 'watch the seal'),
        esc(cross.leakNote) + ' (large-leak ' + evBadge('largeLeakPct') + fband('largeLeakPct', cross.largeLeakPct, 1) + '% of therapy).',
        cross.leakImpact === 'leak-confounded' ? 'bad' : 'warn'
      );
    }
    return '<div class="card">' + cardHead('Cross-Metric Read', 'does the story hang together?', 'residualAHI') + rows + '</div>';
  }

  /* The counts of the pill are those of the file that is cut, and the pill names that file. A header with
     no record count gives no total, so the pill then shows no share. */
  var CP_CUT_FILE = { PLD: 'pressure file', BRP: 'flow file', SA2: 'oximeter file' };
  /* The export says that the AHI stands alone when no oximeter ran. With no AHI on the same night there is
     nothing to stand, so the page gives its own words (Tern, board #31137). */
  function pairNote(cross) {
    if (!cross.oximetryAvailable && cross.ahi == null) return 'This night has no AHI and no oximeter to compare.';
    return cross.concordanceNote || 'No oximeter this night.';
  }
  /* A night with no pressure channel states that under its mask-on time only, and the same fact leaves each pressure number out. */
  function pressureReason(nm) {
    return nm.pressureRangeReason || nm.usageReason || null;
  }
  function _cpCutPill(s) {
    if (!s.truncated) return '';
    var c = s.cutFile || s;
    var share = c.numRecords > c.recordsRead ? ' ' + c.recordsRead + '/' + c.numRecords : '';
    return ' <span class="pill pill-yellow">partial' + (CP_CUT_FILE[c.file] ? ' ' + CP_CUT_FILE[c.file] : '') + share + '</span>';
  }
  function sessionsCard(night) {
    var rows = (night.sessions || [])
      .map(function (s, i) {
        var gap = (night.offMaskGaps || []).filter(function (g) {
          return g.afterIdx === i;
        })[0];
        var trunc = _cpCutPill(s);
        var line =
          '<div class="sess-row">' +
          '<span class="sess-tag">S' +
          (i + 1) +
          '</span>' +
          '<span class="sess-clock">' +
          (D ? D.fmtClock(s.t0Ms) : '') +
          ' → ' +
          (D ? D.fmtClock(s.endMs) : '') +
          '</span>' +
          '<span class="sess-meta">' +
          // An absent span prints a dash, and a dash has no grade.
          (s.durMin != null && isFinite(s.durMin) ? evBadge('recordedHours') : '') +
          fnum(s.durMin, 0) +
          ' min · ' +
          /* ∅ Tern batch 215 (266 S3) — the row prints the node's own mask-on hours, which the
             registry grades, and carried no disc. The badge sits before the number it grades. */
          evBadge('usageHours') +
          fband('usageHours', s.usageHours, 2) +
          ' h · ' +
          (s.mode || '—') +
          '</span>' +
          '<span class="sess-ev">' +
          /* ∅ Shrike 1920 A1 — a session with no EVE lane prints the absent lane, never "0 events". */
          (s.nEvents == null ? 'no event lane' : evBadge('deviceEvents') + s.nEvents + ' events') +
          ' · ' +
          (s.oximetry && s.oximetry.available ? 'SpO₂ ✓' : 'no SpO₂') +
          trunc +
          '</span>' +
          '</div>';
        /* ∅ Tern batch 180 (189 A2) — THE ROW NAMES THE MASK-OFF MINUTES IT HOLDS. The row printed
           the wall minutes beside the mask-on hours, and only the gap BETWEEN two sessions ever
           said "off-mask". A session that ran four hours with the mask off for one of them read as
           four covered hours with a smaller number beside it, and no line named the stretch. The
           figure is the session's own, and the row stays silent when the session states none or
           when it measured nothing off. */
        if (s.maskOffMin) line += '<div class="sess-gap">⟂ mask off ' + evBadge('maskOffMin') + fnum(s.maskOffMin, 1) + ' min inside this session</div>';
        /* ∅ Tern batch 200 (256 F3) — AN OVERLAPPING PAIR HAS NO GAP. The DSP now nulls `gapMin`
           for a pair whose second session starts before the first one ends and states `overlapMin`
           beside it, so this line drew "off-mask gap — min" over a stretch that was double-counted.
           The two facts take two sentences, and a pair the DSP could not judge draws neither. */
        if (gap && gap.overlapMin != null)
          line += '<div class="sess-gap">⟂ overlaps the next session by ' + evBadge('sessionOverlapMin') + fnum(gap.overlapMin, 1) + ' min · ' + overlapText(night, gap) + '</div>';
        else if (gap && gap.gapMin != null) line += '<div class="sess-gap">⟂ off-mask gap ' + evBadge('offMaskGapMin') + fnum(gap.gapMin, 1) + ' min before next session</div>';
        return line;
      })
      .join('');
    return (
      '<div class="card">' +
      cardHead('Sessions', night.nSessions + ' tonight · one night, off-mask gaps preserved' + (night.repeatedSessions ? ' · a second copy of a session is left out' : ''), 'usageHours') +
      rows +
      '</div>'
    );
  }

  /* Ganglior event stream — what this node puts on the bus */
  function eventStream(night) {
    var ev = global.CpapFusion ? global.CpapFusion.cpapEvents(night) : [];
    if (!ev.length) return '<div class="card">' + cardHead('Ganglior Stream', 'events emitted to the bus') + '<div class="qc-note">No events emitted this night.</div></div>';
    var IMP = { apnea: 'var(--red)', hypopnea: 'var(--amber)', rera: 'var(--blue)', periodic_breathing: 'var(--purple)', desat: 'var(--teal)', large_leak: 'var(--text3)' };
    var rows = ev
      .slice(0, 60)
      .map(function (e) {
        var col = IMP[e.impulse] || 'var(--text3)';
        var metaBits = [];
        if (e.meta) {
          if (e.meta.class) metaBits.push(e.meta.class);
          // ∅ A stated span prints; an absent one (`null` from parseTAL) and the 0 of a marker pair
          // print nothing, because neither names a length this row can show.
          if (e.meta.durSec != null && e.meta.durSec > 0) metaBits.push(e.meta.durSec + 's');
          if (e.meta.depthPct) metaBits.push('−' + e.meta.depthPct + '%');
          // #23229 — the share is of the SESSION; an export written before it names it `pctNight`
          var llPct = e.meta.pctSession != null ? e.meta.pctSession : e.meta.pctNight;
          if (llPct != null) metaBits.push(llPct + '% of session');
        }
        return (
          '<div class="evt-row">' +
          '<span class="evt-t">' +
          esc(e.t) +
          '</span>' +
          '<span class="evt-imp" style="color:' +
          col +
          '">' +
          esc(e.impulse) +
          '</span>' +
          '<span class="evt-meta">' +
          esc(metaBits.join(' · ')) +
          '</span>' +
          '<span class="evt-conf">' +
          // fnum prints a dash for an absent number, and a dash has no grade.
          (e.conf != null && isFinite(e.conf) ? evBadge('eventConf') : '') +
          'conf ' +
          fnum(e.conf, 2) +
          ' · ' +
          (e.sqi != null && isFinite(e.sqi) ? evBadge('eventSqi') : '') +
          'sqi ' +
          fnum(e.sqi, 2) +
          '</span>' +
          '</div>'
        );
      })
      .join('');
    var more = ev.length > 60 ? '<div class="qc-note">+' + (ev.length - 60) + ' more…</div>' : '';
    return '<div class="card">' + cardHead('Ganglior Stream', ev.length + ' events · node-export currency') + rows + more + '</div>';
  }

  /* ════════════════════════════════════════════════════════════════════════
   MULTI-NIGHT LONGITUDINAL (OxyDex-style) — trends across loaded nights
   ════════════════════════════════════════════════════════════════════════ */
  var TREND_COL = { improving: 'var(--green)', declining: 'var(--red)', stable: 'var(--text3)', insufficient: 'var(--text4)', '—': 'var(--text4)' };
  function drawNightTrend(cv, nights, id, trendWord) {
    if (!cv || !global.CPAPCross) return;
    var def = global.CPAPCross.CPAP_DEFS[id];
    if (!def) return;
    /* §∅ board #8298. This sparkline plots by INDEX and takes its colour from the first and the last
       value, so under absence-last an undated night became the last value and set the colour. A night
       with no stamp has no place on a time axis at all, so it is left out here. The per-night table
       below keeps it, at the end of the list. */
    var chrono = nights
      .filter(function (nn) {
        return nn && typeof nn.t0Ms === 'number' && isFinite(nn.t0Ms);
      })
      .sort(_crByStamp('t0Ms'));
    var vals = chrono.map(def.get).map(function (v) {
      return v == null || !isFinite(v) ? null : v;
    });
    var pts = vals.filter(function (v) {
      return v != null;
    });
    var W = cv.clientWidth || 120,
      H = 34,
      ctx = _prep(cv, W, H);
    ctx.clearRect(0, 0, W, H);
    if (pts.length < 2) return;
    var mn = Math.min.apply(null, pts),
      mx = Math.max.apply(null, pts),
      rng = mx - mn || 1;
    var pad = 4,
      gw = W - pad * 2,
      gh = H - pad * 2,
      n = vals.length;
    /* CRR-8 — the line takes the colour of the trend word beside it. The first and the last night
       alone graded a line that the word calls stable. With no word the line is neutral. */
    var tok = /^var\((--[\w-]+)\)$/.exec(TREND_COL[trendWord] || '');
    var col = (tok && _css(tok[1])) || { improving: '#3fb950', declining: '#f85149' }[trendWord] || '#7d8590';
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.6;
    /* ∅ A LINE ACROSS AN ABSENT NIGHT ASSERTS A CONTINUITY NOBODY MEASURED. The loop skipped a null
       with `continue`, so the next `lineTo` joined the two measured nights either side of it: three
       nights reading 12, null, 20 drew ONE stroke from x 4 to x 116, straight through the absent
       night's slot at x 60, with no break and no mark. The stroke now ENDS at a null and a new one
       begins after it, and the absent slot carries a faint tick, so the gap is a drawn fact. A
       measured night left alone between two absent ones would stroke nothing, so it keeps a dot.
       Tern batch 130 F3. */
    var gapCol = 'rgba(125,133,144,.38)';
    var segLen = 0,
      segX = 0,
      segY = 0;
    ctx.beginPath();
    var started = false;
    for (var i = 0; i < n; i++) {
      var xi = pad + (n === 1 ? gw / 2 : (gw * i) / (n - 1));
      if (vals[i] == null) {
        if (started) {
          ctx.stroke();
          if (segLen === 1) {
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(segX, segY, 1.6, 0, 7);
            ctx.fill();
          }
          ctx.beginPath();
          started = false;
          segLen = 0;
        }
        ctx.fillStyle = gapCol;
        ctx.fillRect(xi - 0.5, pad, 1, gh);
        continue;
      }
      var x = xi;
      var y = pad + gh - ((vals[i] - mn) / rng) * gh;
      segLen++;
      segX = x;
      segY = y;
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    if (started && segLen === 1) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(segX, segY, 1.6, 0, 7);
      ctx.fill();
    }
    // last-point dot
    var li = lastIdx(vals);
    if (li >= 0) {
      var lx = pad + (n === 1 ? gw / 2 : (gw * li) / (n - 1)),
        ly = pad + gh - ((vals[li] - mn) / rng) * gh;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx, ly, 2.4, 0, 7);
      ctx.fill();
    }
  }
  function lastIdx(arr) {
    for (var i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return i;
    return -1;
  }

  /* The same resolution `cpapdex-dsp.js buildLongitudinal` and `cpapdex-cross.js` use, so a
   history row never disagrees with the percentage above it. A real night's usage is its POOLED
   MASK-ON figure, null when a session went unmeasured. A back-compat `{therapyHours}` stub holds
   no metrics block, and its figure comes from `buildSession`, where `durMin` is mask-on already.
   `night.therapyHours` on a real night sums WALL spans, so it is the recording envelope and
   belongs under a recording label only. */
  function nightUsageH(n) {
    if (!n) return null;
    if (n.metrics) return n.metrics.usageHours != null ? n.metrics.usageHours : null;
    /* ∅ CQX-1 F2 — `buildNight` states which quantity `therapyHours` sums, and anything but
       mask-on leaves this reader. A stub states no basis and keeps the reading the note above
       defends. */
    if (n.therapyHoursBasis && n.therapyHoursBasis !== 'mask-on') return null;
    return n.therapyHours != null ? n.therapyHours : null;
  }

  /* ∅ The tile subtitle carries the population the percentage scored, and names the node's
   own reason when it scored nothing. A bare "≥4 h nights" over a window holding unmeasured
   nights reads as though every loaded night had counted. */
  function futureSub(lng) {
    return lng.futureNights ? ' · ' + lng.futureNights + (lng.futureNights === 1 ? ' night' : ' nights') + ' dated in the future left out' : '';
  }
  function complianceSub(lng) {
    if (lng.compliancePct == null) return (lng.complianceReason || 'not scored') + futureSub(lng);
    var sub = '≥4 h on ' + lng.complianceQualifyingNights + ' of ' + lng.complianceNights + ' scored nights';
    if (lng.complianceCalendarNights != null) sub += ' · ' + lng.complianceRecordedNights + ' recorded of ' + lng.complianceCalendarNights + ' calendar nights';
    return sub + futureSub(lng);
  }
  /* CPAP-L2 — NOT GREEN OVER A MONTH THAT IS MOSTLY MISSING. Three good nights in 30 days read a green
     100 %. Under 70 % of the calendar nights recorded, the share cannot support the 70 % line it is
     coloured by, so green falls to amber and the sub-line carries the counts. */
  function complianceSev(lng) {
    var c = bandOf('compliancePct', lng.compliancePct);
    var thin = lng.complianceCalendarNights != null && lng.complianceRecordedNights < 0.7 * lng.complianceCalendarNights;
    return c === 'ok' && thin ? 'warn' : c;
  }

  /* ∅ The tile names the nights the slope fitted and the calendar span they cover, because a slope
   per calendar night over 7 nights four days apart is not the claim "7d" makes. It names the node's
   own reason when the fit refused. Row `2026-11-25-cpap-usage-slope-counts-nights-by-ordinal`. */
  function usageTrendSub(lng) {
    if (lng.usageTrend7d == null) return lng.usageTrend7dReason || 'not fitted';
    var n = lng.usageTrend7dNights,
      span = lng.usageTrend7dSpanDays;
    return n + (n === 1 ? ' night' : ' nights') + (span != null ? ' over ' + span + (span === 1 ? ' calendar night' : ' calendar nights') : '');
  }

  /* ∅ Tern batch 180 (219 T1) — THE TILE NAMES THE BASIS OF THE MEAN. A residual-AHI mean is a
   mean of RATES, and the node now weighs each night by its mask-on hours, so the number on this
   tile is the pooled events over the pooled hours. A reader cannot tell that from the figure alone,
   and the two bases differ by a factor on any month holding one short night. The sub also names the
   nights the node could not weigh, and it carries the node's own reason when no night of the window
   stated its mask-on hours. */
  function ahiTrendSub(a) {
    if (a.mean == null) return a.meanReason || 'not scored';
    var sub = 'over ' + fnum(a.weightHours, 1) + ' mask-on hours';
    var k = a.nAbsentWeight;
    return k ? sub + ' · ' + k + (k === 1 ? ' night unweighed' : ' nights unweighed') : sub;
  }

  function renderHistory(nights, nowMs) {
    if (!nights || nights.length < 2 || !D.buildLongitudinal) return '';
    var lng = D.buildLongitudinal(nights, nowMs);
    var cn = lng.crossNight;
    // headline KPIs
    var ut = lng.usageTrend7d,
      utCls = ut > 0 ? 'good' : ut < 0 ? 'bad' : 'neutral';
    var kpis =
      '' +
      '<div class="kpi neutral"><div class="kpi-val neutral">' +
      evBadge('nights') +
      nights.length +
      '</div><div class="kpi-label">Nights</div></div>' +
      kpiTile('compliancePct', fband('compliancePct', lng.compliancePct, 0) + '<span class="kpi-u">%</span>', complianceSev(lng), complianceSub(lng)) +
      '<div class="kpi ' +
      utCls +
      '"><div class="kpi-val ' +
      (utCls === 'good' ? 'ok' : utCls === 'bad' ? 'bad' : 'neutral') +
      '">' +
      evBadge('usageHours') +
      (ut > 0 ? '+' : '') +
      fnum(ut, 2) +
      '<span class="kpi-u">h/night</span></div><div class="kpi-label">' +
      'Usage trend (7d)' +
      '</div><div class="kpi-sub">' +
      esc(usageTrendSub(lng)) +
      '</div></div>' +
      (lng.ahiTrend30d
        ? '<div class="kpi"><div class="kpi-val neutral">' +
          evBadge('residualAHI') +
          fband('residualAHI', lng.ahiTrend30d.mean, 1) +
          '<span class="kpi-u">±' +
          fnum(lng.ahiTrend30d.sd, 1) +
          '</span></div><div class="kpi-label">' +
          'AHI ' +
          lng.ahiTrend30d.n +
          '-night' +
          '</div><div class="kpi-sub">' +
          esc(ahiTrendSub(lng.ahiTrend30d)) +
          '</div></div>'
        : '');
    // trend rows from the cross-night block
    var trendRows = '';
    if (cn && cn.metrics) {
      Object.keys(cn.metrics).forEach(function (id) {
        var M = cn.metrics[id];
        if (!M || M.n < 2) return;
        var tl = M.trend ? M.trend.label : '—';
        trendRows +=
          '<div class="trend-row">' +
          '<span class="trend-name">' +
          esc(M.label) +
          evBadge(id) +
          '</span>' +
          '<span class="trend-mean">' +
          fnum(M.central && M.central.mean, 2) +
          ' <span class="trend-u">' +
          esc(M.unit || '') +
          '</span></span>' +
          '<span class="trend-lbl" style="color:' +
          (TREND_COL[tl] || 'var(--text3)') +
          '">' +
          esc(tl) +
          '</span>' +
          '<canvas class="chart trend-spark" data-trend="' +
          id +
          '" data-trend-word="' +
          esc(tl) +
          '" style="width:120px;height:34px"></canvas>' +
          '</div>';
      });
    }
    // FOLLOWUPS-III §1 — device-SETTING change banner. crossNight (above) trends OUTCOMES; a delivered-
    // pressure SETTING step (e.g. EPAP-min lowered) is flagged by pressureChangePoints (FOLLOWUPS-II §P8),
    // not the trend metrics. Surface it so a mid-series device change is visible, not silently smoothed.
    // Each before/after value carries its metric's evidence badge (COVERAGE MANDATE — every surfaced
    // number is badged). Export-inert (render only): consumers already read cn.pressureChangePoints.
    var settingsBanner = '';
    if (cn && cn.pressureChangePoints && cn.pressureChangePoints.length) {
      settingsBanner =
        '<div class="pcp-block" style="margin:10px 0 4px;padding:8px 12px;border-left:3px solid var(--amber);background:var(--surface2);border-radius:6px">' +
        cn.pressureChangePoints
          .map(function (c) {
            var lbl = REG && REG.REGISTRY[c.metric] ? REG.REGISTRY[c.metric].label : c.metric;
            return (
              '<div style="font-size:13px;color:var(--text2);line-height:1.7">⚙ <b style="color:var(--text)">Delivered pressure stepped</b> · ' +
              evBadge(c.metric) +
              esc(lbl) +
              ' ' +
              fnum(c.before, 1) +
              '&rarr;' +
              fnum(c.after, 1) +
              ' cmH₂O · ' +
              esc(D ? D.fmtDate(c.tMs) : c.dateUTC || '') +
              '</div>'
            );
          })
          .join('') +
        '</div>';
    }
    // per-night table (newest first)
    var rows = nights
      .slice()
      .sort(_crByStamp('t0Ms', true))
      .map(function (n) {
        var nm = n.metrics || {};
        return (
          '<div class="sess-row">' +
          '<span class="sess-clock">' +
          (D ? D.fmtDate(n.t0Ms) : '') +
          '</span>' +
          '<span class="sess-meta">' +
          /* The rows sit under a compliance percentage the DSP scores on MASK-ON hours, so each
             row states the same quantity. A night that measured none says so. */
          /* ∅ Tern batch 215 (266 S2) — the row prints three graded values and carried no disc. The
             badge goes on the value, never on the header, because the header grades nothing. */
          evBadge('usageHours') +
          (nightUsageH(n) != null ? fnum(nightUsageH(n), 1) + ' h' : '—' + (nm.usageReason ? ' ' + _cpReason(nm.usageReason) : '')) +
          ' · ' +
          n.nSessions +
          ' session' +
          (n.nSessions === 1 ? '' : 's') +
          '</span>' +
          '<span class="sess-ev">' +
          evBadge('residualAHI') +
          'AHI ' +
          fband('residualAHI', nm.residualAHI, 1) +
          /* ∅ Tern batch 200 (236 S1) — the row states the sessions this night could not measure a
             mask-on hour for, the same clause the tile carries. The rate is pooled over the measured
             ones only, so the count is the coverage of the number beside it. */
          _cpUnmeasuredClause(n) +
          (nm.residualAHI != null ? _cpOffMask(nm, ' \u00b7 ') : '') +
          /* ∅ The sign was glued to `fnum`'s em dash, so an unmeasured leak printed `leak —%` — a
             unit over no value. The session row above already keeps the sign inside the measured
             arm, and this row now matches it. Tern batch 130 F4. */
          ' · ' +
          evBadge('largeLeakPct') +
          'leak ' +
          /* ∅ CLH-1 F1 — the span the share divided over, which the row carried for no other
             value on it. A row states the exposure beside every rate it prints. */
          (nm.largeLeakPct == null ? '—' : fband('largeLeakPct', nm.largeLeakPct, 0) + '%' + (nm.leakMaskOnHours != null ? ' of ' + fnum(nm.leakMaskOnHours, 1) + ' h' : '')) +
          ' · ' +
          ((n.sessions || []).some(function (s) {
            return s.oximetry && s.oximetry.available;
          })
            ? 'SpO₂ ✓'
            : 'no SpO₂') +
          '</span>' +
          '</div>'
        );
      })
      .join('');
    return (
      '<div class="card">' +
      cardHead('Longitudinal', nights.length + ' nights · robust night-to-night trends (Mann–Kendall + bootstrap)') +
      '<div class="kpi-grid">' +
      kpis +
      '</div>' +
      (trendRows ? '<div class="trend-block">' + trendRows + '</div>' : '') +
      settingsBanner +
      '<div class="sess-list">' +
      rows +
      '</div>' +
      '</div>'
    );
  }

  /* ════════════════════════════════════════════════════════════════════════
   ASSEMBLY + HYDRATION
   ════════════════════════════════════════════════════════════════════════ */
  /* ∅ ONE SENTENCE PER REFUSAL. `oximetryLane` has three ways to decline, and only the first of them
     means the AirSense wrote no oximetry lane. The card used to say that about all three. An unknown
     token prints itself rather than being folded into a sentence it does not support. */
  var SA2_OXI_REFUSAL = {
    'no-spo2-channel': 'fills the gap — this night\u2019s device file carries no SpO\u2082 channel, so the AirSense wrote no oximetry lane',
    'oximeter-not-connected': 'fills the gap — the on-device SA2 lane is present and not one sample is valid, so no oximeter was connected to it',
    'low-coverage': 'fills the gap — the on-device SA2 lane fell under its coverage floor, so its own oximetry is not rateable',
    'lane-refused-without-a-reason': 'fills the gap — the on-device SA2 lane published no oximetry and named no reason'
  };
  function sa2RefusalNote(reasons) {
    if (!reasons || !reasons.length) return 'fills the gap — this night carries no on-device SA2 oximetry lane to compare against';
    if (reasons.length === 1) return SA2_OXI_REFUSAL[reasons[0]] || 'fills the gap — the on-device SA2 lane refused its oximetry: ' + reasons[0];
    return 'fills the gap — the sessions of this night refused their on-device SA2 oximetry for different reasons (' + reasons.join(', ') + ')';
  }

  /* A borrowed record whose values are not used: which record, how far away in time, and why. */
  function _cpMinWords(min) {
    var m = Math.abs(min);
    return m >= 90 ? fnum(m / 60, 1) + ' h' : fnum(m, 0) + ' min';
  }
  function peerRefusedNote(p) {
    var D = global.CpapDsp,
      start = p.peerStartMs != null && D ? ' of ' + D.fmtDateTime(p.peerStartMs) : '';
    var where =
      p.gapMin != null
        ? p.gapMin === 0
          ? 'touches this night and shares no time with it'
          : p.gapMin > 0
            ? 'starts ' + _cpMinWords(p.gapMin) + ' after this night ends'
            : 'ends ' + _cpMinWords(p.gapMin) + ' before this night starts'
        : p.startOffsetMin == null
          ? 'has no measured place against this night'
          : p.startOffsetMin === 0
            ? 'starts with this night'
            : 'starts ' + _cpMinWords(p.startOffsetMin) + (p.startOffsetMin > 0 ? ' after' : ' before') + ' this night starts';
    var why = p.overlapPct == null ? 'The time that both records share is not measured' : evBadge('peerOverlap') + 'It covers ' + p.overlapPct + '% of this night, and the limit is 10%';
    return '<div class="xn-note">Not used: the ' + esc(p.source) + ' record' + esc(start) + ' ' + where + '. ' + why + ', so none of its values is shown.</div>';
  }

  function crossNodeCard(night) {
    var CN = global.CpapCoimport;
    if (!CN) return '';
    var cn = CN.crossNode(night);
    if (!cn) return '';
    var oxi = cn.oximetry,
      aut = cn.autonomic;
    var body = '';

    if (oxi && oxi.valuesReason)
      body += '<div class="xn-block"><div class="xn-src" style="color:#58A6FF">⊕ Borrowed oximetry · OxyDex<span class="xn-ov">not used</span></div>' + peerRefusedNote(oxi) + '</div>';
    else if (oxi) {
      var nativeNote = oxi.nativeAvailable ? 'corroborates the on-device SA2 lane' : sa2RefusalNote(oxi.nativeReasons);
      body +=
        '<div class="xn-block"><div class="xn-src" style="color:#58A6FF">⊕ Borrowed oximetry · OxyDex' +
        '<span class="xn-ov">' +
        (oxi.overlapPct != null ? evBadge('peerOverlap') + oxi.overlapPct + '% overlap' : 'paired') +
        '</span></div>' +
        '<div class="xn-note">' +
        nativeNote +
        '.</div>' +
        '<div class="metric-grid" style="margin-top:8px">' +
        (oxi.odi == null && oxi.odi4 != null
          ? metricTile('odi4', fnum(oxi.odi4, 2), 'neutral', '4 % falls, no band')
          : metricTile('odi', fband('odi', oxi.odi, 2), bandOf('odi', oxi.odi), oxi.odiBasis || 'external')) +
        metricTile('t90Pct', fband('t90Pct', oxi.t90, 2), bandOf('t90Pct', oxi.t90), 'OxyDex') +
        metricTile('spo2Nadir', fband('spo2Nadir', oxi.nadir, 0), bandOf('spo2Nadir', oxi.nadir), 'OxyDex') +
        metricTile('spo2Mean', fband('spo2Mean', oxi.mean, 1), bandOf('spo2Mean', oxi.mean), 'OxyDex') +
        '</div>';
      if (cn.concordance)
        body +=
          '<div class="xn-conc xn-' +
          (concordOk(cn.concordance) ? 'ok' : 'warn') +
          '">🔗 AHI ' +
          evBadge('residualAHI') +
          fnum(cn.ahi, 1) +
          ' ↔ external ODI ' +
          evBadge('odi') +
          fband('odi', oxi.odi, 1) +
          ': <b>' +
          esc(cn.concordance) +
          '</b> — ' +
          esc(cn.concordanceNote) +
          '.</div>';
      else if (cn.concordanceNote) body += '<div class="xn-note">No AHI ↔ ODI verdict: ' + esc(cn.concordanceNote) + '.</div>';
      body += '</div>';
    }

    if (aut && aut.valuesReason)
      body += '<div class="xn-block"><div class="xn-src" style="color:#FF6B7A">⊕ Autonomic corroboration · ECGDex<span class="xn-ov">not used</span></div>' + peerRefusedNote(aut) + '</div>';
    else if (aut) {
      body +=
        '<div class="xn-block"><div class="xn-src" style="color:#FF6B7A">⊕ Autonomic corroboration · ECGDex' +
        '<span class="xn-ov">' +
        (aut.overlapPct != null ? evBadge('peerOverlap') + aut.overlapPct + '% overlap' : 'paired') +
        '</span></div>';
      /* A surge with no readable time is in no window, so the match count cannot hold it. When none has
         a time, `surges` is null and the reason below already states the count. */
      var untimedNote =
        aut.surgesUntimed && aut.surges != null
          ? ' ' +
            aut.surgesUntimed +
            ' more autonomic surge' +
            (aut.surgesUntimed === 1 ? '' : 's') +
            ' had no readable time, so this match leaves ' +
            (aut.surgesUntimed === 1 ? 'it' : 'them') +
            ' out.'
          : '';
      if (aut.corroboratedPct != null)
        body +=
          '<div class="xn-note">' +
          evBadge('apneaSurgeMatch') +
          '<b style="color:var(--text2)">' +
          aut.corroboratedPct +
          '%</b> of ' +
          aut.apneasInWindow +
          ' scored apneas had a matching ECG autonomic surge within the shared ±gate (' +
          aut.matched +
          '/' +
          aut.apneasInWindow +
          ').' +
          (aut.matchedExpected != null ? ' Chance alone gives ' + fnum(aut.matchedExpected, 1) + ' (p = ' + fnum(aut.matchedP, 3) + ').' : '') +
          (aut.apneasUnplaced ? ' ' + aut.apneasUnplaced + ' more had no time, so this share leaves them out.' : '') +
          untimedNote +
          '</div>';
      else if (aut.corroborationAsserted === false)
        body +=
          '<div class="xn-note">' +
          evBadge('apneaSurgeMatch') +
          'Corroboration <b style="color:var(--text2)">not asserted</b>: ' +
          aut.matched +
          ' of ' +
          aut.apneasInWindow +
          ' scored apneas had a matching ECG autonomic surge' +
          (aut.matchedExpected != null ? '. Chance alone gives ' + fnum(aut.matchedExpected, 1) + ' (p = ' + fnum(aut.matchedP, 3) + ')' : '') +
          '. ' +
          esc(aut.corroboratedPctReason.charAt(0).toUpperCase() + aut.corroboratedPctReason.slice(1)) +
          '.' +
          untimedNote +
          '</div>';
      else if (aut.corroboratedPctReason) body += '<div class="xn-note">No corroboration share: ' + esc(aut.corroboratedPctReason) + '.</div>';
      body +=
        '<div class="metric-grid" style="margin-top:8px">' +
        '<div class="metric"><div class="m-val">' +
        evBadge('cvhrIndex') +
        fnum(aut.cvhrIndex, 1) +
        '</div><div class="m-label">CVHR Index <span class="xn-tag">ECG</span></div><div class="m-sub">' +
        (aut.cvhrIndex != null
          ? 'cyclic-variation, not an apnea count' +
            (aut.cvhrHours != null ? ' · over ' + fnum(aut.cvhrHours, aut.cvhrHours < 1 ? 2 : 1) + ' h in use' : '') +
            (aut.cvhrEventsOnCorrected > 0 ? ' · ' + aut.cvhrEventsOnCorrected + (aut.cvhrEvents != null ? ' of ' + aut.cvhrEvents : '') + ' events mainly on corrected beats' : '')
          : aut.cvhrReason
            ? esc('withheld: ' + aut.cvhrReason)
            : 'withheld, and the export named no reason') +
        '</div></div>' +
        /* The "ECG est. AHI · independent estimate" tile that stood here is REMOVED (§10). It was the
           worst placement of the retired proxy in the whole suite: a CVHR index relabelled as an AHI,
           captioned "independent estimate", sitting directly beside CPAPDex's DEVICE-SCORED AHI — two
           numbers in the same units inviting a comparison, one of which does not measure the quantity
           it names (r = −0.151 against the very number next to it). */
        '<div class="metric"><div class="m-val">' +
        evBadge('respRateSd') +
        fnum(aut.respRateSd, 2) +
        '</div><div class="m-label">Resp-rate SD <span class="xn-tag">ECG</span></div><div class="m-sub">' +
        (aut.respRateSd != null ? 'ventilation instability' : aut.respRateReason ? esc('withheld: ' + aut.respRateReason) : 'withheld, and the export named no reason') +
        '</div></div>' +
        '<div class="metric"><div class="m-val">' +
        evBadge('rmssd') +
        fnum(aut.rmssd, 0) +
        '</div><div class="m-label">RMSSD <span class="xn-tag">ECG</span></div><div class="m-sub">real RR-based HRV</div></div>' +
        (aut.plvDrop != null
          ? '<div class="metric"><div class="m-val">' +
            evBadge('plvDrop') +
            fnum(aut.plvDrop, 2) +
            '</div><div class="m-label">Coupling drop <span class="xn-tag">ECG</span></div><div class="m-sub">cardioresp phase-lock loss in surges</div></div>'
          : '') +
        '</div></div>';
    }
    return '<div class="card">' + cardHead('Cross-Node Corroboration', 'optional peer exports · source-attributed, not re-emitted') + body + '</div>';
  }

  /* Primary hero — headline therapy-control read for the latest night, mirroring the
   suite's readiness-hero (ans-design.css). Residual AHI is the headline number. */
  /* CRR-8 — the chip prints two graded numbers, so it takes the worse of their two bands. */
  function _cpWorseBand(a, b) {
    var order = ['ok', 'neutral', 'warn', 'bad'];
    return order[Math.max(order.indexOf(a), order.indexOf(b), 0)];
  }
  /* The leak decides what a low event count is worth: the machine misses events in a large leak
     (Tern #29240). `within` is the good or the middle band, `large` is the worst one, `none` has no
     figure, and `impossible` has a figure outside its range. */
  function _cpLeakState(m) {
    var b = bandOf('largeLeakPct', m.largeLeakPct);
    if (b === 'ok' || b === 'warn') return 'within';
    if (b === 'bad') return 'large';
    return typeof m.largeLeakPct === 'number' && isFinite(m.largeLeakPct) ? 'impossible' : 'none';
  }
  /* The sentence that a middle or a high count takes when its leak leaves the count open. */
  function _cpLeakTail(m, state) {
    if (state === 'within') return '';
    var why = state === 'large' ? 'Large leak is ' + fband('largeLeakPct', m.largeLeakPct, 1) + '% of the time' : state === 'none' ? 'This night has no leak figure' : 'The leak figure cannot exist';
    return ' ' + why + ', so the true count can be higher.';
  }
  function heroCard(night) {
    if (!night) return '';
    var nm = night.metrics || {};
    var ahi = nm.residualAHI;
    var cross = global.CpapFusion ? global.CpapFusion.cpapCrossMetrics(night) : null;
    var ahiBand = bandOf('residualAHI', ahi),
      ahiText = REG && REG.ahiWord ? REG.ahiWord(ahi) : null;
    var color, tier, note;
    // The three control words come from the limits for adults, and each of the three says so.
    var adults = ' The limits are for adults.';
    var leak = _cpLeakState(nm);
    if (ahi == null || !isFinite(ahi)) {
      color = 'neutral';
      tier = 'AHI unavailable';
      /* The reason is the node's own. 14 events outside the mask-on runs read "No device-scored
         events parsed" here, beside a line that counted the 14. */
      note = nm.residualAHIReason ? 'No residual AHI: ' + _cpReason(nm.residualAHIReason) + '.' : 'No device-scored events parsed for this night.';
    } else if (ahiBand === 'neutral') {
      /* A VALUE THAT CANNOT EXIST HAS NO TIER (Tern #22130). `bandOf` gives no band outside the range of the
         value, and the last `else` below read that as "Poorly controlled". This arm sits above the 4 h
         floor, because no span of use makes the value possible. */
      color = 'neutral';
      tier = 'AHI out of range';
      note = 'Residual AHI reads ' + fband('residualAHI', ahi, 1) + '/hr. An event index has 0 to 360 events in each hour, so this value cannot exist and no control tier is scored for it.';
    } else if (nm.usageHours == null || nm.usageHours < 4) {
      /* ∅ Tern batch 180 (189 A1 = 219 S1) — A TIER IS A VERDICT ON THE THERAPY, AND TEN MINUTES OF
         MASK-ON TIME DO NOT CARRY ONE. Four events over 10 min read "Poorly controlled", and the
         same four events over 8 h read "Well-controlled": the headline word came from a rate with
         no exposure beside it. The number stays, because reduced coverage annotates (the owner's
         2026-09-17 ruling), and the hero withholds the TIER below the same 4 h adherence floor this
         card already applies to usage. The span travels in the note, so a reader sees why. */
      color = 'neutral';
      tier = 'Control not scored';
      /* ∅ CLH-1 F2 — the rate's own denominator leads the note, and the mask-on span follows it,
         because the 4 h floor above tests the mask-on span and the rate divides by the scored one.
         One number stood for both facts before this. */
      var heroSpan = _cpScoredSpan(nm);
      note =
        'Residual AHI reads ' +
        fband('residualAHI', ahi, 1) +
        '/hr over ' +
        (heroSpan == null ? 'a span this night never stated' : fnum(heroSpan.h, 2) + heroSpan.word) +
        '. The night states ' +
        (nm.usageHours == null ? 'no mask-on time' : fband('usageHours', nm.usageHours, 2) + ' h of mask-on time') +
        ', below the 4 h adherence floor this card applies, so no control tier is scored for it.';
    } else if (ahiBand === 'ok') {
      var ahiTxt = 'Residual AHI ' + fband('residualAHI', ahi, 1) + '/hr';
      if (leak === 'within') {
        color = 'good';
        tier = 'Well-controlled';
        note = ahiTxt + ', large leak ' + fband('largeLeakPct', nm.largeLeakPct, 1) + '%. The machine counted few events.' + adults;
      } else if (leak === 'large') {
        color = 'warn';
        tier = 'Control not certain';
        note =
          ahiTxt +
          ', but large leak is ' +
          fband('largeLeakPct', nm.largeLeakPct, 1) +
          '% of the time. The machine can miss events in a large leak, so a low count does not show control. Check the mask first.';
      } else {
        color = 'neutral';
        tier = 'Leak not measured';
        note = ahiTxt + '. The machine counted few events. ' + (leak === 'none' ? 'This night has no leak figure' : 'The leak figure cannot exist') + ', so nothing shows if the count is complete.';
      }
    } else if (ahiBand === 'warn') {
      color = 'warn';
      tier = 'Borderline control';
      note = 'Residual AHI: ' + ahiText + '. Review mask fit, pressure and leak before escalating.' + adults + _cpLeakTail(nm, leak);
    } else {
      color = 'bad';
      tier = 'Poorly controlled';
      note = 'Residual AHI: ' + ahiText + '. Therapy is not controlling events; a pressure/fit review is warranted.' + adults + _cpLeakTail(nm, leak);
    }
    if (ahi != null && isFinite(ahi)) note += _cpOffMask(nm, ' The device also scored ') + (_cpOffMask(nm, '') ? '.' : '');
    var css = color === 'good' ? 'var(--status-ok)' : color === 'warn' ? 'var(--status-caution)' : color === 'bad' ? 'var(--status-concern)' : 'var(--blue)';

    var subs = '';
    var sub = function (val, unitTxt, label, id, sevCls) {
      if (val == null || !isFinite(val)) return;
      subs +=
        '<div class="readiness-subscore">' +
        evBadge(id) +
        '<div class="rs-val ' +
        sevCls +
        '">' +
        fband(id, val, val >= 100 ? 0 : 1) +
        unitTxt +
        '</div>' +
        '<div class="rs-label">' +
        esc(label) +
        '</div></div>';
    };
    /* §∅ — a refused usage buys no Usage subscore and no adherence verdict: both would
       grade the recording envelope under a label the registry defines as mask-on hours. */
    if (!nm.usageReason) sub(nm.usageHours, ' h', 'Usage', 'usageHours', bandOf('usageHours', nm.usageHours));
    sub(nm.largeLeakPct, '%', 'Large Leak', 'largeLeakPct', bandOf('largeLeakPct', nm.largeLeakPct));
    sub(nm.medianPressure, '', 'Med. Pressure', 'medianPressure', 'neutral');
    if (cross && cross.oximetryAvailable && cross.odi != null) sub(cross.odi, '/h', 'ODI', 'odi', bandOf('odi', cross.odi));
    else sub(nm.centralIndex, '/h', 'Central', 'centralIndex', bandOf('centralIndex', nm.centralIndex));

    var chips = '';
    if (nm.usageReason) {
      chips += '<div class="readiness-zone-chip warn">\u26a0 usage unmeasured \u00b7 ' + esc(_cpReason(nm.usageReason)) + '</div>';
      /* The CMS 4 h line scores MASK-ON hours. An absent mask-on figure buys no verdict at all
         (§∅), so the chip stays away rather than grading the recording envelope. */
    } else if (nm.usageHours != null) {
      var compOk = nm.usageHours >= 4;
      chips += '<div class="readiness-zone-chip ' + (compOk ? 'ok' : 'warn') + '">' + (compOk ? '✓ ≥4 h compliant' : '⚠ under 4 h') + '</div>';
    }
    if (nm.periodicBreathingPct != null) {
      var pbC = bandOf('periodicBreathingPct', nm.periodicBreathingPct);
      chips += '<div class="readiness-zone-chip ' + pbC + '">' + evBadge('periodicBreathingPct') + 'Periodic breathing ' + fband('periodicBreathingPct', nm.periodicBreathingPct, 1) + '%</div>';
    }
    if (nm.obstructiveIndex != null && nm.centralIndex != null)
      chips +=
        '<div class="readiness-zone-chip ' +
        _cpWorseBand(bandOf('obstructiveIndex', nm.obstructiveIndex), bandOf('centralIndex', nm.centralIndex)) +
        '">' +
        evBadge('obstructiveIndex') +
        'OA ' +
        fband('obstructiveIndex', nm.obstructiveIndex, 1) +
        ' · ' +
        evBadge('centralIndex') +
        'CA ' +
        fband('centralIndex', nm.centralIndex, 1) +
        '/h</div>';

    return (
      '<div id="heroTop"><div class="readiness-hero" style="--readiness-color:' +
      css +
      '">' +
      '<div class="readiness-hero-label">Therapy Control · Last Night</div>' +
      (D
        ? '<div class="readiness-date-badge">' +
          esc(D.fmtDate(night.t0Ms)) +
          ' · ' +
          (night.therapyHours == null ? '' : evBadge('recordedHours')) +
          fnum(night.therapyHours, 1) +
          ' h recorded · ' +
          night.nSessions +
          ' session' +
          (night.nSessions === 1 ? '' : 's') +
          '</div>'
        : '') +
      '<div class="readiness-score" style="color:' +
      css +
      '">' +
      fband('residualAHI', ahi, 1) +
      '</div>' +
      '<div class="readiness-tier">' +
      esc(tier) +
      ' · residual AHI/hr</div>' +
      (subs ? '<div class="readiness-scores-grid">' + subs + '</div>' : '') +
      '<div class="readiness-note">' +
      esc(note) +
      '</div>' +
      (chips ? '<div class="readiness-zones">' + chips + '</div>' : '') +
      // DEEP-AUDIT §21 — the hero (residual AHI, the headline clinical number of this node) was
      // unbadged while every subscore beneath it was badged. Registry: `measured`.
      '<span class="ev-corner">' +
      evBadge('residualAHI') +
      '</span>' +
      '</div></div>'
    );
  }

  /* THE SHARED SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7). The slab lives in
     `sq-table.js`, which CPAPDex.src.html loads before this module. `lineChart` is a NAMED REFUSAL:
     one clock reaches this node, so there is no rate profile to draw. */
  var _sqUi = null;
  function sensorCard(night) {
    var h;
    try {
      if (typeof SQTable === 'undefined') throw new Error('sq-table.js is absent from this page, so the signal-quality table cannot be drawn');
      if (!_sqUi)
        _sqUi = SQTable.makeTable({
          badge: evBadge,
          lineChart: function () {
            throw new Error('CPAPDex wires no drift panel: one clock reaches this node and no rate profile');
          },
          colors: {}
        });
      var sq = global.CpapDsp.signalQuality(night);
      h = _sqUi.sqTable(sq, sq ? null : global.CpapDsp.SQ_NO_CENSUS);
    } catch (e) {
      // ∅ a table that cannot be drawn says so; it never leaves a silent hole above the results
      h = '<div class="q-note">Signal-quality table error: ' + esc((e && e.message) || String(e)) + '</div>';
    }
    return '<div class="card" id="sensorCard">' + cardHead('Sensors', 'signal quality of each channel of the machine, before the key metrics') + h + '</div>';
  }

  /* The rows of one page of the menu. `open` rows stand on the page. The others wait in a part that the
     reader opens, because the page shows their main numbers and charts above them. */
  function pagePart(view, html, open) {
    if (!html) return '';
    return (
      '<section class="cx-part" data-part data-view="' +
      view +
      '">' +
      (open ? html : '<details class="how cx-more"><summary>More rows and notes of this page</summary>' + html + '</details>') +
      '</section>'
    );
  }

  /* The table comes with the state codes of the analysis. The page writes the words of its number cards. */
  var STATE_WORDS = { OK: 'in range', WATCH: 'watch', FLAG: 'out of range' };
  function stateWords(html) {
    return html.replace(/(<span class="pill pill-(?:green|yellow|red)">)(OK|WATCH|FLAG)(?=<\/span>)/g, function (_all, open, code) {
      return open + STATE_WORDS[code];
    });
  }
  function renderNight(night) {
    if (!night) return '';
    var warn = global.CpapRegistry && global.CpapRegistry.WARNING ? '<div class="cpap-warning">⚠ ' + esc(global.CpapRegistry.WARNING) + '</div>' : '';
    return (
      pagePart('home', heroCard(night) + '<div class="kpi-grid">' + renderKPIs(night) + '</div>' + sessionsCard(night)) +
      pagePart('events', residualCard(night) + crossCard(night) + crossNodeCard(night) + eventStream(night)) +
      pagePart('pressure', pressureCard(night) + leakCard(night)) +
      pagePart('breathing', ventCard(night)) +
      pagePart('oxygen', oximetryCard(night)) +
      pagePart('quality', sensorCard(night)) +
      pagePart(
        'numbers',
        global.CpapFusion ? '<div class="card">' + cardHead('Full Metrics', 'every metric · normal ranges · evidence tier') + stateWords(global.CpapFusion.cpapFullMetricsTable(night)) + '</div>' : '',
        true
      ) +
      pagePart('limits', warn + (MR && MR.legend ? '<div class="ev-legend">' + MR.legend() + '</div>' : ''), true)
    );
  }
  /* draw the canvases inside a container after its HTML is in the DOM */
  function hydrate(container, night) {
    if (!container) return;
    container.querySelectorAll('canvas[data-chart]').forEach(function (cv) {
      if (cv.dataset.chart === 'ahi') drawAhiByHour(cv, night);
      else if (cv.dataset.chart === 'pressure') drawPressure(cv, night.metrics || {});
    });
  }
  /* hydrate the longitudinal trend sparklines (multi-night view) */
  function hydrateHistory(container, nights, nowMs) {
    if (!container) return;
    // The same nights as the trend figure beside each chart: a night dated in the future is in neither.
    nights = D.withoutFutureNights(nights, nowMs);
    container.querySelectorAll('canvas[data-trend]').forEach(function (cv) {
      drawNightTrend(cv, nights, cv.dataset.trend, cv.dataset.trendWord);
    });
  }

  /* ════════════════════════════════════════════════════════════════════════
   SELF-INGEST · review-mode banner + clinical "bring-to-doctor" summary
   (SELF-INGEST-FOLLOWUPS-2026-07-03-BRIEF · CPAPDex pass; pattern: OxyDex pilot)
   ────────────────────────────────────────────────────────────────────────
   Rendered ONLY when window._cpapReview is set (a CPAPDex export was reloaded).
   All CSS is injected from THIS external module (never the .src.html shell) so
   the bundle's buildHash stays stable — this pass is external-JS-only. Renders
   the export's STORED values verbatim; greys (never fakes) the raw waveforms the
   export does not carry (§2/§3/§4).
   ════════════════════════════════════════════════════════════════════════ */
  function _cpapInjectSelfIngestCSS() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('cpap-selfingest-css')) return;
    var css =
      '' +
      '.cpap-review-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(255,184,77,.08);border:1px solid rgba(255,184,77,.28);font-size:13px;color:var(--text2);line-height:1.5}' +
      '.cpap-review-banner .crb-tag{display:inline-flex;align-items:center;gap:6px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber)}' +
      '.cpap-review-banner .crb-dot{width:8px;height:8px;border-radius:50%;background:var(--amber)}' +
      '.cpap-review-banner .crb-meta{color:var(--text3)}' +
      '.cpap-review-banner .crb-meta code{font-family:"IBM Plex Mono",ui-monospace,monospace;color:var(--text2)}' +
      '.cpap-review-banner .crb-spacer{flex:1 1 auto}' +
      '.cpap-review-print{display:inline-flex;align-items:center;gap:7px;cursor:pointer;padding:8px 15px;border-radius:9px;border:1px solid rgba(61,224,208,.4);background:rgba(61,224,208,.12);color:var(--teal);font-size:12.5px;font-weight:700}' +
      '.cpap-review-print:hover{filter:brightness(1.15)}' +
      '.eb-scrub{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text3);cursor:pointer;user-select:none;white-space:nowrap}' +
      '.eb-scrub input{accent-color:var(--teal);cursor:pointer}' +
      '.cpap-clinical{margin:0 0 22px;padding:24px 26px;border-radius:14px;background:var(--surface);border:var(--b)}' +
      '.cpap-clinical .ccl-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--border)}' +
      '.cpap-clinical .ccl-title{font-size:19px;font-weight:800;color:var(--text)}' +
      '.cpap-clinical .ccl-sub{font-size:13px;color:var(--text3)}' +
      '.cpap-clinical .ccl-prov{flex:1 1 100%;margin-top:6px;font-size:11px;color:var(--text3);font-family:"IBM Plex Mono",ui-monospace,monospace}' +
      '.cpap-clinical .ccl-sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text3);margin:18px 0 9px}' +
      '.cpap-clinical .ccl-sec:first-of-type{margin-top:0}' +
      '.cpap-clinical .ccl-impression{font-size:14px;line-height:1.55;color:var(--text2)}' +
      '.cpap-clinical .ccl-flags{display:flex;flex-wrap:wrap;gap:7px;margin-top:9px}' +
      '.cpap-clinical .ccl-flag{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:8px;font-size:12px;font-weight:600;border:1px solid var(--border);background:var(--surface2)}' +
      '.cpap-clinical .ccl-flag.warn{border-color:rgba(255,184,77,.35);color:var(--amber)}' +
      '.cpap-clinical .ccl-flag.bad{border-color:rgba(255,107,122,.4);color:var(--red)}' +
      '.cpap-clinical .ccl-flag.ok{border-color:rgba(57,217,138,.3);color:var(--green)}' +
      '.cpap-clinical .ccl-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}' +
      '.cpap-clinical .ccl-kpi{position:relative;padding:12px 14px;border-radius:10px;background:var(--surface2);border:1px solid var(--border)}' +
      '.cpap-clinical .ccl-kpi .k-lab{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--text3);margin-bottom:5px}' +
      '.cpap-clinical .ccl-kpi .k-val{font-size:21px;font-weight:800;color:var(--text)}' +
      '.cpap-clinical .ccl-kpi .k-val.warn{color:var(--amber)}' +
      '.cpap-clinical .ccl-kpi .k-val.bad{color:var(--red)}' +
      '.cpap-clinical .ccl-kpi .k-val.ok{color:var(--green)}' +
      '.cpap-clinical .ccl-kpi .k-val.neutral{color:var(--blue)}' +
      '.cpap-clinical .ccl-kpi .k-note{font-size:10.5px;color:var(--text3);margin-top:3px}' +
      '.cpap-clinical .ccl-tl{display:flex;flex-direction:column;gap:0;border:1px solid var(--border);border-radius:10px;overflow:hidden}' +
      '.cpap-clinical .ccl-tlrow{display:grid;grid-template-columns:96px 1fr auto;align-items:center;gap:10px;padding:8px 13px;font-size:12.5px;border-top:1px solid var(--border)}' +
      '.cpap-clinical .ccl-tlrow:first-child{border-top:none}' +
      '.cpap-clinical .ccl-tlrow .ccl-ev-t{font-family:"IBM Plex Mono",ui-monospace,monospace;color:var(--text3);font-size:12px}' +
      '.cpap-clinical .ccl-tlrow .ccl-ev-name{display:flex;align-items:center;gap:6px;color:var(--text)}' +
      '.cpap-clinical .ccl-tlrow .ccl-ev-meta{color:var(--text3);font-size:11.5px}' +
      '.cpap-clinical .ccl-tlrow .ccl-ev-conf{color:var(--text3);font-family:"IBM Plex Mono",ui-monospace,monospace;font-size:11.5px;text-align:right}' +
      '.cpap-clinical .ccl-tlmore{padding:8px 13px;font-size:11.5px;color:var(--text3);text-align:center}' +
      '.cpap-clinical .ccl-none{font-size:13px;color:var(--text3);font-style:italic}' +
      '.cpap-clinical .ccl-disc{margin-top:20px;padding-top:14px;border-top:1px solid var(--border);font-size:11px;line-height:1.55;color:var(--text3)}' +
      '.cpap-clinical .ccl-disc .ccl-dxl{font-weight:700;color:var(--text2)}' +
      '.cpap-greyed{position:relative;border:1px dashed var(--border);border-radius:12px;padding:22px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.012) 0 10px,transparent 10px 20px);color:var(--text3);font-size:12.5px;line-height:1.5;text-align:center}' +
      '.cpap-greyed strong{display:block;color:var(--text2);font-size:13px;margin-bottom:4px}' +
      // PRINT ISOLATION: a review-mode print shows ONLY the clinical summary (no banner / greyed whitespace).
      '@media print{body.cpap-review #results>*:not(.cpap-clinical){display:none!important}body.cpap-review .cpap-clinical{display:block!important;border:none;padding:0;margin:0}body.cpap-review #resultsView{padding-bottom:0!important}}';
    var st = document.createElement('style');
    st.id = 'cpap-selfingest-css';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }

  // Short, human build stamp for the review banner / clinical header.
  function _cpapBuildStamp(review) {
    var prov = review && review.provenance;
    var bh = prov && prov.buildHash ? prov.buildHash : (review && review.derivedFrom && review.derivedFrom.buildHash) || null;
    var gen = prov && prov.generated ? prov.generated : (review && review.generated) || null;
    var genShort = '';
    if (gen) {
      try {
        genShort = String(gen).replace('T', ' ').replace(/\..*$/, '').replace(/Z$/, ' UTC');
      } catch (_g) {
        genShort = String(gen);
      }
    }
    return { build: bh, generated: genShort, scrubbed: !!(review && review.scrubbed) };
  }

  // the persistent review-mode banner — "Loaded from export · review mode · not recomputed · built X on Y".
  function cpapReviewBanner(review) {
    var s = _cpapBuildStamp(review);
    var h = '<div class="cpap-review-banner" role="status">';
    h += '<span class="crb-tag"><span class="crb-dot"></span>Review mode</span>';
    h += '<span>Loaded from export · <strong>not recomputed</strong>' + (s.scrubbed ? ' · <strong>scrubbed for sharing</strong>' : '') + '</span>';
    h += '<span class="crb-meta">' + (s.build ? 'built <code>' + esc(s.build) + '</code>' : 'build unknown') + (s.generated ? ' on <code>' + esc(s.generated) + '</code>' : '') + '</span>';
    h += '<span class="crb-spacer"></span>';
    h += '<button class="cpap-review-print" type="button" data-act="print">\uD83D\uDDA8 Save clinical PDF</button>';
    h += '</div>';
    return h;
  }

  // map an emitted event → the registry id its evidence badge resolves from + a human name/meta.
  function _cpapEventId(e) {
    if (!e) return 'residualAHI';
    switch (e.impulse) {
      case 'hypopnea':
        return 'hypopneaIndex';
      case 'rera':
        return 'reraIndex';
      case 'periodic_breathing':
        return 'periodicBreathingPct';
      case 'desat_event':
        return 'odi';
      case 'large_leak':
        return 'largeLeakPct';
      case 'apnea':
        var cls = e.meta && e.meta.class;
        return cls === 'central' ? 'centralIndex' : cls === 'obstructive' ? 'obstructiveIndex' : 'residualAHI';
      default:
        return 'residualAHI';
    }
  }
  function _cpapEventName(e) {
    if (!e) return 'Event';
    switch (e.impulse) {
      case 'hypopnea':
        return 'Hypopnea';
      case 'rera':
        return 'RERA';
      case 'periodic_breathing':
        return 'Periodic breathing';
      case 'desat_event':
        return 'Desaturation';
      case 'large_leak':
        return 'Large leak';
      case 'apnea':
        var cls = e.meta && e.meta.class;
        return cls === 'central' ? 'Central apnea' : cls === 'obstructive' ? 'Obstructive apnea' : 'Apnea';
      default:
        return e.impulse || 'Event';
    }
  }
  function _cpapEventMeta(e) {
    if (!e || !e.meta) return '';
    var m = e.meta,
      bits = [];
    if (e.impulse === 'periodic_breathing') {
      if (m.durSec != null) bits.push(m.durSec + 's');
      if (m.totalSec != null) bits.push(m.totalSec + 's total'); // an export written before CPAP-L5
      if (m.pct != null) bits.push(m.pct + '%');
    } else if (e.impulse === 'desat_event') {
      if (m.depthPct != null) bits.push('\u2212' + m.depthPct + '%');
      if (m.nadir != null) bits.push('nadir ' + (typeof m.nadir === 'number' ? fband('spo2Nadir', m.nadir, 0) : m.nadir) + '%');
      if (m.durSec != null) bits.push(m.durSec + 's');
    } else if (e.impulse === 'large_leak') {
      var llShare = m.pctSession != null ? m.pctSession : m.pctNight; // `pctNight`: an export before #23229
      if (llShare != null) bits.push(llShare + '% of session');
      if (m.p95Lpm != null) bits.push('p95 ' + m.p95Lpm + ' L/min');
      if (m.longestSec != null) bits.push('longest ' + m.longestSec + 's');
    } else {
      if (m.class) bits.push(m.class);
      // ∅ Same read as the event row above: only a stated, non-zero span names a length.
      if (m.durSec != null && m.durSec > 0) bits.push(m.durSec + 's');
    }
    return bits.join(' \u00b7 ');
  }

  // the clinical event timeline — chronological ganglior_events[] with evidence badges, capped for print.
  function cpapEventTimeline(events, multiNight, nightStarts) {
    var evs = Array.isArray(events) ? events.slice() : [];
    if (!evs.length) return '<div class="ccl-none">No scored events in this export.</div>';
    /* ∅ §6 — the former `(a.tMs || 0)` key read a reloaded `t`-only event as 1970-01-01, so it sorted ahead of
       every stamped one. CPAPDex carries no `clock.js` by design (CLAUDE.md §✅), so this node cannot
       rebuild a `t`-only stamp from `recording.startEpochMs` the way `DexClock.sortEventsByClock`
       does. An unplaceable event sorts LAST in arrival order instead, which states the absence
       rather than fabricating a time for it. */
    evs.sort(function (a, b) {
      var ka = a && typeof a.tMs === 'number' && isFinite(a.tMs) ? a.tMs : null;
      var kb = b && typeof b.tMs === 'number' && isFinite(b.tMs) ? b.tMs : null;
      if (ka === null || kb === null) return ka === null && kb === null ? 0 : ka === null ? 1 : -1;
      return ka - kb;
    });
    /* CRR-6 — the list stops at 40 rows, and the oldest night filled all of them. With the night
       starts given, the latest night comes first and each night stays in time order. */
    var starts = (multiNight && Array.isArray(nightStarts) ? nightStarts : [])
      .filter(function (v) {
        return typeof v === 'number' && isFinite(v);
      })
      .sort(function (a, b) {
        return a - b;
      });
    if (starts.length > 1) {
      var nightIx = function (e) {
        if (!e || typeof e.tMs !== 'number' || !isFinite(e.tMs)) return -2;
        var k = -1;
        while (k + 1 < starts.length && starts[k + 1] <= e.tMs) k++;
        return k;
      };
      evs = evs
        .map(function (e, i) {
          return { e: e, i: i, n: nightIx(e) };
        })
        .sort(function (a, b) {
          return b.n - a.n || a.i - b.i;
        })
        .map(function (x) {
          return x.e;
        });
    }
    var apN = evs.filter(function (e) {
      return e.impulse === 'apnea' || e.impulse === 'hypopnea';
    }).length;
    var CAP = 40,
      shown = evs.slice(0, CAP);
    var h = '<div class="ccl-tl">';
    shown.forEach(function (e) {
      var badge = REG && REG.evBadge ? REG.evBadge(_cpapEventId(e)) : '';
      var when = e.t || (e.tMs != null && D && D.fmtClock ? D.fmtClock(e.tMs) : '\u2014');
      var datePart = multiNight && e.tMs != null && D && D.fmtDate ? D.fmtDate(e.tMs).slice(5) + ' ' : '';
      h +=
        '<div class="ccl-tlrow">' +
        '<span class="ccl-ev-t">' +
        esc(datePart + when) +
        '</span>' +
        '<span class="ccl-ev-name">' +
        badge +
        esc(_cpapEventName(e)) +
        ' <span class="ccl-ev-meta">' +
        esc(_cpapEventMeta(e)) +
        '</span></span>' +
        '<span class="ccl-ev-conf">' +
        (e.conf != null ? evBadge('eventConf') : '') + // a dash has no grade
        'conf ' +
        esc(e.conf != null ? e.conf : '\u2014') +
        '</span>' +
        '</div>';
    });
    if (evs.length > CAP)
      h += '<div class="ccl-tlmore">+ ' + (evs.length - CAP) + ' more · ' + evs.length + ' events total (' + apN + ' apnea/hypopnea)' + (starts.length > 1 ? ' · latest night first' : '') + '</div>';
    h += '</div>';
    return h;
  }

  // the clinical "bring-to-doctor" summary — findings → badged KPIs → event timeline → provenance +
  // intended-use disclaimer. Faithfully renders the EXPORT's stored values (no recompute, no re-grade).
  function cpapClinicalSummary(review) {
    var s = _cpapBuildStamp(review);
    /* ∅ AN UNDATED ELEMENT IS NOT THE EARLIEST NIGHT. The former sort key was
       `(startEpochMs || 0)`, so an element whose stamp never parsed became epoch 0 and took
       `els[0]`: `t0First` then read `null` and the whole range fell to an em dash, even where every
       other element carried a real stamp. This file already owns the correct comparator —
       `_crByStamp` at the top, absence-LAST in both directions — and this site did not use it; the
       key here is nested, so the stamp is lifted out first. Fleet family: RESIDUE
       `2026-11-16-the-absent-stamp-sort-key-defaults-to-1970-across-the-fleet` (fixed #5274).
       Absence-last would now push an undated element into the OTHER end, the slot `recent` reads for
       the headline KPIs, so a night nobody can place in time would describe the latest one. That is
       why the span and `recent` come from the DATED elements only, and not from `els`.
       Under the ∅ ruling reduced COVERAGE annotates, so the undated elements stay in the night
       count and say how many they are, beside the span the dated ones do support. */
    var _elT0 = function (el) {
      var t = el && el.recording ? el.recording.startEpochMs : null;
      return typeof t === 'number' && isFinite(t) ? t : null;
    };
    var els = (review.elements || [])
      .map(function (el) {
        return { el: el, t0: _elT0(el) };
      })
      .sort(_crByStamp('t0'))
      .map(function (x) {
        return x.el;
      });
    var datedEls = els.filter(function (el) {
      return _elT0(el) != null;
    });
    /* With no stamp anywhere there is no dated span to show and no night to call the recent one, so
       the original order stands and the KPIs below read whatever that last element states. */
    var ordered = datedEls.length ? datedEls : els;
    var first = ordered[0] || {},
      last = ordered[ordered.length - 1] || {};
    var t0First = _elT0(first);
    var t0Last = _elT0(last);
    var undatedEls = els.length - datedEls.length;
    var dateRange =
      t0First != null
        ? (D ? D.fmtDate(t0First) : t0First) + (datedEls.length > 1 ? ' \u2192 ' + (D ? D.fmtDate(t0Last) : t0Last) : '') + (undatedEls ? ' (' + undatedEls + ' of ' + els.length + ' undated)' : '')
        : '\u2014';
    /* ∅ A NIGHT WITH NO WALL SPAN IS NOT A NIGHT OF ZERO HOURS. `cpapdex-dsp.js` buildNight sets
       `therapyHours` to null when ANY session of the night carries no duration, under its own §∅ comment
       there ('one session with no duration makes the night's wall total unknown'), and
       `cpapdex-fusion.js` carries that null into the export. The former `|| 0` added the null here as a
       zero, so a set in which some nights went unmeasured read as a smaller COMPLETE set inside a figure
       labelled 'X h therapy total'. Under the §∅ ruling reduced coverage annotates, so this sums the
       nights that state their hours and names the count of nights that do not, beside the total. A total
       over no stated hours at all is absent, and the label then says nothing rather than '0 h'. A night
       that really recorded 0 h states 0 and stays in the sum. */
    var hourNights = els.filter(function (el) {
      var v = el.recording ? el.recording.therapyHours : null;
      return v != null && isFinite(v);
    });
    var totHours = hourNights.length
      ? hourNights.reduce(function (a, el) {
          return a + el.recording.therapyHours;
        }, 0)
      : null;
    var noHours = els.length - hourNights.length;
    var durTxt =
      totHours != null
        ? fnum(totHours, 1) + ' h therapy' + (els.length > 1 ? ' total' : '') + (noHours ? ' (' + noHours + ' of ' + els.length + ' without stated hours)' : '')
        : els.length
          ? 'therapy hours not stated'
          : '';
    var recent = last,
      m = recent.metrics || {},
      recHours = recent.recording ? recent.recording.therapyHours : null;

    var h = '<section class="cpap-clinical" aria-label="Clinical summary (from export · review mode)">';
    // header
    h += '<div class="ccl-head">';
    h += '<span class="ccl-title">CPAPDex \u00b7 Clinical Summary</span>';
    h += '<span class="ccl-sub">' + esc(dateRange) + (durTxt ? ' \u00b7 ' + esc(durTxt) : '') + ' \u00b7 ' + els.length + ' night' + (els.length > 1 ? 's' : '') + '</span>';
    h +=
      '<span class="ccl-prov">From export \u00b7 review mode \u00b7 not recomputed' +
      (s.build ? ' \u00b7 build ' + esc(s.build) : '') +
      (s.generated ? ' \u00b7 ' + esc(s.generated) : '') +
      (s.scrubbed ? ' \u00b7 scrubbed' : '') +
      '</span>';
    h += '</div>';

    // findings first (headline impression + notable flags)
    h += '<div class="ccl-sec">Findings</div>';
    /* ∅ Tern batch 215 (266 S4) — FOUR GRADED NUMBERS, NO DISC. The findings were plain strings
       escaped as a block, so no badge could travel with them. Each finding now carries the id of the
       metric it states, the badge is emitted as markup and only the SENTENCE is escaped. A finding
       that states no graded number passes a null id and draws no disc. */
    var findings = [];
    function finding(id, text) {
      findings.push({ id: id, text: text });
    }
    var ahi = m.residualAHI;
    if (ahi != null) {
      /* The same order as the hero (Tern #29240): an AHI that cannot exist has no word, then the 4 h
         floor, then the leak decides what a low count is worth. */
      var band = REG && REG.ahiWord ? REG.ahiWord(ahi) : null;
      var word = band;
      var leakSt = _cpLeakState(m);
      if (band && (m.usageHours == null || !isFinite(m.usageHours))) band = 'no control word, the hours of use are absent';
      else if (band && m.usageHours < 4) band = 'no control word below 4 h of use';
      else if (bandOf('residualAHI', ahi) === 'ok' && leakSt !== 'within') band = leakSt === 'large' ? 'count not certain, large leak' : 'leak not measured, count not certain';
      finding(
        'residualAHI',
        'Latest night: residual AHI ' + fband('residualAHI', ahi, 1) + '/hr \u2014 ' + (band || 'no band') + _cpOffMask(m, '; ') + '.' + (word && band === word ? ' The limits are for adults.' : '')
      );
    }
    if (bandOf('largeLeakPct', m.largeLeakPct) === 'bad')
      finding('largeLeakPct', 'Large-leak ' + fband('largeLeakPct', m.largeLeakPct, 1) + '% of therapy \u2014 seal may be corrupting event scoring; address the mask before titrating pressure.');
    // Only a grade states "elevated": a central index that cannot exist has no band and no finding (Tern #22130).
    var centralBand = bandOf('centralIndex', m.centralIndex);
    if (centralBand === 'warn' || centralBand === 'bad')
      finding('centralIndex', 'Central apnea index ' + fband('centralIndex', m.centralIndex, 1) + '/hr \u2014 elevated; treatment-emergent central apnea warrants clinical review.');
    /* CRR-1 — adherence counts MASK-ON hours, as the hero chip does. The recorded hours include the
       time with the mask off. With no mask-on figure the sentence stays away. */
    if (m.usageHours != null && isFinite(m.usageHours) && m.usageHours < 4)
      finding('usageHours', 'Therapy ' + fband('usageHours', m.usageHours, 1) + ' h mask-on \u2014 below the 4 h adherence threshold.');
    if (findings.length)
      h +=
        '<div class="ccl-impression">' +
        findings
          .map(function (f) {
            return (f.id ? evBadge(f.id) : '') + esc(f.text);
          })
          .join('<br>') +
        '</div>';
    else h += '<div class="ccl-none">No summary metrics in this export.</div>';

    // KPIs — each carries an inline evidence badge (coverage mandate)
    h += '<div class="ccl-sec">Key Measurements' + (els.length > 1 ? ' \u00b7 latest night (' + esc(D ? D.fmtDate(t0Last) : '') + ')' : '') + '</div>';
    /* `note` is text and is escaped, so a badge cannot go inside it. A second number in the note takes
       its own id: `tailId` places that badge, and `tail` is the escaped text that follows it. */
    function kpi(id, label, val, note, cls, tailId, tail) {
      var badge = REG && REG.evBadge && id ? REG.evBadge(id) : '';
      return (
        '<div class="ccl-kpi"><div class="k-lab">' +
        badge +
        esc(label) +
        '</div>' +
        '<div class="k-val ' +
        (cls || '') +
        '">' +
        esc(val) +
        '</div>' +
        (note || tail ? '<div class="k-note">' + esc(note || '') + (tail ? evBadge(tailId) + esc(tail) : '') + '</div>' : '') +
        '</div>'
      );
    }
    h += '<div class="ccl-kpis">';
    if (m.residualAHI != null)
      h += kpi('residualAHI', 'Residual AHI', fband('residualAHI', m.residualAHI, 1) + '/hr', 'target < 5 for adults' + _cpOffMask(m, ' \u00b7 '), bandOf('residualAHI', m.residualAHI));
    if (m.obstructiveIndex != null) h += kpi('obstructiveIndex', 'Obstructive', fband('obstructiveIndex', m.obstructiveIndex, 1) + '/hr', 'OA/hr', bandOf('obstructiveIndex', m.obstructiveIndex));
    if (m.centralIndex != null) h += kpi('centralIndex', 'Central', fband('centralIndex', m.centralIndex, 1) + '/hr', 'CA/hr', bandOf('centralIndex', m.centralIndex));
    if (m.periodicBreathingPct != null)
      h += kpi('periodicBreathingPct', 'Periodic Breathing', fband('periodicBreathingPct', m.periodicBreathingPct, 1) + '%', 'CSL spans', bandOf('periodicBreathingPct', m.periodicBreathingPct));
    /* Review mode renders the export's own stored values. The export carries BOTH figures, and
       this tile wears the `usageHours` badge, so it draws the mask-on one. When the export says
       mask-on went unmeasured, the value refuses and the sub names the envelope it does hold —
       the same shape the live page uses above. */
    if (m.usageHours != null) h += kpi('usageHours', 'Usage Hours', fband('usageHours', m.usageHours, 1) + ' h', '\u2265 4 h mask-on', bandOf('usageHours', m.usageHours));
    else if (recHours != null)
      h += kpi('usageHours', 'Usage Hours', '\u2014', (m.usageReason ? _cpReason(m.usageReason) : 'mask-on unmeasured') + ' \u00b7 ', 'neutral', 'recordedHours', fnum(recHours, 1) + ' h recorded');
    if (m.medianPressure != null)
      h += kpi(
        'medianPressure',
        'Median Pressure',
        fnum(m.medianPressure, 1),
        'cmH\u2082O \u00b7 P95 ' + (m.p95Pressure != null ? '' : '\u2014'),
        'neutral',
        'p95Pressure',
        m.p95Pressure != null ? fnum(m.p95Pressure, 1) : ''
      );
    var leakSpan = m.leakMaskOnHours != null ? ' \u00b7 ' + fnum(m.leakMaskOnHours, 1) + ' h mask-on' : '';
    if (m.largeLeakPct != null)
      /* ∅ CLH-1 F1 — the stored export carries the span, and this tile printed the share with
         no exposure beside it. An export written before the DSP published the field says nothing,
         and the clause stays silent for it. */
      h += kpi(
        'largeLeakPct',
        'Large Leak',
        fband('largeLeakPct', m.largeLeakPct, 1) + '%',
        'median ' + (m.medianLeak != null ? '' : '\u2014' + leakSpan),
        bandOf('largeLeakPct', m.largeLeakPct),
        'medianLeak',
        m.medianLeak != null ? fband('medianLeak', m.medianLeak, 1) + ' L/min' + leakSpan : ''
      );
    var oxiLanes = (recent.oximetry || []).filter(function (o) {
      return o && o.available;
    });
    if (oxiLanes.length) {
      /* The export states the ODI and the T90 of the night in `crossMetrics`, and the summary does not
         compute them again. The lowest nadir needs no weight, so it comes from the session rows. */
      var xm = recent.crossMetrics || {},
        F = global.CpapFusion;
      var oxiNadir = F
        ? F.poolSpo2(
            oxiLanes.map(function (o) {
              return { oximetry: o };
            })
          ).nadir.v
        : null;
      var oxiKpi = function (id, label, dec, u, note, nightVal) {
        var t = oxiNightVal(oxiLanes, id, dec, nightVal);
        if (t.val !== '—') h += kpi(id, label, t.val + u, note + (t.sub ? ' · ' + t.sub : ''), t.sev);
      };
      oxiKpi('odi', 'ODI (3%)', 1, '/hr', 'SA2 lane', xm.odi);
      oxiKpi('t90Pct', 'T90', 1, '%', 'below 90%', xm.t90);
      oxiKpi('spo2Nadir', 'SpO\u2082 Nadir', 0, '%', 'lowest valid', oxiNadir);
    }
    h += '</div>';

    // event timeline
    h += '<div class="ccl-sec">Event Timeline</div>';
    h += cpapEventTimeline(review.events, review.multiNight, datedEls.map(_elT0));

    // provenance + intended-use disclaimer + dxl stamp
    h += '<div class="ccl-disc">';
    h +=
      '<span class="ccl-dxl">Not a medical device.</span> CPAPDex summarizes device-scored ResMed AirSense data for personal/research use \u2014 it does not diagnose or treat sleep-disordered breathing, and machine-scored AHI is not equivalent to attended polysomnography. Bring this to your clinician; do not change therapy on it alone.';
    if (s.build || s.generated)
      h +=
        '<br>Provenance: this view faithfully shows values computed at export time' +
        (s.build ? ' by build ' + esc(s.build) : '') +
        (s.generated ? ' on ' + esc(s.generated) : '') +
        ' \u2014 not recomputed on load.';
    h += '</div>';

    h += '</section>';
    return h;
  }

  // honest greyed placeholder for a panel that needs raw samples the export does not carry.
  function cpapGreyedPanel(label) {
    return '<div class="cpap-greyed"><strong>' + esc(label) + '</strong>' + 'Raw signal not included in this export \u2014 review mode. Re-run the original AirSense .edf set for waveforms.</div>';
  }

  // the full review view: banner + clinical summary + greyed raw-waveform placeholder.
  function renderReviewView(review) {
    _cpapInjectSelfIngestCSS();
    return cpapReviewBanner(review) + cpapClinicalSummary(review) + '<div style="margin:0 0 22px">' + cpapGreyedPanel('Per-session flow \u00b7 pressure \u00b7 leak waveforms') + '</div>';
  }

  /* ════════════════════════════════════════════════════════════════════════
   LIVE-vs-SD COMPARATOR (cpapCompare) — a BLE-captured night vs the device's own
   SD-card BRP. Renders the scale/Bland-Altman/offset agreement as badged cards; a
   channel-level refusal (a large device-clock disagreement) is surfaced as a CLOCK
   FINDING, not aligned through. Every quoted number carries its n (overlap minutes).
   No Pearson r anywhere — scale regression + Bland-Altman only (brief).
   ════════════════════════════════════════════════════════════════════════ */
  /* ACQUISITION EVIDENCE panel (ACQ-EVIDENCE-CONTRACT Phase C, CPAP half) — mirrors OxyDex's.
     READ-ONLY and deliberately NOT badged: an evidence badge grades a physiological measurement, and
     nothing here is one. These are acquisition facts (contract §4 — acquisition ⟂ science), so
     badging them would assert a scientific tier over a transport statistic. */
  function acqEvidencePanel(ev) {
    if (!ev || typeof ev !== 'object') return '';
    var UNK = 'UNKNOWN';
    var v = ev.validation || UNK,
      c = ev.completeness || UNK;
    var cls = function (x, ok, bad) {
      return x === ok ? 'good' : x === bad ? 'bad' : 'neutral';
    };
    var chip = function (label, val, k) {
      return '<span class="acq-chip acq-' + k + '"><b>' + esc(label) + '</b> ' + esc(String(val)) + '</span>';
    };
    var h = '<div class="card">' + cardHead('Acquisition', 'what capture knows about this recording — not a physiological judgement');
    h += '<div class="acq-panel">';
    h += chip('Validation', v, cls(v, 'VALID', 'INVALID'));
    h += chip('Completeness', c, cls(c, 'COMPLETE', 'PARTIAL'));
    // CRR-5 — only a clock that the device AND the host confirm earns the green chip.
    h += chip('Clock', ev.clock_status || UNK, ev.clock_status === 'device+host' ? 'good' : 'neutral');
    /* The measured device-vs-reference offset (schema 1.1.0). Shown ONLY when actually measured — a
       missing offset is not zero, and a "0 s" chip would claim an agreement nobody checked. The
       provenance travels with it because an offset without when/against-what cannot be acted on. */
    var off = ev.clock_offset;
    if (off && off.offset_sec != null && isFinite(off.offset_sec)) {
      var sign = off.offset_sec > 0 ? 'device AHEAD by ' : off.offset_sec < 0 ? 'device BEHIND by ' : 'agreed, ';
      var txt = sign + Math.abs(off.offset_sec) + ' s vs ' + (off.reference || UNK) + ' (' + (off.method || UNK) + ')';
      h += chip('Clock offset', txt, Math.abs(off.offset_sec) > 60 ? 'bad' : 'neutral');
    }
    if (ev.sample_count != null) {
      var exp = ev.expected_sample_count;
      h += chip('Samples', ev.sample_count + (exp != null && exp !== UNK ? ' / ' + exp + ' expected' : ' (expected ' + UNK + ')'), 'neutral');
    }
    /* Gap categories stay SEPARATE and are shown even at zero — a measured zero is a result ("we
       counted, none happened"), and collapsing it away would make it indistinguishable from UNKNOWN. */
    if (ev.transport_gaps !== undefined) h += chip('Transport gaps', ev.transport_gaps, ev.transport_gaps === 0 ? 'good' : ev.transport_gaps === UNK ? 'neutral' : 'bad');
    if (ev.decode_gaps !== undefined) h += chip('Decode gaps', ev.decode_gaps, ev.decode_gaps === 0 ? 'good' : ev.decode_gaps === UNK ? 'neutral' : 'bad');
    if (ev.source) h += '<span class="acq-src">source: ' + esc(String(ev.source)) + '</span>';
    h += '</div></div>';
    return h;
  }

  /* The unit of a compared channel. A label that is not in the list gets no unit. */
  var CMP_UNIT = { 'Flow.40ms': 'L/s', 'Press.40ms': 'cmH₂O' };

  function comparatorPanel(cmp, meta) {
    meta = meta || {};
    // CRR-7 — `cardHead` and `kpiTile` escape their title and sub line. A text escaped here showed `&amp;`.
    var liveL = meta.liveLabel || 'BLE live';
    var sdL = meta.sdLabel || 'device SD';
    /* A set in which every channel refused still carries the reason of each. Those cards say more than
       "no channel could be compared". */
    if (!cmp || (!cmp.ok && !(cmp.channels && Object.keys(cmp.channels).length))) {
      var why = (cmp && cmp.reason) || 'need both a BLE-live and a device-SD recording of the same night';
      return '<div class="card">' + cardHead('Live vs SD comparator') + '<div class="qc-note" style="color:var(--text3)">' + esc(why) + '</div></div>';
    }
    var chans = cmp.channels || {};
    var flowLost = !!chans['Flow.40ms'] && chans['Flow.40ms'].reason === 'lag-not-found';
    var order = Object.keys(chans).sort(function (a, b) {
      return a === 'Flow.40ms' ? -1 : b === 'Flow.40ms' ? 1 : 0;
    });
    var h = '';
    order.forEach(function (lab) {
      var c = chans[lab];
      if (!c) return;
      if (!c.ok && c.reason === 'lag-not-found') {
        h +=
          '<div class="card">' +
          cardHead('Offset not found — ' + lab, 'n = ' + fnum(c.overlapMin, 1) + ' min overlap') +
          '<div class="qc-note" style="color:var(--red)">The two flows match best at an offset of more than ±' +
          fnum(c.lagSearchSec, 0) +
          ' s. Inside ±' +
          fnum(c.lagSearchSec, 0) +
          ' s the card would compare different breaths, so it gives no scale, no bias and no limits.</div>' +
          '<div class="card-sub">The headers place the live start ' +
          fnum(Math.abs(c.clockOffsetSec), 1) +
          ' s ' +
          (c.clockOffsetSec >= 0 ? 'after' : 'before') +
          ' the SD start. The best correlation inside ±' +
          fnum(c.lagSearchSec, 0) +
          ' s is ' +
          fnum(c.fineLagScore, 2) +
          '. The search covers ±' +
          fnum(c.wideSearch.reachSec, 0) +
          ' s and only refuses: it never aligns the files. Ground of the rule: ' +
          esc(c.wideSearch.basis) +
          '.</div></div>';
        return;
      }
      if (!c.ok) {
        var isClock = /clock|disagree|offset/i.test(c.reason || '');
        h +=
          '<div class="card">' +
          cardHead((isClock ? '⏱ Clock finding' : 'Cannot compare') + ' — ' + lab) +
          '<div class="qc-note" style="color:var(--' +
          (isClock ? 'red' : 'text3') +
          ')">' +
          esc(c.reason || 'refused') +
          '</div>' +
          (isClock ? '<div class="card-sub">A large device-clock disagreement is surfaced as a defect, not aligned through (EdfSink UTC-vs-local-civil class).</div>' : '') +
          '</div>';
        return;
      }
      var nMin = fnum(c.overlapMin, 1);
      var unit = Object.prototype.hasOwnProperty.call(CMP_UNIT, lab) ? CMP_UNIT[lab] : '';
      /* CRR-7 — the registry holds no band for a comparator tile, and no source states a limit for the
         scale, the bias or a small offset. The tiles stay neutral. Only a large clock offset is red. */
      var loaHalf = c.blandAltman ? (c.blandAltman.hiLoA - c.blandAltman.loLoA) / 2 : null;
      // RIDER 2 direction: alignmentOffsetSec = live_t0 − sd_t0 (positive ⇒ live starts LATER).
      var offAbs = Math.abs(c.alignmentOffsetSec);
      var offDir = c.alignmentOffsetSec >= 0 ? 'after' : 'before';
      h += '<div class="card">';
      h += cardHead('Live vs SD — ' + lab, liveL + ' vs ' + sdL + ' · device-clock aligned · n = ' + nMin + ' min overlap');
      // RIDER 1: roles are assigned by POSITION, never sniffed — say so, so a user who dropped the two
      // files swapped can see it rather than silently reading inverted findings.
      h +=
        '<div class="card-sub" style="opacity:.8">Second file treated as the <b>live capture</b>, primary night as <b>device SD</b> — roles are yours, not sniffed (the live BRP is byte-compatible with the SD format).</div>';
      // RIDER 4: roles cannot be sniffed, so a far-from-identity scale is directionally ambiguous —
      // a genuine amplitude difference OR swapped live/SD roles. Name both; show scale AND reciprocal.
      // (The lead's literal "reciprocal near 1" guard is mathematically empty — see cpapdex-cross.js.)
      if (c.scaleFarFromUnity) {
        h +=
          '<div class="qc-note" style="color:var(--red)">⚠ Scale ' +
          fnum(c.scale.a, 3) +
          ' (SD/live) is far from identity; reciprocal (live/SD) = ' +
          fnum(1 / c.scale.a, 3) +
          '. Three explanations: a genuine amplitude difference, OR the live/SD roles are <b>swapped</b> (undetectable by content), OR the two clocks differ by more than the ±' +
          fnum(c.lagSearchSec, 0) +
          ' s of the fine search, so different breaths are compared' +
          (c.appliedLagScore == null ? '' : ' (correlation at the best lag: ' + fnum(c.appliedLagScore, 2) + '; a low value points here)') +
          '. Confirm the roles above — primary night = SD, second file = live — and the two clocks before trusting these findings.</div>';
      }
      if (c.wideSearch) {
        h +=
          '<div class="card-sub">' +
          (c.wideSearch.ran
            ? 'A wide search over ±' + fnum(c.wideSearch.reachSec, 0) + ' s found no better offset outside ±' + fnum(c.lagSearchSec, 0) + ' s.'
            : 'No wide search ran: the files are too short for ' +
              fnum(c.wideSearch.minOverlapSec / 60, 0) +
              ' min of overlap at each offset of ±' +
              fnum(c.wideSearch.reachSec, 0) +
              ' s. An offset outside ±' +
              fnum(c.lagSearchSec, 0) +
              ' s can stay unseen. ' +
              fnum(c.wideSearch.minOverlapSec / 60, 0) +
              ' min is a choice from two layouts, and not a measured edge.') +
          ' Ground of the rule: ' +
          esc(c.wideSearch.basis) +
          '.</div>';
      } else if (flowLost) {
        h +=
          '<div class="qc-note" style="color:var(--red)">The flow of these two files gave no offset inside the fine search. The same clocks time this channel, so its values can compare different moments.</div>';
      }
      h += '<div class="kpi-grid">';
      /* ∅ A residual the regression never produced is named here, not printed as an em dash beside a
         measured one. `cpapdex-cross.js` answers `residSD: null` plus `residSDAbsentReason` when the
         live channel carries no variance over the overlap. */
      var _cmpResid = c.scale.residSD == null ? 'no residual — ' + (c.scale.residSDAbsentReason || 'the regression did not fit') : '±' + fnum(c.scale.residSD, 3) + (unit ? ' ' + unit : '') + ' resid';
      h += kpiTile('cmpScale', fnum(c.scale.a, 3), 'neutral', 'SD/live · ' + _cmpResid + ' · n ' + nMin + ' min');
      h += kpiTile('cmpBias', fnum(c.blandAltman.bias, 3) + '<span class="kpi-u">' + unit + '</span>', 'neutral', 'Bland–Altman · ' + liveL + '−' + sdL);
      h += kpiTile('cmpLoA', '±' + fnum(loaHalf, 3) + '<span class="kpi-u">' + unit + '</span>', 'neutral', '95% limits of agreement · n ' + nMin + ' min');
      h += kpiTile(
        'cmpAlignOffset',
        fnum(offAbs, 1) + '<span class="kpi-u">s</span>',
        offAbs < 600 ? 'neutral' : 'bad',
        'live starts ' + fnum(offAbs, 1) + ' s ' + offDir + ' SD' + (c.appliedLagScore == null ? '' : ' · correlation at the best lag ' + fnum(c.appliedLagScore, 2))
      );
      h += kpiTile('cmpOverlap', nMin + '<span class="kpi-u">min</span>', 'neutral', c.divergence ? fnum(c.divergence.pairedSamples, 0) + ' paired samples' : '');
      h += '</div>';
      if (c.scaleOverTime && c.scaleOverTime.length) {
        var stable = c.scaleStable === true,
          unk = c.scaleStable == null;
        h +=
          '<div class="card-sub" style="margin-top:6px">' +
          evBadge('cmpScale') +
          // The limit has no source, so the word takes no colour and the limit stands beside it.
          'Scale over time: <b>' +
          (unk ? 'single window' : stable ? 'stable' : 'drifting') +
          '</b>' +
          (unk ? '' : ' · stable means a range below 0.05 over windows of 10 min') +
          '<br><canvas class="cmp-scale-spark" width="120" height="26" style="margin-top:4px" data-cmp-chan="' +
          esc(lab) +
          '"></canvas></div>';
      }
      if (c.divergence && c.divergence.excursionFrac != null) {
        h +=
          '<div class="qc-note">Streamed-vs-logged divergence: ' + evBadge('cmpExcursion') + fnum(c.divergence.excursionFrac * 100, 1) + '% of paired samples fall outside the agreement band.</div>';
      }
      h += '</div>';
    });
    return h;
  }

  /* Sparkline for a channel's scaleOverTime (called post-render on the injected canvases). */
  function drawScaleSpark(cv, scaleOverTime) {
    if (!cv || !scaleOverTime || scaleOverTime.length < 2) return;
    var vals = scaleOverTime
      .map(function (w) {
        return w.scale;
      })
      .filter(function (v) {
        return v != null && isFinite(v);
      });
    if (vals.length < 2) return;
    var W = 120,
      H = 26,
      ctx = _prep(cv, W, H);
    ctx.clearRect(0, 0, W, H);
    var mn = Math.min.apply(null, vals),
      mx = Math.max.apply(null, vals),
      rng = mx - mn || 0.02;
    var pad = 3,
      gw = W - pad * 2,
      gh = H - pad * 2;
    ctx.beginPath();
    vals.forEach(function (v, i) {
      var x = pad + (gw * i) / (vals.length - 1),
        y = pad + gh - (gh * (v - mn)) / rng;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.strokeStyle = _css('--accent') || '#58a6ff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // 1.0 identity reference line, when in range
    if (mn <= 1 && mx >= 1) {
      var y1 = pad + gh - (gh * (1 - mn)) / rng;
      ctx.beginPath();
      ctx.moveTo(pad, y1);
      ctx.lineTo(W - pad, y1);
      ctx.strokeStyle = _css('--text4') || '#8b949e';
      ctx.setLineDash([2, 2]);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  global.CpapRender = {
    // The reason vocabulary as prose. Exported pure so the suite can hold the table against the
    // tokens the DSP actually writes — an entry no reader meets is the same defect one layer out.
    reasonText: _cpReason,
    /* The words that the pages of `cpapdex-night-render.js` share with the older cards, so that one fact
       has one sentence. `reason` prints the sentence without its key. */
    words: {
      reason: function (token) {
        return token == null ? '' : CP_REASON_TEXT[String(token)] || String(token);
      },
      /* A sentence that carries a key, as `text (key)` or as the bare key, becomes the sentence alone. */
      plain: function (text) {
        return String(text == null ? '' : text)
          .replace(/ \(([a-z0-9]+(?:-[a-z0-9]+)+)\)/g, function (all, key) {
            return CP_REASON_TEXT[key] ? '' : all;
          })
          .replace(/[a-z0-9]+(?:-[a-z0-9]+)+/g, function (key) {
            return CP_REASON_TEXT[key] || key;
          });
      },
      leakReason: _cpLeakReasonText,
      leakPopulation: _cpLeakPopulation,
      overlap: overlapText,
      pairNote: pairNote,
      pressureReason: pressureReason,
      cut: _cpCutPill,
      states: stateWords,
      ahiSub: _cpAhiSub,
      odiSub: _cpOdiSub,
      breathSpan: _cpBreathSpan,
      flowSignNote: _cpFlowSignNote,
      sessionReasons: _cpSessionReasons,
      oxiNightVal: oxiNightVal,
      complianceSub: complianceSub,
      usageTrendSub: usageTrendSub,
      ahiTrendSub: ahiTrendSub
    },
    FULL_HOUR_MIN: CP_FULL_HOUR_MIN,
    pagePart: pagePart,
    renderNight: renderNight,
    renderHistory: renderHistory,
    hydrate: hydrate,
    hydrateHistory: hydrateHistory,
    renderKPIs: renderKPIs,
    comparatorPanel: comparatorPanel,
    acqEvidencePanel: acqEvidencePanel,
    drawScaleSpark: drawScaleSpark,
    residualCard: residualCard,
    pressureCard: pressureCard,
    leakCard: leakCard,
    /* ∅ Tern batch 161 F1 — the sentence has one body, and the Node lane drives it here rather
       than pinning the card's source text. */
    leakReasonText: _cpLeakReasonText,
    ventCard: ventCard,
    oximetryCard: oximetryCard,
    crossCard: crossCard,
    crossNodeCard: crossNodeCard,
    sessionsCard: sessionsCard,
    eventStream: eventStream,
    drawAhiByHour: drawAhiByHour,
    ahiByHourBuckets: ahiByHourBuckets,
    drawPressure: drawPressure,
    drawNightTrend: drawNightTrend,
    // SELF-INGEST (SELF-INGEST-FOLLOWUPS-2026-07-03): review-mode clinical view
    renderReviewView: renderReviewView,
    injectSelfIngestCSS: _cpapInjectSelfIngestCSS,
    cpapReviewBanner: cpapReviewBanner,
    cpapClinicalSummary: cpapClinicalSummary,
    cpapEventTimeline: cpapEventTimeline,
    cpapGreyedPanel: cpapGreyedPanel
  };
})(window);

// ESM-MIGRATION: dual-mode re-export so cpapdex-app.js can `import { CpapRender }`. The IIFE above
// still attaches window.CpapRender for classic consumers (classicify sheds this line for the vm/harness).
export const CpapRender = window.CpapRender;
