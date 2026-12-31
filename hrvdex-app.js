/* ════ HRVDex · APP · INGEST · EXPORTS · GLUE (hrvdex-app.js) ───────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   File ingest (drag/drop + paste), CSV/JSON exports, clear-all, progress bar,
   theme + back-to-top, and startup profile load. Loaded LAST.
   Plain global script — shares page scope with the other hrvdex-*.js files,
   exactly as in the original single-script monolith. No behavior change.
   Load order: hrvdex-dsp → hrvdex-render → hrvdex-profile → hrvdex-app.
   ES module (ESM-MIGRATION deep-3): the imports below make that load order a real
   dependency edge (the bundler + browser guarantee it).
   ════════════════════════════════════════════════════════════════════════ */
import './hrvdex-dsp.js';
import './hrvdex-render.js';
import './hrvdex-profile.js';
// ESM-MIGRATION Phase 4: explicit DSP-helper imports — destructured from the namespace's
// _bare surface (the app shell sets __DEX_NAMESPACED__, so the bare-global spray no longer
// runs on this page; every DSP helper this module uses is named here, import-style).
const { parseCSV, HRV_STORE_KEY, restoreHRVRows, ingestGangliorJSON, getFilteredRows, hrvBuildNodeExport, _calendarSpanDays } = window.HRVDex._bare;
// mutable page state: bridge bare window.{allRows,windowDays,charts} ↔ the DSP-owned
// HRVDex.* (the DSP's window proxies are spray-guarded and no longer install here;
// hrvdex-render/-profile and this file read/write them bare).
Object.defineProperty(window, 'allRows', {
  configurable: true,
  get: function () {
    return window.HRVDex.allRows;
  },
  set: function (v) {
    window.HRVDex.allRows = v;
  }
});
Object.defineProperty(window, 'windowDays', {
  configurable: true,
  get: function () {
    return window.HRVDex.windowDays;
  },
  set: function (v) {
    window.HRVDex.windowDays = v;
  }
});
Object.defineProperty(window, 'charts', {
  configurable: true,
  get: function () {
    return window.HRVDex.charts;
  },
  set: function (v) {
    window.HRVDex.charts = v;
  }
});

/* ===== FILE LOAD ===== */
const uploadZone = document.getElementById('uploadZone');
uploadZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  uploadZone.classList.add('drag');
});
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag'));
uploadZone.addEventListener('drop', (e) => {
  e.preventDefault();
  uploadZone.classList.remove('drag');
  const fs = e.dataTransfer.files;
  if (fs && fs.length) _hrvRead(fs);
});

/* ∅ Shrike A5 — `setProgress(10)` ran before the file was read, and only the SUCCESSFUL road
   reached `setProgress(100)`. A file with no parseable row, a picker the reader closed, and a read
   error each left the bar standing at 10 %, which reads as a load still in flight. Every load now
   ends the bar, on every road. */
function _hrvProgressEnd() {
  if (typeof setProgress === 'function') setProgress(100);
}
/* The ring of a load (`dex-load-render.js`). A year of days is ready in less than a second, so the work is done
   in one piece. A page with no panel reads the files at once. */
const _HRV_ASK_MB = 20,
  _HRV_MB_PER_SEC = 1.2; // measured with ten made-up years of one row each day
const _hrvReads = new Set(), // what ends each file that did not end: a function of the reason
  _hrvNotRead = []; // the reason of each file that gave nothing, until the last file ends
let _hrvMB = 0; // the size of the files of this load
function _hrvUi(name, ...args) {
  const L = window.DexLoad;
  if (L && typeof L[name] === 'function') L[name](...args);
}
function _hrvRead(list) {
  const files = Array.from(list),
    mb = files.reduce((s, f) => s + f.size, 0) / 1e6,
    go = () => files.forEach(processFile);
  if (!window.DexLoad) return go();
  _hrvUi('large', {
    mb,
    limit: _HRV_ASK_MB,
    sec: mb / _HRV_MB_PER_SEC,
    go,
    stop: () => {
      _hrvProgressEnd();
      setStatus('The files were not read: ' + files.map((f) => f.name).join(', ') + '.');
    }
  });
}
/* Clear drops each file that did not end. Its late answer then finds nothing and writes nothing. */
function _hrvDropReads() {
  if (_hrvReads.size) _hrvProgressEnd();
  _hrvReads.clear();
  _hrvNotRead.length = 0;
  _hrvUi('stop');
  const fi = document.getElementById('fileInput');
  if (fi) fi.value = ''; // the same file can come again
}
function _hrvStep(at, what, mb) {
  _hrvUi('quick', at, what, { title: 'Reading the days', steps: 2, key: 'days', size: mb });
}
function loadFile(e) {
  setProgress(10);
  const fs = e.target.files;
  if (!fs || !fs.length) {
    _hrvProgressEnd(); // A5 — a picker that handed over no file is a load that ended
    return;
  }
  _hrvRead(fs);
}
function loadPasted() {
  const text = document.getElementById('pasteArea').value.trim();
  if (!text) {
    alert('Please paste CSV content first.');
    return;
  }
  document.getElementById('pasteFallback').style.display = 'none';
  // Paste is an import too → additive (a leading { or [ means a pasted ECGDex/Ganglior JSON).
  const head = text.replace(/^\uFEFF/, '').trimStart();
  if ((head[0] === '{' || head[0] === '[') && _hrvMaybeReview(text)) return; // SELF-INGEST: HRVDex-own export → review
  _hrvLeaveReviewMode(); // A3 — a pasted non-review import clears the card too
  if ((head[0] === '{' || head[0] === '[') && typeof ingestGangliorJSON === 'function') ingestGangliorJSON(text, {});
  else parseCSV(text, {});
}

// ── Synthetic patient generator (shared coherence engine · dex-patient-gen.js) ──
/* The generator chip. §∅ — an HRVDex import is ADDITIVE, so a later Welltory drop stacks real
   nights beside the generated ones. The caption therefore names the DATES it describes rather than
   the table, and a mixed table cannot read as a wholly generated one. */
function showSynthChip(text) {
  const el = document.getElementById('synthChip');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('show', !!text);
}
// Adds the `Synthetic` column that the row parser reads to a generated CSV.
function _hrvMarkSynthetic(csv) {
  return String(csv)
    .split('\n')
    .map((line, i) => (line.trim() ? line.replace(/\r$/, '') + (i ? ',true' : ',Synthetic') : line))
    .join('\n');
}
// HRV is multi-day by nature → render N nights for one patient as a Welltory CSV.
function genSyntheticPatient() {
  if (!window.DexPatientGen || !window.SYNTH) {
    return;
  }
  const r = DexPatientGen.fromControls('genScenario', 'genDays');
  if (!r) return;
  /* The mark is a COLUMN, on each row. The chip belongs to the page, and a real import after this one
     joins the same table; the store and the exports then held generated rows that nothing named. */
  document.getElementById('pasteArea').value = _hrvMarkSynthetic(SYNTH.renderHRVAll(r.tls));
  /* §∅ — THIS NODE PUBLISHED THE GENERATOR'S OUTPUT AS MEASURED. The six sibling nodes each say
     "synthetic" somewhere — a chip, a filename, or a schema field — and this one said nothing, so a
     generated patient entered the table through the same path a dropped Welltory export takes. The
     record carries `synthetic` now, and this surface states it. */
  var dates = r.tls
    .map(function (tl) {
      return tl && tl.cfg ? tl.cfg.date : null;
    })
    .filter(Boolean);
  showSynthChip(DexPatientGen.chip(r) + (dates.length ? ' · ' + dates[0] + ' to ' + dates[dates.length - 1] : ' · no dated night'));
  // Generating a fresh synthetic patient REPLACES the table (a new subject, not more data).
  parseCSV(document.getElementById('pasteArea').value, { replace: true });
}
/* The demo link of the start page. The generator REPLACES the table and the saved history, so the link
   of a person with saved measurements opens nothing. The demo itself is not saved. */
function openDemo() {
  let saved = null;
  try {
    saved = localStorage.getItem(HRV_STORE_KEY);
  } catch {}
  if (saved) {
    setStatus('The demo did not open: it would replace the measurements saved in this browser.');
    return false;
  }
  genSyntheticPatient();
  try {
    localStorage.removeItem(HRV_STORE_KEY);
  } catch {}
  setStatus('Demo with made-up data. It is no recording of a person, and this browser does not save it.');
  return true;
}
// Wire the generate button (markup sits above this script, so it already exists).
(function () {
  const b = document.getElementById('genBtn');
  if (b) b.addEventListener('click', genSyntheticPatient);
  // The demo link of the start page: made-up data only.
  if (b && location.hash === '#demo') window.addEventListener('load', () => setTimeout(openDemo, 200));
})();

// Imports are additive and accept BOTH a Welltory-style CSV and an ECGDex / Ganglior
// JSON export (single or multiRecording). Detection is by extension + first non-BOM char.
function processFile(file) {
  if (!file) return;
  const reader = new FileReader();
  /* ∅ A5 — a read failure had no arm at all: no status, and the bar left at 10 %. The reason is
     named, because "nothing happened" is what the page said before. */
  const ends = (why) => {
    if (!_hrvReads.delete(ends)) return;
    _hrvProgressEnd();
    const name = file.name ? String(file.name) : 'that file';
    if (why && typeof setStatus === 'function') setStatus('\u26a0 Could not read ' + name + ' \u2014 ' + why + '. Nothing was imported.');
    const bar = document.getElementById('statusBar'),
      bad = bar.classList.contains('warn');
    if (bad) _hrvNotRead.push(why ? bar.textContent : bar.textContent + ' (' + name + ')');
    if (_hrvReads.size) return;
    // the last file ends the ring, and its own line does not hide the reason of a file before it
    const lost = _hrvNotRead.splice(0);
    if (lost.length > (bad ? 1 : 0)) setStatus(lost.join(' ') + (bad ? '' : ' ' + bar.textContent));
    _hrvUi('over', !lost.length);
  };
  if (!_hrvReads.size) _hrvMB = 0;
  _hrvMB += file.size / 1e6;
  const sec = Math.round(60 + 3 * _hrvMB);
  _hrvReads.add(ends);
  _hrvStep(1, 'the files', _hrvMB);
  _hrvUi('watch', sec, () => [..._hrvReads].forEach((end) => end('no answer in ' + sec + ' s')));
  reader.onerror = function () {
    ends('the browser refused the read');
  };
  const name = (file.name || '').toLowerCase();
  const work = (ev) => {
    if (!_hrvReads.has(ends)) return; // the page said that this file gave no answer
    const text = ev.target.result || '';
    const head = text.replace(/^\uFEFF/, '').trimStart();
    const looksJSON = name.endsWith('.json') || head[0] === '{' || head[0] === '[';
    if (looksJSON && _hrvMaybeReview(text)) {
      ends(); // an opened export is the end of a load too
      try {
        var fir = document.getElementById('fileInput');
        if (fir) fir.value = '';
      } catch (_r) {}
      return;
    } // SELF-INGEST review
    /* ∅ Shrike A3 — a drop that is NOT an HRVDex export used to render its rows UNDER the review
       card of the previous file, so a reader read one file's table beside another file's review.
       The import leaves review mode first, as GlucoDex does. */
    _hrvLeaveReviewMode();
    if (looksJSON && typeof ingestGangliorJSON === 'function') ingestGangliorJSON(text, {});
    else parseCSV(text, {});
    ends(); // A5 — the import road ended, whether it committed a row or warned
    try {
      var fi = document.getElementById('fileInput');
      if (fi) fi.value = '';
    } catch (_) {} // allow re-adding the same file
  };
  reader.onload = (ev) => {
    if (!_hrvReads.has(ends)) return; // Clear, or no answer in time: no ring opens again
    _hrvStep(2, 'the numbers and the charts');
    if (window.DexLoad) window.DexLoad.soon(() => work(ev));
    else work(ev);
  };
  reader.readAsText(file);
}

// ═══════════════════════════════════════════════════════════════════════════
//  SELF-INGEST review mode (SELF-INGEST-FOLLOWUPS · HRVDex enrich-first pass)
//  A dropped HRVDex OWN ganglior.node-export → a faithful clinical VIEW from the
//  enriched per-measurement `measurements[]` table (no recompute, no re-stamp,
//  no append to the ledger). Foreign JSON (ECGDex) + Welltory CSV keep the
//  existing additive-import path. HRVDex has no raw waveform → nothing greyed.
// ═══════════════════════════════════════════════════════════════════════════
function _hrvMaybeReview(text) {
  try {
    var j = JSON.parse(text);
    if (j && j.schema && j.schema.name === 'ganglior.node-export' && ((j.schema.node || '') + '').trim() === 'HRVDex') {
      var res = window.HRVDex && typeof window.HRVDex.loadOwnExport === 'function' ? window.HRVDex.loadOwnExport(j) : null;
      if (res && res.ok) {
        hrvRenderReview(res);
        if (typeof setStatus === 'function') setStatus('Loaded HRVDex export \u2014 review mode (not recomputed).');
        return true;
      }
    }
  } catch {}
  return false;
}
function _hrvesc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
/* 🎫 — one guarded alias for the review view's badges, the same guard the KPI grid uses at
   `:290`: `evBadge` lives in `hrvdex-render.js`, so a realm that loads the app without the render
   file (a test harness, a worker) must get '' rather than a ReferenceError. It returns the
   registry-resolved disc; it never assigns a tier. */
function _hrvBadge(label) {
  return typeof evBadge === 'function' ? evBadge(label) : '';
}
/* 🎫 Shrike A7 — the event timeline printed `conf 0.71` beside an impulse and carried no disc,
   while the KPI grid above it graded every number it showed. The tier is a fact of the EVENT, not
   of a label: `hrvEventsFromRows` writes `meta.evidence` ('measured' for the rMSSD rule,
   'heuristic' for the Welltory composite). So the disc comes from `MetricRegistry.badge(tier)`, and
   never from a label lookup — `idForLabel('stress_high')` answers null.
   ∅ — an event that names no tier, or names one outside the published ladder, gets NO disc. A
   fabricated tier is the worse answer, and `badge()` coerces an unknown grade to `experimental`. */
function _hrvEvDisc(e) {
  var tier = e && e.meta && typeof e.meta.evidence === 'string' ? e.meta.evidence : null;
  try {
    var R = typeof window !== 'undefined' ? window.MetricRegistry : null;
    if (!tier || !R || typeof R.badge !== 'function' || !R.EVIDENCE_ORDER || R.EVIDENCE_ORDER.indexOf(tier) < 0) return '';
    return R.badge(tier, 'ganglior event meta.evidence');
  } catch {
    return '';
  }
}
function _hrvD(tMs) {
  if (tMs == null) return '\u2014';
  var d = new Date(tMs);
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
}
function _hrvFmtGen(g) {
  if (!g) return '';
  try {
    return String(g).replace('T', ' ').replace(/\.\d+/, '').replace(/Z$/, ' UTC');
  } catch {
    return String(g);
  }
}
function _hrvInjectReviewCSS() {
  if (typeof document === 'undefined' || document.getElementById('hrv-selfingest-css')) return;
  var css =
    '' +
    '#hrvReviewCard{margin:0 0 22px}' +
    '.hrvrv-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.28);font-size:13px;color:var(--text2,#9FB0C3);line-height:1.5}' +
    '.hrvrv-tag{display:inline-flex;align-items:center;gap:6px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#F59E0B)}' +
    '.hrvrv-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#F59E0B)}' +
    '.hrvrv-meta code{font-family:ui-monospace,monospace;color:var(--text2,#9FB0C3)}' +
    '.hrvrv-spacer{flex:1 1 auto}' +
    '.hrvrv-print{display:inline-flex;align-items:center;gap:7px;cursor:pointer;padding:8px 15px;border-radius:9px;border:1px solid rgba(61,224,208,.4);background:rgba(61,224,208,.12);color:var(--teal,#3DE0D0);font-size:12.5px;font-weight:700}' +
    '.hrvrv-card{padding:24px 26px;border-radius:14px;background:var(--surface,#10151D);border:1px solid var(--border,#1f2e45)}' +
    '.hrvrv-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--border,#1f2e45)}' +
    '.hrvrv-title{font-size:19px;font-weight:800;color:var(--text,#E6EDF5)}' +
    '.hrvrv-sub{font-size:13px;color:var(--text3,#5E7187)}' +
    '.hrvrv-sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text3,#5E7187);margin:18px 0 9px}' +
    '.hrvrv-imp{font-size:14px;line-height:1.55;color:var(--text2,#9FB0C3)}' +
    '.hrvrv-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}' +
    '.hrvrv-kpi{padding:12px 14px;border-radius:10px;background:var(--surface2,#0C0F15);border:1px solid var(--border,#1f2e45)}' +
    '.hrvrv-kpi .k-lab{font-size:11px;color:var(--text3,#5E7187);margin-bottom:5px}' +
    '.hrvrv-kpi .k-val{font-size:21px;font-weight:800;color:var(--text,#E6EDF5)}' +
    '.hrvrv-kpi .k-sub{font-size:10.5px;color:var(--text3,#5E7187);margin-top:3px}' +
    '.hrvrv-tbl{width:100%;border-collapse:collapse;font-size:12px}' +
    '.hrvrv-tbl th{text-align:right;color:var(--text3,#5E7187);font-weight:600;padding:6px 10px;border-bottom:1px solid var(--border,#1f2e45)}' +
    '.hrvrv-tbl th:first-child{text-align:left}' +
    '.hrvrv-tbl td{text-align:right;color:var(--text2,#9FB0C3);padding:6px 10px;border-bottom:1px solid var(--border2,#182234);font-variant-numeric:tabular-nums}' +
    '.hrvrv-tbl td:first-child{text-align:left;font-family:ui-monospace,monospace;color:var(--text3,#5E7187)}' +
    '.hrvrv-tl{display:flex;flex-direction:column;border:1px solid var(--border,#1f2e45);border-radius:10px;overflow:hidden;margin-top:4px}' +
    '.hrvrv-tlrow{display:grid;grid-template-columns:110px 1fr auto;align-items:center;gap:10px;padding:8px 13px;font-size:12.5px;border-top:1px solid var(--border,#1f2e45)}' +
    '.hrvrv-tlrow:first-child{border-top:none}' +
    '.hrvrv-tlrow .tl-t{font-family:ui-monospace,monospace;color:var(--text3,#5E7187);font-size:12px}' +
    '.hrvrv-none{font-size:13px;color:var(--text3,#5E7187);font-style:italic;padding:6px 2px}' +
    '.hrvrv-disc{margin-top:20px;padding-top:14px;border-top:1px solid var(--border,#1f2e45);font-size:11px;line-height:1.55;color:var(--text3,#5E7187)}' +
    '.hrvrv-disc .dxl{font-weight:700;color:var(--text2,#9FB0C3)}' +
    /* ∅ Shrike A1 — the old rule was `body > *:not(#hrvReviewCard)`, and the card is not a child of
       `body`: the chain is body > .app-shell > main > #hrvReviewCard. So the selector matched
       `.app-shell` and printed a blank page, the card included. The rule now hides the non-keepers at
       EVERY level of that chain: `_hrvMarkPrintChain` marks each ancestor up to (not including) body
       as `.hrvrv-print-keep` and the card itself as `.hrvrv-print-card`. The card is deliberately NOT
       a keeper, so the second selector never reaches inside it. */
    '@media print{' +
    'body.hrvrv-reviewing > *:not(.hrvrv-print-keep){display:none !important}' +
    'body.hrvrv-reviewing .hrvrv-print-keep > *:not(.hrvrv-print-keep):not(.hrvrv-print-card){display:none !important}' +
    '#hrvReviewCard .hrvrv-print{display:none !important}}';
  var st = document.createElement('style');
  st.id = 'hrv-selfingest-css';
  st.textContent = css;
  (document.head || document.documentElement).appendChild(st);
}
function hrvReviewView(review) {
  /* ∅ Shrike A8 — `hrvLoadOwnExport` answers `measurements: null` for an export that carries no
     table, and this view read `ms.length`. A null table became `[]`, so the header read
     "0 measurements" over three scored events that came FROM measurements. An absent table is
     named, and the KPI prints a dash. */
  var msAbsent = !Array.isArray(review.measurements);
  var ms = msAbsent ? [] : review.measurements,
    rec = review.recording || {};
  var prov = review.provenance || {},
    bh = prov.buildHash || (review.derivedFrom && review.derivedFrom.buildHash) || null,
    gen = _hrvFmtGen(prov.generated || review.generated);
  var nv = function (v, d) {
    return v == null || Number.isNaN(v) ? d || '\u2014' : v;
  };
  var num = function (a) {
    return a.filter(function (v) {
      return typeof v === 'number' && isFinite(v);
    });
  };
  var mean = function (a) {
    a = num(a);
    return a.length
      ? +(
          a.reduce(function (x, y) {
            return x + y;
          }, 0) / a.length
        ).toFixed(1)
      : null;
  };
  var last = ms.length ? ms[ms.length - 1] : {};
  var meanRm = mean(
    ms.map(function (m) {
      return m.rmssd;
    })
  );
  var h =
    '<div class="hrvrv-banner" role="status">' +
    '<span class="hrvrv-tag"><span class="hrvrv-dot"></span>Review mode</span>' +
    '<span>Loaded from export \u00b7 <strong>not recomputed</strong>' +
    (review.scrubbed ? ' \u00b7 <strong>scrubbed for sharing</strong>' : '') +
    '</span>' +
    '<span class="hrvrv-meta">' +
    (bh ? 'built <code>' + _hrvesc(bh) + '</code>' : 'build unknown') +
    (gen ? ' on <code>' + _hrvesc(gen) + '</code>' : '') +
    '</span>' +
    '<span class="hrvrv-spacer"></span>' +
    '<button class="hrvrv-print" type="button" data-act="print">\ud83d\udda8 Save clinical PDF</button></div>';
  h += '<div class="hrvrv-card">';
  h +=
    '<div class="hrvrv-head"><span class="hrvrv-title">HRVDex \u2014 HRV ledger review</span>' +
    '<span class="hrvrv-sub">' +
    (msAbsent
      ? 'no measurement table in this export \u00b7 ' + (review.events || []).length + ' scored event' + ((review.events || []).length === 1 ? '' : 's')
      : ms.length + ' measurement' + (ms.length === 1 ? '' : 's')) +
    (rec.spanDays != null ? ' \u00b7 ' + _hrvesc(rec.spanDays) + ' days' : '') +
    ' \u00b7 ' +
    _hrvD(rec.firstTMs) +
    ' \u2192 ' +
    _hrvD(rec.lastTMs) +
    '</span></div>';
  h += '<div class="hrvrv-sec">Impression</div>';
  h +=
    /* 🎫 A3 — the Impression carried four numbers and no badge, while the KPI grid below it
       graded the same four. CLAUDE.md §🎫 puts an inline `.ev` before the label in dense text, so each
       disc sits before the metric it grades and the sentence needs no caption badge. */
    '<div class="hrvrv-imp">' +
    _hrvBadge('rMSSD (latest)') +
    'Latest rMSSD ' +
    _hrvesc(nv(last.rmssd)) +
    ' ms \u00b7 ' +
    _hrvBadge('SDNN (latest)') +
    'SDNN ' +
    _hrvesc(nv(last.sdnn)) +
    ' ms \u00b7 ' +
    _hrvBadge('HR (latest)') +
    'HR (latest) ' +
    _hrvesc(nv(last.hr)) +
    ' bpm' +
    (meanRm != null ? ' \u00b7 ' + _hrvBadge('Mean rMSSD') + 'window mean rMSSD ' + meanRm + ' ms' : '') +
    '. Rendered from the export\u2019s stored per-measurement table \u2014 no re-analysis.</div>';
  // Two readings of one day differ only in the clock, and a generated one says so.
  var mWhen = function (m) {
    var d = new Date(m.tMs);
    var hm = m.tMs == null ? '' : ' ' + ('0' + d.getUTCHours()).slice(-2) + ':' + ('0' + d.getUTCMinutes()).slice(-2);
    return _hrvD(m.tMs) + hm + (m.synthetic === true ? ' \u00b7 synthetic' : '');
  };
  var kpis = [
    ['rMSSD (latest)', nv(last.rmssd), 'ms'],
    ['SDNN (latest)', nv(last.sdnn), 'ms'],
    ['HR (latest)', nv(last.hr), 'bpm'],
    ['pNN50', nv(last.pnn50), '%'],
    ['SD1', nv(last.sd1), 'ms'],
    ['SD2', nv(last.sd2), 'ms'],
    ['Mean rMSSD', nv(meanRm), 'ms (window)'],
    ['Measurements', msAbsent ? nv(null) : ms.length, msAbsent ? 'table absent' : 'count']
  ];
  h +=
    '<div class="hrvrv-sec">Key metrics</div><div class="hrvrv-kpis">' +
    kpis
      .map(function (k) {
        return (
          '<div class="hrvrv-kpi"><div class="k-lab">' +
          (typeof evBadge === 'function' ? evBadge(k[0]) : '') +
          _hrvesc(k[0]) +
          '</div><div class="k-val">' +
          _hrvesc(k[1]) +
          '</div><div class="k-sub">' +
          _hrvesc(k[2]) +
          '</div></div>'
        );
      })
      .join('') +
    '</div>';
  // per-measurement table (most recent first, capped)
  h += '<div class="hrvrv-sec">Per-measurement table</div>';
  if (ms.length) {
    /* ∅ §6 — the former `(b.tMs || 0)` key read a measurement whose stamp never parsed as
       1970-01-01. This table is NEWEST-first, so that row sorted to the END and read as the oldest
       measurement in the export. `hrvdex-dsp.js:387` writes `tMs: null` for exactly that row, so the
       absence is real and not defensive. The shared key keeps an unplaceable row last in BOTH
       directions, which is why the sorter takes `desc` instead of a reversed comparison. */
    var rowsDesc = DexClock.sortEventsByClock(ms, rec.startEpochMs, { desc: true }).slice(0, 16);
    h +=
      /* 🎫 — the KPI grid above badges every label (`:290`), and this table badged none, so one
         surface graded its numbers and the surface beneath it did not. A table takes ONE disc per
         COLUMN, in the header, never one per cell: the column is the series (owner 2026-08-16).
         `Date` is a `_META_DENY` key. The other four columns now lead with a cited disc. `HR`
         aliases to `hrRest`, whose `measured` grade and cite cover the very column
         `hrvdex-dsp.js:1595` writes it from, so that disc states no new claim. `pNN50` took a real
         `HRV_REGISTRY` entry in this change: three sibling nodes already grade it `validated`
         under Task Force 1996, so the grade is cited rather than invented, and the fabricated
         fallback disc that stood there is gone (§🎫, board #10741). */
      '<table class="hrvrv-tbl"><thead><tr><th>Date</th><th>' +
      _hrvBadge('rMSSD') +
      'rMSSD</th><th>' +
      _hrvBadge('SDNN') +
      'SDNN</th><th>' +
      _hrvBadge('HR') +
      'HR</th><th>' +
      _hrvBadge('pNN50') +
      'pNN50</th></tr></thead><tbody>' +
      rowsDesc
        .map(function (m) {
          return '<tr><td>' + mWhen(m) + '</td><td>' + _hrvesc(nv(m.rmssd)) + '</td><td>' + _hrvesc(nv(m.sdnn)) + '</td><td>' + _hrvesc(nv(m.hr)) + '</td><td>' + _hrvesc(nv(m.pnn50)) + '</td></tr>';
        })
        .join('') +
      '</tbody></table>' +
      (ms.length > 16 ? '<div class="hrvrv-none">+ ' + (ms.length - 16) + ' more measurements</div>' : '');
  } else h += '<div class="hrvrv-none">No per-measurement rows in this export.</div>';
  // event timeline
  h += '<div class="hrvrv-sec">Event timeline</div>';
  /* ∅ §6 — a `t`-only event carries no `tMs`, and the former key read that absence as 1970-01-01,
     so an event this view could not place LED the timeline. The shared key rebuilds the stamp from
     `recording.startEpochMs`, rolling past midnight, and sorts an unplaceable event last. */
  var evs = DexClock.sortEventsByClock(review.events, rec.startEpochMs);
  /* The date comes from the key that sorts. That key puts a `t`-only event in the first 24 hours of
     the record, so in a longer record its day is not known, and the row shows no date. */
  var oneDay = typeof rec.startEpochMs === 'number' && typeof rec.lastTMs === 'number' && rec.lastTMs - rec.startEpochMs < 86400000;
  var evDay = function (e) {
    var k = DexClock.eventSortKeyMs(e, rec.startEpochMs);
    return _hrvD(k != null && (k === e.tMs || oneDay) ? k : null);
  };
  if (evs.length) {
    h +=
      '<div class="hrvrv-tl">' +
      evs
        .slice(0, 30)
        .map(function (e) {
          return (
            '<div class="hrvrv-tlrow"><span class="tl-t">' +
            _hrvesc(evDay(e) + ' ' + (e.t || '')) +
            '</span><span>' +
            _hrvEvDisc(e) +
            _hrvesc(e.impulse || 'event') +
            '</span><span class="tl-t">conf ' +
            _hrvesc(e.conf != null ? e.conf : '\u2014') +
            '</span></div>'
          );
        })
        .join('') +
      '</div>' +
      (evs.length > 30 ? '<div class="hrvrv-none">+ ' + (evs.length - 30) + ' more event' + (evs.length === 31 ? '' : 's') + '</div>' : '');
  } else h += '<div class="hrvrv-none">No scored events in this export.</div>';
  h +=
    '<div class="hrvrv-disc">' +
    (bh ? 'Provenance \u00b7 build <code>' + _hrvesc(bh) + '</code>' + (gen ? ' \u00b7 generated ' + _hrvesc(gen) : '') : 'Provenance \u00b7 build unknown') +
    '<br><span class="dxl">Tepna \u00b7 not a medical device.</span> Computes HRV patterns for personal self-quantification; does not diagnose, treat, or monitor any condition.' +
    '</div></div>';
  return h;
}
/* Review mode is a MODE, and three surfaces read it: the print rule (A1), the export buttons (A2)
   and the next import (A3). It lives in one flag so no surface can disagree with another. */
var _hrvReviewing = false;
var _hrvBarBeforeReview = null;
function _hrvMarkPrintChain(host) {
  if (!host || typeof document === 'undefined') return 0;
  _hrvClearPrintChain();
  host.classList.add('hrvrv-print-card');
  var n = host.parentNode;
  var marked = 0;
  while (n && n.nodeType === 1 && n !== document.body) {
    n.classList.add('hrvrv-print-keep');
    marked += 1;
    n = n.parentNode;
  }
  if (document.body) document.body.classList.add('hrvrv-reviewing');
  return marked;
}
function _hrvClearPrintChain() {
  if (typeof document === 'undefined') return 0;
  var k = document.querySelectorAll ? document.querySelectorAll('.hrvrv-print-keep,.hrvrv-print-card') : [];
  for (var i = 0; i < k.length; i += 1) {
    k[i].classList.remove('hrvrv-print-keep');
    k[i].classList.remove('hrvrv-print-card');
  }
  if (document.body) document.body.classList.remove('hrvrv-reviewing');
  return k.length;
}
/* ∅ Shrike A2 — the export buttons stayed live under the review card and wrote the OLD ledger, which
   a reader read as the export of the file on screen. The bar goes away while the card shows, and its
   prior state is remembered so a later import or Clear restores exactly what was there. */
function _hrvEnterReviewMode(host) {
  _hrvReviewing = true;
  _hrvMarkPrintChain(host);
  if (typeof document === 'undefined') return false;
  var eb = document.getElementById('exportBar');
  if (!eb) return false;
  if (!_hrvBarBeforeReview) _hrvBarBeforeReview = { show: eb.classList.contains('show'), display: eb.style.display };
  eb.classList.remove('show');
  eb.style.display = 'none';
  return true;
}
function _hrvLeaveReviewMode() {
  _hrvReviewing = false;
  _hrvClearPrintChain();
  if (typeof document === 'undefined') return false;
  if (typeof hrvClearReviewCard === 'function') hrvClearReviewCard(document.getElementById('hrvReviewCard'));
  var eb = document.getElementById('exportBar');
  if (eb && _hrvBarBeforeReview) {
    eb.style.display = _hrvBarBeforeReview.display;
    if (_hrvBarBeforeReview.show) eb.classList.add('show');
  }
  _hrvBarBeforeReview = null;
  return true;
}
/* The bar is gone in review mode, so this covers the route the bar does not: a console call or a
   keyboard action. It REFUSES and names the reason — it never writes a file of the wrong ledger. */
function _hrvExportRefusedInReview(what) {
  if (!_hrvReviewing) return false;
  if (typeof setStatus === 'function') setStatus('Refused ' + what + ' \u2014 review mode: the page shows a loaded export, not this browser\u2019s measurement ledger. Clear the review first.');
  return true;
}
function hrvRenderReview(review) {
  if (typeof document === 'undefined' || !review) return;
  _hrvInjectReviewCSS();
  var host = document.getElementById('hrvReviewCard');
  if (!host) {
    host = document.createElement('section');
    host.id = 'hrvReviewCard';
    var m = document.querySelector('main') || document.body;
    var top = m.querySelector('.topbar');
    m.insertBefore(host, top ? top.nextSibling : m.firstChild);
  }
  host.innerHTML = hrvReviewView(review);
  host.style.display = '';
  _hrvEnterReviewMode(host);
  try {
    window.scrollTo(0, 0);
  } catch {}
}
// F5 (SELF-INGEST-FOLLOWUPS-II): fleet convention — the review renderer is reachable via the node
// namespace (<Node>.reviewView / .renderReview) so the suite's live review probe (and any global
// caller) can drive it; the bare names stay IIFE-local.
try {
  if (typeof window !== 'undefined' && window.HRVDex) {
    window.HRVDex.reviewView = hrvReviewView;
    window.HRVDex.renderReview = hrvRenderReview;
  }
} catch (_rvx) {}

/* ===== CSV TOOLKIT (mirrored per node; null≠0, RFC-4180, Excel-safe) ===== */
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

/* ∅ Shrike A4 — both view exports wrote a file over no row. An empty scope wrote a 55-column
   header and no data row, or a bare `[]`, under an `undated` name, and the status line kept reading
   the last successful import. An EMPTY STORE was worse: `getFilteredRows` read the last row's
   stamp before any length test, so the click threw a TypeError and the page said nothing. This arm
   tests the store and then the view, names which one is empty, and writes no file. */
function _hrvViewRowsOrRefuse(what) {
  var store = typeof allRows !== 'undefined' && Array.isArray(allRows) ? allRows : [];
  if (!store.length) {
    if (typeof setStatus === 'function') setStatus('Refused ' + what + ' \u2014 no measurement is loaded.');
    return null;
  }
  var rows = getFilteredRows();
  if (!rows || !rows.length) {
    /* The hero says the same thing in the same words, so a reader meets ONE sentence for this
       state. `HRV_EMPTY_SCOPE_MSG` lives in `hrvdex-render.js`; a realm without it gets the
       fallback rather than a ReferenceError. */
    var why = typeof HRV_EMPTY_SCOPE_MSG === 'string' ? HRV_EMPTY_SCOPE_MSG : 'No measurement in this scope. Widen the window, or choose “All measurements”.';
    if (typeof setStatus === 'function') setStatus('Refused ' + what + ' \u2014 ' + why);
    return null;
  }
  return rows;
}

/* ===== EXPORT CSV ===== */
// The clock time of a row, from the same floating stamp as its date. A row with no stamp has none.
function _hrvRowTime(r) {
  return r._date instanceof Date && isFinite(r._date.getTime()) ? r._date.toISOString().slice(11, 19) : null;
}
function exportCSV() {
  if (_hrvExportRefusedInReview('the CSV export')) return;
  const rows = _hrvViewRowsOrRefuse('the CSV export');
  if (!rows) return;
  const keys = TABLE_COLS.filter((c) => c.key !== '_date').map((c) => c.key);
  const out = [['Date', ...TABLE_COLS.filter((c) => c.key !== '_date').map((c) => c.csv || c.label), 'Time', 'Synthetic']];
  rows.forEach((r) => {
    const date = r._date instanceof Date ? r._date.toISOString().split('T')[0] : '';
    // keep 4-dp precision for finite numbers; missing→blank, real 0→"0" (csvCell)
    const vals = keys.map((k) => {
      const v = r[k];
      return typeof v === 'number' && isFinite(v) ? +v.toFixed(4) : v;
    });
    // Two readings of one day need the time. A row with no mark leaves the last cell blank: not known.
    out.push([date, ...vals, _hrvRowTime(r) || '', r._synthetic === true ? 'true' : '']);
  });
  // Span-aware filename (EXPORT-HYGIENE §2.4): CSV/JSONL export the dashboard WINDOW view, so the name
  // carries first-night + Nd span, not a single misleading export-click HHMM (EXPORT-HYGIENE-FOLLOWUPS §1).
  const _tms = rows.map((r) => r._tMs).filter((v) => isFinite(v));
  const _aT0 = _tms.length ? _tms.reduce((a, b) => Math.min(a, b), Infinity) : null;
  const _aT1 = _tms.reduce((a, b) => Math.max(a, b), -Infinity);
  const _aSpan = _tms.length > 1 ? _calendarSpanDays(_aT0, _aT1) : null;
  const blob = new Blob([csvDoc(out)], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = exportName({ node: 'HRVDex', t0Ms: _aT0, kind: 'summary', ext: 'csv', spanDays: _aSpan });
  _hrvClickAndRevoke(a);
}

// Every export blob URL is revoked after its download starts, as the sibling apps do (residue
// 2026-11-08-hrvdex-revokes-none-of-its-export-blob-urls). The delay matches oxydex-app.js: a
// synchronous revoke can cancel the download in some browsers before it reads the blob.
function _hrvClickAndRevoke(a) {
  a.click();
  const url = a.href;
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Export download FILENAMES come from the shared dex-export.js exportName() — recording-anchored,
// viewer-TZ-independent, span-aware, controlled-vocab (EXPORT-HYGIENE §2). The old local-clock
// _exportTs() (== _hrvTs(); new Date()+LOCAL getters = export-click wall-clock) is DELETED.

// JSONL export — one JSON object per measurement (AI-friendly, like OxyDex)
function exportJSONL() {
  if (_hrvExportRefusedInReview('the JSONL export')) return;
  const rows = _hrvViewRowsOrRefuse('the JSONL export');
  if (!rows) return;
  const keys = TABLE_COLS.filter((c) => c.key !== '_date').map((c) => c.key);
  const lines = rows.map(function (r) {
    const o = { date: r._date instanceof Date ? r._date.toISOString().split('T')[0] : null };
    keys.forEach(function (k) {
      var v = r[k];
      o[k] = v === undefined || (typeof v === 'number' && isNaN(v)) ? null : v;
    });
    o.time = _hrvRowTime(r);
    o.synthetic = r._synthetic === true ? true : null;
    return o;
  });
  // per-measurement ARRAY (multi-day window) → 'series'; span-aware name like the CSV view.
  const _tms = rows.map((r) => r._tMs).filter((v) => isFinite(v));
  const _aT0 = _tms.length ? _tms.reduce((a, b) => Math.min(a, b), Infinity) : null;
  const _aT1 = _tms.reduce((a, b) => Math.max(a, b), -Infinity);
  const _aSpan = _tms.length > 1 ? _calendarSpanDays(_aT0, _aT1) : null;
  const blob = new Blob([JSON.stringify(lines, null, 2)], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = exportName({ node: 'HRVDex', t0Ms: _aT0, kind: 'series', ext: 'json', spanDays: _aSpan });
  _hrvClickAndRevoke(a);
}

// ─── GANGLIOR BUS EMIT SHIM (Phase 0 → Phase 9) ───────────────────────────────
// HRVDex per-measurement rows → a ganglior.node-export the Integrator fuses as a
// first-class node. Phase-9 (SIGNAL-ADAPTER-FOLLOWUPS §4): the event set + envelope
// are now built by the SHARED hrvBuildNodeExport (hrvdex-dsp.js) that HRVDex.compute
// ALSO uses — so a Unifier/OverDex summary export is byte-identical to this one.
function exportGanglior() {
  if (_hrvExportRefusedInReview('the Ganglior bus export')) return;
  // SIGNAL-ADAPTER-FOLLOWUPS-IX §1: the Ganglior BUS export carries the FULL ingested recording
  // (every accumulated measurement, full precision) — NOT the dashboard's getFilteredRows() VIEW,
  // which defaults to the last windowDays (7) + optional morning-only. The window is a HUMAN view
  // (the CSV/JSONL exports keep it); the machine bus export must be complete so the Integrator /
  // Data Unifier fuse the SAME recording the headless HRVDex.compute({text}) path emits — otherwise
  // a >7-day Welltory file silently fused only its last 7 days when exported from the app.
  const rows = typeof allRows !== 'undefined' && Array.isArray(allRows) ? allRows : [];
  if (!rows.length) {
    if (typeof setStatus === 'function') setStatus('No measurements loaded.');
    return;
  }
  /* ∅ — `.filter()` returns a plain array and loses the drop-count rider `commitRows` attached
     (`hrvdex-dsp.js:219` says so of its own filter), so the bus export published
     `rowsDropped: null` for a count every contributing parse had measured: a 4-row file that lost
     one row exported as a clean 3-measurement recording, and the status line below reported the
     surviving population as the whole. Carry the rider across the filter.
     `commitRows` drops every non-finite `_tMs` before `allRows`, so this filter removes nothing
     today (probed 2026-12-01). If it ever DOES remove a row, the population moved under the count,
     and the honest answer for a count that no longer describes its population is `null`. */
  const dated = rows.filter((r) => isFinite(r._tMs));
  const _rider = /** @type {any} */ (rows).rowsDropped;
  /** @type {any} */ (dated).rowsDropped = dated.length === rows.length && _rider ? _rider : null;
  /** @type {any} */ (dated).columnsAbsent = /** @type {any} */ (rows).columnsAbsent || null;
  const out = hrvBuildNodeExport(dated, { kernel: window.DexKernel || null });
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  // ganglior export covers the FULL recording — anchor + span come from its OWN computed recording block.
  a.download = exportName({ node: 'HRVDex', t0Ms: out.recording.startEpochMs, kind: 'ganglior', ext: 'json', spanDays: out.recording.spanDays });
  _hrvClickAndRevoke(a);
  {
    /* ∅ — name what the reader could not use. A count of 0 is a measured zero and says so; a `null`
       count is an unknown one (a restored session) and must not read as a clean file. */
    const _rd = out.recording.rowsDropped;
    const _lost =
      _rd && typeof _rd.total === 'number' ? (_rd.total > 0 ? ' · ' + _rd.total + ' row' + (_rd.total === 1 ? '' : 's') + ' the reader could not use' : '') : ' · drop count unknown for this session';
    /* ∅ Shrike A6 — a healthy ledger scores no event, and the line still read ✅ with "Drop into
       Integrator to fuse". The glyph and the instruction overstated what the Integrator would find.
       The file is not empty, so it is kept; the line now names the two rules that found no row.
       The thresholds are the ones `hrvEventsFromRows` applies (`hrvdex-dsp.js`), and a suite leg
       holds this sentence against them. */
    const _nEv = out.ganglior_events.length;
    if (typeof setStatus === 'function')
      setStatus(
        _nEv
          ? '✅ Ganglior bus export — ' + _nEv + ' events from ' + out.recording.measurements + ' measurements' + _lost + '. Drop into Integrator to fuse.'
          : 'ℹ Ganglior bus export — no event from ' +
              out.recording.measurements +
              ' measurements' +
              _lost +
              '. An event needs an rMSSD under 20 ms, or a stress score of 70 or more. The file carries the measurement table and the recording block, so the Integrator still reads the node.'
      );
  }
}

// Clear all accumulated data + wipe the saved history mirror, then return to upload
function clearAll() {
  if (!confirm('Clear all accumulated measurements and wipe the saved history from this browser? This cannot be undone.')) return;
  _hrvDropReads();
  // Review mode ends FIRST: it gives the export bar back as it was, and the lines below then hide it.
  _hrvLeaveReviewMode();
  showSynthChip('');
  allRows = [];
  try {
    localStorage.removeItem(typeof HRV_STORE_KEY !== 'undefined' ? HRV_STORE_KEY : 'hrvdex_rows_v1');
  } catch {}
  var mu = document.getElementById('mainUI');
  if (mu) mu.style.display = 'none';
  var pp = document.getElementById('profilePanel');
  if (pp) pp.style.display = 'none';
  var uz = document.getElementById('uploadZone');
  if (uz) uz.style.display = '';
  var es = document.getElementById('emptyState');
  if (es) es.style.display = '';
  var eb = document.getElementById('exportBar');
  if (eb) {
    eb.classList.remove('show');
    eb.style.display = 'none';
  }
  // A12: empty the surfaces a hidden `mainUI` does not cover — the review card, the hero, the KPI
  // strip, the alerts, the table and every live chart.
  if (typeof hrvClearReviewCard === 'function') hrvClearReviewCard(document.getElementById('hrvReviewCard'));
  if (typeof hrvClearSurfaces === 'function') hrvClearSurfaces();
  if (window.HrvLook) window.HrvLook.clear();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Load saved profile + restore the accumulated measurement history on startup.
// NB: in the bundled build the app scripts are injected AFTER DOMContentLoaded has
// already fired, so a DOMContentLoaded listener would never run — invoke directly
// (this script sits at end of <body>, so the DOM is already parsed) and only fall
// back to the event on the off chance the DOM is still loading.
function _hrvInit() {
  loadProfile();
  // Enable multi-file selection without touching the .src.html skeleton (keeps buildHash stable).
  try {
    var fi = document.getElementById('fileInput');
    if (fi) fi.multiple = true;
  } catch (_) {}
  try {
    if (typeof restoreHRVRows === 'function') restoreHRVRows();
  } catch {}
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _hrvInit);
else _hrvInit();

// ── Progress bar ───────────────────────────────────────────────
function setProgress(pct) {
  var pw = document.getElementById('progressWrap');
  var pb = document.getElementById('progressBar');
  if (!pw || !pb) return;
  pw.style.display = 'block';
  pb.style.width = pct + '%';
  if (pct >= 100)
    setTimeout(function () {
      pw.style.display = 'none';
      pw.classList.remove('show');
    }, 700);
}

// ── Light / dark theme toggle ──────────────────────────────────
(function () {
  var STORAGE_KEY = 'welltory_theme';
  var icon = function () {
    return document.getElementById('themeIcon');
  };
  var label = function () {
    return document.getElementById('themeLabel');
  };

  function applyTheme(theme) {
    if (theme === 'light') {
      document.body.classList.add('light');
      if (icon()) icon().textContent = '🌙';
      if (label()) label().textContent = 'Dark';
    } else {
      document.body.classList.remove('light');
      if (icon()) icon().textContent = '☀️';
      if (label()) label().textContent = 'Light';
    }
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {}
  }

  window.toggleTheme = function () {
    applyTheme(document.body.classList.contains('light') ? 'dark' : 'light');
  };

  // Restore saved preference
  var saved = 'dark';
  try {
    saved = localStorage.getItem(STORAGE_KEY) || 'dark';
  } catch {}
  applyTheme(saved);
})();

// ── Back to top button visibility ──────────────────────────────
(function () {
  var btn = document.getElementById('backToTop');
  if (!btn) return;
  var visible = false;
  window.addEventListener(
    'scroll',
    function () {
      var should = window.scrollY > 300;
      if (should !== visible) {
        visible = should;
        btn.style.opacity = visible ? '1' : '0';
        btn.style.pointerEvents = visible ? 'auto' : 'none';
      }
    },
    { passive: true }
  );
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

// Event-delegation actions (CSP strict script-src — dex-actions.js). print/scrollTop/scrollToEl/
// clickEl/stop are DexActions builtins; the rest are HRVDex globals. Lazy window.* wrappers resolve
// at click time.
if (window.DexActions)
  DexActions.registerAll({
    switchTab: function (el) {
      window.switchTab(el.dataset.tab);
    },
    setMode: function (el) {
      window.setMode(el.dataset.mode, el);
    },
    setWindow: function (el) {
      window.setWindow(+el.dataset.win, el);
    },
    hrvNavTo: function (el) {
      window.hrvNavTo(el.dataset.nav);
    },
    toggleTheme: function () {
      window.toggleTheme();
    },
    toggleProfilePanel: function () {
      window.toggleProfilePanel();
    },
    loadPasted: function () {
      window.loadPasted();
    },
    loadFile: function (el, ev) {
      window.loadFile(ev);
    },
    rerender: function () {
      window.rerender();
    },
    renderHistogram: function () {
      window.renderHistogram();
    },
    renderScatterExplorer: function () {
      window.renderScatterExplorer();
    },
    renderWeekday: function () {
      window.renderWeekday();
    },
    exportJSONL: function () {
      window.exportJSONL();
    },
    // EXPORT-PATH-UNREACHABLE §4: exportGanglior() has existed since Phase-9 and was reachable from
    // NO control — no id, no data-act, no listener — so the only JSON a user could take out of HRVDex
    // was exportJSONL's bare view rows, which the Integrator loads as "date unknown · 0 events".
    exportGanglior: function () {
      window.exportGanglior();
    },
    exportCSV: function () {
      window.exportCSV();
    },
    clearAll: function () {
      window.clearAll();
    },
    hrvTogglePaste: function () {
      var p = document.getElementById('pasteFallback');
      if (p) p.style.display = p.style.display === 'none' ? 'block' : 'none';
    },
    hrvSmoothInput: function (el) {
      var o = document.getElementById('smoothVal');
      if (o) o.textContent = hrvSmoothText(+el.value);
      window.rerender();
    }
  });

/* `smooth(arr, k)` takes the mean of a point and up to k points before it, so step 3 is up to 4 points.
   Points are readings and not days: two sessions on one day are two points. */
function hrvSmoothText(k) {
  return k > 0 ? 'up to ' + (k + 1) : 'off';
}

// ESM-MIGRATION deep-3: app is now an ES module — publish the cross-file surface
// (hrvdex-dsp's export/clear/progress reach-ins + the uploadZone element it inspects,
// and the loadFile/loadPasted data-act wrappers).
Object.assign(window, {
  loadFile,
  loadPasted,
  exportCSV,
  exportJSONL,
  exportGanglior,
  clearAll,
  setProgress,
  uploadZone
});
// FOLLOWUPS-II item 3: inject app's UI hooks into the DSP (it no longer reaches them as bare globals).
if (window.HRVDex && window.HRVDex.setHooks) window.HRVDex.setHooks({ setProgress });
