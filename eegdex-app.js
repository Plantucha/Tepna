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

     ONE BUILT-IN MODEL, AND THE READER'S WINS. `BUILTIN_NET` is the fitted net the page carries as
     data in its own JSON block; `MODEL` is a net file the reader dropped. `activeModel()` prefers
     the drop, for that night, and the hypnogram names whichever one scored it.

     ONE STAGER SINCE 2026-12-10 (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, unit KL-4b). The page
     carried a fitted formula beside the net, under one control with two settings. The owner
     ordered one stager per Dex, so the control, the formula block and the choice between two
     engines left this file. The net file holds the weights of the small network of Klimbat
     release v0.4.0, at the rounding the file declares. A dropped file of the formula schema is
     refused by name: the page never scores a night with a model it no longer offers. */
  var FRAME = null;
  var MODEL = null;
  var BUILTIN_NET = null;
  var BUILTIN_NET_WHY = null;

  /* THE NEWEST ACT OF THE READER WINS, whichever read ends last (Tern #23360, E1 and E2). A file read
     has no fixed length, so a slow earlier drop used to paint over a later one, and a night came back
     after Clear all. `SEQ` counts each drop, Demo and Clear all, and a read keeps the count it began
     under. `NIGHT_SEQ` is the count of the act that owns the night on the page: a night read or an own
     export under an older count writes nothing. A drop of a model file alone does NOT move it, because
     that model joins the night that is still in its read. `CLEAR_SEQ` is the count of the last Clear
     all, and no older read of any kind writes after it. `MODEL_SEQ` is the count of the loaded model. */
  var SEQ = 0,
    NIGHT_SEQ = 0,
    CLEAR_SEQ = 0,
    MODEL_SEQ = 0;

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

  /* THE BLOCK IS READ ON LOAD, and its absence is a stated reason. A block that fails leaves the
     model null, and the status line then says why no epoch carries a class. */
  function loadBuiltin() {
    var n = readBlock('egBuiltinNet', 'tepna.stage-net/1', 'net');
    BUILTIN_NET = n.model || null;
    BUILTIN_NET_WHY = n.why || null;
  }

  /* THE READER'S DROPPED FILE WINS over the page's own net. */
  function activeModel() {
    return MODEL || BUILTIN_NET;
  }

  /* WHY THE ACTIVE MODEL IS ABSENT, when it is. */
  function activeWhy() {
    if (MODEL) return null;
    return BUILTIN_NET_WHY || null;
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

  /* ONLY A FAILED READ IS NULL. A file of zero bytes gives an empty text, and that is an answer: it was
     null here once, so an empty part refused a whole night as a file that nobody could read. */
  function readText(file) {
    return new Promise(function (resolve) {
      var fr = new FileReader();
      fr.onload = function () {
        resolve(typeof fr.result === 'string' ? fr.result : null);
      };
      fr.onerror = function () {
        resolve(null);
      };
      fr.readAsText(file);
    });
  }

  /* A NET IS TRIED BEFORE THE PAGE SAYS THAT IT SCORES. The schema names the format and says nothing
     about the weights, so a file with no tensor was announced as the model of the night and then gave
     no epoch a class. One epoch of zeros goes through the evaluator, so its own checks answer and this
     file holds no second list of them. Returns the reason, or null for a net that runs.

     §∅ · THE RUN ALONE DOES NOT SEE AN ABSENT WEIGHT: `null` multiplies as 0, so a net with holes gives
     four finite probabilities. So each number that the evaluator reads must be a finite number, by type.
     The evaluator reads a tensor by its key, and `used` records those keys, so a tensor that the
     evaluator never reads refuses no file. The last test is the posterior: finite weights can overflow. */
  function netFault(m) {
    var N = window.EEGNET;
    if (!(N && typeof N.runPrepared === 'function')) return 'this build publishes no EEGNET.runPrepared';
    var used = [];
    var post;
    try {
      var tried = Object.assign({}, m);
      if (Array.isArray(m.nets)) {
        tried.nets = m.nets.map(function (net, i) {
          used[i] = {};
          if (!net || typeof net !== 'object') return net;
          return new Proxy(net, {
            get: function (t, k) {
              used[i][k] = true;
              return t[k];
            }
          });
        });
      }
      post = N.runPrepared(tried, { n: 1, m: N.NIN, d: new Float64Array(N.NIN) });
    } catch (e) {
      return (e && e.message) || String(e);
    }
    var bad = notFinite('mu', m.mu) || notFinite('sd', m.sd);
    used.forEach(function (keys, i) {
      Object.keys(keys).forEach(function (k) {
        if (!bad) bad = notFinite('tensor ' + k + ' of net ' + (i + 1), m.nets[i][k].data);
      });
    });
    if (bad) return bad;
    return post.posterior[0].every(Number.isFinite) ? null : 'its weights give a probability that is not a finite number';
  }

  /* The first value of a list that is not a finite number, by its place, or null. */
  function notFinite(what, list) {
    for (var i = 0; i < list.length; i++) {
      if (!Number.isFinite(list[i])) return what + ' holds ' + JSON.stringify(list[i]) + ' at place ' + (i + 1) + ', and that is not a finite number';
    }
    return null;
  }

  /* A REFUSED NET LEAVES THE MODEL OF THE PAGE IN PLACE, so the line names that model (Tern #24493). */
  function modelInPlace() {
    var a = activeModel();
    if (!a) return ' · the page has no model: ' + (activeWhy() || 'no reason given');
    return ' · the ' + (MODEL ? 'model file loaded before' : 'built-in net') + ' stays in place: ' + (a.id || 'unnamed');
  }

  /* THE MODEL IS RECOGNISED BY ITS OWN SCHEMA, never by its name. A filename is a claim about the
     writer, so `.json` only makes a file a CANDIDATE here; the `schema` field inside it decides. A
     JSON that is not a stage formula is reported and dropped, and it never reaches the EDF reader. */
  function takeModel(file) {
    return readText(file).then(function (txt) {
      /* A read that failed and a file with no text hold no schema to name, so each has its own reason. */
      if (txt == null) return { ok: false, why: file.name + ' — the browser could not read the file' };
      if (txt === '') return { ok: false, why: file.name + ' — the file is empty' };
      var m = null;
      try {
        m = JSON.parse(txt);
      } catch (e) {
        return { ok: false, why: file.name + ' — not readable JSON: ' + ((e && e.message) || String(e)) };
      }
      /* THE FILE'S OWN `schema` FIELD DECIDES, never the filename. A file of a schema this page
         does not evaluate is named and dropped, and it never reaches the EDF reader. */
      /* SELF-INGEST: a `ganglior.node-export` is not a model. The envelope's `schema` is an OBJECT
         with a `name`, so the same field that picks an engine also tells an export apart, and the
         DSP's own loader decides whether it is this node's. A foreign export is refused there with
         the node it belongs to, and it never reaches the model slot. */
      if (m && m.schema && m.schema.name === 'ganglior.node-export') {
        if (!(EEGDSP && typeof EEGDSP.loadOwnExport === 'function')) return { ok: false, why: file.name + ' — this build publishes no EEGDSP.loadOwnExport, so the export cannot be shown' };
        var rv = EEGDSP.loadOwnExport(m);
        return rv.ok ? { ok: true, review: rv, why: file.name + ' — EEGDex export shown as stored, not recomputed' } : { ok: false, why: file.name + ' — ' + rv.message };
      }
      /* ONE SCHEMA SINCE UNIT KL-4b. A file of the formula schema is named and refused: the page
         scored with one until 2026-12-10, so the refusal says that it left. */
      if (!(m && m.schema === 'tepna.stage-net/1')) {
        return {
          ok: false,
          why:
            file.name +
            ' — reads schema ' +
            (m && m.schema ? m.schema : 'none') +
            ', and this page evaluates tepna.stage-net/1 only' +
            (m && m.schema === 'tepna.stage-formula/1' ? '. The fitted formula left this page on 2026-12-10' : '')
        };
      }
      var bad = netFault(m);
      if (bad) return { ok: false, refusedNet: true, why: file.name + ' — the net cannot score a night: ' + bad };
      /* The caller loads it: only the caller knows whether the drop is still the newest one. */
      return { ok: true, model: m, why: file.name + ' — the fitted net ' + (m.id || 'unnamed') + ' loaded' };
    });
  }

  /* A MODEL FILE ARRIVING AFTER THE RECORDING RE-SCORES THE NIGHT ON SCREEN. The stage series is
     part of the one summary now, so a new model is a new `compute` over the held frame and not a
     second card beside the first. With no frame yet there is nothing to re-score and the status
     line is the whole answer. */
  function rescore() {
    if (!FRAME) return;
    if (LANE) {
      laneStages();
      return;
    }
    RESULT = EEGDSP.compute(FRAME, { model: activeModel() });
    EEGUI.renderSummary(RESULT, FRAME.truth || null);
    renderSqTable(RESULT);
  }

  /* SLX-5 (reviewer item 945, S1) · THE MODEL FILE'S ANSWER RIDES THE NIGHT'S LINE. A model file and
     a recording in one drop are two reads that finish in no fixed order, and each wrote the whole
     status line: the later write erased the earlier one. So a refused model file beside a night left
     no sentence, or the model's sentence erased the night's channel line. `NIGHT_NOTE` holds the
     night's own line and `MODEL_NOTE` the model file's answer of the same drop; `nightStatus` is the
     one writer of the night's line and it prints both, whichever read ends first. A drop with a recording
     empties both, and so does Clear all. A drop of a model file alone keeps the line of the night on screen.

     `MODEL_NOTE` is a function that gives the text, or nothing. The text says if the model scores a night,
     and the page can take or lose its night between the read of the model and the last write of the line. */
  var MODEL_NOTE = null,
    NIGHT_NOTE = '';
  function modelScores() {
    /* A refused night stays on the page with its reason, and no model scores it (Avocet #28178). */
    if (FRAME && RESULT && RESULT.err) return '. The page refused this night, so it scores the next one in place of the built-in model';
    return FRAME ? ', and it scores this night in place of the built-in model' : '. The page holds no recording to score, so it scores the next one in place of the built-in model';
  }
  function nightStatus(msg) {
    NIGHT_NOTE = msg;
    setStatus(msg + (MODEL_NOTE ? ' · model file: ' + MODEL_NOTE() : ''));
  }

  function fileNames(list) {
    return list
      .map(function (f) {
        return f.name;
      })
      .join(', ');
  }

  function ignoredNote(list) {
    return list.length ? ' · ' + list.length + ' other file(s) ignored: ' + fileNames(list) : '';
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
    var seq = ++SEQ;
    if (withRecording) NIGHT_SEQ = seq;
    MODEL_NOTE = null;
    if (withRecording || !FRAME) NIGHT_NOTE = '';
    /* ONE MODEL FILE PER DROP. A second `.json` is named, as a second recording is. */
    var moreModels = models.length > 1 ? ' · ' + (models.length - 1) + ' other .json file(s) ignored: ' + fileNames(models.slice(1)) : '';
    if (models.length) {
      takeModel(models[0]).then(function (r) {
        if (seq < CLEAR_SEQ) return;
        if (r.model) {
          if (seq < MODEL_SEQ) return;
          MODEL = r.model;
          MODEL_SEQ = seq;
        }
        if (r.refusedNet) r.why += modelInPlace();
        /* SELF-INGEST: an own export REPLACES the night on screen with the stored one. The held
           frame and result are dropped, and the export button is disarmed, because a review holds
           no live result to write and a second export of a view would re-stamp a past computation. */
        if (r.review) {
          if (seq < NIGHT_SEQ) return;
          /* A RECORDING IN THE SAME DROP WINS. The two reads finish in no fixed order, so a review
             painted here could land over the live night or under it; the recording is the richer
             answer, and the status line of that night is left alone. */
          if (withRecording) {
            /* …and the export that lost is NAMED on that line: a file the page read and did not
               show is a refusal, and the reader dropped it to see it. */
            MODEL_NOTE = function () {
              return models[0].name + ' — an EEGDex export, not shown: the recording of the same drop is the night on screen' + moreModels;
            };
            if (NIGHT_NOTE) nightStatus(NIGHT_NOTE);
            return;
          }
          NIGHT_SEQ = seq;
          laneEnd();
          FRAME = null;
          RESULT = null;
          NIGHT_NOTE = '';
          setExportReady(false);
          loading(false);
          EEGUI.renderReview(r.review);
          return;
        }
        /* `rescore` paints the summary, and a refused summary writes the status line, so the model's own
           reason goes AFTER it or the reader never sees why the file was not taken (Tern batch 65, A5). */
        rescore();
        /* The answer joins the night's line. A night line that is already written is written again with
           it, also when the model file came alone; one still to come takes it in `showFrame`. */
        MODEL_NOTE = function () {
          return r.why + (r.model ? modelScores() : '') + moreModels;
        };
        if (NIGHT_NOTE) nightStatus(NIGHT_NOTE);
        else setStatus(MODEL_NOTE());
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
      /* Every other file is named, as beside an EDF (E3). The two sidecars of the recorder belong to
         the Muse night and stay silent. */
      var beside = files.filter(function (f) {
        return !/_RAW(RUNS|SEAMS)?\.txt$/i.test(f.name);
      });
      ingestMuseFiles(raws, seq, ignoredNote(beside));
      return;
    }
    /* The ignore notice rides the final status line too: `showFrame` writes that line last, so a notice
       set here alone is overwritten before anyone reads it (Tern batch 65, A4). */
    var ignored = ignoredNote(files.slice(1));
    if (ignored) setStatus('Reading ' + files[0].name + ' only' + ignored + '.');
    var file = files[0];
    laneEnd();
    loading(true);
    loadPanel('edf', file.size / 1e6);
    readBuffer(file).then(function (buf) {
      if (seq < NIGHT_SEQ) return;
      if (buf && away('edf', buf, file.size / 1e6, seq, shownEdf)) return;
      loading(false);
      if (!buf) {
        /* A failed read keeps no night: the previous export must not stay armed over a surface that no
           longer shows it, as `showFrame` already guarantees for a refused frame. */
        FRAME = null;
        RESULT = null;
        setExportReady(false);
        EEGUI.renderSummary(null);
        nightStatus('Could not read ' + file.name + '.' + ignored);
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
    /* The words of this night, for the frame that the worker read. */
    function shownEdf(frame) {
      return { label: file.name, why: 'edf-unreadable', note: edfNote(frame), ignored: ignored };
    }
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
      nightStatus(
        label +
          ' — no EEG analyzed: ' +
          ((frame && frame.reason) || fallbackReason) +
          (frame && frame.channels && frame.channels.length ? '. Channels in the header: ' + frame.channels.join(', ') : '') +
          (ignored || '')
      );
      return;
    }
    FRAME = frame;
    showNight(frame, EEGDSP.compute(frame, { model: activeModel() }), label, note, ignored);
  }

  /* The final result of a night, its line and the export. */
  function showNight(frame, result, label, note, ignored) {
    RESULT = result;
    EEGUI.renderSummary(RESULT);
    renderSqTable(RESULT);
    if (RESULT && RESULT.err) {
      setExportReady(false);
      nightStatus(label + ' — ' + RESULT.err + (RESULT.reason ? ' (' + RESULT.reason + ')' : '') + (ignored || ''));
      return;
    }
    nightStatus(channelLine(frame, label, note, ignored));
    setExportReady(true);
  }

  /* The pick rule on success too, not only on a refusal: a second EEG derivation in the same file
     is a fact the reader needs beside the one this node staged. */
  function channelLine(frame, label, note, ignored) {
    var others = (frame.channelCandidates || []).filter(function (l) {
      return l !== frame.channel;
    });
    return (
      label +
      ' · channel ' +
      (frame.channel || 'label absent') +
      (others.length
        ? ' (' +
          (frame.channelRule === 'named' ? 'named' : frame.channelRule === 'eeg-word-before-electrode-name' ? 'the first label with the word EEG' : 'the first EEG label') +
          '; also in the file: ' +
          others.join(', ') +
          ')'
        : '') +
      note +
      (ignored || '')
    );
  }

  /* The Muse frame files of one night, read one after another and handed to the ingest as one array.
     A file that cannot be read refuses the night by name: a night with a hole nobody measured is
     not a night this node may stage.

     A PART WITH THE SAME TEXT AS AN EARLIER PART LEAVES, and the line names it (E4). A clock correction
     can step the host stamps backward, but it cannot write two equal parts, so the second one is a copy
     and not more signal. Two parts that overlap in part both stay: the line then counts the clock seams.

     A PART OF ZERO BYTES LEAVES TOO, and the line names it. It was read and it holds no signal, so it is
     neither a failed read nor a copy of another empty part. */
  function ingestMuseFiles(raws, seq, ignored) {
    var label = raws.length === 1 ? raws[0].name : raws[0].name + ' + ' + (raws.length - 1) + ' more';
    var mb = raws.reduce(function (n, f) {
      return n + f.size / 1e6;
    }, 0);
    setStatus('Reading ' + label + '…');
    laneEnd();
    loading(true);
    loadPanel('muse', mb);
    var texts = [],
      copies = [],
      empties = [],
      k = 0;
    function next() {
      if (k === raws.length) {
        if (away('muse', texts, mb, seq, shownMuse)) {
          texts = null;
          return;
        }
        loading(false);
        var frame = EEGDSP.ingestMuseRaw(texts);
        texts = null;
        var m = shownMuse(frame);
        showFrame(frame, m.label, m.why, m.note, m.ignored);
        return;
      }
      var file = raws[k++];
      readText(file).then(function (txt) {
        if (seq < NIGHT_SEQ) return;
        if (txt == null) {
          loading(false);
          showFrame({ ok: false, reason: 'file-unreadable: ' + file.name }, label, 'muse-unreadable', '', ignored);
          return;
        }
        if (txt === '') empties.push(file);
        else if (texts.indexOf(txt) >= 0) copies.push(file);
        else texts.push(txt);
        next();
      });
    }
    /* The words of this night, from the frame and from the parts that stayed out. */
    function shownMuse(frame) {
      var fr = frame && frame.frames,
        seams = (fr && fr.clockSeams) || [],
        holes = seams.filter(function (s) {
          return s.cause === 'hole-over-12h';
        }).length,
        /* X2: a refused row and an unreadable packet are named too, not only a counted gap. */
        lossText = EEGUI.streamLossText(fr),
        note = lossText ? ' · ' + lossText : '';
      if (seams.length > holes) note += ' · ' + (seams.length - holes) + ' clock seam(s): the host clock steps backward there, so the parts can overlap';
      if (holes) note += ' · ' + holes + ' clock seam(s): a hole of more than 12 h, which is not filled';
      var left = empties.length ? ' · ' + empties.length + ' part(s) left out, zero bytes: ' + fileNames(empties) : '';
      if (copies.length) left += ' · ' + copies.length + ' part(s) left out, same text as an earlier part: ' + fileNames(copies);
      return { label: label, why: 'muse-unreadable', note: note, ignored: left + ignored };
    }
    next();
  }

  function runDemo() {
    NIGHT_SEQ = ++SEQ;
    laneEnd();
    MODEL_NOTE = null;
    NIGHT_NOTE = '';
    loading(false);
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
    var plan = { durSec: 8 * 3600, scenario: 'artefactual', t0Ms: Date.UTC(2026, 0, 1, 23, 0, 0) };
    if (hasLane()) {
      loading(true);
      loadPanel('demo', 8);
      if (away('demo', plan, 8, NIGHT_SEQ, null)) return;
      loading(false);
    }
    var frame = EEGDSP.genOvernight(plan);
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
    demoStatus();
    setExportReady(true);
  }

  var DEMO_LINE = 'Demo — synthetic, not a recording: an 8 h simulated night, authored arithmetic.';
  function demoStatus() {
    /* X4: THE DEMO OWNS THE STATUS LINE. A model that arrives later writes `NIGHT_NOTE` again, so the
       note holds the demo's line and never that of the night before it. The sentence about an absent
       model stays out of the note, because that model can still arrive. */
    nightStatus(DEMO_LINE);
    if (!activeModel()) setStatus(DEMO_LINE + ' No model reached this page, so no epoch carries a class: ' + (activeWhy() || 'no reason given') + '.');
  }

  /* ════════════════════════════════════════════════════════════════════════
     THE ANALYSIS WORKER — the page stays usable while a night is computed
     ────────────────────────────────────────────────────────────────────────
     The worker runs the inline scripts of this page, read out of this document, so there is one analysis
     and no copy of it. It names each global that it needs before it takes a night. When one is absent, the
     page runs the same calls on its own thread, as it does in a browser with no worker and in the unbuilt
     page, whose script elements hold no text.

     TWO RUNS OF THE ONE `compute`. The first has no stage model and needs a small part of the time. The page
     shows it, and each part that needs the stages (`data-late` in the page source) turns a ring. The second run
     has the model, and its result is the one that the page holds: no export exists before it.

     THE FRAME STAYS IN THE WORKER. It holds a function, which cannot travel, and it is the whole signal. The
     page gets the facts that its words need. A model file that arrives later is a new second run over it.
     ════════════════════════════════════════════════════════════════════════ */
  var LANE = null; // { w, seq, kind, data, size, words, meta, runs, firstSec }
  var LANE_URL = null;
  var LANE_SCRIPTS = [
    'kernel-constants.js',
    'signal-frame.js',
    'export-schema.js',
    'dex-export.js',
    'metric-registry.js',
    'codegen/generated/eegdex-registry.js',
    'cpapdex-edf.js',
    'clock.js',
    'muse-frame.js',
    'eegdex-stage-features.js',
    'stage-formula.js',
    'eegdex-stage-model.js',
    'eegdex-stage-net.js',
    'sq-table.js',
    'eegdex-dsp.js'
  ];
  var LANE_NEEDS = ['DexKernel', 'CpapEdf', 'DexClock', 'MuseFrame', 'EEGFEAT', 'EEGNET', 'EEGDSP'];
  /* The facts of a frame that the page reads. */
  var FRAME_FACTS = ['ok', 'reason', 'channel', 'channelRule', 'channelCandidates', 'channels', 'truncated', 'lossPosition', 'numRecords', 'recordsRead', 'recordTime', 'frames', 'truth'];
  /* THE STAGES AGAINST THE REST, on made-up nights of 6 and 8 h: the second run needs this many times the
     seconds of the first. It serves the first load of a page only, because its own pace replaces it. */
  var STAGE_TIMES = 11;

  /* The body of the worker. Its text travels, so it reads nothing of this file. */
  function laneBody(w, needs, facts) {
    var frame = null;
    if (w.__dexEsm) w.__dexEsm.require('eegdex-dsp.js');
    var absent = needs.filter(function (n) {
      return w[n] == null;
    });
    w.onmessage = function (e) {
      var d = e.data,
        DSP = w.EEGDSP;
      try {
        if (d.type === 'stages') {
          w.postMessage({ type: 'done', run: d.run, r: DSP.compute(frame, { model: d.model }) });
          return;
        }
        if (d.kind === 'muse') frame = DSP.ingestMuseRaw(d.data);
        else if (d.kind === 'demo') frame = Object.assign({ ok: true }, DSP.genOvernight(d.data));
        else {
          try {
            frame = DSP.ingestEDF(d.data);
          } catch (err) {
            frame = { ok: false, reason: 'edf-header-refused — ' + ((err && err.message) || String(err)) };
          }
        }
        var meta = {};
        facts.forEach(function (k) {
          if (frame && frame[k] !== undefined) meta[k] = frame[k];
        });
        w.postMessage({ type: 'frame', frame: meta });
        if (!meta.ok) return;
        var t = w.performance.now(),
          first = DSP.compute(frame, {});
        w.postMessage({ type: 'first', r: first, sec: (w.performance.now() - t) / 1000 });
      } catch (err) {
        w.postMessage({ type: 'error', run: d.run, message: (err && err.message) || String(err) });
      }
    };
    w.postMessage(absent.length ? { type: 'cannot', message: absent.join(', ') } : { type: 'ready' });
  }

  function hasLane() {
    return typeof Worker === 'function' && typeof window !== 'undefined' && !!window.DexLoad && laneUrl() !== '';
  }
  function laneUrl() {
    if (LANE_URL !== null) return LANE_URL;
    var src = LANE_SCRIPTS.map(function (n) {
      var el = document.querySelector('script[data-inline-src="' + n + '"]');
      return el ? el.textContent : '';
    });
    var whole = src.every(function (t) {
      return t.trim();
    });
    LANE_URL = whole
      ? URL.createObjectURL(
          new Blob(['self.window = self;\n' + src.join('\n;\n') + '\n;(' + laneBody + ')(self, ' + JSON.stringify(LANE_NEEDS) + ', ' + JSON.stringify(FRAME_FACTS) + ');'], {
            type: 'application/javascript'
          })
        )
      : '';
    return LANE_URL;
  }

  /* The worker of the night before goes, with each answer that it still owes. */
  function laneEnd() {
    if (!LANE) return;
    var lane = LANE;
    lane.w.terminate();
    LANE = null;
    if (FRAME === lane.meta) FRAME = null;
    window.DexLoad.stop();
    /* A night with no stages yet leaves the page, because its rings go too. */
    if (lane.firstSec !== null && !RESULT) EEGUI.clearSummary();
  }

  var LOAD_TITLE = {
    edf: 'Reading the recording, then its signal and its sleep stages',
    muse: 'Reading the recording, then its signal and its sleep stages',
    demo: 'Making an example night, then its analysis'
  };
  var LOAD_STEPS = 4;
  function loadPanel(kind, size) {
    if (!hasLane()) return;
    window.DexLoad.start({ title: LOAD_TITLE[kind], steps: LOAD_STEPS, key: kind, size: size });
    window.DexLoad.step(1, kind === 'demo' ? 'the start' : 'reading the file');
  }

  /* Gives a night to the worker. false: there is none, and the page computes the night itself.
     `words(frame)` gives the texts of the status line; the example night has its own. */
  function away(kind, data, size, seq, words) {
    if (!hasLane()) return false;
    laneEnd();
    var w;
    try {
      w = new Worker(LANE_URL);
    } catch (_e) {
      return false;
    }
    var lane = { w: w, seq: seq, kind: kind, data: data, size: size, words: words, meta: null, runs: 0, firstSec: null };
    LANE = lane;
    setExportReady(false);
    /* An answer of a worker that the page left is never shown: `laneEnd` ends the worker, and this test
       stops a message that was on its way (Tern #32091, case 2). */
    w.onmessage = function (e) {
      if (LANE === lane && seq >= NIGHT_SEQ) laneTakes(lane, e.data);
    };
    w.onerror = function (e) {
      if (e.preventDefault) e.preventDefault();
      if (LANE !== lane) return;
      if (lane.data) lanePage(lane);
      else laneFails(e.message || 'the worker stopped, with no reason given');
    };
    w.onmessageerror = function () {
      if (LANE === lane) laneFails('an answer of the worker could not be read');
    };
    laneWatch(60);
    return true;
  }
  /* A WORKER CAN DIE WITH NO WORD, so silence has a limit too. It is far above the slowest run that was
     measured, and it grows with the size of the file and with the pace of this computer. */
  function laneWatch(sec) {
    window.DexLoad.watch(sec, function () {
      laneFails('no answer from the calculation in ' + Math.round(sec) + ' s');
    });
  }

  /* The worker cannot take a night, so the page computes it, as in a browser with no worker. */
  function lanePage(lane) {
    var kind = lane.kind,
      data = lane.data,
      words = lane.words;
    laneEnd();
    LANE_URL = '';
    loading(false);
    if (kind === 'demo') {
      runDemo();
      return;
    }
    var frame;
    try {
      frame = kind === 'muse' ? EEGDSP.ingestMuseRaw(data) : EEGDSP.ingestEDF(data);
    } catch (e) {
      frame = { ok: false, reason: 'edf-header-refused — ' + ((e && e.message) || String(e)) };
    }
    var m = words(frame);
    showFrame(frame, m.label, m.why, m.note, m.ignored);
  }

  function laneTakes(lane, d) {
    var L = window.DexLoad;
    if (d.type === 'cannot') lanePage(lane);
    else if (d.type === 'error') {
      if (d.run === undefined || d.run === lane.runs) laneFails(d.message);
    } else if (d.type === 'ready') {
      L.step(2, lane.kind === 'demo' ? 'making the night' : 'reading the signal');
      laneWatch(60 + 3 * lane.size);
      lane.w.postMessage({ type: 'night', kind: lane.kind, data: lane.data });
      lane.data = null;
    } else if (d.type === 'frame') {
      if (!d.frame.ok) {
        var no = lane.words(d.frame);
        laneEnd();
        loading(false);
        showFrame(d.frame, no.label, no.why, no.note, no.ignored);
        return;
      }
      FRAME = lane.meta = d.frame;
      RESULT = null;
      L.step(3, 'bands, spectrum and signal quality');
      laneWatch(300);
    } else if (d.type === 'first') {
      lane.firstSec = d.sec;
      /* A refused night has no first figures: the second run names its reason on the page. */
      if (!d.r.err) {
        EEGUI.renderSummary(d.r, lane.meta.truth || null);
        renderSqTable(d.r);
        setStatus(laneLine(lane) + ' The sleep stages are not ready yet.');
      }
      laneStages();
    } else if (d.type === 'done' && d.run === lane.runs) {
      L.done();
      if (lane.words) {
        var m = lane.words(lane.meta);
        showNight(lane.meta, d.r, m.label, m.note, m.ignored);
        return;
      }
      RESULT = d.r;
      EEGUI.renderSummary(RESULT, lane.meta.truth);
      renderSqTable(RESULT);
      demoStatus();
      setExportReady(true);
    }
  }
  /* The line of the night before its stages. A sentence of the page can follow it. */
  function laneLine(lane) {
    if (!lane.words) return DEMO_LINE;
    var m = lane.words(lane.meta);
    return channelLine(lane.meta, m.label, m.note, m.ignored) + '.';
  }

  /* The second run, with the model of this moment. An older run of the same night then counts for nothing. */
  function laneStages() {
    var lane = LANE;
    /* Before the first figures the model waits, and no model changes a refused night. */
    if (lane.firstSec === null || (RESULT && RESULT.err)) return;
    lane.runs++;
    RESULT = null;
    setExportReady(false);
    window.DexLoad.late({ text: 'Sleep stages', key: lane.kind + ' stages', size: lane.size, sec: activeModel() ? lane.firstSec * STAGE_TIMES : lane.firstSec });
    laneWatch(120 + 20 * STAGE_TIMES * lane.firstSec);
    lane.w.postMessage({ type: 'stages', run: lane.runs, model: activeModel() });
  }

  /* A STEP THAT FAILED GIVES ITS REASON, in the place of each ring or, before the first figures, on the line
     of the night. The figures that need no stage stay. The page holds no result then, so nothing exports. */
  function laneFails(why) {
    var lane = LANE;
    lane.w.terminate();
    LANE = null;
    FRAME = null;
    RESULT = null;
    setExportReady(false);
    if (lane.firstSec === null) {
      loading(false);
      EEGUI.renderSummary(null);
      nightStatus((lane.words ? lane.words(lane.meta || {}).label : 'Example night') + ' — no EEG analyzed: the calculation stopped (' + why + ')');
      return;
    }
    window.DexLoad.fail('No sleep stages: the calculation stopped (' + why + '). Load the night again.');
    nightStatus(laneLine(lane) + ' No sleep stages and no export: the calculation stopped (' + why + '). Load the night again.');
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
    if (window.EEGNight) window.EEGNight.foldTexts(card);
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

  /* The line sits on the FILES page, so the first page repeats it: a note on a truncated night or an
     ignored file must reach a reader who never opens FILES. */
  function setStatus(msg) {
    if ($('egStatus')) $('egStatus').textContent = msg;
    if ($('egStatusHere')) $('egStatusHere').textContent = msg;
  }
  /* The page frame reads this class (`dex-ui-render.js`). It goes off BEFORE the calculation: the frame
     looks at it only when the task is over, and a calculation that throws then leaves no page that waits. */
  function loading(on) {
    var b = typeof document === 'undefined' ? null : document.body;
    if (b && b.classList) b.classList.toggle('is-loading', on);
    if (!on && typeof window !== 'undefined' && window.DexLoad) window.DexLoad.stop();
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
        CLEAR_SEQ = NIGHT_SEQ = ++SEQ;
        laneEnd();
        loading(false);
        RESULT = null;
        FRAME = null;
        MODEL = null;
        EEGUI.clearSummary();
        setExportReady(false);
        if ($('egInput')) $('egInput').value = '';
        /* The READER's model is dropped by a clear, and the page's own model is not: it is part of
           the page rather than part of the night. */
        MODEL_NOTE = null;
        NIGHT_NOTE = '';
        setStatus('Cleared.');
      });
    if (location.hash === '#demo') setTimeout(runDemo, 200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
