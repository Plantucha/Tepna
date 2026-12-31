/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   MotionDex · APP  (motiondex-app.js)
   ────────────────────────────────────────────────────────────────────────
   Wiring: ingest Polar Sensor Logger IMU files (multi-select / drag-drop),
   classify each stream by filename (Verity ACC/GYRO/MAGN → wrist; H10 ACC →
   chest effort), MOTIONDSP.compute() → MOTIONUI.renderSummary(). Demo button
   runs the deterministic synthetic. Export → scrubbed ganglior.node-export.
   A dropped `.json` that is this node's own export is shown as stored
   (MOTIONDSP.loadOwnExport → MOTIONUI.renderReview), never recomputed.
   ESM-from-birth: imports the DSP + render exports (no window reads).
   ════════════════════════════════════════════════════════════════════════ */
import { MOTIONDSP } from './motiondex-dsp.js';
import { MOTIONUI } from './motiondex-render.js';

(function () {
  'use strict';

  /* §∅ AN ABSENT STAMP IS NOT 1970. Every sort below keyed on an or-zero stamp, so a session
     with no parsed stamp took the FIRST place and read as the oldest one the user owns. A record with no
     finite stamp now sorts AFTER every dated one and keeps its insertion order; a measured stamp of 0 is
     still a stamp. `desc` flips the order of the DATED records only — absence stays last either way,
     because a list that reads newest-first still does not know when an unstamped session happened.
     The helper stays LOCAL and pure: tests/dex-tests.js slices it out of this source and runs it, and a
     shared spine module would move `manifestHash` on all nine app bundles for a ten-line comparator.
     Twin of `_byStamp` in ecgdex-app.js and the five sibling sites of #5574. */
  function _mdByStamp(key, desc) {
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
  var $ = function (id) {
    return document.getElementById(id);
  };
  var RESULT = null;
  /* MULTI-SESSION STORE — the MotionDex leg of residue
     `2026-11-08-three-nodes-emit-no-crossnight-export`. MotionDex replaced its one RESULT on every
     load, so no realm ever held two sessions and `motiondex-cross.js` would have had nothing to fold.
     Each computed session is KEPT here instead. The KEY is the session's own floating `t0Ms`, so
     re-dropping one night replaces that night rather than counting it twice; a session whose stamp is
     absent gets a sequence key, because `null` is not an identity and two undated sessions are two
     sessions (CLAUDE.md §∅). RESULT still points at the session on screen, so every render path and
     the single-session export are unchanged. */
  var SESSIONS = {};
  var _mxSeq = 0;
  /* THE NEWEST ACT OF THE READER OWNS THE PAGE, whichever read ends last (Tern #25744, M1), as on
     EEGDex. A slow earlier drop used to paint over a later one, and a night came back after Clear all.
     `SEQ` counts each drop, Demo and Clear all, and a read keeps the count that it began under.
     `NIGHT_SEQ` is the count of the act that owns the page. `CLEAR_SEQ` is the count of the last Clear
     all. A night that ends late still goes into the store, but not when it is older than Clear all.
     `KEPT_SEQ` holds the count of the drop that wrote each session, so an older copy of one night never
     replaces the newer copy (Magpie, `c5cd035332`). */
  var SEQ = 0,
    NIGHT_SEQ = 0,
    CLEAR_SEQ = 0,
    KEPT_SEQ = {};
  // → false when the store already holds a newer copy of this night
  function keepSession(summary, seq) {
    if (!summary) return false;
    var k = summary.t0Ms != null && isFinite(summary.t0Ms) ? 't' + summary.t0Ms : 'u' + ++_mxSeq;
    if (SESSIONS[k] && KEPT_SEQ[k] > seq) return false;
    KEPT_SEQ[k] = seq;
    SESSIONS[k] = summary;
    return true;
  }
  // Ascending by t0Ms, absence LAST. The engine already drops an undated session's stamp rather than
  // placing it at the epoch, but the LIST order still read it as the oldest session the user owns.
  // Same ordering the five sibling cross files read since #5574.
  function sessionsSorted() {
    return Object.keys(SESSIONS)
      .map(function (k) {
        return SESSIONS[k];
      })
      .sort(_mdByStamp('t0Ms'));
  }

  // classify a Polar Sensor Logger filename → which compute() input slot it feeds
  function slotFor(name) {
    var isH10 = /(^|[_\s])H10|Polar_H10/i.test(name);
    /* SAMPLE-VALIDITY-ENVELOPE §3.2 — the `…_ACCRUNS.txt` validity sidecar feeds the RUNS slot of the
       ACC it belongs to. Claimed BEFORE streamKindFromName, which returns null for it (it is not a
       waveform and must never become one), so without this line the file is silently dropped. */
    if (/_ACCRUNS\b|_ACCRUNS\./i.test(name)) return isH10 ? 'chestAccRuns' : 'accRuns';
    /* SEAM-SIDECAR-CONSUMPTION §4 — the `…_ACCSEAMS.txt` clock-seam sidecar feeds the SEAMS slot of
       the ACC it belongs to. Claimed here for the same reason: `streamKindFromName` returns null for
       it (`_(ACC|GYRO|MAGN?)\b` cannot match `_ACCSEAMS` — no boundary before SEAMS), so without
       this line the box's seam record is silently dropped and this node reads the night as clean. */
    if (/_ACCSEAMS\b|_ACCSEAMS\./i.test(name)) return isH10 ? 'chestAccSeams' : 'accSeams';
    var kind = MOTIONDSP.streamKindFromName(name); // 'acc' | 'gyro' | 'mag' | null
    if (!kind) return null;
    if (kind === 'acc') return isH10 ? 'chestAcc' : 'acc';
    return kind; // gyro / mag (Verity only)
  }

  /* `onerror` resolves `null`, never `''` — an unreadable file and an empty one are DIFFERENT
     absences, and the status line names each by its own reason rather than a borrowed one (§∅). */
  function readText(file) {
    return new Promise(function (resolve) {
      var fr = new FileReader();
      fr.onload = function () {
        resolve(String(fr.result || ''));
      };
      fr.onerror = function () {
        resolve(null);
      };
      fr.readAsText(file);
    });
  }

  /* RESIDUE `2026-11-11-motiondex-drops-accraw-silently` — a dropped file this node could not place
     left the status line with no word: the vigil audit of night 2026-11-04 handed MotionDex 4 files
     and read `3 file(s)`. The O2Ring's `_ACCRAW.txt` is the measured case — `streamKindFromName` nulls
     it (`_(ACC|GYRO|MAGN?|MAG)\b` cannot match `_ACCRAW`: no boundary before RAW) and it IS a different
     stream from the Polar IMU this node reads. §∅ binds the REPORT as well as the value, so every file
     that fed no slot is named with its own reason, in the `set aside` vocabulary ECGDex and PpgDex
     already use. */
  function asideReason(name, slot, txt) {
    if (!slot) {
      if (/_ACCRAW\b|_ACCRAW\./i.test(name)) return 'the O2Ring `_ACCRAW` raw accelerometer stream — no Dex node reads it yet';
      return 'no ACC / GYRO / MAGN stream in the name';
    }
    if (txt === null) return 'the file could not be read';
    return 'the file holds no bytes';
  }

  function asideList(aside) {
    return aside
      .map(function (a) {
        return a.name + ' (' + a.why + ')';
      })
      .join('; ');
  }

  /* SELF-INGEST — one dropped `.json` → the DSP's own loader. Each refusal keeps its own reason: an
     unreadable file, an empty one, a file that is not JSON, and the loader's three (no node-export,
     a foreign node, no session). The loader computes nothing and stamps nothing. */
  function readOwnExport(r) {
    if (r.txt === null) return { ok: false, why: 'the file could not be read' };
    if (!r.txt) return { ok: false, why: 'the file holds no bytes' };
    var j = null;
    try {
      j = JSON.parse(r.txt);
    } catch (e) {
      return { ok: false, why: 'not readable JSON: ' + ((e && e.message) || String(e)) };
    }
    var rv = MOTIONDSP.loadOwnExport(j);
    return rv.ok ? { ok: true, review: rv } : { ok: false, why: rv.message };
  }

  // the slots that hold a recording; a sidecar slot carries the name of its stream in front
  var STREAM_SLOTS = ['acc', 'gyro', 'mag', 'chestAcc'];

  function setAsideReason(why) {
    if (why === 'no-shared-time') return 'it shares no time with the first recording of the drop, so drop it alone';
    if (why === 'sidecar-outside-record') return 'sidecar-outside-record: each row lies outside its ACC file';
    return why;
  }

  function ingestFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var seq = ++SEQ;
    /* A drop with a recording takes the page at once. A stored export takes it when it is accepted,
       because a refused one leaves the page as it was. */
    var hasStream = files.some(function (f) {
      return STREAM_SLOTS.indexOf(slotFor(f.name)) >= 0;
    });
    /* A drop with a recording is a load of this page: a ring, a stop button and a worker. */
    var job = hasStream && window.DexLoad ? jobOpen(files, seq) : null;
    var read = function () {
      /* A very large load takes the page at the answer and not at the drop. A "no" thus leaves the page to
         the night before it (Tern #32226). */
      if (job && job.asked) job.seq = seq = ++SEQ;
      if (hasStream) NIGHT_SEQ = seq;
      setStatus('Reading ' + files.length + ' file(s)…');
      Promise.all(
        files.map(function (f) {
          var slot = slotFor(f.name);
          return readText(f).then(function (txt) {
            return { name: f.name, slot: slot, txt: txt };
          });
        })
      ).then(function (got) {
        if (seq < CLEAR_SEQ || (job && JOBS.indexOf(job) < 0)) return;
        /* One bad file used to end the read with an error that nobody caught, and the page kept the line
           of the act before it (M6). */
        try {
          takeDrop(got, files, seq, job);
          failsSay();
        } catch (e) {
          if (job) jobFails(job, (e && e.message) || String(e));
          else dropStops(files, seq, (e && e.message) || String(e));
        }
      });
    };
    if (job) jobRead(job, read);
    else read();
  }

  function dropStops(files, seq, why) {
    if (seq < NIGHT_SEQ) {
      lateNote('the read of ' + files.length + ' file(s) stopped: ' + why);
      return;
    }
    RESULT = null;
    setStatus('The read of ' + files.length + ' file(s) stopped: ' + why + heldNote());
    setExportReady(Object.keys(SESSIONS).length > 0);
    MOTIONUI.renderSummary(null);
  }

  function takeDrop(read, files, seq, job) {
    var input = {},
      placed = [],
      aside = [],
      stored = [];
    /* Placed in DROP order, which `Promise.all` preserves in its resolved array. Each per-file
         `.then` used to place its own slot in READ-COMPLETION order, so two parts for one slot
         overwrote each other by whichever read finished last, and the loser stayed counted in the
         status line. The first file in the drop wins the slot now, and a later one is set aside. */
    read.forEach(function (r) {
      /* SELF-INGEST: a `.json` is never an IMU stream, so it is held apart and judged below,
           after the drop has said whether it also carries a recording. */
      if (/\.json$/i.test(r.name)) {
        stored.push(r);
        return;
      }
      if (!r.slot || !r.txt) {
        aside.push({ name: r.name, why: asideReason(r.name, r.slot, r.txt) });
        return;
      }
      if (Object.prototype.hasOwnProperty.call(input, r.slot)) {
        aside.push({ name: r.name, why: 'a second file for the `' + r.slot + '` slot — the first one in the drop is read' });
        return;
      }
      input[r.slot] = r.txt;
      placed.push(r);
    });
    /* ONLY A STREAM IS A RECORDING (M4). A sidecar alone used to count as one, so a stored export
         beside it was set aside. A sidecar whose stream is not in the drop has nothing to describe. */
    placed = placed.filter(function (r) {
      var stream = r.slot.replace(/(Runs|Seams)$/, '');
      if (Object.prototype.hasOwnProperty.call(input, stream)) return true;
      delete input[r.slot];
      aside.push({ name: r.name, why: 'a sidecar, and its ACC file is not in the drop' });
      return false;
    });
    /* A RECORDING IN THE SAME DROP WINS, as it does on EEGDex: the recording is the richer answer,
         and each stored export is named as set aside. With no recording, the FIRST stored export that
         reads is shown. Each refused one is named with its own reason (M3), and so is a later one. */
    var hasRecording = placed.length > 0,
      own = null,
      ownName = null,
      refused = 0;
    stored.forEach(function (r) {
      if (hasRecording) {
        aside.push({ name: r.name, why: 'a stored export beside a recording in one drop — the recording is read' });
        return;
      }
      if (own) {
        aside.push({ name: r.name, why: 'a second stored export — the first one that reads is shown' });
        return;
      }
      var o = readOwnExport(r);
      if (o.ok) {
        own = o;
        ownName = r.name;
        return;
      }
      refused++;
      aside.push({ name: r.name, why: o.why });
    });
    /* A drop with no recording has nothing to compute, so its load ends here. */
    if (job && !hasRecording) jobEnd(job, !!own);
    if (!hasRecording && !own) failNote(asideList(aside));
    if (!hasRecording && seq < NIGHT_SEQ) {
      // a newer act owns the page, and nothing here is a night to keep
      lateNote('no recording held' + asideNote(aside));
      return;
    }
    if (own) {
      /* The stored session REPLACES the one on screen. RESULT is dropped, because a review holds no
           live result to write. Export writes the held live sessions, which stay in the store, and never
           the review: a second export of a view would re-stamp a past computation. So the button stays on
           while the store holds a night, and the line says what it writes (M5). */
      NIGHT_SEQ = seq;
      RESULT = null;
      setExportReady(Object.keys(SESSIONS).length > 0);
      MOTIONUI.renderReview(own.review);
      var nEl = own.review.elements.length;
      setStatus(ownName + ' — MotionDex export shown as stored, not recomputed · ' + nEl + ' session' + (nEl === 1 ? '' : 's') + asideNote(aside) + heldNote());
      return;
    }
    if (refused) {
      // a refused file leaves the screen as it was, and the status line carries each reason
      setStatus('No stored export was read' + asideNote(aside));
      return;
    }
    if (!hasRecording) {
      RESULT = null;
      MOTIONUI.renderSummary(null);
      setStatus('No ACC / GYRO / MAGN stream read from ' + files.length + ' dropped file(s) — set aside ' + asideList(aside) + heldNote());
      setExportReady(Object.keys(SESSIONS).length > 0);
      return;
    }
    if (job) {
      jobCompute(job, input, function (result) {
        showDrop(result, placed, aside, files, seq);
      });
      return;
    }
    showDrop(MOTIONDSP.compute(input), placed, aside, files, seq);
  }

  function asideNote(aside) {
    return aside.length ? ' · set aside ' + aside.length + ': ' + asideList(aside) : '';
  }

  function showDrop(result, placed, aside, files, seq) {
    // a file of another session was read and then set aside, so the line must not count it as read
    ((result && result.setAside) || []).forEach(function (a) {
      placed = placed.filter(function (r) {
        if (r.slot !== a.slot) return true;
        aside.push({ name: r.name, why: setAsideReason(a.reason) });
        return false;
      });
    });
    var untimed = placed.filter(function (r) {
      return ((result && result.timeUnknown) || []).indexOf(r.slot) >= 0;
    });
    var names = placed.map(function (r) {
      return r.name;
    });
    var untimedNote = untimed.length
      ? ' · time unknown, so not compared with the other files: ' +
        untimed
          .map(function (r) {
            return r.name;
          })
          .join(', ')
      : '';
    // The name says whether the capture box or a vendor app wrote the file, which the sidecar ledger reads.
    if (result && names.length) result.fname = names[0];
    var kept = hasRows(result);
    if (!kept) failNote(names.join(', ') + ' (no row parsed)');
    var newest = kept && keepSession(result, seq);
    if (seq < NIGHT_SEQ) {
      // a late night is in the store and can be exported, and the page stays with the newer act (M1)
      if (kept) setExportReady(true);
      lateNote((!kept ? 'no recording held' : names.join(', ') + (newest ? ' held, not shown' : ' not held, because a newer copy of this night is')) + asideNote(aside) + untimedNote);
      return;
    }
    /* A FILE WITH NO PARSED ROW IS NOT A SESSION. It was kept under a sequence key, so the status
         line and the crossNight window counted a night that nobody recorded (Swift F18). The page still
         names what it dropped, and the held sessions stay ready to export. */
    if (!kept) {
      RESULT = null;
      MOTIONUI.renderSummary(result);
      setStatus('No row parsed from ' + names.join(', ') + ' — not kept as a session' + asideNote(aside) + heldNote());
      setExportReady(Object.keys(SESSIONS).length > 0);
      return;
    }
    RESULT = result;
    MOTIONUI.renderSummary(RESULT);
    setStatus(names.length + ' of ' + files.length + ' file(s): ' + names.join(', ') + asideNote(aside) + untimedNote + sessionNote());
    setExportReady(true);
  }

  function hasRows(summary) {
    var st = (summary && summary.streams) || {};
    return Object.keys(st).some(function (k) {
      return st[k] > 0;
    });
  }

  /* THE DEMO IS NOT A NIGHT OF THE USER (Swift F18). Its generator stamps 2026-06-10 22:00, so the store
     kept it as a dated session and the series export folded it into each cross-night mean. It is shown
     and never kept. Export writes only the sessions of the user, and is off when none is held. */
  function runDemo() {
    // deterministic synthetic: a supine, quiet-breathing night (wrist ACC + chest ACC)
    var acc = MOTIONDSP.genSynthetic({ sec: 300, hz: 26, brpm: 15, seed: 7 });
    var chest = MOTIONDSP.genSynthetic({ sec: 300, hz: 26, brpm: 15, seed: 21 });
    NIGHT_SEQ = ++SEQ;
    RESULT = null;
    MOTIONUI.renderSummary(MOTIONDSP.compute({ acc: acc, chestAcc: chest }));
    if (document.body && document.body.dataset) document.body.dataset.source = 'synthetic';
    setStatus('Demo — deterministic synthetic (supine, 15 br/min). Not kept as a session, and not exported' + heldNote());
    setExportReady(Object.keys(SESSIONS).length > 0);
  }

  /* EXPORT-PATH-UNREACHABLE §2 — `ans-design.css` ships `#exportBar{display:none}` and reveals it with
     `#exportBar.show`. MotionDex is the one node whose bar is STATIC markup in its .src.html rather than
     written by JS, so it never inherited the `.show` call every other node makes in the same statement
     that writes its buttons: `#mxExport` was being enabled inside a container with a 0x0 rect, and a real
     click was rejected "Element is not visible". Enabling the button and revealing its bar are one act. */
  /* No export while a load runs: the held sessions would leave without the one that is on its way. */
  function setExportReady(ready) {
    var btn = $('mxExport'),
      bar = $('exportBar'),
      on = ready && !JOBS.length;
    if (btn) {
      btn.disabled = !on;
      btn.title = JOBS.length ? 'Not ready: a recording is still being read' : '';
    }
    if (bar) bar.classList.toggle('show', !!on);
  }

  // one session -> one envelope, scrubbed exactly as the single-session export has always scrubbed it
  function buildEnv(summary) {
    var env = MOTIONDSP.buildNodeExport(summary, { kernel: window.DexKernel || null });
    return window.MotionDex.scrubExport(env); // it throws when the shared scrub is absent; exportJSON says so
  }
  function dlJSON(text, name) {
    var blob = new Blob([text], { type: 'application/json;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }
  // how many sessions the store holds, stated beside the status so the count is never silent
  function sessionNote() {
    var n = Object.keys(SESSIONS).length;
    return n > 1 ? ' · ' + n + ' sessions held' : '';
  }

  /* An older drop that ends after a newer act: the line of that act stays, with one part added that names
     what the older drop gave (Magpie, `c5cd035332`). The count of held sessions moves to the end. */
  function lateNote(what) {
    var said = $('mxStatus') ? $('mxStatus').textContent.replace(/ · Export writes the \d+ held sessions?/, '') : '';
    setStatus(said + ' · from an older drop: ' + what + heldNote());
  }
  // after a view that is not a session: what Export still writes, from the first held session on
  function heldNote() {
    var n = Object.keys(SESSIONS).length;
    return n ? ' · Export writes the ' + n + ' held session' + (n === 1 ? '' : 's') : '';
  }

  function exportJSON() {
    var list = sessionsSorted();
    if (JOBS.length) {
      setStatus('No export yet: a recording is still being read. Export when it is ready.');
      return;
    }
    if (!list.length) return;
    if (list.length <= 1) {
      // UNCHANGED: one session exports the same bytes under the same name as before this store existed
      dlJSON(JSON.stringify(buildEnv(list[0]), null, 2), 'MotionDex.node-export.json');
      return;
    }
    /* >=2 sessions -> wrapper: an array of per-session v2.0 envelopes + a standardized
       `ganglior.crossnight` v1.0 aggregate header. The ECGDex shape (`ecgdex-app.js` exportJSON), so
       the Integrator reads one wrapper vocabulary across the nodes that emit from the app. The
       envelopes are the ITEMS the cross engine folds — see `motiondex-cross.js` for why the fold reads
       the envelope and not the raw summary. */
    var envs = list.map(buildEnv);
    var first = list[0] && list[0].t0Ms,
      last = list[list.length - 1] && list[list.length - 1].t0Ms;
    var spanDays = first != null && last != null && isFinite(first) && isFinite(last) ? Math.round((last - first) / 86400000) : null;
    /* ONE ROAD — `motiondex-dsp.js motionBuildSeriesExport` builds the whole wrapper. This realm
       owns only the three values a headless caller cannot read, and it hands them in: the kernel,
       the provenance stamp, and the cross module's aggregate. The builder reads no global of its
       own, and `uploads/synthetic_motiondex_series.export.json` pins the document it writes. */
    var payload = MOTIONDSP.buildSeriesExport(envs, {
      kernel: window.DexKernel || null,
      provenance: window.GangliorProvenance ? window.GangliorProvenance.stamp() : null,
      // null, never {} — a realm without the cross module states the absence rather than publishing an
      // empty aggregate that reads as "measured and found nothing" (CLAUDE.md §∅).
      crossNight: window.MotionCross ? window.MotionCross.crossNightBlock(envs) : null
    });
    var name = typeof window.exportName === 'function' ? window.exportName({ node: 'MotionDex', t0Ms: first, kind: 'series', ext: 'json', spanDays: spanDays }) : 'MotionDex.series.node-export.json';
    dlJSON(JSON.stringify(payload, null, 2), name);
    setStatus('Exported ' + envs.length + ' sessions (array + crossNight envelope).');
  }

  function setStatus(msg) {
    if ($('mxStatus')) $('mxStatus').textContent = msg;
    if ($('mxStatusHere')) $('mxStatusHere').textContent = msg; // the same words above each page
  }

  /* ════════════════════════════════════════════════════════════════════════
     THE LOAD — a ring, a stop button, and the calculation in a worker
     ────────────────────────────────────────────────────────────────────────
     Each drop with a recording is a job. The files of all jobs are read at once, and the calculation takes one
     job after the other, so two large nights never stand in two workers. The rules of the newest act (above)
     decide what an older job may show.

     THE WORKER RUNS THE INLINE SCRIPTS OF THIS PAGE, read out of this document, so there is one `compute` and
     no copy of it. In a browser with no worker, and in the unbuilt page, whose script elements hold no text,
     the page makes the same call after the ring is drawn.
     ════════════════════════════════════════════════════════════════════════ */
  var JOBS = []; // { files, seq, mb, go, at, what, facts, input, take, sec, t0 }, the oldest first
  var FAILS = []; // the reasons of the loads that failed while another one was still there
  var LANE = null; // { w, job }: the calculation that runs. w is null when the page makes it
  var LANE_URL = null; // '' = this page has no worker
  var RATE = null; // seconds for one MB, measured on this page
  var ASK_MB = 300;
  var LANE_SCRIPTS = ['kernel-constants.js', 'dex-export.js', 'clock.js', 'motiondex-dsp.js'];
  var LANE_NEEDS = ['DexClock', 'DexKernel', 'MOTIONDSP'];
  /* THE WHOLE CALCULATION AGAINST A SAMPLE OF ITS FIRST PART, on made-up nights of 8 h at 26, 52 and 200 Hz:
     it needs this many times the pace of the sample. It serves the first load of a page only. */
  var SAMPLE_TIMES = 1.4;

  /* The body of the worker. Its text travels, so it reads nothing of this file.
     First it reads a small part of the start and of the end of each stream. That gives the page the two times of
     each recording at once, and the pace of this computer. */
  function laneBody(w, needs, times) {
    if (w.__dexEsm) w.__dexEsm.require('motiondex-dsp.js');
    var absent = needs.filter(function (n) {
      return w[n] == null;
    });
    function plain(v) {
      if (!v || typeof v !== 'object' || w.ArrayBuffer.isView(v)) return;
      Object.keys(v).forEach(function (k) {
        /* The axis carries the function that corrected the rows. Nothing reads it after that, and it cannot travel. */
        if (typeof v[k] === 'function') delete v[k];
        else plain(v[k]);
      });
    }
    w.onmessage = function (e) {
      var D = w.MOTIONDSP,
        input = e.data.input,
        facts = [],
        all = 0,
        part = 0,
        t = w.performance.now();
      try {
        ['acc', 'chestAcc', 'gyro', 'mag'].forEach(function (slot) {
          var txt = input[slot];
          if (!txt) return;
          var head = txt.slice(0, 2e6),
            cut = txt.indexOf('\n', Math.max(0, txt.length - 4000)),
            a = D.parseSensorXYZ(head, { runsText: input[slot + 'Runs'] }),
            /* The sidecar counts rows from the start of the file, so it does not fit the end. Only the time is read. */
            b = D.parseSensorXYZ(txt.slice(0, txt.indexOf('\n') + 1) + txt.slice(cut + 1), { runsText: null });
          all += txt.length;
          part += head.length;
          facts.push({ slot: slot, from: a.length ? a[0].tMs : null, to: b.length ? b[b.length - 1].tMs : null });
        });
        var sec = (w.performance.now() - t) / 1000;
        w.postMessage({ type: 'facts', facts: facts, sec: part ? ((sec * all) / part) * times : null });
        var r = D.compute(input);
        plain(r);
        w.postMessage({ type: 'done', r: r });
      } catch (err) {
        w.postMessage({ type: 'error', message: (err && err.message) || String(err) });
      }
    };
    w.postMessage(absent.length ? { type: 'cannot' } : { type: 'ready' });
  }
  function laneUrl() {
    if (LANE_URL !== null) return LANE_URL;
    var src = LANE_SCRIPTS.map(function (n) {
      var el = document.querySelector('script[data-inline-src="' + n + '"]');
      return el ? el.textContent : '';
    });
    var whole =
      typeof Worker === 'function' &&
      src.every(function (t) {
        return t.trim();
      });
    LANE_URL = whole
      ? URL.createObjectURL(
          new Blob(['self.window = self;\n' + src.join('\n;\n') + '\n;(' + laneBody + ')(self, ' + JSON.stringify(LANE_NEEDS) + ', ' + SAMPLE_TIMES + ');'], { type: 'application/javascript' })
        )
      : '';
    return LANE_URL;
  }

  function jobOpen(files, seq) {
    var mb =
      files.reduce(function (a, f) {
        return a + f.size;
      }, 0) / 1e6;
    var job = { files: files, seq: seq, mb: mb, go: null, at: 1, what: 'reading the files', facts: [], input: null, take: null, sec: null, t0: 0 };
    JOBS.push(job);
    setExportReady(false);
    return job;
  }
  /* A very large load asks first, and nothing of it is read before the answer. */
  function jobRead(job, read) {
    if (job.mb > ASK_MB) {
      job.asked = true;
      job.go = read;
    }
    loadPanel();
    if (!job.go) read();
  }
  function jobCompute(job, input, take) {
    job.input = input;
    job.take = take;
    lanePump();
  }
  /* A later load writes over the status line, so the reason of a load that failed waits here for the last line
     (Tern #32226). With no other load, the line of the failure itself stays. */
  function failNote(text) {
    if (JOBS.length) FAILS.push(text);
  }
  function failsSay() {
    if (JOBS.length || !FAILS.length) return;
    setStatus(($('mxStatus') || {}).textContent + ' · Not read: ' + FAILS.join('; '));
    FAILS = [];
  }
  /* Takes the job off the list, with its worker. "Ready" is only for a load that gave a result. */
  function jobEnd(job, good) {
    JOBS = JOBS.filter(function (j) {
      return j !== job;
    });
    if (LANE && LANE.job === job) {
      if (LANE.w) LANE.w.terminate();
      LANE = null;
    }
    if (!JOBS.length) {
      if (good) window.DexLoad.done();
      else window.DexLoad.stop();
    }
    setExportReady(Object.keys(SESSIONS).length > 0);
  }
  function jobDone(job, result) {
    RATE = job.mb > 0 ? (performance.now() - job.t0) / 1000 / job.mb : RATE;
    jobEnd(job, hasRows(result));
    try {
      job.take(result);
    } catch (e) {
      jobStops(job, (e && e.message) || String(e));
    }
    failsSay();
    lanePump();
  }
  function jobFails(job, why) {
    jobEnd(job, false);
    jobStops(job, why);
    failsSay();
    lanePump();
  }
  function jobStops(job, why) {
    failNote(
      job.files
        .map(function (f) {
          return f.name;
        })
        .join(', ') +
        ' (' +
        why +
        ')'
    );
    dropStops(job.files, job.seq, why);
  }
  /* Clear all, and the stop button: each job goes, and the answer of its worker has no place to go. */
  function jobsDrop() {
    JOBS.slice().forEach(function (j) {
      jobEnd(j, false);
    });
    if (window.DexLoad) window.DexLoad.stop();
  }
  function loadStop() {
    // the files of a load that did not end gave nothing to the page, so no export names them
    if (window.GangliorProvenance)
      JOBS.forEach(function (j) {
        window.GangliorProvenance.takeBack(j.files);
      });
    jobsDrop();
    setStatus('Stopped. Nothing of this load is on the page.' + heldNote());
    failsSay();
  }

  var FACT_NAMES = { acc: 'Wrist', chestAcc: 'Chest', gyro: 'Rotation', mag: 'Magnetic field' };
  function factLine(f) {
    var at = function (ms) {
      if (ms == null) return 'time not known';
      return new Date(ms).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    };
    return FACT_NAMES[f.slot] + ': ' + at(f.from) + ' to ' + at(f.to);
  }
  /* The panel is drawn from the state of the jobs, so a question or a second drop can come at any time. */
  function loadPanel() {
    var L = window.DexLoad,
      asks = JOBS.filter(function (j) {
        return j.go;
      })[0],
      job = LANE ? LANE.job : JOBS[0];
    if (asks) {
      L.ask({
        title: 'These files are very large',
        text: 'They hold ' + Math.round(asks.mb) + ' MB. The work can need more than ' + Math.round(asks.mb / 30) + ' seconds and much memory. You can stop it at any time.',
        yes: 'Read the files',
        no: 'Do not read them',
        go: function () {
          var go = asks.go;
          asks.go = null;
          loadPanel();
          go();
        },
        stop: function () {
          jobEnd(asks, false);
          setStatus('The files were not read.' + heldNote());
          failsSay();
          if (JOBS.length) loadPanel();
        }
      });
      return;
    }
    if (!job) return;
    L.start({ title: 'Reading the recording, then its movement and breathing', steps: 3, stop: loadStop, since: job.t0 });
    L.facts(job.facts.map(factLine));
    L.step(job.at, job.what + (JOBS.length > 1 ? ' (' + (JOBS.length - 1) + ' more to do)' : ''), job.sec);
    if (LANE && LANE.w) laneWatch(LANE);
  }
  /* A WORKER CAN DIE WITH NO WORD, so silence has a limit. It is far above the slowest run that was measured. */
  function laneWatch(lane) {
    var sec = Math.round(60 + 3 * lane.job.mb);
    window.DexLoad.watch(sec, function () {
      if (LANE === lane) jobFails(lane.job, 'no answer from the calculation in ' + sec + ' s');
    });
  }

  function lanePump() {
    if (LANE) return;
    var job = JOBS.filter(function (j) {
      return j.input;
    })[0];
    if (!job) {
      if (JOBS.length) loadPanel();
      return;
    }
    var lane = { w: null, job: job };
    if (laneUrl()) {
      try {
        lane.w = new Worker(LANE_URL);
      } catch (_e) {}
    }
    LANE = lane;
    job.t0 = performance.now();
    job.sec = RATE === null ? null : RATE * job.mb;
    job.at = 2;
    job.what = 'the start and the end of each recording';
    if (!lane.w) {
      lanePage(lane);
      return;
    }
    /* An answer of a worker that the page left is never shown: `jobEnd` ends the worker, and this test stops a
       message that was on its way (Tern #32091, case 2). */
    lane.w.onmessage = function (e) {
      if (LANE === lane) laneTakes(lane, e.data);
    };
    lane.w.onerror = function (e) {
      if (e.preventDefault) e.preventDefault();
      if (LANE !== lane) return;
      if (job.input) lanePage(lane);
      else jobFails(job, e.message || 'the worker stopped, with no reason given');
    };
    lane.w.onmessageerror = function () {
      if (LANE === lane) jobFails(job, 'an answer of the worker could not be read');
    };
    loadPanel();
  }
  /* The page makes the calculation: there is no worker, or it cannot take the night. */
  function lanePage(lane) {
    var job = lane.job;
    if (lane.w) lane.w.terminate();
    lane.w = null;
    LANE_URL = '';
    job.at = 3;
    job.what = 'position, movement and breathing';
    loadPanel();
    setTimeout(function () {
      if (LANE !== lane) return;
      var result;
      try {
        result = MOTIONDSP.compute(job.input);
      } catch (e) {
        jobFails(job, (e && e.message) || String(e));
        return;
      }
      jobDone(job, result);
    }, 30);
  }
  function laneTakes(lane, d) {
    var job = lane.job;
    if (d.type === 'cannot') lanePage(lane);
    else if (d.type === 'ready') {
      lane.w.postMessage({ input: job.input });
      job.input = null; // the worker holds it now
      laneWatch(lane);
    } else if (d.type === 'facts') {
      job.facts = d.facts;
      if (job.sec === null) job.sec = d.sec;
      job.at = 3;
      job.what = 'position, movement and breathing';
      loadPanel();
    } else if (d.type === 'error') jobFails(job, d.message);
    else if (d.type === 'done') jobDone(job, d.r);
  }

  function wire() {
    var input = $('mxInput'),
      zone = $('mxZone');
    if (input)
      input.addEventListener('change', function (e) {
        ingestFiles(e.target.files);
        // `ingestFiles` copied the list, and an empty value lets the same file be chosen again
        e.target.value = '';
      });
    if (zone) {
      zone.addEventListener('dragover', function (e) {
        e.preventDefault();
        zone.classList.add('mx-over');
      });
      zone.addEventListener('dragleave', function () {
        zone.classList.remove('mx-over');
      });
      zone.addEventListener('drop', function (e) {
        e.preventDefault();
        zone.classList.remove('mx-over');
        ingestFiles(e.dataTransfer.files);
      });
    }
    if ($('mxDemo')) $('mxDemo').addEventListener('click', runDemo);
    if ($('mxExport'))
      $('mxExport').addEventListener('click', function () {
        try {
          exportJSON();
        } catch (e) {
          setStatus('Export refused: ' + ((e && e.message) || 'the export did not finish.'));
        }
      });
    // theme toggle — the shared fleet control (wired here, NOT via an inline script, so the
    // strict script-src CSP keeps an empty hash list). Mirrors ecgdex-app.js.
    var tb = $('themeBtn');
    if (tb)
      tb.addEventListener('click', function () {
        document.body.classList.toggle('light');
        tb.textContent = document.body.classList.contains('light') ? 'Dark' : 'Light';
      });
    // clear-all — drop the result + collapse every section back to its empty state
    if ($('mxClear'))
      $('mxClear').addEventListener('click', function () {
        CLEAR_SEQ = NIGHT_SEQ = ++SEQ;
        jobsDrop();
        if (window.GangliorProvenance) window.GangliorProvenance.takeBackAll(); // the page holds no file
        RESULT = null;
        SESSIONS = {};
        FAILS = [];
        _mxSeq = 0;
        ['mxKpiGrid', 'mxSensorCard', 'mxPositionCard', 'mxEffortCard', 'mxActivityCard', 'mxQualityCard'].forEach(function (id) {
          var el = $(id);
          if (el) {
            el.innerHTML = '';
            if (id !== 'mxKpiGrid') el.style.display = 'none';
          }
        });
        ['mxKPI', 'mxSensor', 'mxPosition', 'mxEffort', 'mxActivity', 'mxQuality'].forEach(function (id) {
          var el = $(id);
          if (el) el.style.display = 'none';
        });
        MOTIONUI.clearReviewChrome();
        setExportReady(false);
        if ($('mxInput')) $('mxInput').value = '';
        setStatus('Cleared.');
      });
    if (location.hash === '#demo') setTimeout(runDemo, 200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
