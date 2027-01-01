/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   EEGDex · RENDER  (eegdex-render.js)
   ────────────────────────────────────────────────────────────────────────
   Paints the single-channel EEG summary from EEGDSP.compute() into the
   SHARED fleet scaffold (ans-design.css): a .kpi-grid of .kpi tiles plus
   .card sections for the hypnogram, the band shares and the quality block,
   each revealed with its .section-title. The markup mirrors the fleet's
   kpi() (the badge LEADS the label inside .kpi-label > .kpi-ev) so EEGDex
   reads as a fleet member.

   Every surfaced number carries an evidence badge (COVERAGE MANDATE) from
   EegRegistry.badgeForLabel, so every label below is either a registry abbr
   or a term on the registry's meta denylist. A label that is neither would
   MINT an 'experimental' badge for a metric the registry never graded, which
   is a fabricated grade rather than a missing one.

   This file paints refusals as first-class rows. A metric this engine cannot
   measure shows an em dash and ITS OWN reason, never a zero and never a
   borrowed reason (§∅).
   ESM-from-birth dual-mode: attaches window.EEGUI + re-exports it.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  /* Column height encodes stage DEPTH, so the series reads as a hypnogram and not as a bar chart.
     The classes and the hex values live in EEGDex.src.html; this table is the mirror the legend
     needs, because a legend dot cannot carry a CSS class that sets its height. */
  var STAGE_CLASS = { wake: 'eg-ep-wake', light: 'eg-ep-light', deep: 'eg-ep-deep', REM: 'eg-ep-rem' };
  var STAGE_COLOR = { wake: '#F0A860', REM: '#A78BFA', light: '#3DE0D0', deep: '#5EC8B0' };
  var STAGE_ORDER = ['wake', 'REM', 'light', 'deep'];

  /* FOUR CLASSES AND NOT FIVE STAGES (board #8966 rule 4). The one stage source names `wake`,
     `light`, `deep` and `REM`, so these are the only keys any figure here draws. `light` is NOT N1
     and NOT N2: no height, hue or label on this surface maps it onto either, and the hover carries
     the class name the model wrote. The five-stage ladder this table replaced went with the
     band-power stager. */

  /* BAND_LABEL holds the registry ABBRS, so each row badges from the registry grade. BAND_EDGE
     states the edges the CODE uses (eegdex-dsp.js BANDS), half-open as it bands them. */
  var BAND_ORDER = ['delta', 'theta', 'alpha', 'sigma', 'beta'];
  var BAND_LABEL = { delta: 'δ rel', theta: 'θ rel', alpha: 'α rel', sigma: 'σ rel', beta: 'β rel' };
  var BAND_EDGE = { delta: '[0.5, 4) Hz', theta: '[4, 8) Hz', alpha: '[8, 12) Hz', sigma: '[12, 16) Hz', beta: '[16, 30) Hz' };

  /* The three refused metrics, with the SAME reason keys the DSP publishes (EEGDSP.REFUSALS). A key
     this table does not know prints the raw reason rather than a friendly sentence, because an
     unknown reason is still the honest one.

     `spindleDensity` LEFT this table when the detector landed: it is a measured row below, and a
     surface that still refused it would say the engine cannot see what it now counts. */
  var REFUSAL_LABEL = { contactPct: '% Contact', frontalAsym: 'FAA' };
  var REFUSAL_ORDER = ['contactPct', 'frontalAsym'];
  var REFUSAL_WHY = {
    'no-contact-sidecar': 'no contact sidecar — the headband montage this metric needs is not ingested',
    'single-channel-ingest': 'one EEG channel — the frontal pair this metric needs is absent'
  };

  /* ∅ · WHY AN ARCHITECTURE NUMBER IS ABSENT, in the reader's words. The DSP's reason keys are the
     authority and this map only translates them; an untranslated key prints raw. */
  var ARCH_WHY = {
    'no-scored-epoch': 'no epoch was scored',
    'no-sleep-epoch': 'no epoch was scored as sleep',
    'no-sleep-onset': 'sleep never began in this recording',
    'no-rem-epoch': 'no epoch was scored REM',
    'under-two-scored-epochs': 'under two scored epochs, so no transition exists',
    'record-began-asleep': 'the first scored epoch is already sleep, so nothing measured how long sleep took to begin',
    'onset-unobserved': 'epochs that nobody scored come before the first sleep seen, so the true onset is unknown',
    'unknown-stage-name': 'the stage model gave a name that this page does not know, so no figure is computed',
    'scored-minority-of-record': 'the unscored epochs outnumber the scored ones, so a share over the scored epochs describes the minority of the record'
  };

  /* ∅ · WHY A SPINDLE, SLOW-WAVE OR BAND RESULT IS ABSENT, in the reader's words. The engine's keys are
     the authority, so an untranslated key prints raw. */
  var RESULT_WHY = {
    'no-samples': 'the record holds no samples',
    'no-sample-rate': 'the record states no sample rate',
    'no-hypnogram': 'the night has no stage series, so no epoch was searched',
    'no-staged-epoch': 'no epoch has a stage, so no epoch was searched',
    'no-stage-at-all': 'no epoch has a stage',
    'no-staged-nrem-epoch': 'no epoch was scored light or deep, so no epoch was searched',
    'no-baseline-in-any-staged-epoch': 'no light or deep epoch has a signal level to compare with',
    'every-staged-epoch-too-short': 'every light or deep epoch is too short to hold a spindle',
    'no-eligible-staged-epoch': 'each light or deep epoch is too short or has no signal level to compare with',
    'no-spindle-answer': 'this summary carries no spindle answer',
    'no-epoch-of-stage': 'this night has no epoch of this stage',
    'no-spectrum-in-stage': 'no epoch of this stage has a spectrum',
    'no-epoch-bands': 'the band powers and the stages do not cover the same epochs',
    'no-sleep-onset': 'sleep never began in this recording',
    'under-two-nrem-stretches': 'under two NREM stretches are long enough to measure, so there is no trend',
    'no-first-stretch-power': 'the first NREM stretch has no delta power to compare with',
    'no-swa-answer': 'this summary carries no slow-wave trend',
    'no-analyzable-epoch': 'no epoch has a spectrum',
    'no-band-power': 'the five bands hold none of this night’s power',
    'no-epoch-with-theta-power': 'no epoch has theta power to divide by',
    'no-epoch-with-a-spectral-edge': 'no epoch has a spectral edge'
  };
  function resultWhy(key, absent) {
    return key ? RESULT_WHY[key] || key : absent || 'absent, with no reason given';
  }

  /* The words of `no-staged-epoch` are about the search for spindles, so the slow-wave trend has its own.
     An export of an earlier build holds `no-sleep-onset` also when no epoch has a stage. Nobody knows then
     if sleep began, so the page names the absent stages for that file too. */
  function swaReason(summary) {
    var r = summary && summary.swa && summary.swa.reason,
      hyp = (summary && summary.hypnogram) || [];
    var none =
      hyp.length > 0 &&
      hyp.every(function (e) {
        return e.stage == null;
      });
    return r === 'no-staged-epoch' || (r === 'no-sleep-onset' && none) ? 'no-stage-at-all' : r;
  }

  /* The minutes a spindle rate divides by. The engine divides by the COVERED minutes, so the page
     prints those. An older export carries the span only, and the text then says that. */
  function spindleMinutes(pop) {
    if (pop && pop.coveredMin != null) return num(pop.coveredMin, 1) + ' measured NREM min';
    if (pop && pop.eligibleMin != null) return num(pop.eligibleMin, 0) + ' staged NREM min; the measured minutes are not stated';
    return 'an unstated number of NREM min';
  }
  function spindleStage(byStage, k) {
    return k + ' ' + (byStage[k] == null ? '— (no ' + k + ' epoch was searched)' : num(byStage[k], 2));
  }

  /* The twelve architecture rows, in the order a reader walks a night: how much, how well, of what,
     how long until, how broken. Each entry is [registry abbr, key, decimals, suffix]. The abbr IS
     the badge key, so a row whose label is not a registry abbr would mint nothing and the coverage
     gate would catch it. */
  var ARCH_ROWS = [
    ['TST', 'TST', 2, ' h'],
    ['SE', 'SE', 1, ' %'],
    ['Wake %', 'wakePct', 1, ' %'],
    ['Light %', 'lightPct', 1, ' %'],
    ['Deep %', 'deepPct', 1, ' %'],
    ['REM %', 'remPct', 1, ' %'],
    ['SOL', 'latencySleepMin', 1, ' min'],
    ['REM Lat', 'latencyRemMin', 1, ' min'],
    ['WASO', 'wasoMin', 1, ' min'],
    ['Awak', 'awakenings', 0, ''],
    ['Shifts', 'stageShifts', 0, ''],
    ['REM Per', 'remPeriods', 0, '']
  ];

  /* A RECORD LONGER THAN ONE NIGHT SAYS SO (residue 2026-12-18-eegdex-day-long-record-read-as-one-night).
     The architecture reads the whole record as ONE sleep period. On a day-long record the wake of the
     day then counts as wake after sleep onset, and a nap sets the sleep latency. The record is one
     continuous stretch, so the 2026-09-17 ruling applies: the figures stay and the page names the span.

     12 h IS A PAGE RULE, half a civil day. Nothing fitted or validated it, and it is no clinical limit. It only
     decides when the note prints, and no figure on the page depends on it. */
  var ONE_NIGHT_MAX_H = 12;

  function longRecordNote(summary) {
    if (!summary || summary.nEpochs == null || !isFinite(summary.nEpochs)) return '';
    var h = (summary.nEpochs * (summary.epochSec || 30)) / 3600;
    if (!(h > ONE_NIGHT_MAX_H)) return '';
    return (
      '<p class="chart-note">\u26a0 This record covers ' +
      num(h, 1) +
      ' h, and this page reads it as one night. Wake during the day counts as WASO and lowers SE, and a nap can set SOL and REM Lat. Cut the record to the night before you read these figures. The 12 h limit for this note is a page rule, not a validated limit.</p>'
    );
  }

  /* THE CAUTION OF THE TWELVE SUMMARIES (board #25316, #25469; the words are Tern's). A study on a public pool
     held each summary against a pre-stated agreement rule, and none met it. The line stands above the
     figures and removes none of them. It prints only when a figure that it names is present: over a card of
     dashes there is no value to read as an estimate. */
  function archCautionNote(summary) {
    var a = (summary && summary.architecture) || {};
    for (var i = 0; i < ARCH_ROWS.length; i++) {
      if (a[ARCH_ROWS[i][1]] != null) {
        return '<p class="chart-note">On a pool of 497 laboratory nights, none of these twelve summaries met the agreement rule of our study of December 2026. No night came from a headband at home. Read these values as estimates.</p>';
      }
    }
    return '';
  }

  /* The short line below the tiles, for the five tiles that repeat a row of that card. It sits INSIDE the grid
     and spans it, so the fill that clears the tiles also clears the line. */
  var TILE_CAUTION_KEYS = ['TST', 'SE', 'lightPct', 'deepPct', 'remPct'];
  function tileCautionNote(summary) {
    var a = (summary && summary.architecture) || {};
    for (var i = 0; i < TILE_CAUTION_KEYS.length; i++) {
      if (a[TILE_CAUTION_KEYS[i]] != null) {
        return '<p class="chart-note" style="grid-column:1/-1">Sleep time, sleep efficiency and the stage shares are estimates. The All Numbers page gives the reason.</p>';
      }
    }
    return '';
  }

  function num(v, d) {
    return v == null || !isFinite(v) ? '—' : (+v).toFixed(d == null ? 1 : d);
  }

  // a power below 1 keeps four significant digits: in a file in mV or V, fixed decimals print it as 0
  function pow(v) {
    return v == null || !isFinite(v) ? '—' : v === 0 || Math.abs(v) >= 1 ? (+v).toFixed(3) : (+v).toPrecision(4);
  }

  function pct(v, d) {
    return v == null || !isFinite(v) ? '—' : (+v).toFixed(d == null ? 1 : d) + ' %';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function $(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  /* ── THE FILE'S ONE HTML SINK ─────────────────────────────────────────────────────────────────
     Every builder below returns markup, so exactly one place has to put markup into the DOM. The
     fleet's shape is that the sink stays in a SINGLE helper rather than at each call site, and a
     test group asserts that of `sensor-trio-night.js` for the same reason: one sink is a line a
     reviewer can hold in their head.

     WHY IT IS SAFE, which `tools/xss-sink-gate.mjs` cannot see across a function boundary (its own
     LIMITS paragraph says so): every value the builders interpolate passes through `esc()` or a
     number formatter, and the only raw markup is `MetricRegistry.badge()` output through
     `evBadge()`. The two device-supplied strings — the EDF channel label and its physical dimension
     — reach HTML only through `row()` and `kpi()`, which escape them. Escaping HERE would escape
     the markup itself, so the gate's remedy does not apply to this line; it is named in that
     gate's ALLOW table with this reason, and the gate reds if the line ever stops existing. */
  function setHTML(el, html) {
    el.innerHTML = html;
  }

  /* THE ONE LIST OF THE ELEVEN SLOTS THE PAGE DECLARES — [content id, heading id]. The KPI grid and ten
     cards. `renderSummary` clears every one on every road before it fills what the new summary has, and
     the app's Clear all reads the same list, so a fourth caller cannot miss a card (Tern batch 65, A1/A2). */
  var SUMMARY_SLOTS = [
    ['egKpiGrid', 'egKPI'],
    ['egHypnoCard', 'egHypno'],
    ['egArchCard', 'egArch'],
    ['egBandsCard', 'egBands'],
    ['egSpectroCard', 'egSpectro'],
    ['egBandTimeCard', 'egBandTime'],
    ['egSwaCard', 'egSwa'],
    ['egRasterCard', 'egRaster'],
    ['egAbsenceCard', 'egAbsence'],
    ['egQualityCard', 'egQuality'],
    ['egSqTableCard', 'egSqTable']
  ];

  function clearSummary() {
    /* A clear ends a review too: the banner leaves with the stored night it described, so a
       recording dropped next is never read under a "not recomputed" sentence. */
    clearReviewChrome();
    for (var i = 0; i < SUMMARY_SLOTS.length; i++) {
      var c = $(SUMMARY_SLOTS[i][0]);
      if (c) {
        setHTML(c, '');
        if (SUMMARY_SLOTS[i][0] !== 'egKpiGrid') c.style.display = 'none';
      }
      var t = $(SUMMARY_SLOTS[i][1]);
      if (t) t.style.display = 'none';
    }
    pages(null);
  }

  /* THE PAGES READ THE SAME NIGHT. `body.has-data` tells the shell that a night is on the page, and
     `eegdex-night-render.js` draws the cards and the time lines from the same summary. A host with no
     body, as in the Node lane, has no pages. */
  function pages(summary, truth, review) {
    var b = typeof document !== 'undefined' && document.body;
    if (!b || !b.classList) return;
    b.classList[summary ? 'add' : 'remove']('has-data');
    if (!global.EEGNight) return;
    if (summary) global.EEGNight.render(summary, truth, review);
    else global.EEGNight.clear();
  }

  function fill(cardId, titleId, html) {
    var c = $(cardId);
    if (c) {
      setHTML(c, html);
      c.style.display = '';
    }
    var t = $(titleId);
    if (t) t.style.display = '';
  }

  /* `fallback !== false` is load-bearing, and MotionDex measured why: a hardcoded `false` fails OPEN
     and renders the numbers UNBADGED. The default stays ON, so a label this node forgot to register
     is loud instead of silent. */
  function evBadge(label, fallback) {
    return global.EegRegistry ? global.EegRegistry.badgeForLabel(label, fallback !== false) : '';
  }

  /* fleet .kpi tile — badge LEADS the label inside .kpi-label > .kpi-ev (the cohesion-gated pattern) */
  /* `absent` is the reason of an unmeasured value. A tile whose value is the dash prints that reason in
     place of its unit sentence, so a refused tile names why instead of describing a number it lacks
     (Tern batch 65, A3). */
  var NO_STAGER = { 'no-stage-model': 'no stage model read this record' };
  function analyzableSub(q, text) {
    return q && q.analyzablePct == null && q.analyzablePctReason ? NO_STAGER[q.analyzablePctReason] || q.analyzablePctReason : text;
  }

  // the samples after the last whole epoch reach no epoch, no band and no stage (JAY-EEG-2)
  function tailNote(q) {
    return q && q.tailSec > 0 ? 'the last ' + num(q.tailSec, q.tailSec < 0.1 ? 3 : 1) + ' s fill no whole epoch, so no figure reads them' : '';
  }

  /* ── ESA-1 · THE SCORED COUNT TRAVELS WITH THE ANSWER, AND NOW THE SURFACE PRINTS IT ───────────
     Kestrel ruling #13662 rests on two legs: the count rides the answer, and the surface says it.
     `sleepArchitecture` already returns `scored` and divides TST and SE by it, so one scored epoch
     of 960 published a share over a population of one while the tile said only "of scored epochs".
     ESF-1 (#7368) refuses that share once the unscored epochs outnumber the scored ones. This is
     the ANNOTATE half of the owner ruling of 2026-09-17: the tile names the epochs it scored.
     ∅ An uncounted population prints `—`, never `0`: a night that scored nothing has a count of 0,
     and the two must not read alike. One builder, because `renderSummary` and `renderReview` draw
     the same strip from different objects and a second copy drifts. */
  function scoredSubs(v, epochSec) {
    var q = (v && v.quality) || {},
      sc = q.scoredEpochs == null ? '\u2014' : q.scoredEpochs,
      tot = !v || v.nEpochs == null ? '\u2014' : v.nEpochs;
    return {
      analyzable: analyzableSub(q, sc + ' of ' + tot + ' epochs scored'),
      TST: 'sleep epochs \u00d7 ' + (epochSec || '\u2014') + ' s, of ' + sc + ' scored',
      SE: 'of ' + sc + ' scored epochs, not of the span'
    };
  }

  function kpi(label, val, sub, absent) {
    var b = evBadge(label);
    if (val === '—' && absent) sub = absent;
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
    return '<div class="eg-row"><span>' + evBadge(label) + ' ' + esc(label) + '</span><b>' + esc(val) + (sub ? '</b> <span class="kpi-sub">' + esc(sub) + '</span>' : '</b>') + '</div>';
  }

  /* HOW THE STAGED CHANNEL WAS CHOSEN, in words (row
     `2026-11-30-eegdex-channel-pick-follows-edf-header-order`). The ingest names its rule and every
     label the EEG pattern matched; a file with two derivations then says so beside the one it staged.
     A summary that carries no rule prints nothing, never a guessed rule. */
  var CHANNEL_RULE_TEXT = {
    'first-eeg-label-in-header-order': 'first EEG label in the header order',
    'eeg-word-before-electrode-name': 'the word EEG in the label, before a bare electrode name',
    'first-electrode-in-packing-order': 'first electrode in the device packing order',
    named: 'named by the reader'
  };
  function channelRuleNote(summary) {
    if (!summary || !summary.channelRule) return '';
    var text = CHANNEL_RULE_TEXT[summary.channelRule] || summary.channelRule;
    var others = (summary.channelCandidates || []).filter(function (l) {
      return l !== summary.channel;
    });
    return others.length ? text + '; the file also carries ' + others.join(', ') : text;
  }

  /* §🔒.5 — the clock has ONE formatter. This file never builds a second one: with EEGDSP absent the
     cell reads as an em dash, which is an absent stamp and not a guessed one. */
  function clock(tMs) {
    if (tMs == null) return '—';
    return global.EEGDSP && typeof global.EEGDSP.fmtClock === 'function' ? global.EEGDSP.fmtClock(tMs) : '—';
  }

  /* The start of a RECORDING carries its date: two nights that begin at 23:10 are not one night. The
     floating `tMs` reads back through UTC only (§🔒.5). An absent start stays one dash, with no date. */
  function startStamp(tMs) {
    var d = new Date(Number.isFinite(tMs) ? tMs : NaN);
    if (Number.isNaN(d.getTime())) return '—'; // no stamp, or a number that no date can hold
    var two = function (n) {
      return String(n).padStart(2, '0');
    };
    var c = clock(tMs);
    return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + (c === '—' ? '' : ' ' + c);
  }

  /* ── THE HYPNOGRAM ────────────────────────────────────────────────────────────────────────────
     One column per epoch, at that class's depth. An epoch with no class is HATCHED at full height
     rather than drawn at some class's height: §∅, an absence has no depth, and a column drawn at
     wake's height would read as a scored wake epoch.

     THE STRIP FITS ITS CARD AT ANY PAGE WIDTH (owner order 2026-11-25, board #8966 rule 9). Two
     mechanisms, and both are needed. The CSS gives every column `flex:1 1 0` with no minimum and
     hides the overflow, so N columns always divide the card's own width. That alone leaves an 8 h
     night drawing 960 columns under one pixel each, where a single hatched absence disappears into
     its neighbours — a §∅ failure on the screen rather than in the data. So above `EG_MAX_COLS`
     the strip MERGES epochs into a column and the note says how many it merged.

     A MERGED COLUMN TAKES THE MOST COMMON CLASS, AND AN ABSENCE WINS A TIE. A bin of four holding
     two scored epochs and two refusals draws hatched, because an absence that loses a coin toss is
     an absence the reader never sees. The per-epoch series travels in the export, which is where a
     reader holds every epoch. */
  var EG_MAX_COLS = 480;

  /* Epochs per drawn column: 1 until the series asks for more columns than the cap. */
  function hypPer(n) {
    return n > EG_MAX_COLS ? Math.ceil(n / EG_MAX_COLS) : 1;
  }

  /* The most common class over [from, to), where `null` is a candidate and WINS every tie. */
  function hypModal(stages, from, to) {
    var tal = {},
      nul = 0,
      best = null,
      bestN = 0,
      i,
      k;
    for (i = from; i < to; i++) {
      /* An ABSENT epoch never enters `tal`: it goes to `nul`, and `nul` wins every tie below. */
      if (stages[i] == null) nul++;
      else tal[stages[i]] = (tal[stages[i]] || 0) + 1; /* absence-ok: a tally counts, so an unseen class starts at a legal zero */
    }
    for (k in tal) {
      if (tal[k] > bestN) {
        bestN = tal[k];
        best = k;
      }
    }
    return nul >= bestN ? null : best;
  }

  /* One strip of columns over a stage series, binned by `per`. `hover(from, to, cls)` names the
     column, so the scored strip and the generator's plan can say different things about one grid. */
  function hypStrip(stages, per, hover) {
    var out = '',
      from,
      to,
      cls;
    for (from = 0; from < stages.length; from += per) {
      to = Math.min(stages.length, from + per);
      cls = per === 1 ? stages[from] : hypModal(stages, from, to);
      out += '<div class="eg-ep ' + (cls == null ? 'eg-ep-nul' : STAGE_CLASS[cls] || 'eg-ep-nul') + '" title="' + esc(hover(from, to, cls)) + '"></div>';
    }
    return out;
  }

  /* WHO STAGED IT, ON THE SURFACE, ALWAYS (board #8966 rule 2). The series is one model's output,
     so the strip names the model id and the first 16 characters of its file hash. A reader holding
     two nights can then tell whether one model or two scored them. An absent source is said, never
     guessed. */
  /* WHICH OF THE TWO ENGINES READ THE FILE, in the reader's own words. The node evaluates two
     model schemas now, and the two answer differently on the same night, so a reader holding a
     number from this series must be able to see which one produced it without opening the file.
     An engine the summary does not name reads `model`, never a guess at one of the two. */
  var ENGINE_WORD = { net: 'fitted net' };

  /* THE RELEASED NAME OF A SHIPPED MODEL, FIRST ON THE LINE. The digest the strip prints is the pin
     of the lab file the model was converted from, and no reader can fetch that file. A model that a
     public release holds is named by its release name and the digest of the released file, so a
     reader can check the strip against the release. The key is the model id AND the lab pin, so a
     file that carries the id over other weights gets no release name. The record behind the entry is
     tests/vectors/eegdex-klimbat-small-net.json: every weight equal after rounding to 6 significant
     digits. The release manifest of Klimbat v0.1.0 to v0.4.0 states the file digest. */
  var RELEASED = {
    'eeg-net-f6g-mix-2026-11-28|e88c37c57400bbe1': { name: 'Klimbat eeg-small-net', fileSha16: '2139b6f9cea09149' }
  };

  function releasedAs(src) {
    return (src && src.id && src.sha16 && RELEASED[src.id + '|' + src.sha16]) || null;
  }

  function modelLine(summary) {
    var src = summary && summary.stageSource;
    if (!src) return 'this summary names no stage source';
    if (src.kind === 'given') return 'the stage series was supplied to this node, which measured none of it';
    if (src.kind !== 'model') return 'no model file reached this node' + (src.err && src.err !== 'no model file reached this node' ? ' — ' + src.err : '');
    var rel = releasedAs(src);
    var own = (ENGINE_WORD[src.engine] || 'model') + ' ' + (src.id || 'unnamed');
    if (rel) return rel.name + ' · released file ' + rel.fileSha16 + ' · ' + own + ', its weights rounded to 6 digits';
    return own + ' · file ' + (src.sha16 || 'hash absent');
  }

  /* THE POSITION INPUT, in words (row `2026-12-22-the-eeg-stage-net-reads-a-part-night-as-a-whole-night`).
     The model reads one input that is no signal: the place of the epoch in the night, as `i / n` over
     the epochs of the RECORDING (`eegdex-stage-model.js` `_rows`). The fit read whole nights. This node
     cannot know that a recording is a part of a night, so it sets no limit of length and prints no
     number: it says what the model assumed, on each night that a model staged. A given series and a
     night with no model read no position, so they get no sentence. */
  function positionNote(summary) {
    var src = summary && summary.stageSource;
    if (!src || src.kind !== 'model') return '';
    return 'The model also reads the place of each epoch in the night, and it takes that place from this recording alone, from its first epoch to its last. The fit read whole nights. A recording of a part of a night is thus read as a whole night, and some of its epochs can get a different class than the whole night gives them.';
  }

  /* THE SIGN OF THE CHANNEL (board #28720). No reader of this node learns it: an EDF label can name the order
     of two electrodes and the node does not judge that text, and the raw frame reader states no sign. A
     count of 0 is not a proof that the sign is right, and the sentence says so. An export from before this
     field carries no count, and the text then says that. */
  var SIGN_WHY = {
    'sign-pass-not-loaded': 'the second computation is not in this build',
    'sign-columns-not-named': 'the inputs of this model do not name the slow-wave columns',
    'no-signal-amplitude': 'the signal has no amplitude to scale',
    'sign-pass-refused': 'the model refused the second computation',
    'no-stage-answer': 'the model gave no stages',
    'no-compared-epoch': 'no epoch has a stage under both signs'
  };
  function signNote(summary) {
    var src = summary && summary.stageSource,
      g = summary && summary.stageSign,
      t = 'The sign of the EEG channel is not known: the file does not say which way the signal points, and the slow-wave inputs of the model depend on it. ';
    if (!src || src.kind !== 'model') return '';
    if (!g || g.changed == null) {
      return (
        '<p class="chart-note">' +
        esc(t + 'How many stages change with the opposite sign was not counted: ' + (g ? SIGN_WHY[g.reason] || g.reason || 'no reason given' : 'this summary holds no such count') + '.') +
        '</p>'
      );
    }
    return (
      '<p class="chart-note">' +
      evBadge('Hypnogram') +
      esc(
        t +
          'With the opposite sign, ' +
          g.changed +
          ' of ' +
          g.compared +
          ' compared epochs get a different stage.' +
          (g.oneSignOnly ? ' A further ' + g.oneSignOnly + ' have a stage with one sign only.' : '') +
          ' The stages here use the signal as recorded. A small count, or 0, does not show that the sign is correct.'
      ) +
      '</p>'
    );
  }

  /* A STAGE NAME THAT THE STRIP CANNOT DRAW. An export of this node from before 2026-11-26 holds `W`, `N1`,
     `N2` and `N3`. Its epochs are scored, but no colour and no legend entry fits them, so they looked
     unscored. The card names the stored names and maps none of them: `light` here is not N1 and not N2. */
  function otherStagesNote(hyp) {
    var n = 0,
      names = [],
      i,
      st;
    for (i = 0; i < hyp.length; i++) {
      st = hyp[i] ? hyp[i].stage : null;
      if (st == null || STAGE_ORDER.indexOf(st) >= 0) continue;
      n++;
      if (names.indexOf(String(st)) < 0) names.push(String(st));
    }
    if (!n) return '';
    names.sort();
    return (
      '<p class="chart-note">' +
      esc(
        n +
          ' of ' +
          hyp.length +
          ' epochs have a stage name that this page does not draw: ' +
          names.slice(0, 8).join(', ') +
          (names.length > 8 ? ' and ' + (names.length - 8) + ' more' : '') +
          '. These epochs are scored, but this page has no colour for them, so it hatches them. An EEGDex export from before 2026-11-26 can hold W, N1, N2 and N3. The page does not map these names to its four classes.'
      ) +
      '</p>'
    );
  }

  function hypnoHtml(summary, truth) {
    var hyp = (summary && summary.hypnogram) || [];
    if (!hyp.length) return '<p class="eg-empty">No epochs to draw.</p>';
    var counts = (summary && summary.stageCounts) || {};
    var per = hypPer(hyp.length),
      ep = summary.epochSec || 30,
      stages = [],
      legend = '',
      i,
      s;
    for (i = 0; i < hyp.length; i++) stages.push(hyp[i].stage);
    /* THE DEEP SCORE SITS BESIDE THE STAGE, in the one place the per-epoch stage itself is
       readable (brief §7 item 6). A merged column names no single epoch's score, because the column
       already draws the most common class of several epochs and a score from one of them would
       describe a different column. An absent score prints NOTHING rather than a 0: a 0 is a legal
       posterior, so a dash where no model answered would read as "deep sleep was ruled out here".
       No cardiac input reaches this number — the heart-signal rule stays out of this node. */
    var eps = hypStrip(stages, per, function (from, to, cls) {
      var h = hyp[from],
        t = clock(h.tMs) + ' · ';
      if (to - from > 1) return t + (cls == null ? 'unscored' : cls) + ' · ' + (to - from) + ' epochs merged, most common class';
      if (cls == null) return t + 'unscored — ' + (ABSENCE_WHY[h.absentReason] || h.absentReason || 'no reason given');
      return t + cls + (h.conf == null ? '' : ' · confidence ' + num(h.conf, 2)) + (h.deepScore == null ? '' : ' · deep score ' + num(h.deepScore, 2));
    });
    for (i = 0; i < STAGE_ORDER.length; i++) {
      s = STAGE_ORDER[i];
      /* An absent count prints an em dash. The engine initialises all four keys, so a 0 here IS a
         measured zero — but a fallback that wrote 0 for an absent key would make the two the same. */
      /* EGB-1 F2 · each tally is a count over the staged series, so it takes the Hypnogram disc. An
         absent count is a dash and takes no disc. */
      legend +=
        '<span class="eg-lg">' +
        (counts[s] == null ? '' : evBadge('Hypnogram')) +
        '<span class="eg-dot" style="background:' +
        STAGE_COLOR[s] +
        '"></span>' +
        s +
        ' ' +
        esc(counts[s] == null ? '—' : counts[s]) +
        '</span>';
    }
    var nul = summary && summary.quality ? summary.quality.nUnscorable : null;
    legend += '<span class="eg-lg">' + (nul == null ? '' : evBadge('Hypnogram')) + '<span class="eg-dot eg-ep-nul"></span>unscored ' + esc(nul == null ? '—' : nul) + '</span>';
    /* ── THE GENERATOR'S OWN PLAN, UNDER THE SCORED SERIES (demo path only) ───────────────────
       `truth` reaches this function from the DEMO, never from `compute`, so a recording cannot grow
       a truth strip and the simulator cannot lose one. The two strips sit on the same epoch grid AND
       take the SAME bin width, so a column above a column is the same span, and a reader sees where
       the model and the plan part without any agreement number standing between them.

       NO AGREEMENT FIGURE IS PRINTED HERE. Agreement is a metric and this node's registry grades
       none, so a number beside these strips would mint a grade the registry never gave. The test
       lane measures it against a pre-stated floor instead. */
    var tr = '';
    if (truth && truth.hypnogram && truth.hypnogram.length) {
      var th = truth.hypnogram,
        tst = [];
      for (i = 0; i < th.length; i++) {
        tst.push(th[i].absent ? null : th[i].stage);
      }
      var tcols = hypStrip(tst, per, function (from, to, cls) {
        return 'planned · epoch ' + th[from].epoch + ' · ' + (cls == null ? 'absent' : cls) + (to - from > 1 ? ' · ' + (to - from) + ' epochs merged' : '');
      });
      tr =
        '<div class="eg-hyp">' +
        tcols +
        '</div><p class="chart-note">' +
        esc(
          'The strip above is the model and this one is the generator’s own plan, on the same ' +
            ep +
            ' s grid: ' +
            th.length +
            ' planned epochs against ' +
            hyp.length +
            ' scored. A column is the plan and not a score, so it is authored arithmetic and carries no evidence grade. This figure prints no agreement number: this node’s registry grades none, and the test lane holds the agreement against its own floor.'
        ) +
        '</p>';
    }
    return (
      row('Hypnogram', hyp.length + (hyp.length === 1 ? ' epoch' : ' epochs'), ep + ' s each · ' + modelLine(summary)) +
      '<div class="eg-hyp">' +
      eps +
      '</div><div class="eg-legend">' +
      legend +
      '</div>' +
      signNote(summary) +
      otherStagesNote(hyp) +
      '<p class="chart-note">' +
      esc(
        (per > 1
          ? 'A hatched column has none of the four classes below as its most common result, and its hover carries that result. '
          : 'A hatched column is an epoch with none of the four classes below, and its hover carries the reason or the stored name. ') +
          (per > 1 ? 'Each column merges ' + per + ' epochs and draws their most common class. A tie with an unscored epoch reads as unscored. A tie of two classes takes the earlier one. ' : '') +
          'Four classes: wake, light, deep and REM. `light` is the one non-deep NREM class this model names, and it is neither N1 nor N2. ' +
          'Each column’s hover carries the deep score beside the class: the model’s own posterior for the deep class in that epoch, so a light epoch that came near deep says so. It inherits the stager’s grade like every other number from this series, it is not a depth measurement, and no heart signal enters it.'
      ) +
      '</p>' +
      /* THE LIMITS TRAVEL WITH THE STRIP. They moved here from the separate formula card this node
         used to draw, because the model is now the one stage source and a reader who sees the
         series must see what it is not. */
      '<p class="chart-note">' +
      esc(
        'What this series is not: it scores ONE EEG channel and it is not a polysomnogram score; the weights of its three nets were fitted on sleep-laboratory derivations and a small number of forehead recordings; a frontal derivation recognises deep sleep less well than a central one; the model scores after the night and never during it; one of its own thresholds carries no citation this repository verified — the share of an epoch’s inputs that must be measured before a class is reported. No blind read has judged this port against an expert score, so no number taken from this series is graded above experimental, and no agreement figure stands beside it.' +
          (positionNote(summary) ? ' ' + positionNote(summary) : '')
      ) +
      '</p>' +
      tr
    );
  }

  /* ── THE BAND TABLE AND THE BAND SHARES ─────────────────────────────────────────────────────────────────────────
     Each segment's width IS that band's median share of total power, so the bar is never scaled to
     make the five add up. The bands stop at 30 Hz while the total runs to 45 Hz, and the five
     medians are taken independently, so the unfilled remainder is real and the note names it. */
  function bandHtml(summary) {
    var b = summary && summary.bands;
    if (!b) return '<p class="eg-empty">No spectrum in this summary.</p>';
    if (b.reason) return '<p class="eg-empty">' + esc('No band summary — ' + resultWhy(b.reason)) + '</p>';
    if (!b.rel && b.relReason) return '<p class="eg-empty">' + esc('No band shares — ' + resultWhy(b.relReason)) + '</p>';
    var rel = b.rel || {},
      pop = b.population || {},
      /* ∅ · the five medians rest on `shareEpochs`, never on `withBands`. An epoch with a spectrum but
         too little power in the five bands gives no share, so the note names how many there are. */
      noBandNote =
        pop.noBandPowerEpochs > 0
          ? pop.noBandPowerEpochs + ' of the ' + (pop.withBands == null ? '—' : pop.withBands) + ' epochs with a spectrum hold too little power in the five bands, so they give no share. '
          : '',
      bar = '',
      rows = '',
      i,
      k;
    for (i = 0; i < BAND_ORDER.length; i++) {
      k = BAND_ORDER[i];
      /* A re-loaded export can hold any JSON value here. A width is a finite share from 0 to 100, and no other
         value draws a segment. */
      if (typeof rel[k] !== 'number' || !(rel[k] >= 0 && rel[k] <= 100)) continue;
      bar += '<span class="eg-seg eg-seg-' + k + '" style="width:' + esc(rel[k]) + '%" title="' + esc(BAND_LABEL[k] + ' ' + num(rel[k], 1) + ' % · ' + BAND_EDGE[k]) + '"></span>';
    }
    for (i = 0; i < BAND_ORDER.length; i++) {
      k = BAND_ORDER[i];
      rows += row(BAND_LABEL[k], pct(rel[k]), BAND_EDGE[k]);
    }
    rows += row(
      'α/θ',
      num(b.alphaTheta, 3),
      b.alphaTheta == null ? resultWhy(b.ratioReason, 'refused') : 'median over ' + (pop.ratioEpochs == null ? '—' : pop.ratioEpochs) + ' epochs with theta power'
    );
    /* The edge carries the CEILING in its own subtext, because 95 % of a 45 Hz band is a different
       claim from 95 % of the channel, and a reader cannot see the ceiling in the number. */
    rows += row(
      'SEF95',
      b.sef95 == null ? '—' : num(b.sef95, 2) + ' Hz',
      b.sef95 == null ? resultWhy(b.sefReason, 'refused') : 'median over ' + (pop.sefEpochs == null ? '—' : pop.sefEpochs) + ' epochs · 95 % of (0, 45] Hz power'
    );
    return (
      '<div class="eg-bar">' +
      bar +
      '</div><p class="chart-note">Each width is that band’s own median share of (0, 45] Hz power, over ' +
      esc(pop.shareEpochs == null ? '—' : pop.shareEpochs) +
      ' of ' +
      esc(pop.epochs == null ? '—' : pop.epochs) +
      ' epochs. ' +
      esc(noBandNote) +
      'The five medians are independent, and the bands stop at 30 Hz. They sum to ' +
      num(b.relSum, 1) +
      ' %, not 100 %. The unfilled part of the bar is the share that no band claims.</p>' +
      rows
    );
  }

  /* ── SLEEP ARCHITECTURE, AND THE TWO TREND NUMBERS BESIDE IT ────────────────────────
     Twelve rows from one DSP function, then the spindle density and the slow-wave trend. Every
     absent number prints its OWN reason from `architectureAbsence`, so a dash never reads as a zero
     and never borrows the reason of the row above it. */
  function archSpanNote(key, spans) {
    var s = !spans ? null : key === 'latencySleepMin' ? spans.beforeOnset : key === 'wasoMin' || key === 'awakenings' || key === 'stageShifts' ? spans.sleepPeriod : null;
    if (!s || !(s.unscored > 0)) return '';
    return s.unscored + ' of ' + s.epochs + ' epochs ' + (key === 'latencySleepMin' ? 'before sleep onset' : 'from the first to the last sleep epoch') + ' have no stage';
  }

  function archHtml(summary) {
    if (!summary) return '<p class="eg-empty">Nothing analyzed.</p>';
    var a = summary.architecture || {},
      ab = summary.architectureAbsence || {},
      sp = summary.spindles || null,
      sw = summary.swa || null,
      out = '',
      i,
      e,
      why;
    out = archCautionNote(summary) + longRecordNote(summary);
    for (i = 0; i < ARCH_ROWS.length; i++) {
      e = ARCH_ROWS[i];
      if (a[e[1]] == null) {
        why = ab[e[1]];
        out += row(e[0], '—', why ? ARCH_WHY[why] || why : 'absent, with no reason given');
      } else out += row(e[0], num(a[e[1]], e[2]) + e[3], archSpanNote(e[1], summary.architectureUnscoredSpans));
    }
    /* THE POPULATION TRAVELS WITH THE RATE. A density over 6 staged NREM minutes is a different
       number from the same density over 360, and only the subtext can say which one this is. */
    if (!sp) out += row('Spindles', '—', 'this summary carries no spindle answer');
    else if (sp.density == null) out += row('Spindles', '—', resultWhy(sp.reason));
    else
      out += row(
        'Spindles',
        num(sp.density, 2) + ' /min',
        (sp.population ? sp.population.detections + ' detections over ' + spindleMinutes(sp.population) : '') +
          (sp.byStage ? ' · ' + spindleStage(sp.byStage, 'light') + ' · ' + spindleStage(sp.byStage, 'deep') : '')
      );
    if (!sw) out += row('SWA Decay', '—', 'this summary carries no slow-wave trend');
    else if (sw.decayPctPerPeriod == null) out += row('SWA Decay', '—', resultWhy(swaReason(summary)));
    else out += row('SWA Decay', num(sw.decayPctPerPeriod, 2) + ' %/period', 'least squares over ' + (sw.population ? sw.population.measured : '—') + ' NREM stretches, ' + swaAgainst(sw));
    return out + '<p class="chart-note">Every number here comes from the staged series, so each one inherits the stager and none of them is a polysomnogram score. A dash carries its own reason.</p>';
  }

  /* The power unit is the EDF header's own physical dimension. With no declared dimension the tile
     says so: µV² over an undeclared amplitude is a calibration claim this node cannot make. */
  function powerSub(summary) {
    return summary && summary.unit ? 'median epoch · (' + summary.unit + ')²' : 'median epoch · amplitude unit undeclared';
  }

  /* ── QUALITY, AND THE REFUSALS ───────────────────────────────────────────────────────────────
     The refusals LEAD nothing and trail nothing: they sit in the same table as the provenance, with
     one row each, because a refusal qualifies every figure above it. */
  /* The breaks of the clock, for the row of the start time. The start holds for the first part only. */
  function seamNote(seams) {
    if (!seams || !seams.length) return '';
    var said = seams.slice(0, 3).map(function (s) {
      var size =
        s.stepMs == null
          ? 'an unknown time'
          : Math.abs(s.stepMs) >= 5.4e6
            ? num(Math.abs(s.stepMs) / 3.6e6, 1) + ' h'
            : Math.abs(s.stepMs) >= 9e4
              ? num(Math.abs(s.stepMs) / 6e4, 0) + ' min'
              : num(Math.abs(s.stepMs) / 1000, 1) + ' s';
      if (s.cause === 'hole-over-12h') return 'epoch ' + s.epoch + ': a hole of ' + size + ' is not filled, and the later epochs keep their own time';
      return 'epoch ' + s.epoch + ': the host clock goes back ' + size + ', and the later epochs do not follow it';
    });
    return 'clock seams: ' + seams.length + ' · ' + said.join(' · ') + (seams.length > 3 ? ' · and ' + (seams.length - 3) + ' more' : '');
  }

  function qualityHtml(summary) {
    if (!summary) return '<p class="eg-empty">Nothing analyzed.</p>';
    var q = summary.quality || {},
      ref = summary.refused || {},
      out = '',
      i,
      k,
      r;
    var scored = q.nEpochs != null && q.nUnscorable != null ? q.nEpochs - q.nUnscorable : summary.nEpochs != null && q.nUnscorable != null ? summary.nEpochs - q.nUnscorable : null;
    out += row('% Analyzable', pct(q.analyzablePct), analyzableSub(q, (scored == null ? '—' : scored) + ' of ' + (summary.nEpochs == null ? '—' : summary.nEpochs) + ' epochs scored'));
    /* `Channel` and `Start` sit on the registry's meta denylist, so neither mints a badge. `Sample rate`
       and `Duration` are measured registry entries (EGB-1 F1), so each number carries its disc. */
    out += row('Channel', summary.channel || 'channel label absent', [summary.source ? 'source ' + summary.source : '', channelRuleNote(summary)].filter(Boolean).join(' · '));
    out += row('Sample rate', summary.fs == null ? '—' : num(summary.fs, 0) + ' Hz', '');
    out += row('Duration', summary.durSec == null ? '—' : summary.durSec < 120 ? num(summary.durSec, 0) + ' s' : num(summary.durSec / 60, 0) + ' min', tailNote(q));
    out += row('Start', startStamp(summary.t0Ms), [summary.t0Reason, seamNote(summary.clockSeams)].filter(Boolean).join(' · '));
    for (i = 0; i < REFUSAL_ORDER.length; i++) {
      k = REFUSAL_ORDER[i];
      r = ref[k];
      if (!r) continue;
      out += row(REFUSAL_LABEL[k], '—', REFUSAL_WHY[r.reason] || r.reason || 'refused');
    }
    return out;
  }

  /* ── THE CHART SPINE ──────────────────────────────────────────────────────────────────────────
     The five SVG figures below share these helpers, and they deliberately do NOT import
     `ecgdex-render.js lineChart` or `oxydex-render.js barChart`. Those two draw one series over an
     axis in SECONDS from a flat sample array; every figure here draws a per-EPOCH series on the 30 s
     grid, several of them stacked, and three of them are not line charts at all. What this file
     takes from those two is the three rules their comments earned, not their code:

       1 · A NULL IS A GAP, NOT A ZERO (§∅). A non-finite value leaves the domain and BREAKS the
           path, so an absent stretch draws as a gap. A line ruled across an hour of absent signal
           is a claim about that hour.
       2 · AN EMPTY BUCKET IS NULL. A card holds about 680 px and an 8 h night holds 960 epochs, so
           the series is averaged into columns. A column whose every epoch is absent has no value,
           and 0 would draw it as silence that was measured.
       3 · THE AXIS STATES ITS OWN ENDS. A chart scaled to its own extremes says nothing about the
           size of what it draws, so every figure prints its top and bottom.
  */
  var C = { axis: 'rgba(255,255,255,.16)', grid: 'rgba(255,255,255,.07)', dim: 'var(--dim,#6F8096)' };

  /* The band colors are those of `.eg-seg-*` in EEGDex.src.html and of the lanes of the pages: an SVG stroke
     cannot carry a CSS class that also sets a segment width. */
  var BAND_COLOR = { delta: 'var(--blue)', theta: 'var(--teal)', alpha: 'var(--green)', sigma: 'var(--purple)', beta: 'var(--amber)' };

  /* Stage DEPTH as a fraction of the plot height, mirroring the `.eg-ep-*` heights in
     EEGDex.src.html for the same reason as STAGE_COLOR: an SVG staircase cannot read a CSS height. */
  var STAGE_DEPTH = { wake: 1, REM: 0.82, light: 0.52, deep: 0.22 };

  /* On a phone the page keeps the letters of a chart readable, so they take more of its units. There the
     chart has fewer units, a wider place for the names of its y axis, and hour marks farther apart. */
  function phone() {
    return typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches;
  }
  var CH = {
    get W() {
      return phone() ? 460 : 680;
    },
    get mark() {
      return phone() ? 70 : 44;
    },
    P: {
      get l() {
        return phone() ? 64 : 46;
      },
      r: 12,
      t: 12,
      b: 22
    }
  };

  /* 240 columns is about 2.6 px each at 680 px, so a column is visible. An 8 h night then averages
     4 epochs into a column rather than drawing 960 columns under one pixel wide. */
  var MAX_COLS = 240;

  /* Ten shades of ONE accent. A cell's lightness is its power and its hue carries no second
     meaning, so the figure needs no legend for the hue. Ten rather than a smoother twenty because
     the runs below MERGE on equal levels, and a finer scale merges less and costs markup. */
  var SPEC_LEVELS = 10;
  var SPEC_ACCENT = '#3DE0D0';

  /* The spectrogram gets its OWN, smaller column budget: it draws 45 cells per column against a
     line chart's one point, so 240 columns cost it 45 times what they cost a line. 120 columns is
     5.3 px each at 680 px, which is 4 min a column over an 8 h night. */
  var SPEC_COLS = 120;

  /* ∅ · WHY AN EPOCH CARRIES NO SPECTRUM, in the reader's words. The seven keys are
     `eegdex-dsp.js epochAbsence`, which stays the authority; an untranslated key prints raw. */
  var ABSENCE_WHY = {
    'no-samples': 'no samples reached this epoch',
    'no-sample-rate': 'no sample rate, so the epoch has no duration',
    'epoch-too-short': 'the epoch holds under one window',
    'signal-absent': 'every sample in the epoch is absent',
    'partial-hole': 'a hole inside an otherwise present epoch',
    'flat-signal': 'the epoch never moves, so it carries no spectrum',
    'no-spectrum': 'the transform returned no power',
    'no-band-power': 'the epoch has a spectrum, and none of its power is in the five bands',
    'rail-run': 'the signal sits at the recorder limit for part of the epoch',
    'flat-run': 'the signal holds one value for part of the epoch',
    'clock-seam': 'the clock breaks inside the epoch: a step back, or a hole of more than 12 h',
    'mains-dominated': 'the mains tone holds most of the power, so the lead reads as open',
    'ambiguous-posterior': 'the stage model named no class clearly enough',
    'under-half-measured': 'the epoch measured half of the model inputs or fewer',
    'no-measured-signal': 'the night gave the stage model no measured input',
    'no-stage-model': 'no stage model read this record',
    'stage-net-refused': 'the stage model refused this record',
    'stage-model-refused': 'the stage model file is of a kind that this page does not evaluate',
    'sample-rate-unsupported': 'the stage model cannot read this sample rate',
    'bad-posterior-floor': 'the posterior floor is not a number between 0 and 1',
    'not-in-given-series': 'the given stage series names no stage here',
    unscorable: 'the engine gave no stage and no cause'
  };
  var ABSENCE_COLOR = {
    'no-samples': '#6F8096',
    'no-sample-rate': '#8B7FB0',
    'epoch-too-short': '#A78BFA',
    'signal-absent': 'var(--text3)',
    'partial-hole': 'var(--text4)',
    'flat-signal': '#FFD166',
    'no-spectrum': '#58A6FF',
    'no-band-power': '#A3E4D7',
    'rail-run': '#E0527F',
    'flat-run': '#C9B037',
    'clock-seam': '#FF8C42',
    'mains-dominated': '#B5E853',
    'ambiguous-posterior': '#E58BE0',
    'under-half-measured': '#4FA3A5',
    'no-measured-signal': '#A65E4E',
    'no-stage-model': '#7C93E8',
    'stage-net-refused': '#D9A5B3',
    'stage-model-refused': '#9C6ADE',
    'sample-rate-unsupported': '#6BBF7B',
    'bad-posterior-floor': '#C0C7D1',
    'not-in-given-series': '#5C7A99',
    unscorable: '#B08968'
  };

  /* A MISSING PART OF THE LINK IS NO FAULT, so it takes neutral stripes and no color. An epoch with no
     sample has one set of stripes, and an epoch with a hole has two crossed sets. */
  var STRIPES = { 'signal-absent': ['45deg'], 'partial-hole': ['45deg', '-45deg'] };
  function absenceBg(why) {
    if (!STRIPES[why]) return ABSENCE_COLOR[why] || C.dim;
    return STRIPES[why]
      .map(function (a) {
        return 'repeating-linear-gradient(' + a + ',var(--text3) 0 1.5px,transparent 1.5px 5px)';
      })
      .join(',');
  }
  /* The same stripes for a rect of a chart. Each chart carries its own patterns, because a pattern in a
     chart that is not on the page paints nothing. */
  function stripeDefs(id) {
    function pat(why, n) {
      return (
        '<pattern id="' +
        id +
        n +
        '" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="1.6" height="6" fill="var(--text3)"/>' +
        (STRIPES[why].length > 1 ? '<rect width="6" height="1.6" fill="var(--text3)"/>' : '') +
        '</pattern>'
      );
    }
    return '<defs>' + pat('signal-absent', 'a') + pat('partial-hole', 'h') + '</defs>';
  }
  function absenceFill(why, id) {
    return STRIPES[why] ? 'url(#' + id + (why === 'signal-absent' ? 'a' : 'h') + ')' : ABSENCE_COLOR[why] || C.dim;
  }

  /* Equal-width epoch groups. `cols <= n` makes every group hold at least one epoch, so no figure
     below has to carry an empty-group arm that could never run. */
  function buckets(n, maxCols) {
    var cols = n < maxCols ? n : maxCols,
      out = [],
      i;
    for (i = 0; i < cols; i++) out.push([Math.floor((i * n) / cols), Math.floor(((i + 1) * n) / cols)]);
    return out;
  }

  /* Rule 1 and rule 2 in one place: the mean over the FINITE members of a group, and `null` when
     the group holds none. Every figure below reads its series through this. */
  function meanOf(vals, from, to) {
    var s = 0,
      c = 0,
      v,
      i;
    for (i = from; i < to; i++) {
      v = vals[i];
      if (v != null && isFinite(v)) {
        s += v;
        c++;
      }
    }
    return c ? s / c : null;
  }

  /* One subpath per contiguous run of finite points, so the line LIFTS across a gap. */
  /* A point with no drawable neighbour makes a subpath of one point, and a stroke draws nothing for it.
     The caller draws these as dots, so a measured group between two absent ones stays visible. */
  function lonePoints(pts) {
    var ok = function (p) {
      return !!p && p.y != null && isFinite(p.y);
    };
    return pts.filter(function (p, i) {
      return ok(p) && !ok(pts[i - 1]) && !ok(pts[i + 1]);
    });
  }

  function pathOf(pts) {
    var d = '',
      open = false,
      i;
    for (i = 0; i < pts.length; i++) {
      if (pts[i].y == null || !isFinite(pts[i].y)) {
        open = false;
        continue;
      }
      d += (open ? ' L' : d ? ' M' : 'M') + pts[i].x.toFixed(1) + ' ' + pts[i].y.toFixed(1);
      open = true;
    }
    return d;
  }

  function svg(H, body) {
    return '<svg viewBox="0 0 ' + CH.W + ' ' + H + '" preserveAspectRatio="none" role="img" style="width:100%;height:auto;display:block">' + body + '</svg>';
  }

  function tx(x, y, s, anchor) {
    return '<text x="' + x + '" y="' + y + '" fill="' + C.dim + '" font-size="9" text-anchor="' + anchor + '" font-family="IBM Plex Mono,monospace">' + esc(s) + '</text>';
  }

  /* The x labels along the epoch axis: a wall clock when the recording declared a start, else the
     elapsed hours. §🔒.5 — the clock comes from `clock()`, which owns the one formatter.
     The axis holds `n` whole epochs, so its right end is the END of the last epoch and not its start.
     The label reads the time of the epoch that it names, because an epoch behind a long hole starts later
     than its number says. A summary with no such time takes the number. */
  function xTicks(H, n, epochSec, t0Ms, hyp) {
    /* The end of the last epoch is the start of that epoch plus its length. */
    function tickMs(ep) {
      var last = ep >= n && n > 0 ? 1 : 0,
        row = hyp && hyp[ep - last];
      return row && row.tMs != null ? row.tMs + last * (epochSec || 30) * 1000 : t0Ms + ep * (epochSec || 30) * 1000;
    }
    /* Each label is a full hour, as on the time lines of the pages. Marks closer than `CH.mark` units
       of the drawing would touch, so a long night takes each second hour. A recording with fewer than
       three such marks takes the full quarter hours of its clock. A shorter one, or one with no clock,
       keeps equal parts from its start to its end. */
    var out = '',
      epMs = (epochSec || 30) * 1000,
      wide = CH.W - CH.P.l - CH.P.r,
      marks = [],
      parts = phone() ? 3 : 5,
      ep,
      h;
    function marksAt(step) {
      var list = [],
        thin = Math.max(1, Math.ceil((CH.mark * n * epMs) / step / wide)),
        last = null,
        e,
        ms,
        k;
      for (e = 0; e <= n; e++) {
        /* The clock of an epoch can stand some ms before its full minute, so the mark goes to the epoch
           that starts nearest to it. An epoch further away is a late start or the end of a hole, and the
           label would be wrong there. */
        ms = (t0Ms == null ? e * epMs : tickMs(e)) + epMs / 2;
        k = Math.floor(ms / step);
        if (k !== last && ms % step < epMs) list.push({ ep: e, lab: t0Ms == null ? k + ' h' : String(clock(k * step)).slice(0, 5) });
        last = k;
      }
      return list.filter(function (m, i) {
        return i % thin === 0;
      });
    }
    marks = marksAt(3600000);
    if (marks.length < 3 && t0Ms != null) marks = marksAt(900000);
    if (marks.length < 3) {
      marks = [];
      for (h = 0; h <= parts; h++) {
        ep = Math.round((h / parts) * n);
        marks.push({ ep: (h / parts) * n, lab: t0Ms == null ? num((ep * epMs) / 3600000, 1) + ' h' : clock(tickMs(ep)) });
      }
    }
    marks.forEach(function (m) {
      out += tx((CH.P.l + (n ? m.ep / n : 0) * wide).toFixed(1), H - 6, m.lab, m.ep === 0 ? 'start' : m.ep === n ? 'end' : 'middle');
    });
    return out;
  }

  /* The two axis lines plus the y ends. Every figure draws the same frame, so a reader moving
     between them reads the same geometry. */
  function frameOf(H, topTxt, botTxt) {
    var P = CH.P;
    return (
      '<line x1="' +
      P.l +
      '" y1="' +
      (H - P.b) +
      '" x2="' +
      (CH.W - P.r) +
      '" y2="' +
      (H - P.b) +
      '" stroke="' +
      C.axis +
      '"/>' +
      '<line x1="' +
      P.l +
      '" y1="' +
      P.t +
      '" x2="' +
      P.l +
      '" y2="' +
      (H - P.b) +
      '" stroke="' +
      C.axis +
      '"/>' +
      tx(P.l - 5, P.t + 8, topTxt, 'end') +
      tx(P.l - 5, H - P.b - 2, botTxt, 'end')
    );
  }

  /* ── 1 · THE SPECTROGRAM ──────────────────────────────────────────────────────────────────────
     One column per epoch group, one cell per 1 Hz bin, up to the ceiling the engine declares. The
     shade is log10 power against the night's OWN 5th-to-95th centile of finite bins, quantized to
     twelve levels, so a quiet night is not drawn as an empty card and a loud one does not saturate.

     ADJACENT CELLS AT THE SAME LEVEL MERGE INTO ONE RECT. Forty-five bins over 240 columns is
     10 800 cells, and a per-cell rect puts about a megabyte of markup into one card. Merging the
     runs leaves the same picture, because two cells of one colour and one rect of that colour paint
     the same pixels. An epoch group with no spectrum at all draws ONE rect in its reason's colour,
     because a dark column would otherwise read as measured silence (§∅). */
  function spectroHtml(summary) {
    var sp = summary && summary.spectra;
    if (!sp) return '<p class="eg-empty">This summary carries no per-epoch spectrum.</p>';
    if (!sp.series) return '<p class="eg-empty">' + esc('No spectrogram — ' + (sp.reason || 'no reason given')) + '</p>';
    var rows = sp.series,
      n = rows.length,
      nb = sp.ceilHz,
      P = CH.P,
      i,
      j,
      e,
      v;
    var all = [];
    for (i = 0; i < n; i++) {
      if (!rows[i].bins) continue;
      for (j = 0; j < nb; j++) {
        v = rows[i].bins[j];
        if (v > 0) all.push(Math.log10(v));
      }
    }
    if (!all.length) return '<p class="eg-empty">No epoch in this night carries a spectrum.</p>';
    all.sort(function (a, b) {
      return a - b;
    });
    var lo = all[Math.floor(0.05 * (all.length - 1))],
      hi = all[Math.floor(0.95 * (all.length - 1))];
    if (!(hi > lo)) hi = lo + 1;
    var cellH = 3.4,
      H = Math.round(P.t + nb * cellH + P.b),
      bks = buckets(n, SPEC_COLS),
      cw = (CH.W - P.l - P.r) / bks.length,
      body = stripeDefs('egSp') + frameOf(H, nb + ' Hz', '0 Hz') + xTicks(H, n, sp.epochSec, summary.t0Ms, summary.hypnogram),
      absentCols = 0,
      partialCols = 0,
      mixedCols = 0,
      refusedEpochs = 0,
      cells = 0;
    /* ONE GROUP PER LEVEL, so the fill and the opacity are written ten times rather than once per
       rect. The merged runs of an 8 h night number in the hundreds, and those two attributes cost
       more than the rects that carry them. */
    var byLevel = [],
      lvi;
    for (lvi = 0; lvi <= SPEC_LEVELS; lvi++) byLevel.push('');
    /* A column averages some epochs, and the average hides a short gap. So each epoch with no spectrum in
       a painted column has a mark at its own place, over the shade. A gap of the clock holds no epoch, so
       its mark stands between two of them. No mark is thinner than two units. */
    var gapMarks = '',
      epW = (CH.W - P.l - P.r) / n,
      hypn = summary.hypnogram || [];
    function specMark(at, len, why, say) {
      var w = Math.max(2, len * epW),
        box = '<rect x="' + Math.min(P.l + at * epW, CH.W - P.r - w).toFixed(1) + '" y="' + P.t + '" width="' + w.toFixed(1) + '" height="' + (nb * cellH).toFixed(1) + '" ';
      return '<g class="eg-gap">' + box + 'fill="var(--bg)"/>' + box + 'fill="' + absenceFill(why, 'egSp') + '"><title>' + esc(say || ABSENCE_WHY[why] || why) + '</title></rect></g>';
    }
    for (i = 1; i < n; i++) {
      if (hypn[i] && hypn[i - 1] && hypn[i].tMs != null && hypn[i - 1].tMs != null && hypn[i].tMs - hypn[i - 1].tMs > (sp.epochSec || 30) * 1000 + 1000)
        gapMarks += specMark(i, 0, 'signal-absent', 'no recording here: the file has a gap');
    }
    /* The 30 Hz line marks where the five bands stop while the total runs to the ceiling, so a
       reader can see that the top of this figure is outside every band. */
    var y30 = P.t + (nb - 30) * cellH;
    body += '<line x1="' + P.l + '" y1="' + y30.toFixed(1) + '" x2="' + (CH.W - P.r) + '" y2="' + y30.toFixed(1) + '" stroke="' + C.grid + '" stroke-dasharray="3 3"/>';
    body += tx(CH.W - P.r - 2, y30 - 3, '30 Hz — the bands stop here', 'end');
    for (i = 0; i < bks.length; i++) {
      var from = bks[i][0],
        to = bks[i][1],
        x = P.l + i * cw,
        lv = [],
        withBins = 0;
      for (e = from; e < to; e++) if (rows[e].bins) withBins++;
      /* F1 (Tern batch 128) — a column with one refused epoch of eight still paints, so the note counts
         the refused EPOCHS and the columns that average over a refusal, beside the column count. */
      refusedEpochs += to - from - withBins;
      if (withBins && withBins < to - from) {
        partialCols++;
        for (e = from; e < to; e++) {
          if (rows[e].bins) continue;
          for (j = e + 1; j < to && !rows[j].bins && rows[j].reason === rows[e].reason; j++);
          gapMarks += specMark(e, j - e, rows[e].reason || 'no-spectrum', '');
          e = j - 1;
        }
      }
      if (!withBins) {
        /* D (Tern #24090) — the column once took the reason of its FIRST epoch, so one flat epoch beside
           seven absent ones read as eight flat epochs. Each reason now takes the share of the column
           that its epochs hold, and each share names its own count. */
        var parts = reasonCounts(rows.slice(from, to)),
          y = P.t,
          pi;
        absentCols++;
        if (parts.length > 1) mixedCols++;
        for (pi = 0; pi < parts.length; pi++) {
          var why = parts[pi].reason,
            ph = (nb * cellH * parts[pi].n) / (to - from);
          body +=
            '<rect x="' +
            x.toFixed(1) +
            '" y="' +
            +y.toFixed(1) +
            '" width="' +
            (cw + 0.6).toFixed(1) +
            '" height="' +
            ph.toFixed(1) +
            '" fill="' +
            absenceFill(why, 'egSp') +
            '" opacity=".5"><title>' +
            esc('epochs ' + from + '–' + (to - 1) + ' · ' + (parts.length > 1 ? parts[pi].n + ' of ' + (to - from) + ' · ' : '') + (ABSENCE_WHY[why] || why)) +
            '</title></rect>';
          y += ph;
        }
        continue;
      }
      for (j = 0; j < nb; j++) {
        var s2 = 0,
          c2 = 0;
        for (e = from; e < to; e++) {
          var bb = rows[e].bins;
          if (!bb) continue;
          v = bb[j];
          if (v != null && isFinite(v) && v > 0) {
            s2 += v;
            c2++;
          }
        }
        if (!c2) lv.push(null);
        else {
          var q = Math.round((SPEC_LEVELS * (Math.log10(s2 / c2) - lo)) / (hi - lo));
          lv.push(q < 1 ? 1 : q > SPEC_LEVELS ? SPEC_LEVELS : q);
        }
      }
      var run = 0;
      for (j = 1; j <= nb; j++) {
        if (j < nb && lv[j] === lv[run]) continue;
        if (lv[run] != null) {
          /* The bins run upward in frequency and the cells run downward in y, so bin `j-1` is the
             TOP of a run that starts at bin `run`. */
          cells++;
          byLevel[lv[run]] += '<rect x="' + x.toFixed(1) + '" y="' + (P.t + (nb - j) * cellH).toFixed(1) + '" width="' + (cw + 0.6).toFixed(1) + '" height="' + ((j - run) * cellH).toFixed(1) + '"/>';
        }
        run = j;
      }
    }
    for (lvi = 1; lvi <= SPEC_LEVELS; lvi++) {
      if (byLevel[lvi]) body += '<g fill="' + SPEC_ACCENT + '" opacity="' + (lvi / SPEC_LEVELS).toFixed(2) + '">' + byLevel[lvi] + '</g>';
    }
    return (
      row('Total Power', pow(summary.bands ? summary.bands.totalPower : null), powerSub(summary)) +
      svg(H, body + gapMarks) +
      '<p class="chart-note">' +
      esc(
        'Each column is ' +
          (n / bks.length).toFixed(1) +
          ' epochs averaged, each cell one ' +
          sp.binHz +
          ' Hz bin up to the engine’s ' +
          nb +
          ' Hz ceiling. Shade is log₁₀ power against this night’s own 5th-to-95th centile of ' +
          all.length +
          ' finite bins, in ' +
          SPEC_LEVELS +
          ' levels, so it compares epochs inside this night and not across nights. ' +
          absentCols +
          ' of ' +
          bks.length +
          ' columns carry no spectrum and are drawn in the colour or the stripes of each reason they hold. ' +
          (mixedCols ? mixedCols + ' of them hold more than one reason, and each reason takes its share of the height. ' : '') +
          refusedEpochs +
          ' of ' +
          n +
          ' epochs carry no spectrum; ' +
          partialCols +
          ' painted columns average over at least one of them. ' +
          (partialCols ? 'Each of those epochs has a mark at its own time. ' : '') +
          cells +
          ' rects paint the rest, merged from ' +
          (bks.length - absentCols) * nb +
          ' cells.'
      ) +
      '</p>' +
      /* A (Tern #24090) — a row with bins HAS a spectrum, whatever its reason refuses. The reason
         `no-band-power` refuses the band shares only, so it is no entry of this legend. */
      absenceLegend(
        rows
          .filter(function (r) {
            return !r.bins;
          })
          .map(function (r) {
            return { reason: r.reason || 'no-spectrum' };
          }),
        'Every epoch in this night carries a spectrum.'
      )
    );
  }

  /* The reasons of a group of rows with no spectrum, in order of appearance, each with its count. */
  function reasonCounts(rows) {
    var out = [],
      i,
      j,
      why;
    for (i = 0; i < rows.length; i++) {
      why = rows[i].reason || 'no-spectrum';
      for (j = 0; j < out.length && out[j].reason !== why; j++);
      if (j === out.length) out.push({ reason: why, n: 0 });
      out[j].n++;
    }
    return out;
  }

  /* The legend the spectrogram and the absence timeline share: one entry per reason PRESENT, with
     its epoch count. A reason with no epoch never appears, so the legend cannot imply an absence
     the night did not carry. */
  function absenceLegend(rows, allText) {
    var seen = {},
      order = [],
      out = '',
      i,
      k,
      r;
    for (i = 0; i < rows.length; i++) {
      r = rows[i].reason || (rows[i].absentReason != null ? rows[i].absentReason : null);
      if (!r) continue;
      if (!seen[r]) {
        seen[r] = 0;
        order.push(r);
      }
      seen[r]++;
    }
    if (!order.length) return '<p class="chart-note">' + esc(allText || 'Every epoch in this night carries a spectrum.') + '</p>';
    for (i = 0; i < order.length; i++) {
      k = order[i];
      /* EGB-1 F3 · a per-reason count is a part of the epoch population, a direct census. */
      out +=
        '<span class="eg-lg">' +
        evBadge('Epoch population') +
        '<span class="eg-dot" style="background:' +
        absenceBg(k) +
        '"></span>' +
        esc((ABSENCE_WHY[k] || k) + ' — ' + seen[k] + (seen[k] === 1 ? ' epoch' : ' epochs')) +
        '</span>';
    }
    return '<div class="eg-legend">' + out + '</div>';
  }

  /* ── 2 · BAND POWER OVER TIME ─────────────────────────────────────────────────────────────────
     Five lines, one per band, each the band's own relative share per epoch group. The five share
     ONE y axis because they are shares of the same total, so a reader can see delta trade against
     beta. They are five independent series and not a stack: they do not sum to 100, for the same
     reason the band bar leaves a remainder — the bands stop at 30 Hz and the total runs to the
     ceiling. */
  function bandSeriesHtml(summary) {
    var sp = summary && summary.spectra;
    if (!sp) return '<p class="eg-empty">This summary carries no per-epoch spectrum.</p>';
    if (!sp.series) return '<p class="eg-empty">' + esc('No band series — ' + (sp.reason || 'no reason given')) + '</p>';
    var rows = sp.series,
      n = rows.length,
      bks = buckets(n, MAX_COLS),
      P = CH.P,
      H = 180,
      i,
      j,
      k,
      v;
    /* One pass per band over the epochs, then the group means. `vals` holds a null for every epoch
       with no spectrum, so `meanOf` drops it and an all-absent group stays null. */
    var series = {},
      ymx = 0,
      refusedCols = 0,
      dots = 0,
      drawn = 0;
    for (j = 0; j < BAND_ORDER.length; j++) {
      k = BAND_ORDER[j];
      var vals = [];
      /* THE ROW SHARE IS A FRACTION and the axis prints a percentage (Tern batch 52 §6). The engine
         writes each epoch's `rel` as `out / tot` (0 to 1), while the night's own `rel` is already a
         percentage (`pct1`). The series scales here, once, so the axis, the note and the band table
         read one unit. A null stays null, because 100 × null is 0 and a 0 % share is a measurement. */
      for (i = 0; i < n; i++) vals.push(rows[i].rel && rows[i].rel[k] != null && isFinite(rows[i].rel[k]) ? 100 * rows[i].rel[k] : null);
      var pts = [];
      for (i = 0; i < bks.length; i++) {
        v = meanOf(vals, bks[i][0], bks[i][1]);
        /* F2 (Tern batch 128) — a column holding a refused epoch is null, so the line lifts over it
           rather than averaging the rest as if the group were whole. */
        for (var ge = bks[i][0]; ge < bks[i][1]; ge++) {
          if (vals[ge] == null) {
            v = null;
            if (j === 0) refusedCols++;
            break;
          }
        }
        if (v != null && v > ymx) ymx = v;
        pts.push(v);
      }
      series[k] = pts;
    }
    if (!(ymx > 0)) return '<p class="eg-empty">No epoch in this night published a band share.</p>';
    var noBand = 0;
    for (i = 0; i < n; i++) if (rows[i].reason === 'no-band-power') noBand++;
    var sx = function (col) {
      return P.l + (bks.length < 2 ? 0 : (col / (bks.length - 1)) * (CH.W - P.l - P.r));
    };
    var sy = function (y) {
      return H - P.b - (y / ymx) * (H - P.t - P.b);
    };
    var body = frameOf(H, num(ymx, 1) + ' %', '0 %') + xTicks(H, n, sp.epochSec, summary.t0Ms, summary.hypnogram),
      legend = '';
    for (j = 0; j < BAND_ORDER.length; j++) {
      k = BAND_ORDER[j];
      var pp = [];
      for (i = 0; i < series[k].length; i++) pp.push({ x: sx(i), y: series[k][i] == null ? null : sy(series[k][i]) });
      var d = pathOf(pp);
      if (!d) continue;
      drawn++;
      body += '<path d="' + d + '" fill="none" stroke="' + BAND_COLOR[k] + '" stroke-width="1.3" stroke-linejoin="round" opacity=".92"/>';
      var alone = lonePoints(pp);
      if (j === 0) dots = alone.length;
      for (i = 0; i < alone.length; i++) body += '<circle cx="' + alone[i].x.toFixed(1) + '" cy="' + alone[i].y.toFixed(1) + '" r="1.6" fill="' + BAND_COLOR[k] + '"/>';
      /* THE SERIES CARRIES THE BADGE (owner 2026-08-16). Each legend entry is a registry abbr, so
         the grade on the line is the grade the registry gave that band. */
      legend += '<span class="eg-lg">' + evBadge(BAND_LABEL[k]) + '<span class="eg-dot" style="background:' + BAND_COLOR[k] + '"></span>' + esc(BAND_LABEL[k] + ' · ' + BAND_EDGE[k]) + '</span>';
    }
    return (
      svg(H, body) +
      '<div class="eg-legend">' +
      legend +
      '</div><p class="chart-note">' +
      esc(
        drawn +
          ' of ' +
          BAND_ORDER.length +
          ' bands are drawn, over ' +
          bks.length +
          ' groups of ' +
          (n / bks.length).toFixed(1) +
          ' epochs. The axis runs to the largest group mean, ' +
          num(ymx, 1) +
          ' %. The five are independent shares of (0, ' +
          sp.ceilHz +
          '] Hz power and do not sum to 100 %. A line LIFTS over a group that holds any absent epoch (' +
          refusedCols +
          ' of ' +
          bks.length +
          ' groups), because a segment drawn across it would claim a share this night never measured. A group that stands alone between two such groups is a dot (' +
          dots +
          ' per band).' +
          (noBand ? ' ' + noBand + ' of ' + n + ' epochs have a spectrum and no power in the five bands, so they count as absent here.' : '')
      ) +
      '</p>'
    );
  }

  /* ── 3 · SLOW-WAVE ACTIVITY PER NREM PERIOD ───────────────────────────────────────────────────
     One bar per NREM stretch and the engine's OWN least-squares line over them. The renderer never
     fits anything: `swa.fit` carries the slope and the intercept that produced the published
     percentage, so the line a reader sees is the line the number came from. A second fit here would
     be a second calculation of one claim, and the two would part the moment either side changed. */
  /* The number of a stretch in the night, counted from 0. An export from before D1 numbered its measured list, and one
     with no number at all takes the place in the list. */
  function swaNumber(per, i) {
    var k = per[i].period;
    return typeof k === 'number' && isFinite(k) ? k : i;
  }
  /* What the percentage is a percentage OF. When an earlier stretch is excluded, the start of the line is not a
     measurement, and the row says so. */
  function swaAgainst(sw) {
    var per = sw.periods || [],
      k = per.length ? swaNumber(per, 0) : 0;
    return k > 0 ? 'against stretch ' + (k + 1) + ', the first measured one; the line before it is an extrapolation' : 'against the first stretch';
  }

  /* The part of the fit that the chart can show, from the first place to the place `last`. Delta power is never
     negative, so a straight fit of a steep decay stops where it reaches zero. `null` when no part is above zero. */
  function swaFitSpan(fit, last) {
    var at = function (k) {
        return fit.intercept + fit.slope * k;
      },
      zero = fit.slope ? -fit.intercept / fit.slope : 0,
      a = at(0) < 0 ? zero : 0,
      b = at(last) < 0 ? zero : last;
    if (at(0) < 0 && at(last) < 0) return null;
    return { from: a, to: b, y0: Math.max(0, at(a)), y1: Math.max(0, at(b)), cut: a > 0 || b < last };
  }

  function swaHtml(summary) {
    var sw = summary && summary.swa;
    if (!sw) return '<p class="eg-empty">This summary carries no slow-wave trend.</p>';
    var per = sw.periods || [];
    if (!per.length) return '<p class="eg-empty">' + esc('No NREM stretch to draw — ' + resultWhy(swaReason(summary), 'no reason given')) + '</p>';
    var P = CH.P,
      H = 170,
      ymx = 0,
      last = swaNumber(per, per.length - 1),
      stretches = sw.population ? sw.population.stretches : null,
      slots = stretches > last + 1 ? stretches : last + 1, // an excluded stretch keeps an empty place
      i,
      v;
    for (i = 0; i < per.length; i++) {
      v = per[i].deltaPower;
      if (v != null && isFinite(v) && v > ymx) ymx = v;
    }
    if (sw.fit) {
      v = sw.fit.intercept + sw.fit.slope * last;
      if (v > ymx) ymx = v;
      if (sw.fit.intercept > ymx) ymx = sw.fit.intercept;
    }
    if (!(ymx > 0)) return '<p class="eg-empty">Every NREM stretch in this night measured no delta power.</p>';
    var span = CH.W - P.l - P.r,
      bw = (span / slots) * 0.62,
      sy = function (y) {
        return H - P.b - (y / ymx) * (H - P.t - P.b);
      },
      cx = function (k) {
        return P.l + ((k + 0.5) / slots) * span;
      };
    var body = frameOf(H, ymx >= 1 ? num(ymx, 2) : pow(ymx), '0'),
      bars = '',
      labs = '';
    for (i = 0; i < per.length; i++) {
      v = per[i].deltaPower;
      if (v == null || !isFinite(v)) continue;
      bars +=
        '<rect x="' +
        (cx(swaNumber(per, i)) - bw / 2).toFixed(1) +
        '" y="' +
        sy(v).toFixed(1) +
        '" width="' +
        bw.toFixed(1) +
        '" height="' +
        (H - P.b - sy(v)).toFixed(1) +
        '" fill="' +
        BAND_COLOR.delta +
        '" opacity=".72" rx="2"><title>' +
        esc('stretch ' + (swaNumber(per, i) + 1) + ' · epochs ' + per[i].fromEpoch + '–' + per[i].toEpoch + ' · ' + per[i].epochs + ' epochs · delta power ' + pow(v)) +
        '</title></rect>';
      labs += tx(cx(swaNumber(per, i)).toFixed(1), H - 6, String(swaNumber(per, i) + 1), 'middle');
    }
    body += bars + labs;
    var line = sw.fit ? swaFitSpan(sw.fit, last) : null;
    if (line) {
      body +=
        '<line x1="' +
        cx(line.from).toFixed(1) +
        '" y1="' +
        sy(line.y0).toFixed(1) +
        '" x2="' +
        cx(line.to).toFixed(1) +
        '" y2="' +
        sy(line.y1).toFixed(1) +
        '" stroke="#FF6B7A" stroke-width="1.6" stroke-dasharray="5 3"/>';
    }
    var pop = sw.population || {};
    return (
      row('SWA Decay', sw.decayPctPerPeriod == null ? '—' : num(sw.decayPctPerPeriod, 2) + ' %/period', sw.decayPctPerPeriod == null ? resultWhy(swaReason(summary)) : swaAgainst(sw)) +
      svg(H, body) +
      /* EGB-1 F4 · the bars are absolute delta power, a measured series. The only disc on this card
         graded the slope, which is the dashed line. Each series now carries its own disc. */
      '<div class="eg-legend"><span class="eg-lg">' +
      evBadge('NREM delta power') +
      '<span class="eg-dot" style="background:' +
      BAND_COLOR.delta +
      '"></span>delta power of one NREM stretch</span>' +
      (sw.fit ? '<span class="eg-lg">' + evBadge('SWA Decay') + '<span class="eg-dot" style="background:#FF6B7A"></span>least-squares fit</span>' : '') +
      '</div>' +
      '<p class="chart-note">' +
      esc(
        'One bar per NREM stretch, ' +
          (pop.measured == null ? '—' : pop.measured) +
          ' of ' +
          (pop.stretches == null ? '—' : pop.stretches) +
          ' measured and ' +
          (pop.excluded == null ? '—' : pop.excluded) +
          ' excluded. An excluded stretch keeps its number and its empty place. '
      ) +
      (sw.fit
        ? esc(
            (line ? 'The dashed line' : 'The fit') +
              ' is the engine’s own least squares, slope ' +
              pow(sw.fit.slope) +
              ' a stretch from ' +
              pow(sw.fit.intercept) +
              ' at stretch 1, which is the fit the percentage above reports. ' +
              (!line
                ? 'The fit is below zero at each stretch, and power cannot be, so no line is drawn. '
                : line.cut
                  ? 'The fit goes below zero in this night, and power cannot, so the line stops at zero. '
                  : '')
          )
        : esc('No line is drawn, because this summary carries no fit — ' + resultWhy(swaReason(summary), 'no reason given') + '. ')) +
      esc(
        'A stretch runs from sleep onset, or from the end of a REM period, to the start of the next REM period or the end of the record, and it reads only its light and deep epochs. Wake does not end a stretch, and a span of wake alone between two REM periods is not one. The x axis counts stretches and not hours.'
      ) +
      '</p>'
    );
  }

  /* ── 4 · THE SPINDLE RASTER OVER THE HYPNOGRAM ────────────────────────────────────────────────
     One tick per detection, at its own second, over a faint stage staircase. The engine publishes
     every detection with its start, its width, its epoch and its stage, so this figure draws the
     events the density counted rather than the density itself.

     NO SLOW-WAVE EVENTS ARE DRAWN. The owner's chart list asks for a spindle AND slow-wave raster,
     and this engine holds no slow-wave event detector — `swa` measures delta POWER per stretch, not
     individual waves. A row drawn from the power would be a different thing wearing the name, so
     the row is absent and the note says why.

     On the simulator path the generator's PLANTED spindles draw underneath, so a reader sees the
     detector against the plant. A recording has no plant and the second row is simply absent. */
  /* THE RUN STATE COMES FROM `stage`, the way the strip reads it: an epoch with no stage IS unscored,
     and its reason is a label on that fact, never the fact itself. An unscored epoch with no reason
     says so (Tern batch 65, A10). */
  function unscoredReason(e) {
    return e && e.stage == null ? e.absentReason || 'no-reason-given' : null;
  }

  /* The reasons of one unscored run. A run can hold more than one, and each then carries its count. */
  function unscoredWhy(run) {
    var parts = reasonCounts(
      run.map(function (e) {
        return { reason: unscoredReason(e) };
      })
    );
    return parts
      .map(function (p) {
        var why = p.reason === 'no-reason-given' ? 'no reason given' : ABSENCE_WHY[p.reason] || p.reason;
        return parts.length > 1 ? p.n + ' of ' + run.length + ': ' + why : why;
      })
      .join(' · ');
  }

  function spindleRasterHtml(summary, truth) {
    var sp = summary && summary.spindles;
    if (!sp) return '<p class="eg-empty">This summary carries no spindle answer.</p>';
    var ev = sp.spindles || [],
      hyp = summary.hypnogram || [],
      tail = summary.quality ? summary.quality.tailSec : null,
      /* THE LENGTH OF THE SAMPLES (Tern #24134): the epochs, and the tail that fills none. The stages and the
         events count seconds of samples. `durSec` runs to the end of the record, so it includes a hole
         that is not filled, and on a night with a 13 h hole it put each of them at the left edge. */
      dur = hyp.length ? hyp.length * (summary.epochSec || 30) + (tail > 0 ? tail : 0) : summary.durSec,
      P = CH.P,
      /* The rows of ticks stand off the staircase by the height of a letter, so four row names fit. */
      off = phone() ? 20 : 10,
      H = phone() ? 180 : 150,
      i,
      s;
    if (!(dur > 0)) return '<p class="eg-empty">This summary states no duration, so no event has a place on a time axis.</p>';
    var span = CH.W - P.l - P.r,
      hypTop = P.t + off + 6,
      hypBot = H - P.b - off - 16,
      hypH = hypBot - hypTop,
      sxSec = function (sec) {
        return P.l + (sec / dur) * span;
      };
    var body = frameOf(H, '', '') + xTicks(H, hyp.length || 1, summary.epochSec, summary.t0Ms, hyp);
    body += tx(P.l - 5, hypTop + 3, 'wake', 'end') + tx(P.l - 5, hypBot + 3, 'deep', 'end');
    /* The staircase is a STEP line and not a smoothed one: a stage holds for its whole epoch, and a
       slope between two epochs would draw a transition that took 30 s.

       ONE PATH PER CLASS, AND RUNS MERGE. An 8 h night holds 960 epochs, and a line element per
       epoch writes the stroke and the width 960 times over four distinct values. A sleeper holds
       one stage for many epochs at a time, so the merged runs number in the dozens. */
    var ep = summary.epochSec || 30,
      stepD = {},
      runStart = 0,
      stageKeys = Object.keys(STAGE_DEPTH),
      unscoredRects = '',
      nScoredRun = 0,
      ki,
      kk;
    for (i = 1; i <= hyp.length; i++) {
      if (i < hyp.length && hyp[i].stage === hyp[runStart].stage) continue;
      s = hyp[runStart].stage;
      if (s == null) {
        /* An unscored run is HATCHED, not left as a gap: a gap reads as a stage the line forgot. */
        unscoredRects +=
          '<rect x="' +
          sxSec(runStart * ep).toFixed(1) +
          '" y="' +
          hypTop +
          '" width="' +
          (sxSec(i * ep) - sxSec(runStart * ep)).toFixed(1) +
          '" height="' +
          hypH.toFixed(1) +
          '" fill="' +
          C.dim +
          '" opacity=".18"><title>' +
          esc('epochs ' + runStart + '–' + (i - 1) + ' · unscored — ' + unscoredWhy(hyp.slice(runStart, i))) +
          '</title></rect>';
      } else nScoredRun++;
      if (s != null && STAGE_DEPTH[s] != null) {
        stepD[s] = (stepD[s] || '') + 'M' + sxSec(runStart * ep).toFixed(1) + ',' + (hypBot - STAGE_DEPTH[s] * hypH).toFixed(1) + 'H' + sxSec(i * ep).toFixed(1);
      }
      runStart = i;
    }
    body += unscoredRects;
    if (!nScoredRun) body += tx(P.l + 6, hypTop + hypH / 2, 'no scored epoch in this night — nothing to stage', 'start');
    for (ki = 0; ki < stageKeys.length; ki++) {
      kk = stageKeys[ki];
      if (stepD[kk]) body += '<path d="' + stepD[kk] + '" fill="none" stroke="' + (STAGE_COLOR[kk] || C.dim) + '" stroke-width="1.6" opacity=".45"/>';
    }
    var plantRow = hypBot + off - 2,
      detRow = hypTop - off;
    /* THE TICKS CARRY NO PER-EVENT HOVER, and that is a measurement rather than a saving. An 8 h
       night holds over a thousand detections across 620 px, so two ticks sit inside one pixel and
       a pointer cannot reach one of them. A title per event would weigh more than the whole
       figure and would never open. The per-event second, stage, length and peak ratio travel in
       the export, which is where a reader can hold them. */
    var tickD = {};
    for (i = 0; i < ev.length; i++) {
      /* F3 (Tern batch 128) — a detection with no stage is NOT a wake detection. It takes its own key
         and is drawn in the absence grey below, with a title naming the absence. A stage name that this
         page does not know is not a wake detection either, so it takes the same grey and its own title. */
      kk = STAGE_DEPTH[ev[i].stage] == null ? (ev[i].stage == null ? 'absent' : 'unknown') : ev[i].stage;
      tickD[kk] = (tickD[kk] || '') + 'M' + sxSec(ev[i].atSec).toFixed(1) + ',' + (detRow - 7) + 'v8';
    }
    for (ki = 0; ki < stageKeys.length; ki++) {
      kk = stageKeys[ki];
      if (tickD[kk]) body += '<path d="' + tickD[kk] + '" fill="none" stroke="' + (STAGE_COLOR[kk] || C.dim) + '" stroke-width="1.1"/>';
    }
    if (tickD.absent) {
      body +=
        '<path d="' +
        tickD.absent +
        '" fill="none" stroke="' +
        C.dim +
        '" stroke-width="1.1" opacity=".6"><title>Detections with no stage: the hypnogram holds no scored epoch there, so no stage is claimed.</title></path>';
    }
    if (tickD.unknown) {
      body +=
        '<path d="' +
        tickD.unknown +
        '" fill="none" stroke="' +
        C.dim +
        '" stroke-width="1.1" opacity=".6"><title>Detections in a stage whose name this page does not know, so no stage colour is claimed.</title></path>';
    }
    body += tx(P.l - 5, detRow - 1, 'found', 'end');
    var planted = truth && truth.spindles ? truth.spindles : null;
    if (planted) {
      var plantD = '';
      for (i = 0; i < planted.length; i++) {
        plantD += 'M' + sxSec(planted[i].atSec).toFixed(1) + ',' + plantRow + 'v8';
      }
      if (plantD) body += '<path d="' + plantD + '" fill="none" stroke="' + C.dim + '" stroke-width="1.1" opacity=".85"/>';
      body += tx(P.l - 5, plantRow + 7, 'planted', 'end');
    }
    var pop = sp.population || {};
    return (
      row(
        'Spindles',
        sp.density == null ? '—' : num(sp.density, 2) + ' /min',
        sp.density == null ? resultWhy(sp.reason) : (pop.detections == null ? '—' : pop.detections) + ' detections over ' + spindleMinutes(pop)
      ) +
      svg(H, body) +
      '<p class="chart-note">' +
      esc(
        'Each upper tick is one detection at its own second, coloured by the stage it was found in, over the stage staircase. ' +
          /* ∅ · A night with no rate had no search, so its zeros are not counts. */
          (sp.density == null && !ev.length
            ? 'No detection is drawn, and no count exists: ' + resultWhy(sp.reason) + '. '
            : ev.length + ' detections are drawn and ' + (pop.excludedByHole == null ? '—' : pop.excludedByHole) + ' were dropped for touching an absent span. ')
      ) +
      (planted
        ? esc('The lower ticks are the ' + planted.length + ' spindles the simulator planted, so the two rows read as the detector against its own plant.')
        : esc('A recording carries no planted row, so the lower row is absent here.')) +
      esc(' Each stage draws one path, so a colour names the stage and no tick carries its own hover: over a thousand events share 620 px, and the per-event detail travels in the export.') +
      esc(' No slow-wave events are drawn: this engine measures delta power per NREM stretch and detects no individual slow wave, so a row drawn from the power would carry a name it did not earn.') +
      '</p>'
    );
  }

  /* ── 5 · THE ABSENCE TIMELINE ─────────────────────────────────────────────────────────────────
     The night as one strip, with every unscored stretch shaded in ITS OWN reason's colour. This is
     the complement of `% Analyzable`: the KPI says how much was scored and this figure says where
     the rest went and why. Runs of one reason merge, so the strip holds one rect per stretch and
     not one per epoch. */
  function absenceHtml(summary) {
    var hyp = (summary && summary.hypnogram) || [];
    if (!hyp.length) return '<p class="eg-empty">No epochs to draw.</p>';
    var P = CH.P,
      H = 86,
      span = CH.W - P.l - P.r,
      top = P.t + 6,
      h = H - P.b - top - 6,
      cw = span / hyp.length,
      i,
      run = 0,
      cur = unscoredReason(hyp[0]),
      rects = '',
      spans = 0,
      absent = 0;
    var emit = function (from, to, why) {
      var x = (P.l + from * cw).toFixed(1),
        w = ((to - from) * cw + 0.6).toFixed(1);
      if (!why) return '<rect x="' + x + '" y="' + top + '" width="' + w + '" height="' + h.toFixed(1) + '" fill="' + SPEC_ACCENT + '" opacity=".16"/>';
      spans++;
      absent += to - from;
      return (
        '<rect x="' +
        x +
        '" y="' +
        top +
        '" width="' +
        w +
        '" height="' +
        h.toFixed(1) +
        '" fill="' +
        absenceFill(why, 'egAb') +
        '" opacity=".78"><title>' +
        esc('epochs ' + from + '–' + (to - 1) + ' · ' + (ABSENCE_WHY[why] || why)) +
        '</title></rect>'
      );
    };
    for (i = 1; i <= hyp.length; i++) {
      var r = i < hyp.length ? unscoredReason(hyp[i]) : '\u0000';
      if (r === cur) continue;
      rects += emit(run, i, cur);
      run = i;
      cur = r;
    }
    var body = stripeDefs('egAb') + frameOf(H, '', '') + rects + xTicks(H, hyp.length, summary.epochSec, summary.t0Ms, hyp);
    var q = summary.quality || {};
    return (
      row('% Analyzable', pct(q.analyzablePct), analyzableSub(q, hyp.length - absent + ' of ' + hyp.length + ' epochs scored')) +
      svg(H, body) +
      absenceLegend(
        hyp.map(function (e) {
          return { reason: unscoredReason(e) };
        }),
        'Every epoch in this night was scored.'
      ) +
      '<p class="chart-note">' +
      esc(
        'The pale strip is the scored night and each shaded stretch is unscored, in its own reason’s colour. ' +
          spans +
          ' stretches hold ' +
          absent +
          ' of ' +
          hyp.length +
          ' epochs. Two stretches of one reason stay apart, because a merged strip would read as one longer absence than the night carried.'
      ) +
      '</p>'
    );
  }

  /* ── EVERY SIMULATOR SURFACE SAYS WHAT IT IS (owner order 2026-11-14, board #6256 item 7) ──
     The label rides `summary.source`, which `compute` carries from the frame, so an EDF run cannot
     claim it and a demo cannot lose it. The app's own status text used to carry this sentence and
     `renderSummary` then overwrote the status line at the end of its own run, so the demo showed no
     label at all. One owner of the sentence, and it is this function. */
  function synthNote(summary) {
    if (!summary || summary.source !== 'synthetic') return '';
    return '<p class="chart-note">\u26a0 synthetic \u2014 not a recording: authored arithmetic from the EEGDex simulator, so every number below describes the generator rather than a person.</p>';
  }

  function renderSummary(summary, truth) {
    var st = $('egStatus');
    /* A refused or empty summary fills nothing, so it must not leave the previous night on screen. */
    clearSummary();
    if (!summary || summary.err) {
      if (st) {
        st.textContent = summary && summary.err ? summary.err + (summary.reason ? ' (' + summary.reason + ')' : '') : 'nothing to render';
      }
      return;
    }
    var arch = summary.architecture || {},
      b = summary.bands || {},
      pop = b.population || {};
    var k = '';
    var ab = summary.architectureAbsence || {},
      archWhy = function (key) {
        return ab[key] ? ARCH_WHY[ab[key]] || ab[key] : 'absent, with no reason given';
      };
    var subs = scoredSubs(summary, summary.epochSec);
    k += kpi('% Analyzable', pct(summary.quality ? summary.quality.analyzablePct : null), subs.analyzable);
    k += kpi('TST', arch.TST == null ? '—' : num(arch.TST, 2) + ' h', subs.TST, archWhy('TST'));
    k += kpi('SE', pct(arch.SE), subs.SE, archWhy('SE'));
    k += kpi('Light %', pct(arch.lightPct), 'of total sleep time', archWhy('lightPct'));
    k += kpi('Deep %', pct(arch.deepPct), 'of total sleep time', archWhy('deepPct'));
    k += kpi('REM %', pct(arch.remPct), 'of total sleep time', archWhy('remPct'));
    var spk = summary.spindles || null;
    k += kpi(
      'Spindles',
      spk && spk.density != null ? num(spk.density, 2) + ' /min' : '—',
      spk && spk.density != null ? 'over ' + spindleMinutes(spk.population) : resultWhy(spk && spk.reason, 'no spindle answer'),
      resultWhy(spk && spk.reason, 'no spindle answer')
    );
    k += kpi('Total Power', pow(b.totalPower), powerSub(summary), resultWhy(b.reason, 'no band summary'));
    k += kpi(
      'α/θ',
      num(b.alphaTheta, 3),
      b.alphaTheta == null ? resultWhy(b.ratioReason, 'refused') : 'median over ' + (pop.ratioEpochs == null ? '—' : pop.ratioEpochs) + ' epochs',
      resultWhy(b.ratioReason || b.reason, 'refused')
    );
    var grid = $('egKpiGrid');
    if (grid) setHTML(grid, k + tileCautionNote(summary));
    var title = $('egKPI');
    if (title) title.style.display = '';
    var sn = synthNote(summary);
    fill('egHypnoCard', 'egHypno', sn + longRecordNote(summary) + hypnoHtml(summary, truth));
    fill('egArchCard', 'egArch', sn + archHtml(summary));
    fill('egBandsCard', 'egBands', sn + bandHtml(summary));
    /* THE FIVE FIGURES, each one carrying the same `synthNote` as the tables above. A chart over the
       simulator says what it is in its own card, because a reader who scrolls to one figure never
       saw the sentence on the first (owner order 2026-11-14, board #6258). */
    fill('egSpectroCard', 'egSpectro', sn + spectroHtml(summary));
    fill('egBandTimeCard', 'egBandTime', sn + bandSeriesHtml(summary));
    fill('egSwaCard', 'egSwa', sn + swaHtml(summary));
    fill('egRasterCard', 'egRaster', sn + spindleRasterHtml(summary, truth));
    fill('egAbsenceCard', 'egAbsence', sn + absenceHtml(summary));
    fill('egQualityCard', 'egQuality', sn + qualityHtml(summary));
    if (st) {
      st.textContent =
        (summary.source === 'synthetic' ? 'synthetic — not a recording · ' : '') +
        (summary.channel || 'channel label absent') +
        ' · ' +
        (summary.nEpochs == null ? '—' : summary.nEpochs) +
        ' epochs · ' +
        (summary.fs == null ? '—' : num(summary.fs, 0) + ' Hz');
    }
    pages(summary, truth);
  }

  /* ── SELF-INGEST · THE REVIEW OF THIS NODE'S OWN EXPORT ──────────────────────────────────────────
     Row `2026-12-05-two-nodes-promise-a-lossless-re-load-they-never-built`; the pattern is the
     CPAPDex pass of SELF-INGEST-FOLLOWUPS-2026-07-03. It draws only when the app hands it the
     result of `EEGDSP.loadOwnExport`. The CSS is injected from THIS module and never from the
     `.src.html` shell.

     EVERY NUMBER IS THE STORED ONE. The cards are the same builders the live page uses, over the
     view `EEGDSP.reviewSummary` rebuilt from the export, so a stored value keeps its badge and its
     own absence reason. A figure whose input the export does not carry is GREYED with the name of
     that input, and no curve is drawn for it (§∅). */
  var REVIEW_BANNER_ID = 'egReviewBanner';

  function injectSelfIngestCSS() {
    if (typeof document === 'undefined' || document.getElementById('eeg-selfingest-css')) return;
    var css =
      '.eeg-review-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(255,184,77,.08);border:1px solid rgba(255,184,77,.28);font-size:13px;color:var(--text2);line-height:1.5}' +
      '.eeg-review-banner .erb-tag{display:inline-flex;align-items:center;gap:6px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#FFB84D)}' +
      '.eeg-review-banner .erb-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#FFB84D)}' +
      '.eeg-greyed{opacity:.72}.eeg-greyed strong{display:block;color:var(--text2);font-size:13px;margin-bottom:4px}' +
      '@media print{body.eeg-review .eeg-greyed-card{display:none!important}}';
    var st = document.createElement('style');
    st.id = 'eeg-selfingest-css';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }

  function clearReviewChrome() {
    if (typeof document === 'undefined') return;
    var b = document.getElementById(REVIEW_BANNER_ID);
    if (b && b.parentNode) b.parentNode.removeChild(b);
    if (document.body && document.body.classList) document.body.classList.remove('eeg-review');
    for (var i = 0; i < SUMMARY_SLOTS.length; i++) {
      var c = $(SUMMARY_SLOTS[i][0]);
      if (c && c.classList) c.classList.remove('eeg-greyed-card');
    }
  }

  /* The banner names the build that MADE the export, never this page's own build. A field the
     export does not carry is named as absent. */
  function reviewBannerHtml(review) {
    var p = (review && review.provenance) || null,
      made = p && (p.buildHash || p.manifestHash || p.build) ? String(p.buildHash || p.manifestHash || p.build) : null,
      n = review && Array.isArray(review.events) && !review.eventsAbsent ? review.events.length : null;
    return (
      '<span class="erb-tag"><span class="erb-dot"></span>Review mode</span><span>' +
      esc(
        'This is EEGDex’s own export, shown as stored and not recomputed on load. ' +
          (made ? 'The build that made it: ' + made + '. ' : 'The export names no build stamp. ') +
          (review && review.generated ? 'Written ' + review.generated + '. ' : '') +
          (review && review.scrubbed ? 'Device identifiers were scrubbed before it was written. ' : '')
      ) +
      /* SLX-5 (reviewer item 945, S2) · THE COUNT CARRIES ITS DISC. The whole sentence was one escaped
         string, so no disc could sit on its one figure. The count is of stored stage changes, so it
         takes the grade of the hypnogram that made them. */
      (n == null ? '' : evBadge('Hypnogram')) +
      ' ' +
      /* A list that the export does not carry is named. `0` is the count of a stored, empty list. */
      esc(
        (n == null ? 'The export carries no stage-change event list. ' : n + ' stage-change events are stored. ') +
          'The export carries no raw samples, so the figures over them are gray on the other pages.'
      ) +
      '</span>'
    );
  }

  function greyedHtml(what, needs) {
    return (
      '<p class="eg-empty eeg-greyed"><strong>' +
      esc(what) +
      ' — not in this export</strong>' +
      esc('This figure reads ' + needs + ', and the export does not carry it. Open the recording itself to draw it.') +
      '</p>'
    );
  }

  /* [content id, heading id, figure name, the input the export lacks] */
  var REVIEW_GREYED = [
    ['egSpectroCard', 'egSpectro', 'Spectrogram', 'the per-epoch spectrum'],
    ['egBandTimeCard', 'egBandTime', 'Band power over time', 'the per-epoch band shares'],
    ['egSwaCard', 'egSwa', 'Slow-wave activity', 'the per-stretch slow-wave fit'],
    ['egRasterCard', 'egRaster', 'Spindle raster', 'the spindle detections'],
    ['egSqTableCard', 'egSqTable', 'Signal-quality table', 'the per-channel census of the raw samples']
  ];

  /* The stored view keeps `truncated` and the two record counts. The live page names a truncated night in
     its status line, so the review names it too. `null` means that the export did not say. */
  /* A tally of `{ reason: count }`, as `5 refused row(s) (bad-hex 5)`. An empty tally gives no text. */
  function lossTally(tally, what) {
    var keys = Object.keys(tally || {}),
      n = 0;
    if (!keys.length) return '';
    var each = keys.map(function (k) {
      n += tally[k];
      return k + ' ' + tally[k];
    });
    return n + ' ' + what + ' (' + each.join(', ') + ')';
  }
  /* What a Muse night lost, by cause. The status line and the stored view print one text. */
  function streamLossText(loss) {
    if (!loss) return '';
    return [
      loss.gapCount ? loss.gapCount + ' gap(s), ' + loss.lostRecords + ' records absent' : '',
      loss.restarts ? loss.restarts + ' reconnect(s)' : '',
      lossTally(loss.refusedRows, 'refused row(s)'),
      lossTally(loss.unparsable, 'unreadable packet(s)')
    ]
      .filter(Boolean)
      .join(', ');
  }

  function reviewLossNote(v) {
    if (!v || v.truncated !== true) return '';
    var lost = v.numRecords != null && v.recordsRead != null ? v.numRecords - v.recordsRead : null;
    var stream = streamLossText(v.streamLoss);
    return ' · the stored night is truncated' + (lost > 0 ? ', ' + lost + ' of ' + v.numRecords + ' records absent' : '') + (stream ? ': ' + stream : '');
  }

  function renderReview(review) {
    var st = $('egStatus'),
      v = review && review.ok ? review.view : null,
      i;
    clearSummary();
    if (!v) {
      if (st) st.textContent = (review && review.message) || 'nothing to review';
      return;
    }
    injectSelfIngestCSS();
    var anchor = $('egKPI'),
      place = $('egNotices') || anchor;
    if (typeof document !== 'undefined' && place && place.parentNode) {
      var ban = document.createElement('div');
      ban.id = REVIEW_BANNER_ID;
      ban.className = 'eeg-review-banner';
      setHTML(ban, reviewBannerHtml(review));
      place.parentNode.insertBefore(ban, place);
      if (document.body && document.body.classList) document.body.classList.add('eeg-review');
    }
    var arch = v.architecture || {},
      b = v.bands || {},
      pop = b.population || {},
      ab = v.architectureAbsence || {},
      archWhy = function (key) {
        return ab[key] ? ARCH_WHY[ab[key]] || ab[key] : 'absent, with no reason given';
      },
      spk = v.spindles || null,
      k = '';
    var rsubs = scoredSubs(v, v.epochSec);
    k += kpi('% Analyzable', pct(v.quality ? v.quality.analyzablePct : null), rsubs.analyzable);
    k += kpi('TST', arch.TST == null ? '—' : num(arch.TST, 2) + ' h', rsubs.TST, archWhy('TST'));
    k += kpi('SE', pct(arch.SE), rsubs.SE, archWhy('SE'));
    k += kpi('Light %', pct(arch.lightPct), 'of total sleep time', archWhy('lightPct'));
    k += kpi('Deep %', pct(arch.deepPct), 'of total sleep time', archWhy('deepPct'));
    k += kpi('REM %', pct(arch.remPct), 'of total sleep time', archWhy('remPct'));
    k += kpi(
      'Spindles',
      spk && spk.density != null ? num(spk.density, 2) + ' /min' : '—',
      spk && spk.density != null ? 'over ' + spindleMinutes(spk.population) : resultWhy(spk && spk.reason, 'no spindle answer'),
      resultWhy(spk && spk.reason, 'no spindle answer')
    );
    /* The export carries the number and not the amplitude unit, so the tile says which of the two
       is absent instead of calling the unit undeclared. */
    k += kpi('Total Power', pow(b.totalPower), 'median epoch · the export carries no amplitude unit', resultWhy(b.reason, 'no band summary'));
    k += kpi(
      'α/θ',
      num(b.alphaTheta, 3),
      b.alphaTheta == null ? resultWhy(b.ratioReason, 'refused') : 'median over ' + (pop.ratioEpochs == null ? '—' : pop.ratioEpochs) + ' epochs',
      resultWhy(b.ratioReason || b.reason, 'refused')
    );
    var grid = $('egKpiGrid');
    if (grid) setHTML(grid, k + tileCautionNote(v));
    if (anchor) anchor.style.display = '';
    var sn = synthNote(v);
    fill('egHypnoCard', 'egHypno', sn + longRecordNote(v) + hypnoHtml(v, null));
    fill('egArchCard', 'egArch', sn + archHtml(v));
    fill('egBandsCard', 'egBands', sn + bandHtml(v));
    fill('egAbsenceCard', 'egAbsence', sn + absenceHtml(v));
    fill('egQualityCard', 'egQuality', sn + qualityHtml(v));
    for (i = 0; i < REVIEW_GREYED.length; i++) {
      fill(REVIEW_GREYED[i][0], REVIEW_GREYED[i][1], greyedHtml(REVIEW_GREYED[i][2], REVIEW_GREYED[i][3]));
      var gc = $(REVIEW_GREYED[i][0]);
      if (gc && gc.classList) gc.classList.add('eeg-greyed-card');
    }
    if (st) {
      st.textContent =
        'Review of a stored EEGDex export — not recomputed · ' +
        (v.source === 'synthetic' ? 'synthetic — not a recording · ' : '') +
        (v.channel || 'channel label absent') +
        ' · ' +
        (v.nEpochs == null ? '—' : v.nEpochs) +
        ' epochs' +
        reviewLossNote(v);
    }
    pages(v, null, true);
  }

  /* The two numbers that this node refuses for each input, with the words of their reason. */
  function refusals(summary) {
    var ref = (summary && summary.refused) || {};
    return REFUSAL_ORDER.filter(function (k) {
      return ref[k];
    }).map(function (k) {
      return { name: k === 'contactPct' ? 'Contact (% Contact)' : 'Frontal asymmetry (FAA)', label: REFUSAL_LABEL[k], why: REFUSAL_WHY[ref[k].reason] || ref[k].reason || 'refused' };
    });
  }

  /* THE SHARED SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4). The slab lives in
     `sq-table.js`, which EEGDex.src.html loads before this module. The factory refuses a partial
     dependency set, so this node declares what it holds and what it does not: the badge hook and
     the palette are real, and `lineChart` is a NAMED REFUSAL.

     EEGDex draws NO §3d drift panels. It holds no drift profile and no second clock on either
     ingest road, so a drift card would print one node-wide absence on every load. `sqDriftPanels`
     is the only reader of `lineChart` and of `C.blue/teal/amber`, which this node's palette does
     not carry. A silent stub would draw a colourless empty panel if a later edit ever wired the
     card; this one throws by name at that edit, in the browser gate that runs it. */
  function sqNoLineChart() {
    throw new Error('EEGDex wires no sqDriftPanels: this node has no drift profile, so eegdex-render.js passes no lineChart');
  }
  var _SQ_UI = SQTable.makeTable({ badge: evBadge, lineChart: sqNoLineChart, colors: C });
  var sqTable = _SQ_UI.sqTable;

  /* The shared parts of the look ask the page for a badge by this name. */
  global.evBadge = evBadge;
  global.EEGUI = {
    synthNote: synthNote,
    streamLossText: streamLossText,
    renderSummary: renderSummary,
    scoredSubs: scoredSubs,
    clearSummary: clearSummary,
    /* SELF-INGEST: the review of this node's own export, and its three pure builders. */
    renderReview: renderReview,
    reviewBannerHtml: reviewBannerHtml,
    greyedHtml: greyedHtml,
    swaReason: swaReason,
    injectSelfIngestCSS: injectSelfIngestCSS,
    REVIEW_GREYED: REVIEW_GREYED,
    SUMMARY_SLOTS: SUMMARY_SLOTS,
    hypnoHtml: hypnoHtml,
    modelLine: modelLine,
    positionNote: positionNote,
    signNote: signNote,
    RELEASED: RELEASED,
    hypPer: hypPer,
    hypModal: hypModal,
    archHtml: archHtml,
    longRecordNote: longRecordNote,
    archCautionNote: archCautionNote,
    tileCautionNote: tileCautionNote,
    bandHtml: bandHtml,
    qualityHtml: qualityHtml,
    /* What `eegdex-night-render.js` reads, so a number and a reason have one text on every page. */
    esc: esc,
    num: num,
    pow: pow,
    resultWhy: resultWhy,
    startStamp: startStamp,
    archSpanNote: archSpanNote,
    channelRuleNote: channelRuleNote,
    refusals: refusals,
    ARCH_WHY: ARCH_WHY,
    sqTable: sqTable,
    SQ_ROWS: SQTable.SQ_ROWS,
    SQ_LEDGER_ID: SQTable.SQ_LEDGER_ID,
    spectroHtml: spectroHtml,
    bandSeriesHtml: bandSeriesHtml,
    swaHtml: swaHtml,
    spindleRasterHtml: spindleRasterHtml,
    absenceHtml: absenceHtml,
    absenceLegend: absenceLegend,
    buckets: buckets,
    meanOf: meanOf,
    pathOf: pathOf,
    powerSub: powerSub,
    ARCH_ROWS: ARCH_ROWS,
    ABSENCE_WHY: ABSENCE_WHY,
    RESULT_WHY: RESULT_WHY,
    tailNote: tailNote,
    ABSENCE_COLOR: ABSENCE_COLOR,
    reviewLossNote: reviewLossNote,
    SPEC_LEVELS: SPEC_LEVELS,
    SPEC_COLS: SPEC_COLS,
    MAX_COLS: MAX_COLS
  };
})(window);

// ESM-from-birth dual-mode (mirrors motiondex-render): the IIFE attaches window.EEGUI for the
// classic co-load consumers; this re-export lets the owned ESM bundle's eegdex-app.js import it.
export const EEGUI = window.EEGUI;
