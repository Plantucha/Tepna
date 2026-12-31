/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   MotionDex · RENDER  (motiondex-render.js)
   ────────────────────────────────────────────────────────────────────────
   Paints the single-signal motion summary from MOTIONDSP.compute() into the
   SHARED fleet scaffold (ans-design.css): a .kpi-grid of .kpi tiles + .card
   sections for position / effort / actigraphy / quality, each revealed with
   its .section-title. Markup mirrors the fleet's kpi() (badge leads the label
   inside .kpi-label > .kpi-ev) so MotionDex reads as a fleet member.
   Every surfaced number carries an evidence badge (COVERAGE MANDATE) via
   MotionRegistry.badgeForLabel.
   ESM-from-birth dual-mode: attaches window.MOTIONUI + re-exports it.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var POS_LABEL = { supine: 'Supine', prone: 'Prone', side: 'Side', upright: 'Upright', unknown: 'Unknown' };
  var POS_ORDER = ['supine', 'side', 'prone', 'upright', 'unknown'];
  /* `side` is the `lateral` share. A record from before 2026-12-27 has a `left` and a `right` share in
     its place, and the page adds them up (ruling #25187, F3). No record gives the sign of the side
     axis, so the page names no side. */
  /* §🎫 — the legend IS the series, so a posture share carries the grade of its LIVE registry row,
     and EVERY share printed below now has one. Four did not: `lateralFrac` and `uprightFrac` carried
     `dormant: true` while this legend printed their numbers, and Prone and Unknown had no row at all,
     so 4 of the 5 drawn shares went out with no disc (row
     `2026-12-01-motiondex-posture-legend-surfaces-two-dormant-shares`). The registry answers it: the
     flag is gone where it was false, the grade is re-adjudicated off `classifyGravity`, and
     `proneFrac` / `unknownFrac` are declared. The Side share reads `lateralFrac`. 'Unknown' maps to
     `unknownFrac`, which grades the classifier's refusal count and makes no posture claim. */
  var POS_REG = {
    supine: 'Supine time',
    side: 'Lateral time',
    prone: 'Prone time',
    upright: 'Upright time',
    unknown: 'Unclassified time'
  };

  function pct(f) {
    return f == null || !isFinite(f) ? '—' : (f * 100).toFixed(0) + '%';
  }
  function num(v, d) {
    return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 1 : d);
  }
  /* §∅ — THE ABSENCE SUBLABEL NAMES ITS OWN REASON. This slot held the literal 'no chest ACC' for
     every absent rate, so a chest stream that recorded and carried no respiration read as a missing
     sensor. The producer owns the reason (`respRateReason`), and the reader states it. */
  var RESP_WHY = {
    'no-respiratory-effort': 'no respiratory effort',
    'no-periodicity': 'no periodic breathing in the measured band',
    'slower-period': 'the chest movement repeats more slowly than the measured band',
    'low-confidence': 'the tracker was not sure of a rate in any window',
    'too-few-chest-rows': 'the chest recording has too few rows',
    'chest-stamps-absent': 'too few chest rows have a time stamp',
    'chest-stamps-not-increasing': 'the chest time stamps do not go forward',
    'chest-rate-too-low': 'the chest recording has fewer than 4 rows in each second',
    'span-shorter-than-window': 'the chest recording is shorter than one minute',
    'no-recorded-window': 'no minute of the chest recording is complete enough',
    'no-windows': 'the chest recording has no complete window',
    'counter-lost-time': 'the sensor counter lost part of the recording',
    'duration-unknown': 'the length of the chest recording is not known',
    'unit-unknown': 'ACC unit unknown'
  };
  // The words of one reason token. A token without words prints itself.
  function respWhyWords(token) {
    return Object.prototype.hasOwnProperty.call(RESP_WHY, token) ? RESP_WHY[token] : token;
  }
  /* ∅ The share rule has no token of its own (Tern #20271): its windows read `no-periodicity`. The
     producer carries the count as `respRateWithheld`, and the words name the rule from it. */
  function respWhyWithheld(eff, words) {
    var n = eff ? eff.respRateWithheld : null;
    return words && n > 0 ? words + '; ' + n + (n === 1 ? ' window' : ' windows') + ' passed, but too few of the night to tell from noise' : words;
  }
  /* The same count beside a rate that a run kept (Tern #22876): the rule withheld the windows outside
     the run, and the rate leaves them out. */
  function respKeptWithheld(eff, words) {
    var n = eff ? eff.respRateWithheld : null;
    if (!(n > 0)) return words;
    var clause = n + (n === 1 ? ' window' : ' windows') + ' passed, but in no run, so the rate leaves them out';
    return words ? words + '; ' + clause : clause;
  }
  /* THE RATE NAMES THE SHARE IT STANDS ON (Tern #26425 R1). `rateCoverage` is the share of the recorded
     windows that gave a rate. A rate from a fifth of them drew the same tile as a rate from all of
     them. Less coverage annotates, so the rate stays and the share is printed beside it. */
  function respShareWords(eff) {
    var c = eff ? eff.rateCoverage : null;
    if (typeof c !== 'number' || !isFinite(c)) return 'share of recorded windows ' + ((eff && eff.rateCoverageReason) || 'not stated');
    var p = Math.round(c * 100);
    // a share below 1 never prints as 100 %, and a share above 0 never prints as 0 %
    return 'from ' + (c < 1 && p === 100 ? '>99' : c > 0 && p === 0 ? '<1' : p) + '% of the recorded windows';
  }
  /* The words beside a kept rate. The breath count is a count over the whole chest recording, so it
     stands beside the rate only when each recorded window gave one. */
  function respKeptNote(eff, lead) {
    var words = respShareWords(eff);
    if (lead) words = lead + ' · ' + words;
    if (eff && eff.rateCoverage === 1 && typeof eff.nBreaths === 'number') words += ' · ' + eff.nBreaths + ' breaths';
    return respKeptWithheld(eff, words);
  }
  /* The stream a posture or a quality figure stands on (Tern #26425 R6). The ACC slot takes an armband
     or a wrist device, and the file does not say which, so the words name both. */
  var STREAM_WORDS = { acc: 'arm or wrist ACC', chestAcc: 'chest ACC' };
  function streamWords(name) {
    return Object.prototype.hasOwnProperty.call(STREAM_WORDS, name) ? STREAM_WORDS[name] : 'stream not stated';
  }
  // the caption of a measured posture share; the position of an arm is not the position of the chest
  function supineCaption(stream) {
    return 'share of recorded epochs' + (stream === 'acc' ? ' · from the arm or wrist ACC, not the chest' : '');
  }
  // An absent value whose producer gave no reason says so. It never borrows the caption of a measured value.
  var NO_REASON = 'no reason stated';
  var ABSENT_WHY = {
    'no-known-posture': 'no epoch has a known posture',
    'mount-unknown': 'the file does not say how the sensor sat on the body',
    'no-covered-epoch': 'no epoch holds a recorded sample',
    'unit-unknown': 'ACC unit unknown',
    'no-acc-rows': 'too few ACC rows',
    'counter-lost-time': 'the counter of the sensor lost time',
    'duration-unknown': 'the length of the recording is unknown'
  };
  // The words of one posture or actigraphy reason. A token without words prints itself.
  function absentWhyWords(token) {
    return Object.prototype.hasOwnProperty.call(ABSENT_WHY, token) ? ABSENT_WHY[token] : token;
  }
  /* A block that did not run carries `reason` and not a reason for each field. With fewer than 10 ACC
     rows the DSP gives no reason token, and the words say that. */
  function blockWhy(blk, fieldReason) {
    if (fieldReason) return absentWhyWords(fieldReason);
    if (blk && blk.hasData === false) return blk.reason ? absentWhyWords(blk.reason) : 'too few ACC rows';
    return '';
  }
  function respAbsenceWhy(eff) {
    if (!eff) return 'no chest ACC';
    var token = eff.respRateReason || eff.reason;
    /* Tern #26073 · a record WITH chest data and no token has a chest stream, so "no chest ACC" is
       false for it. Only an older or a changed export reaches this branch. */
    return token ? respWhyWithheld(eff, respWhyWords(token)) : eff.hasData ? NO_REASON : 'no chest ACC';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function $(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }
  // set a container's HTML and reveal it + its section title (both start display:none)
  function fill(cardId, titleId, html) {
    var c = $(cardId);
    if (c) {
      c.innerHTML = html;
      c.style.display = '';
    }
    var t = $(titleId);
    if (t) t.style.display = '';
  }
  // fallback !== false matches every sibling render helper (oxy/pulse/ppg/ecg/gluco/hrv). MotionDex
  // was the fleet's sole hardcoded `false`, which fails OPEN: an unresolved label returned '' and the
  // number rendered UNBADGED — the bug CLAUDE.md's coverage mandate rates as severe as a wrong unit.
  /* ∅ AN ABSENT ENGINE DREW AN UNGRADED NUMBER IN SILENCE (BD-1, board finding 314). The two
     engine halves both answered '' here, and every caller reads '' as "no disc belongs on this
     one" — the shape the registry uses for a separator. The absence says so now, in the form
     `integrator-render.js:1511` uses for a slot that carries no disc. A '' the registry itself
     returns keeps its meaning. */
  function evBadge(label, fallback) {
    if (global.MotionRegistry && global.MetricRegistry) return global.MotionRegistry.badgeForLabel(label, fallback !== false);
    return '<span class="ev-none" title="The evidence engine did not load, so this number carries no tier.">tier not stated</span>';
  }
  // the shared drawing parts (dex-parts-render.js, dex-timeline-render.js) ask the page for its badge by this name
  global.evBadge = evBadge;
  // fleet .kpi tile — badge LEADS the label inside .kpi-label > .kpi-ev (the cohesion-gated pattern)
  function kpi(label, val, sub) {
    var b = evBadge(label);
    return (
      '<div class="kpi"><div class="kpi-label">' +
      (b ? '<span class="kpi-ev">' + b + '</span>' : '') +
      esc(label) +
      '</div><div class="kpi-val">' +
      esc(val) +
      '</div><div class="kpi-sub">' +
      esc(sub || '') +
      '</div></div>'
    );
  }
  function row(label, val, sub) {
    return '<div class="mx-row"><span>' + evBadge(label) + ' ' + esc(label) + '</span><b>' + esc(val) + (sub ? '</b> <span class="kpi-sub">' + esc(sub) + '</span>' : '</b>') + '</div>';
  }

  /* ∅ F1 (Tern batch 154) — THE REFUSED COUNT NOBODY READ. `activity()` and `bodyPosition()` have
     published `lowCoverageEpochs` since they shipped (motiondex-dsp.js:1570, :1440), and the export
     carries it (:2961), but no render surface read it. A reader saw 120 epochs of a 480-epoch span and
     could not tell a short recording from one whose epochs the engine REFUSED for coverage. The count
     annotates the population beside it, under the owner ruling that reduced coverage annotates. A count
     the producer never made prints nothing: a 0 refusal is a measured fact, and an absent one is not. */
  function refusedPop(n) {
    return typeof n === 'number' && isFinite(n) && n > 0 ? ', ' + n + ' refused for low coverage' : '';
  }

  /* ∅ the epochs that the sensor-off rule (Tern ruling #19565) and the constant-magnitude rule
     (Tern #26425 R3) refused, beside the low-coverage count. */
  function actRefused(act) {
    var n = act && act.sensorOffEpochs,
      c = act && act.constantMagnitudeEpochs;
    return (
      refusedPop(act && act.lowCoverageEpochs) +
      (typeof n === 'number' && isFinite(n) && n > 0 ? ', ' + n + ' refused as sensor off' : '') +
      (typeof c === 'number' && isFinite(c) && c > 0 ? ', ' + c + ' refused as constant magnitude' : '')
    );
  }

  // the caption of an actigraphy tile: the refusal reason when the value is absent, else the plain text
  /* Tern #26073 M2 · an absent value with no reason printed the caption of a measured value:
     "Movement index — per-epoch activity". It now prints the reason, or says that none is stated. */
  function actNote(act, value, reason, text) {
    var n = act ? act.sensorOffEpochs : null;
    var off = typeof n === 'number' && isFinite(n) && n > 0 ? ' · ' + n + (n === 1 ? ' epoch' : ' epochs') + ' refused as sensor off' : '';
    if (value != null) return text + off;
    var why = blockWhy(act, reason);
    return why ? why : NO_REASON + off;
  }

  /* ∅ — THE STATED POPULATION IS THE DENOMINATOR THAT WAS USED, NEVER THE TRACK LENGTH.
     `bodyPosition()` divides every dwell fraction by COVERED epochs (motiondex-dsp.js:1008), and its
     track keeps a dense `unknown` entry for each NON-RECORDING epoch, so `track.length` is the SPAN.
     The row printed "of N epochs" from that span, so every gap overstated the population the percent
     describes: a 60 s supine file under a 180 s span read "of 6 epochs" for a 2-epoch measurement.
     Row 2026-11-08-motiondex-supine-row-states-the-wrong-denominator owns the defect. The span is
     still worth the reader's attention, so it stays BESIDE the population, never as it. An absent
     `coveredEpochs` is NAMED here, because a substituted span is a population nobody measured. */
  function positionPop(pos) {
    var ref = refusedPop(pos && pos.lowCoverageEpochs);
    var cov = pos && pos.coveredEpochs;
    if (typeof cov !== 'number' || !isFinite(cov)) return 'recorded epoch count absent' + ref;
    var span = pos.track ? pos.track.length : null;
    return cov + ' recorded epochs' + (typeof span === 'number' && span > cov ? ' of ' + span + ' in the span' : '') + ref;
  }

  /* ∅ A7 (Tern batch 62) — the immobile row divided by `coveredEpochs` and, where that was absent,
     printed `epochs.length`. That length is the SPAN: `activity()` keeps a dense entry for every
     non-recording epoch (motiondex-dsp.js:1486 pushes one per blanking run), so the substitute
     overstates the population the percent describes. No producer reaches the fallback today, which
     is why it must NAME the absence rather than fill it. `positionPop` above answers the same
     question for the posture half, and this reads its shape deliberately. */
  function actigraphyPop(act) {
    var ref = actRefused(act);
    var cov = act && act.coveredEpochs;
    if (typeof cov !== 'number' || !isFinite(cov)) return 'recorded epoch count absent' + ref;
    var span = act && act.epochs ? act.epochs.length : null;
    return cov + ' recorded epochs' + (typeof span === 'number' && span > cov ? ' of ' + span + ' in the span' : '') + ref;
  }

  /* A5 (Tern batch 62) — the span printed `(durSec / 60).toFixed(0) + ' min'`, so a 24 s recording
     read `0 min` and a reader saw a span of nothing. Under a minute the span prints seconds. An
     absent or non-finite `durSec` stays an em dash, because a span nobody measured is not a zero. */
  function mxSpan(durSec) {
    if (typeof durSec !== 'number' || !isFinite(durSec) || durSec < 0) return '—';
    if (durSec < 60) return durSec.toFixed(0) + ' s';
    return (durSec / 60).toFixed(0) + ' min';
  }

  /* ∅ A5 (Tern batch 62) — the Streams row read each count through `|| 0`, so a stream the parser
     never counted published as a stream of zero kept rows. A count the parser DID make is printed,
     including a measured 0, and an absent one is named with the em dash every other row uses. */
  function mxRows(n) {
    return typeof n === 'number' && isFinite(n) ? String(n) : '—';
  }

  /* An epoch with no `moving` verdict names its cause. "Not recording" is a claim about the sensor, so
     it belongs to an epoch with no reason alone. An epoch with a reason was refused, and a
     constant-magnitude epoch holds recorded rows (Tern #26425 R3). */
  function absentEpochWhy(e) {
    var r = e && e.reason;
    return r ? 'refused · ' + r : 'not recording';
  }

  // fraction of RECORDED (present!=null) epochs in which effort was present — coverage-honest:
  // no-chest-ACC epochs (present:null) are excluded from the denominator, never scored as absent.
  function effortPresentPct(series) {
    if (!series || !series.length) return null;
    var rec = 0,
      on = 0;
    for (var i = 0; i < series.length; i++) {
      if (series[i].present == null) continue;
      rec++;
      if (series[i].present) on++;
    }
    return rec ? Math.round((on / rec) * 100) : null;
  }

  function positionBar(dwellFrac) {
    if (!dwellFrac) return '';
    var seg = '',
      legend = '',
      i;
    for (i = 0; i < POS_ORDER.length; i++) {
      var p = POS_ORDER[i],
        f = null;
      // Side is the two lateral shares together. A share that is not in the record adds nothing and draws nothing.
      (p === 'side' ? ['lateral', 'left', 'right'] : [p]).forEach(function (k) {
        if (dwellFrac[k] != null) f = f == null ? dwellFrac[k] : f + dwellFrac[k];
      });
      if (f == null || f <= 0) continue;
      seg += '<span class="mx-seg mx-seg-' + p + '" style="flex:' + f.toFixed(4) + '" title="' + esc(POS_LABEL[p]) + ' ' + pct(f) + '"></span>';
      legend += '<span class="mx-lg">' + (POS_REG[p] ? evBadge(POS_REG[p]) : '') + '<i class="mx-dot mx-seg-' + p + '"></i>' + esc(POS_LABEL[p]) + ' ' + pct(f) + '</span>';
    }
    return '<div class="mx-bar">' + seg + '</div><div class="mx-legend">' + legend + '</div>';
  }

  // movement timeline — one bar per 30 s epoch: moving (accent) / still (grey) / NOT RECORDING (hatched).
  // The hatched state is deliberate: a gap is not stillness, and the eye should be able to tell them apart.
  function activitySpark(epochs) {
    if (!epochs || !epochs.length) return '';
    var maxC = 0,
      i;
    for (i = 0; i < epochs.length; i++) if (epochs[i].count > maxC) maxC = epochs[i].count;
    var bars = '';
    for (i = 0; i < epochs.length; i++) {
      var e = epochs[i];
      var cls = e.moving == null ? 'mx-sp mx-sp-nul' : e.moving ? 'mx-sp' : 'mx-sp mx-sp-off';
      /* A2 (Tern batch 62) — a still night has `maxC` 0, so every MEASURED count of 0 took the
         `: 100` arm and the chart drew a full bar for each epoch: the one input where stillness
         reads as maximum movement. A measured count now takes the 8 % floor whatever the maximum,
         and the 100 arm belongs to `count: null` alone, where `mx-sp-nul` already hatches the bar. */
      var h = e.count == null ? 100 : maxC > 0 ? Math.max(8, Math.round((e.count / maxC) * 100)) : 8;
      var ttl = e.moving == null ? absentEpochWhy(e) : (e.moving ? 'moving' : 'still') + ' · ' + num(e.count, 2);
      bars += '<span class="' + cls + '" style="height:' + h + '%" title="' + esc(ttl) + '"></span>';
    }
    return '<div class="mx-spark">' + bars + '</div>' + sparkKey('Activity counts', 'per 30 s epoch');
  }

  // effort sparkline — one bar per epoch: present (accent) / absent (grey) / no-coverage (hatched)
  function effortSpark(series) {
    if (!series || !series.length) return '';
    var maxAmp = 0,
      i;
    for (i = 0; i < series.length; i++) if (series[i].amp > maxAmp) maxAmp = series[i].amp;
    var bars = '';
    for (i = 0; i < series.length; i++) {
      var e = series[i];
      var cls = e.present == null ? 'mx-sp mx-sp-nul' : e.present ? 'mx-sp' : 'mx-sp mx-sp-off';
      /* A measured 0 takes the 8 % floor whatever the maximum is, as in `activitySpark`. The full bar
         belongs to an absent amplitude alone (Tern #26425 R2). */
      var h = e.amp == null ? 100 : maxAmp > 0 ? Math.max(8, Math.round((e.amp / maxAmp) * 100)) : 8;
      var ttl = e.present == null ? 'no chest ACC' : (e.present ? 'effort present' : 'effort absent') + ' · ' + num(e.amp, 4) + ' g';
      bars += '<span class="' + cls + '" style="height:' + h + '%" title="' + esc(ttl) + '"></span>';
    }
    return '<div class="mx-spark">' + bars + '</div>' + sparkKey('Effort amplitude', 'per epoch');
  }
  /* §🎫 — a sparkline is a series, and the badged row under it is a caption of a different number
     (the night total). The key names the plotted quantity and carries its registry grade. */
  function sparkKey(label, sub) {
    return '<div class="mx-legend"><span class="mx-lg">' + evBadge(label) + esc(label) + ' · ' + esc(sub) + '</span></div>';
  }

  /* ── D17 · THE NODE'S OWN REFUSALS AND UNEXAMINED CHANNELS ──────────────
     `motiondex-dsp.js` writes six reason families over 17 sites and this file read NONE of them.
     `:1089` nulls `immobileFrac` on a device-clock seam and writes `immobileFracReason: 'clock-seam'`
     beside the null; `pos`/`act` refuse a whole block as `{ hasData: false, reason: 'unit-unknown' }`.
     Both drew the same em-dash a night with no covered epoch draws, and a refused block drew the same
     nothing a stream that never arrived draws. A refusal nobody renders reads as a clean result.

     FOUR STATES, never two: a refusal names its reason · an unexamined channel reads UNKNOWN · a
     recorded count annotates · a MEASURED zero stays silent, because a note on every clean night is
     noise. Every token is the node's OWN spelling, never a borrowed word standing in for it.
     Decision mine under CLAUDE.md §7, posted to the board as #4090. */
  /* A state with no token renders NO value element: an empty `<b>` is a container standing where a
     value would go, and the count such a state carries already sits in its own label.
     `graded` is the registry label of a number in this line. A line with no number has none, and no badge. */
  function mxNote(label, value, sentence, graded) {
    return (
      '<div class="mx-row"><span>' +
      (graded ? evBadge(graded) + ' ' : '') +
      esc(label) +
      '</span>' +
      (value == null ? '' : '<b><code>' + esc(value) + '</code></b>') +
      '</div>' +
      '<div class="kpi-sub">' +
      esc(sentence) +
      '</div>'
    );
  }

  function _mxProvenanceNote(summary) {
    if (!summary || typeof summary !== 'object') return '';
    var pos = summary.position || {},
      act = summary.activity || {},
      out = '';

    // ── a refused BLOCK: the card above it renders nothing, which is what a missing stream renders ──
    if (pos.hasData === false && pos.reason)
      out += mxNote('⏱ Position block refused', pos.reason, 'The node published no dwell track for this recording. The absent Position card is a refusal, not a stream that never arrived.');
    if (act.hasData === false && act.reason)
      out += mxNote('⏱ Actigraphy block refused', act.reason, 'The node published no epoch track for this recording. The absent Actigraphy card is a refusal, not a stream that never arrived.');

    // ── a refused FIGURE beside the figures that stand ──
    if (act.hasData !== false && act.immobileFracReason)
      out += mxNote(
        '⏱ Immobile time refused',
        act.immobileFracReason,
        act.immobileFracReason !== 'clock-seam'
          ? 'No epoch of this recording passed the rules, so there is no immobile share and no activity count.'
          : 'A device-clock seam crosses this recording, so the immobile fraction over it describes no continuous stretch of signal. The em-dash above is that refusal. Movement index still stands, because a magnitude over covered epochs is not a span.'
      );

    /* ── the ARRIVAL seam channel. The owner ruled on 2026-11-05 that a night with no sidecar reads
       UNKNOWN, never seam-free, so a non-finite count states the node's own reason token. ── */
    var s = summary.seams;
    if (!s || typeof s !== 'object') {
      out += mxNote('❓ Seam channel UNKNOWN', null, 'This recording carries no seam channel at all, so nothing examined the box arrival stamps.');
    } else if (typeof s.seams !== 'number' || !isFinite(s.seams)) {
      out += mxNote(
        '❓ Seam channel UNKNOWN',
        s.reason || null,
        'The sidecar reader published no seam count, so nothing examined the box arrival stamps. The figures above stand, and an unexamined channel is not a clean one.'
      );
    } else if (s.seams > 0) {
      out += mxNote(
        '📄 Recorded seams · ' + s.seams,
        s.reason || null,
        'The box recorded a gap in the arrival stamps. ' +
          (typeof s.placed === 'number'
            ? s.placed + ' of them ' + (s.placed === 1 ? 'lands' : 'land') + ' on this axis.'
            : 'The reader published no placement for them, so how many land on this axis is UNKNOWN.'),
        'Recorded seams'
      );
    }

    // ── a device-clock STEP the parser found. A measured zero stays silent. ──
    (summary.counterLoss || []).forEach(function (c) {
      out += mxNote(
        '⏱ Device counter lost time · ' + c.stream,
        'counter-lost-time',
        'Rows kept arriving for ' + mxSpan(c.lostMs / 1000) + ' that the device counter did not count. This stream has no duration and no epochs, because its rows cannot be placed.',
        'Lost device-counter time'
      );
    });
    if (act.hzRange)
      out += mxNote(
        '📄 Sample rate changed · ' + num(act.hzRange.lo, 1) + ' to ' + num(act.hzRange.hi, 1) + ' Hz',
        null,
        'The activity window has one length for the whole recording, set from the median rate.',
        'Sample rate range'
      );
    if (typeof summary.clockResyncs === 'number' && summary.clockResyncs > 0)
      out += mxNote(
        '📄 Device-clock steps · ' + summary.clockResyncs,
        null,
        'The parser re-anchored the axis at each step, so an epoch index either side of one describes a different clock.',
        'Device-clock steps'
      );

    // ── reduced COVERAGE annotates (owner ruling 2026-09-17), so the epoch counts above read honestly ──
    if (typeof act.blankedEpochs === 'number' && act.blankedEpochs > 0)
      out += mxNote('📄 Blanked epochs · ' + act.blankedEpochs, null, 'The box called these epochs absent. The recorded-epoch counts above cover less of the night than its span.', 'Blanked epochs');
    // The engine writes no `blankedEpochs` key when a usable gap file blanked nothing, so the file state gives the 0.
    var hasBlankCount = typeof act.blankedEpochs === 'number' || (act.hasData !== false && !!(summary.runsSidecar && summary.runsSidecar.usable));
    // A file outside the recording tells nothing about the gaps here. A live summary holds the reason of the file, a stored one the reason of the count.
    var gapsOutside = ((summary.runsSidecar && summary.runsSidecar.reason) || act.blankedEpochsReason) === 'sidecar-outside-record';
    if (act.unreadableGapRows > 0)
      out += mxNote(
        '📄 Unreadable gap rows · ' + act.unreadableGapRows,
        null,
        'The gap file of the box has rows that name no time span. ' +
          (gapsOutside
            ? 'Its other rows lie outside this recording, so this page has no count of blanked epochs.'
            : 'Their gaps stay in the signal, ' + (hasBlankCount ? 'so the number of blanked epochs is a minimum.' : 'and this page has no count of blanked epochs.')),
        'Unreadable gap rows'
      );

    return out;
  }

  /* THE EMPTY STATE NAMES WHAT WAS READ AND WHAT WAS DROPPED. The page used to gate on ACC alone, so a
     GYRO-only drop read "No IMU samples parsed" over rows the parser had read (Tern batch 62, A4). */
  function emptyNote(summary) {
    var st = (summary && summary.streams) || {},
      ing = (summary && summary.ingest) || {},
      read = [],
      lost = [],
      k,
      names = { acc: 'ACC', gyro: 'GYRO', mag: 'MAGN', chestAcc: 'chest ACC' };
    for (k in names) {
      if (st[k]) read.push(names[k] + ' ' + st[k] + ' rows');
      var c = ing[k];
      if (c) {
        var n = 0,
          f;
        for (f of ['implausible', 'unmapped', 'short', 'blankX']) if (typeof c[f] === 'number' && c[f] > 0) n += c[f];
        if (n) lost.push(names[k] + ' ' + n + (c.unmappedReason ? ' (' + c.unmappedReason + ')' : ''));
      }
    }
    var head = read.length ? 'No ACC stream parsed (read: ' + read.join(', ') + '), so position, activity and effort have nothing to read.' : 'No IMU samples parsed.';
    return head + (lost.length ? ' Rows dropped by the parser: ' + lost.join(', ') + '.' : '');
  }

  /* ONE ROW BUILDER PER LABEL, read by the live page and by the review of a stored export, so the
     two surfaces cannot print one label two ways. */
  function supineRow(pos) {
    return row('Supine time', pct(pos.supineFrac), supineNote(pos, '') + positionPop(pos));
  }
  /* What the share cannot say about itself (Jay MOT-1): why it is absent, or how many of its epochs
     hold no known posture. `rest` follows, so a measured night prints it alone. */
  function supineNote(pos, rest) {
    var u = pos.unknownFrac,
      why = blockWhy(pos, pos.supineFracReason);
    if (!why && typeof u === 'number' && u > 0) why = pct(u) + ' of epochs have no known posture';
    /* Tern #26073 M1 · `rest` is the caption of a measured share, so an absent share does not print
       it: "no-covered-epoch · positional-OSA target ↓" read as a target over no epoch. The row form
       passes no caption, and its population text follows the " · ". */
    if (rest && pos.supineFrac == null) return why || NO_REASON;
    return why ? why + ' · ' + rest : rest;
  }
  /* ONE QUALITY FIGURE FOR EACH STREAM, AND EACH ONE NAMES ITS STREAM (Tern #26425 R6). `sqi` grades the
     posture stream and `sqiActivity` grades the stream of the movement figures. When the two blocks
     read two sensors, a clean chest stood alone on the page above the movement of a flat wrist. */
  // more than 10 ACC rows is the rule that `compute` uses to give the movement figures to the ACC slot
  function qualityLines(v, note) {
    var one = function (q, stream) {
      return { val: q.conf == null ? '—' : num(q.conf, 2) + '×', sub: streamWords(stream) + ' · ' + note(q), measured: q.conf != null };
    };
    var out = [one(v.sqi || {}, v.positionStream)];
    if (v.positionStream === 'chestAcc' && v.streams && v.streams.acc > 10) out.push(one(v.sqiActivity || {}, 'acc'));
    return out;
  }
  function liveQualityNote(q) {
    return q.flags && q.flags.length ? q.flags.join(', ') : q.conf == null ? NO_REASON : 'clean';
  }
  function storedQualityNote(q) {
    return q.conf == null ? q.reason || 'no quality answer in this export' : 'flag list ' + NOT_STORED;
  }
  function effortPresentRow(series) {
    var presentPct = effortPresentPct(series);
    return row('Effort present', presentPct == null ? '—' : presentPct + '%', 'of recorded epochs');
  }

  /* A1 (Tern batch 62) — THE SURFACE'S OWN MEMORY. `fill` reveals a card and nothing hid one again,
     and `motiondex-app.js` clears no panel before it calls the render. A second drop therefore kept
     the first drop's numbers under a KPI grid that described the new file, and the empty-state return
     cleared the grid alone. Every panel starts hidden in `MotionDex.src.html`, so this restores the
     first-load state. `mxKpiGrid` carries no `display:none` of its own, which is why the empty-state
     sentence still shows after this clear. */
  var MX_PANELS = [
    ['mxSensorCard', 'mxSensor'],
    ['mxPositionCard', 'mxPosition'],
    ['mxEffortCard', 'mxEffort'],
    ['mxActivityCard', 'mxActivity'],
    ['mxQualityCard', 'mxQuality']
  ];
  function hidePanels() {
    for (var i = 0; i < MX_PANELS.length; i++) {
      var c = $(MX_PANELS[i][0]);
      if (c) {
        c.innerHTML = '';
        c.style.display = 'none';
      }
      var t = $(MX_PANELS[i][1]);
      if (t) t.style.display = 'none';
    }
    var kt = $('mxKPI');
    if (kt) kt.style.display = 'none';
    clearReviewChrome(); // a live render, an empty state and a second review all start with no banner
  }

  /* ── SELF-INGEST · THE REVIEW OF THIS NODE'S OWN EXPORT ──────────────────────────────────────────
     Row `2026-12-05-two-nodes-promise-a-lossless-re-load-they-never-built`, MotionDex leg; the
     pattern is the CPAPDex pass of SELF-INGEST-FOLLOWUPS-2026-07-03. It draws only when the app
     hands it the result of `MOTIONDSP.loadOwnExport`. The CSS is injected from THIS module and
     never from the `.src.html` shell.

     EVERY NUMBER IS THE STORED ONE. The cards use the same builders the live page uses, over the
     view `MOTIONDSP.reviewSummary` rebuilt from the export, so a stored value keeps its badge and
     its own absence reason. A figure the export does not carry prints a dash beside the words
     "not in this export", and nothing is summed or counted to fill it (§∅).

     The banner is built with `textContent`, so no stored string reaches an HTML sink through it. */
  var REVIEW_BANNER_ID = 'mxReviewBanner';
  var NOT_STORED = 'not in this export';

  function injectSelfIngestCSS() {
    if (typeof document === 'undefined' || document.getElementById('motion-selfingest-css')) return;
    var css =
      '.motion-review-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(255,184,77,.08);border:1px solid rgba(255,184,77,.28);font-size:13px;color:var(--text2);line-height:1.5}' +
      '.motion-review-banner .mrb-tag{display:inline-flex;align-items:center;gap:6px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#FFB84D)}' +
      '.motion-review-banner .mrb-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#FFB84D)}';
    var st = document.createElement('style');
    st.id = 'motion-selfingest-css';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }

  function clearReviewChrome() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    if ($('mxNotices')) $('mxNotices').textContent = '';
    if (global.MotionNight) global.MotionNight.clear(); // the pages of the look hold the same result
    var b = document.getElementById(REVIEW_BANNER_ID);
    if (b && b.parentNode) b.parentNode.removeChild(b);
    if (document.body && document.body.classList) document.body.classList.remove('motion-review');
  }

  // Clock Contract §5 — a floating stamp reads through getUTC* only. An absent stamp is null.
  function mxStamp(tMs) {
    if (typeof tMs !== 'number' || !isFinite(tMs)) return null;
    var d = new Date(tMs),
      p = function (n) {
        return (n < 10 ? '0' : '') + n;
      };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }

  /* The banner names the build that MADE the export, never this page's own build. A field the
     export does not carry is named as absent. A part with a count names the registry label of its badge. */
  function reviewBannerParts(review) {
    var p = (review && review.provenance) || null,
      made = p && (p.buildHash || p.manifestHash || p.build) ? String(p.buildHash || p.manifestHash || p.build) : null,
      els = review && review.elements ? review.elements.length : 0,
      noList = review ? review.eventsAbsentIn : null,
      n = review && Array.isArray(review.events) && !(noList && noList >= els) ? review.events.length : null,
      at = mxStamp(review && review.view ? review.view.t0Ms : null);
    return [
      'This is MotionDex’s own export, shown as stored and not recomputed on load. ' +
        (made ? 'The build that made it: ' + made + '. ' : 'The export names no build stamp. ') +
        (review && review.generated ? 'Written ' + review.generated + '. ' : '') +
        (review && review.scrubbed ? 'Device identifiers were scrubbed before it was written. ' : ''),
      els > 1 ? { graded: 'Stored sessions', text: 'The file stores ' + els + ' sessions, and the page shows the latest dated one. ' } : '',
      at ? 'The session on screen starts ' + at + '. ' : 'The session on screen carries no start stamp. ',
      /* A list that no session carries is named. `0` is the count of stored, empty lists. */
      n == null ? 'The export carries no posture-change event list. ' : { graded: 'Stored posture-change events', text: n + ' posture-change events are stored. ' },
      n != null && noList ? { graded: 'Stored sessions', text: noList + ' of the ' + els + ' sessions carry no event list. ' } : '',
      'The export carries no raw samples, so a figure over them reads “' + NOT_STORED + '”.'
    ];
  }
  function reviewBannerText(review) {
    return reviewBannerParts(review)
      .map(function (p) {
        return p.text || p;
      })
      .join('');
  }
  /* A count in the banner carries its badge before the sentence. The stored text is escaped. */
  function reviewBannerHtml(review) {
    return reviewBannerParts(review)
      .map(function (p) {
        return p.graded ? evBadge(p.graded) + ' ' + esc(p.text) : esc(p);
      })
      .join('');
  }

  // the share of the activity grid the node recorded, as stored; the count itself did not leave the node
  function reviewActPop(act) {
    var f = act && act.coveredFrac;
    return (typeof f === 'number' && isFinite(f) ? pct(f) + ' of the epoch grid recorded' : 'recorded share absent') + actRefused(act);
  }

  function reviewKpiHtml(v) {
    var pos = v.position || {},
      act = v.activity || {},
      eff = v.effort || {},
      // the block's own reason left the node as `accelStatsReason` (Tern #26425 R4)
      noAct = act.accelStatsReason ? absentWhyWords(act.accelStatsReason) : 'no actigraphy answer in this export',
      k = '';
    k += kpi(
      'Supine time',
      pct(pos.supineFrac),
      pos.hasData ? pos.dwellFracReason || supineNote(pos, supineCaption(v.positionStream)) : pos.reason ? absentWhyWords(pos.reason) : 'no posture answer in this export'
    );
    k += kpi('Immobile time', pct(act.immobileFrac), act.hasData ? actNote(act, act.immobileFrac, act.immobileFracReason, 'below movement threshold') : noAct);
    k += kpi('Movement index', num(act.movementIndex, 2), act.hasData ? actNote(act, act.movementIndex, act.accelStatsReason, 'per-epoch activity') : noAct);
    k += kpi(
      'Respiratory rate',
      eff.rateBrpm == null ? '—' : num(eff.rateBrpm, 1) + ' br/min',
      eff.rateBrpm == null ? respWhyWithheld(eff, respWhyWords(eff.respRateReason)) || 'no rate in this export' : respKeptNote(eff, eff.respRateMethod || 'method ' + NOT_STORED)
    );
    qualityLines(v, storedQualityNote).forEach(function (l) {
      k += kpi('Signal quality', l.val, l.sub);
    });
    return k;
  }

  // the row of the night RMS, for the live card and for the card of a loaded export
  function effortAmpRow(eff) {
    return row('Effort amplitude', num(eff.amplitudeG, 4) + ' g', 'RMS, 0.1–0.6 Hz band');
  }
  /* One HTML string per card, and `null` for a card the export stores no answer for. Pure, so the
     node lane can read the markup without a document. */
  function reviewCardsHtml(v) {
    var pos = v.position || {},
      act = v.activity || {},
      eff = v.effort || {},
      st = v.streams || {},
      out = { position: null, effort: null, activity: null, quality: null };
    if (pos.hasData) {
      var posBody = pos.dwellFracReason
        ? mxNote('⏱ Posture distribution refused', pos.dwellFracReason, 'The export stores this reason beside null posture fractions, so the strip would describe nothing.')
        : positionBar(pos.dwellFrac);
      out.position = posBody + supineRow(pos);
    }
    if (eff.hasData) {
      out.effort =
        effortSpark(eff.series) +
        row(
          'Respiratory rate',
          eff.rateBrpm == null ? '—' : num(eff.rateBrpm, 1) + ' br/min',
          eff.rateBrpm == null ? respWhyWithheld(eff, respWhyWords(eff.respRateReason)) || '' : respKeptNote(eff, eff.respRateMethod || '')
        ) +
        (eff.amplitudeG == null ? mxNote('Effort amplitude', null, 'night RMS ' + NOT_STORED) : effortAmpRow(eff)) +
        effortPresentRow(eff.series);
    }
    if (act.hasData) {
      out.activity =
        activitySpark(act.epochs) +
        (act.totalCounts == null && !act.totalCountsReason
          ? mxNote('Activity counts', null, 'night total ' + NOT_STORED)
          : row('Activity counts', num(act.totalCounts, 1), act.totalCountsReason || 'Σ dynamic g')) +
        row('Movement index', num(act.movementIndex, 2), 'per ' + (act.epochSec == null ? '—' : act.epochSec) + ' s epoch') +
        row('Immobile time', pct(act.immobileFrac), reviewActPop(act));
    }
    var q = _mxProvenanceNote(v);
    qualityLines(v, storedQualityNote).forEach(function (l) {
      q += row('Signal quality', l.val, l.sub);
    });
    q += row('Streams', 'ACC ' + mxRows(st.acc) + ' · GYRO ' + mxRows(st.gyro) + ' · MAGN ' + mxRows(st.mag) + ' · chest ' + mxRows(st.chestAcc), 'rows the parser kept, per stream');
    q += row('Recording span', mxSpan(v.durSec), 'first to last kept sample');
    out.quality = q;
    return out;
  }

  /* No night to show. The words for that are in the grid, and the grid is on a page that shows only with a
     night, so they stand above the pages too. */
  function sayNothing() {
    var top = $('mxNotices'),
      grid = $('mxKpiGrid');
    if (top && grid) top.textContent = grid.textContent;
  }

  function renderReview(review) {
    hidePanels();
    var grid = $('mxKpiGrid'),
      v = review && review.ok ? review.view : null;
    if (!v) {
      if (grid) grid.textContent = (review && review.message) || 'nothing to review';
      sayNothing();
      return;
    }
    var kt = $('mxKPI');
    if (typeof document !== 'undefined' && kt && kt.parentNode) {
      injectSelfIngestCSS();
      var ban = document.createElement('div'),
        tag = document.createElement('span'),
        dot = document.createElement('span'),
        txt = document.createElement('span');
      ban.id = REVIEW_BANNER_ID;
      ban.className = 'motion-review-banner';
      tag.className = 'mrb-tag';
      dot.className = 'mrb-dot';
      tag.appendChild(dot);
      tag.appendChild(document.createTextNode('Review mode'));
      txt.innerHTML = reviewBannerHtml(review);
      ban.appendChild(tag);
      ban.appendChild(txt);
      /* The banner is for each page, so it stands above them. A page without that place keeps the old one. */
      var top = $('mxNotices');
      if (top) top.appendChild(ban);
      else kt.parentNode.insertBefore(ban, kt);
      if (document.body && document.body.classList) document.body.classList.add('motion-review');
    }
    fillSensor(null);
    fill('mxKpiGrid', 'mxKPI', reviewKpiHtml(v));
    var cards = reviewCardsHtml(v);
    if (cards.position != null) fill('mxPositionCard', 'mxPosition', cards.position);
    if (cards.effort != null) fill('mxEffortCard', 'mxEffort', cards.effort);
    if (cards.activity != null) fill('mxActivityCard', 'mxActivity', cards.activity);
    fill('mxQualityCard', 'mxQuality', cards.quality);
    if (global.MotionNight) global.MotionNight.render(v);
  }

  /* THE SHARED SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7). The slab lives in
     `sq-table.js`, which MotionDex.src.html loads before this module. The badge hook is the one real
     dependency. `lineChart` is a NAMED REFUSAL: this node holds one rate per stream and no profile. */
  function sqBadge(id) {
    if (!global.MotionRegistry || !global.MetricRegistry) return evBadge(id);
    var e = global.MetricRegistry.entry(global.MotionRegistry.REGISTRY, id);
    return global.MetricRegistry.badge(e.evidence, e.cite);
  }
  var _sqUi = null;
  function sensorHtml(summary) {
    if (typeof SQTable === 'undefined') throw new Error('sq-table.js is absent from this page, so the signal-quality table cannot be drawn');
    if (!_sqUi)
      _sqUi = SQTable.makeTable({
        badge: sqBadge,
        lineChart: function () {
          throw new Error('MotionDex wires no drift panel: this node holds one rate per stream and no profile');
        },
        colors: {}
      });
    var sq = global.MOTIONDSP.signalQuality(summary);
    return _sqUi.sqTable(sq, sq ? null : global.MOTIONDSP.SQ_NO_CENSUS);
  }
  function fillSensor(summary) {
    var h;
    try {
      h = sensorHtml(summary);
    } catch (e) {
      // ∅ a table that cannot be drawn says so; it never leaves a silent hole above the results
      h = '<div class="mx-empty">Signal-quality table error: ' + esc((e && e.message) || String(e)) + '</div>';
    }
    fill('mxSensorCard', 'mxSensor', h);
  }

  // renderSummary(summary) → paints every section of the shared scaffold
  function renderSummary(summary) {
    hidePanels(); // A1 — BEFORE the empty-state return, which clears the grid alone
    var grid = $('mxKpiGrid');
    if (!summary || !summary.streams || (!summary.streams.acc && !summary.streams.chestAcc)) {
      if (grid) grid.innerHTML = '<div class="mx-empty">' + esc(emptyNote(summary)) + ' Drop Polar Sensor Logger <code>_ACC / _GYRO / _MAGN</code> files (Verity or H10).</div>';
      sayNothing();
      return;
    }
    var pos = summary.position || {},
      act = summary.activity || {},
      eff = summary.effort || {};

    // The sensor facts stand before every result of the session (owner, 2026-11-14).
    fillSensor(summary);

    // ── KPI grid ──
    var k = '';
    k += kpi('Supine time', pos.hasData ? pct(pos.supineFrac) : '—', supineNote(pos, supineCaption(summary.positionStream)));
    k += kpi('Immobile time', act.hasData ? pct(act.immobileFrac) : '—', actNote(act, act.immobileFrac, act.immobileFracReason, 'below movement threshold'));
    k += kpi('Movement index', act.hasData ? num(act.movementIndex, 2) : '—', actNote(act, act.movementIndex, act.accelStatsReason, 'per-epoch activity'));
    var rrKept = eff.hasData && eff.rateBrpm != null;
    k += kpi('Respiratory rate', rrKept ? num(eff.rateBrpm, 1) + ' br/min' : '—', rrKept ? respKeptNote(eff, '') : respAbsenceWhy(eff));
    qualityLines(summary, liveQualityNote).forEach(function (l) {
      k += kpi('Signal quality', l.val, l.sub);
    });
    if (grid) grid.innerHTML = k;
    var kt = $('mxKPI');
    if (kt) kt.style.display = '';

    // ── position ──
    if (pos.hasData) {
      /* §∅ — an EMPTY bar reads as "nothing happened". Over no covered epoch every fraction is
         null, each segment is skipped, and the strip drew blank. Name the reason instead. */
      var posBody = pos.dwellFracReason
        ? mxNote(
            '⏱ Posture distribution refused',
            pos.dwellFracReason,
            'No epoch in this recording carried a readable gravity vector, so every posture fraction is null and the strip would describe nothing. The dwell counts stay at zero beside a covered population of zero.'
          )
        : positionBar(pos.dwellFrac);
      fill('mxPositionCard', 'mxPosition', posBody + supineRow(pos));
    }

    // ── effort (incl. the per-epoch presence series — standalone read + the fusion's input) ──
    if (eff.hasData) {
      var e = effortSpark(eff.series);
      e += eff.rateBrpm == null ? row('Respiratory rate', '—', respAbsenceWhy(eff)) : row('Respiratory rate', num(eff.rateBrpm, 1) + ' br/min', respKeptNote(eff, ''));
      e += effortAmpRow(eff);
      // Was a SECOND row labelled 'Effort amplitude' — a coverage percentage under an amplitude
      // label and its 'RMS, 0.1–0.6 Hz band' unit context. Distinct quantity, so it gets its own
      // registry id rather than a relabel onto effortAmp.
      e += effortPresentRow(eff.series);
      fill('mxEffortCard', 'mxEffort', e);
    }

    // ── actigraphy (incl. the per-epoch movement timeline — standalone read + the §2.4 HRV-gate input) ──
    if (act.hasData) {
      var a = activitySpark(act.epochs);
      a += row('Activity counts', num(act.totalCounts, 1), act.totalCountsReason || 'Σ dynamic g');
      a += row('Movement index', num(act.movementIndex, 2), 'per 30 s epoch');
      a += row('Immobile time', pct(act.immobileFrac), actigraphyPop(act));
      fill('mxActivityCard', 'mxActivity', a);
    }

    // ── quality ──
    var qCard = liveQualityCard(summary);
    if (qCard) fill('mxQualityCard', 'mxQuality', qCard);
    if (global.MotionNight) global.MotionNight.render(summary);
  }

  /* The node's refusals LEAD this card, because they qualify every figure above them. A card that
     opened only on a quality figure would hide a refusal on the very night that earned it, so the note
     alone is enough to reveal the section. The figures open when EITHER stream has one (Tern #26553
     MT-1): a chest file with no unit hid the measured wrist, the stream rows and the span. */
  function liveQualityCard(summary) {
    var prov = _mxProvenanceNote(summary),
      lines = qualityLines(summary, liveQualityNote),
      graded = lines.some(function (l) {
        return l.measured;
      });
    if (graded || prov) {
      var q = prov;
      if (graded) {
        lines.forEach(function (l) {
          q += row('Signal quality', l.val, l.sub);
        });
        /* A5 (Tern batch 62) — these two rows were hand-built `.mx-row` markup, so they carried no
           evidence badge at all, on labels no registry could resolve. `row()` is the badged path,
           and `motiondex-registry.js` now declares both labels. §🎫: an unbadged number is a bug
           of wrong-unit severity, and a new surface inherits nothing. */
        q += row(
          'Streams',
          'ACC ' + mxRows(summary.streams.acc) + ' · GYRO ' + mxRows(summary.streams.gyro) + ' · MAGN ' + mxRows(summary.streams.mag) + ' · chest ' + mxRows(summary.streams.chestAcc),
          'rows the parser kept, per stream'
        );
        q += row('Recording span', mxSpan(summary.durSec), 'first to last kept sample');
      }
      return q;
    }
    return '';
  }

  /* The helpers A1, A5, A6 and A7 added are EXPORTED, for the reason `positionPop` is: the node
     lane executes this file with a document that returns null for every id, so a helper the
     harness cannot call is a helper no gate judges. */
  global.MOTIONUI = {
    renderSummary: renderSummary,
    positionBar: positionBar,
    effortSpark: effortSpark,
    activitySpark: activitySpark,
    effortPresentPct: effortPresentPct,
    positionPop: positionPop,
    actigraphyPop: actigraphyPop,
    refusedPop: refusedPop,
    mxSpan: mxSpan,
    mxRows: mxRows,
    absentEpochWhy: absentEpochWhy,
    respAbsenceWhy: respAbsenceWhy,
    supineNote: supineNote,
    actNote: actNote,
    respWhyWithheld: respWhyWithheld,
    respKeptWithheld: respKeptWithheld,
    respShareWords: respShareWords,
    respKeptNote: respKeptNote,
    supineCaption: supineCaption,
    qualityLines: qualityLines,
    liveQualityCard: liveQualityCard,
    renderReview: renderReview,
    reviewBannerText: reviewBannerText,
    reviewBannerHtml: reviewBannerHtml,
    reviewKpiHtml: reviewKpiHtml,
    reviewCardsHtml: reviewCardsHtml,
    injectSelfIngestCSS: injectSelfIngestCSS,
    clearReviewChrome: clearReviewChrome,
    hidePanels: hidePanels,
    sensorHtml: sensorHtml
  };
})(window);

// ESM-from-birth dual-mode (mirrors glucodex-render): the IIFE attaches window.MOTIONUI for the
// classic co-load consumers; this re-export lets the owned ESM bundle's motiondex-app.js import it.
export const MOTIONUI = window.MOTIONUI;
