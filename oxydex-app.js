/* ════ OxyDex · APP · UI HELPERS · EXPORTS (oxydex-app.js) ──────────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Loaded LAST: UI helper utilities and all exporters (CSV / JSON / parser
   self-download). Page-level glue (mode toggle, theme, mobile nav, #demo
   autoload) stays as small inline <script> blocks in the shell.
   Load order: oxydex-util → oxydex-profile → oxydex-dsp → oxydex-render → oxydex-app.
   ES module (ESM-MIGRATION deep-3): the imports below make that load order a real
   dependency edge (oxydex-util stays classic — it loads before all modules).
   ════════════════════════════════════════════════════════════════════════ */
import './oxydex-profile.js';
import './oxydex-dsp.js';
import './oxydex-render.js';
import './oxydex-fusion.js';
// ESM-MIGRATION Phase 4: explicit DSP-helper imports — destructured from the namespace's
// _bare surface (the app shell sets __DEX_NAMESPACED__, so the bare-global spray no longer
// runs on this page; every DSP helper this module uses is named here, import-style).
const { APP_VERSION, handleFiles, oxyBuildNightElement, oxyBuildGangliorEvents } = window.OxyDex._bare;
// mutable page state: bridge bare window.allNights ↔ the DSP-owned OxyDex.allNights (the DSP's own
// window proxy is spray-guarded and no longer installs here; sibling modules read it bare).
Object.defineProperty(window, 'allNights', {
  configurable: true,
  get: function () {
    return window.OxyDex.allNights;
  },
  set: function (v) {
    window.OxyDex.allNights = v;
  }
});

// ═══════════════════════════════════════════
// UI helpers
// ═══════════════════════════════════════════
/* The DSP names its place in a load: 0 is a stop, 95 the drawing, 100 the end. The panel of dex-load-render.js
   shows it, and the reader below counts the files. A batch that ends while another one still reads ends nothing. */
function setProgress(pct) {
  if (!READ || READ.done < READ.total) return;
  if (pct > 0 && pct < 95) return;
  if (pct >= 95 && pct < 100) {
    window.DexLoad.step(READ.total + 1, 'drawing the pages');
    return;
  }
  leaveDoubles();
  READ = null;
  if (pct >= 100) window.DexLoad.done();
  else window.DexLoad.stop();
  stagePump(); // stages that still run get their ring back
}
function setStatus(msg) {
  var el = document.getElementById('procStatus');
  if (!el) return;
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
}
function showError(msg) {
  setProgress(0);
  setStatus('');
  var el = document.getElementById('errorMsg');
  if (!el) return;
  el.textContent = '⚠ ' + msg;
  el.style.display = 'block';
}
function reset() {
  safeStyle('uploadArea', 'display', 'block');
  setIfPresent('fileInput', 'value', '');
  safeStyle('errorMsg', 'display', 'none');
  setStatus('');
}
function addMoreFiles() {
  // Show upload area, scroll to top, then trigger native file picker.
  // The fileInput change handler appends new nights to allNights without
  // clearing existing data, so this is a true "append" flow.
  reset();
  try {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (_) {
    window.scrollTo(0, 0);
  }
  setTimeout(function () {
    var fi = document.getElementById('fileInput');
    if (fi) fi.click();
  }, 60);
}
function clearAll() {
  allNights = {};
  READ = null;
  GAVE = new Map();
  if (window.GangliorProvenance) window.GangliorProvenance.takeBackAll(); // the page holds no file
  stagePump();
  window.DexLoad.stop();
  // SECURITY-REMEDIATION-2026-07-11 F5: "Clear" also drops the persisted raw-recording cache keys
  // (F4 stopped writing them, but old entries can linger from a prior version). removeItem is a no-op
  // on absent keys. A suite-wide "erase all data on this device" lives in dex-forget.js (profile panel).
  try {
    ['oxydex_last_csv', 'oxydex_last_name', 'o2ring_last_csv', 'o2ring_last_name'].forEach(function (k) {
      localStorage.removeItem(k);
    });
  } catch (_cl) {}
  // SELF-INGEST: clearing data also exits review mode (the reloaded export's context no longer applies).
  try {
    window._oxyReview = null;
    var _b = document.body;
    if (_b) _b.classList.remove('oxy-review');
  } catch (_cr) {}
  _lineChartCache = {};
  window._upHRrest = null;
  setIfPresent('results', 'innerHTML', '');
  safeStyle('results', 'display', 'none');
  safeStyle('errorMsg', 'display', 'none');
  if (window.OxyLook) window.OxyLook.clear();
  setStatus('');
  reset();
}

// ═══════════════════════════════════════════
// THE LOAD — one file after the other, with a ring and a stop button
// ═══════════════════════════════════════════
/* The page reads the files itself. One night of 1 Hz needs a part of a second, so a pause between two files keeps
   the ring and the buttons alive. The slow part is the sleep stages, and those have a worker (below).
   STOP drops the whole batch: the reads that wait never end, so `handleFiles` adds nothing, and what the read
   files left in the bags of the page goes back to its state before the batch. Files that come during a load
   join its batch, and a load whose files are all read is complete: `ends` holds the counts where one is. */
let READ = null; // { total, done, mb, doneMb, asks, keep, ends, chain, t0, from }
const ASK_MB = 50;
const READ_BAGS = ['_csvParseErrors', '_oxyRtcSidecarEmpty', '_oxyRtcLog', '_oxyAcqEvidence', '_oxyReview', '_oxyW2R', '_oxyW2', '_oxyW2S'];
const never = () => new Promise(() => {});
const sizeMb = (f) => f.size / 1e6;

/* The nights that each file of a load gave. `handleFiles` leaves a night out that the page has already. When the
   page holds no night of a file, that file is behind no export, so it leaves the record of inputs. */
let GAVE = new Map(); // File → its nights
function leaveDoubles() {
  const held = new Set(Object.values(allNights));
  const out = [...GAVE.keys()].filter((f) => !GAVE.get(f).some((n) => held.has(n)));
  GAVE = new Map();
  if (out.length && window.GangliorProvenance) window.GangliorProvenance.takeBack(out);
}

function bagsKeep() {
  return READ_BAGS.map((k) => {
    const v = window[k];
    return Array.isArray(v) ? v.slice() : v && typeof v === 'object' ? Object.assign({}, v) : v;
  });
}
function bagsRenew(run) {
  if (!run.ends.delete(run.done)) return;
  run.keep = bagsKeep();
  run.files = [];
}
function readPanel() {
  READ.asks = false;
  READ.t0 = performance.now();
  READ.from = READ.doneMb;
  window.DexLoad.start({ title: 'Reading the files, then drawing the pages', steps: READ.total + 1, key: 'read', size: READ.mb - READ.doneMb, stop: readStop });
}
function batchStart(files) {
  const mb = files.reduce((a, f) => a + sizeMb(f), 0);
  stageRing = null; // the panel belongs to the read now, and to its question
  if (READ) {
    READ.ends.add(READ.total);
    if (READ.done === READ.total) bagsRenew(READ);
    READ.total += files.length;
    READ.mb += mb;
    if (!READ.asks) readPanel();
    return;
  }
  READ = { total: files.length, done: 0, mb, doneMb: 0, asks: mb > ASK_MB, keep: bagsKeep(), files: [], ends: new Set(), chain: Promise.resolve(), t0: 0, from: 0 };
  if (!READ.asks) {
    readPanel();
    return;
  }
  const run = READ;
  run.chain = new Promise((go) => {
    window.DexLoad.ask({
      title: 'These files are very large',
      text: `They hold ${Math.round(mb)} MB. The page reads one file after the other and does not answer while it works on a large one. You can stop between two files.`,
      yes: 'Read the files',
      no: 'Do not read them',
      go: () => {
        if (READ !== run) return;
        readPanel();
        go();
      },
      stop: readStop
    });
  });
}
function readFileInTurn(f) {
  const run = READ;
  const out = run.chain.then(() => (READ === run ? readOne(run, f) : never()));
  run.chain = out;
  return out;
}
function readOne(run, f) {
  /* Seconds for the whole load, from the files of this load that are ready. */
  const got = run.doneMb - run.from,
    gone = (performance.now() - run.t0) / 1000;
  window.DexLoad.step(run.done + 1, `reading file ${run.done + 1} of ${run.total}`, got > 0 ? (gone / got) * (run.mb - run.from) : null);
  const limit = Math.round(60 + 20 * sizeMb(f));
  window.DexLoad.watch(limit, () => {
    readStop();
    showError(`${f.name}: no answer from the file in ${limit} s. The page kept nothing of this load.`);
  });
  return new Promise((go) => setTimeout(go, 20)) // the ring moves before the page works
    .then(() => {
      if (READ !== run) return never();
      bagsRenew(run); // the nights of the load before this one are on the page
      run.files.push(f);
      return window.OxyDex._bare.readFile(f);
    })
    .then(
      (night) => {
        if (READ !== run) return never();
        run.done++;
        run.doneMb += sizeMb(f);
        const nights = [].concat(night).filter((n) => n && n.date);
        if (nights.length) GAVE.set(f, nights);
        return night;
      },
      (why) => {
        run.done = run.total; // the batch is over: `handleFiles` shows the reason, and that ends the ring
        throw why;
      }
    );
}
function readStop() {
  if (!READ) return;
  bagsRenew(READ);
  READ_BAGS.forEach((k, i) => {
    window[k] = READ.keep[i];
  });
  // the files of this load gave nothing to the page, so no export names them
  if (window.GangliorProvenance) window.GangliorProvenance.takeBack(READ.files);
  READ = null;
  window.DexLoad.stop();
  setStatus('');
  setIfPresent('fileInput', 'value', '');
  if (!Object.keys(allNights).length) {
    setIfPresent('results', 'innerHTML', '');
    safeStyle('results', 'display', 'none');
  }
  stagePump();
}

// ═══════════════════════════════════════════
// THE STAGE WORKER — the page stays usable while the network scores a night
// ═══════════════════════════════════════════
/* The worker runs three inline scripts of this page, read out of this document, so there is one stager and no
   copy of it. In a browser with no worker, and in the unbuilt page whose script elements hold no text, the
   stager's own queue does the work on the page.
   The night on the page goes first. An answer belongs to one series and never to a place on the page, so a night
   that left the page cannot write into the night after it. No export holds a stage, so none waits for one. */
const STAGE_SCRIPTS = ['tools/stage-lab-core.mjs', 'tools/seqnet-infer.mjs', 'oxydex-stager.js'];
const stager = window.OxyDexStager;
const pageQueue = stager && stager.netQueue;
const stageOf = new WeakMap(); // the SpO₂ series of a night → its answer
let stageJobs = []; // { night, key, done, t0 }
let stageBusy = null; // the job that runs
let stageRing = null; // the job that the ring waits for
let stageLane = null; // { w, ready }
let stageUrl = null; // '' = this page has no worker
let stageRate = null; // seconds for one epoch, measured on this page

/* The body of the worker. Its text travels, so it reads nothing of this file. */
function stageBody(w) {
  let S = null,
    net = null;
  try {
    S = w.__dexEsm.require('oxydex-stager.js');
  } catch {}
  w.onmessage = (e) => {
    const d = e.data;
    if (d.net !== undefined) {
      net = S.readBuiltinNet({ getElementById: () => (d.net === null ? null : { textContent: d.net }) });
      return;
    }
    const t = w.performance.now();
    w.postMessage({ out: net.net ? S.oxyNetStages(net.net, d.spo2, d.hr) : { err: net.why }, sec: (w.performance.now() - t) / 1000 });
  };
  w.postMessage({ ready: !!(S && S.readBuiltinNet && S.oxyNetStages) });
}
function stageWorkerUrl() {
  if (stageUrl !== null) return stageUrl;
  const src = STAGE_SCRIPTS.map((n) => {
    const el = document.querySelector(`script[data-inline-src="${n}"]`);
    return el ? el.textContent : '';
  });
  const whole = typeof Worker === 'function' && src.every((t) => t.trim());
  stageUrl = whole ? URL.createObjectURL(new Blob([src.join('\n;\n') + '\n;(' + stageBody + ')(self);'], { type: 'application/javascript' })) : '';
  return stageUrl;
}
const stageAlive = (job) => Object.values(allNights).some((n) => n.spo2Series === job.key);
const stageEpochs = (job) => job.key.length / 30;
function stageShown() {
  const slot = document.querySelector('.ox-net > [data-night]');
  return slot ? stageJobs.find((j) => String(j.night.key) === slot.getAttribute('data-night')) : undefined;
}

function stageQueue(night, done) {
  if (!night) return;
  const key = night.spo2Series;
  if (key && !night._stageNet && stageOf.has(key)) night._stageNet = stageOf.get(key);
  if (night._stageNet || !key) {
    pageQueue(night, done);
    return;
  }
  const have = stageJobs.find((j) => j.key === key);
  // the latest drawing owns the slot: the element of an older one is gone
  if (have) Object.assign(have, { night, done });
  else stageJobs.push({ night, key, done, t0: 0 });
  setTimeout(stagePump, 0); // after the drawing, when the page knows its night
}
function stagePump() {
  stageJobs = stageJobs.filter(stageAlive);
  if (!stageBusy && stageJobs.length) stageSend(stageShown() || stageJobs[0]);
  stageTurn();
}
/** Turns the ring for the night on the page. During a read the panel of the read stands there. */
function stageTurn() {
  if (READ) return;
  const job = stageShown() || null;
  if (job === stageRing) return;
  stageRing = job;
  if (!job) {
    window.DexLoad.stop();
    return;
  }
  const need = (j) => stageEpochs(j) * stageRate - (j === stageBusy ? (performance.now() - j.t0) / 1000 : 0);
  window.DexLoad.late({ text: 'Sleep stages', sec: stageRate === null ? null : need(job) + (stageBusy && stageBusy !== job ? Math.max(0, need(stageBusy)) : 0) });
  stageWatch();
}
/* A worker can die with no word, so silence has a limit. It is far above the slowest night that was measured. */
function stageWatch() {
  if (!stageRing || !stageLane || !stageBusy) return;
  const sec = Math.round(60 + stageEpochs(stageBusy) / 4);
  window.DexLoad.watch(sec, () => stageDies(`no answer in ${sec} s`));
}
function stageSend(job) {
  stageBusy = job;
  job.t0 = performance.now();
  if (!stageLane && stageWorkerUrl()) {
    try {
      const lane = { w: new Worker(stageUrl), ready: false };
      lane.w.onmessage = (e) => stageLane === lane && stageTakes(e.data);
      lane.w.onmessageerror = () => stageLane === lane && stageDies('its answer could not be read');
      lane.w.onerror = (e) => {
        if (e.preventDefault) e.preventDefault();
        if (stageLane === lane) stageDies(e.message || 'no reason given');
      };
      stageLane = lane;
      const net = document.getElementById('oxBuiltinNet');
      lane.w.postMessage({ net: net ? net.textContent : null });
    } catch {
      stageLane = null;
      stageUrl = '';
    }
  }
  if (stageLane) {
    stageLane.w.postMessage({ spo2: job.key, hr: job.night.hrSeries });
    stageWatch();
  } else pageQueue(job.night, () => stageSettle(job, job.night._stageNet));
}
function stageTakes(d) {
  if (d.ready === undefined) {
    stageRate = d.sec / stageEpochs(stageBusy);
    stageSettle(stageBusy, d.out);
  } else if (d.ready) stageLane.ready = true;
  else stageDies('');
}
/* A worker that never started gives its work to the page. One that stopped later leaves its reason in the place
   of the stages, and the next night gets a new worker. */
function stageDies(why) {
  const lane = stageLane,
    job = stageBusy;
  lane.w.terminate();
  stageLane = null;
  if (lane.ready) {
    if (job) stageSettle(job, { err: `the calculation stopped (${why}). Load the night again.` });
    return;
  }
  stageUrl = '';
  stageBusy = null;
  stagePump();
}
function stageSettle(job, out) {
  stageOf.set(job.key, out);
  job.night._stageNet = out;
  stageBusy = null;
  stageJobs = stageJobs.filter((j) => j !== job);
  if (stageRing === job) {
    stageRing = null;
    window.DexLoad.done();
  }
  if (job.done && stageAlive(job)) job.done();
  stagePump();
}
if (stager) stager.netQueue = stageQueue;

// ═══════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════
// Export download FILENAMES now come from the shared dex-export.js exportName() — recording-anchored
// (the night's t0Ms, read via getUTC*), viewer-TZ-independent, controlled-vocab (EXPORT-HYGIENE §2).
// The old local-clock _exportTs() (new Date() + LOCAL getters = export-click wall-clock, TZ-dependent,
// naming the wrong night for an overnight recording) is DELETED (EXPORT-HYGIENE-FOLLOWUPS §1).
// SELF-INGEST §5 — toggle the "scrub for sharing" export mode. The export-bar checkbox already reflects
// the click in the DOM, so this just flips the flag; exportJSON reads it at click time and routes through
// OxyDex.scrubExport. Sticky as a session preference (harmless with no data loaded).
/* THE DEFAULT IS ON since 2026-11-09 (row `2026-11-08-the-default-export-carries-the-upload-filename`).
   A night's raw upload filename carries the ring's DEVICE SERIAL, and the file a user naturally shares is
   the one the download button writes. So the shareable form is the default, and the raw provenance stays
   one click away. `oxydex-render.js` reads this same flag for the checkbox, so the box and the export can
   never disagree. The flag lives on `window`, so a reload returns to the scrubbed default. */
if (typeof window !== 'undefined' && window._oxyScrub === undefined) window._oxyScrub = true;
function oxySetScrub(on) {
  try {
    window._oxyScrub = !!on;
  } catch (_s) {}
}

function exportJSON() {
  var nights = Object.values(allNights).sort(function (a, b) {
    return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
  });
  // Recording anchor for the filename: earliest night (nights is DESC → reverse to ascending), span-aware.
  var _asc = nights.slice().reverse(),
    _aF = _asc[0],
    _aL = _asc[_asc.length - 1];
  var _aT0 = _aF ? _aF.t0Ms : null;
  var _aSpan = nights.length > 1 && _aF && _aL && _aF.t0Ms != null && _aL.t0Ms != null ? Math.round((_aL.t0Ms - _aF.t0Ms) / 864e5) : null;
  // SPARSE COVERAGE — INTEGRATOR-GAP-AWARE-OVERLAP part 2. SINGLE-NIGHT only, the same rule
  // `timeseries` below follows: across several nights this block would have to describe them all, and
  // a coverage claim spanning nights is not a claim about a recording. Undefined (not null) when
  // contiguous, so a clean export's bytes do not move.
  var _aCov = nights.length === 1 && nights[0] && nights[0].coverage ? nights[0].coverage : undefined;
  // FINISHED-WORK-IMPROVEMENTS §A 2a — single-night RTC verification (device+host-verified from a
  // `*_rtclog.csv` sidecar). Same single-night gate as `_aCov`: the verification is per-night, so a
  // multi-night export cannot fold it into ONE envelope-level `recording` block, and `undefined`
  // (never `null`) keeps a clean export's bytes intact.
  var _aTS = nights.length === 1 && nights[0] && nights[0].timingSource ? nights[0].timingSource : undefined;
  var _aRTC = nights.length === 1 && nights[0] && nights[0].rtcOffsetS != null && isFinite(nights[0].rtcOffsetS) ? nights[0].rtcOffsetS : undefined;
  var _aRTCAt = nights.length === 1 && nights[0] && nights[0].rtcVerifiedAtMs != null && isFinite(nights[0].rtcVerifiedAtMs) ? nights[0].rtcVerifiedAtMs : undefined;
  var _aRTCReset = nights.length === 1 && nights[0] && nights[0].rtcResetSuspect ? true : undefined;
  // SELF-INGEST §3 — a review-mode RE-EXPORT is a DERIVED VIEW of a past computation, NOT a fresh one:
  // use the reloaded export's ORIGINAL provenance and NEVER call GangliorProvenance.stamp() (that would
  // stamp the current build over the original). A normal (non-review) export stamps as before.
  var _reviewCtx = typeof window !== 'undefined' && window._oxyReview ? window._oxyReview : null;
  var _prov = _reviewCtx ? _reviewCtx.provenance || null : window.GangliorProvenance ? GangliorProvenance.stamp() : null; // R1: build + input fingerprints
  var _kernel = _reviewCtx ? _reviewCtx.kernel || null : window.DexKernel ? { version: DexKernel.VERSION, hash: DexKernel.HASH } : null; // P8: physiology-kernel stamp
  var lines = nights.map(function (n) {
    // paired ECG + fusion + ANS age (computed the same way the dashboard renders them)
    var _ecg = typeof oxyEcgForNight === 'function' ? oxyEcgForNight(n) : null;
    var _F = _ecg && typeof oxyComputeFusion === 'function' ? oxyComputeFusion(n, _ecg) : null;
    var _ecgFusion = _F && typeof oxyEcgFusionBlock === 'function' ? oxyEcgFusionBlock(_F) : null; // the block mapping lives in oxydex-fusion.js, so a fixture can carry it
    var _ansAge = null; // ANS age REMOVED 2026-06-21 (external-review WP-A);
    // key kept (null) for node-export back-compat — consumers tolerate null.
    // Element built by the SHARED oxyBuildNightElement (pulsedex-dsp sibling) so
    // OxyDex.compute (the Unifier/OverDex headless path) emits a byte-identical
    // per-night element from ONE source (SIGNAL-ADAPTER-FOLLOWUPS §4).
    return oxyBuildNightElement(n, { provenance: _prov, kernel: _kernel, ecgFusion: _ecgFusion, ansAge: _ansAge, limits: typeof oxyLimitsFor === 'function' ? oxyLimitsFor(n) : null });
  });
  // ── ganglior.node-export v2.0 envelope — UNCONDITIONAL (OXYDEX-NODE-EXPORT-ENVELOPE-2026-06-27) ──
  // EVERY export (1..N nights) is now ONE schema-validated envelope carrying a real ganglior_events[]
  // (desat_event + periodic_breathing). This closes the <3-night bare-array drift gap: the Integrator
  // validates ONE shape instead of forking array-vs-object. The per-night nights[] elements are
  // byte-identical to the legacy array (the wrapper is purely additive); ganglior_events[] is
  // chronological across all nights (each event's tMs disambiguates its night). The ganglior.crossnight
  // aggregate BLOCK stays gated at ≥3 nights (its stats need ≥3 to be meaningful) — the ENVELOPE is
  // unconditional, the crossNight block is not (null below 3). _asc = nights ascending by time.
  var _events = typeof oxyBuildGangliorEvents === 'function' ? oxyBuildGangliorEvents(_asc) : [];
  // SELF-INGEST §3/§4 — in review mode, re-emit the EXPORT's events VERBATIM (faithful timeline). A
  // rebuild from the reconstructed nights would drop periodic_breathing onsets (oscEpisodes is a
  // processNight-internal field, not carried in the export), so prefer the stored event stream.
  if (_reviewCtx && Array.isArray(_reviewCtx.events)) _events = _reviewCtx.events;
  var _crossNight = _reviewCtx
    ? _reviewCtx.crossNight || null
    : nights.length >= 3 && window.OXYCross && window.CrossNightEnvelope
      ? window.OXYCross.crossNightBlock(_asc.map(window.oxySeriesNight || Object))
      : null;
  var _envelope = {
    kernel: _kernel,
    schema: {
      name: 'ganglior.node-export',
      version: '2.1', // MINOR — the per-night `measurement` block (roadmap §3); additive, consumers tolerate absence
      node: 'OxyDex',
      nodeVersion: '1.0',
      multiNight: nights.length > 1,
      generated: new Date().toISOString(),
      provenance: _prov,
      doc: 'OxyDex SpO₂/oximetry node-export. nights[] = per-night summaries (unchanged). ganglior_events[] = desat_event (per scored desaturation) + periodic_breathing (per oscillation episode); OxyDex infers respiration from an SpO₂ proxy, not airflow. crossNight = ganglior.crossnight v1.0 aggregate (≥3 nights only, else null). tMs = floating wall-clock ms (UTC getters); null = unknown, never fabricated.'
    },
    recording: OxyDex.fileRecording(nights) || {
      startEpochMs: _aT0 != null ? _aT0 : null,
      // EDGE-SETTLE-FLOOR item 3 — the settled span is a fact of ONE night, so it follows the
      // single-night rule `coverage` follows.
      ...(nights.length === 1 ? OxyDex.settleExportKeys(nights[0]) : {}),
      offsetMin: _aF && _aF.offsetMin != null ? _aF.offsetMin : null,
      coverage: _aCov,
      timingSource: _aTS,
      rtcOffsetS: _aRTC,
      rtcVerifiedAtMs: _aRTCAt,
      rtcResetSuspect: _aRTCReset,
      hostAxis: OxyDex.hostAxisBlock(nights)
    },
    ganglior_events: _events,
    // INTEGRATOR-THREE-CORNERED-HAT §2 — top-level per-epoch HR+motion feed (single-night only,
    // matching OxyDex.compute). Sibling to nights[] so the per-night elements stay byte-identical.
    timeseries: nights.length === 1 ? OxyDex.buildTimeseriesBlock(nights) : null,
    crossNight: _crossNight,
    nights: lines
  };
  // SELF-INGEST §3 — mark a review-mode re-export as DERIVED (carries the original build's identity
  // rather than masquerading as a fresh computation).
  if (_reviewCtx) {
    _envelope.schema.derivedFrom = {
      buildHash: (_reviewCtx.provenance && _reviewCtx.provenance.buildHash) || (_reviewCtx.derivedFrom && _reviewCtx.derivedFrom.buildHash) || null,
      generated: (_reviewCtx.provenance && _reviewCtx.provenance.generated) || _reviewCtx.generated || null,
      via: 'OxyDex review-mode re-export'
    };
  }
  // SELF-INGEST §5 — "scrub for sharing" (default ON): strip device serial / filename / input sha256
  // while keeping the clinical summary + a coarse build stamp. OFF → byte-identical to a pre-2026-11-09
  // export.
  var _outEnv = _envelope;
  if (typeof window !== 'undefined' && window._oxyScrub) {
    try {
      _outEnv = OxyDex.scrubExport(_envelope);
    } catch (_e) {
      showError('Export refused: the scrub for sharing did not run.');
      return;
    }
  }
  download(
    JSON.stringify(_outEnv, null, 2),
    exportName({ node: 'OxyDex', t0Ms: _aT0, kind: nights.length > 1 ? 'series' : 'summary', ext: 'json', spanDays: _aSpan }),
    'application/json;charset=utf-8'
  );
}

/* ∅ The depth cell of one sleep stage. A desaturation can carry no depth. The mean divides by the events
   that carry one, as the fusion card and the JSON export do. A stage where no event carries a depth says
   so: `deepest` is null there, and the old `toFixed` on it stopped the whole CSV. The count stays the
   count of events, and a partial stage names how many of them the two depths come from. */
function _stageDepthCell(a) {
  if (!a.measured || a.deepest == null) return 'depth not recorded / ' + a.count;
  return a.deepest.toFixed(1) + ' / ' + (a.sum / a.measured).toFixed(1) + ' / ' + a.count + (a.measured < a.count ? ' (depth on ' + a.measured + ')' : '');
}
function exportCSV() {
  // The CSV follows the page, so it reads the same view of a night.
  var nights = Object.values(allNights)
    .map(window.oxyShownNight || Object)
    .sort(function (a, b) {
      return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
    });
  var _asc = nights.slice().reverse(),
    _aF = _asc[0],
    _aL = _asc[_asc.length - 1]; // ascending; anchor = earliest night
  var _aT0 = _aF ? _aF.t0Ms : null;
  var _aSpan = nights.length > 1 && _aF && _aL && _aF.t0Ms != null && _aL.t0Ms != null ? Math.round((_aL.t0Ms - _aF.t0Ms) / 864e5) : null;
  var lines = [];
  nights.forEach(function (n) {
    var s = n.stats;
    /* ∅ COVERAGE BESIDE THE AGGREGATES (CLAUDE.md §∅; owner ruling 2026-09-17: a discontinuity
       refuses, reduced coverage annotates). Every rate below this block — the T-index percentages,
       both ODI rates, the hypoxic burden — is over the MEASURED seconds, while `Duration (min)`
       states the SPAN. A reader of the CSV alone cannot tell the two apart, because `exportCSV`
       named no coverage anywhere (absence survey 2026-09-22, `oxydex-app.js:266`, medium).
       `recording.coverage` is non-null only when `DexExport.coverageFromSegments` merged two or more
       segments, so these rows reach a night that holds a hole and no other night. A contiguous
       recording exports exactly as it did before. The SHAPE travels beside the amount for the reason
       the FFT block states: the same absent minutes are one hole or dust over the whole night. */
    var _cov = n.coverage;
    var _covRows = [];
    if (_cov) {
      _covRows.push('Coverage,' + (_cov.kind != null ? _cov.kind : ''));
      if (typeof _cov.recordedSec === 'number' && typeof _cov.spanSec === 'number') {
        _covRows.push('Recorded (min),' + csvNum(+(_cov.recordedSec / 60).toFixed(1)), 'Span (min),' + csvNum(+(_cov.spanSec / 60).toFixed(1)));
      }
      if (Array.isArray(_cov.segments)) {
        _covRows.push('Recorded Segments,' + csvNum(_cov.segments.length));
      }
    }
    lines = lines.concat(['OxyDex Night Summary', 'Source,' + n.fname, 'Date,' + n.date, '', 'RECORDING', 'Duration (min),' + s.durationMin, 'Start,' + s.start, 'End,' + s.end], _covRows, [
      '',
      'SPO2',
      'Mean SpO2 (%),' + s.meanSpo2,
      'Min SpO2 (%),' + s.minSpo2,
      'Max SpO2 (%),' + s.maxSpo2,
      'Std Dev,' + s.spo2Std,
      'T95 (%),' + s.t95pct,
      'T90 (%),' + s.t90pct,
      '',
      'T-INDEX'
    ]);
    lines.push(['Threshold', '% Time', 'Seconds']);
    [95, 94, 93, 92, 91, 90, 89, 88, 85, 80].forEach(function (t) {
      var _td = n.tIdx && (n.tIdx[t] || n.tIdx['t' + t]);
      if (_td) {
        /* §∅ — the RENDERER ALREADY REFUSES THIS ENTRY and the WRITER printed it: `oxydex-render.js`
           draws "not measured" for a threshold whose `pct` is null, while `computeTIndex` publishes
           `pct: null` over an EMPTY population (`measured: 0`) and this row turned it into a measured
           0 % / 0 s — a night that spent no time below any threshold. The import path also carries
           `secs: null` beside a real percentage, so the seconds are blanked WITH the percentage and
           never defaulted to 0. `csvNum` blanks an absent cell and prints a real 0 unchanged. */
        var _tMeas = _td.pct != null;
        lines.push(['T' + t, csvNum(_td.pct), csvNum(_tMeas ? (_td.secs != null ? _td.secs : _td.sec) : null)]);
      }
    });
    lines = lines.concat([
      '',
      'DESATURATION INDEX',
      'ODI-4 (events/hr),' + (n.odi4 ? n.odi4.rate : ''),
      'ODI-4 total events,' + (n.odi4 ? n.odi4.count : ''),
      ...oxyFallsLeftOut(n.odi4).map(function (t) {
        return 'ODI-4 note,' + t;
      }),
      'ODI-3 (events/hr),' + (n.odi3 ? n.odi3.rate : ''),
      'ODI-3 total events,' + (n.odi3 ? n.odi3.count : ''),
      ...oxyFallsLeftOut(n.odi3).map(function (t) {
        return 'ODI-3 note,' + t;
      }),
      '',
      'PULSE',
      'Mean HR (bpm),' + s.meanHr,
      'Min HR (bpm),' + s.minHr,
      'Max HR (bpm),' + s.maxHr,
      /* §∅ — an absent motionPct writes an EMPTY cell, never the text "null" and never a 0.
         oxydex-dsp.js:2796 nulls this deliberately when the motion column is stuck or absent. */
      'Motion (%),' + (s.motionPct != null ? s.motionPct : ''),
      ''
    ]);
    lines.push('', 'DEEP ANALYSIS', 'HR Spikes,' + (n.spikes ? n.spikes.length : ''));
    if (n.spikes && n.spikes.length) lines.push(['Spike #', 'Time', 'Baseline (bpm)', 'Peak (bpm)', 'Rise (bpm)', 'Duration (s)', 'SpO2 (%)']);
    (Array.isArray(n.spikes) ? n.spikes : []).forEach(function (sp, i) {
      /* 🔴 §∅ — `null - null === 0` IN JS, so a detail-less spike published a 0 bpm RISE that reads
         exactly like a measured one: baseline and peak were already honest nulls (#3332, an imported
         spike with no detail) and the subtraction manufactured a number from two absences. The rise
         is now computed ONLY when both operands are present, and every numeric cell goes through
         `csvNum`, so an absent value is an empty field instead of the literal text `null`. */
      var _rise = typeof sp.peak === 'number' && isFinite(sp.peak) && typeof sp.baseline === 'number' && isFinite(sp.baseline) ? sp.peak - sp.baseline : null;
      lines.push(['Spike ' + (i + 1), sp.time, csvNum(sp.baseline), csvNum(sp.peak), csvNum(_rise), csvNum(sp.duration), csvNum(sp.spo2)]);
    });
    if (n.period) lines.push('HR Periodicity,' + n.period.pattern + ' avg ' + n.period.avg + 'min');
    /* §∅ — `csvNum` blanks an absent count and prints a measured 0 unchanged; `|| 0` could not tell
       the two apart, and these counts are null when the SpO2 channel reported nothing. */
    if (n.osc) lines.push('Oscillation Windows (5min),' + csvNum(n.osc.episodeCount));
    if (n.osc) lines.push('Total Crossings (burden),' + csvNum(n.osc.totalCrossings));
    lines.push(
      '',
      'FLAGS,' +
        (n.flags || [])
          .map(function (f) {
            return f.code;
          })
          .join(' | ')
    );
    lines.push(
      '',
      'MOVEMENT',
      'Motion %,' + (n.stats && n.stats.motionPct != null ? n.stats.motionPct : ''),
      'Arousal Index %,' + (n.motion && n.motion.arousalIndex != null ? n.motion.arousalIndex : ''),
      'Restless Windows,' + (n.motion ? n.motion.restlessWindows : '')
    );
    if (n.motSleep) {
      lines.push(
        '',
        'SLEEP QUALITY (MOTION-DERIVED)',
        '  Sleep Efficiency %,' + n.motSleep.sleepEff,
        '  WASO Windows,' + n.motSleep.wasoWindows,
        '  WASO %,' + n.motSleep.wasoPct,
        '  Positional Shifts,' + n.motSleep.posShifts
      );
    }
    if (n.desat) {
      var _nd = n.desat.nadir || {};
      lines.push(
        '',
        'DESATURATION PROFILE',
        '  Delta-Index,' + n.desat.deltaIndex,
        '  SpO2 CoV %,' + n.desat.spo2CoV,
        '  AUC-90 Total (%-min),' + n.desat.auc90Total,
        '  AUC-90 Rate (%-min/hr),' + n.desat.auc90Rate,
        '  Dip-3 Rate (/hr),' + n.desat.dip3Rate,
        '  Nadir Count,' + (_nd.count != null ? _nd.count : ''),
        '  Nadir Mean Depth (%),' + (_nd.meanDepth != null ? _nd.meanDepth : ''),
        '  Nadir Mean Duration (s),' + (_nd.meanDuration != null ? _nd.meanDuration : ''),
        '  Nadir Mean Recovery (s),' + (_nd.meanRecovery != null ? _nd.meanRecovery : '')
      );
    }
    if (n.hrProf) {
      // ∅ — an empty cell for a metric the night could not measure, never the text "null", and the
      // covered count beside it only where the pulse was short of the span.
      var _hpv = function (v) {
        return v == null ? '' : v;
      };
      lines.push(
        '',
        'HR PROFILE',
        '  Pulse end minus start (bpm),' + _hpv(n.hrProf.circadianScore),
        '  Deceleration Capacity (bpm),' + _hpv(n.hrProf.decCapacity),
        '  Approx Entropy (ApEn),' + _hpv(n.hrProf.apEn),
        '  Bradycardia Events,' + n.hrProf.bradyCount,
        '  Tachycardia Events,' + n.hrProf.tachyCount
      );
      if (n.hrProf.hrCoveredN != null && n.hrProf.hrSpanN != null && n.hrProf.hrCoveredN < n.hrProf.hrSpanN) {
        lines.push('  HR Covered Rows,' + n.hrProf.hrCoveredN, '  HR Span Rows,' + n.hrProf.hrSpanN);
      }
    }
    if (n.cross) {
      lines.push(
        '',
        'CROSS-SIGNAL',
        '  Autonomic Arousal Index (/hr),' + n.cross.autoArousalIdx,
        // DA-V §2.3 F22 — a null crcIdx (recording too short to correlate) must export as EMPTY, not
        // as the string "null" and not as a 0 a spreadsheet would happily average.
        '  Cardiorespiratory Coupling (r),' + (n.cross.crcIdx != null ? n.cross.crcIdx : ''),
        '  PB-HR Divergent Episodes,' + (n.cross.divergeCount != null ? n.cross.divergeCount : ''),
        '  Divergence %,' + (n.cross.divergePct != null ? n.cross.divergePct : '')
      );
    }
    if (n.spo2Adv) {
      lines.push(
        '',
        'SPO2 ADVANCED',
        '  WtDSI,' + n.spo2Adv.wtdsi,
        '  SpO2 IQR (%),' + n.spo2Adv.spo2IQR,
        '  Cond Mean <94% SpO2,' + n.spo2Adv.condMeanBelow94,
        '  Cond % <94,' + n.spo2Adv.condPctBelow94,
        '  Nadir >91%,' + n.spo2Adv.nadirBins.above91,
        '  Nadir 90-91%,' + n.spo2Adv.nadirBins.b90_91,
        '  Nadir 88-89%,' + n.spo2Adv.nadirBins.b88_89,
        '  Nadir <88%,' + (n.spo2Adv.nadirBins.b85_87 + n.spo2Adv.nadirBins.below85)
      );
    }
    if (n.hrAdv) {
      lines.push(
        '',
        'HR ADVANCED',
        // ∅ an unmeasured proxy writes an empty cell, never the string "null"
        '  RMSSD Proxy (bpm),' + (n.hrAdv.rmssd != null ? n.hrAdv.rmssd : ''),
        '  Successive Pairs,' + (n.hrAdv.hrPairs != null ? n.hrAdv.hrPairs : ''),
        '  HR IQR (bpm),' + n.hrAdv.hrIQR,
        '  Mean HR PB Windows,' + n.hrAdv.meanHRpb,
        '  Mean HR Non-PB,' + n.hrAdv.meanHRnonPb,
        '  HR PB Contrast (bpm),' + n.hrAdv.hrPbContrast
      );
    }
    if (n.comp) {
      lines.push('', 'COMPOSITE', '  Nocturnal Stress Index,' + n.comp.nsi, '  Desat-Arousal Coupling %,' + n.comp.couplingScore, '  Sleep Fragmentation Index,' + n.comp.sfi);
    }
    if (n.sbii) {
      lines.push('', 'SBII (Hui 2024)', '  SBII (%\u00B2\u00B7min/hr),' + csvNum(n.sbii.sbii), '  SBII Quintile,' + (n.sbii.sbiiQ || ''));
    }
    if (n.pred3p && n.pred3p.pred3p != null) {
      lines.push('', 'PRED3P (Hui 2024)', '  pRED-3p (%),' + n.pred3p.pred3p, '  pRED-3p Quintile,' + n.pred3p.pred3pQ);
    }
    if (n.desSev) {
      lines.push('', 'DESSEV (Kulkas)', '  DesSev (%-min/hr),' + n.desSev.desSev);
    }
    if (n.ctPrec) {
      lines.push(
        '',
        'CT THRESHOLDS (seconds)',
        '  CT<90 (s),' + csvNum(n.ctPrec.ct90s),
        '  CT<89 (s),' + csvNum(n.ctPrec.ct89s),
        '  CT<88 (s),' + csvNum(n.ctPrec.ct88s),
        '  CT<85 (s),' + csvNum(n.ctPrec.ct85s),
        '  CT<90 (min),' + csvNum(n.ctPrec.ct90m),
        '  CT<89 (min),' + csvNum(n.ctPrec.ct89m),
        '  CT<88 (min),' + csvNum(n.ctPrec.ct88m),
        '  CT<85 (min),' + csvNum(n.ctPrec.ct85m)
      );
    }
    if (n.ct94) {
      lines.push('', 'CT<94 THRESHOLD', '  CT<94 (s),' + csvNum(n.ct94.ct94Sec), '  CT<94 (%),' + csvNum(n.ct94.ct94Pct));
    }
    if (n.slopes) {
      var sl = n.slopes;
      lines.push(
        '',
        'DESATURATION SLOPES',
        '  Mean Dip Slope (%/s),' + (sl.meanDipSlope !== null ? sl.meanDipSlope : ''),
        '  Mean Recovery Slope (%/s),' + (sl.meanRecSlope !== null ? sl.meanRecSlope : ''),
        '  MODL (mean SpO2 in dips),' + (sl.modl !== null ? sl.modl : ''),
        '  Clustering Index,' + (sl.clusteringIdx !== null ? sl.clusteringIdx : ''),
        '  Nadirs First Half,' + sl.firstHalfNadirs,
        '  Nadirs Last Half,' + sl.lastHalfNadirs
      );
    }
    if (n.pbMet) {
      var pb = n.pbMet;
      lines.push(
        '',
        'PB CHARACTERISATION',
        '  PB Cycle Length (s),' + (pb.pbCycleLen !== null ? pb.pbCycleLen : ''),
        '  PB Cycle Length SD (s),' + (pb.pbCycleLenSD !== null ? pb.pbCycleLenSD : ''),
        '  PB Amplitude (% swing),' + (pb.pbAmplitude !== null ? pb.pbAmplitude : ''),
        '  PB Load Index,' + (pb.pbLoad !== null ? pb.pbLoad : ''),
        '  PB First-Third Ratio,' + (pb.pbFirstThirdRatio !== null ? pb.pbFirstThirdRatio : ''),
        '  PB Early Count,' + pb.pbEarlyCount,
        '  PB Late Count,' + pb.pbLateCount
      );
    }
    if (n.sleepArch) {
      var sa = n.sleepArch;
      lines.push(
        '',
        'SLEEP ARCHITECTURE PROXY',
        '  WASO Duration (min),' + sa.wasoMin,
        '  Sleep Onset Latency (min),' + (sa.solMin !== null ? sa.solMin : ''),
        '  Ultradian Cycles (approx),' + sa.ultradianCycles,
        '  HR Valleys Detected,' + sa.ultradianValleys
      );
    }
    if (n.odi1) {
      lines.push('', 'ODI-1', '  ODI-1 (events/hr),' + n.odi1.odi1Rate, '  ODI-1 total events,' + n.odi1.odi1Total);
    }
    if (n.mos) {
      lines.push('', 'OXIMETRY GRADE (ODI-4 and CT<90)', '  Grade (1-4),' + csvNum(n.mos.mos), '  Grade limits,' + (n.mos.mosLabel || (n.mos.reason ? 'refused: ' + n.mos.reason : '')));
    }
    if (n.ahiEst) {
      lines.push(
        '',
        'AHI ESTIMATES (Derived)',
        '  AHI est. Lapat A2a (3 % dip rate by the rule of its own release),' +
          (n.ahiEst.ahiLapatA2a != null ? n.ahiEst.ahiLapatA2a.toFixed(1) : 'refused: ' + (n.ahiEst.ahiLapatA2aReason || 'no reason given')),
        '  AHI est. internal linear model,' + csvNum(n.ahiEst.ahiKulkas)
      );
    }
    if (n.extras) {
      var ex = n.extras;
      var _exCell = function (v) {
        return v == null ? '' : v;
      };
      lines.push(
        '',
        'NIGHT EXTRAS',
        /* §∅ group G2 — these seven now carry null over an unmeasured stream (oxydex-dsp.js
           `computeNightExtras`), and a bare concatenation writes the word "null" into the cell. The
           two lines below them already guard this way, so an absent reading leaves the cell empty,
           which is how every other absent value reaches this CSV. */
        '  SpO2 Range (%),' + _exCell(ex.spo2Range),
        '  Time-in-Range 94-99% (%),' + _exCell(ex.tir9499),
        '  Mean SpO2 Early (2h),' + _exCell(ex.meanSpo2Early),
        '  Mean SpO2 Late (2h),' + _exCell(ex.meanSpo2Late),
        '  HR Range (bpm),' + _exCell(ex.hrRange),
        '  Mean HR Early (2h),' + _exCell(ex.meanHrEarly),
        '  Mean HR Late (2h),' + _exCell(ex.meanHrLate),
        /* §∅ the last three of the same family: `motionBursts` is already nulled when the motion
           column is unusable, and `longestCleanRun` / `nadirDensity` are null when the SpO2 channel
           never reported. A bare concatenation writes the word "null" into the cell, so each goes
           through the helper the seven lines above already use. */
        '  Motion Bursts,' + _exCell(ex.motionBursts),
        '  Longest run above 95 % (min),' + _exCell(ex.longestCleanRun),
        '  Nadir Density (/hr),' + _exCell(ex.nadirDensity),
        '  T95 Burden Score,' + (ex.t95BurdenScore !== null ? ex.t95BurdenScore : ''),
        '  ODI-4/ODI-1 Ratio,' + (ex.odi41ratio !== null ? ex.odi41ratio : '')
      );
    }
    if (n.rolling) {
      var ro = n.rolling;
      lines.push(
        '',
        'ROLLING WINDOW METRICS',
        '  Worst 10-min SpO2 (%),' + csvNum(ro.worst10minSpo2),
        '  Worst 30-min T95 (%),' + csvNum(ro.worst30minT95),
        '  SpO2 Stable Windows (5min),' + csvNum(ro.spo2StableWindows),
        '  CDI (/hr),' + csvNum(ro.cdi),
        '  Post-Dip HR Response (bpm),' + (ro.postDipHrResponse !== null ? ro.postDipHrResponse : ''),
        '  HR Decel Runs,' + csvNum(ro.hrDecelRuns),
        '  Intra-Night NSI (E/M/L),' + (ro.intraNightNSI ? ro.intraNightNSI.join('/') : '')
      );
    }
    if (n.patScore) {
      var ps = n.patScore;
      lines.push('', 'PATTERN SCORES', '  Cheyne-Stokes Score (0-3),' + csvNum(ps.csScore), '  Cheyne-Stokes Label,' + ps.csLabel);
    }
    var _hasSP = n.dfa || n.fft || n.hrEnt || n.spo2Ent || n.ssi;
    if (_hasSP) {
      lines.push('', 'SIGNAL PROCESSING');
    }
    if (n.dfa) {
      lines.push('  DFA α1,' + n.dfa.alpha1, '  DFA Label,' + n.dfa.dfaLabel);
    }
    if (n.fft) {
      // EMPTY, not the string "null": no cycle cleared the fitted background, and a missing
      // measurement must read as missing (OXYDEX-FFT-CYCLE-NULL-2026-08-16).
      var _fq = n.fft.peakFreqHz == null ? '' : n.fft.peakFreqHz;
      var _fc = n.fft.peakCycSec == null ? '' : n.fft.peakCycSec;
      lines.push('  FFT Peak Freq (Hz),' + _fq, '  FFT Cycle Length (s),' + _fc);
      // The COVERED population, where the spectrum describes less than the span (CLAUDE.md ∅: reduced
      // coverage annotates). CONDITIONAL, so a night with a reading in every row exports as before.
      if (typeof n.fft.coveredN === 'number' && typeof n.fft.spanN === 'number' && n.fft.coveredN < n.fft.spanN) {
        lines.push('  FFT Covered Samples,' + n.fft.coveredN, '  FFT Span Samples,' + n.fft.spanN);
        // The SHAPE of that absence beside its amount: the same 600 absent samples are one 10 min hole
        // or dust over the night, and the two are different readings of the same coverage.
        if (typeof n.fft.absentRunMaxN === 'number') {
          lines.push('  FFT Longest Absent Run (samples),' + n.fft.absentRunMaxN);
        }
      }
      /* THE BAND'S POPULATION, where a run tested a SAMPLE of it (CLAUDE.md ∅: reduced coverage
         annotates). The DSP now evaluates every bin the band holds, so this condition is FALSE on
         every night and the two lines do not appear. It is kept as a TRIPWIRE rather than deleted: if
         a bin cap is ever reintroduced, the export states what the run tested beside what the band
         holds, instead of publishing an empty cycle length that reads as no cycle at all (residue
         2026-11-09-the-spo2-spectrum-strides-past-an-adjacent-bin). */
      if (typeof n.fft.bins === 'number' && typeof n.fft.bandBinsN === 'number' && n.fft.bins < n.fft.bandBinsN) {
        lines.push('  FFT Bins Tested,' + n.fft.bins, '  FFT Bins In Band,' + n.fft.bandBinsN);
      }
      // A REFUSAL READS AS A REFUSAL. An empty peak beside a reason says the night was examined and
      // the spectrum was not published; an empty peak alone reads as "no cycle cleared the background".
      if (n.fft.reason) {
        lines.push('  FFT Refused,' + n.fft.reason);
      }
    }
    if (n.hrEnt) {
      lines.push('  HR SampEn,' + n.hrEnt.sampEn, '  HR SampEn Label,' + n.hrEnt.sampEnLabel);
    }
    if (n.spo2Ent) {
      lines.push('  SpO2 SampEn,' + n.spo2Ent.spo2SampEn, '  SpO2 SampEn Label,' + n.spo2Ent.spo2EnLabel);
    }
    if (n.ssi) {
      lines.push('  Sympathetic Surge Index,' + csvNum(n.ssi.ssi), '  SSI Label,' + (n.ssi.ssiLabel || ''));
    }
    if (n.circHR) {
      lines.push('', 'CIRCADIAN HR', '  Amplitude (bpm),' + n.circHR.circAmplitude, '  HR Nadir Hour,' + n.circHR.circNadirHour);
    }
    if (n.hypLoad) {
      lines.push(
        '',
        'HYPOXIC LOAD (own formula: ODI-3 × mean depth × mean length)',
        '  Hypoxic Load,' + csvNum(n.hypLoad.hypoxicLoad),
        '  HL Label,' + (n.hypLoad.hlLabel || n.hypLoad.hlLabelReason || '')
      );
    }
    var _hasCI = n.recIdx || n.breathI || n.oxyCrash || n.hrnDip || n.desatAsym;
    if (_hasCI) {
      lines.push('', 'COMPOSITE INDICES');
    }
    if (n.recIdx) {
      lines.push('  Recovery Index,' + n.recIdx.recoveryIndex, '  Recovery Label,' + n.recIdx.riLabel);
    }
    if (n.breathI) {
      lines.push('  Breathing Irregularity CV (%),' + csvNum(n.breathI.biCV), '  BI Label,' + (n.breathI.biLabel || n.breathI.biReason || ''));
    }
    if (n.oxyCrash) {
      lines.push('  OxyCrash Count,' + n.oxyCrash.oxyCrashCount, '  OxyCrash Rate (/hr),' + n.oxyCrash.oxyCrashRate);
    }
    if (n.hrnDip) {
      lines.push('  Nocturnal HR Dip (%),' + n.hrnDip.hrnDip, '  HRN Dip Label,' + n.hrnDip.hrnDipLabel);
    }
    if (n.desatAsym) {
      lines.push('  Desaturation Asymmetry,' + n.desatAsym.desatAsym, '  Asym Label,' + n.desatAsym.asymLabel);
    }
    lines.push('', 'HYPOXIC BURDEN', 'Total (%-min),' + (n.hb && n.hb.total != null ? n.hb.total : ''), 'Rate (%-min/hr),' + (n.hb && n.hb.rate != null ? n.hb.rate : ''));
    /* §∅ — the score is null when no component was measured, so the cell stays blank rather than
       carrying the word "null" into a reader's spreadsheet. */
    lines.push('', 'SLEEP STABILITY', 'Score (0-100),' + (n.stab ? csvNum(n.stab.score) : ''), 'Grade,' + (n.stab && n.stab.grade ? n.stab.grade : ''));
    // Stability component subscores (same as JSONL)
    if (n.stab && n.stab.components) {
      var c = n.stab.components;
      lines.push(
        '  SpO2 Stability Score,' + c.spo2Stab,
        '  HR Floor Score,' + (c.hrFloor == null ? 'n/a (HR unmeasurable)' : c.hrFloor),
        '  Motion Score,' + c.motion,
        '  PB Windows Score,' + c.pb,
        '  Hypoxic Burden Score,' + c.hypoxicBurden,
        '  T95 Score,' + c.t95
      );
    }
    // HRV metrics (same as JSONL)
    lines.push('', 'HRV METRICS');
    if (n.hrv) {
      /* §∅ — an absent proxy leaves the CELL EMPTY, never the text "null" and never a 0. `hrSdnn`
         could already be null here (DEEP-AUDIT-IV §3-RESULT) and this row would have written the
         string "null" into a spreadsheet; the other five become nullable in the same change, so the
         emptiness is applied to all six at once. Same idiom as the ODI rows above
         (`n.odi4 ? n.odi4.rate : ''`): a blank cell reads as "not measured" in every tool that opens
         this file, while `null` and `0` both read as data. */
      var _hv = function (v) {
        return v != null ? v : '';
      };
      lines.push(
        '  HR-Var Proxy (SD bpm),' + _hv(n.hrv.hrSdnn),
        '  pNN3 (%),' + _hv(n.hrv.pnn3),
        '  RSA Proxy,' + _hv(n.hrv.rsaProxy),
        '  HR Slope (bpm/hr),' + _hv(n.hrv.hrSlope),
        '  HR Floor (p5 bpm),' + _hv(n.hrv.hrFloor),
        '  Samples,' + _hv(n.hrv.n),
        // ∅ pNN3 and RMSSD read successive pairs, not samples, so the row states that population too
        '  Successive Pairs,' + _hv(n.hrv.hrPairs)
      );
    } else {
      lines.push('  (insufficient data)');
    }
    // Oscillation detail (same as JSONL)
    lines.push(
      '',
      'OSCILLATION DETAIL',
      '  Episode Count,' + (n.osc ? csvNum(n.osc.episodeCount) : ''),
      '  Peak Crossings (max/window),' + (n.osc ? csvNum(n.osc.peakCrossings) : ''),
      '  Total Crossings (burden),' + (n.osc ? csvNum(n.osc.totalCrossings) : ''),
      '  First Episode,' + (n.osc ? n.osc.first || '' : ''),
      '  Last Episode,' + (n.osc ? n.osc.last || '' : '')
    );
    // ANS age (proxy + ECG-real) REMOVED 2026-06-21 (external-review WP-A) —
    // no longer written to the CSV export.
    var _ecg = typeof oxyEcgForNight === 'function' ? oxyEcgForNight(n) : null;
    var _F = _ecg && typeof oxyComputeFusion === 'function' ? oxyComputeFusion(n, _ecg) : null;
    if (_F) {
      lines.push(
        '',
        'ECG CROSS-CONFIRMATION (paired ECGDex)',
        '  Paired ECG Date,' + (typeof _oxyEcgDate === 'function' && _F.rec ? _oxyEcgDate(_F.rec.startEpochMs) || '' : ''),
        // §∅ (Tern #23957) — the covered count is the denominator, as on the card; oxydex-fusion.js owns the text.
        ...oxyConfirmedApneaCsv(_F),
        '  Desat→Arousal Latency (s),' + (_F.medLat != null ? _F.medLat : ''),
        '  Apnea Type,' + (_F.apneaType || (_F.apneaTypeReason ? 'not given (' + _F.apneaTypeReason + ')' : '')),
        '  Hypoxic Dose / Event (%-min),' + (_F.dosePerEv != null ? _F.dosePerEv : ''),
        '  Pulse vs ECG HR Δ (bpm),' + (_F.hrDelta != null ? _F.hrDelta : ''),
        '  Real rMSSD (ms),' + (_F.t.rmssd != null ? _F.t.rmssd : ''),
        '  Real SDNN (ms),' + (_F.t.sdnn != null ? _F.t.sdnn : ''),
        '  CRC-PLV Baseline,' + (_F.plvB != null ? _F.plvB : ''),
        '  CRC-PLV During Surges,' + (_F.plvS != null ? _F.plvS : '')
      );
      Object.keys(_F.stageAgg).forEach(function (k) {
        lines.push(['  Nadir@' + k + ' (deepest% / mean% / n)', _stageDepthCell(_F.stageAgg[k])]);
      });
    }
    lines.push('', '---', '');
  });
  // BOM + CRLF (RFC 4180). `csvLine` guards every cell: an absent value is empty, a number keeps its
  // text (a real 0 stays 0), and text of a file cannot start a formula or open a second cell.
  var _csv = '\uFEFF' + lines.map(csvLine).join('\r\n');
  download(_csv, exportName({ node: 'OxyDex', t0Ms: _aT0, kind: 'summary', ext: 'csv', spanDays: _aSpan }), 'text/csv');
}

function downloadParser() {
  // Parser SOURCE download — a tool/utility snapshot, NOT a recording export, so it stays OFF the
  // <Node>_<date>_<kind> scheme (EXPORT-HYGIENE-FOLLOWUPS §4 interop precedent). Version-stamped, not
  // clock-stamped — the old _exportTs() here was a pure export-click wall-clock (the bug), now dropped.
  // The copy is taken in OxyDex.src.html before the stored profile is drawn, so it holds no value of the person.
  var page = typeof window.oxyPageCopy === 'function' ? window.oxyPageCopy() : null;
  if (!page) {
    setStatus('⚠ The page copy is not ready. Load the page again, then download it.');
    return;
  }
  download(page, 'OxyDex_' + APP_VERSION + '_parser.html', 'text/html');
}

// ── Synthetic patient generator (shared coherence engine · dex-patient-gen.js) ──
// Renders N consecutive nights for one patient as O2Ring CSVs → multi-night ingest.
function genSyntheticPatient() {
  if (!window.DexPatientGen || !window.SYNTH) {
    setStatus && setStatus('⚠ generator unavailable', true);
    return;
  }
  var r = DexPatientGen.fromControls('genScenario', 'genDays');
  if (!r) {
    setStatus && setStatus('⚠ generator unavailable', true);
    return;
  }
  try {
    var files = r.tls.map(function (tl, i) {
      return new File([SYNTH.renderOxy(tl)], 'O2Ring_synthetic_' + r.profile + '_day' + (i + 1) + '.csv', { type: 'text/csv' });
    });
    handleFiles(files);
  } catch (e) {
    setStatus && setStatus('⚠ ' + e.message, true);
  }
}
/* The demo link of the start page: the same generator, and a line that names the data as made up. */
function openDemo() {
  const h = document.querySelector('.topbar-title');
  const mark = document.createElement('p');
  mark.className = 'demo-mark';
  mark.style.cssText = 'margin:8px 0;font-size:13px;font-weight:600;color:var(--amber,#ffb84d)';
  mark.textContent = 'This page opened a demo with made-up data. It is no recording of a person.';
  if (h) h.after(mark);
  genSyntheticPatient();
}
(function () {
  var b = document.getElementById('genBtn');
  if (b) b.addEventListener('click', genSyntheticPatient);
  if (b && location.hash === '#demo') window.addEventListener('load', () => setTimeout(openDemo, 200));
})();

// ═══════════════════════════════════════════
// SECURITY-REMEDIATION-2026-07-11 F4 (decision A — drop): the "reload last
// session" feature was REMOVED. It persisted the whole raw O2Ring CSV + its
// unscrubbed filename to localStorage indefinitely (the `_cacheO2CSV` write in
// the shell) and re-inserted that filename into the DOM (F1's stored-XSS
// vector — Phase A escaped it here; Phase C removes it outright, which is
// strictly stronger: no raw filename re-enters the DOM at all). Dropping
// raw-recording-at-rest is the minimization-clean choice and removes the F1
// payload entirely, so the chip (which only existed to re-run the cached raw
// file) went with it. The stale keys (`oxydex_last_csv`/`_name`, legacy
// `o2ring_last_*`) are cleared defensively by clearAll() + the shared erase-all
// control (F5) for anyone who cached under a prior version.

function download(content, fname, type) {
  try {
    var blob = new Blob([content], { type: type + ';charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1000);
  } catch {
    window.open('data:' + type + ';charset=utf-8,' + encodeURIComponent(content), '_blank');
  }
}

// Event-delegation actions (CSP strict script-src — dex-actions.js). print/scrollTop/clickEl/stop/
// removeClosest are DexActions builtins; the rest are OxyDex globals. Lazy window.* wrappers resolve
// at click time regardless of load order.
if (window.DexActions)
  DexActions.registerAll({
    setMode: function (el) {
      window.setMode(el.dataset.mode, el);
    },
    toggleTheme: function () {
      window.toggleTheme();
    },
    toggleProfile: function () {
      window.toggleProfile();
    },
    setGCWindow: function (el) {
      window.setGCWindow(+el.dataset.win, el);
    },
    setGCSmooth: function (el) {
      window.setGCSmooth(+el.value);
    },
    oxyGcSmoothInput: function (el) {
      var o = document.getElementById('gcSmoothVal');
      if (o) o.textContent = el.value;
    },
    jumpToNight: function (el) {
      window.jumpToNight(+el.dataset.idx);
    },
    toggleDetail: function (el) {
      window.toggleDetail(el.dataset.det);
    },
    toggleDetailKey: function (el, ev) {
      if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
        ev.preventDefault();
        window.toggleDetail(el.dataset.det);
      }
    },
    exportJSON: function () {
      window.exportJSON();
    },
    exportCSV: function () {
      window.exportCSV();
    },
    oxySetScrub: function (el) {
      window.oxySetScrub(el.checked);
    },
    downloadParser: function () {
      window.downloadParser();
    },
    addMoreFiles: function () {
      window.addMoreFiles();
    },
    clearAll: function () {
      window.clearAll();
    },
    oxyChipMore: function (el) {
      var p = el.nextElementSibling;
      if (!p) return;
      var open = p.classList.toggle('open');
      el.textContent = open ? 'less' : '+' + el.dataset.count + ' more';
      el.setAttribute('aria-expanded', open ? 'true' : 'false');
    },
    toggleResearchAccordion: function (el) {
      window.toggleResearchAccordion(el);
    }
  });

// ESM-MIGRATION deep-3: publish the cross-file surface (the dsp's setProgress/setStatus/
// showError/clearAll reach-ins + the render-called export/scrub/file controls + data-act reset).
Object.assign(window, {
  setProgress,
  setStatus,
  showError,
  reset,
  addMoreFiles,
  clearAll,
  oxySetScrub,
  exportJSON,
  exportCSV,
  downloadParser
});
// Waveform SpO₂ trend section (experimental; owner-ordered 2026-08-20, moved from PpgDex — OxyDex is
// the SpO₂ node). Badge mandate: every number badged, inline-before-label (evBadge), matching the
// table pattern; the device series is ALWAYS named beside the trend so the regression's
// extreme-compression is visible rather than implied away. Called by the DSP's pairing intake.
window.oxyRenderSpo2w = function (res, stem) {
  var el = document.getElementById('spo2wSection');
  if (!el) return;
  var badge = function (label) {
    return typeof evBadge === 'function' ? evBadge(label) : '';
  };
  el.style.display = '';
  if (!res || !res.usable) {
    el.innerHTML =
      '<div class="sec-label">Waveform SpO\u2082 (experimental)</div>' +
      '<div class="dim">Not rendered \u2014 ' +
      ((res && res.reason) || 'no usable pair') +
      '. The device SpO\u2082 remains the measurement.</div>';
    return;
  }
  var s = res.summary;
  var c = res.calib;
  var row = function (label, v, u, note) {
    return '<tr><td>' + badge(label) + label + '</td><td class="mono">' + v + '</td><td class="dim">' + (u || '') + '</td><td class="dim">' + (note || '') + '</td></tr>';
  };
  el.innerHTML =
    '<div class="sec-label">Waveform SpO\u2082 (experimental) \u00b7 ' +
    escHTML(stem) +
    '</div>' +
    '<div class="dim" style="margin:4px 0 8px">Per-session self-calibration vs the device\u2019s own SpO\u2082 (r=' +
    c.r.toFixed(3) +
    ', n=' +
    c.n +
    ' bins). A second, waveform-provenance estimate \u2014 never a replacement; extremes are compressed by the regression.</div>' +
    '<table><thead><tr><th>Metric</th><th>Value</th><th>Unit</th><th>Note</th></tr></thead><tbody>' +
    row('SpO₂w median', s.medianSpo2w.toFixed(1), '%', 'calibrated trend median') +
    row('SpO₂w min', s.minSpo2w.toFixed(1), '%', 'trend minimum \u2014 depth compressed vs device') +
    row('SpO₂w track r', s.trackR.toFixed(3), '', 'self-calibration quality (\u2265 0.3 required)') +
    (res.compare
      ? row('SpO₂w bias', res.compare.bias.toFixed(3), '%', '~0 by construction (OLS) \u2014 the fan is the content') +
        row(
          'SpO₂w MAE',
          res.compare.mae.toFixed(2),
          '%',
          '1 Hz vs device \u00b7 decile fan: ' +
            res.compare.byWindow
              .map(function (v) {
                return v == null ? '\u2014' : v.toFixed(1);
              })
              .join(' ')
        ) +
        row('SpO₂w within ±2%', res.compare.within2Pct.toFixed(1), '%', 'n=' + res.compare.n + ' s compared')
      : '') +
    '</tbody></table>' +
    (res.compare
      ? '<div class="dim" style="margin-top:6px">' +
        (res.compare.nonUniform
          ? '\u26a0 Agreement DECAYS across the night: worst decile ' +
            res.compare.worst.toFixed(2) +
            '% vs best ' +
            res.compare.best.toFixed(2) +
            '% (tolerance ' +
            res.compare.tol.toFixed(2) +
            '%, the looser of 3\u00d7 best and the device\u2019s 1% display quantum). Longest clean stretch: deciles ' +
            (res.compare.runFrom + 1) +
            '\u2013' +
            (res.compare.runTo + 1) +
            '. Trust the trend there; treat the rest as unpaired.'
          : '\u2713 Agreement is uniform across the night (every decile within ' + res.compare.tol.toFixed(2) + '% tolerance).') +
        '</div>'
      : '');
};

// FOLLOWUPS-II item 3: inject app's UI hooks into the DSP (it no longer reaches them as bare globals).
if (window.OxyDex && window.OxyDex.setHooks) window.OxyDex.setHooks(Object.assign({ setStatus, setProgress, showError }, window.oxyProfileHooks || {}));
if (window.OxyDex && window.OxyDex.setHooks) window.OxyDex.setHooks({ batchStart, readFile: readFileInTurn });
