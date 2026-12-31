/* ════ PulseDex · App (pulsedex-app.js) ────────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Orchestration & glue: theme, mobile nav, scroll-spy, file ingest (RR + Welltory
   CSV), action wiring, the main calculate() pipeline, CSV/JSON exports, reset,
   and shared helpers. Loaded LAST. Reads pulsedex-{dsp,render}.js + the overview
   module (loadProfile / renderOverviewPx).
   ES module (ESM-MIGRATION deep-3): the imports below make the DSP → render → overview →
   app load order a real dependency edge (the bundler + browser guarantee it), replacing the
   former script-tag-order convention. Immediate-execution glue lives here.
   No external libraries. ════════════════════════════════════════════════════ */
import './pulsedex-dsp.js';
import './pulsedex-render.js';
import './pulsedex-overview.js';
// ESM-MIGRATION Phase 4: explicit DSP-helper imports — destructured from the namespace's
// _bare surface (the app shell sets __DEX_NAMESPACED__, so the bare-global spray no longer
// runs on this page; every DSP helper this module uses is named here, import-style).
const {
  fmtDateTime,
  mean,
  std,
  rmssd,
  pnn50,
  nn50c,
  _pdPairs,
  _pdBreakMask,
  pdPrematureBreak,
  pdDiffCensus,
  pdWindowMedians,
  pdWindowSpectrum,
  _pdMadeMask,
  _pdRemovedCount,
  mxdmn,
  quant,
  modeV,
  amo50,
  sd1,
  sd2,
  lnR,
  lnRReason,
  nu,
  ansBalance,
  cohEst,
  vo2Adj,
  altitudeVO2,
  periodicBreathingIndex,
  siCalc,
  absIdx,
  dfaAlpha1,
  dfaAlpha2,
  sampEn,
  fragmentation,
  prsaCapacity,
  triangularIndex,
  tinn,
  triIdxNormApplies,
  lombScargle,
  mergeMultipart,
  partKey,
  partsAbsentText,
  partsRefusedText,
  parseRRInput,
  PD_SYNTH_HEADER,
  pdExcludeRuns,
  pdEctopicRuns,
  pdDropVerdict, // Tern batch 69 A1 — ONE verdict for both roads: the distribution scan, the two-clock cross-check and the box's clock-seam sidecar
  _pdFlatRunStats, // 142 F1 — one detector for both roads, so the two cannot disagree on a flat night
  _pdZeroVariance,
  pdRepVerdict,
  _pdBandMs2, // 179 S2 — one band rounder for both roads
  arrMin,
  arrMax,
  medianOf,
  artifactClean,
  beatTimes,
  MODE_LABEL,
  classifyRecording,
  windowAnalysis,
  compareIntervalSeries,
  pdBuildNodeExport,
  pdBuildSummaryExport,
  pulseLoadOwnExport
} = window.PulseDex._bare;
// mutable page state: bridge bare window.lastResult ↔ the DSP-owned PulseDex.lastResult (the DSP's own
// window proxy is spray-guarded and no longer installs here; render/overview read it bare).
Object.defineProperty(window, 'lastResult', {
  configurable: true,
  get: function () {
    return window.PulseDex.lastResult;
  },
  set: function (v) {
    window.PulseDex.lastResult = v;
  }
});

// ─── THEME ────────────────────────────────────────────────────────────────────
const themeBtn = document.getElementById('themeBtn');
themeBtn.addEventListener('click', () => {
  document.body.classList.toggle('light');
  themeBtn.textContent = document.body.classList.contains('light') ? '🌙 Dark' : '☀️ Light';
});

// ─── MOBILE NAV DRAWER ─────────────────────────────────────────────────────────
(function () {
  const tgl = document.getElementById('navToggle'),
    sb = document.querySelector('.app-shell > .sidebar'),
    bd = document.getElementById('navBackdrop');
  if (!tgl || !sb) return;
  const setOpen = (open) => {
    sb.classList.toggle('open', open);
    bd.classList.toggle('show', open);
    tgl.setAttribute('aria-expanded', open ? 'true' : 'false');
    tgl.textContent = open ? '✕' : '☰';
  };
  tgl.addEventListener('click', () => setOpen(!sb.classList.contains('open')));
  bd.addEventListener('click', () => setOpen(false));
  sb.addEventListener('click', (e) => {
    if (e.target.closest('a')) setOpen(false);
  });
  window.matchMedia('(min-width:1081px)').addEventListener('change', (e) => {
    if (e.matches) setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setOpen(false);
  });
})();

// ─── SIDEBAR ACTIVE STATE (scroll-spy) — mirrors HRVDex / OxyDex nav ──────────
const navItems = [...document.querySelectorAll('.sb-nav .sb-item')];
function setActiveNav(id) {
  navItems.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + id));
}
navItems.forEach((a) => a.addEventListener('click', () => setActiveNav(a.getAttribute('href').slice(1))));
const navSpy = new IntersectionObserver(
  (entries) => {
    const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
    if (vis[0]) setActiveNav(vis[0].target.id);
  },
  { rootMargin: '-18% 0px -72% 0px', threshold: [0, 0.25, 0.5, 1] }
);
['sec-upload', 'heroTop', 'sec-profile', 'slKPI', 'slANS', 'slGraph', 'slTbl', 'slWT'].forEach((id) => {
  const el = document.getElementById(id);
  if (el) navSpy.observe(el);
});
if (navItems[0]) navItems[0].classList.add('active');

// ─── FILE INPUTS ──────────────────────────────────────────────────────────────
const rawInput = document.getElementById('rawInput');
const rawZone = document.getElementById('rawZone');
const wtInput = document.getElementById('wtInput');

// skip clicks on interactive children (the Choose-File button is now data-act="clickEl";
// the zone must not also fire rawInput.click() — CSP-strict handler migration).
rawZone.addEventListener('click', (e) => {
  if (e.target.closest('button,a,label,select,input')) return;
  rawInput.click();
});
rawInput.addEventListener('change', (e) => {
  const fs = e.target.files;
  if (!fs || !fs.length) return;
  loadRawFiles(fs);
  e.target.value = '';
});

// drag & drop on zone
rawZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  rawZone.classList.add('drag');
});
rawZone.addEventListener('dragleave', () => rawZone.classList.remove('drag'));
rawZone.addEventListener('drop', (e) => {
  e.preventDefault();
  rawZone.classList.remove('drag');
  const fs = e.dataTransfer.files;
  if (!fs || !fs.length) return;
  loadRawFiles(fs);
});

// Load one or many RR recordings. Each becomes its own stored result (multi-day);
// the last one loaded becomes the active view. A single file behaves exactly as before.
/* THE NEWEST DROP KEEPS THE VIEW, whichever read ends last (the `SEQ` pattern of `eegdex-app.js`).
   `_dropSeq` counts each drop and each Clear all. `_viewSeq` is the count of the act that owns the view.
   This page holds many recordings, so an older drop that ends late still adds its recordings, and the view
   stays on the newer drop. After a Clear all it adds nothing. `_keptSeq` holds the count of the drop that
   wrote each recording, so an older copy of one night never replaces the newer copy. The chip takes the name
   when the figures of that drop are on the page, so it never names a file above the figures of another. */
let _dropSeq = 0,
  _viewSeq = 0;
const _keptSeq = {};
/* ONE LOAD IS CALCULATED AT A TIME, in the order in which the files were read. A night needs about half a
   second, so there is no worker. The calculation stops for a moment after each `LOAD_WORK_MS` of work, and
   the page can then draw the ring, take a click or stop the load. The first recording shows its figures at
   once. The others of the same drop wait in the list, and the longest one takes the view at the end. */
const LOAD_ASK_MB = 20,
  LOAD_WORK_MS = 80,
  LOAD_STEPS = 4,
  LOAD_WAIT = 'The load is not complete. Export the recordings when it ends.';
let _loads = [], // each load that did not end: { seq, arr, label, mb, asks, list, run, at, what, facts, t0 }
  _loadQueue = [], // the loads whose files are read
  _loadRuns = null, // the load whose recordings are calculated now
  _loadErrs = [], // each file that did not load, until the last load ends
  _okWaits = ''; // the green note of a load, until the panel goes away
const _loadUi = (name, ...args) => {
  const L = window.DexLoad;
  if (L && typeof L[name] === 'function') L[name](...args);
};
/* The panel goes away, and the note that stood behind it comes on. */
function _loadGone(how) {
  _loadUi(how);
  if (_okWaits) showOK(_okWaits);
}
/* The panel is drawn from the state of the loads, so a question or a second drop can come at any time. */
function _loadPanel() {
  const asks = _loads.find((j) => j.asks),
    job = _loadRuns || _loads.find((j) => !j.asks);
  if (asks) {
    _loadUi('ask', {
      title: 'These files are very large',
      text: 'They hold ' + Math.round(asks.mb) + ' MB. The work can need more than ' + Math.round(asks.mb / 3) + ' seconds and much memory. You can stop it at any time.',
      yes: 'Read the files',
      no: 'Do not read them',
      go: () => {
        const go = asks.asks;
        asks.asks = null;
        asks.seq = ++_dropSeq; // the answer is the newest act of the reader
        asks.t0 = performance.now();
        _loadPanel();
        go();
      },
      stop: () => {
        _loads = _loads.filter((j) => j !== asks);
        showErr('The files were not read: ' + asks.label + '.');
        _loadPanel();
      }
    });
    return;
  }
  if (!job) return _loadGone('stop');
  _loadUi('start', { title: 'Reading the beat intervals', steps: LOAD_STEPS, stop: _loadStop, since: job.t0, key: 'beats', size: job.mb });
  _loadUi('facts', job.facts.slice(-6));
  _loadSay(job);
}
function _loadSay(job) {
  const more = _loads.length - 1;
  _loadUi('step', job.at, job.what + (more > 0 ? ' (' + more + ' more to do)' : ''), job.sec);
  // a file that never ends its read must not turn the ring forever
  const sec = Math.round(60 + 3 * job.mb);
  _loadUi('watch', sec, () => _loadFails(job, new Error('no answer in ' + sec + ' s')));
}
/* The load leaves the list. The ring ends with the last one, and a question that waits stays. */
function _loadEnds(job, how) {
  _loads = _loads.filter((j) => j !== job);
  _loadQueue = _loadQueue.filter((j) => j !== job);
  if (_loadRuns === job) _loadRuns = null;
  /* The next load clears the alerts, so the reasons of all loads stand on the page at the end. */
  if (!_loads.some((j) => !j.asks)) _loadReasons();
  if (!_loads.length) _loadGone(how);
  else if (!_loads.some((j) => j.asks)) _loadPanel();
  _loadPump();
}
/* The last load ended or stopped. "Not complete" is then false, and the reason of each file left out stays. */
function _loadReasons() {
  if (document.getElementById('aErrmsg').textContent === LOAD_WAIT) document.getElementById('aErr').classList.remove('show');
  if (_loadErrs.length) showErr(_loadErrs.splice(0).join(' '));
}
function _loadErr(msg) {
  _loadErrs.push(msg);
  showErr(msg);
}
function _loadFails(job, err) {
  if (!_loads.includes(job)) return;
  /* A file that cannot be read names itself (Shrike report 2332 A1). */
  const what = job.arr.length > 1 ? 'the ' + job.arr.length + ' dropped files' : job.arr[0].name;
  _loadErr('Could not load ' + what + (err && err.message ? ': ' + err.message : '') + '.');
  _loadEnds(job, 'stop');
}
/* The files behind each recording, and behind the Welltory table and the second signal. A file that is behind none
   of them leaves the record of inputs, so no export names it. */
const _filesOf = new Map(); // the key of a recording, 'welltory' or 'compare' → its files
function _leaveFiles(files) {
  const held = new Set([..._filesOf.values()].flat()),
    out = files.filter((f) => !held.has(f));
  if (out.length && window.GangliorProvenance) window.GangliorProvenance.takeBack(out);
}
function _holdFiles(key, files) {
  const old = _filesOf.get(key) || [];
  _filesOf.set(key, files);
  return old;
}
/* Is this file behind a recording that the load stored: as the file itself, as one part of it, or as its sidecar? */
function _loadHolds(job, name) {
  const pk = partKey(name),
    whole = pk ? pk.base : name;
  return job.took.some((held) => held === whole || (_PD_SEAM_NAME.test(whole) && _pdSeamBase(whole) === _pdSeamBase(held)));
}
/* Stop ends each load. A recording that is complete stays, and the others leave nothing on the page. */
function _loadStop() {
  const job = _loadRuns;
  if (window.GangliorProvenance) _loads.forEach((j) => window.GangliorProvenance.takeBack(j.arr.filter((f) => !_loadHolds(j, f.name))));
  _loads = [];
  _loadQueue = [];
  _loadRuns = null;
  if (job) {
    job.stopped = true;
    job.run.next(); // the lane puts the page in order, and it calculates nothing more
  }
  _loadReasons();
  showOK('Stopped. ' + (job && job.stored ? 'Complete recordings of this load: ' + job.stored + ' of ' + job.of + '.' : 'Nothing of this load is on the page.'));
}
function _loadPump() {
  if (_loadRuns || !_loadQueue.length) return;
  const job = _loadQueue.shift();
  _loadRuns = job;
  job.t0 = performance.now();
  job.run = _loadLane(job);
  if (!_loads.some((j) => j.asks)) _loadPanel();
  setTimeout(() => _loadTurn(job), 0);
}
function _loadTurn(job) {
  if (_loadRuns !== job) return;
  const until = performance.now() + (document.hidden ? 1000 : LOAD_WORK_MS); // a hidden page gets few turns
  try {
    do if (job.run.next().done) return _loadEnds(job, job.good ? 'done' : 'stop');
    while (performance.now() < until);
  } catch (err) {
    _curFname = _curSeamsText = _curFileParts = null;
    return _loadFails(job, err);
  }
  _loadSay(job);
  setTimeout(() => _loadTurn(job), 0);
}
/* What is known of a finished recording, as a line under the ring. */
function _loadFact(r) {
  const at = r.t0Ms == null ? 'Time not known' : fmtDateTime(r.t0Ms);
  return at + ': ' + r.N + ' beats, ' + (r.durMin >= 60 ? (r.durMin / 60).toFixed(1) + ' h' : Math.round(r.durMin) + ' min');
}
/* The work of one load, in small parts. It gives the page back at each `yield`. */
function* _loadLane(job) {
  if (job.stopped) return;
  const { seq, label } = job;
  let list = job.list;
  const late = seq < _viewSeq;
  // SELF-INGEST (PulseDex pass): a PulseDex ganglior.node-export among the dropped files → review mode
  // (a faithful VIEW of the export's stored HRV, no recompute); a foreign export shows the redirect msg.
  /* The line of the missing parts belongs to the drop that owns the view. An older drop that ends late
     adds its own text behind that line and does not clear it. */
  const _gapBefore = partGapText(),
    _gapKept = late ? _gapBefore : '',
    _review = window._pulseReview || null,
    _inputs = new Map(_recInputs);
  if (!late) showPartGap('');
  try {
    if (!late && typeof pulseClearReview === 'function') pulseClearReview();
  } catch (_pc) {}
  var _envItem = list.find(function (it) {
    try {
      var j = JSON.parse(it.text);
      return j && j.schema && j.schema.name === 'ganglior.node-export';
    } catch {
      return false;
    }
  });
  if (_envItem) {
    var _res = typeof pulseLoadOwnExport === 'function' ? pulseLoadOwnExport(JSON.parse(_envItem.text)) : null;
    if (_res && _res.ok) {
      job.good = true;
      if (late) return;
      _viewSeq = seq;
      showChip(label);
      try {
        window._pulseReview = _res;
      } catch (_w) {}
      if (typeof pulseRenderReview === 'function') pulseRenderReview(_res);
      if (typeof showOK === 'function') showOK('Loaded PulseDex export — review mode (not recomputed).');
      _curFname = null;
      return;
    }
    if (_res && _res.reason === 'foreign-node') {
      if (typeof showErr === 'function') showErr(_res.message);
      _curFname = null;
      return;
    }
    // not a PulseDex envelope kind → fall through to the normal RR path (which reports if unreadable).
  }
  /* ── SEAM-SIDECAR-CONSUMPTION §4 — THE BOX'S CLOCK-SEAM SIDECAR ON THE DROP ROAD ─────────────
   `…_PPISEAMS.txt` (Verity PPI) and `…_HRSEAMS.txt` (H10 RR, whose writer owns the `_RR.txt`
   sibling) are not recordings: dropped with their primary they used to be parsed AS interval
   streams, which is how a sidecar becomes a bogus night. Set aside BEFORE the multipart fold, so
   nothing can fold a sidecar into a stream, and paired back by the base its own filename carries
   — device id plus session stamp — never by nearest-stamp, which has nothing to decide here. A
   primary with no sidecar in the drop reads seams UNKNOWN, never zero (owner, 2026-11-05). */
  const _seamDrops = [];
  list = list.filter(function (it) {
    if (_PD_SEAM_NAME.test(it.name || '')) {
      _seamDrops.push(it);
      return false;
    }
    return true;
  });
  const _absentText = partsAbsentText(list.map((it) => it.name));
  list = mergeMultipart(list); // fold Polar `_RR_part01of..` / `_PPI_part..` splits into one stream per base
  showPartGap([_gapKept, _absentText, partsRefusedText(list)].filter(Boolean).join(' '));
  const _before = Object.assign({}, allRecordings);
  const _keysBefore = new Set(Object.keys(allRecordings));
  const _rawBox = document.getElementById('rawPaste');
  /* `seen` goes back with the text. If it stayed, the Mode control would read the restored text as typed. */
  const _view = { raw: _rawBox.value, seen: _rawSeen };
  const _unread = [];
  const _loose = []; // the files of each recording that another one took the place of
  const size = (it) => it.text.length;
  const all = list.reduce((n, it) => n + size(it), 0);
  let did = 0,
    held = false, // a recording was calculated and its figures were not drawn
    last = null, // the newest recording of this load
    shown = null; // the recording that this load put on the page
  job.of = list.length;
  for (const [n, it] of list.entries()) {
    /* Only the first recording of the newest drop is drawn at once. The reader can look at it, or open
       another one, while the rest is calculated. */
    const quiet = activeKey != null && (late || job.stored > 0);
    _rawBox.value = it.text;
    const run = calcSteps(quiet);
    let part;
    for (;;) {
      _curFname = it.name;
      _curSeamsText = _pdPickSeams(it.name, _seamDrops);
      _curFileParts = it.fileParts || null;
      part = run.next(); // the end of it stores into allRecordings
      _curFname = null;
      _curSeamsText = null;
      _curFileParts = null;
      if (part.done) break;
      [job.at, job.what] = part.value;
      if (list.length > 1) job.what = 'recording ' + (n + 1) + ' of ' + list.length + ', ' + job.what;
      yield;
      if (job.stopped) break;
    }
    if (job.stopped) break;
    did += size(it);
    /* A time comes only from the recordings of this load that are already done. */
    job.sec = ((performance.now() - job.t0) / 1000 / did) * all;
    const { why, key } = part.value;
    if (why) _unread.push(it.name + ' — ' + why);
    if (key == null) continue; // refused, nothing stored
    job.stored++;
    job.took.push(it.name);
    job.good = true;
    job.facts.push(_loadFact(allRecordings[key]));
    _loadUi('facts', job.facts.slice(-6));
    const _files = job.arr.filter((f) => _loadHolds({ took: [it.name] }, f.name));
    if (_before[key] && _keptSeq[key] > seq) {
      _loose.push(..._files);
      allRecordings[key] = _before[key];
      if (_inputs.has(key)) _recInputs.set(key, _inputs.get(key));
    } else {
      _keptSeq[key] = seq;
      _loose.push(..._holdFiles(key, _files));
    }
    if (quiet) held = true;
    else shown = key;
    last = key;
    yield;
    if (job.stopped) break;
  }
  _leaveFiles(_loose);
  /* A refused file followed by a good one left no message. */
  if (_unread.length && (list.length > 1 || _loads.length > 1)) _loadErr('Not loaded: ' + _unread.join(' · '));
  if (!list.length && _seamDrops.length) _loadErr(_seamDrops.map((d) => d.name).join(', ') + ' — a clock-seam sidecar holds no beat intervals. Drop it together with the recording it belongs to.');
  if (job.stopped && !job.stored) {
    _rawBox.value = _view.raw;
    _rawSeen = _view.seen;
    showPartGap(_gapBefore);
    if (_review && typeof pulseRenderReview === 'function') {
      window._pulseReview = _review;
      pulseRenderReview(_review);
    }
    return;
  }
  if (late) {
    _rawBox.value = _view.raw;
    _rawSeen = _view.seen;
    if (held) selectRecordingPx(activeKey); // the trends of the page read the recordings that came in
    if (job.stored) showOK(label + ' was dropped earlier. It is held, and the view stays on the newer drop.');
    return;
  }
  if (job.stored) _viewSeq = seq;
  if (job.stored || activeKey == null) showChip(label);
  /* Show the LONGEST recording of this drop, not the last one parsed: a night handed over with a
     25-min next-morning fragment otherwise headlined the fragment (audit 2026-11-11, night 2026-11-04).
     A recording that the reader opened during the load keeps the view. */
  const _newKeys = Object.keys(allRecordings).filter((k) => !_keysBefore.has(k));
  let _best = _newKeys.length > 1 ? null : last;
  if (_newKeys.length > 1)
    for (const k of _newKeys) {
      const d = allRecordings[k].durMin;
      if (Number.isFinite(d) && (_best == null || d > allRecordings[_best].durMin)) _best = k;
    }
  if (activeKey !== shown) _best = activeKey;
  if (_best != null && (held || _best !== activeKey)) selectRecordingPx(_best);
}
function loadRawFiles(fileList) {
  const arr = [...fileList];
  const mb = arr.reduce((s, f) => s + f.size, 0) / 1e6;
  const job = { seq: ++_dropSeq, arr, label: arr.length > 1 ? arr.length + ' files' : arr[0].name, mb, asks: null, at: 1, what: 'the files', facts: [], stored: 0, took: [], t0: performance.now() };
  /* `Promise.all` had no rejection handler, so one unreadable file in a drop stopped the whole load with
     no message. */
  const read = () => {
    Promise.all(arr.map((f) => f.text().then((t) => ({ name: f.name, text: t }))))
      .then((list) => {
        if (!_loads.includes(job)) return; // Stop or Clear all came first
        job.list = list;
        _loadQueue.push(job);
        _loadPump();
      })
      .catch((err) => {
        if (_loads.includes(job)) _loadFails(job, err);
      });
  };
  _loads.push(job);
  if (mb > LOAD_ASK_MB) job.asks = read;
  _loadPanel();
  if (!job.asks) read();
}

function showChip(name) {
  const chip = document.getElementById('rawChip');
  document.getElementById('rawChipName').textContent = name;
  chip.classList.add('show');
}

// Welltory CSV upload
let welltoryData = null;
// ESM-MIGRATION deep-3: app is now an ES module, so this `let` is module-scoped. pulsedex-render /
// -overview read `welltoryData` as a bare global (resolving through window at call time) — proxy the
// window property to the in-module binding, exactly like pulsedex-dsp.js does for `lastResult`.
Object.defineProperty(window, 'welltoryData', {
  configurable: true,
  get: function () {
    return welltoryData;
  },
  set: function (v) {
    welltoryData = v;
  }
});
// ── multi-day retrofit — additive; single-recording stays byte-identical ──
let allRecordings = {}; // key (floating t0Ms string) → result object
let activeKey = null,
  _recSeq = 0,
  _curFname = null,
  /* the sidecar BYTES for the stream `calculate()` is about to read, set by the drop lane beside
     `_curFname` and cleared with it — the same carrier idiom, so no call signature changes. */
  _curSeamsText = null,
  /* which parts of a split recording that stream holds — null for a file that is not split */
  _curFileParts = null,
  /* The key a recomputation keeps. An undated record has no stamp to find itself again by. */
  _curKey = null,
  _rawSeen = null; // the text of the last calculation, as the input box holds it
/* What each record was computed from: its text, its filename and its seam sidecar, under its key. It
   stays outside the result object, because the JSON export writes that object as it is. */
const _recInputs = new Map();
const _PD_SEAM_NAME = /_(PPI|HR)SEAMS\b|_(PPI|HR)SEAMS\./i;
/* The base a primary and its sidecar SHARE: the filename with its stream suffix removed. The box and
   Polar Sensor Logger both name a session `<vendor>_<device>_<stamp>_<STREAM>.txt`, so the base carries
   the device id and the session stamp and an exact match cannot cross devices or nights. The extension
   is optional because `mergeMultipart` hands back a folded base with none. */
function _pdSeamBase(name) {
  return String(name || '')
    .replace(/_(PPISEAMS|HRSEAMS|PPI|RR|HR)(\.[A-Za-z0-9]+)?$/i, '')
    .toLowerCase();
}
/* The sidecar for one primary, or null. A device writes ONE of the two spellings, so the primary's own
   suffix states which to prefer when a drop somehow holds both for one base. */
function _pdPickSeams(primaryName, drops) {
  if (!drops || !drops.length) return null;
  const base = _pdSeamBase(primaryName);
  const want = /_PPI(\.[A-Za-z0-9]+)?$/i.test(String(primaryName || '')) ? 'ppi' : 'hr';
  let fallback = null;
  for (let i = 0; i < drops.length; i++) {
    if (_pdSeamBase(drops[i].name) !== base) continue;
    if (new RegExp('_' + want + 'SEAMS', 'i').test(drops[i].name)) return drops[i].text;
    if (fallback == null) fallback = drops[i].text;
  }
  return fallback;
}
wtInput.addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const fr = new FileReader();
  const st = document.getElementById('wtStatus');
  /* A FILE THAT WAS NOT LOADED SAYS SO (Shrike report 2332 A2). The handler wrote "✅ 0 row(s)
     loaded" for an empty or wrong-format file, and an unreadable file wrote nothing at all. A refused
     file leaves the previous Welltory data in place, and the line says that too. */
  const kept = () => (welltoryData && welltoryData.rows.length ? ' The previous Welltory file stays in use.' : '');
  fr.onerror = () => {
    st.textContent = '⚠ Could not read ' + f.name + (fr.error && fr.error.message ? ': ' + fr.error.message : '') + '.' + kept();
  };
  fr.onload = (ev) => {
    const parsed = parseWelltoryCSV(ev.target.result);
    if (parsed.reason) {
      st.textContent = '⚠ ' + f.name + ' was not loaded: ' + parsed.reason + '.' + kept();
      return;
    }
    welltoryData = parsed;
    _leaveFiles(_holdFiles('welltory', [f]));
    st.textContent = '✅ ' + welltoryData.rows.length + ' row(s) loaded';
    if (lastResult) {
      renderWTTable(lastResult);
      reRender();
    } // refresh KPI deltas, Recov Index, SDNN-Z, hero trend chips
  };
  fr.readAsText(f);
});

// ─── COMPARE A SECOND SIGNAL (RR ↔ PPI · PRV ↔ HRV) ──────────────────────────
let cmpData = null; // parsed reference series { vals, tsMs, t0Ms, kind, label }
function _pdKind(sourceFormat, fname) {
  const u = (fname || '').toUpperCase();
  if (/_PPI\b|_PPI\./.test(u)) return 'ppi';
  if (/_RR\b|_RR\./.test(u)) return 'rr';
  return sourceFormat || 'rr';
}
(function () {
  const cmpInput = document.getElementById('cmpInput');
  if (!cmpInput) return;
  cmpInput.addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const st = document.getElementById('cmpStatus');
    f.text()
      .then((txt) => {
        const p = parseRRInput(txt);
        if (!p.vals || p.vals.length < 5) {
          st.textContent = '⚠ Could not read ≥5 intervals from that file.';
          return;
        }
        const kind = _pdKind(p.sourceFormat, f.name);
        cmpData = { vals: p.vals, tsMs: p.tsMs, t0Ms: p.t0Ms, kind, label: f.name };
        _leaveFiles(_holdFiles('compare', [f]));
        st.textContent = '✅ ' + p.vals.length.toLocaleString() + ' ' + (kind === 'ppi' ? 'PPI' : 'RR') + ' intervals · ' + f.name + (lastResult ? '' : ' — load/calculate a recording to compare');
        if (lastResult) renderComparison();
      })
      .catch((err) => {
        // An unreadable compare file names itself (Shrike report 2332 A3).
        st.textContent = '⚠ Could not read ' + f.name + (err && err.message ? ': ' + err.message : '') + '.';
      });
    e.target.value = '';
  });
})();

const _CMP_COL = { ok: 'var(--green)', warn: 'var(--amber)', bad: 'var(--red)' };
/* Registry id behind each comparison-tile label (decision #10743). evBadge resolves by label through
   PULSE_LABEL_ALIAS; the tile also carries the id as data-metric-id so the binding is readable. */
const _CMP_ID = {
  Bias: 'cmpBias',
  'Limits of agreement': 'cmpLoA',
  'Mean abs diff': 'cmpMad',
  'Within 25 ms': 'cmpWithin25',
  Correlation: 'cmpCorr',
  'Δ rMSSD': 'cmpDRmssd',
  'rMSSD ratio': 'cmpRmssdRatio',
  'Transit-time variability': 'cmpPttv'
};
/* The name and the icon of each tile. The registry label stays the key of the grade and of the metric id. */
const _CMP_NAME = {
  Bias: ['arrow', 'Mean difference'],
  'Limits of agreement': ['wave', 'Limits of agreement'],
  'Mean abs diff': ['arrow', 'Mean size of a difference'],
  'Within 25 ms': ['bars', 'Pairs within 25 ms'],
  Correlation: ['check', 'Correlation'],
  'Δ rMSSD': ['pulse', 'Difference in rMSSD'],
  'rMSSD ratio': ['pulse', 'rMSSD ratio'],
  'Transit-time variability': ['clock', 'Transit-time variability']
};
function _cmpTile(label, val, unit, sub, col) {
  const [icon, name] = _CMP_NAME[label];
  return `<div class="cmp-tile" data-metric-id="${_CMP_ID[label] || ''}" style="--cmp:${col || 'var(--text)'}">${window.DexParts.tile(icon, name, label, val, unit, sub || '')}</div>`;
}
function renderComparison() {
  const card = document.getElementById('cmpCard'),
    title = document.getElementById('slCmp');
  if (!card || !title || !lastResult || !cmpData || !lastResult._series) return;
  const res = compareIntervalSeries(lastResult._series, cmpData);
  if (!res) return;
  title.style.display = 'block';
  card.style.display = 'block';
  if (window.PulseLook) window.PulseLook.compare(res); // before the two early exits, so no chart of an earlier file stays
  if (res.error) {
    card.innerHTML = '<div style="background:var(--surface);border:1px solid rgba(255,255,255,.06);border-radius:16px;padding:16px;color:var(--text2)">' + escapeHTML(res.error) + '</div>';
    return;
  } // F2: escape error text

  const priLab = (lastResult._series.kind === 'ppi' ? 'PPI' : 'RR') + ' · ' + (lastResult.fname || 'loaded');
  const refLab = (cmpData.kind === 'ppi' ? 'PPI' : 'RR') + ' · ' + cmpData.label;
  const clk = res.haveAbs ? 'beat-matched on the shared wall-clock' : 'no shared clock, so the beats pair by their order: one missed beat shifts every later pair';

  if (res.weak) {
    card.innerHTML =
      '<div style="background:var(--surface);border:1px solid rgba(255,255,255,.06);border-radius:16px;padding:16px;color:var(--text2);line-height:1.6">' +
      '<b>' +
      res.matched +
      '</b> of ' +
      res.beatsCompared +
      ' beats of the shorter file lined up. ' +
      escapeHTML(res.note || '') + // F2: escape note
      '</div>';
    return;
  }

  const A = res.statsA,
    B = res.statsB,
    ag = res.agreement,
    dc = res.discrepancy;
  /* ∅ THE CARD KEEPS THE REFUSAL OF THE RECORD IT COMPARES. `compareIntervalSeries` reads the whole
     primary series and knows no sidecar, so this column printed the SDNN, rMSSD and pNN50 that the
     page above refuses. The beat-level figures stay: each one compares two readings of one beat. */
  const refusal = lastResult.hrvReason || null;
  const SPREAD = ['sdnn', 'rmssd', 'pnn50'];
  const rows = [
    ['Mean interval', 'meanRR', 'ms'],
    ['Rate', 'hr', 'bpm'],
    ['SDNN', 'sdnn', 'ms'],
    ['rMSSD', 'rmssd', 'ms'],
    ['pNN50', 'pnn50', '%']
  ];
  const tbl =
    '<table style="width:100%;border-collapse:collapse;font-size:13px">' +
    '<thead><tr style="color:var(--text3);text-align:right">' +
    '<th style="text-align:left;padding:8px 10px;font-weight:600">Measurement</th>' +
    '<th style="padding:8px 10px;font-weight:600;max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
    escapeHTML(priLab) +
    '</th>' + // F2: escape filename-derived label
    '<th style="padding:8px 10px;font-weight:600;max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
    escapeHTML(refLab) +
    '</th>' +
    /* PZ-1 (220 F2) — this column reads each WHOLE series, and the Δ rMSSD tile below reads the
       matched beats. The card printed two Δ rMSSD values under one name, so each now names its basis. */
    '<th style="padding:8px 10px;font-weight:600">Δ whole series (ref−pri)</th></tr></thead><tbody>' +
    rows
      .map((r) => {
        const a = A[r[1]],
          b = B[r[1]],
          d = +(b - a).toFixed(1),
          refused = (refusal != null && SPREAD.includes(r[1])) || (lastResult.diffReason != null && (r[1] === 'rmssd' || r[1] === 'pnn50'));
        const dcol = refused ? 'var(--text3)' : Math.abs(d) < (r[1] === 'meanRR' ? 12 : r[1] === 'hr' ? 2 : r[1] === 'pnn50' ? 5 : 6) ? 'var(--green)' : 'var(--amber)';
        return (
          '<tr style="border-top:1px solid rgba(255,255,255,.05);font-family:\'IBM Plex Mono\',monospace;text-align:right">' +
          '<td style="text-align:left;padding:8px 10px;font-family:inherit;color:var(--text2)">' +
          /* 🎫 — each ROW is a series here, so the disc goes inline before the row label, while the
             six agreement tiles below badge through `_cmpTile` (`:343`). Until now a reader saw
             graded disagreement statistics sitting under five ungraded source metrics. All five
             labels resolve in `PULSE_REGISTRY` (probed 2026-12-01); two needed an alias, which
             `pulsedex-registry.js` now carries. */
          (typeof evBadge === 'function' ? evBadge(r[0]) : '') +
          r[0] +
          '<span style="opacity:.5"> ' +
          r[2] +
          '</span></td>' +
          '<td style="padding:8px 10px;color:var(--text)">' +
          (refused ? '—' : a) +
          '</td>' +
          '<td style="padding:8px 10px;color:var(--text)">' +
          b +
          '</td>' +
          '<td style="padding:8px 10px;color:' +
          dcol +
          '">' +
          (refused ? '—' : (d > 0 ? '+' : '') + d) +
          '</td></tr>'
        );
      })
      .join('') +
    '</tbody></table>' +
    (refusal != null
      ? '<div style="font-size:12px;color:var(--text2);margin-top:8px;line-height:1.5">SDNN, rMSSD and pNN50 of the loaded recording are refused — <code>' +
        escapeHTML(String(refusal)) +
        '</code>. The figures below that need them read “—”.</div>'
      : '');

  /* CS-3 — the grade colours two tiles from the matched beats alone, so each says how many those are. */
  const nOf = res.matched + ' of ' + res.beatsCompared + ' beats of the shorter file';
  const agTiles =
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-top:14px">' +
    _cmpTile('Bias', (ag.biasMs > 0 ? '+' : '') + ag.biasMs, 'ms', 'mean ref−primary · ' + nOf, _CMP_COL[ag.grade]) +
    _cmpTile('Limits of agreement', ag.loaLoMs + ' … ' + ag.loaHiMs, 'ms', '95% (bias ±1.96σ)', 'var(--text)') +
    _cmpTile('Mean abs diff', ag.madMs, 'ms', 'beat-to-beat · ' + nOf, _CMP_COL[ag.grade]) +
    _cmpTile('Within 25 ms', ag.within25Pct, '%', 'of matched beats', ag.within25Pct >= 90 ? 'var(--green)' : ag.within25Pct >= 75 ? 'var(--amber)' : 'var(--red)') +
    _cmpTile('Correlation', ag.pearsonR == null ? '—' : ag.pearsonR, 'r', 'paired intervals', ag.pearsonR != null && ag.pearsonR >= 0.95 ? 'var(--green)' : 'var(--amber)') +
    '</div>';

  /* §∅ — `null <= 15` is TRUE in JavaScript, so an unresolvable surrogate would paint itself the
     greenest colour on the card. The colour follows the absence instead of the coercion. */
  const pttvCol = dc.pttvMs == null ? 'var(--text3)' : dc.pttvMs <= 15 ? 'var(--green)' : dc.pttvMs <= 30 ? 'var(--amber)' : 'var(--red)';
  const refusedSub = refusal != null ? 'refused — ' + escapeHTML(String(refusal)) : '';
  const PTTV_WHY = {
    'no-excess-variance': 'not resolvable — the pulse carries no excess variance over the ECG',
    'same-kind': 'not applicable — the two signals are of one kind, and a transit time needs a pulse and an ECG',
    'kind-not-stated': 'not resolvable — the kind of one signal is not known'
  };
  const discTiles =
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-top:10px">' +
    _cmpTile(
      'Δ rMSSD',
      refusal != null ? '—' : (dc.dRMSSD > 0 ? '+' : '') + dc.dRMSSD,
      'ms',
      refusal != null ? refusedSub : (dc.dRMSSDSign === 'pulse-minus-ecg' ? 'PRV − HRV over ' : 'reference − loaded over ') + (dc.dRMSSDBeats != null ? dc.dRMSSDBeats + ' ' : '') + 'matched beats',
      'var(--text)'
    ) +
    _cmpTile('rMSSD ratio', refusal != null || dc.rmssdRatio == null ? '—' : dc.rmssdRatio, '×', refusal != null ? refusedSub : 'ref ÷ primary', 'var(--text)') +
    _cmpTile(
      'Transit-time variability',
      refusal != null || dc.pttvMs == null ? '—' : dc.pttvMs,
      'ms',
      refusal != null ? refusedSub : dc.pttvMs == null ? PTTV_WHY[dc.pttvReason] || 'not resolvable' : '√(PRV²−HRV²) · from PRV and HRV, no measure of blood pressure',
      refusal != null ? 'var(--text3)' : pttvCol
    ) +
    '</div>';

  card.innerHTML =
    '<div style="background:var(--surface);border:1px solid rgba(255,255,255,.06);border-radius:16px;padding:16px 18px 18px;overflow-x:auto">' +
    /* ∅ TWO FIGURES OPENED THIS CARD WITH NO DISC (BD-1, board finding 314). The beat count and
       the match rate are counted quantities, so the tier is `measured`, stated here through the
       shared engine as every tile below it does. §🎫: an unbadged number is a bug of wrong-unit
       severity, and this line is the first number a reader of the card meets. */
    '<div style="font-size:12px;color:var(--text2);margin-bottom:12px;line-height:1.5">' +
    tierBadge('measured', 'Counted beats: the pairs the matcher resolved between the two streams, and that count over the beats it read. A count, not a model.') +
    ' <b>' +
    res.matched.toLocaleString() +
    '</b> ' +
    // CS-4 — by order every beat has a pair, so a rate of 100 % there examines nothing
    (res.haveAbs ? 'beats matched (' + res.matchRatePct + '% of the ' + res.beatsCompared.toLocaleString() + ' beats of the shorter file)' : 'beats paired') +
    ' · ' +
    clk +
    '.</div>' +
    tbl +
    '<div style="font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--text3);margin:18px 0 2px">Beat-level agreement</div>' +
    agTiles +
    '<div style="font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--text3);margin:18px 0 2px">PRV ↔ HRV discrepancy</div>' +
    discTiles +
    '<div style="font-size:12px;color:var(--text2);margin-top:12px;line-height:1.55">' +
    dc.note +
    ' No sensor for blood pressure is in this comparison, so no number here is a measure of it.' +
    '</div>' +
    '</div>';
}

// T5: derive a recording anchor from the FILENAME when the RR content has no
// timestamp (Clock Contract anchor priority: 14-digit / YYYYMMDD[_-]HHMMSS in the
// name → floating wall-clock ms via Date.UTC). Polar exports embed it, e.g.
// "Polar_H10_..._20260607_222133_RR.txt".
/* §2.7 + ONE PARSER — the filename anchor goes through `DexClock.fileStamp`. That function scans the
   MAXIMAL digit runs from the RIGHT, so a 14-digit device id cannot win over the session stamp, and it
   validates each candidate through `parseTimestamp`'s 14-digit branch, where `_ckMk` round-trips the
   calendar.

   The local slice guard this replaces bounded RANGES only (`d >= 1 && d <= 31`), which is the defect
   §2.7 names: `…_20260230_222133_…` passed it and `Date.UTC` rolled the anchor onto 2026-03-02.
   `_pdT0FromName` is the ANCHOR, not a label — `t0Ms` dates the export filename, orders the
   cross-night block and places the Integrator swimlane — so a rolled day moved a whole night, with
   nothing flagged. `dex-ingest.js` and `cpapdex-app.js` each fixed their own copy of this; PulseDex
   carries no `dex-ingest.js`, and it does carry `clock.js` (pulsedex-dsp.js aliases `DexClock` at
   module evaluation), so delegating here is single-sourcing, not the undefined case of §👥.3. */
function _pdT0FromName(name) {
  if (!name) return null;
  const st = DexClock.fileStamp(name);
  return st == null ? null : st.tMs; // floating wall-clock ms — getUTC* on read
}

function parseWelltoryCSV(txt) {
  txt = txt.replace(/^\uFEFF/, ''); // strip UTF-8 BOM (our own exports carry one; Welltory app files may too)
  const lines = txt.split(/\r?\n/).filter((l) => l.trim());
  // A refusal carries a `reason` and no rows. Every reader keys on `rows`, and the date column is
  // the one field each of them needs: `findWTRow` and the overview both date a row by it.
  if (lines.length < 2) return { header: [], rows: [], reason: 'it holds no header with a row under it' };
  const header = lines[0].split(',');
  if (!header.includes('Date') && !header.includes('Time')) return { header: [], rows: [], reason: 'its header has no Date or Time column, so it is not a Welltory export' };
  const rows = lines.slice(1).map((l) => l.split(','));
  return { header, rows, reason: null };
}

function findWTRow(dateStr) {
  if (!welltoryData || !welltoryData.rows.length) return null;
  const match = welltoryData.rows.find((r) => (r[0] || '').slice(0, 10) === dateStr);
  /* ∅ — NO ROW FOR THIS DATE IS NULL, NEVER ANOTHER DAY'S ROW. The fallback returned
     `welltoryData.rows[0]`, so a recording with no same-day reference was drawn beside the FIRST
     row of the log, under a caption reading "same day". Nothing distinguished it from a match. */
  return match || null;
}

// ─── ACTIONS ──────────────────────────────────────────────────────────────────
/* An export during a load would hold a part of the recordings, so it waits. */
function _whenReady(run) {
  return () => {
    if (_loads.some((j) => !j.asks)) showErr(LOAD_WAIT);
    else run();
  };
}
document.getElementById('calcBtn').addEventListener('click', calculate);
document.getElementById('btnClear').addEventListener('click', resetAll);
document.getElementById('btnCSV').addEventListener('click', _whenReady(exportCSV));
document.getElementById('btnJSON').addEventListener('click', _whenReady(exportJSON));
(function () {
  var _b = document.getElementById('btnSumCSV');
  if (_b) _b.addEventListener('click', _whenReady(exportSummaryCSV));
})();
// EXPORT-PATH-UNREACHABLE §4: exportGanglior() (the ganglior.node-export builder, shared with
// pdBuildNodeExport so the app / Unifier / OverDex emit byte-identical envelopes) was reachable from
// no control at all. ⬇ JSON is NOT a substitute: on the ≤1-recording branch — the single-night case,
// i.e. the common one — it serialises `lastResult` verbatim, with no schema and no ganglior_events,
// so the Integrator loaded it as 0 events and told the user to press a button that did not exist.
(function () {
  var _g = document.getElementById('btnGanglior');
  if (_g) _g.addEventListener('click', _whenReady(exportGanglior));
})();

// ── Synthetic patient generator (shared coherence engine · dex-patient-gen.js) ──
// Renders N consecutive nights for one patient as Polar RR streams → multi-day.
function genSyntheticPatient() {
  if (!window.DexPatientGen || !window.SYNTH) {
    return;
  }
  var r = DexPatientGen.fromControls('genScenario', 'genDays');
  if (!r) return;
  try {
    showChip(DexPatientGen.chip(r));
  } catch (_) {}
  var files = r.tls.map(function (tl) {
    return new File([PD_SYNTH_HEADER + '\n' + SYNTH.renderRR(tl)], 'RR_synthetic_' + r.profile + '_' + tl.cfg.date + '.txt', { type: 'text/plain' });
  });
  loadRawFiles(files);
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

// restore saved profile (manual entries persist across reloads)
loadProfile();

/* THE MODE CONTROL COMPUTES THE RECORD ON THE SCREEN, FROM ALL OF ITS INPUT. It called `calculate()`
   after the drop had cleared the filename and the seam sidecar, so a record refused as `clock-seam`
   came back with an rMSSD, a record dated by its filename came back undated as a second recording,
   and a drop of several files computed the LAST file and moved the view to it. Text that the reader
   typed after the last calculation is new input, and it is still computed as such. */
function recalculateActive() {
  const el = document.getElementById('rawPaste');
  const src = activeKey != null && el.value === _rawSeen ? _recInputs.get(activeKey) : null;
  if (!src) return calculate();
  el.value = src.raw;
  _curFname = src.fname;
  _curSeamsText = src.seamsText;
  _curFileParts = src.fileParts;
  _curKey = activeKey;
  try {
    return calculate();
  } finally {
    _curFname = null;
    _curSeamsText = null;
    _curFileParts = null;
    _curKey = null;
  }
}

/** Compute the text in the input box and show it, in one go. Returns the refusal sentence, or null when it computed. */
function calculate() {
  const run = calcSteps(false);
  let part = run.next();
  for (; !part.done; part = run.next()) if (part.value[2]) progress(part.value[2], part.value[1]);
  if (part.value.why) return part.value.why;
  progress(100, 'Done');
  setTimeout(() => {
    document.getElementById('prog').classList.remove('show');
    document.getElementById('proc').textContent = '';
  }, 700);
  return null;
}
/** The same calculation in parts. Each `yield` gives [step of the load, what runs, percent of the bar], and the
    last value is { why } for a refusal or { key } for a stored recording. With `quiet` the recording is stored
    and the page keeps the one that it shows. Between the first part and the last one nothing changes on the
    page, so a calculation that stops half way leaves nothing. */
function* calcSteps(quiet) {
  if (!quiet) clearAlerts();
  const raw = document.getElementById('rawPaste').value;
  _rawSeen = raw;
  const parsed = parseRRInput(raw, _curSeamsText != null ? { seamsText: _curSeamsText } : undefined);
  if (parsed.usable === false || !parsed.vals || parsed.vals.length < 10) {
    const why = parsed.reason || 'Need at least 10 RR values (ms).';
    // an empty / all-zero device onboard stream → point at the raw-waveform node
    const deviceEmpty = parsed.nRaw === 0 || (parsed.nUsable === 0 && parsed.nRaw > 0);
    const msg = why + (deviceEmpty ? ' — analyze the raw optical waveform in PpgDex (`*_PPG.txt`) instead of the device onboard stream.' : '');
    showErr(msg);
    return { why: msg };
  }
  // T5: RR content had no timestamp → try the filename so PulseDex can still be
  // placed on the shared clock and fused (was silently dropped as dateUnknown).
  let _t0Source = parsed.t0Ms != null ? 'content' : null;
  if (parsed.t0Ms == null) {
    const fnT0 = _pdT0FromName(_curFname);
    if (fnT0 != null) {
      parsed.t0Ms = fnT0;
      _t0Source = 'filename';
    } else {
      _t0Source = 'none';
      console.warn('PulseDex: no timestamp in RR content or filename — recording stays undated (excluded from fusion).');
    }
  }

  yield [2, 'the beats are checked', 15];
  const clean = artifactClean(parsed.vals);
  const a = clean.clean;
  /* PZ-1 — the parser lists each kept index with a removed member just before it. The pair across
     it is a seam, so the successive-difference metrics below skip it, as the export road does. */
  const _brk = _pdBreakMask(a.length, parsed.removedBefore);
  /* PLB-1 (253 O1) — the values the CLEANER wrote, so the pair census of this road counts a pair
     over a manufactured value exactly as the export road does. */
  const _made = _pdMadeMask(parsed.vals, clean);
  /* MSX-32 — the beats of a refused run leave the variability family, by the body the export road uses.
     `_hv` is `a` itself on a record with no refused run. `_cut` marks the cuts only where one exists. */
  const _runEx = pdExcludeRuns(a, _brk, clean.refusedRuns);
  const _hv = _runEx.vals,
    _hb = _runEx.brk,
    _cut = _runEx.keep ? _hb : null;
  const _pairs = _pdPairs(_hv, _hb, _made && _runEx.keep ? Uint8Array.from(_runEx.keep, (i) => _made[i]) : _made);
  /* The successive-difference metrics also skip each difference beside a premature beat, as the
     export road does (`pdPrematureBreak` in pulsedex-dsp.js). `_hbD` indexes `_hv`, as `_hb` does. */
  const _brkP = pdPrematureBreak(_brk, parsed.vals),
    _hbD = pdExcludeRuns(a, _brkP, clean.refusedRuns).brk;
  const N = a.length;
  if (N < 10) {
    const msg = 'Fewer than 10 usable RR values found.';
    showErr(msg);
    return { why: msg };
  }

  // ── timing & coverage ──
  /* §∅ — an RR stream with no stamp column has no envelope, so it has no coverage. `pulsedex-dsp.js`
     `pdComputeResult` already publishes null for this input and its comment states the rule; this
     road kept the old 100, which is the worst in-band default because a full bar looks healthy. A
     zero span is the same absence: it is not a measured envelope either. */
  const times = beatTimes(a, parsed.tsMs);
  const durSec = times[N - 1] || (N * mean(a)) / 1000;
  /* ∅ the beats this road could not place on the clock, counted over EVERY stamp and not the two
     ends. One absent member inside the column leaves the envelope measurable, so `coverage` below
     keeps its two-end guard; the count is what tells a reader the axis is not whole. `pulsedex-dsp.js`
     publishes the same two keys, so a reader who compares the two roads reads one number twice. */
  let _nUntimedStamps = null;
  if (parsed.tsMs && parsed.tsMs.length >= N) {
    _nUntimedStamps = 0;
    for (let i = 0; i < N; i++) if (!isFinite(parsed.tsMs[i])) _nUntimedStamps++;
  }
  let coverage = null;
  if (parsed.tsMs && isFinite(parsed.tsMs[0]) && isFinite(parsed.tsMs[N - 1])) {
    const wall = (parsed.tsMs[N - 1] - parsed.tsMs[0]) / 1000;
    let rrSum = 0;
    for (let i = 0; i < N; i++) rrSum += a[i] / 1000;
    coverage = wall > 0 ? +Math.min(100, (rrSum / wall) * 100).toFixed(1) : null;
  }

  // ── classify (auto) + manual override ──
  const ov = document.getElementById('modeOverride').value;
  const cls = classifyRecording(a, parsed.t0Ms, durSec);
  const mode = ov && ov !== 'auto' ? ov : cls.mode;
  const overridden = !!(ov && ov !== 'auto' && ov !== cls.mode);
  const longRec = mode === 'overnight' || mode === 'continuous';

  yield [3, 'the numbers of the recording', 35];

  /* The seams the box recorded at ARRIVAL, placed on this record's beat axis (§4). TWO consumers
     read one verdict. A 5-min window spanning a seam refuses and publishes its reason instead of
     metrics over two stretches of signal, which `windowAnalysis` already does for a detected seam and
     this hands it the recorded ones under the same shape. The WHOLE-RECORD figures refuse as well,
     because a record carrying a seam is not one continuous stretch of signal (owner ruling
     2026-09-17). `pulsedex-dsp.js` reads this same `refuses` field into its own `clockSeam`, so the
     two roads of this node refuse together instead of disagreeing on one recording.
     The verdict's `windowScan` is the scan it started from when nothing was placed, so a stream
     with no sidecar keeps today's numbers byte-for-byte. */
  /* 142 F1 — the same tripwire and the same refusal as the export road, from the same two helpers.
     A record whose intervals are all one value refuses the variability family under `zero-variance`,
     and the run-length tally travels whether or not it refused. */
  const _pdFlat = _pdFlatRunStats(a);
  const _drop = pdDropVerdict(a, parsed.tsMs, parsed, { runRefuses: _runEx.refuses, zeroVariance: _pdZeroVariance(_hv) });
  const _pdZeroVar = _drop.zeroVariance === true;
  const _pdSeam = _drop.seam;
  /* Tern batch 57 B1 and batch 69 A1 — the SAME refusal `pulsedex-dsp.js` makes, from the SAME
     body, not re-derived here. This road ran the sidecar reader ALONE: no distribution scan and
     no two-clock cross-check, so a step or a hole the export road refused published whole-record
     variability here. `pdDropVerdict` owns all three instruments and both roads call it. */
  const _ectopicRun = _drop.ectopicRun;
  const _pdRefuses = _drop.refuses;
  // The successive-difference family also refuses alone, when the rhythm is too irregular.
  const _diff = pdDiffCensus(_hv.length, _hb, _hbD),
    _pdNoDiff = _pdRefuses || !!_diff.reason;

  // ── whole-record metrics ──
  const meanRR = mean(a),
    sdnn = _pdRefuses ? null : std(_hv),
    rm = _pdNoDiff ? null : rmssd(_hv, _hbD),
    pn = _pdNoDiff ? null : pnn50(_hv, _hbD),
    nn50 = _diff.reason ? null : nn50c(_hv, _hbD);
  const hr = +(60000 / meanRR).toFixed(1),
    cv = sdnn == null ? null : +((sdnn / meanRR) * 100).toFixed(2);
  /* Tern #24191 — the range and AMo50 of the whole record describe its spread, so they refuse with it.
     The mode stays beside the mean: each says where the beats sit, not how far they spread. */
  const mo = modeV(a),
    mx = _pdRefuses ? null : +mxdmn(a).toFixed(1),
    amo = _pdRefuses ? null : +amo50(a, mo).toFixed(1);

  // ── windowed (long recordings) ──
  let win = null,
    sdann = null,
    sdnnIdx = null,
    repSeg = _hv,
    repTMin = null,
    winSpec = null;
  const winSpectra = [];
  // The two causes that refuse a figure drawn from ALL windows. An `ectopic-run` keeps the windows it left.
  const _pdDiscont = _drop.discontinuous === true,
    _pdNoMedian = _pdZeroVar || _pdDiscont;
  let rmssdWindows = null,
    dispRm = rm,
    dispSd = sdnn,
    dispHr = hr,
    dispPn = pn,
    dispMeanRR = meanRR;
  if (longRec) {
    yield [3, 'windows of 5 minutes', 50];
    /* The REAL distribution scan, merged with the placed sidecar rows. This passed `null` as the
       scan, so `windowVerdict` had no distribution to judge a window against and every window
       over a detected seam was kept (Tern batch 69 A1). */
    // 169 F1 — `flags` lets each window row publish the share the cleaner replaced inside it.
    win = windowAnalysis(a, times, 300, { scan: _drop.windowScan, t0Ms: parsed.t0Ms, runs: clean.refusedRuns, flags: clean.flags, brk: _brk, brkD: _brkP });
    if (win.wins.length >= 3) {
      const _wm = pdWindowMedians(win.wins),
        sdA = win.wins.map((w) => w.sdnn),
        hrA = win.wins.map((w) => w.hr),
        rrA = win.wins.map((w) => w.meanRR);
      // 142 F1 — a flat record has no window a median could repair, so the medians refuse with it.
      /* 179 S3 — A DISCONTINUOUS RECORD REFUSES THE WINDOW MEDIANS TOO. The composite road below
         says a seam carries into `dispRm` and `dispSd`, because `windowAnalysis` drops the windows the
         seam falls in. It does not. A 3 h record with one backward 180 s step drops ONE window of 36
         and leaves 35, so the median came back a number and the record published `lnRMSSD 1.723`,
         `stress 94`, `hrv 0` and `focus 39` beside an `rmssd` refused as `clock-seam` (measured
         2026-12-04). The owner's ruling of 2026-09-17 is that a DISCONTINUITY refuses and that reduced
         COVERAGE annotates, and a record in two stretches is the first case. An `ectopic-run` is the
         second: PU-4 keeps the median over the windows the run did not touch, so the test names the two
         discontinuity reasons and nothing else. The cross-night trend reads `dispRm`, `dispSd` and
         `lnrmssd` directly, so the refusal reaches the baseline through these three nulls. */
      /* The representative window is a PICK over the window population, never a published figure,
         so it reads the median even where the record refuses to publish one. A null here made
         the distance to `dispRm` pick the window nearest 0 ms instead. */
      const _rmMedian = _wm.rmssd;
      rmssdWindows = _pdNoMedian ? null : { read: _wm.read, of: _wm.of };
      dispRm = _pdNoMedian ? null : _rmMedian;
      dispSd = _pdNoMedian ? null : _wm.sdnn;
      dispHr = +medianOf(hrA).toFixed(1);
      dispPn = _pdNoMedian ? null : _wm.pnn;
      dispMeanRR = +medianOf(rrA).toFixed(1);
      // Both read the same windows as the medians above, so they refuse with them (Tern #24191).
      sdann = _pdNoMedian ? null : +std(rrA).toFixed(2); // SD of 5-min mean-RR (long-recording index)
      sdnnIdx = _pdNoMedian ? null : +mean(sdA).toFixed(2); // mean of 5-min SDNNs (long-recording index)
      const bi = _wm.pick; // representative window = rmssd closest to night median
      repSeg = win.segs[bi];
      repTMin = win.wins[bi].tMin;
      // robust spectrum = MEDIAN of per-window Lomb–Scargle (detrended), not one window
      yield [3, 'the spectrum of each window', 60];
      const sh = [],
        sl = [],
        sv = [],
        srr = [],
        ss = [],
        slh = [];
      /* 179 S2 — ONE POPULATION FOR THE BANDS AND FOR THE RATIO. This loop used to push every
         window's bands and only the windows that produced a ratio. So 12 flat windows of 20 held
         the band medians at 0 while `lfhf` summarised the other 8, and the night published
         `tp 0`, `hf 0` beside `lfhf 75.556`. A window whose spectrum refused now carries `null`
         bands and no ratio, so one test governs both, and `specWindows` publishes how many
         windows the medians summarise. */
      for (const [i, seg] of win.segs.entries()) {
        if (i % 8 === 7) yield [3, 'the spectrum of window ' + (i + 1) + ' of ' + win.segs.length];
        const w = lombScargle(seg, 256);
        winSpectra.push(pdWindowSpectrum(win.wins[i].tMin, w));
        if (!(w.lfhf != null && isFinite(w.lfhf))) continue; // the admission test for BOTH the bands and the ratio
        sh.push(w.hf);
        sl.push(w.lf);
        sv.push(w.vlf);
        slh.push(w.lfhf); // §5.2 — per-segment RATIO
        if (w.spanSec != null) ss.push(w.spanSec); // 198 S3 — the span this window's own bands were drawn over
        if (w.respRate != null && w.respRate > 0) srr.push(w.respRate); // ∅ N1-34: a window with no HF peak carries null, and null is not a rate
      }
      /* TOTAL POWER IS THE SUM OF THE BANDS IT RENDERS (DEEP-AUDIT-III §5.1). This took a FOURTH
         independent median — `median(tp_i)` — which does not equal `median(vlf_i)+median(lf_i)+
         median(hf_i)`, so the surfaced "Total Power" contradicted the three numbers printed beside
         it and the HF/LF fraction bars drawn from them: measured +2.8 % to +17.5 % on real overnight
         RR. DEEP-AUDIT-2026-07-14 §3 fixed exactly this — but its EXECUTED header claims "BOTH
         PulseDex spectral paths" and the two paths it names are both inside pulsedex-dsp.js; the app
         that RENDERS the number was never touched. This is the DSP's line (pulsedex-dsp.js:1237),
         mirrored, so the identity holds on the surface a user actually reads. */
      const _wh = sh.length ? _pdBandMs2(medianOf(sh)) : null,
        _wl = sh.length ? _pdBandMs2(medianOf(sl)) : null,
        _wv = sh.length ? _pdBandMs2(medianOf(sv)) : null;
      /* §5.2 — LF/HF IS A PER-SEGMENT QUANTITY, so a night is the MEDIAN OF THE RATIOS, never the
         ratio of the band medians. The Task Force defines LF/HF within one stationary ~5-min spectrum;
         aggregating a night therefore means summarising per-segment ratios, and by Jensen a
         ratio-of-medians differs from a median-of-ratios whenever the per-epoch distribution is skewed
         — which it is on every overnight (measured 4.7 %–18.7 % apart across 13 real nights). It is
         also right-skewed, so the median of the ratios is the appropriate summary.
         ECGDex (`median(epochs.map(e => e.lfhf))`) and PpgDex (`median(lhA)`) already do this; PulseDex
         was the 1-of-3 outlier, and the Integrator read all three into ONE `hrvConsensus.lfhf` spread —
         publishing a purely DEFINITIONAL gap as sensor disagreement on identical beat truth. */
      winSpec = {
        hf: _wh,
        lf: _wl,
        vlf: _wv,
        tp: sh.length && _wv != null && _wl != null && _wh != null ? _wv + _wl + _wh : null,
        lfhf: slh.length ? +medianOf(slh).toFixed(3) : null,
        respRate: srr.length ? +medianOf(srr).toFixed(1) : null,
        windows: sh.length,
        spanSec: ss.length ? +medianOf(ss).toFixed(1) : null,
        segs: win.segs.length
      }; // ∅ N1-34: no window produced a rate, which is not a rate of 0
    }
  }

  // ── spectrum via Lomb–Scargle (the single source of truth — a real, detrended PSD,
  //    not the rmssd² heuristic). Long recs use the MEDIAN of per-window spectra;
  //    short recs use the whole segment. Whole-night variance kept as VLF/ULF context. ──
  const ls = lombScargle(longRec ? repSeg : _hv);
  /* 198 S2 — the spectrum refuses with the time-domain family, on this road too. It is drawn from
     the intervals that family refused, so publishing a band beside a named refusal says the node
     measured something it did not. */
  /* MSX-32 — a cut series has no whole-record spectrum, because `lombScargle` sums the intervals into its
     time axis. The window road keeps its spectrum. The export road carries the same two lines. */
  const _specRefuses = _pdRefuses || (!!_runEx.keep && !winSpec);
  const _specReason = _pdRefuses ? _drop.reason : _specRefuses ? 'ectopic-run' : null;
  const sp = _specRefuses
    ? { tp: null, hf: null, lf: null, vlf: null, windows: null, basis: null, spanSec: null }
    : winSpec
      ? { tp: winSpec.tp, hf: winSpec.hf, lf: winSpec.lf, vlf: winSpec.vlf, windows: winSpec.windows, basis: 'window-median', spanSec: winSpec.spanSec }
      : { tp: ls.tp, hf: ls.hf, lf: ls.lf, vlf: ls.vlf, windows: ls.tp == null ? 0 : 1, basis: 'whole-record', spanSec: ls.spanSec };
  const ans = ansBalance(sp.hf, sp.lf);
  /* The breathing rate and the four `ls*` bands come from the spectrum, so they refuse with it: over a
     discontinuity always, and over an `ectopic-run` only when no window carries them (Tern #24191). */
  const _lsRefused = _pdNoMedian || (_specRefuses && !winSpec);
  const respRate = _lsRefused ? null : winSpec ? winSpec.respRate : ls.respRate;
  // The crude whole-night variance split (rmssd²-proxy) that fed the "VLF (night)"/"Total Pwr (night)"
  // display rows was REMOVED 2026-06-30 (DEEP-AUDIT-FIXES §1); Lomb–Scargle (ls) is the only PSD source.
  const cMeanRR = longRec ? dispMeanRR : meanRR;

  // ── composites — built from representative values so long recs aren't skewed ──
  const cSd = longRec ? dispSd : sdnn,
    cRm = longRec ? dispRm : rm,
    cPn = longRec ? dispPn : pn,
    cHr = longRec ? dispHr : hr;
  // representative geometric values for the comparable export line + the (short-term) Baevsky SI
  const gSeg = longRec ? repSeg : _hv;
  // One published window is one stretch, so its SI stays. With no window, `gSeg` IS the refused record.
  const _repIsWindow = !!(longRec && win && win.wins.length >= 3);
  const _rep = pdRepVerdict(gSeg, _repIsWindow, _drop, _runEx.keep);
  const _geoRefused = _rep.geoRefused;
  const cMo = modeV(gSeg),
    cMx = _geoRefused ? null : +mxdmn(gSeg).toFixed(1),
    cAmo = _geoRefused ? null : +amo50(gSeg, cMo).toFixed(1);
  const cCv = cSd == null ? null : +((cSd / cMeanRR) * 100).toFixed(2);
  const expSd1 = cRm == null ? null : +sd1(cRm).toFixed(2),
    expSd2 = cSd == null || cRm == null ? null : +sd2(cSd, cRm).toFixed(2);
  /* The composites refuse on the SAME refusal, mirroring `pulsedex-dsp.js`. `cRm`/`cSd` are null
     exactly when the variability metrics refused: on a long recording they hold the surviving window
     medians and survive a seam, and on a short one they ARE the refused whole-record pair. Feeding a
     null into the estimator fabricates rather than failing — `cohEst` returns NaN. The composite is null and `hrvReason` below names why. */
  const _hrvRefused = cRm == null || cSd == null;
  /* A9 (Tern batch 69) — A CONSTANT TRAIN READS THE ENDPOINT OF THE SCORE SCALE. A series with no
     dispersion answers `cSd` 0 and `cRm` 0, which is a MEASURED zero and not an absence. `cohEst`
     then returns the end of its own range, 0. That describes the scale's endpoint rather than the
     heart. The score refuses under its own name, and
     `scoreReason` carries it to the banner. The variability rows above KEEP the measured zero, which
     is a real answer about a real series (§∅: a measured zero keeps its grade). */
  const _constantTrain = !_hrvRefused && (cSd === 0 || cRm === 0);
  const _scoreRefused = _hrvRefused || _constantTrain;
  const coh = _scoreRefused ? null : cohEst(cRm, cSd);
  const satP = ans.psns >= 100; // ceiling-saturation flag
  const sd1v = rm == null ? null : +sd1(rm).toFixed(2),
    sd2v = sdnn == null || rm == null ? null : +sd2(sdnn, rm).toFixed(2);
  /* 🔴 §∅ (ABSENCE-SURVEY row `bb5bdd974405`) — THE RATIO NEEDS A DENOMINATOR THIS ROAD CAN PUBLISH.
     The null arm of `sd1sd2` landed and the zero arm did not: the line read `sd1v / (sd2v || 1)`,
     which substitutes 1 ms for an SD2 the reader sees as `0.00`, and publishes `sd1v` itself as a
     short-versus-long balance figure. `sd2v` prints two decimals, so the bound is half of that last
     place, exactly as `ppgdex-dsp.js`'s `PPG_SD2_MIN_MS` reads half of its own one decimal. The
     substituted 1 ms was never a measurement. Measured over the real producers in
     `pulsedex-dsp.js`: 20001 beats alternating by 1 ms answer `sd2v` `0.00` and published the ratio
     0.71, and 8001 beats alternating by 0.5 ms published 0.35, which the overview grades "good". */
  const PX_SD2_MIN_MS = 0.005;
  /* `lnR` refuses a non-positive or absent rMSSD (pulsedex-dsp.js), so read the refusal before the
     rounding: `null.toFixed` throws. The DSP road carries the same two lines. */
  const _lnRm = lnR(cRm);
  const lnrm = _lnRm == null ? null : +_lnRm.toFixed(3);
  const lnrmReason = lnRReason(cRm, rm) ?? (cRm == null && !_pdRefuses ? _diff.reason : null);
  // 198 S2 — and the ratio with them.
  const lfhfv = _specRefuses ? null : winSpec ? winSpec.lfhf : ls.lfhf;
  /* ∅ N1-35: `nu` answers null over a zero denominator, and `.toFixed` on null throws, so the
     denominator is read ONCE here and the pair refuses together. `hf + lf === 0` says neither band
     carried power, so neither band has a normalized share — the render row prints an em-dash. */
  const _nuDen = sp.hf + sp.lf;
  const hfnu = _nuDen > 0 ? +nu(sp.hf, _nuDen).toFixed(1) : null,
    lfnu = _nuDen > 0 ? +nu(sp.lf, _nuDen).toFixed(1) : null;
  const ell = sd1v == null || sd2v == null ? null : +(Math.PI * sd1v * sd2v).toFixed(1);
  /* `.toFixed()` on an uncomputable index would throw, so each of these three now null-guards at the
     call site (DA-V §2.6 F16). Absence propagates as null all the way to the render row, which prints
     an em-dash — the value never becomes a number anywhere along the way. */
  const _r1 = (v, d) => (v == null || !isFinite(v) ? null : +v.toFixed(d));
  const si = _r1(siCalc(cAmo, cMo, cMx), 1); // SI is a short-term index → representative window
  const _pp = typeof pxProfile === 'function' ? pxProfile() : {};
  /* §∅ — AN UNENTERED AGE IS NULL, AND TANAKA REFUSES. `|| 40` handed every reader who entered
     nothing a 40-year-old's HRmax, and that figure then set `hrmaxEff` and the whole VO₂ road.
     An entered HRmax still wins below, so only the ESTIMATE goes away with the age. */
  const age = _pp.age == null || !isFinite(_pp.age) ? null : +_pp.age;
  const tanaka = age == null ? null : Math.round(208 - 0.7 * age);
  const hrmaxIn = _pp.hrmax || 0;
  const rhrIn = _pp.rhr || 0;
  // Awake resting HR for VO₂: overnight HR is SLEEPING HR (~8 bpm below awake) —
  // use nocturnal floor (p5 of window HRs) + 8 (OxyDex method). Short awake readings = measured.
  let hrFloor = null,
    autoRHR = Math.round(cHr);
  if (longRec && win && win.wins.length >= 3) {
    const hrs = win.wins.map((w) => w.hr).sort((x, y) => x - y);
    hrFloor = Math.round(hrs[Math.floor(hrs.length * 0.05)]); // nocturnal HR floor (p5)
    autoRHR = hrFloor + 8; // awake resting HR ≈ floor + 8
  }
  const rhrEff = rhrIn > 0 ? rhrIn : autoRHR;
  // Guard implausible HRmax: a true max must clear rest by a wide margin and sit in range.
  const hrmaxValid = hrmaxIn > 0 && hrmaxIn >= 140 && hrmaxIn > rhrEff + 45;
  const hrmaxEff = hrmaxValid ? Math.round(hrmaxIn) : tanaka;
  const hrmaxRejected = hrmaxIn > 0 && !hrmaxValid;
  const vo2gt = _pp.vo2gt > 0 ? +Number(_pp.vo2gt).toFixed(1) : null;
  /* §∅ — absent ≠ sea level. `|| 0` published a coast night for an empty profile, and the
altitude factor then sat at 1 without saying whether a height was entered at all. */
  /* ∅ + ONE ROAD — `altitudeVO2` publishes the null factor, applies a neutral 1 to the math, and
     refuses the VO₂ base with no HRmax. It also DECIDES the rounding order, which this road and the
     re-render used to decide separately (see `pulsedex-dsp.js altitudeVO2`). */
  const alt = altitudeVO2(_pp.elev, rhrEff, hrmaxEff);
  const elev = alt.elev;
  const altFactor = alt.altFactor; // already rounded to the published three decimals
  const vo2b = alt.vo2base;
  const vo2a = lnrm == null || vo2b == null ? null : +vo2Adj(vo2b, lnrm).toFixed(1);
  const absV = _r1(absIdx(ans.psns, ans.sns), 3);
  // PNS Efficiency = rMSSD/(SDNN·pNN50-fraction) — divide by the pNN50 FRACTION (cPn/100),
  // matching HRVDex's reference formula (hrvdex-dsp.js d_pns_eff). Omitting the /100 rendered
  // values 100× too small (0.0140 vs HRVDex's 1.3955 on identical RR truth). Guard mirrors
  // HRVDex: null below pNN50<1% (denominator collapse) or non-positive SDNN.
  const pnse = cPn >= 1 && cSd > 0 ? +(cRm / (cSd * (cPn / 100))).toFixed(4) : null;
  const otr = ans.psns && cPn ? +((ans.sns / ans.psns) * (100 / cPn)).toFixed(2) : null;
  const rsa = sp.hf == null || !(cMeanRR > 0) ? null : +(sp.hf / (cMeanRR / 1000) ** 2).toFixed(2); // §∅ — a refused HF or mean interval gives no proxy, never 0

  yield [3, 'the longer calculations', 70];
  /* A3 (Tern batch 69) — THE REFUSAL COVERS EVERY FIGURE OVER THE REFUSED SERIES. The whole-record
     variability trio already refuses on `_pdRefuses`, and these five families read the SAME series:
     the fragmentation indices, the two PRSA capacities and the triangular index integrate over `a`,
     end to end. DFA and sample entropy read `repSeg`, which is a PUBLISHED 5-min window whenever the
     window pass adopted one — a window the pass refused is not among them — so those two SURVIVE a
     refused record and refuse only when `repSeg` IS the whole record. That is the owner's
     2026-09-17 split: a per-window figure over an unrefused window stays. `researchReason` carries
     the name to the banner, which lists the rows that survived. */
  /* MSX-32 — DFA and sample entropy read the ORDER of the beats, so a cut series refuses them too. */
  const _repRefused = _rep.refused;
  const _repReason = _rep.reason;
  /* `_dfa1Basis` is the out-object `dfaAlpha1` fills (142 F3). It carries the beat count, the number
     of box widths that gave a point, the four-box rule, and a reason when the answer is null. A page
     that prints an absent alpha can then say WHY it is absent. A refused representative window never
     calls `dfaAlpha1`, so the basis borrows the RECORD's own reason rather than minting a token no
     surface explains. The A3 banner above already names that reason. */
  const _dfa1Basis = _repRefused ? { reason: _repReason } : {};
  const dfa1 = _repRefused ? null : dfaAlpha1(repSeg, _dfa1Basis); // on representative window (caps cost)
  /* MET-8b — α2 reads the same window under the same refusal, and its basis names its own cause. */
  const _dfa2Basis = _repRefused ? { reason: _repReason } : {};
  const dfa2 = _repRefused ? null : dfaAlpha2(repSeg, _dfa2Basis);
  const sampen = _repRefused ? null : sampEn(repSeg, 2, 0.2 * std(repSeg)); // r scaled to the analyzed window
  const frag = (!_pdRefuses && fragmentation(_hv, _cut)) || { pip: null, ials: null, pss: null, pas: null };
  const dc = _pdRefuses ? null : prsaCapacity(_hv, +1, _cut),
    ac = _pdRefuses ? null : prsaCapacity(_hv, -1, _cut),
    triIdx = _pdRefuses ? null : triangularIndex(_hv);
  const tinnMs = _pdRefuses ? null : tinn(_hv);
  // Span of the beats triIdx was actually computed over — the norm's precondition is about how many
  // intervals went in, so this measures the analysed series, not the file's wall-clock length.
  const triIdxSpanMin = _hv.length ? _hv.reduce((s, v) => s + v, 0) / 60000 : null;
  const triIdxNorm = triIdxNormApplies(triIdxSpanMin);
  const health = Math.max(0, Math.round(100 - clean.pct * 2)); // integrity from artifact load
  /* High-altitude periodic-breathing signature. The index cuts its own 5-min windows from the whole
     series, so one of them can lie across a seam. It refuses with the breathing rate. */
  const pb = longRec && !_lsRefused ? periodicBreathingIndex(a) : null;

  yield [4, 'the pages', 85];
  const _shown = lastResult;
  lastResult = {
    ...(parsed.synthetic === true ? { synthetic: true } : {}),
    t0Ms: parsed.t0Ms,
    offsetMin: parsed.offsetMin,
    datetime: parsed.t0Ms != null ? fmtDateTime(parsed.t0Ms) : null, // null, never now()
    t0Source: _t0Source,
    dateWarning: _t0Source === 'none' ? 'No timestamp in RR content or filename — recording is undated and cannot be fused; supply a start time to anchor it.' : null,
    mode,
    modeLabel: MODE_LABEL[mode] || mode,
    modeWhy: cls.why,
    overridden,
    longRec,
    durMin: +(durSec / 60).toFixed(1),
    coverage,
    // PZ-1 (257 F1) — the coverage counts corrected beats as time; the basis says so.
    coverageBasis: coverage == null ? null : 'beat-sum-with-corrected',
    correctedSec: clean.correctedSec,
    untimedBeats: _nUntimedStamps,
    untimedWindowBeats: win ? win.nUntimed : null,
    artifactPct: clean.pct,
    nArtifact: clean.nArt,
    /* PLB-1 (253 F1) — the long-interval census, which the flagged count cannot see. */
    longBeats: clean.longBeats,
    nReplaced: clean.nReplaced,
    replacedPct: clean.replacedPct,
    /* PZ-1 (220 F1, F3) — the pairs the metrics read and the pairs they skipped. The parser places
       every removal it makes, so the straddle count is measured on this road. */
    pairs: _pairs.pairs,
    pairsStraddling: Array.isArray(parsed.removedBefore) ? _pairs.straddling : null,
    /* PLB-1 (253 O1) — of the READ pairs, the ones carrying a value the cleaner wrote. */
    pairsCorrected: _pairs.corrected,
    nRemoved: _pdRemovedCount(null, parsed.nZeroIn, parsed.nBlocked),
    // 142 F2 — the correction's SPAN, so this road publishes what the export road does.
    repairedSec: clean.repairedSec,
    repairedMaxSec: clean.repairedMaxSec,
    /* B5: the parser's device-blocked count travels to the export. This road parses text, and the
       parser emits finite intervals only, so no boundary drop is measured here (null, §∅). */
    nBlocked: typeof parsed.nBlocked === 'number' && isFinite(parsed.nBlocked) ? parsed.nBlocked : null,
    blockerColumnAbsent: typeof parsed.blockerColumnAbsent === 'boolean' ? parsed.blockerColumnAbsent : null,
    nCellUnread: typeof parsed.nCellUnread === 'number' && isFinite(parsed.nCellUnread) ? parsed.nCellUnread : null,
    /* A4: the window pass on this road refuses a window over a seam, and the result must list it,
       as the export road does. Without the list the trend cannot show where the window was. */
    clockSeamWindows: win && win.seamWins && win.seamWins.length ? win.seamWins : null,
    shortWindows: win && win.shortWins && win.shortWins.length ? win.shortWins : null,
    ectopicRunWindows: win && win.runWins && win.runWins.length ? win.runWins : null,
    health,
    nWindows: win ? win.wins.length : null, // ∅ — null: no window calculation ran. 0: it ran and found no window.
    windows: win ? win.wins : null,
    windowSpectra: winSpectra.length && !_specRefuses ? winSpectra : null,
    sdann,
    sdnnIdx,
    /* THE SEAM CHANNEL for `pdBuildNodeExport`, which publishes it unconditionally — without this the
       drop road's export would read `no-seam-sidecar` on a night whose sidecar this road just read. */
    seamState: _pdSeam.ann,
    /* ∅ the reason NAMED beside the absence — an absent HRV figure a reader cannot explain is only
       half of the refusal, and `pulsedex-dsp.js` publishes the same key. */
    /* ONE refusal, FOUR names, from the one body `pulsedex-dsp.js` reads too — so a reader who
       compares the two roads of this node reads one token, never two verdicts. 142 F1 added the
       fourth, `zero-variance`. */
    hrvReason: _drop.reason,
    // The census of the successive differences, as the export road publishes it.
    diffsKept: _pdRefuses ? null : _diff.kept,
    diffsPremature: _pdRefuses ? null : _diff.premature,
    diffReason: _pdRefuses ? null : _diff.reason,
    /* 142 F1 — the run-length tripwire and the refusal it feeds, in the shape the export road
       publishes. A clean night reads a measured `maxRun` of 1 or 2 and `nRuns` 0. */
    flatRuns: { minRun: _pdFlat.minRun, maxRun: _pdFlat.maxRun, nRuns: _pdFlat.nRuns, beats: _pdFlat.beats, pct: _pdFlat.pct },
    zeroVariance: _pdZeroVar,
    /* THE EVIDENCE BEHIND THAT TOKEN, in the shapes the export road already publishes. Each
       block is keyed on its OWN count, so an absent block is an instrument that measured
       nothing, never a zero it did not measure (∅). */
    clockSeamScan: _drop.summary,
    clockSeams: _drop.cross.seamN > 0 ? { n: _drop.cross.seamN, maxDisagreeMs: Math.round(_drop.cross.seamMaxMs), boundMs: _drop.cross.boundMs } : null,
    clockGaps:
      _drop.cross.gapN > 0
        ? {
            n: _drop.cross.gapN,
            maxMs: Math.round(_drop.cross.gapMaxMs),
            totalMs: Math.round(_drop.cross.gapTotalMs),
            boundMs: _drop.cross.boundMs,
            limitMs: _drop.cross.limitMs,
            refuses: _drop.recordSplit
          }
        : null,
    ectopicRuns: pdEctopicRuns(clean, _runEx, _ectopicRun),
    beatsExcluded: _runEx.excludedBeats, // MSX-32 — 0 is measured
    freqReason: _specReason,
    N,
    meanRR: +meanRR.toFixed(1),
    hr,
    sdnn: _r1(sdnn, 2),
    rmssd: _r1(rm, 2),
    pnn50: _r1(pn, 1),
    nn50,
    dispRm: _r1(dispRm, 2),
    dispSd: _r1(dispSd, 2),
    dispHr: +dispHr.toFixed(1),
    dispPn: _r1(dispPn, 1),
    dispMeanRR: +dispMeanRR.toFixed(1),
    cv,
    mx,
    mode_ms: mo,
    amo50: amo,
    expCv: cCv,
    expMx: cMx,
    expMo: cMo,
    expAmo: cAmo,
    expSd1,
    expSd2,
    tp: sp.tp,
    hf: sp.hf,
    lf: sp.lf,
    vlf: sp.vlf,
    /* 179 S2 — THE POPULATION TRAVELS WITH THE MEDIANS. `specWindows` counts the windows whose
       spectrum produced both bands and a ratio, and `specBasis` names which road drew them.
       A reader of `lfhf` beside `hf` now holds the count the two summarise. */
    specWindows: sp.windows,
    specBasis: sp.basis,
    /* 198 S3 — THE SPAN REACHES THE READER, NOT ONLY THE WINDOW. `lombScargle` returns the
       elapsed time its own bands were drawn over, and the record-level spectrum dropped it. So a
       300 s whole-record road published a VLF band whose slowest grid bin needs 333 s, and the
       number that says so stayed inside the function. The window road publishes the MEDIAN window
       span, which is the span each admitted band median was drawn over. */
    specSpanSec: sp.spanSec,
    coherence: coh,
    sns: ans.sns,
    psns: ans.psns,
    snsBal: ans.snsBal,
    psnsBal: ans.psnsBal,
    satP,
    sd1: sd1v,
    sd2: sd2v,
    sd1sd2: sd1v == null || sd2v == null || sd2v < PX_SD2_MIN_MS ? null : +(sd1v / sd2v).toFixed(3),
    ellArea: ell,
    lnrmssd: lnrm,
    lnrmssdReason: lnrmReason,
    rmssdWindows, // D5 — the windows the night medians read, of all published ones
    lfhf: lfhfv,
    hfnu,
    lfnu,
    si,
    // A refused record keeps the SI of ONE window, and says which one it is.
    ...(_pdRefuses && _rep.survives ? { siBasis: 'representative-window', siWindowTMin: repTMin } : {}),
    vo2base: vo2b,
    vo2adj: vo2a,
    vo2gt,
    hrmaxEff,
    rhrEff,
    autoRHR,
    hrFloor,
    tanaka,
    hrmaxRejected,
    elev,
    altFactor, // `altitudeVO2` rounds the published factor; a second rounding here is how the roads drifted
    pb,
    abs: absV,
    pnse,
    otr,
    rsa,
    lsTP: _lsRefused ? null : ls.tp,
    lsVLF: _lsRefused ? null : ls.vlf,
    lsLF: _lsRefused ? null : ls.lf,
    lsHF: _lsRefused ? null : ls.hf,
    lsLFHF: _lsRefused ? null : ls.lfhf,
    respRate,
    dfa1,
    dfa1Basis: _dfa1Basis,
    dfa1Reason: _dfa1Basis.reason,
    dfa2,
    dfa2Basis: _dfa2Basis,
    dfa2Reason: _dfa2Basis.reason,
    sampen,
    dc,
    ac,
    triIdx,
    tinn: tinnMs,
    /* A3 and A9 — each refusal names itself, and the two are independent: a record can hold a seam
       and a constant stretch at once, so the banner reads both lines. `repSurvives` tells the banner
       which rows stayed, rather than leaving the reader to infer it from an em-dash. */
    researchReason: _pdRefuses ? _drop.reason : null,
    repSurvives: _pdRefuses ? _rep.survives : null,
    repReason: _repReason,
    scoreReason: _constantTrain ? 'constant-train' : null,
    triIdxSpanMin: triIdxSpanMin == null ? null : +triIdxSpanMin.toFixed(1),
    triIdxNorm,
    pip: frag.pip,
    ials: frag.ials,
    pss: frag.pss,
    pas: frag.pas,
    min: arrMin(a),
    max: arrMax(a),
    q25: quant(a, 0.25),
    median: quant(a, 0.5),
    q75: quant(a, 0.75)
  };
  if (_curFname) lastResult.fname = _curFname;
  if (_curFileParts) lastResult.fileParts = _curFileParts;
  // keep the cleaned interval series + stamps so a second signal can be beat-matched
  lastResult._series = {
    vals: a.slice(),
    tsMs: parsed.tsMs ? parsed.tsMs.slice() : null,
    t0Ms: parsed.t0Ms,
    kind: _pdKind(parsed.sourceFormat, _curFname),
    label: _curFname || lastResult.modeLabel || 'Loaded signal'
  };
  // EXPORT-IDENTITY §2.1 / -FOLLOWUPS §1: stamp the SAME deterministic, identity-free recording.contentId
  // the headless compute() path emits, so the app's exportGanglior() ≡ compute() (parity gate). Folds the
  // RAW parsed intervals + t0Ms via the CORE SignalFrame.computeContentId (signal-frame.js is bundled into
  // PulseDex); pdBuildNodeExport copies lastResult.contentId into recording.contentId.
  lastResult.contentId =
    typeof SignalFrame !== 'undefined' && SignalFrame && SignalFrame.computeContentId
      ? SignalFrame.computeContentId({ signalType: 'rr', kind: 'intervals', intervals: parsed.vals, t0Ms: parsed.t0Ms, usable: true })
      : null;

  // ── multi-day store: key by floating t0Ms (or a sequence if undated) ──
  const _key = lastResult.t0Ms != null ? String(lastResult.t0Ms) : _curKey != null ? _curKey : 'rec_' + ++_recSeq;
  lastResult._key = _key;
  allRecordings[_key] = lastResult;
  _recInputs.set(_key, { raw, fname: _curFname, seamsText: _curSeamsText, fileParts: _curFileParts });
  if (quiet) {
    lastResult = _shown;
    renderRecSwitcherPx();
    renderCrossNightPx();
    return { key: _key };
  }
  activeKey = _key;

  renderContext(lastResult);
  renderOverviewPx(lastResult);
  renderANS(lastResult);
  renderGraphs(lastResult);
  renderTable(lastResult);
  if (welltoryData && welltoryData.rows.length) renderWTTable(lastResult);
  renderRecSwitcherPx();
  renderCrossNightPx();
  if (cmpData) renderComparison();
  document.body.classList.add('has-data');
  document.getElementById('exportBar').classList.add('show');
  document.getElementById('sidebarDataCard').style.display = 'block';
  document.getElementById('sidebarDataInfo').innerHTML =
    escapeHTML(lastResult.modeLabel) + '<br>' + N + ' beats · ' + hr + ' bpm (whole recording) · ' + (durSec >= 3600 ? (durSec / 3600).toFixed(1) + ' h' : Math.round(durSec / 60) + ' min');
  showOK(pdOkLine(lastResult));
  return { key: _key };
}

// ─── MULTI-DAY: switcher + cross-recording trends (additive; gated at ≥2) ─────

/* §9.4 AT THE REPORTING LAYER — the cross-recording baseline counts RECORDINGS, so it may never be
   named in days. The headline said "your N-day baseline" over N FILES, so one night recorded as an
   overnight plus a next-morning fragment read as two days of baseline (Kestrel vigil audit of the
   2026-11-04 night). The count keeps the unit it actually counted, and the true span is reported
   beside it over the owner-ruled noon fold (briefs/NIGHT-IS-THE-RECORDING-2026-10-05-BRIEF.md,
   ruled + built 2026-10-13; the JS copy this follows is pat-feasibility.js nightKeyOfMs): a
   recording that starts before noon folds into the previous evening, so both files of one night
   carry one key. A recording with NO stamp is attributed to no day and counted apart — never
   folded into the span as if it were dated (∅). */
function _pxNightKey(tMs) {
  const d = new Date(tMs);
  let ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (d.getUTCHours() < 12) ms -= 86400000;
  const b = new Date(ms);
  return b.getUTCFullYear() + '-' + ('0' + (b.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + b.getUTCDate()).slice(-2);
}
/* The name of the number card. The export keeps the label of the registry. */
function _pxLabel(l) {
  return typeof pxName === 'function' ? pxName(l) : l;
}
/* The first and the last date of the recordings, for the top line of Across Days. */
function _pxDates(list) {
  const t = list.map((s) => s.t0Ms).filter(Number.isFinite);
  if (!t.length) return '';
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const a = day(arrMin(t)),
    b = day(arrMax(t));
  return ' · ' + (a === b ? a : a + ' to ' + b);
}
function _pxNightSpan(list) {
  const keys = {};
  let undated = 0;
  (list || []).forEach((s) => {
    if (s.t0Ms == null || !isFinite(s.t0Ms)) {
      undated++;
      return;
    }
    keys[_pxNightKey(s.t0Ms)] = 1;
  });
  const n = Object.keys(keys).length;
  return n + ' noon-to-noon day' + (n === 1 ? '' : 's') + (undated ? ' · ' + undated + ' undated, attributed to no day' : '');
}
/* §∅ AN ABSENT STAMP IS NOT 1970. `recordingsSortedPx` once sorted on `(a.t0Ms || 0)`, so a
   recording with no parsed stamp took the FIRST place in the switcher and read as the oldest one.
   `_pxNightSpan` above already counts such a recording as `undated, attributed to no day`, so the
   sort was the one surface that still placed it in 1970. A record with no finite stamp now sorts
   AFTER every dated one and keeps its insertion order; a measured stamp of 0 is still a stamp. The
   helper stays LOCAL and pure: `window.PulseCross` is guarded everywhere else in this file, so the
   switcher must not depend on it, and tests/dex-tests.js slices this out of the source and runs it.
   Twin of `_byStamp` in ecgdex-app.js. */
function _pxByStamp(key) {
  return function (a, b) {
    const x = a ? a[key] : undefined,
      y = b ? b[key] : undefined;
    const fx = typeof x === 'number' && isFinite(x),
      fy = typeof y === 'number' && isFinite(y);
    if (fx && fy) return x - y;
    if (fx) return -1;
    if (fy) return 1;
    return 0;
  };
}
function recordingsSortedPx() {
  return Object.values(allRecordings).sort(_pxByStamp('t0Ms'));
}
function _pxFmtDT(ms) {
  if (ms == null) return 'undated';
  const d = new Date(ms),
    p = (n) => (n < 10 ? '0' : '') + n;
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}
function renderRecSwitcherPx() {
  const wrap = document.getElementById('recSwitcherPx');
  if (!wrap) return;
  const list = recordingsSortedPx();
  if (list.length <= 1) {
    wrap.style.display = 'none';
    wrap.innerHTML = '';
    return;
  }
  wrap.style.display = 'block';
  wrap.innerHTML =
    '<div class="sec-label" style="margin-top:10px">Recordings · ' +
    list.length +
    '</div>' +
    list
      .map((s) => {
        const k = s._key,
          active = k === activeKey,
          q = s.coverage == null ? 'neutral' : s.coverage >= 90 ? 'ok' : s.coverage >= 70 ? 'warn' : 'bad';
        return (
          '<button class="rec-item-px ' +
          (active ? 'active' : '') +
          '" data-key="' +
          k +
          '">' +
          '<div class="ri-top-px"><span class="ri-date-px">' +
          _pxFmtDT(s.t0Ms) +
          '</span><span class="ri-q-px ' +
          q +
          '">' +
          (s.coverage != null ? s.coverage + '%' : s.modeLabel || '') +
          '</span></div>' +
          '<div class="ri-sub-px">' +
          (s.modeLabel || '') +
          ' · ' +
          s.dispHr +
          ' bpm · rMSSD ' +
          (s.dispRm == null ? '—' : s.dispRm) +
          '</div></button>'
        );
      })
      .join('');
  wrap.querySelectorAll('.rec-item-px').forEach((b) => b.addEventListener('click', () => selectRecordingPx(b.getAttribute('data-key'))));
}
function selectRecordingPx(key) {
  const r = allRecordings[key];
  if (!r) return;
  activeKey = key;
  lastResult = r;
  renderContext(r);
  renderOverviewPx(r);
  renderANS(r);
  renderGraphs(r);
  renderTable(r);
  if (welltoryData && welltoryData.rows.length) renderWTTable(r);
  renderRecSwitcherPx();
  renderCrossNightPx();
  if (cmpData) renderComparison();
  document.getElementById('sidebarDataInfo').innerHTML =
    r.modeLabel + '<br>' + r.N + ' beats · ' + r.hr + ' bpm (whole recording) · ' + (r.durMin >= 60 ? (r.durMin / 60).toFixed(1) + ' h' : Math.round(r.durMin) + ' min');
  showOK(pdOkLine(r));
}
function _pxSpark(vals, color) {
  const W = 180,
    H = 42,
    P = 4,
    n = vals.length;
  /* XW-1 (F-3) — a null is a recording with no value. It keeps its x position, and the line lifts
     there, so the spark never joins the two neighbours of an absent recording. */
  const got = vals.filter((v) => typeof v === 'number' && isFinite(v));
  if (n < 2 || got.length < 2) return '';
  let mn = got.reduce((a, b) => Math.min(a, b)),
    mx = got.reduce((a, b) => Math.max(a, b));
  if (mx === mn) mx = mn + 1;
  const sx = (i) => P + (i / (n - 1)) * (W - 2 * P),
    sy = (v) => H - P - ((v - mn) / (mx - mn)) * (H - 2 * P);
  let pen = 'M';
  const d = vals
    .map((v, i) => {
      if (!(typeof v === 'number' && isFinite(v))) {
        pen = 'M';
        return '';
      }
      const seg = pen + sx(i).toFixed(1) + ' ' + sy(v).toFixed(1);
      pen = 'L';
      return seg;
    })
    .filter(Boolean)
    .join(' ');
  const mean = got.reduce((s, v) => s + v, 0) / got.length;
  return (
    '<svg viewBox="0 0 ' +
    W +
    ' ' +
    H +
    '" preserveAspectRatio="none" style="width:100%;height:42px">' +
    '<line x1="' +
    P +
    '" y1="' +
    sy(mean).toFixed(1) +
    '" x2="' +
    (W - P) +
    '" y2="' +
    sy(mean).toFixed(1) +
    '" stroke="' +
    color +
    '" stroke-dasharray="3 3" opacity=".4"/>' +
    '<path d="' +
    d +
    '" fill="none" stroke="' +
    color +
    '" stroke-width="1.6" stroke-linejoin="round"/></svg>'
  );
}
/* PX-3 (Tern batch 197 M1) — THE CARD GATES ON MEASURED PAIRS, NOT ON THE RECORDING COUNT.
   The card drew whenever two recordings sat in the store, and printed its reassurance when no
   metric passed the headline gate, even over an empty table. `reached` counts the metrics that draw
   a row, under the row gate itself (the engine's own `n >= 2`), so the card never draws an empty
   table. `refused` counts the recordings on which no metric of the block measured a value. */
function _pxCrossPlan(card, list, metrics) {
  const reached = card.metrics.filter((m) => m.st && m.st.n != null && m.st.n >= 2).length;
  const refused = list.filter((s) =>
    metrics.every((m) => {
      const v = m.get(s);
      return typeof v !== 'number' || !isFinite(v);
    })
  ).length;
  return { reached, refused, of: card.metrics.length };
}
/* The note names the length class that the trend read, and counts what it left out and why. */
function _pxSelectionText(sel) {
  const name = { spot: 'spot', overnight: 'overnight', continuous: '24 h', exercise: 'exercise', unknown: 'unknown-length' }[sel.rowClass];
  const exercise = sel.rowClass !== 'exercise' && sel.exerciseRows > 0 ? sel.exerciseRows : 0;
  const unknown = sel.rowClass !== 'unknown' && sel.unknownRows > 0 ? sel.unknownRows : 0;
  const other = sel.rowsGiven - sel.rowsTrended - sel.generatedExcluded - exercise - unknown;
  return (
    sel.rowsTrended +
    ' ' +
    name +
    (sel.generated ? ' generated' : '') +
    ' recordings' +
    (other ? ' (' + other + ' of another length left out)' : '') +
    (exercise ? ' (' + exercise + ' exercise left out)' : '') +
    (unknown ? ' (' + unknown + ' with no stated length left out)' : '') +
    (sel.generatedExcluded ? ' (' + sel.generatedExcluded + ' generated left out)' : '')
  );
}
/* `own` = metrics whose z belongs to the newest dated recording. `based` = metrics with three values or more. */
function pxBaselineText(own, based) {
  if (!based) return 'No baseline yet. A metric needs three recordings with a value.';
  if (!own) return 'There is a baseline, but the app cannot compare the newest recording with it. That recording has no usable value or no date, or the earlier recordings all have the same value.';
  const some = own < based ? own + ' of the ' + based + ' metrics' : 'the ' + (own === 1 ? '1 metric' : own + ' metrics');
  return 'In ' + some + ' with a baseline, the newest recording is within ±' + DexKernel.K.Z_HEADLINE + 'σ.';
}
function renderCrossNightPx() {
  const sec = document.getElementById('crossNightSectionPx');
  if (!sec) return;
  const list = recordingsSortedPx();
  if (list.length < 2 || !window.PulseCross) {
    sec.style.display = 'none';
    return;
  }
  const CN = window.PulseCross;
  /* 166 F3 — THE CARD READS THE BLOCK THE EXPORT WRITES. This held a second metric list of seven,
     a second weighting and a second engine call, so the table omitted `ln rMSSD`, which the export
     publishes, and it printed a raw trend label where the export refuses one. `crossNightCard`
     projects the export's own block onto the flat fields below, so both surfaces summarise one
     computation over one metric population. */
  const card = CN.crossNightCard(list);
  /* The plan, the span and the count read the recordings that the block trended. */
  const trended = CN.selectRows(list).rows;
  const plan = _pxCrossPlan(card, trended, CN.METRICS);
  if (!plan.reached) {
    sec.style.display = 'none';
    return;
  }
  sec.style.display = 'block';
  const covAbsentPx = card.weightAbsentCount;
  if (window.PulseLook)
    window.PulseLook.days(
      card,
      trended.map((x, i) => (x.t0Ms == null ? 'no. ' + (i + 1) : new Date(x.t0Ms).toISOString().slice(5, 10))),
      trended.length + ' recordings' + _pxDates(trended)
    );
  const tCol = (l) => (l === 'improving' ? 'ok' : l === 'declining' ? 'bad' : 'neutral');
  const C = { green: '#34d399', red: '#f87171', blue: '#60a5fa' };
  let rows = '';
  const headline = [];
  let nOwn = 0,
    nBased = 0;
  card.metrics.forEach((m) => {
    const st = m.st;
    /* A metric the engine could not summarise draws no row. The count is the engine's own, over the
       points it admitted, so the card and the export agree on which metrics have a row at all. */
    if (!(st.n != null && st.n >= 2)) return;
    const ser = m.values.map((v, i) => ({ x: i, v: v }));
    const col = st.trendLabel === 'improving' ? C.green : st.trendLabel === 'declining' ? C.red : C.blue;
    const zCol = st.zLatest == null ? 'neutral' : Math.abs(st.zLatest) >= DexKernel.K.Z_BAD ? 'bad' : Math.abs(st.zLatest) >= DexKernel.K.Z_WARN ? 'warn' : 'ok';
    rows +=
      '<tr><td class="cn-metric-px">' +
      (typeof evBadge === 'function' ? evBadge(m.label) : '') +
      _pxLabel(m.label) +
      '<span style="opacity:.5"> ' +
      m.unit +
      '</span></td>' +
      '<td style="width:188px">' +
      _pxSpark(
        ser.map((p) => p.v),
        col
      ) +
      '</td>' +
      '<td class="mono">' +
      st.mean +
      '<span style="opacity:.5"> ±' +
      st.sd +
      /* XW-1 (F-3) — the mean reads the measured recordings, so its count sits beside it. The
         section note counts the whole population, which is a different number. */
      ' · n ' +
      st.n +
      '</span></td>' +
      '<td class="mono">' +
      // PX-3 L1 — the engine answers a null CV over a near-zero mean, and the cell printed "null%".
      (st.cv == null ? '—' : st.cv + '%') +
      '</td>' +
      '<td class="mono">' +
      (st.slopePerDay == null ? '—' : (st.slopePerDay > 0 ? '+' : '') + st.slopePerDay) +
      '<span style="opacity:.5">/d</span></td>' +
      '<td class="mono">' +
      (st.tau == null ? '—' : st.tau) +
      ' <span style="opacity:.5">p' +
      (st.p == null ? '—' : st.p) +
      '</span></td>' +
      '<td><span class="cn-trend-px ' +
      tCol(st.trendLabel) +
      '">' +
      (window.CrossNightEnvelope ? window.CrossNightEnvelope.trendText(st.trendLabel, st.trendLabelReason) : st.trendLabel) +
      '</span></td>' +
      '<td class="mono"><span class="cn-z-px ' +
      zCol +
      '">' +
      // ∅ — AT the clamp bound the z is a FLOOR on |z|, not a sigma (residue `2026-11-11-crossnight-z-prints-a-saturated-clamp`), so the card prints the inequality.
      (st.zLatest == null ? '—' : (st.zSaturated ? (st.zLatest > 0 ? '≥ +' : '≤ −') + Math.abs(st.zLatest) : (st.zLatest > 0 ? '+' : '') + st.zLatest) + 'σ') +
      '</span></td></tr>';
    /* 166 F3 — the callouts stay HERE, over the block's own metric population. Three peer
       surfaces (ppgdex-app, ecgdex-app, oxydex-render) build this headline in the same place under
       one kernel threshold, and a suite-wide drift gate compares the four. So the card reads the
       block for its metrics, its stats and its weights, and it keeps the two callout rules beside
       its peers. The population now carries `ln rMSSD`, which the hand-written list omitted. */
    if (st.n >= 3) nBased++;
    if (st.zNewest) nOwn++;
    if (st.zNewest && Math.abs(st.zLatest) >= DexKernel.K.Z_HEADLINE)
      headline.push(
        _pxLabel(m.label) +
          ' ' +
          (st.zSaturated ? (st.zLatest > 0 ? '≥ +' : '≤ −') + Math.abs(st.zLatest) : (st.zLatest > 0 ? '+' : '') + st.zLatest) +
          'σ vs your ' +
          (st.n - 1) +
          '-recording baseline'
      );
    if (st.ci && (st.ci[0] > 0 || st.ci[1] < 0) && st.n >= 7) headline.push(_pxLabel(m.label) + ' shifted ' + (st.deltaHalves > 0 ? '+' : '') + st.deltaHalves + m.unit + ' (95% CI excludes 0)');
  });
  document.getElementById('crossNightTablePx').innerHTML =
    '<table class="cn-table-px"><thead><tr>' +
    '<th>Metric</th><th>Trend</th><th>Mean</th><th>CV</th><th>Slope</th><th>Mann–Kendall</th><th>Direction</th><th>Latest z</th>' +
    '</tr></thead><tbody>' +
    rows +
    '</tbody></table>';
  document.getElementById('crossNightHeadlinePx').innerHTML =
    '<div class="cn-head-label-px">Newest reading vs baseline</div>' +
    (headline.length
      ? headline
          .slice(0, 3)
          .map((h) => '<div class="cn-head-item-px">' + h + '</div>')
          .join('')
      : '<div class="cn-head-item-px dim">' + pxBaselineText(nOwn, nBased) + ' ' + plan.reached + ' of ' + plan.of + ' metrics hold two measured recordings.</div>');
  document.getElementById('crossNightNotePx').innerHTML =
    _pxSelectionText(card.rowSelection) +
    ' over ' +
    _pxNightSpan(trended) +
    /* ∅ — a null count is an absence nobody counted, and a measured 0 means every recording
       carried its coverage. The old string printed nothing for both. */
    (covAbsentPx == null ? ' · the count of recordings without coverage is absent' : covAbsentPx ? ' · ' + covAbsentPx + ' without coverage (weighted at the floor)' : '') +
    (plan.refused ? ' · ' + plan.refused + ' refused (no metric measured)' : '') +
    ' · OLS slope vs date + non-parametric <b>Mann–Kendall</b> (τ, p) · personal-baseline <b>z-scores</b> · coverage-weighted. ECGDex, OxyDex and PpgDex use the same calculation.';
}

// ─── EXPORT ───────────────────────────────────────────────────────────────────
// ── CSV toolkit ── missing(null/undefined/NaN/±Inf)→blank · real 0 preserved · RFC-4180 + Excel-formula-safe.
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

// Append this measurement as one new line to the supplied Welltory file (or start
// a fresh log). Output is Welltory-compatible (HRVDex ingests it) + extra columns.
function exportCSV() {
  if (!lastResult) return;
  const obj = wtRowObj(lastResult);
  const hasBase = !!(welltoryData && welltoryData.rows.length);
  const baseHdr = hasBase ? welltoryData.header.slice() : WT_COLS.slice();
  const outHdr = baseHdr.concat(EXTRA_COLS.filter((c) => baseHdr.indexOf(c) < 0));
  const lines = [outHdr.map(csvCell).join(',')];
  lines.push(outHdr.map((h) => csvCell(obj[h] !== undefined ? obj[h] : '')).join(',')); // new line first (newest on top)
  if (hasBase) {
    for (const row of welltoryData.rows) {
      lines.push(
        outHdr
          .map((h) => {
            const i = baseHdr.indexOf(h);
            return csvCell(i >= 0 && row[i] !== undefined ? row[i] : '');
          })
          .join(',')
      );
    }
  }
  dl('\uFEFF' + lines.join('\r\n') + '\r\n', hasBase ? 'welltory_log_updated.csv' : 'pulsedex_welltory_' + (lastResult.datetime || 'unknown').slice(0, 10) + '.csv', 'text/csv');
  showOK(
    hasBase
      ? 'Appended today\u2019s line to your Welltory log — ' + (welltoryData.rows.length + 1) + ' rows, ready for HRVDex'
      : 'Welltory-style daily line exported — upload a Welltory CSV first to append to your running log'
  );
}
function exportJSON() {
  if (!lastResult) return;
  const list = recordingsSortedPx();
  if (list.length <= 1) {
    // EXPORT-HYGIENE-FOLLOWUPS-II §1: append the recording's identity-free contentId (set in calculate())
    // so re-exporting the SAME recording yields a stable, disambiguated name. null/absent → no suffix.
    // The one-recording payload IS that recording's object; it travels through the shared builder
    // so this road and the fixture cannot diverge (pulsedex-dsp.js pdBuildSummaryExport).
    dl(
      JSON.stringify(pdBuildSummaryExport([lastResult]), null, 2),
      exportName({ node: 'PulseDex', t0Ms: lastResult.t0Ms, kind: 'summary', ext: 'json', contentId: lastResult.contentId }),
      'application/json;charset=utf-8'
    );
    return;
  }
  // ≥2 recordings → wrapper: array of per-recording objects + standardized crossNight envelope.
  // The payload is built by the HEADLESS builder in pulsedex-dsp.js, so a committed fixture reads
  // the same bytes this click writes. The crossNight block is computed from the SAME sorted list.
  const payload = pdBuildSummaryExport(list, {
    kernel: window.DexKernel || null,
    provenance: window.GangliorProvenance ? GangliorProvenance.stamp() : null,
    crossNight: window.PulseCross.crossNightBlock(list),
    generated: new Date().toISOString()
  });
  // series export (≥2 recordings): anchor on the FIRST night + an explicit day-span (brief §2.4) —
  // recordingsSortedPx() is ascending by t0Ms, so list[0]=earliest, last=latest. NO _multi<N> count (§2.3).
  // NO contentId suffix (EXPORT-HYGIENE-FOLLOWUPS-II §1): contentId digests ONE recording; a multi-recording
  // series spans N distinct contentIds, so no single id applies — the span stamp is the disambiguator here.
  const _spanDays = list[0] && list[0].t0Ms != null && list[list.length - 1] && list[list.length - 1].t0Ms != null ? Math.round((list[list.length - 1].t0Ms - list[0].t0Ms) / 864e5) : null;
  dl(JSON.stringify(payload, null, 2), exportName({ node: 'PulseDex', t0Ms: list[0] && list[0].t0Ms, kind: 'series', ext: 'json', spanDays: _spanDays }), 'application/json;charset=utf-8');
  if (typeof showOK === 'function') showOK('Exported ' + list.length + ' recordings (array + crossNight envelope).');
}

// ─── GANGLIOR BUS EMIT SHIM (Phase 0) ─────────────────────────────────────────
// Wrap PulseDex's existing windowed analysis as a ganglior.node-export so the
// Integrator can fuse PulseDex as a first-class node. Mirrors ECGDex exportGanglior.
// Bus name in ONE constant; events carry absolute floating tMs + legacy t "HH:MM:SS".
function _pdClockS(ms) {
  const d = new Date(ms),
    p = (n) => (n < 10 ? '0' : '') + n;
  return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
}
function exportGanglior() {
  if (!lastResult) return;
  // Build via the shared headless builder in pulsedex-dsp.js (PulseDex.compute's
  // sibling) so the app, the Data Unifier and OverDex all emit a byte-identical
  // node-export from ONE windowing implementation (SIGNAL-ADAPTER-FOLLOWUPS §1/§2).
  const out = pdBuildNodeExport(lastResult, {
    provenance: window.GangliorProvenance ? GangliorProvenance.stamp() : null, // R1: build + input fingerprints
    kernel: window.DexKernel || null,
    generated: new Date().toISOString()
  });
  dl(JSON.stringify(out, null, 2), exportName({ node: 'PulseDex', t0Ms: lastResult.t0Ms, kind: 'ganglior', ext: 'json', contentId: lastResult.contentId }), 'application/json;charset=utf-8');
  if (typeof showOK === 'function') showOK('Ganglior bus export — ' + out.ganglior_events.length + ' events (' + (lastResult.modeLabel || '') + '). Drop into Integrator to fuse.');
}

function dl(content, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(a.href);
}
// Export filenames now come from the shared dex-export.js exportName() — recording-anchored (t0Ms read
// via getUTC*), viewer-TZ-independent, controlled-vocab (EXPORT-HYGIENE §2). The old local-clock
// _exportTs() (new Date() + local getters = export-click wall-clock, TZ-dependent) is DELETED. Summary CSV:
// Tidy summary CSV from the structured table rows: pure-number Value column, separate Unit (no
// fusing), plain-text Status (no emoji), section dividers marked, missing→blank — AI/processing-friendly.
function _summaryCSV() {
  const rows = window.__summaryRows || [];
  const STAT = { ok: 'Good', warn: 'Watch', bad: 'Concern', neutral: '' };
  const dash = (x) => (x === '—' || x === '–' || x == null ? '' : x);
  const tier = (label) => {
    try {
      const R = window.PulseRegistry;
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
      isSection
        ? [metric, '', '', '', '(section)', '', '']
        : [metric, dash(row[1]), dash(row[2]), dash(row[3]), STAT[row[4]] !== undefined ? STAT[row[4]] : dash(row[4]), tier(row[0]), pdCsvNote(lastResult, row[0], dash(row[5]))]
    );
  });
  return csvDoc(out);
}
function exportSummaryCSV() {
  if (!lastResult) return;
  dl(_summaryCSV(), exportName({ node: 'PulseDex', t0Ms: lastResult.t0Ms, kind: 'summary', ext: 'csv', contentId: lastResult.contentId }), 'text/csv');
  showOK('Summary CSV exported (tidy: metric · value · unit · range · status · notes).');
}

// ─── RESET ────────────────────────────────────────────────────────────────────
function resetAll() {
  if (window.GangliorProvenance) window.GangliorProvenance.takeBackAll(); // the page holds no file
  _viewSeq = ++_dropSeq;
  _loads = [];
  _loadQueue = [];
  _loadRuns = null;
  _loadErrs = [];
  _okWaits = '';
  _loadUi('stop');
  document.body.classList.remove('has-data');
  document.getElementById('sec-profile').style.display = 'none';
  document.getElementById('profilePanel').style.display = 'none';
  document.getElementById('heroTop').style.display = 'none';
  document.getElementById('rawPaste').value = '';
  document.getElementById('rawInput').value = '';
  document.getElementById('rawChip').classList.remove('show');
  document.getElementById('kpiGrid').classList.remove('show');
  document.getElementById('ansWrap').classList.remove('show');
  document.getElementById('tblWrap').classList.remove('show');
  document.getElementById('wtWrap').classList.remove('show');
  document.getElementById('graphWrap').classList.remove('show');
  document.getElementById('graphWrap').innerHTML = '';
  document.getElementById('ctxBanner').style.display = 'none';
  document.getElementById('exportBar').classList.remove('show');
  document.getElementById('sidebarDataCard').style.display = 'none';
  ['slKPI', 'slANS', 'slGraph', 'slTbl', 'slWT'].forEach((id) => (document.getElementById(id).style.display = 'none'));
  document.getElementById('kpiGrid').innerHTML = '';
  document.getElementById('ansWrap').innerHTML = '';
  document.getElementById('tblBody').innerHTML = '';
  document.getElementById('wtBody').innerHTML = '';
  document.getElementById('aInfo').classList.add('show');
  document.getElementById('aOK').classList.remove('show');
  document.getElementById('aErr').classList.remove('show');
  showPartGap('');
  document.getElementById('prog').classList.remove('show');
  document.getElementById('proc').textContent = '';
  lastResult = null;
  allRecordings = {};
  _recInputs.clear();
  _filesOf.clear();
  _rawSeen = null;
  activeKey = null;
  _recSeq = 0;
  _curFname = null;
  cmpData = null;
  {
    const cs = document.getElementById('cmpStatus');
    if (cs) cs.textContent = 'No reference loaded — open the recording first, then drop the other sensor (e.g. ECGDex RR vs PpgDex PPI)';
  }
  {
    const ci = document.getElementById('cmpInput');
    if (ci) ci.value = '';
  }
  {
    const ct = document.getElementById('slCmp');
    if (ct) ct.style.display = 'none';
  }
  {
    const cc = document.getElementById('cmpCard');
    if (cc) {
      cc.style.display = 'none';
      cc.innerHTML = '';
    }
  }
  {
    const w = document.getElementById('recSwitcherPx');
    if (w) {
      w.style.display = 'none';
      w.innerHTML = '';
    }
  }
  {
    const c = document.getElementById('crossNightSectionPx');
    if (c) c.style.display = 'none';
  }
  if (typeof pulseClearReview === 'function') pulseClearReview();
  if (window.PulseLook) window.PulseLook.clear();
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function progress(pct, msg) {
  document.getElementById('prog').classList.add('show');
  document.getElementById('progBar').style.width = pct + '%';
  document.getElementById('proc').textContent = msg || '';
}
function clearAlerts() {
  _okWaits = '';
  ['aInfo', 'aOK', 'aErr'].forEach((id) => document.getElementById(id).classList.remove('show'));
}
/* The parts that a drop does not hold stay on the page until the next drop. The OK line goes away
   after some seconds, and a new message replaces it. Text only: a file name is not trusted. */
function partGapText() {
  const el = document.getElementById('partGapLine');
  return el && el.classList.contains('show') ? el.textContent.replace(/^⚠ /, '') : '';
}
function showPartGap(msg) {
  let el = document.getElementById('partGapLine');
  if (!el) {
    if (!msg) return;
    el = document.createElement('div');
    el.id = 'partGapLine';
    el.setAttribute('role', 'status');
    const anchor = document.getElementById('aErr');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor.nextSibling);
    else document.body.appendChild(el);
  }
  el.className = msg ? 'alert alert-red show' : 'alert';
  el.textContent = msg ? '⚠ ' + msg : '';
}
function showOK(msg) {
  _okWaits = _loads.length ? msg : '';
  if (_okWaits) return;
  document.getElementById('aOKmsg').textContent = msg;
  document.getElementById('aOK').classList.add('show');
  setTimeout(() => document.getElementById('aOK').classList.remove('show'), 6000);
}
function showErr(msg) {
  document.getElementById('aErrmsg').textContent = msg;
  document.getElementById('aErr').classList.add('show');
}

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

// Event-delegation actions (CSP strict script-src — dex-actions.js). print/clickEl are DexActions
// builtins; toggleProfilePanel is a PulseDex global (pulsedex-overview.js) and calculate is a
// top-level PulseDex function. Registered at true top level so the wrappers resolve the globals.
if (window.DexActions)
  DexActions.registerAll({
    toggleProfilePanel: function () {
      return toggleProfilePanel();
    },
    pulseModeOverride: function () {
      if (window.lastResult) recalculateActive();
    }
  });

/* THE DETAIL-LEVEL CONTROL WAS MARKED UP AT EVERY LAYER BUT ONE, AND THE ONE DECIDED WHETHER THE
   REST OF THE PAGE EXISTED. `PulseDex.src.html` carries `<div class="mode-bar" id="modeBar"
   role="group" aria-label="Detail level">` EMPTY, the Core/Advanced/Research disclosure CSS, and
   14 elements tagged `data-tier="secondary"` / `data-tier="research"`. That CSS hides a tagged
   element unless `body[data-mode]` names a tier, and nothing in this node ever set it: no
   `applyTier`, no `setTier`, no mount. So all 14 surfaces were unreachable on every load since the
   markup landed, and the control that reveals them painted as an empty bordered pill in the topbar
   that announced a group with no controls.
   `mountDepthSelector` is the whole fix — it builds the three buttons, wires the click and calls
   `applyTier(getTier())` itself (metric-registry.js), under the fleet-shared `dex_depth_tier` key.
   No default is forced: `getTier()` answers `core` for a first visit, which is the tier the markup
   author tagged FOR, so nothing that was visible moves and the 14 become reachable. ECGDex and
   CPAPDex mount the same selector the same way; ECGDex additionally defaults to `research`, which
   is a per-node choice and not copied here. */
if (window.MetricRegistry) {
  const _mountDepth = () => {
    try {
      window.MetricRegistry.mountDepthSelector(document.getElementById('modeBar'));
    } catch {}
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _mountDepth);
  else _mountDepth();
}

// ESM-MIGRATION deep-3: app is now an ES module — publish the one app symbol a sibling file
// consumes (pulsedex-render.js wtRowObj() calls findWTRow() as a bare global at render time).
window.findWTRow = findWTRow;
