/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   ECGDex · APP  (ecgdex-app.js)
   ────────────────────────────────────────────────────────────────────────
   Glue: streaming ECG ingest (Web Worker, built from a Blob so it bundles),
   synthetic generator, pipeline orchestration, and all UI population/exports.
   Depends on window.ECGDSP and window.ECGUI.
   ════════════════════════════════════════════════════════════════════════ */
// ESM-MIGRATION: real import edges to the DSP + render modules (the DSP↔app coupling P5 targets).
// Importing ecgdex-render.js also runs its factory (publishing window.evBadge) before this body's bare
// `evBadge(...)` calls. ecgdex-morph/-profile/-cross stay classic co-loaded (read off window at call time).
import { ECGDSP } from './ecgdex-dsp.js';
import { ECGUI } from './ecgdex-render.js';
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const DSP = ECGDSP,
    UI = ECGUI;
  const ING = window.DexIngest; // §3 (ECG-INGEST-FOLLOWUPS): shared, gate-backed file-ingest classification (dex-ingest.js)
  let RESULT = null,
    SCOPE = null,
    DEVICE_RR = null,
    DEVICE_HR = null,
    DEVICE_ACC = null,
    ACC_FS = null;
  // ── multi-recording retrofit (§1b) — additive; single-recording stays byte-identical ──
  let allRecordings = {}; // key (floating t0Ms string) → result object
  let edfSources = {}; // same key → the parsed samples and their clock, for the EDF export only
  let activeKey = null,
    _recSeq = 0,
    /* One entry for each ECG of each drop, in drop order: `{ parts, drop, started }`. The head is the
       one that loads. `drop` holds the sidecar lists of its own drop and says when they are read. */
    _loadQueue = [],
    _dropTurn = Promise.resolve(), // settles when the newest drop has joined the queue
    _clearGen = 0, // goes up at each Clear: a read that began before it shows nothing
    _queueFails = [], // one sentence for each file of the queue that gave no result
    /* SAMPLE-VALIDITY-ENVELOPE §3.2 — `_ECGRUNS.txt` texts from this drop, keyed by the file's own
       FILENAME stamp. Filename, not a parsed t0Ms: the text has to reach parseECGText BEFORE a rec
       exists to pair on. Empty on every drop without a sidecar, which is every existing fixture.
       This list and the next one hold the texts of the drop whose ECG loads now: `_processQueue`
       sets both from the entry it starts. A drop that wrote them itself gave its texts to the ECG
       of an earlier drop, or came too late for its own. */
    _runsFiles = [],
    /* SEAM-SIDECAR-CONSUMPTION §4 — `_ECGSEAMS.txt` texts from the same drop, keyed the same way and
       for the same reason. A SEPARATE list, not a field on the runs entries: the two sidecars are
       separate files with separate stamps, and a drop may carry either one alone. */
    _seamsFiles = [],
    _replaceMode = false; // the Replace button was the last one pressed; the next drop takes this order with it

  /* ════════════════════════════════════════════════════════════════════════
     STREAMING PARSE WORKER  (zero-copy Int16Array transfer + the DSP's own timing scan)
     ────────────────────────────────────────────────────────────────────────
     THE WORKER NO LONGER OWNS ANY CLOCK LOGIC — it tokenizes rows and runs the DSP's
     `ecgTimingScan`, whose SOURCE is spliced in below by `toString()`. Not a copy of it: the
     function text that executes here is the same text `ecgdex-dsp.js` executes headless.

     Why that matters (DEEP-AUDIT-VI F2). This string used to carry a hand-written mirror of the
     parser's fs derivation, and mirrors do not track: the DSP gained the integer `sensor
     timestamp [ns]` rate, the host-axis correction and the mid-file resync discriminator; this copy
     gained none of them, so the app analysed the same bytes 96–320 ppm away from the gated headless
     path (measured on two real corpus nights: 129.958457 vs 130 on 06-17, 130.012505 vs 130 on
     06-25) and the exports it produced carried no `hostAxis`, `deviceEpoch` or `tMsAt` at all. It is
     the same failure the `CLOCK-UNIFY` note below records for timestamps, one field over.

     The split respects the one line a Worker cannot cross: `ecgTimingScan` parses NO timestamps (it
     cannot — DexClock closes over module scope and does not travel), so every stamp it meets is
     carried out RAW and `ECGDSP.ecgTimingResolve` makes every decision on the main thread, where
     DexClock lives. Both lanes call that same resolve. */
  const WORKER_SRC =
    'var ecgTimingScan = ' +
    ECGDSP.ecgTimingScan.toString() +
    ';\n' +
    `
const _ecgRun = async (e) => {
  const files = e.data.files || (e.data.file ? [e.data.file] : []);
  let cap = 1<<20, arr = new Int16Array(cap), n = 0;
  let scan = ecgTimingScan(), sawHeader = false, ecgCol = null;
  const push = v => { if(n>=cap){ cap*=2; const na=new Int16Array(cap); na.set(arr); arr=na; } arr[n++]=v; };
  // CLOCK-UNIFY: THE WORKER DOES NOT PARSE TIMESTAMPS. It used to carry '_ckPF', an inline copy of
  // the Clock Contract parser, because "workers can't see page scope" — true, but the conclusion was
  // wrong. A copy skips whatever the original later gains, and this one skipped the §2.7
  // component-range guard: '2026-02-30T12:00' became 2026-03-02 instead of null, and that value
  // becomes t0Ms, the anchor for the whole recording. Shipping clock.js INTO the worker was the
  // other candidate, but DexClock.parseTimestamp closes over module-scope helpers (_ckMk, _dmy),
  // so a Function.toString() of it alone does not travel — it would need a serializer in the shared
  // spine, which re-stamps all 8 provenance fragments for a bug that lives in one app.
  // So the worker ships the raw stamp STRINGS back (inside the scan) and the main thread resolves
  // them once, with DexClock. Three parsers become one, and the one is the gated one.
  // THE SAMPLE COLUMN IS THE ONE THE HEADER NAMES. 'scan.header' resolves it, so this body and the
  // DSP's own 'parseECGLines' read one rule out of one text: a row truncated after the '[ms]' column
  // used to hand its millisecond counter over as a microvolt sample, clamped to the +32767 rail.
  // A row the named column refuses is reported through 'scan.dropped', which carries the count home
  // inside 'scan.done()' — the same channel the rate and the seam candidates already travel on.
  const handle = (line) => {
    line = line.trim(); if(!line) return;
    const p = line.split(/[;\\t,]/);
    const tooShort = ecgCol !== null && p.length <= ecgCol;
    const v = parseFloat(tooShort ? '' : ecgCol !== null ? p[ecgCol] : p[p.length-1]);
    if(!isFinite(v)){                              // header / junk row
      if(!sawHeader && n===0){ sawHeader = true; ecgCol = scan.header(p); }
      else scan.dropped(tooShort ? 'short' : 'sample');
      return;
    }
    push(Math.max(-32768, Math.min(32767, Math.round(scan.toUv(v)))));
    scan.row(p, n);
  };
  try {
    // Stream each part in numeric order into ONE accumulation. Repeated header
    // lines auto-drop (non-numeric last column → handle() returns early), and the
    // \`timestamp [ms]\` column stays monotonic across part boundaries so gap
    // detection and t0Ms (from part 1) remain correct.
    const total = files.reduce((a, f) => a + f.size, 0);
    let read = 0, said = 0;
    for(const file of files){
      const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      while(true){
        const { done, value } = await reader.read();
        if(value){ buf += value; let i;
          while((i = buf.indexOf('\\n')) >= 0){ handle(buf.slice(0,i)); buf = buf.slice(i+1); }
          read += value.length;
          if(read - said > 2e6){ said = read; self.postMessage({ type:'progress', n, at: read / total }); }
        }
        if(done){ if(buf){ handle(buf); buf = ''; } break; }
      }
    }
  } catch(err){
    // fallback: whole-file text, each part in order.
    //
    // DEEP-AUDIT-II §4.4 — RESET FIRST. The streaming loop above appends into the SAME accumulator,
    // so a mid-stream failure (part 2 of 3, halfway through a chunk) leaves everything read so far
    // already pushed. Re-reading every part whole then appended a SECOND copy of that prefix: the
    // record grew by the duplicated span, every sample after the seam sat at the wrong index, and
    // the derived fs/gaps were computed across a discontinuity that never existed in the recording.
    // It fails silently — the output is a plausible, longer ECG — which is why nothing caught it.
    // The fallback re-reads from byte zero, so it must start from zero state — INCLUDING the scan,
    // whose sums and seam candidates are per-recording accumulations exactly like \`arr\`.
    n = 0; scan = ecgTimingScan(); sawHeader = false; ecgCol = null;
    for(const file of files){
      const txt = await file.text();
      for(const line of txt.split(/\\r?\\n/)) handle(line);
    }
  }
  const out = arr.buffer.slice(0, n*2);
  self.postMessage({ type:'done', buffer:out, n, scan: scan.done() }, [out]);
};
// A file the worker cannot read rejects the async body, and a rejection never reaches the page's
// onerror. So the body is caught here and the reason travels home as a message.
self.onmessage = (e) => { _ecgRun(e).catch((err) => self.postMessage({ type:'error', message: String((err && err.message) || err) })); };`;

  let workerURL = null;
  /* CLOCK-UNIFY, completed. This file used to hold a hand-rolled `parseTSfloat` beside the worker's
     inline `_ckPF`, and both built `tMs` with a bare `Date.UTC(...)` — which SILENTLY ROLLS
     out-of-range components onto a plausible WRONG instant where `clock.js:_ckMk` refuses (Clock
     Contract §2.7): `2026-02-30T12:00` became 2026-03-02, and that value becomes `t0Ms`, the anchor
     for the WHOLE recording. Porting the guard into the copies was never the fix — two mirrors of a
     parser drift, and this file was the proof twice over (the stamp parser, then the fs derivation
     F2 found 320 ppm out).
     There is now no parse site here at all: `ECGDSP.ecgTimingResolve` owns every stamp on both
     lanes, and it calls DexClock. The last local wrapper is deleted rather than kept "just in case"
     — an unused parser is a mirror waiting for its next caller. */
  function getWorker() {
    if (!workerURL) workerURL = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'application/javascript' }));
    return new Worker(workerURL);
  }

  /* ════════════════════════════════════════════════════════════════════════
     ANALYSIS WORKER — the page does not stop while a night is computed
     ────────────────────────────────────────────────────────────────────────
     The worker runs the page's own inline modules, read out of this document, so there is one analysis
     and no copy of it. A module that is absent does not stop the analysis: it changes the result in
     silence. So the worker names each global that it needs before it starts, and it refuses without
     one. The page then runs the same call on its own thread. An unbuilt page takes that road too,
     because its script elements hold no text.
     ════════════════════════════════════════════════════════════════════════ */
  const LANE_SCRIPTS = [
    'kernel-constants.js',
    'signal-frame.js',
    'export-schema.js',
    'dex-export.js',
    'metric-registry.js',
    'ecgdex-registry.js',
    'clock.js',
    'sq-table.js',
    'ecgdex-stage-features.js',
    'tools/seqnet-infer.mjs',
    'ecgdex-stager.js',
    'ecgdex-dsp.js',
    'ecgdex-morph.js',
    'ecgdex-busit.js'
  ];
  const LANE_NEEDS = ['DexKernel', 'SignalFrame', 'ExportSchema', 'DexExport', 'MetricRegistry', 'EcgRegistry', 'DexClock', 'SQTable', 'ECGFEAT', 'ECGDexStager', 'ECGDSP', 'ECGMorph', 'ECGBusit'];
  /* The facts that the motion parser writes on the row array itself. The rows travel as four columns. */
  const ACC_FACTS = [
    '_relBase',
    '_relBaseReason',
    '_relBaseSource',
    '_accFsSource',
    '_mount',
    '_accTiming',
    '_accQuality',
    '_blankSpans',
    '_runsSidecar',
    '_runsSidecarReason',
    'rowsDropped',
    'rowsOutOfBand'
  ];

  /* The body of the worker. Its text travels, so it reads nothing of this file. */
  function _laneBody(/** @type {any} */ w, /** @type {string[]} */ needs, /** @type {any} */ columns) {
    w.onmessage = (/** @type {any} */ e) => {
      const d = e.data;
      w.document = { getElementById: (id) => (id === 'ecBuiltinNet' && d.net != null ? { textContent: d.net } : null) };
      try {
        if (w.__dexEsm) for (const m of ['ecgdex-dsp.js', 'ecgdex-stager.js']) w.__dexEsm.require(m);
      } catch (err) {
        w.postMessage({ type: 'cannot', message: err.message || String(err) });
        return;
      }
      const absent = needs.filter((n) => w[n] == null);
      if (absent.length) {
        w.postMessage({ type: 'cannot', message: 'not in the worker: ' + absent.join(', ') });
        return;
      }
      try {
        const DSP = w.ECGDSP,
          rec = d.rec;
        if (d.motion != null) {
          const m = DSP.parseDeviceACC(d.motion, d.runsText ? { runsText: d.runsText } : undefined),
            cols = m.acc ? columns(m.acc) : null;
          if (cols) m.acc = null;
          w.postMessage({ type: 'motion', m, cols }, cols ? [cols.t.buffer, cols.x.buffer, cols.y.buffer, cols.z.buffer] : []);
          return;
        }
        if (d.scan) rec.tMsAt = DSP.ecgTimingResolve(d.scan).tMsAt;
        if (d.acc) {
          const { t, x, y, z } = d.acc;
          rec.deviceACC = Array.from(t, (tsMs, i) => ({ tsMs, x: x[i], y: y[i], z: z[i] }));
          Object.assign(rec.deviceACC, d.acc.facts);
        }
        const r = DSP.analyzeSettled(rec, d.first ? null : (pct, msg, early) => w.postMessage({ type: 'progress', pct, msg, early }));
        // the helper: it holds no stage network, and it takes the motion comparison off the page
        if (d.first) {
          const motion = [r.deviceACC, r.accFs, r.t0Ms, DSP.axisEndSec(r), r.epochs, r.deviceACC && r.deviceACC._accFsSource];
          const has = { int16: r.int16 === rec.int16, deviceACC: r.deviceACC != null && r.deviceACC === rec.deviceACC };
          if (has.int16) r.int16 = null;
          if (has.deviceACC) r.deviceACC = null;
          w.postMessage({ type: 'first', r, same: has });
          w.postMessage({ type: 'accReady', a: DSP.accAnalyze(...motion) });
          return;
        }
        /* The table of the Signal Quality page needs the whole export. A throw leaves it to the page, which names it. */
        let sq = null;
        try {
          w.postMessage({ type: 'progress', pct: 98, msg: 'Signal-quality table…' });
          sq = DSP.buildNodeExport(r, { kernel: w.DexKernel, rich: true }).signalQuality || null;
        } catch (_e) {
          sq = null;
        }
        // the page holds these two already
        const same = { int16: r.int16 === rec.int16, deviceACC: r.deviceACC != null && r.deviceACC === rec.deviceACC };
        if (same.int16) r.int16 = null;
        if (same.deviceACC) r.deviceACC = null;
        w.postMessage({ type: 'done', r, sq, same }, [r.bp.buffer]);
      } catch (err) {
        w.postMessage({ type: 'error', message: err.message || String(err) });
      }
    };
  }
  let _laneURL = null;
  function _laneWorker() {
    if (_laneURL === null) {
      const src = LANE_SCRIPTS.map((n) => {
        const el = document.querySelector('script[data-inline-src="' + n + '"]');
        return el ? el.textContent : '';
      });
      _laneURL = src.every((t) => t.trim())
        ? URL.createObjectURL(
            new Blob(
              [
                'self.window = self;\n' +
                  src.join('\n;\n') +
                  '\n;const ACC_FACTS = ' +
                  JSON.stringify(ACC_FACTS) +
                  ';(' +
                  _laneBody +
                  ')(self, ' +
                  JSON.stringify(LANE_NEEDS) +
                  ', ' +
                  _accColumns +
                  ');'
              ],
              { type: 'application/javascript' }
            )
          )
        : '';
    }
    return _laneURL ? new Worker(_laneURL) : null;
  }
  /* The motion rows as four columns: more than a million row objects would stop the page for the copy.
     null for a row that is not four finite numbers; the array then travels as it is. `relNs` stays behind:
     the parser alone reads it. */
  function _accColumns(/** @type {any} */ acc) {
    if (!acc || !acc.length || !/^tsMs,(relNs,)?x,y,z$/.test(Object.keys(acc[0]).join())) return null;
    const n = acc.length,
      c = { t: new Float64Array(n), x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n), facts: {} };
    for (let i = 0; i < n; i++) {
      const o = acc[i];
      if (!Number.isFinite(o.tsMs) || !Number.isFinite(o.x) || !Number.isFinite(o.y) || !Number.isFinite(o.z)) return null;
      c.t[i] = o.tsMs;
      c.x[i] = o.x;
      c.y[i] = o.y;
      c.z[i] = o.z;
    }
    for (const k of ACC_FACTS) if (acc[k] !== undefined) c.facts[k] = acc[k];
    return c;
  }

  /* The motion file of a night is long, and its parse stopped the page for some seconds. The same parser
     runs in the worker, and the rows come back as columns. null: the page parses the text itself. */
  const _motions = new Set(); // the end of each motion parse that runs
  function _motionAway(/** @type {string} */ text, /** @type {any} */ runsText) {
    return new Promise((res) => {
      let w = null;
      const end = (/** @type {any} */ out) => {
        _motions.delete(end);
        if (w) w.terminate();
        res(out);
      };
      _motions.add(end);
      try {
        w = _laneWorker();
        if (!w) {
          end(null);
          return;
        }
        w.onerror = () => end(null);
        w.onmessage = (/** @type {any} */ ev) => {
          const d = ev.data;
          if (d.type !== 'motion') {
            end(null);
            return;
          }
          if (d.cols) {
            const { t, x, y, z } = d.cols;
            d.m.acc = Array.from(t, (tsMs, i) => ({ tsMs, x: x[i], y: y[i], z: z[i] }));
            Object.assign(d.m.acc, d.cols.facts);
          }
          // a row array that did not travel as columns has lost its facts on the way
          end(d.m.acc && !d.cols ? null : d.m);
        };
        w.postMessage({ motion: text, runsText: runsText || null });
      } catch (_e) {
        end(null);
      }
    });
  }

  /* One analysis at a time, in the order of the calls. `task.live()` is false after Clear. */
  let _lane = [],
    _laneNow = null;
  const _sqReady = new WeakMap(); // result → the quality object that the worker built; read once
  const _accReady = new WeakMap(); // result → the motion comparison that the helper worked out
  /* `onFirst(r)` takes the result without the sleep stages. The stage network is the longest step, and it
     changes the stages, their times and the events, and no other figure. So a second worker without the
     network gives the rest of the page early. `onMotion(a)` takes the motion comparison. */
  function analyzeAway(rec, scan, live, onDone, onFail, onFirst, onMotion) {
    _lane.push({ rec, scan, live, onDone, onFail, onFirst, onMotion });
    _laneNext();
  }
  function _laneNext() {
    if (_laneNow || !_lane.length) return;
    const task = (_laneNow = _lane.shift());
    const end = (/** @type {() => void} */ f) => {
      if (task.w) task.w.terminate();
      if (task.helper) task.helper.terminate();
      if (_laneNow !== task) return; // Clear took it
      _laneNow = null;
      try {
        if (task.live()) f();
      } finally {
        _laneNext();
      }
    };
    const say = (/** @type {number} */ pct, /** @type {string} */ msg, /** @type {any} */ early) => {
      if (_laneNow === task && task.live()) progress(pct, msg, early);
    };
    const here = () =>
      end(() => {
        let r;
        try {
          r = DSP.analyzeSettled(task.rec, say);
        } catch (err) {
          task.onFail(err);
          return;
        }
        task.onDone(r, 'page');
      });
    // a clock that is a function cannot travel; the scan rebuilds the one of a streamed file
    const bound = Object.keys(task.rec).some((k) => typeof task.rec[k] === 'function' && !(k === 'tMsAt' && task.scan));
    try {
      task.w = bound ? null : _laneWorker();
    } catch (_e) {
      task.w = null;
    }
    if (!task.w) {
      here();
      return;
    }
    let last = null, // the end of this task, when the result is here
      motion; // undefined: the helper gave none, and the page works it out
    const own = (/** @type {any} */ d) => {
      if (d.same.int16) d.r.int16 = task.rec.int16;
      if (d.same.deviceACC) d.r.deviceACC = task.rec.deviceACC;
    };
    const helperEnds = () => {
      if (task.helper) task.helper.terminate();
      task.helper = null;
      if (last) last();
    };
    const onHelper = (/** @type {any} */ ev) => {
      const d = ev.data;
      const shown = _laneNow === task && task.live() && !last;
      if (d.type === 'first') {
        own(d);
        if (shown) task.onFirst(d.r);
        return;
      }
      if (d.type === 'accReady') {
        motion = d.a;
        if (shown) task.onMotion(d.a);
      }
      helperEnds();
    };
    task.w.onerror = here;
    task.w.onmessage = (/** @type {any} */ ev) => {
      const d = ev.data;
      if (d.type === 'progress') {
        if (d.pct < 100) say(d.pct, d.msg, d.early); // the page still has to draw
      } else if (d.type === 'cannot') here();
      else if (d.type === 'error') end(() => task.onFail(new Error(d.message)));
      else {
        last = () =>
          end(() => {
            own(d);
            if (d.sq) _sqReady.set(d.r, d.sq);
            if (motion !== undefined) _accReady.set(d.r, motion);
            task.onDone(d.r, 'worker');
          });
        if (!task.helper) last(); // else the motion comparison ends it: the page would stop for it
      }
    };
    const net = document.getElementById('ecBuiltinNet'),
      acc = _accColumns(task.rec.deviceACC),
      rec = Object.assign({}, task.rec);
    if (typeof rec.tMsAt === 'function') delete rec.tMsAt;
    if (acc) rec.deviceACC = null;
    try {
      task.w.postMessage({ rec, scan: task.scan || null, acc, net: net ? net.textContent : null });
    } catch (_e) {
      here();
      return;
    }
    // under an hour there are no sleep stages to wait for, and the whole run is short
    if (!task.onFirst || !net || !(rec.durSec >= 3600)) return;
    try {
      task.helper = _laneWorker();
      task.helper.onerror = helperEnds;
      task.helper.onmessage = onHelper;
      task.helper.postMessage({ rec, scan: task.scan || null, acc, net: null, first: true });
    } catch (_e) {
      helperEnds();
    }
  }
  function _laneStop() {
    if (_laneNow && _laneNow.w) _laneNow.w.terminate();
    if (_laneNow && _laneNow.helper) _laneNow.helper.terminate();
    _laneNow = null;
    _lane = [];
    _draw = null;
    for (const end of [..._motions]) end(null);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  INGEST
  // ════════════════════════════════════════════════════════════════════════
  /* Nearest sidecar text by FILENAME stamp, or null. `ING.pickNearestByStamp` is the shared rule
     (dex-ingest.js) PpgDex already uses for its own sidecar, so the two nodes pair identically.
     The LIST is a parameter because `_ECGRUNS` and `_ECGSEAMS` pair by one rule over two files. */
  function _pickSidecarFor(list, primaryName) {
    if (!list.length) return null;
    const ING = typeof DexIngest !== 'undefined' ? DexIngest : null;
    const stamp = ING && typeof ING.stampMs === 'function' ? ING.stampMs(primaryName) : null;
    if (ING && typeof ING.pickNearestByStamp === 'function' && stamp != null) {
      const hit = ING.pickNearestByStamp(list, stamp);
      return hit && typeof hit.text === 'string' ? hit.text : null;
    }
    return list.length === 1 ? list[0].text : null; // one sidecar, one drop — unambiguous
  }
  /* Both sidecars for one primary, as the DSP's `attachEcgSidecars` opts. Absent ones stay null, so
     a drop without either hands the parser an object it treats as the 1-arg call it always was. */
  function _sidecarsFor(primaryName) {
    /* `name` rides with the two sidecar texts because the DSP decides WHICH WRITER produced the
       recording from the filename and nothing else: the capture host and the vendor app write the
       same ECG header byte for byte, so the quality table's sidecar ledger cannot tell a box capture
       with no companion (`absent`) from a vendor export that can never have one (`not-applicable`)
       unless this name reaches it. Dropping it leaves the browser claiming the box wrote nothing. */
    return { runsText: _pickSidecarFor(_runsFiles, primaryName), seamsText: _pickSidecarFor(_seamsFiles, primaryName), name: primaryName || '' };
  }

  /* THE FILES BEHIND THE PAGE. A recording comes from its own files and sidecars, and from the files whose rows it
     took. When no recording and no waiting row uses a file, the file leaves the record of inputs, so no export
     names it. An analysis that runs holds rows of its own, so the check waits for the end of the queue. */
  const _filesOf = new WeakMap(), // a result, or the rows of a companion → its files
    _partsOf = new WeakMap(), // a file that the page joined → the parts of it
    _known = new Set(); // each file that one of them came from
  const _ROWS = ['deviceRR', 'deviceHR', 'deviceACC'];
  function _behind(what, files) {
    const all = files.flatMap((f) => [f, ...(_partsOf.get(f) || [])]);
    for (const f of all) _known.add(f);
    _filesOf.set(what, all);
  }
  function _filesHeld() {
    const holders = [DEVICE_RR, DEVICE_HR, DEVICE_ACC];
    for (const r of [RESULT, ...Object.values(allRecordings)]) if (r) holders.push(r, ..._ROWS.map((k) => r[k]));
    return new Set(holders.flatMap((x) => _filesOf.get(x) || []));
  }
  function _leaveFiles() {
    if (_loadQueue.length || _running) return;
    const used = _filesHeld(),
      out = [..._known].filter((f) => !used.has(f));
    for (const f of out) _known.delete(f);
    if (out.length && window.GangliorProvenance) window.GangliorProvenance.takeBack(out);
  }
  /* The files of a result. The rows of the worker are copies, so they take the files of the rows it was given. */
  function _holdResult(r, rec, name, job) {
    for (const k of _ROWS) if (r[k] && _filesOf.has(rec[k])) _filesOf.set(r[k], _filesOf.get(rec[k]));
    if (!job) return;
    const cars = [job.drop.runs, job.drop.seams].flatMap((list) => {
      const text = _pickSidecarFor(list, name);
      return list.filter((x) => text != null && x.text === text).map((x) => x.file);
    });
    _behind(r, [...job.parts, ...cars]);
  }

  function loadECGFile(files, job) {
    files = Array.isArray(files) ? files : [files];
    const pk0 = DSP.partKey ? DSP.partKey(files[0].name) : null;
    const baseName = pk0 ? pk0.base + ' · ' + files.length + ' parts' : files[0].name;
    showChip(baseName);
    const totalSize = files.reduce((s, f) => s + (f.size || 0), 0);
    progress(4, 'Streaming ' + (totalSize / 1e6).toFixed(1) + ' MB' + (files.length > 1 ? ' · ' + files.length + ' parts' : '') + '…');
    const big = totalSize > 5e6 || files.length > 1; // multi-part always streams (one continuous record)
    /* A FILE THAT COULD NOT BE READ NAMES ITSELF (Shrike report 2311 A1, A2). Neither lane had an
       error handler, so a failed read left the progress bar standing and no message at all. */
    const failRead = (what, m) => {
      if (job && !_jobLive(job)) return;
      $('prog').classList.remove('show');
      const msg = 'Could not read ' + what + (m ? ': ' + m : '') + '.';
      showErr(msg);
      if (job) _finishJob(job, msg);
    };
    if (big) {
      const w = getWorker();
      if (job) job.worker = w;
      w.onerror = (ev) => {
        w.terminate();
        failRead(baseName, ev && ev.message);
      };
      w.onmessage = (ev) => {
        try {
          onWorker(ev.data);
        } catch (err) {
          failRead(baseName, err.message || String(err)); // the clock step threw: this file ends, the queue does not
        }
      };
      const onWorker = (d) => {
        if (d.type === 'error') {
          w.terminate();
          failRead(baseName, d.message);
        } else if (d.type === 'progress') {
          if (UI.loadPart) UI.loadPart(d.at);
          progress(Math.min(40, 4 + (d.n / 5e6) * 36), 'Parsed ' + (d.n / 1e6).toFixed(1) + 'M samples…');
        } else if (d.type === 'done') {
          w.terminate();
          /* EVERY CLOCK DECISION HAPPENS HERE, IN THE DSP (DEEP-AUDIT-VI F2). The worker ran the
             DSP's own `ecgTimingScan` and shipped its raw result back; `ecgTimingResolve` is the
             SAME function the headless `parseECG` calls, so this rec now carries the integer
             ns-counter fs, the host-axis correction with its span + independence gates, the
             mid-file resync re-anchoring, `tMsAt` and `deviceEpoch` — none of which this lane had.
             Fields are taken verbatim from resolve rather than re-derived: a stampless recording
             keeps t0Ms/endEpochMs null, never synthesised from t0Ms + durSec (§2.6). */
          const t = DSP.ecgTimingResolve(d.scan);
          const rec = {
            int16: new Int16Array(d.buffer),
            fs: t.fs,
            gaps: t.gaps,
            t0Ms: t.t0Ms,
            offsetMin: t.offsetMin,
            endEpochMs: t.endEpochMs,
            source: 'file',
            durSec: d.n / t.fs,
            tMsAt: t.tMsAt,
            tMsCorrected: t.tMsCorrected,
            clockResyncs: t.clockResyncs,
            clockPlaces: t.clockPlaces,
            firstRelMs: t.firstRelMs,
            lastRelMs: t.lastRelMs,
            deviceEpoch: t.deviceEpoch,
            hostAxis: t.hostAxis,
            /* §3d's drift profile. THIS LANE IS A SECOND RESHAPE of the same resolver product, so a
               field added there is inert here until it is named — the trap the headless copy's own
               comment records. Without this line the browser would draw an empty drift row while the
               headless export carried the measurement. */
            driftProfile: t.driftProfile
          };
          /* …and the validity sidecars this drop paired. THIS ROAD HAD NEITHER until 2026-11-05:
             the rec above is hand-built from the worker's scan and never passes through
             `parseECGLines`, where the attach used to live — so a drop over 5 MB or of more than one
             part, which is every real overnight recording, read as a night with no sidecar at all.
             `attachEcgSidecars` is the DSP's single attach body (exported for exactly this caller);
             it mutates `rec` in place and a drop carrying neither text leaves it untouched. */
          DSP.attachEcgSidecars(rec, _sidecarsFor((files[0] && files[0].name) || ''));
          // R1 provenance: the streamed primary ECG bypasses the FileReader hook —
          // attest each part explicitly (name/bytes/mtime) so the export records its true inputs.
          if (window.GangliorProvenance) files.forEach((f) => GangliorProvenance.noteInput(f));
          runPipeline(rec, files[0] && files[0].name, job, d.scan, files.fileParts);
        }
      };
      w.postMessage({ files });
    } else {
      /* SMALL SINGLE FILE → the DSP's own parser, on the main thread (instant).
         This branch used to be a THIRD copy of the ingest — its own row loop, its own
         `Math.round(mean delta)` fs, its own gap rule — and it drifted exactly as the worker's did:
         no ns-counter rate, no host discipline, no resync handling, no `tMsAt`/`hostAxis`/
         `deviceEpoch`. `ECGDSP.parseECG` IS this loop, gated, and it already returns the rec shape
         `runPipeline` expects (`source: 'file'` included), so the copy is deleted rather than
         repaired (DEEP-AUDIT-VI F2). The big-file branch above reaches the same code by another
         road: the worker runs `ecgTimingScan` and this thread runs `ecgTimingResolve`. */
      const file = files[0];
      const fr = new FileReader();
      fr.onload = (e) => {
        if (job && !_jobLive(job)) return;
        /* §3.2 + SEAM-SIDECAR-CONSUMPTION §4 — the nearest `_ECGRUNS.txt` and `_ECGSEAMS.txt` by
           FILENAME stamp (the same rule planIngest pairs on). The 1-arg call is kept for a drop with
           neither, so every existing fixture takes the byte-identical road it always took. */
        const _sc = _sidecarsFor(file.name);
        /* The opts are SPELLED OUT here rather than handed over as `_sc`, because done-when 4's
           ratchet reads the guarded ternary's own argument list: an opts object built elsewhere
           reads to it as a parser called with no sidecar at all, which is the defect it counts. */
        try {
          runPipeline(
            _sc.runsText || _sc.seamsText ? DSP.parseECG(e.target.result, { runsText: _sc.runsText, seamsText: _sc.seamsText, name: file.name }) : DSP.parseECG(e.target.result, { name: file.name }),
            file.name,
            job,
            null,
            files.fileParts
          );
        } catch (err) {
          failRead(file.name, err.message || String(err)); // the parser threw: this file ends, the queue does not
        }
      };
      fr.onerror = () => failRead(file.name, fr.error && fr.error.message);
      fr.readAsText(file);
    }
  }

  function genSynthetic() {
    ecgClearReview(); // a made-up night replaces an opened export, as a loaded recording does
    const scn = $('genScenario').value;
    const map = {
      spot: { durSec: 330, scenario: 'spot' },
      hour: { durSec: 3600, scenario: 'hour' },
      overnight: { durSec: 3 * 3600, scenario: 'overnight' },
      full: { durSec: 7 * 3600, scenario: 'overnight' },
      ambulatory: { durSec: Math.round(2.4 * 3600), scenario: 'ambulatory' }
    };
    const o = map[scn] || map.overnight;
    progress(3, 'Synthesizing ' + (o.durSec / 3600).toFixed(1) + ' h of 130 Hz ECG…');
    showChip('synthetic · ' + (o.durSec >= 3600 ? (o.durSec / 3600).toFixed(1) + ' h' : o.durSec / 60 + ' min'));
    const gen = _clearGen;
    setTimeout(() => {
      if (gen !== _clearGen) return;
      const rec = DSP.genSynthetic(o);
      // `rec` carries its own streams. A copy in the slots went to the next real recording.
      DEVICE_RR = DEVICE_HR = DEVICE_ACC = ACC_FS = null;
      setLoad('rr', '✓ ground-truth RR (' + rec.deviceRR.length + ' beats)');
      setLoad('hr', '✓ ground-truth HR (' + rec.deviceHR.length + ' s)');
      setLoad('acc', '✓ ground-truth ACC (' + rec.deviceACC.length + ' samples @ ' + rec.accFs + ' Hz)');
      runPipeline(rec);
    }, 30);
  }

  /* ── SHARED-AXIS PATIENT GENERATOR (GENERATOR-FOLLOWUPS-II §3 step 2) ──────────────────────────
     `genSynthetic()` above is ECGDex's OWN scenario generator: one recording, its own RR model, no
     relationship to any other node's synthetic patient. It stays, as the single-recording dev path.

     This is the other thing — the SHARED coherence axis every other node already rides. Nights come
     from `DexPatientGen.buildNights(profile, days)`, i.e. the same `SYNTH.masterTimeline` series that
     renders OxyDex's CSV and PpgDex's PPG, so a generated ECGDex night and a generated OxyDex night
     for the same profile+days share nightly `t0Ms` and the SAME apnea clusters — which is what lets
     them fuse in the Integrator instead of merely coexisting.

     WHY THIS COULD NOT BE WRITTEN BEFORE: the engine emits RR, and the RR→PQRST µV renderer lived in
     `cohort-full.js`, a FULL-lane-worker file this app cannot load. §3 step 1 lifted it into
     `synth-gen.js` (byte-identically), so `SYNTH.renderECGInt16` is now reachable here.

     Each night goes through `runPipeline`, the REAL analysis path — the same one a dropped file
     takes — so Pan–Tompkins must re-derive the beats from morphology. `allRecordings` is keyed by
     floating `t0Ms`, and consecutive nights differ by a day, so they accumulate into the existing
     multi-recording switcher + cross-night card with no new plumbing.

     DAYS ARE CAPPED AT 3, and that is a size decision, not an oversight: raw µV at 130 Hz is
     ~3.4 M Int16 samples per night against the ~1 k rows an O2Ring CSV night costs. Every other node
     offers 14. Do not raise this without measuring the browser cost. */
  function genSyntheticPatient() {
    if (!window.DexPatientGen || !window.SYNTH || typeof SYNTH.renderECGInt16 !== 'function') {
      showErr('Synthetic patient generator unavailable (synth-gen.js / dex-patient-gen.js not loaded).');
      return;
    }
    const r = DexPatientGen.fromControls('genProfile', 'genPatientDays');
    if (!r || !r.tls || !r.tls.length) {
      showErr('Synthetic patient generator unavailable.');
      return;
    }
    ecgClearReview();
    const tls = r.tls.slice(0, 3); // hard cap, mirroring the control — never trust the DOM for a size bound
    showChip('synthetic patient · ' + r.profile + ' · ' + tls.length + (tls.length === 1 ? ' night' : ' nights'));
    let i = 0;
    const gen = _clearGen;
    (function next() {
      if (i >= tls.length || gen !== _clearGen) return;
      const tl = tls[i],
        n = i + 1;
      i++;
      progress(3, 'Synthesizing night ' + n + '/' + tls.length + ' — ' + (tl.durSec / 3600).toFixed(1) + ' h of 130 Hz ECG…');
      setTimeout(() => {
        if (gen !== _clearGen) return;
        try {
          const rec = SYNTH.renderECGInt16(tl, { startRel: 0, lenSec: tl.durSec });
          if (!rec) {
            showErr('Night ' + n + ' produced no beats — generator timeline too short.');
            return;
          }
          /* Ground-truth RR rides along for the validation card, exactly as the scenario path does.
             HR/ACC have no shared-axis renderer, so they stay null rather than being carried over
             from a previous night — a stale companion grafted onto the wrong night is the DEEP-AUDIT-II
             §10.4 bug, and `planCompanionGraft` is the thing that must decide, not this loop. `rec`
             carries its own RR, so the slots stay empty: a copy there went to the next real recording. */
          DEVICE_RR = DEVICE_HR = DEVICE_ACC = ACC_FS = null;
          setLoad('rr', '✓ ground-truth RR (' + rec.deviceRR.length + ' beats)');
          runPipeline(rec, 'synthetic_' + r.profile + '_night' + n);
        } catch (e) {
          showErr('Night ' + n + ': ' + ((e && e.message) || e));
          return;
        }
        next(); // sequential: each night's pipeline settles before the next is rendered
      }, 30);
    })();
  }

  // device cross-check loaders ─────────────────────────────────────────────────
  function setLoad(which, msg) {
    const st = $(which + 'Status'),
      card = $(which + 'Load');
    if (st) {
      st.textContent = msg;
      st.classList.add('ok');
    }
    if (card) {
      card.classList.add('loaded');
    }
  }
  /* ∅ The rows a companion parser could not use, said beside the count it loaded. Empty when none. */
  function _dropNote(out) {
    if (!out.rowsDropped) return '';
    return ' · ' + out.rowsDropped.toLocaleString() + ' row' + (out.rowsDropped > 1 ? 's' : '') + ' dropped' + (out.rowsOutOfBand ? ' (' + out.rowsOutOfBand.toLocaleString() + ' out of range)' : '');
  }
  // device cross-check loaders ── DEEP-AUDIT 2026-07-01 Finding 2: parse via the Clock-Contract-
  // faithful DSP twins (ECGDSP.parseDeviceRR/parseDeviceHR/parseDeviceACC — regex parseTimestamp,
  // floating wall-clock, a missing stamp stays null). The old app-local parseRows used a locale
  // Date-parse (viewer-timezone-dependent) and loadDeviceHR fabricated a wall-clock now() for a stampless row, both
  // diverging from the twins the Unifier/OverDex routed path already calls. ONE parser now, no fork.
  /* WHICH RECORDING A COMPANION BELONGS TO. One file belongs to one recording. A file from a drop with an
     ECG belongs to that ECG (`job`), and it ends with it when that ECG fails. A file that comes alone goes
     to the ECG that loads now. With none, its time stamps decide: it goes to the recording on the page, or
     it waits in the slots for its own ECG. `c.data` is what the graft takes, `c.attach` writes the same on
     a finished result, and `c.say` is the text of its load card. */
  /** @type {any} */
  let _running = null; // an analysis with no queue entry: a made-up recording
  const _fileOf = new WeakMap(); // the rows of a companion → its entry `c`
  const _reading = new Set(); // the companion files whose read has not ended
  const _waitSay = new WeakMap(); // rows that wait → the text of their load card, for the time when they are taken
  /* The analysis of a recording reads the motion file of its drop, so it waits while that file is read.
     Each reader holds the job once, and the call that comes back lets it go. The last one starts the run. */
  function _hold(job) {
    if (!job) return () => {};
    job.reads++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      job.reads--;
      const go = job.go;
      if (job.reads || !go) return;
      job.go = null;
      go();
    };
  }
  /* A companion file is read now. The call that comes back says that its read ended. */
  function _reads(...files) {
    for (const f of files) if (f) _reading.add(f);
    return () => {
      for (const f of files) _reading.delete(f);
    };
  }
  function _companion(c, job) {
    c.own = !!job;
    _fileOf.set(c.data.deviceRR || c.data.deviceHR || c.data.deviceACC, c);
    const at = job || _loadQueue[0] || _running;
    if (at && !at.result) {
      (at.files = at.files || []).push(c);
      _leaveFiles(); // the entry can be one that ended with no result
      return;
    }
    const r = at ? at.result : RESULT;
    const rows = c.data.deviceRR || c.data.deviceHR || c.data.deviceACC;
    if (!r || (!at && _apart(rows, r))) {
      _park(c.data);
      if (r) setLoad(c.say[0], c.say[1] + ' · waits for its ECG file');
      if (r) _waitSay.set(rows, c.say);
      _leaveFiles();
      return;
    }
    _sqReady.delete(r); // the table of the worker is older than this file
    _accReady.delete(r);
    c.attach(r, r === RESULT);
    _leaveFiles();
  }
  /* true when both sides carry time stamps and no moment is in both. With no stamp there is no answer. */
  function _apart(rows, r) {
    const t = rows._relBase ? [] : rows.filter((o) => o.tsMs != null);
    const end = DSP.axisEndSec(r);
    if (!t.length || r.t0Ms == null || end == null) return false;
    const last = Math.max(r.t0Ms + end * 1000, r.endEpochMs == null ? r.t0Ms : r.endEpochMs);
    return t[t.length - 1].tsMs < r.t0Ms || t[0].tsMs > last;
  }
  function _park(d) {
    if (d.deviceRR) DEVICE_RR = d.deviceRR;
    if (d.deviceHR) DEVICE_HR = d.deviceHR;
    if (d.deviceACC) {
      DEVICE_ACC = d.deviceACC;
      ACC_FS = d.accFs;
    }
  }
  /* A recording failed. The files that came alone look for a place again, and those of its drop do not.
     A later file of that drop waits on an entry that nothing reads, so it ends there too. */
  function _handBack(at) {
    for (const c of (at.files || []).splice(0)) if (!c.own) _companion(c);
  }
  function loadDeviceRR(file, job) {
    const fr = new FileReader();
    const ends = _reads(file);
    fr.onloadend = ends;
    // ∅ MSX-27 (Shrike 2585 A2) — a device file the browser will not read names itself
    const gen = _clearGen;
    fr.onerror = () => {
      if (gen === _clearGen) showErr('Could not read ' + file.name + (fr.error && fr.error.message ? ': ' + fr.error.message : '') + '.');
    };
    fr.onload = (e) => {
      if (gen !== _clearGen) return;
      const out = DSP.parseDeviceRR(e.target.result);
      if (!out.length) {
        showErr('No RR values parsed from file' + _dropNote(out) + '.');
        return;
      }
      _behind(out, [file]);
      const say = ['rr', '✓ ' + out.length.toLocaleString() + ' RR beats loaded' + _dropNote(out)];
      setLoad(say[0], say[1]);
      const attach = (r, draw) => {
        r.deviceRR = out;
        if (draw) renderValidation(r);
      };
      _companion({ data: { deviceRR: out }, attach, say }, job);
    };
    fr.readAsText(file);
  }
  function loadDeviceHR(file, job) {
    const fr = new FileReader();
    const ends = _reads(file);
    fr.onloadend = ends;
    // ∅ MSX-27 (Shrike 2585 A2) — a device file the browser will not read names itself
    const gen = _clearGen;
    fr.onerror = () => {
      if (gen === _clearGen) showErr('Could not read ' + file.name + (fr.error && fr.error.message ? ': ' + fr.error.message : '') + '.');
    };
    fr.onload = (e) => {
      if (gen !== _clearGen) return;
      const out = DSP.parseDeviceHR(e.target.result); // stampless rows keep tsMs:null — never a fabricated now()
      if (!out.length) {
        showErr('No HR values parsed from file' + _dropNote(out) + '.');
        return;
      }
      _behind(out, [file]);
      const say = ['hr', '✓ ' + out.length.toLocaleString() + ' HR samples loaded' + _dropNote(out)];
      setLoad(say[0], say[1]);
      const attach = (r, draw) => {
        r.deviceHR = out;
        if (draw) renderHRValidation(r);
      };
      _companion({ data: { deviceHR: out }, attach, say }, job);
    };
    fr.readAsText(file);
  }
  // `runsFile` is the ACC's `_ACCRUNS.txt` when the pick carried one (§3.2); absent, the parse is unchanged.
  function loadDeviceACC(file, runsFile, job) {
    const fr = new FileReader();
    const free = _hold(job),
      ends = _reads(file, runsFile);
    const taken = () => {
      ends();
      free();
    };
    // ∅ MSX-27 (Shrike 2585 A2) — a device file the browser will not read names itself
    const gen = _clearGen;
    fr.onerror = () => {
      taken();
      if (gen === _clearGen) showErr('Could not read ' + file.name + (fr.error && fr.error.message ? ': ' + fr.error.message : '') + '.');
    };
    const readRuns = runsFile
      ? new Promise((res) => {
          const rr = new FileReader();
          rr.onload = (e) => res(String(e.target.result || ''));
          rr.onerror = () => res(null); // an unreadable sidecar is not a reason to lose the ACC
          rr.readAsText(runsFile);
        })
      : Promise.resolve(null);
    fr.onload = async (e) => {
      try {
        const _rt = await readRuns;
        if (gen !== _clearGen) return;
        const far = e.target.result.length > 2e6 ? await _motionAway(e.target.result, _rt) : null;
        if (gen !== _clearGen) return;
        const parsed = far ? far : _rt ? DSP.parseDeviceACC(e.target.result, { runsText: _rt }) : DSP.parseDeviceACC(e.target.result); // { acc:[{tsMs,x,y,z}], accFs } | { acc:null }
        if (!parsed.acc) {
          showErr('Too few ACC samples parsed (need ≥3 numeric columns per row).');
          return;
        }
        const out = parsed.acc,
          fs = parsed.accFs,
          fsSrc = parsed.accFsSource;
        out._mount = DSP.accMount(file.name);
        _behind(out, runsFile ? [file, runsFile] : [file]);
        /* ∅ — this line reads the rate as a measurement, so an assumed rate says so here. The parser
         answers 'assumed' when under six rows carried a parseable stamp, and posture, motion and the
         ACC card all refuse on it downstream (ABSENCE-SURVEY bb7e618a8fd9). */
        const say = [
          'acc',
          '✓ ' + out.length.toLocaleString() + ' ACC @ ' + DSP.fsReadable(fs) + ' Hz' + (fsSrc === 'assumed' ? ' (ASSUMED — no stamps parsed; posture and motion refuse)' : '') + ' loaded'
        ];
        setLoad(say[0], say[1]);
        const attach = (r, draw) => {
          /* A STAMPLESS twin result is relative-from-0 (+_relBase); re-base onto the recording's t0Ms, as
           the old loader did (Clock Contract §2.6 — never fabricate a now() anchor). Inert when the twin
           returned absolute stamps (_relBase unset). */
          if (out._relBase && r.t0Ms != null) {
            out.forEach((o) => {
              o.tsMs += r.t0Ms;
            });
            out._relBase = false;
          }
          r.deviceACC = out;
          r.accFs = fs;
          // late ACC load (after analyze): stamp epoch.position + refresh event meta.position now,
          // so the export carries posture even though the ECG was analyzed ACC-less.
          if (DSP.stampEpochPositions && r.epochs) {
            const ep = DSP.stampEpochPositions(r.epochs, out, fs, r.t0Ms, DSP.axisEndSec(r), out._accFsSource);
            const posEntryAt = (sec) => {
              const m = sec / 60;
              for (const p of ep) {
                if (m >= p.tMin && m < p.tMin + 5) return p;
              }
              return ep.length ? ep[ep.length - 1] : null;
            };
            (r.events || []).forEach((ev) => {
              if (ev.impulse === 'autonomic_surge' && ev.meta && ev._sec != null) {
                const p = posEntryAt(ev._sec);
                ev.meta.position = p ? p.position : null;
                // the first pass ran ACC-less and wrote 'no-acc-stream' on every event; the companion
                // has now answered, so a stale token has to GO rather than survive its own state.
                if (p && p.reason) ev.meta.positionReason = p.reason;
                else delete ev.meta.positionReason;
              }
            });
          }
          if (!draw) return;
          renderACCComparison(r);
          /* §∅ — THE QUALITY TABLE DESCRIBES THE RESULT AS IT IS NOW. `renderQuality` is the only path
           that rebuilds the table, and the first render ran while the motion stream was absent. So a
           late load must re-render it, or its motion cells keep stating an absence the comparison
           panel above them now contradicts. A review-mode RESULT carries its ingested object, and
           `_sqObject` returns that object unchanged. */
          renderQuality(r);
        };
        _companion({ data: { deviceACC: out, accFs: fs }, attach, say }, job);
      } finally {
        taken();
      }
    };
    fr.readAsText(file);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PIPELINE
  // ════════════════════════════════════════════════════════════════════════
  /* `job` is the queue entry this recording came from; a synthetic recording has none. A file that
     gives no result names itself here, because in a drop of several files the parser's own sentence
     does not say which one it means. */
  function runPipeline(rec, primaryName, job, scan, fileParts) {
    const gen = _clearGen;
    if (job && job.reads) {
      progress(41, 'Reading the movement sensor file…');
      job.go = () => {
        if (gen === _clearGen && _jobLive(job)) runPipeline(rec, primaryName, job, scan, fileParts);
      };
      return;
    }
    const at = job || (_running = {});
    const ended = () => {
      if (_running === at) _running = null;
    };
    const failRun = (err) => {
      const m = err.message || String(err);
      showErr(job && primaryName ? primaryName + ': ' + m : m);
      ended();
      if (job) _finishJob(job, (primaryName ? primaryName + ': ' : '') + m);
      else _handBack(at);
    };
    try {
      /* DEEP-AUDIT-II §10.4 — a parked companion belongs to ONE recording and is CONSUMED by it.
         These slots were cleared only by resetAll(), and the multi-file queue drain never cleared
         them between recordings — so once night A's companions were parked, night B inherited them
         whenever B's own were absent. `deviceKey` cannot discriminate: it is POLAR_<model>_<id>, per
         DEVICE, so two nights from the same H10 share it exactly. The decision now lives in the DSP
         as a pure function (ECGDSP.planCompanionGraft) so it can be gated at all; this handler keeps
         only the DOM-side work and the re-base, then releases whatever was taken. */
      // a file that waits for another night stays in its slot, and what this recording already has goes first
      const wait = {};
      if (DEVICE_RR && _apart(DEVICE_RR, rec)) wait.deviceRR = DEVICE_RR;
      if (DEVICE_HR && _apart(DEVICE_HR, rec)) wait.deviceHR = DEVICE_HR;
      if (DEVICE_ACC && _apart(DEVICE_ACC, rec)) Object.assign(wait, { deviceACC: DEVICE_ACC, accFs: ACC_FS });
      if (wait.deviceRR) DEVICE_RR = null;
      if (wait.deviceHR) DEVICE_HR = null;
      if (wait.deviceACC) DEVICE_ACC = ACC_FS = null;
      for (const c of (at.files || []).splice(0)) _park(c.data);
      const _cg = DSP.planCompanionGraft({ deviceRR: DEVICE_RR, deviceHR: DEVICE_HR, deviceACC: DEVICE_ACC, accFs: ACC_FS }, rec);
      if (_cg.graft.deviceRR) rec.deviceRR = _cg.graft.deviceRR;
      if (_cg.graft.deviceHR) rec.deviceHR = _cg.graft.deviceHR;
      if (_cg.graft.deviceACC) {
        // stampless ACC loaded before the ECG finished → re-base its relative clock onto this recording
        if (_cg.graft.deviceACC._relBase && rec.t0Ms != null) {
          _cg.graft.deviceACC.forEach((o) => {
            o.tsMs += rec.t0Ms;
          });
          _cg.graft.deviceACC._relBase = false;
        }
        rec.deviceACC = _cg.graft.deviceACC;
        rec.accFs = _cg.graft.accFs;
      }
      // …and release what this recording took, so the NEXT one cannot inherit it.
      DEVICE_RR = _cg.remaining.deviceRR;
      DEVICE_HR = _cg.remaining.deviceHR;
      DEVICE_ACC = _cg.remaining.deviceACC;
      ACC_FS = _cg.remaining.accFs;
      _park(wait);
      at.took = [_cg.graft.deviceRR, _cg.graft.deviceHR, _cg.graft.deviceACC].filter(Boolean);
      for (const rows of at.took) {
        const say = _waitSay.get(rows);
        if (say) setLoad(say[0], say[1]); // its card no longer says that it waits
      }
      clearAlerts();
      const live = () => gen === _clearGen && (!job || _jobLive(job));
      const onFail = (/** @type {any} */ err) => {
        progress(0, '');
        $('prog').classList.remove('show');
        if (at.first && !RESULT) _blank(); // the page that opened early has no result
        failRun(err);
      };
      /* The page opens before the sleep stages are ready. `RESULT` stays empty until the whole result is here,
         so no export and no late file reads a part of a night. A page that shows a recording keeps it. */
      const onFirst = (/** @type {any} */ r) => {
        if (RESULT) return;
        at.first = r;
        drawInTurns(r, () => {}, true);
      };
      const onMotion = (/** @type {any} */ a) => {
        if (!at.first || RESULT) return;
        drawRest();
        _accReady.set(at.first, a);
        renderACCComparison(at.first);
      };
      const onDone = (/** @type {any} */ r, /** @type {string} */ lane) => {
        ended();
        r.fileParts = fileParts || null; // which parts of a split recording the export must name
        RESULT = r;
        at.result = r;
        _holdResult(r, rec, primaryName, job);
        r._chip = $('ecgChipName').textContent;
        // what came during the analysis: the page draws after this, and the table of the worker is too old
        const late = (at.files || []).splice(0);
        if (late.length) {
          _sqReady.delete(r);
          _accReady.delete(r);
        }
        for (const c of late) c.attach(r, false);
        // store into the multi-recording map (key by floating t0Ms; dedupe identical)
        const key = r.t0Ms != null ? String(r.t0Ms) : 'rec_' + ++_recSeq;
        r._key = key;
        allRecordings[key] = r;
        if (window.DexEdf) edfSources[key] = window.DexEdf.ecgSource(rec);
        activeKey = key;
        // §4 (ECG-INGEST-FOLLOWUPS): stash the recording's device key so a later companions-ONLY drop
        // can tell whether an incoming `_RR/_HR/_ACC` belongs to THIS recording (cross-drop awareness).
        r.deviceKey = primaryName ? ecgDeviceKey(primaryName) : rec.deviceKey || null;
        // the queue moves on before the page draws: a card that throws must not hold the next recording
        if (job) _finishJob(job);
        else _leaveFiles();
        drawInTurns(r, () => {
          renderRecSwitcher();
          renderCrossNight();
          document.body.dataset.lane = lane;
          document.body.classList.add('has-data');
          $('exportBar').classList.add('show');
          showOK('Analyzed ' + r.nBeats.toLocaleString('en-US') + ' beats from ' + durTxt(r.durSec) + ' of ECG · ' + pv(r.analyzablePct, '%') + ' analyzable');
        });
      };
      setTimeout(() => {
        if (live()) analyzeAway(rec, scan, live, onDone, onFail, onFirst, onMotion);
      }, 20);
    } catch (err) {
      failRun(err);
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  //  RENDER
  // ════════════════════════════════════════════════════════════════════════
  /* A new recording draws card by card, and the page answers between two cards. The page opens when the
     last card stands. `drawRest` ends the work at once, for a print or for a second recording. */
  let _draw = null;
  function drawInTurns(r, done, first) {
    drawRest();
    const d = (_draw = { steps: first ? firstSteps(r) : drawSteps(r), done, first });
    const turn = () => {
      if (_draw !== d) return;
      drawStep(d);
      if (_draw === d) setTimeout(turn, 0);
    };
    setTimeout(turn, 0);
  }
  function drawStep(d) {
    const f = d.steps.shift() || d.done;
    let ok = false;
    try {
      f();
      ok = true;
    } finally {
      // after the last card, and also after a card that threw: the load panel closes
      if (!ok || f === d.done) {
        if (_draw === d) _draw = null;
        if (!d.first) progress(100, 'Done');
        setTimeout(() => {
          if (_draw || _laneNow || _loadQueue.length) return; // the next recording uses the bar now
          $('prog').classList.remove('show');
          $('proc').textContent = '';
        }, 700);
      }
    }
  }
  function drawRest() {
    while (_draw) drawStep(_draw);
  }
  function renderAll(r) {
    drawRest();
    for (const f of drawSteps(r)) f();
  }
  function drawSteps(r) {
    return [
      () => drawScope(r),
      () => {
        if (window.ECGProfile) window.ECGProfile.render(r); // personalises r + hero + profile (before KPI/table use it)
        renderContext(r);
        renderKPI(r);
      },
      () => renderQuality(r),
      () => renderCharts(r),
      () => {
        renderCRC(r);
        renderMorph(r);
      },
      () => renderSleep(r),
      () => renderValidation(r),
      () => renderHRValidation(r),
      () => {
        renderACCComparison(r);
        _syncBandTitles(); // after every card that sits under one of the two wrapper-less headings
      },
      () => {
        renderGanglior(r);
        renderTable(r);
        drawSidebar(r);
      }
    ];
  }
  function showWait(el) {
    el.innerHTML = '<div class="ld-c" role="status" aria-label="This part is not ready yet"><div class="ld-wait"></div></div>';
  }
  /* The cards that do not read the sleep stages. The others hold a turning mark until the whole result comes. */
  function firstSteps(r) {
    const all = drawSteps(r);
    // the page says why the lane is empty, and the reason is the wait
    if (r.longRec && !r.stageNet) r.stagesReason = 'the sleep stages are not ready yet';
    const [scope, numbers, , charts, breath, , rr, hr] = all;
    return [
      scope,
      numbers,
      () => {
        showWait($('hypnoBody'));
        $('sleepStats').innerHTML = '';
        $('hypnoCard').style.display = 'block';
        if (r.deviceACC) {
          showWait($('accBody'));
          $('accCard').style.display = 'block';
        }
        document.body.classList.add('has-data');
      },
      charts,
      breath,
      rr,
      hr
    ];
  }
  function drawScope(r) {
    $('scopeSection').style.display = 'block';
    if (!SCOPE) {
      SCOPE = new UI.ECGScope($('ecgCanvas'), $('ecgMini'));
      SCOPE.onView = updateScopeReadout;
    }
    // the same samples again: the reader keeps the place on the trace
    const was = SCOPE.data && SCOPE.data.int16 === r.int16 ? SCOPE.view : null;
    SCOPE.setData(r);
    if (was) {
      SCOPE.view = was;
      SCOPE.draw();
      SCOPE.drawMini();
    }
    updateScopeReadout(SCOPE.view, r.fs, r.int16.length);
  }
  function drawSidebar(r) {
    $('sidebarDataCard').style.display = 'block';
    $('sidebarDataInfo').innerHTML =
      (r.source === 'synthetic' ? 'Synthetic ECG' : 'Raw ECG file') +
      '<br>' +
      r.nBeats.toLocaleString() +
      ' beats used for HRV · ' +
      (r.hr == null && r.hrReason ? 'no mean heart rate (' + codeWords(r.hrReason) + ')' : pv(r.hr, ' bpm') + (coverWords(r.hrReadShare) && ' (' + coverWords(r.hrReadShare) + ')')) +
      ' · ' +
      durTxt(r.durSec) +
      '<br>' +
      pv(r.analyzablePct, '%') +
      ' analyzable';
  }

  function updateScopeReadout(view, fs, N) {
    const s0 = view.start / fs,
      s1 = (view.start + view.span) / fs,
      span = view.span / fs;
    const fmt = (s) => {
      const m = Math.floor(s / 60),
        sec = s % 60;
      return (m > 0 ? m + 'm ' : '') + sec.toFixed(span < 8 ? 2 : 0) + 's';
    };
    const win = `${fmt(s0)} – ${fmt(s1)}`;
    /* The clock time of the two ends. An assumed rate gives none. The count beside it is signal time:
       after a dropout it is less than the time since the start. */
    const at = SCOPE.fsSource === 'assumed' ? [] : [view.start, view.start + view.span].map((n) => UI.scopeClock(SCOPE, n, span < 8));
    $('scopeReadout').innerHTML =
      `<span>window <b>${at[0] && at[1] ? at.join(' – ') + '</b> · ' + win + ' of signal' : win + '</b>'}</span><span>span ${span < 60 ? span.toFixed(span < 8 ? 2 : 0) + ' s' : (span / 60).toFixed(1) + ' min'}</span><span>${(N / fs / 3600).toFixed(2)} h of signal</span>`;
  }

  /* ∅ A GRADE OVER AN ABSENCE IS A FABRICATED JUDGEMENT. `null >= ok` and `null >= warn` are both
     false, so every refused metric used to grade `bad` — the worst band, over a number no one
     measured. The PulseDex road took the same correction (suite group "∅ clock seam — the app road
     and its three surfaces take the same refusal", which states that `null >= 50` "graded absence
     RED rather than neutral"). A refusal is `neutral`, and the value cell prints an em dash.
     A real 0 still grades, because 0 is a legal value for every metric this helper reads. */
  const sc = (v, ok, warn) => (v == null || !isFinite(v) ? 'neutral' : v >= ok ? 'ok' : v >= warn ? 'warn' : 'bad');
  /* A cardiac interval inside its range gets no green: one lead cannot say that the interval is healthy. */
  /* The word of a grade says where the value stands against the reference of its row, and nothing about the person. */
  const STATUS = { ok: 'in range', warn: 'outside the range', bad: 'far outside the range' };
  /* A count of 0 does not show that none occurred, so it takes no grade. */
  const zeroPlain = (n, sev) => (n === 0 ? 'neutral' : sev);
  /** The message of the length class, without the word that CVHR does not measure. The export keeps its text. */
  const tierText = (r) => String(r.tierMsg == null ? '' : r.tierMsg).replace('CVHR/apnea', 'CVHR');
  const noGreen = (sev) => (sev === 'ok' ? 'neutral' : sev);
  /* The value half of the same rule: a refusal prints an em dash, never `null%`, and never a number
     this node did not measure. `buildNN` publishes a null `coveragePct` and a null `analyzablePct`
     when the beat series spans no time, so every surface that printed them by concatenation read
     `null%` and graded the absence against a threshold. */
  const pv = (v, u) => (v == null || !isFinite(v) ? '—' : v + (u || ''));
  /* The same for a count of beats, with a thousands separator. */
  const pvN = (v) => (Number.isFinite(v) ? v.toLocaleString('en-US') : '—');
  /* §∅ — `analyze` returns `durSec: null` when the beat series spans no time. `null >= 3600` is
     false and `(null / 60).toFixed(0)` is "0", so the bare ternary printed "0 min" over it. */
  const durTxt = (sec) => (sec == null || !isFinite(sec) ? 'an unmeasured duration' : sec >= 3600 ? (sec / 3600).toFixed(1) + ' h' : (sec / 60).toFixed(0) + ' min');
  /* …and the same two halves where LOWER is better. The correction rate repeated this ternary at
     three surfaces with no refusal arm, so a null correction rate graded `bad` and printed `null%`. */
  const scLo = (v, ok, warn) => (v == null || !isFinite(v) ? 'neutral' : v < ok ? 'ok' : v < warn ? 'warn' : 'bad');
  /* ∅ `null < 35` is true, so a refused heart rate graded `bad`. A refusal is `neutral`. */
  const hrStat = (v) => (v == null || !isFinite(v) ? 'neutral' : v < 35 ? 'bad' : v <= 80 ? 'ok' : v <= 95 ? 'warn' : 'bad');
  /* ∅ THE REASON TRAVELS WITH THE DASH. `analyze` refuses the whole HRV family when the beat series
     spans no time, and it names the cause in `hrvAbsentReason`. A tile or a table row that prints an
     em dash for one of those figures prints that name beside it, in place of its normal sub-line. */
  /* ∅ 239 S2 (unit EZ-1), and F2 (Tern batch 255) — THREE REASONS REFUSE THE INTERVAL FAMILY AND
     NOT THE SPECTRUM. The night intervals drop the beats of a blanking run; the transform reads
     its own windows and names its own refusal, a clock seam included (`bandsAbsentReason`).
     So a spectral row takes the family reason for every cause except those three. `zero-span` and `no-interval-series` still cover the bands too. */
  const SPEC_ROWS = new Set('Total power|HF power|LF power|VLF power|LF/HF|HF nu|LF nu'.split('|'));
  const FAMILY_ONLY = new Set(['blanking-span', 'clock-seam', 'blanking-span-and-clock-seam']);
  const hrvFamilyWhy = (r, label) => (r.hrvAbsentReason && !(FAMILY_ONLY.has(r.hrvAbsentReason) && SPEC_ROWS.has(label)) ? r.hrvAbsentReason : null);
  /* One rMSSD grade for the page: `ECGProfile.rmssdGrade` gives a class, or the reason for no class.
     A page without the profile module has no reference, so it has no colour either. */
  const rmGrade = (r, v) =>
    window.ECGProfile && window.ECGProfile.rmssdGrade ? window.ECGProfile.rmssdGrade(v, r) : { value: v == null ? null : v, cls: 'neutral', tier: 'Not graded · no age reference' };
  const hrvWhy = (r, v, sub, label) =>
    (v == null || !isFinite(v)) && hrvFamilyWhy(r, label)
      ? 'unmeasured · ' + hrvFamilyWhy(r, label)
      : (v == null || !isFinite(v)) && SPEC_ROWS.has(label) && r.bandsAbsentReason
        ? r.bandsAbsentReason
        : sub;

  /* An absent surges index states its cause at each place that shows it. The words are those of the sleep card. */
  /** The part of the recording behind the whole-record mean, in words. Empty when no second is unread. */
  const coverWords = (share) => (window.ECGNight && window.ECGNight.cover ? window.ECGNight.cover(share) : '');
  const recRateSub = (r) => (r.hr == null && r.hrReason ? ' · unmeasured · ' + codeWords(r.hrReason) : coverWords(r.hrReadShare) && ' · ' + coverWords(r.hrReadShare));
  const codeWords = (code) => (window.ECGNight ? window.ECGNight.why(code) : String(code).replace(/</g, '&lt;'));
  const cvhrWhy = (r, sub) => {
    if (r.cvhr && Number.isFinite(r.cvhr.index) && r.longRec) return sub;
    if (!r.longRec) return 'unmeasured · the recording is too short for the surge search';
    const code = (r.cvhr && r.cvhr.reason) || 'the analysis stated no reason';
    return 'unmeasured · ' + codeWords(code);
  };

  function renderContext(r) {
    const tierColor = { insufficient: 'bad', 'ultra-short': 'warn', short: 'ok', overnight: 'ok' }[r.tier] || 'neutral';
    let notes = '';
    if (r.ambulatory)
      notes =
        '<div class="ctx-note"><b>Ambulatory / awake-active</b> — ' +
        r.modeWhy.replace('ambulatory: ', '').replace(' — overnight veto', '') +
        '. <b>Sleep staging and the CVHR screen are off</b>, because movement makes them invalid. Heart rate, HRV and gait still compute.</div>';
    else if (r.tier === 'ultra-short')
      notes = '<div class="ctx-note">⚠ Ultra-short recording: SDNN, LF, VLF and LF:HF need ≥5 min and are withheld or flagged. rMSSD, pNN50, SD1 and HF stay valid.</div>';
    else if (r.tier === 'overnight') notes = '<div class="ctx-note">The values are medians of 5-min epochs. CVHR and sleep staging need this length and are on.</div>';
    else if (r.tier === 'short') notes = '<div class="ctx-note">A standard 5-min window: all short-term HRV is valid (Task Force 1996). VLF, DFA α1, CVHR and staging need ≥90 min.</div>';
    const rhythm = UI.rhythmNote(r.morph && r.morph.af ? r.morph.af.verdict : null);
    if (rhythm) notes += `<div class="ctx-note">${rhythm}</div>`;
    const modeName = r.modeLabel || { insufficient: 'Insufficient', ['ultra-short']: 'Ultra-short', short: '5-min standard', overnight: 'Overnight' }[r.tier];
    $('ctxBanner').innerHTML = `<div class="ctx-main">
      <div><div class="ctx-mode">${modeName.replace(/^[^A-Za-z0-9]+/, '')}</div>
      <div class="ctx-why">${r.durMin != null ? r.durMin + ' min' : 'duration unmeasured'}${_fileSpanWhy(r)} · ${r.nBeats.toLocaleString()} beats · ${_fsReadable(r.fs)} Hz${_rateSrcWhy(r)} · ${r.epochs.length} × 5-min epochs</div></div>
      <div class="ctx-conf ${r.ambulatory ? 'warn' : tierColor}">${r.ambulatory ? 'Ambulatory — sleep/apnea suppressed' : tierText(r)}</div>
    </div>${notes}`;
    $('ctxBanner').style.display = 'flex';
  }

  /* One limit for the tile, the coupling card and the table row: the 1.05 that the row prints. */
  const rsaSev = (v) => (Number.isFinite(v) && v >= 1.05 ? 'ok' : 'neutral');

  /* A record that doubts its own beats grades nothing that rests on them. The value stays. The tiles
     of the signal (analyzable, correction, coverage) and of the rhythm keep their grade. */
  const HRV_TILE = /^(Rest HR|VO₂max|HRV Stability|Mean HR|rMSSD|SDNN|DFA|RSA|CR Coupling)/;
  function ungradeHrvRows(r, rows) {
    if (!r.hrvLowConfidence) return rows;
    let sec = '';
    return rows.map((row) => {
      if (/^— /.test(row[0])) sec = row[0];
      return /^— (Personalised|Cardiac|Cardiorespiratory|Dynamic HRV)/.test(sec) ? [...row.slice(0, 4), 'neutral', ...row.slice(5)] : row;
    });
  }

  /* The class of the stability trend, for the tile, the pill and the table row. The class is a grade in
     words, and one of them names a glycemic risk, so a record that doubts its own beats prints none
     (Tern #21070). The slopes, the arrow and the series stay. The export keeps `classification`,
     because it carries the low-confidence mark too. `surge` is the verdict on the surge density, for
     the card note and its table row, under the same rule (Tern #21181). */
  function stabilityWords(r) {
    const hs = r.hrvStab || {},
      none = 'Not graded · low confidence';
    if (r.hrvLowConfidence) return { tile: 'per hour · low confidence', text: none, surge: none };
    return {
      tile: hs.severity === 'good' ? 'per hour · falling' : hs.severity === 'bad' ? 'per hour · rising' : 'per hour · flat',
      text: hs.severity === 'good' ? 'Falling through the night' : hs.severity === 'bad' ? 'Rising through the night' : 'No clear trend',
      surge: r.surgeEsc ? r.surgeEsc.label : null
    };
  }

  /* The source of the resting HR in words, from `rhrBasis` of `ECGProfile.personalize`. The tile, the
     VO₂max tile and the table row print it. */
  function restSource(r) {
    if (r.rhrBasis === 'detected') return 'a rate from an earlier recording' + (r.rhrHoldReason ? ' · this one: ' + r.rhrHoldReason : '');
    if (r.rhrBasis === 'floor-held') return 'HR floor plus 8, not a resting rate · ' + r.rhrHoldReason;
    if (r.rhrBasis === 'session-mean') return 'session mean, not a resting rate · ' + r.rhrHoldReason;
    if (r.rhrBasis === 'profile') return 'entered in the profile';
    if (r.rhrBasis !== 'record') return 'no heart rate' + (r.rhrHoldReason ? ' · ' + r.rhrHoldReason : '');
    return r.hrFloor != null ? 'nocturnal floor + 8 (awake est)' : 'mean HR of the record';
  }
  /* True when this recording gave the rate, or the user entered it. */
  function restOwn(r) {
    return r.rhrBasis === 'record' || r.rhrBasis === 'profile';
  }

  function renderKPI(r) {
    /* ANS Age KPI tile REMOVED 2026-06-23 (BADGE-COVERAGE-AUDIT-FOLLOWUPS R9, external-review WP-A):
     discredited population-regression-as-age, already nulled in the node-export + deleted from the
     other nodes (OxyDex 2026-06-21, PulseDex R1). ECGDex UI had missed the removal. Do not reinstate. */
    const personalized = [
      {
        l: 'Rest HR',
        v: r.rhrEff ? r.rhrEff + ' bpm' : '—',
        /* Over an age nobody entered the prior is a default, not this person's norm (§∅, residue
           2026-11-16-the-profile-card-grades-against-a-prior-only-the-export-discloses). `ageEntered`
           comes from `ECGProfile.personalize` and is the export's own `_ent` predicate. */
        sub: restOwn(r) && r.ageEntered && r.expRHR ? 'app estimate ~' + r.expRHR + ' bpm' : restSource(r),
        /* NO COLOUR FROM THE AGE ESTIMATE (Tern #25230 section 2). `expectedRHR` is a line of the app with no
           source, and it rises with age. The median of the CDC report NHSR 41 does not. */
        s: 'neutral'
      },
      {
        l: 'VO₂max Est',
        v: r.vo2Personal && r.vo2adj != null ? r.vo2adj : '—',
        sub: r.vo2Personal
          ? 'ml/kg/min · HR-ratio' + (r.vo2adj == null || restOwn(r) ? '' : ' · rest = ' + restSource(r)) + (r.hrmaxRejectReason ? ' · your HRmax is not used: ' + r.hrmaxRejectReason : '')
          : r.vo2Ask || 'enter your age or HRmax',
        // No colour: a limit for VO₂max depends on age and sex, and the old limits 45 and 38 had no source.
        s: 'neutral'
      }
    ];
    /* 'Apnea Risk' + 'Est. AHI' KPIs RETIRED 2026-07-31 (ECGDEX-CARDIOPULMONARY-COUPLING §10): both
       were the CVHR index under AHI's name (r = −0.151 against device AHI). The index has ONE tile,
       'CVHR Index' below, neutral, because no validated cut-point exists. */
    if (r.morph) {
      personalized.push({
        l: 'Ectopy',
        /* ∅ a null burden printed `null%` and graded `ok`, because `null < 0.5` is true. Each count
           is null over zero assessed beats, and `null + null` reads 0, so the sum asks first. */
        v: r.morph.nPVC == null || r.morph.nPAC == null ? '—' : r.morph.nPVC + r.morph.nPAC,
        sub: pv(r.morph.ectopyBurden, '%') + ' · ' + pv(r.morph.nPVC) + ' PVC, ' + pv(r.morph.nPAC) + ' PAC',
        s: scLo(r.morph.ectopyBurden, 0.5, 3)
      });
      const qtc = r.morph.delin.valid ? r.morph.delin.qtcBazett : null;
      const qtcLim = UI.qtcLimits(r.profile);
      personalized.push({
        l: 'QTc',
        v: qtc == null ? '—' : qtc + ' ms',
        sub: qtc == null ? (qtWhy(r.morph.delin) ? 'withheld: ' + qtWhy(r.morph.delin) : 'withheld') : 'Bazett' + (UI.qtcShortNote(qtc) ? ' · short' : ''),
        s: noGreen(UI.qtcSev(qtc, qtcLim.warn, qtcLim.bad))
      });
      /* §∅ — an insufficient screen has no share, so the tile names the reason in place of one. */
      const af = UI.afView(r.morph.af);
      personalized.push({ l: 'AF Screen', v: af.tile, sub: af.share + af.sub, s: af.sev });
    }
    if (r.hrvStab) {
      const hs = r.hrvStab;
      personalized.push({
        l: 'HRV Stability',
        v: (hs.sigma_lnRMSSD_slope > 0 ? '+' : '') + hs.sigma_lnRMSSD_slope,
        sub: stabilityWords(r).tile,
        s: hs.severity
      });
    }
    /* ∅ S1 (Tern batch 156) — "(med)" IS A CLAIM ABOUT THE BASIS, SO IT READS THE BASIS. These
       labels keyed on `r.longRec`, which is a duration test, while the per-epoch medians are
       published only when at least three epochs survived. A long record whose epochs nearly all
       refused therefore printed the whole-record value under a label naming a median of 5-min
       epochs. `analyze` now states the basis it used, and when a long record fell back, the
       sub-line says so and gives the number of epochs that scored. */
    const _epMed = r.dispBasis === 'epoch-median';
    /* The count is the DSP's own `epochs.length`, so an absent count is a path fault, not a
       short night. It says so rather than printing a 0 nobody counted (§∅). */
    const _nEpScored = r.dispEpochsScored;
    const _epWord = _nEpScored == null ? 'epochs scored not counted' : _nEpScored + ' epoch' + (_nEpScored === 1 ? '' : 's') + ' scored';
    const _basisSub = r.longRec && !_epMed ? 'whole record · ' + _epWord + ' · ' : '';
    /* ∅ F2 (Tern batch 148) — A MEDIAN NAMES THE POPULATION IT RAN OVER. The Mean HR tile read
       `bpm · median`, and nothing on the card counted the windows the engine refused: a 100 min night
       with one dead 5 min window printed the median of 19 windows and said nothing about the
       twentieth. The count is a COVERAGE annotation under the owner ruling of 2026-09-17, because the
       value still rests on windows that were measured. A result that carries no refusal list states
       that, rather than letting a missing array read as a complete census. */
    const _nEpRefused = Array.isArray(r.epochsRefused) ? r.epochsRefused.length : null;
    /* A scored window can have no rate (`hrReason`), and it does not count in this median. */
    const _nHrAbsent = (r.epochs || []).filter((e) => e && e.hrReason).length;
    const _hrSub = !_epMed
      ? 'whole record' + recRateSub(r)
      : _nEpScored == null || _nEpRefused == null
        ? 'median · windows not counted'
        : 'median of ' + (_nEpScored - _nHrAbsent) + ' of ' + (_nEpScored + _nEpRefused) + ' windows';
    const _rmTile = rmGrade(r, r.dispRm);
    const items = personalized.concat([
      /* ∅ EVERY VALUE BELOW GOES THROUGH `pv` (Tern batch 68, rows A2 and A5). The tiles concatenated
         the raw field, so a refusal printed `nullms` or the word `null`, and a ladder with no null
         arm graded it `bad`. A tile of the HRV family carries its raw value in `hv`, and the grid prints the refusal's
         name as that tile's sub-line when `analyze` named one. */
      {
        l: 'Mean HR',
        v: pv(r.dispHr, ' bpm'),
        hv: r.dispHr,
        sub: Number.isFinite(r.dispHr) ? _hrSub : 'unmeasured · ' + (r.dispHrReason ? codeWords(r.dispHrReason) : 'the analysis stated no reason'),
        s: hrStat(r.dispHr)
      },
      {
        l: 'rMSSD' + (_epMed ? ' (med)' : ''),
        v: pv(r.dispRm, ' ms'),
        hv: r.dispRm,
        sub: _basisSub + _rmTile.tier,
        s: _rmTile.cls
      },
      {
        l: 'SDNN' + (_epMed ? ' (med)' : ''),
        v: pv(r.dispSd, ' ms'),
        hv: r.dispSd,
        sub: r.tier === 'ultra-short' ? 'needs ≥5min' : _basisSub + 'spread of the intervals',
        s: 'neutral'
      },
      {
        l: '% Analyzable',
        v: pv(r.analyzablePct, '%'),
        sub:
          r.coveragePct == null
            ? r.coveragePctReason || 'beat coverage unmeasured'
            : r.coveragePct < 99
              ? r.coveragePct + '% covered · ' + pv(r.cleanBeatPct, '%') + ' clean'
              : r.cleanBeatPct == null
                ? 'covered · beat quality unmeasured'
                : r.cleanBeatPct < 90
                  ? 'covered · ' + r.cleanBeatPct + '% of beats clean'
                  : 'night usable',
        s: sc(r.analyzablePct, 90, 75)
      },
      /* ⚠ The tile fires on `lowCoverage`, which now reads either divisor, so the sub-line names the
         one that fell short. A file-edge shortfall leaves `gapMin` 0 and `nGaps` 0: the minutes are
         real and no interval exists to count them. */
      ...(r.lowCoverage
        ? [
            {
              l: 'Coverage',
              /* The value and its line read ONE divisor: the one that fell short. */
              v: pv(r.coveragePct != null && r.coveragePct < 80 ? r.coveragePct : r.fileCoveragePct, '%'),
              sub:
                r.coveragePct != null && r.coveragePct < 80
                  ? r.gapMin + ' min off-body · ' + r.nGaps + ' gap' + (r.nGaps === 1 ? '' : 's')
                  : r.uncoveredEdgeMin + ' min of a ' + _fileWord(r) + ' carry no beat',
              s: 'bad'
            }
          ]
        : []),
      { l: 'Correction', v: pv(r.correctionRate, '%'), sub: 'of all found intervals', s: scLo(r.correctionRate, 3, 8) },
      {
        l: 'CVHR Index',
        v: r.longRec && !r.ambulatory && r.cvhr ? pv(r.cvhr.index) : '—',
        /* §10 retirement, second copy (residue 2026-11-08-ecgdex-cvhr-keeps-ahi-cut-points-in-two-render-copies):
           no validated cut-point exists for a CVHR index (r = −0.151 against device AHI), so the tile is
           neutral and names no apnea. The <5 / <15 ladder was AHI's. */
        sub: r.ambulatory ? 'suppressed · ambulatory' : cvhrWhy(r, r.profile && r.profile.cpap ? 'surges/h · on CPAP' : 'surges/h · not an apnea count'),
        s: 'neutral'
      },
      { l: 'DFA α1', v: r.dfa1 == null ? '—' : r.dfa1, sub: 'usual 0.9–1.2', s: r.dfa1 == null ? 'neutral' : r.dfa1 >= 0.9 && r.dfa1 <= 1.2 ? 'ok' : r.dfa1 < 0.75 || r.dfa1 > 1.5 ? 'bad' : 'warn' },
      { l: 'Resp Rate', v: r.respRate || '—', sub: 'per minute · from the ECG', s: 'neutral' },
      ...(r.crc
        ? [
            {
              l: 'RSA Efficiency',
              v: pv(r.crc.rsaEfficiencyRatio),
              sub: r.crc.rsaEfficiencyRatio == null ? 'insp:exp HR · not computable' : 'insp:exp HR',
              s: rsaSev(r.crc.rsaEfficiencyRatio)
            },
            /* ∅ a null PLV printed the word `null` in `bad`; the card and the table answer "no estimate" */
            { l: 'CR Coupling', v: pv(r.crc.crcPLV), sub: r.crc.crcPLV == null ? 'PLV · no estimate' : 'PLV · ' + (r.crc.crcLink ? 'link ' + r.crc.crcLink : 'no chance level'), s: 'neutral' }
          ]
        : []),
      { l: 'LF/HF', v: pv(r.lfhf), hv: r.lfhf, sub: 'usual 0.5–2.0', s: 'neutral' },
      { l: 'Mean SQI', v: pv(r.meanSQI), sub: 'scale 0 to 1', s: sc(r.meanSQI, 0.7, 0.5) }
    ]);
    $('kpiGrid').innerHTML = items
      .map((k) => (r.hrvLowConfidence && HRV_TILE.test(k.l) ? { ...k, s: 'neutral' } : k))
      .map(
        (k) => `<div class="kpi ${k.s}">
    <div class="kpi-label">${evBadge(k.l)}${k.l}</div><div class="kpi-val ${k.s}">${k.v}</div><div class="kpi-sub">${'hv' in k ? hrvWhy(r, k.hv, k.sub, k.l) : k.sub}</div></div>`
      )
      .join('');
    $('kpiGrid').classList.add('show');
    $('slKPI').style.display = 'flex';
  }

  /* ⚠ `lowCoverage` NOW FIRES FROM EITHER DIVISOR (`ecgdex-dsp.js:3848`), so one sentence keyed on
     the beat span printed "beats span 20 min but only 20 min is covered" on a file whose first 40 min
     carried no beat — a true sentence about the wrong shortfall. Each divisor states its own, and a
     record that trips both states both. */
  function _covShortfall(r) {
    const bits = [];
    if (r.coveragePct != null && r.coveragePct < 80 && r.spanMin != null)
      bits.push(`beats span ${r.spanMin} min but only ${r.activeMin} min is continuously covered — ${r.gapMin} min of off-body / dropout across ${r.nGaps} gap${r.nGaps === 1 ? '' : 's'}.`);
    if (r.fileCoveragePct != null && r.fileCoveragePct < 80 && r.fileSpanMin != null)
      bits.push(
        `the file runs ${r.fileSpanMin} min${_cutWord(r)} and ${r.activeMin} min of it carries beats (${r.fileCoveragePct}%) — ${r.uncoveredEdgeMin} min at the edges produced no interval at all, so no gap counter saw them.`
      );
    return bits.length ? bits.join(' ') : 'coverage fell below its cut.';
  }

  function renderQuality(r) {
    $('qualityCard').innerHTML = `
    <div class="q-grid">
      <div class="q-stat">${evBadge('Analyzable')}<div class="q-val ${sc(r.analyzablePct, 90, 75)}">${pv(r.analyzablePct, '%')}</div><div class="q-lbl">Analyzable</div><div class="q-sub">clean-beat × coverage</div></div>
      <div class="q-stat">${evBadge('Beat coverage')}<div class="q-val ${sc(r.coveragePct, 90, 75)}">${pv(r.coveragePct, '%')}</div><div class="q-lbl">Beat coverage</div><div class="q-sub">${r.spanMin == null ? pv(r.activeMin, ' min') + ' covered · span unmeasured' : pv(r.activeMin) + ' of ' + r.spanMin + ' min beat span'}${r.fileSpanMin != null && r.uncoveredEdgeMin != null && r.uncoveredEdgeMin >= 1 ? ` · ${_fileWord(r)}, ${r.uncoveredEdgeMin} min with no beat` : ''}${r.nGaps ? ` · ${r.nGaps} gap${r.nGaps === 1 ? '' : 's'}` : ''}</div></div>
      <div class="q-stat">${evBadge('Correction rate')}<div class="q-val ${scLo(r.correctionRate, 3, 8)}">${pv(r.correctionRate, '%')}</div><div class="q-lbl" title="The interval filter's own count of corrected intervals that looked ectopic (a jump from the local median). The Ectopy card counts beats the N / PVC / PAC classifier labelled, so the two counts measure different things and are not expected to agree.">Correction rate</div><div class="q-sub">${r.nCorrected.toLocaleString()} replaced, as a share of all found intervals${r.nEctopyCorrected ? ' · ' + r.nEctopyCorrected + ' interval-filter ectopy' : ''}${UI.correctionCause(r) ? '<br>' + UI.correctionCause(r) : ''}</div></div>
      <div class="q-stat">${evBadge('Mean SQI')}<div class="q-val ${sc(r.meanSQI, 0.7, 0.5)}">${pv(r.meanSQI)}</div><div class="q-lbl">Mean SQI</div><div class="q-sub">mean score of all beats</div></div>
    </div>
    ${r.lowCoverage ? `<div class="q-note" style="color:var(--amber);border:1px solid rgba(255,184,77,.25);background:rgba(255,184,77,.06);border-radius:8px;padding:10px 12px;margin-bottom:10px">⚠ <b>Low coverage:</b> ${_covShortfall(r)} All metrics describe the usable signal only; duration and tier use active time, not the raw span.</div>` : ''}
    <div class="q-note">Each beat gets a quality score (SQI) from 0 to 1. Greyed spans on the waveform are excluded. <details class="how"><summary>Details</summary>The score reads five things: kurtosis (kSQI), the agreement of two detectors within ±50 ms (bSQI), RR plausibility (300–2000 ms), flat or railed signal, and the amplitude range. Coverage is the time with beats ÷ the raw span. The score is the <b>conf</b> of every Ganglior event. Motion does not enter it.</details></div>`;
    /* SIGNAL-QUALITY-TABLE-2026-11-14 §6 (boxes 6, 7, 8) — the per-channel table and the three
       drift series, ABOVE this section's first result card. The owner's direction put the table in
       this existing section rather than above the first result card of the page (agent board entry
       6514), and the brief's box text moved with this diff. */
    var _sq = _sqObject(r);
    _sqSet('sqTableCard', UI.sqTable(_sq.sq, _sq.why));
    _sqSet('sqDriftCard', UI.sqDriftPanels(r.driftProfile || null, r.hostAxis || null));
    UI.foldLong($('sqTableCard'));
    UI.foldLong($('sqDriftCard'));
    $('qualitySection').style.display = 'block';
    _renderTrustLine(r);
  }

  /* THE TRUST LINE UNDER KEY METRICS. Signal Quality now sits below the result sections, which is
     the right reading order and the wrong place to first learn that a night was barely measured.
     These three numbers are the ones that decide whether the panels above mean anything, and the
     link goes to the section that shows the work.
     Each number carries its own badge, never the caption (§🎫, owner 2026-08-16), and an absent
     number prints an em dash with the node's own reason rather than a zero (§∅). Nothing here is
     recomputed: all three fields are the same ones `qualityCard` draws one card below. */
  function _renderTrustLine(r) {
    const el = $('kpiQuality');
    if (!el) return;
    const cov = r.coveragePct != null && isFinite(r.coveragePct) ? r.coveragePct : null;
    const sqi = r.meanSQI != null && isFinite(r.meanSQI) ? r.meanSQI : null;
    const anz = r.analyzablePct != null && isFinite(r.analyzablePct) ? r.analyzablePct : null;
    const cls = (v, ok, warn) => (v == null ? '' : v >= ok ? 'ok' : v >= warn ? 'warn' : 'bad');
    const item = (badge, val, lbl) =>
      `<span class="tl-i" style="display:inline-flex;gap:6px;align-items:baseline">${evBadge(badge)}<b style="font-family:IBM Plex Mono,monospace;color:var(--text)">${val}</b><span style="color:var(--text3)">${lbl}</span></span>`;
    _sqSet(
      'kpiQuality',
      `<div class="trust-line" style="display:flex;flex-wrap:wrap;gap:7px 18px;align-items:baseline;margin:-2px 0 18px;padding:10px 14px;border:1px solid var(--border);border-radius:8px;font-size:11.5px;line-height:1.5">` +
        `<span style="font-size:9.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--text3)">How well was it measured</span>` +
        item('Mean SQI', sqi == null ? '—' : sqi, 'mean SQI') +
        item('Beat coverage', cov == null ? '—' : cov + '%', 'beat coverage') +
        item('Analyzable', anz == null ? '—' : anz + '%', 'analyzable') +
        `<a href="#qualitySection" style="color:var(--text3);text-decoration:none;border-bottom:1px solid var(--border)">Signal Quality →</a>` +
        `</div>`
    );
    el.style.display = 'block';
    const v = el.querySelectorAll('.tl-i b');
    const k = [cls(sqi, 0.7, 0.5), cls(cov, 90, 75), cls(anz, 90, 75)];
    for (let i = 0; i < v.length && i < k.length; i++) if (k[i]) v[i].className = k[i];
  }

  /* THE TWO BAND HEADINGS THAT HAVE NO SECTION WRAPPER. Seven result cards used to sit loose in the
     page with no heading over them — four dynamics cards after the morphology grid, and the three
     device cross-checks. Each card owns its own `display`, decided by its own renderer, so the
     heading cannot be gated on a result of its own: it is shown when at least one of the cards
     under it is visible, and stays hidden otherwise, so no band ever shows an empty title. */
  function _syncBandTitles() {
    const band = (titleId, cardIds) => {
      const t = $(titleId);
      if (!t) return;
      const anyVisible = cardIds.some((id) => {
        const c = $(id);
        return !!c && c.style.display !== 'none';
      });
      t.style.display = anyVisible ? 'block' : 'none';
    };
    band('slDyn', ['cvhrCard', 'crcCard', 'hypnoCard', 'stabilityCard']);
    band('slXchk', ['valCard', 'hrCard', 'accCard']);
  }

  /* THE TABLE'S OBJECT, READ ONCE PER RENDER — and never built a second time.
     `ecgSignalQuality` is called in exactly one place, inside `ecgBuildNodeExport`, and `ECGDSP`
     does not publish it. So the page reads the published surface, `buildNodeExport`, exactly as
     `eegdex-app.js` and `motiondex-app.js` already do. The page and the exported bytes are then ONE
     measurement read twice, instead of two producers that can drift apart.
     `ecgBuildNodeExport` assigns no field on its argument (measured: zero `r.<name> =` statements in
     its body), so this call changes nothing the rest of the render reads.
     A REVIEW-MODE RESULT IS AN INGESTED EXPORT and already carries the object; rebuilding it there
     would compute over a view rather than over a recording.
     EVERY FAILURE HERE IS NAMED, never swallowed: EXPORT-PATH-UNREACHABLE-2026-08-01 is the brief
     about an export path that broke in five nodes while every gate stayed green, because nothing
     surfaced the breakage. A thrown export now prints its own message in the card. */
  function _sqObject(r) {
    if (r && r.signalQuality) return { sq: r.signalQuality, why: null };
    /* The worker built it with this same call, on this same result. ONE read: a companion that loads
       later changes the result, and the next draw must build the table again. */
    const ready = r ? _sqReady.get(r) : null;
    if (ready) {
      _sqReady.delete(r);
      return { sq: ready, why: null };
    }
    if (!(window.ECGDSP && typeof ECGDSP.buildNodeExport === 'function')) return { sq: null, why: 'this build publishes no ECGDSP.buildNodeExport, so the table has no object to read' };
    try {
      /* `rich: true` IS LOAD-BEARING. `out.signalQuality` sits inside the `if (opts.rich)` branch of
         ecgdex-dsp.js, so a call without it returns an export with no table in it and this card
         prints an absence that the node did not have. This call is LOCAL to the card: the app's own
         exportGanglior() still calls buildNodeExport WITHOUT opts.rich, so the Ganglior stream the
         user downloads does not move a byte. */
      const ex = ECGDSP.buildNodeExport(r, { kernel: window.DexKernel || null, rich: true });
      if (ex && ex.signalQuality) return { sq: ex.signalQuality, why: null };
      return { sq: null, why: 'the rich node export built with no signalQuality object inside it' };
    } catch (e) {
      return { sq: null, why: 'the node export threw while this card was built: ' + ((e && e.message) || String(e)) };
    }
  }

  /* The one sink for both cards. Every string the two builders interpolate is a repo constant or a
     formatted number, and the only raw markup is `evBadge()` output — the reason this statement
     carries an entry in the xss-sink-gate ALLOW table. */
  function _sqSet(id, html) {
    const el = $(id);
    if (el) el.innerHTML = html;
  }

  function _chartCardBadge(bodyId, label) {
    if (typeof evBadge !== 'function') return;
    const b = document.getElementById(bodyId);
    if (!b) return;
    const card = b.closest('.card,.section-card');
    if (!card) return;
    const h = card.querySelector('.card-h,.section-card-title');
    if (!h || h.querySelector('.ev')) return;
    const disc = evBadge(label);
    if (disc) h.insertAdjacentHTML('afterbegin', disc + ' ');
  }

  function renderCharts(r) {
    // tachogram (downsample NN for display)
    const tach = UI.tachoPoints(r.nn, r.tt, 1600, r.nnSpansGap);
    $('tachoBody').innerHTML = UI.lineChart(tach, UI.COLORS.teal, {
      W: 680,
      H: 262,
      label: 'Time between normal beats through the recording',
      med: r.medianRR,
      xfmt: (x) => x.toFixed(0) + 'm',
      yfmt: (y) => y.toFixed(0) + ' ms'
    });
    // poincaré — plot the exact array SD1/SD2 were computed from (ellipse matches cloud)
    /* ∅ — THE SAME LINE AS PpgDex's, WITH A HARDER FAILURE: `r.ellArea.toLocaleString()` THROWS.
       ecgdex-dsp.js nulls sd1sd2 and ellArea together whenever either axis is absent (its own comment
       there calls the `|| 1` denominator a fabrication), so a refused pair reached this line as null,
       and the unguarded `.toLocaleString()` raises a TypeError inside renderCharts — every chart
       after it then stays unrendered. SD1, SD2 and the ratio printed "null ms" beside it. Twin of row
       2026-11-08-ppgdex-poincare-line-prints-null-and-an-absent-area-as-zero. */
    const pcDash = '<span class="dim">—</span>';
    const pcOk = (v) => v != null && isFinite(v);
    const pcv = (v) => (pcOk(v) ? `<b>${v}</b>` : pcDash);
    const pcArea = r.ellArea == null || !isFinite(r.ellArea) ? pcDash : `<b>${r.ellArea.toLocaleString()}</b>`;
    const pcNN = r.poincareNN || r.nn || [];
    $('poincareBody').innerHTML = UI.poincare(r.poincareNN || r.nn, r.sd1, r.sd2, r.poincareSplice);
    $('poincareStats').innerHTML =
      `SD1 ${pcv(r.sd1)} ms · SD2 ${pcv(r.sd2)} ms · SD1/SD2 ${pcv(r.sd1sd2)} · area ${pcArea} ms²` +
      (pcOk(r.sd1) && pcOk(r.sd2) ? '' : ` <span class="dim">· no Poincaré pair${pcNN.length < 3 ? ` — ${pcNN.length} RR interval${pcNN.length === 1 ? '' : 's'}` : ''}</span>`) +
      (r.poincareRep ? ` <span class="pc-basis">representative 5-min window</span>` : '');
    // rMSSD trend (epochs)
    if (r.epochs.length >= 3) {
      /* ∅ S4 (Tern batch 156) — the series comes from `ECGUI.epochSeries`, which merges the refused
         windows in as null points so the line breaks where the evidence does. The app keeps no
         second copy of that merge. The caption names the refusals, because a gap that no sentence
         explains is read as a drawing fault. */
      const _ser = UI.epochSeries(r.epochs, r.epochsRefused);
      const rmPts = _ser.rm;
      const hrPts = _ser.hr;
      const _refNote = _ser.refused
        ? ` · ${_ser.refused} refused (${Object.keys(_ser.byReason)
            .sort()
            .map((k) => `${k} ${_ser.byReason[k]}`)
            .join(', ')})`
        : '';
      /* The rate has two causes of its own, beside the refused windows: no rate, and a rate from a part of the seconds. */
      const _noHr = Object.keys(_ser.hrAbsent)
        .sort()
        .map((k) => `no rate in ${_ser.hrAbsent[k]} window${_ser.hrAbsent[k] === 1 ? '' : 's'}: ${codeWords(k)}`);
      const _hrNote = _noHr.length ? ' · ' + _noHr.join(' · ') : '';
      const _hrPart = _ser.hrPart.length
        ? `<details class="how"><summary>${_ser.hrPart.length} window${_ser.hrPart.length === 1 ? '' : 's'} with a rate from a part of the seconds</summary><p>The rate leaves out beats near a second where most beats are replaced or removed. Start of each window, and the seconds behind its rate: ${_ser.hrPart.map((p) => `${nightX(r, (x) => (x / 60).toFixed(1) + 'h')(p.x)}: ${p.sec} s`).join(' · ')}.</p></details>`
        : '';
      const _medWord = r.dispBasis === 'epoch-median' ? 'median' : 'whole record';
      $('trendBody').innerHTML =
        `<div class="mini-h">${evBadge('rMSSD')}rMSSD per 5-min epoch <span class="mini-sub">${_medWord} ${pv(r.dispRm, ' ms')}${_refNote}</span></div>` +
        UI.lineChart(rmPts, UI.COLORS.teal, {
          W: 680,
          H: 140,
          label: 'rMSSD of each 5 min window',
          offScale: true,
          med: r.dispRm,
          xfmt: nightX(r, (x) => (x / 60).toFixed(1) + 'h'),
          yfmt: (y) => y.toFixed(0) + ' ms'
        }) +
        `<div class="mini-h" style="margin-top:10px">${evBadge('Mean HR')}Heart rate per epoch <span class="mini-sub">${_medWord} ${pv(r.dispHr, ' bpm')}${_refNote}${_hrNote}</span></div>` +
        UI.lineChart(hrPts, UI.COLORS.blue, {
          W: 680,
          H: 140,
          label: 'Heart rate of each 5 min window',
          med: r.dispHr,
          xfmt: nightX(r, (x) => (x / 60).toFixed(1) + 'h'),
          yfmt: (y) => y.toFixed(0) + ' bpm'
        }) +
        _hrPart;
      $('trendCard').style.display = 'block';
    } else $('trendCard').style.display = 'none';
    // CVHR
    if (r.longRec && !r.ambulatory && r.cvhr && r.cvhr.hrSeries && r.cvhr.hrSeries.length > 30) {
      const hs = r.cvhr.hrSeries;
      const stepC = Math.max(1, Math.floor(hs.length / 1400));
      const pts = [];
      for (let i = 0; i < hs.length; i += stepC) pts.push({ x: i / 60, y: hs[i] });
      const marks = r.cvhr.events.map((e) => e.sec / 60);
      $('cvhrBody').innerHTML =
        `<div class="mini-h">Smoothed HR with cyclic-variation events <span class="mini-sub">${r.cvhr.events.length} surges · index ${Number.isFinite(r.cvhr.index) ? r.cvhr.index + '/h' : '— ' + cvhrWhy(r, '')} · 1 Hz, smoothed</span></div>` +
        UI.lineChart(pts, UI.COLORS.amber, {
          W: 680,
          H: 420,
          label: 'Smoothed heart rate with a mark at each surge',
          marks,
          xfmt: nightX(r, (x) => (x / 60).toFixed(1) + 'h'),
          yfmt: (y) => y.toFixed(0) + ' bpm'
        }) +
        /* The "Est. AHI ≈ N /h · Moderate" pill that stood here is retired (§10). The two pills that
           remain state provenance rather than a clinical grade. */
        `<div class="gang-summary" style="margin-top:10px">
         <div class="gang-pill">from ECG alone · no SpO₂</div>
       </div>` +
        `<div class="q-note" style="margin-top:8px">Purple ticks mark <b>cyclic variation of heart rate</b>: the rate drops, then rebounds. This index is <b>not</b> an apnea–hypopnea index. ${hrAbsentNote(r)}<details class="how"><summary>Details</summary>The index can miss surges that are less than about 30 seconds apart. It can then read low or 0. A low index does not exclude such surges. Over 39 paired nights the index did not follow the residual AHI that a CPAP scored (r = −0.151, p = 0.36). The band share <code>cpcHfc</code> did (r = −0.408). Each tick is an <code>autonomic_surge</code> event in the export. To confirm apnea, use polysomnography or a device that scores it.</details></div>`;
      $('cvhrCard').style.display = 'block';
    } else $('cvhrCard').style.display = 'none';
    $('chartsSection').style.display = 'block';
    _chartCardBadge('tachoBody', 'Mean RR');
    _chartCardBadge('poincareBody', 'SD1');
    _chartCardBadge('cvhrBody', 'CVHR index');
  }

  /* One text for the card and the table. 0.2 is the level of made-up beats with no link (0.14 to 0.22
     over 30 records of 60 min), not a limit: a value above it is not proof of a link. */
  /* What the PLV can say on this record. "Not shown" is never "no link": the rule is strict on a record with many
     corrected beats and under paced breathing. */
  const CRC_CHANCE_NOTE = 'Heart rate and breath with no link also give a value, so it has no target and no grade.';
  const CRC_ONE_NIGHT = 'Chance alone shows a link in 1 of 20 nights, so one night proves nothing.';
  const crcLinkNote = (c) =>
    c.crcLink == null
      ? 'No chance level: ' + (c.crcLinkReason || 'the file gives none') + '.'
      : c.crcLink === 'shown'
        ? 'The PLV is above all ' + c.crcShifts + ' copies with the breath moved in time. ' + CRC_ONE_NIGHT
        : 'The PLV is not above all ' + c.crcShifts + ' copies with the breath moved in time. This does not mean that there is no link.';
  const CRC_SHARE_NOTE = 'Share of the 60 s windows above the chance level. Chance gives about 5 %.';

  function renderCRC(r) {
    const c = r.crc;
    if (!c) {
      $('crcCard').style.display = 'none';
      return;
    }
    const NB = c.nbins || 16;
    // phase-averaged HR across the respiratory cycle (RSA shape) — plot one-and-a-bit cycles
    const curve = c.phaseCurve || [];
    const pts = [];
    for (let rep = 0; rep < 2; rep++) {
      for (let i = 0; i < curve.length; i++) {
        if (curve[i] == null) continue;
        pts.push({ x: ((rep * NB + i) / NB) * 360, y: curve[i] });
      }
    }
    const ratioSev = !r.hrvLowConfidence && rsaSev(c.rsaEfficiencyRatio) === 'ok' ? 'good' : 'neutral';
    /* THE PLV HAS NO GRADE. No source gives 0.5 or 0.3 as a limit for this formula, and two series
       with no link give about 0.2. A red pill at that value called chance a concern. */
    const ratioCol = { good: UI.COLORS.green, warn: UI.COLORS.amber, bad: UI.COLORS.red, neutral: UI.COLORS.dim }[ratioSev];
    const plvCol = UI.COLORS.dim;

    // per-epoch PLV trend (overnight)
    let epochChart = '';
    if (c.epochCRC && c.epochCRC.length >= 4) {
      const ep = UI.breakAtGaps(c.epochCRC.map((e) => ({ x: e.tMin, y: e.plv })));
      const surgeMarks = r.longRec && !r.ambulatory && r.cvhr && r.cvhr.events ? r.cvhr.events.map((e) => e.sec / 60) : [];
      epochChart =
        `<div class="mini-h" style="margin-top:14px">${evBadge('CRC PLV')}Phase lock (PLV) across the night${surgeMarks.length ? ' <span class="mini-sub">purple ticks = CVHR surges</span>' : ''}</div>` +
        UI.lineChart(ep, UI.COLORS.blue, {
          W: 680,
          H: 140,
          label: 'Phase lock of heart rate and breath through the recording',
          ymn: 0,
          ymx: 1,
          marks: surgeMarks,
          xfmt: nightX(r, (x) => (x / 60).toFixed(1) + 'h')
        });
    }

    /* THE SURGE SPLIT IS TWO NUMBERS AND NO CONCLUSION. The card said that a fall "raises confidence" in
       the surges. Heart rate and breath that have no link give a PLV near 0.2 here, and no test of
       this record says how far a value must move to be more than chance. */
    let surgeNote = '';
    if (c.plvDuringSurges != null && c.plvBaseline != null) {
      surgeNote = `PLV is ${c.plvDuringSurges} during CVHR surges and ${c.plvBaseline} outside them. The difference does not confirm a surge and does not rule one out.`;
    }

    $('crcBody').innerHTML =
      `<div class="mini-h">${evBadge('RSA amplitude')}Phase-averaged HR over the respiratory cycle <span class="mini-sub">one breath, drawn twice</span></div>` +
      (pts.length > 4
        ? UI.lineChart(pts, ratioCol, {
            W: 680,
            H: 150,
            label: 'Mean heart rate through one breath, drawn twice',
            xt: [0, 90, 180, 270, 360, 450, 540, 630, 720],
            xfmt: (x) => (x % 360).toFixed(0) + '°',
            yfmt: (y) => y.toFixed(0) + ' bpm'
          })
        : `<div class="q-note" style="padding:18px 8px;text-align:center">RSA phase curve unavailable — too few clean respiratory cycles.</div>`) +
      `<div class="gang-summary" style="margin-top:10px">
         <div class="gang-pill" style="border-color:${ratioCol};color:${ratioCol}">${evBadge('RSA efficiency')}${c.rsaEfficiencyRatio != null ? `<b>RSA efficiency ${c.rsaEfficiencyRatio}</b> insp:exp HR · higher = stronger` : 'RSA efficiency — <b>no estimate</b>'}</div>
         <div class="gang-pill">${evBadge('RSA amplitude')}${c.rsaAmplitudeBpm != null ? `RSA swing <b>${c.rsaAmplitudeBpm}</b> bpm${c.gridGapFrac > 0 ? ` · ${(100 * c.gridGapFrac).toFixed(1)} % of the record has no beats and is left out` : ''}` : 'RSA swing — <b>no estimate</b>'}</div>
         <div class="gang-pill" style="border-color:${plvCol};color:${plvCol}">${evBadge('CRC PLV')}${c.crcPLV != null ? `<b>CRC PLV ${c.crcPLV}</b> · phase-lock` : 'CRC PLV — <b>no estimate</b>'}</div>
         <div class="gang-pill">${evBadge('Coupling link')}${c.crcLink != null ? `<b>link ${c.crcLink}</b> · highest value by chance: ${c.crcPLVChance}` : 'link — <b>no chance level</b>'}</div>
         <div class="gang-pill">${evBadge('Windows above chance')}${c.crcShareAbove != null ? `<b>${(100 * c.crcShareAbove).toFixed(0)} %</b> of windows above chance · about 5 % expected` : 'windows above chance — <b>no estimate</b>'}</div>
         <div class="gang-pill">${evBadge('EDR resp rate')}${c.respFromEDR != null ? `Breathing rate from R-peak height <b>${c.respFromEDR}</b> br/min` : 'Breathing rate from R-peak height — <b>no estimate</b>'}</div>
       </div>` +
      epochChart +
      `<div class="q-note" style="margin-top:8px">How closely heart rate follows breathing. Both come from the ECG alone, with no airflow sensor. ${CRC_CHANCE_NOTE} ${crcLinkNote(c)} ${surgeNote} <details class="how"><summary>Details</summary>Respiration (EDR) is read from the R-peak amplitude. <b>RSA efficiency</b> is the heart rate on inspiration ÷ the rate on expiration (Border et al. 2025). <b>PLV</b> is the phase lock of heart rate and respiration: one phase of each, in a band of ± 0.05 Hz around the breath rate, compared in windows of 60 s. arXiv:2508.00773 uses a different formula: n:m phases at each heartbeat, in windows of 50 beats. It gives no limit of 0.5. <b>Link</b>: the breath moves in time by 1/20 to 19/20 of the record, and the record must have a PLV above all 19 copies. The width of the band is our own choice. Corrected beats have no vote. With very regular breathing, such as paced breathing, a real link can read “not shown”.</details></div>`;
    $('crcCard').style.display = 'block';
    _chartCardBadge('crcBody', 'CRC PLV');
  }

  /* ∅ A SATURATED QRS WIDTH SAYS SO (Tern batch 68, A11). `delineate` sets `qrsSaturated` when the
     return-to-baseline walk reaches its window edge. The export publishes the flag; the page printed
     the width beside a grade with no word about it. */
  const qrsSatNote = (d) => (d && d.qrsSaturated ? ' · saturated: the baseline walk reached its window edge' : '');
  /* One table for the four reasons `delineate` gives for a null QT, so each surface that explains the
     refusal prints the same cause. A reason this table does not know prints its own key. */
  const QT_WHY = {
    't-wave-absent': 'no T wave cleared the beat noise and the QRS share',
    't-end-saturated': 'no T end before the window edge',
    'qrs-edge-not-found': 'no quiet stretch marks the QRS onset or its end',
    'qrs-implausible': 'the QRS width was implausible, so the T window went unsearched',
    'no-median-beat': 'no median beat was built'
  };
  /* The reasons of the QTc windows with no value, each with its count. */
  const QTC_WINDOW_WHY = { 'blanking-run': 'a blanking run', 'non-finite-samples': 'samples that are not numbers', 'too-few-beats': 'under 40 beats' };
  const qtcRefusedNote = (list) => {
    const by = {};
    for (const w of list || []) by[w.reason] = (by[w.reason] || 0) + 1; // absence-ok: a counter starts at 0
    const parts = Object.keys(by).map((k) => by[k] + ' × ' + (QTC_WINDOW_WHY[k] || QT_WHY[k] || k));
    return parts.length ? ' · no value in ' + list.length + ': ' + parts.join(', ') : '';
  };
  const qtWhy = (d) => (d && d.qtReason ? QT_WHY[d.qtReason] || d.qtReason : '');
  const qtWhyNote = (d) => (qtWhy(d) ? ' · withheld: ' + qtWhy(d) : '');
  /* The amplitudes keep the sign of the recording, so the direction stands beside them. It is a fact about the shape
     and says nothing about an electrode: an upright lead with a very deep S wave reads the same. */
  const MAIN_WAVE_WHY = {
    'main-wave-direction-changes': 'the main wave changes its direction in this recording, so beat times can shift by about 30 ms',
    'main-wave-direction-not-clear': 'the direction of the main wave is not clear'
  };
  const mainWaveNote = (r) => {
    const w = r && r.mainWave;
    if (!w) return '';
    return w.turnedOver ? ' · the main wave points down' : MAIN_WAVE_WHY[w.reason] ? ' · ' + MAIN_WAVE_WHY[w.reason] : '';
  };
  /* KLOPYTAT, THE SECOND PVC CALLER. It costs seconds on a clean night and minutes on a noisy one, so it
     runs in a worker after the first paint, one recording at a time, and this block shows how far it is. */
  let _klopQueue = Promise.resolve();
  let _klopJobs = 0;
  const KLOP_WHY = {
    'rate-not-130-hz': 'it reads a signal of 130 samples per second only',
    'net-not-loaded': 'its networks are not in this page',
    'too-few-beats': 'the recording holds too few beats',
    'every-beat-refused': 'no beat had a neighbourhood it can read',
    'the-directions-do-not-agree': 'the direction of the main wave is not clear, and the two directions agree on no beat'
  };
  function renderKlopytat(r) {
    const el = $('klopytatBody'),
      K = window.ECGKlopytat;
    if (!el || !r.morph || !K) return;
    const k = r.morph.klopytat;
    if (!k) {
      // on the first cards this caller waits: it starts one time, with the whole result
      if (RESULT === r) startKlopytat(r);
      else showWait(el);
      return;
    }
    if (k.state === 'running') {
      const pct = Math.floor(100 * k.share);
      if (!el.querySelector('.klop-run')) {
        const klopRun =
          '<div class="klop-run"><div class="ld-ring" aria-hidden="true"><div class="ld-spin"></div><b></b></div><div><div class="ld-t">Klopytat reads the beats</div><div class="ld-s"></div><div class="ld-s">The rest of the page is ready.</div></div></div>';
        el.innerHTML = klopRun;
      }
      el.querySelector('.ld-ring').style.setProperty('--ld-p', String(pct));
      el.querySelector('.ld-ring b').textContent = pct + ' %';
      // the time left is there only when this recording gave a pace
      el.querySelector('.ld-s').textContent = k.waits
        ? 'This recording waits for the other recording.'
        : pct + ' % of the beats read.' + (k.left == null ? '' : ' About ' + (k.left > 90 ? Math.ceil(k.left / 60) + ' min' : k.left + ' s') + ' left.');
      return;
    }
    const note = document.createElement('div');
    note.className = 'q-note';
    if (k.nPVC == null) {
      el.textContent = '';
      note.textContent = 'No answer: ' + (KLOP_WHY[k.reason] || 'the caller stopped') + '. The PVC card does not need it.';
    } else {
      const klopTiles = `<div class="klop-out"><div class="q-grid">
        <div class="q-stat">${evBadge('klopytatPvc')}<div class="q-val neutral">${k.nPVC.toLocaleString('en-US')}</div><div class="q-lbl">PVCs (Klopytat)</div><div class="q-sub">${pv(k.pvcBurden, '% of its beats')} · the PVC card counts ${pv(r.morph.nPVC)}</div></div>
        <div class="q-stat">${evBadge('klopytatPvc')}<div class="q-val neutral">${k.beatsAnswered.toLocaleString('en-US')}</div><div class="q-lbl">Beats answered</div><div class="q-sub">${klopRefused(k)}</div></div>
      </div></div>`;
      el.innerHTML = klopTiles;
      note.textContent = k.limits;
    }
    (el.querySelector('.klop-out') || el).appendChild(note);
  }
  /** Why the beats have no answer. With a clear direction, noise and dropouts are the only reasons. */
  function klopRefused(k) {
    const n = (v) => v.toLocaleString('en-US'),
      by = k.beatsRefusedByDirection;
    if (k.beatsRefused === 0) return '0 refused';
    if (by == null) return n(k.beatsRefused) + ' refused, near noise or a dropout';
    return n(k.beatsRefused) + ' refused: ' + n(k.beatsRefused - by) + ' near noise or a dropout, ' + n(by) + ' because the two directions do not agree';
  }
  function startKlopytat(r) {
    const K = window.ECGKlopytat,
      m = r.morph,
      show = () => RESULT === r && renderKlopytat(r);
    const k = { state: 'running', reason: 'not-finished', version: K.VERSION, limits: K.LIMITS, share: 0, left: null, waits: _klopJobs > 0 };
    _klopJobs++;
    m.klopytat = k;
    show();
    _klopQueue = _klopQueue
      .then(() => new Promise((go) => setTimeout(go, 60)))
      .then(() => {
        k.waits = false;
        show();
        const t0 = performance.now();
        return K.run(r.int16, r.fs, r.refIdx, { cuts: m.joins, masked: m.beatMask, opposite: m.oppositeIdx }, (share) => {
          k.share = share;
          if (share >= 0.1 && share < 1) k.left = Math.ceil(((performance.now() - t0) / 1000) * (1 / share - 1));
          show();
        });
      })
      .then((out) => {
        _klopJobs--;
        m.klopytat = { ...out, version: K.VERSION };
        show();
      });
  }
  function renderMorph(r) {
    const m = r.morph;
    if (!m) {
      $('morphSection').style.display = 'none';
      return;
    }
    const d = m.delin,
      af = m.af;
    const delinOK = d && d.valid;
    // median beat + delineation (only if a valid beat was built)
    if (delinOK && m.medianBeat && m.medianBeat.valid) {
      $('medianBeatBody').innerHTML = UI.medianBeatChart(m.medianBeat, d);
      $('medianBeatStats').innerHTML =
        `median of <b>${pvN(m.medianBeat.nUsed)}</b> normal beats · R <b>${d.Ramp}</b>µV${d.tPresent ? ` · T <b>${d.Tamp}</b>µV` : ' · T not resolved'}${d.pPresent ? ` · P <b>${d.Pamp}</b>µV` : ' · P not resolved'}${mainWaveNote(r)}`;
    } else {
      $('medianBeatBody').innerHTML = `<div class="q-note" style="padding:24px 8px;text-align:center">⚠ No median beat: too few clean, well-aligned normal beats. The intervals are withheld.</div>`;
      $('medianBeatStats').innerHTML = '';
    }

    // ectopy / rhythm summary cards
    const eb = (label, val, sub, sev) =>
      `<div class="q-stat">${typeof evBadge === 'function' ? evBadge(label) : ''}<div class="q-val ${sev}">${val}</div><div class="q-lbl">${label}</div><div class="q-sub">${sub}${String(val) === '0' ? '<br>0 found does not prove that none occurred' : ''}</div></div>`;
    const pvcSev = scLo(m.pvcBurden, 0.5, 3);
    const pacSev = scLo(m.pacBurden, 0.5, 3);
    const assessedSub = ' · ' + pvN(m.beatsAssessed) + ' of ' + pvN(m.beatsAssessed + m.beatsUnassessed) + ' beats assessed';
    $('ectopyBody').innerHTML = `<div class="q-grid">
      ${eb('PVCs (V)', pv(m.nPVC), pv(m.pvcBurden, '% burden') + assessedSub, pvcSev)}
      ${eb('PACs (S)', pv(m.nPAC), pv(m.pacBurden, '% burden') + assessedSub, pacSev)}
      ${eb('Couplets', pv(m.couplets), pv(m.runsGE3) + ' run(s) ≥3', m.couplets == null ? 'neutral' : m.runsGE3 > 0 ? 'bad' : m.couplets > 0 ? 'warn' : 'ok')}
      ${eb('Bigeminy', pv(m.bigeminyCycles), 'N-V cycles', m.bigeminyCycles == null ? 'neutral' : m.bigeminyCycles > 3 ? 'warn' : 'ok')}
    </div>
    <div class="q-note">PVCs are pink and PACs are blue on the waveform. A beat marked <b>?</b> could not be assessed. ${m.runsGE3 > 0 ? '<b style="color:var(--red)">⚠ Ventricular run(s) ≥3 beats detected — review.</b>' : m.runsGE3 == null ? 'No beat was assessed, so no run was looked for.' : 'No ventricular run of 3 or more found.'} <details class="how"><summary>Details</summary>The class comes from three things: how early the beat is, the width of the main lobe of the filtered beat (${m.medW != null ? 'median ' + m.medW + ' ms, about half of a QRS duration' : 'no plausible width measured'}) and its match with a template from the first 400 good beats.</details></div>`;

    // intervals + AF
    const cell = (l, v, u, nr, sev, note) =>
      `<tr><td style="color:var(--text2);font-weight:600;font-family:Inter,sans-serif">${typeof evBadge === 'function' ? evBadge(l) : ''}${l}</td><td class="${noGreen(sev)}">${v == null ? '—' : v}</td><td style="color:var(--text3)">${u}</td><td style="color:var(--text3)">${nr}</td><td style="color:var(--text3);font-family:Inter,sans-serif;font-size:11px">${note}</td></tr>`;
    const qtcLim = UI.qtcLimits(r.profile);
    const qtcRange = qtcLim.range.replaceAll('>', '&gt;');
    const qtcSev = !delinOK ? 'neutral' : UI.qtcSev(d.qtcBazett, qtcLim.warn, qtcLim.bad);
    const qrsSev = !delinOK || d.qrsDur == null ? 'neutral' : d.qrsDur > 120 ? 'bad' : d.qrsDur > 110 ? 'warn' : 'ok';
    const prSev = !delinOK ? 'neutral' : UI.prSev(d.pr);
    const afv = UI.afView(af),
      afColor = afv.sev,
      rr = afv.rr;
    const intervalsRows = delinOK
      ? `
      ${cell('QRS duration', d.qrsDur, 'ms', '&lt;110', qrsSev, 'Ventricular depolarisation width' + qrsSatNote(d))}
      ${cell('QT', d.qt, 'ms', '—', 'neutral', 'Q-onset → T-end (slope)' + qtWhyNote(d))}
      ${cell('QTc (Bazett)', d.qtcBazett, 'ms', qtcRange, qtcSev, 'Rate-corrected QT' + qtcLim.note + UI.qtcShortNote(d.qtcBazett, true) + qtWhyNote(d))}
      ${cell('QTc (Fridericia)', d.qtcFrid, 'ms', qtcRange, !delinOK ? 'neutral' : UI.qtcSev(d.qtcFrid, qtcLim.warn, qtcLim.bad), 'Less rate-biased' + qtcLim.note + UI.qtcShortNote(d.qtcFrid) + qtWhyNote(d))}
      ${cell('PR', d.pr, 'ms', '120–200', prSev, d.pPresent ? 'P-onset → QRS-onset' : 'P-wave not resolved @130 Hz')}
      ${cell('ST level', d.st, 'µV', '±100', 'neutral', 'At J+60 ms vs baseline')}`
      : `<tr><td colspan="5" style="color:var(--text3);font-family:Inter,sans-serif;padding:14px">Intervals withheld — no valid median beat (insufficient clean, aligned normal beats).</td></tr>`;
    $('morphIntervals').innerHTML = `
    <div class="tbl-scroll"><table><thead><tr><th>Interval</th><th>Value</th><th>Unit</th><th>Reference range</th><th>Notes</th></tr></thead><tbody>
      ${intervalsRows}
    </tbody></table></div>
    ${(() => {
      const qt = m.qtcTrend,
        tw = m.twa;
      /* The figure and its noise control, with no colour, no limit and no verdict (rulings #25187, #25780).
         `tMin` counts from the start of the recording. The pill gives the time of day, or the minutes
         when the start is absent. */
      const TWA_WHY = {
        'too-few-beats': 'under 40 normal beats',
        'no-stretch-with-a-known-turn': 'no run of 40 normal beats without a long gap',
        'beats-of-one-turn-only': 'each second beat is out, so there is nothing to compare'
      };
      const twaAt = (min) => (r.t0Ms != null ? 'at ' + new Date(r.t0Ms + min * 60000).toISOString().slice(11, 16) : min + ' min after the start');
      const twaPill = tw
        ? `<div class="gang-pill">${evBadge('twaUv')}<b>T-wave alternans:</b> ${tw.uv == null ? '— · ' + (TWA_WHY[tw.reason] || tw.reason || 'refused') : `${tw.uv} µV, noise control ${tw.controlUv} µV · median of ${tw.nWindows} window${tw.nWindows === 1 ? '' : 's'} of ${tw.nBeats} beats · largest ${tw.max.uv} µV ${twaAt(tw.max.tMin)}, noise control ${tw.controlMaxUv} µV`}</div>`
        : '';
      let chart = '';
      if (qt && qt.length >= 2 && UI && UI.lineChart) {
        /* ∅ 239 S4 — the line breaks where a 15 min window has no delineated beat (ecgdex-render.js).
           Each stamp is a minute of the recording (`_minuteOf`, ecgdex-morph.js), so a dropout opens a
           gap and moves no later window. */
        const pts = UI.qtcTrendPoints(qt, 15);
        const nBreaks = pts.filter((p) => p.y == null).length;
        const [lo, hi] = UI.extent(qt.map((p) => p.qtc));
        chart =
          `<div class="mini-h" style="margin-top:14px">${evBadge('QTc (Bazett)')}Nocturnal QTc trend <span class="mini-sub">${qt.length} × 15-min windowed median beats · ${lo}–${hi} ms${nBreaks ? ` · ${nBreaks} break${nBreaks === 1 ? '' : 's'} where the recording has a gap or a window has no delineated beat` : ''}</span></div>` +
          UI.lineChart(pts, '#FFB84D', { W: 680, H: 140, label: 'QTc of each 15 min window', ymn: Math.max(300, lo - 15), ymx: hi + 15, xfmt: (x) => (x / 60).toFixed(1) + 'h' });
      }
      if (!qt && !tw && !(m.qtcTrendRefused || []).length) return '';
      return `<div class="gang-summary" style="margin-top:12px">${twaPill}${qt ? `<div class="gang-pill">${evBadge('QTc (Bazett)')}QTc trend: <b>${qt.length}</b> windows → export${qtcRefusedNote(m.qtcTrendRefused)}</div>` : `<div class="gang-pill" style="opacity:.7">${evBadge('QTc (Bazett)')}QTc trend: ${(m.qtcTrendRefused || []).length ? 'fewer than two windows gave a value' + qtcRefusedNote(m.qtcTrendRefused) : 'too short for windows'}</div>`}</div>${chart}
      <div class="q-note" style="margin-top:8px">Read the QTc trend against overnight glucose in GlucoDex. T-wave alternans is experimental: noise alone raises it, so it has no limit and no verdict.</div>`;
    })()}
    <div class="gang-summary" style="margin-top:12px">
      <div class="gang-pill" style="border-color:var(--${afColor === 'warn' ? 'amber' : afColor === 'bad' ? 'red' : 'blue'});color:var(--${afColor === 'warn' ? 'amber' : afColor === 'bad' ? 'red' : 'blue'})">${evBadge('AF screen')}<b>AF screen:</b> ${afv.text}</div>
      <div class="gang-pill">${evBadge('AF screen')}${afv.share}</div>
    </div>
    <div class="gang-summary" style="margin-top:8px">
      <div class="gang-pill">${evBadge('afRrRule')}Earlier RR rule: ${UI.afView(rr).tile} · ${UI.afView(rr).share}${rr.windowsSpanningGap ? ' · ' + rr.windowsSpanningGap + ' refused over a dropout' : ''}${rr.windowsNoFeature ? ' · ' + rr.windowsNoFeature + ' with no readable interval change' : ''}</div>
      <div class="gang-pill">${evBadge('afIrregularity')}irregularity ${rr.irregIndex != null ? rr.irregIndex : '—'}</div>
      <div class="gang-pill">${evBadge('afEntropy')}ΔRR entropy ${rr.shannon != null ? rr.shannon : '—'}</div>
    </div>
    <div class="q-note" style="margin-top:10px"><b>Not a diagnosis.</b> One lead at 130 Hz shows trends within one person. A clear AF screen does not exclude AF. <details class="how"><summary>Details</summary>The AF screen is Busit 0.3, which reads the signal in windows of 64 beats. In short recordings at rest it gave a false flag for 2 of 560 people without known AF. On the same 560 people, the earlier rule gave 32. Nobody has measured that share over a whole night. Bursts of noise and many early beats can read as AF. Atrial flutter has no answer of its own. No study has tested the answer "short irregular episode". The earlier RR rule stands here for comparison only.</details></div>`;
    $('morphSection').style.display = 'block';
    _chartCardBadge('medianBeatBody', 'QRS duration');
    _chartCardBadge('ectopyBody', 'PVC burden');
    _chartCardBadge('morphIntervals', 'QTc');
    _chartCardBadge('klopytatBody', 'PVCs (Klopytat)');
    renderKlopytat(r);
  }

  /* The hypnogram card's note and export buttons (hypno-export.js), built through the DOM rather than an
     innerHTML string: no text here comes from the recording, and no new HTML sink is added for it. */
  function _hypnoControls(host, hasStart) {
    const note = document.createElement('div');
    note.className = 'q-note hx-note';
    note.textContent = 'The export holds the 30 s epochs of the stage network. An epoch that the network did not score is empty, and the export carries no per-epoch confidence.';
    const row = document.createElement('div');
    row.className = 'hx-row';
    const btn = (fmt, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hx-btn';
      b.dataset.act = 'hypnoExport';
      b.dataset.fmt = fmt;
      b.textContent = label;
      return b;
    };
    row.appendChild(btn('json', '⬇ Hypnogram (JSON)'));
    if (hasStart) row.appendChild(btn('csv', '⬇ CSV for a CPAP viewer'));
    else {
      const s = document.createElement('span');
      s.className = 'q-note';
      s.textContent = 'CSV needs the recording start time';
      row.appendChild(s);
    }
    /* The buttons sit under the strip. The export note is part of the description, so it goes in the
       block that opens on hover or focus, when the strip drew one. */
    const info = host.querySelector('.hx-info');
    const pop = host.querySelector('.hx-pop');
    if (info && pop) {
      host.insertBefore(row, info);
      pop.appendChild(note);
    } else {
      host.appendChild(note);
      host.appendChild(row);
    }
  }

  /* THE NETWORK'S CLASS NAMES, IN THE CASE THE RENDERER DRAWS. This is a letter case and NOT a
     remap: the network's four classes are wake, light, deep and REM, and the renderer's four rows
     carry the same four. No class is renamed into a distinction nobody fitted. */
  function _stageCase(c) {
    if (c == null) return null;
    var s = String(c);
    if (s.toLowerCase() === 'rem') return 'REM';
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  }

  /* ── THE STAGE CARD DRAWS THE NETWORK'S ANSWER ────────────────────────────────────────────────
     `DSP.analyze` asks the built-in stage network for the night and keeps the 30 s answer on the
     result as `stageNet` (unit KL-4c-2 of `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`). This
     function draws that answer: the model line, the strip, the tally and the limits. It scores
     nothing, and it queues nothing.

     THE REFUSAL POLICY IS THE NODE'S ONE RULING, `DSP.ECG_STAGE_POLICY`, which the analysis hands
     to the stager, so no surface refuses an epoch under a second rule. */
  function _stageStrip(out, r) {
    var mins = out.epochSec / 60;
    var series = out.epochs.map(function (e, i) {
      return { tMin: i * mins, stage: _stageCase(e.stage), y: null, stageReason: e.reason || undefined };
    });
    /* 🎫 THE BADGE SITS ON THE SERIES (CLAUDE.md §🎫). The disc goes on the heading line of the
       strip, and the grade is the registry's. */
    var head =
      '<div class="q-note" style="margin:6px 0">' +
      'model <code>' +
      escapeHTML(String(out.id || 'unnamed')) +
      '</code> · ' +
      escapeHTML(String(out.release || 'release unstated')) +
      ' · weights ' +
      escapeHTML(String(out.licence || 'licence unstated')) +
      ' · ' +
      out.members +
      ' members averaged · ' +
      out.epochSec +
      ' s epochs</div>';
    var firstRefused = out.epochs.find(function (e) {
      return e.reason;
    });
    var tally =
      '<div class="q-note" style="margin:6px 0">' +
      out.scored +
      ' of ' +
      out.nEpochs +
      ' epochs scored · ' +
      out.refused +
      ' not scored' +
      (out.refused ? ' (' + escapeHTML(String((firstRefused || {}).reason || 'unstated')) + ')' : '') +
      '</div>';
    /* THE LIMITS ARE THE ANSWER'S OWN, so this file holds no second copy of a sentence. */
    var limits = '<div class="q-note" style="margin:8px 0 0">' + (out.limits || []).map(escapeHTML).join(' ') + '</div>';
    /* THE DESCRIPTION OPENS ON HOVER OR FOCUS (unit KL-4c-3, owner 2026-12-10). The card shows the
       strip, the export buttons and the legend. The model line, the epoch tally and the limits stay
       in the page, in a block that opens when the pointer is on its heading or when the heading
       has the keyboard focus (a tap gives it on a touch screen). A printed page shows the block.
       The badge stays in view, on the heading of that block (CLAUDE.md §🎫). */
    var about =
      '<div class="hx-info" tabindex="0">' +
      '<div class="q-note hx-info-h">' +
      evBadge('stageNet') +
      '\u24D8 Model, scored epochs and limits <span class="hx-info-how">· point here or tap</span></div>' +
      '<div class="hx-pop">' +
      head +
      tally +
      limits +
      '</div></div>';
    /* What the stages compare with stays in view, and the text is the answer's own (Kestrel #32413). */
    var compares = out.compares ? '<div class="q-note" style="margin:6px 0">' + escapeHTML(out.compares) + '</div>' : '';
    return UI.hypnogram(series, mins, nightX(r, null)) + compares + about;
  }

  function renderSleep(r) {
    if (r.longRec && r.ambulatory) {
      $('hypnoBody').innerHTML =
        '<div class="q-note" style="margin:6px 0"><span class="pill pill-gray">Suppressed</span> Sleep staging withheld — ' +
        r.modeWhy +
        '. A hypnogram is not published for an ambulatory recording (a walk is not a sleep study).</div>';
      $('sleepStats').innerHTML = '';
      $('hypnoCard').style.display = 'block';
    } else if (r.longRec && r.stageNet && r.stageMin) {
      $('hypnoBody').innerHTML = _stageStrip(r.stageNet, r);
      _hypnoControls($('hypnoBody'), r.t0Ms != null);
      const sm = r.stageMin;
      /* 🎫 EVERY SURFACED NUMBER CARRIES A BADGE (CLAUDE.md §🎫). The badge reads the registry ID,
         not the chip label, so each id is a declared binding of this node body.

         LIGHT AND DEEP SLEEP ARE ONE CHIP. The deep amount of the network is not validated (owner
         ruling 2026-11-29), so this card prints no deep minute count and no deep share. The strip
         above shows where the network places deep sleep. */
      const stageEvId = { NREM: 'nremMin', REM: 'remMin', Wake: 'wakeMin' };
      const stageLabel = { NREM: 'Light + Deep', REM: 'REM', Wake: 'Wake' };
      $('sleepStats').innerHTML = ['NREM', 'REM', 'Wake']
        .map((st) => {
          const col = { NREM: UI.COLORS.teal, REM: UI.COLORS.purple, Wake: UI.COLORS.amber }[st];
          if (st === 'REM' && sm.REM === 0) return `<div class="sl-stat"><span class="sl-dot" style="background:${col}"></span>${evBadge(stageEvId[st])}The estimate found no REM</div>`;
          const pct = r.totSleep ? (st === 'Wake' ? '' : ' · ' + ((sm[st] / r.totSleep) * 100).toFixed(0) + '%') : '';
          return `<div class="sl-stat"><span class="sl-dot" style="background:${col}"></span>${evBadge(stageEvId[st])}${stageLabel[st]} <b>${sm[st].toFixed(0)}m</b><span class="sl-pct">${pct}</span></div>`;
        })
        .join('');
      /* The chips sum to the scored span, not to the night. The span that the network did not score
         is named here, beside the chips it is absent from. Built from nodes, not from an innerHTML
         template (xss-sink-gate). */
      /* Each share is rounded to a whole percent on its own, so the two can read 101. */
      if (r.totSleep) {
        const roundedSum = ['NREM', 'REM'].reduce((t, st) => t + Math.round((sm[st] / r.totSleep) * 100), 0);
        if (roundedSum !== 100) {
          const note = document.createElement('div');
          note.className = 'sl-stat';
          const nt = document.createElement('span');
          nt.className = 'sl-pct';
          nt.textContent = `Shares are rounded to whole percents and add to ${roundedSum}%.`;
          note.append(nt);
          $('sleepStats').append(note);
        }
      }
      if (r.unstagedMin > 0) {
        const chip = document.createElement('div');
        chip.className = 'sl-stat';
        const dot = document.createElement('span');
        dot.className = 'sl-dot';
        dot.style.background = UI.COLORS.dim;
        const amt = document.createElement('b');
        amt.textContent = `${r.unstagedMin.toFixed(0)}m`;
        const why = document.createElement('span');
        why.className = 'sl-pct';
        why.textContent = ' · the network scored no stage here';
        chip.append(dot, 'Unstaged ', amt, why);
        /* §🎫 — the chip carries its badge, after the dot, as its siblings do (Shrike 922). */
        dot.insertAdjacentHTML('afterend', evBadge('unstagedMin'));
        $('sleepStats').append(chip);
      }
      $('hypnoCard').style.display = 'block';
    } else if (r.longRec) {
      /* §∅ — A LONG RECORDING WITH NO STAGE ANSWER SAYS SO, with the reason the analysis kept. An
         empty card would read as a night with no sleep. Built from nodes: the reason is text. */
      const note = document.createElement('div');
      note.className = 'q-note';
      note.style.margin = '6px 0';
      const pill = document.createElement('span');
      pill.className = 'pill pill-gray';
      pill.textContent = 'No hypnogram';
      note.append(pill, ' not scored — ' + String(r.stagesReason || 'the analysis kept no reason') + '.');
      $('hypnoBody').replaceChildren(note);
      $('sleepStats').innerHTML = '';
      $('hypnoCard').style.display = 'block';
    } else $('hypnoCard').style.display = 'none';

    // Dynamic HRV stability (Li & Kiyono 2026)
    const hs = r.hrvStab;
    if (hs) {
      const sevColor = { good: UI.COLORS.green, warn: UI.COLORS.amber, bad: UI.COLORS.red, neutral: UI.COLORS.dim }[r.hrvLowConfidence ? 'neutral' : hs.severity];
      const pts = hs.series.map((p) => ({ x: p.tMin / 60, y: p.lnSD }));
      const slopeArrow = hs.sigma_lnRMSSD_slope > 0.015 ? '↗' : hs.sigma_lnRMSSD_slope < -0.015 ? '↘' : '→';
      const esc = r.surgeEsc;
      $('stabilityBody').innerHTML =
        `<div class="mini-h">${evBadge('bσ(ln RMSSD)')}bσ(ln RMSSD) — within-window instability across the night <span class="mini-sub">slope ${slopeArrow} ${hs.sigma_lnRMSSD_slope}/h over ${hs.nWindows} windows</span></div>` +
        UI.lineChart(pts, sevColor, { W: 680, H: 150, label: 'bσ(ln RMSSD) through the recording', xfmt: nightX(r, (x) => x.toFixed(1) + 'h', 60), yfmt: (y) => y.toFixed(2) }) +
        `<div class="gang-summary" style="margin-top:10px">
           <div class="gang-pill" style="border-color:${sevColor};color:${sevColor}">${evBadge('HRV stability')}<b>${stabilityWords(r).text}</b></div>
           <div class="gang-pill">${evBadge('bσ(ln RMSSD)')}bσ slope <b>${hs.sigma_lnRMSSD_slope}</b>/h</div>
           <div class="gang-pill">${evBadge('bs²(ln RMSSD)')}bs² slope <b>${hs.var_lnRMSSD_slope}</b>/h</div>
           ${esc ? `<div class="gang-pill">${evBadge('Surge escalation')}surge density ${esc.escalationPct == null ? `${esc.perHourThirds.map((v) => v ?? '—').join(' → ')} /h by thirds` : `${esc.escalationPct > 0 ? '+' : ''}${esc.escalationPct}% late-night`}</div>` : ''}
         </div>
         <div class="q-note" style="margin-top:8px">The <b>trend</b> through the night matters here, not the mean. One study linked a rising trend to glucose metabolism. ECGDex has not tested that link. ${esc ? (r.hrvLowConfidence ? 'Surge density: ' : '') + stabilityWords(r).surge + '.' : ''} Not a diagnosis. <span class="cite">Li &amp; Kiyono 2026, Sensors 26(4):1118 [CC BY 4.0]</span></div>`;
      $('stabilityCard').style.display = 'block';
    } else $('stabilityCard').style.display = 'none';
  }

  function renderValidation(r) {
    const night = DSP.validateNight(r);
    const v = night && night.v;
    if (!v) {
      $('valCard').style.display = 'none';
      return;
    }
    /* ∅ A REFUSED VALIDATION DRAWS A REFUSAL, NOT A RED PANEL. `validateRR` now reports
       `devReason` when no device interval was finite. Every cell below would then print the string
       "null", `null < 5` is false, so each verdict graded `bad` — a red judgement over a comparison
       that never ran. CLAUDE.md §∅: an output over absent input reports the absence. */
    /* ∅ ONE FINITE DEVICE INTERVAL IS NO COMPARISON EITHER (Tern batch 68, A1). `validateRR` keeps
       `devOK` true for it, so `devRMSSD`, `devSDNN` and both differences answer null: a successive
       difference needs two intervals. The card read each null as a small number and drew two green
       pills and "Self-RR validated" over a truncated export. The card is the surface that grades,
       so the card names the refusal. */
    const devReason = v.devReason || (v.nDev < 2 ? 'no-successive-pairs' : null);
    if (devReason) {
      /* 🔒 THIS PANEL BUILDS DOM, SO IT OPENS NO HTML SINK AT ALL. Gate `verify:xss-sink`
         assembles the whole statement when `innerHTML =` ends a line, and its string pattern skips
         any template that carries a `${`. So every literal word in such a template reads as an
         untracked identifier, and a new sink there costs an ALLOW row plus a trust claim about
         today's producer. `textContent` needs neither. It cannot execute markup, whatever string
         `devReason` carries on the day someone feeds it a capture byte. */
      const absent = !v.devReason
        ? ` The device series holds ${v.nDev} finite interval, and RMSSD and SDNN need two.`
        : v.nDevAbsent
          ? ` The series carried ${v.nDevAbsent} interval${v.nDevAbsent > 1 ? 's' : ''}, none of them finite.`
          : '';
      const note = document.createElement('div');
      note.className = 'q-note';
      const lead = document.createElement('b');
      lead.textContent = 'No device-RR comparison.';
      note.append(lead, ` ${devReason}${absent} The self-computed RR (${v.nSelf.toLocaleString()} beats) stands on its own; this card compares nothing.`);
      const panel = $('valBody');
      panel.textContent = '';
      panel.append(note);
      $('valCard').style.display = 'block';
      return;
    }
    /* ∅ A NULL COMPARISON IS AN EM DASH IN THE NEUTRAL CLASS, NEVER A PILL. `null < 5` is true, so
       each bare comparison below graded an unmeasured difference as the best one. */
    const cell = (a, b, d) => `<td class="mono">${pv(a)}</td><td class="mono">${pv(b)}</td><td class="mono ${d == null ? 'neutral' : d < 5 ? 'ok' : d < 12 ? 'warn' : 'bad'}">${pv(d, '%')}</td>`;
    const NOPILL = '<span class="neutral" style="color:var(--text3)">—</span>';
    const pct = (d) =>
      d == null ? NOPILL : d < 5 ? '<span class="pill pill-green">below 5 %</span>' : d < 12 ? '<span class="pill pill-yellow">5 to 12 %</span>' : '<span class="pill pill-red">12 % or more</span>';
    const bothMeasured = v.dRMSSD != null && v.dSDNN != null;
    $('valBody').innerHTML = `
    <div class="tbl-scroll"><table><thead><tr><th>Metric</th><th>Self (ECG)</th><th>Device RR</th><th>Δ</th><th>Range</th></tr></thead><tbody>
    <tr><td>${evBadge('Beats')}Intervals</td><td class="mono">${v.nSelf.toLocaleString()}</td><td class="mono">${v.nDev.toLocaleString()}</td><td class="mono">${Math.abs(v.nSelf - v.nDev).toLocaleString()}${v.nDev > 0 ? ` · ${((100 * Math.abs(v.nSelf - v.nDev)) / v.nDev).toFixed(1)}%` : ''}</td><td>${Math.abs(v.nSelf - v.nDev) / v.nDev < 0.03 ? '<span class="pill pill-green">below 3 %</span>' : '<span class="pill pill-yellow">3 % or more</span>'}</td></tr>
    <tr><td>${evBadge('Mean RR')}Mean RR</td>${cell(v.selfMean, v.devMean, v.dMean)}<td>${v.dMean == null ? NOPILL : v.dMean < 2 ? '<span class="pill pill-green">below 2 %</span>' : '<span class="pill pill-yellow">2 % or more</span>'}</td></tr>
    <tr><td>${evBadge('RMSSD')}RMSSD</td>${cell(v.selfRMSSD, v.devRMSSD, v.dRMSSD)}<td>${pct(v.dRMSSD)}</td></tr>
    <tr><td>${evBadge('SDNN')}SDNN</td>${cell(v.selfSDNN, v.devSDNN, v.dSDNN)}<td>${pct(v.dSDNN)}</td></tr>
    </tbody></table></div>
    <div class="q-note">RR intervals from the raw ECG against the RR intervals of the device, both cleaned the same way (Malik) and both over the whole recording. ${r.source === 'synthetic' ? '<b>Device RR here is the synthetic ground truth.</b>' : ''} ${!bothMeasured ? '<b>A comparison is unmeasured, so this card compares nothing.</b>' : v.dRMSSD < 5 && v.dSDNN < 8 ? '<b>rMSSD and SDNN from this ECG agree with the device RR.</b> Both come from the same strap, so a fault of the strap can be in both.' : 'The two series differ more than expected, so read the HRV figures with care.'}${v.devEctopyCorrected ? ` <details class="how"><summary>Details</summary>${v.devEctopyCorrected} beat${v.devEctopyCorrected > 1 ? 's' : ''} corrected in the device RR: ectopic beats, or beats that the strap missed. Its rMSSD went from ${v.devRawRMSSD} to ${v.devRMSSD} ms.</details>` : ''}</div>`;
    _chartCardBadge('valBody', 'Mean RR');
    $('valCard').style.display = 'block';
  }

  // dual-line overlay (two series on a shared y-scale) — for HR/breathing cross-checks
  function dualLineSVG(pts, opts) {
    opts = opts || {};
    const W = UI.chartW(opts.W || 680),
      H = opts.H || 160,
      P = { l: 46, r: 14, t: 14, b: 24 };
    const ca = opts.ca || UI.COLORS.teal,
      cb = opts.cb || UI.COLORS.amber;
    let ymn = Infinity,
      ymx = -Infinity,
      xmn = Infinity,
      xmx = -Infinity;
    for (const p of pts) {
      for (const v of [p.a, p.b]) {
        if (v != null && isFinite(v)) {
          if (v < ymn) ymn = v;
          if (v > ymx) ymx = v;
        }
      }
      if (p.x < xmn) xmn = p.x;
      if (p.x > xmx) xmx = p.x;
    }
    if (!isFinite(ymn)) return '';
    if (ymx === ymn) ymx = ymn + 1;
    if (xmx === xmn) xmx = xmn + 1;
    const pad = (ymx - ymn) * 0.08;
    ymn -= pad;
    ymx += pad;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn)) * (W - P.l - P.r);
    const sy = (y) => H - P.b - ((y - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    const path = (key) => {
      let d = '',
        pen = false;
      const has = (p) => !!p && p[key] != null && isFinite(p[key]);
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (!has(p)) {
          pen = false;
          continue;
        }
        d += (pen ? 'L' : 'M') + sx(p.x).toFixed(1) + ' ' + sy(p[key]).toFixed(1) + ' ';
        // A point with a gap on each side has no segment, so it draws a dot (the round line cap).
        if (!pen && !has(pts[i + 1])) d += 'h0.01 ';
        pen = true;
      }
      return d;
    };
    const xt = UI.axisStops(xmn, xmx, W - P.l - P.r, opts.xfmt);
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:auto">
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${UI.COLORS.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${UI.COLORS.axis}"/>
    <text x="${P.l - 6}" y="${(sy(ymx) + 4).toFixed(1)}" fill="${UI.COLORS.dim}" font-size="9" text-anchor="end" font-family="monospace">${ymx.toFixed(0)}</text>
    <text x="${P.l - 6}" y="${(sy(ymn) + 4).toFixed(1)}" fill="${UI.COLORS.dim}" font-size="9" text-anchor="end" font-family="monospace">${ymn.toFixed(0)}</text>
    ${xt.map((t) => `<text x="${sx(t.x).toFixed(1)}" y="${H - 7}" fill="${UI.COLORS.dim}" font-size="9" text-anchor="middle" font-family="monospace">${t.label}</text>`).join('')}
    <path d="${path('b')}" fill="none" stroke="${cb}" stroke-width="1.4" stroke-linecap="round" opacity=".82"/>
    <path d="${path('a')}" fill="none" stroke="${ca}" stroke-width="1.6" stroke-linecap="round"/>
  </svg>`;
  }

  /* The seconds that the heart-rate line leaves out, by cause (C5). Empty when it leaves out none. */
  const hrAbsentNote = (r) => window.ECGSleep.gapText(r) || '';
  /* Registry id behind each agreement row of the device-HR card (Tern batch 68, A7). `evBadge`
     resolves by label; the row also carries the id as `data-metric-id`, so the binding is readable
     and the id-to-emission gate finds it (the PulseDex comparison card does the same, #10743). */
  const HR_CMP_ID = { 'Mean abs error': 'hrCmpMae', 'Correlation r': 'hrCmpCorr' };
  function renderHRValidation(r) {
    const v = DSP.validateHR(r.cvhr && r.cvhr.hrSeries, r.deviceHR, r.t0Ms);
    if (!v) {
      $('hrCard').style.display = 'none';
      return;
    }
    const overlay = v.overlay.map((o) => ({ x: o.t, a: o.ecg, b: o.dev }));
    // x-axis adapts to recording length — minutes for a short spot, hours overnight (a fixed
    // '/3600 h' rendered a 6-min clip as a useless row of "0.0h").
    const spanSec = overlay.length > 1 ? overlay[overlay.length - 1].x - overlay[0].x : 0;
    const xfmt = nightX(r, spanSec >= 5400 ? (x) => (x / 3600).toFixed(1) + 'h' : (x) => Math.round(x / 60) + 'm', 1 / 60);
    // r only MEANS agreement when HR actually varied over a long-enough window; flat/short → noise.
    const rPill = !v.rMeaningful
      ? '<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(255,255,255,.07);color:var(--text3)">flat · n/a</span>'
      : v.r >= 0.95
        ? '<span class="pill pill-green">r 0.95 or more</span>'
        : v.r >= 0.85
          ? '<span class="pill pill-yellow">r 0.85 to 0.95</span>'
          : '<span class="pill pill-red">r below 0.85</span>';
    /* The seconds that each side lost to its own limit, in the Range row (Tern #21737, C2). */
    const lost =
      v.ecgLostSec == null || v.devLostSec == null
        ? '—'
        : v.ecgLostSec === 0 && v.devLostSec === 0
          ? 'nothing left out'
          : `left out: ECG ${v.ecgLostSec} s (outside ${v.ecgLimit.join('–')}) · device ${v.devLostSec} s (outside ${v.devLimit.join('–')})`;
    /* What one drawn point rests on (C1), and the averages behind the two lines (C3). */
    const least = (key) => v.overlay.reduce((m, o) => (o[key] > 0 && o[key] < m ? o[key] : m), v.overlayStepSec);
    const basis =
      v.overlayStepSec > 1
        ? `Each point is the median of a window of ${v.overlayStepSec} s, and an empty window is a gap. The thinnest drawn window holds ${least('ecgSec')} s of ECG and ${least('devSec')} s of device values. A short burst does not show in the line, so read the max error in the table. `
        : '';
    const averages = 'The device value has two averages, one in its firmware and the 9 s median of this card, and the ECG value has only the median. ';
    $('hrBody').innerHTML = `
    <div class="tbl-scroll"><table><thead><tr><th>Metric</th><th>ECG-derived</th><th>Device HR</th><th>Difference</th></tr></thead><tbody>
    <tr><td>${evBadge('Mean HR')}Mean HR</td><td class="mono">${v.ecgMean}</td><td class="mono">${v.devMean}</td><td class="mono ${v.dMean < 2 ? 'ok' : v.dMean < 5 ? 'warn' : 'bad'}">Δ ${v.dMean} bpm</td></tr>
    <tr><td>Range (bpm)</td><td class="mono">${v.ecgMin}–${v.ecgMax}</td><td class="mono">${v.devMin}–${v.devMax}</td><td>${lost}</td></tr>
    <tr data-metric-id="${HR_CMP_ID['Mean abs error']}"><td>${evBadge('Mean abs error')}Mean abs error</td><td class="mono" colspan="2">${v.mae} bpm <span style="color:var(--text3)">(max ${v.maxErr}${v.coverage != null ? ` · over ${v.n.toLocaleString('en-US')} of ${v.comparableSec.toLocaleString('en-US')} s` : ''})</span></td><td>${v.mae < 2 ? '<span class="pill pill-green">below 2 bpm</span>' : v.mae < 5 ? '<span class="pill pill-yellow">2 to 5 bpm</span>' : '<span class="pill pill-red">5 bpm or more</span>'}</td></tr>
    <tr data-metric-id="${HR_CMP_ID['Correlation r']}"><td>${evBadge('Correlation r')}Correlation r</td><td class="mono" colspan="2">${v.rMeaningful ? v.r : '—'}</td><td>${rPill}</td></tr>
    </tbody></table></div>
    <div class="mini-h" style="margin-top:12px">HR across the recording <span class="mini-sub"><span style="color:${UI.COLORS.teal}">●</span> ECG-derived&nbsp;&nbsp;<span style="color:${UI.COLORS.amber}">●</span> device</span></div>
    ${dualLineSVG(overlay, { ca: UI.COLORS.teal, cb: UI.COLORS.amber, xfmt })}
    <div class="q-note" style="margin-top:8px">A smoothed trend. For the intervals, see <a href="#valCard" style="color:${UI.COLORS.teal}">Device RR comparison</a>. ${r.source === 'synthetic' ? '<b>Device HR here is the synthetic ground truth.</b> ' : ''}${!v.rMeaningful ? 'HR stayed near-constant over this window (spread ' + v.spreadE + '/' + v.spreadD + ' bpm), so the correlation has no meaning. Read the mean Δ and the RR card.' : v.r >= 0.9 && v.mae < 3 ? '<b>The heart rate from this ECG follows the value of the strap.</b>' : 'A low r with a small mean Δ usually means a flat heart rate, not missed beats. Confirm it on the RR card.'} ${hrAbsentNote(r)}<details class="how"><summary>Details</summary>${basis}${averages}</details></div>`;
    /* 🎫 — the card had no disc and no row badge, while the seven sibling chart cards above all
       call `_chartCardBadge` (`:935-1084`). Four of this table's five row labels resolve in
       `ECG_REGISTRY`; `Mean RR` carries the card. The remaining labels stay BARE on purpose:
       `Range (bpm)` renders min–max, i.e. two separately-registered metrics in one field, which
       is the exact rationale `oxydex-registry.js` gives for denying `hr range`, and
       `Mean abs error` / `Correlation r` are agreement statistics that no node registry grades.
       `badgeForLabel`'s fallback would hand each of them a FABRICATED `experimental` disc with no
       cite, which §🎫 rates graver than the missing badge. A tier is a node fact: it is registered
       deliberately, or the label stays bare. Measured and escalated 2026-12-01 (board #10741). */
    _chartCardBadge('hrBody', 'Mean HR');
    $('hrCard').style.display = 'block';
  }

  function renderACCComparison(r) {
    const a = _accReady.has(r) ? _accReady.get(r) : DSP.accAnalyze(r.deviceACC, r.accFs, r.t0Ms, DSP.axisEndSec(r), r.epochs, r.deviceACC && r.deviceACC._accFsSource);
    if (!a) {
      $('accCard').style.display = 'none';
      return;
    }
    // breathing tie: ACC-derived resp vs ECG-derived (EDR / Lomb) respiration
    const edrResp = r.crc && r.crc.respFromEDR ? r.crc.respFromEDR : r.respRate || null;
    /* ECGDex derives breathing in two ways, and "EDR" named both. The chip says which one it shows. */
    const edrSource = r.crc && r.crc.respFromEDR ? 'R-peak amplitude' : 'heart-rate spectrum';
    const accResp = a.respConfident ? a.respRate : null;
    const dResp = edrResp != null && accResp != null ? +Math.abs(accResp - edrResp).toFixed(1) : null;
    const respPill =
      dResp == null
        ? ''
        : dResp < 2
          ? '<span class="pill pill-green">below 2 br/min</span>'
          : dResp < 4
            ? '<span class="pill pill-yellow">2 to 4 br/min</span>'
            : '<span class="pill pill-red">4 br/min or more</span>';
    // posture
    const shares = UI.postureShares(a.postureBreakdown);
    const longPosture = shares.length > 1;
    // left and right share one name here, but not one tilt
    const oneTilt = (a.postureBreakdown || []).length <= 1;
    /* A mean gravity direction over several positions is the position of nobody, so a night with more
       than one position is named by its largest share, and the tilt stands only where one holds. */
    const posture = UI.postureHeadline(a.posture, shares);
    const posturePills = longPosture ? shares.map((p) => `<div class="gang-pill">${evBadge('Body position')}${p.label} <b>${p.pct}%</b></div>`).join('') : '';
    // motion tie: how many high-motion epochs fall in Wake/REM (vs deep/light)
    const stageAt = {};
    (r.stages || []).forEach((s) => (stageAt[s.tMin.toFixed(1)] = s.stage));
    /* ∅ — an UNPLACED motion stream cannot say WHICH epoch it observed, so `highMotionEpochs`
       is null. An empty list would read as "no movement", a measurement this stream never made. */
    const hiPlaced = Array.isArray(a.highMotionEpochs);
    const hi = hiPlaced ? a.highMotionEpochs : [];
    const inWakeREM = hi.filter((t) => ['Wake', 'REM'].includes(stageAt[t.toFixed(1)])).length;
    const stagePct = hi.length ? Math.round((inWakeREM / hi.length) * 100) : 0;
    /* A recording under 90 min or in motion gives no surge index, so its trace has no surge marks. */
    const surgeMin = r.longRec && !r.ambulatory && r.cvhr && r.cvhr.events ? r.cvhr.events.map((e) => e.sec / 60) : [];
    const nearSurge = hi.filter((t) => surgeMin.some((m) => Math.abs(m - t) < 5)).length;

    // motion graph — always rendered when ACC present (fixed-bin, works for short spots too)
    let motionChart = '';
    if (a.motionSeries && a.motionSeries.length >= 3) {
      const span = a.durMin;
      motionChart =
        `<div class="mini-h" style="margin-top:14px">Motion / movement trace <span class="mini-sub">de-gravitated accel · ${a.nSamples.toLocaleString()} samples @ ${_fsReadable(a.accFs)} Hz${surgeMin.length ? ' · purple ticks = CVHR surges' : ''}</span></div>` +
        UI.lineChart(UI.breakAtGaps(a.motionSeries, 0, true), UI.COLORS.teal, {
          W: 680,
          H: 140,
          label: 'Movement through the recording',
          ymn: 0,
          med: a.motionMedian,
          hatchWhy: 'no motion data',
          marks: surgeMin.map((m) => m),
          xfmt: nightX(r, (x) => (span > 90 ? (x / 60).toFixed(1) + 'h' : x.toFixed(0) + 'm'))
        });
    } else {
      motionChart = `<div class="q-note" style="margin-top:10px">Motion trace needs a longer recording to plot — current sample is too short.</div>`;
    }

    const quiet = hiPlaced && hi.length === 0;
    /* ∅ — three arms, because an absent placement is not a quiet night. */
    const motionTie = !hiPlaced
      ? `<b>Motion:</b> this motion stream has no measured placement against the ECG (${a.alignReason}), so no epoch tie is stated.`
      : quiet
        ? '<b>Motion:</b> little movement in this recording — consistent with a still, ' + posture.toLowerCase() + ' measurement.'
        : `<b>Motion:</b> ${hi.length} high-motion epoch${hi.length > 1 ? 's' : ''} — <b>${stagePct}%</b> in Wake/REM (where movement is expected)${nearSurge ? `, ${nearSurge} within 5 min of a CVHR surge` : ''}.`;
    /* Built FIRST because it computes (and caches on `r._accEx`) the paired-epoch agreement the note
       below must quote — the alternative was a second heavy pass over the whole ACC record. */
    const extraCards = accExtraCards(r);
    const ag = r._accEx && r._accEx.agreement;
    $('accBody').innerHTML =
      `
    <div class="acc-posture">
      <div class="acc-posture-main">
        <svg class="ic acc-posture-icon" aria-hidden="true"><use href="#i-person"/></svg>
        <div>
          <div class="acc-posture-label">${evBadge('Body position')}${posture}</div>
          <div class="acc-posture-sub">body position${oneTilt ? ` · tilt ${a.tiltDeg}° from horizontal` : ''}${a.postureTransitions ? ` · ${a.postureTransitions} position change${a.postureTransitions > 1 ? 's' : ''}` : ''}</div>
        </div>
      </div>
      ${longPosture ? `<div class="gang-summary" style="margin:0">${posturePills}</div>` : ''}
    </div>
    <div class="gang-summary">
      <div class="gang-pill">${evBadge('ACC breathing')}<b>ACC breathing ${accResp != null ? accResp + ' br/min' : '—'}</b>${accResp != null ? ' · quietest stretch, axis ' + a.respAxis : ' (motion-limited)'}</div>
      ${edrResp != null ? `<div class="gang-pill">${evBadge('ECG/EDR breathing')}ECG/EDR breathing <b>${edrResp}</b> br/min · from the ${edrSource}${r.crc && r.crc.respFromEDR ? ', whole recording' : ''}</div>` : ''}
      ${dResp != null ? `<div class="gang-pill" style="border-color:${dResp < 2 ? UI.COLORS.green : dResp < 4 ? UI.COLORS.amber : UI.COLORS.red}">${evBadge('Δ br/min')}Δ ${dResp} br/min ${respPill}</div>` : ''}
    </div>
    ${motionChart}
    <div class="q-note" style="margin-top:8px">${r.source === 'synthetic' ? '<b>ACC here is synthetic ground truth.</b> ' : ''}${motionTie}
      <details class="how"><summary>Details</summary><b>Posture</b> comes from the direction of gravity${oneTilt ? ` (tilt ${a.tiltDeg}° → ${posture}). The name depends on how the sensor sits; the tilt angle does not.` : ', one name per epoch, and the card names the largest share. The name depends on how the sensor sits.'}
      <b>${evBadge('RRacc–EDR Agreement')}Breathing</b> compares chest movement with the ECG-derived rate (EDR). ${
        ag
          ? `Across <b>${ag.n}</b> paired 5-min epochs the 95% limits of agreement are <b>${ag.loa[0]} … ${ag.loa[1] >= 0 ? '+' : ''}${ag.loa[1]}</b> br/min (bias ${ag.meanDelta > 0 ? '+' : ''}${ag.meanDelta}), and <b>${ag.disagreeRate}%</b> of epochs differ by more than 3 br/min. Over 45 real nights this comparison does not establish agreement (median r 0.07, limits −4 … +7.5 br/min), so neither rate confirms the other.`
          : 'Too few paired epochs to state agreement — no agreement claim is made.'
      }${dResp != null ? ` The two rates above differ by ${dResp} br/min. The chest rate covers only the quietest two minutes. This is thus no test of agreement. The ECG rate comes from the ${edrSource}.` : ''}</details></div>` +
      extraCards;
    $('accCard').style.display = 'block';
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ACC FULL PIPELINE SUB-CARDS — RRacc · EDR agreement · sleep-stage
  //  consensus · step count & gait. Appended inside #accBody, below the
  //  posture/breathing/motion block. Tier-gated per the build brief.
  // ════════════════════════════════════════════════════════════════════════
  function accExtraCards(r) {
    const ex = r._accEx || DSP.accExtras(r.deviceACC, r.accFs, r.t0Ms, DSP.axisEndSec(r), r.epochs, r.stages);
    if (!ex) return '';
    r._accEx = ex; // cache for the JSON export (avoid a 2nd heavy pass over a large ACC)
    window.accRRacc = ex.rracc;
    window.accSteps = ex.gait;
    window.accAgreement = ex.agreement;
    window.accConsensus = ex.consensus;
    return _accCardRR(ex, r) + _accCardAgreement(ex, r) + _accCardConsensus(ex, r) + _accCardGait(ex, r);
  }
  function _fmtAxisMin(m, durMin) {
    return durMin > 90 ? (m / 60).toFixed(1) + 'h' : m.toFixed(0) + 'm';
  }
  function _fmtEpochClock(r, tMin) {
    if (r && r.t0Ms != null) {
      const d = new Date(r.t0Ms + tMin * 60 * 1000),
        p = (x) => String(x).padStart(2, '0');
      return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
    }
    return tMin.toFixed(0) + 'm';
  }
  /* The time axis of a night chart reads the time of day, as the lanes of the first page do. A short recording, or
     one with no start time, keeps the time since its start (`was`). `unit` is the minutes in one step of x. */
  function nightX(r, was, unit) {
    if (!(r && r.longRec && r.t0Ms != null)) return was;
    const at = (x) => _fmtEpochClock(r, x * (unit || 1));
    /* The full clock steps between two values of x. `UI.axisStops` puts the labels there. */
    at.full = (a, b, most) => (window.ECGHrv ? window.ECGHrv.clockTicks(r.t0Ms, a, b, (unit || 1) * 60, most) : null);
    return at;
  }
  // per-5-min RRacc (median of high-confidence 30-s epochs), keyed by epoch tMin. The export's
  // timeseries.epochs[].accResp and the agreement card's night chart read this one builder.
  // one road — `ecgdex-dsp.js` owns this helper, beside the builder that is its only other caller.
  function _accRespAt(accEx, epochs) {
    return DSP.accRespAt(accEx, epochs);
  }
  function _zoneColor(c) {
    return { gray: '#6F8096', blue: UI.COLORS.blue, green: UI.COLORS.green, amber: UI.COLORS.amber, red: UI.COLORS.red }[c] || '#6F8096';
  }

  // Feature 1 card
  function _accCardRR(ex, r) {
    const s = ex.rraccSummary;
    const chart = ex.rracc.length >= 3 ? _accRRChart(ex, r) : '<div class="q-note">Recording too short to plot per-epoch RRacc.</div>';
    const summary = s
      ? `<div class="gang-summary" style="margin-top:10px">
      <div class="gang-pill">${evBadge('ACC Respiratory Rate (RRacc)')}Mean of the high-confidence epochs <b>${s.mean != null ? s.mean : '—'}${s.sd != null ? ' ± ' + s.sd : ''}</b> br/min</div>
      <div class="gang-pill">${evBadge('ACC Respiratory Rate (RRacc)')}High-confidence <b>${s.highPct}%</b> of ${s.nEpochs} epochs</div>
      <div class="gang-pill">30-s epochs · band <b>0.15–0.45 Hz</b></div>
    </div>`
      : '';
    return `<section class="section-card" data-tier="secondary" id="accRRCard">
    <div class="section-card-title">${evBadge('ACC Respiratory Rate (RRacc)')}ACC Respiratory Rate (RRacc)</div>
    ${chart}${summary}
    <div class="q-note" style="margin-top:8px">Breathing rate from chest movement, per 30 s. Grey epochs have a weak breathing signal (SNR &lt; ${DSP.rraccSnrDb} dB, the level that 5% of noise epochs reach) and count in neither the line nor the summary.</div>
  </section>`;
  }
  function _accRRChart(ex, r) {
    const at = nightX(r, (m) => _fmtAxisMin(m, ex.durMin));
    const C = UI.COLORS,
      W = UI.chartW(600),
      H = 120,
      P = { l: 42, r: 12, t: 12, b: 22 },
      pts = ex.rracc;
    const xExt = UI.extent(pts.map((p) => p.tStartMin)),
      xmn = xExt[0],
      xmx = xExt[1] || xmn + 1,
      ymn = 6,
      ymx = 30;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn || 1)) * (W - P.l - P.r);
    const sy = (y) => H - P.b - ((Math.max(ymn, Math.min(ymx, y)) - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    /* ∅ AN EXCLUDED EPOCH BREAKS THE LINE (Tern batch 68, A6). The path joined every `high` epoch to
       the next one, so it drew a measured slope across each epoch the motion gate had excluded.
       `_rrNightChart` below already lifts the pen at an absent epoch; this chart now does too. */
    const segs = [];
    let pen = false;
    for (const p of pts) {
      if (p.conf !== 'high') {
        pen = false;
        continue;
      }
      segs.push((pen ? 'L' : 'M') + sx(p.tStartMin).toFixed(1) + ' ' + sy(p.rr).toFixed(1));
      pen = true;
    }
    const line = segs.join(' ');
    const dots = pts
      .map(
        (p) =>
          `<circle cx="${sx(p.tStartMin).toFixed(1)}" cy="${sy(p.rr).toFixed(1)}" r="${p.conf === 'high' ? 1.7 : 1.4}" fill="${p.conf === 'high' ? C.teal : C.dim}" opacity="${p.conf === 'high' ? 0.9 : 0.45}"/>`
      )
      .join('');
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" style="width:100%;height:auto">
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${C.axis}"/>
    ${[10, 20, 30].map((t) => `<text x="${P.l - 6}" y="${(sy(t) + 3).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${t}</text>`).join('')}
    ${line ? `<path d="${line}" fill="none" stroke="${C.teal}" stroke-width="1.4" stroke-linejoin="round"/>` : ''}
    ${dots}
    ${UI.axisStops(xmn, xmx, W - P.l - P.r, at)
      .map((t) => `<text x="${sx(t.x).toFixed(1)}" y="${H - 6}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${t.label}</text>`)
      .join('')}
  </svg>`;
  }
  // Feature 2 card
  function _accCardAgreement(ex, r) {
    const ag = ex.agreement;
    let body;
    if (!ag) {
      body = `<div class="q-note"><span class="pill pill-gray">No EDR available</span> Needs both ECG-derived respiration (EDR) epochs and confident RRacc epochs to compare.</div>`;
    } else {
      /* ∅ A refused r is not a low one: `null < 0.65` is TRUE, so the note below explained a low r that
         does not exist. The verdict reads the mean absolute error, the one rule of the export. */
      const _rKnown = ag.r != null && isFinite(ag.r);
      const verdict = DSP.edrAgreementVerdict(ag);
      const pill =
        verdict === 'strong'
          ? '<span class="pill pill-green">mean error up to 1.5 br/min</span>'
          : verdict === 'moderate'
            ? '<span class="pill pill-yellow">mean error 1.5 to 3 br/min</span>'
            : '<span class="pill pill-red">mean error above 3 br/min: check the sensor contact</span>';
      /* THE SPAN IS THE QUANTITY, NOT THE MAE (residue 2026-11-11). This note called the limits
         "tight" and said the two methods "agree closely" behind an `ag.mae <= 2.0` gate — the mean
         absolute error, never the width of the interval printed beside the claim. A night with
         limits of −5.1 … +4.6 br/min, a span of 9.7, passed that gate and read as close agreement.
         The gate is the span itself now, held against this card's own disagreement threshold
         (|Δ| > 3 br/min, so a 6 br/min span), and each branch states the span it measured. */
      const loaHi = ag.loa ? (ag.loa[1] >= 0 ? '+' : '') + ag.loa[1] : null;
      const loaSpan = ag.loa ? +(ag.loa[1] - ag.loa[0]).toFixed(1) : null;
      const narrowNote = !(_rKnown && ag.r < 0.65 && loaSpan != null)
        ? ''
        : loaSpan <= 6
          ? `<div class="q-note" style="margin-top:6px;color:var(--text2)">The correlation is low, which a <b>narrow EDR range</b> can cause. The 95% limits of agreement span <b>${loaSpan}</b> br/min (${ag.loa[0]} … ${loaHi}), within the 6 br/min that ±3 br/min allows.</div>`
          : `<div class="q-note" style="margin-top:6px;color:var(--text2)">The correlation is low, which a <b>narrow EDR range</b> can cause. The 95% limits of agreement span <b>${loaSpan}</b> br/min (${ag.loa[0]} … ${loaHi}), wider than the 6 br/min that ±3 br/min allows, so this card claims no close agreement.</div>`;
      const rAbsentNote = _rKnown
        ? ''
        : `<div class="q-note" style="margin-top:6px;color:var(--text2)">No Pearson r for this night: ${ag.rReason || 'the correlation was not computable from these pairs'}. Judge agreement by the mean Δ and the limits of agreement.</div>`;
      const evg = (lbl) => {
        const b = evBadge(lbl);
        return b ? '<span style="margin-right:5px">' + b + '</span>' : '';
      };
      body = `<div class="acc-stat-row">
        <div class="acc-stat"><div class="acc-stat-v">${_rKnown ? ag.r.toFixed(2) : '—'}</div><div class="acc-stat-l">${evg('Pearson r')}Pearson r</div></div>
        <div class="acc-stat"><div class="acc-stat-v">${ag.mae.toFixed(1)}</div><div class="acc-stat-l">${evg('MAE br/min')}MAE br/min</div></div>
        <div class="acc-stat"><div class="acc-stat-v">${ag.disagreeRate}%</div><div class="acc-stat-l">${evg('Disagreement')}Disagreement</div></div>
        <div class="acc-stat"><div class="acc-stat-v">${ag.meanDelta > 0 ? '+' : ''}${ag.meanDelta.toFixed(1)}</div><div class="acc-stat-l">${evg('Mean Δ (bias)')}Mean Δ (bias)</div></div>
      </div>
      <div style="margin:8px 0 2px">${pill} <span class="acc-pill-note">${ag.n} paired 5-min epochs · |Δ| &gt; 3 br/min flagged as disagreement</span></div>
      ${narrowNote}${rAbsentNote}
      <div class="acc-two"><div>${_rrNightChart(ex, r)}</div><div>${_blandAltman(ag)}</div></div>`;
    }
    return `<section class="section-card" data-tier="secondary" id="accAgreementCard">
    <div class="section-card-title">${evBadge('RRacc vs EDR Agreement')}RRacc vs EDR Agreement</div>
    <div class="q-note" style="margin-bottom:8px"><b>Source of EDR on this card:</b> the breathing peak of the heart-rate spectrum in each 5-min epoch (respiratory sinus arrhythmia). “Breathing rate from R-peak height” on the Sleep &amp; Surges page is a different estimate.</div>
    ${body}
    <div class="q-note" style="margin-top:8px">Movement in either signal can cause disagreement; compare the motion trace above. <details class="how"><summary>Details</summary>Bland–Altman: x is the mean of the pair, y = RRacc − EDR. The dashed lines are the bias (blue) and the limits of agreement, ±1.96 SD (grey). Both axes contain EDR, so epochs with one RRacc value lie on a line of slope −2; such lines mean a quantised RRacc, not physiology. RRacc is the median of the confident 30-s epochs in each 5 min. A gap is an epoch with no value.</details></div>
  </section>`;
  }
  function _rrNightChart(ex, r) {
    const C = UI.COLORS,
      W = UI.chartW(600),
      H = 181,
      P = { l: 42, r: 12, t: 12, b: 22 };
    const eps = (r && r.epochs) || [];
    const accAt = _accRespAt(ex, eps);
    const rows = eps.map((e) => ({ t: e.tMin, edr: e.resp > 0 ? e.resp : null, acc: accAt[e.tMin.toFixed(1)] != null ? accAt[e.tMin.toFixed(1)] : null }));
    const vals = [];
    rows.forEach((p) => {
      if (p.edr != null) vals.push(p.edr);
      if (p.acc != null) vals.push(p.acc);
    });
    if (rows.length < 3 || vals.length < 3) return '';
    const yExt = UI.extent(vals),
      xmn = rows[0].t,
      xmx = rows[rows.length - 1].t || xmn + 1,
      ymn = Math.floor(yExt[0]) - 1,
      ymx = Math.ceil(yExt[1]) + 1;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn || 1)) * (W - P.l - P.r);
    const sy = (y) => H - P.b - ((y - ymn) / (ymx - ymn || 1)) * (H - P.t - P.b);
    // an absent epoch breaks the line: a gap is drawn as a gap, also when a refused epoch has no row
    const line = UI.breakAtGaps(rows.map((p) => ({ x: p.t, p })));
    const path = (k) => {
      let d = '',
        pen = false;
      for (const { p } of line) {
        if (!p || p[k] == null) {
          pen = false;
          continue;
        }
        d += (pen ? 'L' : 'M') + sx(p.t).toFixed(1) + ' ' + sy(p[k]).toFixed(1);
        pen = true;
      }
      return d;
    };
    const step = Math.max(1, Math.round((ymx - ymn) / 3));
    const ticks = [];
    for (let v = Math.ceil(ymn); v <= ymx; v += step) ticks.push(v);
    const mono = 'font-family="IBM Plex Mono,monospace"';
    const evg = (lbl) => {
      const b = evBadge(lbl);
      return b ? '<span style="margin-right:5px">' + b + '</span>' : '';
    };
    return `<div class="acc-pill-note" style="margin:10px 0 2px"><b>Across the night</b> · br/min per 5-min epoch ·
      <span style="color:${C.teal}">${evg('ACC Resp Rate')}RRacc</span> ·
      <span style="color:${C.blue}">${evg('Resp Rate')}EDR</span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="RRacc and EDR breathing rate across the night" style="width:100%;height:auto">
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${C.axis}"/>
    ${ticks.map((v) => `<line x1="${P.l}" y1="${sy(v).toFixed(1)}" x2="${W - P.r}" y2="${sy(v).toFixed(1)}" stroke="${C.grid}"/><text x="${P.l - 6}" y="${(sy(v) + 3).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" ${mono}>${v}</text>`).join('')}
    <path d="${path('edr')}" fill="none" stroke="${C.blue}" stroke-width="1.6" stroke-linejoin="round" opacity=".9"/>
    <path d="${path('acc')}" fill="none" stroke="${C.teal}" stroke-width="1.4" stroke-linejoin="round"/>
    ${UI.axisStops(
      xmn,
      xmx,
      W - P.l - P.r,
      nightX(r, (x) => _fmtEpochClock(r, x))
    )
      .map((t) => `<text x="${sx(t.x).toFixed(1)}" y="${H - 6}" fill="${C.dim}" font-size="9" text-anchor="middle" ${mono}>${t.label}</text>`)
      .join('')}
  </svg>`;
  }
  function _blandAltman(ag) {
    /* ∅ NO LIMITS, NO PLOT (Tern batch 68, A12). `ag.loa[0]` threw on a null `loa`, and
       `Math.min.apply(null, [])` is Infinity, which drew every coordinate as NaN. */
    if (!ag || !Array.isArray(ag.loa) || !Array.isArray(ag.ba) || !ag.ba.length) return '';
    const C = UI.COLORS,
      W = 420,
      H = 178,
      P = { l: 44, r: 14, t: 14, b: 28 };
    const ms = ag.ba.map((p) => p.mean),
      ds = ag.ba.map((p) => p.diff);
    const msExt = UI.extent(ms),
      dsExt = UI.extent(ds),
      xmn = msExt[0] - 1,
      xmx = msExt[1] + 1;
    const dmax = Math.max(3, Math.ceil(Math.max(Math.abs(dsExt[0]), Math.abs(dsExt[1]), Math.abs(ag.loa[0]), Math.abs(ag.loa[1])) + 0.5));
    const ymn = -dmax,
      ymx = dmax;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn || 1)) * (W - P.l - P.r);
    const sy = (y) => H - P.b - ((y - ymn) / (ymx - ymn || 1)) * (H - P.t - P.b);
    const dots = ag.ba.map((p) => `<circle cx="${sx(p.mean).toFixed(1)}" cy="${sy(p.diff).toFixed(1)}" r="2.4" fill="${C.teal}" opacity=".8"/>`).join('');
    const loaL = ag.loa
      .map(
        (l) =>
          `<line x1="${P.l}" y1="${sy(l).toFixed(1)}" x2="${W - P.r}" y2="${sy(l).toFixed(1)}" stroke="${C.dim}" stroke-dasharray="3 4" opacity=".6"/><text x="${W - P.r}" y="${(sy(l) - 3).toFixed(1)}" fill="${C.dim}" font-size="8" text-anchor="end" font-family="IBM Plex Mono,monospace">${l > 0 ? '+' : ''}${l}</text>`
      )
      .join('');
    return `<div class="acc-pill-note" style="margin:10px 0 2px"><b>Difference against the mean</b> · blue dashed line: mean difference · grey dashed lines: limits of agreement</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Difference of RRacc and EDR against their mean" style="width:100%;height:auto">
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${C.axis}"/>
    <line x1="${P.l}" y1="${sy(0).toFixed(1)}" x2="${W - P.r}" y2="${sy(0).toFixed(1)}" stroke="${C.axis}"/>
    ${loaL}
    <line x1="${P.l}" y1="${sy(ag.meanDelta).toFixed(1)}" x2="${W - P.r}" y2="${sy(ag.meanDelta).toFixed(1)}" stroke="${C.blue}" stroke-dasharray="5 4" opacity=".75"/>
    ${dots}
    <text x="${P.l - 6}" y="${(sy(ymx) + 3).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">+${dmax}</text>
    <text x="${P.l - 6}" y="${(sy(ymn) + 3).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">−${dmax}</text>
    <text x="${P.l - 6}" y="${(sy(0) + 3).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">0</text>
    <text x="${((P.l + W - P.r) / 2).toFixed(0)}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">mean of RRacc &amp; EDR (br/min) · Δ on y</text>
    <text class="ba-x" x="${P.l}" y="${H - 7}" fill="${C.dim}" font-size="9" font-family="IBM Plex Mono,monospace">${xmn.toFixed(1)}</text>
    <text class="ba-x" x="${W - P.r}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${xmx.toFixed(1)}</text>
  </svg>`;
  }
  // Feature 3 card
  function _accCardConsensus(ex, r) {
    const co = ex.consensus;
    let body;
    if (!co) {
      /* The card names the cause it has. It named a missing stage series for every absence, also for a
         night whose stages were there and whose accelerometer showed no movement range. */
      const why = {
        'no-motion-range': [
          'No movement range',
          'Too few 5-minute epochs of this night moved, or most of them did. The accelerometer cannot tell a moving epoch from a still one, so it gives no vote. That says nothing against the stage series.'
        ],
        'no-motion-data': ['No motion data', 'No 5-minute epoch holds enough accelerometer samples to vote.'],
        'too-few-votes': ['Too few votes', 'Fewer than three epochs hold both a stage and a clear motion vote.']
      }[ex.consensusReason];
      if (why) body = `<div class="q-note"><span class="pill pill-gray">${why[0]}</span> ${why[1]}</div>`;
      else if (ex.off == null) body = `<div class="q-note"><span class="pill pill-gray">Not aligned</span> The accelerometer stream has no place on the ECG clock, so no epoch can be compared.</div>`;
      else
        body = `<div class="q-note"><span class="pill pill-gray">No HRV staging available</span> Sleep-stage consensus needs the stage series of the built-in network, which unlocks on overnight (≥ 90 min) recordings.</div>`;
    } else {
      const pill =
        co.rate >= 85
          ? '<span class="pill pill-green">85 % or more</span>'
          : co.rate >= 70
            ? '<span class="pill pill-yellow">70 to 85 %</span>'
            : '<span class="pill pill-red">below 70 %: review the sleep estimate</span>';
      const conflictBlock = co.nConflict
        ? `<details class="acc-details"><summary>${co.nConflict} conflict${co.nConflict > 1 ? 's' : ''} — show timestamps &amp; direction</summary>
          <div class="acc-conflict-list">${co.conflicts.map((c) => `<div class="acc-conflict-row"><span class="ge-t">${_fmtEpochClock(r, c.tMin)}</span><span>${c.dir}</span></div>`).join('')}</div></details>`
        : `<div class="q-note" style="margin-top:6px">No epochs where the motion vote contradicts the HRV stage.</div>`;
      body = `<div class="acc-consensus-hero">
        <div class="acc-consensus-val">${co.rate}%</div>
        <div><div class="acc-consensus-lbl">staging consensus</div><div class="acc-consensus-sub">${co.nVoted != null ? co.nVoted : co.n} epochs where the ACC voted${co.nAbstained ? ` · ${co.nAbstained} ambiguous (abstained)` : ''} · ${co.nConflict} conflict${co.nConflict === 1 ? '' : 's'}</div></div>
        ${pill}
      </div>${conflictBlock}`;
    }
    return `<section class="section-card" data-tier="secondary" id="accStagingCard">
    <div class="section-card-title">${evBadge('Sleep-Stage Consensus (ACC Motion Vote)')}Sleep-Stage Consensus (ACC Motion Vote)</div>
    ${body}
    <div class="q-note" style="margin-top:8px">Motion votes Wake (&gt; 20), Ambiguous (5–20) or Sleep (&lt; 5) on a 0–100 scale, and each vote is checked against the sleep stage. A conflict can be a leg movement, a brief arousal or a moved sensor.</div>
  </section>`;
  }
  // Feature 4 card
  function _accCardGait(ex, r) {
    const g = ex.gait;
    if (!g || !g.walking) {
      /* ∅ — `lowfs` is the detector refusing to look, so the card may not print the conclusion of a
         detector that looked. "No walking detected" and "a still / sleep recording" are both
         measurements; at `lowfs` the count is null and the card says UNMEASURED instead. */
      const unmeasured = !!(g && g.reason === 'lowfs');
      const reason = unmeasured ? `ACC sampled at ${_fsReadable(g.accFs)} Hz — gait needs ≥ 7 Hz to resolve the 0.5–3.5 Hz step band. ` : '';
      const tail = unmeasured
        ? 'Step count and gait are unmeasured for this recording, not zero.'
        : g && g.totalSteps
          ? `${g.totalSteps} candidate steps (&lt; 50 threshold).`
          : 'Consistent with a still / sleep recording.';
      return `<section class="section-card" data-tier="primary" id="accGaitCard">
      <div class="section-card-title">Step Count &amp; Gait</div>
      <div class="q-note"><span class="pill pill-gray">${unmeasured ? 'Steps not measured' : 'No walking detected'}</span> ${reason}${tail}</div>
    </section>`;
    }
    const zoneBar = `<div class="acc-zonebar">${g.zonePct
      .filter((z) => z.pct > 0)
      .map((z) => `<div class="acc-zone-seg" style="width:${z.pct}%;background:${_zoneColor(z.col)}" title="${z.zone} ${z.pct}%">${z.pct >= 10 ? z.pct + '%' : ''}</div>`)
      .join('')}</div>
    <div class="acc-zone-legend">${g.zonePct.length ? evBadge('Total steps') : ''}${g.zonePct.map((z) => `<span><i style="background:${_zoneColor(z.col)}"></i>${z.zone} ${z.pct == null ? '—' : z.pct + '%'}</span>`).join('')}</div>${
      g.zoneMinutesCovered < g.zoneMinutes ? `<div class="q-note">Shares of the ${g.zoneMinutesCovered} minutes with a full signal, of ${g.zoneMinutes}. The other minutes have a hole.</div>` : ''
    }`;
    const cad =
      g.cadEpochs.length >= 3
        ? `<div class="mini-h" style="margin-top:14px">${evBadge('Total steps')}Cadence <span class="mini-sub">steps / min · per 60-s epoch</span></div>${UI.lineChart(
            g.cadEpochs.map((c) => ({ x: c.tMin, y: c.cadence })),
            UI.COLORS.amber,
            { W: 600, H: 120, label: 'Steps per minute through the recording', ymn: 0, xfmt: nightX(r, (x) => (ex.durMin > 90 ? (x / 60).toFixed(1) + 'h' : x.toFixed(0) + 'm')) }
          )}`
        : '';
    const bouts = g.bouts.length
      ? `<details class="acc-details"><summary>${evBadge('Total steps')}${g.bouts.length} walking bout${g.bouts.length > 1 ? 's' : ''} — show table</summary>
        <div class="tbl-scroll"><table class="acc-bout-tbl"><thead><tr><th>Start</th><th>Duration</th><th>Steps</th><th>Mean cadence</th><th>Cadence CV%</th></tr></thead>
        <tbody>${g.bouts.map((b) => `<tr><td>${_fmtEpochClock(r, b.startMin)}</td><td>${b.durSec}s</td><td>${b.steps}</td><td>${b.cadence}/min</td><td>${b.cadenceCV}%</td></tr>`).join('')}</tbody></table></div></details>`
      : '';
    return `<section class="section-card" data-tier="primary" id="accGaitCard">
    <div class="section-card-title">Step Count &amp; Gait</div>
    <div class="metric-hero" style="margin-bottom:14px"><div class="m-label">${evBadge('Total steps')}Total steps</div><div class="m-val" style="color:${UI.COLORS.amber}">${g.totalSteps.toLocaleString()}</div><div class="m-unit">${g.bouts.length} bout${g.bouts.length === 1 ? '' : 's'} · ACC @ ${g.accFs} Hz</div></div>
    ${zoneBar}
    ${cad}
    ${bouts}
    <div class="q-note" style="margin-top:8px">Steps come from vertical acceleration (0.5–3.5 Hz, ≥ 250 ms apart). One chest sensor cannot tell left from right. Cadence CV% shows how regular the gait is. A strong pulse of the heart on the chest, or a vibration of about 2 Hz, as in a vehicle, can also count as steps.</div>
  </section>`;
  }

  function renderGanglior(r) {
    const ev = r.events;
    $('gangCount').textContent = ev.length;
    const surges = ev.filter((e) => e.impulse === 'autonomic_surge');
    /* ∅ THE SAMPLE LINE SHOWS A REAL EVENT OR NOTHING (Tern batch 68, A10). With no event the card
       printed the literals `02:14:31` and `0.82`, a stamp and a confidence that no recording made.
       It also took `t` from the first event and `conf` from the first surge, so one sample could
       mix two events. */
    const sample = surges[0] || ev[0] || null;
    /* Each pill counts its own impulse. "Every event that is not a surge" named 27 movements as
       stage transitions on a nap that was never staged (JAY-ECG-4). */
    const nStage = ev.filter((e) => /^stage_/.test(e.impulse)).length,
      nMove = ev.filter((e) => e.impulse === 'movement_onset').length;
    /* A file with no clock holds each event's distance from its first sample, so the row prints
       that. `null` as a time told the reader nothing (JAY-ECG-2). */
    const elapsed = (s) => {
      const n = Math.round(s),
        p = (x) => String(x).padStart(2, '0');
      return '+' + (n >= 3600 ? Math.floor(n / 3600) + ':' + p(Math.floor(n / 60) % 60) : Math.floor(n / 60)) + ':' + p(n % 60);
    };
    const evTime = (e) => (e.t != null ? e.t : Number.isFinite(e._sec) ? elapsed(e._sec) : '—');
    const noClock = ev.some((e) => e.t == null);
    $('gangBody').innerHTML = `
    <div class="gang-summary">
      <div class="gang-pill"><b>${surges.length}</b> autonomic_surge</div>
      ${nStage ? `<div class="gang-pill"><b>${nStage}</b> stage transitions</div>` : ''}
      ${nMove ? `<div class="gang-pill"><b>${nMove}</b> movement_onset</div>` : ''}
      <div class="gang-pill">node <b>ECGDex</b></div>
    </div>
    <div class="gang-stream">${ev
      .slice(0, 160)
      .map((e) => {
        const isS = e.impulse === 'autonomic_surge';
        return `<div class="gang-ev ${isS ? 'surge' : ''}"><span class="ge-t">${evTime(e)}</span><span class="ge-imp">${e.impulse}</span><span class="ge-meta">${e.meta && e.meta.ampBpm ? 'Δ' + e.meta.ampBpm + ' bpm / ' + e.meta.periodSec + 's' + (e.meta.position && e.meta.position !== 'unknown' ? ' · ' + e.meta.position : '') : ''}</span><span class="ge-conf" title="a score from a simple rule, not the signal quality">conf ${e.conf == null ? '—' : e.conf}</span></div>`;
      })
      .join('')}${ev.length > 160 ? `<div class="gang-more">+ ${ev.length - 160} more in JSON export</div>` : ''}</div>
    <div class="q-note">${sample ? `Canonical bus shape: <code>{ "t":${sample.t == null ? 'null' : `"${sample.t}"`}, "impulse":"${sample.impulse}", "node":"ECGDex", "conf":${sample.conf == null ? 'null' : sample.conf} }</code>.` : ''}${noClock ? ' The file has no start time, so each time above counts from the first sample.' : ''} The Integrator compares these events with oxygen desaturations from OxyDex. Neither shows sleep apnea alone.</div>`;
    $('gangSection').style.display = 'block';
  }

  /* A MEASURED SAMPLE RATE IS NOT A LABEL (residue 2026-11-11). `r.fs` is measured from the
     stamps, so a real H10 night reads 130.01450262176357 Hz, and three reader surfaces printed
     every digit of it. Two decimals still carry the deviation from the nominal 130 Hz (0.01 Hz
     is 77 ppm at this rate); the export keeps every digit at `sampleRateHz`, which is the number
     a consumer computes on. An absent rate is an em dash, never 0 (∅). */
  // one road — `ecgdex-dsp.js` owns this helper, beside the builder that is its only other caller.
  /* ── THE FILE'S OWN LENGTH, AND THE RATE'S OWN SOURCE, IN EVERY SURFACE THAT PRINTS EITHER ─────
     Tern batch 121 A1 and A2, batch 131 F1. The banner printed `durMin` — the beat-covered minutes —
     under a scope that draws the whole file, so a 60-min record whose first 40 min carry no beat read
     "20 min" beside a 60-min trace. It printed `fs` the same way, with no sign that 130 Hz was a
     fallback. Both helpers return the EMPTY STRING when the node published nothing to add, so a
     clean record keeps today's text byte for byte. */
  /* `fileSpanMin` leaves out the settling edges that the analysis cuts, so the text names them. */
  function _cutWord(r) {
    return r.settle && r.settle.applied ? ' (cut edges left out)' : '';
  }
  function _fileWord(r) {
    return r.fileSpanMin + ' min file' + _cutWord(r);
  }
  function _fileSpanWhy(r) {
    return r.fileSpanMin != null && r.durMin != null && r.uncoveredEdgeMin != null && r.uncoveredEdgeMin >= 1 ? ' of a ' + _fileWord(r) : '';
  }
  function _rateSrcWhy(r) {
    return r.fsSource === 'assumed' ? ' (assumed)' : '';
  }

  function _fsReadable(fs) {
    return DSP.fsReadable(fs);
  }

  /* The table rows whose value `analyze` nulls under `hrvAbsentReason` (the whole-record statistics). */
  const HRV_ROWS = new Set(
    'Mean HR|Mean RR|Median RR|SDNN|rMSSD|pNN50|NN50|CV|Min RR|Max RR|SD1|SD2|Guzik index|Porta index|SD1/SD2|Ellipse area|Total power|HF power|LF power|VLF power|LF/HF|HF nu|LF nu|ln(rMSSD)|Tri index|TINN|DFA α1|DFA α2|SampEn|SymDyn 0V|SymDyn 1V|SymDyn 2LV|SymDyn 2UV|MSE CI|Decel cap|Accel cap|PIP'.split(
      '|'
    )
  );
  /* The note of one metric-table row: the family refusal in place of the row's own note, for a row
     of the HRV family with no value (batch 68, row A2; `hrvFamilyWhy` keeps a spectral row off the
     three reasons that take the interval family alone). */
  const hrvRowNote = (r, m, v, n) => ((v == null || v === '—') && hrvFamilyWhy(r, m) && HRV_ROWS.has(m) ? 'unmeasured · ' + hrvFamilyWhy(r, m) : n);
  /* ∅ S3 — THE BASIS AND THE POPULATION TRAVEL WITH EVERY BAND THE SPECTRUM DREW. A night whose
     windows nearly all refused printed the same static note as a full night, so a median over two
     windows read as a median over a night. An absent band names its own refusal here, exactly as the
     resp-rate row does. A family refusal still wins, inside `renderTable`'s own mapper below. */
  function _specNote(r, v, stat) {
    if (v == null) return r.bandsAbsentReason || stat;
    if (r.specWindows == null) return stat;
    const ref = r.specRefusedWindows ? ', ' + r.specRefusedWindows + ' refused' : '';
    if (r.specBasis === 'epoch-median') return stat + ' · median over ' + r.specWindows + ' scored 5-min window' + (r.specWindows === 1 ? '' : 's') + ref;
    if (r.specBasis === 'representative-window') return stat + ' · one representative 5-min window' + ref;
    if (r.specBasis === 'whole-record') return stat + ' · whole-record transform, no 5-min window adopted' + ref;
    return stat;
  }
  function renderTable(r) {
    // the stability grade says 'good' where the rows of this table say 'ok'
    const _stabS = r.hrvStab && r.hrvStab.severity === 'good' ? 'ok' : r.hrvStab && r.hrvStab.severity;
    const D = r.morph ? r.morph.delin : null;
    /* The rMSSD row grades the whole record. `lnrmssd` is the log of the displayed rMSSD, so its row
       takes the class of that one. Both show the app estimate, or a dash when there is none. */
    const _rmRow = rmGrade(r, r.rmssd);
    const _lnRow = r.lnrmssd == null ? { cls: 'neutral', tier: 'no value' } : rmGrade(r, r.dispRm);
    const _hasRef = !!(r.ageEntered && r.expRmssd > 0);
    const _rmRef = _hasRef ? 'app estimate ' + r.expRmssd : '—';
    const _lnRef = _hasRef ? 'app estimate ' + Math.log(r.expRmssd).toFixed(2) : '—';
    const rows = [
      ['Source', r.source === 'synthetic' ? 'Synthetic ECG (demo)' : 'Raw ECG file', '—', '—', 'neutral', 'Single signal in — RR computed from ECG'],
      ['Tier', r.tier, '—', '—', 'neutral', tierText(r)],
      ['Duration', r.durMin == null ? '—' : r.durMin, 'min', '—', 'neutral', r.epochs.length + ' × 5-min epochs' + (r.fileSpanMin != null ? ' · beat-covered minutes inside a ' + _fileWord(r) : '')],
      [
        'Sample rate',
        _fsReadable(r.fs),
        'Hz',
        '130',
        'neutral',
        r.fsSource === 'assumed'
          ? '⚠ ASSUMED — no usable counter in the file, so 130 Hz is a fallback and every derived second rests on it'
          : 'Polar-H10-style chest sensor · measured rate at two decimals; the export keeps every digit · source: ' + (r.fsSource || 'unstated')
      ],
      ['Beats (NN)', r.nBeats, 'beats', '—', 'neutral', 'After SQI gate + interpolation'],
      ['Analyzable', r.analyzablePct == null ? '—' : r.analyzablePct, '%', '≥90', sc(r.analyzablePct, 90, 75), '% night above SQI threshold'],
      [
        'Correction',
        r.correctionRate == null ? '—' : r.correctionRate,
        '%',
        '<3',
        scLo(r.correctionRate, 3, 8),
        'Share of all found intervals that the filter replaced' + (UI.correctionCause(r) ? ' · ' + UI.correctionCause(r) : '')
      ],
      ['Mean SQI', r.meanSQI, '0–1', '≥0.7', sc(r.meanSQI, 0.7, 0.5), 'mean score of all beats'],
      ['— Personalised —', '', '', '', 'neutral', r.ageEntered && r.profile ? 'derived against your profile (age ' + r.profile.age + ')' : 'no age entered, so no row here is graded by age'],
      /* ANS Age table row REMOVED 2026-06-23 (BADGE-COVERAGE-AUDIT-FOLLOWUPS R9, WP-A) — see renderKPI note. */
      ['Resting HR', r.rhrEff || '—', 'bpm', restOwn(r) && r.ageEntered && r.expRHR ? 'app estimate ' + r.expRHR : '—', 'neutral', restSource(r).replace(/^./, (c) => c.toUpperCase())],
      /* The rMSSD twin of the row above — the table named only the Rest-HR copy, but this row printed
         `expRmssd` (a prior) as a target for the reader's age. Same predicate, same disclosure. */
      ['Expected rMSSD', r.ageEntered ? r.expRmssd : '—', 'ms', '—', 'neutral', r.ageEntered ? 'App estimate for the age; it grades nothing' : 'no age entered'],
      [
        'VO₂max base',
        !r.vo2Personal || r.vo2base == null ? '—' : r.vo2base,
        'ml/kg/min',
        '—',
        'neutral',
        (r.vo2Personal ? '' : (r.vo2Ask || 'enter your age or HRmax') + ' · ') +
          'Uth–Sørensen HRmax/HRrest' +
          (r.altFactor == null ? ' · alt unknown (no elevation entered)' : r.altFactor < 1 ? ' · alt ×' + r.altFactor : '')
      ],
      [
        'VO₂max adj',
        !r.vo2Personal || r.vo2adj == null ? '—' : r.vo2adj,
        'ml/kg/min',
        '—', // the old target ≥40 and the colour limits 45 and 38 had no source, so the row states neither
        'neutral',
        r.vo2Personal ? 'HRV-adjusted estimate' : r.vo2Ask || 'enter your age or HRmax'
      ],
      ...(r.vo2gt ? [['VO₂max GT', r.vo2gt, 'ml/kg/min', 'lab', 'neutral', 'Your entered ground truth']] : []),
      /* 'Apnea risk' + 'Est. AHI' rows retired 2026-07-31 (§10). The target column ('<5', 'Minimal')
         was the giveaway: those are AHI's clinical cut-points applied to a CVHR index that does not
         track AHI (r = −0.151). The index now appears as itself, with no target to miss — ONCE,
         in the CVHR/sleep block below. This position held a second, identical row until residue
         2026-11-11: one table printed `CVHR index` twice on every long non-ambulatory night. */
      ...(r.morph
        ? [
            ['— Morphology / Rhythm —', '', '', '', 'neutral', 'single lead @130 Hz · directional trends, not 12-lead'],
            [
              'PVCs (V)',
              r.morph.nPVC,
              'beats',
              'below 0.5 %',
              zeroPlain(r.morph.nPVC, scLo(r.morph.pvcBurden, 0.5, 3)),
              pv(r.morph.pvcBurden, '% burden') + ' over ' + pvN(r.morph.beatsAssessed) + ' assessed beats · wide/early + compensatory pause'
            ],
            [
              'PACs (S)',
              r.morph.nPAC,
              'beats',
              'below 0.5 %',
              zeroPlain(r.morph.nPAC, scLo(r.morph.pacBurden, 0.5, 3)),
              pv(r.morph.pacBurden, '% burden') + ' over ' + pvN(r.morph.beatsAssessed) + ' assessed beats · narrow/early'
            ],
            ['Couplets', pv(r.morph.couplets), 'count', '0', r.morph.couplets == null ? 'neutral' : r.morph.couplets > 0 ? 'warn' : 'neutral', 'Runs of exactly two PVCs'],
            ['Ventr. runs ≥3', pv(r.morph.runsGE3), 'count', '0', r.morph.runsGE3 == null ? 'neutral' : r.morph.runsGE3 > 0 ? 'bad' : 'neutral', 'NSVT flag — review if >0'],
            ['Bigeminy', pv(r.morph.bigeminyCycles), 'cycles', '—', 'neutral', 'N-V alternation'],
            ...(D.valid
              ? [
                  ['QRS duration', D.qrsDur, 'ms', '<110', D.qrsDur > 120 ? 'bad' : D.qrsDur > 110 ? 'warn' : 'neutral', 'Ventricular depolarisation width' + qrsSatNote(D)],
                  ['QT', D.qt, 'ms', '—', 'neutral', 'Q-onset → T-end (slope)' + qtWhyNote(D)],
                  [
                    'QTc (Bazett)',
                    D.qtcBazett == null ? '—' : D.qtcBazett,
                    'ms',
                    UI.qtcLimits(r.profile).range,
                    noGreen(UI.qtcSev(D.qtcBazett, UI.qtcLimits(r.profile).warn, UI.qtcLimits(r.profile).bad)),
                    'Rate-corrected QT' + UI.qtcLimits(r.profile).note + UI.qtcShortNote(D.qtcBazett, true) + qtWhyNote(D)
                  ],
                  [
                    'QTc (Fridericia)',
                    D.qtcFrid == null ? '—' : D.qtcFrid,
                    'ms',
                    UI.qtcLimits(r.profile).range,
                    noGreen(UI.qtcSev(D.qtcFrid, UI.qtcLimits(r.profile).warn, UI.qtcLimits(r.profile).bad)),
                    'Less rate-biased' + UI.qtcLimits(r.profile).note + UI.qtcShortNote(D.qtcFrid) + qtWhyNote(D)
                  ],
                  ['PR interval', D.pr == null ? '—' : D.pr, 'ms', '120–200', noGreen(UI.prSev(D.pr)), D.pPresent ? 'P-onset → QRS-onset' : 'P not resolved @130 Hz'],
                  ['ST level', D.st, 'µV', '±100', 'neutral', 'At J+60 ms vs baseline'],
                  ['R amplitude', D.Ramp, 'µV', '—', 'neutral', 'Median-beat R height' + mainWaveNote(r)],
                  ['T amplitude', D.Tamp, 'µV', '—', 'neutral', 'Median-beat T height']
                ]
              : [['Intervals (QRS/QT/PR)', 'withheld', '—', '—', 'neutral', 'No valid median beat — insufficient clean aligned beats']]),
            ['AF screen', UI.afView(r.morph.af).tile, '—', 'Clear', UI.afView(r.morph.af).sev, UI.afView(r.morph.af).share + ' · screen only, a clear result does not exclude AF']
          ]
        : []),
      ['— Cardiac / HRV —', '', '', '', 'neutral', 'full suite below'],
      ['Mean HR', r.hr, 'bpm', '40–80', hrStat(r.hr), 'Whole-record mean' + recRateSub(r)],
      ['Mean RR', r.meanRR, 'ms', '700–1100', 'neutral', 'Average NN interval' + recRateSub(r)],
      ['Median RR', r.medianRR, 'ms', '—', 'neutral', '50th percentile'],
      ['SDNN', r.sdnn, 'ms', r.longRec ? 'long-rec' : '—', 'neutral', r.longRec ? 'Whole-night — use SDANN/SDNN-index' : 'Total HRV spread'],
      ['rMSSD', r.rmssd == null ? '—' : r.rmssd, 'ms', _rmRef, _rmRow.cls, r.rmssd == null ? 'No successive pair was measured' : 'Whole record · parasympathetic HRV · ' + _rmRow.tier],
      ['pNN50', r.pnn50 == null ? '—' : r.pnn50, '%', '—', 'neutral', r.pnn50 == null ? 'No successive pair entered the population' : 'Whole record · beat-to-beat variability'],
      ['NN50', r.nn50, 'count', '—', 'neutral', 'Pairs |Δ|>50 ms'],
      ...(r.longRec
        ? [
            ['SDANN', r.sdann == null ? '—' : r.sdann, 'ms', '—', 'neutral', r.sdannReason ? 'unmeasured · ' + codeWords(r.sdannReason) : 'SD of 5-min mean-RR'],
            ['SDNN index', r.sdnnIdx == null ? '—' : r.sdnnIdx, 'ms', '—', 'neutral', 'Mean of 5-min SDNNs']
          ]
        : []),
      ['CV', r.cv, '%', '5–12', 'neutral', 'SDNN/MeanRR×100'],
      ['Min RR', r.minRR, 'ms', '—', 'neutral', 'Shortest (post-clean)'],
      ['Max RR', r.maxRR, 'ms', '—', 'neutral', 'Longest (post-clean)'],
      ...(r.nLongRR ? [['Longest interval', r.longestRR, 'ms', '—', 'neutral', r.nLongRR + ' over 2 s: a pause, a missed beat or lost contact']] : []),
      ['SD1', r.sd1, 'ms', '—', 'neutral', 'Poincaré short axis'],
      ['SD2', r.sd2, 'ms', '—', 'neutral', 'Poincaré long axis'],
      [
        'Guzik index',
        r.guzikIndex == null ? '—' : r.guzikIndex,
        '%',
        '—',
        'neutral',
        r.guzikIndex == null ? r.hraReason || 'Heart-rate asymmetry' : 'Share of the Poincaré spread from rising RR (50 % = symmetric)'
      ],
      [
        'Porta index',
        r.portaIndex == null ? '—' : r.portaIndex,
        '%',
        '—',
        'neutral',
        r.portaIndex == null ? r.hraReason || 'Heart-rate asymmetry' : 'Share of the off-line points with falling RR (50 % = symmetric)'
      ],
      ['SD1/SD2', r.sd1sd2, 'ratio', '0.25–0.5', 'neutral', 'Short vs long balance'],
      ['Ellipse area', r.ellArea, 'ms²', '—', 'neutral', 'π·SD1·SD2'],
      /* ∅ S2 — the band rows read `bandsAbsentReason` the way the resp-rate row above reads its own.
         A refused band kept a static note that described the band it had not measured. The family
         refusal still wins over this cell, inside `renderTable`'s own mapper below. */
      // the total is the exact sum of three bands, so it can carry floating-point dust; seven figures drop it
      ['Total power', r.tp == null ? r.tp : +r.tp.toPrecision(7), 'ms²', '—', 'neutral', _specNote(r, r.tp, 'Lomb–Scargle ∫PSD')],
      ['HF power', r.hf, 'ms²', '≥100', r.tier === 'ultra-short' ? 'neutral' : sc(r.hf, 100, 50), _specNote(r, r.hf, 'Parasympathetic band')],
      [
        'LF power',
        r.lf,
        'ms²',
        r.tier === 'ultra-short' ? '≥5min' : '—',
        r.tier === 'ultra-short' ? 'neutral' : 'neutral',
        _specNote(r, r.lf, r.tier === 'ultra-short' ? 'Needs ≥5 min' : '0.04–0.15 Hz')
      ],
      ['VLF power', r.vlf, 'ms²', r.longRec ? '—' : '≥5min', 'neutral', _specNote(r, r.vlf, r.longRec ? 'Resolvable overnight' : 'Needs long record')],
      ['LF/HF', r.lfhf, 'ratio', '0.5–2.0', 'neutral', _specNote(r, r.lfhf, 'Ratio of LF to HF power')],
      ['HF nu', r.hfnu, 'nu', '40–60', 'neutral', _specNote(r, r.hfnu, 'HF as a share of LF + HF')],
      ['LF nu', r.lfnu, 'nu', '40–60', 'neutral', _specNote(r, r.lfnu, 'LF as a share of LF + HF')],
      ['Resp rate', r.respRate != null ? r.respRate : 'no estimate', 'br/min', '12–20', r.respRate >= 12 && r.respRate <= 20 ? 'ok' : 'neutral', r.respRateReason || 'EDR — HF spectral peak'],
      ['ln(rMSSD)', r.lnrmssd, '—', _lnRef, _lnRow.cls, 'Natural log of rMSSD · ' + _lnRow.tier],
      ['Tri index', r.triIdx, '—', '≥15', r.triIdx >= 15 ? 'ok' : r.triIdx >= 9 ? 'warn' : 'bad', 'HRV triangular index'],
      ['TINN', r.tinn == null ? '—' : r.tinn, 'ms', '—', 'neutral', 'Base width of the triangle fitted to the NN histogram'],
      [
        'DFA α1',
        r.dfa1 == null ? '—' : r.dfa1,
        '—',
        '0.9–1.2',
        r.dfa1 == null ? 'neutral' : r.dfa1 >= 0.9 && r.dfa1 <= 1.2 ? 'ok' : r.dfa1 < 0.75 || r.dfa1 > 1.5 ? 'bad' : 'warn',
        /* §∅ — the dash in the value cell says the figure is absent. This cell says WHY, exactly as
           the resp-rate row above it does, so a dropout-shortened window reads as a named refusal
           rather than as a metric the node silently skipped. */
        r.dfa1 == null ? r.dfa1Reason || 'Short-term fractal scaling' : 'Short-term fractal scaling'
      ],
      ['DFA α2', r.dfa2 == null ? '—' : r.dfa2, '—', '—', 'neutral', r.dfa2 == null ? r.dfa2Reason || 'Long-term fractal scaling' : 'Long-term fractal scaling (box 16–64)'],
      [
        'SampEn',
        r.sampen == null ? '—' : r.sampen,
        '—',
        '—', // no published normal band at these settings (registry), so no range and no grade
        'neutral',
        r.sampen == null ? r.sampenReason || 'Sample entropy (m=2)' : 'Sample entropy (m=2)'
      ],
      ['SymDyn 0V', r.symDyn0V == null ? '—' : r.symDyn0V, '%', '—', 'neutral', r.symDyn0V == null ? r.symDynReason || 'Symbolic dynamics' : '3-beat words with no change (Porta 2001)'],
      ['SymDyn 1V', r.symDyn1V == null ? '—' : r.symDyn1V, '%', '—', 'neutral', r.symDyn1V == null ? r.symDynReason || 'Symbolic dynamics' : '3-beat words with one change'],
      ['SymDyn 2LV', r.symDyn2LV == null ? '—' : r.symDyn2LV, '%', '—', 'neutral', r.symDyn2LV == null ? r.symDynReason || 'Symbolic dynamics' : '3-beat words, two changes the same way'],
      ['SymDyn 2UV', r.symDyn2UV == null ? '—' : r.symDyn2UV, '%', '—', 'neutral', r.symDyn2UV == null ? r.symDynReason || 'Symbolic dynamics' : '3-beat words, two changes opposite ways'],
      ['MSE CI', r.mseCI == null ? '—' : r.mseCI, '—', '—', 'neutral', r.mseCI == null ? r.mseReason || 'Multiscale entropy' : 'Sample entropy summed over scales 1–5 (Costa 2002)'],
      ['Decel cap', r.dc == null ? '—' : r.dc, 'ms', '>4.5', r.dc == null ? 'neutral' : r.dc >= 4.5 ? 'ok' : r.dc >= 2.5 ? 'warn' : 'bad', 'PRSA, slowing beats'],
      ['Accel cap', r.ac == null ? '—' : r.ac, 'ms', '<−4.5', 'neutral', 'PRSA, speeding beats'],
      ['PIP', r.pip == null ? '—' : r.pip, '%', 'no cut-off', 'neutral', 'Fragmentation: % inflection pts (informational)'],
      ...(r.longRec && !r.ambulatory
        ? [
            /* §10 retirement, second copy: no AHI target or ladder on a CVHR index (residue 2026-11-08). */
            ['CVHR index', pv(r.cvhr && r.cvhr.index), '/h', '—', 'neutral', cvhrWhy(r, 'Cyclic variation of HR — an autonomic signature, not an apnea count')],
            ['CVHR events', r.cvhr ? r.cvhr.events.length : '—', 'count', '—', 'neutral', 'autonomic_surge events emitted'],
            ['Total sleep', r.totSleep == null ? '—' : r.totSleep.toFixed(0), 'min', '—', 'neutral', 'REM + NREM (built-in stage network)'],
            ['NREM', r.stageMin && r.stageMin.NREM != null ? r.stageMin.NREM.toFixed(0) : '—', 'min', '—', 'neutral', 'Light and deep sleep as one count'],
            ['REM', r.stageMin && r.stageMin.REM != null ? r.stageMin.REM.toFixed(0) : '—', 'min', '—', 'neutral', 'Built-in stage network']
          ]
        : []),
      ...(r.hrvStab
        ? [
            ['— Dynamic HRV (Li/Kiyono) —', '', '', '', 'neutral', 'trend of ln(RMSSD) through the night'],
            ['bσ(ln RMSSD)', r.hrvStab.sigma_lnRMSSD_slope, '/h', '≤0', _stabS, 'Within-window instability trend (key metric, |d|>1.1)'],
            ['bs²(ln RMSSD)', r.hrvStab.var_lnRMSSD_slope, '/h', '≤0', _stabS, 'Within-window variance trend (same finding)'],
            ['HRV stability', stabilityWords(r).text, '—', 'falling', _stabS, 'One study linked a rising trend to glucose metabolism. Not tested here.'],
            ...(r.surgeEsc
              ? [
                  [
                    'Surge escalation',
                    r.surgeEsc.escalationPct ?? '—',
                    '%',
                    '<-20',
                    r.surgeEsc.escalationPct == null ? 'neutral' : r.surgeEsc.escalationPct > 40 ? 'bad' : r.surgeEsc.escalationPct < -20 ? 'ok' : 'warn',
                    stabilityWords(r).surge
                  ]
                ]
              : [])
          ]
        : []),
      ...(r.crc
        ? [
            ['— Cardiorespiratory coupling —', '', '', '', 'neutral', 'breathing against heart rate, from the ECG alone'],
            ['RSA efficiency', r.crc.rsaEfficiencyRatio, 'ratio', '≥1.05', rsaSev(r.crc.rsaEfficiencyRatio), 'Insp:exp HR ratio — higher = stronger RSA (Border 2025; 1.5 = theoretical optimum)'],
            ['RSA amplitude', r.crc.rsaAmplitudeBpm, 'bpm', '—', 'neutral', 'Peak-to-trough HR swing across the respiratory cycle'],
            [
              'CRC PLV',
              r.crc.crcPLV != null ? r.crc.crcPLV : 'no estimate',
              '0–1',
              '—',
              'neutral',
              r.crc.crcPLVReason || 'Phase lock of heart rate and respiration in windows of 60 s. ' + CRC_CHANCE_NOTE
            ],
            [
              'Coupling link',
              r.crc.crcLink != null ? r.crc.crcLink : 'no estimate',
              '',
              '—',
              'neutral',
              crcLinkNote(r.crc) + (r.crc.crcPLVChance != null ? ' Highest value of the copies: ' + r.crc.crcPLVChance + '.' : '')
            ],
            [
              'Windows above chance',
              r.crc.crcShareAbove != null ? +(100 * r.crc.crcShareAbove).toFixed(1) : 'no estimate',
              '%',
              '—',
              'neutral',
              r.crc.crcShareAbove != null ? CRC_SHARE_NOTE : r.crc.crcLinkReason || CRC_SHARE_NOTE
            ],
            // §1.10 — a null EDR rate renders as an explicit refusal, never as a blank that reads
            // like a missing field or as the constant 15 it used to substitute.
            ['EDR resp rate', r.crc.respFromEDR != null ? r.crc.respFromEDR : 'no estimate', 'br/min', '12–20', 'neutral', r.crc.respFromEDRReason || 'Respiration from R-peak amplitude modulation'],
            ...(r.crc.plvDuringSurges != null && r.crc.plvBaseline != null
              ? [['PLV surge vs base', r.crc.plvDuringSurges + ' / ' + r.crc.plvBaseline, '0–1', '—', 'neutral', 'PLV during CVHR surges / outside them. The difference does not confirm a surge']]
              : [])
          ]
        : [])
    ];
    window.__summaryRows = ungradeHrvRows(r, rows); // structured source for the tidy CSV export (not a DOM scrape)
    $('tblBody').innerHTML = window.__summaryRows
      .map(
        /* ∅ an absent value prints a dash and takes no grade. A figure of the HRV family that `analyze`
           refused over a zero span also states that reason in place of its note (batch 68, row A2). */
        ([m, v, u, nr, g, n]) => [m, v == null ? '—' : v, u, nr, v == null ? 'neutral' : g, hrvRowNote(r, m, v, n)]
      )
      .map(
        /* A row named `— Group —` is a heading of the table, so it spans it and shows no value or status. */
        ([m, v, u, nr, s, n]) =>
          /^— .+ —$/.test(m)
            ? `<tr class="tbl-grp"><td colspan="6">${m.slice(2, -2)}<span>${n}</span></td></tr>`
            : `<tr>
    <td class="ecg-tbl-m" style="color:var(--text2);font-weight:600;font-family:Inter,sans-serif">${evBadge(m)}${m}</td>
    <td class="${s}">${v}</td><td style="color:var(--text3)">${u}</td><td style="color:var(--text3)">${nr}</td>
    <td class="${s}">${s === 'neutral' ? '—' : STATUS[s] || s}</td>
    <td style="color:var(--text3);font-family:Inter,sans-serif;font-size:10px">${n}</td></tr>`
      )
      .join('');
    $('tblWrap').classList.add('show');
    $('slTbl').style.display = 'flex';
  }

  // ════════════════════════════════════════════════════════════════════════
  //  EXPORTS
  // ════════════════════════════════════════════════════════════════════════
  function dl(content, name, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
  }
  // Export download FILENAMES come from the shared dex-export.js exportName() — recording-anchored
  // (RESULT.t0Ms read via getUTC*), viewer-TZ-independent, controlled-vocab (EXPORT-HYGIENE §2). The old
  // local-clock _exportTs() (new Date()+LOCAL getters = export-click wall-clock, TZ-dependent) is DELETED
  // (EXPORT-HYGIENE-FOLLOWUPS §1).
  // ── CSV toolkit (mirrored; null≠0, RFC-4180, Excel-safe) ──
  // missing(null/undefined/NaN/±Inf)→blank · real 0 preserved · formula-injection guarded.
  function csvCell(v) {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    v = String(v);
    if (v && '=+-@\t\r'.indexOf(v[0]) !== -1) v = '\t' + v;
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function csvDoc(rows) {
    return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }
  // strip trend glyphs + map UI placeholders → blank (for table-scrape exports)
  function csvClean(t) {
    const s = String(t == null ? '' : t)
      .replace(/[\u2191\u2193\u2192\u2197\u2198\u2B06\u2B07]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return s === '' || s === '—' || s === '–' || /^n\/?a$/i.test(s) ? '' : s;
  }
  // Unified summary CSV: serialize the rendered Full Metrics Table as clean data (no glyphs, no over-quoting).
  function _tblCSV() {
    const rows = document.querySelectorAll('#tblWrap table tr');
    return csvDoc([...rows].map((r) => [...r.cells].map((c) => csvClean(c.textContent))));
  }
  // Tidy summary CSV from the structured table rows: pure-number Value column, separate Unit (no
  // fusing), plain-text Status (no emoji), section dividers marked, missing→blank — AI/processing-friendly.
  function _summaryCSV() {
    const rows = window.__summaryRows || [];
    const STAT = { ...STATUS, neutral: '' };
    const dash = (x) => (x === '—' || x === '–' || x == null ? '' : x);
    const tier = (label) => {
      try {
        const R = window.EcgRegistry;
        if (!R || !R.idForLabel) return '';
        const id = R.idForLabel(label);
        return (id && R.REGISTRY[id] && R.REGISTRY[id].evidence) || '';
      } catch {
        return '';
      }
    };
    const out = [['Metric', 'Value', 'Unit', 'Normal Range', 'Status', 'Evidence', 'Notes']];
    rows.forEach((row) => {
      const metric = String(row[0] == null ? '' : row[0])
        .replace(/^[\s—–]+|[\s—–]+$/g, '')
        .trim();
      const isSection = (row[1] === '' || row[1] == null) && (row[2] === '' || row[2] == null);
      out.push(
        isSection ? [metric, '', '', '', '(section)', '', ''] : [metric, dash(row[1]), dash(row[2]), dash(row[3]), STAT[row[4]] !== undefined ? STAT[row[4]] : dash(row[4]), tier(row[0]), dash(row[5])]
      );
    });
    return csvDoc(out);
  }
  function exportCSV() {
    if (!RESULT) return;
    dl(_summaryCSV(), exportName({ node: 'ECGDex', t0Ms: RESULT.t0Ms, kind: 'summary', ext: 'csv' }), 'text/csv');
    showOK('Summary CSV exported (tidy: metric · value · unit · range · status · notes).');
  }
  // HRVDex / Welltory-style per-session CSV (one row per recording), consumable by HRVDex.parseCSV.
  // With ≥2 recordings loaded it emits ALL sessions (N rows) → a whole multi-day history in one
  // import; HRVDex appends them and dedups. Single recording stays a 1-row file as before.
  // Baevsky geometric inputs (Mode, AMo50, MxDMn) from the NN series — 50-ms bins.
  // DELEGATES to `ECGDSP.baevskyGeom`, which is now THE single source of truth (FOLLOWUP-FINDINGS
  // P4). It used to live here, and that was the bug: this file's `buildV2` got the fix while
  // `ecgdex-dsp.js ecgBuildNodeExport` — the ORCHESTRATE builder behind Data Unifier / OverDex —
  // did not, so the same recording reached HRVDex with a populated Baevsky-SI through the app and
  // a null one through the Unifier. A shared function makes that class of drift impossible rather
  // than merely fixed once. Kept as a local alias so both call sites below read unchanged.
  // Units: mode = modal RR in ms, amo50 = amplitude of the mode in %, mxDMn = range in SECONDS.
  // It takes the RESULT: `baevskySeries` leaves out the interval across a hole, a clock seam or a blanked span.
  function _baevskyGeom(r) {
    return window.ECGDSP.baevskyGeom(window.ECGDSP.baevskySeries(r));
  }
  function _welltoryRowFor(r) {
    const g = _baevskyGeom(r);
    const mode = g.mode == null ? '' : g.mode,
      amo50 = g.amo50 == null ? '' : g.amo50,
      mxdmn = g.mxDMn == null ? '' : g.mxDMn;
    /* §∅ — AN UNDATED RECORDING EXPORTS AN EMPTY DATE CELL, NOT 1970-01-01. The old comment was
       half right and is kept in spirit: `now()` would be the worse fabrication (Clock Contract §2.6),
       and refusing it was correct. But 0 is not a refusal — `new Date(0)` renders
       "1970-01-01 00:00:00", an in-band, perfectly valid-looking instant that a consumer reads as the
       recording's date and sorts before every real one.
       The repo already settled this everywhere else, with tests: "§∅ · no recording anchor ⇒ the
       timestamp is null, not 1970", "null never coerces to a 1970 stamp", "RRacc epoch times stay
       relative (never 1970-ms)". The two CSV/text exports are what that pass did not reach.
       The `num()` helper on the very next line already emits '' for an absent number; this gives the
       Date column the same honesty. */
    const p = (x) => String(x).padStart(2, '0');
    // CLOCK-UNIFY: floating wall-clock → ISO (no zone) via getUTC*; HRVDex.parseTimestamp reads it verbatim.
    const ts =
      r.t0Ms != null
        ? (() => {
            const d = new Date(r.t0Ms);
            return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
          })()
        : '';
    const num = (v) => (v == null || v === '' || !isFinite(v) ? '' : v);
    return [
      ts,
      num(r.hr),
      num(r.meanRR),
      num(r.sdnn),
      num(r.rmssd),
      num(r.pnn50),
      num(amo50),
      num(mode),
      num(r.tp == null ? null : +r.tp.toPrecision(7)),
      num(r.hf),
      num(r.lf),
      num(r.vlf),
      num(mxdmn)
    ];
  }
  function exportWelltoryCSV() {
    const list = recordingsSorted();
    const recs = list.length ? list : RESULT ? [RESULT] : [];
    if (!recs.length) return;
    const headers = ['Date', 'Measurement HR', 'Mean RR', 'SDNN', 'rMSSD', 'pNN50', 'AMo50', 'Mode', 'Total power', 'HF', 'LF', 'VLF', 'MxDMn'];
    const rows = [headers].concat(recs.map(_welltoryRowFor));
    const multi = recs.length > 1;
    // INTEROP file (Welltory / HRVDex-format CSV consumed by HRVDex.parseCSV) — stays OFF the
    // <Node>_<date>_<kind> scheme (EXPORT-HYGIENE-FOLLOWUPS §4 interop precedent, like PulseDex's
    // welltory exports); but the Clock-Contract-violating _exportTs() is gone — anchored to the first
    // session's recording date (getUTC* via toISOString), 'undated' when unknown (never now()).
    const _wd = recs[0] && recs[0].t0Ms != null ? new Date(recs[0].t0Ms).toISOString().slice(0, 10) : 'undated';
    dl(csvDoc(rows), 'ECGDex_' + _wd + (multi ? '_hrvdex_' + recs.length + 'sessions' : '_hrvdex') + '.csv', 'text/csv');
    showOK(
      multi ? 'HRVDex / Welltory-style CSV exported — ' + recs.length + ' session rows → load in HRVDex (they accumulate).' : 'HRVDex / Welltory-style CSV exported (1 session row → load in HRVDex).'
    );
  }
  // Computed RR export for PulseDex (Plan-B handoff): timestamp;RR-interval [ms]
  /* THE RAW ECG AS EDF+D, for sleep-scoring and signal tools. `edf-writer.js` builds the bytes from
     the PARSED recording (`edfSources`), as PpgDex does. The analysis result does not carry `tMsAt`,
     the gap-aware clock of each sample, and an export that read it there refused every recording.
     A dropout is a hole between records and never invented samples (§∅). An undated recording
     refuses, because EDF needs a start time. */
  function exportEDF() {
    if (!RESULT) return;
    const src = edfSources[activeKey];
    if (!src) {
      showErr('EDF export refused: the samples of this recording are not on the page');
      return;
    }
    const out = window.DexEdf.build(window.DexEdf.ecgOptions(src));
    if (!out.ok) {
      showErr(window.DexEdf.refusalText(out.reason));
      return;
    }
    dl(out.bytes, 'ecgdex_ECG_' + new Date(src.t0Ms).toISOString().slice(0, 10) + '.edf', 'application/octet-stream');
    showOK(window.DexEdf.doneText(out));
  }
  function exportRR() {
    if (!RESULT) return;
    const r = RESULT;
    /* §∅ — the same 1970 fabrication, and here the function already CONTRADICTED ITSELF: the
       filename below says `_undated` while every row inside carried a 1970-based absolute stamp.
       An undated recording now writes an EMPTY timestamp field, which is the shape PulseDex's
       handoff parser is built for — "A row with no parseable stamp yields NaN (never now())" — and
       the RR value stays the last ';'-separated field, which is what that parser reads. */
    /* A row is an interval that a heart gave. The first beat has no beat before it, so its value is a copy.
       The time across a gap, a removed beat or a clock step is no interval. The node leaves the same ones
       out of its own HRV. The stamp of the next row still shows the gap. */
    const lines = ['Phone timestamp;RR-interval [ms]'];
    let cut = 0;
    for (let i = 0; i < r.nn.length; i++) {
      if (i === 0 || (r.nnSpansGap && r.nnSpansGap[i]) || (r.nnSpansSeam && r.nnSpansSeam[i])) {
        cut++;
        continue;
      }
      const ts = r.t0Ms != null ? new Date(r.t0Ms + r.tt[i] * 1000).toISOString().replace('Z', '') : '';
      lines.push(ts + ';' + Math.round(r.nn[i]));
    }
    dl(lines.join('\n'), 'ecgdex_computed_RR_' + (r.t0Ms != null ? new Date(r.t0Ms).toISOString().slice(0, 10) : 'undated') + '.txt', 'text/plain');
    showOK(
      'Computed RR exported: ' +
        (r.nn.length - cut) +
        ' intervals. Left out: ' +
        cut +
        ' (the first beat, and the time across a gap, a removed beat or a clock step). Drop this into PulseDex for precise HRV (Plan-B handoff).'
    );
  }
  // ════════════════════════════════════════════════════════════════════════
  //  MULTI-RECORDING (§1b) — append loader · switcher · cross-night · arrayed export
  //  Additive: the switcher + cross-night card appear ONLY at ≥2 recordings;
  //  with one file ECGDex looks and exports byte-identical to before.
  // ════════════════════════════════════════════════════════════════════════
  // filename classification — lets ONE selector accept ECG + companions together
  // (like PpgDex). Companions route to their cross-check loaders; ECG files queue.
  // §3 (ECG-INGEST-FOLLOWUPS): the pure file-ingest classifiers live in dex-ingest.js (DexIngest), the
  // ONE testable, gate-backed source shared with PpgDex (routing-table test in tests/dex-tests.js).
  // §4 (ECG-INGEST-FOLLOWUPS-II): the loadFiles ORCHESTRATION (bucket → device-anchor companion filter →
  // _RR-over-_PPI → de-dupe → part-group) is now DexIngest.planIngest too — stampMs/foreignKind are read
  // INSIDE it, so the app keeps only the two aliases its remaining call sites use (the sniff-loop
  // bucketing + the per-recording device-key stash). DexIngest.ecgKind/deviceKey ARE the former bodies.
  const classifyECG = ING.ecgKind; // 'ecg' | 'rr' | 'hr' | 'acc' | 'skip' (sniff-loop bucketing)
  const ecgDeviceKey = ING.deviceKey; // POLAR_<model>_<id> | null — the per-recording device-key stash (§4 cross-drop)
  // Header-line content sniff (defence in depth): a file fed as ECG (ECG-ish or suffix-less name) whose
  // FIRST LINE positively names a non-ECG stream must not enter the QRS pipeline. DexIngest.sniffFirstLine
  // is node-neutral (null on a header-less / bare-numeric / matching line) — for ECG, null OR 'ecg' PASSES;
  // any other recognised stream is the foreign verdict (byte-identical to the former inline mapping).
  // slice(0,600) reads a few hundred bytes, never the whole (GB-sized) overnight file.
  function sniffEcgKind(file) {
    try {
      return file
        .slice(0, 600)
        .text()
        .then((head) => {
          const k = ING.sniffFirstLine(String(head).split(/\r?\n/)[0]);
          return k === null || k === 'ecg' ? 'ecg' : k;
        })
        .catch(() => 'ecg');
    } catch (_) {
      return Promise.resolve('ecg');
    }
  }
  const _FOREIGN_LABEL = {
    ppg: 'optical PPG',
    magn: 'magnetometer',
    gyro: 'gyroscope',
    acc: 'accelerometer',
    spo2: 'SpO₂ pulse-ox (→ OxyDex)',
    cgm: 'glucose CGM (→ GlucoDex)',
    otherdevice: 'other-device sensor',
    duplicate: 'duplicate ECG',
    supersededppi: 'PPI (the firmware RR file is used instead)',
    skip: 'non-ECG stream'
  };
  function _deviceName(key) {
    if (!key) return 'other device';
    if (/SENSE/.test(key)) return 'Verity Sense';
    if (/H10/.test(key)) return 'H10';
    if (/H9/.test(key)) return 'H9';
    if (/OH1|VERITY/.test(key)) return 'OH1';
    return key.replace(/^POLAR_/, '').replace(/_/g, ' ');
  }
  /* DROPS LOAD IN THE ORDER OF THE DROPS. A drop reads file headers before it joins the load queue, so
     a slow older drop could join after a newer one and take the screen. Each drop now waits for the
     one before it. The list is copied at once, because the file input empties it after the event. */
  const _drops = new Set(); // the files of each drop that has not joined the queue
  /* THE QUESTION BEFORE A VERY LARGE LOAD. Measured on made-up recordings: 45 MB each second. One night of 8 h
     with its motion file holds 307 MB, and 24 h hold 923 MB. Those 24 h needed 3.4 GB of memory. */
  const ASK_MB = 1000,
    MB_PER_SEC = 45;
  function askFiles(files, go) {
    const mb = files.reduce((a, f) => a + f.size, 0) / 1e6;
    if (!(mb > ASK_MB) || !UI.askLoad) return go();
    UI.askLoad({
      mb,
      sec: mb / MB_PER_SEC,
      go,
      stop: (/** @type {boolean} */ other) => showErr('Not read, because you ' + (other ? 'chose other files' : 'answered no') + ': ' + _namesOf(files) + '.')
    });
  }
  /* The names of some files, with one name for the parts of a split recording. */
  function _namesOf(/** @type {File[]} */ files) {
    const n = new Map();
    for (const f of files) {
      const pk = DSP.partKey ? DSP.partKey(f.name) : null,
        name = pk ? pk.base : f.name;
      n.set(name, (n.get(name) || []).concat(f));
    }
    return [...n].map(([name, list]) => (list.length > 1 ? name + ' (' + list.length + ' files)' : list[0].name)).join(', ');
  }
  /* A drop that replaces a recording holds it until a file of the drop gives a result. With no result, the
     recording is still the one of the page. */
  function _putBack(drop) {
    const old = drop.replaced;
    if (!old) return;
    drop.replaced = null;
    allRecordings[old.key] = old.r;
    edfSources[old.key] = old.edf;
    if (!activeKey) activeKey = old.key;
  }
  /* STOP. Each recording that is ready stays, and the page names each file whose work did not end. A companion
     that came alone was ready, so it looks for its place again. No late answer of a stopped read shows. */
  function stopLoad() {
    const drew = !!_draw && !_draw.first;
    if (drew) drawRest(); // a recording that is ready gets all of its cards
    const jobs = _loadQueue,
      made = _running,
      held = _filesHeld(),
      open = [..._drops].flat().concat(
        jobs.flatMap((j) => [...j.parts, ...j.with]),
        [..._reading].flatMap((f) => _partsOf.get(f) || [f])
      ),
      files = [...new Set(open)].filter((f) => !held.has(f));
    if (drew && !files.length && !made) return; // the work was done, and only its cards were missing
    if (jobs.length && jobs[0].worker) jobs[0].worker.terminate();
    _loadQueue = [];
    _running = null;
    _clearGen++;
    _laneStop();
    _drops.clear();
    _reading.clear();
    for (const j of jobs) _putBack(j.drop);
    if (window.GangliorProvenance) window.GangliorProvenance.takeBack(files);
    for (const at of [...jobs, made]) {
      if (!at) continue;
      _handBack(at);
      for (const rows of at.took || []) {
        const c = _fileOf.get(rows);
        if (c && !c.own) _companion(c);
      }
    }
    _cardsNow();
    if (RESULT && RESULT._chip) showChip(RESULT._chip);
    else if (!RESULT) {
      _blank(); // the page that opened early has no result
      $('aInfo').classList.add('show');
    }
    $('prog').classList.remove('show');
    $('proc').textContent = '';
    $('aOK').classList.remove('show'); // it names the load before this one
    const were = _queueFails.splice(0);
    showErr(
      ['The load was stopped.', ...were, files.length ? 'Not read to the end: ' + _namesOf(files) + '.' : '', RESULT ? 'Each recording that was ready stays on the page.' : 'No recording was added.']
        .filter(Boolean)
        .join(' ')
    );
  }
  /* The three load cards say what the page holds now, after a stop took some files away. */
  function _cardsNow() {
    const slot = { rr: DEVICE_RR, hr: DEVICE_HR, acc: DEVICE_ACC },
      kept = { rr: RESULT && RESULT.deviceRR, hr: RESULT && RESULT.deviceHR, acc: RESULT && RESULT.deviceACC };
    for (const w of ['rr', 'hr', 'acc']) {
      const c = _fileOf.get(slot[w] || kept[w]);
      if (c) setLoad(w, c.say[1] + (slot[w] && RESULT ? ' · waits for its ECG file' : ''));
      else if (!slot[w] && !kept[w]) _cardOff(w);
    }
  }
  function _cardOff(/** @type {string} */ w) {
    const st = $(w + 'Status'),
      card = $(w + 'Load');
    if (st) {
      st.textContent = 'No ' + w.toUpperCase() + ' file';
      st.classList.remove('ok');
    }
    if (card) card.classList.remove('loaded');
  }
  function loadFiles(fileList) {
    const files = Array.from(fileList || []),
      swap = _replaceMode ? activeKey : null; // the recording of the page at the drop, not at the answer
    _replaceMode = false;
    return askFiles(files, () => _takeDrop(files, swap));
  }
  function _takeDrop(files, swap) {
    const gen = _clearGen;
    if (!_drops.size && !_loadQueue.length) $('aErr').classList.remove('show'); // it names the load before this one
    _drops.add(files);
    const turn = _dropTurn.then(() => (gen === _clearGen ? _loadDrop(files, swap) : undefined));
    const next = () => {
      _drops.delete(files);
    };
    _dropTurn = turn.then(next, next); // a drop that fails does not hold the next one
    return turn;
  }
  async function _loadDrop(files, swap) {
    if (!files.length) return;
    const gen = _clearGen;
    // SELF-INGEST: a dropped ECGDex ganglior.node-export → review mode (a faithful VIEW of the stored
    // hrv/quality summary, no recompute); a foreign export shows the redirect message.
    showPartGap('');
    try {
      if (typeof ecgClearReview === 'function') ecgClearReview();
    } catch (_ec) {}
    for (const _f of files) {
      if (!/\.json$/i.test(_f.name)) continue;
      let _j = null;
      try {
        _j = JSON.parse(await _f.text());
      } catch (_pe) {}
      if (gen !== _clearGen) return; // Clear came during the read
      if (_j && _j.schema && _j.schema.name === 'ganglior.node-export') {
        const _res = window.ECGDex && typeof window.ECGDex.loadOwnExport === 'function' ? window.ECGDex.loadOwnExport(_j) : null;
        if (_res && _res.ok) {
          if (typeof ecgRenderReview === 'function') ecgRenderReview(_res);
          if (typeof showOK === 'function') showOK('Loaded ECGDex export \u2014 review mode (not recomputed).');
          return;
        }
        if (_res && _res.reason === 'foreign-node') {
          if (typeof showErr === 'function') showErr(_res.message);
          return;
        }
      }
    }
    // Async header content-sniff (the ONE byte-reading step): pull any file NAMED like ECG (or
    // suffix-less, so it defaulted to ecg) but whose first line names a different stream back out of
    // the ECG lane. DexIngest.planIngest is pure + NAME-only + DOM-free, so the byte-reading sniff
    // stays HERE and feeds its verdicts in via sniffedForeign; everything else — bucketing, the
    // device-anchor companion filter, _RR-over-_PPI, de-dupe, part-grouping — is now the gate-backed
    // DexIngest.planIngest (§4 ECG-INGEST-FOLLOWUPS-II), the SAME source the routing/plan tests cover.
    const sniffedForeign = new Map();
    for (const f of files) {
      if (classifyECG(f.name) !== 'ecg') continue;
      const k = await sniffEcgKind(f);
      if (gen !== _clearGen) return;
      if (k !== 'ecg') sniffedForeign.set(f.name, k);
    }
    const plan = ING.planIngest(files, {
      activeDeviceKey: (RESULT && RESULT.deviceKey) || null, // §4: a companions-ONLY drop anchors on the active recording's device
      sniffedForeign,
      partKey: DSP.partKey
    });
    const ecgGroups = plan.ecgGroups; // ordered part-groups, dup-night already set aside by planIngest
    const drop = { runs: [], seams: [], ready: false, replaced: null };
    const jobs = ecgGroups.map((parts) => ({ parts, drop, started: false, reads: 0, with: [], stampMs: ING.stampMs(parts[0].name) }));
    // the ECG of this drop that a companion belongs to: the only one, or the nearest by filename stamp
    const jobOf = (name) => (jobs.length > 1 && ING.pickNearestByStamp(jobs, ING.stampMs(name))) || jobs[0];
    const joinParts = (parts, loader, job) => {
      const free = _hold(job);
      const ends = _reads(...parts);
      mergeFileParts(parts).then(
        (file) => {
          ends();
          if (file && gen === _clearGen) loader(file, job); // concatenated multi-part stream
          free();
        },
        (err) => {
          ends();
          free();
          throw err;
        }
      );
    };
    // Companions (RR/HR/ACC): each lane is deduped part-groups — a single file loads directly, a
    // multi-part stream is concatenated first (header from part 1 only) into one File the loader takes.
    [
      ['rr', loadDeviceRR],
      ['hr', loadDeviceHR],
      ['acc', (f, job) => loadDeviceACC(f, null, job)]
    ].forEach(([kind, loader]) => {
      plan.companionLanes[kind].forEach((parts) => {
        const job = jobOf(parts[0].name);
        if (job) job.with.push(...parts);
        if (parts.length === 1)
          loader(parts[0], job); // unchanged single-file path
        else joinParts(parts, loader, job);
      });
    });
    showPartGap(DSP.partsAbsentText([].concat(...plan.ecgGroups, ...['rr', 'hr', 'acc'].map((k) => [].concat(...plan.companionLanes[k]))).map((f) => f.name)));
    if (plan.skipped.length) reportSkipped(plan.skipped, ecgGroups.length);
    if (!ecgGroups.length) return; // companions only — applied to current/next ECG
    if (swap && allRecordings[swap]) {
      drop.replaced = { key: swap, r: allRecordings[swap], edf: edfSources[swap] };
      delete allRecordings[swap];
      delete edfSources[swap];
      if (activeKey === swap) activeKey = null;
    }
    if (!_loadQueue.length) _queueFails = [];
    _loadQueue = _loadQueue.concat(jobs);
    /* The runs and seams lanes are resolved BEFORE the queue drains, unlike RR/HR/ACC which are
       applied to an already-parsed rec. A validity span or a recorded seam has to be known at parse
       time or the refusal cannot be applied at all, so the ECG start waits on these reads — and only
       when the drop actually carries one. No sidecar ⇒ the exact pre-existing call order
       (byte-identical). */
    const _runsGroups = (plan.companionLanes && plan.companionLanes.runs) || [];
    const _seamsGroups = (plan.companionLanes && plan.companionLanes.seams) || [];
    for (const parts of [..._runsGroups, ..._seamsGroups]) jobOf(parts[0].name).with.push(...parts);
    if (!_runsGroups.length && !_seamsGroups.length) {
      drop.ready = true;
      _processQueue();
      return;
    }
    /* A sidecar that will not read is NOT a reason to lose the night, so the ECG still loads. It is a
       reason to say so: the gap rows it held are not in the result. */
    const sidecarLost = (name) => {
      // a reset takes the drop off the queue, and its late failure belongs to no recording on the page
      if (_loadQueue.some((j) => j.drop === drop)) _queueFails.push('Could not read ' + name + '. The recording is analyzed without it.');
      return null;
    };
    const _readLane = (groups) =>
      Promise.all(
        groups.map((parts) => {
          const f = parts.length === 1 ? Promise.resolve(parts[0]) : mergeFileParts(parts);
          return Promise.resolve(f).then(
            (file) =>
              new Promise((res) => {
                if (!file) return res(null); // each part was refused, and the page says so
                const fr = new FileReader();
                /* `stampMs` is a PROPERTY the picker reads off the candidate — it does not derive one
                   from the name. Omitting it makes every candidate unscoreable (§10.3) and the pick
                   returns null, i.e. the sidecar silently never pairs. Measured that way first. */
                fr.onload = (e) =>
                  res({
                    file,
                    name: file.name,
                    text: String(e.target.result || ''),
                    stampMs: typeof DexIngest !== 'undefined' && typeof DexIngest.stampMs === 'function' ? DexIngest.stampMs(file.name) : null
                  });
                fr.onerror = () => res(sidecarLost(file.name));
                fr.readAsText(file);
              }),
            () => sidecarLost(parts[0].name)
          );
        })
      ).then((loaded) => loaded.filter(Boolean));
    Promise.all([_readLane(_runsGroups), _readLane(_seamsGroups)]).then((lanes) => {
      drop.runs = lanes[0];
      drop.seams = lanes[1];
      drop.ready = true;
      _processQueue();
    });
  }
  // Tell the user what was set aside and why. A strong (red) error when the drop held
  // NO ECG at all — otherwise the app would silently do nothing and look frozen.
  // ═══════════════════════════════════════════════════════════════════════════
  //  SELF-INGEST review mode (SELF-INGEST-FOLLOWUPS · ECGDex pass, export-inert)
  //  Renders ECGDex's OWN reloaded export as a faithful clinical VIEW from the
  //  stored hrv/quality summary + events. No recompute, no re-stamp; the ECG
  //  waveform + per-beat morphology are greyed (raw not carried in the export).
  // ═══════════════════════════════════════════════════════════════════════════
  function _eesc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function _ecgFmtGen(g) {
    if (!g) return '';
    try {
      return String(g).replace('T', ' ').replace(/\..*$/, '').replace(/Z$/, ' UTC');
    } catch {
      return String(g);
    }
  }
  function _ecgInjectReviewCSS() {
    if (typeof document === 'undefined' || document.getElementById('ecg-selfingest-css')) return;
    var css =
      '' +
      '#ecgReviewCard{margin:0 0 22px}' +
      '.erv-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.28);font-size:13px;color:var(--text2,#9FB0C3);line-height:1.5}' +
      '.erv-tag{display:inline-flex;align-items:center;gap:6px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#F59E0B)}' +
      '.erv-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#F59E0B)}' +
      '.erv-meta code{font-family:ui-monospace,monospace;color:var(--text2,#9FB0C3)}' +
      '.erv-spacer{flex:1 1 auto}' +
      '.erv-print{display:inline-flex;align-items:center;gap:7px;cursor:pointer;padding:8px 15px;border-radius:9px;border:1px solid rgba(61,224,208,.4);background:rgba(61,224,208,.12);color:var(--teal,#3DE0D0);font-size:12.5px;font-weight:700}' +
      '.erv-card{padding:24px 26px;border-radius:14px;background:var(--surface,#10151D);border:1px solid var(--border,#1f2e45)}' +
      '.erv-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--border,#1f2e45)}' +
      '.erv-title{font-size:19px;font-weight:800;color:var(--text,#E6EDF5)}' +
      '.erv-sub{font-size:13px;color:var(--text3,#5E7187)}' +
      '.erv-sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text3,#5E7187);margin:18px 0 9px}' +
      '.erv-imp{font-size:14px;line-height:1.55;color:var(--text2,#9FB0C3)}' +
      '.erv-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}' +
      '.erv-kpi{padding:12px 14px;border-radius:10px;background:var(--surface2,#0C0F15);border:1px solid var(--border,#1f2e45)}' +
      '.erv-kpi .k-lab{font-size:11px;color:var(--text3,#5E7187);margin-bottom:5px}' +
      '.erv-kpi .k-val{font-size:21px;font-weight:800;color:var(--text,#E6EDF5)}' +
      '.erv-kpi .k-sub{font-size:10.5px;color:var(--text3,#5E7187);margin-top:3px}' +
      '.erv-tl{display:flex;flex-direction:column;border:1px solid var(--border,#1f2e45);border-radius:10px;overflow:hidden}' +
      '.erv-tlrow{display:grid;grid-template-columns:84px 1fr auto;align-items:center;gap:10px;padding:8px 13px;font-size:12.5px;border-top:1px solid var(--border,#1f2e45)}' +
      '.erv-tlrow:first-child{border-top:none}' +
      '.erv-tlrow .tl-t{font-family:ui-monospace,monospace;color:var(--text3,#5E7187);font-size:12px}' +
      '.erv-tlrow .tl-conf{color:var(--text3,#5E7187);font-family:ui-monospace,monospace;font-size:11.5px;text-align:right}' +
      '.erv-none{font-size:13px;color:var(--text3,#5E7187);font-style:italic;padding:6px 2px}' +
      '.erv-greyed{border:1px dashed var(--border,#1f2e45);border-radius:12px;padding:20px;margin-top:4px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.012) 0 10px,transparent 10px 20px);color:var(--text3,#5E7187);font-size:12.5px;text-align:center}' +
      '.erv-greyed strong{display:block;color:var(--text2,#9FB0C3);font-size:13px;margin-bottom:4px}' +
      '.erv-disc{margin-top:20px;padding-top:14px;border-top:1px solid var(--border,#1f2e45);font-size:11px;line-height:1.55;color:var(--text3,#5E7187)}' +
      '.erv-disc .dxl{font-weight:700;color:var(--text2,#9FB0C3)}' +
      /* The review stands on Whole Night in place of the two "nothing is open" texts. Printing keeps to
         ONE of the two: the review alone when no recording is open or its own button asked, else the
         recording without it. The first form hid each child of `body`, `main` with this card included,
         and it stayed after the review closed, so every later report was one empty page. */
      'body[data-dx="night"] main:has(> #ecgReviewCard > .erv-banner) > :is(#aInfo,#dxEmpty){display:none !important}' +
      '@media print{#ecgReviewCard .erv-print{display:none !important}' +
      'body:not(.has-data) main:has(> #ecgReviewCard > .erv-banner) > :not(#ecgReviewCard),main:has(> #ecgReviewCard[data-only]) > :not(#ecgReviewCard){display:none !important}' +
      'body.has-data #ecgReviewCard:not([data-only]){display:none !important}}';
    var st = document.createElement('style');
    st.id = 'ecg-selfingest-css';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }
  /* §∅ AN ABSENT STAMP IS NOT 1970. Both sorts below once read an or-zero stamp key, so an undated
     recording or event took the first place in the list. A record with no finite stamp now sorts
     AFTER every dated one and keeps its insertion order; a measured stamp of 0 is still a stamp.
     Kept pure so tests/dex-tests.js can slice it out and run it. */
  function _byStamp(key) {
    return function (a, b) {
      var x = a ? a[key] : undefined,
        y = b ? b[key] : undefined;
      var fx = typeof x === 'number' && isFinite(x),
        fy = typeof y === 'number' && isFinite(y);
      if (fx && fy) return x - y;
      if (fx) return -1;
      if (fy) return 1;
      return 0;
    };
  }
  /* §6 · THE CONSUMER REBUILDS A DATE-LESS STAMP. `ganglior_events[]` carries `t` as a date-less
     wall-clock string, and the Clock Contract names the CONSUMER as the party that tolerates a
     `t`-only export. `_byStamp('tMs')` held every such event last and answered 0 for two of them,
     so a legacy export carrying a real `startEpochMs` and `t`-only events read its ingest order
     back, while the time column below printed `e.t` and looked fully populated: an order that is
     not time, with nothing on the surface saying so. `DexClock.sortEventsByClock` rebuilds the
     stamp from the recording's own date and rolls it past midnight, and it stays absence-last for
     an event it still cannot place. An anchor-less recording passes `null` and reads its arrival
     order back unchanged, which is the honest answer where no date exists to rebuild from. The
     shape is the fleet's, settled by PR 5162 over five sites; `hrvdex-app.js:327` is the review
     twin. `_byStamp` stays for the four recording lists, which carry an absolute `t0Ms` and have
     no date-less half to rebuild. */
  /* 🎫 One head row carries the evidence mark for the column. `conf` is a rule on the surge amplitude or a
     fixed value, so the mark is heuristic. The live event list gets the same mark from `ECGNumbers.marks`. */
  function _ervConfMark() {
    var R = window.MetricRegistry;
    return R && typeof R.badge === 'function' ? R.badge('heuristic', 'A simple rule gives the score') : 'evidence not stated \u00b7 ';
  }
  function ecgReviewTimeline(events, t0Ms) {
    var evs = Array.isArray(events) ? events.slice() : [];
    if (!evs.length) return '<div class="erv-none">No scored events in this export.</div>';
    evs = DexClock.sortEventsByClock(evs, typeof t0Ms === 'number' && isFinite(t0Ms) ? t0Ms : null);
    var CAP = 40,
      shown = evs.slice(0, CAP);
    var nm = function (e) {
      var i = e.impulse || 'event';
      if (i === 'autonomic_surge') return 'Autonomic surge';
      if (i === 'movement_onset') return 'Movement';
      if (i.indexOf('stage_') === 0) return 'Sleep stage · ' + i.slice(6);
      return i;
    };
    var h =
      '<div class="erv-tl"><div class="erv-tlrow"><span class="tl-t">time</span><span>event</span><span class="tl-conf">' +
      _ervConfMark() +
      'conf: a score from a simple rule</span></div>' +
      shown
        .map(function (e) {
          var when = e.t || '\u2014';
          return (
            '<div class="erv-tlrow"><span class="tl-t">' +
            _eesc(when) +
            '</span><span>' +
            _eesc(nm(e)) +
            '</span><span class="tl-conf">conf ' +
            _eesc(e.conf != null ? e.conf : '\u2014') +
            '</span></div>'
          );
        })
        .join('') +
      '</div>';
    if (evs.length > CAP) h += '<div class="erv-none">+ ' + (evs.length - CAP) + ' more events</div>';
    return h;
  }
  function ecgReviewView(review) {
    var rec = review.recording || {},
      hrv = review.hrv || {},
      t = hrv.time || {},
      fq = hrv.frequency || {},
      q = review.quality || {};
    var prov = review.provenance || {},
      bh = prov.buildHash || (review.derivedFrom && review.derivedFrom.buildHash) || null,
      gen = _ecgFmtGen(prov.generated || review.generated);
    var nv = function (v, d) {
      return v == null || Number.isNaN(v) ? d || '\u2014' : v;
    };
    var h =
      '<div class="erv-banner" role="status">' +
      '<span class="erv-tag"><span class="erv-dot"></span>Review mode</span>' +
      '<span>Loaded from export \u00b7 <strong>not recomputed</strong>' +
      (review.scrubbed ? ' \u00b7 <strong>scrubbed for sharing</strong>' : '') +
      '</span>' +
      '<span class="erv-meta">' +
      (bh ? 'built <code>' + _eesc(bh) + '</code>' : 'build unknown') +
      (gen ? ' on <code>' + _eesc(gen) + '</code>' : '') +
      '</span>' +
      '<span class="erv-spacer"></span>' +
      '<button class="erv-print" type="button" data-act="print">Save as PDF</button></div>';
    h += '<div class="erv-card">';
    h +=
      '<div class="erv-head"><span class="erv-title">ECGDex \u2014 ECG review</span>' +
      '<span class="erv-sub">' +
      _eesc(rec.tier || rec.mode || rec.source || 'recording') +
      (rec.durationMin != null ? ' \u00b7 ' + Math.round(rec.durationMin) + ' min' : '') +
      (rec.beats != null ? ' \u00b7 ' + _eesc(rec.beats) + ' beats' : '') +
      '</span></div>';
    h += '<div class="erv-sec">Summary</div>';
    /* 🎫 EACH NUMBER IN THE SENTENCE TAKES ITS DISC (Tern batch 68, A8). The eight KPI labels below
       were badged and this sentence, the line a clinician prints, stated the same figures bare. */
    var _evBadge = function (label) {
      return typeof evBadge === 'function' ? evBadge(label) + ' ' : '';
    };
    // #33310: the file names why it has no heart rate. The text comes from a file, so `_eesc` guards it.
    var _noHr = t.hr == null && typeof t.hrReason === 'string' ? codeWords(t.hrReason) : '';
    // An SDNN index is there only when the rate is a median of windows. Without it the rate is the whole-record mean.
    var _hrCover = t.hr != null && t.sdnnIndex == null && typeof t.wholeRecordHRReadShare === 'number' ? coverWords(t.wholeRecordHRReadShare) : '';
    h +=
      '<div class="erv-imp">' +
      _evBadge('Mean HR') +
      'Mean HR ' +
      (_noHr ? 'unmeasured (' + _eesc(_noHr) + ')' : _eesc(nv(t.hr)) + ' bpm' + (_hrCover && ' (' + _eesc(_hrCover) + ')')) +
      ' \u00b7 ' +
      _evBadge('SDNN') +
      'SDNN ' +
      _eesc(nv(t.sdnn)) +
      ' ms \u00b7 ' +
      _evBadge('rMSSD') +
      'rMSSD ' +
      _eesc(nv(t.rmssd)) +
      ' ms' +
      (q.analyzablePct != null ? ' \u00b7 ' + _evBadge('Analyzable') + 'analyzable ' + _eesc(q.analyzablePct) + '%' : '') +
      '. These numbers come from the export file. This page calculated none of them again.</div>';
    var kpis = [
      ['Mean HR', nv(t.hr), _noHr || 'bpm' + (_hrCover && ' · ' + _hrCover)],
      ['SDNN', nv(t.sdnn), 'ms'],
      ['rMSSD', nv(t.rmssd), 'ms'],
      ['pNN50', nv(t.pnn50), '%'],
      ['LF/HF', nv(fq.lfhf), 'ratio'],
      ['Analyzable', nv(q.analyzablePct), '%'],
      ['Mean SQI', nv(q.meanSQI), '0\u20131'],
      ['Beats', nv(rec.beats), 'count']
    ];
    h +=
      '<div class="erv-sec">Key metrics</div><div class="erv-kpis">' +
      kpis
        .map(function (k) {
          return '<div class="erv-kpi"><div class="k-lab">' + _evBadge(k[0]) + _eesc(k[0]) + '</div><div class="k-val">' + _eesc(k[1]) + '</div><div class="k-sub">' + _eesc(k[2]) + '</div></div>';
        })
        .join('') +
      '</div>';
    h += '<div class="erv-sec">Event timeline</div>' + ecgReviewTimeline(review.events, rec.startEpochMs);
    h +=
      '<div class="erv-sec">Raw signal</div>' +
      '<div class="erv-greyed"><strong>ECG waveform &amp; per-beat morphology not included</strong>Raw ECG samples are not carried in the export \u2014 review mode shows the derived HRV/quality layer only. Re-run the original *_ECG.txt for the waveform + morphology charts.</div>';
    h +=
      '<div class="erv-disc">' +
      (bh ? 'Provenance \u00b7 build <code>' + _eesc(bh) + '</code>' + (gen ? ' \u00b7 generated ' + _eesc(gen) : '') : 'Provenance \u00b7 build unknown') +
      '<br><span class="dxl">Tepna \u00b7 not a medical device.</span> Computes ECG/HRV patterns for personal self-quantification; does not diagnose, treat, or monitor any condition.' +
      '</div></div>';
    return h;
  }
  function ecgRenderReview(review) {
    if (typeof document === 'undefined' || !review) return;
    _ecgInjectReviewCSS();
    var host = document.getElementById('ecgReviewCard');
    if (!host) {
      host = document.createElement('section');
      host.id = 'ecgReviewCard';
      host.dataset.view = 'night'; // one page of the menu, like each other result block
      var m = document.querySelector('main') || document.body,
        at = document.getElementById('dxEmpty');
      m.insertBefore(host, at && at.parentNode === m ? at : m.firstChild);
      host.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('.erv-print')) host.dataset.only = '1';
      });
      window.addEventListener('afterprint', function () {
        delete host.dataset.only;
      });
    }
    delete host.dataset.only;
    host.innerHTML = ecgReviewView(review);
    host.style.display = '';
    if (window.DexUI) window.DexUI.show('night');
  }
  function ecgClearReview() {
    var h = document.getElementById('ecgReviewCard');
    if (h) {
      h.innerHTML = '';
      h.style.display = 'none';
    }
  }
  // F5 (SELF-INGEST-FOLLOWUPS-II): fleet convention — the review renderer is reachable via the node
  // namespace (<Node>.reviewView / .renderReview) so the suite's live review probe (and any global
  // caller) can drive it; the bare names stay IIFE-local.
  try {
    if (typeof window !== 'undefined' && window.ECGDex) {
      window.ECGDex.reviewView = ecgReviewView;
      window.ECGDex.renderReview = ecgRenderReview;
    }
  } catch (_rvx) {}

  function reportSkipped(foreign, nEcg) {
    /* A PPI file set aside for the firmware RR beside it is no error: with no ECG in the drop, the RR
       still loads. It keeps its line in the summary and never decides the message. */
    if (nEcg === 0 && foreign.every((f) => f.kind === 'supersededppi')) {
      showOK('Set aside ' + foreign.length + ' PPI file' + (foreign.length > 1 ? 's' : '') + ': the firmware RR file of this drop is used instead.');
      return;
    }
    const counts = {};
    foreign.forEach((f) => {
      let l = _FOREIGN_LABEL[f.kind] || 'non-ECG';
      if (f.kind === 'otherdevice') l = 'other-device sensor (' + _deviceName(f.device) + ')';
      counts[l] = (counts[l] || 0) + 1;
    });
    const summary = Object.keys(counts)
      .map((l) => counts[l] + '× ' + l)
      .join(', ');
    if (nEcg > 0) {
      showOK('Loaded ' + nEcg + ' ECG recording' + (nEcg > 1 ? 's' : '') + ' · ignored ' + foreign.length + ' other file' + (foreign.length > 1 ? 's' : '') + ' (' + summary + ').');
      return;
    }
    // §4: a companions-ONLY drop whose sidecars were ALL set aside as foreign-device — they don't belong
    // to the loaded recording. Report specifically (not the generic "no ECG → use PulseDex / OxyDex").
    if (RESULT && RESULT.deviceKey && foreign.some((f) => f.kind === 'otherdevice') && foreign.every((f) => f.kind === 'otherdevice' || f.kind === 'supersededppi')) {
      showErr(
        'Set aside ' +
          summary +
          ' — ' +
          (foreign.length > 1 ? 'they don’t' : 'it doesn’t') +
          ' match the loaded ' +
          _deviceName(RESULT.deviceKey) +
          ' recording. Drop the matching ' +
          _deviceName(RESULT.deviceKey) +
          ' sidecar, or load that device’s ECG first.'
      );
      return;
    }
    if (foreign.some((f) => f.kind === 'ppg')) {
      showErr(
        'No chest-strap ECG in this drop — these look like Polar Verity Sense optical files (' +
          summary +
          '). ECGDex needs a Polar H10 “…_ECG.txt” (last column “ecg [uV]”). For optical PPG / HRV, use PulseDex.'
      );
    } else if (foreign.some((f) => f.kind === 'spo2')) {
      showErr(
        'No raw ECG in this drop — set aside ' + summary + '. That looks like a pulse-oximeter SpO₂ file → load it in OxyDex. ECGDex reads a Polar “…_ECG.txt” waveform (last column “ecg [uV]”).'
      );
    } else {
      showErr('No raw ECG file in this drop — set aside ' + summary + '. ECGDex reads a Polar “…_ECG.txt” waveform (last column “ecg [uV]”); add the matching ECG file and drop again.');
    }
  }
  // §5 (ECG-INGEST-FOLLOWUPS): the per-app part-grouping + companion de-dupe now live in the shared,
  // gate-backed DexIngest.planIngest (§4 ECG-INGEST-FOLLOWUPS-II) — loadFiles consults it. The byte-
  // reading helper stays app-side: mergeFileParts reads a multi-part group's text and concatenates it.
  // small companion streams: read + concat in part order (header from part 1 only),
  // returning a single File the existing loader can consume unchanged.
  function mergeFileParts(parts) {
    const gen = _clearGen;
    return Promise.all(parts.map((f) => f.text())).then((texts) => {
      const m = DSP.mergeMultipart(parts.map((f, i) => ({ name: f.name, text: texts[i] })))[0];
      if (gen === _clearGen) addPartGap(DSP.partsRefusedText([m])); // Clear came during the read: the page says nothing
      if (!m.parts) return null; // no part is left, so there is no file to load
      const one = new File([m.text], m.name, { type: 'text/plain' });
      _partsOf.set(one, parts);
      return one;
    });
  }
  /* Two files hold the same bytes. A part of a night is large, so this reads one block at a time. */
  async function sameBytes(a, b) {
    if (a.size !== b.size) return false;
    const BLOCK = 4 << 20;
    for (let at = 0; at < a.size; at += BLOCK) {
      const [x, y] = await Promise.all([a.slice(at, at + BLOCK).arrayBuffer(), b.slice(at, at + BLOCK).arrayBuffer()]);
      const p = new Uint8Array(x),
        q = new Uint8Array(y);
      if (p.length !== q.length) return false;
      for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
    }
    return true;
  }
  /* The main ECG goes to the worker as files, so `mergeMultipart` does not see it. This is the same
     rule for files: one copy of each part, and no copy of a part whose copies differ. */
  async function settleFileParts(files) {
    const keep = [],
      refused = [];
    const byPart = new Map();
    files.forEach((f) => {
      const n = DSP.partKey(f.name).part;
      byPart.set(n, (byPart.get(n) || []).concat(f));
    });
    for (const [n, copies] of byPart) {
      let same = true;
      for (let i = 1; same && i < copies.length; i++) same = await sameBytes(copies[0], copies[i]);
      if (same) keep.push(copies[0]);
      else refused.push(n);
    }
    keep.fileParts = DSP.filePartsOf(
      files.map((f) => f.name),
      refused
    );
    return keep;
  }
  /* THE QUEUE MOVES ON AFTER EACH END OF A LOAD (Shrike EQ-1). Only a good analysis removed the head,
     so one file that could not be read, or held no ECG, blocked every later file and every later drop,
     and the page said nothing. Each end of a load now calls `_finishJob`: a result, a refusal of the
     parser, a failed read, a worker that died. An entry starts once, and only when the sidecars of its
     own drop are read. */
  function _processQueue() {
    const job = _loadQueue[0];
    if (!job || job.started || !job.drop.ready) return;
    job.started = true;
    _runsFiles = job.drop.runs;
    _seamsFiles = job.drop.seams;
    const names = job.parts.map((f) => f.name);
    if (!DSP.partsDoubled(names).length) {
      job.parts.fileParts = DSP.filePartsOf(names, []);
      loadECGFile(job.parts, job);
      return;
    }
    const base = DSP.partKey(names[0]).base;
    settleFileParts(job.parts).then(
      (keep) => {
        if (!_jobLive(job)) return; // the reader cleared the page during the read
        addPartGap(DSP.partsRefusedText([{ name: base, fileParts: keep.fileParts }]));
        if (keep.length) {
          loadECGFile(keep, job);
          return;
        }
        _finishJob(job, 'Could not read ' + base + ': no part of it is left.');
      },
      (err) => _finishJob(job, 'Could not read ' + base + (err && err.message ? ': ' + err.message : '') + '.')
    );
  }
  /* false for a load whose entry a reset took away: its late answer is not shown on the cleared page. */
  function _jobLive(job) {
    return _loadQueue[0] === job;
  }
  function _finishJob(job, failMsg) {
    if (!_jobLive(job)) return;
    if (failMsg) _queueFails.push(failMsg);
    // each good recording clears the alerts when it starts, so the files that failed are named again
    if (_queueFails.length) showErr(_queueFails.join(' '));
    _loadQueue.shift();
    if (!failMsg) job.drop.replaced = null;
    else if (!_loadQueue.some((j) => j.drop === job.drop)) _putBack(job.drop);
    if (failMsg) _handBack(job);
    _leaveFiles();
    if (_loadQueue.length) setTimeout(_processQueue, 40);
  }
  function recordingsSorted() {
    return Object.values(allRecordings).sort(_byStamp('t0Ms'));
  }

  function renderRecSwitcher() {
    const list = recordingsSorted(),
      wrap = $('recSwitcher');
    if (!wrap) return;
    if (list.length <= 1) {
      wrap.style.display = 'none';
      wrap.innerHTML = '';
      return;
    }
    wrap.style.display = 'block';
    const fmt = window.ECGCross ? window.ECGCross.fmtDateTimeUTC : (ms) => String(ms);
    wrap.innerHTML =
      '<div class="sec-label" style="margin-top:10px">Recordings · ' +
      list.length +
      '</div>' +
      list
        .map((s) => {
          const k = s._key,
            active = k === activeKey,
            q = sc(s.analyzablePct, 90, 75);
          return (
            '<button class="rec-item ' +
            (active ? 'active' : '') +
            '" data-key="' +
            k +
            '">' +
            '<div class="ri-top"><span class="ri-date">' +
            (s.t0Ms != null ? fmt(s.t0Ms) : 'undated') +
            '</span><span class="ri-q ' +
            q +
            '">' +
            pv(s.analyzablePct, '%') +
            '</span></div>' +
            '<div class="ri-sub">' +
            durTxt(s.durSec) +
            ' · ' +
            // ∅ — the unit rides inside the measured arm: an absent median reads `—`, never `null bpm`.
            (s.dispHrReason ? 'no heart rate (' + codeWords(s.dispHrReason) + ')' : pv(s.dispHr, ' bpm')) +
            ' · rMSSD ' +
            pv(s.dispRm) +
            (s.dispBasis === 'epoch-median' ? ' · medians of 5-minute windows' : '') +
            '</div></button>'
          );
        })
        .join('');
    wrap.querySelectorAll('.rec-item').forEach((b) => b.addEventListener('click', () => selectRecording(b.getAttribute('data-key'))));
  }
  function selectRecording(key) {
    const r = allRecordings[key];
    if (!r) return;
    activeKey = key;
    RESULT = r;
    $('aOK').classList.remove('show'); // the message names the recording before this one
    // `r` holds its own device files. The slots hold only a file that waits for its ECG, so a click leaves them.
    renderAll(r);
    renderRecSwitcher();
    renderCrossNight();
  }

  /* `own` = metrics whose z belongs to the newest dated recording. `based` = metrics with three values or more. */
  function baselineText(own, based) {
    if (!based) return 'No baseline yet. A metric needs three recordings with a value.';
    if (!own) return 'There is a baseline, but the app cannot compare the newest recording with it. That recording has no usable value or no date.';
    const some = own < based ? own + ' of the ' + based + ' metrics' : 'the ' + (own === 1 ? '1 metric' : own + ' metrics');
    return 'In ' + some + ' with a baseline, the newest recording is within ±' + DexKernel.K.Z_HEADLINE + 'σ.';
  }

  function renderCrossNight() {
    const sec = $('crossNightSection');
    if (!sec) return;
    const list = recordingsSorted();
    if (list.length < 2 || !window.ECGCross) {
      sec.style.display = 'none';
      return;
    }
    sec.style.display = 'block';
    const UI2 = window.ECGUI;
    /* XN-1, XN-2 (Jay #19646, Tern #19680) — THE PAGE PRINTS THE BLOCK THE EXPORT WRITES. The page
       held a second metric list, a second weighting and a second engine call over the list order, so
       an undated recording took the place of the newest night: the page printed a direction and a z
       of one sign where the export refused the direction and printed a z of the other. The block
       orders the recordings, weights them, refuses the direction over an undated one, and reads the
       z from the newest DATED one. An unmeasured analyzable share keeps the weight floor and travels
       as `window.weightAbsentCount`, and the note prints that count. */
    const block = window.ECGCross.crossNightBlock(list);
    const defs = window.ECGCross.METRICS;
    const nWeightAbsent = block.window.weightAbsentCount;
    const nUndated = block.window.undatedCount;
    const tCol = (lbl) => (lbl === 'improving' ? 'ok' : lbl === 'declining' ? 'bad' : 'neutral');
    /* The box speaks of the newest recording, so it counts only a z of the newest DATED one, as the callouts do. */
    const newest = block.series.reduce((k, row, i) => (row.t0Ms != null ? i : k), -1);
    let rows = '',
      nRows = 0,
      nBased = 0,
      nOwn = 0;
    defs.forEach((m) => {
      const M = block.metrics[m.id];
      // One recording gives no spread and no trend, so the metric draws no row. The headline counts the rows.
      if (!M || !(M.n >= 2)) return;
      nRows++;
      if (M.n >= 3) nBased++;
      if (M.baseline.zLatest != null && M.baseline.zItem === newest) nOwn++;
      const st = {
        mean: M.central.mean,
        sd: M.central.sd,
        cv: M.central.cv,
        slopePerDay: M.trend.slopePerDay,
        slopePerRecording: M.trend.slopePerRecording,
        tau: M.trend.mannKendall.tau,
        p: M.trend.mannKendall.p,
        trendLabel: M.trend.label,
        trendLabelReason: M.trend.labelReason,
        zLatest: M.baseline.zLatest,
        zSaturated: !!M.baseline.zSaturated
      };
      const col = st.trendLabel === 'improving' ? UI2.COLORS.green : st.trendLabel === 'declining' ? UI2.COLORS.red : UI2.COLORS.blue;
      /* ∅ — THE SPARK KEEPS EVERY RECORDING ON ITS AXIS. The statistics above read the measured
         recordings only. The spark reads every row of the block: a recording with no value is a
         point with a null `y`, and `lineChart` lifts the line there. */
      const sparkPts = block.series.map((row, i) => ({ x: i, y: row.values[m.id] ?? null }));
      const spark = UI2.lineChart(sparkPts, col, { W: 200, H: 52, label: escapeHTML(m.label) + ' of each recording', med: st.mean });
      /* XN-5 (Tern #19680) — the colour of a deviation knows the good direction. A large z in the good
         direction is neutral: it can also be an artifact, so it gets no green. A metric with no good
         direction is neutral. The size alone put red on an improvement. */
      const zAbs = st.zLatest == null ? null : Math.abs(st.zLatest);
      const zAgainst = zAbs != null && (m.goodDirection === 'up' ? st.zLatest < 0 : m.goodDirection === 'down' ? st.zLatest > 0 : false);
      const zCol = zAbs == null || (zAbs >= DexKernel.K.Z_WARN && !zAgainst) ? 'neutral' : zAbs >= DexKernel.K.Z_BAD ? 'bad' : zAbs >= DexKernel.K.Z_WARN ? 'warn' : 'ok';
      rows +=
        '<tr><td class="cn-metric fmt-m">' +
        evBadge(m.label) +
        m.label +
        '<span style="opacity:.5"> ' +
        m.unit +
        '</span></td>' +
        '<td class="cn-spark">' +
        spark +
        '</td>' +
        '<td class="mono">' +
        st.mean +
        '<span style="opacity:.5"> ±' +
        // The engine rounds the spread to one digit, so a small one arrives as 0 beside a CV above 0.
        (st.sd === 0 && st.cv > 0 ? 'less than 0.05' : st.sd) +
        '</span></td>' +
        '<td class="mono">' +
        // XN-3 — the engine answers a null CV at a mean of 0, and the cell printed "null%".
        (st.cv == null ? '—' : st.cv + '%') +
        '</td>' +
        '<td class="mono">' +
        // §9.4: the SUFFIX follows the basis. An undated series has no per-day slope, so it reports
        // its per-recording slope labelled `/rec` — the number is still useful, it just is not a
        // rate per day, and printing it as one overstated the trend by the ratio of span to count.
        (st.slopePerDay != null ? (st.slopePerDay > 0 ? '+' : '') + st.slopePerDay : st.slopePerRecording != null ? (st.slopePerRecording > 0 ? '+' : '') + st.slopePerRecording : '—') +
        '<span style="opacity:.5">' +
        (st.slopePerDay != null ? '/d' : st.slopePerRecording != null ? '/rec' : '') +
        '</span></td>' +
        '<td class="mono">' +
        (st.tau == null ? '—' : st.tau) +
        ' <span style="opacity:.5">p' +
        (st.p == null ? '—' : st.p) +
        '</span></td>' +
        '<td><span class="cn-trend ' +
        tCol(st.trendLabel) +
        '">' +
        (window.CrossNightEnvelope ? window.CrossNightEnvelope.trendText(st.trendLabel, st.trendLabelReason) : st.trendLabel) +
        '</span></td>' +
        '<td class="mono"><span class="cn-z ' +
        zCol +
        '">' +
        // ∅ — AT the clamp bound the z is a FLOOR on |z|, not a sigma (residue `2026-11-11-crossnight-z-prints-a-saturated-clamp`), so the card prints the inequality.
        (st.zLatest == null ? '—' : (st.zSaturated ? (st.zLatest > 0 ? '≥ +' : '≤ −') + Math.abs(st.zLatest) : (st.zLatest > 0 ? '+' : '') + st.zLatest) + 'σ') +
        '</span></td></tr>';
    });
    $('crossNightTable').innerHTML = !nRows
      ? ''
      : '<table class="cn-table" style="width:100%;border-collapse:collapse"><thead><tr>' +
        '<th style="text-align:left">Metric</th><th style="text-align:left">Trend</th><th style="text-align:left">Mean</th><th style="text-align:left">CV</th><th style="text-align:left">Slope</th><th style="text-align:left">Mann–Kendall</th><th style="text-align:left">Direction</th><th style="text-align:left">Latest z</th>' +
        '</tr></thead><tbody>' +
        rows +
        '</tbody></table>';
    /* XN-7 — a metric with fewer than two measured recordings has no row, and this line counts the
       rows. A table with no row makes no statement about a baseline. The callouts are the ranked list
       of the block, so the page and the export name the same metrics. */
    const reachedLine = nRows + ' of ' + defs.length + ' metrics hold two measured recordings.';
    $('crossNightHeadline').innerHTML =
      '<div class="cn-head-label">Newest recording vs baseline</div>' +
      block.headline.map((h) => '<div class="cn-head-item">' + h + '</div>').join('') +
      '<div class="cn-head-item dim">' +
      (block.headline.length ? '' : baselineText(nOwn, nBased) + ' ') +
      reachedLine +
      '</div>';
    $('crossNightNote').innerHTML =
      list.length +
      " recordings · OLS slope vs date + non-parametric <b>Mann–Kendall</b> (τ, p) for short noisy series · personal-baseline <b>z-scores</b> · coverage-weighted by each night's analyzable %. The dashed line is the mean. The same <code>crossNight()</code> engine powers PpgDex &amp; OxyDex trends." +
      (nUndated ? ` <b>${nUndated} of ${list.length} recordings carry no date</b> — a metric that holds one has no slope per day and no direction, and its z reads the newest dated recording.` : '') +
      (nWeightAbsent ? ` <b>${nWeightAbsent} of ${list.length} recordings carry no measured analyzable share</b> — unmeasured, held at the 0.05 weight floor, not measured at 5 %.` : '');
  }

  /* ONE ROAD — the payload now lives in `ecgdex-dsp.js ecgBuildSummaryExport`, where a committed
     fixture reads the bytes. The app keeps only the app-realm globals the builder must not reach
     for itself. */
  function buildV2(r) {
    return DSP.buildSummaryExport(r, {
      kernel: window.DexKernel || null,
      provenance: window.GangliorProvenance ? GangliorProvenance.stamp() : null
    });
  }
  function exportJSON() {
    const list = recordingsSorted();
    if (list.length <= 1) {
      const r = list[0] || RESULT;
      if (!r) return;
      dl(JSON.stringify(buildV2(r), null, 2), exportName({ node: 'ECGDex', t0Ms: r.t0Ms, kind: 'summary', ext: 'json' }), 'application/json;charset=utf-8');
      showOK('Exported full AI-readable JSON (' + r.epochs.length + ' epoch records + all metrics + schema/units).');
    } else {
      // span-aware series filename: anchor = earliest recording, span = first→last (days).
      const _ts = list.map((x) => x.t0Ms).filter((v) => v != null);
      const _aT0 = _ts.length ? UI.extent(_ts)[0] : null;
      const _aSpan = DexExport.seriesDays(_ts);
      /* ONE ROAD — `ecgdex-dsp.js ecgBuildSeriesExport` builds the envelope and maps the
         per-recording builder over the SAME sorted list. It also reads one `generated` stamp,
         where this road read two. */
      const payload = DSP.buildSeriesExport(list, {
        kernel: window.DexKernel || null,
        provenance: window.GangliorProvenance ? GangliorProvenance.stamp() : null,
        crossNight: window.ECGCross.crossNightBlock(list)
      });
      dl(JSON.stringify(payload, null, 2), exportName({ node: 'ECGDex', t0Ms: _aT0, kind: 'series', ext: 'json', spanDays: _aSpan }), 'application/json;charset=utf-8');
      showOK('Exported ' + list.length + ' recordings (array of v2.0 envelopes + crossNight aggregates).');
    }
  }

  /* The page shows no recording: each card, the switcher and the sidebar are empty. */
  function _blank() {
    document.body.classList.remove('has-data');
    {
      const w = $('recSwitcher');
      if (w) {
        w.style.display = 'none';
        w.innerHTML = '';
      }
    }
    {
      const c = $('crossNightSection');
      if (c) c.style.display = 'none';
    }
    [
      'scopeSection',
      'qualitySection',
      'kpiQuality',
      'chartsSection',
      'morphSection',
      'slDyn',
      'hypnoCard',
      'stabilityCard',
      'cvhrCard',
      'crcCard',
      'trendCard',
      'slXchk',
      'valCard',
      'hrCard',
      'accCard',
      'gangSection'
    ].forEach((id) => {
      const e = $(id);
      if (e) e.style.display = 'none';
    });
    ['slKPI', 'slTbl'].forEach((id) => ($(id).style.display = 'none'));
    $('kpiGrid').classList.remove('show');
    $('kpiGrid').innerHTML = '';
    $('tblWrap').classList.remove('show');
    $('tblBody').innerHTML = '';
    $('ctxBanner').style.display = 'none';
    $('exportBar').classList.remove('show');
    $('sidebarDataCard').style.display = 'none';
    $('ecgChip').classList.remove('show');
    if (window.ECGProfile) window.ECGProfile.hide();
  }
  function resetAll() {
    RESULT = null;
    /* The network's answers are keyed weakly on the result, so they go with it; the slot is cleared
       so a late answer of the old night finds no card to write. */
    DEVICE_RR = null;
    DEVICE_HR = null;
    DEVICE_ACC = null;
    ACC_FS = null;
    allRecordings = {};
    edfSources = {};
    activeKey = null;
    _known.clear();
    if (window.GangliorProvenance) window.GangliorProvenance.takeBackAll(); // the page holds no file
    if (_loadQueue.length && _loadQueue[0].worker) _loadQueue[0].worker.terminate();
    _loadQueue = [];
    _queueFails = [];
    _clearGen++;
    _laneStop();
    _running = null;
    $('prog').classList.remove('show');
    _replaceMode = false;
    _drops.clear();
    _reading.clear();
    if (UI.endAsk) UI.endAsk(); // a question about files goes with the page
    _blank();
    ['rr', 'hr', 'acc'].forEach(_cardOff);
    $('aInfo').classList.add('show');
    clearAlertsExceptInfo();
  }

  // re-run only the personalisation-dependent renders when the user edits a profile field
  function reRenderProfile() {
    if (!RESULT) return;
    if (window.ECGProfile) window.ECGProfile.render(RESULT);
    renderKPI(RESULT);
    renderTable(RESULT);
  }

  // ─── alerts / progress ───────────────────────────────────────────────────────
  /* `early` holds the first figures of a night that are final before the analysis ends. */
  function progress(pct, msg, early) {
    $('prog').classList.add('show');
    $('progBar').style.width = pct + '%';
    $('proc').textContent = msg || '';
    if (early && UI.loadNumbers) UI.loadNumbers(early);
  }
  function clearAlerts() {
    ['aInfo', 'aOK', 'aErr'].forEach((id) => $(id).classList.remove('show'));
  }
  function clearAlertsExceptInfo() {
    ['aOK', 'aErr'].forEach((id) => $(id).classList.remove('show'));
  }
  /* The parts that a drop does not hold stay on the page until the next drop. The OK line goes away
     after some seconds, and a new message replaces it. Text only: a file name is not trusted. */
  function showPartGap(msg) {
    let el = $('partGapLine');
    if (!el) {
      if (!msg) return;
      el = document.createElement('div');
      el.id = 'partGapLine';
      el.setAttribute('role', 'status');
      const anchor = $('aErr');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor.nextSibling);
      else document.body.appendChild(el);
    }
    el.className = msg ? 'alert alert-red show' : 'alert';
    el.textContent = msg ? '⚠ ' + msg : '';
  }
  /* A refused part is known only after a read, so its sentence goes behind the one that is there. */
  function addPartGap(msg) {
    if (!msg) return;
    const el = $('partGapLine');
    const was = el && el.classList.contains('show') ? el.textContent.replace(/^⚠ /, '') : '';
    showPartGap(was ? was + ' ' + msg : msg);
  }
  function showOK(m) {
    $('aOKmsg').textContent = m;
    $('aOK').classList.add('show');
    setTimeout(() => $('aOK').classList.remove('show'), 6500);
  }
  function showErr(m) {
    $('aErrmsg').textContent = m;
    $('aErr').classList.add('show');
  }

  // ════════════════════════════════════════════════════════════════════════
  //  WIRE UP
  // ════════════════════════════════════════════════════════════════════════
  function init() {
    // profile (loads from localStorage, wires re-render on edit)
    if (window.ECGProfile) window.ECGProfile.init(reRenderProfile);
    // a print of a page that still draws holds every card
    window.addEventListener('beforeprint', () => drawRest());

    // theme
    const tb = $('themeBtn');
    tb.addEventListener('click', () => {
      document.body.classList.toggle('light');
      tb.textContent = document.body.classList.contains('light') ? 'Dark' : 'Light';
      if (SCOPE && RESULT) {
        SCOPE.draw();
        SCOPE.drawMini();
      }
    });

    // ecg input
    if (UI.onLoadStop) UI.onLoadStop(stopLoad);
    const zone = $('ecgZone'),
      input = $('ecgInput');
    // skip clicks on interactive children (the Choose-File button is now data-act="clickEl";
    // the zone must not also fire input.click() — CSP-strict handler migration).
    zone.addEventListener('click', (e) => {
      if (e.target.closest('button,a,label,select,input')) return;
      input.click();
    });
    input.addEventListener('change', (e) => {
      const fs = e.target.files;
      if (fs && fs.length) loadFiles(fs);
      e.target.value = '';
    });
    input.addEventListener('cancel', () => {
      _replaceMode = false; // no file was chosen, so the next drop replaces none
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('drag');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('drag');
      const fs = e.dataTransfer.files;
      if (fs && fs.length) loadFiles(fs);
    });
    $('genBtn').addEventListener('click', genSynthetic);
    // The demo link of the start page: made-up data only.
    if (location.hash === '#demo') setTimeout(genSynthetic, 200);
    // §3 step 2 — the shared patient axis. Guarded: the control only exists on the bundled page.
    var _gp = $('genPatientBtn');
    if (_gp) _gp.addEventListener('click', genSyntheticPatient);
    $('replaceBtn').addEventListener('click', () => {
      _replaceMode = true;
      input.click();
    });
    {
      const ab = $('addRecBtn');
      if (ab)
        ab.addEventListener('click', () => {
          _replaceMode = false;
          input.click();
        });
    }

    // device cross-check loaders
    $('rrInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) loadDeviceRR(f);
    });
    $('hrInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) loadDeviceHR(f);
    });
    $('accInput').addEventListener('change', (e) => {
      // The ACC and its `_ACCRUNS.txt` may arrive together; the sidecar is told apart by name, never by order.
      const fs = Array.from(e.target.files || []);
      const isRuns = (f) => /_ACCRUNS\b|_ACCRUNS\./i.test(f.name);
      const f = fs.find((x) => !isRuns(x));
      if (f) askFiles(fs, () => loadDeviceACC(f, fs.find(isRuns) || null));
    });

    // scope controls
    $('zoomIn').addEventListener('click', () => SCOPE && SCOPE.zoom(0.7));
    $('zoomOut').addEventListener('click', () => SCOPE && SCOPE.zoom(1.4));
    $('zoomFit').addEventListener('click', () => SCOPE && SCOPE.fitAll());
    $('spanSel').addEventListener('change', (e) => {
      if (SCOPE) SCOPE.setSpanSec(parseFloat(e.target.value));
    });

    // exports
    $('btnRR').addEventListener('click', exportRR);
    $('btnEDF').addEventListener('click', exportEDF);
    $('btnHRV').addEventListener('click', exportWelltoryCSV);
    $('btnJSON').addEventListener('click', exportJSON);
    if ($('btnCSV')) $('btnCSV').addEventListener('click', exportCSV);
    $('btnClear').addEventListener('click', resetAll);

    // depth-tier mode bar (Core / Advanced / Research) — shared suite mechanism.
    // First run in this node defaults to Research (full disclosure) so the whole
    // pipeline — including the ACC research cards — is visible out of the box.
    if (window.MetricRegistry) {
      let stored = null;
      try {
        stored = localStorage.getItem('dex_depth_tier');
      } catch {}
      MetricRegistry.mountDepthSelector($('modeBar'));
      if (!stored) MetricRegistry.setTier('research');
    }

    // sidebar scroll-spy
    const navItems = [...document.querySelectorAll('.sb-nav .sb-item')];
    function setActive(id) {
      navItems.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + id));
    }
    navItems.forEach((a) => a.addEventListener('click', () => setActive(a.getAttribute('href').slice(1))));
    const spy = new IntersectionObserver(
      (es) => {
        const vis = es.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: '-18% 0px -72% 0px', threshold: [0, 0.25, 0.5, 1] }
    );
    [
      'sec-input',
      'heroTop',
      'scopeSection',
      'sec-profile',
      'slKPI',
      'kpiQuality',
      'qualitySection',
      'chartsSection',
      'morphSection',
      'slDyn',
      'hypnoCard',
      'slXchk',
      'valCard',
      'hrCard',
      'accCard',
      'gangSection',
      'slTbl'
    ].forEach((id) => {
      const e = $(id);
      if (e) spy.observe(e);
    });
    if (navItems[0]) navItems[0].classList.add('active');
  }
  // Event-delegation actions (CSP strict script-src — dex-actions.js). print/clickEl are DexActions
  // builtins; the profile toggle is an ECGDex global (ecgdex-profile.js).
  if (window.DexActions)
    DexActions.registerAll({
      ecgProfileToggle: function () {
        ecgProfileToggle();
      },
      // Hypnogram export (hypno-export.js): the 30 s epochs of the stage network, unscored epochs left empty.
      hypnoExport: function (el) {
        const hx = window.HypnoExport;
        const net = RESULT && RESULT.stageNet;
        if (!net || !net.epochs || !net.epochs.length || !hx) return;
        try {
          const mins = net.epochSec / 60;
          const h = hx.fromEpochList(
            net.epochs.map((e, i) => ({ tMin: i * mins, stage: _stageCase(e.stage) })),
            {
              startMs: RESULT.t0Ms,
              epochSec: net.epochSec,
              source: { node: 'ECGDex', method: 'Built-in stage network ' + String(net.id || 'unnamed') + ' (estimate, not a validated hypnogram)' }
            }
          );
          const csv = el.dataset.fmt === 'csv';
          dl(
            csv ? hx.toViewerCsv(h) : JSON.stringify(hx.toJson(h), null, 2),
            exportName({ node: 'ECGDex', t0Ms: RESULT.t0Ms, kind: 'hypnogram', ext: csv ? 'csv' : 'json' }),
            csv ? 'text/csv' : 'application/json;charset=utf-8'
          );
        } catch (e) {
          window.alert('Hypnogram export: ' + e.message);
        }
      }
    });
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
