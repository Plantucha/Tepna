/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   integrator-app.js — glue: ingest (drag-drop + picker), dedupe, run fusion,
   render, export/write-back. Plain global script. No DOM construction beyond
   wiring; rendering lives in integrator-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function () {
  var D = window.IntegratorDSP,
    R = window.IntegratorRender,
    L = window.IntegratorLong;
  var $ = function (id) {
    return document.getElementById(id);
  };

  var RECS = []; // normalized NodeRec[]
  var WARN = []; // ingest warnings
  var FUSION = null;
  var TOL = 120; // match tolerance seconds (configurable)
  var _longDirty = false; // longitudinal store changed since last render

  /* ── WHAT THE SKEW PASS REFUSED TO EXAMINE (D17, owner 2026-11-06) ────────────────────────────
     The banner above fires on a FINDING. A recording the pass VETOED produces no finding, so a
     night whose every rec was excluded printed nothing at all and read exactly like a night whose
     clocks agree. That is the silent absence §∅ forbids: an output over absent input reports the
     absence. `detectClockSkew` already writes one reader-ready `note` per rec PER SOURCE into
     `vetoes`, and `seamCensus` states the channel for every rec — so this surfaces what the DSP
     decided and invents no judgement of its own.
     THREE STATES, NEVER TWO. A positive seam count is a refusal and rides in `vetoes`. A MEASURED
     `0` is a clean scan and stays silent here, because a banner on every clean night is noise. A
     `null` is UNKNOWN, and the owner's 2026-11-05 ruling reads an unexamined channel as unknown
     rather than as seam-free, so it gets a line of its own naming the node and the node's reason. */
  function skewSilenceLines(cs) {
    var out = [];
    if (!cs) return out;
    var vetoes = cs.vetoes || [];
    for (var i = 0; i < vetoes.length; i++) {
      var v = vetoes[i] || {};
      out.push('\u23f1 ' + (v.note || (v.node || '(unknown node)') + ' excluded from the clock-skew pass (' + (v.source || 'unstated reason') + ').'));
    }
    /* Grouped by the node's OWN reason token, never a reason this layer picked: `no-seam-sidecar`
       and `upstream-emitted-no-validity` are different states, and a reader who cannot tell them
       apart cannot tell a stream the box never scans from a node that published nothing. */
    var unknown = {};
    var unknownAny = false;
    var census = cs.seamCensus || [];
    for (var c = 0; c < census.length; c++) {
      var e = census[c] || {};
      if (e.seams !== null && e.seams !== undefined) continue;
      var why = e.seamsReason != null ? String(e.seamsReason) : 'reason unstated';
      if (!unknown[why]) unknown[why] = [];
      unknown[why].push(e.node || '(unknown node)');
      unknownAny = true;
    }
    if (unknownAny) {
      var byReason = [];
      for (var k in unknown) {
        if (Object.prototype.hasOwnProperty.call(unknown, k)) byReason.push(unknown[k].join(' + ') + ' (' + k + ')');
      }
      out.push('\u23f1 The recorded-seam channel reads UNKNOWN for ' + byReason.join(', ') + ' — an unexamined channel is not a clean one, so a seam may sit inside a fused span.');
    }
    /* The one line a reader needs when NOTHING came back: the pass ran, it refused, and the quiet
       above is refusal rather than agreement. Only when no finding survived, because a night with
       both a finding and a veto already shows the reader that the pass spoke. A refused shift is a
       finding of the pass too, and `skewRefusedLines` names it. */
    if (vetoes.length && !(cs.findings && cs.findings.length) && !(cs.unattributed && cs.unattributed.length) && !(cs.refused && cs.refused.length)) {
      out.push('\u23f1 The clock-skew pass compared nothing after excluding ' + vetoes.length + ' recording(s), so the absence of a correction above is NOT agreement between the clocks.');
    }
    return out;
  }

  /* ── A CORRECTION APPLIED WITHOUT A FINDING (2026-12-01; CROSS-DEVICE-CLOCK-SKEW §3.1) ─────────
     The banner fires on `cs.findings`, which only the PAIRWISE detector writes. The POOLED path in
     `runFusion` can still shift an undisciplined node (`cs.applied`, source 'pooled') when the
     pairwise pass names nobody: on the 2026-11-22 night the CPAP moved −82.4 min because its ECG
     pair peak (3.34) missed the pairwise floor (4), and no line on the page said so. A shift the
     reader cannot see is what §3.1 forbids, so each applied node that no finding already names gets
     one line: the offset, the estimator that produced it and its spread. Negative `offsetSec` moves
     the events EARLIER, so that device's clock runs AHEAD of the others. */
  /* Two records of one node: the line names the night that the finding is about (T3). */
  function skewNight(nodes, f) {
    var same = (nodes || []).filter(function (n) {
      return n && n.node === f.node;
    }).length;
    var n = same > 1 && f.rec != null ? nodes[f.rec] : null;
    return n ? ' in the record of ' + (n.date || n.label || 'an unknown date') : '';
  }
  function skewAppliedLines(cs) {
    var out = [];
    if (!cs || !cs.applied || !cs.applied.length) return out;
    /* By RECORD (T3): a finding on one night says nothing about a shift of another night of the node. */
    var key = function (x) {
      return x.node + '#' + (x.rec != null ? x.rec : '');
    };
    var named = {};
    (cs.findings || []).forEach(function (f) {
      if (f && f.node) named[key(f)] = true;
    });
    var _pairSpoke = (cs.findings && cs.findings.length) || (cs.unattributed && cs.unattributed.length);
    cs.applied.forEach(function (a) {
      if (!a || !a.node || named[key(a)] || a.offsetSec == null || !isFinite(a.offsetSec)) return;
      var abs = Math.abs(a.offsetSec);
      var fit = cs.fits && cs.fits[a.node];
      var how = [(a.source || 'unstated') + ' fit', a.spreadSec != null && isFinite(a.spreadSec) ? 'spread ' + a.spreadSec + ' s' : 'spread unstated'];
      if (fit && fit.nChannels != null && fit.nNodes != null) how.push(fit.nChannels + ' channels on ' + fit.nNodes + ' nodes');
      var stayed = (cs.notApplied || []).filter(function (n) {
        return n.node === a.node && n.reason === 'no-confident-fit-on-this-record';
      }).length;
      out.push(
        '⏱ ' +
          a.node +
          "'s internal clock runs " +
          (abs >= 60 ? (abs / 60).toFixed(1) + ' min' : Math.round(abs) + ' s') +
          ' ' +
          (a.offsetSec > 0 ? 'BEHIND' : 'AHEAD OF') +
          ' the other nodes. The fusion moved its events by that amount before it compared anything (' +
          how.join(', ') +
          '). ' +
          (_pairSpoke ? 'The pairwise check did not name this node.' : 'The pairwise check named no node, so this line is the only notice of the correction.') +
          ' Fix the device clock — this correction is fitted from the data, not authoritative.' +
          (stayed ? ' ' + stayed + ' other record' + (stayed === 1 ? '' : 's') + ' of ' + a.node + ' gave no confident fit, so nothing moved there.' : '')
      );
    });
    /* A shift that no rate confirmed says so, also when a finding already names the node. */
    cs.applied.forEach(function (a) {
      if (!a || !a.node || a.confirmed !== false) return;
      var why = {
        'nothing-can-test-the-shift': 'this check found no pair of rates that it can use',
        'heart-rate-cannot-tell': 'the heart rates cannot decide',
        'breathing-rate-cannot-tell': 'the breathing rates cannot decide',
        'heart-rate-finds-another-shift': 'the heart rates agree best after a shift of another size',
        'breathing-rate-finds-another-shift': 'the breathing rates agree best after a shift of another size'
      };
      out.push('⚠ The clock shift of ' + a.node + ' is applied but not confirmed: ' + (why[a.notConfirmedReason] || a.notConfirmedReason || 'no reason stated') + '.');
    });
    return out;
  }

  /* ── TWO CLOCKS DISAGREE AND ONE PAIR CANNOT SAY WHICH IS WRONG (board #20964, OV-1) ────────────
     `cs.unattributed` holds each skewed pair that names no node. Its line states the pair and says
     whether other evidence moved one of the two; it never picks a side itself. A pair that no
     confident fit confirms (`fitAgrees` is not true) gets a line with no size and no direction. */
  function skewPairLines(cs, al, tolSec) {
    var moved = {};
    ((al && al.applied) || []).forEach(function (m) {
      if (m && m.node) moved[m.node] = 'measured';
    });
    ((cs && cs.applied) || []).forEach(function (m) {
      if (m && m.node) moved[m.node] = m.source || 'unstated';
    });
    /* T1 (Tern #21000) — two records of one node give two entries for the same two clocks. The reader
       gets ONE line for each pair of nodes: one lag when the entries agree inside the match tolerance
       (the entry with the best evidence speaks), and every lag when they do not. */
    var tol = tolSec != null ? tolSec : 120;
    var pairs = [],
      byKey = {};
    ((cs && cs.unattributed) || []).forEach(function (p) {
      var turned = p.a > p.b;
      var key = JSON.stringify(turned ? [p.b, p.a] : [p.a, p.b]);
      if (!byKey[key]) pairs.push((byKey[key] = { a: p.a, b: p.b, reason: p.reason, lags: [] }));
      var g = byKey[key];
      /* P1 (Tern #21065) — only an entry that a confident fit confirms has a size to print. */
      if (p.fitAgrees === true) g.lags.push({ sec: g.a === p.a ? p.lagSec : -p.lagSec, peak: p.peakOverFloor });
    });
    return pairs.map(function (g) {
      var by = [g.a, g.b]
        .filter(function (n) {
          return Object.prototype.hasOwnProperty.call(moved, n);
        })
        .map(function (n) {
          return ' Other evidence moved ' + n + ' (' + moved[n] + ').';
        })
        .join('');
      if (!g.lags.length) return '⏱ The events of ' + g.a + ' and ' + g.b + ' are too few or too weak to compare the two clocks. This check states no difference and moved no events.' + by;
      var secs = g.lags.map(function (l) {
        return l.sec;
      });
      var agree = Math.max.apply(null, secs) - Math.min.apply(null, secs) <= tol;
      var best = g.lags.reduce(function (x, y) {
        return y.peak > x.peak ? y : x;
      });
      var said = (agree ? [best] : g.lags)
        .map(function (l) {
          var abs = Math.abs(l.sec);
          return (abs >= 60 ? (abs / 60).toFixed(1) + ' min' : Math.round(abs) + ' s') + ' ' + (l.sec > 0 ? 'BEHIND' : 'AHEAD OF') + ' ' + g.b + ' (evidence: ' + l.peak + '× over chance)';
        })
        .join(' in one record pair, and ');
      return (
        '⏱ The clocks of ' +
        g.a +
        ' and ' +
        g.b +
        ' disagree: ' +
        g.a +
        ' runs ' +
        said +
        (agree ? '' : ' in another') +
        (g.reason === 'no-single-clock' ? '. The other nodes do not show which clock is wrong' : '. One pair cannot show which clock is wrong') +
        ', so this check moved no events.' +
        by
      );
    });
  }

  /* A shift that the event fit proposed and the fusion did NOT apply. The reader must know that the events of
     two devices can stand on different clocks, so each refused shift gets one line with its reason. */
  function skewRefusedLines(cs, nodes) {
    var why = {
      'heart-rate-contradicts-the-shift': 'the heart rates of the devices agree better without it',
      'breathing-rate-contradicts-the-shift': 'the breathing rates of the devices agree better without it',
      'heart-rate-finds-another-shift': 'the heart rates agree best after a shift of another size',
      'breathing-rate-finds-another-shift': 'the breathing rates agree best after a shift of another size',
      'heart-rate-cannot-tell': 'the heart rates cannot decide',
      'breathing-rate-cannot-tell': 'the breathing rates cannot decide',
      'nothing-can-test-the-shift': 'this check found no pair of rates that it can use'
    };
    return ((cs && cs.refused) || []).map(function (r) {
      var abs = Math.abs(r.offsetSec);
      // Two records of one node: the line names the date of the refused one (T3).
      var same = (nodes || []).filter(function (n) {
        return n && n.node === r.node;
      }).length;
      var night = same > 1 && r.rec != null ? nodes[r.rec] : null;
      return (
        '⏱ The events of ' +
        r.node +
        (night ? ' in the record of ' + (night.date || night.label || 'an unknown date') : '') +
        ' fit the other nodes better after a shift of ' +
        (abs >= 60 ? (abs / 60).toFixed(1) + ' min' : Math.round(abs) + ' s') +
        (r.offsetSec > 0 ? ' later' : ' earlier') +
        '. The fusion did not apply it: ' +
        (why[r.reason] || r.reason) +
        '. Events of two devices can stand on different clocks, so read the event pairs of this night with care.'
      );
    });
  }

  /* A clock error that the event fit did not propose. The search moves no record, so the line says what to check. */
  function rateSearchLines(cs) {
    var found = cs && cs.rateSearch;
    return ((found && found.findings) || []).map(function (f) {
      var min = Math.round(Math.abs(f.offsetSec) / 60) + ' min';
      // A clock error belongs to a file, so the line names the file too.
      var files = (f.files || []).filter(Boolean);
      var others = (f.nodes || []).filter(function (n) {
        return n !== f.node;
      });
      return (
        (f.node
          ? '⏱ The clock of ' +
            f.node +
            ' can be wrong' +
            (files.length ? ' in ' + files.join(' and ') : '') +
            '. Its heart rate fits ' +
            (others.length ? others.join(' and ') : 'each other device') +
            ' better after a shift of about ' +
            min +
            (f.offsetSec > 0 ? ' later' : ' earlier')
          : '⏱ The clock of ' +
            f.nodes.join(' or ') +
            ' can be wrong' +
            (files.length ? ' (' + files.join(', ') + ')' : '') +
            (f.nodes.length > 2 ? '. ' + f.nodes[0] + ' has a measured clock, and the other devices agree with each other. The heart rates agree better' : '. The two heart rates agree better') +
            ' after a shift of about ' +
            min) + '. The fusion made no move for this shift. Check the clock of the device, and read the event pairs of this night with care.'
      );
    });
  }

  /* The search reads the heart rate only, so a CPAP without one gets no search. Silence would then read as a
     good clock. The line stays away when the box measured the clock, or when another line tells of its shift.
     It is a function of its own: the surface gate follows `cs` only into a helper with one parameter. */
  function untestedClockLines(cs, nodes, aligned) {
    var found = cs && cs.rateSearch;
    var lines = [];
    var named = function (list) {
      return (list || []).some(function (x) {
        return x && x.node === 'CPAPDex';
      });
    };
    var others = (nodes || []).some(function (n) {
      return n && n.node !== 'CPAPDex';
    });
    // A row with a reason is a pair that the search could not test, so it does not count as a search.
    var tried = ((found && found.pairs) || []).filter(function (p) {
      return p.nodes.indexOf('CPAPDex') >= 0;
    });
    var searched = tried.some(function (p) {
      return !p.reason;
    });
    if (found && named(nodes) && others && !searched && !named(aligned && aligned.applied) && !named(cs.findings) && !named(cs.refused))
      lines.push(
        '⏱ No heart rate could test the clock of CPAPDex. ' +
          (tried.length
            ? 'It has a heart rate, but the time that it shares with each other heart rate is too short, or a heart rate is flat.'
            : 'The search compares the heart rates of two devices, and it reads no breathing rate.') +
          ' A clock error that the events do not show gives no warning here.'
      );
    return lines;
  }

  /* ── A MEASURED CLOCK AND ITS CHECK (CPAP-CLOCK-CONSUMER §5) ────────────────────────────────────
     `fusion.clockAlignment` names each node that a MEASURED rung moved (the box's companion file),
     the pooled-fit residual beside it, and each measured rung the fusion refused. A residual over
     `flagSec` gets its own line, so a disagreement between the measurement and the fit is never quiet. */
  function clockAlignmentLines(al) {
    var out = [];
    if (!al) return out;
    var dur = function (sec) {
      var a = Math.abs(sec);
      return a >= 60 ? (a / 60).toFixed(1) + ' min' : Math.round(a * 10) / 10 + ' s';
    };
    (al.applied || []).forEach(function (a) {
      if (!a || !a.node || a.shiftMs == null || !isFinite(a.shiftMs)) return;
      var line =
        '⏱ ' +
        a.node +
        ': the box measured this clock (rung ' +
        a.rungLevel +
        ', ' +
        (a.rung || 'unnamed') +
        '). The fusion moved its events ' +
        dur(a.shiftMs / 1000) +
        ' ' +
        (a.shiftMs >= 0 ? 'later' : 'earlier') +
        ' before it compared anything, and fitted no skew on top. ';
      if (a.residualSec == null) line += 'No confident pooled fit, so nothing checked the measurement (' + (a.residualReason || 'no-fit') + ').';
      else line += 'Pooled-fit residual: ' + (a.residualSec >= 0 ? '+' : '−') + dur(a.residualSec) + '; the fit alone would have moved it ' + dur(a.rung3EquivalentSec) + '.';
      out.push(line);
      if (a.disagreementFlag === true)
        out.push(
          '⚠ ' +
            a.node +
            ': the pooled fit disagrees with the measured clock by ' +
            dur(a.residualSec) +
            ', more than ' +
            al.flagSec +
            ' s. Check the companion file and the device clock before you trust an event match.'
        );
    });
    (al.refused || []).forEach(function (r) {
      if (!r || !r.node) return;
      out.push('⏱ ' + r.node + ' declared a measured clock (' + (r.rung || 'unnamed') + ') that the fusion did not apply: ' + r.reason + '. The fitted path ran instead.');
    });
    return out;
  }

  /* ── A READBACK OF THE DEVICE'S OWN CLOCK (board #21065) ─────────────────────────────────────────
     An `rtc-readback` finding has no partner node and no chance ratio, so the sentence of a pairwise
     finding printed an empty list and `null×`. This line names the evidence that the finding has. */
  function readbackLine(cs, f) {
    var abs = Math.abs(f.offsetSec);
    var moved = (cs.applied || []).some(function (a) {
      return a.node === f.node && a.source === 'rtc-readback' && a.offsetSec === f.offsetSec;
    });
    var rest = (cs.notApplied || []).filter(function (n) {
      return n.node === f.node && n.reason === 'no-readback-on-this-record';
    }).length;
    var fit = cs.fits && cs.fits[f.node];
    return (
      '⏱ ' +
      f.node +
      "'s internal clock is WRONG — its timestamps run " +
      (abs >= 60 ? (abs / 60).toFixed(abs < 600 ? 1 : 0) + ' min' : Math.round(abs) + ' s') +
      ' ' +
      (f.offsetSec > 0 ? 'BEHIND' : 'AHEAD OF') +
      ' the capture host. The readback of its own clock gave this shift. ' +
      (moved ? 'Events were realigned by that amount before fusing.' : 'No events moved.') +
      (rest ? ' ' + rest + ' other record' + (rest === 1 ? '' : 's') + ' of ' + f.node + (rest === 1 ? ' has no readback, so it' : ' have no readback, so they') + ' did not move.' : '') +
      (moved && fit && fit.confident && fit.offsetSec != null ? ' As a check after that move, the fit finds ' + Math.round(fit.offsetSec) + ' s left.' : '') +
      ' Set the device clock.'
    );
  }

  /* A pairwise finding on a node whose own clock was read. The readback is the measurement, so this line
     never says that the clock of the node is WRONG: it points the reader at the partners (#21125, V1). */
  function heldByReadbackLine(cs, f, reason) {
    var abs = Math.abs(f.offsetSec);
    var rest = cs.notApplied.filter(function (n) {
      return n.node === f.node && n.reason === 'no-readback-on-this-record';
    }).length;
    return (
      '⏱ A comparison of events puts ' +
      f.node +
      ' ' +
      (abs >= 60 ? (abs / 60).toFixed(abs < 600 ? 1 : 0) + ' min' : Math.round(abs) + ' s') +
      ' ' +
      (f.offsetSec > 0 ? 'BEHIND' : 'AHEAD OF') +
      ' ' +
      f.againstNodes.join(' + ') +
      '. This finding was NOT applied, because the readback of its own clock ' +
      (reason === 'readback-moved-this-node' ? 'already moved ' + f.node : 'agrees with the capture host') +
      ' (evidence: ' +
      f.peakOverFloor +
      '× over chance). Compare the clock of ' +
      f.againstNodes.join(' + ') +
      ' with the capture host.' +
      (rest ? ' ' + rest + ' other record' + (rest === 1 ? '' : 's') + ' of ' + f.node + (rest === 1 ? ' has' : ' have') + ' no readback, and did not move.' : '')
    );
  }

  function recompute() {
    FUSION = D.runFusion(RECS, { toleranceSec: TOL });
    _syncExportButtons();
    R.renderChips(RECS, removeAt, clearAll);
    // P8/kernel: surface any node built against a different physiology kernel as a
    // visible banner alongside ingest warnings — a silent threshold drift otherwise.
    var warnAll = WARN.slice();
    var ka = FUSION && FUSION.kernelAudit;
    if (ka && ka.mismatches && ka.mismatches.length) {
      ka.mismatches.forEach(function (m) {
        warnAll.push('Node ' + m.node + ' built against kernel ' + (m.hash || '(none)') + ', expected ' + (ka.expected || '(unknown)') + ' — thresholds may differ.');
      });
    }
    /* CROSS-DEVICE-CLOCK-SKEW §3.1 — a fitted time correction MUST be visible. The device on the
       reference deployment sits on its own cell network, so it cannot be NTP-disciplined: this
       banner is permanent infrastructure, not transitional. Every night it fires, the reader is told
       which node's clock is wrong, by how much, on what evidence, and that the fusion realigned it
       before comparing anything. */
    var cs = FUSION && FUSION.clockSkew;
    if (cs && cs.findings && cs.findings.length) {
      cs.findings.forEach(function (f) {
        if (f.source === 'rtc-readback') {
          warnAll.push(readbackLine(cs, f));
          return;
        }
        var mins = Math.abs(f.offsetSec) / 60;
        /* A readback holds the finding of its node; the pooled fit holds the finding of one record (T3). */
        var held = (cs.notApplied || []).filter(function (n) {
          return n.node === f.node && (/^readback-/.test(n.reason) || (/^pooled-fit-/.test(n.reason) && n.rec === f.rec));
        })[0];
        var byReadback = held && (held.reason === 'readback-moved-this-node' || held.reason === 'readback-found-this-clock-right');
        /* The finding moved the records that nothing read. The records with a readback stayed. */
        var partly =
          byReadback &&
          (cs.applied || []).some(function (a) {
            return a.rec === f.rec && a.source !== 'rtc-readback';
          });
        var own = partly
          ? cs.notApplied.filter(function (n) {
              return n.node === f.node && /^readback-/.test(n.reason);
            }).length
          : 0;
        if (byReadback && !partly) {
          warnAll.push(heldByReadbackLine(cs, f, held.reason));
          return;
        }
        warnAll.push(
          '⏱ ' +
            f.node +
            "'s internal clock is WRONG" +
            skewNight(FUSION.nodes, f) +
            ' — its timestamps run ' +
            (mins >= 1 ? mins.toFixed(mins < 10 ? 1 : 0) + ' min' : Math.round(Math.abs(f.offsetSec)) + ' s') +
            ' ' +
            (f.offsetSec > 0 ? 'BEHIND' : 'AHEAD OF') +
            ' ' +
            f.againstNodes.join(' + ') +
            (!held || partly
              ? '. Events were realigned by that amount before fusing'
              : held.reason === 'pooled-fit-refused'
                ? '. This finding was NOT applied: the pooled fit chose ' + held.refusedNode + ' instead, a rate check refused that shift, and neither clock was moved'
                : '. This finding was NOT applied, because the pooled fit moved ' + held.movedNode) +
            ' (evidence: ' +
            f.peakOverFloor +
            '× over chance). Fix the device clock — this correction is fitted from the data, not authoritative.' +
            (own
              ? ' ' +
                own +
                ' other record' +
                (own === 1 ? '' : 's') +
                ' of ' +
                f.node +
                (own === 1 ? ' has its own readback, so this finding did not move it.' : ' have their own readback, so this finding did not move them.')
              : '')
        );
        /* WHICH SENSOR FOUND IT, AND WHAT EACH ONE SAID.
           The coarse finding above is scanned on a 30 s grid, so it cannot honestly be quoted finer
           than that. The fit (POOLED since POOLED-CLOCK-FIT-2026-07-31-BRIEF §5.5) refines it to
           seconds by scoring EVERY channel at one candidate offset, and — the part a reader needs in
           order to decide whether to believe it — still reports each contributing sensor SEPARATELY.
           That per-sensor line is not decoration: pooling would otherwise hide a genuinely disagreeing
           sensor, which is the one thing the old voting fit did better by leaving it out of the
           agreeing set. Under pooling the numbers are each channel's z AT THE CHOSEN OFFSET, which —
           unlike each channel's own argmax — are comparable to one another. A sensor that could not
           contribute is listed with its reason rather than omitted, because an absent contributor is
           itself information — the silent-zero failure this suite keeps finding. */
        var fit = cs.fits && cs.fits[f.node];
        if (fit) {
          var head =
            fit.offsetSec != null
              ? '⏱ …refined to ' +
                (fit.offsetSec / 60).toFixed(2) +
                ' min (' +
                Math.round(fit.offsetSec) +
                ' s)' +
                // The plateau the estimate sits in, NOT "how far apart the sensors were" — a hard match
                // window makes the peak flat over ~2×matchSec, and quoting the centre without the width
                // would state the instrument's precision as if it were the data's.
                (fit.spreadSec != null ? ', ±' + Math.round(fit.spreadSec / 2) + ' s resolution' : '') +
                (fit.z != null ? ', Z ' + fit.z.toFixed(1) + ' vs null ' + (fit.nullZ == null ? '?' : fit.nullZ.toFixed(1)) : '') +
                // AMBIGUOUS is a stronger statement than uncorroborated and must not hide inside it: a
                // rival offset within one noise unit means the evidence does not choose. Lead with that
                // rather than burying it in a parenthetical.
                (fit.ambiguous ? ' — ⚠ ' + fit.reason : fit.confident ? '' : ' — NOT established: ' + (fit.reason || 'single channel'))
              : '⏱ …could not be refined: ' + (fit.reason || 'no usable channel');
          var parts = (fit.channels || []).map(function (c) {
            if (!c.usable) return '· ' + c.node + '/' + c.channel + ': — (' + (c.reason || 'unusable') + ')';
            return (
              '· ' +
              c.node +
              '/' +
              c.channel +
              ': z ' +
              (c.zAtPeak == null ? '?' : c.zAtPeak.toFixed(1)) +
              (c.agreed ? '' : ' (own peak ' + (c.ownOffsetSec / 60).toFixed(2) + ' min — does NOT support this offset)')
            );
          });
          warnAll.push(head + (parts.length ? '  ' + parts.join('  ') : ''));
        }
      });
    }
    /* OUTSIDE the `cs.findings` guard above, deliberately: the case this answers is the one where
       that guard is false because every rec was vetoed. */
    var _silence = skewSilenceLines(cs);
    for (var _s = 0; _s < _silence.length; _s++) warnAll.push(_silence[_s]);
    var _refused = skewRefusedLines(cs, FUSION.nodes);
    for (var _r = 0; _r < _refused.length; _r++) warnAll.push(_refused[_r]);
    var _search = rateSearchLines(cs).concat(untestedClockLines(cs, FUSION.nodes, FUSION.clockAlignment));
    for (var _q = 0; _q < _search.length; _q++) warnAll.push(_search[_q]);
    var _applied = skewAppliedLines(cs);
    for (var _a = 0; _a < _applied.length; _a++) warnAll.push(_applied[_a]);
    var _al = FUSION && FUSION.clockAlignment;
    var _pairs = skewPairLines(cs, _al, TOL);
    for (var _p = 0; _p < _pairs.length; _p++) warnAll.push(_pairs[_p]);
    var _measured = clockAlignmentLines(_al);
    for (var _m = 0; _m < _measured.length; _m++) warnAll.push(_measured[_m]);
    R.renderAll(RECS, FUSION, warnAll);
    if (L) {
      try {
        L.render();
      } catch {}
    }
  }
  /* The files that gave records. When the page holds no record of a file, that file is behind no export, so it
     leaves the record of inputs. */
  var FROM = []; // { file, recs }
  function leaveFiles() {
    var gone = FROM.filter(function (x) {
      return !x.recs.some(function (r) {
        return RECS.indexOf(r) >= 0;
      });
    });
    if (!gone.length) return;
    FROM = FROM.filter(function (x) {
      return gone.indexOf(x) < 0;
    });
    if (window.GangliorProvenance)
      window.GangliorProvenance.takeBack(
        gone.map(function (x) {
          return x.file;
        })
      );
  }
  function removeAt(i) {
    RECS.splice(i, 1);
    leaveFiles();
    recompute();
  }
  function clearAll() {
    READS = []; // a file that is still open writes nothing after this
    READ_MB = READ_GOOD = 0;
    ui('stop');
    RECS = [];
    FROM = [];
    WARN = [];
    if (window.GangliorProvenance) window.GangliorProvenance.takeBackAll(); // the page holds no file
    recompute();
  }

  function ingestJSON(json, filename, file) {
    // A FUSION export (this page's own Export, or OverDex's "download fused" button) holds findings
    // already fused from node exports; it carries no ganglior_events of its own. normalizeFile reads
    // it as an Unknown node and says "unrecognized format", which tells the user nothing about what
    // to drop instead. Name the file kind and the node exports it was built from, then skip it.
    if (json && !Array.isArray(json) && (json.kind === 'fusion' || (json.schema && /\.fusion-export$/.test(json.schema.name || '')))) {
      var _built = Array.isArray(json.nodes)
        ? json.nodes
            .map(function (n) {
              return n && n.label;
            })
            .filter(Boolean)
        : [];
      WARN.push(
        '"' +
          (filename || 'file') +
          '" is a fusion export (output of the Integrator or OverDex), not a node export, so it has no events to fuse; skipped. ' +
          (_built.length ? 'Load the node exports it was built from: ' + _built.join(', ') + '.' : 'Load the node exports it was built from.')
      );
      return;
    }
    // Structural conformance (precise diagnostics; ADVISORY — never blocks ingest,
    // the adapters still read by structure). Surfaces exact reasons a node export is
    // malformed instead of the generic "no events found".
    if (json && json.schema && json.schema.name === 'ganglior.node-export' && window.CrossNightEnvelope && CrossNightEnvelope.validateNodeExport) {
      try {
        var vr = CrossNightEnvelope.validateNodeExport(json);
        // DEEP-AUDIT-II §8.1 — surface the WARNINGS too, not just the errors. They were computed and
        // thrown away, and one of them ('no ganglior_events[] — nothing to fuse') fires on exactly
        // the multi-record wrapper whose events were being silently dropped. Shown, it would have
        // announced the defect the first time a batched export was loaded, instead of the file
        // presenting as "no findings". Independent of the carrier-key fix in normalizeFile: this
        // describes what the FILE looks like, so it still speaks up if a future wrapper spelling
        // slips past MULTI_CARRIERS. Advisory — never blocks ingest.
        vr.errors.concat(vr.warnings).forEach(function (e) {
          WARN.push((filename || (json.schema && json.schema.node) || 'export') + ' — ' + e);
        });
      } catch (_) {}
    }
    var res = D.normalizeFile(json, filename);
    res.warnings.forEach(function (w) {
      WARN.push(w);
    });
    // A record keeps no timeseries, so the night report takes its few fields here, at load.
    if (window.IntegratorReport) IntegratorReport.attach(json, res.recs);
    if (res.recs.length) {
      var dd = D.dedupeRecs(RECS, res.recs);
      dd.warns.forEach(function (w) {
        WARN.push(w);
      });
      // a better export of one recording takes the place of the one loaded before it
      RECS = RECS.filter(function (r) {
        return dd.replaced.indexOf(r) < 0;
      });
      dd.kept.forEach(function (r) {
        RECS.push(r);
      });
      if (file) FROM.push({ file: file, recs: res.recs });
      leaveFiles();
    }
    // ── cross-node longitudinal: absorb any ganglior.crossnight envelope ──
    // Orthogonal to fusion — a multi-session node export carries BOTH an event
    // stream (→ fusion, above) and a crossNight block (→ longitudinal store here).
    if (L) {
      try {
        var li = L.ingest(json, filename);
        if (li && li.count) {
          /* E3 — THE TEXT WAITS FOR THE WRITE. It said "(persisted)" before the write ended, and also
             with no database open. */
          L.sayStored(
            function () {
              return WARN;
            },
            '✓ Longitudinal: absorbed ' + li.rows + ' day-summary row' + (li.rows === 1 ? '' : 's') + ' from ' + li.nodes.join(', '),
            li.saved,
            function () {
              recompute();
            }
          );
          if (li.badDates)
            WARN.push(
              '⚠ Longitudinal: ' +
                li.badDates +
                ' reading' +
                (li.badDates === 1 ? ' has' : 's have') +
                ' a date that is not a calendar date, so the view does not hold ' +
                (li.badDates === 1 ? 'it.' : 'them.')
            );
          /* An earlier reading also absorbs no row, but it raises the left-out count, so the view changed. */
          if (!li.rows && li.supplied && !(li.collisions && li.collisions.length)) WARN.push('⚠ Longitudinal: the view already holds a reading for each date of this file, so nothing changed.');
          /* XL-2 — an item with no date has no place on the axis, so its count stands beside the absorbed one. */
          if (li.undated) {
            var one = li.undated === 1;
            var word = (li.units.length === 1 ? li.units[0] : 'item') + (one ? '' : 's');
            WARN.push('⚠ Longitudinal: ' + li.undated + ' ' + word + (one ? ' has' : ' have') + ' no usable date, so the view leaves ' + (one ? 'it' : 'them') + ' out.');
          }
          /* IC-1 F4 — a night the store replaced is named on the app line, never left to the console. */
          if (li.collisions && li.collisions.length)
            WARN.push(
              '⚠ Longitudinal: ' +
                li.collisions.length +
                ' reading(s) left out, because the view holds one for each node and date (from: ' +
                (li.collisions
                  .map(function (c) {
                    return c.lostSrc;
                  })
                  .filter(Boolean)
                  .join(', ') || 'source unknown') +
                ').'
            );
          _longDirty = true;
        }
      } catch {
        /* never let longitudinal break fusion ingest */
      }
    }
  }

  /* The ring of a load (`dex-load-render.js`). Ninety nights are ready in less than a second, so the work is
     done in one piece. */
  var ASK_MB = 100,
    MB_PER_SEC = 45; // measured with ninety made-up nights of three exports each
  function ui(name) {
    var L = window.DexLoad;
    if (L && typeof L[name] === 'function') L[name].apply(L, Array.prototype.slice.call(arguments, 1));
  }
  function readFiles(fileList) {
    var files = Array.prototype.slice.call(fileList);
    if (!files.length) return;
    var mb =
      files.reduce(function (s, f) {
        return s + f.size;
      }, 0) / 1e6;
    if (!window.DexLoad) return readAll(files, mb);
    ui('large', {
      mb: mb,
      limit: ASK_MB,
      sec: mb / MB_PER_SEC,
      go: function () {
        readAll(files, mb);
      },
      stop: function () {
        files.forEach(function (f) {
          WARN.push('"' + f.name + '" was not read: you answered no');
        });
        recompute();
      }
    });
  }
  /* The files that the browser reads now, of each drop. The last one draws the page and ends the ring. `ends` answers
     false for a file that ended before, so an answer that comes after the limit of silence changes nothing. */
  var READS = [],
    READ_MB = 0,
    READ_GOOD = 0;
  function ring(at, what) {
    ui('quick', at, what, { title: 'Reading the exports', steps: 2, key: 'exports', size: READ_MB });
  }
  function ends(file) {
    var i = READS.indexOf(file);
    if (i < 0) return false;
    READS.splice(i, 1);
    return true;
  }
  function drawAfterLast() {
    if (READS.length) return;
    var draw = function () {
      recompute();
      if (READS.length) return; // a drop that came in between keeps the ring
      ui('over', READ_GOOD > 0);
      READ_MB = READ_GOOD = 0;
    };
    ring(2, 'the numbers and the charts');
    if (window.DexLoad) window.DexLoad.soon(draw);
    else draw();
  }
  function readAll(files, mb) {
    WARN = WARN.slice(); // keep prior warnings
    READS = READS.concat(files);
    READ_MB += mb;
    var sec = Math.round(60 + 3 * READ_MB);
    ring(1, READS.length === 1 ? 'the file' : READS.length + ' files');
    ui('watch', sec, function () {
      READS.splice(0).forEach(function (f) {
        WARN.push('"' + f.name + '" — gave no answer in ' + sec + ' s');
      });
      drawAfterLast();
    });
    files.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function () {
        if (!ends(file)) return;
        try {
          var json = JSON.parse(reader.result);
          ingestJSON(json, file.name, file);
          READ_GOOD++;
        } catch (err) {
          WARN.push('"' + file.name + '" — not valid JSON, skipped (' + err.message + ')');
        }
        drawAfterLast();
      };
      reader.onerror = function () {
        if (!ends(file)) return;
        WARN.push('"' + file.name + '" — could not be read');
        drawAfterLast();
      };
      reader.readAsText(file);
    });
  }

  /* ── drag-drop + picker ──────────────────────────────────────────────── */
  function bindLoad() {
    var dz = $('dropZone'),
      input = $('fileInput');
    if (input)
      input.addEventListener('change', function () {
        readFiles(input.files);
        input.value = '';
      });
    if (dz) {
      // skip interactive children (Choose-files is now data-act="clickEl"; the synth-line
      // isolates itself) so the zone doesn't also fire input.click() — CSP-strict migration.
      dz.addEventListener('click', function (e) {
        if (e.target.closest('button,a,label,select,input,.synth-line')) return;
        if (input) input.click();
      });
      ['dragenter', 'dragover'].forEach(function (ev) {
        dz.addEventListener(ev, function (e) {
          e.preventDefault();
          dz.classList.add('drag');
        });
      });
      ['dragleave', 'dragend', 'drop'].forEach(function (ev) {
        dz.addEventListener(ev, function (e) {
          e.preventDefault();
          dz.classList.remove('drag');
        });
      });
      dz.addEventListener('drop', function (e) {
        if (e.dataTransfer && e.dataTransfer.files) readFiles(e.dataTransfer.files);
      });
    }
    // also allow body-wide drop
    ['dragover', 'drop'].forEach(function (ev) {
      window.addEventListener(ev, function (e) {
        if (e.target.closest && e.target.closest('#dropZone')) return;
        e.preventDefault();
        if (ev === 'drop' && e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) readFiles(e.dataTransfer.files);
      });
    });
  }

  /* ── tolerance control ───────────────────────────────────────────────── */
  function bindTol() {
    var t = $('tolInput'),
      lbl = $('tolVal');
    if (!t) return;
    t.addEventListener('input', function () {
      TOL = +t.value;
      if (lbl) lbl.textContent = TOL + 's';
    });
    t.addEventListener('change', function () {
      TOL = +t.value;
      if (lbl) lbl.textContent = TOL + 's';
      recompute();
    });
  }

  /* ── export + write-back ─────────────────────────────────────────────── */
  // CSV cell — missing(null/undefined/NaN/±Inf)→blank · real 0 preserved · RFC-4180 + Excel-formula-safe.
  function csvCell(v) {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    v = String(v);
    if (v && '=+-@\t\r'.indexOf(v[0]) !== -1) v = '\t' + v;
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function csvDoc(rows) {
    return (
      '\uFEFF' +
      rows
        .map(function (r) {
          return r.map(csvCell).join(',');
        })
        .join('\r\n') +
      '\r\n'
    );
  }
  function download(name, obj) {
    var blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }
  /* ∅ A6 (Tern batch 73) — AN EXPORT OVER ZERO RECORDINGS IS STILL A FILE. `recompute()` runs
     `runFusion([])` after a Clear, so FUSION stays a truthy object and every Export button wrote a
     fusion of nothing: a window with no bounds, no nodes and no findings, named "undated". The
     guard refuses, and `_syncExportButtons` disables the buttons so the refusal reaches the reader
     before the click. */
  function _hasRecs() {
    return !!(RECS && RECS.length);
  }
  /* The night report prints one night. With two or more nights loaded the list beside the button gives
     the choice, and the newest night is the first choice. */
  function printNight() {
    var list = IntegratorReport.nights(RECS),
      sel = $('nightSel');
    if (!list.length) return;
    var at = sel && !sel.hidden && list[+sel.value] ? +sel.value : list.length - 1;
    IntegratorReport.print(
      list[at],
      list
        .filter(function (_n, i) {
          return i !== at;
        })
        .map(function (n) {
          return n.label;
        })
    );
  }
  function _syncNightReport() {
    var btn = document.getElementById('nightBtn'),
      sel = document.getElementById('nightSel');
    if (!btn || !sel || !window.IntegratorReport) return;
    var list = IntegratorReport.nights(RECS);
    if (list.length) btn.removeAttribute('disabled');
    else btn.setAttribute('disabled', '');
    var was = sel.selectedOptions && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : null;
    sel.textContent = '';
    list.forEach(function (n, i) {
      var o = document.createElement('option');
      o.value = String(i);
      o.textContent = n.label;
      sel.appendChild(o);
    });
    var keep = list.findIndex(function (n) {
      return n.label === was;
    });
    sel.value = String(keep >= 0 ? keep : list.length - 1);
    sel.hidden = list.length < 2;
  }
  function _syncExportButtons() {
    // A realm with no `getElementById` holds no buttons, so there is nothing to sync. The test
    // harness slices `recompute` into exactly such a realm.
    if (!document || typeof document.getElementById !== 'function') return;
    ['exportBtn', 'csvBtn', 'copyBtn', 'exportBtnMain', 'csvBtnMain', 'copyBtnMain'].forEach(function (id) {
      var b = document.getElementById(id);
      if (!b) return;
      if (_hasRecs()) b.removeAttribute('disabled');
      else b.setAttribute('disabled', '');
    });
    _syncNightReport();
  }
  function exportFusion() {
    if (!FUSION || !_hasRecs()) {
      return;
    }
    var out = D.buildFusionExport(RECS, FUSION);
    // EXPORT-HYGIENE §2: name via the shared exportName() — recording-anchored to the fusion window
    // start (getUTC*), span-aware, controlled-vocab; the fusion DIGEST is the window's 'summary'. The
    // old now() fallback (new Date().toISOString() = export-click, TZ-dependent — a Clock-Contract
    // fabrication) is DROPPED → exportName yields 'undated' when the window has no start (honest).
    var _ws = FUSION.window.startMs,
      _we = FUSION.window.endMs;
    var _span = _ws != null && _we != null ? Math.round((_we - _ws) / 864e5) : null;
    download(exportName({ node: 'Integrator', t0Ms: _ws != null ? _ws : null, kind: 'summary', ext: 'json', spanDays: _span }), out);
  }
  function copyFusion() {
    if (!FUSION || !_hasRecs()) return;
    var out = D.buildFusionExport(RECS, FUSION);
    navigator.clipboard &&
      navigator.clipboard.writeText(JSON.stringify(out, null, 2)).then(function () {
        var b = $('copyBtn');
        if (b) {
          var t = b.textContent;
          b.textContent = 'Copied ✓';
          setTimeout(function () {
            b.textContent = t;
          }, 1400);
        }
      });
  }
  /* Findings CSV — the fusion findings table (mirrors the on-screen #findTable) as tidy
     data: one row per finding, built from FUSION.findings (not a DOM scrape) so Type /
     Confidence / Duration are clean machine-readable values, missing→blank, real 0 kept. */
  function exportCSV() {
    if (!FUSION || !_hasRecs()) return;
    var head = ['Wall clock', 'Type', 'Confidence', 'Duration (s)', 'Nodes', 'Below chance', 'p(spurious)', 'Evidence'];
    var rows = [head];
    (FUSION.findings || []).forEach(function (f) {
      rows.push([
        f.tMs != null ? D.fmtDateTime(f.tMs) : '',
        f.type,
        f.conf,
        f.durSec != null ? f.durSec : '',
        (f.nodes || []).join(' + '),
        f.belowChance != null ? f.belowChance : '',
        f.pSpurious != null ? f.pSpurious : '',
        f.note
      ]);
    });
    // findings CSV = one row per finding → 'series'; recording-anchored + span-aware (EXPORT-HYGIENE §2),
    // now() fallback dropped (honest 'undated' when the window has no start).
    var _ws = FUSION.window.startMs,
      _we = FUSION.window.endMs;
    var _span = _ws != null && _we != null ? Math.round((_we - _ws) / 864e5) : null;
    var blob = new Blob([csvDoc(rows)], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = exportName({ node: 'Integrator', t0Ms: _ws != null ? _ws : null, kind: 'series', ext: 'csv', spanDays: _span });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }
  /* ── unified export bar (§28 contract) ──────────────────────────────────────
     Built from JS (mirrors hrvdex-dsp.js setting #exportBar.innerHTML) so the
     canonical eb- layout ships without editing Integrator.src.html — buildHash
     stays put and the committed fusion provenance fixtures stay reproducible.
     Integrator emits a fusion digest; JSON is the full cross-node currency, and
     CSV now serializes the fusion FINDINGS table (one row per finding) for quick
     spreadsheet / AI use (§28 matrix: JSON ✓, CSV ✓ findings, PDF ✓). The night report button prints one A4 page for one night
     (integrator-report.js), and its list shows only when two or more nights are loaded. */
  function buildExportBar() {
    var bar = $('exportBar');
    if (!bar) return;
    bar.innerHTML =
      '<span class="eb-label">Export</span>' +
      '<div class="eb-grp">' +
      '<button class="eb-btn eb-json" type="button" id="exportBtn">⬇ JSON</button>' +
      '<button class="eb-btn eb-csv" type="button" id="csvBtn">⬇ CSV</button>' +
      '<button class="eb-btn eb-pdf" type="button" id="pdfBtn">⬇ PDF</button>' +
      '<button class="eb-btn eb-pdf" type="button" id="nightBtn" title="Print one A4 page for one night">⬇ Night report</button>' +
      '<select class="eb-btn eb-ghost" id="nightSel" aria-label="Night of the report" hidden></select>' +
      '<span class="eb-div"></span>' +
      '<button class="eb-btn eb-ghost" type="button" id="copyBtn">Copy JSON</button>' +
      '</div>' +
      '<span class="eb-spacer"></span>' +
      '<div class="eb-grp">' +
      '<button class="eb-btn eb-ghost" type="button" id="addFilesBtn">+ Add files</button>' +
      '<button class="eb-btn eb-danger" type="button" id="clearAllBtn">✕ Clear</button>' +
      '</div>';
    $('exportBtn').addEventListener('click', exportFusion);
    $('csvBtn').addEventListener('click', exportCSV);
    $('copyBtn').addEventListener('click', copyFusion);
    $('pdfBtn').addEventListener('click', function () {
      window.print();
    });
    $('nightBtn').addEventListener('click', printNight);
    $('addFilesBtn').addEventListener('click', function () {
      var i = $('fileInput');
      if (i) i.click();
    });
    $('clearAllBtn').addEventListener('click', clearAll);

    // Unify the sidebar "Export" view's action row with the SAME eb- button set
    // (was legacy .btn-export "Download fusion JSON" / .btn "Copy to clipboard").
    var viewRow = $('exportBtnMain') ? $('exportBtnMain').parentElement : null;
    if (viewRow) {
      viewRow.className = 'eb-grp';
      viewRow.style.cssText = 'margin-top:16px;flex-wrap:wrap';
      viewRow.innerHTML =
        '<button class="eb-btn eb-json" type="button" id="exportBtnMain">\u2b07 JSON</button>' +
        '<button class="eb-btn eb-csv" type="button" id="csvBtnMain">\u2b07 CSV</button>' +
        '<button class="eb-btn eb-pdf" type="button" id="pdfBtnMain">\u2b07 PDF</button>' +
        '<button class="eb-btn eb-ghost" type="button" id="copyBtnMain">\u29c9 Copy JSON</button>';
      $('exportBtnMain').addEventListener('click', exportFusion);
      $('csvBtnMain').addEventListener('click', exportCSV);
      $('pdfBtnMain').addEventListener('click', function () {
        window.print();
      });
      $('copyBtnMain').addEventListener('click', copyFusion);
    }
    // The buttons are built after the first recompute, so set their state once here too.
    _syncExportButtons();
  }

  /* ── load bundled sample exports from uploads/ (verification convenience) ─
     These MUST be git-tracked synthetic exports, never the author's real recordings —
     a demo that names a gitignored path 404s in every clone/deploy (CPAP-REAL-CORPUS
     -FOLLOWUPS-II §3; gate: dex-tests.js "Demo-inputs"). The two files below are one made-up
     night: tools/gen-ecg-night-pair.mjs builds the ECG half on the timeline of the synthetic SpO2
     night, so the demo confirms all four desaturations. Until 2026-12-30 the demo read
     uploads/trio/2026-06-12/, which this comment called synthetic and which is a recorded night. */
  function bindSamples() {
    var b = $('loadSamples');
    if (!b) return;
    b.addEventListener('click', function () {
      var files = ['uploads/synthetic_ecg_night.node-export.json', 'uploads/OxyDex_synthetic_ecg_paired_summary.json'];
      var pending = files.length;
      files.forEach(function (path) {
        fetch(path)
          .then(function (r) {
            if (!r.ok) throw new Error(r.status);
            return r.text();
          })
          .then(function (text) {
            // A host that answers a missing path with a web page (status 200) would surface as
            // "Unexpected token '<'". The samples are git-tracked beside the source page only; a
            // served copy (docs/) has no uploads/ folder next to it.
            if (/^\s*</.test(text)) throw new Error('the host returned a web page, not the sample; this copy of the page has no uploads/ folder beside it');
            return JSON.parse(text);
          })
          .then(function (json) {
            ingestJSON(json, path.split('/').pop());
          })
          .catch(function (err) {
            WARN.push('Sample "' + path + '" unavailable (' + err.message + ') — drag files in manually.');
          })
          .finally(function () {
            if (--pending === 0) recompute();
          });
      });
    });
  }

  /* ── synthetic patient generator (shared coherence engine · dex-patient-gen.js) ─
     Builds N nights for one patient and feeds the REAL ingest path: per-node
     ganglior.crossnight envelopes (→ longitudinal trends + cross-node couplings)
     plus a fusable last night (→ same-night fusion finding). Up to 180 days. */
  function genSynthetic() {
    if (!window.DexPatientGen || !window.SYNTH) {
      WARN.push('Generator unavailable (SYNTH not loaded).');
      recompute();
      return;
    }
    var r = window.DexPatientGen.fromControls('genScenario', 'genDays');
    if (!r) return;
    var S = window.SYNTH;
    var oxyRows = [],
      ecgRows = [],
      gluRows = [],
      hrvRows = [],
      pulseRows = [];
    r.tls.forEach(function (tl) {
      var durH = tl.durSec / 3600;
      var sevs = tl.events.map(function (e) {
        return e.severity;
      });
      var desN = tl.events.filter(function (e) {
        return e.severity >= 4;
      }).length;
      var odi4 = +(desN / durH).toFixed(1);
      var maxDep = sevs.length ? Math.max.apply(null, sevs) : 4;
      var minSpo2 = Math.max(70, Math.round(96 - maxDep));
      var hrv = S.hrvMetrics(S.buildRR(tl));
      var rmssd = +(+hrv.rmssd).toFixed(1),
        sdnn = +(+hrv.sdnn).toFixed(1);
      // PLANTED coupling: glycemic variability co-moves with apnea burden (the
      // cross-node story the fusion is meant to surface). Per-night jitter so it
      // isn't a flat line. Severity (odi4) drives CV up.
      var jit = (Math.floor(tl.t0Ms / 8.64e7) % 5) - 2;
      var gluCV = +Math.max(11, Math.min(46, 16 + odi4 * 0.55 + jit)).toFixed(1);
      var date = window.IntegratorDSP ? IntegratorDSP.fmtDate(tl.t0Ms) : null;
      oxyRows.push({ t0Ms: tl.t0Ms, date: date, values: { odi4: odi4, minSpo2: minSpo2 } });
      ecgRows.push({ t0Ms: tl.t0Ms, date: date, values: { rmssd: rmssd, sdnn: sdnn } });
      gluRows.push({ t0Ms: tl.t0Ms, date: date, values: { glucoseCV: gluCV } });
      // Independent devices → consensus with a small honest spread (HRVDex ≈ −4%, PulseDex ≈ +5%)
      hrvRows.push({ t0Ms: tl.t0Ms, date: date, values: { rmssd: +(rmssd * 0.96).toFixed(1), sdnn: +(sdnn * 1.04).toFixed(1) } });
      pulseRows.push({ t0Ms: tl.t0Ms, date: date, values: { rmssd: +(rmssd * 1.05).toFixed(1), sdnn: +(sdnn * 0.97).toFixed(1) } });
    });
    // autonomic-instability slope = trend of ln(rMSSD) across nights (per night) →
    // the ECG leg the glucose⟷autonomic coupling pairs against.
    function lnSlope(rows) {
      var xs = [],
        ys = [];
      rows.forEach(function (row, i) {
        var v = row.values.rmssd;
        if (v > 0) {
          xs.push(i);
          ys.push(Math.log(v));
        }
      });
      var m = xs.length;
      if (m < 2) return null;
      var mx =
          xs.reduce(function (a, b) {
            return a + b;
          }, 0) / m,
        my =
          ys.reduce(function (a, b) {
            return a + b;
          }, 0) / m;
      var num = 0,
        den = 0;
      for (var i = 0; i < m; i++) {
        num += (xs[i] - mx) * (ys[i] - my);
        den += (xs[i] - mx) * (xs[i] - mx);
      }
      return den ? +(num / den).toFixed(4) : null;
    }
    var autoSlope = lnSlope(ecgRows);
    function env(node, metrics, rows) {
      return {
        schema: { name: 'ganglior.crossnight', version: '1.0', engineVersion: '1.0.0', node: node, generated: new Date().toISOString(), synthetic: true },
        window: { unit: 'night', count: rows.length, firstT0Ms: rows.length ? rows[0].t0Ms : null, lastT0Ms: rows.length ? rows[rows.length - 1].t0Ms : null },
        metrics: metrics,
        series: rows,
        headline: []
      };
    }
    // Evidence grade is a NODE fact resolved by IntegratorDSP.gradeFor — it mirrors
    // the node registries (gated by the shared suite's grade-mirror group) and prefers
    // a live registry object if one is loaded. See integrator-dsp.js. NO ad-hoc grades.
    var gradeFor =
      D && D.gradeFor
        ? D.gradeFor
        : function (node, id) {
            return 'experimental';
          };
    var oxyMetrics = {
      odi4: { label: 'ODI-4', unit: '/h', goodDirection: 'down', evidence: gradeFor('OxyDex', 'odi4') },
      minSpo2: { label: 'Min SpO\u2082', unit: '%', goodDirection: 'up', evidence: gradeFor('OxyDex', 'minSpo2') }
    };
    var hrvDefs = {
      rmssd: { label: 'rMSSD', unit: 'ms', goodDirection: 'up', evidence: gradeFor('ECGDex', 'rmssd') },
      sdnn: { label: 'SDNN', unit: 'ms', goodDirection: 'up', evidence: gradeFor('ECGDex', 'sdnn') }
    };
    var gluMetrics = { glucoseCV: { label: 'Glucose CV', unit: '%', goodDirection: 'down', evidence: gradeFor('GlucoDex', 'glucoseCV') } };
    // last night → fusable: desat⟷surge pair + whole-record HRV (3-way consensus) +
    // CGM variability (⟷ autonomic) so EVERY fusion rule has something to chew on.
    var last = r.tls[r.tls.length - 1];
    var desats = last.events
      .filter(function (e) {
        return e.severity >= 4;
      })
      .slice(0, 60);
    // EVENT-LEXICON §1: the synthetic demo emits the canonical `desat_event` (was `spo2_desaturation`).
    var oxyEvents = desats.map(function (e) {
      return { tMs: e.t0Ms, impulse: 'desat_event', node: 'OxyDex', conf: +Math.min(0.95, 0.45 + e.severity / 24).toFixed(2), meta: { depth: e.severity, durSec: e.durSec } };
    });
    var ecgEvents = desats.map(function (e) {
      return { tMs: e.t0Ms + 5000, impulse: 'autonomic_surge', node: 'ECGDex', conf: 0.7, meta: {} };
    });
    var lastOdi4 = oxyRows[oxyRows.length - 1].values.odi4;
    // §2 PB corroboration demo: emit OxyDex SpO₂-oscillation periodic_breathing events ONLY when
    // the night carries enough apnea burden to plausibly show PB (healthy nights stay PB-free).
    var oxyPB = [];
    if (lastOdi4 >= 5) {
      var pbSrc = desats
        .filter(function (e, i) {
          return i % Math.max(1, Math.floor(desats.length / 5)) === 0;
        })
        .slice(0, 6);
      oxyPB = pbSrc.map(function (e) {
        return { tMs: e.t0Ms, impulse: 'periodic_breathing', node: 'OxyDex', conf: 0.6, meta: { cycleLen: Math.round(45 + (e.severity || 4)), crossings: 8, windowSec: 120 } };
      });
      oxyEvents = oxyEvents.concat(oxyPB);
    }
    var durMin = Math.round(last.durSec / 60);
    var rec = { startEpochMs: last.t0Ms, durationMin: durMin, offsetMin: null };
    var lastRmssd = ecgRows[ecgRows.length - 1].values.rmssd,
      lastSdnn = ecgRows[ecgRows.length - 1].values.sdnn;
    var lastCV = gluRows[gluRows.length - 1].values.glucoseCV;
    // body-position (ACC) series so positional-apnea fusion has trunk posture to read
    // (was N/A: "No ACC / body-position series in any node export"). Deterministic +
    // supine-dominant. The events do not depend on the position, so the finding is measured, not arranged.
    var accSeed = (last.seed || 1) >>> 0 || 12345;
    function accRnd() {
      accSeed = (accSeed * 1664525 + 1013904223) >>> 0;
      return accSeed / 4294967296;
    }
    var posAcc = [];
    for (var pm = 0; pm < durMin; pm += 5) {
      var u = accRnd();
      posAcc.push({ tMin: pm, position: u < 0.72 ? 'supine' : u < 0.98 ? 'lateral' : 'prone' });
    }
    var scenEl = $('genScenario');
    var scenario = scenEl ? scenEl.value : r.profile || '';
    var oxyExport = { schema: { name: 'ganglior.node-export', node: 'OxyDex' }, recording: rec, ganglior_events: oxyEvents, crossNight: env('OxyDex', oxyMetrics, oxyRows) };
    var ecgExport = {
      schema: { name: 'ganglior.node-export', node: 'ECGDex' },
      recording: rec,
      hrv: { time: { rmssd: lastRmssd, sdnn: lastSdnn } },
      hrvStability: { mean_lnRMSSD_slope: autoSlope },
      timeseries: { postureRule: 2, postureMount: 'h10-strap', epochs: posAcc },
      apnea: { cvhrIndex: +Math.min(35, Math.max(0, lastOdi4 * 0.8)).toFixed(1) },
      ganglior_events: ecgEvents,
      crossNight: env('ECGDex', hrvDefs, ecgRows)
    };
    var gluExport = {
      schema: { name: 'ganglior.node-export', node: 'GlucoDex' },
      recording: rec,
      glycemic: { cv: lastCV },
      variability: { cv: lastCV },
      ganglior_events: [],
      crossNight: env('GlucoDex', gluMetrics, gluRows)
    };
    var hrvExport = {
      schema: { name: 'ganglior.node-export', node: 'HRVDex' },
      recording: rec,
      hrv: { time: { rmssd: +(lastRmssd * 0.96).toFixed(1), sdnn: +(lastSdnn * 1.04).toFixed(1) } },
      ganglior_events: [],
      crossNight: env('HRVDex', hrvDefs, hrvRows)
    };
    var pulseExport = {
      schema: { name: 'ganglior.node-export', node: 'PulseDex' },
      recording: rec,
      hrv: { time: { rmssd: +(lastRmssd * 1.05).toFixed(1), sdnn: +(lastSdnn * 0.97).toFixed(1) } },
      ganglior_events: [],
      crossNight: env('PulseDex', hrvDefs, pulseRows)
    };
    RECS = [];
    leaveFiles();
    WARN = []; // fresh fusion view for the freshly generated night
    ingestJSON(oxyExport, 'OxyDex_synthetic_' + r.profile + '_' + r.days + 'd.json');
    ingestJSON(ecgExport, 'ECGDex_synthetic_' + r.profile + '_' + r.days + 'd.json');
    ingestJSON(gluExport, 'GlucoDex_synthetic_' + r.profile + '_' + r.days + 'd.json');
    ingestJSON(hrvExport, 'HRVDex_synthetic_' + r.profile + '_' + r.days + 'd.json');
    ingestJSON(pulseExport, 'PulseDex_synthetic_' + r.profile + '_' + r.days + 'd.json');
    var nodesGen = ['OxyDex', 'ECGDex', 'GlucoDex', 'HRVDex', 'PulseDex'];
    // On-CPAP scenario → emit the PAP device node. Its firmware-scored RESIDUAL AHI
    // is the strongest apnea truth on the bus (_deviceScoredAuthority) → surfaces the
    // "Device-scored AHI (reference)" card, reconciled against the confirmed index.
    if (scenario === 'cpap') {
      var residRows = oxyRows.map(function (row) {
        return { t0Ms: row.t0Ms, date: row.date, values: { residualAHI: +Math.max(1.2, row.values.odi4 + 1.6).toFixed(1) } };
      });
      var resid = residRows[residRows.length - 1].values.residualAHI;
      // §2 PB demo: device-flow periodic-breathing % + a few device-scored PB events, scaled to
      // residual burden (0 on a well-controlled night → CPAPDex is not a PB observer).
      var cpapPbPct = Math.max(0, Math.min(30, Math.round((resid - 3) * 5)));
      var cpapPB = (cpapPbPct > 0 ? oxyPB.slice(0, 3) : []).map(function (e) {
        return { tMs: e.tMs + 1000, impulse: 'periodic_breathing', node: 'CPAPDex', conf: 0.8, meta: {} };
      });
      var cpapExport = {
        schema: { name: 'ganglior.node-export', node: 'CPAPDex' },
        recording: { startEpochMs: last.t0Ms, durationMin: durMin, offsetMin: null, therapyHours: +((durMin / 60) * 0.94).toFixed(1), sessions: [{ mode: 'CPAP' }] },
        metrics: {
          residualAHI: resid,
          centralIndex: +(resid * 0.35).toFixed(1),
          obstructiveIndex: +(resid * 0.4).toFixed(1),
          hypopneaIndex: +(resid * 0.25).toFixed(1),
          periodicBreathingPct: cpapPbPct,
          largeLeakPct: 4.2,
          medianPressure: 8.6
        },
        ganglior_events: cpapPB,
        crossNight: env('CPAPDex', { residualAHI: { label: 'Residual AHI', unit: '/h', goodDirection: 'down', evidence: gradeFor('CPAPDex', 'residualAHI') } }, residRows)
      };
      ingestJSON(cpapExport, 'CPAPDex_synthetic_' + r.profile + '_' + r.days + 'd.json');
      nodesGen.push('CPAPDex');
    }
    WARN.push(
      '\u2713 Generated ' +
        r.days +
        '-day synthetic patient (' +
        r.label +
        ') \u2014 ' +
        nodesGen.join(' \u00b7 ') +
        '. Last night fused (apnea, positional, glucose\u27f7autonomic, 3-way HRV consensus' +
        (oxyPB.length ? ', periodic breathing' : '') +
        (scenario === 'cpap' ? ', device-scored AHI' : '') +
        ').'
    );
    recompute();
    if (R && R.showView) R.showView('timeline');
  }
  function bindGen() {
    var b = $('genBtn');
    if (b) b.addEventListener('click', genSynthetic);
  }

  function init() {
    R.bindNav();
    bindLoad();
    bindTol();
    buildExportBar();
    bindSamples();
    bindGen();
    R.showView('load');
    // open the durable longitudinal store, then render (history survives reload)
    if (L) {
      L.open().then(function () {
        try {
          L.render();
        } catch {}
      });
    }
    recompute();
    // theme toggle
    var tt = $('themeToggle');
    if (tt)
      tt.addEventListener('click', function () {
        document.body.classList.toggle('light');
      });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

/* ── PDF/print: render a clean, light, chrome-free page. Leverages the shipped
   light theme (a user-facing feature) + a print-only stylesheet. JS-injected so
   the .src.html skeleton — and thus buildHash + provenance fixtures — stays put.
   Mirrored verbatim across nodes (like the Clock Contract). ── */
(function () {
  if (window.__dexPrintWired) return;
  window.__dexPrintWired = true;
  var st = document.createElement('style');
  st.textContent =
    '@media print{' +
    '@page{margin:12mm}' +
    'html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact;background:#fff!important;color:#0a0e12!important}' +
    '.sidebar,#exportBar,#exportBar.show,#backToTop,#themeToggle,#themeToggleBtn,.theme-toggle,#themeBtn,.mob-bar,#mobBar,.mobile-nav,.mobile-sticky-header,.mode-bar{display:none!important}' +
    '.app-shell{grid-template-columns:1fr!important}' +
    '.main-wrap,.content,.main,main,.app-main,.main-content{margin-left:0!important;max-width:100%!important}' +
    '.kpi,.metric,.chart-wrap,.chart-card,canvas,svg,figure,tr,td,th{break-inside:avoid}' +
    'table{break-inside:auto}thead{display:table-header-group}tfoot{display:table-footer-group}' +
    '}';
  (document.head || document.documentElement).appendChild(st);
  var _added = false;
  function pre() {
    _added = !document.body.classList.contains('light');
    if (_added) document.body.classList.add('light');
  }
  function post() {
    if (_added) {
      document.body.classList.remove('light');
      _added = false;
    }
  }
  window.addEventListener('beforeprint', pre);
  window.addEventListener('afterprint', post);
  if (window.matchMedia) {
    try {
      window.matchMedia('print').addEventListener('change', function (e) {
        e.matches ? pre() : post();
      });
    } catch (_) {}
  }
})();
