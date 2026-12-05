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

  var POS_LABEL = { supine: 'Supine', prone: 'Prone', left: 'Lateral L', right: 'Lateral R', upright: 'Upright', unknown: 'Unknown' };
  var POS_ORDER = ['supine', 'left', 'right', 'prone', 'upright', 'unknown'];
  /* §🎫 — the legend IS the series, so a posture share carries the grade of its LIVE registry row,
     and EVERY share printed below now has one. Four did not: `lateralFrac` and `uprightFrac` carried
     `dormant: true` while this legend printed their numbers, and Prone and Unknown had no row at all,
     so 4 of the 5 drawn shares went out with no disc (row
     `2026-12-01-motiondex-posture-legend-surfaces-two-dormant-shares`). The registry answers it: the
     flag is gone where it was false, the grade is re-adjudicated off `classifyGravity`, and
     `proneFrac` / `unknownFrac` are declared. Lateral L and Lateral R both read `lateralFrac`,
     because one classifier produces both sides and the disc states trust, not side. 'Unknown' maps to
     `unknownFrac`, which grades the classifier's refusal count and makes no posture claim. */
  var POS_REG = {
    supine: 'Supine time',
    left: 'Lateral time',
    right: 'Lateral time',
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
  function respAbsenceWhy(eff) {
    if (!eff) return 'no chest ACC';
    if (eff.respRateReason === 'no-respiratory-effort') return 'no respiratory effort';
    if (eff.reason === 'unit-unknown') return 'ACC unit unknown';
    return 'no chest ACC';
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
  function evBadge(label, fallback) {
    return global.MotionRegistry ? global.MotionRegistry.badgeForLabel(label, fallback !== false) : '';
  }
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
    var ref = refusedPop(act && act.lowCoverageEpochs);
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

  /* A6 (Tern batch 62) — an epoch with no `moving` verdict read "not recording" whatever the cause.
     The node names the cause on the epoch itself (`reason: 'blanking-run'`, motiondex-dsp.js:1486),
     so the tooltip carries it and the reader can tell a blanked span from a stream that stopped. */
  function absentEpochWhy(e) {
    var r = e && e.reason;
    return r ? 'not recording · ' + r : 'not recording';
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
        f = dwellFrac[p] || 0;
      if (f <= 0) continue;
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
      var h = e.amp != null && maxAmp > 0 ? Math.max(8, Math.round((e.amp / maxAmp) * 100)) : 100;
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
     value would go, and the count such a state carries already sits in its own label. */
  function mxNote(label, value, sentence) {
    return '<div class="mx-row"><span>' + esc(label) + '</span>' + (value == null ? '' : '<b><code>' + esc(value) + '</code></b>') + '</div>' + '<div class="kpi-sub">' + esc(sentence) + '</div>';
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
    if (act.immobileFracReason)
      out += mxNote(
        '⏱ Immobile time refused',
        act.immobileFracReason,
        'A device-clock seam crosses this recording, so the immobile fraction over it describes no continuous stretch of signal. The em-dash above is that refusal. Movement index still stands, because a magnitude over covered epochs is not a span.'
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
            : 'The reader published no placement for them, so how many land on this axis is UNKNOWN.')
      );
    }

    // ── a device-clock STEP the parser found. A measured zero stays silent. ──
    if (typeof summary.clockResyncs === 'number' && summary.clockResyncs > 0)
      out += mxNote('📄 Device-clock steps · ' + summary.clockResyncs, null, 'The parser re-anchored the axis at each step, so an epoch index either side of one describes a different clock.');

    // ── reduced COVERAGE annotates (owner ruling 2026-09-17), so the epoch counts above read honestly ──
    if (typeof act.blankedEpochs === 'number' && act.blankedEpochs > 0)
      out += mxNote('📄 Blanked epochs · ' + act.blankedEpochs, null, 'The box called these epochs absent. The recorded-epoch counts above cover less of the night than its span.');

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

  /* A1 (Tern batch 62) — THE SURFACE'S OWN MEMORY. `fill` reveals a card and nothing hid one again,
     and `motiondex-app.js` clears no panel before it calls the render. A second drop therefore kept
     the first drop's numbers under a KPI grid that described the new file, and the empty-state return
     cleared the grid alone. Every panel starts hidden in `MotionDex.src.html`, so this restores the
     first-load state. `mxKpiGrid` carries no `display:none` of its own, which is why the empty-state
     sentence still shows after this clear. */
  var MX_PANELS = [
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
  }

  // renderSummary(summary) → paints every section of the shared scaffold
  function renderSummary(summary) {
    hidePanels(); // A1 — BEFORE the empty-state return, which clears the grid alone
    var grid = $('mxKpiGrid');
    if (!summary || !summary.streams || (!summary.streams.acc && !summary.streams.chestAcc)) {
      if (grid) grid.innerHTML = '<div class="mx-empty">' + esc(emptyNote(summary)) + ' Drop Polar Sensor Logger <code>_ACC / _GYRO / _MAGN</code> files (Verity or H10).</div>';
      return;
    }
    var pos = summary.position || {},
      act = summary.activity || {},
      eff = summary.effort || {},
      sqi = summary.sqi || {};

    // ── KPI grid ──
    var k = '';
    k += kpi('Supine time', pos.hasData ? pct(pos.supineFrac) : '—', 'positional-OSA target ↓');
    k += kpi('Immobile time', act.hasData ? pct(act.immobileFrac) : '—', 'below movement threshold');
    k += kpi('Movement index', act.hasData ? num(act.movementIndex, 2) : '—', 'per-epoch activity');
    k += kpi('Respiratory rate', eff.hasData ? num(eff.rateBrpm, 1) + ' br/min' : '—', eff.hasData ? eff.nBreaths + ' breaths' : respAbsenceWhy(eff));
    k += kpi('Signal quality', sqi.conf != null ? num(sqi.conf, 2) + '×' : '—', sqi.flags && sqi.flags.length ? sqi.flags.join(', ') : 'clean');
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
      fill('mxPositionCard', 'mxPosition', posBody + row('Supine time', pct(pos.supineFrac), positionPop(pos)));
    }

    // ── effort (incl. the per-epoch presence series — standalone read + the fusion's input) ──
    if (eff.hasData) {
      var presentPct = effortPresentPct(eff.series);
      var e = effortSpark(eff.series);
      e += row('Respiratory rate', num(eff.rateBrpm, 1) + ' br/min', eff.nBreaths + ' breaths');
      e += row('Effort amplitude', num(eff.amplitudeG, 4) + ' g', 'RMS, 0.1–0.6 Hz band');
      // Was a SECOND row labelled 'Effort amplitude' — a coverage percentage under an amplitude
      // label and its 'RMS, 0.1–0.6 Hz band' unit context. Distinct quantity, so it gets its own
      // registry id rather than a relabel onto effortAmp.
      e += row('Effort present', presentPct == null ? '—' : presentPct + '%', 'of recorded epochs');
      fill('mxEffortCard', 'mxEffort', e);
    }

    // ── actigraphy (incl. the per-epoch movement timeline — standalone read + the §2.4 HRV-gate input) ──
    if (act.hasData) {
      var a = activitySpark(act.epochs);
      a += row('Activity counts', num(act.totalCounts, 1), 'Σ dynamic g');
      a += row('Movement index', num(act.movementIndex, 2), 'per 30 s epoch');
      a += row('Immobile time', pct(act.immobileFrac), actigraphyPop(act));
      fill('mxActivityCard', 'mxActivity', a);
    }

    // ── quality ──
    /* The node's refusals LEAD this card, because they qualify every figure above them. A card that
       opened only on `sqi.conf` would hide a refusal on the very night that earned it, so the note
       alone is enough to reveal the section. */
    var prov = _mxProvenanceNote(summary);
    if (sqi.conf != null || prov) {
      var q = prov;
      if (sqi.conf != null) {
        q += row('Signal quality', num(sqi.conf, 2) + '×', sqi.flags && sqi.flags.length ? sqi.flags.join(', ') : 'clean');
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
      fill('mxQualityCard', 'mxQuality', q);
    }
  }

  /* The helpers A1, A5, A6 and A7 added are EXPORTED, for the reason `positionPop` is: the node
     lane executes this file with a document that returns null for every id, so a helper the
     harness cannot call is a helper no gate judges. */
  // ═══════════════════════════════════════════════════════════════════════════
  //  SELF-INGEST VIEW (RL-1) — a faithful, read-only VIEW of a MotionDex
  //  node-export. The pilot is `oxydex-render.js` (SELF-INGEST-2026-06-27), and
  //  the acceptance rule that governs every line here is the pilot's §2: the
  //  values shown after a reload EQUAL the export's stored values. So this file
  //  reads `review.motion` and prints it. It computes no metric, and it re-stamps
  //  no provenance.
  //  §∅ — every refusable number in this node's export carries its own REASON key
  //  (`dwellFracReason`, `immobileFracReason`, `respRateReason`, `sqiReason`,
  //  `sqiActivityReason`, `blankedEpochsReason`). A null drawn with no reason
  //  reads as a sensor that never recorded, so `mdv()` prints the reason beside
  //  the absence and never substitutes a 0 or a dash for it.
  // ═══════════════════════════════════════════════════════════════════════════
  function _mdInjectSelfIngestCSS() {
    if (typeof document === 'undefined' || document.getElementById('mx-selfingest-css')) return;
    var css =
      '' +
      '#mxReviewCard{margin:0 0 22px}' +
      '.mrv-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.28);font-size:13px;color:var(--text2,#9FB0C3);line-height:1.5}' +
      '.mrv-tag{display:inline-flex;align-items:center;gap:6px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#F59E0B)}' +
      '.mrv-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#F59E0B)}' +
      '.mrv-meta code{font-family:ui-monospace,monospace;color:var(--text2,#9FB0C3)}' +
      '.mrv-spacer{flex:1 1 auto}' +
      '.mrv-print{display:inline-flex;align-items:center;gap:7px;cursor:pointer;padding:8px 15px;border-radius:9px;border:1px solid rgba(61,224,208,.4);background:rgba(61,224,208,.12);color:var(--teal,#3DE0D0);font-size:12.5px;font-weight:700}' +
      '.mrv-card{padding:24px 26px;border-radius:14px;background:var(--surface,#10151D);border:1px solid var(--border,#1f2e45)}' +
      '.mrv-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--border,#1f2e45)}' +
      '.mrv-title{font-size:19px;font-weight:800;color:var(--text,#E6EDF5)}' +
      '.mrv-sub{font-size:13px;color:var(--text3,#5E7187)}' +
      '.mrv-sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text3,#5E7187);margin:18px 0 9px}' +
      '.mrv-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}' +
      '.mrv-kpi{padding:12px 14px;border-radius:10px;background:var(--surface2,#0C0F15);border:1px solid var(--border,#1f2e45)}' +
      '.mrv-kpi .k-lab{font-size:11px;color:var(--text3,#5E7187);margin-bottom:5px}' +
      '.mrv-kpi .k-val{font-size:21px;font-weight:800;color:var(--text,#E6EDF5)}' +
      '.mrv-kpi .k-sub{font-size:11px;color:var(--text3,#5E7187);margin-top:4px;line-height:1.45}' +
      '.mrv-kpi.is-absent .k-val{font-size:15px;font-weight:700;color:var(--text3,#5E7187)}' +
      '.mrv-tl{width:100%;border-collapse:collapse;font-size:12.5px}' +
      '.mrv-tl th{text-align:left;padding:6px 10px;color:var(--text3,#5E7187);font-weight:700;border-bottom:1px solid var(--border,#1f2e45)}' +
      '.mrv-tl td{padding:6px 10px;color:var(--text2,#9FB0C3);border-bottom:1px solid rgba(31,46,69,.5)}' +
      '.mrv-tl td code{font-family:ui-monospace,monospace}' +
      '.mrv-grey{padding:18px;border-radius:10px;border:1px dashed var(--border,#1f2e45);color:var(--text3,#5E7187);font-size:12.5px;line-height:1.5;background:repeating-linear-gradient(45deg,rgba(94,113,135,.05) 0 10px,transparent 10px 20px)}' +
      '@media print{.mrv-print,.mrv-banner .mrv-spacer{display:none !important}}';
    var st = document.createElement('style');
    st.id = 'mx-selfingest-css';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }
  function _mdEsc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function _mdFmtGen(g) {
    if (!g) return '';
    try {
      return String(g).replace('T', ' ').replace(/\..*$/, '').replace(/Z$/, ' UTC');
    } catch (_e) {
      return String(g);
    }
  }
  /* §5 — display reads getUTC*, never a local getter, so the view prints the wall clock the capture
     recorded whatever zone the reader sits in. */
  function _mdStamp(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return null;
    var d = new Date(ms);
    var p = function (n) {
      return (n < 10 ? '0' : '') + n;
    };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }
  function mdReviewBanner(review) {
    var meta = [];
    if (review.generated) meta.push('exported ' + _mdEsc(_mdFmtGen(review.generated)));
    var bh = review.provenance && (review.provenance.buildHash || review.provenance.manifestHash);
    if (bh) meta.push('build <code>' + _mdEsc(String(bh).slice(0, 12)) + '</code>');
    if (review.multiNight) meta.push(review.elements.length + ' sessions');
    if (review.scrubbed) meta.push('scrubbed for sharing');
    return (
      '<div class="mrv-banner"><span class="mrv-tag"><span class="mrv-dot"></span>Review mode</span>' +
      '<span>These values come from the export and were NOT recomputed.</span>' +
      (meta.length ? '<span class="mrv-meta">' + meta.join(' · ') + '</span>' : '') +
      '<span class="mrv-spacer"></span>' +
      '<button class="mrv-print" type="button" id="mxReviewPrint">⎙ Print</button></div>'
    );
  }
  /* ONE value formatter for the whole view, and the only place a null is drawn. It returns the
     ABSENCE and its reason, so no caller can quietly turn an unmeasured share into a 0. */
  function mdv(val, unit, dec, reason) {
    if (val == null || typeof val !== 'number' || !isFinite(val))
      return { absent: true, text: 'not measured', sub: reason ? String(reason) : 'the export carries no value and no reason for this field' };
    var d = typeof dec === 'number' ? dec : 0;
    return { absent: false, text: val.toFixed(d) + (unit || ''), sub: null };
  }
  /* §🎫 — the badge LEADS the label, exactly as the live `kpi()` helper does, and the disc comes
     from the node registry row the tile prints. `key` names that row, so a tile whose prose label is
     not the registry's own label still carries the declared grade instead of a fabricated one. */
  function _mdKpi(lab, v, sub, key) {
    var b = evBadge(key || lab);
    return (
      '<div class="mrv-kpi' +
      (v.absent ? ' is-absent' : '') +
      '"><div class="k-lab">' +
      (b ? '<span class="kpi-ev">' + b + '</span>' : '') +
      _mdEsc(lab) +
      '</div><div class="k-val">' +
      _mdEsc(v.text) +
      '</div>' +
      '<div class="k-sub">' +
      _mdEsc(v.absent ? v.sub : sub || '') +
      '</div></div>'
    );
  }
  /* A coverage share ANNOTATES (owner ruling 2026-09-17), so it is prose beside the tiles and never
     a value tile of its own: the registry declares no coverage row, and a tile with a fabricated
     disc would claim a grade the node never gave the number. */
  function _mdCov(lab, frac, n, nLab) {
    var parts = [];
    parts.push(typeof frac === 'number' && isFinite(frac) ? lab + ' ' + (frac * 100).toFixed(1) + ' %' : lab + ' not measured');
    if (typeof n === 'number' && isFinite(n)) parts.push(n + ' ' + nLab);
    return parts.join(' · ');
  }
  function mdReviewKpis(review) {
    var m = review.motion || {};
    var pct = function (frac) {
      return typeof frac === 'number' && isFinite(frac) ? frac * 100 : null;
    };
    var dw = m.dwellFrac && typeof m.dwellFrac === 'object' ? m.dwellFrac : null;
    /* `dwellFrac` is a POSTURE-KEYED object, never a scalar, so every share is read through its own
       key. Reading it as one number printed an absence over a dwell track the export carries. */
    var k = '';
    POS_ORDER.forEach(function (pos) {
      var share = dw ? dw[pos] : null;
      k += _mdKpi(POS_LABEL[pos], mdv(pct(share), ' %', 1, m.dwellFracReason || 'the export carries no dwell track for this recording'), 'share of the covered posture grid', POS_REG[pos]);
    });
    k += _mdKpi(
      'Immobile time',
      mdv(pct(m.immobileFrac), ' %', 1, m.immobileFracReason || 'the export carries no actigraphy epoch grid'),
      'share of the actigraphy epochs with no movement',
      'immobileFrac'
    );
    k += _mdKpi('Movement index', mdv(m.movementIndex, '', 2, 'the export carries no actigraphy epoch grid'), 'counts per epoch', 'movementIndex');
    k += _mdKpi(
      'Respiratory rate',
      mdv(m.respRateBrpm, ' brpm', 1, m.respRateReason || 'the export states no respiratory rate and no reason'),
      m.respRateMethod ? 'method ' + m.respRateMethod : '',
      'respRate'
    );
    k += _mdKpi('Signal quality', mdv(m.sqi, '×', 2, m.sqiReason || 'the export states no motion SQI and no reason'), 'the conf this node put on the bus', 'sqiConf');
    var cov =
      _mdCov('posture grid covered', m.dwellCoveredFrac, m.dwellCoveredEpochs, 'epoch(s) kept') +
      ' · ' +
      _mdCov('actigraphy grid covered', m.coveredFrac, m.lowCoverageEpochs, 'epoch(s) under the floor');
    return '<div class="mrv-kpis">' + k + '</div><div class="mrv-sub">' + _mdEsc(cov) + '</div>';
  }
  function mdReviewTimeline(events) {
    var evs = Array.isArray(events) ? events : [];
    if (!evs.length) return '<div class="mrv-grey">The export carries no <code>ganglior_events</code>. An empty list is not a quiet night: it says this node placed no impulse.</div>';
    var rows = evs
      .slice(0, 60)
      .map(function (e) {
        var when = e && typeof e.tMs === 'number' && isFinite(e.tMs) ? _mdStamp(e.tMs) : e && e.t ? String(e.t) : null;
        return '<tr><td><code>' + _mdEsc(when || 'unplaceable') + '</code></td><td>' + _mdEsc((e && e.impulse) || '') + '</td><td>' + _mdEsc(e && e.conf != null ? e.conf : '') + '</td></tr>';
      })
      .join('');
    return (
      '<table class="mrv-tl"><thead><tr><th>Time</th><th>Impulse</th><th>conf</th></tr></thead><tbody>' +
      rows +
      '</tbody></table>' +
      (evs.length > 60 ? '<div class="mrv-sub">' + (evs.length - 60) + ' further event(s) in the export</div>' : '')
    );
  }
  function mdGreyedPanel(title, why) {
    return '<div class="mrv-sec">' + _mdEsc(title) + '</div><div class="mrv-grey">' + _mdEsc(why) + '</div>';
  }
  /* The view. It paints into `#mxReviewCard`, which it creates above the KPI scaffold, and it hides
     every compute panel, because a reloaded export has no recomputed result behind those cards. */
  function mdReviewView(review) {
    if (typeof document === 'undefined' || !review || !review.ok) return '';
    _mdInjectSelfIngestCSS();
    hidePanels();
    var m = review.motion;
    var rec = review.recording || {};
    var span = typeof rec.durSec === 'number' && isFinite(rec.durSec) ? (rec.durSec / 3600).toFixed(2) + ' h' : 'span not measured';
    var html =
      mdReviewBanner(review) +
      '<div class="mrv-card"><div class="mrv-head"><div class="mrv-title">MotionDex — stored session</div>' +
      '<div class="mrv-sub">' +
      _mdEsc((_mdStamp(rec.startEpochMs) || 'start not measured') + ' · ' + span) +
      '</div></div>';
    if (!m) {
      html += '<div class="mrv-grey">This MotionDex export carries no <code>motion</code> block, so there is nothing to show. The envelope is valid; its clinical payload is absent.</div>';
    } else {
      html += '<div class="mrv-sec">Stored summary</div>' + mdReviewKpis(review);
      html += '<div class="mrv-sec">Ganglior events</div>' + mdReviewTimeline(review.events);
      html += mdGreyedPanel(
        'Raw streams',
        'A node-export carries no samples, so the posture, effort and actigraphy traces cannot be drawn from it. Drop the raw accelerometer file to recompute them.'
      );
    }
    html += '</div>';
    var card = document.getElementById('mxReviewCard');
    if (!card) {
      card = document.createElement('div');
      card.id = 'mxReviewCard';
      var anchor = document.getElementById('mxKPI');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(card, anchor);
      else (document.body || document.documentElement).appendChild(card);
    }
    card.innerHTML = html;
    card.style.display = '';
    var pb = document.getElementById('mxReviewPrint');
    if (pb)
      pb.addEventListener('click', function () {
        if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
      });
    return html;
  }
  function mdClearReview() {
    if (typeof document === 'undefined') return;
    var card = document.getElementById('mxReviewCard');
    if (card) {
      card.innerHTML = '';
      card.style.display = 'none';
    }
  }
  global.MOTIONUI = {
    renderSummary: renderSummary,
    reviewView: mdReviewView, // SELF-INGEST (RL-1) — the read-only view of a stored export
    reviewBanner: mdReviewBanner,
    reviewKpis: mdReviewKpis,
    reviewTimeline: mdReviewTimeline,
    reviewValue: mdv, // pure: the one place an absence is drawn, so a gate can reach it
    clearReview: mdClearReview,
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
    hidePanels: hidePanels
  };
})(window);

// ESM-from-birth dual-mode (mirrors glucodex-render): the IIFE attaches window.MOTIONUI for the
// classic co-load consumers; this re-export lets the owned ESM bundle's motiondex-app.js import it.
export const MOTIONUI = window.MOTIONUI;
