/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   EEGDex · APP  (eegdex-app.js)
   ────────────────────────────────────────────────────────────────────────
   Wiring: one EDF file in (picker or drag-drop) → EEGDSP.ingestEDF reads its
   EEG channel through the shared EDF reader → EEGDSP.compute →
   EEGUI.renderSummary. The Demo button runs the deterministic synthetic.
   Export → scrubbed ganglior.node-export.

   A REFUSED INGEST IS LOUD. `ingestEDF` returns a named reason and, when it
   read the header, the channel labels it found; both reach the status line.
   A file this node cannot use must never look like a file with no EEG in it.
   ESM-from-birth: imports the DSP + render exports (no window reads).
   ════════════════════════════════════════════════════════════════════════ */
import { EEGDSP } from './eegdex-dsp.js';
import { EEGUI } from './eegdex-render.js';

(function () {
  'use strict';
  var $ = function (id) {
    return document.getElementById(id);
  };
  var RESULT = null;
  /* THE STAGE MODEL'S STATE. There is no switch left to read: the fitted model is the ONE stage
     source (owner order 2026-11-25, board #8966).

     `FRAME` is the last ingested frame, held because a model file dropped after the recording must
     be able to re-score the night already on screen without asking for the recording again.

     TWO MODELS, AND THE READER'S WINS. `BUILTIN` is the one-pass model the page carries as data in
     its own JSON block; `MODEL` is a file the reader dropped. `activeModel()` prefers the drop, for
     that night, and the hypnogram names whichever one scored it.

     AND NOW TWO BUILT-IN MODELS, UNDER ONE SWITCH THAT STARTS ON THE NET.
     `briefs/EEGDEX-STAGE-NET-2026-11-28-BRIEF.md` adds `tepna.stage-net/1` beside the formula, and
     the page carries both files as data. `ENGINE` is the reader's choice between the two.

     IT STARTS AT `net` SINCE 2026-12-05 (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, unit KL-3).
     Until then it started at `formula` (the net brief's §7 item 5). The net file of this page holds
     the weights of the small network of Klimbat release v0.1.0, at the rounding the file declares,
     and the Klimbat EEG paper measured that network above its formula on clinic nights that neither
     fit read. So a reader who touches nothing gets the model that has the better published score.
     The formula stays one setting away, and a failed net block still shows the NET's reason: the
     page never scores a night with the other engine behind the reader's back.

     DECISION (@magpie, CLAUDE.md §7 — the open question of the brief's §10): ONE control with TWO
     settings, and not two controls and not three settings. The formula's own switch was REMOVED by
     the owner order of 2026-11-25 (board #8966), which made the fitted model the one stage source,
     so there is no second switch left for this one to merge with. A reader's dropped file is NOT a
     third setting: it wins for its night as it always did, and it MOVES the control to its own
     schema, so the control never names an engine that did not score the night on screen.
     · Rejected: a second switch beside the first. There is no first.
     · Rejected: three settings (formula · net · dropped file). "Dropped file" is not a model the
       reader can choose — it exists only once a file is in the drop — so it would be a setting that
       is unreachable most of the time and self-selecting the rest. */
  var FRAME = null;
  var MODEL = null;
  var BUILTIN = null;
  var BUILTIN_WHY = null;
  var BUILTIN_NET = null;
  var BUILTIN_NET_WHY = null;
  var ENGINE = 'net';

  /* THE PAGE'S OWN MODEL, READ FROM A DATA BLOCK AND NEVER FROM CODE. The element's type is not
     JavaScript, so nothing in it was ever evaluated; this function is the only thing that parses
     it, and a block that is absent or unparseable leaves `BUILTIN` null with a stated reason rather
     than a half-read model.

     IN THE DEVELOPMENT `.src.html` FORM THE BLOCK IS EMPTY. A `type="application/json"` script's
     `src` is not fetched by the browser, and this node's CSP sets `connect-src 'none'`, so the
     unbundled page carries no built-in model and says so. The bundler inlines the file's bytes, so
     the built page and the served copy carry it. */
  function readBlock(id, schema, what) {
    var el = $(id),
      txt = el ? String(el.textContent || '').trim() : '';
    if (!el) return { why: 'this page carries no built-in ' + what + ' block' };
    if (!txt) return { why: 'the built-in ' + what + ' block is empty — this is the unbundled development page, so drop a model file' };
    var m = null;
    try {
      m = JSON.parse(txt);
    } catch (e) {
      return { why: 'the built-in ' + what + ' block is not readable JSON: ' + ((e && e.message) || String(e)) };
    }
    if (!m || m.schema !== schema) {
      return { why: 'the built-in ' + what + ' block reads schema ' + ((m && m.schema) || 'none') + ', not ' + schema };
    }
    return { model: m };
  }

  /* BOTH BLOCKS ARE READ ON LOAD, and each one's absence is its OWN reason. One function over two
     blocks, because a second copy of the parse would let one block gain a check the other lacks. A
     block that fails leaves its model null with a stated reason, and the switch then says so rather
     than scoring the night with the other engine behind the reader's back. */
  function loadBuiltin() {
    var f = readBlock('egBuiltinModel', 'tepna.stage-formula/1', 'model');
    BUILTIN = f.model || null;
    BUILTIN_WHY = f.why || null;
    var n = readBlock('egBuiltinNet', 'tepna.stage-net/1', 'net');
    BUILTIN_NET = n.model || null;
    BUILTIN_NET_WHY = n.why || null;
  }

  /* THE READER'S DROPPED FILE WINS, and the switch chooses between the page's two own models. */
  function activeModel() {
    return MODEL || (ENGINE === 'net' ? BUILTIN_NET : BUILTIN);
  }

  /* WHY THE ACTIVE MODEL IS ABSENT, when it is. The reason belongs to the engine the switch names,
     so a reader who turned the net on and sees no hypnogram reads the NET's reason. */
  function activeWhy() {
    if (MODEL) return null;
    return (ENGINE === 'net' ? BUILTIN_NET_WHY : BUILTIN_WHY) || null;
  }

  function engineWord(e) {
    return e === 'net' ? 'the fitted net' : 'the fitted formula';
  }

  /* THE CONTROL FOLLOWS THE ENGINE, never the other way round, so the two cannot disagree. A
     dropped model file calls this with its own schema's engine. */
  function setEngine(e) {
    ENGINE = e === 'net' ? 'net' : 'formula';
    var sel = $('egEngine');
    if (sel && sel.value !== ENGINE) sel.value = ENGINE;
  }

  /* EDF is BINARY. A text read would corrupt every sample it decoded, so this node reads the buffer
     and never a string. */
  function readBuffer(file) {
    return new Promise(function (resolve) {
      var fr = new FileReader();
      fr.onload = function () {
        resolve(fr.result || null);
      };
      fr.onerror = function () {
        resolve(null);
      };
      fr.readAsArrayBuffer(file);
    });
  }

  function readText(file) {
    return new Promise(function (resolve) {
      var fr = new FileReader();
      fr.onload = function () {
        resolve(fr.result || null);
      };
      fr.onerror = function () {
        resolve(null);
      };
      fr.readAsText(file);
    });
  }

  /* THE MODEL IS RECOGNISED BY ITS OWN SCHEMA, never by its name. A filename is a claim about the
     writer, so `.json` only makes a file a CANDIDATE here; the `schema` field inside it decides. A
     JSON that is not a stage formula is reported and dropped, and it never reaches the EDF reader. */
  function takeModel(file) {
    return readText(file).then(function (txt) {
      var m = null;
      try {
        m = JSON.parse(txt);
      } catch (e) {
        return { ok: false, why: file.name + ' — not readable JSON: ' + ((e && e.message) || String(e)) };
      }
      /* EITHER SCHEMA THIS NODE EVALUATES, and the file's own `schema` field says which — never the
         filename, and never the switch (brief §7 item 5). A file of a schema this node does not
         evaluate is named and dropped, and it never reaches the EDF reader. */
      /* SELF-INGEST: a `ganglior.node-export` is not a model. The envelope's `schema` is an OBJECT
         with a `name`, so the same field that picks an engine also tells an export apart, and the
         DSP's own loader decides whether it is this node's. A foreign export is refused there with
         the node it belongs to, and it never reaches the model slot. */
      if (m && m.schema && m.schema.name === 'ganglior.node-export') {
        if (!(EEGDSP && typeof EEGDSP.loadOwnExport === 'function')) return { ok: false, why: file.name + ' — this build publishes no EEGDSP.loadOwnExport, so the export cannot be shown' };
        var rv = EEGDSP.loadOwnExport(m);
        return rv.ok ? { ok: true, review: rv, why: file.name + ' — EEGDex export shown as stored, not recomputed' } : { ok: false, why: file.name + ' — ' + rv.message };
      }
      var eng = m && m.schema === 'tepna.stage-net/1' ? 'net' : m && m.schema === 'tepna.stage-formula/1' ? 'formula' : null;
      if (!eng) {
        return {
          ok: false,
          why: file.name + ' — reads schema ' + (m && m.schema ? m.schema : 'none') + ', and this page evaluates tepna.stage-formula/1 and tepna.stage-net/1'
        };
      }
      MODEL = m;
      /* THE CONTROL MOVES TO THE DROPPED FILE'S OWN ENGINE, so it names what scored the night
         rather than what the reader last asked for. */
      setEngine(eng);
      return { ok: true, why: file.name + ' — ' + engineWord(eng) + ' ' + (m.id || 'unnamed') + ' loaded, and it scores this night in place of the built-in model' };
    });
  }

  /* A MODEL FILE ARRIVING AFTER THE RECORDING RE-SCORES THE NIGHT ON SCREEN. The stage series is
     part of the one summary now, so a new model is a new `compute` over the held frame and not a
     second card beside the first. With no frame yet there is nothing to re-score and the status
     line is the whole answer. */
  function rescore() {
    if (!FRAME) return;
    RESULT = EEGDSP.compute(FRAME, { model: activeModel() });
    EEGUI.renderSummary(RESULT, FRAME.truth || null);
    renderSqTable(RESULT);
  }

  function ingestFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    /* One EEG recording per analysis. A second file is named rather than merged: two EDFs are two
       recordings until something proves they share a clock. */
    /* A model file travels in the SAME drop, because a reader who wants their own model wants it
       for the night they are dropping, and a second drop zone would be a second thing to explain. */
    var models = files.filter(function (f) {
      return /\.json$/i.test(f.name);
    });
    files = files.filter(function (f) {
      return !/\.json$/i.test(f.name);
    });
    var withRecording = files.length > 0;
    if (models.length) {
      takeModel(models[0]).then(function (r) {
        /* SELF-INGEST: an own export REPLACES the night on screen with the stored one. The held
           frame and result are dropped, and the export button is disarmed, because a review holds
           no live result to write and a second export of a view would re-stamp a past computation. */
        if (r.review) {
          /* A RECORDING IN THE SAME DROP WINS. The two reads finish in no fixed order, so a review
             painted here could land over the live night or under it; the recording is the richer
             answer, and the status line of that night is left alone. */
          if (withRecording) return;
          FRAME = null;
          RESULT = null;
          setExportReady(false);
          EEGUI.renderReview(r.review);
          return;
        }
        /* `rescore` paints the summary, and a refused summary writes the status line, so the model's own
           reason goes AFTER it or the reader never sees why the file was not taken (Tern batch 65, A5). */
        rescore();
        setStatus(r.why);
      });
      if (!files.length) return;
    }
    /* A MUSE NIGHT IS SEVERAL FILES OF ONE RECORDING. The capture-host recorder starts a new
       `<base>_RAW.txt` at each reconnect, so every frame file in the drop is read, in name order
       (the name carries the start stamp), and the ingest measures each seam from the host stamps.
       The `RAWRUNS` and `RAWSEAMS` sidecars do not match the pattern and stay out. */
    var raws = files
      .filter(function (f) {
        return /_RAW\.txt$/i.test(f.name);
      })
      .sort(function (a, b) {
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      });
    if (raws.length) {
      ingestMuseFiles(raws);
      return;
    }
    /* The ignore notice rides the final status line too: `showFrame` writes that line last, so a notice
       set here alone is overwritten before anyone reads it (Tern batch 65, A4). */
    var ignored =
      files.length > 1
        ? ' · ' +
          (files.length - 1) +
          ' other file(s) ignored: ' +
          files
            .slice(1)
            .map(function (f) {
              return f.name;
            })
            .join(', ')
        : '';
    if (ignored) setStatus('Reading ' + files[0].name + ' only' + ignored + '.');
    var file = files[0];
    readBuffer(file).then(function (buf) {
      if (!buf) {
        /* A failed read keeps no night: the previous export must not stay armed over a surface that no
           longer shows it, as `showFrame` already guarantees for a refused frame. */
        FRAME = null;
        RESULT = null;
        setExportReady(false);
        EEGUI.renderSummary(null);
        setStatus('Could not read ' + file.name + '.' + ignored);
        return;
      }
      /* `readEDF` REFUSES AN UNKNOWN RECORD GEOMETRY BY THROWING — samples-per-record is the stride
         of every signal after it, so absorbing it as 0 reads the whole file from the wrong offsets.
         `ingestEDF` does not catch that, and without this the rejection would be swallowed by the
         promise: the surface would keep the previous file's status and the reader's message would
         reach nobody. The message shown is the reader's own, never a rewritten one. */
      var frame;
      try {
        frame = EEGDSP.ingestEDF(buf);
      } catch (e) {
        frame = { ok: false, reason: 'edf-header-refused — ' + ((e && e.message) || String(e)) };
      }
      showFrame(frame, file.name, 'edf-unreadable', edfNote(frame), ignored);
    });
  }

  /* THE STATUS NOTE NAMES ONLY A POSITION THE READER MEASURED (Tern batch 190 F1). A payload that
     ends inside a record lost its end. A payload of whole records that falls short of the declared
     count says nothing about where the absent records sat, so the note says the position is unknown.
     An EDF+D file with declared gaps names their count and length. */
  function edfNote(frame) {
    if (!frame) return '';
    var note = '';
    if (frame.truncated) {
      if (frame.lossPosition === 'end') note += ' · the last data record is truncated';
      else {
        var absent = frame.numRecords != null && frame.recordsRead != null ? frame.numRecords - frame.recordsRead : null;
        note += ' · ' + (absent != null ? absent + ' of ' + frame.numRecords + ' records absent' : 'records absent') + ', position not measured';
      }
    }
    var rt = frame.recordTime;
    if (rt && rt.gapCount) note += ' · ' + rt.gapCount + ' declared gap(s), ' + Math.round(rt.gapSec) + ' s without signal';
    if (rt && rt.reason) note += ' · record onsets not used (' + rt.reason + ')';
    return note;
  }

  /* One path from a frame to the screen, for the EDF and the Muse reader alike. A refusal names the
     reader's own reason, and a frame never reaches `compute` unless the reader said ok. */
  function showFrame(frame, label, fallbackReason, note, ignored) {
    if (!frame || !frame.ok) {
      FRAME = null;
      RESULT = null;
      setExportReady(false);
      EEGUI.renderSummary(null);
      setStatus(
        label +
          ' — no EEG analyzed: ' +
          ((frame && frame.reason) || fallbackReason) +
          (frame && frame.channels && frame.channels.length ? '. Channels in the header: ' + frame.channels.join(', ') : '') +
          (ignored || '')
      );
      return;
    }
    FRAME = frame;
    RESULT = EEGDSP.compute(frame, { model: activeModel() });
    EEGUI.renderSummary(RESULT);
    renderSqTable(RESULT);
    if (RESULT && RESULT.err) {
      setExportReady(false);
      setStatus(label + ' — ' + RESULT.err + (RESULT.reason ? ' (' + RESULT.reason + ')' : '') + (ignored || ''));
      return;
    }
    /* The pick rule on success too, not only on a refusal: a second EEG derivation in the same file
       is a fact the reader needs beside the one this node staged. */
    var others = (frame.channelCandidates || []).filter(function (l) {
      return l !== frame.channel;
    });
    setStatus(
      label +
        ' · channel ' +
        (frame.channel || 'label absent') +
        (others.length ? ' (' + (frame.channelRule === 'named' ? 'named' : 'the first EEG label') + '; also in the file: ' + others.join(', ') + ')' : '') +
        note +
        (ignored || '')
    );
    setExportReady(true);
  }

  /* The Muse frame files of one night, read one after another and handed to the ingest as one array.
     A file that cannot be read refuses the night by name: a night with a hole nobody measured is
     not a night this node may stage. */
  function ingestMuseFiles(raws) {
    var label = raws.length === 1 ? raws[0].name : raws[0].name + ' + ' + (raws.length - 1) + ' more';
    setStatus('Reading ' + label + '…');
    var texts = [],
      k = 0;
    function next() {
      if (k === raws.length) {
        var frame = EEGDSP.ingestMuseRaw(texts);
        texts = null;
        var fr = frame && frame.frames,
          note = fr && fr.gapCount ? ' · ' + fr.gapCount + ' gap(s), ' + fr.lostRecords + ' records absent' + (fr.restarts ? ', ' + fr.restarts + ' reconnect(s)' : '') : '';
        showFrame(frame, label, 'muse-unreadable', note);
        return;
      }
      var file = raws[k++];
      readText(file).then(function (txt) {
        if (txt == null) {
          showFrame({ ok: false, reason: 'file-unreadable: ' + file.name }, label, 'muse-unreadable', '');
          return;
        }
        texts.push(txt);
        next();
      });
    }
    next();
  }

  function runDemo() {
    /* THE OVERNIGHT SIMULATOR (owner order 2026-11-14, board #6256), not a recording. Eight hours of
       authored arithmetic: about 90 min per cycle, one spectrum per segment, spindles and
       K-complexes in spindle-rich light sleep, blinks in wake, movement bursts, electrode pops and
       two absent spans. It proves the wiring, the units and the refusals, and it says nothing about
       the model's accuracy against people.

       THE ANCHOR IS DECLARED HERE, never in the DSP. A synthetic run has no file, so the generator
       returns `t0Ms: null` and the reason beside it (§🔒.4). The demo wants a clock on its
       hypnogram, so the DEMO states the anchor it wants and owns that choice.

       `genSynthetic` stays the five-block fixture for the render-coverage rig and for the
       known-answer band test, which pin its numbers. */
    var frame = EEGDSP.genOvernight({ durSec: 8 * 3600, scenario: 'artefactual', t0Ms: Date.UTC(2026, 0, 1, 23, 0, 0) });
    RESULT = EEGDSP.compute(frame, { model: activeModel() });
    /* The render reads `summary.source`, which `compute` carries from the frame, so the label needs
       no second argument and an EDF run cannot accidentally claim it.

       THE PLAN IS THE SECOND ARGUMENT, AND ONLY THE DEMO HOLDS IT. `compute` never returns the
       generator's truth, so the hypnogram's planned strip and the raster's planted row exist on this
       path alone; the EDF path above calls `renderSummary(RESULT)` and those two rows are absent by
       construction rather than by a flag. */
    FRAME = frame;
    EEGUI.renderSummary(RESULT, frame.truth);
    renderSqTable(RESULT);
    setStatus(
      'Demo — synthetic, not a recording: an 8 h simulated night, authored arithmetic.' +
        (activeModel() ? '' : ' No model reached this page, so no epoch carries a class: ' + (activeWhy() || 'no reason given') + '.')
    );
    setExportReady(true);
  }

  /* Enabling the button and revealing its bar are ONE act: `ans-design.css` ships
     `#exportBar{display:none}` and reveals it with `#exportBar.show`, so a button enabled inside the
     hidden bar sits in a 0x0 rect and rejects a real click (EXPORT-PATH-UNREACHABLE §2). */
  /* THE SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4), wired here and not in the
     render module: `eegdex-render.js` paints the summary, and the table reads the NODE EXPORT.
     `_sqObject` builds that export locally, exactly as ppgdex-app.js does.

     `rich: true` IS LOAD-BEARING. `out.signalQuality` sits inside the `if (opts.rich)` branch of
     eegdex-dsp.js, so a call without it returns an export with no table in it and this card would
     print an absence the node never had. The call is LOCAL to the card: `exportJSON` still calls
     buildNodeExport WITHOUT `opts.rich`, so the Ganglior stream the reader downloads does not move
     a byte. */
  function _sqObject(r) {
    if (r && r.signalQuality) return { sq: r.signalQuality, why: null };
    if (!(EEGDSP && typeof EEGDSP.buildNodeExport === 'function')) return { sq: null, why: 'this build publishes no EEGDSP.buildNodeExport, so the table has no object to read' };
    try {
      var ex = EEGDSP.buildNodeExport(r, { kernel: window.DexKernel || null, rich: true });
      if (ex && ex.signalQuality) return { sq: ex.signalQuality, why: null };
      return { sq: null, why: 'the rich node export built with no signalQuality object inside it' };
    } catch (e) {
      return { sq: null, why: 'the node export threw while this card was built: ' + ((e && e.message) || String(e)) };
    }
  }

  /* The ONE sink for the table card, which is why this statement carries an entry in the
     xss-sink-gate ALLOW table: the builder assembles markup, so no identifier can be escaped here. */
  function _sqSet(id, html) {
    var el = $(id);
    if (el) el.innerHTML = html;
  }

  /* A REFUSED RUN DRAWS NO TABLE, and says so on the card rather than leaving the last night's
     columns standing. `compute` reports a dead run with `err`, and the table over such a summary
     would read every fact as absent for a reason that is the run's and not the signal's. */
  function renderSqTable(r) {
    var card = $('egSqTableCard'),
      title = $('egSqTable');
    if (!card) return;
    if (!r || r.err) {
      card.style.display = 'none';
      if (title) title.style.display = 'none';
      return;
    }
    var o = _sqObject(r);
    _sqSet('egSqTableCard', EEGUI.synthNote(r) + EEGUI.sqTable(o.sq, o.why));
    card.style.display = '';
    if (title) title.style.display = '';
  }

  function setExportReady(on) {
    var btn = $('egExport'),
      bar = $('exportBar');
    if (btn) btn.disabled = !on;
    if (bar) bar.classList.toggle('show', !!on);
  }

  function exportJSON() {
    if (!RESULT || RESULT.err) return;
    var env = EEGDSP.buildNodeExport(RESULT, { kernel: window.DexKernel || null });
    /* The shared scrub, reached through the bare global dex-export.js publishes for every node's app.
       An absent scrub does NOT fall through to an unscrubbed download: the export is the surface that
       leaves this machine, so a missing allow-list refuses the write. */
    if (typeof window.dexScrubExport !== 'function') {
      setStatus('Export refused — the shared export allow-list did not load.');
      return;
    }
    env = window.dexScrubExport(env);
    var blob = new Blob([JSON.stringify(env, null, 2)], { type: 'application/json;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'EEGDex.node-export.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function setStatus(msg) {
    if ($('egStatus')) $('egStatus').textContent = msg;
  }

  function wire() {
    loadBuiltin();
    var input = $('egInput'),
      zone = $('egZone');
    if (input)
      input.addEventListener('change', function (e) {
        ingestFiles(e.target.files);
      });
    if (zone) {
      zone.addEventListener('dragover', function (e) {
        e.preventDefault();
        zone.classList.add('eg-over');
      });
      zone.addEventListener('dragleave', function () {
        zone.classList.remove('eg-over');
      });
      zone.addEventListener('drop', function (e) {
        e.preventDefault();
        zone.classList.remove('eg-over');
        ingestFiles(e.dataTransfer.files);
      });
    }
    /* THE SWITCH BETWEEN THE PAGE'S TWO MODELS. Changing it RE-SCORES the night already on screen
       rather than asking for the recording again, because `FRAME` is held; with no frame yet the
       status line is the whole answer. A reader's dropped model still wins, so the switch says so
       instead of silently doing nothing. */
    var engSel = $('egEngine');
    if (engSel) {
      engSel.value = ENGINE;
      engSel.addEventListener('change', function () {
        setEngine(engSel.value);
        if (MODEL) {
          setStatus('The model file you dropped scores this night, so the switch takes effect on the next night with no model in the drop.');
          return;
        }
        /* `rescore` reads `activeModel()` and `compute` reports an absent model as every epoch
           absent with `no-stage-model`, so an engine that did not reach the page needs no second
           render path here — only its own reason on the status line. */
        rescore();
        if (!activeModel()) {
          setStatus(engineWord(ENGINE) + ' did not reach this page, so no epoch carries a class: ' + (activeWhy() || 'no reason given') + '.');
          return;
        }
        setStatus(FRAME ? 'Re-scored this night with ' + engineWord(ENGINE) + '.' : 'The next night is scored with ' + engineWord(ENGINE) + '.');
      });
    }
    if ($('egDemo')) $('egDemo').addEventListener('click', runDemo);
    if ($('egExport')) $('egExport').addEventListener('click', exportJSON);
    // theme toggle — the shared fleet control, wired here and NOT in an inline script, so the strict
    // script-src CSP keeps an empty hash list. Mirrors motiondex-app.js.
    var tb = $('themeBtn');
    if (tb)
      tb.addEventListener('click', function () {
        document.body.classList.toggle('light');
        tb.textContent = document.body.classList.contains('light') ? '🌙 Dark' : '☀️ Light';
      });
    // clear-all — drop the result and collapse every section back to its empty state
    if ($('egClear'))
      $('egClear').addEventListener('click', function () {
        RESULT = null;
        FRAME = null;
        MODEL = null;
        EEGUI.clearSummary();
        setExportReady(false);
        if ($('egInput')) $('egInput').value = '';
        /* The READER's model is dropped by a clear, and the page's own model is not: it is part of
           the page rather than part of the night. */
        setStatus('Cleared.');
      });
    if (location.hash === '#demo') setTimeout(runDemo, 200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
